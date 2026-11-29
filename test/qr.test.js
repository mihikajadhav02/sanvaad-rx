// QR code for the patient's page: deterministic, version grows with the link, quiet zone kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix, qrSvg } from '../server/qr.js';

test('QR matrix: same link, same code; finder patterns in three corners', () => {
  const link = 'https://sanvaad-rx.up.railway.app/p/715808a0-fc77-4783-aa84-2e774d4e6418';
  const a = qrMatrix(link);
  const b = qrMatrix(link);
  assert.equal(a.size, b.size);
  assert.ok(a.size >= 25 && a.size <= 45, `size ${a.size}`);
  for (let r = 0; r < a.size; r++) for (let c = 0; c < a.size; c++) assert.equal(a.isDark(r, c), b.isDark(r, c));
  // 7x7 finder squares: dark border at top-left, top-right and bottom-left.
  const n = a.size;
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    for (let i = 0; i < 7; i++) {
      assert.ok(a.isDark(r0, c0 + i) && a.isDark(r0 + 6, c0 + i) && a.isDark(r0 + i, c0) && a.isDark(r0 + i, c0 + 6));
    }
    assert.ok(!a.isDark(r0 + 1, c0 + 1) && a.isDark(r0 + 3, c0 + 3));
  }
});

test('QR SVG: white background, quiet zone, accessible title, escaped', () => {
  const svg = qrSvg('http://localhost:3000/p/x', { px: 120, title: 'Patient page <x>' });
  const n = qrMatrix('http://localhost:3000/p/x').size + 8;
  assert.match(svg, new RegExp(`viewBox="0 0 ${n} ${n}" width="120" height="120"`));
  assert.match(svg, /<rect width="\d+" height="\d+" fill="#fff"\/>/);
  assert.match(svg, /<title>Patient page &lt;x&gt;<\/title>/);
  assert.doesNotMatch(svg, /<x>/);
});
