import { loadSettingsRaw, saveSettingsRaw } from './platform';

export interface RecentEntry {
  path: string;
  name: string;
  openedAt: number;
  size?: number;
  pages?: number;
}

export interface SavedSignature {
  id: string;
  dataUrl: string;
  createdAt: number;
}

export interface Settings {
  theme: 'light' | 'dark' | 'system';
  recent: RecentEntry[];
  favorites: string[];
  defaultSaveDir: string | null;
  searchDir: string | null;
  author: string;
  showLeft: boolean;
  showRight: boolean;
  keepHistory: boolean;
  signatures: SavedSignature[];
  ocrLang: string;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  recent: [],
  favorites: [],
  defaultSaveDir: null,
  searchDir: null,
  author: '',
  showLeft: true,
  showRight: true,
  keepHistory: true,
  signatures: [],
  ocrLang: 'jpn+eng',
};

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = JSON.parse(await loadSettingsRaw()) as Partial<Settings>;
    const s = { ...DEFAULT_SETTINGS, ...raw };
    // sanitize
    s.recent = Array.isArray(s.recent) ? s.recent.filter((r) => r && typeof r.path === 'string').slice(0, 30) : [];
    s.favorites = Array.isArray(s.favorites) ? s.favorites.filter((f) => typeof f === 'string').slice(0, 200) : [];
    s.signatures = Array.isArray(s.signatures) ? s.signatures.filter((x) => x && typeof x.dataUrl === 'string' && x.dataUrl.startsWith('data:image/png')).slice(0, 10) : [];
    if (!['light', 'dark', 'system'].includes(s.theme)) s.theme = 'system';
    return s;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
export function saveSettingsSoon(s: Settings) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    saveSettingsRaw(JSON.stringify(s)).catch(() => {});
  }, 400);
}

export function addRecent(s: Settings, e: RecentEntry): Settings {
  if (!s.keepHistory) return s;
  const recent = [e, ...s.recent.filter((r) => r.path !== e.path)].slice(0, 30);
  return { ...s, recent };
}
