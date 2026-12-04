// Go (.go) link extractor & resolver built on scanCodeTokens and backed by go.mod.
import {
  addUniqueSpec,
  findNearestAncestorManifest,
  getBaseName,
  getDir,
  normalizePath,
} from '../scan-utils.js';
import { scanCodeTokens } from '../scanner.js';

const GO_EXTENSIONS = new Set(['go']);

const PROFILE_GO = {
  lineComments: ['//'],
  blockComments: [{ open: '/*', close: '*/', nested: false }],
  strings: [
    { open: '"', close: '"', escape: '\\', multiline: false },
    { open: "'", close: "'", escape: '\\', multiline: false },
    { open: '`', close: '`', escape: '', multiline: true },
  ],
};

function parseGo(filePath, rawText) {
  const tokens = scanCodeTokens(rawText, PROFILE_GO);
  const specs = [];
  const seen = new Set();
  const len = tokens.length;

  for (let i = 0; i < len; i += 1) {
    const tok = tokens[i];
    if (!tok.atLineStart || tok.type !== 'ident' || tok.value !== 'import') continue;

    const next = tokens[i + 1];
    if (!next) break;

    if (next.type === 'punct' && next.value === '(') {
      let j = i + 2;
      while (j < len && !(tokens[j].type === 'punct' && tokens[j].value === ')')) {
        if (tokens[j].type === 'string' && tokens[j].value) {
          addUniqueSpec(specs, seen, `go:${tokens[j].value}`);
        }
        j += 1;
      }
      i = j;
      continue;
    }

    if (next.type === 'string' && next.value) {
      addUniqueSpec(specs, seen, `go:${next.value}`);
      i += 1;
      continue;
    }

    if (
      (next.type === 'ident' || (next.type === 'punct' && next.value === '.')) &&
      tokens[i + 2]?.type === 'string' &&
      tokens[i + 2].value
    ) {
      addUniqueSpec(specs, seen, `go:${tokens[i + 2].value}`);
      i += 2;
    }
  }

  return { specs };
}

function resolveGoSpec(pkgSpec, fromPath, filesByDir, manifests) {
  const fromDir = getDir(fromPath);
  let targetDir = null;

  if (pkgSpec.startsWith('./') || pkgSpec.startsWith('../')) {
    targetDir = normalizePath(fromDir ? `${fromDir}/${pkgSpec}` : pkgSpec);
  } else {
    const foundMod = findNearestAncestorManifest(manifests.goModByDir, fromDir);
    if (foundMod) {
      const modPrefix = foundMod.manifest;
      if (pkgSpec === modPrefix) {
        targetDir = foundMod.dir;
      } else if (pkgSpec.startsWith(`${modPrefix}/`)) {
        const sub = pkgSpec.slice(modPrefix.length + 1);
        targetDir = normalizePath(foundMod.dir ? `${foundMod.dir}/${sub}` : sub);
      }
    }
  }

  if (targetDir === null) return [];
  const dirFiles = filesByDir.get(targetDir) || [];
  return dirFiles.filter(
    (p) => p !== fromPath && p.endsWith('.go') && !getBaseName(p).endsWith('_test.go')
  );
}

export { GO_EXTENSIONS, parseGo, resolveGoSpec };
