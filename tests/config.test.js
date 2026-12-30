import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_MESSAGE,
  MAX_CUSTOM_RULES,
  MAX_MESSAGE_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_REDIRECT_LENGTH,
  MAX_SESSION_MINUTES,
  MAX_TYPE_LENGTH,
  createDefaultConfig,
  mergeConfig
} from '../src/shared/defaults.js';

test('saved settings survive being read back', () => {
  const config = createDefaultConfig();
  config.work.goalMinutes = 90;
  config.schedules[0].start = '22:15';
  config.session = { ...config.session, active: true, startedAt: 1000, endsAt: 2000, strict: true, locked: true, id: 's', type: 'Study', note: '' };
  config.lastEnded = { id: 'old', at: 500 };
  assert.deepEqual(mergeConfig(JSON.parse(JSON.stringify(config))), config);
});

test('older settings with two switches become one', () => {
  const read = (blocking, pause) => {
    const config = mergeConfig({ blocking: { enabled: blocking }, pause: { enabled: pause } });
    return [config.blocking.enabled, config.pause.enabled];
  };
  assert.deepEqual(read(true, false), [true, true]);
  assert.deepEqual(read(false, true), [true, true]);
  assert.deepEqual(read(false, false), [false, false]);
  assert.deepEqual(read(false, undefined), [false, false]);
});

test('a strict session is always locked', () => {
  assert.equal(mergeConfig({ session: { active: true, strict: true, locked: false } }).session.locked, true);
});

test('custom rules are deduplicated and capped', () => {
  const rules = Array.from({ length: MAX_CUSTOM_RULES + 5 }, (_, i) => ({ pattern: `site${i}.com`, action: 'block' }));
  const { customRules } = mergeConfig({ customRules: [{ pattern: 'site0.com', action: 'allow' }, ...rules] });
  assert.equal(customRules.length, MAX_CUSTOM_RULES);
  assert.deepEqual(customRules.filter((r) => r.pattern === 'site0.com').map((r) => r.action), ['allow']);
});

test('the old default message is replaced, but not one someone wrote', () => {
  const read = (mantra) => mergeConfig({ blocking: { mantra } }).blocking.mantra;
  assert.equal(read('Stay with what matters right now.'), DEFAULT_MESSAGE);
  assert.equal(read('Finish the essay.'), 'Finish the essay.');
});

test('text boxes stop at the same length as the saved settings', () => {
  const popup = readFileSync('src/popup/popup.html', 'utf8');
  const options = readFileSync('src/options/options.html', 'utf8');
  const limit = (html, id, attr = 'maxlength') =>
    Number(new RegExp(`<input[^>]*id="${id}"[^>]*\\b${attr}="(\\d+)"`).exec(html)?.[1]);

  assert.equal(limit(popup, 'customMinutesInput', 'max'), MAX_SESSION_MINUTES);
  for (const id of ['noteInput', 'resultInput']) assert.equal(limit(popup, id), MAX_NOTE_LENGTH, id);
  for (const id of ['workNote', 'workResult']) assert.equal(limit(options, id), MAX_NOTE_LENGTH, id);
  assert.equal(limit(options, 'newTypeInput'), MAX_TYPE_LENGTH);
  assert.equal(limit(options, 'optMantra'), MAX_MESSAGE_LENGTH);
  assert.equal(limit(options, 'optCustomRedirect'), MAX_REDIRECT_LENGTH);
});
