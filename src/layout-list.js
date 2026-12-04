import { Menu, Notice } from 'obsidian';
import {
  createEditorRow,
  setEditorRowReady,
  bindEditorRowDrag,
  moveEditorRow,
} from './panel-controls.js';

// Layout block: every saved layout is a row; clicking one makes it active. Rows share the
// editor rows and drag handles of Groups and Custom lists so layouts can be reordered by dragging.
class LayoutList {
  constructor(view, containerEl) {
    this.view = view;
    this.plugin = view.plugin;
    this.containerEl = containerEl;
    this.rows = [];
    this.renderedKey = null;
    this.renderToken = 0;
  }

  // An exported page without Saves only switches layouts: renaming, deleting and creating a
  // layout would be saving.
  canEdit() {
    return !this.plugin.exportPage || this.plugin.exportPage.saves === true;
  }

  displayName(layoutFileName) {
    return this.view.getLayoutDisplayName(layoutFileName);
  }

  renderKey(names, activeName = this.plugin.getActiveLayoutFileName()) {
    return `${activeName}\0${names.join('\n')}`;
  }

  setRowState(rowState, editing) {
    rowState.editing = editing;
    setEditorRowReady(rowState, true, { draggable: this.canEdit() });
  }

  reorder(moved, target) {
    if (!this.canEdit()) return false;
    if (!moveEditorRow(this.containerEl, this.rows, moved, target)) return false;
    this.renderToken += 1;
    const order = this.rows.map((rowState) => rowState.id);
    this.view.layoutNamesCache = order;
    this.renderedKey = this.renderKey(order);
    this.plugin.setLayoutOrder(order, { sourceView: this.view });
    return true;
  }

  onEnter(input, callback) {
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      callback();
    });
  }

  async rename(layoutFileName, rawName) {
    const name = String(rawName || '').trim();
    if (!name || name === this.displayName(layoutFileName)) return false;
    const result = await this.plugin.renameLayoutFile(layoutFileName, name);
    if (!result?.ok) {
      new Notice(
        result?.reason === 'exists'
          ? `Layout already exists: ${this.displayName(result.layoutName)}`
          : 'Failed to rename layout'
      );
      return false;
    }
    return true;
  }

  async delete(layoutFileName) {
    const result = await this.plugin.deleteLayoutFile(layoutFileName);
    if (!result || result.ok !== true) {
      const reason = String(result?.reason || '');
      if (reason === 'last-layout') new Notice('Cannot delete the last layout');
      else if (reason === 'not-found') new Notice('Layout file not found');
      else new Notice('Failed to delete layout');
      return;
    }
    if (result.activeChanged) {
      this.plugin.refreshAllViews({ forceSavedPositions: true, skipLayoutKick: true });
      this.view.buildSidePanel();
      this.plugin.renderAllViews();
      return;
    }
    await this.render();
  }

  async duplicate(layoutFileName) {
    if (
      this.plugin.getActiveLayoutFileName() ===
        this.plugin.normalizeLayoutFileName(layoutFileName) &&
      !(await this.view.autosaveBeforeLeavingLayout?.())
    ) {
      new Notice('Failed to save layout before duplicating');
      return false;
    }
    const result = await this.plugin.duplicateLayoutFile(layoutFileName);
    if (!result || result.ok !== true) {
      new Notice(
        result?.reason === 'not-found' ? 'Layout file not found' : 'Failed to duplicate layout'
      );
      return false;
    }
    await this.render();
    return true;
  }

  // Saving under a new name writes the current graph there and makes that layout active.
  async create(rawName) {
    const name = String(rawName || '').trim();
    if (!name) return false;
    const layoutFileName = this.plugin.normalizeLayoutFileName(name);
    if ((await this.plugin.listLayoutFileNames()).includes(layoutFileName)) {
      new Notice(`Layout already exists: ${this.displayName(layoutFileName)}`);
      return false;
    }
    const hadOrder = this.plugin.getLayoutOrder().length > 0;
    const saved = await this.view.saveCurrentLayout({ layoutFileName });
    if (saved) {
      if (hadOrder) {
        const names = await this.plugin.listLayoutFileNames();
        this.plugin.setLayoutOrder(
          [...names.filter((entry) => entry !== layoutFileName), layoutFileName],
          { sourceView: this.view }
        );
      }
      await this.render();
    }
    return saved;
  }

  openMenu(layoutFileName, rowState, event) {
    const button = rowState.button;
    const rect = button.getBoundingClientRect?.() || { left: event.clientX, bottom: event.clientY };
    const menu = new Menu(this.view.app);
    menu.addItem((item) =>
      item
        .setTitle('Rename')
        .setIcon('pencil')
        .onClick(() => {
          const input = rowState.queryInput;
          input.readOnly = false;
          this.setRowState(rowState, true);
          input.focus();
          input.select?.();
        })
    );
    menu.addItem((item) =>
      item
        .setTitle('Duplicate layout')
        .setIcon('copy')
        .onClick(() => this.duplicate(layoutFileName))
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle('Delete layout')
        .setIcon('trash')
        .onClick(() => this.delete(layoutFileName))
    );
    this.view.showMenuAtPointer(menu, rect.left, rect.bottom, event);
  }

  renderLayoutRow(layoutFileName, active) {
    const rowState = createEditorRow(this.containerEl, {
      value: this.displayName(layoutFileName),
      placeholder: 'Layout name',
      ...(this.canEdit() ? { icon: 'more-horizontal', label: 'Layout actions' } : {}),
    });
    rowState.id = layoutFileName;
    const { row, queryInput: input, button } = rowState;
    row.addClass('graphfrontier-layout-row');
    row.toggleClass('is-active', active);
    // The name is edited only after Rename; until then a click selects the layout.
    input.readOnly = true;
    input.setAttribute('aria-label', `Layout ${this.displayName(layoutFileName)}`);
    input.setAttribute('title', active ? 'Active layout' : 'Click to make this layout active');
    input.addEventListener('click', () => {
      if (!input.readOnly || active) return;
      void this.view.selectActiveLayoutFileByName(layoutFileName);
    });
    this.onEnter(input, () => input.blur());
    input.addEventListener('input', () => this.setRowState(rowState, true));
    input.addEventListener('blur', async () => {
      if (input.readOnly) return;
      input.readOnly = true;
      this.setRowState(rowState, false);
      if (!(await this.rename(layoutFileName, input.value)))
        input.value = this.displayName(layoutFileName);
      else await this.render();
    });
    button?.addEventListener('click', (event) => {
      event.preventDefault?.();
      this.openMenu(layoutFileName, rowState, event);
    });
    this.setRowState(rowState, false);
    if (this.canEdit()) {
      bindEditorRowDrag(rowState, 'layouts', (moved) => {
        this.reorder(moved, rowState);
      });
    }
    this.rows.push(rowState);
  }

  // Rows from the last listing appear at once, so a panel rebuild keeps its height and scroll;
  // the folder listing then replaces them only when the files or active layout differ.
  async render() {
    const token = ++this.renderToken;
    const cached = this.view.layoutNamesCache;
    if (cached && this.renderedKey !== this.renderKey(cached)) this.renderRows(cached);
    const names = await this.plugin.listLayoutFileNames();
    if (token !== this.renderToken || this.containerEl.isConnected === false) return;
    this.view.layoutNamesCache = names;
    if (this.renderedKey !== this.renderKey(names)) this.renderRows(names);
  }

  renderRows(names) {
    const activeName = this.plugin.getActiveLayoutFileName();
    this.containerEl.empty();
    this.rows = [];
    this.renderedKey = this.renderKey(names, activeName);
    for (const name of names) this.renderLayoutRow(name, name === activeName);
    if (!this.canEdit()) return;
    // Like the trailing empty group row: a typed name saves the current graph as a new layout.
    const rowState = createEditorRow(this.containerEl, { placeholder: 'New layout...' });
    setEditorRowReady(rowState, false);
    const input = rowState.queryInput;
    input.setAttribute('aria-label', 'New layout name');
    input.setAttribute('title', 'Save the current graph as a new layout and make it active');
    const create = async () => {
      const name = input.value;
      if (!name.trim()) return;
      input.value = '';
      if (!(await this.create(name))) input.value = name;
    };
    this.onEnter(input, () => input.blur());
    input.addEventListener('blur', create);
  }
}

export { LayoutList };
