// "Take a 2-minute tour": small step-by-step popovers that drive the real UI (clicks and typed lines,
// exactly what a doctor would do), so it works with no key and no microphone.
// queue -> sample visit -> safety flag -> confirm -> patient view -> health card -> day summary.

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(sel, { timeout = 8000, test = (el) => !!el } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const el = $(sel);
    if (test(el)) return el;
    await sleep(120);
  }
  return $(sel);
}
/** Type a line into the transcript box the way a dictation tool would, then press Enter. */
async function typeLine(text, speaker = 'doctor') {
  $(`[data-speaker="${speaker}"]`)?.click();
  const box = $('#transcript-input');
  box.focus();
  box.value = '';
  for (const ch of text) {
    box.value += ch;
    await sleep(14);
  }
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

const STEPS = [
  {
    target: '.queue-panel', title: '1 · Today’s queue',
    text: 'Six fictional patients with real-looking histories. Click a name to start a visit, or ▶ to watch a full sample visit. Let’s open Ramesh (58, penicillin allergy).',
  },
  {
    title: '2 · A visit: just talk (typed here)',
    text: 'Spoken consent comes first. Then doctor and patient simply talk, in Hinglish or Marathi: no Doctor / Patient button. Each line is labelled from its words (tap a label to flip it) and the draft fills itself. The tour types the words you would say.',
    before: async () => {
      [...document.querySelectorAll('.queue-item')].find((b) => /Ramesh/.test(b.textContent))?.click();
      await waitFor('[data-consent="yes"]', { test: (el) => el && el.offsetParent });
      $('[data-consent="yes"]')?.click();
      await sleep(600);
    },
    target: '#live-bar',
  },
  {
    target: '.med-row.row-red', title: '3 · Safety flag',
    text: 'Amoxicillin is a penicillin, and Ramesh is allergic: a quiet red alert appears for you only (never read aloud in front of the patient), with Change and Override with reason. Alerts block confirmation.',
    before: async () => {
      await typeLine('Dolo 650 teen vela paach divas jevnanantar. Amoxicillin 500 teen vela paach divas.');
      await waitFor('.med-row.row-red', { timeout: 6000 });
      $('.med-row.row-red')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      await sleep(500);
    },
  },
  {
    target: '#confirm-dialog .dialog-inner', title: '4 · Fix by voice or tap, Approve, confirm',
    text: '"Amoxicillin hatao, Azithromycin…" swaps it (or tap the row). Approve gives a short readback and this card: nothing prints, downloads or goes on WhatsApp until the doctor confirms.',
    before: async () => {
      await typeLine('Amoxicillin hatao. Azithromycin 500 roz ek vela, teen divas.');
      await waitFor('#btn-approve', { test: (el) => el && !el.disabled });
      await sleep(900);
      $('#btn-approve')?.click();
      await waitFor('#confirm-dialog', { test: (el) => el?.open });
    },
  },
  {
    target: '#patient-dialog .dialog-inner', title: '5 · The patient’s view',
    text: 'After confirmation, one “Hand to patient” panel: Print · PDF · WhatsApp · QR, “Medicines from which shop?” (the patient names it, the clinic sends the shop the prescription), and “Explain to patient”: each medicine in Marathi with a picture dose chart, read aloud.',
    before: async () => {
      $('#btn-confirm-yes')?.click();
      await waitFor('#confirm-qr', { test: (el) => el && !el.hidden });
      await sleep(700);
      $('#confirm-dialog')?.close();
      await sleep(300);
      $('#handoff-explain')?.click();
      await waitFor('#patient-dialog', { test: (el) => el?.open });
      await sleep(900);
    },
  },
  {
    target: '#card', title: '6 · Health card',
    text: 'Updated on confirmation: alerts, current medicines (with refill estimates), vitals trends, recent visits and pending items, ready for the next visit.',
    before: async () => {
      $('#patient-dialog')?.close();
      window.sanvaadShowHistory?.();
      await sleep(300);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
  },
  {
    target: '#day-dialog .dialog-inner', title: '7 · Aaj ka summary',
    text: 'End of the day, also by voice ("Aaj ka summary"): patients seen, allergies caught, prescriptions sent to a shop, time saved, and who is overdue.',
    before: async () => {
      $('#btn-day-summary')?.click();
      await waitFor('#day-dialog', { test: (el) => el?.open });
    },
  },
];

let pop = null;
let i = 0;
let busy = false;

function place() {
  if (!pop) return;
  const step = STEPS[i];
  document.querySelectorAll('.tour-focus').forEach((el) => el.classList.remove('tour-focus'));
  const target = step.target ? $(step.target) : null;
  // A modal dialog makes everything outside it inert: the popover lives inside the open dialog.
  const host = document.querySelector('dialog[open]') || document.body;
  if (pop.parentNode !== host) host.appendChild(pop);
  const W = window.innerWidth;
  const H = window.innerHeight;
  if (!target) {
    const w = Math.min(360, W - 24);
    Object.assign(pop.style, { width: `${w}px`, left: `${(W - w) / 2}px`, top: '90px' });
    return;
  }
  target.classList.add('tour-focus');
  const r = target.getBoundingClientRect();
  // Never cover the thing being explained: beside it (narrowed to fit), else above / below, else a corner.
  const rightRoom = W - r.right - 24;
  const leftRoom = r.left - 24;
  let w = Math.min(360, W - 24);
  let left;
  let top;
  if (rightRoom >= 240 || leftRoom >= 240) {
    w = Math.min(360, Math.max(rightRoom, leftRoom));
    pop.style.width = `${w}px`;
    left = rightRoom >= leftRoom ? r.right + 12 : r.left - w - 12;
    top = Math.min(H - pop.offsetHeight - 12, Math.max(12, r.top));
  } else {
    pop.style.width = `${w}px`;
    const h = pop.offsetHeight;
    left = Math.min(W - w - 12, Math.max(12, r.left));
    if (r.top - h - 12 >= 12) top = r.top - h - 12;
    else if (r.bottom + h + 12 <= H - 12) top = r.bottom + 12;
    else {
      left = 12;
      top = H - h - 12;
    }
  }
  Object.assign(pop.style, { width: `${w}px`, left: `${left}px`, top: `${top}px` });
}

function render() {
  const step = STEPS[i];
  pop.innerHTML = `<div class="tour-title">${step.title}</div><div class="tour-text">${step.text}</div>
    <div class="tour-row"><span class="tour-count">${i + 1} / ${STEPS.length}</span>
    <button type="button" class="btn btn-ghost btn-sm" data-tour="close">End tour</button>
    <button type="button" class="btn btn-primary btn-sm" data-tour="next">${i === STEPS.length - 1 ? 'Done' : 'Next →'}</button></div>`;
  place();
  pop.querySelector('[data-tour="next"]').focus();
}

async function go(n) {
  if (busy) return;
  busy = true;
  try {
    i = n;
    const step = STEPS[i];
    if (pop) pop.classList.add('tour-wait');
    if (step.before) await step.before();
    render();
  } finally {
    busy = false;
    pop?.classList.remove('tour-wait');
  }
}

export function endTour() {
  delete document.body.dataset.tour;
  document.querySelectorAll('.tour-focus').forEach((el) => el.classList.remove('tour-focus'));
  pop?.remove();
  pop = null;
  window.removeEventListener('resize', place);
}

export function startTour() {
  endTour();
  document.body.dataset.tour = 'on'; // the app does not open the microphone during the tour
  pop = document.createElement('div');
  pop.className = 'tour-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Guided tour');
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tour]');
    if (!b) return;
    if (b.dataset.tour === 'close') return endTour();
    if (i >= STEPS.length - 1) return endTour();
    go(i + 1);
  });
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') endTour();
  });
  document.body.appendChild(pop);
  window.addEventListener('resize', place);
  go(0);
}

export const TOUR_STEPS = STEPS.map((s) => s.title);
