import {
  TWO_PI,
  DEFAULT_DATA,
  ORBIT_DISTANCE_MIN,
  ORBIT_DISTANCE_MAX,
  DEFAULT_ORBIT_DISTANCE,
} from './constants.js';
import { getDarkEnergyTargets, applyDarkEnergyForce } from './dark-energy.js';
import { pulseForce, activePulseWaves, pulseFront } from './effects.js';

const layoutAutosaveStates = new WeakMap();
const layoutSleepStates = new WeakMap();
const layoutSleepSignatures = new WeakMap();
const layoutPhysStates = new WeakMap();

function normalizeLayoutSleep(value) {
  return Object.fromEntries(
    Object.entries(value && typeof value === 'object' ? value : {})
      .filter(
        ([, state]) =>
          state?.version === 1 && typeof state.signature === 'string' && Array.isArray(state.nodes)
      )
      .map(([scope, state]) => [
        scope,
        {
          version: 1,
          signature: state.signature,
          nodes: [...new Set(state.nodes.filter((id) => typeof id === 'string'))],
        },
      ])
  );
}

// Exact context, not just zero velocity: explicit saves also stop moving nodes.
function cachedNodeMultiplier(plugin, id, values, context) {
  if (!values.has(id)) values.set(id, plugin.getNodeMultiplier(id, context));
  return values.get(id);
}

// The default collator orders exactly like String#localeCompare without arguments, so
// saved signatures stay comparable; sort keys are built once per item.
const signatureCollator = new Intl.Collator();
function sortedByKey(items, key) {
  const keyed = items.map((item) => [key(item), item]);
  keyed.sort((a, b) => signatureCollator.compare(a[0], b[0]));
  return keyed.map((entry) => entry[1]);
}

// Hide-mode groups stay in physics while they are absent from drawing.
function getPhysicsVisibleNodeIds(view) {
  return typeof view.getPhysicsVisibleNodeIds === 'function'
    ? view.getPhysicsVisibleNodeIds()
    : view.getFilterVisibleNodeIds();
}

const physicsVisibilityStates = new WeakMap();

function isPhysicsVisible(view, visible, node) {
  return (
    (!(visible instanceof Set) || visible.has(node.id)) &&
    !(view.plugin.data?.dark_energy?.length && node.meta?.darkEnergy)
  );
}

function physicsVisibleIds(view, visible = getPhysicsVisibleNodeIds(view)) {
  const ids = new Set();
  for (const node of view.nodes) {
    if (isPhysicsVisible(view, visible, node)) ids.add(node.id);
  }
  return ids;
}

// Record the current physics subset without waking, e.g. after restoring sleep.
function resetPhysicsVisibilityBaseline(view) {
  physicsVisibilityStates.set(view, physicsVisibleIds(view));
}

// Keep surviving sleepers; changed forces wake only those that need to react.
function wakeOnPhysicsVisibilityChange(view) {
  const filter = getPhysicsVisibleNodeIds(view);
  const state = physicsVisibilityStates.get(view);
  // Allocation-free when unchanged, including an in-place Set edit or null/all transition.
  if (state) {
    let count = 0;
    let same = true;
    for (const node of view.nodes) {
      if (!isPhysicsVisible(view, filter, node)) continue;
      count += 1;
      if (!state.has(node.id)) {
        same = false;
        break;
      }
    }
    if (same && count === state.size) return false;
  }
  const visible = physicsVisibleIds(view, filter);
  physicsVisibilityStates.set(view, visible);
  if (!state) return false;
  const sleepers = layoutSleepStates.get(view);
  const phys = layoutPhysStates.get(view);
  for (const node of view.nodes) {
    if (visible.has(node.id) && !state.has(node.id)) {
      sleepers?.delete(node);
      phys?.delete(node);
    }
  }
  // Rebuild source forces, degrees, masses and orphan partitions for the new subset.
  physicsCaches.delete(view);
  layoutSleepSignatures.delete(view);
  view.pendingLayoutSleepRestore = null;
  view.layoutEditVersion = (view.layoutEditVersion || 0) + 1;
  view.layoutStillFrames = 0;
  view.layoutAutosaveDirty = true;
  view.layoutPaused = false;
  return true;
}

function layoutSleepSignature(view, multipliers = new Map(), multiplierContext = {}) {
  const settings = view.plugin.getSettings();
  const visible = getPhysicsVisibleNodeIds(view);
  const targets = getDarkEnergyTargets(view);
  return JSON.stringify([
    [
      'repel_strength',
      'repel_radius',
      'orphan_contour',
      'orphan_push',
      'orphan_pushback',
      'center_strength',
      'base_link_strength',
      'link_distance',
    ].map((key) => settings[key]),
    sortedByKey(
      view.nodes.map((node) => [
        node.id,
        node.x,
        node.y,
        view.plugin.getPin(node.id),
        view.plugin.getOrbitPin(node.id),
        cachedNodeMultiplier(view.plugin, node.id, multipliers, multiplierContext),
      ]),
      (entry) => entry[0]
    ),
    sortedByKey(
      view.edges.map((edge) => [edge.source, edge.target].sort()),
      (pair) => JSON.stringify(pair)
    ),
    visible instanceof Set ? [...visible].sort() : null,
    view.plugin.data?.dark_energy || [],
    sortedByKey(
      [...targets].map(([id, entries]) => [
        id,
        entries.map(({ item, matches }) => [item.id, matches]),
      ]),
      (entry) => entry[0]
    ),
  ]);
}

function captureLayoutSleep(view) {
  if (!view.layoutPaused) return null;
  const signature = layoutSleepSignature(view);
  if (signature !== layoutSleepSignatures.get(view)) return null;
  const states = layoutSleepStates.get(view);
  const nodes = view.nodes
    .filter(
      (node) =>
        states?.get(node) >= 8 &&
        node.vx === 0 &&
        node.vy === 0 &&
        node.id !== view.dragNodeId &&
        !view.dragSelectionOffsets?.has(node.id)
    )
    .map((node) => node.id)
    .sort();
  return nodes.length ? { version: 1, signature, nodes } : null;
}

function restoreLayoutSleep(view, state) {
  if (state?.version !== 1 || state.signature !== layoutSleepSignature(view)) return false;
  const states = new WeakMap();
  for (const id of state.nodes) {
    const node = view.nodeById.get(id);
    if (node && node.vx === 0 && node.vy === 0) states.set(node, 8);
  }
  layoutSleepStates.set(view, states);
  layoutSleepSignatures.set(view, state.signature);
  return true;
}

function copyLayoutSleepState(view, oldNode, node) {
  const states = layoutSleepStates.get(view);
  const frames = oldNode && states?.get(oldNode);
  if (frames !== undefined) states.set(node, frames);
  const physStates = layoutPhysStates.get(view);
  const phys = oldNode && physStates?.get(oldNode);
  if (phys !== undefined) physStates.set(node, { ...phys });
}

// Pausing physics must not pause persistence or discard pending layout changes.
function stepLayoutAutosave(view, moving = false) {
  if (view.layoutAutosaveBatch) {
    view.layoutAutosaveBatch.moving ||= moving;
    return;
  }
  if (
    !view.layoutAutosaveDirty ||
    !view.plugin.getSettings().layout_autosave ||
    view.isSearchFilled() ||
    view.dragNodeId ||
    (view.dragSelectionOffsets instanceof Map && view.dragSelectionOffsets.size > 0)
  ) {
    view.layoutStillFrames = 0;
    return;
  }

  view.layoutStillFrames = moving ? 0 : Math.min(8, view.layoutStillFrames + 1);
  if (view.layoutStillFrames < 8) return;

  let state = layoutAutosaveStates.get(view);
  if (!state) {
    state = { inFlight: false, retryAtMs: 0 };
    layoutAutosaveStates.set(view, state);
  }
  if (state.inFlight || Date.now() < state.retryAtMs) return;

  state.inFlight = true;
  void (async () => {
    try {
      // The save owner acknowledges dirty only after successfully persisting unchanged state.
      await view.saveCurrentLayout({ silent: true });
    } catch {
      // Keep failed saves retryable without an unhandled rejection in the animation loop.
    } finally {
      state.inFlight = false;
      state.retryAtMs = Date.now() + 1000;
      view.scheduleLayoutAutosave?.();
    }
  })();
}

function getLayoutAutosaveDelay(view) {
  const state = layoutAutosaveStates.get(view);
  if (state?.inFlight) return null;
  return view.layoutStillFrames < 8
    ? 1000 / 60
    : Math.max(1000 / 60, (state?.retryAtMs || 0) - Date.now());
}

// Simulation restart marker used after manual layout-changing actions.
function kickLayoutSearch(view) {
  layoutSleepStates.delete(view);
  layoutSleepSignatures.delete(view);
  const physStates = layoutPhysStates.get(view);
  if (physStates && Array.isArray(view.nodes)) {
    for (const node of view.nodes) {
      const st = physStates.get(node);
      if (st && st.stepScale < 1) st.stepScale = 1;
    }
  }
  view.pendingLayoutSleepRestore = null;
  view.layoutStillFrames = 0;
  view.layoutAutosaveDirty = true;
  view.layoutPaused = false;
}

// Size-independent movement profiles for Physics speed 1..5:
// - Levels 1..2 scale down both base relaxation and aligned flight (unconditionally stable).
// - Level 3 is the 1.0x reference.
// - Levels 4..5 keep near-equilibrium baseScale at 1.0x (preventing dense-core boiling)
//   and widen only aligned flight ceiling and ramp on sustained high-force flight.
const SPEED_PROFILES = [
  null,
  {
    baseScale: 0.3,
    flightCapScale: 0.3,
    flightBoostMax: 3.5,
    flightRamp: 1.12,
    maskSpringScale: 0.72,
  },
  {
    baseScale: 0.6,
    flightCapScale: 0.6,
    flightBoostMax: 3.8,
    flightRamp: 1.15,
    maskSpringScale: 0.88,
  },
  {
    baseScale: 1.0,
    flightCapScale: 1.0,
    flightBoostMax: 4.5,
    flightRamp: 1.18,
    maskSpringScale: 1.0,
  },
  {
    baseScale: 1.0,
    flightCapScale: 2.1,
    flightBoostMax: 7.0,
    flightRamp: 1.26,
    maskSpringScale: 1.0,
  },
  {
    baseScale: 1.0,
    flightCapScale: 3.8,
    flightBoostMax: 10.5,
    flightRamp: 1.36,
    maskSpringScale: 1.0,
  },
];
const MAX_FLIGHT_STEP_CAP = 45;

// Fixed light visual smoothing equivalent to previous 0.18 default.
const DEFAULT_MASK_RETENTION = 0.716;
const DEFAULT_MASK_GAIN = 0.116;

// Force parameters from the layout settings.
function getPhysicsParameters(plugin) {
  const settings = plugin.getSettings();
  const repelStrength = settings.repel_strength * 1;
  const centerSetting = Number(settings.center_strength) || 0;
  const linkSetting = Number(settings.base_link_strength) || 0;
  const repelLoad = Math.max(0, repelStrength / 60 - 1);
  const centerLoad = Math.max(0, centerSetting / 60 - 1);
  const linkLoad = Math.max(0, linkSetting / 60 - 1);
  const stiffnessScale = 1 / Math.sqrt(1 + repelLoad * 1.1 + centerLoad * 0.7 + linkLoad * 0.5);
  const stepGain = 11.5 * stiffnessScale;
  const repelRadiusClamped = plugin.clampNumber(
    settings.repel_radius,
    20,
    1000,
    DEFAULT_DATA.settings.repel_radius
  );
  const maxDiscreteStep = Math.max(2.4, Math.min(7.5, repelRadiusClamped * 0.14) * stiffnessScale);
  const maxAlignedStep = Math.min(
    18,
    Math.max(10, maxDiscreteStep * 3.0, repelRadiusClamped * 0.4)
  );
  const maskRetention = DEFAULT_MASK_RETENTION;
  const maskGain = DEFAULT_MASK_GAIN;
  return {
    repelStrength,
    centerStrength: centerSetting * 0.000025,
    baseLinkStrength: linkSetting * 0.00015,
    linkDistance: plugin.clampNumber(
      settings.link_distance,
      1,
      50,
      DEFAULT_DATA.settings.link_distance
    ),
    repelRadius: plugin.clampNumber(
      settings.repel_radius,
      20,
      1000,
      DEFAULT_DATA.settings.repel_radius
    ),
    orphanContour: !!settings.orphan_contour,
    orphanPush: plugin.clampNumber(settings.orphan_push, 0, 20, DEFAULT_DATA.settings.orphan_push),
    orphanPushback: plugin.clampNumber(
      settings.orphan_pushback,
      0,
      1,
      DEFAULT_DATA.settings.orphan_pushback
    ),
    orphanRadiusScale: 1.25,
    maxCenterForce: 1.6,
    maxSpeed: 26,
    stepGain,
    maxDiscreteStep,
    maxAlignedStep,
    maskRetention,
    maskGain,
    settleVelocityEps: 0.01,
    settleAccelEps: 0.015,
    stepsPerFrame: Math.round(
      plugin.clampNumber(
        settings.physics_steps_per_frame,
        1,
        5,
        DEFAULT_DATA.settings.physics_steps_per_frame
      )
    ),
  };
}

// Per-node flags of one simulation step.
const FIXED = 1;
const ORBIT = 2;
const ORPHAN = 4;
const PINNED = 8;
const DRAGGED = 16;

const CORE_SOFT_EPS = 6;
const CORE_SOFT_EPS2 = CORE_SOFT_EPS * CORE_SOFT_EPS;
const INV_CORE_SOFT_EPS2 = 1 / CORE_SOFT_EPS2;
const MAX_REPEL_FORCE = 16;
const MAX_SPRING_FORCE = 20;
const DEGREE_MASS_FACTOR = 0.25;
const ORPHAN_REPEL_SCALE = 1.2;

function linkPairs(
  structure,
  bodyRoot,
  xs,
  ys,
  multipliers,
  baseLinkStrength,
  linkDistance,
  ax,
  ay
) {
  const { edgeSource, edgeTarget, edgeCount } = structure;
  for (let e = 0; e < edgeCount; e++) {
    const s = edgeSource[e];
    const t = edgeTarget[e];
    const rootS = bodyRoot[s];
    const rootT = bodyRoot[t];
    if (rootS === rootT) continue;
    const dx = xs[t] - xs[s];
    const dy = ys[t] - ys[s];
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const edgeMultiplier = Math.max(multipliers[s], multipliers[t]);
    const stretch = dist - linkDistance;
    const springForceRaw = baseLinkStrength * edgeMultiplier * stretch;
    const springForce = Math.max(-MAX_SPRING_FORCE, Math.min(MAX_SPRING_FORCE, springForceRaw));
    const fx = (dx / dist) * springForce;
    const fy = (dy / dist) * springForce;
    if (rootS >= 0) {
      ax[rootS] += fx;
      ay[rootS] += fy;
    }
    if (rootT >= 0) {
      ax[rootT] -= fx;
      ay[rootT] -= fy;
    }
  }
}

const physicsCaches = new WeakMap();
const FIELD_GRID_SIZE = 128;
const FIELD_GRID_BITS = 7;
const FIELD_SUB_SIZE = 64;
const FIELD_SUB_BITS = 6;
const FIELD_LUT_SIZE = 2048;
const FIELD_NEAR_LUT_SIZE = 256;
const FIELD_RAD_TAB_SIZE = 512;
const FIELD_MESH_MIN_CELLS = 2.5;
const FIELD_SHORT_CELLS = 2.0;
const SMALL_DIRECT_MAX_NODES = 96;
const CASCADE_MAX_DEPTH = 3;
const CASCADE_CELL_DENSE = 8;
const CASCADE_WIN_DENSE = 48;
const CASCADE_MIN_NODES = 32;
const CASCADE_MIN_CELL_PX = 2.5;

function createFftTable(size, bits) {
  const bitRev = new Int32Array(size);
  const twCos = new Float64Array(size / 2);
  const twSin = new Float64Array(size / 2);
  for (let i = 0; i < size; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = r;
  }
  for (let k = 0; k < size / 2; k++) {
    const angle = (-TWO_PI * k) / size;
    twCos[k] = Math.cos(angle);
    twSin[k] = Math.sin(angle);
  }
  return { size, bits, mask: size - 1, cells: size * size, bitRev, twCos, twSin };
}

const FFT_TABLES = {
  128: createFftTable(FIELD_GRID_SIZE, FIELD_GRID_BITS),
  64: createFftTable(FIELD_SUB_SIZE, FIELD_SUB_BITS),
};

// In-place power-of-2 Radix-4 + Radix-2 FFT at offset to avoid temporary slice allocations.
function fft1dOff(re, im, off, inv, tbl) {
  const { size, bitRev, twCos, twSin } = tbl;
  for (let i = 0; i < size; i++) {
    const j = bitRev[i];
    if (i < j) {
      const oi = off + i;
      const oj = off + j;
      let t = re[oi];
      re[oi] = re[oj];
      re[oj] = t;
      t = im[oi];
      im[oi] = im[oj];
      im[oj] = t;
    }
  }
  const sign = inv ? -1 : 1;
  for (let i = off; i < off + size; i += 4) {
    const r0 = re[i];
    const i0 = im[i];
    const r1 = re[i + 1];
    const i1 = im[i + 1];
    const r2 = re[i + 2];
    const i2 = im[i + 2];
    const r3 = re[i + 3];
    const i3 = im[i + 3];
    const ar0 = r0 + r1;
    const ai0 = i0 + i1;
    const ar1 = r0 - r1;
    const ai1 = i0 - i1;
    const br0 = r2 + r3;
    const bi0 = i2 + i3;
    const br1 = r2 - r3;
    const bi1 = i2 - i3;
    const tr = bi1 * sign;
    const ti = -br1 * sign;
    re[i] = ar0 + br0;
    im[i] = ai0 + bi0;
    re[i + 2] = ar0 - br0;
    im[i + 2] = ai0 - bi0;
    re[i + 1] = ar1 + tr;
    im[i + 1] = ai1 + ti;
    re[i + 3] = ar1 - tr;
    im[i + 3] = ai1 - ti;
  }
  for (let half = 4, step = size >> 3; half < size; half <<= 1, step >>= 1) {
    const len = half << 1;
    for (let i = off; i < off + size; i += len) {
      for (let j = 0, tw = 0; j < half; j++, tw += step) {
        const wRe = twCos[tw];
        const wIm = sign * twSin[tw];
        const a = i + j;
        const b = a + half;
        const vRe = re[b] * wRe - im[b] * wIm;
        const vIm = re[b] * wIm + im[b] * wRe;
        re[b] = re[a] - vRe;
        im[b] = im[a] - vIm;
        re[a] += vRe;
        im[a] += vIm;
      }
    }
  }
  if (inv) {
    const invG = 1 / size;
    for (let i = off; i < off + size; i++) {
      re[i] *= invG;
      im[i] *= invG;
    }
  }
}

function fft2d(re, im, inv, rowR, rowI, tbl) {
  const { size } = tbl;
  for (let y = 0; y < size; y++) {
    fft1dOff(re, im, y * size, inv, tbl);
  }
  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) {
      const idx = y * size + x;
      rowR[y] = re[idx];
      rowI[y] = im[idx];
    }
    fft1dOff(rowR, rowI, 0, inv, tbl);
    for (let y = 0; y < size; y++) {
      const idx = y * size + x;
      re[idx] = rowR[y];
      im[idx] = rowI[y];
    }
  }
}

// C^2 quintic smoothstep taper from 1 inside r0 to 0 at radius, avoiding boundary cliffs.
function quinticTaper(r, r0, radius) {
  if (r <= r0) return 1;
  if (r >= radius) return 0;
  const u = (radius - r) / (radius - r0);
  return u * u * u * (10 + u * (-15 + 6 * u));
}

// Sample a radial potential onto the periodic TSC grid and return an angle-averaged force evaluator.
function compileTscPotentialKernel(level, potTab, nRad, dr, cutoffR, cellSize, shortR, channel) {
  const { tbl, tmpSpat, tmpIm, rowR, rowI } = level;
  const { size, mask } = tbl;
  const { kFreq, selfK } = channel;
  const half = size / 2;
  tmpSpat.fill(0);
  kFreq.fill(0);
  for (let y = 0; y < size; y++) {
    const dy = (y <= half ? y : y - size) * cellSize;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const dx = (x <= half ? x : x - size) * cellSize;
      const r = Math.sqrt(dx * dx + dy * dy);
      if (r >= cutoffR) continue;
      const pos = r / dr;
      const idx = Math.min(nRad - 1, pos | 0);
      const frac = pos - idx;
      const v = potTab[idx] * (1 - frac) + potTab[idx + 1] * frac;
      tmpSpat[row + x] = v;
      kFreq[row + x] = v;
    }
  }
  selfK[0] = tmpSpat[0];
  selfK[1] = tmpSpat[1];
  selfK[2] = tmpSpat[2];
  selfK[3] = tmpSpat[size + 1];
  selfK[4] = tmpSpat[size + 2];
  selfK[5] = tmpSpat[2 * size + 2];

  const win = Math.ceil(shortR / cellSize) + 3;
  const span = 2 * win + 1;
  const needConv = span * span;
  if (!level.convScratch || level.convScratch.length < needConv) {
    level.convScratch = new Float64Array(needConv);
  }
  const conv = level.convScratch;
  const wA = [0.125, 0.75, 0.125];
  for (let Y = -win; Y <= win; Y++) {
    for (let X = -win; X <= win; X++) {
      let v = 0;
      for (let ay = -1; ay <= 1; ay++) {
        const row = ((Y - ay) & mask) * size;
        for (let ax = -1; ax <= 1; ax++) {
          v += wA[ax + 1] * wA[ay + 1] * tmpSpat[row + ((X - ax) & mask)];
        }
      }
      conv[(Y + win) * span + X + win] = v;
    }
  }
  tmpIm.fill(0);
  fft2d(kFreq, tmpIm, false, rowR, rowI, tbl);

  return (r) => {
    if (r <= 1e-6) return 0;
    let fSum = 0;
    for (let a = 0; a < 2; a++) {
      const ux = a === 0 ? 1 : Math.SQRT1_2;
      const uy = a === 0 ? 0 : Math.SQRT1_2;
      const gx = (r * ux) / cellSize;
      const gy = (r * uy) / cellSize;
      const ix = Math.floor(gx + 0.5);
      const iy = Math.floor(gy + 0.5);
      const dx = gx - ix;
      const dy = gy - iy;
      const wx0 = 0.5 * (0.5 - dx) * (0.5 - dx);
      const wx1 = 0.75 - dx * dx;
      const wx2 = 0.5 * (0.5 + dx) * (0.5 + dx);
      const wy0 = 0.5 * (0.5 - dy) * (0.5 - dy);
      const wy1 = 0.75 - dy * dy;
      const wy2 = 0.5 * (0.5 + dy) * (0.5 + dy);
      const dwx0 = dx - 0.5;
      const dwx1 = -2 * dx;
      const dwx2 = dx + 0.5;
      const dwy0 = dy - 0.5;
      const dwy1 = -2 * dy;
      const dwy2 = dy + 0.5;
      let dUdx = 0;
      let dUdy = 0;
      for (let by = -1; by <= 1; by++) {
        const wy = by === -1 ? wy0 : by === 0 ? wy1 : wy2;
        const dwy = by === -1 ? dwy0 : by === 0 ? dwy1 : dwy2;
        const row = (iy + by + win) * span + win + ix;
        const v0 = conv[row - 1];
        const v1 = conv[row];
        const v2 = conv[row + 1];
        dUdx += (dwx0 * v0 + dwx1 * v1 + dwx2 * v2) * wy;
        dUdy += (wx0 * v0 + wx1 * v1 + wx2 * v2) * dwy;
      }
      fSum += (-dUdx * ux - dUdy * uy) / cellSize;
    }
    return fSum * 0.5;
  };
}

function convolveDualRealFft(level, kMainRe, kOrphRe, usesMeshM, usesMeshO) {
  const { tbl, fftRe, fftIm, outRe, outIm, rowR, rowI } = level;
  const { size, mask } = tbl;
  fft2d(fftRe, fftIm, false, rowR, rowI, tbl);
  for (let y = 0; y < size; y++) {
    const ny = (size - y) & mask;
    const row = y * size;
    const nrow = ny * size;
    for (let x = 0; x < size; x++) {
      const nx = (size - x) & mask;
      const i = row + x;
      const j = nrow + nx;
      const z1r = fftRe[i];
      const z1i = fftIm[i];
      const z2r = fftRe[j];
      const z2i = fftIm[j];
      const mr = 0.5 * (z1r + z2r);
      const mi = 0.5 * (z1i - z2i);
      const or = 0.5 * (z1i + z2i);
      const oi = 0.5 * (z2r - z1r);
      const km = usesMeshM ? kMainRe[i] : 0;
      const ko = usesMeshO ? kOrphRe[i] : 0;
      outRe[i] = mr * km - oi * ko;
      outIm[i] = mi * km + or * ko;
    }
  }
  fft2d(outRe, outIm, true, rowR, rowI, tbl);
}

function evalTscChannelGrad(
  outArr,
  skArr,
  isSelfChannel,
  dx,
  dy,
  wx0,
  wx1,
  wx2,
  wy0,
  wy1,
  wy2,
  dwx0,
  dwx1,
  dwx2,
  dwy0,
  dwy1,
  dwy2,
  r0,
  r1,
  r2,
  cx0,
  cx1,
  cx2,
  outGrad,
  outOff
) {
  let gx =
    dwx0 * (outArr[r0 + cx0] * wy0 + outArr[r1 + cx0] * wy1 + outArr[r2 + cx0] * wy2) +
    dwx1 * (outArr[r0 + cx1] * wy0 + outArr[r1 + cx1] * wy1 + outArr[r2 + cx1] * wy2) +
    dwx2 * (outArr[r0 + cx2] * wy0 + outArr[r1 + cx2] * wy1 + outArr[r2 + cx2] * wy2);
  let gy =
    dwy0 * (outArr[r0 + cx0] * wx0 + outArr[r0 + cx1] * wx1 + outArr[r0 + cx2] * wx2) +
    dwy1 * (outArr[r1 + cx0] * wx0 + outArr[r1 + cx1] * wx1 + outArr[r1 + cx2] * wx2) +
    dwy2 * (outArr[r2 + cx0] * wx0 + outArr[r2 + cx1] * wx1 + outArr[r2 + cx2] * wx2);
  if (isSelfChannel) {
    const sx0 = wx0 * wx0 + wx1 * wx1 + wx2 * wx2;
    const sx2 = 2 * wx0 * wx2;
    const sx1 = 1 - sx0 - sx2;
    const sy0 = wy0 * wy0 + wy1 * wy1 + wy2 * wy2;
    const sy2 = 2 * wy0 * wy2;
    const sy1 = 1 - sy0 - sy2;
    gx -=
      dx * (3 * dx * dx - 0.75) * (sy0 * skArr[0] + sy1 * skArr[1] + sy2 * skArr[2]) +
      dx * (1 - 4 * dx * dx) * (sy0 * skArr[1] + sy1 * skArr[3] + sy2 * skArr[4]) +
      dx * (dx * dx - 0.25) * (sy0 * skArr[2] + sy1 * skArr[4] + sy2 * skArr[5]);
    gy -=
      dy * (3 * dy * dy - 0.75) * (sx0 * skArr[0] + sx1 * skArr[1] + sx2 * skArr[2]) +
      dy * (1 - 4 * dy * dy) * (sx0 * skArr[1] + sx1 * skArr[3] + sx2 * skArr[4]) +
      dy * (dy * dy - 0.25) * (sx0 * skArr[2] + sx1 * skArr[4] + sx2 * skArr[5]);
  }
  outGrad[outOff] = gx;
  outGrad[outOff + 1] = gy;
}

function evalRootChannelRes(d, r0, radius) {
  return (1 / (d * d + CORE_SOFT_EPS2)) * quinticTaper(d, r0, radius);
}

function evalTabulatedRes(tab, invStep, maxR, d) {
  if (d >= maxR) return 0;
  const pos = d * invStep;
  const idx = pos | 0;
  return tab[idx] + (tab[idx + 1] - tab[idx]) * (pos - idx);
}

function buildChannelKernel(channel, level, outerR, cellSize, parentResTab, parentMaxR) {
  const useMesh = outerR > cellSize * FIELD_MESH_MIN_CELLS;
  const shortR = useMesh ? Math.min(outerR, cellSize * FIELD_SHORT_CELLS) : outerR;
  const r0 = parentResTab ? outerR : Math.max(0, Math.min(outerR * 0.82, outerR - 16));
  const parentInvStep = parentResTab && parentMaxR > 0 ? FIELD_RAD_TAB_SIZE / parentMaxR : 0;
  const baseRes = (d) =>
    parentResTab
      ? evalTabulatedRes(parentResTab, parentInvStep, parentMaxR, d)
      : evalRootChannelRes(d, r0, outerR);

  channel.useMesh = useMesh;
  channel.shortR = shortR;
  channel.outerR = outerR;
  channel.sharedResidual = useMesh && (parentResTab ? true : shortR <= r0);
  const { kFreq, nearLut, farLut, resTab } = channel;

  let meshForceAt = null;
  if (useMesh && outerR > 0) {
    const N_RAD = level.tbl.size >= 128 ? 1024 : 512;
    const dr = outerR / N_RAD;
    if (!level.potScratch || level.potScratch.length < N_RAD + 1) {
      level.potScratch = new Float64Array(N_RAD + 1);
    }
    const potTab = level.potScratch;
    const eps = cellSize * 0.55;
    const eps2 = eps * eps;
    potTab[N_RAD] = 0;
    for (let k = N_RAD - 1; k >= 0; k--) {
      const rm = (k + 0.5) * dr;
      const fm = baseRes(rm) * (1 - Math.exp(-(rm * rm) / eps2));
      potTab[k] = potTab[k + 1] + fm * dr;
    }
    meshForceAt = compileTscPotentialKernel(
      level,
      potTab,
      N_RAD,
      dr,
      outerR,
      cellSize,
      shortR,
      channel
    );
  } else {
    kFreq.fill(0);
    channel.selfK.fill(0);
  }

  const shortTaperStart = useMesh ? shortR * 0.76 : r0;
  const residual = (d) => {
    const tap = useMesh ? quinticTaper(d, shortTaperStart, shortR) : 1;
    if (tap <= 0) return 0;
    return (baseRes(d) - (meshForceAt ? meshForceAt(d) : 0)) * tap;
  };

  const nearR = Math.min(shortR, CORE_SOFT_EPS * 4);
  channel.nearR = nearR;
  channel.nearR2 = nearR * nearR;
  channel.nearScale = nearR > 0 ? FIELD_NEAR_LUT_SIZE / nearR : 0;
  for (let k = 0; k <= FIELD_NEAR_LUT_SIZE; k++) {
    nearLut[k] = nearR > 0 ? residual((k / FIELD_NEAR_LUT_SIZE) * nearR) : 0;
  }
  nearLut[FIELD_NEAR_LUT_SIZE + 1] = nearLut[FIELD_NEAR_LUT_SIZE];

  const farSpan = shortR * shortR - nearR * nearR;
  channel.farScale = farSpan > 0 ? FIELD_LUT_SIZE / farSpan : 0;
  for (let k = 0; k <= FIELD_LUT_SIZE; k++) {
    const d = farSpan > 0 ? Math.sqrt(nearR * nearR + (k / FIELD_LUT_SIZE) * farSpan) : 0;
    farLut[k] = d > 0 ? residual(d) / d : 0;
  }
  farLut[FIELD_LUT_SIZE + 1] = 0;

  for (let k = 0; k <= FIELD_RAD_TAB_SIZE; k++) {
    resTab[k] = shortR > 0 ? residual((k / FIELD_RAD_TAB_SIZE) * shortR) : 0;
  }
  resTab[FIELD_RAD_TAB_SIZE + 1] = 0;
}

function createChannelState(cells) {
  return {
    useMesh: false,
    shortR: 0,
    outerR: 0,
    sharedResidual: false,
    nearR: 0,
    nearR2: 0,
    nearScale: 0,
    farScale: 0,
    kFreq: new Float64Array(cells),
    selfK: new Float64Array(6),
    nearLut: new Float64Array(FIELD_NEAR_LUT_SIZE + 2),
    farLut: new Float64Array(FIELD_LUT_SIZE + 2),
    resTab: new Float64Array(FIELD_RAD_TAB_SIZE + 2),
  };
}

function allocLevelBuffers(level, cap) {
  level.cap = cap;
  level.inMesh = new Uint8Array(cap);
  level.dmxArr = new Float64Array(cap);
  level.dmyArr = new Float64Array(cap);
  level.doxArr = new Float64Array(cap);
  level.doyArr = new Float64Array(cap);
  level.cellKey = new Int32Array(cap);
  level.order = new Int32Array(cap);
  level.sx = new Float64Array(cap);
  level.sy = new Float64Array(cap);
  level.sCell = new Int32Array(cap);
  level.sKind = new Uint8Array(cap);
  level.sBodyRoot = new Int32Array(cap);
  level.sax = new Float64Array(cap);
  level.say = new Float64Array(cap);
  level.childNodes = new Int32Array(cap);
}

function createCascadeLevel(size) {
  const tbl = FFT_TABLES[size];
  const cells = tbl.cells;
  const pw = size + 1;
  const level = {
    tbl,
    cap: 0,
    fftRe: new Float64Array(cells),
    fftIm: new Float64Array(cells),
    outRe: new Float64Array(cells),
    outIm: new Float64Array(cells),
    tmpSpat: new Float64Array(cells),
    tmpIm: new Float64Array(cells),
    rowR: new Float64Array(size),
    rowI: new Float64Array(size),
    asmCellRe: new Float64Array(cells),
    asmCellIm: new Float64Array(cells),
    asmStamp: new Int32Array(cells),
    asmCells: new Int32Array(cells),
    asmStampId: 0,
    gradTmp: new Float64Array(4),
    mainChannel: createChannelState(cells),
    orphChannel: createChannelState(cells),
    bucketStart: new Int32Array(cells + 1),
    bucketCursor: new Int32Array(cells),
    prefOcc: new Int32Array(pw * pw),
    denseCand: new Uint8Array(cells),
    denseHandled: new Uint8Array(cells),
    cellChild: new Int32Array(cells),
    bfsVisited: new Uint8Array(cells),
    bfsQueue: new Int32Array(cells),
    kernelCellSize: -1,
    kernelMainOuterR: -1,
    kernelOrphOuterR: -1,
    kernelParentMainZero: -1,
    kernelParentOrphZero: -1,
    convScratch: null,
    potScratch: null,
  };
  allocLevelBuffers(level, 128);
  return level;
}

function ensureLevelCap(level, n) {
  if (n > level.cap) allocLevelBuffers(level, Math.max(n, level.cap * 2));
}

function createRepelFieldState(nodeCap) {
  const root = createCascadeLevel(FIELD_GRID_SIZE);
  allocLevelBuffers(root, Math.max(128, nodeCap));
  const field = {
    levels: [
      root,
      createCascadeLevel(FIELD_SUB_SIZE),
      createCascadeLevel(FIELD_SUB_SIZE),
      createCascadeLevel(FIELD_SUB_SIZE),
    ],
    sub128: createCascadeLevel(FIELD_GRID_SIZE),
    scaleByKind: new Float64Array(4),
    sampleX: new Float64Array(65),
    sampleY: new Float64Array(65),
    sampleDev: new Float64Array(65),
    boxInit: false,
    boxMinX: 0,
    boxMinY: 0,
    boxSpan: 4000,
    islandRects: [],
    childBoxes: [],
  };
  return field;
}

function ensureRepelFieldCapacity(field, nodeCount) {
  if (!field) return createRepelFieldState(nodeCount);
  ensureLevelCap(field.levels[0], nodeCount);
  return field;
}

function computeFieldBounds(field, xs, ys, nodeCount, padRadius) {
  const { sampleX, sampleY, sampleDev } = field;
  const maxSamples = Math.min(nodeCount, sampleX.length);
  const stride = Math.max(1, Math.floor(nodeCount / maxSamples));
  let sc = 0;
  for (let i = 0; i < nodeCount && sc < maxSamples; i += stride) {
    const x = xs[i];
    const y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    sampleX[sc] = x;
    sampleY[sc] = y;
    sc += 1;
  }
  let medX = 0;
  let medY = 0;
  let mad = 0;
  if (sc > 0) {
    sampleX.subarray(0, sc).sort();
    sampleY.subarray(0, sc).sort();
    const mid = sc >> 1;
    medX = sampleX[mid];
    medY = sampleY[mid];
    let dc = 0;
    for (let i = 0; i < nodeCount && dc < maxSamples; i += stride) {
      const x = xs[i];
      const y = ys[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      sampleDev[dc++] = Math.hypot(x - medX, y - medY);
    }
    if (dc > 0) {
      sampleDev.subarray(0, dc).sort();
      mad = sampleDev[dc >> 1];
    }
  }
  const clip = Math.max(Number.isFinite(mad) ? mad * 8 : 0, padRadius * 6, 3000);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < nodeCount; i++) {
    const x = xs[i];
    const y = ys[i];
    if (!(Math.abs(x - medX) <= clip && Math.abs(y - medY) <= clip)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) {
    minX = medX - 500;
    maxX = medX + 500;
    minY = medY - 500;
    maxY = medY + 500;
  }
  const extent = Math.max(maxX - minX, maxY - minY, 400);
  const usable = FIELD_GRID_SIZE - 6;
  const wrapCells = FIELD_GRID_SIZE - 3;
  const fitSpan = Math.max(extent * 1.15, (extent + padRadius) * (usable / wrapCells) * 1.04);
  const cxBox = (minX + maxX) * 0.5;
  const cyBox = (minY + maxY) * 0.5;
  const recenter = () => {
    field.boxMinX = cxBox - field.boxSpan * 0.5;
    field.boxMinY = cyBox - field.boxSpan * 0.5;
  };
  if (!field.boxInit) {
    field.boxSpan = fitSpan;
    field.boxInit = true;
    recenter();
    return;
  }
  const cell = field.boxSpan / usable;
  const outside =
    minX < field.boxMinX ||
    maxX > field.boxMinX + field.boxSpan ||
    minY < field.boxMinY ||
    maxY > field.boxMinY + field.boxSpan ||
    extent + padRadius > wrapCells * cell;
  if (outside) {
    if (fitSpan > field.boxSpan) field.boxSpan = Math.max(field.boxSpan * 1.25, fitSpan);
    recenter();
  } else if (fitSpan < field.boxSpan * 0.72) {
    field.boxSpan = fitSpan;
    recenter();
  }
}

function addCoincidentRepulsion(i, j, scaleI, scaleJ, sax, say, dstI, dstJ) {
  const lo = i < j ? i : j;
  const hi = i < j ? j : i;
  const ang =
    (((Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) >>> 0) * TWO_PI) / 4294967296;
  const sign = i < j ? 1 : -1;
  const ux = Math.cos(ang) * sign;
  const uy = Math.sin(ang) * sign;
  const magI = Math.min(MAX_REPEL_FORCE, scaleI > 0 ? scaleI * INV_CORE_SOFT_EPS2 : 0);
  const magJ = Math.min(MAX_REPEL_FORCE, scaleJ > 0 ? scaleJ * INV_CORE_SOFT_EPS2 : 0);
  sax[dstI] += ux * magI;
  say[dstI] += uy * magI;
  sax[dstJ] -= ux * magJ;
  say[dstJ] -= uy * magJ;
}

function residualOverDistance(near, far, nearR2, nearScale, farScale, shortR2, d2) {
  if (d2 >= shortR2) return 0;
  if (d2 < nearR2) {
    const d = Math.sqrt(d2);
    const pos = d * nearScale;
    const idx = pos | 0;
    return (near[idx] + (near[idx + 1] - near[idx]) * (pos - idx)) / d;
  }
  const pos = (d2 - nearR2) * farScale;
  const idx = pos | 0;
  return far[idx] + (far[idx + 1] - far[idx]) * (pos - idx);
}

// Direct O(N^2) smooth repulsion for small subsets (<= 96 nodes), keeping zero grid error.
function evalSmallDirectRepulsion(
  structure,
  bodyRoot,
  flags,
  xs,
  ys,
  nodeCount,
  repelRadius,
  orphanRadius,
  repelStrength,
  orphanPush,
  orphanPushback,
  ax,
  ay
) {
  const { orphans } = structure;
  const effectiveOrphanPush = orphanPush;
  const scaleByKind = [
    repelStrength,
    effectiveOrphanPush * repelStrength,
    orphanPushback * repelStrength,
    ORPHAN_REPEL_SCALE * repelStrength,
  ];
  const r0M = Math.max(0, Math.min(repelRadius * 0.82, repelRadius - 16));
  const r0O = Math.max(0, Math.min(orphanRadius * 0.82, orphanRadius - 16));
  const rM2 = repelRadius * repelRadius;
  const rO2 = orphanRadius * orphanRadius;
  const maxR2 = Math.max(rM2, orphans.length > 0 ? rO2 : 0);
  for (let i = 0; i < nodeCount; i++) {
    const rootI = bodyRoot[i];
    const xi = xs[i];
    const yi = ys[i];
    const orphI = (flags[i] & ORPHAN) !== 0;
    const kindI = (rootI < 0 ? 1 : 0) | (orphI ? 2 : 0);
    for (let j = i + 1; j < nodeCount; j++) {
      const rootJ = bodyRoot[j];
      if (rootI === rootJ) continue;
      const dx = xi - xs[j];
      const dy = yi - ys[j];
      const d2 = dx * dx + dy * dy;
      if (d2 >= maxR2) continue;
      const orphJ = (flags[j] & ORPHAN) !== 0;
      const kindJ = (rootJ < 0 ? 1 : 0) | (orphJ ? 2 : 0);
      const scaleI = scaleByKind[(kindJ & 2) | (kindI >> 1)];
      const scaleJ = scaleByKind[(kindI & 2) | (kindJ >> 1)];
      if (d2 < 1e-8) {
        const ang =
          (((Math.imul(i, 2654435761) ^ Math.imul(j, 2246822519)) >>> 0) * TWO_PI) / 4294967296;
        const ux = Math.cos(ang);
        const uy = Math.sin(ang);
        const magI = Math.min(MAX_REPEL_FORCE, scaleI * INV_CORE_SOFT_EPS2);
        const magJ = Math.min(MAX_REPEL_FORCE, scaleJ * INV_CORE_SOFT_EPS2);
        if (rootI >= 0) {
          ax[rootI] += ux * magI;
          ay[rootI] += uy * magI;
        }
        if (rootJ >= 0) {
          ax[rootJ] -= ux * magJ;
          ay[rootJ] -= uy * magJ;
        }
        continue;
      }
      const d = Math.sqrt(d2);
      const invS2 = 1 / (d2 + CORE_SOFT_EPS2);
      const fBaseI = orphJ
        ? d2 < rO2
          ? invS2 * quinticTaper(d, r0O, orphanRadius)
          : 0
        : d2 < rM2
          ? invS2 * quinticTaper(d, r0M, repelRadius)
          : 0;
      const fBaseJ =
        orphI === orphJ
          ? fBaseI
          : orphI
            ? d2 < rO2
              ? invS2 * quinticTaper(d, r0O, orphanRadius)
              : 0
            : d2 < rM2
              ? invS2 * quinticTaper(d, r0M, repelRadius)
              : 0;
      const fI = Math.min(MAX_REPEL_FORCE, fBaseI * scaleI);
      const fJ = Math.min(MAX_REPEL_FORCE, fBaseJ * scaleJ);
      const ux = dx / d;
      const uy = dy / d;
      if (rootI >= 0 && fI > 0) {
        ax[rootI] += ux * fI;
        ay[rootI] += uy * fI;
      }
      if (rootJ >= 0 && fJ > 0) {
        ax[rootJ] -= ux * fJ;
        ay[rootJ] -= uy * fJ;
      }
    }
  }
}

function evalPairBlock(
  level,
  scaleByKind,
  pStart,
  pEnd,
  qStart,
  qEnd,
  selfBlock,
  maxShortR2,
  shared,
  maxF2,
  pureMainOnly
) {
  const { sx, sy, sKind, sBodyRoot, sax, say, order, mainChannel, orphChannel } = level;
  const mNear = mainChannel.nearLut;
  const mFar = mainChannel.farLut;
  const mNearR2 = mainChannel.nearR2;
  const mNearScale = mainChannel.nearScale;
  const mFarScale = mainChannel.farScale;
  const mShortR2 = mainChannel.shortR * mainChannel.shortR;

  if (shared && pureMainOnly) {
    const sMM = scaleByKind[0];
    for (let p = pStart; p < pEnd; p++) {
      const rootI = sBodyRoot[p];
      const xi = sx[p];
      const yi = sy[p];
      let fxI = 0;
      let fyI = 0;
      const q0 = selfBlock ? p + 1 : qStart;
      for (let q = q0; q < qEnd; q++) {
        if (rootI === sBodyRoot[q]) continue;
        const dx = xi - sx[q];
        const dy = yi - sy[q];
        const d2 = dx * dx + dy * dy;
        if (d2 >= mShortR2) continue;
        if (d2 < 1e-8) {
          addCoincidentRepulsion(order[p], order[q], sMM, sMM, sax, say, p, q);
          continue;
        }
        let g;
        if (d2 < mNearR2) {
          const d = Math.sqrt(d2);
          const pos = d * mNearScale;
          const idx = pos | 0;
          g = ((mNear[idx] + (mNear[idx + 1] - mNear[idx]) * (pos - idx)) * sMM) / d;
        } else {
          const pos = (d2 - mNearR2) * mFarScale;
          const idx = pos | 0;
          g = (mFar[idx] + (mFar[idx + 1] - mFar[idx]) * (pos - idx)) * sMM;
        }
        if (g * g * d2 > maxF2) g = (g > 0 ? MAX_REPEL_FORCE : -MAX_REPEL_FORCE) / Math.sqrt(d2);
        const fx = dx * g;
        const fy = dy * g;
        fxI += fx;
        fyI += fy;
        sax[q] -= fx;
        say[q] -= fy;
      }
      sax[p] += fxI;
      say[p] += fyI;
    }
    return;
  }

  const oNear = orphChannel.nearLut;
  const oFar = orphChannel.farLut;
  const oNearR2 = orphChannel.nearR2;
  const oNearScale = orphChannel.nearScale;
  const oFarScale = orphChannel.farScale;
  const oShortR2 = orphChannel.shortR * orphChannel.shortR;

  for (let p = pStart; p < pEnd; p++) {
    const kindI = sKind[p];
    const rootI = sBodyRoot[p];
    const orphI = (kindI & 2) !== 0;
    const xi = sx[p];
    const yi = sy[p];
    let fxI = 0;
    let fyI = 0;
    const q0 = selfBlock ? p + 1 : qStart;
    for (let q = q0; q < qEnd; q++) {
      if (rootI === sBodyRoot[q]) continue;
      const dx = xi - sx[q];
      const dy = yi - sy[q];
      const d2 = dx * dx + dy * dy;
      if (d2 >= maxShortR2) continue;
      const kindJ = sKind[q];
      const scaleI = scaleByKind[(kindJ & 2) | (kindI >> 1)];
      const scaleJ = scaleByKind[(kindI & 2) | (kindJ >> 1)];
      if (d2 < 1e-8) {
        addCoincidentRepulsion(order[p], order[q], scaleI, scaleJ, sax, say, p, q);
        continue;
      }
      let gI;
      let gJ;
      if (shared) {
        let gBase;
        if (d2 < mNearR2) {
          const d = Math.sqrt(d2);
          const pos = d * mNearScale;
          const idx = pos | 0;
          gBase = (mNear[idx] + (mNear[idx + 1] - mNear[idx]) * (pos - idx)) / d;
        } else {
          const pos = (d2 - mNearR2) * mFarScale;
          const idx = pos | 0;
          gBase = mFar[idx] + (mFar[idx + 1] - mFar[idx]) * (pos - idx);
        }
        gI = gBase * scaleI;
        gJ = gBase * scaleJ;
      } else {
        const orphJ = (kindJ & 2) !== 0;
        gI =
          (orphJ
            ? residualOverDistance(oNear, oFar, oNearR2, oNearScale, oFarScale, oShortR2, d2)
            : residualOverDistance(mNear, mFar, mNearR2, mNearScale, mFarScale, mShortR2, d2)) *
          scaleI;
        gJ =
          (orphI === orphJ
            ? gI / (scaleI || 1)
            : orphI
              ? residualOverDistance(oNear, oFar, oNearR2, oNearScale, oFarScale, oShortR2, d2)
              : residualOverDistance(mNear, mFar, mNearR2, mNearScale, mFarScale, mShortR2, d2)) *
          scaleJ;
      }
      if (gI * gI * d2 > maxF2) gI = (gI > 0 ? MAX_REPEL_FORCE : -MAX_REPEL_FORCE) / Math.sqrt(d2);
      if (gJ * gJ * d2 > maxF2) gJ = (gJ > 0 ? MAX_REPEL_FORCE : -MAX_REPEL_FORCE) / Math.sqrt(d2);
      fxI += dx * gI;
      fyI += dy * gI;
      sax[q] -= dx * gJ;
      say[q] -= dy * gJ;
    }
    sax[p] += fxI;
    say[p] += fyI;
  }
}

// Subtract intra-assembly TSC mesh forces for free orbit anchors to conserve rigid-body momentum.
function subtractAssembliesTscMesh(
  level,
  work,
  multiRootCount,
  flags,
  xs,
  ys,
  gridMinX,
  gridMinY,
  invCell,
  mCh,
  oCh,
  useM,
  useO,
  inMesh,
  origToLocal,
  onGrad
) {
  const { tbl, fftRe, fftIm, outRe, outIm, asmCellRe, asmCellIm, asmStamp, asmCells, gradTmp } =
    level;
  const { size, mask } = tbl;
  const { multiRoots, assemblyHead, assemblyNext, assemblyCount, assemblyNodes } = work;
  const skM = mCh.selfK;
  const skO = oCh.selfK;
  const kmFreq = mCh.kFreq;
  const koFreq = oCh.kFreq;

  for (let ri = 0; ri < multiRootCount; ri++) {
    const root = multiRoots[ri];
    if (assemblyCount[root] <= 1) continue;
    let asmCount = 0;
    let mCnt = 0;
    let oCnt = 0;
    for (let m = assemblyHead[root]; m >= 0; m = assemblyNext[m]) {
      const lt = origToLocal[m];
      if (lt < 0 || !inMesh[lt]) continue;
      assemblyNodes[asmCount++] = m;
      if (flags[m] & ORPHAN) oCnt += 1;
      else mCnt += 1;
    }
    if (asmCount <= 1) continue;
    const doM = useM && mCnt > 0;
    const doO = useO && oCnt > 0;
    if (!doM && !doO) continue;

    if (level.asmStampId >= 0x7ffffff0) {
      asmStamp.fill(0);
      level.asmStampId = 0;
    }
    const stamp = (level.asmStampId += 1);
    let nz = 0;
    for (let k = 0; k < asmCount; k++) {
      const m = assemblyNodes[k];
      const gx = (xs[m] - gridMinX) * invCell + 3;
      const gy = (ys[m] - gridMinY) * invCell + 3;
      const ix = Math.floor(gx + 0.5);
      const iy = Math.floor(gy + 0.5);
      const dx = gx - ix;
      const dy = gy - iy;
      const wx0 = 0.5 * (0.5 - dx) * (0.5 - dx);
      const wx1 = 0.75 - dx * dx;
      const wx2 = 0.5 * (0.5 + dx) * (0.5 + dx);
      const wy0 = 0.5 * (0.5 - dy) * (0.5 - dy);
      const wy1 = 0.75 - dy * dy;
      const wy2 = 0.5 * (0.5 + dy) * (0.5 + dy);
      const cx0 = (ix - 1) & mask;
      const cx1 = ix & mask;
      const cx2 = (ix + 1) & mask;
      const r0 = ((iy - 1) & mask) * size;
      const r1 = (iy & mask) * size;
      const r2 = ((iy + 1) & mask) * size;
      const isO = (flags[m] & ORPHAN) !== 0;
      const rows = [r0, r1, r2];
      const wys = [wy0, wy1, wy2];
      const cols = [cx0, cx1, cx2];
      const wxs = [wx0, wx1, wx2];
      for (let ry = 0; ry < 3; ry++) {
        for (let rx = 0; rx < 3; rx++) {
          const si = rows[ry] + cols[rx];
          if (asmStamp[si] !== stamp) {
            asmStamp[si] = stamp;
            asmCellRe[si] = 0;
            asmCellIm[si] = 0;
            asmCells[nz++] = si;
          }
          const w = wxs[rx] * wys[ry];
          if (isO) asmCellIm[si] += w;
          else asmCellRe[si] += w;
        }
      }
    }

    fftRe.fill(0);
    fftIm.fill(0);
    for (let siIdx = 0; siIdx < nz; siIdx++) {
      const si = asmCells[siIdx];
      fftRe[si] = asmCellRe[si];
      fftIm[si] = asmCellIm[si];
    }
    convolveDualRealFft(level, kmFreq, koFreq, doM, doO);

    for (let k = 0; k < asmCount; k++) {
      const m = assemblyNodes[k];
      const gx = (xs[m] - gridMinX) * invCell + 3;
      const gy = (ys[m] - gridMinY) * invCell + 3;
      const ix = Math.floor(gx + 0.5);
      const iy = Math.floor(gy + 0.5);
      const dx = gx - ix;
      const dy = gy - iy;
      const wx0 = 0.5 * (0.5 - dx) * (0.5 - dx);
      const wx1 = 0.75 - dx * dx;
      const wx2 = 0.5 * (0.5 + dx) * (0.5 + dx);
      const wy0 = 0.5 * (0.5 - dy) * (0.5 - dy);
      const wy1 = 0.75 - dy * dy;
      const wy2 = 0.5 * (0.5 + dy) * (0.5 + dy);
      const dwx0 = dx - 0.5;
      const dwx1 = -2 * dx;
      const dwx2 = dx + 0.5;
      const dwy0 = dy - 0.5;
      const dwy1 = -2 * dy;
      const dwy2 = dy + 0.5;
      const cx0 = (ix - 1) & mask;
      const cx1 = ix & mask;
      const cx2 = (ix + 1) & mask;
      const r0 = ((iy - 1) & mask) * size;
      const r1 = (iy & mask) * size;
      const r2 = ((iy + 1) & mask) * size;
      const isO = (flags[m] & ORPHAN) !== 0;
      if (doM) {
        evalTscChannelGrad(
          outRe,
          skM,
          !isO,
          dx,
          dy,
          wx0,
          wx1,
          wx2,
          wy0,
          wy1,
          wy2,
          dwx0,
          dwx1,
          dwx2,
          dwy0,
          dwy1,
          dwy2,
          r0,
          r1,
          r2,
          cx0,
          cx1,
          cx2,
          gradTmp,
          0
        );
      } else {
        gradTmp[0] = 0;
        gradTmp[1] = 0;
      }
      if (doO) {
        evalTscChannelGrad(
          outIm,
          skO,
          isO,
          dx,
          dy,
          wx0,
          wx1,
          wx2,
          wy0,
          wy1,
          wy2,
          dwx0,
          dwx1,
          dwx2,
          dwy0,
          dwy1,
          dwy2,
          r0,
          r1,
          r2,
          cx0,
          cx1,
          cx2,
          gradTmp,
          2
        );
      } else {
        gradTmp[2] = 0;
        gradTmp[3] = 0;
      }
      onGrad(m, gradTmp[0], gradTmp[1], gradTmp[2], gradTmp[3]);
    }
  }
}

// Recursive FFT cascade level: FFT mesh for mid/far inside box, nested 64x64 / 128x128 sub-grids for dense islands,
// and exact or symmetric-strided pair checks at the bottom without cell-boundary walls.
function solveCascadeLevel(
  field,
  depth,
  useBigSub,
  idxList,
  nStart,
  nEnd,
  boxMinX,
  boxMinY,
  boxSpan,
  mainOuterR,
  orphOuterR,
  mainParentResTab,
  mainParentMaxR,
  orphParentResTab,
  orphParentMaxR,
  structure,
  work,
  flags,
  xs,
  ys,
  repelStrength,
  orphanPush,
  orphanPushback,
  ax,
  ay,
  multiRootCount
) {
  const nSub = nEnd - nStart;
  if (nSub <= 1) return;
  const level = depth === 1 && useBigSub ? field.sub128 : field.levels[depth];
  ensureLevelCap(level, nSub);

  const { tbl, fftRe, fftIm, outRe, outIm, gradTmp, mainChannel, orphChannel } = level;
  const { size, mask, cells, pw } = tbl;
  const cellSize = boxSpan / (size - 6);
  const invCell = 1 / cellSize;

  const pMainSig = mainParentResTab ? mainParentResTab[0] + mainParentResTab[32] : -1;
  const pOrphSig = orphParentResTab ? orphParentResTab[0] + orphParentResTab[32] : -1;
  if (
    level.kernelCellSize !== cellSize ||
    level.kernelMainOuterR !== mainOuterR ||
    level.kernelOrphOuterR !== orphOuterR ||
    level.kernelParentMainZero !== pMainSig ||
    level.kernelParentOrphZero !== pOrphSig
  ) {
    buildChannelKernel(mainChannel, level, mainOuterR, cellSize, mainParentResTab, mainParentMaxR);
    if (orphOuterR === mainOuterR && Boolean(orphParentResTab) === Boolean(mainParentResTab)) {
      orphChannel.useMesh = mainChannel.useMesh;
      orphChannel.shortR = mainChannel.shortR;
      orphChannel.outerR = mainChannel.outerR;
      orphChannel.sharedResidual = mainChannel.sharedResidual;
      orphChannel.nearR = mainChannel.nearR;
      orphChannel.nearR2 = mainChannel.nearR2;
      orphChannel.nearScale = mainChannel.nearScale;
      orphChannel.farScale = mainChannel.farScale;
      orphChannel.kFreq.set(mainChannel.kFreq);
      orphChannel.selfK.set(mainChannel.selfK);
      orphChannel.nearLut.set(mainChannel.nearLut);
      orphChannel.farLut.set(mainChannel.farLut);
      orphChannel.resTab.set(mainChannel.resTab);
    } else {
      buildChannelKernel(
        orphChannel,
        level,
        orphOuterR,
        cellSize,
        orphParentResTab,
        orphParentMaxR
      );
    }
    level.kernelCellSize = cellSize;
    level.kernelMainOuterR = mainOuterR;
    level.kernelOrphOuterR = orphOuterR;
    level.kernelParentMainZero = pMainSig;
    level.kernelParentOrphZero = pOrphSig;
  }

  let hasMains = false;
  let hasOrphans = false;
  let levelHasAsm = false;
  const { bodyRoot, assemblyCount } = work;
  for (let t = 0; t < nSub; t++) {
    const i = idxList ? idxList[nStart + t] : t;
    if (flags[i] & ORPHAN) hasOrphans = true;
    else hasMains = true;
    if (multiRootCount > 0 && bodyRoot[i] >= 0 && assemblyCount[bodyRoot[i]] > 1) {
      levelHasAsm = true;
    }
  }

  const usesMeshM = hasMains && mainChannel.useMesh;
  const usesMeshO = hasOrphans && orphChannel.useMesh;
  const { inMesh, dmxArr, dmyArr, doxArr, doyArr } = level;

  if (usesMeshM || usesMeshO) {
    const skM = mainChannel.selfK;
    const skO = orphChannel.selfK;
    fftRe.fill(0);
    fftIm.fill(0);
    for (let t = 0; t < nSub; t++) {
      const i = idxList ? idxList[nStart + t] : t;
      const gx = (xs[i] - boxMinX) * invCell + 3;
      const gy = (ys[i] - boxMinY) * invCell + 3;
      if (!(gx >= 1.5 && gy >= 1.5 && gx < size - 1.5 && gy < size - 1.5)) {
        inMesh[t] = 0;
        continue;
      }
      inMesh[t] = 1;
      const ix = Math.floor(gx + 0.5);
      const iy = Math.floor(gy + 0.5);
      const dx = gx - ix;
      const dy = gy - iy;
      const wx0 = 0.5 * (0.5 - dx) * (0.5 - dx);
      const wx1 = 0.75 - dx * dx;
      const wx2 = 0.5 * (0.5 + dx) * (0.5 + dx);
      const wy0 = 0.5 * (0.5 - dy) * (0.5 - dy);
      const wy1 = 0.75 - dy * dy;
      const wy2 = 0.5 * (0.5 + dy) * (0.5 + dy);
      const grid = flags[i] & ORPHAN ? fftIm : fftRe;
      const cx0 = (ix - 1) & mask;
      const cx1 = ix & mask;
      const cx2 = (ix + 1) & mask;
      const r0 = ((iy - 1) & mask) * size;
      const r1 = (iy & mask) * size;
      const r2 = ((iy + 1) & mask) * size;
      grid[r0 + cx0] += wx0 * wy0;
      grid[r0 + cx1] += wx1 * wy0;
      grid[r0 + cx2] += wx2 * wy0;
      grid[r1 + cx0] += wx0 * wy1;
      grid[r1 + cx1] += wx1 * wy1;
      grid[r1 + cx2] += wx2 * wy1;
      grid[r2 + cx0] += wx0 * wy2;
      grid[r2 + cx1] += wx1 * wy2;
      grid[r2 + cx2] += wx2 * wy2;
    }

    convolveDualRealFft(level, mainChannel.kFreq, orphChannel.kFreq, usesMeshM, usesMeshO);

    for (let t = 0; t < nSub; t++) {
      const i = idxList ? idxList[nStart + t] : t;
      if (!inMesh[t]) {
        dmxArr[t] = 0;
        dmyArr[t] = 0;
        doxArr[t] = 0;
        doyArr[t] = 0;
        continue;
      }
      const gx = (xs[i] - boxMinX) * invCell + 3;
      const gy = (ys[i] - boxMinY) * invCell + 3;
      const ix = Math.floor(gx + 0.5);
      const iy = Math.floor(gy + 0.5);
      const dx = gx - ix;
      const dy = gy - iy;
      const wx0 = 0.5 * (0.5 - dx) * (0.5 - dx);
      const wx1 = 0.75 - dx * dx;
      const wx2 = 0.5 * (0.5 + dx) * (0.5 + dx);
      const wy0 = 0.5 * (0.5 - dy) * (0.5 - dy);
      const wy1 = 0.75 - dy * dy;
      const wy2 = 0.5 * (0.5 + dy) * (0.5 + dy);
      const dwx0 = dx - 0.5;
      const dwx1 = -2 * dx;
      const dwx2 = dx + 0.5;
      const dwy0 = dy - 0.5;
      const dwy1 = -2 * dy;
      const dwy2 = dy + 0.5;
      const cx0 = (ix - 1) & mask;
      const cx1 = ix & mask;
      const cx2 = (ix + 1) & mask;
      const r0 = ((iy - 1) & mask) * size;
      const r1 = (iy & mask) * size;
      const r2 = ((iy + 1) & mask) * size;
      const isOrphan = (flags[i] & ORPHAN) !== 0;

      if (usesMeshM) {
        evalTscChannelGrad(
          outRe,
          skM,
          !isOrphan,
          dx,
          dy,
          wx0,
          wx1,
          wx2,
          wy0,
          wy1,
          wy2,
          dwx0,
          dwx1,
          dwx2,
          dwy0,
          dwy1,
          dwy2,
          r0,
          r1,
          r2,
          cx0,
          cx1,
          cx2,
          gradTmp,
          0
        );
        dmxArr[t] = gradTmp[0];
        dmyArr[t] = gradTmp[1];
      } else {
        dmxArr[t] = 0;
        dmyArr[t] = 0;
      }
      if (usesMeshO) {
        evalTscChannelGrad(
          outIm,
          skO,
          isOrphan,
          dx,
          dy,
          wx0,
          wx1,
          wx2,
          wy0,
          wy1,
          wy2,
          dwx0,
          dwx1,
          dwx2,
          dwy0,
          dwy1,
          dwy2,
          r0,
          r1,
          r2,
          cx0,
          cx1,
          cx2,
          gradTmp,
          2
        );
        doxArr[t] = gradTmp[2];
        doyArr[t] = gradTmp[3];
      } else {
        doxArr[t] = 0;
        doyArr[t] = 0;
      }
    }

    if (levelHasAsm) {
      if (!level.origToLocal || level.origToLocal.length < xs.length) {
        level.origToLocal = new Int32Array(xs.length);
      }
      const origToLocal = level.origToLocal;
      origToLocal.fill(-1, 0, xs.length);
      for (let t = 0; t < nSub; t++) {
        const i = idxList ? idxList[nStart + t] : t;
        origToLocal[i] = t;
      }
      subtractAssembliesTscMesh(
        level,
        work,
        multiRootCount,
        flags,
        xs,
        ys,
        boxMinX,
        boxMinY,
        invCell,
        mainChannel,
        orphChannel,
        usesMeshM,
        usesMeshO,
        inMesh,
        origToLocal,
        (m, dmxA, dmyA, doxA, doyA) => {
          const t = origToLocal[m];
          dmxArr[t] -= dmxA;
          dmyArr[t] -= dmyA;
          doxArr[t] -= doxA;
          doyArr[t] -= doyA;
        }
      );
    }

    const gradScale = repelStrength * invCell;
    for (let t = 0; t < nSub; t++) {
      const i = idxList ? idxList[nStart + t] : t;
      const root = bodyRoot[i];
      if (root < 0 || !inMesh[t]) continue;
      if (flags[i] & ORPHAN) {
        ax[root] -= (dmxArr[t] * orphanPush + doxArr[t] * ORPHAN_REPEL_SCALE) * gradScale;
        ay[root] -= (dmyArr[t] * orphanPush + doyArr[t] * ORPHAN_REPEL_SCALE) * gradScale;
      } else {
        ax[root] -= (dmxArr[t] + doxArr[t] * orphanPushback) * gradScale;
        ay[root] -= (dmyArr[t] + doyArr[t] * orphanPushback) * gradScale;
      }
    }
  }

  const maxShortR = Math.max(mainChannel.shortR, orphChannel.shortR);
  if (maxShortR <= 0) return;

  const {
    bucketStart,
    bucketCursor,
    cellKey,
    order,
    sx,
    sy,
    sCell,
    sKind,
    sBodyRoot,
    sax,
    say,
    prefOcc,
    denseCand,
    denseHandled,
    cellChild,
    bfsVisited,
    bfsQueue,
  } = level;
  const maxShortR2 = maxShortR * maxShortR;
  const ring = Math.max(1, Math.ceil(maxShortR / cellSize - 1e-9));

  bucketCursor.fill(0);
  let outliers = 0;
  for (let t = 0; t < nSub; t++) {
    const i = idxList ? idxList[nStart + t] : t;
    const gx = (xs[i] - boxMinX) * invCell + 3;
    const gy = (ys[i] - boxMinY) * invCell + 3;
    if (gx >= 0 && gy >= 0 && gx < size && gy < size) {
      const key = (gy | 0) * size + (gx | 0);
      cellKey[t] = key;
      bucketCursor[key] += 1;
    } else if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) {
      cellKey[t] = -1;
      outliers += 1;
    } else {
      cellKey[t] = -2;
    }
  }
  bucketStart[0] = 0;
  for (let k = 0; k < cells; k++) {
    bucketStart[k + 1] = bucketStart[k] + bucketCursor[k];
    bucketCursor[k] = bucketStart[k];
  }
  const gridTotal = bucketStart[cells];
  const total = gridTotal + outliers;
  let tail = gridTotal;
  for (let t = 0; t < nSub; t++) {
    const key = cellKey[t];
    if (key === -2) continue;
    const i = idxList ? idxList[nStart + t] : t;
    const p = key >= 0 ? bucketCursor[key]++ : tail++;
    order[p] = i;
    sx[p] = xs[i];
    sy[p] = ys[i];
    sCell[p] = key;
    const bRoot = bodyRoot[i];
    sBodyRoot[p] = bRoot;
    sKind[p] = (bRoot < 0 ? 1 : 0) | ((flags[i] & ORPHAN) !== 0 ? 2 : 0);
    sax[p] = 0;
    say[p] = 0;
  }

  cellChild.fill(0);
  denseHandled.fill(0);

  const childBoxes = [];
  const canCascade =
    depth < CASCADE_MAX_DEPTH && cellSize > CASCADE_MIN_CELL_PX && gridTotal >= CASCADE_MIN_NODES;

  if (canCascade) {
    prefOcc.fill(0, 0, pw);
    for (let y = 0; y < size; y++) {
      let rowAcc = 0;
      const pOff = (y + 1) * pw + 1;
      const pPrev = y * pw + 1;
      const bOff = y * size;
      for (let x = 0; x < size; x++) {
        rowAcc += bucketStart[bOff + x + 1] - bucketStart[bOff + x];
        prefOcc[pOff + x] = prefOcc[pPrev + x] + rowAcc;
      }
    }

    denseCand.fill(0);
    let denseCandTotal = 0;
    const rDet = Math.min(ring, 2);
    for (let y = 0; y < size; y++) {
      const y0 = y - rDet > 0 ? y - rDet : 0;
      const y1 = y + rDet + 1 < size ? y + rDet + 1 : size;
      const r0 = y0 * pw;
      const r1 = y1 * pw;
      const bOff = y * size;
      for (let x = 0; x < size; x++) {
        const occ = bucketStart[bOff + x + 1] - bucketStart[bOff + x];
        if (occ === 0) continue;
        const x0 = x - rDet > 0 ? x - rDet : 0;
        const x1 = x + rDet + 1 < size ? x + rDet + 1 : size;
        const winOcc = prefOcc[r1 + x1] - prefOcc[r0 + x1] - prefOcc[r1 + x0] + prefOcc[r0 + x0];
        if (occ > CASCADE_CELL_DENSE || winOcc > CASCADE_WIN_DENSE) {
          denseCand[bOff + x] = 1;
          denseCandTotal += occ;
        }
      }
    }

    if (denseCandTotal >= CASCADE_MIN_NODES) {
      bfsVisited.fill(0);
      const rawRects = [];
      const linkR = Math.min(ring + 1, 4);
      for (let sy0 = 0; sy0 < size; sy0++) {
        for (let sx0 = 0; sx0 < size; sx0++) {
          const startKey = sy0 * size + sx0;
          if (!denseCand[startKey] || bfsVisited[startKey]) continue;
          let qH = 0;
          let qT = 0;
          bfsQueue[qT++] = startKey;
          bfsVisited[startKey] = 1;
          let cxMin = sx0;
          let cxMax = sx0;
          let cyMin = sy0;
          let cyMax = sy0;
          let cntAcc = 0;
          while (qH < qT) {
            const cur = bfsQueue[qH++];
            const cx = cur % size;
            const cy = (cur / size) | 0;
            cntAcc += bucketStart[cur + 1] - bucketStart[cur];
            if (cx < cxMin) cxMin = cx;
            if (cx > cxMax) cxMax = cx;
            if (cy < cyMin) cyMin = cy;
            if (cy > cyMax) cyMax = cy;
            const yLo = Math.max(0, cy - linkR);
            const yHi = Math.min(size - 1, cy + linkR);
            const xLo = Math.max(0, cx - linkR);
            const xHi = Math.min(size - 1, cx + linkR);
            for (let ny = yLo; ny <= yHi; ny++) {
              const rowOff = ny * size;
              for (let nx = xLo; nx <= xHi; nx++) {
                const nk = rowOff + nx;
                if (denseCand[nk] && !bfsVisited[nk]) {
                  bfsVisited[nk] = 1;
                  bfsQueue[qT++] = nk;
                }
              }
            }
          }
          if (cntAcc >= CASCADE_MIN_NODES) {
            rawRects.push({
              bx0: Math.max(0, cxMin - ring),
              bx1: Math.min(size - 1, cxMax + ring),
              by0: Math.max(0, cyMin - ring),
              by1: Math.min(size - 1, cyMax + ring),
            });
          }
        }
      }

      // Merge any overlapping expanded island rectangles so delegated sub-domains are strictly disjoint.
      let merged = true;
      while (merged) {
        merged = false;
        for (let a = 0; a < rawRects.length && !merged; a++) {
          const ra = rawRects[a];
          for (let b = a + 1; b < rawRects.length; b++) {
            const rb = rawRects[b];
            if (ra.bx0 <= rb.bx1 && rb.bx0 <= ra.bx1 && ra.by0 <= rb.by1 && rb.by0 <= ra.by1) {
              ra.bx0 = Math.min(ra.bx0, rb.bx0);
              ra.bx1 = Math.max(ra.bx1, rb.bx1);
              ra.by0 = Math.min(ra.by0, rb.by0);
              ra.by1 = Math.max(ra.by1, rb.by1);
              rawRects.splice(b, 1);
              merged = true;
              break;
            }
          }
        }
      }

      // Split elongated or oversized dense regions into compact tiles so long ovals cascade deeper.
      const splitLimit = 28;
      const splitRects = [];
      const splitQueue = rawRects.slice();
      while (splitQueue.length > 0 && splitRects.length + splitQueue.length < 16) {
        const rect = splitQueue.pop();
        const cw = rect.bx1 - rect.bx0 + 1;
        const ch = rect.by1 - rect.by0 + 1;
        if (cw <= splitLimit && ch <= splitLimit) {
          splitRects.push(rect);
          continue;
        }
        let dCount = 0;
        for (let cy = rect.by0; cy <= rect.by1; cy++) {
          const rowOff = cy * size;
          for (let cx = rect.bx0; cx <= rect.bx1; cx++) {
            if (denseCand[rowOff + cx])
              dCount += bucketStart[rowOff + cx + 1] - bucketStart[rowOff + cx];
          }
        }
        if (dCount < CASCADE_MIN_NODES * 2) {
          splitRects.push(rect);
          continue;
        }
        if (cw >= ch && cw >= 4) {
          const mid = rect.bx0 + ((cw - 1) >> 1);
          splitQueue.push({ bx0: rect.bx0, bx1: mid, by0: rect.by0, by1: rect.by1 });
          splitQueue.push({ bx0: mid + 1, bx1: rect.bx1, by0: rect.by0, by1: rect.by1 });
        } else if (ch >= 4) {
          const mid = rect.by0 + ((ch - 1) >> 1);
          splitQueue.push({ bx0: rect.bx0, bx1: rect.bx1, by0: rect.by0, by1: mid });
          splitQueue.push({ bx0: rect.bx0, bx1: rect.bx1, by0: mid + 1, by1: rect.by1 });
        } else {
          splitRects.push(rect);
        }
      }
      while (splitQueue.length > 0) splitRects.push(splitQueue.pop());

      const childNodes = level.childNodes;
      let childCursor = 0;
      let childId = 0;

      for (let r = 0; r < splitRects.length; r++) {
        const rect = splitRects[r];
        const wPx = (rect.bx1 - rect.bx0 + 1) * cellSize;
        const hPx = (rect.by1 - rect.by0 + 1) * cellSize;
        const extPx = Math.max(wPx, hPx);
        let subSize = FIELD_SUB_SIZE;
        let subUsable = subSize - 6;
        let subWrap = subSize - 3;
        let rawSpan = Math.max(
          extPx * (subSize / subUsable) * 1.02,
          (extPx + maxShortR) * (subSize / subWrap) * 1.02
        );
        let childSpan = Math.pow(1.05, Math.ceil(Math.log(rawSpan) / Math.log(1.05)));
        let childCell = childSpan / subUsable;
        let useBigSub = false;
        if (childCell > cellSize * 0.65 && depth === 0) {
          subSize = FIELD_GRID_SIZE;
          subUsable = subSize - 6;
          subWrap = subSize - 3;
          rawSpan = Math.max(
            extPx * (subSize / subUsable) * 1.02,
            (extPx + maxShortR) * (subSize / subWrap) * 1.02
          );
          childSpan = Math.pow(1.05, Math.ceil(Math.log(rawSpan) / Math.log(1.05)));
          childCell = childSpan / subUsable;
          useBigSub = true;
        }
        if (childCell > cellSize * 0.72) continue;

        childId += 1;
        const cStart = childCursor;
        for (let cy = rect.by0; cy <= rect.by1; cy++) {
          const rowOff = cy * size;
          for (let cx = rect.bx0; cx <= rect.bx1; cx++) {
            const key = rowOff + cx;
            cellChild[key] = childId;
            const bS = bucketStart[key];
            const bE = bucketStart[key + 1];
            for (let p = bS; p < bE; p++) {
              childNodes[childCursor++] = order[p];
            }
          }
        }
        const cEnd = childCursor;
        if (cEnd - cStart <= 1) {
          for (let cy = rect.by0; cy <= rect.by1; cy++) {
            const rowOff = cy * size;
            for (let cx = rect.bx0; cx <= rect.bx1; cx++) {
              cellChild[rowOff + cx] = 0;
            }
          }
          childCursor = cStart;
          childId -= 1;
          continue;
        }
        const cxMid = boxMinX + ((rect.bx0 + rect.bx1 + 1) * 0.5 - 3) * cellSize;
        const cyMid = boxMinY + ((rect.by0 + rect.by1 + 1) * 0.5 - 3) * cellSize;
        childBoxes.push({
          useBigSub,
          cStart,
          cEnd,
          bx0: rect.bx0,
          bx1: rect.bx1,
          by0: rect.by0,
          by1: rect.by1,
          id: childId,
          boxMinX: cxMid - childSpan * 0.5,
          boxMinY: cyMid - childSpan * 0.5,
          boxSpan: childSpan,
        });
      }

      // Mark interior child cells (separated from seams & exterior by >= ring) so parent skips only strictly internal pairs.
      for (let r = 0; r < childBoxes.length; r++) {
        const box = childBoxes[r];
        const mId = box.id;
        for (let cy = box.by0; cy <= box.by1; cy++) {
          const rowOff = cy * size;
          const yLo = Math.max(0, cy - ring);
          const yHi = Math.min(size - 1, cy + ring);
          for (let cx = box.bx0; cx <= box.bx1; cx++) {
            const key = rowOff + cx;
            if (!denseCand[key]) continue;
            const xLo = Math.max(0, cx - ring);
            const xHi = Math.min(size - 1, cx + ring);
            let interior = true;
            for (let ny = yLo; ny <= yHi && interior; ny++) {
              const nOff = ny * size;
              for (let nx = xLo; nx <= xHi; nx++) {
                if (cellChild[nOff + nx] !== mId) {
                  interior = false;
                  break;
                }
              }
            }
            if (interior) denseHandled[key] = 1;
          }
        }
      }
    }
  }

  const scaleByKind = field.scaleByKind;
  scaleByKind[0] = repelStrength;
  scaleByKind[1] = orphanPush * repelStrength;
  scaleByKind[2] = orphanPushback * repelStrength;
  scaleByKind[3] = ORPHAN_REPEL_SCALE * repelStrength;
  const maxF2 = MAX_REPEL_FORCE * MAX_REPEL_FORCE;
  const shared =
    mainChannel.useMesh === orphChannel.useMesh &&
    mainChannel.shortR === orphChannel.shortR &&
    mainChannel.sharedResidual &&
    orphChannel.sharedResidual;
  const pureMainOnly = !hasOrphans;

  for (let cy = 0; cy < size; cy++) {
    const yHi = cy + ring < size ? cy + ring : size - 1;
    const rowOff = cy * size;
    for (let cx = 0; cx < size; cx++) {
      const c1 = rowOff + cx;
      if (denseHandled[c1]) continue;
      const bS = bucketStart[c1];
      const bE = bucketStart[c1 + 1];
      if (bS === bE) continue;
      const m1 = cellChild[c1];
      const cnt1 = bE - bS;

      if (m1 === 0 && cnt1 > 1) {
        evalPairBlock(
          level,
          scaleByKind,
          bS,
          bE - 1,
          0,
          bE,
          true,
          maxShortR2,
          shared,
          maxF2,
          pureMainOnly
        );
      }

      const xLo = cx - ring < 0 ? 0 : cx - ring;
      const xHi = cx + ring > mask ? mask : cx + ring;
      for (let nx = cx + 1; nx <= xHi; nx++) {
        const c2 = rowOff + nx;
        if (denseHandled[c2] || (m1 > 0 && cellChild[c2] === m1)) continue;
        const qS = bucketStart[c2];
        const qE = bucketStart[c2 + 1];
        if (qS === qE) continue;
        evalPairBlock(
          level,
          scaleByKind,
          bS,
          bE,
          qS,
          qE,
          false,
          maxShortR2,
          shared,
          maxF2,
          pureMainOnly
        );
      }
      for (let ny = cy + 1; ny <= yHi; ny++) {
        const nRowOff = ny * size;
        for (let nx = xLo; nx <= xHi; nx++) {
          const c2 = nRowOff + nx;
          if (denseHandled[c2] || (m1 > 0 && cellChild[c2] === m1)) continue;
          const qS = bucketStart[c2];
          const qE = bucketStart[c2 + 1];
          if (qS === qE) continue;
          evalPairBlock(
            level,
            scaleByKind,
            bS,
            bE,
            qS,
            qE,
            false,
            maxShortR2,
            shared,
            maxF2,
            pureMainOnly
          );
        }
      }
    }
  }

  if (total - gridTotal > 1) {
    evalPairBlock(
      level,
      scaleByKind,
      gridTotal,
      total - 1,
      0,
      total,
      true,
      maxShortR2,
      shared,
      maxF2,
      pureMainOnly
    );
  }

  for (let p = 0; p < total; p++) {
    const root = sBodyRoot[p];
    if (root < 0) continue;
    ax[root] += sax[p];
    ay[root] += say[p];
  }

  for (let r = 0; r < childBoxes.length; r++) {
    const box = childBoxes[r];
    solveCascadeLevel(
      field,
      depth + 1,
      box.useBigSub,
      level.childNodes,
      box.cStart,
      box.cEnd,
      box.boxMinX,
      box.boxMinY,
      box.boxSpan,
      mainChannel.shortR,
      orphChannel.shortR,
      mainChannel.resTab,
      mainChannel.shortR,
      orphChannel.resTab,
      orphChannel.shortR,
      structure,
      work,
      flags,
      xs,
      ys,
      repelStrength,
      orphanPush,
      orphanPushback,
      ax,
      ay,
      multiRootCount
    );
  }
}

// Exact Minimum-Volume Enclosing Ellipse (Lowner-John ellipsoid via Akl-Toussaint pruned
// 2D convex hull + Khachiyan dual updates with Wolfe away-steps).
function computeEnclosingEllipse(xs, ys, flags, nodeCount, field) {
  let mainCount = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let iMinX = -1;
  let iMaxX = -1;
  let iMinY = -1;
  let iMaxY = -1;
  for (let i = 0; i < nodeCount; i += 1) {
    if (flags[i] & ORPHAN) continue;
    const x = xs[i];
    const y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) {
      minX = x;
      iMinX = i;
    }
    if (x > maxX) {
      maxX = x;
      iMaxX = i;
    }
    if (y < minY) {
      minY = y;
      iMinY = i;
    }
    if (y > maxY) {
      maxY = y;
      iMaxY = i;
    }
    mainCount += 1;
  }
  if (mainCount === 0) return null;

  const pad = 20;
  const span = Math.max(maxX - minX, maxY - minY);
  if (mainCount === 1 || span < 1e-6) {
    return { cx: minX, cy: minY, a: pad, b: pad, ux: 1, uy: 0 };
  }

  // Akl-Toussaint quadrilateral pruning removes interior points before hull sorting.
  const qx0 = xs[iMinX];
  const qy0 = ys[iMinX];
  const qx1 = xs[iMinY];
  const qy1 = ys[iMinY];
  const qx2 = xs[iMaxX];
  const qy2 = ys[iMaxX];
  const qx3 = xs[iMaxY];
  const qy3 = ys[iMaxY];
  const e0x = qx1 - qx0;
  const e0y = qy1 - qy0;
  const e1x = qx2 - qx1;
  const e1y = qy2 - qy1;
  const e2x = qx3 - qx2;
  const e2y = qy3 - qy2;
  const e3x = qx0 - qx3;
  const e3y = qy0 - qy3;

  const cand = field.ellipseCand || (field.ellipseCand = []);
  cand.length = 0;
  for (let i = 0; i < nodeCount; i += 1) {
    if (flags[i] & ORPHAN) continue;
    const x = xs[i];
    const y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (
      i !== iMinX &&
      i !== iMaxX &&
      i !== iMinY &&
      i !== iMaxY &&
      e0x * (y - qy0) - e0y * (x - qx0) > 0 &&
      e1x * (y - qy1) - e1y * (x - qx1) > 0 &&
      e2x * (y - qy2) - e2y * (x - qx2) > 0 &&
      e3x * (y - qy3) - e3y * (x - qx3) > 0
    ) {
      continue;
    }
    cand.push(i);
  }
  cand.sort((ia, ib) => xs[ia] - xs[ib] || ys[ia] - ys[ib]);

  // Andrew's monotone chain builds the exact 2D convex hull of linked nodes.
  const lower = field.ellipseLower || (field.ellipseLower = []);
  const upper = field.ellipseUpper || (field.ellipseUpper = []);
  lower.length = 0;
  upper.length = 0;
  for (let idx = 0; idx < cand.length; idx += 1) {
    const p = cand[idx];
    const px = xs[p];
    const py = ys[p];
    while (lower.length >= 2) {
      const aI = lower[lower.length - 2];
      const bI = lower[lower.length - 1];
      if ((xs[bI] - xs[aI]) * (py - ys[aI]) - (ys[bI] - ys[aI]) * (px - xs[aI]) <= 0) {
        lower.pop();
      } else {
        break;
      }
    }
    lower.push(p);
  }
  for (let idx = cand.length - 1; idx >= 0; idx -= 1) {
    const p = cand[idx];
    const px = xs[p];
    const py = ys[p];
    while (upper.length >= 2) {
      const aI = upper[upper.length - 2];
      const bI = upper[upper.length - 1];
      if ((xs[bI] - xs[aI]) * (py - ys[aI]) - (ys[bI] - ys[aI]) * (px - xs[aI]) <= 0) {
        upper.pop();
      } else {
        break;
      }
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = lower;
  for (let idx = 0; idx < upper.length; idx += 1) hull.push(upper[idx]);
  const K = hull.length;

  if (K <= 2) {
    const x0 = xs[hull[0]];
    const y0 = ys[hull[0]];
    const x1 = K === 2 ? xs[hull[1]] : x0;
    const y1 = K === 2 ? ys[hull[1]] : y0;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    return {
      cx: (x0 + x1) * 0.5,
      cy: (y0 + y1) * 0.5,
      a: len * 0.5 + pad,
      b: pad,
      ux: len > 1e-6 ? dx / len : 1,
      uy: len > 1e-6 ? dy / len : 0,
    };
  }

  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;
  const invSpan = 1 / span;
  if (!field.ellipseHx || field.ellipseHx.length < K) {
    const cap = Math.max(32, K * 2);
    field.ellipseHx = new Float64Array(cap);
    field.ellipseHy = new Float64Array(cap);
    field.ellipseW = new Float64Array(cap);
  }
  const hx = field.ellipseHx;
  const hy = field.ellipseHy;
  const w = field.ellipseW;
  const invK = 1 / K;
  for (let j = 0; j < K; j += 1) {
    hx[j] = (xs[hull[j]] - midX) * invSpan;
    hy[j] = (ys[hull[j]] - midY) * invSpan;
    w[j] = invK;
  }

  let area2 = 0;
  for (let j = 1; j < K - 1; j += 1) {
    area2 += Math.abs(
      (hx[j] - hx[0]) * (hy[j + 1] - hy[0]) - (hy[j] - hy[0]) * (hx[j + 1] - hx[0])
    );
  }
  if (area2 < 1e-8) {
    let bestD2 = -1;
    let pA = 0;
    let pB = 1;
    for (let j = 0; j < K; j += 1) {
      for (let m = j + 1; m < K; m += 1) {
        const dx = xs[hull[m]] - xs[hull[j]];
        const dy = ys[hull[m]] - ys[hull[j]];
        const d2 = dx * dx + dy * dy;
        if (d2 > bestD2) {
          bestD2 = d2;
          pA = j;
          pB = m;
        }
      }
    }
    const x0 = xs[hull[pA]];
    const y0 = ys[hull[pA]];
    const x1 = xs[hull[pB]];
    const y1 = ys[hull[pB]];
    const len = Math.sqrt(bestD2);
    return {
      cx: (x0 + x1) * 0.5,
      cy: (y0 + y1) * 0.5,
      a: len * 0.5 + pad,
      b: pad,
      ux: len > 1e-6 ? (x1 - x0) / len : 1,
      uy: len > 1e-6 ? (y1 - y0) / len : 0,
    };
  }

  for (let iter = 0; iter < 200; iter += 1) {
    let m00 = 0;
    let m01 = 0;
    let m02 = 0;
    let m11 = 0;
    let m12 = 0;
    for (let j = 0; j < K; j += 1) {
      const wj = w[j];
      const xj = hx[j];
      const yj = hy[j];
      m00 += wj * xj * xj;
      m01 += wj * xj * yj;
      m02 += wj * xj;
      m11 += wj * yj * yj;
      m12 += wj * yj;
    }
    const c00 = m11 - m12 * m12;
    const c01 = m12 * m02 - m01;
    const c02 = m01 * m12 - m11 * m02;
    const c11 = m00 - m02 * m02;
    const c12 = m01 * m02 - m00 * m12;
    const c22 = m00 * m11 - m01 * m01;
    const det = m00 * c00 + m01 * c01 + m02 * c02;
    if (!(det > 1e-18)) break;
    const invDet = 1 / det;
    const i00 = c00 * invDet;
    const i01 = c01 * invDet;
    const i02 = c02 * invDet;
    const i11 = c11 * invDet;
    const i12 = c12 * invDet;
    const i22 = c22 * invDet;

    let maxG = -1;
    let maxIdx = 0;
    let minG = Infinity;
    let minIdx = -1;
    for (let j = 0; j < K; j += 1) {
      const xj = hx[j];
      const yj = hy[j];
      const g =
        i00 * xj * xj + 2 * i01 * xj * yj + i11 * yj * yj + 2 * i02 * xj + 2 * i12 * yj + i22;
      if (g > maxG) {
        maxG = g;
        maxIdx = j;
      }
      if (w[j] > 1e-12 && g < minG) {
        minG = g;
        minIdx = j;
      }
    }
    const epsAdd = maxG - 3;
    const epsDrop = minIdx >= 0 ? 3 - minG : 0;
    if (epsAdd <= 1e-6 && epsDrop <= 1e-6) break;
    if (epsAdd >= epsDrop) {
      const alpha = epsAdd / (3 * (maxG - 1));
      const keep = 1 - alpha;
      for (let j = 0; j < K; j += 1) w[j] *= keep;
      w[maxIdx] += alpha;
    } else {
      const wMin = w[minIdx];
      if (wMin >= 1 - 1e-9) break;
      const denom = 3 * (minG - 1);
      const maxStep = wMin / (1 - wMin);
      const step = denom > 1e-12 ? Math.min(epsDrop / denom, maxStep) : maxStep;
      const keep = 1 + step;
      for (let j = 0; j < K; j += 1) w[j] *= keep;
      w[minIdx] = Math.max(0, w[minIdx] - step);
    }
  }

  let ncx = 0;
  let ncy = 0;
  for (let j = 0; j < K; j += 1) {
    ncx += w[j] * hx[j];
    ncy += w[j] * hy[j];
  }
  const cx = midX + ncx * span;
  const cy = midY + ncy * span;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let j = 0; j < K; j += 1) {
    const dx = xs[hull[j]] - cx;
    const dy = ys[hull[j]] - cy;
    const wj = w[j];
    sxx += wj * dx * dx;
    syy += wj * dy * dy;
    sxy += wj * dx * dy;
  }
  const minVar = 16;
  sxx += minVar;
  syy += minVar;

  const tr = sxx + syy;
  const diff = sxx - syy;
  const disc = Math.hypot(diff, 2 * sxy);
  const lam1 = Math.max(minVar, 0.5 * (tr + disc));
  const lam2 = Math.max(minVar, 0.5 * (tr - disc));
  let ux = 1;
  let uy = 0;
  if (disc > 1e-9 * tr) {
    const theta = 0.5 * Math.atan2(2 * sxy, diff);
    ux = Math.cos(theta);
    uy = Math.sin(theta);
  }
  const vx = -uy;
  const vy = ux;
  const invLam1 = 1 / lam1;
  const invLam2 = 1 / lam2;

  let qMax = 0;
  for (let j = 0; j < K; j += 1) {
    const dx = xs[hull[j]] - cx;
    const dy = ys[hull[j]] - cy;
    const pu = dx * ux + dy * uy;
    const pv = dx * vx + dy * vy;
    const q = pu * pu * invLam1 + pv * pv * invLam2;
    if (q > qMax) qMax = q;
  }
  return {
    cx,
    cy,
    a: Math.sqrt(qMax * lam1) + pad,
    b: Math.sqrt(qMax * lam2) + pad,
    ux,
    uy,
  };
}

// Smooth grid-free enclosing ellipse with exact closest-point Euclidean cushion outside
// so orphans flow calmly around the outer boundary of linked nodes without grid steps.
function accumulateOrphanContourForce(
  field,
  structure,
  flags,
  xs,
  ys,
  nodeCount,
  repelRadius,
  orphanPush,
  repelStrength,
  centerStrength,
  ax,
  ay
) {
  const fresh = computeEnclosingEllipse(xs, ys, flags, nodeCount, field);
  if (!fresh) {
    field.orphanEllipse = null;
    return;
  }
  // Smoothly track the fitted ellipse so single peripheral nodes never snap or pump the boundary.
  const prev = field.orphanEllipse;
  let ell = fresh;
  if (prev) {
    const dotSame = prev.ux * fresh.ux + prev.uy * fresh.uy;
    const dotCross = -prev.uy * fresh.ux + prev.ux * fresh.uy;
    let tx = fresh.ux;
    let ty = fresh.uy;
    let ta = fresh.a;
    let tb = fresh.b;
    if (Math.abs(dotCross) > Math.abs(dotSame)) {
      tx = -fresh.uy;
      ty = fresh.ux;
      ta = fresh.b;
      tb = fresh.a;
    }
    if (prev.ux * tx + prev.uy * ty < 0) {
      tx = -tx;
      ty = -ty;
    }
    const alphaPos = 0.08;
    const alphaExpand = 0.14;
    const alphaShrink = 0.04;
    const mx = prev.ux + (tx - prev.ux) * alphaPos;
    const my = prev.uy + (ty - prev.uy) * alphaPos;
    const mLen = Math.hypot(mx, my) || 1;
    ell = {
      cx: prev.cx + (fresh.cx - prev.cx) * alphaPos,
      cy: prev.cy + (fresh.cy - prev.cy) * alphaPos,
      a: prev.a + (ta - prev.a) * (ta > prev.a ? alphaExpand : alphaShrink),
      b: prev.b + (tb - prev.b) * (tb > prev.b ? alphaExpand : alphaShrink),
      ux: mx / mLen,
      uy: my / mLen,
    };
  }
  field.orphanEllipse = ell;
  const { cx, cy, a, b, ux, uy } = ell;
  const vx = -uy;
  const vy = ux;
  const a2 = a * a;
  const b2 = b * b;
  const invA2 = 1 / a2;
  const invB2 = 1 / b2;

  const fixedMask = FIXED | DRAGGED;
  const cushionDist = 24 + orphanPush * Math.min(Math.max(repelRadius * 0.12, 12), 32);
  const centerSetting = centerStrength > 0 ? centerStrength / 0.000025 : 0;
  const repelFactor = Math.max(1, repelStrength / 50);
  const radiusFactor = 1 + Math.max(0, repelRadius - 200) / 400;
  const centerFactor = 1 + Math.max(0, centerSetting) / 100;
  const pushFactor = 0.8 + Math.min(20, Math.max(0, orphanPush)) * 0.02;
  const wallForce =
    2.2 *
    (0.45 + 0.55 * repelFactor * (0.5 + 0.5 * radiusFactor)) *
    (0.65 + 0.35 * centerFactor) *
    pushFactor;
  const interiorCap = Math.max(6, wallForce * 2.5);
  const invCushion = 1 / cushionDist;

  for (let i = 0; i < nodeCount; i += 1) {
    if ((flags[i] & ORPHAN) === 0 || (flags[i] & fixedMask) !== 0) continue;
    const dx = xs[i] - cx;
    const dy = ys[i] - cy;
    const pu = dx * ux + dy * uy;
    const pv = dx * vx + dy * vy;
    const apu = Math.abs(pu);
    const apv = Math.abs(pv);
    if (apu >= a + cushionDist || apv >= b + cushionDist) continue;

    const rho2 = pu * pu * invA2 + pv * pv * invB2;
    if (rho2 <= 1) {
      const mag = Math.min(interiorCap, wallForce + (1 - Math.sqrt(rho2)) * Math.max(12, b * 0.15));
      let nu = pu * invA2;
      let nv = pv * invB2;
      let nMag = Math.hypot(nu, nv);
      if (nMag < 1e-9) {
        const ang = ((Math.imul(i, 2654435761) >>> 0) * TWO_PI) / 4294967296;
        nu = Math.cos(ang);
        nv = Math.sin(ang);
        nMag = 1;
      }
      nu /= nMag;
      nv /= nMag;
      ax[i] += (nu * ux + nv * vx) * mag;
      ay[i] += (nu * uy + nv * vy) * mag;
      continue;
    }

    const ap = a * apu;
    const bp = b * apv;
    const ap2 = ap * ap;
    const bp2 = bp * bp;
    let t = Math.max(ap - a2, bp - b2, 0);
    for (let it = 0; it < 6; it += 1) {
      const ta = t + a2;
      const tb = t + b2;
      const g = ap2 / (ta * ta) + bp2 / (tb * tb) - 1;
      if (Math.abs(g) < 1e-11) break;
      t -= g / (-2 * (ap2 / (ta * ta * ta) + bp2 / (tb * tb * tb)));
      if (t < 0) t = 0;
    }
    const qx = (a2 * apu) / (t + a2);
    const qy = (b2 * apv) / (t + b2);
    const ex = apu - qx;
    const ey = apv - qy;
    const dist = Math.hypot(ex, ey);
    if (dist >= cushionDist) continue;

    let nu;
    let nv;
    if (dist > 1e-9) {
      nu = (pu < 0 ? -ex : ex) / dist;
      nv = (pv < 0 ? -ey : ey) / dist;
    } else {
      const gn = Math.hypot(pu * invA2, pv * invB2) || 1;
      nu = (pu * invA2) / gn;
      nv = (pv * invB2) / gn;
    }
    const u = 1 - dist * invCushion;
    const mag = wallForce * u * u;
    ax[i] += (nu * ux + nv * vx) * mag;
    ay[i] += (nu * uy + nv * vy) * mag;
  }
}

function accumulateP3MRepulsion(
  field,
  structure,
  work,
  flags,
  xs,
  ys,
  nodeCount,
  hasMains,
  hasOrphans,
  repelRadius,
  orphanRadius,
  repelStrength,
  centerStrength,
  orphanPush,
  orphanPushback,
  orphanContour,
  ax,
  ay,
  multiRootCount
) {
  if ((!hasMains && !hasOrphans) || repelStrength <= 0) return;
  const effectiveOrphanPush = orphanContour && hasMains && hasOrphans ? 0 : orphanPush;
  const { bodyRoot } = work;

  if (nodeCount <= SMALL_DIRECT_MAX_NODES) {
    evalSmallDirectRepulsion(
      structure,
      bodyRoot,
      flags,
      xs,
      ys,
      nodeCount,
      repelRadius,
      orphanRadius,
      repelStrength,
      effectiveOrphanPush,
      orphanPushback,
      ax,
      ay
    );
  } else {
    const padRadius = hasOrphans && effectiveOrphanPush > 0 ? orphanRadius : repelRadius;
    computeFieldBounds(field, xs, ys, nodeCount, padRadius);
    solveCascadeLevel(
      field,
      0,
      false,
      null,
      0,
      nodeCount,
      field.boxMinX,
      field.boxMinY,
      field.boxSpan,
      repelRadius,
      orphanRadius,
      null,
      0,
      null,
      0,
      structure,
      work,
      flags,
      xs,
      ys,
      repelStrength,
      effectiveOrphanPush,
      orphanPushback,
      ax,
      ay,
      multiRootCount
    );
  }

  if (orphanContour && hasMains && hasOrphans) {
    accumulateOrphanContourForce(
      field,
      structure,
      flags,
      xs,
      ys,
      nodeCount,
      repelRadius,
      orphanPush,
      repelStrength,
      centerStrength,
      ax,
      ay
    );
  }
}

// Legacy test hook signature retained for module export compatibility.
function setSleepForceProbe() {}

// Reusable per-step scratch arrays, grown geometrically with the simulated subset.
function ensureStepBuffers(cache, nodeCount) {
  let work = cache.work;
  if (!work) work = cache.work = { nodeCap: 0 };
  if (work.nodeCap < nodeCount) {
    const cap = Math.max(64, nodeCount, work.nodeCap * 2);
    work.nodeCap = cap;
    work.flags = new Uint8Array(cap);
    work.pinX = new Float64Array(cap);
    work.pinY = new Float64Array(cap);
    work.orbitAnchors = new Array(cap);
    work.orbitIdx = new Int32Array(cap);
    work.orbitRadius = new Float64Array(cap);
    work.orbitAngle = new Float64Array(cap);
    work.orbitState = new Int32Array(cap);
    work.orbitEpoch = 0;
    work.orbitNodes = new Int32Array(cap);
    work.bodyRoot = new Int32Array(cap);
    work.bodyMass = new Float64Array(cap);
    work.assemblyHead = new Int32Array(cap);
    work.assemblyNext = new Int32Array(cap);
    work.assemblyCount = new Int32Array(cap);
    work.multiRoots = new Int32Array(cap);
    work.assemblyNodes = new Int32Array(cap);
    work.xs = new Float64Array(cap);
    work.ys = new Float64Array(cap);
    work.multipliers = new Float64Array(cap);
    work.multiplierRead = new Uint8Array(cap);
    work.ax = new Float64Array(cap);
    work.ay = new Float64Array(cap);
  }
  return work;
}

// Graph-shaped arrays of the simulated subset, rebuilt only when graph, visibility or
// degrees change.
function ensureStructure(view, cache, filter, excludeDarkEnergy) {
  const previous = cache.structure;
  if (
    previous &&
    previous.viewNodes === view.nodes &&
    previous.viewEdges === view.edges &&
    previous.viewEdgeCount === view.edges.length &&
    previous.nodeById === view.nodeById &&
    previous.filter === filter &&
    previous.excludeDarkEnergy === excludeDarkEnergy
  ) {
    let index = 0;
    let same = true;
    for (const node of view.nodes) {
      if (filter && !filter.has(node.id)) continue;
      if (excludeDarkEnergy && node.meta?.darkEnergy) continue;
      if (
        previous.nodes[index] !== node ||
        (!filter && previous.degree[index] !== Number(node.degree || 0))
      ) {
        same = false;
        break;
      }
      index += 1;
    }
    if (same && index === previous.count) return previous;
  }

  const nodes = [];
  for (const node of view.nodes) {
    if (filter && !filter.has(node.id)) continue;
    if (excludeDarkEnergy && node.meta?.darkEnergy) continue;
    nodes.push(node);
  }
  const count = nodes.length;
  const indexById = new Map(nodes.map((node, index) => [node.id, index]));
  const degree = new Float64Array(count);
  if (filter) {
    for (const edge of view.edges) {
      const source = indexById.get(edge.source);
      const target = indexById.get(edge.target);
      if (source === undefined || target === undefined) continue;
      degree[source] += 1;
      degree[target] += 1;
    }
  } else {
    for (let index = 0; index < count; index++) degree[index] = Number(nodes[index].degree || 0);
  }
  const sources = [];
  const targets = [];
  for (const edge of view.edges) {
    if (filter && (!filter.has(edge.source) || !filter.has(edge.target))) continue;
    const sourceNode = view.nodeById.get(edge.source);
    const targetNode = view.nodeById.get(edge.target);
    if (!sourceNode || !targetNode) continue;
    const source = indexById.get(sourceNode.id);
    const target = indexById.get(targetNode.id);
    if (source === undefined || target === undefined) continue;
    sources.push(source);
    targets.push(target);
  }
  const edgeCount = sources.length;
  const mass = new Float64Array(count);
  const orphans = [];
  const mains = [];
  for (let index = 0; index < count; index++) {
    const deg = degree[index];
    mass[index] = 1 + Math.max(0, deg - 1) * DEGREE_MASS_FACTOR;
    if (deg === 0) orphans.push(index);
    else mains.push(index);
  }
  const structure = {
    viewNodes: view.nodes,
    viewEdges: view.edges,
    viewEdgeCount: view.edges.length,
    nodeById: view.nodeById,
    filter,
    excludeDarkEnergy,
    nodes,
    count,
    indexById,
    degree,
    mass,
    orphans,
    mains,
    edgeCount,
    edgeSource: Int32Array.from(sources),
    edgeTarget: Int32Array.from(targets),
  };
  cache.structure = structure;
  return structure;
}

// Same arithmetic as updateLayoutCenter for the simulated subset and its degrees.
function updateLayoutCenterFromDegrees(view, nodes, degree) {
  let sumMainX = 0;
  let sumMainY = 0;
  let mainCount = 0;
  for (let index = 0; index < nodes.length; index++) {
    if (degree[index] === 0) continue;
    sumMainX += nodes[index].x;
    sumMainY += nodes[index].y;
    mainCount += 1;
  }
  if (mainCount > 0) {
    view.layoutCenter.x = sumMainX / mainCount;
    view.layoutCenter.y = sumMainY / mainCount;
    return;
  }
  let sumAllX = 0;
  let sumAllY = 0;
  for (const node of nodes) {
    sumAllX += node.x;
    sumAllY += node.y;
  }
  view.layoutCenter.x = sumAllX / nodes.length;
  view.layoutCenter.y = sumAllY / nodes.length;
}

// Compute current layout center from core nodes, falling back to all nodes when needed.
function updateLayoutCenter(view, nodesForCenter = view.nodes, degreeById = null) {
  const sourceNodes = Array.isArray(nodesForCenter) ? nodesForCenter : view.nodes;
  if (sourceNodes.length === 0) {
    view.layoutCenter.x = 0;
    view.layoutCenter.y = 0;
    return;
  }

  let sumMainX = 0;
  let sumMainY = 0;
  let mainCount = 0;
  for (const node of sourceNodes) {
    const degree =
      degreeById instanceof Map ? Number(degreeById.get(node.id) || 0) : Number(node.degree || 0);
    const isOrphan = degree === 0;
    if (isOrphan) continue;
    sumMainX += node.x;
    sumMainY += node.y;
    mainCount += 1;
  }

  if (mainCount > 0) {
    view.layoutCenter.x = sumMainX / mainCount;
    view.layoutCenter.y = sumMainY / mainCount;
    return;
  }

  let sumAllX = 0;
  let sumAllY = 0;
  for (const node of sourceNodes) {
    sumAllX += node.x;
    sumAllY += node.y;
  }
  view.layoutCenter.x = sumAllX / sourceNodes.length;
  view.layoutCenter.y = sumAllY / sourceNodes.length;
}

// Camera smoothing per frame to avoid jumpy panning and zooming.
function stepCameraSmoothing(view) {
  const smooth = 0.22;
  view.camera.x += (view.cameraTarget.x - view.camera.x) * smooth;
  view.camera.y += (view.cameraTarget.y - view.camera.y) * smooth;
  view.camera.zoom += (view.cameraTarget.zoom - view.camera.zoom) * smooth;
  for (const key of ['x', 'y', 'zoom']) {
    if (Math.abs(view.cameraTarget[key] - view.camera[key]) < 0.00001)
      view.camera[key] = view.cameraTarget[key];
  }
}

// Force simulation step: nested field cascade repulsion, springs, self-forces,
// discrete relaxation, pin/orbit constraints, and light visual smoothing.
function stepSimulation(view) {
  if (view.nodes.length === 0) {
    stepLayoutAutosave(view);
    return;
  }
  if (view.layoutPaused && !view.dragNodeId) {
    stepLayoutAutosave(view);
    return;
  }

  const filterVisibleNodeIds = getPhysicsVisibleNodeIds(view);
  const hasPhysicsFilter = filterVisibleNodeIds instanceof Set;
  if (hasPhysicsFilter) {
    for (const node of view.nodes) {
      if (filterVisibleNodeIds.has(node.id)) continue;
      node.vx = 0;
      node.vy = 0;
    }
  }
  let cache = physicsCaches.get(view);
  if (!cache) physicsCaches.set(view, (cache = { structure: null, field: null, work: null }));
  const structure = ensureStructure(
    view,
    cache,
    hasPhysicsFilter ? filterVisibleNodeIds : null,
    !!view.plugin.data?.dark_energy?.length
  );
  const nodes = structure.nodes;
  const nodeCount = structure.count;
  if (nodeCount === 0) {
    view.layoutPaused = true;
    stepLayoutAutosave(view);
    return;
  }
  updateLayoutCenterFromDegrees(view, nodes, structure.degree);

  const settings = view.plugin.getSettings();
  let sleepStates = layoutSleepStates.get(view);
  if (!sleepStates) {
    sleepStates = new WeakMap();
    layoutSleepStates.set(view, sleepStates);
  }

  const {
    repelStrength,
    centerStrength,
    baseLinkStrength,
    linkDistance,
    repelRadius,
    orphanContour,
    orphanPush,
    orphanPushback,
    orphanRadiusScale,
    maxCenterForce,
    maxSpeed,
    stepGain,
    maxDiscreteStep,
    maxAlignedStep,
    maskRetention,
    maskGain,
    settleVelocityEps,
    settleAccelEps,
    stepsPerFrame,
  } = getPhysicsParameters(view.plugin);
  const hasRepel = repelStrength > 0;
  const hasCenter = centerStrength > 0;
  const hasLink = baseLinkStrength > 0 && structure.edgeCount > 0;
  const orphanCenterScale = hasRepel ? 1 : 0;
  const orphanRepelRadius = repelRadius * orphanRadiusScale;

  let physStates = layoutPhysStates.get(view);
  if (!physStates) {
    physStates = new WeakMap();
    layoutPhysStates.set(view, physStates);
  }

  const work = ensureStepBuffers(cache, nodeCount);
  const {
    flags,
    pinX,
    pinY,
    orbitAnchors,
    orbitIdx,
    orbitRadius,
    orbitAngle,
    orbitState,
    orbitNodes,
    bodyRoot,
    bodyMass,
    assemblyHead,
    assemblyNext,
    assemblyCount,
    multiRoots,
    xs,
    ys,
  } = work;
  const { mass } = structure;
  flags.fill(0, 0, nodeCount);
  let orbitCount = 0;
  const nodePhysStates =
    work.nodePhysStates && work.nodePhysStates.length >= nodeCount
      ? work.nodePhysStates
      : (work.nodePhysStates = new Array(nodeCount));
  for (let i = 0; i < nodeCount; i++) {
    const node = nodes[i];
    if (structure.degree[i] === 0) flags[i] |= ORPHAN;
    const pin = view.plugin.getPin(node.id);
    if (pin) {
      flags[i] |= PINNED | FIXED;
      pinX[i] = pin.x;
      pinY[i] = pin.y;
    }
    let st = physStates.get(node);
    if (!st) {
      st = {
        px: node.x,
        py: node.y,
        lastDx: 0,
        lastDy: 0,
        stepScale: 1,
        dispVx: 0,
        dispVy: 0,
        lastOutX: node.x,
        lastOutY: node.y,
      };
      physStates.set(node, st);
    } else if (Math.abs(node.x - st.lastOutX) > 1e-6 || Math.abs(node.y - st.lastOutY) > 1e-6) {
      st.px = node.x;
      st.py = node.y;
      st.lastDx = 0;
      st.lastDy = 0;
      st.stepScale = 1;
      st.dispVx = 0;
      st.dispVy = 0;
      st.lastOutX = node.x;
      st.lastOutY = node.y;
    }
    if (pin) {
      st.px = pin.x;
      st.py = pin.y;
      st.lastDx = 0;
      st.lastDy = 0;
      st.stepScale = 1;
    }
    nodePhysStates[i] = st;
    xs[i] = st.px;
    ys[i] = st.py;
    const orbitPin = view.plugin.getOrbitPin(node.id);
    if (!orbitPin) continue;
    const anchorNode = view.nodeById.get(orbitPin.anchor_id);
    if (!anchorNode) continue;
    flags[i] |= ORBIT | FIXED;
    orbitAnchors[i] = anchorNode;
    const aIdx = structure.indexById.get(anchorNode.id);
    orbitIdx[i] = aIdx !== undefined ? aIdx : -1;
    orbitRadius[i] = orbitPin.radius;
    orbitAngle[i] = orbitPin.angle;
    orbitNodes[orbitCount++] = i;
  }
  const activelyDraggedNodeIds = new Set();
  if (view.dragNodeId) activelyDraggedNodeIds.add(view.dragNodeId);
  if (view.dragSelectionOffsets instanceof Map) {
    for (const nodeId of view.dragSelectionOffsets.keys()) {
      if (!nodeId) continue;
      activelyDraggedNodeIds.add(nodeId);
    }
  }
  for (const nodeId of activelyDraggedNodeIds) {
    const index = structure.indexById.get(nodeId);
    if (index !== undefined) {
      flags[index] |= DRAGGED;
      const node = nodes[index];
      const st = nodePhysStates[index];
      st.px = node.x;
      st.py = node.y;
      st.lastDx = 0;
      st.lastDy = 0;
      st.stepScale = 1;
      st.dispVx = 0;
      st.dispVy = 0;
      st.lastOutX = node.x;
      st.lastOutY = node.y;
      xs[index] = st.px;
      ys[index] = st.py;
    }
  }
  let hasMovableNodes = false;
  for (let i = 0; i < nodeCount && !hasMovableNodes; i++) {
    hasMovableNodes = !(flags[i] & (FIXED | DRAGGED));
  }
  if (!view.dragNodeId && !hasMovableNodes) {
    view.layoutPaused = true;
    stepLayoutAutosave(view);
    return;
  }

  const syncOrbitPositions = (syncXs) => {
    if (!orbitCount) return;
    if (work.orbitEpoch >= 0x7ffffff0) {
      orbitState.fill(0);
      work.orbitEpoch = 0;
    }
    const stamp = (work.orbitEpoch += 1);
    const resolve = (oi) => {
      const idx = orbitNodes[oi];
      if (flags[idx] & (PINNED | DRAGGED)) return;
      if (orbitState[idx] === stamp) return;
      let curr = idx;
      let top = 0;
      const stack = [];
      while (curr >= 0 && (flags[curr] & ORBIT) !== 0 && orbitState[curr] !== stamp) {
        if (flags[curr] & (PINNED | DRAGGED)) break;
        orbitState[curr] = stamp;
        stack[top++] = curr;
        curr = orbitIdx[curr];
      }
      for (let k = top - 1; k >= 0; k--) {
        const target = stack[k];
        const targetNode = nodes[target];
        const targetSt = nodePhysStates[target];
        const anchorNode = orbitAnchors[target];
        if (!anchorNode) continue;
        const aIdx = orbitIdx[target];
        const anchorSt = aIdx >= 0 ? nodePhysStates[aIdx] : physStates.get(anchorNode);
        const axPos = anchorSt ? anchorSt.px : anchorNode.x;
        const ayPos = anchorSt ? anchorSt.py : anchorNode.y;
        const cosA = Math.cos(orbitAngle[target]);
        const sinA = Math.sin(orbitAngle[target]);
        targetSt.px = axPos + cosA * orbitRadius[target];
        targetSt.py = ayPos + sinA * orbitRadius[target];
        if (syncXs) {
          xs[target] = targetSt.px;
          ys[target] = targetSt.py;
        } else {
          targetNode.x = anchorNode.x + cosA * orbitRadius[target];
          targetNode.y = anchorNode.y + sinA * orbitRadius[target];
          targetNode.vx = anchorNode.vx;
          targetNode.vy = anchorNode.vy;
          targetSt.lastOutX = targetNode.x;
          targetSt.lastOutY = targetNode.y;
        }
      }
    };
    for (let oi = 0; oi < orbitCount; oi++) resolve(oi);
  };
  syncOrbitPositions(true);

  bodyMass.fill(0, 0, nodeCount);
  assemblyHead.fill(-1, 0, nodeCount);
  assemblyCount.fill(0, 0, nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    if (flags[i] & (FIXED | DRAGGED)) {
      bodyRoot[i] = -1;
    } else {
      bodyRoot[i] = i;
      bodyMass[i] = mass[i];
      assemblyNext[i] = -1;
      assemblyHead[i] = i;
      assemblyCount[i] = 1;
    }
  }
  let multiRootCount = 0;
  for (let oi = 0; oi < orbitCount; oi++) {
    const idx = orbitNodes[oi];
    if (flags[idx] & (PINNED | DRAGGED)) continue;
    if (work.orbitEpoch >= 0x7ffffff0) {
      orbitState.fill(0);
      work.orbitEpoch = 0;
    }
    const stamp = (work.orbitEpoch += 1);
    let curr = idx;
    let blocked = false;
    while (curr >= 0 && (flags[curr] & ORBIT) !== 0) {
      if ((flags[curr] & (PINNED | DRAGGED)) !== 0 || orbitState[curr] === stamp) {
        blocked = true;
        break;
      }
      orbitState[curr] = stamp;
      curr = orbitIdx[curr];
    }
    const root = !blocked && curr >= 0 && bodyRoot[curr] >= 0 ? bodyRoot[curr] : -1;
    bodyRoot[idx] = root;
    if (root >= 0) {
      bodyMass[root] += mass[idx];
      assemblyNext[idx] = assemblyHead[root];
      assemblyHead[root] = idx;
      if (assemblyCount[root] === 1) multiRoots[multiRootCount++] = root;
      assemblyCount[root] += 1;
    }
  }

  const { multipliers, multiplierRead } = work;
  multiplierRead.fill(0, 0, nodeCount);
  const multiplierContext = {};
  if (hasLink) {
    for (let e = 0; e < structure.edgeCount; e++) {
      const s = structure.edgeSource[e];
      const t = structure.edgeTarget[e];
      if (bodyRoot[s] === bodyRoot[t]) continue;
      if (!multiplierRead[s]) {
        multipliers[s] = view.plugin.getNodeMultiplier(nodes[s].id, multiplierContext);
        multiplierRead[s] = 1;
      }
      if (!multiplierRead[t]) {
        multipliers[t] = view.plugin.getNodeMultiplier(nodes[t].id, multiplierContext);
        multiplierRead[t] = 1;
      }
    }
  }

  const { ax, ay } = work;
  ax.fill(0, 0, nodeCount);
  ay.fill(0, 0, nodeCount);
  const darkEnergyTargets = getDarkEnergyTargets(view);
  const hasDarkEnergyTargets = darkEnergyTargets.size > 0;
  const accel = { ax: 0, ay: 0 };
  const pulseNowMs = Date.now();
  const activeWaves = activePulseWaves(view, pulseNowMs);
  const preparedPulseWaves = activeWaves.length
    ? activeWaves.map((wave) => ({ wave, front: pulseFront(wave, pulseNowMs) }))
    : null;
  const hasDarkEnergy =
    hasDarkEnergyTargets &&
    view.plugin.data?.dark_energy?.some(
      (item) => view.nodeById.has(item.id) && (item.strength > 0 || item.repulsion > 0)
    );
  const noForces = !hasRepel && !hasCenter && !hasLink && !hasDarkEnergy && !preparedPulseWaves;
  const addSelfForces = (node, index) => {
    if (hasDarkEnergyTargets) {
      applyDarkEnergyForce(view, node, accel, darkEnergyTargets, xs[index], ys[index]);
    }
    if (preparedPulseWaves && node.id !== view.dragNodeId) {
      const pulse = pulseForce(view, node, pulseNowMs, preparedPulseWaves, xs[index], ys[index]);
      if (pulse) {
        accel.ax += pulse[0];
        accel.ay += pulse[1];
      }
    }
    if (hasCenter && node.id !== view.dragNodeId) {
      const nodeCenterScale = structure.degree[index] === 0 ? orphanCenterScale : 1;
      const centerFx = (0 - xs[index]) * centerStrength * nodeCenterScale;
      const centerFy = (0 - ys[index]) * centerStrength * nodeCenterScale;
      const centerMag = Math.sqrt(centerFx * centerFx + centerFy * centerFy);
      if (centerMag > maxCenterForce) {
        const centerScale = maxCenterForce / centerMag;
        accel.ax += centerFx * centerScale;
        accel.ay += centerFy * centerScale;
      } else {
        accel.ax += centerFx;
        accel.ay += centerFy;
      }
    }
  };

  const field = (cache.field = ensureRepelFieldCapacity(cache.field, nodeCount));
  const hasMains = structure.mains.length > 0;
  const hasOrphs = structure.orphans.length > 0;
  if (hasRepel) {
    accumulateP3MRepulsion(
      field,
      structure,
      work,
      flags,
      xs,
      ys,
      nodeCount,
      hasMains,
      hasOrphs,
      repelRadius,
      orphanRepelRadius,
      repelStrength,
      centerStrength,
      orphanPush,
      orphanPushback,
      orphanContour,
      ax,
      ay,
      multiRootCount
    );
  }
  if (hasLink) {
    linkPairs(structure, bodyRoot, xs, ys, multipliers, baseLinkStrength, linkDistance, ax, ay);
  }
  for (let oi = 0; oi < orbitCount; oi++) {
    const idx = orbitNodes[oi];
    const root = bodyRoot[idx];
    if (root < 0) continue;
    accel.ax = 0;
    accel.ay = 0;
    addSelfForces(nodes[idx], idx);
    ax[root] += accel.ax;
    ay[root] += accel.ay;
  }

  const isDragging = !!(view.dragNodeId || activelyDraggedNodeIds.size > 0);
  const speedProfile = SPEED_PROFILES[isDragging ? 3 : stepsPerFrame] || SPEED_PROFILES[3];
  const { baseScale, flightCapScale, flightBoostMax, flightRamp, maskSpringScale } = speedProfile;
  const timeScale = isDragging
    ? 1
    : Math.max(1, Math.min(1.5, Number(view._physicsFrameTimeScale) || 1));
  const effMaskGain = maskGain * maskSpringScale;
  const effMaxSpeed = maxSpeed * Math.max(1, flightCapScale * timeScale);
  let movingNodeCount = 0;
  let awakeNodeCount = 0;
  for (let i = 0; i < nodeCount; i++) {
    const node = nodes[i];
    const nodeFlags = flags[i];
    const st = nodePhysStates[i];

    if (nodeFlags & DRAGGED) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    if (nodeFlags & PINNED) {
      node.x = pinX[i];
      node.y = pinY[i];
      st.lastOutX = pinX[i];
      st.lastOutY = pinY[i];
      st.dispVx = 0;
      st.dispVy = 0;
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    if (nodeFlags & ORBIT) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }

    accel.ax = ax[i];
    accel.ay = ay[i];
    addSelfForces(node, i);

    const nodeMass = bodyMass[i];
    const accelXRaw = accel.ax / nodeMass;
    const accelYRaw = accel.ay / nodeMass;
    const accelMag = Math.hypot(accelXRaw, accelYRaw);
    const errX0 = st.px - node.x;
    const errY0 = st.py - node.y;
    const errMag0 = Math.hypot(errX0, errY0);
    const dispSp0 = Math.hypot(st.dispVx, st.dispVy);
    let stillFrames = sleepStates.get(node) || 0;

    if (
      stillFrames >= 8 &&
      accelMag < settleAccelEps * 2 &&
      dispSp0 < settleVelocityEps * 2 &&
      errMag0 < settleVelocityEps * 2
    ) {
      node.vx = 0;
      node.vy = 0;
      st.dispVx = 0;
      st.dispVy = 0;
      continue;
    }
    if (stillFrames >= 8) stillFrames = 0;

    if (!noForces && accelMag >= settleAccelEps) {
      const ux = accelXRaw / accelMag;
      const uy = accelYRaw / accelMag;
      const prevMag = Math.hypot(st.lastDx, st.lastDy);
      if (prevMag > 1e-4) {
        const cosAlign = (ux * st.lastDx + uy * st.lastDy) / prevMag;
        if (cosAlign < -0.2) {
          st.stepScale = Math.max(0.0625, Math.min(0.5, st.stepScale * 0.5));
        } else if (cosAlign > 0.82 && accelMag > 0.22) {
          st.stepScale =
            st.stepScale < 1
              ? Math.min(1, st.stepScale * 1.08)
              : Math.min(flightBoostMax, st.stepScale * flightRamp);
        } else if (cosAlign > 0.68 && accelMag > 0.04) {
          st.stepScale =
            st.stepScale < 1
              ? Math.min(1, st.stepScale * 1.08)
              : st.stepScale > 3.5
                ? Math.max(3.5, st.stepScale * 0.7)
                : Math.min(3.5, st.stepScale * 1.12);
        } else if (cosAlign > 0.15) {
          st.stepScale =
            st.stepScale < 1 ? Math.min(1, st.stepScale * 1.05) : Math.max(1, st.stepScale * 0.65);
        } else {
          st.stepScale = st.stepScale > 1 ? Math.max(1, st.stepScale * 0.4) : st.stepScale;
        }
      }
      if (st.stepScale > flightBoostMax) st.stepScale = flightBoostMax;
      const alignBoost = st.stepScale > 1 ? st.stepScale : 1;
      const dampCut = st.stepScale < 1 ? st.stepScale : 1;
      const flightFrac =
        st.stepScale > 1 ? Math.min(1, (st.stepScale - 1) / Math.max(1, flightBoostMax * 0.35)) : 0;
      const flightTime = 1 + (timeScale - 1) * flightFrac;
      const effCapScale = baseScale + (flightCapScale - baseScale) * flightFrac;
      const localCap =
        st.stepScale > 1
          ? Math.min(
              MAX_FLIGHT_STEP_CAP,
              Math.min(maxAlignedStep * effCapScale, maxDiscreteStep * baseScale * alignBoost) *
                flightTime
            )
          : maxDiscreteStep * baseScale;
      const rawDisp = accelMag * stepGain * baseScale * alignBoost * flightTime;
      const baseDisp = (rawDisp * localCap) / (rawDisp + localCap);
      const physDisp = baseDisp * dampCut;
      const dxPhys = ux * physDisp;
      const dyPhys = uy * physDisp;
      st.px += dxPhys;
      st.py += dyPhys;
      st.lastDx = dxPhys;
      st.lastDy = dyPhys;
    } else {
      st.lastDx = 0;
      st.lastDy = 0;
      st.stepScale = 1;
    }

    const errX = st.px - node.x;
    const errY = st.py - node.y;
    if (noForces) {
      st.dispVx *= 0.5;
      st.dispVy *= 0.5;
    } else {
      st.dispVx = st.dispVx * maskRetention + errX * effMaskGain;
      st.dispVy = st.dispVy * maskRetention + errY * effMaskGain;
    }
    let dispSpeed = Math.hypot(st.dispVx, st.dispVy);
    if (dispSpeed > effMaxSpeed) {
      const ratio = effMaxSpeed / dispSpeed;
      st.dispVx *= ratio;
      st.dispVy *= ratio;
      dispSpeed = effMaxSpeed;
    }
    const errMag = Math.hypot(errX, errY);
    if (dispSpeed < settleVelocityEps && errMag < settleVelocityEps) {
      node.x = st.px;
      node.y = st.py;
      st.dispVx = 0;
      st.dispVy = 0;
    } else {
      node.x += st.dispVx;
      node.y += st.dispVy;
    }

    const remErr = Math.hypot(st.px - node.x, st.py - node.y);
    const remSp = Math.hypot(st.dispVx, st.dispVy);
    const physMoved = Math.hypot(st.lastDx, st.lastDy);
    if (
      remSp < settleVelocityEps &&
      remErr < settleVelocityEps &&
      accelMag < settleAccelEps &&
      physMoved < settleVelocityEps
    ) {
      node.x = st.px;
      node.y = st.py;
      st.dispVx = 0;
      st.dispVy = 0;
      node.vx = 0;
      node.vy = 0;
      stillFrames += 1;
    } else {
      node.vx = st.dispVx;
      node.vy = st.dispVy;
      stillFrames = 0;
      movingNodeCount += 1;
    }
    st.lastOutX = node.x;
    st.lastOutY = node.y;

    if (stillFrames !== (sleepStates.get(node) || 0)) {
      sleepStates.set(node, stillFrames);
    }
    if (stillFrames < 8) awakeNodeCount += 1;
  }

  syncOrbitPositions(false);

  if (movingNodeCount > 0 && typeof view.markNodeSpatialIndexDirty === 'function') {
    view.markNodeSpatialIndexDirty();
  }

  if (settings.layout_autosave && !view.isSearchFilled() && movingNodeCount > 0) {
    view.layoutAutosaveDirty = true;
    view.layoutPaused = false;
  }
  stepLayoutAutosave(view, movingNodeCount > 0);

  if (
    !view.dragNodeId &&
    !activelyDraggedNodeIds.size &&
    awakeNodeCount === 0 &&
    !activePulseWaves(view).length
  ) {
    view.layoutPaused = true;
    const readMultipliers = new Map();
    for (let i = 0; i < nodeCount; i++) {
      if (multiplierRead[i]) readMultipliers.set(nodes[i].id, multipliers[i]);
    }
    layoutSleepSignatures.set(view, layoutSleepSignature(view, readMultipliers, multiplierContext));
  }
}

// Smooth visual interpolation between discrete physics ticks without feeding energy back into forces.
function stepDisplayMask(view) {
  if (!view?.nodes?.length || view.layoutPaused) return false;
  const physStates = layoutPhysStates.get(view);
  if (!physStates) return false;
  const { maskRetention, maskGain, maxSpeed, settleVelocityEps, stepsPerFrame } =
    getPhysicsParameters(view.plugin);
  const speedProfile = SPEED_PROFILES[stepsPerFrame] || SPEED_PROFILES[3];
  const effMaskGain = maskGain * speedProfile.maskSpringScale;
  const effMaxSpeed = maxSpeed * Math.max(1, speedProfile.flightCapScale);
  const orbitNodes = [];
  let moved = false;
  for (const node of view.nodes) {
    if (
      node.id === view.dragNodeId ||
      view.dragSelectionOffsets?.has(node.id) ||
      view.plugin.getPin(node.id)
    ) {
      continue;
    }
    const orbitPin = view.plugin.getOrbitPin(node.id);
    if (orbitPin) {
      orbitNodes.push([node, orbitPin]);
      continue;
    }
    const st = physStates.get(node);
    if (!st) continue;
    if (Math.abs(node.x - st.lastOutX) > 1e-6 || Math.abs(node.y - st.lastOutY) > 1e-6) {
      st.px = node.x;
      st.py = node.y;
      st.lastOutX = node.x;
      st.lastOutY = node.y;
      st.dispVx = 0;
      st.dispVy = 0;
      continue;
    }
    const errX = st.px - node.x;
    const errY = st.py - node.y;
    if (
      Math.abs(errX) < settleVelocityEps &&
      Math.abs(errY) < settleVelocityEps &&
      Math.abs(st.dispVx) < settleVelocityEps &&
      Math.abs(st.dispVy) < settleVelocityEps
    ) {
      continue;
    }
    st.dispVx = st.dispVx * maskRetention + errX * effMaskGain;
    st.dispVy = st.dispVy * maskRetention + errY * effMaskGain;
    let dispSpeed = Math.hypot(st.dispVx, st.dispVy);
    if (dispSpeed > effMaxSpeed) {
      const ratio = effMaxSpeed / dispSpeed;
      st.dispVx *= ratio;
      st.dispVy *= ratio;
      dispSpeed = effMaxSpeed;
    }
    if (dispSpeed < settleVelocityEps && Math.hypot(errX, errY) < settleVelocityEps) {
      node.x = st.px;
      node.y = st.py;
      st.dispVx = 0;
      st.dispVy = 0;
      node.vx = 0;
      node.vy = 0;
    } else {
      node.x += st.dispVx;
      node.y += st.dispVy;
      node.vx = st.dispVx;
      node.vy = st.dispVy;
      moved = true;
    }
    st.lastOutX = node.x;
    st.lastOutY = node.y;
  }
  if (moved && orbitNodes.length) {
    for (const [node, orbitPin] of orbitNodes) {
      const anchor = view.nodeById.get(orbitPin.anchor_id);
      if (!anchor) continue;
      node.x = anchor.x + Math.cos(orbitPin.angle) * orbitPin.radius;
      node.y = anchor.y + Math.sin(orbitPin.angle) * orbitPin.radius;
      node.vx = anchor.vx;
      node.vy = anchor.vy;
      const st = physStates.get(node);
      if (st) {
        st.lastOutX = node.x;
        st.lastOutY = node.y;
      }
    }
  }
  if (moved && typeof view.markNodeSpatialIndexDirty === 'function') {
    view.markNodeSpatialIndexDirty();
  }
  return moved;
}

// Orbit radius helper: keep node spacing readable while respecting a minimum radius.
function getOrbitRadiusBySpacing(
  plugin,
  orbitNodeCount,
  minRadius = 1,
  orbitDistance = DEFAULT_ORBIT_DISTANCE
) {
  const safeDistance = plugin.clampNumber(
    orbitDistance,
    ORBIT_DISTANCE_MIN,
    ORBIT_DISTANCE_MAX,
    DEFAULT_ORBIT_DISTANCE
  );
  const safeMinRadius = plugin.clampNumber(minRadius, 1, 100, 1);
  const safeOrbitNodeCount = Math.max(1, Number(orbitNodeCount) || 1);
  const radiusBySpacing = (safeOrbitNodeCount * safeDistance) / TWO_PI;
  return Math.max(safeMinRadius, radiusBySpacing);
}

// Anchor orbit radius helper: scales smoothly across 1-100 while maintaining readable node spacing.
function getOrbitRadiusForAnchor(plugin, orbitNodeCount, orbitDistance = DEFAULT_ORBIT_DISTANCE) {
  const safeOrbitNodeCount = Math.max(4, Number(orbitNodeCount) || 1);
  return getOrbitRadiusBySpacing(plugin, safeOrbitNodeCount, 1, orbitDistance);
}

// Recompute persisted orbit radii and reposition orbit-pinned nodes for one anchor or all anchors.
function recomputeOrbitRadii(view, targetAnchorId = null, explicitOrbitDistance = null) {
  const orbitPins = view.plugin.data.orbit_pins || {};
  const orbitNodeIdsByAnchor = new Map();

  for (const [orbitNodeId, orbitMeta] of Object.entries(orbitPins)) {
    const anchorId = String(orbitMeta?.anchor_id || '').trim();
    if (!anchorId) continue;
    if (targetAnchorId && anchorId !== targetAnchorId) continue;
    if (!view.nodeById.has(orbitNodeId)) continue;
    if (!view.nodeById.has(anchorId)) continue;
    if (!orbitNodeIdsByAnchor.has(anchorId)) orbitNodeIdsByAnchor.set(anchorId, []);
    orbitNodeIdsByAnchor.get(anchorId).push(orbitNodeId);
  }

  const physStates = layoutPhysStates.get(view);
  let changed = false;
  for (const [anchorId, orbitNodeIds] of orbitNodeIdsByAnchor.entries()) {
    let distance = explicitOrbitDistance;
    if (distance == null) {
      const existing = orbitNodeIds
        .map((id) => Number(orbitPins[id]?.distance))
        .find((val) => Number.isFinite(val));
      if (existing != null) {
        distance = existing;
      } else {
        const firstRadius = Number(orbitPins[orbitNodeIds[0]]?.radius);
        distance = Number.isFinite(firstRadius)
          ? Math.round((firstRadius * TWO_PI) / Math.max(4, orbitNodeIds.length))
          : DEFAULT_ORBIT_DISTANCE;
      }
    }
    distance = view.plugin.clampNumber(
      distance,
      ORBIT_DISTANCE_MIN,
      ORBIT_DISTANCE_MAX,
      DEFAULT_ORBIT_DISTANCE
    );
    const orbitRadius = getOrbitRadiusForAnchor(view.plugin, orbitNodeIds.length, distance);
    const anchorNode = view.nodeById.get(anchorId);
    if (!anchorNode) continue;

    for (const orbitNodeId of orbitNodeIds) {
      const orbitMeta = orbitPins[orbitNodeId];
      if (!orbitMeta) continue;
      if (Number(orbitMeta.radius) !== orbitRadius || Number(orbitMeta.distance) !== distance) {
        orbitMeta.radius = orbitRadius;
        orbitMeta.distance = distance;
        changed = true;
      }

      const orbitNode = view.nodeById.get(orbitNodeId);
      if (!orbitNode) continue;
      const angle = Number(orbitMeta.angle) || 0;
      orbitNode.x = anchorNode.x + Math.cos(angle) * orbitRadius;
      orbitNode.y = anchorNode.y + Math.sin(angle) * orbitRadius;
      orbitNode.vx = 0;
      orbitNode.vy = 0;
      const st = physStates?.get(orbitNode);
      if (st) {
        st.px = orbitNode.x;
        st.py = orbitNode.y;
        st.lastOutX = orbitNode.x;
        st.lastOutY = orbitNode.y;
        st.dispVx = 0;
        st.dispVy = 0;
      }
    }
  }

  if (changed) view.plugin.schedulePersist();
  if (typeof view.markNodeSpatialIndexDirty === 'function') view.markNodeSpatialIndexDirty();
  kickLayoutSearch(view);
  view.plugin.renderAllViews();
}

export {
  setSleepForceProbe,
  wakeOnPhysicsVisibilityChange,
  resetPhysicsVisibilityBaseline,
  normalizeLayoutSleep,
  captureLayoutSleep,
  restoreLayoutSleep,
  copyLayoutSleepState,
  kickLayoutSearch,
  updateLayoutCenter,
  stepCameraSmoothing,
  stepSimulation,
  stepDisplayMask,
  stepLayoutAutosave,
  getLayoutAutosaveDelay,
  getOrbitRadiusBySpacing,
  getOrbitRadiusForAnchor,
  recomputeOrbitRadii,
  getPhysicsParameters,
};
