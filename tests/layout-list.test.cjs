const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, loadSource, element, obsidian } = require('./helpers/obsidian.cjs');
const { LayoutList } = loadSource('layout-list.js');

function setup(t) {
  const f = fixture(t);
  if (!f.files.has(f.layoutPath())) f.putLayout(f.plugin.data);
  f.putLayout({ groups: [] }, 'next.json');
  const folder = f.plugin.getLayoutsFolderRelativePath();
  f.adapter.list = async () => ({
    files: [...f.files.keys()].filter((name) => name.startsWith(`${folder}/`)),
  });
  f.adapter.rename = async (from, to) => {
    f.files.set(to, f.files.get(from));
    f.files.delete(from);
  };
  f.adapter.remove = async (name) => f.files.delete(name);
  const el = element();
  const baseCreateEl = el.createEl.bind(el);
  el.createEl = function (tag, options) {
    const child = baseCreateEl(tag, options);
    Object.defineProperty(child, 'nextSibling', {
      configurable: true,
      get() {
        const index = el.children.indexOf(child);
        return index >= 0 ? el.children[index + 1] || null : null;
      },
    });
    return child;
  };
  el.insertBefore = function (node, before) {
    const current = el.children.indexOf(node);
    if (current >= 0) el.children.splice(current, 1);
    const index = before ? el.children.indexOf(before) : -1;
    if (index >= 0) el.children.splice(index, 0, node);
    else el.children.push(node);
    return node;
  };
  const list = new LayoutList(f.view, el);
  const rows = () => el.children.map((row) => row.children[1].children[0]);
  return { ...f, el, list, rows };
}

test('every layout is a row; clicking another one makes it active', async (t) => {
  const { list, rows, view } = setup(t);
  await list.render();
  assert.deepEqual(
    rows().map((input) => [input.value, input.readOnly, input.attributes.title]),
    [
      ['data', true, 'Active layout'],
      ['next', true, 'Click to make this layout active'],
      ['', undefined, 'Save the current graph as a new layout and make it active'],
    ]
  );
  const select = t.mock.method(view, 'selectActiveLayoutFileByName', async () => true);
  rows()[0].events.click();
  assert.equal(select.mock.callCount(), 0, 'the active layout is not reloaded');
  rows()[1].events.click();
  assert.deepEqual(select.mock.calls[0].arguments, ['next.json']);
});

test('New layout saves the current graph under a free name and keeps the name on failure', async (t) => {
  const { list, rows, plugin, adapter, files, layoutPath } = setup(t);
  await list.render();
  const input = rows().at(-1);
  input.value = 'next';
  await input.events.blur();
  assert.equal(input.value, 'next', 'an existing layout is never overwritten');
  assert.equal(plugin.getActiveLayoutFileName(), 'data.json');
  const write = t.mock.method(adapter, 'write', async () => {
    throw new Error('Disk full');
  });
  input.value = 'new layout';
  await input.events.blur();
  assert.equal(input.value, 'new layout');
  assert.equal(plugin.getActiveLayoutFileName(), 'data.json');
  write.mock.restore();
  await input.events.blur();
  assert.equal(plugin.getActiveLayoutFileName(), 'new layout.json');
  assert.equal(files.has(layoutPath('new layout.json')), true);
  assert.deepEqual(
    rows().map((row) => row.value),
    ['data', 'new layout', 'next', '']
  );
});

test('the row menu renames in place and deletes like Delete group', async (t) => {
  const { list, rows, el, plugin, files, layoutPath } = setup(t);
  await list.render();
  let menu;
  obsidian.Menu.prototype.showAtMouseEvent = function () {
    menu = this;
  };
  t.after(() => delete obsidian.Menu.prototype.showAtMouseEvent);
  const openMenu = (index) => {
    el.children[index].children.at(-1).events.click({ clientX: 0, clientY: 0 });
    return menu;
  };
  assert.deepEqual(
    openMenu(0).items.map((item) => item.title || '-'),
    ['Rename', 'Duplicate layout', '-', 'Delete layout']
  );
  menu.items[0].callback();
  const input = rows()[0];
  assert.equal(input.readOnly, false);
  input.value = 'main';
  await input.events.blur();
  assert.equal(plugin.getActiveLayoutFileName(), 'main.json', 'active layout keeps active');
  assert.equal(files.has(layoutPath('data.json')), false);
  assert.equal(files.has(layoutPath('main.json')), true);
  assert.deepEqual(
    rows().map((row) => row.value),
    ['main', 'next', '']
  );
  await openMenu(1).items.at(-1).callback();
  assert.equal(files.has(layoutPath('next.json')), false);
  assert.deepEqual(
    rows().map((row) => row.value),
    ['main', '']
  );
});

test('rows from the last listing render at once, so a panel rebuild keeps its height', async (t) => {
  const { list, rows, view } = setup(t);
  view.layoutNamesCache = ['data.json', 'next.json'];
  const rendering = list.render();
  assert.deepEqual(
    rows().map((input) => input.value),
    ['data', 'next', '']
  );
  await rendering;
  assert.deepEqual(view.layoutNamesCache, ['data.json', 'next.json']);
});

test('dragging layout rows up and down persists global order without dirtying layouts', async (t) => {
  const { list, rows, el, plugin, view, putLayout, files, layoutPath, flushTimers } = setup(t);
  putLayout({ groups: [] }, 'alpha.json');
  await list.render();
  assert.deepEqual(
    rows().map((input) => input.value),
    ['alpha', 'data', 'next', '']
  );
  assert.equal(el.children[0].draggable, true);
  assert.equal(el.children[0].children[0].attributes['data-inactive'], 'false');
  assert.equal(el.children[3].children[0].attributes['data-inactive'], 'true');

  const event = { preventDefault() {} };
  // Dragging bottom layout up to index 0.
  el.children[2].events.dragstart(event);
  el.children[0].events.drop(event);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['next', 'alpha', 'data', '']
  );
  assert.deepEqual(plugin.data.view_state.layout_order, ['next.json', 'alpha.json', 'data.json']);
  assert.equal(plugin.hasUnsavedLayoutData(), false);

  // Dragging top layout down to the last layout row keeps it above New layout.
  el.children[0].events.dragstart(event);
  el.children[2].events.drop(event);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['alpha', 'data', 'next', '']
  );
  el.children[1].events.dragstart(event);
  el.children[2].events.drop(event);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['alpha', 'next', 'data', '']
  );
  assert.deepEqual(plugin.data.view_state.layout_order, ['alpha.json', 'next.json', 'data.json']);
  assert.equal(plugin.hasUnsavedLayoutData(), false);
  assert.equal('layout_order' in view.captureLayoutSnapshot('data.json').view_state, false);

  await view.saveCurrentLayout({ silent: true });
  assert.equal('layout_order' in JSON.parse(files.get(layoutPath('data.json'))).view_state, false);
  assert.deepEqual(await plugin.listLayoutFileNames(), ['alpha.json', 'next.json', 'data.json']);

  await plugin.setActiveLayoutFile('next.json');
  assert.deepEqual(plugin.data.view_state.layout_order, ['alpha.json', 'next.json', 'data.json']);
  await plugin.bootstrapActiveLayoutData();
  assert.deepEqual(plugin.data.view_state.layout_order, ['alpha.json', 'next.json', 'data.json']);
  flushTimers();
});

test('renaming hides drag handle and keeps custom layout slot for active and inactive layouts', async (t) => {
  const { list, rows, el, plugin, putLayout, flushTimers } = setup(t);
  putLayout({ groups: [] }, 'alpha.json');
  plugin.setLayoutOrder(['next.json', 'alpha.json', 'data.json']);
  await list.render();
  assert.deepEqual(
    rows().map((input) => input.value),
    ['next', 'alpha', 'data', '']
  );

  let menu;
  obsidian.Menu.prototype.showAtMouseEvent = function () {
    menu = this;
  };
  t.after(() => delete obsidian.Menu.prototype.showAtMouseEvent);
  const openMenu = (index) => {
    el.children[index].children.at(-1).events.click({ clientX: 0, clientY: 0 });
    return menu;
  };

  // Rename inactive layout at slot 0.
  openMenu(0).items[0].callback();
  assert.equal(el.children[0].draggable, false);
  assert.equal(el.children[0].children[0].attributes['data-inactive'], 'true');
  rows()[0].value = 'zeta';
  await rows()[0].events.blur();
  assert.deepEqual(plugin.getLayoutOrder(), ['zeta.json', 'alpha.json', 'data.json']);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['zeta', 'alpha', 'data', '']
  );

  // Rename active layout at slot 2.
  openMenu(2).items[0].callback();
  rows()[2].value = 'aaa-main';
  await rows()[2].events.blur();
  assert.equal(plugin.getActiveLayoutFileName(), 'aaa-main.json');
  assert.deepEqual(plugin.getLayoutOrder(), ['zeta.json', 'alpha.json', 'aaa-main.json']);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['zeta', 'alpha', 'aaa-main', '']
  );
  flushTimers();
});

test('deleting removes layout from custom order and creating appends to the end', async (t) => {
  const { list, rows, el, plugin, putLayout, flushTimers } = setup(t);
  putLayout({ groups: [] }, 'alpha.json');
  plugin.setLayoutOrder(['next.json', 'alpha.json', 'data.json']);
  await list.render();

  let menu;
  obsidian.Menu.prototype.showAtMouseEvent = function () {
    menu = this;
  };
  t.after(() => delete obsidian.Menu.prototype.showAtMouseEvent);
  el.children[1].children.at(-1).events.click({ clientX: 0, clientY: 0 });
  await menu.items.at(-1).callback();
  assert.deepEqual(plugin.getLayoutOrder(), ['next.json', 'data.json']);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['next', 'data', '']
  );

  await list.create('a-first');
  assert.deepEqual(plugin.getLayoutOrder(), ['next.json', 'data.json', 'a-first.json']);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['next', 'data', 'a-first', '']
  );
  flushTimers();
});

test('pointer drag reorders smoothly across gaps, row pills, and edges without triggering click', async (t) => {
  const { list, rows, el, view, plugin, putLayout, flushTimers } = setup(t);
  putLayout({ groups: [] }, 'alpha.json');

  const docListeners = new Map();
  const winListeners = new Map();
  const scheduledTimeouts = [];
  const bodyClasses = new Set();
  const clearedSelections = [];
  const doc = {
    body: {
      classList: {
        add: (cls) => bodyClasses.add(cls),
        remove: (cls) => bodyClasses.delete(cls),
        contains: (cls) => bodyClasses.has(cls),
      },
    },
    addEventListener(name, fn, capture = false) {
      docListeners.set(`${name}:${capture ? 1 : 0}`, fn);
    },
    removeEventListener(name, fn, capture = false) {
      const key = `${name}:${capture ? 1 : 0}`;
      if (docListeners.get(key) === fn) docListeners.delete(key);
    },
    defaultView: {
      addEventListener: (name, fn) => winListeners.set(name, fn),
      removeEventListener: (name, fn) => {
        if (winListeners.get(name) === fn) winListeners.delete(name);
      },
      getSelection: () => ({ removeAllRanges: () => clearedSelections.push(true) }),
      setTimeout: (fn) => {
        scheduledTimeouts.push(fn);
        return scheduledTimeouts.length;
      },
    },
  };
  const flushMicroTimeouts = () => {
    while (scheduledTimeouts.length) scheduledTimeouts.shift()();
  };
  const wrapNode = (node) => {
    const classes = new Set();
    Object.defineProperty(node, 'ownerDocument', { value: doc, configurable: true });
    node.classes = classes;
    node.addClass = (cls) => classes.add(cls);
    node.removeClass = (cls) => classes.delete(cls);
    const origCreateEl = node.createEl.bind(node);
    node.createEl = function (tag, options) {
      const child = wrapNode(origCreateEl(tag, options));
      if (tag === 'button') child.closest = (sel) => (sel === 'button' ? child : null);
      return child;
    };
    return node;
  };
  const origElCreate = el.createEl.bind(el);
  el.createEl = function (tag, options) {
    const row = wrapNode(origElCreate(tag, options));
    Object.defineProperty(row, 'parentElement', { value: el, configurable: true });
    row.getBoundingClientRect = () => {
      const idx = el.children.indexOf(row);
      return { top: idx * 26, height: 22 };
    };
    return row;
  };

  await list.render();
  assert.deepEqual(
    rows().map((input) => input.value),
    ['alpha', 'data', 'next', '']
  );

  // Drag handle (::) of alpha (index 0) into the 4px gap between data (index 1) and next (index 2).
  let defaultPrevented = false;
  el.children[0].events.mousedown({
    button: 0,
    target: el.children[0].children[0],
    clientX: 4,
    clientY: 10,
    preventDefault: () => (defaultPrevented = true),
  });
  assert.equal(defaultPrevented, true);
  docListeners.get('mousemove:0')({ clientX: 4, clientY: 50 }); // 4px gap [48..52]
  assert.equal(el.children[0].classes.has('is-dragging'), true);
  assert.equal(bodyClasses.has('graphfrontier-row-dragging'), true);
  assert.equal(clearedSelections.length, 1);
  assert.equal(el.children[1].classes.has('is-drop-after'), true);

  // Native HTML5 dragstart is blocked while pointer drag is active.
  let dragStartPrevented = false;
  el.children[0].events.dragstart({ preventDefault: () => (dragStartPrevented = true) });
  assert.equal(dragStartPrevented, true);

  docListeners.get('mouseup:0')({});
  flushMicroTimeouts();
  assert.deepEqual(
    rows().map((input) => input.value),
    ['data', 'alpha', 'next', '']
  );
  assert.equal(el.children[1].classes.has('is-dragging'), false);
  assert.equal(el.children[0].classes.has('is-drop-after'), false);
  assert.equal(bodyClasses.has('graphfrontier-row-dragging'), false);

  // Drag alpha below the last row (over New layout... at y=85).
  el.children[1].events.mousedown({
    button: 0,
    target: el.children[1].children[0],
    clientX: 4,
    clientY: 36,
    preventDefault() {},
  });
  docListeners.get('mousemove:0')({ clientX: 4, clientY: 85 });
  assert.equal(el.children[2].classes.has('is-drop-after'), true);
  assert.equal(el.children[3].classes.has('is-drop-after'), false);
  docListeners.get('mouseup:0')({});
  flushMicroTimeouts();
  assert.deepEqual(
    rows().map((input) => input.value),
    ['data', 'next', 'alpha', '']
  );

  // Drag alpha from above the first row (y=-10) puts it first.
  el.children[2].events.mousedown({
    button: 0,
    target: el.children[2].children[0],
    clientX: 4,
    clientY: 62,
    preventDefault() {},
  });
  docListeners.get('mousemove:0')({ clientX: 4, clientY: -10 });
  assert.equal(el.children[0].classes.has('is-drop-before'), true);
  docListeners.get('mouseup:0')({});
  flushMicroTimeouts();
  assert.deepEqual(
    rows().map((input) => input.value),
    ['alpha', 'data', 'next', '']
  );

  // Dragging directly from a readonly layout input reorders and swallows the follow-up click.
  const select = t.mock.method(view, 'selectActiveLayoutFileByName', async () => true);
  el.children[0].events.mousedown({
    button: 0,
    target: rows()[0],
    clientX: 50,
    clientY: 10,
    preventDefault() {},
  });
  docListeners.get('mousemove:0')({ clientX: 50, clientY: 66 });
  docListeners.get('mouseup:0')({});
  let clickPrevented = false;
  let clickStopped = false;
  docListeners.get('click:1')({
    preventDefault: () => (clickPrevented = true),
    stopPropagation: () => (clickStopped = true),
  });
  flushMicroTimeouts();
  assert.equal(clickPrevented, true);
  assert.equal(clickStopped, true);
  assert.equal(select.mock.callCount(), 0);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['data', 'next', 'alpha', '']
  );

  // Pressing below threshold (<4px) does not start drag and leaves click free to switch layout.
  el.children[2].events.mousedown({
    button: 0,
    target: rows()[2],
    clientX: 50,
    clientY: 62,
    preventDefault() {},
  });
  docListeners.get('mousemove:0')({ clientX: 51, clientY: 63 });
  docListeners.get('mouseup:0')({});
  assert.equal(docListeners.has('click:1'), false);
  rows()[2].events.click();
  assert.deepEqual(select.mock.calls[0].arguments, ['alpha.json']);

  // Escape cancels drag cleanly without changing order.
  el.children[2].events.mousedown({
    button: 0,
    target: el.children[2].children[0],
    clientX: 4,
    clientY: 62,
    preventDefault() {},
  });
  docListeners.get('mousemove:0')({ clientX: 4, clientY: 5 });
  assert.equal(el.children[0].classes.has('is-drop-before'), true);
  docListeners.get('keydown:0')({ key: 'Escape', preventDefault() {} });
  flushMicroTimeouts();
  assert.equal(el.children[0].classes.has('is-drop-before'), false);
  assert.equal(bodyClasses.has('graphfrontier-row-dragging'), false);
  assert.equal(docListeners.size, 0);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['data', 'next', 'alpha', '']
  );

  // Menu button and editable rename input never start pointer drag.
  let buttonPrevented = false;
  el.children[0].events.mousedown({
    button: 0,
    target: el.children[0].children[2],
    clientX: 200,
    clientY: 10,
    preventDefault: () => (buttonPrevented = true),
  });
  assert.equal(buttonPrevented, false);
  assert.equal(docListeners.size, 0);

  rows()[0].readOnly = false;
  let renamePrevented = false;
  el.children[0].events.mousedown({
    button: 0,
    target: rows()[0],
    clientX: 50,
    clientY: 10,
    preventDefault: () => (renamePrevented = true),
  });
  assert.equal(renamePrevented, false);
  assert.equal(docListeners.size, 0);
  assert.deepEqual(plugin.getLayoutOrder(), ['data.json', 'next.json', 'alpha.json']);
  flushTimers();
});

test('LayoutList.render keeps existing DOM rows when files and active layout are unchanged', async (t) => {
  const { list, el, plugin } = setup(t);
  await list.render();
  const firstRow = el.children[0];
  await list.render();
  assert.equal(el.children[0], firstRow);
  plugin.data.active_layout_name = 'next.json';
  await list.render();
  assert.notEqual(el.children[0], firstRow);
});

test('Duplicate layout clones saved data directly below the source without changing active layout', async (t) => {
  const { list, rows, el, plugin, putLayout, files, layoutPath } = setup(t);
  putLayout(
    {
      groups: [{ id: 'g1', query: 'tag:demo', color: '#112233' }],
      settings: { node_size_scale: 0.9 },
    },
    'next.json'
  );
  plugin.markLayoutSaved();
  await list.render();
  let menu;
  obsidian.Menu.prototype.showAtMouseEvent = function () {
    menu = this;
  };
  t.after(() => delete obsidian.Menu.prototype.showAtMouseEvent);
  const openMenu = (index) => {
    el.children[index].children.at(-1).events.click({ clientX: 0, clientY: 0 });
    return menu;
  };

  const dupItem = openMenu(1).items.find((item) => item.title === 'Duplicate layout');
  assert.equal(dupItem.icon, 'copy');
  await dupItem.callback();

  assert.equal(plugin.getActiveLayoutFileName(), 'data.json');
  assert.equal(plugin.hasUnsavedLayoutData(), false);
  assert.deepEqual(
    rows().map((input) => input.value),
    ['data', 'next', 'next copy', '']
  );
  assert.equal(files.has(layoutPath('next copy.json')), true);
  const copyObj = JSON.parse(files.get(layoutPath('next copy.json')));
  assert.equal(copyObj.active_layout_name, 'next copy.json');
  assert.equal(copyObj.groups[0].query, 'tag:demo');
  assert.equal(copyObj.settings.node_size_scale, 0.9);

  // Duplicating again (or duplicating the copy itself) inserts sequentially without collisions.
  await openMenu(2)
    .items.find((item) => item.title === 'Duplicate layout')
    .callback();
  assert.deepEqual(
    rows().map((input) => input.value),
    ['data', 'next', 'next copy', 'next copy 2', '']
  );

  // Duplicating the active layout keeps it active.
  await openMenu(0)
    .items.find((item) => item.title === 'Duplicate layout')
    .callback();
  assert.equal(plugin.getActiveLayoutFileName(), 'data.json');
  assert.deepEqual(
    rows().map((input) => input.value),
    ['data', 'data copy', 'next', 'next copy', 'next copy 2', '']
  );
});
