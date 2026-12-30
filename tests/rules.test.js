/** Who may open what: passes, breaks, unticked sites, and rules for the same address. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultConfig } from '../src/shared/defaults.js';
import { compileDynamicRules } from '../src/shared/dnr-compiler.js';
import { evaluateUrl, getBlockedPageTarget, listPatterns } from '../src/shared/matcher.js';
import { getEffectiveModes, isScheduleActiveAt } from '../src/shared/schedule.js';

const NOW = new Date(2026, 11, 29, 10).getTime(); // A Tuesday
const PAGE = 'chrome-extension://id/src/blocked/blocked.html';
const make = (change = () => {}) => {
  const config = createDefaultConfig();
  change(config);
  return config;
};
const decide = (url, config, state = {}) => evaluateUrl(url, config, state, NOW).decision;

/** What Chrome would do with the rules: the highest priority wins, and allow wins a tie. */
function decideByNetworkRules(url, config) {
  const matches = compileDynamicRules(config, PAGE, NOW).filter(({ condition }) => {
    if (condition.regexFilter) return new RegExp(condition.regexFilter, 'i').test(url);
    const [host, ...path] = condition.urlFilter.slice(2, -1).split('/');
    const { hostname, pathname } = new URL(url);
    const hostMatches = hostname === host || hostname.endsWith(`.${host}`);
    return hostMatches && (path.length === 0 || `${pathname}/`.startsWith(`/${path.join('/')}/`));
  });
  matches.sort((a, b) => b.priority - a.priority || (a.action.type === 'allow' ? -1 : 1));
  return matches[0]?.action.type === 'redirect' ? 'block' : 'open';
}

test('a 5 minute pass opens only what it was given for', () => {
  const config = make((c) => (c.categories.video.action = 'block'));
  const pass = (over) => ({ passes: { 'youtube.com': { passType: 'block', expiresAt: NOW + 1000, durationMs: 1000, ...over } } });
  assert.equal(decide('https://youtube.com/', config), 'block');
  assert.equal(decide('https://youtube.com/', config, pass()), 'allow');
  assert.equal(decide('https://youtube.com/shorts/x', config, pass()), 'block', 'never short video feeds');
  assert.equal(decide('https://youtube.com/', config, pass({ expiresAt: NOW - 1 })), 'block', 'not after it ran out');
  assert.equal(decide('https://youtube.com/', config, pass({ passType: 'pause' })), 'block', 'a pause pass is not enough');
});

test('no network rules while blocking is off or a break is on', () => {
  assert.ok(compileDynamicRules(make(), PAGE, NOW).length > 0);
  assert.deepEqual(compileDynamicRules(make((c) => (c.blocking.enabled = false)), PAGE, NOW), []);
  const onBreak = make((c) => {
    Object.assign(c.session, { active: true, startedAt: NOW - 32 * 60_000, endsAt: NOW + 33 * 60_000, parts: 2, breakMinutes: 5 });
  });
  assert.equal(getEffectiveModes(onBreak, NOW).onBreak, true);
  assert.deepEqual(compileDynamicRules(onBreak, PAGE, NOW), []);
});

test('a site unticked in a blocked category opens', () => {
  const config = make((c) => c.categories.social.disabledDomains.push('reddit.com'));
  assert.equal(decide('https://reddit.com/', config), 'allow');
  assert.equal(decideByNetworkRules('https://reddit.com/', config), 'open');
  assert.equal(listPatterns(config, 'block').includes('reddit.com'), false);
});

test('pausing nothing while Still is off', () => {
  const config = make((c) => c.customRules.push({ id: 'a', pattern: 'example.com', action: 'pause' }));
  assert.equal(decide('https://example.com/', config), 'pause');
  config.blocking.enabled = false;
  config.pause.enabled = false;
  assert.equal(decide('https://example.com/', config), 'allow');
});

test('network rules and the matcher agree', () => {
  const rule = (pattern, action) => (c) => c.customRules.push({ id: pattern + action, pattern, action });
  const cases = [
    ['https://youtube.com/shorts/x', rule('youtube.com/shorts', 'pause'), 'open'],
    ['https://youtube.com/shorts/x', rule('youtube.com/shorts', 'allow'), 'open'],
    ['https://youtube.com/shorts/x', rule('youtube.com', 'allow'), 'block'],
    ['https://a.example.com/', (c) => { rule('example.com', 'block')(c); rule('a.example.com', 'allow')(c); }, 'open'],
    ['https://a.example.com/', (c) => { rule('a.example.com', 'block')(c); rule('example.com', 'allow')(c); }, 'open'],
    ['https://a.example.com/', (c) => { rule('example.com', 'block')(c); rule('a.example.com', 'pause')(c); }, 'open'],
    ['https://reddit.com/', rule('reddit.com', 'pause'), 'open'],
    ['https://reddit.com/', () => {}, 'block']
  ];
  for (const [url, change, expected] of cases) {
    const config = make(change);
    const byMatcher = decide(url, config) === 'block' ? 'block' : 'open';
    assert.deepEqual([byMatcher, decideByNetworkRules(url, config)], [expected, expected], `${url} ${JSON.stringify(config.customRules)}`);
  }
});

test('a schedule that starts and ends at the same time runs all day', () => {
  const schedule = { enabled: true, days: [2], start: '09:00', end: '09:00', applyBlock: true };
  const earlier = NOW - 2 * 3_600_000; // 08:00, before it starts
  for (const time of [NOW, earlier]) assert.equal(isScheduleActiveAt(schedule, time), true);
  assert.equal(isScheduleActiveAt({ ...schedule, days: [3] }, NOW), false);
});

test('the blocked page finds its site, encoded or not', () => {
  assert.equal(getBlockedPageTarget(`${PAGE}?target=https://a.com/?q=1&b=2`), 'https://a.com/?q=1&b=2');
  assert.equal(getBlockedPageTarget(`${PAGE}?target=${encodeURIComponent('https://a.com/?q=1')}`), 'https://a.com/?q=1');
  assert.equal(getBlockedPageTarget(`${PAGE}?target=javascript:alert(1)`), '');
  assert.equal(getBlockedPageTarget('https://a.com/'), '');
});
