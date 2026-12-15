import { createContext, useContext, useEffect, useReducer } from 'react';
import type { PdfTab } from '../lib/docModel';
import type { Settings } from '../lib/settings';
import type { SearchHit } from '../lib/pdfjsView';
import type { Align } from '../lib/types';

export type Tool =
  | 'select'
  | 'hand'
  | 'textSelect'
  | 'editText'
  | 'addText'
  | 'image'
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'note'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'pen'
  | 'signature';

export interface ToolProps {
  color: string;
  textColor: string;
  fill: string | null;
  highlight: string;
  width: number;
  opacity: number;
  fontId: string;
  size: number;
  align: Align;
}

export interface ViewState {
  zoom: number;
  fit: 'width' | 'page' | null;
  spread: boolean;
  page: number;
  /** increments to request a scroll to `page` */
  jump: number;
}

export interface PendingImage {
  data: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  w: number;
  h: number;
  signature: boolean;
  url: string;
}

export type ToastKind = 'info' | 'error' | 'warn';

export interface AppApi {
  tab: PdfTab | null;
  view: ViewState;
  setView: (p: Partial<ViewState>) => void;
  goToPage: (page: number) => void;
  tool: Tool;
  setTool: (t: Tool) => void;
  toolProps: ToolProps;
  setToolProps: (p: Partial<ToolProps>) => void;
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  selectedPages: number[];
  setSelectedPages: (p: number[]) => void;
  hits: SearchHit[];
  hitIndex: number;
  setHits: (h: SearchHit[], index?: number) => void;
  pending: PendingImage | null;
  setPending: (p: PendingImage | null) => void;
  settings: Settings;
  updateSettings: (p: Partial<Settings>) => void;
  toast: (msg: string, kind?: ToastKind) => void;
  run: <T>(label: string, fn: (progress: (r: number | null) => void, signal: { cancelled: boolean }) => Promise<T>) => Promise<T | undefined>;
  openDialog: (name: string, data?: unknown) => void;
  action: (name: string, arg?: unknown) => void;
}

export const AppCtx = createContext<AppApi>(null as unknown as AppApi);

export function useApp() {
  return useContext(AppCtx);
}

/** Re-render when the tab emits changes. */
export function useTab(tab: PdfTab | null) {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!tab) return;
    const off = tab.subscribe(force);
    return () => {
      off();
    };
  }, [tab]);
  return tab;
}
