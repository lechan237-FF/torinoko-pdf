import { useEffect, useRef, useState, type MouseEvent as RMouseEvent, type ReactNode } from 'react';
import { useApp, useTab } from './context';
import { renderPage, searchDocument } from '../lib/pdfjsView';
import { newOutlineNode, OutlineNode, writeOutline } from '../lib/outline';
import { deleteAnnotation, setAnnotationContents } from '../lib/overlays';
import { movePages } from '../lib/pageOps';
import { Icon } from './Icons';

type Panel = 'pages' | 'outline' | 'search' | 'annots';

export function Sidebar({ panel, setPanel }: { panel: Panel; setPanel: (p: Panel) => void }) {
  return (
    <>
      <div className="side-tabs" role="tablist">
        {(
          [
            ['pages', 'ページ'],
            ['outline', 'しおり'],
            ['search', '検索'],
            ['annots', '注釈'],
          ] as [Panel, string][]
        ).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={panel === k} className={panel === k ? 'active' : ''} onClick={() => setPanel(k)}>
            {l}
          </button>
        ))}
      </div>
      <div className="side-body">
        {panel === 'pages' && <Thumbnails />}
        {panel === 'outline' && <OutlinePanel />}
        {panel === 'search' && <SearchPanel />}
        {panel === 'annots' && <AnnotPanel />}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- thumbnails
function Thumbnails() {
  const app = useApp();
  const tab = useTab(app.tab);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const dragFrom = useRef<number[] | null>(null);
  if (!tab?.pdf) return <p className="hint">PDFを開くとページ一覧が表示されます。</p>;
  const n = tab.pageCount;
  const sel = new Set(app.selectedPages);

  const click = (i: number, e: RMouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      const s = new Set(sel);
      if (s.has(i)) s.delete(i);
      else s.add(i);
      app.setSelectedPages([...s].sort((a, b) => a - b));
    } else if (e.shiftKey && app.selectedPages.length) {
      const a = Math.min(app.selectedPages[0], i);
      const b = Math.max(app.selectedPages[app.selectedPages.length - 1], i);
      app.setSelectedPages(Array.from({ length: b - a + 1 }, (_, k) => a + k));
    } else app.setSelectedPages([i]);
    app.goToPage(i);
  };

  const onDrop = async (target: number) => {
    const from = dragFrom.current;
    dragFrom.current = null;
    setDropAt(null);
    if (!from || !from.length) return;
    if (from.length === 1 && (target === from[0] || target === from[0] + 1)) return;
    try {
      await tab.commit('ページ並び替え', (doc) => movePages(doc, from, target));
      app.setSelectedPages([]);
      app.toast('ページを移動しました');
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };

  return (
    <>
      <div className="row" style={{ flexWrap: 'wrap', marginBottom: 8, gap: 4 }}>
        <button className="tbtn" title="選択ページを右に回転" onClick={() => app.action('rotate', 90)} disabled={tab.readOnly}>
          <Icon name="rotate" />
        </button>
        <button className="tbtn" title="空白ページを追加" onClick={() => app.action('addPage')} disabled={tab.readOnly}>
          <Icon name="plus" />
        </button>
        <button className="tbtn" title="選択ページを複製" onClick={() => app.action('duplicate')} disabled={tab.readOnly}>
          ⧉
        </button>
        <button className="tbtn" title="選択ページを削除" onClick={() => app.action('deletePages')} disabled={tab.readOnly}>
          <Icon name="trash" />
        </button>
        <span className="muted" style={{ fontSize: 11 }}>
          {app.selectedPages.length ? `${app.selectedPages.length}ページ選択` : ''}
        </span>
      </div>
      <p className="hint" style={{ marginTop: 0 }}>
        ドラッグで並び替え / Ctrl・Shift+クリックで複数選択
      </p>
      <div className="thumbs">
        {Array.from({ length: n }, (_, i) => (
          <div
            key={i + ':' + tab.version}
            className={'thumb' + (i === app.view.page ? ' current' : '') + (sel.has(i) ? ' selected' : '') + (dropAt === i ? ' drop-before' : '')}
            onClick={(e) => click(i, e)}
            draggable={!tab.readOnly}
            onDragStart={(e) => {
              dragFrom.current = sel.has(i) ? [...sel] : [i];
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', String(i));
            }}
            onDragOver={(e) => {
              e.preventDefault();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1);
            }}
            onDrop={(e) => {
              e.preventDefault();
              onDrop(dropAt ?? i);
            }}
          >
            <Thumb index={i} />
            <span>{i + 1}</span>
          </div>
        ))}
        {dropAt === n && <div style={{ height: 3, width: 120, background: 'var(--accent-2)' }} />}
      </div>
    </>
  );
}

function Thumb({ index }: { index: number }) {
  const app = useApp();
  const tab = app.tab!;
  const ref = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && setVisible(true)), { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !tab.pdf || !ref.current) return;
    const signal = { cancelled: false };
    tab.pdf
      .getPage(index + 1)
      .then((p) => {
        const v = p.getViewport({ scale: 1 });
        const scale = 120 / v.width;
        const c = ref.current!;
        c.style.width = '120px';
        c.style.height = `${v.height * scale}px`;
        return renderPage(p, c, { scale, annotations: true }, signal);
      })
      .catch(() => {});
    return () => {
      signal.cancelled = true;
    };
  }, [visible, tab.pdf, tab.version, index]);
  return <canvas ref={ref} style={{ width: 120, height: 160 }} aria-label={`${index + 1}ページのサムネイル`} />;
}

// ---------------------------------------------------------------- outline
function OutlinePanel() {
  const app = useApp();
  const tab = useTab(app.tab);
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  if (!tab?.pdf) return <p className="hint">PDFを開くと目次（しおり）が表示されます。</p>;

  const save = async (nodes: OutlineNode[], msg: string) => {
    try {
      await tab.commit('しおり編集', (doc) => writeOutline(doc, nodes), { flushOverlays: false });
      app.toast(msg);
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };

  const mapNodes = (nodes: OutlineNode[], f: (n: OutlineNode) => OutlineNode | null): OutlineNode[] =>
    nodes.flatMap((n) => {
      const r = f(n);
      return r ? [{ ...r, children: mapNodes(r.children, f) }] : [];
    });

  const add = () => {
    const node = newOutlineNode(`${app.view.page + 1}ページ`, app.view.page);
    save([...tab.outline, node], 'しおりを追加しました');
  };
  const remove = () => {
    if (!selected) return;
    save(
      mapNodes(tab.outline, (n) => (n.key === selected ? null : n)),
      'しおりを削除しました',
    );
    setSelected(null);
  };
  const rename = (key: string) => {
    save(
      mapNodes(tab.outline, (n) => (n.key === key ? { ...n, title } : n)),
      'しおりの名前を変更しました',
    );
    setEditing(null);
  };

  const renderNodes = (nodes: OutlineNode[], depth: number): ReactNode =>
    nodes.map((n) => (
      <div key={n.key}>
        {editing === n.key ? (
          <div className="row" style={{ paddingLeft: depth * 12 }}>
            <input type="text" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && rename(n.key)} />
            <button className="btn" onClick={() => rename(n.key)}>
              OK
            </button>
          </div>
        ) : (
          <button
            className={'list-item' + (selected === n.key ? ' active' : '')}
            style={{ paddingLeft: 6 + depth * 12 }}
            onClick={() => {
              setSelected(n.key);
              if (n.page !== null) app.goToPage(n.page);
            }}
            onDoubleClick={() => {
              if (tab.readOnly) return;
              setEditing(n.key);
              setTitle(n.title);
            }}
          >
            <span style={{ flex: 1 }}>{n.title || '(無題)'}</span>
            <small>{n.page !== null ? n.page + 1 : '-'}</small>
          </button>
        )}
        {n.children.length > 0 && renderNodes(n.children, depth + 1)}
      </div>
    ));

  return (
    <>
      <div className="row" style={{ marginBottom: 8 }}>
        <button className="btn" onClick={add} disabled={tab.readOnly} title="現在のページへのしおりを追加">
          ＋ 追加
        </button>
        <button className="btn" onClick={() => selected && (setEditing(selected), setTitle(findTitle(tab.outline, selected)))} disabled={!selected || tab.readOnly}>
          名前変更
        </button>
        <button className="btn danger" onClick={remove} disabled={!selected || tab.readOnly}>
          削除
        </button>
      </div>
      {tab.outline.length ? <div className="list">{renderNodes(tab.outline, 0)}</div> : <p className="hint">このPDFには目次（しおり）がありません。「＋ 追加」で現在のページへのしおりを作成できます。</p>}
    </>
  );
}

function findTitle(nodes: OutlineNode[], key: string): string {
  for (const n of nodes) {
    if (n.key === key) return n.title;
    const t = findTitle(n.children, key);
    if (t) return t;
  }
  return '';
}

// ---------------------------------------------------------------- search
function SearchPanel() {
  const app = useApp();
  const tab = useTab(app.tab);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const signal = useRef<{ cancelled: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    app.setHits([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab?.version]);
  if (!tab?.pdf) return <p className="hint">PDFを開くと文字検索ができます。</p>;

  const run = async () => {
    if (signal.current) signal.current.cancelled = true;
    const s = { cancelled: false };
    signal.current = s;
    setBusy(true);
    setProgress(0);
    try {
      const hits = await searchDocument(tab.pdf!, q, { signal: s, onProgress: setProgress });
      if (s.cancelled) return;
      app.setHits(hits, 0);
      if (hits.length) app.goToPage(hits[0].page);
    } finally {
      if (signal.current === s) setBusy(false);
    }
  };
  const step = (d: number) => {
    if (!app.hits.length) return;
    const i = (app.hitIndex + d + app.hits.length) % app.hits.length;
    app.setHits(app.hits, i);
    app.goToPage(app.hits[i].page);
  };

  return (
    <>
      <div className="row">
        <input
          ref={input}
          type="search"
          placeholder="PDF内を検索"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (app.hits.length && !busy) step(e.shiftKey ? -1 : 1);
              else run();
            }
          }}
          aria-label="検索語"
        />
        <button className="btn" onClick={run} disabled={!q.trim()}>
          検索
        </button>
      </div>
      <div className="row" style={{ margin: '8px 0', justifyContent: 'space-between' }}>
        <span className="muted">{busy ? `検索中… ${Math.round(progress * 100)}%` : app.hits.length ? `${app.hitIndex + 1} / ${app.hits.length} 件` : q ? '一致なし' : ''}</span>
        <span className="row">
          <button className="tbtn" onClick={() => step(-1)} disabled={!app.hits.length} title="前へ (Shift+Enter)">
            <Icon name="prev" />
          </button>
          <button className="tbtn" onClick={() => step(1)} disabled={!app.hits.length} title="次へ (Enter)">
            <Icon name="next" />
          </button>
        </span>
      </div>
      <p className="hint">全角・半角、大文字・小文字を区別しません。スキャン画像の文字は「OCR」実行後に検索できます。</p>
      <div className="list">
        {app.hits.slice(0, 500).map((h, i) => (
          <button
            key={i}
            className={'list-item' + (i === app.hitIndex ? ' active' : '')}
            onClick={() => {
              app.setHits(app.hits, i);
              app.goToPage(h.page);
            }}
          >
            <small style={{ minWidth: 34 }}>p.{h.page + 1}</small>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{h.context}</span>
          </button>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- annotations
interface AnnotRow {
  page: number;
  id: string;
  subtype: string;
  contents: string;
  author: string;
}

const SUBTYPE_JA: Record<string, string> = {
  Text: 'コメント',
  Highlight: 'ハイライト',
  Underline: '下線',
  StrikeOut: '取り消し線',
  Square: '四角形',
  Circle: '楕円',
  Line: '線',
  Ink: '手描き',
  FreeText: 'テキストボックス',
  Stamp: 'スタンプ',
  Link: 'リンク',
  Widget: 'フォーム',
  Popup: 'ポップアップ',
};

function AnnotPanel() {
  const app = useApp();
  const tab = useTab(app.tab);
  const [rows, setRows] = useState<AnnotRow[] | null>(null);
  const [edit, setEdit] = useState<{ row: AnnotRow; text: string } | null>(null);
  useEffect(() => {
    if (!tab?.pdf) return;
    let alive = true;
    setRows(null);
    (async () => {
      const out: AnnotRow[] = [];
      const n = Math.min(tab.pdf!.numPages, 3000);
      for (let i = 1; i <= n && alive; i++) {
        try {
          const p = await tab.pdf!.getPage(i);
          for (const a of (await p.getAnnotations()) as { id: string; subtype: string; contentsObj?: { str: string }; titleObj?: { str: string } }[]) {
            if (a.subtype === 'Popup' || a.subtype === 'Link' || a.subtype === 'Widget') continue;
            out.push({ page: i - 1, id: a.id, subtype: a.subtype, contents: a.contentsObj?.str ?? '', author: a.titleObj?.str ?? '' });
          }
        } catch {
          /* skip */
        }
      }
      if (alive) setRows(out);
    })();
    return () => {
      alive = false;
    };
  }, [tab, tab?.version]);
  if (!tab?.pdf) return <p className="hint">PDFを開くと注釈の一覧が表示されます。</p>;
  const pending = tab.overlays.filter((o) => o.kind !== 'text' && o.kind !== 'image');

  const del = async (r: AnnotRow) => {
    try {
      await tab.commit('注釈削除', (doc) => void deleteAnnotation(doc, r.page, r.id), { flushOverlays: false });
      app.toast('注釈を削除しました');
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  const saveText = async () => {
    if (!edit) return;
    try {
      await tab.commit('コメント編集', (doc) => void setAnnotationContents(doc, edit.row.page, edit.row.id, edit.text), { flushOverlays: false });
      setEdit(null);
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };

  return (
    <>
      {pending.length > 0 && (
        <>
          <h4 style={{ margin: '0 0 6px' }}>未保存の注釈</h4>
          <div className="list" style={{ marginBottom: 12 }}>
            {pending.map((o) => (
              <button key={o.id} className={'list-item' + (app.selectedId === o.id ? ' active' : '')} onClick={() => (app.setSelectedId(o.id), app.goToPage(o.page))}>
                <small>p.{o.page + 1}</small>
                <span>{({ highlight: 'ハイライト', underline: '下線', strikeout: '取り消し線', note: 'コメント', shape: '図形', ink: '手描き' } as Record<string, string>)[o.kind]}</span>
                {o.kind === 'note' && <small style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.text}</small>}
              </button>
            ))}
          </div>
        </>
      )}
      <h4 style={{ margin: '0 0 6px' }}>PDF内の注釈</h4>
      {rows === null ? (
        <p className="hint">読み込み中…</p>
      ) : rows.length === 0 ? (
        <p className="hint">注釈はありません。</p>
      ) : (
        <div className="list">
          {rows.map((r) => (
            <div key={r.page + r.id} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <button className="tbtn" style={{ padding: 0 }} onClick={() => app.goToPage(r.page)}>
                  p.{r.page + 1} {SUBTYPE_JA[r.subtype] ?? r.subtype}
                </button>
                <span className="row">
                  <button className="tbtn" title="コメントを編集" disabled={tab.readOnly} onClick={() => setEdit({ row: r, text: r.contents })}>
                    ✎
                  </button>
                  <button className="tbtn" title="削除" disabled={tab.readOnly} onClick={() => del(r)}>
                    <Icon name="trash" size={15} />
                  </button>
                </span>
              </div>
              {edit?.row === r ? (
                <div className="field">
                  <textarea rows={3} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
                  <div className="row">
                    <button className="btn primary" onClick={saveText}>
                      保存
                    </button>
                    <button className="btn" onClick={() => setEdit(null)}>
                      キャンセル
                    </button>
                  </div>
                </div>
              ) : (
                (r.contents || r.author) && (
                  <small style={{ whiteSpace: 'pre-wrap' }}>
                    {r.author && <b>{r.author}: </b>}
                    {r.contents}
                  </small>
                )
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
