import { setIcon } from 'obsidian';

// Side panel controls shared by the Search, Groups, Filters and Custom lists blocks.

let draggingRow = null;
let pointerDrag = null;
const POINTER_DRAG_THRESHOLD = 4;
const rowDragMeta = new WeakMap();

function canStartPointerDrag(rowState, target) {
  if (!rowState.row.draggable || target?.closest?.('button')) return false;
  if (target === rowState.queryInput || rowState.queryInput?.contains?.(target)) {
    return rowState.queryInput.readOnly === true;
  }
  return true;
}

function getEditorDragSiblings(row, editor) {
  return Array.from(row.parentElement?.children || [])
    .map((child) => rowDragMeta.get(child))
    .filter((meta) => meta && meta.editor === editor && meta.rowState.row.draggable);
}

function resolvePointerDropTarget(siblings, moved, clientY) {
  const fromIndex = siblings.findIndex((item) => item.rowState === moved);
  if (fromIndex < 0 || siblings.length < 2 || !Number.isFinite(clientY)) return null;
  let insertBefore = siblings.length;
  for (let i = 0; i < siblings.length; i++) {
    const rect = siblings[i].rowState.row.getBoundingClientRect?.();
    if (!rect) continue;
    if (clientY < rect.top + rect.height / 2) {
      insertBefore = i;
      break;
    }
  }
  const toIndex = insertBefore > fromIndex ? insertBefore - 1 : insertBefore;
  if (toIndex === fromIndex || toIndex < 0 || toIndex >= siblings.length) return null;
  return {
    target: siblings[toIndex],
    placement: toIndex < fromIndex ? 'before' : 'after',
  };
}

// Editor row: drag handle, text field and an optional round button that opens the row menu.
function createEditorRow(parentEl, { value = '', placeholder, icon, label }) {
  const row = parentEl.createDiv({ cls: 'graphfrontier-group-row' });
  const dragHandle = row.createSpan({ cls: 'graphfrontier-group-drag', text: '::' });
  const inputWrap = row.createDiv({
    cls: 'graphfrontier-group-query-wrap graphfrontier-input-anchor',
  });
  const queryInput = inputWrap.createEl('input', {
    cls: 'graphfrontier-group-query',
    type: 'text',
    placeholder,
  });
  queryInput.value = value;
  const rowState = { row, dragHandle, inputWrap, queryInput, button: null, controls: [] };
  if (icon) {
    rowState.button = row.createEl('button', { cls: 'graphfrontier-group-settings' });
    rowState.button.setAttribute('aria-label', label);
    rowState.button.setAttribute('title', label);
    setIcon(rowState.button, icon);
    rowState.controls.push(rowState.button);
  }
  return rowState;
}

// The handle and controls show only on a ready row, and hide while its text is being changed.
function setEditorRowReady(rowState, ready, { draggable = true } = {}) {
  const shown = ready && !rowState.editing;
  rowState.dragHandle.setAttribute('data-inactive', String(!(draggable && shown)));
  for (const control of rowState.controls) control.style.display = shown ? '' : 'none';
  rowState.row.draggable = draggable && shown;
}

// Handle drag between rows of one editor; `editor` keeps drops inside it.
function bindEditorRowDrag(rowState, editor, onDrop) {
  const { row } = rowState;
  rowDragMeta.set(row, { editor, rowState, onDrop });
  row.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || pointerDrag || !canStartPointerDrag(rowState, event.target)) return;
    const doc = row.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);
    if (!doc || typeof doc.addEventListener !== 'function') return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;
    let drop = null;
    const setDropIndicator = (next) => {
      if (drop?.target === next?.target && drop?.placement === next?.placement) return;
      if (drop) {
        drop.target.rowState.row.removeClass('is-drop-before');
        drop.target.rowState.row.removeClass('is-drop-after');
      }
      drop = next;
      if (next) next.target.rowState.row.addClass(`is-drop-${next.placement}`);
    };
    const onMouseMove = (moveEvent) => {
      if (!started) {
        if (
          Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) <
          POINTER_DRAG_THRESHOLD
        )
          return;
        started = true;
        row.addClass('is-dragging');
        doc.body?.classList?.add?.('graphfrontier-row-dragging');
        win?.getSelection?.()?.removeAllRanges?.();
      }
      setDropIndicator(
        resolvePointerDropTarget(getEditorDragSiblings(row, editor), rowState, moveEvent.clientY)
      );
    };
    const finish = (commit) => {
      doc.removeEventListener('mousemove', onMouseMove);
      doc.removeEventListener('mouseup', onMouseUp);
      doc.removeEventListener('keydown', onKeyDown);
      win?.removeEventListener?.('blur', onBlur);
      const chosen = drop;
      const didDrag = started;
      setDropIndicator(null);
      row.removeClass('is-dragging');
      doc.body?.classList?.remove?.('graphfrontier-row-dragging');
      pointerDrag = null;
      if (!didDrag) return;
      const swallowClick = (clickEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
      };
      doc.addEventListener('click', swallowClick, true);
      (win?.setTimeout || setTimeout)(
        () => doc.removeEventListener('click', swallowClick, true),
        0
      );
      if (commit && chosen) chosen.target.onDrop(rowState);
    };
    const onMouseUp = () => finish(true);
    const onKeyDown = (keyEvent) => {
      if (keyEvent.key !== 'Escape') return;
      keyEvent.preventDefault();
      finish(false);
    };
    const onBlur = () => finish(false);
    pointerDrag = { editor, rowState, cancel: () => finish(false) };
    doc.addEventListener('mousemove', onMouseMove);
    doc.addEventListener('mouseup', onMouseUp);
    doc.addEventListener('keydown', onKeyDown);
    win?.addEventListener?.('blur', onBlur);
  });
  const isTarget = () => draggingRow?.editor === editor && draggingRow.rowState !== rowState;
  row.addEventListener('dragstart', (event) => {
    if (pointerDrag || !row.draggable) {
      event.preventDefault();
      return;
    }
    draggingRow = { editor, rowState };
    row.addClass('is-dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', rowState.id || editor);
    }
  });
  row.addEventListener('dragover', (event) => {
    if (!isTarget()) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  });
  row.addEventListener('drop', (event) => {
    if (!isTarget()) return;
    event.preventDefault();
    const moved = draggingRow.rowState;
    // A drop may re-render the editor, so the source row can miss its dragend.
    draggingRow = null;
    moved.row.removeClass('is-dragging');
    onDrop(moved);
  });
  row.addEventListener('dragend', () => {
    row.removeClass('is-dragging');
    draggingRow = null;
  });
}

// Places the dragged row where the target was, in the row list and in the DOM.
function moveEditorRow(sectionEl, rowStates, moved, target) {
  const fromIndex = rowStates.indexOf(moved);
  const toIndex = rowStates.indexOf(target);
  if (fromIndex < 0 || toIndex < 0) return false;
  rowStates.splice(fromIndex, 1);
  rowStates.splice(toIndex, 0, moved);
  sectionEl.insertBefore(moved.row, fromIndex < toIndex ? target.row.nextSibling : target.row);
  return true;
}

// Clicks inside `el` run `onClick` without closing the Obsidian menu that holds it. A menu item's
// own element needs the capture phase, because the menu's click handler sits on that element.
function keepMenuOpen(el, onClick = null, capture = false) {
  for (const eventName of ['click', 'mousedown', 'keydown'])
    el.addEventListener(
      eventName,
      (event) => {
        if (capture) event.stopImmediatePropagation();
        else event.stopPropagation();
        if (eventName === 'click') onClick?.(event);
      },
      capture
    );
}

// "Left [switch] Right" control, as in Find/Filter, Hide/Exclude and Exclude/Include only.
function createModeSwitch(parentEl, { left, right, leftTitle, rightTitle }) {
  const leftLabel = parentEl.createSpan({
    cls: 'graphfrontier-find-mode-label',
    text: left,
    ...(leftTitle ? { attr: { title: leftTitle } } : {}),
  });
  const toggle = parentEl.createEl('button', {
    cls: 'graphfrontier-toggle-btn graphfrontier-search-mode-toggle',
    attr: { type: 'button', role: 'switch' },
  });
  const rightLabel = parentEl.createSpan({
    cls: 'graphfrontier-find-mode-label',
    text: right,
    ...(rightTitle ? { attr: { title: rightTitle } } : {}),
  });
  return {
    toggle,
    leftLabel,
    rightLabel,
    sync(rightOn) {
      toggle.toggleClass('is-on', rightOn);
      toggle.setAttribute('aria-checked', String(rightOn));
      leftLabel.toggleClass('is-active', !rightOn);
      rightLabel.toggleClass('is-active', rightOn);
    },
  };
}

export {
  createEditorRow,
  setEditorRowReady,
  bindEditorRowDrag,
  moveEditorRow,
  keepMenuOpen,
  createModeSwitch,
};
