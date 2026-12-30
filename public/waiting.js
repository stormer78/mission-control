// What waits for the user, worked out from the page's state. No page elements here, so `node --test` can run it.
export const HOUR = 3600000, PHONE_FIRST = 2, WIDE_FIRST = 5;
export const later = x => ['mid', 'long'].includes(x.horizon);
export const prState = p => p.mergeable === 'CONFLICTING' ? ['hot', 'Has conflicts'] : ['FAILURE', 'ERROR'].includes(p.checks) ? ['hot', 'Checks failing'] : ['PENDING', 'EXPECTED'].includes(p.checks) ? ['busy', 'Checks running'] : p.review === 'CHANGES_REQUESTED' ? ['hot', 'Changes requested'] : p.draft ? ['', 'Draft'] : p.review === 'APPROVED' ? ['ok', 'Approved'] : p.review === 'REVIEW_REQUIRED' ? ['', 'Needs review'] : p.checks === 'SUCCESS' ? ['ok', 'Checks pass'] : ['', 'Open'];
export const reviewIn = (board, p) => { const r = board.reviews.find(r => r.pr === p.url); return r && { ...r, stale: ['ok', 'changes'].includes(r.status) && r.head !== p.head }; };
export const asideIn = (board, url) => url && board.aside.find(a => a.url === url || url.startsWith(a.url + '/'));
const taskOf = (B, id) => { const t = id && B.tasks.find(t => t.id === id && t.status !== 'done'); return t ? `The task “${t.title}”` : ''; };
// Links to different pages of one pull request or workflow run are the same place.
const place = url => url?.match(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|actions\/runs)\/\d+(?![\w-])/)?.[0].toLowerCase() ?? url;

/** Things to do outside this page: release approvals, actions and pull requests that are OK to merge. */
export function toDo({ board: B, live }) {
  const open = B.actions.filter(a => a.status === 'open' && !asideIn(B, a.url)), urls = new Set(open.map(a => place(a.url)).filter(Boolean));
  // Done on a reminder hides it until something newer happens, such as another review.
  const ticked = (url, since) => B.actions.some(a => a.status === 'done' && place(a.url) === place(url) && a.updated > (since ?? ''));
  const runs = new Map(); // one run can wait in several environments; one page approves them all
  for (const a of live.approvals.data?.list ?? []) if (!urls.has(place(a.url)) && !ticked(a.url, a.since)) runs.set(place(a.url), [...(runs.get(place(a.url)) ?? []), a]);
  const same = new Set(), once = a => { const k = JSON.stringify([a.title, a.url, a.detail, a.command]); return !same.has(k) && same.add(k); };
  return [
    ...[...runs].map(([k, l]) => ({ key: `release ${k}`, kind: 'release', source: 'approvals', since: l.map(a => a.since).sort()[0], title: `Approve ${l.map(a => `“${a.environment}”`).join(' and ')} for ${l[0].title}`,
      detail: l[0].repo, holds: `The workflow “${l[0].name}” in ${l[0].repo}`, url: l[0].url, linkText: 'Open the approval' })),
    ...open.filter(a => !later(a) && once(a)).map(a => ({ ...a, key: `action ${a.id}`, kind: 'action', source: 'board', since: a.since ?? a.created, holds: a.holds || taskOf(B, a.task) })),
    ...(live.prs.data?.list ?? []).filter(p => { const r = reviewIn(B, p); return r?.status === 'ok' && !r.stale && !asideIn(B, p.url) && !urls.has(place(p.url)) && !ticked(p.url, r.updated) && !['Has conflicts', 'Checks failing', 'Checks running'].includes(prState(p)[1]); })
      .map(p => { const r = reviewIn(B, p), needs = p.review === 'REVIEW_REQUIRED'; return { key: `pr ${p.url}`, kind: 'pr', source: 'prs', since: r.updated,
        title: needs ? `Get #${p.number} approved: ${p.title}` : p.canMerge ? `Merge #${p.number}: ${p.title}` : `Ask a maintainer to merge #${p.number}: ${p.title}`,
        detail: `${p.repo}. I reviewed it and it’s OK to merge${needs ? ', but GitHub needs an approval from someone else first' : p.canMerge ? '' : ', but your account can’t merge there'}${p.draft ? '. Mark it ready for review first' : ''}. ${r.summary ?? ''}`,
        holds: taskOf(B, B.tasks.find(t => t.status !== 'done' && t.pr && place(t.pr) === place(p.url))?.id) || `The change in ${p.repo}`, url: p.url, linkText: 'Open the pull request' }; }),
  ];
}
/** Everything that waits for the user, oldest first. What has no known start comes last. */
export function waitingFor(S) {
  const B = S.board;
  return [
    ...toDo(S),
    ...B.decisions.filter(d => d.status === 'open').map(d => ({ key: `decision ${d.id}`, kind: 'decision', source: 'board', since: d.since ?? d.created, title: d.title, detail: d.detail, holds: taskOf(B, d.task), item: d })),
    ...B.asks.filter(a => a.status === 'open' && !a.folder).map(a => ({ key: `ask ${a.id}`, kind: 'ask', source: 'board', since: a.created, title: a.text, holds: 'This step. It is not done until you approve.', item: a })), // a folder's approval is signed in its own row
  ].sort((a, b) => (Date.parse(a.since) || Infinity) - (Date.parse(b.since) || Infinity) || 0);
}
/** Names one wait: the same item that starts to wait again is a new one. */
export const keyOf = x => `${x.key} ${x.since ?? ''}`;
export const isLate = (x, now) => now - Date.parse(x.since) >= HOUR;

/** Compares the list with what this device has seen. `ready`: the sources that had answered before; what a source
    brings the first time is not news. Returns the new memory, the new items, and those due their one reminder. */
export function news(items, seen, { now, ready, away }) {
  const next = {}, fresh = [], remind = [];
  for (const [k, v] of Object.entries(seen)) if (now - v.last < 7 * 24 * HOUR) next[k] = v;
  for (const x of items) {
    const k = keyOf(x), v = Object.hasOwn(seen, k) ? seen[k] : null;
    if (!v) { next[k] = { first: now, last: now }; if (ready.has(x.source)) fresh.push(x); continue; }
    const due = !v.reminded && now - v.first >= HOUR;
    if (due && away) remind.push(x);
    next[k] = v; if (due || now - v.last > HOUR) next[k] = { ...v, last: now, ...(due ? { reminded: true } : {}) };
  }
  return { seen: next, fresh, remind };
}

/** Splits a message into text and the code between two lines of ```. The code is kept exactly; without a closing line it is text. */
export function pieces(text) {
  const out = [], lines = text.split('\n'); let plain = [];
  const flush = () => { const t = plain.join('\n'); if (t.trim()) out.push({ text: t }); plain = []; };
  for (let i = 0; i < lines.length; i++) {
    const end = /^```[\w+.-]*\s*$/.test(lines[i]) ? lines.findIndex((l, k) => k > i && /^```\s*$/.test(l)) : -1;
    if (end < 0) { plain.push(lines[i]); continue; }
    flush(); if (end > i + 1) out.push({ code: lines.slice(i + 1, end).join('\n') });
    i = end;
  }
  flush(); return out;
}
