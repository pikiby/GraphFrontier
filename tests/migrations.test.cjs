const assert = require('node:assert/strict');
const test = require('node:test');
const { fixture, loadSource } = require('./helpers/obsidian.cjs');

const { migrateDataObject, compareSemver, LATEST_MIGRATION_VERSION } = loadSource('migrations.js');

test('compareSemver orders versions accurately and treats invalid versions as 0.0.0', () => {
  assert.equal(compareSemver(undefined, '0.9.0'), -1);
  assert.equal(compareSemver('0.9.7', '0.9.8'), -1);
  assert.equal(compareSemver('0.9.8', '0.9.8'), 0);
  assert.equal(compareSemver('0.10.0', '0.9.8'), 1);
});

test('migrates legacy Markdown-only layout (hide_attachments: true) to unified 0.9.8 model', () => {
  const legacy = {
    settings: {
      hide_attachments: true,
      hide_orphans: true,
      attachment_size_multiplier: 1,
      attachments_on_orbits: true,
      orbit_distance_multiplier: 0.5,
      link_distance: 30,
    },
    view_state: { settings_tab: 'selection' },
  };
  const res = migrateDataObject(legacy, { manifestVersion: '0.9.7', devicePixelRatio: 1 });
  assert.equal(res.migrated, true);
  assert.equal(res.toVersion, LATEST_MIGRATION_VERSION);
  assert.deepEqual(res.data.settings.file_types, { mode: 'only', extensions: ['md'] });
  assert.deepEqual(res.data.settings.self_links, { mode: 'only', extensions: ['md'] });
  assert.deepEqual(res.data.settings.link_groups, []);
  assert.equal(res.data.settings.hide_orphans, true);
  assert.equal(res.data.view_state.settings_tab, 'files');
  for (const k of [
    'hide_attachments',
    'include_unlinked_attachments',
    'excluded_attachment_extensions',
    'attachment_node_color',
    'show_code_links',
    'excluded_code_link_extensions',
    'excluded_code_link_kinds',
    'orbit_distance',
    'orbit_distance_multiplier',
    'damping',
    'attachment_size_multiplier',
    'attachments_on_orbits',
  ]) {
    assert(!(k in res.data.settings), `${k} removed`);
  }
});

test('migrates legacy layout with attachments shown and code links off without enabling code links', () => {
  const legacy = {
    settings: {
      hide_attachments: false,
      include_unlinked_attachments: true,
      excluded_attachment_extensions: ['png'],
      show_code_links: false,
    },
  };
  const res = migrateDataObject(legacy, { manifestVersion: '0.9.7' });
  assert.equal(res.data.version, '0.9.8');
  assert.deepEqual(res.data.settings.file_types, { mode: 'except', extensions: ['png'] });
  assert.deepEqual(res.data.settings.self_links, { mode: 'only', extensions: ['md'] });
  assert.deepEqual(res.data.settings.link_groups, []);
  assert.equal(res.data.settings.hide_orphans, false);
});

test('migrates legacy polyglot layout with code-links on into self_links without cross-link groups', () => {
  const legacy = {
    render_model: 2,
    subgraph_coordinates: 'local-v1',
    settings: {
      hide_attachments: false,
      include_unlinked_attachments: true,
      hide_orphans: true,
      excluded_attachment_extensions: ['py', 'rs'],
      show_code_links: true,
      excluded_code_link_extensions: ['css', 'yaml'],
      excluded_code_link_kinds: ['symbols', 'tests'],
    },
  };
  const res = migrateDataObject(legacy, { manifestVersion: '0.9.7' });
  assert.equal(res.migrated, true);
  assert.equal(res.data.version, '0.9.8');
  assert(!('render_model' in res.data));
  assert(!('subgraph_coordinates' in res.data));
  assert.equal(res.data.settings.hide_orphans, false);
  assert.deepEqual(res.data.settings.file_types, { mode: 'except', extensions: ['py', 'rs'] });
  assert.deepEqual(res.data.settings.self_links, {
    mode: 'except',
    extensions: ['py', 'rs', 'css', 'yaml'],
  });
  assert.deepEqual(res.data.settings.link_groups, []);
});

test('upgrades intermediate 0.9.8 and 0.9.9 saves cleanly to final 0.9.8 without re-scaling visuals', () => {
  // 1) Intermediate 0.9.8 Markdown-only with legacy mode:'except' link_groups
  const mdOnly = migrateDataObject({
    version: '0.9.8',
    settings: {
      node_size_scale: 1.5,
      edge_width_scale: 0.7,
      file_types: { mode: 'only', extensions: ['md'] },
      link_groups: [{ mode: 'except', extensions: [] }],
    },
  });
  assert.equal(mdOnly.migrated, true);
  assert.equal(mdOnly.data.version, '0.9.8');
  assert.equal(mdOnly.data.settings.node_size_scale, 1.5);
  assert.equal(mdOnly.data.settings.edge_width_scale, 0.7);
  assert.deepEqual(mdOnly.data.settings.self_links, { mode: 'only', extensions: ['md'] });
  assert.deepEqual(mdOnly.data.settings.link_groups, []);

  // 2) Intermediate 0.9.8 with multi-extension mode:'only' groups -> explicit { extensions } cross-link groups
  const multiGroup = migrateDataObject({
    version: '0.9.8',
    settings: {
      file_types: { mode: 'except', extensions: ['py'] },
      link_groups: [
        { mode: 'except', extensions: ['css', 'yaml'] },
        { mode: 'only', extensions: ['md', 'css', 'yaml'] },
        { mode: 'only', extensions: ['go'] },
      ],
    },
  });
  assert.equal(multiGroup.migrated, true);
  assert.equal(multiGroup.data.version, '0.9.8');
  assert.deepEqual(multiGroup.data.settings.self_links, { mode: 'except', extensions: [] });
  assert.deepEqual(multiGroup.data.settings.link_groups, [{ extensions: ['md', 'css', 'yaml'] }]);

  // 3) Intermediate 0.9.9 save normalizes back to 0.9.8 cleanly without re-scaling visuals
  const from099 = migrateDataObject({
    version: '0.9.9',
    settings: {
      node_size_scale: 1.28,
      edge_width_scale: 0.5,
      file_types: { mode: 'except', extensions: [] },
      self_links: { mode: 'except', extensions: [] },
      link_groups: [{ mode: 'except', extensions: ['ts'] }],
    },
    saved_layout_settings: {
      node_size_scale: 1.28,
      edge_width_scale: 0.5,
      file_types: { mode: 'except', extensions: [] },
      self_links: { mode: 'except', extensions: [] },
      link_groups: [],
    },
  });
  assert.equal(from099.migrated, true);
  assert.equal(from099.data.version, '0.9.8');
  assert.equal(from099.data.settings.node_size_scale, 1.28);
  assert.equal(from099.data.settings.edge_width_scale, 0.5);
  assert.deepEqual(from099.data.settings.self_links, { mode: 'except', extensions: [] });
  assert.deepEqual(from099.data.settings.link_groups, []);
  assert.equal(migrateDataObject(from099.data).migrated, false);
});

test('migrateStoredFilesOnStartup rewrites outdated layout files once and skips corrupt JSON safely', async (t) => {
  const { plugin, files, putLayout, layoutPath } = fixture(t);
  putLayout(
    {
      settings: {
        hide_attachments: true,
        hide_orphans: true,
      },
    },
    'old-notes.json'
  );
  files.set(layoutPath('corrupt.json'), '{ broken json !!!');
  plugin.app.vault.adapter.list = async () => ({
    files: [layoutPath('old-notes.json'), layoutPath('corrupt.json')],
  });

  const firstReport = await plugin.migrateStoredFilesOnStartup({
    settings: { hide_attachments: true },
  });
  assert.equal(firstReport.skippedErrors.length, 1);
  assert.equal(firstReport.skippedErrors[0], 'corrupt.json');
  assert.equal(files.get(layoutPath('corrupt.json')), '{ broken json !!!');

  const rewritten = JSON.parse(files.get(layoutPath('old-notes.json')));
  assert.equal(rewritten.version, '0.9.8');
  assert(!('hide_attachments' in rewritten.settings));
  assert.deepEqual(rewritten.settings.file_types, { mode: 'only', extensions: ['md'] });
  assert.deepEqual(rewritten.settings.self_links, { mode: 'only', extensions: ['md'] });
  assert.deepEqual(rewritten.settings.link_groups, []);

  // Second startup run is idempotent (0 files migrated)
  const secondReport = await plugin.migrateStoredFilesOnStartup(plugin.data);
  assert.equal(secondReport.migratedFiles.length, 0);
  assert.equal(secondReport.unchangedFiles, 2);
});

test('migrates full 0.9.7 layout snapshot to 0.9.8 without altering visuals or subgraph coordinates', () => {
  const snapshot097 = {
    render_model: 2,
    subgraph_coordinates: 'local-v1',
    orbit_pins: {
      'leaf.md': { anchor_id: 'hub.md', radius: 68.75, angle: 0.5 },
    },
    saved_layout_orbit_pins: {
      'saved-leaf.md': { anchor_id: 'hub.md', radius: 22.3, angle: 1.1 },
    },
    subgraphs: [
      {
        id: 'sg:1',
        name: 'Cluster',
        x: 300,
        y: 400,
        members: ['inner.md'],
        origin: {
          x: 300,
          y: 400,
          orbit_pins: {
            'inner.md': { anchor_id: 'hub.md', radius: 55, angle: 2 },
          },
        },
      },
    ],
    saved_positions: { 'inner.md': { x: 12, y: -18 } },
    settings: {
      damping: 0.18,
      orbit_distance: 72,
      physics_steps_per_frame: 3,
      hide_attachments: true,
      attachment_node_color: '#ff00ff',
      node_size_scale: 1.4,
      edge_width_scale: 0.6,
    },
    saved_layout_settings: {
      damping: 0.25,
      orbit_distance: 35,
      physics_steps_per_frame: 3,
      hide_attachments: false,
    },
    saved_layout_sleep: {
      '': {
        version: 1,
        signature: JSON.stringify([[51, 265, 52, 46, 24, 0.18], [], [], null, [], []]),
        nodes: ['hub.md'],
      },
    },
    code_links: {
      version: 2,
      files: { 'a.py': { mtime: 1 } },
      edges: [{ source: 'a.py', target: 'b.py' }],
    },
  };

  const res = migrateDataObject(snapshot097, { manifestVersion: '0.9.8', devicePixelRatio: 2 });
  assert.equal(res.migrated, true);
  assert.equal(res.toVersion, '0.9.8');
  assert.equal(res.data.version, '0.9.8');
  assert(!('render_model' in res.data));
  assert(!('subgraph_coordinates' in res.data));

  assert.deepEqual(res.data.orbit_pins['leaf.md'], {
    anchor_id: 'hub.md',
    radius: 68.75,
    angle: 0.5,
    distance: 72,
  });
  assert.deepEqual(res.data.subgraphs[0].origin.orbit_pins['inner.md'], {
    anchor_id: 'hub.md',
    radius: 55,
    angle: 2,
    distance: 72,
  });
  assert.deepEqual(res.data.saved_layout_orbit_pins['saved-leaf.md'], {
    anchor_id: 'hub.md',
    radius: 22.3,
    angle: 1.1,
    distance: 35,
  });

  for (const key of ['damping', 'orbit_distance', 'hide_attachments', 'attachment_node_color']) {
    assert(!(key in res.data.settings), `settings.${key} removed`);
  }
  for (const key of ['damping', 'orbit_distance', 'hide_attachments']) {
    assert(!(key in res.data.saved_layout_settings), `saved_layout_settings.${key} removed`);
  }
  assert.equal(res.data.settings.physics_steps_per_frame, 1);
  assert.equal(res.data.saved_layout_settings.physics_steps_per_frame, 1);
  assert.equal(res.data.settings.node_size_scale, 1.4);
  assert.equal(res.data.settings.edge_width_scale, 0.6);
  assert.deepEqual(res.data.saved_positions['inner.md'], { x: 12, y: -18 });
  assert.deepEqual(res.data.saved_layout_sleep, {});
  assert.deepEqual(res.data.code_links, { version: 4, files: {}, edges: [] });

  assert.equal(migrateDataObject(res.data, { manifestVersion: '0.9.8' }).migrated, false);
});

test('migration resets any pre-0.9.8 physics_steps_per_frame to 1 while preserving intermediate 0.9.8/0.9.9 speeds', () => {
  for (const speed of [1, 2, 3, 4, 5, 99]) {
    const versioned = migrateDataObject({
      version: '0.9.7',
      settings: { physics_steps_per_frame: speed },
      saved_layout_settings: { physics_steps_per_frame: speed },
    });
    assert.equal(versioned.data.settings.physics_steps_per_frame, 1);
    assert.equal(versioned.data.saved_layout_settings.physics_steps_per_frame, 1);

    const unversioned = migrateDataObject({
      render_model: 2,
      settings: { physics_steps_per_frame: speed },
      saved_layout_settings: { physics_steps_per_frame: speed },
    });
    assert.equal(unversioned.data.settings.physics_steps_per_frame, 1);
    assert.equal(unversioned.data.saved_layout_settings.physics_steps_per_frame, 1);
  }

  for (const speed of [1, 2, 3, 4, 5]) {
    const intermediate098 = migrateDataObject({
      version: '0.9.8',
      settings: { physics_steps_per_frame: speed, damping: 0.18 },
    });
    assert.equal(intermediate098.migrated, true);
    assert.equal(intermediate098.data.settings.physics_steps_per_frame, speed);
    assert(!('damping' in intermediate098.data.settings));

    const dev099 = migrateDataObject({
      version: '0.9.9',
      settings: { physics_steps_per_frame: speed },
    });
    assert.equal(dev099.data.settings.physics_steps_per_frame, speed);
  }

  const clamped098 = migrateDataObject({
    version: '0.9.8',
    settings: { physics_steps_per_frame: 12, damping: 0.18 },
  });
  assert.equal(clamped098.data.settings.physics_steps_per_frame, 5);
});

test('intermediate 0.9.8 cleanup skips 0.9.0 and 0.9.4 steps without double-scaling or shifting subgraphs', () => {
  const intermediate = {
    version: '0.9.8',
    orbit_pins: { 'leaf.md': { anchor_id: 'hub.md', radius: 44, angle: 0 } },
    subgraphs: [{ id: 'sg:1', name: 'Local', x: 500, y: 200, members: ['m.md'] }],
    saved_positions: { 'm.md': { x: 15, y: 25 } },
    subgraph_cameras: { 'sg:1': { x: 10, y: 10, zoom: 1.5 } },
    settings: {
      node_size_scale: 1.5,
      edge_width_scale: 0.7,
      damping: 0.18,
      orbit_distance: 64,
      file_types: { mode: 'only', extensions: ['md'] },
      self_links: { mode: 'only', extensions: ['md'] },
      link_groups: [],
    },
    saved_layout_sleep: {
      '': {
        version: 1,
        signature: JSON.stringify([
          [51, 265, false, 5.2, 0.31, 52, 46, 24, 0.18],
          [],
          [],
          null,
          [],
          [],
        ]),
        nodes: ['hub.md'],
      },
    },
  };

  const res = migrateDataObject(intermediate, { devicePixelRatio: 2 });
  assert.equal(res.migrated, true);
  assert.deepEqual(res.appliedSteps, ['0.9.8']);
  assert.equal(res.data.settings.node_size_scale, 1.5);
  assert.equal(res.data.settings.edge_width_scale, 0.7);
  assert.deepEqual(res.data.saved_positions['m.md'], { x: 15, y: 25 });
  assert.deepEqual(res.data.subgraph_cameras, { 'sg:1': { x: 10, y: 10, zoom: 1.5 } });
  assert.equal(res.data.orbit_pins['leaf.md'].distance, 64);
  assert(!('damping' in res.data.settings));
  assert(!('orbit_distance' in res.data.settings));
  assert.deepEqual(res.data.saved_layout_sleep, {});
  assert.equal(migrateDataObject(res.data).migrated, false);
});

test('pre-0.9.0 orbit_distance_multiplier transfers resolved spacing onto orbit_pins before cleanup', () => {
  const pre090 = {
    orbit_pins: { 'leaf.md': { anchor_id: 'hub.md', radius: 15, angle: 0 } },
    settings: {
      orbit_distance_multiplier: 0.5,
      link_distance: 30,
      hide_attachments: true,
    },
  };
  const res = migrateDataObject(pre090, { devicePixelRatio: 1 });
  assert.equal(res.data.orbit_pins['leaf.md'].distance, 15);
  assert(!('orbit_distance' in res.data.settings));
  assert(!('orbit_distance_multiplier' in res.data.settings));
});

test('clean 0.9.8 save with current 8-key sleep signature is untouched and not re-migrated', () => {
  const valid098 = {
    version: '0.9.8',
    settings: {
      file_types: { mode: 'only', extensions: ['md'] },
      self_links: { mode: 'only', extensions: ['md'] },
      link_groups: [],
    },
    saved_layout_sleep: {
      '': {
        version: 1,
        signature: JSON.stringify([[51, 265, false, 5.2, 0.31, 52, 46, 24], [], [], null, [], []]),
        nodes: ['a.md'],
      },
    },
  };
  const res = migrateDataObject(valid098);
  assert.equal(res.migrated, false);
  assert.deepEqual(res.data.saved_layout_sleep, valid098.saved_layout_sleep);
});

test('migrates customized pre-0.9.0 physics per parameter without requiring all 5 defaults to match', () => {
  const customizedOld = {
    settings: {
      base_link_strength: 0.08,
      link_distance: 220,
      repel_strength: 1400, // customized from 2800
      center_strength: 0.015,
      damping: 0.5, // customized from 0.86
    },
    saved_layout_settings: {
      base_link_strength: 0.001,
      center_strength: 0.0001,
      repel_strength: 76,
    },
  };
  const res = migrateDataObject(customizedOld);
  assert.equal(res.data.settings.base_link_strength, 46);
  assert.equal(res.data.settings.link_distance, 24);
  assert.equal(res.data.settings.repel_strength, 26);
  assert.equal(res.data.settings.center_strength, 52);
  assert.equal(res.data.saved_layout_settings.base_link_strength, 40);
  assert.equal(res.data.saved_layout_settings.center_strength, 10);
  assert.equal(res.data.saved_layout_settings.repel_strength, 76);
});

test('reuses sibling anchor orbit distance on partial orbit maps while leaving unconfigured pins cleanly intact', () => {
  const res = migrateDataObject({
    orbit_pins: {
      'a1.md': { anchor_id: 'hubA.md', radius: 38.2, angle: 0 },
      'a2.md': { anchor_id: 'hubA.md', radius: 38.2, angle: 1.5, distance: 60 },
      'b1.md': { anchor_id: 'hubB.md', radius: 25.46, angle: 0 },
    },
    settings: {
      hide_attachments: true,
    },
  });
  assert.equal(res.data.orbit_pins['a1.md'].distance, 60);
  assert.equal(res.data.orbit_pins['a2.md'].distance, 60);
  assert.equal(res.data.orbit_pins['b1.md'].distance, undefined);
});

test('partial unversioned 0.9.7+ saves skip pre-0.9.4 visual rescaling and pre-0.9.0 subgraph shift', () => {
  const partialModern = {
    subgraphs: [{ id: 'sg:1', name: 'Local', x: 500, y: 200, members: ['m.md'] }],
    saved_positions: { 'm.md': { x: 15, y: 25 } },
    settings: {
      node_size_scale: 1.5,
      edge_width_scale: 0.7,
      node_border_width: 0.8,
      render_sharpness: 1.1,
      rotation_speed: -5,
      magnet_strength: 10,
      magnet_radius: 150,
    },
  };
  const res = migrateDataObject(partialModern, { devicePixelRatio: 2 });
  assert.equal(res.data.settings.node_size_scale, 1.5);
  assert.equal(res.data.settings.edge_width_scale, 0.7);
  assert.deepEqual(res.data.saved_positions['m.md'], { x: 15, y: 25 });
  for (const k of ['render_sharpness', 'rotation_speed', 'magnet_strength', 'magnet_radius']) {
    assert(!(k in res.data.settings), `${k} stripped`);
  }
});

test('partial file configs honor explicit hide_attachments:true and infer when omitted', () => {
  const omittedWithExcluded = migrateDataObject({
    settings: { excluded_attachment_extensions: ['png', 'pdf'] },
  });
  assert.deepEqual(omittedWithExcluded.data.settings.file_types, {
    mode: 'except',
    extensions: ['png', 'pdf'],
  });

  const explicitHiddenWithStaleExcluded = migrateDataObject({
    settings: {
      hide_attachments: true,
      include_unlinked_attachments: true,
      excluded_attachment_extensions: ['png', 'pdf'],
    },
  });
  assert.deepEqual(explicitHiddenWithStaleExcluded.data.settings.file_types, {
    mode: 'only',
    extensions: ['md'],
  });
});

test('pre-0.9.0 orbit_distance_multiplier scales against normalized link_distance and label_zoom_steps clamps to 40', () => {
  const res = migrateDataObject({
    orbit_pins: { 'leaf.md': { anchor_id: 'hub.md', radius: 12, angle: 0 } },
    settings: {
      link_distance: 220,
      orbit_distance_multiplier: 0.5,
      label_min_zoom: 1,
      hide_attachments: true,
    },
  });
  assert.equal(res.data.settings.link_distance, 24);
  assert.equal(res.data.orbit_pins['leaf.md'].distance, 12);
  assert.equal(res.data.settings.label_zoom_steps, 40);
});

test('migrating excluded extensions filters out md so Markdown notes and wikilinks stay enabled', () => {
  const res = migrateDataObject({
    render_model: 2,
    settings: {
      hide_attachments: false,
      excluded_attachment_extensions: ['png', 'md'],
      show_code_links: true,
      excluded_code_link_extensions: ['css', 'md'],
    },
  });
  assert.deepEqual(res.data.settings.file_types, { mode: 'except', extensions: ['png'] });
  assert.deepEqual(res.data.settings.self_links, { mode: 'except', extensions: ['png', 'css'] });

  const codeOff = migrateDataObject({
    render_model: 2,
    settings: {
      hide_attachments: false,
      excluded_attachment_extensions: ['png', 'md'],
      show_code_links: false,
    },
  });
  assert.deepEqual(codeOff.data.settings.file_types, { mode: 'except', extensions: ['png'] });
  assert.deepEqual(codeOff.data.settings.self_links, { mode: 'only', extensions: ['md'] });
});

test('unversioned 0.9.1..0.9.3 partial save preserves visuals via render-model-2 markers and resets speed to 1', () => {
  const res = migrateDataObject(
    {
      settings: {
        node_shape: 4,
        physics_steps_per_frame: 5,
        node_size_scale: 1.6,
        edge_width_scale: 0.8,
      },
    },
    { devicePixelRatio: 2 }
  );
  assert.equal(res.data.settings.node_size_scale, 1.6);
  assert.equal(res.data.settings.edge_width_scale, 0.8);
  assert.equal(res.data.settings.physics_steps_per_frame, 1);
});
