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
  PAUSE_VIDEO: 'PAUSE_VIDEO',
  RESUME_VIDEO: 'RESUME_VIDEO',
  CANCEL: 'CANCEL',
  SCAN: 'SCAN',
  SET_SECTION_FILTER: 'SET_SECTION_FILTER',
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
  disabledSections: [], // opt-out: section names the user has turned OFF (empty = all enabled)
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

  // Use the filtered play queue stored in session, not the raw playlist.
  // playlist.links is the full unfiltered list; session._topicUrls is what
  // is actually being played (post-section-filter). Indexing into the wrong
  // list produces mismatched titles.
  const activeUrls = session._topicUrls || null;
  const total = activeUrls?.length ?? playlist?.links?.length ?? 0;

  let currentUrl = '';
  if (activeUrls) {
    if (settings?.playMode === 'random' && session.shuffledOrder) {
      currentUrl = activeUrls[session.shuffledOrder[session.currentIndex]] || '';
    } else {
      currentUrl = activeUrls[session.currentIndex] || '';
    }
  }

  // Prefer the title stored in session at navigation time (most reliable).
  // Fall back to topicTitles lookup, then bare URL.
  const currentTitle = session.currentTopicTitle
    || playlist?.topicTitles?.[currentUrl]
    || currentUrl;

  const payload = {
    state: session.state,
    currentIndex: session.currentIndex,
    total,
    currentTopicTitle: currentTitle,
    currentTopicUrl: currentUrl,
    mode: settings?.playMode || 'sequential',
    error: session.lastError || null,
    scanning: session.scanOnly || false,
    gradeLevel: playlist?.gradeLevel || null,
    sections: playlist?.sectionOrder || [],
    disabledSections: settings?.disabledSections || [],
    hasSectionData: (playlist?.sectionOrder?.length ?? 0) > 0,
  };

  chrome.runtime.sendMessage({ type: MSG.STATE_UPDATE, payload }).catch(() => {
    // Popup closed — ignore
  });
}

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

async function handleScan(tabId) {
  const session = {
    state: STATES.COLLECTING,
    activeTabId: tabId,
    currentIndex: -1,
    retryCount: 0,
    lastError: null,
    pausedAt: null,
    scanOnly: true,
  };
  await saveSession(session);
  const settings = await getSettings();
  await pushStateToPopup(session, settings);
  log('Scanning sections from tab', tabId);
  await sendToContent(tabId, { type: MSG.COLLECT_LINKS, timeoutMs: 10000 });

  // SW-side safety net: if no response arrives within 15s, force-reset to IDLE.
  // This covers cases where the content script is destroyed mid-scan (page reload,
  // navigation, extension reload) and can no longer send ACTION_FAILED.
  setTimeout(async () => {
    const current = await getSession();
    if (current?.scanOnly && current.state === STATES.COLLECTING && current.activeTabId === tabId) {
      log('Scan safety timeout — aborting to IDLE');
      await sendToContent(tabId, { type: MSG.CANCEL }).catch(() => {});
      const idleSession = { state: STATES.IDLE, activeTabId: null, currentIndex: 0, lastError: null };
      await saveSession(idleSession);
      const s = await getSettings();
      await pushStateToPopup(idleSession, s);
    }
  }, 15000);
}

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
  log('Starting — collecting links from tab', tabId);
  await sendToContent(tabId, { type: MSG.COLLECT_LINKS, timeoutMs: 10000 });
}

// Pure helper — filter links by disabled sections.
// linkSections[url] is now string[] (all sections the URL belongs to).
// A URL is included if it has no section info OR at least one of its
// sections is NOT disabled (i.e. it belongs to at least one enabled section).
function applySectionFilter(links, linkSections, disabledSections) {
  if (!disabledSections || disabledSections.length === 0) return links;
  const disabled = new Set(disabledSections);
  return links.filter(url => {
    const sectionList = linkSections?.[url];
    if (!sectionList || sectionList.length === 0) return true; // no section info → include
    // Include if ANY section is enabled (not in disabled set)
    return sectionList.some(s => !disabled.has(s));
  });
}

async function handleLinksCollected(links, topicTitles, sections, sectionOrder, linkSections, gradeLevel, tabId) {
  if (!links || links.length === 0) {
    await handleError('No topic links found on this page', tabId);
    return;
  }

  await savePlaylist({
    sourceUrl: (await chrome.tabs.get(tabId)).url,
    links,
    topicTitles: topicTitles || {},
    sections: sections || {},
    sectionOrder: sectionOrder || [],
    linkSections: linkSections || {},
    gradeLevel: gradeLevel || null,
    collectedAt: Date.now(),
  });

  // If triggered by Scan (not Play), return to IDLE — don't navigate
  const session = await getSession();
  if (session?.scanOnly) {
    log('Scan complete — returning to IDLE');
    const idleSession = { state: STATES.IDLE, activeTabId: null, currentIndex: 0, lastError: null };
    await saveSession(idleSession);
    const settings = await getSettings();
    await pushStateToPopup(idleSession, settings);
    return;
  }

  const settings = await getSettings();
  const filteredLinks = applySectionFilter(links, linkSections || {}, settings.disabledSections || []);

  if (filteredLinks.length === 0) {
    await handleError('All sections are disabled — enable at least one section to play', tabId);
    return;
  }

  let shuffledOrder = null;
  if (settings.playMode === 'random') {
    shuffledOrder = buildShuffledOrder(filteredLinks.length);
  }

  const firstUrl = settings.playMode === 'random'
    ? filteredLinks[shuffledOrder[0]]
    : filteredLinks[0];

  await transition(STATES.NAVIGATING_TO_TOPIC, {
    currentIndex: 0,
    _totalCount: filteredLinks.length,
    _topicUrls: filteredLinks,
    shuffledOrder,
    currentTopicTitle: topicTitles?.[firstUrl] || '',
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

  // Scan in progress — handle page transitions
  if (state === STATES.COLLECTING && session.scanOnly) {
    if (pageType === PAGE_TYPES.TOP) {
      // Page reloaded on the top page: old content script is gone, retry scan
      log('Page reloaded during scan — retrying COLLECT_LINKS');
      await sendToContent(tabId, { type: MSG.COLLECT_LINKS, timeoutMs: 10000 });
    } else {
      // User navigated away from top page during scan — abort
      log('Navigated away from top during scan — aborting to IDLE');
      const idleSession = { state: STATES.IDLE, activeTabId: null, currentIndex: 0, lastError: null };
      await saveSession(idleSession);
      const settings = await getSettings();
      await pushStateToPopup(idleSession, settings);
    }
    return;
  }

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
    const expectedUrl = resolveTopicUrl(session, session.currentIndex);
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

    // Use session._topicUrls (section-filtered play queue), not playlist.links
    const activeUrls = currentSession._topicUrls || [];
    const total = activeUrls.length;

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
      return;
    }

    const nextUrl = settings.playMode === 'random'
      ? activeUrls[currentSession.shuffledOrder[nextIndex]]
      : activeUrls[nextIndex];

    const playlist = await getPlaylist();
    const nextTitle = playlist?.topicTitles?.[nextUrl] || '';

    await transition(STATES.NAVIGATING_TO_TOPIC, {
      currentIndex: nextIndex,
      currentTopicTitle: nextTitle,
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
  if (tabId) {
    // Cancel any pending content script operation
    await sendToContent(tabId, { type: MSG.CANCEL });
    // Pause the video if playing
    await sendToContent(tabId, { type: MSG.PAUSE_VIDEO });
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

  await sendToContent(tabId, { type: MSG.PAUSE_VIDEO });
  await transition(STATES.PAUSED, { pausedAt: Date.now() });
}

async function handleResume(tabId) {
  const session = await getSession();
  if (!session || session.state !== STATES.PAUSED) return;

  await sendToContent(tabId, { type: MSG.RESUME_VIDEO });
  await transition(STATES.PLAYING, { pausedAt: null });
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
      const { links, topicTitles, sections, sectionOrder, linkSections, gradeLevel } = payload || {};
      await handleLinksCollected(links, topicTitles, sections, sectionOrder, linkSections, gradeLevel, tabId);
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
      const activeUrls = session?._topicUrls || null;
      const total = activeUrls?.length ?? playlist?.links?.length ?? 0;
      let currentUrl = '';
      if (session && activeUrls) {
        if (settings.playMode === 'random' && session.shuffledOrder) {
          currentUrl = activeUrls[session.shuffledOrder[session.currentIndex]] || '';
        } else {
          currentUrl = activeUrls[session.currentIndex] || '';
        }
      }
      const currentTitle = session?.currentTopicTitle
        || playlist?.topicTitles?.[currentUrl]
        || '';
      sendResponse({
        state: session?.state || STATES.IDLE,
        currentIndex: session?.currentIndex || 0,
        total,
        currentTopicTitle: currentTitle,
        currentTopicUrl: currentUrl,
        mode: settings.playMode,
        error: session?.lastError || null,
        settings,
        gradeLevel: playlist?.gradeLevel || null,
        sections: playlist?.sectionOrder || [],
        disabledSections: settings.disabledSections || [],
        hasSectionData: (playlist?.sectionOrder?.length ?? 0) > 0,
      });
      return;
    }

    if (type === MSG.SCAN) {
      const { tabId: popupTabId } = payload || {};
      if (popupTabId) {
        await handleScan(popupTabId);
      }
      sendResponse({ ok: true });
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

    if (type === MSG.SET_SECTION_FILTER) {
      const { sectionName, enabled } = payload || {};
      const settings = await getSettings();
      let disabled = [...(settings.disabledSections || [])];
      if (enabled) {
        disabled = disabled.filter(s => s !== sectionName);
      } else {
        if (!disabled.includes(sectionName)) disabled.push(sectionName);
      }
      await saveSettings({ disabledSections: disabled });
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
