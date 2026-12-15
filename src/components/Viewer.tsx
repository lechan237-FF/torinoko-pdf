import { CSSProperties, PointerEvent as RPointerEvent, ReactElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PDFDocument } from 'pdf-lib';
import { useApp, useTab } from './context';
import type { PdfTab } from '../lib/docModel';
import { getPageText, itemSubRect, renderPage, PDFPageProxy } from '../lib/pdfjsView';
import { listTextRuns, TextRun } from '../lib/textEdit';
import { hexToRgb, Overlay, overlayBounds, Rect, rgbToHex } from '../lib/types';
import { uid } from '../lib/bytes';
import { fontById, fontForText, getFonts } from '../lib/fontRegistry';

const GAP = 16;
const PAD = 20;

// ---------- cached pdf-lib parse for text-run listing ----------
const runDocCache = new WeakMap<PdfTab, { version: number; doc: Promise<PDFDocument> }>();
function runDoc(tab: PdfTab): Promise<PDFDocument> {
  const c = runDocCache.get(tab);
  if (c && c.version === tab.version) return c.doc;
  const doc = PDFDocument.load(tab.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  runDocCache.set(tab, { version: tab.version, doc });
  return doc;
}

export function Viewer() {
  const app = useApp();
  const tab = useTab(app.tab);
  const { view, setView } = app;
  const scroller = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [box, setBox] = useState({ w: 800, h: 600, top: 0 });
  const [editingId, setEditingId] = useState<string | null>(null);
  const pdf = tab?.pdf ?? null;

  // page sizes (scale 1, page rotation applied)
  useEffect(() => {
    if (!pdf) {
      setSizes([]);
      return;
    }
    let alive = true;
    (async () => {
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      let arr = Array.from({ length: pdf.numPages }, () => ({ w: first.width, h: first.height }));
      setSizes(arr);
      for (let i = 2; i <= pdf.numPages && alive; i++) {
        try {
          const v = (await pdf.getPage(i)).getViewport({ scale: 1 });
          if (Math.abs(v.width - arr[i - 1].w) > 0.5 || Math.abs(v.height - arr[i - 1].h) > 0.5) {
            arr = arr.slice();
            arr[i - 1] = { w: v.width, h: v.height };
          }
        } catch {
          /* broken page: keep default size */
        }
        if (i % 100 === 0 && alive) setSizes(arr);
      }
      if (alive) setSizes(arr);
    })().catch(() => {});
    return () => {
      alive = false;
    };
  }, [pdf]);

  // container size
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox((b) => ({ ...b, w: el.clientWidth, h: el.clientHeight })));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight, top: el.scrollTop });
    return () => ro.disconnect();
  }, [tab]);

  // layout: rows of 1 or 2 pages
  const zoom = view.zoom;
  const layout = useMemo(() => {
    const rows: { pages: number[]; top: number; h: number }[] = [];
    let y = PAD;
    const per = view.spread ? 2 : 1;
    for (let i = 0; i < sizes.length; i += per) {
      const pages = [i, i + 1].slice(0, per).filter((p) => p < sizes.length);
      const h = Math.max(...pages.map((p) => sizes[p].h * zoom));
      rows.push({ pages, top: y, h });
      y += h + GAP;
    }
    return { rows, total: y + PAD };
  }, [sizes, zoom, view.spread]);

  // fit modes
  useEffect(() => {
    if (!view.fit || !sizes.length) return;
    const ref = sizes[Math.min(view.page, sizes.length - 1)] ?? sizes[0];
    const availW = box.w - 2 * PAD - 16;
    const availH = box.h - 2 * PAD;
    const pageW = view.spread ? ref.w * 2 + 8 : ref.w;
    let z = availW / pageW;
    if (view.fit === 'page') z = Math.min(z, availH / ref.h);
    z = Math.max(0.1, Math.min(8, z));
    if (Math.abs(z - view.zoom) > 0.002) setView({ zoom: z });
  }, [view.fit, view.spread, sizes, box.w, box.h, view.page, view.zoom, setView]);

  // scroll to page on jump
  useEffect(() => {
    const el = scroller.current;
    if (!el || !layout.rows.length) return;
    const per = view.spread ? 2 : 1;
    const row = layout.rows[Math.floor(view.page / per)];
    if (row) el.scrollTop = row.top - 8;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.jump, layout.rows.length > 0]);

  // keep the same page in view after zoom
  const lastZoom = useRef(zoom);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (lastZoom.current !== zoom) {
      const ratio = zoom / lastZoom.current;
      el.scrollTop = el.scrollTop * ratio;
      lastZoom.current = zoom;
    }
  }, [zoom]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    setBox((b) => ({ ...b, top: el.scrollTop }));
    const probe = el.scrollTop + el.clientHeight * 0.3;
    const per = view.spread ? 2 : 1;
    let idx = 0;
    for (let r = 0; r < layout.rows.length; r++) {
      if (layout.rows[r].top <= probe) idx = r;
      else break;
    }
    const page = Math.min(idx * per, sizes.length - 1);
    if (page !== view.page && page >= 0) setView({ page });
  };

  // ctrl + wheel zoom
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const f = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      setView({ zoom: Math.max(0.1, Math.min(8, view.zoom * f)), fit: null });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [view.zoom, setView]);

  // hand tool panning
  const pan = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const onPanDown = (e: RPointerEvent) => {
    if (app.tool !== 'hand' || !scroller.current) return;
    pan.current = { x: e.clientX, y: e.clientY, sl: scroller.current.scrollLeft, st: scroller.current.scrollTop };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onPanMove = (e: RPointerEvent) => {
    if (!pan.current || !scroller.current) return;
    scroller.current.scrollLeft = pan.current.sl - (e.clientX - pan.current.x);
    scroller.current.scrollTop = pan.current.st - (e.clientY - pan.current.y);
  };

  if (!tab || !pdf) return <div className="viewer" ref={scroller} />;

  const visTop = box.top - box.h;
  const visBottom = box.top + box.h * 2;
  return (
    <div
      className="viewer"
      ref={scroller}
      onScroll={onScroll}
      tabIndex={0}
      style={{ cursor: app.tool === 'hand' ? (pan.current ? 'grabbing' : 'grab') : undefined }}
      onPointerDown={onPanDown}
      onPointerMove={onPanMove}
      onPointerUp={() => (pan.current = null)}
      aria-label="PDF表示領域"
    >
      <div style={{ height: layout.total, position: 'relative', minWidth: '100%', width: 'fit-content' }}>
        {layout.rows.map((row) => {
          const visible = row.top + row.h > visTop && row.top < visBottom;
          return (
            <div key={row.pages[0]} style={{ position: 'absolute', top: row.top, left: 0, right: 0, display: 'flex', justifyContent: 'center', gap: 8, padding: `0 ${PAD}px` }}>
              {row.pages.map((p) => (
                <PageView key={p + ':' + tab.version} tab={tab} index={p} w={sizes[p].w * zoom} h={sizes[p].h * zoom} visible={visible} editingId={editingId} setEditingId={setEditingId} />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ======================================================================= page

interface DragState {
  kind: 'create' | 'move' | 'resize' | 'ink';
  start: [number, number];
  cur: [number, number];
  id?: string;
  handle?: string;
  orig?: Overlay;
  origCss?: { left: number; top: number; width: number; height: number };
  points?: [number, number][];
  undoPushed?: boolean;
}

function PageView({
  tab,
  index,
  w,
  h,
  visible,
  editingId,
  setEditingId,
}: {
  tab: PdfTab;
  index: number;
  w: number;
  h: number;
  visible: boolean;
  editingId: string | null;
  setEditingId: (id: string | null) => void;
}) {
  const app = useApp();
  const { view, tool, toolProps } = app;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [runs, setRuns] = useState<TextRun[] | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);
  const zoom = view.zoom;

  useEffect(() => {
    if (!visible || page || !tab.pdf) return;
    let alive = true;
    tab.pdf
      .getPage(index + 1)
      .then((p) => alive && setPage(p))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [visible, page, tab.pdf, index]);

  // render canvas
  useEffect(() => {
    if (!visible || !page || !canvasRef.current) return;
    const signal = { cancelled: false };
    const t = setTimeout(() => {
      renderPage(page, canvasRef.current!, { scale: zoom }, signal).catch(() => {});
    }, 60);
    return () => {
      signal.cancelled = true;
      clearTimeout(t);
    };
  }, [visible, page, zoom]);

  // free canvas memory when far away
  useEffect(() => {
    if (!visible && canvasRef.current) {
      canvasRef.current.width = 0;
      canvasRef.current.height = 0;
    }
  }, [visible]);

  // text runs for edit mode
  useEffect(() => {
    if (tool !== 'editText' || !visible) {
      setRuns(null);
      return;
    }
    let alive = true;
    runDoc(tab)
      .then((doc) => {
        if (!alive) return;
        try {
          setRuns(listTextRuns(doc, index));
          setRunsError(null);
        } catch (e) {
          setRunsError((e as Error).message);
        }
      })
      .catch((e) => alive && setRunsError('このPDFのテキストは編集用に解析できません: ' + (e as Error).message));
    return () => {
      alive = false;
    };
  }, [tool, visible, tab, tab.version, index]);

  const vp = useMemo(() => page?.getViewport({ scale: zoom }) ?? null, [page, zoom]);
  const toView = useCallback((x: number, y: number) => (vp ? (vp.convertToViewportPoint(x, y) as [number, number]) : [x * zoom, h - y * zoom]) as [number, number], [vp, zoom, h]);
  const toPdf = useCallback((x: number, y: number) => (vp ? (vp.convertToPdfPoint(x, y) as [number, number]) : [x / zoom, (h - y) / zoom]) as [number, number], [vp, zoom, h]);
  const rectToCss = useCallback(
    (r: Rect) => {
      const [ax, ay] = toView(r.x, r.y);
      const [bx, by] = toView(r.x + r.w, r.y + r.h);
      return { left: Math.min(ax, bx), top: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
    },
    [toView],
  );
  const cssToRect = useCallback(
    (l: number, t: number, ww: number, hh: number): Rect => {
      const [ax, ay] = toPdf(l, t);
      const [bx, by] = toPdf(l + ww, t + hh);
      return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
    },
    [toPdf],
  );

  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = layerRef.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const overlays = tab.overlays.filter((o) => o.page === index);
  const hits = app.hits.map((hh, i) => ({ hh, i })).filter((x) => x.hh.page === index);

  // ---------------- creation helpers ----------------
  const create = (o: Overlay, edit = false) => {
    try {
      tab.addOverlay(o);
      app.setSelectedId(o.id);
      if (edit) setEditingId(o.id);
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };

  const markupQuads = async (r: Rect): Promise<Rect[]> => {
    if (!tab.pdf) return [];
    const items = await getPageText(tab.pdf, index + 1);
    const quads: Rect[] = [];
    for (const it of items) {
      if (!it.str.trim()) continue;
      const full = itemSubRect(it, 0, it.str.length);
      if (full.x > r.x + r.w || full.x + full.w < r.x || full.y > r.y + r.h || full.y + full.h < r.y) continue;
      const horizontal = Math.abs(it.transform[1]) < 0.01 && it.transform[0] > 0;
      if (horizontal && full.w > 0) {
        const len = it.str.length;
        const s = Math.max(0, Math.floor(((r.x - full.x) / full.w) * len));
        const e = Math.min(len, Math.ceil(((r.x + r.w - full.x) / full.w) * len));
        if (e > s) quads.push(itemSubRect(it, s, e));
      } else quads.push(full);
    }
    // merge quads on the same line
    quads.sort((a, b) => b.y - a.y || a.x - b.x);
    const merged: Rect[] = [];
    for (const q of quads) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.y - q.y) < q.h * 0.3 && Math.abs(last.h - q.h) < q.h * 0.4 && q.x <= last.x + last.w + q.h * 0.6) {
        const x1 = Math.max(last.x + last.w, q.x + q.w);
        last.x = Math.min(last.x, q.x);
        last.w = x1 - last.x;
        last.y = Math.min(last.y, q.y);
        last.h = Math.max(last.h, q.h);
      } else merged.push({ ...q });
    }
    return merged;
  };

  const finishCreate = async (d: DragState) => {
    const [x0, y0] = d.start;
    const [x1, y1] = d.cur;
    const l = Math.min(x0, x1);
    const t = Math.min(y0, y1);
    const ww = Math.abs(x1 - x0);
    const hh = Math.abs(y1 - y0);
    const small = ww < 4 && hh < 4;
    const tp = toolProps;
    switch (tool) {
      case 'addText': {
        const rr = small ? cssToRect(l, t, 220 * zoom, 40 * zoom) : cssToRect(l, t, ww, hh);
        const font = fontForText(tp.fontId, 'あ');
        create({ id: uid('t'), page: index, kind: 'text', rect: rr, text: '', fontId: fontById(tp.fontId).japanese ? tp.fontId : font.id, size: tp.size, color: hexToRgb(tp.textColor), align: tp.align, lineHeight: 1.3 }, true);
        break;
      }
      case 'note': {
        const [px, py] = toPdf(x1, y1);
        create({ id: uid('n'), page: index, kind: 'note', x: px, y: py + 10, text: '', color: hexToRgb(tp.highlight), author: app.settings.author });
        app.toast('右側のパネルにコメントを入力してください');
        break;
      }
      case 'highlight':
      case 'underline':
      case 'strikeout': {
        if (small) return;
        const r = cssToRect(l, t, ww, hh);
        let quads = await markupQuads(r);
        if (!quads.length) {
          if (tool !== 'highlight') {
            app.toast('範囲内に文字が見つかりませんでした。文字の上をドラッグしてください。', 'warn');
            return;
          }
          quads = [r];
        }
        create({ id: uid('m'), page: index, kind: tool, quads, color: hexToRgb(tool === 'highlight' ? tp.highlight : tp.color), opacity: tool === 'highlight' ? Math.min(tp.opacity, 0.6) : tp.opacity });
        break;
      }
      case 'rect':
      case 'ellipse': {
        if (small) return;
        create({ id: uid('s'), page: index, kind: 'shape', shape: tool, rect: cssToRect(l, t, ww, hh), stroke: hexToRgb(tp.color), fill: tp.fill ? hexToRgb(tp.fill) : null, width: tp.width, opacity: tp.opacity });
        break;
      }
      case 'line':
      case 'arrow': {
        if (small) return;
        const [ax, ay] = toPdf(x0, y0);
        const [bx, by] = toPdf(x1, y1);
        create({ id: uid('s'), page: index, kind: 'shape', shape: tool, rect: { x: ax, y: ay, w: bx - ax, h: by - ay }, stroke: hexToRgb(tp.color), fill: null, width: tp.width, opacity: tp.opacity });
        break;
      }
      case 'image':
      case 'signature': {
        const p = app.pending;
        if (!p) {
          app.action(tool === 'signature' ? 'signature' : 'insertImage');
          return;
        }
        let css: { l: number; t: number; w: number; h: number };
        if (small) {
          const maxW = w * (p.signature ? 0.3 : 0.5);
          const nat = p.w * zoom * (p.signature ? 0.5 : 0.75);
          const cw = Math.min(maxW, nat);
          const ch = (cw * p.h) / p.w;
          css = { l: x1 - cw / 2, t: y1 - ch / 2, w: cw, h: ch };
        } else {
          const ch = (ww * p.h) / p.w;
          css = { l, t, w: ww, h: ch };
        }
        create({ id: uid('i'), page: index, kind: 'image', rect: cssToRect(css.l, css.t, css.w, css.h), data: p.data, mime: p.mime, opacity: 1, signature: p.signature });
        if (!p.signature) app.setPending(null);
        app.setTool('select');
        break;
      }
      case 'textSelect': {
        if (small || !tab.pdf) return;
        const r = cssToRect(l, t, ww, hh);
        const items = await getPageText(tab.pdf, index + 1);
        const parts: string[] = [];
        for (const it of items) {
          const full = itemSubRect(it, 0, it.str.length);
          if (full.x > r.x + r.w || full.x + full.w < r.x || full.y > r.y + r.h || full.y + full.h < r.y) continue;
          const horizontal = Math.abs(it.transform[1]) < 0.01 && it.transform[0] > 0 && full.w > 0;
          let s = it.str;
          if (horizontal) {
            const len = it.str.length;
            const a = Math.max(0, Math.floor(((r.x - full.x) / full.w) * len));
            const b = Math.min(len, Math.ceil(((r.x + r.w - full.x) / full.w) * len));
            s = it.str.slice(a, b);
          }
          parts.push(s + (it.hasEOL ? '\n' : ''));
        }
        const text = parts.join('').trim();
        if (!text) {
          app.toast('範囲内に文字が見つかりませんでした（画像の文字はOCR後に選択できます）', 'warn');
          return;
        }
        try {
          await navigator.clipboard.writeText(text);
          app.toast(`${text.length}文字をコピーしました`);
        } catch {
          app.openDialog('text', { title: '選択したテキスト', text });
        }
        break;
      }
    }
  };

  // ---------------- pointer handling ----------------
  const onLayerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || tool === 'hand') return;
    if (e.target !== layerRef.current && !(e.target as Element).closest?.('.layer-bg')) return;
    app.setSelectedId(null);
    setEditingId(null);
    if (tool === 'select' || tool === 'editText') return;
    if (tab.readOnly && tool !== 'textSelect') {
      app.toast(tab.readOnlyReason || 'このPDFは読み取り専用です', 'warn');
      return;
    }
    const p = local(e);
    layerRef.current!.setPointerCapture(e.pointerId);
    if (tool === 'pen') setDrag({ kind: 'ink', start: p, cur: p, points: [p] });
    else setDrag({ kind: 'create', start: p, cur: p });
    e.preventDefault();
  };

  const onLayerMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const p = local(e);
    if (drag.kind === 'ink') {
      setDrag({ ...drag, cur: p, points: [...drag.points!, p] });
      return;
    }
    if (drag.kind === 'create') {
      setDrag({ ...drag, cur: p });
      return;
    }
    const o = drag.orig!;
    const [sx, sy] = toPdf(...drag.start);
    const [cx, cy] = toPdf(...p);
    const dx = cx - sx;
    const dy = cy - sy;
    if (!drag.undoPushed) {
      tab.updateOverlay(o.id, {}, true);
      drag.undoPushed = true;
    }
    if (drag.kind === 'move') tab.updateOverlay(o.id, moveOverlay(o, dx, dy), false);
    else if (drag.kind === 'resize' && drag.origCss && (o.kind === 'text' || o.kind === 'image' || o.kind === 'shape')) {
      const c = { ...drag.origCss };
      const ddx = p[0] - drag.start[0];
      const ddy = p[1] - drag.start[1];
      let { left, top, width, height } = c;
      const hd = drag.handle!;
      if (hd.includes('e')) width = Math.max(8, width + ddx);
      if (hd.includes('s')) height = Math.max(8, height + ddy);
      if (hd.includes('w')) {
        left = left + Math.min(ddx, width - 8);
        width = Math.max(8, width - ddx);
      }
      if (hd.includes('n')) {
        top = top + Math.min(ddy, height - 8);
        height = Math.max(8, height - ddy);
      }
      if (o.kind === 'image' && !e.shiftKey) {
        const ratio = drag.origCss.width / Math.max(1, drag.origCss.height);
        height = width / ratio;
        if (hd.includes('n')) top = drag.origCss.top + drag.origCss.height - height;
      }
      tab.updateOverlay(o.id, { rect: cssToRect(left, top, width, height) } as Partial<Overlay>, false);
    }
    setDrag({ ...drag, cur: p });
  };

  const onLayerUp = async () => {
    const d = drag;
    setDrag(null);
    if (!d) return;
    if (d.kind === 'create') await finishCreate(d);
    else if (d.kind === 'ink' && d.points && d.points.length > 1) {
      const pts = d.points.map(([x, y]) => toPdf(x, y));
      create({ id: uid('k'), page: index, kind: 'ink', paths: [pts], color: hexToRgb(toolProps.color), width: toolProps.width, opacity: toolProps.opacity });
    }
  };

  const startMove = (e: RPointerEvent, o: Overlay, handle?: string) => {
    if (tool !== 'select' && tool !== 'addText') return;
    e.stopPropagation();
    if (e.button !== 0) return;
    app.setSelectedId(o.id);
    if (editingId === o.id && !handle) return;
    if (tab.readOnly) return;
    if (!handle && (o.kind === 'highlight' || o.kind === 'underline' || o.kind === 'strikeout')) return;
    const p = local(e);
    layerRef.current!.setPointerCapture(e.pointerId);
    const b = overlayBounds(o);
    setDrag({ kind: handle ? 'resize' : 'move', start: p, cur: p, id: o.id, orig: o, handle, origCss: rectToCss(o.kind === 'text' || o.kind === 'image' || o.kind === 'shape' ? normRect(o.kind === 'shape' ? overlayBounds(o) : o.rect) : b) });
  };

  const cursor =
    tool === 'select' || tool === 'hand' || tool === 'editText'
      ? undefined
      : tool === 'addText' || tool === 'textSelect'
        ? 'text'
        : 'crosshair';

  const dragRect = drag && drag.kind === 'create' ? { left: Math.min(drag.start[0], drag.cur[0]), top: Math.min(drag.start[1], drag.cur[1]), width: Math.abs(drag.cur[0] - drag.start[0]), height: Math.abs(drag.cur[1] - drag.start[1]) } : null;

  return (
    <div className="page" style={{ width: w, height: h }} data-page={index + 1}>
      <canvas ref={canvasRef} />
      <div ref={layerRef} className="layer" style={{ cursor }} onPointerDown={onLayerDown} onPointerMove={onLayerMove} onPointerUp={onLayerUp} onPointerCancel={() => setDrag(null)}>
        {hits.map(({ hh, i }) =>
          hh.rects.map((r, k) => <div key={i + ':' + k} className={'hit' + (i === app.hitIndex ? ' current' : '')} style={rectToCss(r)} />),
        )}
        {overlays.map((o) => (
          <OverlayView
            key={o.id}
            o={o}
            css={rectToCss(normRect(overlayBounds(o)))}
            toView={toView}
            zoom={zoom}
            selected={app.selectedId === o.id}
            editing={editingId === o.id}
            onDown={(e, hnd) => startMove(e, o, hnd)}
            onDoubleClick={() => o.kind === 'text' && !tab.readOnly && setEditingId(o.id)}
            onText={(t) => tab.updateOverlay(o.id, { text: t } as Partial<Overlay>, false)}
            onEndEdit={() => {
              setEditingId(null);
              if (o.kind === 'text' && !o.text.trim()) tab.removeOverlay(o.id);
            }}
          />
        ))}
        {tool === 'editText' &&
          runs?.map((r) => (
            <div
              key={r.id}
              className={'run-box' + (r.directPossible ? '' : ' na')}
              style={rectToCss(r.rect)}
              title={`${r.text}\nフォント: ${r.baseFont}\n${r.directPossible ? 'クリックして編集' : '直接編集不可（置換方式で編集）: ' + (r.reason ?? '')}`}
              onPointerDown={(e) => {
                e.stopPropagation();
                if (tab.readOnly) {
                  app.toast(tab.readOnlyReason || '読み取り専用です', 'warn');
                  return;
                }
                app.openDialog('editText', { page: index, run: r });
              }}
            />
          ))}
        {tool === 'editText' && runsError && index === view.page && <div className="hint" style={{ position: 'absolute', top: 4, left: 4, right: 4, background: 'var(--panel)', padding: 6 }}>{runsError}</div>}
        {dragRect && <div className="drag-rect" style={dragRect} />}
        {drag?.kind === 'ink' && drag.points && (
          <svg style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} width="100%" height="100%">
            <polyline points={drag.points.map((p) => p.join(',')).join(' ')} fill="none" stroke={toolProps.color} strokeWidth={toolProps.width * zoom} strokeLinecap="round" strokeLinejoin="round" opacity={toolProps.opacity} />
          </svg>
        )}
      </div>
    </div>
  );
}

function normRect(r: Rect): Rect {
  return { x: Math.min(r.x, r.x + r.w), y: Math.min(r.y, r.y + r.h), w: Math.abs(r.w), h: Math.abs(r.h) };
}

function moveOverlay(o: Overlay, dx: number, dy: number): Partial<Overlay> {
  switch (o.kind) {
    case 'text':
    case 'image':
    case 'shape':
      return { rect: { ...o.rect, x: o.rect.x + dx, y: o.rect.y + dy } } as Partial<Overlay>;
    case 'note':
      return { x: o.x + dx, y: o.y + dy } as Partial<Overlay>;
    case 'ink':
      return { paths: o.paths.map((p) => p.map(([x, y]) => [x + dx, y + dy] as [number, number])) } as Partial<Overlay>;
    default:
      return {};
  }
}

// ======================================================================= overlay rendering

function OverlayView({
  o,
  css,
  toView,
  zoom,
  selected,
  editing,
  onDown,
  onDoubleClick,
  onText,
  onEndEdit,
}: {
  o: Overlay;
  css: { left: number; top: number; width: number; height: number };
  toView: (x: number, y: number) => [number, number];
  zoom: number;
  selected: boolean;
  editing: boolean;
  onDown: (e: RPointerEvent, handle?: string) => void;
  onDoubleClick: () => void;
  onText: (t: string) => void;
  onEndEdit: () => void;
}) {
  const pad = 6;
  const box: CSSProperties = { left: css.left - pad, top: css.top - pad, width: css.width + 2 * pad, height: css.height + 2 * pad };
  const lp = (x: number, y: number) => {
    const [vx, vy] = toView(x, y);
    return [vx - (css.left - pad), vy - (css.top - pad)] as [number, number];
  };
  const resizable = o.kind === 'text' || o.kind === 'image' || (o.kind === 'shape' && (o.shape === 'rect' || o.shape === 'ellipse'));
  const handles = selected && resizable && !editing ? ['nw', 'ne', 'sw', 'se'] : [];

  let content: ReactElement | null = null;
  if (o.kind === 'text') {
    const f = getFonts().find((x) => x.id === o.fontId);
    const style: CSSProperties = {
      position: 'absolute',
      left: pad,
      top: pad,
      width: css.width,
      height: css.height,
      fontFamily: f?.cssFamily ?? 'sans-serif',
      fontSize: o.size * zoom,
      color: rgbToHex(o.color),
      textAlign: o.align,
      lineHeight: o.lineHeight,
    };
    content = (
      <div className="ov-text" style={style}>
        {editing ? (
          <textarea autoFocus value={o.text} placeholder="文字を入力" onChange={(e) => onText(e.target.value)} onBlur={onEndEdit} onKeyDown={(e) => e.key === 'Escape' && (e.target as HTMLTextAreaElement).blur()} onPointerDown={(e) => e.stopPropagation()} />
        ) : (
          o.text || <span style={{ opacity: 0.45 }}>テキスト</span>
        )}
      </div>
    );
  } else if (o.kind === 'image') {
    const url = objectUrl(o.data, o.mime);
    content = <img src={url} alt={o.signature ? '署名' : '画像'} draggable={false} style={{ position: 'absolute', left: pad, top: pad, width: css.width, height: css.height, opacity: o.opacity }} />;
  } else {
    const svgW = css.width + 2 * pad;
    const svgH = css.height + 2 * pad;
    let shapes: ReactElement | ReactElement[] | null = null;
    if (o.kind === 'highlight' || o.kind === 'underline' || o.kind === 'strikeout') {
      shapes = o.quads.map((q, i) => {
        const [ax, ay] = lp(q.x, q.y);
        const [bx, by] = lp(q.x + q.w, q.y + q.h);
        const l = Math.min(ax, bx);
        const t = Math.min(ay, by);
        const ww = Math.abs(bx - ax);
        const hh = Math.abs(by - ay);
        const c = rgbToHex(o.color);
        if (o.kind === 'highlight') return <rect key={i} x={l} y={t} width={ww} height={hh} fill={c} opacity={o.opacity} style={{ mixBlendMode: 'multiply' }} />;
        const yy = o.kind === 'underline' ? t + hh - Math.max(1, hh * 0.08) : t + hh * 0.58;
        return <line key={i} x1={l} x2={l + ww} y1={yy} y2={yy} stroke={c} strokeWidth={Math.max(1, hh * 0.07)} opacity={o.opacity} />;
      });
    } else if (o.kind === 'note') {
      shapes = (
        <g>
          <rect x={pad + 1} y={pad + 1} width={css.width - 2} height={css.height * 0.7} rx={2} fill={rgbToHex(o.color)} stroke="#444" />
          <path d={`M${pad + 4} ${pad + css.height * 0.7} l -1 ${css.height * 0.25} l ${css.width * 0.25} ${-css.height * 0.25}`} fill={rgbToHex(o.color)} stroke="#444" />
        </g>
      );
    } else if (o.kind === 'shape') {
      const c = rgbToHex(o.stroke);
      const sw = o.width * zoom;
      if (o.shape === 'line' || o.shape === 'arrow') {
        const [ax, ay] = lp(o.rect.x, o.rect.y);
        const [bx, by] = lp(o.rect.x + o.rect.w, o.rect.y + o.rect.h);
        const ang = Math.atan2(by - ay, bx - ax);
        const len = Math.max(6, o.width * 4) * zoom;
        shapes = (
          <g stroke={c} strokeWidth={sw} strokeLinecap="round" fill="none" opacity={o.opacity}>
            <line x1={ax} y1={ay} x2={bx} y2={by} />
            {o.shape === 'arrow' && <polyline points={`${bx + Math.cos(ang + Math.PI - 0.45) * len},${by + Math.sin(ang + Math.PI - 0.45) * len} ${bx},${by} ${bx + Math.cos(ang + Math.PI + 0.45) * len},${by + Math.sin(ang + Math.PI + 0.45) * len}`} />}
          </g>
        );
      } else {
        const props = { fill: o.fill ? rgbToHex(o.fill) : 'none', stroke: c, strokeWidth: sw, opacity: o.opacity };
        shapes = o.shape === 'rect' ? <rect x={pad} y={pad} width={css.width} height={css.height} {...props} /> : <ellipse cx={pad + css.width / 2} cy={pad + css.height / 2} rx={css.width / 2} ry={css.height / 2} {...props} />;
      }
    } else if (o.kind === 'ink') {
      shapes = o.paths.map((p, i) => <polyline key={i} points={p.map(([x, y]) => lp(x, y).join(',')).join(' ')} fill="none" stroke={rgbToHex(o.color)} strokeWidth={o.width * zoom} strokeLinecap="round" strokeLinejoin="round" opacity={o.opacity} />);
    }
    content = (
      <svg width={svgW} height={svgH} style={{ position: 'absolute', left: 0, top: 0 }}>
        {shapes}
      </svg>
    );
  }

  return (
    <div className={'ov' + (selected ? ' sel' : '')} style={box} onPointerDown={(e) => onDown(e)} onDoubleClick={onDoubleClick} data-kind={o.kind}>
      {content}
      {handles.map((hd) => (
        <div
          key={hd}
          className="handle"
          style={{ left: hd.includes('w') ? pad - 5 : pad + css.width - 4, top: hd.includes('n') ? pad - 5 : pad + css.height - 4, cursor: hd + '-resize' }}
          onPointerDown={(e) => {
            e.stopPropagation();
            onDown(e, hd);
          }}
        />
      ))}
    </div>
  );
}

const urlCache = new WeakMap<Uint8Array, string>();
function objectUrl(data: Uint8Array, mime: string) {
  let u = urlCache.get(data);
  if (!u) {
    u = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
    urlCache.set(data, u);
  }
  return u;
}
