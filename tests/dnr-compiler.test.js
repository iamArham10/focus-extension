import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultConfig } from '../src/shared/defaults.js';
import {
  compileDynamicRules,
  compileSessionPassRules,
  patternToRegexFilter
} from '../src/shared/dnr-compiler.js';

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
    (r) => r.action.type === 'allow' && r.condition.urlFilter === '||youtube.com/shorts/ok'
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
    (r) => r.action.type === 'allow' && r.condition.urlFilter === '||reddit.com/r/programming'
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

  // Suppressed completely while Locked Focus Session is active
  assert.deepEqual(compileSessionPassRules(passes, now, true), []);
});
