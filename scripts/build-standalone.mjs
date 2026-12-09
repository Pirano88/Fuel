#!/usr/bin/env node
/**
 * Builds a single self-contained HTML file (dist/fuel-calculator-standalone.html)
 * with all CSS, inline SVG icons, JS modules, and data/prices.json embedded.
 * Works offline directly from disk (file://) or inside any sandboxed preview pane.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'dist');
const OUT_FILE = path.join(OUT_DIR, 'fuel-calculator-standalone.html');

const MODULE_ORDER = [
  'js/constants.js',
  'js/calc.js',
  'js/storage.js',
  'js/api.js',
  'js/icons.js',
  'js/app.js'
];

function stripModuleSyntax(code) {
  return code
    // Remove multi-line or single-line relative ES imports
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    // Convert `export async function`, `export function`, `export const`, `export let` to local declarations
    .replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
}

export async function buildStandaloneHtml() {
  const [htmlRaw, cssRaw, pricesRaw, iconSvgRaw] = await Promise.all([
    fs.readFile(path.join(ROOT, 'index.html'), 'utf8'),
    fs.readFile(path.join(ROOT, 'styles.css'), 'utf8'),
    fs.readFile(path.join(ROOT, 'data/prices.json'), 'utf8'),
    fs.readFile(path.join(ROOT, 'icons/icon.svg'), 'utf8')
  ]);

  const moduleChunks = await Promise.all(
    MODULE_ORDER.map(async (rel) => {
      const src = await fs.readFile(path.join(ROOT, rel), 'utf8');
      return `// === ${rel} ===\n${stripModuleSyntax(src)}`;
    })
  );

  // Patch fetchBundledPrices so standalone file uses embedded snapshot when fetch('data/prices.json') is unavailable
  const embeddedPricesBlock = `const __EMBEDDED_PRICES__ = ${pricesRaw.trim()};\n`;

  const bundledJs = [
    '(function () {',
    "'use strict';",
    embeddedPricesBlock,
    ...moduleChunks.map((chunk) =>
      chunk.replace(
        "const res = await fetchImpl('data/prices.json', { cache: 'no-cache' });\n    if (!res.ok) return null;\n    const data = await res.json();",
        "let data = null;\n    if (typeof location !== 'undefined' && /^https?:/.test(location.protocol)) {\n      try {\n        const res = await fetchImpl('data/prices.json', { cache: 'no-cache' });\n        if (res.ok) data = await res.json();\n      } catch {}\n    }\n    if (!data) data = __EMBEDDED_PRICES__;"
      ).replace(
        "if (!('serviceWorker' in navigator)) return;",
        "if (!('serviceWorker' in navigator) || !/^https?:/.test(window.location.protocol)) return;"
      )
    ),
    '})();'
  ].join('\n\n');

  const inlineFavicon = `data:image/svg+xml,${encodeURIComponent(iconSvgRaw.trim())}`;

  let standalone = htmlRaw
    .replace('<link rel="manifest" href="manifest.webmanifest">', '')
    .replace('<link rel="icon" href="icons/icon.svg" type="image/svg+xml">', `<link rel="icon" href="${inlineFavicon}" type="image/svg+xml">`)
    .replace('<link rel="apple-touch-icon" href="icons/icon-192.png">', '')
    .replace(/<link rel="stylesheet" href="styles\.css(?:\?[^"]*)?">/, `<style>\n${cssRaw}\n</style>`)
    .replace(/<script type="module" src="js\/app\.js(?:\?[^"]*)?"><\/script>/, `<script>\n${bundledJs}\n</script>`);

  return standalone;
}

async function main() {
  const html = await buildStandaloneHtml();
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(OUT_FILE, html, 'utf8');
  console.log(`Built standalone HTML (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB): ${OUT_FILE}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
