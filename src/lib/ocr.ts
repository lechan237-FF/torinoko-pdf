// OCR text layer support.
// Recognised words are written as invisible text (render mode 3) using a tiny "glyph-less"
// font, so the visual page stays unchanged while text becomes searchable/selectable/extractable.

import { PDFDocument, PDFName, PDFRef, PDFString } from 'pdf-lib';
import { num } from './bytes';
import { appendPageContent, isolatePageContent } from './pdfUtil';
import { buildSfnt } from './ttf';

export interface OcrWord {
  text: string;
  /** rectangle in PDF user space */
  x: number;
  y: number;
  w: number;
  h: number;
  confidence?: number;
}

function glyphlessTtf(): Uint8Array {
  const head = new Uint8Array(54);
  const hd = new DataView(head.buffer);
  hd.setUint32(0, 0x00010000);
  hd.setUint32(4, 0x00010000);
  hd.setUint32(12, 0x5f0f3cf5);
  hd.setUint16(16, 0x000b);
  hd.setUint16(18, 1000);
  hd.setInt16(40, 500);
  hd.setInt16(42, 1000);
  hd.setUint16(46, 8);
  hd.setInt16(48, 2);
  hd.setInt16(50, 1);
  const hhea = new Uint8Array(36);
  const hh = new DataView(hhea.buffer);
  hh.setUint32(0, 0x00010000);
  hh.setInt16(4, 1000);
  hh.setInt16(6, 0);
  hh.setUint16(10, 500);
  hh.setUint16(34, 1);
  const maxp = new Uint8Array(32);
  const mp = new DataView(maxp.buffer);
  mp.setUint32(0, 0x00010000);
  mp.setUint16(4, 2);
  mp.setUint16(14, 2);
  const hmtx = new Uint8Array(6);
  new DataView(hmtx.buffer).setUint16(0, 500);
  const loca = new Uint8Array(12);
  const glyf = new Uint8Array(4);
  const post = new Uint8Array(32);
  new DataView(post.buffer).setUint32(0, 0x00030000);
  return buildSfnt(
    new Map([
      ['head', head],
      ['hhea', hhea],
      ['maxp', maxp],
      ['hmtx', hmtx],
      ['loca', loca],
      ['glyf', glyf],
      ['post', post],
    ]),
  );
}

function identityToUnicode(): string {
  const ranges: string[] = [];
  for (let i = 0; i < 256; i++) {
    if (i >= 0xd8 && i <= 0xdf) continue; // UTF-16 surrogates are not mapped
    const hi = i.toString(16).padStart(2, '0').toUpperCase();
    ranges.push(`<${hi}00> <${hi}FF> <${hi}00>`);
  }
  let s =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
  for (let i = 0; i < ranges.length; i += 100) {
    const chunk = ranges.slice(i, i + 100);
    s += `${chunk.length} beginbfrange\n${chunk.join('\n')}\nendbfrange\n`;
  }
  return s + 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
}

export function createGlyphlessFont(doc: PDFDocument): PDFRef {
  const ctx = doc.context;
  const ttf = glyphlessTtf();
  const file = ctx.register(ctx.flateStream(ttf, { Length1: ttf.length }));
  const desc = ctx.register(
    ctx.obj({ Type: 'FontDescriptor', FontName: 'GlyphLessFont', Flags: 5, FontBBox: [0, 0, 500, 1000], ItalicAngle: 0, Ascent: 1000, Descent: 0, CapHeight: 1000, StemV: 80, FontFile2: file }),
  );
  const map = new Uint8Array(65536 * 2);
  for (let i = 1; i < map.length; i += 2) map[i] = 1;
  const cidToGid = ctx.register(ctx.flateStream(map));
  const cid = ctx.register(
    ctx.obj({
      Type: 'Font',
      Subtype: 'CIDFontType2',
      BaseFont: 'GlyphLessFont',
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      FontDescriptor: desc,
      DW: 500,
      CIDToGIDMap: cidToGid,
    }),
  );
  const toUni = ctx.register(ctx.flateStream(identityToUnicode()));
  return ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'GlyphLessFont', Encoding: 'Identity-H', DescendantFonts: [cid], ToUnicode: toUni }));
}

function utf16Hex(s: string): string {
  let h = '';
  for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(4, '0');
  return h.toUpperCase();
}

/**
 * Adds an invisible text layer to a page.
 * @param matrix [a b c d] direction of visual x/y axes in user space (for rotated pages)
 */
export function addOcrTextLayer(doc: PDFDocument, pageIndex: number, words: OcrWord[], fontRef: PDFRef, matrix: [number, number, number, number] = [1, 0, 0, 1]) {
  const page = doc.getPage(pageIndex);
  const name = page.node.newFontDictionary('TkOcr', fontRef).asString();
  const [a, b, c, d] = matrix;
  let ops = 'q BT 3 Tr\n';
  for (const w of words) {
    const t = w.text.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    const vertical = Math.abs(b) > 0.5; // rotated page: visual width spans user y
    const visW = vertical ? w.h : w.w;
    const visH = vertical ? w.w : w.h;
    const fs = Math.max(1, visH);
    const n = t.length + 1;
    const hs = Math.max(1, (100 * visW) / (n * 0.5 * fs));
    // origin = visual bottom-left of the word
    let ox = w.x;
    let oy = w.y;
    if (a === 0 && b === 1) ox = w.x + w.w; // 90°
    else if (a === -1) {
      ox = w.x + w.w;
      oy = w.y + w.h;
    } else if (a === 0 && b === -1) oy = w.y + w.h; // 270°
    ops += `/${name.slice(1)} ${num(fs)} Tf ${num(hs)} Tz ${a} ${b} ${c} ${d} ${num(ox)} ${num(oy + fs * 0.1 * (a === 1 ? 1 : 0))} Tm <${utf16Hex(t + ' ')}> Tj\n`;
  }
  ops += 'ET Q\n';
  isolatePageContent(doc, page);
  appendPageContent(doc, page, ops);
}

export function pageHasText(doc: PDFDocument, pageIndex: number): boolean {
  const res = doc.getPage(pageIndex).node.Resources();
  return !!res?.get(PDFName.of('Font'));
}
