// Accuracy eval.
//   npm run eval                          both sets, rules parser, no key (CI runs this)
//   npm run eval -- --openai              also OpenAI understanding (uses the key: costs money)
//   npm run eval -- --set heldout         held-out set (test/eval/heldout.json) -> eval/RESULTS-heldout.md
//   npm run eval -- --set heldout --label before|after   which section of RESULTS-heldout.md to write
//   npm run eval -- --set main            main set only (eval/cases.json)
// Exit code 1 if any wrong drug is saved.
// Prints per-language accuracy and "wrong drugs saved" (must be 0).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const useOpenAI = argv.includes('--openai');
if (!useOpenAI) process.env.SANVAAD_SKIP_DOTENV = '1';
const which = arg('set', 'all');
const labelArg = arg('label', null);

const { evaluate, pct, today, LANG } = await import('./score.mjs');
const { providerStatus, config } = await import(path.join(root, 'server/config.js'));

const SETS = {
  main: { file: 'eval/cases.json', results: 'eval/RESULTS.md', title: 'Accuracy eval' },
  heldout: { file: 'test/eval/heldout.json', results: 'eval/RESULTS-heldout.md', title: 'Held-out accuracy eval' },
};
const engines = ['rules'];
if (useOpenAI) {
  if (providerStatus().providers.understanding !== 'openai') {
    console.error('--openai needs OPENAI_API_KEY in .env');
    process.exit(1);
  }
  engines.push('openai');
}

function engineBlock(res) {
  const label = res.engine === 'rules' ? 'Rules parser (no key)' : `OpenAI understanding (with fallback to rules) · ${config.models.llm}`;
  let md = `### ${label}\n\n| Language | Cases | Exact match | Field accuracy | Wrong drugs saved |\n|---|---|---|---|---|\n`;
  console.log(`\n== ${label} ==`);
  console.log('Language            Cases  Exact   Fields  Wrong drugs saved');
  for (const [lang, b] of Object.entries(res.by)) {
    console.log(`${LANG[lang].padEnd(20)}${String(b.n).padStart(5)}  ${pct(b.pass, b.n).padStart(5)}   ${pct(b.fieldsRight, b.fields).padStart(5)}   ${b.wrong}`);
    md += `| ${LANG[lang]} | ${b.n} | ${pct(b.pass, b.n)} | ${pct(b.fieldsRight, b.fields)} | ${b.wrong} |\n`;
  }
  const t = res.total;
  console.log(`${'All'.padEnd(20)}${String(t.n).padStart(5)}  ${pct(t.pass, t.n).padStart(5)}   ${pct(t.fieldsRight, t.fields).padStart(5)}   ${t.wrong}`);
  console.log(`Wrong drugs saved: ${t.wrong}${t.wrong ? '  <-- MUST BE 0' : ''}`);
  md += `| **All** | **${t.n}** | **${pct(t.pass, t.n)}** | **${pct(t.fieldsRight, t.fields)}** | **${t.wrong}** |\n\n`;
  if (res.engine === 'openai') {
    const med = (xs) => {
      const v = xs.map((x) => x.r.ms).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)] : null;
    };
    const viaGpt = res.rows.filter((x) => x.r.used === 'openai');
    const clean = res.rows.filter((x) => x.r.used === 'rules (clean line)');
    const fell = res.rows.filter((x) => x.r.used.startsWith('rules') && !/no medicines|saw no medicine|clean line/.test(x.r.used)).length;
    const line = `Routing: ${clean.length} clean line(s) used the rules result at once (median ${med(clean)} ms, no network); ${viaGpt.length} line(s) went to GPT (median ${med(viaGpt)} ms) because of a correction word, an unclear or unmatched name, or a missing field; fell back to rules on ${fell} line(s).`;
    console.log(line);
    md += `${line}\n\n`;
  }
  const misses = res.rows.filter((x) => !x.r.pass);
  if (misses.length) {
    console.log('\nNot exact:');
    md += '<details><summary>Cases that were not an exact match</summary>\n\n| Lang | Sentence | Expected | Got |\n|---|---|---|---|\n';
    for (const { c, r } of misses) {
      const exp = `${r.expected.join('; ') || '(none)'}${c.ask ? ` + ask ${c.ask.join('/')}` : ''}`;
      const got = `${r.got.join('; ') || '(none)'}${r.asked.length ? ` + asked ${r.asked.join('/')}` : ''}${r.wrongDrugs.length ? ` **wrong drug: ${r.wrongDrugs.join(', ')}**` : ''}`;
      console.log(`  [${c.lang}] ${c.text}\n     expected: ${exp}\n     got:      ${got}${res.engine === 'openai' ? ` [${r.used}]` : ''}`);
      md += `| ${c.lang} | ${c.text.replace(/\|/g, '/')} | ${exp} | ${got} |\n`;
    }
    md += '\n</details>\n\n';
  }
  return `<!-- engine:${res.engine} -->\n${md}<!-- /engine -->\n`;
}

/** Replace one engine block inside a section, keeping the other engine's block from the old file. */
function mergeEngines(oldSection, newBlocks) {
  const blocks = {};
  for (const m of (oldSection || '').matchAll(/<!-- engine:(\w+) -->\n([\s\S]*?)<!-- \/engine -->\n/g)) blocks[m[1]] = m[0];
  for (const [engine, b] of Object.entries(newBlocks)) blocks[engine] = b;
  if (!newBlocks.openai && blocks.openai && !blocks.openai.includes('_Kept from')) {
    blocks.openai = blocks.openai.replace(/(### [^\n]*\n)/, '$1\n_Kept from the last run with a key; a run without the key only re-scores the rules parser._\n\n');
  }
  return ['rules', 'openai'].filter((e) => blocks[e]).map((e) => blocks[e]).join('\n');
}

const SECTION_TITLES = { before: 'Before any parser change (first, honest run)', after: 'After fixing real parser gaps', latest: 'Latest run' };

async function runSet(name) {
  const set = SETS[name];
  const { cases } = JSON.parse(fs.readFileSync(path.join(root, set.file), 'utf8'));
  const newBlocks = {};
  let wrong = 0;
  for (const engine of engines) {
    const res = await evaluate(cases, engine);
    newBlocks[engine] = engineBlock(res);
    wrong += res.total.wrong;
  }
  const file = path.join(root, set.results);
  const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const sections = {};
  for (const m of prev.matchAll(/<!-- section:(\w+) -->\n([\s\S]*?)<!-- \/section -->\n/g)) sections[m[1]] = m[2];
  // Held-out: the very first run is the baseline ("before"); every later run is "after".
  const sectionLabel = name === 'main' ? 'latest' : labelArg || (sections.before ? 'after' : 'before');
  const old = sections[sectionLabel];
  if (sectionLabel === 'before' && old && /<!-- engine:/.test(old) && !argv.includes('--overwrite-before')) {
    // The first run is the honest baseline: never silently overwrite it.
    const hasEngine = (e) => old.includes(`<!-- engine:${e} -->`);
    for (const e of Object.keys(newBlocks)) if (hasEngine(e)) delete newBlocks[e];
    if (!Object.keys(newBlocks).length) console.log(`\n(${set.results}: the "before" section already has these engines; kept as it was)`);
  }
  const body = mergeEngines(old, newBlocks);
  sections[sectionLabel] = `## ${SECTION_TITLES[sectionLabel] || sectionLabel}\n\n_Run on ${today}${useOpenAI ? ` with ${config.models.llm}` : ''}._\n\n${body}`;
  const order = ['before', 'after', 'latest'].filter((k) => sections[k]);
  const intro = name === 'main'
    ? `# ${set.title}\n\n${cases.length} sentences (Marathi in Roman and Devanagari, Hindi / Hinglish, English), including self-corrections, brands, syrups, removals, lines with no medicine, and unclear names that must be asked, not guessed. Generated by \`npm run eval\` (add \`-- --openai\` for OpenAI understanding).\n\nA case passes when the draft afterwards has exactly the expected medicines with the right strength, frequency, duration and food (missing ones stay empty), and unclear names are flagged for confirmation. **Wrong drugs saved** counts medicines that ended up in the draft without being meant and without a confirmation flag; it must be 0.\n\n`
    : `# ${set.title}\n\n${cases.length} sentences written by someone other than the parser's author ([test/eval/heldout.json](../test/eval/heldout.json)), not used to tune the parser before the first run. Fields not said must stay empty; brands are checked where given. **Wrong drugs saved** must be 0.\n\nThe first run is kept exactly as it came out. The gaps it exposed were then fixed with general rules (night / SOS words, ORS and packets, alternatives such as \"X ya Y… X 200\", the fuller brand form), not per-sentence changes; even so, the \"after\" numbers are no longer on unseen sentences.\n\nGenerated by \`npm run eval -- --set heldout --label before|after\` (add \`--openai\` for OpenAI understanding).\n\n`;
  fs.writeFileSync(file, intro + order.map((k) => `<!-- section:${k} -->\n${sections[k]}<!-- /section -->\n`).join('\n'));
  console.log(`\nWrote ${set.results}`);
  return wrong;
}

let wrong = 0;
for (const name of which === 'all' ? ['main', 'heldout'] : [which]) {
  console.log(`\n######## ${SETS[name].title} (${SETS[name].file}) ########`);
  wrong += await runSet(name);
}
process.exit(wrong ? 1 : 0);
