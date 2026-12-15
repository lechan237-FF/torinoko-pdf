import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { FontSession } from '../../src/lib/fonts';
import { applyOverlays } from '../../src/lib/overlays';
import { jpFont, pdfjsText } from './helpers';

test('japanese text overlay via own TTF embedding', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  const fonts = new FontSession(doc);
  await applyOverlays(doc, [{ id: 'a', page: 0, kind: 'text', rect: { x: 50, y: 600, w: 300, h: 200 }, text: '日本語のテキスト追加テスト ABC 123\n二行目です。', fontId: 'jp', size: 14, color: [0.1, 0.2, 0.8], align: 'left', lineHeight: 1.3 }], fonts, () => jpFont);
  fonts.finalize();
  const bytes = await doc.save();
  writeFileSync('tests/out/smoke-jp.pdf', bytes);
  const text = await pdfjsText(bytes);
  console.log(JSON.stringify(text), bytes.length);
  assert.match(text[0].replace(/\s/g, ''), /日本語のテキスト追加テストABC123二行目です。/);
});
