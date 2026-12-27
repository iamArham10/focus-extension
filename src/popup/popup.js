/**
 * Still — Toolbar Popup Controller
 */

let state = null;
let initializedLockPref = false;
let lockNextSession = false;
let timerInterval = null;
let toastTimer = null;

const els = {
  statusText: document.getElementById('statusText'),
  openOptionsBtn: document.getElementById('openOptionsBtn'),
  snoozeBanner: document.getElementById('snoozeBanner'),
  snoozeText: document.getElementById('snoozeText'),
  resumeSnoozeBtn: document.getElementById('resumeSnoozeBtn'),
  siteDomain: document.getElementById('siteDomain'),
  siteHint: document.getElementById('siteHint'),
  siteControl: document.getElementById('siteControl'),
  blockingToggle: document.getElementById('blockingToggle'),
  blockSubtitle: document.getElementById('blockSubtitle'),
  sessionIdleRow: document.getElementById('sessionIdleRow'),
  sessionActiveRow: document.getElementById('sessionActiveRow'),
  sessionTimerLabel: document.getElementById('sessionTimerLabel'),
  sessionModeHint: document.getElementById('sessionModeHint'),
  endSessionBtn: document.getElementById('endSessionBtn'),
  customTimerChip: document.getElementById('customTimerChip'),
  customTimerRow: document.getElementById('customTimerRow'),
  customMinutesInput: document.getElementById('customMinutesInput'),
  cancelCustomBtn: document.getElementById('cancelCustomBtn'),
  lockSessionCheckbox: document.getElementById('lockSessionCheckbox'),
  pauseToggle: document.getElementById('pauseToggle'),
  pauseSubtitle: document.getElementById('pauseSubtitle'),
  pauseScopeControl: document.getElementById('pauseScopeControl'),
  todayStats: document.getElementById('todayStats'),
  snoozeBtn: document.getElementById('snoozeBtn'),
  frictionOverlay: document.getElementById('frictionOverlay'),
  frictionDesc: document.getElementById('frictionDesc'),
  frictionHoldBtn: document.getElementById('frictionHoldBtn'),
  frictionHoldFill: document.getElementById('frictionHoldFill'),
  frictionHoldLabel: document.getElementById('frictionHoldLabel'),
  frictionCancelBtn: document.getElementById('frictionCancelBtn'),
  lockConfirmOverlay: document.getElementById('lockConfirmOverlay'),
  lockConfirmDesc: document.getElementById('lockConfirmDesc'),
  lockConfirmStartBtn: document.getElementById('lockConfirmStartBtn'),
  lockConfirmCancelBtn: document.getElementById('lockConfirmCancelBtn'),
  toast: document.getElementById('toast')
};

function applyTheme(theme) {
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2400);
}

function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

async function sendMsg(payload) {
  return chrome.runtime.sendMessage(payload);
}

async function loadState() {
  const res = await sendMsg({ type: 'GET_STATE' });
  if (!res?.ok) return;
  state = res;
  if (!initializedLockPref) {
    initializedLockPref = true;
    lockNextSession = state.config.blocking.strictness === 'locked';
  }
  render();
}

function renderLiveStatus() {
  if (!state) return;
  const { config, modes } = state;
  const now = Date.now();

  const snoozeLeft = config.snoozeUntil ? config.snoozeUntil - now : 0;
  const sessionLeft = config.session.active && config.session.endsAt ? config.session.endsAt - now : 0;

  if (modes.snoozed && snoozeLeft > 0) {
    els.statusText.textContent = 'Snoozed';
    els.snoozeText.textContent = `Snoozed, ${formatCountdown(snoozeLeft)} left`;
  } else if (modes.activeSession && sessionLeft > 0) {
    els.statusText.textContent = modes.sessionLocked ? 'Locked timer running' : 'Timer running';
    els.sessionTimerLabel.textContent = formatCountdown(sessionLeft);
  } else if (modes.blockingActive || modes.pauseActive || modes.pauseAllActive) {
    els.statusText.textContent = 'On';
  } else {
    els.statusText.textContent = 'Off';
  }
}

function render() {
  if (!state) return;
  const { config, modes, todayStats, siteState } = state;
  applyTheme(config.theme);
  renderLiveStatus();

  // Snooze Banner
  els.snoozeBanner.classList.toggle('hidden', !modes.snoozed);

  // Current Site Quick Control
  const siteButtons = els.siteControl.querySelectorAll('button');
  if (!siteState?.supported) {
    els.siteDomain.textContent = 'Browser page';
    els.siteDomain.title = '';
    els.siteHint.textContent = "Still doesn't work on this page";
    for (const b of siteButtons) {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
      b.disabled = true;
    }
  } else {
    const displayHost = siteState.domainKey || siteState.domain;
    els.siteDomain.textContent = displayHost;
    els.siteDomain.title = siteState.domain || displayHost;
    els.siteHint.textContent = siteState.label || 'Current tab';
    for (const b of siteButtons) {
      const active = b.dataset.action === siteState.state;
      b.disabled = Boolean(modes.sessionLocked && siteState.state === 'block' && b.dataset.action !== 'block');
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    }
  }

  // Blocking (reflects effective state including schedules!)
  const blockingEffectiveOn = Boolean(modes.blockingActive || (config.blocking.enabled && !modes.snoozed));
  els.blockingToggle.checked = blockingEffectiveOn;
  els.blockingToggle.disabled = Boolean(modes.sessionLocked);

  const activeCategoryCount = Object.values(config.categories).filter(
    (c) => c.enabled && c.action === 'block'
  ).length;
  if (modes.sessionLocked) {
    const endClock = new Date(config.session.endsAt).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit'
    });
    els.blockSubtitle.textContent = `Locked until ${endClock}`;
  } else if (modes.scheduleBlockActive && !config.blocking.enabled) {
    els.blockSubtitle.textContent = `On by schedule: ${modes.activeScheduleNames.join(', ')}`;
  } else if (activeCategoryCount > 0) {
    els.blockSubtitle.textContent = `${activeCategoryCount} categor${activeCategoryCount === 1 ? 'y' : 'ies'} and your own sites`;
  } else {
    els.blockSubtitle.textContent = 'Your own sites and short video feeds';
  }

  // Session Row
  if (modes.activeSession) {
    els.sessionIdleRow.classList.add('hidden');
    els.sessionActiveRow.classList.remove('hidden');
    els.sessionTimerLabel.textContent = formatCountdown(config.session.endsAt - Date.now());
    els.sessionModeHint.textContent = modes.sessionLocked ? 'left (locked)' : 'left';
    els.endSessionBtn.disabled = Boolean(modes.sessionLocked);
  } else {
    els.sessionIdleRow.classList.remove('hidden');
    els.sessionActiveRow.classList.add('hidden');
    els.lockSessionCheckbox.checked = lockNextSession;
  }

  // Pause (reflects schedule pause-all too)
  const pauseEffectiveOn = Boolean(config.pause.enabled || modes.schedulePauseAllActive);
  els.pauseToggle.checked = pauseEffectiveOn;

  els.pauseSubtitle.textContent =
    modes.schedulePauseAllActive && !config.pause.enabled
      ? `On by schedule: ${modes.activeScheduleNames.join(', ')}`
      : `${config.pause.durationSec} second wait`;

  const scopeBtns = els.pauseScopeControl.querySelectorAll('button');
  const effectivePauseAll = Boolean(config.pause.pauseAllWebsites || modes.schedulePauseAllActive);
  for (const b of scopeBtns) {
    const isAll = b.dataset.scope === 'all';
    const isActive = isAll === effectivePauseAll;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-pressed', String(isActive));
    b.disabled = !pauseEffectiveOn;
  }

  // Footer stats + snooze button
  const totalResisted = (todayStats.resisted || 0) + (todayStats.blocked || 0);
  const focusedMins = todayStats.focusedMinutes || 0;
  els.todayStats.textContent =
    `${totalResisted} stopped today` + (focusedMins > 0 ? `, ${focusedMins} min focused` : '');

  els.snoozeBtn.classList.toggle('hidden', Boolean(modes.snoozed));
  els.snoozeBtn.disabled = Boolean(modes.sessionLocked);
}

/**
 * Shared accessible modal trap helper (focus in, Tab trap, Escape dismiss, restore focus).
 */
function setupModalTrap(overlayEl, onCancel, initialFocusEl) {
  const prevFocus = document.activeElement;
  overlayEl.classList.remove('hidden');

  const getFocusables = () => [
    ...overlayEl.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')
  ];

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key === 'Tab') {
      const list = getFocusables();
      if (list.length === 0) {
        e.preventDefault();
        return;
      }
      const idx = list.indexOf(document.activeElement);
      if (e.shiftKey) {
        if (idx <= 0) {
          e.preventDefault();
          list[list.length - 1].focus();
        }
      } else if (idx === -1 || idx === list.length - 1) {
        e.preventDefault();
        list[0].focus();
      }
    }
  };

  window.addEventListener('keydown', onKeyDown, true);
  requestAnimationFrame(() => (initialFocusEl || getFocusables()[0])?.focus());

  return () => {
    window.removeEventListener('keydown', onKeyDown, true);
    overlayEl.classList.add('hidden');
    if (prevFocus && typeof prevFocus.focus === 'function') {
      prevFocus.focus();
    }
  };
}

/**
 * In 'friction' strictness mode, requires a 5-second press-and-hold
 * (supports mouse primary button, touch, AND keyboard Space/Enter!).
 */
function confirmWithFriction(descriptionText) {
  const strictness = state?.config?.blocking?.strictness || 'gentle';
  if (strictness !== 'friction') {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    els.frictionDesc.textContent = descriptionText;
    els.frictionHoldFill.style.width = '0%';
    els.frictionHoldLabel.textContent = 'Hold for 5 seconds';

    let holding = false;
    let rafId = null;
    let startTs = 0;
    let activePointerId = null;
    const HOLD_MS = 5000;

    const releaseTrap = setupModalTrap(els.frictionOverlay, () => finish(false), els.frictionHoldBtn);

    function resetHold() {
      holding = false;
      activePointerId = null;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      els.frictionHoldFill.style.width = '0%';
      els.frictionHoldLabel.textContent = 'Hold for 5 seconds';
    }

    function finish(approved) {
      resetHold();
      els.frictionHoldBtn.removeEventListener('pointerdown', onPointerDown);
      els.frictionHoldBtn.removeEventListener('pointerup', onPointerEnd);
      els.frictionHoldBtn.removeEventListener('pointercancel', onPointerEnd);
      els.frictionHoldBtn.removeEventListener('contextmenu', onContextMenu);
      els.frictionHoldBtn.removeEventListener('keydown', onHoldKeyDown);
      els.frictionHoldBtn.removeEventListener('keyup', onHoldKeyUp);
      window.removeEventListener('blur', resetHold);
      els.frictionCancelBtn.removeEventListener('click', onCancel);
      releaseTrap();
      resolve(approved);
    }

    function step() {
      if (!holding) return;
      const elapsed = Date.now() - startTs;
      const pct = Math.min(100, (elapsed / HOLD_MS) * 100);
      const secLeft = Math.max(0, Math.ceil((HOLD_MS - elapsed) / 1000));
      els.frictionHoldFill.style.width = `${pct}%`;
      els.frictionHoldLabel.textContent = secLeft > 0 ? `Keep holding, ${secLeft}s` : 'Confirmed';
      if (elapsed >= HOLD_MS) {
        finish(true);
        return;
      }
      rafId = requestAnimationFrame(step);
    }

    function startHold() {
      if (holding) return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      holding = true;
      startTs = Date.now();
      rafId = requestAnimationFrame(step);
    }

    function onPointerDown(e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (activePointerId !== null) return;
      activePointerId = e.pointerId;
      try {
        els.frictionHoldBtn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      startHold();
    }

    function onPointerEnd(e) {
      if (activePointerId !== null && e.pointerId !== activePointerId) return;
      resetHold();
    }

    function onContextMenu(e) {
      e.preventDefault();
      resetHold();
    }

    function onHoldKeyDown(e) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      if (e.repeat) return;
      startHold();
    }

    function onHoldKeyUp(e) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      resetHold();
    }

    function onCancel() {
      finish(false);
    }

    els.frictionHoldBtn.addEventListener('pointerdown', onPointerDown);
    els.frictionHoldBtn.addEventListener('pointerup', onPointerEnd);
    els.frictionHoldBtn.addEventListener('pointercancel', onPointerEnd);
    els.frictionHoldBtn.addEventListener('contextmenu', onContextMenu);
    els.frictionHoldBtn.addEventListener('keydown', onHoldKeyDown);
    els.frictionHoldBtn.addEventListener('keyup', onHoldKeyUp);
    window.addEventListener('blur', resetHold);
    els.frictionCancelBtn.addEventListener('click', onCancel);
  });
}

function confirmLockedSession(minutes) {
  if (!lockNextSession) return Promise.resolve(true);

  return new Promise((resolve) => {
    els.lockConfirmDesc.textContent = `Blocked sites will stay blocked for ${minutes} minute${
      minutes === 1 ? '' : 's'
    }. You won't be able to stop or snooze the timer.`;

    const releaseTrap = setupModalTrap(
      els.lockConfirmOverlay,
      () => finish(false),
      els.lockConfirmStartBtn
    );

    function finish(approved) {
      els.lockConfirmStartBtn.removeEventListener('click', onConfirm);
      els.lockConfirmCancelBtn.removeEventListener('click', onCancel);
      releaseTrap();
      resolve(approved);
    }

    function onConfirm() {
      finish(true);
    }

    function onCancel() {
      finish(false);
    }

    els.lockConfirmStartBtn.addEventListener('click', onConfirm);
    els.lockConfirmCancelBtn.addEventListener('click', onCancel);
  });
}

async function startFocusSessionWithMinutes(minutes) {
  const safeMinutes = Math.max(1, Math.min(480, Math.round(Number(minutes) || 25)));
  const approved = await confirmLockedSession(safeMinutes);
  if (!approved) return;

  const res = await sendMsg({
    type: 'START_SESSION',
    durationMinutes: safeMinutes,
    locked: lockNextSession
  });
  if (res?.ok) {
    els.customTimerRow.classList.add('hidden');
    els.customTimerChip.setAttribute('aria-expanded', 'false');
    await loadState();
    showToast(
      `${safeMinutes} minute timer started`
    );
  } else {
    showToast(res?.error || 'Could not start the timer');
  }
}

// Event Listeners
els.openOptionsBtn.addEventListener('click', async () => {
  await sendMsg({ type: 'OPEN_OPTIONS' });
  window.close();
});

els.resumeSnoozeBtn.addEventListener('click', async () => {
  await sendMsg({ type: 'CANCEL_SNOOZE' });
  await loadState();
  showToast('Resumed');
});

els.siteControl.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn || btn.disabled || !state?.siteState?.supported) return;

  const action = btn.dataset.action;
  const domainKey = state.siteState.domainKey;

  if (state.siteState.state === 'block' && action !== 'block') {
    const ok = await confirmWithFriction(`Hold the button to stop blocking ${domainKey}.`);
    if (!ok) return;
  }

  // If clicking Allow on an already-default site (not paused by Pause-All, not in a category), avoid adding redundant Allow rule
  const alreadyNaturallyAllowed =
    action === 'allow' &&
    state.siteState.state === 'allow' &&
    !state.siteState.isExplicit &&
    !state.modes.pauseAllActive;
  if (alreadyNaturallyAllowed) {
    showToast(`${domainKey} is already allowed`);
    return;
  }

  const res = await sendMsg({ type: 'SET_SITE_RULE', pattern: domainKey, action });
  if (!res?.ok) {
    showToast(res?.error || 'Could not update site');
    return;
  }
  await loadState();

  if (action === 'block' && !state.modes.blockingActive) {
    showToast(`${domainKey} will be blocked once blocking is on`);
  } else if (action === 'pause' && !state.modes.pauseActive) {
    showToast(`${domainKey} will be paused once pause is on`);
  } else {
    const labels = { allow: 'allowed', pause: 'paused', block: 'blocked' };
    showToast(`${domainKey} is now ${labels[action]}`);
  }
});

els.blockingToggle.addEventListener('change', async () => {
  if (!state) return;
  const turningOn = els.blockingToggle.checked;

  if (!turningOn) {
    if (state.modes.scheduleBlockActive && !state.config.blocking.enabled && !state.modes.activeSession) {
      els.blockingToggle.checked = true;
      showToast('A schedule turned this on. Snooze it or edit the schedule in Settings.');
      return;
    }

    const ok = await confirmWithFriction('Hold the button to turn off blocking.');
    if (!ok) {
      els.blockingToggle.checked = true;
      return;
    }

    if (state.modes.activeSession && !state.modes.sessionLocked) {
      await sendMsg({ type: 'END_SESSION' });
    }
  }

  const nextConfig = structuredClone(state.config);
  nextConfig.blocking.enabled = turningOn;
  if (turningOn) {
    nextConfig.blocking.mode = 'always';
    nextConfig.snoozeUntil = null;
  }

  const res = await sendMsg({ type: 'UPDATE_CONFIG', config: nextConfig });
  if (!res?.ok) {
    showToast(res?.error || 'Could not update setting');
  } else if (!turningOn && state.modes.scheduleBlockActive) {
    showToast('A schedule is still keeping blocking on');
  }
  await loadState();
});

els.lockSessionCheckbox.addEventListener('change', () => {
  lockNextSession = els.lockSessionCheckbox.checked;
});

els.customTimerChip.addEventListener('click', () => {
  const willShow = els.customTimerRow.classList.contains('hidden');
  els.customTimerRow.classList.toggle('hidden', !willShow);
  els.customTimerChip.setAttribute('aria-expanded', String(willShow));
  if (willShow) {
    els.customMinutesInput.focus();
    els.customMinutesInput.select();
  }
});

els.cancelCustomBtn.addEventListener('click', () => {
  els.customTimerRow.classList.add('hidden');
  els.customTimerChip.setAttribute('aria-expanded', 'false');
});

els.customTimerRow.addEventListener('submit', async (e) => {
  e.preventDefault();
  await startFocusSessionWithMinutes(els.customMinutesInput.value);
});

els.sessionIdleRow.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-session-min]');
  if (!btn) return;
  await startFocusSessionWithMinutes(Number(btn.dataset.sessionMin));
});

els.endSessionBtn.addEventListener('click', async () => {
  if (els.endSessionBtn.disabled) return;
  const ok = await confirmWithFriction('Hold the button to end the timer early.');
  if (!ok) return;
  const res = await sendMsg({ type: 'END_SESSION' });
  if (!res?.ok) {
    showToast(res?.error || 'The timer is locked');
    return;
  }
  await loadState();
  showToast('Timer ended');
});

els.pauseToggle.addEventListener('change', async () => {
  if (!state) return;
  const turningOn = els.pauseToggle.checked;

  if (!turningOn && state.modes.schedulePauseAllActive && !state.config.pause.enabled) {
    els.pauseToggle.checked = true;
    showToast('A schedule turned this on. Snooze it or edit the schedule in Settings.');
    return;
  }

  const nextConfig = structuredClone(state.config);
  nextConfig.pause.enabled = turningOn;
  if (turningOn) {
    nextConfig.snoozeUntil = null;
  }
  await sendMsg({ type: 'UPDATE_CONFIG', config: nextConfig });
  await loadState();
});

els.pauseScopeControl.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-scope]');
  if (!btn || btn.disabled || !state) return;
  const pauseAll = btn.dataset.scope === 'all';
  const nextConfig = structuredClone(state.config);
  nextConfig.pause.enabled = true;
  nextConfig.pause.pauseAllWebsites = pauseAll;
  await sendMsg({ type: 'UPDATE_CONFIG', config: nextConfig });
  await loadState();
  showToast(pauseAll ? 'Pausing every site' : 'Pausing selected sites only');
});

els.snoozeBtn.addEventListener('click', async () => {
  if (els.snoozeBtn.disabled) return;
  const ok = await confirmWithFriction('Hold the button to snooze for 5 minutes.');
  if (!ok) return;
  const res = await sendMsg({ type: 'SNOOZE', minutes: 5 });
  if (!res?.ok) {
    showToast(res?.error || 'Cannot snooze right now');
    return;
  }
  await loadState();
  showToast('Snoozed for 5 minutes');
});

// Live countdown ticker for both Focus Sessions and Snooze
timerInterval = setInterval(() => {
  if (!state) return;
  const now = Date.now();
  if (state.modes.snoozed && state.config.snoozeUntil && now >= state.config.snoozeUntil) {
    loadState();
    return;
  }
  if (state.modes.activeSession && state.config.session.endsAt && now >= state.config.session.endsAt) {
    loadState();
    return;
  }
  if (state.modes.snoozed || state.modes.activeSession) {
    renderLiveStatus();
  }
}, 1000);

window.addEventListener('unload', () => clearInterval(timerInterval));

document.addEventListener('DOMContentLoaded', loadState);
