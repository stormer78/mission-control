// Alerts to phones and other devices while the page is closed (Web Push), with Node's own crypto. No dependencies.
// Only a fixed text leaves this machine, encrypted for the device (RFC 8291) and signed with our own key (RFC 8292).
// The signing key and the device addresses stay in data/push-key.json and data/push.json. They never go into the board, `mc state`, logs or error texts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { keyOf, HOUR } from './public/waiting.js';

export const TEXT = { new: 'Something waits for you', again: 'Still waiting for you', test: 'This is a test alert' }; // sw.js shows only these
export const MAX_DEVICES = 10, HOLD = 60000, RETRY = [30000, 120000, 600000];
const WEEK = 7 * 24 * HOUR, b64 = b => Buffer.from(b).toString('base64url');

// ---------- where alerts may be sent: Apple, Google, Mozilla, Microsoft. Microsoft names its machines by region. ----------
const HOSTS = new Set(['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com']), WINDOWS = /^wns2-[a-z0-9]{2,8}\.notify\.windows\.com$/;
export function allowed(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1000 || !URL.canParse(endpoint)) return null;
  const u = new URL(endpoint);
  return u.protocol === 'https:' && !u.port && !u.username && !u.password && !u.hash && (HOSTS.has(u.hostname) || WINDOWS.test(u.hostname)) ? u : null;
}
// ---------- RFC 8291 and RFC 8188 ----------
const hkdf = (ikm, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, n));
/** `size`: pad the text to this many bytes, so its length doesn't tell which text it is. `salt` and `own` are given only to check the example in the RFC. */
export function encrypt(text, { p256dh, auth }, { size = 0, salt = crypto.randomBytes(16), own } = {}) {
  const device = Buffer.from(p256dh, 'base64url'), us = crypto.createECDH('prime256v1'); if (own) us.setPrivateKey(own); else us.generateKeys();
  const pub = us.getPublicKey(), ikm = hkdf(us.computeSecret(device), Buffer.from(auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), device, pub]), 32);
  const c = crypto.createCipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
  const plain = Buffer.from(text), head = Buffer.alloc(5); head.writeUInt32BE(4096); head[4] = pub.length;
  return Buffer.concat([salt, head, pub, c.update(Buffer.concat([plain, Buffer.from([2]), Buffer.alloc(Math.max(0, size - plain.length))])), c.final(), c.getAuthTag()]);
}
// ---------- RFC 8292 ----------
export function vapid(u, key, sub, now = Date.now()) {
  const body = [{ typ: 'JWT', alg: 'ES256' }, { aud: u.origin, exp: Math.floor(now / 1000) + 3600, sub }].map(x => b64(JSON.stringify(x))).join('.');
  return `vapid t=${body}.${b64(crypto.sign('sha256', Buffer.from(body), { key: crypto.createPrivateKey({ key: key.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }))}, k=${key.pub}`;
}
/** One request: no redirects (Node follows none), 10 seconds in all, and at most 2000 bytes of the answer are read. */
export function post(u, headers, body, request = https.request) {
  return new Promise(done => {
    let text = '', over = false; const end = r => { if (!over) { over = true; clearTimeout(timer); done(r); req.destroy(); } };
    const req = request(u, { method: 'POST', headers: { ...headers, 'Content-Length': body.length }, agent: false }, res => {
      const finish = () => end({ status: res.statusCode, reason: text.match(/"reason"\s*:\s*"([A-Za-z]{1,40})"/)?.[1] ?? '' });
      res.setEncoding('latin1'); res.on('data', d => { text += d.slice(0, 2000 - text.length); if (text.length >= 2000) finish(); }); res.on('end', finish); res.on('error', finish);
    });
    const timer = setTimeout(() => end({ status: 0 }), 10000);
    req.on('error', () => end({ status: 0 })); req.end(body);
  });
}
// ---------- what to tell, and when ----------
/** Updates the memory `m` ({ seen, sources }) and returns the keys to tell now. A new item is held for a minute, so several go
    out as one alert and one that is settled at once sends none. What a source brings the very first time is not news. */
export function due(items, m, ready, now) {
  const list = items.map(x => [keyOf(x), x]), fresh = [], again = [];
  for (const [k, x] of list) {
    if (!Object.hasOwn(m.seen, k)) m.seen[k] = { last: now, ...(m.sources.includes(x.source) ? { owed: now } : { reminded: true }) };
    else if (now - m.seen[k].last > HOUR) m.seen[k].last = now;
  }
  for (const s of ready) if (!m.sources.includes(s)) m.sources.push(s);
  const here = list.map(([k]) => [k, m.seen[k]]), owed = here.filter(([, v]) => v.owed), wait = here.filter(([, v]) => v.told && !v.reminded);
  if (owed.some(([, v]) => now - v.owed >= HOLD)) for (const [k, v] of owed) { delete v.owed; v.told = now; fresh.push(k); }
  if (wait.some(([, v]) => now - v.told >= HOUR)) for (const [k, v] of wait) if (now - v.told >= HOUR - HOLD) { v.reminded = true; again.push(k); }
  const present = new Set(list.map(([k]) => k));
  for (const [k, v] of Object.entries(m.seen)) if (!present.has(k) && now - v.last > WEEK) delete m.seen[k];
  return { new: fresh, again };
}

/** `request` and `now` exist for the tests; the server passes neither, and no setting or variable reaches them. */
export function pushes({ dir, sub, refuse, log, request, now = Date.now }) {
  const FILE = path.join(dir, 'push.json'), KEY = path.join(dir, 'push-key.json'), iso = () => new Date(now()).toISOString();
  const write = (f, x) => { fs.rmSync(f + '.tmp', { force: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(x), { mode: 0o600, flag: 'wx' }); fs.renameSync(f + '.tmp', f); };
  const read = f => { if (!fs.existsSync(f)) return null; fs.chmodSync(f, 0o600); return JSON.parse(fs.readFileSync(f, 'utf8')); };
  let m = { devices: [], gone: [], seen: {}, sources: [] }, key, broken = false, saved = '';
  try {
    m = { ...m, ...read(FILE) }; key = read(KEY);
    if (!key) {
      const jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
      key = { jwk, pub: b64(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])) }; write(KEY, key);
    }
    crypto.createPrivateKey({ key: key.jwk, format: 'jwk' });
  } catch { broken = true; log('Alerts are off: data/push.json or data/push-key.json can’t be read'); } // the files are left as they are; the error itself could quote them
  const save = () => { const s = JSON.stringify(m); if (s !== saved) { write(FILE, m); saved = s; } };
  const find = id => m.devices.find(d => d.id === id), busy = new Set(), tested = new Map();
  const ready = () => { if (broken) throw refuse('Alerts are off. See data/server.log'); }, known = id => { ready(); const d = typeof id === 'string' && find(id); if (!d) throw refuse('No such device'); return d; };
  const send = async (d, text) => {
    const u = allowed(d.endpoint); if (!u) return { status: 0, reason: 'AddressNotAllowed' };
    try { return await post(u, { TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: vapid(u, key, sub, now()) }, encrypt(text, d, { size: 64 }), request); } catch { return { status: 0, reason: 'NotSent' }; }
  };
  const good = r => r.status >= 200 && r.status < 300, why = r => [r.status ? `answer ${r.status}` : 'no answer', r.reason].filter(Boolean).join(', ');
  function settle(d, r) { // d: the device as it is now, after the answer came
    if (good(r)) { d.ok = iso(); delete d.failed; }
    else {
      log(`Alert to device ${d.id} failed: ${why(r)}`);
      if ([404, 410].includes(r.status)) { m.devices = m.devices.filter(x => x !== d); if (!m.devices.some(x => x.name === d.name && x.created > d.created)) m.gone = [{ name: d.name, at: iso() }, ...m.gone].slice(0, 3); } // unless it was set up again since
    }
  }
  async function deliver(d, kind, job) {
    busy.add(d.id);
    const r = await send(d, TEXT[kind]); busy.delete(d.id);
    if (find(d.id) !== d) return; // removed while it was on its way
    settle(d, r);
    if (good(r)) { if (d.due[kind] === job) delete d.due[kind]; }
    else if (++job.tries > RETRY.length) { d.failed = { at: iso(), why: why(r) }; if (d.due[kind] === job) delete d.due[kind]; }
    else job.at = now() + RETRY[job.tries - 1];
    save();
  }
  return {
    view: () => ({ key: broken ? null : key.pub, devices: m.devices.map(({ id, name, created, ok, failed }) => ({ id, name, created, ok, failed })), gone: m.gone.filter(g => now() - Date.parse(g.at) < WEEK) }),
    add({ endpoint, p256dh, auth, name }) {
      ready(); const u = allowed(endpoint); if (!u) throw refuse('This browser’s push service is not on the list');
      const raw = v => typeof v === 'string' && /^[\w-]{1,200}$/.test(v) ? Buffer.from(v, 'base64url') : Buffer.alloc(0);
      if (raw(auth).length !== 16 || raw(p256dh).length !== 65) throw refuse('The browser sent an unusable key');
      try { crypto.ECDH.convertKey(raw(p256dh), 'prime256v1'); } catch { throw refuse('The browser sent an unusable key'); } // not a point on the curve
      if (typeof name !== 'string' || !/^[\w .,()-]{1,40}$/.test(name)) throw refuse('name: 1 to 40 plain letters');
      const id = crypto.createHash('sha256').update(u.href).digest('hex').slice(0, 24), old = find(id);
      if (!old && m.devices.length >= MAX_DEVICES) throw refuse(`There are ${MAX_DEVICES} devices already. Remove one first.`);
      const d = { id, name, endpoint: u.href, p256dh, auth, created: old?.created ?? iso(), due: {} };
      if (old) m.devices[m.devices.indexOf(old)] = d; else m.devices.push(d);
      m.gone = m.gone.filter(g => g.name !== name); save(); return { id };
    },
    remove(id) { const d = known(id); m.devices = m.devices.filter(x => x !== d); save(); return { ok: true }; },
    async test(id) {
      const d = known(id); if (now() - (tested.get(id) ?? 0) < 5000) throw refuse('Wait a few seconds between tests');
      tested.set(id, now()); const r = await send(d, TEXT.test);
      if (find(id) === d) { settle(d, r); if (!good(r)) d.failed = { at: iso(), why: why(r) }; save(); }
      if (!good(r)) throw refuse([404, 410].includes(r.status) ? 'The push service no longer knows this device, so it was removed. Turn alerts on again there.' : `The alert was not accepted: ${why(r)}`);
      return { ok: true };
    },
    /** Call every few seconds with everything that waits now and the sources that have answered. */
    async tick(items, sources) {
      if (broken) return;
      const tell = due(items, m, sources, now()), here = new Set(items.map(keyOf)), jobs = [];
      for (const kind of ['new', 'again']) if (tell[kind].length) for (const d of m.devices) d.due[kind] = { keys: [...new Set([...(d.due[kind]?.keys ?? []), ...tell[kind]])], tries: 0, at: now() };
      for (const d of m.devices) for (const kind of ['new', 'again']) {
        const job = d.due[kind]; if (!job) continue;
        job.keys = job.keys.filter(k => Object.hasOwn(m.seen, k)); if (!job.keys.length) { delete d.due[kind]; continue; }
        // Settled in the meantime: nothing is sent. It stays noted, because a pull request can be away for a moment while its checks run.
        if (!busy.has(d.id) && job.at <= now() && job.keys.some(k => here.has(k))) jobs.push(deliver(d, kind, job));
      }
      save(); // before the answers come, so a restart loses nothing
      await Promise.all(jobs);
    },
  };
}
