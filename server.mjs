// Mission control: a local dashboard for one person's projects. No dependencies. Listens on loopback only.
// All board writes go through this process, so data/board.json has a single writer.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { watch } from './watchdog.mjs';
import { load, HERE } from './settings.mjs';
import { memUsed, memUsedMac, swapMB, cwds, programs as readOwn, lowMemory as findLowMemory, diskOf } from './host.mjs';
import { passkeys, challengeOf, batchOf, MAX_BATCH } from './passkey.mjs';
import { pushes } from './push.mjs';
import { icon } from './icon.mjs';
import { waitingFor, pieces } from './public/waiting.js';

const SET = load(), { root: ROOT, data: DATA, port: PORT, claudeDir: CLAUDE_DIR } = SET;
const LOCAL = 'local', REMOTES = SET.remotes.map(r => r.ssh); // ssh host names; the only hosts this server ever contacts by ssh
const MACHINES = { [LOCAL]: SET.machine, ...Object.fromEntries(SET.remotes.map(r => [r.ssh, r])) };
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ORIGINS = new Set([...HOSTS].map(h => `http://${h}`));
// Set by `mc tailscale on`: `tailscale serve` forwards this private HTTPS name to the loopback port.
const TAILNET = (() => { try { return fs.readFileSync(path.join(DATA, 'tailnet-host'), 'utf8').trim(); } catch { return ''; } })();
if (TAILNET) { if (!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(TAILNET)) throw new Error('data/tailnet-host is malformed'); HOSTS.add(TAILNET); ORIGINS.add(`https://${TAILNET}`); }
const ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', // never take index locks in worktrees agents are using
  ...(CLAUDE_DIR === path.join(os.homedir(), '.claude') ? {} : { CLAUDE_CONFIG_DIR: CLAUDE_DIR }) };

process.umask(0o077);
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 }); fs.chmodSync(DATA, 0o700);
function secret(name) { // made on the first start
  const f = path.join(DATA, name);
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  fs.chmodSync(f, 0o600); const v = fs.readFileSync(f, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(v)) throw new Error(`data/${name} is malformed; delete it and restart`);
  return v;
}
// Two different secrets. A signed-in browser holds only SITE_KEY, so it can't do what `mc` does: ask for approvals, spend them or confirm a passkey.
const TOKEN = secret('token'), SITE_KEY = secret('site-key'), COOKIE = `mc_${PORT}`; // cookies are shared by all ports of a host, so the name holds the port

const run = (cmd, args, { timeout = 30000, cwd = fs.existsSync(ROOT) ? ROOT : os.homedir(), input } = {}) => new Promise((ok, bad) => {
  const c = execFile(cmd, args, { cwd, env: ENV, timeout, maxBuffer: 32 << 20 }, (e, out, err) => {
    if (e) e.message = e.code === 'ENOENT' ? `${cmd} is not installed, or not on the PATH of this server` : err.trim() || (e.killed ? `${path.basename(cmd)} took too long` : `${path.basename(cmd)} failed`); // what the program said, not the whole command
    e ? bad(e) : ok(out);
  });
  if (input !== undefined) { c.stdin.on('error', () => {}); c.stdin.end(input); }
});
const figuresOf = id => id === LOCAL ? 'machine' : `remote-${id}`, foldersOf = id => id === LOCAL ? 'builds' : `remoteBuilds-${id}`; // names in `live`
const labelOf = id => MACHINES[id].name;
async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

// ---------- board ----------
const BOARD = path.join(DATA, 'board.json'), INBOX = path.join(DATA, 'inbox.jsonl');
const EMPTY = { projects: [], tasks: [], decisions: [], actions: [], reviews: [], requests: [], keepouts: [], aside: [], ignores: [], messages: [], asks: [], log: [] };
// A corrupt board stops the server here, so it is never overwritten with an empty one.
const board = { ...EMPTY, ...(fs.existsSync(BOARD) ? JSON.parse(fs.readFileSync(BOARD, 'utf8')) : {}) };
function save() {
  const tmp = BOARD + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(board, null, 1));
  fs.renameSync(tmp, BOARD);
}
const now = () => new Date().toISOString();
const newId = p => p + crypto.randomBytes(3).toString('hex');
const STATUS = ['queued', 'active', 'waiting', 'review', 'done'];
const FIELDS = {
  projects: { name: 80, summary: 400 },
  tasks: { title: 200, project: 40, status: STATUS, priority: ['high', 'normal', 'low'], owner: 100, repo: 100, branch: 200, worktree: 300, folders: 2000, pr: 200, next: 600, waitingOn: 200, notes: 2000, memory: 20000, machine: [LOCAL, ...REMOTES], horizon: ['now', 'mid', 'long'] },
  decisions: { title: 200, detail: 2000, options: 'list', recommended: 200, task: 40, status: ['open', 'answered', 'closed'], answer: 1000 },
  actions: { title: 200, detail: 1000, url: 300, linkText: 60, task: 40, from: 100, status: ['open', 'done'], horizon: ['now', 'mid', 'long'], command: 4000, holds: 200 }, // things only the user can do; command: to copy and paste, kept exactly; holds: what waits behind it
  reviews: { pr: 200, title: 200, status: ['asked', 'reviewing', 'ok', 'changes'], summary: 4000, head: 40 },   // the orchestrator's verdict on one commit of a PR
  requests: { text: 2000, status: ['new', 'seen', 'done'], reply: 2000, about: 300, ref: 300 }, // about/ref: the to-do item a note belongs to
  keepouts: { area: 400, owner: 100 },
  messages: { text: 2000 }, // the chat: see message()
  ignores: { repo: 201 }, // repositories whose issues the user doesn't want listed
  aside: { url: 200, title: 300 }, // pull requests and issues the user is not responsible for
};
class Bad extends Error {}
// Characters that don't show, or that turn text around: with one of them, what is pasted is not what was read.
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u00a0\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
function clean(kind, body) {
  const out = {};
  for (const [k, rule] of Object.entries(FIELDS[kind])) {
    if (!Object.hasOwn(body, k)) continue;
    const v = body[k];
    if (rule === 'list') {
      if (!Array.isArray(v) || v.length > 8 || v.some(x => typeof x !== 'string' || x.length > 200)) throw new Bad(`${k}: expected up to 8 short strings`);
      out[k] = v;
    } else if (typeof v !== 'string') throw new Bad(`${k}: expected text`);
    else if (Array.isArray(rule)) { if (!rule.includes(v)) throw new Bad(`${k}: one of ${rule.join(', ')}`); out[k] = v; }
    else {
      if (v.length > rule) throw new Bad(`${k}: at most ${rule} characters`);
      if (k === 'command' && UNSEEN.test(v)) throw new Bad('command: it holds a character that does not show, such as a carriage return or a no-break space');
      out[k] = k === 'command' ? v : v.trim();
    }
  }
  return out;
}
const REQUIRED = { projects: 'name', tasks: 'title', decisions: 'title', actions: 'title', reviews: 'pr', requests: 'text', keepouts: 'area', aside: 'url', ignores: 'repo' };
const DEFAULTS = { tasks: { status: 'queued', priority: 'normal', machine: LOCAL }, decisions: { status: 'open' }, actions: { status: 'open' }, reviews: { status: 'asked' }, requests: { status: 'new' } };
const PR_URL = /^https:\/\/github\.com\/[\w.-]{1,100}\/[\w.-]{1,100}\/pull\/\d{1,9}$/;
const ITEM_URL = /^https:\/\/github\.com\/[\w.-]{1,100}\/[\w.-]{1,100}\/(pull|issues)\/\d{1,9}$/;
const label = (kind, x) => kind === 'aside' ? x.url.replace('https://github.com/', '').replace(/\/(pull|issues)\//, '#') : kind === 'reviews' ? x.pr.replace('https://github.com/', '').replace('/pull/', '#') : (x[REQUIRED[kind]] ?? '').slice(0, 120);
function log(who, text) { board.log.unshift({ at: now(), who, text }); board.log.length = Math.min(board.log.length, 400); }
// Chat between the user and the orchestrator. The author comes from how the caller signed in, never from the request,
// and a sent message can't be changed. {id} alone marks the other side's messages as read, up to that one.
function message(body, via) {
  const from = via === 'site' ? 'you' : 'orchestrator', list = board.messages;
  if (body.id !== undefined) {
    const i = list.findIndex(x => x.id === body.id); if (i < 0) throw new Bad('No such message');
    for (const x of list.slice(0, i + 1)) if (x.from !== from) x.seen ??= now();
    save(); return { ok: true };
  }
  const { images: sent, ...rest } = body, images = sent === undefined ? [] : sent;
  if (!Array.isArray(images) || images.length > 4 || (images.length && via !== 'site') || !images.every(i => typeof i === 'string' && IMAGE_ID.test(i) && fs.existsSync(path.join(IMAGES, i)))) throw new Bad('images: up to 4 that were uploaded here');
  const text = clean('messages', rest).text || (images.length ? 'Picture' : ''); if (!text) throw new Bad('text is required');
  if (pieces(text).some(p => p.code !== undefined && UNSEEN.test(p.code))) throw new Bad('text: the code holds a character that does not show, such as a carriage return or a no-break space'); // it gets a Copy button
  const item = { id: newId('m'), from, text, created: now(), ...(images.length ? { images } : {}) };
  list.push(item); list.splice(0, list.length - 300); save();
  if (via === 'site') fs.appendFileSync(INBOX, JSON.stringify({ at: item.created, kind: 'messages', id: item.id, change: { text, ...(images.length ? { images: images.map(i => path.join(IMAGES, i)) } : {}) } }) + '\n');
  return item;
}
// Pictures for the chat. The type comes from the first bytes, the name from here; nothing of the sender's name or type is kept.
const IMAGES = path.join(DATA, 'chat-images'), IMAGE_ID = /^[0-9a-f]{32}\.(png|jpg)$/, IMAGE_MAX = 6000000, IMAGES_KEPT = 200;
const imageKind = b => b.length > 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png' : b.length > 24 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'jpg' : '';
// Deletes pictures of messages that are gone and pictures that were never sent, a day after they came. When the store is full, the oldest go first.
function tidyImages() {
  if (!fs.existsSync(IMAGES)) return 0;
  const used = new Set(board.messages.flatMap(m => m.images ?? [])), day = Date.now() - 86400000;
  const have = fs.readdirSync(IMAGES).filter(f => IMAGE_ID.test(f)).map(f => ({ f, at: fs.statSync(path.join(IMAGES, f)).mtimeMs })).sort((a, b) => a.at - b.at);
  let left = have.length;
  for (const { f, at } of have) if (at < day && (!used.has(f) || left >= IMAGES_KEPT)) { fs.rmSync(path.join(IMAGES, f)); left--; }
  return left;
}
tidyImages(); setInterval(tidyImages, 3600000).unref();
function addImage(b) {
  const kind = imageKind(b); if (!kind) throw new Bad('only PNG and JPEG pictures');
  fs.mkdirSync(IMAGES, { recursive: true, mode: 0o700 });
  if (tidyImages() >= IMAGES_KEPT) throw new Bad('too many pictures were added in one day');
  const id = `${crypto.randomBytes(16).toString('hex')}.${kind}`;
  fs.writeFileSync(path.join(IMAGES, id), b, { mode: 0o600, flag: 'wx' });
  return { id };
}
// Approvals: the orchestrator asks for one named action, the user signs it with a passkey, and it is good for one use.
const keys = passkeys(DATA, [{ rp: 'localhost', origin: `http://localhost:${PORT}` }, ...(TAILNET ? [{ rp: TAILNET, origin: `https://${TAILNET}` }] : [])], m => new Bad(m), m => console.error(now(), m));
const ASK_LIFE = 12 * 3600000, openAsk = id => {
  const a = board.asks.find(x => x.id === id); if (!a) throw new Bad('No such approval');
  if (a.status === 'open' && Date.parse(a.created) + ASK_LIFE < Date.now()) { a.status = 'expired'; save(); }
  return a;
};
const shown = ({ nonce, proof, ...a }) => ({ ...a, status: a.status === 'open' && Date.parse(a.created) + ASK_LIFE < Date.now() ? 'expired' : a.status, ...(a.status === 'open' ? { challenge: challengeOf({ ...a, nonce }) } : {}) });
function ask(verb, body, via) {
  const tell = (a, change) => fs.appendFileSync(INBOX, JSON.stringify({ at: now(), kind: 'asks', id: a.id, change }) + '\n');
  if (['new', 'use', 'withdraw'].includes(verb) !== (via === 'cli')) throw new Bad(via === 'cli' ? 'Only the user approves' : 'Only the orchestrator asks');
  if (verb === 'new') {
    const text = typeof body.text === 'string' ? body.text.trim() : ''; if (!text || text.length > 600) throw new Bad('text: 1 to 600 characters');
    if (UNSEEN.test(text)) throw new Bad('text: it holds a character that does not show, or that turns text around'); // what is signed must be what is read
    const a = { id: newId('a'), text, nonce: crypto.randomBytes(16).toString('hex'), status: 'open', created: now() };
    board.asks.push(a); board.asks.splice(0, board.asks.length - 200); save(); return a;
  }
  if (verb === 'clear') { // "Clear now" beside a build folder: only one measured here and not in use, and the server words the action
    if (Array.isArray(body.items)) { // several folders at once: one approval each, signed together
      if (body.items.length < 2 || body.items.length > MAX_BATCH) throw new Bad(`Choose 2 to ${MAX_BATCH} folders`);
      if (new Set(body.items.map(i => `${i?.machine} ${i?.path}`)).size !== body.items.length) throw new Bad('A folder is in the list twice');
      const list = body.items.map(i => ask('clear', { machine: i?.machine, path: i?.path }, via));
      return { asks: list, challenge: batchOf(list.map(a => a.challenge)) };
    }
    if (body.machine !== LOCAL) throw new Bad('Folders can be cleared only on the machine this site runs on');
    const sizes = live.builds, machine = live.machine, x = sizes.data?.list.find(x => x.path === body.path); if (!x) throw new Bad('That folder is not in the list any more. Measure again.');
    const dir = path.dirname(x.path); if ((machine.data?.builds ?? []).some(b => b.dir === dir || b.dir.startsWith(`${dir}/`))) throw new Bad('A build is using that folder now');
    const old = board.asks.find(a => a.folder === x.path && a.machine === body.machine && openAsk(a.id).status === 'open'); if (old) return shown(old);
    const text = `Delete the build folder ${x.path} on this computer (about ${x.bytes >= 1e9 ? `${Math.round(x.bytes / 1e9)} GB` : `${Math.round(x.bytes / 1e6)} MB`}). It holds only files that can be rebuilt. The orchestrator first checks once more that nothing is using it.`;
    if (text.length > 600 || UNSEEN.test(text)) throw new Bad('That path is too long, or holds characters that do not show');
    const a = { id: newId('a'), text, folder: x.path, machine: body.machine, nonce: crypto.randomBytes(16).toString('hex'), status: 'open', created: now() };
    board.asks.push(a); board.asks.splice(0, board.asks.length - 200); save(); return shown(a);
  }
  if (verb === 'approve' && Array.isArray(body.ids)) { // all or nothing
    if (body.ids.length < 2 || body.ids.length > MAX_BATCH || new Set(body.ids).size !== body.ids.length) throw new Bad(`Choose 2 to ${MAX_BATCH} folders`);
    const list = body.ids.map(openAsk), late = list.find(a => a.status !== 'open'); if (late) throw new Bad(`One of these approvals is ${late.status}`);
    const proof = { key: body.key, client: body.client, auth: body.auth, sig: body.sig, batch: list.map(challengeOf) };
    for (const a of list) keys.check(a, proof);
    for (const a of list) Object.assign(a, { status: 'approved', approved: now(), proof });
    log('You', `Approved clearing ${list.length} build folders`); save();
    fs.appendFileSync(INBOX, JSON.stringify({ at: now(), kind: 'asks', id: list[0].id, ids: list.map(a => a.id), change: { status: 'approved' } }) + '\n');
    return { ok: true };
  }
  const a = openAsk(body.id);
  if (verb === 'use') { // checked again here from the stored signature, then spent
    if (a.status !== 'approved') throw new Bad(`This approval is ${a.status}`);
    if (Date.parse(a.approved) + ASK_LIFE < Date.now()) { a.status = 'expired'; save(); throw new Bad('This approval is expired'); }
    const by = keys.check(a, a.proof); a.status = 'used'; a.used = now(); save(); return { id: a.id, text: a.text, ...(a.folder ? { folder: a.folder } : {}), approved: a.approved, passkey: by };
  }
  if (a.status !== 'open') throw new Bad(`This approval is ${a.status}`);
  if (verb === 'approve') {
    const proof = { key: body.key, client: body.client, auth: body.auth, sig: body.sig }; keys.check(a, proof);
    Object.assign(a, { status: 'approved', approved: now(), proof }); log('You', `Approved: ${a.text.slice(0, 120)}`); save(); tell(a, { status: 'approved' }); return { ok: true };
  }
  if (verb === 'decline' || verb === 'withdraw') { a.status = verb === 'decline' ? 'declined' : 'withdrawn'; a.updated = now(); save(); if (via === 'site') tell(a, { status: 'declined' }); return { ok: true }; }
  throw new Bad('Unknown request');
}
function upsert(kind, body, via) {
  const list = board[kind], fields = clean(kind, body);
  let item = typeof body.id === 'string' ? list.find(x => x.id === body.id) : undefined;
  if (fields.url && !/^https:\/\/[^\s"'<>]+$/.test(fields.url)) throw new Bad('url: expected an https link');
  if (kind === 'aside') {
    if (!ITEM_URL.test(fields.url ?? '')) throw new Bad('url: expected a GitHub pull request or issue link');
    item ??= list.find(x => x.url === fields.url);
  }
  if (kind === 'ignores') {
    if (!/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(fields.repo ?? '')) throw new Bad('repo: expected owner/name');
    item ??= list.find(x => x.repo === fields.repo);
  }
  if (kind === 'reviews') {
    if (fields.pr !== undefined && !PR_URL.test(fields.pr)) throw new Bad('pr: expected a GitHub pull request link');
    item ??= list.find(x => x.pr === fields.pr);
    if (via === 'site' && (fields.status !== 'asked' || fields.summary !== undefined || fields.head !== undefined)) throw new Bad('Only the orchestrator records a verdict');
    if (['ok', 'changes'].includes(fields.status) && !/^[0-9a-f]{40}$/.test(fields.head ?? '')) throw new Bad('head: a verdict needs the full commit id that was reviewed');
  }
  const who = via === 'site' ? 'You' : 'Orchestrator', noun = { projects: 'project', tasks: 'task', decisions: 'decision', actions: 'action', reviews: 'review', requests: 'request', keepouts: 'reserved area', aside: 'set-aside item', ignores: 'ignored repository' }[kind];
  if (item) {
    const was = item.status, waits = () => item.status === 'open' && !['mid', 'long'].includes(item.horizon), before = waits();
    Object.assign(item, fields, { updated: now() });
    if (kind === 'decisions' && fields.answer) item.status = 'answered';
    if (['actions', 'decisions'].includes(kind) && waits() && !before) item.since = now(); // opened again, or moved back to now
    log(who, item.status !== was ? `Moved ${noun} to ${item.status}: ${label(kind, item)}` : `Updated ${noun}: ${label(kind, item)}`);
  } else {
    if (!fields[REQUIRED[kind]]) throw new Bad(`${REQUIRED[kind]} is required`);
    if (body.id !== undefined && !/^[a-z0-9-]{1,40}$/.test(body.id)) throw new Bad('id: lower-case letters, digits and hyphens');
    if (list.length >= 1000) throw new Bad('list is full');
    item = { id: body.id ?? newId(kind[0]), ...DEFAULTS[kind], ...fields, created: now(), updated: now() };
    list.push(item);
    log(who, `Added ${noun}: ${label(kind, item)}`);
  }
  if (kind === 'tasks' && body.session !== undefined) {
    const { id, name, cwd } = body.session ?? {};
    if (!UUID.test(id) || [name, cwd].some(x => typeof x !== 'string' || x.length > 300)) throw new Bad('session: needs id, name and cwd');
    linkSession(item, { id, name, cwd, machine: item.machine });
  }
  save();
  // The orchestrator session watches this file for things done on the site.
  if (via === 'site') fs.appendFileSync(INBOX, JSON.stringify({ at: now(), kind, id: item.id, change: fields }) + '\n');
  return item;
}
function remove(kind, id, via) {
  const i = board[kind].findIndex(x => x.id === id);
  if (i < 0) throw new Bad('not found');
  const [item] = board[kind].splice(i, 1);
  log(via === 'site' ? 'You' : 'Orchestrator', `Removed: ${label(kind, item)}`);
  save();
  if (via === 'site') fs.appendFileSync(INBOX, JSON.stringify({ at: now(), kind, id, removed: true }) + '\n');
}

// ---------- sessions: remember which session worked on a task, and keep its transcript ----------
// Claude Code deletes transcripts after about 30 days, so linked ones are copied into data/sessions.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PROJECTS = path.join(CLAUDE_DIR, 'projects'), KEEP = path.join(DATA, 'sessions');
function linkSession(task, s) {
  task.sessions ??= [];
  const old = task.sessions.find(x => x.id === s.id);
  if (old) Object.assign(old, { name: s.name, seen: now() }); else task.sessions.push({ ...s, seen: now() });
}
async function findTranscript(root, id) {
  for (const d of await fsp.readdir(root).catch(() => [])) { const f = path.join(root, d, `${id}.jsonl`); if (fs.existsSync(f)) return { dir: d, file: f }; }
}
async function startDir(s) { // `claude --resume` looks a session up by the folder it started in, which may differ from where it is now
  const t = await findTranscript(PROJECTS, s.id); if (!t) return s.cwd;
  const f = await fsp.open(t.file); try { const { buffer, bytesRead } = await f.read(Buffer.alloc(262144), 0, 262144, 0);
    return JSON.parse(`"${buffer.toString('utf8', 0, bytesRead).match(/"cwd":"((?:[^"\\\\]|\\\\.)*)"/)?.[1] ?? s.cwd}"`); } catch { return s.cwd; } finally { await f.close(); }
}
async function archiveSessions() {
  for (const s of new Map(board.tasks.flatMap(t => t.sessions ?? []).filter(s => s.machine === LOCAL).map(s => [s.id, s])).values()) try {
    const t = await findTranscript(PROJECTS, s.id); if (!t) continue;
    const to = path.join(KEEP, t.dir, `${s.id}.jsonl`), [a, b] = [await fsp.stat(t.file), await fsp.stat(to).catch(() => null)];
    if (b && b.size >= a.size) continue;
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(t.file, to + '.tmp', fs.constants.COPYFILE_FICLONE); // a clone where the disk can do it (APFS): it shares disk blocks with the original
    await fsp.chmod(to + '.tmp', 0o600); await fsp.rename(to + '.tmp', to);
  } catch (e) { console.error('archive', s.id, e.message); }
}
setInterval(archiveSessions, 1800000).unref(); setTimeout(archiveSessions, 20000).unref();

// ---------- collectors: each keeps its last good result and reports its own error ----------
const live = {};
function collect(name, everyMs, fn) {
  const c = live[name] = { at: null, error: null, data: null, busy: false };
  c.refresh = async () => {
    if (c.busy) return;
    c.busy = true;
    try { c.data = await fn(); c.at = now(); c.error = null; }
    catch (e) { const was = c.error; c.error = String(e.message).split('\n')[0].slice(0, 200); if (!e.quiet || was !== c.error) console.error(name, e.message); }
    finally { c.busy = false; }
  };
  c.start = () => { if (!c.at || Date.now() - Date.parse(c.at) > everyMs) c.refresh(); setInterval(c.refresh, everyMs).unref(); };
}

// ---------- performance history: one row per machine per minute, kept 90 days on disk and 31 in memory ----------
const HDIR = path.join(DATA, 'history'), DAY = 86400000, hist = Object.fromEntries([LOCAL, ...REMOTES].map(m => [m, []])), open = {};
fs.mkdirSync(HDIR, { recursive: true });
for (const f of fs.readdirSync(HDIR).filter(f => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort()) {
  const age = Date.now() - Date.parse(f.slice(0, 10));
  if (age > 90 * DAY) { fs.unlinkSync(path.join(HDIR, f)); continue; }
  if (age < 32 * DAY) for (const l of fs.readFileSync(path.join(HDIR, f), 'utf8').split('\n')) try { const { m, ...r } = JSON.parse(l); hist[m]?.push(r); } catch { /* blank or half-written line */ }
}
const GROUPS = ['rust', 'claude', 'vm', 'chrome', 'other'], avg = a => a.reduce((x, y) => x + y, 0) / a.length;
function squash(t, rows) { // rows carry averages plus peaks, so squashing again keeps both honest
  const r = { t, cpu: +avg(rows.map(x => x.cpu)).toFixed(1), cpuMax: +Math.max(...rows.map(x => x.cpuMax)).toFixed(1), mem: Math.round(avg(rows.map(x => x.mem))), memMax: Math.max(...rows.map(x => x.memMax)), disk: rows.at(-1).disk, builds: Math.max(...rows.map(x => x.builds)) };
  const g = rows.filter(x => x.g); if (g.length) r.g = GROUPS.map((_, i) => Math.round(avg(g.map(x => x.g[i]))));
  return r;
}
function record(m, s) {
  const t = Math.floor(Date.now() / 60000) * 60000, cur = open[m];
  if (cur && cur.t !== t) {
    const row = squash(cur.t, cur.rows); hist[m].push(row);
    while (hist[m][0]?.t < Date.now() - 31 * DAY) hist[m].shift();
    fs.appendFileSync(path.join(HDIR, `${new Date(cur.t).toISOString().slice(0, 10)}.jsonl`), JSON.stringify({ m, ...row }) + '\n');
    open[m] = null;
  }
  (open[m] ??= { t, rows: [] }).rows.push({ ...s, cpuMax: s.cpu, memMax: s.mem });
}
const RANGES = { 1: 1, 6: 1, 24: 5, 168: 30, 720: 120 }; // hours shown -> minutes per point
function history(hours) {
  const step = RANGES[hours] * 60000, to = Date.now(), from = to - hours * 3600000, machines = {};
  for (const [m, all] of Object.entries(hist)) {
    const by = new Map();
    for (const r of [...all, ...(open[m]?.rows.length ? [squash(open[m].t, open[m].rows)] : [])]) if (r.t >= from) { const k = Math.floor(r.t / step) * step; by.has(k) ? by.get(k).push(r) : by.set(k, [r]); }
    machines[m] = { since: all[0]?.t ?? null, points: [...by].map(([t, rows]) => squash(t, rows)) };
  }
  return { hours, from, to, step, groups: GROUPS, machines, lowMemory: lowMemory.filter(t => t >= from) };
}
let lowMemory = [];
const readLowMemory = async () => { lowMemory = await findLowMemory(); };
readLowMemory(); setInterval(readLowMemory, 600000).unref();
let cpuWas = os.cpus();
function cpuPct() { let busy = 0, all = 0; const is = os.cpus(); is.forEach((c, i) => { for (const k in c.times) { const d = c.times[k] - cpuWas[i].times[k]; all += d; if (k !== 'idle') busy += d; } }); cpuWas = is; return all ? +(100 * busy / all).toFixed(1) : 0; }
const stopped = []; // builds the watchdog stopped since the server started
// Off unless the settings turn it on: it ends programs, and a second copy of this server must not end builds that are not its own.
if (SET.watchdog.on) watch({ limits: SET.watchdog, diskPath: () => fs.existsSync(ROOT) ? ROOT : os.homedir(), memFree: async () => 100 * (1 - await memUsed() / os.totalmem()), onStop: e => {
  const at = new Date().toISOString(); stopped.push({ ...e, at }); console.log(at, 'watchdog stopped the build in', e.dir, '-', e.why);
  fs.appendFileSync(INBOX, JSON.stringify({ at, kind: 'watchdog', ...e }) + '\n');
} });
const groupOf = c => /\/(rustc|cargo|clippy-driver|rustdoc|sccache|cargo-nextest)$|^(rustc|cargo|sccache)$|\/target\/(debug|release)\//.test(c) ? 0 : /\/claude$|^claude$|\/claude\/versions\//.test(c) ? 1 : /docker|com\.apple\.Virtualization/i.test(c) ? 2 : /Google Chrome|\/(chrome|chromium)$/.test(c) ? 3 : 4;
let programs = null, tick = 0;
async function readPrograms() {
  const g = GROUPS.map(() => ({ bytes: 0, count: 0 }));
  for (const p of await readOwn()) { const x = g[groupOf(p.name)]; x.bytes += p.bytes; x.count++; }
  programs = g;
}
// What a cargo command is doing, in words. Only the verb and the package names leave this function, never the whole command line.
const VERBS = { build: 'Building', b: 'Building', test: 'Testing', t: 'Testing', nextest: 'Testing', check: 'Checking', c: 'Checking', clippy: 'Checking with Clippy', doc: 'Building the docs for', run: 'Running', bench: 'Benchmarking', install: 'Installing', publish: 'Publishing', package: 'Packaging' };
function describe(args) {
  const a = args.trim().split(/\s+/).slice(1), end = a.indexOf('--'), own = end < 0 ? a : a.slice(0, end), verb = own.find(x => !/^[+-]/.test(x)) ?? '', pk = [];
  own.forEach((x, i) => { const v = /^(-p|--package)$/.test(x) ? own[i + 1] : x.match(/^--package=(.+)/)?.[1]; if (v && /^[\w@.-]+$/.test(v)) pk.push(v); });
  return `${VERBS[verb] ?? (/^[\w-]+$/.test(verb) ? `cargo ${verb}` : 'cargo')} ${pk.length > 4 ? `${pk.slice(0, 3).join(', ')} and ${pk.length - 3} more` : pk.length ? pk.join(', ') : /^(build|b|test|t|nextest|check|c|clippy|doc|bench)$/.test(verb) ? own.some(x => x === '--workspace' || x === '--all') ? 'the whole workspace' : 'the package in this folder' : ''}`.trim();
}
// folders: more places where a task builds, as folders below the project folder, separated by spaces; a * at the end stands for any ending.
const inFolders = (folders, at) => (folders ?? '').split(/\s+/).filter(Boolean).some(f => f.endsWith('*') ? at.startsWith(f.slice(0, -1)) : at === f || at.startsWith(`${f}/`));
function withTask(b, root = ROOT) { // the task whose worktree this build runs in, or in a folder below it
  const open = board.tasks.filter(t => t.status !== 'done');
  const t = open.find(t => t.worktree && (b.dir === t.worktree || b.dir.startsWith(`${t.worktree}/`))) ?? (b.dir.startsWith(`${root}/`) ? open.find(t => inFolders(t.folders, b.dir.slice(root.length + 1))) : undefined);
  return { ...b, task: t?.title ?? null };
}
const NAMES = [['rustc', /\/rustc$|^rustc$/], ['cargo', /\/cargo$|^cargo$/], ['claude', /\/claude$|^claude$|\/claude\/versions\//], ['docker', /docker/i], ['node', /\/node$|^node$/]];
collect('machine', 10000, async () => {
  if (tick++ % 3 === 0) await readPrograms();
  const [st, used, swap, ps] = await Promise.all([diskOf(fs.existsSync(ROOT) ? ROOT : os.homedir()), memUsed(), swapMB(), run('/bin/ps', ['-axo', 'pid=,rss=,etime=,comm='])]);
  const groups = {}, cargo = [];
  for (const line of ps.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/); if (!m) continue;
    const g = NAMES.find(([, re]) => re.test(m[4]))?.[0]; if (!g) continue;
    (groups[g] ??= { count: 0, bytes: 0 }).count++; groups[g].bytes += m[2] * 1024;
    if (g === 'cargo') cargo.push({ pid: m[1], elapsed: m[3] });
  }
  const builds = [];
  if (cargo.length) {
    const pids = cargo.map(c => c.pid), [where, cmds] = await Promise.all([cwds(pids), run('/bin/ps', ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')]).catch(() => '')]);
    const seen = new Set();
    for (const [pid, dir] of where) {
      if (!seen.has(dir)) { seen.add(dir); builds.push({ dir, elapsed: cargo.find(c => c.pid === pid)?.elapsed, what: describe(cmds.match(new RegExp(`^\\s*${pid}\\s+(.*)$`, 'm'))?.[1] ?? '') }); }
    }
  }
  const cpu = cpuPct(), disk = st.total - st.free;
  record(LOCAL, { cpu, mem: used, disk, builds: builds.length, g: programs.map(x => x.bytes) });
  return { disk: st, mem: { total: os.totalmem(), used, freePct: Math.round(100 * (1 - used / os.totalmem())) }, cpu, programs: GROUPS.map((k, i) => ({ k, ...programs[i] })),
    swapMB: swap, load: os.loadavg()[0], cpus: os.cpus().length, groups, builds: builds.map(b => withTask(b)) };
});
const sessionRows = (json, machine) => JSON.parse(json).map(({ name, status, cwd, kind, startedAt, sessionId }) => ({ name, status, cwd, kind, startedAt, id: sessionId, machine }));
collect('sessions', 15000, async () => {
  const list = sessionRows(await run('claude', ['agents', '--json', '--all']), LOCAL);
  let changed = false;
  const running = new Set(list.map(s => s.name));
  for (const t of board.tasks) if (t.status !== 'done' && t.owner && !running.has(t.owner)) {
    const same = list.find(s => t.sessions?.some(x => x.id === s.id && x.name === t.owner));
    if (same?.name) { t.owner = same.name; t.sessions.find(x => x.id === same.id).name = same.name; changed = true; }
  }
  for (const t of board.tasks) if (!['done', 'queued'].includes(t.status)) for (const s of list)
    if (s.name === t.owner && UUID.test(s.id) && !t.sessions?.some(x => x.id === s.id)) { linkSession(t, { id: s.id, name: s.name, cwd: await startDir(s), machine: s.machine }); changed = true; }
  if (changed) save();
  return list;
});
// What another machine is asked. The scripts are fixed text and only read; the two folders come from the settings, which take plain characters only.
const farHome = p => p.replace(/^~/, '$HOME');
const PROBE = r => `export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
${r.claudeDir === '~/.claude' ? '' : `export CLAUDE_CONFIG_DIR="${farHome(r.claudeDir)}"`}
R="${farHome(r.root)}"; echo "root $R"; echo "disk $(df -k "$HOME" | tail -1 | awk '{print $2, $4}')"
if [ "$(uname)" = Darwin ]; then
  echo "mem $(sysctl -n hw.memsize)"; vm_stat; echo "idle $(top -l 2 -n 0 -s 1 | awk '/CPU usage/{v=$7} END{print v+0}')"
  echo "cpu $(sysctl -n hw.ncpu) $(sysctl -n vm.loadavg | awk '{print $2}')"
else
  awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{printf "mem %.0f\\nused %.0f\\n", t*1024, (t-a)*1024}' /proc/meminfo
  a="$(head -1 /proc/stat)"; sleep 1; b="$(head -1 /proc/stat)"
  printf '%s\\n%s\\n' "$a" "$b" | awk '{s=0; for(i=2;i<=9;i++) s+=$i; if(NR==1){t=s; d=$5+$6} else print "idle " (s>t ? 100*($5+$6-d)/(s-t) : 100)}'
  echo "cpu $(nproc) $(cut -d' ' -f1 /proc/loadavg)"
fi
for p in $(pgrep -x cargo); do
  if [ -e "/proc/$p/cwd" ]; then c="$(readlink "/proc/$p/cwd")"; else c="$(/usr/sbin/lsof -a -p $p -d cwd -Fn | sed -n 's/^n//p')"; fi
  echo "build $(ps -o etime= -p $p | tr -d ' ')|$c|$(ps -ww -o args= -p $p)"; done
for g in "$R"/*/.git; do [ -d "$g" ] && echo "repo $(basename "$(dirname "$g")")"; done; echo "agents $(claude agents --json --all | tr -d '\\n')"`;
for (const id of REMOTES) collect(figuresOf(id), 60000, async () => {
  const out = await run('/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', id, 'bash', '-s'], { input: PROBE(MACHINES[id]) });
  const get = k => out.match(new RegExp(`^${k} (.*)$`, 'm'))?.[1].trim() ?? '', n = k => get(k).split(/\s+/).map(Number);
  const [total, free] = n('disk'), [mem] = n('mem'), [cpus, load] = n('cpu'), used = get('used') ? n('used')[0] : memUsedMac(out), cpu = +(100 - n('idle')[0]).toFixed(1), root = get('root');
  const builds = []; for (const [, elapsed, dir, args] of out.matchAll(/^build ([\d:-]+)\|([^|\n]+)\|(.*)$/gm)) if (!builds.some(b => b.dir === dir)) builds.push({ dir, elapsed, what: describe(args) }); // one row per folder: cargo can start a second cargo
  if (![total, free, mem, used, cpu].every(Number.isFinite)) throw new Error('unexpected reply');
  record(id, { cpu, mem: used, disk: (total - free) * 1024, builds: builds.length });
  return { name: id, disk: { total: total * 1024, free: free * 1024 }, mem: { total: mem, used, freePct: Math.round(100 * (1 - used / mem)) }, cpu, cpus, load, builds: builds.map(b => withTask(b, root)),
    repos: [...out.matchAll(/^repo (.+)$/gm)].map(m => m[1]), sessions: sessionRows(get('agents') || '[]', id) };
});
collect('repos', 180000, async () => {
  const mains = [];
  for (const d of await fsp.readdir(ROOT, { withFileTypes: true }).catch(e => { throw new Error(e.code === 'ENOENT' ? `the project folder ${ROOT} does not exist; set “root” in settings.json` : e.message); }))
    if (d.isDirectory() && fs.existsSync(path.join(ROOT, d.name, '.git')) && fs.statSync(path.join(ROOT, d.name, '.git')).isDirectory()) mains.push(d.name);
  return (await pool(mains, 4, async name => {
    const cwd = path.join(ROOT, name);
    try {
      const remote = (await run('git', ['remote', 'get-url', 'origin'], { cwd }).catch(() => '')).trim();
      const list = (await run('git', ['worktree', 'list', '--porcelain'], { cwd })).trim().split('\n\n').map(b => {
        const w = {}; for (const l of b.split('\n')) { const i = l.indexOf(' '); w[i < 0 ? l : l.slice(0, i)] = i < 0 ? true : l.slice(i + 1); } return w;
      });
      const worktrees = [];
      for (const w of list) {
        const x = { path: w.worktree, branch: typeof w.branch === 'string' ? w.branch.replace('refs/heads/', '') : null, missing: !fs.existsSync(w.worktree) };
        if (!x.missing && !w.bare) {
          x.changes = (await run('git', ['status', '--porcelain'], { cwd: w.worktree }).catch(() => '')).split('\n').filter(Boolean).length;
          x.committed = (await run('git', ['log', '-1', '--format=%cI'], { cwd: w.worktree }).catch(() => '')).trim() || null;
        }
        worktrees.push(x);
      }
      return { name, slug: remote.match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/)?.[1] ?? null, worktrees };
    } catch (e) { return { name, error: String(e.message).split('\n')[0].slice(0, 200), worktrees: [] }; }
  }));
});
// GitHub can't push events to a loopback server, so compare each poll with the last one and tell the orchestrator what changed.
const PRSEEN = path.join(DATA, 'pr-seen.json');
function notePrChanges(list) {
  let before; try { before = JSON.parse(fs.readFileSync(PRSEEN, 'utf8')); } catch { before = null; }
  const seen = Object.fromEntries(list.map(p => [p.url, { ...before?.[p.url], draft: p.draft, bad: p.mergeable === 'CONFLICTING' ? 'conflicts' : ['FAILURE', 'ERROR'].includes(p.checks) ? 'failing checks'
    : p.mergeable === 'UNKNOWN' || ['PENDING', 'EXPECTED'].includes(p.checks) ? before?.[p.url]?.bad ?? null : null, review: p.review, threads: p.threads, comments: p.comments }]));
  if (before) {
    const say = (pr, what) => fs.appendFileSync(INBOX, JSON.stringify({ at: now(), kind: 'pr', pr, what }) + '\n');
    for (const [url, n] of Object.entries(seen)) {
      const o = before[url];
      if (!o) { say(url, 'new open pull request'); if (n.bad && !n.draft) say(url, n.bad); continue; }
      if (n.draft || board.aside.some(a => a.url === url)) continue;
      if (n.bad && (n.bad !== o.bad || o.draft)) say(url, n.bad);
      if (n.review !== o.review && n.review) say(url, `review is now ${n.review}`);
      if (n.threads > o.threads) say(url, 'new review thread');
      if (n.comments > o.comments) say(url, 'new comment');
    }
    for (const url of Object.keys(before)) if (!seen[url]) say(url, 'no longer open');
  }
  fs.writeFileSync(PRSEEN, JSON.stringify(seen));
}
const PRQ = `{viewer{login} search(query:"is:pr is:open author:@me archived:false sort:updated-desc",type:ISSUE,first:60){issueCount nodes{... on PullRequest{number state title url isDraft createdAt updatedAt headRefName mergeable reviewDecision repository{nameWithOwner viewerPermission} headRefOid author{login} comments{totalCount} reviewThreads{totalCount} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}`;
const PRF = PRQ.match(/\.\.\. on PullRequest\{.*?\}\}\}\}\}/)[0];
const mergedPrs = new Set(); // merged is final: not looked up again until the server restarts
collect('prs', 180000, async () => {
  const { search: s, viewer } = JSON.parse(await run('gh', ['api', 'graphql', '-f', `query=${PRQ}`])).data;
  // Other people's PRs that are on the board, looked up by link.
  const mine = new Set(s.nodes.map(p => p.url)), all = [...new Set([...board.tasks.filter(t => t.status !== 'done').map(t => t.pr), ...board.reviews.map(r => r.pr)])].filter(u => PR_URL.test(u ?? '') && !mine.has(u) && !mergedPrs.has(u));
  for (let i = 0; i < all.length; i += 30) { // in groups, so that old reviews never push out a new one
    const more = all.slice(i, i + 30);
    const q = `query(${more.map((_, i) => `$u${i}:URI!`).join(',')}){${more.map((_, i) => `p${i}:resource(url:$u${i}){${PRF}}`).join(' ')}}`;
    const got = JSON.parse(await run('gh', ['api', 'graphql', '-f', `query=${q}`, ...more.flatMap((u, i) => ['-f', `u${i}=${u}`])])).data;
    more.forEach((u, i) => { const p = got[`p${i}`]; if (p?.state === 'MERGED') mergedPrs.add(u); if (p?.number && p.state === 'OPEN') s.nodes.push(p); });
  }
  const list = s.nodes.filter(p => p.number).map(p => {
    const hidden = /-ghsa-/i.test(p.repository.nameWithOwner); // keep unpublished advisories off the screen
    return { number: p.number, title: hidden ? 'Private security fix' : p.title, repo: hidden ? p.repository.nameWithOwner.replace(/-ghsa-.*/i, ' (private advisory)') : p.repository.nameWithOwner,
      url: p.url, head: p.headRefOid, canMerge: ['ADMIN', 'MAINTAIN', 'WRITE'].includes(p.repository.viewerPermission), comments: p.comments.totalCount, threads: p.reviewThreads.totalCount, author: p.author?.login ?? '', draft: p.isDraft, created: p.createdAt, updated: p.updatedAt, branch: hidden ? '' : p.headRefName, mergeable: p.mergeable, review: p.reviewDecision, checks: p.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null };
  });
  notePrChanges(list);
  return { list, me: viewer.login };
});
// How long the user's merged pull requests took over the last 30 days (the latest 100 of them).
collect('merged', 1800000, async () => {
  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const s = JSON.parse(await run('gh', ['api', 'graphql', '-f', `query={search(query:"is:pr is:merged author:@me merged:>=${since} sort:updated-desc",type:ISSUE,first:100){issueCount nodes{... on PullRequest{createdAt mergedAt}}}}`])).data.search;
  return { count: s.issueCount, waits: s.nodes.filter(p => p.mergedAt).map(p => Date.parse(p.mergedAt) - Date.parse(p.createdAt)) };
});
// Open issues in every repository the user maintains (admin or maintain permission), not archived.
const REPOQ = `query($c:String){viewer{login repositories(first:100,after:$c,affiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],ownerAffiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER]){pageInfo{hasNextPage endCursor} nodes{id nameWithOwner isArchived viewerPermission issues(states:OPEN){totalCount}}}}}`;
const ISSUEQ = `query($ids:[ID!]!){nodes(ids:$ids){... on Repository{nameWithOwner issues(states:OPEN,first:100,orderBy:{field:UPDATED_AT,direction:DESC}){totalCount nodes{number title url createdAt updatedAt author{login} assignees(first:5){nodes{login}} labels(first:5){nodes{name}} comments{totalCount}}}}}}`;
collect('issues', 900000, async () => {
  const repos = []; let c = null, me = '';
  do {
    const v = JSON.parse(await run('gh', ['api', 'graphql', '-f', `query=${REPOQ}`, ...(c ? ['-f', `c=${c}`] : [])])).data.viewer;
    repos.push(...v.repositories.nodes); me = v.login; c = v.repositories.pageInfo.hasNextPage ? v.repositories.pageInfo.endCursor : null;
  } while (c);
  const mine = repos.filter(r => r && ['ADMIN', 'MAINTAIN'].includes(r.viewerPermission) && !r.isArchived && !/-ghsa-/i.test(r.nameWithOwner)), ids = mine.filter(r => r.issues.totalCount).map(r => r.id), lots = [];
  while (ids.length) lots.push(ids.splice(0, 15));
  const got = (await pool(lots, 3, async l => JSON.parse(await run('gh', ['api', 'graphql', '-f', `query=${ISSUEQ}`, ...l.flatMap(i => ['-f', `ids[]=${i}`])])).data.nodes)).flat().filter(Boolean);
  const list = got.flatMap(r => r.issues.nodes.map(i => ({ number: i.number, title: i.title, repo: r.nameWithOwner, url: i.url, created: i.createdAt, updated: i.updatedAt, author: i.author?.login ?? '', assignees: i.assignees.nodes.map(a => a.login), labels: i.labels.nodes.map(x => x.name), comments: i.comments.totalCount })));
  return { list, me, repos: mine.length, total: got.reduce((n, r) => n + r.issues.totalCount, 0) };
});
collect('approvals', 300000, async () => { // workflow runs waiting for a deployment approval, such as a release
  const slugs = [...new Set((live.repos.data ?? []).map(r => r.slug))].filter(s => /^[\w.-]+\/[\w.-]+$/.test(s ?? '') && (!SET.releaseOwners.length || SET.releaseOwners.includes(s.split('/')[0].toLowerCase()))), failed = [];
  if (!live.repos.data) throw new Error(live.repos.error ?? 'waiting for the repository list');
  const out = (await pool(slugs, 4, async slug => {
    try {
      const runs = JSON.parse(await run('gh', ['api', `repos/${slug}/actions/runs?status=waiting&per_page=10`])).workflow_runs;
      return (await Promise.all(runs.map(async r => JSON.parse(await run('gh', ['api', `repos/${slug}/actions/runs/${r.id}/pending_deployments`])).filter(d => d.current_user_can_approve)
        .map(d => ({ repo: slug, name: r.name, title: r.display_title, environment: d.environment.name, url: r.html_url, branch: r.head_branch, since: r.updated_at }))))).flat();
    } catch (e) { if (!/HTTP 40[34]/.test(e.message)) failed.push(slug); return []; }
  })).flat();
  if (failed.length) console.error('approvals: could not check', failed.join(', '));
  // Only the newest, recent run per workflow, branch and environment is worth approving: an older one would release older code.
  const newest = new Map();
  for (const a of out.sort((x, y) => y.since.localeCompare(x.since))) { const k = [a.repo, a.name, a.branch, a.environment].join(); if (!newest.has(k)) newest.set(k, a); }
  const list = [...newest.values()].filter(a => Date.now() - Date.parse(a.since) < 2 * 86400000), old = {};
  for (const a of out) if (!list.includes(a)) old[a.repo] = (old[a.repo] ?? 0) + 1;
  return { list, old, failed };
});
collect('builds', 6 * 3600000, async () => { // slow: walks build folders at low priority
  if (!fs.existsSync(ROOT)) return { total: 0, list: [] };
  const out = await run('/usr/bin/nice', ['-n', '15', '/usr/bin/find', ROOT, '-maxdepth', '5', '-type', 'd', '(', '-name', 'target', '-o', '-name', 'node_modules', ')', '-prune', '-print0'], { timeout: 300000 });
  const dirs = out.split('\0').filter(Boolean);
  const list = (await pool(dirs, 3, async d => {
    const kb = Number((await run('/usr/bin/nice', ['-n', '15', '/usr/bin/du', '-sk', d], { timeout: 600000 }).catch(() => '0')).split('\t')[0]);
    // Cargo rarely touches target/ itself, so take the newest of the folders it writes to.
    const times = await Promise.all(['.', ...['debug', 'release'].flatMap(p => ['', '/deps', '/.fingerprint', '/build', '/incremental'].map(x => p + x))].map(x => fsp.stat(path.join(d, x)).then(s => s.mtimeMs, () => 0)));
    return { path: d, bytes: kb * 1024, touched: Math.max(...times) ? new Date(Math.max(...times)).toISOString() : null };
  })).filter(x => x.bytes > 50e6).sort((a, b) => b.bytes - a.bytes);
  const data = { total: list.reduce((s, x) => s + x.bytes, 0), list };
  await fsp.writeFile(BUILDS, JSON.stringify({ at: now(), data }));
  return data;
});
// The same measurement on another machine. The script is fixed text and only reads.
const PROBE2 = r => `cd "${farHome(r.root)}" || exit 1
if [ "$(uname)" = Darwin ]; then age() { stat -f %m "$1"; }; else age() { stat -c %Y "$1"; }; fi
nice -n 15 find "$PWD" -maxdepth 6 -type d \\( -name target -o -name node_modules \\) -prune -print0 | while IFS= read -r -d '' d; do
  t=0; for x in . debug debug/deps debug/.fingerprint debug/build debug/incremental release release/deps release/.fingerprint release/build release/incremental; do m=$(age "$d/$x" 2>/dev/null || echo 0); [ "$m" -gt "$t" ] && t=$m; done
  printf 'dir %s %s %s\\n' "$(nice -n 15 du -sk "$d" 2>/dev/null | cut -f1)" "$t" "$d"
done; echo end`;
for (const id of REMOTES) collect(foldersOf(id), 3600000, async () => {
  const out = await run('/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=30', '--', id, 'bash', '-s'], { input: PROBE2(MACHINES[id]), timeout: 600000 });
  if (!/^end$/m.test(out)) throw new Error('the measurement was cut short');
  const list = [...out.matchAll(/^dir (\d+) (\d+) (\/.+)$/gm)].map(([, kb, t, p]) => ({ path: p, bytes: kb * 1024, touched: +t ? new Date(t * 1000).toISOString() : null })).filter(x => x.bytes > 50e6).sort((a, b) => b.bytes - a.bytes);
  return { total: list.reduce((s, x) => s + x.bytes, 0), list };
});
collect('backlog', 30000, async () => {
  const out = []; let section = '';
  const file = path.resolve(ROOT, SET.backlogFile), text = await fsp.readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; }); // having none is fine
  for (const l of text.split('\n')) {
    if (l.startsWith('## ')) section = l.slice(3);
    const m = l.match(/^- \[ \] (.+)$/); if (!m) continue;
    const t = m[1].replace(/\*\*|`/g, ''), bold = m[1].match(/^\*\*(.+?)\*\*/)?.[1].replace(/`/g, '');
    out.push({ section, title: (bold ?? t).slice(0, 220), detail: t });
  }
  return out;
});

const BUILDS = path.join(DATA, 'builds.json'); // slow to measure, so it survives a restart
try { Object.assign(live.builds, JSON.parse(fs.readFileSync(BUILDS, 'utf8'))); } catch { /* measured on start instead */ }
const firstApprovals = setInterval(() => { if (live.approvals.data) clearInterval(firstApprovals); else if (live.repos.data) live.approvals.refresh(); }, 3000); firstApprovals.unref();

// ---------- warnings computed from live data ----------
function warnings() {
  const w = [...(fs.existsSync(ROOT) ? [] : [`The project folder ${ROOT} does not exist. Set “root” in settings.json and restart.`]), ...stopped.filter(e => Date.now() - Date.parse(e.at) < 3600000).map(e => `The watchdog stopped the build in ${e.dir.replace(`${ROOT}/`, '')} at ${new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, because ${e.why}. It needs to be run again.`)], m = live.machine.data, act = board.tasks.filter(t => ['active', 'review', 'waiting'].includes(t.status));
  if (m) {
    const l = SET.machine.limits;
    if (m.disk.free < l.diskGB * 1e9) w.push(`Disk is low: ${Math.round(m.disk.free / 1e9)} GB free`);
    if (m.mem.freePct < l.memPct) w.push(`Memory is low: ${m.mem.freePct}% free`);
    if (m.builds.length > l.builds) w.push(`${m.builds.length} cargo builds are running; the agreed limit is ${l.builds}`);
  }
  for (const id of REMOTES) {
    const { data: rm, error } = live[figuresOf(id)], l = MACHINES[id].limits, name = labelOf(id);
    if (error) w.push(`Can’t reach ${name}`);
    else if (rm) {
      if (rm.disk.free < l.diskGB * 1e9) w.push(`Disk is low on ${name}: ${Math.round(rm.disk.free / 1e9)} GB free`);
      if (rm.mem.freePct < l.memPct) w.push(`Memory is low on ${name}: ${rm.mem.freePct}% free`);
      if (rm.builds.length > l.builds) w.push(`${rm.builds.length} cargo builds are running on ${name}; the agreed limit is ${l.builds}`);
    }
  }
  for (const key of ['worktree', 'branch']) {
    const seen = new Map();
    for (const t of act) {
      if (!t[key]) continue;
      const k = key === 'branch' ? `${t.repo}#${t.branch}` : t.worktree, o = seen.get(k);
      if (o && o.owner !== t.owner) w.push(`Two owners on one ${key}: “${o.title}” and “${t.title}”`);
      seen.set(k, t);
    }
  }
  const names = new Set([...(live.sessions.data ?? []), ...REMOTES.flatMap(id => live[figuresOf(id)].data?.sessions ?? [])].map(s => s.name));
  if (live.sessions.data) for (const t of act) if (t.status === 'active' && t.owner && !t.owner.startsWith('Sub-agent') && !names.has(t.owner)) w.push(`No one is working on “${t.title}”: its Claude session, “${t.owner}”, is closed. Reopen the session, or move the task out of In progress.`);
  return w;
}
const ownClaude = d => ['~/.claude', path.join(os.homedir(), '.claude')].includes(d) ? null : d; // only a folder that is not the usual one
const state = () => ({ now: now(), name: SET.name, backlogFile: SET.backlogFile, root: ROOT, home: os.homedir(), warnings: warnings(), passkey: keys.view(), machines: [LOCAL, ...REMOTES].map(id => ({ id, label: labelOf(id), local: id === LOCAL, figures: figuresOf(id), folders: foldersOf(id), limits: MACHINES[id].limits, claudeDir: ownClaude(id === LOCAL ? CLAUDE_DIR : MACHINES[id].claudeDir) })),
  board: { ...board, asks: board.asks.slice(-60).map(shown) },
  live: Object.fromEntries(Object.entries(live).map(([k, { at, error, data, busy }]) => [k, { at, error, data, busy }])) });

// ---------- alerts to devices while the page is closed (push.mjs): what waits comes from the same list the page shows ----------
const push = pushes({ dir: DATA, sub: SET.pushContact, /* the push services read it */ refuse: m => new Bad(m), log: m => console.error(now(), m) });
const alerts = () => push.tick(waitingFor({ board: { ...board, asks: board.asks.slice(-60).map(shown) }, live }), ['board', ...['prs', 'approvals'].filter(k => live[k].data)]).catch(e => console.error(now(), 'alerts:', e.name));
setInterval(alerts, 5000).unref();

// ---------- http ----------
const FILES = { '/app.js': ['app.js', 'text/javascript'], '/charts.js': ['charts.js', 'text/javascript'], '/waiting.js': ['waiting.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/sw.js': ['sw.js', 'text/javascript'] };
// Phones fetch these without the sign-in cookie when the page is put on the Home Screen. They hold nothing but the name and the icon.
const NAME = SET.name, page = async () => (await fsp.readFile(path.join(HERE, 'public', 'index.html'), 'utf8')).replaceAll('{{name}}', NAME).replaceAll('{{film}}', SET.filmThemes ? 'on' : 'off'); // settings.mjs takes no < > " & in the name
const OPEN = { '/manifest.json': async () => [JSON.stringify({ ...JSON.parse(await fsp.readFile(path.join(HERE, 'public', 'manifest.json'), 'utf8')), name: NAME, short_name: NAME }), 'application/manifest+json'], ...Object.fromEntries([180, 192, 512].map(n => [`/icon-${n}.png`, async () => [icon(n), 'image/png']])) };
const HEAD = { 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin' };
const SIGN_IN = 'On the computer it runs on, use: mc open\n\nOn a phone or another computer: use mc phone-link on the computer it runs on, then open that link on this device once.';
const same = (v, secret) => { const a = Buffer.from(String(v ?? '')), b = Buffer.from(secret); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const send = (res, code, body, type = 'application/json', extra = {}) => { res.writeHead(code, { ...HEAD, 'Content-Type': `${type}; charset=utf-8`, ...extra }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
const signedIn = req => ({ Location: '/', 'Set-Cookie': `${COOKIE}=${SITE_KEY}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${req.headers.host === TAILNET ? '; Secure' : ''}` });
// The page a device without the cookie gets. An iPhone's Home Screen app starts without Safari's cookies and has no address bar, so the link is pasted here.
const SIGN_IN_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><title>${NAME}</title>
<h1>Sign in</h1><p>This device is not signed in to ${NAME}.</p>${SIGN_IN.split('\n\n').map(p => `<p>${p}</p>`).join('')}
<form method="post" action="/sign-in"><p><label for="link">Or paste the sign-in link here:</label></p><p><input id="link" name="link" type="password" autocomplete="off" required> <button>Sign in</button></p></form></html>`;
const SIGN_IN_HEAD = { 'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'", 'Referrer-Policy': 'same-origin' }; // with no-referrer the browser would send no origin to check
const COOKIE_IN = new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})(?:;|$)`);
async function readRaw(req, max) {
  let n = 0; const parts = [];
  for await (const c of req) { if ((n += c.length) > max) throw new Bad('request too large'); parts.push(c); }
  return Buffer.concat(parts);
}
async function readBody(req, max = 64000) {
  const raw = await readRaw(req, max);
  let b; try { b = JSON.parse(raw); } catch { throw new Bad('expected JSON'); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Bad('expected a JSON object');
  return b;
}
const server = http.createServer(async (req, res) => {
  try {
    if (!HOSTS.has(req.headers.host)) return send(res, 403, { error: 'Forbidden' }); // DNS rebinding
    if (!/^\/(?!\/)/.test(req.url) || !URL.canParse(req.url, `http://127.0.0.1:${PORT}`)) return send(res, 400, { error: 'Bad request' });
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (req.method === 'GET' && url.pathname === '/' && url.searchParams.has('key'))
      return same(url.searchParams.get('key'), SITE_KEY) ? send(res, 303, '', 'text/plain', signedIn(req)) : send(res, 403, { error: 'Forbidden' });
    if (req.method === 'GET' && Object.hasOwn(OPEN, url.pathname)) return send(res, 200, ...await OPEN[url.pathname]());
    if (req.method === 'POST' && url.pathname === '/sign-in') {
      if (!ORIGINS.has(req.headers.origin)) return send(res, 403, { error: 'Forbidden' });
      const link = new URLSearchParams((await readRaw(req, 2000)).toString()).get('link') ?? '';
      return same(link.trim().match(/(?:^|[?&]key=)([0-9a-f]{64})$/)?.[1], SITE_KEY) ? send(res, 303, '', 'text/plain', signedIn(req)) : send(res, 403, 'That is not the sign-in link. Go back and paste it again.', 'text/plain');
    }
    const cli = same(req.headers.authorization?.replace(/^Bearer /, ''), TOKEN);
    const cookie = same(req.headers.cookie?.match(COOKIE_IN)?.[1], SITE_KEY);
    if (!cli && !cookie && req.method === 'GET' && url.pathname === '/') return send(res, 401, SIGN_IN_PAGE, 'text/html', SIGN_IN_HEAD);
    if (!cli && !cookie) return send(res, 401, `This device is not signed in to ${NAME}.\n\n${SIGN_IN}`, 'text/plain');
    if (req.method === 'GET') {
      // Browsers allow passkeys at localhost but not at 127.0.0.1, so sign the same browser in there. The page's #tab carries over.
      if (url.pathname === '/localhost' && req.headers.host === `127.0.0.1:${PORT}`) return send(res, 303, '', 'text/plain', { Location: `http://localhost:${PORT}/?key=${SITE_KEY}` });
      if (url.pathname === '/api/state') {
        // About 560 KB every 5 seconds: on a slow link the page fell behind the clicks.
        if (!/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) return send(res, 200, state());
        const body = await new Promise((ok, no) => zlib.gzip(JSON.stringify(state()), { level: 5 }, (e, b) => e ? no(e) : ok(b)));
        res.writeHead(200, { ...HEAD, 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
        return res.end(body);
      }
      if (url.pathname === '/api/push') return cli ? send(res, 404, { error: 'Not found' }) : send(res, 200, push.view()); // for the page only
      if (url.pathname === '/api/history') { const hrs = Number(url.searchParams.get('hours')); return Object.hasOwn(RANGES, hrs) ? send(res, 200, history(hrs)) : send(res, 400, { error: 'hours: 1, 6, 24, 168 or 720' }); }
      const pic = url.pathname.match(/^\/api\/image\/([^/]+)$/)?.[1];
      if (pic) {
        const b = IMAGE_ID.test(pic) && await fsp.readFile(path.join(IMAGES, pic)).catch(() => null); if (!b) return send(res, 404, { error: 'Not found' });
        res.writeHead(200, { ...HEAD, 'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'", 'Content-Type': pic.endsWith('.png') ? 'image/png' : 'image/jpeg', 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=86400, immutable' });
        return res.end(b);
      }
      if (url.pathname === '/') return send(res, 200, await page(), 'text/html');
      const f = Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
      return f ? send(res, 200, await fsp.readFile(path.join(HERE, 'public', f[0])), f[1]) : send(res, 404, { error: 'Not found' });
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    if (!cli && !ORIGINS.has(req.headers.origin)) return send(res, 403, { error: 'Forbidden' }); // CSRF
    if (url.pathname === '/api/image') {
      if (cli) return send(res, 404, { error: 'Not found' }); // for the page only
      if (!/^image\/(png|jpeg)$/.test(req.headers['content-type'] ?? '')) return send(res, 415, { error: 'Expected a PNG or JPEG picture' });
      return send(res, 200, addImage(await readRaw(req, IMAGE_MAX)));
    }
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return send(res, 415, { error: 'Expected JSON' });
    const [, api, verb, kind] = url.pathname.split('/'), body = await readBody(req, verb === 'push' ? 4000 : 64000), via = cli ? 'cli' : 'site';
    if (api !== 'api') return send(res, 404, { error: 'Not found' });
    if (verb === 'refresh') { for (const k of ['sessions', ...REMOTES.map(figuresOf), 'repos', 'prs', 'issues', 'merged', 'approvals', 'backlog', ...(body.builds === true ? ['builds', ...REMOTES.map(foldersOf)] : [])]) live[k].refresh(); return send(res, 202, { ok: true }); }
    if (verb === 'ask') return send(res, 200, ask(kind, body, via));
    if (verb === 'push') {
      if (via === 'site' && kind === 'add') return send(res, 200, push.add(body));
      if (via === 'site' && kind === 'remove') return send(res, 200, push.remove(body.id));
      if (via === 'site' && kind === 'test') return send(res, 200, await push.test(body.id));
      return send(res, 404, { error: 'Not found' });
    }
    if (verb === 'passkey') {
      if (via === 'site' && kind === 'start') return send(res, 200, keys.start(req.headers.origin));
      if (via === 'site' && kind === 'finish') return send(res, 200, keys.finish(body));
      if (via === 'cli' && kind === 'confirm') return send(res, 200, keys.confirm(body.code));
      if (via === 'cli' && kind === 'remove') return send(res, 200, keys.remove(body.code));
      return send(res, 404, { error: 'Not found' });
    }
    if (!Object.hasOwn(FIELDS, kind ?? '')) return send(res, 404, { error: 'Not found' });
    if (verb === 'save') return send(res, 200, kind === 'messages' ? message(body, via) : upsert(kind, body, via));
    if (verb === 'remove' && kind !== 'messages') { remove(kind, String(body.id), via); return send(res, 200, { ok: true }); }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    if (e instanceof Bad) return send(res, 400, { error: e.message });
    console.error(e); if (!res.headersSent) send(res, 500, { error: 'Something went wrong; see data/server.log' });
  }
});
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use by another program. Choose another “port” in settings.json.` : e.message); process.exit(1); });
server.listen(PORT, '127.0.0.1', // never another address: Tailscale or an ssh tunnel brings other devices here
  () => { console.log(`${now()} listening on 127.0.0.1:${PORT}`); for (const c of Object.values(live)) c.start(); });
