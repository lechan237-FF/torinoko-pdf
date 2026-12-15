// Page-level operations on pdf-lib documents.
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFPage, PDFRef } from 'pdf-lib';
import { num } from './bytes';
import { addFontToPage, FontSession, FontSpec } from './fonts';
import { appendPageContent, isolatePageContent } from './pdfUtil';
import type { RGB } from './types';

export const PAGE_SIZES: Record<string, [number, number]> = {
  A3: [841.89, 1190.55],
  A4: [595.28, 841.89],
  A5: [419.53, 595.28],
  B4: [728.5, 1031.81],
  B5: [515.91, 728.5],
  Letter: [612, 792],
  Legal: [612, 1008],
};

export function checkIndices(doc: PDFDocument, idx: number[]) {
  const n = doc.getPageCount();
  for (const i of idx) if (!Number.isInteger(i) || i < 0 || i >= n) throw new Error(`ページ番号が範囲外です: ${i + 1}`);
}

export function addBlankPage(doc: PDFDocument, at: number, size?: [number, number]) {
  const n = doc.getPageCount();
  const ref = n ? doc.getPage(Math.min(Math.max(at - 1, 0), n - 1)) : null;
  const s = size ?? (ref ? ([ref.getWidth(), ref.getHeight()] as [number, number]) : PAGE_SIZES.A4);
  doc.insertPage(Math.min(Math.max(at, 0), n), s);
}

export function deletePages(doc: PDFDocument, indices: number[]) {
  checkIndices(doc, indices);
  if (new Set(indices).size >= doc.getPageCount()) throw new Error('すべてのページを削除することはできません');
  for (const i of [...new Set(indices)].sort((a, b) => b - a)) doc.removePage(i);
}

export async function duplicatePages(doc: PDFDocument, indices: number[]) {
  checkIndices(doc, indices);
  const sorted = [...new Set(indices)].sort((a, b) => b - a);
  for (const i of sorted) {
    const [copy] = await doc.copyPages(doc, [i]);
    doc.insertPage(i + 1, copy);
  }
}

/** order = new sequence of old page indices (a permutation). */
export function reorderPages(doc: PDFDocument, order: number[]) {
  const n = doc.getPageCount();
  if (order.length !== n || new Set(order).size !== n || order.some((i) => i < 0 || i >= n)) throw new Error('ページ順序が不正です');
  const pages = doc.getPages();
  for (let i = n - 1; i >= 0; i--) doc.removePage(i);
  order.forEach((old, k) => doc.insertPage(k, pages[old]));
}

/** Moves the given pages so that they start at `target` (index in the original numbering). */
export function movePages(doc: PDFDocument, indices: number[], target: number) {
  const n = doc.getPageCount();
  const set = new Set(indices);
  const rest = [...Array(n).keys()].filter((i) => !set.has(i));
  const moving = [...set].sort((a, b) => a - b);
  const before = [...Array(Math.min(target, n)).keys()].filter((i) => !set.has(i)).length;
  const order = [...rest.slice(0, before), ...moving, ...rest.slice(before)];
  reorderPages(doc, order);
}

export function rotatePages(doc: PDFDocument, indices: number[], delta: number) {
  checkIndices(doc, indices);
  for (const i of indices) {
    const p = doc.getPage(i);
    const a = (((p.getRotation().angle + delta) % 360) + 360) % 360;
    p.setRotation(degrees(a));
  }
}

export async function extractPages(doc: PDFDocument, indices: number[]): Promise<PDFDocument> {
  checkIndices(doc, indices);
  const out = await PDFDocument.create();
  const pages = await out.copyPages(doc, indices);
  pages.forEach((p) => out.addPage(p));
  return out;
}

export async function mergeDocuments(docs: PDFDocument[]): Promise<PDFDocument> {
  const out = await PDFDocument.create();
  for (const d of docs) {
    const pages = await out.copyPages(d, d.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  return out;
}

/** Parses "1-3, 5, 8-" style ranges (1-based) into 0-based index arrays. */
export function parseRanges(input: string, pageCount: number): number[][] {
  const groups: number[][] = [];
  for (const part of input.split(/[,、\s]+/).filter(Boolean)) {
    const m = /^(\d*)\s*[-~〜]\s*(\d*)$/.exec(part);
    let a: number, b: number;
    if (m) {
      a = m[1] ? parseInt(m[1], 10) : 1;
      b = m[2] ? parseInt(m[2], 10) : pageCount;
    } else if (/^\d+$/.test(part)) a = b = parseInt(part, 10);
    else throw new Error(`ページ範囲を解釈できません: ${part}`);
    if (a < 1 || b > pageCount || a > b) throw new Error(`ページ範囲が不正です: ${part}（全${pageCount}ページ）`);
    const g: number[] = [];
    for (let i = a; i <= b; i++) g.push(i - 1);
    groups.push(g);
  }
  if (!groups.length) throw new Error('ページ範囲を入力してください');
  return groups;
}

export async function splitDocument(doc: PDFDocument, mode: { everyN?: number; ranges?: number[][] }): Promise<PDFDocument[]> {
  const n = doc.getPageCount();
  let groups: number[][] = [];
  if (mode.ranges) groups = mode.ranges;
  else {
    const k = Math.max(1, Math.floor(mode.everyN ?? 1));
    for (let i = 0; i < n; i += k) groups.push([...Array(Math.min(k, n - i)).keys()].map((x) => x + i));
  }
  const out: PDFDocument[] = [];
  for (const g of groups) out.push(await extractPages(doc, g));
  return out;
}

export async function insertPagesFrom(doc: PDFDocument, src: PDFDocument, indices: number[], at: number) {
  checkIndices(src, indices);
  const copies = await doc.copyPages(src, indices);
  let pos = Math.min(Math.max(at, 0), doc.getPageCount());
  for (const p of copies) doc.insertPage(pos++, p);
}

function transformAnnotations(doc: PDFDocument, page: PDFPage, f: (x: number, y: number) => [number, number], s: number) {
  const annots = page.node.Annots();
  if (!annots) return;
  const mapArr = (arr: PDFArray | undefined, pairs: boolean) => {
    if (!arr) return;
    const vals = arr.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : 0));
    if (pairs) {
      for (let i = 0; i + 1 < vals.length; i += 2) {
        const [x, y] = f(vals[i], vals[i + 1]);
        arr.set(i, PDFNumber.of(x));
        arr.set(i + 1, PDFNumber.of(y));
      }
    }
  };
  for (let i = 0; i < annots.size(); i++) {
    const d = doc.context.lookup(annots.get(i));
    if (!(d instanceof PDFDict)) continue;
    const look = (k: string) => {
      const v = d.get(PDFName.of(k));
      const r = v instanceof PDFRef ? doc.context.lookup(v) : v;
      return r instanceof PDFArray ? r : undefined;
    };
    const rect = look('Rect');
    if (rect && rect.size() === 4) {
      const v = rect.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0));
      const [x0, y0] = f(v[0], v[1]);
      const [x1, y1] = f(v[2], v[3]);
      d.set(PDFName.of('Rect'), doc.context.obj([Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]));
    }
    mapArr(look('QuadPoints'), true);
    mapArr(look('L'), true);
    mapArr(look('Vertices'), true);
    const inkList = look('InkList');
    if (inkList) for (let k = 0; k < inkList.size(); k++) mapArr(doc.context.lookup(inkList.get(k)) as PDFArray | undefined, true);
    void s;
  }
}

/** Changes the page size; content is scaled to fit and centred (mode 'fit') or kept at 100% and centred ('center'). */
export function resizePages(doc: PDFDocument, indices: number[], size: [number, number], mode: 'fit' | 'center' = 'fit') {
  checkIndices(doc, indices);
  for (const i of indices) {
    const p = doc.getPage(i);
    const mb = p.getMediaBox();
    const rot = p.getRotation().angle % 180 !== 0;
    const [W, H] = rot ? [size[1], size[0]] : size;
    const s = mode === 'fit' ? Math.min(W / mb.width, H / mb.height) : 1;
    const dx = (W - mb.width * s) / 2;
    const dy = (H - mb.height * s) / 2;
    p.translateContent(-mb.x, -mb.y);
    if (s !== 1) p.scaleContent(s, s);
    p.translateContent(dx, dy);
    transformAnnotations(doc, p, (x, y) => [dx + s * (x - mb.x), dy + s * (y - mb.y)], s);
    p.setMediaBox(0, 0, W, H);
    p.node.delete(PDFName.of('CropBox'));
    p.node.delete(PDFName.of('TrimBox'));
    p.node.delete(PDFName.of('BleedBox'));
    p.node.delete(PDFName.of('ArtBox'));
  }
}

/** Adds (positive) or trims (negative) margins in points, relative to what is visible. */
export function adjustMargins(doc: PDFDocument, indices: number[], m: { top: number; right: number; bottom: number; left: number }) {
  checkIndices(doc, indices);
  for (const i of indices) {
    const p = doc.getPage(i);
    const box = p.getCropBox();
    const rot = ((p.getRotation().angle % 360) + 360) % 360;
    // convert visual margins to user-space margins according to rotation
    let { top, right, bottom, left } = m;
    if (rot === 90) [top, right, bottom, left] = [m.left, m.top, m.right, m.bottom];
    else if (rot === 180) [top, right, bottom, left] = [m.bottom, m.left, m.top, m.right];
    else if (rot === 270) [top, right, bottom, left] = [m.right, m.bottom, m.left, m.top];
    const x0 = box.x - left;
    const y0 = box.y - bottom;
    const w = box.width + left + right;
    const h = box.height + top + bottom;
    if (w < 10 || h < 10) throw new Error('余白を小さくしすぎたため、ページが小さくなりすぎます');
    p.setMediaBox(x0, y0, w, h);
    p.setCropBox(x0, y0, w, h);
  }
}

export type NumberPosition = 'bottom-center' | 'bottom-right' | 'bottom-left' | 'top-center' | 'top-right' | 'top-left';

/** Maps a point in visual (as displayed, rotation applied) page coordinates to user space. */
export function visualToUser(page: PDFPage, vx: number, vy: number): [number, number] {
  const b = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const W = b.width;
  const H = b.height;
  let ux = vx,
    uy = vy;
  if (rot === 90) [ux, uy] = [W - vy, vx];
  else if (rot === 180) [ux, uy] = [W - vx, H - vy];
  else if (rot === 270) [ux, uy] = [vy, H - vx];
  return [ux + b.x, uy + b.y];
}

export function userToVisual(page: PDFPage, ux: number, uy: number): [number, number] {
  const b = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const x = ux - b.x;
  const y = uy - b.y;
  if (rot === 90) return [y, b.width - x];
  if (rot === 180) return [b.width - x, b.height - y];
  if (rot === 270) return [b.height - y, x];
  return [x, y];
}

export function userRectToVisual(page: PDFPage, r: { x: number; y: number; w: number; h: number }) {
  const [ax, ay] = userToVisual(page, r.x, r.y);
  const [bx, by] = userToVisual(page, r.x + r.w, r.y + r.h);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

export function visualMatrix(page: PDFPage): [number, number, number, number] {
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  if (rot === 90) return [0, 1, -1, 0];
  if (rot === 180) return [-1, 0, 0, -1];
  if (rot === 270) return [0, -1, 1, 0];
  return [1, 0, 0, 1];
}

export function visualSize(page: PDFPage): [number, number] {
  const b = page.getCropBox();
  return page.getRotation().angle % 180 === 0 ? [b.width, b.height] : [b.height, b.width];
}

export async function addPageNumbers(
  doc: PDFDocument,
  opts: { indices: number[]; format: string; position: NumberPosition; size: number; margin: number; startAt: number; color: RGB; font: FontSpec },
  fonts: FontSession,
) {
  checkIndices(doc, opts.indices);
  const font = await fonts.get(opts.font);
  const total = doc.getPageCount();
  let n = opts.startAt;
  for (const i of [...opts.indices].sort((a, b) => a - b)) {
    const page = doc.getPage(i);
    const label = opts.format.replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(total));
    n++;
    const miss = font.missing(label);
    if (miss.length) throw new Error(`フォントで表示できない文字があります: ${miss.join(' ')}`);
    const [vw, vh] = visualSize(page);
    const tw = font.width(label, opts.size);
    const [pos, vert] = [opts.position.split('-')[1], opts.position.split('-')[0]];
    const vx = pos === 'left' ? opts.margin : pos === 'right' ? vw - opts.margin - tw : (vw - tw) / 2;
    const vy = vert === 'top' ? vh - opts.margin - opts.size : opts.margin;
    const [ux, uy] = visualToUser(page, vx, vy);
    const [a, b, c, d] = visualMatrix(page);
    const res = addFontToPage(page, font);
    isolatePageContent(doc, page);
    appendPageContent(
      doc,
      page,
      `q BT /${res} ${num(opts.size)} Tf ${num(opts.color[0])} ${num(opts.color[1])} ${num(opts.color[2])} rg ${a} ${b} ${c} ${d} ${num(ux)} ${num(uy)} Tm <${font.encode(label)}> Tj ET Q\n`,
    );
  }
}

export interface DocInfo {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  created?: string;
  modified?: string;
  version: string;
  pageCount: number;
  pageSizes: { w: number; h: number; rotation: number }[];
}

export function getDocInfo(doc: PDFDocument, bytes: Uint8Array): DocInfo {
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  const v = /%PDF-(\d\.\d)/.exec(head);
  const safe = <T,>(f: () => T): T | undefined => {
    try {
      return f();
    } catch {
      return undefined;
    }
  };
  return {
    title: safe(() => doc.getTitle()),
    author: safe(() => doc.getAuthor()),
    subject: safe(() => doc.getSubject()),
    keywords: safe(() => doc.getKeywords()),
    creator: safe(() => doc.getCreator()),
    producer: safe(() => doc.getProducer()),
    created: safe(() => doc.getCreationDate()?.toLocaleString('ja-JP')),
    modified: safe(() => doc.getModificationDate()?.toLocaleString('ja-JP')),
    version: v ? v[1] : '不明',
    pageCount: doc.getPageCount(),
    pageSizes: doc.getPages().map((p) => {
      const b = p.getCropBox();
      return { w: b.width, h: b.height, rotation: p.getRotation().angle };
    }),
  };
}

export function setDocInfo(doc: PDFDocument, info: { title?: string; author?: string; subject?: string; keywords?: string }) {
  if (info.title !== undefined) doc.setTitle(info.title);
  if (info.author !== undefined) doc.setAuthor(info.author);
  if (info.subject !== undefined) doc.setSubject(info.subject);
  if (info.keywords !== undefined) doc.setKeywords(info.keywords.split(/[,、]\s*/).filter(Boolean));
}
