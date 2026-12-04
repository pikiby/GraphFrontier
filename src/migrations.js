// Centralized versioned save migration module.
// All knowledge of legacy save keys is strictly isolated in this file.
import {
  DEFAULT_DATA,
  MIN_ZOOM,
  MAX_ZOOM,
  ZOOM_STEP_FACTOR,
  ORBIT_DISTANCE_MIN,
  ORBIT_DISTANCE_MAX,
  isExtensionAllowedByRule,
  normalizeExtensionList,
  normalizeFileTypesRule,
} from './constants.js';
import { normalizeSubgraphs, hierarchy, translateMembers } from './subgraphs.js';

const LATEST_MIGRATION_VERSION = '0.9.8';
const LEGACY_SETTINGS_TABS = { selection: 'files', sets: 'files' };
const CURRENT_SLEEP_SETTINGS_LENGTH = 8;
const CURRENT_CODE_LINK_VERSION = DEFAULT_DATA.code_links.version;
const OBSOLETE_SETTINGS_KEYS = [
  'damping',
  'orbit_distance',
  'orbit_distance_multiplier',
  'label_min_zoom',
  'attachment_size_multiplier',
  'attachment_link_distance_multiplier',
  'attachments_on_orbits',
  'max_multiplier',
  'painted_edge_width',
  'render_resolution_scale',
  'render_sharpness',
  'rotation_speed',
  'magnet_strength',
  'magnet_radius',
  'linked_to_orphan_repel',
  'orphan_to_linked_repel',
];
const SCHEMA_098_SETTINGS_MARKERS = [
  'file_types',
  'self_links',
  'link_groups',
  'orphan_contour',
  'orphan_push',
  'orphan_pushback',
];
const RENDER_MODEL_2_SETTINGS_MARKERS = [
  'show_only_groups',
  'node_shape',
  'grow_duration',
  'wave_depth',
  'pulse_strength',
  'pulse_radius',
  'pulse_softness',
  'pulse_inward',
  'physics_steps_per_frame',
  'wave_speed',
  'wave_brightness',
  'wave_ring_size',
  'edge_pattern',
  'arrow_shape',
  'arrow_size',
  'arrow_zoom',
  'node_border_width',
  'show_code_links',
  'excluded_code_link_extensions',
  'excluded_code_link_kinds',
  ...SCHEMA_098_SETTINGS_MARKERS,
];
const FILE_SETTINGS_KEYS = [
  'file_types',
  'self_links',
  'link_groups',
  'hide_attachments',
  'include_unlinked_attachments',
  'excluded_attachment_extensions',
  'attachment_node_color',
  'show_code_links',
  'excluded_code_link_extensions',
  'excluded_code_link_kinds',
  'show_file_links',
  'link_file_types',
  'excluded_link_kinds',
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(String(version || '').trim());
  if (!match) return [0, 0, 0];
  return [Number(match[1]) || 0, Number(match[2]) || 0, Number(match[3]) || 0];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

function resolveTargetVersion(manifestVersion) {
  return compareSemver(manifestVersion, LATEST_MIGRATION_VERSION) > 0
    ? String(manifestVersion).trim()
    : LATEST_MIGRATION_VERSION;
}

function migrateLegacyNodeSize(size) {
  const value = Number(size);
  if (!Number.isFinite(value)) return size;
  const cap = 4 * Math.max(1, value / 2);
  return clamp(Math.min(cap, 2.2 * value) / 2.2, 0.1, 2);
}

function migrateLegacyEdgeWidth(width, devicePixelRatio) {
  const value = Number(width);
  if (!Number.isFinite(value)) return width;
  return clamp(value * (Number(devicePixelRatio) || 1), 0.1, 5);
}

function hasStoredVisuals(data) {
  return ['settings', 'saved_layout_settings', 'node_visual_settings'].some(
    (key) => isObject(data[key]) && Object.keys(data[key]).length > 0
  );
}

function hasRenderModel2Markers(data) {
  if (!isObject(data)) return false;
  if (
    data.render_model === 2 ||
    isObject(data.legacy_render_settings) ||
    'code_links' in data ||
    'saved_layout_sleep' in data ||
    'custom_links' in data ||
    'annotations' in data
  ) {
    return true;
  }
  return ['settings', 'saved_layout_settings'].some(
    (blockKey) =>
      isObject(data[blockKey]) &&
      RENDER_MODEL_2_SETTINGS_MARKERS.some((marker) => marker in data[blockKey])
  );
}

function has098SchemaMarkers(data) {
  if (!isObject(data)) return false;
  return ['settings', 'saved_layout_settings'].some(
    (blockKey) =>
      isObject(data[blockKey]) &&
      SCHEMA_098_SETTINGS_MARKERS.some((marker) => marker in data[blockKey])
  );
}

function isStaleLayoutSleepEntry(entry) {
  if (!isObject(entry) || entry.version !== 1 || typeof entry.signature !== 'string') return true;
  if (!Array.isArray(entry.nodes)) return true;
  try {
    const parsed = JSON.parse(entry.signature);
    return !Array.isArray(parsed?.[0]) || parsed[0].length !== CURRENT_SLEEP_SETTINGS_LENGTH;
  } catch {
    return true;
  }
}

function hasStaleLayoutSleep(data) {
  return (
    isObject(data?.saved_layout_sleep) &&
    Object.values(data.saved_layout_sleep).some(isStaleLayoutSleepEntry)
  );
}

function hasStaleCodeLinks(data) {
  return isObject(data?.code_links) && data.code_links.version !== CURRENT_CODE_LINK_VERSION;
}

function scaleLegacyLinkDistance(raw) {
  const linkDist = Number(raw);
  if (!Number.isFinite(linkDist) || linkDist <= 50) return raw;
  return Math.round(clamp(linkDist * (DEFAULT_DATA.settings.link_distance / 220), 1, 50));
}

function resolveLegacyOrbitDistance(s) {
  if (!isObject(s)) return null;
  if (s.orbit_distance != null && Number.isFinite(Number(s.orbit_distance))) {
    return Math.round(clamp(Number(s.orbit_distance), ORBIT_DISTANCE_MIN, ORBIT_DISTANCE_MAX));
  }
  if (s.orbit_distance_multiplier != null) {
    const rawMult = Number(s.orbit_distance_multiplier);
    const mult = Number.isFinite(rawMult) ? clamp(rawMult, 0.1, 2) : 0.2;
    const rawDist = Number(s.link_distance);
    const linkDist = Number.isFinite(rawDist)
      ? scaleLegacyLinkDistance(rawDist)
      : DEFAULT_DATA.settings.link_distance;
    return Math.round(clamp(linkDist * mult, ORBIT_DISTANCE_MIN, ORBIT_DISTANCE_MAX));
  }
  return null;
}

function stampOrbitPinsDistance(orbitMap, fallbackDistance) {
  if (!isObject(orbitMap)) return;
  const byAnchor = new Map();
  for (const entry of Object.values(orbitMap)) {
    if (!isObject(entry)) continue;
    const anchorId = String(entry.anchor_id || '').trim();
    if (!anchorId) continue;
    if (!byAnchor.has(anchorId)) byAnchor.set(anchorId, []);
    byAnchor.get(anchorId).push(entry);
  }
  for (const entries of byAnchor.values()) {
    let resolved = null;
    for (const entry of entries) {
      if (entry.distance != null && Number.isFinite(Number(entry.distance))) {
        resolved = Math.round(
          clamp(Number(entry.distance), ORBIT_DISTANCE_MIN, ORBIT_DISTANCE_MAX)
        );
        break;
      }
    }
    if (resolved == null && fallbackDistance != null) {
      resolved = fallbackDistance;
    }
    if (resolved == null) continue;
    for (const entry of entries) {
      if (entry.distance == null || !Number.isFinite(Number(entry.distance))) {
        entry.distance = resolved;
      }
    }
  }
}

function migrateOrbitDistances(data) {
  const liveDist = resolveLegacyOrbitDistance(data.settings);
  const savedDist = resolveLegacyOrbitDistance(data.saved_layout_settings) ?? liveDist;
  stampOrbitPinsDistance(data.orbit_pins, liveDist);
  if (Array.isArray(data.subgraphs)) {
    for (const group of data.subgraphs) {
      stampOrbitPinsDistance(group?.origin?.orbit_pins, liveDist);
    }
  }
  stampOrbitPinsDistance(data.saved_layout_orbit_pins, savedDist);
}

function migrateControlsBlock(s) {
  if (!isObject(s)) return;
  if (s.label_zoom_steps == null && s.label_min_zoom != null) {
    const rawSlider = Number(s.label_min_zoom);
    const slider = Number.isFinite(rawSlider) ? clamp(rawSlider, 0.01, 1) : 0.35;
    const threshold = clamp(1.01 - slider, MIN_ZOOM, MAX_ZOOM);
    s.label_zoom_steps = clamp(
      Math.round(Math.log(MAX_ZOOM / threshold) / Math.log(ZOOM_STEP_FACTOR)) + 1,
      1,
      40
    );
  }
  const linkStr = Number(s.base_link_strength);
  if (s.base_link_strength != null && Number.isFinite(linkStr) && linkStr > 0 && linkStr < 1) {
    s.base_link_strength =
      linkStr <= 0.005
        ? Math.round(clamp(linkStr / 0.000025, 1, 100))
        : Math.round(clamp(linkStr * (DEFAULT_DATA.settings.base_link_strength / 0.08), 1, 100));
  }
  const linkDist = Number(s.link_distance);
  if (s.link_distance != null && Number.isFinite(linkDist) && linkDist > 50) {
    s.link_distance = scaleLegacyLinkDistance(linkDist);
  }
  const repelStr = Number(s.repel_strength);
  if (s.repel_strength != null && Number.isFinite(repelStr) && repelStr > 200) {
    s.repel_strength = Math.round(
      clamp(repelStr * (DEFAULT_DATA.settings.repel_strength / 2800), 3, 200)
    );
  }
  const centerStr = Number(s.center_strength);
  if (s.center_strength != null && Number.isFinite(centerStr) && centerStr > 0 && centerStr < 1) {
    s.center_strength =
      centerStr <= 0.005
        ? Math.round(clamp(centerStr / 0.00001, 1, 100))
        : Math.round(clamp(centerStr * (DEFAULT_DATA.settings.center_strength / 0.015), 1, 100));
  }
  if (s.orbit_distance == null && s.orbit_distance_multiplier != null) {
    const resolved = resolveLegacyOrbitDistance(s);
    if (resolved != null) s.orbit_distance = resolved;
  }
  delete s.label_min_zoom;
  delete s.orbit_distance_multiplier;
  delete s.attachment_size_multiplier;
  delete s.attachment_link_distance_multiplier;
  delete s.attachments_on_orbits;
  delete s.max_multiplier;
  delete s.painted_edge_width;
  delete s.render_resolution_scale;
}

function needs098SettingsCleanup(s) {
  if (!isObject(s) || !isObject(s.file_types)) return false;
  return (
    !isObject(s.self_links) ||
    (Array.isArray(s.link_groups) && s.link_groups.some((g) => isObject(g) && 'mode' in g))
  );
}

function migrateUnifiedFileSettingsBlock(s) {
  if (!isObject(s)) return;
  if (!isObject(s.file_types)) {
    const excAtt = normalizeExtensionList(s.excluded_attachment_extensions).filter(
      (ext) => ext !== 'md'
    );
    const codeOn = s.show_code_links === true;
    const excCodeExt = normalizeExtensionList(s.excluded_code_link_extensions).filter(
      (ext) => ext !== 'md'
    );
    const hideAtt =
      s.hide_attachments === undefined
        ? !(s.include_unlinked_attachments === true || codeOn || excAtt.length > 0)
        : s.hide_attachments !== false;

    s.file_types = hideAtt
      ? { mode: 'only', extensions: ['md'] }
      : { mode: 'except', extensions: excAtt };
    if (!isObject(s.self_links)) {
      if (hideAtt) {
        s.self_links = { mode: 'only', extensions: ['md'] };
      } else if (!codeOn) {
        s.self_links = { mode: 'only', extensions: ['md'] };
      } else {
        const combinedExcluded = [...new Set([...excAtt, ...excCodeExt])];
        s.self_links = { mode: 'except', extensions: combinedExcluded };
      }
    }
    s.link_groups = [];
    if (!hideAtt && s.include_unlinked_attachments === true) {
      s.hide_orphans = false;
    } else if (s.hide_orphans !== undefined) {
      s.hide_orphans = Boolean(s.hide_orphans);
    }
  } else if (needs098SettingsCleanup(s)) {
    const rawGroups = Array.isArray(s.link_groups) ? s.link_groups.filter(isObject) : [];
    if (!isObject(s.self_links)) {
      const ft = normalizeFileTypesRule(s.file_types, ['md']);
      if (rawGroups.length === 0) {
        s.self_links = { mode: 'only', extensions: [] };
      } else if (
        ft.mode === 'only' &&
        ft.extensions.length === 1 &&
        ft.extensions[0] === 'md' &&
        rawGroups.length === 1
      ) {
        const g0 = rawGroups[0];
        s.self_links =
          !g0.hidden && isExtensionAllowedByRule(g0, 'md')
            ? { mode: 'only', extensions: ['md'] }
            : { mode: 'only', extensions: [], ...(g0.hidden ? { hidden: true } : {}) };
      } else if (rawGroups.length === 1) {
        const g0 = rawGroups[0];
        const exts = normalizeExtensionList(g0.extensions);
        s.self_links = {
          mode: g0.mode === 'except' ? 'except' : 'only',
          extensions: exts,
          ...(g0.hidden ? { hidden: true } : {}),
        };
      } else {
        const visibleGroups = rawGroups.filter((g) => !g.hidden);
        if (visibleGroups.length === 0) {
          s.self_links = { mode: 'only', extensions: [], hidden: true };
        } else if (visibleGroups.some((g) => g.mode === 'except')) {
          const excludedEverywhere = [
            ...new Set(
              visibleGroups
                .filter((g) => g.mode === 'except')
                .flatMap((g) => normalizeExtensionList(g.extensions))
            ),
          ].filter((ext) => !visibleGroups.some((g) => isExtensionAllowedByRule(g, ext)));
          s.self_links = { mode: 'except', extensions: excludedEverywhere };
        } else {
          const unionExts = normalizeExtensionList(
            visibleGroups.flatMap((g) => normalizeExtensionList(g.extensions))
          );
          s.self_links = { mode: 'only', extensions: unionExts };
        }
      }
    }
    const nextGroups = [];
    for (const group of rawGroups) {
      if (group.mode === 'except') continue;
      const exts = normalizeExtensionList(group.extensions);
      if (exts.length < 2) continue;
      nextGroups.push(
        group.hidden === true ? { extensions: exts, hidden: true } : { extensions: exts }
      );
    }
    s.link_groups = nextGroups;
  }
  delete s.hide_attachments;
  delete s.include_unlinked_attachments;
  delete s.excluded_attachment_extensions;
  delete s.attachment_node_color;
  delete s.show_code_links;
  delete s.excluded_code_link_extensions;
  delete s.excluded_code_link_kinds;
  delete s.show_file_links;
  delete s.link_file_types;
  delete s.excluded_link_kinds;
}

const MIGRATIONS = [
  {
    version: '0.9.0',
    name: 'legacy-controls-and-subgraph-coords',
    up(data, context) {
      if (isObject(data.settings)) migrateControlsBlock(data.settings);
      if (
        isObject(data.saved_layout_settings) &&
        Object.keys(data.saved_layout_settings).length > 0
      ) {
        migrateControlsBlock(data.saved_layout_settings);
      }
      if (isObject(data.view_state)) {
        const mapped = LEGACY_SETTINGS_TABS[data.view_state.settings_tab];
        if (mapped) data.view_state.settings_tab = mapped;
      }
      const origVersion = context?.originalFromVersion || '0.0.0';
      if (
        compareSemver(origVersion, '0.9.0') < 0 &&
        data.subgraph_coordinates !== 'local-v1' &&
        !hasRenderModel2Markers(data) &&
        Array.isArray(data.subgraphs) &&
        data.subgraphs.length > 0 &&
        !data.subgraphs.some((group) => isObject(group?.origin))
      ) {
        const subgraphs = normalizeSubgraphs(data.subgraphs);
        data.subgraphs = subgraphs;
        for (const mapKey of [
          'pins',
          'saved_positions',
          'saved_layout_pins',
          'orbit_pins',
          'saved_layout_orbit_pins',
        ]) {
          data[mapKey] = isObject(data[mapKey]) ? { ...data[mapKey] } : {};
        }
        if (!Array.isArray(data.dark_energy)) data.dark_energy = [];
        const parents = hierarchy(subgraphs);
        for (const gravity of data.dark_energy) {
          if (parents.has(gravity.id) && !data.saved_positions[gravity.id]) {
            data.saved_positions[gravity.id] = { x: gravity.x, y: gravity.y };
          }
        }
        const origins = new Map(
          subgraphs.map((group) => [
            group.id,
            data.pins[group.id] || data.saved_positions[group.id] || { x: group.x, y: group.y },
          ])
        );
        for (const group of subgraphs) {
          const origin = origins.get(group.id);
          translateMembers(data, group.members, -origin.x, -origin.y);
        }
        data.subgraph_cameras = {};
      }
      delete data.subgraph_coordinates;
    },
  },
  {
    version: '0.9.4',
    name: 'render-scale-v2',
    up(data, context) {
      const origVersion = context?.originalFromVersion || '0.0.0';
      const dpr = Number(context?.devicePixelRatio) > 0 ? Number(context.devicePixelRatio) : 1;
      const legacy = isObject(data.legacy_render_settings) ? data.legacy_render_settings : null;
      const alreadyModel2 = data.render_model === 2 || hasRenderModel2Markers(data);
      const pre094 =
        compareSemver(origVersion, '0.9.4') < 0 ||
        'render_model' in data ||
        'legacy_render_settings' in data;

      if (pre094 && !alreadyModel2 && !legacy && hasStoredVisuals(data)) {
        for (const key of ['settings', 'saved_layout_settings']) {
          if (!isObject(data[key])) continue;
          data[key] = { ...data[key] };
          if (data[key].node_size_scale !== undefined) {
            data[key].node_size_scale = migrateLegacyNodeSize(data[key].node_size_scale);
          }
          if (data[key].edge_width_scale !== undefined) {
            data[key].edge_width_scale = migrateLegacyEdgeWidth(data[key].edge_width_scale, dpr);
          }
        }
        if (isObject(data.node_visual_settings)) {
          const nextNodeVisuals = {};
          for (const [id, visuals] of Object.entries(data.node_visual_settings)) {
            if (!isObject(visuals)) {
              nextNodeVisuals[id] = visuals;
              continue;
            }
            nextNodeVisuals[id] = { ...visuals };
            if (visuals.node_size_scale !== undefined) {
              nextNodeVisuals[id].node_size_scale = migrateLegacyNodeSize(visuals.node_size_scale);
            }
            if (visuals.edge_width_scale !== undefined) {
              nextNodeVisuals[id].edge_width_scale = migrateLegacyEdgeWidth(
                visuals.edge_width_scale,
                dpr
              );
            }
          }
          data.node_visual_settings = nextNodeVisuals;
        }
      } else if (legacy?.pending_edge_dpr === true) {
        for (const key of ['settings', 'saved_layout_settings']) {
          const original = legacy[key]?.edge_width_scale;
          if (original !== undefined && isObject(data[key])) {
            data[key] = { ...data[key], edge_width_scale: migrateLegacyEdgeWidth(original, dpr) };
          }
        }
        if (isObject(legacy.node_visual_settings) && isObject(data.node_visual_settings)) {
          const nextNodeVisuals = { ...data.node_visual_settings };
          for (const [id, orig] of Object.entries(legacy.node_visual_settings)) {
            if (orig?.edge_width_scale !== undefined && isObject(nextNodeVisuals[id])) {
              nextNodeVisuals[id] = {
                ...nextNodeVisuals[id],
                edge_width_scale: migrateLegacyEdgeWidth(orig.edge_width_scale, dpr),
              };
            }
          }
          data.node_visual_settings = nextNodeVisuals;
        }
      }
      delete data.render_model;
      delete data.legacy_render_settings;
    },
  },
  {
    version: '0.9.8',
    name: 'unified-file-and-link-model',
    up(data, context) {
      const origVersion = context?.originalFromVersion || '0.0.0';
      const fromPre098 = compareSemver(origVersion, '0.9.8') < 0;
      const isLegacyPre098 = fromPre098 && !has098SchemaMarkers(data);

      migrateOrbitDistances(data);

      for (const blockKey of ['settings', 'saved_layout_settings']) {
        const block = data[blockKey];
        if (!isObject(block)) continue;
        if (blockKey === 'saved_layout_settings' && Object.keys(block).length === 0) continue;
        const nextBlock = { ...block };
        migrateControlsBlock(nextBlock);
        if (blockKey === 'settings' || FILE_SETTINGS_KEYS.some((key) => key in nextBlock)) {
          migrateUnifiedFileSettingsBlock(nextBlock);
        }
        if ('physics_steps_per_frame' in nextBlock) {
          if (isLegacyPre098) {
            nextBlock.physics_steps_per_frame = DEFAULT_DATA.settings.physics_steps_per_frame;
          } else {
            const speed = Number(nextBlock.physics_steps_per_frame);
            if (Number.isFinite(speed)) {
              nextBlock.physics_steps_per_frame = clamp(Math.round(speed), 1, 5);
            } else {
              delete nextBlock.physics_steps_per_frame;
            }
          }
        }
        for (const key of OBSOLETE_SETTINGS_KEYS) delete nextBlock[key];
        data[blockKey] = nextBlock;
      }

      if (isObject(data.saved_layout_sleep)) {
        if (isLegacyPre098) {
          data.saved_layout_sleep = {};
        } else {
          for (const [scope, entry] of Object.entries(data.saved_layout_sleep)) {
            if (isStaleLayoutSleepEntry(entry)) delete data.saved_layout_sleep[scope];
          }
        }
      }

      if (hasStaleCodeLinks(data)) {
        data.code_links = { version: CURRENT_CODE_LINK_VERSION, files: {}, edges: [] };
      }

      if (isObject(data.view_state) && data.view_state.settings_tab in LEGACY_SETTINGS_TABS) {
        data.view_state.settings_tab = LEGACY_SETTINGS_TABS[data.view_state.settings_tab];
      }

      delete data.subgraph_coordinates;
      delete data.render_model;
      delete data.legacy_render_settings;
    },
  },
];

function hasAnyLegacyField(data) {
  if (!isObject(data)) return false;
  if (
    'subgraph_coordinates' in data ||
    'render_model' in data ||
    'legacy_render_settings' in data
  ) {
    return true;
  }
  if (hasStaleLayoutSleep(data) || hasStaleCodeLinks(data)) {
    return true;
  }
  for (const block of [data.settings, data.saved_layout_settings]) {
    if (!isObject(block)) continue;
    for (const key of [
      'hide_attachments',
      'include_unlinked_attachments',
      'excluded_attachment_extensions',
      'attachment_node_color',
      'show_code_links',
      'excluded_code_link_extensions',
      'excluded_code_link_kinds',
      'show_file_links',
      'link_file_types',
      'excluded_link_kinds',
      ...OBSOLETE_SETTINGS_KEYS,
    ]) {
      if (key in block) return true;
    }
  }
  if (isObject(data.view_state) && data.view_state.settings_tab in LEGACY_SETTINGS_TABS) {
    return true;
  }
  return false;
}

function migrateDataObject(rawData, context = {}) {
  const targetVersion = resolveTargetVersion(context.manifestVersion);
  if (!isObject(rawData)) {
    return {
      data: { version: targetVersion },
      migrated: false,
      fromVersion: '0.0.0',
      toVersion: targetVersion,
      appliedSteps: [],
    };
  }
  const fromVersion = typeof rawData.version === 'string' ? rawData.version.trim() : '0.0.0';
  const legacyPresent = hasAnyLegacyField(rawData);
  const isDev099 = fromVersion === '0.9.9';
  const cleanupNeeded =
    needs098SettingsCleanup(rawData.settings) ||
    (isObject(rawData.saved_layout_settings) &&
      Object.keys(rawData.saved_layout_settings).length > 0 &&
      needs098SettingsCleanup(rawData.saved_layout_settings));

  const needsPre090 = compareSemver(fromVersion, '0.9.0') < 0;
  const needsPre094 =
    compareSemver(fromVersion, '0.9.4') < 0 ||
    'render_model' in rawData ||
    'legacy_render_settings' in rawData;
  const needs098 =
    compareSemver(fromVersion, '0.9.8') < 0 || legacyPresent || cleanupNeeded || isDev099;

  if (!needsPre090 && !needsPre094 && !needs098 && fromVersion === targetVersion) {
    return {
      data: rawData,
      migrated: false,
      fromVersion,
      toVersion: targetVersion,
      appliedSteps: [],
    };
  }

  const next = JSON.parse(JSON.stringify(rawData));
  const appliedSteps = [];
  const stepContext = { ...context, originalFromVersion: fromVersion };
  const predicates = {
    '0.9.0': needsPre090,
    '0.9.4': needsPre094,
    '0.9.8': needs098,
  };

  for (const step of MIGRATIONS) {
    if (predicates[step.version]) {
      step.up(next, stepContext);
      appliedSteps.push(step.version);
    }
  }
  next.version = targetVersion;

  return {
    data: next,
    migrated: appliedSteps.length > 0 || fromVersion !== targetVersion,
    fromVersion,
    toVersion: targetVersion,
    appliedSteps,
  };
}

export {
  LATEST_MIGRATION_VERSION,
  MIGRATIONS,
  compareSemver,
  resolveTargetVersion,
  migrateLegacyNodeSize,
  migrateLegacyEdgeWidth,
  migrateDataObject,
  hasAnyLegacyField,
};
