// Builds the frontend into ./dist with esbuild and copies runtime assets
// (pdf.js worker/cmaps/fonts/wasm, tesseract.js worker/core/language data, bundled fonts).
// Usage: node scripts/build.mjs [--dev] [--watch] [--test-shims]
// --test-shims replaces Tauri/tesseract imports with stubs (browser UI tests only; never for releases).
import * as esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const args = new Set(process.argv.slice(2));
const dev = args.has('--dev');
const out = join(root, 'dist');
const alias = process.env.TORINOKO_TEST_SHIMS || args.has('--test-shims')
  ? {
      '@tauri-apps/api/core': join(root, 'tests/shims/tauri-core.ts'),
      '@tauri-apps/plugin-dialog': join(root, 'tests/shims/tauri-dialog.ts'),
      '@tauri-apps/api/webview': join(root, 'tests/shims/tauri-webview.ts'),
      '@tauri-apps/api/window': join(root, 'tests/shims/tauri-window.ts'),
      'tesseract.js': join(root, 'tests/shims/tesseract.ts'),
    }
  : {};

function pkgDir(name) {
  return dirname(require.resolve(name + '/package.json'));
}

function copyAssets() {
  mkdirSync(out, { recursive: true });
  cpSync(join(root, 'public'), out, { recursive: true });
  // pdf.js
  const pdfjs = pkgDir('pdfjs-dist');
  const pd = join(out, 'pdfjs');
  mkdirSync(pd, { recursive: true });
  cpSync(join(pdfjs, 'build/pdf.worker.min.mjs'), join(pd, 'pdf.worker.min.mjs'));
  cpSync(join(pdfjs, 'cmaps'), join(pd, 'cmaps'), { recursive: true });
  cpSync(join(pdfjs, 'standard_fonts'), join(pd, 'standard_fonts'), { recursive: true });
  if (existsSync(join(pdfjs, 'iccs'))) cpSync(join(pdfjs, 'iccs'), join(pd, 'iccs'), { recursive: true });
  if (existsSync(join(pdfjs, 'wasm'))) {
    mkdirSync(join(pd, 'wasm'), { recursive: true });
    for (const f of readdirSync(join(pdfjs, 'wasm'))) {
      if (f.startsWith('quickjs')) continue; // PDF JavaScript is never executed
      cpSync(join(pdfjs, 'wasm', f), join(pd, 'wasm', f));
    }
  }
  // tesseract.js (optional in test builds)
  const td = join(out, 'tesseract');
  try {
    const tj = pkgDir('tesseract.js');
    const core = pkgDir('tesseract.js-core');
    mkdirSync(join(td, 'core'), { recursive: true });
    cpSync(join(tj, 'dist/worker.min.js'), join(td, 'worker.min.js'));
    for (const f of readdirSync(core)) if (/^tesseract-core.*\.(js|wasm)$/.test(f)) cpSync(join(core, f), join(td, 'core', f));
  } catch {
    console.warn('[build] tesseract.js not installed - OCR assets skipped');
  }
  const lang = join(root, 'vendor/tessdata');
  if (existsSync(lang)) cpSync(lang, join(td, 'lang'), { recursive: true });
  else console.warn('[build] vendor/tessdata missing - run "npm run fetch-assets" for OCR language data');
  const fonts = join(root, 'vendor/fonts');
  if (existsSync(fonts)) cpSync(fonts, join(out, 'fonts'), { recursive: true });
  else console.warn('[build] vendor/fonts missing - bundled Japanese fonts skipped (Windows fonts are still used)');
}

const options = {
  entryPoints: [join(root, 'src/main.tsx')],
  bundle: true,
  outdir: out,
  entryNames: 'main',
  format: 'esm',
  target: ['es2022', 'chrome110'],
  jsx: 'automatic',
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  legalComments: 'linked',
  alias,
  define: { 'process.env.NODE_ENV': dev ? '"development"' : '"production"' },
  logLevel: 'info',
  loader: { '.png': 'file', '.svg': 'file' },
};

if (!args.has('--no-clean')) rmSync(out, { recursive: true, force: true });
copyAssets();
if (args.has('--watch')) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  const { port } = await ctx.serve({ servedir: out, port: 5173, host: '127.0.0.1' });
  console.log(`dev server: http://127.0.0.1:${port}`);
} else {
  await esbuild.build(options);
  writeFileSync(join(out, 'BUILD_INFO.txt'), `Torinoko PDF frontend build\n${new Date().toISOString()}\n`);
  // collect third-party license texts into dist/licenses (fails on unknown licenses)
  if (!alias['tesseract.js']) {
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync(process.execPath, [join(root, 'scripts/gen-licenses.mjs')], { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
}
