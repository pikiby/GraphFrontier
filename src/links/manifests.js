// Project manifest parsers and subtree resolution maps:
// tsconfig.json / jsconfig.json (with extends), package.json, pyproject.toml,
// go.mod, Cargo.toml, composer.json.
import {
  getBaseName,
  getDir,
  getFileExt,
  normalizePath,
  resolveRelativePath,
  tryResolveWithExts,
  addUniqueSpec,
} from './scan-utils.js';
import {
  isAsciiAlpha,
  isAsciiDigit,
  isSpace,
  isWhitespace,
  splitLines,
  trimSpaces,
} from './scanner.js';

const MANIFEST_BASENAMES = new Set([
  'tsconfig.json',
  'jsconfig.json',
  'package.json',
  'pyproject.toml',
  'go.mod',
  'cargo.toml',
  'composer.json',
]);

function isTsOrJsConfigVariant(baseName) {
  const lower = baseName.toLowerCase();
  if (lower === 'tsconfig.json' || lower === 'jsconfig.json') return true;
  if (!lower.endsWith('.json')) return false;
  const prefixLen = lower.startsWith('tsconfig.') ? 9 : lower.startsWith('jsconfig.') ? 9 : -1;
  if (prefixLen < 0) return false;
  const mid = lower.slice(prefixLen, -5);
  if (!mid) return false;
  for (let i = 0; i < mid.length; i += 1) {
    const ch = mid[i];
    if (!isAsciiAlpha(ch) && !isAsciiDigit(ch) && ch !== '_' && ch !== '.' && ch !== '-') {
      return false;
    }
  }
  return true;
}

function isManifestFilePath(filePath) {
  const base = getBaseName(filePath).toLowerCase();
  return MANIFEST_BASENAMES.has(base) || isTsOrJsConfigVariant(base);
}

/**
 * Regex-free JSONC parser: strips // and /* *\/ comments outside double-quoted
 * strings and drops trailing commas before } or ].
 */
function parseJsonc(rawText) {
  const text = String(rawText || '');
  const len = text.length;
  const out = [];
  let inString = false;
  let lastCommaOutIdx = -1;
  let i = 0;

  while (i < len) {
    const ch = text[i];
    if (inString) {
      out.push(ch);
      if (ch === '\\' && i + 1 < len) {
        out.push(text[i + 1]);
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }

    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < len && text[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < len && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out.push('\n');
        i += 1;
      }
      if (i < len) i += 2;
      continue;
    }

    if (ch === '"') {
      inString = true;
      lastCommaOutIdx = -1;
      out.push(ch);
      i += 1;
      continue;
    }

    if (ch === ',') {
      out.push(ch);
      lastCommaOutIdx = out.length - 1;
      i += 1;
      continue;
    }

    if (!isWhitespace(ch)) {
      if ((ch === '}' || ch === ']') && lastCommaOutIdx >= 0) {
        out[lastCommaOutIdx] = ' ';
      }
      lastCommaOutIdx = -1;
    }

    out.push(ch);
    i += 1;
  }

  return JSON.parse(out.join(''));
}

function stripTomlComment(lineText) {
  let quote = '';
  for (let i = 0; i < lineText.length; i += 1) {
    const ch = lineText[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return trimSpaces(lineText.slice(0, i));
  }
  return trimSpaces(lineText);
}

function parseQuotedStringAt(str, startPos) {
  const quote = str[startPos];
  if (quote !== '"' && quote !== "'") return null;
  let i = startPos + 1;
  let value = '';
  while (i < str.length) {
    const ch = str[i];
    if (quote === '"' && ch === '\\' && i + 1 < str.length) {
      value += str[i + 1];
      i += 2;
      continue;
    }
    if (ch === quote) {
      return { value, endPos: i + 1 };
    }
    value += ch;
    i += 1;
  }
  return null;
}

function parseTomlKeyEqQuotedValue(lineText, expectedKey) {
  const eq = lineText.indexOf('=');
  if (eq <= 0) return '';
  const key = trimSpaces(lineText.slice(0, eq));
  if (key !== expectedKey) return '';
  const rest = trimSpaces(lineText.slice(eq + 1));
  const parsed = parseQuotedStringAt(rest, 0);
  return parsed ? trimSpaces(parsed.value) : '';
}

function parseTomlInlineDepPath(lineText) {
  const eq = lineText.indexOf('=');
  if (eq <= 0) return null;
  const alias = trimSpaces(lineText.slice(0, eq));
  if (!alias) return null;
  for (let i = 0; i < alias.length; i += 1) {
    const ch = alias[i];
    if (!isAsciiAlpha(ch) && !isAsciiDigit(ch) && ch !== '_' && ch !== '-') return null;
  }
  const rest = trimSpaces(lineText.slice(eq + 1));
  if (!rest.startsWith('{')) return null;
  const closeBrace = rest.indexOf('}');
  const inner = closeBrace >= 0 ? rest.slice(1, closeBrace) : rest.slice(1);
  // Find `path = '...'` or `path = "..."` inside inline table
  let pos = 0;
  while (pos < inner.length) {
    if (inner[pos] === '"' || inner[pos] === "'") {
      const skipped = parseQuotedStringAt(inner, pos);
      pos = skipped ? skipped.endPos : pos + 1;
      continue;
    }
    if (
      inner.startsWith('path', pos) &&
      (pos === 0 || !isAsciiAlpha(inner[pos - 1])) &&
      (pos + 4 >= inner.length || isSpace(inner[pos + 4]) || inner[pos + 4] === '=')
    ) {
      let k = pos + 4;
      while (k < inner.length && isSpace(inner[k])) k += 1;
      if (inner[k] === '=') {
        k += 1;
        while (k < inner.length && isSpace(inner[k])) k += 1;
        const parsed = parseQuotedStringAt(inner, k);
        if (parsed) {
          return {
            alias: alias.replaceAll('-', '_'),
            path: trimSpaces(parsed.value),
          };
        }
      }
    }
    pos += 1;
  }
  return null;
}

function stripGoModLineComment(lineText) {
  let quote = '';
  for (let i = 0; i < lineText.length; i += 1) {
    const ch = lineText[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === '`') quote = ch;
    else if (ch === '/' && lineText[i + 1] === '/') return trimSpaces(lineText.slice(0, i));
  }
  return trimSpaces(lineText);
}

function readNextNonSpaceToken(str, fromPos) {
  let i = fromPos;
  while (i < str.length && isSpace(str[i])) i += 1;
  const start = i;
  while (i < str.length && !isSpace(str[i])) i += 1;
  return { token: str.slice(start, i), nextPos: i };
}

function extractPackageJsonEntrySpecs(obj, specs, seen) {
  if (!obj || typeof obj !== 'object') return;
  for (const field of ['main', 'module', 'types', 'typings', 'browser']) {
    if (typeof obj[field] === 'string') addUniqueSpec(specs, seen, obj[field]);
  }
  if (typeof obj.bin === 'string') {
    addUniqueSpec(specs, seen, obj.bin);
  } else if (obj.bin && typeof obj.bin === 'object') {
    for (const val of Object.values(obj.bin)) {
      if (typeof val === 'string') addUniqueSpec(specs, seen, val);
    }
  }

  const walkExports = (node) => {
    if (typeof node === 'string') {
      addUniqueSpec(specs, seen, node);
    } else if (node && typeof node === 'object') {
      for (const val of Object.values(node)) walkExports(val);
    }
  };
  if (obj.exports) walkExports(obj.exports);
}

function parseManifestFile(filePath, rawText) {
  const base = getBaseName(filePath).toLowerCase();
  const ext = getFileExt(filePath);
  const text = String(rawText || '');
  const specs = [];
  const seen = new Set();

  if (base === 'go.mod') {
    let modName = '';
    for (const lineObj of splitLines(text)) {
      const line = stripGoModLineComment(lineObj.text);
      if (!line) continue;
      if (!modName && line.startsWith('module') && (line.length === 6 || isSpace(line[6]))) {
        const tok = readNextNonSpaceToken(line, 6).token;
        if (tok && !tok.startsWith('"') && !tok.startsWith("'")) {
          modName = tok;
        } else if (tok && (tok.startsWith('"') || tok.startsWith("'")) && tok.length >= 2) {
          modName = tok.slice(1, -1);
        }
      }
      const arrowIdx = line.indexOf('=>');
      if (arrowIdx >= 0) {
        const rhs = readNextNonSpaceToken(line, arrowIdx + 2).token;
        if (rhs.startsWith('./') || rhs.startsWith('../')) {
          addUniqueSpec(specs, seen, rhs);
        }
      }
    }
    return {
      manifest: modName ? { kind: 'gomod', module: modName } : null,
      specs,
    };
  }

  if (base === 'cargo.toml') {
    let section = '';
    let crateName = '';
    let libPath = '';
    const binPaths = [];
    const depPaths = [];

    for (const lineObj of splitLines(text)) {
      const line = stripTomlComment(lineObj.text);
      if (!line) continue;
      if (line.startsWith('[') && line.endsWith(']')) {
        section = trimSpaces(line.slice(1, -1)).toLowerCase();
        continue;
      }
      if (section === 'package') {
        const nameVal = parseTomlKeyEqQuotedValue(line, 'name');
        if (nameVal) crateName = nameVal.replaceAll('-', '_');
      } else if (section === 'lib') {
        const p = parseTomlKeyEqQuotedValue(line, 'path');
        if (p) {
          libPath = p;
          addUniqueSpec(specs, seen, p);
        }
      } else if (section === '[bin]') {
        const p = parseTomlKeyEqQuotedValue(line, 'path');
        if (p) {
          binPaths.push(p);
          addUniqueSpec(specs, seen, p);
        }
      } else if (section.endsWith('dependencies')) {
        const dep = parseTomlInlineDepPath(line);
        if (dep) {
          depPaths.push(dep);
          addUniqueSpec(specs, seen, `${dep.path}/Cargo.toml`);
        }
      }
    }
    return {
      manifest: { kind: 'cargo', crateName, libPath, binPaths, depPaths },
      specs,
    };
  }

  if (base === 'pyproject.toml') {
    const sourceRoots = [];
    let section = '';
    for (const lineObj of splitLines(text)) {
      const line = stripTomlComment(lineObj.text);
      if (!line) continue;
      if (line.startsWith('[') && line.endsWith(']')) {
        section = trimSpaces(line.slice(1, -1)).toLowerCase();
        continue;
      }
      if (section.includes('package-dir') || section.includes('setuptools')) {
        let pos = 0;
        while (pos < line.length) {
          if (line[pos] === '"' || line[pos] === "'") {
            const kq = parseQuotedStringAt(line, pos);
            if (!kq) break;
            let k = kq.endPos;
            while (k < line.length && isSpace(line[k])) k += 1;
            if (line[k] === ':' || line[k] === '=') {
              k += 1;
              while (k < line.length && isSpace(line[k])) k += 1;
              const vq = parseQuotedStringAt(line, k);
              if (vq) {
                if (vq.value) sourceRoots.push(vq.value);
                pos = vq.endPos;
                continue;
              }
            }
            pos = kq.endPos;
            continue;
          }
          pos += 1;
        }
      }
      const fromVal = parseTomlKeyEqQuotedValue(line, 'from');
      if (fromVal) sourceRoots.push(fromVal);
    }
    return {
      manifest: { kind: 'pyproject', sourceRoots },
      specs,
    };
  }

  if (ext === 'json') {
    try {
      const obj = parseJsonc(text);
      if (base === 'package.json' && obj && typeof obj === 'object') {
        extractPackageJsonEntrySpecs(obj, specs, seen);
        return {
          manifest: {
            kind: 'package',
            name: typeof obj.name === 'string' ? obj.name.trim() : '',
            main:
              (typeof obj.module === 'string' && obj.module) ||
              (typeof obj.main === 'string' && obj.main) ||
              (typeof obj.types === 'string' && obj.types) ||
              '',
          },
          specs,
        };
      }
      if (isTsOrJsConfigVariant(base) && obj && typeof obj === 'object') {
        let extendsSpec = '';
        if (typeof obj.extends === 'string') {
          extendsSpec = obj.extends.trim();
          addUniqueSpec(specs, seen, extendsSpec);
        } else if (Array.isArray(obj.extends)) {
          for (const item of obj.extends) {
            if (typeof item === 'string') {
              if (!extendsSpec) extendsSpec = item.trim();
              addUniqueSpec(specs, seen, item.trim());
            }
          }
        }
        if (Array.isArray(obj.references)) {
          for (const ref of obj.references) {
            if (ref && typeof ref.path === 'string') addUniqueSpec(specs, seen, ref.path);
          }
        }
        const co =
          obj.compilerOptions && typeof obj.compilerOptions === 'object' ? obj.compilerOptions : {};
        return {
          manifest: {
            kind: 'tsconfig',
            extendsSpec,
            baseUrl: typeof co.baseUrl === 'string' ? co.baseUrl : null,
            paths: co.paths && typeof co.paths === 'object' ? co.paths : null,
          },
          specs,
        };
      }
      if (base === 'composer.json' && obj && typeof obj === 'object') {
        const psr4 = {
          ...(obj.autoload?.['psr-4'] || {}),
          ...(obj['autoload-dev']?.['psr-4'] || {}),
        };
        return {
          manifest: Object.keys(psr4).length > 0 ? { kind: 'composer', psr4 } : null,
          specs,
        };
      }
    } catch {
      // Malformed JSON manifest is ignored gracefully.
    }
  }

  return { manifest: null, specs };
}

function buildProjectManifestIndex(parsedFiles, fileSet) {
  const rawTsconfigs = new Map();
  const tsconfigByDir = new Map();
  const packageByName = new Map();
  const goModByDir = new Map();
  const cargoByDir = new Map();
  const cargoByName = new Map();
  const pyprojectByDir = new Map();
  const composerByDir = new Map();

  for (const [filePath, info] of Object.entries(parsedFiles)) {
    const m = info?.manifest;
    if (!m) continue;
    const dir = getDir(filePath);
    const base = getBaseName(filePath).toLowerCase();
    if (m.kind === 'tsconfig') {
      rawTsconfigs.set(filePath, m);
      if (base === 'tsconfig.json' || (base === 'jsconfig.json' && !tsconfigByDir.has(dir))) {
        tsconfigByDir.set(dir, filePath);
      }
    } else if (m.kind === 'package' && m.name) {
      packageByName.set(m.name, { dir, main: m.main });
    } else if (m.kind === 'gomod' && m.module) {
      goModByDir.set(dir, m.module);
    } else if (m.kind === 'cargo') {
      const entry = { dir, ...m };
      cargoByDir.set(dir, entry);
      if (m.crateName) cargoByName.set(m.crateName, entry);
    } else if (m.kind === 'pyproject') {
      pyprojectByDir.set(dir, m);
    } else if (m.kind === 'composer') {
      composerByDir.set(dir, m.psr4);
    }
  }

  const resolvedTsconfigCache = new Map();
  const resolveTsconfigChain = (tsconfigPath, stack = new Set()) => {
    if (resolvedTsconfigCache.has(tsconfigPath)) return resolvedTsconfigCache.get(tsconfigPath);
    const raw = rawTsconfigs.get(tsconfigPath);
    if (!raw || stack.has(tsconfigPath)) return null;
    stack.add(tsconfigPath);
    const ownDir = getDir(tsconfigPath);

    let inherited = null;
    if (raw.extendsSpec) {
      const rel = resolveRelativePath(ownDir, raw.extendsSpec);
      const parentPath = tryResolveWithExts(rel, fileSet, ['.json'], ['.json']);
      if (parentPath && rawTsconfigs.has(parentPath)) {
        inherited = resolveTsconfigChain(parentPath, stack);
      }
    }

    const baseDir =
      raw.baseUrl !== null
        ? (normalizePath(ownDir ? `${ownDir}/${raw.baseUrl}` : raw.baseUrl) ?? ownDir)
        : (inherited?.baseDir ?? ownDir);

    const mergedPaths = { ...(inherited?.paths || {}) };
    if (raw.paths) {
      const pathsRoot =
        raw.baseUrl !== null
          ? (normalizePath(ownDir ? `${ownDir}/${raw.baseUrl}` : raw.baseUrl) ?? ownDir)
          : ownDir;
      for (const [pattern, targets] of Object.entries(raw.paths)) {
        if (!Array.isArray(targets)) continue;
        mergedPaths[pattern] = targets
          .filter((t) => typeof t === 'string')
          .map((t) => normalizePath(pathsRoot ? `${pathsRoot}/${t}` : t))
          .filter((t) => t !== null);
      }
    }

    const result = { baseDir, paths: mergedPaths };
    resolvedTsconfigCache.set(tsconfigPath, result);
    return result;
  };

  const resolvedTsconfigByDir = new Map();
  for (const [dir, tsconfigPath] of tsconfigByDir.entries()) {
    const resolved = resolveTsconfigChain(tsconfigPath);
    if (resolved) resolvedTsconfigByDir.set(dir, resolved);
  }

  return {
    tsconfigByDir: resolvedTsconfigByDir,
    packageByName,
    goModByDir,
    cargoByDir,
    cargoByName,
    pyprojectByDir,
    composerByDir,
  };
}

export { isManifestFilePath, parseJsonc, parseManifestFile, buildProjectManifestIndex };
