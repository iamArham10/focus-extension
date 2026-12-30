/** Runs the real service worker on a stand-in for Chrome, and sends it messages like the pages do. */
import assert from 'node:assert/strict';
import test from 'node:test';

const BASE = 'chrome-extension://still/';
const listeners = {};
const failing = new Set(); // Storage keys that can't be saved right now

function createArea() {
  let data = {};
  return {
    clear: () => (data = {}),
    async get(keys) {
      const wanted = keys == null ? Object.keys(data) : [keys].flat();
      return structuredClone(Object.fromEntries(wanted.filter((k) => k in data).map((k) => [k, data[k]])));
    },
    async set(values) {
      if (Object.keys(values).some((key) => failing.has(key))) throw new Error('Storage is full');
      Object.assign(data, structuredClone(values));
    },
    async remove(keys) {
      for (const key of [keys].flat()) delete data[key];
    }
  };
}

const local = createArea();
const session = createArea();
const event = (name) => ({ addListener: (fn) => (listeners[name] = fn) });
const nothing = async () => {};
globalThis.chrome = {
  runtime: {
    id: 'still',
    getURL: (path) => BASE + path,
    onInstalled: event('installed'),
    onStartup: event('startup'),
    onMessage: event('message')
  },
  storage: { local, session },
  alarms: { get: nothing, create: nothing, clear: nothing, onAlarm: event('alarm') },
  action: { setBadgeText: nothing, setBadgeBackgroundColor: nothing, setBadgeTextColor: nothing, setTitle: nothing },
  notifications: { create: nothing, clear: nothing },
  tabs: { query: async () => [], sendMessage: nothing, onRemoved: event('removed'), onUpdated: event('updated') },
  webNavigation: { onHistoryStateUpdated: event('history'), onReferenceFragmentUpdated: event('fragment') },
  commands: { onCommand: event('command') },
  declarativeNetRequest: {
    getDynamicRules: async () => [],
    getSessionRules: async () => [],
    updateDynamicRules: nothing,
    updateSessionRules: nothing,
    isRegexSupported: async () => ({ isSupported: true })
  }
};
await import('../src/background/service-worker.js');

const popup = { id: 'still', url: `${BASE}src/popup/popup.html` };
const webPage = { id: 'still', url: 'https://example.com/', frameId: 0, tab: { id: 1, url: 'https://example.com/' } };
const send = (message, sender = popup) => new Promise((resolve) => listeners.message(message, sender, resolve));
const getConfig = async () => (await send({ type: 'GET_STATE' })).config;
const getLog = async () => (await local.get('workLog')).workLog || [];
const tick = () => listeners.alarm({ name: 'still-tick' });
const start = (over) => send({ type: 'START_SESSION', minutes: 60, parts: 1, mode: 'normal', workType: 'Writing', ...over });

/** Moves the running session and its log entry back in time, as if it had started earlier. */
async function passTime(minutes) {
  const data = await local.get(['config', 'workLog']);
  const ms = minutes * 60_000;
  const running = [data.config.session, ...(data.workLog || []).filter((e) => e.status === 'running')];
  for (const item of running) {
    item.startedAt -= ms;
    item.endsAt -= ms;
  }
  await local.set(data);
}

test.beforeEach(() => {
  local.clear();
  session.clear();
  failing.clear();
});

test('a locked session refuses everything that would loosen blocking', async () => {
  assert.equal((await start({ mode: 'locked' })).ok, true);
  const config = await getConfig();
  const change = (fn) => {
    const next = structuredClone(config);
    fn(next);
    return send({ type: 'UPDATE_CONFIG', config: next });
  };
  const refused = [
    await send({ type: 'END_SESSION' }),
    await send({ type: 'SNOOZE', minutes: 5 }),
    await send({ type: 'SET_POWER', on: false }),
    await start(),
    await send({ type: 'SET_SITE_RULE', pattern: 'reddit.com', action: 'allow' }),
    await change((c) => (c.categories.social.enabled = false)),
    await change((c) => (c.categories.social.action = 'pause')),
    await change((c) => c.categories.social.disabledDomains.push('reddit.com')),
    await change((c) => (c.subpathRules[Object.keys(c.subpathRules)[0]].enabled = false)),
    await change((c) => c.customRules.push({ id: 'x', pattern: 'reddit.com', action: 'allow' })),
    await change((c) => c.customRules.push({ id: 'x', pattern: 'youtube.com/shorts', action: 'pause' }))
  ];
  assert.deepEqual(refused.map((r) => r.ok), refused.map(() => false));

  // Stricter is fine, and nothing sneaks in beside it
  const res = await change((c) => {
    c.customRules.push({ id: 'x', pattern: 'example.org', action: 'block' });
    c.snoozeUntil = Date.now() + 1e9;
    c.session.active = false;
  });
  assert.deepEqual([res.ok, res.modes.sessionLocked, res.config.snoozeUntil], [true, true, null]);
});

test('a backup made during a snooze does not turn blocking off', async () => {
  const config = await getConfig();
  const res = await send({ type: 'UPDATE_CONFIG', config: { ...config, snoozeUntil: Date.now() + 1e12 } });
  assert.deepEqual([res.ok, res.modes.snoozed, res.modes.blockingActive], [true, false, true]);
});

test('one switch turns everything on and off', async () => {
  const off = await send({ type: 'SET_POWER', on: false });
  assert.deepEqual([off.modes.blockingActive, off.modes.pauseActive, off.config.snoozeUntil], [false, false, null]);
  const on = await send({ type: 'SET_POWER', on: true });
  assert.deepEqual([on.modes.blockingActive, on.modes.pauseActive], [true, true]);

  await start();
  const ended = await send({ type: 'SET_POWER', on: false });
  assert.deepEqual([ended.modes.activeSession, ended.modes.blockingActive], [false, false]);
});

test('the keyboard shortcut works like the switch', async () => {
  const press = async () => {
    await listeners.command('toggle-blocking');
    const { modes } = await send({ type: 'GET_STATE' });
    return [modes.blockingActive, modes.pauseActive];
  };
  assert.deepEqual([await press(), await press()], [[false, false], [true, true]]);
});

test('turning off works during a schedule, until the schedule would have ended', async () => {
  const config = await getConfig();
  const allDays = [0, 1, 2, 3, 4, 5, 6];
  const schedule = { id: 's', name: 'S', enabled: true, days: allDays, applyBlock: true, applyPauseAll: false };
  // From an hour ago until an hour from now
  const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);
  Object.assign(schedule, { start: clock(Date.now() - 3_600_000), end: clock(Date.now() + 3_600_000) });
  config.schedules = [schedule];
  config.blocking.enabled = config.pause.enabled = false;
  const during = await send({ type: 'UPDATE_CONFIG', config });
  assert.deepEqual([during.modes.blockingActive, during.modes.pauseActive], [true, true]);

  const off = await send({ type: 'SET_POWER', on: false });
  assert.equal(off.modes.blockingActive, false);
  assert.equal(clock(off.config.snoozeUntil), schedule.end);
});

test('"Never open" cannot be turned off with the switch', async () => {
  const config = await getConfig();
  config.blocking.strictness = 'strict';
  await send({ type: 'UPDATE_CONFIG', config });
  assert.equal((await send({ type: 'SET_POWER', on: false })).ok, false);
});

test('nothing is blocked on a fresh install until setup is done', async () => {
  globalThis.chrome.tabs.create = async () => {};
  await listeners.installed({ reason: 'install' });
  const { modes } = await send({ type: 'GET_STATE' });
  assert.deepEqual([modes.blockingActive, modes.pauseActive], [false, false]);
});

test('web pages can only ask about themselves', async () => {
  for (const type of ['GET_STATE', 'START_SESSION', 'END_SESSION', 'SNOOZE', 'SET_POWER', 'UPDATE_CONFIG', 'SAVE_WORK', 'DELETE_WORK', 'IMPORT_HISTORY', 'CLEAR_STATS', 'RENAME_WORK_TYPE', 'SET_WORK_RESULT']) {
    assert.equal((await send({ type }, webPage)).ok, false, type);
  }
  const res = await send({ type: 'EVALUATE_URL', url: 'https://reddit.com/' }, webPage);
  assert.equal(res.evaluation.domain, 'example.com');
  assert.equal((await send({ type: 'GET_STATE' }, { id: 'someone-else' })).ok, false);
});

test('a session is logged even if its start could not be', async () => {
  failing.add('workLog');
  assert.equal((await start()).modes.blockingActive, true);
  assert.deepEqual(await getLog(), []);
  failing.clear();
  await tick();
  await passTime(45);
  await send({ type: 'END_SESSION' });
  assert.deepEqual((await getLog()).map((e) => [e.type, e.status, e.minutes]), [['Writing', 'stopped', 45]]);
});

test('a session stopped early keeps its real length if logging that was cut off', async () => {
  await start({ minutes: 120 });
  await passTime(5);
  failing.add('workLog');
  await send({ type: 'END_SESSION' });
  failing.clear();
  // Chrome opens again after the planned end
  const data = await local.get(['config', 'workLog']);
  const ms = 180 * 60_000;
  data.config.lastEnded.at -= ms;
  for (const e of data.workLog) Object.assign(e, { startedAt: e.startedAt - ms, endsAt: e.endsAt - ms });
  await local.set(data);
  await tick();
  assert.deepEqual((await getLog()).map((e) => [e.status, e.minutes]), [['stopped', 5]]);
});

test('starting over a running session logs both', async () => {
  await start();
  await passTime(20);
  await start({ workType: 'Reading' });
  assert.deepEqual((await getLog()).map((e) => [e.type, e.status, e.minutes]), [['Reading', 'running', 0], ['Writing', 'stopped', 20]]);
});

test('renaming a type of work renames it everywhere', async () => {
  await start();
  await local.set({ studyDraft: { type: 'Writing', minutes: 30 } });
  const { config } = await send({ type: 'RENAME_WORK_TYPE', from: 'Writing', to: ' Essays ' });
  assert.ok(config.work.types.includes('Essays') && !config.work.types.includes('Writing'));
  assert.deepEqual([config.study.type, config.session.type, (await getLog())[0].type], ['Essays', 'Essays', 'Essays']);
  assert.equal((await local.get('studyDraft')).studyDraft.type, 'Essays');
});

test('an edit changes only what it names', async () => {
  const startedAt = Date.now() - 3_600_000;
  await send({ type: 'SAVE_WORK', entry: { id: 'a', startedAt, minutes: 30, type: 'Study', note: 'One' } });
  await send({ type: 'SET_WORK_RESULT', id: 'a', result: 'From the popup' });
  assert.equal((await send({ type: 'SAVE_WORK', entry: { id: 'a', note: 'Two' } })).ok, true);
  assert.deepEqual((await getLog()).map((e) => [e.note, e.result, e.minutes]), [['Two', 'From the popup', 30]]);
  assert.equal((await send({ type: 'SAVE_WORK', entry: { id: 'gone', note: 'Two' } })).ok, false);
});

test('an imported log brings no running, future or broken entries', async () => {
  const startedAt = Date.now() - 3_600_000;
  const good = { id: 'good', startedAt, minutes: 30, type: 'Study', status: 'done', askResult: true, endedAt: 1e300 };
  const workLog = [
    good,
    { ...good, id: 'running', status: 'running', endsAt: startedAt + 60_000 },
    { ...good, id: 'future', startedAt: Date.now() + 1e10 },
    { id: 'broken' },
    null
  ];
  for (let i = 0; i < 2; i++) await send({ type: 'IMPORT_HISTORY', workLog, stats: {} });
  const log = await getLog();
  assert.deepEqual(log.map((e) => [e.id, e.askResult, e.endedAt]), [['good', false, startedAt + 30 * 60_000]]);
});

test('deleting the work log deletes the notes kept for next time', async () => {
  await start({ note: 'Private' });
  await passTime(10);
  await send({ type: 'END_SESSION' });
  await local.set({ studyDraft: { note: 'Private' }, resultDraft: { id: 'a', text: 'Private' } });
  await send({ type: 'DELETE_WORK', all: true });
  assert.equal(JSON.stringify(await local.get(null)).includes('Private'), false);
});
