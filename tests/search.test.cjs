const assert = require('node:assert/strict');
const test = require('node:test');
const { fixture, element } = require('./helpers/obsidian.cjs');
const render = require('../src/render');

test('Search always starts with a type and untyped legacy queries become name queries', (t) => {
  const { view } = fixture(t);
  view.buildFindSection(element());
  assert.equal(view.searchInputEl.value, 'name:');
  assert.equal(view.isSearchFilled(), false);
  assert.equal(view.searchClearButtonEl.disabled, true);
  assert.equal(view.parseSearchQuery('Grafana').source, 'name');
  assert.equal(view.parseSearchQuery('Grafana').hasExplicitSource, true);
  view.commitSearchSelectionFromInput('Grafana');
  assert.equal(view.searchInputEl.value, 'name:Grafana');
  assert.equal(view.normalizeSearchInput('path:Folder/'), 'path:Folder/');
  assert.equal(view.normalizeSearchInput('[status]:done'), '[status]:done');
});

test('Search protects its prefix, keeps type when clearing, and switches via dropdown', (t) => {
  const { view } = fixture(t);
  view.searchInputValue = 'path:Folder/';
  view.buildFindSection(element());
  const input = view.searchInputEl;
  input.setSelectionRange = (start, end) => {
    input.selectionStart = start;
    input.selectionEnd = end;
  };
  input.focus = () => {};
  let prevented = false;
  input.setSelectionRange(5, 5);
  input.events.beforeinput({
    inputType: 'deleteContentBackward',
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  input.setSelectionRange(0, input.value.length);
  input.events.beforeinput({ inputType: 'insertText' });
  assert.equal(input.selectionStart, 5);
  view.searchClearButtonEl.events.click({ preventDefault() {}, stopPropagation() {} });
  assert.equal(input.value, 'path:');
  assert.equal(view.isSearchFilled(), false);
  view.searchSuggestSuppressUntilMs = 0;
  view.showInputSuggestMenu = (el, items, select) => {
    assert(items.some((item) => item.value === 'tag:'));
    select('tag:', { kind: 'source' });
  };
  view.contentEl.win.setTimeout = () => {};
  input.events.click();
  assert.equal(input.value, 'tag:');
  input.value = '';
  input.events.input();
  assert.equal(input.value, 'tag:');
});

test('Find selects only matches; hover highlights neighbors and links in both modes', (t) => {
  const { view, plugin } = fixture(t, {
    blacklist: [{ id: 'completed', query: 'tag:complited', enabled: true }],
  });
  view.searchMode = 'find';
  view.viewWidth = 600;
  view.viewHeight = 400;
  view.camera = { x: 0, y: 0, zoom: 1 };
  view.nodes = [
    'Grafana',
    'GraphFrontier',
    'NATS',
    'Graph archived',
    'Metrics',
    'Notes',
    'Other',
  ].map((label, index) => ({
    id: `${label}.md`,
    label,
    x: index * 20,
    y: 0,
    degree: 0,
    meta: { path: `${label}.md`, name: label, tags: index === 3 ? ['#complited'] : [] },
  }));
  view.nodeById = new Map(view.nodes.map((node) => [node.id, node]));
  view.nodeMetaById = new Map(view.nodes.map((node) => [node.id, node.meta]));
  view.neighborsById = new Map([
    ['Grafana.md', new Set(['Metrics.md', 'Graph archived.md'])],
    ['GraphFrontier.md', new Set(['Notes.md'])],
    ['Graph archived.md', new Set(['NATS.md'])],
  ]);
  view.edges = [
    { source: 'Grafana.md', target: 'Metrics.md' },
    { source: 'Notes.md', target: 'GraphFrontier.md' },
    { source: 'Metrics.md', target: 'Other.md' },
    { source: 'Grafana.md', target: 'Graph archived.md' },
  ];
  view.searchInputEl = { value: 'name:gra' };
  view.syncSearchMatchesLive();
  const alphas = [];
  const links = [];
  const ctx = new Proxy(
    {
      globalAlpha: 1,
      fill() {
        alphas.push(this.globalAlpha);
      },
      stroke() {
        links.push({ alpha: this.globalAlpha, width: this.lineWidth, color: this.strokeStyle });
      },
      measureText() {
        return { width: 0 };
      },
    },
    {
      get(target, key) {
        return key in target ? target[key] : () => {};
      },
    }
  );
  render.drawNodes(view, ctx);
  assert.equal(view.getFilterVisibleNodeIds().has('Graph archived.md'), false);
  assert.equal(alphas.length, 6);
  assert.equal(alphas[0], 1);
  assert.equal(alphas[1], 1);
  assert(alphas[2] < 1);
  assert(alphas[3] < 1);
  assert(alphas[4] < 1);
  assert(alphas[5] < 1);
  assert.equal(
    links.filter((s) => s.color === view.canvasTheme.selection).length,
    2,
    'only found files have selection outlines'
  );
  links.length = 0;
  render.drawEdges(view, ctx);
  assert(
    links.every((link) => link.alpha < 1),
    'search alone does not highlight links'
  );
  plugin.data.settings.show_search_connections = true;
  alphas.length = 0;
  links.length = 0;
  render.drawNodes(view, ctx);
  assert.equal(alphas[3], 1, 'toggle highlights first match neighbor');
  assert.equal(alphas[4], 1, 'toggle highlights second match neighbor');
  assert(alphas[2] < 1, 'hidden match does not highlight its neighbor');
  assert(alphas[5] < 1, 'connections do not extend beyond direct neighbors');
  assert.equal(
    links.filter((s) => s.color === view.canvasTheme.selection).length,
    2,
    'only matching files retain selection outlines'
  );
  links.length = 0;
  render.drawEdges(view, ctx);
  // Edges are stroked once per appearance, highlighted ones last.
  assert.equal(links.length, 2);
  assert(links[0].alpha < 1, 'unrelated link stays dim');
  assert.equal(links[1].alpha, 1, 'both match links share one highlighted stroke');
  plugin.data.settings.show_search_connections = false;
  alphas.length = 0;
  render.drawNodes(view, ctx);
  assert(alphas[3] < 1, 'disabling toggle restores matches-only highlighting');
  for (const mode of ['find', 'filter']) {
    view.searchMode = mode;
    view.searchInputEl.value = mode === 'find' ? 'name:gra' : 'file:';
    view.syncSearchMatchesLive();
    view.hoverNodeId = 'Grafana.md';
    for (let frame = 0; frame < 40; frame++) render.stepFocusSmoothing(view);
    alphas.length = 0;
    render.drawNodes(view, ctx);
    assert.equal(alphas[0], 1, `${mode}: hovered node`);
    assert.equal(alphas[3], 1, `${mode}: hovered node's neighbor`);
    assert(alphas[4] < 1, `${mode}: other match's neighbor stays dim`);
    assert(alphas[5] < 1, `${mode}: unrelated node stays dim`);
    links.length = 0;
    render.drawEdges(view, ctx);
    const hovered = links.at(-1);
    assert.equal(hovered.alpha, 1, `${mode}: hovered node's link`);
    // Highlight grows relative to the base width: 0.43 + 2 physical pixels.
    assert.equal(hovered.width, 1.43);
    assert(links.slice(0, -1).every((link) => link.alpha < 1));
  }
});

test('Show connections control defaults off and updates the saved setting', (t) => {
  const { view, plugin } = fixture(t);
  let frames = 0;
  view.requestFrame = () => {
    frames += 1;
  };
  view.buildFindSection(element());
  const control = view.searchConnectionsToggleEl;
  assert.equal(plugin.getSettings().show_search_connections, false);
  control.events.click();
  assert.equal(plugin.getSettings().show_search_connections, true);
  assert.equal(frames, 1);
  view.buildFindSection(element());
  assert.equal(plugin.getSettings().show_search_connections, true);
  view.searchConnectionsToggleEl.events.click();
  assert.equal(plugin.getSettings().show_search_connections, false);
  assert.equal(frames, 2);
});

test('Show connections highlights neighbor nodes and links after quick-picking a node into Find', (t) => {
  const { view, plugin } = fixture(t);
  view.searchMode = 'find';
  view.viewWidth = 600;
  view.viewHeight = 400;
  view.camera = { x: 0, y: 0, zoom: 1 };
  view.nodes = [
    { id: 'grafana.md', label: 'Grafana', x: 0, y: 0, degree: 1, meta: { path: 'grafana.md' } },
    { id: 'metrics.md', label: 'Metrics', x: 20, y: 0, degree: 1, meta: { path: 'metrics.md' } },
    { id: 'other.md', label: 'Other', x: 40, y: 0, degree: 0, meta: { path: 'other.md' } },
  ];
  view.nodeById = new Map(view.nodes.map((node) => [node.id, node]));
  view.nodeMetaById = new Map(view.nodes.map((node) => [node.id, node.meta]));
  view.neighborsById = new Map([
    ['grafana.md', new Set(['metrics.md'])],
    ['metrics.md', new Set(['grafana.md'])],
  ]);
  view.edges = [{ source: 'grafana.md', target: 'metrics.md' }];
  view.searchInputEl = { value: 'name:' };

  view.applySearchSelectionFromNode(view.nodes[0], { forceSource: 'name' });
  assert.equal(view.getSearchHighlightNodeIds()?.has('grafana.md'), true);

  const alphas = [];
  const links = [];
  const ctx = new Proxy(
    {
      globalAlpha: 1,
      fill() {
        alphas.push(this.globalAlpha);
      },
      stroke() {
        links.push({ alpha: this.globalAlpha });
      },
      measureText() {
        return { width: 0 };
      },
    },
    {
      get(target, key) {
        return key in target ? target[key] : () => {};
      },
    }
  );

  plugin.data.settings.show_search_connections = false;
  render.drawNodes(view, ctx);
  links.length = 0;
  render.drawEdges(view, ctx);
  assert.equal(alphas[0], 1);
  assert(alphas[1] < 1, 'neighbor stays dimmed when Show connections is off');
  assert(alphas[2] < 1);
  assert(links[0].alpha < 1, 'edge stays dimmed when Show connections is off');

  plugin.data.settings.show_search_connections = true;
  alphas.length = 0;
  render.drawNodes(view, ctx);
  links.length = 0;
  render.drawEdges(view, ctx);
  assert.equal(alphas[0], 1);
  assert.equal(alphas[1], 1, 'neighbor highlights when Show connections is on');
  assert(alphas[2] < 1, 'unrelated node stays dimmed');
  assert.equal(links[0].alpha, 1, 'edge highlights when Show connections is on');
});

test('Find keeps every name match and preserves the query when committed', (t) => {
  const { view } = fixture(t);
  view.searchMode = 'find';
  view.nodes = ['Grafana', 'GraphFrontier', 'Photograph', 'NATS'].map((label) => ({
    id: label,
    label,
  }));
  view.searchInputEl = { value: 'name:Gra' };
  view.syncSearchMatchesLive();
  assert.deepEqual(
    [...view.getSearchHighlightNodeIds()],
    ['Grafana', 'GraphFrontier', 'Photograph']
  );
  view.commitSearchSelectionFromInput('name:Gra');
  assert.deepEqual(
    [...view.getSearchHighlightNodeIds()],
    ['Grafana', 'GraphFrontier', 'Photograph']
  );
  assert.equal(view.searchInputEl.value, 'name:Gra');
  assert.equal(view.searchSelectedNodeId, null);
  view.searchInputEl.value = 'name:absent';
  view.syncSearchMatchesLive();
  assert.equal(view.getSearchHighlightNodeIds(), null);
});

test('Filter retains single-name focus', (t) => {
  const { view } = fixture(t);
  view.searchMode = 'filter';
  view.nodes = [
    { id: 'graph', label: 'Graph' },
    { id: 'grafana', label: 'Grafana' },
  ];
  view.searchInputEl = { value: 'name:Gra' };
  view.kickLayoutSearch = () => {};
  view.commitSearchSelectionFromInput('name:Gra');
  assert.equal(view.searchSelectedNodeId, 'grafana');
  assert.equal(view.getSearchHighlightNodeIds(), null);
  view.nodeById = new Map(view.nodes.map((node) => [node.id, node]));
  view.hoverNodeId = 'grafana';
  for (let frame = 0; frame < 40; frame++) render.stepFocusSmoothing(view);
  assert.equal(view.hoverFocusNodeId, 'grafana');
  assert.equal(view.hoverFocusProgress, 1);
});

test('Filter keeps all same-name nodes and each direct neighborhood', (t) => {
  const { view } = fixture(t);
  view.searchMode = 'filter';
  view.nodes = [
    { id: 'one/Alpha.md', label: 'Alpha' },
    { id: 'two/Alpha.md', label: 'Alpha' },
    { id: 'three/alpha.md', label: 'alpha' },
    { id: 'x.md', label: 'X' },
    { id: 'y.md', label: 'Y' },
    { id: 'z.md', label: 'Z' },
  ];
  view.nodeById = new Map(view.nodes.map((n) => [n.id, n]));
  view.neighborsById = new Map([
    ['one/Alpha.md', new Set(['x.md'])],
    ['two/Alpha.md', new Set(['y.md'])],
    ['x.md', new Set(['one/Alpha.md', 'z.md'])],
  ]);
  view.searchInputEl = { value: 'name:Alpha' };
  view.commitSearchSelectionFromInput('name:Alpha');
  assert.deepEqual(
    [...view.getSearchModeVisibleNodeIds()].sort(),
    ['one/Alpha.md', 'two/Alpha.md', 'three/alpha.md', 'x.md', 'y.md'].sort()
  );
  view.applySearchSelectionFromNode(view.nodes[1], { forceSource: 'name' });
  assert.equal(view.getSearchModeVisibleNodeIds().has('one/Alpha.md'), true);
  assert.equal(view.getSearchModeVisibleNodeIds().has('two/Alpha.md'), true);
  view.commitSearchSelectionFromInput('name:absent');
  assert.equal(view.getSearchModeVisibleNodeIds().size, 0);
});

test('Filter draws connections for every same-name center, not only the first', (t) => {
  const { view } = fixture(t);
  view.searchMode = 'filter';
  view.viewWidth = 800;
  view.viewHeight = 600;
  view.nodes = ['a', 'b', 'x', 'y'].map((id, i) => ({
    id,
    label: i < 2 ? 'Same' : id,
    x: i * 20,
    y: 0,
    degree: 0,
    meta: {},
  }));
  view.nodeById = new Map(view.nodes.map((n) => [n.id, n]));
  view.neighborsById = new Map([
    ['a', new Set(['x'])],
    ['b', new Set(['y'])],
  ]);
  view.edges = [
    { source: 'a', target: 'x' },
    { source: 'b', target: 'y' },
    { source: 'x', target: 'y' },
  ];
  view.searchInputEl = { value: 'name:Same' };
  view.markSearchVisibilityDirty();
  const starts = [];
  const ctx = new Proxy(
    {
      moveTo(x, y) {
        starts.push([x, y]);
      },
    },
    {
      get(target, key) {
        return key in target ? target[key] : () => {};
      },
    }
  );
  render.drawEdges(view, ctx);
  assert.equal(starts.length, 2, 'both center edges, without the neighbor-to-neighbor edge');
});

test('line: matches words on one line of note text, as in Obsidian search', () => {
  const lines = ['deploy nats to staging', 'nats lag alert', 'restart "the job" later'];
  for (const [query, expected] of [
    ['nats', true],
    ['NATS staging', true],
    ['(nats alert)', true],
    ['staging alert', false],
    ['"the job"', true],
    ['"job the"', false],
    ['12', false],
    ['', false],
  ])
    assert.equal(render.lineQueryMatches(lines, query), expected, query);
});

test('note text is read only after line: is used, and again when a note changes', async (t) => {
  const { plugin, app, view } = fixture(t);
  const file = { path: 'a.md', basename: 'a', extension: 'md', stat: { mtime: 1 } };
  let text = 'Deploy NATS\nother line';
  app.vault.getMarkdownFiles = () => [file];
  app.vault.getAbstractFileByPath = (path) => (path === file.path ? file : null);
  app.metadataCache.getFileCache = () => ({});
  app.vault.cachedRead = async () => text;
  plugin.data.settings.hide_orphans = false;
  const reads = t.mock.method(plugin, 'readNoteLines');
  const collect = () => Object.getPrototypeOf(plugin).collectGraphData.call(plugin);
  collect();
  assert.equal(reads.mock.callCount(), 0, 'no reads without line: queries');

  t.mock.method(plugin, 'scheduleRefreshAllViews', () => {});
  const matches = (query) =>
    view.nodeMatchesParsedGroup(collect().nodes[0].meta, plugin.parseGroupQuery(query));
  assert.equal(matches('line:deploy nats'), false, 'text is not read yet');
  // The first line: query schedules a refresh; that refresh reads the notes.
  collect();
  assert.equal(reads.mock.callCount(), 1);
  await reads.mock.calls[0].result;
  assert.deepEqual(collect().nodes[0].meta.lines, ['deploy nats', 'other line']);
  assert.equal(matches('line:deploy nats'), true);
  assert.equal(matches('line:deploy other'), false);
  assert.equal(reads.mock.callCount(), 1, 'unchanged notes are not read again');

  text = 'renamed';
  file.stat.mtime = 2;
  collect();
  assert.equal(reads.mock.callCount(), 2);
  await reads.mock.calls[1].result;
  assert.equal(matches('line:renamed'), true);
});

test('file-type:, ext: and type: aliases work in query suggestions and Search find/filter modes', (t) => {
  const { plugin, view } = fixture(t);
  const { OTHER_FILE_EXTENSION_KEY } = require('../src/constants');
  plugin.groupSuggestionIndex = {
    tags: new Set(),
    paths: new Set(),
    files: new Set(),
    extensions: new Set(['md', 'py', 'other']),
    sections: new Set(),
    properties: new Map(),
  };

  assert(
    view
      .getQueryTypeSuggestions('type', { allowName: true, showWhenTyping: true })
      .some((item) => item.value === 'file-type:'),
    'typing type surfaces file-type: query option'
  );
  assert(
    view
      .getQueryTypeSuggestions('file-type', { allowName: true, showWhenTyping: true })
      .some((item) => item.value === 'file-type:'),
    'typing file-type surfaces file-type: query option'
  );
  for (const prefix of ['file-type:', 'ext:', 'type:']) {
    const pack = view.getGroupQuerySuggestions(prefix);
    assert.deepEqual(
      pack.items.map((item) => item.value),
      ['file-type:md', 'file-type:other', 'file-type:py'],
      `${prefix} returns formatted extension suggestions`
    );
  }
  assert.deepEqual(
    view.getGroupQuerySuggestions('file-type:.py').items.map((item) => item.value),
    ['file-type:py']
  );
  assert(
    view
      .getSearchSuggestionPack('name:file-type')
      .items.some((item) => item.value === 'file-type:' && item.kind === 'source'),
    'typing file-type inside Search surfaces file-type: source switch'
  );

  view.searchInputValue = 'name:';
  view.buildFindSection(element());
  const input = view.searchInputEl;
  input.selectionStart = 4;
  input.selectionEnd = 4;
  let shownMenus = [];
  view.searchSuggestSuppressUntilMs = 0;
  view.contentEl.win.setTimeout = (fn) => fn();
  view.showInputSuggestMenu = (_el, items, select, opts) => {
    shownMenus.push({ title: opts?.title || '', items });
    if (shownMenus.length === 1) select('file-type:', { kind: 'source' });
  };
  input.events.click();
  assert.equal(shownMenus.length, 2);
  assert.equal(shownMenus[0].title, 'Search options');
  assert.deepEqual(
    shownMenus[1].items.map((item) => item.value),
    ['file-type:md', 'file-type:other', 'file-type:py'],
    'choosing file-type: opens extension values immediately'
  );
  assert.equal(input.value, 'file-type:');

  shownMenus = [];
  input.selectionStart = input.value.length;
  input.events.click();
  assert.deepEqual(
    shownMenus[0].items.map((item) => item.value),
    ['file-type:md', 'file-type:other', 'file-type:py'],
    'clicking empty file-type: shows extension values instead of Search options'
  );

  view.nodes = [
    { id: 'doc.md', label: 'doc', meta: { path: 'doc.md', fileType: 'md' } },
    { id: 'app.py', label: 'app', meta: { path: 'app.py', fileType: 'py' } },
    {
      id: 'dump.2026',
      label: 'dump',
      meta: { path: 'dump.2026', fileType: OTHER_FILE_EXTENSION_KEY },
    },
  ];
  view.nodeById = new Map(view.nodes.map((node) => [node.id, node]));
  view.nodeMetaById = new Map(view.nodes.map((node) => [node.id, node.meta]));

  for (const [query, expected] of [
    ['file-type:md', ['doc.md']],
    ['ext:md', ['doc.md']],
    ['file-type:py', ['app.py']],
    ['ext:.py', ['app.py']],
    ['type:py', ['app.py']],
    ['file-type:other', ['dump.2026']],
  ]) {
    view.searchInputEl.value = query;
    view.syncSearchMatchesLive();
    assert.deepEqual([...view.searchMatchedNodeIds], expected, `find ${query}`);
  }

  view.searchMode = 'filter';
  view.searchInputEl.value = 'file-type:py';
  view.syncSearchMatchesLive();
  assert.deepEqual([...view.getFilterVisibleNodeIds()], ['app.py']);
});
