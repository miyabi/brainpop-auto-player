// content-main.js — Stateless content script.
// Executes DOM commands from the background and reports events back.
// Depends on: constants.js, selectors.js, observer.js (loaded before this via manifest)

(() => {
  // Track current URL for SPA navigation detection
  let lastKnownUrl = window.location.href;

  // Active cancellable operation (so we can abort on CANCEL)
  let activeOperation = null;

  // Heartbeat interval while video is playing
  let heartbeatInterval = null;

  // ─── Page type detection ────────────────────────────────────────────────────

  function detectPageType(url) {
    const u = new URL(url);
    if (u.host !== BRAINPOP_HOST) return PAGE_TYPES.UNKNOWN;

    const path = u.pathname;

    if (/\/(login|signin)/i.test(path)) return PAGE_TYPES.LOGIN;

    // Top page: "/"
    if (/^\/?$/.test(path)) return PAGE_TYPES.TOP;

    // Player page: /topic/[name]/movie/
    if (PLAYER_URL_PATTERN.test(path)) return PAGE_TYPES.PLAYER;

    // Topic page: /topic/[name]
    if (TOPIC_URL_PATTERN.test(path)) return PAGE_TYPES.TOPIC;

    return PAGE_TYPES.UNKNOWN;
  }

  // ─── Topic link collection ───────────────────────────────────────────────────

  // Detect the currently active Grade Level filter label.
  // BrainPOP uses a Bootstrap-Vue dropdown (#gradesSelect) whose selected value
  // is displayed inside a .dropdown_label span.
  function detectGradeLevel() {
    // Strategy 1: #gradesSelect .dropdown_label — confirmed via DOM diagnostic
    const label = document.querySelector('#gradesSelect .dropdown_label');
    if (label) {
      const text = label.textContent.trim();
      if (text) return text;
    }

    // Strategy 2: toggle button text as fallback (same dropdown, different node)
    const toggle = document.querySelector('#gradesSelect__BV_toggle_');
    if (toggle) {
      // The button may contain an icon element — grab only the direct text nodes
      const text = [...toggle.childNodes]
        .filter(n => n.nodeType === Node.TEXT_NODE)
        .map(n => n.textContent.trim())
        .join(' ')
        .trim();
      if (text) return text;
      // Full text content as last resort
      const full = toggle.textContent.trim();
      if (full) return full;
    }

    // Strategy 3: URL query param (?grade=3 etc.)
    for (const key of ['grade', 'level', 'gradeLevel', 'grade_level']) {
      const val = new URLSearchParams(window.location.search).get(key);
      if (val) return val;
    }

    return null;
  }

  // Extract section name from a collection_info_container element.
  // H2 text looks like "Mindfulness (6)" — strip the trailing count.
  function extractSectionName(el, index) {
    const h2 = el.querySelector('h2');
    if (h2) {
      const name = h2.textContent.trim().replace(/\s*\(\d+\)\s*$/, '').trim();
      if (name) return name;
    }
    return `Section ${index + 1}`;
  }

  // Resolve display title for a topic anchor element.
  function resolveTitle(el, urlPath) {
    return (el.textContent || '').trim()
      || el.getAttribute('aria-label')?.trim()
      || el.querySelector('img')?.getAttribute('alt')?.trim()
      || urlPath.split('/').filter(Boolean).pop()
      || urlPath;
  }

  function harvestLinksFromDom() {
    const links = new Map();       // url → title
    const linkSections = new Map(); // url → sectionName
    const sections = new Map();     // sectionName → url[]
    const sectionOrder = [];

    // ── Section-aware collection ──────────────────────────────────────────────
    // Selector confirmed via DOM diagnostic: div.collection_info_container
    // Each container has an H2 ("Title (N)") and topic anchor links inside.
    const sectionEls = [...document.querySelectorAll(SELECTORS.SECTION_CONTAINERS[0])];

    if (sectionEls.length >= 2) {
      for (let i = 0; i < sectionEls.length; i++) {
        const sectionEl = sectionEls[i];
        const sectionName = extractSectionName(sectionEl, i);

        if (!sections.has(sectionName)) {
          sections.set(sectionName, []);
          sectionOrder.push(sectionName);
        }

        for (const el of sectionEl.querySelectorAll('a[href]')) {
          const href = el.getAttribute('href');
          if (!href) continue;
          let fullUrl;
          try { fullUrl = new URL(href, window.location.origin).href; } catch (_) { continue; }
          const urlPath = new URL(fullUrl).pathname;
          if (!TOPIC_URL_PATTERN.test(urlPath)) continue;

          // Global dedup: add to links once (first title wins)
          if (!links.has(fullUrl)) {
            links.set(fullUrl, resolveTitle(el, urlPath));
          }

          // Section membership: a URL may appear in multiple sections (cross-listing).
          // Track ALL sections for each URL so the filter can include it when ANY
          // of its sections is enabled.
          if (!linkSections.has(fullUrl)) linkSections.set(fullUrl, []);
          if (!linkSections.get(fullUrl).includes(sectionName)) {
            linkSections.get(fullUrl).push(sectionName);
          }

          // Section's own URL list (for display counts in popup)
          if (!sections.get(sectionName).includes(fullUrl)) {
            sections.get(sectionName).push(fullUrl);
          }
        }
      }
      console.log(`[BrainPOP AutoPlayer] collectTopicLinks: found ${links.size} topic links in ${sectionOrder.length} sections`);
    }

    // ── Fallback: flat sweep (no section info) ────────────────────────────────
    if (links.size === 0) {
      console.log('[BrainPOP AutoPlayer] collectTopicLinks: no sections found, falling back to flat sweep');
      for (const el of document.querySelectorAll('a[href]')) {
        const href = el.getAttribute('href');
        if (!href) continue;
        let fullUrl;
        try { fullUrl = new URL(href, window.location.origin).href; } catch (_) { continue; }
        const urlPath = new URL(fullUrl).pathname;
        if (!TOPIC_URL_PATTERN.test(urlPath)) continue;
        if (links.has(fullUrl)) continue;
        links.set(fullUrl, resolveTitle(el, urlPath));
      }
      console.log(`[BrainPOP AutoPlayer] collectTopicLinks: found ${links.size} topic links (flat)`);
    }

    if (links.size === 0) {
      // Log sample hrefs to help debug selector issues
      const paths = new Set();
      document.querySelectorAll('a[href^="/"]').forEach(a => {
        const segs = a.getAttribute('href').split('/').filter(Boolean).length;
        if (segs >= 2 && segs <= 4) paths.add(a.getAttribute('href'));
      });
      console.log('[BrainPOP AutoPlayer] Sample hrefs on page (2-4 segments):', [...paths].slice(0, 20));
    }

    return {
      links: [...links.keys()],
      topicTitles: Object.fromEntries(links),
      sections: Object.fromEntries(sections),
      sectionOrder,
      linkSections: Object.fromEntries(linkSections),
      gradeLevel: detectGradeLevel(),
    };
  }

  // Wait for topic links to appear in the SPA-rendered DOM, then collect
  async function collectTopicLinksAsync(timeoutMs) {
    console.log('[BrainPOP AutoPlayer] Waiting for topic links to appear in DOM...');

    // Use waitForElementMatching to block until at least one topic link is in the DOM
    const { promise, cancel } = waitForElementMatching(
      ['a[href]'],
      (el) => {
        const href = el.getAttribute('href');
        if (!href) return false;
        try {
          const path = new URL(href, window.location.origin).pathname;
          return TOPIC_URL_PATTERN.test(path);
        } catch (_) { return false; }
      },
      timeoutMs
    );

    activeOperation = { cancel };
    try {
      await promise;
    } catch (err) {
      activeOperation = null;
      throw new Error(`Topic links did not appear within ${timeoutMs}ms. Make sure you are on the BrainPOP top page after logging in.`);
    }
    activeOperation = null;

    // DOM has topic links — collect them all
    return harvestLinksFromDom();
  }

  // ─── Watch Movie click ───────────────────────────────────────────────────────

  async function clickWatchMovie(timeoutMs) {
    // Strategy 1: find by data-testid / aria-label
    const isWatchMovieBtn = (el) => {
      const href = el.getAttribute('href') || '';
      const text = (el.textContent || '').trim().toLowerCase();
      const label = (el.getAttribute('aria-label') || '').toLowerCase();
      // Primary: link that goes to /movie/
      if (href.endsWith('/movie/') || href.endsWith('/movie')) return true;
      // Fallback: text content
      return text === 'watch movie' || label.includes('watch movie');
    };

    const { promise, cancel } = waitForElementMatching(
      SELECTORS.WATCH_MOVIE_BUTTON,
      isWatchMovieBtn,
      timeoutMs
    );
    activeOperation = { cancel };

    let btn;
    try {
      btn = await promise;
    } catch (err) {
      // Scroll down a bit and retry once
      window.scrollTo(0, 300);
      const { promise: p2, cancel: c2 } = waitForElementMatching(
        SELECTORS.WATCH_MOVIE_BUTTON,
        isWatchMovieBtn,
        3000
      );
      activeOperation = { cancel: c2 };
      try {
        btn = await p2;
      } catch (_) {
        throw new Error('Watch Movie button not found');
      }
    }

    activeOperation = null;
    btn.click();
  }

  // ─── Play button click ───────────────────────────────────────────────────────

  async function clickPlay(timeoutMs) {
    console.log('[BP] clickPlay: start, timeoutMs=', timeoutMs);

    // Step 1: Wait for <video> to appear in the DOM
    const { promise: videoPromise, cancel: videoCancel } = waitForElement(
      SELECTORS.VIDEO_ELEMENT, timeoutMs
    );
    activeOperation = { cancel: videoCancel };
    const video = await videoPromise;
    activeOperation = null;
    console.log('[BP] clickPlay: video found, paused=', video.paused, 'readyState=', video.readyState, 'src=', video.src?.slice(0, 80));

    // Already playing?
    if (!video.paused && !video.ended) {
      console.log('[BP] clickPlay: already playing, skip');
      return;
    }

    // Step 2: Wait for canplay/loadeddata
    console.log('[BP] clickPlay: waiting for video ready...');
    await waitForVideoReady(video, timeoutMs);
    console.log('[BP] clickPlay: video ready, paused=', video.paused, 'readyState=', video.readyState);

    if (!video.paused && !video.ended) {
      console.log('[BP] clickPlay: playing after ready, skip');
      return;
    }

    // Step 3: Extra delay then click
    console.log('[BP] clickPlay: waiting 1500ms before clicking...');
    await new Promise(r => setTimeout(r, 1500));
    console.log('[BP] clickPlay: after delay, paused=', video.paused);

    if (!video.paused && !video.ended) {
      console.log('[BP] clickPlay: playing after delay, skip');
      return;
    }

    const btn = document.querySelector('button[aria-label="Play"]');
    console.log('[BP] clickPlay: Play button found=', !!btn, btn?.className);
    if (btn) {
      btn.click();
      console.log('[BP] clickPlay: clicked Play button');
    } else {
      console.log('[BP] clickPlay: no button, calling video.play()');
      video.play();
    }

    // Log state 500ms after click
    setTimeout(() => {
      console.log('[BP] clickPlay: 500ms after click — paused=', video.paused, 'currentTime=', video.currentTime);
    }, 500);
  }

  // Wait until video.readyState >= HAVE_FUTURE_DATA (3) or canplay fires
  function waitForVideoReady(video, timeoutMs) {
    return new Promise((resolve) => {
      if (video.readyState >= 3) {
        console.log('[BP] waitForVideoReady: already ready (readyState=', video.readyState, ')');
        resolve();
        return;
      }
      const onReady = (e) => {
        console.log('[BP] waitForVideoReady: event fired =', e.type);
        resolve();
      };
      video.addEventListener('canplay', onReady, { once: true });
      video.addEventListener('loadeddata', onReady, { once: true });
      setTimeout(() => {
        video.removeEventListener('canplay', onReady);
        video.removeEventListener('loadeddata', onReady);
        console.log('[BP] waitForVideoReady: timeout, readyState=', video.readyState);
        resolve();
      }, timeoutMs);
    });
  }

  // ─── Video end observation ───────────────────────────────────────────────────

  async function startObservingVideoEnd() {
    const video = document.querySelector('video');
    console.log('[BP] startObservingVideoEnd: video=', !!video,
      'paused=', video?.paused, 'ended=', video?.ended,
      'duration=', video?.duration, 'currentTime=', video?.currentTime);

    if (!video) {
      throw new Error('Video element not found for end observation');
    }

    const { promise, cancel } = observeVideoEnd(video);
    activeOperation = { cancel };

    // Start heartbeat
    heartbeatInterval = setInterval(() => {
      postMessage({ type: MSG.HEARTBEAT });
    }, 20000);

    try {
      await promise;
    } finally {
      stopHeartbeat();
      activeOperation = null;
    }

    console.log('[BP] VIDEO_ENDED — sending to SW');
    postMessage({ type: MSG.VIDEO_ENDED });
  }

  function stopHeartbeat() {
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
  }

  // ─── Safe message sender ─────────────────────────────────────────────────────
  // chrome.runtime.sendMessage throws synchronously with "Extension context
  // invalidated" when the extension is reloaded while this content script is
  // still alive. Wrapping in try-catch prevents uncaught errors.

  function postMessage(msg) {
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch (_) {
      // Extension was reloaded — stop the SPA nav poll and silently ignore
      clearInterval(navPollInterval);
    }
  }

  // ─── SPA navigation detection ────────────────────────────────────────────────
  // BrainPOP uses Vue Router (pushState) — MutationObserver on documentElement
  // doesn't catch URL changes, so we poll every 300ms instead.

  const navPollInterval = setInterval(() => {
    const currentUrl = window.location.href;
    if (currentUrl !== lastKnownUrl) {
      lastKnownUrl = currentUrl;
      console.log('[BP] SPA navigation detected:', currentUrl);
      sendPageReady();
    }
  }, 300);

  // ─── Message handler ─────────────────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const { type } = message;

    if (type === MSG.CANCEL) {
      if (activeOperation) { activeOperation.cancel(); activeOperation = null; }
      stopHeartbeat();
      sendResponse({ ok: true });
      return false;
    }

    if (type === MSG.COLLECT_LINKS) {
      const timeout = message.timeoutMs || 8000;
      collectTopicLinksAsync(timeout).then((result) => {
        if (result.links.length > 0) {
          postMessage({
            type: MSG.LINKS_COLLECTED,
            payload: {
              links: result.links,
              topicTitles: result.topicTitles,
              sections: result.sections,
              sectionOrder: result.sectionOrder,
              linkSections: result.linkSections,
              gradeLevel: result.gradeLevel,
            },
          });
        } else {
          postMessage({
            type: MSG.ACTION_FAILED,
            payload: { action: 'COLLECT_LINKS', reason: 'No topic links found on this page' },
          });
        }
      }).catch((err) => {
        postMessage({
          type: MSG.ACTION_FAILED,
          payload: { action: 'COLLECT_LINKS', reason: err.message },
        });
      });
      sendResponse({ ok: true });
      return false;
    }

    if (type === MSG.CLICK_WATCH_MOVIE) {
      const timeout = message.timeoutMs || 10000;
      clickWatchMovie(timeout).then(() => {
        postMessage({ type: MSG.WATCH_MOVIE_CLICKED });
      }).catch((err) => {
        postMessage({ type: MSG.ACTION_FAILED, payload: { action: 'CLICK_WATCH_MOVIE', reason: err.message } });
      });
      sendResponse({ ok: true });
      return false;
    }

    if (type === MSG.CLICK_PLAY) {
      const timeout = message.timeoutMs || 8000;
      clickPlay(timeout).then(() => {
        postMessage({ type: MSG.PLAY_CLICKED });
      }).catch((err) => {
        postMessage({ type: MSG.ACTION_FAILED, payload: { action: 'CLICK_PLAY', reason: err.message } });
      });
      sendResponse({ ok: true });
      return false;
    }

    if (type === MSG.OBSERVE_VIDEO_END) {
      startObservingVideoEnd().catch((err) => {
        postMessage({ type: MSG.ACTION_FAILED, payload: { action: 'OBSERVE_VIDEO_END', reason: err.message } });
      });
      sendResponse({ ok: true });
      return false;
    }

    if (type === MSG.PAUSE_VIDEO) {
      const video = document.querySelector('video');
      if (video) video.pause();
      sendResponse({ ok: true });
      return false;
    }

    if (type === MSG.RESUME_VIDEO) {
      const video = document.querySelector('video');
      if (video) video.play();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  // ─── Initial PAGE_READY ──────────────────────────────────────────────────────

  function sendPageReady() {
    const url = window.location.href;
    setTimeout(() => {
      const pageType = detectPageType(url);
      console.log('[BP] sendPageReady: url=', url, 'pageType=', pageType);
      postMessage({ type: MSG.PAGE_READY, payload: { url, pageType } });
    }, 300);
  }

  sendPageReady();
})();
