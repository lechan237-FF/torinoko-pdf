import { useEffect, useState } from 'react';
import { useApp, useTab, Tool } from './context';
import { ensureFonts, getFonts, onFontsChanged } from '../lib/fontRegistry';
import { hexToRgb, Overlay, rgbToHex } from '../lib/types';

const TOOL_LABEL: Record<Tool, string> = {
  select: '選択',
  hand: 'スクロール',
  textSelect: 'テキスト選択（コピー）',
  editText: '既存テキストの編集',
  addText: 'テキスト追加',
  image: '画像の挿入',
  highlight: 'ハイライト',
  underline: '下線',
  strikeout: '取り消し線',
  note: 'コメント',
  rect: '四角形',
  ellipse: '楕円',
  line: '直線',
  arrow: '矢印',
  pen: 'フリーハンド',
  signature: '署名',
};

const TOOL_HELP: Partial<Record<Tool, string>> = {
  select: '追加した項目をクリックで選択、ドラッグで移動、四隅で拡大・縮小。Deleteキーで削除。テキストはダブルクリックで再編集。',
  textSelect: 'ドラッグした範囲の文字をクリップボードにコピーします。',
  editText:
    'PDF内の文字の上に枠が表示されます。クリックで編集できます。元のフォントに含まれる文字だけなら文字情報を直接書き換え、含まれない文字がある場合は元の文字を削除して別フォントで同じ位置に置き換えます（オレンジ枠は置き換え方式のみ）。',
  addText: 'クリックまたはドラッグでテキスト枠を作成し、そのまま入力します。',
  image: '「画像を選択」後、ページ上をクリック（またはドラッグ）して配置します。',
  highlight: '文字の上をドラッグします。文字がない場所では範囲にハイライトします。',
  underline: '文字の上をドラッグします。',
  strikeout: '文字の上をドラッグします。',
  note: 'クリックした位置にコメントを付けます。',
  pen: 'ドラッグして自由に描きます。',
  signature: '署名を作成・選択してから、ページ上をクリックして配置します。',
};

export function Properties() {
  const app = useApp();
  const tab = useTab(app.tab);
  const [, setFontsVer] = useState(0);
  useEffect(() => {
    ensureFonts();
    return onFontsChanged(() => setFontsVer((v) => v + 1)) as () => void;
  }, []);
  const sel = tab?.overlays.find((o) => o.id === app.selectedId) ?? null;
  const tp = app.toolProps;

  return (
    <div className="props">
      {sel ? (
        <OverlayProps o={sel} />
      ) : (
        <>
          <div>
            <h3>ツール: {TOOL_LABEL[app.tool]}</h3>
            {TOOL_HELP[app.tool] && <p className="hint">{TOOL_HELP[app.tool]}</p>}
          </div>
          {app.tool === 'addText' && <FontFields fontId={tp.fontId} size={tp.size} color={tp.textColor} align={tp.align} onChange={(p) => app.setToolProps({ fontId: p.fontId ?? tp.fontId, size: p.size ?? tp.size, align: p.align ?? tp.align, textColor: p.color ?? tp.textColor })} />}
          {['highlight', 'note'].includes(app.tool) && (
            <ColorField label="色" value={tp.highlight} onChange={(v) => app.setToolProps({ highlight: v })} swatches={['#ffeb3b', '#9be37b', '#7fd3ff', '#ffa0c8', '#ffb15c']} />
          )}
          {['underline', 'strikeout', 'rect', 'ellipse', 'line', 'arrow', 'pen'].includes(app.tool) && (
            <ColorField label="線の色" value={tp.color} onChange={(v) => app.setToolProps({ color: v })} swatches={['#d32f2f', '#1565c0', '#2e7d32', '#000000', '#ef6c00']} />
          )}
          {['rect', 'ellipse'].includes(app.tool) && (
            <div className="field">
              <label>塗りつぶし</label>
              <div className="row">
                <label className="check">
                  <input type="checkbox" checked={!!tp.fill} onChange={(e) => app.setToolProps({ fill: e.target.checked ? '#fff59d' : null })} /> 塗る
                </label>
                {tp.fill && <input type="color" value={tp.fill} onChange={(e) => app.setToolProps({ fill: e.target.value })} aria-label="塗りつぶし色" />}
              </div>
            </div>
          )}
          {['rect', 'ellipse', 'line', 'arrow', 'pen'].includes(app.tool) && <RangeField label="線の太さ" min={0.5} max={12} step={0.5} value={tp.width} unit="pt" onChange={(v) => app.setToolProps({ width: v })} />}
          {['highlight', 'underline', 'strikeout', 'rect', 'ellipse', 'line', 'arrow', 'pen'].includes(app.tool) && (
            <RangeField label="不透明度" min={0.1} max={1} step={0.05} value={tp.opacity} unit="" fmt={(v) => Math.round(v * 100) + '%'} onChange={(v) => app.setToolProps({ opacity: v })} />
          )}
          {app.tool === 'image' && (
            <button className="btn" onClick={() => app.action('insertImage')}>
              画像を選択…
            </button>
          )}
          {app.tool === 'signature' && (
            <button className="btn" onClick={() => app.action('signature')}>
              署名を作成・選択…
            </button>
          )}
          {app.pending && (app.tool === 'image' || app.tool === 'signature') && (
            <div className="field">
              <label>配置する画像</label>
              <img src={app.pending.url} alt="" style={{ maxWidth: '100%', maxHeight: 100, objectFit: 'contain', background: '#fff', border: '1px solid var(--border)' }} />
            </div>
          )}
        </>
      )}
      {tab && <DocSummary />}
    </div>
  );
}

function DocSummary() {
  const app = useApp();
  const tab = useTab(app.tab)!;
  return (
    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
      <h3>文書</h3>
      <div className="kv" style={{ gridTemplateColumns: '70px 1fr', fontSize: 12, marginTop: 6 }}>
        <div>ファイル</div>
        <div>{tab.name}</div>
        <div>ページ数</div>
        <div>{tab.pageCount}</div>
        <div>サイズ</div>
        <div>{formatBytes(tab.bytes.length)}</div>
        <div>状態</div>
        <div>
          {tab.readOnly ? <span className="badge warn">読み取り専用</span> : tab.dirty ? <span className="badge warn">未保存の変更あり</span> : <span className="badge">保存済み</span>}
          {tab.encryption && <span className="badge" style={{ marginLeft: 4 }}>暗号化</span>}
        </div>
        {tab.overlays.length > 0 && (
          <>
            <div>追加項目</div>
            <div>{tab.overlays.length}件（保存時にPDFへ書き込み）</div>
          </>
        )}
      </div>
      {tab.readOnly && <p className="hint">{tab.readOnlyReason}</p>}
      {tab.lastEditMethod && <p className="hint">直前のテキスト編集: {tab.lastEditMethod}</p>}
    </div>
  );
}

export function formatBytes(n: number) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

function OverlayProps({ o }: { o: Overlay }) {
  const app = useApp();
  const tab = app.tab!;
  const upd = (p: Partial<Overlay>) => {
    try {
      tab.updateOverlay(o.id, p);
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  const title = { text: 'テキスト', image: o.kind === 'image' && o.signature ? '署名' : '画像', highlight: 'ハイライト', underline: '下線', strikeout: '取り消し線', note: 'コメント', shape: '図形', ink: '手描き' }[o.kind];
  return (
    <>
      <h3>選択中: {title}（{o.page + 1}ページ）</h3>
      {o.kind === 'text' && (
        <>
          <div className="field">
            <label>文字</label>
            <textarea rows={4} value={o.text} onChange={(e) => tab.updateOverlay(o.id, { text: e.target.value } as Partial<Overlay>, false)} />
          </div>
          <FontFields
            fontId={o.fontId}
            size={o.size}
            color={rgbToHex(o.color)}
            align={o.align}
            onChange={(p) => {
              const patch: Record<string, unknown> = {};
              if (p.fontId) patch.fontId = p.fontId;
              if (p.size) patch.size = p.size;
              if (p.color) patch.color = hexToRgb(p.color);
              if (p.align) patch.align = p.align;
              upd(patch as Partial<Overlay>);
            }}
          />
          <RangeField label="行間" min={1} max={2.5} step={0.05} value={o.lineHeight} unit="" fmt={(v) => v.toFixed(2)} onChange={(v) => upd({ lineHeight: v } as Partial<Overlay>)} />
        </>
      )}
      {o.kind === 'note' && (
        <>
          <div className="field">
            <label>コメント</label>
            <textarea autoFocus rows={5} value={o.text} onChange={(e) => tab.updateOverlay(o.id, { text: e.target.value } as Partial<Overlay>, false)} placeholder="コメントを入力" />
          </div>
          <div className="field">
            <label>作成者</label>
            <input type="text" value={o.author} onChange={(e) => tab.updateOverlay(o.id, { author: e.target.value } as Partial<Overlay>, false)} />
          </div>
          <ColorField label="色" value={rgbToHex(o.color)} onChange={(v) => upd({ color: hexToRgb(v) } as Partial<Overlay>)} />
        </>
      )}
      {(o.kind === 'highlight' || o.kind === 'underline' || o.kind === 'strikeout') && (
        <>
          <ColorField label="色" value={rgbToHex(o.color)} onChange={(v) => upd({ color: hexToRgb(v) } as Partial<Overlay>)} />
          <RangeField label="不透明度" min={0.1} max={1} step={0.05} value={o.opacity} unit="" fmt={(v) => Math.round(v * 100) + '%'} onChange={(v) => upd({ opacity: v } as Partial<Overlay>)} />
          <div className="field">
            <label>コメント（任意）</label>
            <textarea rows={3} value={o.comment ?? ''} onChange={(e) => tab.updateOverlay(o.id, { comment: e.target.value } as Partial<Overlay>, false)} />
          </div>
        </>
      )}
      {o.kind === 'shape' && (
        <>
          <ColorField label="線の色" value={rgbToHex(o.stroke)} onChange={(v) => upd({ stroke: hexToRgb(v) } as Partial<Overlay>)} />
          {(o.shape === 'rect' || o.shape === 'ellipse') && (
            <div className="field">
              <label>塗りつぶし</label>
              <div className="row">
                <label className="check">
                  <input type="checkbox" checked={!!o.fill} onChange={(e) => upd({ fill: e.target.checked ? [1, 0.96, 0.62] : null } as Partial<Overlay>)} /> 塗る
                </label>
                {o.fill && <input type="color" value={rgbToHex(o.fill)} onChange={(e) => upd({ fill: hexToRgb(e.target.value) } as Partial<Overlay>)} />}
              </div>
            </div>
          )}
          <RangeField label="線の太さ" min={0.5} max={12} step={0.5} value={o.width} unit="pt" onChange={(v) => upd({ width: v } as Partial<Overlay>)} />
          <RangeField label="不透明度" min={0.1} max={1} step={0.05} value={o.opacity} unit="" fmt={(v) => Math.round(v * 100) + '%'} onChange={(v) => upd({ opacity: v } as Partial<Overlay>)} />
        </>
      )}
      {o.kind === 'ink' && (
        <>
          <ColorField label="色" value={rgbToHex(o.color)} onChange={(v) => upd({ color: hexToRgb(v) } as Partial<Overlay>)} />
          <RangeField label="線の太さ" min={0.5} max={12} step={0.5} value={o.width} unit="pt" onChange={(v) => upd({ width: v } as Partial<Overlay>)} />
        </>
      )}
      {o.kind === 'image' && <RangeField label="不透明度" min={0.1} max={1} step={0.05} value={o.opacity} unit="" fmt={(v) => Math.round(v * 100) + '%'} onChange={(v) => upd({ opacity: v } as Partial<Overlay>)} />}
      <div className="row">
        <button className="btn danger" onClick={() => (tab.removeOverlay(o.id), app.setSelectedId(null))}>
          削除
        </button>
        <button className="btn" onClick={() => app.setSelectedId(null)}>
          選択解除
        </button>
      </div>
      <p className="hint">追加・変更した内容は、保存するとPDFに書き込まれます。</p>
    </>
  );
}

function FontFields({ fontId, size, color, align, onChange }: { fontId: string; size: number; color: string; align: string; onChange: (p: { fontId?: string; size?: number; color?: string; align?: 'left' | 'center' | 'right' }) => void }) {
  const fonts = getFonts();
  return (
    <>
      <div className="field">
        <label>フォント</label>
        <select value={fontId} onChange={(e) => onChange({ fontId: e.target.value })}>
          {!fonts.some((f) => f.id === fontId) && <option value={fontId}>（読み込み中）</option>}
          {fonts.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
        {!fonts.some((f) => f.japanese) && <span className="hint">日本語フォントが見つかりません。日本語を入力するには「フォントファイルを追加」から .ttf/.ttc を追加してください。</span>}
      </div>
      <div className="grid2">
        <div className="field">
          <label>サイズ (pt)</label>
          <input type="number" min={4} max={200} step={0.5} value={size} onChange={(e) => onChange({ size: Math.max(4, Math.min(200, Number(e.target.value) || 12)) })} />
        </div>
        <div className="field">
          <label>配置</label>
          <select value={align} onChange={(e) => onChange({ align: e.target.value as 'left' })}>
            <option value="left">左揃え</option>
            <option value="center">中央揃え</option>
            <option value="right">右揃え</option>
          </select>
        </div>
      </div>
      <ColorField label="文字色" value={color} onChange={(v) => onChange({ color: v })} swatches={['#000000', '#d32f2f', '#1565c0', '#2e7d32', '#ffffff']} />
    </>
  );
}

function ColorField({ label, value, onChange, swatches = [] }: { label: string; value: string; onChange: (v: string) => void; swatches?: string[] }) {
  return (
    <div className="field">
      <label>{label}</label>
      <div className="row">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} />
        {swatches.map((s) => (
          <button key={s} title={s} onClick={() => onChange(s)} style={{ width: 20, height: 20, borderRadius: 10, border: s === value ? '2px solid var(--accent)' : '1px solid var(--border)', background: s, padding: 0 }} aria-label={`色 ${s}`} />
        ))}
      </div>
    </div>
  );
}

function RangeField({ label, min, max, step, value, unit, onChange, fmt }: { label: string; min: number; max: number; step: number; value: number; unit: string; onChange: (v: number) => void; fmt?: (v: number) => string }) {
  return (
    <div className="field">
      <label>
        {label}: {fmt ? fmt(value) : value + unit}
      </label>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} />
    </div>
  );
}
