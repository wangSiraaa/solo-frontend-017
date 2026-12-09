import {
  FLOOR_COUNT,
  DESTINATIONS,
  DESTINATION_BY_ID,
  EDGE_BY_ID,
  EDGES,
  INITIAL_CLOSED_EDGE_IDS,
  INITIAL_NOTICE,
  START_ID,
  DEFAULT_DESTINATION_ID,
  destinationName,
  edgeDisplayName,
  floorDetailPayload,
  nodeName
} from './data.js';
import { evaluateRoute } from './engine.js';
import { fetchFloorDetail } from './detail-service.js';
import { I18N, LANGS, formatTime, t } from './i18n.js';

const STORAGE_KEY = 'park-wheelchair-guide-v1';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function loadPersistent() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

const persisted = loadPersistent();

const state = {
  lang: persisted.lang === 'en' ? 'en' : 'zh-CN',
  fontScale: persisted.fontScale === 2 ? 2 : 1,
  destinationId: DESTINATION_BY_ID.get(persisted.destinationId) ? persisted.destinationId : DEFAULT_DESTINATION_ID,
  startId: START_ID,
  closedEdgeIds: new Set(INITIAL_CLOSED_EDGE_IDS),
  notices: [{ ...INITIAL_NOTICE }],
  noticeVersion: 1,
  evaluation: null,
  route: null,
  activeFloor: null,
  detail: null,
  detailSeq: 0,
  detailController: null,
  detailDelay: 0,
  scenarioRunning: false,
  exited: false,
  history: Array.isArray(persisted.history) ? persisted.history : [],
  printCounter: Number.isInteger(persisted.printCounter) ? persisted.printCounter : 0
};

state.history = state.history.filter((record) => record && record.id && Array.isArray(record.edgeIds));
state.printCounter = state.history.reduce((max, record) => Math.max(max, Number(record.seq) || 0), state.printCounter);

const $ = (id) => document.getElementById(id);
const els = {
  html: document.documentElement,
  body: document.body,
  destinationSelect: $('destination-select'),
  languageToggle: $('language-toggle'),
  fontToggle: $('font-toggle'),
  printButton: $('print-button'),
  copyButton: $('copy-button'),
  exitButton: $('exit-button'),
  sessionStatus: $('session-status'),
  versionChip: $('version-chip'),
  closureCountPill: $('closure-count-pill'),
  noticeCountPill: $('notice-count-pill'),
  closuresList: $('closures-list'),
  noticesList: $('notices-list'),
  routeRegion: $('route-region'),
  printPreview: $('print-preview'),
  printSheet: $('print-sheet'),
  floorTabs: $('floor-tabs'),
  closeDetail: $('close-detail'),
  floorDetail: $('floor-detail'),
  historyRegion: $('history-region'),
  clearHistory: $('clear-history'),
  toastHost: $('toast-host'),
  exitDialog: $('exit-dialog'),
  exitCancel: $('exit-cancel'),
  exitConfirm: $('exit-confirm'),
  simRace: $('sim-race'),
  simClosure: $('sim-closure'),
  simNoRoute: $('sim-no-route'),
  resetRehearsal: $('reset-rehearsal')
};

function savePersistent() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      lang: state.lang,
      fontScale: state.fontScale,
      destinationId: state.destinationId,
      history: state.history,
      printCounter: state.printCounter
    }));
  } catch {
    // Storage can be unavailable in privacy modes; the in-memory session still works.
  }
}

function toast(message, type = 'info', duration = 2800) {
  const node = document.createElement('div');
  node.className = `toast ${type === 'error' ? 'error' : type === 'info' ? 'info' : ''}`.trim();
  node.textContent = message;
  els.toastHost.appendChild(node);
  while (els.toastHost.children.length > 4) {
    els.toastHost.firstElementChild?.remove();
  }
  setTimeout(() => {
    node.style.transition = 'opacity 180ms ease';
    node.style.opacity = '0';
    setTimeout(() => node.remove(), 220);
  }, duration);
}

function recomputeRoute() {
  state.evaluation = evaluateRoute(state.startId, state.destinationId, state.closedEdgeIds, { limit: 5 });
  state.route = state.evaluation.active;
}

function applyDocumentPreferences() {
  els.html.lang = state.lang === 'en' ? 'en' : 'zh-CN';
  els.html.dataset.fontScale = String(state.fontScale);
  els.body.dataset.session = state.exited ? 'ended' : 'active';
  document.title = state.lang === 'en'
    ? 'Park Wheelchair Route Guide · 12 floors / 80 connections'
    : '园区轮椅通行导览 · 12 层 / 80 连接';
}

function applyStaticI18n() {
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    const key = element.dataset.i18n;
    if (key) element.textContent = t(state.lang, key);
  });
  updateControlLabels();
  renderSession();
}

function updateControlLabels() {
  els.languageToggle.textContent = state.lang === 'zh-CN' ? 'English' : '中文';
  els.languageToggle.setAttribute('aria-label', t(state.lang, 'switchLanguage'));
  els.fontToggle.textContent = state.fontScale === 2 ? t(state.lang, 'fontToggle200') : t(state.lang, 'fontToggle100');
  els.fontToggle.setAttribute('aria-pressed', String(state.fontScale === 2));
  els.fontToggle.setAttribute('aria-label', state.fontScale === 2 ? t(state.lang, 'fontAria200') : t(state.lang, 'fontAria100'));
}

function renderDestinationOptions() {
  const previous = state.destinationId;
  els.destinationSelect.innerHTML = DESTINATIONS.map((destination) => {
    const name = state.lang === 'en' ? destination.en : destination.zh;
    return `<option value="${escapeHtml(destination.id)}">${destination.floor}F · ${escapeHtml(name)}</option>`;
  }).join('');
  els.destinationSelect.value = DESTINATION_BY_ID.has(previous) ? previous : DEFAULT_DESTINATION_ID;
  state.destinationId = els.destinationSelect.value;
}

function renderFloorTabs() {
  els.floorTabs.setAttribute('aria-label', t(state.lang, 'detailTitle'));
  if (els.floorTabs.children.length === 0) {
    els.floorTabs.innerHTML = Array.from({ length: FLOOR_COUNT }, (_, index) => {
      const floor = index + 1;
      return `<button type="button" class="floor-tab" role="tab" data-floor="${floor}" aria-selected="false"
        aria-label="${escapeHtml(t(state.lang, 'floorTab', { floor }))}">${floor}F</button>`;
    }).join('');
  }
  Array.from(els.floorTabs.querySelectorAll('[data-floor]')).forEach((button) => {
    const selected = Number(button.dataset.floor) === state.activeFloor;
    button.setAttribute('aria-selected', String(selected));
    button.setAttribute('aria-label', t(state.lang, 'floorTab', { floor: button.dataset.floor }));
  });
}

function renderSummary() {
  els.versionChip.textContent = t(state.lang, 'versionLabel', { version: state.noticeVersion });
  els.closureCountPill.textContent = String(state.closedEdgeIds.size);
  els.noticeCountPill.textContent = String(state.notices.length);
}

function latestClosureAt(edgeId) {
  const notice = state.notices.find((item) => item.edgeId === edgeId && item.kind === 'closure');
  return notice?.at ?? INITIAL_NOTICE.at;
}

function renderClosures() {
  const ids = Array.from(state.closedEdgeIds).sort((a, b) => a.localeCompare(b));
  if (ids.length === 0) {
    els.closuresList.innerHTML = `<li class="empty-state">${escapeHtml(t(state.lang, 'closuresEmpty'))}</li>`;
    return;
  }

  els.closuresList.innerHTML = ids.map((edgeId) => {
    return `
      <li class="closure-item" data-edge-id="${escapeHtml(edgeId)}" data-testid="closure-item">
        <div class="item-title">${escapeHtml(edgeDisplayName(edgeId, state.lang))}</div>
        <div class="item-meta">
          ${escapeHtml(t(state.lang, 'noticeTime'))}: ${escapeHtml(formatTime(state.lang, latestClosureAt(edgeId)))}
          · <code>${escapeHtml(edgeId)}</code>
        </div>
      </li>`;
  }).join('');
}

function renderNotices() {
  if (state.notices.length === 0) {
    els.noticesList.innerHTML = `<li class="empty-state">${escapeHtml(t(state.lang, 'noticesEmpty'))}</li>`;
    return;
  }

  els.noticesList.innerHTML = state.notices.map((notice) => {
    const edgeName = edgeDisplayName(notice.edgeId, state.lang);
    const titleKey = notice.kind === 'closure' ? 'noticeClosureTitle' : 'noticeReopenTitle';
    const bodyKey = notice.kind === 'closure' ? 'noticeClosureBody' : 'noticeReopenBody';
    return `
      <li class="notice-item ${notice.kind}" data-notice-id="${escapeHtml(notice.id)}" data-testid="notice-item">
        <div class="item-title">${escapeHtml(t(state.lang, titleKey, { edge: edgeName }))}</div>
        <div class="item-meta">${escapeHtml(t(state.lang, bodyKey))}</div>
        <div class="item-meta">
          ${escapeHtml(formatTime(state.lang, notice.at))} · ${escapeHtml(t(state.lang, 'sourcePark'))}
          · ${escapeHtml(t(state.lang, 'versionLabel', { version: notice.version }))}
          · <code>${escapeHtml(notice.edgeId)}</code>
        </div>
      </li>`;
  }).join('');
}

function edgeKindLabel(kind) {
  return t(state.lang, `edgeKind${kind.charAt(0).toUpperCase()}${kind.slice(1)}`);
}

function routeStepsHtml(route) {
  const lang = state.lang;
  const rows = [`<li class="start"><div><div class="step-main">${escapeHtml(t(lang, 'stepStart', {
    name: nodeName(state.startId, lang)
  }))}</div></div></li>`];

  route.edges.forEach((edgeId, index) => {
    const edge = EDGE_BY_ID.get(edgeId);
    const toNodeId = route.nodes[index + 1];
    rows.push(`
      <li>
        <div>
          <div class="step-main">
            <span class="edge-badge ${escapeHtml(edge.kind)}">${escapeHtml(edgeKindLabel(edge.kind))}</span>
            ${escapeHtml(t(lang, 'stepMove', {
              edge: edgeDisplayName(edge, lang),
              to: nodeName(toNodeId, lang)
            }))}
          </div>
          <div class="step-sub">${escapeHtml(t(lang, 'meters', { m: edge.meters }))} · <code>${escapeHtml(edgeId)}</code></div>
        </div>
      </li>`);
  });

  rows.push(`<li class="end"><div><div class="step-main">${escapeHtml(t(lang, 'stepArrive', {
    name: destinationName(state.destinationId, lang)
  }))}</div></div></li>`);
  return `<ol class="steps" data-testid="route-steps">${rows.join('')}</ol>`;
}

function renderRoute() {
  const evaluation = state.evaluation;
  const lang = state.lang;
  els.routeRegion.classList.toggle('is-blocked', evaluation.status === 'unreachable');
  els.routeRegion.dataset.routeStatus = evaluation.status;
  els.routeRegion.dataset.destinationId = state.destinationId;

  if (evaluation.status === 'reachable' && evaluation.active) {
    const route = evaluation.active;
    els.routeRegion.dataset.routeId = route.id;
    els.routeRegion.innerHTML = `
      <div class="card-head" style="margin-bottom:0.55rem">
        <div>
          <p class="section-kicker">${escapeHtml(t(lang, 'routeTitle'))}</p>
          <h2 class="section-title" style="font-size:1.16rem">${escapeHtml(destinationName(state.destinationId, lang))}</h2>
        </div>
        <span class="pill ok" data-testid="route-status-pill">● ${escapeHtml(t(lang, 'statusReachable'))}</span>
      </div>
      <div class="route-id" data-testid="route-id"><strong>${escapeHtml(t(lang, 'routeIdentity'))}:</strong> ${escapeHtml(route.id)}</div>
      <dl class="route-meta">
        <div><dt>${escapeHtml(t(lang, 'routeCost'))}</dt><dd>${escapeHtml(t(lang, 'meters', { m: Math.round(route.cost) }))}</dd></div>
        <div><dt>${escapeHtml(t(lang, 'routeEdges'))}</dt><dd>${route.edges.length}</dd></div>
        <div><dt>${escapeHtml(t(lang, 'destinationLabel'))}</dt><dd>${escapeHtml(destinationName(state.destinationId, lang))}</dd></div>
      </dl>
      ${routeStepsHtml(route)}
      <p class="small muted" style="margin-bottom:0">${escapeHtml(t(lang, 'alternativeCount', { count: Math.max(0, route.rank ? evaluation.routes.length - 1 : 0) }))}</p>
    `;
    return;
  }

  els.routeRegion.dataset.routeId = '';
  const blocking = evaluation.blockingEdgeIds ?? [];
  els.routeRegion.innerHTML = `
    <div class="card-head" style="margin-bottom:0.55rem">
      <div>
        <p class="section-kicker">${escapeHtml(t(lang, 'routeTitle'))}</p>
        <h2 class="section-title" style="font-size:1.16rem">${escapeHtml(t(lang, 'noRouteTitle'))}</h2>
      </div>
      <span class="pill bad" data-testid="route-status-pill">■ ${escapeHtml(t(lang, 'statusUnreachable'))}</span>
    </div>
    <p>${escapeHtml(t(lang, 'noRouteBody', { destination: destinationName(state.destinationId, lang) }))}</p>
    <div class="blocked-reason" data-testid="blocking-cut">
      <strong>${escapeHtml(t(lang, 'blockingCut'))}</strong>
      <ul>${blocking.map((edgeId) => `<li><code>${escapeHtml(edgeId)}</code> — ${escapeHtml(edgeDisplayName(edgeId, lang))}</li>`).join('')}</ul>
    </div>
  `;
}

function buildRouteDocument() {
  const lang = state.lang;
  const now = new Date().toISOString();
  const evaluation = state.evaluation;
  const ok = evaluation.status === 'reachable' && Boolean(evaluation.active);
  const route = evaluation.active;
  const destination = destinationName(state.destinationId, lang);
  const start = nodeName(state.startId, lang);
  const closedNames = Array.from(state.closedEdgeIds).map((id) => edgeDisplayName(id, lang));
  const statusText = ok ? t(lang, 'statusReachable') : t(lang, 'statusUnreachable');

  const textLines = [
    t(lang, 'appTitle'),
    t(lang, 'printTitle'),
    `${t(lang, 'printDestination')}: ${destination}`,
    `${t(lang, 'printStart')}: ${start}`,
    `${t(lang, 'printStatus')}: ${statusText}`,
    `${t(lang, 'versionLabel', { version: state.noticeVersion })}`,
    `${t(lang, 'printIssued')}: ${formatTime(lang, now)}`
  ];

  if (route) textLines.push(`${t(lang, 'routeIdentity')}: ${route.id}`);
  textLines.push('');
  if (ok) {
    textLines.push(t(lang, 'routeStepsTitle'));
    textLines.push(`1. ${t(lang, 'stepStart', { name: start })}`);
    route.edges.forEach((edgeId, index) => {
      const edge = EDGE_BY_ID.get(edgeId);
      const to = route.nodes[index + 1];
      textLines.push(`${index + 2}. ${t(lang, 'stepMove', {
        edge: edgeDisplayName(edge, lang),
        to: nodeName(to, lang)
      })} (${t(lang, 'meters', { m: edge.meters })})`);
    });
    textLines.push(`${route.edges.length + 2}. ${t(lang, 'stepArrive', { name: destination })}`);
  } else {
    textLines.push(t(lang, 'noRouteTitle'));
    textLines.push(t(lang, 'noRouteBody', { destination }));
    textLines.push(`${t(lang, 'blockingCut')} ${(evaluation.blockingEdgeIds ?? []).join(', ')}`);
  }
  textLines.push('');
  textLines.push(`${t(lang, 'printClosedSegments')}: ${closedNames.length ? closedNames.join('；') : t(lang, 'printNoClosedSegments')}`);
  textLines.push(t(lang, 'printDisclaimer'));

  const stepsHtml = ok ? `
    <ol class="print-steps">
      <li>${escapeHtml(t(lang, 'stepStart', { name: start }))}</li>
      ${route.edges.map((edgeId, index) => {
        const edge = EDGE_BY_ID.get(edgeId);
        const to = route.nodes[index + 1];
        return `<li>${escapeHtml(t(lang, 'stepMove', {
          edge: edgeDisplayName(edge, lang),
          to: nodeName(to, lang)
        }))}（${escapeHtml(t(lang, 'meters', { m: edge.meters }))}）</li>`;
      }).join('')}
      <li>${escapeHtml(t(lang, 'stepArrive', { name: destination }))}</li>
    </ol>` : `<div class="print-blocked" data-testid="print-blocked">${escapeHtml(t(lang, 'noRouteTitle'))}<br>${escapeHtml(t(lang, 'noRouteBody', { destination }))}</div>`;

  const html = `
    <article class="print-doc" data-route-id="${escapeHtml(route?.id ?? '')}" data-document-ok="${ok ? 'true' : 'false'}">
      <header class="print-doc-header">
        <div>
          <h2 class="print-doc-title">${escapeHtml(t(lang, 'printTitle'))}</h2>
          <div class="small muted">${escapeHtml(t(lang, 'appTitle'))}</div>
        </div>
        <span class="pill ${ok ? 'ok' : 'bad'}">${escapeHtml(statusText)}</span>
      </header>
      <div class="print-doc-meta">
        <div><b>${escapeHtml(t(lang, 'printDestination'))}</b>${escapeHtml(destination)}</div>
        <div><b>${escapeHtml(t(lang, 'printStart'))}</b>${escapeHtml(start)}</div>
        <div><b>${escapeHtml(t(lang, 'printStatus'))}</b>${escapeHtml(statusText)}</div>
        <div><b>${escapeHtml(t(lang, 'versionLabel', { version: state.noticeVersion }))}</b></div>
        <div><b>${escapeHtml(t(lang, 'printIssued'))}</b>${escapeHtml(formatTime(lang, now))}</div>
        <div><b>${escapeHtml(t(lang, 'routeIdentity'))}</b><span style="font-family:monospace; font-size:.78rem">${escapeHtml(route?.id ?? '—')}</span></div>
      </div>
      ${stepsHtml}
      <div class="print-warning">
        <strong>${escapeHtml(t(lang, 'printClosedSegments'))}：</strong>
        ${closedNames.length ? escapeHtml(closedNames.join('；')) : escapeHtml(t(lang, 'printNoClosedSegments'))}
      </div>
      <footer class="print-footer">${escapeHtml(t(lang, 'printDisclaimer'))}</footer>
    </article>`;

  return { ok, html, text: textLines.join('\n'), routeId: route?.id ?? null, edgeIds: route?.edges ?? [] };
}

function renderPrintDocuments() {
  const document = buildRouteDocument();
  els.printPreview.innerHTML = document.html;
  els.printSheet.innerHTML = document.html;
  return document;
}

function auditRecord(record) {
  const overlap = record.edgeIds.filter((edgeId) => state.closedEdgeIds.has(edgeId));
  if (overlap.length === 0) {
    return { status: 'current', pillClass: 'ok', key: 'historyStatusCurrent' };
  }
  const current = evaluateRoute(state.startId, record.destinationId, state.closedEdgeIds, { limit: 1 });
  return current.status === 'reachable'
    ? { status: 'superseded', pillClass: 'warn', key: 'historyStatusSuperseded' }
    : { status: 'invalid', pillClass: 'bad', key: 'historyStatusInvalid' };
}

function renderHistory() {
  if (state.history.length === 0) {
    els.historyRegion.innerHTML = `<div class="empty-state" data-testid="history-empty">${escapeHtml(t(state.lang, 'historyEmpty'))}</div>`;
    return;
  }

  els.historyRegion.innerHTML = state.history.map((record) => {
    const audit = auditRecord(record);
    return `
      <article class="history-item" data-record-id="${escapeHtml(record.id)}" data-audit-status="${audit.status}" data-testid="history-record">
        <div class="history-top">
          <div style="min-width:0">
            <div class="item-title">${escapeHtml(t(state.lang, 'historyRecord', { id: record.seq, time: formatTime(state.lang, record.createdAt) }))}</div>
            <div class="item-meta">
              ${escapeHtml(t(state.lang, 'historyDestination'))}: ${escapeHtml(destinationName(record.destinationId, state.lang))}
              · ${escapeHtml(t(state.lang, 'historyVersion'))} v${record.version}
              · ${escapeHtml(record.lang === 'en' ? 'EN snapshot' : '中文快照')}
            </div>
            <div class="route-id" style="margin:0.35rem 0 0">${escapeHtml(record.routeId ?? '—')}</div>
          </div>
          <span class="pill ${audit.pillClass}" data-testid="history-status">${escapeHtml(t(state.lang, audit.key))}</span>
        </div>
        <details class="history-details">
          <summary>${escapeHtml(t(state.lang, 'historyCheck'))}</summary>
          <pre class="history-snapshot">${escapeHtml(record.text)}</pre>
          ${audit.status === 'current' ? '' : `<p class="small" style="margin-bottom:0">${escapeHtml(t(state.lang, 'historyCannotReprint'))}</p>`}
        </details>
      </article>`;
  }).join('');
}

function renderSession() {
  els.sessionStatus.textContent = state.exited ? t(state.lang, 'sessionExited') : t(state.lang, 'sessionActive');
  els.exitButton.textContent = state.exited ? t(state.lang, 'reenterGuide') : t(state.lang, 'exitGuide');
  els.body.dataset.session = state.exited ? 'ended' : 'active';
}

function mapSvgHtml(detail) {
  const lang = state.lang;
  const data = detail.data;
  const nodeById = new Map(data.nodes.map((node) => [node.id, node]));
  const route = state.route;

  const edgeLines = data.edges.map((edge) => {
    const a = nodeById.get(edge.a);
    const b = nodeById.get(edge.b);
    if (!a || !b) return '';
    const closed = state.closedEdgeIds.has(edge.id);
    const active = route?.edges.includes(edge.id);
    const className = closed ? 'closed' : active ? 'route-active' : 'open';
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const label = closed ? t(lang, 'mapLegendClosed') : active ? t(lang, 'mapLegendRoute') : '';
    return `
      <line class="map-edge ${className}" data-edge-id="${escapeHtml(edge.id)}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}">
        <title>${escapeHtml(edgeDisplayName(edge.id, lang))}</title>
      </line>
      ${label ? `<text class="map-edge-label ${className}" x="${midX}" y="${midY - 12}">${escapeHtml(label)}</text>` : ''}
    `;
  }).join('');

  const nodes = data.nodes.map((node) => {
    const classes = ['map-node'];
    if (node.id === state.startId) classes.push('start');
    if (node.id === state.destinationId) classes.push('destination');
    const label = lang === 'en' ? node.labels.en : node.labels['zh-CN'];
    const labelY = node.zone === 'd' ? node.y - 16 : node.zone === 'e' ? node.y + 30 : node.y + 6;
    const anchor = node.zone === 'a' ? 'end' : node.zone === 'c' ? 'start' : 'middle';
    const dx = node.zone === 'a' ? -14 : node.zone === 'c' ? 14 : 0;
    return `
      <g>
        <circle class="${classes.join(' ')}" cx="${node.x}" cy="${node.y}" r="13"></circle>
        <text class="map-label" x="${node.x + dx}" y="${labelY}" text-anchor="${anchor}">${escapeHtml(label)}</text>
      </g>`;
  }).join('');

  const verticalLinks = data.verticalLinks.map((link) => {
    const closed = state.closedEdgeIds.has(link.id);
    const active = Boolean(route?.edges.includes(link.id));
    const className = closed ? 'closed' : active ? 'route' : 'open';
    const stateLabel = closed
      ? t(lang, 'mapLegendClosed')
      : active
        ? t(lang, 'mapLegendRoute')
        : t(lang, 'mapLegendOpen');
    return `
      <div class="link-chip ${className}" data-edge-id="${escapeHtml(link.id)}">
        <span>${escapeHtml(edgeDisplayName(link.id, lang))}</span>
        <span class="link-state">${escapeHtml(stateLabel)}</span>
      </div>`;
  }).join('');

  let note = '';
  if (state.evaluation.status === 'unreachable') {
    note = `<div class="consistency-note stale">${escapeHtml(t(lang, 'detailNoRouteOnFloor'))}</div>`;
  } else if (detail.advancedWhileLoading) {
    note = `<div class="consistency-note" data-testid="detail-latest-note">${escapeHtml(t(lang, 'detailAppliedLatest'))}</div>`;
  } else if (route && (route.edges.some((id) => EDGE_BY_ID.get(id)?.floor === data.floor) ||
      data.verticalLinks.some((link) => route.edges.includes(link.id)))) {
    note = `<div class="consistency-note">${escapeHtml(t(lang, 'detailRouteOnFloor'))}</div>`;
  }

  return `
    <div class="map-wrap">
      <svg class="floor-map" viewBox="0 0 720 460" role="img" aria-label="${escapeHtml(t(lang, 'mapTitle', { floor: data.floor }))}" data-testid="floor-map">
        <text class="map-title" x="360" y="30" text-anchor="middle">${escapeHtml(t(lang, 'mapTitle', { floor: data.floor }))}</text>
        ${edgeLines}
        ${nodes}
      </svg>
    </div>
    <div class="map-legend" aria-label="Map legend">
      <span class="legend-item"><span class="legend-line open"></span>${escapeHtml(t(lang, 'mapLegendOpen'))}</span>
      <span class="legend-item"><span class="legend-line closed"></span>${escapeHtml(t(lang, 'mapLegendClosed'))}</span>
      <span class="legend-item"><span class="legend-line route"></span>${escapeHtml(t(lang, 'mapLegendRoute'))}</span>
    </div>
    <h3 class="small" style="margin:0.9rem 0 0.4rem; font-size:0.95rem">${escapeHtml(t(lang, 'verticalLinksTitle'))}</h3>
    <div class="link-grid" data-testid="vertical-link-grid">${verticalLinks}</div>
    ${note}
  `;
}

function renderDetail() {
  renderFloorTabs();
  const detail = state.detail;

  if (!detail) {
    els.closeDetail.hidden = true;
    els.floorDetail.innerHTML = `
      <div class="detail-placeholder" data-testid="detail-placeholder">
        <div>
          <h3 style="margin-bottom:.35rem">${escapeHtml(t(state.lang, 'detailPlaceholderTitle'))}</h3>
          <p class="muted" style="margin:0">${escapeHtml(t(state.lang, 'detailPlaceholderBody'))}</p>
        </div>
      </div>`;
    return;
  }

  els.closeDetail.hidden = false;

  if (detail.status === 'loading') {
    els.floorDetail.innerHTML = `
      <div class="detail-loading" data-testid="detail-loading">
        <div>
          <div class="spinner" aria-hidden="true"></div>
          <div>${escapeHtml(t(state.lang, 'detailLoading', { floor: detail.floor }))}</div>
        </div>
      </div>`;
    return;
  }

  if (detail.status === 'error') {
    els.floorDetail.innerHTML = `
      <div class="detail-error" data-testid="detail-error">
        <div>
          <p>${escapeHtml(t(state.lang, 'detailError', { floor: detail.floor, error: detail.error || 'unknown' }))}</p>
          <button type="button" class="secondary" id="detail-retry" data-testid="detail-retry">${escapeHtml(t(state.lang, 'detailRetry'))}</button>
        </div>
      </div>`;
    $('detail-retry')?.addEventListener('click', () => openFloor(detail.floor));
    return;
  }

  els.floorDetail.innerHTML = `
    <div data-testid="detail-ready" data-floor="${detail.floor}">
      ${mapSvgHtml(detail)}
    </div>`;
}

function renderAll() {
  renderSummary();
  renderClosures();
  renderNotices();
  renderRoute();
  renderPrintDocuments();
  renderHistory();
  renderDetail();
  renderSession();
}

async function setLanguage(lang) {
  if (lang !== 'zh-CN' && lang !== 'en') return false;
  if (state.lang === lang) return true;
  state.lang = lang;
  applyDocumentPreferences();
  applyStaticI18n();
  renderDestinationOptions();
  renderAll();
  savePersistent();
  toast(t(state.lang, 'toastLanguage', { lang: LANGS.find((item) => item.id === lang)?.label ?? lang }));
  return true;
}

function setFontScale(scale) {
  const next = Number(scale) === 2 ? 2 : 1;
  if (state.fontScale === next) return next;
  state.fontScale = next;
  applyDocumentPreferences();
  updateControlLabels();
  renderDetail();
  savePersistent();
  toast(t(state.lang, 'toastFont', { scale: `${next * 100}%` }));
  return next;
}

function setDestination(destinationId) {
  if (!DESTINATION_BY_ID.has(destinationId)) return false;
  state.destinationId = destinationId;
  els.destinationSelect.value = destinationId;
  recomputeRoute();
  renderRoute();
  renderPrintDocuments();
  renderHistory();
  renderDetail();
  savePersistent();
  return true;
}

function receiveNotice(input = {}) {
  const kind = input.kind === 'reopen' ? 'reopen' : 'closure';
  const edgeId = input.edgeId;
  if (!EDGE_BY_ID.has(edgeId)) throw new Error(`Unknown edge: ${edgeId}`);

  const id = input.id ?? `notice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (state.notices.some((notice) => notice.id === id)) {
    return state.notices.find((notice) => notice.id === id);
  }

  const version = Number.isInteger(input.version) && input.version > state.noticeVersion
    ? input.version
    : state.noticeVersion + 1;
  const notice = {
    id,
    version,
    kind,
    edgeId,
    at: input.at ?? new Date().toISOString(),
    source: input.source ?? 'park-operations'
  };

  if (kind === 'closure') state.closedEdgeIds.add(edgeId);
  else state.closedEdgeIds.delete(edgeId);

  state.notices.unshift(notice);
  state.noticeVersion = Math.max(state.noticeVersion, version);
  recomputeRoute();
  renderAll();

  const titleKey = kind === 'closure' ? 'noticeClosureTitle' : 'noticeReopenTitle';
  toast(t(state.lang, titleKey, { edge: edgeDisplayName(edgeId, state.lang) }), kind === 'closure' ? 'error' : 'info', 3600);
  return notice;
}

async function openFloor(floor, options = {}) {
  const floorNumber = Number(floor);
  if (!Number.isInteger(floorNumber) || floorNumber < 1 || floorNumber > FLOOR_COUNT) {
    throw new Error(`Invalid floor: ${floor}`);
  }

  state.detailController?.abort();
  const controller = new AbortController();
  state.detailController = controller;
  const seq = (state.detailSeq += 1);
  const startedVersion = state.noticeVersion;
  state.activeFloor = floorNumber;
  state.detail = {
    status: 'loading',
    floor: floorNumber,
    seq,
    data: null,
    error: null,
    startedAt: Date.now(),
    startedVersion
  };
  renderDetail();

  try {
    const data = await fetchFloorDetail(floorNumber, {
      delay: options.delay ?? state.detailDelay ?? 0,
      fail: Boolean(options.fail),
      signal: controller.signal
    });

    if (seq !== state.detailSeq || controller.signal.aborted) return null;
    state.detail = {
      status: 'ready',
      floor: floorNumber,
      seq,
      data,
      error: null,
      startedVersion,
      arrivedAt: Date.now(),
      advancedWhileLoading: state.noticeVersion > startedVersion
    };
    renderDetail();
    return data;
  } catch (error) {
    if (seq !== state.detailSeq || controller.signal.aborted || error?.name === 'AbortError') return null;
    state.detail = {
      status: 'error',
      floor: floorNumber,
      seq,
      data: null,
      error: error?.message ?? String(error),
      startedVersion
    };
    renderDetail();
    return null;
  }
}

function closeDetail() {
  state.detailSeq += 1;
  state.detailController?.abort();
  state.detailController = null;
  state.activeFloor = null;
  state.detail = null;
  renderDetail();
}

function addPrintRecord(document) {
  state.printCounter += 1;
  const record = {
    id: `PRINT-${new Date().toString(36).slice(-4).toUpperCase()}-${state.printCounter}`,
    seq: state.printCounter,
    createdAt: new Date().toISOString(),
    lang: state.lang,
    destinationId: state.destinationId,
    routeId: document.routeId,
    edgeIds: [...document.edgeIds],
    version: state.noticeVersion,
    text: document.text
  };
  state.history.unshift(record);
  savePersistent();
  renderHistory();
  return record;
}

async function copyCurrentRoute() {
  const document = renderPrintDocuments();
  if (!document.ok) {
    toast(t(state.lang, 'copyBlocked'), 'error', 3600);
    return false;
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(document.text);
    } else {
      throw new Error('Clipboard API unavailable');
    }
    toast(t(state.lang, 'copySuccess'));
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = document.text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      const copied = document.execCommand('copy');
      if (copied) toast(t(state.lang, 'copyFallback'), 'info');
      else toast(t(state.lang, 'copyFailed'), 'error');
    } catch {
      toast(t(state.lang, 'copyFailed'), 'error');
    }
    textarea.remove();
    return false;
  }
}

function printCurrentRoute() {
  const document = renderPrintDocuments();
  if (!document.ok) {
    toast(t(state.lang, 'printBlocked'), 'error', 3600);
    return null;
  }
  const record = addPrintRecord(document);
  toast(t(state.lang, 'printRecorded'), 'info', 3200);
  try {
    window.print();
  } catch {
    // The print sheet and archive record remain available if the browser blocks printing.
  }
  return record;
}

function clearHistory() {
  state.history = [];
  state.printCounter = 0;
  savePersistent();
  renderHistory();
  toast(t(state.lang, 'historyCleared'), 'info');
}

function resetRehearsal({ notify = true } = {}) {
  state.detailSeq += 1;
  state.detailController?.abort();
  state.detailController = null;
  state.closedEdgeIds = new Set(INITIAL_CLOSED_EDGE_IDS);
  state.notices = [{ ...INITIAL_NOTICE }];
  state.noticeVersion = 1;
  state.destinationId = DEFAULT_DESTINATION_ID;
  state.activeFloor = null;
  state.detail = null;
  state.detailDelay = 0;
  state.exited = false;
  state.scenarioRunning = false;
  recomputeRoute();
  applyDocumentPreferences();
  renderDestinationOptions();
  renderAll();
  savePersistent();
  if (notify) toast(t(state.lang, 'resetDone'), 'info');
  return true;
}

async function runClosureScenario() {
  if (state.scenarioRunning) return null;
  state.scenarioRunning = true;
  resetRehearsal({ notify: false });
  await wait(120);
  const notice = receiveNotice({ kind: 'closure', edgeId: 'ramp-west-1' });
  state.scenarioRunning = false;
  toast(t(state.lang, 'scenarioClosureDone'), 'info', 4200);
  return { notice, evaluation: state.evaluation };
}

async function runNoRouteScenario() {
  if (state.scenarioRunning) return null;
  state.scenarioRunning = true;
  resetRehearsal({ notify: false });
  receiveNotice({ kind: 'closure', edgeId: 'ramp-west-1' });
  await wait(180);
  const notice = receiveNotice({ kind: 'closure', edgeId: 'lift-east-1' });
  state.scenarioRunning = false;
  toast(t(state.lang, 'scenarioNoRouteDone'), 'error', 4200);
  return { notice, evaluation: state.evaluation };
}

async function runRaceScenario() {
  if (state.scenarioRunning) return null;
  state.scenarioRunning = true;
  resetRehearsal({ notify: false });
  state.detailDelay = 1400;

  const detailPromise = openFloor(2);
  await wait(260);
  await setLanguage(state.lang === 'zh-CN' ? 'en' : 'zh-CN');
  await wait(260);
  setDestination('f3-b');
  await wait(260);
  const notice = receiveNotice({ kind: 'closure', edgeId: 'ramp-west-1' });
  const detail = await detailPromise;
  await wait(80);

  state.scenarioRunning = false;
  toast(t(state.lang, 'scenarioRaceDone'), 'info', 5000);
  return { notice, detail, route: state.route, evaluation: state.evaluation, detailState: state.detail };
}

function endSession() {
  state.exited = true;
  applyDocumentPreferences();
  renderSession();
  els.exitDialog.close();
  toast(t(state.lang, 'sessionExited'), 'info');
}

function reenterSession() {
  state.exited = false;
  applyDocumentPreferences();
  renderSession();
}

function wireEvents() {
  els.destinationSelect.addEventListener('change', (event) => {
    setDestination(event.target.value);
  });
  els.languageToggle.addEventListener('click', () => {
    setLanguage(state.lang === 'zh-CN' ? 'en' : 'zh-CN');
  });
  els.fontToggle.addEventListener('click', () => {
    setFontScale(state.fontScale === 1 ? 2 : 1);
  });
  els.printButton.addEventListener('click', printCurrentRoute);
  els.copyButton.addEventListener('click', () => { void copyCurrentRoute(); });
  els.exitButton.addEventListener('click', () => {
    if (state.exited) reenterSession();
    else els.exitDialog.showModal();
  });
  els.exitCancel.addEventListener('click', () => els.exitDialog.close());
  els.exitConfirm.addEventListener('click', endSession);
  els.clearHistory.addEventListener('click', clearHistory);
  els.closeDetail.addEventListener('click', closeDetail);

  els.floorTabs.addEventListener('click', (event) => {
    const button = event.target.closest('[data-floor]');
    if (!button) return;
    void openFloor(Number(button.dataset.floor));
  });

  els.simRace.addEventListener('click', () => { void runRaceScenario(); });
  els.simClosure.addEventListener('click', () => { void runClosureScenario(); });
  els.simNoRoute.addEventListener('click', () => { void runNoRouteScenario(); });
  els.resetRehearsal.addEventListener('click', () => resetRehearsal());

  window.addEventListener('beforeprint', () => {
    try { renderPrintDocuments(); } catch { /* print still uses last rendered sheet */ }
  });
}

recomputeRoute();
applyDocumentPreferences();
renderDestinationOptions();
applyStaticI18n();
wireEvents();
renderAll();

// Test/rehearsal hooks used by scripts/verify-e2e.mjs and scripts/benchmark.mjs.
const guideApi = {
  version: '1.0.0',
  state,
  t: (key, params) => t(state.lang, key, params),
  setLanguage,
  setFontScale,
  setDestination,
  receiveNotice,
  openFloor,
  closeDetail,
  copyCurrentRoute,
  printCurrentRoute,
  clearHistory,
  resetRehearsal,
  runClosureScenario,
  runNoRouteScenario,
  runRaceScenario,
  setDetailDelay: (ms) => { state.detailDelay = Math.max(0, Number(ms) || 0); return state.detailDelay; },
  getRouteDocument: buildRouteDocument,
  render: renderAll
};

window.CampusGuide = guideApi;
window.guide = guideApi;

// Useful for deterministic browser measurements.
window.__PARK_GUIDE__ = guideApi;
