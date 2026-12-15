// Writes pending edits (overlays) into a pdf-lib document.
// Text/images/signatures become page content; markups, notes, shapes and ink become standard
// PDF annotations with appearance streams so that other viewers display them identically.

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFPage, PDFRef, PDFString } from 'pdf-lib';
import { num, uid } from './bytes';
import { addFontToPage, FontSession, FontSpec, WritableFont } from './fonts';
import { appendPageContent, isolatePageContent } from './pdfUtil';
import { userRectToVisual, visualMatrix, visualToUser } from './pageOps';
import type { InkOverlay, MarkupOverlay, NoteOverlay, Overlay, RGB, Rect, ShapeOverlay, TextOverlay } from './types';

export type FontResolver = (fontId: string) => FontSpec;

export function pdfDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${sign}${p(Math.floor(a / 60))}'${p(a % 60)}'`;
}

const rgb = (c: RGB) => `${num(c[0])} ${num(c[1])} ${num(c[2])}`;

/** Splits text into lines that fit `maxWidth`. CJK can break anywhere, Latin breaks at spaces. */
export function wrapText(text: string, font: Pick<WritableFont, 'width'>, size: number, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!para) {
      out.push('');
      continue;
    }
    // tokens: words (latin) or single CJK chars, with spaces kept
    const tokens = para.match(/[A-Za-z0-9À-ɏ'’.,:;!?\-_/@#$%&*+=()[\]{}"<>~^|\\]+|\s+|./gu) ?? [];
    let line = '';
    for (const tok of tokens) {
      const cand = line + tok;
      if (font.width(cand, size) <= maxWidth || line === '') {
        if (font.width(cand, size) > maxWidth && line === '') {
          // single token too long: hard-break by characters
          let piece = '';
          for (const ch of tok) {
            if (font.width(piece + ch, size) > maxWidth && piece) {
              out.push(piece);
              piece = ch;
            } else piece += ch;
          }
          line = piece;
        } else line = cand;
      } else {
        out.push(line.replace(/\s+$/, ''));
        line = tok.trimStart();
      }
    }
    out.push(line.replace(/\s+$/, ''));
  }
  return out;
}

async function drawText(doc: PDFDocument, page: PDFPage, o: TextOverlay, fonts: FontSession, resolve: FontResolver): Promise<string> {
  const font = await fonts.get(resolve(o.fontId));
  const miss = font.missing(o.text);
  if (miss.length) throw new Error(`フォント「${font.spec.label}」で表示できない文字があります: ${miss.slice(0, 10).join(' ')}`);
  const res = addFontToPage(page, font);
  const vr = userRectToVisual(page, o.rect);
  const [a, b, c, d] = visualMatrix(page);
  const lines = wrapText(o.text, font, o.size, Math.max(vr.w, o.size));
  const lh = o.size * (o.lineHeight || 1.25);
  let y = vr.y + vr.h - font.ascent(o.size);
  let ops = `q BT /${res} ${num(o.size)} Tf ${rgb(o.color)} rg\n`;
  for (const ln of lines) {
    const w = font.width(ln, o.size);
    let x = vr.x;
    if (o.align === 'center') x = vr.x + (vr.w - w) / 2;
    else if (o.align === 'right') x = vr.x + vr.w - w;
    const [ux, uy] = visualToUser(page, x, y);
    if (ln) ops += `${a} ${b} ${c} ${d} ${num(ux)} ${num(uy)} Tm <${font.encode(ln)}> Tj\n`;
    y -= lh;
  }
  ops += 'ET Q\n';
  return ops;
}

async function drawImage(doc: PDFDocument, page: PDFPage, o: Extract<Overlay, { kind: 'image' }>): Promise<string> {
  const img = o.mime === 'image/png' ? await doc.embedPng(o.data) : await doc.embedJpg(o.data);
  const name = page.node.newXObject('TkIm', img.ref).asString();
  let gs = '';
  if (o.opacity < 1) {
    const g = page.node.newExtGState('TkGs', doc.context.obj({ Type: 'ExtGState', ca: o.opacity, CA: o.opacity })).asString();
    gs = `${g} gs `;
  }
  const vr = userRectToVisual(page, o.rect);
  const [a, b, c, d] = visualMatrix(page);
  const [ux, uy] = visualToUser(page, vr.x, vr.y);
  return `q ${gs}${num(a * vr.w)} ${num(b * vr.w)} ${num(c * vr.h)} ${num(d * vr.h)} ${num(ux)} ${num(uy)} cm ${name} Do Q\n`;
}

function rectArr(r: Rect): number[] {
  return [r.x, r.y, r.x + r.w, r.y + r.h].map((v) => Math.round(v * 100) / 100);
}

function makeAppearance(doc: PDFDocument, bbox: Rect, ops: string, opts: { opacity?: number; multiply?: boolean } = {}): PDFRef {
  const ctx = doc.context;
  const gsDict: Record<string, unknown> = { Type: 'ExtGState', CA: opts.opacity ?? 1, ca: opts.opacity ?? 1 };
  if (opts.multiply) gsDict.BM = 'Multiply';
  const stream = ctx.stream(`/TkA gs\n${ops}`, {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: rectArr(bbox),
    Resources: { ExtGState: { TkA: ctx.obj(gsDict as never) } },
  });
  return ctx.register(stream);
}

function baseAnnot(doc: PDFDocument, page: PDFPage, subtype: string, rect: Rect, color: RGB, opacity: number, contents?: string, author?: string) {
  const ctx = doc.context;
  const d: Record<string, unknown> = {
    Type: 'Annot',
    Subtype: subtype,
    Rect: rectArr(rect),
    C: color,
    CA: opacity,
    F: 4,
    M: PDFString.of(pdfDate()),
    NM: PDFString.of(uid('tk')),
    P: page.ref,
  };
  const dict = ctx.obj(d as never) as unknown as PDFDict;
  if (contents) dict.set(PDFName.of('Contents'), PDFHexString.fromText(contents));
  if (author) dict.set(PDFName.of('T'), PDFHexString.fromText(author));
  return dict;
}

function addAnnot(doc: PDFDocument, page: PDFPage, dict: PDFDict, ap: PDFRef) {
  dict.set(PDFName.of('AP'), doc.context.obj({ N: ap }));
  const ref = doc.context.register(dict);
  page.node.addAnnot(ref);
  return ref;
}

function markup(doc: PDFDocument, page: PDFPage, o: MarkupOverlay) {
  const sub = o.kind === 'highlight' ? 'Highlight' : o.kind === 'underline' ? 'Underline' : 'StrikeOut';
  const bbox = unionPad(o.quads, 1);
  const dict = baseAnnot(doc, page, sub, bbox, o.color, o.opacity, o.comment);
  const qp: number[] = [];
  let ops = '';
  for (const q of o.quads) {
    qp.push(q.x, q.y + q.h, q.x + q.w, q.y + q.h, q.x, q.y, q.x + q.w, q.y);
    if (o.kind === 'highlight') ops += `${rgb(o.color)} rg ${num(q.x)} ${num(q.y)} ${num(q.w)} ${num(q.h)} re f\n`;
    else {
      const lw = Math.max(0.6, q.h * 0.07);
      const y = o.kind === 'underline' ? q.y + lw / 2 + q.h * 0.04 : q.y + q.h * 0.42;
      ops += `${rgb(o.color)} RG ${num(lw)} w ${num(q.x)} ${num(y)} m ${num(q.x + q.w)} ${num(y)} l S\n`;
    }
  }
  dict.set(PDFName.of('QuadPoints'), doc.context.obj(qp.map((v) => Math.round(v * 100) / 100)));
  addAnnot(doc, page, dict, makeAppearance(doc, bbox, ops, { opacity: o.opacity, multiply: o.kind === 'highlight' }));
}

function unionPad(rs: Rect[], pad: number): Rect {
  const x0 = Math.min(...rs.map((r) => r.x)) - pad;
  const y0 = Math.min(...rs.map((r) => r.y)) - pad;
  const x1 = Math.max(...rs.map((r) => r.x + r.w)) + pad;
  const y1 = Math.max(...rs.map((r) => r.y + r.h)) + pad;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function note(doc: PDFDocument, page: PDFPage, o: NoteOverlay) {
  const r: Rect = { x: o.x, y: o.y - 20, w: 20, h: 20 };
  const dict = baseAnnot(doc, page, 'Text', r, o.color, 1, o.text, o.author);
  dict.set(PDFName.of('Name'), PDFName.of('Comment'));
  dict.set(PDFName.of('Open'), doc.context.obj(false));
  const x = r.x;
  const y = r.y;
  const ops =
    `${rgb(o.color)} rg 0.25 0.25 0.25 RG 0.8 w 1 j\n` +
    `${num(x + 2)} ${num(y + 6)} m ${num(x + 18)} ${num(y + 6)} l ${num(x + 18)} ${num(y + 18)} l ${num(x + 2)} ${num(y + 18)} l h ` +
    `${num(x + 5)} ${num(y + 6)} m ${num(x + 4)} ${num(y + 2)} l ${num(x + 9)} ${num(y + 6)} l B\n` +
    `${num(x + 5)} ${num(y + 14)} m ${num(x + 15)} ${num(y + 14)} l ${num(x + 5)} ${num(y + 10)} m ${num(x + 13)} ${num(y + 10)} l S\n`;
  addAnnot(doc, page, dict, makeAppearance(doc, r, ops));
}

function ellipsePath(x: number, y: number, w: number, h: number) {
  const k = 0.5523;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = w / 2;
  const ry = h / 2;
  return (
    `${num(cx + rx)} ${num(cy)} m ` +
    `${num(cx + rx)} ${num(cy + ry * k)} ${num(cx + rx * k)} ${num(cy + ry)} ${num(cx)} ${num(cy + ry)} c ` +
    `${num(cx - rx * k)} ${num(cy + ry)} ${num(cx - rx)} ${num(cy + ry * k)} ${num(cx - rx)} ${num(cy)} c ` +
    `${num(cx - rx)} ${num(cy - ry * k)} ${num(cx - rx * k)} ${num(cy - ry)} ${num(cx)} ${num(cy - ry)} c ` +
    `${num(cx + rx * k)} ${num(cy - ry)} ${num(cx + rx)} ${num(cy - ry * k)} ${num(cx + rx)} ${num(cy)} c h `
  );
}

function shape(doc: PDFDocument, page: PDFPage, o: ShapeOverlay) {
  const lw = Math.max(0.25, o.width);
  if (o.shape === 'line' || o.shape === 'arrow') {
    const x1 = o.rect.x;
    const y1 = o.rect.y;
    const x2 = o.rect.x + o.rect.w;
    const y2 = o.rect.y + o.rect.h;
    const pad = lw * 4 + 4;
    const bbox = { x: Math.min(x1, x2) - pad, y: Math.min(y1, y2) - pad, w: Math.abs(x2 - x1) + 2 * pad, h: Math.abs(y2 - y1) + 2 * pad };
    const dict = baseAnnot(doc, page, 'Line', bbox, o.stroke, o.opacity);
    dict.set(PDFName.of('L'), doc.context.obj([x1, y1, x2, y2]));
    dict.set(PDFName.of('BS'), doc.context.obj({ W: lw }));
    let ops = `${rgb(o.stroke)} RG ${rgb(o.stroke)} rg ${num(lw)} w 1 J 1 j ${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S\n`;
    if (o.shape === 'arrow') {
      dict.set(PDFName.of('LE'), doc.context.obj(['None', 'OpenArrow']));
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const len = Math.max(6, lw * 4);
      const a1 = ang + Math.PI - 0.45;
      const a2 = ang + Math.PI + 0.45;
      ops += `${num(x2 + Math.cos(a1) * len)} ${num(y2 + Math.sin(a1) * len)} m ${num(x2)} ${num(y2)} l ${num(x2 + Math.cos(a2) * len)} ${num(y2 + Math.sin(a2) * len)} l S\n`;
    }
    addAnnot(doc, page, dict, makeAppearance(doc, bbox, ops, { opacity: o.opacity }));
    return;
  }
  const r = { x: Math.min(o.rect.x, o.rect.x + o.rect.w), y: Math.min(o.rect.y, o.rect.y + o.rect.h), w: Math.abs(o.rect.w), h: Math.abs(o.rect.h) };
  const bbox = { x: r.x - lw, y: r.y - lw, w: r.w + 2 * lw, h: r.h + 2 * lw };
  const dict = baseAnnot(doc, page, o.shape === 'rect' ? 'Square' : 'Circle', bbox, o.stroke, o.opacity);
  dict.set(PDFName.of('BS'), doc.context.obj({ W: lw }));
  dict.set(PDFName.of('RD'), doc.context.obj([lw, lw, lw, lw]));
  if (o.fill) dict.set(PDFName.of('IC'), doc.context.obj(o.fill));
  const path = o.shape === 'rect' ? `${num(r.x)} ${num(r.y)} ${num(r.w)} ${num(r.h)} re ` : ellipsePath(r.x, r.y, r.w, r.h);
  const paint = o.fill ? 'B' : 'S';
  const ops = `${rgb(o.stroke)} RG ${o.fill ? rgb(o.fill) + ' rg ' : ''}${num(lw)} w ${path}${paint}\n`;
  addAnnot(doc, page, dict, makeAppearance(doc, bbox, ops, { opacity: o.opacity }));
}

function ink(doc: PDFDocument, page: PDFPage, o: InkOverlay) {
  const pts = o.paths.flat();
  if (!pts.length) return;
  const lw = Math.max(0.25, o.width);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const bbox = { x: Math.min(...xs) - lw, y: Math.min(...ys) - lw, w: Math.max(...xs) - Math.min(...xs) + 2 * lw, h: Math.max(...ys) - Math.min(...ys) + 2 * lw };
  const dict = baseAnnot(doc, page, 'Ink', bbox, o.color, o.opacity);
  dict.set(PDFName.of('InkList'), doc.context.obj(o.paths.map((p) => p.flat().map((v) => Math.round(v * 100) / 100))));
  dict.set(PDFName.of('BS'), doc.context.obj({ W: lw }));
  let ops = `${rgb(o.color)} RG ${num(lw)} w 1 J 1 j\n`;
  for (const p of o.paths) {
    if (!p.length) continue;
    ops += `${num(p[0][0])} ${num(p[0][1])} m `;
    if (p.length === 1) ops += `${num(p[0][0] + 0.01)} ${num(p[0][1])} l `;
    for (let i = 1; i < p.length; i++) ops += `${num(p[i][0])} ${num(p[i][1])} l `;
    ops += 'S\n';
  }
  addAnnot(doc, page, dict, makeAppearance(doc, bbox, ops, { opacity: o.opacity }));
}

/** Applies all overlays to `doc`. Caller must call fonts.finalize() and save. */
export async function applyOverlays(doc: PDFDocument, overlays: Overlay[], fonts: FontSession, resolve: FontResolver) {
  const content = new Map<number, string>();
  const pages = doc.getPages();
  for (const o of overlays) {
    const page = pages[o.page];
    if (!page) continue;
    switch (o.kind) {
      case 'text':
        if (o.text.trim()) content.set(o.page, (content.get(o.page) ?? '') + (await drawText(doc, page, o, fonts, resolve)));
        break;
      case 'image':
        content.set(o.page, (content.get(o.page) ?? '') + (await drawImage(doc, page, o)));
        break;
      case 'highlight':
      case 'underline':
      case 'strikeout':
        if (o.quads.length) markup(doc, page, o);
        break;
      case 'note':
        note(doc, page, o);
        break;
      case 'shape':
        shape(doc, page, o);
        break;
      case 'ink':
        ink(doc, page, o);
        break;
    }
  }
  for (const [pi, ops] of content) {
    const page = pages[pi];
    isolatePageContent(doc, page);
    appendPageContent(doc, page, ops);
  }
}

// ---------- existing annotations ----------

export function parsePdfjsRef(id: string): { num: number; gen: number } | null {
  const m = /^(\d+)R(\d*)$/.exec(id);
  if (!m) return null;
  return { num: Number(m[1]), gen: m[2] ? Number(m[2]) : 0 };
}

function findAnnot(doc: PDFDocument, pageIndex: number, id: string): { arr: PDFArray; index: number; dict: PDFDict } | null {
  const ref = parsePdfjsRef(id);
  if (!ref) return null;
  const page = doc.getPage(pageIndex);
  const annots = page.node.Annots();
  if (!annots) return null;
  for (let i = 0; i < annots.size(); i++) {
    const it = annots.get(i);
    if (it instanceof PDFRef && it.objectNumber === ref.num && it.generationNumber === ref.gen) {
      const dict = doc.context.lookup(it, PDFDict);
      return { arr: annots, index: i, dict };
    }
  }
  return null;
}

export function deleteAnnotation(doc: PDFDocument, pageIndex: number, id: string): boolean {
  const f = findAnnot(doc, pageIndex, id);
  if (!f) return false;
  // also remove an attached popup
  const popup = f.dict.get(PDFName.of('Popup'));
  f.arr.remove(f.index);
  if (popup instanceof PDFRef) {
    for (let i = f.arr.size() - 1; i >= 0; i--) {
      const it = f.arr.get(i);
      if (it instanceof PDFRef && it.objectNumber === popup.objectNumber) f.arr.remove(i);
    }
  }
  return true;
}

export function setAnnotationContents(doc: PDFDocument, pageIndex: number, id: string, text: string): boolean {
  const f = findAnnot(doc, pageIndex, id);
  if (!f) return false;
  f.dict.set(PDFName.of('Contents'), PDFHexString.fromText(text));
  f.dict.set(PDFName.of('M'), PDFString.of(pdfDate()));
  return true;
}

