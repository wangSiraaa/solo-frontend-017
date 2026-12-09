#!/usr/bin/env node
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const __filename = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(__filename), '..');
const reportsDir = path.join(root, 'reports');
fs.mkdirSync(reportsDir, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function configureLocalBrowserRuntime() {
  const runtime = path.join(root, '.browser-runtime');
  const archDir = process.arch === 'arm64' ? 'aarch64-linux-gnu' : 'x86_64-linux-gnu';
  const libDirs = [
    path.join(runtime, 'lib', archDir),
    path.join(runtime, 'usr', 'lib', archDir)
  ].filter((dir) => fs.existsSync(dir));
  if (libDirs.length > 0) {
    process.env.LD_LIBRARY_PATH = [...libDirs, process.env.LD_LIBRARY_PATH ?? ''].filter(Boolean).join(path.delimiter);
  }
  const fontConfig = path.join(runtime, 'fontconfig', 'fonts.conf');
  if (fs.existsSync(fontConfig)) process.env.FONTCONFIG_FILE = fontConfig;
}
configureLocalBrowserRuntime();

async function startServer() {
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root,
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let port = 0;
  child.stdout.on('data', (chunk) => {
    const match = chunk.toString().match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
    if (match) port = Number(match[1]);
  });
  child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && port === 0) {
    if (child.exitCode !== null) throw new Error(`Server exited early: ${child.exitCode}`);
    await sleep(50);
  }
  if (!port) throw new Error('Server port not discovered');
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) break;
    } catch { await sleep(100); }
  }
  return { child, baseUrl };
}

async function stopServer(server) {
  server.child.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => server.child.on('exit', resolve)), sleep(1000)]);
}

async function main() {
  const checks = [];
  const check = (name, condition, details = {}) => {
    checks.push({ name, pass: Boolean(condition), details });
    assert.ok(condition, `${name} failed: ${JSON.stringify(details)}`);
  };

  const server = await startServer();
  let browser;
  const result = { generatedAt: new Date().toISOString(), checks, ok: false };

  try {
    const launchOptions = {
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--js-flags=--expose-gc']
    };
    if (fs.existsSync(chromium.executablePath())) launchOptions.executablePath = chromium.executablePath();
    browser = await chromium.launch(launchOptions);
    const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, locale: 'zh-CN' });
    const page = await context.newPage();

    const detailRequests = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/floors/') && request.url().includes('/detail')) {
        detailRequests.push(request.url());
      }
    });

    await page.goto(server.baseUrl + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.guide?.state), { timeout: 10000 });
    await page.waitForLoadState('networkidle').catch(() => {});

    await page.evaluate(() => {
      window.__printCalls = 0;
      window.__copyCalls = 0;
      window.print = () => { window.__printCalls += 1; };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText = async () => { window.__copyCalls += 1; };
      }
    });

    const health = await (await fetch(`${server.baseUrl}/api/health`)).json();
    check('sample API reports 12 floors and 80 connections', health.floors === 12 && health.connections === 80, health);
    check('DOM chips show 12 floors and 80 connections',
      await page.textContent('#floor-count-chip') === '12' && await page.textContent('#connection-count-chip') === '80');

    const initial = await page.evaluate(() => ({
      destinationId: window.guide.state.destinationId,
      routeId: window.guide.state.route?.id,
      status: window.guide.state.evaluation.status,
      detail: window.guide.state.detail,
      activeFloor: window.guide.state.activeFloor,
      selectedValue: document.querySelector('#destination-select').value
    }));
    check('initial visitor destination is F2 and selection identity is stable', initial.destinationId === 'f2-b' && initial.selectedValue === 'f2-b', initial);
    check('initial route uses the open west ramp and avoids closed central lift',
      initial.routeId === 'route:f1-a>f2-b:ramp-west-1|corr-2-a-b', initial.routeId);
    check('floor detail is not loaded before explicit opening',
      initial.detail === null && initial.activeFloor === null && detailRequests.length === 0,
      { initialDetail: initial.detail, detailRequests });
    check('entrance shows current closure', await page.locator('[data-testid="closure-item"]').count() === 1);
    check('print preview initially contains the ramp route identity',
      await page.locator('[data-testid="print-preview"] article').getAttribute('data-route-id') === initial.routeId);

    // Delayed old detail: change language and destination while the request is in flight,
    // then receive the ramp closure notice before the slow response is applied.
    await page.evaluate(() => window.guide.setDetailDelay(1200));
    const slowDetail = page.evaluate(async () => {
      await window.guide.openFloor(2);
      return window.guide.state.detail?.status;
    });
    await page.waitForSelector('[data-testid="detail-loading"]', { timeout: 5000 });
    await sleep(250);

    const afterLanguage = await page.evaluate(async () => {
      await window.guide.setLanguage('en');
      return {
        lang: window.guide.state.lang,
        routeId: window.guide.state.route.id,
        optionText: document.querySelector('#destination-select').selectedOptions[0].textContent
      };
    });
    check('language switch preserves route identity', afterLanguage.lang === 'en' && afterLanguage.routeId === initial.routeId, afterLanguage);
    check('language switch localizes destination option', /Exhibition Hall A/.test(afterLanguage.optionText), afterLanguage.optionText);
    check('language switch localizes summary units',
      (await page.locator('.summary-strip').textContent()).includes('floors') &&
      (await page.locator('.summary-strip').textContent()).includes('passable connections'));

    await page.evaluate(() => window.guide.setDestination('f3-b'));
    const beforeNotice = await page.evaluate(() => ({
      destinationId: window.guide.state.destinationId,
      routeId: window.guide.state.route.id,
      edges: window.guide.state.route.edges
    }));
    check('destination change keeps a reachable F3 preferred route',
      beforeNotice.destinationId === 'f3-b' &&
      beforeNotice.routeId === 'route:f1-a>f3-b:ramp-west-1|corr-2-a-b|lift-central-2' &&
      beforeNotice.edges.join('|') === 'ramp-west-1|corr-2-a-b|lift-central-2',
      beforeNotice);

    await page.evaluate(() => window.guide.receiveNotice({ kind: 'closure', edgeId: 'ramp-west-1' }));
    const afterClosure = await page.waitForFunction(() => {
      const route = window.guide.state.route;
      return window.guide.state.evaluation.status === 'reachable' &&
        !route.edges.includes('ramp-west-1') &&
        route.edges.includes('lift-east-1');
    }, null, { timeout: 5000 }).then(() => page.evaluate(() => ({
      destinationId: window.guide.state.destinationId,
      routeId: window.guide.state.route.id,
      edges: window.guide.state.route.edges
    })));
    check('ramp closure switches to next route without clearing destination',
      afterClosure.destinationId === 'f3-b' && afterClosure.routeId !== beforeNotice.routeId, afterClosure);

    await slowDetail;
    await page.waitForSelector('[data-testid="detail-ready"][data-floor="2"]', { timeout: 10000 });
    await sleep(100);

    const consistent = await page.evaluate(() => {
      const routeRegion = document.querySelector('[data-testid="route-region"]');
      const previewArticle = document.querySelector('[data-testid="print-preview"] article');
      const sheetArticle = document.querySelector('[data-testid="print-sheet"] article');
      return {
        destinationId: window.guide.state.destinationId,
        currentRouteId: window.guide.state.route.id,
        regionRouteId: routeRegion.dataset.routeId,
        previewRouteId: previewArticle?.dataset.routeId,
        sheetRouteId: sheetArticle?.dataset.routeId,
        detailStatus: window.guide.state.detail.status,
        advancedNote: Boolean(document.querySelector('[data-testid="detail-latest-note"]')),
        rampLinkClosed: document.querySelector('[data-edge-id="ramp-west-1"].link-chip')?.classList.contains('closed') === true,
        activeLinkChips: [...document.querySelectorAll('.link-chip.route')].map((el) => el.dataset.edgeId),
        routeRegionText: routeRegion.textContent
      };
    });
    check('list, on-screen print preview and hidden print sheet share latest route identity',
      consistent.regionRouteId === consistent.currentRouteId &&
      consistent.previewRouteId === consistent.currentRouteId &&
      consistent.sheetRouteId === consistent.currentRouteId, consistent);
    check('late detail is aligned to latest closure and does not resurrect ramp',
      consistent.detailStatus === 'ready' &&
      consistent.advancedNote &&
      consistent.rampLinkClosed &&
      !consistent.routeRegionText.includes('ramp-west-1|corr') &&
      consistent.activeLinkChips.includes('lift-east-1'), consistent);
    await page.screenshot({ path: path.join(reportsDir, 'e2e-race-latest-consistency.png'), fullPage: false });

    // A valid printable record is generated before the next closure.
    await page.click('[data-testid="print-route"]');
    await page.waitForSelector('[data-testid="history-record"]', { timeout: 5000 });
    const printed = await page.evaluate(() => ({
      printCalls: window.__printCalls,
      copyCalls: window.__copyCalls,
      historyCount: window.guide.state.history.length,
      record: window.guide.state.history[0] && {
        id: window.guide.state.history[0].id,
        edgeIds: window.guide.state.history[0].edgeIds,
        routeId: window.guide.state.history[0].routeId,
        text: window.guide.state.history[0].text
      },
      previewOk: document.querySelector('[data-testid="print-preview"] article')?.dataset.documentOk
    }));
    check('printing a valid route creates one immutable archive record and invokes print',
      printed.printCalls === 1 && printed.historyCount === 1 && printed.previewOk === 'true' &&
      printed.record.routeId === consistent.currentRouteId &&
      printed.record.edgeIds.join('|') === consistent.currentRouteId.split(':')[2].replaceAll('|', '|'),
      printed,
      );
    check('printed snapshot does not contain the already closed ramp edge',
      !printed.record.text.includes('ramp-west-1'));

    // Close the remaining F1-F2 crossing: no route for the unchanged F3 selection.
    await page.evaluate(() => window.guide.receiveNotice({ kind: 'closure', edgeId: 'lift-east-1' }));
    await page.waitForFunction(() => window.guide.state.evaluation.status === 'unreachable', null, { timeout: 5000 });
    const blocked = await page.evaluate(() => ({
      destinationId: window.guide.state.destinationId,
      blocking: window.guide.state.evaluation.blockingEdgeIds,
      previewOk: document.querySelector('[data-testid="print-preview"] article')?.dataset.documentOk,
      printBlockedVisible: Boolean(document.querySelector('[data-testid="print-blocked"]')),
      routeStatusPill: document.querySelector('[data-testid="route-status-pill"]')?.textContent
    }));
    check('total cut explains no route and preserves destination',
      blocked.destinationId === 'f3-b' &&
      blocked.blocking.sort().join(',') === 'lift-central-1,lift-east-1,ramp-west-1' &&
      blocked.previewOk === 'false' && blocked.printBlockedVisible, blocked);

    await page.click('[data-testid="print-route"]');
    await sleep(150);
    await page.click('[data-testid="copy-route"]');
    await sleep(150);
    const blockedActions = await page.evaluate(() => ({
      printCalls: window.__printCalls,
      copyCalls: window.__copyCalls,
      historyCount: window.guide.state.history.length,
      toastText: document.querySelector('[data-testid="toast-host"]')?.textContent || ''
    }));
    check('invalid route cannot be printed or copied again and no new archive is added',
      blockedActions.printCalls === 1 &&
      blockedActions.copyCalls === 0 &&
      blockedActions.historyCount === 1 &&
      /blocked/i.test(blockedActions.toastText), blockedActions);

    await page.waitForSelector('[data-testid="history-record"][data-audit-status="invalid"]', { timeout: 5000 });
    const archiveAudit = await page.evaluate(() => {
      const item = document.querySelector('[data-testid="history-record"]');
      return {
        audit: item?.dataset.auditStatus,
        snapshot: item?.querySelector('.history-snapshot')?.textContent ?? '',
        cannotReprint: item?.textContent.includes('cannot be copied or printed again')
      };
    });
    check('earlier paper record remains as historical evidence and is marked invalid',
      archiveAudit.audit === 'invalid' &&
      archiveAudit.snapshot.includes('lift-east-1') &&
      archiveAudit.cannotReprint, archiveAudit);
    await page.screenshot({ path: path.join(reportsDir, 'e2e-no-route-and-archive.png'), fullPage: false });

    // A failed detail response can be retried; after reset, reopening shows the route valid then.
    await page.evaluate(() => window.guide.openFloor(7, { fail: true }));
    await page.waitForSelector('[data-testid="detail-error"]', { timeout: 5000 });
    check('injected detail failure shows retry UI', await page.locator('[data-testid="detail-retry"]').count() === 1);
    await page.click('[data-testid="detail-retry"]');
    await page.waitForSelector('[data-testid="detail-ready"][data-floor="7"]', { timeout: 10000 });
    check('retry opens the floor detail after failure',
      await page.locator('[data-testid="detail-ready"][data-floor="7"]').count() === 1);

    await page.evaluate(() => window.guide.resetRehearsal());
    await page.waitForFunction(() => window.guide.state.destinationId === 'f2-b' &&
      window.guide.state.evaluation.status === 'reachable', null, { timeout: 5000 });
    await page.evaluate(() => window.guide.openFloor(2));
    await page.waitForSelector('[data-testid="floor-map"]', { timeout: 10000 });
    const reopened = await page.evaluate(() => ({
      routeId: window.guide.state.route.id,
      detailStatus: window.guide.state.detail.status,
      activeCorridorClass: document.querySelector('line[data-edge-id="corr-2-a-b"]')?.getAttribute('class') ?? '',
      rampChipClass: document.querySelector('[data-edge-id="ramp-west-1"].link-chip')?.className ?? '',
      centralClosedChipClass: document.querySelector('[data-edge-id="lift-central-1"].link-chip')?.className ?? '',
      historyCount: window.guide.state.history.length
    }));
    check('reopened detail after failure shows the currently valid initial route and closure',
      reopened.routeId === initial.routeId &&
      reopened.detailStatus === 'ready' &&
      reopened.activeCorridorClass.includes('route-active') &&
      reopened.rampChipClass.includes('route') &&
      reopened.centralClosedChipClass.includes('closed') &&
      reopened.historyCount === 1, reopened);

    // Actual user controls for language and 200% text remain operable.
    await page.click('[data-testid="language-toggle"]');
    await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
    await page.click('[data-testid="font-toggle"]');
    await page.waitForFunction(() => document.documentElement.dataset.fontScale === '2');
    const enlarged = await page.evaluate(() => {
      const select = document.querySelector('#destination-select').getBoundingClientRect();
      const exit = document.querySelector('#exit-button').getBoundingClientRect();
      return {
        htmlFontSize: getComputedStyle(document.documentElement).fontSize,
        selectWidth: select.width,
        exitWidth: exit.width,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 2
      };
    });
    check('200% font toggle applies and controls have non-zero size without horizontal page overflow',
      Number.parseFloat(enlarged.htmlFontSize) >= 31 &&
      enlarged.selectWidth > 100 && enlarged.exitWidth > 40 &&
      !enlarged.horizontalOverflow, enlarged);
    await page.screenshot({ path: path.join(reportsDir, 'e2e-zh-200pct.png'), fullPage: false });

    result.ok = true;
    result.checks = checks;
    fs.writeFileSync(path.join(reportsDir, 'e2e-results.json'), JSON.stringify(result, null, 2), 'utf8');
    console.log(`E2E checks passed: ${checks.length}`);
    for (const item of checks) console.log(`  ✓ ${item.name}`);
  } catch (error) {
    result.ok = false;
    result.error = error.stack || error.message;
    result.checks = checks;
    fs.writeFileSync(path.join(reportsDir, 'e2e-results.json'), JSON.stringify(result, null, 2), 'utf8');
    console.error('E2E verification failed:', error.message);
    if (error.stack) console.error(error.stack);
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
    await stopServer(server);
  }
}

main();
