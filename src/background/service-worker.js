/**
 * Still — Manifest V3 Background Service Worker
 *
 * Strictly stateless: all durable state lives in chrome.storage.local,
 * ephemeral passes live in chrome.storage.session, and timers use chrome.alarms.
 *
 * Security & Concurrency:
 * - Every runtime message validates sender.id and separates trusted extension
 *   pages (popup/options/blocked) from untrusted web content scripts.
 * - DNR dynamic & session rule syncs are strictly serialized & coalesced so
 *   concurrent updates never race or collide on rule IDs.
 */

import {
  CATEGORY_CATALOG,
  MAX_CUSTOM_RULES,
  MAX_TYPE_LENGTH,
  MINDFUL_PROMPTS,
  cleanText,
  createIdleSession,
  mergeConfig,
  sanitizeStudyPlan
} from '../shared/defaults.js';
import { compileDynamicRules, compileSessionPassRules } from '../shared/dnr-compiler.js';
import {
  evaluateUrl,
  findMatchedRule,
  getActiveRules,
  getBlockedPageTarget,
  getSiteRuleState,
  normalizePattern,
  overlapsBlockedSite,
  parseTargetUrl
} from '../shared/matcher.js';
import {
  EARLY_SKEW_MS,
  computeSessionEnd,
  getEffectiveModes,
  getScheduleChange,
  getSessionPhase,
  getTurnOnTime
} from '../shared/schedule.js';
import {
  RejectedChange,
  clearResultDraft,
  clearStats,
  clearStudyDraft,
  clearTabVisitPass,
  getConfig,
  getDrafts,
  getLastModes,
  getSessionState,
  getTodayStats,
  grantDomainPass,
  grantTabVisitPass,
  importStats,
  initializeConfigIfMissing,
  logSessionEnd,
  logSessionStart,
  popSavedTabMuteState,
  recordHourlyVisit,
  recordStatEvent,
  revokeAllBlockPasses,
  saveStudyDraft,
  setLastModes,
  setSavedTabMuteState,
  updateConfig,
  updateWorkLog
} from '../shared/storage.js';
import { sanitizeEntry, sanitizeLog } from '../shared/worklog.js';

const TICK_ALARM = 'still-tick';
const SESSION_END_ALARM = 'still-session-end';
const SESSION_PHASE_ALARM = 'still-session-phase';
const SNOOZE_END_ALARM = 'still-snooze-end';
const PASS_EXPIRE_PREFIX = 'still-pass-expire:';
const TAB_REPLY_MS = 500;

function getBlockedPageUrl(targetUrl = '') {
  const base = chrome.runtime.getURL('src/blocked/blocked.html');
  if (!targetUrl) return base;
  return `${base}?target=${encodeURIComponent(targetUrl)}`;
}

function isTrustedExtensionPage(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const extOrigin = chrome.runtime.getURL('');
  const isTopFrame = sender.frameId === undefined || sender.frameId === 0;
  return Boolean(sender.url && sender.url.startsWith(extOrigin) && isTopFrame);
}

function isBlockedPageSender(sender) {
  if (!isTrustedExtensionPage(sender)) return false;
  return sender.url.startsWith(chrome.runtime.getURL('src/blocked/blocked.html'));
}

async function ensureTickerAlarm() {
  const existing = await chrome.alarms.get(TICK_ALARM);
  if (!existing) {
    await chrome.alarms.create(TICK_ALARM, { periodInMinutes: 1 });
  }
}

/** Sets the alarms that end the session and switch between its focus parts and breaks. */
async function scheduleSessionAlarms(session, nowMs = Date.now()) {
  const phase = getSessionPhase(session, nowMs);
  if (!phase) {
    await chrome.alarms.clear(SESSION_END_ALARM);
    await chrome.alarms.clear(SESSION_PHASE_ALARM);
    return;
  }
  await chrome.alarms.create(SESSION_END_ALARM, { when: session.endsAt });
  if (phase.phaseEndsAt < session.endsAt) {
    await chrome.alarms.create(SESSION_PHASE_ALARM, { when: phase.phaseEndsAt });
  } else {
    await chrome.alarms.clear(SESSION_PHASE_ALARM);
  }
}

async function notify(title, message) {
  try {
    // One id, so each notification replaces the last instead of piling up
    await chrome.notifications.create('still-session', {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title,
      message
    });
  } catch (err) {
    console.error('[Still] notification error:', err);
  }
}

async function notifyPhase(session, modes) {
  const { phase } = modes;
  if (!phase) return;
  if (phase.onBreak) {
    const mins = Math.max(1, Math.round((phase.phaseEndsAt - Date.now()) / 60000));
    await notify(
      `Break: ${mins} min`,
      modes.breakOpensSites ? 'Blocked sites are open until it ends.' : 'Blocked sites stay blocked.'
    );
  } else {
    const stayedShut = session.strict || modes.neverOpen;
    await notify(
      `Focus ${phase.part} of ${phase.parts}`,
      stayedShut ? 'The break is over.' : 'The break is over. Sites are blocked again.'
    );
  }
}

/** Chrome returns rules with their keys in another order, so compare them sorted. */
function toComparable(value) {
  if (Array.isArray(value)) return value.map(toComparable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, toComparable(value[key])]));
}

function rulesEqual(a, b) {
  return JSON.stringify(toComparable(a)) === JSON.stringify(toComparable(b));
}

const regexSupport = new Map(); // Only a cache: safe to lose when the worker restarts

async function findUnsupportedRegexes(rules) {
  const unsupported = new Set();
  for (const { condition } of rules) {
    const regex = condition.regexFilter;
    if (!regex) continue;
    if (!regexSupport.has(regex)) {
      const { isSupported } = await chrome.declarativeNetRequest.isRegexSupported({
        regex,
        isCaseSensitive: false
      });
      regexSupport.set(regex, isSupported);
    }
    if (!regexSupport.get(regex)) unsupported.add(regex);
  }
  return unsupported;
}

async function writeRules() {
  const nowMs = Date.now();
  const [config, sessionState, currentDynamic, currentSession] = await Promise.all([
    getConfig(),
    getSessionState(nowMs),
    chrome.declarativeNetRequest.getDynamicRules(),
    chrome.declarativeNetRequest.getSessionRules()
  ]);

  const blockedBase = chrome.runtime.getURL('src/blocked/blocked.html');
  let dynamicRules = compileDynamicRules(config, blockedBase, nowMs);
  const unsupported = await findUnsupportedRegexes(dynamicRules);
  if (unsupported.size > 0) {
    dynamicRules = compileDynamicRules(config, blockedBase, nowMs, unsupported);
  }
  if (!rulesEqual(currentDynamic, dynamicRules)) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: currentDynamic.map((r) => r.id),
      addRules: dynamicRules
    });
  }

  const { passesDisabled } = getEffectiveModes(config, nowMs);
  const passRules = compileSessionPassRules(sessionState.passes, nowMs, passesDisabled);
  if (!rulesEqual(currentSession, passRules)) {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: currentSession.map((r) => r.id),
      addRules: passRules
    });
  }
}

let activeSync = Promise.resolve();
let queuedSync = null;

/** Brings Chrome's rules in line with the config. Runs one at a time and never rejects. */
function syncRules() {
  // A sync that hasn't started yet will read the newest config, so later callers can share it
  queuedSync ??= runSyncAfter(activeSync);
  return queuedSync;
}

async function runSyncAfter(previous) {
  await previous;
  activeSync = queuedSync;
  queuedSync = null;
  try {
    await writeRules();
  } catch (err) {
    // Callers still sweep open tabs, and the next minute tick tries again
    console.error('[Still] rule sync error:', err);
  }
}

async function updateBadge(config, nowMs = Date.now()) {
  const modes = getEffectiveModes(config, nowMs);

  if (modes.snoozed && getTurnOnTime(config, nowMs) === config.snoozeUntil) {
    const mins = Math.max(1, Math.ceil(modes.snoozeRemainingMs / 60000));
    const left = mins < 100 ? `${mins}m` : `${Math.round(mins / 60)}h`; // The badge has room for four characters
    await chrome.action.setBadgeText({ text: left });
    await chrome.action.setBadgeBackgroundColor({ color: '#5c625e' });
    await chrome.action.setTitle({ title: `Still is off, back on in ${left}` });
    return;
  }

  if (modes.activeSession) {
    const { onBreak, part, parts, phaseEndsAt } = modes.phase;
    const mins = Math.max(1, Math.ceil((phaseEndsAt - nowMs) / 60000));
    const name = onBreak ? 'break' : parts > 1 ? `focus ${part} of ${parts}` : 'focus timer';
    const suffix = modes.sessionStrict ? ' (strict)' : modes.sessionLocked ? ' (locked)' : '';
    await chrome.action.setBadgeText({ text: `${mins}m` });
    await chrome.action.setBadgeBackgroundColor({ color: onBreak ? '#1d7a50' : '#ffc91f' });
    await chrome.action.setTitle({ title: `Still: ${name}, ${mins} min left${suffix}` });
    return;
  }

  if (modes.blockingActive || modes.pauseActive) {
    await chrome.action.setBadgeText({ text: 'ON' });
    await chrome.action.setBadgeBackgroundColor({ color: '#ffc91f' });
    await chrome.action.setTitle({ title: 'Still is on' });
    return;
  }

  await chrome.action.setBadgeText({ text: '' });
  await chrome.action.setTitle({ title: 'Still is off' });
}

/** Messages a tab, but gives up on one that can't answer, such as a tab showing an alert. */
async function sendToTab(tabId, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Tab did not answer')), TAB_REPLY_MS);
  });
  try {
    await Promise.race([chrome.tabs.sendMessage(tabId, message), timeout]);
    return true;
  } catch {
    return false; // No content script there, or no answer
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Redirects a tab to blocked.html. The content script does it when it can, with
 * location.replace, so "Go back" never bounces back into the blocked page.
 */
async function redirectTabToBlocked(tabId, targetUrl) {
  const blockedPageUrl = getBlockedPageUrl(targetUrl);
  if (await sendToTab(tabId, { type: 'STILL_REDIRECT_BLOCKED', blockedPageUrl })) return;
  try {
    await chrome.tabs.update(tabId, { url: blockedPageUrl });
  } catch {
    // Tab may have closed mid-sweep
  }
}

async function broadcastStateChanged() {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.all(tabs.map((tab) => sendToTab(tab.id, { type: 'STILL_STATE_CHANGED' })));
}

/** Redirects any open tab that is blocked right now. */
async function sweepOpenTabsForBlocking(nowMs = Date.now()) {
  const [config, sessionState] = await Promise.all([getConfig(), getSessionState(nowMs)]);
  if (!getEffectiveModes(config, nowMs).blockingActive) return;

  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.all(
    tabs
      .filter((tab) => evaluateUrl(tab.url, config, sessionState, nowMs, tab.id).decision === 'block')
      .map((tab) => redirectTabToBlocked(tab.id, tab.url))
  );
}

/** Runs after blocking is in place, and never fails: the log must not get in the way of blocking. */
async function finishWorkLog(nowMs) {
  try {
    return await logSessionEnd(nowMs);
  } catch (err) {
    console.error('[Still] work log error:', err);
    return [];
  }
}

/** Puts a saved config into effect everywhere: rules, badge and open tabs. */
async function applyConfig(config, nowMs = Date.now()) {
  const modes = getEffectiveModes(config, nowMs);
  await ensureTickerAlarm();
  await syncRules();
  await updateBadge(config, nowMs);
  await setLastModes(modes);
  await sweepOpenTabsForBlocking(nowMs);
  await broadcastStateChanged();
  await finishWorkLog(nowMs);
  return { ok: true, config, modes };
}

async function handleSpaNavigation(details) {
  if (details.frameId !== 0 || !details.url) return;
  if (!details.url.startsWith('http://') && !details.url.startsWith('https://')) return;

  const nowMs = Date.now();
  const [config, sessionState] = await Promise.all([getConfig(), getSessionState(nowMs)]);
  const evaluation = evaluateUrl(details.url, config, sessionState, nowMs, details.tabId);

  if (evaluation.decision === 'block') {
    await redirectTabToBlocked(details.tabId, details.url);
    return;
  }

  await sendToTab(details.tabId, { type: 'STILL_URL_CHANGED' });
}

function pickPrompt(visitCount = 1) {
  const idx = (Math.floor(Date.now() / 60000) + visitCount) % MINDFUL_PROMPTS.length;
  return MINDFUL_PROMPTS[idx];
}

/**
 * Validates that a config update does not weaken blocking rules while a locked session is running.
 */
function doesConfigWeakenLockedBlocking(prevCfg, nextCfg) {
  // 1. Cannot disable or downgrade any currently-blocking category, nor add new disabledDomains to it
  for (const catId of Object.keys(CATEGORY_CATALOG)) {
    const prevCat = prevCfg.categories?.[catId];
    const nextCat = nextCfg.categories?.[catId];
    if (prevCat?.enabled && prevCat.action === 'block') {
      if (!nextCat?.enabled || nextCat.action !== 'block') return true;
      const prevDisabled = new Set(prevCat.disabledDomains || []);
      for (const d of nextCat.disabledDomains || []) {
        if (!prevDisabled.has(d)) return true;
      }
    }
  }

  // 2. Cannot disable any currently-enabled block subpath preset
  for (const [key, prevSub] of Object.entries(prevCfg.subpathRules || {})) {
    if (prevSub?.enabled && prevSub.action === 'block') {
      const nextSub = nextCfg.subpathRules?.[key];
      if (!nextSub?.enabled || nextSub.action !== 'block') return true;
    }
  }

  // 3. Cannot remove or downgrade existing custom block rules
  const nextCustomMap = new Map((nextCfg.customRules || []).map((r) => [r.pattern, r.action]));
  for (const prevRule of prevCfg.customRules || []) {
    if (prevRule.action === 'block' && nextCustomMap.get(prevRule.pattern) !== 'block') {
      return true;
    }
  }

  // 4. Cannot add an allow or pause rule anywhere on a blocked domain. Working out which
  // paths would be safe is easy to get wrong, and it can wait until the session ends.
  const prevCustomMap = new Map((prevCfg.customRules || []).map((r) => [r.pattern, r.action]));
  return nextCfg.customRules.some(
    ({ pattern, action }) =>
      action !== 'block' &&
      prevCustomMap.get(pattern) !== action &&
      overlapsBlockedSite(pattern, prevCfg, { includePaths: true })
  );
}

/** Ends the session, and remembers when, in case the browser closes before that is logged. */
function stopSession(cfg, nowMs) {
  if (cfg.session.active) {
    cfg.lastEnded = { id: cfg.session.id, at: Math.min(nowMs, cfg.session.endsAt ?? nowMs) };
  }
  cfg.session = createIdleSession();
}

function turnOn(cfg) {
  cfg.blocking.enabled = true;
  cfg.pause.enabled = true;
  cfg.snoozeUntil = null;
}

/** Off means off: it ends a session, and holds off a schedule until that would have ended by itself. */
function turnOff(cfg, nowMs) {
  const { scheduleBlockActive, schedulePauseAllActive } = getEffectiveModes(cfg, nowMs);
  cfg.blocking.enabled = false;
  cfg.pause.enabled = false;
  cfg.snoozeUntil =
    scheduleBlockActive || schedulePauseAllActive
      ? (getScheduleChange(cfg.schedules, nowMs) ?? nowMs + 24 * 60 * 60_000)
      : null;
  stopSession(cfg, nowMs);
}

async function syncPowerAlarms(config, nowMs) {
  if (config.snoozeUntil) await chrome.alarms.create(SNOOZE_END_ALARM, { when: config.snoozeUntil });
  else await chrome.alarms.clear(SNOOZE_END_ALARM);
  await scheduleSessionAlarms(config.session, nowMs);
}

async function reconcileTimersAndRules(alarmName = null) {
  if (alarmName === SESSION_PHASE_ALARM) {
    // Alarms can fire slightly early. Wait it out, or the old phase would be applied again.
    const phase = getSessionPhase((await getConfig()).session);
    const early = phase ? phase.phaseEndsAt - Date.now() : 0;
    if (early > 0 && early <= EARLY_SKEW_MS) {
      await new Promise((resolve) => setTimeout(resolve, early + 5));
    }
  }

  const nowMs = Date.now();
  let snoozeJustEnded = false;
  let sessionJustEnded = false;

  const updated = await updateConfig((cfg) => {
    // Check whether the session is over (tolerate small early-fire alarm skew)
    if (cfg.session.active && cfg.session.endsAt) {
      if (nowMs + EARLY_SKEW_MS >= cfg.session.endsAt) {
        stopSession(cfg, nowMs);
        sessionJustEnded = true;
      }
    }

    // Clear expired snooze (tolerate small early-fire skew)
    if (cfg.snoozeUntil && nowMs + EARLY_SKEW_MS >= cfg.snoozeUntil) {
      cfg.snoozeUntil = null;
      snoozeJustEnded = true;
    }

    return cfg;
  });

  await syncRules();
  await updateBadge(updated, nowMs);

  const modesAfter = getEffectiveModes(updated, nowMs);
  // The minute tick only repairs a missing alarm. Replacing one that is due would lose its notification.
  const phaseAlarmMissing = modesAfter.activeSession && !(await chrome.alarms.get(SESSION_PHASE_ALARM));
  if (alarmName !== TICK_ALARM || sessionJustEnded || phaseAlarmMissing) {
    await scheduleSessionAlarms(updated.session, nowMs);
  }

  // Every time, not only when blocking starts: someone may have refused to leave a page
  await sweepOpenTabsForBlocking(nowMs);

  const lastModes = await getLastModes();
  await setLastModes(modesAfter);
  if (
    snoozeJustEnded ||
    sessionJustEnded ||
    lastModes.blockingActive !== modesAfter.blockingActive ||
    lastModes.pauseAllActive !== modesAfter.pauseAllActive
  ) {
    await broadcastStateChanged();
  }

  const finished = await finishWorkLog(nowMs);
  if (sessionJustEnded) {
    const [entry] = finished;
    await notify(
      'Focus timer finished',
      entry ? `${entry.minutes} min of ${entry.type} logged. Open Still to add what you got done.` : 'Your focus timer is over.'
    );
  } else if (alarmName === SESSION_PHASE_ALARM) {
    await notifyPhase(updated.session, modesAfter);
  }
}

async function closeOrResetTab(tabId) {
  if (!tabId) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    const siblings = await chrome.tabs.query({ windowId: tab.windowId });
    if (siblings.length <= 1) {
      await chrome.tabs.update(tabId, { url: 'chrome://newtab' });
    } else {
      await chrome.tabs.remove(tabId);
    }
  } catch {
    // Tab already closed
  }
}

async function handleSetSiteRule(rawPattern, action, sender) {
  const trusted = isTrustedExtensionPage(sender);
  const nowMs = Date.now();
  if (!['allow', 'pause', 'block'].includes(action)) {
    return { ok: false, error: 'Invalid action' };
  }
  // The pause screen may only allow the site it is on
  if (!trusted && action !== 'allow') {
    return { ok: false, error: 'Unauthorized action' };
  }
  const pattern = normalizePattern(
    trusted ? rawPattern : parseTargetUrl(sender.tab?.url || '')?.domainKey
  );
  if (!pattern) return { ok: false, error: 'Invalid site address' };

  const updated = await updateConfig((cfg) => {
    const modes = getEffectiveModes(cfg, nowMs);
    const rules = getActiveRules(cfg, modes);
    const site = parseTargetUrl(`https://${pattern}`);
    const isBlocked = findMatchedRule(site, rules)?.action === 'block';

    if (action !== 'block') {
      if (modes.sessionLocked && (isBlocked || overlapsBlockedSite(pattern, rules, { includePaths: true }))) {
        throw new RejectedChange("This focus timer can't be loosened until it ends.");
      }
      if (modes.neverOpen && isBlocked) {
        throw new RejectedChange('Blocked sites are set to never open. Change this in Settings.');
      }
    }
    if (!trusted) {
      if (cfg.blocking.strictness === 'friction') {
        throw new RejectedChange('Use the toolbar popup to allow this site.');
      }
      if (isBlocked || overlapsBlockedSite(pattern, rules, { includePaths: false })) {
        throw new RejectedChange('Part of this site is blocked, so it can only be allowed in Settings.');
      }
    }

    cfg.customRules = cfg.customRules.filter((r) => r.pattern !== pattern);
    if (cfg.customRules.length >= MAX_CUSTOM_RULES) {
      throw new RejectedChange(`You can add up to ${MAX_CUSTOM_RULES} sites. Remove one first.`);
    }
    cfg.customRules.unshift({
      id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      pattern,
      action
    });
    return cfg;
  });
  return applyConfig(updated, nowMs);
}

async function handleMessage(message, sender) {
  if (!sender || sender.id !== chrome.runtime.id) {
    return { ok: false, error: 'Unauthorized sender' };
  }

  const trusted = isTrustedExtensionPage(sender);
  const fromBlockedPage = isBlockedPageSender(sender);
  const nowMs = Date.now();

  switch (message?.type) {
    case 'GET_STATE': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const [config, sessionState, todayStats] = await Promise.all([
        getConfig(),
        getSessionState(nowMs),
        getTodayStats(nowMs)
      ]);
      const modes = getEffectiveModes(config, nowMs);

      let targetUrl = typeof message.url === 'string' ? message.url : '';
      if (!targetUrl && !fromBlockedPage) {
        try {
          const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
          const rawTabUrl = activeTab?.url || '';
          const isBlockedPage = rawTabUrl.startsWith(getBlockedPageUrl());
          targetUrl = (isBlockedPage && getBlockedPageTarget(rawTabUrl)) || rawTabUrl;
        } catch {
          targetUrl = '';
        }
      }

      const siteState = getSiteRuleState(targetUrl, config, modes, nowMs);
      const evaluation = targetUrl ? evaluateUrl(targetUrl, config, sessionState, nowMs) : null;
      return { ok: true, config, modes, todayStats, siteState, evaluation };
    }

    case 'EVALUATE_URL': {
      // A page can only ask about its own site, so it can't find out which others are blocked
      const tabUrl = sender?.tab?.url || '';
      const tabOrigin = parseTargetUrl(tabUrl)?.url.origin;
      const isOwnSite = Boolean(tabOrigin) && parseTargetUrl(message.url)?.url.origin === tabOrigin;
      const url = isOwnSite ? message.url : tabUrl;

      const [config, sessionState, todayStats] = await Promise.all([
        getConfig(),
        getSessionState(nowMs),
        getTodayStats(nowMs)
      ]);
      const modes = getEffectiveModes(config, nowMs);
      const evaluation = evaluateUrl(url, config, sessionState, nowMs, sender?.tab?.id ?? null);

      return {
        ok: true,
        evaluation,
        theme: config.theme,
        pauseConfig: config.pause,
        canQuickAllow: !modes.sessionLocked && config.blocking.strictness !== 'friction',
        prompt: pickPrompt(evaluation.visitCountInHour || 1),
        todayResisted: (todayStats.resisted || 0) + (todayStats.blocked || 0),
        blockedPageUrl: evaluation.decision === 'block' ? getBlockedPageUrl(url) : ''
      };
    }

    case 'GRANT_PASS': {
      const requestedType = message.passType === 'block' ? 'block' : 'pause';
      const config = await getConfig();
      const modes = getEffectiveModes(config, nowMs);

      if (requestedType === 'block') {
        if (!fromBlockedPage) return { ok: false, error: 'Unauthorized' };
        if (modes.sessionLocked) {
          return { ok: false, error: "You can't open this site until the focus timer ends." };
        }
        if (modes.neverOpen) {
          return { ok: false, error: 'Blocked sites are set to never open.' };
        }

        const targetUrl = typeof message.targetUrl === 'string' ? message.targetUrl : '';
        const parsed = parseTargetUrl(targetUrl);
        if (!parsed) return { ok: false, error: 'Invalid target URL' };

        const evaluation = evaluateUrl(targetUrl, config, {}, nowMs);
        if (evaluation.decision !== 'block' || evaluation.matchedRule?.isSubpath) {
          return { ok: false, error: "This rule can't be skipped." };
        }

        const domainKey = normalizePattern(parsed.domainKey);
        if (!domainKey || domainKey.includes('/')) {
          return { ok: false, error: 'Invalid domain' };
        }

        const safeDurationMs = 5 * 60 * 1000;
        const pass = await grantDomainPass(domainKey, safeDurationMs, 'block', nowMs);
        await recordHourlyVisit(domainKey, nowMs);
        await recordStatEvent('continued', domainKey, nowMs);
        await syncRules();
        await chrome.alarms.create(`${PASS_EXPIRE_PREFIX}${domainKey}`, { when: pass.expiresAt });
        await broadcastStateChanged();
        return { ok: true, pass };
      }

      // Pause pass: always for the site the sender is on
      const parsedTab = parseTargetUrl(sender?.tab?.url || '');
      const domainKey = parsedTab ? normalizePattern(parsedTab.domainKey) : '';
      if (!domainKey) return { ok: false, error: 'Invalid tab context' };

      const safeDurationMs = Math.max(
        60_000,
        Math.min(60 * 60_000, Number(message.durationMs) || 300_000)
      );
      const pass = await grantDomainPass(domainKey, safeDurationMs, 'pause', nowMs);
      await recordHourlyVisit(domainKey, nowMs);
      await recordStatEvent('continued', domainKey, nowMs);
      await broadcastStateChanged();
      return { ok: true, pass };
    }

    case 'GRANT_TAB_VISIT_PASS': {
      const tabId = sender?.tab?.id;
      const parsedTab = parseTargetUrl(sender?.tab?.url || '');
      if (!tabId || !parsedTab) return { ok: false, error: 'Invalid tab context' };

      const domainKey = normalizePattern(parsedTab.domainKey);
      if (!domainKey) return { ok: false, error: 'Invalid domain' };

      const tabPass = await grantTabVisitPass(tabId, domainKey);
      await recordHourlyVisit(domainKey, nowMs);
      await recordStatEvent('continued', domainKey, nowMs);
      return { ok: true, tabPass };
    }

    case 'RECORD_RESISTED': {
      const parsedTab = parseTargetUrl(sender?.tab?.url || '');
      if (!parsedTab) return { ok: false, error: 'Invalid tab context' };
      await recordStatEvent('resisted', parsedTab.domainKey, nowMs);
      return { ok: true };
    }

    case 'RECORD_BLOCKED': {
      if (!fromBlockedPage) return { ok: false, error: 'Unauthorized' };
      const targetUrl = typeof message.targetUrl === 'string' ? message.targetUrl : '';
      const parsed = parseTargetUrl(targetUrl);
      if (!parsed) return { ok: false, error: 'Invalid target URL' };

      const config = await getConfig();
      const evaluation = evaluateUrl(targetUrl, config, {}, nowMs);
      if (evaluation.decision !== 'block') {
        return { ok: false, error: 'Target is not blocked' };
      }

      await recordStatEvent('blocked', parsed.domainKey, nowMs);
      return { ok: true };
    }

    case 'CLOSE_CURRENT_TAB': {
      const targetTabId = sender?.tab?.id;
      if (!targetTabId) return { ok: false, error: 'No tab associated with sender' };
      await closeOrResetTab(targetTabId);
      return { ok: true };
    }

    case 'SET_TAB_MUTE': {
      const tabId = sender?.tab?.id;
      if (!tabId) return { ok: false, error: 'No tab associated with sender' };
      try {
        const tab = await chrome.tabs.get(tabId);
        if (message.muted) {
          await setSavedTabMuteState(tabId, Boolean(tab.mutedInfo?.muted));
          if (!tab.mutedInfo?.muted) {
            await chrome.tabs.update(tabId, { muted: true });
          }
        } else {
          const prevMuted = await popSavedTabMuteState(tabId);
          if (prevMuted !== null) {
            await chrome.tabs.update(tabId, { muted: prevMuted });
          }
        }
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }

    case 'SET_SITE_RULE': {
      return handleSetSiteRule(message.pattern, message.action, sender);
    }

    case 'START_SESSION': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const plan = sanitizeStudyPlan({ ...message, type: message.workType });
      const breakMinutes = plan.parts > 1 ? plan.breakMinutes : 0;
      const strict = plan.mode === 'strict';
      const locked = strict || plan.mode === 'locked';

      const updated = await updateConfig((cfg) => {
        if (getEffectiveModes(cfg, nowMs).sessionLocked) {
          throw new RejectedChange("A focus timer that can't be stopped is already running.");
        }
        cfg.snoozeUntil = null;
        cfg.study = plan;
        stopSession(cfg, nowMs); // One may still be running
        cfg.session = {
          active: true,
          startedAt: nowMs,
          endsAt: computeSessionEnd(nowMs, plan.minutes, plan.parts, breakMinutes),
          durationMinutes: plan.minutes,
          parts: plan.parts,
          breakMinutes,
          locked,
          strict,
          id: `session-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
          type: plan.type,
          note: plan.note
        };
        return cfg;
      });
      if (locked) await revokeAllBlockPasses(nowMs);
      await scheduleSessionAlarms(updated.session, nowMs);
      const result = await applyConfig(updated, nowMs);
      try {
        await logSessionStart(updated.session);
      } catch (err) {
        console.error('[Still] work log error:', err);
      }
      return result;
    }

    case 'END_SESSION': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const updated = await updateConfig((cfg) => {
        if (getEffectiveModes(cfg, nowMs).sessionLocked) {
          throw new RejectedChange("This focus timer can't be stopped early.");
        }
        stopSession(cfg, nowMs);
        return cfg;
      });
      await scheduleSessionAlarms(updated.session, nowMs);
      return applyConfig(updated, nowMs);
    }

    case 'SNOOZE': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const minutes = Math.max(1, Math.min(60, Number(message.minutes) || 5));
      const snoozeUntil = nowMs + minutes * 60_000;
      const updated = await updateConfig((cfg) => {
        const modes = getEffectiveModes(cfg, nowMs);
        if (modes.sessionLocked) throw new RejectedChange("This focus timer can't be stopped early.");
        if (modes.neverOpen) throw new RejectedChange('Blocked sites are set to never open.');
        cfg.snoozeUntil = snoozeUntil;
        return cfg;
      });
      await chrome.alarms.create(SNOOZE_END_ALARM, { when: snoozeUntil });
      return applyConfig(updated, nowMs);
    }

    case 'CANCEL_SNOOZE': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const updated = await updateConfig((cfg) => {
        cfg.snoozeUntil = null;
        return cfg;
      });
      await chrome.alarms.clear(SNOOZE_END_ALARM);
      return applyConfig(updated, nowMs);
    }

    // The one on/off switch, in the popup and in Settings
    case 'SET_POWER': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const updated = await updateConfig((cfg) => {
        const modes = getEffectiveModes(cfg, nowMs);
        if (message.on) {
          turnOn(cfg);
          return cfg;
        }
        if (modes.sessionLocked) throw new RejectedChange("This focus timer can't be stopped early.");
        if (modes.neverOpen) throw new RejectedChange('Blocked sites are set to never open. Change this in Settings.');
        turnOff(cfg, nowMs);
        return cfg;
      });
      await syncPowerAlarms(updated, nowMs);
      return applyConfig(updated, nowMs);
    }

    case 'UPDATE_CONFIG': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };
      if (!message.config || typeof message.config !== 'object') {
        return { ok: false, error: 'Missing config payload' };
      }

      const updated = await updateConfig((cfg) => checkConfigUpdate(message.config, cfg, nowMs));
      if (!updated.snoozeUntil) await chrome.alarms.clear(SNOOZE_END_ALARM);
      return applyConfig(updated, nowMs);
    }

    case 'CLEAR_STATS': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };
      await clearStats();
      return { ok: true };
    }

    case 'SAVE_WORK': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };
      let saved = null;
      await updateWorkLog((log) => {
        // An edit names only what changed, so it can't undo a result added from the popup meanwhile
        const current = log.find((e) => e.id === message.entry?.id);
        const entry = sanitizeEntry({ ...current, ...message.entry });
        if (!entry || entry.status === 'running') return log;
        saved = entry;
        return [entry, ...log.filter((e) => e.id !== entry.id)];
      });
      return saved ? { ok: true } : { ok: false, error: "Couldn't save it. Check the date and minutes." };
    }

    case 'DELETE_WORK': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };
      // A running session is still being logged
      await updateWorkLog((log) => log.filter((e) => e.status === 'running' || (!message.all && e.id !== message.id)));
      if (message.all) {
        // Notes are also kept here, ready for the next session
        await Promise.all([clearStudyDraft(), clearResultDraft()]);
        await updateConfig((cfg) => {
          cfg.study.note = '';
          return cfg;
        });
      }
      return { ok: true };
    }

    // The popup's "What did you get done?"
    case 'SET_WORK_RESULT': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };
      await updateWorkLog((log) =>
        log.map((e) => (e.id === message.id ? { ...e, result: message.result || e.result, askResult: false } : e))
      );
      return { ok: true };
    }

    case 'RENAME_WORK_TYPE': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };
      const { from } = message;
      const to = cleanText(message.to, MAX_TYPE_LENGTH);
      if (!to) return { ok: false, error: 'Give it a name.' };
      const rename = (item) => (item?.type === from ? { ...item, type: to } : item);
      // The list of types comes last: if this stops halfway, renaming again finishes the job
      await updateWorkLog((log) => log.map(rename));
      const { study } = await getDrafts();
      if (study?.type === from) await saveStudyDraft(rename(study));
      const config = await updateConfig((cfg) => {
        cfg.work.types = cfg.work.types.map((type) => (type === from ? to : type));
        cfg.study = rename(cfg.study);
        cfg.session = rename(cfg.session);
        return cfg;
      });
      return { ok: true, config };
    }

    case 'IMPORT_HISTORY': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };
      // A session that was running when the backup was made has no known end, so it is left out
      const imported = sanitizeLog(message.workLog)
        .filter((e) => e.status !== 'running' && e.startedAt <= nowMs)
        .map((e) => ({ ...e, askResult: false }));
      // Ours come first, so an entry in both keeps the version here
      await updateWorkLog((log) => [...log, ...imported]);
      await importStats(message.stats);
      return { ok: true };
    }

    case 'OPEN_OPTIONS': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };
      const hash = message.hash ? `#${String(message.hash).replace(/^#/, '')}` : '';
      const targetUrl = chrome.runtime.getURL(`src/options/options.html${hash}`);
      await chrome.tabs.create({ url: targetUrl });
      return { ok: true };
    }

    default:
      return { ok: false, error: `Unknown message type: ${String(message?.type)}` };
  }
}

/** Returns the config a settings change may save, or throws if a locked session forbids it. */
function checkConfigUpdate(nextRaw, current, nowMs) {
  const modes = getEffectiveModes(current, nowMs);
  const next = mergeConfig(nextRaw);
  // The session and snooze have messages of their own, so a stale page or an old backup can't change them
  next.session = current.session;
  next.lastEnded = current.lastEnded;
  next.snoozeUntil = current.snoozeUntil;
  if (next.blocking.strictness === 'strict') next.snoozeUntil = null;

  if (modes.sessionLocked) {
    next.snoozeUntil = null;
    next.blocking.enabled = current.blocking.enabled || next.blocking.enabled;
    next.pause.enabled = next.blocking.enabled;
    next.blocking.strictness = current.blocking.strictness;
    if (doesConfigWeakenLockedBlocking(getActiveRules(current, modes), getActiveRules(next, modes))) {
      throw new RejectedChange("You can't loosen this until the focus timer ends.");
    }
  }
  return next;
}

// ============================================================================
// Top-level Synchronous Event Listener Registration (Required for MV3)
// ============================================================================

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    const { config, isFreshInstall } = await initializeConfigIfMissing();
    await applyConfig(config);
    await reconcileTimersAndRules(); // A session may have ended since, for example during an update

    if (details.reason === 'install' && isFreshInstall && !config.onboarded) {
      await chrome.tabs.create({
        url: chrome.runtime.getURL('src/options/options.html#welcome')
      });
    }
  } catch (err) {
    console.error('[Still] onInstalled error:', err);
  }
});

chrome.runtime.onStartup.addListener(async () => {
  try {
    await ensureTickerAlarm();
    await reconcileTimersAndRules(null);
  } catch (err) {
    console.error('[Still] onStartup error:', err);
  }
});

chrome.webNavigation.onHistoryStateUpdated.addListener(handleSpaNavigation);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(handleSpaNavigation);

chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    await clearTabVisitPass(tabId);
    await popSavedTabMuteState(tabId);
  } catch {
    // Ignore cleanup errors
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (!changeInfo.url) return;
  try {
    const state = await getSessionState();
    const existingTabPass = state.tabPasses?.[String(tabId)];
    if (!existingTabPass) return;
    const parsed = parseTargetUrl(changeInfo.url);
    if (!parsed || parsed.domainKey !== existingTabPass.domainKey) {
      await clearTabVisitPass(tabId);
    }
  } catch {
    // Ignore
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  try {
    if (
      alarm.name === TICK_ALARM ||
      alarm.name === SESSION_END_ALARM ||
      alarm.name === SESSION_PHASE_ALARM ||
      alarm.name === SNOOZE_END_ALARM
    ) {
      await reconcileTimersAndRules(alarm.name);
      return;
    }

    if (alarm.name.startsWith(PASS_EXPIRE_PREFIX)) {
      const domainKey = alarm.name.slice(PASS_EXPIRE_PREFIX.length);
      const nowMs = Date.now();
      const state = await getSessionState(nowMs);
      const remainingPass = state.passes?.[domainKey];
      if (remainingPass && remainingPass.expiresAt - nowMs > EARLY_SKEW_MS) {
        // Fired significantly early — reschedule to exact expiry
        await chrome.alarms.create(alarm.name, { when: remainingPass.expiresAt });
        return;
      }

      // Advance clock past tiny early skew if needed when compiling & sweeping
      const effectiveNow = Math.max(nowMs, (remainingPass?.expiresAt || nowMs) + 1);
      await syncRules();
      await sweepOpenTabsForBlocking(effectiveNow);
      await broadcastStateChanged();
    }
  } catch (err) {
    console.error('[Still] onAlarm error:', err);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  try {
    const nowMs = Date.now();
    if (command === 'toggle-blocking') {
      const updated = await updateConfig((cfg) => {
        const modes = getEffectiveModes(cfg, nowMs);
        // A break still counts as on, or pressing this on one would leave Still on for good
        const turningOff = modes.blockingActive || modes.pauseActive || modes.breakOpensSites;
        const mayTurnOff = !modes.sessionLocked && !['friction', 'strict'].includes(cfg.blocking.strictness);
        if (turningOff && !mayTurnOff) return cfg;

        if (turningOff) turnOff(cfg, nowMs);
        else turnOn(cfg);
        return cfg;
      });
      await syncPowerAlarms(updated, nowMs);
      await applyConfig(updated, nowMs);
    } else if (command === 'toggle-pause-all') {
      const updated = await updateConfig((cfg) => {
        const turningOn = !(cfg.pause.enabled && cfg.pause.pauseAllWebsites);
        cfg.pause.pauseAllWebsites = turningOn;
        if (turningOn) cfg.pause.enabled = true;
        return cfg;
      });
      await applyConfig(updated, nowMs);
    }
  } catch (err) {
    console.error('[Still] onCommand error:', err);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      const result = await handleMessage(message, sender);
      sendResponse(result);
    } catch (err) {
      if (err instanceof RejectedChange) {
        sendResponse({ ok: false, error: err.message });
        return;
      }
      console.error('[Still] onMessage error:', err);
      sendResponse({ ok: false, error: 'Something went wrong. Please try again.' });
    }
  })();
  return true;
});
