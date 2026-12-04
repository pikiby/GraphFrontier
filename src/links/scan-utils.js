// Shared path and lexical helpers for modular per-language link extractors.
import { hasAsciiScheme } from './scanner.js';

const IGNORED_CODE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.cache',
  'coverage',
]);

function normalizePath(rawPath) {
  const parts = String(rawPath || '')
    .replaceAll('\\', '/')
    .split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function getDir(filePath) {
  const idx = filePath.lastIndexOf('/');
  return idx >= 0 ? filePath.slice(0, idx) : '';
}

function getBaseName(filePath) {
  const idx = filePath.lastIndexOf('/');
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function getFileExt(filePath) {
  const base = getBaseName(filePath);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function hasIgnoredDir(filePath) {
  const segments = String(filePath || '')
    .replaceAll('\\', '/')
    .split('/');
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (!seg) continue;
    if (seg.startsWith('.') && seg !== '.github') return true;
    if (IGNORED_CODE_DIRS.has(seg)) return true;
  }
  return false;
}

function stripQueryAndHash(rawSpec) {
  const str = String(rawSpec || '').trim();
  const q = str.indexOf('?');
  const h = str.indexOf('#');
  let cut = str.length;
  if (q !== -1 && q < cut) cut = q;
  if (h !== -1 && h < cut) cut = h;
  return str.slice(0, cut).trim();
}

function resolveRelativePath(fromDir, rawSpec) {
  const cleaned = stripQueryAndHash(rawSpec);
  if (!cleaned) return null;
  if (hasAsciiScheme(cleaned) || cleaned.startsWith('//')) return null;
  if (cleaned.startsWith('/')) return normalizePath(cleaned.slice(1));
  return normalizePath(fromDir ? `${fromDir}/${cleaned}` : cleaned);
}

function findNearestAncestorManifest(manifestsByDir, fromDir) {
  let dir = fromDir;
  for (;;) {
    if (manifestsByDir.has(dir)) return { dir, manifest: manifestsByDir.get(dir) };
    if (!dir) break;
    dir = getDir(dir);
  }
  return null;
}

function tryResolveWithExts(candidateBase, fileSet, exts, indexExts = exts) {
  if (!candidateBase) return null;
  if (fileSet.has(candidateBase)) return candidateBase;
  for (const ext of exts) {
    const withExt = ext.startsWith('.') ? `${candidateBase}${ext}` : `${candidateBase}.${ext}`;
    if (fileSet.has(withExt)) return withExt;
  }
  const lower = candidateBase.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    const stem = candidateBase.slice(0, candidateBase.lastIndexOf('.'));
    const tsAlternates = lower.endsWith('.mjs')
      ? ['.mts', '.d.mts']
      : lower.endsWith('.cjs')
        ? ['.cts', '.d.cts']
        : ['.ts', '.tsx', '.d.ts'];
    for (const ext of tsAlternates) {
      if (fileSet.has(`${stem}${ext}`)) return `${stem}${ext}`;
    }
  }
  for (const ext of indexExts) {
    const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
    const idxPath = `${candidateBase}/index${cleanExt}`;
    if (fileSet.has(idxPath)) return idxPath;
  }
  return null;
}

function addUniqueSpec(list, seen, value) {
  const trimmed = String(value || '').trim();
  if (!trimmed || trimmed.length > 1024 || seen.has(trimmed)) return;
  seen.add(trimmed);
  list.push(trimmed);
}

export {
  IGNORED_CODE_DIRS,
  normalizePath,
  getDir,
  getBaseName,
  getFileExt,
  hasIgnoredDir,
  stripQueryAndHash,
  resolveRelativePath,
  findNearestAncestorManifest,
  tryResolveWithExts,
  addUniqueSpec,
};
