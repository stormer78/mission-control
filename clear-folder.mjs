#!/usr/bin/env node
// clear-folder.mjs APPROVAL_ID [--check]: deletes the build folder of one signed "Clear now" approval, after checking that nothing uses it.
// --check only looks. Exit 3: in use, or not a build folder; the approval stays unspent.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { load } from './settings.mjs';

const S = load(), [id, flag] = process.argv.slice(2), base = `http://127.0.0.1:${S.port}/api`;
const stop = (m, code = 1) => { console.error(m); process.exit(code); };
if (!/^a[0-9a-f]{6}$/.test(id ?? '') || ![undefined, '--check'].includes(flag)) stop('Usage: clear-folder.mjs APPROVAL_ID [--check]', 2);
const headers = { Authorization: `Bearer ${fs.readFileSync(path.join(S.data, 'token'), 'utf8').trim()}`, 'Content-Type': 'application/json' };
const get = async (at, body) => { const r = await fetch(`${base}/${at}`, { headers, redirect: 'error', ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) }), j = await r.json(); if (!r.ok) stop(j.error ?? 'refused'); return j; };

const a = (await get('state')).board.asks.find(x => x.id === id);
if (a?.status !== 'approved' || !a.folder || a.machine !== 'local') stop('Not an approved “Clear now” request');
const dir = a.folder, parent = path.dirname(dir);
function lsof() { // it also ends with an error when it could not read some process, but still lists the others
  try { return execFileSync('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fn', '-u', String(process.getuid())], { encoding: 'utf8', maxBuffer: 64 << 20 }); }
  catch (e) { return e.status === 1 && e.stdout ? e.stdout : stop('Could not check which programs are running', 3); }
}
function look() {
  let st; try { st = fs.lstatSync(dir); } catch { stop(`Not there: ${dir}`, 3); }
  if (!st.isDirectory() || !path.isAbsolute(dir) || path.normalize(dir) !== dir || !['target', 'node_modules'].includes(path.basename(dir))) stop(`Not a build folder: ${dir}`, 3);
  if (!fs.realpathSync(dir).startsWith(`${fs.realpathSync(S.root)}${path.sep}`)) stop(`Not below the project folder: ${dir}`, 3); // also when a link leads elsewhere
  if (path.basename(dir) === 'target' && !['CACHEDIR.TAG', 'debug', 'release'].some(x => fs.existsSync(path.join(dir, x)))) stop(`Does not look like a build folder: ${dir}`, 3);
  const real = fs.realpathSync(parent), inside = p => [parent, real].some(d => p === d || p.startsWith(`${d}/`));
  // A check that can't be made stops the deletion.
  const lines = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n');
  for (const l of lines) { const m = l.trim().match(/^(\d+)\s+(.*)$/); if (m && Number(m[1]) !== process.pid && [parent, real].some(d => m[2].includes(`${d}/`)) && !/^\S*\bdu -sk /.test(m[2])) stop(`In use by a program: ${dir}`, 3); }
  const at = process.platform === 'linux'
    ? fs.readdirSync('/proc').filter(x => /^\d+$/.test(x)).map(p => { try { return fs.readlinkSync(`/proc/${p}/cwd`); } catch { return ''; } })
    : lsof().split('\n').filter(l => l[0] === 'n').map(l => l.slice(1));
  if (at.some(inside)) stop(`A program is working in: ${parent}`, 3);
}
look();
if (flag) { console.log(`Not in use: ${dir}`); process.exit(0); }
const used = await get('ask/use', { id }); // checks the signature and spends the approval
// The signature covers the text, so the folder must be the one that the text names.
if (used.folder !== dir || !used.text.startsWith(`Delete the build folder ${dir} on this computer (about `)) stop('The approval names another folder; nothing was deleted');
fs.rmSync(dir, { recursive: true });
console.log(`Cleared: ${dir}`);
