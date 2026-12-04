// Shared regex-free lexical and document scanners for all language and document extractors.

const ASCII_PUNCTUATION = new Set('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'.split(''));
const URL_SCHEMES = ['http://', 'https://', 'mailto:', 'ftp://', 'data:', 'tel:', 'obsidian://'];
const JS_REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'delete',
  'void',
  'typeof',
  'in',
  'of',
  'instanceof',
  'new',
  'yield',
  'await',
  'else',
  'do',
  'export',
  'default',
]);

function isSpace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v';
}

function isWhitespace(ch) {
  return isSpace(ch) || ch === '\n';
}

function isAsciiAlpha(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isAsciiDigit(ch) {
  return ch >= '0' && ch <= '9';
}

function isIdentStart(ch, extra = '') {
  if (!ch) return false;
  if (isAsciiAlpha(ch) || ch === '_') return true;
  if (extra && extra.includes(ch)) return true;
  return ch.codePointAt(0) >= 0x80;
}

function isIdentPart(ch, extra = '') {
  if (!ch) return false;
  if (isAsciiAlpha(ch) || isAsciiDigit(ch) || ch === '_') return true;
  if (extra && extra.includes(ch)) return true;
  return ch.codePointAt(0) >= 0x80;
}

function trimSpaces(str) {
  let start = 0;
  let end = str.length;
  while (start < end && isSpace(str[start])) start += 1;
  while (end > start && isSpace(str[end - 1])) end -= 1;
  return str.slice(start, end);
}

function collapseSpaces(str) {
  let out = '';
  let inGap = false;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (isWhitespace(ch)) {
      if (out.length > 0) inGap = true;
    } else {
      if (inGap) {
        out += ' ';
        inGap = false;
      }
      out += ch;
    }
  }
  return out;
}

function splitLines(src) {
  const text = String(src || '');
  const lines = [];
  let start = 0;
  let lineNum = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') {
      const rawEnd = i > start && text[i - 1] === '\r' ? i - 1 : i;
      lines.push({
        start,
        end: i,
        text: text.slice(start, rawEnd),
        lineNum,
      });
      start = i + 1;
      lineNum += 1;
    }
  }
  const rawEnd =
    text.length > start && text[text.length - 1] === '\r' ? text.length - 1 : text.length;
  lines.push({
    start,
    end: text.length,
    text: text.slice(start, rawEnd),
    lineNum,
  });
  return lines;
}

function startsWithCaseInsensitive(str, pos, needle) {
  if (!needle || pos < 0 || pos + needle.length > str.length) return false;
  return str.slice(pos, pos + needle.length).toLowerCase() === needle.toLowerCase();
}

function countNewlines(str, from, to) {
  let count = 0;
  for (let i = from; i < to; i += 1) {
    if (str[i] === '\n') count += 1;
  }
  return count;
}

function leadingIndentCols(lineText) {
  let cols = 0;
  let idx = 0;
  while (idx < lineText.length) {
    if (lineText[idx] === ' ') {
      cols += 1;
      idx += 1;
    } else if (lineText[idx] === '\t') {
      cols += 4 - (cols % 4);
      idx += 1;
    } else {
      break;
    }
  }
  return { cols, idx };
}

function hasAsciiScheme(str) {
  const colon = str.indexOf(':');
  if (colon <= 0) return false;
  if (!isAsciiAlpha(str[0])) return false;
  for (let i = 1; i < colon; i += 1) {
    const ch = str[i];
    if (!isAsciiAlpha(ch) && !isAsciiDigit(ch) && ch !== '+' && ch !== '.' && ch !== '-') {
      return false;
    }
  }
  return true;
}

function isUrlPrefixAt(str, pos) {
  for (let s = 0; s < URL_SCHEMES.length; s += 1) {
    if (startsWithCaseInsensitive(str, pos, URL_SCHEMES[s])) {
      return URL_SCHEMES[s];
    }
  }
  return '';
}

function decodeEscapeChar(ch) {
  if (ch === 'n') return '\n';
  if (ch === 'r') return '\r';
  if (ch === 't') return '\t';
  if (ch === '0') return '\0';
  return ch;
}

function normalizeStringRules(strings) {
  if (!Array.isArray(strings)) return [];
  const rules = strings.map((item) => {
    if (typeof item === 'string') {
      return {
        open: item,
        close: item,
        escape: '\\',
        multiline: item.length > 1,
        doubleCloseEscape: false,
      };
    }
    return {
      open: item.open,
      close: item.close ?? item.open,
      escape: item.escape === undefined ? '\\' : item.escape,
      multiline: item.multiline !== undefined ? !!item.multiline : item.open.length > 1,
      doubleCloseEscape: !!item.doubleCloseEscape,
    };
  });
  rules.sort((a, b) => b.open.length - a.open.length);
  return rules;
}

function normalizeBlockComments(blockComments) {
  if (!Array.isArray(blockComments)) return [];
  return blockComments.map((item) => {
    if (Array.isArray(item)) {
      return { open: item[0], close: item[1], nested: !!item[2] };
    }
    return { open: item.open, close: item.close, nested: !!item.nested };
  });
}

function tryReadRuleString(src, pos, rule) {
  const len = src.length;
  let i = pos + rule.open.length;
  let value = '';
  let linesAdded = 0;

  while (i < len) {
    const ch = src[i];
    if (src.startsWith(rule.close, i)) {
      if (rule.doubleCloseEscape && src.startsWith(rule.close, i + rule.close.length)) {
        value += rule.close;
        i += rule.close.length * 2;
        continue;
      }
      return {
        nextPos: i + rule.close.length,
        value,
        linesAdded,
        closed: true,
      };
    }

    if (rule.escape && ch === rule.escape && i + 1 < len) {
      const next = src[i + 1];
      if (next === '\r' && src[i + 2] === '\n') {
        linesAdded += 1;
        i += 3;
        continue;
      }
      if (next === '\n') {
        linesAdded += 1;
        i += 2;
        continue;
      }
      value += decodeEscapeChar(next);
      i += 2;
      continue;
    }

    if (ch === '\n' || ch === '\r') {
      if (!rule.multiline) {
        return {
          nextPos: i,
          value,
          linesAdded,
          closed: false,
        };
      }
      if (ch === '\n') linesAdded += 1;
    }

    value += ch;
    i += 1;
  }

  return {
    nextPos: len,
    value,
    linesAdded,
    closed: false,
  };
}

function tryReadRustRawString(src, pos) {
  const len = src.length;
  let i = pos;
  if (src[i] === 'b' || src[i] === 'c') i += 1;
  if (src[i] !== 'r') return null;
  i += 1;
  let hashes = 0;
  while (i < len && src[i] === '#') {
    hashes += 1;
    i += 1;
  }
  if (src[i] !== '"') return null;
  i += 1;
  const contentStart = i;
  let linesAdded = 0;
  while (i < len) {
    if (src[i] === '\n') linesAdded += 1;
    if (src[i] === '"') {
      let matched = 0;
      while (matched < hashes && src[i + 1 + matched] === '#') matched += 1;
      if (matched === hashes) {
        return {
          nextPos: i + 1 + hashes,
          value: src.slice(contentStart, i),
          linesAdded,
        };
      }
    }
    i += 1;
  }
  return {
    nextPos: len,
    value: src.slice(contentStart),
    linesAdded,
  };
}

function tryReadRustLifetimeOrChar(src, pos) {
  if (src[pos] !== "'" || pos + 1 >= src.length) return null;
  const len = src.length;

  // Escaped char literal '\x' or '\u{...}'
  if (src[pos + 1] === '\\') {
    let i = pos + 2;
    while (i < len && src[i] !== "'" && src[i] !== '\n' && src[i] !== '\r' && i - pos < 12) {
      i += 1;
    }
    if (i < len && src[i] === "'") {
      return {
        type: 'string',
        quote: "'",
        nextPos: i + 1,
        value: src.slice(pos + 1, i),
      };
    }
    return null;
  }

  // Single char literal 'x'
  if (pos + 2 < len && src[pos + 1] !== "'" && src[pos + 2] === "'") {
    return {
      type: 'string',
      quote: "'",
      nextPos: pos + 3,
      value: src[pos + 1],
    };
  }

  // Lifetime 'a / 'static
  if (isIdentStart(src[pos + 1])) {
    let i = pos + 2;
    while (i < len && isIdentPart(src[i])) i += 1;
    return {
      type: 'lifetime',
      nextPos: i,
      value: src.slice(pos + 1, i),
    };
  }

  return null;
}

function tryReadCppRawString(src, pos) {
  let i = pos;
  if (src.startsWith('u8R"', i)) i += 3;
  else if (src.startsWith('uR"', i) || src.startsWith('UR"', i) || src.startsWith('LR"', i)) i += 2;
  else if (src.startsWith('R"', i)) i += 1;
  else return null;

  i += 1; // skip '"'
  const delimStart = i;
  while (i < src.length && src[i] !== '(' && !isWhitespace(src[i]) && i - delimStart <= 16) {
    i += 1;
  }
  if (src[i] !== '(') return null;
  const delim = src.slice(delimStart, i);
  const closeMarker = ')' + delim + '"';
  const contentStart = i + 1;
  const closeIdx = src.indexOf(closeMarker, contentStart);
  if (closeIdx === -1) {
    return {
      nextPos: src.length,
      value: src.slice(contentStart),
      linesAdded: countNewlines(src, contentStart, src.length),
    };
  }
  return {
    nextPos: closeIdx + closeMarker.length,
    value: src.slice(contentStart, closeIdx),
    linesAdded: countNewlines(src, contentStart, closeIdx),
  };
}

function tryReadCsharpVerbatimString(src, pos) {
  let offset = -1;
  if (src.startsWith('@$"', pos) || src.startsWith('$@"', pos)) offset = 2;
  else if (src.startsWith('@"', pos)) offset = 1;
  if (offset < 0) return null;

  const res = tryReadRuleString(src, pos + offset, {
    open: '"',
    close: '"',
    escape: '',
    multiline: true,
    doubleCloseEscape: true,
  });
  return res;
}

function canStartJsRegex(tokens, prevWasPostfixUpdate) {
  if (tokens.length === 0) return true;
  if (prevWasPostfixUpdate) return false;
  const prev = tokens[tokens.length - 1];
  if (prev.type === 'punct') {
    return prev.value !== ')' && prev.value !== ']' && prev.value !== '}';
  }
  if (prev.type === 'ident') {
    const beforePrev = tokens[tokens.length - 2];
    if (beforePrev?.type === 'punct' && beforePrev.value === '.') return false;
    return JS_REGEX_PREFIX_KEYWORDS.has(prev.value);
  }
  return false;
}

function tryReadJsRegexLiteral(src, pos) {
  const len = src.length;
  let i = pos + 1;
  let inClass = false;
  while (i < len) {
    const ch = src[i];
    if (ch === '\n' || ch === '\r') return null;
    if (ch === '\\') {
      if (i + 1 >= len || src[i + 1] === '\n' || src[i + 1] === '\r') return null;
      i += 2;
      continue;
    }
    if (ch === '[') {
      inClass = true;
    } else if (ch === ']') {
      inClass = false;
    } else if (ch === '/' && !inClass) {
      i += 1;
      while (i < len && isAsciiAlpha(src[i])) i += 1;
      return {
        nextPos: i,
        value: src.slice(pos, i),
      };
    }
    i += 1;
  }
  return null;
}

function isPythonStringPrefix(src, pos, extra) {
  const ch = src[pos];
  if (!isAsciiAlpha(ch)) return -1;
  if (pos > 0 && isIdentPart(src[pos - 1], extra)) return -1;
  const one = ch.toLowerCase();
  const next = src[pos + 1] || '';
  if (
    (one === 'r' || one === 'f' || one === 'b' || one === 'u') &&
    (next === '"' || next === "'")
  ) {
    return pos + 1;
  }
  const two = src.slice(pos, pos + 2).toLowerCase();
  if (
    (two === 'rf' || two === 'fr' || two === 'rb' || two === 'br') &&
    (src[pos + 2] === '"' || src[pos + 2] === "'")
  ) {
    return pos + 2;
  }
  return -1;
}

/**
 * Single-pass, table-driven regex-free tokenizer for source files.
 */
function scanCodeTokens(src, profile = {}) {
  const text = String(src || '');
  const len = text.length;
  const lineComments = Array.isArray(profile.lineComments) ? profile.lineComments : [];
  const blockComments = normalizeBlockComments(profile.blockComments);
  const stringRules = normalizeStringRules(profile.strings);
  const identExtra = typeof profile.identExtra === 'string' ? profile.identExtra : '';

  const tokens = [];
  let pos = 0;
  let line = 1;
  let lastTokenLine = 0;
  let lastTokenEnd = -1;
  let braceDepth = 0;
  let prevWasPostfixUpdate = false;

  function emitToken(token) {
    const atLineStart = token.line !== lastTokenLine;
    lastTokenLine = token.line;
    tokens.push({ ...token, atLineStart });
  }

  function scanRange(stopAtTemplateBraceClose, initialBraceDepth) {
    while (pos < len) {
      const ch = text[pos];

      if (ch === '\n') {
        line += 1;
        pos += 1;
        continue;
      }

      if (isSpace(ch)) {
        pos += 1;
        continue;
      }

      if (profile.backslashLineContinuation && ch === '\\') {
        if (text[pos + 1] === '\n') {
          line += 1;
          pos += 2;
          continue;
        }
        if (text[pos + 1] === '\r' && text[pos + 2] === '\n') {
          line += 1;
          pos += 3;
          continue;
        }
      }

      // Ruby =begin ... =end block comment at line start
      if (
        profile.rubyLineBlockComment &&
        (pos === 0 || text[pos - 1] === '\n') &&
        text.startsWith('=begin', pos) &&
        (pos + 6 >= len || isWhitespace(text[pos + 6]))
      ) {
        pos += 6;
        while (pos < len) {
          if (text[pos] === '\n') {
            line += 1;
            pos += 1;
            if (text.startsWith('=end', pos) && (pos + 4 >= len || isWhitespace(text[pos + 4]))) {
              while (pos < len && text[pos] !== '\n') pos += 1;
              break;
            }
            continue;
          }
          pos += 1;
        }
        prevWasPostfixUpdate = false;
        lastTokenEnd = pos;
        continue;
      }

      // Block comments
      let skippedBlock = false;
      for (let b = 0; b < blockComments.length; b += 1) {
        const rule = blockComments[b];
        if (!text.startsWith(rule.open, pos)) continue;
        pos += rule.open.length;
        let depth = 1;
        while (pos < len && depth > 0) {
          if (rule.nested && text.startsWith(rule.open, pos)) {
            depth += 1;
            pos += rule.open.length;
            continue;
          }
          if (text.startsWith(rule.close, pos)) {
            depth -= 1;
            pos += rule.close.length;
            continue;
          }
          if (text[pos] === '\n') line += 1;
          pos += 1;
        }
        prevWasPostfixUpdate = false;
        lastTokenEnd = pos;
        skippedBlock = true;
        break;
      }
      if (skippedBlock) continue;

      // Line comments
      let skippedLine = false;
      for (let c = 0; c < lineComments.length; c += 1) {
        const marker = lineComments[c];
        if (!text.startsWith(marker, pos)) continue;
        if (marker === '#' && profile.hashSkipNext && text[pos + 1] === profile.hashSkipNext) {
          continue;
        }
        if (marker === '#' && profile.hashBoundary && pos > 0 && !isWhitespace(text[pos - 1])) {
          continue;
        }
        pos += marker.length;
        while (pos < len && text[pos] !== '\n') pos += 1;
        prevWasPostfixUpdate = false;
        lastTokenEnd = pos;
        skippedLine = true;
        break;
      }
      if (skippedLine) continue;

      // JS regex literal vs division
      if (
        profile.jsRegexLiterals &&
        ch === '/' &&
        text[pos + 1] !== '/' &&
        text[pos + 1] !== '*' &&
        canStartJsRegex(tokens, prevWasPostfixUpdate)
      ) {
        const rx = tryReadJsRegexLiteral(text, pos);
        if (rx) {
          emitToken({ type: 'regex', value: rx.value, line });
          pos = rx.nextPos;
          prevWasPostfixUpdate = false;
          lastTokenEnd = pos;
          continue;
        }
      }

      // Rust raw strings (r#"..."#, br#"..."#)
      if (
        profile.rustRawStrings &&
        (ch === 'r' || ch === 'b' || ch === 'c') &&
        (pos === 0 || !isIdentPart(text[pos - 1], identExtra))
      ) {
        const rawStr = tryReadRustRawString(text, pos);
        if (rawStr) {
          emitToken({ type: 'string', value: rawStr.value, raw: true, quote: '"', line });
          line += rawStr.linesAdded;
          pos = rawStr.nextPos;
          prevWasPostfixUpdate = false;
          lastTokenEnd = pos;
          continue;
        }
      }

      // Rust lifetimes ('a) vs char literals ('x')
      if (profile.rustLifetimes && ch === "'") {
        const life = tryReadRustLifetimeOrChar(text, pos);
        if (life) {
          emitToken({
            type: life.type,
            value: life.value,
            ...(life.quote ? { quote: life.quote } : {}),
            line,
          });
          pos = life.nextPos;
          prevWasPostfixUpdate = false;
          lastTokenEnd = pos;
          continue;
        }
      }

      // C++ raw strings R"delim(...)delim"
      if (
        profile.cppRawStrings &&
        (ch === 'R' || ch === 'u' || ch === 'U' || ch === 'L') &&
        (pos === 0 || !isIdentPart(text[pos - 1], identExtra))
      ) {
        const cppRaw = tryReadCppRawString(text, pos);
        if (cppRaw) {
          emitToken({ type: 'string', value: cppRaw.value, raw: true, quote: '"', line });
          line += cppRaw.linesAdded;
          pos = cppRaw.nextPos;
          prevWasPostfixUpdate = false;
          lastTokenEnd = pos;
          continue;
        }
      }

      // C# verbatim strings @"..." / $@"..."
      if (profile.csharpVerbatimStrings && (ch === '@' || ch === '$')) {
        const csVerb = tryReadCsharpVerbatimString(text, pos);
        if (csVerb) {
          emitToken({ type: 'string', value: csVerb.value, raw: true, quote: '"', line });
          line += csVerb.linesAdded;
          pos = csVerb.nextPos;
          prevWasPostfixUpdate = false;
          lastTokenEnd = pos;
          continue;
        }
      }

      // Python prefixed strings r'...', f"...", rb"""..."""
      if (profile.pythonPrefixes) {
        const quoteStart = isPythonStringPrefix(text, pos, identExtra);
        if (quoteStart !== -1) {
          const isRaw = text.slice(pos, quoteStart).toLowerCase().includes('r');
          const matchedRule = stringRules.find((r) => text.startsWith(r.open, quoteStart));
          if (matchedRule) {
            const ruleCopy = isRaw ? { ...matchedRule, escape: '' } : matchedRule;
            const res = tryReadRuleString(text, quoteStart, ruleCopy);
            emitToken({
              type: 'string',
              value: res.value,
              quote: ruleCopy.open,
              raw: isRaw,
              line,
            });
            line += res.linesAdded;
            pos = res.nextPos;
            prevWasPostfixUpdate = false;
            lastTokenEnd = pos;
            continue;
          }
        }
      }

      // JS template literals (`...${expr}...`)
      if (profile.jsTemplateLiterals && ch === '`') {
        const startLine = line;
        pos += 1;
        let value = '';
        let sawInterp = false;
        while (pos < len) {
          const tc = text[pos];
          if (tc === '`') {
            pos += 1;
            if (!sawInterp) {
              emitToken({ type: 'string', value, quote: '`', line: startLine });
            }
            break;
          }
          if (tc === '\\' && pos + 1 < len) {
            const next = text[pos + 1];
            if (next === '\r' && text[pos + 2] === '\n') {
              line += 1;
              pos += 3;
            } else if (next === '\n') {
              line += 1;
              pos += 2;
            } else {
              value += decodeEscapeChar(next);
              pos += 2;
            }
            continue;
          }
          if (tc === '$' && text[pos + 1] === '{') {
            sawInterp = true;
            emitToken({ type: 'punct', value: '${', line });
            pos += 2;
            const savedDepth = braceDepth;
            braceDepth += 1;
            prevWasPostfixUpdate = false;
            lastTokenEnd = pos;
            scanRange(true, savedDepth);
            braceDepth = savedDepth;
            continue;
          }
          if (tc === '\n') line += 1;
          value += tc;
          pos += 1;
        }
        prevWasPostfixUpdate = false;
        lastTokenEnd = pos;
        continue;
      }

      // Profiled string rules
      let matchedString = false;
      for (let s = 0; s < stringRules.length; s += 1) {
        const rule = stringRules[s];
        if (!text.startsWith(rule.open, pos)) continue;
        const startLine = line;
        const res = tryReadRuleString(text, pos, rule);
        emitToken({ type: 'string', value: res.value, quote: rule.open, line: startLine });
        line += res.linesAdded;
        pos = res.nextPos;
        prevWasPostfixUpdate = false;
        lastTokenEnd = pos;
        matchedString = true;
        break;
      }
      if (matchedString) continue;

      // Identifiers (and digits when starting an alphanumeric run)
      if (isIdentStart(ch, identExtra) || isAsciiDigit(ch)) {
        const start = pos;
        pos += 1;
        while (pos < len && isIdentPart(text[pos], identExtra)) pos += 1;
        emitToken({ type: 'ident', value: text.slice(start, pos), line });
        prevWasPostfixUpdate = false;
        lastTokenEnd = pos;
        continue;
      }

      // Closing template expression brace
      if (ch === '{') {
        braceDepth += 1;
      } else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (stopAtTemplateBraceClose && braceDepth === initialBraceDepth) {
          emitToken({ type: 'punct', value: '}', line });
          pos += 1;
          prevWasPostfixUpdate = false;
          lastTokenEnd = pos;
          return;
        }
      }

      // Combined :: and => punctuators
      if ((ch === ':' && text[pos + 1] === ':') || (ch === '=' && text[pos + 1] === '>')) {
        emitToken({ type: 'punct', value: text.slice(pos, pos + 2), line });
        pos += 2;
        prevWasPostfixUpdate = false;
        lastTokenEnd = pos;
        continue;
      }

      // Single-char punctuator
      const prev = tokens[tokens.length - 1];
      const isAdjSame = pos === lastTokenEnd && prev?.type === 'punct' && prev.value === ch;
      emitToken({ type: 'punct', value: ch, line });
      prevWasPostfixUpdate = (ch === '+' || ch === '-') && isAdjSame;
      pos += 1;
      lastTokenEnd = pos;

      // CSS unquoted url(...) argument -> emit as string token
      if (
        profile.cssUrls &&
        ch === '(' &&
        prev?.type === 'ident' &&
        prev.value.toLowerCase() === 'url'
      ) {
        while (pos < len && isSpace(text[pos])) pos += 1;
        if (pos < len && text[pos] !== '"' && text[pos] !== "'" && text[pos] !== ')') {
          const urlStart = pos;
          while (pos < len && !isWhitespace(text[pos]) && text[pos] !== ')') {
            pos += 1;
          }
          const urlVal = text.slice(urlStart, pos);
          if (urlVal) {
            emitToken({ type: 'string', value: urlVal, quote: '', line });
            lastTokenEnd = pos;
          }
        }
      }
    }
  }

  scanRange(false, 0);
  return tokens;
}

/**
 * Single-pass character-level HTML/XML/SFC tag and <script>/<style> block scanner.
 */
function scanMarkup(src) {
  const text = String(src || '');
  const len = text.length;
  const tags = [];
  const blocks = [];
  let i = 0;

  while (i < len) {
    if (text[i] !== '<') {
      i += 1;
      continue;
    }

    if (text.startsWith('<!--', i)) {
      const close = text.indexOf('-->', i + 4);
      i = close === -1 ? len : close + 3;
      continue;
    }

    if (text.startsWith('<![CDATA[', i)) {
      const close = text.indexOf(']]>', i + 9);
      i = close === -1 ? len : close + 3;
      continue;
    }

    if (text[i + 1] === '/' || text[i + 1] === '!' || text[i + 1] === '?') {
      while (i < len && text[i] !== '>') i += 1;
      if (text[i] === '>') i += 1;
      continue;
    }

    i += 1;
    const nameStart = i;
    while (
      i < len &&
      !isWhitespace(text[i]) &&
      text[i] !== '>' &&
      text[i] !== '/' &&
      text[i] !== '<'
    ) {
      i += 1;
    }
    const rawName = text.slice(nameStart, i);
    if (!rawName || (!isAsciiAlpha(rawName[0]) && rawName[0] !== '_')) {
      continue;
    }
    const name = rawName.toLowerCase();
    const attrs = {};
    let selfClosing = false;

    while (i < len) {
      while (i < len && isWhitespace(text[i])) i += 1;
      if (i >= len) break;
      if (text[i] === '>') {
        i += 1;
        break;
      }
      if (text[i] === '/' && text[i + 1] === '>') {
        selfClosing = true;
        i += 2;
        break;
      }
      const attrStart = i;
      while (
        i < len &&
        !isWhitespace(text[i]) &&
        text[i] !== '=' &&
        text[i] !== '>' &&
        text[i] !== '/'
      ) {
        i += 1;
      }
      const attrName = text.slice(attrStart, i).toLowerCase();
      if (!attrName) {
        i += 1;
        continue;
      }
      while (i < len && isWhitespace(text[i])) i += 1;
      let attrValue = '';
      if (text[i] === '=') {
        i += 1;
        while (i < len && isWhitespace(text[i])) i += 1;
        if (text[i] === '"' || text[i] === "'") {
          const quote = text[i];
          i += 1;
          const valStart = i;
          while (i < len && text[i] !== quote) i += 1;
          attrValue = text.slice(valStart, i);
          if (text[i] === quote) i += 1;
        } else {
          const valStart = i;
          while (
            i < len &&
            !isWhitespace(text[i]) &&
            text[i] !== '>' &&
            !(text[i] === '/' && text[i + 1] === '>')
          ) {
            i += 1;
          }
          attrValue = text.slice(valStart, i);
        }
      }
      attrs[attrName] = attrValue;
    }

    tags.push({ name, attrs, selfClosing });

    if (!selfClosing && (name === 'script' || name === 'style' || name === 'template')) {
      if (name === 'script' || name === 'style') {
        const contentStart = i;
        const closeNeedle = '</' + name;
        let closePos = -1;
        let search = i;
        while (search < len) {
          if (text[search] === '<' && startsWithCaseInsensitive(text, search, closeNeedle)) {
            const after = text[search + closeNeedle.length];
            if (!after || after === '>' || isWhitespace(after)) {
              closePos = search;
              break;
            }
          }
          search += 1;
        }
        if (closePos === -1) {
          blocks.push({ name, attrs, content: text.slice(contentStart) });
          i = len;
        } else {
          blocks.push({ name, attrs, content: text.slice(contentStart, closePos) });
          i = closePos + closeNeedle.length;
          while (i < len && text[i] !== '>') i += 1;
          if (text[i] === '>') i += 1;
        }
      }
    }
  }

  return { tags, blocks };
}

function stripYamlComment(lineText) {
  let quote = '';
  for (let i = 0; i < lineText.length; i += 1) {
    const ch = lineText[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 1;
        continue;
      }
      if (quote === "'" && ch === "'" && lineText[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#' && (i === 0 || isSpace(lineText[i - 1]))) {
      return trimSpaces(lineText.slice(0, i));
    }
  }
  return trimSpaces(lineText);
}

function unquoteYamlScalar(raw) {
  const trimmed = trimSpaces(raw);
  if (trimmed.length >= 2) {
    if (trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') {
      let out = '';
      for (let i = 1; i < trimmed.length - 1; i += 1) {
        if (trimmed[i] === '\\' && i + 1 < trimmed.length - 1) {
          out += decodeEscapeChar(trimmed[i + 1]);
          i += 1;
        } else {
          out += trimmed[i];
        }
      }
      return out;
    }
    if (trimmed[0] === "'" && trimmed[trimmed.length - 1] === "'") {
      let out = '';
      for (let i = 1; i < trimmed.length - 1; i += 1) {
        if (trimmed[i] === "'" && trimmed[i + 1] === "'") {
          out += "'";
          i += 1;
        } else {
          out += trimmed[i];
        }
      }
      return out;
    }
  }
  return trimmed;
}

function parseYamlScalar(raw) {
  const clean = stripYamlComment(raw);
  if (!clean) return '';
  if (
    (clean[0] === '"' && clean[clean.length - 1] === '"') ||
    (clean[0] === "'" && clean[clean.length - 1] === "'")
  ) {
    return unquoteYamlScalar(clean);
  }
  const lower = clean.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (lower === 'null' || clean === '~') return null;

  let numCheck = clean[0] === '-' ? clean.slice(1) : clean;
  if (numCheck.length > 0 && numCheck !== '.') {
    let dots = 0;
    let isNum = true;
    for (let i = 0; i < numCheck.length; i += 1) {
      if (numCheck[i] === '.') {
        dots += 1;
        if (dots > 1) isNum = false;
      } else if (!isAsciiDigit(numCheck[i])) {
        isNum = false;
      }
    }
    if (isNum) {
      const parsed = Number(clean);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return clean;
}

function parseYamlInlineList(raw) {
  const inner = raw.slice(1, -1);
  const items = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === '\\' && i + 1 < inner.length) {
        cur += inner[i + 1];
        i += 1;
        continue;
      }
      if (quote === "'" && ch === "'" && inner[i + 1] === "'") {
        cur += "'";
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      if (trimSpaces(cur)) items.push(parseYamlScalar(cur));
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (trimSpaces(cur)) items.push(parseYamlScalar(cur));
  return items;
}

function isYamlBlockScalar(rawVal) {
  if (!rawVal || (rawVal[0] !== '|' && rawVal[0] !== '>')) return false;
  for (let i = 1; i < rawVal.length; i += 1) {
    const ch = rawVal[i];
    if (ch !== '-' && ch !== '+' && !isAsciiDigit(ch)) return false;
  }
  return true;
}

function findYamlKeyColon(lineText) {
  let quote = '';
  for (let i = 0; i < lineText.length; i += 1) {
    const ch = lineText[i];
    if (quote) {
      if (quote === '"' && ch === '\\') i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ':' && (i + 1 === lineText.length || isSpace(lineText[i + 1]))) return i;
  }
  return -1;
}

function extractYamlBlockScalar(lines, startIdx, parentIndent, styleChar) {
  const out = [];
  let contentIndent = -1;
  let i = startIdx;
  while (i < lines.length) {
    const lineText = lines[i].text;
    const trimmed = trimSpaces(lineText);
    if (!trimmed) {
      out.push('');
      i += 1;
      continue;
    }
    const { cols } = leadingIndentCols(lineText);
    if (cols <= parentIndent) break;
    if (contentIndent === -1) contentIndent = cols;
    out.push(lineText.slice(Math.min(contentIndent, lineText.length)));
    i += 1;
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return {
    value: styleChar === '>' ? collapseSpaces(out.join(' ')) : out.join('\n'),
    nextIdx: i,
  };
}

/**
 * Indentation-aware regex-free YAML block parser supporting nested maps,
 * inline lists, `- item` block lists, and `|` / `>` multiline block scalars.
 */
function parseYamlLines(lines, startIdx = 0, baseIndent = -1) {
  const obj = {};
  let i = startIdx;

  while (i < lines.length) {
    const lineText = lines[i].text;
    const trimmed = trimSpaces(lineText);
    if (!trimmed || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    const { cols } = leadingIndentCols(lineText);
    if (cols <= baseIndent) break;

    if (trimmed.startsWith('- ') || trimmed === '-') {
      // List without an owning key belongs to parent; stop block map parsing.
      break;
    }

    const colon = findYamlKeyColon(trimmed);
    if (colon <= 0) {
      i += 1;
      continue;
    }

    const key = unquoteYamlScalar(trimmed.slice(0, colon));
    const valRaw = stripYamlComment(trimmed.slice(colon + 1));

    if (!valRaw) {
      // Peek ahead past blank/comment lines to distinguish list vs nested map
      let peek = i + 1;
      while (peek < lines.length) {
        const pTrim = trimSpaces(lines[peek].text);
        if (pTrim && !pTrim.startsWith('#')) break;
        peek += 1;
      }
      if (peek < lines.length) {
        const pTrim = trimSpaces(lines[peek].text);
        const { cols: pCols } = leadingIndentCols(lines[peek].text);
        if (pCols > cols && (pTrim.startsWith('- ') || pTrim === '-')) {
          const arr = [];
          i = peek;
          while (i < lines.length) {
            const itemTrim = trimSpaces(lines[i].text);
            if (!itemTrim || itemTrim.startsWith('#')) {
              i += 1;
              continue;
            }
            const { cols: iCols } = leadingIndentCols(lines[i].text);
            if (iCols < pCols) break;
            if (!itemTrim.startsWith('- ') && itemTrim !== '-') break;
            const itemRaw = itemTrim === '-' ? '' : trimSpaces(itemTrim.slice(2));
            if (itemRaw) arr.push(parseYamlScalar(itemRaw));
            i += 1;
          }
          obj[key] = arr;
          continue;
        }
        if (pCols > cols) {
          const nested = parseYamlLines(lines, peek, cols);
          obj[key] = nested.value;
          i = nested.nextIdx;
          continue;
        }
      }
      obj[key] = null;
      i += 1;
      continue;
    }

    if (isYamlBlockScalar(valRaw)) {
      const block = extractYamlBlockScalar(lines, i + 1, cols, valRaw[0]);
      obj[key] = block.value;
      i = block.nextIdx;
      continue;
    }

    if (valRaw.startsWith('[') && valRaw.endsWith(']')) {
      obj[key] = parseYamlInlineList(valRaw);
    } else {
      obj[key] = parseYamlScalar(valRaw);
    }
    i += 1;
  }

  return { value: obj, nextIdx: i };
}

/**
 * Extracts non-block-scalar YAML key/value entries (line-aware) for config scanning.
 */
function scanYamlEntries(src) {
  const lines = splitLines(src);
  const entries = [];
  let i = 0;

  while (i < lines.length) {
    const lineText = lines[i].text;
    const trimmed = trimSpaces(lineText);
    if (!trimmed || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    const { cols } = leadingIndentCols(lineText);
    const colon = findYamlKeyColon(trimmed);
    if (colon <= 0) {
      i += 1;
      continue;
    }
    const key = unquoteYamlScalar(trimmed.slice(0, colon));
    const valRaw = stripYamlComment(trimmed.slice(colon + 1));

    if (isYamlBlockScalar(valRaw)) {
      const block = extractYamlBlockScalar(lines, i + 1, cols, valRaw[0]);
      i = block.nextIdx;
      continue;
    }

    if (valRaw) {
      const val = valRaw.startsWith('[') && valRaw.endsWith(']') ? '' : unquoteYamlScalar(valRaw);
      if (val) entries.push({ key, value: val, line: lines[i].lineNum });
    }
    i += 1;
  }

  return entries;
}

function collectWikilinksFromString(str, outLinks) {
  let i = 0;
  while (i < str.length) {
    if (str[i] === '\\' && i + 1 < str.length) {
      i += 2;
      continue;
    }
    const isEmbed = str[i] === '!' && str.startsWith('[[', i + 1);
    if (isEmbed || str.startsWith('[[', i)) {
      const start = isEmbed ? i + 3 : i + 2;
      let end = start;
      while (end < str.length && str[end] !== '\n') {
        if (str[end] === '\\' && end + 1 < str.length) {
          end += 2;
          continue;
        }
        if (str[end] === ']' && str[end + 1] === ']') {
          const target = trimSpaces(str.slice(start, end));
          if (target) outLinks.push({ rawTarget: target, kind: 'wiki' });
          i = end + 2;
          break;
        }
        end += 1;
      }
      if (i <= start) i += 2;
    } else {
      i += 1;
    }
  }
}

function collectFrontmatterWikilinks(value, outLinks) {
  if (typeof value === 'string') {
    collectWikilinksFromString(value, outLinks);
  } else if (Array.isArray(value)) {
    for (const item of value) collectFrontmatterWikilinks(item, outLinks);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectFrontmatterWikilinks(item, outLinks);
  }
}

function normalizeRefLabel(label) {
  return collapseSpaces(label).toLowerCase();
}

function isListMarkerLine(trimmed) {
  if (!trimmed) return false;
  if ((trimmed[0] === '-' || trimmed[0] === '*' || trimmed[0] === '+') && isSpace(trimmed[1])) {
    return true;
  }
  let idx = 0;
  while (idx < trimmed.length && idx < 9 && isAsciiDigit(trimmed[idx])) idx += 1;
  return idx > 0 && (trimmed[idx] === '.' || trimmed[idx] === ')') && isSpace(trimmed[idx + 1]);
}

function parseAtxHeading(trimmed) {
  let level = 0;
  while (level < trimmed.length && level < 7 && trimmed[level] === '#') level += 1;
  if (level === 0 || level > 6) return null;
  if (level < trimmed.length && !isSpace(trimmed[level])) return null;
  let heading = trimSpaces(trimmed.slice(level));
  let end = heading.length;
  while (end > 0 && heading[end - 1] === '#') end -= 1;
  if (end < heading.length && (end === 0 || isSpace(heading[end - 1]))) {
    heading = trimSpaces(heading.slice(0, end));
  }
  return { heading, level };
}

function parseRefDefLine(lines, index) {
  const raw = lines[index].text;
  const { cols, idx } = leadingIndentCols(raw);
  if (cols > 3 || raw[idx] !== '[') return null;

  let i = idx + 1;
  let label = '';
  let closed = false;
  while (i < raw.length) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      label += raw[i] + raw[i + 1];
      i += 2;
      continue;
    }
    if (raw[i] === ']') {
      closed = true;
      break;
    }
    if (raw[i] === '[') return null;
    label += raw[i];
    i += 1;
  }
  if (!closed || !trimSpaces(label) || raw[i + 1] !== ':') return null;

  let rest = trimSpaces(raw.slice(i + 2));
  let consumedLines = 1;
  if (!rest && index + 1 < lines.length) {
    const nextTrimmed = trimSpaces(lines[index + 1].text);
    if (nextTrimmed) {
      rest = nextTrimmed;
      consumedLines = 2;
    }
  }
  if (!rest) return null;

  let dest = '';
  let after = '';
  if (rest[0] === '<') {
    let k = 1;
    while (k < rest.length) {
      if (rest[k] === '\\' && k + 1 < rest.length) {
        dest += rest[k + 1];
        k += 2;
        continue;
      }
      if (rest[k] === '>') {
        after = trimSpaces(rest.slice(k + 1));
        break;
      }
      if (rest[k] === '<') return null;
      dest += rest[k];
      k += 1;
    }
    if (k >= rest.length) return null;
  } else {
    let k = 0;
    let depth = 0;
    while (k < rest.length && !isSpace(rest[k])) {
      if (rest[k] === '\\' && k + 1 < rest.length) {
        dest += rest[k + 1];
        k += 2;
        continue;
      }
      if (rest[k] === '(') depth += 1;
      else if (rest[k] === ')') {
        if (depth === 0) break;
        depth -= 1;
      }
      dest += rest[k];
      k += 1;
    }
    after = trimSpaces(rest.slice(k));
  }

  if (after) {
    const q = after[0];
    const closer = q === '(' ? ')' : q === '"' || q === "'" ? q : '';
    if (!closer || !after.endsWith(closer)) return null;
  }

  return dest ? { key: normalizeRefLabel(label), dest, consumedLines } : null;
}

function unescapeAsciiPunct(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === '\\' && i + 1 < str.length && ASCII_PUNCTUATION.has(str[i + 1])) {
      out += str[i + 1];
      i += 1;
    } else {
      out += str[i];
    }
  }
  return out;
}

function findInlineBacktickClose(text, startPos, tickCount) {
  const len = text.length;
  let i = startPos + tickCount;
  while (i < len) {
    if (text[i] === '`') {
      let run = 0;
      while (i + run < len && text[i + run] === '`') run += 1;
      if (run === tickCount) return i + run;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function findBalancedBracketEnd(text, openPos) {
  const len = text.length;
  let i = openPos + 1;
  let depth = 1;
  while (i < len) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let run = 0;
      while (i + run < len && text[i + run] === '`') run += 1;
      const closeCode = findInlineBacktickClose(text, i, run);
      i = closeCode !== -1 ? closeCode : i + run;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function parseBalancedMarkdownDest(text, openParenPos) {
  const len = text.length;
  let i = openParenPos + 1;
  while (i < len && isSpace(text[i])) i += 1;

  if (text[i] === '<') {
    i += 1;
    const destStart = i;
    while (i < len && text[i] !== '\n') {
      if (text[i] === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (text[i] === '>') {
        const dest = unescapeAsciiPunct(trimSpaces(text.slice(destStart, i)));
        let k = i + 1;
        while (k < len && isSpace(text[k])) k += 1;
        if (text[k] === '"' || text[k] === "'") {
          const q = text[k];
          k += 1;
          while (k < len && text[k] !== q && text[k] !== '\n') {
            if (text[k] === '\\' && k + 1 < len) k += 2;
            else k += 1;
          }
          if (text[k] === q) k += 1;
          while (k < len && isSpace(text[k])) k += 1;
        }
        if (text[k] === ')') {
          return { rawTarget: dest, endPos: k + 1 };
        }
        return null;
      }
      i += 1;
    }
    return null;
  }

  const start = i;
  let parenDepth = 0;
  let inTitleQuote = '';
  while (i < len && text[i] !== '\n') {
    const ch = text[i];
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (inTitleQuote) {
      if (ch === inTitleQuote) inTitleQuote = '';
      i += 1;
      continue;
    }
    if ((ch === '"' || ch === "'") && i > start && isSpace(text[i - 1])) {
      inTitleQuote = ch;
      i += 1;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      if (parenDepth === 0) {
        let inner = trimSpaces(text.slice(start, i));
        const last = inner[inner.length - 1];
        if (last === '"' || last === "'") {
          let qOpen = inner.length - 2;
          while (qOpen >= 0) {
            if (inner[qOpen] === last && (qOpen === 0 || inner[qOpen - 1] !== '\\')) break;
            qOpen -= 1;
          }
          if (qOpen > 0 && isSpace(inner[qOpen - 1])) {
            inner = trimSpaces(inner.slice(0, qOpen - 1));
          }
        }
        return { rawTarget: unescapeAsciiPunct(inner), endPos: i + 1 };
      }
      parenDepth -= 1;
    }
    i += 1;
  }
  return null;
}

function isValidExplicitRelPathToken(candidate) {
  if (!candidate) return false;
  let clean = candidate;
  const hash = clean.indexOf('#');
  if (hash !== -1) clean = clean.slice(0, hash);
  const query = clean.indexOf('?');
  if (query !== -1) clean = clean.slice(0, query);
  while (clean.endsWith('.') || clean.endsWith(',')) clean = clean.slice(0, -1);
  if (!clean || clean === '.' || clean === '..' || clean === './' || clean === '../') return false;
  if (clean.startsWith('./') || clean.startsWith('../')) {
    const rest = clean.startsWith('./') ? clean.slice(2) : clean.slice(3);
    return rest.length > 0 && !rest.startsWith('/');
  }
  const slash = clean.lastIndexOf('/');
  if (slash <= 0 || slash >= clean.length - 1) return false;
  const base = clean.slice(slash + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot >= base.length - 1) return false;
  const ext = base.slice(dot + 1);
  if (ext.length > 16) return false;
  let hasAlpha = false;
  for (let i = 0; i < ext.length; i += 1) {
    if (isAsciiAlpha(ext[i])) hasAlpha = true;
    else if (!isAsciiDigit(ext[i])) return false;
  }
  return hasAlpha;
}

function scanDirectiveFromLine(trimmedLine, outLinks) {
  const rstPrefixes = ['.. include::', '.. image::', '.. figure::', '.. literalinclude::'];
  for (const prefix of rstPrefixes) {
    if (startsWithCaseInsensitive(trimmedLine, 0, prefix)) {
      const target = trimSpaces(trimmedLine.slice(prefix.length));
      if (target) outLinks.push({ rawTarget: target, kind: 'relpath' });
      return;
    }
  }
  const adocMarkers = ['include::', 'image::', 'link:', 'xref:'];
  let searchFrom = 0;
  while (searchFrom < trimmedLine.length) {
    let best = -1;
    let bestLen = 0;
    for (const marker of adocMarkers) {
      const idx = trimmedLine.indexOf(marker, searchFrom);
      if (idx !== -1 && (best === -1 || idx < best)) {
        const prev = idx > 0 ? trimmedLine[idx - 1] : '';
        if (idx === 0 || isSpace(prev) || '([,'.includes(prev)) {
          best = idx;
          bestLen = marker.length;
        }
      }
    }
    if (best === -1) break;
    const open = trimmedLine.indexOf('[', best + bestLen);
    if (open > best + bestLen) {
      const target = trimSpaces(trimmedLine.slice(best + bestLen, open));
      if (target) outLinks.push({ rawTarget: target, kind: 'relpath' });
      searchFrom = open + 1;
    } else {
      break;
    }
  }
}

function isTagLetterOrUnderscore(ch) {
  if (isAsciiAlpha(ch) || ch === '_') return true;
  const code = ch.codePointAt(0);
  if (code >= 0x0400 && code <= 0x04ff) return true; // Cyrillic
  return code >= 0x80 && ch.toLowerCase() !== ch.toUpperCase();
}

function isTagBodyChar(ch) {
  return (
    isAsciiAlpha(ch) ||
    isAsciiDigit(ch) ||
    ch === '_' ||
    ch === '-' ||
    ch === '/' ||
    (ch.codePointAt(0) >= 0x0400 && ch.codePointAt(0) <= 0x04ff) ||
    (ch.codePointAt(0) >= 0x80 && ch.toLowerCase() !== ch.toUpperCase())
  );
}

function scanDocumentLineInline(lineText, docRules, refDefs, result, seenTags) {
  const len = lineText.length;
  let i = 0;

  while (i < len) {
    const ch = lineText[i];

    // Escapes: \[[...]], \[...](...)
    if (ch === '\\' && i + 1 < len && ASCII_PUNCTUATION.has(lineText[i + 1])) {
      i += 2;
      continue;
    }

    // Inline code span
    if (ch === '`') {
      let run = 0;
      while (i + run < len && lineText[i + run] === '`') run += 1;
      const close = findInlineBacktickClose(lineText, i, run);
      if (close !== -1) {
        i = close;
        continue;
      }
      i += run;
      continue;
    }

    // Inline HTML comments and <...> autolinks / relative paths / <a href> / <img src>
    if (ch === '<') {
      if (lineText.startsWith('<!--', i)) {
        const close = lineText.indexOf('-->', i + 4);
        if (close !== -1) {
          i = close + 3;
          continue;
        }
        return;
      }

      if (
        docRules.markdownLinks &&
        (lineText.startsWith('./', i + 1) || lineText.startsWith('../', i + 1))
      ) {
        const gt = lineText.indexOf('>', i + 1);
        if (gt !== -1) {
          const dest = trimSpaces(lineText.slice(i + 1, gt));
          if (dest) result.links.push({ rawTarget: dest, kind: 'mdlink' });
          i = gt + 1;
          continue;
        }
      }

      if (isUrlPrefixAt(lineText, i + 1)) {
        const gt = lineText.indexOf('>', i + 1);
        if (gt !== -1) {
          i = gt + 1;
          continue;
        }
      }
    }

    // Skip http(s):// / mailto: URLs so fragments (#sec) and slashes don't become tags or paths
    const urlScheme = isUrlPrefixAt(lineText, i);
    if (urlScheme) {
      i += urlScheme.length;
      while (i < len && !isSpace(lineText[i]) && !')]}>"\''.includes(lineText[i])) i += 1;
      continue;
    }

    // Wikilinks ![[...]] or [[...]]
    const isEmbedWiki = ch === '!' && lineText.startsWith('[[', i + 1);
    if (docRules.wikilinks && (isEmbedWiki || lineText.startsWith('[[', i))) {
      const start = isEmbedWiki ? i + 3 : i + 2;
      let k = start;
      let closed = false;
      while (k < len) {
        if (lineText[k] === '\\' && k + 1 < len) {
          k += 2;
          continue;
        }
        if (lineText[k] === ']' && lineText[k + 1] === ']') {
          closed = true;
          break;
        }
        k += 1;
      }
      if (closed) {
        const rawTarget = trimSpaces(lineText.slice(start, k));
        if (rawTarget) result.links.push({ rawTarget, kind: 'wiki' });
        i = k + 2;
        continue;
      }
    }

    // Markdown links [text](dest) or ![alt](dest) or [text][ref]
    const isEmbedMd = ch === '!' && lineText[i + 1] === '[' && lineText[i + 2] !== '[';
    const isOpenMd = ch === '[' && lineText[i + 1] !== '[';
    if (docRules.markdownLinks && (isEmbedMd || isOpenMd)) {
      const openPos = isEmbedMd ? i + 1 : i;
      const closePos = findBalancedBracketEnd(lineText, openPos);
      if (closePos !== -1) {
        const label = lineText.slice(openPos + 1, closePos);
        if (lineText[closePos + 1] === '(') {
          const parsedParen = parseBalancedMarkdownDest(lineText, closePos + 1);
          if (parsedParen) {
            if (parsedParen.rawTarget && !hasAsciiScheme(parsedParen.rawTarget)) {
              result.links.push({ rawTarget: parsedParen.rawTarget, kind: 'mdlink' });
            }
            i = parsedParen.endPos;
            continue;
          }
        } else if (docRules.referenceDefs && lineText[closePos + 1] === '[') {
          const refClose = findBalancedBracketEnd(lineText, closePos + 1);
          if (refClose !== -1) {
            const explicit = trimSpaces(lineText.slice(closePos + 2, refClose));
            const dest = refDefs.get(normalizeRefLabel(explicit || label));
            if (dest && !hasAsciiScheme(dest)) {
              result.links.push({ rawTarget: dest, kind: 'mdlink' });
            }
            i = refClose + 1;
            continue;
          }
        }
      }
    }

    // Inline #tags (start of line or preceded by whitespace, must have a letter or '_')
    if (docRules.inlineTags && ch === '#') {
      const prev = i > 0 ? lineText[i - 1] : '';
      if (i === 0 || isSpace(prev)) {
        let end = i + 1;
        let hasLetter = false;
        while (end < len && isTagBodyChar(lineText[end])) {
          if (isTagLetterOrUnderscore(lineText[end])) hasLetter = true;
          end += 1;
        }
        let tagBody = lineText.slice(i + 1, end);
        while (tagBody.endsWith('/')) tagBody = tagBody.slice(0, -1);
        if (tagBody && hasLetter && !tagBody.startsWith('#')) {
          const fullTag = '#' + tagBody;
          if (!seenTags.has(fullTag)) {
            seenTags.add(fullTag);
            result.tags.push(fullTag);
          }
          i += 1 + tagBody.length;
          continue;
        }
      }
    }

    // Explicit paths in .txt/.rst/.adoc: ./..., ../..., or dir/file.ext
    if (docRules.explicitRelPaths) {
      const prev = i > 0 ? lineText[i - 1] : '';
      const validBoundary = i === 0 || isSpace(prev) || '([<"\'=:,;'.includes(prev);
      if (
        validBoundary &&
        (lineText.startsWith('./', i) ||
          lineText.startsWith('../', i) ||
          isIdentStart(ch) ||
          isAsciiDigit(ch))
      ) {
        let end = i;
        while (
          end < len &&
          !isSpace(lineText[end]) &&
          !')]}>"\''.includes(lineText[end]) &&
          (isIdentPart(lineText[end], './-') ||
            lineText[end] === '.' ||
            lineText[end] === '-' ||
            lineText[end] === '/')
        ) {
          end += 1;
        }
        let token = lineText.slice(i, end);
        while (token.length > 0 && ',;.:!?\'"'.includes(token[token.length - 1])) {
          token = token.slice(0, -1);
        }
        if (prev !== ':' && prev !== '/' && prev !== '@' && isValidExplicitRelPathToken(token)) {
          result.links.push({ rawTarget: token, kind: 'relpath' });
          i += token.length;
          continue;
        }
        if (end > i && !lineText.startsWith('.', i)) {
          i = end;
          continue;
        }
      }
    }

    i += 1;
  }
}

/**
 * Two-pass document state-machine scanner shared across Markdown, MDX, TXT, RST, and AsciiDoc.
 */
function scanDocument(src, rules = {}) {
  const docRules = {
    frontmatter: rules.frontmatter !== false,
    headings: rules.headings !== false,
    inlineTags: rules.inlineTags !== false,
    wikilinks: rules.wikilinks !== false,
    markdownLinks: rules.markdownLinks !== false,
    referenceDefs: rules.referenceDefs !== false,
    indentedCode: rules.indentedCode !== false,
    directives: !!rules.directives,
    explicitRelPaths: !!rules.explicitRelPaths,
  };

  const rawText = String(src || '');
  const cleanText = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText;
  const lines = splitLines(cleanText);

  let frontmatter = null;
  let bodyStartIdx = 0;

  if (docRules.frontmatter && lines.length > 0 && trimSpaces(lines[0].text) === '---') {
    let closeIdx = -1;
    for (let i = 1; i < lines.length; i += 1) {
      const t = trimSpaces(lines[i].text);
      if (t === '---' || t === '...') {
        closeIdx = i;
        break;
      }
    }
    if (closeIdx !== -1) {
      frontmatter = parseYamlLines(lines.slice(1, closeIdx)).value;
      bodyStartIdx = closeIdx + 1;
    }
  }

  const body =
    bodyStartIdx === 0
      ? cleanText
      : bodyStartIdx >= lines.length
        ? ''
        : cleanText.slice(lines[bodyStartIdx].start);

  const headings = [];
  const links = [];
  const tags = [];
  const seenTags = new Set();
  const refDefs = new Map();
  const proseLines = [];

  if (frontmatter) {
    collectFrontmatterWikilinks(frontmatter, links);
  }

  // Pass 1: Block classification
  let fenceChar = '';
  let fenceLen = 0;
  let inHtmlComment = false;
  let inIndentedCode = false;
  let prevBlank = true;
  let prevWasList = false;

  for (let i = bodyStartIdx; i < lines.length; i += 1) {
    const rawLine = lines[i].text;
    const trimmed = trimSpaces(rawLine);

    if (inHtmlComment) {
      if (rawLine.includes('-->')) inHtmlComment = false;
      prevBlank = false;
      continue;
    }

    if (fenceChar) {
      const { cols, idx } = leadingIndentCols(rawLine);
      if (cols <= 3 && rawLine[idx] === fenceChar) {
        let run = 0;
        while (idx + run < rawLine.length && rawLine[idx + run] === fenceChar) run += 1;
        if (run >= fenceLen && trimSpaces(rawLine.slice(idx + run)) === '') {
          fenceChar = '';
          fenceLen = 0;
          prevBlank = false;
          prevWasList = false;
          continue;
        }
      }
      prevBlank = false;
      continue;
    }

    if (!trimmed) {
      inIndentedCode = false;
      prevBlank = true;
      continue;
    }

    const { cols, idx } = leadingIndentCols(rawLine);

    // Fenced code opening
    if (cols <= 3 && (rawLine[idx] === '`' || rawLine[idx] === '~')) {
      const fc = rawLine[idx];
      let run = 0;
      while (idx + run < rawLine.length && rawLine[idx + run] === fc) run += 1;
      const info = rawLine.slice(idx + run);
      if (run >= 3 && (fc !== '`' || !info.includes('`'))) {
        fenceChar = fc;
        fenceLen = run;
        inIndentedCode = false;
        prevBlank = false;
        prevWasList = false;
        continue;
      }
    }

    // Indented code block (after blank line, outside lists)
    if (docRules.indentedCode) {
      if (
        cols >= 4 &&
        !isListMarkerLine(trimmed) &&
        (inIndentedCode || (prevBlank && !prevWasList))
      ) {
        inIndentedCode = true;
        prevBlank = false;
        continue;
      }
      inIndentedCode = false;
    }

    // Multiline HTML comment block
    const htmlCommentPos = rawLine.indexOf('<!--');
    if (
      htmlCommentPos !== -1 &&
      rawLine.indexOf('-->', htmlCommentPos + 4) === -1 &&
      !rawLine.includes('`')
    ) {
      inHtmlComment = true;
      prevBlank = false;
      continue;
    }

    // Reference link definitions
    if (docRules.referenceDefs) {
      const refDef = parseRefDefLine(lines, i);
      if (refDef) {
        if (!refDefs.has(refDef.key)) refDefs.set(refDef.key, refDef.dest);
        i += refDef.consumedLines - 1;
        prevBlank = false;
        prevWasList = false;
        continue;
      }
    }

    // ATX Headings
    if (docRules.headings && cols <= 3 && rawLine[idx] === '#') {
      const parsedHeading = parseAtxHeading(rawLine.slice(idx));
      if (parsedHeading) {
        headings.push(parsedHeading);
      }
    }

    // Directives (.rst / .adoc / .txt)
    if (docRules.directives) {
      scanDirectiveFromLine(trimmed, links);
    }

    proseLines.push(rawLine);
    prevBlank = false;
    prevWasList = isListMarkerLine(trimmed);
  }

  // Pass 2: Character-by-character inline scanning on prose lines
  const result = { frontmatter, body, headings, links, tags };
  for (const lineText of proseLines) {
    scanDocumentLineInline(lineText, docRules, refDefs, result, seenTags);
  }

  return result;
}

export {
  isSpace,
  isWhitespace,
  isAsciiAlpha,
  isAsciiDigit,
  isIdentStart,
  isIdentPart,
  trimSpaces,
  collapseSpaces,
  splitLines,
  startsWithCaseInsensitive,
  hasAsciiScheme,
  leadingIndentCols,
  parseYamlScalar,
  parseYamlLines,
  scanYamlEntries,
  scanCodeTokens,
  scanMarkup,
  scanDocument,
};
