// Deterministic sample campus: 12 floors and exactly 80 passable connections.
// The graph is undirected. Every baseline edge is wheelchair-accessible.

export const FLOOR_COUNT = 12;
export const EXPECTED_CONNECTION_COUNT = 80;
export const START_ID = 'f1-a';
export const DEFAULT_DESTINATION_ID = 'f2-b';
export const SCHEMA_VERSION = 1;

export const ZONES = [
  { id: 'a', x: 76, y: 238, zh: '西侧坡道厅', en: 'West ramp lobby' },
  { id: 'b', x: 360, y: 238, zh: '中央电梯厅', en: 'Central elevator lobby' },
  { id: 'c', x: 644, y: 238, zh: '东侧电梯厅', en: 'East elevator lobby' },
  { id: 'd', x: 360, y: 82, zh: '北侧翼楼', en: 'North wing' },
  { id: 'e', x: 360, y: 394, zh: '南侧翼楼', en: 'South wing' }
];

export const DESTINATIONS = [
  { id: 'f1-b', floor: 1, zh: '访客服务中心', en: 'Visitor Services' },
  { id: 'f2-b', floor: 2, zh: '展厅 A', en: 'Exhibition Hall A' },
  { id: 'f3-b', floor: 3, zh: '图书馆', en: 'Library' },
  { id: 'f4-b', floor: 4, zh: '医务室', en: 'Medical Room' },
  { id: 'f5-b', floor: 5, zh: '餐饮广场', en: 'Dining Court' },
  { id: 'f6-b', floor: 6, zh: '会议中心', en: 'Conference Center' },
  { id: 'f7-b', floor: 7, zh: '多功能厅', en: 'Multi-purpose Hall' },
  { id: 'f8-b', floor: 8, zh: '展厅 B', en: 'Exhibition Hall B' },
  { id: 'f9-b', floor: 9, zh: '办事服务厅', en: 'Service Hall' },
  { id: 'f10-b', floor: 10, zh: '观景平台', en: 'Observation Deck' },
  { id: 'f11-b', floor: 11, zh: '园区档案馆', en: 'Park Archive' },
  { id: 'f12-b', floor: 12, zh: '空中花园', en: 'Sky Garden' }
];

function nodeId(floor, zone) {
  return `f${floor}-${zone}`;
}

function edge(id, a, b, kind, meters, extra = {}) {
  return { id, a, b, kind, meters, accessible: true, ...extra };
}

export const NODES = [];
for (let floor = 1; floor <= FLOOR_COUNT; floor += 1) {
  for (const zone of ZONES) {
    NODES.push({
      id: nodeId(floor, zone.id),
      floor,
      zone: zone.id,
      x: zone.x,
      y: zone.y,
      labels: { 'zh-CN': zone.zh, en: zone.en }
    });
  }
}

export const EDGES = [];

// 48 intra-floor corridor connections: four per floor.
for (let floor = 1; floor <= FLOOR_COUNT; floor += 1) {
  EDGES.push(edge(`corr-${floor}-a-b`, nodeId(floor, 'a'), nodeId(floor, 'b'), 'corridor', 12, { floor }));
  EDGES.push(edge(`corr-${floor}-b-c`, nodeId(floor, 'b'), nodeId(floor, 'c'), 'corridor', 14, { floor }));
  EDGES.push(edge(`corr-${floor}-b-d`, nodeId(floor, 'b'), nodeId(floor, 'd'), 'corridor', 9, { floor }));
  EDGES.push(edge(`corr-${floor}-b-e`, nodeId(floor, 'b'), nodeId(floor, 'e'), 'corridor', 10, { floor }));
}

// 10 west-side accessible ramp links between floors 1..11.
for (let floor = 1; floor <= 10; floor += 1) {
  EDGES.push(edge(
    `ramp-west-${floor}`,
    nodeId(floor, 'a'),
    nodeId(floor + 1, 'a'),
    'ramp',
    24,
    { fromFloor: floor, toFloor: floor + 1, core: 'west-ramp' }
  ));
}

// 11 central elevator links between every adjacent floor.
for (let floor = 1; floor <= 11; floor += 1) {
  EDGES.push(edge(
    `lift-central-${floor}`,
    nodeId(floor, 'b'),
    nodeId(floor + 1, 'b'),
    'elevator',
    7,
    { fromFloor: floor, toFloor: floor + 1, core: 'central-lift' }
  ));
}

// 11 east elevator links between every adjacent floor.
for (let floor = 1; floor <= 11; floor += 1) {
  EDGES.push(edge(
    `lift-east-${floor}`,
    nodeId(floor, 'c'),
    nodeId(floor + 1, 'c'),
    'elevator',
    7,
    { fromFloor: floor, toFloor: floor + 1, core: 'east-lift' }
  ));
}

if (EDGES.length !== EXPECTED_CONNECTION_COUNT) {
  throw new Error(`Sample data must contain ${EXPECTED_CONNECTION_COUNT} connections, got ${EDGES.length}`);
}

export const NODE_BY_ID = new Map(NODES.map((node) => [node.id, node]));
export const EDGE_BY_ID = new Map(EDGES.map((item) => [item.id, item]));
export const DESTINATION_BY_ID = new Map(DESTINATIONS.map((item) => [item.id, item]));

export const INITIAL_CLOSED_EDGE_IDS = ['lift-central-1'];

export const INITIAL_NOTICE = {
  id: 'notice-initial-central-lift-1',
  version: 1,
  kind: 'closure',
  edgeId: 'lift-central-1',
  at: '2026-12-09T08:00:00+08:00',
  source: 'park-operations',
  initial: true
};

export function destinationName(destinationId, lang) {
  const destination = DESTINATION_BY_ID.get(destinationId);
  if (!destination) return destinationId;
  return lang === 'en' ? destination.en : destination.zh;
}

export function nodeName(nodeId, lang) {
  const node = NODE_BY_ID.get(nodeId);
  if (!node) return nodeId;
  return lang === 'en' ? node.labels.en : node.labels['zh-CN'];
}

export function edgeDisplayName(edgeOrId, lang) {
  const item = typeof edgeOrId === 'string' ? EDGE_BY_ID.get(edgeOrId) : edgeOrId;
  if (!item) return String(edgeOrId);
  const zh = lang === 'zh-CN';

  if (item.kind === 'ramp') {
    return zh
      ? `${item.fromFloor}F–${item.toFloor}F 西侧无障碍坡道`
      : `West accessible ramp ${item.fromFloor}–${item.toFloor}`;
  }
  if (item.kind === 'elevator') {
    const core = item.core === 'east-lift'
      ? (zh ? '东侧无障碍电梯' : 'East accessible elevator')
      : (zh ? '中央无障碍电梯' : 'Central accessible elevator');
    return zh ? `${item.fromFloor}F–${item.toFloor}F ${core}` : `${core} ${item.fromFloor}–${item.toFloor}`;
  }

  const from = NODE_BY_ID.get(item.a);
  const to = NODE_BY_ID.get(item.b);
  const floor = item.floor ?? from?.floor ?? 1;
  const aName = zh ? from?.labels['zh-CN'] : from?.labels.en;
  const bName = zh ? to?.labels['zh-CN'] : to?.labels.en;
  return zh ? `${floor}层通道 · ${aName}—${bName}` : `Floor ${floor} corridor · ${aName}–${bName}`;
}

export function floorDetailPayload(floor) {
  const floorNodes = NODES.filter((node) => node.floor === floor);
  const internalEdges = EDGES.filter((item) => item.floor === floor && item.kind === 'corridor');
  const verticalLinks = EDGES.filter((item) => item.kind !== 'corridor' && (item.fromFloor === floor || item.toFloor === floor))
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      fromFloor: item.fromFloor,
      toFloor: item.toFloor,
      incidentZone: NODE_BY_ID.get(item.a).zone,
      otherFloor: item.fromFloor === floor ? item.toFloor : item.fromFloor
    }));

  return {
    schemaVersion: SCHEMA_VERSION,
    floor,
    generatedAt: new Date().toISOString(),
    nodes: floorNodes.map(({ id, floor: f, zone, x, y, labels }) => ({ id, floor: f, zone, x, y, labels })),
    edges: internalEdges.map(({ id, a, b, kind, meters }) => ({ id, a, b, kind, meters })),
    verticalLinks
  };
}
