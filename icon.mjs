// The app icon, drawn here so no picture file is needed: the radar rings of the page, as a PNG.
import zlib from 'node:zlib';
const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([n, b, c]); };
const made = new Map();
export function icon(size) {
  if (made.has(size)) return made.get(size);
  const rows = Buffer.alloc(size * (1 + size * 3)), back = [3, 10, 6], ink = [94, 242, 157], px = 1 / size;
  for (let y = 0, i = 0; y < size; y++) { i++; for (let x = 0; x < size; x++) {
    const r = Math.hypot((x + .5) * px - .5, (y + .5) * px - .5), ring = (at, half) => Math.min(1, Math.max(0, (half - Math.abs(r - at)) / px + .5)), a = Math.max(ring(.34, .022), ring(.2, .016), ring(0, .07));
    for (let k = 0; k < 3; k++) rows[i++] = Math.round(back[k] + (ink[k] - back[k]) * a);
  } }
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2; // 8 bits, colour
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
  made.set(size, png); return png;
}
