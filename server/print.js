// A4 print views (server-rendered HTML, black and white): prescription and documents.
// GENERIC NAME IN CAPITALS + strength, brand in brackets if the doctor said one.
import { printName } from './drugs.js';
import { qrSvg, QR_CAPTION } from './qr.js';
import { printLine, SLOT_LABEL } from './lang.js';
import { doseIconsSvg } from './doseicons.js';

const esc = (v) =>
  String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
}
export function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen'];
const inWords = (n) => WORDS[n] || String(n);

const SLOT = ['Morning', 'Afternoon', 'Night'];
export function whenText(freq) {
  if (!freq) return '—';
  if (freq === 'SOS') return 'When needed (SOS)';
  if (freq === 'Weekly') return 'Once a week';
  const parts = freq.split('-');
  if (parts.length === 4) return `${freq} (four times a day)`;
  if (parts.length === 3) {
    const slots = parts.map((x, i) => (x !== '0' ? `${SLOT[i]}${x !== '1' ? ` ×${x}` : ''}` : null)).filter(Boolean);
    return `${freq} <span class="sub">(${slots.join(', ').toLowerCase()})</span>`;
  }
  return esc(freq);
}
export const FOOD = { After: 'After food', Before: 'Before food (empty stomach)', Any: 'With or without food' };
export const doseText = (m) => m.dose || (m.form === 'syrup' ? '—' : m.form === 'capsule' ? '1 capsule' : m.form === 'sachet' ? '1 sachet' : '1 tablet');
export const durText = (m) => (m.durationDays != null ? `${m.durationDays} day${m.durationDays === 1 ? '' : 's'}` : m.frequency === 'SOS' ? 'As needed' : '—');
/** One medicine as plain text, the same columns as the printed prescription (for the pharmacy's WhatsApp). */
export function rxText(m) {
  const when = whenText(m.frequency).replace(/<[^>]+>/g, '');
  return [printName(m), doseText(m), when, durText(m), FOOD[m.food] || null, m.notes || null].filter((x) => x && x !== '—').join(' · ');
}

function letterhead(doctor) {
  const c = doctor.clinic;
  return `<header class="lh">
    <div class="lh-left"><div class="clinic">${esc(c.name)}</div><div>${esc(c.address)}</div><div>Phone ${esc(c.phone)} · ${esc(c.timings)}</div></div>
    <div class="lh-right"><div class="dr">${esc(doctor.name)}</div><div>${esc(doctor.qualifications)}</div><div>Reg. No. <strong>${esc(doctor.registrationNo)}</strong></div></div>
  </header>`;
}

function patientLine(p, date) {
  const sex = p.sex === 'M' ? 'Male' : p.sex === 'F' ? 'Female' : '';
  return `<div class="pt">
    <div><span class="k">Patient</span> <strong>${esc(p.name)}</strong>${p.age != null ? `, ${esc(p.age)} y` : ''}${sex ? `, ${sex}` : ''}${p.weightKg ? `, ${esc(p.weightKg)} kg` : ''}</div>
    <div><span class="k">Date</span> ${esc(fmtDate(date))}</div>
  </div>`;
}

/** A saved signature image, only if it is a plain base64 PNG / JPEG data URL. */
export const SIGNATURE_RE = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const approvedFmt = new Intl.DateTimeFormat('en-IN', { timeZone: process.env.CLINIC_TZ || 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
/** "13 Dec 2026, 10:12 am": when the doctor approved this visit. */
export function approvedAtText(session) {
  return session?.approvedAt ? approvedFmt.format(new Date(session.approvedAt)) : null;
}
/**
 * The doctor's signature block. With an uploaded signature: the image above the name. Without one (never
 * compulsory): a clean line to sign by pen. Either way, an approved visit says when and in what it was approved.
 */
function signature(doctor, session = null) {
  const img = doctor.signature && SIGNATURE_RE.test(doctor.signature) ? `<img class="sign-img" src="${doctor.signature}" alt="Signature of ${esc(doctor.name)}">` : '';
  const when = approvedAtText(session);
  return `<div class="sign ${img ? 'has-img' : ''}">${img}<div class="sign-line"></div><div><strong>${esc(doctor.name)}</strong></div><div>${esc(doctor.qualifications)} · Reg. No. ${esc(doctor.registrationNo)}</div>${when ? `<div class="sign-note">Approved in Sanvaad Rx on ${esc(when)}</div>` : ''}</div>`;
}

function page(title, body, { draft = false } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  @page { size: A4; margin: 14mm 14mm 16mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Noto Sans', 'Segoe UI', system-ui, -apple-system, 'Noto Sans Devanagari', 'Kohinoor Devanagari', sans-serif; color: #000; font-size: 11.5pt; line-height: 1.4; margin: 0; background: #fff; }
  .sheet { max-width: 182mm; margin: 0 auto; padding: 8mm 0; position: relative; min-height: 260mm; display: flex; flex-direction: column; }
  .lh { display: flex; justify-content: space-between; gap: 8mm; border-bottom: 2px solid #000; padding-bottom: 3mm; font-size: 9.5pt; }
  .clinic { font-size: 15pt; font-weight: 700; letter-spacing: 0.02em; }
  .dr { font-size: 13pt; font-weight: 700; }
  .lh-right { text-align: right; }
  .pt { display: flex; justify-content: space-between; border-bottom: 1px solid #000; padding: 2.5mm 0; }
  .k { font-size: 8.5pt; text-transform: uppercase; letter-spacing: 0.06em; color: #333; margin-right: 1.5mm; }
  .allergy { border: 1.5px solid #000; padding: 1.5mm 3mm; margin: 3mm 0 1mm; font-weight: 700; }
  h2 { font-size: 10pt; text-transform: uppercase; letter-spacing: 0.08em; margin: 4mm 0 1mm; }
  .rx { font-size: 22pt; font-weight: 700; font-family: Georgia, serif; margin: 3mm 0 0; }
  table { width: 100%; border-collapse: collapse; margin-top: 1mm; }
  th { text-align: left; font-size: 8.5pt; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 1.5px solid #000; padding: 1.5mm 1.5mm; }
  td { border-bottom: 1px solid #999; padding: 2mm 1.5mm; vertical-align: top; }
  td.n { width: 6mm; }
  .med { font-weight: 700; }
  .sub { font-weight: 400; font-size: 9pt; }
  ul { margin: 0; padding-left: 5mm; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 8mm; }
  .sign { margin-top: auto; padding-top: 14mm; text-align: right; font-size: 10pt; }
  .closing { margin-top: auto; display: flex; justify-content: space-between; align-items: flex-end; gap: 8mm; padding-top: 8mm; }
  .closing .sign { margin-top: 0; padding-top: 0; }
  .qr { display: flex; gap: 3mm; align-items: center; font-size: 9pt; max-width: 95mm; }
  .qr svg { width: 26mm; height: 26mm; flex: none; }
  .qr .cap { font-weight: 700; font-size: 10pt; }
  .qr .url { font-size: 7.5pt; word-break: break-all; color: #222; }
  tr.med-row td { border-bottom: 0; padding-bottom: 0.5mm; }
  tr.pl td { padding-top: 0.5mm; }
  .pl-wrap { display: flex; align-items: center; gap: 3mm; }
  .dose-icons { display: inline-flex; gap: 1.6mm; flex: none; }
  .dose-ico { display: inline-flex; flex-direction: column; align-items: center; font-size: 6.5pt; color: #9a9a9a; line-height: 1.05; }
  .dose-ico.on { color: #000; font-weight: 700; }
  .dose-ico svg { width: 6mm; height: 6mm; }
  .pl-text { font-size: 11pt; }
  .sign-line { border-top: 1px solid #000; width: 60mm; margin: 0 0 1.5mm auto; }
  .sign-img { display: block; max-height: 17mm; max-width: 55mm; margin: 0 0 -1mm auto; mix-blend-mode: multiply; }
  .sign.has-img { padding-top: 4mm; }
  .sign-note { font-size: 8pt; color: #444; margin-top: 0.8mm; }
  footer { border-top: 1px solid #000; margin-top: 5mm; padding-top: 2mm; font-size: 8.5pt; display: flex; justify-content: space-between; gap: 4mm; }
  .doc-title { text-align: center; font-size: 15pt; font-weight: 700; letter-spacing: 0.12em; margin: 9mm 0 6mm; text-decoration: underline; }
  .doc-body { font-size: 12pt; line-height: 1.8; text-align: justify; }
  .draft { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; }
  .draft span { font-size: 58pt; font-weight: 800; color: rgba(0,0,0,0.09); transform: rotate(-28deg); letter-spacing: 0.1em; white-space: nowrap; }
  .toolbar { position: sticky; top: 0; background: #f4f6f6; border-bottom: 1px solid #ccc; padding: 8px 12px; display: flex; gap: 8px; font-family: system-ui, sans-serif; font-size: 14px; }
  .toolbar button { font: inherit; padding: 6px 14px; border-radius: 8px; border: 1px solid #0f766e; background: #0f766e; color: #fff; cursor: pointer; }
  @media print { .toolbar { display: none; } .sheet { padding: 0; } }
</style></head><body>
<div class="toolbar"><button type="button" onclick="window.print()">Print</button><span>${draft ? 'Draft preview: approve before handing it over.' : 'A4 · black and white'}</span></div>
<div class="sheet">${draft ? '<div class="draft"><span>DRAFT · NOT APPROVED</span></div>' : ''}${body}</div>
<script>if (window.self !== window.top) document.querySelector('.toolbar').remove();</script></body></html>`;
}

/** Prescription for a visit session (draft or approved). */
export function renderPrescription({ session, patient, doctor, date, link = null, lang = 'en' }) {
  const d = session.draft;
  const allergies = (patient.allergies || []).map((a) => `${a.name}${a.reaction ? ` (${a.reaction.toLowerCase()})` : ''}`);
  const v = d.vitals || {};
  const vitals = [v.bp && `BP ${v.bp} mmHg`, v.tempF && `Temp ${v.tempF} °F`, v.pulse && `Pulse ${v.pulse}/min`, v.spo2 && `SpO₂ ${v.spo2}%`,
    v.fastingSugar && `Fasting sugar ${v.fastingSugar} mg/dL`, v.ppSugar && `PP sugar ${v.ppSugar} mg/dL`, v.randomSugar && `Sugar ${v.randomSugar} mg/dL`, v.weightKg && `Weight ${v.weightKg} kg`].filter(Boolean);
  const complaints = d.complaints.map((c) => c.en || c.original).filter(Boolean);
  const meds = d.medicines.map((m, i) => {
    const name = printName(m);
    const brandAt = m.brand ? name.lastIndexOf(` (${m.brand})`) : -1;
    const main = brandAt > 0 ? name.slice(0, brandAt) : name;
    return `<tr class="med-row"><td class="n">${i + 1}.</td><td><span class="med">${esc(main)}</span>${brandAt > 0 ? ` <span class="sub">(${esc(m.brand)})</span>` : ''}${m.notes ? `<div class="sub">${esc(m.notes)}</div>` : ''}</td>
      <td>${esc(doseText(m))}</td><td>${whenText(m.frequency)}</td><td>${esc(durText(m))}</td><td>${esc(FOOD[m.food] || '—')}</td></tr>
      <tr class="pl"><td></td><td colspan="5"><div class="pl-wrap"><span class="dose-icons">${doseIconsSvg(m, SLOT_LABEL[lang] || SLOT_LABEL.en)}</span><span class="pl-text" lang="${esc(lang)}">${esc(printLine(m, lang))}</span></div></td></tr>`;
  }).join('');
  const advice = d.advice.map((a) => a.text || a.original);
  const fu = d.followUp?.date ? fmtDate(d.followUp.date) : null;

  const nv = session.versions?.length || 0; // versions only ever hold confirmed prescriptions
  const versionNote = nv > 1 ? `<div class="sub" style="text-align:right">Version ${nv} · updated ${esc(fmtDate(session.versions.at(-1).at))}${session.versions.at(-1).reason ? ` · ${esc(session.versions.at(-1).reason)}` : ''}</div>` : '';
  const body = `${letterhead(doctor)}
    ${patientLine(patient, date)}${versionNote}
    <div class="allergy">${allergies.length ? `ALLERGIES: ${esc(allergies.join(', ').toUpperCase())}` : 'Allergies: none known'}</div>
    <div class="grid">
      <div><h2>Complaints</h2>${complaints.length ? `<ul>${complaints.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : '<div>—</div>'}</div>
      <div><h2>Vitals</h2><div>${vitals.length ? esc(vitals.join(' · ')) : '—'}</div>
        ${d.findings.length ? `<h2>Findings</h2><div>${esc(d.findings.join(', '))}</div>` : ''}
        <h2>Diagnosis</h2><div>${esc(d.diagnosis || '—')}</div></div>
    </div>
    <div class="rx">℞</div>
    ${d.medicines.length ? `<table><thead><tr><th></th><th>Medicine</th><th>Dose</th><th>When</th><th>Duration</th><th>Food</th></tr></thead><tbody>${meds}</tbody></table>` : '<p>No medicines.</p>'}
    <div class="grid">
      <div>${d.tests.length ? `<h2>Tests</h2><ul>${d.tests.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
        ${advice.length ? `<h2>Advice</h2><ul>${advice.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}</div>
      <div>${fu ? `<h2>Follow-up</h2><div><strong>${esc(fu)}</strong></div>` : ''}</div>
    </div>
    ${link ? `<div class="closing"><div class="qr">${qrSvg(link, { px: 98, title: 'Patient page QR code' })}<div><div class="cap" lang="${esc(lang)}">${esc(QR_CAPTION[lang] || QR_CAPTION.en)}</div>${lang !== 'en' ? `<div>${esc(QR_CAPTION.en)}</div>` : ''}<div class="url">${esc(link)}</div></div></div>${signature(doctor, session)}</div>` : signature(doctor, session)}
    <footer><span>Generic medicines with the same salt and strength may be used.</span><span>Sanvaad Rx · demo data, fictional</span></footer>`;
  return page(`Prescription · ${patient.name}`, body, { draft: session.status !== 'approved' });
}

const pronoun = (p) => (p.sex === 'M' ? { title: 'Mr.', he: 'He', his: 'his', him: 'him' } : p.sex === 'F' ? { title: 'Ms.', he: 'She', his: 'her', him: 'her' } : { title: '', he: 'The patient', his: 'their', him: 'them' });

/** Medical (or fitness) certificate prefilled from the visit. */
export function renderCertificate({ doc, session, patient, doctor, date }) {
  const pr = pronoun(patient);
  // The certificate's own wording first, then the diagnosis, then the complaint; never a vague placeholder.
  const diagnosis = doc.illness || session.draft.diagnosis || session.draft.complaints.map((c) => c.en).filter(Boolean)[0] || '______________________';
  let text;
  if (doc.kind === 'fitness_certificate') {
    text = `This is to certify that ${pr.title} <strong>${esc(patient.name)}</strong>, aged ${esc(patient.age)} years, is medically fit to resume ${pr.his} normal activities from ${esc(fmtDate(doc.from || date))}.`;
  } else {
    const days = doc.days || null;
    // Standard wording. The leave can start before the date of issue (shown in the header).
    const from = doc.from || date;
    const to = days ? addDays(from, days - 1) : null;
    text = `This is to certify that ${pr.title} <strong>${esc(patient.name)}</strong>, aged ${esc(patient.age)} years, was suffering from <strong>${esc(diagnosis.toLowerCase())}</strong> and was advised ${esc((doc.reason || 'rest').toLowerCase())} for ${days ? `<strong>${esc(days)} (${inWords(days)}) day${days === 1 ? '' : 's'}</strong>, from ${esc(fmtDate(from))} to ${esc(fmtDate(to))}` : '<strong>____ days</strong>, from ________ to ________'}.`;
  }
  const body = `${letterhead(doctor)}
    <div class="pt"><div><span class="k">Certificate No.</span> MC-${esc(session.id.slice(0, 8).toUpperCase())}</div><div><span class="k">Date</span> ${esc(fmtDate(date))}</div></div>
    <div class="doc-title">${doc.kind === 'fitness_certificate' ? 'FITNESS CERTIFICATE' : 'MEDICAL CERTIFICATE'}</div>
    <div class="doc-body">${text}</div>
    <div class="doc-body" style="margin-top:8mm">Identification: ${esc(patient.phone || '—')}${patient.abha === 'linked' ? ' · ABHA linked' : ''}</div>
    ${signature(doctor, session)}
    <footer><span>Issued on the basis of examination on the date above.</span><span>Sanvaad Rx · demo data, fictional</span></footer>`;
  return page(`Certificate · ${patient.name}`, body, { draft: session.status !== 'approved' });
}

/** Referral letter to a specialist, prefilled from the visit and the record. */
export function renderReferral({ doc, session, patient, doctor, date }) {
  const pr = pronoun(patient);
  const d = session.draft;
  const complaints = d.complaints.map((c) => c.en || c.original).filter(Boolean);
  const v = d.vitals || {};
  const vitals = [v.bp && `BP ${v.bp} mmHg`, v.tempF && `temperature ${v.tempF} °F`, v.pulse && `pulse ${v.pulse}/min`, v.weightKg && `weight ${v.weightKg} kg`].filter(Boolean);
  const allergies = (patient.allergies || []).map((a) => `${a.name}${a.reaction ? ` (${a.reaction.toLowerCase()})` : ''}`);
  const regular = (patient.currentMeds || []).filter((m) => !m.course);
  const li = (xs) => (xs.length ? `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<div>None recorded</div>');
  const body = `${letterhead(doctor)}
    <div class="pt"><div><span class="k">Referral</span> RF-${esc(session.id.slice(0, 8).toUpperCase())}</div><div><span class="k">Date</span> ${esc(fmtDate(date))}</div></div>
    <div class="doc-title">REFERRAL LETTER</div>
    <div class="doc-body" style="line-height:1.6">
      <p>To,<br><strong>The Consultant, ${esc(doc.specialty || '________________')}</strong></p>
      <p>Dear Doctor,</p>
      <p>I am referring ${pr.title} <strong>${esc(patient.name)}</strong>, ${esc(patient.age)} years${patient.sex ? `, ${patient.sex === 'M' ? 'male' : 'female'}` : ''}, for your opinion and further management${complaints.length ? ` of <strong>${esc(complaints[0].toLowerCase())}</strong>` : ''}.</p>
    </div>
    <div class="grid">
      <div><h2>Presenting complaints</h2>${li(complaints)}
        <h2>Findings today</h2><div>${esc([...vitals, ...d.findings].join(' · ') || '—')}</div>
        <h2>Diagnosis / impression</h2><div>${esc(d.diagnosis || '—')}</div></div>
      <div><h2>Known conditions</h2>${li((patient.chronic || []).map((c) => `${c.name}${c.since ? ` (since ${c.since})` : ''}`))}
        <h2>Allergies</h2><div><strong>${esc(allergies.join(', ') || 'None known')}</strong></div>
        <h2>Regular medicines</h2>${li(regular.map((m) => `${m.generic} ${m.strength || ''} ${m.frequency || ''}`.trim()))}
        <h2>Given today</h2>${li(d.medicines.map((m) => `${printName(m)} · ${m.frequency || ''}${m.durationDays ? ` × ${m.durationDays} days` : ''}`))}</div>
    </div>
    <div class="doc-body" style="margin-top:6mm">Thank you for seeing ${pr.him}.</div>
    ${signature(doctor, session)}
    <footer><span>Please send your findings back with the patient.</span><span>Sanvaad Rx · demo data, fictional</span></footer>`;
  return page(`Referral · ${patient.name}`, body, { draft: session.status !== 'approved' });
}

const FASTING = /fasting|lipid|sugar/i;
/** Lab order for the tests in the visit. */
export function renderLabOrder({ session, patient, doctor, date }) {
  const d = session.draft;
  const fasting = d.tests.some((t) => FASTING.test(t));
  const body = `${letterhead(doctor)}
    ${patientLine(patient, date)}
    <div class="doc-title">LAB ORDER</div>
    <table><thead><tr><th></th><th>Test</th><th>Notes</th></tr></thead><tbody>
      ${d.tests.map((t, i) => `<tr><td class="n">☐</td><td class="med">${esc(t)}</td><td>${FASTING.test(t) ? 'Fasting sample (10–12 h, water allowed)' : ''}</td></tr>`).join('')}
    </tbody></table>
    <h2>Clinical notes</h2><div>${esc([d.diagnosis, ...d.complaints.filter((c) => c.source !== 'voice-reply').map((c) => c.en)].filter(Boolean).join(' · ') || '—')}</div>
    ${fasting ? '<div class="allergy" style="font-weight:600">Fasting required for some tests: nothing to eat for 10–12 hours before the sample; water is fine.</div>' : ''}
    <h2>Report to</h2><div>${esc(doctor.name)}, ${esc(doctor.clinic.name)} · ${esc(doctor.clinic.phone)}</div>
    ${signature(doctor, session)}
    <footer><span>Order ID LB-${esc(session.id.slice(0, 8).toUpperCase())}</span><span>Sanvaad Rx · demo data, fictional</span></footer>`;
  return page(`Lab order · ${patient.name}`, body, { draft: session.status !== 'approved' });
}

export const DOC_LABEL = { medical_certificate: 'Medical certificate', fitness_certificate: 'Fitness certificate', referral: 'Referral letter', lab_order: 'Lab order' };
