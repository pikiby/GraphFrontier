// Rust (.rs) link extractor & resolver built on scanCodeTokens and backed by Cargo.toml.
import {
  addUniqueSpec,
  findNearestAncestorManifest,
  getBaseName,
  getDir,
  normalizePath,
  resolveRelativePath,
} from '../scan-utils.js';
import { scanCodeTokens } from '../scanner.js';

const RUST_EXTENSIONS = new Set(['rs']);

const PROFILE_RUST = {
  lineComments: ['//'],
  blockComments: [{ open: '/*', close: '*/', nested: true }],
  rustRawStrings: true,
  rustLifetimes: true,
  strings: [{ open: '"', close: '"', escape: '\\', multiline: true }],
};

function expandRustUseTree(prefix, expr, out) {
  const trimmed = expr.trim();
  if (!trimmed) return;
  const braceStart = trimmed.indexOf('{');
  if (braceStart < 0) {
    for (const part of trimmed.split(',')) {
      const asParts = part.trim().split(' as ');
      const clean = (asParts[0] || '').trim();
      if (!clean) continue;
      if (clean === 'self') {
        out.push(prefix.endsWith('::') ? prefix.slice(0, -2) : prefix);
      } else {
        out.push(`${prefix}${clean}`);
      }
    }
    return;
  }
  const head = trimmed.slice(0, braceStart).trim();
  let depth = 0;
  let braceEnd = -1;
  for (let i = braceStart; i < trimmed.length; i += 1) {
    if (trimmed[i] === '{') depth += 1;
    else if (trimmed[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        braceEnd = i;
        break;
      }
    }
  }
  if (braceEnd < 0) return;
  const inner = trimmed.slice(braceStart + 1, braceEnd);
  const parts = [];
  let cur = '';
  let d = 0;
  for (const c of inner) {
    if (c === '{') d += 1;
    else if (c === '}') d -= 1;
    if (c === ',' && d === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  if (cur.trim()) parts.push(cur);
  for (const part of parts) {
    expandRustUseTree(`${prefix}${head}`, part, out);
  }
}

function skipRustPubVisibility(tokens, startIdx) {
  let j = startIdx;
  if (tokens[j]?.type === 'ident' && tokens[j].value === 'pub') {
    j += 1;
    if (tokens[j]?.type === 'punct' && tokens[j].value === '(') {
      let depth = 1;
      j += 1;
      while (j < tokens.length && depth > 0) {
        if (tokens[j].type === 'punct') {
          if (tokens[j].value === '(') depth += 1;
          else if (tokens[j].value === ')') depth -= 1;
        }
        j += 1;
      }
    }
  }
  return j;
}

function readRustIdent(tokens, idx) {
  if (
    tokens[idx]?.type === 'ident' &&
    tokens[idx].value === 'r' &&
    tokens[idx + 1]?.type === 'punct' &&
    tokens[idx + 1].value === '#' &&
    tokens[idx + 2]?.type === 'ident'
  ) {
    return { name: tokens[idx + 2].value, nextIdx: idx + 3 };
  }
  if (tokens[idx]?.type === 'ident') {
    return { name: tokens[idx].value, nextIdx: idx + 1 };
  }
  return null;
}

function buildRustUseExpr(tokens, fromIdx, toIdx) {
  let out = '';
  for (let i = fromIdx; i < toIdx; i += 1) {
    const t = tokens[i];
    if (t.type === 'ident') {
      const prev = i > fromIdx ? tokens[i - 1] : null;
      if (prev?.type === 'ident') out += ' ';
      out += t.value;
    } else if (t.type === 'punct') {
      out += t.value;
    }
  }
  return out.startsWith('::') ? out.slice(2) : out;
}

function parseRust(filePath, rawText) {
  const tokens = scanCodeTokens(rawText, PROFILE_RUST);
  const specs = [];
  const seen = new Set();
  const len = tokens.length;
  let pendingPathAttr = '';

  for (let i = 0; i < len; i += 1) {
    const tok = tokens[i];

    // #[path = "..."]
    if (
      tok.type === 'punct' &&
      tok.value === '#' &&
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '['
    ) {
      if (
        tokens[i + 2]?.type === 'ident' &&
        tokens[i + 2].value === 'path' &&
        tokens[i + 3]?.type === 'punct' &&
        tokens[i + 3].value === '=' &&
        tokens[i + 4]?.type === 'string' &&
        tokens[i + 5]?.type === 'punct' &&
        tokens[i + 5].value === ']'
      ) {
        pendingPathAttr = tokens[i + 4].value;
        i += 5;
        continue;
      }
      // Skip other attributes #[...] without clearing pendingPathAttr immediately
      let j = i + 2;
      let bDepth = 1;
      while (j < len && bDepth > 0) {
        if (tokens[j].type === 'punct') {
          if (tokens[j].value === '[') bDepth += 1;
          else if (tokens[j].value === ']') bDepth -= 1;
        }
        j += 1;
      }
      i = j - 1;
      continue;
    }

    // include!("...")
    if (
      tok.type === 'ident' &&
      tok.value === 'include' &&
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '!' &&
      tokens[i + 2]?.type === 'punct' &&
      tokens[i + 2].value === '(' &&
      tokens[i + 3]?.type === 'string' &&
      tokens[i + 4]?.type === 'punct' &&
      tokens[i + 4].value === ')'
    ) {
      addUniqueSpec(specs, seen, `rspath:${tokens[i + 3].value}`);
      i += 4;
      continue;
    }

    // Statement-start mod or use (with optional pub/pub(...))
    const prev = i > 0 ? tokens[i - 1] : null;
    const atBoundary =
      !prev ||
      prev.value === ';' ||
      prev.value === '{' ||
      prev.value === '}' ||
      prev.value === ']' ||
      tok.atLineStart;
    if (!atBoundary) continue;

    const afterPub = skipRustPubVisibility(tokens, i);
    const kw = tokens[afterPub];
    if (!kw || kw.type !== 'ident') {
      if (tok.value !== '#') pendingPathAttr = '';
      continue;
    }

    if (kw.value === 'mod') {
      const identInfo = readRustIdent(tokens, afterPub + 1);
      if (identInfo && tokens[identInfo.nextIdx]?.type === 'punct') {
        if (tokens[identInfo.nextIdx].value === ';') {
          if (pendingPathAttr) addUniqueSpec(specs, seen, `rspath:${pendingPathAttr}`);
          else addUniqueSpec(specs, seen, `rsmod:${identInfo.name}`);
          pendingPathAttr = '';
          i = identInfo.nextIdx;
          continue;
        }
        if (tokens[identInfo.nextIdx].value === '{') {
          // Inline `mod name { ... }` does not refer to an external file
          pendingPathAttr = '';
          continue;
        }
      }
      pendingPathAttr = '';
      continue;
    }

    if (kw.value === 'use') {
      pendingPathAttr = '';
      let j = afterPub + 1;
      while (j < len && !(tokens[j].type === 'punct' && tokens[j].value === ';')) {
        j += 1;
      }
      if (j < len && tokens[j].value === ';') {
        const expr = buildRustUseExpr(tokens, afterPub + 1, j);
        const expanded = [];
        expandRustUseTree('', expr, expanded);
        for (const usePath of expanded) {
          if (usePath) addUniqueSpec(specs, seen, `rsuse:${usePath}`);
        }
        i = j;
      }
      continue;
    }

    pendingPathAttr = '';
  }

  return { specs };
}

function findRustCandidatesFromRoot(rootDir, segments, fileSet) {
  const hits = [];
  for (let len = segments.length; len >= 1; len -= 1) {
    const rel = segments.slice(0, len).join('/');
    const base = normalizePath(rootDir ? `${rootDir}/${rel}` : rel);
    if (!base) continue;
    if (fileSet.has(`${base}.rs`)) return [`${base}.rs`];
    if (fileSet.has(`${base}/mod.rs`)) return [`${base}/mod.rs`];
  }
  return hits;
}

function stripRsExt(name) {
  return name.endsWith('.rs') ? name.slice(0, -3) : name;
}

function resolveRustSpec(kind, payload, fromPath, fileSet, manifests) {
  const fromDir = getDir(fromPath);
  const baseName = getBaseName(fromPath);

  if (kind === 'rspath') {
    const rel = resolveRelativePath(fromDir, payload);
    return rel && fileSet.has(rel) ? [rel] : [];
  }

  if (kind === 'rsmod') {
    const isRootMod = baseName === 'lib.rs' || baseName === 'main.rs' || baseName === 'mod.rs';
    const stem = stripRsExt(baseName);
    const modDir = isRootMod ? fromDir : normalizePath(fromDir ? `${fromDir}/${stem}` : stem);
    const candidates = [
      modDir ? `${modDir}/${payload}.rs` : `${payload}.rs`,
      modDir ? `${modDir}/${payload}/mod.rs` : `${payload}/mod.rs`,
    ];
    for (const c of candidates) {
      if (fileSet.has(c)) return [c];
    }
    return [];
  }

  if (kind === 'rsuse') {
    const segments = payload
      .split('::')
      .map((s) => {
        const t = s.trim();
        return t.startsWith('r#') ? t.slice(2).trim() : t;
      })
      .filter((s) => s && s !== '*');
    if (segments.length === 0) return [];

    const cargoFound = findNearestAncestorManifest(manifests.cargoByDir, fromDir);
    const crateSrcDir = cargoFound
      ? normalizePath(cargoFound.dir ? `${cargoFound.dir}/src` : 'src')
      : fromDir;

    if (segments[0] === 'crate') {
      const hits = findRustCandidatesFromRoot(crateSrcDir, segments.slice(1), fileSet);
      if (hits.length) return hits;
      const libRoot = `${crateSrcDir}/lib.rs`;
      return fileSet.has(libRoot) && libRoot !== fromPath ? [libRoot] : [];
    }
    if (segments[0] === 'self') {
      return findRustCandidatesFromRoot(fromDir, segments.slice(1), fileSet);
    }
    if (segments[0] === 'super') {
      let curDir =
        baseName === 'mod.rs' || baseName === 'lib.rs' || baseName === 'main.rs'
          ? getDir(fromDir)
          : fromDir;
      let idx = 1;
      while (segments[idx] === 'super') {
        curDir = getDir(curDir);
        idx += 1;
      }
      return findRustCandidatesFromRoot(curDir, segments.slice(idx), fileSet);
    }

    // External workspace crate via Cargo.toml dependencies or workspace crateName
    let targetCargo = manifests.cargoByName.get(segments[0]) || null;
    if (!targetCargo && cargoFound) {
      const dep = (cargoFound.manifest.depPaths || []).find((d) => d.alias === segments[0]);
      if (dep) {
        const depDir = normalizePath(cargoFound.dir ? `${cargoFound.dir}/${dep.path}` : dep.path);
        if (depDir !== null && manifests.cargoByDir.has(depDir)) {
          targetCargo = manifests.cargoByDir.get(depDir);
        }
      }
    }
    if (targetCargo) {
      const targetSrc = normalizePath(targetCargo.dir ? `${targetCargo.dir}/src` : 'src');
      const subHits = findRustCandidatesFromRoot(targetSrc, segments.slice(1), fileSet);
      if (subHits.length) return subHits;
      const libEntry = targetCargo.libPath
        ? normalizePath(
            targetCargo.dir ? `${targetCargo.dir}/${targetCargo.libPath}` : targetCargo.libPath
          )
        : `${targetSrc}/lib.rs`;
      if (libEntry && fileSet.has(libEntry)) return [libEntry];
    }
  }

  return [];
}

export { RUST_EXTENSIONS, parseRust, resolveRustSpec };
