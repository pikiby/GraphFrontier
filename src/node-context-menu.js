import { Menu, Notice } from 'obsidian';
import { addNoteTargetActions, editNoteTarget, NOTE_TARGET_HINT } from './note-navigation.js';

function buildNodeContextMenu(view, node, clientX, clientY, options = {}) {
  const { app, plugin } = view;
  const menu = options.menu || new Menu(app);
  const snapshot = options.snapshot || view.captureNodeActionTargets(node);
  const nodeAnchor = { nodeId: node.id, x: node.x, y: node.y };
  const only = !!options.singleOnly;
  const singleSnapshot = { ...snapshot, ids: [node.id] };
  const listSnapshot = only ? singleSnapshot : snapshot;
  const filePaths = () =>
    view
      .resolveNodeActionTargets(listSnapshot)
      .filter((entry) => !entry.meta?.darkEnergy && !entry.meta?.subgraph)
      .map((entry) => app.vault.getAbstractFileByPath(entry.id))
      .filter((entry) => entry && typeof entry.extension === 'string')
      .map((entry) => entry.path);
  const addToList = () => {
    if (!filePaths().length) return;
    view.addContextSubmenuItem(menu, {
      title: 'Add to list',
      icon: 'list-plus',
      clientX,
      clientY,
      fillSubmenu: (target) => {
        for (const list of plugin.getNodeLists?.() || []) {
          target.addItem((item) =>
            item.setTitle(list.name).onClick(async () => {
              const nodeIds = filePaths();
              if (
                !nodeIds.length ||
                !(plugin.getNodeLists?.() || []).some((entry) => entry.id === list.id)
              )
                return;
              try {
                await (view.owner || plugin).updateNodeList({
                  action: 'add',
                  listId: list.id,
                  nodeIds,
                });
              } catch (error) {
                new Notice(`Add to list: ${error.message}`);
              }
            })
          );
        }
        target.addItem((item) =>
          item
            .setTitle('Manage lists...')
            .setIcon('settings-2')
            .onClick(() => {
              if (view.isNodeActionSnapshotCurrent(listSnapshot)) view.openNodeListsModal();
            })
        );
      },
    });
  };
  if (!only && snapshot.ids.length > 1) {
    view.addCombineSubgraphItem(menu, snapshot, 'Combine into subgraph', nodeAnchor);
    view.addRemoveFromSubgraphItem(menu, snapshot);
    view.addSelectionActionsToMenu(menu, snapshot, clientX, clientY);
    addToList();
    view.addContextSubmenuItem(menu, {
      title: `Only for ${view.getLinkedNodeDisplayName(node)}`,
      icon: 'file',
      clientX,
      clientY,
      fillSubmenu: (target) =>
        buildNodeContextMenu(view, node, clientX, clientY, {
          menu: target,
          snapshot,
          singleOnly: true,
        }),
    });
    return menu;
  }
  const file = app.vault.getAbstractFileByPath(node.id);
  const isFile = !!file && typeof file.extension === 'string';
  const nativeMenu = new Menu(app);
  if (isFile) app.workspace.trigger?.('file-menu', nativeMenu, file, 'graphfrontier', view.leaf);

  const add = (
    target,
    title,
    icon,
    callback,
    enabled = true,
    positionAction = /^(Pin|Unpin)/.test(title)
  ) => {
    if (!enabled) return null;
    let added;
    target.addItem((item) => {
      added = item;
      item
        .setTitle(title)
        .setIcon(icon)
        .onClick(async (event) => {
          try {
            if (!view.resolveNodeActionTargets(singleSnapshot).length) return;
            if (positionAction)
              await view.runPositionAction([node.id, ...view.getLinkedNodeIds(node.id)], () =>
                callback(event)
              );
            else await callback(event);
          } catch (error) {
            new Notice(`${title}: ${error.message}`);
          }
        });
    });
    return added;
  };
  const submenu = (title, icon, fillSubmenu, enabled = true) => {
    if (!enabled) return;
    view.addContextSubmenuItem(menu, {
      title,
      icon,
      clientX,
      clientY,
      fillSubmenu,
    });
  };
  const nativeAction = (target, title, icon, pattern) => {
    const original = nativeMenu.items.find((item) => pattern.test(view.getMenuItemTitleText(item)));
    add(
      target,
      title,
      icon,
      (event) => original.callback(event),
      typeof original?.callback === 'function' && !original.disabled
    );
  };
  const unpin = () => {
    plugin.removePin(node.id);
    plugin.removeOrbitPin(node.id);
    view.kickLayoutSearch();
  };
  const pinned = plugin.isPinned(node.id) || plugin.isOrbitPinned(node.id);
  const linkedIds = view.getLinkedNodeIds(node.id);
  const hasLinked = linkedIds.length > 0;
  const hasLinkedPins = linkedIds.some((id) => plugin.isPinned(id) || plugin.isOrbitPinned(id));
  if (node.meta?.darkEnergy) {
    add(menu, 'Edit gravity node', 'settings', () => view.editDarkEnergy(node));
    add(menu, 'Delete gravity node', 'trash', () => view.removeDarkEnergy(node));
    menu.addSeparator();
  }
  if (node.meta?.subgraph) {
    add(menu, 'Open subgraph in pane', 'panels-top-left', () =>
      view.openSubgraphSeparately(node.id)
    );
    add(menu, 'Rename subgraph', 'pencil', () => view.editSubgraph(node));
    add(menu, 'Ungroup subgraph', 'ungroup', () => view.ungroupSubgraph(node.id));
    menu.addSeparator();
  }
  add(
    menu,
    'Copy system root',
    'hard-drive',
    () => view.copySelectedNodes('systemPaths', snapshot),
    !only && isFile && typeof app.vault.adapter.getFullPath === 'function'
  );
  submenu(
    'Copy',
    'copy',
    (target) => {
      add(target, 'Copy name', 'copy', () => view.copySelectedNodes('names', snapshot), !only);
      add(
        target,
        'As Obsidian URL',
        'link',
        () => app.copyObsidianUrl(file),
        isFile && typeof app.copyObsidianUrl === 'function'
      );
      add(
        target,
        'From vault folder',
        'vault',
        () => view.copySelectedNodes('paths', snapshot),
        !only && isFile
      );
      add(target, 'Copy linked names', 'copy', () => view.copyLinkedNames(node.id), hasLinked);
      add(target, 'Copy linked paths', 'copy', () => view.copyLinkedPaths(node.id), hasLinked);
    },
    !only || hasLinked || (isFile && typeof app.copyObsidianUrl === 'function')
  );
  if (isFile) menu.addSeparator();

  const properties = isFile ? app.metadataCache.getFileCache(file)?.frontmatter : null;
  // YAML url/path targets open from here; Edit and Add go to the YAML line in the note.
  const canEditYaml = isFile && file.extension === 'md' && !!app.fileManager?.processFrontMatter;
  const editTarget = (key) => editNoteTarget(app, file, key);
  for (const key of ['path', 'url'])
    addNoteTargetActions(menu, app, key, properties?.[key], view.contentEl.win, {
      add: (target, title, icon, callback) => add(target, title, icon, callback, true, false),
      submenu,
      edit: canEditYaml ? () => editTarget(key) : null,
    });
  const missing = [
    ['url', 'URL', 'external-link'],
    ['path', 'Folder path', 'folder-open'],
  ].filter(([key]) => properties?.[key] == null);
  submenu(
    'Add URL or path',
    'plus',
    (target) => {
      for (const [key, title, icon] of missing)
        add(target, title, icon, () => editTarget(key))?.dom?.setAttribute(
          'title',
          NOTE_TARGET_HINT
        );
    },
    canEditYaml && !only && missing.length > 0
  );
  submenu(
    'Open',
    'folder-open',
    (target) => {
      add(target, 'Open in same tab', 'file', () => view.leaf.openFile(file), isFile);
      nativeAction(
        target,
        'Open in new window',
        'picture-in-picture-2',
        /open in (a )?new window/i
      );
      add(
        target,
        'Open in default app',
        'external-link',
        () => app.openWithDefaultApp(file.path),
        isFile && typeof app.openWithDefaultApp === 'function'
      );
      add(
        target,
        'Show in system explorer',
        'folder-open',
        () => app.showInFolder(file.path),
        isFile && typeof app.showInFolder === 'function'
      );
      const explorer = app.workspace.getLeavesOfType('file-explorer')[0];
      add(
        target,
        'Reveal file in navigation',
        'folder-search',
        async () => {
          await app.workspace.revealLeaf(explorer);
          await explorer.view.revealInFolder(file);
        },
        isFile && typeof explorer?.view?.revealInFolder === 'function'
      );
    },
    isFile
  );
  if (menu.items.length) menu.addSeparator();

  add(
    menu,
    'Pin node',
    'pin',
    () => view.applyNodePinAction(snapshot, 'exact'),
    !only && view.getNodePinActionTargets(snapshot, 'exact').length > 0
  );
  add(
    menu,
    'Pin to grid',
    'grid',
    () => view.applyNodePinAction(snapshot, 'grid'),
    !only && view.getNodePinActionTargets(snapshot, 'grid').length > 0
  );
  submenu(
    'Pin linked',
    'git-branch',
    (target) => {
      add(target, 'Pin linked nodes', 'pin', () => view.pinLinkedNodes(node.id));
      add(target, 'Pin linked nodes to grid', 'grid', () => view.pinLinkedNodesToGrid(node.id));
      add(target, 'Pin linked nodes to orbit', 'orbit', () => view.pinLinkedNodesToOrbit(node.id));
      add(target, 'Unpin node', 'pin-off', unpin, pinned);
      add(
        target,
        'Unpin linked nodes',
        'pin-off',
        () => view.unpinLinkedNodes(node.id),
        hasLinkedPins
      );
    },
    hasLinked
  );
  view.addOrbitDistanceSliderToMenu?.(menu, node.id);
  add(
    menu,
    'Unpin node',
    'pin-off',
    () => view.applyNodePinAction(snapshot, 'unpin'),
    !only && pinned
  );
  menu.addSeparator();

  if (!only)
    submenu('Visual settings', 'settings-2', (target) =>
      view.addVisualSettingsToMenu(target, node, clientX, clientY, singleSnapshot)
    );
  view.addStrongPullSliderToMenu(menu, singleSnapshot);
  if (node.meta?.darkEnergy) return menu;
  menu.addSeparator();

  add(
    menu,
    'Select linked nodes',
    'check-square',
    () => view.selectLinkedNodes(node.id),
    hasLinked
  );
  // The note and its direct links become one subgraph.
  if (hasLinked && !only && !node.meta?.subgraph)
    view.addCombineSubgraphItem(
      menu,
      { ...singleSnapshot, ids: [node.id, ...linkedIds] },
      'Combine linked',
      nodeAnchor
    );
  if (!only) view.addRemoveFromSubgraphItem(menu, singleSnapshot);
  add(menu, 'Link to node...', 'link', () => view.startLinkingFromNode(node.id), !only);
  const manualPeers = (plugin.data.custom_links || [])
    .filter((link) => link.source === node.id || link.target === node.id)
    .map((link) => (link.source === node.id ? link.target : link.source));
  submenu(
    'Unlink manual',
    'unlink',
    (target) => {
      for (const peerId of manualPeers) {
        add(target, view.getLinkedNodeDisplayName({ id: peerId, label: peerId }), 'x', () =>
          plugin.removeCustomLinks([{ source: node.id, target: peerId }])
        );
      }
      if (manualPeers.length > 1) {
        add(target, 'Clear all on node', 'trash', () =>
          plugin.removeCustomLinks(
            manualPeers.map((peerId) => ({ source: node.id, target: peerId }))
          )
        );
      }
    },
    !only && manualPeers.length > 0
  );
  // Bookmark lives in Other only.
  menu.addSeparator();
  addToList();
  submenu('Other', 'ellipsis', (target) => {
    nativeAction(target, 'Move file to', 'folder-input', /move file to/i);
    nativeAction(target, 'Bookmark', 'bookmark', /bookmark/i);
    nativeAction(target, 'Merge entire file with', 'git-merge', /merge (entire )?file/i);
    add(target, 'Add to search', 'search', () =>
      view.applySearchSelectionFromNode(node, { forceSource: 'name' })
    );
    add(
      target,
      'Show local graph',
      'dot-network',
      () => view.openLocalGraphForNode(node.id),
      isFile && file.extension.toLowerCase() === 'md'
    );
    add(
      target,
      'Open local GraphFrontier',
      'orbit',
      () => (view.owner || view.plugin).openLocalGraphFrontierView(file),
      isFile
    );
  });
  const canDelete = isFile && typeof app.fileManager?.promptForDeletion === 'function';
  if (canDelete) menu.addSeparator();
  const deleteItem = add(
    menu,
    'Delete',
    'trash-2',
    () => app.fileManager.promptForDeletion(file),
    canDelete
  );
  deleteItem?.setWarning(true);
  return menu;
}

export { buildNodeContextMenu };
