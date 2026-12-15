import { readFileSync } from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { FontSpec } from '../../src/lib/fonts';

export const IPA_GOTHIC = '/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf';
export const jpFont: FontSpec = { id: 'test:ipag', label: 'IPAゴシック', kind: 'ttf', japanese: true, load: async () => new Uint8Array(readFileSync(IPA_GOTHIC)) };

export async function pdfjsText(bytes: Uint8Array, password?: string): Promise<string[]> {
  const task = getDocument({ data: bytes.slice(), password, isEvalSupported: false, verbosity: 0 } as never);
  const doc = await task.promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const tc = await p.getTextContent();
    out.push(tc.items.map((it: any) => it.str + (it.hasEOL ? '\n' : '')).join(''));
  }
  await task.destroy();
  return out;
}

export async function pdfjsAnnots(bytes: Uint8Array, page = 1) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 } as never);
  const doc = await task.promise;
  const p = await doc.getPage(page);
  const a = await p.getAnnotations();
  await task.destroy();
  return a;
}
