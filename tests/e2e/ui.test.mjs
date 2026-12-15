// UI tests in Chromium (browser mode: native/Tauri features are not available here).
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import assert from 'node:assert/strict';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, PDFName } from 'pdf-lib';

const root = new URL('../../dist/', import.meta.url).pathname;
const fx = (n) => new URL('../fixtures/' + n, import.meta.url).pathname;
const shots = new URL('../../docs/screenshots/', import.meta.url).pathname;
mkdirSync(shots, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = join(root, p);
  if (!f.startsWith(root) || !existsSync(f)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': types[extname(f)] ?? 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(8765);

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log('✔', name);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, error: String(e?.message ?? e).slice(0, 400) });
    console.log('✖', name, '\n   ', String(e?.message ?? e).slice(0, 400));
  }
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, locale: 'ja-JP', acceptDownloads: true });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

async function openFile(name) {
  await page.locator('.statusbar').click({ position: { x: 5, y: 5 } });
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+o')]);
  await fc.setFiles(fx(name));
}
const toastText = async () => (await page.locator('.toast').allTextContents()).join('\n');
async function waitCanvas() {
  await page.waitForFunction(() => {
    const c = document.querySelector('.page canvas');
    return c && c.width > 10;
  }, null, { timeout: 15000 });
  await page.waitForTimeout(400);
}
async function pdfText(bytes) {
  const d = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const out = [];
  for (let i = 1; i <= d.numPages; i++) out.push((await (await d.getPage(i)).getTextContent()).items.map((x) => x.str).join(''));
  return out;
}
async function firstPage() {
  await page.locator('.statusbar').click({ position: { x: 5, y: 5 } });
  await page.getByLabel('最初のページ').click();
  await page.waitForTimeout(400);
  const p = page.locator('.page[data-page="1"]');
  await p.scrollIntoViewIfNeeded();
  return p.boundingBox();
}
async function downloadSave() {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  return readFileSync(await dl.path());
}

await page.goto('http://localhost:8765/');

await step('起動・空の状態の表示', async () => {
  await page.waitForSelector('.empty');
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await page.screenshot({ path: shots + 'start-light.png' });
});

await step('PDF読み込み・表示', async () => {
  await openFile('basic.pdf');
  await waitCanvas();
  assert.equal(await page.locator('.tab').count(), 1);
  assert.match(await page.locator('.statusbar').innerText(), /\/ 5/);
});

await step('ページ移動（次へ・最後・入力）', async () => {
  await page.getByLabel('最後のページ').click();
  await page.waitForTimeout(300);
  assert.equal(await page.getByLabel('ページ番号').inputValue(), '5');
  await page.getByLabel('ページ番号').fill('2');
  await page.getByLabel('ページ番号').press('Enter');
  await page.waitForTimeout(400);
  assert.equal(await page.getByLabel('ページ番号').inputValue(), '2');
});

await step('拡大・縮小・100%・ページ全体', async () => {
  const w0 = await page.locator('.page').first().evaluate((e) => e.getBoundingClientRect().width);
  await page.getByLabel('拡大', { exact: true }).click();
  await page.waitForTimeout(200);
  const w1 = await page.locator('.page').first().evaluate((e) => e.getBoundingClientRect().width);
  assert.ok(w1 > w0 * 1.1, `zoom in ${w0}→${w1}`);
  await page.keyboard.press('Control+0');
  await page.waitForTimeout(200);
  const w2 = await page.locator('.page').first().evaluate((e) => e.getBoundingClientRect().width);
  assert.ok(Math.abs(w2 - 595) < 3, 'Ctrl+0 → 100%: ' + w2);
  await page.getByLabel('ページ全体を表示').click();
  await page.waitForTimeout(300);
  const h = await page.locator('.page').first().evaluate((e) => e.getBoundingClientRect().height);
  const vh = await page.locator('.viewer').evaluate((e) => e.clientHeight);
  assert.ok(h <= vh, 'fit page');
  await page.getByLabel('ページ幅に合わせる').click();
  await page.waitForTimeout(300);
});

await step('見開き表示', async () => {
  await page.getByLabel('見開き表示').click();
  await page.waitForTimeout(400);
  const tops = await page.locator('.page').evaluateAll((els) => els.slice(0, 2).map((e) => Math.round(e.getBoundingClientRect().top)));
  assert.equal(tops[0], tops[1]);
  await page.getByLabel('見開き表示').click();
});

await step('文字検索とハイライト', async () => {
  await page.keyboard.press('Control+f');
  await page.getByLabel('検索語').fill('TORINOKO3');
  await page.getByLabel('検索語').press('Enter');
  await page.waitForSelector('.hit');
  assert.match(await page.locator('.side-body').innerText(), /1 \/ 1 件/);
  await page.getByLabel('検索語').fill('page');
  await page.locator('.side-body').getByRole('button', { name: '検索', exact: true }).click();
  await page.waitForTimeout(500);
  assert.match(await page.locator('.side-body').innerText(), /\/ 5 件/);
  await page.screenshot({ path: shots + 'search.png' });
});

await step('サムネイル表示', async () => {
  await page.getByRole('tab', { name: 'ページ' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.thumb canvas')].filter((c) => c.width > 10).length >= 3, null, { timeout: 10000 });
});

await step('テキスト追加・保存・再読み込みで確認', async () => {
  const box = await firstPage();
  await page.getByLabel('テキスト追加 (T)').click();
  await page.mouse.click(box.x + 80, box.y + 300);
  await page.keyboard.type('Added by UI test');
  await page.mouse.click(box.x + 400, box.y + 600); // blur
  await page.getByLabel('選択 (V)').click();
  const bytes = await downloadSave();
  const t = await pdfText(bytes);
  assert.match(t[0], /Added by UI test/);
  writeFileSync(new URL('../out/ui-saved.pdf', import.meta.url), bytes);
});

await step('ハイライト・四角形・フリーハンド・コメント', async () => {
  const box = await firstPage();
  const z = box.width / 595;
  await page.getByLabel('ハイライト').click();
  await page.mouse.move(box.x + 55 * z, box.y + (842 - 712) * z);
  await page.mouse.down();
  await page.mouse.move(box.x + 300 * z, box.y + (842 - 698) * z, { steps: 5 });
  await page.mouse.up();
  await page.getByLabel('四角形').click();
  await page.mouse.move(box.x + 300, box.y + 400);
  await page.mouse.down();
  await page.mouse.move(box.x + 420, box.y + 480, { steps: 4 });
  await page.mouse.up();
  await page.getByLabel('フリーハンド').click();
  await page.mouse.move(box.x + 100, box.y + 500);
  await page.mouse.down();
  for (let i = 0; i < 10; i++) await page.mouse.move(box.x + 100 + i * 10, box.y + 500 + (i % 2) * 15);
  await page.mouse.up();
  await page.getByLabel('コメント').click();
  await page.mouse.click(box.x + 500, box.y + 120);
  await page.locator('.props textarea').first().fill('UIテストのコメント');
  assert.ok((await page.locator('.ov').count()) >= 4);
  await page.screenshot({ path: shots + 'annotations.png' });
  const bytes = await downloadSave();
  const d = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const ann = await (await d.getPage(1)).getAnnotations();
  const kinds = ann.map((a) => a.subtype).sort();
  assert.deepEqual(kinds, ['Highlight', 'Ink', 'Square', 'Text']);
  assert.equal(ann.find((a) => a.subtype === 'Text').contentsObj.str, 'UIテストのコメント');
});

await step('元に戻す・やり直し', async () => {
  await page.locator('.statusbar').click({ position: { x: 5, y: 5 } }); // leave text fields (Ctrl+Z there is the field's own undo)
  const n0 = await page.locator('.ov').count();
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.ov').count(), n0 - 1);
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.ov').count(), n0);
});

await step('選択項目の移動と削除', async () => {
  await page.getByLabel('選択 (V)').click();
  const ov = page.locator('.ov[data-kind="shape"]').first();
  const b = await ov.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + 8);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 60, b.y + 48, { steps: 4 });
  await page.mouse.up();
  const b2 = await ov.boundingBox();
  assert.ok(Math.abs(b2.x - b.x - 60) < 3, 'moved');
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('.ov[data-kind="shape"]').count(), 0);
});

await step('既存テキストの編集（直接方式）', async () => {
  await firstPage();
  await page.getByLabel('既存テキストの編集 (E)').click();
  await page.waitForSelector('.page[data-page="1"] .run-box');
  const run = page.locator('.page[data-page="1"] .run-box').first();
  await run.dispatchEvent('pointerdown');
  await page.waitForSelector('[role=dialog]');
  await page.locator('[role=dialog] input[type=text]').first().fill('Chapter One');
  await page.getByRole('button', { name: '適用' }).click();
  await page.waitForTimeout(800);
  assert.match(await toastText(), /直接書き換えました/);
  const bytes = await downloadSave();
  const t = await pdfText(bytes);
  assert.match(t[0], /Chapter One/);
  assert.doesNotMatch(t[0], /Chapter 1/);
  await page.getByLabel('選択 (V)').click();
});

await step('ページ回転・削除・複製・空白追加', async () => {
  await page.getByRole('tab', { name: 'ページ' }).click();
  await page.locator('.thumb').nth(1).click();
  await page.getByTitle('選択ページを複製').click();
  await page.waitForTimeout(600);
  assert.match(await page.locator('.statusbar').innerText(), /\/ 6/);
  await page.getByTitle('空白ページを追加').click();
  await page.waitForTimeout(600);
  assert.match(await page.locator('.statusbar').innerText(), /\/ 7/);
  await page.locator('.thumb').nth(0).click();
  await page.getByTitle('選択ページを右に回転').click();
  await page.waitForTimeout(600);
  await page.locator('.thumb').nth(6).click();
  await page.getByTitle('選択ページを削除').click();
  await page.getByRole('button', { name: '削除', exact: true }).click();
  await page.waitForTimeout(600);
  assert.match(await page.locator('.statusbar').innerText(), /\/ 6/);
  const bytes = await downloadSave();
  const d = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  assert.equal(d.numPages, 6);
  assert.equal((await d.getPage(1)).rotate, 90);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(600);
  assert.match(await page.locator('.statusbar').innerText(), /\/ 7/);
});

await step('しおりの追加・名前変更・削除', async () => {
  await page.getByRole('tab', { name: 'しおり' }).click();
  await page.getByRole('button', { name: '＋ 追加' }).click();
  await page.waitForTimeout(600);
  await page.locator('.side-body .list-item').first().click();
  await page.getByRole('button', { name: '名前変更' }).click();
  await page.locator('.side-body input[type=text]').fill('テスト見出し');
  await page.getByRole('button', { name: 'OK' }).click();
  await page.waitForTimeout(600);
  assert.match(await page.locator('.side-body').innerText(), /テスト見出し/);
  await page.locator('.side-body .list-item').first().click();
  await page.getByRole('button', { name: '削除' }).click();
  await page.waitForTimeout(600);
  assert.match(await page.locator('.side-body').innerText(), /目次（しおり）がありません/);
});

await step('複数タブ・日本語PDF', async () => {
  await openFile('jp.pdf');
  await waitCanvas();
  assert.equal(await page.locator('.tab').count(), 2);
  await page.keyboard.press('Control+f');
  await page.getByLabel('検索語').fill('売上報告書');
  await page.getByLabel('検索語').press('Enter');
  await page.waitForSelector('.hit');
  await page.getByRole('tab', { name: 'ページ' }).click();
  await page.screenshot({ path: shots + 'japanese.png' });
});

await step('PDF情報ダイアログ', async () => {
  await page.keyboard.press('Control+d');
  await page.waitForSelector('[role=dialog]');
  const t = await page.locator('[role=dialog]').innerText();
  assert.match(t, /ページ数/);
  assert.match(t, /PDFバージョン/);
  await page.keyboard.press('Escape');
});

await step('テキスト抽出', async () => {
  await page.locator('.menu > button', { hasText: '変換' }).click();
  await page.getByRole('menuitem', { name: /テキストを抽出/ }).click();
  await page.waitForFunction(() => document.querySelector('[role=dialog] textarea')?.value.includes('株式会社サンプル'));
  await page.keyboard.press('Escape');
});

await step('PDFから画像へ（ダウンロード）', async () => {
  await page.locator('.menu > button', { hasText: '変換' }).click();
  await page.getByRole('menuitem', { name: /PDFから画像へ/ }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '変換して保存' }).click()]);
  const b = readFileSync(await dl.path());
  assert.equal(b[0], 0x89); // PNG
});

await step('ダークモード', async () => {
  await page.getByLabel('テーマ切替').click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.screenshot({ path: shots + 'dark.png' });
  await page.getByLabel('テーマ切替').click();
});

await step('不正なファイル（空・PDFでない・破損）', async () => {
  await openFile('empty.pdf');
  await page.waitForTimeout(500);
  assert.match(await toastText(), /空のファイル/);
  await openFile('not-a-pdf.pdf');
  await page.waitForTimeout(500);
  assert.match(await toastText(), /PDFファイルではありません/);
  const before = await page.locator('.tab').count();
  await openFile('corrupted.pdf');
  await page.waitForTimeout(1500);
  const after = await page.locator('.tab').count();
  const t = await toastText();
  assert.ok(after === before + 1 || /開けません|読み込めません/.test(t), 'corrupted either opens (recovered) or shows an error');
});

await step('パスワード付きPDF（閲覧）', async () => {
  await openFile('encrypted-user.pdf');
  await page.waitForSelector('[role=dialog] input[type=password]');
  await page.locator('[role=dialog] input[type=password]').fill('wrong');
  await page.keyboard.press('Enter');
  await page.waitForSelector('text=パスワードが違います');
  await page.locator('[role=dialog] input[type=password]').fill('user123');
  await page.keyboard.press('Enter');
  await waitCanvas();
  assert.match(await page.locator('.right').innerText(), /読み取り専用/); // browser mode: view only
});

await step('ページ数の多いPDF（1200ページ）', async () => {
  const t0 = Date.now();
  await openFile('many-pages.pdf');
  await waitCanvas();
  const ms = Date.now() - t0;
  await page.getByLabel('最後のページ').click();
  await page.waitForTimeout(800);
  assert.equal(await page.getByLabel('ページ番号').inputValue(), '1200');
  const rendered = await page.locator('.page canvas').evaluateAll((cs) => cs.filter((c) => c.width > 10).length);
  assert.ok(rendered < 20, 'only visible pages are rendered: ' + rendered);
  const mem = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  console.log(`   open ${ms}ms, rendered canvases ${rendered}, JS heap ${(mem / 1e6).toFixed(0)}MB`);
});


await step('印刷（印刷用画像の生成と印刷呼び出し）', async () => {
  await page.evaluate(() => { window.__printed = null; window.print = () => { window.__printed = document.querySelectorAll('#print-root img').length; }; });
  await page.locator('.statusbar').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+p');
  await page.waitForSelector('[role=dialog]');
  await page.locator('[role=dialog] input[type=text]').fill('1-3');
  await page.getByRole('button', { name: '印刷…' }).click();
  await page.waitForFunction(() => window.__printed !== null, null, { timeout: 30000 });
  const n = await page.evaluate(() => window.__printed);
  assert.equal(n, 3, 'pages prepared for printing: ' + n);
});

await step('大容量PDF（約120MB）の読み込み', async () => {
  const { PDFDocument } = await import('pdf-lib');
  const { randomBytes } = await import('node:crypto');
  const big = new URL('../out/big.pdf', import.meta.url).pathname;
  if (!existsSync(big)) {
    const doc = await PDFDocument.create();
    const png = readFileSync(fx('scan.png'));
    const img = await doc.embedPng(png);
    for (let i = 0; i < 60; i++) {
      const p = doc.addPage([595, 842]);
      p.drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
      // incompressible payload to reach a large file size
      const blob = doc.context.stream(randomBytes(2 * 1024 * 1024), {});
      doc.context.register(blob);
    }
    writeFileSync(big, await doc.save({ useObjectStreams: false }));
  }
  const t0 = Date.now();
  await page.locator('.statusbar').click({ position: { x: 5, y: 5 } });
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+o')]);
  await fc.setFiles(big);
  await page.waitForFunction(() => /\/ 60/.test(document.querySelector('.statusbar')?.textContent ?? ''), null, { timeout: 60000 });
  await waitCanvas();
  const mem = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  console.log(`   ${(readFileSync(big).length / 1e6).toFixed(0)}MB opened in ${Date.now() - t0}ms, JS heap ${(mem / 1e6).toFixed(0)}MB`);
});


await step('画像からPDF作成', async () => {
  await page.locator('.menu > button', { hasText: '変換' }).click();
  await page.getByRole('menuitem', { name: /画像からPDF/ }).click();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '＋ 画像を追加…' }).click()]);
  await fc.setFiles(fx('scan.png'));
  await page.waitForSelector('text=1654×2339px');
  const tabs0 = await page.locator('.tab').count();
  await page.getByRole('button', { name: '作成', exact: true }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.tab').length === n + 1, tabs0);
  await waitCanvas();
  const bytes = await downloadSave();
  const d = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  assert.equal(d.numPages, 1);
});

await step('画像の挿入（ページへの配置と保存）', async () => {
  const box = await firstPage();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByLabel('画像の挿入').click()]);
  await fc.setFiles(fx('scan.png'));
  await page.waitForTimeout(500);
  await page.mouse.click(box.x + 200, box.y + 200);
  await page.waitForSelector('.ov[data-kind="image"]');
  const bytes = await downloadSave();
  const d = await PDFDocument.load(bytes);
  const xo = d.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  assert.ok(xo && xo.keys().length >= 2, 'image xobject added');
});

await step('PDFの結合（ダウンロード）', async () => {
  await page.locator('.menu > button', { hasText: 'ページ' }).click();
  await page.getByRole('menuitem', { name: /PDFを結合/ }).click();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '＋ PDFを追加…' }).click()]);
  await fc.setFiles([fx('basic.pdf')]);
  await page.waitForSelector('text=basic.pdf');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '結合して保存' }).click()]);
  const d = await getDocument({ data: new Uint8Array(readFileSync(await dl.path())), verbosity: 0 }).promise;
  assert.equal(d.numPages, 1 + 5);
});

await step('PDFの分割（ダウンロード）', async () => {
  await openFile('basic.pdf');
  await waitCanvas();
  await page.locator('.menu > button', { hasText: 'ページ' }).click();
  await page.getByRole('menuitem', { name: /PDFを分割/ }).click();
  await page.locator('[role=dialog] input[type=number]').fill('2');
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await page.getByRole('button', { name: '分割して保存' }).click();
  await page.waitForFunction(() => /個のPDFに分割しました/.test(document.querySelector('.toasts')?.textContent ?? ''), null, { timeout: 20000 });
  await page.waitForTimeout(500);
  assert.equal(downloads.length, 3);
});

await step('ウィンドウ幅の変更（狭い画面）', async () => {
  await page.setViewportSize({ width: 760, height: 700 });
  await page.waitForTimeout(400);
  const leftVisible = await page.locator('aside.left').isVisible();
  assert.equal(leftVisible, false);
  await page.screenshot({ path: shots + 'narrow.png' });
  await page.setViewportSize({ width: 1360, height: 860 });
});

await step('長時間利用の簡易確認（タブ開閉の繰り返し）', async () => {
  const heap0 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  for (let i = 0; i < 8; i++) {
    await openFile('basic.pdf');
    await waitCanvas();
    await page.keyboard.press('Control+w');
    await page.waitForTimeout(200);
    const dlg = page.locator('[role=dialog]');
    if (await dlg.count()) await page.getByRole('button', { name: '保存しない' }).click();
  }
  const heap1 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  console.log(`   heap ${(heap0 / 1e6).toFixed(0)}MB → ${(heap1 / 1e6).toFixed(0)}MB`);
});

await step('画面の主要部分（スクリーンショット）', async () => {
  // close all and open sample for README screenshot
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await page.screenshot({ path: shots + 'main.png' });
});

await step('コンソールエラーなし', async () => {
  const relevant = consoleErrors.filter((e) => !/Failed to load resource|favicon|fonts\.json|404/.test(e));
  assert.equal(relevant.length, 0, relevant.join('\n'));
});

await browser.close();
server.close();
writeFileSync(new URL('../out/ui-results.json', import.meta.url), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\nUI tests: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
