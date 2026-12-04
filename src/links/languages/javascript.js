// JavaScript, TypeScript, JSX, TSX, Vue, and Svelte module link extractor & resolver.
import {
  addUniqueSpec,
  findNearestAncestorManifest,
  getDir,
  normalizePath,
  resolveRelativePath,
  stripQueryAndHash,
  tryResolveWithExts,
} from '../scan-utils.js';
import { scanCodeTokens, scanMarkup } from '../scanner.js';

const JS_EXTENSIONS = new Set([
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'mts',
  'cts',
  'vue',
  'svelte',
]);

const JS_RESOLVE_EXTS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.d.ts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.json',
];

const PROFILE_JS = {
  lineComments: ['//'],
  blockComments: [{ open: '/*', close: '*/', nested: false }],
  strings: ['"', "'"],
  jsTemplateLiterals: true,
  jsRegexLiterals: true,
  identExtra: '$',
};

const PROFILE_STYLE_INLINE = {
  lineComments: ['//'],
  blockComments: [{ open: '/*', close: '*/', nested: false }],
  strings: ['"', "'"],
  identExtra: '-',
  cssUrls: true,
};

function isJsStatementStart(tokens, index) {
  if (index === 0) return true;
  const tok = tokens[index];
  const prev = tokens[index - 1];
  if (!prev) return true;
  if (prev.value === ';' || prev.value === '{' || prev.value === '}') return true;
  return !!tok.atLineStart && prev.value !== '.' && prev.value !== ':' && prev.value !== ',';
}

function extractInlineStyleSpecs(rawCss, specs, seen) {
  const tokens = scanCodeTokens(rawCss, PROFILE_STYLE_INLINE);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === 'punct' && tok.value === '@' && tokens[i + 1]?.type === 'ident') {
      const kw = tokens[i + 1].value.toLowerCase();
      if (kw === 'import' || kw === 'use' || kw === 'forward') {
        const next = tokens[i + 2];
        if (next?.type === 'string') {
          addUniqueSpec(specs, seen, `css:${next.value}`);
        } else if (
          next?.type === 'ident' &&
          next.value.toLowerCase() === 'url' &&
          tokens[i + 3]?.value === '(' &&
          tokens[i + 4]?.type === 'string'
        ) {
          addUniqueSpec(specs, seen, `css:${tokens[i + 4].value}`);
        }
      }
    }
  }
}

function extractJsModuleSpecs(rawCode, specs, seen) {
  const tokens = scanCodeTokens(rawCode, PROFILE_JS);
  const len = tokens.length;

  for (let i = 0; i < len; i += 1) {
    const tok = tokens[i];
    if (tok.type !== 'ident') continue;
    const prev = i > 0 ? tokens[i - 1] : null;
    if (prev?.type === 'punct' && prev.value === '.') continue;

    // require('...')
    if (
      tok.value === 'require' &&
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '(' &&
      tokens[i + 2]?.type === 'string' &&
      tokens[i + 3]?.type === 'punct' &&
      tokens[i + 3].value === ')'
    ) {
      addUniqueSpec(specs, seen, `js:${tokens[i + 2].value}`);
      i += 3;
      continue;
    }

    // Dynamic import('...') or import('...', options)
    if (tok.value === 'import' && tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '(') {
      if (tokens[i + 2]?.type === 'string') {
        addUniqueSpec(specs, seen, `js:${tokens[i + 2].value}`);
      }
      continue;
    }

    // Static import ... from '...' / import '...'
    if (tok.value === 'import' && isJsStatementStart(tokens, i)) {
      if (tokens[i + 1]?.value === '.') continue; // import.meta
      if (tokens[i + 1]?.type === 'string') {
        addUniqueSpec(specs, seen, `js:${tokens[i + 1].value}`);
        i += 1;
        continue;
      }
      let j = i + 1;
      let braceDepth = 0;
      while (j < len) {
        const cur = tokens[j];
        if (cur.type === 'punct') {
          if (cur.value === '{') braceDepth += 1;
          else if (cur.value === '}') braceDepth = Math.max(0, braceDepth - 1);
          else if (cur.value === ';' && braceDepth === 0) break;
        } else if (braceDepth === 0 && cur.type === 'ident' && cur.value === 'from') {
          if (tokens[j + 1]?.type === 'string') {
            addUniqueSpec(specs, seen, `js:${tokens[j + 1].value}`);
            i = j + 1;
          }
          break;
        } else if (
          braceDepth === 0 &&
          cur.atLineStart &&
          cur.type === 'ident' &&
          (cur.value === 'import' ||
            cur.value === 'export' ||
            cur.value === 'const' ||
            cur.value === 'function')
        ) {
          break;
        }
        j += 1;
      }
      continue;
    }

    // Static export ... from '...'
    if (tok.value === 'export' && isJsStatementStart(tokens, i)) {
      let j = i + 1;
      if (tokens[j]?.type === 'ident' && tokens[j].value === 'type') j += 1;
      const head = tokens[j];
      if (!head || head.type !== 'punct' || (head.value !== '*' && head.value !== '{')) continue;

      let braceDepth = 0;
      while (j < len) {
        const cur = tokens[j];
        if (cur.type === 'punct') {
          if (cur.value === '{') braceDepth += 1;
          else if (cur.value === '}') braceDepth = Math.max(0, braceDepth - 1);
          else if (cur.value === ';' && braceDepth === 0) break;
        } else if (braceDepth === 0 && cur.type === 'ident' && cur.value === 'from') {
          if (tokens[j + 1]?.type === 'string') {
            addUniqueSpec(specs, seen, `js:${tokens[j + 1].value}`);
            i = j + 1;
          }
          break;
        } else if (
          braceDepth === 0 &&
          cur.atLineStart &&
          cur.type === 'ident' &&
          (cur.value === 'import' || cur.value === 'export')
        ) {
          break;
        }
        j += 1;
      }
    }
  }
}

function parseJavaScriptFamily(filePath, rawText, ext) {
  const specs = [];
  const seen = new Set();
  if (ext === 'vue' || ext === 'svelte') {
    const { tags, blocks } = scanMarkup(rawText);
    for (const tag of tags) {
      if (
        (tag.name === 'script' || tag.name === 'style' || tag.name === 'template') &&
        tag.attrs.src
      ) {
        addUniqueSpec(specs, seen, `js:${tag.attrs.src}`);
      }
    }
    for (const block of blocks) {
      if (block.name === 'script') {
        extractJsModuleSpecs(block.content, specs, seen);
      } else if (block.name === 'style') {
        extractInlineStyleSpecs(block.content, specs, seen);
      }
    }
    return { specs };
  }

  extractJsModuleSpecs(rawText, specs, seen);
  return { specs };
}

function resolveJsSpec(rawSpec, fromPath, fileSet, manifests) {
  const spec = stripQueryAndHash(rawSpec);
  if (!spec) return [];
  const fromDir = getDir(fromPath);

  if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
    const rel = resolveRelativePath(fromDir, spec);
    const hit = tryResolveWithExts(rel, fileSet, JS_RESOLVE_EXTS);
    return hit ? [hit] : [];
  }

  // Check nearest tsconfig/jsconfig paths and baseUrl.
  const tsFound = findNearestAncestorManifest(manifests.tsconfigByDir, fromDir);
  if (tsFound) {
    const { baseDir, paths } = tsFound.manifest;
    for (const [pattern, mappedList] of Object.entries(paths || {})) {
      const starIdx = pattern.indexOf('*');
      if (starIdx < 0) {
        if (spec === pattern) {
          for (const candidate of mappedList) {
            const hit = tryResolveWithExts(candidate, fileSet, JS_RESOLVE_EXTS);
            if (hit) return [hit];
          }
        }
      } else {
        const prefix = pattern.slice(0, starIdx);
        const suffix = pattern.slice(starIdx + 1);
        if (
          spec.startsWith(prefix) &&
          spec.endsWith(suffix) &&
          spec.length >= prefix.length + suffix.length
        ) {
          const wildcard = spec.slice(prefix.length, spec.length - suffix.length);
          for (const mapped of mappedList) {
            const replaced = normalizePath(mapped.replace('*', wildcard));
            const hit = tryResolveWithExts(replaced, fileSet, JS_RESOLVE_EXTS);
            if (hit) return [hit];
          }
        }
      }
    }
    if (baseDir !== null) {
      const baseCandidate = normalizePath(baseDir ? `${baseDir}/${spec}` : spec);
      const hit = tryResolveWithExts(baseCandidate, fileSet, JS_RESOLVE_EXTS);
      if (hit) return [hit];
    }
  }

  // Check workspace package.json names (e.g. @org/pkg or @org/pkg/subpath).
  for (const [pkgName, pkgInfo] of manifests.packageByName.entries()) {
    if (spec === pkgName) {
      const entry = pkgInfo.main
        ? normalizePath(pkgInfo.dir ? `${pkgInfo.dir}/${pkgInfo.main}` : pkgInfo.main)
        : normalizePath(`${pkgInfo.dir}/index`);
      const hit =
        tryResolveWithExts(entry, fileSet, JS_RESOLVE_EXTS) ||
        tryResolveWithExts(`${pkgInfo.dir}/src/index`, fileSet, JS_RESOLVE_EXTS);
      if (hit) return [hit];
    } else if (spec.startsWith(`${pkgName}/`)) {
      const sub = spec.slice(pkgName.length + 1);
      const hit =
        tryResolveWithExts(
          normalizePath(pkgInfo.dir ? `${pkgInfo.dir}/${sub}` : sub),
          fileSet,
          JS_RESOLVE_EXTS
        ) ||
        tryResolveWithExts(
          normalizePath(pkgInfo.dir ? `${pkgInfo.dir}/src/${sub}` : `src/${sub}`),
          fileSet,
          JS_RESOLVE_EXTS
        );
      if (hit) return [hit];
    }
  }

  return [];
}

export {
  JS_EXTENSIONS,
  JS_RESOLVE_EXTS,
  extractJsModuleSpecs,
  parseJavaScriptFamily,
  resolveJsSpec,
};
