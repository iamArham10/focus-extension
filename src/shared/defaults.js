/**
 * Default configuration, curated distraction catalogs, safe-list heuristics,
 * and rotating mindful prompts for Still.
 */

const CONFIG_VERSION = 1;

export const CATEGORY_CATALOG = {
  social: {
    id: 'social',
    label: 'Social media',
    description: 'Facebook, Instagram, Reddit, TikTok, X',
    domains: [
      'x.com',
      'twitter.com',
      'instagram.com',
      'facebook.com',
      'tiktok.com',
      'reddit.com',
      'threads.com',
      'threads.net',
      'snapchat.com',
      'pinterest.com',
      'tumblr.com',
      'bsky.app'
    ]
  },
  video: {
    id: 'video',
    label: 'Video',
    description: 'YouTube, Netflix, Twitch',
    domains: [
      'youtube.com',
      'twitch.tv',
      'netflix.com',
      'kick.com',
      'primevideo.com',
      'hulu.com',
      'vimeo.com'
    ]
  },
  messaging: {
    id: 'messaging',
    label: 'Messaging and forums',
    description: 'Discord, WhatsApp, LinkedIn, Quora',
    domains: [
      'discord.com',
      'web.whatsapp.com',
      'web.telegram.org',
      'linkedin.com',
      'news.ycombinator.com',
      'quora.com'
    ]
  },
  news: {
    id: 'news',
    label: 'News and entertainment',
    description: 'CNN, BBC, New York Times, 9GAG',
    domains: [
      'cnn.com',
      'bbc.com',
      'nytimes.com',
      'buzzfeed.com',
      '9gag.com',
      'imgur.com',
      'espn.com',
      'theguardian.com'
    ]
  },
  shopping: {
    id: 'shopping',
    label: 'Shopping and games',
    description: 'Amazon, eBay, Steam, Chess.com',
    domains: [
      'amazon.com',
      'ebay.com',
      'store.steampowered.com',
      'chess.com',
      'roblox.com',
      'etsy.com'
    ]
  }
};

export const SUBPATH_PRESETS = {
  youtubeShorts: { label: 'YouTube Shorts', patterns: ['youtube.com/shorts'] },
  instagramReels: { label: 'Instagram Reels', patterns: ['instagram.com/reels', 'instagram.com/reel'] },
  facebookReels: { label: 'Facebook Reels', patterns: ['facebook.com/reel', 'facebook.com/reels'] }
};

/**
 * The windows behind "Log in with Facebook", X and Reddit buttons on other sites. Blocking the
 * social network shouldn't lock people out of those. They only ask for permission: no feed.
 */
export const SIGN_IN_PAGES = [
  'facebook.com/dialog/oauth',
  // Facebook puts its API version in the address
  ...Array.from({ length: 30 }, (_, i) => `facebook.com/v${i + 15}.0/dialog/oauth`),
  'x.com/i/oauth2/authorize',
  'twitter.com/i/oauth2/authorize',
  'api.x.com/oauth',
  'api.twitter.com/oauth',
  'reddit.com/api/v1/authorize'
];

/** Never covered by "pause every website": a pause screen could interrupt a payment. */
export const PAYMENT_PAGES = [
  'checkout.stripe.com',
  'hooks.stripe.com',
  'pay.google.com',
  'paypal.com/checkoutnow',
  'paypal.com/webapps/hermes'
];

export const AUTH_HOSTS = [
  'accounts.google.com',
  'accounts.youtube.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'idmsa.apple.com',
  'auth0.com',
  'okta.com',
  'onelogin.com',
  'duosecurity.com',
  'clerk.accounts.dev'
];

// Note: omits bare 'id.' to avoid false-positiving Indonesian subdomains like id.wikipedia.org
export const AUTH_HOST_PREFIXES = ['auth.', 'oauth.', 'sso.', 'login.', 'signin.'];

export const AUTH_PATH_REGEX =
  /(^|\/)(oauth2?|authorize|auth|callback|login|sign-?in|sso|saml|oidc|magic-link)(\/|$)/i;

export const SEARCH_ENGINE_HOSTS = [
  'duckduckgo.com',
  'bing.com',
  'search.brave.com',
  'kagi.com',
  'ecosia.org',
  'startpage.com',
  'search.yahoo.com',
  'perplexity.ai'
];

export const MINDFUL_PROMPTS = [
  'Is this what you meant to open?',
  'What were you doing before this?',
  'Do you need this right now?',
  'Can this wait until later?',
  'Is this a break, or a habit?',
  'Will you be glad you opened this?'
];

export const FRICTION_CONFIRM_PHRASE = 'I want to open this site anyway';

const VALID_THEMES = new Set(['system', 'light', 'dark']);
const VALID_STRICTNESS = new Set(['gentle', 'friction', 'locked', 'strict']);
const VALID_SESSION_MODES = new Set(['normal', 'locked', 'strict']);
const VALID_PAUSE_STYLES = new Set(['breathing', 'countdown', 'intention']);
const VALID_RULE_ACTIONS = new Set(['block', 'pause', 'allow']);
const VALID_CAT_ACTIONS = new Set(['block', 'pause']);
const VALID_TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;

export const DEFAULT_MESSAGE = 'You blocked this site so you could focus.';
const OLD_DEFAULT_MESSAGE = 'Stay with what matters right now.'; // Saved by earlier versions
export const MAX_MESSAGE_LENGTH = 140;
export const MAX_CUSTOM_RULES = 500;
export const DEFAULT_WORK_TYPES = ['Study', 'Coding', 'Writing', 'Reading', 'Admin'];
export const MAX_WORK_TYPES = 20;
export const MAX_TYPE_LENGTH = 24;
export const MAX_NOTE_LENGTH = 200;
export const MAX_SCHEDULE_NAME_LENGTH = 60;
export const MAX_REDIRECT_LENGTH = 500;
export const MAX_SESSION_MINUTES = 480;
export const PASS_MINUTES = [0, 5, 15, 30]; // 0 = this visit
const MIN_PART_MINUTES = 5;

export function createIdleSession() {
  return {
    active: false,
    startedAt: null,
    endsAt: null,
    durationMinutes: 0, // Focus time only, breaks are on top
    parts: 1,
    breakMinutes: 0,
    locked: false,
    strict: false // Paused sites are blocked too, and breaks open nothing
  };
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (value === null || !Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

/** One line of plain text, cut to length. */
export function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, maxLength).trim() : '';
}

export function sanitizeWorkTypes(raw) {
  const types = new Map();
  for (const item of Array.isArray(raw) ? raw : []) {
    const name = cleanText(item, MAX_TYPE_LENGTH);
    if (name && !types.has(name.toLowerCase())) types.set(name.toLowerCase(), name);
  }
  return types.size > 0 ? [...types.values()].slice(0, MAX_WORK_TYPES) : [...DEFAULT_WORK_TYPES];
}

/** Turns a requested study plan into valid numbers. Shared by the popup and the service worker. */
export function sanitizeStudyPlan(raw) {
  const minutes = clampInt(raw?.minutes, 1, MAX_SESSION_MINUTES, 60);
  const parts = clampInt(raw?.parts, 1, Math.max(1, Math.floor(minutes / MIN_PART_MINUTES)), 1);
  return {
    minutes,
    parts,
    breakMinutes: clampInt(raw?.breakMinutes, 1, 60, 5),
    mode: VALID_SESSION_MODES.has(raw?.mode) ? raw.mode : 'normal',
    type: cleanText(raw?.type, MAX_TYPE_LENGTH) || DEFAULT_WORK_TYPES[0],
    note: cleanText(raw?.note, MAX_NOTE_LENGTH)
  };
}

function sanitizeSession(raw) {
  const idle = createIdleSession();
  if (!raw || typeof raw !== 'object') return idle;
  const strict = Boolean(raw.strict);
  return {
    active: Boolean(raw.active),
    startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : null,
    endsAt: typeof raw.endsAt === 'number' ? raw.endsAt : null,
    durationMinutes: Number.isFinite(Number(raw.durationMinutes)) ? Number(raw.durationMinutes) : 0,
    parts: clampInt(raw.parts, 1, MAX_SESSION_MINUTES, 1),
    breakMinutes: clampInt(raw.breakMinutes, 0, 60, 0),
    locked: Boolean(raw.locked) || strict,
    strict,
    id: cleanText(raw.id, 60),
    type: cleanText(raw.type, MAX_TYPE_LENGTH),
    note: cleanText(raw.note, MAX_NOTE_LENGTH)
  };
}

/** Decodes escapes that never need escaping, so "/%73horts" can't pass for a different path. */
export function normalizePath(pathname) {
  return pathname
    .replace(/%([2-7][0-9a-f])/gi, (escape, hex) => {
      const char = String.fromCharCode(parseInt(hex, 16));
      return /[\w.~-]/.test(char) ? char : escape;
    })
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/**
 * Turns what someone typed into "domain" or "domain/path": no protocol, leading www.
 * (only on 3+ label hosts), query, hash or trailing slash. Returns null if it isn't a site.
 */
export function normalizePattern(rawInput) {
  if (typeof rawInput !== 'string') return null;
  const value = rawInput.trim().replace(/^\*\./, '').replace(/\/\*$/, '');
  if (!value) return null;

  let parsed;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  let host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('www.') && host.split('.').length >= 3) {
    host = host.slice(4);
  }
  if (!host || (!host.includes('.') && host !== 'localhost')) return null;
  const pattern = `${host}${normalizePath(parsed.pathname)}`;
  // Chrome's rule filters treat these characters as wildcards
  return pattern.length > 250 || /[*^|]/.test(pattern) ? null : pattern;
}

export function createDefaultConfig() {
  return {
    version: CONFIG_VERSION,
    onboarded: false,
    theme: 'system', // 'system' | 'light' | 'dark'
    blocking: {
      enabled: true,
      strictness: 'gentle', // 'gentle' | 'friction' | 'locked' | 'strict'
      mantra: DEFAULT_MESSAGE,
      customRedirectUrl: ''
    },
    pause: {
      enabled: true,
      pauseAllWebsites: false,
      style: 'breathing', // 'breathing' | 'countdown' | 'intention'
      durationSec: 5,
      escalatingDelay: true,
      showTopProgressBar: true,
      defaultPassMinutes: 5,
      skipSearchEngines: true,
      skipAuthFlows: true,
      skipLocalhost: true
    },
    categories: {
      social: { enabled: true, action: 'block', disabledDomains: [] },
      video: { enabled: true, action: 'pause', disabledDomains: [] },
      messaging: { enabled: false, action: 'block', disabledDomains: [] },
      news: { enabled: false, action: 'pause', disabledDomains: [] },
      shopping: { enabled: false, action: 'pause', disabledDomains: [] }
    },
    subpathRules: Object.fromEntries(
      Object.entries(SUBPATH_PRESETS).map(([key, { patterns }]) => [
        key,
        { enabled: true, action: 'block', patterns: [...patterns] }
      ])
    ),
    customRules: [],
    schedules: [
      {
        id: 'work-hours',
        name: 'Work hours',
        enabled: false,
        days: [1, 2, 3, 4, 5],
        start: '09:00',
        end: '17:00',
        applyBlock: true,
        applyPauseAll: false
      }
    ],
    work: { types: [...DEFAULT_WORK_TYPES], goalMinutes: 0 }, // 0 = no daily goal
    study: { minutes: 60, parts: 2, breakMinutes: 5, mode: 'normal', type: DEFAULT_WORK_TYPES[0], note: '' }, // Last used, prefilled in the popup
    session: createIdleSession(),
    lastEnded: null, // { id, at } of the last session, so the log has its real end
    snoozeUntil: null
  };
}

/**
 * Validates and deeply merges a persisted or imported config with the default
 * schema so malformed fields, non-string array entries, or invalid rules never break runtime logic.
 */
export function mergeConfig(raw) {
  const base = createDefaultConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

  const mergedCategories = {};
  for (const catId of Object.keys(base.categories)) {
    const incoming = raw.categories?.[catId];
    const disabledRaw = Array.isArray(incoming?.disabledDomains) ? incoming.disabledDomains : [];
    const disabledClean = [
      ...new Set(
        disabledRaw
          .filter((d) => typeof d === 'string' && d.trim().length > 0)
          .map((d) => d.trim().toLowerCase())
      )
    ];

    mergedCategories[catId] = {
      enabled: typeof incoming?.enabled === 'boolean' ? incoming.enabled : base.categories[catId].enabled,
      action: VALID_CAT_ACTIONS.has(incoming?.action) ? incoming.action : base.categories[catId].action,
      disabledDomains: disabledClean
    };
  }

  const mergedSubpaths = {};
  for (const [key, preset] of Object.entries(SUBPATH_PRESETS)) {
    const incoming = raw.subpathRules?.[key];
    mergedSubpaths[key] = {
      enabled: typeof incoming?.enabled === 'boolean' ? incoming.enabled : base.subpathRules[key].enabled,
      action: VALID_CAT_ACTIONS.has(incoming?.action) ? incoming.action : base.subpathRules[key].action,
      // Always keep canonical preset patterns so imported/corrupted configs can't inject broken regexes
      patterns: [...preset.patterns]
    };
  }

  // Sanitize & deduplicate custom rules
  const seenPatterns = new Set();
  const cleanCustomRules = [];
  if (Array.isArray(raw.customRules)) {
    for (const item of raw.customRules) {
      if (!item || typeof item !== 'object') continue;
      if (!VALID_RULE_ACTIONS.has(item.action)) continue;
      const pattern = normalizePattern(item.pattern);
      if (!pattern || seenPatterns.has(pattern)) continue;
      seenPatterns.add(pattern);
      cleanCustomRules.push({
        id:
          typeof item.id === 'string' && item.id.trim()
            ? item.id.trim().slice(0, 64)
            : `rule-${cleanCustomRules.length + 1}`,
        pattern,
        action: item.action
      });
      if (cleanCustomRules.length >= MAX_CUSTOM_RULES) break;
    }
  }

  // Sanitize schedules
  const cleanSchedules = [];
  if (Array.isArray(raw.schedules)) {
    for (const s of raw.schedules) {
      if (!s || typeof s !== 'object') continue;
      const days = Array.isArray(s.days)
        ? [...new Set(s.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
        : [];
      const start = typeof s.start === 'string' && VALID_TIME_RE.test(s.start.trim()) ? s.start.trim() : '09:00';
      const end = typeof s.end === 'string' && VALID_TIME_RE.test(s.end.trim()) ? s.end.trim() : '17:00';
      cleanSchedules.push({
        id:
          typeof s.id === 'string' && s.id.trim()
            ? s.id.trim().slice(0, 64)
            : `sched-${cleanSchedules.length + 1}`,
        name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, MAX_SCHEDULE_NAME_LENGTH) : 'Schedule',
        enabled: Boolean(s.enabled),
        days,
        start,
        end,
        applyBlock: Boolean(s.applyBlock),
        applyPauseAll: Boolean(s.applyPauseAll)
      });
      if (cleanSchedules.length >= 20) break;
    }
  }

  const rawBlocking = raw.blocking && typeof raw.blocking === 'object' ? raw.blocking : {};
  const rawPause = raw.pause && typeof raw.pause === 'object' ? raw.pause : {};

  // Still has one switch. Older versions kept two, so if either was on, Still is on.
  const switches = [rawBlocking.enabled, rawPause.enabled].filter((value) => typeof value === 'boolean');
  const isOn = switches.length > 0 ? switches.includes(true) : base.blocking.enabled;

  const durationSec = Number(rawPause.durationSec);
  const defaultPassMin = Number(rawPause.defaultPassMinutes);

  return {
    version: CONFIG_VERSION,
    onboarded: typeof raw.onboarded === 'boolean' ? raw.onboarded : base.onboarded,
    theme: VALID_THEMES.has(raw.theme) ? raw.theme : base.theme,
    blocking: {
      enabled: isOn,
      strictness: VALID_STRICTNESS.has(rawBlocking.strictness)
        ? rawBlocking.strictness
        : base.blocking.strictness,
      mantra:
        typeof rawBlocking.mantra === 'string' && rawBlocking.mantra.trim() && rawBlocking.mantra !== OLD_DEFAULT_MESSAGE
          ? rawBlocking.mantra.trim().slice(0, MAX_MESSAGE_LENGTH)
          : base.blocking.mantra,
      customRedirectUrl:
        typeof rawBlocking.customRedirectUrl === 'string'
          ? rawBlocking.customRedirectUrl.trim().slice(0, MAX_REDIRECT_LENGTH)
          : ''
    },
    pause: {
      enabled: isOn,
      pauseAllWebsites:
        typeof rawPause.pauseAllWebsites === 'boolean'
          ? rawPause.pauseAllWebsites
          : base.pause.pauseAllWebsites,
      style: VALID_PAUSE_STYLES.has(rawPause.style) ? rawPause.style : base.pause.style,
      durationSec:
        Number.isFinite(durationSec) && durationSec >= 1 && durationSec <= 120
          ? Math.round(durationSec)
          : base.pause.durationSec,
      escalatingDelay:
        typeof rawPause.escalatingDelay === 'boolean'
          ? rawPause.escalatingDelay
          : base.pause.escalatingDelay,
      showTopProgressBar:
        typeof rawPause.showTopProgressBar === 'boolean'
          ? rawPause.showTopProgressBar
          : base.pause.showTopProgressBar,
      defaultPassMinutes:
        Number.isFinite(defaultPassMin) && PASS_MINUTES.includes(defaultPassMin)
          ? defaultPassMin
          : base.pause.defaultPassMinutes,
      skipSearchEngines:
        typeof rawPause.skipSearchEngines === 'boolean'
          ? rawPause.skipSearchEngines
          : base.pause.skipSearchEngines,
      skipAuthFlows:
        typeof rawPause.skipAuthFlows === 'boolean' ? rawPause.skipAuthFlows : base.pause.skipAuthFlows,
      skipLocalhost:
        typeof rawPause.skipLocalhost === 'boolean' ? rawPause.skipLocalhost : base.pause.skipLocalhost
    },
    categories: mergedCategories,
    subpathRules: mergedSubpaths,
    customRules: cleanCustomRules,
    schedules: Array.isArray(raw.schedules) ? cleanSchedules : base.schedules,
    work: {
      types: sanitizeWorkTypes(raw.work?.types),
      goalMinutes: clampInt(raw.work?.goalMinutes, 0, 24 * 60, 0)
    },
    study: raw.study && typeof raw.study === 'object' ? sanitizeStudyPlan(raw.study) : base.study,
    session: sanitizeSession(raw.session),
    lastEnded: Number.isFinite(raw.lastEnded?.at)
      ? { id: cleanText(raw.lastEnded.id, 60), at: raw.lastEnded.at }
      : null,
    snoozeUntil: typeof raw.snoozeUntil === 'number' ? raw.snoozeUntil : null
  };
}
