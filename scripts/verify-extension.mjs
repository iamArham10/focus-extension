/**
 * Checks the manifest, icons, page security rules, and that everything the code refers to exists.
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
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
assert.ok(manifest.permissions.includes('tabs'), 'tabs permission needed to notice a tab leaving for a chrome:// page');
assert.ok(manifest.minimum_chrome_version, 'minimum_chrome_version must be set');
assert.ok(manifest.background?.service_worker, 'background.service_worker must be set');

// 2. Verify all icons exist and match exact pixel sizes
const iconFiles = new Set();
for (const icons of [manifest.icons, manifest.action.default_icon]) {
  for (const size of [16, 48, 128]) {
    const relPath = icons?.[size];
    assert.ok(relPath, `Missing ${size}px icon in the manifest`);
    const abs = join(ROOT, relPath);
    assert.ok(existsSync(abs), `Missing icon file: ${relPath}`);
    const { width, height } = readPngDimensions(abs);
    assert.deepEqual([width, height], [size, size], `${relPath} must be ${size}x${size}`);
    iconFiles.add(relPath);
  }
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

// 6. Verify that every file a page, stylesheet or module asks for exists
const jsFiles = walkFiles(join(ROOT, 'src'), ['.js']);
const cssFiles = walkFiles(join(ROOT, 'src'), ['.css']);
const REFERENCES = {
  '.html': /<(?:script|link|img)\b[^>]*?\b(?:src|href)="([^"]+)"/g,
  '.css': /url\(['"]?([^'")]+)['"]?\)/g,
  '.js': /^(?:import|export)\b[^;]*?from '([^']+)'/gm
};
for (const file of [...htmlFiles, ...cssFiles, ...jsFiles]) {
  const source = readFileSync(file, 'utf8');
  for (const [, ref] of source.matchAll(REFERENCES[extname(file)])) {
    if (/^(data|https?):/.test(ref)) continue;
    assert.ok(existsSync(join(dirname(file), ref)), `${file} uses a missing file: ${ref}`);
  }
}

// 7. Verify that every element a page's script looks up by id is in the page
for (const file of htmlFiles) {
  const html = readFileSync(file, 'utf8');
  const script = file.replace(/\.html$/, '.js');
  assert.ok(existsSync(script), `${file} has no script beside it`);
  const ids = [...readFileSync(script, 'utf8').matchAll(/getElementById\('([^']+)'\)/g)].map(([, id]) => id);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `${script} looks up #${id}, which isn't in the page`);
}

console.log(`Checks passed: ${htmlFiles.length} pages, ${cssFiles.length} stylesheets, ${jsFiles.length} scripts, ${iconFiles.size} icons.`);
