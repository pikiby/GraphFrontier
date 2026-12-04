// Shell (.sh, .bash, .zsh) link extractor & resolver with zero-regex command state machine.
import { addUniqueSpec, getDir, resolveRelativePath } from '../scan-utils.js';
import { isSpace, isWhitespace } from '../scanner.js';

const SHELL_EXTENSIONS = new Set(['sh', 'bash', 'zsh']);
const SHELL_RUNNERS = new Set(['bash', 'sh', 'zsh', 'python', 'python3', 'node']);

function scanShellCommandWords(src) {
  const text = String(src || '');
  const len = text.length;
  const commands = [];
  let words = [];
  let cur = '';
  let hasWord = false;
  let i = 0;

  function pushWord() {
    if (hasWord) {
      words.push(cur);
      cur = '';
      hasWord = false;
    }
  }

  function pushCommand() {
    pushWord();
    if (words.length > 0) {
      commands.push(words);
      words = [];
    }
  }

  while (i < len) {
    const ch = text[i];

    // Escaped newline continuation
    if (ch === '\\') {
      if (text[i + 1] === '\n') {
        i += 2;
        continue;
      }
      if (text[i + 1] === '\r' && text[i + 2] === '\n') {
        i += 3;
        continue;
      }
      if (i + 1 < len) {
        cur += text[i + 1];
        hasWord = true;
        i += 2;
        continue;
      }
    }

    // Comment at word boundary
    if (
      ch === '#' &&
      !hasWord &&
      (i === 0 || isWhitespace(text[i - 1]) || ';|&('.includes(text[i - 1]))
    ) {
      while (i < len && text[i] !== '\n') i += 1;
      continue;
    }

    // Command separators
    if (ch === '\n' || ch === ';' || ch === '|' || ch === '&') {
      pushCommand();
      if ((ch === '|' || ch === '&') && text[i + 1] === ch) i += 2;
      else i += 1;
      continue;
    }

    if (isSpace(ch)) {
      pushWord();
      i += 1;
      continue;
    }

    if (ch === '(' || ch === ')') {
      pushCommand();
      i += 1;
      continue;
    }

    if (ch === "'") {
      hasWord = true;
      i += 1;
      while (i < len && text[i] !== "'") {
        cur += text[i];
        i += 1;
      }
      if (text[i] === "'") i += 1;
      continue;
    }

    if (ch === '"') {
      hasWord = true;
      i += 1;
      while (i < len && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < len) {
          cur += text[i + 1];
          i += 2;
          continue;
        }
        cur += text[i];
        i += 1;
      }
      if (text[i] === '"') i += 1;
      continue;
    }

    hasWord = true;
    cur += ch;
    i += 1;
  }

  pushCommand();
  return commands;
}

function isStaticShellPathArg(arg) {
  return !!arg && !arg.includes('$') && !arg.includes('`');
}

function parseShell(filePath, rawText) {
  const specs = [];
  const seen = new Set();
  const commands = scanShellCommandWords(rawText);

  for (const words of commands) {
    const cmd = words[0];
    const arg = words[1];
    if (!cmd) continue;

    if ((cmd === 'source' || cmd === '.') && isStaticShellPathArg(arg)) {
      addUniqueSpec(specs, seen, `sh:${arg}`);
      continue;
    }

    if (
      SHELL_RUNNERS.has(cmd) &&
      isStaticShellPathArg(arg) &&
      (arg.startsWith('./') || arg.startsWith('../'))
    ) {
      addUniqueSpec(specs, seen, `sh:${arg}`);
      continue;
    }

    if (isStaticShellPathArg(cmd) && (cmd.startsWith('./') || cmd.startsWith('../'))) {
      addUniqueSpec(specs, seen, `sh:${cmd}`);
    }
  }

  return { specs };
}

function resolveShellSpec(payload, fromPath, fileSet) {
  const fromDir = getDir(fromPath);
  const rel = resolveRelativePath(fromDir, payload);
  if (rel && fileSet.has(rel)) return [rel];
  const rootRel = resolveRelativePath('', payload);
  return rootRel && fileSet.has(rootRel) ? [rootRel] : [];
}

export { SHELL_EXTENSIONS, parseShell, resolveShellSpec };
