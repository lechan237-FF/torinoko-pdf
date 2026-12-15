// Font handling for text that the app writes into PDFs.
// - Standard 14 fonts (Latin only, WinAnsi) through pdf-lib.
// - TrueType fonts (bundled OFL fonts or the user's installed Windows fonts) through our own
//   Type0 / CIDFontType2 embedding with glyph subsetting (see ttf.ts).

import { PDFArray, PDFDocument, PDFFont, PDFName, PDFNumber, PDFRef, PDFString, StandardFonts } from 'pdf-lib';
import { TrueTypeFont } from './ttf';
import { randomTag, utf16beHex } from './bytes';

export type FontKind = 'standard' | 'ttf';

export interface FontSpec {
  id: string;
  label: string;
  kind: FontKind;
  standard?: StandardFonts;
  /** loads font file bytes (ttf/ttc) */
  load?: () => Promise<Uint8Array>;
  index?: number;
  /** true if the font is expected to cover Japanese */
  japanese?: boolean;
}

export interface WritableFont {
  readonly spec: FontSpec;
  readonly ref: PDFRef;
  /** Hex encoded string (without angle brackets) for a Tj operator. */
  encode(text: string): string;
  width(text: string, size: number): number;
  missing(text: string): string[];
  ascent(size: number): number;
  descent(size: number): number;
}

export const STANDARD_FONTS: FontSpec[] = [
  { id: 'std:Helvetica', label: 'Helvetica (欧文)', kind: 'standard', standard: StandardFonts.Helvetica },
  { id: 'std:Helvetica-Bold', label: 'Helvetica Bold (欧文)', kind: 'standard', standard: StandardFonts.HelveticaBold },
  { id: 'std:Times-Roman', label: 'Times (欧文)', kind: 'standard', standard: StandardFonts.TimesRoman },
  { id: 'std:Courier', label: 'Courier (欧文)', kind: 'standard', standard: StandardFonts.Courier },
];

class StandardWritable implements WritableFont {
  private charset: Set<number>;
  constructor(readonly spec: FontSpec, private font: PDFFont) {
    this.charset = new Set(font.getCharacterSet());
  }
  get ref() {
    return this.font.ref;
  }
  encode(text: string) {
    const clean = [...text].filter((c) => this.charset.has(c.codePointAt(0)!)).join('');
    return this.font.encodeText(clean).toString().slice(1, -1);
  }
  width(text: string, size: number) {
    const clean = [...text].filter((c) => this.charset.has(c.codePointAt(0)!)).join('');
    return this.font.widthOfTextAtSize(clean, size);
  }
  missing(text: string) {
    return [...new Set([...text].filter((c) => c !== '\n' && !this.charset.has(c.codePointAt(0)!)))];
  }
  ascent(size: number) {
    return this.font.heightAtSize(size, { descender: false });
  }
  descent(size: number) {
    return -(this.font.heightAtSize(size) - this.font.heightAtSize(size, { descender: false }));
  }
}

class TtfWritable implements WritableFont {
  readonly ref: PDFRef;
  private used = new Map<number, string>(); // gid -> unicode text
  private finalized = false;
  constructor(readonly spec: FontSpec, private doc: PDFDocument, private ttf: TrueTypeFont) {
    this.ref = doc.context.nextRef();
  }
  encode(text: string) {
    let hex = '';
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      const gid = this.ttf.glyphForCodePoint(cp);
      if (!gid) continue;
      if (!this.used.has(gid)) this.used.set(gid, ch);
      hex += gid.toString(16).padStart(4, '0');
    }
    return hex.toUpperCase();
  }
  width(text: string, size: number) {
    let w = 0;
    for (const ch of text) {
      const gid = this.ttf.glyphForCodePoint(ch.codePointAt(0)!);
      if (gid) w += this.ttf.advance1000(gid);
    }
    return (w * size) / 1000;
  }
  missing(text: string) {
    return [...new Set([...text].filter((c) => c !== '\n' && c !== '\r' && !this.ttf.hasCodePoint(c.codePointAt(0)!)))];
  }
  ascent(size: number) {
    return (this.ttf.info.ascent / this.ttf.info.unitsPerEm) * size;
  }
  descent(size: number) {
    return (this.ttf.info.descent / this.ttf.info.unitsPerEm) * size;
  }
  finalize() {
    if (this.finalized) return;
    this.finalized = true;
    const ctx = this.doc.context;
    const info = this.ttf.info;
    const gids = [...this.used.keys()].sort((a, b) => a - b);
    const fontFile = this.ttf.subset(gids);
    const fontName = `${randomTag()}+${info.postscriptName}`;
    const k = 1000 / info.unitsPerEm;
    const fileRef = ctx.register(ctx.flateStream(fontFile, { Length1: fontFile.length }));
    const descriptor = ctx.obj({
      Type: 'FontDescriptor',
      FontName: fontName,
      Flags: 4,
      FontBBox: info.bbox.map((v) => Math.round(v * k)),
      ItalicAngle: info.italicAngle,
      Ascent: Math.round(info.ascent * k),
      Descent: Math.round(info.descent * k),
      CapHeight: Math.round(info.capHeight * k),
      StemV: info.bold ? 120 : 80,
      FontFile2: fileRef,
    });
    const descRef = ctx.register(descriptor);
    const W = PDFArray.withContext(ctx);
    for (const g of gids) {
      W.push(PDFNumber.of(g));
      const inner = PDFArray.withContext(ctx);
      inner.push(PDFNumber.of(Math.round(this.ttf.advance1000(g))));
      W.push(inner);
    }
    const cidFont = ctx.obj({
      Type: 'Font',
      Subtype: 'CIDFontType2',
      BaseFont: fontName,
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      FontDescriptor: descRef,
      DW: 1000,
      W,
      CIDToGIDMap: 'Identity',
    });
    const cidRef = ctx.register(cidFont);
    const toUni = ctx.flateStream(buildToUnicode([...this.used.entries()]));
    const toUniRef = ctx.register(toUni);
    const type0 = ctx.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: fontName,
      Encoding: 'Identity-H',
      DescendantFonts: [cidRef],
      ToUnicode: toUniRef,
    });
    ctx.assign(this.ref, type0);
  }
}

export function buildToUnicode(entries: [number, string][]): string {
  const lines: string[] = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    lines.push(`${chunk.length} beginbfchar`);
    for (const [code, text] of chunk) lines.push(`<${code.toString(16).padStart(4, '0').toUpperCase()}> <${utf16beHex(text)}>`);
    lines.push('endbfchar');
  }
  lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
  return lines.join('\n');
}

const ttfCache = new Map<string, TrueTypeFont>();

export async function loadTtf(spec: FontSpec): Promise<TrueTypeFont> {
  const cached = ttfCache.get(spec.id);
  if (cached) return cached;
  if (!spec.load) throw new Error('フォントを読み込めません: ' + spec.label);
  const bytes = await spec.load();
  const f = new TrueTypeFont(bytes, spec.index ?? 0);
  if (!f.embeddable) throw new Error(`「${spec.label}」はライセンス上PDFへの埋め込みが制限されているため使用できません`);
  ttfCache.set(spec.id, f);
  return f;
}

/** One session per pdf-lib document modification. Call finalize() before doc.save(). */
export class FontSession {
  private fonts = new Map<string, WritableFont>();
  constructor(private doc: PDFDocument) {}

  async get(spec: FontSpec): Promise<WritableFont> {
    const existing = this.fonts.get(spec.id);
    if (existing) return existing;
    let wf: WritableFont;
    if (spec.kind === 'standard') {
      const f = await this.doc.embedFont(spec.standard ?? StandardFonts.Helvetica);
      wf = new StandardWritable(spec, f);
    } else {
      const ttf = await loadTtf(spec);
      wf = new TtfWritable(spec, this.doc, ttf);
    }
    this.fonts.set(spec.id, wf);
    return wf;
  }

  finalize() {
    for (const f of this.fonts.values()) if (f instanceof TtfWritable) f.finalize();
  }
}

/** Registers a font on a page and returns its resource name (e.g. "TkF1"). */
export function addFontToPage(page: import('pdf-lib').PDFPage, font: WritableFont): string {
  const name: PDFName = page.node.newFontDictionary('TkF', font.ref);
  return name.asString().slice(1);
}
