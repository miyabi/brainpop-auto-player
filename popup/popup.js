// popup.js — Popup UI controller.
// Sends messages to the background service worker and renders state.

const MSG = {
  SCAN: 'SCAN',
  GET_STATE: 'GET_STATE',
  START: 'START',
  STOP: 'STOP',
  PAUSE: 'PAUSE',
  RESUME: 'RESUME',
  SET_SETTINGS: 'SET_SETTINGS',
  SET_SECTION_FILTER: 'SET_SECTION_FILTER',
  STATE_UPDATE: 'STATE_UPDATE',
};

const STATES = {
  IDLE: 'IDLE',
  COLLECTING: 'COLLECTING',
  NAVIGATING_TO_TOPIC: 'NAVIGATING_TO_TOPIC',
  CLICKING_WATCH_MOVIE: 'CLICKING_WATCH_MOVIE',
  WAITING_FOR_PLAYER: 'WAITING_FOR_PLAYER',
  CLICKING_PLAY: 'CLICKING_PLAY',
  PLAYING: 'PLAYING',
  PAUSED: 'PAUSED',
  DONE: 'DONE',
  ERROR: 'ERROR',
};

// ─── State labels ─────────────────────────────────────────────────────────────

const STATE_LABELS = {
  [STATES.IDLE]: 'Idle',
  [STATES.COLLECTING]: 'Collecting topics...', // overridden to 'Scanning sections...' when scanOnly
  [STATES.NAVIGATING_TO_TOPIC]: 'Navigating...',
  [STATES.CLICKING_WATCH_MOVIE]: 'Opening movie...',
  [STATES.WAITING_FOR_PLAYER]: 'Loading player...',
  [STATES.CLICKING_PLAY]: 'Starting video...',
  [STATES.PLAYING]: 'Playing',
  [STATES.PAUSED]: 'Paused',
  [STATES.DONE]: 'Done',
  [STATES.ERROR]: 'Error',
};

const STATE_BADGE_CLASS = {
  [STATES.IDLE]: 'state-idle',
  [STATES.COLLECTING]: 'state-active',
  [STATES.NAVIGATING_TO_TOPIC]: 'state-active',
  [STATES.CLICKING_WATCH_MOVIE]: 'state-active',
  [STATES.WAITING_FOR_PLAYER]: 'state-active',
  [STATES.CLICKING_PLAY]: 'state-active',
  [STATES.PLAYING]: 'state-playing',
  [STATES.PAUSED]: 'state-paused',
  [STATES.DONE]: 'state-done',
  [STATES.ERROR]: 'state-error',
};

// ─── DOM references ───────────────────────────────────────────────────────────

const stateBadge    = document.getElementById('state-badge');
const topicTitle    = document.getElementById('topic-title');
const progressEl    = document.getElementById('progress');
const errorMsg      = document.getElementById('error-msg');
const notOnTop      = document.getElementById('not-on-top');
const btnPlayPause  = document.getElementById('btn-playpause');
const btnStop       = document.getElementById('btn-stop');
const modeRadios    = document.querySelectorAll('input[name="playMode"]');
const sectionsPanel  = document.getElementById('sections-panel');
const sectionsEmpty  = document.getElementById('sections-empty');
const btnScan        = document.getElementById('btn-scan');
const sectionsHeader = document.getElementById('sections-header');
const sectionsLabel  = document.getElementById('sections-label');
const btnRescan      = document.getElementById('btn-rescan');
const sectionsList   = document.getElementById('sections-list');

// ─── Helpers ──────────────────────────────────────────────────────────────────

function send(type, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, payload }, (response) => {
      resolve(response);
    });
  });
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

function isTopPage(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.host === 'www.brainpop.com' && /^\/?$/.test(u.pathname);
  } catch (_) {
    return false;
  }
}

// ─── Render ───────────────────────────────────────────────────────────────────

function render(data, onTopPage) {
  const { state, currentIndex, total, currentTopicTitle, mode, error, scanning } = data;

  // State badge (scanning overrides the generic "Collecting topics..." label)
  stateBadge.textContent = (state === STATES.COLLECTING && scanning)
    ? 'Scanning sections...'
    : (STATE_LABELS[state] || state);
  stateBadge.className = `state-badge ${STATE_BADGE_CLASS[state] || 'state-idle'}`;

  // Topic title — only show once playback has started
  const showTitle = state === STATES.PLAYING || state === STATES.PAUSED
    || state === STATES.CLICKING_PLAY || state === STATES.WAITING_FOR_PLAYER
    || state === STATES.CLICKING_WATCH_MOVIE;
  topicTitle.textContent = showTitle ? (currentTopicTitle || '') : '';

  // Progress
  if (total > 0 && state !== STATES.IDLE && state !== STATES.COLLECTING) {
    progressEl.textContent = `Topic ${currentIndex + 1} of ${total}`;
  } else {
    progressEl.textContent = '';
  }

  // Error
  if (error && state === STATES.ERROR) {
    errorMsg.textContent = error;
    errorMsg.classList.remove('hidden');
  } else {
    errorMsg.classList.add('hidden');
  }

  // Mode radios
  for (const radio of modeRadios) {
    radio.checked = radio.value === mode;
  }

  // Hint
  const isRunning = state !== STATES.IDLE && state !== STATES.DONE && state !== STATES.ERROR;
  if (!onTopPage && !isRunning) {
    notOnTop.classList.remove('hidden');
  } else {
    notOnTop.classList.add('hidden');
  }

  // Button states
  const isIdle = state === STATES.IDLE || state === STATES.DONE || state === STATES.ERROR;
  const canStart = onTopPage && isIdle;
  const canPause = state === STATES.PLAYING;
  const canResume = state === STATES.PAUSED;
  const isRunningOrPaused = !isIdle;

  btnPlayPause.disabled = !canStart && !canPause && !canResume;
  btnStop.disabled = !isRunningOrPaused;

  if (canResume) {
    btnPlayPause.textContent = 'Resume';
  } else if (canPause || isRunningOrPaused) {
    btnPlayPause.textContent = 'Pause';
  } else {
    btnPlayPause.textContent = 'Play';
  }

  renderSections(data.sections || [], data.disabledSections || [], data.hasSectionData || false, onTopPage, state, data.gradeLevel || null);
}

// ─── Sections panel ───────────────────────────────────────────────────────────

function renderSections(sectionNames, disabledSections, hasSectionData, onTopPage, state, gradeLevel) {
  const isIdle = state === STATES.IDLE || state === STATES.DONE || state === STATES.ERROR;

  if (!hasSectionData) {
    // Show scan prompt when user is on top page and not busy
    if (onTopPage && isIdle) {
      sectionsPanel.classList.remove('hidden');
      sectionsEmpty.classList.remove('hidden');
      sectionsHeader.classList.add('hidden');
      btnScan.disabled = false;
    } else {
      sectionsPanel.classList.add('hidden');
    }
    return;
  }

  // Section data available — show header (with rescan) + list
  sectionsPanel.classList.remove('hidden');
  sectionsEmpty.classList.add('hidden');
  sectionsHeader.classList.remove('hidden');
  // Enable/disable rescan based on idle state
  btnRescan.disabled = !isIdle;

  // Show grade level as label if available, otherwise fall back to "Sections"
  sectionsLabel.textContent = gradeLevel || 'Sections';

  const disabledSet = new Set(disabledSections);

  // Rebuild list only when section names change (preserves scroll position)
  const currentNames = [...sectionsList.querySelectorAll('[data-section]')]
    .map(el => el.dataset.section);
  const namesChanged = JSON.stringify(currentNames) !== JSON.stringify(sectionNames);

  if (namesChanged) {
    sectionsList.innerHTML = '';
    for (const name of sectionNames) {
      const label = document.createElement('label');
      label.className = `section-item${disabledSet.has(name) ? ' is-disabled' : ''}`;
      label.dataset.section = name;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !disabledSet.has(name);
      cb.addEventListener('change', async () => {
        label.classList.toggle('is-disabled', !cb.checked);
        await send(MSG.SET_SECTION_FILTER, { sectionName: name, enabled: cb.checked });
      });

      const span = document.createElement('span');
      span.textContent = name;

      label.appendChild(cb);
      label.appendChild(span);
      sectionsList.appendChild(label);
    }
  } else {
    // Just sync checkbox states without rebuilding DOM
    for (const name of sectionNames) {
      const label = sectionsList.querySelector(`[data-section="${CSS.escape(name)}"]`);
      if (!label) continue;
      const cb = label.querySelector('input');
      cb.checked = !disabledSet.has(name);
      label.classList.toggle('is-disabled', disabledSet.has(name));
    }
  }
}

// Scan Sections button (first scan — no data yet)
btnScan.addEventListener('click', async () => {
  if (!currentTabId) return;
  btnScan.disabled = true;
  await send(MSG.SCAN, { tabId: currentTabId });
});

// Rescan button (refresh — data already loaded)
btnRescan.addEventListener('click', async () => {
  if (!currentTabId) return;
  btnRescan.disabled = true;
  await send(MSG.SCAN, { tabId: currentTabId });
});

// ─── Init ─────────────────────────────────────────────────────────────────────

let currentTabId = null;

async function init() {
  const tab = await getActiveTab();
  currentTabId = tab?.id || null;
  const onTopPage = isTopPage(tab?.url);

  const state = await send(MSG.GET_STATE);
  render(state || { state: STATES.IDLE, total: 0, currentIndex: 0, mode: 'sequential' }, onTopPage);
}

init();

// ─── Button handlers ──────────────────────────────────────────────────────────

btnPlayPause.addEventListener('click', async () => {
  const label = btnPlayPause.textContent;
  if (label === 'Play') {
    if (!currentTabId) return;
    await send(MSG.START, { tabId: currentTabId });
  } else if (label === 'Pause') {
    await send(MSG.PAUSE);
  } else if (label === 'Resume') {
    await send(MSG.RESUME);
  }
});

btnStop.addEventListener('click', async () => {
  await send(MSG.STOP);
});

// Mode change
for (const radio of modeRadios) {
  radio.addEventListener('change', async () => {
    await send(MSG.SET_SETTINGS, { playMode: radio.value });
  });
}

// ─── Live updates from background ────────────────────────────────────────────

chrome.runtime.onMessage.addListener(async (message) => {
  if (message.type === MSG.STATE_UPDATE) {
    const tab = await getActiveTab();
    currentTabId = tab?.id || currentTabId;
    const onTopPage = isTopPage(tab?.url);
    render(message.payload, onTopPage);
  }
});
