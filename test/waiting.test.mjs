// Run: node --test test/waiting.test.mjs   (all data here is invented)
import test from 'node:test';
import assert from 'node:assert/strict';
import { toDo, waitingFor, isLate, news, pieces, HOUR } from '../public/waiting.js';

const at = min => new Date(Date.UTC(2030, 0, 1, 12) - min * 60000).toISOString(), NOW = Date.UTC(2030, 0, 1, 12), HEAD = 'a'.repeat(40);
const url = n => `https://github.com/example/app/pull/${n}`, run = n => `https://github.com/example/app/actions/runs/${n}`;
const pr = (n, o = {}) => ({ number: n, title: `Change ${n}`, repo: 'example/app', url: url(n), head: HEAD, canMerge: true, checks: 'SUCCESS', mergeable: 'MERGEABLE', review: null, ...o });
const ok = (n, o = {}) => ({ id: `r${n}`, pr: url(n), status: 'ok', head: HEAD, updated: at(30), ...o });
const state = ({ prs = [], approvals = [], ...board } = {}) => ({ board: { actions: [], tasks: [], decisions: [], reviews: [], aside: [], asks: [], ...board }, live: { prs: { data: { list: prs } }, approvals: { data: { list: approvals } } } });
const action = (id, o = {}) => ({ id, title: `Do ${id}`, status: 'open', created: at(10), updated: at(10), ...o });
const keys = s => waitingFor(s).map(x => x.key);

test('gathers every kind, oldest first', () => {
  const s = state({ actions: [action('a1', { created: at(20) })], decisions: [{ id: 'd1', title: 'Which?', status: 'open', created: at(90) }], asks: [{ id: 'k1', text: 'Delete it', status: 'open', created: at(5) }],
    reviews: [ok(1)], prs: [pr(1)], approvals: [{ repo: 'example/app', name: 'Release', title: 'v1', environment: 'npm', url: run(7), since: at(40) }] });
  assert.deepEqual(keys(s), ['decision d1', `release ${run(7)}`, `pr ${url(1)}`, 'action a1', 'ask k1']);
});
test('leaves out what is done, planned for later, set aside, answered or a folder', () => {
  assert.deepEqual(keys(state({ actions: [action('a1', { status: 'done' }), action('a2', { horizon: 'mid' }), action('a3', { horizon: 'long' }), action('a4', { url: url(9) })], aside: [{ url: url(9) }],
    decisions: [{ id: 'd1', title: 'x', status: 'answered' }], asks: [{ id: 'k1', text: 'x', status: 'expired' }, { id: 'k2', text: 'x', status: 'open', folder: '/tmp/x' }] })), []);
});
test('an action about a pull request or a release run replaces the reminder for it', () => {
  const base = { reviews: [ok(1)], prs: [pr(1)], approvals: [{ repo: 'example/app', name: 'Release', title: 'v1', environment: 'npm', url: run(7), since: at(40) }] };
  assert.deepEqual(keys(state({ ...base, actions: [action('a1', { url: `${url(1)}/files` }), action('a2', { url: run(7) })] })), ['action a1', 'action a2']);
  assert.deepEqual(keys(state({ ...base, actions: [action('a1', { url: url(1), horizon: 'mid' }), action('a2', { url: run(7), horizon: 'mid' })] })), []);
  assert.equal(keys(state({ ...base, actions: [action('a1', { url: url(11) })] })).length, 3); // 11 is not 1
});
test('the same action twice is one entry; two actions on one page stay two', () => {
  assert.equal(keys(state({ actions: [action('a1', { title: 'Same' }), action('a2', { title: 'Same' })] })).length, 1);
  assert.equal(keys(state({ actions: [action('a1', { url: url(1) }), action('a2', { url: url(1) })] })).length, 2);
});
test('one release run in two environments is one entry, and Done hides it until it waits again', () => {
  const l = since => ['npm', 'crates'].map(environment => ({ repo: 'example/app', name: 'Release', title: 'v1', environment, url: run(7), since })), done = [action('x', { status: 'done', url: run(7), updated: at(20) })];
  assert.equal(toDo(state({ approvals: l(at(40)) }))[0].title, 'Approve “npm” and “crates” for v1');
  assert.equal(keys(state({ approvals: l(at(40)), actions: done })).length, 0);
  assert.equal(keys(state({ approvals: l(at(10)), actions: done })).length, 1);
});
test('a pull request waits only while the reviewed commit is current and its checks pass', () => {
  for (const [p, r, n] of [[{}, {}, 1], [{ head: 'b'.repeat(40) }, {}, 0], [{ checks: 'FAILURE' }, {}, 0], [{ checks: 'PENDING' }, {}, 0], [{ mergeable: 'CONFLICTING' }, {}, 0], [{}, { status: 'changes' }, 0]])
    assert.equal(keys(state({ prs: [pr(1, p)], reviews: [ok(1, r)] })).length, n, JSON.stringify([p, r]));
});
test('says what it holds up', () => {
  const s = state({ tasks: [{ id: 't1', title: 'Ship it', status: 'waiting', pr: url(1) }], actions: [action('a1', { holds: 'The demo' }), action('a2', { task: 't1' }), action('a3')], reviews: [ok(1)], prs: [pr(1)] });
  assert.deepEqual(Object.fromEntries(waitingFor(s).map(x => [x.key, x.holds])), { 'action a1': 'The demo', 'action a2': 'The task “Ship it”', 'action a3': '', [`pr ${url(1)}`]: 'The task “Ship it”' });
});
test('works before GitHub has answered, puts an unknown start last, and marks an hour', () => {
  const s = state({ actions: [action('a1', { created: undefined }), action('a2', { since: at(60), created: at(900) })] }); s.live.prs.data = s.live.approvals.data = null;
  const l = waitingFor(s); assert.deepEqual(l.map(x => [x.key, isLate(x, NOW)]), [['action a2', true], ['action a1', false]]);
  assert.equal(isLate({ since: at(59) }, NOW), false);
});
test('news: the first load is silent, a new item is told once, and there is one reminder', () => {
  const x = { key: 'a', source: 'board', since: at(0) }, y = { key: 'b', source: 'board', since: at(0) }, p = { key: 'p', source: 'prs', since: at(0) }, board = new Set(['board']);
  let r = news([x], {}, { now: NOW, ready: new Set(), away: true }); assert.equal(r.fresh.length, 0);
  r = news([x, y, p], r.seen, { now: NOW + 1000, ready: board, away: true }); assert.deepEqual(r.fresh, [y]); // p came with the first answer about pull requests
  r = news([x, y], r.seen, { now: NOW + 2000, ready: board, away: true }); assert.equal(r.fresh.length, 0);
  r = news([x, y, p], r.seen, { now: NOW + 3000, ready: new Set(['board', 'prs']), away: true }); assert.equal(r.fresh.length, 0); // away for a moment is not new
  assert.equal(r.remind.length, 0);
  r = news([y], r.seen, { now: NOW + HOUR + 1000, ready: board, away: true }); assert.deepEqual(r.remind, [y]);
  r = news([y], r.seen, { now: NOW + 2 * HOUR, ready: board, away: true }); assert.deepEqual([r.remind.length, r.fresh.length], [0, 0]);
  r = news([y], r.seen, { now: NOW + 9 * 24 * HOUR, ready: board, away: true }); assert.equal(Object.keys(r.seen).length, 1);
});
test('code between ``` lines is kept exactly', () => {
  const code = '  ssh desk-2 \\\n\tuptime\n\nopen https://github.com/example/app/pull/1  ';
  assert.deepEqual(pieces(`Run this:\n\`\`\`bash\n${code}\n\`\`\`\nThen tell me.`), [{ text: 'Run this:' }, { code }, { text: 'Then tell me.' }]);
  assert.deepEqual(pieces('```\na\n```\n```\nb\n```'), [{ code: 'a' }, { code: 'b' }]);
  for (const t of ['no code', 'open\n```\nnever closed', 'inline ```x``` stays', 'a\n\nb']) assert.deepEqual(pieces(t), [{ text: t }]);
});
