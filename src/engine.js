import { EDGES, NODE_BY_ID } from './data.js';

export function pathKey(nodes) {
  return nodes.join('>');
}

export function buildAdjacency(edges = EDGES, closedEdgeIds = new Set()) {
  const adjacency = new Map();
  for (const node of NODE_BY_ID.values()) {
    adjacency.set(node.id, []);
  }

  for (const edge of edges) {
    if (closedEdgeIds.has(edge.id)) continue;
    if (!adjacency.has(edge.a) || !adjacency.has(edge.b)) continue;
    adjacency.get(edge.a).push({ edge, to: edge.b });
    adjacency.get(edge.b).push({ edge, to: edge.a });
  }

  for (const neighbors of adjacency.values()) {
    neighbors.sort((left, right) => {
      const weightDelta = left.edge.meters - right.edge.meters;
      if (weightDelta !== 0) return weightDelta;
      return left.edge.id.localeCompare(right.edge.id);
    });
  }
  return adjacency;
}

export function dijkstra(adjacency, startId, targetId, restrictions = {}) {
  const removedEdges = restrictions.removedEdges ?? new Set();
  const removedNodes = restrictions.removedNodes ?? new Set();
  if (removedNodes.has(startId) || removedNodes.has(targetId)) return null;

  const distances = new Map([[startId, 0]]);
  const previousNode = new Map();
  const previousEdge = new Map();
  const visited = new Set();
  const queue = [{ id: startId, cost: 0 }];

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost || a.id.localeCompare(b.id));
    const current = queue.shift();
    if (visited.has(current.id)) continue;
    visited.add(current.id);
    if (current.id === targetId) break;

    const neighbors = adjacency.get(current.id) ?? [];
    for (const { edge, to } of neighbors) {
      if (visited.has(to) || removedNodes.has(to)) continue;
      if (removedEdges.has(edge.id)) continue;
      const nextCost = current.cost + edge.meters;
      if (nextCost < (distances.get(to) ?? Number.POSITIVE_INFINITY)) {
        distances.set(to, nextCost);
        previousNode.set(to, current.id);
        previousEdge.set(to, edge.id);
        queue.push({ id: to, cost: nextCost });
      }
    }
  }

  if (!distances.has(targetId)) return null;

  const nodes = [targetId];
  const edgeIds = [];
  let cursor = targetId;
  while (cursor !== startId) {
    const edgeId = previousEdge.get(cursor);
    const previous = previousNode.get(cursor);
    if (!edgeId || !previous) return null;
    edgeIds.unshift(edgeId);
    nodes.unshift(previous);
    cursor = previous;
  }

  return {
    nodes,
    edges: edgeIds,
    cost: distances.get(targetId)
  };
}

function sameRootPrefix(left, right, length) {
  if (left.length < length || right.length < length) return false;
  for (let i = 0; i < length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

// Yen's k-shortest loopless paths. The sample graph is small; the cap keeps
// rehearsal and UI rendering deterministic.
export function findRoutes(startId, destinationId, closedEdgeIds = new Set(), options = {}) {
  const limit = Math.max(1, options.limit ?? 4);
  const edges = options.edges ?? EDGES;
  const adjacency = buildAdjacency(edges, closedEdgeIds);
  const first = dijkstra(adjacency, startId, destinationId);
  if (!first) return [];

  const ranked = [first];
  const acceptedKeys = new Set([pathKey(first.nodes)]);
  const candidateKeys = new Set();
  const candidates = [];

  const pushCandidate = (route) => {
    const key = pathKey(route.nodes);
    if (acceptedKeys.has(key) || candidateKeys.has(key)) return;
    candidateKeys.add(key);
    candidates.push(route);
  };

  while (ranked.length < limit && candidates.length >= 0) {
    const previous = ranked[ranked.length - 1];

    for (let spurIndex = 0; spurIndex < previous.nodes.length - 1; spurIndex += 1) {
      const spurNode = previous.nodes[spurIndex];
      const rootNodes = previous.nodes.slice(0, spurIndex + 1);
      const rootEdges = previous.edges.slice(0, spurIndex);
      const rootCost = rootEdges.reduce((sum, id) => {
        const edge = edges.find((item) => item.id === id);
        return sum + (edge?.meters ?? 0);
      }, 0);

      const removedEdges = new Set();
      for (const accepted of ranked) {
        if (sameRootPrefix(accepted.nodes, rootNodes, rootNodes.length)) {
          const edgeAfterSpur = accepted.edges[spurIndex];
          if (edgeAfterSpur) removedEdges.add(edgeAfterSpur);
        }
      }

      const removedNodes = new Set(rootNodes.slice(0, -1));
      const spur = dijkstra(adjacency, spurNode, destinationId, { removedEdges, removedNodes });
      if (!spur) continue;

      const nodes = [...rootNodes, ...spur.nodes.slice(1)];
      const routeEdges = [...rootEdges, ...spur.edges];
      const candidate = {
        nodes,
        edges: routeEdges,
        cost: rootCost + spur.cost
      };
      pushCandidate(candidate);
    }

    if (candidates.length === 0) break;
    candidates.sort((a, b) => a.cost - b.cost || pathKey(a.nodes).localeCompare(pathKey(b.nodes)));
    const next = candidates.shift();
    candidateKeys.delete(pathKey(next.nodes));
    ranked.push(next);
    acceptedKeys.add(pathKey(next.nodes));
  }

  return ranked.map((route, index) => ({
    ...route,
    rank: index + 1,
    signature: route.edges.join('>'),
    id: `route:${startId}>${destinationId}:${route.edges.join('|')}`
  }));
}

export function reachableComponent(startId, closedEdgeIds = new Set(), edges = EDGES) {
  const adjacency = buildAdjacency(edges, closedEdgeIds);
  const seen = new Set([startId]);
  const stack = [startId];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const { to } of adjacency.get(current) ?? []) {
      if (!seen.has(to)) {
        seen.add(to);
        stack.push(to);
      }
    }
  }
  return seen;
}

export function blockingClosedEdges(startId, destinationId, closedEdgeIds = new Set(), edges = EDGES) {
  const reachable = reachableComponent(startId, closedEdgeIds, edges);
  if (reachable.has(destinationId)) return [];

  return edges
    .filter((edge) => closedEdgeIds.has(edge.id))
    .filter((edge) => {
      const aReachable = reachable.has(edge.a);
      const bReachable = reachable.has(edge.b);
      return aReachable !== bReachable;
    })
    .map((edge) => edge.id)
    .sort((a, b) => a.localeCompare(b));
}

export function evaluateRoute(startId, destinationId, closedEdgeIds = new Set(), options = {}) {
  const routes = findRoutes(startId, destinationId, closedEdgeIds, options);
  if (routes.length > 0) {
    return {
      status: 'reachable',
      routes,
      active: routes[0],
      blockingEdgeIds: []
    };
  }

  return {
    status: 'unreachable',
    routes: [],
    active: null,
    blockingEdgeIds: blockingClosedEdges(startId, destinationId, closedEdgeIds, options.edges ?? EDGES)
  };
}

export function routeIncludesEdge(route, edgeId) {
  return Boolean(route && route.edges.includes(edgeId));
}
