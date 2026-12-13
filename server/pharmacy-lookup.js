// Product links on online pharmacies for the patient's WhatsApp message.
// Order for each medicine and site: the saved table (demo-data/pharmacy-links.json, built by
// scripts/find-pharmacy-links.mjs) -> a live lookup of the site's PUBLIC search page (PharmEasy
// only: its search page lists the products; 1mg and Apollo fill theirs in the browser) -> the
// search link. A product is used only when its name has every word and number of the prescribed
// brand and strength and nothing that makes it another product ("Plus", "ER", ...).
// Live lookups are cached in memory, time out quickly and never block the message.
import fs from 'node:fs';
import { config } from './config.js';

const TABLE_FILE = new URL('../demo-data/pharmacy-links.json', import.meta.url);
let table = null;
function savedLinks() {
  if (table) return table;
  try {
    table = JSON.parse(fs.readFileSync(TABLE_FILE, 'utf8')).links || {};
  } catch {
    table = {};
  }
  return table;
}

/** "Dolo 650Mg Strip Of 15 Tablets" -> ['dolo', '650', 'mg', 'strip', 'of', '15', 'tablets'] */
const tokens = (s) => String(s).toLowerCase().replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2').split(/[^a-z0-9.]+/).filter(Boolean);
/** Table key: words and numbers without units, so "Dolo 650", "Dolo 650 mg" and "dolo 650MG" are one. */
export const linkKey = (term) => tokens(term).filter((t) => !UNITS.has(t)).join(' ');
const UNITS = new Set(['mg', 'mcg', 'ml', 'iu', 'g', 'gm']);
// Words a pack name may add without being a different product.
const PACK = new Set(['strip', 'of', 'tablet', 'tablets', 'tab', 'tabs', 'capsule', 'capsules', 'cap', 'caps', 's', 'mg', 'mcg', 'ml', 'bottle', 'syrup', 'suspension', 'oral', 'box', 'pack', 'n', 'x', 'g', 'gm', 'sachet', 'sachets', 'iu', 'film', 'coated']);

/** Does this product name mean exactly the prescribed brand and strength? */
export function matchesTerm(productName, term) {
  const want = tokens(term).filter((t) => !PACK.has(t));
  const have = tokens(productName);
  if (!want.length || !want.every((t) => have.includes(t))) return false;
  // Anything else must be pack words or the pack count ("15" tablets), never a variant word and
  // never another strength (a number followed by mg / ml / mcg: "Dolo" alone must not pick Dolo 650).
  return have.every((t, i) => {
    if (want.includes(t) || PACK.has(t)) return true;
    if (!/^\d+(\.\d+)?$/.test(t)) return false;
    return !UNITS.has(have[i + 1]);
  });
}

/** Products listed in PharmEasy's public search page (its embedded page data). */
export function parsePharmEasySearch(html) {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(String(html));
  if (!m) return [];
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return [];
  }
  const out = [];
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (typeof o.slug === 'string' && typeof o.name === 'string' && o.productId) {
      out.push({ name: o.name, url: `https://pharmeasy.in/online-medicine-order/${o.slug}` });
      return;
    }
    for (const k in o) walk(o[k]);
  })(data);
  return out;
}

export const LIVE = {
  pharmeasy: {
    searchUrl: (q) => `https://pharmeasy.in/search/all?name=${encodeURIComponent(q)}`,
    parse: parsePharmEasySearch,
  },
};

const cache = new Map(); // `${site}|${term}` -> url or null
const UA = 'Mozilla/5.0 (compatible; SanvaadRx/0.1; prescription links for the patient)';

/** One live lookup of a site's public search page; null when nothing matches, or on any error. */
export async function lookupLive(site, term, { fetchImpl = fetch, timeoutMs = 2500 } = {}) {
  const src = LIVE[site];
  if (!src || !term) return null;
  const k = `${site}|${linkKey(term)}`;
  if (cache.has(k)) return cache.get(k);
  let url = null;
  try {
    const res = await fetchImpl(src.searchUrl(term), { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) url = src.parse(await res.text()).find((p) => matchesTerm(p.name, term))?.url || null;
  } catch {
    return null; // not cached: a network blip should not stick
  }
  cache.set(k, url);
  return url;
}

/**
 * For each medicine and site, the best link and where it came from:
 * { [medId]: { [site]: { url, source: 'saved' | 'live' | 'search' } } }.
 * `sites` are ONLINE_PHARMACIES entries ({ id, search(term) }); `termFor(m)` gives the search term.
 */
export async function resolveLinks(medicines, sites, termFor, { live = config.pharmacyLiveLookup && process.env.PHARMACY_LIVE_LOOKUP !== 'off', fetchImpl = fetch, timeoutMs = 2500 } = {}) {
  const saved = savedLinks();
  const out = {};
  await Promise.all(medicines.map(async (m) => {
    const term = termFor(m);
    out[m.id] = {};
    await Promise.all(sites.map(async (site) => {
      const fromTable = saved[site.id]?.[linkKey(term)];
      if (fromTable) return (out[m.id][site.id] = { url: fromTable, source: 'saved' });
      const fromLive = live ? await lookupLive(site.id, term, { fetchImpl, timeoutMs }) : null;
      out[m.id][site.id] = fromLive ? { url: fromLive, source: 'live' } : { url: site.search(term), source: 'search' };
    }));
  }));
  return out;
}

/** For tests: forget the in-memory cache and re-read the saved table. */
export function resetLookupCache() {
  cache.clear();
  table = null;
}
