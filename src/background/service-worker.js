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

import { CATEGORY_CATALOG, MINDFUL_PROMPTS, mergeConfig } from '../shared/defaults.js';
import { compileDynamicRules, compileSessionPassRules } from '../shared/dnr-compiler.js';
import {
  domainMatches,
  evaluateUrl,
  getDomainPassKey,
  getSiteRuleState,
  normalizePattern,
  parseTargetUrl
} from '../shared/matcher.js';
import { getEffectiveModes } from '../shared/schedule.js';
import {
  clearTabVisitPass,
  getConfig,
  getLastBlockingActive,
  getSessionState,
  getTodayStats,
  grantDomainPass,
  grantTabVisitPass,
  initializeConfigIfMissing,
  popSavedTabMuteState,
  recordHourlyVisit,
  recordStatEvent,
  revokeAllBlockPasses,
  saveConfig,
  setLastBlockingActive,
  setSavedTabMuteState,
  updateConfig
} from '../shared/storage.js';

const TICK_ALARM = 'still-tick';
const SESSION_END_ALARM = 'still-session-end';
const SNOOZE_END_ALARM = 'still-snooze-end';
const PASS_EXPIRE_PREFIX = 'still-pass-expire:';
const EARLY_SKEW_MS = 1500;

// In-process single-flight coalescing state for DNR updates (not durable state; safe across SW restarts)
let dynamicSyncRunning = false;
let dynamicSyncPending = false;
let dynamicSyncWaiters = [];

let sessionSyncRunning = false;
let sessionSyncPending = false;
let sessionSyncWaiters = [];

function getBlockedPageUrl(targetUrl = '') {
  const base = chrome.runtime.getURL('src/blocked/blocked.html');
  if (!targetUrl) return base;
  return `${base}?target=${encodeURIComponent(targetUrl)}`;
}

function extractTargetFromBlockedPage(tabUrl) {
  const base = chrome.runtime.getURL('src/blocked/blocked.html');
  if (!tabUrl || !tabUrl.startsWith(base)) return '';
  const marker = '?target=';
  const idx = tabUrl.indexOf(marker);
  if (idx === -1) return '';
  let raw = tabUrl.slice(idx + marker.length);
  if (/^https?%3A/i.test(raw)) {
    try {
      raw = decodeURIComponent(raw);
    } catch {
      return '';
    }
  }
  return parseTargetUrl(raw) ? raw : '';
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

function rulesEqual(a, b) {
  if (a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Coalesced single-flight dynamic DNR rule synchronizer.
 * Re-reads latest config on each pass so concurrent calls never race on rule IDs.
 */
async function syncDynamicRulesSerialized() {
  return new Promise((resolve, reject) => {
    dynamicSyncWaiters.push({ resolve, reject });
    dynamicSyncPending = true;
    if (!dynamicSyncRunning) {
      drainDynamicSync();
    }
  });
}

async function drainDynamicSync() {
  dynamicSyncRunning = true;
  try {
    while (dynamicSyncPending) {
      dynamicSyncPending = false;
      const waiters = dynamicSyncWaiters;
      dynamicSyncWaiters = [];
      try {
        const nowMs = Date.now();
        const config = await getConfig();
        const blockedBase = chrome.runtime.getURL('src/blocked/blocked.html');
        const nextRules = compileDynamicRules(config, blockedBase, nowMs);
        const existingRules = await chrome.declarativeNetRequest.getDynamicRules();

        if (!rulesEqual(existingRules, nextRules)) {
          await chrome.declarativeNetRequest.updateDynamicRules({
            removeRuleIds: existingRules.map((r) => r.id),
            addRules: nextRules
          });
        }
        for (const w of waiters) w.resolve(config);
      } catch (err) {
        for (const w of waiters) w.reject(err);
      }
    }
  } finally {
    dynamicSyncRunning = false;
  }
}

/**
 * Coalesced single-flight session DNR rule synchronizer (emergency passes).
 */
async function syncSessionRulesSerialized() {
  return new Promise((resolve, reject) => {
    sessionSyncWaiters.push({ resolve, reject });
    sessionSyncPending = true;
    if (!sessionSyncRunning) {
      drainSessionSync();
    }
  });
}

async function drainSessionSync() {
  sessionSyncRunning = true;
  try {
    while (sessionSyncPending) {
      sessionSyncPending = false;
      const waiters = sessionSyncWaiters;
      sessionSyncWaiters = [];
      try {
        const nowMs = Date.now();
        const [config, sessionState] = await Promise.all([getConfig(), getSessionState(nowMs)]);
        const modes = getEffectiveModes(config, nowMs);
        const nextRules = compileSessionPassRules(sessionState.passes, nowMs, modes.sessionLocked);
        const existingRules = await chrome.declarativeNetRequest.getSessionRules();

        if (!rulesEqual(existingRules, nextRules)) {
          await chrome.declarativeNetRequest.updateSessionRules({
            removeRuleIds: existingRules.map((r) => r.id),
            addRules: nextRules
          });
        }
        for (const w of waiters) w.resolve(sessionState);
      } catch (err) {
        for (const w of waiters) w.reject(err);
      }
    }
  } finally {
    sessionSyncRunning = false;
  }
}

async function syncAllRules() {
  const [config, sessionState] = await Promise.all([
    syncDynamicRulesSerialized(),
    syncSessionRulesSerialized()
  ]);
  return { config, sessionState };
}

async function updateBadge(configArg = null, nowMs = Date.now()) {
  const config = configArg || (await getConfig());
  const modes = getEffectiveModes(config, nowMs);

  if (modes.snoozed) {
    const mins = Math.max(1, Math.ceil(modes.snoozeRemainingMs / 60000));
    await chrome.action.setBadgeText({ text: `${mins}m` });
    await chrome.action.setBadgeBackgroundColor({ color: '#8a6d3b' });
    await chrome.action.setTitle({ title: `Still: snoozed, ${mins} min left` });
    return;
  }

  if (modes.activeSession) {
    const mins = Math.max(1, Math.ceil(modes.sessionRemainingMs / 60000));
    await chrome.action.setBadgeText({ text: `${mins}m` });
    await chrome.action.setBadgeBackgroundColor({ color: '#2e6da4' });
    await chrome.action.setTitle({
      title: `Still: focus timer, ${mins} min left${modes.sessionLocked ? ' (locked)' : ''}`
    });
    return;
  }

  if (modes.blockingActive && modes.pauseAllActive) {
    await chrome.action.setBadgeText({ text: 'ON' });
    await chrome.action.setBadgeBackgroundColor({ color: '#2e6da4' });
    await chrome.action.setTitle({ title: 'Still: blocking, and pausing every website' });
    return;
  }

  if (modes.blockingActive) {
    await chrome.action.setBadgeText({ text: 'ON' });
    await chrome.action.setBadgeBackgroundColor({ color: '#2e6da4' });
    await chrome.action.setTitle({ title: 'Still: blocking is on' });
    return;
  }

  if (modes.pauseAllActive) {
    await chrome.action.setBadgeText({ text: 'II' });
    await chrome.action.setBadgeBackgroundColor({ color: '#8a6d3b' });
    await chrome.action.setTitle({ title: 'Still: pausing every website' });
    return;
  }

  await chrome.action.setBadgeText({ text: '' });
  await chrome.action.setTitle({ title: 'Still' });
}

/**
 * Redirects a tab to blocked.html using window.location.replace via the content
 * script when possible so clicking "Go Back" never bounces back into the blocked URL.
 */
async function redirectTabToBlocked(tabId, targetUrl) {
  const blockedPageUrl = getBlockedPageUrl(targetUrl);
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'STILL_REDIRECT_BLOCKED',
      blockedPageUrl
    });
    return;
  } catch {
    // Content script unavailable (e.g., discarded or still loading tab)
  }

  try {
    await chrome.tabs.update(tabId, { url: blockedPageUrl });
  } catch {
    // Tab may have closed mid-sweep
  }
}

async function broadcastStateChanged() {
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        await chrome.tabs.sendMessage(tab.id, { type: 'STILL_STATE_CHANGED' });
      } catch {
        // Ignore tabs without active content script
      }
    }
  } catch {
    // Ignore query failures
  }
}

/**
 * Redirects any already-open tabs matching a newly active hard-block rule (Decision D5).
 */
async function sweepOpenTabsForBlocking(nowMs = Date.now()) {
  const [config, sessionState] = await Promise.all([getConfig(), getSessionState(nowMs)]);
  const modes = getEffectiveModes(config, nowMs);
  if (!modes.blockingActive) return;

  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (!tab.id || !tab.url) continue;
    if (!tab.url.startsWith('http://') && !tab.url.startsWith('https://')) continue;

    const evaluation = evaluateUrl(tab.url, config, sessionState, nowMs, tab.id);
    if (evaluation.decision === 'block') {
      await redirectTabToBlocked(tab.id, tab.url);
    }
  }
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

  try {
    await chrome.tabs.sendMessage(details.tabId, {
      type: 'STILL_URL_CHANGED',
      url: details.url
    });
  } catch {
    // Ignore if content script not ready
  }
}

function pickPrompt(visitCount = 1) {
  const idx = (Math.floor(Date.now() / 60000) + visitCount) % MINDFUL_PROMPTS.length;
  return MINDFUL_PROMPTS[idx];
}

/**
 * Checks whether a normalized pattern could weaken any currently active block rule.
 */
function wouldPatternWeakenActiveBlocks(pattern, config) {
  const patDomain = pattern.split('/')[0];

  // Check if the pattern itself is blocked
  const direct = evaluateUrl(`https://${pattern}`, config, {}, Date.now());
  if (direct.decision === 'block') return true;

  // Check enabled block categories for subdomains covered by pattern (e.g. whatsapp.com covers web.whatsapp.com)
  for (const [catId, catDef] of Object.entries(CATEGORY_CATALOG)) {
    const catCfg = config.categories?.[catId];
    if (!catCfg?.enabled || catCfg.action !== 'block') continue;
    const disabled = new Set(catCfg.disabledDomains || []);
    for (const dom of catDef.domains) {
      if (!disabled.has(dom) && (domainMatches(dom, patDomain) || domainMatches(patDomain, dom))) {
        return true;
      }
    }
  }

  // Check enabled subpath rules if pattern specifies a path matching them
  if (pattern.includes('/')) {
    for (const rule of Object.values(config.subpathRules || {})) {
      if (!rule?.enabled || rule.action !== 'block') continue;
      const pats = Array.isArray(rule.patterns) ? rule.patterns : [rule.pattern];
      for (const p of pats) {
        if (p && (pattern === p || pattern.startsWith(`${p}/`) || p.startsWith(`${pattern}/`))) {
          return true;
        }
      }
    }
  }

  // Check custom block rules
  for (const r of config.customRules || []) {
    if (r.action !== 'block') continue;
    const rDom = r.pattern.split('/')[0];
    if (!pattern.includes('/') && !r.pattern.includes('/')) {
      if (domainMatches(rDom, patDomain) || domainMatches(patDomain, rDom)) return true;
    } else if (pattern.includes('/') && r.pattern.includes('/')) {
      if (pattern === r.pattern || pattern.startsWith(`${r.pattern}/`)) return true;
    }
  }

  return false;
}

/**
 * Validates that a config update does not weaken blocking rules while a Locked Focus Session is active.
 */
function doesConfigWeakenLockedBlocking(prevCfg, nextCfg) {
  // 1. Cannot downgrade strictness or turn off blocking
  if (!nextCfg.blocking.enabled) return true;

  // 2. Cannot disable or downgrade any currently-blocking category, nor add new disabledDomains to it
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

  // 3. Cannot disable any currently-enabled block subpath preset
  for (const [key, prevSub] of Object.entries(prevCfg.subpathRules || {})) {
    if (prevSub?.enabled && prevSub.action === 'block') {
      const nextSub = nextCfg.subpathRules?.[key];
      if (!nextSub?.enabled || nextSub.action !== 'block') return true;
    }
  }

  // 4. Cannot remove or downgrade existing custom block rules
  const nextCustomMap = new Map((nextCfg.customRules || []).map((r) => [r.pattern, r.action]));
  for (const prevRule of prevCfg.customRules || []) {
    if (prevRule.action === 'block' && nextCustomMap.get(prevRule.pattern) !== 'block') {
      return true;
    }
  }

  // 5. Cannot add new allow/pause custom rules that weaken currently blocked domains/paths
  const prevCustomMap = new Map((prevCfg.customRules || []).map((r) => [r.pattern, r.action]));
  for (const nextRule of nextCfg.customRules || []) {
    if (
      (nextRule.action === 'allow' || nextRule.action === 'pause') &&
      prevCustomMap.get(nextRule.pattern) !== nextRule.action &&
      wouldPatternWeakenActiveBlocks(nextRule.pattern, prevCfg)
    ) {
      return true;
    }
  }

  return false;
}

async function reconcileTimersAndRules(alarmName = null) {
  const nowMs = Date.now();
  let snoozeJustEnded = false;
  let shouldAwardFocusMinute = false;

  const updated = await updateConfig((cfg) => {
    const modesBefore = getEffectiveModes(cfg, nowMs);

    // Check active Focus Session expiration (tolerate small early-fire alarm skew)
    if (cfg.session.active && cfg.session.endsAt) {
      if (nowMs + EARLY_SKEW_MS >= cfg.session.endsAt) {
        cfg.session = {
          active: false,
          startedAt: null,
          endsAt: null,
          durationMinutes: 0,
          locked: false
        };
      } else if (alarmName === TICK_ALARM && !modesBefore.snoozed) {
        shouldAwardFocusMinute = true;
      }
    }

    // Clear expired snooze (tolerate small early-fire skew)
    if (cfg.snoozeUntil && nowMs + EARLY_SKEW_MS >= cfg.snoozeUntil) {
      cfg.snoozeUntil = null;
      snoozeJustEnded = true;
    }

    return cfg;
  });

  if (shouldAwardFocusMinute) {
    await recordStatEvent('focusedMinutes', '', 1, nowMs);
  }

  await syncAllRules();
  await updateBadge(updated, nowMs);

  const modesAfter = getEffectiveModes(updated, nowMs);
  const wasBlocking = await getLastBlockingActive();
  await setLastBlockingActive(modesAfter.blockingActive);

  if (snoozeJustEnded || (!wasBlocking && modesAfter.blockingActive)) {
    await sweepOpenTabsForBlocking(nowMs);
    await broadcastStateChanged();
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
  const current = await getConfig();
  const modes = getEffectiveModes(current, nowMs);

  let pattern;
  if (trusted) {
    pattern = normalizePattern(rawPattern);
  } else {
    // Content scripts may ONLY request 'allow' for their own tab's domainKey
    if (action !== 'allow') {
      return { ok: false, error: 'Unauthorized action' };
    }
    const parsedTab = parseTargetUrl(sender?.tab?.url || '');
    if (!parsedTab) return { ok: false, error: 'Invalid tab context' };
    pattern = normalizePattern(parsedTab.domainKey);
    if (current.blocking.strictness === 'friction') {
      return { ok: false, error: 'Use the toolbar popup to allow this site.' };
    }
  }

  if (!pattern) return { ok: false, error: 'Invalid site address' };
  if (!['allow', 'pause', 'block', 'clear'].includes(action)) {
    return { ok: false, error: 'Invalid action' };
  }

  // Strictly protect Locked Focus Sessions against allow, pause, or clear loosening
  if (modes.sessionLocked && (action === 'allow' || action === 'pause' || action === 'clear')) {
    if (wouldPatternWeakenActiveBlocks(pattern, current)) {
      return { ok: false, error: 'The timer is locked until it ends.' };
    }
  }

  // For content script 'allow', also never allow bypassing an active hard block
  if (!trusted && wouldPatternWeakenActiveBlocks(pattern, current)) {
    return { ok: false, error: 'Cannot allow a blocked site from the pause overlay.' };
  }

  const updated = await updateConfig((cfg) => {
    cfg.customRules = (cfg.customRules || []).filter((r) => r.pattern !== pattern);
    if (action !== 'clear') {
      cfg.customRules.unshift({
        id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        pattern,
        action
      });
    }
    return cfg;
  });

  await ensureTickerAlarm();
  await syncAllRules();
  await updateBadge(updated, nowMs);

  if (action === 'block' || action === 'clear') {
    await sweepOpenTabsForBlocking(nowMs);
  }
  await broadcastStateChanged();

  return { ok: true, config: updated, modes: getEffectiveModes(updated, nowMs) };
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
      let fromBlockedTab = false;
      if (!targetUrl && !fromBlockedPage) {
        try {
          const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
          const rawTabUrl = activeTab?.url || '';
          const extracted = extractTargetFromBlockedPage(rawTabUrl);
          if (extracted) {
            targetUrl = extracted;
            fromBlockedTab = true;
          } else {
            targetUrl = rawTabUrl;
          }
        } catch {
          targetUrl = '';
        }
      }

      const siteState = getSiteRuleState(targetUrl, config, modes, nowMs);
      const evaluation = targetUrl ? evaluateUrl(targetUrl, config, sessionState, nowMs) : null;
      return { ok: true, config, modes, todayStats, sessionState, siteState, evaluation, fromBlockedTab };
    }

    case 'EVALUATE_URL': {
      let url = '';
      if (trusted) {
        url = typeof message.url === 'string' ? message.url : '';
      } else {
        // Content scripts can only evaluate their own tab's origin/URL (prevents cross-site probing)
        const tabUrl = sender?.tab?.url || '';
        const reqUrl = typeof message.url === 'string' ? message.url : tabUrl;
        const parsedTab = parseTargetUrl(tabUrl);
        const parsedReq = parseTargetUrl(reqUrl);
        if (parsedTab && parsedReq && parsedTab.url.origin === parsedReq.url.origin) {
          url = reqUrl;
        } else {
          url = tabUrl;
        }
      }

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
        strictness: config.blocking.strictness,
        sessionLocked: modes.sessionLocked,
        canQuickAllow: !modes.sessionLocked && config.blocking.strictness !== 'friction',
        mantra: config.blocking.mantra,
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
          return { ok: false, error: 'The timer is locked until it ends.' };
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
        const pass = await grantDomainPass(domainKey, safeDurationMs, 'block', '', nowMs);
        await recordHourlyVisit(domainKey, nowMs);
        await recordStatEvent('continued', domainKey, 1, nowMs);
        await syncSessionRulesSerialized();
        await chrome.alarms.create(`${PASS_EXPIRE_PREFIX}${domainKey}`, { when: pass.expiresAt });
        await broadcastStateChanged();
        return { ok: true, pass };
      }

      // Pause pass: derive domain strictly from sender.tab.url for content scripts
      let domainKey = '';
      if (trusted) {
        domainKey = normalizePattern(message.domainKey || '');
      } else {
        const parsedTab = parseTargetUrl(sender?.tab?.url || '');
        domainKey = parsedTab ? normalizePattern(parsedTab.domainKey) : '';
      }
      if (!domainKey || domainKey.includes('/')) {
        return { ok: false, error: 'Invalid domainKey' };
      }

      const safeDurationMs = Math.max(
        60_000,
        Math.min(60 * 60_000, Number(message.durationMs) || 300_000)
      );
      const pass = await grantDomainPass(
        domainKey,
        safeDurationMs,
        'pause',
        String(message.intention || ''),
        nowMs
      );
      await recordHourlyVisit(domainKey, nowMs);
      await recordStatEvent('continued', domainKey, 1, nowMs);
      await broadcastStateChanged();
      return { ok: true, pass };
    }

    case 'GRANT_TAB_VISIT_PASS': {
      const tabId = sender?.tab?.id;
      const parsedTab = parseTargetUrl(sender?.tab?.url || '');
      if (!tabId || !parsedTab) return { ok: false, error: 'Invalid tab context' };

      const domainKey = normalizePattern(parsedTab.domainKey);
      if (!domainKey) return { ok: false, error: 'Invalid domain' };

      const tabPass = await grantTabVisitPass(tabId, domainKey, nowMs);
      await recordHourlyVisit(domainKey, nowMs);
      await recordStatEvent('continued', domainKey, 1, nowMs);
      return { ok: true, tabPass };
    }

    case 'RECORD_RESISTED': {
      let domainKey = '';
      if (trusted) {
        domainKey = normalizePattern(message.domainKey || '') || '';
      } else {
        const parsedTab = parseTargetUrl(sender?.tab?.url || '');
        domainKey = parsedTab ? parsedTab.domainKey : '';
      }
      await recordStatEvent('resisted', domainKey, 1, nowMs);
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

      await recordStatEvent('blocked', parsed.domainKey, 1, nowMs);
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

      const current = await getConfig();
      const modes = getEffectiveModes(current, nowMs);
      if (modes.sessionLocked) {
        return { ok: false, error: 'A locked timer is already running.' };
      }

      const durationMinutes = Math.max(1, Math.min(480, Math.round(Number(message.durationMinutes) || 25)));
      const locked = Boolean(message.locked);
      const endsAt = nowMs + durationMinutes * 60_000;

      if (locked) {
        await revokeAllBlockPasses(nowMs);
      }

      const updated = await updateConfig((cfg) => {
        cfg.snoozeUntil = null;
        cfg.blocking.enabled = true;
        cfg.session = {
          active: true,
          startedAt: nowMs,
          endsAt,
          durationMinutes,
          locked
        };
        return cfg;
      });

      await ensureTickerAlarm();
      await chrome.alarms.create(SESSION_END_ALARM, { when: endsAt });
      await syncAllRules();
      await updateBadge(updated, nowMs);
      await setLastBlockingActive(true);
      await sweepOpenTabsForBlocking(nowMs);
      await broadcastStateChanged();
      return { ok: true, config: updated, modes: getEffectiveModes(updated, nowMs) };
    }

    case 'END_SESSION': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const current = await getConfig();
      const modes = getEffectiveModes(current, nowMs);
      if (modes.sessionLocked) {
        return { ok: false, error: "A locked timer can't be ended early." };
      }

      const updated = await updateConfig((cfg) => {
        cfg.session = {
          active: false,
          startedAt: null,
          endsAt: null,
          durationMinutes: 0,
          locked: false
        };
        return cfg;
      });

      await chrome.alarms.clear(SESSION_END_ALARM);
      await syncAllRules();
      await updateBadge(updated, nowMs);
      await setLastBlockingActive(getEffectiveModes(updated, nowMs).blockingActive);
      await broadcastStateChanged();
      return { ok: true, config: updated, modes: getEffectiveModes(updated, nowMs) };
    }

    case 'SNOOZE': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const current = await getConfig();
      const modes = getEffectiveModes(current, nowMs);
      if (modes.sessionLocked) {
        return { ok: false, error: "You can't snooze a locked timer." };
      }

      const minutes = Math.max(1, Math.min(60, Number(message.minutes) || 5));
      const snoozeUntil = nowMs + minutes * 60_000;

      const updated = await updateConfig((cfg) => {
        cfg.snoozeUntil = snoozeUntil;
        return cfg;
      });

      await ensureTickerAlarm();
      await chrome.alarms.create(SNOOZE_END_ALARM, { when: snoozeUntil });
      await syncAllRules();
      await updateBadge(updated, nowMs);
      await setLastBlockingActive(false);
      await broadcastStateChanged();
      return { ok: true, config: updated, modes: getEffectiveModes(updated, nowMs) };
    }

    case 'CANCEL_SNOOZE': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const updated = await updateConfig((cfg) => {
        cfg.snoozeUntil = null;
        return cfg;
      });

      await chrome.alarms.clear(SNOOZE_END_ALARM);
      await syncAllRules();
      await updateBadge(updated, nowMs);
      const nextModes = getEffectiveModes(updated, nowMs);
      await setLastBlockingActive(nextModes.blockingActive);
      await sweepOpenTabsForBlocking(nowMs);
      await broadcastStateChanged();
      return { ok: true, config: updated, modes: nextModes };
    }

    case 'UPDATE_CONFIG': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };

      const current = await getConfig();
      const modes = getEffectiveModes(current, nowMs);
      const nextRaw = message.config;
      if (!nextRaw || typeof nextRaw !== 'object') {
        return { ok: false, error: 'Missing config payload' };
      }

      const candidate = saveConfigPreviewSanitized(nextRaw, current, modes);
      if (!candidate.ok) {
        return candidate;
      }

      const saved = await saveConfig(candidate.config);
      if (!saved.session.active) {
        await chrome.alarms.clear(SESSION_END_ALARM);
      }
      if (!saved.snoozeUntil) {
        await chrome.alarms.clear(SNOOZE_END_ALARM);
      }
      await ensureTickerAlarm();
      await syncAllRules();
      await updateBadge(saved, nowMs);

      const nextModes = getEffectiveModes(saved, nowMs);
      await setLastBlockingActive(nextModes.blockingActive);
      if (nextModes.blockingActive) {
        await sweepOpenTabsForBlocking(nowMs);
      }
      await broadcastStateChanged();
      return { ok: true, config: saved, modes: nextModes };
    }

    case 'CLEAR_STATS': {
      if (!trusted) return { ok: false, error: 'Unauthorized' };
      await chrome.storage.local.set({ stats: {} });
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

function saveConfigPreviewSanitized(nextRaw, current, modes) {
  const next = mergeConfig(nextRaw);

  if (modes.sessionLocked) {
    next.session = current.session;
    next.snoozeUntil = null;
    next.blocking.enabled = true;
    next.blocking.strictness = current.blocking.strictness;

    if (doesConfigWeakenLockedBlocking(current, next)) {
      return {
        ok: false,
        error: "You can't loosen blocking while a locked timer is running."
      };
    }
  }

  return { ok: true, config: next };
}

// ============================================================================
// Top-level Synchronous Event Listener Registration (Required for MV3)
// ============================================================================

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    const { config, isFreshInstall } = await initializeConfigIfMissing();
    await ensureTickerAlarm();
    await syncAllRules();
    await updateBadge(config);
    await setLastBlockingActive(getEffectiveModes(config).blockingActive);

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

// React to external storage edits (serialized through coalesced single-flight queues)
chrome.storage.onChanged.addListener(async (changes, areaName) => {
  try {
    if (areaName === 'local' && changes.config) {
      const { config } = await syncAllRules();
      await updateBadge(config);
    } else if (areaName === 'session' && changes.passes) {
      await syncSessionRulesSerialized();
    }
  } catch (err) {
    console.error('[Still] storage.onChanged error:', err);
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
      await syncSessionRulesSerialized();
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
    const current = await getConfig();
    const modes = getEffectiveModes(current, nowMs);

    if (command === 'toggle-blocking') {
      if (modes.sessionLocked) return;

      const turningOff = modes.blockingActive;
      // In Mindful Friction mode, do not allow instant silent disable via shortcut
      if (turningOff && current.blocking.strictness === 'friction') {
        return;
      }

      const updated = await updateConfig((cfg) => {
        cfg.snoozeUntil = null;
        if (turningOff) {
          cfg.blocking.enabled = false;
          if (cfg.session.active && !cfg.session.locked) {
            cfg.session = { active: false, startedAt: null, endsAt: null, durationMinutes: 0, locked: false };
          }
        } else {
          cfg.blocking.enabled = true;
          cfg.blocking.mode = 'always';
        }
        return cfg;
      });

      await ensureTickerAlarm();
      if (!updated.session.active) {
        await chrome.alarms.clear(SESSION_END_ALARM);
      }
      await syncAllRules();
      await updateBadge(updated, nowMs);
      const nextModes = getEffectiveModes(updated, nowMs);
      await setLastBlockingActive(nextModes.blockingActive);
      if (nextModes.blockingActive) {
        await sweepOpenTabsForBlocking(nowMs);
      }
      await broadcastStateChanged();
    } else if (command === 'toggle-pause-all') {
      const updated = await updateConfig((cfg) => {
        cfg.pause.pauseAllWebsites = !cfg.pause.pauseAllWebsites;
        if (cfg.pause.pauseAllWebsites) {
          cfg.pause.enabled = true;
        }
        return cfg;
      });
      await ensureTickerAlarm();
      await updateBadge(updated, nowMs);
      await broadcastStateChanged();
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
      console.error('[Still] onMessage error:', err);
      sendResponse({ ok: false, error: err?.message || 'Unexpected error' });
    }
  })();
  return true;
});
