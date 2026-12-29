/**
 * Chrome storage wrappers for persistent config/stats (chrome.storage.local)
 * and ephemeral passes/visit counters/tab-scoped visits (chrome.storage.session).
 *
 * All read-modify-write operations are serialized per bucket to prevent lost updates.
 */

import { mergeConfig } from './defaults.js';
import { listPatterns } from './matcher.js';
import { getDayKey } from './schedule.js';
import { createSessionEntry, mergeStats, sanitizeLog, settleLog } from './worklog.js';

const CONFIG_KEY = 'config';
const PAUSE_HINT_KEY = 'pauseHint';
const STATS_KEY = 'stats';
const WORK_LOG_KEY = 'workLog';
const SESSION_PASSES_KEY = 'passes';
const SESSION_TAB_PASSES_KEY = 'tabPasses';
const SESSION_VISITS_KEY = 'hourlyVisits';
const SESSION_MUTE_KEY = 'mutedTabs';
const SESSION_LAST_MODES_KEY = 'lastModes';
const MAX_STAT_DAYS = 30;

// In-process serialization queues per logical storage bucket
const queues = {
  config: Promise.resolve(),
  stats: Promise.resolve(),
  workLog: Promise.resolve(),
  session: Promise.resolve()
};

async function runSerialized(bucket, fn) {
  const prev = queues[bucket];
  let release;
  queues[bucket] = new Promise((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

/**
 * Builds a lightweight pre-check hint stored in chrome.storage.local so the
 * content script can skip waking the service worker on clearly unaffected pages.
 */
function buildPauseHint(config) {
  const schedules = (config.schedules || []).filter((s) => s.enabled);
  const schedulePauses = schedules.some((s) => s.applyPauseAll);
  const neverOpen = config.blocking.strictness === 'strict';

  return {
    theme: config.theme,
    blockingEnabled: Boolean(
      config.blocking.enabled || config.session.active || schedules.some((s) => s.applyBlock)
    ),
    // Nothing marked block or pause may show, not even for a moment
    strict: Boolean(neverOpen || (config.session.active && config.session.strict)),
    pauseEnabled: Boolean(config.pause.enabled || schedulePauses),
    pauseAll: Boolean((config.pause.enabled && config.pause.pauseAllWebsites) || schedulePauses),
    snoozeUntil: neverOpen ? null : config.snoozeUntil || null,
    pausePatterns: listPatterns(config, 'pause'),
    blockPatterns: listPatterns(config, 'block')
  };
}

/** Thrown by an updateConfig mutator to refuse the change. The message is shown to the user. */
export class RejectedChange extends Error {}

async function writeConfig(config) {
  await chrome.storage.local.set({
    [CONFIG_KEY]: config,
    [PAUSE_HINT_KEY]: buildPauseHint(config)
  });
}

export async function getConfig() {
  const result = await chrome.storage.local.get(CONFIG_KEY);
  return mergeConfig(result[CONFIG_KEY]);
}

export async function initializeConfigIfMissing() {
  return runSerialized('config', async () => {
    const result = await chrome.storage.local.get(CONFIG_KEY);
    const config = mergeConfig(result[CONFIG_KEY]);
    await writeConfig(config);
    return { config, isFreshInstall: !result[CONFIG_KEY] };
  });
}

/**
 * Reads, changes and saves the config as one step. Checks that decide whether a change is allowed
 * belong inside the mutator: outside it, another change can land between the check and the save.
 */
export async function updateConfig(mutator) {
  return runSerialized('config', async () => {
    const result = await chrome.storage.local.get(CONFIG_KEY);
    const current = mergeConfig(result[CONFIG_KEY]);
    const updated = mergeConfig(mutator(structuredClone(current)));
    if (JSON.stringify(updated) !== JSON.stringify(current)) {
      await writeConfig(updated);
    }
    return updated;
  });
}

export async function getSessionState(nowMs = Date.now()) {
  const data = await chrome.storage.session.get([
    SESSION_PASSES_KEY,
    SESSION_TAB_PASSES_KEY,
    SESSION_VISITS_KEY
  ]);
  const rawPasses = data[SESSION_PASSES_KEY] || {};
  const rawTabPasses = data[SESSION_TAB_PASSES_KEY] || {};
  const rawVisits = data[SESSION_VISITS_KEY] || {};

  const oneHourAgo = nowMs - 60 * 60 * 1000;
  const passes = {};
  for (const [domain, pass] of Object.entries(rawPasses)) {
    if (pass && pass.expiresAt > nowMs) {
      passes[domain] = pass;
    }
  }

  const hourlyVisits = {};
  for (const [domain, timestamps] of Object.entries(rawVisits)) {
    const recent = (Array.isArray(timestamps) ? timestamps : []).filter((ts) => ts >= oneHourAgo);
    if (recent.length > 0) {
      hourlyVisits[domain] = recent;
    }
  }

  return { passes, tabPasses: rawTabPasses, hourlyVisits };
}

export async function grantDomainPass(
  domainKey,
  durationMs,
  passType = 'pause',
  nowMs = Date.now()
) {
  return runSerialized('session', async () => {
    const state = await getSessionState(nowMs);
    const expiresAt = nowMs + durationMs;
    state.passes[domainKey] = {
      expiresAt,
      durationMs,
      passType,
      grantedAt: nowMs
    };
    await chrome.storage.session.set({ [SESSION_PASSES_KEY]: state.passes });
    return state.passes[domainKey];
  });
}

export async function revokeAllBlockPasses(nowMs = Date.now()) {
  return runSerialized('session', async () => {
    const state = await getSessionState(nowMs);
    const next = {};
    for (const [domain, pass] of Object.entries(state.passes)) {
      if (pass && pass.passType !== 'block') {
        next[domain] = pass;
      }
    }
    await chrome.storage.session.set({ [SESSION_PASSES_KEY]: next });
    return next;
  });
}

export async function grantTabVisitPass(tabId, domainKey, nowMs = Date.now()) {
  return runSerialized('session', async () => {
    const data = await chrome.storage.session.get(SESSION_TAB_PASSES_KEY);
    const tabPasses = data[SESSION_TAB_PASSES_KEY] || {};
    tabPasses[String(tabId)] = { domainKey, grantedAt: nowMs };
    await chrome.storage.session.set({ [SESSION_TAB_PASSES_KEY]: tabPasses });
    return tabPasses[String(tabId)];
  });
}

export async function clearTabVisitPass(tabId) {
  return runSerialized('session', async () => {
    const data = await chrome.storage.session.get(SESSION_TAB_PASSES_KEY);
    const tabPasses = data[SESSION_TAB_PASSES_KEY] || {};
    if (String(tabId) in tabPasses) {
      delete tabPasses[String(tabId)];
      await chrome.storage.session.set({ [SESSION_TAB_PASSES_KEY]: tabPasses });
    }
  });
}

export async function recordHourlyVisit(domainKey, nowMs = Date.now()) {
  return runSerialized('session', async () => {
    const state = await getSessionState(nowMs);
    const list = state.hourlyVisits[domainKey] || [];
    list.push(nowMs);
    state.hourlyVisits[domainKey] = list;
    await chrome.storage.session.set({ [SESSION_VISITS_KEY]: state.hourlyVisits });
    return list.length;
  });
}

export async function setSavedTabMuteState(tabId, prevMuted) {
  return runSerialized('session', async () => {
    const data = await chrome.storage.session.get(SESSION_MUTE_KEY);
    const map = data[SESSION_MUTE_KEY] || {};
    if (!(String(tabId) in map)) {
      map[String(tabId)] = Boolean(prevMuted);
    }
    await chrome.storage.session.set({ [SESSION_MUTE_KEY]: map });
    return map[String(tabId)];
  });
}

export async function popSavedTabMuteState(tabId) {
  return runSerialized('session', async () => {
    const data = await chrome.storage.session.get(SESSION_MUTE_KEY);
    const map = data[SESSION_MUTE_KEY] || {};
    const key = String(tabId);
    if (!(key in map)) return null;
    const prev = map[key];
    delete map[key];
    await chrome.storage.session.set({ [SESSION_MUTE_KEY]: map });
    return prev;
  });
}

/** What was last applied to open tabs, to notice when a schedule or break changes it. */
export async function getLastModes() {
  const data = await chrome.storage.session.get(SESSION_LAST_MODES_KEY);
  return data[SESSION_LAST_MODES_KEY] || { blockingActive: false, pauseAllActive: false };
}

export async function setLastModes({ blockingActive, pauseAllActive }) {
  await chrome.storage.session.set({ [SESSION_LAST_MODES_KEY]: { blockingActive, pauseAllActive } });
}

export async function getStats() {
  const result = await chrome.storage.local.get(STATS_KEY);
  return result[STATS_KEY] && typeof result[STATS_KEY] === 'object' ? result[STATS_KEY] : {};
}

export async function recordStatEvent(eventType, domain = '', amount = 1, nowMs = Date.now()) {
  return runSerialized('stats', async () => {
    const stats = await getStats();
    const today = getDayKey(nowMs);

    if (!stats[today]) {
      stats[today] = {
        resisted: 0,
        blocked: 0,
        continued: 0,
        focusedMinutes: 0,
        domains: {}
      };
    }

    const bucket = stats[today];
    if (eventType === 'resisted') bucket.resisted += amount;
    if (eventType === 'blocked') bucket.blocked += amount;
    if (eventType === 'continued') bucket.continued += amount;

    if (domain && (eventType === 'resisted' || eventType === 'blocked' || eventType === 'continued')) {
      if (!bucket.domains[domain]) {
        bucket.domains[domain] = { resisted: 0, blocked: 0, continued: 0 };
      }
      bucket.domains[domain][eventType] += amount;
    }

    const oldestKept = new Date(nowMs);
    oldestKept.setDate(oldestKept.getDate() - (MAX_STAT_DAYS - 1));
    const oldestKey = getDayKey(oldestKept.getTime());
    for (const day of Object.keys(stats)) {
      if (day < oldestKey) delete stats[day];
    }

    await chrome.storage.local.set({ [STATS_KEY]: stats });
    return bucket;
  });
}

export async function getTodayStats(nowMs = Date.now()) {
  const stats = await getStats();
  const today = getDayKey(nowMs);
  return (
    stats[today] || {
      resisted: 0,
      blocked: 0,
      continued: 0,
      focusedMinutes: 0,
      domains: {}
    }
  );
}

export async function importStats(imported) {
  return runSerialized('stats', async () => {
    await chrome.storage.local.set({ [STATS_KEY]: mergeStats(await getStats(), imported) });
  });
}

export async function getWorkLog() {
  const data = await chrome.storage.local.get(WORK_LOG_KEY);
  return Array.isArray(data[WORK_LOG_KEY]) ? data[WORK_LOG_KEY] : [];
}

/** Reads, changes and saves the work log as one step. Only the service worker should call this. */
export async function updateWorkLog(mutator) {
  return runSerialized('workLog', async () => {
    const current = await getWorkLog();
    const updated = sanitizeLog(await mutator(current));
    if (JSON.stringify(updated) !== JSON.stringify(sanitizeLog(current))) {
      await chrome.storage.local.set({ [WORK_LOG_KEY]: updated });
    }
    return updated;
  });
}

/** Logged as soon as it starts, so closing the browser can't lose it. */
export async function logSessionStart(session) {
  await updateWorkLog((log) => [createSessionEntry(session), ...log]);
}

/** Finishes the entry of any session that is no longer on. Returns the entries it finished. */
export async function logSessionEnd(nowMs = Date.now()) {
  let finished = [];
  await updateWorkLog(async (log) => {
    if (!log.some((entry) => entry.status === 'running')) return log;
    // Read now rather than passed in: an older config could finish a session that just started
    const { session } = await getConfig();
    const result = settleLog(log, session.active ? session.id : '', nowMs);
    finished = result.finished;
    return result.log;
  });
  return finished;
}
