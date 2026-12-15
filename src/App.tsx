import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { AppApi, AppCtx, PendingImage, Tool, ToolProps, ToastKind, ViewState } from './components/context';
import { Viewer } from './components/Viewer';
import { Sidebar } from './components/Sidebar';
import { Properties } from './components/Properties';
import { DialogHost, DialogState } from './components/Dialogs';
import { Icon } from './components/Icons';
import { loadEditable, PdfTab } from './lib/docModel';
import { loadPdf, PasswordRequiredError, SearchHit } from './lib/pdfjsView';
import { addRecent, DEFAULT_SETTINGS, loadSettings, saveSettingsSoon, Settings } from './lib/settings';
import {
  baseName,
  decryptPdf,
  dirName,
  encryptionInfo,
  isTauri,
  onFileDrop,
  PDF_FILTER,
  pickFiles,
  pickSavePath,
  readFile,
  setFullscreen,
  takeStartupFiles,
  writeFile,
} from './lib/platform';
import { addBlankPage, deletePages, duplicatePages, rotatePages } from './lib/pageOps';
import { normalizeImage } from './lib/imageTools';
import { ensureFonts, defaultFont } from './lib/fontRegistry';

interface Toast {
  id: number;
  msg: string;
  kind: ToastKind;
}

const DEFAULT_VIEW: ViewState = { zoom: 1, fit: 'width', spread: false, page: 0, jump: 0 };

function hasEncryptMarker(b: Uint8Array): boolean {
  const pat = [0x2f, 0x45, 0x6e, 0x63, 0x72, 0x79, 0x70, 0x74]; // "/Encrypt"
  const scan = (from: number, to: number) => {
    for (let i = from; i < to - pat.length; i++) {
      if (b[i] !== 0x2f) continue;
      let ok = true;
      for (let k = 1; k < pat.length; k++)
        if (b[i + k] !== pat[k]) {
          ok = false;
          break;
        }
      if (ok) return true;
    }
    return false;
  };
  const W = 2 * 1024 * 1024;
  if (b.length <= 2 * W) return scan(0, b.length);
  return scan(b.length - W, b.length) || scan(0, W);
}

export function App() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [tabs, setTabs] = useState<PdfTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [views, setViews] = useState<Record<string, ViewState>>({});
  const [tool, setToolState] = useState<Tool>('select');
  const [toolProps, setToolPropsState] = useState<ToolProps>({ color: '#d32f2f', textColor: '#000000', fill: null, highlight: '#ffeb3b', width: 2, opacity: 1, fontId: 'std:Helvetica', size: 12, align: 'left' });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [hits, setHitsState] = useState<{ hits: SearchHit[]; index: number }>({ hits: [], index: 0 });
  const [pending, setPendingState] = useState<PendingImage | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [progress, setProgress] = useState<{ label: string; ratio: number | null; signal: { cancelled: boolean } } | null>(null);
  const [panel, setPanel] = useState<'pages' | 'outline' | 'search' | 'annots'>('pages');
  const [menu, setMenu] = useState<string | null>(null);
  const [width, setWidth] = useState(window.innerWidth);
  const [overlayPanel, setOverlayPanel] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const [fullscreen, setFs] = useState(false);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const settingsLoaded = useRef(false);

  const tab = tabs.find((t) => t.id === activeId) ?? null;
  const view = (activeId && views[activeId]) || DEFAULT_VIEW;

  // ---------------- basic helpers ----------------
  const toast = useCallback((msg: string, kind: ToastKind = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-4), { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 9000 : kind === 'warn' ? 8000 : 4500);
  }, []);

  const updateSettings = useCallback((p: Partial<Settings>) => {
    setSettings((s) => {
      const n = { ...s, ...p };
      if (settingsLoaded.current) saveSettingsSoon(n);
      return n;
    });
  }, []);

  const setView = useCallback(
    (p: Partial<ViewState>) => {
      if (!activeId) return;
      setViews((v) => ({ ...v, [activeId]: { ...(v[activeId] ?? DEFAULT_VIEW), ...p } }));
    },
    [activeId],
  );

  const goToPage = useCallback(
    (page: number) => {
      if (!tab) return;
      const p = Math.max(0, Math.min(tab.pageCount - 1, page));
      setViews((v) => {
        const cur = v[tab.id] ?? DEFAULT_VIEW;
        return { ...v, [tab.id]: { ...cur, page: p, jump: cur.jump + 1 } };
      });
    },
    [tab],
  );

  const run = useCallback(async <T,>(label: string, fn: (progress: (r: number | null) => void, signal: { cancelled: boolean }) => Promise<T>) => {
    const signal = { cancelled: false };
    setProgress({ label, ratio: null, signal });
    try {
      return await fn((r) => setProgress((p) => (p ? { ...p, ratio: r } : p)), signal);
    } finally {
      setProgress(null);
    }
  }, []);

  const ask = useCallback(
    (title: string, message: string, buttons: { label: string; value: string; primary?: boolean; danger?: boolean }[]) =>
      new Promise<string | null>((resolve) => setDialog({ name: 'confirm', data: { title, message, buttons, resolve } })),
    [],
  );

  const askPassword = useCallback((name: string, incorrect: boolean, owner = false) => new Promise<string | null>((resolve) => setDialog({ name: 'password', data: { name, incorrect, owner, resolve } })), []);

  // ---------------- open ----------------
  const openBytes = useCallback(
    async (name: string, path: string | null, bytes: Uint8Array) => {
      if (path) {
        const existing = tabsRef.current.find((t) => t.path === path);
        if (existing) {
          setActiveId(existing.id);
          return;
        }
      }
      if (bytes.length === 0) throw new Error(`「${name}」は空のファイルです`);
      const head = String.fromCharCode(...bytes.subarray(0, Math.min(1024, bytes.length)));
      if (!head.includes('%PDF-')) throw new Error(`「${name}」はPDFファイルではありません（拡張子が .pdf でも中身が異なる可能性があります）`);
      let password: string | undefined;
      let incorrect = false;
      let loaded: { pdf: Awaited<ReturnType<typeof loadPdf>['promise']>; cancel: () => void } | null = null;
      while (!loaded) {
        const h = loadPdf(bytes, password);
        try {
          const pdf = await run(`「${name}」を読み込んでいます`, async (_p, signal) => {
            const t = setInterval(() => signal.cancelled && h.cancel(), 100);
            try {
              return await h.promise;
            } finally {
              clearInterval(t);
            }
          });
          loaded = { pdf: pdf!, cancel: h.cancel };
        } catch (e) {
          if (e instanceof PasswordRequiredError) {
            incorrect = e.incorrect;
            const pw = await askPassword(name, incorrect);
            if (pw === null) return;
            password = pw;
            continue;
          }
          throw e;
        }
      }
      const t = new PdfTab(name, path, bytes);
      t.setPdf(loaded.pdf, loaded.cancel);
      if (hasEncryptMarker(bytes)) {
        if (!isTauri) {
          t.readOnly = true;
          t.readOnlyReason = '暗号化されたPDFの編集・保存はデスクトップ版でのみ可能です（閲覧のみ）。';
        } else {
          try {
            let info = await encryptionInfo(bytes, password ?? '');
            if (info.encrypted) {
              if (info.restrictions.length && !info.owner) {
                const pw = await askPassword(name, false, true);
                if (pw) {
                  const i2 = await encryptionInfo(bytes, pw);
                  if (i2.owner) {
                    info = i2;
                    password = pw;
                  } else toast('権限パスワードが違います。閲覧のみで開きます。', 'warn');
                }
              }
              if (info.restrictions.length && !info.owner) {
                t.readOnly = true;
                t.readOnlyReason = `作成者により操作が制限されたPDFです（${info.restrictions.join('、')}）。権限パスワードなしでは編集できません。`;
                if (info.restrictions.some((r) => r.startsWith('print'))) t.readOnlyReason += ' 印刷も制限されています。';
              } else {
                const dec = await decryptPdf(bytes, password ?? '');
                t.bytes = dec;
                if (password && !info.owner) {
                  t.encryption = { userPassword: password, ownerPassword: password, permissions: [], keep: true };
                  toast('パスワード付きPDFです。保存時は同じパスワード（AES-256）で再暗号化されます。');
                } else if (password && info.owner) {
                  t.encryption = { userPassword: '', ownerPassword: password, permissions: [], keep: false };
                  toast('権限パスワードで開きました。保存時は暗号化されません。必要に応じて「保護」→「パスワード設定」で再設定してください。', 'warn');
                }
                await t.reload();
              }
            }
          } catch (e) {
            t.readOnly = true;
            t.readOnlyReason = '暗号化情報を確認できなかったため閲覧のみで開きました: ' + (e as Error).message;
          }
        }
      } else {
        try {
          const { PDFDocument } = await import('pdf-lib');
          const d = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false, ignoreEncryption: true });
          t.outline = (await import('./lib/outline')).readOutline(d);
        } catch {
          // pdf-lib cannot parse: try repair path lazily when editing
        }
      }
      setTabs((ts) => [...ts, t]);
      setActiveId(t.id);
      setViews((v) => ({ ...v, [t.id]: { ...DEFAULT_VIEW } }));
      if (path)
        setSettings((s) => {
          const n = addRecent(s, { path, name, openedAt: Date.now(), size: bytes.length, pages: loaded!.pdf.numPages });
          saveSettingsSoon(n);
          return n;
        });
      if (loaded.pdf.numPages > 2000) toast(`ページ数が多いPDFです（${loaded.pdf.numPages}ページ）。表示は必要なページだけを順次描画します。`);
    },
    [run, askPassword, toast, updateSettings],
  );

  const openPath = useCallback(
    async (path: string) => {
      try {
        if (!/\.pdf$/i.test(path)) throw new Error('PDFファイル（.pdf）を選択してください: ' + baseName(path));
        const bytes = await run('ファイルを読み込んでいます', () => readFile(path));
        if (bytes) await openBytes(baseName(path), path, bytes);
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    },
    [openBytes, run, toast],
  );

  const openDialogFiles = useCallback(async () => {
    const files = await pickFiles({ multiple: true, filters: [PDF_FILTER], title: 'PDFを開く' });
    for (const f of files) {
      try {
        await openBytes(f.name, f.path, await f.read());
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    }
  }, [openBytes, toast]);

  // ---------------- save ----------------
  const saveAs = useCallback(
    async (t: PdfTab) => {
      const dir = settings.defaultSaveDir ?? (t.path ? dirName(t.path) : undefined);
      const path = await pickSavePath(t.name, [PDF_FILTER], dir);
      if (!path) return false;
      const bytes = await run('保存しています', () => t.buildOutput());
      if (!bytes) return false;
      await writeFile(path, bytes);
      if (!path.startsWith('download:')) {
        t.path = path;
        t.name = baseName(path);
        setSettings((s) => {
          const n = addRecent(s, { path, name: t.name, openedAt: Date.now(), size: bytes.length, pages: t.pageCount });
          saveSettingsSoon(n);
          return n;
        });
      }
      t.dirty = false;
      t.emit();
      setTabs((x) => [...x]);
      toast(path.startsWith('download:') ? 'ダウンロードしました' : `保存しました: ${path}`);
      return true;
    },
    [run, settings.defaultSaveDir, toast],
  );

  const save = useCallback(
    async (t: PdfTab) => {
      try {
        if (t.readOnly) throw new Error(t.readOnlyReason || '読み取り専用のため保存できません');
        if (!t.path || !isTauri) return await saveAs(t);
        const bytes = await run('保存しています', () => t.buildOutput());
        if (!bytes) return false;
        await writeFile(t.path, bytes);
        t.dirty = false;
        t.emit();
        setTabs((x) => [...x]);
        toast('保存しました');
        return true;
      } catch (e) {
        toast('保存できませんでした: ' + (e as Error).message, 'error');
        return false;
      }
    },
    [run, saveAs, toast],
  );

  const closeTab = useCallback(
    async (t: PdfTab) => {
      if (t.dirty && !t.readOnly) {
        const r = await ask('変更が保存されていません', `「${t.name}」の変更を保存しますか？`, [
          { label: '保存する', value: 'save', primary: true },
          { label: '保存しない', value: 'discard', danger: true },
          { label: 'キャンセル', value: 'cancel' },
        ]);
        if (r === 'cancel' || r === null) return false;
        if (r === 'save' && !(await save(t))) return false;
      }
      t.destroy();
      setTabs((ts) => {
        const i = ts.findIndex((x) => x.id === t.id);
        const n = ts.filter((x) => x.id !== t.id);
        if (activeId === t.id) setActiveId(n[Math.max(0, i - 1)]?.id ?? null);
        return n;
      });
      return true;
    },
    [ask, save, activeId],
  );

  // ---------------- actions ----------------
  const pageTargets = useCallback(() => (selectedPages.length ? selectedPages : [view.page]), [selectedPages, view.page]);

  const commitPages = useCallback(
    async (label: string, fn: Parameters<PdfTab['commit']>[1], msg: string) => {
      if (!tab) return;
      try {
        await tab.commit(label, fn);
        setSelectedPages([]);
        toast(msg);
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    },
    [tab, toast],
  );

  const action = useCallback(
    async (name: string, arg?: unknown) => {
      setMenu(null);
      const needTab = () => {
        if (!tab) {
          toast('PDFを開いてください', 'warn');
          return false;
        }
        return true;
      };
      const needWritable = () => {
        if (!needTab()) return false;
        if (tab!.readOnly) {
          toast(tab!.readOnlyReason || '読み取り専用です', 'warn');
          return false;
        }
        return true;
      };
      switch (name) {
        case 'open':
          return openDialogFiles();
        case 'openPath':
          return openPath(arg as string);
        case 'openBytes': {
          const a = arg as { name: string; bytes: Uint8Array; path: string | null };
          try {
            await openBytes(a.name, a.path, a.bytes);
            const t = tabsRef.current[tabsRef.current.length - 1];
            if (t && !a.path) {
              t.dirty = true;
              t.emit();
            }
          } catch (e) {
            toast((e as Error).message, 'error');
          }
          return;
        }
        case 'save':
          return needTab() && save(tab!);
        case 'saveAs':
          if (!needTab()) return;
          try {
            await saveAs(tab!);
          } catch (e) {
            toast('保存できませんでした: ' + (e as Error).message, 'error');
          }
          return;
        case 'close':
          return tab && closeTab(tab);
        case 'undo':
          if (tab?.canUndo) await tab.undo();
          setSelectedId(null);
          return;
        case 'redo':
          if (tab?.canRedo) await tab.redo();
          return;
        case 'deleteSelected':
          if (tab && selectedId) {
            tab.removeOverlay(selectedId);
            setSelectedId(null);
          }
          return;
        case 'print':
          if (!needTab()) return;
          if (tab!.readOnly && /印刷も制限/.test(tab!.readOnlyReason)) return toast('このPDFは作成者により印刷が制限されています', 'warn');
          return setDialog({ name: 'print' });
        case 'rotate':
          if (!needWritable()) return;
          return commitPages('回転', (d) => rotatePages(d, pageTargets(), (arg as number) ?? 90), 'ページを回転しました');
        case 'addPage':
          if (!needWritable()) return;
          return commitPages('ページ追加', (d) => addBlankPage(d, view.page + 1), '空白ページを追加しました');
        case 'duplicate':
          if (!needWritable()) return;
          return commitPages('ページ複製', (d) => duplicatePages(d, pageTargets()), 'ページを複製しました');
        case 'deletePages': {
          if (!needWritable()) return;
          const targets = pageTargets();
          const r = await ask('ページの削除', `${targets.map((p) => p + 1).join(', ')}ページを削除しますか？（元に戻すで取り消せます）`, [
            { label: '削除', value: 'ok', danger: true },
            { label: 'キャンセル', value: 'cancel' },
          ]);
          if (r !== 'ok') return;
          return commitPages('ページ削除', (d) => deletePages(d, targets), 'ページを削除しました');
        }
        case 'insertImage': {
          const [f] = await pickFiles({ filters: [{ name: '画像', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'] }], title: '挿入する画像' });
          if (!f) return;
          try {
            const n = await normalizeImage(await f.read(), f.name);
            const url = URL.createObjectURL(new Blob([n.data as BlobPart], { type: n.mime }));
            setPendingState({ ...n, signature: false, url });
            setToolState('image');
            toast('ページ上をクリック（またはドラッグ）して画像を配置してください');
          } catch (e) {
            toast((e as Error).message, 'error');
          }
          return;
        }
        case 'signature':
          return setDialog({ name: 'signature' });
        case 'extractText':
          if (!needTab()) return;
          return setDialog({ name: 'text', data: { title: 'テキスト抽出', fromDoc: true } });
        case 'fullscreen': {
          const v = !fullscreen;
          await setFullscreen(v);
          setFs(v);
          return;
        }
        case 'theme':
          return updateSettings({ theme: (document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark') as Settings['theme'] });
        case 'toggleFav':
          if (tab?.path) updateSettings({ favorites: settings.favorites.includes(tab.path) ? settings.favorites.filter((p) => p !== tab.path) : [tab.path, ...settings.favorites] });
          return;
        case 'repair':
          if (!needWritable()) return;
          try {
            await loadEditable(tab!.bytes);
            toast('このPDFは正常に読み込めます');
          } catch (e) {
            toast((e as Error).message, 'error');
          }
          return;
        default:
          if (['info', 'pageNumbers', 'resize', 'margins', 'split', 'insertPages', 'extract', 'encrypt', 'exportImages', 'ocr', 'compress'].includes(name) && !needTab()) return;
          if (['pageNumbers', 'resize', 'margins', 'insertPages', 'ocr', 'compress'].includes(name) && !needWritable()) return;
          setDialog({ name, data: arg });
      }
    },
    [tab, openDialogFiles, openPath, openBytes, save, saveAs, closeTab, selectedId, commitPages, pageTargets, view.page, ask, toast, fullscreen, updateSettings, settings.favorites],
  );

  // ---------------- effects ----------------
  useEffect(() => {
    loadSettings().then((s) => {
      settingsLoaded.current = true;
      setSettings(s);
    });
    ensureFonts().then(() => {
      const jp = defaultFont(true);
      setToolPropsState((p) => ({ ...p, fontId: jp.id }));
    });
    takeStartupFiles()
      .then((files) => files.forEach((f) => openPath(f)))
      .catch(() => {});
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => onFileDrop((paths) => paths.forEach((p) => openPath(p))), [openPath]);

  // browser drag & drop fallback
  useEffect(() => {
    if (isTauri) return;
    const over = (e: DragEvent) => e.preventDefault();
    const drop = async (e: DragEvent) => {
      e.preventDefault();
      for (const f of Array.from(e.dataTransfer?.files ?? [])) {
        try {
          await openBytes(f.name, null, new Uint8Array(await f.arrayBuffer()));
        } catch (err) {
          toast((err as Error).message, 'error');
        }
      }
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [openBytes, toast]);

  // theme
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = settings.theme === 'system' ? (mq.matches ? 'dark' : 'light') : settings.theme;
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme]);

  // unsaved changes guard
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (tabsRef.current.some((t) => t.dirty && !t.readOnly)) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', before);
    let unlisten: (() => void) | null = null;
    if (isTauri) {
      const w = getCurrentWindow();
      w.onCloseRequested(async (ev) => {
        const dirty = tabsRef.current.filter((t) => t.dirty && !t.readOnly);
        if (!dirty.length) return;
        ev.preventDefault();
        const r = await new Promise<string | null>((resolve) =>
          setDialog({
            name: 'confirm',
            data: {
              title: '保存されていない変更があります',
              message: `${dirty.map((t) => t.name).join('\n')}\n\n保存せずに終了しますか？`,
              buttons: [
                { label: '保存せずに終了', value: 'quit', danger: true },
                { label: 'キャンセル', value: 'cancel', primary: true },
              ],
              resolve,
            },
          }),
        );
        if (r === 'quit') await w.destroy();
      })
        .then((u) => (unlisten = u))
        .catch(() => {});
    }
    return () => {
      window.removeEventListener('beforeunload', before);
      unlisten?.();
    };
  }, []);

  // keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog) return;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName);
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (ctrl) {
        const map: Record<string, () => void> = {
          o: () => action('open'),
          s: () => action(e.shiftKey ? 'saveAs' : 'save'),
          p: () => action('print'),
          w: () => action('close'),
          f: () => setPanel('search'),
          d: () => action('info'),
          '=': () => setView({ zoom: Math.min(8, view.zoom * 1.2), fit: null }),
          '+': () => setView({ zoom: Math.min(8, view.zoom * 1.2), fit: null }),
          ';': () => setView({ zoom: Math.min(8, view.zoom * 1.2), fit: null }),
          '-': () => setView({ zoom: Math.max(0.1, view.zoom / 1.2), fit: null }),
          '0': () => setView({ zoom: 1, fit: null }),
        };
        if (!typing || ['o', 's', 'p', 'w'].includes(k)) {
          if (k === 'z' && !typing) {
            e.preventDefault();
            action(e.shiftKey ? 'redo' : 'undo');
            return;
          }
          if (k === 'y' && !typing) {
            e.preventDefault();
            action('redo');
            return;
          }
          if (k === 'tab' && tabs.length > 1) {
            e.preventDefault();
            const i = tabs.findIndex((t) => t.id === activeId);
            setActiveId(tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length].id);
            return;
          }
          if (map[k]) {
            e.preventDefault();
            map[k]();
          }
        }
        return;
      }
      if (typing) return;
      if (e.key === 'F11') {
        e.preventDefault();
        action('fullscreen');
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedId) action('deleteSelected');
      } else if (e.key === 'Escape') {
        setSelectedId(null);
        setToolState('select');
        if (fullscreen) action('fullscreen');
      } else if (tab && (e.key === 'PageDown' || e.key === 'ArrowRight')) goToPage(view.page + (view.spread ? 2 : 1));
      else if (tab && (e.key === 'PageUp' || e.key === 'ArrowLeft')) goToPage(view.page - (view.spread ? 2 : 1));
      else if (tab && e.key === 'Home') goToPage(0);
      else if (tab && e.key === 'End') goToPage(tab.pageCount - 1);
      else if (k === 'v') setToolState('select');
      else if (k === 'h') setToolState('hand');
      else if (k === 't') setToolState('addText');
      else if (k === 'e') setToolState('editText');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [action, dialog, tab, view, setView, goToPage, selectedId, tabs, activeId, fullscreen]);

  const api: AppApi = useMemo(
    () => ({
      tab,
      view,
      setView,
      goToPage,
      tool,
      setTool: (t: Tool) => {
        setToolState(t);
        setSelectedId(null);
      },
      toolProps,
      setToolProps: (p: Partial<ToolProps>) => setToolPropsState((x) => ({ ...x, ...p })),
      selectedId,
      setSelectedId,
      selectedPages,
      setSelectedPages,
      hits: hits.hits,
      hitIndex: hits.index,
      setHits: (h: SearchHit[], index = 0) => setHitsState({ hits: h, index }),
      pending,
      setPending: setPendingState,
      settings,
      updateSettings,
      toast,
      run,
      openDialog: (name: string, data?: unknown) => setDialog({ name, data }),
      action,
    }),
    [tab, view, setView, goToPage, tool, toolProps, selectedId, selectedPages, hits, pending, settings, updateSettings, toast, run, action],
  );

  const narrowRight = width <= 1100;
  const narrowLeft = width <= 800;
  const showLeft = narrowLeft ? overlayPanel.left : settings.showLeft;
  const showRight = narrowRight ? overlayPanel.right : settings.showRight;
  const toggleLeft = () => (narrowLeft ? setOverlayPanel((o) => ({ ...o, left: !o.left })) : updateSettings({ showLeft: !settings.showLeft }));
  const toggleRight = () => (narrowRight ? setOverlayPanel((o) => ({ ...o, right: !o.right })) : updateSettings({ showRight: !settings.showRight }));

  const ro = !!tab?.readOnly;
  const menus: { id: string; label: string; items: ({ label: string; act: string; arg?: unknown; kbd?: string; disabled?: boolean } | null)[] }[] = [
    {
      id: 'file',
      label: 'ファイル',
      items: [
        { label: '開く…', act: 'open', kbd: 'Ctrl+O' },
        { label: 'ファイル管理（最近・お気に入り・検索）…', act: 'files' },
        null,
        { label: '保存', act: 'save', kbd: 'Ctrl+S', disabled: !tab || ro },
        { label: '名前を付けて保存…', act: 'saveAs', kbd: 'Ctrl+Shift+S', disabled: !tab || ro },
        { label: tab?.path && settings.favorites.includes(tab.path) ? 'お気に入りから外す' : 'お気に入りに追加', act: 'toggleFav', disabled: !tab?.path },
        null,
        { label: '印刷…', act: 'print', kbd: 'Ctrl+P', disabled: !tab },
        { label: 'PDF情報…', act: 'info', kbd: 'Ctrl+D', disabled: !tab },
        null,
        { label: 'タブを閉じる', act: 'close', kbd: 'Ctrl+W', disabled: !tab },
        { label: '設定…', act: 'settings' },
      ],
    },
    {
      id: 'edit',
      label: '編集',
      items: [
        { label: '元に戻す', act: 'undo', kbd: 'Ctrl+Z', disabled: !tab?.canUndo },
        { label: 'やり直し', act: 'redo', kbd: 'Ctrl+Y', disabled: !tab?.canRedo },
        { label: '選択した項目を削除', act: 'deleteSelected', kbd: 'Delete', disabled: !selectedId },
        null,
        { label: '画像を挿入…', act: 'insertImage', disabled: !tab || ro },
        { label: '署名…', act: 'signature', disabled: !tab || ro },
      ],
    },
    {
      id: 'view',
      label: '表示',
      items: [
        { label: '拡大', act: 'zoomIn', kbd: 'Ctrl++' },
        { label: '縮小', act: 'zoomOut', kbd: 'Ctrl+-' },
        { label: '100%', act: 'zoom100', kbd: 'Ctrl+0' },
        { label: 'ページ幅に合わせる', act: 'fitWidth' },
        { label: 'ページ全体を表示', act: 'fitPage' },
        { label: view.spread ? '単ページ表示' : '見開き表示', act: 'spread' },
        null,
        { label: '全画面表示', act: 'fullscreen', kbd: 'F11' },
        { label: '左パネルの表示切替', act: 'toggleLeft' },
        { label: '右パネルの表示切替', act: 'toggleRight' },
        { label: 'ライト/ダーク切替', act: 'theme' },
      ],
    },
    {
      id: 'page',
      label: 'ページ',
      items: [
        { label: '空白ページを追加', act: 'addPage', disabled: !tab || ro },
        { label: '選択ページを削除', act: 'deletePages', disabled: !tab || ro },
        { label: '選択ページを複製', act: 'duplicate', disabled: !tab || ro },
        { label: '右に90°回転', act: 'rotate', arg: 90, disabled: !tab || ro },
        { label: '左に90°回転', act: 'rotate', arg: -90, disabled: !tab || ro },
        null,
        { label: 'ページを抽出…', act: 'extract', disabled: !tab },
        { label: '他のPDFからページを挿入…', act: 'insertPages', disabled: !tab || ro },
        { label: 'PDFを結合…', act: 'merge' },
        { label: 'PDFを分割…', act: 'split', disabled: !tab },
        null,
        { label: 'ページサイズを変更…', act: 'resize', disabled: !tab || ro },
        { label: '余白を調整…', act: 'margins', disabled: !tab || ro },
        { label: 'ページ番号を追加…', act: 'pageNumbers', disabled: !tab || ro },
      ],
    },
    {
      id: 'convert',
      label: '変換',
      items: [
        { label: '画像からPDFを作成…', act: 'imagesToPdf' },
        { label: 'WordからPDFへ（簡易）…', act: 'office', arg: { kind: 'docx' } },
        { label: 'ExcelからPDFへ（簡易）…', act: 'office', arg: { kind: 'xlsx' } },
        null,
        { label: 'PDFから画像へ…', act: 'exportImages', disabled: !tab },
        { label: 'テキストを抽出…', act: 'extractText', disabled: !tab },
        { label: 'PDFを圧縮…', act: 'compress', disabled: !tab || ro },
        null,
        { label: 'OCR（文字認識）…', act: 'ocr', disabled: !tab || ro },
      ],
    },
    {
      id: 'protect',
      label: '保護',
      items: [{ label: 'パスワードを設定・解除…', act: 'encrypt', disabled: !tab || ro }],
    },
    {
      id: 'help',
      label: 'ヘルプ',
      items: [
        { label: '使い方・ショートカット', act: 'help' },
        { label: 'このソフトについて・ライセンス', act: 'about' },
      ],
    },
  ];

  const menuAct = (act: string, arg?: unknown) => {
    setMenu(null);
    const z = view.zoom;
    switch (act) {
      case 'zoomIn':
        return setView({ zoom: Math.min(8, z * 1.2), fit: null });
      case 'zoomOut':
        return setView({ zoom: Math.max(0.1, z / 1.2), fit: null });
      case 'zoom100':
        return setView({ zoom: 1, fit: null });
      case 'fitWidth':
        return setView({ fit: 'width' });
      case 'fitPage':
        return setView({ fit: 'page' });
      case 'spread':
        return setView({ spread: !view.spread });
      case 'toggleLeft':
        return toggleLeft();
      case 'toggleRight':
        return toggleRight();
      default:
        return action(act, arg);
    }
  };

  const tools: [Tool, string, string, string?][] = [
    ['select', 'select', '選択 (V)'],
    ['hand', 'hand', 'スクロール (H)'],
    ['textSelect', 'textSelect', 'テキスト選択・コピー'],
    ['editText', 'editText', '既存テキストの編集 (E)'],
    ['addText', 'addText', 'テキスト追加 (T)'],
    ['image', 'image', '画像の挿入'],
    ['highlight', 'highlight', 'ハイライト'],
    ['underline', 'underline', '下線'],
    ['strikeout', 'strike', '取り消し線'],
    ['note', 'note', 'コメント'],
    ['rect', 'rect', '四角形'],
    ['ellipse', 'ellipse', '楕円'],
    ['line', 'line', '直線'],
    ['arrow', 'arrow', '矢印'],
    ['pen', 'pen', 'フリーハンド'],
    ['signature', 'signature', '署名'],
  ];

  const zoomPct = Math.round(view.zoom * 100);

  return (
    <AppCtx.Provider value={api}>
      <div className="app" onMouseDown={(e) => menu && !(e.target as HTMLElement).closest('.menu') && setMenu(null)}>
        <div className="topbar">
          <div className="brand">
            <img src="app-icon.png" alt="" />
            <span>Torinoko PDF</span>
          </div>
          {menus.map((m) => (
            <div className="menu" key={m.id}>
              <button onClick={() => setMenu(menu === m.id ? null : m.id)} onMouseEnter={() => menu && setMenu(m.id)} aria-haspopup="true" aria-expanded={menu === m.id}>
                {m.label}
              </button>
              {menu === m.id && (
                <div className="menu-pop" role="menu">
                  {m.items.map((it, i) =>
                    it ? (
                      <button key={i} role="menuitem" disabled={it.disabled} onClick={() => menuAct(it.act, it.arg)}>
                        <span>{it.label}</span>
                        {it.kbd && <span className="kbd">{it.kbd}</span>}
                      </button>
                    ) : (
                      <hr key={i} />
                    ),
                  )}
                </div>
              )}
            </div>
          ))}
          <div className="sep" />
          <div className="tabs" role="tablist" aria-label="開いているPDF">
            {tabs.map((t) => (
              <div key={t.id} className={'tab' + (t.id === activeId ? ' active' : '')} role="tab" aria-selected={t.id === activeId} onClick={() => setActiveId(t.id)} title={t.path ?? t.name}>
                {t.dirty && <span className="dirty-dot" title="未保存の変更" />}
                {t.readOnly && <Icon name="lock" size={13} />}
                <span className="name">{t.name}</span>
                <button
                  className="x"
                  aria-label={`${t.name}を閉じる`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(t);
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <button className="tbtn" title="ライト/ダーク切替" onClick={() => action('theme')} aria-label="テーマ切替">
            <Icon name={document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon'} />
          </button>
        </div>
        <div className="toolrow" role="toolbar" aria-label="ツール">
          <button className="tbtn" title="開く (Ctrl+O)" onClick={() => action('open')} aria-label="開く">
            <Icon name="open" />
          </button>
          <button className="tbtn" title="保存 (Ctrl+S)" onClick={() => action('save')} disabled={!tab || ro} aria-label="保存">
            <Icon name="save" />
          </button>
          <button className="tbtn" title="印刷 (Ctrl+P)" onClick={() => action('print')} disabled={!tab} aria-label="印刷">
            <Icon name="print" />
          </button>
          <div className="sep" />
          <button className="tbtn" title="元に戻す (Ctrl+Z)" onClick={() => action('undo')} disabled={!tab?.canUndo} aria-label="元に戻す">
            <Icon name="undo" />
          </button>
          <button className="tbtn" title="やり直し (Ctrl+Y)" onClick={() => action('redo')} disabled={!tab?.canRedo} aria-label="やり直し">
            <Icon name="redo" />
          </button>
          <div className="sep" />
          {tools.map(([t, icon, label]) => (
            <button
              key={t}
              className={'tbtn' + (tool === t ? ' active' : '')}
              title={label}
              aria-label={label}
              aria-pressed={tool === t}
              disabled={!tab}
              onClick={() => {
                api.setTool(t);
                if (t === 'image' && !pending) action('insertImage');
                if (t === 'signature' && !(pending && pending.signature)) action('signature');
              }}
            >
              <Icon name={icon} />
            </button>
          ))}
          <div className="spacer" />
          <button className="tbtn" title="文字検索 (Ctrl+F)" onClick={() => (setPanel('search'), !showLeft && toggleLeft())} disabled={!tab} aria-label="検索">
            <Icon name="search" />
          </button>
          <button className={'tbtn' + (showLeft ? ' active' : '')} title="左パネル" onClick={toggleLeft} aria-label="左パネル">
            <Icon name="sidebar" />
          </button>
          <button className={'tbtn' + (showRight ? ' active' : '')} title="右パネル（プロパティ）" onClick={toggleRight} aria-label="右パネル">
            <Icon name="panel" />
          </button>
        </div>
        <div className={'main' + (!showLeft || narrowLeft ? ' no-left' : '') + (!showRight || narrowRight ? ' no-right' : '')} style={{ position: 'relative' }}>
          <aside className={'left' + (narrowLeft && showLeft ? ' force' : '')} style={!showLeft ? { display: 'none' } : undefined} aria-label="ページ一覧・しおり・検索">
            {showLeft && <Sidebar panel={panel} setPanel={setPanel} />}
          </aside>
          {tab ? (
            <Viewer key={tab.id} />
          ) : (
            <div className="viewer">
              <div className="empty">
                <img src="app-icon.png" alt="" />
                <div className="drop-zone">
                  <p style={{ fontSize: 15, color: 'var(--text)' }}>PDFファイルをここにドラッグ＆ドロップ</p>
                  <p>または</p>
                  <button className="btn primary" onClick={() => action('open')}>
                    PDFを開く
                  </button>
                </div>
                {settings.recent.length > 0 && (
                  <div style={{ minWidth: 320, maxWidth: 520, width: '100%' }}>
                    <p style={{ textAlign: 'left', margin: '8px 0' }}>最近使ったファイル</p>
                    <div className="list">
                      {settings.recent.slice(0, 8).map((r) => (
                        <button key={r.path} className="list-item" onClick={() => openPath(r.path)} title={r.path}>
                          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
                          <small>{new Date(r.openedAt).toLocaleDateString('ja-JP')}</small>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <p className="hint">ファイルはこのPC内だけで処理され、外部には送信されません。</p>
              </div>
            </div>
          )}
          <aside className={'right' + (narrowRight && showRight ? ' force' : '')} style={!showRight ? { display: 'none' } : undefined} aria-label="プロパティ">
            {showRight && <Properties />}
          </aside>
        </div>
        <div className="statusbar">
          {tab ? (
            <>
              <button className="tbtn" onClick={() => goToPage(0)} title="最初のページ" aria-label="最初のページ">
                <Icon name="first" size={15} />
              </button>
              <button className="tbtn" onClick={() => goToPage(view.page - (view.spread ? 2 : 1))} title="前のページ" aria-label="前のページ">
                <Icon name="prev" size={15} />
              </button>
              <PageInput page={view.page} total={tab.pageCount} onGo={goToPage} />
              <span>/ {tab.pageCount}</span>
              <button className="tbtn" onClick={() => goToPage(view.page + (view.spread ? 2 : 1))} title="次のページ" aria-label="次のページ">
                <Icon name="next" size={15} />
              </button>
              <button className="tbtn" onClick={() => goToPage(tab.pageCount - 1)} title="最後のページ" aria-label="最後のページ">
                <Icon name="last" size={15} />
              </button>
              <div className="sep" />
              <button className="tbtn" onClick={() => menuAct('zoomOut')} title="縮小" aria-label="縮小">
                <Icon name="zoomOut" size={16} />
              </button>
              <input type="range" min={10} max={400} value={Math.min(400, zoomPct)} onChange={(e) => setView({ zoom: Number(e.target.value) / 100, fit: null })} aria-label="表示倍率" />
              <button className="tbtn" onClick={() => menuAct('zoomIn')} title="拡大" aria-label="拡大">
                <Icon name="zoomIn" size={16} />
              </button>
              <select
                value={view.fit ?? String(zoomPct)}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'width' || v === 'page') setView({ fit: v });
                  else setView({ zoom: Number(v) / 100, fit: null });
                }}
                aria-label="表示倍率の選択"
              >
                {!view.fit && ![50, 75, 100, 125, 150, 200, 300, 400].includes(zoomPct) && <option value={String(zoomPct)}>{zoomPct}%</option>}
                <option value="width">ページ幅</option>
                <option value="page">ページ全体</option>
                {[50, 75, 100, 125, 150, 200, 300, 400].map((z) => (
                  <option key={z} value={String(z)}>
                    {z}%
                  </option>
                ))}
              </select>
              <button className={'tbtn' + (view.fit === 'width' ? ' active' : '')} onClick={() => menuAct('fitWidth')} title="ページ幅に合わせる" aria-label="ページ幅に合わせる">
                <Icon name="fitWidth" size={16} />
              </button>
              <button className={'tbtn' + (view.fit === 'page' ? ' active' : '')} onClick={() => menuAct('fitPage')} title="ページ全体を表示" aria-label="ページ全体を表示">
                <Icon name="fitPage" size={16} />
              </button>
              <button className={'tbtn' + (view.spread ? ' active' : '')} onClick={() => menuAct('spread')} title="見開き表示" aria-label="見開き表示">
                <Icon name="spread" size={16} />
              </button>
              <button className="tbtn" onClick={() => action('fullscreen')} title="全画面 (F11)" aria-label="全画面表示">
                <Icon name="fullscreen" size={16} />
              </button>
              <div className="spacer" />
              <span className="muted">{tab.busy ? '処理中…' : tab.dirty ? '未保存' : ''}</span>
            </>
          ) : (
            <span className="muted">準備完了</span>
          )}
        </div>
      </div>
      <DialogHost dialog={dialog} close={() => setDialog(null)} />
      {progress && (
        <div className="progress" role="status">
          <span>{progress.label}</span>
          <div className="bar">
            <div style={{ width: progress.ratio === null ? '30%' : `${Math.round(progress.ratio * 100)}%` }} />
          </div>
          <button className="btn" onClick={() => (progress.signal.cancelled = true)}>
            キャンセル
          </button>
        </div>
      )}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={'toast ' + t.kind} onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
            {t.msg}
          </div>
        ))}
      </div>
      <div id="print-root" />
    </AppCtx.Provider>
  );
}

function PageInput({ page, total, onGo }: { page: number; total: number; onGo: (p: number) => void }) {
  const [v, setV] = useState(String(page + 1));
  useEffect(() => setV(String(page + 1)), [page]);
  return (
    <input
      type="number"
      min={1}
      max={total}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && onGo((parseInt(v, 10) || 1) - 1)}
      onBlur={() => setV(String(page + 1))}
      aria-label="ページ番号"
    />
  );
}
