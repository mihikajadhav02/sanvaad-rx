// Static checks that would have caught a broken workspace start-up: every element the scripts wire
// exists in the page (or is created by the script), and no <form> is nested in another (the HTML
// parser silently drops the inner one, which broke Settings -> Clinic and doctor once).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

for (const [js, html] of [['public/js/app.js', 'public/index.html'], ['public/js/patient.js', 'public/patient.html']]) {
  test(`${js}: every #id it looks up is in ${html} or created by the script`, () => {
    const src = read(js);
    const page = read(html);
    const ids = [...new Set([...src.matchAll(/\$\('#([\w-]+)/g)].map((m) => m[1]))];
    const inPage = new Set([...page.matchAll(/id="([\w-]+)"/g)].map((m) => m[1]));
    const created = new Set([...src.matchAll(/id="([\w-]+)"/g), ...src.matchAll(/\.id = '([\w-]+)'/g)].map((m) => m[1]));
    const missing = ids.filter((id) => !inPage.has(id) && !created.has(id));
    assert.deepEqual(missing, []);
  });

  test(`${html}: no <form> nested inside another`, () => {
    let depth = 0;
    for (const m of read(html).replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)form\b/g)) {
      depth += m[1] ? -1 : 1;
      assert.ok(depth <= 1, 'nested <form>');
    }
    assert.equal(depth, 0);
  });
}
