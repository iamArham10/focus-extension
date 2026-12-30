/**
 * Pure schedule, study session, and snooze evaluation helpers.
 */

export const EARLY_SKEW_MS = 1500; // Alarms can fire slightly early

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

/** The next minute the schedules turn Still on or off, or null if that isn't within a week. */
export function getScheduleChange(schedules, nowMs = Date.now()) {
  const enabled = (schedules || []).filter((s) => s.enabled);
  if (enabled.length === 0) return null;
  const isActive = (ms) => enabled.some((s) => isScheduleActiveAt(s, ms));
  const activeNow = isActive(nowMs);
  const minute = new Date(nowMs).setSeconds(0, 0);
  for (let i = 1; i <= 7 * 24 * 60; i++) {
    const at = minute + i * 60_000;
    if (isActive(at) !== activeNow) return at;
  }
  return null;
}

/** When a session ends: all the focus time plus the breaks between its parts. */
export function computeSessionEnd(startedAt, minutes, parts, breakMinutes) {
  return startedAt + (minutes + (parts - 1) * breakMinutes) * 60_000;
}

/**
 * Where a session is right now. Derived from the clock alone, so it stays right
 * after the service worker restarts or the computer sleeps.
 * Returns null when no session is running.
 */
export function getSessionPhase(session, nowMs = Date.now()) {
  if (!session?.active || !session.endsAt || nowMs >= session.endsAt) return null;

  const parts = Math.max(1, session.parts || 1);
  const breakMs = (session.breakMinutes || 0) * 60_000;
  if (parts === 1 || breakMs === 0 || !session.startedAt) {
    return { onBreak: false, part: 1, parts: 1, phaseEndsAt: session.endsAt };
  }

  const focusMs = Math.round((session.endsAt - session.startedAt - (parts - 1) * breakMs) / parts);
  const cycleMs = focusMs + breakMs;
  const elapsed = Math.max(0, nowMs - session.startedAt);
  const index = Math.min(parts - 1, Math.floor(elapsed / cycleMs));
  const cycleStart = session.startedAt + index * cycleMs;
  const isLast = index === parts - 1;
  const onBreak = !isLast && nowMs >= cycleStart + focusMs;

  return {
    onBreak,
    part: index + 1, // During a break, the part that just finished
    parts,
    phaseEndsAt: isLast ? session.endsAt : cycleStart + (onBreak ? cycleMs : focusMs)
  };
}

/** Focus time from the start of a session until a moment in it, leaving out breaks. */
export function getFocusedMs(session, untilMs) {
  const parts = Math.max(1, session.parts || 1);
  const breakMs = parts > 1 ? (session.breakMinutes || 0) * 60_000 : 0;
  const focusMs = (session.endsAt - session.startedAt - (parts - 1) * breakMs) / parts;
  const elapsed = Math.max(0, Math.min(untilMs, session.endsAt) - session.startedAt);
  const cycles = Math.floor(elapsed / (focusMs + breakMs));
  return Math.min(parts * focusMs, cycles * focusMs + Math.min(focusMs, elapsed - cycles * (focusMs + breakMs)));
}

/** The local date, like "2026-12-29". */
export function getDayKey(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Computes the effective live protection state from config and current time.
 * Locked study sessions always override snooze so protection cannot be weakened.
 */
export function getEffectiveModes(config, nowMs = Date.now()) {
  const session = config?.session;
  const activeSession = Boolean(session?.active && session?.endsAt && nowMs < session.endsAt);
  const sessionLocked = Boolean(activeSession && session?.locked);
  const sessionStrict = Boolean(activeSession && session?.strict);
  const phase = getSessionPhase(session, nowMs);
  const onBreak = Boolean(phase?.onBreak);

  // "Never open" in Settings: no 5 minute passes, no snooze, and breaks open nothing
  const neverOpen = config?.blocking?.strictness === 'strict';
  const passesDisabled = sessionLocked || neverOpen;
  const breakOpensSites = onBreak && !sessionStrict && !neverOpen;
  const sessionInfo = { sessionStrict, phase, onBreak, breakOpensSites, neverOpen, passesDisabled };

  const snoozed = Boolean(!passesDisabled && config?.snoozeUntil && nowMs < config.snoozeUntil);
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
      sessionLocked: false,
      ...sessionInfo,
      blockPaused: false,
      activeScheduleNames,
      scheduleBlockActive,
      schedulePauseAllActive,
      blockingActive: false,
      pauseActive: false,
      pauseAllActive: false
    };
  }

  const manualBlockAlways = Boolean(config?.blocking?.enabled);
  // A break opens sites even if blocking is otherwise always on, or it would not be a break
  const blockingActive = !breakOpensSites && (activeSession || manualBlockAlways || scheduleBlockActive);

  // A session or a schedule turns all of Still on, not just the blocking half
  const pauseActive = Boolean(config?.pause?.enabled || schedulePauseAllActive || blockingActive);
  const pauseAllActive = Boolean((pauseActive && config?.pause?.pauseAllWebsites) || schedulePauseAllActive);

  return {
    snoozed: false,
    snoozeRemainingMs: 0,
    activeSession,
    sessionLocked,
    ...sessionInfo,
    blockPaused: sessionStrict,
    activeScheduleNames,
    scheduleBlockActive,
    schedulePauseAllActive,
    blockingActive,
    pauseActive,
    pauseAllActive
  };
}

/** When Still will next turn on by itself, for while it is off. Null if it won't within a week. */
export function getTurnOnTime(config, nowMs = Date.now()) {
  const at = Math.max(nowMs, config.snoozeUntil || 0);
  const { blockingActive, pauseActive } = getEffectiveModes({ ...config, snoozeUntil: null }, at);
  // Turning Still off during a schedule lasts until that ends, so it can stay off after that too
  return blockingActive || pauseActive ? at : getScheduleChange(config.schedules, at);
}
