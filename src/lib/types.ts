export type RGB = [number, number, number];

/** Rectangle in PDF user space (origin bottom-left). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Align = 'left' | 'center' | 'right';

interface Base {
  id: string;
  page: number;
}

export interface TextOverlay extends Base {
  kind: 'text';
  rect: Rect;
  text: string;
  fontId: string;
  size: number;
  color: RGB;
  align: Align;
  lineHeight: number;
}

export interface ImageOverlay extends Base {
  kind: 'image';
  rect: Rect;
  data: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  opacity: number;
  /** signature images are flagged so the UI can label them */
  signature?: boolean;
}

export interface MarkupOverlay extends Base {
  kind: 'highlight' | 'underline' | 'strikeout';
  quads: Rect[];
  color: RGB;
  opacity: number;
  comment?: string;
}

export interface NoteOverlay extends Base {
  kind: 'note';
  x: number;
  y: number;
  text: string;
  color: RGB;
  author: string;
}

export interface ShapeOverlay extends Base {
  kind: 'shape';
  shape: 'rect' | 'ellipse' | 'line' | 'arrow';
  rect: Rect; // for lines: x,y = start, x+w,y+h = end
  stroke: RGB;
  fill: RGB | null;
  width: number;
  opacity: number;
}

export interface InkOverlay extends Base {
  kind: 'ink';
  paths: [number, number][][];
  color: RGB;
  width: number;
  opacity: number;
}

export type Overlay = TextOverlay | ImageOverlay | MarkupOverlay | NoteOverlay | ShapeOverlay | InkOverlay;

export function overlayBounds(o: Overlay): Rect {
  switch (o.kind) {
    case 'text':
    case 'image':
      return o.rect;
    case 'shape': {
      const x0 = Math.min(o.rect.x, o.rect.x + o.rect.w);
      const y0 = Math.min(o.rect.y, o.rect.y + o.rect.h);
      return { x: x0, y: y0, w: Math.abs(o.rect.w), h: Math.abs(o.rect.h) };
    }
    case 'note':
      return { x: o.x, y: o.y - 20, w: 20, h: 20 };
    case 'highlight':
    case 'underline':
    case 'strikeout':
      return unionRects(o.quads);
    case 'ink':
      return unionRects(o.paths.flat().map(([x, y]) => ({ x, y, w: 0, h: 0 })), o.width);
  }
}

export function unionRects(rs: Rect[], pad = 0): Rect {
  if (!rs.length) return { x: 0, y: 0, w: 0, h: 0 };
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const r of rs) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
}

export function hexToRgb(hex: string): RGB {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

export function rgbToHex(c: RGB): string {
  return '#' + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
}
