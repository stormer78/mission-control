// Run: node --test test/push.test.mjs   Nothing here reaches a real push service: `request` sends everything to a local one.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { allowed, encrypt, vapid, due, pushes, post, TEXT, MAX_DEVICES, HOLD } from '../push.mjs';
import { HOUR } from '../public/waiting.js';

const b = s => Buffer.from(s, 'base64url');
// What a device does with a message (the other half of RFC 8291).
function open(body, priv, auth) {
  const ua = crypto.createECDH('prime256v1'); ua.setPrivateKey(priv);
  const salt = body.subarray(0, 16), us = body.subarray(21, 86), h = (i, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', i, s, info, n));
  const ikm = h(ua.computeSecret(us), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), us]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', h(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), h(ikm, salt, 'Content-Encoding: nonce\0', 12)); d.setAuthTag(body.subarray(-16));
  const p = Buffer.concat([d.update(body.subarray(86, -16)), d.final()]), end = p.lastIndexOf(2);
  assert.ok(p.subarray(end + 1).every(x => x === 0)); return p.subarray(0, end).toString();
}
test('encryption gives the example in RFC 8291, section 5', () => {
  const ua = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  const out = encrypt('When I grow up, I want to be a watermelon', ua, { salt: b('DGv6ra1nlYgDCS1FRnbzlw'), own: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') });
  assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  assert.equal(open(out, b('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94'), b(ua.auth)), 'When I grow up, I want to be a watermelon');
});
test('only the listed push hosts, over https', () => {
  for (const u of ['https://web.push.apple.com/QAbc', 'https://fcm.googleapis.com/fcm/send/x:y', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x', 'https://fcm.googleapis.com:443/x']) assert.ok(allowed(u), u);
  for (const u of ['http://web.push.apple.com/x', 'https://web.push.apple.com:8443/x', 'https://a@web.push.apple.com/x', 'https://web.push.apple.com.evil.example/x', 'https://evil.example/web.push.apple.com', 'https://web.push.apple.com./x', 'https://x.web.push.apple.com/x', 'https://127.0.0.1/x', 'https://169.254.169.254/x', 'https://localhost/x', 'https://[::1]/x',
    'https://notify.windows.com/x', 'https://a.b.notify.windows.com/x', 'https://wns2-by3p.notify.windows.com.evil.example/x', 'file:///etc/passwd', 'x', '', null, {}, `https://web.push.apple.com/${'a'.repeat(1000)}`]) assert.equal(allowed(u), null, String(u));
});

// ---------- a local push service and a clock that the test moves ----------
const got = []; let answer = () => 201;
const service = http.createServer((q, r) => { const p = []; q.on('data', d => p.push(d)); q.on('end', () => { got.push({ path: q.url, headers: q.headers, body: Buffer.concat(p) }); const a = answer(q); if (a === null) return; r.writeHead(a, a >= 300 && a < 400 ? { Location: `http://127.0.0.1:${service.address().port}/inside` } : {}); r.end(a >= 400 ? '{"reason":"BadJwtToken"}' : ''); }); });
await new Promise(ok => service.listen(0, '127.0.0.1', ok)); test.after(() => { service.closeAllConnections(); service.close(); });
const request = (u, o, cb) => http.request({ ...o, host: '127.0.0.1', port: service.address().port, path: u.pathname, agent: undefined }, cb);
class No extends Error {}
function setup(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-push-'))) {
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const c = { t: Date.UTC(2030, 0, 1), dir, logs: [] }; c.start = () => { c.p = pushes({ dir, sub: 'https://dashboard.example', refuse: m => new No(m), log: m => c.logs.push(m), request, now: () => c.t }); }; c.start();
  c.tick = async (min, items, ready = ['board', 'prs']) => { c.t += min * 60000; const n = got.length; await c.p.tick(items, ready); return got.slice(n); }; return c;
}
const device = (n = 1, host = 'web.push.apple.com') => { const e = crypto.createECDH('prime256v1'), auth = crypto.randomBytes(16); e.generateKeys(); return { priv: e.getPrivateKey(), secret: auth, body: { endpoint: `https://${host}/device-${n}`, p256dh: e.getPublicKey('base64url'), auth: auth.toString('base64url'), name: `Phone ${n}` } }; };
const item = (k, o = {}) => ({ key: k, source: 'board', since: 's', title: 'PRIVATE TITLE', ...o }), said = (l, d) => l.map(x => open(x.body, d.priv, d.secret));

test('first run silent; held a minute and bundled; one reminder; the text is fixed and all have one length', async () => {
  const c = setup(), d = device(); await c.tick(0, [item('old')]); c.p.add(d.body);
  assert.equal((await c.tick(5, [item('old')])).length, 0);
  assert.equal((await c.tick(1, [item('old'), item('a')])).length, 0);
  assert.equal((await c.tick(0.5, [item('old'), item('a'), item('b')])).length, 0);
  const one = await c.tick(0.6, [item('old'), item('a'), item('b')]); assert.deepEqual(said(one, d), [TEXT.new]);
  assert.equal((await c.tick(30, [item('old'), item('a'), item('b')])).length, 0);
  const again = await c.tick(31, [item('old'), item('a'), item('b')]); assert.deepEqual(said(again, d), [TEXT.again]);
  assert.equal((await c.tick(200, [item('old'), item('a'), item('b')])).length, 0);
  await c.p.test(c.p.view().devices[0].id); assert.deepEqual(said(got.slice(-1), d), [TEXT.test]);
  assert.equal(new Set([one[0], again[0], got.at(-1)].map(x => x.body.length)).size, 1);
  assert.deepEqual(Object.keys(one[0].headers).sort(), ['authorization', 'connection', 'content-encoding', 'content-length', 'content-type', 'host', 'ttl', 'urgency']);
});
test('the signature is valid and names only the push service, a short life and the address of the dashboard', () => {
  const c = setup(), key = JSON.parse(fs.readFileSync(path.join(c.dir, 'push-key.json'))), v = vapid(new URL('https://web.push.apple.com/secret-path'), key, 'https://dashboard.example', 1e12);
  const [, h, p, s, k] = v.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/), raw = b(k), pub = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: 'ieee-p1363' }, b(s)));
  assert.deepEqual([JSON.parse(b(h)), JSON.parse(b(p))], [{ typ: 'JWT', alg: 'ES256' }, { aud: 'https://web.push.apple.com', exp: 1e9 + 3600, sub: 'https://dashboard.example' }]);
});
test('settled within the minute: no alert; away for a moment: still told', async () => {
  const c = setup(), d = device(); await c.tick(0, []); c.p.add(d.body);
  await c.tick(1, [item('a')]); assert.equal((await c.tick(2, [])).length, 0);
  assert.equal((await c.tick(1, [item('a')])).length, 1);
});
test('a restart tells nothing old, and loses nothing that was on its way', async () => {
  const c = setup(), d = device(); await c.tick(0, [item('old')]); c.p.add(d.body); await c.tick(1, [item('old'), item('a')]);
  c.start(); assert.equal((await c.tick(0.1, [], ['board'])).length, 0); // nothing read yet
  assert.equal((await c.tick(1, [item('old'), item('a')])).length, 1);
  c.start(); assert.equal((await c.tick(5, [item('old'), item('a')])).length, 0);
  answer = () => 503; await c.tick(1, [item('old'), item('a'), item('n')]); assert.equal((await c.tick(1, [item('old'), item('a'), item('n')])).length, 1); answer = () => 201;
  c.start(); assert.equal((await c.tick(1, [item('old'), item('a'), item('n')])).length, 1); // the retry after the restart
  c.start(); assert.equal((await c.tick(60 * 24 * 9, [item('old')])).length, 0); // off for nine days
});
test('what a source brings the first time is not news', () => {
  const m = { seen: {}, sources: [] }, p = { ...item('p'), source: 'prs' }; due([], m, ['board'], 1); due([p], m, ['board', 'prs'], 2);
  assert.deepEqual(due([p], m, ['board', 'prs'], 2 + HOUR), { new: [], again: [] });
  due([p, { ...p, key: 'q' }], m, ['board', 'prs'], 3 + HOUR); assert.deepEqual(due([p, { ...p, key: 'q' }], m, ['board', 'prs'], 3 + HOUR + HOLD), { new: ['q s'], again: [] });
});
test('404 and 410 remove the device and say so', async () => {
  for (const code of [404, 410]) { const c = setup(); await c.tick(0, []); c.p.add(device().body); c.p.add(device(2).body); answer = q => q.url === '/device-1' ? code : 201;
    await c.tick(1, [item('a')]); assert.equal((await c.tick(1, [item('a')])).length, 2); answer = () => 201;
    assert.deepEqual([c.p.view().devices.map(d => d.name), c.p.view().gone.map(g => g.name)], [['Phone 2'], ['Phone 1']]); assert.ok(c.p.view().devices[0].ok); }
});
test('other errors: three more tries, then it shows; a redirect is not followed', async () => {
  const c = setup(); await c.tick(0, []); c.p.add(device().body); answer = () => 307; let n = 0;
  await c.tick(1, [item('a')]); for (let i = 0; i < 40; i++) { const l = await c.tick(0.5, [item('a')]); n += l.length; assert.ok(l.every(x => x.path === '/device-1')); }
  answer = () => 201; assert.equal(n, 4); assert.equal(c.p.view().devices[0].failed.why, 'answer 307');
  answer = () => 403; await assert.rejects(c.p.test(c.p.view().devices[0].id), /answer 403, BadJwtToken/); answer = () => 201;
  await assert.rejects(c.p.test(c.p.view().devices[0].id), /Wait/); c.t += 6000; await c.p.test(c.p.view().devices[0].id); assert.equal(c.p.view().devices[0].failed, undefined);
});
test('settled while a retry waits: it is not sent', async () => {
  const c = setup(); await c.tick(0, []); c.p.add(device().body); answer = () => 500; await c.tick(1, [item('a')]); await c.tick(1, [item('a')]); answer = () => 201;
  assert.equal((await c.tick(5, [])).length, 0);
});
test('a long answer is cut and a dead service gives no answer', async () => {
  const big = http.createServer((q, r) => { r.writeHead(500); const w = setInterval(() => r.write('x'.repeat(1000)), 1); r.on('close', () => clearInterval(w)); }); await new Promise(ok => big.listen(0, '127.0.0.1', ok));
  const port = big.address().port, r = () => post(new URL('https://web.push.apple.com/x'), {}, Buffer.from('x'), (u, o, cb) => http.request({ ...o, host: '127.0.0.1', port, agent: undefined }, cb));
  assert.equal((await r()).status, 500); big.closeAllConnections(); await new Promise(ok => big.close(ok)); assert.equal((await r()).status, 0);
});
test('refuses bad devices, keeps at most ten, and tells nobody their addresses', async () => {
  const c = setup(), ok = device().body, bad = o => assert.throws(() => c.p.add({ ...ok, ...o }), No);
  bad({ endpoint: 'https://127.0.0.1/x' }); bad({ p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url') }); bad({ p256dh: 'x' }); bad({ auth: 'eA' }); bad({ name: '<b>' }); bad({ name: '' }); bad({ endpoint: ['x'] });
  for (let i = 1; i <= MAX_DEVICES; i++) c.p.add(device(i).body); assert.throws(() => c.p.add(device(11).body), /10 devices/); c.p.add(device(1).body);
  const seen = JSON.stringify([c.p.view(), c.logs]), key = JSON.parse(fs.readFileSync(path.join(c.dir, 'push-key.json'))); assert.ok(!/push\.apple|device-|endpoint|auth|p256dh/.test(seen)); assert.ok(!seen.includes(key.jwk.d));
  for (const f of ['push.json', 'push-key.json']) assert.equal(fs.statSync(path.join(c.dir, f)).mode & 0o777, 0o600);
  assert.throws(() => c.p.remove('nope'), No); c.p.remove(c.p.view().devices[0].id); assert.equal(c.p.view().devices.length, 9);
});
test('a stored address that is not on the list is not called', async () => {
  const c = setup(); c.p.add(device().body); const f = path.join(c.dir, 'push.json'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('web.push.apple.com', 'inside.example')); c.start();
  const n = got.length; await assert.rejects(c.p.test(c.p.view().devices[0].id), /AddressNotAllowed/); assert.equal(got.length, n);
});
test('damaged files turn alerts off, stay as they are, and are not quoted', async () => {
  const c = setup(); fs.writeFileSync(path.join(c.dir, 'push.json'), 'SECRET'); c.start(); await c.p.tick([item('a')], ['board']);
  assert.equal(c.p.view().key, null); assert.throws(() => c.p.add(device().body), No); assert.equal(fs.readFileSync(path.join(c.dir, 'push.json'), 'utf8'), 'SECRET'); assert.ok(!c.logs.join().includes('SECRET'));
});
