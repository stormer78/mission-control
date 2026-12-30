// Small time-series charts. SVG is built with DOM calls and text nodes only.
const NS = 'http://www.w3.org/2000/svg';
const el = (t, a = {}, ...kids) => { const e = document.createElementNS(NS, t); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); e.append(...kids); return e; };
const div = (cls, ...kids) => { const e = document.createElement('div'); e.className = cls; e.append(...kids); return e; };
const span = (cls, text) => { const e = document.createElement('span'); e.className = cls; e.textContent = text; return e; };
const H = 170, L = 60, R = 12, T = 12, B = 24;
const niceMax = v => { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 4, 5, 8, 10].map(m => m * p).find(m => m >= v); };
export const clock = (t, long) => new Date(t).toLocaleString([], long ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' });

/* o: { title, value, note, series: [{ name, color, get, peak? }], stack, step, max, unit, fmt, ref: { v, label }, whole }
   h: the history reply (from, to, step, lowMemory); points: that machine's rows. */
export function chart(o, h, points) {
  const long = h.hours > 24, unit = o.unit ?? 1, fmt = o.fmt;
  const rows = points.map(p => ({ t: p.t, v: o.series.map(s => s.get(p)), peak: o.series[0].peak?.(p) })).filter(r => r.v.every(Number.isFinite));
  const top = Math.max(0, ...rows.map(r => o.stack ? r.v.reduce((a, b) => a + b, 0) : Math.max(...r.v, r.peak ?? 0)));
  const max = o.max ?? (o.whole ? Math.max(4, Math.ceil(Math.max(top, o.ref?.v ?? 0) / 2) * 2) : niceMax(Math.max(top, o.ref?.v ?? 0) / unit) * unit);
  const box = div('plot'), tip = div('tip'); tip.hidden = true;
  const svg = el('svg', { height: H, tabindex: 0, role: 'img', 'aria-label': `${o.title}: ${o.value}. ${o.note ?? ''} Use the left and right arrow keys to read values.` });
  box.append(svg, tip);
  const segs = []; // a break in recording is a break in the line
  for (const r of rows) { const s = segs.at(-1); if (s && r.t - s.at(-1).t <= h.step * 3) s.push(r); else segs.push([r]); }
  let x, W = 0, at = -1;
  const y = v => T + (H - T - B) * (1 - Math.min(v, max) / max);
  const path = (seg, f, back) => { const pts = seg.map((r, i) => [x(r.t), y(f(r)), i]); if (back) pts.reverse();
    return pts.map(([a, b], i) => `${i ? 'L' : back ? 'L' : 'M'}${a.toFixed(1)} ${b.toFixed(1)}` + (o.step && !back && i < pts.length - 1 ? `L${pts[i + 1][0].toFixed(1)} ${b.toFixed(1)}` : '')).join(''); };
  function draw() {
    W = box.clientWidth; if (!W) return;
    svg.setAttribute('width', W); svg.replaceChildren();
    x = t => L + (W - L - R) * (t - h.from) / (h.to - h.from);
    for (let i = 0; i <= 4; i++) { const v = max * i / 4; if (o.whole && v % 1) continue;
      svg.append(el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'gridline' }), el('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, v ? fmt(v) : '0')); }
    const n = Math.max(2, Math.min(6, Math.floor((W - L) / 110)));
    for (let i = 0; i <= n; i++) { const t = h.from + (h.to - h.from) * i / n;
      svg.append(el('text', { x: x(t), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === n ? 'end' : 'middle' }, long ? new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' }) : clock(t))); }
    for (const seg of segs) {
      if (o.stack) {
        const sum = (r, k) => r.v.slice(0, k).reduce((a, b) => a + b, 0);
        o.series.forEach((s, k) => svg.append(el('path', { d: path(seg, r => sum(r, k + 1)) + path(seg, r => sum(r, k), true) + 'Z', class: `area ${s.color}` })));
      } else {
        if (o.series[0].peak && seg.length > 1) svg.append(el('path', { d: path(seg, r => r.peak) + path(seg, r => r.v[0], true) + 'Z', class: `band ${o.series[0].color}` }));
        o.series.forEach((s, k) => svg.append(seg.length > 1 ? el('path', { d: path(seg, r => r.v[k]), class: `line ${s.color}` }) : el('circle', { cx: x(seg[0].t), cy: y(seg[0].v[k]), r: 4, class: `dot ${s.color}` })));
      }
    }
    if (o.ref) svg.append(el('line', { x1: L, x2: W - R, y1: y(o.ref.v), y2: y(o.ref.v), class: 'ref' }), el('text', { x: W - R, y: y(o.ref.v) + (o.ref.v > max * 0.9 ? 15 : -6), 'text-anchor': 'end', class: 'halo' }, o.ref.label));
    if (o.lowMemory) for (const t of h.lowMemory) svg.append(el('path', { d: `M${x(t)} ${H - B}l-5 9h10z`, class: 'event' }));
    if (!rows.length) svg.append(el('text', { x: L + (W - L - R) / 2, y: H / 2 - 6, 'text-anchor': 'middle' }, 'Nothing recorded in this period yet'));
    svg.append(el('line', { y1: T, y2: H - B, class: 'cross', visibility: 'hidden' }));
  }
  function show(i) {
    at = Math.max(0, Math.min(rows.length - 1, i)); const r = rows[at]; if (!r) return;
    const c = svg.querySelector('.cross'); c.setAttribute('x1', x(r.t)); c.setAttribute('x2', x(r.t)); c.setAttribute('visibility', 'visible');
    const line = (color, v, name) => { const k = span(`key ${color}`, ''); return div('tiprow', k, span('strong', fmt(v)), span('', name)); };
    const lines = o.series.map((s, k) => line(s.color, r.v[k], s.name));
    if (o.stack) { lines.reverse(); lines.push(line('none', r.v.reduce((a, b) => a + b, 0), 'Total')); }
    if (r.peak !== undefined && fmt(r.peak) !== fmt(r.v[0])) lines.push(line('none', r.peak, 'Peak'));
    if (o.ref) lines.push(line('none', o.ref.v, o.ref.name ?? 'Limit'));
    tip.replaceChildren(span('when', clock(r.t, long)), ...lines); tip.hidden = false;
    const w = tip.offsetWidth, px = x(r.t); tip.style.left = `${Math.max(0, px + 12 + w > W ? px - w - 12 : px + 12)}px`;
  }
  const hide = () => { tip.hidden = true; svg.querySelector('.cross')?.setAttribute('visibility', 'hidden'); };
  svg.addEventListener('pointermove', e => { if (!rows.length || !x) return; const px = e.clientX - svg.getBoundingClientRect().left; let b = 0; rows.forEach((r, i) => { if (Math.abs(x(r.t) - px) < Math.abs(x(rows[b].t) - px)) b = i; }); show(b); });
  svg.addEventListener('pointerleave', hide); svg.addEventListener('blur', hide);
  svg.addEventListener('focus', () => svg.matches(':focus-visible') && show(rows.length - 1));
  svg.addEventListener('keydown', e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); show((at < 0 ? rows.length : at) + d); } });
  const ro = new ResizeObserver(draw); ro.observe(box);
  const head = div('charthead', span('charttitle', o.title), span('chartvalue', o.value)), card = div('panel chart', head);
  if (o.note) card.append(span('meta', o.note));
  card.append(box);
  if (o.series.length > 1) card.append(div('legend', ...o.series.map(s => { const d = div('legenditem', span(`swatch ${s.color}`, ''), span('', s.name)); return d; })));
  const every = Math.ceil(rows.length / 40) || 1, pick = rows.filter((_, i) => i % every === 0 || i === rows.length - 1).reverse(), heads = ['Time', ...o.series.map(s => s.name), ...(o.series[0].peak ? ['Peak'] : [])];
  return { card, numbers: { heads, rows: pick.map(r => [clock(r.t, true), ...r.v.map(fmt), ...(o.series[0].peak ? [fmt(r.peak)] : [])]) } };
}
