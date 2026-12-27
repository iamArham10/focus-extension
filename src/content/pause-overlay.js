/**
 * Still — Mindful Pause Overlay Content Script (Manifest V3)
 *
 * Runs at document_start on http(s) top-level HTML pages.
 * - Uses a fast local pauseHint check to avoid waking the SW on unaffected pages
 *   and applies a brief fail-open veil on likely-paused hosts to prevent FOUC.
 * - Renders inside a closed Shadow DOM native <dialog>.showModal() (browser Top Layer,
 *   above fullscreen video, zero <html> style mutations for React/Next.js hydration safety).
 * - Blocks keystroke leakage into page hotkeys (YouTube/X/Reddit), implements full Tab
 *   focus trapping, pauses Shadow DOM media + mutes tab audio via SW, supports BFCache,
 *   visibility-aware countdowns, tab-scoped "This visit", and multi-tab sync.
 */
(() => {
  if (window !== window.top) return;
  if (window.__STILL_PAUSE_OVERLAY_INIT__) return;
  window.__STILL_PAUSE_OVERLAY_INIT__ = true;

  // Bail cleanly on XML/RSS/SVG/non-HTML documents
  if (document.contentType && !document.contentType.toLowerCase().includes('html')) {
    return;
  }

  const OVERLAY_HOST_ID = 'still-mindful-pause-root';
  const VEIL_HOST_ID = 'still-pre-veil-root';
  const BAR_HOST_ID = 'still-timebox-bar-root';

  let overlayActive = false;
  let activeOverlayDomainKey = null;
  let activeOverlayCleanup = null;
  let activeBarCleanup = null;
  let reinterventionTimer = null;
  let activePassExpiresAt = null;
  let activePassDurationMs = null;
  let activePassShowBar = true;
  let activePassIsDark = false;
  let checkSeq = 0;
  let lastCheckedUrl = '';

  function isHtmlReadyRoot() {
    return Boolean(document.documentElement && document.documentElement instanceof HTMLElement);
  }

  function resolveDarkTheme(themePref) {
    if (themePref === 'dark') return true;
    if (themePref === 'light') return false;
    return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  /** Recursively pause media elements including open Shadow DOM players (e.g., Reddit). */
  function pauseMediaInTree(root) {
    if (!root || !root.querySelectorAll) return;
    const mediaEls = root.querySelectorAll('video, audio');
    for (const el of mediaEls) {
      try {
        if (!el.paused) el.pause();
      } catch {
        // Ignore
      }
    }
    const allEls = root.querySelectorAll('*');
    for (const node of allEls) {
      if (node.shadowRoot) {
        pauseMediaInTree(node.shadowRoot);
      }
    }
  }

  function pauseExistingMedia() {
    requestAnimationFrame(() => {
      pauseMediaInTree(document);
    });
  }

  function handleMediaPlayCapture(event) {
    if (!overlayActive) return;
    const el = event.target;
    if (el && typeof el.pause === 'function') {
      try {
        el.pause();
      } catch {
        // Ignore
      }
    }
  }

  document.addEventListener('play', handleMediaPlayCapture, true);
  document.addEventListener('playing', handleMediaPlayCapture, true);

  async function sendRuntimeMessage(payload) {
    if (!chrome.runtime?.id) return null;
    try {
      return await chrome.runtime.sendMessage(payload);
    } catch {
      return null;
    }
  }

  function removePreVeil() {
    const el = document.getElementById(VEIL_HOST_ID);
    if (el) el.remove();
  }

  function mountPreVeil(isDark) {
    if (!isHtmlReadyRoot() || overlayActive || document.getElementById(VEIL_HOST_ID)) return;
    const veil = document.createElement('still-veil-host');
    veil.id = VEIL_HOST_ID;
    veil.style.cssText = `all:initial!important;position:fixed!important;inset:0!important;z-index:2147483646!important;display:block!important;background:${
      isDark ? '#1a1a1a' : '#f5f5f5'
    }!important;pointer-events:none!important;`;
    document.documentElement.appendChild(veil);
    // Strict fail-open safety timeout so a slow SW can never keep a page covered
    setTimeout(removePreVeil, 350);
  }

  function hostMatchesAny(host, domains) {
    if (!Array.isArray(domains) || domains.length === 0) return false;
    const h = host.toLowerCase().replace(/\.$/, '');
    for (const d of domains) {
      if (h === d || h.endsWith(`.${d}`)) return true;
    }
    return false;
  }

  async function shouldContactServiceWorkerFastPath() {
    try {
      const data = await chrome.storage.local.get('pauseHint');
      const hint = data?.pauseHint;
      if (!hint) return { querySw: true, preVeil: false, isDark: resolveDarkTheme('system') };

      const isDark = resolveDarkTheme(hint.theme);
      if (hint.snoozeUntil && Date.now() < hint.snoozeUntil) {
        return { querySw: false, preVeil: false, isDark };
      }

      const host = window.location.hostname.toLowerCase().replace(/\.$/, '');
      const matchesBlock = hostMatchesAny(host, hint.blockDomains);
      const matchesPause = hint.pauseEnabled && hostMatchesAny(host, hint.pauseDomains);

      if (matchesBlock) {
        return { querySw: true, preVeil: false, isDark };
      }
      if (matchesPause) {
        return { querySw: true, preVeil: true, isDark };
      }
      if (hint.pauseAll) {
        // Avoid flashing veil on localhost/common auth hosts
        const isLocal = host === 'localhost' || host.startsWith('127.') || host.endsWith('.local');
        return { querySw: true, preVeil: !isLocal, isDark };
      }
      return { querySw: false, preVeil: false, isDark };
    } catch {
      return { querySw: true, preVeil: false, isDark: resolveDarkTheme('system') };
    }
  }

  function clearReintervention() {
    if (reinterventionTimer) {
      clearTimeout(reinterventionTimer);
      reinterventionTimer = null;
    }
    activePassExpiresAt = null;
    activePassDurationMs = null;
    if (activeBarCleanup) {
      activeBarCleanup();
      activeBarCleanup = null;
    }
  }

  function mountTopProgressBar(expiresAt, durationMs, isDark) {
    if (activeBarCleanup) {
      activeBarCleanup();
      activeBarCleanup = null;
    }
    if (!expiresAt || !durationMs || durationMs <= 0) return;

    const doMount = () => {
      if (!isHtmlReadyRoot() || !activePassExpiresAt || activePassExpiresAt !== expiresAt) return;
      const existing = document.getElementById(BAR_HOST_ID);
      if (existing) existing.remove();

      const host = document.createElement('still-bar-host');
      host.id = BAR_HOST_ID;
      host.style.cssText =
        'all:initial!important;position:fixed!important;top:0!important;left:0!important;right:0!important;height:3px!important;z-index:2147483646!important;pointer-events:none!important;display:block!important;';

      const shadow = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = `
        .track {
          width: 100%;
          height: 3px;
          background: ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'};
          overflow: hidden;
        }
        .fill {
          height: 100%;
          width: 100%;
          transform-origin: left center;
          background: #2e6da4;
          transition: transform 0.9s linear;
        }
      `;
      const track = document.createElement('div');
      track.className = 'track';
      const fill = document.createElement('div');
      fill.className = 'fill';
      track.appendChild(fill);
      shadow.appendChild(style);
      shadow.appendChild(track);

      document.documentElement.appendChild(host);

      const updateFill = () => {
        const remaining = Math.max(0, expiresAt - Date.now());
        const ratio = Math.max(0, Math.min(1, remaining / durationMs));
        fill.style.transform = `scaleX(${ratio})`;
      };

      updateFill();
      const intervalId = setInterval(updateFill, 1000);

      activeBarCleanup = () => {
        clearInterval(intervalId);
        host.remove();
      };
    };

    // Defer mounting non-blocking progress bar until after load/hydration to avoid React/Next hydration mismatches
    if (document.readyState === 'complete') {
      doMount();
    } else {
      window.addEventListener('load', doMount, { once: true });
    }
  }

  function scheduleReintervention(expiresAt, durationMs, showBar, isDark) {
    clearReintervention();
    const remainingMs = expiresAt - Date.now();
    if (remainingMs <= 0) return;

    activePassExpiresAt = expiresAt;
    activePassDurationMs = durationMs;
    activePassShowBar = showBar;
    activePassIsDark = isDark;

    if (showBar) {
      mountTopProgressBar(expiresAt, durationMs, isDark);
    }

    const safeDelay = Math.min(remainingMs + 250, 24 * 60 * 60 * 1000);
    reinterventionTimer = setTimeout(() => {
      if (activePassExpiresAt && Date.now() >= activePassExpiresAt) {
        clearReintervention();
        checkCurrentUrl(true);
      }
    }, safeDelay);
  }

  function buildOverlayStyles(isDark) {
    const page = isDark ? '#1a1a1a' : '#f5f5f5';
    const box = isDark ? '#222' : '#fff';
    const text = isDark ? '#ddd' : '#333';
    const muted = isDark ? '#aaa' : '#666';
    const border = isDark ? '#444' : '#ddd';
    const inputBorder = isDark ? '#777' : '#aaa';
    const button = isDark ? '#333' : '#f5f5f5';
    const buttonHover = isDark ? '#404040' : '#e6e6e6';
    const link = isDark ? '#7ab8e6' : '#2a6496';
    const error = isDark ? '#e58a88' : '#a94442';

    return `
      :host {
        all: initial;
      }
      * {
        box-sizing: border-box;
      }
      dialog {
        color-scheme: ${isDark ? 'dark' : 'light'};
        margin: 0;
        padding: 0;
        border: none;
        width: 100vw;
        height: 100vh;
        max-width: 100vw;
        max-height: 100vh;
        background: transparent;
        overflow: hidden;
      }
      dialog::backdrop {
        background: transparent;
      }
      .page {
        position: fixed;
        inset: 0;
        padding: 80px 16px 32px;
        overflow-y: auto;
        overscroll-behavior: contain;
        background: ${page};
        color: ${text};
        font: 14px/1.43 Arial, Helvetica, sans-serif;
      }
      .box {
        max-width: 520px;
        margin: 0 auto;
        padding: 24px;
        border: 1px solid ${border};
        background: ${box};
      }
      h1 {
        margin: 0;
        font-size: 24px;
        line-height: 1.25;
        overflow-wrap: anywhere;
      }
      p {
        margin: 0 0 16px;
      }
      .muted {
        color: ${muted};
      }
      .prompt {
        margin-top: 16px;
        font-size: 16px;
      }
      .bar {
        height: 12px;
        margin: 6px 0 20px;
        border: 1px solid ${inputBorder};
      }
      .bar-fill {
        width: 0;
        height: 100%;
        background: #2e6da4;
        transition: width 120ms linear;
      }
      label {
        display: block;
        margin-bottom: 4px;
      }
      input {
        width: 100%;
        height: 32px;
        padding: 4px 8px;
        border: 1px solid ${inputBorder};
        border-radius: 0;
        background: ${box};
        color: ${text};
        font: inherit;
      }
      .reasons {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 14px;
        margin: 6px 0 20px;
      }
      button {
        padding: 5px 12px;
        border: 1px solid ${inputBorder};
        border-radius: 0;
        background: ${button};
        color: ${text};
        font: inherit;
        cursor: pointer;
      }
      button:hover:not(:disabled) {
        background: ${buttonHover};
      }
      button:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      button.primary,
      button.active {
        border-color: #2e6da4;
        background: #2e6da4;
        color: #fff;
      }
      button.primary:hover:not(:disabled),
      button.active:hover:not(:disabled) {
        background: #245682;
      }
      button.link {
        padding: 0;
        border: 0;
        background: none;
        color: ${link};
      }
      button.link:hover:not(:disabled) {
        background: none;
        text-decoration: underline;
      }
      :focus-visible {
        outline: 2px solid ${link};
        outline-offset: 1px;
      }
      .continue {
        margin-top: 20px;
        padding-top: 16px;
        border-top: 1px solid ${border};
      }
      .durations {
        display: flex;
        margin: 4px 0 12px;
      }
      .durations button {
        position: relative;
      }
      .durations button + button {
        margin-left: -1px;
      }
      .durations button:focus-visible {
        z-index: 1;
      }
      .error {
        margin-top: 8px;
        color: ${error};
      }
      .footer {
        display: flex;
        justify-content: space-between;
        gap: 16px;
        margin-top: 24px;
        padding-top: 12px;
        border-top: 1px solid ${border};
        color: ${muted};
        font-size: 12px;
      }
      .footer-links {
        display: flex;
        gap: 14px;
      }
    `;
  }

  function mountPauseOverlay(payload, isReintervention = false) {
    removePreVeil();
    if (!isHtmlReadyRoot()) return;

    if (activeOverlayCleanup) {
      activeOverlayCleanup();
      activeOverlayCleanup = null;
    }

    const { evaluation, pauseConfig, theme, prompt, todayResisted, canQuickAllow } = payload;
    const isDark = resolveDarkTheme(theme);
    const waitSeconds = Math.max(1, evaluation.waitSeconds || pauseConfig?.durationSec || 5);
    const styleMode = pauseConfig?.style || 'breathing';
    const domain = evaluation.domain || window.location.hostname;
    const domainKey = evaluation.domainKey || domain;
    const visitCount = evaluation.visitCountInHour || 1;

    overlayActive = true;
    activeOverlayDomainKey = domainKey;

    // Exit fullscreen so overlay is never occluded behind a fullscreen video
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      document.exitFullscreen().catch?.(() => {});
    }

    // Mute tab audio at browser level (silences Shadow DOM videos, iframes, Web Audio) + pause DOM media
    sendRuntimeMessage({ type: 'SET_TAB_MUTE', muted: true });
    pauseExistingMedia();

    const existing = document.getElementById(OVERLAY_HOST_ID);
    if (existing) existing.remove();

    const host = document.createElement('still-pause-host');
    host.id = OVERLAY_HOST_ID;
    host.style.cssText =
      'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;display:block!important;visibility:visible!important;opacity:1!important;';

    const shadow = host.attachShadow({ mode: 'closed' });
    const styleEl = document.createElement('style');
    styleEl.textContent = buildOverlayStyles(isDark);
    shadow.appendChild(styleEl);

    // Use native <dialog> + showModal() to enter Chrome's Top Layer and inert background page
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', `Pause before opening ${domain}`);

    const backdrop = document.createElement('div');
    backdrop.className = 'page';

    const card = document.createElement('div');
    card.className = 'box';

    const heading = document.createElement('h1');
    heading.textContent = domain;
    card.appendChild(heading);

    const statusLine = document.createElement('p');
    statusLine.className = 'muted';
    if (isReintervention) {
      statusLine.textContent = 'Your time on this site is up.';
    } else {
      const facts = [];
      if (visitCount > 1) facts.push(`Visit ${visitCount} this hour`);
      if (todayResisted > 0) facts.push(`${todayResisted} visit${todayResisted === 1 ? '' : 's'} stopped today`);
      statusLine.textContent = facts.join(', ');
    }
    if (statusLine.textContent) card.appendChild(statusLine);

    const promptLine = document.createElement('p');
    promptLine.className = 'prompt';
    promptLine.textContent = isReintervention
      ? 'Are you done here?'
      : prompt || 'Is this what you meant to open?';
    card.appendChild(promptLine);

    // Countdown: a line of text and a plain bar
    const countText = document.createElement('div');
    card.appendChild(countText);
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.setAttribute('aria-hidden', 'true');
    const barFill = document.createElement('div');
    barFill.className = 'bar-fill';
    bar.appendChild(barFill);
    card.appendChild(bar);

    // "Ask me why" style: a reason is needed before continuing
    let intentionInput = null;
    if (styleMode === 'intention') {
      const label = document.createElement('label');
      label.textContent = 'What do you need here?';
      label.htmlFor = 'intention';
      intentionInput = document.createElement('input');
      intentionInput.type = 'text';
      intentionInput.id = 'intention';
      intentionInput.maxLength = 120;
      card.appendChild(label);
      card.appendChild(intentionInput);

      const reasons = document.createElement('div');
      reasons.className = 'reasons';
      for (const reason of ['Look something up', 'Work', 'Reply to someone', 'Taking a break']) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'link';
        btn.textContent = reason;
        btn.addEventListener('click', () => {
          intentionInput.value = reason;
          updateContinueButton();
        });
        reasons.appendChild(btn);
      }
      card.appendChild(reasons);
    }

    // Primary CTA — Always immediately clickable
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'primary';
    closeBtn.textContent = 'Close tab';
    card.appendChild(closeBtn);

    // Secondary section — Time-box picker + Continue button
    const secondary = document.createElement('div');
    secondary.className = 'continue';

    const durationOptions = [
      { label: '5 min', minutes: 5 },
      { label: '15 min', minutes: 15 },
      { label: '30 min', minutes: 30 },
      { label: 'This visit', minutes: 0 }
    ];
    let selectedMinutes = Number(pauseConfig?.defaultPassMinutes ?? 5);
    if (!durationOptions.some((o) => o.minutes === selectedMinutes)) {
      selectedMinutes = 5;
    }

    const durLabel = document.createElement('div');
    durLabel.textContent = 'Or open it for:';
    secondary.appendChild(durLabel);

    const durRow = document.createElement('div');
    durRow.className = 'durations';
    durRow.setAttribute('role', 'group');
    durRow.setAttribute('aria-label', 'Open it for');
    const durButtons = [];

    for (const opt of durationOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = opt.minutes === selectedMinutes ? 'active' : '';
      btn.setAttribute('aria-pressed', String(opt.minutes === selectedMinutes));
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        selectedMinutes = opt.minutes;
        for (const b of durButtons) {
          const isActive = b === btn;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-pressed', String(isActive));
        }
        updateContinueButton();
      });
      durButtons.push(btn);
      durRow.appendChild(btn);
    }
    secondary.appendChild(durRow);

    const continueBtn = document.createElement('button');
    continueBtn.type = 'button';
    continueBtn.disabled = true;
    secondary.appendChild(continueBtn);

    const inlineError = document.createElement('div');
    inlineError.className = 'error';
    inlineError.style.display = 'none';
    inlineError.setAttribute('role', 'alert');
    secondary.appendChild(inlineError);

    card.appendChild(secondary);

    // Footer links
    const footer = document.createElement('div');
    footer.className = 'footer';

    const hintSpan = document.createElement('span');
    hintSpan.textContent = 'Press Esc to close the tab';
    footer.appendChild(hintSpan);

    const actionsSpan = document.createElement('span');
    actionsSpan.className = 'footer-links';
    const canGoBack =
      typeof window.navigation?.canGoBack === 'boolean'
        ? window.navigation.canGoBack
        : window.history.length > 1;

    let submitting = false;

    if (canGoBack) {
      const backLink = document.createElement('button');
      backLink.type = 'button';
      backLink.className = 'link';
      backLink.textContent = 'Go back';
      backLink.addEventListener('click', async () => {
        if (submitting) return;
        submitting = true;
        await sendRuntimeMessage({ type: 'RECORD_RESISTED' });
        // Do NOT remove overlay before history.back() — prevents flashing site or zero-wait bypass if back is a no-op
        window.history.back();
        setTimeout(() => {
          submitting = false;
        }, 1200);
      });
      actionsSpan.appendChild(backLink);
    }

    let allowLink = null;
    if (canQuickAllow !== false) {
      allowLink = document.createElement('button');
      allowLink.type = 'button';
      allowLink.className = 'link';
      allowLink.textContent = 'Always allow this site';
      allowLink.disabled = true; // Only enabled after countdown finishes
      allowLink.addEventListener('click', async () => {
        if (submitting || allowLink.disabled) return;
        submitting = true;
        inlineError.style.display = 'none';
        const res = await sendRuntimeMessage({ type: 'SET_SITE_RULE', pattern: domainKey, action: 'allow' });
        if (res?.ok) {
          cleanup();
        } else {
          submitting = false;
          inlineError.textContent = res?.error || 'Could not update site rule right now.';
          inlineError.style.display = 'block';
        }
      });
      actionsSpan.appendChild(allowLink);
    }

    footer.appendChild(actionsSpan);
    card.appendChild(footer);

    backdrop.appendChild(card);
    dialog.appendChild(backdrop);
    shadow.appendChild(dialog);

    document.documentElement.appendChild(host);
    try {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      }
    } catch {
      // Fallback: dialog stays displayed fixed fullscreen
    }

    // Prevent native dialog cancel (Escape) from closing the dialog without running handleCloseTab
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      handleCloseTab();
    });

    // Watchdog: if page JS or React hydration removes host while overlay is active, re-attach (capped retries)
    let reattachAttempts = 0;
    const domObserver = new MutationObserver(() => {
      if (!overlayActive) return;
      if (!host.isConnected && isHtmlReadyRoot()) {
        if (reattachAttempts < 5) {
          reattachAttempts += 1;
          document.documentElement.appendChild(host);
          try {
            if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
          } catch {
            // Ignore
          }
        } else {
          cleanup();
        }
      }
    });
    domObserver.observe(document.documentElement, { childList: true });

    // Visibility-aware countdown (background Ctrl+Click tabs do NOT tick until viewed!)
    const totalMs = waitSeconds * 1000;
    const breaths = Math.max(1, Math.round(waitSeconds / 8));
    let accumulatedVisibleMs = 0;
    let lastVisibleTickTs = document.visibilityState === 'visible' ? Date.now() : null;
    let countdownDone = false;
    let tickId = null;

    function updateContinueButton() {
      const remainingSec = Math.max(0, Math.ceil((totalMs - accumulatedVisibleMs) / 1000));
      if (!countdownDone) {
        continueBtn.disabled = true;
        continueBtn.textContent = `Continue in ${remainingSec}s`;
        if (allowLink) allowLink.disabled = true;
        return;
      }

      if (allowLink) allowLink.disabled = false;

      if (styleMode === 'intention' && intentionInput && intentionInput.value.trim().length < 2) {
        continueBtn.disabled = true;
        continueBtn.textContent = 'Write a reason to continue';
        return;
      }

      continueBtn.disabled = false;
      continueBtn.textContent = 'Continue';
    }

    if (intentionInput) {
      intentionInput.addEventListener('input', updateContinueButton);
    }

    const tick = () => {
      const now = Date.now();
      if (document.visibilityState === 'visible') {
        if (lastVisibleTickTs !== null) {
          accumulatedVisibleMs += Math.max(0, Math.min(500, now - lastVisibleTickTs));
        }
        lastVisibleTickTs = now;
        pauseExistingMedia();
      } else {
        lastVisibleTickTs = null;
      }

      const progress = Math.min(1, accumulatedVisibleMs / totalMs);
      const remainingSec = Math.max(0, Math.ceil((totalMs - accumulatedVisibleMs) / 1000));

      if (remainingSec === 0) {
        countdownDone = true;
        barFill.style.width = '100%';
        countText.textContent = 'You can continue now.';
        if (tickId !== null) {
          clearInterval(tickId);
          tickId = null;
        }
      } else if (styleMode === 'breathing') {
        // The bar fills while breathing in and empties while breathing out
        const phase = (progress * breaths) % 1;
        const breathingIn = phase < 0.5;
        barFill.style.width = `${(breathingIn ? phase : 1 - phase) * 200}%`;
        countText.textContent = `${breathingIn ? 'Breathe in' : 'Breathe out'} (${remainingSec})`;
      } else {
        barFill.style.width = `${progress * 100}%`;
        countText.textContent = `Wait ${remainingSec} second${remainingSec === 1 ? '' : 's'}`;
      }

      updateContinueButton();
    };

    tick();
    if (!countdownDone) {
      tickId = setInterval(tick, 120);
    }

    function getFocusableElements() {
      return [...shadow.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
    }

    function blockPageKeyLeak(e) {
      if (!overlayActive) return;
      // Stop ALL key events in capture phase from ever reaching YouTube/X/Reddit hotkeys
      e.stopImmediatePropagation();
      e.stopPropagation();
    }

    function onKeyDown(e) {
      if (!overlayActive) return;
      // Prevent any keystroke from leaking to page shortcuts (YouTube f/k/Space//, X n, etc.)
      e.stopImmediatePropagation();
      e.stopPropagation();

      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      // Focus trap for Tab / Shift+Tab inside Shadow DOM
      if (e.key === 'Tab') {
        const focusables = getFocusableElements();
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const current = shadow.activeElement;
        const idx = focusables.indexOf(current);
        if (e.shiftKey) {
          if (idx <= 0) {
            e.preventDefault();
            focusables[focusables.length - 1].focus();
          }
        } else if (idx === -1 || idx === focusables.length - 1) {
          e.preventDefault();
          focusables[0].focus();
        }
        return;
      }

      if (e.repeat) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        handleCloseTab();
        return;
      }

      if (e.key === 'Enter') {
        const active = shadow.activeElement;
        if (active === intentionInput) {
          if (!continueBtn.disabled) {
            e.preventDefault();
            continueBtn.click();
          }
          return;
        }
        // Only map Enter to Close Tab when focus is on closeBtn or neutral (not other buttons)
        if (!active || active === dialog || active === closeBtn) {
          e.preventDefault();
          handleCloseTab();
        }
        return;
      }

      // Block background scroll keys when not typing in intentionInput
      if (
        shadow.activeElement !== intentionInput &&
        [' ', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)
      ) {
        if (e.key === ' ' && shadow.activeElement?.tagName === 'BUTTON') return;
        e.preventDefault();
      }
    }

    function onFocusIn(e) {
      if (!overlayActive) return;
      if (e.target !== host) {
        const target = styleMode === 'intention' && intentionInput ? intentionInput : closeBtn;
        target.focus();
      }
    }

    function cleanup() {
      if (tickId !== null) {
        clearInterval(tickId);
        tickId = null;
      }
      domObserver.disconnect();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', blockPageKeyLeak, true);
      window.removeEventListener('keypress', blockPageKeyLeak, true);
      window.removeEventListener('focusin', onFocusIn, true);
      overlayActive = false;
      activeOverlayDomainKey = null;
      sendRuntimeMessage({ type: 'SET_TAB_MUTE', muted: false });

      try {
        if (dialog.open) dialog.close();
      } catch {
        // Ignore
      }
      host.remove();
      activeOverlayCleanup = null;
    }

    async function handleCloseTab() {
      if (submitting) return;
      submitting = true;
      await sendRuntimeMessage({ type: 'RECORD_RESISTED' });
      cleanup();
      await sendRuntimeMessage({ type: 'CLOSE_CURRENT_TAB' });
    }

    closeBtn.addEventListener('click', handleCloseTab);

    continueBtn.addEventListener('click', async () => {
      if (continueBtn.disabled || submitting) return;
      submitting = true;
      inlineError.style.display = 'none';
      const intention = intentionInput ? intentionInput.value.trim() : '';

      if (selectedMinutes === 0) {
        // True tab-scoped "This visit" pass (cleared when tab closes or changes domain)
        const res = await sendRuntimeMessage({ type: 'GRANT_TAB_VISIT_PASS' });
        if (res?.ok) {
          cleanup();
        } else {
          submitting = false;
          inlineError.textContent = res?.error || 'Could not continue right now.';
          inlineError.style.display = 'block';
        }
        return;
      }

      const durationMs = selectedMinutes * 60 * 1000;
      const res = await sendRuntimeMessage({
        type: 'GRANT_PASS',
        durationMs,
        passType: 'pause',
        intention
      });

      if (res?.ok && res.pass?.expiresAt) {
        cleanup();
        scheduleReintervention(
          res.pass.expiresAt,
          durationMs,
          pauseConfig?.showTopProgressBar !== false,
          isDark
        );
      } else {
        submitting = false;
        inlineError.textContent = res?.error || 'Could not continue right now.';
        inlineError.style.display = 'block';
      }
    });

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', blockPageKeyLeak, true);
    window.addEventListener('keypress', blockPageKeyLeak, true);
    window.addEventListener('focusin', onFocusIn, true);
    activeOverlayCleanup = () => cleanup();

    requestAnimationFrame(() => {
      if (styleMode === 'intention' && intentionInput) {
        intentionInput.focus();
      } else {
        closeBtn.focus();
      }
    });
  }

  async function checkCurrentUrl(isReintervention = false, skipFastPath = false) {
    const url = window.location.href;
    if (!url.startsWith('http://') && !url.startsWith('https://')) return;

    const mySeq = ++checkSeq;
    lastCheckedUrl = url;

    if (!skipFastPath && !isReintervention && !overlayActive) {
      const hint = await shouldContactServiceWorkerFastPath();
      if (mySeq !== checkSeq || window.location.href !== url) return;
      if (!hint.querySw) return;
      if (hint.preVeil) {
        mountPreVeil(hint.isDark);
      }
    }

    const response = await sendRuntimeMessage({ type: 'EVALUATE_URL', url });
    removePreVeil();

    // Discard stale responses if a newer navigation or re-check already started
    if (mySeq !== checkSeq || window.location.href !== url) return;
    if (!response?.ok || !response.evaluation) return;

    const { evaluation, pauseConfig, theme } = response;

    if (evaluation.decision === 'block' && response.blockedPageUrl) {
      clearReintervention();
      if (activeOverlayCleanup) activeOverlayCleanup();
      window.location.replace(response.blockedPageUrl);
      return;
    }

    if (evaluation.decision === 'pause') {
      // Keep existing overlay intact across SPA replaceState on the same domain (don't reset timer/input!)
      if (!isReintervention && overlayActive && activeOverlayDomainKey === evaluation.domainKey) {
        return;
      }
      mountPauseOverlay(response, isReintervention);
      return;
    }

    // Decision is 'allow': dismiss any active overlay (e.g. SPA navigated to /login, or pass granted in another tab)
    if (activeOverlayCleanup) {
      activeOverlayCleanup();
    }

    if (evaluation.passExpiresAt && evaluation.passDurationMs) {
      const isDark = resolveDarkTheme(theme);
      scheduleReintervention(
        evaluation.passExpiresAt,
        evaluation.passDurationMs,
        pauseConfig?.showTopProgressBar !== false,
        isDark
      );
    } else {
      clearReintervention();
    }
  }

  // Run immediately at document_start
  checkCurrentUrl(false, false);

  // Instant BFCache restoration check
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      checkCurrentUrl(false, true);
    }
  });

  // Restore original mute state if page unloads while overlay was visible
  window.addEventListener('pagehide', () => {
    if (overlayActive) {
      sendRuntimeMessage({ type: 'SET_TAB_MUTE', muted: false });
    }
  });

  // Check pass expiration immediately when returning to a throttled background tab or after OS sleep
  function checkPassOnVisible() {
    if (document.visibilityState !== 'visible') return;
    if (activePassExpiresAt && Date.now() >= activePassExpiresAt) {
      clearReintervention();
      checkCurrentUrl(true, true);
    }
  }

  document.addEventListener('visibilitychange', checkPassOnVisible);
  window.addEventListener('focus', checkPassOnVisible);

  // History API events + SW push notifications (0ms SPA detection & multi-tab sync)
  const onUrlMaybeChanged = () => {
    if (window.location.href !== lastCheckedUrl) {
      checkCurrentUrl(false, true);
    }
  };

  window.addEventListener('popstate', onUrlMaybeChanged);
  window.addEventListener('hashchange', onUrlMaybeChanged);

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'STILL_REDIRECT_BLOCKED' && message.blockedPageUrl) {
      clearReintervention();
      if (activeOverlayCleanup) activeOverlayCleanup();
      window.location.replace(message.blockedPageUrl);
    } else if (message?.type === 'STILL_URL_CHANGED') {
      checkCurrentUrl(false, true);
    } else if (message?.type === 'STILL_STATE_CHANGED') {
      checkCurrentUrl(false, true);
    }
  });
})();
