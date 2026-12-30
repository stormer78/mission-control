// Optional (buildWatchdog in settings.json). Stops Rust builds before this machine runs out of memory or disk. It only ever stops cargo and what cargo started,
// newest build first (least work lost), one at a time, and then looks again before stopping another.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { cwds, memCritical } from './host.mjs';
const sh = (c, a) => new Promise(r => execFile(c, a, { maxBuffer: 1 << 26, timeout: 10000 }, (e, out) => r(e ? '' : out)));
const secs = e => { const [d, t] = e.includes('-') ? e.split('-') : [0, e]; return d * 86400 + t.split(':').reduce((a, b) => a * 60 + +b, 0); };
const listed = async () => (await sh('/bin/ps', ['-axo', 'pid=,ppid=,uid=,etime=,lstart=,comm='])).split('\n').map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4}|\w{3}\s+\d+\s+\w{3}\s+[\d:]+\s+\d{4})\s+(.+)$/)).filter(Boolean)
  .map(m => ({ pid: +m[1], ppid: +m[2], uid: +m[3], age: secs(m[4]), born: m[5], comm: m[6] }));
const isCargo = p => /(^|\/)cargo$/.test(p.comm) && p.uid === process.getuid();
export async function builds() {
  const ps = await listed(), by = new Map(ps.map(p => [p.pid, p]));
  const inner = p => { for (let q = by.get(p.ppid); q; q = by.get(q.ppid)) if (isCargo(q)) return true; return false; };
  return ps.filter(p => isCargo(p) && !inner(p)).map(root => {
    const tree = [root]; for (let i = 0; i < tree.length; i++) tree.push(...ps.filter(p => p.ppid === tree[i].pid && p.uid === root.uid));
    return { root, tree };
  }).sort((a, b) => a.root.age - b.root.age);
}
export async function stop({ root, tree }) {
  const dir = (await cwds([root.pid])).get(String(root.pid)) ?? 'an unknown folder';
  const send = (list, sig) => { for (const p of list) try { process.kill(p.pid, sig); } catch { /* already gone */ } };
  send(tree, 'SIGTERM'); await new Promise(r => setTimeout(r, 4000));
  const now = new Map((await listed()).map(p => [p.pid, p.born])); // a reused process number has another start time
  send(tree.filter(p => now.get(p.pid) === p.born), 'SIGKILL');
  return dir;
}
export function watch({ memFree, diskPath, onStop, limits }) {
  let low = 0, busy = false, rest = 0;
  setInterval(async () => {
    if (busy || Date.now() < rest) return; busy = true;
    try {
      const [mem, critical] = await Promise.all([memFree(), memCritical()]), st = fs.statfsSync(diskPath()), disk = st.bavail * st.bsize;
      const why = critical ? 'macOS reported critical memory pressure' : mem < limits.memPct ? `only ${Math.round(mem)}% of memory was free` : disk < limits.diskBytes ? `only ${Math.round(disk / 1e9)} GB of disk was free` : '';
      low = why ? low + 1 : 0;
      if (low >= 2) { low = 0; const [b] = await builds(); if (b) { const dir = await stop(b); rest = Date.now() + 10000; onStop({ dir, why }); } }
    } catch (e) { console.error('watchdog', e.message); } finally { busy = false; }
  }, 3000).unref();
}
