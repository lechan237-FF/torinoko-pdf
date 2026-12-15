import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { PDFDocument } from 'pdf-lib';
import { Modal } from './Modal';
import { useApp, useTab } from './context';
import { formatBytes } from './Properties';
import { editTextRun, TextRun } from '../lib/textEdit';
import { addPageNumbers, adjustMargins, extractPages, getDocInfo, insertPagesFrom, mergeDocuments, NumberPosition, PAGE_SIZES, parseRanges, resizePages, setDocInfo, splitDocument } from '../lib/pageOps';
import { fontById, fontForText, getFonts, ensureFonts } from '../lib/fontRegistry';
import { hexToRgb, rgbToHex } from '../lib/types';
import { baseName, dirName, encryptPdf, fileStat, isTauri, joinPath, optimizePdf, PDF_FILTER, Permission, pickFiles, pickFolder, pickSavePath, safeFileName, searchFiles, writeFile } from '../lib/platform';
import { loadEditable } from '../lib/docModel';
import { renderToBlob, extractAllText } from '../lib/pdfjsView';
import { docxToPdf, xlsxToPdf } from '../lib/officeConvert';
import { imagesToPdf, normalizeImage, NormImage, recompressImages } from '../lib/imageTools';
import { uid } from '../lib/bytes';

export interface DialogState {
  name: string;
  data?: unknown;
}

type Close = () => void;

export function DialogHost({ dialog, close }: { dialog: DialogState | null; close: Close }) {
  if (!dialog) return null;
  const d = dialog.data as never;
  switch (dialog.name) {
    case 'editText':
      return <EditTextDialog data={d} close={close} />;
    case 'info':
      return <InfoDialog close={close} />;
    case 'pageNumbers':
      return <PageNumberDialog close={close} />;
    case 'resize':
      return <ResizeDialog close={close} />;
    case 'margins':
      return <MarginDialog close={close} />;
    case 'split':
      return <SplitDialog close={close} />;
    case 'merge':
      return <MergeDialog close={close} />;
    case 'insertPages':
      return <InsertPagesDialog close={close} />;
    case 'extract':
      return <ExtractDialog close={close} />;
    case 'encrypt':
      return <EncryptDialog close={close} />;
    case 'exportImages':
      return <ExportImagesDialog close={close} />;
    case 'office':
      return <OfficeDialog data={d} close={close} />;
    case 'imagesToPdf':
      return <ImagesToPdfDialog close={close} />;
    case 'ocr':
      return <OcrDialog close={close} />;
    case 'compress':
      return <CompressDialog close={close} />;
    case 'print':
      return <PrintDialog close={close} />;
    case 'signature':
      return <SignatureDialog close={close} />;
    case 'files':
      return <FilesDialog close={close} />;
    case 'settings':
      return <SettingsDialog close={close} />;
    case 'about':
      return <AboutDialog close={close} />;
    case 'help':
      return <HelpDialog close={close} />;
    case 'text':
      return <TextDialog data={d} close={close} />;
    case 'password':
      return <PasswordDialog data={d} close={close} />;
    case 'confirm':
      return <ConfirmDialog data={d} close={close} />;
    default:
      return null;
  }
}

function Footer({ close, onOk, okLabel = 'OK', disabled }: { close: Close; onOk: () => void; okLabel?: string; disabled?: boolean }) {
  return (
    <>
      <button className="btn" onClick={close}>
        キャンセル
      </button>
      <button className="btn primary" onClick={onOk} disabled={disabled}>
        {okLabel}
      </button>
    </>
  );
}

function PageRangeField({ value, onChange, total }: { value: string; onChange: (v: string) => void; total: number }) {
  return (
    <div className="field">
      <label>対象ページ（例: 1-3, 5, 8-）全{total}ページ</label>
      <input type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder={`1-${total}`} />
    </div>
  );
}

function rangeToIndices(v: string, total: number): number[] {
  const groups = parseRanges(v.trim() || `1-${total}`, total);
  return [...new Set(groups.flat())].sort((a, b) => a - b);
}

function useSelectedRange() {
  const app = useApp();
  const n = app.tab?.pageCount ?? 0;
  const sel = app.selectedPages;
  if (sel.length) return sel.map((i) => i + 1).join(', ');
  return n ? `1-${n}` : '';
}

async function saveNewPdf(app: ReturnType<typeof useApp>, bytes: Uint8Array, name: string) {
  const dir = app.settings.defaultSaveDir ?? (app.tab?.path ? dirName(app.tab.path) : undefined);
  const path = await pickSavePath(safeFileName(name), [PDF_FILTER], dir);
  if (!path) return null;
  await writeFile(path, bytes);
  return path;
}

// ------------------------------------------------------------------ edit existing text
function EditTextDialog({ data, close }: { data: { page: number; run: TextRun }; close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const { run } = data;
  const [text, setText] = useState(run.text);
  const [size, setSize] = useState(Math.round(run.size * 10) / 10);
  const [color, setColor] = useState(rgbToHex(run.color));
  const [force, setForce] = useState(!run.directPossible);
  const [fontId, setFontId] = useState(() => fontForText(undefined, run.text + 'あ').id);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    ensureFonts();
  }, []);
  const apply = async (deleteText = false) => {
    setBusy(true);
    try {
      const newText = deleteText ? '' : text;
      let method = '';
      await tab.commit(
        deleteText ? 'テキスト削除' : 'テキスト編集',
        async (doc, fonts) => {
          const res = await editTextRun(
            doc,
            data.page,
            run.id,
            newText,
            {
              size: Math.abs(size - run.size) > 0.05 ? size : undefined,
              color: color !== rgbToHex(run.color) ? hexToRgb(color) : undefined,
              forceReplace: force,
              replacementFont: fontById(fontId),
            },
            fonts,
          );
          method = res.method;
        },
        { flushOverlays: false },
      );
      const label = deleteText
        ? method === 'direct'
          ? '文字を削除しました（後続の文字位置は維持）'
          : '文字を削除しました'
        : method === 'direct'
          ? '元のフォントのまま、文字情報を直接書き換えました'
          : '置換方式で編集しました（元の文字を削除し、選択したフォントで同じ位置・大きさに配置）';
      tab.lastEditMethod = label;
      app.toast(label);
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const fonts = getFonts();
  return (
    <Modal
      title="既存テキストの編集"
      onClose={close}
      footer={
        <>
          <button className="btn danger" onClick={() => apply(true)} disabled={busy} style={{ marginRight: 'auto' }}>
            この文字を削除
          </button>
          <Footer close={close} onOk={() => apply(false)} okLabel="適用" disabled={busy} />
        </>
      }
    >
      <div className="field">
        <label>元の文字</label>
        <div style={{ padding: 6, background: 'var(--panel-2)', borderRadius: 4, whiteSpace: 'pre-wrap' }}>{run.text}</div>
        <span className="hint">
          フォント: {run.baseFont} / {run.directPossible ? '直接編集に対応' : '直接編集不可: ' + (run.reason ?? '')}
        </span>
      </div>
      <div className="field">
        <label>新しい文字</label>
        <input type="text" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </div>
      <div className="grid2">
        <div className="field">
          <label>サイズ (pt)</label>
          <input type="number" min={2} max={300} step={0.5} value={size} onChange={(e) => setSize(Number(e.target.value) || run.size)} />
        </div>
        <div className="field">
          <label>色</label>
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        </div>
      </div>
      <label className="check">
        <input type="checkbox" checked={force} disabled={!run.directPossible} onChange={(e) => setForce(e.target.checked)} />
        別のフォントに置き換える（フォント変更・元のフォントにない文字を使う場合）
      </label>
      <div className="field">
        <label>置き換え用フォント（元のフォントにない文字がある場合に使用）</label>
        <select value={fontId} onChange={(e) => setFontId(e.target.value)}>
          {fonts.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </div>
      <p className="hint">
        方式: まず元のフォントのまま文字コードを書き換える「直接編集」を試みます。元のフォント（多くは使用文字だけを埋め込んだサブセット）に含まれない文字がある場合は、元の文字を削除し、同じ位置・角度・大きさで選択フォントの文字を配置する「置換方式」になります。白い図形で隠す処理は行いません。
      </p>
    </Modal>
  );
}

// ------------------------------------------------------------------ info
function InfoDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = useTab(app.tab)!;
  const [info, setInfo] = useState<ReturnType<typeof getDocInfo> | null>(null);
  const [meta, setMeta] = useState({ title: '', author: '', subject: '', keywords: '' });
  const [stat, setStat] = useState<{ size: number; modified: number } | null>(null);
  useEffect(() => {
    PDFDocument.load(tab.bytes, { updateMetadata: false, ignoreEncryption: true, throwOnInvalidObject: false })
      .then((d) => {
        const i = getDocInfo(d, tab.bytes);
        setInfo(i);
        setMeta({ title: i.title ?? '', author: i.author ?? '', subject: i.subject ?? '', keywords: i.keywords ?? '' });
      })
      .catch((e) => app.toast('情報を読み取れません: ' + (e as Error).message, 'error'));
    if (tab.path) fileStat(tab.path).then((s) => s.exists && setStat(s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const save = async () => {
    try {
      await tab.commit('文書情報の変更', (doc) => setDocInfo(doc, meta), { flushOverlays: false });
      app.toast('文書情報を更新しました（保存すると反映されます）');
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  const sizes = info ? [...new Set(info.pageSizes.map((s) => `${Math.round((s.w / 72) * 25.4)}×${Math.round((s.h / 72) * 25.4)} mm`))] : [];
  return (
    <Modal title="PDF情報" onClose={close} footer={<Footer close={close} onOk={save} okLabel="情報を更新" disabled={tab.readOnly} />}>
      {!info ? (
        <p className="hint">読み込み中…</p>
      ) : (
        <>
          <div className="kv">
            <div>ファイル名</div>
            <div>{tab.name}</div>
            <div>場所</div>
            <div>{tab.path ?? '（未保存）'}</div>
            <div>ファイルサイズ</div>
            <div>{stat ? formatBytes(stat.size) : formatBytes(tab.bytes.length)}</div>
            {stat && (
              <>
                <div>更新日時</div>
                <div>{new Date(stat.modified).toLocaleString('ja-JP')}</div>
              </>
            )}
            <div>ページ数</div>
            <div>{info.pageCount}</div>
            <div>ページサイズ</div>
            <div>{sizes.slice(0, 5).join(', ')}</div>
            <div>PDFバージョン</div>
            <div>{info.version}</div>
            <div>作成アプリ</div>
            <div>{info.creator ?? '-'}</div>
            <div>PDF変換</div>
            <div>{info.producer ?? '-'}</div>
            <div>作成日</div>
            <div>{info.created ?? '-'}</div>
            <div>更新日</div>
            <div>{info.modified ?? '-'}</div>
            <div>暗号化</div>
            <div>{tab.encryption ? 'あり（保存時に再暗号化: ' + (tab.encryption.keep ? 'する' : 'しない') + '）' : tab.readOnly ? 'あり（閲覧のみ）' : 'なし'}</div>
          </div>
          <div className="grid2">
            {(['title', 'author', 'subject', 'keywords'] as const).map((k) => (
              <div className="field" key={k}>
                <label>{{ title: 'タイトル', author: '作成者', subject: 'サブタイトル', keywords: 'キーワード（カンマ区切り）' }[k]}</label>
                <input type="text" value={meta[k]} disabled={tab.readOnly} onChange={(e) => setMeta({ ...meta, [k]: e.target.value })} />
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ page numbers
function PageNumberDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [range, setRange] = useState(`1-${tab.pageCount}`);
  const [format, setFormat] = useState('{n} / {total}');
  const [position, setPosition] = useState<NumberPosition>('bottom-center');
  const [size, setSize] = useState(10);
  const [startAt, setStartAt] = useState(1);
  const [margin, setMargin] = useState(24);
  const [color, setColor] = useState('#000000');
  const apply = async () => {
    try {
      const idx = rangeToIndices(range, tab.pageCount);
      const font = fontForText(undefined, format.replace(/\{n\}|\{total\}/g, '1'));
      await tab.commit('ページ番号追加', (doc, fonts) => addPageNumbers(doc, { indices: idx, format, position, size, margin, startAt, color: hexToRgb(color), font }, fonts));
      app.toast('ページ番号を追加しました');
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="ページ番号の追加" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="追加" />}>
      <PageRangeField value={range} onChange={setRange} total={tab.pageCount} />
      <div className="field">
        <label>書式（{'{n}'} = 番号, {'{total}'} = 総ページ数）</label>
        <select value={['{n}', '{n} / {total}', '- {n} -', 'Page {n}', '{n}ページ'].includes(format) ? format : ''} onChange={(e) => e.target.value && setFormat(e.target.value)}>
          <option value="{n}">1</option>
          <option value="{n} / {total}">1 / 10</option>
          <option value="- {n} -">- 1 -</option>
          <option value="Page {n}">Page 1</option>
          <option value="{n}ページ">1ページ</option>
          <option value="">カスタム…</option>
        </select>
        <input type="text" value={format} onChange={(e) => setFormat(e.target.value)} />
      </div>
      <div className="grid2">
        <div className="field">
          <label>位置</label>
          <select value={position} onChange={(e) => setPosition(e.target.value as NumberPosition)}>
            <option value="bottom-center">下・中央</option>
            <option value="bottom-right">下・右</option>
            <option value="bottom-left">下・左</option>
            <option value="top-center">上・中央</option>
            <option value="top-right">上・右</option>
            <option value="top-left">上・左</option>
          </select>
        </div>
        <div className="field">
          <label>開始番号</label>
          <input type="number" value={startAt} onChange={(e) => setStartAt(Number(e.target.value) || 1)} />
        </div>
        <div className="field">
          <label>文字サイズ (pt)</label>
          <input type="number" value={size} min={4} max={72} onChange={(e) => setSize(Number(e.target.value) || 10)} />
        </div>
        <div className="field">
          <label>端からの距離 (pt)</label>
          <input type="number" value={margin} min={0} max={200} onChange={(e) => setMargin(Number(e.target.value) || 0)} />
        </div>
      </div>
      <div className="field">
        <label>色</label>
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ resize
function ResizeDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [range, setRange] = useState(useSelectedRange());
  const [size, setSize] = useState('A4');
  const [orient, setOrient] = useState<'portrait' | 'landscape'>('portrait');
  const [mode, setMode] = useState<'fit' | 'center'>('fit');
  const [custom, setCustom] = useState({ w: 210, h: 297 });
  const apply = async () => {
    try {
      const idx = rangeToIndices(range, tab.pageCount);
      let s: [number, number] = size === 'custom' ? [(custom.w / 25.4) * 72, (custom.h / 25.4) * 72] : PAGE_SIZES[size];
      if (orient === 'landscape' && s[0] < s[1]) s = [s[1], s[0]];
      if (orient === 'portrait' && s[0] > s[1]) s = [s[1], s[0]];
      await tab.commit('ページサイズ変更', (doc) => resizePages(doc, idx, s, mode));
      app.toast('ページサイズを変更しました');
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="ページサイズの変更" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="変更" />}>
      <PageRangeField value={range} onChange={setRange} total={tab.pageCount} />
      <div className="grid2">
        <div className="field">
          <label>用紙サイズ</label>
          <select value={size} onChange={(e) => setSize(e.target.value)}>
            {Object.keys(PAGE_SIZES).map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
            <option value="custom">カスタム (mm)</option>
          </select>
        </div>
        <div className="field">
          <label>向き</label>
          <select value={orient} onChange={(e) => setOrient(e.target.value as 'portrait')}>
            <option value="portrait">縦</option>
            <option value="landscape">横</option>
          </select>
        </div>
      </div>
      {size === 'custom' && (
        <div className="grid2">
          <div className="field">
            <label>幅 (mm)</label>
            <input type="number" value={custom.w} onChange={(e) => setCustom({ ...custom, w: Number(e.target.value) || 1 })} />
          </div>
          <div className="field">
            <label>高さ (mm)</label>
            <input type="number" value={custom.h} onChange={(e) => setCustom({ ...custom, h: Number(e.target.value) || 1 })} />
          </div>
        </div>
      )}
      <div className="field">
        <label>内容の扱い</label>
        <select value={mode} onChange={(e) => setMode(e.target.value as 'fit')}>
          <option value="fit">新しいサイズに合わせて拡大・縮小（中央配置）</option>
          <option value="center">等倍のまま中央に配置</option>
        </select>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ margins
function MarginDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [range, setRange] = useState(useSelectedRange());
  const [unit, setUnit] = useState<'mm' | 'pt'>('mm');
  const [m, setM] = useState({ top: 10, right: 10, bottom: 10, left: 10 });
  const apply = async () => {
    try {
      const idx = rangeToIndices(range, tab.pageCount);
      const f = unit === 'mm' ? 72 / 25.4 : 1;
      await tab.commit('余白調整', (doc) => adjustMargins(doc, idx, { top: m.top * f, right: m.right * f, bottom: m.bottom * f, left: m.left * f }));
      app.toast('余白を調整しました');
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="余白の調整" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="適用" />}>
      <p className="hint">正の値で余白を追加（ページが大きくなります）、負の値で端を切り詰め（トリミング）します。切り詰めは表示範囲の変更のため、内容自体は削除されません。</p>
      <PageRangeField value={range} onChange={setRange} total={tab.pageCount} />
      <div className="field">
        <label>単位</label>
        <select value={unit} onChange={(e) => setUnit(e.target.value as 'mm')}>
          <option value="mm">mm</option>
          <option value="pt">pt</option>
        </select>
      </div>
      <div className="grid2">
        {(['top', 'bottom', 'left', 'right'] as const).map((k) => (
          <div className="field" key={k}>
            <label>{{ top: '上', bottom: '下', left: '左', right: '右' }[k]}</label>
            <input type="number" value={m[k]} onChange={(e) => setM({ ...m, [k]: Number(e.target.value) || 0 })} />
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ split
function SplitDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [mode, setMode] = useState<'every' | 'ranges'>('every');
  const [every, setEvery] = useState(1);
  const [ranges, setRanges] = useState('1-2, 3-');
  const apply = async () => {
    try {
      const doc = await loadEditable(await tab.buildOutput({ encrypt: false }));
      const parts = await splitDocument(doc, mode === 'every' ? { everyN: every } : { ranges: parseRanges(ranges, tab.pageCount) });
      if (parts.length > 500) throw new Error('分割数が多すぎます（500ファイルまで）');
      const stem = tab.name.replace(/\.pdf$/i, '');
      let dir: string | null = null;
      if (isTauri) {
        dir = await pickFolder('分割したPDFの保存先フォルダ');
        if (!dir) return;
      }
      await app.run('PDFを分割しています', async (progress) => {
        for (let i = 0; i < parts.length; i++) {
          const name = `${stem}_${String(i + 1).padStart(String(parts.length).length, '0')}.pdf`;
          const path = dir ? joinPath(dir, safeFileName(name)) : 'download:' + name;
          if (dir && (await fileStat(path)).exists) throw new Error(`同名のファイルが既にあります: ${name}`);
          await writeFile(path, await parts[i].save());
          progress((i + 1) / parts.length);
        }
      });
      app.toast(`${parts.length}個のPDFに分割しました${dir ? '\n' + dir : ''}`);
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="PDFの分割" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="分割して保存" />}>
      <label className="check">
        <input type="radio" checked={mode === 'every'} onChange={() => setMode('every')} /> 一定のページ数ごとに分割
      </label>
      {mode === 'every' && (
        <div className="field">
          <label>何ページごと</label>
          <input type="number" min={1} value={every} onChange={(e) => setEvery(Math.max(1, Number(e.target.value) || 1))} />
        </div>
      )}
      <label className="check">
        <input type="radio" checked={mode === 'ranges'} onChange={() => setMode('ranges')} /> ページ範囲を指定して分割（カンマ区切りで各ファイル）
      </label>
      {mode === 'ranges' && <PageRangeField value={ranges} onChange={setRanges} total={tab.pageCount} />}
      <p className="hint">元のファイルは変更されません。ファイル名は「元の名前_01.pdf」の形式です。</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ merge
interface MergeItem {
  id: string;
  name: string;
  bytes: Uint8Array;
}
function MergeDialog({ close }: { close: Close }) {
  const app = useApp();
  const [items, setItems] = useState<MergeItem[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    (async () => {
      if (app.tab) setItems([{ id: uid('m'), name: app.tab.name + '（現在のファイル）', bytes: await app.tab.buildOutput({ encrypt: false }) }]);
    })().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const add = async () => {
    const files = await pickFiles({ multiple: true, filters: [PDF_FILTER], title: '結合するPDFを選択' });
    const added: MergeItem[] = [];
    for (const f of files) added.push({ id: uid('m'), name: f.name, bytes: await f.read() });
    setItems((x) => [...x, ...added]);
  };
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const c = items.slice();
    [c[i], c[j]] = [c[j], c[i]];
    setItems(c);
  };
  const apply = async () => {
    setBusy(true);
    try {
      const docs: PDFDocument[] = [];
      for (const it of items) {
        try {
          docs.push(await PDFDocument.load(it.bytes, { updateMetadata: false, throwOnInvalidObject: false }));
        } catch (e) {
          throw new Error(`${it.name} を読み込めません（暗号化されている場合は先にパスワードを解除してください）: ${(e as Error).message}`);
        }
      }
      const merged = await mergeDocuments(docs);
      const bytes = await merged.save({ useObjectStreams: true });
      const path = await saveNewPdf(app, bytes, '結合.pdf');
      if (path) {
        app.toast('PDFを結合して保存しました');
        if (!path.startsWith('download:')) app.action('openPath', path);
        close();
      }
    } catch (e) {
      app.toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="PDFの結合" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="結合して保存" disabled={items.length < 2 || busy} />}>
      <div className="file-list">
        {items.map((it, i) => (
          <div className="file-row" key={it.id}>
            <span className="muted">{i + 1}</span>
            <div className="grow">{it.name}</div>
            <small className="muted">{formatBytes(it.bytes.length)}</small>
            <button className="tbtn" onClick={() => move(i, -1)} aria-label="上へ">
              ↑
            </button>
            <button className="tbtn" onClick={() => move(i, 1)} aria-label="下へ">
              ↓
            </button>
            <button className="tbtn" onClick={() => setItems(items.filter((x) => x.id !== it.id))} aria-label="除外">
              ✕
            </button>
          </div>
        ))}
        {!items.length && <div className="file-row muted">ファイルを追加してください</div>}
      </div>
      <button className="btn" onClick={add}>
        ＋ PDFを追加…
      </button>
      <p className="hint">上から順に結合します。元のファイルは変更されません。</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ insert pages from other pdf
function InsertPagesDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [src, setSrc] = useState<{ name: string; doc: PDFDocument } | null>(null);
  const [range, setRange] = useState('');
  const [pos, setPos] = useState<'after' | 'before' | 'end' | 'start'>('after');
  const choose = async () => {
    const [f] = await pickFiles({ filters: [PDF_FILTER], title: '挿入元のPDF' });
    if (!f) return;
    try {
      const doc = await PDFDocument.load(await f.read(), { updateMetadata: false, throwOnInvalidObject: false });
      setSrc({ name: f.name, doc });
      setRange(`1-${doc.getPageCount()}`);
    } catch (e) {
      app.toast(`${f.name} を読み込めません: ${(e as Error).message}`, 'error');
    }
  };
  const apply = async () => {
    if (!src) return;
    try {
      const idx = rangeToIndices(range, src.doc.getPageCount());
      const cur = app.view.page;
      const at = pos === 'after' ? cur + 1 : pos === 'before' ? cur : pos === 'start' ? 0 : tab.pageCount;
      await tab.commit('ページ挿入', (doc) => insertPagesFrom(doc, src.doc, idx, at));
      app.toast(`${idx.length}ページを挿入しました`);
      app.goToPage(at);
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="他のPDFからページを挿入" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="挿入" disabled={!src} />}>
      <div className="row">
        <button className="btn" onClick={choose}>
          PDFを選択…
        </button>
        <span>{src ? `${src.name}（${src.doc.getPageCount()}ページ）` : '未選択'}</span>
      </div>
      {src && <PageRangeField value={range} onChange={setRange} total={src.doc.getPageCount()} />}
      <div className="field">
        <label>挿入位置</label>
        <select value={pos} onChange={(e) => setPos(e.target.value as 'after')}>
          <option value="after">現在のページ（{app.view.page + 1}）の後</option>
          <option value="before">現在のページ（{app.view.page + 1}）の前</option>
          <option value="start">先頭</option>
          <option value="end">末尾</option>
        </select>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ extract
function ExtractDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [range, setRange] = useState(useSelectedRange());
  const apply = async () => {
    try {
      const idx = rangeToIndices(range, tab.pageCount);
      const doc = await loadEditable(await tab.buildOutput({ encrypt: false }));
      const out = await extractPages(doc, idx);
      const path = await saveNewPdf(app, await out.save({ useObjectStreams: true }), tab.name.replace(/\.pdf$/i, '') + '_抽出.pdf');
      if (path) {
        app.toast(`${idx.length}ページを抽出して保存しました`);
        close();
      }
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="ページの抽出" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="抽出して保存" />}>
      <PageRangeField value={range} onChange={setRange} total={tab.pageCount} />
      <p className="hint">指定したページを新しいPDFとして保存します。元のファイルは変更されません。</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ encrypt
function EncryptDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [user, setUser] = useState('');
  const [user2, setUser2] = useState('');
  const [owner, setOwner] = useState('');
  const [perms, setPerms] = useState<Set<Permission>>(new Set());
  const toggle = (p: Permission) => {
    const s = new Set(perms);
    if (s.has(p)) s.delete(p);
    else s.add(p);
    setPerms(s);
  };
  const strength = user.length >= 12 ? '強' : user.length >= 8 ? '中' : user.length ? '弱' : '';
  const apply = async () => {
    if (user !== user2) return app.toast('確認用パスワードが一致しません', 'error');
    if (!user && !owner) return app.toast('パスワードを入力してください', 'error');
    if (perms.size && !owner) return app.toast('操作制限を設定する場合は権限パスワードも入力してください', 'error');
    if (owner && owner === user) return app.toast('権限パスワードは開くためのパスワードと異なるものにしてください', 'error');
    try {
      const plain = await tab.buildOutput({ encrypt: false });
      const enc = await encryptPdf(plain, user, owner || user, [...perms]);
      const path = await saveNewPdf(app, enc, tab.name.replace(/\.pdf$/i, '') + '_保護.pdf');
      if (path) {
        app.toast('パスワード付きPDF（AES-256）として保存しました');
        close();
      }
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  const removeEnc = () => {
    if (!tab.encryption) return;
    tab.encryption.keep = false;
    tab.dirty = true;
    tab.emit();
    app.toast('次回の保存からパスワードなしで保存されます');
    close();
  };
  return (
    <Modal title="パスワードによる保護" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="暗号化して保存" disabled={!isTauri} />}>
      {!isTauri && <p className="hint">この機能はデスクトップ版でのみ利用できます。</p>}
      <div className="field">
        <label>開くためのパスワード（ユーザーパスワード）</label>
        <input type="password" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="new-password" />
        {strength && <span className="hint">強度の目安: {strength}（12文字以上を推奨）</span>}
      </div>
      <div className="field">
        <label>確認のためもう一度入力</label>
        <input type="password" value={user2} onChange={(e) => setUser2(e.target.value)} autoComplete="new-password" />
      </div>
      <div className="field">
        <label>権限パスワード（操作制限を解除するためのパスワード・任意）</label>
        <input type="password" value={owner} onChange={(e) => setOwner(e.target.value)} autoComplete="new-password" />
      </div>
      <div className="field">
        <label>操作制限（権限パスワードが必要）</label>
        {(
          [
            ['no-print', '印刷を禁止'],
            ['low-print', '低解像度の印刷のみ許可'],
            ['no-modify', '変更を禁止'],
            ['no-extract', '文字・画像のコピーを禁止'],
            ['no-annotate', '注釈の追加を禁止'],
            ['no-assemble', 'ページの挿入・削除・回転を禁止'],
          ] as [Permission, string][]
        ).map(([k, l]) => (
          <label className="check" key={k}>
            <input type="checkbox" checked={perms.has(k)} onChange={() => toggle(k)} /> {l}
          </label>
        ))}
      </div>
      <p className="hint">暗号化方式: AES-256。パスワードを忘れると開けなくなります。操作制限はPDF閲覧ソフトの協力に依存するため、完全な保護ではありません。</p>
      {tab.encryption && (
        <div className="row">
          <button className="btn" onClick={removeEnc}>
            このファイルのパスワードを解除して保存する
          </button>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ export images
function ExportImagesDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [range, setRange] = useState(useSelectedRange());
  const [format, setFormat] = useState<'image/png' | 'image/jpeg'>('image/png');
  const [dpi, setDpi] = useState(150);
  const apply = async () => {
    try {
      const idx = rangeToIndices(range, tab.pageCount);
      let dir: string | null = null;
      if (isTauri) {
        dir = await pickFolder('画像の保存先フォルダ');
        if (!dir) return;
      }
      const ext = format === 'image/png' ? 'png' : 'jpg';
      const stem = tab.name.replace(/\.pdf$/i, '');
      await app.run('画像に変換しています', async (progress, signal) => {
        for (let k = 0; k < idx.length; k++) {
          if (signal.cancelled) throw new Error('キャンセルしました');
          const page = await tab.pdf!.getPage(idx[k] + 1);
          const blob = await renderToBlob(page, dpi, format, 0.9);
          const name = `${stem}_p${String(idx[k] + 1).padStart(String(tab.pageCount).length, '0')}.${ext}`;
          await writeFile(dir ? joinPath(dir, safeFileName(name)) : 'download:' + name, new Uint8Array(await blob.arrayBuffer()));
          progress((k + 1) / idx.length);
        }
      });
      app.toast(`${idx.length}枚の画像を保存しました${dir ? '\n' + dir : ''}`);
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="PDFから画像へ変換" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="変換して保存" />}>
      <PageRangeField value={range} onChange={setRange} total={tab.pageCount} />
      <div className="grid2">
        <div className="field">
          <label>形式</label>
          <select value={format} onChange={(e) => setFormat(e.target.value as 'image/png')}>
            <option value="image/png">PNG（劣化なし）</option>
            <option value="image/jpeg">JPEG（小さいサイズ）</option>
          </select>
        </div>
        <div className="field">
          <label>解像度 (dpi)</label>
          <select value={dpi} onChange={(e) => setDpi(Number(e.target.value))}>
            {[72, 96, 150, 200, 300, 600].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="hint">ページごとに1枚の画像として保存します。注釈も描画されます。</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ office → pdf
function OfficeDialog({ data, close }: { data: { kind: 'docx' | 'xlsx' }; close: Close }) {
  const app = useApp();
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [fontId, setFontId] = useState('');
  const [landscape, setLandscape] = useState(true);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [, force] = useState(0);
  useEffect(() => {
    ensureFonts().then(() => {
      setFontId(fontForText(undefined, 'あ').id);
      force((x) => x + 1);
    });
  }, []);
  const label = data.kind === 'docx' ? 'Word' : 'Excel';
  const choose = async () => {
    const [f] = await pickFiles({ filters: [{ name: label, extensions: [data.kind] }], title: `${label}ファイルを選択` });
    if (f) setFile({ name: f.name, bytes: await f.read() });
  };
  const apply = async () => {
    if (!file) return;
    try {
      const font = fontById(fontId);
      const res = await app.run(`${label}からPDFに変換しています`, async () => (data.kind === 'docx' ? docxToPdf(file.bytes, font) : xlsxToPdf(file.bytes, font, { landscape })));
      if (!res) return;
      setWarnings(res.warnings);
      app.action('openBytes', { name: file.name.replace(/\.(docx|xlsx)$/i, '.pdf'), bytes: res.bytes, path: null });
      app.toast(`${label}ファイルをPDFに変換しました。内容を確認して保存してください。` + (res.warnings.length ? '\n注意: ' + res.warnings.join('\n') : ''), res.warnings.length ? 'warn' : 'info');
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title={`${label}からPDFへ変換`} onClose={close} footer={<Footer close={close} onOk={apply} okLabel="変換" disabled={!file || !fontId} />}>
      <div className="row">
        <button className="btn" onClick={choose}>
          ファイルを選択…
        </button>
        <span>{file ? file.name : `.${data.kind} ファイル`}</span>
      </div>
      <div className="field">
        <label>使用するフォント</label>
        <select value={fontId} onChange={(e) => setFontId(e.target.value)}>
          {getFonts().map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </div>
      {data.kind === 'xlsx' && (
        <label className="check">
          <input type="checkbox" checked={landscape} onChange={(e) => setLandscape(e.target.checked)} /> 用紙を横向きにする
        </label>
      )}
      <p className="hint">
        外部ソフトを使わずに本ソフト内で変換する簡易変換です。
        {data.kind === 'docx'
          ? '文字・段落・文字サイズ・太字・下線・文字色・配置・箇条書き・表・PNG/JPEG画像を再現します。テキストボックス・図形・ヘッダー/フッター・段組み・脚注・目次の自動生成・フォントの種類などは再現されません。'
          : 'セルの値（数式は保存済みの計算結果）・列幅・行の高さを表として出力します。セルの色・罫線の書式・結合・グラフ・図形・印刷範囲は反映されません。'}
        元の .doc / .xls 形式には対応していません。
      </p>
      {warnings.length > 0 && <p className="hint">{warnings.join('\n')}</p>}
    </Modal>
  );
}

// ------------------------------------------------------------------ images → pdf
function ImagesToPdfDialog({ close }: { close: Close }) {
  const app = useApp();
  const [imgs, setImgs] = useState<(NormImage & { name: string; id: string })[]>([]);
  const [page, setPage] = useState<'fit' | 'A4' | 'Letter' | 'A3' | 'B5'>('A4');
  const [margin, setMargin] = useState(20);
  const add = async () => {
    const files = await pickFiles({ multiple: true, filters: [{ name: '画像', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'] }], title: '画像を選択' });
    const list = [];
    for (const f of files) {
      try {
        list.push({ ...(await normalizeImage(await f.read(), f.name)), name: f.name, id: uid('img') });
      } catch (e) {
        app.toast(`${f.name}: ${(e as Error).message}`, 'error');
      }
    }
    setImgs((x) => [...x, ...list]);
  };
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= imgs.length) return;
    const c = imgs.slice();
    [c[i], c[j]] = [c[j], c[i]];
    setImgs(c);
  };
  const apply = async () => {
    try {
      const bytes = await app.run('PDFを作成しています', () => imagesToPdf(imgs, { page, margin: page === 'fit' ? 0 : margin, landscapeAuto: true }));
      if (!bytes) return;
      app.action('openBytes', { name: (imgs[0]?.name.replace(/\.[^.]+$/, '') ?? '画像') + '.pdf', bytes, path: null });
      app.toast('画像からPDFを作成しました。保存してください。');
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="画像からPDFを作成" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="作成" disabled={!imgs.length} />}>
      <div className="file-list">
        {imgs.map((im, i) => (
          <div className="file-row" key={im.id}>
            <span className="muted">{i + 1}</span>
            <div className="grow">
              {im.name}
              <div className="path">
                {im.w}×{im.h}px
              </div>
            </div>
            <button className="tbtn" onClick={() => move(i, -1)}>
              ↑
            </button>
            <button className="tbtn" onClick={() => move(i, 1)}>
              ↓
            </button>
            <button className="tbtn" onClick={() => setImgs(imgs.filter((x) => x.id !== im.id))}>
              ✕
            </button>
          </div>
        ))}
        {!imgs.length && <div className="file-row muted">画像を追加してください（PNG / JPEG / GIF / BMP / WebP）</div>}
      </div>
      <button className="btn" onClick={add}>
        ＋ 画像を追加…
      </button>
      <div className="grid2">
        <div className="field">
          <label>ページサイズ</label>
          <select value={page} onChange={(e) => setPage(e.target.value as 'A4')}>
            <option value="A4">A4（横長の画像は横向き）</option>
            <option value="A3">A3</option>
            <option value="B5">B5</option>
            <option value="Letter">Letter</option>
            <option value="fit">画像サイズに合わせる</option>
          </select>
        </div>
        <div className="field">
          <label>余白 (pt)</label>
          <input type="number" value={margin} min={0} max={144} disabled={page === 'fit'} onChange={(e) => setMargin(Number(e.target.value) || 0)} />
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ OCR
function OcrDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [range, setRange] = useState(useSelectedRange());
  const [lang, setLang] = useState(app.settings.ocrLang || 'jpn+eng');
  const [dpi, setDpi] = useState(300);
  const [skip, setSkip] = useState(true);
  const apply = async () => {
    try {
      const pages = rangeToIndices(range, tab.pageCount);
      const { runOcr } = await import('../lib/ocrRun');
      const base = await tab.buildOutput({ encrypt: false });
      const res = await app.run('OCRを実行しています', (progress, signal) => runOcr(tab.pdf!, base, { pages, lang, dpi, skipTextPages: skip }, (r) => progress(r), signal));
      if (!res) return;
      await tab.replaceBytes('OCR', res.bytes);
      app.updateSettings({ ocrLang: lang });
      app.toast(`OCRが完了しました: ${res.processed}ページ処理、${res.words}語を認識${res.skipped ? `（文字のある${res.skipped}ページはスキップ）` : ''}。\n認識した文字は検索・選択・テキスト抽出に使えます。保存してください。`);
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="OCR（文字認識）" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="実行" disabled={tab.readOnly} />}>
      <PageRangeField value={range} onChange={setRange} total={tab.pageCount} />
      <div className="grid2">
        <div className="field">
          <label>言語</label>
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            <option value="jpn+eng">日本語＋英語</option>
            <option value="jpn">日本語</option>
            <option value="eng">英語</option>
          </select>
        </div>
        <div className="field">
          <label>解像度</label>
          <select value={dpi} onChange={(e) => setDpi(Number(e.target.value))}>
            <option value={200}>200 dpi（速い）</option>
            <option value={300}>300 dpi（標準）</option>
            <option value={400}>400 dpi（小さい文字向け）</option>
          </select>
        </div>
      </div>
      <label className="check">
        <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} /> 既に文字情報があるページはスキップ
      </label>
      <p className="hint">
        認識はすべてこのPC内で行い、外部に送信しません。認識結果は見えない文字としてページに重ねられ、見た目は変わりません。認識精度は画像の品質に左右され、手書き文字・縦書き・装飾文字は誤認識しやすくなります。1ページあたり数秒〜数十秒かかります。
      </p>
    </Modal>
  );
}

// ------------------------------------------------------------------ compress
function CompressDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [level, setLevel] = useState<'lossless' | 'medium' | 'strong'>('lossless');
  const apply = async () => {
    try {
      const before = await tab.buildOutput({ encrypt: false });
      const res = await app.run('PDFを圧縮しています', async (progress) => {
        let b = before;
        let changed = 0;
        if (level !== 'lossless') {
          const r = await recompressImages(b, level === 'medium' ? { maxDim: 2200, quality: 0.75 } : { maxDim: 1400, quality: 0.6 }, (x) => progress(x * 0.8));
          b = r.bytes;
          changed = r.changed;
        }
        if (isTauri) b = await optimizePdf(b, 'compress');
        else {
          const d = await loadEditable(b);
          b = await d.save({ useObjectStreams: true });
        }
        return { bytes: b, changed };
      });
      if (!res) return;
      if (res.bytes.length >= before.length) {
        app.toast(`これ以上小さくできませんでした（${formatBytes(before.length)}）`, 'warn');
        return close();
      }
      await tab.replaceBytes('圧縮', res.bytes);
      app.toast(`圧縮しました: ${formatBytes(before.length)} → ${formatBytes(res.bytes.length)}（${Math.round((1 - res.bytes.length / before.length) * 100)}%削減${res.changed ? `、画像${res.changed}点を再圧縮` : ''}）。保存してください。`);
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="PDFの圧縮" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="圧縮" disabled={tab.readOnly} />}>
      <label className="check">
        <input type="radio" checked={level === 'lossless'} onChange={() => setLevel('lossless')} /> 劣化なし（構造の最適化・再圧縮のみ）
      </label>
      <label className="check">
        <input type="radio" checked={level === 'medium'} onChange={() => setLevel('medium')} /> 標準（JPEG画像を長辺2200pxまで縮小・品質75%）
      </label>
      <label className="check">
        <input type="radio" checked={level === 'strong'} onChange={() => setLevel('strong')} /> 高圧縮（JPEG画像を長辺1400pxまで縮小・品質60%）
      </label>
      <p className="hint">画像の再圧縮はJPEG形式（RGB・グレー）の画像のみが対象です。フォントや文字は変更しません。効果はPDFの内容によって大きく異なります。</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ print
function PrintDialog({ close }: { close: Close }) {
  const app = useApp();
  const tab = app.tab!;
  const [range, setRange] = useState(`1-${tab.pageCount}`);
  const [dpi, setDpi] = useState(150);
  const apply = async () => {
    try {
      const idx = rangeToIndices(range, tab.pageCount);
      const root = document.getElementById('print-root')!;
      root.innerHTML = '';
      const urls: string[] = [];
      const ok = await app.run('印刷の準備をしています', async (progress, signal) => {
        for (let k = 0; k < idx.length; k++) {
          if (signal.cancelled) return false;
          const page = await tab.pdf!.getPage(idx[k] + 1);
          const blob = await renderToBlob(page, dpi, 'image/jpeg', 0.92);
          const url = URL.createObjectURL(blob);
          urls.push(url);
          const img = document.createElement('img');
          img.src = url;
          root.appendChild(img);
          await img.decode().catch(() => {});
          progress((k + 1) / idx.length);
        }
        return true;
      });
      close();
      if (ok) {
        await new Promise((r) => setTimeout(r, 50));
        window.print();
      }
      setTimeout(() => {
        root.innerHTML = '';
        urls.forEach((u) => URL.revokeObjectURL(u));
      }, 1000);
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="印刷" onClose={close} footer={<Footer close={close} onOk={apply} okLabel="印刷…" />}>
      <PageRangeField value={range} onChange={setRange} total={tab.pageCount} />
      <div className="field">
        <label>印刷品質</label>
        <select value={dpi} onChange={(e) => setDpi(Number(e.target.value))}>
          <option value={100}>標準（100dpi・速い）</option>
          <option value={150}>きれい（150dpi）</option>
          <option value={300}>高品質（300dpi・時間がかかります）</option>
        </select>
      </div>
      <p className="hint">ページを画像化してWindowsの印刷画面に渡します。用紙サイズ・向き・プリンターは次の画面で選択してください。{tab.pageCount > 300 && ' ページ数が多い場合は準備に時間とメモリを要します（進捗表示からキャンセルできます）。'}</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ signature
function SignatureDialog({ close }: { close: Close }) {
  const app = useApp();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<'draw' | 'type' | 'saved'>(app.settings.signatures.length ? 'saved' : 'draw');
  const [typed, setTyped] = useState('');
  const [color, setColor] = useState('#1a237e');
  const [save, setSave] = useState(true);
  const drawing = useRef(false);
  const hasInk = useRef(false);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const r = c.getBoundingClientRect();
    c.width = r.width * 2;
    c.height = r.height * 2;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    hasInk.current = false;
    if (mode === 'type' && typed) {
      ctx.fillStyle = color;
      ctx.textBaseline = 'middle';
      let size = 90;
      ctx.font = `italic ${size}px "Yu Mincho", "Hiragino Mincho ProN", serif`;
      while (ctx.measureText(typed).width > c.width - 40 && size > 20) {
        size -= 4;
        ctx.font = `italic ${size}px "Yu Mincho", "Hiragino Mincho ProN", serif`;
      }
      ctx.fillText(typed, 20, c.height / 2);
      hasInk.current = true;
    }
  }, [mode, typed, color]);
  const pos = (e: RPointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return [(e.clientX - r.left) * 2, (e.clientY - r.top) * 2];
  };
  const down = (e: RPointerEvent) => {
    if (mode !== 'draw') return;
    drawing.current = true;
    canvas.current!.setPointerCapture(e.pointerId);
    const ctx = canvas.current!.getContext('2d')!;
    ctx.strokeStyle = color;
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const [x, y] = pos(e);
    ctx.beginPath();
    ctx.moveTo(x, y);
  };
  const move = (e: RPointerEvent) => {
    if (!drawing.current) return;
    const ctx = canvas.current!.getContext('2d')!;
    const [x, y] = pos(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    hasInk.current = true;
  };
  const trimmed = async (): Promise<{ data: Uint8Array; w: number; h: number; url: string } | null> => {
    const c = canvas.current!;
    const ctx = c.getContext('2d')!;
    const img = ctx.getImageData(0, 0, c.width, c.height).data;
    let x0 = c.width,
      y0 = c.height,
      x1 = -1,
      y1 = -1;
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++)
        if (img[(y * c.width + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
    if (x1 < 0) return null;
    const pad = 6;
    x0 = Math.max(0, x0 - pad);
    y0 = Math.max(0, y0 - pad);
    x1 = Math.min(c.width - 1, x1 + pad);
    y1 = Math.min(c.height - 1, y1 + pad);
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1;
    out.height = y1 - y0 + 1;
    out.getContext('2d')!.drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    const url = out.toDataURL('image/png');
    const blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/png'));
    return { data: new Uint8Array(await blob!.arrayBuffer()), w: out.width, h: out.height, url };
  };
  const use = async (dataUrl?: string) => {
    let res: { data: Uint8Array; w: number; h: number; url: string } | null;
    if (dataUrl) {
      const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (ch) => ch.charCodeAt(0));
      const n = await normalizeImage(bytes, 'image/png');
      res = { data: n.data, w: n.w, h: n.h, url: dataUrl };
    } else {
      res = await trimmed();
      if (!res) return app.toast('署名を描くか入力してください', 'warn');
      if (save) app.updateSettings({ signatures: [{ id: uid('sig'), dataUrl: res.url, createdAt: Date.now() }, ...app.settings.signatures].slice(0, 10) });
    }
    app.setPending({ data: res.data, mime: 'image/png', w: res.w, h: res.h, signature: true, url: res.url });
    app.setTool('signature');
    app.toast('ページ上をクリックして署名を配置してください');
    close();
  };
  const importImage = async () => {
    const [f] = await pickFiles({ filters: [{ name: '画像', extensions: ['png', 'jpg', 'jpeg'] }] });
    if (!f) return;
    try {
      const n = await normalizeImage(await f.read(), f.name);
      const url = URL.createObjectURL(new Blob([n.data as BlobPart], { type: n.mime }));
      app.setPending({ ...n, signature: true, url });
      app.setTool('signature');
      close();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title="署名" onClose={close} footer={mode !== 'saved' ? <Footer close={close} onOk={() => use()} okLabel="この署名を使う" /> : <button className="btn" onClick={close}>閉じる</button>}>
      <div className="row">
        <button className={'btn' + (mode === 'saved' ? ' primary' : '')} onClick={() => setMode('saved')} disabled={!app.settings.signatures.length}>
          保存済み
        </button>
        <button className={'btn' + (mode === 'draw' ? ' primary' : '')} onClick={() => setMode('draw')}>
          手書き
        </button>
        <button className={'btn' + (mode === 'type' ? ' primary' : '')} onClick={() => setMode('type')}>
          文字入力
        </button>
        <button className="btn" onClick={importImage}>
          画像から…
        </button>
      </div>
      {mode === 'saved' ? (
        <div className="list">
          {app.settings.signatures.map((s) => (
            <div key={s.id} className="file-row">
              <img src={s.dataUrl} alt="署名" style={{ height: 48, maxWidth: 260, background: '#fff', border: '1px solid var(--border)' }} />
              <div className="grow" />
              <button className="btn primary" onClick={() => use(s.dataUrl)}>
                使う
              </button>
              <button className="btn danger" onClick={() => app.updateSettings({ signatures: app.settings.signatures.filter((x) => x.id !== s.id) })}>
                削除
              </button>
            </div>
          ))}
        </div>
      ) : (
        <>
          {mode === 'type' && <input type="text" placeholder="氏名を入力" value={typed} onChange={(e) => setTyped(e.target.value)} />}
          <canvas ref={canvas} className="sig-pad" onPointerDown={down} onPointerMove={move} onPointerUp={() => (drawing.current = false)} />
          <div className="row">
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="署名の色" />
            <button
              className="btn"
              onClick={() => {
                const c = canvas.current!;
                c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
                setTyped('');
              }}
            >
              クリア
            </button>
            <label className="check">
              <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> この署名をこのPCに保存する
            </label>
          </div>
        </>
      )}
      <p className="hint">ここで作成する署名は手書きサインの画像です。電子証明書によるデジタル署名（改ざん検知）ではありません。保存した署名はこのPCの設定ファイルにのみ保存されます。</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ file manager
function FilesDialog({ close }: { close: Close }) {
  const app = useApp();
  const s = app.settings;
  const [q, setQ] = useState('');
  const [tabSel, setTabSel] = useState<'recent' | 'fav' | 'search'>('recent');
  const [found, setFound] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [stats, setStats] = useState<Record<string, { exists: boolean; size: number }>>({});
  const list = useMemo(() => {
    const ql = q.toLowerCase();
    if (tabSel === 'recent') return s.recent.filter((r) => r.name.toLowerCase().includes(ql)).map((r) => ({ path: r.path, name: r.name, sub: new Date(r.openedAt).toLocaleString('ja-JP') + (r.pages ? ` ・ ${r.pages}ページ` : '') }));
    if (tabSel === 'fav') return s.favorites.filter((p) => baseName(p).toLowerCase().includes(ql)).map((p) => ({ path: p, name: baseName(p), sub: '' }));
    return found.map((p) => ({ path: p, name: baseName(p), sub: '' }));
  }, [q, tabSel, s.recent, s.favorites, found]);
  useEffect(() => {
    let alive = true;
    (async () => {
      const out: Record<string, { exists: boolean; size: number }> = {};
      for (const it of list.slice(0, 100)) {
        const st = await fileStat(it.path).catch(() => null);
        if (st) out[it.path] = { exists: st.exists, size: st.size };
      }
      if (alive) setStats(out);
    })();
    return () => {
      alive = false;
    };
  }, [list]);
  const toggleFav = (p: string) => app.updateSettings({ favorites: s.favorites.includes(p) ? s.favorites.filter((x) => x !== p) : [p, ...s.favorites] });
  const doSearch = async () => {
    let dir = s.searchDir;
    if (!dir) {
      dir = await pickFolder('検索するフォルダ');
      if (!dir) return;
      app.updateSettings({ searchDir: dir });
    }
    setBusy(true);
    try {
      setFound(await searchFiles(dir, q));
    } catch (e) {
      app.toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="ファイル管理" onClose={close} wide footer={<button className="btn" onClick={close}>閉じる</button>}>
      <div className="row">
        <button className={'btn' + (tabSel === 'recent' ? ' primary' : '')} onClick={() => setTabSel('recent')}>
          最近使ったファイル
        </button>
        <button className={'btn' + (tabSel === 'fav' ? ' primary' : '')} onClick={() => setTabSel('fav')}>
          お気に入り
        </button>
        <button className={'btn' + (tabSel === 'search' ? ' primary' : '')} onClick={() => setTabSel('search')} disabled={!isTauri}>
          フォルダ内を検索
        </button>
      </div>
      <div className="row">
        <input type="search" placeholder="ファイル名で絞り込み・検索" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && tabSel === 'search' && doSearch()} />
        {tabSel === 'search' && (
          <>
            <button className="btn" onClick={doSearch} disabled={busy}>
              {busy ? '検索中…' : '検索'}
            </button>
            <button
              className="btn"
              onClick={async () => {
                const d = await pickFolder('検索するフォルダ');
                if (d) app.updateSettings({ searchDir: d });
              }}
            >
              フォルダ変更
            </button>
          </>
        )}
      </div>
      {tabSel === 'search' && <span className="hint">検索フォルダ: {s.searchDir ?? '未設定'}（サブフォルダ6階層まで、PDFのみ）</span>}
      <div className="file-list">
        {list.map((it) => {
          const st = stats[it.path];
          return (
            <div className="file-row" key={it.path}>
              <button className={'star' + (s.favorites.includes(it.path) ? ' on' : '')} onClick={() => toggleFav(it.path)} title="お気に入り" aria-label="お気に入り">
                ★
              </button>
              <div className="grow">
                <div>{it.name}</div>
                <div className="path">{it.path}</div>
                {it.sub && <div className="path">{it.sub}</div>}
              </div>
              <small className="muted">{st ? (st.exists ? formatBytes(st.size) : '見つかりません') : ''}</small>
              <button
                className="btn"
                disabled={st && !st.exists}
                onClick={() => {
                  app.action('openPath', it.path);
                  close();
                }}
              >
                開く
              </button>
              {tabSel === 'recent' && (
                <button className="tbtn" title="履歴から削除" onClick={() => app.updateSettings({ recent: s.recent.filter((r) => r.path !== it.path) })}>
                  ✕
                </button>
              )}
            </div>
          );
        })}
        {!list.length && <div className="file-row muted">{tabSel === 'search' ? 'フォルダを指定して検索してください' : '項目はありません'}</div>}
      </div>
      {tabSel === 'recent' && s.recent.length > 0 && (
        <div>
          <button className="btn danger" onClick={() => app.updateSettings({ recent: [] })}>
            履歴をすべて消去
          </button>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ settings
function SettingsDialog({ close }: { close: Close }) {
  const app = useApp();
  const s = app.settings;
  return (
    <Modal title="設定" onClose={close} footer={<button className="btn primary" onClick={close}>閉じる</button>}>
      <div className="field">
        <label>テーマ</label>
        <select value={s.theme} onChange={(e) => app.updateSettings({ theme: e.target.value as 'light' })}>
          <option value="system">Windowsの設定に合わせる</option>
          <option value="light">ライト</option>
          <option value="dark">ダーク</option>
        </select>
      </div>
      <div className="field">
        <label>注釈の作成者名</label>
        <input type="text" value={s.author} onChange={(e) => app.updateSettings({ author: e.target.value })} placeholder="（空欄可）" />
      </div>
      <div className="field">
        <label>既定の保存先フォルダ</label>
        <div className="row">
          <input type="text" readOnly value={s.defaultSaveDir ?? '（開いたファイルと同じフォルダ）'} />
          <button
            className="btn"
            disabled={!isTauri}
            onClick={async () => {
              const d = await pickFolder('既定の保存先フォルダ');
              if (d) app.updateSettings({ defaultSaveDir: d });
            }}
          >
            変更
          </button>
          <button className="btn" onClick={() => app.updateSettings({ defaultSaveDir: null })}>
            解除
          </button>
        </div>
      </div>
      <label className="check">
        <input type="checkbox" checked={s.keepHistory} onChange={(e) => app.updateSettings({ keepHistory: e.target.checked, recent: e.target.checked ? s.recent : [] })} />
        最近使ったファイルの履歴を残す
      </label>
      <div>
        <button
          className="btn"
          onClick={async () => {
            const [f] = await pickFiles({ filters: [{ name: 'フォント', extensions: ['ttf', 'ttc'] }], title: 'フォントファイルを追加' });
            if (!f) return;
            try {
              const { addUserFont } = await import('../lib/fontRegistry');
              const added = await addUserFont(f.name, await f.read());
              app.toast(`フォントを追加しました: ${added.map((a) => a.label).join(', ')}（このセッションのみ）`);
            } catch (e) {
              app.toast((e as Error).message, 'error');
            }
          }}
        >
          フォントファイルを追加（.ttf / .ttc）
        </button>
      </div>
      <p className="hint">設定・履歴・保存した署名は、このPCのアプリ設定フォルダにのみ保存され、外部に送信されることはありません。</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ about / help / text / password / confirm
function AboutDialog({ close }: { close: Close }) {
  return (
    <Modal title="Torinoko PDF について" onClose={close} footer={<button className="btn primary" onClick={close}>閉じる</button>}>
      <p>
        <b>Torinoko PDF</b> バージョン 0.1.0
      </p>
      <p className="hint">オープンソースのPDF閲覧・編集ソフトです（MITライセンス）。Adobe社およびその製品とは一切関係ありません。</p>
      <p className="hint">
        PDFの処理はすべてこのPC内で行い、ファイルや利用状況を外部に送信しません。アプリ自体もインターネット通信を行いません（自動更新機能もありません）。
      </p>
      <p className="hint">
        使用しているオープンソースソフトウェア: PDF.js (Apache-2.0)、pdf-lib (MIT)、React (MIT)、Tauri (Apache-2.0/MIT)、JSZip (MIT)、Tesseract.js / Tesseract (Apache-2.0)、qpdf (Apache-2.0)、BIZ UD フォント (SIL OFL 1.1) ほか。全文はインストール先の THIRD_PARTY_LICENSES.md を参照してください。
      </p>
    </Modal>
  );
}

function HelpDialog({ close }: { close: Close }) {
  const keys: [string, string][] = [
    ['Ctrl + O', 'ファイルを開く'],
    ['Ctrl + S / Ctrl + Shift + S', '保存 / 名前を付けて保存'],
    ['Ctrl + P', '印刷'],
    ['Ctrl + W', 'タブを閉じる'],
    ['Ctrl + Tab', '次のタブ'],
    ['Ctrl + Z / Ctrl + Y', '元に戻す / やり直し'],
    ['Ctrl + F', '検索'],
    ['Ctrl + + / Ctrl + - / Ctrl + 0', '拡大 / 縮小 / 100%'],
    ['Ctrl + ホイール', '拡大・縮小'],
    ['PageUp / PageDown, ← / →', '前後のページ'],
    ['Home / End', '最初 / 最後のページ'],
    ['F11', '全画面表示'],
    ['Delete', '選択した追加項目を削除'],
    ['Esc', '選択ツールに戻る'],
    ['V / H / T / E', '選択 / スクロール / テキスト追加 / テキスト編集ツール'],
  ];
  return (
    <Modal title="使い方・ショートカット" onClose={close} footer={<button className="btn primary" onClick={close}>閉じる</button>}>
      <div className="kv">
        {keys.map(([k, v]) => (
          <div key={k} style={{ display: 'contents' }}>
            <div>{k}</div>
            <div>{v}</div>
          </div>
        ))}
      </div>
      <p className="hint">追加したテキスト・画像・注釈などは「保存」でPDFに書き込まれます。既存テキストの編集・ページ操作はすぐに反映され、元に戻す（Ctrl+Z）で取り消せます。保存するまで元のファイルは変更されません。</p>
    </Modal>
  );
}

function TextDialog({ data, close }: { data: { title: string; text?: string; fromDoc?: boolean }; close: Close }) {
  const app = useApp();
  const [text, setText] = useState(data.text ?? '');
  const [busy, setBusy] = useState(!!data.fromDoc);
  useEffect(() => {
    if (!data.fromDoc || !app.tab?.pdf) return;
    extractAllText(app.tab.pdf)
      .then((t) => setText(t))
      .finally(() => setBusy(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const saveTxt = async () => {
    const name = (app.tab?.name ?? 'text').replace(/\.pdf$/i, '') + '.txt';
    const path = await pickSavePath(name, [{ name: 'テキスト', extensions: ['txt'] }], app.settings.defaultSaveDir ?? undefined);
    if (!path) return;
    await writeFile(path, new TextEncoder().encode('﻿' + text.replace(/\r?\n/g, '\r\n')));
    app.toast('テキストを保存しました');
  };
  return (
    <Modal
      title={data.title}
      onClose={close}
      wide
      footer={
        <>
          <button className="btn" onClick={() => navigator.clipboard.writeText(text).then(() => app.toast('コピーしました'))} disabled={busy}>
            すべてコピー
          </button>
          <button className="btn" onClick={saveTxt} disabled={busy}>
            テキストファイルに保存
          </button>
          <button className="btn primary" onClick={close}>
            閉じる
          </button>
        </>
      }
    >
      {busy ? <p className="hint">抽出中…</p> : <textarea readOnly value={text} rows={20} style={{ fontFamily: 'monospace' }} />}
      {!busy && !text.replace(/--- \d+ ---/g, '').trim() && <p className="hint">文字情報がありません。スキャンしたPDFの場合は先に「OCR」を実行してください。</p>}
    </Modal>
  );
}

function PasswordDialog({ data, close }: { data: { name: string; incorrect: boolean; owner?: boolean; resolve: (v: string | null) => void }; close: Close }) {
  const [pw, setPw] = useState('');
  const done = (v: string | null) => {
    data.resolve(v);
    close();
  };
  return (
    <Modal title={data.owner ? '権限パスワード' : 'パスワードが必要です'} onClose={() => done(null)} footer={<Footer close={() => done(null)} onOk={() => done(pw)} okLabel="開く" />}>
      <p>{data.owner ? `「${data.name}」は編集が制限されています。編集するには権限パスワード（所有者パスワード）を入力してください。` : `「${data.name}」はパスワードで保護されています。`}</p>
      {data.incorrect && <p style={{ color: 'var(--danger)' }}>パスワードが違います。</p>}
      <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && done(pw)} aria-label="パスワード" />
    </Modal>
  );
}

function ConfirmDialog({ data, close }: { data: { title: string; message: string; buttons: { label: string; value: string; primary?: boolean; danger?: boolean }[]; resolve: (v: string | null) => void }; close: Close }) {
  const done = (v: string | null) => {
    data.resolve(v);
    close();
  };
  return (
    <Modal
      title={data.title}
      onClose={() => done(null)}
      footer={data.buttons.map((b) => (
        <button key={b.value} className={'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : '')} onClick={() => done(b.value)}>
          {b.label}
        </button>
      ))}
    >
      <p style={{ whiteSpace: 'pre-wrap' }}>{data.message}</p>
    </Modal>
  );
}

