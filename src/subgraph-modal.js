import { Modal, Notice } from 'obsidian';

class SubgraphModal extends Modal {
  constructor(view, initial, onSave) {
    super(view.app);
    this.initial = initial;
    this.onSave = onSave;
  }

  renderEditor(contentEl, closeFn = () => this.close(), { floating = false } = {}) {
    const { initial } = this;
    if (floating) {
      const header = contentEl.createDiv({ cls: 'graphfrontier-floating-header' });
      header.createSpan({ text: 'Subgraph', cls: 'graphfrontier-sidepanel-title' });
      header
        .createEl('button', {
          text: 'x',
          cls: 'graphfrontier-preview-close',
          type: 'button',
          attr: { 'aria-label': 'Close editor' },
        })
        .addEventListener('click', () => closeFn());
    } else {
      contentEl.createEl('h2', { text: 'Subgraph', cls: 'graphfrontier-gravity-title' });
    }
    const row = contentEl.createDiv({
      cls: 'graphfrontier-sidepanel-row graphfrontier-gravity-name',
    });
    row.createSpan({ text: 'Name', cls: 'graphfrontier-sidepanel-label' });
    const name = row.createEl('input', { type: 'text', cls: 'graphfrontier-group-query' });
    name.value = initial.name;
    name.setAttribute('aria-label', 'Subgraph name');
    const submit = () => {
      const trimmed = name.value.trim();
      if (!trimmed) {
        new Notice('Enter a subgraph name');
        return;
      }
      try {
        this.onSave({ ...initial, name: trimmed });
        closeFn();
      } catch (error) {
        new Notice(error.message);
      }
    };
    name.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        submit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeFn();
      }
    });
    const actionsHost = floating
      ? contentEl.createDiv({ cls: 'graphfrontier-sidepanel-actions' })
      : contentEl;
    const actions = actionsHost.createDiv({ cls: 'graphfrontier-sidepanel-actions-row' });
    actions
      .createEl('button', {
        text: 'Save',
        cls: 'graphfrontier-sidepanel-save',
        type: 'button',
      })
      .addEventListener('click', submit);
    actions
      .createEl('button', {
        text: 'Cancel',
        cls: 'graphfrontier-sidepanel-save',
        type: 'button',
      })
      .addEventListener('click', () => closeFn());
    name.focus?.();
    name.select?.();
  }

  onOpen() {
    this.modalEl?.addClass('graphfrontier-gravity-modal');
    this.renderEditor(this.contentEl, () => this.close(), { floating: false });
  }

  onClose() {
    this.contentEl.empty();
  }
}

export { SubgraphModal };
