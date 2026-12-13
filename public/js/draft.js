// Renders the prescription draft with safety flags. Missing fields are yellow, never guessed.
import { esc, fmtDate } from './util.js';

const FOOD = { After: 'after food', Before: 'before food', Any: 'any time' };
const VITAL_LABEL = { bp: 'BP', tempF: 'temp', pulse: 'pulse', spo2: 'SpO₂', fastingSugar: 'fasting sugar', ppSugar: 'PP sugar', randomSugar: 'sugar', weightKg: 'weight' };
const DOC_LABEL = { medical_certificate: 'Medical certificate', fitness_certificate: 'Fitness certificate', referral: 'Referral letter', lab_order: 'Lab order' };

function cell(value, missing) {
  return missing ? '<td class="missing" title="Please confirm">?</td>' : `<td>${value}</td>`;
}

export function printName(m) {
  return `${esc(String(m.generic).toUpperCase())}${m.form === 'syrup' ? ' SYRUP' : ''}${m.strength ? ` ${esc(m.strength)}` : ''}`;
}

// Colour is never the only signal: every flag starts with a word.
const SEVERITY_WORD = { red: '⛔ Must fix', amber: '⚠ Check', yellow: '✎ Fill in' };

function flagHtml(f) {
  return `<div class="flag flag-${esc(f.severity)} ${f.overridden ? 'flag-overridden' : ''}" data-flag-id="${esc(f.id)}">
    <span class="flag-see">⛔ Must fix · see the alert above</span>
    <span class="flag-dot" aria-hidden="true"></span>
    <span class="flag-sev">${f.overridden ? 'Overridden' : SEVERITY_WORD[f.severity] || 'Note'}:</span>
    <span class="flag-msg">${esc(f.message)}${f.overridden ? ` <em>Overridden: ${esc(f.overrideReason)}</em>` : ''}</span>
    ${(f.alert || f.code === 'weight_needed') && !f.overridden && f.medId && !flagHtml.locked ? `<button type="button" class="btn-link" data-change-med="${esc(f.medId)}">Change</button>` : ''}
    ${f.code === 'not_in_list' && !flagHtml.locked ? `<button type="button" class="btn-link" data-own-med="${esc(f.medId)}">Add to my medicines</button>` : ''}
    ${(f.alert || f.severity === 'red') && !f.overridden && f.code !== 'ambiguous' && !flagHtml.locked ? `<button type="button" class="btn-link" data-override="${esc(f.id)}">Override with reason…</button>` : ''}
  </div>`;
}

/** Must-fix and fill-in flags in full; amber "checks" folded into one line (alert fatigue). */
function flagsFolded(list) {
  const amber = list.filter((f) => f.severity === 'amber' && !f.overridden);
  const rest = list.filter((f) => !amber.includes(f));
  return `${rest.map(flagHtml).join('')}${amber.length ? `<details class="flag-fold"><summary>⚠ ${amber.length} check${amber.length > 1 ? 's' : ''}</summary>${amber.map(flagHtml).join('')}</details>` : ''}`;
}

/** Only amber "checks" (folded into one line): shown under the medicine's name, not as a row of their own. */
const amberOnly = (list) => list.length > 0 && list.every((f) => f.severity === 'amber' && !f.overridden);
const SRC_LABEL = { template: 'from template', repeat: 'continued', manual: 'added by tap' };
const srcTag = (m) => (SRC_LABEL[m.source] ? ` <span class="med-src">${SRC_LABEL[m.source]}</span>` : '');
/** Short lists (tests, advice) read on one line, separated by dots, instead of a bulleted column. */
const inline = (xs, render, empty) => (xs.length ? `<span class="inline-list">${xs.map((x) => `<span>${render(x)}</span>`).join('')}</span>` : `<span class="muted">${empty}</span>`);

// ---------------------------------------------------------------- manual editing (tap)
const FREQS = ['1-0-0', '0-1-0', '0-0-1', '1-0-1', '1-1-1', '1-1-1-1', 'SOS', 'Weekly'];
const FREQ_HINT = { '1-0-0': 'morning', '0-1-0': 'afternoon', '0-0-1': 'night', '1-0-1': 'morning + night', '1-1-1': '3× a day', '1-1-1-1': '4× a day', SOS: 'when needed', Weekly: 'once a week' };
const DURS = [[1, '1 day'], [3, '3 days'], [5, '5 days'], [7, '7 days'], [10, '10 days'], [14, '14 days'], [30, '1 month'], [90, '3 months']];
const fmtN = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

function opt(value, label, selected) {
  return `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
}

/** Inline editor row for one medicine (or a new one). Each change saves at once. */
function medEditor(m, drug, { isNew = false, other = {} } = {}) {
  const unit = m?.strengthUnit || drug?.unit || 'mg';
  const strengths = drug ? [...drug.strengths.map((v) => ({ key: `${v}|${drug.unit}|`, label: `${fmtN(v)} ${drug.unit}`, v })), ...(drug.syrups || []).map((sy) => {
    const mm = /(\d+(?:\.\d+)?)\s*mg\s*\/\s*(\d+(?:\.\d+)?)\s*ml/.exec(sy);
    return mm ? { key: `${mm[1]}|mg|${mm[2]}`, label: `${sy} (syrup)`, v: Number(mm[1]), per: Number(mm[2]) } : null;
  }).filter(Boolean)] : [];
  const curKey = m?.strengthValue != null ? `${m.strengthValue}|${m.perMl ? 'mg' : unit}|${m.perMl || ''}` : '';
  const known = strengths.some((x) => x.key === curKey);
  const strengthOther = other.strength || (m?.strengthValue != null && !known);
  const durKnown = m?.durationDays == null || DURS.some(([d]) => d === m.durationDays);
  const durOther = other.duration || !durKnown;
  const syrup = m?.form === 'syrup' || m?.perMl;
  return `<tr class="med-edit" data-edit-med="${esc(isNew ? 'new' : m.id)}"><td></td><td colspan="6">
    <div class="me-grid">
      <label>Medicine<input type="text" data-f="name" list="drug-list" value="${esc(isNew ? '' : m.generic)}" placeholder="Generic or brand, e.g. Paracetamol / Dolo" autocomplete="off" ${isNew ? 'autofocus' : ''}></label>
      <label>Brand (optional)<input type="text" data-f="brand" list="brand-list-${esc(isNew ? 'new' : m.id)}" value="${esc(m?.brand || '')}" ${isNew ? 'disabled' : ''}>
        <datalist id="brand-list-${esc(isNew ? 'new' : m.id)}">${(drug?.brands || []).map((b) => `<option value="${esc(b)}">`).join('')}</datalist></label>
      <label>Strength<select data-f="strength" ${isNew ? 'disabled' : ''}>
        ${opt('', '— please confirm —', m?.strengthValue == null && !strengthOther)}
        ${strengths.map((x) => opt(x.key, x.label, x.key === curKey)).join('')}
        ${opt('other', 'Other…', strengthOther)}</select>
        ${strengthOther ? `<span class="me-other"><input type="number" min="0" step="any" data-f="strengthOther" value="${esc(m?.strengthValue ?? '')}" placeholder="value"> <select data-f="strengthUnit">${['mg', 'mcg', 'IU'].map((u) => opt(u, u, u === unit)).join('')}</select></span>` : ''}</label>
      <label>${syrup ? 'Dose (ml)' : 'Dose'}${syrup
        ? `<input type="number" min="0" step="0.5" data-f="doseMl" value="${esc(m?.doseUnit === 'ml' ? m.doseValue : '')}" ${isNew ? 'disabled' : ''}>`
        : `<select data-f="doseCount" ${isNew ? 'disabled' : ''}>${[[0.5, '½'], [1, '1'], [2, '2']].map(([v, l]) => opt(v, `${l} ${m?.form === 'capsule' ? 'capsule' : 'tablet'}`, (m?.doseValue ?? 1) === v)).join('')}</select>`}</label>
      <label>When<select data-f="frequency" ${isNew ? 'disabled' : ''}>${opt('', '— please confirm —', !m?.frequency)}${FREQS.map((f) => opt(f, `${f} · ${FREQ_HINT[f]}`, m?.frequency === f)).join('')}</select></label>
      <label>Days<select data-f="duration" ${isNew ? 'disabled' : ''}>${opt('', '— please confirm —', m?.durationDays == null && !durOther)}${DURS.map(([d, l]) => opt(d, l, m?.durationDays === d)).join('')}${opt('other', 'Other…', durOther)}</select>
        ${durOther ? `<input type="number" min="1" step="1" data-f="durationOther" value="${esc(m?.durationDays ?? '')}" placeholder="days">` : ''}</label>
      <label>Food<select data-f="food" ${isNew ? 'disabled' : ''}>${opt('', '—', !m?.food)}${opt('Before', 'Before food', m?.food === 'Before')}${opt('After', 'After food', m?.food === 'After')}${opt('Any', 'Any time', m?.food === 'Any')}</select></label>
    </div>
    <div class="me-actions">${isNew ? '<span class="muted small">Type or pick a medicine name, then set the rest.</span>' : '<span class="muted small">Each change is saved and safety-checked at once.</span>'}
      <span>${isNew ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-remove-id="${esc(m.id)}">✕ Remove</button>`}
      <button type="button" class="btn btn-secondary btn-sm" data-edit-done>Done</button></span></div>
  </td></tr>`;
}

/** Click-to-edit boxes for the other fields. */
function boxEditor(name, draft) {
  const v = draft.vitals || {};
  const save = `<div class="be-actions"><button type="button" class="btn btn-ghost btn-sm" data-box-cancel>Cancel</button><button type="button" class="btn btn-primary btn-sm" data-box-save="${esc(name)}">Save</button></div>`;
  if (name === 'vitals') {
    const f = (k, label, ph, type = 'text') => `<label>${label}<input type="${type}" data-v="${k}" value="${esc(v[k] ?? '')}" placeholder="${ph}"></label>`;
    return `<div class="be-grid">${f('bp', 'BP', '120/80')}${f('tempF', 'Temp °F', '98.6', 'number')}${f('pulse', 'Pulse', '80', 'number')}${f('spo2', 'SpO₂ %', '98', 'number')}${f('fastingSugar', 'Fasting sugar', '100', 'number')}${f('randomSugar', 'Sugar', '140', 'number')}${f('weightKg', 'Weight kg', '60', 'number')}</div>${save}`;
  }
  if (name === 'followUp') return `<input type="date" data-box-input value="${esc(draft.followUp?.date || '')}">${save}`;
  if (name === 'advice') return `<textarea data-box-input rows="3" placeholder="One per line">${esc(draft.advice.map((a) => a.text || a.original).join('\n'))}</textarea>${save}`;
  const val = name === 'diagnosis' ? draft.diagnosis || '' : name === 'findings' ? draft.findings.join(', ') : draft.tests.join(', ');
  return `<input type="text" data-box-input value="${esc(val)}" placeholder="${{ diagnosis: 'e.g. Viral fever', tests: 'e.g. CBC, HbA1c, Lipid profile', findings: 'e.g. Throat congested, chest clear', advice: 'e.g. Plenty of water, rest' }[name] || 'Separate with commas'}" ${name === 'tests' ? 'list="test-list"' : ''}>${save}`;
}

export function renderDraft(draft, { flags = [], missing = {}, focusId = null, locked = false, editingMed = null, editingBox = null, drugs = [], other = {} } = {}) {
  if (!draft) return '';
  flagHtml.locked = locked;
  const byMed = {};
  const general = [];
  for (const f of flags) (f.medId ? (byMed[f.medId] ||= []) : general).push(f);
  const drugOf = (g) => drugs.find((d) => d.generic === g) || null;

  const complaints = draft.complaints.length
    ? `<div class="complaint-lines">${draft.complaints
        .map((c) => `<div>${c.en ? esc(c.en) : ''} <span class="muted">“${esc(c.original)}”</span>${c.source === 'voice-reply' ? ` <span class="tag">from patient, ${esc(fmtDate(c.date, { short: true }))}</span>` : ''}</div>`)
        .join('')}</div>`
    : '<span class="missing-text">No complaints yet</span>';

  const v = draft.vitals || {};
  const vitals = [
    v.bp && `BP ${esc(v.bp)}`, v.tempF && `Temp ${esc(v.tempF)}°F`, v.pulse && `Pulse ${esc(v.pulse)}`, v.spo2 && `SpO₂ ${esc(v.spo2)}%`,
    v.fastingSugar && `Fasting sugar ${esc(v.fastingSugar)}`, v.ppSugar && `PP sugar ${esc(v.ppSugar)}`, v.randomSugar && `Sugar ${esc(v.randomSugar)}`,
    v.weightKg && `Weight ${esc(v.weightKg)} kg`,
    v.hba1c && `HbA1c ${esc(v.hba1c)}%`, v.tsh && `TSH ${esc(v.tsh)}`, v.totalCholesterol && `Chol ${esc(v.totalCholesterol)}`,
    v.ldl && `LDL ${esc(v.ldl)}`, v.hdl && `HDL ${esc(v.hdl)}`, v.triglycerides && `TG ${esc(v.triglycerides)}`,
  ].filter(Boolean);
  if (draft.vitalsSource && Object.keys(draft.vitalsSource).length) vitals.push('<span class="tag">some from report photo (checked)</span>');

  const rows = draft.medicines
    .map((m, i) => {
      const miss = missing[m.id] || [];
      const mf = byMed[m.id] || [];
      const worst = mf.find((f) => f.severity === 'red' && !f.overridden) ? 'red' : mf.find((f) => f.severity === 'amber') ? 'amber' : mf.find((f) => f.severity === 'yellow') ? 'yellow' : '';
      const editing = !locked && editingMed === m.id;
      return `<tr class="med-row ${worst ? `row-${worst}` : ''} ${focusId === m.id ? 'focus' : ''} ${editing ? 'editing' : ''}" data-med-id="${esc(m.id)}"${locked ? '' : ` tabindex="0" role="button" aria-expanded="${editing}" aria-label="Edit ${esc(m.generic)}${worst === 'red' ? ' (must fix)' : worst ? ' (check)' : ''}"`} title="${locked ? '' : 'Tap to edit. Voice corrections like “nahi, do baar” also apply to it.'}">
        <td class="num">${i + 1}</td>
        <td><div class="med-name">${printName(m)}${m.brand ? ` <span class="brand">(${esc(m.brand)})</span>` : ''}${srcTag(m)}${m.editedFields?.length ? ' <span class="edited-chip" title="Edited by hand: automatic updates never change it">edited</span>' : ''}</div>
          ${amberOnly(mf) ? flagsFolded(mf) : ''}</td>
        ${cell(esc(m.dose || (m.form === 'syrup' ? '' : '1')), miss.includes('dose in ml'))}
        ${cell(esc(m.frequency), miss.includes('frequency'))}
        ${cell(m.durationDays != null ? `${esc(m.durationDays)} days` : m.frequency === 'SOS' ? 'as needed' : '', miss.includes('duration'))}
        <td class="${m.food || locked ? '' : 'soft-missing'}">${m.food ? esc(FOOD[m.food] || m.food) : locked ? '<span class="muted">—</span>' : 'food?'}</td>
        <td>${locked ? '' : `<button type="button" class="row-remove" data-remove-id="${esc(m.id)}" aria-label="Remove ${esc(m.generic)}" title="Remove">✕</button>`}</td>
      </tr>
      ${editing ? medEditor(m, drugOf(m.generic), { other }) : ''}
      ${mf.length && !amberOnly(mf) ? `<tr class="flag-row"><td></td><td colspan="6">${flagsFolded(mf)}</td></tr>` : ''}`;
    })
    .join('');
  const addRow = locked ? '' : editingMed === 'new'
    ? medEditor(null, null, { isNew: true })
    : '<tr class="add-row"><td></td><td colspan="6"><button type="button" class="btn-link" data-add-med>+ Add medicine</button></td></tr>';

  const list = (xs, render, empty) => (xs.length ? `<ul>${xs.map(render).join('')}</ul>` : `<span class="muted">${empty}</span>`);
  const fu = draft.followUp;
  // A box is click-to-edit unless locked; while editing it shows its editor.
  const box = (name, label, body, { wide = false, extra = '' } = {}) => `<div class="draft-box ${wide ? 'wide' : ''} ${locked ? '' : 'editable'} ${editingBox === name ? 'editing' : ''}" ${locked ? '' : `data-edit-box="${name}" title="Tap to edit" tabindex="0" role="button" aria-label="Edit ${label.replace(/<[^>]+>/g, '')}"`}>
      <div class="draft-label">${label}${extra}${(draft.editedFields || []).includes(name) ? ' <span class="edited-chip" title="Edited by hand: automatic updates never change it">edited by doctor</span>' : ''}${locked || editingBox === name ? '' : ' <span class="edit-hint" aria-hidden="true">✎</span>'}</div>
      <div class="draft-body">${editingBox === name && !locked ? boxEditor(name, draft) : body}</div></div>`;

  // Decluttered: a section shows only once it has something (or is being edited); empty ones are
  // one row of small "+ Vitals / + Diagnosis…" chips. Medicines come straight after complaints.
  const filled = { vitals: vitals.length > 0, findings: draft.findings.length > 0, diagnosis: Boolean(draft.diagnosis), tests: draft.tests.length > 0, advice: draft.advice.length > 0, followUp: Boolean(fu) };
  const shown = (k) => filled[k] || editingBox === k;
  const ADD_LABEL = { vitals: 'Vitals', findings: 'Findings', diagnosis: 'Diagnosis', tests: 'Tests', advice: 'Advice', followUp: 'Follow-up' };
  const empties = locked ? [] : Object.keys(ADD_LABEL).filter((k) => !shown(k));
  const addChips = empties.length ? `<div class="add-chips wide" aria-label="Add a section">${empties.map((k) => `<button type="button" class="add-chip" data-add-box="${k}">+ ${ADD_LABEL[k]}</button>`).join('')}</div>` : '';

  // Two columns on a wide screen: the medicines, and beside them the rest of the prescription.
  return `
  <div class="draft-split">
  <div class="draft-grid draft-main">
    ${locked && !draft.medicines.length ? '' : `<div class="draft-box wide draft-meds" data-box="medicines"><div class="draft-label">Medicines</div><div class="draft-body">
      ${draft.medicines.length || !locked
        ? `<table class="meds"><thead><tr><th></th><th>Medicine</th><th>Dose</th><th>When</th><th>Days</th><th>Food</th><th></th></tr></thead><tbody>${rows}${addRow}</tbody></table>`
        : ''}
      ${flagsFolded(general)}
    </div></div>`}
    ${draft.documents.length ? `<div class="draft-box wide"><div class="draft-label">Documents</div><div class="draft-body">${list(draft.documents, (d, i) => `<li>${esc(DOC_LABEL[d.kind] || d.kind)}${d.days ? `, ${esc(d.days)} day${d.days === 1 ? '' : 's'}` : ''}${d.from ? ` from ${esc(fmtDate(d.from, { short: true }))}` : ''}${d.reason ? `, ${esc(d.reason.toLowerCase())}` : ''}${d.kind === 'referral' ? ` to ${d.specialty ? esc(d.specialty) : '<span class="missing-text">which specialty?</span>'}` : ''}${['medical_certificate', 'fitness_certificate', 'referral'].includes(d.kind) ? ` <button type="button" class="btn-link" data-print-doc="${i}">${locked ? 'Print' : 'Preview'}</button>` : ''}${locked ? '' : ` <button type="button" class="btn-link" data-edit-doc="${i}">Edit</button> <button type="button" class="btn-link" data-remove-doc="${i}">Remove</button>`}</li>`, '')}</div></div>` : ''}
    ${draft.notes.length ? `<div class="draft-box wide"><div class="draft-label">Not understood (kept as notes)</div><div class="draft-body">${list(draft.notes, (n) => `<li class="muted">${esc(n)}</li>`, '')}</div></div>` : ''}
  </div>
  <div class="draft-grid draft-side">
    ${draft.complaints.length ? `<div class="draft-box" data-box="complaints"><div class="draft-label">Complaints</div><div class="draft-body">${complaints}</div></div>` : ''}
    ${shown('vitals') ? box('vitals', 'Vitals', vitals.length ? vitals.join(' · ') : '<span class="muted">–</span>') : ''}
    ${shown('findings') ? box('findings', 'Findings', draft.findings.length ? esc(draft.findings.join(', ')) : '<span class="muted">–</span>') : ''}
    ${shown('diagnosis') ? box('diagnosis', 'Diagnosis', draft.diagnosis ? esc(draft.diagnosis) : '<span class="muted">–</span>') : ''}
    ${shown('tests') ? box('tests', 'Tests', inline(draft.tests, esc, '–'), { extra: draft.tests.length ? ' <button type="button" class="btn-link" data-print-doc="lab" title="Lab order">🖨</button>' : '' }) : ''}
    ${shown('advice') ? box('advice', 'Advice', inline(draft.advice, (a) => (a.text ? esc(a.text) : `<span class="muted">“${esc(a.original)}”</span>`), '–')) : ''}
    ${shown('followUp') ? box('followUp', 'Follow-up', fu ? (fu.date ? esc(fmtDate(fu.date)) : '<span class="missing-text">Date?</span>') + (fu.days ? ` <span class="muted">(${esc(fu.days)} days)</span>` : '') : '<span class="muted">–</span>') : ''}
    ${addChips}
  </div>
  </div>`;
}

/** One short line describing what an utterance changed. */
export function describeChanges(changes, commands = []) {
  const parts = changes.map((c) => {
    switch (c.kind) {
      case 'added': return c.replaces ? `${c.replaces} → ${c.generic}` : `Added ${c.generic}`;
      case 'removed': return c.replacedBy ? null : `Removed ${c.generic}`;
      case 'updated': {
        const F = { strength: 'strength', strengthValue: 'strength', strengthUnit: 'strength', perMl: 'strength', dose: 'dose', doseValue: 'dose', doseUnit: 'dose', frequency: 'when', durationDays: 'days', food: 'food', form: 'form', brand: 'brand' };
        const fields = [...new Set(c.fields.map((f) => F[f] || f))];
        return `${c.generic}: changed ${fields.join(', ') || 'nothing'}`;
      }
      case 'not_found': return `${c.generic} is not in the prescription`;
      case 'no_target': return 'No medicine to change yet';
      case 'template': return c.replaced ? `Template: ${c.name} (replaced ${c.replaced})` : `Template: ${c.name}`;
      case 'allergy': return c.added ? `Allergy added to the record: ${c.name}${c.reaction ? ` (${c.reaction.toLowerCase()})` : ''}` : `${c.name} allergy is already on the record`;
      case 'pregnancy': return null;
      case 'template_not_found': return 'Template not found';
      case 'repeated': return `Continued ${c.added.join(', ') || 'nothing (no regular medicines)'}${c.durationDays ? ` for ${c.durationDays} days` : ''}`;
      case 'vitals': return `Vitals: ${Object.entries(c.vitals).map(([k, v]) => `${VITAL_LABEL[k] || k} ${v}`).join(', ')}`;
      case 'tests': return `Tests: ${c.tests.join(', ')}`;
      case 'follow_up': return `Follow-up ${c.date ? fmtDate(c.date) : '(date?)'}`;
      case 'document': return `Document: ${DOC_LABEL[c.document.kind] || c.document.kind}`;
      case 'complaint': return `Complaint: ${c.text}`;
      case 'advice': return `Advice: ${c.text}`;
      case 'finding': return `Finding: ${c.text}`;
      case 'diagnosis': return `Diagnosis: ${c.text}`;
      case 'note': return `Kept as note: “${c.text}”`;
      default: return null;
    }
  });
  const CMD = { approve: 'Approve', print: 'Print', pdf: 'PDF download', share: 'WhatsApp', next_patient: 'Next patient', readback: 'Read back', explain: 'Explain to patient', new_patient: 'New patient', patient_summary: 'Patient summary', day_summary: 'Aaj ka summary' };
  for (const c of commands) parts.push(`Voice command: ${CMD[c.name] || c.name.replace(/_/g, ' ')}`);
  return parts.filter(Boolean).join(' · ');
}
