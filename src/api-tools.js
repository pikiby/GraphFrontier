import { z } from './schema-runtime.js';
import { DEFAULT_DATA, MIN_ZOOM, MAX_ZOOM, HOTKEY_COMMANDS } from './constants.js';
import { NODE_VISUAL_SETTINGS } from './node-visuals.js';

const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const number = (min, max) => z.number().finite().min(min).max(max);
const id = z.string().min(1).max(4096);
const ids = z.array(id).max(500);
const position = { x: number(-1e7, 1e7), y: number(-1e7, 1e7) };
const ref = { viewId: z.string().min(1).max(200), contextToken: z.string().min(1).max(300) };
const readRef = { ...ref, contextToken: ref.contextToken.optional() };
const page = {
  offset: z.number().int().nonnegative().optional(),
  limit: number(1, 500).int().optional(),
};
const fileTypesRuleSchema = z
  .object({
    mode: z.enum(['only', 'except']),
    extensions: z.array(z.string().max(4096)).max(4096),
  })
  .strict();

const selfLinksRuleSchema = fileTypesRuleSchema
  .extend({
    hidden: z.boolean().optional(),
  })
  .strict();

const crossLinkGroupSchema = z
  .object({
    extensions: z.array(z.string().max(4096)).max(4096),
    hidden: z.boolean().optional(),
  })
  .strict();
const visuals = Object.fromEntries(
  NODE_VISUAL_SETTINGS.map((s) => [
    s.key,
    ['edge_pattern', 'arrow_shape'].includes(s.key)
      ? z.literal(s.values)
      : s.type === 'color'
        ? color
        : s.type === 'boolean'
          ? z.boolean()
          : number(s.min, s.max),
  ])
);
const settings = Object.fromEntries(
  Object.entries(DEFAULT_DATA.settings).map(([key, value]) => [
    key,
    typeof value === 'boolean'
      ? z.boolean()
      : typeof value === 'string'
        ? z.string().max(4096)
        : z.number().finite(),
  ])
);
Object.assign(settings, visuals, {
  node_border_width: number(0, 2),
  edge_color: color.nullable(),
  hover_highlight_color: color.nullable(),
  background_color: color.nullable(),
  grid_color: color.nullable(),
  grid_opacity: number(0, 1).nullable(),
  edge_opacity: number(0, 1),
  file_types: fileTypesRuleSchema,
  self_links: selfLinksRuleSchema,
  link_groups: z.array(crossLinkGroupSchema).max(128),
  grid_step: number(5, 50).multipleOf(5),
  grid_line_width: number(0.1, 2).multipleOf(0.1),
  base_link_strength: number(1, 100),
  link_distance: number(1, 50),
  repel_strength: number(3, 200),
  repel_radius: number(20, 1000),
  orphan_push: number(0, 20),
  orphan_pushback: number(0, 1),
  center_strength: number(1, 100),
  strong_pull_multiplier: number(1, 20),
  search_mode: z.enum(['find', 'filter']),
  group_hide_mode: z.enum(['hide', 'exclude']),
});
for (const key of ['quick_pick_modifier', 'selection_box_modifier', 'selection_toggle_modifier'])
  settings[key] = z.enum(['alt', 'ctrl', 'meta', 'shift', 'none']);
const patch = (shape) => z.object(shape).partial().strict();
const rule = z
  .object({
    id: id.optional(),
    query: z.string().min(1).max(4096).optional(),
    enabled: z.boolean().optional(),
    hidden: z.boolean().optional(),
    color: color.optional(),
    settings: patch({
      ...Object.fromEntries(Object.entries(visuals).filter(([key]) => key !== 'node_color')),
      edge_color: color,
      strong_pull: z.boolean(),
      strong_pull_multiplier: number(1, 20),
    }).optional(),
  })
  .strict();
const layoutName = z.string().min(1).max(180);
const tools = [
  [
    'list_node_lists',
    'Read vault-wide node lists, independent of layouts and open graphs.',
    {},
    'listNodeLists',
    true,
  ],
  [
    'node_lists',
    'Create, rename, duplicate or delete a vault-wide node list; add/remove/replace exact vault-relative paths. No note writes or physics changes. Unknown file paths are retained.',
    {
      action: z.enum(['create', 'rename', 'delete', 'duplicate', 'add', 'remove', 'replace']),
      listId: z
        .string()
        .regex(/^[a-zA-Z0-9_-]{1,128}$/)
        .optional(),
      name: z.string().min(1).max(300).optional(),
      nodeIds: z.array(id).max(100000).optional(),
    },
    'nodeLists',
  ],
  [
    'get_configuration',
    'Read all settings, groups, blacklist/whitelist, gravity and subgraph definitions, hotkeys and UI state.',
    readRef,
    'getConfiguration',
    true,
  ],
  [
    'update_settings',
    'Patch any global setting, including physics, colors, display and autosave. Existing save/autosave semantics apply.',
    { ...ref, settings: patch(settings) },
    'updateSettings',
  ],
  [
    'get_node_settings',
    'Read individual visual/force/pin settings, including effective inherited values.',
    { ...readRef, nodeIds: ids.min(1) },
    'getNodeSettings',
    true,
  ],
  [
    'update_node_settings',
    'Patch individual visual settings; null removes an override. Optional reset clears all visual overrides first.',
    {
      ...ref,
      nodeIds: ids.min(1),
      settings: patch(
        Object.fromEntries(Object.entries(visuals).map(([k, v]) => [k, v.nullable()]))
      ),
      reset: z.boolean().optional(),
      edgeColor: color.nullable().optional(),
      multiplier: number(1, 20).nullable().optional(),
      strongPull: z.boolean().optional(),
    },
    'updateNodeSettings',
  ],
  [
    'edit_rules',
    'Add, update, remove, replace or clear ordered groups, blacklist or whitelist. Use explicit typed queries name:, path:, file:, file-type:, tag:, line:, section:, [property]:.',
    {
      ...ref,
      list: z.enum(['groups', 'blacklist', 'whitelist']),
      action: z.enum(['add', 'update', 'remove', 'replace', 'clear']),
      rules: z.array(rule).max(500).optional(),
      ids: ids.optional(),
    },
    'editRules',
  ],
  [
    'search_nodes',
    'Search without changing the UI. Returns bounded matching IDs; same query matcher as groups and gravity nodes.',
    {
      ...readRef,
      ...page,
      query: z.string().min(1).max(4096),
      visibleOnly: z.boolean().optional(),
    },
    'searchNodes',
    true,
  ],
  [
    'set_search',
    'Set or clear the UI search and highlight, using existing find/filter behavior (name filter includes linked nodes).',
    {
      ...ref,
      query: z.string().max(4096),
      mode: z.enum(['find', 'filter']).optional(),
      showConnections: z.boolean().optional(),
    },
    'setSearch',
  ],
  [
    'highlight_nodes',
    'Highlight explicit nodes without requiring a shared search query. Empty nodeIds clears highlighting; optionally include neighbors. Uses the existing search highlight renderer.',
    { ...ref, nodeIds: ids, includeLinked: z.boolean().optional() },
    'highlightNodes',
  ],
  [
    'set_visible_nodes',
    'Set an exact node subset; only links between these nodes remain visible. null clears this extra filter. Saved with layouts; intersects blacklist/whitelist.',
    { ...ref, nodeIds: ids.nullable() },
    'setVisibleNodes',
  ],
  [
    'set_camera',
    'Set exact camera position/zoom, or fit visible nodes. Enables restoring a previous camera.',
    {
      ...ref,
      camera: z
        .object({ ...position, zoom: number(MIN_ZOOM, MAX_ZOOM) })
        .strict()
        .optional(),
      fit: z.boolean().optional(),
    },
    'setCamera',
  ],
  [
    'move_nodes',
    'Move nodes to explicit coordinates, keeping existing pin modes unless pin is specified.',
    {
      ...ref,
      positions: z
        .array(z.object({ id, ...position }).strict())
        .min(1)
        .max(500),
      pin: z.enum(['keep', 'exact', 'grid', 'none']).optional(),
    },
    'moveNodes',
  ],
  [
    'pin_nodes',
    'Pin/unpin explicit nodes, all nodes, or linked nodes/attachments. Orbit uses anchorId and existing linked orbit logic.',
    {
      ...ref,
      nodeIds: ids.optional(),
      all: z.boolean().optional(),
      anchorId: id.optional(),
      mode: z.enum(['exact', 'grid', 'orbit', 'none']),
      targetKind: z.enum(['all', 'regular', 'attachment']).optional(),
    },
    'pinNodes',
  ],
  [
    'gravity_nodes',
    'Create, update or delete a gravity node with typed queries, attraction and repulsion.',
    {
      ...ref,
      action: z.enum(['create', 'update', 'delete']),
      id: id.optional(),
      name: z.string().min(1).max(300).optional(),
      queries: z.array(z.string().min(1).max(4096)).min(1).max(100).optional(),
      strength: number(0, 500).optional(),
      repulsion: number(0, 100).optional(),
      x: position.x.optional(),
      y: position.y.optional(),
    },
    'gravityNodes',
  ],
  [
    'subgraph_nodes',
    'Create a named layout-only container from selection or memberIds, rename it, open its independent local graph in an Obsidian pane, or ungroup at the current container position without deleting notes. No in-place expansion. Membership is fixed until Ungroup.',
    {
      ...ref,
      action: z.enum(['create', 'rename', 'open', 'ungroup']),
      id: id.optional(),
      name: z.string().min(1).max(300).optional(),
      memberIds: ids.optional(),
    },
    'subgraphNodes',
  ],
  [
    'edit_links',
    'Add, remove or clear persistent custom links between any files or nodes (including non-Markdown code, config or media files). Saved with the layout and treated as graph edges by physics and export.',
    {
      ...ref,
      action: z.enum(['add', 'remove', 'clear']),
      links: z
        .array(z.object({ source: id, target: id }).strict())
        .min(1)
        .max(500)
        .optional(),
    },
    'editLinks',
  ],
  [
    'get_code_links',
    'Lazily index non-Markdown static file dependencies (using mtime+size in data.json) and return bounded matching links and summary without altering canvas visibility.',
    {
      ...readRef,
      ...page,
      paths: z.array(id).max(200).optional(),
      direction: z.enum(['both', 'outgoing', 'incoming']).optional(),
      extensions: z.array(z.string().max(64)).max(100).optional(),
      visibleOnly: z.boolean().optional(),
    },
    'getCodeLinks',
    true,
  ],
  [
    'edit_annotations',
    'Create, update, delete or clear visual text labels on the graph canvas. Annotations have no physics and save with the layout.',
    {
      ...ref,
      action: z.enum(['create', 'update', 'delete', 'clear']),
      id: id.optional(),
      text: z.string().min(1).max(2000).optional(),
      x: position.x.optional(),
      y: position.y.optional(),
      size: number(10, 120).optional(),
      color: color.nullable().optional(),
    },
    'editAnnotations',
  ],
  ['list_layouts', 'List saved layouts and the current layout.', {}, 'listLayouts', true],
  [
    'create_layout',
    'Create a new layout from the current graph or a saved source; optionally switch to it. Never overwrites.',
    { ...ref, name: layoutName, source: layoutName.optional(), activate: z.boolean().optional() },
    'createLayout',
  ],
  [
    'save_layout',
    'Save current graph, settings, camera, search and exact node subset. Existing destination is backed up first.',
    { ...ref, name: layoutName.optional() },
    'saveLayout',
  ],
  [
    'load_layout',
    'Load/switch a saved layout and its settings, positions and camera. Unsaved edits are discarded as in the UI.',
    { ...ref, name: layoutName },
    'loadLayout',
  ],
  [
    'delete_layout',
    'Back up then delete a layout. Last layout cannot be deleted. Deleting the active layout selects another readable layout.',
    { ...ref, name: layoutName },
    'deleteLayout',
    false,
    true,
  ],
  [
    'backup_layout',
    'Create a backup of a saved layout. ensure=true reuses an existing identical backup.',
    { ...ref, name: layoutName, ensure: z.boolean().optional() },
    'backupLayout',
  ],
  [
    'list_backups',
    'List layout backup IDs, original names and creation dates. Backups are separate from layouts.',
    { name: layoutName.optional(), ...page },
    'listBackups',
    true,
  ],
  [
    'restore_layout',
    'Restore a backup into its original or a new layout; existing destination is backed up before replacement. Optionally activate.',
    { ...ref, backupId: id, name: layoutName.optional(), activate: z.boolean().optional() },
    'restoreLayout',
    false,
    true,
  ],
  [
    'get_export_locations',
    'Discover the current vault name and export path mode. Exports are vault-relative on every platform; home and desktop are null.',
    readRef,
    'getExportLocations',
    true,
  ],
  [
    'export_html',
    'Export an interactive static HTML graph to an explicit vault-relative filename on every platform. nodeIds exports precisely their induced subgraph. Existing files need overwrite=true. Contents optional.',
    {
      ...ref,
      path: z.string().min(1).max(4096),
      nodeIds: ids.optional(),
      includeContents: z.boolean().optional(),
      overwrite: z.boolean().optional(),
    },
    'exportHtml',
  ],
  [
    'graph_action',
    'Open/refresh graph, pause/resume simulation, align pins, select linked nodes, arm box selection or clear selection.',
    {
      viewId: readRef.viewId.optional(),
      contextToken: ref.contextToken.optional(),
      action: z.enum([
        'open',
        'refresh',
        'pause',
        'resume',
        'align_grid',
        'select_linked',
        'arm_box_select',
        'clear_selection',
      ]),
      nodeId: id.optional(),
    },
    'graphAction',
  ],
  [
    'update_ui',
    'Show/hide the side panel, change collapsed sections, or assign/clear a built-in command hotkey.',
    {
      ...ref,
      panelOpen: z.boolean().optional(),
      sections: patch(
        Object.fromEntries(
          [
            'search',
            'settings',
            'selection',
            'display',
            'physics',
            'groups',
            'lists',
            'filters',
            'effects',
            'layout',
          ].map((k) => [k, z.boolean()])
        )
      ).optional(),
      commandId: z.enum(HOTKEY_COMMANDS.map((c) => c.id)).optional(),
      hotkey: z.string().max(100).optional(),
    },
    'updateUi',
  ],
  [
    'node_action',
    'Copy name/path/linked names/linked paths/Obsidian URL (also returns text), open note/path/URL/local graph, or show/close quick preview. No arbitrary code or native third-party menu callbacks.',
    {
      ...ref,
      nodeId: id,
      action: z.enum([
        'copy_name',
        'copy_path',
        'copy_linked_names',
        'copy_linked_paths',
        'copy_obsidian_url',
        'copy_system_path',
        'open_note',
        'open_path',
        'open_url',
        'local_graph',
        'preview',
        'close_preview',
      ]),
      clipboard: z.boolean().optional(),
    },
    'nodeAction',
  ],
];

const EXTENDED_TOOLS = tools.map(
  ([name, description, shape, method, readOnly = false, destructive = false]) => ({
    name,
    description,
    schema: z.object(shape).strict(),
    method,
    readOnly,
    destructive,
  })
);
function validate(method, args) {
  const definition = EXTENDED_TOOLS.find((t) => t.method === method);
  const result = definition.schema.safeParse(args);
  if (!result.success) {
    const error = new Error(
      result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    );
    error.code = 'INVALID_ARGUMENT';
    throw error;
  }
  return result.data;
}
export { EXTENDED_TOOLS, validate };
