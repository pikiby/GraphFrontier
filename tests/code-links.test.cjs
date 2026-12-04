const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const acorn = require('../node_modules/acorn');
const { fixture, element, loadSource } = require('./helpers/obsidian.cjs');

const {
  CODE_LINK_VERSION,
  parseCodeFile,
  resolveCodeEdges,
  isCodeLinkableExtension,
  isCodeLinkCandidatePath,
} = loadSource('links/index.js');
const { extractMarkdownMetadata, buildDocumentFileIndex, resolveDocumentLink } = loadSource(
  'links/languages/documents.js'
);

function buildWorkspaceEdges(fileContentsMap) {
  const parsed = {};
  const paths = Object.keys(fileContentsMap).sort();
  for (const p of paths) {
    if (isCodeLinkCandidatePath(p, fileContentsMap[p].length)) {
      parsed[p] = {
        mtime: 1,
        size: fileContentsMap[p].length,
        ...parseCodeFile(p, fileContentsMap[p]),
      };
    }
  }
  return resolveCodeEdges(parsed, paths);
}

test('per-language modular extractors resolve imports via manifests without symbol guessing or string false positives', () => {
  const edges = buildWorkspaceEdges({
    // TypeScript + tsconfig extends + paths alias + JSON import
    'tsconfig.base.json': JSON.stringify({
      compilerOptions: { baseUrl: '.', paths: { '@core/*': ['web/core/*'] } },
    }),
    'tsconfig.json': '// JSONC comment\n{"extends": "./tsconfig.base.json"}',
    'web/index.html':
      '<link rel="stylesheet" href="./styles/app.css"><script type="module" src="./index.ts"></script>',
    'web/styles/app.css': '@import "./_tokens.scss";',
    'web/styles/_tokens.scss': '$color: #fff;',
    'web/index.ts': 'import { auth } from "@core/auth.js";\nimport cfg from "../config/app.json";',
    'web/core/auth.ts': 'export function auth() { return "config/app.json"; }',
    'config/app.json': '{"name": "demo"}',

    // Python: docstrings & strings with fake imports or filenames must NOT create links
    'backend/pyproject.toml': '[tool.setuptools.package-dir]\n"" = "src"',
    'backend/src/pkg/__init__.py': '',
    'backend/src/pkg/service.py':
      '"""\nimport fake_mod\nfrom . import db\n"""\n# from . import ignored\nx = "config/app.json"\nfrom . import models\n',
    'backend/src/pkg/models.py': 'def auth(): pass',
    'backend/src/pkg/db.py': 'pass',

    // Go with go.mod
    'worker/go.mod': 'module example.com/demo/worker',
    'worker/main.go': 'package main\nimport "example.com/demo/worker/queue"\nfunc main() {}',
    'worker/queue/dispatcher.go': 'package queue',
    'worker/queue/dispatcher_test.go': 'package queue',

    // Rust with nested block comments and Cargo.toml
    'engine/Cargo.toml': '[package]\nname = "demo-engine"',
    'engine/src/lib.rs': '/* outer /* nested mod ignored; */ still comment */\npub mod graph;',
    'engine/src/graph.rs': 'use crate::parser::parse;\npub fn run() {}',
    'engine/src/parser.rs': 'pub fn parse() {}',

    // C++, PHP PSR-4 + __DIR__, Shell, SQL
    'native/main.cpp': '#include "math.h"',
    'native/math.h': '#pragma once',
    'php/composer.json': '{"autoload": {"psr-4": {"App\\\\": "src/"}}}',
    'php/index.php': '<?php\nuse App\\Auth\\Guard;\nrequire_once __DIR__ . "/boot.php";',
    'php/boot.php': '<?php',
    'php/src/Auth/Guard.php': '<?php namespace App\\Auth; class Guard {}',
    'scripts/run.sh': '# source ./nope.sh\nsource ./env.sh',
    'scripts/env.sh': 'export OK=1',
    'db/init.sql': '-- \\i ./nope.sql\n\\i ./schema.sql',
    'db/schema.sql': 'CREATE TABLE t(id int);',
  });

  const pairs = edges.map((e) => `${e.source} -> ${e.target}`);
  assert.deepEqual(
    pairs,
    [
      'db/init.sql -> db/schema.sql',
      'engine/src/graph.rs -> engine/src/parser.rs',
      'engine/src/lib.rs -> engine/src/graph.rs',
      'native/main.cpp -> native/math.h',
      'php/index.php -> php/boot.php',
      'php/index.php -> php/src/Auth/Guard.php',
      'scripts/run.sh -> scripts/env.sh',
      'tsconfig.json -> tsconfig.base.json',
      'web/index.html -> web/index.ts',
      'web/index.html -> web/styles/app.css',
      'web/index.ts -> config/app.json',
      'web/index.ts -> web/core/auth.ts',
      'web/styles/app.css -> web/styles/_tokens.scss',
      'worker/main.go -> worker/queue/dispatcher.go',
      'backend/src/pkg/service.py -> backend/src/pkg/models.py',
    ].sort()
  );
});

test('self_links connect strictly identical extensions while link_groups connect explicit cross-format pairs', async (t) => {
  const { plugin, app } = fixture(t);
  const rawContents = {
    'Overview.md': '',
    'Notes.md': '',
    'web/index.html': '<script src="./app.js"></script><a href="../worker/main.go"></a>',
    'web/app.js': 'import cfg from "../config/settings.json";\nimport { util } from "./util.ts";',
    'web/util.ts': 'export const util = 1;',
    'native/main.cpp': '#include "math.h"',
    'native/math.h': '#pragma once',
    'worker/go.mod': 'module demo/worker',
    'worker/main.go': 'package main\nimport "demo/worker/store"',
    'worker/store/db.go': 'package store',
    'scripts/run.py': 'import helper',
    'scripts/helper.py': 'VALUE = 1',
    'config/settings.json': '{}',
    'config/pipeline.yaml': '$ref: "./settings.json"',
  };
  const vaultFiles = Object.keys(rawContents).map((p) => {
    const base = p.split('/').pop();
    const dot = base.lastIndexOf('.');
    return {
      path: p,
      name: base,
      basename: dot > 0 ? base.slice(0, dot) : base,
      extension: dot > 0 ? base.slice(dot + 1) : '',
      stat: { mtime: 10, size: rawContents[p].length },
    };
  });

  app.vault.getFiles = () => vaultFiles;
  app.vault.getMarkdownFiles = () => vaultFiles.filter((f) => f.extension === 'md');
  app.vault.getAbstractFileByPath = (p) => vaultFiles.find((f) => f.path === p) || null;
  app.vault.cachedRead = async (file) => rawContents[file.path] || '';
  app.metadataCache.getFileCache = () => ({});
  app.metadataCache.resolvedLinks = {
    'Overview.md': {
      'Notes.md': 1,
      'web/index.html': 1,
      'worker/main.go': 1,
      'scripts/run.py': 1,
      'config/settings.json': 1,
    },
  };

  plugin.collectGraphData = Object.getPrototypeOf(plugin).collectGraphData.bind(plugin);
  plugin.data.settings.file_types = { mode: 'except', extensions: [] };
  plugin.data.settings.hide_orphans = false;

  const edgeList = (g) => g.edges.map((e) => `${e.source} -> ${e.target}`).sort();

  // 0) File links (all) with NO cross-link groups: connects ONLY strictly identical extensions.
  // .cpp -> .h and .js -> .ts stay unlinked unless explicitly paired in a cross-link group.
  plugin.data.settings.self_links = { mode: 'except', extensions: [] };
  plugin.data.settings.link_groups = [];
  const state = await plugin.ensureCodeLinksReady();
  assert.equal(state.version, CODE_LINK_VERSION);

  let graph = plugin.collectGraphData();
  assert.deepEqual(edgeList(graph), [
    'Overview.md -> Notes.md',
    'scripts/run.py -> scripts/helper.py',
    'worker/main.go -> worker/store/db.go',
  ]);

  // 1) Explicit cross-link groups pair .cpp/.h and .js/.ts alongside self_links
  plugin.data.settings.link_groups = [{ extensions: ['cpp', 'h'] }, { extensions: ['js', 'ts'] }];
  graph = plugin.collectGraphData();
  assert.deepEqual(edgeList(graph), [
    'Overview.md -> Notes.md',
    'native/main.cpp -> native/math.h',
    'scripts/run.py -> scripts/helper.py',
    'web/app.js -> web/util.ts',
    'worker/main.go -> worker/store/db.go',
  ]);

  // 2) self_links: ['md'] + cross-link group [md, py] connects md<->md and md<->py while keeping py<->py OFF
  plugin.data.settings.self_links = { mode: 'only', extensions: ['md'] };
  plugin.data.settings.link_groups = [{ extensions: ['md', 'py'] }];
  graph = plugin.collectGraphData();
  assert.deepEqual(edgeList(graph), ['Overview.md -> Notes.md', 'Overview.md -> scripts/run.py']);

  // Hiding self_links leaves ONLY the md <-> py cross-links
  plugin.data.settings.self_links = { mode: 'only', extensions: ['md'], hidden: true };
  graph = plugin.collectGraphData();
  assert.deepEqual(edgeList(graph), ['Overview.md -> scripts/run.py']);

  // 3) Disable self_links and use cross-link groups: checking md + js + html bridges only across differing formats
  plugin.data.settings.self_links = { mode: 'only', extensions: [] };
  plugin.data.settings.link_groups = [{ extensions: ['md', 'html', 'js'] }, { extensions: ['go'] }];
  graph = plugin.collectGraphData();
  assert.deepEqual(edgeList(graph), [
    'Overview.md -> web/index.html',
    'web/index.html -> web/app.js',
  ]);

  // 4) Overlapping cross-link groups: [md, json] and [md, js, html] -> MD bridges to JSON and HTML, while JS does NOT link to JSON
  plugin.data.settings.link_groups = [
    { extensions: ['md', 'json'] },
    { extensions: ['md', 'js', 'html'] },
  ];
  graph = plugin.collectGraphData();
  assert.deepEqual(edgeList(graph), [
    'Overview.md -> config/settings.json',
    'Overview.md -> web/index.html',
    'web/index.html -> web/app.js',
  ]);
});

test('Cross-type link groups UI uses explicit summaries, menu actions, drag reorder, and clears None completely', (t) => {
  const { plugin, app, view } = fixture(t);
  const { obsidian } = require('./helpers/obsidian.cjs');
  const files = ['md', 'go', 'html', 'css', 'py'].map((extension) => ({
    path: `a.${extension}`,
    basename: 'a',
    extension,
  }));
  app.vault.getFiles = () => files;
  app.metadataCache.resolvedLinks = { 'a.md': { 'a.html': 1 } };
  // Hidden extension ('py') present inside an explicit group with all visible types selected
  plugin.data.settings.file_types = { mode: 'except', extensions: ['py'] };
  plugin.data.settings.self_links = { mode: 'only', extensions: [] };
  plugin.data.settings.link_groups = [{ extensions: ['css', 'go', 'html', 'md', 'py'] }];

  const win = {
    innerWidth: 1920,
    innerHeight: 1080,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame() {},
  };
  const doc = { defaultView: win, addEventListener() {}, removeEventListener() {} };
  const decorate = (el) => {
    Object.assign(el, {
      ownerDocument: doc,
      style: {},
      isConnected: true,
      offsetHeight: 300,
      classList: { add() {}, remove() {} },
      scrollIntoView() {},
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
      },
      insertBefore(child, ref) {
        const oldIdx = this.children.indexOf(child);
        if (oldIdx >= 0) this.children.splice(oldIdx, 1);
        child.parentElement = this;
        if (!ref) {
          this.children.push(child);
        } else {
          const refIdx = this.children.indexOf(ref);
          this.children.splice(refIdx >= 0 ? refIdx : this.children.length, 0, child);
        }
      },
      remove() {
        this.isConnected = false;
        if (this.parentElement) {
          const idx = this.parentElement.children.indexOf(this);
          if (idx >= 0) this.parentElement.children.splice(idx, 1);
        }
      },
      getBoundingClientRect: () => ({ left: 1600, top: 200, bottom: 230, width: 250 }),
    });
    const create = el.createEl.bind(el);
    el.createEl = (tag, options) => {
      const child = decorate(create(tag, options));
      child.parentElement = el;
      return child;
    };
    return el;
  };
  doc.body = decorate(element());
  doc.createElement = () => decorate(element());
  const parent = decorate(element());
  t.mock.method(view, 'applyRefreshMode', () => {});
  t.mock.method(plugin, 'schedulePersist', () => {});
  t.mock.method(plugin, 'ensureCodeLinksReady', async () => {});
  let openedMenu = null;
  t.mock.method(view, 'showMenuAtPointer', (menu) => {
    openedMenu = menu;
  });

  view.buildLinkGroupsControl(parent);
  const rowsEl = parent.children[0];
  // 1 filled row + 1 trailing empty "Add group..." row via createEditorRow
  assert.equal(rowsEl.children.length, 2);
  assert.equal(rowsEl.children[0].children[0].text, '::');
  assert.equal(rowsEl.children[0].children[0].attributes['data-inactive'], 'false');
  assert.equal(rowsEl.children[1].children[0].attributes['data-inactive'], 'true');

  const firstInput = rowsEl.children[0].children[1].children[0];
  const trailingInput = rowsEl.children[1].children[1].children[0];
  // Must render explicit extension summary even when every displayed file type is selected
  assert.equal(firstInput.value, '.css, .go, .html +1');
  assert.equal(trailingInput.placeholder, 'Add group...');

  // Select 'go' on trailing row -> creates row 2 and appends a new trailing row
  trailingInput.events.click();
  const goEntry = view.inputSuggestMenu.selectableEntries.find(
    (entry) => entry.suggestion.value === 'go'
  );
  goEntry.itemEl.events.click({ preventDefault() {}, stopPropagation() {} });
  view.closeInputSuggestMenu();

  assert.equal(rowsEl.children.length, 3);
  assert.equal(rowsEl.children[1].children[1].children[0].value, '.go');

  // Drag row 1 (.go) onto row 0 to reorder
  rowsEl.children[1].events.dragstart({
    preventDefault() {},
    dataTransfer: { setData() {} },
  });
  rowsEl.children[0].events.drop({ preventDefault() {} });
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['go'] },
    { extensions: ['css', 'go', 'html', 'md', 'py'] },
  ]);

  // Click None on row 1 — must clear completely even with hidden 'py'
  const secondInput = rowsEl.children[1].children[1].children[0];
  secondInput.events.click();
  const noneEntry = view.inputSuggestMenu.selectableEntries.find(
    (entry) => entry.suggestion.value === 'none'
  );
  noneEntry.itemEl.events.click({ preventDefault() {}, stopPropagation() {} });
  view.closeInputSuggestMenu();
  assert.deepEqual(plugin.data.settings.link_groups, [{ extensions: ['go'] }]);
  assert.equal(rowsEl.children.length, 2);

  // Open three-dots submenu: Duplicate, Show only this, Restore, and Delete cross-type link group
  const menuBtn = rowsEl.children[0].children[2];
  assert.equal(menuBtn.attributes['aria-label'], 'Cross-type link group actions');
  menuBtn.events.click({ preventDefault() {} });
  assert.ok(openedMenu instanceof obsidian.Menu);
  const dupItem = openedMenu.items.find((i) => i.title === 'Duplicate cross-type link group');
  assert.ok(dupItem);
  const soloItem = openedMenu.items.find((i) => i.title === 'Show only this cross-type link group');
  assert.ok(soloItem);
  dupItem.callback();
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['go'] },
    { extensions: ['go'] },
  ]);
  assert.equal(rowsEl.children.length, 3);

  // Solo row 0 via menu item, then restore
  rowsEl.children[0].children[2].events.click({ preventDefault() {} });
  openedMenu.items.find((i) => i.title === 'Show only this cross-type link group').callback();
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['go'] },
    { extensions: ['go'], hidden: true },
  ]);
  rowsEl.children[0].children[2].events.click({ preventDefault() {} });
  openedMenu.items.find((i) => i.title === 'Restore cross-type link groups').callback();
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['go'] },
    { extensions: ['go'] },
  ]);

  // Delete both rows via three-dots submenu ("Delete cross-type link group")
  for (let pass = 0; pass < 2; pass += 1) {
    rowsEl.children[0].children[2].events.click({ preventDefault() {} });
    const deleteItem = openedMenu.items.find((i) => i.title === 'Delete cross-type link group');
    assert.ok(deleteItem);
    deleteItem.callback();
  }
  assert.deepEqual(plugin.data.settings.link_groups, []);
  assert.equal(rowsEl.children.length, 1);
  assert.equal(plugin.collectGraphData().edges.length, 0);
});

test('src/links contains zero regex literals and zero RegExp references (AST check)', () => {
  const linksRoot = path.join(__dirname, '..', 'src', 'links');
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  };
  walk(linksRoot);
  assert(files.length >= 16);

  for (const filePath of files) {
    const code = fs.readFileSync(filePath, 'utf8');
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
    const stack = [ast];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      assert.ok(
        !(node.type === 'Literal' && node.regex),
        `Unexpected regex literal in ${filePath}: ${node.raw}`
      );
      assert.ok(
        !(node.type === 'Identifier' && node.name === 'RegExp'),
        `Unexpected RegExp reference in ${filePath}`
      );
      for (const val of Object.values(node)) {
        if (Array.isArray(val)) stack.push(...val);
        else if (val && typeof val === 'object') stack.push(val);
      }
    }
  }
});

test('unified character scanner handles templates, regex literals, raw strings, YAML | blocks, Markdown edge cases, and .txt vs prose', () => {
  // Obsidian's code_links indexer excludes Markdown (.md is handled by Obsidian's built-in parser),
  // while indexing plain-text (.txt/.rst/.adoc), code, markup, and configs.
  assert.equal(isCodeLinkableExtension('md'), false);
  assert.equal(isCodeLinkCandidatePath('notes/index.md', 100), false);

  const mdContent = [
    'Escaped \\[[FakeNote]] link.',
    '',
    '    [[FakeNote]]',
    '',
    '[Copy](./file (1).md)',
    '[Doc](./my doc.md)',
    '[Spec][1]',
    '',
    '[1]: ../config/spec.yaml',
  ].join('\n');

  const files = {
    'src/app.ts': [
      'const doc = `',
      "import './fake.ts'",
      '`;',
      "const dyn = `${import('./dyn.ts')}`;",
      "const urlRx = /https?:\\/\\//; import './real.ts';",
    ].join('\n'),
    'src/fake.ts': 'export const fake = 1;',
    'src/real.ts': 'export const real = 1;',
    'src/dyn.ts': 'export const dyn = 1;',

    'go/go.mod': 'module example.com/app',
    'go/main.go': [
      'package main',
      'const sample = `',
      'import "example.com/app/fake"',
      '`',
      'import "example.com/app/real"',
    ].join('\n'),
    'go/fake/f.go': 'package fake',
    'go/real/r.go': 'package real',

    'rs/lib.rs': [
      "fn life<'a>(s: &'a str) -> &'a str { s }",
      'let x = r#"mod fake;"#;',
      '/* outer /* nested mod fake; */ still */',
      'mod real;',
    ].join('\n'),
    'rs/fake.rs': '',
    'rs/real.rs': '',

    'config/spec.yaml': ['notes: |', '  file: ./fake.yaml', 'file: ./real.yaml'].join('\n'),
    'config/fake.yaml': 'ok: false',
    'config/real.yaml': 'ok: true',

    'notes/index.md': mdContent,
    'notes/FakeNote.md': '# Fake',
    'notes/file (1).md': '# Copy',
    'notes/my doc.md': '# Doc',

    'Overview.md': '# Overview',
    'web/app.js': 'export const a = 1;',
    'notes/plain.txt': [
      'See [[Overview]], [App](../web/app.js), and ../go/main.go for details.',
      'Plain English prose mentioning fake.yaml, config.json, or sub/word without extension.',
    ].join('\n'),
  };

  const edges = buildWorkspaceEdges(files);
  const pairs = edges.map((e) => `${e.source} -> ${e.target}`);
  assert(pairs.includes('src/app.ts -> src/real.ts'));
  assert(pairs.includes('src/app.ts -> src/dyn.ts'));
  assert(!pairs.includes('src/app.ts -> src/fake.ts'));

  assert(pairs.includes('go/main.go -> go/real/r.go'));
  assert(!pairs.includes('go/main.go -> go/fake/f.go'));

  assert(pairs.includes('rs/lib.rs -> rs/real.rs'));
  assert(!pairs.includes('rs/lib.rs -> rs/fake.rs'));

  assert(pairs.includes('config/spec.yaml -> config/real.yaml'));
  assert(!pairs.includes('config/spec.yaml -> config/fake.yaml'));

  // Markdown outgoing edges do NOT come from Obsidian's code_links indexer:
  assert(!pairs.some((p) => p.startsWith('notes/index.md -> ')));

  assert(pairs.includes('notes/plain.txt -> Overview.md'));
  assert(pairs.includes('notes/plain.txt -> web/app.js'));
  assert(pairs.includes('notes/plain.txt -> go/main.go'));
  assert(!pairs.includes('notes/plain.txt -> config/fake.yaml'));

  // Standalone & VS Code share extractMarkdownMetadata / resolveDocumentLink for Markdown edge cases:
  const meta = extractMarkdownMetadata(mdContent);
  const docIndex = buildDocumentFileIndex(Object.keys(files));
  const resolvedMdTargets = meta.linkTargets
    .map(
      (item) =>
        resolveDocumentLink(
          item.rawTarget,
          'notes/index.md',
          docIndex,
          item.isMarkdownLink ? 'mdlink' : 'wiki'
        )?.resolved
    )
    .filter(Boolean);
  assert(resolvedMdTargets.includes('notes/file (1).md'));
  assert(resolvedMdTargets.includes('notes/my doc.md'));
  assert(resolvedMdTargets.includes('config/spec.yaml'));
  assert(!resolvedMdTargets.includes('notes/FakeNote.md'));
});

test('File links eye toggle, Alt-click solo, and smart File types -> File links sync work together', (t) => {
  const { plugin, app, view } = fixture(t);
  const files = ['md', 'go', 'py', 'ts'].map((extension) => ({
    path: `a.${extension}`,
    basename: 'a',
    extension,
  }));
  app.vault.getFiles = () => files;

  const doc = {
    defaultView: {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame() {},
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const decorate = (el) => {
    Object.assign(el, {
      ownerDocument: doc,
      style: {},
      isConnected: true,
      offsetHeight: 300,
      classList: { add() {}, remove() {} },
      scrollIntoView() {},
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
      },
      insertBefore(child, ref) {
        const oldIdx = this.children.indexOf(child);
        if (oldIdx >= 0) this.children.splice(oldIdx, 1);
        child.parentElement = this;
        if (!ref) {
          this.children.push(child);
        } else {
          const refIdx = this.children.indexOf(ref);
          this.children.splice(refIdx >= 0 ? refIdx : this.children.length, 0, child);
        }
      },
      remove() {
        this.isConnected = false;
        const idx = this.parentElement?.children?.indexOf(this) ?? -1;
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
      },
      getBoundingClientRect: () => ({ left: 1000, top: 200, bottom: 230, width: 220 }),
    });
    const create = el.createEl.bind(el);
    el.createEl = (tag, options) => {
      const child = decorate(create(tag, options));
      child.parentElement = el;
      return child;
    };
    return el;
  };
  doc.body = decorate(element());
  doc.createElement = () => decorate(element());
  t.mock.method(view, 'applyRefreshMode', () => {});
  t.mock.method(plugin, 'schedulePersist', () => {});
  t.mock.method(plugin, 'ensureCodeLinksReady', async () => {});

  // 1. Enabling a new file type adds it ONLY to self_links without altering or creating link_groups
  plugin.data.settings.file_types = { mode: 'only', extensions: ['md'] };
  plugin.data.settings.self_links = { mode: 'only', extensions: ['md'] };
  plugin.data.settings.link_groups = [];
  const ftParent = decorate(element());
  view.buildFileTypesControl(ftParent);
  const ftInput = ftParent.children[1].children[0].children[0];
  ftInput.events.click();
  const goOption = view.inputSuggestMenu.selectableEntries.find((e) => e.suggestion.value === 'go');
  goOption.itemEl.events.click({ preventDefault() {}, stopPropagation() {} });
  view.closeInputSuggestMenu();
  assert.deepEqual(plugin.data.settings.file_types, { mode: 'only', extensions: ['go', 'md'] });
  assert.deepEqual(plugin.data.settings.self_links, { mode: 'only', extensions: ['md', 'go'] });
  assert.deepEqual(plugin.data.settings.link_groups, []);

  // Existing cross-link groups stay completely untouched when another file type is enabled
  plugin.data.settings.link_groups = [{ extensions: ['md', 'go'] }];
  ftInput.events.click();
  const pyPick = view.inputSuggestMenu.selectableEntries.find((e) => e.suggestion.value === 'py');
  pyPick.itemEl.events.click({ preventDefault() {}, stopPropagation() {} });
  view.closeInputSuggestMenu();
  assert.deepEqual(plugin.data.settings.self_links, {
    mode: 'only',
    extensions: ['md', 'go', 'py'],
  });
  assert.deepEqual(plugin.data.settings.link_groups, [{ extensions: ['md', 'go'] }]);

  // 2. Eye visibility button & Alt+click solo coordinate across File links AND Cross-type link groups
  plugin.data.settings.link_groups = [{ extensions: ['md', 'go'] }, { extensions: ['py', 'md'] }];
  const linksContainer = decorate(element());
  view.buildSelfLinksControl(linksContainer);
  view.buildLinkGroupsControl(linksContainer);
  // linksContainer.children: [0]=File links header, [1]=File links row, [2]=Cross-type link groups rowsEl
  const selfEye = linksContainer.children[1].children[0].children[2];
  const rowsEl = linksContainer.children[2];
  assert.equal(rowsEl.children.length, 3); // 2 filled + 1 trailing empty

  const row0Eye = rowsEl.children[0].children[1].children[2];
  const trailingEye = rowsEl.children[2].children[1].children[2];
  assert.equal(selfEye.attributes['aria-label'], 'Hide file links');
  assert.equal(row0Eye.attributes['aria-label'], 'Hide cross-type link group');
  assert.equal(trailingEye.disabled, true);

  // Toggle row 0 normally
  row0Eye.events.click({ preventDefault() {}, stopPropagation() {}, altKey: false });
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['md', 'go'], hidden: true },
    { extensions: ['py', 'md'] },
  ]);
  assert.equal(row0Eye.attributes['aria-label'], 'Show cross-type link group');

  // Alt+click row 0 solos row 0 across BOTH self_links and link_groups; second Alt+click restores prior hidden states
  row0Eye.events.click({ preventDefault() {}, stopPropagation() {}, altKey: true });
  assert.equal(plugin.data.settings.self_links.hidden, true);
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['md', 'go'] },
    { extensions: ['py', 'md'], hidden: true },
  ]);
  row0Eye.events.click({ preventDefault() {}, stopPropagation() {}, altKey: true });
  assert.equal(plugin.data.settings.self_links.hidden, undefined);
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['md', 'go'], hidden: true },
    { extensions: ['py', 'md'] },
  ]);

  // Alt+click File links eye solos self_links and restores prior hidden state on second Alt+click
  selfEye.events.click({ preventDefault() {}, stopPropagation() {}, altKey: true });
  assert.equal(plugin.data.settings.self_links.hidden, undefined);
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['md', 'go'], hidden: true },
    { extensions: ['py', 'md'], hidden: true },
  ]);
  selfEye.events.click({ preventDefault() {}, stopPropagation() {}, altKey: true });
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['md', 'go'], hidden: true },
    { extensions: ['py', 'md'] },
  ]);
});

test('scoped indexing skips inactive formats and stores empty cached files as compact mtime:size strings', async (t) => {
  const { plugin, app } = fixture(t);
  const rawContents = {
    'notes/a.md': '',
    'src/main.py': 'import utils\n',
    'src/utils.py': '',
    'worker/main.go': 'package main\n',
    'styles/app.css': 'body {}',
  };
  const vaultFiles = Object.keys(rawContents).map((p) => {
    const base = p.split('/').pop();
    const dot = base.lastIndexOf('.');
    return {
      path: p,
      name: base,
      basename: dot > 0 ? base.slice(0, dot) : base,
      extension: dot > 0 ? base.slice(dot + 1) : '',
      stat: { mtime: 42, size: rawContents[p].length },
    };
  });
  const readPaths = [];
  app.vault.getFiles = () => vaultFiles;
  app.vault.getMarkdownFiles = () => vaultFiles.filter((f) => f.extension === 'md');
  app.vault.getAbstractFileByPath = (p) => vaultFiles.find((f) => f.path === p) || null;
  app.vault.cachedRead = async (file) => {
    readPaths.push(file.path);
    return rawContents[file.path] || '';
  };

  plugin.data.settings.file_types = { mode: 'only', extensions: ['md', 'py'] };
  plugin.data.settings.self_links = { mode: 'only', extensions: ['md', 'py'] };
  plugin.data.settings.link_groups = [];

  const state = await plugin.ensureCodeLinksReady();
  assert.deepEqual(readPaths.sort(), ['src/main.py', 'src/utils.py']);
  assert.equal(state.files['src/utils.py'], '42:0');
  assert.deepEqual(state.files['src/main.py'], { mtime: 42, size: 13, specs: ['py:utils'] });
  assert.equal('worker/main.go' in state.files, false);
  assert.equal('styles/app.css' in state.files, false);
  assert.equal(plugin.isCodeLinksStale(), false);
  assert.deepEqual(state.edges, [{ source: 'src/main.py', target: 'src/utils.py' }]);

  const normalized = plugin.normalizeData(JSON.parse(JSON.stringify(plugin.data)));
  assert.equal(normalized.code_links.files['src/utils.py'], '42:0');
});

test('Other bucket never self-links, is omitted from File links, and unifies Cross-type link group editing', (t) => {
  const {
    OTHER_FILE_EXTENSION_KEY,
    canSelfLinkExtensions,
    canCrossLinkExtensions,
  } = require('../src/constants');
  assert.equal(
    canSelfLinkExtensions(
      { mode: 'except', extensions: [] },
      '2026-01-29_111004',
      '2026-01-29_150412'
    ),
    false
  );
  assert.equal(
    canCrossLinkExtensions(
      [{ extensions: [OTHER_FILE_EXTENSION_KEY, 'md'] }],
      '2026-01-29_111004',
      'md'
    ),
    true
  );
  assert.equal(
    canCrossLinkExtensions(
      [{ extensions: [OTHER_FILE_EXTENSION_KEY, 'md'] }],
      '2026-01-29_111004',
      '2026-01-29_150412'
    ),
    false
  );

  const { plugin, app, view } = fixture(t);
  const files = [
    { path: 'note.md', basename: 'note', extension: 'md' },
    { path: 'dump.2026-01-29_111004', basename: 'dump', extension: '2026-01-29_111004' },
    { path: 'snap.2026-01-29_150412', basename: 'snap', extension: '2026-01-29_150412' },
    { path: 'app.py', basename: 'app', extension: 'py' },
  ];
  app.vault.getFiles = () => files;

  const doc = {
    defaultView: {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame() {},
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const decorate = (el) => {
    Object.assign(el, {
      ownerDocument: doc,
      style: {},
      isConnected: true,
      offsetHeight: 300,
      classList: { add() {}, remove() {} },
      scrollIntoView() {},
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
      },
      insertBefore(child, ref) {
        const oldIdx = this.children.indexOf(child);
        if (oldIdx >= 0) this.children.splice(oldIdx, 1);
        child.parentElement = this;
        if (!ref) this.children.push(child);
        else {
          const refIdx = this.children.indexOf(ref);
          this.children.splice(refIdx >= 0 ? refIdx : this.children.length, 0, child);
        }
      },
      remove() {
        this.isConnected = false;
        const idx = this.parentElement?.children?.indexOf(this) ?? -1;
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
      },
      getBoundingClientRect: () => ({ left: 1000, top: 200, bottom: 230, width: 220 }),
    });
    const create = el.createEl.bind(el);
    el.createEl = (tag, options) => {
      const child = decorate(create(tag, options));
      child.parentElement = el;
      return child;
    };
    return el;
  };
  doc.body = decorate(element());
  doc.createElement = () => decorate(element());
  t.mock.method(view, 'applyRefreshMode', () => {});
  t.mock.method(plugin, 'schedulePersist', () => {});
  t.mock.method(plugin, 'ensureCodeLinksReady', async () => {});

  plugin.data.settings.file_types = { mode: 'except', extensions: [] };
  plugin.data.settings.self_links = { mode: 'only', extensions: ['md'] };
  plugin.data.settings.link_groups = [{ extensions: ['md', 'py'] }];

  const container = decorate(element());
  view.buildSelfLinksControl(container);
  view.buildLinkGroupsControl(container);
  const selfInput = container.children[1].children[0].children[0];
  selfInput.events.click();
  assert.deepEqual(
    view.inputSuggestMenu.selectableEntries
      .filter((e) => e.checkbox)
      .map((e) => e.suggestion.title),
    ['.md', '.py'],
    'File links omits Other while keeping displayed standard formats'
  );
  view.closeInputSuggestMenu();

  const rows = view.linkGroupEditorRows;
  assert.equal(rows.length, 2);
  rows[0].queryInput.events.click();
  assert.deepEqual(
    view.inputSuggestMenu.selectableEntries
      .filter((e) => e.checkbox)
      .map((e) => e.suggestion.title),
    ['Other', '.md', '.py'],
    'Cross-type link groups include Other right before standard formats'
  );
  view.closeInputSuggestMenu();

  const { obsidian } = require('./helpers/obsidian.cjs');
  let menu;
  obsidian.Menu.prototype.showAtMouseEvent = function () {
    menu = this;
  };
  t.after(() => delete obsidian.Menu.prototype.showAtMouseEvent);
  rows[0].button.getBoundingClientRect = () => ({ left: 0, bottom: 0 });
  rows[0].button.events.click({ preventDefault() {} });
  const dup = menu.items.find((i) => i.title === 'Duplicate cross-type link group');
  assert.ok(dup);
  dup.callback();
  assert.equal(rows.length, 3);
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['md', 'py'] },
    { extensions: ['md', 'py'] },
  ]);

  rows[1].button.events.click({ preventDefault() {} });
  const del = menu.items.find((i) => i.title === 'Delete cross-type link group');
  assert.ok(del);
  del.callback();
  assert.equal(rows.length, 2);
  assert.deepEqual(plugin.data.settings.link_groups, [{ extensions: ['md', 'py'] }]);
});
