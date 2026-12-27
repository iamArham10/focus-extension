/**
 * Default configuration, curated distraction catalogs, safe-list heuristics,
 * and rotating mindful prompts for Still.
 */

export const CONFIG_VERSION = 1;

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
  youtubeShorts: {
    id: 'youtubeShorts',
    label: 'YouTube Shorts',
    pattern: 'youtube.com/shorts',
    patterns: ['youtube.com/shorts'],
    description: 'Blocks the Shorts feed while keeping regular YouTube videos accessible'
  },
  instagramReels: {
    id: 'instagramReels',
    label: 'Instagram Reels',
    pattern: 'instagram.com/reels',
    patterns: ['instagram.com/reels', 'instagram.com/reel'],
    description: 'Blocks Instagram Reels feed and direct reel links'
  },
  facebookReels: {
    id: 'facebookReels',
    label: 'Facebook Reels',
    pattern: 'facebook.com/reel',
    patterns: ['facebook.com/reel', 'facebook.com/reels'],
    description: 'Blocks Facebook Reels feed and direct reel links'
  }
};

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

export const FRICTION_CONFIRM_PHRASE = 'I choose to pause my focus';

const VALID_THEMES = new Set(['system', 'light', 'dark']);
const VALID_MODES = new Set(['always', 'session', 'schedule']);
const VALID_STRICTNESS = new Set(['gentle', 'friction', 'locked']);
const VALID_PAUSE_STYLES = new Set(['breathing', 'countdown', 'intention']);
const VALID_RULE_ACTIONS = new Set(['block', 'pause', 'allow']);
const VALID_CAT_ACTIONS = new Set(['block', 'pause']);
const VALID_TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;

function sanitizePatternString(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value || value.length > 250 || /\s/.test(value)) return null;
  // Require printable ASCII for safe DNR regex compilation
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

export function createDefaultConfig() {
  return {
    version: CONFIG_VERSION,
    onboarded: false,
    theme: 'system', // 'system' | 'light' | 'dark'
    blocking: {
      enabled: true,
      mode: 'always', // 'always' | 'session' | 'schedule'
      strictness: 'gentle', // 'gentle' | 'friction' | 'locked'
      mantra: 'Stay with what matters right now.',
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
    subpathRules: {
      youtubeShorts: {
        enabled: true,
        action: 'block',
        pattern: 'youtube.com/shorts',
        patterns: ['youtube.com/shorts']
      },
      instagramReels: {
        enabled: true,
        action: 'block',
        pattern: 'instagram.com/reels',
        patterns: ['instagram.com/reels', 'instagram.com/reel']
      },
      facebookReels: {
        enabled: true,
        action: 'block',
        pattern: 'facebook.com/reel',
        patterns: ['facebook.com/reel', 'facebook.com/reels']
      }
    },
    customRules: [],
    schedules: [
      {
        id: 'work-hours',
        name: 'Work Hours',
        enabled: false,
        days: [1, 2, 3, 4, 5],
        start: '09:00',
        end: '17:00',
        applyBlock: true,
        applyPauseAll: false
      }
    ],
    session: {
      active: false,
      startedAt: null,
      endsAt: null,
      durationMinutes: 0,
      locked: false
    },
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
      pattern: preset.pattern,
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
      const pattern = sanitizePatternString(item.pattern);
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
      if (cleanCustomRules.length >= 500) break;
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
        name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 60) : 'Focus Schedule',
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
  const rawSession = raw.session && typeof raw.session === 'object' ? raw.session : {};

  const durationSec = Number(rawPause.durationSec);
  const defaultPassMin = Number(rawPause.defaultPassMinutes);

  return {
    version: CONFIG_VERSION,
    onboarded: typeof raw.onboarded === 'boolean' ? raw.onboarded : base.onboarded,
    theme: VALID_THEMES.has(raw.theme) ? raw.theme : base.theme,
    blocking: {
      enabled: typeof rawBlocking.enabled === 'boolean' ? rawBlocking.enabled : base.blocking.enabled,
      mode: VALID_MODES.has(rawBlocking.mode) ? rawBlocking.mode : base.blocking.mode,
      strictness: VALID_STRICTNESS.has(rawBlocking.strictness)
        ? rawBlocking.strictness
        : base.blocking.strictness,
      mantra:
        typeof rawBlocking.mantra === 'string' && rawBlocking.mantra.trim()
          ? rawBlocking.mantra.trim().slice(0, 140)
          : base.blocking.mantra,
      customRedirectUrl:
        typeof rawBlocking.customRedirectUrl === 'string'
          ? rawBlocking.customRedirectUrl.trim().slice(0, 500)
          : ''
    },
    pause: {
      enabled: typeof rawPause.enabled === 'boolean' ? rawPause.enabled : base.pause.enabled,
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
        Number.isFinite(defaultPassMin) && [0, 5, 15, 30].includes(defaultPassMin)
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
    session: {
      active: Boolean(rawSession.active),
      startedAt: typeof rawSession.startedAt === 'number' ? rawSession.startedAt : null,
      endsAt: typeof rawSession.endsAt === 'number' ? rawSession.endsAt : null,
      durationMinutes: Number.isFinite(Number(rawSession.durationMinutes))
        ? Number(rawSession.durationMinutes)
        : 0,
      locked: Boolean(rawSession.locked)
    },
    snoozeUntil: typeof raw.snoozeUntil === 'number' ? raw.snoozeUntil : null
  };
}
