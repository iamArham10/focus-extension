import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultConfig } from '../src/shared/defaults.js';
import {
  compileDynamicRules,
  compileSessionPassRules,
  patternToRegexFilter
} from '../src/shared/dnr-compiler.js';
import { evaluateUrl } from '../src/shared/matcher.js';

const BLOCKED_BASE = 'chrome-extension://abcdefghijklmnop/src/blocked/blocked.html';

test('patternToRegexFilter matches apex, subdomains, userinfo@, trailing dot, ports, and sub-paths', () => {
  const domainRe = new RegExp(patternToRegexFilter('reddit.com'), 'i');
  assert.equal(domainRe.test('https://reddit.com'), true);
  assert.equal(domainRe.test('https://www.reddit.com/r/webdev'), true);
  assert.equal(domainRe.test('http://old.reddit.com/'), true);
  assert.equal(domainRe.test('https://a@reddit.com/'), true);
  assert.equal(domainRe.test('https://user:pass@www.reddit.com:8443/home'), true);
  assert.equal(domainRe.test('https://reddit.com./'), true);
  assert.equal(domainRe.test('https://notreddit.com/'), false);

  const pathRe = new RegExp(patternToRegexFilter('youtube.com/shorts'), 'i');
  assert.equal(pathRe.test('https://www.youtube.com/shorts'), true);
  assert.equal(pathRe.test('https://www.youtube.com/shorts/xyz123'), true);
  assert.equal(pathRe.test('https://www.youtube.com/SHORTS/abc'), true);
  assert.equal(pathRe.test('https://www.youtube.com/watch?v=123'), false);
});

test('compileDynamicRules aligns exact priority ladder with matcher.js', () => {
  const cfg = createDefaultConfig();
  cfg.customRules = [
    { id: 'a1', pattern: 'youtube.com', action: 'allow' },
    { id: 'a2', pattern: 'youtube.com/shorts/ok', action: 'allow' },
    { id: 'p1', pattern: 'reddit.com', action: 'pause' },
    { id: 'b1', pattern: 'old.reddit.com', action: 'block' },
    { id: 'b2', pattern: 'reddit.com/r', action: 'block' },
    { id: 'p2', pattern: 'reddit.com/r/programming', action: 'pause' }
  ];

  const rules = compileDynamicRules(cfg, BLOCKED_BASE, Date.now());
  assert.ok(rules.length > 0);

  // Unique positive IDs and valid regexes
  const ids = new Set();
  for (const r of rules) {
    assert.equal(Number.isInteger(r.id) && r.id > 0, true);
    assert.equal(ids.has(r.id), false);
    ids.add(r.id);
    if (r.condition.regexFilter) {
      assert.doesNotThrow(() => new RegExp(r.condition.regexFilter));
    }
  }

  const ytDomainAllow = rules.find((r) => r.action.type === 'allow' && r.condition.urlFilter === '||youtube.com^');
  const ytShortsBlock = rules.find(
    (r) =>
      r.action.type === 'redirect' &&
      r.condition.regexFilter?.includes('youtube\\.com') &&
      r.condition.regexFilter?.includes('/shorts')
  );
  const ytShortsPathAllow = rules.find(
    (r) => r.action.type === 'allow' && r.condition.urlFilter === '||youtube.com/shorts/ok^'
  );
  const redditPause = rules.find((r) => r.action.type === 'allow' && r.condition.urlFilter === '||reddit.com^');
  const oldRedditBlock = rules.find(
    (r) => r.action.type === 'redirect' && r.condition.regexFilter?.includes('old\\.reddit\\.com')
  );
  const rBlock = rules.find(
    (r) =>
      r.action.type === 'redirect' &&
      r.condition.regexFilter?.includes('reddit\\.com') &&
      r.condition.regexFilter?.includes('/r(')
  );
  const rProgPause = rules.find(
    (r) => r.action.type === 'allow' && r.condition.urlFilter === '||reddit.com/r/programming^'
  );

  assert.ok(ytDomainAllow && ytShortsBlock && ytShortsPathAllow);
  assert.ok(ytShortsBlock.priority > ytDomainAllow.priority, 'subpath block must beat domain allow');
  assert.ok(ytShortsPathAllow.priority > ytShortsBlock.priority, 'path allow must beat subpath block');

  assert.ok(redditPause && oldRedditBlock);
  assert.ok(oldRedditBlock.priority > redditPause.priority, 'subdomain block must beat parent domain pause');

  assert.ok(rBlock && rProgPause);
  assert.ok(rProgPause.priority > rBlock.priority, 'more specific path pause must beat shorter path block');
});

test('compileSessionPassRules respects locked sessions, stays below subpath blocks, and rejects TLD keys', () => {
  const now = 1_700_000_000_000;
  const passes = {
    'x.com': { passType: 'block', expiresAt: now + 120_000 },
    'de': { passType: 'block', expiresAt: now + 120_000 },
    'youtube.com': { passType: 'pause', expiresAt: now + 120_000 },
    'instagram.com': { passType: 'block', expiresAt: now - 1000 }
  };

  const rules = compileSessionPassRules(passes, now, false);
  assert.equal(rules.length, 1);
  assert.equal(rules[0].priority, 50); // Beats domain blocks (1..40), stays below subpath blocks (100+)
  assert.equal(rules[0].action.type, 'allow');
  assert.equal(rules[0].condition.urlFilter, '||x.com^');

  // Suppressed completely while a locked session is running
  assert.deepEqual(compileSessionPassRules(passes, now, true), []);
});

test('strict sessions block paused sites, in both the rules and the matcher', () => {
  const now = Date.now();
  const cfg = createDefaultConfig(); // Video is set to pause
  cfg.pause.enabled = false;
  cfg.customRules = [{ id: 'p', pattern: 'example.com', action: 'pause' }];
  cfg.session = { active: true, startedAt: now, endsAt: now + 60_000, parts: 1, breakMinutes: 0, locked: true, strict: true };

  const blocks = (url) => {
    const hits = compileDynamicRules(cfg, BLOCKED_BASE, now).filter(({ condition: c }) =>
      c.regexFilter ? new RegExp(c.regexFilter, 'i').test(url) : new URL(url).hostname.endsWith(c.urlFilter.slice(2, -1))
    );
    return hits.sort((a, b) => b.priority - a.priority)[0]?.action.type === 'redirect';
  };
  const passes = { 'youtube.com': { passType: 'pause', expiresAt: now + 60_000 } };

  for (const url of ['https://www.youtube.com/watch?v=1', 'https://example.com/', 'https://reddit.com/']) {
    assert.equal(blocks(url), true, url);
    assert.equal(evaluateUrl(url, cfg, { passes }, now).decision, 'block', url);
  }

  // Google sign-in goes through this host
  assert.equal(blocks('https://accounts.youtube.com/accounts/SetSID'), false);
  assert.equal(evaluateUrl('https://accounts.youtube.com/accounts/SetSID', cfg, {}, now).decision, 'allow');

  cfg.session.strict = false;
  assert.equal(blocks('https://www.youtube.com/watch?v=1'), false);
});

test('a regex Chrome cannot take is replaced by a plain filter for the same site', () => {
  const cfg = createDefaultConfig();
  cfg.customRules = [{ id: 'l1', pattern: 'long.com/some/page', action: 'block' }];
  const isLong = (r) => /long\\?\.com/.test(r.condition.regexFilter || r.condition.urlFilter || '');

  const [normal] = compileDynamicRules(cfg, BLOCKED_BASE).filter(isLong);
  const [fallback] = compileDynamicRules(
    cfg,
    BLOCKED_BASE,
    Date.now(),
    new Set([normal.condition.regexFilter])
  ).filter(isLong);

  assert.equal(fallback.condition.urlFilter, '||long.com/some/page^');
  assert.equal(fallback.condition.regexFilter, undefined);
  assert.equal(fallback.action.redirect.url, BLOCKED_BASE);
  assert.equal(fallback.priority, normal.priority);
});

test('sign-in windows of blocked networks open, except in strict sessions and with "Never open"', () => {
  const now = Date.now();
  const urls = [
    'https://www.facebook.com/v19.0/dialog/oauth?client_id=1',
    'https://x.com/i/oauth2/authorize?client_id=1',
    'https://www.reddit.com/api/v1/authorize?client_id=1'
  ];
  const decisions = (cfg) => urls.map((url) => evaluateUrl(url, cfg, {}, now).decision);
  const allows = (cfg) =>
    compileDynamicRules(cfg, BLOCKED_BASE, now).some(
      (r) => r.action.type === 'allow' && r.condition.urlFilter === '||x.com/i/oauth2/authorize^'
    );

  const cfg = createDefaultConfig();
  assert.deepEqual(decisions(cfg), ['allow', 'allow', 'allow']);
  assert.equal(allows(cfg), true);
  assert.equal(evaluateUrl('https://www.facebook.com/', cfg, {}, now).decision, 'block');
  assert.equal(evaluateUrl('https://x.com/i/oauth2', cfg, {}, now).decision, 'block');

  const neverOpen = createDefaultConfig();
  neverOpen.blocking.strictness = 'strict';
  const strict = createDefaultConfig();
  strict.session = { active: true, startedAt: now, endsAt: now + 3_600_000, parts: 1, breakMinutes: 0, locked: true, strict: true };
  for (const config of [neverOpen, strict]) {
    assert.deepEqual(decisions(config), ['block', 'block', 'block']);
    assert.equal(allows(config), false);
  }
});

test('"pause every website" leaves payment pages alone', () => {
  const cfg = createDefaultConfig();
  cfg.pause.pauseAllWebsites = true;
  const decide = (url) => evaluateUrl(url, cfg, {}, Date.now()).decision;
  assert.equal(decide('https://checkout.stripe.com/c/pay/x'), 'allow');
  assert.equal(decide('https://www.paypal.com/checkoutnow?token=1'), 'allow');
  assert.equal(decide('https://www.paypal.com/'), 'pause');
  assert.equal(decide('https://example.com/'), 'pause');
});
