/**
 * Still — Blocked page
 */

import { FRICTION_CONFIRM_PHRASE } from '../shared/defaults.js';
import { evaluateUrl, getDomainPassKey } from '../shared/matcher.js';

const BACK_BOUNCE_KEY = 'still_back_bounce';
const RECORDED_BLOCK_KEY = 'still_recorded_block_url';

const els = {
  domainName: document.getElementById('domainName'),
  reasonText: document.getElementById('reasonText'),
  messageText: document.getElementById('messageText'),
  sessionText: document.getElementById('sessionText'),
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

function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function applyTheme(theme) {
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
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

  // Only intercept Escape (always) or Enter when focus is neutral or on closeTabBtn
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
      if (!active || active === document.body || active === els.closeTabBtn) {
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
  const canGoBack =
    typeof window.navigation?.canGoBack === 'boolean'
      ? window.navigation.canGoBack
      : window.history.length > 1;

  if (!canGoBack) return;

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
  els.reasonText.textContent = siteState?.label ? `Blocked by Still: ${siteState.label}` : 'Blocked by Still';
  els.messageText.textContent = config.blocking.mantra || 'Stay with what matters right now.';

  const resistedTotal = (todayStats.resisted || 0) + (todayStats.blocked || 0) + (incrementedNow ? 1 : 0);
  els.statsLine.textContent = `${resistedTotal} visit${resistedTotal === 1 ? '' : 's'} stopped today`;

  // Active Focus Session ticker
  if (modes.activeSession && config.session.endsAt) {
    els.sessionText.classList.remove('hidden');
    const updateTimer = () => {
      const left = config.session.endsAt - Date.now();
      if (left <= 0) {
        if (sessionTickerId) {
          clearInterval(sessionTickerId);
          sessionTickerId = null;
        }
        els.sessionText.textContent = 'The focus timer has ended.';
        els.lockedNotice.classList.add('hidden');
        return;
      }
      els.sessionText.textContent = `Focus timer: ${formatCountdown(left)} left`;
    };
    updateTimer();
    sessionTickerId = setInterval(updateTimer, 1000);
  }

  // Emergency Pass controls (uses authoritative siteState.isSubpath, never fragile string heuristics)
  const isSubpathBlock = Boolean(siteState?.isSubpath);

  if (modes.sessionLocked) {
    els.lockedNotice.classList.remove('hidden');
  } else if (isActuallyBlocked && !isSubpathBlock) {
    els.emergencySection.classList.remove('hidden');
    setupEmergencyPass(config.blocking.strictness, domainKey, targetUrl.href);
  }

  els.closeTabBtn.focus();
}

async function recordBlockedOnce(fullTargetUrl) {
  try {
    if (sessionStorage.getItem(RECORDED_BLOCK_KEY) === fullTargetUrl) {
      return false;
    }
    const res = await chrome.runtime.sendMessage({
      type: 'RECORD_BLOCKED',
      targetUrl: fullTargetUrl
    });
    if (res?.ok) {
      sessionStorage.setItem(RECORDED_BLOCK_KEY, fullTargetUrl);
      return true;
    }
  } catch {
    // Ignore
  }
  return false;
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
      els.confirmPassBtn.focus();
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
