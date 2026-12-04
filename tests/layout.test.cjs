const assert = require('node:assert/strict');
const test = require('node:test');
const { fixture, deferred, element, notices, loadSource } = require('./helpers/obsidian.cjs');

function holdWrite(t, adapter) {
  const entered = deferred();
  const release = deferred();
  const original = adapter.write.bind(adapter);
  t.mock.method(adapter, 'write', async (...args) => {
    entered.resolve();
    await release.promise;
    return original(...args);
  });
  return { entered: entered.promise, release: release.resolve };
}

function settingsPanelFixture(t, data = {}) {
  const f = fixture(t, data);
  const { view } = f;
  view.sidePanelEl = element();
  view.sidePanelOpen = true;
  const builders = {};
  for (const method of [
    'buildFindSection',
    'buildGroupEditorSection',
    'buildQueryRuleEditorSection',
    'buildLayoutList',
    'addSideSaveLayoutButton',
    'buildFileTypesControl',
    'buildSelfLinksControl',
    'buildLinkGroupsControl',
  ]) {
    builders[method] = t.mock.method(view, method, (parent) => parent.createDiv({ text: method }));
  }
  view.buildSidePanel = Object.getPrototypeOf(view).buildSidePanel;
  view.buildSidePanel();
  return { ...f, builders };
}

test('a side panel rebuild, such as a layout switch, keeps the panel scrolled where it was', (t) => {
  const { view } = settingsPanelFixture(t);
  view.sidePanelEl.empty = function () {
    this.children.length = 0;
    this.scrollTop = 0;
  };
  view.sidePanelEl.scrollTop = 400;
  view.buildSidePanel();
  assert.equal(view.sidePanelEl.scrollTop, 400);
});

test('sidebar order is Search, Settings tabs, Layout and each existing builder is reused once', (t) => {
  const { view, builders } = settingsPanelFixture(t, {
    settings: { file_types: { mode: 'except', extensions: [] } },
    view_state: {
      side_panel_sections: { display: false, groups: false, physics: false, selection: false },
    },
  });
  const sections = view.sidePanelEl.children[1].children;
  assert.deepEqual(
    sections.map((section) => section.children[0].text),
    ['Search', 'Settings', 'Layout']
  );
  const tabs = [...view.settingsTabs];
  assert.deepEqual(
    tabs.map(([id]) => id),
    ['groups', 'display', 'physics', 'files']
  );
  const settings = sections[1].children[1];
  assert.equal(settings.children[0].attributes.role, 'tablist');
  assert.deepEqual(
    settings.children.slice(1),
    tabs.map(([, { panel }]) => panel)
  );
  const groups = view.settingsTabs.get('groups').panel;
  const display = view.settingsTabs.get('display').panel;
  const filesPanel = view.settingsTabs.get('files').panel;
  const groupList = groups.children.find((child) => child.children[0]?.text === 'Groups')
    .children[1];
  assert.equal(builders.buildGroupEditorSection.mock.calls[0].arguments[0], groupList);
  assert.equal(builders.buildGroupEditorSection.mock.callCount(), 1);
  // One Filters editor (Exclude/Include only) + Show only groups sit in the Filters subgroup of Groups.
  const filters = groups.children.find((child) => child.children[0]?.text === 'Filters')
    .children[1];
  assert.deepEqual(
    builders.buildQueryRuleEditorSection.mock.calls.map((call) => call.arguments[0]),
    [filters.children[0]]
  );
  assert.equal(builders.buildFindSection.mock.calls[0].arguments[0], sections[0].children[1]);
  assert.equal(
    builders.addSideSaveLayoutButton.mock.calls[0].arguments[0],
    sections[2].children[1]
  );
  const descendants = (node) => [node, ...node.children.flatMap(descendants)];
  const controls = descendants(display);
  for (const key of [
    'node_border_width',
    'dim_low_degree_nodes',
    'show_arrows',
    'reverse_arrows',
    'custom_background',
    'background_color',
    'grid_color',
    'grid_opacity',
    'grid_line_width',
  ])
    assert(controls.includes(view.sideControls.get(key).input), `${key} stays in Display`);
  const effects = view.settingsTabs.get('physics').panel.children.at(-1);
  assert.equal(effects.children[0].text, 'Effects', 'Effects closes the Physics tab');
  assert.equal(
    effects.children[0].cls,
    'graphfrontier-sidepanel-section-toggle',
    'Effects parent section remains collapsible'
  );
  assert.deepEqual(
    effects.children[1].children.map((child) => child.children[0].text),
    ['Grow', 'Wave'],
    'Grow and Wave sit inside Effects as non-collapsible groups'
  );
  assert.equal(
    descendants(effects.children[1]).some(
      (el) => el.cls === 'graphfrontier-sidepanel-section-toggle'
    ),
    false,
    'Grow and Wave inside Effects are not collapsible'
  );
  assert.deepEqual(
    descendants(effects.children[1])
      .filter((el) => el.cls === 'graphfrontier-groups-title')
      .map((el) => el.text),
    ['Grow', 'Wave']
  );
  assert(
    descendants(view.settingsTabs.get('physics').panel).includes(
      view.sideControls.get('physics_steps_per_frame').input
    ),
    'Physics speed lives in Physics tab'
  );
  // Groups holds Groups and Filters (Exclude/Include only rules).
  const [groupSection, filtersSection] = groups.children;
  assert.equal(groups.children.length, 2);
  assert.equal(groupSection.children[0].text, 'Groups');
  assert.equal(filtersSection.children[0].text, 'Filters');
  assert.equal(filters.children.length, 1);
  const [rulesGroup] = filters.children;
  assert.equal(rulesGroup.cls, 'graphfrontier-sidepanel-group', 'divider as in Display');
  assert.equal(rulesGroup.children[0].text, 'buildQueryRuleEditorSection');
  // Files tab holds collapsible Files (with top switches above File types and File links), Cross-type link groups, and Custom lists.
  const [filesSubSection, crossLinksSection, customListsSection] = filesPanel.children;
  assert.equal(filesSubSection.children[0].text, 'Files');
  assert.equal(crossLinksSection.children[0].text, 'Cross-type link groups');
  assert.equal(customListsSection.children[0].text, 'Custom lists');
  const filesGroup = filesSubSection.children[1].children[0];
  assert.equal(filesGroup.children.at(-2).text, 'buildFileTypesControl');
  assert.equal(filesGroup.children.at(-1).text, 'buildSelfLinksControl');
  for (const key of ['existing_files_only', 'hide_orphans', 'show_only_groups'])
    assert(descendants(filesGroup).includes(view.sideControls.get(key).input), `${key} in Files`);
  assert.equal(builders.buildFileTypesControl.mock.calls.length, 1);
  assert.equal(builders.buildSelfLinksControl.mock.calls.length, 1);
  assert.equal(builders.buildLinkGroupsControl.mock.calls.length, 1);
  assert(
    descendants(view.settingsTabs.get('physics').panel).includes(
      view.sideControls.get('repel_strength').input
    )
  );
  assert.equal(view.sideControls.get('repel_strength').input.min, '3');
  assert.equal(
    descendants(view.settingsTabs.get('physics').panel).includes(
      view.sideControls.get('orphan_contour').input
    ),
    false,
    'orphan_contour moved out of Physics tab'
  );
  assert.equal(
    descendants(view.settingsTabs.get('physics').panel).includes(
      view.sideControls.get('orphan_push').input
    ),
    false,
    'orphan_push moved out of Physics tab'
  );
  assert.equal(
    descendants(view.settingsTabs.get('physics').panel).includes(
      view.sideControls.get('orphan_pushback').input
    ),
    false,
    'orphan_pushback moved out of Physics tab'
  );
  assert(
    descendants(filesGroup.children[0]).includes(view.sideControls.get('hide_orphans').input),
    'Show orphans starts the Files controls'
  );
  assert.equal(
    filesGroup.children[1],
    view.orphanRepelControlsEl,
    'orphan repel sliders live immediately below Show orphans'
  );
  assert.equal(view.orphanRepelControlsEl.hidden, true, 'hidden when Show orphans is off');
  assert(
    descendants(view.orphanRepelControlsEl).includes(view.sideControls.get('orphan_contour').input)
  );
  assert(
    descendants(view.orphanRepelControlsEl).includes(view.sideControls.get('orphan_push').input)
  );
  assert.equal(view.sideControls.get('orphan_push').input.min, '0');
  assert.equal(view.sideControls.get('orphan_push').input.max, '20');
  assert(
    descendants(view.orphanRepelControlsEl).includes(view.sideControls.get('orphan_pushback').input)
  );
  assert.equal(view.sideControls.get('orphan_pushback').input.min, '0');
  assert.equal(view.sideControls.get('orphan_pushback').input.max, '1');
  assert.equal(view.sideControls.get('orphan_pushback').input.step, '0.001');
  assert.equal(view.formatSliderValue(0.31, 0.001), '0.310');

  const plugin = view.plugin;
  const clampedRepel = Object.getPrototypeOf(plugin).normalizeData.call(plugin, {
    settings: {
      repel_strength: 0,
      orphan_contour: 1,
      orphan_push: 99,
      orphan_pushback: -3,
    },
    saved_layout_settings: {
      repel_strength: 0,
      orphan_contour: 1,
      orphan_push: -5,
      orphan_pushback: 42,
    },
  });
  assert.equal(clampedRepel.settings.repel_strength, 3);
  assert.equal(clampedRepel.saved_layout_settings.repel_strength, 3);
  assert.equal(clampedRepel.settings.orphan_contour, true);
  assert.equal(clampedRepel.saved_layout_settings.orphan_contour, true);
  assert.equal(clampedRepel.settings.orphan_push, 20);
  assert.equal(clampedRepel.saved_layout_settings.orphan_push, 0);
  assert.equal(clampedRepel.settings.orphan_pushback, 0);
  assert.equal(clampedRepel.saved_layout_settings.orphan_pushback, 1);
  // Selection modifiers (and MCP on desktop) live in the header gear Preferences popover with plain headings (no collapsible accordions).
  assert(view.gearPopoverEl, 'gear popover exists');
  assert.equal(view.gearPopoverEl.hidden, true, 'gear popover closed by default');
  assert.equal(
    descendants(view.gearPopoverEl).some(
      (el) => el.cls === 'graphfrontier-sidepanel-section-toggle'
    ),
    false,
    'Preferences popover uses plain headings without collapsible toggles'
  );
  assert(
    descendants(view.gearPopoverEl).some(
      (el) => el.cls === 'graphfrontier-groups-title' && el.text === 'Selection'
    ),
    'Selection heading in Preferences popover'
  );
  assert(
    descendants(view.gearPopoverEl).includes(view.sideControls.get('selection_box_modifier').input),
    'Selection lives inside header gear popover'
  );
  view.selectSettingsTab('display');
  assert.equal(display.hidden, false, 'legacy collapsed Display does not hide tab content');
});

test('Settings tabs are accessible, compact, persist through rebuild and never wake or dirty physics', (t) => {
  const { view, plugin } = settingsPanelFixture(t);
  const persist = t.mock.method(plugin, 'schedulePersist', () => {});
  t.mock.method(view, 'kickLayoutSearch', () => assert.fail('No physics kick for tabs'));
  view.layoutPaused = true;
  view.layoutAutosaveDirty = false;
  const groups = view.settingsTabs.get('groups');
  assert.equal(groups.button.attributes['aria-selected'], 'true');
  assert.equal(groups.button.attributes.role, 'tab');
  assert.equal(groups.panel.attributes.role, 'tabpanel');
  assert.equal(groups.button.attributes['aria-controls'], groups.panel.id);
  assert.equal(groups.panel.attributes['aria-labelledby'], groups.button.id);
  const key = (key) => ({ key, preventDefault() {}, stopPropagation() {} });
  groups.button.events.keydown(key('ArrowRight'));
  assert.equal(plugin.getSettingsTab(), 'display');
  assert.equal(view.settingsTabs.get('display').button.focused, true);
  assert.equal(groups.button.tabIndex, -1);
  assert.equal(groups.panel.hidden, true);
  assert.equal(persist.mock.callCount(), 1);
  view.settingsTabs.get('display').button.events.keydown(key('End'));
  assert.equal(plugin.getSettingsTab(), 'files');
  view.settingsTabs.get('files').button.events.keydown(key('ArrowRight'));
  assert.equal(plugin.getSettingsTab(), 'groups');
  view.settingsTabs.get('groups').button.events.keydown(key('ArrowLeft'));
  assert.equal(plugin.getSettingsTab(), 'files');
  view.settingsTabs.get('files').button.events.keydown(key('Home'));
  assert.equal(plugin.getSettingsTab(), 'groups');
  view.settingsTabs.get('physics').button.events.click();
  const calls = persist.mock.callCount();
  view.selectSettingsTab('physics');
  view.selectSettingsTab('not-a-tab');
  assert.equal(persist.mock.callCount(), calls);
  view.buildSidePanel();
  assert.equal(view.settingsTabs.get('physics').panel.hidden, false);
  assert.equal(view.layoutPaused, true);
  assert.equal(view.layoutAutosaveDirty, false);
  const css = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../src/static/styles.css'),
    'utf8'
  );
  assert.match(
    css,
    /\.graphfrontier-settings-tabs\s*\{[^}]*grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/
  );
  assert.match(css, /\.graphfrontier-settings-panel\[hidden\]\s*\{\s*display:\s*none/);
});

test('Settings tab is a preference, excluded from snapshots/files and preserved by bootstrap and layout activation', async (t) => {
  const { view, plugin, putLayout, writes, flushTimers, preferences } = settingsPanelFixture(t, {
    view_state: { settings_tab: 'physics' },
  });
  assert.equal(plugin.getSettingsTab(), 'physics');
  assert.equal('settings_tab' in view.captureLayoutSnapshot('data.json').view_state, false);
  await view.saveCurrentLayout({ silent: true });
  assert.equal('settings_tab' in JSON.parse(writes.at(-1).contents).view_state, false);
  assert.equal(plugin.getSettingsTab(), 'physics');
  putLayout({ view_state: { settings_tab: 'selection' } }, 'other.json');
  await view.loadSavedLayout({ layoutFileName: 'other.json', silent: true });
  assert.equal(plugin.getSettingsTab(), 'physics', 'layout tab cannot overwrite preference');
  assert.equal(view.settingsTabs.get('physics').panel.hidden, false);
  view.selectSettingsTab('display');
  await plugin.persistPluginDataOnly();
  assert.equal(preferences.at(-1).view_state.settings_tab, 'display');
  await plugin.bootstrapActiveLayoutData();
  assert.equal(plugin.getSettingsTab(), 'display');
  view.buildSidePanel();
  assert.equal(view.settingsTabs.get('display').panel.hidden, false);
  assert.equal(
    plugin.normalizeData({ view_state: { settings_tab: 'invalid' } }).view_state.settings_tab,
    'groups'
  );
  flushTimers();
});

function asymmetricStar(t, settle = true) {
  const f = fixture(t);
  let seed = 3;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const ids = ['hub.md', ...Array.from({ length: 6 }, (_, i) => `neighbor-${i}.md`)];
  f.graph.nodes = ids.map((id) => ({ id, label: id }));
  f.graph.edges = ids.slice(1).map((target) => ({ source: ids[0], target }));
  f.plugin.data.saved_positions = Object.fromEntries(
    ids.map((id, i) => {
      const angle = (i * Math.PI) / 3 + (random() - 0.5) * 0.8;
      const radius = 25 + random() * 180;
      return [id, { x: 33 + radius * Math.cos(angle), y: -17 + radius * Math.sin(angle) }];
    })
  );
  f.view.nodeById = new Map();
  f.view.refreshFromVault({ keepCamera: true, forceSavedPositions: true });
  if (settle) {
    for (let i = 0; i < 5000 && !f.view.layoutPaused; i++) f.view.stepSimulation();
    assert.equal(f.view.layoutPaused, true, 'asymmetric six-neighbor star settles');
  }
  return f;
}

function positions(view) {
  return view.nodes.map(({ id, x, y }) => ({ id, x, y }));
}

function frameLoop(view) {
  const frames = [];
  view.contentEl.win.requestAnimationFrame = (callback) => {
    frames.push(callback);
    return frames.length;
  };
  view.runFrame = loadSource('view.js').GraphFrontierView.prototype.runFrame;
  return frames;
}

test('default physics_steps_per_frame is 1 for smooth single-step frames', () => {
  const { DEFAULT_DATA } = loadSource('constants.js');
  assert.equal(DEFAULT_DATA.settings.physics_steps_per_frame, 1);
});

for (const speed of [1, 3, 5]) {
  for (const cost of [0, 3, 10]) {
    test(`frame runs one physics step for speed=${speed} with ${cost}ms step and renders/smooths once`, (t) => {
      const { view } = fixture(t, { settings: { physics_steps_per_frame: speed } });
      const frames = frameLoop(view);
      let now = 0;
      t.mock.method(performance, 'now', () => now);
      const step = t.mock.method(view, 'stepSimulation', () => {
        now += cost;
      });
      const camera = t.mock.method(view, 'stepCameraSmoothing', () => {});
      const focus = t.mock.method(view, 'stepFocusSmoothing', () => {});
      const render = t.mock.method(view, 'render', () => {});
      view.runFrame();
      assert.equal(step.mock.callCount(), 1);
      assert.equal(camera.mock.callCount(), 1);
      assert.equal(focus.mock.callCount(), 1);
      assert.equal(render.mock.callCount(), 1);
      assert.equal(frames.length, 1);
      assert.equal(view.layoutAutosaveBatch, null);
    });
  }
}

for (const drag of ['node', 'selection']) {
  test(`${drag} drag allows only one physics step per frame`, (t) => {
    const { view } = fixture(t, { settings: { physics_steps_per_frame: 3 } });
    frameLoop(view);
    t.mock.method(performance, 'now', () => 0);
    if (drag === 'node') view.dragNodeId = 'alpha.md';
    else view.dragSelectionOffsets = new Map([['alpha.md', { x: 0, y: 0 }]]);
    const step = t.mock.method(view, 'stepSimulation', () => {});
    view.runFrame();
    assert.equal(step.mock.callCount(), 1);
  });
}

test('single-step frame stops when physics pauses and does not repeat paused steps next frame', (t) => {
  const { view } = fixture(t, { settings: { physics_steps_per_frame: 3 } });
  frameLoop(view);
  t.mock.method(performance, 'now', () => 0);
  let calls = 0;
  t.mock.method(view, 'stepSimulation', () => {
    calls += 1;
    view.layoutPaused = true;
  });
  view.runFrame();
  assert.equal(calls, 1);
  view.runFrame();
  assert.equal(calls, 1);
});

for (const guard of ['closed', 'metadata', 'backups']) {
  test(`frame ${guard} guard prevents all physics/autosave work`, (t) => {
    const { view, plugin } = fixture(t, { settings: { layout_autosave: true } });
    const frames = frameLoop(view);
    view.layoutAutosaveDirty = true;
    view.layoutStillFrames = 5;
    if (guard === 'closed') view.isOpen = false;
    if (guard === 'metadata') view.waitingForMetadata = true;
    if (guard === 'backups') plugin.backups = { restoring: true };
    const step = t.mock.method(view, 'stepSimulation', () =>
      assert.fail('No physics through guard')
    );
    const render = t.mock.method(view, 'render', () => {});
    view.runFrame();
    assert.equal(step.mock.callCount(), 0);
    assert.equal(view.layoutStillFrames, 5);
    assert.equal(render.mock.callCount(), guard === 'closed' ? 0 : 1);
    assert.equal(frames.length, 0, 'guards wait for an event, not perpetual frames');
  });
}

test('a guard activated inside a batch stops further steps and its autosave flush', (t) => {
  const { view, plugin } = fixture(t, {
    settings: { layout_autosave: true, physics_steps_per_frame: 3 },
  });
  frameLoop(view);
  t.mock.method(performance, 'now', () => 0);
  view.layoutAutosaveDirty = true;
  view.layoutStillFrames = 5;
  const step = t.mock.method(view, 'stepSimulation', () => {
    plugin.backups = { restoring: true };
  });
  view.runFrame();
  assert.equal(step.mock.callCount(), 1);
  assert.equal(view.layoutStillFrames, 5);
  assert.equal(view.layoutAutosaveBatch, null);
});

test('physics frames stay single-step and speed 1, 3, 5 scales per-step motion cleanly until settling', (t) => {
  const cloneStar = (speed) => {
    const base = asymmetricStar(t, false);
    base.plugin.data.settings.physics_steps_per_frame = speed;
    return base;
  };
  const state = (view) => view.nodes.map(({ id, x, y, vx, vy }) => ({ id, x, y, vx, vy }));

  const framed = cloneStar(3);
  const direct = fixture(t, framed.view.captureLayoutSnapshot('data.json'));
  direct.graph.nodes = framed.graph.nodes.map((node) => ({ ...node }));
  direct.graph.edges = framed.graph.edges.map((edge) => ({ ...edge }));
  direct.view.nodeById = new Map();
  direct.view.refreshFromVault({ keepCamera: true, forceSavedPositions: true });
  frameLoop(framed.view);
  framed.view.runFrame();
  direct.view.stepSimulation();
  assert.deepEqual(
    state(framed.view),
    state(direct.view),
    'single-step frame matches stepSimulation'
  );
  assert.equal(framed.view.layoutPaused, direct.view.layoutPaused);

  const runs = [1, 3, 5].map((speed) => {
    const entry = cloneStar(speed);
    frameLoop(entry.view);
    const startPos = entry.view.nodes.map(({ x, y }) => ({ x, y }));
    const stepSpy = t.mock.method(entry.view, 'stepSimulation');
    for (let frame = 0; frame < 10; frame++) entry.view.runFrame();
    assert.equal(stepSpy.mock.callCount(), 10, `speed=${speed} runs strictly 1 step per frame`);
    const disp = entry.view.nodes.reduce(
      (sum, node, idx) => sum + Math.hypot(node.x - startPos[idx].x, node.y - startPos[idx].y),
      0
    );
    for (let i = 0; i < 2000 && !entry.view.layoutPaused; i++) entry.view.stepSimulation();
    assert.equal(entry.view.layoutPaused, true, `speed=${speed} settles cleanly`);
    return { speed, disp };
  });
  assert(
    runs[0].disp < runs[1].disp && runs[1].disp < runs[2].disp,
    `expected strictly increasing displacement across speeds 1/3/5, got ${JSON.stringify(runs)}`
  );
});

test('a frame with a moving physics step resets idle debounce and later quiet step advances it once', (t) => {
  const { view, writes } = fixture(t, {
    settings: { layout_autosave: true, physics_steps_per_frame: 3 },
  });
  const { stepLayoutAutosave } = loadSource('physics.js');
  frameLoop(view);
  t.mock.method(performance, 'now', () => 0);
  view.layoutAutosaveDirty = true;
  view.layoutStillFrames = 5;
  let calls = 0;
  t.mock.method(view, 'stepSimulation', () => stepLayoutAutosave(view, calls++ === 0));
  view.runFrame();
  assert.equal(calls, 1);
  assert.equal(view.layoutStillFrames, 0);
  view.runFrame();
  assert.equal(calls, 2);
  assert.equal(view.layoutStillFrames, 1, 'quiet frame counts as one idle animation frame');
  assert.equal(writes.length, 0);
});

for (const mode of ['settling', 'paused', 'empty']) {
  test(`${mode} frame autosave still requires eight idle animation frames and writes only once`, async (t) => {
    const { view, plugin, graph, writes } = fixture(t, {
      settings: {
        layout_autosave: true,
        repel_strength: 0,
        center_strength: 0,
        base_link_strength: 0,
      },
      saved_positions: { 'alpha.md': { x: 0, y: 0 } },
    });
    if (mode === 'empty') graph.nodes = [];
    view.refreshFromVault({ keepCamera: true, forceSavedPositions: true });
    if (mode === 'paused') view.layoutPaused = true;
    view.layoutAutosaveDirty = true;
    frameLoop(view);
    t.mock.method(performance, 'now', () => 0);
    const step = t.mock.method(view, 'stepSimulation');
    const save = t.mock.method(view, 'saveCurrentLayout');
    for (let frame = 1; frame <= 7; frame++) {
      view.runFrame();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(view.layoutStillFrames, frame);
      assert.equal(writes.length, 0);
    }
    view.runFrame();
    await new Promise((resolve) => setImmediate(resolve));
    if (mode !== 'settling') assert.equal(step.mock.callCount(), 0);
    else
      assert.equal(step.mock.callCount(), 8, 'stop exactly when the eighth physical step pauses');
    assert.equal(writes.length, 1);
    assert.equal(save.mock.callCount(), 1);
    assert.equal(view.layoutAutosaveDirty, false);
    assert.equal(view.layoutStillFrames, 0);
    if (mode === 'settling') assert(plugin.data.saved_layout_sleep['']);
    for (let frame = 0; frame < 10; frame++) view.runFrame();
    assert.equal(save.mock.callCount(), 1);
  });
}

test('proven settled sleep round-trips and survives topology-neutral passive refreshes', async (t) => {
  const { view, plugin, writes, putLayout } = asymmetricStar(t);
  const settled = positions(view);
  assert.equal(await view.saveCurrentLayout({ silent: true }), true);
  const saved = JSON.parse(writes.at(-1).contents);
  assert.equal(saved.saved_layout_sleep[''].nodes.length, 7);
  assert.deepEqual(plugin.normalizeData(saved).saved_layout_sleep, saved.saved_layout_sleep);
  await view.onOpen();
  assert.deepEqual(positions(view), settled);
  for (let i = 0; i < 600; i++) view.stepSimulation();
  assert.deepEqual(positions(view), settled);
  view.refreshFromVault({ keepCamera: true, passive: true, metadataResolved: true });
  view.layoutPaused = false;
  view.stepSimulation();
  assert.deepEqual(positions(view), settled, 'unchanged rebuild preserves WeakMap sleep');

  // With momentum-conserving forces the settled star is a true equilibrium, so a fresh
  // resume need not move it on its first step: check that physics resumes and settles.
  delete saved.saved_layout_sleep;
  putLayout(saved);
  await view.onOpen();
  assert.equal(view.layoutPaused, false, 'legacy layout without sleep data resumes physics');
  for (let i = 0; i < 5000 && !view.layoutPaused; i++) view.stepSimulation();
  assert.equal(view.layoutPaused, true, 'legacy layout remains compatible and settles normally');
});

test('first real autosave after settling includes sleep before fresh resume', async (t) => {
  const { view, plugin, writes } = asymmetricStar(t, false);
  plugin.data.settings.layout_autosave = true;
  for (let i = 0; i < 5000 && !view.layoutPaused; i++) view.stepSimulation();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0].contents).saved_layout_sleep[''].nodes.length, 7);
  const settled = positions(view);
  await view.onOpen();
  for (let i = 0; i < 600; i++) view.stepSimulation();
  assert.deepEqual(positions(view), settled);
});

test('moving explicit snapshot is not marked sleeping even after save zeros velocities', async (t) => {
  const { view, writes } = asymmetricStar(t, false);
  view.stepSimulation();
  assert(view.nodes.some((node) => Math.hypot(node.vx, node.vy) > 0));
  assert.equal(await view.saveCurrentLayout({ silent: true }), true);
  assert(view.nodes.every((node) => node.vx === 0 && node.vy === 0));
  assert.deepEqual(JSON.parse(writes.at(-1).contents).saved_layout_sleep, {});
  const moving = positions(view);
  await view.onOpen();
  view.stepSimulation();
  assert.notDeepEqual(positions(view), moving);
});

test('partial metadata cannot simulate or autosave before complete startup links, then resumes sleep once', async (t) => {
  const { view, plugin, graph, app, writes } = asymmetricStar(t);
  await view.saveCurrentLayout({ silent: true });
  const settled = positions(view);
  const edges = graph.edges.slice();
  plugin.metadataResolvedOnce = false;
  app.workspace.layoutReady = false;
  graph.edges = edges.slice(0, 3);
  await view.onOpen();
  plugin.data.settings.layout_autosave = true;
  const writeCount = writes.length;
  assert.equal(view.waitingForMetadata, true);
  for (let i = 0; i < 120; i++) view.stepSimulation();
  view.refreshFromVault({ keepCamera: true, passive: true });
  assert.deepEqual(positions(view), settled);
  assert.equal(writes.length, writeCount);

  graph.edges = edges;
  plugin.metadataResolvedOnce = true;
  view.refreshFromVault({ keepCamera: true, metadataResolved: true, passive: true });
  assert.equal(view.waitingForMetadata, false);
  for (let i = 0; i < 600; i++) view.stepSimulation();
  assert.deepEqual(positions(view), settled);
  graph.edges.push({ source: 'neighbor-0.md', target: 'neighbor-3.md' });
  view.refreshFromVault({ keepCamera: true, metadataResolved: true, passive: true });
  assert.equal(view.layoutPaused, false);
  view.stepSimulation();
  assert.notDeepEqual(positions(view), settled, 'later genuine topology changes wake normally');
});

for (const change of ['forces', 'position', 'pin', 'multiplier', 'topology', 'filter']) {
  test(`saved sleep is rejected after changed ${change}`, async (t) => {
    const { view, graph, files, layoutPath, putLayout } = asymmetricStar(t);
    await view.saveCurrentLayout({ silent: true });
    const saved = JSON.parse(files.get(layoutPath()));
    if (change === 'forces') saved.settings.center_strength = 100;
    if (change === 'position') saved.saved_positions['hub.md'].x += 50;
    if (change === 'pin') saved.pins['hub.md'] = { x: 70, y: 80, mode: 'exact' };
    if (change === 'multiplier') saved.node_force_multipliers['hub.md'] = 10;
    if (change === 'topology') graph.edges.pop();
    if (change === 'filter') saved.view_state.node_filter = ['hub.md', 'neighbor-0.md'];
    putLayout(saved);
    await view.onOpen();
    const restored = positions(view);
    view.stepSimulation();
    assert.notDeepEqual(positions(view), restored);
  });
}

for (const action of ['drag', 'new node']) {
  test(`${action} wakes a resumed settled layout`, async (t) => {
    const { view, graph } = asymmetricStar(t);
    await view.saveCurrentLayout({ silent: true });
    await view.onOpen();
    view.stepSimulation();
    assert.equal(view.layoutPaused, true);
    if (action === 'drag') {
      view.nodeById.get('hub.md').x += 50;
      view.dragNodeId = 'hub.md';
      view.dragMovedDistance = 10;
      view.onMouseUp();
    } else {
      graph.nodes.push({ id: 'new.md', label: 'new' });
      view.refreshFromVault({ keepCamera: true, passive: true, metadataResolved: true });
    }
    assert.equal(view.layoutPaused, false);
    assert.equal(view.layoutAutosaveDirty, true);
  });
}

test('new graph waits for metadata then starts ordinary initial settling', async (t) => {
  const { view, plugin, app, putLayout } = fixture(t);
  plugin.metadataResolvedOnce = false;
  app.workspace.layoutReady = false;
  putLayout({ settings: { center_strength: 100 } });
  await view.onOpen();
  const initial = positions(view);
  view.stepSimulation();
  assert.deepEqual(positions(view), initial);
  plugin.metadataResolvedOnce = true;
  view.refreshFromVault({ keepCamera: true, passive: true, metadataResolved: true });
  view.stepSimulation();
  assert.notDeepEqual(positions(view), initial);
  assert.equal(view.layoutPaused, false);
});

test('metadata readiness handles linkless notes, absent maps and incomplete cached targets', (t) => {
  const { plugin, app } = fixture(t);
  plugin.metadataResolvedOnce = false;
  const files = [{ path: 'a.md' }, { path: 'b.md' }, { path: 'c.md' }];
  app.vault.getMarkdownFiles = () => files;
  app.metadataCache.getFileCache = () => ({});
  delete app.metadataCache.resolvedLinks;
  assert.equal(plugin.isGraphMetadataReady(), true, 'linkless notes need no own map keys');
  app.metadataCache.getFileCache = () => null;
  assert.equal(plugin.isGraphMetadataReady(), false);
  app.metadataCache.getFileCache = (file) =>
    file.path === 'a.md'
      ? {
          links: [{ link: 'b#heading' }],
          embeds: [{ link: 'b' }],
          frontmatterLinks: [{ link: 'c' }],
        }
      : {};
  app.metadataCache.getFirstLinkpathDest = (link) =>
    files.find((file) => file.path === `${link}.md`);
  app.metadataCache.resolvedLinks = { 'a.md': { 'b.md': 1 } };
  assert.equal(plugin.isGraphMetadataReady(), false, 'nonempty partial map is not ready');
  app.metadataCache.resolvedLinks['a.md'] = { 'b.md': 2, 'c.md': 1 };
  assert.equal(plugin.isGraphMetadataReady(), true);
  app.metadataCache.resolvedLinks['a.md'] = { 'b.md': 2, 'old.md': 1 };
  assert.equal(plugin.isGraphMetadataReady(), false, 'same count but stale target is not ready');
});

test('resolved during loadData is retained without an early refresh or lost timer', async (t) => {
  const { plugin, events, flushTimers } = fixture(t);
  const entered = deferred();
  const release = deferred();
  plugin.loadData = async () => {
    entered.resolve();
    await release.promise;
    return {};
  };
  const refresh = t.mock.method(plugin, 'refreshAllViews', () => assert(plugin._graphRefreshReady));
  const loading = plugin.onload();
  await entered.promise;
  events.resolved();
  flushTimers();
  assert.equal(refresh.mock.callCount(), 0);
  assert.equal(plugin._refreshTimer, null);
  release.resolve();
  await loading;
  flushTimers();
  assert.equal(refresh.mock.callCount(), 1);
  assert.equal(plugin.isGraphMetadataReady(), true);
});

test('sleep normalization accepts legacy absence and rejects malformed or unknown versions', (t) => {
  const { plugin } = fixture(t);
  for (const value of [
    undefined,
    null,
    [],
    { '': { version: 2, signature: 'old', nodes: [] } },
    { '': { version: 1, signature: 'bad', nodes: null } },
  ]) {
    assert.deepEqual(plugin.normalizeData({ saved_layout_sleep: value }).saved_layout_sleep, {});
  }
});

test('a debounced resolved refresh cannot release startup after a newer metadata change', async (t) => {
  const { view, plugin, app, putLayout } = fixture(t);
  app.workspace.layoutReady = false;
  putLayout({ saved_positions: { 'alpha.md': { x: 300, y: 200 } } });
  await view.onOpen();
  plugin.metadataResolvedOnce = true;
  plugin.metadataResolutionPending = true;
  view.refreshFromVault({ keepCamera: true, passive: true, metadataResolved: true });
  view.stepSimulation();
  assert.equal(view.waitingForMetadata, true);
  assert.equal(view.nodeById.get('alpha.md').x, 300);
  plugin.metadataResolutionPending = false;
  view.refreshFromVault({ keepCamera: true, passive: true, metadataResolved: true });
  assert.equal(view.waitingForMetadata, false);
});

test('file_types and link_groups filter linked and unlinked files across all formats, including .md', (t) => {
  const { plugin, app } = fixture(t);
  const files = ['alpha.md', 'photo.PNG', 'scan.png2', 'LICENSE', 'free.PDF', 'upper.MD'].map(
    (path) => ({
      path,
      basename: path,
      extension: path.includes('.') ? path.split('.').pop() : '',
    })
  );
  app.vault.getFiles = () => files;
  app.vault.getMarkdownFiles = () => [files[0], files[5]];
  app.vault.getAbstractFileByPath = (path) => files.find((file) => file.path === path);
  app.metadataCache.getFileCache = () => ({});
  app.metadataCache.resolvedLinks = {
    'alpha.md': { 'photo.PNG': 1, 'scan.png2': 1, LICENSE: 1, 'missing.PNG': 1 },
  };
  Object.assign(plugin.data.settings, {
    file_types: { mode: 'except', extensions: ['png', ''] },
    self_links: { mode: 'only', extensions: ['md'] },
    link_groups: [{ extensions: ['md', 'png2'] }],
    hide_orphans: false,
    existing_files_only: false,
  });
  const collect = () => Object.getPrototypeOf(plugin).collectGraphData.call(plugin);
  let graph = collect();
  assert.deepEqual(
    graph.nodes.map((n) => n.id).sort(),
    ['alpha.md', 'free.PDF', 'scan.png2', 'upper.MD'].sort()
  );
  assert.deepEqual(graph.edges, [{ source: 'alpha.md', target: 'scan.png2' }]);

  plugin.data.settings.hide_orphans = true;
  graph = collect();
  assert.deepEqual(graph.nodes.map((n) => n.id).sort(), ['alpha.md', 'scan.png2']);

  // Excluding .md hides Markdown notes cleanly too
  plugin.data.settings.file_types = { mode: 'only', extensions: ['pdf'] };
  plugin.data.settings.hide_orphans = false;
  assert.deepEqual(
    collect().nodes.map((n) => n.id),
    ['free.PDF']
  );
});

test('file_types, self_links, and link_groups normalize safely and round-trip without dropping absent types', async (t) => {
  const { plugin, view, writes, putLayout } = fixture(t);
  for (const value of [null, [], 'png', 1]) {
    assert.deepEqual(
      plugin.normalizeData({ version: '0.9.8', settings: { file_types: value } }).settings
        .file_types,
      {
        mode: 'only',
        extensions: ['md'],
      }
    );
  }
  const normalized = plugin.normalizeData({
    version: '0.9.8',
    settings: {
      file_types: { mode: 'except', extensions: [' PNG ', '.png', '', null, 7, {}, 'missing'] },
      self_links: { mode: 'only', extensions: [' .PY ', 'py', '', null, 'missing'], hidden: true },
      link_groups: [{ extensions: ['.MD', 'json'] }, { extensions: ['go', 'py'], hidden: true }],
    },
  });
  assert.deepEqual(normalized.settings.file_types, {
    mode: 'except',
    extensions: ['png', '', 'missing'],
  });
  assert.deepEqual(normalized.settings.self_links, {
    mode: 'only',
    extensions: ['py', '', 'missing'],
    hidden: true,
  });
  assert.deepEqual(normalized.settings.link_groups, [
    { extensions: ['md', 'json'] },
    { extensions: ['go', 'py'], hidden: true },
  ]);
  plugin.data.settings.file_types = normalized.settings.file_types;
  plugin.data.settings.self_links = normalized.settings.self_links;
  plugin.data.settings.link_groups = normalized.settings.link_groups;
  assert.equal(await view.saveCurrentLayout(), true);
  const saved = JSON.parse(writes.at(-1).contents);
  assert.deepEqual(saved.settings.file_types, {
    mode: 'except',
    extensions: ['png', '', 'missing'],
  });
  assert.deepEqual(saved.saved_layout_settings.self_links, {
    mode: 'only',
    extensions: ['py', '', 'missing'],
    hidden: true,
  });
  assert.deepEqual(saved.saved_layout_settings.link_groups, [
    { extensions: ['md', 'json'] },
    { extensions: ['go', 'py'], hidden: true },
  ]);
  plugin.data.settings.file_types = { mode: 'only', extensions: ['md'] };
  plugin.data.settings.self_links = { mode: 'only', extensions: ['md'] };
  assert.equal(await view.loadSavedLayout(), true);
  assert.deepEqual(plugin.data.settings.file_types, {
    mode: 'except',
    extensions: ['png', '', 'missing'],
  });
  assert.deepEqual(plugin.data.settings.self_links, {
    mode: 'only',
    extensions: ['py', '', 'missing'],
    hidden: true,
  });
  putLayout({ version: '0.9.8', settings: {} });
  assert.equal(await view.loadSavedLayout(), true);
  assert.deepEqual(plugin.data.settings.file_types, { mode: 'only', extensions: ['md'] });
});

test('file type control searches cached inventory, refreshes on reopen and bulk actions target matches', (t) => {
  const { plugin, app, view } = fixture(t);
  let files = ['png', 'PNG', 'pdf', '', 'md', 'MD'].map((extension) => ({ extension }));
  const enumerate = t.mock.fn(() => files);
  app.vault.getFiles = enumerate;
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
      remove() {
        this.isConnected = false;
      },
      getBoundingClientRect: () => ({ left: 1600, top: 200, bottom: 230, width: 250 }),
    });
    const create = el.createEl.bind(el);
    el.createEl = (tag, options) => decorate(create(tag, options));
    return el;
  };
  doc.body = decorate(element());
  doc.createElement = () => decorate(element());
  const parent = decorate(element());
  const refresh = t.mock.method(view, 'applyRefreshMode', () => {});
  const persist = t.mock.method(plugin, 'schedulePersist', () => {});
  plugin.data.settings.file_types = { mode: 'except', extensions: ['missing'] };
  view.buildFileTypesControl(parent);
  const trigger = parent.children[1].children[0].children[0];
  assert.equal(trigger.tag, 'input');
  assert.equal(enumerate.mock.callCount(), 1, 'initial summary uses current inventory');
  trigger.events.click();
  const search = trigger;
  const entries = () => view.inputSuggestMenu.selectableEntries;
  const formats = () => entries().filter((entry) => entry.checkbox);
  const select = (value) =>
    entries()
      .find((entry) => entry.suggestion.value === value)
      .itemEl.events.click({ preventDefault() {}, stopPropagation() {} });
  assert.equal(formats().length, 4);
  assert.deepEqual(
    formats().map((entry) => entry.suggestion.title),
    ['No extension', '.md', '.pdf', '.png']
  );
  assert.equal(formats()[3].suggestion.count, 2);
  assert(formats().every((entry) => entry.checkbox.checked));
  search.value = 'PnG';
  search.events.input();
  assert.equal(enumerate.mock.callCount(), 2);
  assert.equal(formats().length, 1);
  assert.deepEqual(
    entries()
      .slice(-2)
      .map((entry) => entry.suggestion.value),
    ['only-matching', 'clear-all']
  );
  select('clear-all');
  assert.deepEqual(plugin.data.settings.file_types, {
    mode: 'only',
    extensions: [],
  });
  assert.equal(formats()[0].checkbox.checked, false);
  assert.equal(search.value, 'PnG', 'filtered query stays visible while open');
  select('only-matching');
  assert.deepEqual(plugin.data.settings.file_types, {
    mode: 'only',
    extensions: ['png'],
  });
  assert.equal(formats()[0].checkbox.checked, true);
  // Restore all except missing before toggling checkbox individually
  plugin.data.settings.file_types = { mode: 'except', extensions: ['missing'] };
  search.events.input();
  const checkbox = formats()[0].checkbox;
  checkbox.checked = false;
  checkbox.events.change();
  assert.deepEqual(plugin.data.settings.file_types, {
    mode: 'except',
    extensions: ['missing', 'png'],
  });
  files = [{ extension: 'webp' }];
  view.closeInputSuggestMenu();
  assert.equal(trigger.value, 'No extension, .md, .pdf');
  trigger.events.click();
  assert.equal(trigger.value, '');
  assert.equal(formats()[0].suggestion.title, '.webp');
  assert.equal(formats()[0].checkbox.checked, true);
  select('all');
  assert.deepEqual(plugin.data.settings.file_types, {
    mode: 'except',
    extensions: ['missing', 'png'],
  });
  assert.equal(refresh.mock.callCount(), 4);
  assert.equal(persist.mock.callCount(), 4);
});

test('successful file write propagates true through persistActiveLayoutFile', async (t) => {
  const { plugin, writes } = fixture(t);
  assert.equal(await plugin.persistActiveLayoutFile(), true);
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0].contents).active_layout_name, 'data.json');
});

test('file write failure propagates false, retaining dirty state and old snapshots for retry', async (t) => {
  const { plugin, view, adapter, writes } = fixture(t, {
    saved_positions: { 'alpha.md': { x: 1, y: 2 }, hidden: { x: 7, y: 8 } },
    saved_layout_settings: { grid_step: 10 },
  });
  const original = JSON.parse(JSON.stringify(plugin.data));
  const write = t.mock.method(adapter, 'write', async () => {
    throw new Error('Read-only adapter');
  });
  assert.equal(await plugin.persistActiveLayoutFile(), false);
  assert.equal(await view.saveCurrentLayout(), false);
  assert.deepEqual(plugin.data, original);
  assert.equal(view.layoutAutosaveDirty, true);
  assert.equal(view.nodes[0].vx, 1);
  assert.equal(writes.length, 0);
  assert.match(notices.at(-1), /Failed to save/);
  assert.ok(!notices.some((message) => message.startsWith('Layout saved')));
  write.mock.restore();
  assert.equal(await view.saveCurrentLayout(), true);
  assert.equal(view.layoutAutosaveDirty, false);
  assert.deepEqual(plugin.data.saved_positions.hidden, { x: 7, y: 8 });
});

test('successful save commits only after write and stores a complete normalized snapshot', async (t) => {
  const { plugin, view, adapter, writes } = fixture(t, {
    pins: { anchor: { x: 0, y: 0, mode: 'grid' } },
    orbit_pins: { moon: { anchor_id: 'anchor', radius: 30, angle: 1 } },
    saved_positions: { hidden: { x: 77, y: 88 } },
    view_state: { side_panel_sections: { groups: true } },
    groups: [{ id: 'g', query: 'name:alpha', color: '#123456' }],
  });
  const before = JSON.parse(JSON.stringify(plugin.data));
  const gate = holdWrite(t, adapter);
  const saving = view.saveCurrentLayout();
  await gate.entered;
  assert.deepEqual(plugin.data, before);
  assert.equal(view.layoutAutosaveDirty, true);
  gate.release();
  assert.equal(await saving, true);
  const written = JSON.parse(writes[0].contents);
  for (const key of [
    'saved_positions',
    'saved_layout_settings',
    'saved_layout_pins',
    'saved_layout_orbit_pins',
  ]) {
    assert.deepEqual(plugin.data[key], written[key]);
  }
  assert.deepEqual(written.groups, plugin.data.groups);
  assert.deepEqual(written.view_state.side_panel_sections, {});
  assert.deepEqual(plugin.data.view_state.side_panel_sections, { groups: true });
  assert.equal(view.layoutAutosaveDirty, false);
  assert.equal(view.nodes[0].vx, 0);
});

test('edits during a save remain dirty; committed snapshots match disk, not newer edits', async (t) => {
  const { plugin, view, adapter, writes } = fixture(t);
  const gate = holdWrite(t, adapter);
  const saving = view.saveCurrentLayout();
  await gate.entered;
  view.nodes[0].x = 900;
  view.nodes[0].vx = 8;
  plugin.data.settings.grid_step = 35;
  plugin.data.groups.push({ id: 'g', query: 'name:new', color: '#ffffff', enabled: true });
  view.kickLayoutSearch();
  gate.release();
  assert.equal(await saving, true);
  const written = JSON.parse(writes[0].contents);
  assert.equal(written.saved_positions['alpha.md'].x, 25);
  assert.equal(plugin.data.saved_positions['alpha.md'].x, 25);
  assert.equal(view.nodes[0].x, 900);
  assert.equal(view.nodes[0].vx, 8);
  assert.equal(plugin.data.settings.grid_step, 35);
  assert.equal(plugin.data.saved_layout_settings.grid_step, written.settings.grid_step);
  assert.equal(plugin.data.groups.length, 1);
  assert.equal(view.layoutAutosaveDirty, true);
  assert.equal(await view.saveCurrentLayout({ silent: true }), true);
  assert.equal(plugin.data.saved_positions['alpha.md'].x, 900);
  assert.equal(view.layoutAutosaveDirty, false);
});

test('settings changed and reverted while writing still count as edits', async (t) => {
  const { plugin, view, adapter } = fixture(t);
  const gate = holdWrite(t, adapter);
  const saving = view.saveCurrentLayout();
  await gate.entered;
  const old = plugin.data.settings.show_grid;
  plugin.data.settings.show_grid = !old;
  plugin.schedulePersist();
  plugin.data.settings.show_grid = old;
  plugin.schedulePersist();
  gate.release();
  assert.equal(await saving, true);
  assert.equal(view.layoutAutosaveDirty, true);
});

test('overlapping saves serialize and the later snapshot includes newer coordinates', async (t) => {
  const { plugin, view, adapter, writes } = fixture(t);
  const gate = holdWrite(t, adapter);
  const first = view.saveCurrentLayout();
  await gate.entered;
  view.nodes[0].x = 600;
  const second = view.saveCurrentLayout();
  assert.equal(writes.length, 0);
  gate.release();
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.equal(writes.length, 2);
  assert.equal(JSON.parse(writes[0].contents).saved_positions['alpha.md'].x, 25);
  assert.equal(JSON.parse(writes[1].contents).saved_positions['alpha.md'].x, 600);
  assert.equal(plugin.data.saved_positions['alpha.md'].x, 600);
  assert.equal(view.layoutAutosaveDirty, false);
});

test('Autosave writes settings changes without node movement, and UI preferences do not', async (t) => {
  const { plugin, view, writes, flushTimers } = fixture(t);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  Object.assign(view, { isOpen: true, graphDataRef: plugin.data, layoutPaused: true });
  const change = async (persist) => {
    const before = writes.length;
    persist();
    flushTimers();
    await settle();
    flushTimers();
    await settle();
    return writes.slice(before).map((write) => JSON.parse(write.contents));
  };

  plugin.data.settings.layout_autosave = false;
  assert.deepEqual(
    await change(() => {
      plugin.data.settings.node_color = '#111111';
      plugin.schedulePersist();
    }),
    [],
    'without Autosave only data.json is written'
  );

  plugin.data.settings.layout_autosave = true;
  plugin.markLayoutSaved();
  const saved = await change(() => {
    plugin.data.settings.node_color = '#222222';
    plugin.schedulePersist();
  });
  assert.equal(saved.length, 1, 'one save, and the save itself does not trigger another');
  assert.equal(saved[0].settings.node_color, '#222222');
  assert.equal(plugin.hasUnsavedLayoutData(), false);

  assert.deepEqual(
    await change(() => view.selectSettingsTab('display')),
    [],
    'switching a settings tab is not a layout change'
  );
});

test('switching layouts from the list keeps the camera; Load layout restores the saved one', async (t) => {
  const { view, putLayout } = fixture(t);
  const savedCamera = { camera_saved: true, pan_x: 500, pan_y: 600, zoom: 3 };
  putLayout({ view_state: savedCamera });
  putLayout({ view_state: savedCamera }, 'next.json');
  view.camera = { x: 1, y: 2, zoom: 1.5 };
  view.cameraTarget = { ...view.camera };
  assert.equal(await view.selectActiveLayoutFileByName('next.json'), true);
  assert.deepEqual(view.cameraTarget, { x: 1, y: 2, zoom: 1.5 });
  assert.equal(await view.loadSavedLayout({ silent: true }), true);
  assert.deepEqual(view.cameraTarget, { x: 500, y: 600, zoom: 3 });
});

test('a settings change made just before a switch is saved to the layout it belongs to', async (t) => {
  const { plugin, view, putLayout, files, layoutPath } = fixture(t);
  putLayout({ settings: { node_color: '#000000' } });
  putLayout({ settings: { node_color: '#999999' } }, 'next.json');
  plugin.data.settings.layout_autosave = true;
  plugin.markLayoutSaved();
  plugin.data.settings.node_color = '#123456';
  plugin.schedulePersist();
  assert.equal(await view.selectActiveLayoutFileByName('next.json'), true);
  const saved = JSON.parse(files.get(layoutPath('data.json')));
  assert.equal(saved.settings.node_color, '#123456');
  assert.equal(plugin.getSettings().node_color, '#999999');
  assert.equal(plugin.hasUnsavedLayoutData(), false, 'a loaded layout starts saved');
});

test('switching layouts autosaves pending changes of the current layout first', async (t) => {
  const { plugin, view, putLayout, files, layoutPath } = fixture(t);
  putLayout({ saved_positions: {} });
  putLayout({ saved_positions: { 'alpha.md': { x: -70, y: -80 } } }, 'next.json');
  const saved = () => JSON.parse(files.get(layoutPath('data.json')) || '{}').saved_positions;
  view.nodeById.get('alpha.md').x = 123;
  view.layoutAutosaveDirty = true;
  plugin.data.settings.layout_autosave = false;
  assert.equal(await view.selectActiveLayoutFileByName('next.json'), true);
  assert.equal(saved()?.['alpha.md'], undefined, 'without Autosave nothing is written');
  assert.equal(await view.selectActiveLayoutFileByName('data.json'), true);

  plugin.data.settings.layout_autosave = true;
  view.nodeById.get('alpha.md').x = 456;
  view.layoutAutosaveDirty = true;
  assert.equal(await view.selectActiveLayoutFileByName('next.json'), true);
  assert.equal(saved()['alpha.md'].x, 456);
  assert.equal(plugin.getActiveLayoutFileName(), 'next.json');
  assert.equal(view.nodeById.get('alpha.md').x, -70);
});

test('switch waits for an older save and cannot receive its saved snapshots', async (t) => {
  const { plugin, view, adapter, putLayout, writes } = fixture(t);
  putLayout({ saved_positions: { 'alpha.md': { x: -70, y: -80 } }, groups: [] }, 'next.json');
  const gate = holdWrite(t, adapter);
  const saving = view.saveCurrentLayout();
  await gate.entered;
  const switching = view.selectActiveLayoutFileByName('next.json');
  assert.equal(plugin.getActiveLayoutFileName(), 'data.json');
  gate.release();
  assert.equal(await saving, true);
  assert.equal(await switching, true);
  assert.equal(plugin.getActiveLayoutFileName(), 'next.json');
  assert.equal(plugin.data.saved_positions['alpha.md'].x, -70);
  assert.equal(view.nodeById.get('alpha.md').x, -70);
  assert.ok(writes[0].name.endsWith('/data.json'));
});

test('save queued behind a layout switch is discarded rather than writing into the new layout', async (t) => {
  const { plugin, view, adapter, putLayout, writes } = fixture(t);
  putLayout({ saved_positions: { 'alpha.md': { x: -70, y: -80 } } }, 'next.json');
  const entered = deferred();
  const release = deferred();
  const original = adapter.read.bind(adapter);
  t.mock.method(adapter, 'read', async (name) => {
    entered.resolve();
    await release.promise;
    return original(name);
  });
  const switching = plugin.setActiveLayoutFile('next.json');
  await entered.promise;
  const saving = view.saveCurrentLayout();
  release.resolve();
  assert.equal(await switching, true);
  assert.equal(await saving, false);
  assert.equal(writes.length, 0);
  assert.equal(plugin.data.saved_positions['alpha.md'].x, -70);
});

test('older save never commits snapshots or dirty state into a replaced data object', async (t) => {
  const { plugin, view, adapter } = fixture(t);
  const gate = holdWrite(t, adapter);
  const saving = view.saveCurrentLayout();
  await gate.entered;
  plugin.data = plugin.normalizeData({
    active_layout_name: 'new.json',
    saved_positions: { other: { x: 5, y: 8 } },
  });
  view.layoutAutosaveDirty = true;
  gate.release();
  assert.equal(await saving, true);
  assert.equal(plugin.getActiveLayoutFileName(), 'new.json');
  assert.deepEqual(plugin.data.saved_positions, { other: { x: 5, y: 8 } });
  assert.equal(view.layoutAutosaveDirty, true);
});

test('save requested during switch preferences persistence cannot capture old view nodes for a new file', async (t) => {
  const { plugin, view, putLayout, writes } = fixture(t);
  putLayout({ saved_positions: { 'alpha.md': { x: -70, y: -80 } } }, 'next.json');
  const entered = deferred();
  const release = deferred();
  t.mock.method(plugin, 'saveData', async () => {
    entered.resolve();
    await release.promise;
  });
  const switching = view.selectActiveLayoutFileByName('next.json');
  await entered.promise;
  assert.equal(plugin.getActiveLayoutFileName(), 'data.json');
  const saving = view.saveCurrentLayout();
  release.resolve();
  assert.equal(await switching, true);
  assert.equal(await saving, false);
  assert.equal(writes.length, 0);
  assert.equal(plugin.data.saved_positions['alpha.md'].x, -70);
  assert.equal(view.nodeById.get('alpha.md').x, -70);
});

test('Save layout button saves to the active layout and Load layout is gone', async (t) => {
  const { plugin, view, files, layoutPath } = fixture(t);
  const parent = element();
  view.addSideSaveLayoutButton(parent);
  const buttons = parent.children[0].children[0].children[1].children;
  assert.deepEqual(
    buttons.map((button) => button.text),
    ['Save layout', 'Export to']
  );
  await buttons[0].events.click();
  assert.equal(plugin.getActiveLayoutFileName(), 'data.json');
  assert.equal(files.has(layoutPath('data.json')), true);
});

test('nonempty search still forbids save without mutating layout state', async (t) => {
  const { plugin, view, writes } = fixture(t);
  view.searchInputValue = 'alpha';
  view.layoutAutosaveDirty = true;
  const before = JSON.parse(JSON.stringify(plugin.data));
  assert.equal(await view.saveCurrentLayout({ layoutFileName: 'other.json' }), false);
  assert.deepEqual(plugin.data, before);
  assert.equal(writes.length, 0);
  assert.equal(view.layoutAutosaveDirty, true);
  assert.equal(notices.at(-1), 'Clear search field to save');
});

test('bootstrap creates a layout only when its absence is confirmed', async (t) => {
  const { plugin, writes } = fixture(t);
  assert.deepEqual(await plugin.readLayoutFileData('data.json'), { status: 'missing' });
  assert.equal(await plugin.bootstrapActiveLayoutData(), true);
  assert.equal(writes.length, 1);
});

for (const raw of ['{broken', '', 'null', '[]', 'false', '42']) {
  test(`bootstrap preserves an existing invalid layout: ${JSON.stringify(raw)}`, async (t) => {
    const { plugin, view, files, writes, layoutPath, preferences } = fixture(t);
    files.set(layoutPath(), raw);
    const before = JSON.parse(JSON.stringify(plugin.data));
    assert.equal((await plugin.readLayoutFileData('data.json')).status, 'error');
    assert.equal(await plugin.bootstrapActiveLayoutData(), false);
    assert.equal(files.get(layoutPath()), raw);
    assert.deepEqual(plugin.data, before);
    assert.equal(writes.length, 0);
    assert.equal(preferences.length, 0);
    assert.match(notices.at(-1), /Cannot read layout/);
    assert.equal(await view.saveCurrentLayout({ silent: true }), false);
    assert.equal(writes.length, 0);
  });
}

for (const failingMethod of ['read', 'exists']) {
  test(`bootstrap never creates over a ${failingMethod} error`, async (t) => {
    const { plugin, adapter, putLayout, writes } = fixture(t);
    putLayout({ settings: { grid_step: 45 } });
    t.mock.method(adapter, failingMethod, async () => {
      throw new Error('Access denied');
    });
    assert.equal(await plugin.bootstrapActiveLayoutData(), false);
    assert.equal(writes.length, 0);
  });
}

test('adapter without existence support may read but cannot infer absence from failure', async (t) => {
  const { plugin, adapter, putLayout, writes } = fixture(t);
  delete adapter.exists;
  assert.equal(await plugin.bootstrapActiveLayoutData(), false);
  assert.equal(writes.length, 0);
  putLayout({ settings: { grid_step: 45 } });
  assert.equal(await plugin.bootstrapActiveLayoutData(), true);
  assert.equal(plugin.data.settings.grid_step, 45);
});

test('bootstrap write failure reports failure without claiming creation', async (t) => {
  const { plugin, adapter, preferences } = fixture(t);
  t.mock.method(adapter, 'write', async () => {
    throw new Error('Disk full');
  });
  assert.equal(await plugin.bootstrapActiveLayoutData(), false);
  assert.equal(preferences.length, 0);
  assert.match(notices.at(-1), /Failed to create layout/);
});

test('Load reads full active file, including groups, rules and settings; side-panel state stays global', async (t) => {
  const { plugin, view, putLayout, reads } = fixture(t, {
    saved_positions: { 'alpha.md': { x: 1, y: 2 } },
    saved_layout_settings: { grid_step: 5 },
    groups: [{ id: 'old', query: 'name:old', color: '#000000' }],
    view_state: { side_panel_sections: { groups: false, display: true } },
  });
  const disk = {
    settings: { grid_step: 45, search_mode: 'filter' },
    saved_positions: { 'alpha.md': { x: 800, y: 900 } },
    groups: [{ id: 'disk', query: 'name:alpha', color: '#abcdef' }],
    blacklist: [{ id: 'b', query: 'name:exclude' }],
    whitelist: [{ id: 'w', query: 'name:alpha' }],
    pins: { anchor: { x: 4, y: 5, mode: 'grid' } },
    orbit_pins: { moon: { anchor_id: 'anchor', radius: 30, angle: 0 } },
    node_force_multipliers: { 'alpha.md': 3 },
    painted_edge_colors: { 'alpha.md': '#123456' },
    view_state: { side_panel_sections: { groups: true }, pan_x: 30 },
  };
  putLayout(disk);
  view.layoutAutosaveDirty = true;
  let rebuilt = 0;
  view.buildSidePanel = () => {
    rebuilt += 1;
  };
  assert.equal(await view.loadSavedLayout(), true);
  const expected = plugin.normalizeData(disk);
  expected.view_state.side_panel_sections = { groups: false, display: true };
  assert.deepEqual(plugin.data, expected);
  assert.equal(view.searchMode, 'filter');
  assert.deepEqual(view.sidePanelSectionState, expected.view_state.side_panel_sections);
  assert.equal(view.nodeById.get('alpha.md').x, 800);
  assert.equal(view.layoutAutosaveDirty, false);
  assert.equal(view.layoutPaused, true);
  assert.equal(reads.length, 1);
  assert.equal(rebuilt, 1);
});

test('failed reload retains current data and dirty state and never writes the file', async (t) => {
  const { plugin, view, files, layoutPath, writes } = fixture(t);
  files.set(layoutPath(), '{bad JSON');
  const data = plugin.data;
  view.layoutAutosaveDirty = true;
  assert.equal(await view.loadSavedLayout(), false);
  assert.equal(plugin.data, data);
  assert.equal(view.layoutAutosaveDirty, true);
  assert.equal(writes.length, 0);
  assert.match(notices.at(-1), /Cannot read layout/);
});

test('autosave-off close reloads all fields even without dirty and reopen uses disk positions', async (t) => {
  const { plugin, view, putLayout, preferences, flushTimers, writes } = fixture(t);
  const saved = plugin.normalizeData({ saved_positions: { 'alpha.md': { x: 15, y: 25 } } });
  putLayout(saved);
  plugin.data.groups = [{ id: 'g', query: 'name:unsaved', color: '#ffffff' }];
  plugin.data.blacklist = [{ id: 'b', query: 'name:unsaved' }];
  plugin.data.settings.show_grid = false;
  view.layoutAutosaveDirty = false;
  await view.onClose();
  flushTimers();
  assert.deepEqual(plugin.data, saved);
  assert.deepEqual(preferences.at(-1), saved);
  await view.onOpen();
  assert.deepEqual(plugin.data, saved);
  assert.equal(view.nodeById.get('alpha.md').x, 15);
  assert.equal(view.layoutPaused, false);
  assert.equal(view.layoutAutosaveDirty, true);
  assert.equal(writes.length, 0);
});

test('autosave-on close flushes dirty state before eight idle frames', async (t) => {
  const { plugin, view, writes } = fixture(t, { settings: { layout_autosave: true } });
  view.layoutAutosaveDirty = true;
  view.layoutPaused = true;
  view.stepSimulation();
  view.stepSimulation();
  assert.equal(view.layoutStillFrames, 2);
  assert.equal(writes.length, 0);
  await view.onClose();
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0].contents).saved_positions['alpha.md'].x, 25);
  assert.equal(plugin.data.saved_positions['alpha.md'].x, 25);
  assert.equal(view.layoutAutosaveDirty, false);
});

test('close flush queues behind an in-flight save and persists newer edits', async (t) => {
  const { plugin, view, adapter, writes } = fixture(t, { settings: { layout_autosave: true } });
  const gate = holdWrite(t, adapter);
  const saving = view.saveCurrentLayout({ silent: true });
  await gate.entered;
  view.nodes[0].x = 1000;
  const closing = view.onClose();
  gate.release();
  assert.equal(await saving, true);
  await closing;
  assert.equal(writes.length, 2);
  assert.equal(JSON.parse(writes[1].contents).saved_positions['alpha.md'].x, 1000);
  assert.equal(plugin.data.saved_positions['alpha.md'].x, 1000);
  assert.equal(view.layoutAutosaveDirty, false);
});

test('close-time write failure keeps dirty and old snapshots and surfaces a notice', async (t) => {
  const { plugin, view, adapter } = fixture(t, { settings: { layout_autosave: true } });
  view.layoutAutosaveDirty = true;
  t.mock.method(adapter, 'write', async () => {
    throw new Error('Disk full');
  });
  await view.onClose();
  assert.deepEqual(plugin.data.saved_positions, {});
  assert.equal(view.layoutAutosaveDirty, true);
  assert.match(notices.at(-1), /Failed to save layout on close/);
});

test('autosave-on close respects the nonempty-search restriction', async (t) => {
  const { view, writes } = fixture(t, { settings: { layout_autosave: true } });
  view.layoutAutosaveDirty = true;
  view.searchInputValue = 'alpha';
  await view.onClose();
  assert.equal(writes.length, 0);
  assert.equal(view.layoutAutosaveDirty, true);
});

test('onOpen synchronizes search mode from disk before building controls', async (t) => {
  const { view, putLayout } = fixture(t);
  assert.equal(view.searchMode, 'find');
  putLayout({ settings: { search_mode: 'filter' } });
  const modesAtBuild = [];
  view.buildSidePanel = () => modesAtBuild.push(view.searchMode);
  await view.onOpen();
  assert.deepEqual(modesAtBuild, ['filter']);
});

for (const [mode, query] of [
  ['find', ''],
  ['find', 'name:alpha'],
  ['filter', 'name:alpha'],
]) {
  test(`onOpen restores saved root positions and camera but starts physics (${mode}, ${query || 'no search'})`, async (t) => {
    const { view, putLayout, writes } = fixture(t);
    putLayout({
      saved_positions: { 'alpha.md': { x: 300, y: 200 } },
      settings: { center_strength: 100, layout_autosave: false, search_mode: mode },
      view_state: { camera_saved: true, pan_x: 40, pan_y: 50, zoom: 1.5, search_query: query },
    });
    const kick = t.mock.method(view, 'kickLayoutSearch');
    await view.onOpen();
    await view.setState({});
    const node = view.nodeById.get('alpha.md');
    assert.deepEqual({ x: node.x, y: node.y }, { x: 300, y: 200 });
    assert.deepEqual(view.camera, { x: 40, y: 50, zoom: 1.5 });
    assert.deepEqual(view.cameraTarget, view.camera);
    assert.equal(view.layoutPaused, false);
    const kicks = kick.mock.callCount();
    for (let i = 0; i < 5; i += 1) view.stepSimulation();
    assert.notEqual(node.x, 300);
    assert.notEqual(node.y, 200);
    assert.equal(kick.mock.callCount(), kicks);
    assert.equal(writes.length, 0);
  });
}

test('opening a saved root retains manual exact/grid pins and orbit geometry while free nodes move', async (t) => {
  const { plugin, view, graph, putLayout } = fixture(t);
  graph.nodes.push(...['grid.md', 'moon.md', 'free.md'].map((id) => ({ id, label: id })));
  const pins = {
    'alpha.md': { x: 20, y: 30, mode: 'exact' },
    'grid.md': { x: 100, y: 100, mode: 'grid' },
  };
  const orbit = { 'moon.md': { anchor_id: 'alpha.md', radius: 40, angle: 0 } };
  putLayout({
    pins,
    orbit_pins: orbit,
    saved_positions: { 'free.md': { x: 300, y: 200 } },
    settings: { center_strength: 100, layout_autosave: false },
  });
  await view.onOpen();
  for (let i = 0; i < 5; i += 1) view.stepSimulation();
  for (const [id, pin] of Object.entries(pins)) {
    const node = view.nodeById.get(id);
    assert.deepEqual({ x: node.x, y: node.y }, { x: pin.x, y: pin.y });
  }
  const moon = view.nodeById.get('moon.md');
  assert.deepEqual({ x: moon.x, y: moon.y }, { x: 60, y: 30 });
  assert.notEqual(view.nodeById.get('free.md').x, 300);
  assert.deepEqual(plugin.data.pins, pins);
  assert.deepEqual(plugin.data.orbit_pins, orbit);
});

test('entry starts once and the frame loop lets an equilibrium layout sleep normally', async (t) => {
  const { view, putLayout, writes } = fixture(t);
  putLayout({
    saved_positions: { 'alpha.md': { x: 0, y: 0 } },
    settings: { center_strength: 0, repel_strength: 0, layout_autosave: false },
  });
  const frames = [];
  view.contentEl.win.requestAnimationFrame = (callback) => frames.push(callback);
  view.runFrame = loadSource('view.js').GraphFrontierView.prototype.runFrame;
  const kick = t.mock.method(view, 'kickLayoutSearch');
  await view.onOpen();
  assert.equal(view.layoutPaused, false);
  for (let i = 0; i < 12 && frames.length; i += 1) frames.shift()();
  assert.equal(view.layoutPaused, true);
  assert.equal(frames.length, 0, 'settled graph stops scheduling frames');
  view.requestFrame();
  view.requestFrame();
  assert.equal(frames.length, 1, 'a real wake coalesces to one frame');
  frames.shift()();
  assert.equal(frames.length, 0, 'one settled redraw returns to idle');
  assert.equal(kick.mock.callCount(), 1);
  assert.equal(writes.length, 0);
});

for (const reason of ['read failure', 'another open root']) {
  test(`onOpen keeps the safety pause for ${reason}, including restored filter search`, async (t) => {
    const { plugin, view, app, files, layoutPath, writes } = fixture(t, {
      saved_positions: { 'alpha.md': { x: 300, y: 200 } },
      settings: { center_strength: 100, search_mode: 'filter' },
      view_state: { search_query: 'name:alpha' },
    });
    if (reason === 'read failure') files.set(layoutPath(), '{bad JSON');
    else {
      app.workspace.getLeavesOfType().push({ view: { isOpen: true } });
      t.mock.method(plugin, 'setActiveLayoutFile', () => assert.fail('No duplicate root reload'));
    }
    const data = JSON.parse(JSON.stringify(plugin.data));
    const expectedX = reason === 'read failure' ? view.nodeById.get('alpha.md').x : 300;
    await view.onOpen();
    for (let i = 0; i < 5; i += 1) view.stepSimulation();
    assert.equal(view.layoutPaused, true);
    assert.equal(view.layoutAutosaveDirty, false);
    assert.equal(view.nodeById.get('alpha.md').x, expectedX);
    assert.deepEqual(plugin.data, data);
    assert.equal(writes.length, 0);
  });
}

test('topology-neutral metadata/vault refresh preserves pause, coordinates and dirty state', async (t) => {
  const { plugin, view, putLayout, events, flushTimers } = fixture(t);
  putLayout({ saved_positions: { 'alpha.md': { x: 15, y: 25 }, hidden: { x: 70, y: 80 } } });
  await plugin.onload();
  await view.onOpen();
  await view.loadSavedLayout({ silent: true });
  assert.equal(view.layoutPaused, true);
  for (const dirty of [false, true]) {
    view.layoutAutosaveDirty = dirty;
    view.layoutStillFrames = 5;
    events.resolved();
    events.modify({ path: 'alpha.md' });
    flushTimers();
    assert.equal(view.layoutPaused, true);
    assert.equal(view.layoutAutosaveDirty, dirty);
    assert.equal(view.layoutStillFrames, 5);
    assert.equal(view.nodeById.get('alpha.md').x, 15);
    view.stepSimulation();
    assert.equal(view.nodeById.get('alpha.md').x, 15);
    assert.deepEqual(plugin.data.saved_positions.hidden, { x: 70, y: 80 });
  }
});

test('adding a node through a passive vault refresh wakes settled physics', async (t) => {
  const { plugin, view, putLayout, events, flushTimers, graph } = fixture(t);
  putLayout({ saved_positions: { 'alpha.md': { x: 15, y: 25 } } });
  await plugin.onload();
  await view.onOpen();
  await view.loadSavedLayout({ silent: true });
  assert.equal(view.layoutPaused, true);

  graph.nodes.push({ id: 'late.md', label: 'late' });
  plugin.data.saved_positions['late.md'] = { x: 600, y: 700 };
  events.create({ path: 'late.md' });
  flushTimers();
  assert.equal(view.nodeById.get('late.md').x, 600);
  assert.equal(view.layoutPaused, false);
  assert.equal(view.layoutAutosaveDirty, true);
  assert.equal(view.layoutStillFrames, 0);
});

test('adding an edge through a passive metadata refresh wakes settled physics', (t) => {
  const { view, graph } = fixture(t);
  graph.nodes.push({ id: 'beta.md', label: 'beta' });
  view.refreshFromVault({ keepCamera: true, skipLayoutKick: true });
  view.layoutAutosaveDirty = false;
  view.layoutStillFrames = 5;

  graph.edges.push({ source: 'alpha.md', target: 'beta.md' });
  view.refreshFromVault({ keepCamera: true, passive: true, metadataResolved: true });

  assert.equal(view.layoutPaused, false);
  assert.equal(view.layoutAutosaveDirty, true);
  assert.equal(view.layoutStillFrames, 0);
});

test('passive and topology-neutral data-filter refreshes preserve sleep and dirty state', (t) => {
  const { plugin, view } = fixture(t);
  view.layoutPaused = false;
  view.layoutAutosaveDirty = true;
  view.layoutStillFrames = 3;
  view.refreshFromVault({ passive: true, keepCamera: true });
  assert.equal(view.layoutPaused, false);
  assert.equal(view.layoutAutosaveDirty, true);
  assert.equal(view.layoutStillFrames, 3);
  view.layoutPaused = true;
  view.layoutAutosaveDirty = false;
  plugin.data.settings.hide_orphans = false;
  view.applyRefreshMode('data');
  assert.equal(view.layoutPaused, true);
  assert.equal(view.layoutAutosaveDirty, false);
  assert.equal(view.layoutStillFrames, 3);
});

test('visibility wake protects dirty state when an older layout save finishes', async (t) => {
  const { wakeOnPhysicsVisibilityChange, resetPhysicsVisibilityBaseline } =
    loadSource('physics.js');
  const { view, adapter } = fixture(t);
  resetPhysicsVisibilityBaseline(view);
  const gate = holdWrite(t, adapter);
  const saving = view.saveCurrentLayout({ silent: true });
  await gate.entered;
  const version = view.layoutEditVersion;
  view.apiVisibleNodeIds = new Set();
  view.markSearchVisibilityDirty();
  assert.equal(wakeOnPhysicsVisibilityChange(view), true);
  assert.equal(view.layoutEditVersion, version + 1);
  gate.release();
  await saving;
  assert.equal(
    view.layoutAutosaveDirty,
    true,
    'older completion cannot acknowledge visibility edit'
  );
});

test('exclude-all frame stops batching immediately and paused frames still tick autosave once', (t) => {
  const { resetPhysicsVisibilityBaseline } = loadSource('physics.js');
  const { view } = fixture(t, { settings: { hide_orphans: false, layout_autosave: true } });
  frameLoop(view);
  resetPhysicsVisibilityBaseline(view);
  view.apiVisibleNodeIds = new Set();
  view.markSearchVisibilityDirty();
  view.layoutPaused = true;
  const step = t.mock.method(view, 'stepSimulation');
  view.runFrame();
  assert.equal(step.mock.callCount(), 1);
  assert.equal(view.layoutPaused, true);
  assert.equal(view.layoutStillFrames, 1);
  view.runFrame();
  assert.equal(step.mock.callCount(), 1, 'paused empty subset does not simulate again');
  assert.equal(view.layoutStillFrames, 2);
});

test('physics setting slider still restarts a loaded layout', (t) => {
  const { view } = fixture(t);
  const parent = element();
  view.addSideSlider(parent, 'Repulsion', 'repel_strength', 0, 100, 1, 'render');
  const input = view.sideControls.get('repel_strength').input;
  view.layoutPaused = true;
  view.layoutAutosaveDirty = false;
  input.value = '65';
  input.events.input();
  assert.equal(view.layoutPaused, false);
  assert.equal(view.layoutAutosaveDirty, true);
});

test('stale hit-test buckets use current coordinates without rebuilding or altering rendering', (t) => {
  const { view } = fixture(t);
  const node = view.nodes[0];
  const index = view.getNodeSpatialIndex();
  const buildVersion = view.nodeSpatialIndexBuildVersion;
  node.x = 1200;
  node.y = -700;
  view.markNodeSpatialIndexDirty();
  t.mock.method(view, 'getNodeSpatialIndex', () => {
    throw new Error('No pointer-time rebuild');
  });
  t.mock.method(view, 'render', () => {
    throw new Error('No pointer-time render');
  });
  const point = view.worldToScreen(node.x, node.y);
  for (let i = 0; i < 20; i += 1) assert.equal(view.getNodeAtScreen(point.x, point.y), node);
  const old = view.worldToScreen(25, 40);
  assert.equal(view.getNodeAtScreen(old.x, old.y), null);
  assert.equal(view.nodeSpatialIndex, index);
  assert.equal(view.nodeSpatialIndexBuildVersion, buildVersion);
  view.getFilterVisibleNodeIds = () => new Set();
  assert.equal(view.getNodeAtScreen(point.x, point.y), null);
});

test('fresh indexed hit testing and stale scanning agree at non-default zoom', (t) => {
  const { view } = fixture(t);
  view.camera = { x: 150, y: -50, zoom: 0.3 };
  const node = view.nodes[0];
  const point = view.worldToScreen(node.x, node.y);
  view.getNodeSpatialIndex();
  assert.equal(view.getNodeAtScreen(point.x, point.y), node);
  view.markNodeSpatialIndexDirty();
  assert.equal(view.getNodeAtScreen(point.x, point.y), node);
});

test('real physics autosave consumes saveCurrentLayout boolean and retains dirty after disk failure', async (t) => {
  const { plugin, view, adapter } = fixture(t);
  plugin.data.settings.layout_autosave = true;
  view.layoutAutosaveDirty = true;
  view.layoutPaused = true;
  t.mock.method(adapter, 'write', async () => {
    throw new Error('Disk full');
  });
  const { stepSimulation } = loadSource('physics.js');
  for (let i = 0; i < 10; i += 1) stepSimulation(view);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(view.layoutAutosaveDirty, true);
  assert.deepEqual(plugin.data.saved_positions, {});
});

test('old attachment controls are dropped from settings, rollback and node overrides without changing layouts', async (t) => {
  const { plugin, view, putLayout, files, layoutPath } = fixture(t);
  const legacy = {
    attachment_size_multiplier: 0.8,
    attachment_link_distance_multiplier: 14,
    attachments_on_orbits: false,
  };
  const retained = {
    version: '0.9.8',
    settings: {
      node_size_scale: 1.3,
      edge_width_scale: 0.43,
      link_distance: 37,
      grid_line_width: 0.3,
      repel_strength: 200,
      repel_radius: 1000,
    },
    saved_layout_settings: {
      node_size_scale: 2,
      edge_width_scale: 0.43,
      link_distance: 41,
      grid_step: 30,
      grid_line_width: 0.5,
      file_types: { mode: 'only', extensions: ['md'] },
      self_links: { mode: 'only', extensions: ['md'] },
      link_groups: [],
    },
    pins: { 'alpha.md': { x: 25, y: 40, mode: 'grid' } },
    orbit_pins: { 'image.png': { anchor_id: 'alpha.md', radius: 71, angle: 1.2 } },
    saved_layout_pins: { 'alpha.md': { x: 25, y: 40, mode: 'exact' } },
    saved_layout_orbit_pins: { 'image.png': { anchor_id: 'alpha.md', radius: 71, angle: 1.2 } },
    saved_positions: { 'alpha.md': { x: 25, y: 40 }, 'image.png': { x: 100, y: -20 } },
    node_visual_settings: { 'alpha.md': { node_size_scale: 1.7, hover_dim_strength: 40 } },
    node_force_multipliers: { 'alpha.md': 3 },
    view_state: { camera_x: 12, camera_y: -15, camera_zoom: 2 },
  };
  const old = {
    ...retained,
    version: '0.9.4',
    render_model: 2,
    settings: { ...retained.settings, ...legacy },
    saved_layout_settings: { ...retained.saved_layout_settings, ...legacy },
    node_visual_settings: {
      'alpha.md': { ...retained.node_visual_settings['alpha.md'], attachment_size_multiplier: 0.8 },
      'image.png': { attachment_size_multiplier: 0.1 },
    },
  };
  const original = structuredClone(old);
  const expected = plugin.normalizeData(retained);
  assert.deepEqual(plugin.normalizeData(old), expected);
  assert.deepEqual(old, original, 'loading must not mutate the input layout');
  putLayout(old);
  assert.equal(await view.loadSavedLayout({ silent: true }), true);
  assert.deepEqual(plugin.data, expected);
  assert.equal(await view.saveCurrentLayout({ silent: true }), true);
  const written = JSON.parse(files.get(layoutPath()));
  for (const key of Object.keys(legacy)) {
    assert(!(key in written.settings));
    assert(!(key in written.saved_layout_settings));
  }
  assert.deepEqual(written.pins, expected.pins);
  assert.deepEqual(written.orbit_pins, expected.orbit_pins);
  assert.deepEqual(written.saved_positions, expected.saved_positions);
  assert.deepEqual(written.node_visual_settings, expected.node_visual_settings);
});

test('unified orphan filtering, self_links, and cross-link groups govern all formats consistently', (t) => {
  const { plugin, app } = fixture(t);
  const files = [
    { path: 'alpha.md', basename: 'alpha', extension: 'md' },
    { path: 'upper.MD', basename: 'upper', extension: 'MD' },
    { path: 'linked.png', basename: 'linked', extension: 'png' },
    { path: 'assets/unused.PDF', basename: 'unused', extension: 'PDF' },
    { path: 'LICENSE', basename: 'LICENSE', extension: '' },
  ];
  app.vault.getMarkdownFiles = () => files.slice(0, 2);
  app.vault.getAbstractFileByPath = (path) => files.find((file) => file.path === path);
  app.vault.getFiles = () => files;
  app.metadataCache.getFileCache = () => ({});
  app.metadataCache.resolvedLinks = { 'alpha.md': { 'linked.png': 1 } };
  const collect = () => Object.getPrototypeOf(plugin).collectGraphData.call(plugin);

  // Default: only md visible, orphans hidden -> 0 nodes (since alpha.md only links to png which is hidden)
  assert.deepEqual(collect().nodes, []);

  // All formats visible + cross-linked [md, png], orphans hidden -> only alpha.md and linked.png
  Object.assign(plugin.data.settings, {
    file_types: { mode: 'except', extensions: [] },
    self_links: { mode: 'only', extensions: ['md'] },
    link_groups: [{ extensions: ['md', 'png'] }],
    hide_orphans: true,
  });
  let graph = collect();
  assert.deepEqual(graph.nodes.map((n) => n.id).sort(), ['alpha.md', 'linked.png']);
  assert.deepEqual(graph.edges, [{ source: 'alpha.md', target: 'linked.png' }]);

  // Separate single-extension entries ([md] and [png]) keep formats unlinked from each other
  plugin.data.settings.link_groups = [{ extensions: ['md'] }, { extensions: ['png'] }];
  plugin.data.settings.hide_orphans = false;
  graph = collect();
  assert.equal(graph.edges.length, 0);
  assert.deepEqual(graph.nodes.map((n) => n.id).sort(), [
    'LICENSE',
    'alpha.md',
    'assets/unused.PDF',
    'linked.png',
    'upper.MD',
  ]);
});

test('Existing files only hides links to missing notes and non-Markdown files', (t) => {
  const { plugin, app } = fixture(t);
  const files = [{ path: 'alpha.md', basename: 'alpha', extension: 'md' }];
  app.vault.getFiles = () => files;
  app.vault.getMarkdownFiles = () => files;
  app.vault.getAbstractFileByPath = (path) => files.find((file) => file.path === path);
  app.metadataCache.getFileCache = () => ({});
  app.metadataCache.resolvedLinks = { 'alpha.md': {} };
  app.metadataCache.unresolvedLinks = { 'alpha.md': { 'Missing note': 1, 'missing.png': 1 } };
  const collect = () => Object.getPrototypeOf(plugin).collectGraphData.call(plugin);
  Object.assign(plugin.data.settings, {
    file_types: { mode: 'except', extensions: [] },
    self_links: { mode: 'only', extensions: ['md'] },
    link_groups: [{ extensions: ['md', 'png'] }],
    hide_orphans: false,
  });

  plugin.data.settings.existing_files_only = true;
  assert.deepEqual(
    collect().nodes.map((node) => node.id),
    ['alpha.md']
  );

  plugin.data.settings.existing_files_only = false;
  const graph = collect();
  assert.deepEqual(
    graph.nodes.map((node) => [node.id, node.label, node.meta.fileType]),
    [
      ['alpha.md', 'alpha', 'md'],
      ['Missing note', 'Missing note', 'md'],
      ['missing.png', 'missing.png', 'png'],
    ]
  );
  assert.deepEqual(graph.edges, [
    { source: 'alpha.md', target: 'Missing note' },
    { source: 'alpha.md', target: 'missing.png' },
  ]);
});

test('self_links and link_groups round-trip per layout cleanly', async (t) => {
  const { plugin, view, writes, putLayout } = fixture(t);
  assert.deepEqual(plugin.data.settings.self_links, { mode: 'only', extensions: ['md'] });
  assert.deepEqual(plugin.data.settings.link_groups, []);
  plugin.data.settings.self_links = { mode: 'only', extensions: ['md', 'go'], hidden: true };
  plugin.data.settings.link_groups = [
    { extensions: ['md', 'go'] },
    { extensions: ['html', 'css'], hidden: true },
  ];
  assert.equal(await view.saveCurrentLayout(), true);
  const saved = JSON.parse(writes.at(-1).contents);
  assert.deepEqual(saved.settings.self_links, {
    mode: 'only',
    extensions: ['md', 'go'],
    hidden: true,
  });
  assert.deepEqual(saved.saved_layout_settings.self_links, {
    mode: 'only',
    extensions: ['md', 'go'],
    hidden: true,
  });
  assert.deepEqual(saved.settings.link_groups, [
    { extensions: ['md', 'go'] },
    { extensions: ['html', 'css'], hidden: true },
  ]);
  assert.deepEqual(saved.saved_layout_settings.link_groups, [
    { extensions: ['md', 'go'] },
    { extensions: ['html', 'css'], hidden: true },
  ]);
  plugin.data.settings.self_links = { mode: 'only', extensions: [] };
  plugin.data.settings.link_groups = [];
  assert.equal(await view.loadSavedLayout(), true);
  assert.deepEqual(plugin.data.settings.self_links, {
    mode: 'only',
    extensions: ['md', 'go'],
    hidden: true,
  });
  assert.deepEqual(plugin.data.settings.link_groups, [
    { extensions: ['md', 'go'] },
    { extensions: ['html', 'css'], hidden: true },
  ]);
  putLayout({ version: '0.9.8', settings: {} });
  assert.equal(await view.loadSavedLayout(), true);
  assert.deepEqual(plugin.data.settings.self_links, { mode: 'only', extensions: ['md'] });
  assert.deepEqual(plugin.data.settings.link_groups, []);
});

test('Files tab renders File types and File links inside Files, and Cross-type link groups below cleanly', (t) => {
  const { plugin, view } = fixture(t);
  const fileTypes = t.mock.method(view, 'buildFileTypesControl', () => {});
  const selfLinks = t.mock.method(view, 'buildSelfLinksControl', () => ({ headerRow: element() }));
  const linkGroups = t.mock.method(view, 'buildLinkGroupsControl', () => {});
  view.sidePanelEl = element();
  view.sidePanelOpen = true;
  for (const method of [
    'buildFindSection',
    'addSideModifierSelect',
    'addSideSlider',
    'buildGroupEditorSection',
    'buildQueryRuleEditorSection',
    'buildLayoutList',
    'addSideSaveLayoutButton',
    'syncSidePanelControls',
  ])
    t.mock.method(view, method, () => {});
  const refresh = t.mock.method(view, 'applyRefreshMode', () => {});
  const persist = t.mock.method(plugin, 'schedulePersist', () => {});

  Object.getPrototypeOf(view).buildSidePanel.call(view);

  assert.equal(fileTypes.mock.callCount(), 1, 'File types control rendered');
  assert.equal(selfLinks.mock.callCount(), 1, 'File links control rendered');
  assert.equal(linkGroups.mock.callCount(), 1, 'Cross-type link groups control rendered');
  const filesTab = view.settingsTabs.get('files').panel;
  assert.deepEqual(
    filesTab.children.map((section) => section.children[0].text),
    ['Files', 'Cross-type link groups', 'Custom lists']
  );
  assert.equal(
    view.sideControls.has('show_code_links'),
    false,
    'no separate show_file_links toggle'
  );
  assert.equal(
    view.sideControls.has('hide_attachments'),
    false,
    'no legacy hide_attachments toggle'
  );

  const showOrphans = view.sideControls.get('hide_orphans');
  assert.ok(showOrphans?.input);
  showOrphans.input.events.click();
  assert.equal(plugin.data.settings.hide_orphans, false);
  assert.deepEqual(refresh.mock.calls[0].arguments, ['data']);
  assert.equal(persist.mock.callCount(), 1);

  assert.equal(view.gearMenuOpen, false);
  assert.equal(view.gearPopoverEl.hidden, true);
  view.gearButtonEl.events.click({});
  assert.equal(view.gearMenuOpen, true);
  assert.equal(view.gearPopoverEl.hidden, false);
  assert.equal(view.gearButtonEl.attributes['aria-expanded'], 'true');
  view.gearButtonEl.events.click({});
  assert.equal(view.gearMenuOpen, false);
  assert.equal(view.gearPopoverEl.hidden, true);
  assert.equal(view.gearButtonEl.attributes['aria-expanded'], 'false');

  assert.equal(view.reverseArrowsRowEl.style.display, 'none');
  assert.equal(view.backgroundColorRowEl.style.display, 'none');
  assert.equal(
    view.sideControls.has('strong_pull_multiplier'),
    false,
    'no global force slider in sidebar'
  );
  view.sideControls.get('show_arrows').input.events.click();
  Object.getPrototypeOf(view).syncSidePanelControls.call(view);
  assert.equal(view.reverseArrowsRowEl.style.display, '');
  view.sideControls.get('reverse_arrows').input.events.click();
  view.sideControls.get('show_arrows').input.events.click();
  Object.getPrototypeOf(view).syncSidePanelControls.call(view);
  assert.equal(view.reverseArrowsRowEl.style.display, 'none');
  assert.equal(plugin.getSettings().reverse_arrows, true, 'hiding retains reverse preference');
  view.sideControls.get('custom_background').input.events.click();
  Object.getPrototypeOf(view).syncSidePanelControls.call(view);
  assert.equal(view.backgroundColorRowEl.style.display, '');
  const background = view.sideControls.get('background_color').input;
  background.value = '#123456';
  background.events.input();
  view.sideControls.get('custom_background').input.events.click();
  Object.getPrototypeOf(view).syncSidePanelControls.call(view);
  assert.equal(view.backgroundColorRowEl.style.display, 'none');
  assert.equal(plugin.getSettings().background_color, '#123456');
});

test('excluded types remain excluded after disappearing and returning while new types are included', (t) => {
  const { plugin, app } = fixture(t);
  const note = { path: 'note.md', basename: 'note', extension: 'md' };
  const file = (path, extension) => ({ path, basename: path, extension });
  let attachments = [file('old.PNG', 'PNG'), file('LICENSE', '')];
  app.vault.getFiles = () => [note, ...attachments];
  app.vault.getMarkdownFiles = () => [note];
  app.vault.getAbstractFileByPath = (path) => [note, ...attachments].find((f) => f.path === path);
  app.metadataCache.getFileCache = () => ({});
  Object.assign(plugin.data.settings, {
    file_types: { mode: 'except', extensions: ['png', ''] },
    hide_orphans: false,
  });
  const collect = () => Object.getPrototypeOf(plugin).collectGraphData.call(plugin);
  assert.deepEqual(
    collect().nodes.map((node) => node.id),
    ['note.md']
  );
  attachments = [file('new.PDF', 'PDF')];
  assert.deepEqual(
    collect()
      .nodes.map((node) => node.id)
      .sort(),
    ['new.PDF', 'note.md']
  );
  assert.deepEqual(plugin.data.settings.file_types, { mode: 'except', extensions: ['png', ''] });
  attachments.push(file('returned.png', 'png'), file('README', ''));
  assert.deepEqual(
    collect()
      .nodes.map((node) => node.id)
      .sort(),
    ['new.PDF', 'note.md']
  );
});

test('reciprocal references retain actual source and one spring, including projection metadata', (t) => {
  const { plugin, app, view } = fixture(t, { settings: { hide_orphans: false } });
  const notes = ['a.md', 'b.md'].map((path) => ({ path, basename: path, extension: 'md' }));
  app.vault.getMarkdownFiles = () => notes;
  app.vault.getAbstractFileByPath = (path) => notes.find((note) => note.path === path);
  app.metadataCache.getFileCache = () => ({});
  app.metadataCache.resolvedLinks = { 'b.md': { 'a.md': 1 }, 'a.md': { 'b.md': 1 } };
  const graph = Object.getPrototypeOf(plugin).collectGraphData.call(plugin);
  assert.deepEqual(graph.edges, [{ source: 'b.md', target: 'a.md', bidirectional: true }]);
  plugin.collectGraphData = () => graph;
  view.refreshFromVault({ keepCamera: true });
  assert.equal(view.edges.length, 1);
  assert.equal(view.edges[0].bidirectional, true);
  assert(view.nodes.every((node) => node.degree === 1));
  const { projectSubgraphs } = loadSource('subgraphs.js');
  assert.equal(projectSubgraphs(graph, [], null).edges[0].bidirectional, true);
});

test('new visuals default safely, normalize and round-trip layouts without losing disabled background color', async (t) => {
  const { plugin, view, putLayout } = fixture(t);
  view.updateCanvasBackgroundColor = Object.getPrototypeOf(view).updateCanvasBackgroundColor;
  assert.equal(plugin.getSettings().dim_low_degree_nodes, false);
  assert.equal(plugin.getSettings().custom_background, false);
  assert.equal(plugin.getSettings().grid_opacity, null);
  const patch = {
    dim_low_degree_nodes: true,
    custom_background: false,
    background_color: '#abcdef',
    grid_color: '#123456',
    grid_opacity: 0,
    grid_line_width: 2,
    show_arrows: true,
    reverse_arrows: true,
    strong_pull_multiplier: 20,
  };
  Object.assign(plugin.data.settings, patch);
  plugin.setNodeVisualSetting('alpha.md', 'show_arrows', false);
  await view.saveCurrentLayout({ silent: true });
  Object.assign(plugin.data.settings, { background_color: null, show_arrows: false });
  await view.loadSavedLayout();
  for (const [key, value] of Object.entries(patch)) assert.equal(plugin.getSettings()[key], value);
  assert.equal(plugin.data.node_visual_settings['alpha.md'].show_arrows, false);
  view.updateCanvasBackgroundColor();
  assert.equal(view.canvasBackgroundColor, view.canvasTheme.background);
  plugin.data.settings.custom_background = true;
  view.updateCanvasBackgroundColor();
  assert.equal(view.canvasBackgroundColor, '#abcdef');
  plugin.data.settings.custom_background = false;
  view.updateCanvasBackgroundColor();
  assert.equal(plugin.data.settings.background_color, '#abcdef');
  putLayout({ settings: {} });
  await view.loadSavedLayout();
  assert.equal(plugin.getSettings().show_arrows, false);
  assert.equal(plugin.getSettings().reverse_arrows, false);
  assert.equal(plugin.getSettings().custom_background, false);
  assert.equal(plugin.getSettings().dim_low_degree_nodes, false);
  const invalid = plugin.normalizeData({
    settings: {
      grid_color: 'red',
      grid_opacity: 5,
      grid_line_width: 9,
      custom_background: 'true',
      strong_pull_multiplier: 99,
    },
  });
  assert.equal(invalid.settings.grid_color, null);
  assert.equal(invalid.settings.grid_opacity, 1);
  assert.equal(invalid.settings.grid_line_width, 2);
  assert.equal(invalid.settings.custom_background, false);
  assert.equal(invalid.settings.strong_pull_multiplier, 20);
});

test('two saved layouts restore independent file_types, self_links, link_groups, and hide_orphans', async (t) => {
  const { plugin, view } = fixture(t);
  Object.assign(plugin.data.settings, {
    file_types: { mode: 'except', extensions: ['png', ''] },
    self_links: { mode: 'only', extensions: ['md', 'go'] },
    link_groups: [{ extensions: ['md', 'go'] }, { extensions: ['go', 'py'] }],
    hide_orphans: false,
  });
  assert.equal(await view.saveCurrentLayout({ silent: true }), true);
  plugin.data.active_layout_name = 'other.json';
  Object.assign(plugin.data.settings, {
    file_types: { mode: 'only', extensions: ['md'] },
    self_links: { mode: 'only', extensions: ['md'], hidden: true },
    link_groups: [{ extensions: ['md', 'png'] }],
    hide_orphans: true,
  });
  assert.equal(await view.saveCurrentLayout({ silent: true }), true);
  for (const [name, ft, sl, lg, orphans] of [
    [
      'data.json',
      { mode: 'except', extensions: ['png', ''] },
      { mode: 'only', extensions: ['md', 'go'] },
      [{ extensions: ['md', 'go'] }, { extensions: ['go', 'py'] }],
      false,
    ],
    [
      'other.json',
      { mode: 'only', extensions: ['md'] },
      { mode: 'only', extensions: ['md'], hidden: true },
      [{ extensions: ['md', 'png'] }],
      true,
    ],
  ]) {
    plugin.data.active_layout_name = name;
    assert.equal(await view.loadSavedLayout({ silent: true }), true);
    assert.deepEqual(plugin.data.settings.file_types, ft);
    assert.deepEqual(plugin.data.settings.self_links, sl);
    assert.deepEqual(plugin.data.settings.link_groups, lg);
    assert.equal(plugin.data.settings.hide_orphans, orphans);
  }
});

test('stored Selection and Sets tabs migrate to Files on load', (t) => {
  for (const legacyTab of ['selection', 'sets']) {
    const { plugin } = fixture(t, { version: '0.0.0', view_state: { settings_tab: legacyTab } });
    assert.equal(plugin.data.view_state.settings_tab, 'files');
    assert.equal(plugin.getSettingsTab(), 'files');
  }
});

test('group and rule editors never keep more than one empty row', (t) => {
  const { view } = fixture(t);
  const focused = { value: '' };
  view.contentEl.ownerDocument = { activeElement: focused };
  const row = (value, input = { value }) => ({ queryInput: input, row: { remove() {} } });
  const label = (rows) =>
    rows.map((rowState) =>
      rowState.queryInput === focused ? 'focused' : rowState.queryInput.value
    );
  const isEmpty = (rowState) => !rowState.queryInput.value;
  // A cleared row being edited replaces the trailing empty row.
  const rows = [row('tag:a'), row(''), row('', focused), row('tag:b'), row(''), row('')];
  view.removeExtraEmptyRows(rows, isEmpty);
  assert.deepEqual(label(rows), ['tag:a', 'focused', 'tag:b']);
  // Without an edited empty row only the last one stays.
  view.contentEl.ownerDocument = { activeElement: null };
  const unfocused = [row('tag:a'), row(''), row('tag:b'), row(''), row('')];
  view.removeExtraEmptyRows(unfocused, isEmpty);
  assert.deepEqual(label(unfocused), ['tag:a', 'tag:b', '']);
});

test('group buttons stay hidden while the query text changes', (t) => {
  const { view, plugin } = fixture(t, { groups: [] });
  view.getGroupQuerySuggestions = () => ({ items: [] });
  view.contentEl.win.setTimeout = () => {};
  view.buildGroupEditorSection(element());
  const [row] = view.groupEditorRows;
  assert.equal(row.queryInput.placeholder, 'Enter group...');
  row.queryInput.value = 'tag:alpha';
  row.queryInput.events.input();
  assert.equal(plugin.data.groups[0].query, 'tag:alpha');
  assert.equal(row.button.style.display, 'none');
  assert.equal(row.visibilityBtn.style.display, 'none');
  row.queryInput.events.blur();
  assert.equal(row.button.style.display, '');
  assert.equal(row.visibilityBtn.style.display, '');
  assert.equal(row.row.draggable, true);
});

test('Show only groups hides ungrouped notes, combines with Include only and follows group edits', (t) => {
  const { view, plugin } = fixture(t, {
    groups: [{ id: 'g', query: 'name:alpha', color: '#123456' }],
    whitelist: [{ id: 'w', query: 'name:a', enabled: true }],
  });
  view.nodes = ['alpha', 'beta', 'gamma'].map((name) => ({
    id: `${name}.md`,
    label: name,
    meta: { path: `${name}.md`, fileName: name },
  }));
  view.nodeMetaById = new Map(view.nodes.map((node) => [node.id, node.meta]));
  const visible = () => {
    view.markQueryRuleVisibilityDirty();
    return [...(view.getQueryRuleVisibleNodeIds() || ['all'])];
  };
  assert.deepEqual(visible(), ['alpha.md', 'beta.md', 'gamma.md'], 'Include only name:a');
  plugin.data.settings.show_only_groups = true;
  assert.deepEqual(visible(), ['alpha.md'], 'must match Include only and a group');
  plugin.updateWhitelist([]);
  plugin.updateGroups([...plugin.data.groups, { query: 'name:gamma', color: '#654321' }]);
  assert.deepEqual(view.getQueryRuleVisibleNodeIds() && [...view.getQueryRuleVisibleNodeIds()], [
    'alpha.md',
    'gamma.md',
  ]);
  plugin.updateGroups([]);
  assert.deepEqual(visible(), ['all'], 'no groups, no effect');
  plugin.data.settings.show_only_groups = false;
  assert.equal(plugin.normalizeData(plugin.data).settings.show_only_groups, false);
  assert.equal(
    plugin.normalizeData({ settings: { show_only_groups: true } }).settings.show_only_groups,
    true
  );
});

test('dragging a filter keeps its order across Exclude and Include only rules', (t) => {
  const { view, plugin } = fixture(t, {
    blacklist: [{ id: 'b1', query: 'name:alpha', enabled: true }],
    whitelist: [{ id: 'w1', query: 'name:beta', enabled: true }],
  });
  const build = () => {
    const parent = element();
    view.buildQueryRuleEditorSection(parent);
    parent.children[0].insertBefore = () => {};
    return view.queryRuleEditorRows;
  };
  const rows = build();
  const event = { preventDefault() {} };
  rows[1].row.events.dragstart(event);
  rows[0].row.events.drop(event);
  assert.deepEqual(plugin.data.view_state.filter_order, ['w1', 'b1']);
  assert.deepEqual(
    plugin.data.blacklist.map((rule) => rule.query),
    ['name:alpha']
  );
  assert.deepEqual(
    plugin.data.whitelist.map((rule) => rule.query),
    ['name:beta']
  );
  assert.deepEqual(
    build().map((row) => [row.mode, row.queryInput.value]),
    [
      ['whitelist', 'name:beta'],
      ['blacklist', 'name:alpha'],
      ['blacklist', ''],
    ]
  );
  assert.deepEqual(plugin.normalizeData(plugin.data).view_state.filter_order, ['w1', 'b1']);
});

test('Filters edit blacklist and whitelist as one list with modes and a hidden total', (t) => {
  const { view, plugin } = fixture(t, {
    blacklist: [{ id: 'b1', query: 'name:alpha', enabled: true }],
    whitelist: [{ id: 'w1', query: 'name:beta', enabled: true }],
  });
  view.nodes = [
    { id: 'alpha.md', label: 'alpha', meta: { path: 'alpha.md', fileName: 'alpha' } },
    { id: 'beta.md', label: 'beta', meta: { path: 'beta.md', fileName: 'beta' } },
    { id: 'gamma.md', label: 'gamma', meta: { path: 'gamma.md', fileName: 'gamma' } },
  ];
  view.nodeMetaById = new Map(view.nodes.map((node) => [node.id, node.meta]));
  const parent = element();
  view.buildQueryRuleEditorSection(parent);
  const rows = view.queryRuleEditorRows;
  assert.deepEqual(
    rows.map((row) => [row.mode, row.queryInput.value]),
    [
      ['blacklist', 'name:alpha'],
      ['whitelist', 'name:beta'],
      ['blacklist', ''],
    ]
  );
  assert.equal(view.queryRuleSummaryEl.text, 'Filters hide 2 of 3 notes');
  const { obsidian } = require('./helpers/obsidian.cjs');
  let menu;
  obsidian.Menu.prototype.showAtMouseEvent = function () {
    menu = this;
  };
  t.after(() => delete obsidian.Menu.prototype.showAtMouseEvent);
  const openMenu = (rowState) => {
    rowState.button.getBoundingClientRect = () => ({ left: 0, bottom: 0 });
    rowState.button.events.click({ preventDefault() {} });
    return menu;
  };
  const modeMenu = openMenu(rows[0]);
  assert.deepEqual(
    modeMenu.items.map((item) => item.title || '-'),
    ['Mode', 'Duplicate rule', '-', 'Delete rule']
  );
  const all = (el) => [el, ...el.children.flatMap(all)];
  const toggle = all(modeMenu.items[0].dom).find((el) => el.attr?.role === 'switch');
  assert.equal(modeMenu.items[0].icon, 'minus-circle');
  assert.equal(toggle.attributes['aria-checked'], 'false');
  toggle.events.click();
  assert.equal(modeMenu.items[0].icon, 'check-circle');
  assert.equal(toggle.attributes['aria-checked'], 'true');
  assert.deepEqual(
    plugin.data.blacklist.map((rule) => rule.query),
    []
  );
  assert.deepEqual(
    plugin.data.whitelist.map((rule) => rule.query),
    ['name:alpha', 'name:beta']
  );
  assert.equal(view.queryRuleSummaryEl.text, 'Filters hide 1 of 3 notes');
  // Like group rows, the empty trailing row has no handle and no mode button.
  assert.equal(rows.at(-1).queryInput.placeholder, 'Enter filter...');
  assert.equal(rows.at(-1).button.style.display, 'none');
  assert.equal(rows.at(-1).dragHandle.attributes['data-inactive'], 'true');
  assert.equal(rows[0].button.style.display, '');
  // While the text changes the button stays hidden; it appears once the field is left.
  view.getGroupQuerySuggestions = () => ({ items: [] });
  view.contentEl.win.setTimeout = () => {};
  const typed = rows.at(-1);
  typed.queryInput.value = 'name:gamma';
  typed.queryInput.events.input();
  assert.equal(typed.button.style.display, 'none');
  typed.queryInput.events.blur();
  assert.equal(typed.button.style.display, '');
  assert.equal(typed.dragHandle.attributes['data-inactive'], 'false');
  rows[1].row.remove = () => {};
  openMenu(rows[1])
    .items.find((item) => item.title === 'Delete rule')
    .callback();
  assert.deepEqual(
    plugin.data.whitelist.map((rule) => rule.query),
    ['name:alpha']
  );

  const originalFilterId = rows[0].id;
  const dupRule = openMenu(rows[0]).items.find((item) => item.title === 'Duplicate rule');
  assert.equal(dupRule.icon, 'copy');
  dupRule.callback();
  assert.deepEqual(
    rows.map((row) => [row.mode, row.queryInput.value]),
    [
      ['whitelist', 'name:alpha'],
      ['whitelist', 'name:alpha'],
      ['blacklist', 'name:gamma'],
      ['blacklist', ''],
    ]
  );
  assert.notEqual(rows[1].id, originalFilterId);
  assert.deepEqual(plugin.data.view_state.filter_order, [rows[0].id, rows[1].id, rows[2].id]);
  assert.deepEqual(
    plugin.data.whitelist.map((rule) => rule.query),
    ['name:alpha', 'name:alpha']
  );
});

test('Duplicate group clones query, color, hidden flag, and visual settings right below the source', (t) => {
  const { view, plugin } = fixture(t, {
    groups: [
      {
        id: 'g1',
        query: 'name:alpha',
        color: '#f5e0a0',
        hidden: true,
        settings: { node_shape: 'triangle', strong_pull: true, strong_pull_multiplier: 5 },
      },
      { id: 'g2', query: 'name:beta', color: '#102030' },
    ],
  });
  const section = element();
  view.buildGroupEditorSection(section);
  const rows = view.groupEditorRows;
  view.groupSoloState = { row: rows[0], hiddenByRow: new Map([[rows[0], true]]) };
  const { obsidian } = require('./helpers/obsidian.cjs');
  let menu;
  obsidian.Menu.prototype.showAtMouseEvent = function () {
    menu = this;
  };
  t.after(() => delete obsidian.Menu.prototype.showAtMouseEvent);
  rows[0].button.getBoundingClientRect = () => ({ left: 0, bottom: 0 });
  rows[0].button.events.click({ preventDefault() {} });
  const itemTitles = menu.items.map((item) => item.title || '-');
  assert.deepEqual(itemTitles.slice(-4), ['-', 'Duplicate group', '-', 'Delete group']);
  const dupGroup = menu.items.find((item) => item.title === 'Duplicate group');
  assert.equal(dupGroup.icon, 'copy');
  dupGroup.callback();
  assert.equal(view.groupSoloState, null);
  assert.equal(rows.length, 4);
  assert.deepEqual(
    rows.slice(0, 3).map((row) => row.queryInput.value),
    ['name:alpha', 'name:alpha', 'name:beta']
  );
  assert.equal(plugin.data.groups.length, 3);
  assert.notEqual(plugin.data.groups[1].id, 'g1');
  assert.deepEqual(
    { ...plugin.data.groups[1], id: 'same' },
    { ...plugin.data.groups[0], id: 'same' }
  );
  assert.strictEqual(rows[1].row, section.children[0].children[2]);
});

test('annotations hitTest handles plain text labels without frames, normalizes legacy border fields off, and omits Frame toggle in editor', (t) => {
  const {
    hitTestAnnotation,
    normalizeAnnotations,
    getAnnotationMetrics,
    drawAnnotationFrames,
    drawAnnotationLabels,
  } = loadSource('annotations.js');
  const legacyFramed = normalizeAnnotations([
    {
      id: 't0',
      text: 'Hi',
      x: 0,
      y: 0,
      size: 20,
      border: true,
      width: 240,
      height: 160,
    },
  ]);
  assert.equal(legacyFramed[0].border, false);
  assert.equal(legacyFramed[0].width, null);
  assert.equal(legacyFramed[0].height, null);
  const plainM = getAnnotationMetrics(legacyFramed[0]);
  assert.equal(plainM.width, plainM.textWidth);
  assert.equal(plainM.height, plainM.textHeight);

  const normalized = normalizeAnnotations([
    {
      id: 't1',
      text: 'Zone A',
      x: 100,
      y: 50,
      size: 24,
      color: '#AABBCC',
      border: true,
      width: 200,
      height: 120,
    },
    { id: '', text: 'ignored' },
    { id: 't1', text: 'dup' },
  ]);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].color, '#aabbcc');
  assert.equal(normalized[0].border, false);
  assert.equal(normalized[0].width, null);
  assert.equal(normalized[0].height, null);

  assert.equal(hitTestAnnotation(normalized, 100, 50, 1)?.part, 'move');
  assert.equal(hitTestAnnotation(normalized, 200, 110, 1), null);
  assert.equal(hitTestAnnotation(normalized, 200, 50, 1), null);

  const { view, plugin } = fixture(t);
  view.viewWidth = 800;
  view.viewHeight = 600;
  plugin.data.annotations = normalized;
  view.hoverAnnotationId = 't1';
  const calls = [];
  const ctx = new Proxy(
    {
      globalAlpha: 1,
      fill() {
        calls.push({ kind: 'fill', style: this.fillStyle, alpha: this.globalAlpha });
      },
      stroke() {
        calls.push({ kind: 'stroke', style: this.strokeStyle, alpha: this.globalAlpha });
      },
      fillText(text) {
        calls.push({ kind: 'text', text, style: this.fillStyle, alpha: this.globalAlpha });
      },
      measureText: () => ({ width: 60 }),
    },
    {
      get: (target, key) => (key in target ? target[key] : () => {}),
    }
  );
  drawAnnotationFrames(view, ctx);
  assert.equal(
    calls.some((c) => c.kind === 'stroke' || c.kind === 'fill'),
    false,
    'frames are disabled'
  );
  drawAnnotationLabels(view, ctx);
  assert(calls.some((c) => c.kind === 'text' && c.text === 'Zone A'));

  view.wrapEl = element();
  view.camera = { x: 0, y: 0, zoom: 1 };
  Object.getPrototypeOf(view).editAnnotation.call(view, null, { x: 20, y: 30 });
  assert.equal(plugin.data.annotations.length, 2, 'newly created label renders immediately');
  assert.ok(view.editingAnnotationId, 'inline editing hides duplicate canvas text');
  assert.ok(view.floatingEditorEl, 'inline annotation overlay mounts inside wrapEl');
  const all = (el) => [el, ...el.children.flatMap(all)];
  const editorEls = all(view.floatingEditorEl);
  assert.equal(
    editorEls.some(
      (el) =>
        el.text === 'Frame' || String(el.attributes?.['aria-label'] || '').startsWith('Frame:')
    ),
    false,
    'Frame toggle removed from text editor'
  );
  const slider = editorEls.find((el) => el.type === 'range');
  const textarea = editorEls.find((el) => el.tag === 'textarea');
  const toolbar = editorEls.find((el) => String(el.cls || '').includes('annotation-toolbar'));
  assert.ok(toolbar, 'compact style toolbar mounts separately from textarea');
  assert.ok(
    parseFloat(toolbar.style.top) + 32 <= parseFloat(textarea.style.top) ||
      parseFloat(toolbar.style.top) >=
        parseFloat(textarea.style.top) + parseFloat(textarea.style.height),
    'toolbar never overlaps inline annotation text'
  );
  textarea.value = 'Updated live';
  textarea.events.input();
  slider.value = '42';
  slider.events.input();
  const created = plugin.data.annotations.find((a) => a.x === 20 && a.y === 30);
  assert.equal(created.text, 'Updated live');
  assert.equal(created.size, 42);
  assert.equal(created.border, false);
  assert.equal(
    editorEls.some((el) => el.text === 'Theme'),
    false,
    'Theme button removed'
  );
  const resetBtn = editorEls.find((el) => el.attributes?.['aria-label'] === 'Reset style');
  assert.ok(resetBtn, 'circular reset button exists');
  resetBtn.events.click();
  const afterReset = plugin.data.annotations.find((a) => a.x === 20 && a.y === 30);
  assert.equal(afterReset.size, 24);
  assert.equal(afterReset.color, null);
  assert.equal(afterReset.border, false);
  Object.getPrototypeOf(view).closeFloatingEditor.call(view);
  assert.equal(view.floatingEditorEl, null);
  assert.equal(view.editingAnnotationId, null);
});

test('selection context menu adds Link selected / Unlink selected and node linking connects two nodes on click', (t) => {
  const { plugin, view } = fixture(t);
  const vaultFiles = [
    { path: 'alpha.md', basename: 'alpha', extension: 'md' },
    { path: 'src/app.py', basename: 'app.py', extension: 'py' },
  ];
  view.app.vault.getMarkdownFiles = () => [vaultFiles[0]];
  view.app.vault.getFiles = () => vaultFiles;
  view.app.vault.getAbstractFileByPath = (p) => vaultFiles.find((f) => f.path === p) || null;
  plugin.collectGraphData = Object.getPrototypeOf(plugin).collectGraphData.bind(plugin);
  plugin.data.settings.file_types = { mode: 'except', extensions: [] };
  plugin.data.settings.hide_orphans = false;
  view.nodes = [
    { id: 'alpha.md', x: 0, y: 0, degree: 0 },
    { id: 'src/app.py', x: 40, y: 0, degree: 0, meta: { fileType: 'py' } },
  ];
  view.nodeById = new Map(view.nodes.map((n) => [n.id, n]));
  view.setNodeSelection(['alpha.md', 'src/app.py']);

  const { obsidian } = require('./helpers/obsidian.cjs');
  const menu = new obsidian.Menu();
  const snapshot = view.captureNodeActionTargets();
  Object.getPrototypeOf(view).addSelectionActionsToMenu.call(view, menu, snapshot, 0, 0);
  const linkItem = menu.items.find((i) => i.title === 'Link selected');
  assert.ok(linkItem);
  linkItem.callback();
  assert.deepEqual(plugin.data.custom_links, [{ source: 'alpha.md', target: 'src/app.py' }]);

  const menu2 = new obsidian.Menu();
  const snapshot2 = view.captureNodeActionTargets();
  Object.getPrototypeOf(view).addSelectionActionsToMenu.call(view, menu2, snapshot2, 0, 0);
  const unlinkItem = menu2.items.find((i) => i.title === 'Unlink selected');
  assert.ok(unlinkItem);
  unlinkItem.callback();
  assert.deepEqual(plugin.data.custom_links, []);

  view.refreshFromVault({ keepCamera: true });
  view.canvasEl = Object.assign(element(), {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
  });
  Object.getPrototypeOf(view).startLinkingFromNode.call(view, 'alpha.md');
  assert.equal(view.linkSourceNodeId, 'alpha.md');
  view.getNodeAtScreen = () => view.nodeById.get('src/app.py');
  Object.getPrototypeOf(view).onMouseDown.call(view, {
    button: 0,
    clientX: 40,
    clientY: 0,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(view.linkSourceNodeId, null);
  assert.deepEqual(plugin.data.custom_links, [{ source: 'alpha.md', target: 'src/app.py' }]);
});

test('classifyFileExtension buckets irregular suffixes into Other while preserving standard formats and ext:other queries', (t) => {
  const {
    OTHER_FILE_EXTENSION_KEY,
    classifyFileExtension,
    formatExtensionLabel,
    buildCopyName,
  } = require('../src/constants');
  const { nodeMatchesParsedGroup } = loadSource('render.js');
  assert.equal(classifyFileExtension(''), '');
  assert.equal(classifyFileExtension('md'), 'md');
  assert.equal(classifyFileExtension('7z'), '7z');
  assert.equal(classifyFileExtension('sqlite3'), 'sqlite3');
  assert.equal(classifyFileExtension('sha256'), 'sha256');
  assert.equal(classifyFileExtension('c++'), 'c++');
  assert.equal(classifyFileExtension('2026-01-29_111004'), OTHER_FILE_EXTENSION_KEY);
  assert.equal(classifyFileExtension('2026-01-29_150412'), OTHER_FILE_EXTENSION_KEY);
  assert.equal(classifyFileExtension('001'), OTHER_FILE_EXTENSION_KEY);
  assert.equal(formatExtensionLabel(''), 'No extension');
  assert.equal(formatExtensionLabel(OTHER_FILE_EXTENSION_KEY), 'Other');
  assert.equal(formatExtensionLabel('py'), '.py');

  const { plugin, app } = fixture(t);
  const vaultFiles = [
    { path: 'readme', basename: 'readme', extension: '' },
    { path: 'dump.2026-01-29_111004', basename: 'dump', extension: '2026-01-29_111004' },
    { path: 'snap.2026-01-29_150412', basename: 'snap', extension: '2026-01-29_150412' },
    { path: 'archive.7z', basename: 'archive', extension: '7z' },
    { path: 'db.sqlite3', basename: 'db', extension: 'sqlite3' },
    { path: 'notes.md', basename: 'notes', extension: 'md' },
  ];
  app.vault.getFiles = () => vaultFiles;
  app.vault.getMarkdownFiles = () => [vaultFiles[5]];
  app.vault.getAbstractFileByPath = (p) => vaultFiles.find((f) => f.path === p) || null;
  plugin.collectGraphData = Object.getPrototypeOf(plugin).collectGraphData.bind(plugin);
  plugin.getAllVaultFiles = Object.getPrototypeOf(plugin).getAllVaultFiles.bind(plugin);
  plugin.getFileExtensionInventory =
    Object.getPrototypeOf(plugin).getFileExtensionInventory.bind(plugin);
  plugin.buildNodeMetaByPath = Object.getPrototypeOf(plugin).buildNodeMetaByPath.bind(plugin);
  plugin.buildGroupSuggestionIndex =
    Object.getPrototypeOf(plugin).buildGroupSuggestionIndex.bind(plugin);
  plugin.getGroupValueSuggestions =
    Object.getPrototypeOf(plugin).getGroupValueSuggestions.bind(plugin);

  assert.deepEqual(plugin.getFileExtensionInventory(), [
    ['', 1],
    [OTHER_FILE_EXTENSION_KEY, 2],
    ['7z', 1],
    ['md', 1],
    ['sqlite3', 1],
  ]);

  const metaOther = plugin.buildNodeMetaByPath('dump.2026-01-29_111004', vaultFiles[1]);
  assert.equal(metaOther.fileType, OTHER_FILE_EXTENSION_KEY);
  assert.equal(
    nodeMatchesParsedGroup(metaOther, plugin.parseGroupQuery('ext:other'), null, []),
    true
  );
  assert.equal(
    nodeMatchesParsedGroup(
      metaOther,
      plugin.parseGroupQuery(`ext:${OTHER_FILE_EXTENSION_KEY}`),
      null,
      []
    ),
    true
  );
  assert.equal(
    nodeMatchesParsedGroup(metaOther, plugin.parseGroupQuery('ext:md'), null, []),
    false
  );
  assert.deepEqual(plugin.getGroupValueSuggestions('ext', ''), ['7z', 'md', 'other', 'sqlite3']);

  assert.equal(buildCopyName('Plan', ['Plan'], { maxLength: 300, fallback: 'List' }), 'Plan copy');
  assert.equal(
    buildCopyName('Plan copy', ['Plan', 'Plan copy'], { maxLength: 300, fallback: 'List' }),
    'Plan copy 2'
  );
  assert.equal(
    buildCopyName('work.json', ['work.json', 'work copy.json'], {
      maxLength: 180,
      fallback: 'layout',
      extensionSuffix: '.json',
    }),
    'work copy 2.json'
  );
});

test('Show orphans toggle shows and hides orphan repel sliders in Files tab', (t) => {
  const { view, plugin } = settingsPanelFixture(t, { settings: { hide_orphans: true } });
  t.mock.method(view, 'applyRefreshMode', () => {});
  t.mock.method(plugin, 'schedulePersist', () => {});

  assert.equal(view.orphanRepelControlsEl.hidden, true);
  assert.equal(view.orphanRepelControlsEl.style.display, 'none');

  const showOrphans = view.sideControls.get('hide_orphans');
  showOrphans.input.events.click();
  assert.equal(plugin.data.settings.hide_orphans, false);
  assert.equal(view.orphanRepelControlsEl.hidden, false);
  assert.equal(view.orphanRepelControlsEl.style.display, '');

  showOrphans.input.events.click();
  assert.equal(plugin.data.settings.hide_orphans, true);
  assert.equal(view.orphanRepelControlsEl.hidden, true);
  assert.equal(view.orphanRepelControlsEl.style.display, 'none');

  plugin.data.settings.hide_orphans = false;
  view.syncSidePanelControls();
  assert.equal(view.orphanRepelControlsEl.hidden, false);
  assert.equal(view.orphanRepelControlsEl.style.display, '');
});

test('unpositioned orphans spawn on an outer ring around linked nodes while preserving anchored coordinates', (t) => {
  // 1. Fresh mixed graph load: orphans spawn outside linked bounding radius and preserve node order.
  {
    const { view } = fixture(t);
    const linked = Array.from({ length: 10 }, (_, i) => ({ id: `l${i}.md`, label: `l${i}` }));
    const orphans = Array.from({ length: 12 }, (_, i) => ({ id: `o${i}.md`, label: `o${i}` }));
    const edges = [];
    for (let i = 1; i < linked.length; i += 1) {
      edges.push({ source: 'l0.md', target: linked[i].id });
    }
    const rawNodes = [orphans[0], ...linked, ...orphans.slice(1)];
    view.nodeById = new Map();
    view.nodes = [];
    view.syncGraphRuntimeState({ nodes: rawNodes, edges });

    assert.deepEqual(
      view.nodes.map((node) => node.id),
      rawNodes.map((node) => node.id),
      'preserves rawNodes order'
    );
    const linkedNodes = view.nodes.filter((n) => n.id.startsWith('l'));
    const xs = linkedNodes.map((n) => n.x).sort((a, b) => a - b);
    const ys = linkedNodes.map((n) => n.y).sort((a, b) => a - b);
    const med = (arr) =>
      arr.length % 2
        ? arr[arr.length >> 1]
        : (arr[(arr.length >> 1) - 1] + arr[arr.length >> 1]) / 2;
    const cx = med(xs);
    const cy = med(ys);
    const linkedMaxDist = Math.max(...linkedNodes.map((n) => Math.hypot(n.x - cx, n.y - cy)));
    for (const node of view.nodes.filter((n) => n.id.startsWith('o'))) {
      const dist = Math.hypot(node.x - cx, node.y - cy);
      assert(
        dist >= Math.max(220, linkedMaxDist + 140),
        `fresh orphan ${node.id} dist=${dist.toFixed(1)} outside linkedMaxDist=${linkedMaxDist.toFixed(1)}`
      );
    }
  }

  // 2. Enabling orphans on an already settled offset linked graph spawns them around the linked cloud, not camera.
  {
    const { view } = fixture(t);
    view.camera.x = 0;
    view.camera.y = 0;
    const oldLinked = Array.from({ length: 8 }, (_, i) => ({
      id: `l${i}.md`,
      label: `l${i}`,
      x: 1200 + Math.cos((i / 8) * Math.PI * 2) * 180,
      y: -800 + Math.sin((i / 8) * Math.PI * 2) * 180,
      vx: 0,
      vy: 0,
      degree: 1,
    }));
    view.nodeById = new Map(oldLinked.map((n) => [n.id, n]));
    view.nodes = oldLinked;
    const rawNodes = [
      ...oldLinked.map((n) => ({ id: n.id, label: n.label })),
      { id: 'new_orphan_a.md', label: 'new_orphan_a' },
      { id: 'new_orphan_b.md', label: 'new_orphan_b' },
      { id: 'self_loop_orphan.md', label: 'self_loop_orphan' },
      { id: 'dangling_edge_orphan.md', label: 'dangling_edge_orphan' },
    ];
    const edges = [
      ...oldLinked.slice(1).map((n) => ({ source: 'l0.md', target: n.id })),
      { source: 'self_loop_orphan.md', target: 'self_loop_orphan.md' },
      { source: 'dangling_edge_orphan.md', target: 'missing.md' },
    ];
    view.syncGraphRuntimeState({ nodes: rawNodes, edges });

    for (const id of [
      'new_orphan_a.md',
      'new_orphan_b.md',
      'self_loop_orphan.md',
      'dangling_edge_orphan.md',
    ]) {
      const node = view.nodeById.get(id);
      const distToLinked = Math.hypot(node.x - 1200, node.y - -800);
      assert(
        distToLinked > 180 + 140,
        `${id} should spawn outside offset linked cloud (dist=${distToLinked.toFixed(1)})`
      );
    }
  }

  // 3. Preserves pin, oldNode, saved_positions, and handles extreme outlier pin without blowing ring to 25000.
  {
    const { view, plugin } = fixture(t, {
      pins: { 'pinned_orphan.md': { x: 15, y: 25 }, 'outlier_linked.md': { x: 25000, y: 0 } },
      saved_positions: { 'saved_orphan.md': { x: 35, y: 45 } },
    });
    const oldNodes = Array.from({ length: 40 }, (_, i) => {
      const ang = (i / 40) * Math.PI * 2;
      const r = (i % 5) * 50 + 30;
      return {
        id: `c${i}.md`,
        label: `c${i}`,
        x: Math.cos(ang) * r,
        y: Math.sin(ang) * r,
        vx: 0,
        vy: 0,
        degree: 1,
      };
    });
    oldNodes.push({
      id: 'existing_orphan.md',
      label: 'existing_orphan',
      x: 55,
      y: 65,
      vx: 0,
      vy: 0,
      degree: 0,
    });
    view.nodeById = new Map(oldNodes.map((n) => [n.id, n]));
    const rawNodes = [
      ...oldNodes.map((n) => ({ id: n.id, label: n.label })),
      { id: 'outlier_linked.md', label: 'outlier_linked' },
      { id: 'pinned_orphan.md', label: 'pinned_orphan' },
      { id: 'saved_orphan.md', label: 'saved_orphan' },
      { id: 'fresh_orphan.md', label: 'fresh_orphan' },
    ];
    const edges = [
      ...Array.from({ length: 39 }, (_, i) => ({ source: 'c0.md', target: `c${i + 1}.md` })),
      { source: 'c0.md', target: 'outlier_linked.md' },
    ];
    plugin.data.settings.hide_orphans = false;
    view.syncGraphRuntimeState({ nodes: rawNodes, edges });

    assert.deepEqual(
      { x: view.nodeById.get('pinned_orphan.md').x, y: view.nodeById.get('pinned_orphan.md').y },
      { x: 15, y: 25 }
    );
    assert.deepEqual(
      { x: view.nodeById.get('saved_orphan.md').x, y: view.nodeById.get('saved_orphan.md').y },
      { x: 35, y: 45 }
    );
    assert.deepEqual(
      {
        x: view.nodeById.get('existing_orphan.md').x,
        y: view.nodeById.get('existing_orphan.md').y,
      },
      { x: 55, y: 65 }
    );
    const freshDist = Math.hypot(
      view.nodeById.get('fresh_orphan.md').x,
      view.nodeById.get('fresh_orphan.md').y
    );
    assert(freshDist >= 350 && freshDist < 1200, `outlier-resistant ring dist=${freshDist}`);
  }

  // 4. Edge cases: 0 linked nodes, 2 close linked nodes, and direct createRuntimeNode without options.
  {
    const { view } = fixture(t);
    view.nodeById = new Map();
    view.syncGraphRuntimeState({
      nodes: [
        { id: 'solo0.md', label: 'solo0' },
        { id: 'solo1.md', label: 'solo1' },
      ],
      edges: [],
    });
    for (const node of view.nodes) {
      assert(Number.isFinite(node.x) && Number.isFinite(node.y), 'all-orphan finite spawn');
    }

    view.nodeById = new Map([
      ['p0.md', { id: 'p0.md', label: 'p0', x: 100, y: 0, vx: 0, vy: 0, degree: 1 }],
      ['p1.md', { id: 'p1.md', label: 'p1', x: 110, y: 0, vx: 0, vy: 0, degree: 1 }],
    ]);
    view.syncGraphRuntimeState({
      nodes: [
        { id: 'p0.md', label: 'p0' },
        { id: 'p1.md', label: 'p1' },
        { id: 'tiny_orphan.md', label: 'tiny_orphan' },
      ],
      edges: [{ source: 'p0.md', target: 'p1.md' }],
    });
    const tinyDist = Math.hypot(
      view.nodeById.get('tiny_orphan.md').x - 105,
      view.nodeById.get('tiny_orphan.md').y
    );
    assert(tinyDist >= 220, `2-node floor keeps orphan >= 220px away (${tinyDist.toFixed(1)})`);

    const directNode = view.createRuntimeNode({ id: 'direct.md', label: 'direct' }, undefined, 0);
    assert(Number.isFinite(directNode.x) && Number.isFinite(directNode.y));
  }
});

test('toggling Show orphans on respawns unpinned orphans on the outer ring and wakes physics while forceSavedPositions restores saved positions', (t) => {
  const { app, plugin, view } = fixture(t, {
    hide_orphans: undefined,
    pins: { 'pinned_orphan.md': { x: 18, y: 24, mode: 'exact' } },
    saved_positions: {
      'l0.md': { x: 400, y: -300 },
      'l1.md': { x: 520, y: -300 },
      'unpinned_orphan.md': { x: 0, y: 0 },
      'pinned_orphan.md': { x: 0, y: 0 },
    },
    settings: { hide_orphans: true, layout_autosave: false },
  });
  const allFiles = ['l0.md', 'l1.md', 'unpinned_orphan.md', 'pinned_orphan.md'].map((path) => ({
    path,
    basename: path.replace('.md', ''),
    extension: 'md',
  }));
  app.vault.getFiles = () => allFiles;
  app.vault.getMarkdownFiles = () => allFiles;
  app.vault.getAbstractFileByPath = (path) => allFiles.find((f) => f.path === path) || null;
  app.metadataCache.getFileCache = () => ({});
  app.metadataCache.resolvedLinks = { 'l0.md': { 'l1.md': 1 } };
  plugin.collectGraphData = Object.getPrototypeOf(plugin).collectGraphData.bind(plugin);

  view.refreshFromVault({ keepCamera: true, forceSavedPositions: true, skipLayoutKick: true });
  assert.equal(view.nodes.length, 2, 'only linked nodes loaded initially while orphans hidden');
  assert.equal(view.layoutPaused, true);

  plugin.data.settings.hide_orphans = false;
  view.refreshFromVault({ keepCamera: true, passive: true });
  assert.equal(view.layoutPaused, false, 'revealing orphans wakes physics');

  const unpinned = view.nodeById.get('unpinned_orphan.md');
  const pinned = view.nodeById.get('pinned_orphan.md');
  assert.deepEqual({ x: pinned.x, y: pinned.y }, { x: 18, y: 24 }, 'pinned orphan keeps pin');
  const distFromLinkedMid = Math.hypot(unpinned.x - 460, unpinned.y - -300);
  assert(
    distFromLinkedMid >= 200,
    `revealed orphan ignores stale saved position (0,0) and spawns outside linked graph (dist=${distFromLinkedMid.toFixed(1)})`
  );

  // Explicit layout load restores exact saved orphan position.
  view.refreshFromVault({ keepCamera: true, forceSavedPositions: true, skipLayoutKick: true });
  const restored = view.nodeById.get('unpinned_orphan.md');
  assert.deepEqual({ x: restored.x, y: restored.y }, { x: 0, y: 0 });
});
