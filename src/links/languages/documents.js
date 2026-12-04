// Regex-free plain-text document extractor (.txt, .rst, .adoc) for Obsidian code_links,
// and shared Markdown metadata/link parser & resolver for Standalone/VS Code (dist/links-node.cjs).
// Obsidian itself uses its built-in metadataCache for Markdown files.
import { addUniqueSpec, getBaseName, getDir, normalizePath } from '../scan-utils.js';
import { hasAsciiScheme, scanDocument } from '../scanner.js';

const TEXT_EXTENSIONS = new Set(['txt', 'rst', 'adoc']);

const TEXT_SCAN_RULES = {
  frontmatter: false,
  headings: false,
  inlineTags: false,
  wikilinks: true,
  markdownLinks: true,
  referenceDefs: true,
  indentedCode: false,
  directives: true,
  explicitRelPaths: true,
};

function stripMdExt(str) {
  return str.toLowerCase().endsWith('.md') ? str.slice(0, -3) : str;
}

function stripLeadingSlashes(str) {
  let start = 0;
  while (start < str.length && str[start] === '/') start += 1;
  return str.slice(start);
}

function pathDepth(p) {
  let count = 1;
  for (let i = 0; i < p.length; i += 1) {
    if (p[i] === '/') count += 1;
  }
  return count;
}

function pickBestCandidate(candidates, exactTarget = '') {
  if (candidates.length === 1) return candidates[0];
  const exactSuffixMd = exactTarget ? `/${exactTarget}.md` : '';
  const exactSuffixRaw = exactTarget ? `/${exactTarget}` : '';
  const exactScore = (p) => {
    if (!exactTarget) return 0;
    if (p === `${exactTarget}.md` || p === exactTarget) return 2;
    if (p.endsWith(exactSuffixMd) || p.endsWith(exactSuffixRaw)) return 1;
    return 0;
  };
  return [...candidates].sort((a, b) => {
    const ea = exactScore(a);
    const eb = exactScore(b);
    if (ea !== eb) return eb - ea;
    const ad = pathDepth(a);
    const bd = pathDepth(b);
    if (ad !== bd) return ad - bd;
    if (a.length !== b.length) return a.length - b.length;
    return a.localeCompare(b);
  })[0];
}

function parseFrontmatter(text) {
  const res = scanDocument(String(text || ''), {
    frontmatter: true,
    headings: false,
    inlineTags: false,
    wikilinks: false,
    markdownLinks: false,
    referenceDefs: false,
    indentedCode: false,
    directives: false,
    explicitRelPaths: false,
  });
  const fm = res.frontmatter && Object.keys(res.frontmatter).length > 0 ? res.frontmatter : null;
  return { frontmatter: fm, body: res.body };
}

function extractMarkdownMetadata(text) {
  const res = scanDocument(String(text || ''), {
    frontmatter: true,
    headings: true,
    inlineTags: true,
    wikilinks: true,
    markdownLinks: true,
    referenceDefs: true,
    indentedCode: true,
    directives: false,
    explicitRelPaths: false,
  });

  const fm = res.frontmatter && Object.keys(res.frontmatter).length > 0 ? res.frontmatter : null;
  const cache = {};
  if (res.tags.length > 0) {
    cache.tags = res.tags.map((tag) => ({ tag }));
  }
  if (fm) {
    cache.frontmatter = fm;
  }
  if (res.headings.length > 0) {
    cache.headings = res.headings;
  }

  const linkTargets = res.links.map((item) => ({
    rawTarget: item.rawTarget,
    isMarkdownLink: item.kind === 'mdlink',
  }));

  return { cache, linkTargets };
}

function parseDocumentFile(filePath, rawText) {
  const specs = [];
  const seen = new Set();
  const res = scanDocument(String(rawText || ''), TEXT_SCAN_RULES);

  for (const link of res.links) {
    if (link.kind === 'wiki') {
      addUniqueSpec(specs, seen, `docwiki:${link.rawTarget}`);
    } else if (link.kind === 'mdlink') {
      addUniqueSpec(specs, seen, `doclink:${link.rawTarget}`);
    } else if (link.kind === 'relpath') {
      addUniqueSpec(specs, seen, `docpath:${link.rawTarget}`);
    }
  }

  return { specs };
}

function buildDocumentFileIndex(filePaths) {
  const byLowerPath = new Map();
  const byLowerNoExt = new Map();
  const byLowerBase = new Map();
  const byLowerBaseNoExt = new Map();

  const push = (map, key, value) => {
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(value);
  };

  for (const entry of filePaths || []) {
    const p = typeof entry === 'string' ? entry : entry?.path;
    if (typeof p !== 'string' || !p) continue;
    const lp = p.toLowerCase();
    byLowerPath.set(lp, p);
    const base = getBaseName(p);
    push(byLowerBase, base.toLowerCase(), p);
    if (lp.endsWith('.md')) {
      byLowerNoExt.set(lp.slice(0, -3), p);
      push(byLowerBaseNoExt, base.slice(0, -3).toLowerCase(), p);
    }
  }

  return { byLowerPath, byLowerNoExt, byLowerBase, byLowerBaseNoExt };
}

function resolveDocumentLink(rawTarget, sourcePath, docIndex, kind = 'wiki') {
  let t = String(rawTarget || '')
    .trim()
    .replaceAll('\\|', '|');

  const isMarkdownLink = kind === 'mdlink';
  if (kind === 'wiki') {
    const pipeIdx = t.indexOf('|');
    if (pipeIdx !== -1) t = t.slice(0, pipeIdx);
  }

  const hashIdx = t.indexOf('#');
  if (hashIdx !== -1) t = t.slice(0, hashIdx);

  try {
    t = decodeURIComponent(t);
  } catch {
    // Keep malformed percent sequences untouched.
  }

  t = t.trim().replaceAll('\\', '/');
  if (!t) return kind === 'relpath' ? null : { resolved: sourcePath };
  if (hasAsciiScheme(t) || t.startsWith('//')) return { external: true };
  if (isMarkdownLink && !t.includes('/') && !t.includes('.')) return { external: true };

  const { byLowerPath, byLowerNoExt, byLowerBase, byLowerBaseNoExt } = docIndex;
  const srcDir = getDir(sourcePath);

  if (kind === 'relpath') {
    if (t.startsWith('./') || t.startsWith('../')) {
      const rel = normalizePath(srcDir ? `${srcDir}/${t}` : t);
      const hit = rel ? byLowerPath.get(rel.toLowerCase()) : null;
      return hit ? { resolved: hit } : { unresolved: t };
    }
    const clean = stripLeadingSlashes(t);
    const rootNorm = normalizePath(clean);
    if (rootNorm && byLowerPath.has(rootNorm.toLowerCase())) {
      return { resolved: byLowerPath.get(rootNorm.toLowerCase()) };
    }
    if (srcDir) {
      const srcNorm = normalizePath(`${srcDir}/${clean}`);
      if (srcNorm && byLowerPath.has(srcNorm.toLowerCase())) {
        return { resolved: byLowerPath.get(srcNorm.toLowerCase()) };
      }
    }
    return { unresolved: t };
  }

  if (t.startsWith('./') || t.startsWith('../')) {
    const joined = normalizePath(srcDir ? `${srcDir}/${t}` : t);
    if (!joined) return { unresolved: t };
    const lj = joined.toLowerCase();
    if (byLowerPath.has(lj)) return { resolved: byLowerPath.get(lj) };
    if (byLowerNoExt.has(lj)) return { resolved: byLowerNoExt.get(lj) };
    return { unresolved: t };
  }

  const clean = stripLeadingSlashes(t);
  const lt = clean.toLowerCase();
  if (!lt) return { unresolved: t };

  // Root exact match before relative-to-source folder (matches Obsidian shortest/absolute rules).
  if (byLowerPath.has(lt)) return { resolved: byLowerPath.get(lt) };
  if (byLowerNoExt.has(lt)) return { resolved: byLowerNoExt.get(lt) };

  if (srcDir) {
    const rel = normalizePath(`${srcDir}/${clean}`);
    if (rel) {
      const lrel = rel.toLowerCase();
      if (byLowerPath.has(lrel)) return { resolved: byLowerPath.get(lrel) };
      if (byLowerNoExt.has(lrel)) return { resolved: byLowerNoExt.get(lrel) };
    }
  }

  if (!clean.includes('/')) {
    if (byLowerBaseNoExt.has(lt)) {
      return { resolved: pickBestCandidate(byLowerBaseNoExt.get(lt), stripMdExt(clean)) };
    }
    if (byLowerBase.has(lt)) {
      return { resolved: pickBestCandidate(byLowerBase.get(lt), clean) };
    }
  } else {
    const matches = [];
    for (const [noExt, full] of byLowerNoExt.entries()) {
      if (noExt.endsWith(`/${lt}`)) matches.push(full);
    }
    for (const [lp, full] of byLowerPath.entries()) {
      if (lp.endsWith(`/${lt}`)) matches.push(full);
    }
    if (matches.length) {
      return { resolved: pickBestCandidate(matches, clean) };
    }
  }

  const normalizedUnresolved = stripMdExt(clean);
  return normalizedUnresolved ? { unresolved: normalizedUnresolved } : null;
}

export {
  TEXT_EXTENSIONS,
  parseFrontmatter,
  extractMarkdownMetadata,
  parseDocumentFile,
  buildDocumentFileIndex,
  resolveDocumentLink,
};
