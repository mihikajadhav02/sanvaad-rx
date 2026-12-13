// Online-pharmacy product links: strict name matching, parsing PharmEasy's public search page,
// and the order saved table -> live lookup -> search link. No network: fetch is faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { matchesTerm, parsePharmEasySearch, lookupLive, resolveLinks, linkKey, resetLookupCache } from '../server/pharmacy-lookup.js';
import { ONLINE_PHARMACIES, searchTerm } from '../server/pharmacy.js';

const page = (products) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { productList: products.map(([name, slug], i) => ({ productId: i + 1, name, slug })) } } })}</script></html>`;
const fakeFetch = (html, calls = []) => async (url) => {
  calls.push(url);
  return { ok: true, text: async () => html };
};

test('a product counts only when it is exactly the prescribed brand and strength', () => {
  const yes = [['Dolo 650Mg Strip Of 15 Tablets', 'Dolo 650'], ['Niftran 100mg Strip Of 10 Capsules', 'Niftran 100 mg'], ['Pan 40mg Strip Of 15 Tablets', 'Pan 40'], ['Calpol 650mg Strip Of 15 Tablets', 'Calpol 650 mg']];
  const no = [
    ['Dolopar 650Mg Strip Of 15 Tablets', 'Dolo 650'], // another brand that starts the same
    ['Calpol 650Mg Plus Strip Of 15 Tablets', 'Calpol 650'], // "Plus": another product
    ['Lanol Er 650Mg Strip Of 10 Tablets', 'Lanol 650'], // extended release
    ['Pan 20mg Strip Of 15 Tablets', 'Pan 40'], // another strength
    ['Dolo 650Mg Strip Of 15 Tablets', 'Dolo'], // no strength prescribed: never pick one
  ];
  for (const [n, t] of yes) assert.equal(matchesTerm(n, t), true, `${t} -> ${n}`);
  for (const [n, t] of no) assert.equal(matchesTerm(n, t), false, `${t} -/-> ${n}`);
  assert.equal(linkKey('Dolo 650 mg'), linkKey('dolo 650MG'));
});

test('PharmEasy search page: the products in its page data, with their product URLs', () => {
  const p = parsePharmEasySearch(page([['Dolo 650Mg Strip Of 15 Tablets', 'dolo-650mg-strip-of-15-tablets-44140']]));
  assert.deepEqual(p, [{ name: 'Dolo 650Mg Strip Of 15 Tablets', url: 'https://pharmeasy.in/online-medicine-order/dolo-650mg-strip-of-15-tablets-44140' }]);
  assert.deepEqual(parsePharmEasySearch('<html>nothing here</html>'), []);
  assert.deepEqual(parsePharmEasySearch('<script id="__NEXT_DATA__">{broken</script>'), []);
});

test('live lookup: first exact match, cached; no match is null; an error is null and not cached', async () => {
  resetLookupCache();
  const calls = [];
  const html = page([['Zyxa Plus 10Mg Strip Of 10 Tablets', 'zyxa-plus'], ['Zyxa 10Mg Strip Of 10 Tablets', 'zyxa-10mg-strip-of-10-tablets-7']]);
  assert.equal(await lookupLive('pharmeasy', 'Zyxa 10', { fetchImpl: fakeFetch(html, calls) }), 'https://pharmeasy.in/online-medicine-order/zyxa-10mg-strip-of-10-tablets-7');
  assert.equal(await lookupLive('pharmeasy', 'zyxa 10 mg', { fetchImpl: fakeFetch(html, calls) }), 'https://pharmeasy.in/online-medicine-order/zyxa-10mg-strip-of-10-tablets-7');
  assert.equal(calls.length, 1, 'the second ask is served from the cache');
  assert.equal(calls[0], 'https://pharmeasy.in/search/all?name=Zyxa%2010');
  assert.equal(await lookupLive('pharmeasy', 'Zyxa 20', { fetchImpl: fakeFetch(html) }), null);
  let n = 0;
  const failing = async () => { n++; throw new Error('offline'); };
  assert.equal(await lookupLive('pharmeasy', 'Qwerty 5', { fetchImpl: failing }), null);
  assert.equal(await lookupLive('pharmeasy', 'Qwerty 5', { fetchImpl: failing }), null);
  assert.equal(n, 2, 'a failure is tried again next time');
  assert.equal(await lookupLive('1mg', 'Zyxa 10', { fetchImpl: fakeFetch(html) }), null, '1mg is never looked up live');
});

test('every medicine gets a link on every site: saved table, then live (PharmEasy), then the search link', async () => {
  resetLookupCache();
  const meds = [{ id: 'm1', generic: 'Zyxamol', brand: 'Zyxa', strength: '10 mg' }, { id: 'm2', generic: 'Nonexistin', strength: '5 mg' }];
  const html = page([['Zyxa 10Mg Strip Of 10 Tablets', 'zyxa-10mg-strip-of-10-tablets-7']]);
  const r = await resolveLinks(meds, ONLINE_PHARMACIES, searchTerm, { live: true, fetchImpl: fakeFetch(html) });
  assert.deepEqual(r.m1.pharmeasy, { url: 'https://pharmeasy.in/online-medicine-order/zyxa-10mg-strip-of-10-tablets-7', source: 'live' });
  assert.deepEqual(r.m1['1mg'], { url: 'https://www.1mg.com/search/all?name=Zyxa%2010%20mg', source: 'search' });
  assert.deepEqual(r.m1.apollo, { url: 'https://www.apollopharmacy.in/search-medicines/Zyxa%2010%20mg', source: 'search' });
  assert.equal(r.m2.pharmeasy.source, 'search');
  // Live off (tests, or PHARMACY_LIVE_LOOKUP=off): no fetch at all.
  resetLookupCache();
  let fetched = false;
  const off = await resolveLinks(meds, ONLINE_PHARMACIES, searchTerm, { live: false, fetchImpl: async () => { fetched = true; } });
  assert.equal(fetched, false);
  assert.equal(off.m1.pharmeasy.source, 'search');
});

test('the saved table is used first, without any lookup', async () => {
  const saved = JSON.parse(fs.readFileSync(new URL('../demo-data/pharmacy-links.json', import.meta.url), 'utf8')).links;
  const [k, url] = Object.entries(saved.pharmeasy || {})[0] || [];
  assert.ok(k, 'the table has PharmEasy links (node scripts/find-pharmacy-links.mjs)');
  assert.match(url, /^https:\/\/pharmeasy\.in\/online-medicine-order\/[a-z0-9-]+$/);
  resetLookupCache();
  let fetched = false;
  const r = await resolveLinks([{ id: 'x', generic: 'X', brand: k }], ONLINE_PHARMACIES, searchTerm, { live: true, fetchImpl: async () => { fetched = true; } });
  assert.deepEqual(r.x.pharmeasy, { url, source: 'saved' });
  assert.equal(fetched, false);
});
