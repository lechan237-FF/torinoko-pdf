// State of one open PDF (one tab): bytes, pending overlays, undo/redo and saving.
import { PDFDocument } from 'pdf-lib';
import { FontSession } from './fonts';
import { fontById } from './fontRegistry';
import { applyOverlays } from './overlays';
import { readOutline, OutlineNode } from './outline';
import { loadPdf, PDFDocumentProxy } from './pdfjsView';
import { encryptPdf, optimizePdf, Permission, isTauri } from './platform';
import type { Overlay } from './types';
import { uid } from './bytes';

interface Snapshot {
  bytes: Uint8Array;
  overlays: Overlay[];
  label: string;
}

export interface EncryptionState {
  /** password used to open; kept only in memory */
  userPassword: string;
  ownerPassword: string;
  permissions: Permission[];
  /** re-encrypt when saving */
  keep: boolean;
}

const MAX_UNDO = 40;
const MAX_UNDO_BYTES = 800 * 1024 * 1024;

export async function loadEditable(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  } catch (e) {
    const msg = (e as Error).message ?? '';
    if (/encrypted/i.test(msg)) throw new Error('暗号化されたPDFのため、パスワードを入力して開き直してください。');
    if (isTauri) {
      // try a structural repair with qpdf and load again
      const repaired = await optimizePdf(bytes, 'repair');
      return await PDFDocument.load(repaired, { updateMetadata: false, throwOnInvalidObject: false });
    }
    throw new Error('このPDFは構造に問題があるため編集できません（閲覧は可能です）: ' + msg);
  }
}

export class PdfTab {
  readonly id = uid('tab');
  name: string;
  path: string | null;
  bytes: Uint8Array;
  pdf: PDFDocumentProxy | null = null;
  overlays: Overlay[] = [];
  outline: OutlineNode[] = [];
  dirty = false;
  readOnly = false;
  readOnlyReason = '';
  encryption: EncryptionState | null = null;
  version = 0; // increments when bytes change (pdf.js reloaded)
  undoStack: Snapshot[] = [];
  redoStack: Snapshot[] = [];
  busy = false;
  lastEditMethod: string | null = null;
  private listeners = new Set<() => void>();
  private pdfDestroy: (() => void) | null = null;

  constructor(name: string, path: string | null, bytes: Uint8Array) {
    this.name = name;
    this.path = path;
    this.bytes = bytes;
  }

  subscribe(f: () => void) {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  emit() {
    for (const l of this.listeners) l();
  }

  get pageCount() {
    return this.pdf?.numPages ?? 0;
  }

  /** (Re)loads pdf.js from current bytes. */
  async reload() {
    const h = loadPdf(this.bytes);
    const pdf = await h.promise;
    const old = this.pdf;
    const oldDestroy = this.pdfDestroy;
    this.pdf = pdf;
    this.pdfDestroy = h.cancel;
    this.version++;
    try {
      const d = await PDFDocument.load(this.bytes, { updateMetadata: false, throwOnInvalidObject: false, ignoreEncryption: true });
      this.outline = readOutline(d);
    } catch {
      this.outline = [];
    }
    this.emit();
    if (old && oldDestroy) setTimeout(oldDestroy, 1000);
  }

  setPdf(pdf: PDFDocumentProxy, cancel: () => void) {
    this.pdf = pdf;
    this.pdfDestroy = cancel;
  }

  private pushUndo(label: string) {
    this.undoStack.push({ bytes: this.bytes, overlays: this.overlays, label });
    this.redoStack = [];
    let total = 0;
    const seen = new Set<Uint8Array>();
    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      const s = this.undoStack[i];
      if (!seen.has(s.bytes)) {
        seen.add(s.bytes);
        total += s.bytes.length;
      }
      if (total > MAX_UNDO_BYTES || this.undoStack.length - i > MAX_UNDO) {
        this.undoStack.splice(0, i + 1);
        break;
      }
    }
  }

  ensureWritable() {
    if (this.readOnly) throw new Error(this.readOnlyReason || 'このPDFは読み取り専用です');
  }

  // ---- overlays (cheap, no reload) ----
  addOverlay(o: Overlay) {
    this.ensureWritable();
    this.pushUndo('追加');
    this.overlays = [...this.overlays, o];
    this.dirty = true;
    this.emit();
  }

  updateOverlay(id: string, patch: Partial<Overlay>, recordUndo = true) {
    this.ensureWritable();
    if (recordUndo) this.pushUndo('変更');
    this.overlays = this.overlays.map((o) => (o.id === id ? ({ ...o, ...patch } as Overlay) : o));
    this.dirty = true;
    this.emit();
  }

  removeOverlay(id: string) {
    this.ensureWritable();
    this.pushUndo('削除');
    this.overlays = this.overlays.filter((o) => o.id !== id);
    this.dirty = true;
    this.emit();
  }

  /** Applies a structural change through pdf-lib. Pending overlays are written first. */
  async commit(label: string, mutate: (doc: PDFDocument, fonts: FontSession) => Promise<void> | void, opts: { flushOverlays?: boolean } = {}) {
    this.ensureWritable();
    if (this.busy) throw new Error('処理中です。しばらくお待ちください。');
    this.busy = true;
    this.emit();
    try {
      const doc = await loadEditable(this.bytes);
      const fonts = new FontSession(doc);
      const flush = opts.flushOverlays !== false && this.overlays.length > 0;
      if (flush) await applyOverlays(doc, this.overlays, fonts, (id) => fontById(id));
      await mutate(doc, fonts);
      fonts.finalize();
      doc.setModificationDate(new Date());
      const out = await doc.save({ useObjectStreams: true });
      this.pushUndo(label);
      this.bytes = out;
      if (flush) this.overlays = [];
      this.dirty = true;
      await this.reload();
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  /** Replaces the whole document (e.g. after OCR) with undo support. */
  async replaceBytes(label: string, bytes: Uint8Array) {
    this.pushUndo(label);
    this.bytes = bytes;
    this.overlays = [];
    this.dirty = true;
    await this.reload();
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  async undo() {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push({ bytes: this.bytes, overlays: this.overlays, label: s.label });
    await this.restore(s);
  }

  async redo() {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push({ bytes: this.bytes, overlays: this.overlays, label: s.label });
    await this.restore(s);
  }

  private async restore(s: Snapshot) {
    const bytesChanged = s.bytes !== this.bytes;
    this.bytes = s.bytes;
    this.overlays = s.overlays;
    this.dirty = true;
    if (bytesChanged) await this.reload();
    else this.emit();
  }

  /** Produces the bytes to write to disk (overlays applied, encryption re-applied if requested). */
  async buildOutput(opts: { encrypt?: boolean } = {}): Promise<Uint8Array> {
    let out = this.bytes;
    if (this.overlays.length) {
      const doc = await loadEditable(this.bytes);
      const fonts = new FontSession(doc);
      await applyOverlays(doc, this.overlays, fonts, (id) => fontById(id));
      fonts.finalize();
      doc.setModificationDate(new Date());
      out = await doc.save({ useObjectStreams: true });
    }
    const enc = this.encryption;
    if ((opts.encrypt ?? true) && enc?.keep) out = await encryptPdf(out, enc.userPassword, enc.ownerPassword, enc.permissions);
    return out;
  }

  destroy() {
    this.pdfDestroy?.();
    this.listeners.clear();
  }
}
