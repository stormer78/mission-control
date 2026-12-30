// Reads settings.json (or the file in MC_SETTINGS). Everything has a default; a wrong value stops the start with a clear message.
// `node settings.mjs` prints what `mc` needs, one value per line: port, data folder, Claude's folder, project folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
const fail = m => { throw new Error(`settings: ${m}`); };
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const LIMITS = { builds: 2, memPct: 15, diskGB: 30, gbPerBuild: 8 };
const known = (x, keys, where) => { if (!plain(x)) fail(`${where} must be an object`); for (const k of Object.keys(x)) if (!keys.includes(k)) fail(`${where} has an unknown entry “${k}”`); return x; };
const text = (v, max, where) => typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f<>"&]/.test(v) ? v.trim() : fail(`${where} must be text of 1 to ${max} characters, without < > " &`);
const number = (v, min, max, where) => typeof v === 'number' && v >= min && v <= max ? v : fail(`${where} must be a number from ${min} to ${max}`);
const limits = (x, where) => { const l = { ...LIMITS, ...known(x ?? {}, Object.keys(LIMITS), where) };
  return { builds: number(l.builds, 0, 1000, `${where}.builds`), memPct: number(l.memPct, 0, 100, `${where}.memPct`), diskGB: number(l.diskGB, 0, 1e6, `${where}.diskGB`), gbPerBuild: number(l.gbPerBuild, 0.1, 1e4, `${where}.gbPerBuild`) }; };
export function folder(v, where) {
  if (typeof v !== 'string' || /[\u0000-\u001f\u007f]/.test(v)) fail(`${where} must be a folder`);
  const full = v === '~' ? os.homedir() : v.startsWith('~/') ? path.join(os.homedir(), v.slice(2)) : v;
  return path.isAbsolute(full) ? path.resolve(full) : fail(`${where} must start with / or ~/`);
}
// These two end up in a script that runs on the other machine, so only plain characters are taken.
const far = (v, where) => typeof v === 'string' && /^(~|\/[\w.-]+)(\/[\w.-]+)*$/.test(v) && !v.split('/').includes('..') ? v : fail(`${where} must be a plain path that starts with / or ~/`);

export function check(raw) {
  const s = known(raw, ['name', 'port', 'root', 'backlogFile', 'claudeConfigDir', 'releaseOwners', 'filmThemes', 'pushContact', 'machine', 'buildWatchdog', 'remotes'], 'the file');
  const m = known(s.machine ?? {}, ['name', 'limits'], 'machine'), w = known(s.buildWatchdog ?? {}, ['on', 'memPct', 'diskGB'], 'buildWatchdog');
  const port = number(s.port ?? 4787, 1024, 65535, 'port'); if (!Number.isInteger(port)) fail('port must be a whole number');
  const owners = s.releaseOwners ?? []; if (!Array.isArray(owners) || owners.some(o => typeof o !== 'string' || !/^[\w.-]{1,100}$/.test(o))) fail('releaseOwners must be a list of GitHub account names');
  const contact = s.pushContact ?? 'https://example.com'; if (typeof contact !== 'string' || !/^(https:\/\/|mailto:)[^\s"'<>]{3,200}$/.test(contact)) fail('pushContact must be an https or mailto address');
  for (const [k, v] of [['filmThemes', s.filmThemes], ['buildWatchdog.on', w.on]]) if (![undefined, true, false].includes(v)) fail(`${k} must be true or false`);
  const remotes = s.remotes ?? []; if (!Array.isArray(remotes) || remotes.length > 10) fail('remotes must be a list of at most 10 machines');
  const seen = new Set(['local']);
  return {
    name: text(s.name ?? 'Mission control', 40, 'name'), port, root: folder(s.root ?? '~/projects', 'root'), backlogFile: text(s.backlogFile ?? 'FOLLOW-UPS.md', 200, 'backlogFile'),
    claudeDir: folder(process.env.CLAUDE_CONFIG_DIR || (s.claudeConfigDir ?? '~/.claude'), 'claudeConfigDir'), releaseOwners: owners.map(o => o.toLowerCase()), filmThemes: s.filmThemes === true, pushContact: contact,
    machine: { name: text(m.name ?? 'This computer', 40, 'machine.name'), limits: limits(m.limits, 'machine.limits') },
    watchdog: { on: w.on === true, memPct: number(w.memPct ?? 6, 0, 100, 'buildWatchdog.memPct'), diskBytes: number(w.diskGB ?? 10, 0, 1e6, 'buildWatchdog.diskGB') * 1e9 },
    remotes: remotes.map((r, i) => {
      const at = `remotes[${i}]`; known(r, ['ssh', 'name', 'root', 'claudeConfigDir', 'limits'], at);
      if (typeof r.ssh !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,60}$/.test(r.ssh) || seen.has(r.ssh)) fail(`${at}.ssh must be a host name from ~/.ssh/config in lower case, each one once, and not “local”`);
      seen.add(r.ssh);
      return { ssh: r.ssh, name: text(r.name ?? r.ssh, 40, `${at}.name`), root: far(r.root ?? '~/projects', `${at}.root`), claudeDir: far(r.claudeConfigDir ?? '~/.claude', `${at}.claudeConfigDir`), limits: limits(r.limits, `${at}.limits`) };
    }),
  };
}
export function load() {
  const own = process.env.MC_SETTINGS, file = own || path.join(HERE, 'settings.json');
  let raw = {};
  if (own || fs.existsSync(file)) { let t; try { t = fs.readFileSync(file, 'utf8'); } catch (e) { fail(`can’t read ${file} (${e.code})`); } try { raw = JSON.parse(t); } catch (e) { fail(`${file} is not valid JSON: ${e.message}`); } }
  const s = check(raw);
  if (process.env.MC_PORT) { s.port = Number(process.env.MC_PORT); if (!Number.isInteger(s.port) || s.port < 1024 || s.port > 65535) fail('MC_PORT must be a whole number from 1024 to 65535'); }
  return { ...s, data: process.env.MC_DATA ? folder(process.env.MC_DATA, 'MC_DATA') : path.join(HERE, 'data') };
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const s = load(); console.log([s.port, s.data, s.claudeDir, s.root].join('\n')); } catch (e) { console.error(e.message); process.exit(1); }
}
