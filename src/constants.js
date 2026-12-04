// Core constants and defaults shared by the plugin runtime.
const GRAPHFRONTIER_VIEW_TYPE = 'graphfrontier-view';
const LOCAL_GRAPHFRONTIER_VIEW_TYPE = 'graphfrontier-local-view';
const NODE_MULTIPLIER_MIN = 1;
const NODE_MULTIPLIER_MAX = 20;
const ORBIT_DISTANCE_MIN = 1;
const ORBIT_DISTANCE_MAX = 100;
const DEFAULT_ORBIT_DISTANCE = 48;
const ZOOM_STEP_FACTOR = 1.12;
const TWO_PI = Math.PI * 2;

const SETTINGS_TABS = ['groups', 'display', 'physics', 'files'];

const DEFAULT_DATA = {
  version: '0.9.8',
  active_layout_name: 'data.json',
  pins: {},
  orbit_pins: {},
  saved_positions: {},
  saved_layout_settings: {},
  saved_layout_pins: {},
  saved_layout_orbit_pins: {},
  node_force_multipliers: {},
  strong_pull_nodes: {},
  painted_edge_colors: {},
  node_label_sizes: {},
  node_visual_settings: {},
  groups: [],
  dark_energy: [],
  subgraphs: [],
  custom_links: [],
  code_links: { version: 4, files: {}, edges: [] },
  annotations: [],
  subgraph_cameras: {},
  subgraph_filters: {},
  blacklist: [],
  whitelist: [],
  hotkeys: {},
  settings: {
    grid_step: 20,
    grid_line_width: 1,
    grid_color: null,
    grid_opacity: null,
    show_grid: true,
    dim_low_degree_nodes: false,
    custom_background: false,
    background_color: null,
    hide_orphans: true,
    file_types: { mode: 'only', extensions: ['md'] },
    self_links: { mode: 'only', extensions: ['md'] },
    link_groups: [],
    existing_files_only: true,
    show_only_groups: false,
    search_mode: 'find',
    group_hide_mode: 'exclude',
    show_search_connections: false,
    quick_pick_modifier: 'alt',
    selection_box_modifier: 'shift',
    selection_toggle_modifier: 'none',
    node_size_scale: 1,
    node_border_width: 0.2,
    node_shape: 1,
    node_color: '#7aa2f7',
    aura_radius: 0,
    aura_brightness: 22,
    edge_width_scale: 0.43,
    edge_opacity: 1,
    edge_color: null,
    edge_pattern: 0,
    arrow_shape: 0,
    arrow_size: 1,
    arrow_zoom: true,
    show_arrows: false,
    reverse_arrows: false,
    label_zoom_steps: 10,
    label_font_size: 9,
    hover_dim_strength: 80,
    hover_highlight_color: null,
    strong_pull_multiplier: 5,
    base_link_strength: 46,
    link_distance: 24,
    grow_duration: 8,
    wave_depth: 3,
    pulse_strength: 5,
    pulse_radius: 400,
    pulse_softness: 5,
    pulse_inward: false,
    physics_steps_per_frame: 1,
    wave_speed: 4,
    wave_brightness: 90,
    wave_ring_size: 26,
    repel_strength: 51,
    repel_radius: 265,
    orphan_contour: false,
    orphan_push: 5.2,
    orphan_pushback: 0.31,
    center_strength: 52,
    layout_autosave: false,
    export_static_html_path: '',
    export_static_html_mobile_path: '',
  },
  view_state: {
    pan_x: 0,
    pan_y: 0,
    zoom: 1,
    side_panel_sections: {},
    settings_tab: 'groups',
    filter_order: [],
    layout_order: [],
  },
};

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 12;

const HOTKEY_COMMANDS = [
  { id: 'graphfrontier-open-view', name: 'Open GraphFrontier' },
  { id: 'graphfrontier-toggle-pin-under-cursor', name: 'Toggle pin under cursor' },
  {
    id: 'graphfrontier-set-force-multiplier-under-cursor',
    name: 'Set force multiplier under cursor',
  },
  {
    id: 'graphfrontier-clear-force-multiplier-under-cursor',
    name: 'Clear force multiplier under cursor',
  },
  { id: 'graphfrontier-align-pins-to-grid', name: 'Align pins to grid' },
  { id: 'graphfrontier-pin-node-under-cursor', name: 'Pin node under cursor' },
  { id: 'graphfrontier-pin-to-grid-under-cursor', name: 'Pin node to grid under cursor' },
  { id: 'graphfrontier-unpin-node-under-cursor', name: 'Unpin node under cursor' },
  {
    id: 'graphfrontier-pin-linked-to-orbit-under-cursor',
    name: 'Pin linked to orbit under cursor',
  },
  {
    id: 'graphfrontier-toggle-selection-under-cursor',
    name: 'Toggle selection under cursor',
  },
  {
    id: 'graphfrontier-arm-box-selection',
    name: 'Arm box selection',
  },
  {
    id: 'graphfrontier-clear-selection',
    name: 'Clear selection',
  },
  {
    id: 'graphfrontier-export-static-html',
    name: 'Export static graph to HTML',
  },
  { id: 'graphfrontier-unpin-linked-nodes-under-cursor', name: 'Unpin linked nodes under cursor' },
  { id: 'graphfrontier-paint-edges-under-cursor', name: 'Paint links under cursor' },
  {
    id: 'graphfrontier-clear-painted-edges-under-cursor',
    name: 'Clear painted links under cursor',
  },
  { id: 'graphfrontier-strong-pull-under-cursor', name: 'Strong pull under cursor' },
  { id: 'graphfrontier-clear-strong-pull-under-cursor', name: 'Clear strong pull under cursor' },
  { id: 'graphfrontier-save-layout', name: 'Save layout' },
  { id: 'graphfrontier-load-layout', name: 'Load layout' },
  { id: 'graphfrontier-pin-all', name: 'Pin all nodes' },
  { id: 'graphfrontier-unpin-all', name: 'Unpin all nodes' },
];

const HOTKEY_COMMAND_IDS = new Set(HOTKEY_COMMANDS.map((commandMeta) => commandMeta.id));
const HOTKEY_MODIFIER_KEYS = new Set(['control', 'shift', 'alt', 'meta', 'mod']);
const HOTKEY_KEY_ALIASES = {
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  space: 'Space',
  spacebar: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  plus: '+',
  minus: '-',
};

const OTHER_FILE_EXTENSION_KEY = '__other__';
const STANDARD_EXTENSION_RE = /^(?:[a-z][a-z0-9+-]{0,14}|[0-9]{1,2}[a-z][a-z0-9]{0,10})$/u;

function normalizeExtensionKey(ext) {
  return String(ext || '')
    .trim()
    .toLowerCase()
    .replace(/^\.+/u, '');
}

function classifyFileExtension(ext) {
  const clean = normalizeExtensionKey(ext);
  if (!clean) return '';
  if (clean === OTHER_FILE_EXTENSION_KEY) return OTHER_FILE_EXTENSION_KEY;
  return STANDARD_EXTENSION_RE.test(clean) ? clean : OTHER_FILE_EXTENSION_KEY;
}

function formatExtensionLabel(ext) {
  const clean = normalizeExtensionKey(ext);
  if (!clean) return 'No extension';
  if (clean === OTHER_FILE_EXTENSION_KEY) return 'Other';
  return '.' + clean;
}

function buildCopyName(rawName, existingNames, options = {}) {
  const maxLength =
    Number.isFinite(options.maxLength) && options.maxLength > 0
      ? Math.floor(options.maxLength)
      : 200;
  const fallback = String(options.fallback || 'Copy').trim() || 'Copy';
  const extensionSuffix =
    typeof options.extensionSuffix === 'string' ? options.extensionSuffix : '';
  const formatCandidate =
    typeof options.formatCandidate === 'function' ? options.formatCandidate : (value) => value;
  const existing = new Set(
    (Array.isArray(existingNames) ? existingNames : [])
      .filter((entry) => typeof entry === 'string')
      .map((entry) => entry.toLowerCase())
  );
  let base = String(rawName || '').trim();
  if (extensionSuffix && base.toLowerCase().endsWith(extensionSuffix.toLowerCase())) {
    base = base.slice(0, base.length - extensionSuffix.length).trimEnd();
  }
  const stripped = base.replace(/\s+copy(?:\s+\d+)?$/iu, '').trim() || base || fallback;
  const budget = Math.max(1, maxLength - extensionSuffix.length);
  for (let index = 1; index <= existing.size + 2; index += 1) {
    const suffix = index === 1 ? ' copy' : ` copy ${index}`;
    const maxStem = Math.max(1, budget - suffix.length);
    const stem = stripped.slice(0, maxStem).trimEnd() || fallback.slice(0, maxStem) || 'copy';
    const candidate = formatCandidate(`${stem}${suffix}${extensionSuffix}`);
    if (!existing.has(String(candidate).toLowerCase())) {
      return candidate;
    }
  }
  return formatCandidate(
    `${stripped.slice(0, Math.max(1, budget - 20))}-${Date.now()}${extensionSuffix}`
  );
}

function normalizeExtensionList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const clean = classifyFileExtension(raw);
    if (seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

const normalizeAttachmentExtensions = normalizeExtensionList;

function normalizeFileTypesRule(raw, fallbackExtensions = ['md']) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { mode: 'only', extensions: normalizeExtensionList(fallbackExtensions) };
  }
  const mode = raw.mode === 'except' ? 'except' : 'only';
  const extensions = Array.isArray(raw.extensions)
    ? normalizeExtensionList(raw.extensions)
    : normalizeExtensionList(fallbackExtensions);
  return { mode, extensions };
}

function normalizeSelfLinksRule(raw, fallbackExtensions = ['md']) {
  const rule = normalizeFileTypesRule(raw, fallbackExtensions);
  return raw?.hidden === true ? { ...rule, hidden: true } : rule;
}

function normalizeLinkGroups(raw, fallbackGroups = []) {
  const source = Array.isArray(raw) ? raw : Array.isArray(fallbackGroups) ? fallbackGroups : [];
  const groups = [];
  for (const item of source) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (item.mode === 'except') continue;
    const extensions = normalizeExtensionList(item.extensions);
    if (extensions.length === 0) continue;
    groups.push(item.hidden === true ? { extensions, hidden: true } : { extensions });
  }
  return groups;
}

function isExtensionAllowedByRule(rule, ext) {
  const cleanExt = classifyFileExtension(ext);
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    return cleanExt === 'md';
  }
  const list = Array.isArray(rule.extensions) ? rule.extensions : [];
  if (rule.mode === 'except') return !list.includes(cleanExt);
  return list.includes(cleanExt);
}

function canSelfLinkExtensions(selfLinksRule, srcExt, dstExt) {
  if (!selfLinksRule || typeof selfLinksRule !== 'object' || Array.isArray(selfLinksRule)) {
    return false;
  }
  if (selfLinksRule.hidden) return false;
  const cleanSrc = classifyFileExtension(srcExt);
  const cleanDst = classifyFileExtension(dstExt);
  if (cleanSrc === OTHER_FILE_EXTENSION_KEY) return false;
  return cleanSrc === cleanDst && isExtensionAllowedByRule(selfLinksRule, cleanSrc);
}

function canCrossLinkExtensions(linkGroups, srcExt, dstExt) {
  if (!Array.isArray(linkGroups) || linkGroups.length === 0) return false;
  const cleanSrc = classifyFileExtension(srcExt);
  const cleanDst = classifyFileExtension(dstExt);
  if (cleanSrc === cleanDst) return false;
  return linkGroups.some(
    (group) =>
      group &&
      !group.hidden &&
      Array.isArray(group.extensions) &&
      group.extensions.includes(cleanSrc) &&
      group.extensions.includes(cleanDst)
  );
}

function canLinkExtensions(linkGroups, srcExt, dstExt, selfLinksRule = null) {
  return (
    canSelfLinkExtensions(selfLinksRule, srcExt, dstExt) ||
    canCrossLinkExtensions(linkGroups, srcExt, dstExt)
  );
}

export {
  SETTINGS_TABS,
  OTHER_FILE_EXTENSION_KEY,
  STANDARD_EXTENSION_RE,
  classifyFileExtension,
  formatExtensionLabel,
  buildCopyName,
  normalizeExtensionList,
  normalizeAttachmentExtensions,
  normalizeFileTypesRule,
  normalizeSelfLinksRule,
  normalizeLinkGroups,
  isExtensionAllowedByRule,
  canSelfLinkExtensions,
  canCrossLinkExtensions,
  canLinkExtensions,
  GRAPHFRONTIER_VIEW_TYPE,
  LOCAL_GRAPHFRONTIER_VIEW_TYPE,
  NODE_MULTIPLIER_MIN,
  NODE_MULTIPLIER_MAX,
  ORBIT_DISTANCE_MIN,
  ORBIT_DISTANCE_MAX,
  DEFAULT_ORBIT_DISTANCE,
  ZOOM_STEP_FACTOR,
  TWO_PI,
  DEFAULT_DATA,
  MIN_ZOOM,
  MAX_ZOOM,
  HOTKEY_COMMANDS,
  HOTKEY_COMMAND_IDS,
  HOTKEY_MODIFIER_KEYS,
  HOTKEY_KEY_ALIASES,
};
