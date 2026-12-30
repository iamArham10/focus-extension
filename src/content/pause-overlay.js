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
  const FONT_FAMILY = 'Still Hanken Grotesk'; // Named so it can't replace a font of the page's own

  let overlayActive = false;
  let activeOverlayDomainKey = null;
  let activeOverlayCleanup = null;
  let activeBarCleanup = null;
  let reinterventionTimer = null;
  let activePassExpiresAt = null;
  let lastLeaveAt = 0;
  let checkSeq = 0;
  let lastCheckedUrl = '';
  let themeSetting = 'system';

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

  function mountPreVeil(isDark, maxMs = 350) {
    if (!isHtmlReadyRoot() || overlayActive || document.getElementById(VEIL_HOST_ID)) return;
    const veil = document.createElement('still-veil-host');
    veil.id = VEIL_HOST_ID;
    veil.style.cssText = `all:initial!important;position:fixed!important;inset:0!important;z-index:2147483646!important;display:block!important;background:${
      isDark ? '#17191a' : '#fff'
    }!important;pointer-events:none!important;`;
    document.documentElement.appendChild(veil);
    // Strict fail-open safety timeout so a slow SW can never keep a page covered
    setTimeout(removePreVeil, maxMs);
  }

  /**
   * Covers the page, then opens the blocked page. The site may ask "Leave site?", and someone may
   * answer no, so the cover has no time limit. It goes when the site is allowed again.
   */
  function leaveForBlockedPage(blockedPageUrl) {
    clearReintervention();
    if (activeOverlayCleanup) activeOverlayCleanup();
    const covered = document.getElementById(VEIL_HOST_ID)?.localName === 'dialog';
    if (covered && Date.now() - lastLeaveAt < 20_000) return; // Already asked
    lastLeaveAt = Date.now();

    if (!covered && isHtmlReadyRoot()) {
      removePreVeil();
      pauseExistingMedia();
      const isDark = resolveDarkTheme(themeSetting);
      const cover = document.createElement('dialog');
      cover.id = VEIL_HOST_ID;
      cover.style.cssText = `all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;display:grid!important;place-items:center!important;width:100vw!important;height:100vh!important;font:600 24px sans-serif!important;background:${
        isDark ? '#17191a' : '#fff'
      }!important;color:${isDark ? '#f1f3ef' : '#17191a'}!important;`;
      cover.addEventListener('close', () => cover.isConnected && cover.showModal());
      document.documentElement.appendChild(cover);
      cover.showModal(); // Above everything, with the page behind it out of reach
      setTimeout(() => {
        cover.textContent = `${window.location.hostname} is blocked`;
      }, 700);
    }
    window.location.replace(blockedPageUrl);
  }

  function hostMatchesAny(host, domains) {
    if (!Array.isArray(domains) || domains.length === 0) return false;
    const h = host.toLowerCase().replace(/\.$/, '');
    for (const pattern of domains) {
      const d = pattern.split('/')[0];
      if (h === d || h.endsWith(`.${d}`)) return true;
    }
    return false;
  }

  async function shouldContactServiceWorkerFastPath() {
    try {
      const data = await chrome.storage.local.get('pauseHint');
      const hint = data?.pauseHint;
      if (!hint) return { querySw: true, preVeil: false, isDark: resolveDarkTheme('system') };

      themeSetting = hint.theme;
      const isDark = resolveDarkTheme(hint.theme);
      if (hint.snoozeUntil && Date.now() < hint.snoozeUntil) {
        return { querySw: false, preVeil: false, isDark };
      }

      const host = window.location.hostname.toLowerCase().replace(/\.$/, '');
      const path = window.location.pathname.toLowerCase();
      // A rule for one path, like /shorts, only covers the page there, but the worker decides
      const blockRules = hint.blockingEnabled
        ? (hint.blockPatterns || []).filter((pattern) => hostMatchesAny(host, [pattern]))
        : [];
      const matchesBlock = blockRules.some(
        (pattern) => !pattern.includes('/') || path.startsWith(pattern.slice(pattern.indexOf('/')))
      );
      const listedAsPause = hostMatchesAny(host, hint.pausePatterns);
      const matchesPause = hint.pauseEnabled && listedAsPause;

      if (hint.strict && (matchesBlock || listedAsPause)) {
        return { querySw: true, preVeil: true, veilMs: 3000, isDark };
      }
      if (matchesBlock) {
        return { querySw: true, preVeil: true, isDark };
      }
      if (matchesPause) {
        return { querySw: true, preVeil: true, isDark };
      }
      if (hint.pauseAll) {
        // Local pages are skipped by default, so don't cover them for a moment first
        const isLocal = host === 'localhost' || host.startsWith('127.') || host.endsWith('.local');
        return { querySw: true, preVeil: !isLocal, isDark };
      }
      return { querySw: blockRules.length > 0, preVeil: false, isDark };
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
          background: ${isDark ? '#8ad4b0' : '#1f6b4f'};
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

  let fontRequested = false;

  /** Shadow DOM can't declare fonts, so this adds ours to the document. The page doesn't use it. */
  async function loadOverlayFont() {
    if (fontRequested) return;
    fontRequested = true;
    try {
      const response = await fetch(chrome.runtime.getURL('fonts/hanken-grotesk.woff2'));
      const font = new FontFace(FONT_FAMILY, await response.arrayBuffer(), { weight: '100 900' });
      document.fonts.add(await font.load());
    } catch {
      // The system font is used instead
    }
  }

  function buildOverlayStyles(isDark) {
    const page = isDark ? '#17191a' : '#fff';
    const soft = isDark ? '#262a2b' : '#f0f0ed';
    const press = isDark ? '#363b3d' : '#e4e4e0';
    const raised = isDark ? '#4a5052' : '#fff';
    const text = isDark ? '#f1f3ef' : '#17191a';
    const accent = isDark ? '#8ad4b0' : '#1f6b4f';
    const onAccent = isDark ? '#17191a' : '#fff';
    const muted = isDark ? '#adb3af' : '#5c625e';
    const lineStrong = isDark ? '#7a817d' : '#8b918c';
    const error = isDark ? '#ff8f7d' : '#b32a19';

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
        display: flex;
        flex-direction: column;
        padding: 0 24px;
        overflow-y: auto;
        overscroll-behavior: contain;
        background: ${page};
        color: ${text};
        font: 16px/1.45 '${FONT_FAMILY}', 'Helvetica Neue', Arial, sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      .main {
        display: flex;
        flex: 1 0 auto;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: 28px 0;
        text-align: center;
      }
      /* The sun goes between the question and the buttons */
      .copy {
        display: contents;
      }
      h1 {
        max-width: 20ch;
        margin: 6px 0 0;
        font-size: clamp(30px, 4.4vw, 48px);
        font-weight: 700;
        letter-spacing: -0.03em;
        line-height: 1.08;
        text-wrap: balance;
      }
      .timer {
        order: 1;
      }
      .copy > :not(.site, h1) {
        order: 2;
      }
      p {
        margin: 0;
      }
      .site {
        overflow-wrap: anywhere;
        font-size: 18px;
      }
      .site strong {
        font-weight: 700;
      }
      .muted {
        color: ${muted};
      }
      .timer {
        position: relative;
        flex: 0 0 auto;
        display: grid;
        place-items: center;
        width: clamp(170px, 32vh, 280px);
        height: clamp(170px, 32vh, 280px);
        margin: 26px 0;
        font-size: 17px;
      }
      .shape {
        position: absolute;
        inset: 0;
        border-radius: 50%;
      }
      /* Grows as you breathe in, shrinks as you breathe out */
      .breathing .shape {
        background: ${accent};
        transform: scale(calc(0.62 + 0.38 * var(--level, 0)));
        transition: transform 160ms linear;
      }
      .breathing .timer-text {
        color: ${onAccent};
      }
      /* A ring that runs down */
      .counting .shape {
        background: conic-gradient(${accent} calc((1 - var(--level, 0)) * 360deg), ${soft} 0);
        mask: radial-gradient(closest-side, transparent 84%, #000 84.5%);
      }
      .timer-text {
        position: relative;
        line-height: 1.2;
      }
      .timer-text div:last-child {
        font-size: 44px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        letter-spacing: -0.02em;
      }
      label {
        margin-bottom: 8px;
        font-weight: 600;
      }
      input {
        width: 100%;
        max-width: 420px;
        height: 50px;
        padding: 0 16px;
        border: 1.5px solid ${lineStrong};
        border-radius: 14px;
        background: ${page};
        color: ${text};
        font: inherit;
      }
      .reasons {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px 18px;
        margin: 12px 0 22px;
        color: ${muted};
      }
      button {
        min-height: 46px;
        padding: 0 22px;
        border: 0;
        border-radius: 14px;
        background: ${soft};
        color: ${text};
        font: inherit;
        font-weight: 600;
        cursor: pointer;
      }
      button:hover:not(:disabled) {
        background: ${press};
      }
      button:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      button.primary {
        min-height: 54px;
        padding: 0 44px;
        background: ${isDark ? accent : '#17191a'};
        color: ${isDark ? '#17191a' : '#fff'};
      }
      button.primary:hover:not(:disabled) {
        background: ${isDark ? '#a2dfc1' : '#33383a'};
      }
      button.link {
        min-height: 0;
        padding: 0;
        background: none;
        color: inherit;
        font-weight: inherit;
        text-decoration: underline;
        text-decoration-thickness: 1px;
        text-underline-offset: 4px;
      }
      button.link:hover:not(:disabled) {
        background: none;
        text-decoration-thickness: 2px;
      }
      :focus-visible {
        outline: 2px solid ${text};
        outline-offset: 2px;
      }
      .continue {
        margin-top: 24px;
      }
      .continue-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 10px;
        margin-top: 8px;
      }
      .continue-row > button {
        min-width: 158px; /* So the row doesn't move as the seconds count down */
      }
      .durations {
        display: flex;
        padding: 4px;
        border-radius: 14px;
        background: ${soft};
      }
      .durations button {
        min-height: 40px;
        padding: 0 13px;
        border-radius: 10px;
        background: none;
        font-weight: 500;
        font-size: 15px;
        white-space: nowrap;
      }
      .durations button:hover:not(.active) {
        background: ${press};
      }
      .durations button.active {
        background: ${raised};
        font-weight: 700;
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
      }
      @media (forced-colors: active) {
        .durations button.active {
          outline: 2px solid Highlight;
        }
        .shape {
          forced-color-adjust: none;
        }
      }
      .error {
        margin-top: 10px;
        color: ${error};
      }
      .footer {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 4px 24px;
        padding: 12px 0 20px;
        color: ${muted};
        font-size: 14px;
      }
      .footer-links {
        display: flex;
        gap: 24px;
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
    loadOverlayFont();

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
    dialog.setAttribute('aria-label', `Wait before opening ${domain}`);

    const backdrop = document.createElement('div');
    backdrop.className = 'page';

    const main = document.createElement('div');
    main.className = 'main';
    const card = document.createElement('div');
    card.className = 'copy';

    const siteLine = document.createElement('p');
    siteLine.className = 'site';
    const siteName = document.createElement('strong');
    siteName.textContent = domain.replace(/^www\./, '');
    siteLine.appendChild(siteName);
    if (isReintervention) {
      siteLine.append(', your time is up');
    } else if (visitCount > 1) {
      siteLine.append(`, visit ${visitCount} this hour`);
    }
    card.appendChild(siteLine);

    const heading = document.createElement('h1');
    heading.textContent = isReintervention
      ? 'Are you done here?'
      : prompt || 'Is this what you meant to open?';
    card.appendChild(heading);

    // Countdown: a disc to breathe with, or a ring that runs down
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = document.createElement('div');
    timer.className = `timer ${styleMode === 'breathing' && !reducedMotion ? 'breathing' : 'counting'}`;
    const shape = document.createElement('div');
    shape.className = 'shape';
    const timerText = document.createElement('div');
    timerText.className = 'timer-text';
    const countLabel = document.createElement('div');
    const countNumber = document.createElement('div');
    timerText.append(countLabel, countNumber);
    timer.append(shape, timerText);
    const readyStatus = document.createElement('div');
    readyStatus.className = 'sr-only';
    readyStatus.setAttribute('role', 'status');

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
    durLabel.className = 'muted';
    durLabel.textContent = 'Or open it for';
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
    const continueRow = document.createElement('div');
    continueRow.className = 'continue-row';
    continueRow.appendChild(durRow);
    secondary.appendChild(continueRow);

    const continueBtn = document.createElement('button');
    continueBtn.type = 'button';
    continueBtn.disabled = true;
    continueRow.appendChild(continueBtn);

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
    hintSpan.textContent =
      todayResisted > 0
        ? `Esc closes the tab. ${todayResisted} visit${todayResisted === 1 ? '' : 's'} stopped today.`
        : 'Esc closes the tab.';
    footer.appendChild(hintSpan);

    const actionsSpan = document.createElement('span');
    actionsSpan.className = 'footer-links';
    let submitting = false;

    if (window.history.length > 1) {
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
      allowLink.textContent = 'Always open this site';
      allowLink.disabled = true; // Only enabled after countdown finishes
      allowLink.addEventListener('click', async () => {
        if (submitting || allowLink.disabled) return;
        submitting = true;
        inlineError.style.display = 'none';
        const res = await sendRuntimeMessage({ type: 'SET_SITE_RULE', action: 'allow' });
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
    main.append(card, timer, readyStatus);
    backdrop.append(main, footer);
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
    let lastMediaCheckTs = Date.now();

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
        // Walks the whole page to find players inside shadow DOM, so not on every tick
        if (now - lastMediaCheckTs >= 1000) {
          lastMediaCheckTs = now;
          pauseExistingMedia();
        }
      } else {
        lastVisibleTickTs = null;
      }

      const progress = Math.min(1, accumulatedVisibleMs / totalMs);
      const remainingSec = Math.max(0, Math.ceil((totalMs - accumulatedVisibleMs) / 1000));

      if (remainingSec === 0) {
        countdownDone = true;
        timer.style.setProperty('--level', '1');
        countLabel.textContent = 'Ready';
        countNumber.textContent = '';
        readyStatus.textContent = 'You can continue now';
        if (tickId !== null) {
          clearInterval(tickId);
          tickId = null;
        }
      } else if (styleMode === 'breathing') {
        const phase = (progress * breaths) % 1;
        const breathingIn = phase < 0.5;
        timer.style.setProperty('--level', reducedMotion ? progress : (breathingIn ? phase : 1 - phase) * 2);
        countLabel.textContent = breathingIn ? 'Breathe in' : 'Breathe out';
        countNumber.textContent = String(remainingSec);
      } else {
        timer.style.setProperty('--level', progress);
        countLabel.textContent = 'Wait';
        countNumber.textContent = String(remainingSec);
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
        passType: 'pause'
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
      if (!hint.querySw) {
        removePreVeil(); // Left over if this page came back from the back/forward cache
        return;
      }
      if (hint.preVeil) {
        mountPreVeil(hint.isDark, hint.veilMs);
      }
    }

    const response = await sendRuntimeMessage({ type: 'EVALUATE_URL', url });
    // On a block, stay covered until the blocked page replaces this one
    if (response?.evaluation?.decision !== 'block') removePreVeil();

    // Discard stale responses if a newer navigation or re-check already started
    if (mySeq !== checkSeq || window.location.href !== url) return;
    if (!response?.ok || !response.evaluation) return;

    const { evaluation, pauseConfig, theme } = response;

    if (evaluation.decision === 'block' && response.blockedPageUrl) {
      leaveForBlockedPage(response.blockedPageUrl);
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
      lastLeaveAt = 0;
      checkCurrentUrl(false, false);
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

  /** Every open tab gets this, so ask the worker only if this page could be affected. */
  async function handleStateChanged() {
    if (!overlayActive && !activePassExpiresAt) {
      const { querySw } = await shouldContactServiceWorkerFastPath();
      if (!querySw) {
        removePreVeil();
        return;
      }
    }
    checkCurrentUrl(false, true);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'STILL_REDIRECT_BLOCKED' && message.blockedPageUrl) {
      leaveForBlockedPage(message.blockedPageUrl);
    } else if (message?.type === 'STILL_URL_CHANGED') {
      checkCurrentUrl(false, true);
    } else if (message?.type === 'STILL_STATE_CHANGED') {
      handleStateChanged();
    }
  });
})();
