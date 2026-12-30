// How to measure the machine this program runs on. macOS and Linux.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
const MAC = process.platform === 'darwin';
const run = (cmd, args) => new Promise((ok, bad) => execFile(cmd, args, { timeout: 30000, maxBuffer: 32 << 20 }, (e, out) => e ? bad(e) : ok(out)));

// macOS: memory really in use, as Activity Monitor counts it: app memory + wired + compressed. memory_pressure's "free" also counts memory that is hard to get back.
export function memUsedMac(vm) { const n = k => Number(vm.match(new RegExp(`${k}:\\s+(\\d+)`))?.[1] ?? NaN), page = Number(vm.match(/page size of (\d+)/)?.[1] ?? 16384);
  return (n('Anonymous pages') - n('Pages purgeable') + n('Pages wired down') + n('Pages occupied by compressor')) * page; }
const kb = (text, k) => Number(text.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1] ?? NaN) * 1024;

/** Bytes of memory in use. */
export async function memUsed() {
  if (MAC) return memUsedMac(await run('/usr/bin/vm_stat', []));
  const m = await fsp.readFile('/proc/meminfo', 'utf8'); return kb(m, 'MemTotal') - kb(m, 'MemAvailable');
}
export async function swapMB() {
  if (MAC) return Number((await run('/usr/sbin/sysctl', ['-n', 'vm.swapusage'])).match(/used = ([\d.]+)M/)?.[1] ?? 0);
  const m = await fsp.readFile('/proc/meminfo', 'utf8'); return (kb(m, 'SwapTotal') - kb(m, 'SwapFree')) / 1024 ** 2;
}
/** True when the system itself says memory is critically short. Linux has no such signal; there the free share decides. */
export const memCritical = async () => MAC && (await run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']).catch(() => '')).trim() === '4';

/** The folder each of these processes works in: a map from process number to path. */
export async function cwds(pids) {
  const by = new Map();
  if (!MAC) { await Promise.all(pids.map(async p => { try { by.set(String(p), await fsp.readlink(`/proc/${p}/cwd`)); } catch { /* gone, or someone else's */ } })); return by; }
  let pid; for (const l of (await run('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')]).catch(() => '')).split('\n')) { if (l[0] === 'p') pid = l.slice(1); if (l[0] === 'n') by.set(pid, l.slice(1)); }
  return by;
}
const UNIT = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
/** Each program's own memory, without what it shares: [{ name, bytes }]. */
export async function programs() {
  if (MAC) { // `top` reports each program's own memory; `ps` would count shared memory many times
    const [top, ps] = await Promise.all([run('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem']), run('/bin/ps', ['-axo', 'pid=,comm='])]);
    const names = new Map(ps.split('\n').map(l => l.trim().match(/^(\d+)\s+(.+)$/)).filter(Boolean).map(m => [m[1], m[2]]));
    return [...top.matchAll(/^(\d+)\s+(\d+)([BKMG])/gm)].map(m => ({ name: names.get(m[1]) ?? '', bytes: m[2] * UNIT[m[3]] }));
  }
  const out = [];
  for (const p of (await fsp.readdir('/proc')).filter(x => /^\d+$/.test(x))) try {
    const s = await fsp.readFile(`/proc/${p}/status`, 'utf8'), own = kb(s, 'RssAnon'); if (!own) continue; // a kernel thread
    out.push({ name: await fsp.readlink(`/proc/${p}/exe`).catch(() => s.match(/^Name:\s+(.+)$/m)?.[1] ?? ''), bytes: own + (kb(s, 'VmSwap') || 0) });
  } catch { /* it ended while we looked */ }
  return out;
}
/** When the system stopped programs because memory ran out, in ms, oldest first. */
export async function lowMemory() {
  const out = [];
  if (MAC) { // macOS writes a report each time
    const dir = '/Library/Logs/DiagnosticReports';
    for (const f of (await fsp.readdir(dir).catch(() => [])).filter(f => f.startsWith('JetsamEvent-'))) try {
      const [y, mo, d, , hms] = f.match(/(\d{4})-(\d\d)-(\d\d)(-)(\d{6})/).slice(1), text = await fsp.readFile(path.join(dir, f), 'utf8');
      if (/"reason"\s*:\s*"(jettisoned|vm-)/.test(text)) out.push(new Date(+y, mo - 1, +d, +hms.slice(0, 2), +hms.slice(2, 4), +hms.slice(4)).getTime());
    } catch { /* unreadable report */ }
  } else { // the kernel log; journalctl fails when nothing matches
    const log = await run('/usr/bin/journalctl', ['-k', '-q', '-o', 'short-unix', '--no-pager', '--since', '-31d', '-g', 'out of memory: Killed process']).catch(() => '');
    for (const m of log.matchAll(/^(\d+)\.\d+ /gm)) out.push(m[1] * 1000);
  }
  return out.sort((a, b) => a - b);
}
/** Size and free space of the disk a folder is on. */
export const diskOf = async p => { const s = await fsp.statfs(p); return { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; };
