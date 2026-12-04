// Structured config formats (.json, .yaml, .yml, .toml) explicit file-reference extractor & resolver.
import { addUniqueSpec, getDir, resolveRelativePath, tryResolveWithExts } from '../scan-utils.js';
import { scanCodeTokens, scanYamlEntries } from '../scanner.js';
import { isManifestFilePath, parseJsonc, parseManifestFile } from '../manifests.js';
import { JS_RESOLVE_EXTS } from './javascript.js';

const CONFIG_EXTENSIONS = new Set(['json', 'yaml', 'yml', 'toml']);
const DOCKER_YAML_FILE_KEYS = new Set(['dockerfile', 'env_file', 'compose_file', 'file']);

function collectJsonSchemaRefs(node, specs, seen) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonSchemaRefs(item, specs, seen);
    return;
  }
  if (typeof node.$ref === 'string') {
    const hash = node.$ref.indexOf('#');
    const target = (hash === -1 ? node.$ref : node.$ref.slice(0, hash)).trim();
    if (target) addUniqueSpec(specs, seen, `cfg:${target}`);
  }
  for (const val of Object.values(node)) collectJsonSchemaRefs(val, specs, seen);
}

function collectFallbackJsonRefs(rawText, specs, seen) {
  const tokens = scanCodeTokens(rawText, {
    lineComments: ['//'],
    blockComments: [{ open: '/*', close: '*/', nested: false }],
    strings: ['"'],
  });
  for (let i = 0; i < tokens.length - 2; i += 1) {
    if (
      tokens[i].type === 'string' &&
      tokens[i].value === '$ref' &&
      tokens[i + 1].type === 'punct' &&
      tokens[i + 1].value === ':' &&
      tokens[i + 2].type === 'string'
    ) {
      const hash = tokens[i + 2].value.indexOf('#');
      const target = (
        hash === -1 ? tokens[i + 2].value : tokens[i + 2].value.slice(0, hash)
      ).trim();
      if (target) addUniqueSpec(specs, seen, `cfg:${target}`);
    }
  }
}

function parseConfigFile(filePath, rawText, ext) {
  const specs = [];
  const seen = new Set();
  let manifest = null;

  if (isManifestFilePath(filePath)) {
    const parsedManifest = parseManifestFile(filePath, rawText);
    manifest = parsedManifest.manifest;
    for (const s of parsedManifest.specs) addUniqueSpec(specs, seen, `cfg:${s}`);
  }

  if (ext === 'json') {
    try {
      const obj = parseJsonc(rawText);
      collectJsonSchemaRefs(obj, specs, seen);
    } catch {
      collectFallbackJsonRefs(rawText, specs, seen);
    }
  } else if (ext === 'yaml' || ext === 'yml') {
    for (const entry of scanYamlEntries(rawText)) {
      if (entry.key === '$ref') {
        const hash = entry.value.indexOf('#');
        const target = (hash === -1 ? entry.value : entry.value.slice(0, hash)).trim();
        if (target) addUniqueSpec(specs, seen, `cfg:${target}`);
      } else if (
        DOCKER_YAML_FILE_KEYS.has(entry.key) &&
        entry.value &&
        !entry.value.includes('$')
      ) {
        addUniqueSpec(specs, seen, `cfg:${entry.value.trim()}`);
      }
    }
  }

  return manifest ? { specs, manifest } : { specs };
}

function resolveConfigSpec(payload, fromPath, fileSet) {
  const fromDir = getDir(fromPath);
  const rel = resolveRelativePath(fromDir, payload);
  if (!rel) return [];
  if (fileSet.has(rel)) return [rel];
  const hit = tryResolveWithExts(
    rel,
    fileSet,
    [...JS_RESOLVE_EXTS, '.yaml', '.yml', '.toml'],
    ['.json', ...JS_RESOLVE_EXTS]
  );
  if (hit) return [hit];
  if (fileSet.has(`${rel}/tsconfig.json`)) return [`${rel}/tsconfig.json`];
  return [];
}

export { CONFIG_EXTENSIONS, parseConfigFile, resolveConfigSpec };
