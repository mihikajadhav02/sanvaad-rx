// Welcome pop-up for first-time visitors (judges): what Sanvaad Rx is, and three ways in:
// ▶ play Ramesh's sample visit, take the tour, or try it yourself.
// Shown once (remembered in localStorage), reopened from "How to use" in the header, and never
// shown in automated runs (?mute=1, ?welcome=0, navigator.webdriver), so tests and sample checks
// are not blocked. Main workspace only: the patient page (/p/…) and /about don't load this.

export const WELCOME_KEY = 'sanvaad.welcomed';
export const WELCOME_SAMPLE = 'p-ramesh';
export const PULSE_MS = 5000;

/** True in automated runs: the muted sample checks, ?welcome=0, or a browser driven by automation. */
export function isAutomated({ search = '', webdriver = false } = {}) {
  const q = new URLSearchParams(search);
  return q.get('mute') === '1' || q.get('welcome') === '0' || webdriver === true;
}

function seen(storage) {
  try {
    return storage?.getItem(WELCOME_KEY) === '1';
  } catch {
    return false; // storage blocked: treat as a first visit (it is just a pop-up)
  }
}
function remember(storage) {
  try {
    storage?.setItem(WELCOME_KEY, '1');
  } catch {
    /* private mode / storage blocked: it may show again next time, that's fine */
  }
}

/** Should the welcome open on its own at start-up? */
export function shouldShowWelcome({ search, webdriver, storage } = {}) {
  return !isAutomated({ search, webdriver }) && !seen(storage);
}

/**
 * The welcome dialog's behaviour, independent of the page (so it can be tested without a browser).
 * deps: { dialog (a <dialog>), storage, search, webdriver, playSample(id), startTour(), unlockAudio(), pulse() }
 */
export function createWelcome(deps) {
  const { dialog, storage, playSample, startTour, unlockAudio = () => {}, pulse = () => {} } = deps;
  let choice = null; // 'play' | 'tour' | 'try' | null (Esc / ✕)

  function open() {
    choice = null;
    remember(storage); // seen once = never again on its own (it can still be reopened)
    if (!dialog.open) dialog.showModal();
  }
  function close(how) {
    choice = how;
    if (dialog.open) dialog.close();
  }
  // However it closes (buttons, Esc, ✕): pulse the ▶ buttons unless a sample is about to play.
  dialog.addEventListener('close', () => {
    if (choice === 'play') return;
    if (choice === 'tour') return; // the tour itself points at the queue first
    pulse();
  });

  async function choose(action) {
    if (action === 'play') {
      unlockAudio(); // this click is the user gesture that lets the voices play
      close('play');
      await playSample(WELCOME_SAMPLE);
    } else if (action === 'tour') {
      unlockAudio();
      close('tour');
      await startTour();
    } else {
      close('try');
    }
  }

  return {
    open,
    choose,
    get choice() {
      return choice;
    },
    /** At start-up: open it if this is a first, non-automated visit. Returns whether it opened. */
    maybeShow() {
      if (!shouldShowWelcome(deps)) return false;
      open();
      return true;
    },
  };
}

/** Wire the dialog in the page (called from app.js init). */
export function initWelcome({ playSample, startTour, unlockAudio }) {
  const dialog = document.getElementById('welcome-dialog');
  if (!dialog) return null;
  let pulseTimer = null;
  const pulse = () => {
    clearTimeout(pulseTimer);
    document.body.classList.add('welcome-pulse');
    const hint = document.getElementById('play-hint');
    if (hint) hint.hidden = false;
    pulseTimer = setTimeout(() => {
      document.body.classList.remove('welcome-pulse');
      if (hint) hint.hidden = true;
    }, PULSE_MS);
  };
  let storage = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }
  const w = createWelcome({
    dialog,
    storage,
    search: location.search,
    webdriver: navigator.webdriver === true,
    playSample,
    startTour,
    unlockAudio,
    pulse,
  });
  dialog.addEventListener('click', (e) => {
    const b = e.target.closest('[data-welcome]');
    if (b) w.choose(b.dataset.welcome).catch((err) => console.error('[welcome]', err));
  });
  document.getElementById('btn-how-to')?.addEventListener('click', () => w.open());
  if (w.maybeShow()) document.getElementById('welcome-play')?.focus();
  return w;
}
