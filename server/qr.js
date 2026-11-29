// QR code for the patient's own page (/p/<visitId>), drawn as vector squares so it prints sharp
// on A4, in the PDF and on screen. Uses qrcode-generator (MIT, no dependencies, no network).
import qrcode from 'qrcode-generator';
import { config } from './config.js';

/** Base URL for links the patient opens: PUBLIC_URL, else Railway's domain, else this request's host. */
export function publicBase(req) {
  return config.publicUrl || `${req.protocol}://${req.get('host')}`;
}
export const patientLink = (req, visitId) => `${publicBase(req)}/p/${visitId}`;

/** QR module matrix (error correction M: survives a fold or a smudge on paper). */
export function qrMatrix(text) {
  const q = qrcode(0, 'M');
  q.addData(String(text), 'Byte');
  q.make();
  const size = q.getModuleCount();
  return { size, isDark: (r, c) => q.isDark(r, c) };
}

/** Inline SVG (black on white, 4-module quiet zone). `px` is the rendered width. */
export function qrSvg(text, { px = 132, title = 'QR code' } = {}) {
  const { size, isDark } = qrMatrix(text);
  const m = 4;
  let d = '';
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
  const n = size + 2 * m;
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

/** Draw the QR code into a pdfkit document at (x, y), `size` points wide. */
export function drawQrPdf(doc, text, x, y, size) {
  const { size: n, isDark } = qrMatrix(text);
  const m = 4;
  const cell = size / (n + 2 * m);
  doc.save();
  doc.rect(x, y, size, size).fill('#fff');
  doc.fillColor('#000');
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (isDark(r, c)) doc.rect(x + (c + m) * cell, y + (r + m) * cell, cell + 0.05, cell + 0.05);
  doc.fill('#000');
  doc.restore();
}

/** Caption under the QR code, in the patient's language. */
export const QR_CAPTION = {
  mr: 'मोबाईलने स्कॅन करा: तुमची औषधं, आवाजात',
  hi: 'मोबाइल से स्कैन करें: आपकी दवाइयां, आवाज़ में',
  en: 'Scan with your phone: your medicines, read aloud',
};
