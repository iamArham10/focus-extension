/**
 * Pure schedule, focus session, and snooze evaluation helpers.
 */

/**
 * Parses "HH:MM" into minutes since midnight [0..1439].
 * Returns null if invalid.
 */
export function parseTimeToMinutes(timeStr) {
  if (typeof timeStr !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * Evaluates whether a weekly schedule window is active at a given Date / timestamp.
 * Handles both same-day windows (09:00-17:00) and overnight windows (22:00-07:00).
 */
export function isScheduleActiveAt(schedule, nowMs = Date.now()) {
  if (!schedule || !schedule.enabled) return false;
  if (!Array.isArray(schedule.days) || schedule.days.length === 0) return false;
  if (!schedule.applyBlock && !schedule.applyPauseAll) return false;

  const startMin = parseTimeToMinutes(schedule.start);
  const endMin = parseTimeToMinutes(schedule.end);
  if (startMin === null || endMin === null) return false;

  const date = new Date(nowMs);
  const day = date.getDay(); // 0 = Sun .. 6 = Sat
  const currentMin = date.getHours() * 60 + date.getMinutes();

  if (startMin === endMin) {
    return schedule.days.includes(day);
  }

  if (startMin < endMin) {
    return schedule.days.includes(day) && currentMin >= startMin && currentMin < endMin;
  }

  // Overnight window (e.g., 22:00 -> 07:00)
  if (currentMin >= startMin) {
    return schedule.days.includes(day);
  }
  if (currentMin < endMin) {
    const prevDay = (day + 6) % 7;
    return schedule.days.includes(prevDay);
  }
  return false;
}

/**
 * Computes the effective live protection state from config and current time.
 * Locked Focus Sessions always override snooze so protection cannot be weakened.
 */
export function getEffectiveModes(config, nowMs = Date.now()) {
  const session = config?.session;
  const activeSession = Boolean(session?.active && session?.endsAt && nowMs < session.endsAt);
  const sessionRemainingMs = activeSession ? Math.max(0, session.endsAt - nowMs) : 0;
  const sessionLocked = Boolean(activeSession && session?.locked);

  // Locked session cannot be snoozed
  const snoozed = Boolean(!sessionLocked && config?.snoozeUntil && nowMs < config.snoozeUntil);
  const snoozeRemainingMs = snoozed ? Math.max(0, config.snoozeUntil - nowMs) : 0;

  const activeSchedules = Array.isArray(config?.schedules)
    ? config.schedules.filter((s) => isScheduleActiveAt(s, nowMs))
    : [];

  const scheduleBlockActive = activeSchedules.some((s) => s.applyBlock);
  const schedulePauseAllActive = activeSchedules.some((s) => s.applyPauseAll);
  const activeScheduleNames = activeSchedules.map((s) => s.name || 'Schedule');

  if (snoozed) {
    return {
      snoozed: true,
      snoozeRemainingMs,
      activeSession,
      sessionRemainingMs,
      sessionLocked: false,
      activeSchedules,
      activeScheduleNames,
      scheduleBlockActive,
      schedulePauseAllActive,
      blockingActive: false,
      pauseActive: false,
      pauseAllActive: false
    };
  }

  const manualBlockAlways = Boolean(config?.blocking?.enabled && config?.blocking?.mode === 'always');
  const blockingActive = activeSession || manualBlockAlways || scheduleBlockActive;

  const pauseActive = Boolean(config?.pause?.enabled || schedulePauseAllActive);
  const pauseAllActive = Boolean(
    (config?.pause?.enabled && config?.pause?.pauseAllWebsites) || schedulePauseAllActive
  );

  return {
    snoozed: false,
    snoozeRemainingMs: 0,
    activeSession,
    sessionRemainingMs,
    sessionLocked,
    activeSchedules,
    activeScheduleNames,
    scheduleBlockActive,
    schedulePauseAllActive,
    blockingActive,
    pauseActive,
    pauseAllActive
  };
}
