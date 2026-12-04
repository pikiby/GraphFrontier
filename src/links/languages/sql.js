// SQL (.sql) include extractor & resolver (\i, \ir, SOURCE, @@) built on scanCodeTokens.
import { addUniqueSpec, getDir, resolveRelativePath } from '../scan-utils.js';
import { scanCodeTokens } from '../scanner.js';

const SQL_EXTENSIONS = new Set(['sql']);

const PROFILE_SQL = {
  lineComments: ['--'],
  blockComments: [{ open: '/*', close: '*/', nested: false }],
  strings: [
    { open: "'", close: "'", escape: '', multiline: true, doubleCloseEscape: true },
    { open: '"', close: '"', escape: '', multiline: true, doubleCloseEscape: true },
  ],
};

function readSqlIncludeTarget(tokens, startIdx, lineNum) {
  const first = tokens[startIdx];
  if (!first || first.line !== lineNum) return { target: '', nextIdx: startIdx };
  if (first.type === 'string') {
    return { target: first.value.trim(), nextIdx: startIdx + 1 };
  }
  let target = '';
  let j = startIdx;
  while (
    j < tokens.length &&
    tokens[j].line === lineNum &&
    !(tokens[j].type === 'punct' && tokens[j].value === ';')
  ) {
    target += tokens[j].value;
    j += 1;
  }
  return { target: target.trim(), nextIdx: j };
}

function parseSql(filePath, rawText) {
  const tokens = scanCodeTokens(rawText, PROFILE_SQL);
  const specs = [];
  const seen = new Set();
  const len = tokens.length;

  for (let i = 0; i < len; i += 1) {
    const tok = tokens[i];
    if (!tok.atLineStart) continue;

    // \i or \ir
    if (
      tok.type === 'punct' &&
      tok.value === '\\' &&
      tokens[i + 1]?.type === 'ident' &&
      tokens[i + 1].line === tok.line &&
      (tokens[i + 1].value.toLowerCase() === 'i' || tokens[i + 1].value.toLowerCase() === 'ir')
    ) {
      const res = readSqlIncludeTarget(tokens, i + 2, tok.line);
      if (res.target) addUniqueSpec(specs, seen, `sql:${res.target}`);
      i = res.nextIdx - 1;
      continue;
    }

    // SOURCE path
    if (tok.type === 'ident' && tok.value.toUpperCase() === 'SOURCE') {
      const res = readSqlIncludeTarget(tokens, i + 1, tok.line);
      if (res.target) addUniqueSpec(specs, seen, `sql:${res.target}`);
      i = res.nextIdx - 1;
      continue;
    }

    // @path or @@path
    if (tok.type === 'punct' && tok.value === '@') {
      const argIdx =
        tokens[i + 1]?.type === 'punct' &&
        tokens[i + 1].value === '@' &&
        tokens[i + 1].line === tok.line
          ? i + 2
          : i + 1;
      const res = readSqlIncludeTarget(tokens, argIdx, tok.line);
      if (res.target) addUniqueSpec(specs, seen, `sql:${res.target}`);
      i = res.nextIdx - 1;
    }
  }

  return { specs };
}

function resolveSqlSpec(payload, fromPath, fileSet) {
  const fromDir = getDir(fromPath);
  const rel = resolveRelativePath(fromDir, payload);
  if (rel && fileSet.has(rel)) return [rel];
  if (rel && fileSet.has(`${rel}.sql`)) return [`${rel}.sql`];
  const rootRel = resolveRelativePath('', payload);
  if (rootRel && fileSet.has(rootRel)) return [rootRel];
  return [];
}

export { SQL_EXTENSIONS, parseSql, resolveSqlSpec };
