// Modular pure-JS static link indexer & manifest-aware resolver.
// Orchestrates per-language modules without symbol guessing or artificial link kinds.
import { getBaseName, getDir, getFileExt, hasIgnoredDir } from './scan-utils.js';
import { isManifestFilePath, parseManifestFile, buildProjectManifestIndex } from './manifests.js';
import { JS_EXTENSIONS, parseJavaScriptFamily, resolveJsSpec } from './languages/javascript.js';
import {
  PYTHON_EXTENSIONS,
  parsePython,
  resolvePythonSpec,
  resolvePythonFromSpec,
} from './languages/python.js';
import { GO_EXTENSIONS, parseGo, resolveGoSpec } from './languages/go.js';
import { RUST_EXTENSIONS, parseRust, resolveRustSpec } from './languages/rust.js';
import { CPP_EXTENSIONS, parseCpp, resolveCppSpec } from './languages/c-cpp.js';
import { JVM_EXTENSIONS, parseJvm, resolveJvmSpec } from './languages/jvm.js';
import { CSHARP_EXTENSIONS, parseCSharp, resolveCSharpSpec } from './languages/csharp.js';
import { PHP_EXTENSIONS, parsePhp, resolvePhpSpec } from './languages/php.js';
import { RUBY_EXTENSIONS, parseRuby, resolveRubySpec } from './languages/ruby.js';
import {
  HTML_EXTENSIONS,
  STYLE_EXTENSIONS,
  parseWebFile,
  resolveStyleSpec,
  resolveHtmlOrAssetSpec,
} from './languages/web.js';
import { SHELL_EXTENSIONS, parseShell, resolveShellSpec } from './languages/shell.js';
import { SQL_EXTENSIONS, parseSql, resolveSqlSpec } from './languages/sql.js';
import { CONFIG_EXTENSIONS, parseConfigFile, resolveConfigSpec } from './languages/configs.js';
import {
  TEXT_EXTENSIONS,
  parseDocumentFile,
  buildDocumentFileIndex,
  resolveDocumentLink,
} from './languages/documents.js';

const CODE_LINK_VERSION = 4;
const MAX_CODE_FILE_BYTES = 512 * 1024;

const CODE_LINK_EXTENSIONS = new Set([
  ...JS_EXTENSIONS,
  ...PYTHON_EXTENSIONS,
  ...GO_EXTENSIONS,
  ...RUST_EXTENSIONS,
  ...CPP_EXTENSIONS,
  ...JVM_EXTENSIONS,
  ...CSHARP_EXTENSIONS,
  ...PHP_EXTENSIONS,
  ...RUBY_EXTENSIONS,
  ...HTML_EXTENSIONS,
  ...STYLE_EXTENSIONS,
  ...SHELL_EXTENSIONS,
  ...SQL_EXTENSIONS,
  ...CONFIG_EXTENSIONS,
  ...TEXT_EXTENSIONS,
]);

function emptyCodeLinksState() {
  return { version: CODE_LINK_VERSION, files: {}, edges: [] };
}

function readCachedFileStamp(entry) {
  if (typeof entry === 'string') {
    const colon = entry.indexOf(':');
    if (colon <= 0 || colon >= entry.length - 1) return null;
    const mtimeText = entry.slice(0, colon);
    const sizeText = entry.slice(colon + 1);
    if (!mtimeText || !sizeText) return null;
    const mtime = Number(mtimeText);
    const size = Number(sizeText);
    if (!Number.isFinite(mtime) || !Number.isFinite(size)) return null;
    return { mtime, size };
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const mtime = Number(entry.mtime);
  const size = Number(entry.size);
  if (!Number.isFinite(mtime) || !Number.isFinite(size)) return null;
  return { mtime, size };
}

function packParsedCodeFileEntry(mtime, size, parsed) {
  const specs = Array.isArray(parsed?.specs)
    ? parsed.specs.filter((s) => typeof s === 'string' && s.length <= 1024)
    : [];
  const ns = typeof parsed?.ns === 'string' && parsed.ns ? parsed.ns : '';
  const manifest =
    parsed?.manifest && typeof parsed.manifest === 'object' && !Array.isArray(parsed.manifest)
      ? parsed.manifest
      : null;
  if (specs.length === 0 && !ns && !manifest) {
    return `${mtime}:${size}`;
  }
  const entry = { mtime, size, specs };
  if (ns) entry.ns = ns;
  if (manifest) entry.manifest = manifest;
  return entry;
}

function normalizeCodeLinksState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyCodeLinksState();
  if (raw.version !== CODE_LINK_VERSION) return emptyCodeLinksState();
  const files = {};
  if (raw.files && typeof raw.files === 'object' && !Array.isArray(raw.files)) {
    for (const [filePath, meta] of Object.entries(raw.files)) {
      if (!filePath || filePath.length > 4096) continue;
      const stamp = readCachedFileStamp(meta);
      if (!stamp) continue;
      files[filePath] = packParsedCodeFileEntry(
        stamp.mtime,
        stamp.size,
        typeof meta === 'string' ? null : meta
      );
    }
  }
  const edges = [];
  if (Array.isArray(raw.edges)) {
    const seen = new Set();
    for (const item of raw.edges) {
      if (!item || typeof item !== 'object') continue;
      const source = typeof item.source === 'string' ? item.source.trim() : '';
      const target = typeof item.target === 'string' ? item.target.trim() : '';
      if (!source || !target || source === target) continue;
      const key = `${source}\u0000${target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ source, target });
    }
  }
  return { version: CODE_LINK_VERSION, files, edges };
}

function isCodeLinkableExtension(ext) {
  let clean = String(ext || '')
    .trim()
    .toLowerCase();
  while (clean.startsWith('.')) clean = clean.slice(1);
  return CODE_LINK_EXTENSIONS.has(clean);
}

function isCodeLinkCandidatePath(filePath, sizeBytes = 0) {
  if (typeof filePath !== 'string' || !filePath || filePath.length > 4096) return false;
  if (sizeBytes > MAX_CODE_FILE_BYTES) return false;
  if (hasIgnoredDir(filePath)) return false;
  if (isManifestFilePath(filePath)) return true;
  const ext = getFileExt(filePath);
  return CODE_LINK_EXTENSIONS.has(ext);
}

function parseCodeFile(filePath, rawText) {
  const text = String(rawText || '');
  const ext = getFileExt(filePath);
  const base = getBaseName(filePath).toLowerCase();

  if (base === 'go.mod' || base === 'cargo.toml' || base === 'pyproject.toml') {
    const { manifest, specs } = parseManifestFile(filePath, text);
    return manifest
      ? { specs: specs.map((s) => `cfg:${s}`), manifest }
      : { specs: specs.map((s) => `cfg:${s}`) };
  }
  if (JS_EXTENSIONS.has(ext)) return parseJavaScriptFamily(filePath, text, ext);
  if (PYTHON_EXTENSIONS.has(ext)) return parsePython(filePath, text);
  if (GO_EXTENSIONS.has(ext)) return parseGo(filePath, text);
  if (RUST_EXTENSIONS.has(ext)) return parseRust(filePath, text);
  if (CPP_EXTENSIONS.has(ext)) return parseCpp(filePath, text);
  if (JVM_EXTENSIONS.has(ext)) return parseJvm(filePath, text);
  if (CSHARP_EXTENSIONS.has(ext)) return parseCSharp(filePath, text, ext);
  if (PHP_EXTENSIONS.has(ext)) return parsePhp(filePath, text);
  if (RUBY_EXTENSIONS.has(ext)) return parseRuby(filePath, text);
  if (HTML_EXTENSIONS.has(ext) || STYLE_EXTENSIONS.has(ext))
    return parseWebFile(filePath, text, ext);
  if (SHELL_EXTENSIONS.has(ext)) return parseShell(filePath, text);
  if (SQL_EXTENSIONS.has(ext)) return parseSql(filePath, text);
  if (CONFIG_EXTENSIONS.has(ext)) return parseConfigFile(filePath, text, ext);
  if (TEXT_EXTENSIONS.has(ext)) return parseDocumentFile(filePath, text, ext);

  return { specs: [] };
}

function resolveCodeEdges(parsedFiles, workspacePaths = null) {
  const allPaths = Array.isArray(workspacePaths)
    ? workspacePaths.filter((p) => typeof p === 'string' && !hasIgnoredDir(p))
    : Object.keys(parsedFiles);
  const fileSet = new Set(allPaths);
  for (const p of Object.keys(parsedFiles)) {
    if (!hasIgnoredDir(p)) fileSet.add(p);
  }

  const filesByDir = new Map();
  const filesBySuffix = new Map();
  const jvmByPkg = new Map();
  const csByNs = new Map();
  const phpByNs = new Map();

  for (const p of fileSet) {
    const dir = getDir(p);
    if (!filesByDir.has(dir)) filesByDir.set(dir, []);
    filesByDir.get(dir).push(p);

    const parts = p.split('/');
    for (let i = Math.max(0, parts.length - 3); i < parts.length; i += 1) {
      const suffix = parts.slice(i).join('/');
      if (!filesBySuffix.has(suffix)) filesBySuffix.set(suffix, []);
      filesBySuffix.get(suffix).push(p);
    }
  }

  for (const [p, info] of Object.entries(parsedFiles)) {
    if (!info?.ns) continue;
    if (info.ns.startsWith('jvm:')) {
      const pkg = info.ns.slice(4);
      if (!jvmByPkg.has(pkg)) jvmByPkg.set(pkg, []);
      jvmByPkg.get(pkg).push(p);
    } else if (info.ns.startsWith('cs:')) {
      const ns = info.ns.slice(3);
      if (!csByNs.has(ns)) csByNs.set(ns, []);
      csByNs.get(ns).push(p);
    } else if (info.ns.startsWith('php:')) {
      const ns = info.ns.slice(4);
      if (!phpByNs.has(ns)) phpByNs.set(ns, []);
      phpByNs.get(ns).push(p);
    }
  }

  const manifests = buildProjectManifestIndex(parsedFiles, fileSet);
  const docIndex = buildDocumentFileIndex([...fileSet]);
  const edges = [];
  const edgeSeen = new Set();

  const addEdge = (source, target) => {
    if (!source || !target || source === target) return;
    const key = `${source}\u0000${target}`;
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    edges.push({ source, target });
  };

  for (const [sourcePath, info] of Object.entries(parsedFiles)) {
    for (const rawSpec of info?.specs || []) {
      const colon = rawSpec.indexOf(':');
      if (colon < 0) continue;
      const prefix = rawSpec.slice(0, colon);
      const payload = rawSpec.slice(colon + 1);
      let targets = [];

      if (prefix === 'js') {
        targets = resolveJsSpec(payload, sourcePath, fileSet, manifests);
      } else if (prefix === 'py') {
        targets = resolvePythonSpec(payload, sourcePath, fileSet, manifests);
      } else if (prefix === 'pyfrom') {
        targets = resolvePythonFromSpec(payload, sourcePath, fileSet, manifests);
      } else if (prefix === 'go') {
        targets = resolveGoSpec(payload, sourcePath, filesByDir, manifests);
      } else if (prefix === 'rsmod' || prefix === 'rsuse' || prefix === 'rspath') {
        targets = resolveRustSpec(prefix, payload, sourcePath, fileSet, manifests);
      } else if (prefix === 'cpp') {
        targets = resolveCppSpec(payload, sourcePath, fileSet, filesBySuffix);
      } else if (prefix === 'jvm') {
        targets = resolveJvmSpec(payload, sourcePath, jvmByPkg);
      } else if (prefix === 'cs' || prefix === 'csproj') {
        targets = resolveCSharpSpec(prefix, payload, sourcePath, fileSet, csByNs);
      } else if (prefix === 'phpuse' || prefix === 'phpreq') {
        targets = resolvePhpSpec(prefix, payload, sourcePath, fileSet, manifests, phpByNs);
      } else if (prefix === 'rb' || prefix === 'rbrel') {
        targets = resolveRubySpec(prefix, payload, sourcePath, fileSet);
      } else if (prefix === 'css') {
        targets = resolveStyleSpec(payload, sourcePath, fileSet);
      } else if (prefix === 'html' || prefix === 'asset') {
        targets = resolveHtmlOrAssetSpec(payload, sourcePath, fileSet);
      } else if (prefix === 'sh') {
        targets = resolveShellSpec(payload, sourcePath, fileSet);
      } else if (prefix === 'sql') {
        targets = resolveSqlSpec(payload, sourcePath, fileSet);
      } else if (prefix === 'cfg') {
        targets = resolveConfigSpec(payload, sourcePath, fileSet);
      } else if (prefix === 'docwiki' || prefix === 'doclink' || prefix === 'docpath') {
        const kind = prefix === 'docwiki' ? 'wiki' : prefix === 'doclink' ? 'mdlink' : 'relpath';
        const outcome = resolveDocumentLink(payload, sourcePath, docIndex, kind);
        if (outcome?.resolved) targets = [outcome.resolved];
      }

      for (const targetPath of targets) {
        addEdge(sourcePath, targetPath);
      }
    }
  }

  edges.sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
  return edges;
}

function summarizeCodeLinks(state) {
  const safe = state && typeof state === 'object' ? state : emptyCodeLinksState();
  const indexedFiles = Object.keys(safe.files || {}).length;
  const totalEdges = Array.isArray(safe.edges) ? safe.edges.length : 0;
  return {
    version: CODE_LINK_VERSION,
    indexedFiles,
    totalEdges,
  };
}

export {
  CODE_LINK_VERSION,
  CODE_LINK_EXTENSIONS,
  emptyCodeLinksState,
  normalizeCodeLinksState,
  readCachedFileStamp,
  packParsedCodeFileEntry,
  isManifestFilePath,
  isCodeLinkableExtension,
  isCodeLinkCandidatePath,
  parseCodeFile,
  resolveCodeEdges,
  summarizeCodeLinks,
  buildDocumentFileIndex,
  resolveDocumentLink,
};
