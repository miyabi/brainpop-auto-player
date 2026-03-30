// observer.js — DOM utility functions for the content script.
// No side effects on load; all functions are pure utilities.

/**
 * Wait for any of the given CSS selectors to match an element in the DOM.
 * Uses MutationObserver + setInterval polling as belt-and-suspenders.
 *
 * @param {string[]} selectorList - Ordered list of CSS selectors to try.
 * @param {number} timeoutMs - Max wait time in milliseconds.
 * @param {Document|Element} root - Root element to search within (default: document).
 * @returns {{ promise: Promise<Element>, cancel: () => void }}
 */
function waitForElement(selectorList, timeoutMs = 10000, root = document) {
  let cancelled = false;
  let observer = null;
  let intervalId = null;
  let timeoutId = null;

  const promise = new Promise((resolve, reject) => {
    function trySelectors() {
      for (const selector of selectorList) {
        try {
          const el = root.querySelector(selector);
          if (el) return el;
        } catch (_) {
          // Invalid selector — skip
        }
      }
      return null;
    }

    // 1. Immediate check
    const found = trySelectors();
    if (found) {
      resolve(found);
      return;
    }

    // 2. MutationObserver
    observer = new MutationObserver(() => {
      if (cancelled) return;
      const el = trySelectors();
      if (el) {
        cleanup();
        resolve(el);
      }
    });
    observer.observe(root.body || root, { childList: true, subtree: true, attributes: true });

    // 3. Polling fallback (handles attributes/text changes missed by childList)
    intervalId = setInterval(() => {
      if (cancelled) return;
      const el = trySelectors();
      if (el) {
        cleanup();
        resolve(el);
      }
    }, 200);

    // 4. Timeout
    timeoutId = setTimeout(() => {
      if (cancelled) return;
      cleanup();
      reject(new Error(`waitForElement timeout after ${timeoutMs}ms. Tried: ${selectorList.join(', ')}`));
    }, timeoutMs);
  });

  function cleanup() {
    cancelled = true;
    if (observer) { observer.disconnect(); observer = null; }
    if (intervalId) { clearInterval(intervalId); intervalId = null; }
    if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
  }

  return { promise, cancel: cleanup };
}

/**
 * Find the first element matching any selector that also satisfies a test function.
 * Falls back to text content matching for "Watch Movie" type buttons.
 *
 * @param {string[]} selectorList
 * @param {(el: Element) => boolean} testFn
 * @param {number} timeoutMs
 * @param {Document|Element} root
 * @returns {{ promise: Promise<Element>, cancel: () => void }}
 */
function waitForElementMatching(selectorList, testFn, timeoutMs = 10000, root = document) {
  let cancelled = false;
  let observer = null;
  let intervalId = null;
  let timeoutId = null;

  const promise = new Promise((resolve, reject) => {
    function trySelectors() {
      for (const selector of selectorList) {
        try {
          const els = root.querySelectorAll(selector);
          for (const el of els) {
            if (testFn(el)) return el;
          }
        } catch (_) {
          // Invalid selector — skip
        }
      }
      return null;
    }

    const found = trySelectors();
    if (found) { resolve(found); return; }

    observer = new MutationObserver(() => {
      if (cancelled) return;
      const el = trySelectors();
      if (el) { cleanup(); resolve(el); }
    });
    observer.observe(root.body || root, { childList: true, subtree: true, attributes: true });

    intervalId = setInterval(() => {
      if (cancelled) return;
      const el = trySelectors();
      if (el) { cleanup(); resolve(el); }
    }, 200);

    timeoutId = setTimeout(() => {
      if (cancelled) return;
      cleanup();
      reject(new Error(`waitForElementMatching timeout after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  function cleanup() {
    cancelled = true;
    if (observer) { observer.disconnect(); observer = null; }
    if (intervalId) { clearInterval(intervalId); intervalId = null; }
    if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
  }

  return { promise, cancel: cleanup };
}

/**
 * Observe a video element for the 'ended' event.
 * Also polls currentTime vs duration as a fallback for players that don't fire 'ended'.
 *
 * @param {HTMLVideoElement} video
 * @returns {{ promise: Promise<void>, cancel: () => void }}
 */
function observeVideoEnd(video) {
  let cancelled = false;
  let pollId = null;
  let doCleanup = null; // populated inside Promise executor, used by cancel()

  const promise = new Promise((resolve) => {
    function onEnded() {
      if (cancelled) return;
      doCleanup();
      resolve();
    }

    video.addEventListener('ended', onEnded, { once: true });

    // Fallback: poll currentTime >= duration - 0.5s
    pollId = setInterval(() => {
      if (cancelled) return;
      if (video.duration > 0 && video.currentTime >= video.duration - 0.5) {
        doCleanup();
        resolve();
      }
    }, 1000);

    doCleanup = function cleanup() {
      cancelled = true;
      video.removeEventListener('ended', onEnded);
      if (pollId) { clearInterval(pollId); pollId = null; }
    };
  });

  function cancel() {
    if (doCleanup) doCleanup();
  }

  return { promise, cancel };
}
