// JVM languages (.java, .kt, .kts, .scala) package & import extractor & resolver.
import { addUniqueSpec, getBaseName } from '../scan-utils.js';
import { scanCodeTokens } from '../scanner.js';

const JVM_EXTENSIONS = new Set(['java', 'kt', 'kts', 'scala']);

const PROFILE_JVM = {
  lineComments: ['//'],
  blockComments: [{ open: '/*', close: '*/', nested: false }],
  strings: ['"""', '"', "'"],
};

function stripJvmExt(baseName) {
  const lower = baseName.toLowerCase();
  for (const ext of ['.java', '.kts', '.kt', '.scala']) {
    if (lower.endsWith(ext)) return baseName.slice(0, -ext.length);
  }
  return baseName;
}

function readJvmDottedPath(tokens, startIdx) {
  let out = '';
  let i = startIdx;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.type === 'ident' || (t.type === 'punct' && (t.value === '.' || t.value === '*'))) {
      out += t.value;
      i += 1;
    } else {
      break;
    }
  }
  return { path: out, nextIdx: i };
}

function parseJvm(filePath, rawText) {
  const tokens = scanCodeTokens(rawText, PROFILE_JVM);
  const specs = [];
  const seen = new Set();
  const len = tokens.length;
  let ns = '';

  for (let i = 0; i < len; i += 1) {
    const tok = tokens[i];
    if (!tok.atLineStart || tok.type !== 'ident') continue;

    if (tok.value === 'package' && !ns) {
      const pkg = readJvmDottedPath(tokens, i + 1);
      if (pkg.path) ns = `jvm:${pkg.path}`;
      i = pkg.nextIdx - 1;
      continue;
    }

    if (tok.value === 'import') {
      let j = i + 1;
      if (tokens[j]?.type === 'ident' && tokens[j].value === 'static') j += 1;
      const head = readJvmDottedPath(tokens, j);
      j = head.nextIdx;

      if (tokens[j]?.type === 'punct' && tokens[j].value === '{') {
        const prefix = head.path;
        j += 1;
        const braceTokens = [];
        while (j < len && !(tokens[j].type === 'punct' && tokens[j].value === '}')) {
          braceTokens.push(tokens[j]);
          j += 1;
        }
        const items = [[]];
        for (const bt of braceTokens) {
          if (bt.type === 'punct' && bt.value === ',') items.push([]);
          else items[items.length - 1].push(bt);
        }
        for (const piece of items) {
          let itemName = '';
          for (const pt of piece) {
            if (
              (pt.type === 'punct' && pt.value === '=>') ||
              (pt.type === 'ident' && pt.value === 'as')
            ) {
              break;
            }
            itemName += pt.value;
          }
          if (!itemName) continue;
          addUniqueSpec(specs, seen, `jvm:${prefix}${itemName === '_' ? '*' : itemName}`);
        }
        i = j;
      } else if (head.path) {
        addUniqueSpec(specs, seen, `jvm:${head.path}`);
        i = j - 1;
      }
    }
  }

  return { specs, ns };
}

function resolveJvmSpec(impSpec, fromPath, jvmByPkg) {
  if (impSpec.endsWith('.*') || impSpec.endsWith('._')) {
    const pkg = impSpec.slice(0, -2);
    return (jvmByPkg.get(pkg) || []).filter((p) => p !== fromPath);
  }
  const parts = impSpec.split('.');
  // Try Class inside package: a.b.c.MyClass -> package a.b.c, stem MyClass
  for (let cut = parts.length - 1; cut >= 1; cut -= 1) {
    const pkg = parts.slice(0, cut).join('.');
    const sym = parts[cut];
    const pkgFiles = jvmByPkg.get(pkg);
    if (!pkgFiles) continue;
    const exact = pkgFiles.filter((p) => p !== fromPath && stripJvmExt(getBaseName(p)) === sym);
    if (exact.length > 0) return exact;
    return pkgFiles.filter((p) => p !== fromPath);
  }
  return [];
}

export { JVM_EXTENSIONS, parseJvm, resolveJvmSpec };
