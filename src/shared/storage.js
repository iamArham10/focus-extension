/**
 * Chrome storage wrappers for persistent config/stats (chrome.storage.local)
 * and ephemeral passes/visit counters/tab-scoped visits (chrome.storage.session).
 *
 * All read-modify-write operations are serialized per bucket to prevent lost updates.
 */

import { CATEGORY_CATALOG, createDefaultConfig, mergeConfig } from './defaults.js';

const CONFIG_KEY = 'config';
const PAUSE_HINT_KEY = 'pauseHint';
const STATS_KEY = 'stats';
const SESSION_PASSES_KEY = 'passes';
const SESSION_TAB_PASSES_KEY = 'tabPasses';
const SESSION_VISITS_KEY = 'hourlyVisits';
const SESSION_MUTE_KEY = 'mutedTabs';
const SESSION_LAST_BLOCKING_KEY = 'lastBlockingActive';
const MAX_STAT_DAYS = 30;

// In-process serialization queues per logical storage bucket
const queues = {
  config: Promise.resolve(),
  stats: Promise.resolve(),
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

export function getTodayKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Builds a lightweight pre-check hint stored in chrome.storage.local so the
 * content script can skip waking the service worker on clearly unaffected pages.
 */
export function buildPauseHint(config) {
  const pauseDomains = new Set();
  const blockDomains = new Set();

  for (const [catId, catDef] of Object.entries(CATEGORY_CATALOG)) {
    const catCfg = config.categories?.[catId];
    if (!catCfg?.enabled) continue;
    const disabled = new Set((catCfg.disabledDomains || []).map((d) => d.toLowerCase()));
    for (const d of catDef.domains) {
      if (disabled.has(d)) continue;
      if (catCfg.action === 'pause') pauseDomains.add(d);
      if (catCfg.action === 'block') blockDomains.add(d);
    }
  }

  for (const rule of Object.values(config.subpathRules || {})) {
    if (!rule?.enabled) continue;
    const pats = Array.isArray(rule.patterns) ? rule.patterns : [rule.pattern];
    for (const p of pats) {
      if (!p) continue;
      const dom = p.split('/')[0];
      if (rule.action === 'block') blockDomains.add(dom);
      if (rule.action === 'pause') pauseDomains.add(dom);
    }
  }

  for (const rule of config.customRules || []) {
    if (!rule?.pattern) continue;
    const dom = rule.pattern.split('/')[0];
    if (rule.action === 'block') blockDomains.add(dom);
    if (rule.action === 'pause') pauseDomains.add(dom);
  }

  const hasSchedulePauseAll = (config.schedules || []).some((s) => s.enabled && s.applyPauseAll);

  return {
    theme: config.theme,
    pauseEnabled: Boolean(config.pause?.enabled || hasSchedulePauseAll),
    pauseAll: Boolean(config.pause?.pauseAllWebsites || hasSchedulePauseAll),
    snoozeUntil: config.snoozeUntil || null,
    skipLocalhost: config.pause?.skipLocalhost !== false,
    skipAuthFlows: config.pause?.skipAuthFlows !== false,
    skipSearchEngines: config.pause?.skipSearchEngines !== false,
    pauseDomains: [...pauseDomains],
    blockDomains: [...blockDomains]
  };
}

export async function getConfig() {
  const result = await chrome.storage.local.get(CONFIG_KEY);
  return mergeConfig(result[CONFIG_KEY]);
}

export async function saveConfig(config) {
  return runSerialized('config', async () => {
    const clean = mergeConfig(config);
    await chrome.storage.local.set({
      [CONFIG_KEY]: clean,
      [PAUSE_HINT_KEY]: buildPauseHint(clean)
    });
    return clean;
  });
}

export async function initializeConfigIfMissing() {
  return runSerialized('config', async () => {
    const result = await chrome.storage.local.get(CONFIG_KEY);
    if (!result[CONFIG_KEY]) {
      const initial = createDefaultConfig();
      await chrome.storage.local.set({
        [CONFIG_KEY]: initial,
        [PAUSE_HINT_KEY]: buildPauseHint(initial)
      });
      return { config: initial, isFreshInstall: true };
    }
    const merged = mergeConfig(result[CONFIG_KEY]);
    await chrome.storage.local.set({
      [CONFIG_KEY]: merged,
      [PAUSE_HINT_KEY]: buildPauseHint(merged)
    });
    return { config: merged, isFreshInstall: false };
  });
}

export async function updateConfig(mutator) {
  return runSerialized('config', async () => {
    const result = await chrome.storage.local.get(CONFIG_KEY);
    const current = mergeConfig(result[CONFIG_KEY]);
    const updated = mutator(structuredClone(current)) || current;
    const clean = mergeConfig(updated);
    await chrome.storage.local.set({
      [CONFIG_KEY]: clean,
      [PAUSE_HINT_KEY]: buildPauseHint(clean)
    });
    return clean;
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
  intention = '',
  nowMs = Date.now()
) {
  return runSerialized('session', async () => {
    const state = await getSessionState(nowMs);
    const expiresAt = nowMs + durationMs;
    state.passes[domainKey] = {
      expiresAt,
      durationMs,
      passType,
      intention: String(intention || '').slice(0, 140),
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
    if (prevMuted === null) {
      delete map[String(tabId)];
    } else if (!(String(tabId) in map)) {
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

export async function getLastBlockingActive() {
  const data = await chrome.storage.session.get(SESSION_LAST_BLOCKING_KEY);
  return Boolean(data[SESSION_LAST_BLOCKING_KEY]);
}

export async function setLastBlockingActive(active) {
  await chrome.storage.session.set({ [SESSION_LAST_BLOCKING_KEY]: Boolean(active) });
}

export async function getStats() {
  const result = await chrome.storage.local.get(STATS_KEY);
  return result[STATS_KEY] && typeof result[STATS_KEY] === 'object' ? result[STATS_KEY] : {};
}

export async function recordStatEvent(eventType, domain = '', amount = 1, nowMs = Date.now()) {
  return runSerialized('stats', async () => {
    const stats = await getStats();
    const today = getTodayKey(nowMs);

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
    if (eventType === 'focusedMinutes') bucket.focusedMinutes += amount;

    if (domain && (eventType === 'resisted' || eventType === 'blocked' || eventType === 'continued')) {
      if (!bucket.domains[domain]) {
        bucket.domains[domain] = { resisted: 0, blocked: 0, continued: 0 };
      }
      bucket.domains[domain][eventType] += amount;
    }

    const keys = Object.keys(stats).sort();
    while (keys.length > MAX_STAT_DAYS) {
      const oldest = keys.shift();
      delete stats[oldest];
    }

    await chrome.storage.local.set({ [STATS_KEY]: stats });
    return bucket;
  });
}

export async function getTodayStats(nowMs = Date.now()) {
  const stats = await getStats();
  const today = getTodayKey(nowMs);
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
