/**
 * Pure URL normalization, safe-list detection, escalation math, and
 * deterministic rule evaluation engine.
 *
 * Precedence order (shared strictly with dnr-compiler.js):
 *   1. Explicit Custom path Allow (e.g. youtube.com/shorts/allowed-id)
 *   2. Path-specific Block / Pause rules (custom path rules + subpath presets, longest pattern wins)
 *   3. Explicit Custom domain Allow (overrides domain blocks & Pause-All, preserves subpath blocks)
 *   4. Domain-only Custom Block / Pause (longest/most specific subdomain wins)
 *   5. Enabled Category Rules (Block > Pause)
 */

import {
  AUTH_HOST_PREFIXES,
  AUTH_HOSTS,
  AUTH_PATH_REGEX,
  CATEGORY_CATALOG,
  SEARCH_ENGINE_HOSTS
} from './defaults.js';
import { getEffectiveModes } from './schedule.js';

/**
 * Strips protocol, leading www. (only on 3+ label hosts), query string, hash,
 * trailing FQDN dot, and trailing slash. Returns normalized "domain" or "domain/path", or null.
 */
export function normalizePattern(rawInput) {
  if (typeof rawInput !== 'string') return null;
  let value = rawInput.trim();
  if (!value || value.length > 250 || /\s/.test(value)) return null;
  if (!/^[\x21-\x7e]+$/.test(value)) return null;

  value = value.replace(/^\*\./, '');

  const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  let parsed;
  try {
    parsed = new URL(withProto);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  let host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('www.') && host.split('.').length >= 3) {
    host = host.slice(4);
  }
  if (!host || (!host.includes('.') && host !== 'localhost')) return null;

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath && cleanPath !== '/') {
    return `${host}${cleanPath.toLowerCase()}`;
  }
  return host;
}

/**
 * Parses an actual browser URL into host + normalized path.
 * Returns null for non-http(s) URLs (chrome://, about:, file://, extension pages).
 */
export function parseTargetUrl(urlString) {
  if (typeof urlString !== 'string' || !urlString) return null;
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const path = parsed.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  return {
    url: parsed,
    host,
    domainKey: getDomainPassKey(host),
    path,
    searchParams: parsed.searchParams
  };
}

/**
 * Strips common mobile/www host prefixes ONLY when there are at least 3 labels
 * (so www.youtube.com -> youtube.com, while mobile.de stays mobile.de and m.me stays m.me).
 */
export function getDomainPassKey(host) {
  if (!host || typeof host !== 'string') return '';
  const clean = host.toLowerCase().replace(/\.$/, '');
  if (clean.split('.').length >= 3) {
    return clean.replace(/^(www|m|mobile)\./, '');
  }
  return clean;
}

/**
 * Checks whether a hostname matches a domain pattern (exact or subdomain).
 */
export function domainMatches(host, patternDomain) {
  if (!host || !patternDomain) return false;
  const h = host.toLowerCase().replace(/\.$/, '');
  let p = patternDomain.toLowerCase().replace(/\.$/, '');
  if (p.startsWith('www.') && p.split('.').length >= 3) {
    p = p.slice(4);
  }
  return h === p || h.endsWith(`.${p}`);
}

/**
 * Checks whether a parsed URL matches a normalized pattern ("domain" or "domain/path").
 */
export function patternMatches(parsedUrl, pattern) {
  if (!parsedUrl || !pattern) return false;
  const slashIdx = pattern.indexOf('/');
  const patternDomain = slashIdx === -1 ? pattern : pattern.slice(0, slashIdx);
  const patternPath = slashIdx === -1 ? '' : pattern.slice(slashIdx);

  if (!domainMatches(parsedUrl.host, patternDomain)) return false;
  if (!patternPath) return true;

  return parsedUrl.path === patternPath || parsedUrl.path.startsWith(`${patternPath}/`);
}

function isLocalhostOrPrivate(host) {
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.localhost') ||
    host.endsWith('.test')
  ) {
    return true;
  }
  if (
    /^127\.\d+\.\d+\.\d+$/.test(host) ||
    /^192\.168\.\d+\.\d+$/.test(host) ||
    /^10\.\d+\.\d+\.\d+$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host)
  ) {
    return true;
  }
  return false;
}

function isAuthFlowUrl(parsedUrl) {
  const { host, path, searchParams } = parsedUrl;

  if (AUTH_HOSTS.some((authHost) => domainMatches(host, authHost))) {
    return true;
  }

  if (AUTH_HOST_PREFIXES.some((prefix) => host.startsWith(prefix))) {
    return true;
  }

  if (AUTH_PATH_REGEX.test(path)) {
    return true;
  }

  // OAuth / OIDC callback query parameter signatures
  if (
    searchParams.has('oauth_token') ||
    searchParams.has('id_token') ||
    searchParams.has('SAMLResponse') ||
    searchParams.has('samlresponse') ||
    (searchParams.has('code') && (searchParams.has('state') || searchParams.has('scope'))) ||
    (searchParams.has('client_id') && searchParams.has('redirect_uri'))
  ) {
    return true;
  }

  return false;
}

function isSearchEngineUrl(parsedUrl) {
  const { host, path } = parsedUrl;

  // Regional Google search domains (google.com, google.co.uk, etc.) on root or /search
  if (/^(www\.)?google\.[a-z.]{2,6}$/.test(host)) {
    return path === '/' || path === '/search' || path === '/webhp';
  }

  return SEARCH_ENGINE_HOSTS.some((seHost) => domainMatches(host, seHost));
}

/**
 * Determines whether a URL is safe-listed from Mindful Pause (and Pause-All).
 * When allowExplicitCustomOverride is true (explicit user custom Pause rule),
 * localhost and search engines are NOT silently skipped, while OAuth flows remain protected.
 */
export function isSafeListedUrl(urlString, pauseConfig = {}, options = {}) {
  const parsed = typeof urlString === 'string' ? parseTargetUrl(urlString) : urlString;
  if (!parsed) return true;

  const isExplicitCustomPause = Boolean(options.isExplicitCustomPause);

  if (!isExplicitCustomPause && pauseConfig.skipLocalhost !== false && isLocalhostOrPrivate(parsed.host)) {
    return true;
  }

  if (pauseConfig.skipAuthFlows !== false && isAuthFlowUrl(parsed)) {
    return true;
  }

  if (!isExplicitCustomPause && pauseConfig.skipSearchEngines !== false && isSearchEngineUrl(parsed)) {
    return true;
  }

  return false;
}

/**
 * Computes escalating wait seconds based on recent visits within the last hour.
 */
export function computeWaitSeconds(baseDurationSec, visitsInLastHour = 0, escalatingEnabled = true) {
  const base = Math.max(1, Number(baseDurationSec) || 5);
  if (!escalatingEnabled || visitsInLastHour <= 0) return base;
  const maxCap = Math.max(15, base * 3);
  return Math.min(maxCap, base + visitsInLastHour * 3);
}

function getSubpathPatterns(rule) {
  if (Array.isArray(rule?.patterns) && rule.patterns.length > 0) {
    return rule.patterns;
  }
  return rule?.pattern ? [rule.pattern] : [];
}

/**
 * Finds the highest-priority explicit rule matching parsedUrl.
 *
 * Unified Precedence (identical to dnr-compiler.js):
 *   1. Custom path Allow (e.g. youtube.com/shorts/allowed)
 *   2. Path-specific rules: Custom path Block/Pause + Sub-path presets (longest pattern wins; Block > Pause on tie)
 *   3. Custom domain Allow (overrides domain blocks & Pause-All, preserves subpath blocks)
 *   4. Custom domain Block/Pause (longest/most specific subdomain wins; Block > Pause on tie)
 *   5. Enabled Category rules (Block > Pause)
 */
export function findMatchedRule(parsedUrl, config) {
  const customRules = Array.isArray(config?.customRules) ? config.customRules : [];

  // 1. Explicit Custom PATH Allow
  const pathAllowMatches = customRules
    .filter((r) => r && r.action === 'allow' && r.pattern?.includes('/') && patternMatches(parsedUrl, r.pattern))
    .sort((a, b) => b.pattern.length - a.pattern.length);
  if (pathAllowMatches.length > 0) {
    return {
      action: 'allow',
      source: 'custom-allow',
      label: 'Allowed by you',
      pattern: pathAllowMatches[0].pattern,
      isSubpath: true
    };
  }

  // 2. Path-specific Block / Pause (Sub-path presets + Custom path rules)
  const pathCandidates = [];
  for (const [key, rule] of Object.entries(config?.subpathRules || {})) {
    if (!rule?.enabled) continue;
    for (const pat of getSubpathPatterns(rule)) {
      if (patternMatches(parsedUrl, pat)) {
        pathCandidates.push({
          action: rule.action || 'block',
          source: `subpath:${key}`,
          label: pat,
          pattern: pat,
          isSubpath: true
        });
      }
    }
  }
  for (const r of customRules) {
    if (!r || (r.action !== 'block' && r.action !== 'pause') || !r.pattern?.includes('/')) continue;
    if (patternMatches(parsedUrl, r.pattern)) {
      pathCandidates.push({
        action: r.action,
        source: 'custom',
        label: 'Added by you',
        pattern: r.pattern,
        isSubpath: true
      });
    }
  }
  if (pathCandidates.length > 0) {
    pathCandidates.sort((a, b) => {
      if (b.pattern.length !== a.pattern.length) return b.pattern.length - a.pattern.length;
      if (a.action === b.action) return 0;
      return a.action === 'block' ? -1 : 1;
    });
    return pathCandidates[0];
  }

  // 3. Explicit Custom DOMAIN Allow (overrides domain blocks, does NOT disable subpath blocks above)
  const domainAllowMatches = customRules
    .filter((r) => r && r.action === 'allow' && r.pattern && !r.pattern.includes('/') && patternMatches(parsedUrl, r.pattern))
    .sort((a, b) => b.pattern.length - a.pattern.length);
  if (domainAllowMatches.length > 0) {
    return {
      action: 'allow',
      source: 'custom-allow',
      label: 'Allowed by you',
      pattern: domainAllowMatches[0].pattern,
      isSubpath: false
    };
  }

  // 4. Domain-only Custom Block / Pause (most specific subdomain wins)
  const domainCustomMatches = customRules
    .filter(
      (r) =>
        r &&
        (r.action === 'block' || r.action === 'pause') &&
        r.pattern &&
        !r.pattern.includes('/') &&
        patternMatches(parsedUrl, r.pattern)
    )
    .sort((a, b) => {
      const aDepth = a.pattern.split('.').length;
      const bDepth = b.pattern.split('.').length;
      if (bDepth !== aDepth) return bDepth - aDepth;
      if (b.pattern.length !== a.pattern.length) return b.pattern.length - a.pattern.length;
      if (a.action === b.action) return 0;
      return a.action === 'block' ? -1 : 1;
    });
  if (domainCustomMatches.length > 0) {
    return {
      action: domainCustomMatches[0].action,
      source: 'custom',
      label: 'Added by you',
      pattern: domainCustomMatches[0].pattern,
      isSubpath: false
    };
  }

  // 5. Enabled Built-in Categories
  let categoryPauseMatch = null;
  for (const [catId, catDef] of Object.entries(CATEGORY_CATALOG)) {
    const catCfg = config?.categories?.[catId];
    if (!catCfg?.enabled || (catCfg.action !== 'block' && catCfg.action !== 'pause')) {
      continue;
    }
    const disabled = new Set(
      (catCfg.disabledDomains || [])
        .filter((d) => typeof d === 'string')
        .map((d) => d.toLowerCase())
    );
    const matchedDomain = catDef.domains.find(
      (d) => !disabled.has(d.toLowerCase()) && domainMatches(parsedUrl.host, d)
    );
    if (matchedDomain) {
      const matchObj = {
        action: catCfg.action,
        source: `category:${catId}`,
        label: catDef.label,
        pattern: matchedDomain,
        isSubpath: false
      };
      if (catCfg.action === 'block') return matchObj;
      if (!categoryPauseMatch) categoryPauseMatch = matchObj;
    }
  }

  return categoryPauseMatch;
}

/**
 * Evaluates a URL against full config + ephemeral session state (+ optional tabId for tab-scoped passes).
 */
export function evaluateUrl(urlString, config, sessionState = {}, nowMs = Date.now(), tabId = null) {
  const parsed = parseTargetUrl(urlString);
  if (!parsed) {
    return { decision: 'allow', reason: 'internal', domain: '', domainKey: '', matchedRule: null };
  }

  const modes = getEffectiveModes(config, nowMs);
  if (modes.snoozed) {
    return {
      decision: 'allow',
      reason: 'snoozed',
      domain: parsed.host,
      domainKey: parsed.domainKey,
      matchedRule: null
    };
  }

  const matched = findMatchedRule(parsed, config);
  const passes = sessionState?.passes || {};
  const activePass = passes[parsed.domainKey];
  const hasValidPass = Boolean(activePass && activePass.expiresAt > nowMs);

  const tabPass = tabId != null ? sessionState?.tabPasses?.[String(tabId)] : null;
  const hasValidTabPass = Boolean(tabPass && tabPass.domainKey === parsed.domainKey);

  // Explicit Allowlist always wins within its tier (path allow > path rules > domain allow)
  if (matched?.action === 'allow') {
    return {
      decision: 'allow',
      reason: 'allowlist',
      domain: parsed.host,
      domainKey: parsed.domainKey,
      matchedRule: matched
    };
  }

  // Hard Block check
  if (matched?.action === 'block' && modes.blockingActive) {
    const isSubpathRule = Boolean(matched.isSubpath);
    // Locked sessions NEVER honor emergency block passes, and domain passes never bypass subpath blocks
    const hasBlockPass =
      !modes.sessionLocked && hasValidPass && activePass.passType === 'block' && !isSubpathRule;
    if (hasBlockPass) {
      return {
        decision: 'allow',
        reason: 'emergency-pass',
        domain: parsed.host,
        domainKey: parsed.domainKey,
        matchedRule: matched,
        passExpiresAt: activePass.expiresAt,
        passDurationMs: activePass.durationMs
      };
    }

    return {
      decision: 'block',
      reason: matched.source,
      domain: parsed.host,
      domainKey: parsed.domainKey,
      matchedRule: matched
    };
  }

  // Mindful Pause check (site/category pause rule OR global Pause All Websites)
  const shouldPauseByRule = matched?.action === 'pause' && modes.pauseActive;
  const shouldPauseByGlobal = modes.pauseAllActive;

  if (shouldPauseByRule || shouldPauseByGlobal) {
    const isExplicitCustomPause = Boolean(shouldPauseByRule && matched?.source === 'custom');
    if (isSafeListedUrl(parsed, config?.pause, { isExplicitCustomPause })) {
      return {
        decision: 'allow',
        reason: 'safelist',
        domain: parsed.host,
        domainKey: parsed.domainKey,
        matchedRule: matched
      };
    }

    if (hasValidTabPass) {
      return {
        decision: 'allow',
        reason: 'tab-visit-pass',
        domain: parsed.host,
        domainKey: parsed.domainKey,
        matchedRule: matched
      };
    }

    if (hasValidPass) {
      return {
        decision: 'allow',
        reason: 'active-pass',
        domain: parsed.host,
        domainKey: parsed.domainKey,
        matchedRule: matched,
        passExpiresAt: activePass.expiresAt,
        passDurationMs: activePass.durationMs
      };
    }

    const oneHourAgo = nowMs - 60 * 60 * 1000;
    const rawVisits = sessionState?.hourlyVisits?.[parsed.domainKey] || [];
    const recentVisits = rawVisits.filter((ts) => ts >= oneHourAgo);
    const waitSeconds = computeWaitSeconds(
      config?.pause?.durationSec ?? 5,
      recentVisits.length,
      config?.pause?.escalatingDelay !== false
    );

    return {
      decision: 'pause',
      reason: shouldPauseByRule ? matched.source : 'pause-all',
      domain: parsed.host,
      domainKey: parsed.domainKey,
      matchedRule: matched,
      waitSeconds,
      visitCountInHour: recentVisits.length + 1
    };
  }

  return {
    decision: 'allow',
    reason: 'default',
    domain: parsed.host,
    domainKey: parsed.domainKey,
    matchedRule: matched
  };
}

/**
 * Returns accurate UI state for the popup's 3-way current-site bar & blocked.js,
 * reflecting active modes, safe-listing, and sub-path match flags.
 */
export function getSiteRuleState(urlString, config, modesArg = null, nowMs = Date.now()) {
  const parsed = parseTargetUrl(urlString);
  if (!parsed) {
    return {
      supported: false,
      domain: '',
      domainKey: '',
      state: 'allow',
      pattern: '',
      isSubpath: false,
      isSafeListed: false
    };
  }

  const modes = modesArg || getEffectiveModes(config, nowMs);
  const matched = findMatchedRule(parsed, config);
  const isExplicitCustomPause = Boolean(matched?.action === 'pause' && matched?.source === 'custom');
  const safeListed = isSafeListedUrl(parsed, config?.pause, { isExplicitCustomPause });

  if (!matched) {
    if (safeListed && modes.pauseAllActive) {
      return {
        supported: true,
        domain: parsed.host,
        domainKey: parsed.domainKey,
        state: 'allow',
        pattern: '',
        isSubpath: false,
        isSafeListed: true,
        isExplicit: false,
        label: 'Never paused'
      };
    }

    const pauseAllOn = Boolean(modes.pauseAllActive);
    return {
      supported: true,
      domain: parsed.host,
      domainKey: parsed.domainKey,
      state: pauseAllOn ? 'pause' : 'allow',
      pattern: '',
      isSubpath: false,
      isSafeListed: safeListed,
      isExplicit: false,
      label: modes.snoozed
        ? 'Snoozed'
        : pauseAllOn
          ? 'Paused with every other site'
          : 'Allowed'
    };
  }

  let label = matched.label;
  if (modes.snoozed) {
    label = `${matched.label} (snoozed)`;
  } else if (matched.action === 'block' && !modes.blockingActive) {
    label = `${matched.label} (blocking is off)`;
  } else if (matched.action === 'pause' && !modes.pauseActive) {
    label = `${matched.label} (pause is off)`;
  } else if (matched.action === 'pause' && safeListed) {
    label = 'Never paused';
  }

  return {
    supported: true,
    domain: parsed.host,
    domainKey: parsed.domainKey,
    state: matched.action,
    pattern: matched.pattern || '',
    isSubpath: Boolean(matched.isSubpath),
    isSafeListed: safeListed,
    isExplicit: matched.source.startsWith('custom'),
    label
  };
}
