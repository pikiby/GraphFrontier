// Ruby (.rb) require_relative and local require extractor & resolver built on scanCodeTokens.
import {
  addUniqueSpec,
  getDir,
  normalizePath,
  resolveRelativePath,
  tryResolveWithExts,
} from '../scan-utils.js';
import { scanCodeTokens } from '../scanner.js';

const RUBY_EXTENSIONS = new Set(['rb']);

const PROFILE_RUBY = {
  lineComments: ['#'],
  rubyLineBlockComment: true,
  strings: ['"', "'"],
};

function parseRuby(filePath, rawText) {
  const tokens = scanCodeTokens(rawText, PROFILE_RUBY);
  const specs = [];
  const seen = new Set();
  const len = tokens.length;

  for (let i = 0; i < len; i += 1) {
    const tok = tokens[i];
    if (tok.type !== 'ident') continue;
    const prev = i > 0 ? tokens[i - 1] : null;
    if (prev?.type === 'punct' && prev.value === '.') continue;

    if (tok.value !== 'require_relative' && tok.value !== 'require') continue;
    const kind = tok.value === 'require_relative' ? 'rbrel' : 'rb';

    let argTok = null;
    if (tokens[i + 1]?.type === 'string') {
      argTok = tokens[i + 1];
      i += 1;
    } else if (
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '(' &&
      tokens[i + 2]?.type === 'string' &&
      tokens[i + 3]?.type === 'punct' &&
      tokens[i + 3].value === ')'
    ) {
      argTok = tokens[i + 2];
      i += 3;
    }

    if (argTok?.value && !argTok.value.includes('#{')) {
      addUniqueSpec(specs, seen, `${kind}:${argTok.value}`);
    }
  }

  return { specs };
}

function resolveRubySpec(kind, payload, fromPath, fileSet) {
  const fromDir = getDir(fromPath);
  if (kind === 'rbrel') {
    const rel = resolveRelativePath(fromDir, payload);
    const hit = tryResolveWithExts(rel, fileSet, ['.rb'], []);
    return hit ? [hit] : [];
  }
  // Local require looks in ancestor lib/ or app/ directories
  let dir = fromDir;
  for (;;) {
    for (const sub of ['lib', 'app', '']) {
      const root = sub ? (dir ? `${dir}/${sub}` : sub) : dir;
      const cand = normalizePath(root ? `${root}/${payload}` : payload);
      const hit = tryResolveWithExts(cand, fileSet, ['.rb'], []);
      if (hit) return [hit];
    }
    if (!dir) break;
    dir = getDir(dir);
  }
  return [];
}

export { RUBY_EXTENSIONS, parseRuby, resolveRubySpec };
