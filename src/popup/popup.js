/**
 * Still — Toolbar Popup Controller
 *
 * Shows one of three things: the prompt to set up, the home view with the on/off switch, or the
 * questions that set up a focus timer.
 */

import { CATEGORY_CATALOG, sanitizeStudyPlan } from '../shared/defaults.js';
import { drawSessionDial } from '../shared/dial.js';
import { computeSessionEnd, getDayKey } from '../shared/schedule.js';
import {
  clearResultDraft,
  clearStudyDraft,
  getDrafts,
  getWorkLog,
  saveResultDraft,
  saveStudyDraft
} from '../shared/storage.js';
import {
  applyTheme,
  describePower,
  formatClock,
  formatCountdown,
  formatLength,
  getPhaseName
} from '../shared/ui.js';
import { getEntryToAskAbout, getMinutesByDay, getStreak } from '../shared/worklog.js';

const BREAK_MINUTES = [5, 10, 15, 20, 30];
const MIN_OFFERED_PART = 10;
const EDIT_TYPES = ' edit'; // Starts with a space, so it can't be a real type
const STEPS = ['stepLength', 'stepBreaks', 'stepMode'];

let state = null;
let step = null; // The focus timer question being shown, or null for the home view
let plan = null; // The focus timer being set up
let chosenMode = 'normal'; // Before the setting made it stricter
let workLog = [];
let askAbout = null; // The finished session to add a result to
let timerInterval = null;
let toastTimer = null;

const els = {
  openOptionsBtn: document.getElementById('openOptionsBtn'),
  setupView: document.getElementById('setupView'),
  startSetupBtn: document.getElementById('startSetupBtn'),
  homeView: document.getElementById('homeView'),
  powerCard: document.getElementById('powerCard'),
  powerTitle: document.getElementById('powerTitle'),
  powerDetail: document.getElementById('powerDetail'),
  powerBtn: document.getElementById('powerBtn'),
  snoozeBtn: document.getElementById('snoozeBtn'),
  sessionCard: document.getElementById('sessionCard'),
  dial: document.getElementById('dial'),
  dialSvg: document.getElementById('dialSvg'),
  sessionPhase: document.getElementById('sessionPhase'),
  sessionTimer: document.getElementById('sessionTimer'),
  sessionWork: document.getElementById('sessionWork'),
  sessionNext: document.getElementById('sessionNext'),
  endSessionBtn: document.getElementById('endSessionBtn'),
  finishForm: document.getElementById('finishForm'),
  finishTitle: document.getElementById('finishTitle'),
  resultInput: document.getElementById('resultInput'),
  skipResultBtn: document.getElementById('skipResultBtn'),
  siteRow: document.getElementById('siteRow'),
  repeatBtn: document.getElementById('repeatBtn'),
  siteDomain: document.getElementById('siteDomain'),
  siteHint: document.getElementById('siteHint'),
  siteControl: document.getElementById('siteControl'),
  sitesSummary: document.getElementById('sitesSummary'),
  changeSitesBtn: document.getElementById('changeSitesBtn'),
  timerRow: document.getElementById('timerRow'),
  openTimerBtn: document.getElementById('openTimerBtn'),
  todayStats: document.getElementById('todayStats'),
  studyForm: document.getElementById('studyForm'),
  stepBackBtn: document.getElementById('stepBackBtn'),
  stepCount: document.getElementById('stepCount'),
  stepLength: document.getElementById('stepLength'),
  lengthControl: document.getElementById('lengthControl'),
  repeatHint: document.getElementById('repeatHint'),
  otherLengthBtn: document.getElementById('otherLengthBtn'),
  customMinutesField: document.getElementById('customMinutesField'),
  customMinutesInput: document.getElementById('customMinutesInput'),
  customMinutesBtn: document.getElementById('customMinutesBtn'),
  stepBreaks: document.getElementById('stepBreaks'),
  breakOptions: document.getElementById('breakOptions'),
  customBreaks: document.getElementById('customBreaks'),
  partsSelect: document.getElementById('partsSelect'),
  breakSelect: document.getElementById('breakSelect'),
  customBreaksBtn: document.getElementById('customBreaksBtn'),
  stepMode: document.getElementById('stepMode'),
  modeControl: document.getElementById('modeControl'),
  typeSelect: document.getElementById('typeSelect'),
  noteInput: document.getElementById('noteInput'),
  planSummary: document.getElementById('planSummary'),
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

function toggle(node, visible) {
  node.classList.toggle('hidden', !visible);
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

/** A full-width answer to a question, with an optional line that explains it. */
function createOption(title, hint, onClick, pressed = null) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'option';
  button.append(title);
  if (hint) {
    const small = document.createElement('small');
    small.textContent = hint;
    button.append(small);
  }
  if (pressed !== null) button.setAttribute('aria-pressed', String(pressed));
  button.addEventListener('click', onClick);
  return button;
}

function describePlan({ minutes, parts, breakMinutes }) {
  const length = formatLength(minutes);
  if (parts === 1) return `${length}, no breaks`;
  return `${length} in ${parts} parts, with ${breakMinutes} min breaks`;
}

const getMaxParts = (minutes) => Math.max(1, Math.min(12, Math.floor(minutes / MIN_OFFERED_PART)));

/** Too short to split means there is nothing to ask about breaks. */
const getSteps = () => STEPS.filter((id) => id !== 'stepBreaks' || getMaxParts(plan.minutes) > 1);

function showStep(next) {
  step = next;
  toggle(els.customMinutesField, false);
  toggle(els.otherLengthBtn, true);
  toggle(els.customBreaks, false);
  render();
  if (step) document.querySelector(`#${step} h1`).focus();
  else focusFirst(els.openTimerBtn);
}

function setLength(minutes) {
  plan.minutes = minutes;
  plan.parts = Math.min(plan.parts, getMaxParts(minutes));
  if (getMaxParts(minutes) === 1) plan.parts = 1;
  saveDraft();
  showStep(getSteps()[1]);
}

function setBreaks(parts, breakMinutes) {
  plan.parts = parts;
  plan.breakMinutes = breakMinutes;
  saveDraft();
  showStep('stepMode');
}

function renderBreakOptions() {
  const { minutes } = plan;
  const each = (parts) => {
    const length = minutes / parts;
    return `${Number.isInteger(length) ? '' : 'about '}${Math.round(length)} min`;
  };
  // Short parts suit most people. Longer ones only make sense if there is room for them.
  const short = Math.max(2, Math.round(minutes / 30));
  const long = Math.round(minutes / 60);
  const options = [
    createOption('No breaks', '', () => setBreaks(1, plan.breakMinutes)),
    createOption(`5 min break every ${each(short)}`, '', () => setBreaks(short, 5))
  ];
  if (long >= 2) options.push(createOption(`10 min break every ${each(long)}`, '', () => setBreaks(long, 10)));
  const own = createOption('Choose my own', '', () => {
    own.classList.add('hidden');
    toggle(els.customBreaks, true);
    els.partsSelect.focus();
  });
  options.push(own);
  els.breakOptions.replaceChildren(...options);

  const partOptions = [];
  for (let n = 2; n <= getMaxParts(minutes); n++) partOptions.push({ value: n, label: `${n} × ${each(n)}` });
  fillSelect(els.partsSelect, partOptions, Math.max(2, plan.parts));
  const breaks = [...new Set([...BREAK_MINUTES, plan.breakMinutes])].sort((a, b) => a - b);
  fillSelect(els.breakSelect, breaks.map((min) => ({ value: min, label: `${min} min breaks` })), plan.breakMinutes);
}

function renderModeStep() {
  const hasBreaks = plan.parts > 1;
  const onBreaks = hasBreaks && !state.modes.neverOpen ? 'Blocked sites open on breaks.' : '';
  const modes = [
    { id: 'normal', title: 'Yes, any time', hint: onBreaks },
    { id: 'locked', title: 'No', hint: onBreaks },
    {
      id: 'strict',
      title: 'No, and open nothing',
      hint: `Sites that only make you wait are blocked too${hasBreaks ? ', even on breaks' : ''}.`
    }
  ];
  els.modeControl.replaceChildren(
    ...modes.map(({ id, title, hint }) =>
      createOption(
        title,
        hint,
        () => {
          plan.mode = id;
          chosenMode = id;
          saveDraft();
          renderModeStep();
          els.modeControl.querySelector('[aria-pressed="true"]').focus();
        },
        plan.mode === id
      )
    )
  );

  const { types } = state.config.work;
  if (!types.includes(plan.type)) [plan.type] = types;
  fillSelect(
    els.typeSelect,
    [...types.map((type) => ({ value: type, label: type })), { value: EDIT_TYPES, label: 'Edit types…' }],
    plan.type
  );
  els.typeSelect.title = plan.type;
  if (document.activeElement !== els.noteInput) els.noteInput.value = plan.note;
  renderPlanSummary();
}

function renderPlanSummary() {
  const end = computeSessionEnd(Date.now(), plan.minutes, plan.parts, plan.breakMinutes);
  els.planSummary.textContent = `${describePlan(plan)}. Ends at ${formatClock(end)}.`;
}

function renderTimerSetup() {
  const steps = getSteps();
  for (const id of STEPS) toggle(els[id], id === step);
  els.stepCount.textContent =
    step === 'stepLength' ? 'Focus timer' : `Step ${steps.indexOf(step) + 1} of ${steps.length}`;
  // A hidden box with a bad value would silently stop the form from submitting
  els.customMinutesInput.disabled = step !== 'stepLength';

  if (step === 'stepLength') {
    toggle(els.repeatBtn, workLog.length > 0);
    els.repeatHint.textContent = describePlan(state.config.study);
  } else if (step === 'stepBreaks') {
    // Leave it alone while someone is choosing their own
    if (els.customBreaks.classList.contains('hidden')) renderBreakOptions();
  } else {
    renderModeStep();
  }
}

function renderSession() {
  const { config, modes } = state;
  const { session } = config;
  const { onBreak, part, parts, phaseEndsAt } = modes.phase;

  els.sessionPhase.textContent = getPhaseName(modes.phase);
  els.sessionTimer.textContent = formatCountdown(phaseEndsAt - Date.now());
  drawSessionDial(els.dialSvg, session);

  els.sessionWork.textContent = [session.type, session.note].filter(Boolean).join(': ');

  let next = '';
  if (onBreak) next = modes.breakOpensSites ? 'Blocked sites are open. ' : 'Blocked sites stay blocked. ';
  else if (part < parts) next = `Then a ${session.breakMinutes} min break. `;
  const locked = modes.sessionLocked ? " It can't be stopped early." : '';
  els.sessionNext.textContent = `${next}Ends at ${formatClock(session.endsAt)}.${locked}`;
  toggle(els.endSessionBtn, !modes.sessionLocked);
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
  state = { ...res, power: describePower(res.config, res.modes) };
  workLog = log;
  if (!plan) {
    plan = createPlan(state.config, drafts.study);
  } else if (!state.config.work.types.includes(plan.type)) {
    plan.type = drafts.study?.type || state.config.study.type; // It was renamed in Settings
  }
  render(drafts.result);
  document.body.classList.remove('loading');
}

function renderLiveStatus() {
  if (!state || !state.config.onboarded) return;
  if (step) {
    if (step === 'stepMode') renderPlanSummary();
    return;
  }
  if (isTimerShown()) renderSession();
  renderToday();
}

/** Time focused today, against the goal if there is one. */
function renderToday() {
  const { goalMinutes } = state.config.work;
  const byDay = getMinutesByDay(workLog);
  const minutes = byDay[getDayKey()] || 0;
  const streak = getStreak(byDay, goalMinutes);

  let text = '';
  if (goalMinutes > 0 && minutes >= goalMinutes) {
    text = streak > 1 ? `Goal met, ${streak} days in a row` : `Goal met, ${formatLength(minutes)} focused today`;
  } else if (goalMinutes > 0) {
    text = `${formatLength(minutes)} of ${formatLength(goalMinutes)} focused today`;
  } else if (minutes > 0) {
    text = `${formatLength(minutes)} focused today`;
  }
  els.todayStats.textContent = text;
  toggle(els.todayStats, Boolean(text));
}

/** After a session, asks once what came of it. */
function renderFinished(resultDraft) {
  const askedBefore = askAbout?.id;
  askAbout = state.modes.activeSession ? null : getEntryToAskAbout(workLog);
  toggle(els.finishForm, Boolean(askAbout));
  if (!askAbout) return;
  const how = askAbout.status === 'done' ? 'Finished' : 'Stopped after';
  els.finishTitle.textContent = `${how} ${formatLength(askAbout.minutes)} of ${askAbout.type}`;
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

/** The dial takes the place of the switch, unless Still was turned off for a few minutes. */
function isTimerShown() {
  return state.modes.activeSession && !state.modes.snoozed;
}

function renderPower() {
  const { power, modes } = state;
  toggle(els.powerCard, !isTimerShown());
  toggle(els.sessionCard, isTimerShown());
  if (isTimerShown()) return;

  const stuckOn = power.on && modes.neverOpen;
  els.powerCard.classList.toggle('on', power.on);
  els.powerTitle.textContent = power.title;
  els.powerDetail.textContent = stuckOn ? 'You chose "Never open", so it only turns off in Settings' : power.detail;
  els.powerBtn.textContent = stuckOn ? 'Open that setting' : power.on ? 'Turn off' : 'Turn on';
  els.powerBtn.classList.toggle('btn-primary', !power.on);
  toggle(els.snoozeBtn, power.on && !modes.passesDisabled);
}

function renderSite() {
  const { siteState, modes, power } = state;
  toggle(els.siteRow, Boolean(siteState?.supported));
  if (!siteState?.supported) return;

  const host = siteState.domainKey || siteState.domain;
  els.siteDomain.textContent = host;
  els.siteDomain.title = siteState.domain || host;
  els.siteHint.textContent =
    siteState.state !== 'allow' && !power.on ? 'Opens as usual while Still is off' : siteState.label || 'This site';
  for (const b of els.siteControl.querySelectorAll('button')) {
    const active = b.dataset.action === siteState.state;
    b.disabled = Boolean(
      (modes.sessionLocked || modes.neverOpen) && siteState.state === 'block' && b.dataset.action !== 'block'
    );
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  }
}

/** What Still acts on, in words: "Blocks Social media and 2 sites. Wait first: Video." */
function describeSites({ categories, customRules, pause }) {
  const list = (action) => {
    const names = Object.entries(CATEGORY_CATALOG)
      .filter(([id]) => categories[id].enabled && categories[id].action === action)
      .map(([, { label }]) => label);
    const own = customRules.filter((r) => r.action === action).length;
    if (own > 0) names.push(`${own} of your own`);
    return names.join(', ');
  };
  const blocked = list('block');
  const waiting = pause.pauseAllWebsites ? 'every other website' : list('pause');
  const lines = [blocked && `Block: ${blocked}`, waiting && `Wait first: ${waiting}`].filter(Boolean);
  return lines.length > 0 ? lines : ['None chosen yet'];
}

function render(resultDraft) {
  if (!state) return;
  const { config, modes } = state;
  applyTheme(config.theme);

  if (modes.activeSession) step = null; // One started from somewhere else
  toggle(els.setupView, !config.onboarded);
  toggle(els.homeView, config.onboarded && !step);
  toggle(els.studyForm, config.onboarded && Boolean(step));
  if (!config.onboarded) return;
  if (step) {
    renderTimerSetup();
    return;
  }

  renderPower();
  renderSite();
  els.sitesSummary.replaceChildren(
    ...describeSites(config).map((text) => Object.assign(document.createElement('div'), { textContent: text }))
  );
  toggle(els.timerRow, !modes.activeSession);
  renderFinished(resultDraft);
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
    els.lockConfirmTitle.textContent = "Start? You can't stop it.";
    els.lockConfirmDesc.textContent =
      plan.mode === 'strict'
        ? `Until ${endClock}, none of your sites will open, not even the ones that only make you wait.`
        : `The timer runs until ${endClock}, and can't be turned off before then.`;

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

  const approved = await confirmLockedSession();
  if (!approved) return;

  const finished = askAbout; // Cleared as soon as the new session shows
  const result = finished ? els.resultInput.value.trim() : '';
  const starting = sendMsg({ ...plan, type: 'START_SESSION', workType: plan.type });
  // Sent without waiting, so closing the popup now can't lose it
  if (result) await saveResult(finished, result);
  const res = await starting;
  if (!res?.ok) {
    showToast(res?.error || 'Could not start the timer');
  } else {
    step = null;
    await clearStudyDraft(); // The plan is saved as the last one used
    if (finished && !result) await saveResult(finished, '');
  }
  await loadState();
  if (res?.ok) focusFirst(els.dial);
}

// Event Listeners
els.openOptionsBtn.addEventListener('click', () => openSettings(''));
els.startSetupBtn.addEventListener('click', () => openSettings('welcome'));
els.changeSitesBtn.addEventListener('click', () => openSettings('sites'));
els.todayStats.addEventListener('click', () => openSettings('log'));

els.powerBtn.addEventListener('click', async () => {
  const { on } = state.power;
  els.toast.classList.add('hidden'); // It may say something that is about to change
  if (on && state.modes.neverOpen) {
    openSettings('strictness');
    return;
  }
  if (on && !(await confirmWithFriction('Hold the button to turn Still off.'))) return;
  const res = await sendMsg({ type: 'SET_POWER', on: !on });
  if (!res?.ok) showToast(res?.error || 'Something went wrong. Please try again.');
  await loadState();
});

els.snoozeBtn.addEventListener('click', async () => {
  const ok = await confirmWithFriction('Hold the button to turn Still off for 5 minutes.');
  if (!ok) return;
  const res = await sendMsg({ type: 'SNOOZE', minutes: 5 });
  if (!res?.ok) showToast(res?.error || 'Something went wrong. Please try again.');
  await loadState();
  focusFirst(els.powerBtn);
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
    showToast(`${domainKey} already opens`);
    return;
  }

  const res = await sendMsg({ type: 'SET_SITE_RULE', pattern: domainKey, action });
  if (!res?.ok) {
    showToast(res?.error || 'Could not update site');
    return;
  }
  await loadState();

  const effects = { allow: 'always opens', pause: 'makes you wait first', block: 'is blocked' };
  const later = action !== 'allow' && !state.power.on;
  showToast(`${domainKey} ${effects[action]}${later ? ' once Still is on' : ' now'}`);
});

els.openTimerBtn.addEventListener('click', () => showStep('stepLength'));

els.stepBackBtn.addEventListener('click', () => {
  const steps = getSteps();
  showStep(steps[steps.indexOf(step) - 1] || null);
});

els.lengthControl.addEventListener('click', (e) => {
  const minutes = e.target.closest('button[data-minutes]')?.dataset.minutes;
  if (!minutes) return;
  if (minutes === 'repeat') {
    const { note } = plan; // May have been typed since
    plan = createPlan(state.config, null);
    plan.note = note || plan.note;
    saveDraft();
    showStep('stepMode');
  } else if (minutes === 'other') {
    toggle(els.otherLengthBtn, false);
    toggle(els.customMinutesField, true);
    els.customMinutesInput.value = plan.minutes;
    els.customMinutesInput.select();
  } else {
    setLength(Number(minutes));
  }
});

els.customMinutesBtn.addEventListener('click', () => {
  if (els.customMinutesInput.reportValidity()) setLength(Number(els.customMinutesInput.value));
});

els.customBreaksBtn.addEventListener('click', () => {
  setBreaks(Number(els.partsSelect.value), Number(els.breakSelect.value));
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

els.studyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  // Enter in the box for minutes submits the form, but there are questions left
  if (step === 'stepLength') els.customMinutesBtn.click();
  else if (step === 'stepMode') await startSession();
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
  focusFirst(els.openTimerBtn);
  if (result) showToast('Added to your work log');
}

els.endSessionBtn.addEventListener('click', async () => {
  const ok = await confirmWithFriction('Hold the button to stop the timer early.');
  if (!ok) return;
  const res = await sendMsg({ type: 'END_SESSION' });
  if (!res?.ok) {
    showToast(res?.error || "The timer couldn't be stopped");
    return;
  }
  await loadState();
  showToast(state.power.on ? 'Timer stopped. Still is on.' : 'Timer stopped. Still is off.');
  focusFirst(els.resultInput, els.powerBtn);
});

// Keeps the countdown right, and notices when a timer, break or schedule is over
timerInterval = setInterval(() => {
  if (!state) return;
  const now = Date.now();
  const { config, modes } = state;
  const snoozeOver = modes.snoozed && now >= config.snoozeUntil;
  const phaseOver = modes.activeSession && now >= modes.phase.phaseEndsAt;
  if (snoozeOver || phaseOver) loadState();
  else renderLiveStatus();
}, 1000);

window.addEventListener('pagehide', () => clearInterval(timerInterval));

// A shortcut, a schedule or the settings page can change things while the popup is open
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && (changes.config || changes.workLog)) loadState();
});

document.addEventListener('DOMContentLoaded', loadState);
