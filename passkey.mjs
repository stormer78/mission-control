// Approvals signed with a passkey (Face ID or Touch ID), checked with Node's own crypto. No dependencies.
// The signature covers the approval's id, its exact text and a random value, so it can't be moved to another action.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha = x => crypto.createHash('sha256').update(x).digest();
const B64 = /^[A-Za-z0-9_-]{1,4000}$/;
const bytes = v => { if (typeof v !== 'string' || !B64.test(v)) throw new Error('malformed passkey data'); return Buffer.from(v, 'base64url'); };
const equal = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
export const challengeOf = a => sha(JSON.stringify(['mission-control approval', a.id, a.text, a.nonce])).toString('base64url');
// Several folder approvals signed with one gesture: the signature covers the list of their challenges, so each one still names its own action.
export const batchOf = list => sha(JSON.stringify(['mission-control approvals', ...list])).toString('base64url');
export const MAX_BATCH = 50;
export const codeOf = spki => sha(Buffer.from(spki, 'base64url')).toString('hex').slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, '$1-');

function checkClient(raw, type, challenge, origin) {
  const c = JSON.parse(raw.toString('utf8'));
  if (c.type !== type || typeof c.challenge !== 'string' || !equal(Buffer.from(c.challenge), Buffer.from(challenge)) || c.origin !== origin || c.crossOrigin === true) throw new Error('the passkey answered something else');
}
function checkDevice(auth, rp) { // the right site, the user was present, and the device checked who they are
  if (auth.length < 37 || !equal(auth.subarray(0, 32), sha(rp)) || (auth[32] & 0x05) !== 0x05) throw new Error('the device did not verify who approved');
}
/** Check one signed approval. Throws unless `key` signed exactly this action. */
export function verify(ask, proof, key, { rp, origin }) {
  const client = bytes(proof.client), auth = bytes(proof.auth);
  let signed = challengeOf(ask);
  if (proof.batch !== undefined) { // only for build folders, and only if this very action is in the list that was signed
    const l = proof.batch;
    if (!ask.folder || !Array.isArray(l) || l.length < 2 || l.length > MAX_BATCH || !l.every(c => typeof c === 'string' && /^[A-Za-z0-9_-]{43}$/.test(c)) || !l.includes(signed)) throw new Error('that approval is not in the signed list');
    signed = batchOf(l);
  }
  checkClient(client, 'webauthn.get', signed, origin); checkDevice(auth, rp);
  const pub = crypto.createPublicKey({ key: bytes(key.spki), format: 'der', type: 'spki' });
  if (pub.asymmetricKeyType !== 'ec' || pub.asymmetricKeyDetails.namedCurve !== 'prime256v1') throw new Error('unexpected key type');
  if (!crypto.verify('sha256', Buffer.concat([auth, sha(client)]), pub, bytes(proof.sig))) throw new Error('the signature is wrong');
}

// `sites` lists the addresses approvals work at: this computer itself, and the private Tailscale address. A passkey
// belongs to the one it was made at, and only signs there.
export function passkeys(dataDir, sites, refuse, log) {
  const FILE = path.join(dataDir, 'passkeys.json'), keys = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [];
  const save = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(keys, null, 1), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); };
  const attempt = f => { try { return f(); } catch (e) { log(`Refused a passkey: ${e.message}`); throw refuse('That did not work. Try again.'); } };
  let pending = null;
  return {
    view: () => ({ sites, keys: keys.map(k => ({ id: k.id, rp: k.rp, code: codeOf(k.spki), confirmed: k.confirmed, created: k.created })) }),
    start(origin) { const site = sites.find(s => s.origin === origin); if (!site) throw refuse('Passkeys do not work at this address');
      pending = { site, challenge: crypto.randomBytes(32).toString('base64url'), until: Date.now() + 300000 }; return { challenge: pending.challenge }; },
    finish(b) {
      const p = pending; pending = null; // one try per challenge
      if (!p || p.until < Date.now()) throw refuse('That took too long. Try again.');
      return attempt(() => {
        checkClient(bytes(b.client), 'webauthn.create', p.challenge, p.site.origin); checkDevice(bytes(b.auth), p.site.rp); bytes(b.id);
        const pub = crypto.createPublicKey({ key: bytes(b.spki), format: 'der', type: 'spki' });
        if (pub.asymmetricKeyType !== 'ec' || pub.asymmetricKeyDetails.namedCurve !== 'prime256v1') throw new Error('unexpected key type');
        if (keys.some(k => k.id === b.id)) throw new Error('already registered');
        for (let i = keys.length; i--;) if (!keys[i].confirmed) keys.splice(i, 1);
        if (keys.length >= 5) throw new Error('too many passkeys');
        keys.push({ id: b.id, spki: b.spki, rp: p.site.rp, confirmed: false, created: new Date().toISOString() }); save();
        return { code: codeOf(b.spki) };
      });
    },
    confirm(code) { const k = keys.find(k => codeOf(k.spki) === String(code).toUpperCase()); if (!k) throw refuse('No passkey has that code'); k.confirmed = true; save(); return { ok: true, code: codeOf(k.spki) }; },
    remove(code) { const i = keys.findIndex(k => codeOf(k.spki) === String(code).toUpperCase()); if (i < 0) throw refuse('No passkey has that code'); keys.splice(i, 1); save(); return { ok: true }; },
    check(ask, proof) {
      return attempt(() => {
        const key = keys.find(k => k.id === proof?.key && k.confirmed); if (!key) throw new Error('unknown or unconfirmed passkey');
        const site = sites.find(s => s.rp === key.rp); if (!site) throw new Error('made at an address no longer in use');
        verify(ask, proof, key, site); return codeOf(key.spki);
      });
    },
  };
}
