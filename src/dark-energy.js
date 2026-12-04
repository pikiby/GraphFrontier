const PREFIX = 'graphfrontier:dark-energy:';
const matchCaches = new WeakMap();
const emptyTargets = new Map();
const REPULSION_RADIUS = 1000;
const GRAVITY_CORE_RADIUS = 45;
const MAX_GRAVITY_STRENGTH = 500;
const MAX_GRAVITY_REPULSION = 100;

function normalizeDarkEnergy(items, parseQuery) {
  const ids = new Set();
  return (Array.isArray(items) ? items : []).flatMap((item) => {
    if (!item || typeof item.id !== 'string' || !item.id.startsWith(PREFIX) || ids.has(item.id))
      return [];
    const rawQueries = Array.isArray(item.queries) ? item.queries : [];
    const queries = rawQueries.filter(
      (query) => typeof query === 'string' && parseQuery(query)?.value
    );
    if (rawQueries.length > 0 && !queries.length) return [];
    ids.add(item.id);
    return [
      {
        id: item.id,
        name:
          String(item.name || 'Gravity node')
            .trim()
            .replace(/^Dark energy$/, 'Gravity node') || 'Gravity node',
        queries: [...new Set(queries.map((query) => query.trim()))],
        strength: Number.isFinite(item.strength)
          ? Math.max(0, Math.min(MAX_GRAVITY_STRENGTH, item.strength))
          : 10,
        repulsion: Number.isFinite(item.repulsion)
          ? Math.max(0, Math.min(MAX_GRAVITY_REPULSION, item.repulsion))
          : 0,
        x: Number.isFinite(item.x) ? item.x : 0,
        y: Number.isFinite(item.y) ? item.y : 0,
      },
    ];
  });
}

function darkEnergyNodes(items = []) {
  return items.map((item) => ({
    id: item.id,
    label: item.name,
    meta: { darkEnergy: item, path: '', fileName: item.name, tags: [], properties: new Map() },
  }));
}

// Cache membership, not coordinates: dragging a center never reparses the rules.
function getDarkEnergyTargets(view) {
  const items = view.plugin.data?.dark_energy;
  if (!items?.length) return emptyTargets;
  const cached = matchCaches.get(view);
  if (
    cached?.items === items &&
    cached.nodes === view.nodes &&
    cached.version === view.visibilityGraphVersion
  )
    return cached.targets;
  const targets = new Map();
  for (const item of items) {
    if (!view.nodeById.has(item.id)) continue;
    const rules = item.queries.map((query) => view.plugin.parseGroupQuery(query)).filter(Boolean);
    for (const node of view.nodes) {
      if (node.meta?.darkEnergy) continue;
      const matches = rules.some((rule) =>
        view.nodeMatchesParsedGroup(node.meta || {}, rule, node)
      );
      if (!matches && !(item.repulsion > 0)) continue;
      if (!targets.has(node.id)) targets.set(node.id, []);
      targets.get(node.id).push({ item, matches });
    }
  }
  matchCaches.set(view, {
    items,
    nodes: view.nodes,
    version: view.visibilityGraphVersion,
    targets,
  });
  return targets;
}

function applyDarkEnergyForce(view, node, accel, targets, nodeX = node.x, nodeY = node.y) {
  for (const { item, matches } of targets.get(node.id) || []) {
    const center = view.nodeById.get(item.id);
    if (!center) continue;
    const dx = center.x - nodeX;
    const dy = center.y - nodeY;
    const distance = Math.hypot(dx, dy);
    let ux;
    let uy;
    if (!distance) {
      if (matches ? item.strength <= 0 : item.repulsion <= 0) continue;
      // Stable direction separates coincident nodes without random jitter.
      let hash = 0;
      for (const char of node.id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
      const angle = (hash / 2147483648) * Math.PI;
      ux = Math.cos(angle);
      uy = Math.sin(angle);
    } else {
      ux = dx / distance;
      uy = dy / distance;
    }
    let force;
    if (matches) {
      if (item.strength <= 0) continue;
      const strengthCapScale = Math.max(1, item.strength / 100);
      if (distance >= GRAVITY_CORE_RADIUS) {
        force =
          Math.min(
            1.6 * strengthCapScale,
            (distance - GRAVITY_CORE_RADIUS) * item.strength * 0.00015
          ) / 2;
      } else {
        const u = 1 - distance / GRAVITY_CORE_RADIUS;
        force = -Math.min(0.8 * strengthCapScale, (0.04 + item.strength * 0.004) * u * u);
      }
    } else {
      force = -0.002 * item.repulsion * Math.max(0, 1 - distance / REPULSION_RADIUS) ** 2;
    }
    accel.ax += ux * force;
    accel.ay += uy * force;
  }
}

export {
  PREFIX,
  GRAVITY_CORE_RADIUS,
  MAX_GRAVITY_STRENGTH,
  MAX_GRAVITY_REPULSION,
  normalizeDarkEnergy,
  darkEnergyNodes,
  getDarkEnergyTargets,
  applyDarkEnergyForce,
};
