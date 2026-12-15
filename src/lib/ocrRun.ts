// Runs OCR (tesseract.js, fully offline: worker, core and language data are bundled with the app)
// and adds an invisible text layer to the PDF.
import { createWorker } from 'tesseract.js';
import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist';
import { addOcrTextLayer, createGlyphlessFont, OcrWord } from './ocr';
import { visualMatrix } from './pageOps';
import { getPageText, PDFDocumentProxy } from './pdfjsView';
import { assetUrl } from './platform';

type TWorker = Awaited<ReturnType<typeof createWorker>>;
let workerP: Promise<TWorker> | null = null;
let workerLang = '';
let progressCb: ((p: number) => void) | null = null;

async function getWorker(lang: string): Promise<TWorker> {
  if (workerP && workerLang === lang) return workerP;
  if (workerP) {
    try {
      (await workerP).terminate();
    } catch {
      /* ignore */
    }
  }
  workerLang = lang;
  workerP = createWorker(lang.split('+'), 1, {
    workerPath: assetUrl('tesseract/worker.min.js'),
    corePath: assetUrl('tesseract/core'),
    langPath: assetUrl('tesseract/lang'),
    gzip: false,
    cacheMethod: 'none',
    workerBlobURL: false,
    logger: (m: { status: string; progress: number }) => {
      if (m.status === 'recognizing text') progressCb?.(m.progress);
    },
  }).catch((e: unknown) => {
    workerP = null;
    throw new Error('OCRエンジンを起動できません（言語データが同梱されていない可能性があります）: ' + String((e as Error)?.message ?? e));
  });
  return workerP;
}

export async function terminateOcr() {
  if (workerP) {
    try {
      (await workerP).terminate();
    } catch {
      /* ignore */
    }
    workerP = null;
  }
}

export interface OcrOptions {
  pages: number[]; // 0-based
  lang: string;
  dpi: number;
  skipTextPages: boolean;
}

export async function runOcr(
  pdf: PDFDocumentProxy,
  bytes: Uint8Array,
  opts: OcrOptions,
  onProgress: (r: number, msg: string) => void,
  signal: { cancelled: boolean },
): Promise<{ bytes: Uint8Array; processed: number; skipped: number; words: number }> {
  const worker = await getWorker(opts.lang);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const fontRef = createGlyphlessFont(doc);
  let processed = 0;
  let skipped = 0;
  let words = 0;
  for (let k = 0; k < opts.pages.length; k++) {
    if (signal.cancelled) throw new Error('OCRをキャンセルしました');
    const pi = opts.pages[k];
    const base = k / opts.pages.length;
    const step = 1 / opts.pages.length;
    if (opts.skipTextPages) {
      const items = await getPageText(pdf, pi + 1);
      if (items.some((i) => i.str.trim().length > 0)) {
        skipped++;
        continue;
      }
    }
    onProgress(base, `${pi + 1}ページを画像化しています`);
    const page = await pdf.getPage(pi + 1);
    let vp = page.getViewport({ scale: opts.dpi / 72 });
    const maxPx = 30_000_000;
    if (vp.width * vp.height > maxPx) vp = page.getViewport({ scale: (opts.dpi / 72) * Math.sqrt(maxPx / (vp.width * vp.height)) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
    await page.render({ canvas, canvasContext: ctx, viewport: vp, annotationMode: pdfjs.AnnotationMode.DISABLE, background: '#ffffff' }).promise;
    progressCb = (p) => onProgress(base + step * p, `${pi + 1}ページの文字を認識しています`);
    const res = await worker.recognize(canvas);
    progressCb = null;
    canvas.width = canvas.height = 0;
    const data = res.data as unknown as { words?: { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }[] };
    const out: OcrWord[] = [];
    for (const w of data.words ?? []) {
      if (!w.text.trim() || w.confidence < 20) continue;
      const [ax, ay] = vp.convertToPdfPoint(w.bbox.x0, w.bbox.y0) as [number, number];
      const [bx, by] = vp.convertToPdfPoint(w.bbox.x1, w.bbox.y1) as [number, number];
      out.push({ text: w.text, x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay), confidence: w.confidence });
    }
    if (out.length) addOcrTextLayer(doc, pi, out, fontRef, visualMatrix(doc.getPage(pi)));
    words += out.length;
    processed++;
  }
  onProgress(1, '保存しています');
  return { bytes: await doc.save({ useObjectStreams: true }), processed, skipped, words };
}
