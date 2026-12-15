// Downloads third-party runtime assets that are not stored in the repository:
//   - qpdf (Windows build, Apache-2.0)            -> src-tauri/resources/qpdf/
//   - Tesseract "tessdata_fast" jpn/eng (Apache-2.0) -> vendor/tessdata/
//   - BIZ UDPGothic / BIZ UDPMincho (SIL OFL 1.1)  -> vendor/fonts/
// Every file is checked against scripts/asset-hashes.json. Unknown hashes are recorded on the
// first run ("trust on first use") and must be reviewed/committed by a maintainer.
// Usage: node scripts/fetch-assets.mjs [--force]

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');
const hashFile = join(root, 'scripts/asset-hashes.json');
const hashes = existsSync(hashFile) ? JSON.parse(readFileSync(hashFile, 'utf8')) : {};
let hashesChanged = false;

const QPDF_VERSION = '11.9.1';
const ASSETS = [
  { id: 'qpdf', url: `https://github.com/qpdf/qpdf/releases/download/v${QPDF_VERSION}/qpdf-${QPDF_VERSION}-msvc64.zip`, kind: 'qpdf' },
  { id: 'tess-jpn', url: 'https://github.com/tesseract-ocr/tessdata_fast/raw/4.1.0/jpn.traineddata', out: 'vendor/tessdata/jpn.traineddata' },
  { id: 'tess-eng', url: 'https://github.com/tesseract-ocr/tessdata_fast/raw/4.1.0/eng.traineddata', out: 'vendor/tessdata/eng.traineddata' },
  { id: 'tess-license', url: 'https://github.com/tesseract-ocr/tessdata_fast/raw/4.1.0/LICENSE', out: 'vendor/tessdata/LICENSE' },
  { id: 'font-gothic', url: 'https://github.com/google/fonts/raw/main/ofl/bizudpgothic/BIZUDPGothic-Regular.ttf', out: 'vendor/fonts/BIZUDPGothic-Regular.ttf' },
  { id: 'font-gothic-ofl', url: 'https://github.com/google/fonts/raw/main/ofl/bizudpgothic/OFL.txt', out: 'vendor/fonts/OFL-BIZUDPGothic.txt' },
  { id: 'font-mincho', url: 'https://github.com/google/fonts/raw/main/ofl/bizudpmincho/BIZUDPMincho-Regular.ttf', out: 'vendor/fonts/BIZUDPMincho-Regular.ttf' },
  { id: 'font-mincho-ofl', url: 'https://github.com/google/fonts/raw/main/ofl/bizudpmincho/OFL.txt', out: 'vendor/fonts/OFL-BIZUDPMincho.txt' },
];

async function download(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download failed ${res.status}: ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

function verify(id, data) {
  const h = createHash('sha256').update(data).digest('hex');
  if (hashes[id] && hashes[id] !== h) throw new Error(`SHA-256 mismatch for ${id}\n expected ${hashes[id]}\n got      ${h}`);
  if (!hashes[id]) {
    hashes[id] = h;
    hashesChanged = true;
    console.warn(`[fetch-assets] recorded new hash for ${id}: ${h} (review and commit scripts/asset-hashes.json)`);
  }
}

function write(rel, data) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
}

for (const a of ASSETS) {
  if (a.kind === 'qpdf') {
    const marker = join(root, 'src-tauri/resources/qpdf/bin/qpdf.exe');
    if (existsSync(marker) && !force) {
      console.log('[fetch-assets] qpdf already present');
      continue;
    }
    console.log('[fetch-assets] downloading qpdf', QPDF_VERSION);
    const data = await download(a.url);
    verify(a.id, data);
    const zip = await JSZip.loadAsync(data);
    const exe = Object.keys(zip.files).find((n) => /(^|\/)bin\/qpdf\.exe$/i.test(n));
    if (!exe) throw new Error('qpdf.exe not found in archive');
    const prefix = exe.slice(0, exe.length - 'bin/qpdf.exe'.length);
    let n = 0;
    for (const [name, f] of Object.entries(zip.files)) {
      if (f.dir || !name.startsWith(prefix)) continue;
      const rel = name.slice(prefix.length);
      if (/^bin\/[^/]+\.(exe|dll)$/i.test(rel)) {
        write('src-tauri/resources/qpdf/' + rel, await f.async('uint8array'));
        n++;
      } else if (/(LICENSE|NOTICE|Artistic|COPYING)[^/]*$/i.test(rel)) {
        write('src-tauri/resources/qpdf/licenses/' + rel.split('/').pop(), await f.async('uint8array'));
      }
    }
    console.log(`[fetch-assets] qpdf: ${n} files extracted`);
    continue;
  }
  if (existsSync(join(root, a.out)) && !force) {
    console.log('[fetch-assets] exists:', a.out);
    continue;
  }
  console.log('[fetch-assets] downloading', a.url);
  const data = await download(a.url);
  verify(a.id, data);
  write(a.out, data);
}

write(
  'vendor/fonts/fonts.json',
  JSON.stringify(
    [
      { file: 'BIZUDPGothic-Regular.ttf', label: 'BIZ UDPゴシック（同梱）', family: 'BIZ UDPGothic' },
      { file: 'BIZUDPMincho-Regular.ttf', label: 'BIZ UDP明朝（同梱）', family: 'BIZ UDPMincho' },
    ],
    null,
    2,
  ),
);
if (hashesChanged) writeFileSync(hashFile, JSON.stringify(hashes, null, 2) + '\n');
console.log('[fetch-assets] done');
