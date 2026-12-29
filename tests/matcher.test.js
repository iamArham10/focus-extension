import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultConfig, mergeConfig } from '../src/shared/defaults.js';
import {
  computeWaitSeconds,
  domainMatches,
  evaluateUrl,
  getDomainPassKey,
  getSiteRuleState,
  isSafeListedUrl,
  normalizePattern,
  overlapsBlockedSite
} from '../src/shared/matcher.js';

test('normalizePattern & getDomainPassKey preserve 2-label domains like mobile.de and m.me', () => {
  assert.equal(normalizePattern('https://www.Reddit.com/'), 'reddit.com');
  assert.equal(normalizePattern('https://x.com./'), 'x.com');
  assert.equal(normalizePattern('http://x.com/home?ref=1#top'), 'x.com/home');
  assert.equal(normalizePattern('*.instagram.com'), 'instagram.com');
  assert.equal(normalizePattern('YOUTUBE.COM/Shorts/'), 'youtube.com/shorts');
  assert.equal(normalizePattern('https://www.com/'), 'www.com');
  assert.equal(normalizePattern('  invalid host  '), null);
  assert.equal(normalizePattern('notadomain'), null);
  assert.equal(normalizePattern(''), null);

  assert.equal(getDomainPassKey('www.youtube.com'), 'youtube.com');
  assert.equal(getDomainPassKey('m.youtube.com'), 'youtube.com');
  assert.equal(getDomainPassKey('mobile.twitter.com'), 'twitter.com');
  assert.equal(getDomainPassKey('mobile.de'), 'mobile.de');
  assert.equal(getDomainPassKey('m.me'), 'm.me');
});

test('domainMatches matches apex, subdomains, and FQDN trailing dots without substring false positives', () => {
  assert.equal(domainMatches('reddit.com', 'reddit.com'), true);
  assert.equal(domainMatches('reddit.com.', 'reddit.com'), true);
  assert.equal(domainMatches('old.reddit.com', 'reddit.com'), true);
  assert.equal(domainMatches('m.www.reddit.com', 'reddit.com'), true);
  assert.equal(domainMatches('notreddit.com', 'reddit.com'), false);
});

test('default config blocks Social Media, pauses YouTube, and blocks Shorts + singular/plural Reels', () => {
  const cfg = createDefaultConfig();
  const now = Date.now();

  assert.equal(evaluateUrl('https://x.com/home', cfg, {}, now).decision, 'block');
  assert.equal(evaluateUrl('https://old.reddit.com/r/programming', cfg, {}, now).decision, 'block');

  const ytEval = evaluateUrl('https://www.youtube.com/watch?v=123', cfg, {}, now);
  assert.equal(ytEval.decision, 'pause');
  assert.equal(ytEval.waitSeconds, 5);

  assert.equal(evaluateUrl('https://www.youtube.com/shorts/abc123', cfg, {}, now).decision, 'block');

  // Even when Social Media category is paused, Instagram /reel/<id> and Facebook /reels remain blocked
  cfg.categories.social.action = 'pause';
  assert.equal(evaluateUrl('https://www.instagram.com/reel/Cx12345/', cfg, {}, now).decision, 'block');
  assert.equal(evaluateUrl('https://www.instagram.com/reels/', cfg, {}, now).decision, 'block');
  assert.equal(evaluateUrl('https://www.facebook.com/reels/123', cfg, {}, now).decision, 'block');
  assert.equal(evaluateUrl('https://www.facebook.com/reel/123', cfg, {}, now).decision, 'block');
});

test('domain-only Allow on youtube.com allows videos while keeping youtube.com/shorts blocked', () => {
  const cfg = createDefaultConfig();
  cfg.customRules.push({ id: 'a1', pattern: 'youtube.com', action: 'allow' });
  const now = Date.now();

  assert.equal(evaluateUrl('https://www.youtube.com/watch?v=abc', cfg, {}, now).decision, 'allow');
  assert.equal(evaluateUrl('https://www.youtube.com/shorts/xyz', cfg, {}, now).decision, 'block');

  // Explicit path allow overrides subpath block
  cfg.customRules.push({ id: 'a2', pattern: 'youtube.com/shorts/allowed', action: 'allow' });
  assert.equal(evaluateUrl('https://www.youtube.com/shorts/allowed', cfg, {}, now).decision, 'allow');
});

test('a Pause pass on youtube.com allows normal videos but does NOT bypass blocked youtube.com/shorts', () => {
  const cfg = createDefaultConfig();
  const now = Date.now();
  const sessionState = {
    passes: {
      'youtube.com': {
        expiresAt: now + 300_000,
        durationMs: 300_000,
        passType: 'pause'
      }
    }
  };

  const watchEval = evaluateUrl('https://www.youtube.com/watch?v=abc', cfg, sessionState, now);
  assert.equal(watchEval.decision, 'allow');
  assert.equal(watchEval.reason, 'active-pass');

  assert.equal(evaluateUrl('https://www.youtube.com/shorts/xyz', cfg, sessionState, now).decision, 'block');
});

test('tab-scoped "This visit" pass allows only the matching tabId', () => {
  const cfg = createDefaultConfig();
  const now = Date.now();
  const sessionState = {
    tabPasses: {
      '42': { domainKey: 'youtube.com', grantedAt: now }
    }
  };

  assert.equal(evaluateUrl('https://www.youtube.com/watch?v=1', cfg, sessionState, now, 42).decision, 'allow');
  assert.equal(evaluateUrl('https://www.youtube.com/watch?v=1', cfg, sessionState, now, 99).decision, 'pause');
});

test('Locked Focus Session ignores pre-existing emergency block passes and snooze', () => {
  const cfg = createDefaultConfig();
  const now = 1_700_000_000_000;
  cfg.snoozeUntil = now + 60_000;
  cfg.session = { active: true, startedAt: now, endsAt: now + 600_000, locked: true };

  const sessionState = {
    passes: {
      'x.com': { expiresAt: now + 300_000, durationMs: 300_000, passType: 'block' }
    }
  };

  assert.equal(evaluateUrl('https://x.com/home', cfg, sessionState, now).decision, 'block');
});

test('Safe-list skips OAuth/localhost/search accurately without false positives on id.* or article slugs', () => {
  const cfg = createDefaultConfig();
  cfg.pause.pauseAllWebsites = true;
  const now = Date.now();

  // True positives
  assert.equal(isSafeListedUrl('http://localhost:3000/dashboard', cfg.pause), true);
  assert.equal(isSafeListedUrl('http://127.0.0.2:8080', cfg.pause), true);
  assert.equal(isSafeListedUrl('http://172.18.0.5:8080', cfg.pause), true);
  assert.equal(isSafeListedUrl('https://accounts.google.com/o/oauth2/auth', cfg.pause), true);
  assert.equal(isSafeListedUrl('https://app.example.com/auth/callback?code=abc&state=123', cfg.pause), true);
  assert.equal(isSafeListedUrl('https://www.google.com/search?q=focus', cfg.pause), true);

  // Former false positives fixed!
  assert.equal(isSafeListedUrl('https://id.wikipedia.org/wiki/Fokus', cfg.pause), false);
  assert.equal(isSafeListedUrl('https://example.com/blog/login-page-design', cfg.pause), false);
  assert.equal(isSafeListedUrl('https://example.com/callback-hell-explained', cfg.pause), false);

  assert.equal(evaluateUrl('https://id.wikipedia.org/wiki/Fokus', cfg, {}, now).decision, 'pause');
  assert.equal(evaluateUrl('https://example.com/blog/login-page-design', cfg, {}, now).decision, 'pause');

  // Explicit custom Pause rule on a search engine is NOT silently overridden by skipSearchEngines
  cfg.customRules.push({ id: 'p-bing', pattern: 'bing.com', action: 'pause' });
  assert.equal(evaluateUrl('https://www.bing.com/search?q=news', cfg, {}, now).decision, 'pause');
});

test('subdomain & subpath precedence works cleanly for custom block vs pause', () => {
  const cfg = createDefaultConfig();
  cfg.categories.social.enabled = false;
  cfg.customRules = [
    { id: '1', pattern: 'reddit.com', action: 'pause' },
    { id: '2', pattern: 'old.reddit.com', action: 'block' },
    { id: '3', pattern: 'reddit.com/r', action: 'block' },
    { id: '4', pattern: 'reddit.com/r/programming', action: 'pause' }
  ];
  const now = Date.now();

  assert.equal(evaluateUrl('https://www.reddit.com/', cfg, {}, now).decision, 'pause');
  assert.equal(evaluateUrl('https://old.reddit.com/', cfg, {}, now).decision, 'block');
  assert.equal(evaluateUrl('https://www.reddit.com/r/funny', cfg, {}, now).decision, 'block');
  assert.equal(evaluateUrl('https://www.reddit.com/r/programming', cfg, {}, now).decision, 'pause');
});

test('mergeConfig safely sanitizes corrupted or malicious imported JSON', () => {
  const sanitized = mergeConfig({
    categories: {
      social: { enabled: true, action: 'block', disabledDomains: [123, null, '  X.COM '] }
    },
    customRules: [
      { pattern: 'valid.com', action: 'block' },
      { pattern: 'evil.com', action: 'hacked' },
      { pattern: 'bad space.com', action: 'allow' },
      { pattern: 'nonascii-🚀.com', action: 'block' }
    ]
  });

  assert.deepEqual(sanitized.categories.social.disabledDomains, ['x.com']);
  // International names are kept the way browsers store them
  assert.deepEqual(
    sanitized.customRules.map((r) => r.pattern),
    ['valid.com', new URL('https://nonascii-🚀.com').hostname]
  );
});

test('escalating delay and getSiteRuleState report accurate values including isSubpath and safe-list', () => {
  assert.equal(computeWaitSeconds(5, 0, true), 5);
  assert.equal(computeWaitSeconds(5, 2, true), 11);
  assert.equal(computeWaitSeconds(5, 10, true), 15);
  assert.equal(computeWaitSeconds(5, 4, false), 5);

  const cfg = createDefaultConfig();
  cfg.customRules.push({ id: 'sub1', pattern: 'example.com/feed', action: 'block' });

  const customSubState = getSiteRuleState('https://example.com/feed/latest', cfg);
  assert.equal(customSubState.state, 'block');
  assert.equal(customSubState.isSubpath, true);
  assert.equal(customSubState.pattern, 'example.com/feed');

  cfg.pause.pauseAllWebsites = true;
  const googleState = getSiteRuleState('https://www.google.com/search?q=hi', cfg);
  assert.equal(googleState.isSafeListed, true);
  assert.equal(googleState.state, 'allow');
});

test('addresses with wildcards are cleaned up or refused', () => {
  assert.equal(normalizePattern('example.com/*'), 'example.com');
  assert.equal(normalizePattern('example.com/a*b'), null);
  assert.equal(normalizePattern('example.com/a|b'), null);
  assert.equal(normalizePattern(`example.com/${'a'.repeat(300)}`), null);
});

test('an encoded path cannot slip past a path rule', () => {
  const cfg = createDefaultConfig();
  assert.equal(evaluateUrl('https://www.youtube.com/%73horts/abc', cfg).decision, 'block');
  assert.equal(evaluateUrl('https://www.youtube.com//shorts/abc', cfg).decision, 'block');
});

test('overlapsBlockedSite finds broader and narrower rules on a blocked domain', () => {
  const cfg = createDefaultConfig();
  cfg.customRules = [
    { id: '1', pattern: 'a.com/foo/bar', action: 'block' },
    { id: '2', pattern: 'sub.b.com', action: 'block' }
  ];
  const overlaps = (pattern, includePaths = true) => overlapsBlockedSite(pattern, cfg, { includePaths });

  assert.equal(overlaps('a.com/foo'), true);
  assert.equal(overlaps('b.com/x'), true);
  assert.equal(overlaps('deep.sub.b.com'), true);
  assert.equal(overlaps('nota.com'), false);
  assert.equal(overlaps('a.com', false), false);
});
