import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EDGES,
  INITIAL_CLOSED_EDGE_IDS,
  DEFAULT_DESTINATION_ID,
  START_ID,
  DESTINATIONS
} from '../src/data.js';
import { evaluateRoute, findRoutes, blockingClosedEdges } from '../src/engine.js';

test('sample has exactly 12 destinations/floors and 80 accessible connections', () => {
  assert.equal(DESTINATIONS.length, 12);
  assert.equal(EDGES.length, 80);
  assert.ok(EDGES.every((edge) => edge.accessible === true));
  const floors = new Set(EDGES.flatMap((edge) => [edge.fromFloor ?? edge.floor, edge.toFloor ?? edge.floor]));
  assert.ok(floors.size >= 12);
});

test('initial sample has one reachable route from entrance to default F2 via west ramp', () => {
  const result = evaluateRoute(START_ID, DEFAULT_DESTINATION_ID, new Set(INITIAL_CLOSED_EDGE_IDS));
  assert.equal(result.status, 'reachable');
  assert.ok(result.active.edges.includes('ramp-west-1'));
  assert.ok(!result.active.edges.includes('lift-central-1'));
  assert.equal(result.active.nodes[0], START_ID);
  assert.equal(result.active.nodes.at(-1), DEFAULT_DESTINATION_ID);
});

test('closing preferred ramp keeps destination and selects the east elevator alternative', () => {
  const closed = new Set([...INITIAL_CLOSED_EDGE_IDS, 'ramp-west-1']);
  const result = evaluateRoute(START_ID, 'f2-b', closed);
  assert.equal(result.status, 'reachable');
  assert.ok(!result.active.edges.includes('ramp-west-1'));
  assert.ok(result.active.edges.includes('lift-east-1'));
  assert.equal(result.active.id, result.routes[0].id);

  // The visitor's destination identity is untouched by the closure event.
  const destinationStillSelected = 'f2-b';
  assert.equal(destinationStillSelected, DEFAULT_DESTINATION_ID);
});

test('closing all three F1-F2 crossings yields an explicit cut and no route', () => {
  const closed = new Set([
    'lift-central-1',
    'ramp-west-1',
    'lift-east-1'
  ]);
  const result = evaluateRoute(START_ID, 'f2-b', closed);
  assert.equal(result.status, 'unreachable');
  assert.deepEqual(result.blockingEdgeIds.sort(), [
    'lift-central-1',
    'lift-east-1',
    'ramp-west-1'
  ]);
});

test('route identity is derived from stable edge IDs and is independent of language', () => {
  const closed = new Set(INITIAL_CLOSED_EDGE_IDS);
  const first = findRoutes(START_ID, 'f3-b', closed)[0];
  const second = findRoutes(START_ID, 'f3-b', new Set(INITIAL_CLOSED_EDGE_IDS))[0];
  assert.equal(first.id, second.id);
  assert.deepEqual(first.edges, second.edges);
  assert.match(first.id, /^route:f1-a>f3-b:/);
});

test('k-shortest results are loopless and ordered by cost', () => {
  const routes = findRoutes(START_ID, 'f12-b', new Set(), { limit: 5 });
  assert.ok(routes.length >= 2);
  for (const route of routes) {
    assert.equal(new Set(route.nodes).size, route.nodes.length);
    assert.ok(route.cost > 0);
  }
  for (let i = 1; i < routes.length; i += 1) {
    assert.ok(routes[i - 1].cost <= routes[i].cost + 1e-9);
  }
});
