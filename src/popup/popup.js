/**
 * Still — Toolbar Popup Controller
 */

import { MAX_SESSION_MINUTES, sanitizeStudyPlan } from '../shared/defaults.js';
import { drawDial, drawSessionDial } from '../shared/dial.js';
import { computeSessionEnd, getDayKey } from '../shared/schedule.js';
import {
  clearResultDraft,
  clearStudyDraft,
  getDrafts,
  getWorkLog,
  saveResultDraft,
  saveStudyDraft
} from '../shared/storage.js';
import { applyTheme, formatClock, formatCountdown, formatLength, getPhaseName } from '../shared/ui.js';
import { getEntryToAskAbout, getMinutesByDay, getStreak } from '../shared/worklog.js';

const PRESET_MINUTES = [30, 60, 120];
const BREAK_MINUTES = [5, 10, 15, 20, 30];
const MIN_OFFERED_PART = 10;
const EDIT_TYPES = ' edit'; // Starts with a space, so it can't be a real type

/** What the chosen mode means for this plan. */
function describeMode({ mode, parts }) {
  const ending = mode === 'normal' ? 'You can stop any time.' : "You can't stop early.";
  if (mode === 'strict') {
    return `Blocked and paused sites won't open at all${parts > 1 ? ', not even on breaks' : ''}. ${ending}`;
  }
  if (state.modes.neverOpen) return `Blocked sites never open, as chosen in Settings. ${ending}`;
  return `${parts > 1 ? 'Blocked sites open on breaks.' : 'Blocked sites stay blocked.'} ${ending}`;
}

let state = null;
let plan = null; // The study session being set up
let chosenMode = 'normal'; // Before the setting made it stricter
let workLog = [];
let askAbout = null; // The finished session to add a result to
let customLength = false;
let timerInterval = null;
let toastTimer = null;

const els = {
  openOptionsBtn: document.getElementById('openOptionsBtn'),
  resumeSnoozeBtn: document.getElementById('resumeSnoozeBtn'),
  siteDomain: document.getElementById('siteDomain'),
  siteHint: document.getElementById('siteHint'),
  siteControl: document.getElementById('siteControl'),
  blockingToggle: document.getElementById('blockingToggle'),
  blockSubtitle: document.getElementById('blockSubtitle'),
  studyForm: document.getElementById('studyForm'),
  lengthControl: document.getElementById('lengthControl'),
  customMinutesField: document.getElementById('customMinutesField'),
  customMinutesInput: document.getElementById('customMinutesInput'),
  splitField: document.getElementById('splitField'),
  partsSelect: document.getElementById('partsSelect'),
  breakField: document.getElementById('breakField'),
  splitWord: document.getElementById('splitWord'),
  breakSelect: document.getElementById('breakSelect'),
  typeSelect: document.getElementById('typeSelect'),
  noteInput: document.getElementById('noteInput'),
  startSessionBtn: document.getElementById('startSessionBtn'),
  finishForm: document.getElementById('finishForm'),
  finishStatus: document.getElementById('finishStatus'),
  finishTitle: document.getElementById('finishTitle'),
  resultInput: document.getElementById('resultInput'),
  skipResultBtn: document.getElementById('skipResultBtn'),
  modeControl: document.getElementById('modeControl'),
  modeHint: document.getElementById('modeHint'),
  dial: document.getElementById('dial'),
  dialSvg: document.getElementById('dialSvg'),
  dialNote: document.getElementById('dialNote'),
  sessionCard: document.getElementById('sessionCard'),
  sessionPhase: document.getElementById('sessionPhase'),
  sessionTimer: document.getElementById('sessionTimer'),
  sessionWork: document.getElementById('sessionWork'),
  sessionNext: document.getElementById('sessionNext'),
  endSessionBtn: document.getElementById('endSessionBtn'),
  pauseToggle: document.getElementById('pauseToggle'),
  pauseSubtitle: document.getElementById('pauseSubtitle'),
  pauseScopeSelect: document.getElementById('pauseScopeSelect'),
  todayStats: document.getElementById('todayStats'),
  snoozeBtn: document.getElementById('snoozeBtn'),
  frictionOverlay: document.getElementById('frictionOverlay'),
  frictionDesc: document.getElementById('frictionDesc'),
  frictionHoldBtn: document.getElementById('frictionHoldBtn'),
  frictionHoldFill: document.getElementById('frictionHoldFill'),
  frictionHoldLabel: document.getElementById('frictionHoldLabel'),
  frictionCancelBtn: document.getElementById('frictionCancelBtn'),
  lockConfirmOverlay: document.getElementById('lockConfirmOverlay'),
  lockConfirmTitle: document.getElementById('lockConfirmTitle'),
  lockConfirmDesc: document.getElementById('lockConfirmDesc'),
  lockConfirmStartBtn: document.getElementById('lockConfirmStartBtn'),
  lockConfirmCancelBtn: document.getElementById('lockConfirmCancelBtn'),
  toast: document.getElementById('toast')
};

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2400);
}

/** Starts from what was chosen last, made at least as strict as the setting asks for. */
function createPlan(config, draft) {
  const next = sanitizeStudyPlan(draft || config.study);
  chosenMode = next.mode;
  const { strictness } = config.blocking;
  if (strictness === 'strict') next.mode = 'strict';
  else if (strictness === 'locked' && next.mode === 'normal') next.mode = 'locked';
  return next;
}

/** Kept on every change, so closing the popup doesn't lose it. */
function saveDraft() {
  saveStudyDraft({ ...plan, mode: chosenMode });
}

function setPressed(button, pressed) {
  button.classList.toggle('active', pressed);
  button.setAttribute('aria-pressed', String(pressed));
}

function fillSelect(select, options, value) {
  // Rebuilding a list closes it, so leave it alone if nothing changed
  const key = JSON.stringify(options);
  if (select.dataset.options === key) {
    select.value = String(value);
    return;
  }
  select.dataset.options = key;
  select.replaceChildren(...options.map((o) => new Option(o.label, String(o.value), false, o.value === value)));
}

function renderStudyForm() {
  for (const btn of els.lengthControl.querySelectorAll('button')) {
    const isOther = btn.dataset.minutes === 'other';
    setPressed(btn, isOther ? customLength : !customLength && Number(btn.dataset.minutes) === plan.minutes);
  }
  els.customMinutesField.classList.toggle('hidden', !customLength);
  // A hidden box with a bad value would silently stop the form from submitting
  els.customMinutesInput.disabled = !customLength;

  const maxParts = Math.max(1, Math.min(12, Math.floor(plan.minutes / MIN_OFFERED_PART)));
  plan.parts = Math.min(plan.parts, maxParts);
  const partOptions = [{ value: 1, label: 'No breaks' }];
  for (let n = 2; n <= maxParts; n++) {
    const each = plan.minutes / n;
    partOptions.push({
      value: n,
      // The box for other lengths takes up the room for "min", and says it already
      label: `${n} × ${Number.isInteger(each) ? '' : '~'}${Math.round(each)}${customLength ? '' : ' min'}`
    });
  }
  fillSelect(els.partsSelect, partOptions, plan.parts);
  els.splitField.classList.toggle('hidden', maxParts === 1);

  const breaks = [...new Set([...BREAK_MINUTES, plan.breakMinutes])].sort((a, b) => a - b);
  fillSelect(els.breakSelect, breaks.map((min) => ({ value: min, label: `${min} min breaks` })), plan.breakMinutes);
  els.breakField.classList.toggle('hidden', plan.parts === 1);
  els.splitWord.classList.toggle('hidden', customLength);

  const { types } = state.config.work;
  if (!types.includes(plan.type)) [plan.type] = types;
  fillSelect(
    els.typeSelect,
    [...types.map((type) => ({ value: type, label: type })), { value: EDIT_TYPES, label: 'Edit types…' }],
    plan.type
  );
  els.typeSelect.title = plan.type;
  if (document.activeElement !== els.noteInput) els.noteInput.value = plan.note;

  for (const btn of els.modeControl.querySelectorAll('button')) {
    setPressed(btn, btn.dataset.mode === plan.mode);
  }
  els.modeHint.textContent = describeMode(plan);
  renderPlanDial();
}

/** Before a session: the plan to scale, and when it would end. */
function renderPlanDial() {
  if (!plan) return;
  const end = computeSessionEnd(Date.now(), plan.minutes, plan.parts, plan.breakMinutes);
  els.dial.classList.remove('running');
  els.sessionPhase.textContent = ''; // The small dial only has room for two lines
  els.sessionTimer.textContent = formatLength(plan.minutes);
  els.dialNote.textContent = `to ${formatClock(end)}`;
  drawDial(els.dialSvg, plan);
}

function renderSession() {
  const { config, modes } = state;
  const { session } = config;
  const { onBreak, part, parts, phaseEndsAt } = modes.phase;

  els.dial.classList.add('running');
  els.sessionPhase.textContent = getPhaseName(modes.phase);
  els.sessionTimer.textContent = formatCountdown(phaseEndsAt - Date.now());
  els.dialNote.textContent = modes.sessionStrict ? 'Strict' : modes.sessionLocked ? 'Locked' : '';
  drawSessionDial(els.dialSvg, session);

  els.sessionWork.textContent = [session.type, session.note].filter(Boolean).join(': ');

  let next = '';
  if (onBreak) next = modes.breakOpensSites ? 'Blocked sites are open. ' : 'Blocked sites stay blocked. ';
  else if (part < parts) next = `Then a ${session.breakMinutes} min break. `;
  els.sessionNext.textContent = `${next}Ends at ${formatClock(session.endsAt)}.`;
  els.endSessionBtn.classList.toggle('hidden', modes.sessionLocked);
}

/** Resolves to the reply, or to null if there was none. Check `ok` before saying it worked. */
async function sendMsg(payload) {
  try {
    return await chrome.runtime.sendMessage(payload);
  } catch {
    return null;
  }
}

async function openSettings(hash) {
  await sendMsg({ type: 'OPEN_OPTIONS', hash });
  window.close();
}

/** Moves the keyboard to what took the place of a button that is now hidden. */
function focusFirst(...candidates) {
  candidates.find((node) => node.offsetParent !== null)?.focus();
}

async function loadState() {
  const [res, log, drafts] = await Promise.all([sendMsg({ type: 'GET_STATE' }), getWorkLog(), getDrafts()]);
  if (!res?.ok) return;
  state = res;
  workLog = log;
  if (!plan) {
    plan = createPlan(state.config, drafts.study);
    customLength = !PRESET_MINUTES.includes(plan.minutes);
    els.customMinutesInput.value = plan.minutes;
  } else if (!state.config.work.types.includes(plan.type)) {
    plan.type = drafts.study?.type || state.config.study.type; // It was renamed in Settings
  }
  render(drafts.result);
  document.body.classList.remove('loading');
}

function renderLiveStatus() {
  if (!state) return;
  const { config, modes } = state;
  const now = Date.now();

  const snoozeLeft = config.snoozeUntil ? config.snoozeUntil - now : 0;

  if (modes.snoozed && snoozeLeft > 0) {
    els.blockSubtitle.textContent = `Snoozed, ${formatCountdown(snoozeLeft)} left`;
  }
  renderToday();
  if (modes.activeSession) renderSession();
  else renderPlanDial();
}

/** Time focused today, against the goal if there is one. */
function renderToday() {
  const { config, todayStats } = state;
  const { goalMinutes } = config.work;
  const byDay = getMinutesByDay(workLog);
  const minutes = byDay[getDayKey()] || 0;
  const streak = getStreak(byDay, goalMinutes);

  let text;
  if (goalMinutes > 0 && minutes >= goalMinutes) {
    text = streak > 1 ? `Goal met, ${streak} days in a row` : `Goal met, ${formatLength(minutes)} today`;
  } else if (goalMinutes > 0) {
    text = `${formatLength(minutes)} of ${formatLength(goalMinutes)} today`;
  } else if (minutes > 0) {
    text = `${formatLength(minutes)} today`;
  } else {
    const stopped = todayStats.resisted + todayStats.blocked;
    text = `${stopped} visit${stopped === 1 ? '' : 's'} stopped today`;
  }
  const showsVisits = goalMinutes === 0 && minutes === 0;
  els.todayStats.dataset.opens = showsVisits ? 'insights' : 'log';
  els.todayStats.title = showsVisits ? 'Open stats' : 'Open work log';
  els.todayStats.textContent = text;
}

/** After a session, the dial gives way to its result. The form below works as always. */
function renderFinished(resultDraft) {
  const askedBefore = askAbout?.id;
  askAbout = state.modes.activeSession ? null : getEntryToAskAbout(workLog);
  els.finishForm.classList.toggle('hidden', !askAbout);
  els.dial.classList.toggle('hidden', Boolean(askAbout));
  els.startSessionBtn.textContent = askAbout ? 'Start again' : 'Start';
  if (!askAbout) return;
  els.finishStatus.textContent = askAbout.status === 'done' ? 'Finished' : 'Stopped early';
  els.finishTitle.textContent = `${formatLength(askAbout.minutes)} of ${askAbout.type}`;
  els.finishTitle.title = els.finishTitle.textContent;
  if (askAbout.id !== askedBefore) {
    els.resultInput.value = resultDraft?.id === askAbout.id ? resultDraft.text : '';
  }
}

/** Saves the result, if one was written, and stops asking. Keeps the text if that fails. */
async function saveResult(entry, result) {
  const res = await sendMsg({ type: 'SET_WORK_RESULT', id: entry.id, result });
  if (!res?.ok) {
    showToast(res?.error || "Couldn't save that. Please try again.");
    return false;
  }
  els.resultInput.value = '';
  await clearResultDraft();
  return true;
}

function render(resultDraft) {
  if (!state) return;
  const { config, modes, siteState } = state;
  applyTheme(config.theme);

  // Current Site Quick Control
  const siteButtons = els.siteControl.querySelectorAll('button');
  els.siteControl.classList.toggle('hidden', !siteState?.supported);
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
      b.disabled = Boolean(
        (modes.sessionLocked || modes.neverOpen) && siteState.state === 'block' && b.dataset.action !== 'block'
      );
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    }
  }

  // Blocking (reflects effective state including schedules!)
  els.blockingToggle.checked = Boolean(config.blocking.enabled || modes.scheduleBlockActive);
  els.blockingToggle.disabled = Boolean(modes.sessionLocked || (modes.neverOpen && els.blockingToggle.checked));

  const activeCategoryCount = Object.values(config.categories).filter(
    (c) => c.enabled && c.action === 'block'
  ).length;
  if (modes.sessionLocked) {
    els.blockSubtitle.textContent = `Locked until ${formatClock(config.session.endsAt)}`;
  } else if (!els.blockingToggle.checked) {
    els.blockSubtitle.textContent = 'Off';
  } else if (modes.neverOpen) {
    els.blockSubtitle.textContent = 'Never open, set in Settings';
  } else if (modes.scheduleBlockActive && !config.blocking.enabled) {
    els.blockSubtitle.textContent = `On by schedule: ${modes.activeScheduleNames.join(', ')}`;
  } else if (activeCategoryCount > 0) {
    els.blockSubtitle.textContent = `${activeCategoryCount} categor${activeCategoryCount === 1 ? 'y' : 'ies'}, your sites`;
  } else {
    els.blockSubtitle.textContent = 'Your sites, short videos';
  }
  els.blockSubtitle.title = els.blockSubtitle.textContent;

  // Study session
  els.studyForm.classList.toggle('hidden', modes.activeSession);
  els.sessionCard.classList.toggle('hidden', !modes.activeSession);
  if (!modes.activeSession) renderStudyForm();

  // Pause (reflects schedule pause-all too)
  const pauseEffectiveOn = Boolean(config.pause.enabled || modes.schedulePauseAllActive);
  els.pauseToggle.checked = pauseEffectiveOn;

  els.pauseSubtitle.textContent =
    modes.schedulePauseAllActive && !config.pause.enabled
      ? `On by schedule: ${modes.activeScheduleNames.join(', ')}`
      : pauseEffectiveOn
        ? `${config.pause.durationSec} seconds on`
        : 'Off';

  const effectivePauseAll = Boolean(config.pause.pauseAllWebsites || modes.schedulePauseAllActive);
  els.pauseScopeSelect.value = effectivePauseAll ? 'all' : 'selected';
  els.pauseScopeSelect.classList.toggle('hidden', !config.pause.enabled);

  renderFinished(resultDraft);

  els.snoozeBtn.classList.toggle('hidden', Boolean(modes.snoozed || modes.passesDisabled || !modes.blockingActive));
  els.resumeSnoozeBtn.classList.toggle('hidden', !modes.snoozed);
  renderLiveStatus();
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

function confirmLockedSession() {
  if (plan.mode === 'normal') return Promise.resolve(true);

  return new Promise((resolve) => {
    const endClock = formatClock(computeSessionEnd(Date.now(), plan.minutes, plan.parts, plan.breakMinutes));
    els.lockConfirmTitle.textContent = `Start a ${plan.mode} session?`;
    els.lockConfirmDesc.textContent =
      plan.mode === 'strict'
        ? `Until ${endClock}, blocked and paused sites won't open at all. You can't stop or snooze this.`
        : `The session runs until ${endClock}. You can't stop or snooze it.`;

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

async function startSession() {
  plan = sanitizeStudyPlan(plan);
  saveDraft();
  els.customMinutesInput.value = plan.minutes;
  renderStudyForm();

  const approved = await confirmLockedSession();
  if (!approved) return;

  const finished = askAbout; // Cleared as soon as the new session shows
  const result = finished ? els.resultInput.value.trim() : '';
  const starting = sendMsg({ ...plan, type: 'START_SESSION', workType: plan.type });
  // Sent without waiting, so closing the popup now can't lose it
  if (result) await saveResult(finished, result);
  const res = await starting;
  if (!res?.ok) {
    showToast(res?.error || 'Could not start the session');
  } else {
    await clearStudyDraft(); // The plan is saved as the last one used
    if (finished && !result) await saveResult(finished, '');
  }
  await loadState();
  if (res?.ok) focusFirst(els.endSessionBtn, els.dial);
}

// Event Listeners
els.openOptionsBtn.addEventListener('click', () => openSettings(''));

els.resumeSnoozeBtn.addEventListener('click', async () => {
  const res = await sendMsg({ type: 'CANCEL_SNOOZE' });
  await loadState();
  showToast(res?.ok ? 'Resumed' : res?.error || 'Could not resume');
  focusFirst(els.snoozeBtn, els.blockingToggle);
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
      showToast('A schedule turned this on. Change it in Settings.');
      return;
    }

    const ok = await confirmWithFriction('Hold the button to turn off blocking.');
    if (!ok) {
      els.blockingToggle.checked = true;
      return;
    }
  }

  const res = await sendMsg({ type: 'SET_SWITCHES', blocking: turningOn });
  if (!res?.ok) {
    showToast(res?.error || 'Could not update setting');
  } else if (!turningOn && state.modes.activeSession) {
    showToast('Sites stay blocked until the session ends');
  } else if (!turningOn && state.modes.scheduleBlockActive) {
    showToast('A schedule is still keeping blocking on');
  }
  await loadState();
});

els.lengthControl.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-minutes]');
  if (!btn || !plan) return;
  customLength = btn.dataset.minutes === 'other';
  if (customLength) {
    els.customMinutesInput.value = plan.minutes;
  } else {
    plan.minutes = Number(btn.dataset.minutes);
    plan.parts = Math.max(1, Math.round(plan.minutes / 30));
    els.customMinutesInput.value = plan.minutes;
  }
  renderStudyForm();
  saveDraft();
  if (customLength) els.customMinutesInput.select();
});

els.customMinutesInput.addEventListener('input', () => {
  const minutes = Number(els.customMinutesInput.value);
  if (!plan || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_SESSION_MINUTES) return;
  plan.minutes = minutes;
  plan.parts = Math.max(1, Math.round(minutes / 30));
  renderStudyForm();
  saveDraft();
});

els.partsSelect.addEventListener('change', () => {
  plan.parts = Number(els.partsSelect.value);
  renderStudyForm();
  saveDraft();
});

els.breakSelect.addEventListener('change', () => {
  plan.breakMinutes = Number(els.breakSelect.value);
  renderStudyForm();
  saveDraft();
});

els.typeSelect.addEventListener('change', () => {
  if (els.typeSelect.value === EDIT_TYPES) {
    openSettings('log');
    return;
  }
  plan.type = els.typeSelect.value;
  els.typeSelect.title = plan.type;
  saveDraft();
});

els.noteInput.addEventListener('input', () => {
  plan.note = els.noteInput.value;
  saveDraft();
});

els.resultInput.addEventListener('input', () => {
  if (askAbout) saveResultDraft(askAbout.id, els.resultInput.value);
});

els.finishForm.addEventListener('submit', (e) => {
  e.preventDefault();
  finishAsking(els.resultInput.value.trim());
});

els.skipResultBtn.addEventListener('click', () => finishAsking(''));

async function finishAsking(result) {
  const finished = askAbout;
  if (!finished || !(await saveResult(finished, result))) return;
  // Done with that piece of work, so its note doesn't carry over. One typed since then stays.
  if (plan.note.trim() === finished.note) {
    plan.note = '';
    saveDraft();
  }
  await loadState();
  focusFirst(els.startSessionBtn);
  if (result) showToast('Added to your work log');
}

els.todayStats.addEventListener('click', () => openSettings(els.todayStats.dataset.opens));

els.modeControl.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-mode]');
  if (!btn || !plan) return;
  plan.mode = btn.dataset.mode;
  chosenMode = plan.mode;
  renderStudyForm();
  saveDraft();
});

els.studyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (plan) await startSession();
});

els.endSessionBtn.addEventListener('click', async () => {
  const ok = await confirmWithFriction('Hold the button to end the session early.');
  if (!ok) return;
  const res = await sendMsg({ type: 'END_SESSION' });
  if (!res?.ok) {
    showToast(res?.error || 'The session is locked');
    return;
  }
  await loadState();
  showToast('Session ended');
  focusFirst(els.resultInput, els.startSessionBtn);
});

els.pauseToggle.addEventListener('change', async () => {
  if (!state) return;
  const turningOn = els.pauseToggle.checked;

  if (!turningOn && state.modes.schedulePauseAllActive && !state.config.pause.enabled) {
    els.pauseToggle.checked = true;
    showToast('A schedule turned this on. Change it in Settings.');
    return;
  }

  const res = await sendMsg({ type: 'SET_SWITCHES', pause: turningOn });
  if (!res?.ok) showToast(res?.error || 'Could not update setting');
  await loadState();
});

els.pauseScopeSelect.addEventListener('change', async () => {
  if (!state) return;
  const pauseAll = els.pauseScopeSelect.value === 'all';
  const res = await sendMsg({ type: 'SET_SWITCHES', pauseAll });
  await loadState();
  if (!res?.ok) showToast(res?.error || 'Could not update setting');
  else if (pauseAll) showToast('Pausing every website');
  else if (state.modes.schedulePauseAllActive) showToast('A schedule is still pausing every website');
  else showToast('Pausing selected sites only');
});

els.snoozeBtn.addEventListener('click', async () => {
  const ok = await confirmWithFriction('Hold the button to snooze for 5 minutes.');
  if (!ok) return;
  const res = await sendMsg({ type: 'SNOOZE', minutes: 5 });
  if (!res?.ok) {
    showToast(res?.error || 'Cannot snooze right now');
    return;
  }
  await loadState();
  showToast('Snoozed for 5 minutes');
  focusFirst(els.resumeSnoozeBtn);
});

// Live countdown ticker for both study sessions and snooze
timerInterval = setInterval(() => {
  if (!state) return;
  const now = Date.now();
  if (state.modes.snoozed && state.config.snoozeUntil && now >= state.config.snoozeUntil) {
    loadState();
    return;
  }
  if (state.modes.activeSession && now >= state.modes.phase.phaseEndsAt) {
    loadState();
    return;
  }
  renderLiveStatus();
}, 1000);

window.addEventListener('pagehide', () => clearInterval(timerInterval));

// A shortcut, a schedule or the settings page can change things while the popup is open
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && (changes.config || changes.workLog)) loadState();
});

document.addEventListener('DOMContentLoaded', loadState);
