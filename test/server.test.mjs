// Run: node --test   Starts a real server in an empty temporary folder on a free port, with stand-ins for `gh` and `claude`, and stops it again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), T = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'mc-server-')), at = (...p) => path.join(T, ...p);
const PORT = await new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
for (const d of ['bin', 'projects/app/target/debug']) fs.mkdirSync(at(d), { recursive: true });
execFileSync('git', ['init', '-q', at('projects/app')]);
fs.writeFileSync(at('projects/FOLLOW-UPS.md'), '## Later\n- [ ] **Write the guide** soon\n- [x] done\n');
fs.writeFileSync(at('projects/app/target/debug/big'), Buffer.alloc(60e6, 1)); // only folders above 50 MB are listed
fs.writeFileSync(at('bin/gh'), '#!/bin/sh\necho "no network in the tests" >&2; exit 1\n', { mode: 0o755 });
fs.writeFileSync(at('bin/claude'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
fs.writeFileSync(at('settings.json'), JSON.stringify({ name: 'Test board', port: PORT, root: at('projects') }));
const { CLAUDE_CONFIG_DIR, MC_PORT, ...rest } = process.env;
const env = { ...rest, HOME: T, PATH: `${at('bin')}:${path.dirname(process.execPath)}:${process.env.PATH}`, MC_DATA: at('data'), MC_SETTINGS: at('settings.json') };
const mc = (...a) => new Promise(ok => execFile(path.join(HERE, 'mc'), a, { env, cwd: T }, (e, out, err) => ok({ code: e ? e.code : 0, out: out.trim(), err: err.trim() })));
const ok = async (...a) => { const r = await mc(...a); assert.equal(r.code, 0, `${a.join(' ')}: ${r.out} ${r.err}`); return r.out; };
const ask = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((done, no) => { const q = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { Host: `localhost:${PORT}`, ...headers } }, r => { let t = ''; r.on('data', d => { t += d; }); r.on('end', () => done({ status: r.statusCode, headers: r.headers, text: t })); }); q.on('error', no); q.end(body); });

const child = spawn(process.execPath, [path.join(HERE, 'server.mjs')], { env, cwd: T, stdio: ['ignore', 'pipe', 'pipe'] }); let said = '';
for (const s of [child.stdout, child.stderr]) s.on('data', d => { said += d; });
test.after(async () => { child.kill(); await new Promise(r => child.exitCode !== null || child.signalCode ? r() : child.on('exit', r)); fs.rmSync(T, { recursive: true, force: true }); });
for (let i = 0; i < 80 && !said.includes('listening'); i++) await new Promise(r => setTimeout(r, 100));
assert.match(said, /listening/, said);
const read = f => fs.readFileSync(at('data', f), 'utf8'), TOKEN = read('token'), KEY = read('site-key'), Cookie = `mc_${PORT}=${KEY}`, Origin = `http://localhost:${PORT}`;
const post = async (p, body, headers = { Cookie, Origin }) => { const r = await ask(p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: r.text.startsWith('{') ? JSON.parse(r.text) : r.text }; };
const state = async () => JSON.parse(await ok('state'));

test('nobody gets in without the key, from another host name or from another site', async () => {
  assert.equal((await ask('/')).status, 401); assert.equal((await ask('/api/state')).status, 401); assert.equal((await ask('/app.js')).status, 401);
  assert.equal((await ask('/', { headers: { Host: `evil.example:${PORT}`, Cookie } })).status, 403);
  assert.equal((await ask('/?key=' + '0'.repeat(64))).status, 403);
  assert.equal((await post('/api/save/messages', { text: 'x' }, { Cookie })).status, 403);
  assert.equal((await post('/api/save/messages', { text: 'x' }, { Cookie, Origin: 'https://evil.example' })).status, 403);
  assert.equal((await ask('/api/save/messages', { method: 'POST', headers: { Cookie, Origin, 'Content-Type': 'text/plain' }, body: '{"text":"x"}' })).status, 415);
  for (const p of ['/../data/token', '/%2e%2e/data/token', '/data/token', '//evil.example/', '/constructor']) assert.notEqual((await ask(p, { headers: { Cookie } })).status, 200, p);
});
test('the sign-in link gives a cookie that page scripts can’t read, and the page has the name from the settings', async () => {
  const r = await ask(`/?key=${KEY}`); assert.equal(r.status, 303); assert.equal(r.headers.location, '/'); assert.match(r.headers['set-cookie'][0], new RegExp(`^mc_${PORT}=${KEY}; HttpOnly; SameSite=Lax`));
  const page = await ask('/', { headers: { Cookie } }); assert.equal(page.status, 200); assert.match(page.text, /<title>Test board<\/title>/); assert.ok(!page.text.includes('{{')); assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(JSON.parse((await ask('/manifest.json')).text).name, 'Test board');
});
test('the browser’s key and the command’s token are not interchangeable', async () => {
  assert.notEqual(KEY, TOKEN); assert.equal((await ask(`/?key=${TOKEN}`)).status, 403);
  assert.equal((await ask('/api/state', { headers: { Authorization: `Bearer ${KEY}` } })).status, 401);
  assert.equal((await ask('/api/state', { headers: { Cookie: `mc_${PORT}=${TOKEN}` } })).status, 401);
  assert.equal((await post('/api/ask/new', { text: 'x' })).status, 400); assert.equal((await post('/api/passkey/confirm', { code: 'x' })).status, 404);
});
test('what is stored can be read by the owner only', () => {
  assert.equal(fs.statSync(at('data')).mode & 0o777, 0o700);
  for (const f of ['token', 'site-key', 'push-key.json']) assert.equal(fs.statSync(at('data', f)).mode & 0o777, 0o600, f);
});
test('mc: a task, a chat message both ways, and the backlog', async () => {
  const task = JSON.parse(await ok('save', 'tasks', '{"title":"First task","owner":"Sub-agent: tests"}')); assert.equal(task.status, 'queued'); assert.equal(task.machine, 'local');
  assert.equal(await ok('say', 'Hello "there" $(id) `x`'), 'Sent'); assert.equal((await post('/api/save/messages', { text: 'Hi back' })).status, 200);
  const s = await state(); assert.deepEqual(s.board.messages.map(m => [m.from, m.text]), [['orchestrator', 'Hello "there" $(id) `x`'], ['you', 'Hi back']]);
  assert.match(read('inbox.jsonl'), /Hi back/); assert.equal(s.live.backlog.data[0].title, 'Write the guide');
  assert.notEqual((await mc('save', 'tasks', '{"status":"nonsense"}')).code, 0);
  for (let n = 0; n < 100 && !(await state()).live.machine.data; n++) await new Promise(r => setTimeout(r, 100)); // the first measurement takes a moment
  assert.match(await ok('capacity'), /^\d+ more/);
});
test('an approval can be created and withdrawn, and never used without a signature', async () => {
  const id = await ok('ask', 'Merge example/app#1 at commit 0123456'); assert.match(id, /^a[0-9a-f]{6}$/);
  assert.notEqual((await mc('use-approval', id)).code, 0); await ok('withdraw', id);
  assert.equal((await state()).board.asks.find(a => a.id === id).status, 'withdrawn');
  assert.notEqual((await mc('ask', 'Delete a\u202Etxt.b')).code, 0); assert.notEqual((await mc('ask', 'Delete\u200B it')).code, 0);
  assert.notEqual((await mc('say', 'Run:\n```\nls\u00a0-l\n```')).code, 0);
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
const upload = async (body, headers = {}) => { const r = await ask('/api/image', { method: 'POST', headers: { Cookie, Origin, 'Content-Type': 'image/png', ...headers }, body }); return { status: r.status, id: r.text.startsWith('{') ? JSON.parse(r.text).id : undefined }; };
const stored = () => fs.existsSync(at('data/chat-images')) ? fs.readdirSync(at('data/chat-images')) : [];
test('pictures: only from the signed-in page, only PNG and JPEG by their first bytes, and not too large', async () => {
  assert.equal((await upload(PNG, { Cookie: '' })).status, 401); assert.equal((await upload(PNG, { Origin: 'https://evil.example' })).status, 403); assert.equal((await upload(PNG, { Origin: '' })).status, 403);
  assert.equal((await upload(PNG, { Cookie: '', Origin: '', Authorization: `Bearer ${TOKEN}` })).status, 404); // mc has no pictures to send
  assert.equal((await upload(PNG, { 'Content-Type': 'image/svg+xml' })).status, 415); assert.equal((await upload(PNG, { 'Content-Type': 'text/html' })).status, 415);
  for (const b of ['', '<svg xmlns="http://www.w3.org/2000/svg"/>', '<html><script>1</script>', 'GIF89a' + 'x'.repeat(40), PNG.subarray(0, 12)]) assert.equal((await upload(b)).status, 400, String(b));
  assert.equal((await upload(Buffer.concat([PNG, Buffer.alloc(6000000)]))).status, 400);
  assert.deepEqual(stored(), []);
});
test('pictures: sent with a message, kept for the owner only, shown to a signed-in browser only, as a picture', async () => {
  const png = await upload(PNG), jpg = await upload(JPG, { 'Content-Type': 'image/png' }); assert.match(png.id, /^[0-9a-f]{32}\.png$/); assert.match(jpg.id, /\.jpg$/); // the bytes decide
  assert.equal(fs.statSync(at('data/chat-images')).mode & 0o777, 0o700); assert.equal(fs.statSync(at('data/chat-images', png.id)).mode & 0o777, 0o600);
  const m = (await post('/api/save/messages', { text: '', images: [png.id, jpg.id] })).body; assert.deepEqual([m.text, m.images], ['Picture', [png.id, jpg.id]]);
  assert.ok(read('inbox.jsonl').includes(at('data/chat-images', png.id)));
  const got = await ask(`/api/image/${png.id}`, { headers: { Cookie } }); assert.equal(got.status, 200); assert.equal(got.headers['content-type'], 'image/png'); assert.equal(got.headers['x-content-type-options'], 'nosniff'); assert.match(got.headers['content-security-policy'], /default-src 'none'; sandbox/);
  assert.equal((await ask(`/api/image/${png.id}`)).status, 401);
});
test('pictures: unknown ids, other paths, more than four and other senders are refused', async () => {
  const none = `${'0'.repeat(32)}.png`;
  for (const p of [none, '..%2ftoken', '%2e%2e%2ftoken', '../token', 'token', `${none}/x`, '']) assert.equal((await ask(`/api/image/${p}`, { headers: { Cookie } })).status, 404, p);
  const id = stored().find(f => f.endsWith('.png'));
  for (const images of [[none], ['../token'], Array(5).fill(id), id, [1], [null], {}]) assert.equal((await post('/api/save/messages', { text: 'x', images })).status, 400, JSON.stringify(images));
  assert.equal((await post('/api/save/messages', { text: 'x', images: Array(4).fill(id) })).status, 200);
  assert.notEqual((await mc('save', 'messages', JSON.stringify({ text: 'x', images: [id] }))).code, 0);
});
test('pictures: after a day, those never sent go, and those in a message stay', async () => {
  const lost = (await upload(PNG)).id, kept = stored().find(f => f.endsWith('.jpg')), old = Date.now() / 1000 - 2 * 86400;
  for (const f of [lost, kept]) fs.utimesSync(at('data/chat-images', f), old, old);
  await upload(PNG); assert.ok(!stored().includes(lost)); assert.ok(stored().includes(kept));
});

// ---------- a passkey made in software, as a browser would answer ----------
const b64 = b => Buffer.from(b).toString('base64url'), sha = x => crypto.createHash('sha256').update(x).digest();
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), keyId = b64(crypto.randomBytes(16));
const auth = Buffer.concat([sha('localhost'), Buffer.from([0x05]), Buffer.alloc(4)]), client = (type, challenge, origin = Origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
const signed = (challenge, origin) => { const c = client('webauthn.get', challenge, origin); return { key: keyId, client: b64(c), auth: b64(auth), sig: b64(crypto.sign('sha256', Buffer.concat([auth, sha(c)]), privateKey)) }; };
const card = async id => (await state()).board.asks.find(a => a.id === id);
let code;
test('a passkey counts only after its code was confirmed with mc', async () => {
  const { body } = await post('/api/passkey/start', {}), c = client('webauthn.create', body.challenge);
  code = (await post('/api/passkey/finish', { id: keyId, spki: b64(publicKey.export({ format: 'der', type: 'spki' })), client: b64(c), auth: b64(auth) })).body.code; assert.match(code, /^[0-9A-F]{4}-/);
  const id = await ok('ask', 'One'), a = await card(id);
  assert.equal((await post('/api/ask/approve', { id, ...signed(a.challenge) })).status, 400);
  await ok('passkey', 'confirm', code); assert.equal((await post('/api/ask/approve', { id, ...signed(a.challenge) })).status, 200);
  assert.match(await ok('use-approval', id), /"text":"One"/); assert.notEqual((await mc('use-approval', id)).code, 0); // good for one use
});
test('a signature holds for one card, one text and one address', async () => {
  const [x, y] = [await ok('ask', 'X'), await ok('ask', 'Y')], a = await card(x);
  assert.equal((await post('/api/ask/approve', { id: y, ...signed(a.challenge) })).status, 400);
  assert.equal((await post('/api/ask/approve', { id: x, ...signed(a.challenge, 'https://evil.example') })).status, 400);
  assert.equal((await card(x)).status, 'open');
});
test('“Clear now” deletes only the approved folder, and not while something works there', async () => {
  const dir = at('projects/app/target'); for (let i = 0; i < 100 && !(await state()).live.builds.data; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal((await post('/api/ask/clear', { machine: 'local', path: '/etc' })).status, 400);
  const a = (await post('/api/ask/clear', { machine: 'local', path: dir })).body; assert.match(a.text, /^Delete the build folder /);
  const clear = (...f) => new Promise(r => execFile(process.execPath, [path.join(HERE, 'clear-folder.mjs'), a.id, ...f], { env, cwd: T }, (e, out, err) => r({ code: e ? e.code : 0, out, err })));
  assert.equal((await clear()).code, 1); assert.ok(fs.existsSync(dir)); // not approved yet
  assert.equal((await post('/api/ask/approve', { id: a.id, ...signed(a.challenge) })).status, 200);
  const busy = spawn('sleep', ['30'], { cwd: at('projects/app') }); await new Promise(r => busy.on('spawn', r));
  assert.equal((await clear()).code, 3); busy.kill(); await new Promise(r => busy.on('exit', r)); assert.ok(fs.existsSync(dir));
  const looked = await clear('--check'); assert.equal(looked.code, 0, looked.err); const r = await clear(); assert.equal(r.code, 0, r.err); assert.ok(!fs.existsSync(dir)); assert.ok(fs.existsSync(at('projects/app/.git')));
  assert.equal((await clear()).code, 1);
});
test('a second server on the same port stops with a clear message', async () => {
  const r = await new Promise(ok => execFile(process.execPath, [path.join(HERE, 'server.mjs')], { env: { ...env, MC_DATA: at('data2') }, cwd: T, timeout: 10000 }, (e, out, err) => ok({ code: e?.code, err })));
  assert.equal(r.code, 1); assert.match(r.err, /in use by another program/);
});
