/**
 * The work log: one entry per study session, plus any added by hand.
 * Pure functions only. Storage lives in storage.js.
 */

import { cleanText, DEFAULT_WORK_TYPES, MAX_NOTE_LENGTH, MAX_TYPE_LENGTH } from './defaults.js';
import { EARLY_SKEW_MS, getDayKey, getFocusedMs } from './schedule.js';

const MAX_ENTRY_MINUTES = 24 * 60;
const MAX_ENTRIES = 20_000;
const MAX_ENTRY_SPAN_MS = 48 * 3_600_000; // With breaks
const VALID_STATUS = new Set(['running', 'done', 'stopped', 'manual']);
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Returns a safe entry, or null if it makes no sense. Entries can come from a backup file. */
export function sanitizeEntry(raw) {
  const startedAt = Number(raw?.startedAt);
  if (!Number.isFinite(startedAt) || startedAt <= 0 || Number.isNaN(new Date(startedAt).getTime())) return null;
  const status = VALID_STATUS.has(raw.status) ? raw.status : 'manual';
  const minutes = Math.round(Number(raw.minutes) || 0);
  if (status !== 'running' && (minutes < 1 || minutes > MAX_ENTRY_MINUTES)) return null;

  const endedAt = Number(raw.endedAt);
  const endIsValid = endedAt >= startedAt && endedAt <= startedAt + MAX_ENTRY_SPAN_MS;
  const entry = {
    id: cleanText(raw.id, 60) || `work-${startedAt}`,
    type: cleanText(raw.type, MAX_TYPE_LENGTH) || DEFAULT_WORK_TYPES[0],
    note: cleanText(raw.note, MAX_NOTE_LENGTH),
    result: cleanText(raw.result, MAX_NOTE_LENGTH),
    startedAt,
    endedAt: status === 'running' ? null : endIsValid ? endedAt : startedAt + minutes * 60_000,
    minutes,
    status,
    askResult: Boolean(raw.askResult)
  };
  if (status === 'running') {
    entry.endsAt = Number(raw.endsAt) || startedAt;
    entry.parts = Math.max(1, Math.round(Number(raw.parts)) || 1);
    entry.breakMinutes = Math.max(0, Math.round(Number(raw.breakMinutes)) || 0);
  }
  return entry;
}

/** Newest first, one entry per id. */
export function sanitizeLog(raw) {
  const byId = new Map();
  for (const item of Array.isArray(raw) ? raw : []) {
    const entry = sanitizeEntry(item);
    if (entry && !byId.has(entry.id)) byId.set(entry.id, entry);
  }
  return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_ENTRIES);
}

export function createSessionEntry(session) {
  return sanitizeEntry({ ...session, status: 'running' });
}

/**
 * Finishes every running entry except the session that is on now. It works from the clock, so it
 * gives the same answer if the browser was closed when the session ended. `lastEnded` has the real
 * end of a session that was stopped, in case the browser closed before that was logged.
 * A session stopped within its first minute was probably a mistake, so it isn't kept.
 */
export function settleLog(log, activeSessionId, nowMs, lastEnded = null) {
  const finished = [];
  const next = [];
  for (const entry of log) {
    if (entry.status !== 'running' || entry.id === activeSessionId) {
      next.push(entry);
      continue;
    }
    const stoppedAt = lastEnded?.id === entry.id ? Math.min(lastEnded.at, nowMs) : nowMs;
    const completed = stoppedAt + EARLY_SKEW_MS >= entry.endsAt;
    const endedAt = completed ? entry.endsAt : stoppedAt;
    const done = sanitizeEntry({
      ...entry,
      endedAt,
      minutes: Math.floor(getFocusedMs(entry, endedAt) / 60_000),
      status: completed ? 'done' : 'stopped',
      askResult: true
    });
    if (!done) continue;
    finished.push(done);
    next.push(done);
  }
  // Only ask about the latest one
  const latest = finished[0];
  return { log: latest ? next.map((e) => (e === latest ? e : { ...e, askResult: false })) : next, finished };
}

export function getEntryMinutes(entry, nowMs = Date.now()) {
  if (entry.status !== 'running') return entry.minutes;
  return Math.floor(getFocusedMs(entry, Math.min(nowMs, entry.endsAt)) / 60_000);
}

/** Minutes per day, like { '2026-12-29': 95 }. Work past midnight counts for the day it started. */
export function getMinutesByDay(log, nowMs = Date.now()) {
  const days = {};
  for (const entry of log) {
    const key = getDayKey(entry.startedAt);
    days[key] = (days[key] || 0) + getEntryMinutes(entry, nowMs);
  }
  return days;
}

/** Days in a row that met the goal. Today counts once it's met, and doesn't break the streak before. */
export function getStreak(minutesByDay, goalMinutes, nowMs = Date.now()) {
  if (!goalMinutes) return 0;
  const met = (date) => (minutesByDay[getDayKey(date.getTime())] || 0) >= goalMinutes;
  const day = new Date(nowMs);
  day.setHours(12, 0, 0, 0); // Noon, so changing clocks can't skip a day
  let streak = met(day) ? 1 : 0;
  day.setDate(day.getDate() - 1);
  while (met(day)) {
    streak += 1;
    day.setDate(day.getDate() - 1);
  }
  return streak;
}

/** The session to ask about in the popup, if one ended recently. */
export function getEntryToAskAbout(log, nowMs = Date.now()) {
  return log.find((e) => e.askResult && e.status !== 'running' && nowMs - e.endedAt < 12 * 3_600_000) || null;
}

export function toCsv(log) {
  const pad = (n) => String(n).padStart(2, '0');
  const time = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const cell = (value) => {
    // A leading = + - or @ would make a spreadsheet run the text as a formula
    const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const status = { done: 'Finished', stopped: 'Stopped early', manual: 'Added by hand' };
  const rows = log
    .filter((e) => e.status !== 'running')
    .map((e) => [
      getDayKey(e.startedAt),
      time(e.startedAt),
      time(e.endedAt),
      e.minutes,
      e.type,
      e.note,
      e.result,
      status[e.status]
    ]);
  const header = ['Date', 'Start', 'End', 'Focused minutes', 'Type', 'Working on', 'Got done', 'Status'];
  return `${[header, ...rows].map((row) => row.map((v) => cell(v)).join(',')).join('\r\n')}\r\n`;
}

/** Combines stats from a backup with ours. Takes the higher count, so importing twice adds nothing. */
export function mergeStats(current, imported) {
  const count = (value) => Math.max(0, Math.round(Number(value)) || 0);
  const higher = (a, b, keys) => Object.fromEntries(keys.map((k) => [k, Math.max(count(a?.[k]), count(b?.[k]))]));
  const merged = { ...current };
  for (const [day, bucket] of Object.entries(imported && typeof imported === 'object' ? imported : {})) {
    if (!DAY_KEY.test(day) || !bucket || typeof bucket !== 'object') continue;
    const mine = merged[day];
    const domains = new Set([...Object.keys(mine?.domains || {}), ...Object.keys(bucket.domains || {})]);
    merged[day] = {
      ...higher(mine, bucket, ['resisted', 'blocked', 'continued', 'focusedMinutes']),
      domains: Object.fromEntries(
        [...domains]
          .filter((domain) => /^[a-z0-9.-]{1,253}$/i.test(domain))
          .map((d) => [d, higher(mine?.domains?.[d], bucket.domains?.[d], ['resisted', 'blocked', 'continued'])])
      )
    };
  }
  return merged;
}
