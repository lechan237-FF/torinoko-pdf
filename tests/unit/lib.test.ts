// Unit / integration tests for the PDF processing library (run with: node --import tsx --test tests/unit/*.test.ts)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { FontSession, STANDARD_FONTS } from '../../src/lib/fonts';
import { applyOverlays, deleteAnnotation, setAnnotationContents, wrapText } from '../../src/lib/overlays';
import * as ops from '../../src/lib/pageOps';
import { editTextRun, listTextRuns } from '../../src/lib/textEdit';
import { newOutlineNode, readOutline, writeOutline } from '../../src/lib/outline';
import { addOcrTextLayer, createGlyphlessFont } from '../../src/lib/ocr';
import { docxToPdf, xlsxToPdf } from '../../src/lib/officeConvert';
import { parseContent } from '../../src/lib/contentStream';
import { TrueTypeFont } from '../../src/lib/ttf';
import { parseXml, descendants } from '../../src/lib/xml';
import { jpFont, pdfjsAnnots, pdfjsText, IPA_GOTHIC } from './helpers';

const FX = (n: string) => new Uint8Array(readFileSync(new URL('../fixtures/' + n, import.meta.url)));
const OUT = new URL('../out/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const save = (n: string, b: Uint8Array) => writeFileSync(new URL(n, OUT), b);
const helv = STANDARD_FONTS[0];
const load = (b: Uint8Array) => PDFDocument.load(b, { updateMetadata: false });
const flat = (s: string) => s.replace(/\s+/g, '');

function qpdfCheck(file: URL) {
  const r = spawnSync('qpdf', ['--check', file.pathname], { encoding: 'utf8' });
  assert.notEqual(r.status, 2, 'qpdf --check failed: ' + r.stdout + r.stderr);
}

describe('page operations', () => {
  test('add / delete / duplicate / rotate', async () => {
    const doc = await load(FX('basic.pdf'));
    ops.addBlankPage(doc, 1);
    assert.equal(doc.getPageCount(), 6);
    ops.deletePages(doc, [1]);
    assert.equal(doc.getPageCount(), 5);
    await ops.duplicatePages(doc, [0]);
    assert.equal(doc.getPageCount(), 6);
    ops.rotatePages(doc, [0], 90);
    ops.rotatePages(doc, [0], 90);
    assert.equal(doc.getPage(0).getRotation().angle, 180);
    ops.rotatePages(doc, [0], -270);
    assert.equal(doc.getPage(0).getRotation().angle, 270);
    assert.throws(() => ops.deletePages(doc, [0, 1, 2, 3, 4, 5]), /すべてのページ/);
    const bytes = await doc.save();
    const text = await pdfjsText(bytes);
    assert.equal(text.length, 6);
    assert.match(text[0], /Chapter 1/);
    assert.match(text[1], /Chapter 1/); // duplicate
    save('pageops.pdf', bytes);
    qpdfCheck(new URL('pageops.pdf', OUT));
  });

  test('reorder and move', async () => {
    const doc = await load(FX('basic.pdf'));
    ops.reorderPages(doc, [4, 3, 2, 1, 0]);
    let t = await pdfjsText(await doc.save());
    assert.deepEqual(
      t.map((x) => /Chapter (\d)/.exec(x)![1]),
      ['5', '4', '3', '2', '1'],
    );
    const d2 = await load(FX('basic.pdf'));
    ops.movePages(d2, [3, 4], 0);
    t = await pdfjsText(await d2.save());
    assert.deepEqual(
      t.map((x) => /Chapter (\d)/.exec(x)![1]),
      ['4', '5', '1', '2', '3'],
    );
    assert.throws(() => ops.reorderPages(d2, [0, 0, 1, 2, 3]));
  });

  test('extract / merge / split / insert', async () => {
    const doc = await load(FX('basic.pdf'));
    const ex = await ops.extractPages(doc, [1, 3]);
    assert.equal(ex.getPageCount(), 2);
    const merged = await ops.mergeDocuments([doc, ex]);
    assert.equal(merged.getPageCount(), 7);
    const parts = await ops.splitDocument(doc, { everyN: 2 });
    assert.deepEqual(
      parts.map((p) => p.getPageCount()),
      [2, 2, 1],
    );
    const parts2 = await ops.splitDocument(doc, { ranges: ops.parseRanges('1-2, 4-', 5) });
    assert.deepEqual(
      parts2.map((p) => p.getPageCount()),
      [2, 2],
    );
    await ops.insertPagesFrom(doc, ex, [0], 0);
    const t = await pdfjsText(await doc.save());
    assert.match(t[0], /Chapter 2/);
    assert.equal(t.length, 6);
  });

  test('parseRanges validation', () => {
    assert.deepEqual(ops.parseRanges('1-3,5', 6), [[0, 1, 2], [4]]);
    assert.deepEqual(ops.parseRanges('4-', 5), [[3, 4]]);
    assert.deepEqual(ops.parseRanges('2〜3', 5), [[1, 2]]);
    assert.throws(() => ops.parseRanges('0-2', 5));
    assert.throws(() => ops.parseRanges('3-9', 5));
    assert.throws(() => ops.parseRanges('abc', 5));
  });

  test('resize / margins / page numbers (incl. rotated page)', async () => {
    const doc = await load(FX('basic.pdf'));
    ops.resizePages(doc, [0], ops.PAGE_SIZES.A5, 'fit');
    const p0 = doc.getPage(0);
    assert.ok(Math.abs(p0.getWidth() - 419.53) < 0.1);
    ops.adjustMargins(doc, [1], { top: 20, right: 20, bottom: 20, left: 20 });
    assert.ok(Math.abs(doc.getPage(1).getCropBox().width - 635) < 0.1);
    assert.throws(() => ops.adjustMargins(doc, [1], { top: -500, right: -500, bottom: -500, left: -500 }));
    const fonts = new FontSession(doc);
    await ops.addPageNumbers(doc, { indices: [0, 1, 2, 3, 4], format: '{n} / {total}', position: 'bottom-center', size: 10, margin: 20, startAt: 1, color: [0, 0, 0], font: helv }, fonts);
    fonts.finalize();
    const bytes = await doc.save();
    const t = await pdfjsText(bytes);
    assert.match(t[0], /1 \/ 5/);
    assert.match(t[4], /5 \/ 5/);
    assert.match(t[0], /Chapter 1/); // scaled content still present
    save('resize-numbers.pdf', bytes);

    const rot = await load(FX('rotated.pdf'));
    const f2 = new FontSession(rot);
    await ops.addPageNumbers(rot, { indices: [0], format: 'ページ{n}', position: 'bottom-right', size: 12, margin: 20, startAt: 7, color: [1, 0, 0], font: jpFont }, f2);
    f2.finalize();
    const rb = await rot.save();
    save('rotated-numbers.pdf', rb);
    assert.match((await pdfjsText(rb))[0], /ページ7/);
  });
});

describe('fonts', () => {
  test('TrueType parse and subset (IPA Gothic)', () => {
    const f = new TrueTypeFont(new Uint8Array(readFileSync(IPA_GOTHIC)));
    assert.ok(f.hasCodePoint(0x3042));
    assert.ok(f.embeddable);
    const g = f.glyphForCodePoint('漢'.codePointAt(0)!);
    const sub = f.subset([g]);
    assert.ok(sub.length < 200_000, 'subset should be small, got ' + sub.length);
    const re = new TrueTypeFont(sub);
    assert.equal(re.info.numGlyphs, f.info.numGlyphs);
  });

  test('rejects non-font and CFF data', () => {
    assert.throws(() => new TrueTypeFont(new Uint8Array([0x4f, 0x54, 0x54, 0x4f, 0, 0, 0, 0, 0, 0, 0, 0])), /CFF/);
    assert.throws(() => new TrueTypeFont(new Uint8Array(20)));
  });

  test('wrapText breaks CJK and Latin', () => {
    const font = { width: (s: string, size: number) => [...s].length * size * 0.5 };
    const lines = wrapText('あいうえおかきくけこ hello world', font, 10, 30);
    assert.ok(lines.length > 2);
    assert.ok(lines.every((l) => [...l].length <= 6));
  });
});

describe('overlays and annotations', () => {
  test('all overlay kinds are written and readable by pdf.js', async () => {
    const doc = await load(FX('basic.pdf'));
    const fonts = new FontSession(doc);
    const png = (await (await PDFDocument.create()).embedPng(readFileSync(new URL('../fixtures/scan.png', import.meta.url)))).ref; // ensure png decodes
    void png;
    await applyOverlays(
      doc,
      [
        { id: 't1', page: 0, kind: 'text', rect: { x: 60, y: 500, w: 300, h: 100 }, text: '追加したテキスト Added', fontId: 'jp', size: 14, color: [0, 0, 1], align: 'center', lineHeight: 1.3 },
        { id: 'i1', page: 0, kind: 'image', rect: { x: 60, y: 300, w: 100, h: 140 }, data: new Uint8Array(readFileSync(new URL('../fixtures/scan.png', import.meta.url))), mime: 'image/png', opacity: 0.8 },
        { id: 'h1', page: 0, kind: 'highlight', quads: [{ x: 58, y: 696, w: 200, h: 16 }], color: [1, 1, 0], opacity: 0.5, comment: 'ハイライトのコメント' },
        { id: 'u1', page: 0, kind: 'underline', quads: [{ x: 58, y: 676, w: 150, h: 16 }], color: [1, 0, 0], opacity: 1 },
        { id: 's1', page: 0, kind: 'strikeout', quads: [{ x: 58, y: 656, w: 150, h: 16 }], color: [1, 0, 0], opacity: 1 },
        { id: 'n1', page: 0, kind: 'note', x: 400, y: 760, text: 'コメント本文', color: [1, 0.9, 0.2], author: 'テスト' },
        { id: 'r1', page: 1, kind: 'shape', shape: 'rect', rect: { x: 50, y: 50, w: 100, h: 60 }, stroke: [1, 0, 0], fill: [1, 1, 0.6], width: 2, opacity: 1 },
        { id: 'e1', page: 1, kind: 'shape', shape: 'ellipse', rect: { x: 200, y: 50, w: 100, h: 60 }, stroke: [0, 0, 1], fill: null, width: 2, opacity: 1 },
        { id: 'a1', page: 1, kind: 'shape', shape: 'arrow', rect: { x: 50, y: 300, w: 200, h: 100 }, stroke: [0, 0.5, 0], fill: null, width: 3, opacity: 1 },
        { id: 'k1', page: 1, kind: 'ink', paths: [[[100, 500], [120, 520], [150, 510]]], color: [0, 0, 0], width: 2, opacity: 1 },
      ],
      fonts,
      (id) => (id === 'jp' ? jpFont : helv),
    );
    fonts.finalize();
    const bytes = await doc.save();
    save('overlays.pdf', bytes);
    qpdfCheck(new URL('overlays.pdf', OUT));
    const text = await pdfjsText(bytes);
    assert.match(flat(text[0]), /追加したテキストAdded/);
    const a0 = await pdfjsAnnots(bytes, 1);
    assert.deepEqual(a0.map((a: { subtype: string }) => a.subtype).sort(), ['Highlight', 'StrikeOut', 'Text', 'Underline']);
    const note = a0.find((a: { subtype: string }) => a.subtype === 'Text');
    assert.equal(note.contentsObj.str, 'コメント本文');
    assert.equal(note.titleObj.str, 'テスト');
    const a1 = await pdfjsAnnots(bytes, 2);
    assert.deepEqual(a1.map((a: { subtype: string }) => a.subtype).sort(), ['Circle', 'Ink', 'Line', 'Square']);

    // edit & delete existing annotations
    const d2 = await load(bytes);
    assert.ok(setAnnotationContents(d2, 0, note.id, '変更後のコメント'));
    const hl = a0.find((a: { subtype: string }) => a.subtype === 'Highlight');
    assert.ok(deleteAnnotation(d2, 0, hl.id));
    const b2 = await d2.save();
    const a2 = await pdfjsAnnots(b2, 1);
    assert.equal(a2.length, 3);
    assert.equal(a2.find((a: { subtype: string }) => a.subtype === 'Text').contentsObj.str, '変更後のコメント');
  });

  test('text with characters missing from a standard font is rejected', async () => {
    const doc = await load(FX('basic.pdf'));
    const fonts = new FontSession(doc);
    await assert.rejects(
      applyOverlays(doc, [{ id: 't', page: 0, kind: 'text', rect: { x: 0, y: 0, w: 100, h: 50 }, text: '日本語', fontId: 'x', size: 12, color: [0, 0, 0], align: 'left', lineHeight: 1.2 }], fonts, () => helv),
      /表示できない文字/,
    );
  });

  test('overlays on a rotated page are written upright', async () => {
    const doc = await load(FX('rotated.pdf'));
    const fonts = new FontSession(doc);
    await applyOverlays(doc, [{ id: 't', page: 0, kind: 'text', rect: { x: 100, y: 100, w: 300, h: 200 }, text: 'Upright text', fontId: 'x', size: 20, color: [0, 0, 0], align: 'left', lineHeight: 1.2 }], fonts, () => helv);
    fonts.finalize();
    const b = await doc.save();
    save('rotated-overlay.pdf', b);
    assert.match((await pdfjsText(b))[0], /Upright text/);
  });
});

describe('existing text editing', () => {
  test('direct edit of a standard (WinAnsi) font', async () => {
    const doc = await load(FX('basic.pdf'));
    const runs = listTextRuns(doc, 0);
    const r = runs.find((x) => x.text === 'Chapter 1')!;
    assert.ok(r, 'run found: ' + runs.map((x) => x.text).join('|'));
    assert.ok(r.directPossible);
    assert.ok(Math.abs(r.size - 28) < 0.01);
    const fonts = new FontSession(doc);
    const res = await editTextRun(doc, 0, r.id, 'Kapitel 1 (edited)', { color: [1, 0, 0] }, fonts);
    fonts.finalize();
    assert.equal(res.method, 'direct');
    const b = await doc.save();
    save('edit-direct.pdf', b);
    const t = (await pdfjsText(b))[0];
    assert.match(t, /Kapitel 1 \(edited\)/);
    assert.doesNotMatch(t, /Chapter 1/);
    assert.match(t, /This is page 1/); // other text untouched
  });

  test('delete text keeps following text', async () => {
    const doc = await load(FX('basic.pdf'));
    const r = listTextRuns(doc, 0).find((x) => x.text.startsWith('This is page'))!;
    const fonts = new FontSession(doc);
    await editTextRun(doc, 0, r.id, '', {}, fonts);
    const t = (await pdfjsText(await doc.save()))[0];
    assert.doesNotMatch(t, /This is page/);
    assert.match(t, /torinoko1/);
  });

  test('Japanese subset font: direct when glyphs exist, replace otherwise', async () => {
    const src = FX('jp.pdf');
    const doc = await load(src);
    const runs = listTextRuns(doc, 0);
    const target = runs.find((x) => x.text.includes('テスト'));
    assert.ok(target, 'runs: ' + runs.map((r) => r.text).join(' | '));
    assert.ok(target!.directPossible, target!.reason);
    // rearrange characters that already exist in the subset
    const swapped = target!.text.replace('テスト', 'ストテ');
    let fonts = new FontSession(doc);
    let res = await editTextRun(doc, 0, target!.id, swapped, {}, fonts);
    fonts.finalize();
    assert.equal(res.method, 'direct');
    let b = await doc.save();
    assert.match(flat((await pdfjsText(b))[0]), new RegExp(flat(swapped)));

    // characters not in the subset → replacement method with another font
    const d2 = await load(b);
    const t2 = listTextRuns(d2, 0).find((x) => x.text.includes('ストテ'))!;
    fonts = new FontSession(d2);
    await assert.rejects(editTextRun(d2, 0, t2.id, '猫と犬', {}, fonts), /置き換え用のフォント/);
    res = await editTextRun(d2, 0, t2.id, '猫と犬の文書', { replacementFont: jpFont }, fonts);
    fonts.finalize();
    assert.equal(res.method, 'replace');
    b = await d2.save();
    save('edit-replace-jp.pdf', b);
    qpdfCheck(new URL('edit-replace-jp.pdf', OUT));
    const t = flat((await pdfjsText(b))[0]);
    assert.match(t, /猫と犬の文書/);
    assert.doesNotMatch(t, /ストテ/);
    assert.match(t, /株式会社サンプル/);
  });

  test('content stream lexer handles strings, arrays, inline images and comments', () => {
    const src = 'BT /F1 12 Tf (a\\(b\\)c) Tj [(x) -20 <4142>] TJ ET % comment\nBI /W 1 /H 1 /CS /G /BPC 8 ID \x00\xff EI q 1 0 0 1 0 0 cm Q';
    const o = parseContent(src);
    assert.deepEqual(
      o.map((x) => x.op),
      ['BT', 'Tf', 'Tj', 'TJ', 'ET', 'BI', 'q', 'cm', 'Q'],
    );
    assert.equal((o[2].args[0] as { v: string }).v, 'a(b)c');
  });
});

describe('outline', () => {
  test('write / read roundtrip with nesting', async () => {
    const doc = await load(FX('basic.pdf'));
    const parent = newOutlineNode('第1章', 0);
    parent.children = [newOutlineNode('1.1 節', 1), newOutlineNode('1.2 節', 2)];
    writeOutline(doc, [parent, newOutlineNode('付録', 4)]);
    const b = await doc.save();
    const back = readOutline(await load(b));
    assert.equal(back.length, 2);
    assert.equal(back[0].title, '第1章');
    assert.equal(back[0].children[1].page, 2);
    assert.equal(back[1].page, 4);
    writeOutline(doc, []);
    assert.equal(readOutline(await load(await doc.save())).length, 0);
  });
});

describe('OCR text layer', () => {
  test('tesseract words → invisible searchable text', async () => {
    const png = readFileSync(new URL('../fixtures/scan.png', import.meta.url));
    const doc = await PDFDocument.create();
    const img = await doc.embedPng(png);
    const page = doc.addPage([595.28, 841.89]);
    page.drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
    const tsv = execFileSync('tesseract', [new URL('../fixtures/scan.png', import.meta.url).pathname, '-', '-l', 'jpn+eng', 'tsv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const words = tsv
      .split('\n')
      .slice(1)
      .map((l) => l.split('\t'))
      .filter((c) => c.length >= 12 && c[0] === '5' && c[11].trim() && Number(c[10]) > 20)
      .map((c) => {
        const [x, y, w, h] = [c[6], c[7], c[8], c[9]].map(Number);
        const sx = 595.28 / 1654;
        const sy = 841.89 / 2339;
        return { text: c[11], x: x * sx, y: 841.89 - (y + h) * sy, w: w * sx, h: h * sy };
      });
    assert.ok(words.length > 3, 'tesseract produced words');
    const font = createGlyphlessFont(doc);
    addOcrTextLayer(doc, 0, words, font);
    const b = await doc.save();
    save('ocr.pdf', b);
    qpdfCheck(new URL('ocr.pdf', OUT));
    const t = flat((await pdfjsText(b))[0]);
    assert.match(t, /OCR/);
    assert.match(t, /12345/);
    assert.match(t, /スキャン/);
  });
});

describe('office conversion', () => {
  test('docx → pdf', async () => {
    const r = await docxToPdf(FX('doc.docx'), jpFont);
    save('docx.pdf', r.bytes);
    qpdfCheck(new URL('docx.pdf', OUT));
    const t = flat((await pdfjsText(r.bytes)).join(''));
    for (const s of ['見出しテスト', '本文の段落です', '太字', '項目その一', 'りんご', '120']) assert.ok(t.includes(s), `missing ${s} in ${t}`);
  });
  test('xlsx → pdf', async () => {
    const r = await xlsxToPdf(FX('sheet.xlsx'), jpFont);
    save('xlsx.pdf', r.bytes);
    const t = flat((await pdfjsText(r.bytes)).join(''));
    for (const s of ['品名', 'みかん', '45.5', '合計']) assert.ok(t.includes(s), `missing ${s} in ${t}`);
  });
  test('invalid office files are rejected with a message', async () => {
    await assert.rejects(docxToPdf(new Uint8Array([1, 2, 3]), jpFont), /docx/);
    await assert.rejects(xlsxToPdf(FX('basic.pdf'), jpFont), /xlsx/);
  });
  test('xml parser handles entities, cdata and attributes', () => {
    const x = parseXml('<?xml version="1.0"?><a x="1 &amp; 2"><b>t&lt;1&#x3042;</b><![CDATA[<raw>]]><c/></a>');
    const a = descendants(x, 'a')[0];
    assert.equal(a.attrs.x, '1 & 2');
    assert.equal(descendants(x, 'b')[0].text, 't<1あ');
    assert.equal(a.text, '<raw>');
  });
});

describe('abnormal input', () => {
  test('pdf-lib rejects not-a-pdf and empty', async () => {
    await assert.rejects(load(FX('not-a-pdf.pdf')));
    await assert.rejects(load(FX('empty.pdf')));
  });
  test('pdf.js recovers truncated/corrupted files or fails cleanly', async () => {
    for (const n of ['truncated.pdf', 'corrupted.pdf']) {
      try {
        const t = await pdfjsText(FX(n));
        assert.ok(Array.isArray(t));
      } catch (e) {
        assert.ok(e instanceof Error);
      }
    }
  });
  test('large page count document', async () => {
    const t0 = Date.now();
    const doc = await load(FX('many-pages.pdf'));
    assert.equal(doc.getPageCount(), 1200);
    ops.rotatePages(doc, [0, 599, 1199], 90);
    ops.deletePages(doc, [5]);
    const b = await doc.save();
    assert.ok(Date.now() - t0 < 20000);
    assert.equal((await load(b)).getPageCount(), 1199);
  });
});

describe('qpdf integration (same arguments as the Rust side)', () => {
  const run = (args: string[]) => spawnSync('qpdf', ['@-'], { input: args.join('\n') + '\n', encoding: 'utf8' });
  test('encrypt with spaces/japanese in passwords, then decrypt', () => {
    const inp = new URL('../fixtures/basic.pdf', import.meta.url).pathname;
    const enc = new URL('enc.pdf', OUT).pathname;
    const dec = new URL('dec.pdf', OUT).pathname;
    let r = run(['--encrypt', 'pass word', 'オーナー', '256', '--print=low', '--modify=none', '--', inp, enc]);
    assert.notEqual(r.status, 2, r.stderr);
    r = spawnSync('qpdf', ['--is-encrypted', enc]);
    assert.equal(r.status, 0);
    r = run(['--password=pass word', '--show-encryption', enc]);
    assert.match(r.stdout, /Supplied password is user password/);
    assert.match(r.stdout, /modify document assembly: not allowed|modify anything: not allowed/);
    r = run(['--password=オーナー', '--show-encryption', enc]);
    assert.match(r.stdout, /Supplied password is owner password/);
    // qpdf exits 0 here but reports the wrong password; the Rust side checks this message
    r = run(['--password=wrong', '--show-encryption', enc]);
    assert.match((r.stdout + r.stderr).toLowerCase(), /incorrect password supplied/);
    r = run(['--password=wrong', '--decrypt', enc, dec]);
    assert.equal(r.status, 2);
    r = run(['--password=pass word', '--decrypt', enc, dec]);
    assert.notEqual(r.status, 2, r.stderr);
    assert.notEqual(spawnSync('qpdf', ['--is-encrypted', dec]).status, 0);
  });
  test('owner-only restricted file opens without password but reports restrictions', () => {
    const f = new URL('../fixtures/restricted.pdf', import.meta.url).pathname;
    const r = run(['--password=', '--show-encryption', f]);
    assert.match(r.stdout, /Supplied password is user password/);
    assert.match(r.stdout, /: not allowed/);
  });
  test('compression flags are accepted', () => {
    const inp = new URL('../fixtures/many-pages.pdf', import.meta.url).pathname;
    const out = new URL('compressed.pdf', OUT).pathname;
    const r = run(['--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9', inp, out]);
    assert.notEqual(r.status, 2, r.stderr);
  });
  test('pdf.js opens encrypted file with password', async () => {
    const t = await pdfjsText(FX('encrypted-user.pdf'), 'user123');
    assert.match(t[0], /Chapter 1/);
  });
});
