// Browser-side image helpers (decode/convert/scale) used for image insertion, image→PDF and compression.
import { PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import { PAGE_SIZES } from './pageOps';

export interface NormImage {
  data: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  w: number;
  h: number;
}

function isPng(b: Uint8Array) {
  return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
}
function isJpeg(b: Uint8Array) {
  return b[0] === 0xff && b[1] === 0xd8;
}

/** EXIF orientation of a JPEG (1 = normal). */
export function jpegOrientation(b: Uint8Array): number {
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) {
      const t = i + 10;
      const le = b[t] === 0x49;
      const r16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const r32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
      const ifd = t + r32(t + 4);
      const n = r16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (e + 12 > b.length) break;
        if (r16(e) === 0x0112) return r16(e + 8);
      }
      return 1;
    }
    if (marker === 0xda) return 1;
    i += 2 + len;
  }
  return 1;
}

async function toCanvasImage(bytes: Uint8Array, mime: string, maxDim = 8000) {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime || 'application/octet-stream' }));
  let w = bmp.width;
  let h = bmp.height;
  const f = Math.min(1, maxDim / Math.max(w, h));
  w = Math.max(1, Math.round(w * f));
  h = Math.max(1, Math.round(h * f));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return c;
}

async function canvasBytes(c: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', q = 0.9): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, q));
  if (!blob) throw new Error('画像の変換に失敗しました');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Accepts PNG/JPEG/GIF/BMP/WebP/(TIFF if the engine supports it) and returns PNG or JPEG bytes. */
export async function normalizeImage(bytes: Uint8Array, nameOrMime: string): Promise<NormImage> {
  if (bytes.length === 0) throw new Error('空の画像ファイルです');
  if (bytes.length > 200 * 1024 * 1024) throw new Error('画像ファイルが大きすぎます（200MBまで）');
  const lower = nameOrMime.toLowerCase();
  const mime = isPng(bytes) ? 'image/png' : isJpeg(bytes) ? 'image/jpeg' : lower.endsWith('.webp') ? 'image/webp' : lower.endsWith('.gif') ? 'image/gif' : lower.endsWith('.bmp') ? 'image/bmp' : lower.match(/\.tiff?$/) ? 'image/tiff' : '';
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
  } catch {
    throw new Error('この画像形式は読み込めません（PNG / JPEG / GIF / BMP / WebP に対応）');
  }
  const w = bmp.width;
  const h = bmp.height;
  bmp.close();
  if (mime === 'image/png') return { data: bytes, mime, w, h };
  if (mime === 'image/jpeg' && jpegOrientation(bytes) === 1) {
    // CMYK/progressive JPEGs are embedded as-is (PDF supports DCT); only orientation needs fixing
    return { data: bytes, mime, w, h };
  }
  const c = await toCanvasImage(bytes, mime);
  const outMime = mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const data = await canvasBytes(c, outMime, 0.92);
  return { data, mime: outMime, w: c.width, h: c.height };
}

export async function imagesToPdf(images: NormImage[], opts: { page: 'fit' | keyof typeof PAGE_SIZES; margin: number; landscapeAuto: boolean }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const im of images) {
    const img = im.mime === 'image/png' ? await doc.embedPng(im.data) : await doc.embedJpg(im.data);
    let pw: number, ph: number;
    if (opts.page === 'fit') {
      // 96 dpi assumption → points
      pw = (im.w * 72) / 96 + 2 * opts.margin;
      ph = (im.h * 72) / 96 + 2 * opts.margin;
    } else {
      [pw, ph] = PAGE_SIZES[opts.page];
      if (opts.landscapeAuto && im.w > im.h) [pw, ph] = [ph, pw];
    }
    const page = doc.addPage([pw, ph]);
    const aw = pw - 2 * opts.margin;
    const ah = ph - 2 * opts.margin;
    const s = Math.min(aw / im.w, ah / im.h);
    const w = im.w * s;
    const h = im.h * s;
    page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }
  return doc.save();
}

/** Lossy recompression of JPEG images (DCTDecode) that are larger than `maxDim` pixels or can be shrunk. */
export async function recompressImages(bytes: Uint8Array, opts: { maxDim: number; quality: number }, onProgress?: (r: number) => void): Promise<{ bytes: Uint8Array; changed: number }> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const objs = doc.context.enumerateIndirectObjects();
  let changed = 0;
  let k = 0;
  for (const [ref, obj] of objs) {
    k++;
    if (k % 20 === 0) onProgress?.(k / objs.length);
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.get(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    const filter = d.get(PDFName.of('Filter'));
    const isDct = filter === PDFName.of('DCTDecode');
    if (!isDct) continue;
    if (d.get(PDFName.of('SMask')) || d.get(PDFName.of('Mask'))) continue;
    const cs = d.get(PDFName.of('ColorSpace'));
    if (cs !== PDFName.of('DeviceRGB') && cs !== PDFName.of('DeviceGray')) continue;
    const w = (d.get(PDFName.of('Width')) as PDFNumber | undefined)?.asNumber() ?? 0;
    const h = (d.get(PDFName.of('Height')) as PDFNumber | undefined)?.asNumber() ?? 0;
    if (!w || !h) continue;
    try {
      const c = await toCanvasImage(obj.contents, 'image/jpeg', opts.maxDim);
      if (cs === PDFName.of('DeviceGray')) {
        // keep colour space: canvas output is RGB, so convert dict accordingly
      }
      const out = await canvasBytes(c, 'image/jpeg', opts.quality);
      if (out.length < obj.contents.length * 0.95) {
        const nd = d.clone(doc.context);
        nd.set(PDFName.of('Width'), PDFNumber.of(c.width));
        nd.set(PDFName.of('Height'), PDFNumber.of(c.height));
        nd.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
        nd.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
        nd.set(PDFName.of('Length'), PDFNumber.of(out.length));
        nd.delete(PDFName.of('DecodeParms'));
        nd.delete(PDFName.of('Decode'));
        doc.context.assign(ref as PDFRef, PDFRawStream.of(nd, out));
        changed++;
      }
    } catch {
      /* leave image unchanged */
    }
  }
  return { bytes: await doc.save({ useObjectStreams: true }), changed };
}
