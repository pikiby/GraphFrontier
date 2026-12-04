const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const notices = [];

class Notice {
  constructor(message) {
    notices.push(message);
  }
}

// The document an element belongs to: export reads its theme variables and builds icons in it.
const testDocument = {
  createElement: (tag) => Object.assign(element(), { tag }),
  body: { classList: { contains: (name) => name === 'theme-dark' } },
  defaultView: {
    getComputedStyle: () => ({
      getPropertyValue: (name) => ({ '--background-primary': '#101010' })[name] || '',
    }),
  },
};

function element() {
  return {
    children: [],
    events: {},
    attributes: {},
    style: {},
    ownerDocument: testDocument,
    win: { cancelAnimationFrame() {} },
    empty() {
      this.children.length = 0;
    },
    addClass() {},
    removeClass() {},
    setAttr() {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    addEventListener(name, callback) {
      this.events[name] = callback;
    },
    setText(value) {
      this.text = value;
    },
    focus() {
      this.focused = true;
    },
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
    toggleClass() {},
    createDiv(options) {
      return this.createEl('div', options);
    },
    createSpan(options) {
      return this.createEl('span', options);
    },
    createEl(tag, options = {}) {
      const child = Object.assign(element(), { tag, ...options });
      this.children.push(child);
      return child;
    },
    getContext() {
      return {};
    },
  };
}

class Plugin {
  constructor(app, manifest = { id: 'graphfrontier' }) {
    this.app = app;
    this.manifest = manifest;
  }
  registerEvent() {}
  addRibbonIcon() {}
  addCommand() {}
  registerView() {}
  addSettingTab() {}
}

class ItemView {
  constructor(leaf) {
    this.app = leaf.app;
    this.leaf = leaf;
    this.contentEl = element();
  }
  registerDomEvent(el, name, callback) {
    el.events[name] = callback;
  }
}

class Menu {
  constructor() {
    this.items = [];
  }
  addItem(build) {
    const item = {
      dom: element(),
      setTitle(value) {
        this.title = value;
        return this;
      },
      setIcon(value) {
        this.icon = value;
        return this;
      },
      setDisabled(value) {
        this.disabled = value;
        return this;
      },
      setWarning(value) {
        this.warning = value;
        return this;
      },
      setChecked(value) {
        this.checked = value;
        return this;
      },
      onClick(callback) {
        this.callback = callback;
        return this;
      },
      setSubmenu() {
        this.submenu = new Menu();
        return this.submenu;
      },
    };
    build(item);
    this.items.push(item);
    return this;
  }
  addSeparator() {
    this.items.push({ separator: true });
    return this;
  }
}

const obsidian = {
  parseLinktext(link) {
    const index = link.indexOf('#');
    return index < 0
      ? { path: link, subpath: '' }
      : { path: link.slice(0, index), subpath: link.slice(index) };
  },
  setIcon(element, icon) {
    element.icon = icon;
  },
  Platform: { isMobile: false, isDesktop: true, isDesktopApp: true },
  PluginSettingTab: class {
    constructor(app, plugin) {
      this.app = app;
      this.plugin = plugin;
      this.containerEl = element();
    }
  },
  TFile: class {},
  TFolder: class {},
  AbstractInputSuggest: class {
    constructor(app, inputEl) {
      this.app = app;
      this.inputEl = inputEl;
    }
    setValue(value) {
      this.inputEl.value = value;
    }
    open() {
      this.opened = true;
    }
    close() {
      this.opened = false;
    }
  },
  normalizePath: (value) => value.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, ''),
  Notice,
  Plugin,
  ItemView,
  Modal: class {
    constructor(app) {
      this.app = app;
      this.contentEl = element();
      this.modalEl = element();
    }
    setTitle(value) {
      this.title = value;
    }
    open() {
      this.opened = true;
      this.onOpen?.();
    }
    close() {
      this.opened = false;
      this.onClose?.();
    }
  },
  Menu,
  MarkdownRenderer: {},
};
const sourceCache = new Map();

// Load the plugin source with a local Obsidian stub, without patching Node's
// global module loader or ever connecting to an Obsidian vault.
function loadSource(name) {
  const filename = path.resolve(__dirname, '../../src', name);
  if (sourceCache.has(filename)) return sourceCache.get(filename).exports;
  const source = new Module(filename, module);
  source.filename = filename;
  source.paths = Module._nodeModulePaths(path.dirname(filename));
  sourceCache.set(filename, source);
  source.require = (request) => {
    if (request === 'obsidian') return obsidian;
    if (request.endsWith('.json')) return require(path.resolve(path.dirname(filename), request));
    if (request.startsWith('.')) {
      const resolved = require.resolve(path.resolve(path.dirname(filename), request));
      return loadSource(resolved);
    }
    return require(request);
  };
  const text = fs.readFileSync(filename, 'utf8');
  // Keep ESM dependencies in the same fixture cache and Obsidian stub as CommonJS.
  const code = /^(?:import|export) /m.test(text)
    ? require('esbuild').transformSync(text, {
        format: 'cjs',
        supported: { 'dynamic-import': false },
        sourcefile: filename,
      }).code
    : text;
  source._compile(code, filename);
  return source.exports;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function fixture(t, data = {}) {
  notices.length = 0;
  const files = new Map();
  const writes = [];
  const reads = [];
  const preferences = [];
  const timers = new Map();
  let timerId = 0;
  const oldWindow = globalThis.window;
  globalThis.window = {
    ...(oldWindow?.devicePixelRatio ? { devicePixelRatio: oldWindow.devicePixelRatio } : {}),
    setTimeout(callback) {
      timers.set(++timerId, callback);
      return timerId;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  t.after(() => {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });
  const events = {};
  const on = (name, callback) => {
    events[name] = callback;
    return callback;
  };
  const adapter = {
    async exists(name) {
      return files.has(name);
    },
    async read(name) {
      reads.push(name);
      if (!files.has(name)) throw new Error('File does not exist');
      return files.get(name);
    },
    async mkdir() {},
    async write(name, contents) {
      writes.push({ name, contents });
      files.set(name, contents);
    },
  };
  const leaves = [];
  const app = {
    vault: { adapter, configDir: '.test-config', on, getMarkdownFiles: () => [] },
    metadataCache: { resolvedLinks: {}, unresolvedLinks: {}, getFileCache: () => null, on },
    workspace: {
      layoutReady: true,
      getLeavesOfType: () => leaves,
      onLayoutReady() {},
      on,
      getActiveFile: () => null,
    },
  };
  const GraphFrontierPlugin = loadSource('main.js').default;
  const { GraphFrontierView } = loadSource('view.js');
  const plugin = new GraphFrontierPlugin(app);
  t.after(() => plugin.mcp?.stop());
  // Fixtures describe current-model data unless a test opts into legacy migration.
  const hasExplicitLegacy =
    'version' in data ||
    'render_model' in data ||
    'legacy_render_settings' in data ||
    'subgraph_coordinates' in data ||
    (data.settings &&
      typeof data.settings === 'object' &&
      ('hide_attachments' in data.settings ||
        'include_unlinked_attachments' in data.settings ||
        'excluded_attachment_extensions' in data.settings ||
        'show_code_links' in data.settings ||
        'orbit_distance_multiplier' in data.settings ||
        'label_min_zoom' in data.settings));
  if (!hasExplicitLegacy) data = { version: '0.9.8', ...data };
  plugin.data = plugin.normalizeData(data);
  plugin.loadData = async () => JSON.parse(JSON.stringify(data));
  plugin.saveData = async (next) => preferences.push(JSON.parse(JSON.stringify(next)));
  const graph = { nodes: [{ id: 'alpha.md', label: 'alpha' }], edges: [] };
  plugin.collectGraphData = () => graph;
  const view = new GraphFrontierView({ app }, plugin);
  view.render = () => {};
  view.buildSidePanel = () => {};
  for (const method of [
    'buildQuickPreviewPanel',
    'updateCanvasBackgroundColor',
    'bindEvents',
    'installResizeObserver',
    'resizeCanvas',
    'runFrame',
  ]) {
    view[method] = () => {};
  }
  view.nodes = [{ id: 'alpha.md', x: 25, y: 40, vx: 1, vy: 2, degree: 0 }];
  view.nodeById = new Map(view.nodes.map((node) => [node.id, node]));
  view.isOpen = true;
  leaves.push({ view });
  const layoutPath = (name = 'data.json') => plugin.getLayoutFileRelativePath(name);
  const putLayout = (next, name = 'data.json') => files.set(layoutPath(name), JSON.stringify(next));
  const flushTimers = () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const callback of pending) callback();
  };
  return {
    plugin,
    view,
    graph,
    app,
    adapter,
    files,
    writes,
    reads,
    preferences,
    events,
    layoutPath,
    putLayout,
    flushTimers,
  };
}

// Unbuilt sources have no export page script; tests export with a placeholder page script
// (tests/export-page.test.cjs builds the real one).
Object.assign(loadSource('viewer-source.js').default, {
  viewerScript: '/* GraphFrontier export page */',
  viewerStyles: '.graphfrontier-host{}',
  cssVariables: ['--background-primary', '--text-normal'],
  iconCandidates: ['x', 'pin'],
});

module.exports = { loadSource, notices, element, deferred, fixture, obsidian };
