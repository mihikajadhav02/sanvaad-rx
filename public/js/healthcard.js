// Renders the health card structure produced by server/healthcard.js.
import { esc, fmtDate, LANG_LABEL } from './util.js';

function sparkline(points) {
  const vals = points.map((p) => p.value).filter((v) => typeof v === 'number');
  if (vals.length < 2) return '';
  const w = 84, h = 24, pad = 3;
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const xy = vals.map((v, i) => [
    pad + (i * (w - 2 * pad)) / (vals.length - 1),
    h - pad - ((v - min) * (h - 2 * pad)) / span,
  ]);
  const d = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const [lx, ly] = xy[xy.length - 1];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">
    <polyline points="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="2.2" fill="currentColor"/></svg>`;
}

function pregnancyHtml(card) {
  const p = card.alerts.pregnancy;
  if (!card.alerts.canBePregnant && !p) return '';
  const cur = !p ? 'unknown' : p.status === 'pregnant' ? `pregnant-${p.trimester || ''}` : 'not pregnant';
  const o = (v, l) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`;
  return `<div class="hc-preg ${p?.status === 'pregnant' ? 'on' : ''}">${p?.status === 'pregnant' ? `<strong>Pregnant${p.trimester ? `, trimester ${esc(p.trimester)}` : ''}</strong>` : 'Pregnancy'}
    <select data-pregnancy aria-label="Pregnancy status">${o('unknown', 'not recorded')}${o('not pregnant', 'not pregnant')}${o('pregnant-', 'pregnant (trimester ?)')}${o('pregnant-1', 'pregnant, T1')}${o('pregnant-2', 'pregnant, T2')}${o('pregnant-3', 'pregnant, T3')}</select></div>`;
}

const list = (items, empty = 'None recorded') =>
  items.length ? `<ul>${items.join('')}</ul>` : `<p class="muted small">${esc(empty)}</p>`;

export function renderHealthCard(card) {
  const h = card.header;
  const fam = h.familyContact;
  const head = `
    <div class="hc-header">
      <div class="hc-name">${esc(h.name)} ${h.isNew ? '<span class="tag tag-new">New</span>' : ''}</div>
      <div class="hc-meta">
        ${esc(h.age)} ${esc(h.sex)}${h.bloodGroup ? ` · ${esc(h.bloodGroup)}` : ''}${h.weightKg ? ` · ${esc(h.weightKg)} kg` : ''}
        · ${esc((h.languages.length ? h.languages : [LANG_LABEL[h.language] || h.language]).join(', '))}
      </div>
      <div class="hc-meta">
        ABHA: <span class="tag ${h.abha === 'linked' ? 'tag-ok' : ''}">${esc(h.abha)}</span>
        ${h.phone ? ` · ${esc(h.phone)}` : ''}
      </div>
      <div class="hc-meta">Last visit: ${h.lastVisit ? esc(fmtDate(h.lastVisit)) : '<span class="muted">first visit</span>'}
        ${fam ? ` · Family: ${esc(fam.name)} (${esc(fam.relation)})` : ''}</div>
    </div>`;

  const alerts = [
    ...card.alerts.allergies.map(
      (a) => `<li class="hc-allergy"><strong>Allergy: ${esc(a.name)}</strong>${a.reaction ? `, ${esc(a.reaction)}` : ''}${a.since ? ` <span class="muted">(${esc(a.since)})</span>` : ''}
        <button type="button" class="hc-x" data-allergy-del="${esc(a.name)}" aria-label="Remove allergy ${esc(a.name)}" title="Remove">✕</button></li>`,
    ),
    ...card.alerts.chronic.map((c) => `<li>${esc(c.name)}${c.since ? ` <span class="muted">since ${esc(c.since)}</span>` : ''}</li>`),
  ];

  const meds = card.currentMeds.map(
    (m) => `<li><span class="generic">${esc(m.generic)}</span>${m.brand ? ` (${esc(m.brand)})` : ''} ${esc(m.strength || '')}
      <span class="muted">· ${esc(m.frequency || '?')}${m.food ? ` · ${esc(m.food.toLowerCase())} food` : ''}${m.since ? ` · since ${esc(/^\d{4}-\d{2}-\d{2}$/.test(m.since) ? fmtDate(m.since) : m.since)}` : ''}${m.till ? ` · ${m.course ? 'course ' : ''}till ${esc(fmtDate(m.till))}` : ''}</span>${m.refill?.alert ? ` <span class="tag tag-refill">${m.refill.daysLeft <= 0 ? 'ran out' : `runs out in ${esc(m.refill.daysLeft)} days`}${m.refill.estimated ? ' (est.)' : ''}</span>` : ''}</li>`,
  );

  const vitals = card.vitals.map(
    (s) => `<li class="vital">
      <span class="vital-label">${esc(s.label)}</span>
      <span class="vital-latest">${esc(s.latest)} <span class="muted small">${esc(s.unit)}</span></span>
      <span class="trend trend-${esc(s.trend.direction)}">${sparkline(s.points)}<span>${esc(s.trend.label)}</span></span>
    </li>`,
  );

  const visits = card.recentVisits.map(
    (v) => `<li><span class="muted">${esc(fmtDate(v.date, { short: true }))}</span> ${esc(v.complaint)} → ${esc(v.treatment)}</li>`,
  );

  const pending = card.pending.map((x) =>
    x.kind === 'voice-reply'
      ? `<li class="voice-reply"><span class="tag">Voice reply · ${esc(fmtDate(x.date, { short: true }))}</span> “${esc(x.text)}”${x.translation ? `<div class="muted small">${esc(x.translation)}</div>` : ''}</li>`
      : `<li><span class="tag">${esc(x.kind)}</span> ${esc(x.text)}</li>`,
  );

  const bg = card.background;
  const background = [
    ...bg.surgeries.map((s) => `<li><span class="muted">Surgery:</span> ${esc(s)}</li>`),
    ...bg.family.map((s) => `<li><span class="muted">Family:</span> ${esc(s)}</li>`),
    ...bg.lifestyle.map((s) => `<li>${esc(s)}</li>`),
  ];

  // Each section opens and closes (like an accordion); what the doctor opened is remembered.
  // Alerts and current medicines start open; the rest start folded with a count.
  const fold = (key, title, body, { count = null, cls = '' } = {}) => `<details class="hc-box hc-fold ${cls}" data-fold="${key}"${foldOpen(key) ? ' open' : ''}>
      <summary><h3>${title}</h3>${count != null ? `<span class="hc-count">${count}</span>` : ''}</summary>
      <div class="hc-fold-body">${body}</div></details>`;
  return `${head}
    ${fold('alerts', 'Alerts', `${list(alerts, 'No allergies or chronic conditions recorded')}<button type="button" class="btn-link hc-add" data-allergy-add>+ Add allergy</button>${pregnancyHtml(card)}`, { count: alerts.length, cls: 'hc-alerts' })}
    ${fold('meds', 'Current medicines', `${list(meds, 'No regular medicines')}${(card.currentMeds || []).some((m) => !m.course) ? '<button type="button" class="btn btn-secondary btn-sm hc-continue" data-continue-meds>Continue these</button>' : ''}`, { count: meds.length })}
    ${pending.length ? fold('pending', 'Pending', list(pending, ''), { count: pending.length, cls: 'hc-pending' }) : ''}
    ${fold('vitals', 'Vitals trend', vitals.length ? `<ul class="vitals">${vitals.join('')}</ul>` : '<p class="muted small">No vitals recorded yet</p>', { count: vitals.length })}
    ${fold('visits', 'Past visits', list(visits, 'No previous visits'), { count: visits.length })}
    ${fold('background', 'Background', list(background, 'No background recorded'), { count: background.length })}`;
}

const FOLD_KEY = 'sanvaad.historyOpen';
const FOLD_DEFAULT = ['alerts', 'meds'];
function foldOpen(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(FOLD_KEY) || 'null');
    return (Array.isArray(saved) ? saved : FOLD_DEFAULT).includes(key);
  } catch {
    return FOLD_DEFAULT.includes(key);
  }
}
/** Remember which history sections are open (call from a 'toggle' listener on the panel). */
export function rememberFold(details) {
  const key = details?.dataset?.fold;
  if (!key) return;
  try {
    const saved = JSON.parse(localStorage.getItem(FOLD_KEY) || 'null');
    const open = new Set(Array.isArray(saved) ? saved : FOLD_DEFAULT);
    if (details.open) open.add(key);
    else open.delete(key);
    localStorage.setItem(FOLD_KEY, JSON.stringify([...open]));
  } catch {
    /* storage blocked: sections just reset next time */
  }
}
