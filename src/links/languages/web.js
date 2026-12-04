// HTML (.html, .htm) and Stylesheet (.css, .scss, .less) link extractor & resolver.
import {
  addUniqueSpec,
  getBaseName,
  getDir,
  normalizePath,
  resolveRelativePath,
  tryResolveWithExts,
} from '../scan-utils.js';
import { scanCodeTokens, scanMarkup } from '../scanner.js';
import { extractJsModuleSpecs, JS_RESOLVE_EXTS } from './javascript.js';

const HTML_EXTENSIONS = new Set(['html', 'htm']);
const STYLE_EXTENSIONS = new Set(['css', 'scss', 'less']);
const STYLE_RESOLVE_EXTS = ['.scss', '.css', '.less'];
const HTML_SRC_TAGS = new Set(['script', 'img', 'source', 'iframe', 'audio', 'video']);

function extractStyleSpecs(rawCss, specs, seen, isPreproc = false) {
  const tokens = scanCodeTokens(rawCss, {
    lineComments: isPreproc ? ['//'] : [],
    blockComments: [{ open: '/*', close: '*/', nested: false }],
    strings: ['"', "'"],
    identExtra: '-',
    cssUrls: true,
  });

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === 'punct' && tok.value === '@' && tokens[i + 1]?.type === 'ident') {
      const kw = tokens[i + 1].value.toLowerCase();
      if (kw === 'import' || kw === 'use' || kw === 'forward') {
        const next = tokens[i + 2];
        if (next?.type === 'string') {
          addUniqueSpec(specs, seen, `css:${next.value}`);
          i += 2;
          continue;
        }
        if (
          next?.type === 'ident' &&
          next.value.toLowerCase() === 'url' &&
          tokens[i + 3]?.value === '(' &&
          tokens[i + 4]?.type === 'string'
        ) {
          addUniqueSpec(specs, seen, `css:${tokens[i + 4].value}`);
          i += 4;
          continue;
        }
      }
    }

    if (
      tok.type === 'ident' &&
      tok.value.toLowerCase() === 'url' &&
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '(' &&
      tokens[i + 2]?.type === 'string' &&
      tokens[i + 2].value
    ) {
      const target = tokens[i + 2].value;
      if (!target.startsWith('data:') && !target.startsWith('#')) {
        addUniqueSpec(specs, seen, `asset:${target}`);
      }
      i += 2;
    }
  }
}

function parseWebFile(filePath, rawText, ext) {
  const specs = [];
  const seen = new Set();

  if (STYLE_EXTENSIONS.has(ext)) {
    extractStyleSpecs(rawText, specs, seen, ext === 'scss' || ext === 'less');
    return { specs };
  }

  const { tags, blocks } = scanMarkup(rawText);
  for (const tag of tags) {
    if (HTML_SRC_TAGS.has(tag.name) && tag.attrs.src) {
      addUniqueSpec(specs, seen, `html:${tag.attrs.src}`);
    }
    if (tag.name === 'link' && tag.attrs.href) {
      addUniqueSpec(specs, seen, `html:${tag.attrs.href}`);
    }
  }
  for (const block of blocks) {
    if (block.name === 'script' && !('src' in block.attrs)) {
      extractJsModuleSpecs(block.content, specs, seen);
    } else if (block.name === 'style') {
      extractStyleSpecs(block.content, specs, seen, false);
    }
  }

  return { specs };
}

function resolveStyleSpec(payload, fromPath, fileSet) {
  const fromDir = getDir(fromPath);
  const rel = resolveRelativePath(fromDir, payload);
  if (!rel) return [];
  const direct = tryResolveWithExts(rel, fileSet, STYLE_RESOLVE_EXTS, STYLE_RESOLVE_EXTS);
  if (direct) return [direct];

  // Sass partial _name.scss convention
  const dir = getDir(rel);
  const base = getBaseName(rel);
  if (!base.startsWith('_')) {
    const partialBase = normalizePath(dir ? `${dir}/_${base}` : `_${base}`);
    const partialHit = tryResolveWithExts(partialBase, fileSet, STYLE_RESOLVE_EXTS, []);
    if (partialHit) return [partialHit];
  }
  return [];
}

function resolveHtmlOrAssetSpec(payload, fromPath, fileSet) {
  const fromDir = getDir(fromPath);
  const rel = resolveRelativePath(fromDir, payload);
  if (!rel) return [];
  if (fileSet.has(rel)) return [rel];
  const hit = tryResolveWithExts(rel, fileSet, JS_RESOLVE_EXTS, []);
  return hit ? [hit] : [];
}

export {
  HTML_EXTENSIONS,
  STYLE_EXTENSIONS,
  parseWebFile,
  resolveStyleSpec,
  resolveHtmlOrAssetSpec,
};
