// Bridge between the UI and the native (Tauri) side.
// When the UI runs in a normal browser (development / automated UI tests) a limited fallback
// based on <input type=file> and downloads is used. No network requests are made here.

import { invoke } from '@tauri-apps/api/core';
import { open as dialogOpen, save as dialogSave } from '@tauri-apps/plugin-dialog';
import { getCurrentWebview } from '@tauri-apps/api/webview';

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export interface PickedFile {
  name: string;
  path: string | null;
  read(): Promise<Uint8Array>;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export const PDF_FILTER: FileFilter = { name: 'PDF', extensions: ['pdf'] };

export function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

export function dirName(p: string): string {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return i > 0 ? p.slice(0, i) : '';
}

export function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.replace(/[\\/]+$/, '') + sep + name;
}

/** Removes characters that Windows does not allow in file names. */
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  return cleaned || 'document';
}

function browserPick(accept: string, multiple: boolean): Promise<PickedFile[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    input.onchange = () => {
      const files = [...(input.files ?? [])].map((f) => ({ name: f.name, path: null, read: async () => new Uint8Array(await f.arrayBuffer()) }));
      input.remove();
      resolve(files);
    };
    document.body.appendChild(input);
    input.click();
  });
}

export async function pickFiles(opts: { multiple?: boolean; filters?: FileFilter[]; title?: string }): Promise<PickedFile[]> {
  if (!isTauri) {
    const accept = (opts.filters ?? []).flatMap((f) => f.extensions.map((e) => '.' + e)).join(',');
    return browserPick(accept, !!opts.multiple);
  }
  const res = await dialogOpen({ multiple: !!opts.multiple, filters: opts.filters, title: opts.title, directory: false });
  if (!res) return [];
  const list = Array.isArray(res) ? res : [res];
  return list.map((p) => ({ name: baseName(String(p)), path: String(p), read: () => readFile(String(p)) }));
}

export async function pickFolder(title?: string): Promise<string | null> {
  if (!isTauri) return null;
  const res = await dialogOpen({ directory: true, multiple: false, title });
  return res ? String(res) : null;
}

/** Returns a chosen save path (desktop) or a pseudo path starting with "download:" (browser). */
export async function pickSavePath(defaultName: string, filters: FileFilter[], defaultDir?: string): Promise<string | null> {
  if (!isTauri) return 'download:' + defaultName;
  const res = await dialogSave({ defaultPath: defaultDir ? joinPath(defaultDir, defaultName) : defaultName, filters });
  return res ? String(res) : null;
}

export async function readFile(path: string): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer>('read_file', { path });
  return new Uint8Array(buf);
}

export async function writeFile(path: string, data: Uint8Array): Promise<void> {
  if (path.startsWith('download:')) {
    const blob = new Blob([data as BlobPart], { type: path.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = path.slice('download:'.length);
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 2000);
    return;
  }
  await invoke('write_file', data, { headers: { 'x-path': encodeURIComponent(path) } });
}

export interface FileStat {
  exists: boolean;
  is_file: boolean;
  size: number;
  modified: number;
  readonly: boolean;
}

export async function fileStat(path: string): Promise<FileStat> {
  if (!isTauri) return { exists: false, is_file: false, size: 0, modified: 0, readonly: false };
  return invoke<FileStat>('file_stat', { path });
}

export async function searchFiles(dir: string, query: string): Promise<string[]> {
  if (!isTauri) return [];
  return invoke<string[]>('search_files', { dir, query, maxResults: 500, maxDepth: 6 });
}

const LS_KEY = 'torinoko-settings';

export async function loadSettingsRaw(): Promise<string> {
  if (!isTauri) return localStorageGet(LS_KEY) ?? '{}';
  return invoke<string>('load_settings');
}

export async function saveSettingsRaw(json: string): Promise<void> {
  if (!isTauri) {
    localStorageSet(LS_KEY, json);
    return;
  }
  await invoke('save_settings', { json });
}

function localStorageGet(k: string): string | null {
  try {
    return window.localStorage.getItem(k);
  } catch {
    return null;
  }
}
function localStorageSet(k: string, v: string) {
  try {
    window.localStorage.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
}

export async function takeStartupFiles(): Promise<string[]> {
  if (!isTauri) return [];
  return invoke<string[]>('take_startup_files');
}

export async function setFullscreen(value: boolean): Promise<void> {
  if (!isTauri) {
    try {
      if (value) await document.documentElement.requestFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      /* not allowed */
    }
    return;
  }
  await invoke('set_fullscreen', { value });
}

export interface SystemFontFile {
  path: string;
  file: string;
}

export async function listSystemFonts(): Promise<SystemFontFile[]> {
  if (!isTauri) return [];
  return invoke<SystemFontFile[]>('list_system_fonts');
}

export function onFileDrop(handler: (paths: string[]) => void): () => void {
  if (!isTauri) return () => {};
  let unlisten: (() => void) | null = null;
  let disposed = false;
  getCurrentWebview()
    .onDragDropEvent((e) => {
      if (e.payload.type === 'drop') handler(e.payload.paths);
    })
    .then((u) => {
      if (disposed) u();
      else unlisten = u;
    })
    .catch(() => {});
  return () => {
    disposed = true;
    unlisten?.();
  };
}

// ---------- qpdf based operations (desktop only) ----------

export const NATIVE_ONLY = 'この機能はデスクトップ版（Windowsアプリ）でのみ利用できます。';

export interface EncryptionInfo {
  encrypted: boolean;
  password_ok: boolean;
  owner: boolean;
  restrictions: string[];
}

export async function encryptionInfo(data: Uint8Array, password: string): Promise<EncryptionInfo> {
  if (!isTauri) throw new Error(NATIVE_ONLY);
  return invoke<EncryptionInfo>('pdf_encryption_info', data, { headers: { 'x-password': encodeURIComponent(password) } });
}

export async function decryptPdf(data: Uint8Array, password: string): Promise<Uint8Array> {
  if (!isTauri) throw new Error(NATIVE_ONLY);
  return new Uint8Array(await invoke<ArrayBuffer>('pdf_decrypt', data, { headers: { 'x-password': encodeURIComponent(password) } }));
}

export type Permission = 'no-print' | 'low-print' | 'no-modify' | 'no-extract' | 'no-annotate' | 'no-assemble' | 'no-form';

export async function encryptPdf(data: Uint8Array, user: string, owner: string, perms: Permission[]): Promise<Uint8Array> {
  if (!isTauri) throw new Error(NATIVE_ONLY);
  return new Uint8Array(
    await invoke<ArrayBuffer>('pdf_encrypt', data, {
      headers: { 'x-user': encodeURIComponent(user), 'x-owner': encodeURIComponent(owner), 'x-perms': perms.join(',') },
    }),
  );
}

export async function optimizePdf(data: Uint8Array, mode: 'compress' | 'repair'): Promise<Uint8Array> {
  if (!isTauri) throw new Error(NATIVE_ONLY);
  return new Uint8Array(await invoke<ArrayBuffer>('pdf_optimize', data, { headers: { 'x-mode': mode } }));
}

export async function qpdfAvailable(): Promise<boolean> {
  if (!isTauri) return false;
  try {
    return await invoke<boolean>('qpdf_available');
  } catch {
    return false;
  }
}

export function assetUrl(rel: string): string {
  return new URL(rel, document.baseURI).toString();
}
