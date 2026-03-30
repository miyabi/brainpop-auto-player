// service-worker.js — Central state machine for BrainPOP Auto-Player.
// Owns all state; content script and popup are stateless I/O.

// ─── Constants (inlined since SW can't import shared/ files directly) ─────────
// (Keep in sync with shared/constants.js)

const MSG = {
  PAGE_READY: 'PAGE_READY',
  LINKS_COLLECTED: 'LINKS_COLLECTED',
  WATCH_MOVIE_CLICKED: 'WATCH_MOVIE_CLICKED',
  PLAY_CLICKED: 'PLAY_CLICKED',
  VIDEO_ENDED: 'VIDEO_ENDED',
  ACTION_FAILED: 'ACTION_FAILED',
  HEARTBEAT: 'HEARTBEAT',
  COLLECT_LINKS: 'COLLECT_LINKS',
  CLICK_WATCH_MOVIE: 'CLICK_WATCH_MOVIE',
  CLICK_PLAY: 'CLICK_PLAY',
  OBSERVE_VIDEO_END: 'OBSERVE_VIDEO_END',
  CANCEL: 'CANCEL',
  GET_STATE: 'GET_STATE',
  START: 'START',
  STOP: 'STOP',
  PAUSE: 'PAUSE',
  RESUME: 'RESUME',
  SET_SETTINGS: 'SET_SETTINGS',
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

const PAGE_TYPES = {
  TOP: 'top',
  TOPIC: 'topic',
  PLAYER: 'player',
  LOGIN: 'login',
  UNKNOWN: 'unknown',
};

const STORAGE_KEYS = {
  SESSION: 'brainpop_session',
  PLAYLIST: 'brainpop_playlist_cache',
  SETTINGS: 'brainpop_settings',
};

const DEFAULT_SETTINGS = {
  playMode: 'sequential',
  autoAdvanceDelay: 1500,
  watchMovieTimeoutMs: 10000,
  playButtonTimeoutMs: 8000,
  retryLimit: 3,
  debugLogging: false,
};

// ─── State helpers ────────────────────────────────────────────────────────────

async function getSession() {
  const result = await chrome.storage.session.get(STORAGE_KEYS.SESSION);
  return result[STORAGE_KEYS.SESSION] || null;
}

async function saveSession(session) {
  await chrome.storage.session.set({ [STORAGE_KEYS.SESSION]: session });
}

async function clearSession() {
  await chrome.storage.session.remove(STORAGE_KEYS.SESSION);
}

async function getSettings() {
  const result = await chrome.storage.sync.get(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(result[STORAGE_KEYS.SETTINGS] || {}) };
}

async function saveSettings(settings) {
  const current = await getSettings();
  await chrome.storage.sync.set({ [STORAGE_KEYS.SETTINGS]: { ...current, ...settings } });
}

async function getPlaylist() {
  const result = await chrome.storage.local.get(STORAGE_KEYS.PLAYLIST);
  return result[STORAGE_KEYS.PLAYLIST] || null;
}

async function savePlaylist(data) {
  await chrome.storage.local.set({ [STORAGE_KEYS.PLAYLIST]: data });
}

function log(msg, ...args) {
  // Always log to help with debugging; can be silenced via settings later
  console.log(`[BrainPOP AutoPlayer] ${msg}`, ...args);
}

// ─── Popup notifications ──────────────────────────────────────────────────────

async function pushStateToPopup(session, settings) {
  if (!session) return;
  const playlist = await getPlaylist();
  const total = playlist?.links?.length || 0;

  let currentUrl = '';
  if (playlist?.links) {
    if (settings?.playMode === 'random' && session.shuffledOrder) {
      currentUrl = playlist.links[session.shuffledOrder[session.currentIndex]] || '';
    } else {
      currentUrl = playlist.links[session.currentIndex] || '';
    }
  }

  const currentTitle = playlist?.topicTitles?.[currentUrl] || currentUrl;

  const payload = {
    state: session.state,
    currentIndex: session.currentIndex,
    total,
    currentTopicTitle: currentTitle,
    currentTopicUrl: currentUrl,
    mode: settings?.playMode || 'sequential',
    error: session.lastError || null,
  };

  chrome.runtime.sendMessage({ type: MSG.STATE_UPDATE, payload }).catch(() => {
    // Popup closed — ignore
  });
}

// ─── Keep-alive alarm ─────────────────────────────────────────────────────────

const KEEPALIVE_ALARM = 'brainpop_keepalive';

function startKeepalive() {
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.4 }); // ~24s
}

function stopKeepalive() {
  chrome.alarms.clear(KEEPALIVE_ALARM);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    // Just waking the SW — nothing to do
    log('keepalive ping');
  }
});

// ─── Navigation helpers ───────────────────────────────────────────────────────

async function navigateToUrl(tabId, url) {
  log('Navigating to', url);
  await chrome.tabs.update(tabId, { url });
}

async function sendToContent(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (err) {
    log('sendToContent failed:', err.message);
    return null;
  }
}

// ─── Playlist management ──────────────────────────────────────────────────────

function buildShuffledOrder(length) {
  const arr = Array.from({ length }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getNextIndex(session, settings) {
  if (settings.playMode === 'random') {
    const order = session.shuffledOrder || [];
    const pos = session.currentIndex + 1;
    return pos < order.length ? pos : null; // null = done
  } else {
    const playlist = session._totalCount || 0;
    const next = session.currentIndex + 1;
    return next < playlist ? next : null;
  }
}

function resolveTopicUrl(session, index) {
  // URL is looked up from playlist cache in local storage
  return session._topicUrls?.[index] || null;
}

// ─── State transitions ────────────────────────────────────────────────────────

async function transition(newState, updates = {}) {
  const session = await getSession();
  if (!session) return null;
  const updated = { ...session, state: newState, ...updates };
  await saveSession(updated);
  const settings = await getSettings();
  await pushStateToPopup(updated, settings);
  log('State:', newState, updates);
  return updated;
}

// ─── Main handlers ────────────────────────────────────────────────────────────

async function handleStart(tabId) {
  const session = {
    state: STATES.COLLECTING,
    activeTabId: tabId,
    currentIndex: -1,
    retryCount: 0,
    lastError: null,
    pausedAt: null,
  };
  await saveSession(session);
  const settings = await getSettings();
  await pushStateToPopup(session, settings);
  startKeepalive();
  log('Starting — collecting links from tab', tabId);
  await sendToContent(tabId, { type: MSG.COLLECT_LINKS, timeoutMs: 10000 });
}

async function handleLinksCollected(links, topicTitles, tabId) {
  if (!links || links.length === 0) {
    await handleError('No topic links found on this page', tabId);
    return;
  }

  await savePlaylist({
    sourceUrl: (await chrome.tabs.get(tabId)).url,
    links,
    topicTitles: topicTitles || {},
    collectedAt: Date.now(),
  });

  const settings = await getSettings();
  let shuffledOrder = null;
  if (settings.playMode === 'random') {
    shuffledOrder = buildShuffledOrder(links.length);
  }

  const firstIndex = 0;
  const firstUrl = settings.playMode === 'random'
    ? links[shuffledOrder[0]]
    : links[0];

  const session = await transition(STATES.NAVIGATING_TO_TOPIC, {
    currentIndex: firstIndex,
    _totalCount: links.length,
    _topicUrls: links,
    shuffledOrder,
    retryCount: 0,
  });

  await navigateToUrl(tabId, firstUrl);
}

async function handlePageReady(url, pageType, tabId) {
  const session = await getSession();
  if (!session) return;
  if (session.activeTabId !== tabId) return;

  log('PAGE_READY', pageType, url);

  if (pageType === PAGE_TYPES.LOGIN) {
    await handleError('Login required — please log in to BrainPOP', tabId);
    return;
  }

  const state = session.state;

  if (state === STATES.NAVIGATING_TO_TOPIC && pageType === PAGE_TYPES.TOPIC) {
    await onTopicPageReady(session, tabId);
    return;
  }

  // Player page arrived — handle regardless of whether we're in WAITING_FOR_PLAYER
  // or still CLICKING_WATCH_MOVIE (the <a> click navigates before WATCH_MOVIE_CLICKED
  // can be sent, so the state may not have advanced yet)
  if (pageType === PAGE_TYPES.PLAYER &&
      (state === STATES.WAITING_FOR_PLAYER || state === STATES.CLICKING_WATCH_MOVIE)) {
    await onPlayerPageReady(session, tabId);
    return;
  }

  // If user navigated away manually
  if (state === STATES.PLAYING || state === STATES.CLICKING_PLAY) {
    const playlist = await getPlaylist();
    const expectedUrl = playlist?.links?.[session.currentIndex];
    if (expectedUrl && !url.startsWith(expectedUrl.replace(/\/$/, ''))) {
      log('User navigated away — pausing');
      await transition(STATES.PAUSED, { lastError: 'Navigated away from player page' });
    }
  }
}

async function onTopicPageReady(session, tabId) {
  const settings = await getSettings();
  await transition(STATES.CLICKING_WATCH_MOVIE, { retryCount: 0 });
  await sendToContent(tabId, {
    type: MSG.CLICK_WATCH_MOVIE,
    timeoutMs: settings.watchMovieTimeoutMs,
  });
}

async function onPlayerPageReady(session, tabId) {
  const settings = await getSettings();
  log('onPlayerPageReady: sending CLICK_PLAY to tab', tabId);
  await transition(STATES.CLICKING_PLAY, { retryCount: 0 });
  const result = await sendToContent(tabId, {
    type: MSG.CLICK_PLAY,
    timeoutMs: settings.playButtonTimeoutMs,
  });
  log('onPlayerPageReady: CLICK_PLAY sendToContent result=', result);
}

async function handleWatchMovieClicked(tabId) {
  const session = await getSession();
  if (!session || session.activeTabId !== tabId) return;
  if (session.state !== STATES.CLICKING_WATCH_MOVIE) return;

  await transition(STATES.WAITING_FOR_PLAYER, { retryCount: 0 });
  // The player page will send PAGE_READY when it loads
}

async function handlePlayClicked(tabId) {
  const session = await getSession();
  if (!session || session.activeTabId !== tabId) return;
  if (session.state !== STATES.CLICKING_PLAY) return;

  await transition(STATES.PLAYING, { retryCount: 0 });
  log('handlePlayClicked: sending OBSERVE_VIDEO_END to tab', tabId);
  const result = await sendToContent(tabId, { type: MSG.OBSERVE_VIDEO_END });
  log('handlePlayClicked: OBSERVE_VIDEO_END result=', result);
}

async function handleVideoEnded(tabId) {
  log('handleVideoEnded: tabId=', tabId);
  const session = await getSession();
  log('handleVideoEnded: session state=', session?.state, 'activeTabId=', session?.activeTabId);
  if (!session || session.activeTabId !== tabId) return;
  if (session.state !== STATES.PLAYING) return;

  const settings = await getSettings();
  const delay = settings.autoAdvanceDelay || 1500;

  setTimeout(async () => {
    const currentSession = await getSession();
    if (!currentSession || currentSession.state !== STATES.PLAYING) return;

    const playlist = await getPlaylist();
    const links = playlist?.links || [];
    const total = links.length;

    let nextIndex;
    if (settings.playMode === 'random') {
      const order = currentSession.shuffledOrder || [];
      const pos = currentSession.currentIndex + 1;
      nextIndex = pos < order.length ? pos : null;
    } else {
      const next = currentSession.currentIndex + 1;
      nextIndex = next < total ? next : null;
    }

    if (nextIndex === null) {
      log('All topics played — done');
      await transition(STATES.DONE, {});
      stopKeepalive();
      return;
    }

    const nextUrl = settings.playMode === 'random'
      ? links[currentSession.shuffledOrder[nextIndex]]
      : links[nextIndex];

    await transition(STATES.NAVIGATING_TO_TOPIC, {
      currentIndex: nextIndex,
      retryCount: 0,
    });

    await navigateToUrl(tabId, nextUrl);
  }, delay);
}

async function handleActionFailed(action, reason, tabId) {
  const session = await getSession();
  if (!session || session.activeTabId !== tabId) return;

  const settings = await getSettings();
  const retryLimit = settings.retryLimit || 3;

  if (session.retryCount < retryLimit) {
    log(`Action ${action} failed (attempt ${session.retryCount + 1}): ${reason} — retrying`);
    await saveSession({ ...session, retryCount: session.retryCount + 1 });

    // Retry the current action
    if (action === 'COLLECT_LINKS') {
      setTimeout(async () => {
        await sendToContent(tabId, { type: MSG.COLLECT_LINKS, timeoutMs: 10000 });
      }, 2000);
    } else if (action === 'CLICK_WATCH_MOVIE') {
      setTimeout(async () => {
        await sendToContent(tabId, {
          type: MSG.CLICK_WATCH_MOVIE,
          timeoutMs: settings.watchMovieTimeoutMs,
        });
      }, 1000);
    } else if (action === 'CLICK_PLAY') {
      setTimeout(async () => {
        await sendToContent(tabId, {
          type: MSG.CLICK_PLAY,
          timeoutMs: settings.playButtonTimeoutMs,
        });
      }, 1000);
    } else if (action === 'OBSERVE_VIDEO_END') {
      setTimeout(async () => {
        await sendToContent(tabId, { type: MSG.OBSERVE_VIDEO_END });
      }, 1000);
    }
  } else {
    await handleError(`${action} failed after ${retryLimit} retries: ${reason}`, tabId);
  }
}

async function handleError(message, tabId) {
  log('Error:', message);
  stopKeepalive();
  await transition(STATES.ERROR, { lastError: message });
  // Auto-reset to IDLE after 5 seconds
  setTimeout(async () => {
    const session = await getSession();
    if (session?.state === STATES.ERROR) {
      await transition(STATES.IDLE, {});
    }
  }, 5000);
}

async function handleStop(tabId) {
  log('Stopping');
  stopKeepalive();
  if (tabId) {
    // Cancel any pending content script operation
    await sendToContent(tabId, { type: MSG.CANCEL });
    // Pause the video if playing
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const video = document.querySelector('video');
          if (video) video.pause();
        },
      });
    } catch (_) {}
  }
  await clearSession();
  const idleSession = { state: STATES.IDLE, activeTabId: null, currentIndex: 0, lastError: null };
  await saveSession(idleSession);
  const settings = await getSettings();
  await pushStateToPopup(idleSession, settings);
}

async function handlePause(tabId) {
  const session = await getSession();
  if (!session || session.state !== STATES.PLAYING) return;

  // Pause the video via scripting
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const video = document.querySelector('video');
        if (video) video.pause();
      },
    });
  } catch (_) {}

  await transition(STATES.PAUSED, { pausedAt: Date.now() });
  stopKeepalive();
}

async function handleResume(tabId) {
  const session = await getSession();
  if (!session || session.state !== STATES.PAUSED) return;

  // Resume the video via scripting
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const video = document.querySelector('video');
        if (video) video.play();
      },
    });
  } catch (_) {}

  await transition(STATES.PLAYING, { pausedAt: null });
  startKeepalive();
  await sendToContent(tabId, { type: MSG.OBSERVE_VIDEO_END });
}

// ─── Message listener ─────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const { type, payload } = message;
  const tabId = sender.tab?.id || payload?.tabId;

  // Always handle async
  (async () => {
    if (type === MSG.PAGE_READY) {
      await handlePageReady(payload.url, payload.pageType, tabId);
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.LINKS_COLLECTED) {
      const { links, topicTitles } = payload || {};
      await handleLinksCollected(links, topicTitles, tabId);
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.WATCH_MOVIE_CLICKED) {
      await handleWatchMovieClicked(tabId);
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.PLAY_CLICKED) {
      await handlePlayClicked(tabId);
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.VIDEO_ENDED) {
      await handleVideoEnded(tabId);
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.ACTION_FAILED) {
      await handleActionFailed(payload.action, payload.reason, tabId);
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.HEARTBEAT) {
      // Just keeps the SW alive
      sendResponse({ ok: true });
      return;
    }

    // ── Popup messages ──────────────────────────────────────────────────────

    if (type === MSG.GET_STATE) {
      const session = await getSession();
      const settings = await getSettings();
      const playlist = await getPlaylist();
      const total = playlist?.links?.length || 0;
      let currentUrl = '';
      if (session && playlist?.links) {
        if (settings.playMode === 'random' && session.shuffledOrder) {
          currentUrl = playlist.links[session.shuffledOrder[session.currentIndex]] || '';
        } else {
          currentUrl = playlist.links[session.currentIndex] || '';
        }
      }
      const currentTitle = playlist?.topicTitles?.[currentUrl] || '';
      sendResponse({
        state: session?.state || STATES.IDLE,
        currentIndex: session?.currentIndex || 0,
        total,
        currentTopicTitle: currentTitle,
        currentTopicUrl: currentUrl,
        mode: settings.playMode,
        error: session?.lastError || null,
        settings,
      });
      return;
    }

    if (type === MSG.START) {
      const { tabId: popupTabId } = payload || {};
      if (popupTabId) {
        await handleStart(popupTabId);
      }
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.STOP) {
      const session = await getSession();
      const activeTabId = session?.activeTabId || null;
      await handleStop(activeTabId);
      // Navigate back to BrainPOP top page
      if (activeTabId) {
        try {
          await chrome.tabs.update(activeTabId, { url: 'https://www.brainpop.com' });
        } catch (_) {}
      }
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.PAUSE) {
      const session = await getSession();
      await handlePause(session?.activeTabId);
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.RESUME) {
      const session = await getSession();
      await handleResume(session?.activeTabId);
      sendResponse({ ok: true });
      return;
    }

    if (type === MSG.SET_SETTINGS) {
      await saveSettings(payload);
      sendResponse({ ok: true });
      return;
    }

    sendResponse({ ok: false, error: 'Unknown message type' });
  })();

  return true; // Keep channel open for async response
});

// ─── Handle COLLECT_LINKS response (content script sends back synchronously) ──
// The content script responds to COLLECT_LINKS via sendResponse, not sendMessage.
// We intercept it by having the content script post the result as LINKS_COLLECTED.
// (See content-main.js — it sends LINKS_COLLECTED after collecting.)

// ─── Tab removed / navigated away ─────────────────────────────────────────────

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const session = await getSession();
  if (session?.activeTabId === tabId) {
    log('Controlled tab closed — stopping');
    await handleStop(null);
  }
});

// After Stop navigates back to the top page, re-push STATE_UPDATE so the
// popup re-evaluates onTopPage and enables the Play button.
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return;
  const session = await getSession();
  if (!session || session.state !== STATES.IDLE) return;
  if (!tab.url?.match(/^https:\/\/www\.brainpop\.com\/?$/)) return;
  const settings = await getSettings();
  await pushStateToPopup(session, settings);
});
