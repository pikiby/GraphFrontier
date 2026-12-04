// Python (.py, .pyi) link extractor & resolver built on scanCodeTokens.
import {
  addUniqueSpec,
  findNearestAncestorManifest,
  getDir,
  normalizePath,
} from '../scan-utils.js';
import { isIdentStart, scanCodeTokens } from '../scanner.js';

const PYTHON_EXTENSIONS = new Set(['py', 'pyi']);

const PROFILE_PYTHON = {
  lineComments: ['#'],
  backslashLineContinuation: true,
  pythonPrefixes: true,
  strings: ['"""', "'''", '"', "'"],
};

function isSimplePythonIdent(str) {
  if (!str || !isIdentStart(str[0])) return false;
  return true;
}

function collectPythonStatements(tokens) {
  const stmts = [];
  let cur = [];
  let delimDepth = 0;

  for (const tok of tokens) {
    if (
      delimDepth === 0 &&
      ((tok.atLineStart && cur.length > 0) || (tok.type === 'punct' && tok.value === ';'))
    ) {
      if (cur.length > 0) {
        stmts.push(cur);
        cur = [];
      }
      if (tok.type === 'punct' && tok.value === ';') continue;
    }

    if (tok.type === 'punct') {
      if (tok.value === '(' || tok.value === '[' || tok.value === '{') delimDepth += 1;
      else if (tok.value === ')' || tok.value === ']' || tok.value === '}') {
        delimDepth = Math.max(0, delimDepth - 1);
      }
    }
    cur.push(tok);
  }
  if (cur.length > 0) stmts.push(cur);
  return stmts;
}

function parsePython(filePath, rawText) {
  const tokens = scanCodeTokens(rawText, PROFILE_PYTHON);
  const stmts = collectPythonStatements(tokens);
  const specs = [];
  const seen = new Set();

  for (const stmt of stmts) {
    const first = stmt[0];
    if (!first || first.type !== 'ident') continue;

    if (first.value === 'from') {
      let idx = 1;
      let mod = '';
      while (idx < stmt.length) {
        const t = stmt[idx];
        if (t.type === 'ident' && t.value === 'import') break;
        if ((t.type === 'punct' && t.value === '.') || t.type === 'ident') {
          mod += t.value;
          idx += 1;
          continue;
        }
        mod = '';
        break;
      }
      if (!mod || stmt[idx]?.type !== 'ident' || stmt[idx].value !== 'import') continue;
      idx += 1;

      const items = [[]];
      for (; idx < stmt.length; idx += 1) {
        const t = stmt[idx];
        if (t.type === 'punct' && (t.value === '(' || t.value === ')')) continue;
        if (t.type === 'punct' && t.value === ',') {
          items.push([]);
          continue;
        }
        items[items.length - 1].push(t);
      }

      const subNames = [];
      for (const piece of items) {
        if (piece.length === 0) continue;
        const head = piece[0];
        if (head.type === 'punct' && head.value === '*') {
          addUniqueSpec(specs, seen, `py:${mod}`);
        } else if (head.type === 'ident' && isSimplePythonIdent(head.value)) {
          subNames.push(head.value);
        }
      }
      if (subNames.length > 0) {
        for (const name of subNames) {
          addUniqueSpec(specs, seen, `pyfrom:${mod}:${name}`);
        }
      } else {
        addUniqueSpec(specs, seen, `py:${mod}`);
      }
      continue;
    }

    if (first.value === 'import') {
      const items = [[]];
      for (let idx = 1; idx < stmt.length; idx += 1) {
        const t = stmt[idx];
        if (t.type === 'punct' && t.value === ',') {
          items.push([]);
          continue;
        }
        items[items.length - 1].push(t);
      }
      for (const piece of items) {
        let mod = '';
        for (const t of piece) {
          if (t.type === 'ident' && t.value === 'as') break;
          if ((t.type === 'punct' && t.value === '.') || t.type === 'ident') {
            mod += t.value;
          } else {
            mod = '';
            break;
          }
        }
        if (mod) addUniqueSpec(specs, seen, `py:${mod}`);
      }
    }
  }

  return { specs };
}

function tryPythonModuleAtRoot(rootDir, dottedModule, fileSet) {
  const rel = dottedModule.replaceAll('.', '/');
  const base = normalizePath(rootDir ? `${rootDir}/${rel}` : rel);
  if (!base) return null;
  for (const candidate of [
    `${base}.py`,
    `${base}.pyi`,
    `${base}/__init__.py`,
    `${base}/__init__.pyi`,
  ]) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function resolvePythonSpec(modSpec, fromPath, fileSet, manifests) {
  const fromDir = getDir(fromPath);

  if (modSpec.startsWith('.')) {
    let dotCount = 0;
    while (dotCount < modSpec.length && modSpec[dotCount] === '.') dotCount += 1;
    if (dotCount === 0) return [];
    const upCount = dotCount - 1;
    const rest = modSpec.slice(dotCount).replaceAll('.', '/');
    let baseDir = fromDir;
    for (let i = 0; i < upCount; i += 1) {
      if (!baseDir) return [];
      baseDir = getDir(baseDir);
    }
    const targetBase = rest ? normalizePath(baseDir ? `${baseDir}/${rest}` : rest) : baseDir;
    if (targetBase === null) return [];
    for (const candidate of [
      targetBase ? `${targetBase}.py` : null,
      targetBase ? `${targetBase}.pyi` : null,
      targetBase ? `${targetBase}/__init__.py` : '__init__.py',
      targetBase ? `${targetBase}/__init__.pyi` : '__init__.pyi',
    ]) {
      if (candidate && fileSet.has(candidate)) return [candidate];
    }
    return [];
  }

  // Try ancestor roots: current folder, package root (highest consecutive __init__.py parent),
  // nearest pyproject.toml roots, and repository root.
  const searchRoots = [];
  const addRoot = (r) => {
    if (r !== null && r !== undefined && !searchRoots.includes(r)) searchRoots.push(r);
  };

  addRoot(fromDir);

  let pkgTop = fromDir;
  while (
    pkgTop &&
    (fileSet.has(`${pkgTop}/__init__.py`) || fileSet.has(`${pkgTop}/__init__.pyi`))
  ) {
    pkgTop = getDir(pkgTop);
  }
  addRoot(pkgTop);

  const pyManifest = findNearestAncestorManifest(manifests.pyprojectByDir, fromDir);
  if (pyManifest) {
    addRoot(pyManifest.dir);
    addRoot(normalizePath(pyManifest.dir ? `${pyManifest.dir}/src` : 'src'));
    for (const sr of pyManifest.manifest.sourceRoots || []) {
      addRoot(normalizePath(pyManifest.dir ? `${pyManifest.dir}/${sr}` : sr));
    }
  }

  addRoot('src');
  addRoot('');

  for (const root of searchRoots) {
    const hit = tryPythonModuleAtRoot(root, modSpec, fileSet);
    if (hit) return [hit];
  }
  return [];
}

function resolvePythonFromSpec(payload, fromPath, fileSet, manifests) {
  const sep = payload.lastIndexOf(':');
  if (sep < 0) return resolvePythonSpec(payload, fromPath, fileSet, manifests);
  const mod = payload.slice(0, sep);
  const name = payload.slice(sep + 1);
  const subMod = mod.endsWith('.') ? `${mod}${name}` : `${mod}.${name}`;
  const subHits = resolvePythonSpec(subMod, fromPath, fileSet, manifests);
  if (subHits.length > 0) return subHits;
  return resolvePythonSpec(mod, fromPath, fileSet, manifests);
}

export { PYTHON_EXTENSIONS, parsePython, resolvePythonSpec, resolvePythonFromSpec };
