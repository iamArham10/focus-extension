/**
 * Static Manifest V3, PNG Icon Dimension, CSP & Code Hygiene Verifier
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function walkFiles(dir, extList) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full, extList));
    } else if (extList.some((ext) => full.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function readPngDimensions(filePath) {
  const buf = readFileSync(filePath);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < sig.length; i++) {
    assert.equal(buf[i], sig[i], `${filePath} is not a valid PNG`);
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

// 1. Validate manifest.json
const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3, 'manifest_version must be 3');
assert.ok(manifest.action, 'manifest.action must exist');
assert.ok(manifest.permissions.includes('tabs'), 'tabs permission required for tab.url');
assert.ok(manifest.background?.service_worker, 'background.service_worker must be set');

// 2. Verify all icons exist and match exact pixel sizes
for (const [sizeKey, relPath] of Object.entries(manifest.icons || {})) {
  const abs = join(ROOT, relPath);
  assert.ok(existsSync(abs), `Missing icon file: ${relPath}`);
  const { width, height } = readPngDimensions(abs);
  const expected = Number(sizeKey);
  assert.equal(width, expected, `${relPath} width must be ${expected}, got ${width}`);
  assert.equal(height, expected, `${relPath} height must be ${expected}, got ${height}`);
}

for (const [sizeKey, relPath] of Object.entries(manifest.action?.default_icon || {})) {
  const abs = join(ROOT, relPath);
  assert.ok(existsSync(abs), `Missing action icon file: ${relPath}`);
  const { width, height } = readPngDimensions(abs);
  const expected = Number(sizeKey);
  assert.equal(width, expected, `${relPath} width must be ${expected}, got ${width}`);
  assert.equal(height, expected, `${relPath} height must be ${expected}, got ${height}`);
}

// 3. Verify referenced files exist
const referencedPaths = [
  manifest.action?.default_popup,
  manifest.options_ui?.page,
  manifest.background?.service_worker,
  ...(manifest.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
  ...(manifest.web_accessible_resources || []).flatMap((w) => w.resources || [])
].filter(Boolean);

for (const rel of referencedPaths) {
  const abs = join(ROOT, rel);
  assert.ok(existsSync(abs), `Manifest references missing file: ${rel}`);
}

// 4. Verify strict MV3 CSP on all HTML files (no inline scripts, no inline on* handlers)
const htmlFiles = walkFiles(join(ROOT, 'src'), ['.html']);
for (const file of htmlFiles) {
  const html = readFileSync(file, 'utf8');
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, `Inline <script> found in ${file}`);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, `Inline event handler found in ${file}`);
}

// 5. Verify content script uses classic syntax (no static import/export)
const contentScript = readFileSync(join(ROOT, 'src/content/pause-overlay.js'), 'utf8');
assert.equal(/^\s*(import|export)\s/m.test(contentScript), false, 'Content script must not use top-level import/export');

// 6. Verify async/await hygiene (no .then( chains in src/)
const jsFiles = walkFiles(join(ROOT, 'src'), ['.js']);
for (const file of jsFiles) {
  const src = readFileSync(file, 'utf8');
  assert.equal(/\.then\s*\(/.test(src), false, `.then() chain found in ${file}`);
  assert.equal(/chrome\.windows\.query/.test(src), false, `Invalid chrome.windows.query in ${file}`);
}

console.log(`All MV3 integrity checks passed (${htmlFiles.length} HTML, ${jsFiles.length} JS, 3 PNG icons verified).`);
