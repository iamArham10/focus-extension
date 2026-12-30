import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultConfig, sanitizeStudyPlan } from '../src/shared/defaults.js';
import { getDialSegments } from '../src/shared/dial.js';
import {
  computeSessionEnd,
  getEffectiveModes,
  getScheduleChange,
  getSessionPhase,
  getTurnOnTime,
  isScheduleActiveAt,
  parseTimeToMinutes
} from '../src/shared/schedule.js';

function makeLocalTime(year, month, day, hour, minute) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

test('parseTimeToMinutes parses valid HH:MM and rejects invalid inputs', () => {
  assert.equal(parseTimeToMinutes('00:00'), 0);
  assert.equal(parseTimeToMinutes('09:30'), 570);
  assert.equal(parseTimeToMinutes('23:59'), 1439);
  assert.equal(parseTimeToMinutes('24:00'), null);
  assert.equal(parseTimeToMinutes('bad'), null);
});

test('isScheduleActiveAt evaluates weekday work hours accurately', () => {
  const sched = {
    enabled: true,
    days: [1, 2, 3, 4, 5], // Mon-Fri
    start: '09:00',
    end: '17:00',
    applyBlock: true,
    applyPauseAll: false
  };

  // 2026-12-28 is a Monday
  assert.equal(isScheduleActiveAt(sched, makeLocalTime(2026, 12, 28, 8, 59)), false);
  assert.equal(isScheduleActiveAt(sched, makeLocalTime(2026, 12, 28, 9, 0)), true);
  assert.equal(isScheduleActiveAt(sched, makeLocalTime(2026, 12, 28, 16, 59)), true);
  assert.equal(isScheduleActiveAt(sched, makeLocalTime(2026, 12, 28, 17, 0)), false);

  // 2026-12-27 is a Sunday
  assert.equal(isScheduleActiveAt(sched, makeLocalTime(2026, 12, 27, 12, 0)), false);
});

test('isScheduleActiveAt evaluates overnight schedules across midnight', () => {
  const nightSched = {
    enabled: true,
    days: [1], // Monday night -> Tuesday morning
    start: '22:00',
    end: '07:00',
    applyBlock: true,
    applyPauseAll: true
  };

  // Monday 22:30 -> active
  assert.equal(isScheduleActiveAt(nightSched, makeLocalTime(2026, 12, 28, 22, 30)), true);
  // Tuesday 06:30 -> active (belongs to Monday's overnight window)
  assert.equal(isScheduleActiveAt(nightSched, makeLocalTime(2026, 12, 29, 6, 30)), true);
  // Tuesday 07:00 -> ended
  assert.equal(isScheduleActiveAt(nightSched, makeLocalTime(2026, 12, 29, 7, 0)), false);
  // Tuesday 22:30 -> NOT active (Tuesday not in days)
  assert.equal(isScheduleActiveAt(nightSched, makeLocalTime(2026, 12, 29, 22, 30)), false);
});

test('getScheduleChange finds when schedules next turn on or off', () => {
  const work = { enabled: true, days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', applyBlock: true };
  // 2026-12-25 is a Friday
  assert.equal(getScheduleChange([work], makeLocalTime(2026, 12, 25, 10, 0)), makeLocalTime(2026, 12, 25, 17, 0));
  assert.equal(getScheduleChange([work], makeLocalTime(2026, 12, 25, 18, 0)), makeLocalTime(2026, 12, 28, 9, 0));
  assert.equal(getScheduleChange([{ ...work, enabled: false }], makeLocalTime(2026, 12, 25, 10, 0)), null);
});

test('getTurnOnTime knows whether Still comes back on after being off for a while', () => {
  const cfg = createDefaultConfig();
  const now = makeLocalTime(2026, 12, 25, 10, 0); // A Friday
  cfg.snoozeUntil = now + 5 * 60_000;
  assert.equal(getTurnOnTime(cfg, now), cfg.snoozeUntil);

  // Turned off during a schedule: next on when the schedule next starts, not when it ends
  cfg.blocking.enabled = cfg.pause.enabled = false;
  Object.assign(cfg.schedules[0], { enabled: true });
  cfg.snoozeUntil = makeLocalTime(2026, 12, 25, 17, 0);
  assert.equal(getTurnOnTime(cfg, now), makeLocalTime(2026, 12, 28, 9, 0));

  cfg.schedules = [];
  assert.equal(getTurnOnTime(cfg, now), null);
});

test('getEffectiveModes handles Focus Sessions, Schedules, and Snooze priority', () => {
  const cfg = createDefaultConfig();
  cfg.blocking.enabled = false;
  cfg.pause.enabled = false;
  cfg.schedules = [
    {
      id: 'work',
      enabled: true,
      days: [1],
      start: '09:00',
      end: '17:00',
      applyBlock: true,
      applyPauseAll: true
    }
  ];

  // Monday 10:00 -> schedule activates both blocking and pause-all
  const mondayMorning = makeLocalTime(2026, 12, 28, 10, 0);
  const activeModes = getEffectiveModes(cfg, mondayMorning);
  assert.equal(activeModes.blockingActive, true);
  assert.equal(activeModes.pauseAllActive, true);

  // Snooze overrides schedule
  cfg.snoozeUntil = mondayMorning + 5 * 60_000;
  const snoozedModes = getEffectiveModes(cfg, mondayMorning);
  assert.equal(snoozedModes.snoozed, true);
  assert.equal(snoozedModes.blockingActive, false);
  assert.equal(snoozedModes.pauseAllActive, false);

  // Active locked session
  cfg.snoozeUntil = null;
  cfg.session = {
    active: true,
    startedAt: mondayMorning,
    endsAt: mondayMorning + 25 * 60_000,
    locked: true
  };
  const sessionModes = getEffectiveModes(cfg, mondayMorning);
  assert.equal(sessionModes.activeSession, true);
  assert.equal(sessionModes.sessionLocked, true);
  assert.equal(sessionModes.blockingActive, true);
});

function startSession(overrides = {}) {
  const cfg = createDefaultConfig();
  const startedAt = makeLocalTime(2026, 12, 28, 10, 0);
  const plan = { durationMinutes: 60, parts: 2, breakMinutes: 10, ...overrides };
  cfg.session = {
    active: true,
    locked: false,
    strict: false,
    startedAt,
    endsAt: computeSessionEnd(startedAt, plan.durationMinutes, plan.parts, plan.breakMinutes),
    ...plan
  };
  const at = (min) => startedAt + min * 60_000;
  return { cfg, at };
}

test('getSessionPhase splits a session into focus parts and breaks', () => {
  const { cfg, at } = startSession(); // 30 focus, 10 break, 30 focus
  assert.equal(cfg.session.endsAt, at(70));
  assert.deepEqual(getSessionPhase(cfg.session, at(0)), { onBreak: false, part: 1, parts: 2, phaseEndsAt: at(30) });
  assert.equal(getSessionPhase(cfg.session, at(30) - 1).onBreak, false);
  assert.deepEqual(getSessionPhase(cfg.session, at(30)), { onBreak: true, part: 1, parts: 2, phaseEndsAt: at(40) });
  assert.deepEqual(getSessionPhase(cfg.session, at(40)), { onBreak: false, part: 2, parts: 2, phaseEndsAt: at(70) });
  assert.equal(getSessionPhase(cfg.session, at(70)), null);
});

test('getSessionPhase never ends on a break, even when parts are not whole minutes', () => {
  const { cfg, at } = startSession({ durationMinutes: 50, parts: 3, breakMinutes: 5 });
  const last = getSessionPhase(cfg.session, at(59.9));
  assert.deepEqual(last, { onBreak: false, part: 3, parts: 3, phaseEndsAt: at(60) });
});

test('breaks open sites except in strict sessions or with "Never open"', () => {
  const { cfg, at } = startSession();
  assert.equal(getEffectiveModes(cfg, at(10)).blockingActive, true);
  assert.equal(getEffectiveModes(cfg, at(35)).blockingActive, false);

  cfg.blocking.strictness = 'strict';
  assert.equal(getEffectiveModes(cfg, at(35)).blockingActive, true);

  cfg.blocking.strictness = 'gentle';
  cfg.session.strict = true;
  assert.equal(getEffectiveModes(cfg, at(35)).blockingActive, true);
});

test('"Never open" cannot be snoozed', () => {
  const cfg = createDefaultConfig();
  const now = Date.now();
  cfg.snoozeUntil = now + 60_000;
  assert.equal(getEffectiveModes(cfg, now).snoozed, true);
  cfg.blocking.strictness = 'strict';
  const modes = getEffectiveModes(cfg, now);
  assert.equal(modes.snoozed, false);
  assert.equal(modes.passesDisabled, true);
  assert.equal(modes.blockingActive, true);
});

test('sanitizeStudyPlan clamps bad input', () => {
  assert.deepEqual(sanitizeStudyPlan({ minutes: 9999, parts: 4, breakMinutes: 0, mode: 'x' }), {
    minutes: 480,
    parts: 4,
    breakMinutes: 1,
    mode: 'normal',
    type: 'Study',
    note: ''
  });
  assert.equal(sanitizeStudyPlan({ minutes: 12, parts: 10 }).parts, 2);
});

test('dial segments cover the whole session to scale', () => {
  const segments = getDialSegments({ minutes: 60, parts: 2, breakMinutes: 20 });
  assert.deepEqual(segments, [
    { start: 0, end: 30 / 80, isBreak: false },
    { start: 30 / 80, end: 50 / 80, isBreak: true },
    { start: 50 / 80, end: 1, isBreak: false }
  ]);
  assert.deepEqual(getDialSegments({ minutes: 45, parts: 1, breakMinutes: 5 }), [{ start: 0, end: 1, isBreak: false }]);
});
