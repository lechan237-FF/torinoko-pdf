// Listing and editing of existing text in page content streams.
//
// Two methods, always reported to the user:
//  - "direct": the string operand of the text-showing operator is rewritten with codes of the
//    SAME embedded font. Used when every new character has a glyph in that font.
//  - "replace": the original text-showing operator is removed (replaced by an equivalent
//    positioning-only operator so following text keeps its place) and the new text is drawn
//    with another font at the same position, angle and size. No white boxes are used.

import { PDFDocument } from 'pdf-lib';
import { apply, IDENTITY, Matrix, mul, Op, Operand, parseContent } from './contentStream';
import { FontInfo, getPageContent, getPageFonts, readFontInfo, setPageContent, splitCodes, encodeCodes } from './pdfUtil';
import { addFontToPage, FontSession, FontSpec } from './fonts';
import { num } from './bytes';
import type { RGB, Rect } from './types';

export type EditMethod = 'direct' | 'replace';

export interface TextRun {
  id: number; // op index
  text: string;
  rect: Rect; // user space, axis aligned
  origin: [number, number];
  angle: number; // degrees
  fontRes: string;
  baseFont: string;
  size: number; // effective size in user space
  color: RGB;
  /** which method an edit would use if the text only uses characters of the original */
  directPossible: boolean;
  reason?: string;
}

interface Gs {
  ctm: Matrix;
  fill: string; // verbatim fill colour operators
  Tc: number;
  Tw: number;
  Th: number;
  TL: number;
  Ts: number;
  font: string;
  fs: number;
}

interface RunInternal extends TextRun {
  op: Op;
  start: Matrix; // Tm at start
  ctm: Matrix;
  Th: number;
  Tc: number;
  Tw: number;
  Ts: number;
  fs: number;
  advance: number; // text-space displacement (includes fs, Th)
  fill: string;
  info: FontInfo | null;
}

function parseFillColor(fill: string): RGB {
  const parts = fill.trim().split(/\s+/);
  const op = parts[parts.length - 1];
  const n = parts.slice(0, -1).map(Number).filter((x) => Number.isFinite(x));
  if (op === 'rg' && n.length >= 3) return [n[0], n[1], n[2]];
  if (op === 'g' && n.length >= 1) return [n[0], n[0], n[0]];
  if (op === 'k' && n.length >= 4) return [(1 - n[0]) * (1 - n[3]), (1 - n[1]) * (1 - n[3]), (1 - n[2]) * (1 - n[3])];
  if ((op === 'sc' || op === 'scn') && n.length === 3) return [n[0], n[1], n[2]];
  if ((op === 'sc' || op === 'scn') && n.length === 1) return [n[0], n[0], n[0]];
  return [0, 0, 0];
}

function opSource(src: string, o: Operand): string {
  return src.slice(o.s, o.e);
}

interface Analysis {
  src: string;
  ops: Op[];
  runs: RunInternal[];
}

function analyse(doc: PDFDocument, pageIndex: number): Analysis {
  const page = doc.getPage(pageIndex);
  const src = getPageContent(doc, page);
  const ops = parseContent(src);
  const fonts = getPageFonts(doc, page);
  // first pass: collect used codes per font for heuristics
  const infoCache = new Map<string, FontInfo | null>();
  const getInfo = (name: string) => {
    if (!infoCache.has(name)) {
      let info: FontInfo | null = null;
      try {
        info = readFontInfo(doc, name, fonts.get(name));
      } catch {
        info = null;
      }
      infoCache.set(name, info);
    }
    return infoCache.get(name)!;
  };

  const runs: RunInternal[] = [];
  let gs: Gs = { ctm: [...IDENTITY] as Matrix, fill: '', Tc: 0, Tw: 0, Th: 1, TL: 0, Ts: 0, font: '', fs: 12 };
  const stack: Gs[] = [];
  let Tm: Matrix = [...IDENTITY] as Matrix;
  let Tlm: Matrix = [...IDENTITY] as Matrix;
  let pendingCs = '';

  const nums = (o: Op) => o.args.map((a) => (a.t === 'num' ? a.v : 0));

  const show = (o: Op, index: number, strings: Operand[]) => {
    const info = getInfo(gs.font);
    const start: Matrix = [...Tm] as Matrix;
    let text = '';
    const bytes = info ? info.codeBytes : 1;
    let tx = 0;
    const items: Operand[] = strings;
    for (const it of items) {
      if (it.t === 'num') {
        tx += (-it.v / 1000) * gs.fs * gs.Th;
        continue;
      }
      if (it.t !== 'str') continue;
      const codes = splitCodes(it.v, bytes === 0 ? 2 : bytes);
      for (const c of codes) {
        const w = info ? info.widths(c) : 500;
        const isSpace = bytes === 1 && c === 32;
        tx += ((w / 1000) * gs.fs + gs.Tc + (isSpace ? gs.Tw : 0)) * gs.Th;
        if (info) text += info.decodeCode(c);
      }
    }
    Tm = mul([1, 0, 0, 1, tx, 0], Tm);
    const full = mul(start, gs.ctm);
    const corners = [
      apply(full, 0, gs.Ts - 0.22 * gs.fs),
      apply(full, tx, gs.Ts - 0.22 * gs.fs),
      apply(full, 0, gs.Ts + 0.88 * gs.fs),
      apply(full, tx, gs.Ts + 0.88 * gs.fs),
    ];
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    const rect = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const scaleY = Math.hypot(full[2], full[3]);
    const origin = apply(full, 0, gs.Ts);
    const angle = (Math.atan2(full[1], full[0]) * 180) / Math.PI;
    let reason: string | undefined;
    let directPossible = true;
    if (!info) {
      directPossible = false;
      reason = 'フォント情報を読み取れません';
    } else if (info.codeBytes === 0) {
      directPossible = false;
      reason = 'このフォントの文字コード方式は直接編集に未対応です';
    } else if (info.reverse.size === 0) {
      directPossible = false;
      reason = 'フォントに文字対応表(ToUnicode)がありません';
    }
    if (!text.trim() && tx === 0) return;
    runs.push({
      id: index,
      text,
      rect,
      origin,
      angle,
      fontRes: gs.font,
      baseFont: info?.baseFont ?? gs.font,
      size: gs.fs * scaleY,
      color: parseFillColor(gs.fill),
      directPossible,
      reason,
      op: o,
      start,
      ctm: [...gs.ctm] as Matrix,
      Th: gs.Th,
      Tc: gs.Tc,
      Tw: gs.Tw,
      Ts: gs.Ts,
      fs: gs.fs,
      advance: tx,
      fill: gs.fill,
      info,
    });
  };

  ops.forEach((o, index) => {
    const a = nums(o);
    switch (o.op) {
      case 'q':
        stack.push({ ...gs, ctm: [...gs.ctm] as Matrix });
        if (stack.length > 1000) stack.shift();
        break;
      case 'Q':
        if (stack.length) gs = stack.pop()!;
        break;
      case 'cm':
        if (a.length >= 6) gs.ctm = mul(a.slice(0, 6) as Matrix, gs.ctm);
        break;
      case 'cs':
        pendingCs = src.slice(o.s, o.e);
        break;
      case 'rg':
      case 'g':
      case 'k':
        gs.fill = src.slice(o.s, o.e);
        break;
      case 'sc':
      case 'scn':
        gs.fill = (pendingCs ? pendingCs + ' ' : '') + src.slice(o.s, o.e);
        break;
      case 'BT':
        Tm = [...IDENTITY] as Matrix;
        Tlm = [...IDENTITY] as Matrix;
        break;
      case 'Tf':
        if (o.args[0]?.t === 'name') gs.font = o.args[0].v;
        if (o.args[1]?.t === 'num') gs.fs = o.args[1].v;
        break;
      case 'Tc':
        gs.Tc = a[0] ?? 0;
        break;
      case 'Tw':
        gs.Tw = a[0] ?? 0;
        break;
      case 'Tz':
        gs.Th = (a[0] ?? 100) / 100;
        break;
      case 'TL':
        gs.TL = a[0] ?? 0;
        break;
      case 'Ts':
        gs.Ts = a[0] ?? 0;
        break;
      case 'Td':
        Tlm = mul([1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0], Tlm);
        Tm = [...Tlm] as Matrix;
        break;
      case 'TD':
        gs.TL = -(a[1] ?? 0);
        Tlm = mul([1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0], Tlm);
        Tm = [...Tlm] as Matrix;
        break;
      case 'Tm':
        if (a.length >= 6) {
          Tlm = a.slice(0, 6) as Matrix;
          Tm = [...Tlm] as Matrix;
        }
        break;
      case 'T*':
        Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm);
        Tm = [...Tlm] as Matrix;
        break;
      case 'Tj':
        show(o, index, o.args.filter((x) => x.t === 'str'));
        break;
      case 'TJ': {
        const arr = o.args.find((x) => x.t === 'arr');
        if (arr && arr.t === 'arr') show(o, index, arr.v);
        break;
      }
      case "'":
        Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm);
        Tm = [...Tlm] as Matrix;
        show(o, index, o.args.filter((x) => x.t === 'str'));
        break;
      case '"':
        gs.Tw = a[0] ?? gs.Tw;
        gs.Tc = a[1] ?? gs.Tc;
        Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm);
        Tm = [...Tlm] as Matrix;
        show(o, index, o.args.filter((x) => x.t === 'str'));
        break;
    }
  });
  return { src, ops, runs };
}

function publicRun(r: RunInternal): TextRun {
  const { id, text, rect, origin, angle, fontRes, baseFont, size, color, directPossible, reason } = r;
  return { id, text, rect, origin, angle, fontRes, baseFont, size, color, directPossible, reason };
}

export function listTextRuns(doc: PDFDocument, pageIndex: number): TextRun[] {
  return analyse(doc, pageIndex).runs.map(publicRun);
}

export interface EditOptions {
  color?: RGB;
  /** new effective font size (user space) */
  size?: number;
  /** font used when the replace method is needed or forced */
  replacementFont?: FontSpec;
  forceReplace?: boolean;
}

export interface EditResult {
  method: EditMethod;
  missing: string[];
}

function colorOp(c: RGB) {
  return `${num(c[0])} ${num(c[1])} ${num(c[2])} rg`;
}

/** Returns new op text keeping the original operator kind but with a different string payload. */
function rebuildShowOp(src: string, r: RunInternal, hex: string): string {
  const o = r.op;
  if (o.op === '"') {
    const n = o.args.filter((a) => a.t === 'num');
    return `${n[0] ? opSource(src, n[0]) : '0'} ${n[1] ? opSource(src, n[1]) : '0'} <${hex}> "`;
  }
  if (o.op === "'") return `<${hex}> '`;
  return `<${hex}> Tj`;
}

/** Positioning-only replacement keeping the original advance (so following text stays put). */
function displacementOp(src: string, r: RunInternal): string {
  const denom = r.fs * r.Th || 1;
  const n = -(r.advance * 1000) / denom;
  const core = `[${num(n)}] TJ`;
  if (r.op.op === "'") return `T* ${core}`;
  if (r.op.op === '"') {
    const ns = r.op.args.filter((a) => a.t === 'num');
    return `${ns[0] ? opSource(src, ns[0]) : '0'} Tw ${ns[1] ? opSource(src, ns[1]) : '0'} Tc T* ${core}`;
  }
  return core;
}

export async function editTextRun(
  doc: PDFDocument,
  pageIndex: number,
  runId: number,
  newText: string,
  opts: EditOptions,
  fonts: FontSession,
): Promise<EditResult> {
  const an = analyse(doc, pageIndex);
  const r = an.runs.find((x) => x.id === runId);
  if (!r) throw new Error('編集対象のテキストが見つかりません。ページが変更された可能性があります。');
  const page = doc.getPage(pageIndex);
  const src = an.src;
  const scaleY = r.fs ? r.size / r.fs : 1;
  const newFs = opts.size && opts.size > 0 ? opts.size / (scaleY || 1) : r.fs;

  // ---------- try direct ----------
  let method: EditMethod = 'replace';
  let replacement = '';
  const missing: string[] = [];
  if (!opts.forceReplace && r.directPossible && r.info && r.info.codeBytes !== 0) {
    const codes: number[] = [];
    for (const ch of newText) {
      const c = r.info.reverse.get(ch);
      if (c === undefined) missing.push(ch);
      else codes.push(c);
    }
    if (missing.length === 0) {
      method = 'direct';
      const hex = encodeCodes(codes, r.info.codeBytes);
      const pre: string[] = [];
      const post: string[] = [];
      if (opts.color) {
        pre.push(colorOp(opts.color));
        post.push(r.fill || '0 g');
      }
      if (newFs !== r.fs) {
        pre.push(`/${escapeName(r.fontRes)} ${num(newFs)} Tf`);
        post.push(`/${escapeName(r.fontRes)} ${num(r.fs)} Tf`);
      }
      replacement = [...pre, rebuildShowOp(src, r, hex), ...post].join(' ');
    }
  }

  let appended = '';
  if (method === 'replace') {
    const spec = opts.replacementFont;
    if (!spec) throw new Error('元のフォントに含まれない文字があるため、置き換え用のフォントを選択してください。');
    const font = await fonts.get(spec);
    const miss2 = font.missing(newText);
    if (miss2.length) throw new Error(`選択したフォントに含まれない文字があります: ${miss2.join(' ')}`);
    replacement = displacementOp(src, r);
    if (newText.length) {
      const resName = addFontToPage(page, font);
      const m = mul([1, 0, 0, 1, 0, r.Ts], mul(r.start, r.ctm));
      const fill = opts.color ? colorOp(opts.color) : r.fill || '0 g';
      appended =
        `\nq ${m.map(num).join(' ')} cm BT /${resName} ${num(newFs)} Tf ${num(r.Th * 100)} Tz ` +
        `${fill} 0 0 Td <${font.encode(newText)}> Tj ET Q\n`;
    }
  }

  const out = src.slice(0, r.op.s) + replacement + src.slice(r.op.e);
  setPageContent(doc, page, appended ? `q\n${out}\nQ\n${appended}` : out);
  return { method, missing };
}

function escapeName(n: string): string {
  return n.replace(/[^!-~]|[()<>[\]{}/%#]/g, (c) => '#' + c.charCodeAt(0).toString(16).padStart(2, '0'));
}

/** Text runs on a page that intersect a rect (used for highlight-by-drag and copy). */
export function runsInRect(runs: TextRun[], rect: Rect): TextRun[] {
  return runs.filter((r) => r.rect.x < rect.x + rect.w && r.rect.x + r.rect.w > rect.x && r.rect.y < rect.y + rect.h && r.rect.y + r.rect.h > rect.y);
}
