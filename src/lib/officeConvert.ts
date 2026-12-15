// Simple, self-contained Word (.docx) and Excel (.xlsx) to PDF conversion.
// This is NOT a full Office layout engine: it reproduces text, basic character formatting
// (size, bold, underline, colour), paragraphs, alignment, simple lists, tables and inline
// PNG/JPEG images. See README "制限事項" for what is not supported.

import JSZip from 'jszip';
import { PDFDocument, PDFPage } from 'pdf-lib';
import { num } from './bytes';
import { addFontToPage, FontSession, FontSpec, WritableFont } from './fonts';
import { appendPageContent } from './pdfUtil';
import { allText, child, children, descendants, parseXml, path, XNode } from './xml';

export interface ConvertResult {
  bytes: Uint8Array;
  warnings: string[];
}

const MAX_ZIP_ENTRY = 200 * 1024 * 1024;

async function readZipText(zip: JSZip, name: string): Promise<string | null> {
  const f = zip.file(name);
  if (!f) return null;
  const s = await f.async('string');
  if (s.length > MAX_ZIP_ENTRY) throw new Error('ファイル内のデータが大きすぎます');
  return s;
}

function rgbFromHex(h: string | undefined): [number, number, number] {
  if (!h || !/^[0-9a-fA-F]{6}$/.test(h)) return [0, 0, 0];
  const v = parseInt(h, 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

// ---------------------------------------------------------------- composer
interface Style {
  size: number;
  bold: boolean;
  underline: boolean;
  strike: boolean;
  color: [number, number, number];
}

class Composer {
  pages: { page: PDFPage; ops: string; res: string }[] = [];
  y = 0;
  constructor(
    readonly doc: PDFDocument,
    readonly font: WritableFont,
    public pageW: number,
    public pageH: number,
    public margin: { top: number; right: number; bottom: number; left: number },
  ) {}
  get contentW() {
    return this.pageW - this.margin.left - this.margin.right;
  }
  get cur() {
    if (!this.pages.length) this.newPage();
    return this.pages[this.pages.length - 1];
  }
  newPage() {
    const page = this.doc.addPage([this.pageW, this.pageH]);
    const res = addFontToPage(page, this.font);
    this.pages.push({ page, ops: '', res });
    this.y = this.pageH - this.margin.top;
  }
  ensure(h: number) {
    if (!this.pages.length) this.newPage();
    if (this.y - h < this.margin.bottom && this.y < this.pageH - this.margin.top - 0.1) this.newPage();
  }
  text(s: string, x: number, baseline: number, st: Style) {
    if (!s) return;
    const p = this.cur;
    const w = this.font.width(s, st.size);
    const c = `${num(st.color[0])} ${num(st.color[1])} ${num(st.color[2])}`;
    const boldOps = st.bold ? `2 Tr ${num(st.size * 0.03)} w ${c} RG ` : '0 Tr ';
    p.ops += `BT /${p.res} ${num(st.size)} Tf ${c} rg ${boldOps}1 0 0 1 ${num(x)} ${num(baseline)} Tm <${this.font.encode(s)}> Tj ET\n`;
    if (st.underline) p.ops += `${c} RG ${num(Math.max(0.5, st.size * 0.05))} w ${num(x)} ${num(baseline - st.size * 0.12)} m ${num(x + w)} ${num(baseline - st.size * 0.12)} l S\n`;
    if (st.strike) p.ops += `${c} RG ${num(Math.max(0.5, st.size * 0.05))} w ${num(x)} ${num(baseline + st.size * 0.3)} m ${num(x + w)} ${num(baseline + st.size * 0.3)} l S\n`;
  }
  raw(ops: string) {
    this.cur.ops += ops;
  }
  finish() {
    for (const p of this.pages) if (p.ops) appendPageContent(this.doc, p.page, p.ops);
  }
}

interface Piece {
  text: string;
  st: Style;
  image?: { data: Uint8Array; png: boolean; w: number; h: number };
}

/** Greedy line breaking for styled pieces. Returns lines of pieces with their widths. */
function layoutPieces(pieces: Piece[], font: WritableFont, maxW: number, firstIndent = 0): { items: { p: Piece; w: number }[]; width: number; height: number }[] {
  const lines: { items: { p: Piece; w: number }[]; width: number; height: number }[] = [];
  let cur: { p: Piece; w: number }[] = [];
  let curW = 0;
  let avail = maxW - firstIndent;
  const flush = () => {
    // trim trailing spaces
    while (cur.length && cur[cur.length - 1].p.text && /^\s+$/.test(cur[cur.length - 1].p.text)) {
      curW -= cur[cur.length - 1].w;
      cur.pop();
    }
    const h = Math.max(8, ...cur.map((c) => (c.p.image ? c.p.image.h : c.p.st.size * 1.35)));
    lines.push({ items: cur, width: curW, height: h });
    cur = [];
    curW = 0;
    avail = maxW;
  };
  for (const pc of pieces) {
    if (pc.text === '\n') {
      flush();
      continue;
    }
    if (pc.image) {
      const w = Math.min(pc.image.w, maxW);
      if (curW + w > avail && cur.length) flush();
      cur.push({ p: { ...pc, image: { ...pc.image, w, h: pc.image.h * (w / pc.image.w) } }, w });
      curW += w;
      continue;
    }
    const tokens = pc.text.match(/[A-Za-z0-9À-ɏ'’.,:;!?\-_/@#$%&*+=()[\]{}"<>~^|\\]+|\s+|./gu) ?? [];
    for (const tok of tokens) {
      let w = font.width(tok, pc.st.size);
      if (curW + w > avail && cur.length) {
        flush();
        if (/^\s+$/.test(tok)) continue;
      }
      if (w > avail) {
        // hard-break long token
        let part = '';
        for (const ch of tok) {
          const cw = font.width(part + ch, pc.st.size);
          if (cw > avail - curW && part) {
            cur.push({ p: { text: part, st: pc.st }, w: font.width(part, pc.st.size) });
            curW += font.width(part, pc.st.size);
            flush();
            part = ch;
          } else part += ch;
        }
        w = font.width(part, pc.st.size);
        cur.push({ p: { text: part, st: pc.st }, w });
        curW += w;
        continue;
      }
      const last = cur[cur.length - 1];
      if (last && !last.p.image && last.p.st === pc.st) {
        last.p = { text: last.p.text + tok, st: pc.st };
        last.w += w;
      } else cur.push({ p: { text: tok, st: pc.st }, w });
      curW += w;
    }
  }
  if (cur.length || !lines.length) flush();
  return lines;
}

// ---------------------------------------------------------------- DOCX
interface ParaProps {
  align: string;
  before: number;
  after: number;
  indLeft: number;
  indFirst: number;
  lineMul: number;
  pageBreakBefore: boolean;
}

interface StyleDef {
  basedOn?: string;
  rPr?: XNode;
  pPr?: XNode;
}

export async function docxToPdf(data: Uint8Array, fontSpec: FontSpec): Promise<ConvertResult> {
  const warnings: string[] = [];
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error('Wordファイル(.docx)として読み込めません。古い .doc 形式には対応していません。');
  }
  const docXml = await readZipText(zip, 'word/document.xml');
  if (!docXml) throw new Error('Wordファイルの本文が見つかりません');
  const root = parseXml(docXml);
  const body = path(root, 'w:document', 'w:body');
  if (!body) throw new Error('Wordファイルの本文が見つかりません');

  // relationships (images)
  const relsXml = await readZipText(zip, 'word/_rels/document.xml.rels');
  const rels = new Map<string, string>();
  if (relsXml) for (const r of descendants(parseXml(relsXml), 'Relationship')) rels.set(r.attrs.Id, r.attrs.Target);

  // styles
  const styles = new Map<string, StyleDef>();
  let defaultSize = 10.5;
  const stylesXml = await readZipText(zip, 'word/styles.xml');
  if (stylesXml) {
    const sroot = parseXml(stylesXml);
    const sz = path(sroot, 'w:styles', 'w:docDefaults', 'w:rPrDefault', 'w:rPr', 'w:sz');
    if (sz?.attrs['w:val']) defaultSize = Number(sz.attrs['w:val']) / 2 || defaultSize;
    for (const s of descendants(sroot, 'w:style')) {
      const id = s.attrs['w:styleId'];
      if (!id) continue;
      styles.set(id, { basedOn: child(s, 'w:basedOn')?.attrs['w:val'], rPr: child(s, 'w:rPr'), pPr: child(s, 'w:pPr') });
    }
  }
  const styleChain = (id: string | undefined): StyleDef[] => {
    const chain: StyleDef[] = [];
    let cur = id;
    for (let i = 0; cur && i < 20; i++) {
      const s = styles.get(cur);
      if (!s) break;
      chain.unshift(s);
      cur = s.basedOn;
    }
    return chain;
  };
  const normal = styles.get('Normal') ?? styles.get('a');

  // numbering (very small subset)
  const numFmt = new Map<string, string>(); // `${numId}:${ilvl}` -> fmt
  const numXml = await readZipText(zip, 'word/numbering.xml');
  if (numXml) {
    const nroot = parseXml(numXml);
    const abstract = new Map<string, XNode>();
    for (const a of descendants(nroot, 'w:abstractNum')) abstract.set(a.attrs['w:abstractNumId'], a);
    for (const n of descendants(nroot, 'w:num')) {
      const aid = child(n, 'w:abstractNumId')?.attrs['w:val'];
      const a = aid ? abstract.get(aid) : undefined;
      for (const lvl of children(a, 'w:lvl')) numFmt.set(`${n.attrs['w:numId']}:${lvl.attrs['w:ilvl']}`, child(lvl, 'w:numFmt')?.attrs['w:val'] ?? 'bullet');
    }
  }
  const counters = new Map<string, number>();

  // page setup
  const sect = child(body, 'w:sectPr');
  const pgSz = child(sect, 'w:pgSz');
  const pgMar = child(sect, 'w:pgMar');
  const tw = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) / 20 : d);
  const pageW = tw(pgSz?.attrs['w:w'], 595.28);
  const pageH = tw(pgSz?.attrs['w:h'], 841.89);
  const margin = {
    top: tw(pgMar?.attrs['w:top'], 72),
    right: tw(pgMar?.attrs['w:right'], 72),
    bottom: tw(pgMar?.attrs['w:bottom'], 72),
    left: tw(pgMar?.attrs['w:left'], 72),
  };

  const doc = await PDFDocument.create();
  const fonts = new FontSession(doc);
  const font = await fonts.get(fontSpec);
  const comp = new Composer(doc, font, pageW, pageH, margin);
  const missing = new Set<string>();

  const applyRPr = (st: Style, rPr: XNode | undefined): Style => {
    if (!rPr) return st;
    const out = { ...st };
    const sz = child(rPr, 'w:sz')?.attrs['w:val'];
    if (sz) out.size = Number(sz) / 2 || out.size;
    const b = child(rPr, 'w:b');
    if (b) out.bold = b.attrs['w:val'] !== '0' && b.attrs['w:val'] !== 'false';
    const u = child(rPr, 'w:u');
    if (u) out.underline = u.attrs['w:val'] !== 'none';
    const s = child(rPr, 'w:strike');
    if (s) out.strike = s.attrs['w:val'] !== '0' && s.attrs['w:val'] !== 'false';
    const c = child(rPr, 'w:color')?.attrs['w:val'];
    if (c && c !== 'auto') out.color = rgbFromHex(c);
    return out;
  };
  const applyPPr = (pp: ParaProps, pPr: XNode | undefined): ParaProps => {
    if (!pPr) return pp;
    const out = { ...pp };
    const jc = child(pPr, 'w:jc')?.attrs['w:val'];
    if (jc) out.align = jc;
    const sp = child(pPr, 'w:spacing');
    if (sp?.attrs['w:before']) out.before = Number(sp.attrs['w:before']) / 20;
    if (sp?.attrs['w:after']) out.after = Number(sp.attrs['w:after']) / 20;
    if (sp?.attrs['w:line'] && (!sp.attrs['w:lineRule'] || sp.attrs['w:lineRule'] === 'auto')) out.lineMul = Number(sp.attrs['w:line']) / 240 || 1;
    const ind = child(pPr, 'w:ind');
    if (ind?.attrs['w:left'] ?? ind?.attrs['w:start']) out.indLeft = Number(ind.attrs['w:left'] ?? ind.attrs['w:start']) / 20;
    if (ind?.attrs['w:firstLine']) out.indFirst = Number(ind.attrs['w:firstLine']) / 20;
    if (ind?.attrs['w:hanging']) out.indFirst = -Number(ind.attrs['w:hanging']) / 20;
    if (child(pPr, 'w:pageBreakBefore')) out.pageBreakBefore = true;
    return out;
  };

  const baseStyle: Style = applyRPr({ size: defaultSize, bold: false, underline: false, strike: false, color: [0, 0, 0] }, normal?.rPr);
  const basePara: ParaProps = applyPPr({ align: 'left', before: 0, after: 4, indLeft: 0, indFirst: 0, lineMul: 1, pageBreakBefore: false }, normal?.pPr);

  const collectPieces = async (p: XNode, pst: Style, out: Piece[]) => {
    for (const c of p.children) {
      if (c.name === 'w:r') {
        const rStyleId = child(child(c, 'w:rPr'), 'w:rStyle')?.attrs['w:val'];
        let st = pst;
        for (const s of styleChain(rStyleId)) st = applyRPr(st, s.rPr);
        st = applyRPr(st, child(c, 'w:rPr'));
        for (const rc of c.children) {
          if (rc.name === 'w:t') out.push({ text: rc.text, st });
          else if (rc.name === 'w:tab') out.push({ text: '    ', st });
          else if (rc.name === 'w:br' || rc.name === 'w:cr') {
            if (rc.attrs['w:type'] === 'page') out.push({ text: '\f', st });
            else out.push({ text: '\n', st });
          } else if (rc.name === 'w:noBreakHyphen') out.push({ text: '-', st });
          else if (rc.name === 'w:drawing' || rc.name === 'w:pict') {
            const blip = descendants(rc, 'a:blip')[0] ?? descendants(rc, 'v:imagedata')[0];
            const rid = blip?.attrs['r:embed'] ?? blip?.attrs['r:id'];
            const ext = descendants(rc, 'wp:extent')[0];
            const target = rid ? rels.get(rid) : undefined;
            if (target) {
              const p2 = target.startsWith('/') ? target.slice(1) : 'word/' + target.replace(/^\.\//, '');
              const f = zip.file(p2);
              const lower = p2.toLowerCase();
              if (f && (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg'))) {
                const bytes = await f.async('uint8array');
                const w = ext ? Number(ext.attrs.cx) / 12700 : 200;
                const h = ext ? Number(ext.attrs.cy) / 12700 : 150;
                out.push({ text: '', st, image: { data: bytes, png: lower.endsWith('.png'), w: w || 200, h: h || 150 } });
              } else warnings.push(`未対応形式の画像を省略しました: ${p2.split('/').pop()}`);
            }
          }
        }
      } else if (['w:hyperlink', 'w:ins', 'w:smartTag', 'w:sdt', 'w:sdtContent', 'w:fldSimple', 'w:customXml', 'w:moveTo'].includes(c.name)) {
        await collectPieces(c, pst, out);
      }
    }
  };

  const renderParagraph = async (p: XNode, x: number, width: number, draw: boolean, yStart: number, cellMode: boolean): Promise<number> => {
    const pPr = child(p, 'w:pPr');
    const styleId = child(pPr, 'w:pStyle')?.attrs['w:val'];
    let st = baseStyle;
    let pp = basePara;
    for (const s of styleChain(styleId)) {
      st = applyRPr(st, s.rPr);
      pp = applyPPr(pp, s.pPr);
    }
    if (styleId && /^(Heading|heading|見出し)\s*\d/.test(styleId) && !styles.get(styleId)?.rPr) {
      const lvl = Number(/\d/.exec(styleId)?.[0] ?? 1);
      st = { ...st, bold: true, size: Math.max(st.size, 20 - lvl * 2) };
    }
    st = applyRPr(st, child(pPr, 'w:rPr'));
    pp = applyPPr(pp, pPr);
    const pieces: Piece[] = [];
    const numPr = child(pPr, 'w:numPr');
    if (numPr) {
      const id = child(numPr, 'w:numId')?.attrs['w:val'] ?? '0';
      const lvl = child(numPr, 'w:ilvl')?.attrs['w:val'] ?? '0';
      const fmt = numFmt.get(`${id}:${lvl}`) ?? 'bullet';
      if (id !== '0') {
        if (fmt === 'bullet') pieces.push({ text: font.missing('•').length ? '・' : '• ', st });
        else {
          const k = `${id}:${lvl}`;
          const n = (counters.get(k) ?? 0) + 1;
          counters.set(k, n);
          pieces.push({ text: `${n}. `, st });
        }
        if (!pp.indLeft) pp = { ...pp, indLeft: 18 * (Number(lvl) + 1) };
      }
    }
    await collectPieces(p, st, pieces);
    for (const pc of pieces) for (const ch of pc.text) if (ch.trim() && font.missing(ch).length) missing.add(ch);

    let y = yStart;
    if (!cellMode && pp.pageBreakBefore && draw) {
      comp.newPage();
      y = comp.y;
    }
    // split on page-break markers
    const segments: Piece[][] = [[]];
    for (const pc of pieces) {
      if (pc.text === '\f') segments.push([]);
      else segments[segments.length - 1].push(pc);
    }
    y -= pp.before;
    for (let si = 0; si < segments.length; si++) {
      if (si > 0 && draw && !cellMode) {
        comp.newPage();
        y = comp.y;
      }
      const left = x + pp.indLeft;
      const avail = Math.max(20, width - pp.indLeft);
      const lines = layoutPieces(segments[si], font, avail, Math.max(0, pp.indFirst));
      lines.forEach((ln, li) => {
        const lh = ln.height * pp.lineMul;
        if (draw && !cellMode) {
          comp.y = y;
          comp.ensure(lh);
          y = comp.y;
        }
        const indent = li === 0 ? pp.indFirst : 0;
        let lx = left + indent;
        if (pp.align === 'center') lx = left + (avail - ln.width) / 2;
        else if (pp.align === 'right' || pp.align === 'end') lx = left + avail - ln.width;
        const textH = Math.max(0, ...ln.items.filter((i) => !i.p.image).map((i) => i.p.st.size));
        const imgH = Math.max(0, ...ln.items.filter((i) => i.p.image).map((i) => i.p.image!.h));
        const baseline = y - Math.max(textH * 1.05, imgH);
        if (draw) {
          for (const it of ln.items) {
            if (it.p.image) {
              imageQueue.push({ page: comp.cur.page, data: it.p.image.data, png: it.p.image.png, x: lx, y: baseline, w: it.p.image.w, h: it.p.image.h });
            } else comp.text(it.p.text, lx, baseline, it.p.st);
            lx += it.w;
          }
        }
        y -= Math.max(lh, imgH + textH * 0.35);
      });
    }
    y -= pp.after;
    return y;
  };

  const imageQueue: { page: PDFPage; data: Uint8Array; png: boolean; x: number; y: number; w: number; h: number }[] = [];

  const renderTable = async (tbl: XNode) => {
    const grid = children(child(tbl, 'w:tblGrid'), 'w:gridCol').map((g) => Number(g.attrs['w:w'] ?? 0) / 20);
    const avail = comp.contentW;
    let total = grid.reduce((a, b) => a + b, 0);
    const rows = children(tbl, 'w:tr');
    const nCols = Math.max(grid.length, ...rows.map((r) => children(r, 'w:tc').reduce((a, tc) => a + Number(child(child(tc, 'w:tcPr'), 'w:gridSpan')?.attrs['w:val'] ?? 1), 0)));
    let cols = grid.length >= nCols && total > 0 ? grid.slice(0, nCols) : Array(nCols).fill(avail / Math.max(1, nCols));
    total = cols.reduce((a, b) => a + b, 0);
    if (total > avail) cols = cols.map((c) => (c * avail) / total);
    const pad = 3;
    for (const tr of rows) {
      const cells = children(tr, 'w:tc');
      // measure
      let ci = 0;
      const layout: { x: number; w: number; tc: XNode }[] = [];
      for (const tc of cells) {
        const span = Number(child(child(tc, 'w:tcPr'), 'w:gridSpan')?.attrs['w:val'] ?? 1);
        const x = comp.margin.left + cols.slice(0, ci).reduce((a, b) => a + b, 0);
        const w = cols.slice(ci, ci + span).reduce((a, b) => a + b, 0);
        layout.push({ x, w, tc });
        ci += span;
      }
      let rowH = 0;
      for (const L of layout) {
        let y = 0;
        for (const p of children(L.tc, 'w:p')) y = await renderParagraph(p, L.x + pad, L.w - 2 * pad, false, y, true);
        rowH = Math.max(rowH, -y + 2 * pad);
      }
      rowH = Math.max(rowH, 14);
      comp.ensure(rowH);
      const top = comp.y;
      // save counters so measuring does not advance list numbers twice
      for (const L of layout) {
        let y = top - pad;
        for (const p of children(L.tc, 'w:p')) y = await renderParagraph(p, L.x + pad, L.w - 2 * pad, true, y, true);
        comp.raw(`0.4 0.4 0.4 RG 0.5 w ${num(L.x)} ${num(top - rowH)} ${num(L.w)} ${num(rowH)} re S\n`);
      }
      comp.y = top - rowH;
    }
    comp.y -= 6;
  };

  const renderBlock = async (n: XNode) => {
    if (n.name === 'w:p') {
      comp.ensure(baseStyle.size * 1.4);
      comp.y = await renderParagraph(n, comp.margin.left, comp.contentW, true, comp.y, false);
    } else if (n.name === 'w:tbl') await renderTable(n);
    else if (n.name === 'w:sdt') for (const c of children(child(n, 'w:sdtContent'), 'w:p').concat(children(child(n, 'w:sdtContent'), 'w:tbl'))) await renderBlock(c);
  };

  comp.newPage();
  for (const n of body.children) await renderBlock(n);
  comp.finish();
  for (const im of imageQueue) {
    try {
      const img = im.png ? await doc.embedPng(im.data) : await doc.embedJpg(im.data);
      const name = im.page.node.newXObject('TkIm', img.ref).asString();
      appendPageContent(doc, im.page, `q ${num(im.w)} 0 0 ${num(im.h)} ${num(im.x)} ${num(im.y)} cm ${name} Do Q\n`);
    } catch {
      warnings.push('読み込めない画像を省略しました');
    }
  }
  if (missing.size) warnings.push(`選択したフォントにない文字は表示されません: ${[...missing].slice(0, 20).join(' ')}`);
  fonts.finalize();
  return { bytes: await doc.save(), warnings: [...new Set(warnings)] };
}

// ---------------------------------------------------------------- XLSX
function colIndex(ref: string): number {
  const m = /^([A-Z]+)/.exec(ref);
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function excelDate(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}`;
}

function formatNumber(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 1e10) / 1e10);
}

export async function xlsxToPdf(data: Uint8Array, fontSpec: FontSpec, opts: { landscape?: boolean } = {}): Promise<ConvertResult> {
  const warnings: string[] = [];
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error('Excelファイル(.xlsx)として読み込めません。古い .xls 形式には対応していません。');
  }
  const wbXml = await readZipText(zip, 'xl/workbook.xml');
  if (!wbXml) throw new Error('Excelファイルのブック情報が見つかりません');
  const wb = parseXml(wbXml);
  const relsXml = await readZipText(zip, 'xl/_rels/workbook.xml.rels');
  const rels = new Map<string, string>();
  if (relsXml) for (const r of descendants(parseXml(relsXml), 'Relationship')) rels.set(r.attrs.Id, r.attrs.Target);
  const shared: string[] = [];
  const ssXml = await readZipText(zip, 'xl/sharedStrings.xml');
  if (ssXml) for (const si of descendants(parseXml(ssXml), 'si')) shared.push(descendants(si, 't').map((t) => t.text).join('') || allText(si));
  // date styles
  const dateStyles = new Set<number>();
  const stXml = await readZipText(zip, 'xl/styles.xml');
  if (stXml) {
    const st = parseXml(stXml);
    const customDate = new Set<number>();
    for (const nf of descendants(st, 'numFmt')) if (/[yYmd]/.test(nf.attrs.formatCode ?? '') && !/^\[?[hHms]/.test(nf.attrs.formatCode ?? '')) customDate.add(Number(nf.attrs.numFmtId));
    const xfs = children(path(st, 'styleSheet', 'cellXfs'), 'xf');
    xfs.forEach((xf, i) => {
      const id = Number(xf.attrs.numFmtId ?? 0);
      if ((id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58) || customDate.has(id)) dateStyles.add(i);
    });
  }

  const doc = await PDFDocument.create();
  const fonts = new FontSession(doc);
  const font = await fonts.get(fontSpec);
  const [pw, ph] = opts.landscape === false ? [595.28, 841.89] : [841.89, 595.28];
  const missing = new Set<string>();
  const sheets = descendants(wb, 'sheet');
  if (!sheets.length) throw new Error('シートが見つかりません');
  for (const sh of sheets) {
    const target = rels.get(sh.attrs['r:id']);
    if (!target) continue;
    const p = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
    const xml = await readZipText(zip, p);
    if (!xml) continue;
    const s = parseXml(xml);
    const rowsEl = descendants(s, 'row');
    const grid = new Map<number, Map<number, string>>();
    let maxC = 0;
    let maxR = 0;
    const rowHeights = new Map<number, number>();
    for (const r of rowsEl) {
      const rn = Number(r.attrs.r ?? 0) - 1;
      if (r.attrs.ht) rowHeights.set(rn, Number(r.attrs.ht));
      for (const c of children(r, 'c')) {
        const ci = colIndex(c.attrs.r ?? 'A');
        const t = c.attrs.t;
        const v = child(c, 'v')?.text ?? '';
        let text = '';
        if (t === 's') text = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') text = descendants(c, 't').map((x) => x.text).join('');
        else if (t === 'b') text = v === '1' ? 'TRUE' : 'FALSE';
        else if (t === 'str' || t === 'e') text = v;
        else if (v !== '') text = dateStyles.has(Number(c.attrs.s ?? -1)) ? excelDate(Number(v)) : formatNumber(v);
        if (text === '') continue;
        if (!grid.has(rn)) grid.set(rn, new Map());
        grid.get(rn)!.set(ci, text);
        maxC = Math.max(maxC, ci);
        maxR = Math.max(maxR, rn);
        for (const ch of text) if (ch.trim() && font.missing(ch).length) missing.add(ch);
      }
    }
    if (maxR > 200000) throw new Error('行数が多すぎます');
    const colW: number[] = [];
    for (const col of descendants(s, 'col')) {
      const min = Number(col.attrs.min) - 1;
      const max = Number(col.attrs.max) - 1;
      for (let c = min; c <= Math.min(max, 1000); c++) colW[c] = Number(col.attrs.width ?? 8.43) * 5.6;
    }
    const size = 9;
    for (let c = 0; c <= maxC; c++) {
      if (colW[c] === undefined) {
        let w = 40;
        for (const row of grid.values()) {
          const t = row.get(c);
          if (t) w = Math.max(w, Math.min(220, font.width(t, size) + 8));
        }
        colW[c] = w;
      }
    }
    // split columns into horizontal page groups
    const margin = 28;
    const availW = pw - 2 * margin;
    const groups: number[][] = [];
    let g: number[] = [];
    let gw = 0;
    for (let c = 0; c <= maxC; c++) {
      const w = Math.min(colW[c], availW);
      if (gw + w > availW && g.length) {
        groups.push(g);
        g = [];
        gw = 0;
      }
      g.push(c);
      gw += w;
    }
    if (g.length) groups.push(g);
    if (!grid.size) {
      const page = doc.addPage([pw, ph]);
      const res = addFontToPage(page, font);
      appendPageContent(doc, page, `BT /${res} 10 Tf 0 g 1 0 0 1 ${margin} ${ph - margin - 10} Tm <${font.encode(`${sh.attrs.name ?? ''}（空のシート）`)}> Tj ET\n`);
      continue;
    }
    for (const cols of groups) {
      let page: PDFPage | null = null;
      let res = '';
      let ops = '';
      let y = 0;
      const startPage = () => {
        if (page) appendPageContent(doc, page, ops);
        page = doc.addPage([pw, ph]);
        res = addFontToPage(page, font);
        ops = '';
        y = ph - margin;
        const title = `${sh.attrs.name ?? ''}`;
        ops += `BT /${res} 8 Tf 0.4 g 1 0 0 1 ${margin} ${num(y - 8)} Tm <${font.encode(title)}> Tj ET\n`;
        y -= 14;
      };
      startPage();
      for (let r = 0; r <= maxR; r++) {
        const rh = Math.max(14, (rowHeights.get(r) ?? 15) * 1.0);
        if (y - rh < margin) startPage();
        let x = margin;
        for (const c of cols) {
          const w = Math.min(colW[c], availW);
          const t = grid.get(r)?.get(c);
          ops += `0.75 G 0.4 w ${num(x)} ${num(y - rh)} ${num(w)} ${num(rh)} re S\n`;
          if (t) {
            let shown = t.replace(/\s*\n\s*/g, ' ');
            while (shown.length > 1 && font.width(shown, size) > w - 4) shown = shown.slice(0, -1);
            const isNum = /^-?[\d.,]+%?$/.test(t);
            const tx = isNum ? x + w - 2 - font.width(shown, size) : x + 2;
            ops += `q ${num(x)} ${num(y - rh)} ${num(w)} ${num(rh)} re W n BT /${res} ${size} Tf 0 g 1 0 0 1 ${num(tx)} ${num(y - rh + (rh - size) / 2 + 1.5)} Tm <${font.encode(shown)}> Tj ET Q\n`;
          }
          x += w;
        }
        y -= rh;
      }
      if (page) appendPageContent(doc, page, ops);
    }
  }
  if (!doc.getPageCount()) throw new Error('変換できるシートがありませんでした');
  if (descendants(parseXml((await readZipText(zip, 'xl/workbook.xml')) ?? ''), 'definedName').length) warnings.push('印刷範囲などの設定は反映されません');
  warnings.push('数式は保存されている計算結果の値で出力されます。グラフ・図形・セルの色や罫線の書式は反映されません。');
  if (missing.size) warnings.push(`選択したフォントにない文字は表示されません: ${[...missing].slice(0, 20).join(' ')}`);
  fonts.finalize();
  return { bytes: await doc.save(), warnings };
}
