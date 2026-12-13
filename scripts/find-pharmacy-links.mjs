// Builds demo-data/pharmacy-links.json: PharmEasy product pages for the common medicines
// (every brand and strength in server/drugs.js), from PharmEasy's public search page.
// One search per brand, one request a second; a product is kept only when its name matches the
// brand and strength exactly (matchesTerm). Run again when the drug list grows:
//   node scripts/find-pharmacy-links.mjs
import fs from 'node:fs';
import { DRUGS } from '../server/drugs.js';
import { LIVE, matchesTerm, linkKey } from '../server/pharmacy-lookup.js';

const OUT = new URL('../demo-data/pharmacy-links.json', import.meta.url);
const UA = 'Mozilla/5.0 (compatible; SanvaadRx/0.1; prescription links for the patient)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (n) => String(n).replace(/\.0$/, '');

const links = {};
let searches = 0;
for (const d of DRUGS) {
  for (const brand of d.brands || []) {
    let products = [];
    try {
      const res = await fetch(LIVE.pharmeasy.searchUrl(brand), { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: AbortSignal.timeout(15000) });
      products = res.ok ? LIVE.pharmeasy.parse(await res.text()) : [];
    } catch (e) {
      console.warn(`${brand}: ${e.message}`);
    }
    searches++;
    // The terms a prescription produces: brand + each strength (tablets), and brand alone.
    const terms = [...(d.strengths || []).map((s) => `${brand} ${fmt(s)}`), brand];
    for (const term of terms) {
      const hit = products.find((p) => matchesTerm(p.name, term));
      if (hit) (links.pharmeasy ||= {})[linkKey(term)] = hit.url;
    }
    process.stdout.write(`${brand}: ${terms.filter((t) => links.pharmeasy?.[linkKey(t)]).length}/${terms.length}  `);
    await sleep(1000);
  }
}
const n = Object.keys(links.pharmeasy || {}).length;
fs.writeFileSync(OUT, `${JSON.stringify({
  about: 'Product pages on online pharmacies for common medicines, keyed by brand + strength without units. Built by scripts/find-pharmacy-links.mjs from public search pages; used before the live lookup, which falls back to the search link.',
  builtAt: new Date().toISOString().slice(0, 10),
  links,
}, null, 2)}\n`);
console.log(`\n${searches} searches, ${n} product links -> demo-data/pharmacy-links.json`);
