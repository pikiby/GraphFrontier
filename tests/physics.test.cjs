const assert = require('node:assert/strict');
const test = require('node:test');
const { DEFAULT_DATA } = require('../src/constants');
const {
  kickLayoutSearch,
  stepSimulation,
  stepDisplayMask,
  wakeOnPhysicsVisibilityChange,
  resetPhysicsVisibilityBaseline,
  getPhysicsParameters,
  getOrbitRadiusForAnchor,
  recomputeOrbitRadii,
  captureLayoutSleep,
  restoreLayoutSleep,
} = require('../src/physics');

const TEST_SPEED_BASE = [null, 0.3, 0.6, 1.0, 1.0, 1.0];
const TEST_MASK_SPRING = [null, 0.72, 0.88, 1.0, 1.0, 1.0];

function invertFirstStepAccel(vx, vy, params, speed = params.stepsPerFrame || 1) {
  const sp = Math.hypot(vx, vy);
  if (sp === 0) return [0, 0];
  const baseScale = TEST_SPEED_BASE[speed] || 1.0;
  const effMaskGain = params.maskGain * (TEST_MASK_SPRING[speed] || 1.0);
  const localCap = params.maxDiscreteStep * baseScale;
  const physDisp = sp / effMaskGain;
  const rawDisp = (physDisp * localCap) / Math.max(1e-12, localCap - physDisp);
  const accelMag = rawDisp / (params.stepGain * baseScale);
  return [(vx / sp) * accelMag, (vy / sp) * accelMag];
}

for (const scenario of ['mixed', 'filtered', 'drag', 'sparse']) {
  test(`unified physics keeps finite deterministic trajectories and constraint invariants (${scenario})`, (t) => {
    const makeState = () => {
      let seed = 3127;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      const nodes = Array.from({ length: 64 }, (_, i) => ({
        id: `node-${i}`,
        x: (random() - 0.5) * 700,
        y: (random() - 0.5) * 700,
        vx: (random() - 0.5) * 0.2,
        vy: (random() - 0.5) * 0.2,
      }));
      nodes[5].x = nodes[6].x;
      nodes[5].y = nodes[6].y;
      if (scenario === 'sparse') {
        nodes[0].x = -1e12;
        nodes[63].y = 1e12;
      }
      const connected = nodes.filter((_, i) => i % 7 !== 0);
      const edges = connected.flatMap((node, i) => [
        { source: node.id, target: connected[(i + 1) % connected.length].id },
        { source: node.id, target: connected[(i + 7) % connected.length].id },
      ]);
      const pins = Object.fromEntries(
        nodes
          .filter((_, i) => i % 11 === 0)
          .map((node, i) => [
            node.id,
            {
              x: node.x,
              y: node.y,
              mode: i % 2 ? 'grid' : 'exact',
            },
          ])
      );
      const orbitPins = {
        'node-7': { anchor_id: 'node-0', radius: 44, angle: 0.75 },
        'node-13': { anchor_id: 'node-1', radius: 80, angle: -0.8 },
      };
      const multipliers = { 'node-2': 4, 'node-4': 7 };
      const visibleIds =
        scenario === 'filtered'
          ? new Set(nodes.filter((_, i) => i % 3).map((node) => node.id))
          : null;
      return { nodes, edges, pins, orbitPins, multipliers, visibleIds };
    };

    const run = (state) => {
      const { view } = fixture(t, {
        ...state,
        settings: {
          repel_strength: 1500,
          repel_radius: 200,
          base_link_strength: 46,
          center_strength: 52,
          layout_autosave: false,
        },
      });
      if (scenario === 'drag') {
        view.dragNodeId = 'node-1';
        view.dragSelectionOffsets = new Map([['node-2', {}]]);
      }
      for (let frame = 0; frame < 600; frame++) {
        if (frame === 300) state.multipliers['node-2'] = 9;
        if (frame === 450 && state.visibleIds) state.visibleIds.add('node-0');
        stepSimulation(view);
      }
      return { view, state };
    };

    const first = run(makeState());
    const second = run(makeState());
    for (let i = 0; i < first.view.nodes.length; i++) {
      const a = first.view.nodes[i];
      const b = second.view.nodes[i];
      assert(Number.isFinite(a.x) && Number.isFinite(a.y), `${scenario} node-${i} finite`);
      assert(Number.isFinite(a.vx) && Number.isFinite(a.vy), `${scenario} node-${i} vel finite`);
      assert.deepEqual([a.x, a.y, a.vx, a.vy], [b.x, b.y, b.vx, b.vy]);
    }
    for (const [id, pin] of Object.entries(first.state.pins)) {
      if (scenario === 'drag' && ['node-1', 'node-2'].includes(id)) continue;
      if (first.state.visibleIds && !first.state.visibleIds.has(id)) continue;
      const n = first.view.nodeById.get(id);
      assert(Math.hypot(n.x - pin.x, n.y - pin.y) < 1e-8, `${id} stayed pinned`);
      assert.equal(n.vx, 0);
      assert.equal(n.vy, 0);
    }
    if (scenario === 'drag') {
      assert.equal(first.view.nodeById.get('node-1').vx, 0);
      assert.equal(first.view.nodeById.get('node-2').vx, 0);
    }
  });
}

test('potential field has zero single-particle self-force and conservative closed-loop work around square corners', (t) => {
  // 1. Single particle across 25 sub-cell positions moves 0.
  for (let k = 0; k < 25; k++) {
    const { view } = fixture(t, {
      nodes: [
        { id: 'solo', x: (k * 13.37) % 190, y: (k * 29.41) % 190 },
        { id: 'far-pin', x: 5000, y: 5000 },
      ],
      pins: { 'far-pin': { x: 5000, y: 5000 } },
      settings: { repel_strength: 1500, repel_radius: 400, layout_autosave: false },
    });
    stepSimulation(view);
    const solo = view.nodeById.get('solo');
    assert.equal(solo.vx, 0);
    assert.equal(solo.vy, 0);
  }

  // 2. Closed-loop work around a grid cell intersection in the active mesh regime.
  const nodes = [
    { id: 'probe', x: 0, y: 0 },
    { id: 'neighbor', x: -110, y: 20 },
    { id: 'b0', x: -2000, y: -2000 },
    { id: 'b1', x: 2000, y: 2000 },
  ];
  const edges = [
    { source: 'probe', target: 'b0' },
    { source: 'neighbor', target: 'b1' },
  ];
  const pins = {
    neighbor: { x: -110, y: 20, mode: 'exact' },
    b0: { x: -2000, y: -2000, mode: 'exact' },
    b1: { x: 2000, y: 2000, mode: 'exact' },
  };
  const { view } = fixture(t, {
    nodes,
    edges,
    pins,
    settings: {
      repel_strength: 1500,
      repel_radius: 600,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  const params = getPhysicsParameters(view.plugin);
  const steps = 120;
  const cx = 42;
  const cy = 42;
  const r = 24;
  let work = 0;
  let absWork = 0;
  const probe = view.nodeById.get('probe');
  for (let k = 0; k < steps; k++) {
    const a0 = (k / steps) * Math.PI * 2;
    const a1 = ((k + 1) / steps) * Math.PI * 2;
    const am = (a0 + a1) * 0.5;
    probe.x = cx + Math.cos(am) * r;
    probe.y = cy + Math.sin(am) * r;
    probe.vx = 0;
    probe.vy = 0;
    view.layoutPaused = false;
    stepSimulation(view);
    const [fx, fy] = invertFirstStepAccel(probe.vx, probe.vy, params, 3);
    const dx = r * (Math.cos(a1) - Math.cos(a0));
    const dy = r * (Math.sin(a1) - Math.sin(a0));
    work += fx * dx + fy * dy;
    absWork += Math.hypot(fx, fy) * Math.hypot(dx, dy);
  }
  assert(absWork > 0, 'loop spans non-zero mesh force field');
  assert(
    Math.abs(work) / absWork < 1e-4,
    `expected conservative near-zero curl work, got ${Math.abs(work) / absWork}`
  );
});

test('radial repulsion transitions smoothly across shortR and decays continuously to 0 past repel_radius', (t) => {
  const sampleForce = (dist) => {
    const { view } = fixture(t, {
      nodes: [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: dist, y: 0 },
        { id: 'c0', x: -1500, y: -1500 },
        { id: 'c1', x: 1500, y: 1500 },
      ],
      edges: [
        { source: 'a', target: 'c0' },
        { source: 'b', target: 'c1' },
      ],
      pins: {
        c0: { x: -1500, y: -1500, mode: 'exact' },
        c1: { x: 1500, y: 1500, mode: 'exact' },
      },
      settings: { repel_strength: 2500, repel_radius: 300, layout_autosave: false },
    });
    stepSimulation(view);
    return Math.abs(view.nodeById.get('a').vx);
  };
  let prev = sampleForce(100);
  let maxRelJump = 0;
  for (let d = 104; d <= 360; d += 4) {
    const cur = sampleForce(d);
    assert(cur <= prev + 1e-6, `monotone decay at d=${d} (prev=${prev}, cur=${cur})`);
    if (prev > 0.08 && cur > 0) {
      maxRelJump = Math.max(maxRelJump, (prev - cur) / prev);
    }
    prev = cur;
  }
  assert(maxRelJump < 0.25, `no step cliff across cutoffs (maxRelJump=${maxRelJump})`);
  assert(sampleForce(300) < 0.03, 'repulsion nearly vanished by repel_radius');
  assert.equal(sampleForce(360), 0, 'repulsion reaches 0 past stencil support');
});

test('dense 420-node linked cluster and 360 grid-square pins settle completely without boundary vortex', (t) => {
  // 1. Dense 420-node linked cluster pulled to (70, 70) at damping=0.02 + 1000 outer nodes
  {
    let seed = 1337;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nodes = [];
    const edges = [];
    const pins = {};
    for (let i = 0; i < 420; i++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * 90;
      nodes.push({ id: `c${i}`, x: 70 + Math.cos(a) * r, y: 70 + Math.sin(a) * r });
    }
    for (let i = 0; i < 420; i += 2) {
      edges.push({ source: `c${i}`, target: `c${i + 1}` });
      edges.push({ source: `c${i}`, target: `c${(i + 7) % 420}` });
    }
    for (let i = 0; i < 1000; i++) {
      const a = i * 2.399963229728653;
      const r = 900 + ((i * 53) % 700);
      const id = `bg${i}`;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      nodes.push({ id, x, y });
      pins[id] = { x, y, mode: 'exact' };
    }
    const { view } = fixture(t, {
      nodes,
      edges,
      pins,
      settings: {
        repel_strength: 60,
        repel_radius: 400,
        base_link_strength: 16,
        link_distance: 25,
        center_strength: 1,
        physics_steps_per_frame: 5,
        layout_autosave: false,
      },
    });
    for (let step = 0; step < 3000 && !view.layoutPaused; step++) stepSimulation(view);
    assert.equal(view.layoutPaused, true, '420-node dense cluster settles to pause');
  }

  // 2. 360 pinned nodes arranged in 4 grid-square blocks + 900 linked + 300 orphans
  {
    let seed = 99;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nodes = [];
    const edges = [];
    const pins = {};
    for (const [bx, by] of [
      [-350, -350],
      [350, -350],
      [-350, 350],
      [350, 350],
    ]) {
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 10; c++) {
          const id = `p_${bx}_${by}_${r}_${c}`;
          const x = bx + (c - 4.5) * 32;
          const y = by + (r - 4) * 32;
          nodes.push({ id, x, y });
          pins[id] = { x, y, mode: 'grid' };
        }
      }
    }
    for (let i = 0; i < 900; i++) {
      const id = `m${i}`;
      nodes.push({ id, x: (rand() - 0.5) * 900, y: (rand() - 0.5) * 900 });
      const targetIdx = Math.floor(rand() * nodes.length);
      if (targetIdx < nodes.length - 1) edges.push({ source: id, target: nodes[targetIdx].id });
    }
    for (let i = 0; i < 300; i++) {
      nodes.push({ id: `o${i}`, x: (rand() - 0.5) * 900, y: (rand() - 0.5) * 900 });
    }
    const { view } = fixture(t, {
      nodes,
      edges,
      pins,
      settings: {
        repel_strength: 116,
        repel_radius: 535,
        base_link_strength: 2,
        link_distance: 8,
        center_strength: 1,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    const prevDx = new Float64Array(view.nodes.length);
    const prevDy = new Float64Array(view.nodes.length);
    let rev = 0;
    for (let step = 0; step < 350 && !view.layoutPaused; step++) {
      const px = step >= 310 ? view.nodes.map((n) => n.x) : null;
      const py = step >= 310 ? view.nodes.map((n) => n.y) : null;
      stepSimulation(view);
      if (step >= 310) {
        for (let i = 0; i < view.nodes.length; i++) {
          const n = view.nodes[i];
          const dx = n.x - px[i];
          const dy = n.y - py[i];
          const sp = Math.hypot(dx, dy);
          if (step > 310 && sp > 0.3 && dx * prevDx[i] + dy * prevDy[i] < -0.1) rev += 1;
          prevDx[i] = dx;
          prevDy[i] = dy;
        }
      }
    }
    for (const n of view.nodes) {
      assert(Number.isFinite(n.x) && Number.isFinite(n.y), `${n.id} finite coords`);
      assert(Number.isFinite(n.vx) && Number.isFinite(n.vy), `${n.id} finite velocity`);
      if (pins[n.id]) {
        assert.equal(n.x, pins[n.id].x);
        assert.equal(n.y, pins[n.id].y);
        assert.equal(n.vx, 0);
        assert.equal(n.vy, 0);
      }
    }
    assert(rev / 39 < 5, `expected zero boundary vortex (<5 reversals/step, got ${rev / 39})`);
  }
});

test('multipliers are read once per linked node per frame and refreshed next frame', (t) => {
  const nodes = Array.from({ length: 7 }, (_, i) => ({ id: String(i), x: i * 55, y: i * 17 }));
  const edges = nodes.slice(1).map((node) => ({ source: '0', target: node.id }));
  const multipliers = { 0: 3 };
  const f = fixture(t, {
    nodes,
    edges,
    multipliers,
    settings: { base_link_strength: 46, layout_autosave: false },
  });
  const read = t.mock.method(f.view.plugin, 'getNodeMultiplier');
  f.frames(1);
  assert.equal(read.mock.callCount(), 7);
  assert.equal(read.mock.calls[0].result, 3);
  multipliers[0] = 8;
  f.frames(1);
  assert.equal(read.mock.callCount(), 14);
  assert.equal(read.mock.calls[7].result, 8);
});

test('group multiplier context shares leaves only within a frame and respects later groups/leaves', (t) => {
  const { fixture: viewFixture } = require('./helpers/obsidian.cjs');
  const { view, plugin, app, graph } = viewFixture(t);
  graph.nodes = ['a.md', 'b.md', 'c.md'].map((id) => ({
    id,
    label: id,
    meta: { path: id, fileName: id, tags: [], properties: new Map() },
  }));
  graph.edges = [
    { source: 'a.md', target: 'b.md' },
    { source: 'b.md', target: 'c.md' },
    { source: 'a.md', target: 'c.md' },
  ];
  plugin.data.groups = [
    { id: 'g', query: 'name:.md', enabled: true, settings: { strong_pull: true } },
  ];
  plugin.data.settings.strong_pull_multiplier = 7;
  view.refreshFromVault({ keepCamera: true });
  let leaves = [{ view }];
  const lookup = t.mock.method(app.workspace, 'getLeavesOfType', () => leaves);
  const multiplier = t.mock.method(plugin, 'getNodeMultiplier');
  for (const [present, strongPull, expected] of [
    [true, true, 7],
    [false, true, 1],
    [true, true, 7],
    [true, false, 1],
  ]) {
    leaves = present ? [{ view }] : [];
    plugin.data.groups = [{ ...plugin.data.groups[0], settings: { strong_pull: strongPull } }];
    lookup.mock.resetCalls();
    view.stepSimulation();
    assert.equal(lookup.mock.callCount(), 1);
    assert.equal(multiplier.mock.callCount(), 3);
    assert(multiplier.mock.calls.every((call) => call.result === expected));
    lookup.mock.resetCalls();
    multiplier.mock.resetCalls();
  }
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const flushSaves = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, options = {}) {
  let now = 10000;
  t.mock.method(Date, 'now', () => now);
  const settings = {
    ...DEFAULT_DATA.settings,
    repel_strength: 0,
    center_strength: 0,
    base_link_strength: 0,
    layout_autosave: true,
    ...options.settings,
  };
  const nodes = (options.nodes || [{ id: 'a' }]).map((node) => ({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    degree: (options.edges || []).filter(
      (edge) => edge.source === node.id || edge.target === node.id
    ).length,
    ...node,
  }));
  const pins = options.pins || {};
  const edges = options.edges || [];
  const neighborsById = new Map(nodes.map((node) => [node.id, new Set()]));
  for (const edge of edges) {
    neighborsById.get(edge.source)?.add(edge.target);
    neighborsById.get(edge.target)?.add(edge.source);
  }
  const calls = [];
  const view = {
    nodes,
    edges,
    nodeById: new Map(nodes.map((node) => [node.id, node])),
    neighborsById,
    layoutCenter: { x: 0, y: 0 },
    layoutKickAtMs: now,
    layoutStillFrames: 0,
    layoutAutosaveDirty: options.dirty ?? true,
    layoutPaused: options.paused ?? false,
    dragNodeId: null,
    dragSelectionOffsets: null,
    searchFilled: false,
    plugin: {
      getSettings: () => settings,
      getPin: (id) => pins[id] || null,
      getOrbitPin: (id) => options.orbitPins?.[id] || null,
      getNodeMultiplier: (id) => options.multipliers?.[id] || 1,
      clampNumber: (value, min, max, fallback) =>
        Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Number(value))) : fallback,
    },
    getFilterVisibleNodeIds: () => options.visibleIds ?? null,
    isSearchFilled() {
      return this.searchFilled;
    },
    async saveCurrentLayout(saveOptions) {
      const kickedAt = this.layoutKickAtMs;
      const snapshot = {
        options: saveOptions,
        positions: this.nodes.map(({ id, x, y }) => ({ id, x, y })),
      };
      calls.push(snapshot);
      const saved = options.persist ? await options.persist(snapshot, calls.length) : true;
      // Model the view contract without importing Obsidian or its persistence implementation.
      const unchanged =
        kickedAt === this.layoutKickAtMs &&
        JSON.stringify(snapshot.positions) ===
          JSON.stringify(this.nodes.map(({ id, x, y }) => ({ id, x, y })));
      if (saved && unchanged) {
        this.layoutAutosaveDirty = false;
        this.layoutStillFrames = 0;
      }
      return saved;
    },
  };
  return {
    view,
    settings,
    pins,
    calls,
    advance(ms) {
      now += ms;
    },
    frames(count = 1, interval = 16) {
      for (let frame = 0; frame < count; frame += 1) {
        now += interval;
        stepSimulation(view);
      }
    },
  };
}

test('visibility preserves survivor hysteresis, wakes returning nodes, and keeps manual kicks global', (t) => {
  const f = fixture(t, {
    nodes: [
      { id: 'survivor', x: 0, y: 0 },
      { id: 'returning', x: 0, y: 0 },
      { id: 'pinS', x: 0, y: -10000 },
      { id: 'pinR', x: 0, y: 10000 },
    ],
    edges: [
      { source: 'survivor', target: 'pinS' },
      { source: 'returning', target: 'pinR' },
    ],
    pins: {
      pinS: { x: 0, y: -10000, mode: 'exact' },
      pinR: { x: 0, y: 10000, mode: 'exact' },
    },
    settings: {
      repel_strength: 0,
      base_link_strength: 0,
      center_strength: 100,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  f.frames(8);
  assert.equal(f.view.layoutPaused, true);
  resetPhysicsVisibilityBaseline(f.view);
  // Linked nodes with center_strength=100 at x=10 have net pull 10 * 0.0025 = 0.025
  // (strictly between settle 0.015 and wake 0.03).
  f.view.nodeById.get('survivor').x = 10;
  f.view.nodeById.get('returning').x = 10;
  let visible = new Set(['survivor', 'pinS', 'pinR']);
  f.view.getPhysicsVisibleNodeIds = () => visible;
  f.view.layoutEditVersion = 10;
  f.view.pendingLayoutSleepRestore = {};
  f.view.layoutStillFrames = 7;
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), true);
  assert.equal(f.view.layoutEditVersion, 11);
  assert.equal(f.view.pendingLayoutSleepRestore, null);
  assert.equal(f.view.layoutStillFrames, 0);
  assert.equal(f.view.layoutAutosaveDirty, true);
  assert.equal(captureLayoutSleep(f.view), null);
  f.frames();
  assert.equal(f.view.nodeById.get('survivor').x, 10, 'survivor keeps sleep threshold');
  visible.add('returning');
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), true, 'in-place addition detected');
  f.frames();
  assert(f.view.nodeById.get('returning').x < 10, 'returning node wakes below 0.03');
  assert.equal(f.view.nodeById.get('survivor').x, 10);
  visible = null;
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), false, 'Set(all) equals null');
  visible = new Set(['returning', 'survivor', 'pinS', 'pinR']);
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), false, 'null equals Set(all)');
  visible.delete('returning');
  visible.add('not-in-graph');
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), true, 'same-size replacement detected');
  kickLayoutSearch(f.view);
  f.frames();
  assert(f.view.nodeById.get('survivor').x < 10, 'manual kick clears all sleep');
});

test('exclude rebuilds sleeper forces and local degree/mass while distant sleepers stay still', (t) => {
  const f = fixture(t, {
    nodes: [
      { id: 'near' },
      { id: 'left', x: -100 },
      { id: 'right', x: 100 },
      { id: 'far', x: 20000 },
    ],
    edges: [
      { source: 'near', target: 'left' },
      { source: 'near', target: 'right' },
    ],
    pins: { left: { x: -100, y: 0 }, right: { x: 100, y: 0 } },
    settings: {
      repel_strength: 2500,
      repel_radius: 400,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  const deg2Control = fixture(t, {
    nodes: [{ id: 'near' }, { id: 'right', x: 100 }, { id: 'far', x: 20000 }],
    edges: [
      { source: 'near', target: 'right' },
      { source: 'near', target: 'far' },
    ],
    pins: { right: { x: 100, y: 0 } },
    settings: {
      repel_strength: 2500,
      repel_radius: 400,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  f.frames(8);
  assert.equal(f.view.layoutPaused, true);
  resetPhysicsVisibilityBaseline(f.view);
  f.view.getPhysicsVisibleNodeIds = () => new Set(['near', 'right', 'far']);
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), true);
  f.frames();
  deg2Control.frames();
  const near = f.view.nodeById.get('near');
  const nearDeg2 = deg2Control.view.nodeById.get('near');
  const params = getPhysicsParameters(f.view.plugin);
  const [axNear] = invertFirstStepAccel(near.vx, near.vy, params, 3);
  const [axDeg2] = invertFirstStepAccel(nearDeg2.vx, nearDeg2.vy, params, 3);
  assert(near.vx < 0, 'excluding left wakes near and repels it away from right');
  assert(
    Math.abs(axNear / axDeg2 - 1.25) < 1e-9,
    `degree 1 uses mass 1 rather than cached degree 2 mass 1.25 (got ${axNear / axDeg2})`
  );
  assert.equal(f.view.nodeById.get('far').x, 20000);
  assert.equal(f.view.nodeById.get('far').vx, 0);
  assert.equal(f.view.nodeById.get('right').x, 100);
  f.view.getPhysicsVisibleNodeIds = () => new Set(['near', 'far']);
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), true);
  for (let i = 0; i < 40 && !f.view.layoutPaused; i++) f.frames();
  assert.equal(f.view.layoutPaused, true, 'new orphan with no sources settles to pause cleanly');
  const frozenX = near.x;
  f.frames(5);
  assert.equal(near.x, frozenX, 'new orphan has no removed-source forces');
});

test('empty physics subset pauses, autosaves after eight quiet ticks, and wakes on return', async (t) => {
  const f = fixture(t, {
    settings: { repel_strength: 3, center_strength: 100, physics_steps_per_frame: 3 },
  });
  f.frames(8);
  await Promise.resolve();
  await Promise.resolve();
  f.calls.length = 0;
  f.advance(1001);
  resetPhysicsVisibilityBaseline(f.view);
  f.view.getPhysicsVisibleNodeIds = () => new Set();
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), true);
  f.frames();
  assert.equal(f.view.layoutPaused, true);
  assert.equal(f.view.nodeById.get('a').vx, 0);
  assert.equal(f.view.layoutStillFrames, 1);
  assert.equal(f.calls.length, 0);
  f.frames(7);
  assert.equal(f.calls.length, 1);
  f.frames(10);
  assert.equal(f.calls.length, 1);
  f.view.nodeById.get('a').x = 10;
  f.view.getPhysicsVisibleNodeIds = () => null;
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), true);
  assert.equal(f.view.layoutStillFrames, 0);
  f.frames();
  assert(f.view.nodeById.get('a').x < 10);
});

test('returning exact, grid and orbit pins retain constraints', (t) => {
  const f = fixture(t, {
    nodes: [
      { id: 'anchor', x: 100 },
      { id: 'grid', x: 200 },
      { id: 'orbit', x: 130 },
      { id: 'free' },
    ],
    pins: { anchor: { x: 100, y: 0 }, grid: { x: 200, y: 0, mode: 'grid' } },
    orbitPins: { orbit: { anchor_id: 'anchor', radius: 30, angle: 0 } },
    settings: { center_strength: 100, layout_autosave: false },
  });
  f.frames(8);
  resetPhysicsVisibilityBaseline(f.view);
  f.view.getPhysicsVisibleNodeIds = () => new Set(['free']);
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), true);
  f.frames();
  f.view.getPhysicsVisibleNodeIds = () => null;
  assert.equal(wakeOnPhysicsVisibilityChange(f.view), true);
  f.frames();
  for (const [id, x] of [
    ['anchor', 100],
    ['grid', 200],
    ['orbit', 130],
  ]) {
    const node = f.view.nodeById.get(id);
    assert.deepEqual([node.x, node.y, node.vx, node.vy], [x, 0, 0, 0]);
  }
});

function repulsionFixture(t, kinds, pinnedId = null, mode = 'exact') {
  const nodes = [
    { id: 'a', x: 0 },
    { id: 'b', x: 60 },
    { id: 'anchor', x: 10000 },
  ];
  const edges = [];
  const pins = { anchor: { x: 10000, y: 0, mode: 'exact' } };
  for (const [index, kind] of kinds.entries()) {
    if (kind === 'orphan') continue;
    const id = `support-${index}`;
    const x = 20000 + index * 1000;
    nodes.push({ id, x, meta: { isAttachment: kind === 'attachment-only' } });
    pins[id] = { x, y: 0, mode: 'exact' };
    edges.push({ source: nodes[index].id, target: id });
  }
  const orbitPins = {};
  if (pinnedId) {
    const node = nodes.find((item) => item.id === pinnedId);
    if (mode === 'orbit')
      orbitPins[pinnedId] = { anchor_id: 'anchor', radius: 10000 - node.x, angle: Math.PI };
    else pins[pinnedId] = { x: node.x, y: 0, mode };
  }
  return fixture(t, {
    nodes,
    edges,
    pins,
    orbitPins,
    settings: { repel_strength: 1500, repel_radius: 200, layout_autosave: false },
  });
}

for (const kinds of [
  ['regular', 'regular'],
  ['orphan', 'orphan'],
  ['attachment-only', 'attachment-only'],
  ['orphan', 'regular'],
  ['orphan', 'attachment-only'],
  ['attachment-only', 'regular'],
]) {
  for (const mode of ['exact', 'grid', 'orbit']) {
    for (const pinnedId of ['a', 'b']) {
      test(`${kinds.join('/')} repulsion is unchanged by ${mode} pinning ${pinnedId}`, (t) => {
        const baseline = repulsionFixture(t, kinds);
        const pinned = repulsionFixture(t, kinds, pinnedId, mode);
        const freeId = pinnedId === 'a' ? 'b' : 'a';
        const fixed = pinned.view.nodeById.get(pinnedId);
        const initialPosition = { x: fixed.x, y: fixed.y };
        baseline.frames();
        pinned.frames();
        const expected = baseline.view.nodeById.get(freeId);
        const actual = pinned.view.nodeById.get(freeId);
        assert.notEqual(expected.vx, 0, 'the baseline pair must repel');
        assert(
          Math.abs(actual.vx - expected.vx) < 1e-10,
          `pinning must not change force on the free node (got ${actual.vx} vs ${expected.vx})`
        );
        assert(
          Math.abs(actual.vy - expected.vy) < 1e-10,
          `pinning must not change Y force on the free node (got ${actual.vy} vs ${expected.vy})`
        );
        assert(Math.abs(fixed.x - initialPosition.x) < 1e-8);
        assert(Math.abs(fixed.y - initialPosition.y) < 1e-8);
        assert.equal(fixed.vx, 0);
        assert.equal(fixed.vy, 0);
      });
    }
  }
}

for (const mode of ['exact', 'grid', 'orbit']) {
  for (const pinnedId of ['a', 'b']) {
    test(`${mode} pinned ${pinnedId} keeps link attraction and strong pull`, (t) => {
      function simulate(multiplier) {
        const x = pinnedId === 'a' ? 0 : 120;
        const f = fixture(t, {
          nodes: [{ id: 'a' }, { id: 'b', x: 120 }, { id: 'anchor', x: 10000 }],
          edges: [{ source: 'a', target: 'b' }],
          pins: {
            anchor: { x: 10000, y: 0 },
            ...(mode === 'orbit' ? {} : { [pinnedId]: { x, y: 0, mode } }),
          },
          orbitPins:
            mode === 'orbit'
              ? { [pinnedId]: { anchor_id: 'anchor', radius: 10000 - x, angle: Math.PI } }
              : {},
          multipliers: { [pinnedId]: multiplier },
          settings: {
            base_link_strength: 10,
            link_distance: 20,
            physics_steps_per_frame: 3,
            layout_autosave: false,
          },
        });
        f.frames();
        const fixed = f.view.nodeById.get(pinnedId);
        assert(Math.abs(fixed.x - x) < 1e-8);
        assert(Math.abs(fixed.y) < 1e-8);
        assert.equal(fixed.vx, 0);
        const free = f.view.nodeById.get(pinnedId === 'a' ? 'b' : 'a');
        const params = getPhysicsParameters(f.view.plugin);
        const [ax] = invertFirstStepAccel(free.vx, free.vy, params, 3);
        return ax;
      }
      const normal = simulate(1);
      const strong = simulate(3);
      assert(pinnedId === 'a' ? normal < 0 : normal > 0);
      assert(Math.abs(strong - normal * 3) < 1e-8);
    });
  }
}

for (const mode of ['exact', 'grid']) {
  for (const sameParent of [true, false]) {
    test(`${mode} pinned attachments repel regardless of parent (${sameParent ? 'same' : 'different'} parent)`, (t) => {
      const f = fixture(t, {
        nodes: [
          { id: 'a', meta: { isAttachment: true } },
          { id: 'b', x: 60, meta: { isAttachment: true } },
          { id: 'parent-a', x: 10000 },
          { id: 'parent-b', x: 20000 },
        ],
        edges: [
          { source: 'a', target: 'parent-a' },
          { source: 'b', target: sameParent ? 'parent-a' : 'parent-b' },
        ],
        pins: {
          a: { x: 0, y: 0, mode },
          'parent-a': { x: 10000, y: 0 },
          'parent-b': { x: 20000, y: 0 },
        },
        settings: { repel_strength: 1500, repel_radius: 200, layout_autosave: false },
      });
      f.frames();
      assert.equal(f.view.nodeById.get('a').x, 0);
      const free = f.view.nodeById.get('b');
      assert(free.x > 60);
    });
  }
}

test('two grid pins stay fixed while an unrelated free node keeps physics running', (t) => {
  const f = fixture(t, {
    nodes: [{ id: 'a' }, { id: 'b', x: 60 }, { id: 'free', x: 90 }],
    edges: [{ source: 'a', target: 'b' }],
    pins: { a: { x: 0, y: 0, mode: 'grid' }, b: { x: 60, y: 0, mode: 'grid' } },
    multipliers: { a: 10 },
    settings: { repel_strength: 1500, base_link_strength: 100, layout_autosave: false },
  });
  f.frames(10);
  for (const [id, x] of [
    ['a', 0],
    ['b', 60],
  ]) {
    const node = f.view.nodeById.get(id);
    assert.deepEqual({ x: node.x, y: node.y, vx: node.vx, vy: node.vy }, { x, y: 0, vx: 0, vy: 0 });
  }
  assert(f.view.nodeById.get('free').x > 90);
});

test('a moved pinned node in an all-fixed graph saves after release and debounce', async (t) => {
  const f = fixture(t, {
    dirty: false,
    paused: true,
    nodes: [{ id: 'a', x: 10, y: 20 }],
    pins: { a: { x: 10, y: 20 } },
  });
  f.view.dragNodeId = 'a';
  f.view.nodes[0].x = 80;
  f.view.nodes[0].y = 90;
  f.frames(12);
  assert.equal(f.calls.length, 0);

  f.pins.a = { x: 80, y: 90 };
  f.view.dragNodeId = null;
  kickLayoutSearch(f.view);
  f.frames(1);
  assert.equal(f.view.layoutPaused, true);
  assert.equal(f.view.layoutAutosaveDirty, true);
  f.frames(6);
  assert.equal(f.calls.length, 0);
  f.frames(1);
  await flushSaves();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0], {
    options: { silent: true },
    positions: [{ id: 'a', x: 80, y: 90 }],
  });
  assert.equal(f.view.layoutAutosaveDirty, false);
  f.frames(200);
  assert.equal(f.calls.length, 1);
});

test('an all-fixed graph including an orbit pin can autosave without moving nodes', async (t) => {
  const f = fixture(t, {
    nodes: [{ id: 'a' }, { id: 'b', x: 20 }],
    pins: { a: { x: 0, y: 0 } },
    orbitPins: { b: { anchor_id: 'a', radius: 20, angle: 0 } },
  });
  f.frames(8);
  await flushSaves();
  assert.equal(f.view.layoutPaused, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.view.nodes[1].x, 20);
});

test('a settled movable graph saves once after eight still frames', async (t) => {
  const f = fixture(t);
  f.frames(7);
  assert.equal(f.calls.length, 0);
  f.frames(1);
  await flushSaves();
  assert.equal(f.calls.length, 1);
  assert.equal(f.view.layoutAutosaveDirty, false);
  f.frames(200);
  assert.equal(f.calls.length, 1);
});

test('forces keep moving nodes after three seconds, then equilibrium pauses and saves', async (t) => {
  const f = fixture(t, {
    nodes: [{ id: 'a', x: 100 }],
    settings: { repel_strength: 3, center_strength: 100, physics_steps_per_frame: 3 },
  });
  f.advance(3000);
  f.frames(1);
  const movingX = f.view.nodes[0].x;
  assert.notEqual(movingX, 100);
  assert.equal(f.view.layoutPaused, false);
  assert.equal(f.view.layoutStillFrames, 0);
  assert.equal(f.calls.length, 0);
  f.frames(3000);
  await flushSaves();
  assert.equal(f.view.layoutPaused, true);
  assert.equal(f.calls.length, 1);
  assert(Math.abs(f.view.nodes[0].x) < Math.abs(movingX));
  const settledX = f.view.nodes[0].x;
  f.frames(100);
  assert.equal(f.view.nodes[0].x, settledX);
});

test('eight quiet frames pause the simulation and finish the autosave debounce', async (t) => {
  const f = fixture(t);
  f.advance(3000);
  f.frames(7);
  assert.equal(f.view.layoutPaused, false);
  assert.equal(f.calls.length, 0);
  f.frames(1);
  await flushSaves();
  assert.equal(f.calls.length, 1);
});

for (const paused of [false, true]) {
  for (const blocked of ['OFF', 'search', 'drag', 'selection drag', 'no dirty']) {
    test(`${blocked} prevents saves in ${paused ? 'paused' : 'active'} layouts`, async (t) => {
      const f = fixture(t, { paused, dirty: blocked !== 'no dirty' });
      if (blocked === 'OFF') f.settings.layout_autosave = false;
      if (blocked === 'search') f.view.searchFilled = true;
      if (blocked === 'drag') f.view.dragNodeId = 'a';
      if (blocked === 'selection drag') {
        f.view.dragSelectionOffsets = new Map([['a', { x: 0, y: 0 }]]);
      }
      f.frames(200);
      await flushSaves();
      assert.equal(f.calls.length, 0);
      assert.equal(f.view.layoutAutosaveDirty, blocked !== 'no dirty');
    });
  }
}

test('loaded unchanged all-fixed layouts are never marked dirty or overwritten', async (t) => {
  const f = fixture(t, { dirty: false, pins: { a: { x: 0, y: 0 } } });
  f.frames(200);
  await flushSaves();
  assert.equal(f.view.layoutPaused, true);
  assert.equal(f.view.layoutAutosaveDirty, false);
  assert.equal(f.calls.length, 0);
});

for (const paused of [false, true]) {
  test(`dirty settings autosave with no nodes in ${paused ? 'paused' : 'active'} layouts`, async (t) => {
    const f = fixture(t, { nodes: [], paused });
    f.settings.grid_step = 40;
    f.frames(7);
    assert.equal(f.calls.length, 0);
    assert.equal(f.view.layoutAutosaveDirty, true);
    f.frames(1);
    await flushSaves();
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0], { options: { silent: true }, positions: [] });
    assert.equal(f.view.layoutAutosaveDirty, false);
    assert.equal(f.view.layoutPaused, paused);
    f.frames(200);
    assert.equal(f.calls.length, 1);
  });
}

for (const blocked of ['OFF', 'search', 'drag', 'selection drag', 'no dirty']) {
  test(`empty layouts respect the ${blocked} autosave guard`, async (t) => {
    const f = fixture(t, { nodes: [], dirty: blocked !== 'no dirty' });
    if (blocked === 'OFF') f.settings.layout_autosave = false;
    if (blocked === 'search') f.view.searchFilled = true;
    if (blocked === 'drag') f.view.dragNodeId = 'a';
    if (blocked === 'selection drag') {
      f.view.dragSelectionOffsets = new Map([['a', { x: 0, y: 0 }]]);
    }
    f.frames(200);
    await flushSaves();
    assert.equal(f.calls.length, 0);
    assert.equal(f.view.layoutAutosaveDirty, blocked !== 'no dirty');
  });
}

test('empty layouts retry failed saves without clearing dirty or concurrent writes', async (t) => {
  const pending = deferred();
  const f = fixture(t, {
    nodes: [],
    persist: (_snapshot, attempt) => (attempt === 1 ? pending.promise : true),
  });
  f.frames(8);
  f.frames(200);
  assert.equal(f.calls.length, 1);
  assert.equal(f.view.layoutAutosaveDirty, true);
  pending.resolve(false);
  await flushSaves();
  f.frames(40);
  assert.equal(f.calls.length, 1);
  assert.equal(f.view.layoutAutosaveDirty, true);
  f.advance(1000);
  f.frames(1);
  await flushSaves();
  assert.equal(f.calls.length, 2);
  assert.equal(f.view.layoutAutosaveDirty, false);
});

for (const searchFilled of [false, true]) {
  test(`all nodes filtered out ${searchFilled ? 'respects search restriction' : 'still allows autosave'}`, async (t) => {
    const f = fixture(t, { visibleIds: new Set() });
    f.view.searchFilled = searchFilled;
    f.frames(8);
    await flushSaves();
    assert.equal(f.calls.length, searchFilled ? 0 : 1);
    assert.equal(f.view.layoutAutosaveDirty, searchFilled);
  });
}

for (const blocked of ['OFF', 'search']) {
  test(`dragging with ${blocked} does not change the existing pause or force behavior`, async (t) => {
    const f = fixture(t, {
      paused: true,
      nodes: [
        { id: 'a', x: 5000 },
        { id: 'b', x: 200 },
      ],
      settings: {
        repel_strength: 3,
        repel_radius: 20,
        center_strength: 100,
        physics_steps_per_frame: 3,
      },
    });
    if (blocked === 'OFF') f.settings.layout_autosave = false;
    if (blocked === 'search') f.view.searchFilled = true;
    f.view.dragNodeId = 'a';
    f.frames(1);
    assert.equal(f.view.layoutPaused, true);
    assert.equal(f.view.nodes[0].x, 5000);
    assert.ok(f.view.nodes[1].x < 200);
    const otherX = f.view.nodes[1].x;
    f.view.dragNodeId = null;
    f.frames(1);
    await flushSaves();
    assert.equal(f.view.nodes[1].x, otherX);
    assert.equal(f.calls.length, 0);
  });
}

for (const blocked of ['OFF', 'search', 'drag']) {
  test(`a dirty paused layout remains saveable after ${blocked} is removed`, async (t) => {
    const f = fixture(t, { paused: true });
    if (blocked === 'OFF') f.settings.layout_autosave = false;
    if (blocked === 'search') f.view.searchFilled = true;
    if (blocked === 'drag') f.view.dragNodeId = 'a';
    f.frames(20);
    f.settings.layout_autosave = true;
    f.view.searchFilled = false;
    f.view.dragNodeId = null;
    f.frames(7);
    assert.equal(f.calls.length, 0);
    f.frames(1);
    await flushSaves();
    assert.equal(f.calls.length, 1);
  });
}

for (const failure of ['false', 'rejection', 'throw']) {
  test(`save ${failure} preserves dirty and retries without concurrent or per-frame writes`, async (t) => {
    const pending = deferred();
    const f = fixture(t, {
      paused: true,
      persist: (_snapshot, attempt) => (attempt === 1 ? pending.promise : true),
    });
    if (failure === 'throw') {
      const save = f.view.saveCurrentLayout.bind(f.view);
      f.view.saveCurrentLayout = (options) => {
        if (f.calls.length === 0) {
          f.calls.push({ options });
          throw new Error('write failed');
        }
        return save(options);
      };
    }
    f.frames(8);
    assert.equal(f.calls.length, 1);
    assert.equal(f.view.layoutAutosaveDirty, true);
    f.frames(500, 0);
    assert.equal(f.calls.length, 1);
    if (failure === 'rejection') pending.reject(new Error('write failed'));
    if (failure === 'false') pending.resolve(false);
    await flushSaves();
    assert.equal(f.view.layoutAutosaveDirty, true);
    f.frames(40);
    assert.equal(f.calls.length, 1);
    f.advance(1000);
    f.frames(1);
    await flushSaves();
    assert.equal(f.calls.length, 2);
    assert.equal(f.view.layoutAutosaveDirty, false);
    f.frames(200);
    assert.equal(f.calls.length, 2);
  });
}

test('physics never acknowledges dirty itself, even when a save returns true', async (t) => {
  const f = fixture(t, { paused: true });
  f.view.saveCurrentLayout = async (options) => {
    f.calls.push({ options });
    return true;
  };
  f.frames(8);
  await flushSaves();
  assert.equal(f.calls.length, 1);
  assert.equal(f.view.layoutAutosaveDirty, true);
  f.frames(40);
  assert.equal(f.calls.length, 1);
});

for (const blocked of ['OFF', 'search', 'drag']) {
  test(`a failed save rechecks ${blocked} before retrying`, async (t) => {
    const f = fixture(t, {
      paused: true,
      persist: (_snapshot, attempt) => attempt > 1,
    });
    f.frames(8);
    await flushSaves();
    assert.equal(f.calls.length, 1);
    if (blocked === 'OFF') f.settings.layout_autosave = false;
    if (blocked === 'search') f.view.searchFilled = true;
    if (blocked === 'drag') f.view.dragNodeId = 'a';
    f.advance(2000);
    f.frames(100);
    await flushSaves();
    assert.equal(f.calls.length, 1);
    assert.equal(f.view.layoutAutosaveDirty, true);
    f.settings.layout_autosave = true;
    f.view.searchFilled = false;
    f.view.dragNodeId = null;
    f.frames(8);
    await flushSaves();
    assert.equal(f.calls.length, 2);
    assert.equal(f.view.layoutAutosaveDirty, false);
  });
}

test('an unresolved save stays exclusive even past the retry delay', async (t) => {
  const pending = deferred();
  const f = fixture(t, { paused: true, persist: () => pending.promise });
  f.frames(8);
  f.advance(10000);
  f.frames(100);
  assert.equal(f.calls.length, 1);
  assert.equal(f.view.layoutAutosaveDirty, true);
  pending.resolve(true);
  await flushSaves();
  assert.equal(f.view.layoutAutosaveDirty, false);
});

test('persistent failures are throttled even when each attempt finishes between frames', async (t) => {
  const f = fixture(t, { paused: true, persist: () => false });
  f.frames(8);
  await flushSaves();
  for (let frame = 0; frame < 180; frame += 1) {
    f.frames(1);
    await flushSaves();
  }
  assert.equal(f.calls.length, 3);
  assert.equal(f.view.layoutAutosaveDirty, true);
});

test('a same-millisecond kick during an outstanding save stays dirty and gets its own save', async (t) => {
  const pending = deferred();
  const f = fixture(t, {
    pins: { a: { x: 0, y: 0 } },
    persist: (_snapshot, attempt) => (attempt === 1 ? pending.promise : true),
  });
  kickLayoutSearch(f.view);
  f.frames(8, 0);
  assert.equal(f.calls.length, 1);
  f.view.nodes[0].x = 50;
  f.pins.a.x = 50;
  kickLayoutSearch(f.view);
  const kickedAt = f.view.layoutKickAtMs;
  pending.resolve(true);
  await flushSaves();
  assert.equal(f.view.layoutAutosaveDirty, true);
  assert.equal(f.view.layoutPaused, false);
  assert.equal(f.view.layoutStillFrames, 0);
  assert.equal(f.view.layoutKickAtMs, kickedAt);
  f.advance(1000);
  f.frames(8);
  await flushSaves();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].positions[0].x, 0);
  assert.equal(f.calls[1].positions[0].x, 50);
  assert.equal(f.view.layoutAutosaveDirty, false);
});

test('simulation movement while saving stays dirty for a subsequent save', async (t) => {
  const pending = deferred();
  const f = fixture(t, {
    settings: { repel_strength: 3, center_strength: 100, physics_steps_per_frame: 3 },
    persist: (_snapshot, attempt) => (attempt === 1 ? pending.promise : true),
  });
  f.frames(8);
  assert.equal(f.calls.length, 1);
  f.view.nodes[0].x = 50;
  kickLayoutSearch(f.view);
  f.frames(1);
  assert.ok(f.view.nodes[0].x < 50);
  f.frames(30);
  assert.equal(f.calls.length, 1);
  pending.resolve(true);
  await flushSaves();
  assert.equal(f.view.layoutAutosaveDirty, true);
  f.advance(1000);
  for (let i = 0; i < 300 && !f.view.layoutPaused; i++) f.frames(1);
  f.frames(8);
  await flushSaves();
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls[1].positions[0].x >= 0 && f.calls[1].positions[0].x < 50);
});

test('new kicks restart the debounce instead of saving an intermediate fixed layout', async (t) => {
  const f = fixture(t, { pins: { a: { x: 0, y: 0 } } });
  f.frames(7);
  kickLayoutSearch(f.view);
  f.frames(7);
  assert.equal(f.calls.length, 0);
  f.frames(1);
  await flushSaves();
  assert.equal(f.calls.length, 1);
});

test('sleeping nodes ignore tiny force changes but wake for meaningful attraction during a drag', (t) => {
  const f = fixture(t, {
    nodes: [
      { id: 'a', x: 0 },
      { id: 'drag', x: -10000 },
    ],
    settings: {
      repel_strength: 3,
      repel_radius: 20,
      center_strength: 100,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  f.view.dragNodeId = 'drag';
  f.frames(8);
  const node = f.view.nodes[0];
  node.x = 10; // Net acceleration 0.025, between sleep (0.015) and wake (0.03) thresholds.
  f.frames(10);
  assert.equal(node.x, 10);
  node.x = 100;
  f.frames(1);
  assert(node.x < 100);
  assert(node.vx < 0);
});

test('explicit layout changes wake a fully settled graph even below the hysteresis threshold', (t) => {
  const f = fixture(t, {
    settings: {
      repel_strength: 3,
      center_strength: 100,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  f.frames(8);
  assert.equal(f.view.layoutPaused, true);
  f.view.nodes[0].x = 10;
  kickLayoutSearch(f.view);
  f.frames(1);
  assert(f.view.nodes[0].x < 10);
  assert.equal(f.view.layoutPaused, false);
});

for (const legacyIsolation of [undefined, false, true]) {
  for (const forces of ['repel', 'spring', 'center', 'combined']) {
    for (const filtered of [false, true]) {
      for (const constraint of ['free', 'exact', 'grid', 'orbit', 'drag']) {
        test(
          'same-topology attachment physics: ' +
            [legacyIsolation, forces, filtered, constraint].join('/'),
          (t) => {
            const nodes = [
              { id: 'core', x: -180, y: -80 },
              { id: 'a', x: 50, y: 20 },
              { id: 'b', x: 100, y: 100 },
              { id: 'note', x: 220, y: 30 },
              { id: 'orphan', x: -40, y: 160 },
              { id: 'orphan2', x: -140, y: 130 },
              { id: 'hidden', x: 400, y: 120 },
            ];
            const options = {
              nodes,
              edges: [
                { source: 'core', target: 'a' },
                { source: 'core', target: 'b' },
                { source: 'a', target: 'b' },
                { source: 'a', target: 'note' },
                { source: 'note', target: 'hidden' },
              ],
              settings: {
                repel_strength: ['repel', 'combined'].includes(forces) ? 200 : 0,
                base_link_strength: ['spring', 'combined'].includes(forces) ? 20 : 0,
                center_strength: ['center', 'combined'].includes(forces) ? 25 : 0,
                link_distance: 45,
                repel_radius: 1000,
                layout_autosave: false,
              },
              multipliers: { a: 3 },
              visibleIds: filtered ? new Set(['core', 'a', 'b', 'orphan', 'orphan2']) : null,
              pins: ['exact', 'grid'].includes(constraint)
                ? { a: { x: 50, y: 20, mode: constraint } }
                : {},
              orbitPins:
                constraint === 'orbit'
                  ? {
                      a: {
                        anchor_id: 'core',
                        radius: Math.hypot(230, 100),
                        angle: Math.atan2(100, 230),
                      },
                    }
                  : {},
            };
            const baseline = fixture(t, options);
            const attachments = fixture(t, {
              ...options,
              nodes: nodes.map((node) => ({
                ...node,
                meta: { isAttachment: ['a', 'b', 'orphan', 'hidden'].includes(node.id) },
              })),
              settings: {
                ...options.settings,
                attachment_size_multiplier: 0.8,
                attachment_link_distance_multiplier: 14,
                attachments_on_orbits: legacyIsolation,
              },
            });
            if (constraint === 'drag') {
              baseline.view.dragSelectionOffsets = new Map([['a', { x: 0, y: 0 }]]);
              attachments.view.dragSelectionOffsets = new Map([['a', { x: 0, y: 0 }]]);
            }
            const state = (f) => ({
              nodes: f.view.nodes.map(({ id, x, y, vx, vy }) => ({ id, x, y, vx, vy })),
              center: f.view.layoutCenter,
              paused: f.view.layoutPaused,
            });
            for (let frame = 0; frame < 20; frame++) {
              baseline.frames();
              attachments.frames();
              assert.deepEqual(state(attachments), state(baseline));
            }
            assert(
              baseline.view.nodes.some((node, i) => node.x !== nodes[i].x || node.y !== nodes[i].y)
            );
          }
        );
      }
    }
  }
}

function randomGraph(count, seed = 7) {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    x: (random() - 0.5) * 900,
    y: (random() - 0.5) * 900,
  }));
  const edges = [];
  for (let i = 0; i < count; i++) {
    if (i % 5 === 0) continue;
    edges.push({ source: nodes[i].id, target: nodes[Math.floor(random() * count)].id });
  }
  return { nodes, edges: edges.filter((edge) => edge.source !== edge.target) };
}

test('random graph wakes cleanly across kick, pin, unpin, drag, release and multiplier edits and re-settles', (t) => {
  const { nodes, edges } = randomGraph(90);
  const pins = { n3: { x: nodes[3].x, y: nodes[3].y, mode: 'exact' } };
  const multipliers = { n1: 3 };
  const { view } = fixture(t, {
    nodes,
    edges,
    pins,
    multipliers,
    settings: {
      repel_strength: 900,
      repel_radius: 180,
      base_link_strength: 30,
      center_strength: 40,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  for (let frame = 0; frame < 2500 && !view.layoutPaused; frame++) stepSimulation(view);
  assert.equal(view.layoutPaused, true, 'initial random graph settles before events');

  kickLayoutSearch(view);
  stepSimulation(view);
  assert.equal(view.layoutPaused, false, 'kick wakes settled layout');
  for (let frame = 0; frame < 2500 && !view.layoutPaused; frame++) stepSimulation(view);
  assert.equal(view.layoutPaused, true, 're-settles after kick');

  pins.n10 = { x: nodes[10].x + 40, y: nodes[10].y, mode: 'exact' };
  kickLayoutSearch(view);
  for (let frame = 0; frame < 2500 && !view.layoutPaused; frame++) stepSimulation(view);
  assert.equal(view.layoutPaused, true, 're-settles after pin move');

  delete pins.n3;
  kickLayoutSearch(view);
  for (let frame = 0; frame < 2500 && !view.layoutPaused; frame++) stepSimulation(view);
  assert.equal(view.layoutPaused, true, 're-settles after unpin');

  view.dragNodeId = 'n20';
  for (let frame = 0; frame < 40; frame++) {
    view.nodeById.get('n20').x += 3;
    stepSimulation(view);
  }
  view.dragNodeId = null;
  for (let frame = 0; frame < 2500 && !view.layoutPaused; frame++) stepSimulation(view);
  assert.equal(view.layoutPaused, true, 're-settles after drag release');

  multipliers.n1 = 8;
  kickLayoutSearch(view);
  for (let frame = 0; frame < 2500 && !view.layoutPaused; frame++) stepSimulation(view);
  assert.equal(view.layoutPaused, true, 're-settles after multiplier change');
  for (const node of view.nodes) {
    assert(Number.isFinite(node.x) && Number.isFinite(node.y));
    assert(Number.isFinite(node.vx) && Number.isFinite(node.vy));
  }
});

test('a sleeping node wakes when an awake neighbour approaches', (t) => {
  const { view } = fixture(t, {
    nodes: [
      { id: 'a', x: 0 },
      { id: 'b', x: 280 },
      { id: 'keep-running', x: -100000 },
    ],
    settings: {
      repel_strength: 5000,
      repel_radius: 200,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  for (let frame = 0; frame < 60; frame++) {
    if (frame === 0) view.dragNodeId = 'keep-running';
    if (frame === 20) view.nodeById.get('b').x = 120;
    stepSimulation(view);
  }
  const a = view.nodeById.get('a');
  assert(a.x < 0, 'the sleeping node was pushed away');
  assert(view.nodeById.get('b').x > 120, 'the neighbour also repelled inside radius');
});

for (const change of ['moved', 'unpinned']) {
  test(`a sleeping node wakes when its pinned neighbour is ${change}`, (t) => {
    const pins = { p: { x: 0, y: 0, mode: 'exact' } };
    let settledX = null;
    const { view } = fixture(t, {
      nodes: [
        { id: 'a', x: 90 },
        { id: 'p', x: 0 },
        { id: 'keep-running', x: -100000 },
      ],
      pins,
      settings: {
        repel_strength: 2500,
        repel_radius: 400,
        center_strength: 100,
        layout_autosave: false,
      },
    });
    for (let frame = 0; frame < 900; frame++) {
      if (frame === 0) view.dragNodeId = 'keep-running';
      if (frame === 600) {
        settledX = view.nodeById.get('a').x;
        if (change === 'moved') pins.p = { x: -3000, y: 0, mode: 'exact' };
        else delete pins.p;
      }
      stepSimulation(view);
    }
    assert.notEqual(settledX, null);
    assert(view.nodeById.get('a').x < settledX - 1, 'the released node moved');
  });
}

test('random graphs settle cleanly with unified potential physics', (t) => {
  const { nodes, edges } = randomGraph(150, 11);
  let paused = -1;
  const { view } = fixture(t, {
    nodes,
    edges,
    pins: { n0: { x: nodes[0].x, y: nodes[0].y, mode: 'exact' } },
    settings: {
      repel_strength: 300,
      repel_radius: 400,
      base_link_strength: 25,
      center_strength: 10,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  for (let frame = 0; frame < 7000; frame++) {
    stepSimulation(view);
    if (paused < 0 && view.layoutPaused) {
      paused = frame;
      break;
    }
  }
  assert(paused > 0 && view.layoutPaused, 'the graph settled');
});

test('sleep signatures keep the localeCompare ordering of saved layouts', (t) => {
  const ids = ['b', 'B', 'a', 'é', 'Z', '_x', '10', '9', 'ä', 'A'];
  const options = {
    nodes: ids.map((id, i) => ({ id, x: i * 400, y: (i % 3) * 400 })),
    edges: [
      { source: 'b', target: 'B' },
      { source: 'é', target: 'a' },
      { source: '10', target: '9' },
      { source: 'A', target: 'ä' },
    ],
    settings: { center_strength: 30, layout_autosave: false },
  };
  const settled = fixture(t, options).view;
  for (let i = 0; i < 6000 && !settled.layoutPaused; i++) stepSimulation(settled);
  const saved = captureLayoutSleep(settled);
  assert(saved, 'the settled view captured its sleep state');
  const restored = fixture(t, {
    ...options,
    nodes: settled.nodes.map(({ id, x, y }) => ({ id, x, y })),
  }).view;
  assert.equal(restoreLayoutSleep(restored, saved), true);
  restored.layoutPaused = true;
  assert.deepEqual(captureLayoutSleep(restored)?.nodes, saved.nodes);
});

// Degree-based tree: hubs among the first few nodes, so link masses differ widely.
function asymmetricTree(seed, count = 25) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    x: (random() - 0.5) * 300,
    y: (random() - 0.5) * 300,
  }));
  const edges = nodes.slice(1).map((node, i) => ({
    source: `n${Math.floor(random() * Math.min(i + 1, 4))}`,
    target: node.id,
  }));
  return { nodes, edges };
}

const freeClusterSettings = {
  repel_strength: 200,
  repel_radius: 535,
  center_strength: 0,
  base_link_strength: 17,
  link_distance: 33,
  physics_steps_per_frame: 3,
  layout_autosave: false,
};

const centroid = (nodes) => [
  nodes.reduce((sum, node) => sum + node.x, 0) / nodes.length,
  nodes.reduce((sum, node) => sum + node.y, 0) / nodes.length,
];

for (const seed of [1, 2, 3, 4, 5, 6]) {
  test(`an isolated asymmetric tree settles in place without self-propulsion (seed ${seed})`, (t) => {
    const { view } = fixture(t, { ...asymmetricTree(seed), settings: freeClusterSettings });
    const [startX, startY] = centroid(view.nodes);
    for (let i = 0; i < 20000 && !view.layoutPaused; i++) stepSimulation(view);
    assert.equal(view.layoutPaused, true, 'the free cluster comes to rest');
    const [endX, endY] = centroid(view.nodes);
    assert(Math.hypot(endX - startX, endY - startY) < 100, 'the cluster does not travel');
  });
}

test('without pins or center pairwise unsaturated forces balance cleanly across masses', (t) => {
  const { view } = fixture(t, { ...asymmetricTree(4), settings: freeClusterSettings });
  const mass = (node) => 1 + Math.max(0, node.degree - 1) * 0.25;
  const params = getPhysicsParameters(view.plugin);
  stepSimulation(view);
  let fxSum = 0;
  let fySum = 0;
  let forceScale = 0;
  for (const node of view.nodes) {
    const [ax, ay] = invertFirstStepAccel(node.vx, node.vy, params, 3);
    const m = mass(node);
    fxSum += m * ax;
    fySum += m * ay;
    forceScale += m * Math.hypot(ax, ay);
  }
  assert(forceScale > 0, 'cluster experiences non-zero pair forces');
  assert(
    Math.hypot(fxSum, fySum) <= 1e-8 * forceScale,
    `pairwise forces sum to zero (${Math.hypot(fxSum, fySum)} vs ${forceScale})`
  );
});

test('large-graph P3M matches exact 1/r^2 repulsion direction and magnitude', (t) => {
  let seed = 42;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const nodes = Array.from({ length: 1500 }, (_, i) => {
    const r = Math.sqrt(random()) * 1400;
    const a = random() * Math.PI * 2;
    return { id: `n${i}`, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0 };
  });
  const edges = [];
  for (let i = 0; i < 600; i += 2) {
    edges.push({ source: nodes[i].id, target: nodes[i + 1].id });
  }
  const settings = {
    repel_strength: 116,
    repel_radius: 535,
    center_strength: 0,
    base_link_strength: 0,
    orphan_pushback: 0.31,
    physics_steps_per_frame: 3,
    layout_autosave: false,
  };
  const p3mView = fixture(t, { nodes, edges, settings }).view;
  stepSimulation(p3mView);

  const deg = new Int32Array(nodes.length);
  for (let i = 0; i < 600; i++) deg[i] = 1;
  const orphanRadius = settings.repel_radius * 1.25;
  const quintic = (d, R) => {
    const r0 = Math.max(0, Math.min(R * 0.82, R - 16));
    if (d <= r0) return 1;
    if (d >= R) return 0;
    const u = (R - d) / (R - r0);
    return u * u * u * (10 + u * (-15 + 6 * u));
  };
  const exAx = new Float64Array(nodes.length);
  const exAy = new Float64Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const oi = deg[i] === 0;
    const xi = nodes[i].x;
    const yi = nodes[i].y;
    for (let j = i + 1; j < nodes.length; j++) {
      const oj = deg[j] === 0;
      const dx = xi - nodes[j].x;
      const dy = yi - nodes[j].y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= orphanRadius * orphanRadius || d2 < 1e-12) continue;
      const d = Math.sqrt(d2);
      const base = settings.repel_strength / (d2 + 36);
      const scaleI = oi ? (oj ? 1.2 : 5.2) : oj ? 5.2 * 0.31 : 1;
      const scaleJ = oj ? (oi ? 1.2 : 5.2) : oi ? 5.2 * 0.31 : 1;
      const rI = oj ? orphanRadius : settings.repel_radius;
      const rJ = oi ? orphanRadius : settings.repel_radius;
      const ux = dx / d;
      const uy = dy / d;
      const fI = Math.min(16, base * quintic(d, rI) * scaleI);
      const fJ = Math.min(16, base * quintic(d, rJ) * scaleJ);
      exAx[i] += ux * fI;
      exAy[i] += uy * fI;
      exAx[j] -= ux * fJ;
      exAy[j] -= uy * fJ;
    }
  }
  const params = getPhysicsParameters(p3mView.plugin);

  let dot = 0;
  let normExact = 0;
  let normP3M = 0;
  for (let i = 0; i < nodes.length; i++) {
    const ex = exAx[i];
    const ey = exAy[i];
    const [px, py] = invertFirstStepAccel(p3mView.nodes[i].vx, p3mView.nodes[i].vy, params, 3);
    dot += ex * px + ey * py;
    normExact += ex * ex + ey * ey;
    normP3M += px * px + py * py;
  }
  const cos = dot / Math.sqrt(normExact * normP3M);
  const magRatio = Math.sqrt(normP3M / normExact);
  assert(cos > 0.97, `expected P3M cosine similarity > 0.97, got ${cos.toFixed(5)}`);
  assert(
    magRatio > 0.92 && magRatio < 1.08,
    `expected P3M magnitude ratio in (0.92, 1.08), got ${magRatio.toFixed(4)}`
  );
});

test('large-graph P3M keeps pins fixed, expands smoothly, stays fast, and naturally calms without artificial freeze', (t) => {
  const { nodes, edges } = randomGraph(2000, 19);
  const pinnedId = nodes[0].id;
  const startPinX = nodes[0].x;
  const startPinY = nodes[0].y;
  const pins = { [pinnedId]: { x: startPinX, y: startPinY, mode: 'exact' } };
  const { view } = fixture(t, {
    nodes,
    edges,
    pins,
    settings: {
      repel_strength: 116,
      repel_radius: 535,
      base_link_strength: 10,
      center_strength: 5,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  let totalDistBefore = 0;
  for (const node of view.nodes) totalDistBefore += Math.hypot(node.x, node.y);
  const t0 = performance.now();
  for (let i = 0; i < 6; i++) stepSimulation(view);
  const elapsedMs = performance.now() - t0;
  assert(
    elapsedMs < 400,
    `expected 6 large-graph P3M steps under 400ms, got ${elapsedMs.toFixed(1)}ms`
  );
  for (let i = 6; i < 25; i++) stepSimulation(view);
  let totalDistAfter = 0;
  let avgSpeed25 = 0;
  for (const node of view.nodes) {
    assert(Number.isFinite(node.x) && Number.isFinite(node.y), `${node.id} stays finite`);
    assert(Number.isFinite(node.vx) && Number.isFinite(node.vy), `${node.id} velocity finite`);
    totalDistAfter += Math.hypot(node.x, node.y);
    avgSpeed25 += Math.hypot(node.vx, node.vy);
  }
  avgSpeed25 /= view.nodes.length;
  assert.equal(view.nodeById.get(pinnedId).x, startPinX);
  assert.equal(view.nodeById.get(pinnedId).y, startPinY);
  assert(totalDistAfter > totalDistBefore, 'P3M repulsion expands crowded large-graph nodes');

  for (let i = 25; i < 400; i++) stepSimulation(view);
  let avgSpeed400 = 0;
  for (const node of view.nodes) avgSpeed400 += Math.hypot(node.vx, node.vy);
  avgSpeed400 /= view.nodes.length;
  assert(
    avgSpeed400 < avgSpeed25 * 0.25,
    `expected velocity to decay naturally (step25=${avgSpeed25.toFixed(3)}, step400=${avgSpeed400.toFixed(3)})`
  );

  // Forces are never artificially frozen: dragging a linked node still moves its neighbors.
  const dragged = view.nodes.find((n) => n.id !== pinnedId && view.neighborsById.get(n.id)?.size);
  const neighborId = [...view.neighborsById.get(dragged.id)].find((id) => id !== pinnedId);
  const neighbor = view.nodeById.get(neighborId);
  const beforeNX = neighbor.x;
  const beforeNY = neighbor.y;
  view.dragNodeId = dragged.id;
  dragged.x += 250;
  dragged.y -= 180;
  for (let i = 0; i < 5; i++) stepSimulation(view);
  view.dragNodeId = null;
  const movedDist = Math.hypot(neighbor.x - beforeNX, neighbor.y - beforeNY);
  assert(
    movedDist > 0.1,
    `expected dragged neighbor to respond without timer freeze (${movedDist})`
  );
});

test('large-graph P3M handles extreme pinned outliers and coincident spawns without NaN', (t) => {
  const nodes = Array.from({ length: 1500 }, (_, i) => ({
    id: `n${i}`,
    x: i === 0 ? 1e9 : 0,
    y: i === 0 ? -1e9 : 0,
    vx: 0,
    vy: 0,
  }));
  const edges = Array.from({ length: 300 }, (_, i) => ({
    source: `n${1 + i}`,
    target: `n${1 + ((i + 1) % 300)}`,
  }));
  const pins = { n0: { x: 1e9, y: -1e9, mode: 'exact' } };
  const { view } = fixture(t, {
    nodes,
    edges,
    pins,
    settings: {
      repel_strength: 250,
      repel_radius: 300,
      base_link_strength: 20,
      link_distance: 15,
      center_strength: 10,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  for (let i = 0; i < 60; i++) stepSimulation(view);
  const liveNodes = view.nodes;
  assert.equal(liveNodes[0].x, 1e9);
  assert.equal(liveNodes[0].y, -1e9);
  let sumR = 0;
  for (let i = 1; i < liveNodes.length; i++) {
    assert(
      Number.isFinite(liveNodes[i].x) && Number.isFinite(liveNodes[i].y),
      `n${i} stays finite`
    );
    assert(
      Number.isFinite(liveNodes[i].vx) && Number.isFinite(liveNodes[i].vy),
      `n${i} velocity finite`
    );
    sumR += Math.hypot(liveNodes[i].x, liveNodes[i].y);
  }
  const avgR = sumR / (liveNodes.length - 1);
  assert(avgR > 50, `expected coincident unpinned nodes to separate (avgR=${avgR.toFixed(1)})`);
});

test('close-range repulsion continues rising inside 28px down to 12px', (t) => {
  const stepDist = (dist, strength = 116) => {
    const { view } = fixture(t, {
      nodes: [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: dist, y: 0 },
      ],
      settings: {
        repel_strength: strength,
        repel_radius: 535,
        center_strength: 0,
        base_link_strength: 0,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    stepSimulation(view);
    const params = getPhysicsParameters(view.plugin);
    const [ax] = invertFirstStepAccel(view.nodes[0].vx, view.nodes[0].vy, params, 3);
    return Math.abs(ax);
  };

  const speedAt28 = stepDist(28, 116);
  const speedAt14 = stepDist(14, 116);
  const ratio = speedAt14 / speedAt28;
  const expectedRatio = (28 * 28 + 36) / (14 * 14 + 36);
  assert(
    Math.abs(ratio - expectedRatio) < 0.02,
    `expected Plummer 1/(d^2+36) scaling ~${expectedRatio.toFixed(3)} from 28px to 14px (got ${ratio.toFixed(3)})`
  );

  const speedAt12Capped = stepDist(12, 5000);
  const speedAt5Capped = stepDist(5, 5000);
  assert.equal(
    speedAt5Capped,
    speedAt12Capped,
    'repulsion inside 12px stays bounded at MIN_REPEL_DISTANCE / MAX_REPEL_FORCE'
  );

  const minAt12 = stepDist(12, 3);
  const minAt11_9 = stepDist(11.9, 3);
  const minAt8 = stepDist(8, 3);
  const minAt4 = stepDist(4, 3);
  const minAt1 = stepDist(1, 3);
  assert(
    Math.abs(minAt11_9 - minAt12) < minAt12 * 0.02,
    `repulsion joins 12px boundary smoothly without jump (12px=${minAt12}, 11.9px=${minAt11_9})`
  );
  assert(
    minAt12 < minAt8 && minAt8 < minAt4 && minAt4 < minAt1,
    `repulsion rises monotonically inside 12px (12=${minAt12}, 8=${minAt8}, 4=${minAt4}, 1=${minAt1})`
  );
});

test('large-graph P3M adaptive short-range and FIRE steering calm dense low-damping pockets without pinball bounce', (t) => {
  const nodes = [];
  const edges = [];
  const pins = {};

  // 8 pinned anchor nodes framing a 100x100 core pocket
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const x = Math.cos(angle) * 50;
    const y = Math.sin(angle) * 50;
    const id = `pin${i}`;
    nodes.push({ id, x, y, vx: 0, vy: 0 });
    pins[id] = { x, y, mode: 'exact' };
  }

  // 32 connected free nodes inside the dense pocket
  const freePocketIds = [];
  for (let i = 0; i < 32; i++) {
    const x = ((i % 6) - 2.5) * 18;
    const y = (Math.floor(i / 6) - 2.5) * 18;
    const id = `p${i}`;
    nodes.push({ id, x, y, vx: 0, vy: 0 });
    freePocketIds.push(id);
    edges.push({ source: id, target: `pin${i % 8}` });
    if (i > 0) edges.push({ source: id, target: `p${i - 1}` });
  }

  // 1460 outer ring nodes to activate P3M (> 1200 nodes) with realistic field bounds
  for (let i = 0; i < 1460; i++) {
    const angle = i * 2.399963229728653;
    const r = 900 + ((i * 73) % 900);
    nodes.push({ id: `out${i}`, x: Math.cos(angle) * r, y: Math.sin(angle) * r, vx: 0, vy: 0 });
  }

  const { view } = fixture(t, {
    nodes,
    edges,
    pins,
    settings: {
      repel_strength: 76,
      repel_radius: 775,
      base_link_strength: 2,
      link_distance: 8,
      center_strength: 1,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });

  for (let s = 0; s < 400; s++) stepSimulation(view);

  const freeNodes = freePocketIds.map((id) => view.nodeById.get(id));
  const flips = new Int32Array(freeNodes.length);
  const speedSums = new Float64Array(freeNodes.length);
  const prevVx = freeNodes.map((n) => n.vx);
  const prevVy = freeNodes.map((n) => n.vy);

  for (let s = 0; s < 60; s++) {
    stepSimulation(view);
    for (let i = 0; i < freeNodes.length; i++) {
      const n = freeNodes[i];
      assert(Number.isFinite(n.x) && Number.isFinite(n.y), `${n.id} coordinates finite`);
      assert(Number.isFinite(n.vx) && Number.isFinite(n.vy), `${n.id} velocities finite`);
      const spd = Math.hypot(n.vx, n.vy);
      speedSums[i] += spd;
      if (n.vx * prevVx[i] + n.vy * prevVy[i] < 0) flips[i] += 1;
      prevVx[i] = n.vx;
      prevVy[i] = n.vy;
    }
  }

  let pinballCount = 0;
  let totalAvgSpeed = 0;
  for (let i = 0; i < freeNodes.length; i++) {
    const avgSpd = speedSums[i] / 60;
    totalAvgSpeed += avgSpd;
    if (flips[i] >= 12 && avgSpd > 0.15) pinballCount += 1;
  }
  const meanPocketSpeed = totalAvgSpeed / freeNodes.length;
  assert.equal(pinballCount, 0, `expected 0 pinball bouncing pocket nodes, got ${pinballCount}`);
  assert(
    meanPocketSpeed < 0.15,
    `expected calm pocket mean speed < 0.15 px/step, got ${meanPocketSpeed.toFixed(4)}`
  );

  for (let s = 0; s < 3500 && !view.layoutPaused; s++) stepSimulation(view);
  assert.equal(
    view.layoutPaused,
    true,
    'expected entire 1500-node low-damping pocket scene to settle to pause'
  );
});

test('center_strength clamps radially so diagonal pull matches axis pull', (t) => {
  const settings = {
    repel_strength: 3,
    repel_radius: 20,
    base_link_strength: 0,
    center_strength: 100,
    physics_steps_per_frame: 3,
    layout_autosave: false,
  };
  const axisView = fixture(t, {
    nodes: [{ id: 'axis', x: 2000, y: 0 }],
    settings,
  }).view;
  const diagView = fixture(t, {
    nodes: [{ id: 'diag', x: 2000 * Math.SQRT1_2, y: 2000 * Math.SQRT1_2 }],
    settings,
  }).view;

  stepSimulation(axisView);
  stepSimulation(diagView);

  const axisNode = axisView.nodes[0];
  const diagNode = diagView.nodes[0];
  const vAxis = Math.hypot(axisNode.vx, axisNode.vy);
  const vDiag = Math.hypot(diagNode.vx, diagNode.vy);
  const params = getPhysicsParameters(diagView.plugin);
  const [diagAx, diagAy] = invertFirstStepAccel(diagNode.vx, diagNode.vy, params, 3);
  const accelDiag = Math.hypot(diagAx, diagAy);

  assert(vAxis > 0, `expected non-zero radial pull (vAxis=${vAxis})`);
  assert(
    Math.abs(vDiag - vAxis) < 1e-9,
    `expected radial clamp on diagonal (vDiag=${vDiag}, vAxis=${vAxis})`
  );
  assert(
    accelDiag <= params.maxCenterForce + 1e-9,
    `expected diagonal center accel <= maxCenterForce (${accelDiag} vs ${params.maxCenterForce})`
  );
});

test('expand-then-compress with max repel and center_strength shrinks mesh cleanly without lattice clumping or rim pumping', (t) => {
  let seed = 913;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const nodes = Array.from({ length: 400 }, (_, i) => {
    const r = Math.sqrt(random()) * 350;
    const a = random() * Math.PI * 2;
    return { id: `n${i}`, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0 };
  });
  const { view } = fixture(t, {
    nodes,
    settings: {
      repel_strength: 200,
      repel_radius: 1000,
      center_strength: 0,
      base_link_strength: 0,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });

  for (let s = 0; s < 60; s++) stepSimulation(view);
  view.plugin.getSettings().center_strength = 100;
  view.layoutPaused = false;
  for (let s = 0; s < 600 && !view.layoutPaused; s++) stepSimulation(view);

  let maxSpeed = 0;
  const cells16 = new Map();
  const outerRadii = [];
  for (const node of view.nodes) {
    const speed = Math.hypot(node.vx, node.vy);
    if (speed > maxSpeed) maxSpeed = speed;
    const key = `${Math.floor(node.x / 16)},${Math.floor(node.y / 16)}`;
    cells16.set(key, (cells16.get(key) || 0) + 1);
    outerRadii.push([Math.hypot(node.x, node.y), node]);
  }
  assert(
    view.layoutPaused || maxSpeed < 0.1,
    `expected expand-then-compress layout to settle (paused=${view.layoutPaused}, maxSpeed=${maxSpeed})`
  );

  let maxCellCount = 0;
  for (const count of cells16.values()) {
    if (count > maxCellCount) maxCellCount = count;
  }
  assert(maxCellCount <= 4, `expected no lattice clumping in 16px cells (max=${maxCellCount})`);

  outerRadii.sort((a, b) => b[0] - a[0]);
  const topOuter = outerRadii.slice(0, 60);
  let maxAxisR = 0;
  let maxDiagR = 0;
  for (const [r, node] of topOuter) {
    const angle = Math.abs(Math.atan2(node.y, node.x)) % (Math.PI / 2);
    if (Math.abs(angle - Math.PI / 4) < Math.PI / 8) {
      if (r > maxDiagR) maxDiagR = r;
    } else if (r > maxAxisR) {
      maxAxisR = r;
    }
  }
  assert(maxAxisR > 0 && maxDiagR > 0, 'outer shell spans both axes and diagonals');
  const shapeRatio = maxDiagR / maxAxisR;
  assert(
    shapeRatio > 0.85 && shapeRatio < 1.15,
    `expected circular outer shell (diag/axis=${shapeRatio.toFixed(3)})`
  );
});

test('minimum repel with max center_strength unpacks singularities in bounded time without collapsing to a point', (t) => {
  let seed = 419;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const nodes = Array.from({ length: 400 }, (_, i) => ({
    id: `c${i}`,
    x: (random() - 0.5) * 1,
    y: (random() - 0.5) * 1,
    vx: 0,
    vy: 0,
  }));
  const { view } = fixture(t, {
    nodes,
    settings: {
      repel_strength: 3,
      repel_radius: 20,
      center_strength: 100,
      base_link_strength: 0,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });

  for (let s = 0; s < 250 && !view.layoutPaused; s++) stepSimulation(view);

  const radii = [];
  const cells8 = new Map();
  let ke = 0;
  for (const node of view.nodes) {
    radii.push(Math.hypot(node.x, node.y));
    const key = `${Math.floor(node.x / 8)},${Math.floor(node.y / 8)}`;
    cells8.set(key, (cells8.get(key) || 0) + 1);
    ke += node.vx * node.vx + node.vy * node.vy;
  }
  radii.sort((a, b) => a - b);
  const medianR = radii[radii.length >> 1];
  let maxCellCount = 0;
  for (const count of cells8.values()) {
    if (count > maxCellCount) maxCellCount = count;
  }
  assert(medianR > 20, `expected unpacked singularity medianR > 20px, got ${medianR.toFixed(2)}`);
  assert(maxCellCount <= 8, `expected no collapse in 8px cells (max=${maxCellCount})`);
  assert(ke < 500, `expected calm non-boiling energy (ke=${ke.toFixed(2)})`);
});

test('minimum repel with wide pinned spans and max center_strength packs into a filled disc without a hollow cell donut', (t) => {
  let seed = 101;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const nodes = [];
  const edges = [];
  const pins = {};
  for (let i = 0; i < 600; i++) {
    const id = `pin${i}`;
    const x = (Math.floor(i / 60) - 4.5) * 500;
    const y = ((i % 60) - 30) * (5000 / 60);
    nodes.push({ id, x, y, vx: 0, vy: 0 });
    pins[id] = { x, y, mode: 'grid' };
  }
  for (let i = 0; i < 2500; i++) {
    const a = rand() * Math.PI * 2;
    const rad = Math.sqrt(rand()) * 250;
    nodes.push({ id: `n${i}`, x: Math.cos(a) * rad, y: Math.sin(a) * rad, vx: 0, vy: 0 });
  }
  for (let i = 1; i < 1500; i++) {
    edges.push({ source: `n${i}`, target: `n${Math.floor(rand() * i)}` });
  }
  const { view } = fixture(t, {
    nodes,
    edges,
    pins,
    settings: {
      repel_strength: 3,
      repel_radius: 20,
      center_strength: 100,
      base_link_strength: 20,
      link_distance: 24,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  let revs = 0;
  const prevVx = new Float64Array(view.nodes.length);
  const prevVy = new Float64Array(view.nodes.length);
  for (let s = 0; s < 1000 && !view.layoutPaused; s++) {
    stepSimulation(view);
    if (s >= 970) {
      for (let i = 0; i < view.nodes.length; i++) {
        const n = view.nodes[i];
        if (Math.hypot(n.vx, n.vy) > 0.1 && prevVx[i] * n.vx + prevVy[i] * n.vy < -1e-6) {
          revs += 1;
        }
      }
    }
    for (let i = 0; i < view.nodes.length; i++) {
      prevVx[i] = view.nodes[i].vx;
      prevVy[i] = view.nodes[i].vy;
    }
  }
  const free = view.nodes.filter((node) => !pins[node.id]);
  const cells8 = new Map();
  let innerCount = 0;
  let sumV = 0;
  for (const node of free) {
    if (Math.hypot(node.x, node.y) < 30) innerCount += 1;
    sumV += Math.hypot(node.vx, node.vy);
    const key = `${Math.floor(node.x / 8)},${Math.floor(node.y / 8)}`;
    cells8.set(key, (cells8.get(key) || 0) + 1);
  }
  const maxCell8 = Math.max(...cells8.values());
  const meanV = sumV / free.length;
  assert(
    innerCount > 100,
    `expected filled disc core instead of hollow donut (inner=${innerCount})`
  );
  assert(maxCell8 <= 12, `expected core separation <= 12 nodes per 8px cell (max=${maxCell8})`);
  assert(meanV < 0.08, `expected calm minimum-repel settling (meanV=${meanV.toFixed(4)})`);
  assert(
    revs / 30 < 5,
    `expected minimal boundary oscillation (<5/step, got ${(revs / 30).toFixed(2)})`
  );
});

test('extreme high center_strength and high repel_strength settle calmly without boiling across small radii, wide boxes, and strong gravity', (t) => {
  const { darkEnergyNodes } = require('../src/dark-energy');
  const measureExtreme = (opts = {}) => {
    const { repelRadius = 20, farOutliers = false, gravityStrength = 0 } = opts;
    const linkedN = 240;
    const orphanN = 560;
    const N = linkedN + orphanN;
    const nodes = [];
    const edges = [];
    const pins = {};
    for (let i = 0; i < N; i++) {
      const angle = i * 2.399963229728653;
      const radius = 10 * Math.sqrt(i + 1);
      nodes.push({
        id: `n${i}.md`,
        label: `n${i}`,
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
        vx: 0,
        vy: 0,
        meta: { path: `n${i}.md`, fileName: `n${i}`, tags: i >= linkedN ? ['pull'] : [] },
      });
    }
    let seed = 42;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const seen = new Set();
    const addEdge = (a, b) => {
      if (a === b) return;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({ source: `n${a}.md`, target: `n${b}.md` });
    };
    for (let i = 1; i < linkedN; i++) addEdge(Math.floor(rand() * Math.min(i, 20)), i);
    while (edges.length < linkedN * 3) {
      addEdge(Math.floor(rand() * linkedN), Math.floor(rand() * linkedN));
    }
    if (farOutliers) {
      for (const [id, x, y] of [
        ['p1.md', -8000, -8000],
        ['p2.md', 8000, 8000],
        ['p3.md', -8000, 8000],
        ['p4.md', 8000, -8000],
      ]) {
        nodes.push({ id, label: id, x, y, vx: 0, vy: 0 });
        pins[id] = { x, y, mode: 'exact' };
        edges.push({ source: id, target: 'n0.md' });
      }
    }
    const darkEnergy =
      gravityStrength > 0
        ? [
            {
              id: 'graphfrontier:dark-energy:g1',
              name: 'Pull',
              queries: ['tag:pull'],
              strength: gravityStrength,
              repulsion: 0,
              x: 500,
              y: 0,
            },
          ]
        : [];
    const { view } = fixture(t, {
      nodes: [
        ...nodes,
        ...darkEnergyNodes(darkEnergy).map((node) => ({
          ...node,
          x: node.meta.darkEnergy.x,
          y: node.meta.darkEnergy.y,
        })),
      ],
      edges,
      pins,
      settings: {
        repel_strength: 200,
        repel_radius: repelRadius,
        center_strength: 100,
        base_link_strength: 50,
        link_distance: 15,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    if (darkEnergy.length > 0) {
      view.plugin.data = { dark_energy: darkEnergy };
      view.plugin.parseGroupQuery = (q) =>
        q.startsWith('tag:') ? { type: 'tag', value: q.slice(4) } : null;
      view.nodeMatchesParsedGroup = (meta, rule) =>
        rule?.type === 'tag' && Array.isArray(meta?.tags) && meta.tags.includes(rule.value);
    }
    const prevX = new Float64Array(view.nodes.length);
    const prevY = new Float64Array(view.nodes.length);
    const prevDx = new Float64Array(view.nodes.length);
    const prevDy = new Float64Array(view.nodes.length);
    let rev = 0;
    let sumSp = 0;
    for (let s = 0; s < 250; s++) {
      for (let i = 0; i < view.nodes.length; i++) {
        prevX[i] = view.nodes[i].x;
        prevY[i] = view.nodes[i].y;
      }
      stepSimulation(view);
      if (s >= 220) {
        let stepRev = 0;
        for (let i = 0; i < view.nodes.length; i++) {
          const n = view.nodes[i];
          assert(Number.isFinite(n.x) && Number.isFinite(n.y), `${n.id} coordinates finite`);
          const dx = n.x - prevX[i];
          const dy = n.y - prevY[i];
          const sp = Math.hypot(dx, dy);
          sumSp += sp;
          if (sp > 0.3 && dx * prevDx[i] + dy * prevDy[i] < -0.1) stepRev += 1;
          prevDx[i] = dx;
          prevDy[i] = dy;
        }
        rev += stepRev / 30;
      }
    }
    return {
      meanSpeed: sumSp / view.nodes.length / 30,
      reversalsPerStep: rev,
    };
  };

  for (const [label, opts] of [
    ['small radius (20)', { repelRadius: 20 }],
    ['gravity strength 500', { repelRadius: 100, gravityStrength: 500 }],
    ['far pinned outliers (8000)', { repelRadius: 100, farOutliers: true }],
  ]) {
    const res = measureExtreme(opts);
    assert(
      res.meanSpeed < 0.25,
      `${label}: expected calm meanSpeed < 0.25, got ${res.meanSpeed.toFixed(3)}`
    );
    assert(
      res.reversalsPerStep < 5,
      `${label}: expected minimal direction reversals < 5/step, got ${res.reversalsPerStep.toFixed(1)}`
    );
  }
});

test('orphan_push and orphan_pushback independently tune orphan halo and linked back-reaction', (t) => {
  const measureHalo = (orphanPush) => {
    const nodes = [
      { id: 'pin0', x: 0, y: 0 },
      { id: 'm0', x: 20, y: 0 },
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `o${i}`,
        x: Math.cos((i / 12) * Math.PI * 2) * 30,
        y: Math.sin((i / 12) * Math.PI * 2) * 30,
      })),
    ];
    const { view } = fixture(t, {
      nodes,
      edges: [{ source: 'pin0', target: 'm0' }],
      pins: { pin0: { x: 0, y: 0, mode: 'exact' } },
      settings: {
        repel_strength: 80,
        repel_radius: 400,
        center_strength: 5,
        base_link_strength: 10,
        link_distance: 20,
        orphan_push: orphanPush,
        orphan_pushback: 0.31,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    for (let s = 0; s < 150; s++) stepSimulation(view);
    const orphans = view.nodes.filter((node) => node.id.startsWith('o'));
    return orphans.reduce((sum, node) => sum + Math.hypot(node.x, node.y), 0) / orphans.length;
  };

  const closeHalo = measureHalo(0.5);
  const wideHalo = measureHalo(15);
  assert(
    wideHalo > closeHalo * 1.4,
    `expected larger orphan_push halo (${wideHalo.toFixed(1)} vs ${closeHalo.toFixed(1)})`
  );

  const stepBackReaction = (orphanPushback) => {
    const nodes = [
      { id: 'm0', x: 0, y: 0 },
      { id: 'm1', x: 1000, y: 0 },
      { id: 'o0', x: -18, y: 0 },
    ];
    const { view } = fixture(t, {
      nodes,
      edges: [{ source: 'm0', target: 'm1' }],
      settings: {
        repel_strength: 120,
        repel_radius: 200,
        center_strength: 0,
        base_link_strength: 0,
        orphan_push: 5.2,
        orphan_pushback: orphanPushback,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    stepSimulation(view);
    return view.nodeById.get('m0');
  };

  const zeroPush = stepBackReaction(0);
  assert.equal(zeroPush.vx, 0, 'orphan_pushback=0 leaves linked nodes still');
  assert.equal(zeroPush.vy, 0, 'orphan_pushback=0 leaves linked nodes still on Y');

  const strongPush = stepBackReaction(1);
  assert(strongPush.vx > 0.03, `orphan_pushback=1 pushes linked node away (vx=${strongPush.vx})`);
  const clampedPush = stepBackReaction(4);
  assert.equal(clampedPush.vx, strongPush.vx, 'orphan_pushback > 1 clamps to 1');
  assert.equal(clampedPush.vy, strongPush.vy, 'orphan_pushback > 1 clamps Y velocity to 1');
});

test('raising repel_radius after min-repel packing settles smoothly without shooting orphans', (t) => {
  let seed = 101;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const nodes = [];
  const edges = [];
  const pins = {};
  for (let i = 0; i < 426; i++) {
    const id = `pin${i}`;
    const x = -2200 + Math.floor(i / 213) * 60;
    const y = ((i % 213) - 106) * 28;
    nodes.push({ id, x, y, vx: 0, vy: 0 });
    pins[id] = { x, y, mode: 'grid' };
  }
  for (let i = 0; i < 2600; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * 200;
    nodes.push({ id: `n${i}`, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0 });
  }
  for (let i = 1; i < 1600; i++) {
    edges.push({ source: `n${i}`, target: `n${Math.floor(rand() * i)}` });
  }
  const { view, settings } = fixture(t, {
    nodes,
    edges,
    pins,
    settings: {
      repel_strength: 3,
      repel_radius: 20,
      center_strength: 100,
      base_link_strength: 20,
      link_distance: 24,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });

  for (let s = 0; s < 300 && !view.layoutPaused; s++) stepSimulation(view);
  settings.repel_radius = 265;
  view.layoutPaused = false;

  let spikes = 0;
  let maxLateSpeed = 0;
  for (let s = 0; s < 400 && !view.layoutPaused; s++) {
    stepSimulation(view);
    if (s >= 200) {
      for (const node of view.nodes) {
        if (pins[node.id]) continue;
        const speed = Math.hypot(node.vx, node.vy);
        if (speed > maxLateSpeed) maxLateSpeed = speed;
        if (speed > 6) spikes += 1;
      }
    }
  }
  assert.equal(spikes, 0, `expected 0 shooting-orphan spikes > 6 px/step, got ${spikes}`);
  assert(maxLateSpeed < 3, `expected maxLateSpeed < 3 px/step, got ${maxLateSpeed.toFixed(3)}`);
});

test('orphan_contour expels orphans from hollow rings and sealed courtyards and scales standoff with orphan_push', (t) => {
  // 1. Hollow pinned ring with 200 orphans spawned inside at max center pull.
  {
    let seed = 7;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nodes = [];
    const edges = [];
    const pins = {};
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      const x = Math.cos(a) * 300;
      const y = Math.sin(a) * 300;
      nodes.push({ id: `r${i}`, x, y, vx: 0, vy: 0 });
      pins[`r${i}`] = { x, y, mode: 'exact' };
      edges.push({ source: `r${i}`, target: `r${(i + 1) % 60}` });
    }
    for (let i = 0; i < 200; i++) {
      const a = rand() * Math.PI * 2;
      const rad = Math.sqrt(rand()) * 250;
      nodes.push({ id: `o${i}`, x: Math.cos(a) * rad, y: Math.sin(a) * rad, vx: 0, vy: 0 });
    }
    const { view } = fixture(t, {
      nodes,
      edges,
      pins,
      settings: {
        repel_strength: 51,
        repel_radius: 265,
        center_strength: 100,
        orphan_push: 5.2,
        orphan_contour: true,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    let spikes = 0;
    for (let s = 0; s < 800 && !view.layoutPaused; s++) {
      stepSimulation(view);
      for (const n of view.nodes) {
        if (!pins[n.id] && Math.hypot(n.vx, n.vy) > 6 && s >= 400) spikes += 1;
      }
    }
    assert.equal(view.layoutPaused, true, 'ring scene settles to pause');
    assert.equal(spikes, 0, `expected 0 speed spikes > 6 px/step, got ${spikes}`);
    const inside = view.nodes.filter((n) => !pins[n.id] && Math.hypot(n.x, n.y) < 300).length;
    assert.equal(inside, 0, `expected 0 orphans trapped inside ring, got ${inside}`);
  }

  // 2. Four disconnected clusters in a square around origin with orphans inside courtyard.
  {
    let seed = 19;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nodes = [];
    const edges = [];
    const pins = {};
    for (const [c, [cx, cy]] of [
      [-160, -160],
      [160, -160],
      [-160, 160],
      [160, 160],
    ].entries()) {
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2;
        const r = 20 + (i % 3) * 18;
        const id = `c${c}_${i}`;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        nodes.push({ id, x, y, vx: 0, vy: 0 });
        pins[id] = { x, y, mode: 'exact' };
        if (i > 0) edges.push({ source: id, target: `c${c}_${i - 1}` });
      }
    }
    for (let i = 0; i < 160; i++) {
      nodes.push({
        id: `o${i}`,
        x: (rand() - 0.5) * 320,
        y: (rand() - 0.5) * 320,
        vx: 0,
        vy: 0,
      });
    }
    const { view } = fixture(t, {
      nodes,
      edges,
      pins,
      settings: {
        repel_strength: 51,
        repel_radius: 265,
        center_strength: 80,
        orphan_push: 5.2,
        orphan_contour: true,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    for (let s = 0; s < 800 && !view.layoutPaused; s++) stepSimulation(view);
    assert.equal(view.layoutPaused, true, 'sealed courtyard scene settles to pause');
    const inCourtyard = view.nodes.filter(
      (n) => !pins[n.id] && Math.abs(n.x) < 120 && Math.abs(n.y) < 120
    ).length;
    assert.equal(inCourtyard, 0, `expected 0 orphans inside courtyard, got ${inCourtyard}`);
  }

  // 3. Standoff distance scales with orphan_push and still keeps orphans outside when orphan_push=0.
  const runStandoff = (orphanPush) => {
    let seed = 33;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nodes = [];
    const edges = [];
    const pins = {};
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * Math.PI * 2;
      const x = Math.cos(a) * 100;
      const y = Math.sin(a) * 100;
      nodes.push({ id: `m${i}`, x, y, vx: 0, vy: 0 });
      pins[`m${i}`] = { x, y, mode: 'exact' };
      edges.push({ source: `m${i}`, target: `m${(i + 1) % 30}` });
    }
    for (let i = 0; i < 120; i++) {
      const a = rand() * Math.PI * 2;
      const r = rand() * 180;
      nodes.push({ id: `o${i}`, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0 });
    }
    const { view, settings } = fixture(t, {
      nodes,
      edges,
      pins,
      settings: {
        repel_strength: 51,
        repel_radius: 265,
        center_strength: 40,
        orphan_push: orphanPush,
        orphan_contour: true,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    for (let s = 0; s < 1000 && !view.layoutPaused; s++) stepSimulation(view);
    assert.equal(view.layoutPaused, true, `orphan_push=${orphanPush} settles to pause`);
    const orphans = view.nodes.filter((n) => !pins[n.id]);
    const minR = Math.min(...orphans.map((n) => Math.hypot(n.x, n.y)));
    const avgR = orphans.reduce((sum, n) => sum + Math.hypot(n.x, n.y), 0) / orphans.length;
    return { view, settings, minR, avgR };
  };

  const rZero = runStandoff(0);
  const rHigh = runStandoff(20);
  assert(rZero.minR > 100, `even at orphan_push=0 contour keeps orphans outside (${rZero.minR})`);
  assert(
    rHigh.avgR > rZero.avgR + 150,
    `orphan_push=20 expands standoff significantly (${rHigh.avgR.toFixed(1)} vs ${rZero.avgR.toFixed(1)})`
  );

  // 4. Toggling orphan_contour invalidates restored layout sleep signature so it wakes up.
  const sleep = captureLayoutSleep(rZero.view);
  rZero.settings.orphan_contour = false;
  assert.equal(restoreLayoutSleep(rZero.view, sleep), false, 'contour change invalidates sleep');

  // 5. Free asymmetric linked cluster with full orphan_pushback settles without feedback spikes.
  {
    let seed = 55;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nodes = [];
    const edges = [];
    for (let i = 0; i < 200; i++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * 150;
      nodes.push({ id: `m${i}`, x: Math.cos(a) * r * 1.8, y: Math.sin(a) * r * 0.7, vx: 0, vy: 0 });
      if (i > 0) edges.push({ source: `m${i}`, target: `m${Math.floor(rand() * i)}` });
    }
    for (let i = 0; i < 500; i++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * 250;
      nodes.push({ id: `o${i}`, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0 });
    }
    const { view } = fixture(t, {
      nodes,
      edges,
      settings: {
        repel_strength: 51,
        repel_radius: 265,
        center_strength: 80,
        base_link_strength: 46,
        link_distance: 24,
        orphan_push: 5.2,
        orphan_pushback: 1,
        orphan_contour: true,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    let spikes = 0;
    for (let s = 0; s < 1500 && !view.layoutPaused; s++) {
      stepSimulation(view);
      if (s >= 400) {
        for (const n of view.nodes) {
          if (Math.hypot(n.vx, n.vy) > 6) spikes += 1;
        }
      }
    }
    assert.equal(view.layoutPaused, true, 'free asymmetric cluster settles to complete pause');
    assert.equal(spikes, 0, `expected 0 spikes on free asymmetric cluster, got ${spikes}`);
  }

  // 6. Degenerate linked geometries (1 node, 2 nodes, 5 collinear nodes) stay finite and settle.
  for (const [label, pts] of [
    ['1 linked node', [{ id: 'm0', x: 50, y: -30 }]],
    [
      '2 linked nodes',
      [
        { id: 'm0', x: 0, y: 0 },
        { id: 'm1', x: 200, y: 100 },
      ],
    ],
    [
      '5 collinear linked nodes',
      [0, 1, 2, 3, 4].map((i) => ({ id: `m${i}`, x: i * 50, y: i * 50 })),
    ],
  ]) {
    const nodes = [
      ...pts,
      { id: 'o0', x: 50, y: 50, vx: 0, vy: 0 },
      { id: 'o1', x: 50, y: -30, vx: 0, vy: 0 },
    ];
    const edges =
      pts.length > 1
        ? pts.slice(1).map((p, i) => ({ source: pts[i].id, target: p.id }))
        : [{ source: 'm0', target: 'm0' }];
    const pins = Object.fromEntries(pts.map((p) => [p.id, { x: p.x, y: p.y, mode: 'exact' }]));
    const { view } = fixture(t, {
      nodes,
      edges,
      pins,
      settings: {
        repel_strength: 51,
        repel_radius: 265,
        center_strength: 30,
        orphan_push: 5.2,
        orphan_contour: true,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    for (let s = 0; s < 1000 && !view.layoutPaused; s++) stepSimulation(view);
    assert(
      view.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)),
      `${label}: finite coordinates`
    );
    assert.equal(view.layoutPaused, true, `${label}: settles cleanly to pause`);
  }
});

test('extreme compressed dense graphs settle cleanly to layoutPaused without sub-pixel oscillation loops', (t) => {
  const runExtreme = (ov) => {
    let seed = 77;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nodes = [];
    const edges = [];
    const pins = {};
    let pid = 0;
    for (let gx = -2; gx <= 2; gx++) {
      for (let gy = -2; gy <= 2; gy++) {
        const id = `p${pid++}`;
        const x = gx * 28;
        const y = gy * 28;
        nodes.push({ id, x, y, vx: 0, vy: 0 });
        pins[id] = { x, y, mode: 'grid' };
      }
    }
    for (let c = 0; c < 4; c++) {
      for (let r = -30; r <= 30; r++) {
        const id = `p${pid++}`;
        const x = (c - 1.5) * 450;
        const y = r * 28;
        nodes.push({ id, x, y, vx: 0, vy: 0 });
        pins[id] = { x, y, mode: 'grid' };
      }
    }
    const nLinked = 400;
    const nOrphans = 1600;
    for (let i = 0; i < nLinked; i++) {
      const a = rand() * Math.PI * 2;
      const rad = Math.sqrt(rand()) * 400;
      nodes.push({ id: `l${i}`, x: Math.cos(a) * rad, y: Math.sin(a) * rad, vx: 0, vy: 0 });
    }
    for (let i = 0; i < nOrphans; i++) {
      const a = rand() * Math.PI * 2;
      const rad = Math.sqrt(rand()) * 500;
      nodes.push({ id: `o${i}`, x: Math.cos(a) * rad, y: Math.sin(a) * rad, vx: 0, vy: 0 });
    }
    for (let i = 0; i < 25; i++) edges.push({ source: `p${i}`, target: `l${i % nLinked}` });
    for (let i = 1; i < nLinked; i++) {
      edges.push({ source: `l${i}`, target: `l${Math.floor(rand() * i)}` });
      if (rand() < 0.4) {
        const t2 = Math.floor(rand() * nLinked);
        if (t2 !== i) edges.push({ source: `l${i}`, target: `l${t2}` });
      }
    }
    const { view } = fixture(t, {
      nodes,
      edges,
      pins,
      settings: {
        repel_radius: 20,
        center_strength: 100,
        base_link_strength: 100,
        link_distance: 1,
        orphan_push: 20,
        orphan_pushback: 1,
        physics_steps_per_frame: 3,
        layout_autosave: false,
        ...ov,
      },
    });
    const prevDx = new Float64Array(view.nodes.length);
    const prevDy = new Float64Array(view.nodes.length);
    let rev = 0;
    let sumV = 0;
    let maxV = 0;
    let samples = 0;
    const totalSteps = 800;
    for (let step = 0; step < totalSteps && !view.layoutPaused; step++) {
      const px = step >= 760 ? view.nodes.map((n) => n.x) : null;
      const py = step >= 760 ? view.nodes.map((n) => n.y) : null;
      stepSimulation(view);
      if (step >= 760) {
        for (let i = 0; i < view.nodes.length; i++) {
          const n = view.nodes[i];
          const dx = n.x - px[i];
          const dy = n.y - py[i];
          const sp = Math.hypot(dx, dy);
          sumV += sp;
          if (sp > maxV) maxV = sp;
          if (step > 760 && sp > 0.3 && dx * prevDx[i] + dy * prevDy[i] < -0.1) rev += 1;
          prevDx[i] = dx;
          prevDy[i] = dy;
        }
        samples += 1;
      }
    }
    return {
      view,
      meanV: samples ? sumV / (samples * view.nodes.length) : 0,
      maxV,
      reversalsPerStep: samples > 1 ? rev / (samples - 1) : 0,
    };
  };

  for (const [label, ov] of [
    ['rs50 contour=false', { repel_strength: 50, orphan_contour: false }],
    ['rs200 contour=false', { repel_strength: 200, orphan_contour: false }],
    ['rs200 contour=true', { repel_strength: 200, orphan_contour: true }],
  ]) {
    const { view, meanV, maxV, reversalsPerStep } = runExtreme(ov);
    assert(
      view.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)),
      `${label}: finite coordinates`
    );
    assert(meanV < 0.05, `${label}: expected calm meanV < 0.05 (got ${meanV.toFixed(4)})`);
    assert(maxV < 1.5, `${label}: expected bounded maxV < 1.5 (got ${maxV.toFixed(4)})`);
    assert(
      reversalsPerStep < 5,
      `${label}: expected < 5 meaningful reversals/step (got ${reversalsPerStep.toFixed(2)})`
    );
  }
});

test('dense-core smooth sub-mesh matches exact pair repulsion, respects pins, and resets on kickLayoutSearch', (t) => {
  const quintic = (d, R) => {
    const r0 = Math.max(0, Math.min(R * 0.82, R - 16));
    if (d <= r0) return 1;
    if (d >= R) return 0;
    const u = (R - d) / (R - r0);
    return u * u * u * (10 + u * (-15 + 6 * u));
  };

  for (const repelRadius of [20, 80]) {
    let seed = 17;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const nodes = [];
    const edges = [];
    const pins = {};
    // Outer pins expand boxSpan so cellSize > 25 while keeping the core dense inside radius 120.
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const x = Math.cos(a) * 1400;
      const y = Math.sin(a) * 1400;
      const id = `outer${i}`;
      nodes.push({ id, x, y, vx: 0, vy: 0 });
      pins[id] = { x, y, mode: 'exact' };
    }
    // Core pin sitting inside the dense cluster to verify FIXED pins repel but stay stationary.
    nodes.push({ id: 'corePin', x: 0, y: 0, vx: 0, vy: 0 });
    pins.corePin = { x: 0, y: 0, mode: 'exact' };
    nodes.push({ id: 'nearPin', x: 10, y: 0, vx: 0, vy: 0 });

    const coreCount = 1500;
    for (let i = 0; i < coreCount; i++) {
      const a = rand() * Math.PI * 2;
      const rad = 14 + Math.sqrt(rand()) * 110;
      nodes.push({ id: `n${i}`, x: Math.cos(a) * rad, y: Math.sin(a) * rad, vx: 0, vy: 0 });
      if (i % 4 > 0 && i > 0) edges.push({ source: `n${i}`, target: `n${i - 1}` });
    }

    const settings = {
      repel_strength: 10,
      repel_radius: repelRadius,
      center_strength: 0,
      base_link_strength: 0,
      orphan_push: 5.2,
      orphan_pushback: 0.31,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    };
    const { view } = fixture(t, { nodes, edges, pins, settings });
    const snapshot = view.nodes.map((n) => ({
      x: n.x,
      y: n.y,
      fixed: !!pins[n.id],
      orphan: n.degree === 0,
      mass: 1 + Math.max(0, n.degree - 1) * 0.25,
    }));

    stepSimulation(view);

    const corePin = view.nodeById.get('corePin');
    assert.equal(corePin.x, 0, `r=${repelRadius}: core pin x remains fixed`);
    assert.equal(corePin.y, 0, `r=${repelRadius}: core pin y remains fixed`);
    assert.equal(corePin.vx, 0, `r=${repelRadius}: core pin vx remains 0`);
    assert.equal(corePin.vy, 0, `r=${repelRadius}: core pin vy remains 0`);

    const params = getPhysicsParameters(view.plugin);
    const orphanRadius = repelRadius * 1.25;
    const exAx = new Float64Array(snapshot.length);
    const exAy = new Float64Array(snapshot.length);
    for (let i = 0; i < snapshot.length; i++) {
      const a = snapshot[i];
      for (let j = i + 1; j < snapshot.length; j++) {
        const b = snapshot[j];
        if (a.fixed && b.fixed) continue;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= orphanRadius * orphanRadius || d2 < 1e-12) continue;
        const d = Math.sqrt(d2);
        const base = settings.repel_strength / (d2 + 36);
        const scaleI = a.orphan ? (b.orphan ? 1.2 : 5.2) : b.orphan ? 5.2 * 0.31 : 1;
        const scaleJ = b.orphan ? (a.orphan ? 1.2 : 5.2) : a.orphan ? 5.2 * 0.31 : 1;
        const rI = b.orphan ? orphanRadius : repelRadius;
        const rJ = a.orphan ? orphanRadius : repelRadius;
        const ux = dx / d;
        const uy = dy / d;
        const fI = Math.min(16, base * quintic(d, rI) * scaleI);
        const fJ = Math.min(16, base * quintic(d, rJ) * scaleJ);
        if (!a.fixed) {
          exAx[i] += ux * fI;
          exAy[i] += uy * fI;
        }
        if (!b.fixed) {
          exAx[j] -= ux * fJ;
          exAy[j] -= uy * fJ;
        }
      }
    }

    let dot = 0;
    let normEx = 0;
    let normSim = 0;
    for (let i = 0; i < snapshot.length; i++) {
      if (snapshot[i].fixed) continue;
      const ex = exAx[i] / snapshot[i].mass;
      const ey = exAy[i] / snapshot[i].mass;
      const [sx, sy] = invertFirstStepAccel(view.nodes[i].vx, view.nodes[i].vy, params, 3);
      dot += ex * sx + ey * sy;
      normEx += ex * ex + ey * ey;
      normSim += sx * sx + sy * sy;
    }
    const cos = dot / Math.sqrt(normEx * normSim);
    const magRatio = Math.sqrt(normSim / normEx);
    assert(cos > 0.96, `r=${repelRadius}: expected sub-mesh cos > 0.96, got ${cos.toFixed(5)}`);
    assert(
      magRatio > 0.9 && magRatio < 1.1,
      `r=${repelRadius}: expected sub-mesh magRatio in (0.90, 1.10), got ${magRatio.toFixed(4)}`
    );

    if (repelRadius === 20) {
      // Settling + kickLayoutSearch clears stale force history and wakes cleanly.
      view.plugin.getSettings().center_strength = 40;
      for (let s = 0; s < 1500 && !view.layoutPaused; s++) stepSimulation(view);
      assert.equal(view.layoutPaused, true, 'sub-mesh dense cluster reaches layoutPaused');
      const freeNode = view.nodeById.get('n0');
      const settledX = freeNode.x;
      freeNode.x = settledX + 5;
      kickLayoutSearch(view);
      assert.equal(view.layoutPaused, false);
      stepSimulation(view);
      assert.notEqual(freeNode.x, settledX + 5, 'kickLayoutSearch clears sleep & force states');
    }
  }
});

test('clipped high-stiffness pockets settle smoothly without gain-recovery limit cycles', (t) => {
  const ringNodes = (count, baseRadius, ringCount, includeTether) => {
    const nodes = [{ id: 't', x: 0.5, y: 0.2, vx: 0, vy: 0 }];
    const edges = [];
    const pins = {};
    if (includeTether) {
      nodes.push({ id: 'c', x: 0, y: 0, vx: 0, vy: 0 });
      pins.c = { x: 0, y: 0, mode: 'exact' };
      edges.push({ source: 't', target: 'c' });
    }
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const r = baseRadius + (i % ringCount) * 8;
      const id = 'p' + i;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      nodes.push({ id, x, y, vx: 0, vy: 0 });
      pins[id] = { x, y, mode: 'exact' };
      edges.push({ source: 'p' + i, target: 'p' + ((i + 1) % count) });
    }
    return { nodes, edges, pins };
  };

  for (const [label, opts] of [
    ['tethered pocket', ringNodes(240, 16, 6, true)],
    ['thick wall', ringNodes(180, 15, 6, false)],
  ]) {
    const { view } = fixture(t, {
      ...opts,
      multipliers: { t: 20 },
      settings: {
        repel_strength: 200,
        repel_radius: 265,
        center_strength: 100,
        base_link_strength: 100,
        link_distance: 1,
        orphan_push: 20,
        orphan_pushback: 1,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    let maxLateV = 0;
    for (let s = 0; s < 500 && !view.layoutPaused; s++) {
      stepSimulation(view);
      if (s >= 450) {
        const tn = view.nodeById.get('t');
        maxLateV = Math.max(maxLateV, Math.hypot(tn.vx, tn.vy));
      }
    }
    const tn = view.nodeById.get('t');
    const distFromOrigin = Math.hypot(tn.x, tn.y);
    if (label === 'tethered pocket') {
      assert.equal(view.layoutPaused, true, `${label}: expected layoutPaused within 500 steps`);
      assert.equal(tn.vx, 0);
      assert.equal(tn.vy, 0);
    } else {
      assert(
        view.layoutPaused || (maxLateV < 0.01 && distFromOrigin < 0.05),
        `${label}: expected calm equilibrium without limit cycles (paused=${view.layoutPaused}, maxLateV=${maxLateV.toFixed(5)}, r=${distFromOrigin.toFixed(4)})`
      );
    }
  }
});

test('orbit pins on movable anchors stay synchronized without self-propulsion cycles', (t) => {
  // 1. Symmetric linked ring + peer (previously lagged 1 frame behind and spiraled indefinitely).
  {
    const k = 12;
    const nodes = [
      { id: 'anchor', x: 10, y: 0 },
      { id: 'peer', x: 60, y: 0 },
    ];
    const edges = [{ source: 'anchor', target: 'peer' }];
    const orbitPins = {};
    for (let i = 0; i < k; i++) {
      const angle = (i / k) * Math.PI * 2;
      const id = 'orb' + i;
      nodes.push({ id, x: 10 + Math.cos(angle) * 24, y: Math.sin(angle) * 24 });
      edges.push({ source: 'anchor', target: id });
      orbitPins[id] = { anchor_id: 'anchor', radius: 24, angle };
    }
    const { view } = fixture(t, {
      nodes,
      edges,
      orbitPins,
      settings: {
        repel_strength: 200,
        repel_radius: 265,
        base_link_strength: 100,
        center_strength: 52,
        link_distance: 24,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    const anchor = view.nodeById.get('anchor');
    const orb0 = view.nodeById.get('orb0');
    let settledStep = 0;
    for (; settledStep < 800 && !view.layoutPaused; settledStep++) {
      stepSimulation(view);
      assert(
        Math.hypot(orb0.x - (anchor.x + 24), orb0.y - anchor.y) < 1e-8,
        'orbit satellite stays synced immediately after anchor step'
      );
    }
    assert.equal(view.layoutPaused, true, 'orbit assembly settles without limit cycle');
  }

  // 2. Asymmetric mixed main+orphan orbit assembly preserves zero net internal force.
  {
    const nodes = [
      { id: 'anchor', x: 0, y: 0 },
      { id: 'peer', x: -40, y: 0 },
      { id: 'orb_o', x: 60, y: 0 },
    ];
    const { view } = fixture(t, {
      nodes,
      edges: [{ source: 'anchor', target: 'peer' }],
      orbitPins: { orb_o: { anchor_id: 'anchor', radius: 60, angle: 0 } },
      settings: {
        repel_strength: 200,
        repel_radius: 500,
        base_link_strength: 100,
        center_strength: 10,
        link_distance: 40,
        orphan_push: 20,
        orphan_pushback: 0,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    for (let s = 0; s < 1500 && !view.layoutPaused; s++) stepSimulation(view);
    assert.equal(view.layoutPaused, true, 'asymmetric mixed orbit settles cleanly');
  }
});

test('crushed 4500-node core expands cleanly and stays fast under adaptive square-tree micro-leaves', (t) => {
  let seed = 313;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const nodes = [];
  const edges = [];
  for (let i = 0; i < 4500; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * 4;
    nodes.push({ id: `b${i}`, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0 });
    if (i > 0 && i % 5 !== 0) edges.push({ source: `b${i}`, target: `b${i - 1}` });
  }
  const { view } = fixture(t, {
    nodes,
    edges,
    settings: {
      repel_strength: 3,
      repel_radius: 20,
      center_strength: 100,
      base_link_strength: 50,
      link_distance: 1,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  let sumRBefore = 0;
  for (const n of view.nodes) sumRBefore += Math.hypot(n.x, n.y);
  stepSimulation(view);
  const t0 = performance.now();
  for (let s = 0; s < 10; s++) stepSimulation(view);
  const elapsed = performance.now() - t0;
  assert(elapsed < 350, `expected 10 crushed-ball steps under 350ms, got ${elapsed.toFixed(1)}ms`);
  let sumRAfter = 0;
  for (const n of view.nodes) {
    assert(Number.isFinite(n.x) && Number.isFinite(n.y), `${n.id} coordinates stay finite`);
    assert(Number.isFinite(n.vx) && Number.isFinite(n.vy), `${n.id} velocity stays finite`);
    sumRAfter += Math.hypot(n.x, n.y);
  }
  assert(sumRAfter > sumRBefore, 'crushed core expands cleanly');
});

test('sleep-aware square-tree wakes stationary sleepers when an approaching node enters repel_radius', (t) => {
  const nodes = [];
  const edges = [];
  const pins = {};
  for (let i = 0; i < 120; i++) {
    const row = Math.floor(i / 10);
    const col = i % 10;
    const id = `s${i}`;
    nodes.push({ id, x: -400 + col * 24, y: row * 24 });
    if (col > 0) edges.push({ source: `s${i - 1}`, target: id });
    if (row > 0) edges.push({ source: `s${i - 10}`, target: id });
  }
  const intruder = { id: 'intruder', x: 600, y: 0 };
  nodes.push(intruder);
  pins.s0 = { x: -400, y: 0, mode: 'exact' };
  const { view } = fixture(t, {
    nodes,
    edges,
    pins,
    settings: {
      repel_strength: 120,
      repel_radius: 150,
      center_strength: 0,
      base_link_strength: 20,
      link_distance: 24,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  for (let s = 0; s < 800 && !view.layoutPaused; s++) stepSimulation(view);
  assert.equal(view.layoutPaused, true, 'cluster settles to pause before intrusion');

  const target = view.nodeById.get('s9');
  const beforeX = target.x;
  const beforeY = target.y;
  const intrNode = view.nodeById.get('intruder');
  view.dragNodeId = intrNode.id;
  intrNode.x = beforeX + 25;
  intrNode.y = beforeY;
  view.layoutPaused = false;
  for (let s = 0; s < 5; s++) stepSimulation(view);
  view.dragNodeId = null;
  assert(
    Math.hypot(target.x - beforeX, target.y - beforeY) > 0.1 ||
      Math.hypot(target.vx, target.vy) > 0.05,
    'stationary sleeper wakes and recoils when dragged node approaches within repel_radius'
  );
});

test('discrete relaxation speed profiles (1-5) scale progress monotonically and reach matching equilibrium', (t) => {
  const { nodes, edges } = randomGraph(120, 29);
  const displacedBySpeed = [];

  for (const speed of [1, 2, 3, 4, 5]) {
    const startNodes = nodes.map((n) => ({ ...n, x: n.x * 0.25, y: n.y * 0.25 }));
    const { view } = fixture(t, {
      nodes: startNodes,
      edges,
      settings: {
        repel_strength: 160,
        repel_radius: 400,
        base_link_strength: 20,
        link_distance: 24,
        center_strength: 40,
        physics_steps_per_frame: speed,
        layout_autosave: false,
      },
    });
    for (let s = 0; s < 15; s++) stepSimulation(view);
    const avgTravel =
      view.nodes.reduce(
        (sum, n, idx) => sum + Math.hypot(n.x - startNodes[idx].x, n.y - startNodes[idx].y),
        0
      ) / view.nodes.length;
    displacedBySpeed.push(avgTravel);
  }

  for (let i = 1; i < displacedBySpeed.length; i++) {
    assert(
      displacedBySpeed[i] > displacedBySpeed[i - 1],
      `expected speed ${i + 1} (${displacedBySpeed[i].toFixed(2)}) > speed ${i} (${displacedBySpeed[i - 1].toFixed(2)})`
    );
  }

  const small = randomGraph(40, 29);
  const equilibriumRms = [];
  for (const speed of [1, 3, 5]) {
    const { view } = fixture(t, {
      nodes: small.nodes.map((n) => ({ ...n, x: n.x * 0.4, y: n.y * 0.4 })),
      edges: small.edges,
      settings: {
        repel_strength: 120,
        repel_radius: 300,
        base_link_strength: 30,
        link_distance: 24,
        center_strength: 60,
        physics_steps_per_frame: speed,
        layout_autosave: false,
      },
    });
    for (let s = 0; s < 5000 && !view.layoutPaused; s++) stepSimulation(view);
    assert.equal(view.layoutPaused, true, `speed=${speed} settles cleanly`);
    equilibriumRms.push(
      Math.sqrt(view.nodes.reduce((sum, n) => sum + n.x * n.x + n.y * n.y, 0) / view.nodes.length)
    );
  }
  const minRms = Math.min(...equilibriumRms);
  const maxRms = Math.max(...equilibriumRms);
  assert(
    maxRms - minRms < minRms * 0.08,
    `expected speeds 1-5 to share equilibrium RMS (${equilibriumRms.map((v) => v.toFixed(1)).join(', ')})`
  );
});

test('kickLayoutSearch preserves forward momentum boost during slider drags without stop-start jumps', (t) => {
  const { nodes, edges } = randomGraph(200, 73);
  const { view, settings } = fixture(t, {
    nodes,
    edges,
    settings: {
      repel_strength: 120,
      repel_radius: 500,
      center_strength: 1,
      base_link_strength: 20,
      link_distance: 24,
      physics_steps_per_frame: 5,
      layout_autosave: false,
    },
  });
  for (let i = 0; i < 10; i++) stepSimulation(view);

  const trace = [];
  for (let f = 0; f < 20; f++) {
    if (f < 16 && f % 4 === 0) {
      settings.center_strength = Math.min(100, 1 + (f + 4) * 6);
      kickLayoutSearch(view);
    }
    const px = view.nodes.map((n) => n.x);
    const py = view.nodes.map((n) => n.y);
    stepSimulation(view);
    let meanStep = 0;
    for (let i = 0; i < view.nodes.length; i++) {
      meanStep += Math.hypot(view.nodes[i].x - px[i], view.nodes[i].y - py[i]);
    }
    trace.push(meanStep / view.nodes.length);
  }
  for (let i = 1; i < trace.length; i++) {
    assert(
      trace[i] > trace[i - 1] * 0.6,
      `expected smooth slider transition at step ${i}: prev=${trace[i - 1].toFixed(3)}, cur=${trace[i].toFixed(3)}`
    );
  }
});

test('stepDisplayMask smoothly closes visual lag, syncs orbits, stops when settled, and honors external moves', (t) => {
  const { view } = fixture(t, {
    nodes: [
      { id: 'anchor', x: 300, y: 0 },
      { id: 'orb', x: 340, y: 0 },
    ],
    edges: [{ source: 'anchor', target: 'orb' }],
    orbitPins: { orb: { anchor_id: 'anchor', radius: 40, angle: 0 } },
    settings: {
      repel_strength: 3,
      center_strength: 100,
      base_link_strength: 0,
      physics_steps_per_frame: 3,
      layout_autosave: false,
    },
  });
  const anchor = view.nodeById.get('anchor');
  const orb = view.nodeById.get('orb');

  stepSimulation(view);
  const afterStepX = anchor.x;
  assert(afterStepX < 300 && afterStepX > 290, 'single step applies light visual mask');
  assert.equal(orb.x, afterStepX + 40, 'orbit satellite matches display position');

  // Visual mask glides toward target st.px without re-running physics.
  const movedMask = stepDisplayMask(view);
  assert.equal(movedMask, true);
  assert(anchor.x < afterStepX, 'display mask advances toward physics target');
  assert.equal(orb.x, anchor.x + 40, 'stepDisplayMask keeps orbit synced');

  // Repeated display-mask calls converge to st.px and then return false.
  let guard = 0;
  while (stepDisplayMask(view) && guard < 120) guard++;
  assert(guard < 120, 'display mask reaches target cleanly');
  assert.equal(stepDisplayMask(view), false);
  const settledVisualX = anchor.x;

  // External node repositioning resets internal state cleanly without snapping back.
  anchor.x = 123;
  assert.equal(stepDisplayMask(view), false);
  assert.equal(anchor.x, 123);
  assert.notEqual(settledVisualX, 123);
});

test('fixed light visual smoothing ignores obsolete damping values and preserves deterministic parity', (t) => {
  const { nodes, edges } = randomGraph(80, 17);
  const runWithDamping = (dampingValue) => {
    const { view } = fixture(t, {
      nodes: nodes.map((n) => ({ ...n })),
      edges,
      settings: {
        repel_strength: 120,
        repel_radius: 300,
        center_strength: 52,
        base_link_strength: 46,
        link_distance: 24,
        damping: dampingValue,
        physics_steps_per_frame: 1,
        layout_autosave: false,
      },
    });
    const params = getPhysicsParameters(view.plugin);
    assert.equal(params.maskRetention, 0.716);
    assert.equal(params.maskGain, 0.116);
    for (let s = 0; s < 60; s++) stepSimulation(view);
    return view.nodes.map((n) => [n.x, n.y, n.vx, n.vy]);
  };

  assert.deepEqual(runWithDamping(0.01), runWithDamping(0.9));
});

test('orphan center pull activates only with repel enabled while linked nodes always respond to center_strength', (t) => {
  const runScenario = (repelStrength) => {
    const { view } = fixture(t, {
      nodes: [
        { id: 'orphan', x: 100, y: 0 },
        { id: 'a', x: 100, y: 500 },
        { id: 'b', x: 120, y: 500 },
      ],
      edges: [{ source: 'a', target: 'b' }],
      settings: {
        repel_strength: repelStrength,
        repel_radius: 20,
        center_strength: 100,
        base_link_strength: 0,
        physics_steps_per_frame: 3,
        layout_autosave: false,
      },
    });
    stepSimulation(view);
    return {
      orphanX: view.nodeById.get('orphan').x,
      linkedX: view.nodeById.get('a').x,
    };
  };

  const noRepel = runScenario(0);
  assert.equal(noRepel.orphanX, 100, 'orphan stays fixed when repel_strength=0');
  assert(noRepel.linkedX < 100, 'linked node moves to center even when repel_strength=0');

  const withRepel = runScenario(3);
  assert(withRepel.orphanX < 100, 'orphan moves to center when repel_strength > 0');
});

test('per-node orbit radius scales strictly monotonically across 1-100 and updates only target anchor', (t) => {
  const orbitPins = {
    childA1: { anchor_id: 'anchorA', radius: 30, angle: 0, distance: 48 },
    childA2: { anchor_id: 'anchorA', radius: 30, angle: Math.PI, distance: 48 },
    childB1: { anchor_id: 'anchorB', radius: 30, angle: 0, distance: 48 },
  };
  const { view } = fixture(t, {
    nodes: [
      { id: 'anchorA', x: 0, y: 0 },
      { id: 'childA1', x: 30, y: 0 },
      { id: 'childA2', x: -30, y: 0 },
      { id: 'anchorB', x: 500, y: 0 },
      { id: 'childB1', x: 530, y: 0 },
    ],
    edges: [
      { source: 'anchorA', target: 'childA1' },
      { source: 'anchorA', target: 'childA2' },
      { source: 'anchorB', target: 'childB1' },
    ],
    orbitPins,
    settings: { link_distance: 45, layout_autosave: false },
  });
  const { plugin } = view;
  plugin.data = { pins: {}, orbit_pins: orbitPins };
  plugin.schedulePersist = () => {};
  plugin.renderAllViews = () => {};

  for (const count of [2, 12]) {
    let prev = 0;
    for (const d of [5, 25, 48, 75, 100]) {
      const r = getOrbitRadiusForAnchor(plugin, count, d);
      assert(r > prev, `count=${count} d=${d}: radius ${r} > ${prev}`);
      prev = r;
    }
  }

  recomputeOrbitRadii(view, 'anchorA', 85);
  const expectedRadiusA = getOrbitRadiusForAnchor(plugin, 2, 85);
  assert.equal(plugin.data.orbit_pins.childA1.distance, 85);
  assert.equal(plugin.data.orbit_pins.childA1.radius, expectedRadiusA);
  assert(Math.abs(view.nodeById.get('childA1').x - expectedRadiusA) < 1e-8);
  assert.equal(plugin.data.orbit_pins.childB1.distance, 48);
  assert.equal(plugin.data.orbit_pins.childB1.radius, 30);
});
