/**
 * Still — Settings page
 */

import {
  CATEGORY_CATALOG,
  DEFAULT_MESSAGE,
  MAX_CUSTOM_RULES,
  MAX_SCHEDULE_NAME_LENGTH,
  MAX_TYPE_LENGTH,
  MAX_WORK_TYPES,
  SUBPATH_PRESETS,
  createDefaultConfig,
  mergeConfig
} from '../shared/defaults.js';
import { evaluateUrl, normalizePattern } from '../shared/matcher.js';
import { getDayKey, getEffectiveModes, parseTimeToMinutes } from '../shared/schedule.js';
import { clearResultDraft, clearStudyDraft, getStats, getWorkLog } from '../shared/storage.js';
import { applyTheme, describePower, formatClock, formatLength } from '../shared/ui.js';
import { getEntryMinutes, getMinutesByDay, getStreak, toCsv } from '../shared/worklog.js';

let config = null;
let welcomeDraft = null; // The answers given in setup so far
let welcomeStep = 1;
let modes = null;
let stats = {};
let workLog = [];
let editingWork = null; // The log entry open in the form, or null for a new one
let workFormId = ''; // Set when the form opens, so saving twice can't add two entries
let workFormStart = ''; // The date and time it opened with
let workShown = 50;
let activeTab = 'sites';
let ruleFilter = 'all';
const expandedCategories = new Set();
let toastTimer = null;
const armedConfirms = new Map(); // What waits for a second click: { timer, at }
const DOUBLE_CLICK_MS = 600;

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const GOAL_OPTIONS = [0, 30, 60, 120, 180, 240, 300, 360, 480];
const PAUSE_DURATIONS = [3, 5, 10, 15, 30];
const PASS_OPTIONS = [
  { label: '5 minutes', value: 5 },
  { label: '15 minutes', value: 15 },
  { label: '30 minutes', value: 30 },
  { label: 'This visit', value: 0 }
];

const CATEGORY_ACTIONS = [
  { value: 'off', label: 'Open' },
  { value: 'pause', label: 'Wait' },
  { value: 'block', label: 'Block' }
];

const PAUSE_STYLES = [
  { id: 'breathing', title: 'Breathing', desc: 'Breathe in and out while you wait.' },
  { id: 'countdown', title: 'Countdown', desc: 'Just a timer.' },
  { id: 'intention', title: 'Ask me why', desc: 'You write what you need the site for before it opens.' }
];

const STRICTNESS_LEVELS = [
  { id: 'gentle', title: 'Easy', desc: 'One click turns Still off.' },
  {
    id: 'friction',
    title: 'Slow me down',
    desc: 'Hold the button for 5 seconds to turn Still off, and type a phrase to open a blocked site.'
  },
  {
    id: 'locked',
    title: "Focus timers can't be stopped",
    desc: 'New focus timers start out that way. You can still pick another answer before you start one.'
  },
  {
    id: 'strict',
    title: 'Never open',
    desc: "Still can't be turned off, and blocked sites never open, not even on breaks. The only way out is to change this setting."
  }
];

const WELCOME_STEPS = 3; // Plus a last screen that says how to turn Still on and off
const WELCOME_ACTIONS = [
  { id: 'block', title: 'Block it', desc: "The site doesn't open." },
  { id: 'pause', title: 'Make me wait', desc: 'You wait a few seconds, then decide if you still want to open it.' }
];
const WELCOME_TIMES = [
  { id: 'always', title: 'All the time', desc: 'Until you turn it off.' },
  { id: 'schedule', title: 'At set times', desc: 'It turns on and off by itself, for example during work.' },
  { id: 'manual', title: 'Only when I turn it on', desc: 'It stays off until you press the button.' }
];

const els = {
  welcomeView: document.getElementById('welcomeView'),
  dashboardView: document.getElementById('dashboardView'),
  welcomeCategories: document.getElementById('welcomeCategories'),
  welcomeCount: document.getElementById('welcomeCount'),
  welcomeProgress: document.getElementById('welcomeProgress'),
  welcomeForm: document.getElementById('welcomeForm'),
  welcomeSiteInput: document.getElementById('welcomeSiteInput'),
  welcomeAddBtn: document.getElementById('welcomeAddBtn'),
  welcomeSites: document.getElementById('welcomeSites'),
  welcomeActions: document.getElementById('welcomeActions'),
  welcomeTimes: document.getElementById('welcomeTimes'),
  welcomeSchedule: document.getElementById('welcomeSchedule'),
  welcomeDays: document.getElementById('welcomeDays'),
  welcomeStart: document.getElementById('welcomeStart'),
  welcomeEnd: document.getElementById('welcomeEnd'),
  welcomeDoneTitle: document.getElementById('welcomeDoneTitle'),
  welcomeDoneDetail: document.getElementById('welcomeDoneDetail'),
  welcomeError: document.getElementById('welcomeError'),
  welcomeNextBtn: document.getElementById('welcomeNextBtn'),
  welcomeBackBtn: document.getElementById('welcomeBackBtn'),
  welcomeSettingsBtn: document.getElementById('welcomeSettingsBtn'),
  powerBox: document.getElementById('powerBox'),
  powerTitle: document.getElementById('powerTitle'),
  powerDetail: document.getElementById('powerDetail'),
  powerBtn: document.getElementById('powerBtn'),
  replayWelcomeBtn: document.getElementById('replayWelcomeBtn'),
  lockedBanner: document.getElementById('lockedBanner'),
  categoriesList: document.getElementById('categoriesList'),
  subpathList: document.getElementById('subpathList'),
  addRuleForm: document.getElementById('addRuleForm'),
  rulePatternInput: document.getElementById('rulePatternInput'),
  ruleActionSelect: document.getElementById('ruleActionSelect'),
  ruleError: document.getElementById('ruleError'),
  ruleFilterBar: document.getElementById('ruleFilterBar'),
  customRulesList: document.getElementById('customRulesList'),
  optPauseAll: document.getElementById('optPauseAll'),
  pauseStyleOptions: document.getElementById('pauseStyleOptions'),
  optPauseDuration: document.getElementById('optPauseDuration'),
  optDefaultPass: document.getElementById('optDefaultPass'),
  optEscalating: document.getElementById('optEscalating'),
  optTopBar: document.getElementById('optTopBar'),
  optSkipAuth: document.getElementById('optSkipAuth'),
  optSkipSearch: document.getElementById('optSkipSearch'),
  optSkipLocalhost: document.getElementById('optSkipLocalhost'),
  previewCue: document.getElementById('previewCue'),
  previewIntentionMock: document.getElementById('previewIntentionMock'),
  previewShape: document.getElementById('previewShape'),
  strictnessOptions: document.getElementById('strictnessOptions'),
  optMantra: document.getElementById('optMantra'),
  optCustomRedirect: document.getElementById('optCustomRedirect'),
  redirectError: document.getElementById('redirectError'),
  optTheme: document.getElementById('optTheme'),
  addScheduleBtn: document.getElementById('addScheduleBtn'),
  schedulesList: document.getElementById('schedulesList'),
  kpiResisted: document.getElementById('kpiResisted'),
  kpiTimeSaved: document.getElementById('kpiTimeSaved'),
  kpiFocused: document.getElementById('kpiFocused'),
  kpiContinued: document.getElementById('kpiContinued'),
  weekChart: document.getElementById('weekChart'),
  topDomainsList: document.getElementById('topDomainsList'),
  goalSelect: document.getElementById('goalSelect'),
  goalStatus: document.getElementById('goalStatus'),
  workTotals: document.getElementById('workTotals'),
  logTypeFilter: document.getElementById('logTypeFilter'),
  logPeriodFilter: document.getElementById('logPeriodFilter'),
  addWorkBtn: document.getElementById('addWorkBtn'),
  downloadCsvBtn: document.getElementById('downloadCsvBtn'),
  workForm: document.getElementById('workForm'),
  workFormTitle: document.getElementById('workFormTitle'),
  workDate: document.getElementById('workDate'),
  workStart: document.getElementById('workStart'),
  workMinutes: document.getElementById('workMinutes'),
  workType: document.getElementById('workType'),
  workNote: document.getElementById('workNote'),
  workResult: document.getElementById('workResult'),
  workError: document.getElementById('workError'),
  cancelWorkBtn: document.getElementById('cancelWorkBtn'),
  deleteWorkBtn: document.getElementById('deleteWorkBtn'),
  workEntries: document.getElementById('workEntries'),
  moreWorkBtn: document.getElementById('moreWorkBtn'),
  workTypes: document.getElementById('workTypes'),
  addTypeForm: document.getElementById('addTypeForm'),
  newTypeInput: document.getElementById('newTypeInput'),
  clearLogBtn: document.getElementById('clearLogBtn'),
  exportBtn: document.getElementById('exportBtn'),
  importBtn: document.getElementById('importBtn'),
  importInput: document.getElementById('importInput'),
  clearStatsBtn: document.getElementById('clearStatsBtn'),
  resetDefaultsBtn: document.getElementById('resetDefaultsBtn'),
  typeError: document.getElementById('typeError'),
  blockingShortcut: document.getElementById('blockingShortcut'),
  pauseShortcut: document.getElementById('pauseShortcut'),
  saveToast: document.getElementById('saveToast')
};

/** Resolves to the reply, or to null if there was none. Check `ok` before saying it worked. */
async function sendMsg(payload) {
  try {
    return await chrome.runtime.sendMessage(payload);
  } catch {
    return null;
  }
}

function showError(node, text) {
  node.textContent = text;
  node.classList.remove('hidden');
}

function showToast(text = 'Saved') {
  els.saveToast.textContent = text;
  els.saveToast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.saveToast.classList.add('hidden'), 2000);
}

/**
 * Two-step inline confirmation for destructive actions (first click arms for 4s, second executes).
 */
function requireTwoStepConfirm(button, key, defaultLabel, confirmLabel) {
  const armed = armedConfirms.get(key);
  if (armed) {
    if (Date.now() - armed.at < DOUBLE_CLICK_MS) return false; // Too quick to have read the question
    disarmConfirm(key);
    button.classList.remove('confirm-armed');
    button.textContent = defaultLabel;
    return true;
  }

  button.classList.add('confirm-armed');
  button.textContent = confirmLabel;
  const timer = setTimeout(() => {
    armedConfirms.delete(key);
    button.classList.remove('confirm-armed');
    button.textContent = defaultLabel;
  }, 4000);
  armedConfirms.set(key, { timer, at: Date.now() });
  return false;
}

/** A rebuilt button starts over, so forget that its old copy was waiting for a second click. */
function disarmConfirm(key) {
  clearTimeout(armedConfirms.get(key)?.timer);
  armedConfirms.delete(key);
}

async function persistConfig(toastMsg = 'Saved') {
  const res = await sendMsg({ type: 'UPDATE_CONFIG', config });
  if (res?.ok && res.config) {
    config = res.config;
    modes = res.modes || getEffectiveModes(config);
    showToast(toastMsg);
  } else {
    showToast(res?.error || 'Could not save changes');
    // Reload authoritative state from background if rejected (e.g. locked session)
    await refreshStateFromBackground();
    return false;
  }
  renderAll();
  return true;
}

async function refreshStateFromBackground() {
  const [stateRes, allStats, log] = await Promise.all([
    sendMsg({ type: 'GET_STATE' }),
    getStats(),
    getWorkLog()
  ]);
  if (!stateRes?.ok) return;
  config = stateRes.config;
  modes = stateRes.modes;
  stats = allStats;
  workLog = log;
  const hash = window.location.hash.replace(/^#/, '');
  if (config.onboarded && hash !== 'welcome' && !els.welcomeView.classList.contains('hidden')) {
    showWelcome(false);
    openHash(hash);
  }
  renderAll();
}

/** Opens a tab by its name, or "More options" at one of its parts. */
function openHash(hash) {
  const part = hash && document.getElementById(`more-${hash}`);
  setActiveTab(part ? 'more' : hash);
  if (!part) return;
  part.open = true;
  part.scrollIntoView({ block: 'start' });
}

function setActiveTab(tabName) {
  const validTabs = ['sites', 'schedule', 'log', 'insights', 'more'];
  const nextTab = validTabs.includes(tabName) ? tabName : 'sites';
  if (nextTab !== activeTab) window.scrollTo(0, 0);
  activeTab = nextTab;

  for (const btn of document.querySelectorAll('.tab')) {
    const isActive = btn.dataset.tab === activeTab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
    btn.tabIndex = isActive ? 0 : -1;
  }
  for (const panel of document.querySelectorAll('.tab-panel')) {
    panel.classList.toggle('hidden', panel.id !== `tab-${activeTab}`);
  }
}

function showWelcome(visible) {
  if (visible && modes?.sessionLocked) {
    showToast("You can't do this until the focus timer ends");
    return;
  }
  if (visible) {
    welcomeDraft = createWelcomeDraft();
    welcomeStep = 1;
    // Or saving the answers would look like someone else finished setup, and close the last screen
    window.history.replaceState(null, '', '#welcome');
  }
  // Setup and settings are long, so don't open one at the other's scroll position
  if (els.welcomeView.classList.contains('hidden') === visible) window.scrollTo(0, 0);
  els.welcomeView.classList.toggle('hidden', !visible);
  els.dashboardView.classList.toggle('hidden', visible);
  if (visible) renderWelcome();
}

/** Small DOM helper: el('td', { className: 'x' }, child, 'text'). */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

/** Native checkbox or radio with its label, and an optional line of help text. */
function checkRow({ type = 'checkbox', id, name = '', title, desc, checked, disabled = false, onChange }) {
  const input = el('input', { type, id, name, checked, disabled });
  input.addEventListener('change', () => onChange(input.checked));
  const text = el('span', {}, title);
  if (desc) text.append(el('small', {}, desc));
  return el('label', { className: 'check' }, input, text);
}

function fillSelect(select, options, value) {
  select.replaceChildren(
    ...options.map((opt) => el('option', { value: String(opt.value), selected: opt.value === value }, opt.label))
  );
}

function durationOptions(current) {
  // Keep a value from an imported backup selectable even if it is not one of ours
  const values = PAUSE_DURATIONS.includes(current)
    ? PAUSE_DURATIONS
    : [...PAUSE_DURATIONS, current].sort((a, b) => a - b);
  return values.map((sec) => ({ label: `${sec} seconds`, value: sec }));
}

function getCategoryMode(catCfg) {
  return catCfg.enabled ? catCfg.action : 'off';
}

function setCategoryMode(catCfg, mode) {
  catCfg.enabled = mode !== 'off';
  if (mode !== 'off') catCfg.action = mode;
}

/** Off / Pause / Block picker for one category row. */
function categoryPicker(prefix, catId, catCfg, locked, onPick) {
  const mode = getCategoryMode(catCfg);
  const choices = CATEGORY_ACTIONS.map((opt) => {
    const input = el('input', {
      type: 'radio',
      value: opt.value,
      id: `${prefix}-${catId}-${opt.value}`,
      name: `${prefix}-${catId}`,
      checked: mode === opt.value,
      disabled: locked && mode === 'block' && opt.value !== 'block'
    });
    input.setAttribute('aria-label', `${CATEGORY_CATALOG[catId].label}: ${opt.label}`);
    input.addEventListener('change', () => onPick(opt));
    return el('label', {}, input, el('span', {}, opt.label));
  });
  return el('td', { className: 'pick' }, el('div', { className: 'pick-choices' }, ...choices));
}

/** Setup starts from the answers that match the current settings, or from ours the first time. */
function createWelcomeDraft() {
  const own = config.customRules.filter((r) => r.action !== 'allow');
  const picked = Object.keys(CATEGORY_CATALOG).filter((id) => config.categories[id].enabled);
  const actions = new Set([...picked.map((id) => config.categories[id].action), ...own.map((r) => r.action)]);
  const schedule = config.schedules.find((s) => s.enabled) || config.schedules[0];
  const draft = {
    categories: new Set(picked),
    shorts: Object.values(config.subpathRules).some((r) => r.enabled),
    sites: own.map((r) => r.pattern),
    action: 'block',
    isMixed: false,
    when: 'always',
    days: new Set(schedule?.days ?? [1, 2, 3, 4, 5]),
    start: schedule?.start ?? '09:00',
    end: schedule?.end ?? '17:00'
  };
  if (!config.onboarded) return draft;

  draft.isMixed = actions.size > 1;
  draft.action = draft.isMixed ? 'keep' : ([...actions][0] ?? 'block');
  if (!config.blocking.enabled) draft.when = schedule?.enabled ? 'schedule' : 'manual';
  return draft;
}

function renderWelcome() {
  const isDone = welcomeStep > WELCOME_STEPS;
  for (const section of document.querySelectorAll('.welcome-step')) {
    section.classList.toggle('hidden', Number(section.dataset.step) !== welcomeStep);
  }
  els.welcomeCount.textContent = isDone ? 'All set' : `Step ${welcomeStep} of ${WELCOME_STEPS}`;
  els.welcomeProgress.value = Math.min(welcomeStep, WELCOME_STEPS);
  els.welcomeNextBtn.textContent = isDone ? 'Done' : welcomeStep === WELCOME_STEPS ? 'Finish' : 'Next';
  els.welcomeBackBtn.classList.toggle('hidden', welcomeStep === 1 || isDone);
  els.welcomeSettingsBtn.classList.toggle('hidden', !isDone);
  els.welcomeError.classList.add('hidden');
  if (isDone) {
    const power = describePower(config, modes);
    els.welcomeDoneTitle.textContent = power.title;
    els.welcomeDoneDetail.textContent = `${power.detail}.`;
    return;
  }

  const draft = welcomeDraft;
  const categoryCards = Object.entries(CATEGORY_CATALOG).map(([id, { label, description }]) =>
    checkRow({
      id: `welcome-${id}`,
      title: label,
      desc: description,
      checked: draft.categories.has(id),
      onChange: (checked) => {
        if (checked) draft.categories.add(id);
        else draft.categories.delete(id);
        els.welcomeError.classList.add('hidden');
      }
    })
  );
  const shortsCard = checkRow({
    id: 'welcome-shorts',
    title: 'Short videos',
    desc: 'YouTube Shorts and Reels, always blocked. The rest of the site still opens.',
    checked: draft.shorts,
    onChange: (checked) => {
      draft.shorts = checked;
      els.welcomeError.classList.add('hidden');
    }
  });
  els.welcomeCategories.replaceChildren(...categoryCards, shortsCard);
  renderWelcomeSites();

  const radios = (name, options, key) =>
    options.map(({ id, title, desc }) =>
      checkRow({
        type: 'radio',
        id: `welcome-${name}-${id}`,
        name: `welcome-${name}`,
        title,
        desc,
        checked: draft[key] === id,
        onChange: () => {
          draft[key] = id;
          els.welcomeSchedule.classList.toggle('hidden', draft.when !== 'schedule');
          els.welcomeError.classList.add('hidden');
        }
      })
    );
  const keep = { id: 'keep', title: 'Keep what I have now', desc: 'Some are blocked, and some make you wait.' };
  els.welcomeActions.replaceChildren(
    ...radios('action', draft.isMixed ? [keep, ...WELCOME_ACTIONS] : WELCOME_ACTIONS, 'action')
  );
  els.welcomeTimes.replaceChildren(...radios('when', WELCOME_TIMES, 'when'));

  els.welcomeSchedule.classList.toggle('hidden', draft.when !== 'schedule');
  els.welcomeDays.replaceChildren(
    ...DAY_LABELS.map((title, day) =>
      checkRow({
        id: `welcome-day-${day}`,
        title,
        checked: draft.days.has(day),
        onChange: (checked) => {
          if (checked) draft.days.add(day);
          else draft.days.delete(day);
          els.welcomeError.classList.add('hidden');
        }
      })
    )
  );
  els.welcomeStart.value = draft.start;
  els.welcomeEnd.value = draft.end;
}

function renderWelcomeSites() {
  els.welcomeSites.replaceChildren(
    ...welcomeDraft.sites.map((site) => {
      const removeBtn = el('button', { type: 'button', className: 'btn-link' }, 'Remove');
      removeBtn.setAttribute('aria-label', `Remove ${site}`);
      removeBtn.addEventListener('click', () => {
        welcomeDraft.sites = welcomeDraft.sites.filter((s) => s !== site);
        renderWelcomeSites();
        els.welcomeSiteInput.focus();
      });
      return el('span', { className: 'chip' }, site, removeBtn);
    })
  );
}

function showWelcomeStep(step) {
  welcomeStep = step;
  renderWelcome();
  window.scrollTo(0, 0);
  document.querySelector(`.welcome-step[data-step="${step}"] h1`).focus();
}

/** Adds what is typed in the box. Returns false if it isn't a site. */
function addWelcomeSite() {
  const typed = els.welcomeSiteInput.value.trim();
  if (!typed) return true;
  const pattern = normalizePattern(typed);
  if (!pattern) {
    showError(els.welcomeError, 'Enter a website address, like reddit.com.');
    els.welcomeSiteInput.focus();
    return false;
  }
  if (!welcomeDraft.sites.includes(pattern)) welcomeDraft.sites.push(pattern);
  els.welcomeSiteInput.value = '';
  els.welcomeError.classList.add('hidden');
  renderWelcomeSites();
  return true;
}

/** What is missing from the current step, or '' if it can go on. */
function getWelcomeProblem() {
  const { categories, shorts, sites, when, days, start, end } = welcomeDraft;
  if (welcomeStep === 1 && categories.size + sites.length === 0 && !shorts) return 'Pick at least one, or add a site.';
  if (welcomeStep === WELCOME_STEPS && when === 'schedule') {
    if (days.size === 0) return 'Pick at least one day.';
    if (!start || !end) return 'Fill in both times.';
  }
  return '';
}

/** Changes only what setup asks about: other settings may have changed while it was open. */
function applyWelcomeDraft() {
  const { categories, shorts, sites, action, when, days, start, end } = welcomeDraft;
  for (const id of Object.keys(CATEGORY_CATALOG)) {
    config.categories[id].enabled = categories.has(id);
    if (action !== 'keep') config.categories[id].action = action;
  }
  const rules = Object.values(config.subpathRules);
  if (rules.some((r) => r.enabled) !== shorts) for (const rule of rules) rule.enabled = shorts;

  const wanted = new Set(sites);
  const kept = config.customRules.filter((r) => wanted.has(r.pattern) || r.action === 'allow');
  const known = new Map(kept.map((r) => [r.pattern, r]));
  for (const pattern of sites) {
    const rule = known.get(pattern);
    if (!rule) kept.unshift({ id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, pattern, action: action === 'keep' ? 'block' : action });
    else if (action !== 'keep' || rule.action === 'allow') rule.action = action === 'keep' ? 'block' : action;
  }
  config.customRules = kept;

  config.blocking.enabled = config.pause.enabled = when === 'always';
  if (when === 'manual') for (const schedule of config.schedules) schedule.enabled = false;
  if (when === 'schedule') {
    let schedule = config.schedules.find((s) => s.enabled) || config.schedules[0];
    if (!schedule) {
      schedule = { id: `sched-${Date.now()}`, name: 'Work hours', applyPauseAll: false };
      config.schedules.push(schedule);
    }
    Object.assign(schedule, { enabled: true, applyBlock: true, days: [...days].sort(), start, end });
  }
  config.onboarded = true;
}

/** The on/off switch, which looks and works like the one in the popup. */
function renderPower() {
  const power = describePower(config, modes);
  els.powerBox.classList.toggle('on', power.on);
  els.powerTitle.textContent = power.title;
  els.powerDetail.textContent = power.detail;
  els.powerBtn.textContent = power.on ? 'Turn off' : 'Turn on';
  els.powerBtn.disabled = Boolean(modes.sessionLocked);
}

function renderCategories() {
  const locked = Boolean(modes?.sessionLocked);
  const body = el('tbody');

  for (const [catId, catDef] of Object.entries(CATEGORY_CATALOG)) {
    const catCfg = config.categories[catId];
    const disabledSet = new Set(catCfg.disabledDomains || []);
    const activeCount = catDef.domains.filter((d) => !disabledSet.has(d)).length;
    const isExpanded = expandedCategories.has(catId);

    const editBtn = el(
      'button',
      { type: 'button', id: `edit-${catId}`, className: 'btn-link' },
      isExpanded ? 'Close' : `${activeCount} of ${catDef.domains.length} sites`
    );
    editBtn.setAttribute('aria-expanded', String(isExpanded));
    editBtn.setAttribute('aria-label', `${isExpanded ? 'Close' : 'Choose'} ${catDef.label} sites`);
    editBtn.addEventListener('click', () => {
      if (isExpanded) expandedCategories.delete(catId);
      else expandedCategories.add(catId);
      keepFocus(renderCategories);
    });

    body.append(
      el(
        'tr',
        {},
        el('th', { scope: 'row' }, catDef.label, el('small', {}, catDef.description)),
        categoryPicker('cat', catId, catCfg, locked, async (opt) => {
          setCategoryMode(config.categories[catId], opt.value);
          await persistConfig();
        }),
        el('td', { className: 'edit' }, editBtn)
      )
    );

    if (isExpanded) {
      const domains = el('div', { className: 'domains' });
      for (const domain of catDef.domains) {
        const included = !disabledSet.has(domain);
        domains.append(
          checkRow({
            id: `domain-${catId}-${domain}`,
            title: domain,
            checked: included,
            disabled: locked && getCategoryMode(catCfg) === 'block' && included,
            onChange: async (checked) => {
              const next = new Set(config.categories[catId].disabledDomains || []);
              if (checked) next.delete(domain);
              else next.add(domain);
              config.categories[catId].disabledDomains = [...next];
              await persistConfig();
            }
          })
        );
      }
      body.append(el('tr', {}, el('td', { colSpan: 3 }, domains)));
    }
  }

  els.categoriesList.replaceChildren(body);
}

function renderSubpaths() {
  const locked = Boolean(modes?.sessionLocked);
  els.subpathList.replaceChildren(
    ...Object.entries(SUBPATH_PRESETS).map(([key, meta]) => {
      const enabled = Boolean(config.subpathRules[key]?.enabled);
      return checkRow({
        id: `subpath-${key}`,
        title: meta.label,
        checked: enabled,
        disabled: locked && enabled,
        onChange: async (checked) => {
          config.subpathRules[key].enabled = checked;
          await persistConfig();
        }
      });
    })
  );
}

function renderCustomRules() {
  const locked = Boolean(modes?.sessionLocked);

  // While locked, only allow adding new 'block' rules (prevent adding Allow/Pause bypasses)
  for (const opt of els.ruleActionSelect.options) {
    if (opt.value !== 'block') {
      opt.disabled = locked;
    }
  }
  if (locked && els.ruleActionSelect.value !== 'block') {
    els.ruleActionSelect.value = 'block';
  }

  const allRules = config.customRules || [];
  els.ruleFilterBar.classList.toggle('hidden', allRules.length === 0);
  for (const b of els.ruleFilterBar.querySelectorAll('button[data-filter]')) {
    b.setAttribute('aria-pressed', String(b.dataset.filter === ruleFilter));
  }

  const rules = allRules.filter((r) => ruleFilter === 'all' || r.action === ruleFilter);
  if (rules.length === 0) {
    const text = allRules.length === 0 ? "You haven't added any sites yet." : 'No sites with this rule.';
    els.customRulesList.replaceChildren(el('tbody', {}, el('tr', {}, el('td', { className: 'muted' }, text))));
    return;
  }

  const body = el('tbody');
  for (const rule of rules) {
    const isLockedBlock = locked && rule.action === 'block';

    const select = el('select', { id: `rule-action-${rule.id}`, disabled: isLockedBlock });
    select.setAttribute('aria-label', `Rule for ${rule.pattern}`);
    fillSelect(
      select,
      [
        { value: 'block', label: 'Block' },
        { value: 'pause', label: 'Wait' },
        { value: 'allow', label: 'Open' }
      ],
      rule.action
    );
    select.addEventListener('change', async () => {
      rule.action = select.value;
      await persistConfig();
    });

    const removeBtn = el(
      'button',
      { type: 'button', id: `rule-remove-${rule.id}`, className: 'btn-link', disabled: isLockedBlock },
      'Remove'
    );
    removeBtn.setAttribute('aria-label', `Remove ${rule.pattern}`);
    removeBtn.addEventListener('click', async () => {
      const next = rules[rules.indexOf(rule) + 1] || rules[rules.indexOf(rule) - 1];
      config.customRules = config.customRules.filter((r) => r.id !== rule.id);
      await persistConfig('Removed');
      (document.getElementById(`rule-remove-${next?.id}`) || els.rulePatternInput).focus();
    });

    body.append(
      el(
        'tr',
        {},
        el('td', { className: 'rule-pattern' }, rule.pattern),
        el('td', { className: 'rule-action' }, select),
        el('td', { className: 'rule-remove' }, removeBtn)
      )
    );
  }
  els.customRulesList.replaceChildren(body);
}

function renderWaiting() {
  const { pause } = config;
  els.optPauseAll.checked = Boolean(pause.pauseAllWebsites);

  els.optEscalating.checked = Boolean(pause.escalatingDelay);
  els.optTopBar.checked = Boolean(pause.showTopProgressBar);
  els.optSkipAuth.checked = Boolean(pause.skipAuthFlows);
  els.optSkipSearch.checked = Boolean(pause.skipSearchEngines);
  els.optSkipLocalhost.checked = Boolean(pause.skipLocalhost);

  els.pauseStyleOptions.replaceChildren(
    ...PAUSE_STYLES.map((st) =>
      checkRow({
        type: 'radio',
        id: `pause-style-${st.id}`,
        name: 'pause-style',
        title: st.title,
        desc: st.desc,
        checked: pause.style === st.id,
        onChange: async () => {
          config.pause.style = st.id;
          await persistConfig();
        }
      })
    )
  );
  fillSelect(els.optPauseDuration, durationOptions(pause.durationSec), pause.durationSec);
  fillSelect(els.optDefaultPass, PASS_OPTIONS, pause.defaultPassMinutes);

  // Preview
  els.previewCue.textContent =
    pause.style === 'breathing' ? `Breathe in (${pause.durationSec})` : `Wait ${pause.durationSec} seconds`;
  els.previewIntentionMock.classList.toggle('hidden', pause.style !== 'intention');
  els.previewShape.classList.toggle('ring', pause.style !== 'breathing');
}

/** Problems and special cases worth pointing out. Returns '' for an ordinary schedule. */
function getScheduleNote(sched) {
  if (!sched.days || sched.days.length === 0) return 'Pick at least one day.';
  if (!sched.applyBlock && !sched.applyPauseAll) return 'Pick what should happen at these times.';
  const s = parseTimeToMinutes(sched.start);
  const e = parseTimeToMinutes(sched.end);
  if (s !== null && e !== null) {
    if (s === e) return 'Runs all day.';
    if (s > e) return 'Ends the next day.';
  }
  return '';
}

function renderSchedule(sched, locked) {
  const id = `sched-${sched.id}`;
  const save = (apply) => async (value) => {
    apply(value);
    await persistConfig();
  };

  const nameInput = el('input', {
    type: 'text',
    id: `${id}-name`,
    className: 'schedule-name',
    maxLength: MAX_SCHEDULE_NAME_LENGTH,
    value: sched.name || 'Schedule'
  });
  nameInput.setAttribute('aria-label', 'Schedule name');
  nameInput.addEventListener('change', () => save((v) => (sched.name = v))(nameInput.value.trim() || 'Schedule'));

  disarmConfirm(`del-sched-${sched.id}`);
  const delBtn = el(
    'button',
    { type: 'button', id: `${id}-delete`, className: 'btn-link', disabled: locked },
    'Delete'
  );
  delBtn.addEventListener('click', async () => {
    if (!requireTwoStepConfirm(delBtn, `del-sched-${sched.id}`, 'Delete', 'Click again to delete')) return;
    config.schedules = config.schedules.filter((s) => s.id !== sched.id);
    await persistConfig('Schedule deleted');
    (document.getElementById(`sched-${config.schedules[0]?.id}-delete`) || els.addScheduleBtn).focus();
  });

  const days = el('div', { className: 'schedule-row' });
  days.setAttribute('role', 'group');
  days.setAttribute('aria-label', 'Days');
  DAY_LABELS.forEach((label, idx) => {
    days.append(
      checkRow({
        id: `${id}-day-${idx}`,
        title: label,
        checked: (sched.days || []).includes(idx),
        disabled: locked,
        onChange: save((checked) => {
          const set = new Set(sched.days || []);
          if (checked) set.add(idx);
          else set.delete(idx);
          sched.days = [...set].sort();
        })
      })
    );
  });

  const timeInput = (key, label, fallback) => {
    const input = el('input', {
      type: 'time',
      id: `${id}-${key}`,
      value: sched[key] || fallback,
      disabled: locked
    });
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => save((v) => (sched[key] = v))(input.value));
    return input;
  };

  const card = el(
    'div',
    { className: 'schedule' },
    el(
      'div',
      { className: 'schedule-row' },
      checkRow({
        id: `${id}-enabled`,
        title: 'On',
        checked: Boolean(sched.enabled),
        disabled: locked && Boolean(sched.enabled),
        onChange: save((checked) => (sched.enabled = checked))
      }),
      nameInput,
      delBtn
    ),
    days,
    el(
      'div',
      { className: 'schedule-row' },
      el(
        'div',
        { className: 'schedule-times' },
        timeInput('start', 'Start time', '09:00'),
        'to',
        timeInput('end', 'End time', '17:00')
      ),
      // Only for schedules from older versions, which could leave this out
      sched.applyBlock
        ? ''
        : checkRow({
            id: `${id}-block`,
            title: 'Turn Still on',
            checked: false,
            disabled: locked,
            onChange: save((checked) => (sched.applyBlock = checked))
          }),
      checkRow({
        id: `${id}-pause`,
        title: 'Also wait before every other website',
        checked: Boolean(sched.applyPauseAll),
        disabled: locked,
        onChange: save((checked) => (sched.applyPauseAll = checked))
      })
    )
  );

  const note = getScheduleNote(sched);
  if (note) card.append(el('div', { className: 'schedule-row muted' }, note));
  return card;
}

function renderBlockingOptions() {
  const locked = Boolean(modes?.sessionLocked);

  els.strictnessOptions.replaceChildren(
    ...STRICTNESS_LEVELS.map((lvl) =>
      checkRow({
        type: 'radio',
        id: `strictness-${lvl.id}`,
        name: 'strictness',
        title: lvl.title,
        desc: lvl.desc,
        checked: config.blocking.strictness === lvl.id,
        disabled: locked,
        onChange: async () => {
          config.blocking.strictness = lvl.id;
          if (lvl.id === 'strict') config.blocking.enabled = config.pause.enabled = true; // It means nothing while off
          await persistConfig();
        }
      })
    )
  );

  if (document.activeElement !== els.optMantra) {
    els.optMantra.value = config.blocking.mantra || '';
  }
  if (document.activeElement !== els.optCustomRedirect) {
    els.optCustomRedirect.value = config.blocking.customRedirectUrl || '';
  }
  els.optTheme.value = config.theme;
}

function renderSchedules() {
  const locked = Boolean(modes?.sessionLocked);
  els.schedulesList.replaceChildren(...(config.schedules || []).map((sched) => renderSchedule(sched, locked)));
}

function renderInsightsTab() {
  const locked = Boolean(modes?.sessionLocked);
  els.importBtn.disabled = locked;
  els.resetDefaultsBtn.disabled = locked;
  els.replayWelcomeBtn.disabled = locked;

  const days = [];
  const now = new Date();
  let totalStopped = 0;
  let totalFocused = 0;
  let totalContinued = 0;
  const domainTotals = {};
  const loggedByDay = getMinutesByDay(workLog);

  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const key = getDayKey(d.getTime());
    const bucket = stats[key] || { resisted: 0, blocked: 0, continued: 0, focusedMinutes: 0, domains: {} };
    const stopped = (bucket.resisted || 0) + (bucket.blocked || 0);
    totalStopped += stopped;
    totalFocused += (loggedByDay[key] || 0) + (bucket.focusedMinutes || 0); // The second is from before the log
    totalContinued += bucket.continued || 0;

    for (const [dom, counts] of Object.entries(bucket.domains || {})) {
      if (!domainTotals[dom]) domainTotals[dom] = { stopped: 0, continued: 0 };
      domainTotals[dom].stopped += (counts.resisted || 0) + (counts.blocked || 0);
      domainTotals[dom].continued += counts.continued || 0;
    }

    days.push({
      label: d.toLocaleDateString(undefined, { weekday: 'short' }),
      stopped
    });
  }

  els.kpiResisted.textContent = String(totalStopped);
  els.kpiTimeSaved.textContent = formatLength(totalStopped * 4);
  els.kpiFocused.textContent = formatLength(totalFocused);
  els.kpiContinued.textContent = String(totalContinued);

  const maxVal = Math.max(1, ...days.map((d) => d.stopped));
  const chartBody = el('tbody');
  for (const day of days) {
    const bar = el('div', { className: 'bar' });
    bar.style.width = `${(day.stopped / maxVal) * 100}%`;
    chartBody.append(
      el('tr', {}, el('th', { scope: 'row' }, day.label), el('td', {}, bar), el('td', {}, String(day.stopped)))
    );
  }
  els.weekChart.replaceChildren(chartBody);

  const sortedDomains = Object.entries(domainTotals)
    .sort((a, b) => b[1].stopped + b[1].continued - (a[1].stopped + a[1].continued))
    .slice(0, 8);

  if (sortedDomains.length === 0) {
    els.topDomainsList.replaceChildren(
      el('tbody', {}, el('tr', {}, el('td', { className: 'muted' }, 'Nothing yet.')))
    );
    return;
  }

  const head = el(
    'thead',
    {},
    el(
      'tr',
      {},
      el('th', { scope: 'col' }, 'Site'),
      el('th', { scope: 'col' }, 'Stopped'),
      el('th', { scope: 'col' }, 'Continued')
    )
  );
  const body = el('tbody');
  for (const [dom, counts] of sortedDomains) {
    body.append(
      el(
        'tr',
        {},
        el('td', { className: 'rule-pattern' }, dom),
        el('td', {}, String(counts.stopped)),
        el('td', {}, String(counts.continued))
      )
    );
  }
  els.topDomainsList.replaceChildren(head, body);
}

function getLoggedTypes() {
  return [...new Set([...config.work.types, ...workLog.map((e) => e.type)])];
}

function daysAgoKey(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return getDayKey(d.getTime());
}

function renderGoal() {
  const { goalMinutes } = config.work;
  const goals = [...new Set([...GOAL_OPTIONS, goalMinutes])].sort((a, b) => a - b);
  fillSelect(
    els.goalSelect,
    goals.map((min) => ({ value: min, label: min === 0 ? 'No goal' : formatLength(min) })),
    goalMinutes
  );
  const byDay = getMinutesByDay(workLog);
  const today = byDay[getDayKey()] || 0;
  const streak = getStreak(byDay, goalMinutes);
  els.goalStatus.classList.toggle('hidden', goalMinutes === 0);
  let text;
  if (today >= goalMinutes) {
    text = `Goal met, ${formatLength(today)} today.`;
    if (streak > 1) text += ` ${streak} days in a row.`;
  } else {
    text = `${formatLength(today)} of ${formatLength(goalMinutes)} today.`;
    if (streak > 1) text += ` You met it ${streak} days in a row before today.`;
  }
  if (els.goalStatus.textContent !== text) els.goalStatus.textContent = text; // Read aloud when it changes
}

function renderWorkTotals() {
  const todayKey = getDayKey();
  const weekKey = daysAgoKey(6);
  const totals = new Map();
  for (const entry of workLog) {
    const day = getDayKey(entry.startedAt);
    if (day < weekKey) continue;
    const row = totals.get(entry.type) || { today: 0, week: 0 };
    const minutes = getEntryMinutes(entry);
    row.week += minutes;
    if (day === todayKey) row.today += minutes;
    totals.set(entry.type, row);
  }
  const rows = [...totals].filter(([, t]) => t.week > 0).sort((a, b) => b[1].week - a[1].week);
  if (rows.length === 0) {
    els.workTotals.replaceChildren(
      el('tbody', {}, el('tr', {}, el('td', { className: 'muted' }, 'Nothing in the last 7 days.')))
    );
    return;
  }

  const most = rows[0][1].week;
  const head = ['Type', 'Today', 'Last 7 days'].map((text) => el('th', { scope: 'col' }, text));
  const body = rows.map(([type, { today, week }]) => {
    const bar = el('div', { className: 'bar bar-thin' });
    bar.style.width = `${(week / most) * 100}%`;
    return el('tr', {}, el('td', {}, type, bar), el('td', {}, formatLength(today)), el('td', {}, formatLength(week)));
  });
  const sum = (key) => formatLength(rows.reduce((total, [, t]) => total + t[key], 0));
  if (rows.length > 1) {
    body.push(el('tr', {}, el('td', {}, 'Total'), el('td', {}, sum('today')), el('td', {}, sum('week'))));
  }
  els.workTotals.replaceChildren(el('thead', {}, el('tr', {}, ...head)), el('tbody', {}, ...body));
}

function getShownWork() {
  const type = els.logTypeFilter.value;
  const days = Number(els.logPeriodFilter.value);
  const since = days > 0 ? daysAgoKey(days - 1) : '';
  return workLog.filter((e) => (!type || e.type === type) && getDayKey(e.startedAt) >= since);
}

function renderWorkEntries() {
  const entries = getShownWork();
  const byDay = Map.groupBy(entries.slice(0, workShown), (e) => getDayKey(e.startedAt));
  const dayTotals = getMinutesByDay(entries);

  const tables = [...byDay].map(([day, items]) => {
    const date = new Date(items[0].startedAt).toLocaleDateString(undefined, {
      weekday: 'long',
      day: 'numeric',
      month: 'long'
    });
    const rows = items.map((entry) => {
      const running = entry.status === 'running';
      const text = [entry.note, entry.result && `Got done: ${entry.result}`, entry.status === 'stopped' && 'Stopped early'];
      const editBtn = el('button', { type: 'button', id: `work-${entry.id}`, className: 'btn-link' }, 'Edit');
      editBtn.setAttribute('aria-label', `Edit ${entry.type} at ${formatClock(entry.startedAt)}`);
      editBtn.addEventListener('click', () => openWorkForm(entry));
      return el(
        'tr',
        {},
        el('td', { className: 'work-time' }, `${formatClock(entry.startedAt)} to ${running ? 'now' : formatClock(entry.endedAt)}`),
        el('td', { className: 'rule-pattern' }, entry.type, ...text.filter(Boolean).map((t) => el('small', {}, t))),
        el('td', { className: 'work-minutes' }, formatLength(getEntryMinutes(entry))),
        el('td', { className: 'work-edit' }, running ? '' : editBtn)
      );
    });
    return el(
      'table',
      { className: 'table work-day' },
      el('caption', {}, date, el('span', {}, formatLength(dayTotals[day]))),
      el('tbody', {}, ...rows)
    );
  });

  els.workEntries.replaceChildren(
    ...(tables.length > 0
      ? tables
      : [el('p', { className: 'muted' }, workLog.length === 0 ? 'Your first session will show up here.' : 'No sessions match these filters.')])
  );
  els.moreWorkBtn.classList.toggle('hidden', entries.length <= workShown);
}

function renderWorkTypes() {
  const { types } = config.work;
  // Rebuilding would drop a half-typed name, or a click that is on its way to a button
  if (els.workTypes.dataset.types === JSON.stringify(types)) return;
  els.workTypes.dataset.types = JSON.stringify(types);

  const rows = types.map((name, index) => {
    let type = name;
    const input = el('input', { type: 'text', id: `work-type-${index}`, maxLength: MAX_TYPE_LENGTH, value: type });
    input.setAttribute('aria-describedby', 'typeError');
    input.addEventListener('input', () => els.typeError.classList.add('hidden'));
    input.addEventListener('change', async () => {
      const from = type;
      const to = input.value.trim().replace(/\s+/g, ' ');
      if (to === from) return;
      if (!to) {
        input.value = from;
        return;
      }
      if (to.toLowerCase() !== from.toLowerCase() && hasWorkType(to)) {
        showError(els.typeError, `You already have ${to}. Pick another name.`);
        return;
      }
      setName(to);
      const res = await sendMsg({ type: 'RENAME_WORK_TYPE', from, to });
      if (res?.ok) config = res.config;
      else setName(from);
      showToast(res?.ok ? 'Renamed' : res?.error || 'Could not rename it');
    });
    const removeBtn = el(
      'button',
      { type: 'button', id: `work-type-remove-${index}`, className: 'btn-link', disabled: types.length === 1 },
      'Remove'
    );
    /** Updates this row in place, and what it was drawn from, so it isn't rebuilt. */
    function setName(next) {
      const drawn = JSON.parse(els.workTypes.dataset.types);
      els.workTypes.dataset.types = JSON.stringify(drawn.map((t) => (t === type ? next : t)));
      type = next;
      input.value = next;
      input.setAttribute('aria-label', `Rename ${next}`);
      removeBtn.setAttribute('aria-label', `Remove ${next}`);
    }
    setName(type);
    removeBtn.addEventListener('click', async () => {
      els.typeError.classList.add('hidden');
      const others = config.work.types.filter((t) => t !== type);
      if (others.length === 0) return; // Another window removed the rest
      config.work.types = others;
      await persistConfig('Removed');
      els.newTypeInput.focus();
    });
    return el('tr', {}, el('td', {}, input), el('td', { className: 'rule-remove' }, removeBtn));
  });
  els.workTypes.replaceChildren(el('tbody', {}, ...rows));
}

function hasWorkType(name) {
  return config.work.types.some((t) => t.toLowerCase() === name.toLowerCase());
}

function renderLogTab() {
  if (!config) return;
  const chosen = els.logTypeFilter.value;
  const types = getLoggedTypes();
  fillSelect(
    els.logTypeFilter,
    [{ value: '', label: 'All types' }, ...types.map((t) => ({ value: t, label: t }))],
    types.includes(chosen) ? chosen : ''
  );
  renderGoal();
  renderWorkTotals();
  renderWorkEntries();
  renderWorkTypes();
}

/** Opens the form for an entry, or empty for new work that ended about now. */
function openWorkForm(entry = null) {
  editingWork = entry;
  workFormId = entry?.id ?? `work-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const minutes = entry?.minutes ?? 30;
  const start = new Date(entry?.startedAt ?? Date.now() - minutes * 60_000);
  els.workFormTitle.textContent = entry ? 'Edit work' : 'Add past work';
  els.workDate.value = getDayKey(start.getTime());
  els.workDate.max = getDayKey();
  els.workStart.value = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
  workFormStart = `${els.workDate.value}T${els.workStart.value}`;
  els.workMinutes.value = minutes;
  const type = entry?.type ?? config.work.types[0];
  fillSelect(els.workType, getLoggedTypes().map((t) => ({ value: t, label: t })), type);
  els.workNote.value = entry?.note ?? '';
  els.workResult.value = entry?.result ?? '';
  els.workError.classList.add('hidden');
  disarmConfirm('delete-work');
  els.deleteWorkBtn.textContent = 'Delete';
  els.deleteWorkBtn.classList.remove('confirm-armed');
  els.deleteWorkBtn.classList.toggle('hidden', !entry);
  els.workForm.classList.remove('hidden');
  els.workForm.scrollIntoView({ block: 'nearest' });
  (entry ? els.workResult : els.workDate).focus();
}

/** Makes sure an entry that was just saved can be seen, whatever the filters were. */
function showWorkEntry(id) {
  if (!getShownWork().some((e) => e.id === id)) {
    els.logTypeFilter.value = '';
    els.logPeriodFilter.value = '0';
  }
  workShown = Math.max(workShown, getShownWork().findIndex((e) => e.id === id) + 1);
  renderLogTab();
}

function closeWorkForm() {
  const back = editingWork && document.getElementById(`work-${editingWork.id}`);
  editingWork = null;
  els.workForm.classList.add('hidden');
  (back || els.addWorkBtn).focus();
}

/** Lists are rebuilt on every change, so put keyboard focus back on the same control afterwards. */
function keepFocus(renderFn) {
  const id = document.activeElement?.id;
  renderFn();
  if (id && document.activeElement?.id !== id) document.getElementById(id)?.focus();
}

function renderAll() {
  if (!config) return;
  applyTheme(config.theme);
  els.lockedBanner.classList.toggle('hidden', !modes?.sessionLocked);
  keepFocus(() => {
    renderCategories();
    renderSubpaths();
    renderCustomRules();
    renderPower();
    renderWaiting();
    renderBlockingOptions();
    renderSchedules();
    renderLogTab();
    renderInsightsTab();
  });
}

// Event Wiring
const tabs = [...document.querySelectorAll('.tab')];
for (const [index, btn] of tabs.entries()) {
  btn.addEventListener('click', () => {
    setActiveTab(btn.dataset.tab);
    window.location.hash = btn.dataset.tab;
  });
  btn.addEventListener('keydown', (e) => {
    const last = tabs.length - 1;
    const target = {
      ArrowDown: index === last ? 0 : index + 1,
      ArrowUp: index === 0 ? last : index - 1,
      Home: 0,
      End: last
    }[e.key];
    if (target === undefined) return;
    e.preventDefault();
    tabs[target].focus();
    tabs[target].click();
  });
}

window.addEventListener('hashchange', () => {
  const hash = window.location.hash.replace(/^#/, '');
  if (hash === 'welcome') {
    showWelcome(true);
  } else {
    showWelcome(false);
    openHash(hash);
    renderAll();
  }
});

els.welcomeAddBtn.addEventListener('click', addWelcomeSite);
els.welcomeSiteInput.addEventListener('input', () => els.welcomeError.classList.add('hidden'));
els.welcomeStart.addEventListener('change', () => (welcomeDraft.start = els.welcomeStart.value));
els.welcomeEnd.addEventListener('change', () => (welcomeDraft.end = els.welcomeEnd.value));
els.welcomeBackBtn.addEventListener('click', () => showWelcomeStep(welcomeStep - 1));

els.welcomeForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (welcomeStep > WELCOME_STEPS) {
    await sendMsg({ type: 'CLOSE_CURRENT_TAB' });
    return;
  }
  if (welcomeStep === 1) {
    // Enter in the box adds the site. The button also goes on, so a typed site is never lost.
    const isAdding = document.activeElement === els.welcomeSiteInput && els.welcomeSiteInput.value.trim();
    if (!addWelcomeSite() || isAdding) return;
  }
  const problem = getWelcomeProblem();
  if (problem) {
    showError(els.welcomeError, problem);
    return;
  }
  if (welcomeStep === WELCOME_STEPS) {
    applyWelcomeDraft();
    if (!(await persistConfig())) return;
  }
  showWelcomeStep(welcomeStep + 1);
});

els.welcomeSettingsBtn.addEventListener('click', () => {
  window.location.hash = 'sites';
});

els.powerBtn.addEventListener('click', async () => {
  const { on } = describePower(config, modes);
  if (on && modes.neverOpen) {
    openHash('strictness');
    showToast('Pick another option here first');
    return;
  }
  if (on && config.blocking.strictness === 'friction') {
    showToast('Click the Still icon in the toolbar to turn it off');
    return;
  }
  const res = await sendMsg({ type: 'SET_POWER', on: !on });
  if (!res?.ok) showToast(res?.error || 'Something went wrong. Please try again.');
  await refreshStateFromBackground();
});

els.replayWelcomeBtn.addEventListener('click', () => {
  if (modes?.sessionLocked) {
    showToast("You can't do this until the focus timer ends");
    return;
  }
  showWelcome(true);
});

els.goalSelect.addEventListener('change', async () => {
  config.work.goalMinutes = Number(els.goalSelect.value);
  await persistConfig();
});

for (const filter of [els.logTypeFilter, els.logPeriodFilter]) {
  filter.addEventListener('change', () => {
    workShown = 50;
    renderWorkEntries();
  });
}

els.moreWorkBtn.addEventListener('click', () => {
  workShown += 100;
  renderWorkEntries();
});

els.addWorkBtn.addEventListener('click', () => openWorkForm());
els.cancelWorkBtn.addEventListener('click', closeWorkForm);

els.workForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const start = `${els.workDate.value}T${els.workStart.value}`;
  // Keep the real start unless it was changed: the form has no seconds, and when clocks go back
  // the same time comes twice
  const startedAt = editingWork && start === workFormStart ? editingWork.startedAt : new Date(start).getTime();
  const minutes = Number(els.workMinutes.value);
  const breakMs = editingWork ? editingWork.endedAt - editingWork.startedAt - editingWork.minutes * 60_000 : 0;
  const endedAt = startedAt + minutes * 60_000 + Math.max(0, breakMs);
  if (endedAt > Date.now() + 60_000) {
    showError(els.workError, 'That ends in the future. Check the start time and minutes.');
    return;
  }
  const values = {
    startedAt,
    endedAt,
    minutes,
    type: els.workType.value,
    note: els.workNote.value,
    result: els.workResult.value
  };
  // For an edit, only what changed: the popup may have added a result since the form opened
  const changes = Object.entries(values).filter(([key, value]) => value !== editingWork?.[key]);
  const id = workFormId;
  const res = await sendMsg({ type: 'SAVE_WORK', entry: { ...Object.fromEntries(changes), id } });
  if (!res?.ok) {
    showError(els.workError, res?.error || "Couldn't save it. Please try again.");
    return;
  }
  workLog = await getWorkLog();
  showWorkEntry(id);
  closeWorkForm();
  showToast('Saved');
});

els.deleteWorkBtn.addEventListener('click', async () => {
  if (!requireTwoStepConfirm(els.deleteWorkBtn, 'delete-work', 'Delete', 'Click again to delete')) return;
  const res = await sendMsg({ type: 'DELETE_WORK', id: editingWork.id });
  if (!res?.ok) {
    showError(els.workError, res?.error || "Couldn't delete it. Please try again.");
    return;
  }
  closeWorkForm();
  showToast('Deleted');
});

els.downloadCsvBtn.addEventListener('click', () => {
  // The first character tells Excel the file is UTF-8
  downloadFile(`\uFEFF${toCsv(getShownWork())}`, 'text/csv', `still-work-log-${getDayKey()}.csv`);
  showToast('Downloaded what is shown here');
});

els.addTypeForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = els.newTypeInput.value.trim();
  if (!name) return;
  if (hasWorkType(name)) {
    showError(els.typeError, `You already have ${name}.`);
    return;
  }
  if (config.work.types.length >= MAX_WORK_TYPES) {
    showError(els.typeError, `You can have up to ${MAX_WORK_TYPES} types. Remove one first.`);
    return;
  }
  config.work.types.push(name);
  els.newTypeInput.value = '';
  await persistConfig(`Added ${name}`);
});

els.newTypeInput.addEventListener('input', () => els.typeError.classList.add('hidden'));

els.rulePatternInput.addEventListener('input', () => {
  els.ruleError.classList.add('hidden');
});

els.addRuleForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.ruleError.classList.add('hidden');
  const pattern = normalizePattern(els.rulePatternInput.value);
  if (!pattern) {
    els.ruleError.textContent = 'Enter a website address, like reddit.com or youtube.com/shorts.';
    els.ruleError.classList.remove('hidden');
    return;
  }

  const action = els.ruleActionSelect.value;
  const otherRules = (config.customRules || []).filter((r) => r.pattern !== pattern);
  if (otherRules.length >= MAX_CUSTOM_RULES) {
    els.ruleError.textContent = `You can add up to ${MAX_CUSTOM_RULES} sites. Remove one first.`;
    els.ruleError.classList.remove('hidden');
    return;
  }
  config.customRules = otherRules;
  config.customRules.unshift({
    id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    pattern,
    action
  });

  // Ensure the newly added rule is visible if a different filter was active
  if (ruleFilter !== 'all' && ruleFilter !== action) {
    ruleFilter = 'all';
  }

  els.rulePatternInput.value = '';
  await persistConfig(`Added ${pattern}`);
});

els.ruleFilterBar.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-filter]');
  if (!btn) return;
  ruleFilter = btn.dataset.filter;
  renderCustomRules();
});

els.optPauseAll.addEventListener('change', async () => {
  config.pause.pauseAllWebsites = els.optPauseAll.checked;
  await persistConfig();
});

els.optPauseDuration.addEventListener('change', async () => {
  config.pause.durationSec = Number(els.optPauseDuration.value);
  await persistConfig();
});

els.optDefaultPass.addEventListener('change', async () => {
  config.pause.defaultPassMinutes = Number(els.optDefaultPass.value);
  await persistConfig();
});

els.optEscalating.addEventListener('change', async () => {
  config.pause.escalatingDelay = els.optEscalating.checked;
  await persistConfig();
});

els.optTopBar.addEventListener('change', async () => {
  config.pause.showTopProgressBar = els.optTopBar.checked;
  await persistConfig();
});

els.optSkipAuth.addEventListener('change', async () => {
  config.pause.skipAuthFlows = els.optSkipAuth.checked;
  await persistConfig();
});

els.optSkipSearch.addEventListener('change', async () => {
  config.pause.skipSearchEngines = els.optSkipSearch.checked;
  await persistConfig();
});

els.optSkipLocalhost.addEventListener('change', async () => {
  config.pause.skipLocalhost = els.optSkipLocalhost.checked;
  await persistConfig();
});

els.optMantra.addEventListener('change', async () => {
  config.blocking.mantra = els.optMantra.value.trim() || DEFAULT_MESSAGE;
  await persistConfig();
});

els.optCustomRedirect.addEventListener('input', () => {
  els.redirectError.classList.add('hidden');
});

els.optCustomRedirect.addEventListener('change', async () => {
  els.redirectError.classList.add('hidden');
  let raw = els.optCustomRedirect.value.trim();

  if (!raw) {
    config.blocking.customRedirectUrl = '';
    await persistConfig('Saved');
    return;
  }

  if (!/^https?:\/\//i.test(raw)) {
    raw = `https://${raw}`;
  }

  let parsed;
  try {
    parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Invalid protocol');
    }
    if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') {
      throw new Error('Invalid host');
    }
  } catch {
    els.redirectError.textContent = 'Enter a full web address, like https://example.com.';
    els.redirectError.classList.remove('hidden');
    return;
  }

  // Prevent infinite redirect loops by rejecting URLs currently matched by a block rule
  const checkEval = evaluateUrl(parsed.href, config, {}, Date.now());
  if (checkEval.decision === 'block') {
    els.redirectError.textContent = 'That page is blocked too. Pick one that isn\'t.';
    els.redirectError.classList.remove('hidden');
    return;
  }

  config.blocking.customRedirectUrl = parsed.href;
  els.optCustomRedirect.value = parsed.href;
  await persistConfig('Saved');
});

els.optTheme.addEventListener('change', async () => {
  config.theme = els.optTheme.value;
  await persistConfig();
});

els.addScheduleBtn.addEventListener('click', async () => {
  config.schedules = config.schedules || [];
  config.schedules.push({
    id: `sched-${Date.now()}`,
    name: 'New time',
    enabled: true,
    days: [1, 2, 3, 4, 5],
    start: '09:00',
    end: '17:00',
    applyBlock: true,
    applyPauseAll: false
  });
  await persistConfig('Added');
});

function downloadFile(text, type, name) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

els.exportBtn.addEventListener('click', () => {
  const backup = JSON.stringify({ ...config, stats, workLog }, null, 2);
  downloadFile(backup, 'application/json', `still-focus-backup-${getDayKey()}.json`);
  showToast('Backup exported');
});

els.importBtn.addEventListener('click', () => {
  if (modes?.sessionLocked) {
    showToast("You can't do this until the focus timer ends");
    return;
  }
  els.importInput.click();
});

els.importInput.addEventListener('change', async () => {
  const file = els.importInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    // Validate that the JSON actually looks like a Still backup before overwriting user settings
    const isBackup = ['blocking', 'pause', 'categories'].every((key) => parsed?.[key] && typeof parsed[key] === 'object');
    if (!isBackup) {
      showToast("That file isn't a Still backup");
      return;
    }

    // Backups from before the work log only hold settings, so keep the types and goal set here
    config = mergeConfig({ ...parsed, work: parsed.work ?? config.work, study: parsed.study ?? config.study });
    if (!(await persistConfig('Settings imported'))) return;
    await Promise.all([clearStudyDraft(), clearResultDraft()]); // They would hide the imported plan
    if (parsed.workLog || parsed.stats) {
      const res = await sendMsg({ type: 'IMPORT_HISTORY', workLog: parsed.workLog, stats: parsed.stats });
      showToast(res?.ok ? 'Backup imported' : "Settings imported, but the stats and work log weren't");
    }
  } catch {
    showToast("Couldn't read that file");
  } finally {
    els.importInput.value = '';
  }
});

els.clearStatsBtn.addEventListener('click', async () => {
  if (!requireTwoStepConfirm(els.clearStatsBtn, 'clear-stats', 'Clear stats', 'Click again to clear stats')) {
    return;
  }
  const res = await sendMsg({ type: 'CLEAR_STATS' });
  if (!res?.ok) {
    showToast(res?.error || "Couldn't clear the stats");
    return;
  }
  stats = {};
  renderInsightsTab();
  showToast('Stats cleared');
});

els.clearLogBtn.addEventListener('click', async () => {
  if (!requireTwoStepConfirm(els.clearLogBtn, 'clear-log', 'Delete work log', 'Click again to delete it all')) return;
  const res = await sendMsg({ type: 'DELETE_WORK', all: true });
  showToast(res?.ok ? 'Work log deleted' : res?.error || "Couldn't delete the work log");
});

els.resetDefaultsBtn.addEventListener('click', async () => {
  if (modes?.sessionLocked) {
    showToast("You can't do this until the focus timer ends");
    return;
  }
  if (!requireTwoStepConfirm(els.resetDefaultsBtn, 'reset-defaults', 'Reset all settings', 'Click again to reset')) {
    return;
  }
  config = createDefaultConfig();
  config.onboarded = true;
  if (await persistConfig('Settings reset')) await Promise.all([clearStudyDraft(), clearResultDraft()]);
});

// Keep Options live-synced when changes happen in Popup or background alarms
chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== 'local' || !config) return;
  if (changes.workLog) {
    workLog = changes.workLog.newValue || [];
    keepFocus(renderLogTab);
    renderInsightsTab();
  }
  if (changes.stats) {
    // Changes with every visit, so redraw only this tab
    stats = changes.stats.newValue || {};
    renderInsightsTab();
  }
  // Our own saves are drawn when the reply arrives
  if (changes.config && JSON.stringify(mergeConfig(changes.config.newValue)) !== JSON.stringify(config)) {
    await refreshStateFromBackground();
  }
});

/** The minutes of a running session come from the clock, so nothing else tells this page to redraw. */
function updateRunningWork() {
  if (document.hidden || activeTab !== 'log' || !workLog.some((e) => e.status === 'running')) return;
  renderGoal();
  renderWorkTotals();
  keepFocus(renderWorkEntries);
}
setInterval(updateRunningWork, 60_000);
document.addEventListener('visibilitychange', updateRunningWork);

/** A schedule, a break or a timer's end changes whether Still is on without changing the settings. */
setInterval(() => {
  if (!config || document.hidden) return;
  modes = getEffectiveModes(config);
  renderPower();
}, 5000);

/** Shortcuts can be changed or removed in Chrome, so show the real ones. */
async function renderShortcuts() {
  const commands = await chrome.commands.getAll();
  const getKeys = (name) => commands.find((c) => c.name === name)?.shortcut || 'Not set';
  els.blockingShortcut.textContent = getKeys('toggle-blocking');
  els.pauseShortcut.textContent = getKeys('toggle-pause-all');
}

async function init() {
  const [stateRes, allStats, log] = await Promise.all([
    sendMsg({ type: 'GET_STATE' }),
    getStats(),
    getWorkLog()
  ]);

  if (!stateRes?.ok) return;
  config = stateRes.config;
  modes = stateRes.modes;
  stats = allStats;
  workLog = log;

  const hash = window.location.hash.replace(/^#/, '');
  if ((hash === 'welcome' || !config.onboarded) && !modes?.sessionLocked) {
    applyTheme(config.theme);
    showWelcome(true);
  } else {
    showWelcome(false);
    openHash(hash);
    renderAll();
  }
  document.body.classList.remove('loading');
  await renderShortcuts();
}

document.addEventListener('DOMContentLoaded', init);
