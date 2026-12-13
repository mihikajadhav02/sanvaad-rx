// A4 prescription as a real PDF (pdfkit, built-in Helvetica). Same content as the print view:
// letterhead with registration number, allergies in bold, GENERIC CAPITALS + strength (Brand),
// dose / when / duration / food, tests, advice, follow-up, signature, generics footer.
import { SIGNATURE_RE, approvedAtText } from './print.js';
import PDFDocument from 'pdfkit';
import { printName } from './drugs.js';
import { transliterate, DEVANAGARI } from './text.js';
import { fmtDate, whenText as whenHtml, FOOD, doseText, durText } from './print.js';
import { drawQrPdf, QR_CAPTION } from './qr.js';
import { printLine, SLOT_LABEL } from './lang.js';
import { drawDoseIconsPdf } from './doseicons.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Noto Sans Devanagari (SIL Open Font License, server/fonts/OFL.txt) for the patient-language lines.
const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fonts');
const DEVA_FONT = { regular: path.join(FONT_DIR, 'NotoSansDevanagari-Regular.ttf'), bold: path.join(FONT_DIR, 'NotoSansDevanagari-Bold.ttf') };

// Built-in PDF fonts cover Latin-1 only: transliterate Devanagari and map the few symbols we use.
const SAFE = new Set('–—‘’“”•…'.split(''));
export function pdfText(v) {
  let s = String(v ?? '');
  if (DEVANAGARI.test(s)) s = transliterate(s);
  s = s.replace(/₂/g, '2').replace(/→/g, '->').replace(/☐/g, '[ ]').replace(/×/g, 'x');
  return [...s].filter((c) => c.charCodeAt(0) <= 0xff || SAFE.has(c)).join('');
}

// The same words as the HTML print (one source), without its markup.
const whenText = (freq) => whenHtml(freq).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');

/**
 * Text that may mix scripts, drawn in runs: Latin letters in Helvetica, Devanagari (with the digits and
 * punctuation around it) in Noto Sans Devanagari, which has no Latin letters. So a Hindi name, advice
 * or "दस ml" prints as written, never transliterated or with a blank gap.
 */
const DEVA_CH = /[\u0900-\u097F\u200c\u200d]/;
export function scriptRuns(s) {
  const out = [];
  for (const ch of String(s ?? '').replace(/\p{Extended_Pictographic}|\uFE0F/gu, '')) {
    // Only plain ASCII digits, spaces and punctuation (which Noto Devanagari has) go with either script;
    // any other symbol ("·", "•", "°") is Latin-1 for Helvetica.
    const kind = DEVA_CH.test(ch) || ch === '।' ? 'deva' : /^[\s0-9.,:;()\/+\-'"!?%]$/.test(ch) ? null : 'latin';
    const last = out.at(-1);
    if (last && (kind === null || kind === last.kind)) last.text += ch;
    else out.push({ kind: kind || 'latin', text: ch });
  }
  return out.map((r) => ({ ...r, text: r.kind === 'latin' ? pdfText(r.text) : r.text })).filter((r) => r.text);
}

export function pdfFilename(patient, date) {
  return `${String(patient.name).trim().replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'patient'}-${date}.pdf`;
}

/** Returns a Buffer with the A4 PDF. */
export function prescriptionPdf({ session, patient, doctor, date, link = null, lang = 'en' }) {
  const d = session.draft;
  const doc = new PDFDocument({ size: 'A4', margins: { top: 42, bottom: 42, left: 44, right: 44 }, info: { Title: `Prescription - ${patient.name}`, Author: doctor.name, Subject: 'Prescription (demo data, fictional)' } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  doc.registerFont('Deva', DEVA_FONT.regular);
  doc.registerFont('Deva-Bold', DEVA_FONT.bold);
  const L10n = ['mr', 'hi'].includes(lang) ? lang : 'en';
  // Patient-language text: Devanagari font for mr/hi (no transliteration), Helvetica for English.
  const local = (bold = false) => (L10n === 'en' ? (bold ? 'Helvetica-Bold' : 'Helvetica') : bold ? 'Deva-Bold' : 'Deva');
  const W = doc.page.width - 88;
  const L = 44;
  const t = (s) => pdfText(s);
  /** Mixed-script text at (x, y) or at the cursor; same options as doc.text. */
  const mixed = (s, x, y, opts = {}, { bold = false, size = null } = {}) => {
    // A block of lines flowing down the page: line by line, each moved whole to a new page if it does
    // not fit (a page break inside a mixed-script line would lose its place and its font).
    if (String(s ?? '').includes('\n') && y === doc.y) {
      for (const one of String(s).split('\n')) mixed(one, x, doc.y, opts, { bold, size });
      return;
    }
    if (y === doc.y) {
      if (size) doc.fontSize(size);
      const h = doc.heightOfString(pdfText(s) || 'x', { width: opts.width }) * 1.5; // Devanagari lines are taller
      if (doc.y + h > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        y = doc.y;
      }
    }
    const rs = scriptRuns(s);
    if (!rs.length) rs.push({ kind: 'latin', text: '' });
    rs.forEach((r, i) => {
      doc.font(r.kind === 'deva' ? (bold ? 'Deva-Bold' : 'Deva') : bold ? 'Helvetica-Bold' : 'Helvetica');
      if (size) doc.fontSize(size);
      const o = { ...opts, continued: i < rs.length - 1 };
      if (i === 0 && x != null) doc.text(r.text, x, y, o);
      else doc.text(r.text, o);
    });
  };
  // Every page after the first starts with who and when (a loose page 2 is still this patient's).
  let page = 1;
  doc.on('pageAdded', () => {
    page += 1;
    // Drawn run by run without line wrapping, and the font put back: a line that was being written
    // when the page broke carries on in its own font.
    const keepFont = doc._font;
    const keepSize = doc._fontSize;
    const y = doc.page.margins.top;
    let x = L;
    for (const r of scriptRuns(`${patient.name} · ${fmtDate(date)} · page ${page}`)) {
      doc.font(r.kind === 'deva' ? 'Deva' : 'Helvetica').fontSize(8);
      doc.text(r.text, x, y - 14, { lineBreak: false });
      x += doc.widthOfString(r.text);
    }
    doc._font = keepFont;
    doc.fontSize(keepSize);
    doc.x = L;
    doc.y = y + 4;
  });

  // Letterhead
  const c = doctor.clinic;
  const top = doc.y;
  doc.font('Helvetica-Bold').fontSize(15).text(t(c.name), L, top, { width: W * 0.58 });
  doc.font('Helvetica').fontSize(8.5).text(t(c.address), { width: W * 0.58 }).text(t(`Phone ${c.phone} · ${c.timings}`), { width: W * 0.58 });
  const leftBottom = doc.y;
  doc.font('Helvetica-Bold').fontSize(12.5).text(t(doctor.name), L + W * 0.55, top, { width: W * 0.45, align: 'right' });
  doc.font('Helvetica').fontSize(8.5).text(t(doctor.qualifications), { width: W * 0.45, align: 'right' });
  doc.font('Helvetica-Bold').text(t(`Reg. No. ${doctor.registrationNo}`), { width: W * 0.45, align: 'right' });
  doc.y = Math.max(leftBottom, doc.y) + 5;
  doc.moveTo(L, doc.y).lineTo(L + W, doc.y).lineWidth(1.5).stroke();
  doc.moveDown(0.5);

  // Patient line
  const sex = patient.sex === 'M' ? 'Male' : patient.sex === 'F' ? 'Female' : '';
  const y0 = doc.y;
  mixed(`Patient: ${patient.name}${patient.age != null ? `, ${patient.age} y` : ''}${sex ? `, ${sex}` : ''}${patient.weightKg ? `, ${patient.weightKg} kg` : ''}`, L, y0, { width: W * 0.7 }, { size: 10 });
  const yAfterName = doc.y;
  doc.font('Helvetica').fontSize(10).text(t(`Date: ${fmtDate(date)}`), L + W * 0.7, y0, { width: W * 0.3, align: 'right' });
  // An amended prescription says so, as on the A4 print.
  const nv = session.versions?.length || 0;
  if (nv > 1) {
    const last = session.versions.at(-1);
    mixed(`Version ${nv} · updated ${fmtDate(last.at)}${last.reason ? ` · ${last.reason}` : ''}`, L + W * 0.4, doc.y, { width: W * 0.6, align: 'right' }, { size: 8.5 });
  }
  doc.y = Math.max(doc.y, yAfterName);
  doc.moveDown(0.5);

  // Allergies box
  const allergies = (patient.allergies || []).map((a) => `${a.name}${a.reaction ? ` (${a.reaction.toLowerCase()})` : ''}`);
  const by = doc.y;
  const atext = allergies.length ? `ALLERGIES: ${allergies.join(', ').toUpperCase()}` : 'Allergies: none known';
  doc.font(allergies.length ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
  const ah = doc.heightOfString(t(atext), { width: W - 12 }) + 10;
  doc.rect(L, by, W, ah).lineWidth(1.2).stroke();
  doc.text(t(atext), L + 6, by + 5, { width: W - 12 });
  doc.y = by + ah + 8;

  const section = (title) => {
    doc.moveDown(0.3);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#000').text(title.toUpperCase(), L, doc.y, { characterSpacing: 0.8 });
    doc.font('Helvetica').fontSize(10);
  };

  const complaints = d.complaints.map((x) => x.en || x.original).filter(Boolean);
  const v = d.vitals || {};
  const vitals = [v.bp && `BP ${v.bp} mmHg`, v.tempF && `Temp ${v.tempF} °F`, v.pulse && `Pulse ${v.pulse}/min`, v.spo2 && `SpO2 ${v.spo2}%`, v.fastingSugar && `Fasting sugar ${v.fastingSugar}`, v.randomSugar && `Sugar ${v.randomSugar}`, v.weightKg && `Weight ${v.weightKg} kg`].filter(Boolean);
  section('Complaints');
  mixed(complaints.length ? complaints.map((x) => `• ${x}`).join('\n') : '-', L, doc.y, { width: W }, { size: 10 });
  section('Vitals');
  doc.text(t(vitals.join(' · ') || '-'), { width: W });
  if (d.findings.length) {
    section('Findings');
    mixed(d.findings.join(', '), L, doc.y, { width: W }, { size: 10 });
  }
  section('Diagnosis');
  mixed(d.diagnosis || '-', L, doc.y, { width: W }, { size: 10 });

  // Rx table
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(18).text('Rx', L);
  const cols = [{ k: '#', w: 24 }, { k: 'Medicine', w: W * 0.36 }, { k: 'Dose', w: W * 0.11 }, { k: 'When', w: W * 0.24 }, { k: 'Duration', w: W * 0.11 }];
  cols.push({ k: 'Food', w: W - cols.reduce((s, x) => s + x.w, 0) });
  const row = (cells, { bold = false, header = false, line = null } = {}) => {
    if (line && doc.y > doc.page.height - 120) doc.addPage();
    const yy = doc.y;
    let x = L;
    let h = 0;
    cells.forEach((cell, i) => {
      doc.font(header ? 'Helvetica-Bold' : i === 1 && bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(header ? 8 : 9.5);
      h = Math.max(h, doc.heightOfString(t(cell), { width: cols[i].w - 6 }));
    });
    cells.forEach((cell, i) => {
      doc.font(header ? 'Helvetica-Bold' : i === 1 && bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(header ? 8 : 9.5);
      doc.text(t(cell), x + 2, yy + 3, { width: cols[i].w - 6 });
      x += cols[i].w;
    });
    doc.y = yy + h + 7;
    if (line) {
      // Picture chart (sunrise / high sun / moon) + one line in the patient's language.
      const iy = doc.y - 2;
      const x0 = L + cols[0].w + 2;
      const iw = drawDoseIconsPdf(doc, line, x0, iy, 13, 5);
      const labels = SLOT_LABEL[L10n];
      doc.font(local()).fontSize(5.5).fillColor('#555');
      labels.forEach((lb, k) => doc.text(lb, x0 + k * 18 - 3, iy + 13.5, { width: 19, align: 'center', lineBreak: false }));
      doc.fillColor('#000').font(local()).fontSize(L10n === 'en' ? 9.5 : 10.5);
      mixed(printLine(line, L10n), x0 + iw + 10, iy + 1, { width: W - (x0 - L) - iw - 12 }, { size: L10n === 'en' ? 9.5 : 10.5 });
      doc.y = Math.max(doc.y, iy + 22) + 4;
    }
    doc.moveTo(L, doc.y - 2).lineTo(L + W, doc.y - 2).lineWidth(header ? 1.2 : 0.5).strokeColor(header ? '#000' : '#888').stroke().strokeColor('#000');
  };
  row(cols.map((x) => x.k.toUpperCase()), { header: true });
  d.medicines.forEach((m, i) => {
    // Dose, when, duration and food in the A4 print's own words (one source: print.js).
    const dash = (x) => (x === '—' ? '-' : x);
    row([`${i + 1}.`, printName(m), dash(doseText(m)), dash(whenText(m.frequency)), dash(durText(m)), FOOD[m.food] || '-'], { bold: true, line: m });
  });
  if (!d.medicines.length) doc.font('Helvetica').fontSize(10).text('No medicines.', L);

  if (d.tests.length) {
    section('Tests');
    mixed(d.tests.map((x) => `• ${x}`).join('\n'), L, doc.y, { width: W }, { size: 10 });
  }
  const advice = d.advice.map((a) => a.text || a.original).filter(Boolean);
  if (advice.length) {
    section('Advice');
    mixed(advice.map((x) => `• ${x}`).join('\n'), L, doc.y, { width: W }, { size: 10 });
  }
  if (d.followUp?.date) {
    section('Follow-up');
    doc.font('Helvetica-Bold').text(t(fmtDate(d.followUp.date)));
  }

  // Signature and footer near the bottom of the page (a new page if the content is long).
  if (doc.y > doc.page.height - 190) doc.addPage();
  const sigY = Math.max(doc.y + 30, doc.page.height - 150);
  if (link) {
    // QR code to the patient's own page, bottom left.
    const qs = 76;
    const qy = sigY - 46;
    drawQrPdf(doc, link, L, qy, qs);
    doc.font(local(true)).fontSize(L10n === 'en' ? 9 : 10).fillColor('#000').text(L10n === 'en' ? QR_CAPTION.en : QR_CAPTION[L10n], L + qs + 6, qy + 6, { width: 200 });
    if (L10n !== 'en') doc.font('Helvetica').fontSize(8).text(QR_CAPTION.en, L + qs + 6, doc.y, { width: 200 });
    doc.font('Helvetica').fontSize(7).text(t(link), L + qs + 6, doc.y + 2, { width: 200 });
  }
  // Signature: the uploaded image if there is one (never compulsory), otherwise a line to sign by pen.
  if (doctor.signature && SIGNATURE_RE.test(doctor.signature)) {
    try {
      doc.image(Buffer.from(doctor.signature.split(',')[1], 'base64'), L + W - 170, sigY - 44, { fit: [170, 40], align: 'right', valign: 'bottom' });
    } catch {
      /* unreadable image: the pen line still prints */
    }
  }
  doc.moveTo(L + W - 190, sigY).lineTo(L + W, sigY).lineWidth(0.8).stroke();
  doc.font('Helvetica-Bold').fontSize(10).text(t(doctor.name), L + W - 260, sigY + 4, { width: 260, align: 'right' });
  doc.font('Helvetica').fontSize(8.5).text(t(`${doctor.qualifications} · Reg. No. ${doctor.registrationNo}`), L + W - 260, doc.y, { width: 260, align: 'right' });
  const approved = approvedAtText(session);
  if (approved) doc.fontSize(7.5).fillColor('#444').text(t(`Approved in Sanvaad Rx on ${approved}`), L + W - 260, doc.y + 1, { width: 260, align: 'right' }).fillColor('#000');
  const fy = doc.page.height - 70;
  doc.moveTo(L, fy).lineTo(L + W, fy).lineWidth(0.8).stroke();
  doc.fontSize(8).text('Generic medicines with the same salt and strength may be used.', L, fy + 5, { width: W * 0.65 });
  doc.text('Sanvaad Rx · demo data, fictional', L + W * 0.65, fy + 5, { width: W * 0.35, align: 'right' });
  doc.end();
  return done;
}
