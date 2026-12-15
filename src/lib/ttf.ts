// Minimal TrueType (glyf-outline) font reader and glyph subsetter.
// Written from the public OpenType / TrueType specifications.
// Supports .ttf and the n-th font of a .ttc collection. CFF-based (OTTO) fonts are rejected.

export interface TtfInfo {
  postscriptName: string;
  familyName: string;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  capHeight: number;
  bbox: [number, number, number, number];
  italicAngle: number;
  numGlyphs: number;
  fsType: number;
  bold: boolean;
  italic: boolean;
}

interface TableRec {
  tag: string;
  offset: number;
  length: number;
}

export class TtfError extends Error {}

export class TrueTypeFont {
  readonly info: TtfInfo;
  private readonly data: Uint8Array;
  private readonly dv: DataView;
  private readonly tables = new Map<string, TableRec>();
  private cmap: Map<number, number> | null = null;
  private advances: Uint16Array;
  private locaOffsets: Uint32Array;

  constructor(bytes: Uint8Array, fontIndex = 0) {
    this.data = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let base = 0;
    const tag0 = this.tag(0);
    if (tag0 === 'ttcf') {
      const numFonts = this.u32(8);
      if (fontIndex < 0 || fontIndex >= numFonts) throw new TtfError('フォントコレクション内に指定のフォントがありません');
      base = this.u32(12 + fontIndex * 4);
    }
    const version = this.u32(base);
    if (version === 0x4f54544f) throw new TtfError('CFF形式(OpenType/OTF)のフォントには対応していません');
    if (version !== 0x00010000 && version !== 0x74727565) throw new TtfError('TrueTypeフォントとして読み込めません');
    const numTables = this.u16(base + 4);
    if (numTables > 200) throw new TtfError('フォントのテーブル数が不正です');
    for (let i = 0; i < numTables; i++) {
      const r = base + 12 + i * 16;
      const rec = { tag: this.tag(r), offset: this.u32(r + 8), length: this.u32(r + 12) };
      if (rec.offset + rec.length > bytes.length) throw new TtfError('フォントファイルが壊れています');
      this.tables.set(rec.tag, rec);
    }
    for (const t of ['head', 'hhea', 'maxp', 'hmtx', 'loca', 'glyf']) {
      if (!this.tables.has(t)) throw new TtfError(`フォントに必須テーブル ${t} がありません`);
    }
    const head = this.t('head');
    const hhea = this.t('hhea');
    const unitsPerEm = this.u16(head + 18) || 1000;
    const numGlyphs = this.u16(this.t('maxp') + 4);
    const numHMetrics = this.u16(hhea + 34);
    this.advances = new Uint16Array(numGlyphs);
    const hmtx = this.t('hmtx');
    let last = 0;
    for (let g = 0; g < numGlyphs; g++) {
      if (g < numHMetrics) last = this.u16(hmtx + g * 4);
      this.advances[g] = last;
    }
    const locFmt = this.i16(head + 50);
    const loca = this.t('loca');
    this.locaOffsets = new Uint32Array(numGlyphs + 1);
    for (let g = 0; g <= numGlyphs; g++) {
      this.locaOffsets[g] = locFmt === 0 ? this.u16(loca + g * 2) * 2 : this.u32(loca + g * 4);
    }
    let ascent = this.i16(hhea + 4);
    let descent = this.i16(hhea + 6);
    let capHeight = Math.round(ascent * 0.7);
    let fsType = 0;
    let weight = 400;
    const os2 = this.tables.get('OS/2');
    if (os2) {
      const o = os2.offset;
      const ver = this.u16(o);
      fsType = this.u16(o + 8);
      weight = this.u16(o + 4);
      if (os2.length >= 78) {
        const winA = this.u16(o + 74);
        const winD = this.u16(o + 76);
        if (winA) ascent = winA;
        if (winD) descent = -winD;
      }
      if (ver >= 2 && os2.length >= 90) capHeight = this.i16(o + 88) || capHeight;
    }
    let italicAngle = 0;
    const post = this.tables.get('post');
    if (post) italicAngle = this.i32(post.offset + 4) / 65536;
    const macStyle = this.u16(head + 44);
    const names = this.readNames();
    const ps = (names.get(6) || names.get(4) || names.get(1) || 'EmbeddedFont').replace(/[^A-Za-z0-9\-_]/g, '');
    this.info = {
      postscriptName: ps || 'EmbeddedFont',
      familyName: names.get(16) || names.get(1) || ps,
      unitsPerEm,
      ascent,
      descent,
      capHeight,
      bbox: [this.i16(head + 36), this.i16(head + 38), this.i16(head + 40), this.i16(head + 42)],
      italicAngle,
      numGlyphs,
      fsType,
      bold: weight >= 600 || (macStyle & 1) !== 0,
      italic: (macStyle & 2) !== 0,
    };
  }

  static fontCount(bytes: Uint8Array): number {
    if (bytes.length < 12) return 0;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === 'ttcf') return dv.getUint32(8);
    return 1;
  }

  /** Embedding allowed according to OS/2 fsType (bit 1 = restricted license embedding, bit 9 = bitmap only). */
  get embeddable(): boolean {
    const t = this.info.fsType;
    if ((t & 0x000f) === 0x0002) return false;
    if (t & 0x0200) return false;
    return true;
  }

  glyphForCodePoint(cp: number): number {
    if (!this.cmap) this.cmap = this.readCmap();
    return this.cmap.get(cp) ?? 0;
  }

  hasCodePoint(cp: number): boolean {
    return this.glyphForCodePoint(cp) !== 0;
  }

  /** Advance width in 1/1000 em. */
  advance1000(gid: number): number {
    const a = gid < this.advances.length ? this.advances[gid] : this.advances[0] || 0;
    return (a * 1000) / this.info.unitsPerEm;
  }

  /** Builds a standalone TrueType file that keeps glyph ids but only contains outlines for `gids`. */
  subset(gids: Iterable<number>): Uint8Array {
    const keep = new Set<number>();
    const glyfOff = this.t('glyf');
    const stack = [0, ...gids];
    while (stack.length) {
      const g = stack.pop()!;
      if (g < 0 || g >= this.info.numGlyphs || keep.has(g)) continue;
      keep.add(g);
      for (const c of this.componentsOf(glyfOff, g)) if (!keep.has(c)) stack.push(c);
    }

    const n = this.info.numGlyphs;
    const glyfParts: Uint8Array[] = [];
    const newLoca = new Uint32Array(n + 1);
    let pos = 0;
    for (let g = 0; g < n; g++) {
      newLoca[g] = pos;
      if (keep.has(g)) {
        const s = this.locaOffsets[g];
        const e = this.locaOffsets[g + 1];
        if (e > s) {
          const len = e - s;
          const padded = (len + 3) & ~3;
          const buf = new Uint8Array(padded);
          buf.set(this.data.subarray(glyfOff + s, glyfOff + e));
          glyfParts.push(buf);
          pos += padded;
        }
      }
    }
    newLoca[n] = pos;
    const glyf = new Uint8Array(pos);
    let o = 0;
    for (const p of glyfParts) {
      glyf.set(p, o);
      o += p.length;
    }
    const loca = new Uint8Array((n + 1) * 4);
    const ldv = new DataView(loca.buffer);
    for (let g = 0; g <= n; g++) ldv.setUint32(g * 4, newLoca[g]);

    const head = this.copyTable('head');
    const hdv = new DataView(head.buffer);
    hdv.setUint32(8, 0); // checkSumAdjustment, fixed below
    hdv.setInt16(50, 1); // long loca

    const out = new Map<string, Uint8Array>();
    out.set('head', head);
    out.set('hhea', this.copyTable('hhea'));
    out.set('maxp', this.copyTable('maxp'));
    out.set('hmtx', this.copyTable('hmtx'));
    out.set('loca', loca);
    out.set('glyf', glyf);
    for (const t of ['cvt ', 'fpgm', 'prep', 'OS/2', 'name']) if (this.tables.has(t)) out.set(t, this.copyTable(t));
    // post format 3 (no glyph names) keeps the file small
    const post = new Uint8Array(32);
    const pdv = new DataView(post.buffer);
    pdv.setUint32(0, 0x00030000);
    pdv.setInt32(4, Math.round(this.info.italicAngle * 65536));
    out.set('post', post);
    return buildSfnt(out);
  }

  // ---------- internals ----------
  private componentsOf(glyfOff: number, g: number): number[] {
    const s = this.locaOffsets[g];
    const e = this.locaOffsets[g + 1];
    if (e <= s || e - s < 10) return [];
    const p0 = glyfOff + s;
    if (this.i16(p0) >= 0) return [];
    const res: number[] = [];
    let p = p0 + 10;
    const end = glyfOff + e;
    for (let guard = 0; guard < 64 && p + 4 <= end; guard++) {
      const flags = this.u16(p);
      res.push(this.u16(p + 2));
      p += 4;
      p += flags & 0x0001 ? 4 : 2;
      if (flags & 0x0008) p += 2;
      else if (flags & 0x0040) p += 4;
      else if (flags & 0x0080) p += 8;
      if (!(flags & 0x0020)) break;
    }
    return res;
  }

  private readCmap(): Map<number, number> {
    const map = new Map<number, number>();
    const rec = this.tables.get('cmap');
    if (!rec) return map;
    const base = rec.offset;
    const n = this.u16(base + 2);
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < n; i++) {
      const pid = this.u16(base + 4 + i * 8);
      const eid = this.u16(base + 6 + i * 8);
      const off = this.u32(base + 8 + i * 8);
      const fmt = this.u16(base + off);
      let score = -1;
      if (fmt === 12 && ((pid === 3 && eid === 10) || pid === 0)) score = 3;
      else if (fmt === 4 && pid === 3 && eid === 1) score = 2;
      else if (fmt === 4 && pid === 0) score = 1;
      if (score > bestScore) {
        bestScore = score;
        best = base + off;
      }
    }
    if (best < 0) return map;
    const fmt = this.u16(best);
    if (fmt === 4) {
      const segX2 = this.u16(best + 6);
      const seg = segX2 / 2;
      const ends = best + 14;
      const starts = ends + segX2 + 2;
      const deltas = starts + segX2;
      const ranges = deltas + segX2;
      for (let i = 0; i < seg; i++) {
        const end = this.u16(ends + i * 2);
        const start = this.u16(starts + i * 2);
        const delta = this.i16(deltas + i * 2);
        const ro = this.u16(ranges + i * 2);
        if (start === 0xffff) continue;
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let gid: number;
          if (ro === 0) gid = (c + delta) & 0xffff;
          else {
            const addr = ranges + i * 2 + ro + (c - start) * 2;
            if (addr + 2 > this.data.length) continue;
            gid = this.u16(addr);
            if (gid !== 0) gid = (gid + delta) & 0xffff;
          }
          if (gid) map.set(c, gid);
        }
      }
    } else if (fmt === 12) {
      const nGroups = this.u32(best + 12);
      for (let i = 0; i < nGroups; i++) {
        const p = best + 16 + i * 12;
        const s = this.u32(p);
        const e = this.u32(p + 4);
        const g0 = this.u32(p + 8);
        if (e - s > 0x110000) continue;
        for (let c = s; c <= e; c++) map.set(c, g0 + (c - s));
      }
    }
    return map;
  }

  private readNames(): Map<number, string> {
    const res = new Map<number, string>();
    const rec = this.tables.get('name');
    if (!rec) return res;
    const b = rec.offset;
    const count = this.u16(b + 2);
    const strOff = b + this.u16(b + 4);
    const score = new Map<number, number>();
    for (let i = 0; i < count; i++) {
      const r = b + 6 + i * 12;
      const pid = this.u16(r);
      const eid = this.u16(r + 2);
      const lang = this.u16(r + 4);
      const nid = this.u16(r + 6);
      const len = this.u16(r + 8);
      const off = this.u16(r + 10);
      if (![1, 4, 6, 16].includes(nid)) continue;
      let s = '';
      let sc = 0;
      const p = strOff + off;
      if (p + len > this.data.length) continue;
      if (pid === 3 && (eid === 1 || eid === 10)) {
        for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(this.u16(p + k));
        sc = lang === 0x0409 ? 3 : lang === 0x0411 ? 2 : 1;
      } else if (pid === 1 && eid === 0) {
        for (let k = 0; k < len; k++) s += String.fromCharCode(this.data[p + k]);
        sc = 0.5;
      } else continue;
      if (sc > (score.get(nid) ?? -1)) {
        score.set(nid, sc);
        res.set(nid, s);
      }
    }
    return res;
  }

  private copyTable(tag: string): Uint8Array {
    const r = this.tables.get(tag)!;
    return this.data.slice(r.offset, r.offset + r.length);
  }
  private t(tag: string): number {
    return this.tables.get(tag)!.offset;
  }
  private tag(o: number): string {
    return String.fromCharCode(this.data[o], this.data[o + 1], this.data[o + 2], this.data[o + 3]);
  }
  private u16(o: number): number {
    return this.dv.getUint16(o);
  }
  private i16(o: number): number {
    return this.dv.getInt16(o);
  }
  private u32(o: number): number {
    return this.dv.getUint32(o);
  }
  private i32(o: number): number {
    return this.dv.getInt32(o);
  }
}

function checksum(b: Uint8Array): number {
  const padded = (b.length + 3) & ~3;
  let sum = 0;
  for (let i = 0; i < padded; i += 4) {
    const v = ((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0);
    sum = (sum + (v >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

export function buildSfnt(tables: Map<string, Uint8Array>): Uint8Array {
  const tags = [...tables.keys()].sort();
  const n = tags.length;
  let es = 0;
  while (1 << (es + 1) <= n) es++;
  const searchRange = (1 << es) * 16;
  let size = 12 + n * 16;
  const offsets: number[] = [];
  for (const t of tags) {
    offsets.push(size);
    size += (tables.get(t)!.length + 3) & ~3;
  }
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x00010000);
  dv.setUint16(4, n);
  dv.setUint16(6, searchRange);
  dv.setUint16(8, es);
  dv.setUint16(10, n * 16 - searchRange);
  let headOffset = -1;
  tags.forEach((t, i) => {
    const data = tables.get(t)!;
    const r = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[r + k] = t.charCodeAt(k);
    dv.setUint32(r + 4, checksum(data));
    dv.setUint32(r + 8, offsets[i]);
    dv.setUint32(r + 12, data.length);
    out.set(data, offsets[i]);
    if (t === 'head') headOffset = offsets[i];
  });
  if (headOffset >= 0) {
    const adj = (0xb1b0afba - checksum(out)) >>> 0;
    dv.setUint32(headOffset + 8, adj);
  }
  return out;
}
