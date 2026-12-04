import { getNoteTargets, openNoteTarget } from './note-navigation.js';
import { invalidatePositionHistory } from './position-history.js';
import { LayoutApi } from './api-layouts.js';
import { GraphApiError, fail } from './api-errors.js';
import { validate } from './api-tools.js';
import { NODE_VISUAL_SETTINGS, getNodeVisualSetting } from './node-visuals.js';
import { PREFIX } from './dark-energy.js';
import { SUBGRAPH_PREFIX } from './subgraphs.js';
import { addCustomLinks, removeCustomLinks } from './custom-links.js';
import { CODE_LINK_VERSION, summarizeCodeLinks } from './links/index.js';
import { ANNOTATION_PREFIX, DEFAULT_ANNOTATION, normalizeAnnotations } from './annotations.js';
import {
  HOTKEY_COMMANDS,
  normalizeFileTypesRule,
  normalizeSelfLinksRule,
  normalizeLinkGroups,
  isExtensionAllowedByRule,
  canLinkExtensions,
} from './constants.js';
const copy = (value) => JSON.parse(JSON.stringify(value));

class GraphFrontierActions extends LayoutApi {
  listNodeLists(raw) {
    this.input('listNodeLists', raw);
    return { vault: this.plugin.app.vault.getName(), lists: copy(this.plugin.getNodeLists()) };
  }

  async nodeLists(raw) {
    const args = this.input('nodeLists', raw);
    this.assertMutationActive();
    try {
      const list = await this.plugin.updateNodeList(args);
      return { vault: this.plugin.app.vault.getName(), list: copy(list ?? null) };
    } catch (error) {
      fail('INVALID_ARGUMENT', error.message);
    }
  }
  assertMutationActive() {
    if (this.plugin.backups?.restoring)
      fail('INVALID_ARGUMENT', 'Backup restoration is in progress.');
    if (this.closed) fail('API_CLOSED', 'GraphFrontier is unloaded.');
    if (this.mutationSignal?.aborted)
      fail('REQUEST_CANCELLED', 'Request cancelled before committing.');
  }
  input(method, args) {
    if (this.closed) fail('API_CLOSED', 'GraphFrontier is unloaded.');
    try {
      return validate(method, args);
    } catch (error) {
      throw new GraphApiError('INVALID_ARGUMENT', error.message);
    }
  }

  nodesFor(view, ids) {
    return [...new Set(ids)].map((id) => {
      if (['__proto__', 'constructor', 'prototype'].includes(id))
        fail('INVALID_ARGUMENT', 'Invalid node ID.');
      const node = view.nodeById.get(id);
      if (!node) fail('NODE_NOT_FOUND', `Unknown node: ${id}`);
      return node;
    });
  }

  query(raw) {
    const parsed = this.plugin.parseGroupQuery(raw);
    if (!parsed?.value)
      fail(
        'INVALID_ARGUMENT',
        'Use a complete typed query: name:, path:, file:, file-type:, tag:, line:, section: or [property]:.'
      );
    return parsed;
  }

  changed({ rebuild = false, kick = false, panel = false, scopeView = null } = {}) {
    for (const view of this.views()) {
      if (scopeView && (view.subgraphScope?.id || null) !== (scopeView.subgraphScope?.id || null))
        continue;
      view.layoutEditVersion++;
      view.layoutAutosaveDirty = true;
      view.layoutStillFrames = 0;
      if (rebuild) view.refreshFromVault({ keepCamera: true, passive: true });
      if (kick) view.kickLayoutSearch();
      if (panel) view.buildSidePanel();
      view.markQueryRuleVisibilityDirty();
      view.render();
    }
    this.plugin.schedulePersist();
  }

  getConfiguration(raw) {
    const args = this.input('getConfiguration', raw),
      view = this.resolve(args);
    return {
      ...this.state(view),
      settings: copy(this.plugin.getSettings()),
      groups: copy(this.plugin.data.groups),
      blacklist: copy(this.plugin.data.blacklist),
      whitelist: copy(this.plugin.data.whitelist),
      gravity: copy(this.plugin.data.dark_energy),
      subgraphs: copy(this.plugin.data.subgraphs),
      customLinks: copy(this.plugin.data.custom_links),
      annotations: copy(this.plugin.data.annotations),
      codeLinksSummary: {
        active: !!this.plugin.needsCodeLinkIndex?.(),
        indexing: copy(
          this.plugin.codeLinksProgress || { active: false, done: 0, total: 0, phase: 'idle' }
        ),
        ...summarizeCodeLinks(this.plugin.getCodeLinksState?.()),
      },
      migrationReport: copy(this.plugin.lastMigrationReport || null),
      hotkeys: copy(this.plugin.data.hotkeys),
      commands: copy(HOTKEY_COMMANDS),
      search: {
        query: view.searchInputEl?.value || view.searchInputValue,
        mode: view.searchMode,
        showConnections: this.plugin.getSettings().show_search_connections,
      },
      ui: {
        panelOpen: view.sidePanelOpen,
        sections: copy(this.plugin.getSidePanelSectionsState()),
      },
      visibleNodeIds: view.apiVisibleNodeIds ? [...view.apiVisibleNodeIds] : null,
    };
  }

  updateSettings(raw) {
    const args = this.input('updateSettings', raw);
    this.resolve(args, true);
    const keys = Object.keys(args.settings);
    const applySettingsNow = () => {
      const currentView = this.resolve(args, true);
      Object.assign(this.plugin.data.settings, args.settings);
      if (keys.includes('file_types')) {
        this.plugin.data.settings.file_types = normalizeFileTypesRule(args.settings.file_types, [
          'md',
        ]);
      }
      if (keys.includes('self_links')) {
        this.plugin.data.settings.self_links = normalizeSelfLinksRule(args.settings.self_links, [
          'md',
        ]);
      }
      if (keys.includes('link_groups')) {
        this.plugin.data.settings.link_groups = normalizeLinkGroups(args.settings.link_groups, []);
      }
      if (keys.includes('strong_pull_multiplier')) this.plugin.applyStrongPullToMarkedNodes();
      if (keys.includes('search_mode'))
        for (const v of this.views()) {
          v.searchMode = args.settings.search_mode;
          v.commitSearchSelectionFromInput(v.searchInputValue);
        }
      this.changed({
        rebuild: keys.some((k) =>
          [
            'hide_orphans',
            'file_types',
            'self_links',
            'link_groups',
            'existing_files_only',
          ].includes(k)
        ),
        kick: keys.some((k) =>
          [
            'base_link_strength',
            'link_distance',
            'strong_pull_multiplier',
            'repel_strength',
            'repel_radius',
            'orphan_contour',
            'orphan_push',
            'orphan_pushback',
            'center_strength',
            'file_types',
            'self_links',
            'link_groups',
          ].includes(k)
        ),
        panel: true,
      });
      return { ...this.state(currentView), settings: copy(this.plugin.getSettings()) };
    };

    const previewSettings = {
      ...this.plugin.getSettings(),
      ...(keys.includes('file_types')
        ? { file_types: normalizeFileTypesRule(args.settings.file_types, ['md']) }
        : {}),
      ...(keys.includes('self_links')
        ? { self_links: normalizeSelfLinksRule(args.settings.self_links, ['md']) }
        : {}),
      ...(keys.includes('link_groups')
        ? { link_groups: normalizeLinkGroups(args.settings.link_groups, []) }
        : {}),
    };
    if (
      keys.some((k) => ['file_types', 'self_links', 'link_groups'].includes(k)) &&
      this.plugin.needsCodeLinkIndex?.(previewSettings) &&
      typeof this.plugin.ensureCodeLinksReady === 'function'
    ) {
      return this.plugin
        .ensureCodeLinksReady(this.mutationSignal, previewSettings)
        .then(() => applySettingsNow());
    }
    return applySettingsNow();
  }

  getNodeSettings(raw) {
    const args = this.input('getNodeSettings', raw),
      view = this.resolve(args);
    return {
      ...this.state(view),
      nodes: this.nodesFor(view, args.nodeIds).map((node) => ({
        id: node.id,
        overrides: {
          ...copy(this.plugin.data.node_visual_settings[node.id] || {}),
          label_font_size: this.plugin.getNodeLabelSize(node.id),
        },
        effective: Object.fromEntries(
          NODE_VISUAL_SETTINGS.map((s) => [
            s.key,
            getNodeVisualSetting(this.plugin, node.id, s.key),
          ])
        ),
        edgeColor: this.plugin.getPaintedEdgeColor(node.id),
        multiplier: this.plugin.getNodeMultiplier(node.id),
        strongPull: this.plugin.isStrongPullNode(node.id),
        pin: copy(this.plugin.getPin(node.id)),
        orbit: copy(this.plugin.getOrbitPin(node.id)),
      })),
    };
  }

  updateNodeSettings(raw) {
    const args = this.input('updateNodeSettings', raw),
      view = this.resolve(args, true),
      nodes = this.nodesFor(view, args.nodeIds);
    for (const node of nodes) {
      if (
        node.meta?.darkEnergy &&
        (args.edgeColor !== undefined ||
          args.multiplier !== undefined ||
          args.strongPull !== undefined ||
          NODE_VISUAL_SETTINGS.some((s) => s.edges && args.settings[s.key] !== undefined))
      )
        fail('INVALID_ARGUMENT', 'Gravity nodes do not have link or strong-pull settings.');
    }
    for (const node of nodes) {
      if (args.reset) this.plugin.resetNodeVisualSettings(node.id);
      for (const [key, value] of Object.entries(args.settings))
        this.plugin.setNodeVisualSetting(node.id, key, value);
      if (args.edgeColor !== undefined) {
        if (args.edgeColor === null) this.plugin.clearPaintedEdgeColor(node.id);
        else this.plugin.setPaintedEdgeColor(node.id, args.edgeColor);
      }
      if (args.multiplier !== undefined) {
        if (args.multiplier === null) this.plugin.clearNodeMultiplier(node.id);
        else this.plugin.setNodeMultiplier(node.id, args.multiplier, { mode: 'manual' });
      }
      if (args.strongPull === true)
        this.plugin.setNodeMultiplier(node.id, this.plugin.getSettings().strong_pull_multiplier, {
          mode: 'strong-pull',
        });
      if (args.strongPull === false) this.plugin.clearNodeMultiplier(node.id);
    }
    this.changed({
      kick: args.multiplier !== undefined || args.strongPull !== undefined,
      scopeView: view,
    });
    return this.getNodeSettings({ viewId: args.viewId, nodeIds: args.nodeIds });
  }

  editRules(raw) {
    const args = this.input('editRules', raw),
      view = this.resolve(args, true),
      current = copy(this.plugin.data[args.list]);
    const rules = args.rules || [],
      ids = args.ids || [];
    if (['add', 'update', 'replace'].includes(args.action) && args.rules === undefined)
      fail('INVALID_ARGUMENT', 'rules is required.');
    if (args.action === 'remove' && !ids.length) fail('INVALID_ARGUMENT', 'ids is required.');
    for (const rule of rules) {
      if (rule.id && ['__proto__', 'constructor', 'prototype'].includes(rule.id))
        fail('INVALID_ARGUMENT', 'Invalid rule ID.');
    }
    const known = new Set(current.map((r) => r.id));
    if (args.action === 'update' && rules.some((r) => !r.id || !known.has(r.id)))
      fail('RULE_NOT_FOUND', 'Every update needs an existing rule ID.');
    if (args.action === 'remove' && ids.some((id) => !known.has(id)))
      fail('RULE_NOT_FOUND', 'Rule not found.');
    let next;
    if (args.action === 'clear') next = [];
    if (args.action === 'replace') next = rules;
    if (args.action === 'add') next = [...current, ...rules];
    if (args.action === 'remove') next = current.filter((r) => !ids.includes(r.id));
    if (args.action === 'update')
      next = current.map((r) => ({ ...r, ...rules.find((n) => n.id === r.id) }));
    for (const rule of next) {
      this.query(rule.query);
      if (args.list === 'groups' && !rule.color)
        fail('INVALID_ARGUMENT', 'Groups require a color.');
    }
    const explicit = next.filter((r) => r.id).map((r) => r.id);
    if (new Set(explicit).size !== explicit.length)
      fail('INVALID_ARGUMENT', 'Rule IDs must be unique.');
    this.plugin[
      { groups: 'updateGroups', blacklist: 'updateBlacklist', whitelist: 'updateWhitelist' }[
        args.list
      ]
    ](next);
    this.changed({ panel: true });
    return { ...this.state(view), list: args.list, rules: copy(this.plugin.data[args.list]) };
  }

  searchNodes(raw) {
    const args = this.input('searchNodes', raw),
      view = this.resolve(args),
      parsed = this.query(args.query),
      visible = args.visibleOnly === false ? null : view.getFilterVisibleNodeIds();
    const found = view.nodes.filter(
      (n) =>
        (!visible || visible.has(n.id)) &&
        view.nodeMatchesParsedGroup(view.getNodeMetaForSearch(n) || {}, parsed, n)
    );
    const offset = args.offset || 0,
      limit = args.limit || 100;
    return {
      ...this.state(view),
      nodeIds: found.slice(offset, offset + limit).map((n) => n.id),
      total: found.length,
      nextOffset: offset + limit < found.length ? offset + limit : null,
    };
  }

  setSearch(raw) {
    const args = this.input('setSearch', raw),
      view = this.resolve(args, true);
    if (args.query.trim()) this.query(args.query);
    if (args.mode) {
      view.searchMode = args.mode;
      if (!view.subgraphScope) this.plugin.data.settings.search_mode = args.mode;
    }
    if (args.showConnections !== undefined)
      this.plugin.data.settings.show_search_connections = args.showConnections;
    view.focusNodeId = null;
    view.commitSearchSelectionFromInput(args.query || 'name:');
    view.syncSearchModeToggleUi();
    view.render();
    this.plugin.schedulePersist();
    return {
      ...this.state(view),
      query: view.searchInputValue,
      mode: view.searchMode,
      matchCount: view.searchMatchedNodeIds.size,
    };
  }

  setVisibleNodes(raw) {
    const args = this.input('setVisibleNodes', raw),
      view = this.resolve(args, true);
    if (args.nodeIds !== null) this.nodesFor(view, args.nodeIds);
    view.apiVisibleNodeIds = args.nodeIds === null ? null : new Set(args.nodeIds);
    view.markSearchVisibilityDirty();
    view.render();
    return { ...this.state(view), visibleNodeIds: args.nodeIds };
  }

  highlightNodes(raw) {
    const args = this.input('highlightNodes', raw),
      view = this.resolve(args, true);
    this.nodesFor(view, args.nodeIds);
    const highlighted = new Set(args.nodeIds);
    if (args.includeLinked)
      for (const id of args.nodeIds)
        for (const linked of view.getLinkedNodeIds(id)) highlighted.add(linked);
    view.searchSelectedNodeId = null;
    view.searchInputValue = 'name:';
    if (view.searchInputEl) view.searchInputEl.value = 'name:';
    view.searchMatchedNodeIds = highlighted;
    view.focusNodeId = null;
    view.markSearchVisibilityDirty();
    view.syncSearchClearButtonVisibility();
    view.render();
    return { ...this.state(view), highlightedCount: highlighted.size };
  }

  setCamera(raw) {
    const args = this.input('setCamera', raw),
      view = this.resolve(args, true);
    if (Boolean(args.camera) === Boolean(args.fit))
      fail('INVALID_ARGUMENT', 'Specify either camera or fit=true.');
    if (args.fit) {
      const visible = view.getFilterVisibleNodeIds();
      view.fitCameraToNodes(view.nodes.filter((n) => !visible || visible.has(n.id)));
    } else {
      view.camera = { ...args.camera };
      view.cameraTarget = { ...args.camera };
    }
    view.persistViewState();
    view.render();
    return this.state(view);
  }

  async moveNodes(raw) {
    const args = this.input('moveNodes', raw),
      view = this.resolve(args, true);
    invalidatePositionHistory(view.plugin.data);
    this.nodesFor(
      view,
      args.positions.map((p) => p.id)
    );
    const gridWarnings = await view.collectGridWarnings(async () => {
      for (const p of args.positions) {
        const node = view.nodeById.get(p.id),
          mode = args.pin || 'keep';
        if (mode === 'grid' || (mode === 'keep' && this.plugin.getPinMode(p.id) === 'grid'))
          await view.pinNodeToGrid(p.id, p);
        else if (mode === 'exact' || (mode === 'keep' && this.plugin.isPinned(p.id)))
          await view.pinNodeExact(p.id, p);
        else {
          node.x = p.x;
          node.y = p.y;
          node.vx = 0;
          node.vy = 0;
          if (mode === 'none') {
            this.plugin.removePin(p.id);
            this.plugin.removeOrbitPin(p.id);
          } else {
            const orbit = this.plugin.getOrbitPin(p.id),
              anchor = orbit && view.nodeById.get(orbit.anchor_id);
            if (anchor)
              this.plugin.setOrbitPin(p.id, {
                ...orbit,
                radius: Math.max(1, Math.hypot(p.x - anchor.x, p.y - anchor.y)),
                angle: Math.atan2(p.y - anchor.y, p.x - anchor.x),
              });
          }
        }
      }
    });
    view.markNodeSpatialIndexDirty();
    this.changed({ kick: true, scopeView: view });
    return this.withGridWarnings(this.state(view), gridWarnings);
  }

  // Grid placements pushed aside by hidden pinned nodes are reported, not silently moved.
  withGridWarnings(result, warnings) {
    if (!warnings.length) return result;
    return {
      ...result,
      warnings: warnings.map((entry) => ({
        code: 'GRID_CELL_HELD_BY_HIDDEN_NODE',
        heldBy: entry.heldBy,
        placedAt: entry.placedAt,
      })),
    };
  }

  async pinNodes(raw) {
    const args = this.input('pinNodes', raw),
      view = this.resolve(args, true);
    invalidatePositionHistory(view.plugin.data);
    if (
      [args.nodeIds !== undefined, args.all === true, args.anchorId !== undefined].filter(Boolean)
        .length !== 1
    )
      fail('INVALID_ARGUMENT', 'Choose nodeIds, all=true, or anchorId.');
    if (args.mode === 'orbit' && !args.anchorId)
      fail('INVALID_ARGUMENT', 'Orbit requires anchorId.');
    const gridWarnings = await view.collectGridWarnings(async () => {
      if (args.anchorId) {
        this.nodesFor(view, [args.anchorId]);
        await view[
          {
            exact: 'pinLinkedNodes',
            grid: 'pinLinkedNodesToGrid',
            orbit: 'pinLinkedNodesToOrbit',
            none: 'unpinLinkedNodes',
          }[args.mode]
        ](args.anchorId, { targetKind: args.targetKind || 'all' });
      } else if (args.all && args.mode === 'none') {
        await view.commandUnpinAllNodes();
      } else {
        const nodes = args.all ? view.nodes : this.nodesFor(view, args.nodeIds);
        for (const node of nodes) {
          if (args.mode === 'none') {
            this.plugin.removePin(node.id);
            this.plugin.removeOrbitPin(node.id);
          } else await view[args.mode === 'grid' ? 'pinNodeToGrid' : 'pinNodeExact'](node.id, node);
        }
      }
    });
    this.changed({ kick: true, scopeView: view });
    return this.withGridWarnings(this.state(view), gridWarnings);
  }

  async subgraphNodes(raw) {
    const args = this.input('subgraphNodes', raw);
    const view = this.resolve(args, true);
    invalidatePositionHistory(view.plugin.data);
    const existing = this.plugin.data.subgraphs.find((group) => group.id === args.id);
    if (args.action !== 'create' && !existing) fail('NODE_NOT_FOUND', 'Subgraph not found');
    if (args.action !== 'create' && args.memberIds !== undefined)
      fail('INVALID_ARGUMENT', 'Only creation accepts memberIds; use Ungroup to release members');
    try {
      if (args.action === 'create') {
        if (args.id) fail('INVALID_ARGUMENT', 'IDs are generated for new subgraphs');
        const group = view.setSubgraph({
          id: `${SUBGRAPH_PREFIX}${this.plugin.createGroupId()}`,
          name: args.name || 'Subgraph',
          members: args.memberIds ?? [...view.selectedNodeIds],
        });
        return { ...this.state(view), subgraph: copy(group) };
      }
      if (args.action === 'rename') {
        if (!args.name?.trim()) fail('INVALID_ARGUMENT', 'Enter a subgraph name');
        return {
          ...this.state(view),
          subgraph: copy(view.setSubgraph({ ...existing, name: args.name })),
        };
      }
      if (!view.nodeById.has(args.id))
        fail('NODE_NOT_FOUND', 'Open the parent graph to target this container');
      if (args.action === 'ungroup') view.ungroupSubgraph(args.id);
      else if (args.action === 'open') {
        const child = await view.openSubgraphSeparately(args.id);
        return { ...this.state(view), openedView: this.state(child) };
      }
      return this.state(view);
    } catch (error) {
      if (error instanceof GraphApiError) throw error;
      fail('INVALID_ARGUMENT', error.message);
    }
  }

  gravityNodes(raw) {
    const args = this.input('gravityNodes', raw),
      view = this.resolve(args, true);
    invalidatePositionHistory(view.plugin.data);
    const existing = args.id && this.plugin.data.dark_energy.find((n) => n.id === args.id);
    if (args.action !== 'create' && !existing) fail('NODE_NOT_FOUND', 'Gravity node not found.');
    if (args.action === 'create' && args.id)
      fail('INVALID_ARGUMENT', 'IDs are generated for new gravity nodes.');
    if (args.action === 'delete') view.removeDarkEnergy({ id: args.id });
    else {
      if (args.action === 'create' && !args.queries)
        fail('INVALID_ARGUMENT', 'queries is required.');
      for (const q of args.queries || []) this.query(q);
      const item = {
        id: `${PREFIX}${this.plugin.createGroupId()}`,
        name: 'Gravity node',
        strength: 10,
        repulsion: 0,
        x: 0,
        y: 0,
        ...existing,
      };
      const current = existing && view.nodeById.get(existing.id);
      if (current) {
        item.x = current.x;
        item.y = current.y;
      }
      for (const key of ['name', 'queries', 'strength', 'repulsion', 'x', 'y'])
        if (args[key] !== undefined) item[key] = args[key];
      view.setDarkEnergy(item);
      if (args.x !== undefined || args.y !== undefined) {
        const node = view.nodeById.get(item.id);
        if (node) {
          node.x = item.x;
          node.y = item.y;
          node.vx = 0;
          node.vy = 0;
        }
        if (this.plugin.isPinned(item.id))
          this.plugin.setPin(item.id, item, { mode: this.plugin.getPinMode(item.id) });
      }
      this.changed();
      return { ...this.state(view), gravity: copy(item) };
    }
    this.changed();
    return this.state(view);
  }

  editLinks(raw) {
    const args = this.input('editLinks', raw),
      view = this.resolve(args, true);
    if (args.action === 'clear') {
      this.plugin.data.custom_links = [];
      this.changed({ rebuild: true });
      return { ...this.state(view), customLinks: [] };
    }
    if (!args.links?.length) fail('INVALID_ARGUMENT', 'links is required for add and remove.');
    if (args.action === 'add') {
      for (const link of args.links) {
        if (link.source === link.target) fail('INVALID_ARGUMENT', 'Self-links are not allowed.');
      }
      const next = addCustomLinks(this.plugin.data.custom_links, args.links);
      this.plugin.data.custom_links = next.links;
      this.changed({ rebuild: true, kick: next.added > 0 });
      return { ...this.state(view), added: next.added, customLinks: copy(next.links) };
    }
    const next = removeCustomLinks(this.plugin.data.custom_links, args.links);
    this.plugin.data.custom_links = next.links;
    this.changed({ rebuild: true });
    return { ...this.state(view), removed: next.removed, customLinks: copy(next.links) };
  }

  async getCodeLinks(raw, signal = null) {
    const args = this.input('getCodeLinks', raw);
    const view = this.resolve(args);
    const offset = args.offset ?? 0;
    const limit = args.limit ?? 100;
    const direction = args.direction ?? 'both';
    const visibleOnly = args.visibleOnly === true;

    const codeLinks =
      typeof this.plugin.ensureCodeLinksReady === 'function'
        ? await this.plugin.ensureCodeLinksReady(signal)
        : this.plugin.getCodeLinksState?.() || { version: CODE_LINK_VERSION, files: {}, edges: [] };
    const settings = this.plugin.getSettings();
    const extOf = (filePath) => {
      const base =
        String(filePath || '')
          .split('/')
          .pop() || '';
      const dot = base.lastIndexOf('.');
      return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
    };
    const pathPrefixes = (args.paths || []).map((item) => item.replace(/\/+$/u, ''));
    const matchesPath = (candidate) =>
      pathPrefixes.some((prefix) => candidate === prefix || candidate.startsWith(`${prefix}/`));
    const extFilter = args.extensions?.length
      ? new Set(
          args.extensions.map((ext) => ext.trim().replace(/^\./u, '').toLowerCase()).filter(Boolean)
        )
      : null;
    const visibleIds = visibleOnly ? view.getFilterVisibleNodeIds() : null;

    const allEdges = codeLinks.edges || [];
    const matched = [];
    for (const edge of allEdges) {
      if (pathPrefixes.length) {
        const hit =
          direction === 'outgoing'
            ? matchesPath(edge.source)
            : direction === 'incoming'
              ? matchesPath(edge.target)
              : matchesPath(edge.source) || matchesPath(edge.target);
        if (!hit) continue;
      }
      const srcExt = extOf(edge.source);
      const dstExt = extOf(edge.target);
      if (extFilter && !extFilter.has(srcExt) && !extFilter.has(dstExt)) continue;
      if (visibleOnly) {
        if (
          !isExtensionAllowedByRule(settings.file_types, srcExt) ||
          !isExtensionAllowedByRule(settings.file_types, dstExt)
        ) {
          continue;
        }
        if (!canLinkExtensions(settings.link_groups, srcExt, dstExt, settings.self_links)) continue;
        if (visibleIds !== null && (!visibleIds.has(edge.source) || !visibleIds.has(edge.target))) {
          continue;
        }
      }
      matched.push(edge);
    }

    const pageEdges = matched.slice(offset, offset + limit);
    const fullSummary = summarizeCodeLinks(codeLinks);
    return {
      ...this.state(view),
      summary: {
        ...fullSummary,
        filteredEdges: matched.length,
      },
      edges: copy(pageEdges),
      offset,
      limit,
      hasMore: offset + pageEdges.length < matched.length,
    };
  }

  editAnnotations(raw) {
    const args = this.input('editAnnotations', raw),
      view = this.resolve(args, true);
    if (args.action === 'clear') {
      this.plugin.data.annotations = [];
      this.changed();
      return { ...this.state(view), annotations: [] };
    }
    const existing = args.id
      ? (this.plugin.data.annotations || []).find((item) => item.id === args.id)
      : null;
    if (args.action !== 'create' && !existing) fail('INVALID_ARGUMENT', 'Annotation not found.');
    if (args.action === 'create') {
      if (args.id) fail('INVALID_ARGUMENT', 'IDs are generated for new annotations.');
      if (!args.text?.trim()) fail('INVALID_ARGUMENT', 'text is required.');
      const createdRaw = {
        ...DEFAULT_ANNOTATION,
        x: 0,
        y: 0,
        id: `${ANNOTATION_PREFIX}${this.plugin.createGroupId()}`,
        ...Object.fromEntries(
          ['text', 'x', 'y', 'size', 'color']
            .filter((key) => args[key] !== undefined)
            .map((key) => [key, args[key]])
        ),
      };
      this.plugin.data.annotations = normalizeAnnotations([
        ...(this.plugin.data.annotations || []),
        createdRaw,
      ]);
      const created = this.plugin.data.annotations.find((item) => item.id === createdRaw.id);
      this.changed();
      return {
        ...this.state(view),
        annotation: copy(created),
        annotations: copy(this.plugin.data.annotations),
      };
    }
    if (args.action === 'delete') {
      this.plugin.data.annotations = (this.plugin.data.annotations || []).filter(
        (item) => item.id !== args.id
      );
      this.changed();
      return { ...this.state(view), annotations: copy(this.plugin.data.annotations) };
    }
    const updatedRaw = { ...existing };
    for (const key of ['text', 'x', 'y', 'size', 'color']) {
      if (args[key] !== undefined) updatedRaw[key] = args[key];
    }
    this.plugin.data.annotations = normalizeAnnotations(
      (this.plugin.data.annotations || []).map((item) =>
        item.id === existing.id ? updatedRaw : item
      )
    );
    const updated = this.plugin.data.annotations.find((item) => item.id === existing.id);
    this.changed();
    return {
      ...this.state(view),
      annotation: copy(updated),
      annotations: copy(this.plugin.data.annotations),
    };
  }

  async getExportLocations(raw) {
    const args = this.input('getExportLocations', raw);
    this.resolve(args);
    return {
      vault: this.plugin.app.vault.getName(),
      home: null,
      desktop: null,
      vaultRelative: true,
    };
  }

  async exportHtml(raw) {
    const args = this.input('exportHtml', raw),
      view = this.resolve(args, true);
    const revision = this.plugin._persistRevision;
    if (args.nodeIds) this.nodesFor(view, args.nodeIds);
    const result = await view.commandExportStaticHtml({
      exportPath: args.path,
      nodeIds: args.nodeIds,
      includeContents: args.includeContents !== false,
      // API exports are interactive graphs: physics and the settings menu, no layout saving.
      modules: { physics: true, settings: true },
      overwrite: args.overwrite === true,
      rememberPath: false,
      assertCurrent: () => {
        this.resolve(args, true);
        if (this.plugin._persistRevision !== revision)
          fail(
            'STATE_CHANGED',
            'Graph settings changed during export. Retry with the current state.'
          );
      },
    });
    if (!result)
      fail(
        'EXPORT_FAILED',
        'Export failed. Check the path, canvas readiness and overwrite option.'
      );
    return result;
  }

  async graphAction(raw) {
    const args = this.input('graphAction', raw);
    if (args.action === 'open') {
      await this.plugin.openOrRevealGraphFrontierView();
      return this.listViews();
    }
    const view = this.resolve(args, true);
    if (args.action === 'refresh') view.refreshFromVault({ keepCamera: true });
    if (args.action === 'pause') view.layoutPaused = true;
    if (args.action === 'resume') view.kickLayoutSearch();
    if (args.action === 'align_grid') {
      invalidatePositionHistory(view.plugin.data);
      await view.alignPinsToGrid();
    }
    if (args.action === 'select_linked') {
      this.nodesFor(view, [args.nodeId]);
      view.selectLinkedNodes(args.nodeId);
    }
    if (args.action === 'arm_box_select') await view.commandArmBoxSelection();
    if (args.action === 'clear_selection') view.clearNodeSelection();
    view.render();
    return { ...this.state(view), paused: view.layoutPaused };
  }

  updateUi(raw) {
    const args = this.input('updateUi', raw),
      view = this.resolve(args, true);
    if ((args.commandId === undefined) !== (args.hotkey === undefined))
      fail('INVALID_ARGUMENT', 'Specify both commandId and hotkey. Empty hotkey clears it.');
    if (args.commandId) {
      const normalized = this.plugin.normalizeHotkeyText(args.hotkey);
      if (args.hotkey && !normalized) fail('INVALID_ARGUMENT', 'Invalid hotkey.');
      if (normalized && this.plugin.getHotkeyCommandIdByHotkey(normalized, args.commandId))
        fail('INVALID_ARGUMENT', 'Hotkey is already assigned.');
      this.plugin.setCommandHotkey(args.commandId, args.hotkey);
    }
    if (args.panelOpen !== undefined) view.sidePanelOpen = args.panelOpen;
    if (args.sections) {
      Object.assign(this.plugin.data.view_state.side_panel_sections, args.sections);
      for (const v of this.views())
        v.sidePanelSectionState = this.plugin.getSidePanelSectionsState();
    }
    for (const v of this.views()) v.buildSidePanel();
    this.plugin.schedulePersist();
    return this.getConfiguration({ viewId: args.viewId });
  }

  async nodeAction(raw) {
    const args = this.input('nodeAction', raw),
      view = this.resolve(args, true),
      [node] = this.nodesFor(view, [args.nodeId]),
      app = this.plugin.app;
    let text;
    const file = app.vault.getAbstractFileByPath(node.id);
    const isFile = (entry) => !!entry && typeof entry.extension === 'string';
    if (
      ['copy_path', 'copy_system_path', 'copy_obsidian_url'].includes(args.action) &&
      (!isFile(file) || node.id.startsWith(PREFIX) || node.id.startsWith(SUBGRAPH_PREFIX))
    )
      fail('NODE_NOT_FOUND', 'File not found.');
    if (args.action === 'copy_name') text = node.label || node.id;
    if (args.action === 'copy_path') text = node.id;
    if (args.action === 'copy_obsidian_url')
      text = `obsidian://open?vault=${encodeURIComponent(app.vault.getName())}&file=${encodeURIComponent(node.id)}`;
    if (args.action === 'copy_system_path') {
      if (typeof app.vault.adapter.getFullPath !== 'function')
        fail('UNAVAILABLE', 'System paths are not available.');
      text = app.vault.adapter.getFullPath(node.id);
    }
    if (args.action === 'copy_linked_names' || args.action === 'copy_linked_paths')
      text = view.formatCopyList(
        view
          .getLinkedNodeIds(node.id)
          .map((id) => view.nodeById.get(id))
          .filter(Boolean)
          .filter(
            (n) =>
              args.action !== 'copy_linked_paths' ||
              (!n.id.startsWith(PREFIX) &&
                !n.id.startsWith(SUBGRAPH_PREFIX) &&
                isFile(app.vault.getAbstractFileByPath(n.id)))
          )
          .map((n) =>
            args.action === 'copy_linked_names'
              ? view.getLinkedNodeDisplayName(n)
              : app.vault.getAbstractFileByPath(n.id).path
          )
      );
    if (text !== undefined) {
      if (args.clipboard && !(await view.copyTextToClipboard(text)))
        fail('UNAVAILABLE', 'Clipboard is unavailable.');
      return { text, copied: !!args.clipboard };
    }
    if (args.action === 'open_note') {
      if (!file) fail('NODE_NOT_FOUND', 'File not found.');
      await app.workspace.getLeaf(true).openFile(file);
    }
    if (args.action === 'local_graph') await view.openLocalGraphForNode(node.id);
    if (args.action === 'close_preview') view.closeQuickPreview();
    if (args.action === 'preview') {
      const rect = view.canvasEl.getBoundingClientRect();
      await view.toggleQuickPreview(
        node.id,
        rect.left + rect.width / 2,
        rect.top + rect.height / 2
      );
    }
    if (args.action === 'open_path' || args.action === 'open_url') {
      const key = args.action === 'open_path' ? 'path' : 'url',
        value = file && app.metadataCache.getFileCache(file)?.frontmatter?.[key];

      const targets = getNoteTargets(key, value);
      if (!targets.length) fail('UNAVAILABLE', `No valid ${key} property.`);
      if (targets.length > 1)
        fail(
          'UNAVAILABLE',
          `Multiple ${key} targets. Choose one in the node's ${key === 'url' ? 'Open URL' : 'Open path'} submenu.`
        );
      await openNoteTarget(app, key, targets[0].target, view.contentEl.win);
    }
    return { ok: true, action: args.action };
  }
}
export { GraphFrontierActions };
