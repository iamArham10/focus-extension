import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeConfig, sanitizeWorkTypes } from '../src/shared/defaults.js';
import { getFocusedMs } from '../src/shared/schedule.js';
import {
  createSessionEntry,
  getEntryToAskAbout,
  getMinutesByDay,
  getStreak,
  mergeStats,
  sanitizeEntry,
  sanitizeLog,
  settleLog,
  toCsv
} from '../src/shared/worklog.js';

const MIN = 60_000;
const at = (day, hour = 9, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
// 2 x 30 min of focus with a 10 min break between
const session = (over = {}) => ({
  id: 's1',
  type: 'Writing',
  note: 'Essay',
  startedAt: at(10),
  endsAt: at(10) + 70 * MIN,
  parts: 2,
  breakMinutes: 10,
  ...over
});
const manual = (id, day, minutes, over = {}) => ({ id, type: 'Study', startedAt: at(day), minutes, status: 'manual', ...over });

test('focused time leaves out breaks', () => {
  const minutesAt = (m) => getFocusedMs(session(), at(10) + m * MIN) / MIN;
  assert.deepEqual([0, 20, 30, 35, 40, 50, 70, 999].map(minutesAt), [0, 20, 30, 30, 30, 40, 60, 60]);
  assert.equal(getFocusedMs(session({ parts: 1, breakMinutes: 0 }), at(10) + 45 * MIN) / MIN, 45);
});

test('a session is logged with its real focus time, finished or stopped early', () => {
  const log = [createSessionEntry(session())];
  assert.equal(log[0].status, 'running');

  // Still on: left alone
  assert.deepEqual(settleLog(log, 's1', at(10) + 20 * MIN), { log, finished: [] });

  const [stopped] = settleLog(log, '', at(10) + 50 * MIN).finished;
  assert.deepEqual([stopped.status, stopped.minutes, stopped.endedAt], ['stopped', 40, at(10) + 50 * MIN]);

  // Browser opened again long after the end
  const [done] = settleLog(log, '', at(12)).finished;
  assert.deepEqual([done.status, done.minutes, done.endedAt, done.type], ['done', 60, at(10) + 70 * MIN, 'Writing']);

  // Stopped at once: a mistake, so not kept
  assert.deepEqual(settleLog(log, '', at(10) + 30_000).log, []);
});

test('only the latest session asks what got done, and not for long', () => {
  const old = { ...manual('m', 9, 30), askResult: true };
  const { log } = settleLog(sanitizeLog([createSessionEntry(session()), old]), '', at(10, 11));
  assert.equal(getEntryToAskAbout(log, at(10, 12)).id, 's1');
  assert.equal(log.filter((e) => e.askResult).length, 1);
  assert.equal(getEntryToAskAbout(log, at(11, 12)), null);
});

test('streak counts days in a row that met the goal', () => {
  const now = at(10, 15);
  const streak = (log) => getStreak(getMinutesByDay(log, now), 60, now);
  assert.equal(streak([manual('a', 8, 60), manual('b', 9, 90)]), 2, 'today is not over yet');
  assert.equal(streak([manual('a', 8, 60), manual('b', 9, 90), manual('c', 10, 40), manual('d', 10, 20)]), 3);
  assert.equal(streak([manual('a', 7, 60), manual('b', 9, 59)]), 0);
  assert.equal(getStreak({}, 0, now), 0);
});

test('bad entries and duplicates are dropped, newest first', () => {
  const log = sanitizeLog([
    manual('a', 8, 60),
    manual('a', 8, 999),
    manual('b', 9, 30, { note: '  two\n lines ', type: 5 }),
    manual('c', 9, 0),
    { id: 'd' },
    null,
    'x'
  ]);
  assert.deepEqual(log.map((e) => [e.id, e.minutes]), [['b', 30], ['a', 60]]);
  assert.deepEqual([log[0].note, log[0].type], ['two lines', 'Study']);
  assert.deepEqual(sanitizeLog('nope'), []);
  assert.equal(sanitizeEntry({ startedAt: 1e99, minutes: 5 }), null);
});

test('CSV quotes text and cannot run formulas', () => {
  const csv = toCsv(sanitizeLog([manual('a', 8, 60, { note: 'He said "hi", then left', result: '=HYPERLINK("x")' })]));
  const [header, row] = csv.trim().split('\r\n');
  assert.equal(header, 'Date,Start,End,Focused minutes,Type,Working on,Got done,Status');
  assert.equal(row, `2026-12-08,09:00,10:00,60,Study,"He said ""hi"", then left","'=HYPERLINK(""x"")",Added by hand`);
});

test('importing stats twice adds nothing, and skips bad data', () => {
  const mine = { '2026-12-08': { resisted: 5, blocked: 1, continued: 0, focusedMinutes: 0, domains: {} } };
  const backup = JSON.parse(
    '{"2026-12-08":{"resisted":2,"blocked":4,"domains":{"a.com":{"blocked":4},"__proto__":{"blocked":1}}},"__proto__":{"resisted":1},"x":{}}'
  );
  const once = mergeStats(mine, backup);
  assert.deepEqual(Object.keys(once), ['2026-12-08']);
  assert.deepEqual([once['2026-12-08'].resisted, once['2026-12-08'].blocked], [5, 4]);
  assert.deepEqual(Object.keys(once['2026-12-08'].domains), ['a.com']);
  assert.deepEqual(mergeStats(once, backup), once);
});

test('types of work: no blanks or duplicates, never empty, and older settings get the defaults', () => {
  assert.deepEqual(sanitizeWorkTypes([' Design ', 'design', '', 7]), ['Design']);
  assert.equal(sanitizeWorkTypes([]).length, 5);
  const old = mergeConfig({ study: { minutes: 30, parts: 1, breakMinutes: 5, mode: 'locked' } });
  assert.deepEqual([old.work.goalMinutes, old.study.type, old.study.mode], [0, 'Study', 'locked']);
});

test('an alarm that fires a moment early still finishes the session', () => {
  const log = [createSessionEntry(session())];
  const [done] = settleLog(log, '', at(10) + 70 * MIN - 1000).finished;
  assert.deepEqual([done.status, done.minutes, done.endedAt], ['done', 60, at(10) + 70 * MIN]);
});

test('the CSV leaves out a session that is still running', () => {
  const csv = toCsv([createSessionEntry(session()), sanitizeEntry(manual('m', 9, 30))]);
  assert.equal(csv.trim().split('\r\n').length, 2);
});
