/**
 * Compiles Still configuration and temporary emergency passes into
 * Chrome Manifest V3 declarativeNetRequest rules (RE2 regex compatible).
 *
 * Priority bands (100% aligned with matcher.js findMatchedRule):
 *   1            -> Category domain blocks (redirect)
 *   10 + depth   -> Custom domain Block (redirect) / Custom domain Pause (allow)
 *   40           -> Explicit Custom domain Allow (allow)
 *   50           -> Session Emergency Block Pass (allow — beats domain blocks, stays BELOW subpath blocks)
 *   100 + len    -> Sub-path Presets & Custom path Block/Pause (longest path wins)
 *   200 + len    -> Explicit Custom path Allow (allow)
 */

import { CATEGORY_CATALOG } from './defaults.js';
import { normalizePattern } from './matcher.js';
import { getEffectiveModes } from './schedule.js';

const MAX_REGEX_RULES = 950;

/** Escapes special regex metacharacters for RE2 regexFilter strings. */
export function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds a valid RE2 regexFilter matching a normalized domain or domain/path pattern,
 * including optional userinfo@, subdomains, FQDN trailing dot, and non-default ports.
 */
export function patternToRegexFilter(pattern) {
  const slashIdx = pattern.indexOf('/');
  let domain = (slashIdx === -1 ? pattern : pattern.slice(0, slashIdx)).toLowerCase().replace(/\.$/, '');
  if (domain.startsWith('www.') && domain.split('.').length >= 3) {
    domain = domain.slice(4);
  }
  const path = slashIdx === -1 ? '' : pattern.slice(slashIdx).toLowerCase();

  const escapedDomain = escapeRegex(domain);
  const hostPart = `^https?://([^/@]+@)?([^/@:]+\\.)?${escapedDomain}\\.?(:[0-9]+)?`;
  if (!path) {
    return `${hostPart}(/.*|\\?.*|#.*)?$`;
  }
  const escapedPath = escapeRegex(path);
  return `${hostPart}${escapedPath}(/.*|\\?.*|#.*)?$`;
}

/**
 * Builds a compact urlFilter (non-regex) for plain allow rules to conserve
 * Chrome's 1,000 regex-rule quota.
 */
function patternToAllowUrlFilter(pattern) {
  if (pattern.includes('/')) {
    return `||${pattern}`;
  }
  return `||${pattern}^`;
}

function getSubpathPatterns(rule) {
  if (Array.isArray(rule?.patterns) && rule.patterns.length > 0) {
    return rule.patterns;
  }
  return rule?.pattern ? [rule.pattern] : [];
}

function clampPathBonus(pattern) {
  return Math.min(80, Math.max(1, pattern.length));
}

function domainDepthBonus(domain) {
  return Math.min(20, Math.max(1, domain.split('.').length));
}

/**
 * Compiles active dynamic rules for chrome.declarativeNetRequest.updateDynamicRules().
 */
export function compileDynamicRules(config, blockedPageBaseUrl, nowMs = Date.now()) {
  const modes = getEffectiveModes(config, nowMs);
  if (!modes.blockingActive) {
    return [];
  }

  const categoryDomainBlocks = new Set();
  const subpathPresetBlocks = new Set();

  // Deduplicate normalized custom rules (first entry wins, matching matcher.js)
  const customMap = new Map();
  for (const rule of config?.customRules || []) {
    if (!rule?.pattern) continue;
    const norm = normalizePattern(rule.pattern);
    if (!norm || customMap.has(norm)) continue;
    if (rule.action === 'allow' || rule.action === 'block' || rule.action === 'pause') {
      customMap.set(norm, rule.action);
    }
  }

  // 1. Built-in categories set to 'block'
  for (const [catId, catDef] of Object.entries(CATEGORY_CATALOG)) {
    const catCfg = config?.categories?.[catId];
    if (!catCfg?.enabled || catCfg.action !== 'block') continue;
    const disabled = new Set(
      (catCfg.disabledDomains || [])
        .filter((d) => typeof d === 'string')
        .map((d) => d.toLowerCase())
    );
    for (const domain of catDef.domains) {
      const lower = domain.toLowerCase();
      if (!disabled.has(lower) && !customMap.has(lower)) {
        categoryDomainBlocks.add(lower);
      }
    }
  }

  // 2. Sub-path preset rules set to 'block'
  for (const rule of Object.values(config?.subpathRules || {})) {
    if (!rule?.enabled || rule.action !== 'block') continue;
    for (const pat of getSubpathPatterns(rule)) {
      const norm = normalizePattern(pat);
      if (norm && !customMap.has(norm)) {
        subpathPresetBlocks.add(norm);
      }
    }
  }

  const redirectBase = `${blockedPageBaseUrl}?target=\\0`;
  const rules = [];
  let nextId = 1;
  let regexCount = 0;

  function addRedirectRule(pattern, priority) {
    if (regexCount >= MAX_REGEX_RULES) return;
    regexCount += 1;
    rules.push({
      id: nextId++,
      priority,
      action: {
        type: 'redirect',
        redirect: { regexSubstitution: redirectBase }
      },
      condition: {
        regexFilter: patternToRegexFilter(pattern),
        isUrlFilterCaseSensitive: false,
        resourceTypes: ['main_frame']
      }
    });
  }

  function addAllowRule(pattern, priority) {
    rules.push({
      id: nextId++,
      priority,
      action: { type: 'allow' },
      condition: {
        urlFilter: patternToAllowUrlFilter(pattern),
        isUrlFilterCaseSensitive: false,
        resourceTypes: ['main_frame']
      }
    });
  }

  // Tier 1: Category domain blocks (priority 1)
  for (const domain of categoryDomainBlocks) {
    addRedirectRule(domain, 1);
  }

  // Tier 2: Custom domain rules & Tier 3/4/5 path rules
  for (const [pattern, action] of customMap.entries()) {
    const isPath = pattern.includes('/');

    if (!isPath) {
      if (action === 'block') {
        addRedirectRule(pattern, 10 + domainDepthBonus(pattern));
      } else if (action === 'pause') {
        // Slightly below a same-depth block, above shorter parent blocks
        addAllowRule(pattern, 10 + domainDepthBonus(pattern));
      } else if (action === 'allow') {
        addAllowRule(pattern, 40);
      }
    } else {
      const pathBonus = clampPathBonus(pattern);
      if (action === 'block') {
        addRedirectRule(pattern, 100 + pathBonus);
      } else if (action === 'pause') {
        addAllowRule(pattern, 100 + pathBonus);
      } else if (action === 'allow') {
        addAllowRule(pattern, 200 + pathBonus);
      }
    }
  }

  // Sub-path preset blocks (priority 100 + length, beats domain allow 40 & emergency pass 50)
  for (const pathPattern of subpathPresetBlocks) {
    addRedirectRule(pathPattern, 100 + clampPathBonus(pathPattern));
  }

  return rules;
}

/**
 * Compiles temporary session allow rules (priority 50) for active emergency
 * passes on hard-blocked domains.
 * - Priority 50 beats all domain blocks (1..40) while staying BELOW subpath blocks (100+).
 * - Suppressed completely while a Locked Focus Session is active.
 * - Uses urlFilter (zero regex-quota cost) and validates domainKey strictly.
 */
export function compileSessionPassRules(passes = {}, nowMs = Date.now(), sessionLocked = false) {
  if (sessionLocked) return [];

  const rules = [];
  let nextId = 50000;

  for (const [rawKey, pass] of Object.entries(passes || {})) {
    if (!pass || pass.passType !== 'block' || pass.expiresAt <= nowMs) continue;
    const domainKey = normalizePattern(rawKey);
    if (!domainKey || domainKey.includes('/')) continue;

    rules.push({
      id: nextId++,
      priority: 50,
      action: { type: 'allow' },
      condition: {
        urlFilter: patternToAllowUrlFilter(domainKey),
        isUrlFilterCaseSensitive: false,
        resourceTypes: ['main_frame']
      }
    });
  }

  return rules;
}
