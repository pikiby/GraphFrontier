// C# (.cs, .csproj) namespace & using extractor & resolver built on scanCodeTokens & scanMarkup.
import { addUniqueSpec, getDir, resolveRelativePath } from '../scan-utils.js';
import { scanCodeTokens, scanMarkup } from '../scanner.js';

const CSHARP_EXTENSIONS = new Set(['cs', 'csproj']);

const PROFILE_CSHARP = {
  lineComments: ['//'],
  blockComments: [{ open: '/*', close: '*/', nested: false }],
  csharpVerbatimStrings: true,
  strings: ['"""', '"', "'"],
};

function parseCSharp(filePath, rawText, ext) {
  const specs = [];
  const seen = new Set();

  if (ext === 'csproj') {
    const { tags } = scanMarkup(rawText);
    for (const tag of tags) {
      if (tag.name === 'projectreference' && tag.attrs.include) {
        addUniqueSpec(specs, seen, `csproj:${tag.attrs.include.replaceAll('\\', '/')}`);
      }
    }
    return { specs };
  }

  const tokens = scanCodeTokens(rawText, PROFILE_CSHARP);
  const len = tokens.length;
  let ns = '';

  for (let i = 0; i < len; i += 1) {
    const tok = tokens[i];
    if (!tok.atLineStart || tok.type !== 'ident') continue;

    if (tok.value === 'namespace' && !ns) {
      let j = i + 1;
      let nsPath = '';
      while (
        j < len &&
        (tokens[j].type === 'ident' || (tokens[j].type === 'punct' && tokens[j].value === '.'))
      ) {
        nsPath += tokens[j].value;
        j += 1;
      }
      if (nsPath) ns = `cs:${nsPath}`;
      i = j - 1;
      continue;
    }

    let j = i;
    if (
      tok.value === 'global' &&
      tokens[j + 1]?.type === 'ident' &&
      tokens[j + 1].value === 'using'
    ) {
      j += 1;
    }
    if (tokens[j]?.type === 'ident' && tokens[j].value === 'using') {
      j += 1;
      if (tokens[j]?.type === 'ident' && tokens[j].value === 'static') j += 1;

      const stmtTokens = [];
      while (j < len && !(tokens[j].type === 'punct' && tokens[j].value === ';')) {
        stmtTokens.push(tokens[j]);
        j += 1;
      }
      if (tokens[j]?.type === 'punct' && tokens[j].value === ';') {
        const eqIdx = stmtTokens.findIndex((t) => t.type === 'punct' && t.value === '=');
        const start = eqIdx >= 0 ? eqIdx + 1 : 0;
        let usingNs = '';
        for (let k = start; k < stmtTokens.length; k += 1) {
          const st = stmtTokens[k];
          if (st.type === 'ident' || (st.type === 'punct' && st.value === '.')) {
            usingNs += st.value;
          } else {
            usingNs = '';
            break;
          }
        }
        if (usingNs) addUniqueSpec(specs, seen, `cs:${usingNs}`);
        i = j;
      }
    }
  }

  return { specs, ns };
}

function resolveCSharpSpec(kind, payload, fromPath, fileSet, csByNs) {
  if (kind === 'csproj') {
    const rel = resolveRelativePath(getDir(fromPath), payload);
    return rel && fileSet.has(rel) ? [rel] : [];
  }
  const direct = (csByNs.get(payload) || []).filter((p) => p !== fromPath);
  if (direct.length > 0) return direct;
  const dot = payload.lastIndexOf('.');
  if (dot > 0) {
    const parentNs = payload.slice(0, dot);
    return (csByNs.get(parentNs) || []).filter((p) => p !== fromPath);
  }
  return [];
}

export { CSHARP_EXTENSIONS, parseCSharp, resolveCSharpSpec };
