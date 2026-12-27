import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultConfig } from '../src/shared/defaults.js';
import { getEffectiveModes, isScheduleActiveAt, parseTimeToMinutes } from '../src/shared/schedule.js';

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
