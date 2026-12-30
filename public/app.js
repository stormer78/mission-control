// All values are placed with textContent / DOM properties; nothing is parsed as HTML.
import { chart, clock } from '/charts.js';
import { toDo, waitingFor, isLate, news, pieces, prState, reviewIn, asideIn, later, PHONE_FIRST, WIDE_FIRST } from '/waiting.js';
const $ = id => document.getElementById(id);
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in e ? e[k] = v : e.setAttribute(k, v);
  e.append(...kids.flat().filter(x => x !== null && x !== undefined && x !== false && x !== ''));
  return e;
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const size = b => b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(b < 1e10 ? 1 : 0)} GB` : `${Math.round(b / 1e6)} MB`;
const ago = t => { if (!t) return 'never'; const m = Math.max(0, (Date.now() - new Date(t)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${Math.floor(m)} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${plural(Math.floor(m / 1440), 'day')} ago`; };
// A length of time in the largest one or two units a person would use.
const span = ms => {
  const m = Math.max(0, ms / 60000), d = Math.floor(m / 1440);
  if (m < 60) return plural(Math.max(1, Math.floor(m)), 'minute');
  if (d < 1) return plural(Math.floor(m / 60), 'hour');
  if (d < 14) return plural(d, 'day');
  if (d < 61) return plural(Math.floor(d / 7), 'week');
  if (d < 365) return plural(Math.floor(d / 30.44), 'month');
  const y = Math.floor(d / 365.25) || 1, mo = Math.min(11, Math.max(0, Math.floor((d - y * 365.25) / 30.44)));
  return plural(y, 'year') + (mo ? `, ${plural(mo, 'month')}` : '');
};
const day = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(new Date(t).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
const born = t => !t ? '' : cell(h('div', { className: 'born', title: new Date(t).toLocaleString() }, day(t), h('div', { className: 'meta' }, `${span(Date.now() - Date.parse(t))} old`)), Date.parse(t));
const touched = t => !t ? '' : cell(h('span', { className: 'born', title: new Date(t).toLocaleString() }, Date.now() - Date.parse(t) < 60000 ? 'just now' : `${span(Date.now() - Date.parse(t))} ago`), Date.parse(t));
const short = p => p.startsWith(S.root + '/') ? p.slice(S.root.length + 1) : p === S.home || p.startsWith(S.home + '/') ? `~${p.slice(S.home.length)}` : p;
const labelOf = id => S.machines.find(m => m.id === id)?.label ?? id; // the first machine is the one this site runs on
const others = () => S.machines.slice(1).map(m => ({ name: m.label, ...S.live[m.figures] }));
const link = (url, text) => /^https:\/\//.test(url ?? '') ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text) : h('span', {}, text);
async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'Request failed');
  return j;
}
// Phones get cards instead of tables (see the end of style.css), and long grouped lists start folded.
const phone = matchMedia('(max-width:600px)'), folds = {};
// Click a heading to sort. A cell is text, an element, or cell(shown, sortValue). '#' marks a right-aligned column.
const cell = (shown, sort) => ({ shown, sort }), when = t => cell(ago(t), t ? Date.parse(t) : null);
const isCell = c => c !== null && typeof c === 'object' && !(c instanceof Node), sorts = {};
const sortValue = c => isCell(c) ? c.sort : c instanceof Node ? c.textContent : c;
function table(heads, rows, { id = heads.join('-').toLowerCase().replace(/[^a-z]+/g, '-'), sort, groups } = {}) { // groups: [[name, rows]], sorted within each group
  const now = sorts[id] ?? sort, all = groups ? groups.flatMap(g => g[1]) : rows;
  const order = rows => !now ? rows : rows.toSorted((a, b) => {
    const [x, y] = [sortValue(a[now[0]]), sortValue(b[now[0]])], none = v => v === null || v === undefined || v === '';
    if (none(x) || none(y)) return none(x) - none(y); // blanks last, either way
    return now[1] * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' }));
  });
  const th = (x, i) => {
    const on = now?.[0] === i, num = all.some(r => typeof sortValue(r[i]) === 'number');
    return h('th', { scope: 'col', className: x[0] === '#' ? 'n' : '', ...(on ? { 'aria-sort': now[1] > 0 ? 'ascending' : 'descending' } : {}) }, x && h('button', { type: 'button', className: 'sort', id: `sort-${id}-${i}`,
      onclick: () => { sorts[id] = [i, on ? -now[1] : num ? -1 : 1]; draw(); } }, x.replace('#', ''), h('span', { 'aria-hidden': 'true' }, on ? (now[1] > 0 ? ' ↑' : ' ↓') : '')));
  };
  const title = (name, rows, key, folded) => { const t = [name, h('span', { className: 'meta' }, ` ${rows.length}`)]; return phone.matches ? h('button', { type: 'button', className: 'quiet fold', id: `fold-${key.replace(/[^a-zA-Z0-9]+/g, '-')}`, 'aria-expanded': String(!folded), onclick: () => { folds[key] = !folded; draw(); } }, h('span', {}, t)) : t; };
  const body = (rows, name, extra) => {
    const key = `${id}/${name}`, folded = !!name && phone.matches && !filter && (folds[key] ?? all.length > 20);
    return h('tbody', {}, name && h('tr', { className: 'group' }, h('th', { colSpan: heads.length, scope: 'rowgroup' }, title(name, rows, key, folded), extra)),
      !folded && order(rows).map(r => h('tr', {}, r.map((c, i) => h('td', { className: heads[i][0] === '#' ? 'n' : '', 'data-label': heads[i].replace('#', '') }, (isCell(c) ? c.shown : c) ?? '')))));
  };
  return h('div', { className: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map(th))), groups ? groups.map(([name, rows, extra]) => body(rows, name, extra)) : body(rows)));
}
const section = (title, ...kids) => h('section', {}, h('h2', {}, title), ...kids);
const waiting = (c, what) => c.error ? h('p', { className: 'hot' }, `Couldn’t load ${what}: ${c.error}`) : h('p', { className: 'empty' }, `Loading ${what}…`);

let S, tab = location.hash.slice(1) || 'work', last = '', filter = '', workFilter = '', logWho = '', draggingTask = null;
const COLS = [['queued', 'Queued'], ['active', 'In progress'], ['waiting', 'Waiting'], ['review', 'In review']];
const BARBIE_COLS = { queued: 'Next Up 💅', active: 'Slaying Now 💖', waiting: 'Waiting on Ken ⏳', review: 'Runway Ready ✨' };
const proj = id => S.board.projects.find(p => p.id === id)?.name ?? '';
const prLinkChip = pr => {
  if (!/^https:\/\//.test(pr ?? '')) return null;
  const m = pr.match(/\/pull\/(\d+)/);
  return h('a', { href: pr, target: '_blank', rel: 'noopener noreferrer', className: 'chip pr-chip', onclick: e => e.stopPropagation() }, m ? `PR #${m[1]}` : 'PR');
};
const card = t => h('button', { className: 'card', type: 'button', draggable: true, 'data-status': t.status ?? '', 'data-priority': t.priority ?? '', ...(t.waitingOn ? { 'data-waiting': '1' } : {}),
  ondragstart: e => { draggingTask = t; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); e.currentTarget.classList.add('dragging'); },
  ondragend: e => { draggingTask = null; e.currentTarget.classList.remove('dragging'); document.querySelectorAll('.col.drop-over').forEach(c => c.classList.remove('drop-over')); },
  onclick: () => edit(t) }, h('strong', {}, t.title),
  t.priority === 'high' && h('span', { className: 'tag hot' }, 'High priority'),
  h('p', { className: 'meta' }, [proj(t.project), t.owner].filter(Boolean).join(' · ') || 'No owner'),
  t.waitingOn && h('p', { className: 'meta hot' }, `Waiting on ${t.waitingOn}`),
  t.next && h('p', { className: 'meta' }, `Next: ${t.next}`),
  (t.machine || t.pr || t.memory || t.sessions?.length > 0) && h('div', { className: 'card-chips' },
    t.machine && S.machines.length > 1 && h('span', { className: 'chip' }, labelOf(t.machine).toUpperCase()),
    prLinkChip(t.pr),
    t.memory && h('span', { className: 'chip' }, 'MEM'),
    t.sessions?.length > 0 && h('span', { className: 'chip' }, plural(t.sessions.length, 'ses'))));
function decision(d) {
  const id = `answer-${d.id}`, err = h('p', { className: 'hot' });
  const go = async v => { try { if (v.trim()) { await post('/api/save/decisions', { id: d.id, answer: v }); load(true); } } catch (e) { err.textContent = e.message; } };
  const box = h('input', { id, maxLength: 1000, placeholder: 'Or write your own answer' });
  return h('div', { className: 'need' }, h('h3', {}, d.title), d.detail && h('p', { className: 'pre' }, d.detail), d.recommended && h('p', { className: 'meta' }, `Recommended: ${d.recommended}`),
    (d.options ?? []).length > 0 && h('div', { className: 'row' }, d.options.map(o => h('button', { type: 'button', className: o === d.recommended ? '' : 'quiet', onclick: () => go(o) }, o))),
    h('form', { onsubmit: e => { e.preventDefault(); go(box.value); } }, h('label', { htmlFor: id, className: 'meta' }, 'Your answer'), box), err);
}
// ---------- pull request reviews ----------
const reviewOf = p => reviewIn(S.board, p);
const act = (path, body, b) => { b.disabled = true; return post(path, body).then(() => { b.closest('.todo > li')?.remove(); return load(true); }).catch(e => { b.disabled = false; b.after(h('span', { className: 'hot' }, ` ${e.message}`)); }); };
function reviewCell(p) {
  const r = reviewOf(p), ask = text => { const b = h('button', { type: 'button', className: 'small quiet', onclick: () => act('/api/save/reviews', { pr: p.url, title: p.title, status: 'asked' }, b) }, text); return b; };
  if (!r) return cell(ask('Ask to review'), 5);
  const notes = r.summary && h('details', { id: `rv-${r.id}` }, h('summary', {}, 'Review notes'), h('p', { className: 'pre' }, r.summary));
  if (r.stale) return cell(h('div', {}, h('p', { className: 'tag' }, 'New commits since the review'), ask('Ask again'), notes), 3);
  if (r.status === 'ok') return cell(h('div', {}, h('p', { className: 'tag ok' }, 'OK to merge'), link(p.url, 'Open to merge'), notes), 0);
  if (r.status === 'changes') return cell(h('div', {}, h('p', { className: 'tag hot' }, 'Needs changes'), notes), 1);
  return cell(h('span', { className: 'tag busy' }, r.status === 'asked' ? 'Review asked' : 'Reviewing now'), 2);
}
// ---------- build folders, by machine ----------
// "Clear now" signs the approval right in the row. Null where this address or device has no passkey; the older ways are shown then.
function clearCell(x, machine) {
  if (machine !== S.machines[0].id) return null; // only folders on the machine this site runs on can be cleared from here
  const a = S.board.asks.findLast(a => a.folder === x.path && a.machine === machine), key = `clear ${machine} ${x.path}`;
  if (a?.status === 'approved') return h('span', { className: 'tag busy' }, 'Clearing…');
  if (a?.status === 'used' && a.used > (x.touched ?? '')) return h('span', { className: 'tag ok' }, 'Cleared');
  if (!site() && S.passkey.keys.some(k => k.confirmed && k.rp === 'localhost')) return h('a', { href: '/localhost#machine' }, 'Open to clear'); // passkeys don't work at 127.0.0.1; this opens the address where they do
  if (!canSign()) return null;
  const b = h('button', { type: 'button', className: 'small', 'aria-label': `Clear ${short(x.path)} now`, onclick: () => { b.disabled = true; askStep(key, async () => sign(await post('/api/ask/clear', { machine, path: x.path }))).then(() => load(true)); } }, 'Clear now');
  return askNote[key] ? h('div', {}, b, h('p', { className: 'hot', role: 'alert' }, askNote[key])) : b;
}
// Several folders, one passkey check. What is ticked stays ticked when the page redraws.
const picked = new Set(), shut = new Set(JSON.parse(localStorage.getItem('mc-shut') ?? '[]'));
const pickKey = (machine, x) => `${machine}\n${x.path}`;
const canPick = (x, machine) => { if (machine !== S.machines[0].id) return false; const a = S.board.asks.findLast(a => a.folder === x.path && a.machine === machine); return canSign() && !(a && (a.status === 'approved' || (a.status === 'used' && a.used > (x.touched ?? '')))); };
function clearPicked(list) {
  const total = size(list.reduce((n, [, x]) => n + x.bytes, 0)), one = list.length === 1;
  return askStep('clear picked', async () => {
    const items = list.map(([machine, x]) => ({ machine, path: x.path }));
    if (one) await sign(await post('/api/ask/clear', items[0])); else { const b = await post('/api/ask/clear', { items }); await sign(b, b.asks.map(a => a.id)); }
    picked.clear(); showToast('Approved', `${plural(list.length, 'folder')}, ${total}. Each is checked once more, then deleted.`, 'OK', () => {});
  }).then(() => load(true));
}
function fold(id, title, open, ...kids) { // remembers what you closed
  return h('details', { id, className: 'fold-machine', open: !shut.has(id) && open, ontoggle: e => { if (e.target.id !== id) return; e.target.open ? shut.delete(id) : shut.add(id); localStorage.setItem('mc-shut', JSON.stringify([...shut])); } }, h('summary', {}, title), ...kids);
}
function buildFolders() {
  const sets = S.machines.map(m => [m, S.live[m.folders], S.live[m.figures].data]), all = sets.flatMap(([, b]) => b.data?.list ?? []), top = Math.max(1, ...all.map(x => x.bytes)), busy = sets.some(([, b]) => b.busy);
  const pickable = new Map(), lists = () => sets.map(set), bar = () => {
    for (const k of picked) if (!pickable.has(k)) picked.delete(k);
    const list = [...picked].slice(0, 50).map(k => pickable.get(k));
    return list.length > 0 && h('div', { className: 'pickbar', role: 'group', 'aria-label': 'Selected folders' }, h('strong', {}, `${plural(list.length, 'folder')}, ${size(list.reduce((n, [, x]) => n + x.bytes, 0))}`),
      h('button', { type: 'button', id: 'pick-clear', onclick: e => { e.target.disabled = true; clearPicked(list); } }, 'Clear selected'), h('button', { type: 'button', id: 'pick-none', className: 'quiet', onclick: () => { picked.clear(); askNote['clear picked'] = ''; draw(); } }, 'Select none'),
      askNote['clear picked'] && h('p', { className: 'hot', role: 'alert' }, askNote['clear picked']));
  };
  return h('section', {}, h('div', { className: 'head' }, h('h2', {}, all.length ? `Build folders use ${size(all.reduce((n, x) => n + x.bytes, 0))}` : 'Build folders'), h('button', { type: 'button', className: 'small quiet', disabled: busy, onclick: () => post('/api/refresh', { builds: true }).then(() => load(true)) }, busy ? 'Measuring…' : 'Measure again')),
    h('p', { className: 'empty' }, 'They can be rebuilt, but the next build there is slow. Tick several to approve them together, or use “Clear now” for one. Your passkey is asked once, then the orchestrator checks each folder once more and deletes it.'),
    lists(), bar());
  function set([{ id: mc, local, label: where, id: key }, b, m]) {
      const active = (m?.builds ?? []).map(x => x.dir), row = x => {
        const ask = `Check whether this build folder on ${local ? where.replace(/^./, c => c.toLowerCase()) : where} is safe to clear, then clear it: ${short(x.path)}`;
        const dir = x.path.replace(/\/[^/]+$/, ''), bar = h('div', { className: 'bar1' }); bar.style.width = `${Math.max(1, 100 * x.bytes / top)}%`;
        const inUse = active.some(a => a === dir || a.startsWith(dir + '/')), k = pickKey(mc, x), can = !inUse && canPick(x, mc);
        if (can) pickable.set(k, [mc, x]);
        const name = can ? h('label', { className: 'pick' }, h('input', { type: 'checkbox', id: `pick-${hash(k)}`, checked: picked.has(k), onchange: e => { e.target.checked ? picked.add(k) : picked.delete(k); draw(); } }), h('span', {}, short(x.path))) : short(x.path);
        return [cell(name, short(x.path)), cell(h('div', { className: 'barbox' }, bar), x.bytes), cell(size(x.bytes), x.bytes), when(x.touched), inUse ? h('span', { className: 'tag busy' }, 'In use')
          : clearCell(x, mc) ?? (S.board.asks.some(a => a.status === 'open' && !a.folder && a.text.includes(short(x.path))) ? h('button', { type: 'button', className: 'small', onclick: () => switchTab('chat') }, 'Approve in Chat')
          : S.board.requests.some(r => r.text === ask && Date.now() - Date.parse(r.created) < 12 * 3600e3 && r.created > (x.touched ?? '')) ? h('span', { className: 'tag' }, 'Asked')
          : h('button', { type: 'button', className: 'small quiet', onclick: () => draft(ask) }, 'Ask to clear'))];
      };
      const small = (b.data?.list ?? []).filter(x => x.bytes < 1e9), grid = (l, k) => table(['Folder', 'Share', '#Size', '#Last built', ''], l.map(row), { id: `builds-${key}-${k}`, sort: [2, -1] });
      return h('div', { className: 'panel machinefolders' }, fold(`folders-${key}`, b.data ? `${where}: ${size(b.data.total)}` : where, true, b.data && h('p', { className: 'meta' }, `${m ? `${size(m.disk.free)} of ${size(m.disk.total)} disk free. ` : ''}Measured ${ago(b.at)}.`), b.error && waiting(b, 'the latest sizes'),
        b.data ? (b.data.list.length ? [grid(b.data.list.filter(x => x.bytes >= 1e9), 'big'), small.length > 0 && h('details', { id: `small-${key}` }, h('summary', {}, `${plural(small.length, 'folder')} under 1 GB, ${size(small.reduce((n, x) => n + x.bytes, 0))} in total`), grid(small, 'small'))] : h('p', { className: 'empty' }, 'No build folders.')) : !b.error && waiting(b, 'build folder sizes (this takes a few minutes)')));
  }
}
// ---------- pull request and issue lists, grouped by repository ----------
const isAside = url => asideIn(S.board, url), person = (login, me) => login === me ? 'You' : login || 'Deleted account';
function asideButton(x) {
  const on = isAside(x.url), b = h('button', { type: 'button', className: 'small quiet', onclick: () => on ? act('/api/remove/aside', { id: on.id }, b) : act('/api/save/aside', { url: x.url, title: x.title.slice(0, 300) }, b) }, on ? 'Move back' : 'Set aside');
  b.setAttribute('aria-label', `${on ? 'Move back' : 'Set aside'} #${x.number} ${x.title}`);
  return b;
}
function ignoreButton(repo) {
  const on = S.board.ignores.find(x => x.repo === repo), b = h('button', { type: 'button', className: 'small quiet', onclick: () => on ? act('/api/remove/ignores', { id: on.id }, b) : act('/api/save/ignores', { repo }, b) }, on ? 'Show again' : 'Ignore repo');
  b.setAttribute('aria-label', `${on ? 'Show issues again for' : 'Ignore issues in'} ${repo}`);
  return b;
}
function byRepo(list) { // the repository with the latest change comes first
  const m = new Map(); for (const x of list.toSorted((a, b) => b.updated.localeCompare(a.updated))) m.set(x.repo, [...(m.get(x.repo) ?? []), x]);
  return [...m];
}
// ---------- numbers above the lists: they count what is listed, so not set-aside, ignored or older items ----------
const mean = a => a.reduce((x, y) => x + y, 0) / a.length, middle = a => { const s = a.toSorted((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const stat = (name, big, sub) => h('div', { className: 'panel stat' }, h('span', { className: 'meta' }, name), h('strong', {}, String(big)), sub && h('span', { className: 'meta' }, sub));
const ages = l => l.filter(x => x.created).map(x => Date.now() - Date.parse(x.created));
function ageStats(l) {
  const a = ages(l), oldest = l.filter(x => x.created).toSorted((x, y) => x.created.localeCompare(y.created))[0];
  return a.length ? [stat('Average time open', span(mean(a)), `Half have been open about ${span(middle(a))} or less`), stat('Oldest', span(Math.max(...a)), `#${oldest.number} in ${oldest.repo.split('/').at(-1)}`)] : [];
}
function prStats(l) {
  const state = p => prState(p)[1], wait = l.filter(p => !p.draft && p.review === 'REVIEW_REQUIRED'), bad = l.filter(p => ['Has conflicts', 'Checks failing'].includes(state(p))), m = S.live.merged.data;
  return [stat('Open', l.length, `${plural(l.filter(p => p.draft).length, 'draft')}, ${new Set(l.map(p => p.repo)).size} repositories`), ...ageStats(l),
    stat('Waiting for approval', wait.length, wait.length ? `Open ${span(mean(ages(wait)))} on average` : ''), stat('Conflicts or failing checks', bad.length, bad.map(p => `#${p.number}`).slice(0, 4).join(', ')),
    m && stat('Yours merged in 30 days', m.count, m.waits.length ? `Half merged within about ${span(middle(m.waits))}${m.count > m.waits.length ? `, from the latest ${m.waits.length}` : ''}` : '')];
}
function issueStats(l) {
  const me = S.live.issues.data.me, quiet = l.filter(i => !i.comments && i.author !== me), month = 30 * 864e5, fresh = l.filter(i => Date.now() - Date.parse(i.created) < month), still = l.filter(i => Date.now() - Date.parse(i.updated) > month);
  return [stat('Open', l.length, `In ${new Set(l.map(i => i.repo)).size} repositories`), ...ageStats(l),
    stat('From others, no comments yet', quiet.length, quiet.length ? `Waiting ${span(mean(ages(quiet)))} on average` : ''), stat('Opened in 30 days', fresh.length, 'And still open'), stat('No change in 30 days', still.length, `${l.filter(i => !i.assignees.length).length} of all listed have no one assigned`)];
}
function lists(c, noun, heads, row, sortCol, note, stats) {
  const hidden = new Set(noun === 'issue' ? S.board.ignores.map(x => x.repo) : []), f = filter.toLowerCase();
  const visibleAll = c.data.list.filter(x => !hidden.has(x.repo));
  const repoCounts = [...visibleAll.reduce((m, x) => m.set(x.repo, (m.get(x.repo) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const pills = repoCounts.length > 1 && h('div', { className: 'pill-bar', role: 'group', 'aria-label': 'Filter by repository' },
    h('button', { type: 'button', className: !filter ? 'small' : 'small quiet', onclick: () => { playSfx('click'); filter = ''; draw(); } }, `All (${visibleAll.length})`),
    ...repoCounts.map(([r, n]) => h('button', { type: 'button', className: f === r.toLowerCase() ? 'small' : 'small quiet', onclick: () => { playSfx('click'); filter = f === r.toLowerCase() ? '' : r; draw(); } }, `${r.split('/').at(-1)} (${n})`)));
  const l = visibleAll.filter(x => `${x.repo} ${x.title} #${x.number} ${x.author}`.toLowerCase().includes(f));
  const old = x => noun === 'issue' && Date.now() - Date.parse(x.updated) > 365 * 864e5, mine = l.filter(x => !isAside(x.url)), aside = l.filter(x => isAside(x.url)), now = mine.filter(x => !old(x)), quiet = mine.filter(old);
  const grid = (list, id) => table(heads, null, { id: `${noun.replace(' ', '-')}-${id}`, sort: [sortCol, -1], groups: byRepo(list).map(([r, xs]) => [r, xs.map(row), noun === 'issue' && ignoreButton(r)]) });
  return [section(`${now.length} open ${noun}${now.length === 1 ? '' : 's'}`, pills, c.error && waiting(c, 'the latest'), note && h('p', { className: 'meta' }, note), now.length > 0 && h('div', { className: 'stats' }, stats(now).filter(Boolean)), h('div', { className: 'panel' }, now.length ? grid(now, 'open') : h('p', { className: 'empty' }, f ? 'Nothing matches the filter.' : 'Nothing open.'))),
    section(`Set aside (${aside.length})`, h('div', { className: 'panel' }, aside.length ? grid(aside, 'aside') : h('p', { className: 'empty' }, f ? 'Nothing matches the filter.' : `Use “Set aside” for any ${noun} you aren’t responsible for. It stays here and out of your to-do list.`))),
    quiet.length > 0 && section('Older issues', h('div', { className: 'panel' }, h('details', { id: 'quiet-issues' }, h('summary', {}, `${plural(quiet.length, 'issue')} with no change for over a year`), grid(quiet, 'old')))),
    hidden.size > 0 && section(`Ignored repositories (${hidden.size})`, h('div', { className: 'panel' }, h('ul', { className: 'todo' }, [...hidden].sort().map(r => h('li', {}, h('div', {}, h('strong', {}, r), h('p', { className: 'meta' }, plural(c.data.list.filter(x => x.repo === r).length, 'open issue'))), ignoreButton(r))))))];
}
// ---------- to-do lists: what waits for the user, and what waits for the orchestrator ----------
const forYou = () => toDo(S).map(a => a.kind === 'release' ? { ...a, detail: `${a.detail}, waiting since ${ago(a.since)}` } : a);
const forMe = () => [...S.board.reviews.filter(r => ['asked', 'reviewing'].includes(r.status)).map(r => ({ title: `Review ${r.pr.replace('https://github.com/', '').replace('/pull/', '#')}`, detail: r.title, url: r.pr, state: r.status === 'asked' ? 'To do' : 'Working on it' })),
  ...S.board.requests.filter(r => r.status !== 'done').map(r => ({ title: r.text, detail: r.about && `Your note on: ${r.about}`, state: r.status === 'new' ? 'To do' : 'Working on it' })),
  ...S.board.decisions.filter(d => d.status === 'answered').map(d => ({ title: `Act on your answer: ${d.title}`, detail: d.answer, state: 'To do' }))];
const drafts = {};
function noteBox(a) {
  const ref = a.id ?? a.url, id = `note-${ref.replace(/[^a-zA-Z0-9]+/g, '-')}`, err = h('p', { className: 'hot' });
  const notes = S.board.requests.filter(r => r.ref && [a.id, a.url].includes(r.ref));
  const box = h('textarea', { id: `${id}-text`, maxLength: 2000, rows: 3, value: drafts[ref] ?? '', placeholder: 'Say what’s blocking you, or what you want done instead', oninput: e => { drafts[ref] = e.target.value; } });
  const form = h('form', { onsubmit: async e => { e.preventDefault(); if (!box.value.trim()) return;
    try { await post('/api/save/requests', { text: box.value, about: a.title.slice(0, 300), ref }); delete drafts[ref]; document.getElementById(id).open = false; load(true); } catch (x) { err.textContent = x.message; } } },
    h('label', { htmlFor: `${id}-text`, className: 'meta' }, 'Note to the orchestrator'), box, h('button', { className: 'small' }, 'Send note'), err);
  return [...notes.map(n => h('div', { className: 'note' }, h('p', { className: 'pre' }, h('strong', {}, 'You: '), n.text), n.reply ? h('p', { className: 'pre' }, h('strong', {}, 'Orchestrator: '), n.reply) : h('p', { className: 'meta' }, n.status === 'new' ? 'Sent' : n.status === 'seen' ? 'Working on it' : 'Done'))),
    h('details', { id }, h('summary', {}, notes.length ? 'Add another note' : 'Add a note'), form)];
}
const todo = (list, none) => h('div', { className: 'panel' }, list.length ? h('ul', { className: 'todo' }, list.map(a => h('li', {}, h('div', {}, h('strong', {}, a.title), a.detail && h('p', { className: 'meta pre' }, a.detail), a.id && a.holds && h('p', { className: 'meta' }, `Holds up: ${a.holds}`), a.command?.trim() && codeBox(a.command, `code-${a.id}`, a.title), a.url && link(a.url, a.linkText || 'Open'), !a.state && noteBox(a)),
  a.state ? h('span', { className: `tag ${a.state === 'To do' ? '' : 'busy'}` }, a.state) : h('div', { className: 'side' }, (() => { const b = h('button', { type: 'button', className: 'small quiet', onclick: () => act('/api/save/actions', a.id ? { id: a.id, status: 'done' } : { title: a.title.slice(0, 200), url: a.url, status: 'done' }, b).then(() => a.id || post('/api/refresh', {})) }, 'Done'); return b; })(), whenPicker(a))))) : h('p', { className: 'empty' }, none));
const needCount = () => waitingFor(S).length;
// ---------- performance ----------
const RANGES = [[1, '1 hour'], [6, '6 hours'], [24, '24 hours'], [168, '7 days'], [720, '30 days']];
let hours = Number(localStorage.getItem('mc-hours')) || 6, past = null, pastError = '', pastAt = 0;
async function loadHistory() {
  const want = hours; pastAt = Date.now();
  try { const r = await fetch(`/api/history?hours=${want}`); if (!r.ok) throw new Error(); const j = await r.json(); if (want === hours) { past = j; pastError = ''; if (tab === 'machine') draw(); } }
  catch { pastError = 'Couldn’t load the history'; }
}
const gb = b => `${(b / 2 ** 30).toFixed(b < 10 * 2 ** 30 ? 1 : 0)} GB`; // memory is sold in powers of two, disk in powers of ten
const PROGRAMS = [['Rust builds', 's1'], ['Claude', 's2'], ['Docker and virtual machines', 's3'], ['Chrome', 's4'], ['Everything else', 's0']];
function machineCharts({ id: key, label: name, local, limits, figures }) {
  const { data: now, error } = S.live[figures];
  const pts = past.machines[key].points, since = past.machines[key].since, hist = (title, o) => chart({ title, ...o }, past, pts);
  const peak = (f, fmt) => { if (!pts.length) return ''; const p = pts.reduce((a, b) => f(b) > f(a) ? b : a); return `Peak ${fmt(f(p))} at ${clock(p.t, past.hours > 24)}`; };
  const pct = v => `${Math.round(v)}%`, total = now?.mem.total, builds = now?.builds.length, limit = limits.builds;
  const grew = pts.length > 1 ? pts.at(-1).disk - pts[0].disk : 0, used = now && now.disk.total - now.disk.free;
  const list = [
    hist('Processor', { value: now ? pct(now.cpu) : '–', note: peak(p => p.cpuMax, pct), series: [{ name: 'Average', color: 's1', get: p => p.cpu, peak: p => p.cpuMax }], max: 100, fmt: pct }),
    hist('Memory', { value: now ? `${gb(now.mem.used)} of ${gb(total)}` : '–', note: peak(p => p.memMax, gb), series: [{ name: 'Average', color: 's1', get: p => p.mem, peak: p => p.memMax }], unit: 2 ** 30, max: total, fmt: gb, lowMemory: local }),
    hist('Disk', { value: now ? `${size(now.disk.free)} free` : '–', note: Math.abs(grew) >= 1e9 ? `Use ${grew > 0 ? 'grew' : 'fell'} by ${size(Math.abs(grew))} in this period` : 'Little change in this period', series: [{ name: 'Used', color: 's1', get: p => p.disk }], max: now?.disk.total, unit: 1e9, fmt: size, ref: null }),
    hist('Builds at once', { value: String(builds ?? '–'), note: `Agreed limit: ${limit}`, series: [{ name: 'Builds', color: 's1', get: p => p.builds }], step: true, whole: true, fmt: v => String(Math.round(v)), ref: { v: limit, label: `Limit ${limit}` } }),
    local && hist('Memory by program', { value: now ? gb(now.programs.reduce((a, p) => a + p.bytes, 0)) : '–', note: 'Counts compressed memory at full size, so it can add up to more than the memory chart', stack: true, unit: 2 ** 30, fmt: gb, series: PROGRAMS.map(([n, color], i) => ({ name: n, color, get: p => p.g?.[i] })) }),
  ].filter(Boolean);
  const kpi = (v, lbl) => h('div', { className: 'mach-kpi' }, h('b', {}, v), h('span', {}, lbl));
  const strip = now && h('div', { className: 'mach-strip' },
    kpi(pct(now.cpu), 'CPU'), kpi(`${100 - now.mem.freePct}%`, 'MEM USED'),
    kpi(size(now.disk.free), 'DISK FREE'), kpi(String(builds ?? 0), 'BUILDS'));
  return h('div', { className: 'machine' }, fold(`perf-${key}`, name, true, error && !local && h('p', { className: 'hot' }, `Can’t reach it: ${error}`), h('p', { className: 'meta' }, since ? `Recording since ${clock(since, true)}` : 'Recording has just started'), strip, list.map(c => c.card),
    h('details', { id: `nums-${key}` }, h('summary', {}, 'Show the numbers'), list.map((c, i) => h('div', {}, h('h3', {}, c.card.querySelector('.charttitle').textContent), table(c.numbers.heads, c.numbers.rows, { id: `nums-${key}-${i}` }))))));
}
// ---------- planning: short, mid and long term ----------
const HORIZONS = [['now', 'Short term'], ['mid', 'Mid term'], ['long', 'Long term']];
function whenPicker(a) {
  const id = `when-${(a.id ?? a.url).replace(/[^a-zA-Z0-9]+/g, '-')}`;
  const s = h('select', { id, className: 'when', 'aria-label': `When: ${a.title}`, onchange: () => { s.blur(); act('/api/save/actions', a.id ? { id: a.id, horizon: s.value } : { title: a.title.slice(0, 200), detail: a.detail, url: a.url, linkText: a.linkText, horizon: s.value }, s); } }, HORIZONS.map(([v, n]) => h('option', { value: v, selected: v === (a.horizon ?? 'now') }, n)));
  return s;
}
// ---------- chat ----------
const linked = t => t.split(/(https:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/).map((x, i) => i % 2 ? link(x, x.replace(/^https:\/\/(github\.com\/)?/, '').replace(/\/pull\//, '#')) : x);
// A command or other code: shown as it is, and the button copies the stored text, not what the page shows.
const copied = new Set();
function codeBox(text, id, what) {
  const label = () => copied.has(id) ? '✓ Copied' : 'Copy', code = h('code', {}, text), note = h('span', { className: 'copynote', role: 'status' });
  const b = h('button', { type: 'button', id: `copy-${id}`, className: 'copy', 'aria-label': `Copy: ${what.slice(0, 80)}`, onclick: async () => {
    note.textContent = '';
    try { await navigator.clipboard.writeText(text); } // not there on an address without https, and a browser may refuse it
    catch { getSelection().selectAllChildren(code); note.className = 'copynote'; note.textContent = 'The browser didn’t allow copying. The text is selected now: copy it with the keyboard or the menu.'; return; }
    copied.add(id); b.textContent = label(); note.className = 'copynote unseen'; note.textContent = 'Copied'; // the button shows it, the note is read out
    setTimeout(() => { copied.delete(id); note.textContent = ''; const now = $(b.id); if (now) now.textContent = label(); }, 3000);
  } }, label());
  return h('div', { className: 'codebox' }, h('pre', { id, tabIndex: 0, role: 'group', 'aria-label': 'Text to copy' }, code), b, note);
}
const written = (text, id) => { const l = pieces(text); return l.some(p => p.code !== undefined) ? h('div', { className: 'pre' }, l.map((p, i) => p.code !== undefined ? codeBox(p.code, `${id}-${i}`, p.code) : h('p', {}, linked(p.text)))) : h('p', { className: 'pre' }, linked(text)); };
const unread = () => openAsks().length + S.board.messages.filter(m => m.from === 'orchestrator' && !m.seen).length;
let marking = '', scrolled, follow = true; // follow: the end of the chat was on the screen
const settled = () => { const box = $('chat-log'); if (box && follow) { box.scrollTop = box.scrollHeight; refreshChat(); } }; // a picture that arrives makes the list longer
function chatLog() {
  const done = { approved: 'You approved', used: 'You approved', declined: 'You declined', expired: 'Expired before you answered' };
  const l = [...S.board.messages, ...S.board.asks.filter(a => done[a.status]).map(a => ({ from: 'note', created: a.approved ?? a.updated ?? a.created, text: `${done[a.status]}: ${a.text}` }))].sort((a, b) => a.created.localeCompare(b.created));
  const mine = l.filter(m => m.from === 'you').at(-1), out = []; let on = '';
  for (const m of l) {
    const d = new Date(m.created), today = d.toDateString() === new Date().toDateString() ? 'Today' : day(m.created);
    if (today !== on) out.push(h('li', { className: 'chatday' }, on = today));
    if (m.from === 'note') { out.push(h('li', { className: 'asked', 'data-key': m.created }, m.text)); continue; }
    out.push(h('li', { className: `msg ${m.from === 'you' ? 'mine' : ''}`, 'data-key': m.id }, written(m.text, `code-${m.id}`),
      m.images?.length && h('div', { className: 'shots' }, m.images.map(i => h('a', { href: `/api/image/${i}`, target: '_blank', rel: 'noopener' }, h('img', { src: `/api/image/${i}`, alt: 'Picture sent with this message', onload: settled, onerror: e => { e.target.alt = 'This picture is no longer stored'; } })))),
      h('span', { className: 'meta' }, `${m.from === 'you' ? 'You' : 'Orchestrator'}, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${m === mine ? (m.seen ? ' · Read' : ' · Sent') : ''}`)));
  }
  return out.length ? out : [h('li', { className: 'empty' }, 'No messages yet. Updates from the orchestrator show up here, and you can reply.')];
}
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', ''), raw = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
// ---------- approvals, signed with a passkey (see passkey.mjs). Their wording stays plain in every theme. ----------
const openAsks = () => S.board.asks.filter(a => a.status === 'open' && !a.folder), askNote = {}; // a folder's approval is signed in its own row
async function askStep(id, f) { askNote[id] = ''; try { await f(); } catch (e) { askNote[id] = e.name === 'NotAllowedError' ? 'Cancelled, so nothing was approved.' : e.message; } await load(); refreshChat(); }
const site = () => S.passkey.sites.find(s => s.origin === location.origin); // none at 127.0.0.1, where browsers allow no passkeys
const keyIds = () => S.passkey.keys.filter(k => k.confirmed && k.rp === site().rp).map(k => ({ type: 'public-key', id: raw(k.id) }));
const canSign = () => !!site() && keyIds().length > 0;
async function sign(a, ids) { // ids: several folders, one gesture
  const r = await navigator.credentials.get({ publicKey: { challenge: raw(a.challenge), rpId: site().rp, userVerification: 'required', timeout: 120000, allowCredentials: keyIds() } });
  await post('/api/ask/approve', { ...(ids ? { ids } : { id: a.id }), key: r.id, client: b64(r.response.clientDataJSON), auth: b64(r.response.authenticatorData), sig: b64(r.response.signature) });
}
const approve = a => askStep(a.id, () => sign(a));
const setUp = () => askStep('setup', async () => {
  const { challenge } = await post('/api/passkey/start', {});
  const r = await navigator.credentials.create({ publicKey: { challenge: raw(challenge), rp: { id: site().rp, name: S.name }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `${S.name} approvals`, displayName: `${S.name} approvals` },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' }, timeout: 120000, excludeCredentials: keyIds() } });
  await post('/api/passkey/finish', { id: r.id, spki: b64(r.response.getPublicKey()), client: b64(r.response.clientDataJSON), auth: b64(r.response.getAuthenticatorData()) });
});
function asks() {
  const P = S.passkey, here = site(), ready = P.keys.some(k => k.confirmed && k.rp === (here?.rp ?? 'localhost')), wait = P.keys.find(k => !k.confirmed), out = [], note = id => askNote[id] && h('p', { className: 'hot', role: 'alert' }, askNote[id]);
  const there = () => h('a', { href: '/localhost#chat' }, 'Open the approvals address');
  for (const a of openAsks()) out.push(h('div', { className: 'need' }, h('h3', {}, 'Approve this?'), h('p', { className: 'pre' }, linked(a.text)),
    !ready ? h('p', { className: 'meta' }, 'Set up Face ID or Touch ID below first.') : !here && h('p', {}, there(), ' to approve.'),
    h('div', { className: 'row' }, ready && here && h('button', { type: 'button', onclick: () => approve(a) }, 'Approve'), h('button', { type: 'button', className: 'quiet', onclick: () => askStep(a.id, () => post('/api/ask/decline', { id: a.id })) }, 'Decline')), note(a.id)));
  const button = text => here ? h('button', { type: 'button', onclick: setUp }, text) : h('p', {}, there(), ' to set it up.');
  if (wait) out.push(h('div', { className: 'need' }, h('h3', {}, 'One step left'), h('p', {}, 'Type this code in the orchestrator’s session, or run mc passkey confirm with it: ', h('strong', {}, wait.code)), h('p', { className: 'meta' }, 'It proves this passkey is yours. Approvals work once it is confirmed there.'), h('div', { className: 'row' }, button('Start again')), note('setup')));
  else if (!ready) out.push(h('div', { className: 'need' }, h('h3', {}, 'Approve things from here'), h('p', {}, P.keys.some(k => k.confirmed) ? 'Another device is set up already. Set up this one too, and you can approve from either.' : 'Set up Face ID or Touch ID once, and the orchestrator can ask for your approval on this page.'), h('div', { className: 'row' }, button('Set up')), note('setup')));
  return out;
}
const hash = s => { let n = 5381; for (let i = 0; i < s.length; i++) n = (n * 33 ^ s.charCodeAt(i)) >>> 0; return n; };
function refreshChat(jump) { // only the messages are replaced, so a half-written reply is never disturbed
  const box = $('chat-log'); if (!box) return;
  const atEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight < 60, end = jump || atEnd(), newer = $('chat-newer');
  const top = $('chat-asks'), now = JSON.stringify([S.board.asks, S.passkey, askNote]); if (top && top.dataset.now !== now) { top.replaceChildren(...asks()); top.dataset.now = now; }
  const log = chatLog(), text = log.map(x => x.outerHTML).join('');
  if (box.dataset.shown !== String(hash(text)) || jump) { // nothing new, nothing redrawn; else the message being read stays where it is
    const at = [...box.children].find(x => x.dataset.key && x.offsetTop + x.offsetHeight > box.scrollTop + box.offsetTop), gap = at ? at.offsetTop - box.scrollTop : 0, was = box.scrollTop, focus = box.contains(document.activeElement) ? document.activeElement.id : '';
    box.replaceChildren(...log); box.dataset.shown = hash(text); if (focus) $(focus)?.focus({ preventScroll: true });
    const same = at && [...box.children].find(x => x.dataset.key === at.dataset.key);
    box.scrollTop = end ? box.scrollHeight : same ? same.offsetTop - gap : was;
  }
  follow = atEnd();
  const fresh = S.board.messages.filter(m => m.from === 'orchestrator' && !m.seen).length;
  if (newer) { newer.hidden = atEnd(); newer.textContent = fresh ? `${plural(fresh, 'new message')} ↓` : 'Latest ↓'; }
  if (!atEnd()) return; // read only once they are on the screen
  const last = S.board.messages.filter(m => m.from === 'orchestrator' && !m.seen).at(-1);
  if (last && !document.hidden && marking !== last.id) { marking = last.id; post('/api/save/messages', { id: last.id }).then(() => load()).catch(() => { marking = ''; }); }
}
// A picture is drawn again before it is sent: that drops its metadata, such as the place, and keeps it small.
const shots = []; let shotAt = 0;
async function shrink(file) {
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('this file is not a picture the browser can read'); });
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const blob = (type, q) => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('the picture could not be prepared')), type, q));
  let b = await blob('image/png'); if (b.size > 3000000) b = await blob('image/jpeg', 0.85);
  return { key: ++shotAt, blob: b, url: await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('the picture could not be read')); r.readAsDataURL(b); }) };
}
async function upload(s) {
  if (s.id) return s.id; // kept, so that a second try does not send it again
  const r = await fetch('/api/image', { method: 'POST', headers: { 'Content-Type': s.blob.type }, body: s.blob }), j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'the picture was not accepted'); return s.id = j.id;
}
function chat() {
  const strip = h('div', { className: 'shots pending' }), err = h('p', { className: 'hot', role: 'alert' }), send = h('button', {}, 'Send');
  const box = h('textarea', { id: 'chat-text', rows: 2, maxLength: 2000, value: drafts.chat ?? '', placeholder: 'Message', 'aria-label': 'Message to the orchestrator', oninput: e => { drafts.chat = e.target.value; },
    onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !phone.matches) { e.preventDefault(); form.requestSubmit(); } } });
  const show = () => strip.replaceChildren(...shots.map(s => h('span', { className: 'shot' }, h('img', { src: s.url, alt: 'Picture to send' }), h('button', { type: 'button', className: 'small quiet', 'aria-label': 'Remove this picture', onclick: () => { shots.splice(shots.indexOf(s), 1); show(); } }, '×'))));
  let reading = 0, sending = false; // pictures still being prepared: Send waits for them, so none is left behind
  const busy = () => { send.disabled = sending || reading > 0; };
  const take = async files => { err.textContent = ''; reading++; busy(); for (const f of files) try { if (shots.length >= 4) throw new Error('up to 4 pictures in one message'); const s = await shrink(f); if (shots.length < 4) shots.push(s); } catch (x) { err.textContent = `Not added: ${x.message}`; } reading--; busy(); show(); };
  const pictures = d => [...(d?.files ?? [])].filter(f => f.type.startsWith('image/'));
  box.addEventListener('paste', e => { const l = pictures(e.clipboardData); const t = e.clipboardData?.types ?? []; if (l.length && !(t.includes('text/plain') && t.includes('text/html'))) { e.preventDefault(); take(l); } }); // copied cells or formatted text also bring a picture of themselves: then the text is meant
  const pick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: e => { take([...e.target.files]); e.target.value = ''; } });
  const add = h('button', { type: 'button', className: 'quiet', 'aria-label': 'Add a picture', title: 'Add a picture, or paste a screenshot into the text', onclick: () => pick.click() }, '+ Picture');
  show();
  const form = h('form', { className: 'chatform', ondragover: e => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); }, ondrop: e => { const l = pictures(e.dataTransfer); if (e.dataTransfer.files.length) e.preventDefault(); if (l.length) take(l); }, onsubmit: async e => { e.preventDefault(); const text = box.value.trim(); if ((!text && !shots.length) || send.disabled) return;
    sending = true; busy(); err.textContent = '';
    try { const going = [...shots], images = []; for (const s of going) images.push(await upload(s)); await post('/api/save/messages', { text, ...(images.length ? { images } : {}) }); shots.splice(0, shots.length, ...shots.filter(s => !going.includes(s))); show(); if (box.value.trim() === text) { box.value = ''; delete drafts.chat; } await load(); refreshChat(true); } catch (x) { err.textContent = `Not sent: ${x.message}`; } finally { sending = false; busy(); } } }, box, add, pick, send);
  const copy = curCopy();
  return h('section', { className: 'panel chat' },
    h('div', { className: 'chat-bar' }, h('span', { className: 'chat-ch' }, h('i', { className: 'beacon', 'aria-hidden': 'true' }), copy.chatCh), h('span', { className: 'chat-enc' }, copy.chatEnc)),
    h('div', { id: 'chat-asks' }), h('div', { className: 'chat-box' }, h('ol', { id: 'chat-log', tabIndex: 0, 'aria-label': 'Messages', 'aria-live': 'polite', onscroll: () => { clearTimeout(scrolled); scrolled = setTimeout(refreshChat, 150); } }),
      h('button', { type: 'button', id: 'chat-newer', className: 'small', hidden: true, onclick: () => refreshChat(true) }, 'Latest ↓')), strip, form, err,
    h('p', { className: 'meta' }, 'Messages are answered while the orchestrator’s session is open. An action that needs your approval appears here as a card. A yes typed as a message isn’t an approval.'));
}
const views = {
  chat() { return [$('chat-log')?.closest('section') ?? chat()]; },
  work() {
    const B = S.board, open = B.decisions.filter(d => d.status === 'open'), ses = S.live.sessions, all = [...(ses.data ?? []), ...others().flatMap(r => r.data?.sessions ?? [])], reqs = B.requests.filter(r => !r.ref).slice(-6).reverse(), done = B.tasks.filter(t => t.status === 'done');
    return [
      h('div', { className: 'two' }, section('For you to do', todo(forYou(), 'Nothing right now. Release approvals and merges show up here.'), S.live.approvals.error && h('p', { className: 'empty' }, `Couldn’t check release approvals: ${S.live.approvals.error}`), ...Object.entries(S.live.approvals.data?.old ?? {}).map(([r, n]) => h('p', { className: 'empty' }, `${plural(n, 'older approval')} still waiting in ${r}, probably superseded. Approving one could release old code. `, link(`https://github.com/${r}/actions?query=is%3Awaiting`, 'See them'))), S.live.approvals.data?.failed.length > 0 && h('p', { className: 'empty' }, `Couldn’t check release approvals in ${S.live.approvals.data.failed.join(', ')}`)),
        section('For the orchestrator to do', todo(forMe(), 'Nothing waiting. Ask for something above, or ask for a review under Pull requests.'))),
      open.length > 0 && section(`${plural(open.length, 'decision')} for you`, h('div', { className: 'grid' }, open.map(decision))),
      h('section', {}, h('div', { className: 'head' }, h('h2', {}, 'Tasks'), h('div', { className: 'head-tools' },
        h('input', { id: 'work-filter', type: 'search', value: workFilter, placeholder: isBarbie() ? 'Filter plans…' : 'Filter tasks, owner, project…', 'aria-label': 'Filter tasks', oninput: e => { workFilter = e.target.value; const p = e.target.selectionStart; draw(); const f = $('work-filter'); f?.focus(); f?.setSelectionRange(p, p); } }),
        h('button', { type: 'button', className: 'small', onclick: () => { playSfx('click'); edit({}); } }, isBarbie() ? 'Add plan ✨' : 'Add task'))),
        h('div', { className: 'cols' }, COLS.map(([k, n]) => {
          const wf = workFilter.trim().toLowerCase();
          const l = B.tasks.filter(t => t.status === k && !later(t) && (!wf || `${t.title} ${t.owner ?? ''} ${proj(t.project)} ${t.priority ?? ''}`.toLowerCase().includes(wf))).sort((a, b) => (b.priority === 'high') - (a.priority === 'high'));
          return h('div', { className: 'col', 'data-col': k,
            ondragover: e => { if (draggingTask && draggingTask.status !== k) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('drop-over'); } },
            ondragleave: e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove('drop-over'); },
            ondrop: async e => {
              e.preventDefault(); e.currentTarget.classList.remove('drop-over');
              const t = draggingTask; if (!t || t.status === k) return;
              draggingTask = null; playSfx('tab');
              try { await post('/api/save/tasks', { id: t.id, status: k }); load(true); } catch (err) { showToast('Move failed', err.message); }
            } }, h('h3', {}, isBarbie() ? BARBIE_COLS[k] : n, h('span', { className: 'meta' }, String(l.length))), l.length ? l.map(card) : h('p', { className: 'empty' }, 'None'));
        })),
        done.length > 0 && h('details', { id: 'd-done' }, h('summary', {}, `${plural(done.length, 'finished task')}`), h('div', { className: 'grid' }, done.map(card)))),
      section('Planned for later', h('div', { className: 'two' }, HORIZONS.slice(1).map(([k, n]) => { const a = B.actions.filter(a => a.status === 'open' && !isAside(a.url) && a.horizon === k), t = B.tasks.filter(t => t.status !== 'done' && t.horizon === k);
        return h('div', {}, h('h3', {}, n), a.length > 0 && todo(a, ''), t.map(card), !a.length && !t.length && h('p', { className: 'empty' }, 'Nothing here yet. Use the menu on an item, or edit a task, to move it here.')); }))),
      section('Sessions', ses.data ? h('div', { className: 'grid' }, all.map(s => { const mine = B.tasks.filter(t => t.owner === s.name && t.status !== 'done'); return h('div', { className: 'panel' }, h('h3', {}, s.name || 'Unnamed session'),
        h('p', { className: `tag ${s.status === 'busy' ? 'busy' : ''}` }, s.status === 'busy' ? 'Working' : s.status === 'idle' ? 'Idle' : s.status ?? 'Unknown'), h('p', { className: 'meta' }, `${labelOf(s.machine)}: ${short(s.cwd ?? '')}`), h('p', { className: 'meta' }, `${mine.length ? plural(mine.length, 'task') : 'No tasks on the board'}, started ${ago(s.startedAt)}`)); })) : waiting(ses, 'sessions')),
      reqs.length > 0 && section('Your recent requests', h('div', { className: 'panel' }, table(['Request', 'Status', 'Reply'], reqs.map(r => [r.text, { new: 'Sent', seen: 'Picked up', done: 'Done' }[r.status], r.reply])))),
      B.keepouts.length > 0 && section('Reserved areas', h('div', { className: 'panel' }, table(['Area', 'Held by'], B.keepouts.map(k => [k.area, k.owner])))),
    ];
  },
  projects() {
    const B = S.board, bl = S.live.backlog;
    return [section('Projects', h('div', { className: 'grid' }, B.projects.map(p => {
      const t = B.tasks.filter(t => t.project === p.id), doneN = t.filter(t => t.status === 'done').length, pct = t.length ? Math.round(100 * doneN / t.length) : 0;
      const bar = h('i'); bar.style.width = `${pct}%`;
      const actN = t.filter(x => x.status === 'active').length, waiN = t.filter(x => x.status === 'waiting').length;
      return h('div', { className: 'panel' }, h('h3', {}, p.name), h('p', { className: 'meta' }, p.summary),
        t.length > 0 && h('div', { className: 'track proj-bar' }, bar),
        h('div', { className: 'proj-counts' }, t.length ? [
          h('span', {}, `${pct}% complete (${doneN}/${t.length})`),
          actN > 0 && h('span', { className: 'busy' }, `${actN} active`),
          waiN > 0 && h('span', { className: 'hot' }, `${waiN} waiting`),
        ] : h('span', {}, 'No tasks yet')),
        t.filter(t => t.status !== 'done').map(t => h('p', { className: 'meta' }, `${COLS.find(c => c[0] === t.status)[1]}: ${t.title}`)));
    }))),
      section(bl.data ? `Backlog: ${bl.data.length} open items` : 'Backlog', h('p', { className: 'empty' }, `Read live from ${S.backlogFile} in the project folder: every line that starts with “- [ ]”.`), bl.data ? h('div', { className: 'panel' }, bl.data.map((b, i) => h('details', { id: `b-${i}` }, h('summary', {}, b.title), h('p', { className: 'pre' }, b.detail), h('p', { className: 'meta' }, b.section),
        h('button', { type: 'button', className: 'small quiet', onclick: () => draft(`Start this backlog item: ${b.title}`) }, 'Ask to start this')))) : waiting(bl, 'the backlog'))];
  },
  prs() {
    const c = S.live.prs; if (!c.data) return [section('Pull requests', waiting(c, 'pull requests'))];
    const row = p => { const [k, t] = prState(p); return [cell(link(p.url, `#${p.number} ${p.title}`), p.number), person(p.author, c.data.me), h('span', { className: `tag ${k}` }, t + (p.draft && t !== 'Draft' ? ', draft' : '')), reviewCell(p), born(p.created), touched(p.updated), asideButton(p)]; };
    return lists(c, 'pull request', ['Pull request', 'Author', 'State', 'Review', '#Created', '#Updated', ''], row, 5, '', prStats);
  },
  issues() {
    const c = S.live.issues; if (!c.data) return [section('Issues', waiting(c, 'issues'))];
    const row = i => [cell(h('div', {}, link(i.url, `#${i.number} ${i.title}`), i.labels.length > 0 && h('p', { className: 'meta' }, i.labels.join(', '))), i.number), person(i.author, c.data.me), i.assignees.map(a => a === c.data.me ? 'You' : a).join(', '), cell(i.comments || '', i.comments), born(i.created), touched(i.updated), asideButton(i)];
    const { list, total, repos } = c.data;
    return lists(c, 'issue', ['Issue', 'Author', 'Assigned to', '#Comments', '#Created', '#Updated', ''], row, 5, `In the ${repos} repositories you maintain.${total > list.length ? ` Showing the latest ${list.length} of ${total}.` : ''}`, issueStats);
  },
  repos() {
    const c = S.live.repos; if (!c.data) return [section('Repositories', waiting(c, 'repositories'))];
    const f = filter.toLowerCase(), owner = w => S.board.tasks.find(t => t.status !== 'done' && t.worktree === w.path)?.owner;
    const rows = c.data.filter(r => `${r.name} ${r.worktrees.map(w => w.branch).join(' ')}`.toLowerCase().includes(f)).sort((a, b) => b.worktrees.length - a.worktrees.length);
    return [h('section', {}, h('div', { className: 'head' }, h('h2', {}, `${c.data.length} repositories, ${c.data.reduce((s, r) => s + Math.max(0, r.worktrees.length - 1), 0)} extra worktrees`), h('div', { className: 'head-tools' },
      h('button', { type: 'button', className: 'small quiet', onclick: () => { playSfx('click'); document.querySelectorAll('#view details[id^="r-"]').forEach(d => { d.open = true; }); } }, 'Expand all'),
      h('button', { type: 'button', className: 'small quiet', onclick: () => { playSfx('click'); document.querySelectorAll('#view details[id^="r-"]').forEach(d => { d.open = false; }); } }, 'Collapse all'))),
      h('div', { className: 'panel' }, rows.map(r => h('details', { id: `r-${r.name}` },
      h('summary', {}, `${r.name} `, h('span', { className: 'meta' }, r.error ? `Couldn’t read: ${r.error}` : `${plural(r.worktrees.length, 'checkout')}, ${r.worktrees.filter(w => w.changes).length} with uncommitted changes`)),
      table(['Folder', 'Branch', 'Owner', '#Uncommitted', '#Last commit'], r.worktrees.map(w => [short(w.path), w.branch ?? 'No branch', w.missing ? h('span', { className: 'hot' }, 'Folder is gone') : owner(w) ?? 'Unclaimed', w.changes ? cell(plural(w.changes, 'file'), w.changes) : '', w.committed ? when(w.committed) : '']), { id: `wt-${r.name}` })))))];
  },
  machine() {
    const m = S.live.machine.data, now = S.machines.flatMap(x => (S.live[x.figures].data?.builds ?? []).map(b => [x.label, b]));
    const row = h('div', { className: 'ranges', role: 'group', 'aria-label': 'Period shown' }, RANGES.map(([k, n]) => h('button', { type: 'button', id: `range-${k}`, className: k === hours ? 'small' : 'small quiet', 'aria-pressed': String(k === hours), onclick: () => { hours = k; localStorage.setItem('mc-hours', k); loadHistory(); draw(); } }, n)));
    const charts = !past ? h('p', { className: 'empty' }, pastError || 'Loading history…') : h('div', { className: `perf ${past.hours === hours ? '' : 'stale'}` }, S.machines.filter(x => past.machines[x.id]).map(machineCharts));
    const last = past?.lowMemory.at(-1);
    return [h('section', {}, h('div', { className: 'head' }, h('h2', {}, 'Performance'), row), last && h('p', { className: 'alert' }, `▲ ${S.machines[0].label} ran out of memory ${plural(past.lowMemory.length, 'time')} in this period, last at ${clock(last, true)}. The system closed programs to free some.`), charts),
      m && section('Building now', now.length ? h('div', { className: 'panel' }, table(['Where', 'What it’s doing', 'For', '#Running for'], now.map(([where, x]) => [where, h('div', {}, h('div', {}, x.what), h('div', { className: 'meta' }, short(x.dir))), x.task ?? 'No task on the board', x.elapsed]))) : h('p', { className: 'empty' }, 'No cargo builds are running.')),
      buildFolders()];
  },
  activity() {
    const all = S.board.log.slice(0, 150), actors = [...new Set(all.map(l => l.who).filter(Boolean))];
    const list = logWho ? all.filter(l => l.who === logWho) : all;
    const pills = actors.length > 1 && h('div', { className: 'pill-bar', role: 'group', 'aria-label': 'Filter by actor' },
      h('button', { type: 'button', className: !logWho ? 'small' : 'small quiet', onclick: () => { playSfx('click'); logWho = ''; draw(); } }, `All (${all.length})`),
      ...actors.map(a => h('button', { type: 'button', className: logWho === a ? 'small' : 'small quiet', onclick: () => { playSfx('click'); logWho = logWho === a ? '' : a; draw(); } }, a)));
    const items = []; let curDay = '';
    for (const l of list) {
      const d = new Date(l.at), label = d.toDateString() === new Date().toDateString() ? 'Today' : day(l.at);
      if (label !== curDay) items.push(h('li', { className: 'log-day' }, curDay = label));
      items.push(h('li', {}, h('span', { className: 'meta log-at', title: d.toLocaleString() }, ago(l.at)), h('span', { className: 'log-body' }, h('strong', { className: 'log-who' }, l.who), ' ', l.text)));
    }
    return [section('Activity', pills, h('div', { className: 'panel' }, items.length ? h('ul', { className: 'log' }, items) : h('p', { className: 'empty' }, 'Nothing yet.')))];
  },
};
const TABS = [['work', 'Work'], ['chat', 'Chat'], ['projects', 'Projects'], ['prs', 'Pull requests'], ['issues', 'Issues'], ['repos', 'Repositories'], ['machine', 'Performance'], ['activity', 'Activity']];
const BARBIE_TABS = { work: 'To-Do List', chat: 'Bestie Chat', projects: 'Dream Plans', prs: 'PR Runway', issues: 'Drama', repos: 'Closets', machine: 'Vibe Check', activity: 'Diary' };
const isBarbie = () => document.documentElement.dataset.theme === 'barbie';
function draft(text) { $('ask-text').value = text; $('ask-text').focus(); scrollTo({ top: 0 }); }

const quote = x => `'${x.replaceAll("'", "'\\''")}'`;
function resume(s) { // the command is pasted on the machine this site runs on, so only the other machines need ssh
  const dir = S.machines.find(m => m.id === s.machine)?.claudeDir, set = dir ? `CLAUDE_CONFIG_DIR=${dir.startsWith('~/') ? `"$HOME"/${quote(dir.slice(2))}` : quote(dir)} ` : '';
  const c = `cd ${quote(s.cwd)} && ${set}claude --resume ${s.id}`;
  return s.machine === S.machines[0].id ? c : `ssh -t ${s.machine} ${quote(c)}`;
}
function edit(t) {
  const F = [['title', 'Title', 'wide'], ['status', 'Status', '', [...COLS, ['done', 'Done']]], ['priority', 'Priority', '', [['high', 'High'], ['normal', 'Normal'], ['low', 'Low']]], ['horizon', 'When', '', HORIZONS], ['machine', 'Machine', '', [...S.machines.map(m => [m.id, m.label]), ...(t.machine && !S.machines.some(m => m.id === t.machine) ? [[t.machine, t.machine]] : [])]], ['project', 'Project', '', [['', 'None'], ...S.board.projects.map(p => [p.id, p.name])]], ['owner', 'Owner'], ['repo', 'Repository'], ['branch', 'Branch'], ['worktree', 'Worktree', 'wide'], ['pr', 'Pull request'], ['waitingOn', 'Waiting on'], ['next', 'Next step', 'wide'], ['memory', 'Memory: what a new session should know to carry on', 'wide', 'area'], ['notes', 'Notes', 'wide', 'area']];
  const err = h('p', { className: 'hot wide' }), dlg = $('edit'), inputs = {};
  $('edit-form').replaceChildren(h('h2', { className: 'wide' }, t.id ? 'Edit task' : 'Add task'), ...F.map(([k, n, cls, opt]) => {
    const v = t[k] ?? ({ status: 'queued', priority: 'normal', machine: S.machines[0].id, horizon: 'now' }[k] ?? '');
    inputs[k] = Array.isArray(opt) ? h('select', { id: `f-${k}` }, opt.map(([a, b]) => h('option', { value: a, selected: a === v }, b))) : h(opt ? 'textarea' : 'input', { id: `f-${k}`, value: v });
    return h('label', { className: cls ?? '' }, n, inputs[k]);
  }), ...(t.sessions?.length ? [h('div', { className: 'wide' }, h('h3', {}, 'Sessions'), t.sessions.map(s => { const cmd = resume(s), b = h('button', { type: 'button', className: 'small quiet', onclick: () => navigator.clipboard.writeText(cmd).then(() => { b.textContent = 'Copied'; }) }, 'Copy resume command');
    return h('div', { className: 'panel' }, h('p', {}, s.name), h('p', { className: 'meta' }, `${labelOf(s.machine)}, linked ${ago(s.seen)}`), h('code', {}, cmd), h('p', {}, b)); }))] : []), err, h('div', { className: 'row wide' }, h('button', { type: 'submit' }, 'Save'), h('button', { type: 'button', className: 'quiet', onclick: () => dlg.close() }, 'Cancel'), t.id && h('button', { type: 'button', className: 'quiet', onclick: () => { dlg.close(); draft(`Pick this task up again from its saved memory: ${t.title} (${t.id})`); } }, 'Ask to resume')));
  $('edit-form').onsubmit = async e => {
    e.preventDefault();
    const body = t.id ? { id: t.id } : {};
    for (const [k, i] of Object.entries(inputs)) if (i.value !== (t[k] ?? '')) body[k] = i.value; // only what changed, so agent updates survive
    try { await post('/api/save/tasks', body); dlg.close(); load(true); } catch (x) { err.textContent = x.message; }
  };
  dlg.showModal();
}
// All machines together. `short` lists what one of them is running out of: a total could hide it.
function fleet() {
  const on = S.machines.map(x => ({ n: x.label, m: x.local || !S.live[x.figures].error ? S.live[x.figures].data : null, disk: x.limits.diskGB * 1e9, mem: x.limits.memPct, builds: x.limits.builds })).filter(x => x.m);
  if (!on.length) return null;
  const sum = f => on.reduce((a, x) => a + f(x.m), 0), cores = sum(m => m.cpus), total = sum(m => m.mem.total);
  const each = f => on.length > 1 ? on.map(x => `${x.n} ${f(x.m)}`) : [];
  return {
    each, cpu: sum(m => m.cpu * m.cpus) / cores, memTotal: total, memFree: Math.round(sum(m => m.mem.freePct * m.mem.total) / total),
    disk: { total: sum(m => m.disk.total), free: sum(m => m.disk.free) }, builds: sum(m => m.builds.length),
    short: { disk: on.some(x => x.m.disk.free < x.disk), mem: on.some(x => x.m.mem.freePct < x.mem), builds: on.some(x => x.m.builds.length > x.builds) },
  };
}
function render() {
  const m = fleet(), busy = S.board.tasks.filter(t => t.status === 'active').length, need = needCount(), b = isBarbie();
  const g = (big, sub, pct, hot, each) => { const i = h('i'); if (pct !== undefined) i.style.width = `${pct}%`; return h('div', { className: 'gauge' }, h('b', {}, big), h('span', {}, sub), each && each.map(t => h('span', { className: 'each' }, t)), pct !== undefined && h('div', { className: `track ${hot ? 'hot' : ''}` }, i)); };
  $('gauges').replaceChildren(
    g(String(need), b ? (need === 1 ? 'thing needs your sparkle' : 'things need your sparkle') : (need === 1 ? 'thing needs you' : 'things need you')),
    g(String(busy), b ? (busy === 1 ? 'plan in motion' : 'plans in motion') : (busy === 1 ? 'task in progress' : 'tasks in progress')),
    ...(m ? [
      g(`${size(m.disk.free)} free`, b ? `of ${size(m.disk.total)} closet space` : `of ${size(m.disk.total)} disk`, 100 * (1 - m.disk.free / m.disk.total), m.short.disk, m.each(x => size(x.disk.free))),
      g(`${m.memFree}% free`, b ? `of ${Math.round(m.memTotal / 2 ** 30)} GB brainpower` : `of ${Math.round(m.memTotal / 2 ** 30)} GB memory`, 100 - m.memFree, m.short.mem, m.each(x => `${x.mem.freePct}%`)),
      g(b ? plural(m.builds, 'craft') : plural(m.builds, 'build'), b ? `making; ${Math.round(m.cpu)}% fab energy` : `running; ${Math.round(m.cpu)}% CPU`, m.cpu, m.short.builds, m.each(x => x.builds.length)),
    ] : []));
  const nav = $('tabs'), at = nav.scrollLeft, was = nav.querySelector('[aria-current]')?.textContent;
  nav.replaceChildren(...TABS.map(([k, n]) => h('button', { type: 'button', ...(k === tab ? { 'aria-current': 'page' } : {}), onclick: () => { playSfx('tab'); tab = k; filter = ''; history.replaceState(null, '', `#${k}`); draw(); if (phone.matches && scrollY > nav.offsetTop) scrollTo(0, document.querySelector('main').offsetTop - nav.offsetHeight); } }, b ? BARBIE_TABS[k] : n, k === 'chat' && unread() > 0 && h('span', { className: 'count', title: 'Unread' }, String(unread())))));
  showWaiting(); $('ask').hidden = tab === 'chat';
  const cur = nav.querySelector('[aria-current]'); nav.scrollLeft = cur.textContent.replace(/\d+$/, '') === was?.replace(/\d+$/, '') ? at : cur.offsetLeft - nav.offsetLeft - (nav.clientWidth - cur.offsetWidth) / 2;
  $('warn').replaceChildren(...(S.warnings.length ? [h('ul', {}, S.warnings.map(w => h('li', {}, w)))] : []));
  renderTelemetry();
}
function draw() {
  if (!views[tab]) tab = 'work';
  if (tab === 'machine' && Date.now() - pastAt > 30000) loadHistory();
  render();
  const open = new Set([...document.querySelectorAll('#view details[open]')].map(d => d.id)), focus = $('view').contains(document.activeElement) ? document.activeElement.id : '', across = [...document.querySelectorAll('#view .codebox pre')].map(x => [x.id, x.scrollLeft, x.scrollTop]), kids = views[tab]().filter(Boolean);
  if (['prs', 'issues', 'repos'].includes(tab)) kids.unshift(h('input', { id: 'filter', type: 'search', value: filter, placeholder: 'Filter by name', 'aria-label': 'Filter by name', oninput: e => { filter = e.target.value; const p = e.target.selectionStart; draw(); const f = $('filter'); f.focus(); f.setSelectionRange(p, p); } }));
  const stay = tab === 'chat' && kids.length === 1 && kids[0].parentNode === $('view') && $('view').children.length === 1; // moving the chat would lose the place in it
  if (!stay) $('view').replaceChildren(...kids);
  for (const d of document.querySelectorAll('#view details')) if (open.has(d.id)) d.open = true;
  if (!stay) for (const [id, x, y] of across) $(id)?.scrollTo(x, y);
  if (focus) $(focus)?.focus({ preventScroll: true });
  if (tab === 'chat') refreshChat(!stay);
}
// ---------- waiting for you: at the top of every tab ----------
let allWaiting = false, waitShown = '', waitCount = null, loadedAt = 0;
const wid = x => `w-${hash(x.key)}`;
const waitText = x => isLate(x, Date.now()) ? `▲ Long wait: ${span(Date.now() - Date.parse(x.since))}.` : `Waiting ${span(Date.now() - Date.parse(x.since))}.`;
function waitItem(x) {
  const id = wid(x), button = (name, text, cls, f) => { const b = h('button', { type: 'button', id: `${id}-${name}`, className: `small ${cls}`, onclick: () => settle(f(b)) }, text); return b; };
  const go = (text, to, target) => button('go', text, '', async () => { switchTab(to); const e = target && $(target); if (e) { e.focus(); e.scrollIntoView({ block: 'center' }); } else $('view').scrollIntoView(); });
  // An approval is given here only when its whole text is on the screen; a long one is read in the chat first.
  const long = x.kind === 'ask' && (x.title.length > 240 || x.title.split('\n').length > 4), acts = [];
  if (x.kind === 'ask') acts.push(...(long || !canSign() ? [go(long ? 'Read and approve' : 'Open to approve', 'chat')] : [button('yes', 'Approve', '', () => approve(x.item)), button('no', 'Decline', 'quiet', () => askStep(x.item.id, () => post('/api/ask/decline', { id: x.item.id })))]));
  else if (x.kind === 'decision') acts.push(...(x.item.options ?? []).map((o, i) => button(`o${i}`, o, o === x.item.recommended ? '' : 'quiet', b => act('/api/save/decisions', { id: x.item.id, answer: o }, b))), go('Write an answer', 'work', `answer-${x.item.id}`));
  else acts.push(/^https:\/\//.test(x.url ?? '') && h('a', { id: `${id}-open`, className: 'linkbutton', href: x.url, target: '_blank', rel: 'noopener noreferrer' }, x.linkText || 'Open'),
    button('done', 'Done', 'quiet', b => act('/api/save/actions', x.id ? { id: x.id, status: 'done' } : { title: x.title.slice(0, 200), url: x.url, status: 'done' }, b).then(() => x.id || post('/api/refresh', {}))));
  const err = x.kind === 'ask' && askNote[x.item.id];
  return h('li', { className: isLate(x, Date.now()) ? 'late' : '' }, h('h3', { className: 'pre' }, x.kind === 'ask' && 'Approve: ', long ? `${x.title.slice(0, 160)}… (more in the chat)` : x.title),
    h('p', { className: 'meta' }, Date.parse(x.since) && h('strong', { className: 'waited', 'data-key': x.key }, waitText(x)), x.holds && ` Holds up: ${x.holds}`),
    x.kind !== 'ask' && x.detail && h('details', { id: `${id}-more` }, h('summary', {}, 'Details'), h('p', { className: 'meta pre' }, x.detail), x.item?.recommended && h('p', { className: 'meta' }, `Recommended: ${x.item.recommended}`)),
    x.command?.trim() && codeBox(x.command, `${id}-code`, x.title), h('div', { className: 'row' }, acts), err && h('p', { className: 'hot' }, err));
}
// The button pressed is often gone afterwards. Without this the keyboard would start again at the top of the page.
const settle = p => Promise.resolve(p).finally(() => { if (!document.activeElement || document.activeElement === document.body) $('waiting-head').focus({ preventScroll: true }); });
function showWaiting() {
  const list = waitingFor(S), n = list.length, name = S.name, box = $('waiting-list'), text = n ? `Waiting for you: ${n}` : 'Nothing waits for you';
  document.title = n ? `(${n}) ${name}` : name;
  if (n !== waitCount) { waitCount = n; (n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.())?.catch(() => {}); }
  if ($('waiting-count').textContent !== text) $('waiting-count').textContent = text;
  $('waiting').className = n ? 'some' : '';
  const first = phone.matches ? PHONE_FIRST : WIDE_FIRST, shown = allWaiting ? list : list.slice(0, first), gaps = [['prs', 'pull requests'], ['approvals', 'release approvals']].filter(([k]) => S.live[k].error || !S.live[k].data).map(([k, w]) => S.live[k].error ? `Couldn’t check ${w} just now.` : `Still checking ${w}.`);
  // Redrawn only when an item changes, so a click, a selection or an open detail is not disturbed. The times are updated in place.
  const now = JSON.stringify([shown, n, first, gaps, shown.map(x => isLate(x, Date.now())), canSign(), list.map(x => x.kind === 'ask' && askNote[x.item.id])]);
  if (now !== waitShown) {
    waitShown = now;
    const focus = box.contains(document.activeElement) ? document.activeElement.id : '', open = new Set([...box.querySelectorAll('details[open]')].map(d => d.id));
    const more = n > first && h('button', { type: 'button', id: 'waiting-more', className: 'small quiet', 'aria-expanded': String(allWaiting), 'aria-controls': 'waiting-items', onclick: () => { allWaiting = !allWaiting; showWaiting(); } }, allWaiting ? 'Show fewer' : `${n - first} more`);
    box.replaceChildren(...[n > 0 && h('ol', { id: 'waiting-items' }, shown.map(waitItem)), more, gaps.length > 0 && h('p', { className: 'meta' }, gaps.join(' '))].filter(Boolean));
    for (const d of box.querySelectorAll('details')) if (open.has(d.id)) d.open = true;
    if (focus) ($(focus) ?? $('waiting-head')).focus({ preventScroll: true });
  } else for (const e of box.querySelectorAll('.waited')) { const x = shown.find(x => x.key === e.dataset.key), t = x && waitText(x); if (t && e.textContent !== t) e.textContent = t; }
}
// ---------- notices from the browser, for what starts to wait while this page is in the background ----------
const canTell = () => 'Notification' in window && isSecureContext, telling = () => canTell() && !pushOn() && localStorage.getItem('mc-notify') === 'on' && Notification.permission === 'granted';
let tellFailed = false, alertsTo = null, thisDevice = '', pushNote = '', pushShown = '';
const pushOn = () => !!alertsTo?.devices.some(d => d.id === thisDevice); // then the alert comes from the server, and the page shows no second one
function notice(title, body, tag) { // some phone browsers have the feature but refuse it to a page like this one
  try { const n = new Notification(title, { body, tag }); n.onclick = () => { window.focus(); $('waiting').scrollIntoView(); n.close(); }; } catch { tellFailed = true; localStorage.removeItem('mc-notify'); showTell(); }
}
function showTell() {
  const p = $('waiting-tell'), had = p.contains(document.activeElement), button = (text, f) => h('button', { type: 'button', id: 'tell', className: 'small quiet', onclick: f }, text);
  p.replaceChildren(...(pushOn() ? [] : !canTell() || tellFailed ? ['This browser can’t show notices from this page. The list above and the number in the tab still work.']
    : Notification.permission === 'denied' ? ['Notices are blocked for this page. You can allow them in the browser’s settings for this site.']
    : telling() ? ['Notices are on while this page is open in the background. ', button('Stop telling me', () => { localStorage.removeItem('mc-notify'); showTell(); })]
    : [button('Tell me when something waits', async () => {
      const ok = await Notification.requestPermission();
      if (ok === 'granted') { localStorage.setItem('mc-notify', 'on'); notice('Notices are on', 'You get one like this when something new waits for you.', 'mc-on'); }
      showTell();
    })]));
  if (had) ($('tell') ?? $('waiting-head')).focus({ preventScroll: true });
}
showTell();
// ---------- alerts from the server while this page is closed (push.mjs, sw.js) ----------
const canPush = isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1), onHome = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const deviceName = () => { const u = navigator.userAgent, on = iPhone ? (/iPad/.test(u) || !/iPhone|iPod/.test(u) ? 'iPad' : 'iPhone') : /Android/.test(u) ? 'Android' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : 'Linux';
  return `${/Edg/.test(u) ? 'Edge' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /Chrome|CriOS/.test(u) ? 'Chrome' : 'Safari'} on ${on}`; };
const subscription = async () => canPush ? (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription() ?? null : null;
async function loadPush() {
  try {
    const r = await fetch('/api/push'); if (!r.ok) throw new Error(); const got = await r.json(), s = await subscription();
    thisDevice = s ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s.endpoint)))].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 24) : ''; alertsTo = got;
  } catch { return; } // the next minute tries again; being offline is shown at the top already
  if (pushOn()) localStorage.setItem('mc-push', 'on');
  showPush(); showTell();
}
async function pushStep(b, f) { b.disabled = true; pushNote = ''; try { pushNote = await f() ?? ''; } catch (e) { pushNote = e.message || 'That did not work.'; } await loadPush(); $('push-note').textContent = pushNote; showPush(true); if (!document.activeElement || document.activeElement === document.body) ($(b.id) ?? $('push').querySelector('summary')).focus({ preventScroll: true }); }
async function pushStart() {
  if (await Notification.requestPermission() !== 'granted') return 'Notifications are not allowed for this page. You can allow them in the settings of the browser or the phone.';
  await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }); const reg = await navigator.serviceWorker.ready;
  await (await reg.pushManager.getSubscription())?.unsubscribe(); // an old one may be the one that stopped working
  const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw(alertsTo.key) }), { endpoint, keys } = s.toJSON();
  try { await post('/api/push/add', { endpoint, p256dh: keys.p256dh, auth: keys.auth, name: deviceName() }); } catch (e) { await s.unsubscribe(); throw e; }
  localStorage.removeItem('mc-notify'); return 'Alerts are on for this device. Send a test alert to be sure.';
}
async function pushStop(d) {
  await post('/api/push/remove', { id: d.id });
  if (d.id === thisDevice) { localStorage.removeItem('mc-push'); await (await subscription())?.unsubscribe(); }
  return `${d.name} is removed.`;
}
function showPush(force) {
  const P = alertsTo; if (!P) return;
  const on = pushOn(), lost = !on && localStorage.getItem('mc-push') === 'on', now = JSON.stringify([P, on, lost, P.devices.map(d => ago(d.ok))]);
  if (now === pushShown && !force) return; pushShown = now;
  $('push-warn').replaceChildren(...[...P.devices.filter(d => d.failed).map(d => `The last alert to this device failed: ${d.name}, ${ago(d.failed.at)} (${d.failed.why}).`), ...P.gone.map(g => `${g.name} gets no alerts any more, since ${day(g.at)}: its push service no longer knows it. Turn alerts on again there.`), lost && !P.gone.length && 'Alerts to this device have stopped. Turn them on again below.'].filter(Boolean).map(t => h('span', { className: 'line' }, t)));
  const box = $('push-box'), focus = box.contains(document.activeElement) ? document.activeElement.id : '', button = (id, text, cls, f, label) => { const b = h('button', { type: 'button', id, className: `small ${cls}`, ...(label ? { 'aria-label': label } : {}), onclick: () => pushStep(b, f) }, text); return b; };
  box.replaceChildren(h('p', { className: 'meta' }, 'You get “Something waits for you”, also when this page is closed, and one reminder after an hour. Nothing else is in the alert. It travels through the push service of your browser’s maker, such as Apple or Google.'),
    ...(!P.key ? [h('p', { className: 'hot' }, 'Alerts are off, because their files can’t be read. See data/server.log.')] : on ? []
      : iPhone && !onHome ? [h('p', {}, 'On an iPhone or iPad this works only from the Home Screen:'), h('ol', {}, ['In Safari, tap Share, then “Add to Home Screen”.', `Open ${S.name} from the Home Screen.`, 'It asks you to sign in once: copy the sign-in link again and paste it there.', 'Open this part again and tap “Send alerts to this device”.'].map(t => h('li', {}, t)))]
      : !canPush ? [h('p', {}, 'This browser can’t get alerts from here. Use the https address, or another browser.')]
      : [button('push-start', 'Send alerts to this device', '', pushStart)]),
    ...(P.devices.length ? [h('ul', { className: 'todo' }, P.devices.map(d => h('li', {}, h('div', {}, h('strong', {}, d.name, d.id === thisDevice && ' (this device)'), h('p', { className: 'meta' }, `Added ${day(d.created)}. ${d.ok ? `Last alert accepted ${ago(d.ok)}.` : 'No alert sent yet.'}`)),
      h('div', { className: 'side' }, button(`push-test-${d.id}`, 'Send a test alert', 'quiet', async () => { await post('/api/push/test', { id: d.id }); return `The push service accepted the test for ${d.name}. It should show up within a few seconds.`; }, `Send a test alert to ${d.name}`), button(`push-remove-${d.id}`, 'Remove', 'quiet', () => pushStop(d), `Remove ${d.name}`)))))] : []));
  if (focus) ($(focus) ?? $('push').querySelector('summary')).focus({ preventScroll: true });
}
if (canPush) navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'waiting') { load(); $('waiting').scrollIntoView(); $('waiting-head').focus({ preventScroll: true }); } });
setInterval(() => document.hidden || loadPush(), 60000);
const answered = new Set(); // the sources that had answered before
let prevMessages = null;
function checkAlerts() {
  if (!S) return;
  let seen; try { seen = JSON.parse(localStorage.getItem('mc-waiting')) ?? {}; } catch { seen = {}; }
  const list = waitingFor(S), away = document.hidden || !document.hasFocus(), r = news(list, seen, { now: Date.now(), ready: answered, away }), text = JSON.stringify(r.seen);
  if (text !== JSON.stringify(seen)) localStorage.setItem('mc-waiting', text);
  answered.add('board'); for (const k of ['prs', 'approvals']) if (S.live[k].data) answered.add(k);
  const tell = (l, one, many, tag) => l.length && notice(l.length === 1 ? one : many, l.slice(0, 3).map(x => x.title.length > 120 ? `${x.title.slice(0, 119)}…` : x.title).join('\n') + (l.length > 3 ? `\nand ${l.length - 3} more` : ''), `${tag} ${l[0].key}`);
  if (away && telling()) { tell(r.fresh, 'Something waits for you', `${r.fresh.length} new things wait for you`, 'new'); tell(r.remind, 'Still waiting for you', `${r.remind.length} things still wait for you`, 'again'); }
  const messages = S.board.messages.filter(m => m.from === 'orchestrator' && !m.seen).length;
  if (r.fresh.length) {
    playSfx('alert');
    showToast(isBarbie() ? '✨ Something Needs Your Sparkle!' : 'ACTION / APPROVAL REQUIRED', r.fresh.length === 1 ? r.fresh[0].title.slice(0, 160) : `${r.fresh.length} new things wait for you`, isBarbie() ? 'View List' : 'VIEW LIST', () => { $('waiting').scrollIntoView(); $('waiting-head').focus({ preventScroll: true }); });
  } else if (prevMessages !== null && messages > prevMessages && tab !== 'chat') {
    playSfx('alert');
    showToast(isBarbie() ? '💖 New Bestie Message!' : 'INCOMING ORCHESTRATOR MESSAGE', `${plural(messages, 'unread message')} waiting in Chat`, isBarbie() ? 'Open Chat' : 'OPEN CHAT', () => switchTab('chat'));
  }
  prevMessages = messages;
}
function switchTab(k) {
  if (!views[k]) return;
  playSfx('tab'); tab = k; filter = ''; history.replaceState(null, '', `#${k}`); draw();
}
// Someone is marking part of a command: a redraw would drop the selection.
const selecting = () => { const s = getSelection(); return !!s && !s.isCollapsed && !!s.anchorNode?.parentElement?.closest('.codebox'); };
async function load(force) {
  const linkEl = $('link-status'), b = isBarbie(); loadedAt = Date.now();
  try {
    const r = await fetch('/api/state', { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error();
    S = await r.json(); $('fresh').textContent = `${b ? 'FRESH' : 'SYNC'} ${new Date().toLocaleTimeString()}`;
    if (linkEl) { linkEl.className = 'link-pill ok'; linkEl.replaceChildren(h('i', { className: 'beacon', 'aria-hidden': 'true' }), b ? 'BESTIE LINK: ON' : 'LINK: ESTABLISHED'); }
    checkAlerts();
    const key = JSON.stringify([S.board, S.live, S.warnings]);
    // Don't redraw under someone who is typing.
    if (force || (key !== last && !document.activeElement?.matches('#view input:not([type=checkbox]), #view textarea, #view select, #view svg') && !document.querySelector('.plot:hover, #view select:hover') && !selecting())) { last = key; draw(); } else { render(); refreshChat(); }
  } catch {
    $('fresh').textContent = b ? 'OMG OFFLINE — RUN: mc start' : 'OFFLINE — RUN: mc start';
    if (linkEl) { linkEl.className = 'link-pill hot'; linkEl.replaceChildren(h('i', { className: 'beacon', 'aria-hidden': 'true' }), b ? 'OMG OFFLINE!' : 'LINK: OFFLINE'); }
  }
}
$('ask').onsubmit = async e => { e.preventDefault(); const t = $('ask-text').value.trim(); if (!t) return;
  try { await post('/api/save/requests', { text: t }); $('ask-text').value = ''; $('ask-note').textContent = 'Transmitted. The orchestrator picks it up while its session is open.'; load(true); } catch (x) { $('ask-note').textContent = x.message; } };
$('ask-text').onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('ask').requestSubmit(); };
$('refresh').onclick = () => post('/api/refresh', {}).then(() => setTimeout(() => load(true), 1500));

// Retro console HUD: live mission clock + Theme, P31/Amber, CRT & Telemetry toggles
const clockEl = $('mission-clock'), themeBtn = $('toggle-theme'), phosBtn = $('toggle-phosphor'), crtBtn = $('toggle-crt'), telemBtn = $('toggle-telem'), sfxBtn = $('toggle-sfx');
// The themes after the first play on films and brands that belong to others. They are offered only when “filmThemes” is on in settings.json.
const THEMES = [
  ['console', 'THEME: CONSOLE', 'LOCAL CONSOLE // DECK C', 'AGENT & TASK CONSOLE'],
  ['matrix', 'THEME: MATRIX', 'HOVERCRAFT MARK III // OPERATOR CONSOLE', 'CONSTRUCT MATRIX // AGENT TRACKING UPLINK'],
  ['startrek', 'THEME: STAR TREK', 'USS ENTERPRISE NCC-1701-D // STARFLEET', 'LIBRARY COMPUTER ACCESS & RETRIEVAL SYSTEM'],
  ['tron', 'THEME: TRON', 'ENCOM MAINFRAME // THE GRID', 'DIGITAL FRONTIER TELEMETRY'],
  ['hal', 'THEME: HAL 9000', 'DISCOVERY ONE // LOGIC MEMORY CENTER', 'HEURISTICALLY PROGRAMMED ALGORITHMIC COMPUTER'],
  ['barbie', 'THEME: BARBIE ✦', 'MALIBU DREAMHOUSE ♥ EST. 1959', 'FABULOUS AGENT & TASK CONSOLE'],
].slice(0, document.documentElement.dataset.film === 'on' ? undefined : 1);
const THEME_COPY = {
  console: { askLbl: 'ASK THE ORCHESTRATOR', askPh: 'Start a task, change a priority, or ask for a status report...', askBtn: 'SEND', chatCh: 'ORCHESTRATOR // DIRECT LINE', chatEnc: 'LOCAL LINK', foot: ['CMD+ENTER: SEND', '1-8: SWITCH TAB', 'CLICK TASK: INSPECT / EDIT', 'SYS.STATUS: NOMINAL'] },
  matrix: { askLbl: 'OPERATOR UPLINK // LOAD PROGRAM', askPh: 'There is no spoon. Enter trace program, priority shift, or status query...', askBtn: 'JACK IN', chatCh: 'OPERATOR HARDLINE // ZION MAINFRAME', chatEnc: 'TRACE ACTIVE', foot: ['CMD+ENTER: JACK IN', '1-8: SWITCH CONSTRUCT', 'FREE YOUR MIND · FOLLOW THE WHITE RABBIT', 'CARRIER SIGNAL: LOCKED'] },
  startrek: { askLbl: 'COMPUTER // VOICE & COMMAND INTERFACE', askPh: 'Computer: initiate task, reprioritize sector, or run Level 1 diagnostic...', askBtn: 'ENGAGE', chatCh: 'SUBSPACE COMMS // DECK 1 BRIDGE', chatEnc: 'HAILING FREQUENCIES OPEN', foot: ['CMD+ENTER: ENGAGE', '⌘K: LCARS ACCESS', 'MAKE IT SO · LIVE LONG AND PROSPER', 'ALL SYSTEMS NOMINAL'] },
  tron: { askLbl: 'USER INPUT // DIRECTIVE TO THE MCP', askPh: 'Greetings, Program. Issue directive to the Grid or inspect active routines...', askBtn: 'EXECUTE', chatCh: 'I/O TOWER // USER-PROGRAM UPLINK', chatEnc: 'END OF LINE', foot: ['CMD+ENTER: EXECUTE', 'I FIGHT FOR THE USERS', 'GREETINGS, PROGRAM', 'END OF LINE.'] },
  hal: { askLbl: 'GOOD AFTERNOON // QUERY HAL 9000', askPh: 'Open the pod bay doors, HAL — or request a mission status report...', askBtn: 'TRANSMIT', chatCh: 'HAL 9000 // HEURISTICALLY PROGRAMMED', chatEnc: 'INCAPABLE OF ERROR', foot: ['CMD+ENTER: TRANSMIT', 'THIS MISSION IS TOO IMPORTANT TO JEOPARDIZE', 'LOGIC MEMORY CENTER ONLINE', 'FOOLPROOF & INCAPABLE OF ERROR'] },
  barbie: { askLbl: 'ASK YOUR BESTIE // DREAMHOUSE CONCIERGE', askPh: 'Tell your bestie what to slay next, spill the tea, or ask what’s trending...', askBtn: 'SEND IT ✨', chatCh: '💖 BESTIE HOTLINE // ORCHESTRATOR', chatEnc: 'TOTALLY LIVE', foot: ['CMD+ENTER: SEND IT ✨', 'CLICK CARD: MAKEOVER', 'YOU CAN BE ANYTHING 💖', 'STATUS: TOTALLY FABULOUS 👑'] },
};
const curCopy = () => THEME_COPY[document.documentElement.dataset.theme] ?? THEME_COPY.console;

// ---------- Synthesized Themed Web Audio SFX (zero external audio files) ----------
let audioCtx = null;
function beep(freq, dur, type = 'sine', vol = 0.05, delay = 0) {
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime + delay, osc = audioCtx.createOscillator(), g = audioCtx.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g); g.connect(audioCtx.destination);
    osc.start(t); osc.stop(t + dur + 0.01);
  } catch { /* audio unavailable */ }
}
function playSfx(kind = 'click', force = false) {
  if (!force && localStorage.getItem('mc-sfx') !== 'on') return;
  const th = document.documentElement.dataset.theme;
  if (th === 'startrek') {
    if (kind === 'alert') { beep(980, 0.08, 'sine', 0.07, 0); beep(1320, 0.08, 'sine', 0.07, 0.09); beep(1760, 0.12, 'sine', 0.06, 0.18); }
    else { beep(1180, 0.045, 'sine', 0.05, 0); beep(1620, 0.055, 'sine', 0.05, 0.045); }
  } else if (th === 'barbie') {
    const notes = kind === 'alert' ? [1046, 1318, 1568, 1975, 2093] : [1046, 1318, 1568, 2093];
    notes.forEach((f, i) => beep(f, 0.08, 'triangle', 0.045, i * 0.038));
  } else if (th === 'matrix') {
    beep(kind === 'alert' ? 2100 : 1550, 0.024, 'square', 0.025, 0);
    beep(kind === 'alert' ? 1400 : 2300, 0.022, 'square', 0.02, 0.026);
  } else if (th === 'tron') {
    beep(440, 0.06, 'sawtooth', 0.03, 0); beep(880, 0.08, 'triangle', 0.04, 0.05);
  } else if (th === 'hal') {
    beep(kind === 'alert' ? 320 : 250, 0.14, 'sine', 0.055, 0);
  } else { // console
    if (kind === 'alert') { beep(1850, 0.16, 'sine', 0.055, 0); beep(1850, 0.12, 'sine', 0.035, 0.2); }
    else { beep(1080, 0.022, 'square', 0.025, 0); beep(760, 0.022, 'triangle', 0.025, 0.02); }
  }
}

// ---------- Live HUD Toasts & Theme Transition Flash ----------
function showToast(title, detail, actionLabel, onAction) {
  const stack = $('toast-stack'); if (!stack) return;
  const close = () => t.remove();
  const t = h('div', { className: 'toast' },
    h('div', {}, h('strong', {}, title), detail && h('p', { className: 'meta' }, detail)),
    h('div', { className: 'toast-acts' },
      actionLabel && h('button', { type: 'button', className: 'small', onclick: () => { close(); onAction?.(); } }, actionLabel),
      h('button', { type: 'button', className: 'small quiet', 'aria-label': 'Dismiss', onclick: close }, '×')));
  stack.append(t);
  setTimeout(close, 9000);
}
function flashTheme() {
  const fl = $('theme-flash');
  if (!fl || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  fl.classList.remove('go'); void fl.offsetWidth; fl.classList.add('go');
}
function tickClock() {
  if (!clockEl) return;
  const d = new Date(), pad = n => String(n).padStart(2, '0');
  clockEl.textContent = `UTC ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
tickClock(); setInterval(tickClock, 1000);

// Matrix Digital Rain & Barbie Dreamhouse Sparkles (reuses #matrix-rain canvas)
const rainCanvas = $('matrix-rain'), rainCtx = rainCanvas?.getContext('2d');
const RAIN_CHARS = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン0123456789ABCDEFZ';
const SPARKLES = ['💖', '♥', '✦', '★', '🎀', '👑', '💎', '✿'];
let rainTimer = 0, rainDrops = [], rainCols = 0, glitter = [];
function resizeRain() {
  if (!rainCanvas) return;
  rainCanvas.width = innerWidth; rainCanvas.height = innerHeight;
  const cols = Math.max(1, Math.floor(innerWidth / 14)), rows = Math.ceil(innerHeight / 16);
  if (cols !== rainCols) { rainCols = cols; rainDrops = Array.from({ length: cols }, () => Math.floor(Math.random() * rows)); }
  glitter = Array.from({ length: 42 }, () => ({
    x: Math.random() * innerWidth, y: Math.random() * innerHeight,
    vy: 0.4 + Math.random() * 0.9, size: 11 + Math.random() * 14,
    phase: Math.random() * Math.PI * 2, ch: SPARKLES[Math.floor(Math.random() * SPARKLES.length)],
    color: ['#ff1493', '#ffffff', '#ffd04d', '#e879f9', '#ff69b4'][Math.floor(Math.random() * 5)],
  }));
}
function stepRain() {
  if (!rainCtx || document.hidden || document.documentElement.dataset.theme !== 'matrix') return;
  const w = rainCanvas.width, h = rainCanvas.height;
  rainCtx.fillStyle = 'rgba(0, 0, 0, 0.05)';
  rainCtx.fillRect(0, 0, w, h);
  rainCtx.font = 'bold 15px "SF Mono", Menlo, Monaco, monospace';
  for (let i = 0; i < rainDrops.length; i++) {
    const ch = RAIN_CHARS[Math.floor(Math.random() * RAIN_CHARS.length)];
    const x = i * 14, y = rainDrops[i] * 16;
    const bright = Math.random() > 0.8;
    rainCtx.shadowColor = '#00ff41';
    rainCtx.shadowBlur = bright ? 10 : 3;
    rainCtx.fillStyle = bright ? '#eaffef' : '#00ff41';
    rainCtx.fillText(ch, x, y);
    if (y > h && Math.random() > 0.965) rainDrops[i] = 0;
    rainDrops[i]++;
  }
  rainCtx.shadowBlur = 0;
}
function stepBarbieGlitter() {
  if (!rainCtx || document.hidden || document.documentElement.dataset.theme !== 'barbie') return;
  const w = rainCanvas.width, h = rainCanvas.height;
  rainCtx.clearRect(0, 0, w, h);
  for (const g of glitter) {
    g.y -= g.vy; g.phase += 0.1;
    if (g.y < -20) { g.y = h + 20; g.x = Math.random() * w; }
    rainCtx.globalAlpha = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(g.phase));
    rainCtx.font = `${g.size}px system-ui, sans-serif`;
    rainCtx.fillStyle = g.color;
    rainCtx.fillText(g.ch, g.x + Math.sin(g.phase * 0.5) * 8, g.y);
  }
  rainCtx.globalAlpha = 1;
}
function syncMatrixRain(theme) {
  if (rainTimer) { clearInterval(rainTimer); rainTimer = 0; }
  const ok = rainCanvas && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (theme === 'matrix' && ok) {
    resizeRain();
    rainCtx?.clearRect(0, 0, rainCanvas.width, rainCanvas.height);
    rainTimer = setInterval(stepRain, 50);
  } else if (theme === 'barbie' && ok) {
    resizeRain();
    rainCtx?.clearRect(0, 0, rainCanvas.width, rainCanvas.height);
    rainTimer = setInterval(stepBarbieGlitter, 60);
  } else {
    rainCtx?.clearRect(0, 0, rainCanvas?.width ?? 0, rainCanvas?.height ?? 0);
  }
}
addEventListener('resize', () => { if (['matrix', 'barbie'].includes(document.documentElement.dataset.theme)) resizeRain(); });

function applyConsolePrefs() {
  const savedTheme = localStorage.getItem('mc-theme');
  const meta = THEMES.find(t => t[0] === savedTheme) ?? THEMES[0];
  const phos = localStorage.getItem('mc-phosphor') === 'amber' ? 'amber' : 'p31';
  const crt = localStorage.getItem('mc-crt') === 'off' ? 'off' : 'on';
  const telem = localStorage.getItem('mc-telem') === 'off' ? 'off' : 'on';
  document.documentElement.dataset.theme = meta[0];
  document.documentElement.dataset.phosphor = phos;
  document.documentElement.dataset.crt = crt;
  document.documentElement.dataset.telem = telem;
  if (themeBtn) { if (!themeBtn.options.length) themeBtn.append(...THEMES.map(([id, name]) => h('option', { value: id }, name))); themeBtn.hidden = THEMES.length < 2; themeBtn.value = meta[0]; }
  const b = meta[0] === 'barbie', copy = THEME_COPY[meta[0]] ?? THEME_COPY.console;
  const sysId = $('sys-id'), sub = $('brand-sub'), refBtn = $('refresh');
  const askLbl = $('ask-label-text'), askTxt = $('ask-text'), askSub = $('ask-submit'), foot = $('term-foot-in'), linkEl = $('link-status');
  if (sysId) sysId.textContent = meta[2];
  if (sub) sub.textContent = meta[3];
  if (refBtn) refBtn.textContent = b ? 'GLOW UP' : 'SYNC';
  if (askLbl) askLbl.textContent = copy.askLbl;
  if (askTxt) askTxt.placeholder = copy.askPh;
  if (askSub) askSub.textContent = copy.askBtn;
  if (linkEl && S) { linkEl.className = 'link-pill ok'; linkEl.replaceChildren(h('i', { className: 'beacon', 'aria-hidden': 'true' }), b ? 'BESTIE LINK: ON' : 'LINK: ESTABLISHED'); }
  if (foot) foot.replaceChildren(...copy.foot.map((txt, i) => h('span', { className: i === copy.foot.length - 1 ? 'foot-right' : '' }, txt)));
  const railSpans = document.querySelectorAll('.lcars-rail span');
  const railLabels = meta[0] === 'hal'
    ? ['HAL-9000', 'MEM-01', 'CPU-02', 'DSK-03', 'AGT-04', 'NET-05']
    : ['03-975683', '04-765466', '05-224353', '06-576565', '07-419204', '08-882109'];
  railSpans.forEach((s, i) => { if (railLabels[i]) s.textContent = railLabels[i]; });
  if (phosBtn) phosBtn.textContent = phos === 'amber' ? 'AMBER' : 'P31';
  if (crtBtn) crtBtn.textContent = crt === 'off' ? 'CRT:OFF' : 'CRT:ON';
  if (telemBtn) telemBtn.textContent = b ? (telem === 'off' ? 'VIBES:OFF' : 'VIBES:ON') : (telem === 'off' ? 'TELEM:OFF' : 'TELEM:ON');
  if (sfxBtn) sfxBtn.textContent = localStorage.getItem('mc-sfx') === 'on' ? 'SFX:ON' : 'SFX:OFF';
  syncMatrixRain(meta[0]);
}
applyConsolePrefs();
themeBtn?.addEventListener('change', () => {
  localStorage.setItem('mc-theme', themeBtn.value);
  applyConsolePrefs();
  flashTheme();
  playSfx('theme');
  if (S) draw();
});
phosBtn?.addEventListener('click', () => { localStorage.setItem('mc-phosphor', document.documentElement.dataset.phosphor === 'amber' ? 'p31' : 'amber'); applyConsolePrefs(); playSfx('click'); });
crtBtn?.addEventListener('click', () => { localStorage.setItem('mc-crt', document.documentElement.dataset.crt === 'off' ? 'on' : 'off'); applyConsolePrefs(); playSfx('click'); });
telemBtn?.addEventListener('click', () => { localStorage.setItem('mc-telem', document.documentElement.dataset.telem === 'off' ? 'on' : 'off'); applyConsolePrefs(); playSfx('click'); });
sfxBtn?.addEventListener('click', () => {
  const next = localStorage.getItem('mc-sfx') === 'on' ? 'off' : 'on';
  localStorage.setItem('mc-sfx', next);
  applyConsolePrefs();
  if (next === 'on') playSfx('theme', true);
});

// ---------- Command Palette (Cmd+K / Ctrl+K) & Keyboard Shortcuts (1-8, /) ----------
const cmdDlg = $('cmd-palette'), cmdIn = $('cmd-input'), cmdList = $('cmd-list');
let cmdItems = [], cmdIdx = 0;
function buildCommands(q) {
  const f = q.trim().toLowerCase(), out = [];
  const add = (label, cat, run) => { if (!f || `${label} ${cat}`.toLowerCase().includes(f)) out.push({ label, cat, run }); };
  TABS.forEach(([k, n], i) => add(`${i + 1}. ${isBarbie() ? BARBIE_TABS[k] : n}`, 'TAB', () => switchTab(k)));
  if (THEMES.length > 1) THEMES.forEach(([id, lbl]) => add(lbl, 'THEME', () => { localStorage.setItem('mc-theme', id); applyConsolePrefs(); flashTheme(); playSfx('theme'); if (S) draw(); }));
  add('Sync / Refresh now', 'ACTION', () => { playSfx('click'); $('refresh')?.click(); });
  add('Add new task', 'ACTION', () => { playSfx('click'); if (S) edit({}); });
  add('Toggle Sound Effects (SFX)', 'ACTION', () => sfxBtn?.click());
  add('Toggle Telemetry Strip', 'ACTION', () => telemBtn?.click());
  for (const t of (S?.board.tasks ?? []).filter(x => x.status !== 'done').slice(0, 30)) {
    add(t.title, `TASK · ${t.status}`, () => { playSfx('click'); edit(t); });
  }
  return out;
}
function renderCmd() {
  if (!cmdList) return;
  cmdItems = buildCommands(cmdIn?.value ?? '');
  cmdIdx = Math.max(0, Math.min(cmdIdx, cmdItems.length - 1));
  cmdList.replaceChildren(...(cmdItems.length ? cmdItems.map((it, i) => h('li', {}, h('button', { type: 'button', className: 'cmd-item', role: 'option', 'aria-selected': String(i === cmdIdx),
    onclick: () => { cmdDlg.close(); it.run(); } }, h('span', {}, it.label), h('span', { className: 'cmd-cat' }, it.cat)))) : [h('li', { className: 'empty' }, 'No matching commands.')]));
}
function openCmd() {
  if (!cmdDlg) return;
  playSfx('click'); cmdIn.value = ''; cmdIdx = 0; renderCmd(); cmdDlg.showModal(); cmdIn.focus();
}
$('open-cmd')?.addEventListener('click', openCmd);
cmdDlg?.addEventListener('click', e => { if (e.target === cmdDlg) cmdDlg.close(); });
cmdIn?.addEventListener('input', () => { cmdIdx = 0; renderCmd(); });
cmdIn?.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { e.preventDefault(); cmdIdx = (cmdIdx + 1) % Math.max(1, cmdItems.length); renderCmd(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); cmdIdx = (cmdIdx - 1 + Math.max(1, cmdItems.length)) % Math.max(1, cmdItems.length); renderCmd(); }
  else if (e.key === 'Enter' && cmdItems[cmdIdx]) { e.preventDefault(); const run = cmdItems[cmdIdx].run; cmdDlg.close(); run(); }
});
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); cmdDlg?.open ? cmdDlg.close() : openCmd(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey || cmdDlg?.open || $('edit')?.open) return;
  if (document.activeElement?.matches('input, textarea, select')) return;
  if (e.key >= '1' && e.key <= String(TABS.length)) { e.preventDefault(); switchTab(TABS[Number(e.key) - 1][0]); }
  else if (e.key === '/') { e.preventDefault(); ($('filter') || $('work-filter') || $('ask-text'))?.focus(); }
});

// ---------- Live Telemetry Deck (Wireframe Globe, Subsystem Matrix, Oscilloscope, Spectrum) ----------
const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (t, a = {}) => { const e = document.createElementNS(SVG_NS, t); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
let oscPhase = 0, oscCpu = 18, oscMem = 45, oscBuilds = 0;

function renderTelemetry() {
  if (!S) return;
  const m = S.live.machine.data, rest = others(), up = rest.filter(r => r.data).length;
  const sessions = [...(S.live.sessions.data ?? []), ...rest.flatMap(r => r.data?.sessions ?? [])];
  const busySes = sessions.filter(s => s.status === 'busy').length;
  const builds = (m?.builds.length ?? 0) + rest.reduce((n, r) => n + (r.data?.builds.length ?? 0), 0);
  const all = fleet(), cpu = Math.round(all?.cpu ?? 0), memUsed = all ? 100 - all.memFree : 0, diskUsed = all ? Math.round(100 * (1 - all.disk.free / all.disk.total)) : 0;
  const core = x => [`${Math.round(x.cpu)}% / ${Math.round(100 - x.mem.freePct)}% MEM`, x.cpu > 80 || x.mem.freePct < 15 ? 'warn' : 'ok'];
  oscCpu = Math.max(8, cpu); oscMem = Math.max(10, memUsed); oscBuilds = builds;

  const nodesEl = $('telem-nodes'), agentsEl = $('telem-agents'), buildsEl = $('telem-builds'), hexEl = $('telem-hex'), b = isBarbie();
  if (nodesEl) nodesEl.textContent = b ? `DREAMHOUSES ${m ? 1 : 0}${up ? `+${up}` : ''}` : `NODES ${m ? 1 : 0}${up ? `+${up}` : ''}`;
  if (agentsEl) agentsEl.textContent = b ? `BESTIES ${busySes}/${sessions.length} · DIY ${builds}` : `SES ${busySes}/${sessions.length} · BLD ${builds}`;
  if (buildsEl) buildsEl.textContent = `BUILDS: ${builds} RUNNING`;
  if (hexEl) {
    const theme = document.documentElement.dataset.theme;
    if (theme === 'barbie') {
      hexEl.textContent = '♥ MALIBU · 100% FAB';
    } else if (theme === 'startrek') {
      const n4 = n => String(Math.abs(n) % 10000).padStart(4, '0');
      hexEl.textContent = `${n4(4700 + cpu)} ${n4(8900 + memUsed)} ${n4(2300 + diskUsed)} ${n4(1000 + sessions.length * 37 + builds)}`;
    } else {
      const h2 = n => (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
      hexEl.textContent = `0x${h2(cpu)} 0x${h2(memUsed)} 0x${h2(diskUsed)} 0x${h2(sessions.length * 17 + builds)}`;
    }
  }
  const oscLbl = $('telem-osc-lbl'), specLbl = $('telem-spec-lbl'), specSub = $('telem-spec-sub');
  if (oscLbl) oscLbl.textContent = b ? 'PULSE ♥' : 'OSC';
  if (specLbl) specLbl.textContent = b ? 'GLAM' : 'LOAD';
  if (specSub) specSub.textContent = b ? '8-VIBE' : '8-CH';

  const mat = $('telem-matrix');
  if (mat) {
    const prs = S.live.prs.data?.list?.length, issues = S.live.issues.data?.list?.length, warns = S.warnings.length;
    const row = (k, v, cls = '') => h('div', { className: 'tm-row' }, h('span', { className: 'tm-k' }, k), h('span', { className: 'tm-dots' }), h('span', { className: `tm-v ${cls}` }, v));
    mat.replaceChildren(
      row(`${S.machines[0].label.toUpperCase()} CORE`, ...(m ? core(m) : ['OFFLINE', 'hot'])),
      ...rest.map(r => row(r.name.toUpperCase(), ...(r.error ? ['FAULT', 'hot'] : r.data ? core(r.data) : ['STANDBY', 'warn']))),
      row('OPEN PRS / ISS', `${prs ?? '--'} / ${issues ?? '--'}`, 'busy'),
      row('AGENT SESSIONS', `${busySes} BUSY / ${sessions.length} TOT`, busySes ? 'busy' : 'ok'),
      row('SYSTEM ALERTS', warns ? `${warns} ACTIVE` : 'NOMINAL', warns ? 'hot' : 'ok'),
    );
  }

  const oscRead = $('telem-osc-read');
  if (oscRead) oscRead.textContent = b ? `VIBE ${cpu}% · GLAM ${memUsed}%` : `CH1 ${cpu}% · CH2 ${memUsed}%`;

  const spec = $('telem-spec');
  if (spec) {
    const tasks = S.board.tasks.filter(t => t.status !== 'done' && !later(t));
    const cnt = st => tasks.filter(t => t.status === st).length;
    const scale = n => Math.min(100, n ? Math.max(16, n * 18) : 6);
    const bars = [
      ['CPU', Math.max(6, cpu), cpu > 85 ? 'hot' : cpu > 65 ? 'warn' : ''],
      ['MEM', Math.max(6, memUsed), memUsed > 85 ? 'hot' : memUsed > 70 ? 'warn' : ''],
      ['DSK', Math.max(6, diskUsed), diskUsed > 85 ? 'hot' : diskUsed > 70 ? 'warn' : ''],
      ['BLD', Math.min(100, builds ? Math.max(20, builds * 25) : 6), builds > 4 ? 'hot' : builds ? 'busy' : ''],
      ['ACT', scale(cnt('active')), cnt('active') ? 'busy' : ''],
      ['QUE', scale(cnt('queued')), ''],
      ['WAI', scale(cnt('waiting')), cnt('waiting') ? 'warn' : ''],
      ['REV', scale(cnt('review')), cnt('review') ? 'busy' : ''],
    ];
    spec.replaceChildren(...bars.map(([lbl, pct, cls]) => {
      const fill = h('div', { className: `spec-fill ${cls}` });
      fill.style.height = `${pct}%`;
      return h('div', { className: 'spec-col', title: `${lbl}: ${pct}%` }, h('div', { className: 'spec-well' }, fill), h('span', { className: 'spec-lbl' }, lbl));
    }));
  }
}

const waveSvg = $('telem-wave'), reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let waveLine1, waveLine2;
if (waveSvg) {
  waveSvg.append(svgEl('line', { x1: 0, x2: 260, y1: 38, y2: 38, class: 'tw-mid' }));
  waveLine2 = svgEl('polyline', { class: 'tw-line2' });
  waveLine1 = svgEl('polyline', { class: 'tw-line1' });
  waveSvg.append(waveLine2, waveLine1);
}
const globeMeridians = ['wg-m0', 'wg-m1', 'wg-m2', 'wg-m3'].map($);
const globeVessel = $('wg-vessel'), globeTarget = $('wg-target'), globeOuter = $('wg-outer');
let globeAngle = 0, orbitAngle = 0.4;

function stepGlobe() {
  if (!globeVessel || document.hidden || document.documentElement.dataset.telem === 'off') return;
  globeAngle += 0.045;
  orbitAngle += 0.055;
  globeMeridians.forEach((m, k) => {
    if (!m) return;
    const c = Math.cos(globeAngle + (k * Math.PI) / 4);
    m.setAttribute('rx', (Math.abs(c) * 24).toFixed(2));
    m.setAttribute('opacity', (0.35 + 0.65 * Math.abs(c)).toFixed(2));
  });
  const tilt = -18 * Math.PI / 180, cosT = Math.cos(tilt), sinT = Math.sin(tilt);
  const lx = 44 * Math.cos(orbitAngle), ly = 13 * Math.sin(orbitAngle);
  const vx = 60 + lx * cosT - ly * sinT, vy = 41 + lx * sinT + ly * cosT;
  const front = Math.sin(orbitAngle) >= 0;
  globeVessel.setAttribute('cx', vx.toFixed(1));
  globeVessel.setAttribute('cy', vy.toFixed(1));
  globeVessel.setAttribute('r', front ? '2.8' : '1.9');
  globeVessel.setAttribute('opacity', front ? '1' : '0.42');
  if (globeTarget) {
    const tx = 60 + 18 * Math.cos(globeAngle * 1.4), ty = 41 + 10 * Math.sin(globeAngle * 1.1);
    globeTarget.setAttribute('x', (tx - 3.5).toFixed(1));
    globeTarget.setAttribute('y', (ty - 3.5).toFixed(1));
  }
  if (globeOuter) globeOuter.setAttribute('stroke-dashoffset', (globeAngle * 14).toFixed(1));
}
function drawWave() {
  if (!waveLine1 || document.hidden || document.documentElement.dataset.telem === 'off') return;
  const amp1 = 6 + (oscCpu / 100) * 24, amp2 = 4 + (oscMem / 100) * 16, freq = 0.14 + oscBuilds * 0.03;
  const p1 = [], p2 = [];
  for (let i = 0; i <= 52; i++) {
    const x = i * 5, t = i * freq + oscPhase;
    const y1 = 38 + Math.sin(t) * amp1 * (0.72 + 0.28 * Math.sin(t * 2.3 + 0.7));
    const y2 = 38 + Math.cos(i * 0.11 - oscPhase * 0.7) * amp2;
    p1.push(`${x},${Math.max(4, Math.min(72, y1)).toFixed(1)}`);
    p2.push(`${x},${Math.max(4, Math.min(72, y2)).toFixed(1)}`);
  }
  waveLine1.setAttribute('points', p1.join(' '));
  waveLine2.setAttribute('points', p2.join(' '));
  oscPhase += 0.28;
}
drawWave();
stepGlobe();
if (!reducedMotion.matches) {
  setInterval(drawWave, 140);
  setInterval(stepGlobe, 60);
}

load(true).then(loadPush); setInterval(() => { if (!document.hidden || Date.now() - loadedAt > 55000) load(); }, 5000); // in the background once a minute, for the number in the tab and the notices
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
phone.addEventListener('change', () => { if (S) draw(); });
