// Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { check } from '../settings.mjs';

test('the example file says the same as the defaults', () => {
  assert.deepEqual(check(JSON.parse(fs.readFileSync(new URL('../settings.example.json', import.meta.url), 'utf8'))), check({}));
});
test('one machine, no watchdog and no film themes unless asked for', () => {
  const s = check({}); assert.deepEqual([s.name, s.port, s.remotes, s.watchdog.on, s.filmThemes], ['Mission control', 4787, [], false, false]);
});
test('refuses what could end up in a page, a command or on another machine', () => {
  for (const bad of [{ name: '<b>' }, { name: '' }, { name: 'a"b' }, { port: 80 }, { port: '4787' }, { port: 4787.5 }, { root: 'relative' }, { pushContact: 'http://x.example' }, { unknown: 1 }, { buildWatchdog: { on: 'yes' } }, { releaseOwners: ['a/b'] },
    ...[{ ssh: '-oProxyCommand=x' }, { ssh: 'local' }, { ssh: 'a b' }, { ssh: 'm', root: '~/$(id)' }, { ssh: 'm', root: '/a/../b' }, { ssh: 'm', root: '/a"b' }, { ssh: 'm', claudeConfigDir: '`id`' }, { ssh: 'm', extra: 1 }].map(r => ({ remotes: [r] })), { remotes: [{ ssh: 'm' }, { ssh: 'm' }] }])
    assert.throws(() => check(bad), /^Error: settings: /, JSON.stringify(bad));
  assert.equal(check({ remotes: [{ ssh: 'desk-2', root: '~/code' }] }).remotes[0].root, '~/code');
});
