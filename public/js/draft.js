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

function flagHtml(f) {
  return `<div class="flag flag-${esc(f.severity)} ${f.overridden ? 'flag-overridden' : ''}">
    <span class="flag-dot" aria-hidden="true"></span>
    <span class="flag-msg">${esc(f.message)}${f.overridden ? ` <em>Overridden: ${esc(f.overrideReason)}</em>` : ''}</span>
    ${f.severity === 'red' && !f.overridden && f.code !== 'ambiguous' && !flagHtml.locked ? `<button type="button" class="btn-link" data-override="${esc(f.id)}">Override…</button>` : ''}
  </div>`;
}

export function renderDraft(draft, { flags = [], missing = {}, focusId = null, locked = false } = {}) {
  if (!draft) return '';
  flagHtml.locked = locked;
  const byMed = {};
  const general = [];
  for (const f of flags) (f.medId ? (byMed[f.medId] ||= []) : general).push(f);

  const complaints = draft.complaints.length
    ? `<ul>${draft.complaints
        .map((c) => `<li>${c.en ? esc(c.en) : ''} <span class="muted">“${esc(c.original)}”</span>${c.source === 'voice-reply' ? ` <span class="tag">from patient, ${esc(fmtDate(c.date, { short: true }))}</span>` : ''}</li>`)
        .join('')}</ul>`
    : '<span class="missing-text">No complaints yet</span>';

  const v = draft.vitals || {};
  const vitals = [
    v.bp && `BP ${esc(v.bp)}`, v.tempF && `Temp ${esc(v.tempF)}°F`, v.pulse && `Pulse ${esc(v.pulse)}`, v.spo2 && `SpO₂ ${esc(v.spo2)}%`,
    v.fastingSugar && `Fasting sugar ${esc(v.fastingSugar)}`, v.ppSugar && `PP sugar ${esc(v.ppSugar)}`, v.randomSugar && `Sugar ${esc(v.randomSugar)}`,
    v.weightKg && `Weight ${esc(v.weightKg)} kg`,
  ].filter(Boolean);

  const rows = draft.medicines
    .map((m, i) => {
      const miss = missing[m.id] || [];
      const mf = byMed[m.id] || [];
      const worst = mf.find((f) => f.severity === 'red' && !f.overridden) ? 'red' : mf.find((f) => f.severity === 'amber') ? 'amber' : mf.find((f) => f.severity === 'yellow') ? 'yellow' : '';
      return `<tr class="med-row ${worst ? `row-${worst}` : ''} ${focusId === m.id ? 'focus' : ''}" data-med-id="${esc(m.id)}" title="Tap to select: corrections like “nahi, do baar” apply to it">
        <td class="num">${i + 1}</td>
        <td><div class="med-name">${printName(m)}${m.brand ? ` <span class="brand">(${esc(m.brand)})</span>` : ''}</div>
          <div class="muted small">${esc(m.source === 'template' ? 'from template' : m.source === 'repeat' ? 'continued' : '')}</div></td>
        ${cell(esc(m.dose || (m.form === 'syrup' ? '' : '1')), miss.includes('dose in ml'))}
        ${cell(esc(m.frequency), miss.includes('frequency'))}
        ${cell(m.durationDays != null ? `${esc(m.durationDays)} days` : m.frequency === 'SOS' ? 'as needed' : '', miss.includes('duration'))}
        <td class="${m.food ? '' : 'soft-missing'}">${m.food ? esc(FOOD[m.food] || m.food) : 'food?'}</td>
        <td>${locked ? '' : `<button type="button" class="row-remove" data-remove="${esc(m.generic)}" aria-label="Remove ${esc(m.generic)}" title="Remove">✕</button>`}</td>
      </tr>
      ${mf.length ? `<tr class="flag-row"><td></td><td colspan="6">${mf.map(flagHtml).join('')}</td></tr>` : ''}`;
    })
    .join('');

  const list = (xs, render, empty) => (xs.length ? `<ul>${xs.map(render).join('')}</ul>` : `<span class="muted">${empty}</span>`);
  const fu = draft.followUp;

  return `
  <div class="draft-grid">
    <div class="draft-box wide"><div class="draft-label">Complaints</div><div class="draft-body">${complaints}</div></div>
    <div class="draft-box"><div class="draft-label">Vitals</div><div class="draft-body">${vitals.length ? vitals.join(' · ') : '<span class="muted">–</span>'}</div></div>
    <div class="draft-box"><div class="draft-label">Findings</div><div class="draft-body">${draft.findings.length ? esc(draft.findings.join(', ')) : '<span class="muted">–</span>'}</div></div>
    <div class="draft-box"><div class="draft-label">Diagnosis</div><div class="draft-body">${draft.diagnosis ? esc(draft.diagnosis) : '<span class="missing-text">Not stated</span>'}</div></div>
    <div class="draft-box wide"><div class="draft-label">Medicines</div><div class="draft-body">
      ${draft.medicines.length
        ? `<table class="meds"><thead><tr><th></th><th>Medicine</th><th>Dose</th><th>When</th><th>Days</th><th>Food</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
        : '<span class="muted">No medicines yet. Try “Paracetamol 650 teen baar paanch din”.</span>'}
      ${general.map(flagHtml).join('')}
    </div></div>
    <div class="draft-box"><div class="draft-label">Tests${draft.tests.length ? ' <button type="button" class="btn-link" data-print-doc="lab" title="Lab order">🖨</button>' : ''}</div><div class="draft-body">${list(draft.tests, (t) => `<li>${esc(t)}</li>`, '–')}</div></div>
    <div class="draft-box"><div class="draft-label">Advice</div><div class="draft-body">${list(draft.advice, (a) => `<li>${a.text ? esc(a.text) : `<span class="muted">“${esc(a.original)}”</span>`}</li>`, '–')}</div></div>
    <div class="draft-box"><div class="draft-label">Follow-up</div><div class="draft-body">${fu ? (fu.date ? esc(fmtDate(fu.date)) : '<span class="missing-text">Date?</span>') + (fu.days ? ` <span class="muted">(${esc(fu.days)} days)</span>` : '') : '<span class="muted">–</span>'}</div></div>
    ${draft.documents.length ? `<div class="draft-box wide"><div class="draft-label">Documents</div><div class="draft-body">${list(draft.documents, (d, i) => `<li>${['medical_certificate', 'fitness_certificate', 'referral'].includes(d.kind) ? `<button type="button" class="btn-link" data-print-doc="${i}">🖨</button> ` : ''}${esc(DOC_LABEL[d.kind] || d.kind)}${d.days ? `, ${esc(d.days)} days` : ''}${d.reason ? `, ${esc(d.reason.toLowerCase())}` : ''}${d.kind === 'referral' ? ` to ${d.specialty ? esc(d.specialty) : '<span class="missing-text">which specialty?</span>'}` : ''}</li>`, '')}</div></div>` : ''}
    ${draft.notes.length ? `<div class="draft-box wide"><div class="draft-label">Not understood (kept as notes)</div><div class="draft-body">${list(draft.notes, (n) => `<li class="muted">${esc(n)}</li>`, '')}</div></div>` : ''}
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
      case 'template': return `Template: ${c.name}`;
      case 'template_not_found': return 'Template not found';
      case 'repeated': return `Continued ${c.added.join(', ') || 'nothing (no regular medicines)'}${c.durationDays ? ` for ${c.durationDays} days` : ''}`;
      case 'vitals': return `Vitals: ${Object.entries(c.vitals).map(([k, v]) => `${VITAL_LABEL[k] || k} ${v}`).join(', ')}`;
      case 'tests': return `Tests: ${c.tests.join(', ')}`;
      case 'follow_up': return `Follow-up ${c.date || '(date?)'}`;
      case 'document': return `Document: ${DOC_LABEL[c.document.kind] || c.document.kind}`;
      case 'complaint': return `Complaint: ${c.text}`;
      case 'advice': return `Advice: ${c.text}`;
      case 'finding': return `Finding: ${c.text}`;
      case 'diagnosis': return `Diagnosis: ${c.text}`;
      case 'note': return `Kept as note: “${c.text}”`;
      default: return null;
    }
  });
  for (const c of commands) parts.push(`Command: ${c.name.replace(/_/g, ' ')}`);
  return parts.filter(Boolean).join(' · ');
}
