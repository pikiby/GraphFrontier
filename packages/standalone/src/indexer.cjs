'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  parseFrontmatter,
  extractMarkdownMetadata,
  buildDocumentFileIndex,
  resolveDocumentLink,
} = require('../dist/links-node.cjs');

function toPosix(relPath) {
  return String(relPath || '')
    .split(path.sep)
    .join('/');
}

function compileIgnoreFilters(vaultDir) {
  const appJsonPath = path.join(vaultDir, '.obsidian', 'app.json');
  let rawFilters = [];
  try {
    if (fs.existsSync(appJsonPath)) {
      const appCfg = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
      if (Array.isArray(appCfg?.userIgnoreFilters)) rawFilters = appCfg.userIgnoreFilters;
    }
  } catch {
    // Ignore malformed .obsidian/app.json.
  }

  const matchers = [];
  for (const item of rawFilters) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const trimmed = item.trim();
    const regexMatch = /^\/(.+)\/([a-z]*)$/i.exec(trimmed);
    if (regexMatch) {
      try {
        const re = new RegExp(regexMatch[1], regexMatch[2]);
        matchers.push((rel) => re.test(rel));
        continue;
      } catch {
        // Fall back to prefix match if regex syntax is invalid.
      }
    }
    const clean = trimmed.replace(/^\/+|\/+$/g, '');
    if (!clean) continue;
    matchers.push((rel) => rel === clean || rel.startsWith(`${clean}/`) || rel.startsWith(trimmed));
  }
  return matchers;
}

function walkVault(vaultDir) {
  const rootDir = path.resolve(vaultDir);
  const ignoreMatchers = compileIgnoreFilters(rootDir);
  const files = [];
  const visitedDirs = new Set();
  try {
    visitedDirs.add(fs.realpathSync(rootDir));
  } catch {
    return files;
  }

  function isIgnored(rel) {
    return ignoreMatchers.some((fn) => fn(rel));
  }

  function walk(absDir, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (!name || name.startsWith('.') || name === 'node_modules') continue;
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      if (isIgnored(rel)) continue;
      const fullPath = path.join(absDir, name);

      let stat;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          stat = fs.statSync(fullPath);
          isDir = stat.isDirectory();
          isFile = stat.isFile();
        } catch {
          continue;
        }
      }

      if (isDir) {
        if (entry.isSymbolicLink()) {
          try {
            const real = fs.realpathSync(fullPath);
            if (visitedDirs.has(real)) continue;
            visitedDirs.add(real);
          } catch {
            continue;
          }
        }
        walk(fullPath, rel);
      } else if (isFile) {
        if (!stat) {
          try {
            stat = fs.statSync(fullPath);
          } catch {
            continue;
          }
        }
        files.push({
          path: toPosix(rel),
          ctime: Math.round(stat.birthtimeMs || stat.ctimeMs || 0),
          mtime: Math.round(stat.mtimeMs || 0),
          size: stat.size || 0,
        });
      }
    }
  }

  walk(rootDir, '');
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

function buildFileIndex(files) {
  return buildDocumentFileIndex(files);
}

function resolveLinkpath(rawTarget, sourcePath, fileIndex, isMarkdownLink = false) {
  return resolveDocumentLink(rawTarget, sourcePath, fileIndex, isMarkdownLink ? 'mdlink' : 'wiki');
}

function extractCanvasTargets(text) {
  try {
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.nodes)) return [];
    const targets = [];
    for (const node of data.nodes) {
      if (node && node.type === 'file' && typeof node.file === 'string' && node.file.trim()) {
        targets.push({ rawTarget: node.file.trim(), isMarkdownLink: false });
      }
    }
    return targets;
  } catch {
    return [];
  }
}

function loadVaultAppearance(vaultDir) {
  const rootDir = path.resolve(vaultDir);
  const appearancePath = path.join(rootDir, '.obsidian', 'appearance.json');
  let appearance = {};
  try {
    if (fs.existsSync(appearancePath)) {
      appearance = JSON.parse(fs.readFileSync(appearancePath, 'utf8')) || {};
    }
  } catch {
    appearance = {};
  }

  const bodyClasses = [appearance.theme === 'moonstone' ? 'theme-light' : 'theme-dark'];
  const cssParts = [];
  let themeName = '';

  if (typeof appearance.cssTheme === 'string' && appearance.cssTheme.trim()) {
    const name = appearance.cssTheme.trim();
    const themeCssPath = path.join(rootDir, '.obsidian', 'themes', name, 'theme.css');
    try {
      if (fs.existsSync(themeCssPath)) {
        cssParts.push(`/* Obsidian Theme: ${name} */\n${fs.readFileSync(themeCssPath, 'utf8')}`);
        themeName = name;
      }
    } catch {
      // Ignore unreadable theme file.
    }
  }

  if (Array.isArray(appearance.enabledCssSnippets)) {
    for (const snippet of appearance.enabledCssSnippets) {
      if (typeof snippet !== 'string' || !snippet.trim()) continue;
      const snippetPath = path.join(rootDir, '.obsidian', 'snippets', `${snippet.trim()}.css`);
      try {
        if (fs.existsSync(snippetPath)) {
          cssParts.push(
            `/* Snippet: ${snippet.trim()} */\n${fs.readFileSync(snippetPath, 'utf8')}`
          );
        }
      } catch {
        // Ignore unreadable snippet file.
      }
    }
  }

  return {
    bodyClasses,
    themeName,
    vaultThemeCss: cssParts.join('\n\n'),
  };
}

function indexVault(vaultDir) {
  const rootDir = path.resolve(vaultDir);
  const files = walkVault(rootDir);
  const fileIndex = buildFileIndex(files);
  const caches = {};
  const resolvedLinks = {};
  const unresolvedLinks = {};

  for (const file of files) {
    const lower = file.path.toLowerCase();
    const isMd = lower.endsWith('.md');
    const isCanvas = lower.endsWith('.canvas');
    if (!isMd && !isCanvas) continue;

    let text;
    try {
      text = fs.readFileSync(path.join(rootDir, file.path), 'utf8');
    } catch {
      continue;
    }

    let targets;
    if (isMd) {
      const meta = extractMarkdownMetadata(text);
      caches[file.path] = meta.cache;
      targets = meta.linkTargets;
    } else {
      targets = extractCanvasTargets(text);
    }

    const resMap = {};
    const unresMap = {};
    for (const item of targets) {
      const outcome = resolveLinkpath(item.rawTarget, file.path, fileIndex, item.isMarkdownLink);
      if (!outcome || outcome.external) continue;
      if (outcome.resolved) {
        if (isMd || outcome.resolved !== file.path) {
          resMap[outcome.resolved] = (resMap[outcome.resolved] || 0) + 1;
        }
      } else if (outcome.unresolved && isMd) {
        unresMap[outcome.unresolved] = (unresMap[outcome.unresolved] || 0) + 1;
      }
    }
    if (isMd) {
      resolvedLinks[file.path] = resMap;
      unresolvedLinks[file.path] = unresMap;
    } else if (Object.keys(resMap).length) {
      resolvedLinks[file.path] = resMap;
    }
  }

  const appearance = loadVaultAppearance(rootDir);

  return {
    vaultName: path.basename(rootDir) || 'Vault',
    files,
    fileIndex,
    caches,
    resolvedLinks,
    unresolvedLinks,
    bodyClasses: appearance.bodyClasses,
    themeName: appearance.themeName,
    vaultThemeCss: appearance.vaultThemeCss,
  };
}

module.exports = {
  walkVault,
  parseFrontmatter,
  extractMarkdownMetadata,
  buildFileIndex,
  resolveLinkpath,
  loadVaultAppearance,
  indexVault,
};
