// Collects license information of all npm packages that end up in the application
// (production dependencies and their transitive dependencies) and writes:
//   dist/licenses/npm-third-party.txt   full license texts (bundled with the app)
//   dist/licenses/npm-licenses.json     machine readable summary
// Packages without an identifiable license make the script fail (exit code 1).
// Usage: node scripts/gen-licenses.mjs [--out dir]

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const out = outArg > 0 ? resolve(process.argv[outArg + 1]) : join(root, 'dist/licenses');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// packages that are only used at build time or only on Node.js and are therefore not shipped
const NOT_SHIPPED = new Set(['@tauri-apps/cli', 'node-fetch', 'opencollective-postinstall', 'whatwg-url', 'tr46', 'webidl-conversions', 'encoding', '@napi-rs/canvas']);

const seen = new Map();
function findPkgDir(name, fromDir) {
  try {
    const req = createRequire(join(fromDir, 'package.json'));
    return dirname(req.resolve(name + '/package.json'));
  } catch {
    // packages with "exports" that hide package.json
    let d = fromDir;
    while (true) {
      const c = join(d, 'node_modules', name);
      if (existsSync(join(c, 'package.json'))) return c;
      const up = dirname(d);
      if (up === d) return null;
      d = up;
    }
  }
}

function walk(name, fromDir, optional = false) {
  if (NOT_SHIPPED.has(name)) return;
  const dir = findPkgDir(name, fromDir);
  if (!dir) {
    if (!optional) console.warn('[licenses] not installed:', name);
    return;
  }
  const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const key = `${p.name}@${p.version}`;
  if (seen.has(key)) return;
  const licFile = readdirSync(dir).find((f) => /^(licen[sc]e|copying|notice)(\.|$)/i.test(f));
  const license = typeof p.license === 'string' ? p.license : p.license?.type ?? (Array.isArray(p.licenses) ? p.licenses.map((l) => l.type).join(' OR ') : null);
  seen.set(key, { name: p.name, version: p.version, license, repository: typeof p.repository === 'string' ? p.repository : p.repository?.url, text: licFile ? readFileSync(join(dir, licFile), 'utf8') : null });
  for (const d of Object.keys(p.dependencies ?? {})) walk(d, dir);
  for (const d of Object.keys(p.optionalDependencies ?? {})) walk(d, dir, true);
}

for (const d of Object.keys(pkg.dependencies ?? {})) walk(d, root);

const list = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
const problems = list.filter((l) => !l.license);
const copyleft = list.filter((l) => /GPL|AGPL|LGPL|SSPL|EUPL|MPL/i.test(l.license ?? '') && !/MIT|Apache|BSD/i.test(l.license ?? ''));
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'npm-licenses.json'), JSON.stringify(list.map(({ text, ...r }) => ({ ...r, hasLicenseText: !!text })), null, 2));
let txt = 'Third-party software included in Torinoko PDF (npm packages)\n' + '='.repeat(70) + '\n\n';
for (const l of list) {
  txt += `${l.name} ${l.version}\nLicense: ${l.license}\n${l.repository ? 'Source: ' + l.repository + '\n' : ''}\n${l.text ?? '(license text not included in the package; see the license identifier above)'}\n\n${'-'.repeat(70)}\n\n`;
}
writeFileSync(join(out, 'npm-third-party.txt'), txt);
// license files of downloaded assets
for (const [src, dst] of [
  ['vendor/fonts/OFL-BIZUDPGothic.txt', 'OFL-BIZUDPGothic.txt'],
  ['vendor/fonts/OFL-BIZUDPMincho.txt', 'OFL-BIZUDPMincho.txt'],
  ['vendor/tessdata/LICENSE', 'tessdata-LICENSE.txt'],
]) {
  if (existsSync(join(root, src))) copyFileSync(join(root, src), join(out, dst));
}
console.log(`[licenses] ${list.length} packages`);
for (const l of list) console.log(`  ${l.name}@${l.version}  ${l.license}${l.text ? '' : '  (no license file)'}`);
if (copyleft.length) console.warn('[licenses] review copyleft licenses:', copyleft.map((c) => `${c.name} (${c.license})`).join(', '));
if (problems.length) {
  console.error('[licenses] packages without license information:', problems.map((p) => p.name).join(', '));
  process.exit(1);
}
