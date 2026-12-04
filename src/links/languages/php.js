// PHP (.php) PSR-4 namespace/use and require/include (__DIR__) extractor & resolver.
import {
  addUniqueSpec,
  findNearestAncestorManifest,
  getBaseName,
  getDir,
  normalizePath,
  resolveRelativePath,
} from '../scan-utils.js';
import { scanCodeTokens } from '../scanner.js';

const PHP_EXTENSIONS = new Set(['php']);

const PROFILE_PHP = {
  lineComments: ['//', '#'],
  hashSkipNext: '[',
  blockComments: [{ open: '/*', close: '*/', nested: false }],
  strings: ['"', "'"],
  identExtra: '$',
};

const PHP_INCLUDE_KEYWORDS = new Set(['require', 'require_once', 'include', 'include_once']);

function stripLeadingBackslashes(str) {
  let i = 0;
  while (i < str.length && str[i] === '\\') i += 1;
  return str.slice(i);
}

function stripPhpExt(name) {
  return name.toLowerCase().endsWith('.php') ? name.slice(0, -4) : name;
}

function parsePhpUseItem(itemTokens) {
  let idx = 0;
  if (
    itemTokens[idx]?.type === 'ident' &&
    (itemTokens[idx].value.toLowerCase() === 'function' ||
      itemTokens[idx].value.toLowerCase() === 'const')
  ) {
    idx += 1;
  }
  let name = '';
  for (; idx < itemTokens.length; idx += 1) {
    const t = itemTokens[idx];
    if (t.type === 'ident' && t.value.toLowerCase() === 'as') break;
    if (t.type === 'ident' || (t.type === 'punct' && t.value === '\\')) {
      name += t.value;
    } else {
      return '';
    }
  }
  return stripLeadingBackslashes(name);
}

function parsePhp(filePath, rawText) {
  const tokens = scanCodeTokens(rawText, PROFILE_PHP);
  const specs = [];
  const seen = new Set();
  const len = tokens.length;
  let ns = '';

  for (let i = 0; i < len; i += 1) {
    const tok = tokens[i];
    if (tok.type !== 'ident') continue;

    // require / require_once / include / include_once with literal path or __DIR__ . '/...'
    if (PHP_INCLUDE_KEYWORDS.has(tok.value)) {
      let j = i + 1;
      const hasParen = tokens[j]?.type === 'punct' && tokens[j].value === '(';
      if (hasParen) j += 1;

      if (tokens[j]?.type === 'ident' && tokens[j].value === '__DIR__') {
        if (tokens[j + 1]?.type === 'punct' && tokens[j + 1].value === '.') {
          j += 2;
        }
      } else if (
        tokens[j]?.type === 'ident' &&
        tokens[j].value === 'dirname' &&
        tokens[j + 1]?.value === '(' &&
        tokens[j + 2]?.value === '__FILE__' &&
        tokens[j + 3]?.value === ')' &&
        tokens[j + 4]?.value === '.'
      ) {
        j += 5;
      }

      if (tokens[j]?.type === 'string' && tokens[j].value && !tokens[j].value.includes('$')) {
        if (!hasParen || tokens[j + 1]?.value === ')') {
          addUniqueSpec(specs, seen, `phpreq:${tokens[j].value}`);
        }
      }
      continue;
    }

    const prev = i > 0 ? tokens[i - 1] : null;
    const atStmtStart =
      !prev || prev.value === ';' || prev.value === '{' || prev.value === '}' || tok.atLineStart;
    if (!atStmtStart) continue;

    if (tok.value === 'namespace' && !ns) {
      let j = i + 1;
      let nsPath = '';
      while (
        j < len &&
        (tokens[j].type === 'ident' || (tokens[j].type === 'punct' && tokens[j].value === '\\'))
      ) {
        nsPath += tokens[j].value;
        j += 1;
      }
      const cleanNs = stripLeadingBackslashes(nsPath);
      if (
        cleanNs &&
        tokens[j]?.type === 'punct' &&
        (tokens[j].value === ';' || tokens[j].value === '{')
      ) {
        ns = `php:${cleanNs}`;
        i = j;
      }
      continue;
    }

    if (tok.value === 'use') {
      let j = i + 1;
      if (
        tokens[j]?.type === 'ident' &&
        (tokens[j].value.toLowerCase() === 'function' || tokens[j].value.toLowerCase() === 'const')
      ) {
        continue;
      }
      const stmtTokens = [];
      while (j < len && !(tokens[j].type === 'punct' && tokens[j].value === ';')) {
        stmtTokens.push(tokens[j]);
        j += 1;
      }
      if (tokens[j]?.type !== 'punct' || tokens[j].value !== ';') continue;

      const braceOpen = stmtTokens.findIndex((t) => t.type === 'punct' && t.value === '{');
      if (braceOpen >= 0 && stmtTokens[stmtTokens.length - 1]?.value === '}') {
        let prefix = '';
        for (let k = 0; k < braceOpen; k += 1) prefix += stmtTokens[k].value;
        prefix = stripLeadingBackslashes(prefix);

        const groupItems = [[]];
        for (let k = braceOpen + 1; k < stmtTokens.length - 1; k += 1) {
          if (stmtTokens[k].type === 'punct' && stmtTokens[k].value === ',') groupItems.push([]);
          else groupItems[groupItems.length - 1].push(stmtTokens[k]);
        }
        for (const item of groupItems) {
          const cleanItem = parsePhpUseItem(item);
          if (cleanItem) addUniqueSpec(specs, seen, `phpuse:${prefix}${cleanItem}`);
        }
      } else {
        const items = [[]];
        for (const st of stmtTokens) {
          if (st.type === 'punct' && st.value === ',') items.push([]);
          else items[items.length - 1].push(st);
        }
        for (const item of items) {
          const cleanItem = parsePhpUseItem(item);
          if (cleanItem && cleanItem.includes('\\')) {
            addUniqueSpec(specs, seen, `phpuse:${cleanItem}`);
          }
        }
      }
      i = j;
    }
  }

  return { specs, ns };
}

function resolvePhpSpec(kind, payload, fromPath, fileSet, manifests, phpByNs) {
  const fromDir = getDir(fromPath);
  if (kind === 'phpreq') {
    const rel = payload.startsWith('/')
      ? normalizePath(fromDir ? `${fromDir}${payload}` : payload.slice(1))
      : resolveRelativePath(fromDir, payload);
    if (rel && fileSet.has(rel)) return [rel];
    const rootRel = resolveRelativePath('', payload);
    return rootRel && fileSet.has(rootRel) ? [rootRel] : [];
  }

  if (kind === 'phpuse') {
    const cleanFqn = stripLeadingBackslashes(payload);
    const comp = findNearestAncestorManifest(manifests.composerByDir, fromDir);
    if (comp) {
      for (const [nsPrefix, rawDirs] of Object.entries(comp.manifest)) {
        const normPrefix = stripLeadingBackslashes(nsPrefix);
        if (!cleanFqn.startsWith(normPrefix)) continue;
        const remainder = cleanFqn.slice(normPrefix.length).replaceAll('\\', '/');
        const dirs = Array.isArray(rawDirs) ? rawDirs : [rawDirs];
        for (const d of dirs) {
          if (typeof d !== 'string') continue;
          const candidate = normalizePath(
            comp.dir ? `${comp.dir}/${d}/${remainder}.php` : `${d}/${remainder}.php`
          );
          if (candidate && fileSet.has(candidate)) return [candidate];
        }
      }
    }
    const lastSep = cleanFqn.lastIndexOf('\\');
    if (lastSep > 0) {
      const targetNs = cleanFqn.slice(0, lastSep);
      const className = cleanFqn.slice(lastSep + 1);
      const candidates = phpByNs.get(targetNs) || [];
      const exact = candidates.filter(
        (p) => p !== fromPath && stripPhpExt(getBaseName(p)) === className
      );
      if (exact.length > 0) return exact;
    }
  }

  return [];
}

export { PHP_EXTENSIONS, parsePhp, resolvePhpSpec };
