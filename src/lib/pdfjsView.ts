// pdf.js integration: loading, rendering, text extraction and search.
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { assetUrl } from './platform';
import type { Rect } from './types';

let configured = false;
function configure() {
  if (configured) return;
  configured = true;
  pdfjs.GlobalWorkerOptions.workerSrc = assetUrl('pdfjs/pdf.worker.min.mjs');
}

export class PasswordRequiredError extends Error {
  constructor(readonly incorrect: boolean) {
    super(incorrect ? 'パスワードが違います' : 'パスワードが必要です');
  }
}

export interface LoadHandle {
  promise: Promise<PDFDocumentProxy>;
  cancel(): void;
}

export function loadPdf(data: Uint8Array, password?: string, onProgress?: (ratio: number) => void): LoadHandle {
  configure();
  const task = pdfjs.getDocument({
    data: data.slice(), // pdf.js transfers the buffer to the worker
    password,
    cMapUrl: assetUrl('pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: assetUrl('pdfjs/standard_fonts/'),
    wasmUrl: assetUrl('pdfjs/wasm/'),
    iccUrl: assetUrl('pdfjs/iccs/'),
    enableXfa: false,
    stopAtErrors: false,
    maxImageSize: 100_000_000,
    useSystemFonts: true,
  });
  if (onProgress) task.onProgress = (p: { loaded: number; total: number }) => p.total && onProgress(p.loaded / p.total);
  const promise = task.promise.catch((e: unknown) => {
    const err = e as { name?: string; code?: number; message?: string };
    if (err?.name === 'PasswordException') throw new PasswordRequiredError(err.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    if (err?.name === 'InvalidPDFException') throw new Error('PDFファイルとして読み込めません。ファイルが壊れているか、PDFではない可能性があります。');
    if (err?.name === 'AbortException' || /destroyed|aborted/i.test(err?.message ?? '')) throw new Error('読み込みをキャンセルしました');
    throw new Error('PDFを開けませんでした: ' + (err?.message ?? String(e)));
  });
  return { promise, cancel: () => void task.destroy() };
}

export interface RenderOpts {
  scale: number;
  rotation?: number; // extra view rotation
  annotations?: boolean;
  background?: string;
}

export async function renderPage(page: PDFPageProxy, canvas: HTMLCanvasElement, opts: RenderOpts, signal?: { cancelled: boolean }) {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const viewport = page.getViewport({ scale: opts.scale * dpr, rotation: ((page.rotate + (opts.rotation ?? 0)) % 360 + 360) % 360 });
  // guard against gigantic canvases
  const maxPixels = 40_000_000;
  let vp = viewport;
  if (vp.width * vp.height > maxPixels) {
    const f = Math.sqrt(maxPixels / (vp.width * vp.height));
    vp = page.getViewport({ scale: opts.scale * dpr * f, rotation: viewport.rotation });
  }
  canvas.width = Math.max(1, Math.floor(vp.width));
  canvas.height = Math.max(1, Math.floor(vp.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('描画領域を確保できません');
  const task = page.render({
    canvas,
    canvasContext: ctx,
    viewport: vp,
    annotationMode: opts.annotations === false ? pdfjs.AnnotationMode.DISABLE : pdfjs.AnnotationMode.ENABLE,
    background: opts.background ?? '#ffffff',
  });
  if (signal) {
    const t = setInterval(() => signal.cancelled && task.cancel(), 50);
    try {
      await task.promise;
    } finally {
      clearInterval(t);
    }
  } else await task.promise;
}

export async function renderToBlob(page: PDFPageProxy, dpi: number, type: 'image/png' | 'image/jpeg', quality = 0.9): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const viewport = page.getViewport({ scale: dpi / 72 });
  const max = 16384;
  const f = Math.min(1, max / viewport.width, max / viewport.height, Math.sqrt(160_000_000 / (viewport.width * viewport.height)));
  const vp = f < 1 ? page.getViewport({ scale: (dpi / 72) * f }) : viewport;
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  await page.render({ canvas, canvasContext: ctx, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE, background: '#ffffff' }).promise;
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, type, quality));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('画像の生成に失敗しました');
  return blob;
}

// ---------------- text ----------------

export interface TextItemLite {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

const textCache = new WeakMap<PDFDocumentProxy, Map<number, TextItemLite[]>>();

export async function getPageText(doc: PDFDocumentProxy, pageNo: number): Promise<TextItemLite[]> {
  let m = textCache.get(doc);
  if (!m) {
    m = new Map();
    textCache.set(doc, m);
  }
  const cached = m.get(pageNo);
  if (cached) return cached;
  const page = await doc.getPage(pageNo);
  const tc = await page.getTextContent();
  const items: TextItemLite[] = [];
  for (const it of tc.items as unknown[]) {
    const t = it as Partial<TextItemLite>;
    if (typeof t.str !== 'string') continue;
    items.push({ str: t.str, transform: t.transform ?? [1, 0, 0, 1, 0, 0], width: t.width ?? 0, height: t.height ?? 0, hasEOL: !!t.hasEOL });
  }
  m.set(pageNo, items);
  return items;
}

export async function extractAllText(doc: PDFDocumentProxy, onProgress?: (p: number) => void): Promise<string> {
  const parts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const items = await getPageText(doc, i);
    parts.push(`--- ${i} ---\n` + items.map((t) => t.str + (t.hasEOL ? '\n' : '')).join(''));
    onProgress?.(i / doc.numPages);
  }
  return parts.join('\n\n');
}

export function normalizeForSearch(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

export interface SearchHit {
  page: number; // 0-based
  rects: Rect[]; // PDF user space
  context: string;
}

/** Rect of a sub-range of a text item, in user space. */
export function itemSubRect(it: TextItemLite, start: number, end: number): Rect {
  const [a, b, c, d, e, f] = it.transform;
  const len = Math.max(1, it.str.length);
  const fontH = Math.hypot(c, d) || it.height || 10;
  const angle = Math.atan2(b, a);
  const w = it.width || fontH * 0.5 * len;
  const x0 = (w * start) / len;
  const x1 = (w * end) / len;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const pts = [
    [x0, -fontH * 0.2],
    [x1, -fontH * 0.2],
    [x0, fontH * 0.9],
    [x1, fontH * 0.9],
  ].map(([x, y]) => [e + x * cos - y * sin, f + x * sin + y * cos]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

export async function searchDocument(
  doc: PDFDocumentProxy,
  query: string,
  opts: { signal?: { cancelled: boolean }; onProgress?: (p: number) => void; maxHits?: number } = {},
): Promise<SearchHit[]> {
  const q = normalizeForSearch(query.trim());
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    if (opts.signal?.cancelled) break;
    const items = await getPageText(doc, p);
    // concatenate with mapping to items
    let text = '';
    const map: { item: number; off: number }[] = [];
    items.forEach((it, idx) => {
      const n = normalizeForSearch(it.str);
      // NFKC can change length; map proportionally per char of normalized string
      for (let k = 0; k < n.length; k++) map.push({ item: idx, off: Math.min(it.str.length - 1, Math.floor((k * it.str.length) / Math.max(1, n.length))) });
      text += n;
      if (it.hasEOL) {
        // a line break can split a word; do not insert characters to allow cross-line matches of CJK text
      }
    });
    let from = 0;
    while (true) {
      const at = text.indexOf(q, from);
      if (at < 0) break;
      from = at + Math.max(1, q.length);
      const rects: Rect[] = [];
      let k = at;
      while (k < at + q.length) {
        const item = map[k].item;
        const startOff = map[k].off;
        let endK = k;
        while (endK + 1 < at + q.length && map[endK + 1].item === item) endK++;
        rects.push(itemSubRect(items[item], startOff, map[endK].off + 1));
        k = endK + 1;
      }
      const ctxStart = Math.max(0, at - 15);
      hits.push({ page: p - 1, rects, context: (ctxStart > 0 ? '…' : '') + text.slice(ctxStart, at + q.length + 25) });
      if (hits.length >= (opts.maxHits ?? 5000)) return hits;
    }
    opts.onProgress?.(p / doc.numPages);
  }
  return hits;
}

export type { PDFDocumentProxy, PDFPageProxy };
export const AnnotationMode = pdfjs.AnnotationMode;
