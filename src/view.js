import { linkStylePicker } from './link-markers.js';
import {
  beginPositionAction,
  finishPositionAction,
  runPositionAction,
  replayPositionAction,
  historyFor,
} from './position-history.js';
import { ItemView, Notice, Menu, MarkdownRenderer, Modal, Scope, setIcon } from 'obsidian';
import { nodeListContains } from './node-lists.js';
import {
  createEditorRow,
  setEditorRowReady,
  bindEditorRowDrag,
  moveEditorRow,
  keepMenuOpen,
  createModeSwitch,
} from './panel-controls.js';
import { observePluginData } from './appearance-events.js';
import { resolveVaultExportPath, writeVaultExport } from './vault-export.js';
import { ExportModal } from './export-modal.js';
import { hasExportPage, captureExportSnapshot, buildExportHtml } from './export-page.js';
import { DARK_THEME, readGraphTheme, getColorInputValue } from './theme.js';
import { getNodeWorldRadius } from './render-metrics.js';
import { buildNodeContextMenu } from './node-context-menu.js';
import { NodeListsTab } from './node-lists-tab.js';
import { LayoutList } from './layout-list.js';
import {
  startGrow,
  stopGrow,
  stepGrow,
  isGrowActive,
  growVisibleNodeIds,
  startWave,
  isWaveActive,
  togglePulse,
  firePulse,
  activePulseWaves,
} from './effects.js';
import { PREFIX, normalizeDarkEnergy } from './dark-energy.js';
import { DarkEnergyModal } from './dark-energy-modal.js';
import {
  SUBGRAPH_PREFIX,
  normalizeSubgraphs,
  subgraphNodes,
  hierarchy,
  projectSubgraphs,
  projectNodeId,
  translateMembers,
  reconcileOrbitSpaces,
} from './subgraphs.js';
import { SubgraphModal } from './subgraph-modal.js';
import {
  ANNOTATION_PREFIX,
  DEFAULT_ANNOTATION,
  normalizeAnnotations,
  hitTestAnnotation,
} from './annotations.js';
import { AnnotationModal } from './annotation-modal.js';
import { canonicalLinkKey } from './custom-links.js';
import {
  NODE_VISUAL_SETTINGS,
  getNodeVisualOverride,
  getNodeVisualSetting,
  normalizeNodeShape,
  NODE_SHAPE_NAMES,
} from './node-visuals.js';
const NODE_SHAPE_VALUES = NODE_VISUAL_SETTINGS.find((spec) => spec.key === 'node_shape').values;

import {
  DEFAULT_DATA,
  SETTINGS_TABS,
  OTHER_FILE_EXTENSION_KEY,
  formatExtensionLabel,
  normalizeExtensionList,
  normalizeFileTypesRule,
  normalizeSelfLinksRule,
  normalizeLinkGroups,
  isExtensionAllowedByRule,
  GRAPHFRONTIER_VIEW_TYPE,
  NODE_MULTIPLIER_MIN,
  NODE_MULTIPLIER_MAX,
  ORBIT_DISTANCE_MIN,
  ORBIT_DISTANCE_MAX,
  DEFAULT_ORBIT_DISTANCE,
  ZOOM_STEP_FACTOR,
  MIN_ZOOM,
  MAX_ZOOM,
} from './constants.js';

import {
  captureLayoutSleep,
  restoreLayoutSleep,
  wakeOnPhysicsVisibilityChange,
  resetPhysicsVisibilityBaseline,
  copyLayoutSleepState,
  kickLayoutSearch as kickLayoutSearchPhysics,
  updateLayoutCenter as updateLayoutCenterPhysics,
  getOrbitRadiusBySpacing,
  getOrbitRadiusForAnchor,
  recomputeOrbitRadii as recomputeOrbitRadiiPhysics,
  stepCameraSmoothing as stepCameraSmoothingPhysics,
  stepSimulation as stepSimulationPhysics,
  stepDisplayMask as stepDisplayMaskPhysics,
  stepLayoutAutosave as stepLayoutAutosavePhysics,
  getLayoutAutosaveDelay,
} from './physics.js';

import {
  stepFocusSmoothing as stepFocusSmoothingRender,
  renderFrame as renderFrameRender,
  getHoverDimAlpha,
  hexToRgba,
  getNodeRadius as getNodeRadiusRender,
  getLabelZoomThreshold as getLabelZoomThresholdRender,
  getLabelFontSize as getLabelFontSizeRender,
  getGroupColorForNode as getGroupColorForNodeRender,
  nodeMatchesParsedGroup as nodeMatchesParsedGroupRender,
  lineQueryMatches,
  drawGrid as drawGridRender,
  drawEdges as drawEdgesRender,
  drawNodes as drawNodesRender,
} from './render.js';

const GOLDEN_ANGLE = 2.399963229728653;
const MIN_ORPHAN_RING_RADIUS = 220;
const MIN_ORPHAN_RING_MARGIN = 140;
const MAX_ORPHAN_RING_LINKED_RADIUS = 20000;
const ORPHAN_RING_AREA_PER_NODE = 2304;

function medianOfSorted(sorted) {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

// Every swatch that shows a node color takes that node's shape; a circle keeps it round.
function applySwatchShape(el, value) {
  if (!el?.style) return;
  const clipPath = getShapeClipPath(value);
  el.style.clipPath = clipPath;
  el.toggleClass?.('is-shaped', !!clipPath);
}

function getShapeClipPath(value) {
  const sides = normalizeNodeShape(value);
  if (sides < 3) return '';
  const start = -Math.PI / 2 + (sides % 2 ? 0 : Math.PI / sides);
  const points = [];
  for (let i = 0; i < sides; i++) {
    const angle = start + (i * 2 * Math.PI) / sides;
    points.push(
      `${(50 + 50 * Math.cos(angle)).toFixed(1)}% ${(50 + 50 * Math.sin(angle)).toFixed(1)}%`
    );
  }
  return `polygon(${points.join(', ')})`;
}

// Black or white icon, whichever reads better over a #rrggbb fill.
let settingsTabsSequence = 0;

function getContrastIconColor(hexColor) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hexColor || ''));
  if (!match) return '#ffffff';
  const channel = (offset) => {
    const value = Number.parseInt(match[1].slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  return luminance > 0.179 ? '#000000' : '#ffffff';
}

const GROUP_HIDE_MODE_HINTS = {
  hide: 'Hide: hidden groups are not drawn but keep their place and forces in physics',
  exclude: 'Exclude: hidden groups are removed from drawing and physics',
};

class GraphFrontierView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    observePluginData(plugin);
    this.subgraphScope =
      plugin.pendingSubgraphScopes?.get(leaf) || leaf.getViewState?.()?.state?.subgraph || null;

    this.canvasEl = null;
    this.ctx = null;
    this.wrapEl = null;
    this.sidePanelEl = null;

    this.viewWidth = 1;
    this.viewHeight = 1;
    this.devicePixelRatio = 1;
    this.backingScale = null;
    this._backingDpr = null;

    this.nodes = [];
    this.nodeById = new Map();
    this.nodeMetaById = new Map();
    this.edges = [];
    this.nodeSpatialIndex = null;
    this.nodeSpatialIndexVersion = 0;
    this.nodeSpatialIndexBuildVersion = -1;
    this.nodeSpatialIndexCellSize = 64;
    this.groupColorCache = {
      graphVersion: -1,
      groupsSignature: '',
      colorByNodeId: new Map(),
    };

    this.lastCursorScreen = null;
    this.hoverNodeId = null;
    this.dragNodeId = null;
    this.dragNodeOffset = { x: 0, y: 0 };
    this.panDrag = null;
    this.touchGesture = null;
    this.ignoreMouseUntilMs = 0;
    this.touchLongPressTimer = null;

    this.camera = {
      x: plugin.data.view_state.pan_x || 0,
      y: plugin.data.view_state.pan_y || 0,
      zoom: plugin.data.view_state.zoom || 1,
    };
    this.cameraTarget = {
      x: this.camera.x,
      y: this.camera.y,
      zoom: this.camera.zoom,
    };
    this.layoutCenter = { x: 0, y: 0 };
    this.dragStartScreen = null;
    this.dragMovedDistance = 0;
    this.panDragMovedDistance = 0;
    this.sidePanelOpen = !this.subgraphScope;
    this.gearMenuOpen = false;
    this.gearButtonEl = null;
    this.gearPopoverEl = null;
    this.sideControls = new Map();
    const savedSidePanelSections =
      plugin.data?.view_state?.side_panel_sections &&
      typeof plugin.data.view_state.side_panel_sections === 'object'
        ? plugin.data.view_state.side_panel_sections
        : {};
    this.sidePanelSectionState = Object.assign({}, savedSidePanelSections);
    this.groupEditorRows = [];
    this.queryRuleEditorRows = [];
    this.queryRuleSummaryEl = null;
    this.queryRuleCountsKey = '';
    this.searchMode = this.plugin.data.settings.search_mode === 'filter' ? 'filter' : 'find';
    this.searchInputValue = 'name:';
    this.searchSelectedNodeId = null;
    this.searchMatchedNodeIds = new Set();
    this.searchModeSwitch = null;
    this.searchInputEl = null;
    this.searchClearButtonEl = null;
    this.searchSuggestSuppressUntilMs = 0;
    this.layoutList = null;
    this.focusNodeId = null;
    this.focusProgress = 0;
    this.hoverFocusNodeId = null;
    this.hoverFocusProgress = 0;
    this.hoverFadeNodeId = null;
    this.hoverFadeProgress = 0;
    this.neighborsById = new Map();
    this.clickFlashNodeId = null;
    this.clickFlashUntilMs = 0;
    this.selectedNodeIds = new Set();
    this.boxSelectDrag = null;
    this.boxSelectArmed = false;
    this.dragSelectionOffsets = null;
    this.hoverAnnotationId = null;
    this.hoverAnnotationPart = null;
    this.dragAnnotationState = null;
    this.editingAnnotationId = null;
    this.floatingEditorEl = null;
    this.floatingEditorCleanup = null;
    this.floatingEditorSync = null;
    this.linkSourceNodeId = null;
    this.layoutStillFrames = 0;
    this.layoutAutosaveDirty = false;
    this.layoutEditVersion = 0;
    this.layoutPaused = false;
    this.hasSeenMetadataResolvedRefresh = !!this.plugin.metadataResolvedOnce;
    this.quickPreviewEl = null;
    this.quickPreviewTitleEl = null;
    this.quickPreviewBodyEl = null;
    this.quickPreviewNodeId = null;
    this.quickPreviewLoadToken = 0;
    this.inputSuggestMenu = null;
    this.inputSuggestInputEl = null;
    this.visibilityGraphVersion = 0;
    this.visibilitySearchVersion = 0;
    this.physicsVisibilityCache = null;
    this.ignoreHiddenGroups = false;
    this.filterVisibilityCache = {
      parsedRulesSignature: '',
      parsedBlacklistRules: [],
      parsedIncludeRuleSets: [],
      queryRuleVisibleGraphVersion: -1,
      queryRuleVisibleRulesSignature: '',
      queryRuleVisibleNodeIds: null,
      searchVisibleVersion: -1,
      searchVisibleNodeIds: null,
      finalVisibleKey: '',
      finalVisibleNodeIds: null,
    };

    this.isOpen = false;
    this.resizeObserver = null;
    this.frameHandle = null;
    this.autosaveTimer = null;
    this.runningFrame = false;
    this.physicsVisibilityDirty = true;
    this.canvasTheme = { ...DARK_THEME };
    this.canvasBackgroundColor = this.canvasTheme.background;
  }

  getViewType() {
    return GRAPHFRONTIER_VIEW_TYPE;
  }

  getScopeLeaves() {
    const leaves = this.app.workspace.getLeavesOfType(this.getViewType());
    return this.plugin.isLocalGraphFrontier
      ? leaves.filter((leaf) => leaf.view?.plugin === this.plugin)
      : leaves;
  }

  getDisplayText() {
    if (this.subgraphScope)
      return (
        this.plugin.data.subgraphs?.find((group) => group.id === this.subgraphScope.id)?.name ||
        'Subgraph (unavailable)'
      );
    return 'GraphFrontier';
  }

  getState() {
    return this.subgraphScope ? { subgraph: { ...this.subgraphScope } } : {};
  }

  async setState(state) {
    const nextScope = state?.subgraph?.id
      ? { id: state.subgraph.id, layout: state.subgraph.layout }
      : null;
    const scopeChanged = JSON.stringify(nextScope) !== JSON.stringify(this.subgraphScope);
    if (this.graphDataRef && !scopeChanged) return;
    if (this.graphDataRef === this.plugin.data) {
      this.captureGraphPositions(this.plugin.data);
      this.persistCameraState();
    }
    this.subgraphScope = nextScope;
    this.restoreLayoutViewState();
    if (nextScope && scopeChanged) {
      this.sidePanelOpen = false;
      if (this.isOpen) this.buildSidePanel();
    }
    if (this.isOpen)
      this.refreshFromVault({
        keepCamera: true,
        forceSavedPositions: true,
        skipLayoutKick: !this.subgraphScope,
      });
  }

  getIcon() {
    return 'orbit';
  }

  // View lifecycle: create canvas/UI on open and release resources on close.
  async onOpen() {
    const alreadyOpen = this.getScopeLeaves().some(
      (leaf) => leaf.view !== this && leaf.view?.isOpen
    );
    const loaded =
      !!this.subgraphScope ||
      alreadyOpen ||
      (await this.plugin.setActiveLayoutFile(this.plugin.getActiveLayoutFileName()));
    if (!loaded) new Notice('Cannot read active layout. File left unchanged.');
    this.searchMode = this.plugin.data.settings.search_mode === 'filter' ? 'filter' : 'find';
    this.sidePanelSectionState = this.plugin.getSidePanelSectionsState();
    this.restoreLayoutViewState();
    this.contentEl.empty();
    this.contentEl.addClass('graphfrontier-host');

    this.wrapEl = this.contentEl.createDiv({ cls: 'graphfrontier-wrap' });
    this.canvasEl = this.wrapEl.createEl('canvas', { cls: 'graphfrontier-canvas' });
    this.sidePanelEl = this.wrapEl.createDiv({ cls: 'graphfrontier-sidepanel' });
    this.buildQuickPreviewPanel();
    this.ctx = this.canvasEl.getContext('2d');
    this.updateCanvasBackgroundColor();

    this.buildSidePanel();
    this.bindEvents();
    this.installResizeObserver();
    this.resizeCanvas();

    // Saved coordinates seed normal settling; only duplicate roots/read failures stay paused.
    const skipLayoutKick = !this.subgraphScope && (alreadyOpen || !loaded);
    this.waitingForMetadata = !skipLayoutKick && !this.plugin.isGraphMetadataReady();
    this.refreshFromVault({
      keepCamera: this.subgraphScope
        ? !!this.plugin.data.subgraph_cameras?.[this.subgraphScope.id]
        : !!(loaded && this.plugin.data.view_state.camera_saved),
      forceSavedPositions: loaded,
      skipLayoutKick,
    });
    if (!this.subgraphScope && this.plugin.data.view_state.search_query && this.isSearchFilled()) {
      this.commitSearchSelectionFromInput(this.searchInputValue);
      if (skipLayoutKick) {
        this.layoutPaused = true;
        this.layoutAutosaveDirty = false;
      }
    }

    this.pendingLayoutSleepRestore = loaded && !alreadyOpen ? this.plugin.data : null;
    if (!this.waitingForMetadata) this.restoreSavedLayoutSleep();

    this.isOpen = true;
    this.runFrame();
  }

  async onClose() {
    this.cancelScheduledWork();
    finishPositionAction(this, this.positionDragAction);
    this.positionDragAction = null;
    stopGrow(this);
    if (this.pulseEffect) togglePulse(this);
    if (
      this.plugin.isLocalGraphFrontier ||
      this.subgraphScope ||
      this.plugin.data.subgraphs?.length
    )
      this.captureGraphPositions(this.plugin.data);
    this.isOpen = false;
    this.cancelScheduledWork();
    if (this.frameHandle) {
      this.contentEl.win.cancelAnimationFrame(this.frameHandle);
      this.frameHandle = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    this.persistCameraState();

    const autosaveEnabled = !!this.plugin.data.settings.layout_autosave;
    if (autosaveEnabled) {
      if (!(await this.autosaveBeforeLeavingLayout())) {
        new Notice('Failed to save layout on close. Changes are still unsaved.');
      }
    } else if (
      !autosaveEnabled &&
      !this.plugin.isLocalGraphFrontier &&
      !this.subgraphScope &&
      !this.getScopeLeaves().some((leaf) => leaf.view !== this && leaf.view?.isOpen)
    ) {
      // Groups, rules, and display settings can change without a physics kick.
      await this.loadSavedLayout({ silent: true });
    }

    this.contentEl.removeClass('graphfrontier-host');
    this.clearTouchLongPressTimer();
    this.closeInputSuggestMenu();
    this.closeQuickPreview();
    this.closeFloatingEditor();
    this.closeGearMenu();
    this.gearPopoverEl?.remove?.();
    this.gearPopoverEl = null;
    this.gearButtonEl = null;
    this.plugin.schedulePersist(250, { layout: false });
  }

  closeGearMenu() {
    this.gearMenuOpen = false;
    if (this.gearPopoverEl) this.gearPopoverEl.hidden = true;
    if (this.gearButtonEl) {
      this.gearButtonEl.toggleClass('is-active', false);
      this.gearButtonEl.setAttribute('aria-expanded', 'false');
    }
  }

  bindEvents() {
    this.registerDomEvent(this.contentEl.ownerDocument, 'visibilitychange', () => {
      if (this.contentEl.ownerDocument.visibilityState === 'hidden') {
        if (this.frameHandle != null) this.contentEl.win.cancelAnimationFrame(this.frameHandle);
        this.frameHandle = null;
        this.scheduleLayoutAutosave();
      } else {
        this.resizeCanvas();
        this.requestFrame();
      }
    });
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.requestFrame()));
    // View scopes run before the app scope; null key also matches non-Latin layouts.
    if (Scope) {
      this.scope = new Scope(this.app.scope);
      for (const modifier of ['Ctrl', 'Meta']) {
        this.scope.register([modifier], null, (event) => {
          if (this.onPositionHistoryKeyDown(event) === false) return false;
          return this.onSelectedNodeCopyKeyDown(event);
        });
        this.scope.register([modifier, 'Shift'], null, (event) =>
          this.onPositionHistoryKeyDown(event)
        );
      }
    }
    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        this.updateCanvasBackgroundColor();
        this.render();
      })
    );
    this.registerDomEvent(this.canvasEl, 'mousemove', (event) => this.onMouseMove(event));
    this.registerDomEvent(this.canvasEl, 'mousedown', (event) => this.onMouseDown(event));
    this.registerDomEvent(this.canvasEl, 'mouseup', (event) => this.onMouseUp(event));
    this.registerDomEvent(this.canvasEl, 'mouseleave', () => {
      const hadHoverAnn = !!this.hoverAnnotationId;
      this.hoverNodeId = null;
      this.hoverAnnotationId = null;
      this.hoverAnnotationPart = null;
      this.canvasEl?.removeClass(
        'is-annotation-hover',
        'is-annotation-resize',
        'is-annotation-resize-ew',
        'is-annotation-resize-ns'
      );
      if (hadHoverAnn) this.requestFrame();
      this.onMouseUp();
    });
    this.registerDomEvent(this.contentEl.ownerDocument, 'keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (this.linkSourceNodeId) {
        this.linkSourceNodeId = null;
        this.canvasEl?.removeClass('is-wave-armed');
        this.render();
      } else if (this.floatingEditorEl && !this.inputSuggestMenu) {
        this.closeFloatingEditor();
      }
    });
    this.registerDomEvent(this.canvasEl, 'touchstart', (event) => this.onTouchStart(event), {
      passive: false,
    });
    this.registerDomEvent(this.canvasEl, 'touchmove', (event) => this.onTouchMove(event), {
      passive: false,
    });
    this.registerDomEvent(this.canvasEl, 'touchend', (event) => this.onTouchEnd(event), {
      passive: false,
    });
    this.registerDomEvent(this.canvasEl, 'touchcancel', (event) => this.onTouchEnd(event), {
      passive: false,
    });
    this.registerDomEvent(this.canvasEl, 'wheel', (event) => this.onWheel(event), {
      passive: false,
    });
    this.registerDomEvent(this.canvasEl, 'contextmenu', (event) => this.onContextMenu(event));
    this.registerDomEvent(this.contentEl.ownerDocument, 'mousedown', (event) => {
      const eventTarget = event.target;
      if (
        this.gearMenuOpen &&
        this.gearPopoverEl &&
        !this.gearPopoverEl.contains?.(eventTarget) &&
        this.gearButtonEl !== eventTarget &&
        !this.gearButtonEl?.contains?.(eventTarget)
      ) {
        this.closeGearMenu();
      }
      if (
        this.floatingEditorEl &&
        !this.floatingEditorEl.contains?.(eventTarget) &&
        !this.inputSuggestMenu?.menuEl?.contains?.(eventTarget)
      ) {
        this.closeFloatingEditor();
      }
      if (!this.quickPreviewEl || !this.quickPreviewEl.classList.contains('is-open')) return;
      if (eventTarget && this.quickPreviewEl.contains(eventTarget)) return;
      this.closeQuickPreview();
    });
    const visualViewport = this.contentEl.win ? this.contentEl.win.visualViewport : null;
    if (visualViewport) {
      this.registerDomEvent(visualViewport, 'resize', () => this.handleViewportResize());
      this.registerDomEvent(visualViewport, 'scroll', () => this.handleViewportResize());
    }
  }

  buildQuickPreviewPanel() {
    if (!this.wrapEl) return;
    this.quickPreviewEl = this.wrapEl.createDiv({ cls: 'graphfrontier-preview' });
    const header = this.quickPreviewEl.createDiv({ cls: 'graphfrontier-preview-header' });
    this.quickPreviewTitleEl = header.createDiv({
      cls: 'graphfrontier-preview-title',
      text: 'Preview',
    });
    const closeButton = header.createEl('button', {
      cls: 'graphfrontier-preview-close',
      text: 'x',
    });
    this.quickPreviewBodyEl = this.quickPreviewEl.createDiv({ cls: 'graphfrontier-preview-body' });
    this.registerDomEvent(closeButton, 'click', () => this.closeQuickPreview());
  }

  // Right side panel assembly: toggles, sliders, and layout action buttons.
  buildSidePanel() {
    if (!this.sidePanelEl) return;
    this.closeInputSuggestMenu();
    this.gearPopoverEl?.remove?.();
    this.gearPopoverEl = null;
    this.gearButtonEl = null;
    // The panel itself scrolls; a rebuild keeps the reader where they were.
    const scrollTop = this.sidePanelEl.scrollTop || 0;
    this.sidePanelEl.empty();
    this.sideControls.clear();
    this.settingsTabs = null;
    this.searchModeSwitch = null;
    this.searchInputEl = null;
    this.searchClearButtonEl = null;
    this.layoutList = null;
    this.syncOtherFilesDetails = null;
    // An exported page without its settings menu shows only the graph.
    const exportPage = this.plugin.exportPage;
    this.sidePanelEl.toggleClass('is-export-hidden', !!exportPage && !exportPage.settings);
    if (exportPage && !exportPage.settings) return;
    this.sidePanelEl.toggleClass('is-open', this.sidePanelOpen);

    const header = this.sidePanelEl.createDiv({ cls: 'graphfrontier-sidepanel-header' });
    header.createSpan({ text: 'Graph settings', cls: 'graphfrontier-sidepanel-title' });
    // Undo and Redo stay in the header, so they are reachable with the panel hidden too.
    const headerActions = header.createDiv({ cls: 'graphfrontier-sidepanel-header-actions' });
    this.historyButtons = ['undo', 'redo'].map((kind) => {
      const button = headerActions.createEl('button', { cls: 'graphfrontier-history-button' });
      setIcon(button, kind === 'undo' ? 'undo-2' : 'redo-2');
      this.registerDomEvent(button, 'click', () => this.replayHistory(kind === 'redo'));
      return button;
    });
    this.syncHistoryButtons();
    const toggleBtn = headerActions.createEl('button', {
      text: this.sidePanelOpen ? 'Hide' : 'Show',
      cls: 'graphfrontier-sidepanel-toggle',
    });
    this.registerDomEvent(toggleBtn, 'click', () => {
      this.sidePanelOpen = !this.sidePanelOpen;
      this.buildSidePanel();
    });

    this.gearButtonEl = headerActions.createEl('button', {
      cls: 'graphfrontier-history-button graphfrontier-gear-button',
      type: 'button',
    });
    this.gearButtonEl.setAttribute('aria-label', 'Preferences');
    this.gearButtonEl.setAttribute('title', 'Preferences');
    this.gearButtonEl.setAttribute('aria-expanded', String(!!this.gearMenuOpen));
    this.gearButtonEl.toggleClass('is-active', !!this.gearMenuOpen);
    setIcon(this.gearButtonEl, 'settings');

    const gearHost = this.wrapEl || header;
    const gearPopover = gearHost.createDiv({
      cls: 'graphfrontier-sidepanel graphfrontier-gear-popover is-open',
    });
    gearPopover.hidden = !this.gearMenuOpen;
    this.gearPopoverEl = gearPopover;

    const selectionGroup = this.createSidePanelGroup(gearPopover);
    selectionGroup.createDiv({ text: 'Selection', cls: 'graphfrontier-groups-title' });
    this.addSideModifierSelect(selectionGroup, 'Box select', 'selection_box_modifier', {
      hint: 'Modifier key for box selection drag on empty space',
    });
    this.addSideModifierSelect(selectionGroup, 'Add/remove selected', 'selection_toggle_modifier', {
      hint: 'Modifier key for toggling single-node selection on click',
    });
    this.addSideModifierSelect(selectionGroup, 'Add to search', 'quick_pick_modifier', {
      hint: 'Modifier key + node click adds its name to search. None disables this action. Selection takes priority; this action takes priority over quick preview.',
    });

    if (!exportPage && this.plugin.mcp?.desktop) {
      const mcpGroup = this.createSidePanelGroup(gearPopover);
      mcpGroup.createDiv({ text: 'MCP', cls: 'graphfrontier-groups-title' });
      this.plugin.mcp.renderToggle(mcpGroup);
    }

    this.registerDomEvent(this.gearButtonEl, 'click', (event) => {
      event.stopPropagation?.();
      this.gearMenuOpen = !this.gearMenuOpen;
      if (this.gearPopoverEl) this.gearPopoverEl.hidden = !this.gearMenuOpen;
      this.gearButtonEl?.toggleClass('is-active', this.gearMenuOpen);
      this.gearButtonEl?.setAttribute('aria-expanded', String(this.gearMenuOpen));
    });

    const body = this.sidePanelEl.createDiv({ cls: 'graphfrontier-sidepanel-body' });
    if (!this.sidePanelOpen) return;

    const searchSection = this.createSidePanelSection(body, {
      id: 'search',
      title: 'Search',
      openByDefault: true,
    });
    this.buildFindSection(searchSection);

    const settingsSection = this.createSidePanelSection(body, {
      id: 'settings',
      title: 'Settings',
      openByDefault: true,
    });
    const tabList = settingsSection.createDiv({ cls: 'graphfrontier-settings-tabs' });
    tabList.setAttribute('role', 'tablist');
    tabList.setAttribute('aria-label', 'Settings');
    this.settingsTabs = new Map();
    const prefix = `graphfrontier-settings-${++settingsTabsSequence}`;
    for (const id of SETTINGS_TABS) {
      const label = id[0].toUpperCase() + id.slice(1);
      const button = tabList.createEl('button', {
        cls: 'graphfrontier-settings-tab',
        text: label,
        type: 'button',
      });
      button.id = `${prefix}-${id}`;
      // An exported page without physics has no physics settings to offer.
      if (id === 'physics' && exportPage && !exportPage.physics) button.hidden = true;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', `${button.id}-panel`);
      const panel = settingsSection.createDiv({ cls: 'graphfrontier-settings-panel' });
      panel.id = `${button.id}-panel`;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', button.id);
      this.settingsTabs.set(id, { button, panel });
      this.registerDomEvent(button, 'click', () => this.selectSettingsTab(id));
      this.registerDomEvent(button, 'keydown', (event) => {
        const index = SETTINGS_TABS.indexOf(id);
        let next;
        if (event.key === 'ArrowRight') next = SETTINGS_TABS[(index + 1) % SETTINGS_TABS.length];
        else if (event.key === 'ArrowLeft')
          next = SETTINGS_TABS[(index + SETTINGS_TABS.length - 1) % SETTINGS_TABS.length];
        else if (event.key === 'Home') next = SETTINGS_TABS[0];
        else if (event.key === 'End') next = SETTINGS_TABS.at(-1);
        else return;
        event.preventDefault();
        event.stopPropagation();
        this.selectSettingsTab(next, true);
      });
    }
    this.syncSettingsTabs();

    const displaySection = this.settingsTabs.get('display').panel;
    // Display rows are grouped without titles: general, nodes, text, edges, grid.
    const generalGroup = this.createSidePanelGroup(displaySection);
    this.addSideToggle(generalGroup, 'Dim low-degree nodes', 'dim_low_degree_nodes', 'render', {
      hint: 'Slightly dim nodes with zero or one link; highlighted nodes stay fully visible',
    });
    this.addSideSlider(generalGroup, 'Hover dimming', 'hover_dim_strength', 0, 100, 1, 'render', {
      hint: 'How strongly non-focused nodes/links are dimmed',
    });
    this.addSideOptionalColorControl(generalGroup, {
      key: 'hover_highlight_color',
      label: 'Hover color',
      hint: 'Color of highlighted links and the hover ring; theme colors until picked',
      fallback: () => this.canvasTheme?.selection,
      defaultColor: DARK_THEME.selection,
    });

    const nodeGroup = this.createSidePanelGroup(displaySection);
    const colorRow = nodeGroup.createDiv({ cls: 'graphfrontier-sidepanel-row' });
    colorRow.createSpan({ text: 'Node color', cls: 'graphfrontier-sidepanel-label' });
    const colorInput = colorRow.createEl('input', { type: 'color' });
    colorInput.setAttribute('aria-label', 'Node color');
    colorInput.value = this.plugin.getSettings().node_color;
    colorInput.addClass('graphfrontier-group-color-input');
    this.sideControls.set('node_color', { type: 'color', input: colorInput });
    this.registerDomEvent(colorInput, 'input', () => {
      this.plugin.data.settings.node_color = colorInput.value;
      this.plugin.persistNodeVisualSettings();
    });
    this.addSideSlider(nodeGroup, 'Node size', 'node_size_scale', 0.1, 2, 0.005, 'render', {
      hint: 'Visual node radius scale; on screen nodes follow the square root of zoom',
    });
    this.addSideSlider(nodeGroup, 'Shape', 'node_shape', 1, 8, 1, 'render', {
      hint: 'Node shape: 1 is a circle, 3-8 a polygon with that many sides. Groups and nodes can override it',
      values: NODE_SHAPE_VALUES,
      format: (value) => NODE_SHAPE_NAMES[normalizeNodeShape(value)],
      onChange: () => this.refreshShapeSwatches(),
    });
    this.addSideSlider(nodeGroup, 'Node border', 'node_border_width', 0, 2, 0.1, 'render', {
      hint: 'Auto-contrast outline thickness around nodes (0 disables)',
    });

    const textGroup = this.createSidePanelGroup(displaySection);
    this.addSideSlider(textGroup, 'Text zoom', 'label_zoom_steps', 1, 40, 1, 'render', {
      hint: 'How far labels stay visible when zooming out',
    });
    this.addSideSlider(textGroup, 'Text size', 'label_font_size', 5, 20, 1, 'render', {
      hint: 'Base font size for node labels',
    });

    const edgeGroup = this.createSidePanelGroup(displaySection);
    this.addSideEdgeColorControl(edgeGroup);
    this.addSideSlider(edgeGroup, 'Link opacity', 'edge_opacity', 0, 1, 0.01, 'render', {
      hint: 'Opacity of all links, including painted and highlighted ones',
    });
    this.addSideSlider(edgeGroup, 'Link width', 'edge_width_scale', 0.1, 5, 0.01, 'render', {
      hint: 'Link thickness in physical screen pixels, independent of zoom',
    });
    const addStyle = (parent, key) => {
      const spec = NODE_VISUAL_SETTINGS.find((s) => s.key === key);
      const row = parent.createDiv({ cls: 'graphfrontier-style-row' });
      row.createSpan({ cls: 'graphfrontier-sidepanel-label', text: spec.label });
      const sync = linkStylePicker(row, spec, (value) => {
        this.plugin.data.settings[key] = value;
        this.plugin.schedulePersist();
        sync(value);
        this.applyRefreshMode('render');
      });
      this.sideControls.set(key, { type: 'style-picker', sync });
      sync(this.plugin.getSettings()[key]);
    };
    addStyle(edgeGroup, 'edge_pattern');
    this.addSideToggle(edgeGroup, 'Show arrows', 'show_arrows', 'render', {
      onChange: () => this.syncSidePanelControls(),
    });
    this.arrowControlsEl = edgeGroup.createDiv();
    addStyle(this.arrowControlsEl, 'arrow_shape');
    this.addSideSlider(this.arrowControlsEl, 'Arrow size', 'arrow_size', 0.5, 3, 0.1, 'render');
    this.addSideToggle(this.arrowControlsEl, 'Scale arrows with nodes', 'arrow_zoom', 'render', {
      hint: 'When off, arrows keep the same size on screen as you zoom.',
    });
    this.reverseArrowsRowEl = this.addSideToggle(
      edgeGroup,
      'Reverse arrows',
      'reverse_arrows',
      'render'
    );
    this.reverseArrowsRowEl.style.display = this.plugin.getSettings().show_arrows ? '' : 'none';

    const backgroundGroup = this.createSidePanelGroup(displaySection);
    this.addSideToggle(backgroundGroup, 'Custom background', 'custom_background', 'render', {
      onChange: () => this.syncSidePanelControls(),
    });
    this.backgroundColorRowEl = this.addSideOptionalColorControl(backgroundGroup, {
      key: 'background_color',
      label: 'Background color',
      fallback: () => this.canvasTheme?.background,
      defaultColor: '#111418',
    });
    this.backgroundColorRowEl.style.display = this.plugin.getSettings().custom_background
      ? ''
      : 'none';

    const gridGroup = this.createSidePanelGroup(displaySection);
    this.addSideToggle(gridGroup, 'Show grid', 'show_grid', 'render', {
      hint: 'Show or hide background grid in graph area',
    });
    this.addSideSlider(gridGroup, 'Grid step', 'grid_step', 5, 50, 5, 'render', {
      hint: 'Grid cell size in world coordinates',
    });
    this.addSideOptionalColorControl(gridGroup, {
      key: 'grid_color',
      label: 'Grid color',
      fallback: () => this.canvasTheme?.grid,
      defaultColor: '#9ea4af',
    });
    this.addSideSlider(gridGroup, 'Grid opacity', 'grid_opacity', 0, 1, 0.01, 'render', {
      fallbackValue: () => this.canvasTheme.gridOpacity,
    });
    this.addSideSlider(gridGroup, 'Grid thickness', 'grid_line_width', 0.1, 2, 0.1, 'render', {
      hint: 'Grid line thickness in CSS pixels, independent of zoom',
    });

    const physicsSection = this.settingsTabs.get('physics').panel;
    this.addSideSlider(physicsSection, 'Link strength', 'base_link_strength', 1, 100, 1, 'render', {
      hint: 'Spring force for graph links',
    });
    this.addSideSlider(physicsSection, 'Link distance', 'link_distance', 1, 50, 1, 'render', {
      hint: 'Target distance for all graph links',
    });
    this.addSideSlider(physicsSection, 'Repel strength', 'repel_strength', 3, 200, 1, 'render', {
      hint: 'Repulsion force between nodes',
    });
    this.addSideSlider(physicsSection, 'Repel radius', 'repel_radius', 20, 1000, 5, 'render', {
      hint: 'Repulsion cutoff radius for node-to-node interactions',
    });
    this.addSideSlider(physicsSection, 'Center strength', 'center_strength', 1, 100, 1, 'render', {
      hint: 'How strongly free nodes are attracted to layout center',
    });
    this.addSideSlider(
      physicsSection,
      'Physics speed',
      'physics_steps_per_frame',
      1,
      5,
      1,
      'render',
      {
        hint: 'Simulation speed: higher values settle the graph faster. HTML exports use the same value',
      }
    );

    // Effects animate how the graph is shown; they never move nodes or change the layout.
    const effectsSection = this.createSidePanelSection(physicsSection, {
      id: 'effects',
      title: 'Effects',
      openByDefault: true,
    });
    effectsSection.addClass('graphfrontier-subgroup-section');
    // Grow and Wave stay always expanded inside the collapsible Effects section.
    const effectGroup = (title) => {
      const group = this.createSidePanelGroup(effectsSection);
      group.createDiv({ text: title, cls: 'graphfrontier-groups-title' });
      return group;
    };
    const growGroup = effectGroup('Grow');
    this.addSideSlider(growGroup, 'Grow duration', 'grow_duration', 1, 60, 1, 'render', {
      hint: 'Seconds Grow takes to give birth to every node',
    });
    this.growButtonEl = growGroup
      .createDiv({ cls: 'graphfrontier-sidepanel-actions-row' })
      .createEl('button', { cls: 'graphfrontier-sidepanel-save', text: 'Grow' });
    this.registerDomEvent(this.growButtonEl, 'click', () =>
      isGrowActive(this) ? stopGrow(this) : startGrow(this)
    );
    this.syncGrowButton();

    const waveGroup = effectGroup('Wave');
    this.addSideSlider(waveGroup, 'Wave depth', 'wave_depth', 1, 10, 1, 'render', {
      hint: 'How many link steps the wave spreads from the clicked node',
    });
    this.addSideSlider(waveGroup, 'Wave speed', 'wave_speed', 1, 10, 1, 'render', {
      hint: 'How fast the light runs from node to node',
    });
    this.addSideSlider(waveGroup, 'Wave brightness', 'wave_brightness', 10, 100, 5, 'render', {
      hint: 'Brightness of the running light and the rings, in percent',
    });
    this.addSideSlider(waveGroup, 'Wave ring size', 'wave_ring_size', 5, 80, 1, 'render', {
      hint: 'How far each ring widens around a reached node, in pixels',
    });
    const waveRow = waveGroup.createDiv({ cls: 'graphfrontier-sidepanel-actions-row' });
    this.waveButtonEl = waveRow.createEl('button', { cls: 'graphfrontier-sidepanel-save' });
    this.waveHintEl = waveRow.createSpan({
      cls: 'graphfrontier-sidepanel-label',
      text: 'Click the graph to start the wave',
    });
    this.registerDomEvent(this.waveButtonEl, 'click', () => this.setWaveArmed(!this.waveArmed));
    this.setWaveArmed(!!this.waveArmed);

    const groupsSection = this.settingsTabs.get('groups').panel;
    // Groups and Filters are collapsible subgroups of the Groups tab.
    const groupListSection = this.createSidePanelSection(groupsSection, {
      id: 'groups',
      title: 'Groups',
      openByDefault: true,
    });
    groupListSection.addClass('graphfrontier-subgroup-section');
    this.buildGroupEditorSection(groupListSection);

    // Filters: always-active Exclude (blacklist) and Include only (whitelist) query rules.
    const filtersSection = this.createSidePanelSection(groupsSection, {
      id: 'filters',
      title: 'Filters',
      openByDefault: true,
    });
    filtersSection.addClass('graphfrontier-subgroup-section');
    this.buildQueryRuleEditorSection(this.createSidePanelGroup(filtersSection));

    const filesSection = this.settingsTabs.get('files').panel;
    this.buildFileFilterControls(filesSection);

    const customListsSection = this.createSidePanelSection(filesSection, {
      id: 'lists',
      title: 'Custom lists',
      openByDefault: true,
    });
    customListsSection.addClass('graphfrontier-subgroup-section');
    this.nodeListsTab = new NodeListsTab(this, customListsSection.createDiv());
    this.nodeListsTab.render();
    // An exported page has the layout list with Layouts, and Save layout and Autosave with Saves.
    const pageLayouts = !exportPage || exportPage.layouts;
    const pageSaves = !exportPage || exportPage.saves;
    if (pageLayouts || pageSaves) {
      const layoutSection = this.createSidePanelSection(body, {
        id: 'layout',
        title: 'Layout',
        openByDefault: true,
      });
      if (!this.plugin.isLocalGraphFrontier && pageLayouts) this.buildLayoutList(layoutSection);
      if (pageSaves) this.addSideSaveLayoutButton(layoutSection);
    }
    this.syncSidePanelControls();
    this.sidePanelEl.scrollTop = scrollTop;
  }

  // Unified file & cross-link controls: all formats (including .md) share one pipeline.
  buildFileFilterControls(parentEl) {
    const filesSubSection = this.createSidePanelSection(parentEl, {
      id: 'files',
      title: 'Files',
      openByDefault: true,
    });
    filesSubSection.addClass('graphfrontier-subgroup-section');
    const filesGroup = this.createSidePanelGroup(filesSubSection);
    this.addSideToggle(filesGroup, 'Show orphans', 'hide_orphans', 'data', {
      inverted: true,
      hint: 'Show files without active links',
      onChange: () => this.syncSidePanelControls(),
    });
    this.orphanRepelControlsEl = filesGroup.createDiv();
    this.addSideToggle(
      this.orphanRepelControlsEl,
      'Keep orphans outside',
      'orphan_contour',
      'render',
      {
        hint: 'Enclose linked nodes in a smooth ellipse so orphans stay outside the main graph',
        onChange: () => this.kickLayoutSearch(),
      }
    );
    this.addSideSlider(
      this.orphanRepelControlsEl,
      'Push orphans',
      'orphan_push',
      0,
      20,
      0.1,
      'render',
      {
        hint: 'How strongly linked nodes or their outer contour push orphan nodes away',
      }
    );
    this.addSideSlider(
      this.orphanRepelControlsEl,
      'Orphan pushback',
      'orphan_pushback',
      0,
      1,
      0.001,
      'render',
      {
        hint: 'How strongly orphan nodes push back on linked nodes',
      }
    );
    this.syncOrphanRepelControlsVisibility();
    this.addSideToggle(filesGroup, 'Existing files only', 'existing_files_only', 'data', {
      hint: 'Show only files that currently exist in vault',
    });
    this.addSideToggle(filesGroup, 'Show only groups', 'show_only_groups', 'render', {
      hint: 'Hide files that match no group; has no effect while there are no groups',
      onChange: () => this.plugin.markQueryRulesDirty(),
    });
    const fileTypeControl = this.buildFileTypesControl(filesGroup);
    const selfLinksControl = this.buildSelfLinksControl(filesGroup);
    const statusHost = selfLinksControl?.headerRow || filesSubSection;
    const statusEl = statusHost.createEl('span', {
      cls: 'graphfrontier-code-links-status',
      attr: { 'aria-live': 'polite' },
    });
    statusEl.hidden = true;
    statusEl.createEl('span', {
      cls: 'graphfrontier-inline-spinner',
      attr: { 'aria-hidden': 'true' },
    });
    const progressEl = statusEl.createEl('span', { cls: 'graphfrontier-code-links-progress' });
    this.syncCodeLinkStatus = () => {
      const prog = this.plugin.codeLinksProgress;
      if (prog?.active) {
        statusEl.hidden = false;
        progressEl.setText(prog.phase === 'reading' ? `${prog.done}/${prog.total}` : '…');
      } else {
        statusEl.hidden = true;
        progressEl.setText('');
      }
    };

    const crossLinksSection = this.createSidePanelSection(parentEl, {
      id: 'cross-type-link-groups',
      title: 'Cross-type link groups',
      openByDefault: true,
    });
    crossLinksSection.addClass('graphfrontier-subgroup-section');
    const crossLinksGroup = this.createSidePanelGroup(crossLinksSection);
    const linkGroupsEditor = this.buildLinkGroupsControl(crossLinksGroup);

    this.syncCodeLinkControls = (refresh = true) => {
      if (refresh) {
        fileTypeControl?.refreshSummary?.();
        selfLinksControl?.refresh?.();
        linkGroupsEditor?.refreshAll?.();
      }
    };
    this.syncCodeLinkStatus?.();
  }

  syncSettingsTabs() {
    const selected = this.plugin.getSettingsTab();
    for (const [id, { button, panel }] of this.settingsTabs || []) {
      const active = id === selected;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      panel.hidden = !active;
    }
  }

  selectSettingsTab(id, focus = false) {
    if (!SETTINGS_TABS.includes(id)) return;
    this.closeInputSuggestMenu();
    const changed = this.plugin.getSettingsTab() !== id;
    this.plugin.data.view_state.settings_tab = id;
    for (const view of new Set([this, ...this.getScopeLeaves().map((leaf) => leaf.view)])) {
      if (view?.plugin === this.plugin) view.syncSettingsTabs?.();
    }
    if (focus) this.settingsTabs?.get(id)?.button.focus();
    if (changed) this.plugin.schedulePersist(250, { layout: false });
  }

  createSidePanelSection(parentEl, options = {}) {
    const sectionId = String(options.id || '')
      .trim()
      .toLowerCase();
    const titleText = String(options.title || '').trim() || 'Section';
    const openByDefault = options.openByDefault !== false;
    const hasSavedState = sectionId
      ? Object.prototype.hasOwnProperty.call(this.sidePanelSectionState, sectionId)
      : false;
    let isOpen = hasSavedState ? !!this.sidePanelSectionState[sectionId] : openByDefault;

    const section = parentEl.createDiv({ cls: 'graphfrontier-sidepanel-section' });
    const toggleBtn = section.createEl('button', {
      cls: 'graphfrontier-sidepanel-section-toggle',
      text: titleText,
      attr: {
        type: 'button',
        'aria-label': `Toggle ${titleText}`,
      },
    });
    const content = section.createDiv({ cls: 'graphfrontier-sidepanel-section-content' });

    const applyOpenState = (nextOpen, persist = true) => {
      isOpen = !!nextOpen;
      section.toggleClass('is-open', isOpen);
      toggleBtn.toggleClass('is-open', isOpen);
      toggleBtn.setAttr('aria-expanded', isOpen ? 'true' : 'false');
      if (!sectionId) return;
      const previousState = this.sidePanelSectionState[sectionId];
      this.sidePanelSectionState[sectionId] = isOpen;
      if (!persist) return;
      if (previousState === isOpen) return;
      if (!this.plugin.data.view_state || typeof this.plugin.data.view_state !== 'object') {
        this.plugin.data.view_state = Object.assign({}, DEFAULT_DATA.view_state);
      }
      this.plugin.data.view_state.side_panel_sections = Object.assign(
        {},
        this.sidePanelSectionState
      );
      this.plugin.schedulePersist(250, { layout: false });
    };

    applyOpenState(isOpen, false);
    this.registerDomEvent(toggleBtn, 'click', (event) => {
      event.preventDefault();
      applyOpenState(!isOpen, true);
    });

    return content;
  }

  buildMultiSelectFilterControl(parentEl, config) {
    let headerRow = null;
    if (!config.noHeader) {
      headerRow = parentEl.createDiv({ cls: 'graphfrontier-file-types-header' });
      headerRow.createEl('span', {
        text: config.headerText,
        cls: 'graphfrontier-sidepanel-label',
      });
    }
    const row = config.editorRow
      ? config.editorRow.row
      : config.rowEl || parentEl.createDiv({ cls: 'graphfrontier-find-row' });
    const wrap = config.editorRow
      ? config.editorRow.inputWrap
      : row.createDiv({
          cls: 'graphfrontier-search-input-wrap graphfrontier-input-anchor graphfrontier-file-types-search',
        });
    const input = config.editorRow
      ? config.editorRow.queryInput
      : wrap.createEl('input', {
          cls: 'graphfrontier-find-input',
          type: 'text',
        });
    input.placeholder = config.placeholder || '';
    input.setAttr('aria-label', config.ariaLabel || config.headerText || config.placeholder || '');
    input.setAttr('aria-expanded', 'false');
    input.setAttr('aria-haspopup', 'listbox');
    const clear = wrap.createEl('button', {
      cls: 'graphfrontier-search-inline-clear',
      text: 'x',
      attr: { type: 'button', 'aria-label': config.clearLabel },
    });
    let inventory = config.getInventory();
    let query = '';
    let editing = false;
    let showingSummary = false;
    const syncClear = () => {
      clear.toggleClass('is-visible', editing && query.length > 0);
      clear.disabled = !editing || !query;
    };
    const showSummary = (closed = true) => {
      const wasEditing = editing;
      if (!closed) {
        syncClear();
        input.setAttr('aria-expanded', 'true');
        return;
      }
      editing = false;
      query = '';
      showingSummary = true;
      const exclusions = config.getExcludedSet(inventory);
      const selected = inventory.filter((entry) => !exclusions.has(entry.key));
      const excludedEntries = inventory.filter((entry) => exclusions.has(entry.key));
      let summaryText;
      if (!config.explicitSummary && inventory.length && selected.length === inventory.length) {
        summaryText = config.allText;
      } else if (
        !config.explicitSummary &&
        inventory.length > 4 &&
        selected.length > 3 &&
        excludedEntries.length >= 1 &&
        excludedEntries.length <= 2
      ) {
        summaryText = `All except ${excludedEntries.map((entry) => entry.title).join(', ')}`;
      } else if (selected.length) {
        summaryText =
          selected
            .slice(0, 3)
            .map((entry) => entry.title)
            .join(', ') + (selected.length > 3 ? ' +' + (selected.length - 3) : '');
      } else {
        summaryText = config.noneText;
      }
      input.value = summaryText;
      input.setAttr('title', summaryText || config.placeholder || '');
      input.setAttr('aria-expanded', 'false');
      syncClear();
      config.onEditStateChange?.(false);
      if (wasEditing) config.onAfterClose?.();
    };
    const open = () => {
      if (!editing) {
        inventory = config.getInventory();
        editing = true;
        showingSummary = false;
        input.value = query;
        config.onEditStateChange?.(true);
      }
      const applyOnlySelection = (selectedKeys) => {
        if (typeof config.onSelectOnly === 'function') {
          config.onSelectOnly(selectedKeys, inventory);
        } else {
          const keep = new Set(selectedKeys);
          const next = new Set(inventory.map((entry) => entry.key).filter((key) => !keep.has(key)));
          config.onUpdateExcluded(next, inventory);
        }
        showSummary(false);
        this.plugin.schedulePersist();
        this.applyRefreshMode('data');
      };
      const search = query.trim().toLowerCase().replace(/^\./, '');
      const matched = inventory.filter((entry) =>
        (entry.searchText || entry.title).toLowerCase().includes(search)
      );
      const items = matched.map((entry) => ({
        title: entry.title,
        value: entry.value,
        kind: config.optionKind,
        filterKey: entry.key,
        count: entry.count,
        isChecked: () => !config.getExcludedSet(inventory).has(entry.key),
        onOnly: () => applyOnlySelection([entry.key]),
      }));
      if (search) {
        items.push(
          {
            title: 'Only matching',
            value: 'only-matching',
            kind: 'bulk',
            selectable: matched.length > 0,
          },
          { title: 'Clear all', value: 'clear-all', kind: 'bulk', selectable: true }
        );
      } else {
        items.push(
          { title: 'All', value: 'all', kind: 'bulk' },
          { title: 'None', value: 'none', kind: 'bulk' }
        );
      }
      this.showInputSuggestMenu(
        input,
        items,
        (value, item) => {
          if (item.kind === 'bulk') {
            if (value === 'only-matching') {
              applyOnlySelection(matched.map((entry) => entry.key));
              return;
            }
            if (value === 'clear-all') {
              applyOnlySelection([]);
              return;
            }
            const next = config.getExcludedSet(inventory);
            for (const entry of matched) {
              if (value === 'all') next.delete(entry.key);
              else next.add(entry.key);
            }
            config.onUpdateExcluded(next, inventory);
            showSummary(false);
            this.plugin.schedulePersist();
            this.applyRefreshMode('data');
            return;
          }
          const next = config.getExcludedSet(inventory);
          const key =
            item.filterKey !== undefined
              ? item.filterKey
              : value === '__no_extension__'
                ? ''
                : value;
          if (next.has(key)) next.delete(key);
          else next.add(key);
          config.onUpdateExcluded(next, inventory);
          showSummary(false);
          this.plugin.schedulePersist();
          this.applyRefreshMode('data');
        },
        {
          multiSelect: true,
          matchInputWidth: true,
          onClose: showSummary,
          clearButtonEl: clear,
          title: matched.length ? '' : config.emptyTitle,
        }
      );
      input.setAttr('aria-expanded', 'true');
      syncClear();
    };
    const openIfClosed = () => {
      if (this.inputSuggestInputEl !== input) open();
    };
    this.registerDomEvent(input, 'focus', openIfClosed);
    this.registerDomEvent(input, 'click', openIfClosed);
    this.registerDomEvent(input, 'beforeinput', (event) => {
      const inputType = event.inputType || '';
      if (!inputType) return;
      if (showingSummary) {
        showingSummary = false;
        query = '';
        input.value = '';
        input.setSelectionRange(0, 0);
        if (inputType.startsWith('delete')) {
          event.preventDefault();
          open();
          return;
        }
      }
    });
    this.registerDomEvent(input, 'input', () => {
      showingSummary = false;
      query = input.value;
      open();
    });
    this.registerDomEvent(input, 'blur', () => {
      if (this.inputSuggestInputEl === input) this.closeInputSuggestMenu();
    });
    this.registerDomEvent(input, 'keydown', (event) => {
      event.stopPropagation();
      if (this.inputSuggestInputEl !== input) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeInputSuggestMenu();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        this.moveInputSuggestSelection(event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        this.selectInputSuggestActive();
      }
    });
    for (const name of ['keyup', 'keypress']) {
      this.registerDomEvent(input, name, (event) => event.stopPropagation());
    }
    this.registerDomEvent(clear, 'mousedown', (event) => event.preventDefault());
    this.registerDomEvent(clear, 'click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      query = '';
      showingSummary = false;
      input.value = '';
      open();
      input.focus();
    });
    showSummary();
    return {
      headerRow,
      row,
      wrap,
      refreshSummary: () => {
        if (this.inputSuggestInputEl !== input) {
          inventory = config.getInventory();
          showSummary(true);
        }
      },
    };
  }

  updateExtensionRuleFromSelection(currentRule, inventoryKeys, nextExcludedSet) {
    const rule = normalizeFileTypesRule(currentRule, []);
    if (rule.mode === 'except') {
      const preservedHidden = rule.extensions.filter((ext) => !inventoryKeys.includes(ext));
      const visibleHidden = inventoryKeys.filter((ext) => nextExcludedSet.has(ext));
      if (
        inventoryKeys.length > 0 &&
        visibleHidden.length === inventoryKeys.length &&
        preservedHidden.length === 0
      ) {
        return { mode: 'only', extensions: [] };
      }
      return { mode: 'except', extensions: [...preservedHidden, ...visibleHidden] };
    }
    const preservedAllowed = rule.extensions.filter((ext) => !inventoryKeys.includes(ext));
    const visibleAllowed = inventoryKeys.filter((ext) => !nextExcludedSet.has(ext));
    if (inventoryKeys.length > 0 && visibleAllowed.length === inventoryKeys.length) {
      return { mode: 'except', extensions: [] };
    }
    return { mode: 'only', extensions: [...preservedAllowed, ...visibleAllowed] };
  }

  updateLinkGroupRuleFromSelection(currentRule, inventoryKeys, nextExcludedSet) {
    const visibleAllowed = inventoryKeys.filter((ext) => !nextExcludedSet.has(ext));
    if (inventoryKeys.length > 0 && visibleAllowed.length === 0) {
      return { mode: 'only', extensions: [] };
    }
    if (inventoryKeys.length > 0 && visibleAllowed.length === inventoryKeys.length) {
      return { mode: 'except', extensions: [] };
    }
    return this.updateExtensionRuleFromSelection(currentRule, inventoryKeys, nextExcludedSet);
  }

  buildFileTypesControl(parentEl, options = {}) {
    const getInv = () => this.plugin.getFileExtensionInventory?.() || [];
    const syncAfterFileTypesChange = (prevAllowed, nextRule, keys) => {
      const newlyEnabled = keys.filter(
        (ext) =>
          ext !== OTHER_FILE_EXTENSION_KEY &&
          !prevAllowed.has(ext) &&
          isExtensionAllowedByRule(nextRule, ext)
      );
      if (newlyEnabled.length > 0) {
        const selfRule = normalizeSelfLinksRule(this.plugin.data.settings.self_links, ['md']);
        if (selfRule.mode === 'only') {
          const merged = normalizeExtensionList([...selfRule.extensions, ...newlyEnabled]);
          const linkableKeys = keys.filter((ext) => ext !== OTHER_FILE_EXTENSION_KEY);
          const coverAll =
            nextRule.mode === 'except' &&
            nextRule.extensions.length === 0 &&
            linkableKeys.length > 0 &&
            linkableKeys.every((ext) => merged.includes(ext));
          this.plugin.data.settings.self_links = coverAll
            ? { mode: 'except', extensions: [], ...(selfRule.hidden ? { hidden: true } : {}) }
            : { mode: 'only', extensions: merged, ...(selfRule.hidden ? { hidden: true } : {}) };
        } else if (selfRule.mode === 'except') {
          const nextExcluded = selfRule.extensions.filter((ext) => !newlyEnabled.includes(ext));
          this.plugin.data.settings.self_links = {
            mode: 'except',
            extensions: nextExcluded,
            ...(selfRule.hidden ? { hidden: true } : {}),
          };
        }
      }

      if (this.plugin.needsCodeLinkIndex?.()) {
        void this.plugin.ensureCodeLinksReady?.();
      }
      this.syncCodeLinkControls?.(true);
    };
    return this.buildMultiSelectFilterControl(parentEl, {
      noHeader: !!options.noHeader,
      headerText: 'File types',
      ariaLabel: 'File types',
      placeholder: 'Filter file types...',
      clearLabel: 'Clear file type search',
      emptyTitle: 'No matching file types',
      optionKind: 'file-extension',
      allText: 'All file types',
      noneText: 'No file types',
      getInventory: () =>
        getInv().map(([extension, count]) => ({
          key: extension,
          value: extension || '__no_extension__',
          title: formatExtensionLabel(extension),
          searchText:
            extension === OTHER_FILE_EXTENSION_KEY
              ? 'other __other__'
              : extension || formatExtensionLabel(extension),
          count,
        })),
      getExcludedSet: (inv = []) => {
        const rule = normalizeFileTypesRule(this.plugin.data.settings.file_types, ['md']);
        const keys = inv.map((entry) => entry.key);
        return new Set(keys.filter((ext) => !isExtensionAllowedByRule(rule, ext)));
      },
      onUpdateExcluded: (next, inv = []) => {
        const keys = inv.map((entry) => entry.key);
        const prevRule = normalizeFileTypesRule(this.plugin.data.settings.file_types, ['md']);
        const prevAllowed = new Set(keys.filter((ext) => isExtensionAllowedByRule(prevRule, ext)));
        const nextRule = this.updateExtensionRuleFromSelection(prevRule, keys, next);
        this.plugin.data.settings.file_types = nextRule;
        syncAfterFileTypesChange(prevAllowed, nextRule, keys);
      },
      onSelectOnly: (selectedKeys, inv = []) => {
        const keys = inv.map((entry) => entry.key);
        const prevRule = normalizeFileTypesRule(this.plugin.data.settings.file_types, ['md']);
        const prevAllowed = new Set(keys.filter((ext) => isExtensionAllowedByRule(prevRule, ext)));
        const nextRule = { mode: 'only', extensions: normalizeExtensionList(selectedKeys) };
        this.plugin.data.settings.file_types = nextRule;
        syncAfterFileTypesChange(prevAllowed, nextRule, keys);
      },
    });
  }

  toggleLinkSourceVisibility(target, solo = false) {
    const selfRule = normalizeSelfLinksRule(this.plugin.data.settings.self_links, ['md']);
    const groupsCtrl = this.linkGroupsController;
    const rows = groupsCtrl ? groupsCtrl.getCompleteRows() : [];

    if (!solo) {
      this.linkGroupSoloState = null;
      if (target === 'self') {
        this.plugin.data.settings.self_links = selfRule.hidden
          ? { mode: selfRule.mode, extensions: [...selfRule.extensions] }
          : { mode: selfRule.mode, extensions: [...selfRule.extensions], hidden: true };
      } else if (target) {
        target.hidden = !target.hidden;
        groupsCtrl?.syncRows(false);
      }
    } else if (this.linkGroupSoloState?.target === target) {
      const { selfHidden, hiddenByRow } = this.linkGroupSoloState;
      this.plugin.data.settings.self_links = selfHidden
        ? { mode: selfRule.mode, extensions: [...selfRule.extensions], hidden: true }
        : { mode: selfRule.mode, extensions: [...selfRule.extensions] };
      for (const entry of rows) {
        entry.hidden = hiddenByRow.has(entry) ? hiddenByRow.get(entry) : false;
      }
      this.linkGroupSoloState = null;
      groupsCtrl?.syncRows(false);
    } else {
      const selfHidden = this.linkGroupSoloState
        ? this.linkGroupSoloState.selfHidden
        : !!selfRule.hidden;
      const hiddenByRow =
        this.linkGroupSoloState?.hiddenByRow ||
        new Map(rows.map((entry) => [entry, !!entry.hidden]));
      const wantSelfHidden = target !== 'self';
      this.plugin.data.settings.self_links = wantSelfHidden
        ? { mode: selfRule.mode, extensions: [...selfRule.extensions], hidden: true }
        : { mode: selfRule.mode, extensions: [...selfRule.extensions] };
      for (const entry of rows) {
        entry.hidden = entry !== target;
      }
      this.linkGroupSoloState = { target, selfHidden, hiddenByRow };
      groupsCtrl?.syncRows(false);
    }

    this.selfLinksControlState?.refresh?.();
    if (this.plugin.needsCodeLinkIndex?.()) {
      void this.plugin.ensureCodeLinksReady?.();
    }
    this.plugin.schedulePersist();
    this.applyRefreshMode('data');
  }

  buildSelfLinksControl(parentEl) {
    const getInv = () =>
      (this.plugin.getLinkableExtensionInventory?.() || []).filter(
        ([extension]) => extension !== OTHER_FILE_EXTENSION_KEY
      );
    let editing = false;
    let rowEl = null;
    let visibilityBtn = null;

    const getRule = () => normalizeSelfLinksRule(this.plugin.data.settings.self_links, ['md']);
    const isRuleEmpty = (rule = getRule()) => rule.mode === 'only' && rule.extensions.length === 0;

    const syncVisibilityBtn = (nextEditing = editing) => {
      editing = !!nextEditing;
      const rule = getRule();
      const hidden = !!rule.hidden;
      const showEye = !editing && !isRuleEmpty(rule);
      if (rowEl) rowEl.toggleClass('is-hidden', hidden);
      if (!visibilityBtn) return;
      const lbl = hidden ? 'Show file links' : 'Hide file links';
      visibilityBtn.setAttribute('aria-label', lbl);
      visibilityBtn.setAttribute('title', `${lbl} (Alt-click: show only file links)`);
      visibilityBtn.setAttribute('aria-pressed', hidden ? 'true' : 'false');
      setIcon(visibilityBtn, hidden ? 'eye-off' : 'eye');
      visibilityBtn.style.display = showEye ? '' : 'none';
      visibilityBtn.disabled = !showEye;
      visibilityBtn.setAttribute('data-inactive', showEye ? 'false' : 'true');
      visibilityBtn.tabIndex = showEye ? 0 : -1;
    };

    const ctrl = this.buildMultiSelectFilterControl(parentEl, {
      headerText: 'File links',
      ariaLabel: 'File links',
      placeholder: 'Filter file types...',
      clearLabel: 'Clear file links search',
      emptyTitle: 'No displayed file types',
      optionKind: 'self-link-extension',
      allText: 'All displayed types',
      noneText: 'No file links',
      getInventory: () =>
        getInv().map(([extension, count]) => ({
          key: extension,
          value: extension || '__no_extension__',
          title: formatExtensionLabel(extension),
          searchText: extension || formatExtensionLabel(extension),
          count,
        })),
      getExcludedSet: (inv = []) => {
        const rule = getRule();
        const keys = inv.map((entry) => entry.key);
        return new Set(keys.filter((ext) => !isExtensionAllowedByRule(rule, ext)));
      },
      onEditStateChange: (isEditing) => {
        syncVisibilityBtn(isEditing);
      },
      onUpdateExcluded: (next, inv = []) => {
        const keys = inv.map((entry) => entry.key);
        const prevRule = getRule();
        const nextRule = this.updateLinkGroupRuleFromSelection(prevRule, keys, next);
        this.plugin.data.settings.self_links = prevRule.hidden
          ? { ...nextRule, hidden: true }
          : nextRule;
        syncVisibilityBtn(editing);
        if (this.plugin.needsCodeLinkIndex?.()) {
          void this.plugin.ensureCodeLinksReady?.();
        }
      },
      onSelectOnly: (selectedKeys) => {
        const prevRule = getRule();
        const nextRule = { mode: 'only', extensions: normalizeExtensionList(selectedKeys) };
        this.plugin.data.settings.self_links = prevRule.hidden
          ? { ...nextRule, hidden: true }
          : nextRule;
        syncVisibilityBtn(editing);
        if (this.plugin.needsCodeLinkIndex?.()) {
          void this.plugin.ensureCodeLinksReady?.();
        }
      },
    });

    rowEl = ctrl.row;
    visibilityBtn = ctrl.wrap.createEl('button', {
      cls: 'graphfrontier-group-visibility',
      attr: { type: 'button' },
    });
    this.registerDomEvent(visibilityBtn, 'mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    this.registerDomEvent(visibilityBtn, 'click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (isRuleEmpty()) return;
      this.toggleLinkSourceVisibility('self', event.altKey);
    });

    this.selfLinksControlState = {
      headerRow: ctrl.headerRow,
      visibilityBtn,
      rowEl,
      refresh: () => {
        ctrl.refreshSummary();
        syncVisibilityBtn(editing);
      },
    };
    syncVisibilityBtn(false);
    return this.selfLinksControlState;
  }

  buildLinkGroupsControl(parentEl) {
    const section = parentEl.createDiv({ cls: 'graphfrontier-groups' });
    this.linkGroupSoloState = null;

    const isRowComplete = (rowState) => rowState.extensions.length > 0;
    const serializeRow = (rowState) => ({
      extensions: [...rowState.extensions],
      ...(rowState.hidden ? { hidden: true } : {}),
    });
    const refreshVisibilityBtn = (rowState) => {
      if (!rowState.visibilityBtn) return;
      const lbl = rowState.hidden ? 'Show cross-type link group' : 'Hide cross-type link group';
      rowState.visibilityBtn.setAttribute('aria-label', lbl);
      rowState.visibilityBtn.setAttribute(
        'title',
        `${lbl} (Alt-click: show only this cross-type link group)`
      );
      rowState.visibilityBtn.setAttribute('aria-pressed', rowState.hidden ? 'true' : 'false');
      setIcon(rowState.visibilityBtn, rowState.hidden ? 'eye-off' : 'eye');
      rowState.row.toggleClass('is-hidden', !!rowState.hidden);
      const showEye = isRowComplete(rowState) && !rowState.editing;
      rowState.visibilityBtn.disabled = !showEye;
      rowState.visibilityBtn.setAttribute('data-inactive', showEye ? 'false' : 'true');
      rowState.visibilityBtn.tabIndex = showEye ? 0 : -1;
    };

    const editor = this.createQueryRowEditor(section, {
      name: 'link-groups',
      placeholder: 'Add group...',
      icon: 'more-horizontal',
      label: 'Cross-type link group actions',
      duplicateTitle: 'Duplicate cross-type link group',
      duplicateBeforeFillMenu: true,
      deleteTitle: 'Delete cross-type link group',
      deleteWarning: true,
      isComplete: isRowComplete,
      isEmpty: (rowState) => !isRowComplete(rowState),
      draggableWhen: (rowState) => !rowState.editing,
      extractEntry: (rowState) => (isRowComplete(rowState) ? serializeRow(rowState) : null),
      decorate: (rowState, initialGroup) => {
        rowState.id = rowState.id || this.plugin.createGroupId();
        rowState.hidden = initialGroup?.hidden === true;
        rowState.extensions = initialGroup ? normalizeExtensionList(initialGroup.extensions) : [];
        const getInv = () => this.plugin.getLinkableExtensionInventory?.() || [];
        rowState.ctrl = this.buildMultiSelectFilterControl(section, {
          noHeader: true,
          editorRow: rowState,
          ariaLabel: 'Cross-type link group',
          placeholder: 'Add group...',
          clearLabel: 'Clear cross-type link group search',
          emptyTitle: 'No displayed file types',
          optionKind: 'link-group-extension',
          explicitSummary: true,
          allText: '',
          noneText: '',
          getInventory: () =>
            getInv().map(([extension, count]) => ({
              key: extension,
              value: extension || '__no_extension__',
              title: formatExtensionLabel(extension),
              searchText:
                extension === OTHER_FILE_EXTENSION_KEY
                  ? 'other __other__'
                  : extension || formatExtensionLabel(extension),
              count,
            })),
          getExcludedSet: (inv = []) =>
            new Set(
              inv.map((entry) => entry.key).filter((ext) => !rowState.extensions.includes(ext))
            ),
          onEditStateChange: (isEditing) => {
            rowState.editing = isEditing;
            this.refreshQueryRow(editor, rowState);
          },
          onUpdateExcluded: (next, inv = []) => {
            const keys = inv.map((entry) => entry.key);
            const visibleSelected = keys.filter((ext) => !next.has(ext));
            if (keys.length > 0 && visibleSelected.length === 0) {
              rowState.extensions = [];
            } else {
              const preserved = rowState.extensions.filter((ext) => !keys.includes(ext));
              rowState.extensions = normalizeExtensionList([...preserved, ...visibleSelected]);
            }
            this.refreshQueryRow(editor, rowState);
            this.persistQueryRows(editor, { pruneEmpty: false });
          },
          onSelectOnly: (selectedKeys) => {
            rowState.extensions = normalizeExtensionList(selectedKeys);
            this.refreshQueryRow(editor, rowState);
            this.persistQueryRows(editor, { pruneEmpty: false });
          },
          onAfterClose: () => {
            this.persistQueryRows(editor, { pruneEmpty: true });
          },
        });
        this.attachRowVisibilityButton(rowState, (event) => {
          if (!isRowComplete(rowState)) return;
          this.toggleLinkSourceVisibility(rowState, event.altKey);
        });
      },
      bindInput: () => {},
      refresh: refreshVisibilityBtn,
      cloneEntry: (rowState) => {
        this.linkGroupSoloState = null;
        return serializeRow(rowState);
      },
      fillMenu: (menu, rowState, _rect, isCurrentContext) => {
        const isSoloed = this.linkGroupSoloState?.target === rowState;
        menu.addItem((item) =>
          item
            .setTitle(
              isSoloed ? 'Restore cross-type link groups' : 'Show only this cross-type link group'
            )
            .setIcon(isSoloed ? 'eye-off' : 'eye')
            .onClick(() => {
              if (!isCurrentContext()) return;
              if (!isRowComplete(rowState)) return;
              this.toggleLinkSourceVisibility(rowState, true);
            })
        );
      },
      onDelete: (rowState) => {
        if (this.linkGroupSoloState?.target === rowState) {
          this.linkGroupSoloState = null;
        }
      },
      save: (entries) => {
        this.plugin.data.settings.link_groups = entries;
        if (this.plugin.needsCodeLinkIndex?.()) {
          void this.plugin.ensureCodeLinksReady?.();
        }
      },
      onMutate: (event) => {
        this.plugin.schedulePersist();
        if (event?.kind !== 'drag') this.applyRefreshMode('data');
      },
    });
    this.linkGroupEditorRows = editor.rows;

    this.linkGroupsController = {
      getCompleteRows: () => editor.rows.filter(isRowComplete),
      syncRows: (closed = false) => {
        for (const entry of editor.rows) this.refreshQueryRow(editor, entry);
        this.persistQueryRows(editor, { pruneEmpty: !!closed });
      },
    };

    const populateRows = () => {
      section.empty();
      editor.rows.length = 0;
      this.linkGroupSoloState = null;
      const groups = normalizeLinkGroups(this.plugin.data.settings.link_groups, []);
      this.plugin.data.settings.link_groups = groups;
      for (const group of groups) this.addQueryRow(editor, group);
      this.addQueryRow(editor, null);
    };

    populateRows();
    return {
      refreshAll: () => {
        const activeOpenRow = editor.rows.find(
          (rowState) => rowState.queryInput === this.inputSuggestInputEl
        );
        if (activeOpenRow) {
          for (const rowState of editor.rows) {
            if (rowState !== activeOpenRow) rowState.ctrl.refreshSummary();
          }
          return;
        }
        const cleaned = normalizeLinkGroups(this.plugin.data.settings.link_groups, []);
        const current = editor.rows.filter(isRowComplete).map(serializeRow);
        if (JSON.stringify(cleaned) !== JSON.stringify(current)) {
          populateRows();
          return;
        }
        for (const rowState of editor.rows) {
          rowState.ctrl.refreshSummary();
          this.refreshQueryRow(editor, rowState);
        }
      },
    };
  }

  // Untitled visual group inside a side-panel section.
  createSidePanelGroup(parentEl) {
    return parentEl.createDiv({ cls: 'graphfrontier-sidepanel-group' });
  }

  // Edge color: theme muted text until a custom color is picked.
  addSideEdgeColorControl(parentEl) {
    this.addSideOptionalColorControl(parentEl, {
      key: 'edge_color',
      label: 'Link color',
      hint: 'Base link color; individual and group link colors take priority',
      fallback: () => this.canvasTheme?.mutedText,
      defaultColor: DARK_THEME.mutedText,
    });
  }

  // Nullable color setting: shows the theme fallback until a custom color is picked.
  addSideOptionalColorControl(parentEl, { key, label, hint, fallback, defaultColor }) {
    const row = parentEl.createDiv({ cls: 'graphfrontier-sidepanel-row' });
    row.setAttr('title', hint);
    row.createSpan({ text: label, cls: 'graphfrontier-sidepanel-label' });
    const input = row.createEl('input', { type: 'color' });
    input.setAttribute('aria-label', label);
    input.addClass('graphfrontier-group-color-input');
    const themeColor = () => {
      const color = String(fallback() || '').trim();
      return getColorInputValue(color, defaultColor);
    };
    const currentColor = () => this.plugin.getSettings()[key] ?? themeColor();
    input.value = currentColor();
    this.sideControls.set(key, { type: 'color', input, getValue: currentColor });
    this.registerDomEvent(input, 'input', () => {
      this.plugin.data.settings[key] = input.value.toLowerCase();
      this.plugin.persistNodeVisualSettings();
    });
    return row;
  }

  addSideToggle(parentEl, label, key, refreshMode, options = {}) {
    const isInverted = !!options.inverted;
    const hintText = String(options.hint || label);
    const toUiValue = (rawValue) => {
      const safeValue = !!rawValue;
      return isInverted ? !safeValue : safeValue;
    };
    const fromUiValue = (uiValue) => {
      const safeValue = !!uiValue;
      return isInverted ? !safeValue : safeValue;
    };

    const row = parentEl.createDiv({ cls: 'graphfrontier-sidepanel-row' });
    row.setAttr('title', hintText);
    const labelEl = row.createSpan({ text: label, cls: 'graphfrontier-sidepanel-label' });
    labelEl.setAttr('title', hintText);
    const button = row.createEl('button', { cls: 'graphfrontier-toggle-btn' });
    button.setAttr('title', hintText);
    const updateButton = (isOn) => {
      button.setText('');
      button.toggleClass('is-on', isOn);
      button.setAttr('aria-label', `${label}: ${isOn ? 'on' : 'off'}`);
    };
    updateButton(toUiValue(this.plugin.data.settings[key]));

    this.sideControls.set(key, {
      type: 'boolean',
      input: button,
      updateButton,
      toUiValue,
    });

    this.registerDomEvent(button, 'click', () => {
      const currentUiValue = toUiValue(this.plugin.data.settings[key]);
      const nextUiValue = !currentUiValue;
      this.plugin.data.settings[key] = fromUiValue(nextUiValue);
      updateButton(nextUiValue);
      this.plugin.schedulePersist();
      this.applyRefreshMode(refreshMode);
      if (typeof options.onChange === 'function') {
        options.onChange(this.plugin.data.settings[key]);
      }
      if (options.rebuildPanelOnChange) {
        this.buildSidePanel();
      }
    });
    return row;
  }

  addSideModifierSelect(parentEl, label, key, options = {}) {
    const hintText = String(options.hint || label);
    const row = parentEl.createDiv({ cls: 'graphfrontier-sidepanel-row' });
    row.setAttr('title', hintText);
    const labelEl = row.createSpan({ text: label, cls: 'graphfrontier-sidepanel-label' });
    labelEl.setAttr('title', hintText);

    const buttonEl = row.createEl('button', {
      cls: 'graphfrontier-sidepanel-toggle graphfrontier-sidepanel-inline-toggle',
    });
    buttonEl.setAttr('title', hintText);

    const modifierOptions = [
      { value: 'none', text: 'None' },
      { value: 'shift', text: 'Shift' },
      { value: 'ctrl', text: 'Ctrl' },
      { value: 'meta', text: 'Meta' },
      { value: 'alt', text: 'Alt' },
    ];
    const modifierTextByValue = new Map(
      modifierOptions.map((optionMeta) => [optionMeta.value, optionMeta.text])
    );
    const normalize = (value) => this.normalizeModifierSetting(value, 'none');
    const updateButton = (value) => {
      const normalized = normalize(value);
      const text = modifierTextByValue.get(normalized) || 'None';
      buttonEl.setText(text);
      buttonEl.setAttr('aria-label', `${label}: ${text}`);
    };
    updateButton(this.plugin.data.settings[key]);

    this.sideControls.set(key, {
      type: 'modifier-button',
      input: buttonEl,
      normalize,
      updateButton,
    });

    this.registerDomEvent(buttonEl, 'click', () => {
      const menu = new Menu(this.app);
      for (const optionMeta of modifierOptions) {
        menu.addItem((item) =>
          item.setTitle(optionMeta.text).onClick(() => {
            this.plugin.data.settings[key] = optionMeta.value;
            updateButton(optionMeta.value);
            this.plugin.schedulePersist();
          })
        );
      }
      const rect = buttonEl.getBoundingClientRect();
      this.showMenuAtPointer(menu, rect.left + rect.width / 2, rect.bottom + 2, null);
    });
  }

  addSideSlider(parentEl, label, key, min, max, step, refreshMode, options = {}) {
    const hintText = String(options.hint || label);
    const row = parentEl.createDiv({ cls: 'graphfrontier-sidepanel-row' });
    row.addClass('is-slider');
    row.setAttr('title', hintText);
    const labelEl = row.createSpan({ text: label, cls: 'graphfrontier-sidepanel-label' });
    labelEl.setAttr('title', hintText);
    const input = row.createEl('input', { type: 'range', cls: 'graphfrontier-sidepanel-slider' });
    input.setAttr('title', hintText);
    const valueEl = row.createSpan({ cls: 'graphfrontier-sidepanel-value' });
    valueEl.setAttr('title', hintText);
    // With a list of values the slider moves by position: 0 is the first value.
    const values = options.values || null;
    const toPosition = (value) => Math.max(0, values.indexOf(Number(value)));
    input.min = String(values ? 0 : min);
    input.max = String(values ? values.length - 1 : max);
    input.step = String(values ? 1 : step);
    const getValue = () => this.plugin.data.settings[key] ?? options.fallbackValue?.();
    const format = options.format || ((value) => this.formatSliderValue(value, step));
    input.value = String(values ? toPosition(getValue()) : getValue());
    valueEl.setText(format(values ? getValue() : Number(input.value)));

    this.sideControls.set(key, {
      type: 'slider',
      input,
      valueEl,
      min,
      max,
      step,
      getValue,
      format,
      toPosition: values ? toPosition : null,
    });

    const applyValueFromSlider = () => {
      const parsed = values ? values[Number(input.value)] : Number(input.value);
      if (!Number.isFinite(parsed)) return;
      const clamped = Math.max(min, Math.min(max, parsed));
      this.plugin.data.settings[key] = clamped;
      valueEl.setText(format(clamped));
      options.onChange?.();
      if (key === 'strong_pull_multiplier') {
        this.plugin.applyStrongPullToMarkedNodes();
      }
      if (
        key === 'strong_pull_multiplier' ||
        key === 'base_link_strength' ||
        key === 'link_distance' ||
        key === 'repel_strength' ||
        key === 'repel_radius' ||
        key === 'orphan_push' ||
        key === 'orphan_pushback' ||
        key === 'center_strength'
      ) {
        this.kickLayoutSearch();
      }
      this.plugin.schedulePersist();
      this.applyRefreshMode(refreshMode);
    };

    this.registerDomEvent(input, 'input', applyValueFromSlider);
    this.registerDomEvent(input, 'change', applyValueFromSlider);
  }

  addSideSaveLayoutButton(parentEl) {
    const wrap = parentEl.createDiv({ cls: 'graphfrontier-sidepanel-actions' });
    const row = wrap.createDiv({ cls: 'graphfrontier-sidepanel-actions-row' });
    if (!this.plugin.exportPage) {
      const autosaveWrap = row.createDiv({ cls: 'graphfrontier-sidepanel-autosave' });
      autosaveWrap.setAttr('title', 'Automatically save layout after nodes stop moving');
      const autosaveLabel = autosaveWrap.createSpan({
        text: 'Autosave',
        cls: 'graphfrontier-sidepanel-label',
      });
      autosaveLabel.setAttr('title', 'Automatically save layout after nodes stop moving');
      const autosaveBtn = autosaveWrap.createEl('button', { cls: 'graphfrontier-toggle-btn' });
      autosaveBtn.setAttr('title', 'Automatically save layout after nodes stop moving');
      const updateAutosaveButton = (isOn) => {
        autosaveBtn.setText('');
        autosaveBtn.toggleClass('is-on', isOn);
        autosaveBtn.setAttr('aria-label', `Autosave: ${isOn ? 'on' : 'off'}`);
      };
      updateAutosaveButton(!!this.plugin.data.settings.layout_autosave);

      this.registerDomEvent(autosaveBtn, 'click', () => {
        const next = !this.plugin.data.settings.layout_autosave;
        this.plugin.data.settings.layout_autosave = next;
        updateAutosaveButton(next);
        this.plugin.schedulePersist();
      });
    }
    const buttonsWrap = row.createDiv({ cls: 'graphfrontier-sidepanel-buttons' });

    const saveButton = buttonsWrap.createEl('button', {
      cls: 'graphfrontier-sidepanel-save',
      text: 'Save layout',
    });
    saveButton.setAttr('title', 'Save positions, settings, and pin states to the active layout');

    this.registerDomEvent(saveButton, 'click', () =>
      this.saveExportedLayout ? this.saveExportedLayout() : this.saveCurrentLayout()
    );

    // An exported page cannot export again: it has no vault to write to.
    if (this.plugin.exportPage) return;
    const exportButton = buttonsWrap.createEl('button', {
      cls: 'graphfrontier-sidepanel-save is-accent',
      text: 'Export to',
    });
    exportButton.setAttr('title', 'Export static graph HTML inside the current vault');
    this.registerDomEvent(exportButton, 'click', async () => {
      await this.commandExportStaticHtml();
    });
  }

  buildLayoutList(parentEl) {
    this.layoutList = new LayoutList(
      this,
      parentEl.createDiv({ cls: 'graphfrontier-layout-list' })
    );
    void this.layoutList.render();
  }

  // Autosave waits until nodes settle, so leaving a layout first saves what is still pending:
  // closing the view and switching to another layout both use this.
  async autosaveBeforeLeavingLayout() {
    if (
      !this.plugin.data.settings.layout_autosave ||
      !(this.layoutAutosaveDirty || this.plugin.hasUnsavedLayoutData?.()) ||
      this.isSearchFilled()
    )
      return true;
    return this.saveCurrentLayout({ silent: true });
  }

  async selectActiveLayoutFileByName(layoutFileName) {
    const selectedName = String(layoutFileName || '').trim();
    if (!selectedName) return false;
    if (!(await this.autosaveBeforeLeavingLayout())) {
      new Notice('Failed to save layout. Switch cancelled; changes are still unsaved.');
      return false;
    }
    return this.loadSavedLayout({ layoutFileName: selectedName, silent: true, keepCamera: true });
  }

  getLayoutDisplayName(layoutFileName) {
    const rawName = String(layoutFileName || '').trim();
    return rawName.replace(/\.json$/iu, '');
  }

  // Search block: find/filter mode controls, query type prefix, and node suggestions.
  buildFindSection(parentEl) {
    const section = parentEl.createDiv({ cls: 'graphfrontier-find' });

    const controlsRow = section.createDiv({ cls: 'graphfrontier-find-mode-row' });
    const controlsLeft = controlsRow.createDiv({
      cls: 'graphfrontier-find-mode-controls graphfrontier-find-mode-controls-left',
    });
    this.searchModeSwitch = createModeSwitch(controlsLeft, { left: 'Find', right: 'Filter' });
    const modeToggle = this.searchModeSwitch.toggle;
    this.syncSearchModeToggleUi();

    const searchRow = section.createDiv({ cls: 'graphfrontier-find-row' });
    const searchInputWrap = searchRow.createDiv({
      cls: 'graphfrontier-search-input-wrap graphfrontier-input-anchor',
    });
    const searchInput = searchInputWrap.createEl('input', {
      cls: 'graphfrontier-find-input',
      type: 'text',
      placeholder: 'Enter query...',
    });
    this.searchInputValue = this.normalizeSearchInput(this.searchInputValue);
    searchInput.value = this.searchInputValue;
    this.searchInputEl = searchInput;
    const clearButton = searchInputWrap.createEl('button', {
      cls: 'graphfrontier-search-inline-clear',
      text: 'x',
      attr: { 'aria-label': 'Clear search' },
    });
    this.searchClearButtonEl = clearButton;

    const connectionsRow = section.createDiv({ cls: 'graphfrontier-search-connections' });
    this.searchConnectionsToggleEl = connectionsRow.createEl('button', {
      cls: 'graphfrontier-toggle-btn graphfrontier-search-mode-toggle',
      attr: { type: 'button', role: 'switch', 'aria-label': 'Show connections' },
    });
    connectionsRow.createSpan({ text: 'Show connections' });
    this.registerDomEvent(this.searchConnectionsToggleEl, 'click', () => {
      this.plugin.data.settings.show_search_connections =
        !this.plugin.getSettings().show_search_connections;
      this.syncSearchModeToggleUi();
      this.plugin.schedulePersist();
    });
    this.syncSearchModeToggleUi();

    // An empty query offers the search options; right after one is chosen, its values follow.
    const getSuggestionPack = (sourceChosen = false) => {
      const rawQuery = String(searchInput.value || '');
      const prefix = this.getSearchInputPrefix(rawQuery);
      const parsed = this.parseSearchQuery(rawQuery);
      if (
        (!parsed.query && !['list', 'ext'].includes(parsed.source) && !sourceChosen) ||
        searchInput.selectionStart < prefix.length
      ) {
        return {
          items: this.getQueryTypeSuggestions('', { allowName: true }),
          menuTitle: 'Search options',
        };
      }
      return this.getSearchSuggestionPack(rawQuery, Number.POSITIVE_INFINITY);
    };

    const isSuggestPopupSuppressed = () => Date.now() < this.searchSuggestSuppressUntilMs;

    const openSearchSuggestionPopup = (sourceChosen = false) => {
      if (isSuggestPopupSuppressed()) return;
      const suggestionPack = getSuggestionPack(sourceChosen);
      this.showInputSuggestMenu(
        searchInput,
        suggestionPack.items,
        (selectedText, selectedSuggestion) => {
          const suggestionKind = String(selectedSuggestion?.kind || '');
          if (suggestionKind === 'source') {
            const parsed = this.parseSearchQuery(searchInput.value || '');
            const suffixQuery = String(parsed.query || '').trim();
            const nextText = suffixQuery ? `${selectedText}${suffixQuery}` : selectedText;
            searchInput.value = nextText;
            searchInput.setSelectionRange(nextText.length, nextText.length);
            this.searchInputValue = nextText;
            this.searchSelectedNodeId = null;
            this.syncSearchMatchesLive();
            this.syncSearchClearButtonVisibility();
            this.contentEl.win.setTimeout(() => openSearchSuggestionPopup(true), 0);
            return;
          }
          searchInput.value = selectedText;
          this.searchInputValue = selectedText;
          commitBestSearchSelection();
        },
        { title: suggestionPack.menuTitle || '' }
      );
    };

    const commitBestSearchSelection = () => {
      const rawText = String(searchInput.value || '');
      this.commitSearchSelectionFromInput(rawText);
    };

    this.registerDomEvent(modeToggle, 'click', () => {
      this.searchMode = this.searchMode === 'filter' ? 'find' : 'filter';
      if (!this.subgraphScope) this.plugin.data.settings.search_mode = this.searchMode;
      this.syncSearchMatchesLive();
      this.markSearchVisibilityDirty();
      this.syncSearchModeToggleUi();
      this.plugin.schedulePersist();
    });

    this.registerDomEvent(searchInput, 'beforeinput', (event) => {
      this.protectQueryInputPrefix(searchInput, event);
    });
    this.registerDomEvent(searchInput, 'input', () => {
      searchInput.value = this.normalizeSearchInput(
        searchInput.value,
        this.getSearchInputPrefix(this.searchInputValue)
      );
      this.searchInputValue = String(searchInput.value || '');
      this.searchSelectedNodeId = null;
      this.syncSearchMatchesLive();
      this.syncSearchClearButtonVisibility();
      openSearchSuggestionPopup();
    });
    this.registerDomEvent(searchInput, 'change', () => {
      commitBestSearchSelection();
    });
    this.registerDomEvent(searchInput, 'keydown', (event) => {
      const hasActiveMenu =
        !!this.inputSuggestMenu &&
        this.inputSuggestInputEl &&
        this.inputSuggestInputEl === searchInput;
      if (hasActiveMenu && event.key === 'ArrowDown') {
        event.preventDefault();
        this.moveInputSuggestSelection(1);
        return;
      }
      if (hasActiveMenu && event.key === 'ArrowUp') {
        event.preventDefault();
        this.moveInputSuggestSelection(-1);
        return;
      }
      if (hasActiveMenu && event.key === 'Escape') {
        event.preventDefault();
        this.closeInputSuggestMenu();
        return;
      }
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (hasActiveMenu && this.selectInputSuggestActive()) return;
      commitBestSearchSelection();
      this.closeInputSuggestMenu();
    });
    this.registerDomEvent(searchInput, 'blur', () => {
      commitBestSearchSelection();
      this.contentEl.win.setTimeout(() => {
        if (!this.inputSuggestInputEl || this.inputSuggestInputEl !== searchInput) return;
        this.closeInputSuggestMenu();
      }, 0);
    });
    this.registerDomEvent(searchInput, 'click', () => {
      openSearchSuggestionPopup();
    });

    this.registerDomEvent(clearButton, 'click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.searchSuggestSuppressUntilMs = Date.now() + 220;
      this.searchInputValue = this.getSearchInputPrefix(searchInput.value);
      this.searchSelectedNodeId = null;
      this.searchMatchedNodeIds = new Set();
      this.markSearchVisibilityDirty();
      if (this.searchInputEl) this.searchInputEl.value = this.searchInputValue;
      this.syncSearchClearButtonVisibility();
      this.closeInputSuggestMenu();
      if (this.searchInputEl) this.searchInputEl.focus();
    });

    this.syncSearchClearButtonVisibility();
  }

  syncSearchModeToggleUi() {
    if (this.searchConnectionsToggleEl) {
      const enabled = this.plugin.getSettings().show_search_connections === true;
      this.searchConnectionsToggleEl.toggleClass('is-on', enabled);
      this.searchConnectionsToggleEl.setAttr('aria-checked', String(enabled));
    }
    if (!this.searchModeSwitch) return;
    const safeMode = this.searchMode === 'filter' ? 'filter' : 'find';
    this.searchModeSwitch.sync(safeMode === 'filter');
    this.searchModeSwitch.toggle.setAttr('aria-label', `Search mode: ${safeMode}`);
  }

  parseDropdownQuery(rawQueryText, options = {}) {
    const allowName = options.allowName === true;
    const implicitSource = String(options.implicitSource || '')
      .trim()
      .toLowerCase();
    const raw = String(rawQueryText || '');
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (allowName && lower.startsWith('name:')) {
      return {
        source: 'name',
        query: trimmed.slice('name:'.length).trim(),
        hasExplicitSource: true,
        parsedGroup: null,
      };
    }
    const parsedGroup = this.plugin.parseGroupQuery(trimmed);
    if (parsedGroup) {
      return {
        source: parsedGroup.type,
        query: String(parsedGroup.value || '').trim(),
        hasExplicitSource: true,
        parsedGroup,
      };
    }
    return {
      source: implicitSource,
      query: trimmed,
      hasExplicitSource: false,
      parsedGroup: null,
    };
  }

  getSearchInputPrefix(rawQueryText) {
    return (
      /^(?:name|tag|path|file|file-type|ext|type|line|section|list|\[[^\]]+\])\s*:\s*/i.exec(
        String(rawQueryText || '')
      )?.[0] || 'name:'
    );
  }

  protectQueryInputPrefix(input, event, prefix = this.getSearchInputPrefix(input.value)) {
    const length = prefix.length;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (start === end && start <= length && event.inputType.startsWith('delete')) {
      if (start < length || event.inputType.includes('Backward')) {
        event.preventDefault();
        return;
      }
    }
    if (start < length) input.setSelectionRange(length, Math.max(length, end));
  }

  normalizeSearchInput(rawQueryText, prefix = 'name:') {
    const text = String(rawQueryText || '');
    return this.plugin.parseGroupQuery(text) ? text.trimStart() : `${prefix}${text}`;
  }

  parseSearchQuery(rawQueryText) {
    return this.parseDropdownQuery(this.normalizeSearchInput(rawQueryText), {
      allowName: true,
      implicitSource: 'name',
    });
  }

  getEffectiveSearchSource() {
    const rawText = this.searchInputEl ? this.searchInputEl.value : this.searchInputValue;
    return this.parseSearchQuery(rawText).source;
  }

  getQueryTypeOptions(options = {}) {
    const includeName = options.includeName === true;
    const base = [
      { value: 'path:', description: 'match path of the file' },
      { value: 'file:', description: 'match file name' },
      { value: 'file-type:', description: 'match file type / extension' },
      { value: 'tag:', description: 'search for tags' },
      { value: 'list:', description: 'match a node list' },
      { value: 'line:', description: 'search keywords on same line' },
      { value: 'section:', description: 'search keywords under same heading' },
      { value: '[property]:', description: 'match property' },
    ];
    if (!includeName) return base;
    return [{ value: 'name:', description: 'search by node names' }, ...base];
  }

  getQueryTypeSuggestions(rawQueryText, options = {}) {
    const allowName = options.allowName === true;
    const showWhenTyping = options.showWhenTyping === true;
    const parsed = this.parseDropdownQuery(rawQueryText, {
      allowName,
      implicitSource: String(options.implicitSource || ''),
    });
    if (parsed.hasExplicitSource) return [];

    const text = String(parsed.query || '')
      .trim()
      .toLowerCase();
    if (text && !showWhenTyping) return [];

    const optionItems = this.getQueryTypeOptions({ includeName: allowName });
    const filteredItems = text
      ? optionItems.filter((option) => {
          const valueText = String(option.value || '').toLowerCase();
          const descriptionText = String(option.description || '').toLowerCase();
          return (
            valueText.includes(text) ||
            descriptionText.includes(text) ||
            (valueText === 'file-type:' && 'ext:'.includes(text))
          );
        })
      : optionItems;
    return filteredItems.map((option) => ({
      title: option.value,
      value: option.value,
      description: option.description,
      kind: 'source',
      selectable: true,
    }));
  }

  getQueryPropertyPrefixSuggestions(rawQueryText, limit = 2000) {
    const cleanQuery = String(rawQueryText || '').trim();
    const maybeProperty = /^\[([^\]]*)$/i.exec(cleanQuery);
    if (!maybeProperty) return [];
    const propertyQuery = String(maybeProperty[1] || '').trim();
    const propertyKeys = this.plugin.getGroupPropertyKeySuggestions(propertyQuery, limit);
    return propertyKeys.map((propertyKey) => ({
      title: `[${propertyKey}]:`,
      value: `[${propertyKey}]:`,
      description: '',
      kind: 'source',
      selectable: true,
    }));
  }

  getQueryValueSuggestions(parsed, limit = 2000) {
    if (!parsed || !parsed.hasExplicitSource) return [];
    if (parsed.source === 'list') {
      const query = String(parsed.query || '').toLowerCase();
      return (this.plugin.getNodeLists?.() || [])
        .filter((list) => `${list.name} ${list.id}`.toLowerCase().includes(query))
        .slice(0, limit)
        .map((list) => ({
          title: list.name,
          value: `list:${list.id}`,
          description: list.id,
          kind: 'value',
          selectable: true,
        }));
    }
    if (parsed.source === 'name') {
      return this.getVisibleNodeSuggestionsByName(parsed.query, limit).map((label) => ({
        title: label,
        value: `name:${label}`,
        description: '',
        kind: 'node',
        selectable: true,
      }));
    }
    if (parsed.source === 'property') {
      const propertyKey = String(parsed.parsedGroup?.propertyKey || '')
        .trim()
        .toLowerCase();
      if (propertyKey === 'property' && !String(parsed.query || '').trim()) {
        const propertyKeys = this.plugin.getGroupPropertyKeySuggestions('', limit);
        return propertyKeys.map((propertyName) => ({
          title: `[${propertyName}]:`,
          value: `[${propertyName}]:`,
          description: '',
          kind: 'value',
          selectable: true,
        }));
      }
      if (!propertyKey) return [];
      const values = this.plugin.getGroupValueSuggestions(
        'property',
        parsed.query,
        propertyKey,
        limit
      );
      return values.map((value) => ({
        title: value,
        value: `[${propertyKey}]:${value}`,
        description: '',
        kind: 'value',
        selectable: true,
      }));
    }

    if (parsed.source === 'ext') {
      const values = this.plugin.getGroupValueSuggestions('ext', parsed.query, '', limit);
      return values.map((value) => ({
        title: value === 'other' ? 'Other' : `.${value}`,
        value: `file-type:${value}`,
        description: value === 'other' ? 'file-type:other' : '',
        kind: 'value',
        selectable: true,
      }));
    }

    if (!['path', 'file', 'tag', 'section'].includes(parsed.source)) return [];
    const values = this.plugin.getGroupValueSuggestions(parsed.source, parsed.query, '', limit);
    return values.map((value) => ({
      title: value,
      value: `${parsed.source}:${value}`,
      description: '',
      kind: 'value',
      selectable: true,
    }));
  }

  getQuerySuggestionPack(rawQueryText, options = {}) {
    const allowName = options.allowName === true;
    const showTypeSuggestionsWhenTyping = options.showTypeSuggestionsWhenTyping === true;
    const implicitSource = String(options.implicitSource || '');
    const limit = Number.isFinite(options.limit) ? Number(options.limit) : Number.POSITIVE_INFINITY;
    const parsed = this.parseDropdownQuery(rawQueryText, {
      allowName,
      implicitSource,
    });

    if (!parsed.hasExplicitSource) {
      if (!parsed.query) {
        return {
          items: this.getQueryTypeSuggestions(rawQueryText, {
            allowName,
            implicitSource,
            showWhenTyping: true,
          }),
          menuTitle: 'Search options',
        };
      }
      if (!showTypeSuggestionsWhenTyping) return { items: [], menuTitle: '' };
      const propertyPrefixItems = this.getQueryPropertyPrefixSuggestions(rawQueryText, limit);
      if (propertyPrefixItems.length > 0) {
        return { items: propertyPrefixItems, menuTitle: 'Search options' };
      }
      return {
        items: this.getQueryTypeSuggestions(rawQueryText, {
          allowName,
          implicitSource,
          showWhenTyping: true,
        }),
        menuTitle: 'Search options',
      };
    }
    return { items: this.getQueryValueSuggestions(parsed, limit), menuTitle: '' };
  }

  getSearchSuggestionPack(rawQueryText, limit = Number.POSITIVE_INFINITY) {
    const normalized = this.normalizeSearchInput(rawQueryText);
    const pack = this.getQuerySuggestionPack(normalized, {
      allowName: true,
      implicitSource: 'name',
      showTypeSuggestionsWhenTyping: false,
      limit,
    });
    const parsed = this.parseSearchQuery(normalized);
    if (parsed.source === 'name' && parsed.query) {
      const q = parsed.query.trim().toLowerCase();
      if ('file-type:'.startsWith(q) || q === 'ext' || q === 'ext:') {
        const hasSource = pack.items.some((item) => item.value === 'file-type:');
        if (!hasSource) {
          return {
            ...pack,
            items: [
              ...pack.items,
              {
                title: 'file-type:',
                value: 'file-type:',
                description: 'match file type / extension',
                kind: 'source',
                selectable: true,
              },
            ],
          };
        }
      }
    }
    return pack;
  }

  getGroupQuerySuggestions(queryText = '') {
    return this.getQuerySuggestionPack(queryText, {
      allowName: true,
      implicitSource: '',
      showTypeSuggestionsWhenTyping: true,
      limit: 2000,
    });
  }

  getVisibleNodeSuggestionsByName(query = '', limit = Number.POSITIVE_INFINITY) {
    const text = String(query || '')
      .trim()
      .toLowerCase();
    const labels = [];
    const used = new Set();
    for (const node of this.nodes) {
      const label = String(node?.label || '').trim();
      if (!label || used.has(label)) continue;
      used.add(label);
      labels.push(label);
    }
    labels.sort((leftLabel, rightLabel) => leftLabel.localeCompare(rightLabel));
    const filtered = [];
    for (const label of labels) {
      if (filtered.length >= limit) break;
      if (!text || label.toLowerCase().includes(text)) filtered.push(label);
    }
    return filtered;
  }

  getBestMatchingNodeByName(queryText) {
    const query = String(queryText || '')
      .trim()
      .toLowerCase();
    if (!query) return null;
    let bestStartsWithNode = null;
    let bestStartsWithLabel = '';
    let bestContainsNode = null;
    let bestContainsLabel = '';
    for (const node of this.nodes) {
      const label = String(node.label || '').toLowerCase();
      if (!label) continue;
      if (label === query) return node;
      if (label.startsWith(query)) {
        if (!bestStartsWithNode || label.localeCompare(bestStartsWithLabel) < 0) {
          bestStartsWithNode = node;
          bestStartsWithLabel = label;
        }
        continue;
      }
      if (label.includes(query)) {
        if (!bestContainsNode || label.localeCompare(bestContainsLabel) < 0) {
          bestContainsNode = node;
          bestContainsLabel = label;
        }
      }
    }
    return bestStartsWithNode || bestContainsNode || null;
  }

  getBestMatchingNode(queryText) {
    const parsed = this.parseSearchQuery(queryText);
    if (parsed.source !== 'name') return null;
    return this.getBestMatchingNodeByName(parsed.query);
  }

  getNodeMetaForSearch(node) {
    return this.nodeMetaById.get(node.id) || node.meta || null;
  }

  nodeMatchesSearchParsed(meta, parsed, nodeId = meta?.path) {
    if (!meta || !parsed) return false;
    if (parsed.source === 'list') {
      return nodeListContains(this.plugin.getNodeLists?.() || [], parsed.query, nodeId);
    }
    const needle = String(parsed.query || '')
      .trim()
      .toLowerCase();
    if (!needle) return false;

    const includesCI = (value) =>
      String(value || '')
        .toLowerCase()
        .includes(needle);
    if (parsed.source === 'path') return includesCI(meta.path);
    if (parsed.source === 'file') return includesCI(meta.fileName);
    if (parsed.source === 'ext') {
      const cleanNeedle = needle.replace(/^\.+/u, '');
      if (!cleanNeedle) return false;
      const fileType = String(meta.fileType || '').toLowerCase();
      if (cleanNeedle === 'other') {
        return fileType === OTHER_FILE_EXTENSION_KEY || fileType === 'other';
      }
      if (cleanNeedle === OTHER_FILE_EXTENSION_KEY) {
        return fileType === OTHER_FILE_EXTENSION_KEY;
      }
      return fileType === cleanNeedle;
    }
    if (parsed.source === 'tag')
      return Array.isArray(meta.tags) && meta.tags.some((tag) => includesCI(tag));
    if (parsed.source === 'section')
      return Array.isArray(meta.sections) && meta.sections.some((section) => includesCI(section));
    if (parsed.source === 'line') {
      this.plugin.requestNoteLines?.();
      return lineQueryMatches(meta.lines, parsed.query);
    }
    if (parsed.source === 'property') {
      const key = String(parsed.parsedGroup?.propertyKey || '')
        .trim()
        .toLowerCase();
      if (!key) return false;
      const values = meta.properties instanceof Map ? meta.properties.get(key) : null;
      return Array.isArray(values) && values.some((value) => includesCI(value));
    }
    return false;
  }

  getMatchedNodeIdsForParsedSearch(parsed) {
    const matches = new Set();
    if (!parsed) return matches;
    const queryText = String(parsed.query || '')
      .trim()
      .toLowerCase();
    if (!queryText) return matches;

    if (parsed.source === 'name') {
      for (const node of this.nodes) {
        if (
          String(node.label || '')
            .toLowerCase()
            .includes(queryText)
        )
          matches.add(node.id);
      }
      return matches;
    }

    for (const node of this.nodes) {
      const meta = this.getNodeMetaForSearch(node);
      if (!meta) continue;
      if (this.nodeMatchesSearchParsed(meta, parsed, node.id)) matches.add(node.id);
    }
    return matches;
  }

  syncSearchMatchesLive() {
    const rawText = this.searchInputEl ? this.searchInputEl.value : this.searchInputValue;
    const parsed = this.parseSearchQuery(rawText);
    if (!parsed.query || (parsed.source === 'name' && this.searchMode === 'filter')) {
      this.searchMatchedNodeIds = new Set();
      this.markSearchVisibilityDirty();
      return;
    }
    this.searchMatchedNodeIds = this.getMatchedNodeIdsForParsedSearch(parsed);
    this.markSearchVisibilityDirty();
  }

  commitSearchSelectionFromInput(rawText) {
    const text = this.normalizeSearchInput(rawText);
    this.searchInputValue = text;
    if (this.searchInputEl) this.searchInputEl.value = text;
    const parsed = this.parseSearchQuery(text);
    if (!parsed.query) {
      this.searchSelectedNodeId = null;
      this.searchMatchedNodeIds = new Set();
      this.markSearchVisibilityDirty();
      this.syncSearchClearButtonVisibility();
      return;
    }
    if (parsed.source === 'name' && this.searchMode === 'filter') {
      this.searchMatchedNodeIds = new Set();
      const bestNode = this.getBestMatchingNodeByName(parsed.query);
      if (!bestNode) {
        this.searchSelectedNodeId = null;
        this.markSearchVisibilityDirty();
        this.syncSearchClearButtonVisibility();
        return;
      }
      this.applySearchSelectionFromNode(bestNode, { forceSource: 'name' });
      this.syncSearchClearButtonVisibility();
      return;
    }
    this.searchSelectedNodeId = null;
    this.searchMatchedNodeIds = this.getMatchedNodeIdsForParsedSearch(parsed);
    this.markSearchVisibilityDirty();
    this.syncSearchClearButtonVisibility();
  }

  getSearchHighlightNodeIds() {
    if (this.searchMatchedNodeIds instanceof Set && this.searchMatchedNodeIds.size > 0) {
      return this.searchMatchedNodeIds;
    }
    return null;
  }

  applySearchSelectionFromNode(node, options = {}) {
    if (!node) return;
    this.searchMatchedNodeIds = new Set();
    this.searchSelectedNodeId = node.id;
    this.focusNodeId = node.id;
    this.focusProgress = 1;
    const parsed = this.parseSearchQuery(
      this.searchInputEl ? this.searchInputEl.value : this.searchInputValue
    );
    const forcedSource = options && options.forceSource === 'name' ? 'name' : '';
    const prefix = forcedSource
      ? `${forcedSource}:`
      : parsed.hasExplicitSource
        ? `${parsed.source}:`
        : '';
    this.searchInputValue = prefix
      ? `${prefix}${String(node.label || '')}`
      : String(node.label || '');
    if (this.searchInputEl) this.searchInputEl.value = this.searchInputValue;
    this.syncSearchMatchesLive();
    if (this.searchMode === 'find') this.searchMatchedNodeIds.add(node.id);
    this.syncSearchClearButtonVisibility();
    this.plugin.schedulePersist(250, { layout: false });
  }

  syncSearchClearButtonVisibility() {
    if (!this.searchClearButtonEl) return;
    const textFromInput = this.searchInputEl ? this.searchInputEl.value : '';
    const effectiveText = String(textFromInput || this.searchInputValue || '').trim();
    const hasText = this.parseSearchQuery(effectiveText).query.length > 0;
    this.searchClearButtonEl.toggleClass('is-visible', hasText);
    this.searchClearButtonEl.disabled = !hasText;
  }

  markGraphVisibilityDirty() {
    this.physicsVisibilityDirty = true;
    this.physicsVisibilityCache = null;
    this.visibilityGraphVersion += 1;
    this.filterVisibilityCache.queryRuleVisibleGraphVersion = -1;
    this.filterVisibilityCache.queryRuleVisibleNodeIds = null;
    this.filterVisibilityCache.finalVisibleKey = '';
    this.filterVisibilityCache.finalVisibleNodeIds = null;
  }

  markSearchVisibilityDirty() {
    this.physicsVisibilityDirty = true;
    this.requestFrame();
    this.physicsVisibilityCache = null;
    this.visibilitySearchVersion += 1;
    this.filterVisibilityCache.searchVisibleVersion = -1;
    this.filterVisibilityCache.searchVisibleNodeIds = null;
    this.filterVisibilityCache.finalVisibleKey = '';
    this.filterVisibilityCache.finalVisibleNodeIds = null;
  }

  markQueryRuleVisibilityDirty() {
    this.queryRuleSignatures = null;
    this.physicsVisibilityDirty = true;
    this.requestFrame();
    this.physicsVisibilityCache = null;
    this.filterVisibilityCache.parsedRulesSignature = '';
    this.filterVisibilityCache.parsedBlacklistRules = [];
    this.filterVisibilityCache.parsedIncludeRuleSets = [];
    this.filterVisibilityCache.queryRuleVisibleGraphVersion = -1;
    this.filterVisibilityCache.queryRuleVisibleRulesSignature = '';
    this.filterVisibilityCache.queryRuleVisibleNodeIds = null;
    this.filterVisibilityCache.finalVisibleKey = '';
    this.filterVisibilityCache.finalVisibleNodeIds = null;
    this.refreshQueryRuleCounts();
  }

  getActiveQueryRuleSignature() {
    const mode = this.ignoreHiddenGroups ? 'physics' : 'drawing';
    this.queryRuleSignatures ||= {};
    if (this.queryRuleSignatures[mode] !== undefined) return this.queryRuleSignatures[mode];
    const serializeRules = (rules) => {
      if (!Array.isArray(rules) || rules.length === 0) return '';
      const parts = [];
      for (const rule of rules) {
        if (!rule || typeof rule !== 'object') continue;
        const id = String(rule.id || '').trim();
        const query = String(rule.query || '').trim();
        const enabled = rule.enabled !== false ? '1' : '0';
        parts.push(`${id}|${enabled}|${query}`);
      }
      return parts.join('||');
    };
    const blacklistRules = this.plugin?.data?.blacklist;
    const whitelistRules = this.plugin?.data?.whitelist;
    const hiddenGroups = this.ignoreHiddenGroups
      ? []
      : (this.plugin?.data?.groups || []).filter((group) => group?.hidden);
    const groupOnly = this.plugin.getSettings().show_only_groups ? this.plugin.data.groups : [];
    return (this.queryRuleSignatures[mode] =
      `b:${serializeRules(blacklistRules)}##w:${serializeRules(whitelistRules)}##h:${serializeRules(hiddenGroups)}##g:${serializeRules(groupOnly)}`);
  }

  getFilterNodeId() {
    if (this.searchMode !== 'filter') return null;
    if (this.getEffectiveSearchSource() !== 'name') return null;
    const rawText = this.searchInputEl ? this.searchInputEl.value : this.searchInputValue;
    const parsed = this.parseSearchQuery(rawText);
    if (parsed.query) {
      const liveBestNode = this.getBestMatchingNodeByName(parsed.query);
      if (liveBestNode) return liveBestNode.id;
    }
    return this.searchSelectedNodeId || null;
  }

  getFilterNodeIds() {
    const id = this.getFilterNodeId();
    if (!id) return new Set();
    const selected = this.nodes.find((node) => node.id === id);
    if (!selected) return new Set();
    const label = String(selected.label || '').toLowerCase();
    return new Set(
      this.nodes
        .filter((node) => String(node.label || '').toLowerCase() === label)
        .map((node) => node.id)
    );
  }

  getSearchSelectedFocusNodeId() {
    if (!this.searchSelectedNodeId) return null;
    return this.nodeById.has(this.searchSelectedNodeId) ? this.searchSelectedNodeId : null;
  }

  exportVisibleIds() {
    const visible = this.getFilterVisibleNodeIds();
    return new Set(
      this.nodes.filter((node) => !visible || visible.has(node.id)).map((node) => node.id)
    );
  }

  // Evaluate saved filters without loading another layout into the live workspace.
  savedLayoutExportView(layout) {
    const plugin = Object.create(this.plugin, {
      data: { value: layout, writable: true, configurable: true },
    });
    plugin.noteLinesWanted = false;
    let checkedLines = false;
    plugin.requestNoteLines = () => {
      if (checkedLines) return;
      if (
        !plugin.app.vault.getMarkdownFiles().every((file) => {
          const cached = plugin.noteLines?.get(file.path);
          return cached && cached.mtime === file.stat?.mtime;
        })
      )
        throw new Error('Open the layout and let its line filters finish indexing before export.');
      checkedLines = true;
    };
    const preview = new GraphFrontierView(this.leaf, plugin);
    preview.subgraphScope = null;
    preview.restoreLayoutViewState();
    const raw = plugin.collectGraphData();
    preview.canonicalGraphData = raw;
    const projected = projectSubgraphs(raw, layout.subgraphs);
    preview.syncGraphRuntimeState(projected);
    preview.syncSearchMatchesLive();
    return preview;
  }

  getFilterVisibleNodeIds() {
    return growVisibleNodeIds(this, this.getRuleAndSearchVisibleNodeIds());
  }

  getRuleAndSearchVisibleNodeIds() {
    if (this.plugin.data.subgraphs?.length || this.subgraphScope)
      return this.getSubgraphFilterVisibleNodeIds();
    const queryRuleVisibleNodeIds = this.getQueryRuleVisibleNodeIds();
    const searchVisibleNodeIds = this.getSearchModeVisibleNodeIds();
    const activeRuleSignature = this.filterVisibilityCache.queryRuleVisibleRulesSignature || '';
    const finalKey = [
      this.visibilityGraphVersion,
      this.visibilitySearchVersion,
      activeRuleSignature,
      queryRuleVisibleNodeIds instanceof Set ? 'q:1' : 'q:0',
      searchVisibleNodeIds instanceof Set ? 's:1' : 's:0',
    ].join('|');
    if (this.filterVisibilityCache.finalVisibleKey === finalKey) {
      return this.filterVisibilityCache.finalVisibleNodeIds;
    }

    let finalVisibleNodeIds = null;
    if (!(queryRuleVisibleNodeIds instanceof Set) && !(searchVisibleNodeIds instanceof Set)) {
      finalVisibleNodeIds = null;
    } else if (!(queryRuleVisibleNodeIds instanceof Set)) {
      finalVisibleNodeIds = searchVisibleNodeIds;
    } else if (!(searchVisibleNodeIds instanceof Set)) {
      finalVisibleNodeIds = queryRuleVisibleNodeIds;
    } else {
      const combined = new Set();
      for (const nodeId of queryRuleVisibleNodeIds) {
        if (searchVisibleNodeIds.has(nodeId)) combined.add(nodeId);
      }
      finalVisibleNodeIds = combined;
    }
    if (finalVisibleNodeIds instanceof Set && this.plugin.data.dark_energy?.length) {
      finalVisibleNodeIds = new Set(finalVisibleNodeIds);
      for (const item of this.plugin.data.dark_energy) finalVisibleNodeIds.add(item.id);
    }
    if (this.apiVisibleNodeIds instanceof Set) {
      finalVisibleNodeIds = new Set(
        [...this.apiVisibleNodeIds].filter(
          (id) =>
            this.nodeById.has(id) &&
            (!(finalVisibleNodeIds instanceof Set) || finalVisibleNodeIds.has(id))
        )
      );
    }
    this.filterVisibilityCache.finalVisibleKey = finalKey;
    this.filterVisibilityCache.finalVisibleNodeIds = finalVisibleNodeIds;
    return finalVisibleNodeIds;
  }

  getSubgraphFilterVisibleNodeIds() {
    const key = `${this.visibilityGraphVersion}|${this.visibilitySearchVersion}|${this.getActiveQueryRuleSignature()}`;
    if (this.subgraphFilterKey === key && this.subgraphFilterApiIds === this.apiVisibleNodeIds)
      return this.subgraphFilterIds;
    const groups = this.plugin.data.subgraphs;
    const parents = hierarchy(groups);
    const raw = this.canonicalGraphData || { nodes: [], edges: [] };
    const nodes = new Map([...raw.nodes, ...subgraphNodes(groups)].map((node) => [node.id, node]));
    const blacklist = this.getBlockingQueryRules();
    const includeSets = this.getIncludeRuleSets();
    const included = (node) => includeSets.every((rules) => matches(node, rules));
    const matches = (node, rules) =>
      rules.some((rule) => this.nodeMatchesParsedGroup(node.meta || {}, rule, node));
    const blockedGroups = new Set(
      groups.filter((group) => matches(nodes.get(group.id), blacklist)).map((group) => group.id)
    );
    const blocked = (node) => {
      if (!node.meta?.darkEnergy && matches(node, blacklist)) return true;
      for (let parent = parents.get(node.id); parent; parent = parents.get(parent))
        if (blockedGroups.has(parent)) return true;
      return false;
    };
    const representative = (id) => projectNodeId(id, parents, this.subgraphScope?.id || null);
    const parsed = this.parseSearchQuery(this.searchInputEl?.value || this.searchInputValue);
    const api = this.apiVisibleNodeIds;
    const eligible = new Set();
    for (const node of nodes.values()) {
      if (node.meta?.subgraph || blocked(node) || (!node.meta?.darkEnergy && !included(node)))
        continue;
      const projectedId = representative(node.id);
      if (api && !api.has(node.id) && !api.has(projectedId)) continue;
      eligible.add(node.id);
    }
    const baseProjection = projectSubgraphs(
      {
        ...raw,
        edges: raw.edges.filter((edge) => eligible.has(edge.source) && eligible.has(edge.target)),
      },
      groups,
      this.subgraphScope?.id
    );
    let search = null;
    if (this.searchMode === 'filter' && parsed.query) {
      if (parsed.source === 'name') {
        const centers = this.getFilterNodeIds();
        search = new Set(centers);
        for (const edge of baseProjection.edges) {
          if (centers.has(edge.source)) search.add(edge.target);
          if (centers.has(edge.target)) search.add(edge.source);
        }
      } else search = this.searchMatchedNodeIds || new Set();
    }
    this.filterVisibilityCache.searchVisibleVersion = this.visibilitySearchVersion;
    this.filterVisibilityCache.searchVisibleNodeIds = search;
    const allowed = new Set();
    const visible = new Set();
    for (const id of eligible) {
      const node = nodes.get(id);
      const projectedId = representative(id);
      if (search && !search.has(node.id) && !search.has(projectedId)) {
        if (
          !node.meta?.darkEnergy &&
          (parsed.source === 'name' ||
            !this.nodeMatchesSearchParsed(node.meta || {}, parsed, node.id))
        )
          continue;
      }
      allowed.add(node.id);
      if (this.nodeById.has(node.id)) visible.add(node.id);
      for (let parent = parents.get(node.id); parent; parent = parents.get(parent))
        if (this.nodeById.has(parent)) visible.add(parent);
    }
    for (const node of nodes.values()) {
      if (!node.meta?.subgraph || !this.nodeById.has(node.id) || blocked(node)) continue;
      const empty = !node.meta.subgraph.members.length;
      if (
        ((!blacklist.length && !includeSets.length && !api && !search) ||
          (includeSets.length
            ? included(node)
            : empty || api?.has(node.id) || search?.has(node.id))) &&
        (!api || api.has(node.id)) &&
        (!search || search.has(node.id))
      )
        visible.add(node.id);
    }
    // Project only eligible original links: a hidden note cannot leak a relationship
    // through the otherwise-visible container of another matching member.
    const projected = projectSubgraphs(
      {
        ...raw,
        edges: raw.edges.filter((edge) => allowed.has(edge.source) && allowed.has(edge.target)),
      },
      groups,
      this.subgraphScope?.id
    );
    for (const node of this.nodes) node.degree = 0;
    const { nextEdges, nextNeighborsById } = this.buildNextEdgesAndNeighbors(
      projected.edges,
      this.nodeById,
      this.nodes
    );
    this.edges = nextEdges;
    this.neighborsById = nextNeighborsById;
    this.subgraphFilterKey = key;
    this.subgraphFilterApiIds = api;
    this.subgraphFilterIds = visible;
    return visible;
  }

  getSearchModeVisibleNodeIds() {
    if (this.filterVisibilityCache.searchVisibleVersion === this.visibilitySearchVersion) {
      return this.filterVisibilityCache.searchVisibleNodeIds;
    }

    let visibleNodeIds;
    if (this.searchMode !== 'filter') {
      this.filterVisibilityCache.searchVisibleVersion = this.visibilitySearchVersion;
      this.filterVisibilityCache.searchVisibleNodeIds = null;
      return null;
    }

    const rawText = this.searchInputEl ? this.searchInputEl.value : this.searchInputValue;
    const parsed = this.parseSearchQuery(rawText);
    if (!parsed.query) {
      this.filterVisibilityCache.searchVisibleVersion = this.visibilitySearchVersion;
      this.filterVisibilityCache.searchVisibleNodeIds = null;
      return null;
    }

    if (parsed.source === 'name') {
      const centers = this.getFilterNodeIds();
      visibleNodeIds = new Set(centers);
      for (const id of centers) {
        const neighbors = this.neighborsById.get(id);
        if (neighbors) for (const nodeId of neighbors) visibleNodeIds.add(nodeId);
      }
    } else if (this.searchMatchedNodeIds instanceof Set) {
      visibleNodeIds = this.searchMatchedNodeIds;
    } else {
      visibleNodeIds = new Set();
    }

    this.filterVisibilityCache.searchVisibleVersion = this.visibilitySearchVersion;
    this.filterVisibilityCache.searchVisibleNodeIds = visibleNodeIds;
    return visibleNodeIds;
  }

  getQueryRuleVisibleNodeIds() {
    const ruleSignature = this.getActiveQueryRuleSignature();
    const canReuseVisibleSet =
      this.filterVisibilityCache.queryRuleVisibleGraphVersion === this.visibilityGraphVersion &&
      this.filterVisibilityCache.queryRuleVisibleRulesSignature === ruleSignature;
    if (canReuseVisibleSet) {
      return this.filterVisibilityCache.queryRuleVisibleNodeIds;
    }

    const cache = this.filterVisibilityCache;
    if (cache.parsedRulesSignature !== ruleSignature) {
      cache.parsedBlacklistRules = this.getBlockingQueryRules();
      cache.parsedIncludeRuleSets = this.getIncludeRuleSets();
      cache.parsedRulesSignature = ruleSignature;
    }

    const blacklistRules = cache.parsedBlacklistRules;
    const includeSets = cache.parsedIncludeRuleSets;
    let visibleNodeIds = null;
    if (blacklistRules.length || includeSets.length) {
      visibleNodeIds = new Set();
      for (const node of this.nodes) {
        const meta = this.nodeMetaById.get(node.id) || node.meta || null;
        // A node without metadata matches no rule, so only Include only sets can hide it.
        if (
          meta
            ? this.nodePassesQueryRules(node, meta, blacklistRules, includeSets)
            : !includeSets.length
        )
          visibleNodeIds.add(node.id);
      }
    }
    cache.queryRuleVisibleGraphVersion = this.visibilityGraphVersion;
    cache.queryRuleVisibleRulesSignature = ruleSignature;
    cache.queryRuleVisibleNodeIds = visibleNodeIds;
    return visibleNodeIds;
  }

  // Include only rules, and with Show only groups the group queries: a visible node matches
  // one rule of every such set.
  getIncludeRuleSets() {
    return [
      this.getCompleteQueryRulesByKey('whitelist'),
      this.plugin.getSettings().show_only_groups ? this.getCompleteQueryRulesByKey('groups') : [],
    ].filter((rules) => rules.length);
  }

  nodePassesQueryRules(node, meta, blockingRules, includeSets) {
    const matches = (rules) => rules.some((rule) => this.nodeMatchesParsedGroup(meta, rule, node));
    return !matches(blockingRules) && includeSets.every(matches);
  }

  // Hidden groups block their nodes exactly like blacklist rules.
  getBlockingQueryRules() {
    const blacklist = this.getCompleteQueryRulesByKey('blacklist');
    if (this.ignoreHiddenGroups) return blacklist;
    return [
      ...blacklist,
      ...this.getCompleteQueryRulesByKey('groups', (group) => group.hidden === true),
    ];
  }

  // Hide mode removes hidden groups from drawing and interaction but keeps them in physics.
  isGroupHideModeActive() {
    return (
      this.plugin.getSettings().group_hide_mode === 'hide' &&
      !this.plugin.data.subgraphs?.length &&
      !this.subgraphScope &&
      (this.plugin.data.groups || []).some((group) => group?.hidden === true)
    );
  }

  // Physics visibility: the drawing pipeline without hidden groups, with its own cache.
  getPhysicsVisibleNodeIds() {
    if (!this.isGroupHideModeActive()) return this.getFilterVisibleNodeIds();
    const drawingCache = this.filterVisibilityCache;
    if (!this.physicsVisibilityCache) {
      this.physicsVisibilityCache = {
        parsedRulesSignature: '',
        parsedBlacklistRules: [],
        parsedIncludeRuleSets: [],
        queryRuleVisibleGraphVersion: -1,
        queryRuleVisibleRulesSignature: '',
        queryRuleVisibleNodeIds: null,
        searchVisibleVersion: -1,
        searchVisibleNodeIds: null,
        finalVisibleKey: '',
        finalVisibleNodeIds: null,
      };
    }
    this.filterVisibilityCache = this.physicsVisibilityCache;
    this.ignoreHiddenGroups = true;
    try {
      return this.getFilterVisibleNodeIds();
    } finally {
      this.ignoreHiddenGroups = false;
      this.filterVisibilityCache = drawingCache;
    }
  }

  getCompleteQueryRulesByKey(ruleKey, include = null) {
    const rawRules = Array.isArray(this.plugin.data?.[ruleKey]) ? this.plugin.data[ruleKey] : [];
    const parsedRules = [];
    for (const rawRule of rawRules) {
      if (!rawRule || (include ? !include(rawRule) : rawRule.enabled === false)) continue;
      const queryText = String(rawRule.query || '').trim();
      if (!queryText) continue;
      const parsed = this.plugin.parseGroupQuery(queryText);
      if (!parsed || !String(parsed.value || '').trim()) continue;
      parsedRules.push(parsed);
    }
    return parsedRules;
  }

  isSearchFilled() {
    const rawText = this.searchInputEl ? this.searchInputEl.value : this.searchInputValue;
    const parsed = this.parseSearchQuery(rawText);
    return parsed.query.length > 0;
  }

  getFindFocusNodeId() {
    if (this.searchMode !== 'find') return null;
    const selectedFocusNodeId = this.getSearchSelectedFocusNodeId();
    if (selectedFocusNodeId) return selectedFocusNodeId;
    if (this.getEffectiveSearchSource() !== 'name') return null;
    return this.searchSelectedNodeId || null;
  }

  getActiveFocusNodeId() {
    const selectedFocusNodeId = this.getSearchSelectedFocusNodeId();
    if (selectedFocusNodeId) return selectedFocusNodeId;
    const filterFocusNodeId = this.getFilterNodeId();
    if (filterFocusNodeId) return filterFocusNodeId;
    const findFocusNodeId = this.getFindFocusNodeId();
    if (findFocusNodeId) return findFocusNodeId;
    return null;
  }

  // Shared input suggestion popup used by both search and group editor inputs.
  showInputSuggestMenu(inputEl, suggestions, onSelect, meta = {}) {
    this.closeInputSuggestMenu(this.inputSuggestInputEl !== inputEl);
    if (!inputEl || !Array.isArray(suggestions) || suggestions.length === 0) return;

    const normalizedSuggestions = [];
    for (const rawSuggestion of suggestions) {
      if (typeof rawSuggestion === 'string') {
        const textValue = String(rawSuggestion || '').trim();
        if (!textValue) continue;
        normalizedSuggestions.push({
          title: textValue,
          value: textValue,
          description: '',
          selectable: true,
          kind: 'default',
        });
        continue;
      }

      const titleText = String(rawSuggestion?.title || rawSuggestion?.value || '').trim();
      const valueText = String(rawSuggestion?.value || rawSuggestion?.title || '').trim();
      if (!titleText || !valueText) continue;
      const onAction =
        rawSuggestion && typeof rawSuggestion.onAction === 'function'
          ? rawSuggestion.onAction
          : null;
      normalizedSuggestions.push({
        title: titleText,
        value: valueText,
        description: String(rawSuggestion?.description || '').trim(),
        selectable: rawSuggestion?.selectable !== false,
        kind: String(rawSuggestion?.kind || 'default'),
        ...(meta.multiSelect
          ? {
              extension: rawSuggestion.extension,
              filterKey: rawSuggestion.filterKey,
              count: rawSuggestion.count,
              isChecked: rawSuggestion.isChecked,
              onOnly: typeof rawSuggestion?.onOnly === 'function' ? rawSuggestion.onOnly : null,
            }
          : {}),
        onAction,
        actionLabel: onAction ? String(rawSuggestion?.actionLabel || '').trim() || 'x' : '',
        actionTitle: onAction ? String(rawSuggestion?.actionTitle || '').trim() : '',
      });
    }
    if (normalizedSuggestions.length <= 0) return;

    const ownerDocument = inputEl.ownerDocument || this.contentEl.ownerDocument;
    const ownerWindow = ownerDocument.defaultView || this.contentEl.win;
    if (!ownerDocument || !ownerWindow || !ownerDocument.body) return;
    const viewport = meta.matchInputWidth ? ownerWindow.visualViewport : null;

    const menuEl = ownerDocument.createElement('div');
    menuEl.className = 'graphfrontier-input-menu';
    menuEl.setAttribute('role', 'listbox');
    if (meta.matchInputWidth) menuEl.classList.add('graphfrontier-input-menu-match-width');
    let listEl = menuEl;
    let controlsEl = null;
    if (meta.multiSelect) {
      menuEl.classList.add('graphfrontier-input-menu-multi');
      menuEl.setAttribute('role', 'group');
      controlsEl = ownerDocument.createElement('div');
      controlsEl.className = 'graphfrontier-input-menu-controls';
      menuEl.appendChild(controlsEl);
      listEl = ownerDocument.createElement('div');
      listEl.className = 'graphfrontier-input-menu-list';
      listEl.setAttribute('role', 'listbox');
      listEl.setAttribute('aria-multiselectable', 'true');
      menuEl.appendChild(listEl);
    }

    if (meta && typeof meta.title === 'string' && meta.title.trim()) {
      const headerEl = ownerDocument.createElement('div');
      headerEl.className = 'graphfrontier-input-menu-header';
      headerEl.textContent = meta.title.trim();
      listEl.appendChild(headerEl);
    }

    const selectableEntries = [];
    const syncChecks = () => {
      for (const { itemEl, suggestion, checkbox } of selectableEntries) {
        if (!checkbox) continue;
        checkbox.checked = !!suggestion.isChecked();
        itemEl.setAttribute('aria-selected', String(checkbox.checked));
      }
    };
    const select = (value, suggestion) => {
      onSelect(value, suggestion);
      if (meta.multiSelect) syncChecks();
      else this.closeInputSuggestMenu();
    };
    for (const suggestion of normalizedSuggestions) {
      const isBulk = meta.multiSelect && suggestion.kind === 'bulk';
      const itemEl = ownerDocument.createElement(isBulk ? 'button' : 'div');
      itemEl.className = isBulk
        ? 'graphfrontier-sidepanel-toggle graphfrontier-sidepanel-inline-toggle graphfrontier-input-menu-bulk'
        : 'graphfrontier-input-menu-item';
      if (isBulk) {
        itemEl.setAttribute('type', 'button');
        if (!suggestion.selectable) itemEl.disabled = true;
      } else {
        itemEl.setAttribute('role', 'option');
      }
      const hasAction = typeof suggestion.onAction === 'function';
      let checkbox = null;
      if (meta.multiSelect && typeof suggestion.isChecked === 'function') {
        itemEl.classList.add('graphfrontier-input-menu-check-item');
        checkbox = ownerDocument.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.tabIndex = -1;
        checkbox.setAttribute('aria-label', suggestion.title);
        checkbox.addEventListener('click', (event) => {
          event.stopPropagation();
          if (event.altKey && typeof suggestion.onOnly === 'function') {
            event.preventDefault();
            suggestion.onOnly(suggestion);
            syncChecks();
          }
        });
        checkbox.addEventListener('change', () => select(String(suggestion.value), suggestion));
        itemEl.appendChild(checkbox);
      }

      let textContainerEl = itemEl;
      if (hasAction) {
        itemEl.classList.add('graphfrontier-suggestion-with-action');
        textContainerEl = ownerDocument.createElement('div');
        textContainerEl.className = 'graphfrontier-suggestion-text';
        itemEl.appendChild(textContainerEl);
      }

      const mainTextEl = ownerDocument.createElement('div');
      mainTextEl.className = 'graphfrontier-input-menu-main';
      mainTextEl.textContent = suggestion.title;
      textContainerEl.appendChild(mainTextEl);

      if (suggestion.description) {
        const descEl = ownerDocument.createElement('div');
        descEl.className = 'graphfrontier-input-menu-desc';
        descEl.textContent = suggestion.description;
        textContainerEl.appendChild(descEl);
      }

      if (checkbox && typeof suggestion.onOnly === 'function') {
        const onlyBtnEl = ownerDocument.createElement('button');
        onlyBtnEl.className = 'graphfrontier-input-menu-only';
        onlyBtnEl.setAttribute('type', 'button');
        onlyBtnEl.tabIndex = -1;
        onlyBtnEl.textContent = 'Only';
        const onlyLabel = `Only ${suggestion.title}`;
        onlyBtnEl.setAttribute('aria-label', onlyLabel);
        onlyBtnEl.setAttribute('title', `${onlyLabel} (Alt-click)`);
        onlyBtnEl.addEventListener('mousedown', (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        onlyBtnEl.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          suggestion.onOnly(suggestion);
          syncChecks();
        });
        itemEl.appendChild(onlyBtnEl);
      }

      if (checkbox && suggestion.count != null) {
        const countEl = ownerDocument.createElement('span');
        countEl.className = 'graphfrontier-input-menu-count';
        countEl.textContent = String(suggestion.count);
        countEl.setAttribute('title', 'Files in the whole vault');
        itemEl.appendChild(countEl);
      }

      if (hasAction) {
        const actionBtnEl = ownerDocument.createElement('button');
        actionBtnEl.className = 'graphfrontier-group-remove';
        actionBtnEl.setAttribute('type', 'button');
        const actionTitle = suggestion.actionTitle || 'Delete';
        actionBtnEl.setAttribute('aria-label', actionTitle);
        actionBtnEl.setAttribute('title', actionTitle);
        actionBtnEl.textContent = suggestion.actionLabel || 'x';
        actionBtnEl.addEventListener('mousedown', (event) => {
          event.preventDefault();
          event.stopPropagation();
          suggestion.onAction(suggestion);
        });
        itemEl.appendChild(actionBtnEl);
      }

      if (!suggestion.selectable) {
        itemEl.classList.add('is-disabled');
        if (meta.multiSelect) {
          itemEl.addEventListener('mousedown', (event) => {
            event.preventDefault();
            event.stopPropagation();
          });
        }
      } else {
        selectableEntries.push({ itemEl, suggestion, checkbox });
        itemEl.addEventListener('mousedown', (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!meta.multiSelect) select(String(suggestion.value), suggestion);
        });
      }
      if (meta.multiSelect && suggestion.selectable) {
        itemEl.addEventListener('click', (event) => {
          if (event.target === checkbox) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.altKey && typeof suggestion.onOnly === 'function') {
            suggestion.onOnly(suggestion);
            syncChecks();
            return;
          }
          select(String(suggestion.value), suggestion);
        });
      }
      (isBulk ? controlsEl : listEl).appendChild(itemEl);
    }
    syncChecks();

    const setActiveIndex = (nextIndex) => {
      if (selectableEntries.length <= 0) return false;
      const boundedIndex =
        ((nextIndex % selectableEntries.length) + selectableEntries.length) %
        selectableEntries.length;
      for (const entry of selectableEntries) entry.itemEl.classList.remove('is-active');
      const activeEntry = selectableEntries[boundedIndex];
      if (!activeEntry) return false;
      activeEntry.itemEl.classList.add('is-active');
      if (!meta.multiSelect) activeEntry.itemEl.scrollIntoView({ block: 'nearest' });
      else if (activeEntry.itemEl.parentElement === listEl) {
        // Scroll only the options, never the popup or its pinned bulk controls.
        const itemRect = activeEntry.itemEl.getBoundingClientRect();
        const listRect = listEl.getBoundingClientRect();
        if (itemRect.top < listRect.top) listEl.scrollTop -= listRect.top - itemRect.top;
        else if (itemRect.bottom > listRect.bottom)
          listEl.scrollTop += itemRect.bottom - listRect.bottom;
      }
      return true;
    };

    const placeMenu = () => {
      if (!inputEl.isConnected || !menuEl.isConnected) {
        // A queued frame from a replaced menu must not close its replacement.
        if (this.inputSuggestMenu?.menuEl === menuEl) this.closeInputSuggestMenu();
        return;
      }

      const inputRect = inputEl.getBoundingClientRect();
      const viewportWidth = Math.max(
        1,
        viewport?.width || ownerWindow.innerWidth || ownerDocument.documentElement.clientWidth || 1
      );
      const viewportHeight = Math.max(
        1,
        viewport?.height ||
          ownerWindow.innerHeight ||
          ownerDocument.documentElement.clientHeight ||
          1
      );
      const marginPx = 8;
      const desiredWidth = meta.matchInputWidth ? inputRect.width : Math.max(inputRect.width, 320);
      const maxWidth = Math.max(meta.matchInputWidth ? 1 : 240, viewportWidth - marginPx * 2);
      const menuWidth = Math.min(desiredWidth, maxWidth);

      const minLeft = (viewport?.offsetLeft || 0) + marginPx;
      const minTop = (viewport?.offsetTop || 0) + marginPx;
      const maxLeft = Math.max(minLeft, minLeft + viewportWidth - menuWidth - marginPx * 2);
      const leftPx = Math.min(Math.max(inputRect.left, minLeft), maxLeft);

      menuEl.style.width = `${menuWidth}px`;
      menuEl.style.left = `${Math.round(leftPx)}px`;
      if (meta.multiSelect) {
        const maxBottom = minTop + viewportHeight - marginPx * 2;
        const below = Math.max(0, maxBottom - Math.max(minTop, inputRect.bottom + 4));
        const above = Math.max(0, Math.min(maxBottom, inputRect.top - 4) - minTop);
        const desiredHeight = Math.min(
          248,
          listEl.scrollHeight + controlsEl.offsetHeight + 8 || 248
        );
        const useBelow = below >= desiredHeight || below >= above;
        const available = useBelow ? below : above;
        menuEl.style.maxHeight = `${Math.min(248, available)}px`;
        const menuHeight = Math.min(menuEl.offsetHeight, 248, available);
        const top = useBelow ? inputRect.bottom + 4 : inputRect.top - menuHeight - 4;
        menuEl.style.top = `${Math.round(Math.max(minTop, Math.min(top, maxBottom - menuHeight)))}px`;
        return;
      }

      const menuHeight = Math.max(1, menuEl.offsetHeight);
      let topPx = inputRect.bottom + 4;
      if (topPx + menuHeight > minTop + viewportHeight - marginPx * 2) {
        topPx = Math.max(minTop, inputRect.top - menuHeight - 4);
      }
      if (meta.matchInputWidth)
        topPx = Math.max(
          minTop,
          Math.min(topPx, minTop + viewportHeight - marginPx * 2 - menuHeight)
        );
      menuEl.style.top = `${Math.round(topPx)}px`;
    };

    ownerDocument.body.appendChild(menuEl);
    placeMenu();
    ownerWindow.requestAnimationFrame(placeMenu);

    const closeHandler = (event) => {
      if (!this.inputSuggestMenu || !this.inputSuggestMenu.menuEl) return;
      const eventTarget = event.target;
      if (!eventTarget) return;
      if (this.inputSuggestMenu.menuEl.contains(eventTarget)) return;
      if (inputEl.contains(eventTarget)) return;
      if (meta.multiSelect && meta.clearButtonEl?.contains(eventTarget)) return;
      this.closeInputSuggestMenu();
    };

    const repositionHandler = () => {
      placeMenu();
    };

    ownerDocument.addEventListener('mousedown', closeHandler, true);
    ownerDocument.addEventListener('scroll', repositionHandler, true);
    ownerWindow.addEventListener('resize', repositionHandler, true);
    viewport?.addEventListener('resize', repositionHandler);
    viewport?.addEventListener('scroll', repositionHandler);

    this.inputSuggestMenu = {
      menuEl,
      onSelect: select,
      onClose: meta.onClose,
      multiSelect: !!meta.multiSelect,
      ownerDocument,
      ownerWindow,
      viewport,
      closeHandler,
      repositionHandler,
      selectableEntries,
      activeIndex: selectableEntries.length > 0 ? 0 : -1,
      setActiveIndex,
    };
    if (this.inputSuggestMenu.activeIndex >= 0) {
      this.inputSuggestMenu.setActiveIndex(this.inputSuggestMenu.activeIndex);
    }
    this.inputSuggestInputEl = inputEl;
  }

  closeInputSuggestMenu(notify = true) {
    if (!this.inputSuggestMenu) return;
    const { ownerDocument, ownerWindow, viewport, closeHandler, repositionHandler, onClose } =
      this.inputSuggestMenu;
    viewport?.removeEventListener('resize', repositionHandler);
    viewport?.removeEventListener('scroll', repositionHandler);
    if (ownerDocument && closeHandler) {
      ownerDocument.removeEventListener('mousedown', closeHandler, true);
    }
    if (ownerDocument && repositionHandler) {
      ownerDocument.removeEventListener('scroll', repositionHandler, true);
    }
    if (ownerWindow && repositionHandler) {
      ownerWindow.removeEventListener('resize', repositionHandler, true);
    }
    if (this.inputSuggestMenu.menuEl && this.inputSuggestMenu.menuEl.parentElement) {
      this.inputSuggestMenu.menuEl.remove();
    }
    this.inputSuggestMenu = null;
    this.inputSuggestInputEl = null;
    if (notify && typeof onClose === 'function') onClose();
  }

  moveInputSuggestSelection(delta) {
    if (!this.inputSuggestMenu || !Array.isArray(this.inputSuggestMenu.selectableEntries)) return;
    const itemCount = this.inputSuggestMenu.selectableEntries.length;
    if (itemCount <= 0) return;
    const currentIndex = Number.isInteger(this.inputSuggestMenu.activeIndex)
      ? this.inputSuggestMenu.activeIndex
      : 0;
    const nextIndex = currentIndex + Number(delta || 0);
    this.inputSuggestMenu.activeIndex = ((nextIndex % itemCount) + itemCount) % itemCount;
    this.inputSuggestMenu.setActiveIndex(this.inputSuggestMenu.activeIndex);
  }

  selectInputSuggestActive() {
    if (!this.inputSuggestMenu || !Array.isArray(this.inputSuggestMenu.selectableEntries))
      return false;
    const itemCount = this.inputSuggestMenu.selectableEntries.length;
    if (itemCount <= 0) return false;
    const currentIndex = Number.isInteger(this.inputSuggestMenu.activeIndex)
      ? this.inputSuggestMenu.activeIndex
      : 0;
    const boundedIndex = ((currentIndex % itemCount) + itemCount) % itemCount;
    const activeEntry = this.inputSuggestMenu.selectableEntries[boundedIndex];
    if (!activeEntry || !activeEntry.suggestion) return false;
    this.inputSuggestMenu.onSelect(String(activeEntry.suggestion.value), activeEntry.suggestion);
    return true;
  }

  // Focus blending state machine for smooth highlight transitions.
  stepFocusSmoothing() {
    return stepFocusSmoothingRender(this);
  }

  // Simulation restart marker: called when settings or node positions change.
  kickLayoutSearch() {
    this.layoutEditVersion += 1;
    kickLayoutSearchPhysics(this);
    this.requestFrame();
  }

  markNodeSpatialIndexDirty() {
    this.nodeSpatialIndexVersion += 1;
  }

  getNodeSpatialIndex() {
    if (
      this.nodeSpatialIndex &&
      this.nodeSpatialIndexBuildVersion === this.nodeSpatialIndexVersion
    ) {
      return this.nodeSpatialIndex;
    }

    const cellSize = Math.max(1, Number(this.nodeSpatialIndexCellSize) || 64);
    const columns = new Map();
    for (const node of this.nodes) {
      const gx = Math.floor(node.x / cellSize);
      const gy = Math.floor(node.y / cellSize);
      let column = columns.get(gx);
      if (!column) {
        column = new Map();
        columns.set(gx, column);
      }
      let bucket = column.get(gy);
      if (!bucket) {
        bucket = [];
        column.set(gy, bucket);
      }
      bucket.push(node);
    }

    this.nodeSpatialIndex = { columns, cellSize };
    this.nodeSpatialIndexBuildVersion = this.nodeSpatialIndexVersion;
    return this.nodeSpatialIndex;
  }

  isNodeSpatialIndexFresh() {
    return (
      !!this.nodeSpatialIndex && this.nodeSpatialIndexBuildVersion === this.nodeSpatialIndexVersion
    );
  }

  warmNodeSpatialIndexIfIdle() {
    if (this.isNodeSpatialIndexFresh()) return;
    if (this.dragNodeId || this.panDrag || this.boxSelectDrag) return;
    if (!this.nodeSpatialIndex || this.layoutPaused) this.getNodeSpatialIndex();
  }

  // Groups block: color-rule rows, drag-and-drop priority, and settings persistence.
  refreshGroupVisibilityButton(rowState) {
    const label = rowState.hidden ? 'Show group nodes' : 'Hide group nodes';
    rowState.visibilityBtn.setAttribute('aria-label', label);
    rowState.visibilityBtn.setAttribute('title', `${label} (Alt-click: show only this group)`);
    rowState.visibilityBtn.setAttribute('aria-pressed', rowState.hidden ? 'true' : 'false');
    setIcon(rowState.visibilityBtn, rowState.hidden ? 'eye-off' : 'eye');
    rowState.row.toggleClass('is-hidden', !!rowState.hidden);
  }

  // Alt-click solos a group. The previous hidden set lives in the view, not in layout data:
  // solo is a temporary inspection mode, and its undo need not survive a reload.
  toggleGroupVisibility(rowState, solo = false) {
    const rows = this.groupEditorRows.filter((entry) => this.isQueryRowComplete(entry));
    if (!solo) {
      this.groupSoloState = null;
      rowState.hidden = !rowState.hidden;
    } else if (this.groupSoloState?.row === rowState) {
      const previous = this.groupSoloState.hiddenByRow;
      for (const entry of rows) entry.hidden = previous.has(entry) ? previous.get(entry) : false;
      this.groupSoloState = null;
    } else {
      const hiddenByRow =
        this.groupSoloState?.hiddenByRow || new Map(rows.map((entry) => [entry, !!entry.hidden]));
      for (const entry of rows) entry.hidden = entry !== rowState;
      this.groupSoloState = { row: rowState, hiddenByRow };
    }
    for (const entry of rows) this.refreshGroupVisibilityButton(entry);
    this.markQueryRuleVisibilityDirty();
  }

  buildGroupEditorSection(parentEl) {
    const section = parentEl.createDiv({ cls: 'graphfrontier-groups' });
    this.buildGroupHideModeToggle(section);
    this.groupSoloState = null;
    const editor = this.createQueryRowEditor(section, {
      name: 'groups',
      placeholder: 'Enter group...',
      icon: 'settings-2',
      label: 'Group color and settings',
      duplicateTitle: 'Duplicate group',
      deleteTitle: 'Delete group',
      decorate: (rowState, group) => this.decorateGroupRow(editor, rowState, group),
      cloneEntry: (rowState) => {
        this.groupSoloState = null;
        return {
          id: this.plugin.createGroupId(),
          query: String(rowState.queryInput.value || '').trim(),
          color: this.plugin.normalizeGroupColor(rowState.colorInput.value),
          hidden: rowState.hidden === true,
          settings: { ...rowState.settings },
        };
      },
      fillMenu: (menu, rowState, rect) => {
        this.addVisualSettingsToMenu(
          menu,
          null,
          rect.left,
          rect.bottom,
          { ids: [] },
          { group: rowState }
        );
        this.addStrongPullSliderToMenu(menu, { ids: [] }, { group: rowState });
        menu.addSeparator();
      },
      save: (entries) =>
        this.plugin.updateGroups(
          entries.map(({ rowState, query }) => ({
            id: rowState.id,
            query,
            color: this.plugin.normalizeGroupColor(rowState.colorInput.value),
            enabled: true,
            ...(rowState.hidden ? { hidden: true } : {}),
            ...(Object.keys(rowState.settings).length
              ? { settings: { ...rowState.settings } }
              : {}),
          }))
        ),
    });
    this.groupEditorRows = editor.rows;
    const groups = Array.isArray(this.plugin.data.groups) ? this.plugin.data.groups : [];
    for (const group of groups) this.addQueryRow(editor, group);
    this.addQueryRow(editor, null);
  }

  // The settings button shows the group color; the eye sits inside the query field.
  attachRowVisibilityButton(rowState, onClick) {
    const visibilityBtn = rowState.inputWrap.createEl('button', {
      cls: 'graphfrontier-group-visibility',
    });
    rowState.visibilityBtn = visibilityBtn;
    rowState.controls.push(visibilityBtn);
    // Keep focus and the suggestion menu away from the input when using the eye.
    this.registerDomEvent(visibilityBtn, 'mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    this.registerDomEvent(visibilityBtn, 'click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick(event);
    });
    return visibilityBtn;
  }

  decorateGroupRow(editor, rowState, group) {
    rowState.colorInput = rowState.row.createEl('input', {
      cls: 'graphfrontier-group-color-value',
      type: 'color',
    });
    rowState.colorInput.value = this.plugin.normalizeGroupColor(group?.color || '#7aa2f7');
    rowState.colorInput.hidden = true;
    rowState.hidden = group?.hidden === true;
    rowState.settings = { ...(group?.settings || {}) };
    rowState.refreshSwatch = () => {
      const color = this.plugin.normalizeGroupColor(rowState.colorInput.value);
      rowState.button.style.backgroundColor = color;
      rowState.button.style.color = getContrastIconColor(color);
      applySwatchShape(
        rowState.button,
        rowState.settings?.node_shape ?? this.plugin.getSettings().node_shape
      );
    };
    rowState.refreshSwatch();

    this.attachRowVisibilityButton(rowState, (event) => {
      this.toggleGroupVisibility(rowState, event.altKey);
      this.persistQueryRows(editor);
    });
    this.refreshGroupVisibilityButton(rowState);
  }

  // Hide keeps hidden groups in physics; Exclude removes them like blacklist rules.
  buildGroupHideModeToggle(section) {
    const controlsRow = section.createDiv({
      cls: 'graphfrontier-find-mode-row graphfrontier-group-mode-row',
    });
    const controls = controlsRow.createDiv({
      cls: 'graphfrontier-find-mode-controls graphfrontier-find-mode-controls-left',
    });
    controls.createSpan({
      cls: 'graphfrontier-sidepanel-label graphfrontier-group-mode-caption',
      text: 'Filtering:',
    });
    this.groupHideModeSwitch = createModeSwitch(controls, {
      left: 'Hide',
      right: 'Exclude',
      leftTitle: GROUP_HIDE_MODE_HINTS.hide,
      rightTitle: GROUP_HIDE_MODE_HINTS.exclude,
    });
    this.syncGroupHideModeToggleUi();
    this.registerDomEvent(this.groupHideModeSwitch.toggle, 'click', () => {
      const next = this.plugin.getSettings().group_hide_mode === 'hide' ? 'exclude' : 'hide';
      this.plugin.setGroupHideMode(next);
    });
  }

  syncGroupHideModeToggleUi() {
    if (!this.groupHideModeSwitch) return;
    const mode = this.plugin.getSettings().group_hide_mode === 'hide' ? 'hide' : 'exclude';
    this.groupHideModeSwitch.sync(mode === 'exclude');
    this.groupHideModeSwitch.toggle.setAttr('aria-label', `Hidden groups: ${mode}`);
    this.groupHideModeSwitch.toggle.setAttr('title', GROUP_HIDE_MODE_HINTS[mode]);
  }

  // Editors never show more than one empty row: the one being edited, otherwise the last.
  // Focus alone is not trusted to clear rows later, since a window blur keeps activeElement.
  removeExtraEmptyRows(rowStates, isEmpty) {
    const active = this.contentEl.ownerDocument?.activeElement;
    const emptyRows = rowStates.filter(isEmpty);
    const kept =
      emptyRows.find((rowState) => rowState.editing || rowState.queryInput === active) ||
      rowStates.at(-1);
    for (const rowState of emptyRows) {
      if (rowState === kept) continue;
      rowStates.splice(rowStates.indexOf(rowState), 1);
      rowState.row.remove();
    }
  }

  // Groups, Filters, and Cross-type link groups share one row-list controller: suggestions or
  // custom input bindings, persistence, single trailing empty row, drag reorder, duplicate, delete.
  createQueryRowEditor(sectionEl, options) {
    return { sectionEl, rows: [], ...options };
  }

  isQueryRowComplete(rowState) {
    const parsed = this.plugin.parseGroupQuery(String(rowState.queryInput.value || '').trim());
    return !!String(parsed?.value || '').trim();
  }

  isQueryRowEmpty(rowState) {
    return !String(rowState.queryInput.value || '').trim();
  }

  isEditorRowComplete(editor, rowState) {
    return typeof editor.isComplete === 'function'
      ? !!editor.isComplete(rowState)
      : this.isQueryRowComplete(rowState);
  }

  isEditorRowEmpty(editor, rowState) {
    return typeof editor.isEmpty === 'function'
      ? !!editor.isEmpty(rowState)
      : this.isQueryRowEmpty(rowState);
  }

  refreshQueryRow(editor, rowState) {
    const complete = this.isEditorRowComplete(editor, rowState);
    rowState.row.toggleClass('is-empty', this.isEditorRowEmpty(editor, rowState));
    rowState.row.toggleClass('is-complete', complete);
    const draggable =
      typeof editor.draggableWhen === 'function' ? !!editor.draggableWhen(rowState) : true;
    setEditorRowReady(rowState, complete, { draggable });
    editor.refresh?.(rowState);
  }

  persistQueryRows(editor, { pruneEmpty = true } = {}) {
    const entries = [];
    for (const rowState of editor.rows) {
      if (typeof editor.extractEntry === 'function') {
        const extracted = editor.extractEntry(rowState);
        if (extracted) entries.push(extracted);
        continue;
      }
      const rawQuery = String(rowState.queryInput.value || '').trim();
      const parsed = this.plugin.parseGroupQuery(rawQuery);
      if (!parsed || !String(parsed.value || '').trim()) continue;
      const queryType =
        parsed.type === 'ext' ? (/^ext\s*:/i.test(rawQuery) ? 'ext' : 'file-type') : parsed.type;
      const query = this.plugin.composeGroupQuery(
        queryType,
        parsed.value,
        parsed.propertyKey || ''
      );
      if (!query) continue;
      if (!rowState.id) rowState.id = this.plugin.createGroupId();
      entries.push({ rowState, query });
    }
    editor.save(entries);
    if (pruneEmpty) {
      this.removeExtraEmptyRows(editor.rows, (rowState) => this.isEditorRowEmpty(editor, rowState));
    }
    if (editor.rows.every((rowState) => this.isEditorRowComplete(editor, rowState))) {
      this.addQueryRow(editor, null);
    }
    editor.afterPersist?.();
  }

  addQueryRow(editor, entry) {
    const rowState = createEditorRow(editor.sectionEl, {
      value: String(entry?.query || ''),
      placeholder: editor.placeholder,
      icon: editor.icon,
      label: editor.label,
    });
    rowState.id = entry?.id || null;
    rowState.editing = false;
    editor.decorate?.(rowState, entry);
    editor.rows.push(rowState);
    const { row, queryInput, button } = rowState;
    const update = () => {
      this.refreshQueryRow(editor, rowState);
      this.persistQueryRows(editor);
    };
    const commit = () => {
      rowState.editing = false;
      update();
    };

    if (typeof editor.bindInput === 'function') {
      editor.bindInput(editor, rowState, { update, commit });
    } else {
      const openSuggestMenu = () => {
        const suggestionPack = this.getGroupQuerySuggestions(String(queryInput.value || ''));
        const items = Array.isArray(suggestionPack?.items) ? suggestionPack.items : [];
        if (items.length === 0) {
          this.closeInputSuggestMenu();
          return;
        }
        this.showInputSuggestMenu(
          queryInput,
          items,
          (selectedText) => {
            queryInput.value = selectedText;
            update();
            const shouldOpenValueMenu = /:\s*$/.test(String(selectedText || '').trim());
            if (shouldOpenValueMenu) {
              this.contentEl.win.setTimeout(() => {
                queryInput.focus();
                openSuggestMenu();
              }, 0);
            }
          },
          { title: suggestionPack?.menuTitle || '' }
        );
      };

      this.registerDomEvent(queryInput, 'input', () => {
        rowState.editing = true;
        update();
        openSuggestMenu();
      });
      this.registerDomEvent(queryInput, 'keydown', (event) => {
        const hasActiveMenu =
          !!this.inputSuggestMenu &&
          this.inputSuggestInputEl &&
          this.inputSuggestInputEl === queryInput;
        if (hasActiveMenu && event.key === 'ArrowDown') {
          event.preventDefault();
          this.moveInputSuggestSelection(1);
          return;
        }
        if (hasActiveMenu && event.key === 'ArrowUp') {
          event.preventDefault();
          this.moveInputSuggestSelection(-1);
          return;
        }
        if (hasActiveMenu && event.key === 'Escape') {
          event.preventDefault();
          this.closeInputSuggestMenu();
          return;
        }
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (hasActiveMenu && this.selectInputSuggestActive()) {
          update();
          return;
        }
        commit();
        this.closeInputSuggestMenu();
      });
      this.registerDomEvent(queryInput, 'blur', () => {
        commit();
        this.contentEl.win.setTimeout(() => {
          if (!this.inputSuggestInputEl || this.inputSuggestInputEl !== queryInput) return;
          this.closeInputSuggestMenu();
        }, 0);
      });
      this.registerDomEvent(queryInput, 'click', openSuggestMenu);
      this.registerDomEvent(queryInput, 'focus', openSuggestMenu);
    }

    this.registerDomEvent(button, 'click', (event) => {
      event.preventDefault();
      const sourceData = this.plugin.data;
      const sourceLayout = this.plugin.getActiveLayoutFileName();
      const rect = button.getBoundingClientRect();
      const menu = new Menu(this.app);
      const isCurrentContext = () =>
        this.plugin.data === sourceData && this.plugin.getActiveLayoutFileName() === sourceLayout;
      const addDuplicateItem = () => {
        if (!editor.duplicateTitle || !editor.cloneEntry) return;
        menu.addItem((item) =>
          item
            .setTitle(editor.duplicateTitle)
            .setIcon('copy')
            .onClick(() => {
              if (!isCurrentContext()) return;
              if (!this.isEditorRowComplete(editor, rowState)) return;
              const index = editor.rows.indexOf(rowState);
              if (index < 0) return;
              const copyRow = this.addQueryRow(editor, editor.cloneEntry(rowState));
              editor.rows.pop();
              editor.rows.splice(index + 1, 0, copyRow);
              const nextRow = editor.rows[index + 2]?.row || null;
              if (typeof editor.sectionEl.insertBefore === 'function') {
                editor.sectionEl.insertBefore(copyRow.row, nextRow);
              } else if (Array.isArray(editor.sectionEl.children)) {
                const pos = editor.sectionEl.children.indexOf(copyRow.row);
                if (pos >= 0) editor.sectionEl.children.splice(pos, 1);
                const refIdx = nextRow ? editor.sectionEl.children.indexOf(nextRow) : -1;
                editor.sectionEl.children.splice(
                  refIdx >= 0 ? refIdx : editor.sectionEl.children.length,
                  0,
                  copyRow.row
                );
              }
              editor.onDuplicate?.(rowState, copyRow);
              this.persistQueryRows(editor);
              editor.onMutate?.({ kind: 'duplicate', rowState, copyRow });
            })
        );
      };
      if (editor.duplicateBeforeFillMenu) addDuplicateItem();
      editor.fillMenu(menu, rowState, rect, isCurrentContext);
      if (!editor.duplicateBeforeFillMenu) addDuplicateItem();
      menu.addSeparator();
      menu.addItem((item) => {
        item
          .setTitle(editor.deleteTitle)
          .setIcon('trash')
          .onClick(() => {
            if (!isCurrentContext()) return;
            const index = editor.rows.indexOf(rowState);
            if (index < 0) return;
            editor.onDelete?.(rowState);
            editor.rows.splice(index, 1);
            row.remove();
            this.persistQueryRows(editor);
            editor.onMutate?.({ kind: 'delete', rowState });
          });
        if (editor.deleteWarning) item.setWarning(true);
        return item;
      });
      this.showMenuAtPointer(menu, rect.left, rect.bottom, event);
    });

    bindEditorRowDrag(rowState, editor.name, (moved) => {
      if (moveEditorRow(editor.sectionEl, editor.rows, moved, rowState)) {
        this.persistQueryRows(editor);
        editor.onMutate?.({ kind: 'drag', rowState, moved });
      }
    });

    this.refreshQueryRow(editor, rowState);
    return rowState;
  }

  // Filters edit blacklist (Exclude) and whitelist (Include only) as one list of rows.
  buildQueryRuleEditorSection(parentEl) {
    const section = parentEl.createDiv({ cls: 'graphfrontier-groups' });
    const editor = this.createQueryRowEditor(section, {
      name: 'filters',
      placeholder: 'Enter filter...',
      icon: 'more-horizontal',
      label: 'Filter mode',
      duplicateTitle: 'Duplicate rule',
      deleteTitle: 'Delete rule',
      decorate: (rowState, rule) => (rowState.mode = rule?.mode || 'blacklist'),
      cloneEntry: (rowState) => ({
        id: this.plugin.createGroupId(),
        query: String(rowState.queryInput.value || '').trim(),
        mode: rowState.mode,
      }),
      refresh: (rowState) => this.refreshQueryRuleMode(rowState),
      fillMenu: (menu, rowState) => this.addQueryRuleModeSwitch(editor, menu, rowState),
      save: (entries) => {
        const rules = { blacklist: [], whitelist: [] };
        for (const { rowState, query } of entries)
          rules[rowState.mode].push({ id: rowState.id, query, enabled: true });
        // Row order across both lists is display state; the rule lists keep their format.
        if (this.plugin.data.view_state)
          this.plugin.data.view_state.filter_order = entries.map(({ rowState }) => rowState.id);
        this.plugin.updateBlacklist(rules.blacklist);
        this.plugin.updateWhitelist(rules.whitelist);
        this.markQueryRuleVisibilityDirty();
      },
      afterPersist: () => this.refreshQueryRuleCounts(),
    });
    this.queryRuleEditorRows = editor.rows;
    // Rules without a stored position follow, blacklist first.
    const order = this.plugin.data.view_state?.filter_order || [];
    const position = (rule) => {
      const index = order.indexOf(rule.id);
      return index < 0 ? order.length : index;
    };
    const rules = ['blacklist', 'whitelist']
      .flatMap((mode) =>
        (Array.isArray(this.plugin.data[mode]) ? this.plugin.data[mode] : []).map((rule) => ({
          ...rule,
          mode,
        }))
      )
      .sort((a, b) => position(a) - position(b));
    for (const rule of rules) this.addQueryRow(editor, rule);
    this.addQueryRow(editor, null);
    this.queryRuleSummaryEl = parentEl.createDiv({ cls: 'graphfrontier-filter-count' });
    this.queryRuleCountsKey = '';
    this.refreshQueryRuleCounts();
  }

  refreshQueryRuleMode(rowState) {
    const include = rowState.mode === 'whitelist';
    const label = include
      ? 'Include only: keep only matching notes. Click to change'
      : 'Exclude: hide matching notes. Click to change';
    rowState.button.setAttribute('aria-label', label);
    rowState.button.setAttribute('title', label);
  }

  // The menu stays open while the mode switch is used.
  addQueryRuleModeSwitch(editor, menu, rowState) {
    menu.addItem((item) => {
      item.setTitle('Mode');
      const controls = item.dom.createDiv({
        cls: 'graphfrontier-find-mode-controls graphfrontier-node-visual-control',
      });
      const modeSwitch = createModeSwitch(controls, {
        left: 'Exclude',
        right: 'Include only',
        leftTitle: 'Hide matching notes',
        rightTitle: 'Keep only matching notes',
      });
      const sync = () => {
        const include = rowState.mode === 'whitelist';
        item.setIcon(include ? 'check-circle' : 'minus-circle');
        modeSwitch.sync(include);
        modeSwitch.toggle.setAttribute(
          'aria-label',
          include ? 'Filter mode: include only' : 'Filter mode: exclude'
        );
      };
      sync();
      keepMenuOpen(controls);
      modeSwitch.toggle.addEventListener('click', () => {
        if (!editor.rows.includes(rowState)) return;
        rowState.mode = rowState.mode === 'whitelist' ? 'blacklist' : 'whitelist';
        this.refreshQueryRow(editor, rowState);
        this.persistQueryRows(editor);
        sync();
      });
    });
  }

  // Summary of how many notes the filter rules hide.
  refreshQueryRuleCounts() {
    const rows = this.queryRuleEditorRows || [];
    if (!this.queryRuleSummaryEl) return;
    const rules = rows
      .map((rowState) => ({
        rowState,
        parsed: this.isQueryRowComplete(rowState)
          ? this.plugin.parseGroupQuery(String(rowState.queryInput.value).trim())
          : null,
      }))
      .filter((rule) => rule.parsed);
    const groupRules = this.plugin.getSettings().show_only_groups
      ? this.getCompleteQueryRulesByKey('groups')
      : [];
    const key = `${this.visibilityGraphVersion}|${rules
      .map(({ rowState }) => `${rowState.mode}:${rowState.queryInput.value.trim()}`)
      .join('|')}|g:${groupRules.map((rule) => `${rule.type}:${rule.value}`).join('|')}`;
    if (key === this.queryRuleCountsKey) return;
    this.queryRuleCountsKey = key;
    const hasInclude = rules.some(({ rowState }) => rowState.mode === 'whitelist');
    let total = 0;
    let hidden = 0;
    for (const node of this.nodes || []) {
      const meta = this.nodeMetaById?.get(node.id) || node.meta || null;
      if (!meta || meta.darkEnergy || meta.subgraph) continue;
      total += 1;
      let excluded = false;
      let included = false;
      for (const rule of rules) {
        if (!this.nodeMatchesParsedGroup(meta, rule.parsed, node)) continue;
        if (rule.rowState.mode === 'whitelist') included = true;
        else excluded = true;
      }
      const grouped =
        !groupRules.length ||
        groupRules.some((rule) => this.nodeMatchesParsedGroup(meta, rule, node));
      if (excluded || (hasInclude && !included) || !grouped) hidden += 1;
    }
    this.queryRuleSummaryEl.setText(
      rules.length || groupRules.length ? `Filters hide ${hidden} of ${total} notes` : ''
    );
  }

  formatSliderValue(value, step) {
    const stepNum = Number(step);
    if (!Number.isFinite(stepNum) || stepNum >= 1) return String(Math.round(value));
    // Show as many decimals as the step has (0.25 -> 2), at most four.
    const decimals = Math.min(4, (String(stepNum).split('.')[1] || '').length);
    return value.toFixed(Math.max(1, decimals));
  }

  normalizeModifierSetting(rawModifier, fallback = 'none') {
    const normalized = String(rawModifier || '')
      .trim()
      .toLowerCase();
    if (['alt', 'ctrl', 'meta', 'shift', 'none'].includes(normalized)) return normalized;
    return String(fallback || 'none')
      .trim()
      .toLowerCase();
  }

  isModifierActive(event, rawModifier) {
    const modifier = this.normalizeModifierSetting(rawModifier, 'none');
    if (modifier === 'none') return false;
    if (modifier === 'alt') return !!event.altKey;
    if (modifier === 'shift') return !!event.shiftKey;
    if (modifier === 'meta') return !!event.metaKey;
    if (modifier === 'ctrl') return !!event.ctrlKey || !!event.metaKey;
    return false;
  }

  // UI refresh helpers: keep controls synced and canvas sized to current container.
  applyRefreshMode(refreshMode) {
    if (refreshMode === 'data') this.plugin.refreshAllViews({ passive: true });
    else this.plugin.renderAllViews();
  }

  // Color swatches of the base node color and every group row show the shape.
  refreshShapeSwatches() {
    const shape = this.plugin.getSettings().node_shape;
    applySwatchShape(this.sideControls.get('node_color')?.input, shape);
    for (const rowState of this.groupEditorRows || []) rowState.refreshSwatch?.();
  }

  syncOrphanRepelControlsVisibility() {
    if (!this.orphanRepelControlsEl) return;
    const hideOrphans = !!this.plugin.getSettings().hide_orphans;
    this.orphanRepelControlsEl.hidden = hideOrphans;
    if (this.orphanRepelControlsEl.style) {
      this.orphanRepelControlsEl.style.display = hideOrphans ? 'none' : '';
    }
  }

  syncSidePanelControls() {
    this.syncSettingsTabs();
    this.refreshShapeSwatches();
    this.syncCodeLinkControls?.(true);
    this.syncCodeLinkControls?.();
    this.syncOrphanRepelControlsVisibility();
    if (this.arrowControlsEl) this.arrowControlsEl.hidden = !this.plugin.getSettings().show_arrows;
    if (this.reverseArrowsRowEl)
      this.reverseArrowsRowEl.style.display = this.plugin.getSettings().show_arrows ? '' : 'none';
    if (this.backgroundColorRowEl)
      this.backgroundColorRowEl.style.display = this.plugin.getSettings().custom_background
        ? ''
        : 'none';
    if ((!this.sidePanelOpen && !this.gearMenuOpen) || this.sideControls.size === 0) return;
    const activeEl = this.contentEl.ownerDocument
      ? this.contentEl.ownerDocument.activeElement
      : null;

    for (const [key, meta] of this.sideControls.entries()) {
      const currentValue = meta.getValue ? meta.getValue() : this.plugin.data.settings[key];
      if (meta.type === 'custom') {
        meta.sync?.();
        continue;
      }
      if (meta.type === 'style-picker') {
        meta.sync(currentValue);
        continue;
      }
      if (meta.type === 'boolean') {
        if (activeEl !== meta.input) {
          const uiValue =
            typeof meta.toUiValue === 'function' ? meta.toUiValue(currentValue) : !!currentValue;
          meta.updateButton(uiValue);
        }
        continue;
      }

      if (meta.type === 'color' && activeEl !== meta.input) {
        meta.input.value = meta.getValue ? meta.getValue() : currentValue;
        continue;
      }
      if (meta.type === 'slider' && activeEl !== meta.input) {
        const clamped = Math.max(meta.min, Math.min(meta.max, Number(currentValue)));
        const nextValue = String(meta.toPosition ? meta.toPosition(clamped) : clamped);
        if (meta.input.value !== nextValue) meta.input.value = nextValue;
        meta.valueEl.setText(
          meta.format ? meta.format(clamped) : this.formatSliderValue(clamped, meta.step)
        );
        continue;
      }

      if (meta.type === 'select' && activeEl !== meta.input) {
        const normalize =
          typeof meta.normalize === 'function'
            ? meta.normalize
            : (value) =>
                String(value || '')
                  .trim()
                  .toLowerCase();
        const nextValue = normalize(currentValue);
        if (meta.input.value !== nextValue) meta.input.value = nextValue;
        continue;
      }

      if (meta.type === 'modifier-button' && activeEl !== meta.input) {
        const normalize =
          typeof meta.normalize === 'function'
            ? meta.normalize
            : (value) =>
                String(value || '')
                  .trim()
                  .toLowerCase();
        const nextValue = normalize(currentValue);
        if (typeof meta.updateButton === 'function') meta.updateButton(nextValue);
      }
    }

    if (this.searchModeSwitch) this.syncSearchModeToggleUi();
    if (this.searchInputEl && activeEl !== this.searchInputEl) {
      const nextText = String(this.searchInputValue || '');
      if (this.searchInputEl.value !== nextText) this.searchInputEl.value = nextText;
      this.syncSearchClearButtonVisibility();
    }
  }

  installResizeObserver() {
    if (typeof ResizeObserver !== 'function') return;
    this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
    // The keyboard cap can keep wrapEl unchanged when its parent grows again.
    this.resizeObserver.observe(this.contentEl);
    this.resizeObserver.observe(this.wrapEl);
  }

  handleViewportResize() {
    this.resizeCanvas();
  }

  updateWrapHeightForKeyboard() {
    if (!this.wrapEl) return;
    if (this.wrapEl.style.height) this.wrapEl.style.removeProperty('height');
    if (this.wrapEl.style.maxHeight) this.wrapEl.style.removeProperty('max-height');
    const doc = this.contentEl.ownerDocument;
    const viewport = doc?.defaultView?.visualViewport;
    const host = this.contentEl.getBoundingClientRect?.();
    if (!host) return;
    let bottom = Math.min(
      host.bottom,
      viewport ? viewport.offsetTop + viewport.height : host.bottom
    );
    // Obsidian's floating navigation overlaps the view rather than reducing its height.
    const navbar = doc.querySelector('.mobile-navbar')?.getBoundingClientRect();
    if (
      navbar?.height &&
      navbar.right > host.left &&
      navbar.left < host.right &&
      navbar.top > host.top
    ) {
      bottom = Math.min(bottom, navbar.top - 8);
    }
    this.wrapEl.style.maxHeight = `${Math.max(0, bottom - host.top)}px`;
  }

  updateCanvasBackgroundColor() {
    this.appearanceCache = null;
    if (!this.contentEl) return;
    this.canvasTheme = readGraphTheme(this.contentEl);
    const settings = this.plugin.getSettings();
    this.canvasBackgroundColor =
      settings.custom_background && /^#[0-9a-f]{6}$/i.test(settings.background_color)
        ? settings.background_color
        : this.canvasTheme.background;
  }

  resizeCanvas() {
    if (!this.canvasEl || !this.ctx) return;

    this.updateWrapHeightForKeyboard();
    this.updateCanvasBackgroundColor();

    const rect = this.wrapEl.getBoundingClientRect();
    this.viewWidth = Math.max(1, Math.floor(rect.width));
    this.viewHeight = Math.max(1, Math.floor(rect.height));
    const rawDpr = this.contentEl.win.devicePixelRatio || 1;
    this.devicePixelRatio = rawDpr;
    this._backingDpr = rawDpr;
    this.backingScale = Math.max(1, rawDpr);

    if (rect.width >= 1 && rect.height >= 1 && this.canvasEl.style) {
      this.canvasEl.style.width = `${this.viewWidth}px`;
      this.canvasEl.style.height = `${this.viewHeight}px`;
    }

    this.canvasEl.width = Math.max(1, Math.round(this.viewWidth * this.backingScale));
    this.canvasEl.height = Math.max(1, Math.round(this.viewHeight * this.backingScale));

    this.ctx.setTransform(this.backingScale, 0, 0, this.backingScale, 0, 0);
    if (this.ctx.imageSmoothingQuality !== undefined) {
      this.ctx.imageSmoothingQuality = 'high';
    }
    this.finishSubgraphFraming();
    this.render();
  }

  finishSubgraphFraming() {
    if (
      !this.pendingSubgraphFit ||
      !this.hasValidSubgraphScope() ||
      this.graphDataRef !== this.plugin.data ||
      this.viewWidth <= 1 ||
      this.viewHeight <= 1
    )
      return false;
    const visible = this.getFilterVisibleNodeIds();
    this.fitCameraToNodes(
      this.nodes.filter((node) => !visible || visible.has(node.id)),
      {
        initialSubgraphFit: true,
      }
    );
    this.pendingSubgraphFit = false;
    return true;
  }

  // In-memory graph rebuild: load nodes/edges, restore positions, and recompute neighbors.
  refreshFromVault(opts = {}) {
    const keepCamera = !!opts.keepCamera;
    const forceSavedPositions = !!opts.forceSavedPositions;
    const skipLayoutKick = !!opts.skipLayoutKick;
    const metadataResolved = !!opts.metadataResolved;
    const passive = opts.passive === true || metadataResolved;
    const wasWaitingForMetadata = this.waitingForMetadata;
    if (wasWaitingForMetadata && this.plugin.isGraphMetadataReady()) {
      this.waitingForMetadata = false;
    }
    const resumeSleep = this.pendingLayoutSleepRestore;
    if (metadataResolved) {
      this.hasSeenMetadataResolvedRefresh = true;
    } else if (this.plugin.metadataResolvedOnce) {
      this.hasSeenMetadataResolvedRefresh = true;
    }
    const fullGraph = this.plugin.collectGraphData();
    this.canonicalGraphData = fullGraph;
    this.graphDataRef = this.plugin.data;
    const scope = this.subgraphScope;
    const graphData = this.plugin.isLocalGraphFrontier
      ? this.localGraphData(fullGraph)
      : scope && scope.layout !== this.plugin.getActiveLayoutFileName()
        ? { nodes: [], edges: [] }
        : projectSubgraphs(fullGraph, this.plugin.data.subgraphs, scope?.id);
    const hideOrphans = !!this.plugin.getSettings().hide_orphans;
    const respawnNewOrphans =
      !forceSavedPositions &&
      !skipLayoutKick &&
      (opts.respawnNewOrphans === true || (this._lastHideOrphans === true && !hideOrphans));
    this._lastHideOrphans = hideOrphans;
    const { topologyChanged } = this.syncGraphRuntimeState(graphData, {
      forceSavedPositions,
      respawnNewOrphans,
    });
    this.markGraphVisibilityDirty();
    this.refreshQueryRuleCounts();
    this.refreshLinkGroupsSummary?.();

    if (this.searchSelectedNodeId && !this.nodeById.has(this.searchSelectedNodeId)) {
      this.searchSelectedNodeId = null;
    }
    this.syncSearchMatchesLive();
    this.syncSearchClearButtonVisibility();
    this.getNodeSpatialIndex();
    this.updateLayoutCenter();

    this.cleanupDetachedData({
      allowDestructivePrune: this.hasSeenMetadataResolvedRefresh,
    });

    if (!keepCamera) {
      if (this.subgraphScope) this.pendingSubgraphFit = true;
      else {
        this.fitCameraToNodes();
        this.centerCameraOnActiveFileNode();
      }
    }
    this.finishSubgraphFraming();

    if (skipLayoutKick) {
      this.layoutPaused = true;
      this.layoutStillFrames = 0;
      if (forceSavedPositions) this.layoutAutosaveDirty = false;
    } else if (!this.waitingForMetadata && (!passive || topologyChanged || wasWaitingForMetadata)) {
      this.kickLayoutSearch();
    }
    if (!this.waitingForMetadata && resumeSleep === this.plugin.data) {
      this.pendingLayoutSleepRestore = resumeSleep;
      this.restoreSavedLayoutSleep();
    }
    this.render();
  }

  /*
   * ============================================================
   * GRAPH SYNC BLOCK
   * Runtime graph-state rebuild: create nodes, rebuild edges/neighbors, and restore constrained positions.
   * ============================================================
   */
  syncGraphRuntimeState(graphData, options = {}) {
    const oldNodes = this.nodeById;
    const oldNeighborsById = this.topologyNeighborsById || this.neighborsById;
    const oldEdgeCount = this.topologyEdgeCount ?? this.edges.length;
    const { nextNodes, nextNodeById } = this.buildNextNodesFromGraphData(
      graphData.nodes,
      oldNodes,
      { ...options, rawEdges: graphData.edges }
    );
    const { nextEdges, nextNeighborsById } = this.buildNextEdgesAndNeighbors(
      graphData.edges,
      nextNodeById,
      nextNodes
    );
    const topologyChanged =
      oldNodes.size !== nextNodeById.size ||
      nextNodes.some((node) => !oldNodes.has(node.id)) ||
      oldEdgeCount !== nextEdges.length ||
      nextEdges.some((edge) => !oldNeighborsById.get(edge.source)?.has(edge.target));

    this.applyOrbitPinnedPositions(nextNodes, nextNodeById);

    this.nodes = nextNodes;
    this.nodeById = nextNodeById;
    this.nodeMetaById = new Map(nextNodes.map((node) => [node.id, node.meta || null]));
    this.neighborsById = nextNeighborsById;
    this.edges = nextEdges;
    this.topologyNeighborsById = nextNeighborsById;
    this.topologyEdgeCount = nextEdges.length;
    this.selectedNodeIds = new Set(
      Array.from(this.selectedNodeIds).filter((nodeId) => this.nodeById.has(nodeId))
    );
    if (this.dragNodeId && !this.nodeById.has(this.dragNodeId)) this.dragNodeId = null;
    if (this.dragSelectionOffsets instanceof Map && this.dragSelectionOffsets.size > 0) {
      const nextOffsets = new Map();
      for (const [nodeId, offset] of this.dragSelectionOffsets.entries()) {
        if (!this.nodeById.has(nodeId)) continue;
        nextOffsets.set(nodeId, offset);
      }
      this.dragSelectionOffsets = nextOffsets.size > 0 ? nextOffsets : null;
    }
    this.boxSelectDrag = null;

    this.nodeSpatialIndex = null;
    this.nodeSpatialIndexBuildVersion = -1;
    this.markNodeSpatialIndexDirty();
    return { topologyChanged };
  }

  collectLinkedNodeIds(rawNodes, rawEdges) {
    const validIds = new Set();
    for (const rawNode of rawNodes) {
      if (rawNode && rawNode.id != null) validIds.add(rawNode.id);
    }
    const linkedIds = new Set();
    if (!Array.isArray(rawEdges) || rawEdges.length === 0) return linkedIds;
    for (const edge of rawEdges) {
      if (!edge) continue;
      const sourceId = typeof edge.source === 'object' ? edge.source?.id : edge.source;
      const targetId = typeof edge.target === 'object' ? edge.target?.id : edge.target;
      if (
        sourceId == null ||
        targetId == null ||
        sourceId === '' ||
        targetId === '' ||
        sourceId === targetId
      ) {
        continue;
      }
      if (!validIds.has(sourceId) || !validIds.has(targetId)) continue;
      linkedIds.add(sourceId);
      linkedIds.add(targetId);
    }
    return linkedIds;
  }

  hasExistingNodePosition(
    rawNode,
    oldNode,
    forceSavedPositions = false,
    ignoreSavedPositions = false
  ) {
    if (this.plugin.getPin(rawNode.id) || this.plugin.getOrbitPin?.(rawNode.id)) return true;
    const savedPosition = this.plugin.data?.saved_positions?.[rawNode.id];
    const hasSaved = !!(
      savedPosition &&
      Number.isFinite(savedPosition.x) &&
      Number.isFinite(savedPosition.y)
    );
    if (forceSavedPositions && hasSaved) return true;
    if (oldNode) return true;
    if (!ignoreSavedPositions && hasSaved) return true;
    if (rawNode.meta?.darkEnergy) return true;
    if (rawNode.meta?.subgraph) return true;
    return false;
  }

  computeOrphanSpawnRing(linkedNodes) {
    if (!Array.isArray(linkedNodes) || linkedNodes.length === 0) return null;

    const xs = new Array(linkedNodes.length);
    const ys = new Array(linkedNodes.length);
    for (let i = 0; i < linkedNodes.length; i += 1) {
      xs[i] = linkedNodes[i].x;
      ys[i] = linkedNodes[i].y;
    }
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);

    const centerX = medianOfSorted(xs);
    const centerY = medianOfSorted(ys);

    const dists = new Array(linkedNodes.length);
    for (let i = 0; i < linkedNodes.length; i += 1) {
      dists[i] = Math.hypot(linkedNodes[i].x - centerX, linkedNodes[i].y - centerY);
    }
    dists.sort((a, b) => a - b);

    const p90Index = Math.min(dists.length - 1, Math.floor((dists.length - 1) * 0.9));
    const p90 = dists[p90Index];
    const outlierFence = Math.max(p90 * 2.0, p90 + 500);

    let linkedRadius = p90;
    for (let i = dists.length - 1; i >= 0; i -= 1) {
      if (dists[i] <= outlierFence) {
        linkedRadius = dists[i];
        break;
      }
    }
    linkedRadius = Math.min(linkedRadius, MAX_ORPHAN_RING_LINKED_RADIUS);

    const margin = Math.max(MIN_ORPHAN_RING_MARGIN, linkedRadius * 0.25);
    const innerRadius = Math.max(MIN_ORPHAN_RING_RADIUS, linkedRadius + margin);

    return { centerX, centerY, linkedRadius, innerRadius };
  }

  buildNextNodesFromGraphData(rawNodes, oldNodes, options = {}) {
    const hasEdges = Array.isArray(options.rawEdges);
    const linkedIds = hasEdges ? this.collectLinkedNodeIds(rawNodes, options.rawEdges) : null;

    if (!linkedIds || linkedIds.size === 0) {
      const nextNodes = [];
      const nextNodeById = new Map();
      const nodeOptions =
        options.totalCount != null ? options : { ...options, totalCount: rawNodes.length };
      for (let i = 0; i < rawNodes.length; i += 1) {
        const rawNode = rawNodes[i];
        const oldNode = oldNodes.get(rawNode.id);
        const node = this.createRuntimeNode(rawNode, oldNode, i, nodeOptions);
        nextNodes.push(node);
        nextNodeById.set(node.id, node);
      }
      return { nextNodes, nextNodeById };
    }

    const forceSavedPositions = !!options.forceSavedPositions;
    const respawnNewOrphans = !!options.respawnNewOrphans && !forceSavedPositions;
    const nextNodes = new Array(rawNodes.length);
    const deferredOrphans = [];
    const linkedNodes = [];
    const pass1Options = {
      ...options,
      totalCount: options.totalCount != null ? options.totalCount : linkedIds.size,
      orphanSpawn: null,
      respawnNewOrphans: false,
    };

    let linkedSpawnIndex = 0;
    for (let i = 0; i < rawNodes.length; i += 1) {
      const rawNode = rawNodes[i];
      const oldNode = oldNodes.get(rawNode.id);
      const isLinked = linkedIds.has(rawNode.id);

      if (
        !isLinked &&
        !this.hasExistingNodePosition(rawNode, oldNode, forceSavedPositions, respawnNewOrphans)
      ) {
        deferredOrphans.push({ rawNode, rawIndex: i });
        continue;
      }

      const spawnIndex = isLinked ? linkedSpawnIndex++ : i;
      const node = this.createRuntimeNode(rawNode, oldNode, spawnIndex, pass1Options);
      nextNodes[i] = node;

      if (
        isLinked &&
        !rawNode.meta?.darkEnergy &&
        !rawNode.meta?.subgraph &&
        Number.isFinite(node.x) &&
        Number.isFinite(node.y)
      ) {
        linkedNodes.push(node);
      }
    }

    if (deferredOrphans.length > 0) {
      const orphanSpawn = this.computeOrphanSpawnRing(linkedNodes);
      for (let k = 0; k < deferredOrphans.length; k += 1) {
        const { rawNode, rawIndex } = deferredOrphans[k];
        const orphanOptions = orphanSpawn
          ? {
              ...options,
              orphanSpawn,
              orphanIndex: k,
              totalCount: deferredOrphans.length,
            }
          : { ...options, totalCount: rawNodes.length, orphanSpawn: null };
        nextNodes[rawIndex] = this.createRuntimeNode(
          rawNode,
          undefined,
          orphanSpawn ? k : rawIndex,
          orphanOptions
        );
      }
    }

    const nextNodeById = new Map();
    for (const node of nextNodes) {
      nextNodeById.set(node.id, node);
    }
    return { nextNodes, nextNodeById };
  }

  createRuntimeNode(rawNode, oldNode, index, options = {}) {
    const forceSavedPositions = !!options.forceSavedPositions;
    const pin = this.plugin.getPin(rawNode.id);
    const savedPosition = this.plugin.data.saved_positions[rawNode.id];

    let x;
    let y;
    let vx = 0;
    let vy = 0;

    if (pin) {
      x = pin.x;
      y = pin.y;
    } else if (
      forceSavedPositions &&
      savedPosition &&
      Number.isFinite(savedPosition.x) &&
      Number.isFinite(savedPosition.y)
    ) {
      x = Number(savedPosition.x);
      y = Number(savedPosition.y);
      vx = 0;
      vy = 0;
    } else if (oldNode) {
      x = oldNode.x;
      y = oldNode.y;
      vx = oldNode.vx;
      vy = oldNode.vy;
    } else if (
      !options?.respawnNewOrphans &&
      savedPosition &&
      Number.isFinite(savedPosition.x) &&
      Number.isFinite(savedPosition.y)
    ) {
      x = Number(savedPosition.x);
      y = Number(savedPosition.y);
      vx = 0;
      vy = 0;
    } else if (rawNode.meta?.darkEnergy) {
      x = rawNode.meta.darkEnergy.x;
      y = rawNode.meta.darkEnergy.y;
    } else if (rawNode.meta?.subgraph) {
      x = rawNode.meta.subgraph.x;
      y = rawNode.meta.subgraph.y;
    } else if (options?.orphanSpawn) {
      const { centerX, centerY, innerRadius } = options.orphanSpawn;
      const orphanIndex = Number.isFinite(options.orphanIndex) ? options.orphanIndex : index;
      const baseRadius = Math.sqrt(
        innerRadius * innerRadius + (orphanIndex + 0.5) * ORPHAN_RING_AREA_PER_NODE
      );
      const radius = baseRadius + Math.random() * 14;
      const angle = orphanIndex * GOLDEN_ANGLE + (Math.random() - 0.5) * 0.06;
      x = centerX + Math.cos(angle) * radius;
      y = centerY + Math.sin(angle) * radius;
    } else {
      const largeSpawn = (options?.totalCount || 0) > 500;
      const angle = largeSpawn ? index * GOLDEN_ANGLE : (index % 360) * (Math.PI / 180);
      const radius = 80 + (largeSpawn ? 22 : 10) * Math.sqrt(index + 1);
      const jitterX = (Math.random() - 0.5) * 18;
      const jitterY = (Math.random() - 0.5) * 18;
      x = this.camera.x + Math.cos(angle) * radius + jitterX;
      y = this.camera.y + Math.sin(angle) * radius + jitterY;
    }

    const node = {
      id: rawNode.id,
      label: rawNode.label,
      meta: rawNode.meta || null,
      x,
      y,
      vx,
      vy,
      degree: 0,
    };
    if (!forceSavedPositions && oldNode && node.x === oldNode.x && node.y === oldNode.y) {
      copyLayoutSleepState(this, oldNode, node);
    }
    return node;
  }

  buildNextEdgesAndNeighbors(rawEdges, nextNodeById, nextNodes) {
    const nextEdges = [];
    const nextNeighborsById = new Map(nextNodes.map((node) => [node.id, new Set()]));

    for (const rawEdge of rawEdges) {
      const sourceNode = nextNodeById.get(rawEdge.source);
      const targetNode = nextNodeById.get(rawEdge.target);
      if (!sourceNode || !targetNode) continue;

      sourceNode.degree += 1;
      targetNode.degree += 1;
      nextNeighborsById.get(sourceNode.id).add(targetNode.id);
      nextNeighborsById.get(targetNode.id).add(sourceNode.id);

      nextEdges.push({
        source: rawEdge.source,
        target: rawEdge.target,
        ...(rawEdge.bidirectional ? { bidirectional: true } : {}),
        sourceNode,
        targetNode,
      });
    }

    return { nextEdges, nextNeighborsById };
  }

  applyOrbitPinnedPositions(nextNodes, nextNodeById) {
    for (const node of nextNodes) {
      const orbitPin = this.plugin.getOrbitPin(node.id);
      if (!orbitPin) continue;
      const anchorNode = nextNodeById.get(orbitPin.anchor_id);
      if (!anchorNode) continue;
      node.x = anchorNode.x + Math.cos(orbitPin.angle) * orbitPin.radius;
      node.y = anchorNode.y + Math.sin(orbitPin.angle) * orbitPin.radius;
      node.vx = 0;
      node.vy = 0;
    }
  }

  // Data cleanup and initial framing after graph rebuild.
  cleanupDetachedData(options = {}) {
    void options;
    // The runtime graph is settings-dependent and can be incomplete while Obsidian metadata
    // is still resolving. Never prune persisted layout state from this filtered snapshot.
  }

  fitCameraToNodes(nodes = this.nodes, { initialSubgraphFit = false } = {}) {
    if (nodes.length === 0) {
      this.camera.x = 0;
      this.camera.y = 0;
      this.camera.zoom = 1;
      this.cameraTarget.x = this.camera.x;
      this.cameraTarget.y = this.camera.y;
      this.cameraTarget.zoom = this.camera.zoom;
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const node of nodes) {
      const radius = initialSubgraphFit ? this.getNodeRadius(node) : 0;
      minX = Math.min(minX, node.x - radius);
      maxX = Math.max(maxX, node.x + radius);
      minY = Math.min(minY, node.y - radius);
      maxY = Math.max(maxY, node.y + radius);
    }

    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);

    this.camera.x = (minX + maxX) / 2;
    this.camera.y = (minY + maxY) / 2;

    const padding = initialSubgraphFit ? 24 : 0;
    const zoomX = (this.viewWidth * 0.9 - padding * 2) / width;
    const zoomY = (this.viewHeight * 0.9 - padding * 2) / height;
    const targetZoom = Math.min(zoomX, zoomY, initialSubgraphFit ? 2 : 1);
    this.camera.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, targetZoom));
    this.cameraTarget.x = this.camera.x;
    this.cameraTarget.y = this.camera.y;
    this.cameraTarget.zoom = this.camera.zoom;
  }

  // Keep first-open framing close to the user's current note when possible.
  centerCameraOnActiveFileNode() {
    const activePath = this.plugin.isLocalGraphFrontier
      ? this.localPath
      : this.app?.workspace?.getActiveFile?.()?.path;
    if (!activePath) return false;
    const activeNode = this.nodeById.get(activePath);
    if (!activeNode) return false;

    this.camera.x = activeNode.x;
    this.camera.y = activeNode.y;
    this.cameraTarget.x = this.camera.x;
    this.cameraTarget.y = this.camera.y;
    this.camera.zoom = Math.max(this.camera.zoom, 0.85);
    this.cameraTarget.zoom = this.camera.zoom;
    return true;
  }

  updateLayoutCenter() {
    return updateLayoutCenterPhysics(this);
  }

  /*
   * ============================================================
   * PHYSICS BLOCK
   * Simulation layer: attraction/repulsion forces, visual smoothing, orbit logic, and autosave after stabilization.
   * ============================================================
   */
  requestFrame() {
    if (
      !this.isOpen ||
      this.runningFrame ||
      this.frameHandle != null ||
      this.contentEl.ownerDocument?.visibilityState === 'hidden'
    )
      return;
    const win = this.contentEl.win;
    if (typeof win.requestAnimationFrame !== 'function') return;
    if (this.autosaveTimer != null) {
      (win.clearTimeout || window.clearTimeout)(this.autosaveTimer);
      this.autosaveTimer = null;
    }
    this.frameHandle = win.requestAnimationFrame((timestamp) => {
      this.frameHandle = null;
      this.runFrame(timestamp);
    });
  }

  cancelScheduledWork() {
    if (this.frameHandle != null) this.contentEl.win.cancelAnimationFrame(this.frameHandle);
    this.frameHandle = null;
    this._physicsLastFrameMs = null;
    this._physicsStepCarry = 0;
    this._physicsFrameTimeScale = 1;
    if (this.autosaveTimer != null)
      (this.contentEl.win.clearTimeout || window.clearTimeout)(this.autosaveTimer);
    this.autosaveTimer = null;
  }

  scheduleLayoutAutosave() {
    if (this.autosaveTimer != null) return;
    if (
      !this.isOpen ||
      this.runningFrame ||
      this.frameHandle != null ||
      !this.layoutAutosaveDirty ||
      (this.nodes.length && !this.layoutPaused) ||
      !this.plugin.getSettings().layout_autosave ||
      this.isSearchFilled() ||
      this.dragNodeId ||
      this.dragSelectionOffsets?.size
    )
      return;
    const delay =
      this.waitingForMetadata || this.plugin.backups?.restoring
        ? 250
        : getLayoutAutosaveDelay(this);
    if (delay === null) return;
    this.autosaveTimer = (this.contentEl.win.setTimeout || window.setTimeout)(() => {
      this.autosaveTimer = null;
      if (!this.isOpen) return;
      if (
        !this.waitingForMetadata &&
        !this.plugin.backups?.restoring &&
        (!this.nodes.length || this.layoutPaused)
      )
        stepLayoutAutosavePhysics(this);
      this.scheduleLayoutAutosave();
    }, delay);
  }

  needsAnimationFrame() {
    if (
      !this.waitingForMetadata &&
      !this.plugin.backups?.restoring &&
      this.nodes.length &&
      (!this.layoutPaused || this.dragNodeId || this.dragSelectionOffsets?.size)
    )
      return true;
    return (
      ['x', 'y', 'zoom'].some((key) => this.camera[key] !== this.cameraTarget[key]) ||
      this.focusProgress !== (this.getActiveFocusNodeId() ? 1 : 0) ||
      this.hoverFocusProgress !== (this.hoverNodeId ? 1 : 0) ||
      this.hoverFadeProgress > 0 ||
      !!this.clickFlashNodeId ||
      isGrowActive(this) ||
      isWaveActive(this) ||
      activePulseWaves(this).length > 0
    );
  }

  consumePhysicsStepBudget(frameTimestamp) {
    if (typeof frameTimestamp !== 'number' || !Number.isFinite(frameTimestamp)) {
      this._physicsLastFrameMs = null;
      this._physicsStepCarry = 0;
      this._physicsFrameTimeScale = 1;
      return 1;
    }
    const prev = this._physicsLastFrameMs;
    this._physicsLastFrameMs = frameTimestamp;
    if (prev == null || frameTimestamp < prev || frameTimestamp - prev > 100) {
      this._physicsStepCarry = 0;
      this._physicsFrameTimeScale = 1;
      return 1;
    }
    const elapsedMs = Math.min(50, frameTimestamp - prev);
    const frameTicks = elapsedMs / (1000 / 60);
    const carry = (this._physicsStepCarry || 0) + frameTicks;
    if (carry + 1e-4 < 1) {
      this._physicsStepCarry = carry;
      this._physicsFrameTimeScale = 1;
      return 0;
    }
    this._physicsStepCarry = frameTicks >= 1 ? 0 : Math.max(0, carry - 1);
    this._physicsFrameTimeScale = Math.max(1, Math.min(1.5, frameTicks));
    return 1;
  }

  runFrame(frameTimestamp) {
    if (!this.isOpen) return;
    if (this.frameHandle != null) this.contentEl.win.cancelAnimationFrame(this.frameHandle);
    this.frameHandle = null;
    if (this.contentEl.ownerDocument?.visibilityState === 'hidden') {
      this._physicsLastFrameMs = null;
      this._physicsStepCarry = 0;
      this._physicsFrameTimeScale = 1;
      this.scheduleLayoutAutosave();
      return;
    }
    this.runningFrame = true;
    try {
      if (this.subgraphScope && !this.hasValidSubgraphScope() && this.nodes.length)
        this.refreshFromVault({ keepCamera: true, skipLayoutKick: true });
      this.finishSubgraphFraming();
      this.stepCameraSmoothing();
      if (!this.waitingForMetadata && !this.plugin.backups?.restoring) {
        stepGrow(this);
        if (this.physicsVisibilityDirty) {
          this.physicsVisibilityDirty = false;
          if (this.nodes.length) wakeOnPhysicsVisibilityChange(this);
        }
        const dragging =
          !!this.dragNodeId ||
          (this.dragSelectionOffsets instanceof Map && this.dragSelectionOffsets.size > 0);
        const physicsActive = this.nodes.length > 0 && (!this.layoutPaused || dragging);
        let skipSubFrameAutosave = false;
        const batch = { moving: false };
        this.layoutAutosaveBatch = batch;
        try {
          if (physicsActive) {
            const steps = this.consumePhysicsStepBudget(frameTimestamp);
            if (steps === 0) {
              skipSubFrameAutosave = true;
              stepDisplayMaskPhysics(this);
            } else {
              this.stepSimulation();
              if (this.layoutPaused || this.waitingForMetadata || this.plugin.backups?.restoring) {
                this._physicsLastFrameMs = null;
                this._physicsStepCarry = 0;
                this._physicsFrameTimeScale = 1;
              }
            }
          } else {
            this._physicsLastFrameMs = null;
            this._physicsStepCarry = 0;
            this._physicsFrameTimeScale = 1;
          }
        } finally {
          this.layoutAutosaveBatch = null;
        }
        if (!skipSubFrameAutosave && !this.waitingForMetadata && !this.plugin.backups?.restoring) {
          stepLayoutAutosavePhysics(this, batch.moving);
        }
      }
      this.warmNodeSpatialIndexIfIdle();
      this.stepFocusSmoothing();
      this.render();
    } finally {
      this.runningFrame = false;
    }
    if (this.needsAnimationFrame()) this.requestFrame();
    else this.scheduleLayoutAutosave();
  }

  stepCameraSmoothing() {
    return stepCameraSmoothingPhysics(this);
  }

  stepSimulation() {
    if (this.plugin.backups?.restoring || this.waitingForMetadata) return;
    // An exported page without physics keeps the graph as it was exported, and idles.
    if (this.plugin.exportPage && !this.plugin.exportPage.physics) {
      this.layoutPaused = true;
      return;
    }
    return stepSimulationPhysics(this);
  }

  restoreSavedLayoutSleep() {
    if (this.pendingLayoutSleepRestore === this.plugin.data) {
      restoreLayoutSleep(this, this.plugin.data.saved_layout_sleep?.[this.subgraphScope?.id || '']);
      resetPhysicsVisibilityBaseline(this);
    }
    this.pendingLayoutSleepRestore = null;
  }

  /*
   * ============================================================
   * RENDER BLOCK
   * Rendering layer: background, grid, edges, nodes, labels, and focus/highlight effects.
   * ============================================================
   */
  render() {
    this.renderCount = (this.renderCount || 0) + 1;
    // History changes with moves and pins, so the header buttons follow every render.
    this.syncHistoryButtons();
    const result = renderFrameRender(this);
    this.floatingEditorSync?.();
    this.requestFrame();
    return result;
  }

  drawGrid(ctx) {
    return drawGridRender(this, ctx);
  }

  getHoverDimAlpha(focusProgress) {
    return getHoverDimAlpha(this.plugin, focusProgress);
  }

  drawEdges(ctx) {
    return drawEdgesRender(this, ctx);
  }

  hexToRgba(hexColor, alpha) {
    return hexToRgba(hexColor, alpha);
  }

  drawNodes(ctx) {
    return drawNodesRender(this, ctx);
  }

  getQuickPreviewModifier() {
    return 'ctrl';
  }

  getBoxSelectModifier() {
    return this.normalizeModifierSetting(
      this.plugin?.data?.settings?.selection_box_modifier,
      'shift'
    );
  }

  getSelectionToggleModifier() {
    return this.normalizeModifierSetting(
      this.plugin?.data?.settings?.selection_toggle_modifier,
      'none'
    );
  }

  isNodeSelected(nodeId) {
    return this.selectedNodeIds.has(nodeId);
  }

  clearNodeSelection() {
    if (this.selectedNodeIds.size <= 0) return;
    this.selectedNodeIds.clear();
    this.plugin.renderAllViews();
  }

  toggleNodeSelection(nodeId) {
    if (!nodeId || !this.nodeById.has(nodeId)) return false;
    if (this.selectedNodeIds.has(nodeId)) this.selectedNodeIds.delete(nodeId);
    else this.selectedNodeIds.add(nodeId);
    this.plugin.renderAllViews();
    return true;
  }

  setNodeSelection(nodeIds) {
    const nextSelectedNodeIds = new Set();
    if (nodeIds instanceof Set || Array.isArray(nodeIds)) {
      for (const nodeId of nodeIds) {
        if (!this.nodeById.has(nodeId)) continue;
        nextSelectedNodeIds.add(nodeId);
      }
    }
    this.selectedNodeIds = nextSelectedNodeIds;
    this.plugin.renderAllViews();
  }

  getDraggedNodeIds(seedNodeId) {
    if (!seedNodeId || !this.nodeById.has(seedNodeId)) return [];
    if (!this.selectedNodeIds.has(seedNodeId) || this.selectedNodeIds.size <= 1)
      return [seedNodeId];
    return [...this.selectedNodeIds].filter((id) => this.nodeById.has(id));
  }

  getNodeIdsInScreenRect(screenRect) {
    if (!screenRect) return [];
    const minX = Math.min(screenRect.startX, screenRect.currentX);
    const maxX = Math.max(screenRect.startX, screenRect.currentX);
    const minY = Math.min(screenRect.startY, screenRect.currentY);
    const maxY = Math.max(screenRect.startY, screenRect.currentY);
    const selectedNodeIds = [];
    const visibleNodeIds = this.getFilterVisibleNodeIds();
    for (const node of this.nodes) {
      if (visibleNodeIds instanceof Set && !visibleNodeIds.has(node.id)) continue;
      const point = this.worldToScreen(node.x, node.y);
      if (point.x < minX || point.x > maxX || point.y < minY || point.y > maxY) continue;
      selectedNodeIds.push(node.id);
    }
    return selectedNodeIds;
  }

  // Pointer and navigation: hover, node drag, scene pan, zoom, and node open actions.
  onMouseMove(event) {
    this.requestFrame();
    if (Date.now() < this.ignoreMouseUntilMs) return;

    const rect = this.canvasEl.getBoundingClientRect();
    const screenX = event.clientX - rect.left;
    const screenY = event.clientY - rect.top;

    this.lastCursorScreen = { x: screenX, y: screenY };

    if (this.boxSelectDrag) {
      this.boxSelectDrag.currentX = screenX;
      this.boxSelectDrag.currentY = screenY;
      return;
    }

    if (this.dragNodeId) {
      const world = this.screenToWorld(screenX, screenY);
      if (this.dragSelectionOffsets instanceof Map && this.dragSelectionOffsets.size > 0) {
        for (const [nodeId, offset] of this.dragSelectionOffsets.entries()) {
          const node = this.nodeById.get(nodeId);
          if (!node) continue;
          node.x = world.x + offset.x;
          node.y = world.y + offset.y;
          node.vx = 0;
          node.vy = 0;
        }
        if (this.dragStartScreen) {
          const ddx = screenX - this.dragStartScreen.x;
          const ddy = screenY - this.dragStartScreen.y;
          this.dragMovedDistance = Math.max(
            this.dragMovedDistance,
            Math.sqrt(ddx * ddx + ddy * ddy)
          );
        }
        this.markNodeSpatialIndexDirty();
        return;
      }
      const node = this.nodeById.get(this.dragNodeId);
      if (node) {
        node.x = world.x + this.dragNodeOffset.x;
        node.y = world.y + this.dragNodeOffset.y;
        node.vx = 0;
        node.vy = 0;
        if (this.dragStartScreen) {
          const ddx = screenX - this.dragStartScreen.x;
          const ddy = screenY - this.dragStartScreen.y;
          this.dragMovedDistance = Math.max(
            this.dragMovedDistance,
            Math.sqrt(ddx * ddx + ddy * ddy)
          );
        }
        this.markNodeSpatialIndexDirty();
      }
      return;
    }

    if (this.dragAnnotationState) {
      const state = this.dragAnnotationState;
      const item = (this.plugin.data.annotations || []).find((entry) => entry.id === state.id);
      if (item) {
        const world = this.screenToWorld(screenX, screenY);
        item.x = world.x + state.offsetX;
        item.y = world.y + state.offsetY;
        state.moved = true;
        this.requestFrame();
      }
      return;
    }

    if (this.panDrag) {
      const dx = screenX - this.panDrag.startX;
      const dy = screenY - this.panDrag.startY;
      this.panDragMovedDistance = Math.max(this.panDragMovedDistance, Math.sqrt(dx * dx + dy * dy));
      this.cameraTarget.x = this.panDrag.startCameraX - dx / this.panDrag.startZoom;
      this.cameraTarget.y = this.panDrag.startCameraY - dy / this.panDrag.startZoom;
      this.persistViewState();
      return;
    }

    const hoverNode = this.getNodeAtScreen(screenX, screenY);
    this.hoverNodeId = hoverNode ? hoverNode.id : null;
    const prevAnnId = this.hoverAnnotationId;
    const prevAnnPart = this.hoverAnnotationPart;
    if (!hoverNode) {
      const hitAnn = this.getAnnotationAtScreen(screenX, screenY);
      this.hoverAnnotationId = hitAnn ? hitAnn.item.id : null;
      this.hoverAnnotationPart = hitAnn ? hitAnn.part : null;
      this.canvasEl.toggleClass('is-annotation-hover', hitAnn?.part === 'move');
    } else {
      this.hoverAnnotationId = null;
      this.hoverAnnotationPart = null;
      this.canvasEl.removeClass(
        'is-annotation-hover',
        'is-annotation-resize',
        'is-annotation-resize-ew',
        'is-annotation-resize-ns'
      );
    }
    if (prevAnnId !== this.hoverAnnotationId || prevAnnPart !== this.hoverAnnotationPart) {
      this.requestFrame();
    }
  }

  onMouseDown(event) {
    this.requestFrame();
    if (this.gearMenuOpen) this.closeGearMenu();
    if (Date.now() < this.ignoreMouseUntilMs) return;
    if (event.button !== 0) return;

    const rect = this.canvasEl.getBoundingClientRect();
    const screenX = event.clientX - rect.left;
    const screenY = event.clientY - rect.top;
    if (this.consumeWavePress(screenX, screenY)) return;

    const node = this.getNodeAtScreen(screenX, screenY);
    if (this.linkSourceNodeId) {
      const sourceId = this.linkSourceNodeId;
      this.linkSourceNodeId = null;
      this.canvasEl.removeClass('is-wave-armed');
      if (node && node.id !== sourceId && !node.meta?.darkEnergy) {
        this.plugin.addCustomLinks([{ source: sourceId, target: node.id }]);
        this.kickLayoutSearch();
      }
      this.render();
      return;
    }
    const selectionToggleModifier = this.getSelectionToggleModifier();
    const quickPreviewModifier = this.getQuickPreviewModifier();
    const boxSelectModifier = this.getBoxSelectModifier();

    if (node) {
      if (this.isModifierActive(event, selectionToggleModifier)) {
        this.toggleNodeSelection(node.id);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (this.isModifierActive(event, this.plugin.getSettings().quick_pick_modifier)) {
        this.applySearchSelectionFromNode(node, { forceSource: 'name' });
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (this.isModifierActive(event, quickPreviewModifier)) {
        this.toggleQuickPreview(node.id, event.clientX, event.clientY);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const world = this.screenToWorld(screenX, screenY);
      const dragNodeIds = this.getDraggedNodeIds(node.id);
      this.positionDragAction = beginPositionAction(this, dragNodeIds, true);
      const seed = dragNodeIds.length === 1 ? this.nodeById.get(dragNodeIds[0]) : node;
      this.dragNodeId = seed.id;
      if (dragNodeIds.length > 1) {
        this.dragSelectionOffsets = new Map();
        for (const dragNodeId of dragNodeIds) {
          const dragNode = this.nodeById.get(dragNodeId);
          if (!dragNode) continue;
          this.dragSelectionOffsets.set(dragNodeId, {
            x: dragNode.x - world.x,
            y: dragNode.y - world.y,
          });
        }
        this.dragNodeOffset = { x: 0, y: 0 };
      } else {
        this.dragSelectionOffsets = null;
        this.dragNodeOffset = {
          x: seed.x - world.x,
          y: seed.y - world.y,
        };
      }
      this.dragStartScreen = { x: screenX, y: screenY };
      this.dragMovedDistance = 0;
      this.canvasEl.addClass('is-dragging');
      return;
    }

    if (this.boxSelectArmed || this.isModifierActive(event, boxSelectModifier)) {
      this.boxSelectDrag = {
        startX: screenX,
        startY: screenY,
        currentX: screenX,
        currentY: screenY,
        baselineSelection: event.shiftKey ? new Set(this.selectedNodeIds) : null,
      };
      this.boxSelectArmed = false;
      this.panDrag = null;
      this.canvasEl.addClass('is-dragging');
      return;
    }

    const hitAnn = this.getAnnotationAtScreen(screenX, screenY);
    if (hitAnn) {
      const world = this.screenToWorld(screenX, screenY);
      const m = hitAnn.metrics;
      this.dragAnnotationState = {
        id: hitAnn.item.id,
        part: hitAnn.part,
        offsetX: hitAnn.item.x - world.x,
        offsetY: hitAnn.item.y - world.y,
        startLeft: m.left,
        startTop: m.top,
        startWidth: m.width,
        startHeight: m.height,
        minWidth: m.minWidth,
        minHeight: m.minHeight,
        moved: false,
      };
      this.panDrag = null;
      this.canvasEl.addClass('is-dragging');
      return;
    }

    this.panDrag = {
      startX: screenX,
      startY: screenY,
      startCameraX: this.cameraTarget.x,
      startCameraY: this.cameraTarget.y,
      startZoom: this.cameraTarget.zoom,
    };
    this.panDragMovedDistance = 0;
    this.canvasEl.addClass('is-dragging');
  }

  onMouseUp(event = null, options = {}) {
    this.requestFrame();
    const fromTouch = !!(options && options.fromTouch);
    const suppressClick = !!(options && options.suppressClick);
    if (!fromTouch && Date.now() < this.ignoreMouseUntilMs) return;

    if (this.dragAnnotationState) {
      const state = this.dragAnnotationState;
      this.dragAnnotationState = null;
      this.canvasEl.removeClass('is-dragging');
      if (state.moved) {
        this.plugin.schedulePersist();
      } else if (!suppressClick && event && event.button === 0 && event.detail >= 2) {
        const item = (this.plugin.data.annotations || []).find((entry) => entry.id === state.id);
        if (item) this.editAnnotation(item);
      }
      return;
    }

    if (this.boxSelectDrag) {
      const selectedNodeIds = this.getNodeIdsInScreenRect(this.boxSelectDrag);
      this.setNodeSelection([...(this.boxSelectDrag.baselineSelection || []), ...selectedNodeIds]);
      this.boxSelectDrag = null;
      this.dragNodeId = null;
      this.dragSelectionOffsets = null;
      this.dragStartScreen = null;
      this.dragMovedDistance = 0;
      this.panDrag = null;
      this.canvasEl.removeClass('is-dragging');
      return;
    }

    let clickedNodeId = null;
    const hadDraggedNode = !!this.dragNodeId;
    const hadPanDrag = !!this.panDrag;
    const panDragMovedDistance = this.panDragMovedDistance;
    const didDragNodeMove = hadDraggedNode && this.dragMovedDistance > 3;
    const draggedNodeId = this.dragNodeId;
    const draggedNodeIds =
      this.dragSelectionOffsets instanceof Map && this.dragSelectionOffsets.size > 0
        ? Array.from(this.dragSelectionOffsets.keys())
        : draggedNodeId
          ? [draggedNodeId]
          : [];
    if (draggedNodeId) {
      if (this.dragMovedDistance <= 3) clickedNodeId = draggedNodeId;
      for (const movedNodeId of draggedNodeIds) {
        const draggedNode = this.nodeById.get(movedNodeId);
        if (!draggedNode || !this.plugin.isPinned(movedNodeId)) continue;
        const pinMode = this.plugin.getPinMode(movedNodeId);
        if (pinMode === 'grid') {
          const snapped = this.snapPositionToGrid(movedNodeId, draggedNode.x, draggedNode.y);
          draggedNode.x = snapped.x;
          draggedNode.y = snapped.y;
          draggedNode.vx = 0;
          draggedNode.vy = 0;
          this.plugin.setPin(movedNodeId, { x: snapped.x, y: snapped.y }, { mode: 'grid' });
        } else {
          this.plugin.setPin(
            movedNodeId,
            { x: draggedNode.x, y: draggedNode.y },
            { mode: 'exact' }
          );
        }
      }
    }

    this.dragNodeId = null;
    this.dragSelectionOffsets = null;
    this.dragStartScreen = null;
    this.dragMovedDistance = 0;
    this.panDrag = null;
    this.panDragMovedDistance = 0;
    this.canvasEl.removeClass('is-dragging');

    finishPositionAction(this, this.positionDragAction, !didDragNodeMove);
    this.positionDragAction = null;
    if (didDragNodeMove) this.kickLayoutSearch();

    const isBackgroundClick = !hadDraggedNode && hadPanDrag && panDragMovedDistance <= 3;
    if (isBackgroundClick) {
      this.clearNodeSelection();
      this.boxSelectArmed = false;
    }

    if (
      !suppressClick &&
      clickedNodeId &&
      draggedNodeIds.length <= 1 &&
      event &&
      event.button === 0
    ) {
      this.clickFlashNodeId = clickedNodeId;
      this.clickFlashUntilMs = Date.now() + 180;
      if (this.nodeById.get(clickedNodeId)?.meta?.subgraph) {
        if (event.detail >= 2) this.openSubgraphSeparately(clickedNodeId);
        else this.toggleNodeSelection(clickedNodeId);
      } else this.openNodeFile(clickedNodeId);
    }
  }

  closeQuickPreview() {
    if (!this.quickPreviewEl) return;
    this.quickPreviewEl.classList.remove('is-open');
    this.quickPreviewNodeId = null;
    this.quickPreviewLoadToken += 1;
  }

  async toggleQuickPreview(nodeId, clientX, clientY) {
    if (!this.quickPreviewEl || !this.quickPreviewTitleEl || !this.quickPreviewBodyEl) return;
    const isOpen = this.quickPreviewEl.classList.contains('is-open');
    if (isOpen && this.quickPreviewNodeId === nodeId) {
      this.closeQuickPreview();
      return;
    }

    this.quickPreviewNodeId = nodeId;
    const rect = this.wrapEl.getBoundingClientRect();
    const panelWidth = 380;
    const panelHeight = 360;
    const offset = 12;
    const targetLeft = Number(clientX) - rect.left + offset;
    const targetTop = Number(clientY) - rect.top + offset;
    const maxLeft = Math.max(8, this.viewWidth - panelWidth - 8);
    const maxTop = Math.max(8, this.viewHeight - panelHeight - 8);
    const clampedLeft = Math.max(8, Math.min(maxLeft, targetLeft));
    const clampedTop = Math.max(8, Math.min(maxTop, targetTop));
    this.quickPreviewEl.style.left = `${clampedLeft}px`;
    this.quickPreviewEl.style.top = `${clampedTop}px`;
    this.quickPreviewEl.classList.add('is-open');

    this.quickPreviewTitleEl.setText(nodeId);
    this.quickPreviewBodyEl.setText('Loading...');
    const loadToken = ++this.quickPreviewLoadToken;

    const abstractFile = this.app.vault.getAbstractFileByPath(nodeId);
    if (
      !abstractFile ||
      typeof abstractFile.extension !== 'string' ||
      abstractFile.extension.toLowerCase() !== 'md'
    ) {
      if (loadToken !== this.quickPreviewLoadToken) return;
      this.quickPreviewBodyEl.setText('Preview is available only for Markdown nodes.');
      return;
    }

    const markdownText = await this.app.vault.cachedRead(abstractFile);
    if (loadToken !== this.quickPreviewLoadToken) return;
    const sourcePath = abstractFile.path || nodeId;
    this.quickPreviewTitleEl.setText(sourcePath);
    this.quickPreviewBodyEl.empty();

    if (MarkdownRenderer && typeof MarkdownRenderer.render === 'function') {
      await MarkdownRenderer.render(
        this.app,
        markdownText || '',
        this.quickPreviewBodyEl,
        sourcePath,
        this
      );
    } else if (MarkdownRenderer && typeof MarkdownRenderer.renderMarkdown === 'function') {
      await MarkdownRenderer.renderMarkdown(
        markdownText || '',
        this.quickPreviewBodyEl,
        sourcePath,
        this
      );
    } else {
      this.quickPreviewBodyEl.setText(markdownText || '(empty)');
    }

    if (loadToken !== this.quickPreviewLoadToken) return;
    if (!markdownText || !markdownText.trim()) this.quickPreviewBodyEl.setText('(empty)');
    this.quickPreviewBodyEl.scrollTop = 0;
  }

  onWheel(event) {
    this.requestFrame();
    if (Date.now() < this.ignoreMouseUntilMs) return;

    event.preventDefault();

    const rect = this.canvasEl.getBoundingClientRect();
    const screenX = event.clientX - rect.left;
    const screenY = event.clientY - rect.top;

    const before = this.screenToWorldWithCamera(screenX, screenY, this.cameraTarget);

    const zoomFactor = Math.pow(ZOOM_STEP_FACTOR, -event.deltaY / 100);
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.cameraTarget.zoom * zoomFactor));
    this.cameraTarget.zoom = nextZoom;

    const after = this.screenToWorldWithCamera(screenX, screenY, this.cameraTarget);
    this.cameraTarget.x += before.x - after.x;
    this.cameraTarget.y += before.y - after.y;

    this.persistViewState();
  }

  // Touch navigation on mobile: one finger drags node/pans scene, two fingers pinch+pan camera.
  onTouchStart(event) {
    this.requestFrame();
    if (!event.touches || event.touches.length === 0) return;
    // Canvas gestures prevent the browser's default focus transfer. Release our editor
    // explicitly so Android does not reopen the keyboard on every subsequent gesture.
    const active = this.contentEl?.ownerDocument?.activeElement;
    if (
      active &&
      this.contentEl.contains(active) &&
      (active.matches?.('input, textarea') || active.isContentEditable)
    )
      active.blur();
    this.ignoreMouseUntilMs = Date.now() + 700;
    if (event.cancelable) event.preventDefault();
    this.clearTouchLongPressTimer();

    if (event.touches.length >= 2) {
      this.startPinchGesture(event);
      return;
    }

    const point = this.getTouchScreenPoint(event.touches[0]);
    if (!point) return;
    if (this.consumeWavePress(point.x, point.y)) return;
    const node = this.startSingleTouchGesture(point);
    this.scheduleTouchLongPress(
      node?.id ?? null,
      event.touches[0].clientX,
      event.touches[0].clientY
    );
  }

  onTouchMove(event) {
    this.requestFrame();
    if (!event.touches || event.touches.length === 0) return;
    this.ignoreMouseUntilMs = Date.now() + 700;
    if (event.cancelable) event.preventDefault();

    if (event.touches.length >= 2) {
      this.clearTouchLongPressTimer();
      if (!this.touchGesture || this.touchGesture.mode !== 'pinch') {
        this.startPinchGesture(event);
      }
      this.updatePinchGesture(event);
      return;
    }

    const point = this.getTouchScreenPoint(event.touches[0]);
    if (!point) return;
    this.lastCursorScreen = { x: point.x, y: point.y };
    if (this.touchGesture && this.touchGesture.mode === 'single') {
      const dx = point.x - this.touchGesture.startX;
      const dy = point.y - this.touchGesture.startY;
      const moved = Math.sqrt(dx * dx + dy * dy);
      if (moved > 10) {
        this.touchGesture.moved = true;
        this.clearTouchLongPressTimer();
      }
      if (this.touchGesture.longPressTriggered) return;
    }

    if (this.dragNodeId) {
      const node = this.nodeById.get(this.dragNodeId);
      if (node) {
        const world = this.screenToWorld(point.x, point.y);
        node.x = world.x + this.dragNodeOffset.x;
        node.y = world.y + this.dragNodeOffset.y;
        node.vx = 0;
        node.vy = 0;
        if (this.dragStartScreen) {
          const ddx = point.x - this.dragStartScreen.x;
          const ddy = point.y - this.dragStartScreen.y;
          this.dragMovedDistance = Math.max(
            this.dragMovedDistance,
            Math.sqrt(ddx * ddx + ddy * ddy)
          );
        }
        this.markNodeSpatialIndexDirty();
      }
      return;
    }

    if (!this.panDrag) {
      this.panDrag = {
        startX: point.x,
        startY: point.y,
        startCameraX: this.cameraTarget.x,
        startCameraY: this.cameraTarget.y,
        startZoom: this.cameraTarget.zoom,
      };
      this.canvasEl.addClass('is-dragging');
    }

    const dx = point.x - this.panDrag.startX;
    const dy = point.y - this.panDrag.startY;
    this.cameraTarget.x = this.panDrag.startCameraX - dx / this.panDrag.startZoom;
    this.cameraTarget.y = this.panDrag.startCameraY - dy / this.panDrag.startZoom;
    this.persistViewState();
  }

  onTouchEnd(event) {
    this.requestFrame();
    this.ignoreMouseUntilMs = Date.now() + 700;
    if (event && event.cancelable) event.preventDefault();

    const touchesCount = event && event.touches ? event.touches.length : 0;

    if (touchesCount >= 2) {
      this.clearTouchLongPressTimer();
      this.startPinchGesture(event);
      return;
    }

    if (touchesCount === 1) {
      const point = this.getTouchScreenPoint(event.touches[0]);
      finishPositionAction(this, this.positionDragAction);
      this.positionDragAction = null;
      this.touchGesture = null;
      this.dragNodeId = null;
      this.dragStartScreen = null;
      this.dragMovedDistance = 0;
      if (point) {
        this.panDrag = {
          startX: point.x,
          startY: point.y,
          startCameraX: this.cameraTarget.x,
          startCameraY: this.cameraTarget.y,
          startZoom: this.cameraTarget.zoom,
        };
      }
      this.canvasEl.addClass('is-dragging');
      return;
    }

    const hadLongPress =
      !!this.touchGesture &&
      this.touchGesture.mode === 'single' &&
      !!this.touchGesture.longPressTriggered;
    this.touchGesture = null;
    this.clearTouchLongPressTimer();
    this.onMouseUp({ button: 0 }, { fromTouch: true, suppressClick: hadLongPress });
  }

  startSingleTouchGesture(point) {
    this.touchGesture = {
      mode: 'single',
      nodeId: null,
      startX: point.x,
      startY: point.y,
      moved: false,
      longPressTriggered: false,
    };
    this.lastCursorScreen = { x: point.x, y: point.y };

    const node = this.getNodeAtScreen(point.x, point.y);
    if (node) {
      this.touchGesture.nodeId = node.id;
      this.positionDragAction = beginPositionAction(this, [node.id], true);
      const world = this.screenToWorld(point.x, point.y);
      this.dragNodeId = node.id;
      this.dragNodeOffset = {
        x: node.x - world.x,
        y: node.y - world.y,
      };
      this.dragStartScreen = { x: point.x, y: point.y };
      this.dragMovedDistance = 0;
      this.canvasEl.addClass('is-dragging');
      return node;
    }

    this.panDrag = {
      startX: point.x,
      startY: point.y,
      startCameraX: this.cameraTarget.x,
      startCameraY: this.cameraTarget.y,
      startZoom: this.cameraTarget.zoom,
    };
    this.canvasEl.addClass('is-dragging');
    return null;
  }

  startPinchGesture(event) {
    const first = event && event.touches ? event.touches[0] : null;
    const second = event && event.touches ? event.touches[1] : null;
    if (!first || !second) return;

    const pointA = this.getTouchScreenPoint(first);
    const pointB = this.getTouchScreenPoint(second);
    if (!pointA || !pointB) return;

    const midX = (pointA.x + pointB.x) * 0.5;
    const midY = (pointA.y + pointB.y) * 0.5;
    const dist = Math.max(1, Math.hypot(pointA.x - pointB.x, pointA.y - pointB.y));
    const anchor = this.screenToWorldWithCamera(midX, midY, this.cameraTarget);

    finishPositionAction(this, this.positionDragAction);
    this.positionDragAction = null;
    this.dragNodeId = null;
    this.dragStartScreen = null;
    this.dragMovedDistance = 0;
    this.panDrag = null;
    this.clearTouchLongPressTimer();
    this.canvasEl.addClass('is-dragging');

    this.touchGesture = {
      mode: 'pinch',
      touchIdA: first.identifier,
      touchIdB: second.identifier,
      startDistance: dist,
      startCameraX: this.cameraTarget.x,
      startCameraY: this.cameraTarget.y,
      startCameraZoom: this.cameraTarget.zoom,
      anchorWorldX: anchor.x,
      anchorWorldY: anchor.y,
    };
  }

  updatePinchGesture(event) {
    this.requestFrame();
    if (!this.touchGesture || this.touchGesture.mode !== 'pinch') return;

    const touchA = this.findTouchById(event.touches, this.touchGesture.touchIdA);
    const touchB = this.findTouchById(event.touches, this.touchGesture.touchIdB);
    if (!touchA || !touchB) {
      this.startPinchGesture(event);
      return;
    }

    const pointA = this.getTouchScreenPoint(touchA);
    const pointB = this.getTouchScreenPoint(touchB);
    if (!pointA || !pointB) return;

    const midX = (pointA.x + pointB.x) * 0.5;
    const midY = (pointA.y + pointB.y) * 0.5;
    const dist = Math.max(1, Math.hypot(pointA.x - pointB.x, pointA.y - pointB.y));

    const zoomScale = dist / Math.max(1, this.touchGesture.startDistance);
    const nextZoom = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, this.touchGesture.startCameraZoom * zoomScale)
    );

    const cameraAtStartCenter = {
      x: this.touchGesture.startCameraX,
      y: this.touchGesture.startCameraY,
      zoom: nextZoom,
    };
    const worldAtCurrentCenter = this.screenToWorldWithCamera(midX, midY, cameraAtStartCenter);

    this.cameraTarget.zoom = nextZoom;
    this.cameraTarget.x =
      this.touchGesture.startCameraX + (this.touchGesture.anchorWorldX - worldAtCurrentCenter.x);
    this.cameraTarget.y =
      this.touchGesture.startCameraY + (this.touchGesture.anchorWorldY - worldAtCurrentCenter.y);
    this.persistViewState();
  }

  getTouchScreenPoint(touch) {
    if (!touch || !this.canvasEl) return null;
    const rect = this.canvasEl.getBoundingClientRect();
    return {
      x: touch.clientX - rect.left,
      y: touch.clientY - rect.top,
    };
  }

  findTouchById(touches, id) {
    if (!touches) return null;
    for (const touch of touches) {
      if (touch.identifier === id) return touch;
    }
    return null;
  }

  scheduleTouchLongPress(nodeId, clientX, clientY) {
    this.clearTouchLongPressTimer();
    this.touchLongPressTimer = window.setTimeout(() => {
      if (!this.touchGesture || this.touchGesture.mode !== 'single') return;
      if (this.touchGesture.moved || this.touchGesture.longPressTriggered) return;
      if (this.touchGesture.nodeId !== nodeId) return;

      finishPositionAction(this, this.positionDragAction, true);
      this.positionDragAction = null;
      this.touchGesture.longPressTriggered = true;
      this.dragNodeId = null;
      this.dragStartScreen = null;
      this.dragMovedDistance = 0;
      this.panDrag = null;
      this.canvasEl.removeClass('is-dragging');
      this.openTouchContextMenuAt(clientX, clientY);
    }, 450);
  }

  clearTouchLongPressTimer() {
    if (!this.touchLongPressTimer) return;
    window.clearTimeout(this.touchLongPressTimer);
    this.touchLongPressTimer = null;
  }

  openTouchContextMenuAt(clientX, clientY) {
    this.openContextMenuAt(clientX, clientY);
  }

  // Node context menu: standard Obsidian actions plus GraphFrontier actions.
  onContextMenu(event) {
    event.preventDefault();
    this.openContextMenuAt(event.clientX, event.clientY, event);
  }

  openContextMenuAt(clientX, clientY, event = null) {
    if (!this.canvasEl) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const screenX = clientX - rect.left;
    const screenY = clientY - rect.top;
    this.lastCursorScreen = { x: screenX, y: screenY };

    const node = this.getNodeAtScreen(screenX, screenY);
    if (!node) {
      const menu = new Menu(this.app);
      const position = this.screenToWorld(screenX, screenY);
      const sourceData = this.plugin?.data;
      const snapshot = this.selectedNodeIds?.size ? this.captureNodeActionTargets() : null;
      if (snapshot?.ids.length) {
        this.addCombineSubgraphItem(menu, snapshot, 'Combine into subgraph', position);
        this.addRemoveFromSubgraphItem(menu, snapshot);
        this.addSelectionActionsToMenu(menu, snapshot, clientX, clientY);
      } else {
        const hitAnn = this.getAnnotationAtScreen?.(screenX, screenY);
        if (hitAnn) {
          menu.addItem((item) =>
            item
              .setTitle('Edit text...')
              .setIcon('pencil')
              .onClick(() => {
                if (this.plugin?.data === sourceData) this.editAnnotation(hitAnn.item);
              })
          );
          menu.addItem((item) =>
            item
              .setTitle('Delete text')
              .setIcon('trash')
              .onClick(() => {
                if (this.plugin?.data === sourceData) this.removeAnnotation(hitAnn.item.id);
              })
          );
          this.showMenuAtPointer(menu, clientX, clientY, event);
          return;
        }
      }
      menu.addItem((item) =>
        item
          .setTitle('Create gravity node')
          .setIcon('orbit')
          .onClick(() => {
            if (this.plugin?.data !== sourceData) return;
            if (snapshot && !this.isNodeActionSnapshotCurrent(snapshot)) return;
            this.editDarkEnergy(null, position);
          })
      );
      menu.addItem((item) =>
        item
          .setTitle('Create text')
          .setIcon('type')
          .onClick(() => {
            if (this.plugin?.data !== sourceData) return;
            if (snapshot && !this.isNodeActionSnapshotCurrent(snapshot)) return;
            this.editAnnotation(null, position);
          })
      );
      this.showMenuAtPointer(menu, clientX, clientY, event);
      return;
    }
    this.showNodeContextMenu(node, clientX, clientY, event);
  }

  getAnnotationAtScreen(screenX, screenY) {
    const world = this.screenToWorld(screenX, screenY);
    return hitTestAnnotation(
      this.plugin?.data?.annotations,
      world.x,
      world.y,
      this.camera.zoom,
      this.ctx
    );
  }

  closeFloatingEditor() {
    this.closeInputSuggestMenu();
    this.floatingEditorSync = null;
    const cleanup = this.floatingEditorCleanup;
    this.floatingEditorCleanup = null;
    const wasEditingAnnotation = !!this.editingAnnotationId;
    this.editingAnnotationId = null;
    cleanup?.();
    this.floatingEditorEl?.remove?.();
    this.floatingEditorEl = null;
    if (wasEditingAnnotation) this.requestFrame();
  }

  openFloatingEditor(anchorWorld, renderFn, options = {}) {
    this.closeFloatingEditor();
    const host = this.wrapEl || this.contentEl;
    if (!host) return null;
    const opts = typeof options === 'function' ? { onCleanup: options } : options || {};
    const editorEl = host.createDiv({
      cls: opts.overlay
        ? 'graphfrontier-floating-overlay'
        : 'graphfrontier-sidepanel graphfrontier-floating-editor is-open',
    });
    const positionCard = () => {
      if (opts.overlay) return;
      const vw = this.viewWidth || 400;
      const vh = this.viewHeight || 300;
      const zoom = Math.max(this.camera?.zoom || 1, 0.0001);
      const targetNode = opts.nodeId ? this.nodeById?.get(opts.nodeId) : null;
      const ax = targetNode ? targetNode.x : anchorWorld.x;
      const ay = targetNode ? targetNode.y : anchorWorld.y;
      const sx = (ax - (this.camera?.x || 0)) * zoom + vw / 2;
      const sy = (ay - (this.camera?.y || 0)) * zoom + vh / 2;
      const clearance = Math.max(
        26,
        (targetNode ? this.getNodeRadius(targetNode) * zoom : 14) + 18
      );
      const panelW = Math.min(256, Math.max(180, vw - 16));
      const panelH = Math.min(vh - 16, editorEl.offsetHeight || opts.fallbackHeight || 270);
      let left;
      let top = Math.max(8, Math.min(sy - 30, Math.max(8, vh - panelH - 8)));
      if (vw - (sx + clearance) >= panelW) {
        left = sx + clearance;
      } else if (sx - clearance >= panelW + 8) {
        left = sx - clearance - panelW;
      } else {
        left = Math.max(8, Math.min(sx - panelW / 2, vw - panelW - 8));
        if (sy + clearance + panelH <= vh - 8) {
          top = sy + clearance;
        } else if (sy - clearance - panelH >= 8) {
          top = sy - clearance - panelH;
        }
      }
      editorEl.style.left = `${Math.round(left)}px`;
      editorEl.style.top = `${Math.round(top)}px`;
    };
    this.floatingEditorEl = editorEl;
    this.floatingEditorCleanup = opts.onCleanup || null;
    this.floatingEditorSync = opts.sync || (opts.overlay ? null : positionCard);
    renderFn(editorEl, () => this.closeFloatingEditor());
    positionCard();
    return editorEl;
  }

  editAnnotation(existing = null, position = { x: 0, y: 0 }) {
    const sourceData = this.plugin.data;
    const isNew = !existing;
    const initial = existing
      ? { ...existing }
      : {
          id: `${ANNOTATION_PREFIX}${this.plugin.createGroupId()}`,
          ...DEFAULT_ANNOTATION,
          ...position,
          selectAll: true,
        };
    if (isNew) this.setAnnotation(initial);
    const applyDraft = (item) => {
      if (this.plugin.data !== sourceData) {
        new Notice('Layout changed. Reopen the text editor.');
        return;
      }
      this.setAnnotation(item);
    };
    const deleteCurrent = () => {
      if (this.plugin.data === sourceData) this.removeAnnotation(initial.id);
    };
    const modal = new AnnotationModal(this, initial, applyDraft, deleteCurrent, {
      onChange: applyDraft,
    });
    if (this.wrapEl) {
      let cleaned = false;
      let syncInline = null;
      const finish = () => {
        if (cleaned) return;
        cleaned = true;
        modal.commitOnClose?.();
        modal.onClose?.();
      };
      this.openFloatingEditor(
        initial,
        (el, close) => {
          this.editingAnnotationId = initial.id;
          syncInline = modal.renderInlineEditor(el, close);
        },
        {
          overlay: true,
          onCleanup: finish,
          sync: () => syncInline?.(),
        }
      );
      this.requestFrame();
      return modal;
    }
    modal.open();
    return modal;
  }

  setAnnotation(item) {
    const items = (this.plugin.data.annotations || []).filter((entry) => entry.id !== item.id);
    this.plugin.data.annotations = normalizeAnnotations([...items, item]);
    this.plugin.schedulePersist();
    this.plugin.renderAllViews();
  }

  removeAnnotation(id) {
    this.plugin.data.annotations = (this.plugin.data.annotations || []).filter(
      (entry) => entry.id !== id
    );
    if (this.hoverAnnotationId === id) {
      this.hoverAnnotationId = null;
      this.hoverAnnotationPart = null;
      this.canvasEl?.removeClass(
        'is-annotation-hover',
        'is-annotation-resize',
        'is-annotation-resize-ew',
        'is-annotation-resize-ns'
      );
    }
    this.plugin.schedulePersist();
    this.plugin.renderAllViews();
  }

  startLinkingFromNode(nodeId) {
    this.linkSourceNodeId = nodeId;
    this.canvasEl?.addClass('is-wave-armed');
    new Notice('Click target node to link (Esc to cancel)');
    this.render();
  }

  onPaneMenu(menu, source) {
    super.onPaneMenu?.(menu, source);
    menu.addItem((item) =>
      item
        .setTitle('Backups...')
        .setIcon('archive')
        .onClick(() => (this.owner || this.plugin).openBackupsModal())
    );
  }

  openNodeListsModal() {
    (this.owner || this.plugin).openDataSettings();
  }

  addCombineSubgraphItem(menu, snapshot, title = 'Combine into subgraph', anchor = null) {
    menu.addItem((item) =>
      item
        .setTitle(title)
        .setIcon('group')
        .onClick(() => this.editSubgraph(null, snapshot, anchor))
    );
  }

  editSubgraph(node = null, snapshot = null, anchor = null) {
    if (snapshot && !this.isNodeActionSnapshotCurrent(snapshot)) return;
    const source = this.plugin.data;
    const selected = snapshot
      ? this.resolveNodeActionTargets(snapshot).map((entry) => entry.id)
      : [...this.selectedNodeIds].filter((id) => this.nodeById.has(id));
    if (!node && !selected.length) {
      new Notice('Select nodes to combine');
      return;
    }
    const points = selected.map((id) => this.nodeById.get(id));
    const initial = node?.meta?.subgraph || {
      id: `${SUBGRAPH_PREFIX}${this.plugin.createGroupId()}`,
      name: 'Subgraph',
      members: selected,
      x: points.reduce((sum, item) => sum + item.x, 0) / points.length,
      y: points.reduce((sum, item) => sum + item.y, 0) / points.length,
    };
    const modal = new SubgraphModal(this, initial, (item) => {
      if (source !== this.plugin.data)
        throw new Error('Layout changed. Reopen the subgraph editor.');
      this.setSubgraph(item);
    });
    if (this.wrapEl) {
      const anchorNodeId = anchor?.nodeId || node?.id || null;
      const anchorNode = anchorNodeId ? this.nodeById.get(anchorNodeId) : null;
      const anchorWorld =
        anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)
          ? { x: anchor.x, y: anchor.y }
          : anchorNode
            ? { x: anchorNode.x, y: anchorNode.y }
            : { x: initial.x, y: initial.y };
      this.openFloatingEditor(
        anchorWorld,
        (el, close) => modal.renderEditor(el, close, { floating: true }),
        {
          nodeId: anchorNodeId,
          fallbackHeight: 104,
          onCleanup: () => modal.onClose?.(),
        }
      );
      return modal;
    }
    modal.open();
    return modal;
  }

  captureGraphPositions(target) {
    const views = this.getScopeLeaves().map((leaf) => leaf.view);
    if (!views.includes(this)) views.push(this);
    // IDs have exactly one parent space. Merge open spaces; retain all closed/filtered ones.
    for (const view of [...views.filter((view) => view !== this), this]) {
      if (view !== this && !view.isOpen) continue;
      if (
        (view.graphDataRef && view.graphDataRef !== this.plugin.data) ||
        (view.subgraphScope && !view.hasValidSubgraphScope())
      )
        continue;
      for (const node of view.nodes) target.saved_positions[node.id] = { x: node.x, y: node.y };
    }
  }

  setSubgraph(item) {
    const data = this.plugin.data;
    const previous = data.subgraphs.find((group) => group.id === item.id);
    if (!item.id?.startsWith(SUBGRAPH_PREFIX) || !String(item.name || '').trim())
      throw new Error('Enter a valid subgraph name and ID');
    const members = [...new Set(item.members || [])];
    const parents = hierarchy(data.subgraphs);
    const parent = previous ? parents.get(item.id) : this.subgraphScope?.id;
    if (this.subgraphScope && !this.hasValidSubgraphScope())
      throw new Error('This subgraph is no longer available');
    if (previous) {
      if (JSON.stringify(members) !== JSON.stringify(previous.members))
        throw new Error('Membership is fixed; use Ungroup and create a new subgraph');
      if (!this.nodeById.has(item.id) && this.subgraphScope?.id !== item.id)
        throw new Error('Open the parent graph to edit this subgraph');
      this.captureGraphPositions(data);
      data.subgraphs = data.subgraphs.map((group) =>
        group.id === item.id ? { ...group, name: item.name.trim() } : group
      );
      this.subgraphsChanged(new Set([parent || null]));
      return data.subgraphs.find((group) => group.id === item.id);
    }
    if (!members.length) throw new Error('Select nodes to combine');
    for (const id of members) {
      if (
        id === item.id ||
        !this.nodeById.has(id) ||
        (parents.get(id) || null) !== (parent || null)
      )
        throw new Error('Select existing nodes from this graph');
    }
    this.captureGraphPositions(data);
    const points = members.map((id) => data.saved_positions[id]);
    const center = {
      x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
      y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
    };
    // Orbits around nodes left outside become exact pins below; origin keeps them for Ungroup.
    const orbitPins = {};
    for (const id of members) {
      const orbit = data.orbit_pins[id];
      if (orbit && !members.includes(orbit.anchor_id)) orbitPins[id] = { ...orbit };
    }
    const group = {
      id: item.id,
      name: item.name.trim(),
      members,
      ...center,
      origin: { ...center, orbit_pins: orbitPins },
    };
    translateMembers(data, members, -center.x, -center.y);
    data.saved_positions[item.id] = { ...center };
    data.subgraphs = normalizeSubgraphs([
      ...data.subgraphs.map((entry) =>
        entry.id === parent
          ? { ...entry, members: [...entry.members.filter((id) => !members.includes(id)), item.id] }
          : entry
      ),
      group,
    ]);
    reconcileOrbitSpaces(data);
    this.subgraphsChanged(new Set([parent || null, item.id]));
    return data.subgraphs.find((entry) => entry.id === item.id);
  }

  subgraphsChanged(affectedScopes) {
    const views = this.getScopeLeaves().map((leaf) => leaf.view);
    if (!views.includes(this)) views.push(this);
    for (const view of views) {
      const affected = affectedScopes.has(view.subgraphScope?.id || null);
      view.refreshFromVault({
        keepCamera: true,
        forceSavedPositions: affected,
        passive: !affected,
      });
      if (view.subgraphScope && !view.hasValidSubgraphScope()) {
        view.layoutPaused = true;
        view.layoutAutosaveDirty = false;
      } else if (affected) {
        // Mutation refreshes must wake immediately; only explicit restoration may pause.
        view.kickLayoutSearch();
      }
    }
  }

  // Members are stored relative to their container. Returning them to the parent graph places
  // them around the subgraph's origin, where they were combined, or around the container for
  // subgraphs saved without one. A grid pin whose cell another node took moves to the nearest
  // free cell; an orbit around a node outside returns when that node is in the parent graph,
  // otherwise the exact pin stays. Runs before the caller changes membership.
  moveMembersToParentSpace(group, members) {
    const data = this.plugin.data;
    const parent = hierarchy(data.subgraphs).get(group.id) || null;
    this.captureGraphPositions(data);
    const center =
      group.origin ||
      this.nodeById.get(group.id) ||
      data.saved_positions[group.id] ||
      data.pins[group.id] ||
      group;
    for (const member of members) {
      if (!data.saved_positions[member]) {
        const nested = data.subgraphs.find((item) => item.id === member);
        data.saved_positions[member] = nested ? { x: nested.x, y: nested.y } : { x: 0, y: 0 };
      }
    }
    translateMembers(data, members, center.x, center.y);

    const parents = hierarchy(data.subgraphs);
    const inParent = (id) => (parents.get(id) || null) === parent;
    const step = this.plugin.clampGridStep(this.plugin.getSettings().grid_step);
    const occupied = new Set(
      Object.entries(data.pins)
        .filter(([id]) => inParent(id) && !members.includes(id))
        .map(([, pin]) => this.gridKey(Math.round(pin.x / step), Math.round(pin.y / step)))
    );
    for (const id of members) {
      const orbit = group.origin?.orbit_pins?.[id];
      const anchorExists =
        orbit &&
        (data.saved_positions[orbit.anchor_id] ||
          this.nodeById.has(orbit.anchor_id) ||
          data.subgraphs.some((item) => item.id === orbit.anchor_id));
      if (anchorExists && inParent(orbit.anchor_id)) {
        data.orbit_pins[id] = { ...orbit };
        delete data.pins[id];
        continue;
      }
      const pin = data.pins[id];
      if (pin?.mode !== 'grid') continue;
      const key = this.gridKey(Math.round(pin.x / step), Math.round(pin.y / step));
      const cell = occupied.has(key)
        ? this.findNearestFreeGridCell(pin.x, pin.y, step, occupied)
        : { x: Math.round(pin.x / step) * step, y: Math.round(pin.y / step) * step };
      data.pins[id] = { ...pin, x: cell.x, y: cell.y };
      data.saved_positions[id] = { x: cell.x, y: cell.y };
      occupied.add(this.gridKey(Math.round(cell.x / step), Math.round(cell.y / step)));
    }
  }

  // Removes some members of a subgraph; removing all of them is Ungroup.
  removeFromSubgraph(id, memberIds) {
    const data = this.plugin.data;
    const group = data.subgraphs.find((item) => item.id === id);
    if (!group) throw new Error('Subgraph not found');
    const removed = group.members.filter((member) => memberIds.includes(member));
    if (!removed.length) return;
    if (removed.length === group.members.length) {
      this.ungroupSubgraph(id);
      return;
    }
    const parent = hierarchy(data.subgraphs).get(id);
    this.moveMembersToParentSpace(group, removed);
    const orbitPins = { ...group.origin?.orbit_pins };
    for (const member of removed) delete orbitPins[member];
    data.subgraphs = data.subgraphs.map((item) =>
      item.id === id
        ? {
            ...item,
            members: item.members.filter((member) => !removed.includes(member)),
            ...(item.origin ? { origin: { ...item.origin, orbit_pins: orbitPins } } : {}),
          }
        : item.id === parent
          ? { ...item, members: [...item.members, ...removed] }
          : item
    );
    reconcileOrbitSpaces(data);
    this.subgraphsChanged(new Set([parent || null, id]));
  }

  // Inside an open subgraph, members can return to the graph that holds it.
  addRemoveFromSubgraphItem(menu, snapshot) {
    if (!this.hasValidSubgraphScope()) return;
    menu.addItem((item) =>
      item
        .setTitle('Remove from subgraph')
        .setIcon('log-out')
        .onClick(() => {
          if (!this.hasValidSubgraphScope()) return;
          const ids = this.resolveNodeActionTargets(snapshot).map((node) => node.id);
          try {
            this.removeFromSubgraph(this.subgraphScope.id, ids);
          } catch (error) {
            new Notice(error.message);
          }
        })
    );
  }

  ungroupSubgraph(id) {
    const data = this.plugin.data;
    const group = data.subgraphs.find((item) => item.id === id);
    if (!group) throw new Error('Subgraph not found');
    const parent = hierarchy(data.subgraphs).get(id);
    this.moveMembersToParentSpace(group, group.members);
    data.subgraphs = data.subgraphs
      .filter((item) => item.id !== id)
      .map((item) => ({
        ...item,
        members: item.members.flatMap((member) => (member === id ? group.members : [member])),
      }));
    reconcileOrbitSpaces(data, id);
    for (const key of [
      'pins',
      'orbit_pins',
      'saved_positions',
      'saved_layout_pins',
      'saved_layout_orbit_pins',
      'node_force_multipliers',
      'strong_pull_nodes',
      'painted_edge_colors',
      'node_label_sizes',
      'node_visual_settings',
      'subgraph_cameras',
      'subgraph_filters',
    ])
      delete data[key]?.[id];
    this.subgraphsChanged(new Set([parent || null, id]));
  }

  async openSubgraphSeparately(id) {
    if (!this.plugin.data.subgraphs.some((item) => item.id === id))
      throw new Error('Subgraph not found');
    const workspace = this.app.workspace;
    const layout = this.plugin.getActiveLayoutFileName();
    const existing = workspace
      .getLeavesOfType(GRAPHFRONTIER_VIEW_TYPE)
      .find(
        (leaf) => leaf.view?.subgraphScope?.id === id && leaf.view.subgraphScope.layout === layout
      );
    if (existing) {
      await workspace.revealLeaf(existing);
      return existing.view;
    }
    const leaf = workspace.getLeaf('split');
    this.plugin.pendingSubgraphScopes ||= new WeakMap();
    this.plugin.pendingSubgraphScopes.set(leaf, { id, layout });
    try {
      await leaf.setViewState({
        type: GRAPHFRONTIER_VIEW_TYPE,
        state: { subgraph: { id, layout } },
        active: true,
      });
    } finally {
      this.plugin.pendingSubgraphScopes.delete(leaf);
    }
    await workspace.revealLeaf(leaf);
    return leaf.view;
  }

  editDarkEnergy(node = null, position = { x: 0, y: 0 }) {
    const sourceData = this.plugin.data;
    const isNew = !node;
    const initial = node?.meta?.darkEnergy || {
      id: `${PREFIX}${this.plugin.createGroupId()}`,
      name: 'Gravity node',
      queries: [],
      strength: 10,
      repulsion: 0,
      ...position,
    };
    if (isNew) this.setDarkEnergy(initial);
    const applyGravity = (item) => {
      if (this.plugin.data !== sourceData) {
        new Notice('Layout changed. Reopen the gravity node editor.');
        return;
      }
      this.setDarkEnergy(item);
    };
    const useFloating = !!this.wrapEl;
    const modal = new DarkEnergyModal(this, initial, applyGravity, {
      onChange: applyGravity,
      onDelete:
        !isNew || useFloating
          ? () => {
              if (this.plugin.data === sourceData) this.removeDarkEnergy({ id: initial.id });
            }
          : null,
    });
    if (useFloating) {
      this.openFloatingEditor(
        initial,
        (el, close) => modal.renderEditor(el, close, { floating: true }),
        {
          nodeId: initial.id,
          onCleanup: () => modal.onClose?.(),
        }
      );
      return modal;
    }
    modal.open();
    return modal;
  }

  setDarkEnergy(item) {
    const existing = this.plugin.data.dark_energy.some((entry) => entry.id === item.id);
    const liveNode = this.nodeById?.get(item.id);
    const nextItem = liveNode ? { ...item, x: liveNode.x, y: liveNode.y } : item;
    if (!existing && this.hasValidSubgraphScope()) {
      this.plugin.data.subgraphs = this.plugin.data.subgraphs.map((group) =>
        group.id === this.subgraphScope.id
          ? { ...group, members: [...group.members, nextItem.id] }
          : group
      );
      this.plugin.data.saved_positions[nextItem.id] = { x: nextItem.x, y: nextItem.y };
    }
    const items = (this.plugin.data.dark_energy || []).filter((entry) => entry.id !== nextItem.id);
    this.plugin.data.dark_energy = normalizeDarkEnergy([...items, nextItem], (query) =>
      this.plugin.parseGroupQuery(query)
    );
    this.plugin.schedulePersist();
    this.plugin.refreshAllViews({ passive: true });
    this.kickLayoutSearch();
  }

  removeDarkEnergy(node) {
    const data = this.plugin.data;
    data.subgraphs = data.subgraphs.map((group) => ({
      ...group,
      members: group.members.filter((id) => id !== node.id),
    }));
    data.dark_energy = (data.dark_energy || []).filter((item) => item.id !== node.id);
    for (const key of [
      'pins',
      'orbit_pins',
      'saved_positions',
      'saved_layout_pins',
      'saved_layout_orbit_pins',
      'node_force_multipliers',
      'strong_pull_nodes',
      'painted_edge_colors',
      'node_label_sizes',
      'node_visual_settings',
    ]) {
      delete data[key]?.[node.id];
    }
    for (const key of ['orbit_pins', 'saved_layout_orbit_pins']) {
      for (const [id, pin] of Object.entries(data[key])) {
        if (pin.anchor_id === node.id) delete data[key][id];
      }
    }
    this.plugin.schedulePersist();
    this.plugin.refreshAllViews({ passive: true });
    this.kickLayoutSearch();
  }

  showNodeContextMenu(node, clientX, clientY, sourceMouseEvent = null) {
    const menu = buildNodeContextMenu(this, node, clientX, clientY);
    this.showMenuAtPointer(menu, clientX, clientY, sourceMouseEvent);
  }

  groupVisualMenuTarget(rowState) {
    const source = this.plugin.data;
    const layout = this.plugin.getActiveLayoutFileName();
    const current = () =>
      source === this.plugin.data &&
      layout === this.plugin.getActiveLayoutFileName() &&
      this.groupEditorRows.includes(rowState) &&
      this.plugin.data.groups.find((group) => group.id === rowState.id);
    const update = (key, value) => {
      const group = current();
      if (!group) return;
      const next = { ...group, settings: { ...(group.settings || {}) } };
      if (key === 'node_color') {
        next.color = value;
        rowState.colorInput.value = value;
        rowState.refreshSwatch?.();
      } else if (key === null) {
        next.settings = Object.fromEntries(
          Object.entries(next.settings).filter(
            ([key]) => key === 'strong_pull' || key === 'strong_pull_multiplier'
          )
        );
      } else if (value === null) delete next.settings[key];
      else next.settings[key] = value;
      rowState.settings = { ...next.settings };
      rowState.refreshSwatch?.();
      if (!Object.keys(next.settings).length) delete next.settings;
      this.plugin.updateGroups(
        this.plugin.data.groups.map((entry) => (entry.id === rowState.id ? next : entry))
      );
    };
    return {
      current,
      value: (key) =>
        key === 'node_color'
          ? current()?.color || rowState.colorInput.value
          : (current()?.settings?.[key] ??
            this.plugin.getSettings()[key] ??
            DEFAULT_DATA.settings[key]),
      inherited: (key) => key !== 'node_color' && current()?.settings?.[key] == null,
      set: update,
      reset: () => update(null, null),
      canReset: () =>
        Object.keys(current()?.settings || {}).some(
          (key) => key !== 'strong_pull' && key !== 'strong_pull_multiplier'
        ),
    };
  }

  addVisualSettingsToMenu(
    menu,
    node,
    clientX,
    clientY,
    snapshot = this.captureNodeActionTargets(node),
    options = {}
  ) {
    const group = options.group ? this.groupVisualMenuTarget(options.group) : null;
    const displayNodes = snapshot.ids.map((id) => this.nodeById.get(id)).filter(Boolean);
    if (!displayNodes.length && node) displayNodes.push(node);
    const syncControls = [];
    for (const spec of NODE_VISUAL_SETTINGS) {
      const eligible = (entry) => !spec.edges || !entry.meta?.darkEnergy;
      const nodes = displayNodes.filter(eligible);
      if (!nodes.length && !group) continue;
      menu.addItem((item) => {
        item.setTitle(spec.label);
        const controls = item.dom.createDiv({
          cls: 'graphfrontier-node-text-size graphfrontier-node-visual-control',
        });
        if (['arrow_shape', 'edge_pattern'].includes(spec.key)) {
          controls.addClass('graphfrontier-style-picker-control');
          const targets = () => this.resolveNodeActionTargets(snapshot).filter(eligible);
          const selected = linkStylePicker(controls, spec, (value) => {
            if (group) group.set(spec.key, value);
            else for (const n of targets()) this.plugin.setNodeVisualSetting(n.id, spec.key, value);
            syncControls.forEach((fn) => fn());
          });
          const sync = () => {
            const values = group
              ? [group.value(spec.key)]
              : targets().map((n) => getNodeVisualSetting(this.plugin, n.id, spec.key));
            selected(values.every((v) => v === values[0]) ? values[0] : null);
            if (spec.key !== 'edge_pattern')
              item.dom.style.display = (
                group
                  ? group.value('show_arrows')
                  : targets().some((n) => getNodeVisualSetting(this.plugin, n.id, 'show_arrows'))
              )
                ? ''
                : 'none';
          };
          syncControls.push(sync);
          sync();
          keepMenuOpen(controls);
          return;
        }
        const input = controls.createEl(spec.type === 'boolean' ? 'button' : 'input', {
          type: spec.type === 'color' ? 'color' : spec.type === 'boolean' ? 'button' : 'range',
          cls:
            spec.type === 'color'
              ? 'graphfrontier-group-color-input'
              : spec.type === 'boolean'
                ? 'graphfrontier-toggle-btn'
                : 'graphfrontier-sidepanel-slider',
        });
        // A slider over a list of values moves by position: 0 is the first value.
        input.min = String(spec.values ? 0 : spec.min);
        input.max = String(spec.values ? spec.values.length - 1 : spec.max);
        input.step = String(spec.values ? 1 : spec.step);
        input.setAttribute('aria-label', `${group ? 'Group' : 'Node'} ${spec.label.toLowerCase()}`);
        const value =
          spec.type === 'color' || spec.type === 'boolean'
            ? null
            : controls.createSpan({ cls: 'graphfrontier-sidepanel-value' });
        const sync = () => {
          const current = this.resolveNodeActionTargets(snapshot).filter(eligible);
          const values = group
            ? [group.value(spec.key)]
            : (current.length ? current : nodes).map((entry) =>
                getNodeVisualSetting(this.plugin, entry.id, spec.key)
              );
          const mixed = values.some((entry) => entry !== values[0]);
          const inherited = group
            ? group.inherited(spec.key)
            : (current.length ? current : nodes).every(
                (entry) => getNodeVisualOverride(this.plugin, entry.id, spec.key) === null
              );
          input.value =
            spec.type === 'color'
              ? getColorInputValue(values[0] ?? this.canvasTheme?.mutedText, '#9ea4af')
              : spec.values
                ? String(Math.max(0, spec.values.indexOf(Number(values[0]))))
                : String(values[0] ?? '');
          if (spec.key === 'node_color') {
            const shapeTarget = (current.length ? current : nodes)[0];
            applySwatchShape(
              input,
              group
                ? group.value('node_shape')
                : shapeTarget
                  ? getNodeVisualSetting(this.plugin, shapeTarget.id, 'node_shape')
                  : this.plugin.getSettings().node_shape
            );
          }
          if (spec.type === 'boolean') {
            input.checked = values[0] === true;
            input.toggleClass('is-on', input.checked);
            input.setAttribute('aria-pressed', String(input.checked));
          }
          if (['reverse_arrows', 'arrow_shape', 'arrow_size', 'arrow_zoom'].includes(spec.key))
            item.dom.style.display = (
              group
                ? group.value('show_arrows')
                : (current.length ? current : nodes).some((entry) =>
                    getNodeVisualSetting(this.plugin, entry.id, 'show_arrows')
                  )
            )
              ? ''
              : 'none';
          value?.setText(
            mixed
              ? 'Mixed'
              : spec.values
                ? spec.names[spec.values[Number(input.value)]]
                : this.formatSliderValue(Number(input.value), spec.step)
          );
          input.setAttribute('aria-valuetext', mixed ? 'Mixed' : String(values[0]));
          input.setAttribute(
            'title',
            mixed
              ? 'Mixed values'
              : inherited
                ? 'Global value'
                : group
                  ? 'Group value'
                  : 'Individual value'
          );
          item.setTitle(spec.label + (mixed ? ' (Mixed)' : ''));
        };
        syncControls.push(sync);
        sync();
        keepMenuOpen(controls);
        input.addEventListener(spec.type === 'boolean' ? 'click' : 'input', () => {
          if (spec.type === 'boolean') input.checked = !input.checked;
          const settingValue =
            spec.type === 'color'
              ? input.value
              : spec.type === 'boolean'
                ? input.checked
                : spec.values
                  ? spec.values[Number(input.value)]
                  : Number(input.value);
          if (group) group.set(spec.key, settingValue);
          for (const entry of this.resolveNodeActionTargets(snapshot).filter(eligible)) {
            this.plugin.setNodeVisualSetting(entry.id, spec.key, settingValue);
          }
          syncControls.forEach((sync) => sync());
        });
      });
    }

    menu.addItem((item) => {
      item.dom.addClass('graphfrontier-trailing-menu-icon');
      item.setIcon('rotate-ccw').onClick(() => {
        if (group) group.reset();
        for (const entry of this.getNodeVisualResetTargets(snapshot))
          this.plugin.resetNodeVisualSettings(entry.id);
        syncControls.forEach((sync) => sync());
      });
      item.setTitle('Reset visual settings');
      const syncReset = () => {
        const count = group
          ? Number(group.canReset())
          : this.getNodeVisualResetTargets(snapshot).length;
        item.setDisabled(count === 0);
      };
      syncControls.push(syncReset);
      syncReset();
    });
  }

  // Strong pull sits beside Visual settings as one slider: 0 turns it off, 1-20 set its force.
  // Nodes whose pull comes from a group are switched off with an explicit x1 override.
  addStrongPullSliderToMenu(menu, snapshot, options = {}) {
    const group = options.group ? this.groupVisualMenuTarget(options.group) : null;
    const targets = () =>
      this.resolveNodeActionTargets(snapshot).filter((entry) => !entry.meta?.darkEnergy);
    const initial = group ? [] : targets();
    if (!group && !initial.length) return;
    const strength = (nodeId) =>
      this.plugin.isStrongPullNode(nodeId) || this.plugin.getNodeMultiplier(nodeId) > 1
        ? this.plugin.getNodeMultiplier(nodeId)
        : 0;
    const setStrength = (nodeId, value) => {
      if (value > 0) this.plugin.setNodeMultiplier(nodeId, value, { mode: 'strong-pull' });
      else if (this.plugin.getGroupVisualSettings(nodeId)?.strong_pull)
        this.plugin.setNodeMultiplier(nodeId, 1, { mode: 'manual' });
      else this.plugin.clearNodeMultiplier(nodeId);
    };
    menu.addItem((item) => {
      item.dom.addClass('graphfrontier-trailing-menu-icon');
      item.setTitle('Strong pull').setIcon('zap');
      const controls = item.dom.createDiv({ cls: 'graphfrontier-node-visual-control' });
      const input = controls.createEl('input', {
        type: 'range',
        cls: 'graphfrontier-sidepanel-slider',
      });
      input.min = '0';
      input.max = String(NODE_MULTIPLIER_MAX);
      input.step = '1';
      input.setAttribute('aria-label', 'Strong pull');
      const value = controls.createSpan({ cls: 'graphfrontier-sidepanel-value' });
      const sync = () => {
        const current = targets();
        const values = group
          ? [group.current()?.settings?.strong_pull ? group.value('strong_pull_multiplier') : 0]
          : (current.length ? current : initial).map((entry) => strength(entry.id));
        input.value = String(values[0]);
        value.setText(
          values.some((entry) => entry !== values[0]) ? 'Mixed' : values[0] ? input.value : 'Off'
        );
      };
      sync();
      keepMenuOpen(controls);
      input.addEventListener('input', () => {
        const next = Math.round(Number(input.value)) || 0;
        if (group) {
          if (next > 0)
            group.set('strong_pull_multiplier', this.plugin.clampStrongPullMultiplier(next));
          group.set('strong_pull', next > 0 ? true : null);
        } else for (const entry of targets()) setStrength(entry.id, next);
        sync();
      });
    });
  }

  // Per-anchor orbit distance slider shown beneath Pin linked while orbit links are active.
  addOrbitDistanceSliderToMenu(menu, nodeId) {
    if (!this.getAnchoredOrbitNodeIds(nodeId).length) return;
    menu.addItem((item) => {
      item.dom.addClass('graphfrontier-trailing-menu-icon');
      item.setTitle('Orbit distance').setIcon('orbit');
      const controls = item.dom.createDiv({ cls: 'graphfrontier-node-visual-control' });
      const input = controls.createEl('input', {
        type: 'range',
        cls: 'graphfrontier-sidepanel-slider',
      });
      input.min = String(ORBIT_DISTANCE_MIN);
      input.max = String(ORBIT_DISTANCE_MAX);
      input.step = '1';
      input.setAttribute('aria-label', 'Orbit distance');
      const value = controls.createSpan({ cls: 'graphfrontier-sidepanel-value' });
      const sync = () => {
        const current = this.getAnchoredOrbitDistance(nodeId);
        input.value = String(current);
        value.setText(String(current));
      };
      sync();
      keepMenuOpen(controls);
      input.addEventListener('input', () => {
        const next = Number(input.value);
        if (!Number.isFinite(next)) return;
        this.setAnchoredOrbitDistance(nodeId, next);
        sync();
      });
    });
  }

  addContextSubmenuItem(menu, options) {
    menu.addItem((item) => item.setTitle(options.title).setIcon(options.icon || 'chevron-right'));
    const menuItem = menu.items[menu.items.length - 1];
    if (menuItem && typeof menuItem.setSubmenu === 'function') {
      const submenu = menuItem.setSubmenu();
      options.fillSubmenu(submenu, menuItem);
      return;
    }
    if (!menuItem) return;
    menuItem.onClick(() => {
      const submenu = new Menu(this.app);
      options.fillSubmenu(submenu);
      this.contentEl.win.setTimeout(() => {
        this.showMenuAtPointer(submenu, options.clientX, options.clientY, null);
      }, 0);
    });
  }

  addLinkedNodesActionsToMenu(menu, nodeId) {
    menu.addItem((item) =>
      item
        .setTitle('Pin linked nodes')
        .setIcon('pin')
        .onClick(async () => {
          await this.pinLinkedNodes(nodeId);
        })
    );
    menu.addItem((item) =>
      item
        .setTitle('Pin linked nodes to grid')
        .setIcon('pin')
        .onClick(async () => {
          await this.pinLinkedNodesToGrid(nodeId);
        })
    );
    menu.addItem((item) =>
      item
        .setTitle('Pin linked nodes to orbit')
        .setIcon('orbit')
        .onClick(async () => {
          await this.pinLinkedNodesToOrbit(nodeId);
        })
    );
    menu.addItem((item) =>
      item
        .setTitle('Unpin linked nodes')
        .setIcon('pin-off')
        .onClick(async () => {
          await this.unpinLinkedNodes(nodeId);
        })
    );
  }

  addAttachmentNodesActionsToMenu(menu, nodeId) {
    menu.addItem((item) =>
      item
        .setTitle('Pin attachments')
        .setIcon('pin')
        .onClick(async () => {
          await this.pinLinkedNodes(nodeId, {
            targetKind: 'attachment',
            targetLabel: 'attachments',
          });
        })
    );
    menu.addItem((item) =>
      item
        .setTitle('Pin attachments to grid')
        .setIcon('pin')
        .onClick(async () => {
          await this.pinLinkedNodesToGrid(nodeId, {
            targetKind: 'attachment',
            targetLabel: 'attachments',
          });
        })
    );
    menu.addItem((item) =>
      item
        .setTitle('Pin attachments to orbit')
        .setIcon('orbit')
        .onClick(async () => {
          await this.pinLinkedNodesToOrbit(nodeId, {
            targetKind: 'attachment',
            targetLabel: 'attachments',
          });
        })
    );
    menu.addItem((item) =>
      item
        .setTitle('Unpin attachments')
        .setIcon('pin-off')
        .onClick(async () => {
          await this.unpinLinkedNodes(nodeId, {
            targetKind: 'attachment',
            targetLabel: 'attachments',
          });
        })
    );
  }

  showMenuAtPointer(menu, clientX, clientY, sourceMouseEvent = null) {
    if (sourceMouseEvent && typeof menu.showAtMouseEvent === 'function') {
      menu.showAtMouseEvent(sourceMouseEvent);
      return;
    }
    if (typeof menu.showAtPosition === 'function') {
      menu.showAtPosition({ x: clientX, y: clientY });
      return;
    }
    menu.showAtMouseEvent({
      clientX,
      clientY,
      preventDefault() {},
      stopPropagation() {},
    });
  }

  removeLinkedViewMenuItems(menu) {
    if (!menu || !Array.isArray(menu.items)) return;
    const blockedTitles = new Set([
      'open linked view',
      'open local graph',
      'open backlinks',
      'open outgoing links',
      'open outline',
    ]);

    menu.items = menu.items.filter((item) => {
      const title = this.getMenuItemTitleText(item).toLowerCase();
      if (!title) return true;
      return !blockedTitles.has(title);
    });
  }

  getMenuItemTitleText(item) {
    if (!item) return '';
    if (typeof item.title === 'string') return item.title.trim();
    if (item.titleEl && typeof item.titleEl.textContent === 'string')
      return item.titleEl.textContent.trim();
    if (item.dom && typeof item.dom.textContent === 'string') return item.dom.textContent.trim();
    return '';
  }

  async openLocalGraphForNode(nodeId) {
    const abstractFile = this.app.vault.getAbstractFileByPath(nodeId);
    if (!abstractFile || typeof abstractFile.path !== 'string') return;
    if (typeof abstractFile.extension === 'string' && abstractFile.extension.toLowerCase() !== 'md')
      return;

    const sourceLeaf = this.app.workspace.getLeaf('tab') || this.leaf;
    await sourceLeaf.openFile(abstractFile);
    this.app.workspace.setActiveLeaf(sourceLeaf, true, true);

    const localGraphLeaf =
      this.app.workspace.getLeavesOfType('localgraph')[0] ||
      this.app.workspace.getRightLeaf(true) ||
      this.app.workspace.getLeaf('tab') ||
      this.app.workspace.getLeaf(true);
    await localGraphLeaf.setViewState({ type: 'localgraph', state: {}, active: true });
    this.app.workspace.revealLeaf(localGraphLeaf);
  }

  // Hotkey command handlers: each command resolves a target node under cursor/focus.
  async togglePinUnderCursor() {
    const node = this.getNodeUnderCursor();
    if (!node) {
      new Notice('No node under cursor');
      return;
    }

    if (this.plugin.isPinned(node.id)) {
      this.plugin.removePin(node.id);
      this.kickLayoutSearch();
      new Notice(`Unpinned: ${node.id}`);
      return;
    }

    await this.pinNodeExact(node.id, { x: node.x, y: node.y });
    new Notice(`Pinned: ${node.id}`);
  }

  async promptSetMultiplierUnderCursor() {
    const node = this.getNodeUnderCursor();
    if (!node) {
      new Notice('No node under cursor');
      return;
    }
    await this.promptSetMultiplier(node.id);
  }

  async clearMultiplierUnderCursor() {
    const node = this.getNodeUnderCursor();
    if (!node) {
      new Notice('No node under cursor');
      return;
    }

    if (this.plugin.getNodeMultiplier(node.id) <= 1) {
      new Notice('Multiplier is already default');
      return;
    }

    this.plugin.clearNodeMultiplier(node.id);
    this.kickLayoutSearch();
    new Notice(`Force multiplier cleared: ${node.id}`);
  }

  getNodeUnderCursor() {
    if (!this.lastCursorScreen) return null;
    return this.getNodeAtScreen(this.lastCursorScreen.x, this.lastCursorScreen.y);
  }

  getCommandTargetNode() {
    const cursorNode = this.getNodeUnderCursor();
    if (cursorNode) return cursorNode;
    if (this.hoverNodeId && this.nodeById.has(this.hoverNodeId)) {
      return this.nodeById.get(this.hoverNodeId);
    }
    if (this.searchSelectedNodeId && this.nodeById.has(this.searchSelectedNodeId)) {
      return this.nodeById.get(this.searchSelectedNodeId);
    }
    return null;
  }

  getCommandTargetNodeOrNotice() {
    const node = this.getCommandTargetNode();
    if (node) return node;
    new Notice('No target node under cursor');
    return null;
  }

  async commandPinNode() {
    const snapshot = this.captureCommandNodeActionTargets();
    if (!snapshot.ids.length) return;
    const count = this.applyNodePinAction(snapshot, 'exact');
    new Notice(`Pinned: ${count} nodes`);
  }

  async commandToggleSelectionUnderCursor() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    this.toggleNodeSelection(node.id);
  }

  async commandArmBoxSelection() {
    this.boxSelectArmed = !this.boxSelectArmed;
    new Notice(this.boxSelectArmed ? 'Box selection armed' : 'Box selection disarmed');
  }

  async commandClearSelection() {
    if (this.selectedNodeIds.size <= 0) {
      new Notice('Selection is empty');
      return;
    }
    this.clearNodeSelection();
    new Notice('Selection cleared');
  }

  async commandExportStaticHtml(options = {}, { throwOnError = false, exactPath = false } = {}) {
    if (!String(options.exportPath || '').trim()) {
      new ExportModal(this.app, (destination) =>
        this.commandExportStaticHtml(
          {
            ...options,
            ...destination,
            assertCurrent: () => {
              options.assertCurrent?.();
              destination.assertCurrent();
            },
          },
          { throwOnError: true, exactPath: true }
        )
      ).open();
      return;
    }
    // UI errors stay in the modal; explicit-path API callers retain Notice/undefined failures.
    const reportFailure = (message) => {
      if (throwOnError) throw new Error(message);
      new Notice(message);
    };
    const exportPath = String(options.exportPath || '').trim() || 'graphfrontier-static.html';
    if (!this.canvasEl || !this.ctx) {
      reportFailure('Graph canvas is not ready');
      return;
    }

    let normalizedExportPath;
    try {
      normalizedExportPath = resolveVaultExportPath(this.app.vault, exportPath);
      if (exactPath && normalizedExportPath !== exportPath) {
        throw new Error('The export destination changed. Choose another filename.');
      }
    } catch (error) {
      reportFailure(error.message);
      return;
    }

    if (!hasExportPage()) {
      reportFailure('This build of GraphFrontier has no export page');
      return;
    }
    let snapshot;
    try {
      snapshot = await captureExportSnapshot(this, options);
    } catch (error) {
      reportFailure(`Cannot prepare the export: ${error?.message || error}`);
      return;
    }
    const visible = this.getFilterVisibleNodeIds();
    const nodeIds = new Set(
      this.nodes
        .map((node) => node.id)
        .filter((id) => !(visible instanceof Set) || visible.has(id))
        .filter((id) => !Array.isArray(options.nodeIds) || options.nodeIds.includes(id))
    );
    const edgeCount = this.edges.filter(
      (edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target)
    ).length;
    const title = `${this.app.vault.getName()} - GraphFrontier`;
    const html = buildExportHtml(snapshot, title);

    options.assertCurrent?.();
    try {
      await writeVaultExport(this.app.vault, normalizedExportPath, html, options);
      if (!exactPath) {
        new Notice(
          `Static HTML saved in vault ${normalizedExportPath.includes('/') ? 'at' : 'root:'} ${normalizedExportPath} (${nodeIds.size} nodes, ${edgeCount} links)`
        );
      }
      return { path: normalizedExportPath, nodeCount: nodeIds.size, edgeCount };
    } catch (error) {
      reportFailure(`Failed to write static HTML export: ${error.message || 'Unknown error'}`);
    }
  }

  async commandPinToGrid() {
    const snapshot = this.captureCommandNodeActionTargets();
    if (!snapshot.ids.length) return;
    const count = this.applyNodePinAction(snapshot, 'grid');
    new Notice(`Pinned: ${count} nodes`);
  }

  async commandUnpinNode() {
    const snapshot = this.captureCommandNodeActionTargets();
    if (!snapshot.ids.length) return;
    const count = this.applyNodePinAction(snapshot, 'unpin');
    new Notice(`Unpinned: ${count} nodes`);
  }

  async commandPinLinkedToOrbit() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    await this.pinLinkedNodesToOrbit(node.id);
  }

  async commandUnpinLinkedNodes() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    await this.unpinLinkedNodes(node.id);
  }

  async commandAddToSearch() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    this.applySearchSelectionFromNode(node, { forceSource: 'name' });
  }

  async commandShowLocalGraph() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    await this.openLocalGraphForNode(node.id);
  }

  async commandPinLinkedNodes() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    await this.pinLinkedNodes(node.id);
  }

  async commandPinLinkedNodesToGrid() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    await this.pinLinkedNodesToGrid(node.id);
  }

  async commandPaintEdges() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    await this.promptPickPaintedEdgeColor(node.id);
  }

  async commandClearPaintedEdges() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    if (!this.plugin.getPaintedEdgeColor(node.id)) {
      new Notice('No painted links on node');
      return;
    }
    this.plugin.clearPaintedEdgeColor(node.id);
    this.plugin.renderAllViews();
    new Notice(`Painted links cleared: ${node.id}`);
  }

  async commandStrongPull() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    const strong = this.plugin.clampStrongPullMultiplier(
      this.plugin.getSettings().strong_pull_multiplier
    );
    this.plugin.setNodeMultiplier(node.id, strong, { mode: 'strong-pull' });
    this.kickLayoutSearch();
    new Notice(`Strong pull: ${node.id} x${strong.toFixed(2)}`);
  }

  async commandClearStrongPull() {
    const node = this.getCommandTargetNodeOrNotice();
    if (!node) return;
    if (this.plugin.getNodeMultiplier(node.id) <= 1 && !this.plugin.isStrongPullNode(node.id)) {
      new Notice('Strong pull is already cleared');
      return;
    }
    this.plugin.clearNodeMultiplier(node.id);
    this.kickLayoutSearch();
    new Notice(`Strong pull cleared: ${node.id}`);
  }

  async commandPinAllNodes() {
    if (this.nodes.length <= 0) {
      new Notice('No nodes');
      return;
    }
    let pinnedCount = 0;
    for (const node of this.nodes) {
      this.plugin.setPin(node.id, { x: node.x, y: node.y }, { mode: 'exact' });
      node.vx = 0;
      node.vy = 0;
      pinnedCount += 1;
    }
    this.markNodeSpatialIndexDirty();
    this.kickLayoutSearch();
    this.plugin.renderAllViews();
    new Notice(`Pinned all nodes: ${pinnedCount}`);
  }

  async commandUnpinAllNodes() {
    const parents = hierarchy(this.plugin.data.subgraphs);
    const scope = this.subgraphScope?.id || null;
    let count = 0;
    for (const key of ['pins', 'orbit_pins'])
      for (const id of Object.keys(this.plugin.data[key])) {
        if ((parents.get(id) || null) !== scope) continue;
        delete this.plugin.data[key][id];
        count++;
      }
    if (!count) {
      new Notice('No pinned nodes');
      return;
    }
    this.plugin.schedulePersist();
    this.kickLayoutSearch();
    this.plugin.renderAllViews();
    new Notice(`Unpinned all nodes: ${count}`);
  }

  // Prompt-based node tools used by context menu and hotkeys.
  async promptSetCoordinates(nodeId) {
    const node = this.nodeById.get(nodeId);
    if (!node) return;

    const coords = await ExactCoordinatesModal.openFor(this.app, node.x, node.y);
    if (!coords) return;
    const x = coords.x;
    const y = coords.y;

    const action = beginPositionAction(this, [nodeId], true);
    const nextPos = { x, y };
    this.plugin.setPin(nodeId, nextPos, { mode: 'exact' });
    const currentNode = this.nodeById.get(nodeId);
    if (currentNode) {
      currentNode.x = nextPos.x;
      currentNode.y = nextPos.y;
      currentNode.vx = 0;
      currentNode.vy = 0;
    }
    this.markNodeSpatialIndexDirty();
    this.kickLayoutSearch();
    this.plugin.renderAllViews();
    finishPositionAction(this, action);
    new Notice(`Pinned to coordinates: ${nodeId} (${x.toFixed(2)}, ${y.toFixed(2)})`);
  }

  async promptSetMultiplier(nodeId) {
    const current = this.plugin.getNodeMultiplier(nodeId);
    const raw = this.contentEl.win.prompt(
      `Set force multiplier for node (${NODE_MULTIPLIER_MIN}..${NODE_MULTIPLIER_MAX})`,
      String(current)
    );
    if (raw == null) return;

    const value = Number(String(raw).trim());
    if (!Number.isFinite(value)) {
      new Notice('Invalid number');
      return;
    }

    const clamped = this.plugin.clampMultiplier(value);
    this.plugin.setNodeMultiplier(nodeId, clamped, { mode: 'manual' });
    this.kickLayoutSearch();

    if (clamped <= 1) {
      new Notice(`Multiplier cleared: ${nodeId}`);
    } else {
      new Notice(`Multiplier set: ${nodeId} x${clamped.toFixed(2)}`);
    }
  }

  async promptPickPaintedEdgeColor(nodeId, clientX = null, clientY = null, group = null) {
    const snapshot = { ...this.captureNodeActionTargets(), ids: [nodeId] };
    const sourceData = this.plugin.data;
    const initialColor =
      (group ? group.current()?.settings?.edge_color : this.plugin.getPaintedEdgeColor(nodeId)) ||
      '#ef6f6c';
    const hostDocument = this.contentEl.ownerDocument || document;
    const colorInput = hostDocument.createElement('input');
    colorInput.type = 'color';
    colorInput.value = initialColor;
    colorInput.className = 'graphfrontier-group-color-input graphfrontier-floating-color-input';
    hostDocument.body.appendChild(colorInput);

    const viewportWidth = this.contentEl.win.innerWidth || 1200;
    const viewportHeight = this.contentEl.win.innerHeight || 800;
    const pickerSize = 24;
    const targetX = Number.isFinite(clientX) ? Number(clientX) : Math.floor(viewportWidth / 2);
    const targetY = Number.isFinite(clientY) ? Number(clientY) : Math.floor(viewportHeight / 2);
    const clampedX = Math.max(8, Math.min(viewportWidth - pickerSize - 8, targetX));
    const clampedY = Math.max(8, Math.min(viewportHeight - pickerSize - 8, targetY));

    colorInput.style.left = `${clampedX}px`;
    colorInput.style.top = `${clampedY}px`;

    let disposed = false;
    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      colorInput.remove();
    };
    const applySelectedColor = () => {
      if (disposed) return;
      if (
        this.plugin.data !== sourceData ||
        (group
          ? !group.current()
          : !this.resolveNodeActionTargets(snapshot).some((entry) => entry.id === nodeId))
      ) {
        cleanup();
        return;
      }
      if (group) group.set('edge_color', colorInput.value);
      else this.plugin.setPaintedEdgeColor(nodeId, colorInput.value);
      this.plugin.renderAllViews();
    };

    this.registerDomEvent(colorInput, 'input', () => {
      applySelectedColor();
    });
    this.registerDomEvent(colorInput, 'change', () => {
      applySelectedColor();
    });
    this.registerDomEvent(colorInput, 'blur', () => {
      if (disposed) return;
      window.setTimeout(cleanup, 40);
    });

    colorInput.focus();
    colorInput.click();
  }

  // Pin placement primitives for exact/grid modes and bulk pin alignment.
  async pinNodeToGrid(nodeId, position) {
    const next = this.snapPositionToGrid(nodeId, position.x, position.y);
    this.plugin.setPin(nodeId, next, { mode: 'grid' });

    const node = this.nodeById.get(nodeId);
    if (node) {
      node.x = next.x;
      node.y = next.y;
      node.vx = 0;
      node.vy = 0;
    }
    this.markNodeSpatialIndexDirty();
    this.kickLayoutSearch();
  }

  async pinNodeExact(nodeId, position) {
    const next = { x: position.x, y: position.y };
    this.plugin.setPin(nodeId, next, { mode: 'exact' });

    const node = this.nodeById.get(nodeId);
    if (node) {
      node.x = next.x;
      node.y = next.y;
      node.vx = 0;
      node.vy = 0;
    }
    this.markNodeSpatialIndexDirty();
    this.kickLayoutSearch();
  }

  async alignPinsToGrid() {
    const step = this.plugin.clampGridStep(this.plugin.getSettings().grid_step);
    const parents = hierarchy(this.plugin.data.subgraphs);
    const sortedPins = Object.entries(this.plugin.data.pins)
      .filter(([id]) => (parents.get(id) || null) === (this.subgraphScope?.id || null))
      .sort((entryA, entryB) => entryA[0].localeCompare(entryB[0]));

    const occupied = new Set();
    let moved = 0;

    for (const [nodeId, pos] of sortedPins) {
      if (!pos || typeof pos !== 'object') continue;
      const snapped = this.findNearestFreeGridCell(pos.x, pos.y, step, occupied);
      occupied.add(this.gridKey(snapped.gx, snapped.gy));

      if (snapped.x !== pos.x || snapped.y !== pos.y) moved++;

      const pinMode = this.plugin.getPinMode(nodeId);
      this.plugin.data.pins[nodeId] = { x: snapped.x, y: snapped.y, mode: pinMode };

      const node = this.nodeById.get(nodeId);
      if (node) {
        node.x = snapped.x;
        node.y = snapped.y;
        node.vx = 0;
        node.vy = 0;
      }
    }

    this.markNodeSpatialIndexDirty();
    this.plugin.schedulePersist();
    new Notice(
      moved > 0
        ? `Aligned pinned nodes to grid: moved ${moved}`
        : `Pinned nodes already aligned (step ${step})`
    );
  }

  // Linked-node bulk actions: pin, unpin, and pin-to-grid for neighbor nodes.
  getLinkedTargetOptions(options = {}) {
    const targetKind = ['attachment', 'regular'].includes(options.targetKind)
      ? options.targetKind
      : 'all';
    const targetLabel =
      typeof options.targetLabel === 'string' && options.targetLabel.trim()
        ? options.targetLabel.trim()
        : targetKind === 'attachment'
          ? 'attachments'
          : 'linked nodes';
    const noPinsLabel =
      typeof options.noPinsLabel === 'string' && options.noPinsLabel.trim()
        ? options.noPinsLabel.trim()
        : targetKind === 'attachment'
          ? 'attachment pins'
          : 'linked pins';
    return { targetKind, targetLabel, noPinsLabel };
  }

  async pinLinkedNodes(nodeId, options = {}) {
    const { targetKind, targetLabel } = this.getLinkedTargetOptions(options);
    const linkedNodeIds = this.getLinkedNodeIdsByKind(nodeId, targetKind);
    if (linkedNodeIds.length === 0) {
      new Notice(`No ${targetLabel}`);
      return;
    }

    let pinnedCount = 0;
    for (const linkedNodeId of linkedNodeIds) {
      const linkedNode = this.nodeById.get(linkedNodeId);
      if (!linkedNode) continue;
      this.plugin.setPin(linkedNodeId, { x: linkedNode.x, y: linkedNode.y }, { mode: 'exact' });
      linkedNode.vx = 0;
      linkedNode.vy = 0;
      pinnedCount += 1;
    }

    if (pinnedCount <= 0) {
      new Notice(`No ${targetLabel}`);
      return;
    }

    this.markNodeSpatialIndexDirty();
    this.kickLayoutSearch();
    this.plugin.renderAllViews();
    new Notice(`Pinned ${targetLabel}: ${pinnedCount}`);
  }

  async pinLinkedNodesToGrid(nodeId, options = {}) {
    const { targetKind, targetLabel } = this.getLinkedTargetOptions(options);
    const linkedNodeIds = this.getLinkedNodeIdsByKind(nodeId, targetKind);
    if (linkedNodeIds.length === 0) {
      new Notice(`No ${targetLabel}`);
      return;
    }

    const gridStep = this.plugin.clampGridStep(this.plugin.getSettings().grid_step);
    const occupiedGridCells = this.getOccupiedGridCells();
    let pinnedCount = 0;

    for (const linkedNodeId of linkedNodeIds) {
      const linkedNode = this.nodeById.get(linkedNodeId);
      if (!linkedNode) continue;

      const snappedCell = this.findNearestFreeGridCell(
        linkedNode.x,
        linkedNode.y,
        gridStep,
        occupiedGridCells
      );
      this.noteGridDisplacement(linkedNode.x, linkedNode.y, gridStep, snappedCell, linkedNodeId);
      occupiedGridCells.add(this.gridKey(snappedCell.gx, snappedCell.gy));

      this.plugin.setPin(linkedNodeId, { x: snappedCell.x, y: snappedCell.y }, { mode: 'grid' });
      linkedNode.x = snappedCell.x;
      linkedNode.y = snappedCell.y;
      linkedNode.vx = 0;
      linkedNode.vy = 0;
      pinnedCount += 1;
    }

    if (pinnedCount <= 0) {
      new Notice(`No ${targetLabel}`);
      return;
    }

    this.markNodeSpatialIndexDirty();
    this.kickLayoutSearch();
    this.plugin.renderAllViews();
    new Notice(`Pinned ${targetLabel} to grid: ${pinnedCount}`);
  }

  async unpinLinkedNodes(nodeId, options = {}) {
    const { targetKind, targetLabel, noPinsLabel } = this.getLinkedTargetOptions(options);
    const linkedNodeIds = this.getLinkedNodeIdsByKind(nodeId, targetKind);
    if (linkedNodeIds.length === 0) {
      new Notice(`No ${targetLabel}`);
      return;
    }

    let unpinnedCount = 0;
    for (const linkedNodeId of linkedNodeIds) {
      let removedAnyMode = false;
      if (this.plugin.isPinned(linkedNodeId)) {
        this.plugin.removePin(linkedNodeId);
        removedAnyMode = true;
      }
      if (this.plugin.isOrbitPinned(linkedNodeId)) {
        this.plugin.removeOrbitPin(linkedNodeId);
        removedAnyMode = true;
      }
      if (removedAnyMode) unpinnedCount += 1;
    }

    if (unpinnedCount <= 0) {
      new Notice(`No ${noPinsLabel}`);
      return;
    }

    this.kickLayoutSearch();
    this.plugin.renderAllViews();
    new Notice(`Unpinned ${targetLabel}: ${unpinnedCount}`);
  }

  // Manual orbit geometry for linked nodes and attachments.
  getAnchoredOrbitNodeIds(anchorId) {
    const orbitPins = this.plugin.data.orbit_pins || {};
    const ids = [];
    for (const [orbitNodeId, orbitMeta] of Object.entries(orbitPins)) {
      if (String(orbitMeta?.anchor_id || '').trim() !== anchorId) continue;
      if (!this.nodeById.has(orbitNodeId)) continue;
      ids.push(orbitNodeId);
    }
    return ids;
  }

  getAnchoredOrbitDistance(anchorId) {
    const orbitIds = this.getAnchoredOrbitNodeIds(anchorId);
    if (!orbitIds.length) return DEFAULT_ORBIT_DISTANCE;
    const orbitPins = this.plugin.data.orbit_pins || {};
    const stored = orbitIds
      .map((id) => Number(orbitPins[id]?.distance))
      .find((val) => Number.isFinite(val));
    if (stored != null) return Math.round(this.plugin.clampOrbitDistance(stored));
    const firstRadius = Number(orbitPins[orbitIds[0]]?.radius);
    if (!Number.isFinite(firstRadius) || firstRadius <= 0) return DEFAULT_ORBIT_DISTANCE;
    return Math.round(
      this.plugin.clampOrbitDistance((firstRadius * Math.PI * 2) / Math.max(4, orbitIds.length))
    );
  }

  setAnchoredOrbitDistance(anchorId, orbitDistance) {
    if (!this.nodeById.has(anchorId)) return;
    const clamped = Math.round(this.plugin.clampOrbitDistance(orbitDistance));
    return recomputeOrbitRadiiPhysics(this, anchorId, clamped);
  }

  getOrbitRadiusBySpacing(orbitNodeCount, minRadius, orbitDistance) {
    return getOrbitRadiusBySpacing(this.plugin, orbitNodeCount, minRadius, orbitDistance);
  }

  getOrbitRadiusForAnchor(orbitNodeCount, orbitDistance) {
    return getOrbitRadiusForAnchor(this.plugin, orbitNodeCount, orbitDistance);
  }

  recomputeOrbitRadii(anchorId = null, orbitDistance = null) {
    return recomputeOrbitRadiiPhysics(this, anchorId, orbitDistance);
  }

  async pinLinkedNodesToOrbit(nodeId, options = {}) {
    const anchorNode = this.nodeById.get(nodeId);
    if (!anchorNode) return;

    const { targetKind, targetLabel } = this.getLinkedTargetOptions(options);
    const linkedNodeIds = this.getLinkedNodeIdsByKind(nodeId, targetKind);
    if (linkedNodeIds.length === 0) {
      new Notice(`No ${targetLabel}`);
      return;
    }

    const sortedLinkedNodeIds = linkedNodeIds
      .slice()
      .sort((leftId, rightId) => leftId.localeCompare(rightId));
    const orbitDistance = Math.round(
      this.plugin.clampOrbitDistance(options.orbitDistance ?? this.getAnchoredOrbitDistance(nodeId))
    );
    const orbitRadius = this.getOrbitRadiusForAnchor(sortedLinkedNodeIds.length, orbitDistance);
    let orbitPinnedCount = 0;

    for (let index = 0; index < sortedLinkedNodeIds.length; index++) {
      const linkedNodeId = sortedLinkedNodeIds[index];
      const linkedNode = this.nodeById.get(linkedNodeId);
      if (!linkedNode) continue;

      const angle = (Math.PI * 2 * index) / sortedLinkedNodeIds.length;
      this.plugin.setOrbitPin(linkedNodeId, {
        anchor_id: nodeId,
        radius: orbitRadius,
        angle,
        distance: orbitDistance,
      });

      linkedNode.x = anchorNode.x + Math.cos(angle) * orbitRadius;
      linkedNode.y = anchorNode.y + Math.sin(angle) * orbitRadius;
      linkedNode.vx = 0;
      linkedNode.vy = 0;
      orbitPinnedCount += 1;
    }

    if (orbitPinnedCount <= 0) {
      new Notice(`No ${targetLabel}`);
      return;
    }

    this.markNodeSpatialIndexDirty();
    this.kickLayoutSearch();
    this.plugin.renderAllViews();
    new Notice(`Orbit pinned ${targetLabel}: ${orbitPinnedCount}`);
  }

  async unpinLinkedNodesFromOrbit(nodeId) {
    const linkedNodeIds = this.getLinkedNodeIds(nodeId);
    if (linkedNodeIds.length === 0) {
      new Notice('No linked nodes');
      return;
    }

    let unpinnedCount = 0;
    for (const linkedNodeId of linkedNodeIds) {
      const orbitPin = this.plugin.getOrbitPin(linkedNodeId);
      if (!orbitPin || orbitPin.anchor_id !== nodeId) continue;
      this.plugin.removeOrbitPin(linkedNodeId);
      unpinnedCount += 1;
    }

    if (unpinnedCount <= 0) {
      new Notice('No linked orbit pins');
      return;
    }

    this.kickLayoutSearch();
    this.plugin.renderAllViews();
    new Notice(`Unpinned linked orbit nodes: ${unpinnedCount}`);
  }

  // Linked-node discovery helpers reused by multiple bulk actions.
  getLinkedNodeIds(nodeId) {
    const linkedNodeIds = this.neighborsById.get(nodeId);
    if (!linkedNodeIds) return [];
    const result = [];
    for (const linkedNodeId of linkedNodeIds) {
      if (linkedNodeId === nodeId) continue;
      if (!this.nodeById.has(linkedNodeId)) continue;
      result.push(linkedNodeId);
    }
    return result;
  }

  selectLinkedNodes(nodeId) {
    if (!nodeId || !this.nodeById.has(nodeId)) return;
    const selectedNodeIds = new Set([nodeId, ...this.getLinkedNodeIds(nodeId)]);
    this.setNodeSelection(selectedNodeIds);
    new Notice(`Selected linked nodes: ${selectedNodeIds.size}`);
  }

  getLinkedNodeDisplayName(node) {
    if (!node) return '';
    const label = String(node.label || '').trim();
    if (label) return label;
    const meta = this.nodeMetaById.get(node.id) || node.meta || null;
    const fileName = String(meta?.fileName || '').trim();
    if (fileName) return fileName;
    return String(node.id || '').trim();
  }

  getLinkedNodeDisplayPath(node) {
    if (!node) return '';
    const meta = this.nodeMetaById.get(node.id) || node.meta || null;
    const path = String(meta?.path || '').trim();
    if (path) return path;
    return String(node.id || '').trim();
  }

  // Menu/hotkey actions snapshot IDs, not mutable selection or node positions.
  captureNodeActionTargets(node = null) {
    const ids = node && !this.selectedNodeIds.has(node.id) ? [node.id] : [...this.selectedNodeIds];
    return {
      ids: [...new Set(ids)].filter((id) => this.nodeById.has(id)),
      data: this.plugin.data,
      layout: this.plugin.getActiveLayoutFileName(),
      scope: JSON.stringify(this.subgraphScope || null),
    };
  }

  isNodeActionSnapshotCurrent(snapshot) {
    return (
      snapshot.data === this.plugin.data &&
      snapshot.layout === this.plugin.getActiveLayoutFileName() &&
      snapshot.scope === JSON.stringify(this.subgraphScope || null)
    );
  }

  resolveNodeActionTargets(snapshot) {
    if (!this.isNodeActionSnapshotCurrent(snapshot)) return [];
    return snapshot.ids.map((id) => this.nodeById.get(id)).filter(Boolean);
  }

  captureCommandNodeActionTargets() {
    if (this.getSelectedNodesForCopy().length) return this.captureNodeActionTargets();
    const node = this.getCommandTargetNodeOrNotice();
    return this.captureNodeActionTargets(node);
  }

  getSelectedNodesForCopy() {
    return this.resolveNodeActionTargets(this.captureNodeActionTargets());
  }

  getNodeCopyValue(node, kind) {
    if (kind === 'names') return this.getLinkedNodeDisplayName(node);
    if (node.meta?.darkEnergy || node.meta?.subgraph) return '';
    const file = this.app.vault.getAbstractFileByPath(node.id);
    if (!file || typeof file.extension !== 'string') return '';
    if (kind === 'systemPaths') return this.app.vault.adapter.getFullPath?.(file.path) || '';
    return file.path;
  }

  addNodeCopyActionsToMenu(menu, snapshot) {
    for (const [kind, title, single] of [
      ['names', 'Copy names', 'Copy name'],
      ['paths', 'Copy vault paths', 'From vault folder'],
      ['systemPaths', 'Copy system paths', 'Copy system root'],
    ]) {
      const count = this.resolveNodeActionTargets(snapshot).filter((node) =>
        this.getNodeCopyValue(node, kind)
      ).length;
      if (!count) continue;
      menu.addItem((item) =>
        item
          .setTitle(snapshot.ids.length > 1 ? title : single)
          .setIcon('copy')
          .onClick(() => this.copySelectedNodes(kind, snapshot))
      );
    }
  }

  getNodeVisualResetTargets(snapshot) {
    const data = this.plugin.data;
    return this.resolveNodeActionTargets(snapshot).filter(
      ({ id }) =>
        Object.keys(data.node_visual_settings?.[id] || {}).length > 0 ||
        data.node_label_sizes?.[id] != null ||
        data.painted_edge_colors?.[id] != null
    );
  }

  getNodePinActionTargets(snapshot, mode) {
    return this.resolveNodeActionTargets(snapshot).filter((node) => {
      const pin = this.plugin.getPin(node.id);
      if (mode === 'unpin') return pin || this.plugin.isOrbitPinned(node.id);
      if (mode === 'grid') return !pin || pin.mode !== 'grid';
      return !pin || pin.mode !== 'exact' || pin.x !== node.x || pin.y !== node.y;
    });
  }

  applyNodePinAction(snapshot, mode) {
    return this.runPositionAction(snapshot.ids, () => this.applyNodePinActionNow(snapshot, mode));
  }

  applyNodePinActionNow(snapshot, mode) {
    const nodes = this.getNodePinActionTargets(snapshot, mode);
    if (!nodes.length) return 0;
    const all = this.resolveNodeActionTargets(snapshot);
    const step = this.plugin.clampGridStep(this.plugin.getSettings().grid_step);
    const occupied = this.getOccupiedGridCells(new Set(all.map((node) => node.id)));
    if (mode === 'grid') {
      // Keep unchanged grid pins reserved before assigning any eligible target.
      for (const node of all) {
        const pin = this.plugin.getPin(node.id);
        if (pin?.mode === 'grid')
          occupied.add(this.gridKey(Math.round(pin.x / step), Math.round(pin.y / step)));
      }
    }
    const placements = nodes.map((node) => {
      if (mode !== 'grid') return { node, next: { x: node.x, y: node.y } };
      const next = this.findNearestFreeGridCell(node.x, node.y, step, occupied);
      if (occupied.has(this.gridKey(next.gx, next.gy))) throw new Error('No free grid cell');
      this.noteGridDisplacement(node.x, node.y, step, next, node.id);
      occupied.add(this.gridKey(next.gx, next.gy));
      return { node, next };
    });
    for (const { node, next } of placements) {
      if (mode === 'unpin') {
        this.plugin.removePin(node.id);
        this.plugin.removeOrbitPin(node.id);
      } else {
        this.plugin.setPin(node.id, next, { mode });
        Object.assign(node, { x: next.x, y: next.y, vx: 0, vy: 0 });
      }
    }
    this.markNodeSpatialIndexDirty();
    this.kickLayoutSearch();
    return nodes.length;
  }

  addSelectionActionsToMenu(menu, snapshot, clientX, clientY) {
    const linkableIds = snapshot.ids.filter(
      (id) => this.nodeById.get(id) && !this.nodeById.get(id).meta?.darkEnergy
    );
    if (linkableIds.length >= 2) {
      const pairs = [];
      for (let i = 0; i < linkableIds.length; i++) {
        for (let j = i + 1; j < linkableIds.length; j++) {
          pairs.push({ source: linkableIds[i], target: linkableIds[j] });
        }
      }
      const existingKeys = new Set(
        (this.plugin.data.custom_links || []).map((l) => canonicalLinkKey(l.source, l.target))
      );
      const hasUnlinked = pairs.some(
        (p) => !existingKeys.has(canonicalLinkKey(p.source, p.target))
      );
      const hasLinked = pairs.some((p) => existingKeys.has(canonicalLinkKey(p.source, p.target)));
      if (hasUnlinked) {
        const toAdd = linkableIds.slice(1).map((id) => ({ source: linkableIds[0], target: id }));
        menu.addItem((item) =>
          item
            .setTitle('Link selected')
            .setIcon('link')
            .onClick(() => {
              if (!this.isNodeActionSnapshotCurrent(snapshot)) return;
              this.plugin.addCustomLinks(toAdd);
              this.kickLayoutSearch();
            })
        );
      }
      if (hasLinked) {
        menu.addItem((item) =>
          item
            .setTitle('Unlink selected')
            .setIcon('unlink')
            .onClick(() => {
              if (!this.isNodeActionSnapshotCurrent(snapshot)) return;
              this.plugin.removeCustomLinks(pairs);
            })
        );
      }
    }
    const submenu = (title, icon, fillSubmenu) =>
      this.addContextSubmenuItem(menu, {
        title,
        icon,
        clientX,
        clientY,
        fillSubmenu,
      });
    submenu('Copy', 'copy', (target) => this.addNodeCopyActionsToMenu(target, snapshot));
    for (const [mode, title, icon] of [
      ['exact', snapshot.ids.length > 1 ? 'Pin nodes' : 'Pin node', 'pin'],
      ['grid', 'Pin to grid', 'grid'],
      ['unpin', snapshot.ids.length > 1 ? 'Unpin' : 'Unpin node', 'pin-off'],
    ]) {
      const count = this.getNodePinActionTargets(snapshot, mode).length;
      if (count)
        menu.addItem((item) =>
          item
            .setTitle(title)
            .setIcon(icon)
            .onClick(() => this.applyNodePinAction(snapshot, mode))
        );
    }
    submenu('Visual settings', 'settings-2', (target) =>
      this.addVisualSettingsToMenu(target, null, clientX, clientY, snapshot)
    );
    this.addStrongPullSliderToMenu(menu, snapshot);
  }

  runPositionAction(ids, action, move = false) {
    return runPositionAction(this, ids, action, move);
  }

  onPositionHistoryKeyDown(event) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      !(event.ctrlKey || event.metaKey) ||
      (event.ctrlKey && event.metaKey) ||
      this.app.workspace.activeLeaf?.view !== this
    )
      return;
    const key = event.code || String(event.key).toLowerCase();
    const undo = (key === 'KeyZ' || key === 'z') && !event.shiftKey;
    const redo =
      ((key === 'KeyZ' || key === 'z') && event.shiftKey) ||
      ((key === 'KeyY' || key === 'y') && !event.shiftKey);
    if (!undo && !redo) return;
    const doc = this.contentEl.ownerDocument;
    const editable = (el) =>
      el?.isContentEditable ||
      el?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
    if (editable(event.target) || editable(doc.activeElement)) return;
    if (event.target !== doc && event.target !== doc.body && !this.contentEl.contains(event.target))
      return;
    event.preventDefault();
    event.stopPropagation();
    this.replayHistory(redo);
    return false;
  }

  // Wave waits for a target: the cursor becomes a crosshair, and the next press on a node starts
  // the wave there instead of dragging or opening it. A press elsewhere, or Cancel, ends waiting.
  setWaveArmed(armed) {
    this.waveArmed = armed;
    this.canvasEl?.toggleClass('is-wave-armed', armed);
    if (!this.waveButtonEl) return;
    this.waveButtonEl.setText(armed ? 'Cancel' : 'Wave');
    this.waveButtonEl.toggleClass('is-armed', armed);
    this.waveButtonEl.setAttr(
      'title',
      armed
        ? 'Stop waiting for a click'
        : 'Click the graph, and a wave spreads along links from the nearest node'
    );
    this.waveHintEl.style.display = armed ? '' : 'none';
  }

  syncGrowButton() {
    if (!this.growButtonEl) return;
    const on = isGrowActive(this);
    this.growButtonEl.setText(on ? 'Stop' : 'Grow');
    this.growButtonEl.toggleClass('is-armed', on);
    this.growButtonEl.setAttr(
      'title',
      on
        ? 'Stop replaying and show every visible node'
        : 'Replay the graph being built, in note creation order'
    );
  }

  syncPulseButton() {
    if (!this.pulseButtonEl) return;
    const on = !!this.pulseEffect;
    this.pulseButtonEl.toggleClass('is-armed', on);
    this.pulseButtonEl.setAttr(
      'title',
      on
        ? 'Pulse is on: tap or click empty space to send a shockwave. Click to turn it off'
        : 'While on, a tap on empty space sends a shockwave through the nodes; one undo step'
    );
  }

  // A click on empty space starts the wave from the nearest visible node.
  consumeWavePress(screenX, screenY) {
    // With Pulse on, a press on empty space sends a shockwave instead of panning.
    if (!this.waveArmed && this.pulseEffect && !this.getNodeAtScreen(screenX, screenY)) {
      firePulse(this, screenX, screenY);
      return true;
    }
    if (!this.waveArmed) return false;
    const node =
      this.getNodeAtScreen(screenX, screenY) || this.getNearestVisibleNode(screenX, screenY);
    if (node) startWave(this, [node.id]);
    this.setWaveArmed(false);
    return true;
  }

  getNearestVisibleNode(screenX, screenY) {
    const world = this.screenToWorld(screenX, screenY);
    const visible = this.getFilterVisibleNodeIds();
    let nearest = null;
    let best = Infinity;
    for (const node of this.nodes) {
      if (visible instanceof Set && !visible.has(node.id)) continue;
      const distance = (node.x - world.x) ** 2 + (node.y - world.y) ** 2;
      if (distance < best) {
        best = distance;
        nearest = node;
      }
    }
    return nearest;
  }

  // The same history as Ctrl+Z / Ctrl+Y: node moves and pins.
  replayHistory(redo = false) {
    if (!redo && isGrowActive(this)) {
      const beforeDepth = historyFor(this).undo.length;
      stopGrow(this);
      if (historyFor(this).undo.length > beforeDepth) {
        const result = replayPositionAction(this, false);
        this.syncHistoryButtons();
        return result;
      }
      this.render();
      this.syncHistoryButtons();
      return 'applied';
    }
    const result = replayPositionAction(this, redo);
    if (result === 'conflict')
      new Notice('Graph changed outside this action. Undo history cleared.');
    this.syncHistoryButtons();
    return result;
  }

  syncHistoryButtons() {
    if (!this.historyButtons) return;
    const history = historyFor(this);
    const isMac = /mac/i.test(this.contentEl.ownerDocument?.defaultView?.navigator?.platform || '');
    const key = isMac ? 'Cmd' : 'Ctrl';
    for (const [button, steps, label, shortcut] of [
      [this.historyButtons[0], history.undo, 'Undo move or pin', key + '+Z'],
      [this.historyButtons[1], history.redo, 'Redo move or pin', key + '+Y'],
    ]) {
      button.disabled =
        steps.length === 0 && !(button === this.historyButtons[0] && isGrowActive(this));
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label + ' (' + shortcut + ')');
    }
  }

  onSelectedNodeCopyKeyDown(event) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.shiftKey ||
      !(event.ctrlKey || event.metaKey) ||
      (event.ctrlKey && event.metaKey) ||
      !(event.code === 'KeyC' || String(event.key).toLowerCase() === 'c') ||
      this.app.workspace.activeLeaf?.view !== this
    )
      return;
    const doc = this.contentEl.ownerDocument;
    const editable = (el) =>
      el?.isContentEditable ||
      !!el?.closest?.('input, textarea, [contenteditable]:not([contenteditable="false"])');
    if (editable(event.target) || editable(doc.activeElement)) return;
    if (doc.getSelection()?.isCollapsed === false) return;
    // Body/document targets are normal after clicking a non-focusable canvas.
    if (event.target !== doc && event.target !== doc.body && !this.contentEl.contains(event.target))
      return;
    if (!this.getSelectedNodesForCopy().length) return;
    event.preventDefault();
    event.stopPropagation();
    void this.copySelectedNodes('names');
    return false;
  }

  async copySelectedNodes(kind = 'names', snapshot = this.captureNodeActionTargets()) {
    const values = this.resolveNodeActionTargets(snapshot)
      .map((node) => this.getNodeCopyValue(node, kind))
      .filter(Boolean);
    if (!values.length) return false;
    try {
      const copied = await this.copyTextToClipboard(values.join('\n'));
      new Notice(copied ? `Copied ${kind}: ${values.length}` : `Failed to copy ${kind}`);
      return copied;
    } catch {
      new Notice(`Failed to copy ${kind}`);
      return false;
    }
  }

  async copyTextToClipboard(text) {
    const normalizedText = String(text || '');
    if (!normalizedText) return false;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(normalizedText);
        return true;
      }
    } catch {
      // Fall through to textarea copy fallback for older environments.
    }

    try {
      const hostDocument = this.contentEl?.ownerDocument || document;
      const textareaEl = hostDocument.createElement('textarea');
      textareaEl.value = normalizedText;
      textareaEl.setAttribute('readonly', '');
      textareaEl.className = 'graphfrontier-clipboard-input';
      hostDocument.body.appendChild(textareaEl);
      textareaEl.select();
      const copied = hostDocument.execCommand('copy');
      hostDocument.body.removeChild(textareaEl);
      return !!copied;
    } catch {
      return false;
    }
  }

  async copyLinkedNames(nodeId) {
    const linkedNodeIds = this.getLinkedNodeIds(nodeId);
    if (linkedNodeIds.length <= 0) {
      new Notice('No linked nodes');
      return;
    }

    const linkedNames = linkedNodeIds
      .map((linkedNodeId) => this.nodeById.get(linkedNodeId))
      .filter((linkedNode) => !!linkedNode)
      .map((linkedNode) => this.getLinkedNodeDisplayName(linkedNode))
      .filter((value) => value.length > 0)
      .sort((leftValue, rightValue) => leftValue.localeCompare(rightValue));
    if (linkedNames.length <= 0) {
      new Notice('No linked nodes');
      return;
    }

    const copied = await this.copyTextToClipboard(this.formatCopyList(linkedNames));
    new Notice(
      copied ? `Copied linked names: ${linkedNames.length}` : 'Failed to copy linked names'
    );
  }

  async copyLinkedPaths(nodeId) {
    const linkedNodeIds = this.getLinkedNodeIds(nodeId);
    if (linkedNodeIds.length <= 0) {
      new Notice('No linked nodes');
      return;
    }

    const linkedPaths = linkedNodeIds
      .map((linkedNodeId) => this.nodeById.get(linkedNodeId))
      .filter((linkedNode) => !!linkedNode)
      .map((linkedNode) => this.getLinkedNodeDisplayPath(linkedNode))
      .filter((value) => value.length > 0)
      .sort((leftValue, rightValue) => leftValue.localeCompare(rightValue));
    if (linkedPaths.length <= 0) {
      new Notice('No linked nodes');
      return;
    }

    const copied = await this.copyTextToClipboard(this.formatCopyList(linkedPaths));
    new Notice(
      copied ? `Copied linked paths: ${linkedPaths.length}` : 'Failed to copy linked paths'
    );
  }

  formatCopyList(items) {
    const values = Array.isArray(items)
      ? items.filter((item) => String(item || '').length > 0)
      : [];
    if (values.length <= 0) return '';
    return values
      .map((value, index) => (index < values.length - 1 ? `${value},` : String(value)))
      .join('\n');
  }

  getLinkedNodeIdsByKind(nodeId, targetKind = 'all') {
    const linkedNodeIds = this.getLinkedNodeIds(nodeId);
    if (targetKind !== 'regular' && targetKind !== 'attachment') return linkedNodeIds;
    const result = [];
    for (const linkedNodeId of linkedNodeIds) {
      const linkedNode = this.nodeById.get(linkedNodeId);
      if (!linkedNode) continue;
      const isNonMd =
        !!linkedNode.meta?.fileType &&
        linkedNode.meta.fileType !== 'md' &&
        !linkedNode.meta.subgraph &&
        !linkedNode.meta.darkEnergy;
      if (targetKind === 'regular' && isNonMd) continue;
      if (targetKind === 'attachment' && !isNonMd) continue;
      result.push(linkedNodeId);
    }
    return result;
  }

  // Layout persistence: save/load full graph layout including settings and pin modes.
  async saveCurrentLayout(options = {}) {
    if (this.plugin.backups?.restoring) return false;
    const silent = !!options.silent;
    if (this.subgraphScope && !this.hasValidSubgraphScope()) return false;
    if (!options.allowSearch && this.isSearchFilled()) {
      if (!silent) new Notice('Clear search field to save');
      return false;
    }
    const sourceData = this.plugin.data;
    const layoutName = this.plugin.normalizeLayoutFileName(
      options.layoutFileName || this.plugin.getActiveLayoutFileName()
    );
    return this.plugin.runLayoutFileOperation(async () => {
      if (this.plugin.backups?.restoring) return false;
      // A queued save belongs to the layout on which it was requested.
      if (this.plugin.data !== sourceData || (!options.allowSearch && this.isSearchFilled()))
        return false;
      if (options.beforeWrite) await options.beforeWrite();
      if (this.plugin.data !== sourceData || (!options.allowSearch && this.isSearchFilled()))
        return false;
      this.layoutAutosaveDirty = true;
      const snapshot = this.captureLayoutSnapshot(layoutName);
      const nodeCount = this.nodes.length;
      const snapshotText = JSON.stringify(snapshot);
      const editVersion = this.layoutEditVersion;
      const persistRevision = this.plugin._persistRevision;
      let written;
      try {
        written = await this.plugin.persistActiveLayoutFile(snapshot, layoutName);
      } catch {
        written = false;
      }
      if (!written) {
        if (!silent) new Notice('Failed to save layout. Changes are still unsaved.');
        return false;
      }
      if (this.plugin.data === sourceData) {
        const unchanged =
          this.layoutEditVersion === editVersion &&
          this.plugin._persistRevision === persistRevision &&
          JSON.stringify(this.captureLayoutSnapshot(layoutName)) === snapshotText;
        for (const key of [
          'saved_positions',
          'saved_layout_sleep',
          'saved_layout_settings',
          'saved_layout_pins',
          'saved_layout_orbit_pins',
        ]) {
          if (
            key === 'saved_positions' &&
            !unchanged &&
            (snapshot.subgraphs.length || sourceData.subgraphs.length || this.subgraphScope)
          )
            continue;
          sourceData[key] = snapshot[key];
        }
        sourceData.active_layout_name = layoutName;
        this.layoutAutosaveDirty = !unchanged;
        if (unchanged) {
          this.layoutStillFrames = 0;
          for (const node of this.nodes) {
            node.vx = 0;
            node.vy = 0;
          }
          if (sourceData.subgraphs?.length) {
            for (const leaf of this.getScopeLeaves()) {
              leaf.view.layoutAutosaveDirty = false;
              leaf.view.layoutStillFrames = 0;
            }
          }
        }
        this.plugin.schedulePersist();
        // Data changed while the file was written stays unsaved for the next autosave.
        this.plugin.markLayoutSaved(
          this.plugin._persistRevision === persistRevision + 1
            ? this.plugin._persistRevision
            : persistRevision
        );
        void this.layoutList?.render();
      }
      if (!silent && !this.saveExportedLayout) new Notice(`Layout saved: ${nodeCount} nodes`);
      return true;
    });
  }

  captureLayoutSnapshot(layoutName) {
    const snapshot = JSON.parse(JSON.stringify(this.plugin.normalizeData(this.plugin.data)));
    snapshot.active_layout_name = layoutName;
    this.captureGraphPositions(snapshot);
    snapshot.saved_layout_settings = Object.assign({}, snapshot.settings);
    snapshot.saved_layout_pins = Object.assign({}, snapshot.pins);
    snapshot.saved_layout_orbit_pins = Object.assign({}, snapshot.orbit_pins);
    const views = this.getScopeLeaves().map((leaf) => leaf.view);
    for (const view of new Set([...views.filter((view) => view.isOpen), this])) {
      if (
        view.waitingForMetadata ||
        view.graphDataRef !== this.plugin.data ||
        (view.subgraphScope && !view.hasValidSubgraphScope())
      )
        continue;
      const scope = view.subgraphScope?.id || '';
      const sleep = captureLayoutSleep(view);
      if (sleep) snapshot.saved_layout_sleep[scope] = sleep;
      else delete snapshot.saved_layout_sleep[scope];
    }
    const main = this.subgraphScope
      ? views.find((view) => !view.subgraphScope && view.isOpen)
      : this;
    if (main) {
      snapshot.view_state.pan_x = main.cameraTarget.x;
      snapshot.view_state.pan_y = main.cameraTarget.y;
      snapshot.view_state.zoom = main.cameraTarget.zoom;
      snapshot.view_state.camera_saved = true;
      snapshot.view_state.search_query = main.searchInputEl?.value || main.searchInputValue;
      snapshot.view_state.node_filter =
        main.apiVisibleNodeIds instanceof Set ? [...main.apiVisibleNodeIds] : null;
    }
    for (const view of views)
      if (view.hasValidSubgraphScope()) {
        snapshot.subgraph_cameras[view.subgraphScope.id] = { ...view.cameraTarget };
        snapshot.subgraph_filters[view.subgraphScope.id] = view.captureScopedFilter();
      }
    snapshot.view_state.side_panel_sections = {};
    delete snapshot.view_state.settings_tab;
    delete snapshot.view_state.layout_order;
    delete snapshot.code_links;
    return snapshot;
  }

  // keepCamera leaves the camera where it is, as when switching layouts from the layout list.
  restoreLayoutViewState(options = {}) {
    if (this.subgraphScope) {
      const filter = this.plugin.data.subgraph_filters?.[this.subgraphScope.id];
      this.searchInputValue = filter?.query || 'name:';
      this.searchMode =
        filter?.mode || (this.plugin.data.settings.search_mode === 'filter' ? 'filter' : 'find');
      if (this.searchInputEl) this.searchInputEl.value = this.searchInputValue;
      this.searchSelectedNodeId = null;
      this.searchMatchedNodeIds = new Set();
      this.apiVisibleNodeIds = Array.isArray(filter?.node_filter)
        ? new Set(filter.node_filter)
        : null;
      const camera =
        this.hasValidSubgraphScope() && this.plugin.data.subgraph_cameras[this.subgraphScope.id];
      if (camera && !options.keepCamera) {
        this.camera = { ...camera };
        this.cameraTarget = { ...camera };
      }
      this.pendingSubgraphFit = !camera && !options.keepCamera;
      this.markSearchVisibilityDirty();
      return;
    }
    const state = this.plugin.data.view_state;
    this.searchInputValue = state.search_query || 'name:';
    if (this.searchInputEl) this.searchInputEl.value = this.searchInputValue;
    this.searchSelectedNodeId = null;
    this.searchMatchedNodeIds = new Set();
    this.focusNodeId = null;
    this.apiVisibleNodeIds = Array.isArray(state.node_filter) ? new Set(state.node_filter) : null;
    if (state.camera_saved && !options.keepCamera) {
      this.camera = { x: state.pan_x, y: state.pan_y, zoom: state.zoom };
      this.cameraTarget = { ...this.camera };
    }
    this.markSearchVisibilityDirty();
  }

  async loadSavedLayout(options = {}) {
    const silent = !!options.silent;
    const layoutName = options.layoutFileName || this.plugin.getActiveLayoutFileName();
    const loaded = await this.plugin.setActiveLayoutFile(layoutName, {
      loadFromFile: true,
      assertCurrent: options.assertCurrent,
    });
    if (!loaded) {
      new Notice(`Cannot read layout: ${layoutName}. Current changes kept.`);
      void this.layoutList?.render();
      return false;
    }
    const views = this.getScopeLeaves().map((leaf) => leaf.view);
    if (!views.includes(this)) views.push(this);
    for (const view of views) {
      stopGrow(view, { cancel: true });
      if (view.pulseEffect) {
        finishPositionAction(view, view.pulseEffect.history, true);
        view.pulseEffect = null;
        view.syncPulseButton?.();
      }
      if (options.resetRuntime) {
        // A backup replaces the live state, including nodes without saved positions.
        view.nodeById = new Map();
        view.selectedNodeIds.clear();
        view.dragNodeId = null;
        view.dragSelectionOffsets = null;
        view.panDrag = null;
        view.hoverNodeId = null;
        view.hoverFocusNodeId = null;
        view.hoverFocusProgress = 0;
        view.hoverFadeNodeId = null;
        view.hoverFadeProgress = 0;
        view.focusNodeId = null;
        view.focusProgress = 0;
        view.camera = { x: 0, y: 0, zoom: 1 };
        view.cameraTarget = { ...view.camera };
      }
      view.searchMode = this.plugin.data.settings.search_mode === 'filter' ? 'filter' : 'find';
      view.restoreLayoutViewState({ keepCamera: options.keepCamera });
      view.sidePanelSectionState = this.plugin.getSidePanelSectionsState();
      view.layoutAutosaveDirty = false;
      view.layoutStillFrames = 0;
      view.layoutPaused = true;
      if (!view.isOpen) continue;
      view.refreshFromVault({ keepCamera: true, forceSavedPositions: true, skipLayoutKick: true });
      view.commitSearchSelectionFromInput(view.searchInputValue);
      view.layoutPaused = true;
      view.layoutAutosaveDirty = false;
      view.buildSidePanel();
    }
    this.plugin.renderAllViews();
    // The loaded file is the saved state, including persists made while views rebuilt.
    this.plugin.markLayoutSaved?.();
    if (!silent) new Notice('Layout loaded');
    return true;
  }

  // Grid occupancy utilities for collision-safe snapping.
  snapPositionToGrid(nodeId, x, y) {
    const step = this.plugin.clampGridStep(this.plugin.getSettings().grid_step);
    const occupied = this.getOccupiedGridCells(nodeId);
    const snapped = this.findNearestFreeGridCell(x, y, step, occupied);
    this.noteGridDisplacement(x, y, step, snapped, nodeId);
    return { x: snapped.x, y: snapped.y };
  }

  getOccupiedGridCells(exceptNodeId = null) {
    const step = this.plugin.clampGridStep(this.plugin.getSettings().grid_step);
    const occupied = new Set();

    const parents = hierarchy(this.plugin.data.subgraphs);
    for (const [nodeId, pos] of Object.entries(this.plugin.data.pins)) {
      if (!this.nodeById.has(nodeId)) continue;
      if ((parents.get(nodeId) || null) !== (this.subgraphScope?.id || null)) continue;
      if (nodeId === exceptNodeId || (exceptNodeId instanceof Set && exceptNodeId.has(nodeId)))
        continue;
      if (!pos || typeof pos !== 'object') continue;
      const gx = Math.round(pos.x / step);
      const gy = Math.round(pos.y / step);
      occupied.add(this.gridKey(gx, gy));
    }

    return occupied;
  }

  // Hidden pinned nodes keep their grid cells; map each held cell to its node.
  getHiddenGridHolders() {
    const visible = this.getFilterVisibleNodeIds();
    const holders = new Map();
    if (!(visible instanceof Set)) return holders;
    const step = this.plugin.clampGridStep(this.plugin.getSettings().grid_step);
    const parents = hierarchy(this.plugin.data.subgraphs);
    for (const [nodeId, pos] of Object.entries(this.plugin.data.pins)) {
      if (!this.nodeById.has(nodeId) || visible.has(nodeId)) continue;
      if ((parents.get(nodeId) || null) !== (this.subgraphScope?.id || null)) continue;
      if (!pos || typeof pos !== 'object') continue;
      const gx = Math.round(pos.x / step);
      const gy = Math.round(pos.y / step);
      holders.set(this.gridKey(gx, gy), { nodeId, gx, gy });
    }
    return holders;
  }

  // While grid-pinned nodes are dragged, report the hidden holders of the cells under them.
  getDragHiddenGridHolders() {
    const dragged = new Set(
      this.dragSelectionOffsets instanceof Map && this.dragSelectionOffsets.size > 0
        ? this.dragSelectionOffsets.keys()
        : this.dragNodeId
          ? [this.dragNodeId]
          : []
    );
    const result = [];
    if (!dragged.size) return result;
    const holders = this.getHiddenGridHolders();
    if (!holders.size) return result;
    const step = this.plugin.clampGridStep(this.plugin.getSettings().grid_step);
    for (const nodeId of dragged) {
      const node = this.nodeById.get(nodeId);
      if (!node || this.plugin.getPinMode(nodeId) !== 'grid') continue;
      const holder = holders.get(
        this.gridKey(Math.round(node.x / step), Math.round(node.y / step))
      );
      if (holder && holder.nodeId !== nodeId && !result.includes(holder)) result.push(holder);
    }
    return result;
  }

  // Record a placement pushed out of a cell held by a hidden node, then report it once.
  noteGridDisplacement(x, y, step, cell, nodeId = null) {
    const baseKey = this.gridKey(Math.round(x / step), Math.round(y / step));
    if (this.gridKey(cell.gx, cell.gy) === baseKey) return;
    const holder = this.getHiddenGridHolders().get(baseKey);
    if (!holder || holder.nodeId === nodeId) return;
    const entry = {
      heldBy: holder.nodeId,
      heldByLabel: this.nodeById.get(holder.nodeId)?.label || holder.nodeId,
      placedAt: { x: cell.x, y: cell.y },
    };
    if (Array.isArray(this.gridWarningCollector)) {
      this.gridWarningCollector.push(entry);
      return;
    }
    if (!this.pendingGridNotices) {
      this.pendingGridNotices = [];
      setTimeout(() => this.flushGridNotices(), 0);
    }
    this.pendingGridNotices.push(entry);
  }

  flushGridNotices() {
    const entries = this.pendingGridNotices || [];
    this.pendingGridNotices = null;
    if (!entries.length) return;
    new Notice(
      entries.length === 1
        ? `Grid cell is held by hidden node “${entries[0].heldByLabel}” — placed in the nearest free cell`
        : `${entries.length} nodes placed in nearby free cells: their grid cells are held by hidden nodes`
    );
  }

  // API callers receive displacement warnings in the result instead of notices.
  async collectGridWarnings(action) {
    const previous = this.gridWarningCollector;
    const warnings = [];
    this.gridWarningCollector = warnings;
    try {
      await action();
    } finally {
      this.gridWarningCollector = previous;
    }
    return warnings;
  }

  gridKey(gx, gy) {
    return `${gx},${gy}`;
  }

  findNearestFreeGridCell(x, y, step, occupied) {
    const baseGX = Math.round(x / step);
    const baseGY = Math.round(y / step);

    const testCell = (gx, gy) => {
      const key = this.gridKey(gx, gy);
      if (occupied.has(key)) return null;
      const cellX = gx * step;
      const cellY = gy * step;
      const dx = x - cellX;
      const dy = y - cellY;
      return {
        gx,
        gy,
        x: cellX,
        y: cellY,
        d2: dx * dx + dy * dy,
      };
    };

    const direct = testCell(baseGX, baseGY);
    if (direct) return direct;

    let best;
    const maxRing = 260;

    for (let ring = 1; ring <= maxRing; ring++) {
      best = null;

      for (let dx = -ring; dx <= ring; dx++) {
        const top = testCell(baseGX + dx, baseGY - ring);
        if (top && (!best || top.d2 < best.d2)) best = top;

        const bottom = testCell(baseGX + dx, baseGY + ring);
        if (bottom && (!best || bottom.d2 < best.d2)) best = bottom;
      }

      for (let dy = -ring + 1; dy <= ring - 1; dy++) {
        const left = testCell(baseGX - ring, baseGY + dy);
        if (left && (!best || left.d2 < best.d2)) best = left;

        const right = testCell(baseGX + ring, baseGY + dy);
        if (right && (!best || right.d2 < best.d2)) best = right;
      }

      if (best) return best;
    }

    return {
      gx: baseGX,
      gy: baseGY,
      x: baseGX * step,
      y: baseGY * step,
      d2: 0,
    };
  }

  // View-state persistence and file opening helpers.
  // The camera is saved with the next layout save, but moving it alone does not autosave.
  persistViewState() {
    this.persistCameraState();
    this.plugin.schedulePersist(1200, { layout: false });
  }

  hasValidSubgraphScope() {
    return (
      !!this.subgraphScope &&
      this.subgraphScope.layout === this.plugin.getActiveLayoutFileName() &&
      this.plugin.data.subgraphs.some((group) => group.id === this.subgraphScope.id)
    );
  }

  persistCameraState() {
    if (this.plugin.backups?.restoring) return;
    if (this.subgraphScope) {
      if (this.hasValidSubgraphScope()) {
        this.plugin.data.subgraph_cameras[this.subgraphScope.id] = { ...this.cameraTarget };
        this.plugin.data.subgraph_filters[this.subgraphScope.id] = this.captureScopedFilter();
      }
      return;
    }
    this.plugin.data.view_state.pan_x = this.cameraTarget.x;
    this.plugin.data.view_state.pan_y = this.cameraTarget.y;
    this.plugin.data.view_state.zoom = this.cameraTarget.zoom;
  }

  captureScopedFilter() {
    return {
      query: this.searchInputEl?.value || this.searchInputValue,
      mode: this.searchMode,
      node_filter: this.apiVisibleNodeIds instanceof Set ? [...this.apiVisibleNodeIds] : null,
    };
  }

  async openNodeFile(nodeId) {
    try {
      const node = this.nodeById.get(nodeId);
      if (node?.meta?.subgraph) {
        await this.openSubgraphSeparately(nodeId);
        return;
      }
      if (node?.meta?.darkEnergy) {
        await this.editDarkEnergy(node);
        return;
      }
      const file = this.app.vault.getAbstractFileByPath(nodeId);
      if (!file || typeof file.extension !== 'string' || typeof file.path !== 'string') return;
      // Route external files before creating a leaf, which would leave an empty tab.
      if (!this.app.viewRegistry.getTypeByExtension(file.extension)) {
        await this.app.openWithDefaultApp(file.path);
        return;
      }
      await this.app.workspace.getLeaf(true).openFile(file);
    } catch (error) {
      new Notice(`Cannot open file: ${error?.message || error}`);
    }
  }

  // Node visual metrics: radius and label visibility thresholds.
  getNodeRadius(node) {
    return getNodeRadiusRender(this, node);
  }

  // Largest base radius among nodes; node size has no ceiling, so hit testing must
  // search far enough. Cached for one rendered frame.
  getMaxNodeRadius() {
    const cache = this.maxNodeRadiusCache;
    if (cache && cache.renderCount === this.renderCount && cache.nodes === this.nodes)
      return cache.value;
    const appCache =
      this.appearanceCache &&
      this.appearanceCache.nodes === this.nodes &&
      this.appearanceCache.nodeCount === this.nodes.length
        ? this.appearanceCache.nodeStyleList
        : null;
    let value = 0;
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i];
      const r = appCache
        ? Math.max(0.2, (3 + Math.log2(node.degree + 2) * 1.4) * appCache[i].scale * 0.5)
        : this.getNodeRadius(node);
      if (r > value) value = r;
    }
    this.maxNodeRadiusCache = { renderCount: this.renderCount, nodes: this.nodes, value };
    return value;
  }

  getLabelZoomThreshold() {
    return getLabelZoomThresholdRender(this);
  }

  getLabelFontSize() {
    return getLabelFontSizeRender(this);
  }

  // Group color matching logic used during node rendering.
  getGroupColorForNode(node) {
    return getGroupColorForNodeRender(this, node);
  }

  nodeMatchesParsedGroup(meta, parsed, node = null) {
    if (parsed?.type === 'line') this.plugin.requestNoteLines?.();
    return nodeMatchesParsedGroupRender(meta, parsed, node, this.plugin.getNodeLists?.() || []);
  }

  // Hit testing and coordinate transforms between screen and world spaces.
  getNodeAtScreen(screenX, screenY) {
    const world = this.screenToWorld(screenX, screenY);
    const visibleNodeIds = this.getFilterVisibleNodeIds();
    const hasFilter = visibleNodeIds instanceof Set;
    const zoom = Math.max(this.camera.zoom, 0.0001);
    const hasSubgraphs = !!this.plugin.data.subgraphs?.length;
    const maxCandidateRadius =
      getNodeWorldRadius(Math.max(hasSubgraphs ? 8 : 4, this.getMaxNodeRadius()), zoom) +
      (hasSubgraphs ? 5 : 2) / zoom;

    if (!this.isNodeSpatialIndexFresh()) {
      // Moving nodes may have crossed buckets. Scan current coordinates without
      // rebuilding the index (and allocating buckets) on every pointer event.
      return this.getNodeAtWorldByScan(world, visibleNodeIds, hasFilter, zoom, maxCandidateRadius);
    }
    const spatialIndex = this.nodeSpatialIndex;
    const cellSize = spatialIndex.cellSize;
    const centerGX = Math.floor(world.x / cellSize);
    const centerGY = Math.floor(world.y / cellSize);
    const bucketRange = Math.max(1, Math.ceil(maxCandidateRadius / cellSize));

    let bestNode = null;
    let bestScore = Infinity;

    for (let offsetX = -bucketRange; offsetX <= bucketRange; offsetX += 1) {
      const column = spatialIndex.columns.get(centerGX + offsetX);
      if (!column) continue;
      for (let offsetY = -bucketRange; offsetY <= bucketRange; offsetY += 1) {
        const bucket = column.get(centerGY + offsetY);
        if (!bucket) continue;
        for (const node of bucket) {
          if (hasFilter && (!visibleNodeIds || !visibleNodeIds.has(node.id))) continue;
          if (
            Math.abs(node.x - world.x) > maxCandidateRadius ||
            Math.abs(node.y - world.y) > maxCandidateRadius
          )
            continue;
          const score = this.getNodeHitScore(node, world, zoom);
          if (score < bestScore) {
            bestScore = score;
            bestNode = node;
          }
        }
      }
    }

    return bestScore <= 1 ? bestNode : null;
  }

  // Distance relative to the node's own hit radius: <= 1 is a hit, and the smallest value
  // wins, so a large node is not hidden by a nearer small node whose radius misses.
  getNodeHitScore(node, world, zoom) {
    const dx = node.x - world.x;
    const dy = node.y - world.y;
    const cachedStyle =
      this.appearanceCache && this.appearanceCache.nodes === this.nodes
        ? this.appearanceCache.nodeStyles?.get(node.id)
        : null;
    const baseRadius = cachedStyle
      ? Math.max(0.2, (3 + Math.log2(node.degree + 2) * 1.4) * cachedStyle.scale * 0.5)
      : this.getNodeRadius(node);
    const worldRadius = getNodeWorldRadius(baseRadius, zoom);
    const maxDist = Math.max(1, worldRadius + (node.meta?.subgraph ? 4.2 : 2) / zoom);
    return Math.sqrt(dx * dx + dy * dy) / maxDist;
  }

  getNodeAtWorldByScan(world, visibleNodeIds, hasFilter, zoom, maxCandidateRadius) {
    let bestNode = null;
    let bestScore = Infinity;
    const coarseMaxDist = Math.max(1, maxCandidateRadius);
    const coarseMaxDist2 = coarseMaxDist * coarseMaxDist;

    for (const node of this.nodes) {
      if (hasFilter && (!visibleNodeIds || !visibleNodeIds.has(node.id))) continue;
      const dx = node.x - world.x;
      if (Math.abs(dx) > coarseMaxDist) continue;
      const dy = node.y - world.y;
      if (Math.abs(dy) > coarseMaxDist) continue;
      if (dx * dx + dy * dy > coarseMaxDist2) continue;
      const score = this.getNodeHitScore(node, world, zoom);
      if (score < bestScore) {
        bestScore = score;
        bestNode = node;
      }
    }

    return bestScore <= 1 ? bestNode : null;
  }

  screenToWorld(screenX, screenY) {
    return this.screenToWorldWithCamera(screenX, screenY, this.camera);
  }

  screenToWorldWithCamera(screenX, screenY, cameraRef) {
    return {
      x: (screenX - this.viewWidth / 2) / cameraRef.zoom + cameraRef.x,
      y: (screenY - this.viewHeight / 2) / cameraRef.zoom + cameraRef.y,
    };
  }

  worldToScreen(worldX, worldY) {
    return {
      x: (worldX - this.camera.x) * this.camera.zoom + this.viewWidth / 2,
      y: (worldY - this.camera.y) * this.camera.zoom + this.viewHeight / 2,
    };
  }
}

// Modal block for entering and confirming exact coordinates for pin mode.
class ExactCoordinatesModal extends Modal {
  constructor(app, initialX, initialY, resolve) {
    super(app);
    this.initialX = initialX;
    this.initialY = initialY;
    this.resolve = resolve;
  }

  static openFor(app, initialX, initialY) {
    return new Promise((resolve) => {
      const modal = new ExactCoordinatesModal(app, initialX, initialY, resolve);
      modal.open();
    });
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: 'Set exact coordinates' });

    const form = contentEl.createDiv({ cls: 'graphfrontier-coord-form' });
    const xInput = form.createEl('input', { type: 'text', cls: 'graphfrontier-coord-input' });
    xInput.value = this.initialX.toFixed(2);
    const yInput = form.createEl('input', { type: 'text', cls: 'graphfrontier-coord-input' });
    yInput.value = this.initialY.toFixed(2);

    const parseValue = (rawValue) => {
      const text = String(rawValue || '').trim();
      if (!text) return NaN;
      return Number(text.replace(',', '.'));
    };

    const submit = () => {
      const x = parseValue(xInput.value);
      const y = parseValue(yInput.value);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        new Notice('Invalid coordinates');
        return;
      }
      const done = this.resolve;
      this.resolve = null;
      done({ x, y });
      this.close();
    };

    const actions = contentEl.createDiv({ cls: 'graphfrontier-coord-actions' });
    const okBtn = actions.createEl('button', { text: 'Apply' });
    const cancelBtn = actions.createEl('button', { text: 'Cancel' });

    okBtn.addEventListener('click', submit);
    cancelBtn.addEventListener('click', () => {
      const done = this.resolve;
      this.resolve = null;
      done(null);
      this.close();
    });
    xInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submit();
    });
    yInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submit();
    });
  }

  onClose() {
    if (this.resolve) {
      this.resolve(null);
      this.resolve = null;
    }
    this.contentEl.empty();
  }
}

export { GraphFrontierView, getContrastIconColor };
