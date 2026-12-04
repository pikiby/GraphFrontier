// C / C++ (.c, .cc, .cpp, .cxx, .h, .hh, .hpp, .hxx) #include extractor & resolver.
import { addUniqueSpec, getDir, normalizePath, resolveRelativePath } from '../scan-utils.js';
import { scanCodeTokens } from '../scanner.js';

const CPP_EXTENSIONS = new Set(['c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp', 'hxx']);

const PROFILE_CPP = {
  lineComments: ['//'],
  blockComments: [{ open: '/*', close: '*/', nested: false }],
  backslashLineContinuation: true,
  cppRawStrings: true,
  strings: ['"', "'"],
};

function parseCpp(filePath, rawText) {
  const tokens = scanCodeTokens(rawText, PROFILE_CPP);
  const specs = [];
  const seen = new Set();
  const len = tokens.length;

  for (let i = 0; i < len; i += 1) {
    const tok = tokens[i];
    if (!tok.atLineStart || tok.type !== 'punct' || tok.value !== '#') continue;
    const dir = tokens[i + 1];
    if (!dir || dir.line !== tok.line || dir.type !== 'ident' || dir.value !== 'include') continue;
    const arg = tokens[i + 2];
    if (!arg || arg.line !== tok.line) continue;

    if (arg.type === 'string' && arg.quote === '"') {
      addUniqueSpec(specs, seen, `cpp:quote:${arg.value.trim()}`);
      i += 2;
    } else if (arg.type === 'punct' && arg.value === '<') {
      let header = '';
      let j = i + 3;
      while (
        j < len &&
        tokens[j].line === tok.line &&
        !(tokens[j].type === 'punct' && tokens[j].value === '>')
      ) {
        header += tokens[j].value;
        j += 1;
      }
      if (tokens[j]?.type === 'punct' && tokens[j].value === '>' && header.trim()) {
        addUniqueSpec(specs, seen, `cpp:angle:${header.trim()}`);
      }
      i = j;
    }
  }

  return { specs };
}

function resolveCppSpec(payload, fromPath, fileSet, filesBySuffix) {
  const sep = payload.indexOf(':');
  const mode = sep >= 0 ? payload.slice(0, sep) : 'quote';
  const incPath = (sep >= 0 ? payload.slice(sep + 1) : payload).replaceAll('\\', '/').trim();
  if (!incPath) return [];
  const fromDir = getDir(fromPath);

  if (mode === 'quote') {
    const direct = resolveRelativePath(fromDir, incPath);
    if (direct && fileSet.has(direct)) return [direct];
  }

  // Walk ancestor include/ and src/ directories within the workspace.
  let dir = fromDir;
  for (;;) {
    for (const sub of ['', 'include', 'src']) {
      const root = sub ? (dir ? `${dir}/${sub}` : sub) : dir;
      const cand = normalizePath(root ? `${root}/${incPath}` : incPath);
      if (cand && fileSet.has(cand)) return [cand];
    }
    if (!dir) break;
    dir = getDir(dir);
  }

  // Unambiguous suffix match inside workspace (only when unique!).
  const suffixHits = filesBySuffix.get(incPath) || [];
  if (suffixHits.length === 1) return suffixHits;

  return [];
}

export { CPP_EXTENSIONS, parseCpp, resolveCppSpec };
