/*
 * Site Shelf — zero-dependency syntax, manifest, and architecture guardrails.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'tests', 'scripts']);

const ALLOW_STORAGE_SET = new Set(['overlay/background.js']);
const ALLOW_TABS_CREATE = new Set(['overlay/background.js']);
const ALLOW_INNER_HTML = new Set(['overlay/overlay.js']);

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function collectJsFiles(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const errors = [];

// 1. Manifest sanity checks
const manifestPath = path.join(ROOT, 'manifest.json');
let manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (err) {
  errors.push('manifest.json: invalid JSON (' + err.message + ')');
}

if (manifest) {
  if (manifest.manifest_version !== 3) {
    errors.push('manifest.json: manifest_version must be 3');
  }
  const sw = manifest.background && manifest.background.service_worker;
  if (!sw) {
    errors.push('manifest.json: missing background.service_worker');
  } else if (!fs.existsSync(path.join(ROOT, sw))) {
    errors.push('manifest.json: service_worker file not found: ' + sw);
  }
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  if (!perms.includes('scripting')) {
    errors.push('manifest.json: missing required "scripting" permission');
  }
  if (perms.includes('tabs')) {
    errors.push('manifest.json: broad "tabs" permission should not be requested');
  }
  const minChrome = parseInt(manifest.minimum_chrome_version || '0', 10);
  if (minChrome < 116) {
    errors.push('manifest.json: minimum_chrome_version must be >= 116 for runtime.getContexts');
  }
  if (!manifest.commands || !manifest.commands['toggle-shelf']) {
    errors.push('manifest.json: missing "toggle-shelf" command');
  }
  const war = Array.isArray(manifest.web_accessible_resources) ? manifest.web_accessible_resources : [];
  const hasFaviconWar = war.some((entry) => Array.isArray(entry.resources) && entry.resources.includes('_favicon/*'));
  if (!hasFaviconWar) {
    errors.push('manifest.json: missing web_accessible_resources entry for "_favicon/*" (required for overlay icons)');
  }
}

// 2. JS syntax check + single-writer / security guardrails
const jsFiles = collectJsFiles(ROOT, []);
for (const file of jsFiles) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const raw = fs.readFileSync(file, 'utf8');

  try {
    new vm.Script(raw, { filename: rel });
  } catch (err) {
    errors.push(rel + ': syntax error: ' + err.message);
    continue;
  }

  const code = stripComments(raw);

  if (!ALLOW_STORAGE_SET.has(rel) && /chrome\.storage\.local\.set\b/.test(code)) {
    errors.push(rel + ': direct chrome.storage.local.set forbidden outside overlay/background.js');
  }
  if (!ALLOW_TABS_CREATE.has(rel) && /chrome\.tabs\.create\b/.test(code)) {
    errors.push(rel + ': direct chrome.tabs.create forbidden outside overlay/background.js');
  }
  if (!ALLOW_INNER_HTML.has(rel) && /\.innerHTML\s*=/.test(code)) {
    errors.push(rel + ': innerHTML assignment forbidden outside allowlisted static template mount');
  }
}

// 3. Manager perf regression checks
const managerHtml = fs.readFileSync(path.join(ROOT, 'manager.html'), 'utf8');
if (managerHtml.includes('liquid-glass.js')) {
  errors.push('manager.html: must not load heavy liquid-glass.js displacement engine');
}
if (managerHtml.includes('optics-waves') || managerHtml.includes('aurora-blob')) {
  errors.push('manager.html: must not include removed heavy animated backdrop layers');
}

if (errors.length > 0) {
  console.error('Lint failed (' + errors.length + ' issue' + (errors.length === 1 ? '' : 's') + '):');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}

console.log('Lint passed (' + jsFiles.length + ' JS files + manifest.json checked).');
