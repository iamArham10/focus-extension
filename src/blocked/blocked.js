/**
 * Still — Blocked page
 */

import { DEFAULT_MESSAGE, FRICTION_CONFIRM_PHRASE } from '../shared/defaults.js';
import { drawSessionDial } from '../shared/dial.js';
import { evaluateUrl, getDomainPassKey } from '../shared/matcher.js';
import { applyTheme, formatCountdown } from '../shared/ui.js';

const BACK_BOUNCE_KEY = 'still_back_bounce';
const RELOAD_ON = ['session', 'snoozeUntil', 'blocking', 'categories', 'subpathRules', 'customRules', 'theme'];

const els = {
  domainName: document.getElementById('domainName'),
  reasonText: document.getElementById('reasonText'),
  statusWord: document.getElementById('statusWord'),
  openSiteBtn: document.getElementById('openSiteBtn'),
  messageText: document.getElementById('messageText'),
  sessionPanel: document.getElementById('sessionPanel'),
  dialSvg: document.getElementById('dialSvg'),
  sessionName: document.getElementById('sessionName'),
  sessionTimer: document.getElementById('sessionTimer'),
  closeTabBtn: document.getElementById('closeTabBtn'),
  goBackBtn: document.getElementById('goBackBtn'),
  statsLine: document.getElementById('statsLine'),
  emergencySection: document.getElementById('emergencySection'),
  revealPassBtn: document.getElementById('revealPassBtn'),
  passDrawer: document.getElementById('passDrawer'),
  passHint: document.getElementById('passHint'),
  phraseInput: document.getElementById('phraseInput'),
  confirmPassBtn: document.getElementById('confirmPassBtn'),
  lockedNotice: document.getElementById('lockedNotice'),
  settingsBtn: document.getElementById('settingsBtn')
};

let sessionTickerId = null;
let passTickerId = null;

function extractSafeTargetUrl() {
  const href = window.location.href;
  const marker = '?target=';
  const idx = href.indexOf(marker);
  if (idx === -1) return null;

  let raw = href.slice(idx + marker.length);
  if (/^https?%3A/i.test(raw)) {
    try {
      raw = decodeURIComponent(raw);
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function wireCoreActions() {
  els.closeTabBtn.addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'CLOSE_CURRENT_TAB' });
    } catch {
      window.close();
    }
  });

  els.settingsBtn.addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS', hash: 'sites' });
    } catch {
      // Ignore
    }
  });

  // Only intercept Escape (always) or Enter on closeTabBtn or in the phrase box
  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      els.closeTabBtn.click();
      return;
    }

    if (e.key === 'Enter') {
      const active = document.activeElement;
      if (active === els.phraseInput) {
        if (!els.confirmPassBtn.disabled) {
          e.preventDefault();
          els.confirmPassBtn.click();
        }
        return;
      }
      if (active === els.closeTabBtn) {
        e.preventDefault();
        els.closeTabBtn.click();
      }
    }
  });

  window.addEventListener('pagehide', () => {
    if (sessionTickerId) clearInterval(sessionTickerId);
    if (passTickerId) clearInterval(passTickerId);
  });
}

function configureGoBackButton() {
  if (window.history.length <= 1) return;

  // Detect back-bounce loops (if we just went back and immediately landed on blocked.html again)
  let nextStep = 1;
  try {
    const raw = sessionStorage.getItem(BACK_BOUNCE_KEY);
    if (raw) {
      const info = JSON.parse(raw);
      if (Date.now() - info.ts < 2500) {
        nextStep = (Number(info.step) || 1) + 1;
      } else {
        sessionStorage.removeItem(BACK_BOUNCE_KEY);
      }
    }
  } catch {
    // Ignore sessionStorage errors
  }

  // If going back bounced multiple times, hide Go Back so user uses Close Tab instead of looping
  if (nextStep > 2) {
    try {
      sessionStorage.removeItem(BACK_BOUNCE_KEY);
    } catch {
      // Ignore
    }
    return;
  }

  els.goBackBtn.classList.remove('hidden');
  els.goBackBtn.addEventListener('click', () => {
    try {
      sessionStorage.setItem(BACK_BOUNCE_KEY, JSON.stringify({ ts: Date.now(), step: nextStep }));
    } catch {
      // Ignore
    }
    window.history.go(-nextStep);
  });
}

async function init() {
  // Never run inside an iframe embedded by an external site
  if (window !== window.top) {
    document.body.textContent = '';
    return;
  }

  wireCoreActions();
  configureGoBackButton();
  watchForChanges();

  const targetUrl = extractSafeTargetUrl();
  const domain = targetUrl ? targetUrl.hostname.replace(/^www\./, '') : 'This site';
  const domainKey = targetUrl ? getDomainPassKey(targetUrl.hostname) : '';
  const pathPart = targetUrl && targetUrl.pathname !== '/' ? targetUrl.pathname : '';

  let stateRes = null;
  try {
    stateRes = await chrome.runtime.sendMessage({
      type: 'GET_STATE',
      url: targetUrl ? targetUrl.href : ''
    });
  } catch {
    stateRes = null;
  }

  if (!stateRes?.ok) {
    els.domainName.textContent = domain;
    els.closeTabBtn.focus();
    return;
  }

  const { config, modes, todayStats, siteState, evaluation } = stateRes;
  applyTheme(config.theme);

  const isActuallyBlocked = Boolean(targetUrl && evaluation?.decision === 'block');

  // Optional custom redirect URL — only redirect if target is genuinely blocked AND redirect URL itself isn't blocked
  const customRedirect = (config.blocking.customRedirectUrl || '').trim();
  if (isActuallyBlocked && customRedirect) {
    try {
      const redirectUrl = new URL(customRedirect);
      if (
        (redirectUrl.protocol === 'http:' || redirectUrl.protocol === 'https:') &&
        redirectUrl.href !== targetUrl.href
      ) {
        const redirectEval = evaluateUrl(redirectUrl.href, config, {}, Date.now());
        if (redirectEval.decision !== 'block') {
          await recordBlockedOnce(targetUrl.href);
          window.location.replace(redirectUrl.href);
          return;
        }
      }
    } catch {
      // Ignore invalid custom redirect URL
    }
  }

  let incrementedNow = false;
  if (isActuallyBlocked) {
    incrementedNow = await recordBlockedOnce(targetUrl.href);
  }

  const displayLabel = pathPart && pathPart.length <= 28 ? `${domain}${pathPart}` : domain;
  els.domainName.textContent = displayLabel;
  els.domainName.title = targetUrl ? targetUrl.href : domain;
  els.reasonText.textContent = siteState?.label || '';
  els.messageText.textContent = config.blocking.mantra || DEFAULT_MESSAGE;

  const resistedTotal = (todayStats.resisted || 0) + (todayStats.blocked || 0) + (incrementedNow ? 1 : 0);
  els.statsLine.textContent = `${resistedTotal} visit${resistedTotal === 1 ? '' : 's'} stopped today`;

  // Study session countdown
  if (modes.activeSession) {
    const { onBreak, part, parts, phaseEndsAt } = modes.phase;
    const name = onBreak ? 'Break' : parts > 1 ? `Focus ${part} of ${parts}` : 'Focus';
    els.sessionPanel.classList.remove('hidden');
    els.sessionName.textContent = name;
    const updateTimer = () => {
      const left = phaseEndsAt - Date.now();
      els.sessionTimer.textContent = formatCountdown(left);
      drawSessionDial(els.dialSvg, config.session);
      if (left > 0 || !sessionTickerId) return;
      clearInterval(sessionTickerId);
      sessionTickerId = null;
      // Show the next phase, once the service worker has had a moment to switch rules
      setTimeout(() => window.location.reload(), 1500);
    };
    updateTimer();
    sessionTickerId = setInterval(updateTimer, 1000);
  }

  // Emergency Pass controls (uses authoritative siteState.isSubpath, never fragile string heuristics)
  const isSubpathBlock = Boolean(siteState?.isSubpath);

  if (targetUrl && !isActuallyBlocked) {
    // A break started, or the rule was changed while this page was open
    els.statusWord.textContent = modes.onBreak ? 'is open for your break' : "isn't blocked right now";
    els.messageText.classList.add('hidden');
    els.reasonText.classList.add('hidden');
    els.openSiteBtn.classList.remove('hidden');
    els.closeTabBtn.classList.remove('btn-primary');
    els.openSiteBtn.addEventListener('click', () => window.location.replace(targetUrl.href));
  } else if (modes.passesDisabled) {
    els.lockedNotice.textContent = !modes.activeSession
      ? 'You set blocked sites to never open.'
      : modes.sessionStrict || modes.neverOpen
        ? "This site won't open until the session ends."
        : 'This site stays blocked until the next break or the end of the session.';
  } else if (isActuallyBlocked && !isSubpathBlock) {
    els.emergencySection.classList.remove('hidden');
    setupEmergencyPass(config.blocking.strictness, domainKey, targetUrl.href);
  }

  els.closeTabBtn.focus();
}

/** Counts a visit, unless this is the same visit reloaded or reached with Back or Forward. */
async function recordBlockedOnce(fullTargetUrl) {
  const type = performance.getEntriesByType('navigation')[0]?.type;
  if (type === 'reload' || type === 'back_forward') return false;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'RECORD_BLOCKED', targetUrl: fullTargetUrl });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

/** Reloads when a change elsewhere, such as ending the session, makes this page out of date. */
function watchForChanges() {
  let reloadTimer = null;
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes.config) return;
    const { oldValue, newValue } = changes.config;
    const changed = RELOAD_ON.some(
      (key) => JSON.stringify(oldValue?.[key]) !== JSON.stringify(newValue?.[key])
    );
    // Don't throw away a half-typed phrase
    if (!changed || !els.passDrawer.classList.contains('hidden')) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => window.location.reload(), 400);
  });
}

function setupEmergencyPass(strictness, domainKey, fullUrl) {
  let countdownStarted = false;
  let deadlineMs = 0;
  let submitting = false;

  const requiresPhrase = strictness === 'friction';

  function updatePassButton() {
    if (submitting) return;
    const waitLeft = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
    if (waitLeft > 0) {
      els.confirmPassBtn.disabled = true;
      els.confirmPassBtn.textContent = `Wait ${waitLeft}s`;
      return;
    }

    if (passTickerId) {
      clearInterval(passTickerId);
      passTickerId = null;
    }

    if (requiresPhrase) {
      const typed = els.phraseInput.value.trim().toLowerCase();
      const expected = FRICTION_CONFIRM_PHRASE.toLowerCase();
      if (typed !== expected) {
        els.confirmPassBtn.disabled = true;
        els.confirmPassBtn.textContent = 'Type the phrase to continue';
        return;
      }
    }

    if (!requiresPhrase) els.passHint.textContent = '';
    els.confirmPassBtn.disabled = false;
    els.confirmPassBtn.textContent = `Open ${domainKey} for 5 minutes`;
  }

  els.revealPassBtn.addEventListener('click', () => {
    els.passDrawer.classList.remove('hidden');
    els.revealPassBtn.classList.add('hidden');

    if (requiresPhrase) {
      els.passHint.textContent = `Type "${FRICTION_CONFIRM_PHRASE}" to open this site for 5 minutes.`;
      els.phraseInput.classList.remove('hidden');
      els.phraseInput.focus();
    } else {
      els.passHint.textContent = 'You can open it in 5 seconds.';
      els.passHint.focus(); // The button can't take focus until the wait is over
    }

    if (!countdownStarted) {
      countdownStarted = true;
      deadlineMs = Date.now() + 5000;
      updatePassButton();
      passTickerId = setInterval(updatePassButton, 250);
    }
  });

  els.phraseInput.addEventListener('input', updatePassButton);

  els.confirmPassBtn.addEventListener('click', async () => {
    if (els.confirmPassBtn.disabled || submitting) return;
    submitting = true;
    els.confirmPassBtn.disabled = true;
    els.confirmPassBtn.textContent = 'Opening…';

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'GRANT_PASS',
        targetUrl: fullUrl,
        durationMs: 5 * 60 * 1000,
        passType: 'block'
      });

      if (res?.ok) {
        window.location.replace(fullUrl);
        return;
      }

      els.passHint.textContent = res?.error || 'Could not open this site.';
    } catch {
      els.passHint.textContent = 'Something went wrong. Please try again.';
    }

    submitting = false;
    updatePassButton();
  });
}

document.addEventListener('DOMContentLoaded', init);
