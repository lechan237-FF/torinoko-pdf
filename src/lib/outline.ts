// Reading and writing the document outline ("しおり"/目次, PDF 32000 §12.3.3).
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFObject, PDFRef } from 'pdf-lib';
import { lookupArray, lookupDict, textOf } from './pdfUtil';

export interface OutlineNode {
  key: string;
  title: string;
  /** destination page index, or null if unknown/external */
  page: number | null;
  /** y position on the page (user space top), optional */
  top?: number | null;
  /** original destination/action objects to preserve when not modified */
  raw?: { dest?: PDFObject; action?: PDFObject };
  children: OutlineNode[];
  open?: boolean;
}

let keySeq = 0;
const nextKey = () => 'o' + ++keySeq;

function pageIndexOfRef(doc: PDFDocument, ref: PDFObject | undefined): number | null {
  if (!(ref instanceof PDFRef)) {
    if (ref instanceof PDFNumber) return ref.asNumber();
    return null;
  }
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) if (pages[i].ref.objectNumber === ref.objectNumber && pages[i].ref.generationNumber === ref.generationNumber) return i;
  return null;
}

function resolveNamedDest(doc: PDFDocument, name: string): PDFArray | undefined {
  const cat = doc.catalog;
  // old style /Dests dictionary
  const dests = lookupDict(doc, cat.get(PDFName.of('Dests')));
  if (dests) {
    const d = dests.get(PDFName.of(name));
    const arr = lookupArray(doc, d) ?? lookupArray(doc, lookupDict(doc, d)?.get(PDFName.of('D')));
    if (arr) return arr;
  }
  const names = lookupDict(doc, cat.get(PDFName.of('Names')));
  const tree = names ? lookupDict(doc, names.get(PDFName.of('Dests'))) : undefined;
  const search = (node: PDFDict | undefined, depth: number): PDFArray | undefined => {
    if (!node || depth > 32) return undefined;
    const ns = lookupArray(doc, node.get(PDFName.of('Names')));
    if (ns) {
      for (let i = 0; i + 1 < ns.size(); i += 2) {
        if (textOf(doc, ns.get(i)) === name) {
          const v = ns.get(i + 1);
          return lookupArray(doc, v) ?? lookupArray(doc, lookupDict(doc, v)?.get(PDFName.of('D')));
        }
      }
    }
    const kids = lookupArray(doc, node.get(PDFName.of('Kids')));
    if (kids) for (let i = 0; i < kids.size(); i++) {
      const r = search(lookupDict(doc, kids.get(i)), depth + 1);
      if (r) return r;
    }
    return undefined;
  };
  return search(tree, 0);
}

function destToPage(doc: PDFDocument, dest: PDFObject | undefined): { page: number | null; top: number | null } {
  let arr = lookupArray(doc, dest);
  if (!arr) {
    const name = dest instanceof PDFName ? dest.decodeText() : textOf(doc, dest);
    if (name) arr = resolveNamedDest(doc, name);
  }
  if (!arr) return { page: null, top: null };
  const page = pageIndexOfRef(doc, arr.get(0));
  let top: number | null = null;
  const kind = arr.get(1);
  if (kind instanceof PDFName && ['XYZ', 'FitH', 'FitBH'].includes(kind.decodeText())) {
    const idx = kind.decodeText() === 'XYZ' ? 3 : 2;
    const t = arr.get(idx);
    if (t instanceof PDFNumber) top = t.asNumber();
  }
  return { page, top };
}

export function readOutline(doc: PDFDocument): OutlineNode[] {
  const outlines = lookupDict(doc, doc.catalog.get(PDFName.of('Outlines')));
  if (!outlines) return [];
  const seen = new Set<PDFDict>();
  const walk = (first: PDFObject | undefined, depth: number): OutlineNode[] => {
    const res: OutlineNode[] = [];
    let cur = lookupDict(doc, first);
    let guard = 0;
    while (cur && !seen.has(cur) && guard++ < 100000 && depth < 64) {
      seen.add(cur);
      const title = textOf(doc, cur.get(PDFName.of('Title'))) ?? '';
      const destObj = cur.get(PDFName.of('Dest'));
      const actionObj = cur.get(PDFName.of('A'));
      let target = { page: null as number | null, top: null as number | null };
      if (destObj) target = destToPage(doc, destObj);
      else if (actionObj) {
        const a = lookupDict(doc, actionObj);
        if (a && a.get(PDFName.of('S')) === PDFName.of('GoTo')) target = destToPage(doc, a.get(PDFName.of('D')));
      }
      const count = cur.get(PDFName.of('Count'));
      res.push({
        key: nextKey(),
        title,
        page: target.page,
        top: target.top,
        raw: { dest: destObj, action: actionObj },
        children: walk(cur.get(PDFName.of('First')), depth + 1),
        open: count instanceof PDFNumber ? count.asNumber() > 0 : false,
      });
      cur = lookupDict(doc, cur.get(PDFName.of('Next')));
    }
    return res;
  };
  return walk(outlines.get(PDFName.of('First')), 0);
}

/** Rewrites the outline tree completely from `nodes`. */
export function writeOutline(doc: PDFDocument, nodes: OutlineNode[]) {
  const ctx = doc.context;
  if (!nodes.length) {
    doc.catalog.delete(PDFName.of('Outlines'));
    return;
  }
  const rootRef = ctx.nextRef();
  const pages = doc.getPages();
  const build = (list: OutlineNode[], parent: PDFRef): { first: PDFRef; last: PDFRef; count: number } => {
    const refs = list.map(() => ctx.nextRef());
    let total = 0;
    list.forEach((n, i) => {
      const d = ctx.obj({}) as PDFDict;
      d.set(PDFName.of('Title'), PDFHexString.fromText(n.title || '(無題)'));
      d.set(PDFName.of('Parent'), parent);
      if (i > 0) d.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < list.length - 1) d.set(PDFName.of('Next'), refs[i + 1]);
      if (n.page !== null && n.page >= 0 && n.page < pages.length) {
        const top = n.top ?? null;
        d.set(PDFName.of('Dest'), ctx.obj([pages[n.page].ref, PDFName.of('XYZ'), PDFNull, top === null ? PDFNull : PDFNumber.of(top), PDFNull]));
      } else if (n.raw?.action) d.set(PDFName.of('A'), n.raw.action);
      else if (n.raw?.dest) d.set(PDFName.of('Dest'), n.raw.dest);
      let visible = 1;
      if (n.children.length) {
        const sub = build(n.children, refs[i]);
        d.set(PDFName.of('First'), sub.first);
        d.set(PDFName.of('Last'), sub.last);
        d.set(PDFName.of('Count'), PDFNumber.of(n.open ? sub.count : -sub.count));
        if (n.open) visible += sub.count;
      }
      total += visible;
      ctx.assign(refs[i], d);
    });
    return { first: refs[0], last: refs[refs.length - 1], count: total };
  };
  const top = build(nodes, rootRef);
  ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: top.first, Last: top.last, Count: top.count }));
  doc.catalog.set(PDFName.of('Outlines'), rootRef);
}

export function newOutlineNode(title: string, page: number, top: number | null = null): OutlineNode {
  return { key: nextKey(), title, page, top, children: [] };
}

/** Fix page indices after pages were deleted/reordered. map[old] = new index or -1. */
export function remapOutline(nodes: OutlineNode[], map: (old: number) => number): OutlineNode[] {
  return nodes.map((n) => {
    const p = n.page === null ? null : map(n.page);
    return { ...n, page: p === -1 ? null : p, raw: p === -1 ? undefined : n.raw, children: remapOutline(n.children, map) };
  });
}

