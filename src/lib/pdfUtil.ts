// Low-level helpers on top of pdf-lib objects.
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFPage,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
} from 'pdf-lib';
import { Encodings, Font as StdFont, FontNames } from '@pdf-lib/standard-fonts';
import { bytesToLatin1, latin1ToBytes } from './bytes';

export function lookupDict(doc: PDFDocument, o: PDFObject | undefined): PDFDict | undefined {
  if (!o) return undefined;
  const v = o instanceof PDFRef ? doc.context.lookup(o) : o;
  return v instanceof PDFDict ? v : undefined;
}

export function lookupArray(doc: PDFDocument, o: PDFObject | undefined): PDFArray | undefined {
  if (!o) return undefined;
  const v = o instanceof PDFRef ? doc.context.lookup(o) : o;
  return v instanceof PDFArray ? v : undefined;
}

export function numberOf(doc: PDFDocument, o: PDFObject | undefined, dflt = 0): number {
  if (!o) return dflt;
  const v = o instanceof PDFRef ? doc.context.lookup(o) : o;
  return v instanceof PDFNumber ? v.asNumber() : dflt;
}

export function nameOf(doc: PDFDocument, o: PDFObject | undefined): string | undefined {
  if (!o) return undefined;
  const v = o instanceof PDFRef ? doc.context.lookup(o) : o;
  return v instanceof PDFName ? v.decodeText() : undefined;
}

export function textOf(doc: PDFDocument, o: PDFObject | undefined): string | undefined {
  if (!o) return undefined;
  const v = o instanceof PDFRef ? doc.context.lookup(o) : o;
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  return undefined;
}

export function decodeStream(stream: PDFObject | undefined): Uint8Array {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  if (stream instanceof PDFStream) return stream.getContents();
  throw new Error('ストリームを読み取れません');
}

/** Returns the page's full content (all content streams concatenated) as a binary string. */
export function getPageContent(doc: PDFDocument, page: PDFPage): string {
  const c = page.node.get(PDFName.of('Contents'));
  if (!c) return '';
  const resolved = c instanceof PDFRef ? doc.context.lookup(c) : c;
  const parts: string[] = [];
  const pushStream = (s: PDFObject | undefined) => {
    const obj = s instanceof PDFRef ? doc.context.lookup(s) : s;
    if (obj instanceof PDFStream) parts.push(bytesToLatin1(decodeStream(obj)));
  };
  if (resolved instanceof PDFArray) for (let i = 0; i < resolved.size(); i++) pushStream(resolved.get(i));
  else pushStream(resolved);
  return parts.join('\n');
}

/** Replaces the page content with a single compressed stream. */
export function setPageContent(doc: PDFDocument, page: PDFPage, content: string) {
  const stream = doc.context.flateStream(latin1ToBytes(content));
  const ref = doc.context.register(stream);
  page.node.set(PDFName.of('Contents'), ref);
}

/** Wraps existing page content in q/Q so that appended drawing starts from the default graphics state. */
export function isolatePageContent(doc: PDFDocument, page: PDFPage) {
  const start = doc.context.register(doc.context.stream('q\n'));
  const end = doc.context.register(doc.context.stream('\nQ\n'));
  const has = page.node.get(PDFName.of('Contents'));
  if (!has) {
    page.node.set(PDFName.of('Contents'), doc.context.obj([]));
    return;
  }
  page.node.wrapContentStreams(start, end);
}

export function appendPageContent(doc: PDFDocument, page: PDFPage, content: string) {
  const ref = doc.context.register(doc.context.flateStream(latin1ToBytes(content)));
  page.node.addContentStream(ref);
}

export function pageResources(doc: PDFDocument, page: PDFPage): PDFDict | undefined {
  return page.node.Resources();
}

// ---------------- font information for reading/editing existing text ----------------

export interface FontInfo {
  resName: string;
  baseFont: string;
  subtype: string;
  type0: boolean;
  /** bytes per code: 1 or 2; 0 = unsupported multi-byte encoding */
  codeBytes: 0 | 1 | 2;
  subset: boolean;
  embedded: boolean;
  toUnicode: Map<number, string> | null;
  /** unicode char -> code, only for codes believed to have glyphs */
  reverse: Map<string, number>;
  widths: (code: number) => number; // 1/1000 text space
  decodeCode: (code: number) => string;
}

const WIN_ANSI_DECODE: Map<number, string> = (() => {
  const m = new Map<number, string>();
  const enc = Encodings.WinAnsi as unknown as { unicodeMappings: Record<number, [number, string]> };
  for (const [cp, v] of Object.entries(enc.unicodeMappings)) m.set(v[0], String.fromCodePoint(Number(cp)));
  return m;
})();

const NAME_TO_UNICODE: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const e of [Encodings.WinAnsi, Encodings.Symbol, Encodings.ZapfDingbats] as unknown as { unicodeMappings: Record<number, [number, string]> }[]) {
    for (const [cp, v] of Object.entries(e.unicodeMappings)) if (!m.has(v[1])) m.set(v[1], String.fromCodePoint(Number(cp)));
  }
  return m;
})();

function glyphNameToUnicode(n: string): string | undefined {
  const known = NAME_TO_UNICODE.get(n);
  if (known) return known;
  let m = /^uni([0-9A-Fa-f]{4,})$/.exec(n);
  if (m) {
    let s = '';
    for (let i = 0; i + 4 <= m[1].length; i += 4) s += String.fromCharCode(parseInt(m[1].slice(i, i + 4), 16));
    return s;
  }
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(n);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  return undefined;
}

const STD14: Record<string, string> = {
  Helvetica: FontNames.Helvetica,
  'Helvetica-Bold': FontNames.HelveticaBold,
  'Helvetica-Oblique': FontNames.HelveticaOblique,
  'Helvetica-BoldOblique': FontNames.HelveticaBoldOblique,
  'Times-Roman': FontNames.TimesRoman,
  'Times-Bold': FontNames.TimesRomanBold,
  'Times-Italic': FontNames.TimesRomanItalic,
  'Times-BoldItalic': FontNames.TimesRomanBoldItalic,
  Courier: FontNames.Courier,
  'Courier-Bold': FontNames.CourierBold,
  'Courier-Oblique': FontNames.CourierOblique,
  'Courier-BoldOblique': FontNames.CourierBoldOblique,
  Arial: FontNames.Helvetica,
  'Arial,Bold': FontNames.HelveticaBold,
  TimesNewRoman: FontNames.TimesRoman,
};

export function parseCMapUnicode(src: string): { map: Map<number, string>; codeBytes: 1 | 2 } {
  const map = new Map<number, string>();
  let codeBytes: 1 | 2 = 2;
  const cs = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(src);
  if (cs) {
    const first = /<([0-9A-Fa-f]+)>/.exec(cs[1]);
    if (first && first[1].length <= 2) codeBytes = 1;
  }
  const hexToStr = (h: string) => {
    let s = '';
    for (let i = 0; i + 4 <= h.length; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
    if (h.length === 2) s = String.fromCharCode(parseInt(h, 16));
    return s;
  };
  const charRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = charRe.exec(src))) {
    const pairRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g;
    let p: RegExpExecArray | null;
    while ((p = pairRe.exec(m[1]))) map.set(parseInt(p[1], 16), hexToStr(p[2]));
  }
  const rangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = rangeRe.exec(src))) {
    const body = m[1];
    const itemRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]*)>|\[([^\]]*)\])/g;
    let r: RegExpExecArray | null;
    while ((r = itemRe.exec(body))) {
      const lo = parseInt(r[1], 16);
      const hi = parseInt(r[2], 16);
      if (hi - lo > 0x10000) continue;
      if (r[4] !== undefined) {
        const base = r[4];
        const prefix = base.slice(0, -4);
        const last = parseInt(base.slice(-4) || '0', 16);
        for (let c = lo; c <= hi; c++) {
          if (base.length <= 4) map.set(c, String.fromCharCode(parseInt(base, 16) + (c - lo)));
          else map.set(c, hexToStr(prefix) + String.fromCharCode(last + (c - lo)));
        }
      } else if (r[5] !== undefined) {
        const list = [...r[5].matchAll(/<([0-9A-Fa-f]*)>/g)].map((x) => hexToStr(x[1]));
        for (let c = lo; c <= hi && c - lo < list.length; c++) map.set(c, list[c - lo]);
      }
    }
  }
  return { map, codeBytes };
}

export function readFontInfo(doc: PDFDocument, resName: string, fontObj: PDFObject | undefined, usedCodes?: Set<number>): FontInfo | null {
  const font = lookupDict(doc, fontObj);
  if (!font) return null;
  const subtype = nameOf(doc, font.get(PDFName.of('Subtype'))) ?? '';
  const baseFont = nameOf(doc, font.get(PDFName.of('BaseFont'))) ?? '';
  const type0 = subtype === 'Type0';
  const subset = /^[A-Z]{6}\+/.test(baseFont);
  let toUnicode: Map<number, string> | null = null;
  let codeBytes: 0 | 1 | 2 = type0 ? 2 : 1;
  const tu = font.get(PDFName.of('ToUnicode'));
  const tuObj = tu instanceof PDFRef ? doc.context.lookup(tu) : tu;
  if (tuObj instanceof PDFStream) {
    try {
      const parsed = parseCMapUnicode(bytesToLatin1(decodeStream(tuObj)));
      toUnicode = parsed.map;
    } catch {
      toUnicode = null;
    }
  }
  let descriptor: PDFDict | undefined;
  let widths: (code: number) => number = () => 500;
  let decodeSimple: (code: number) => string = (c) => WIN_ANSI_DECODE.get(c) ?? String.fromCharCode(c);

  if (type0) {
    const enc = font.get(PDFName.of('Encoding'));
    const encName = nameOf(doc, enc);
    if (encName && !/^Identity-[HV]$/.test(encName) && !/UCS2|UTF16/.test(encName)) codeBytes = 0;
    if (!encName) {
      const encStream = enc instanceof PDFRef ? doc.context.lookup(enc) : enc;
      if (encStream instanceof PDFStream) {
        const src = bytesToLatin1(decodeStream(encStream));
        const cs = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(src);
        const lens = cs ? [...cs[1].matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => x[1].length) : [4];
        codeBytes = lens.every((l) => l === 4) ? 2 : lens.every((l) => l === 2) ? 1 : 0;
      }
    }
    const desc = lookupArray(doc, font.get(PDFName.of('DescendantFonts')));
    const cid = desc ? lookupDict(doc, desc.get(0)) : undefined;
    if (cid) {
      descriptor = lookupDict(doc, cid.get(PDFName.of('FontDescriptor')));
      const dw = numberOf(doc, cid.get(PDFName.of('DW')), 1000);
      const wmap = new Map<number, number>();
      const W = lookupArray(doc, cid.get(PDFName.of('W')));
      if (W) {
        let i = 0;
        while (i < W.size()) {
          const first = numberOf(doc, W.get(i));
          const next = W.get(i + 1);
          const nextArr = lookupArray(doc, next);
          if (nextArr) {
            for (let k = 0; k < nextArr.size(); k++) wmap.set(first + k, numberOf(doc, nextArr.get(k)));
            i += 2;
          } else {
            const last = numberOf(doc, next);
            const w = numberOf(doc, W.get(i + 2));
            for (let c = first; c <= last && c - first < 70000; c++) wmap.set(c, w);
            i += 3;
          }
        }
      }
      widths = (c) => wmap.get(c) ?? dw;
    } else widths = () => 1000;
  } else {
    descriptor = lookupDict(doc, font.get(PDFName.of('FontDescriptor')));
    const first = numberOf(doc, font.get(PDFName.of('FirstChar')), 0);
    const W = lookupArray(doc, font.get(PDFName.of('Widths')));
    const missing = descriptor ? numberOf(doc, descriptor.get(PDFName.of('MissingWidth')), 0) : 0;
    const stdName = STD14[baseFont.replace(/^[A-Z]{6}\+/, '')];
    let std: StdFont | null = null;
    if (!W && stdName) {
      try {
        std = StdFont.load(stdName as FontNames);
      } catch {
        std = null;
      }
    }
    // encoding
    const encObj = font.get(PDFName.of('Encoding'));
    const encName = nameOf(doc, encObj);
    const diffs = new Map<number, string>();
    const encDict = lookupDict(doc, encObj);
    if (encDict) {
      const d = lookupArray(doc, encDict.get(PDFName.of('Differences')));
      if (d) {
        let code = 0;
        for (let k = 0; k < d.size(); k++) {
          const it = d.get(k);
          if (it instanceof PDFNumber) code = it.asNumber();
          else if (it instanceof PDFName) diffs.set(code++, it.decodeText());
        }
      }
    }
    void encName;
    decodeSimple = (c) => {
      const dn = diffs.get(c);
      if (dn) return glyphNameToUnicode(dn) ?? '';
      return WIN_ANSI_DECODE.get(c) ?? String.fromCharCode(c);
    };
    widths = (c) => {
      if (W) {
        const idx = c - first;
        if (idx >= 0 && idx < W.size()) return numberOf(doc, W.get(idx), missing);
        return missing;
      }
      if (std) {
        const ch = decodeSimple(c);
        const enc = Encodings.WinAnsi;
        try {
          if (ch && enc.canEncodeUnicodeCodePoint(ch.codePointAt(0)!)) {
            const g = enc.encodeUnicodeCodePoint(ch.codePointAt(0)!);
            return std.getWidthOfGlyph(g.name) ?? 500;
          }
        } catch {
          /* ignore */
        }
      }
      return 500;
    };
  }
  const embedded = !!descriptor && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => descriptor!.get(PDFName.of(k)));

  const decodeCode = (code: number) => {
    if (toUnicode && toUnicode.has(code)) return toUnicode.get(code)!;
    if (type0) return '';
    return decodeSimple(code);
  };
  // reverse map: only codes we believe have a glyph
  const reverse = new Map<string, number>();
  if (toUnicode && (subset || type0 || embedded)) {
    for (const [code, txt] of toUnicode) if ([...txt].length === 1 && !reverse.has(txt)) reverse.set(txt, code);
  } else if (!type0 && !subset) {
    for (let c = 32; c < 256; c++) {
      const t = decodeSimple(c);
      if (t && !reverse.has(t)) reverse.set(t, c);
    }
  } else if (usedCodes) {
    for (const c of usedCodes) {
      const t = decodeCode(c);
      if (t && [...t].length === 1 && !reverse.has(t)) reverse.set(t, c);
    }
  }
  return { resName, baseFont, subtype, type0, codeBytes, subset, embedded, toUnicode, reverse, widths, decodeCode };
}

export function splitCodes(raw: string, bytes: 0 | 1 | 2): number[] {
  const out: number[] = [];
  if (bytes === 2) {
    for (let i = 0; i + 1 < raw.length; i += 2) out.push((raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1));
  } else for (let i = 0; i < raw.length; i++) out.push(raw.charCodeAt(i));
  return out;
}

export function encodeCodes(codes: number[], bytes: 1 | 2): string {
  return codes.map((c) => c.toString(16).padStart(bytes * 2, '0')).join('').toUpperCase();
}

export function getPageFonts(doc: PDFDocument, page: PDFPage): Map<string, PDFObject> {
  const res = page.node.Resources();
  const out = new Map<string, PDFObject>();
  if (!res) return out;
  const fonts = lookupDict(doc, res.get(PDFName.of('Font')));
  if (!fonts) return out;
  for (const [k, v] of fonts.entries()) out.set(k.decodeText(), v);
  return out;
}
