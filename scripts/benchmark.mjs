#!/usr/bin/env node
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(__filename), '..');
const reportsDir = path.join(root, 'reports');
fs.mkdirSync(reportsDir, { recursive: true });

const VIEWPORT = { width: 768, height: 1024 };
const BUDGET_BYTES = 220 * 1024;
const LAYOUT_LIMIT_PX = 12;
const DWELL_MS = 3000;
const ROTATIONS = 10;
const DETAIL_REPEATS = 10;

function configureLocalBrowserRuntime() {
  const runtime = path.join(root, '.browser-runtime');
  const archDir = process.arch === 'arm64' ? 'aarch64-linux-gnu' : 'x86_64-linux-gnu';
  const libDirs = [
    path.join(runtime, 'lib', archDir),
    path.join(runtime, 'usr', 'lib', archDir)
  ].filter((dir) => fs.existsSync(dir));

  if (libDirs.length > 0) {
    process.env.LD_LIBRARY_PATH = [
      ...libDirs,
      process.env.LD_LIBRARY_PATH ?? ''
    ].filter(Boolean).join(path.delimiter);
  }

  const fontConfig = path.join(runtime, 'fontconfig', 'fonts.conf');
  if (fs.existsSync(fontConfig)) {
    process.env.FONTCONFIG_FILE = fontConfig;
  }
}

configureLocalBrowserRuntime();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer() {
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root,
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let port = 0;
  child.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    const match = text.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
    if (match) port = Number(match[1]);
  });
  child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && port === 0) {
    if (child.exitCode !== null) throw new Error(`Server exited early with code ${child.exitCode}`);
    await sleep(50);
  }
  if (!port) throw new Error('Timed out waiting for test server port');

  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) break;
    } catch {
      await sleep(100);
    }
  }

  return { child, baseUrl };
}

async function stopServer(server) {
  server.child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => server.child.on('exit', resolve)),
    sleep(1000)
  ]);
}

async function rects(page) {
  return page.evaluate(() => {
    const read = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        x: Number(rect.x.toFixed(3)),
        y: Number(rect.y.toFixed(3)),
        width: Number(rect.width.toFixed(3)),
        height: Number(rect.height.toFixed(3)),
        top: Number(rect.top.toFixed(3)),
        left: Number(rect.left.toFixed(3))
      };
    };
    return {
      destinationSelect: read('#destination-select'),
      exitButton: read('#exit-button'),
      scrollY: window.scrollY,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      documentScrollWidth: document.documentElement.scrollWidth
    };
  });
}

function movement(before, after, key) {
  const a = before[key];
  const b = after[key];
  if (!a || !b) return null;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return {
    dx: Number(dx.toFixed(3)),
    dy: Number(dy.toFixed(3)),
    maxAxisPx: Number(Math.max(Math.abs(dx), Math.abs(dy)).toFixed(3)),
    distancePx: Number(Math.hypot(dx, dy).toFixed(3)),
    within12CssPx: Math.abs(dx) <= LAYOUT_LIMIT_PX && Math.abs(dy) <= LAYOUT_LIMIT_PX
  };
}

async function readMemory(page, cdp) {
  await cdp.send('HeapProfiler.enable').catch(() => {});
  await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
  await sleep(120);
  await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
  await sleep(120);
  return page.evaluate(() => {
    const memory = performance.memory
      ? {
        usedJSHeapSize: performance.memory.usedJSHeapSize,
        totalJSHeapSize: performance.memory.totalJSHeapSize,
        jsHeapSizeLimit: performance.memory.jsHeapSizeLimit
      }
      : null;
    return {
      memory,
      domElements: document.getElementsByTagName('*').length,
      activeDetailNodes: document.querySelectorAll('#floor-detail *').length
    };
  });
}

function kib(bytes) {
  return Number((bytes / 1024).toFixed(2));
}

function mib(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(3));
}

async function runBudgetSession(browser, baseUrl) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    locale: 'zh-CN'
  });
  const page = await context.newPage();
  const scriptImageResponses = [];
  const floorDetailRequests = [];

  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/api/floors/') && url.includes('/detail')) {
      floorDetailRequests.push({ url, resourceType: request.resourceType() });
    }
  });

  page.on('response', (response) => {
    const resourceType = response.request().resourceType();
    if (resourceType === 'script' || resourceType === 'image') {
      scriptImageResponses.push({
        response,
        url: response.url(),
        resourceType,
        status: response.status(),
        contentLength: Number(response.headers()['content-length'] || 0)
      });
    }
  });

  const startedAt = Date.now();
  await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.guide?.state), { timeout: 10000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(DWELL_MS);
  const dwellMs = Date.now() - startedAt;

  const resources = [];
  let bodyBytes = 0;
  for (const item of scriptImageResponses) {
    let actualBodyBytes = item.contentLength;
    let bodyReadError = null;
    try {
      const body = await item.response.body();
      actualBodyBytes = body.length;
    } catch (error) {
      bodyReadError = error.message;
    }
    bodyBytes += actualBodyBytes;
    resources.push({
      url: item.url.split(baseUrl)[1] || item.url,
      resourceType: item.resourceType,
      status: item.status,
      bodyBytes: actualBodyBytes,
      contentLength: item.contentLength,
      bodyReadError
    });
  }

  const guideState = await page.evaluate(() => ({
    detail: window.guide.state.detail,
    activeFloor: window.guide.state.activeFloor,
    destinationId: window.guide.state.destinationId,
    routeId: window.guide.state.route?.id ?? null,
    connectionCount: window.guide.state.history.length // placeholder to avoid extra import
  }));

  await page.screenshot({ path: path.join(reportsDir, 'session1-entrance-100.png'), fullPage: false });
  await context.close();

  return {
    session: 1,
    name: 'entrance-budget-100pct',
    viewport: VIEWPORT,
    dwellMs,
    budgetKiB: kib(BUDGET_BYTES),
    scriptImageBodyBytes: bodyBytes,
    scriptImageBodyKiB: kib(bodyBytes),
    budgetRemainingKiB: kib(BUDGET_BYTES - bodyBytes),
    budgetPass: bodyBytes <= BUDGET_BYTES,
    resourceCount: resources.length,
    resources: resources.sort((a, b) => b.bodyBytes - a.bodyBytes),
    floorDetailRequestCountDuringDwell: floorDetailRequests.length,
    floorDetailRequests,
    noFloorDetailInRecord: floorDetailRequests.length === 0 && !guideState.detail,
    initialRouteId: guideState.routeId
  };
}

async function runLayoutSession(browser, baseUrl) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    locale: 'zh-CN'
  });
  const page = await context.newPage();
  await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.guide?.state), { timeout: 10000 });
  await page.waitForLoadState('networkidle').catch(() => {});

  const scales = [1, 2];
  const measurements = [];

  for (const scale of scales) {
    await page.evaluate((nextScale) => window.guide.setFontScale(nextScale), scale);
    await page.waitForTimeout(250);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);

    const before = await rects(page);
    await page.screenshot({
      path: path.join(reportsDir, `session2-layout-${scale * 100}-before.png`),
      fullPage: false
    });

    await page.click('[data-floor="2"]');
    await page.waitForSelector('[data-testid="floor-map"]', { timeout: 10000 });
    await page.waitForTimeout(180);
    const afterOpen = await rects(page);

    const destinationMovement = movement(before, afterOpen, 'destinationSelect');
    const exitMovement = movement(before, afterOpen, 'exitButton');

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);
    await page.screenshot({
      path: path.join(reportsDir, `session2-layout-${scale * 100}-after-top.png`),
      fullPage: false
    });

    const controlsVisible = await page.evaluate(() => {
      const visible = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      return {
        destinationSelect: visible('#destination-select'),
        languageToggle: visible('#language-toggle'),
        fontToggle: visible('#font-toggle'),
        printButton: visible('#print-button'),
        copyButton: visible('#copy-button'),
        exitButton: visible('#exit-button'),
        closeDetail: visible('#close-detail')
      };
    });

    measurements.push({
      scale,
      fontScaleLabel: scale === 1 ? 'original / 100%' : '200%',
      before,
      afterOpen,
      destinationMovement,
      exitMovement,
      movementLimitCssPx: LAYOUT_LIMIT_PX,
      layoutPass: destinationMovement?.within12CssPx && exitMovement?.within12CssPx,
      controlsVisible
    });

    await page.click('[data-testid="close-detail"]');
    await page.waitForSelector('[data-testid="detail-placeholder"]', { timeout: 5000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);
  }

  await context.close();
  return {
    session: 2,
    name: 'layout-before-after-detail',
    viewport: VIEWPORT,
    measurements,
    allLayoutPass: measurements.every((item) => item.layoutPass)
  };
}

async function runStressAndDetailSession(browser, baseUrl) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    locale: 'zh-CN'
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.guide?.state), { timeout: 10000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(300);

  const memoryBefore = await readMemory(page, cdp);

  const rotationLog = [];
  for (let i = 0; i < ROTATIONS; i += 1) {
    const language = i % 2 === 0 ? 'en' : 'zh-CN';
    const destinationId = `f${(i % 12) + 1}-b`;
    const result = await page.evaluate(async ({ language: lang, destinationId }) => {
      await window.guide.setLanguage(lang);
      const destinationChanged = window.guide.setDestination(destinationId);
      return {
        lang: window.guide.state.lang,
        destinationId: window.guide.state.destinationId,
        requestedDestinationId: destinationId,
        destinationChanged,
        routeId: window.guide.state.route?.id ?? null,
        routeStatus: window.guide.state.evaluation.status
      };
    }, { language, destinationId });
    rotationLog.push({ round: i + 1, requestedLanguage: language, requestedDestinationId: destinationId, ...result });
    await page.waitForTimeout(35);
  }

  const memoryAfterRotations = await readMemory(page, cdp);

  const detailResponses = [];
  page.on('response', async (response) => {
    const match = response.url().match(/\/api\/floors\/(\d+)\/detail/);
    if (!match) return;
    let bodyBytes = Number(response.headers()['content-length'] || 0);
    try {
      bodyBytes = (await response.body()).length;
    } catch {
      // Content-Length is still a useful transfer measure.
    }
    detailResponses.push({
      floor: Number(match[1]),
      status: response.status(),
      bodyBytes,
      url: response.url()
    });
  });

  await page.evaluate(() => window.guide.setDetailDelay(0));
  for (let i = 0; i < DETAIL_REPEATS; i += 1) {
    await page.evaluate(async () => {
      await window.guide.openFloor(2);
    });
    await page.waitForSelector('[data-testid="detail-ready"][data-floor="2"]', { timeout: 10000 });
    await page.waitForTimeout(20);
  }

  const detailDeadline = Date.now() + 5000;
  while (detailResponses.length < DETAIL_REPEATS && Date.now() < detailDeadline) {
    await sleep(100);
  }

  const memoryAfterDetails = await readMemory(page, cdp);
  await page.screenshot({ path: path.join(reportsDir, 'session3-after-rotations-and-details.png'), fullPage: false });

  const detailBytes = detailResponses.reduce((sum, item) => sum + item.bodyBytes, 0);
  const firstDetailBytes = detailResponses[0]?.bodyBytes ?? 0;
  const additionalAfterFirstBytes = detailBytes - firstDetailBytes;

  const heapBefore = memoryBefore.memory?.usedJSHeapSize ?? null;
  const heapAfterRotations = memoryAfterRotations.memory?.usedJSHeapSize ?? null;
  const heapAfterDetails = memoryAfterDetails.memory?.usedJSHeapSize ?? null;

  await context.close();

  return {
    session: 3,
    name: 'memory-rotations-and-repeated-details',
    viewport: VIEWPORT,
    rotations: ROTATIONS,
    rotationLog,
    memory: {
      before: memoryBefore,
      afterTenRotations: memoryAfterRotations,
      afterRepeatedDetails: memoryAfterDetails,
      retainedAfterRotationsBytes: heapBefore !== null && heapAfterRotations !== null ? heapAfterRotations - heapBefore : null,
      retainedAfterRotationsMiB: heapBefore !== null && heapAfterRotations !== null ? mib(heapAfterRotations - heapBefore) : null,
      heapGrowthAfterDetailsBytes: heapAfterRotations !== null && heapAfterDetails !== null ? heapAfterDetails - heapAfterRotations : null
    },
    repeatedDetailDownloads: {
      requestedCalls: DETAIL_REPEATS,
      observedResponses: detailResponses.length,
      floor: 2,
      responses: detailResponses,
      totalBodyBytes: detailBytes,
      totalBodyKiB: kib(detailBytes),
      firstBodyBytes: firstDetailBytes,
      firstBodyKiB: kib(firstDetailBytes),
      additionalAfterFirstBytes,
      additionalAfterFirstKiB: kib(additionalAfterFirstBytes),
      averageBodyBytes: detailResponses.length ? Math.round(detailBytes / detailResponses.length) : 0
    }
  };
}

function renderMarkdown(report) {
  const budget = report.sessions[0];
  const layout = report.sessions[1];
  const stress = report.sessions[2];
  const allPass = report.checks.pass;

  const lines = [];
  lines.push('# Chrome 实测报告');
  lines.push('');
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 运行环境：${report.environment.platform} / ${report.environment.arch} / Node ${report.environment.node}`);
  lines.push(`- 浏览器：${report.environment.browserVersion}（Playwright ${report.environment.playwrightVersion}）`);
  lines.push(`- 窗口：768×1024 CSS px，三个全新 BrowserContext（新会话）`);
  lines.push(`- 总体结论：${allPass ? '**全部通过**' : '**存在未通过项**'}`);
  lines.push('');
  lines.push('## 1. 入口停留 3 秒网络额度');
  lines.push('');
  lines.push(`- 脚本与图像响应体合计：**${budget.scriptImageBodyKiB} KiB**（${budget.scriptImageBodyBytes} bytes）`);
  lines.push(`- 保留额度：**${budget.budgetKiB} KiB**（220 KiB = ${BUDGET_BYTES} bytes）`);
  lines.push(`- 剩余额度：**${budget.budgetRemainingKiB} KiB**；额度检查：${budget.budgetPass ? '通过' : '失败'}`);
  lines.push(`- 入口段楼层详图请求数：**${budget.floorDetailRequestCountDuringDwell}**；记录中无楼层详图：${budget.noFloorDetailInRecord ? '是' : '否'}`);
  lines.push(`- 资源数：${budget.resourceCount}`);
  lines.push('');
  lines.push('| 资源 | 类型 | 状态 | 响应体 (KiB) |');
  lines.push('| --- | --- | ---: | ---: |');
  for (const resource of budget.resources) {
    lines.push(`| \`${resource.url}\` | ${resource.resourceType} | ${resource.status} | ${kib(resource.bodyBytes)} |`);
  }
  lines.push('');
  lines.push('## 2. 首次打开详图前后的控件位移');
  lines.push('');
  lines.push(`位移阈值：每个控件的 \`dx\`、\`dy\` 均不得超过 ${LAYOUT_LIMIT_PX} CSS px。`);
  lines.push('');
  lines.push('| 字号 | 控件 | dx (px) | dy (px) | 最大轴位移 (px) | 距离 (px) | 结果 |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | --- |');
  for (const measurement of layout.measurements) {
    for (const [label, movementResult] of [
      ['目的地选择', measurement.destinationMovement],
      ['退出按钮', measurement.exitMovement]
    ]) {
      lines.push(`| ${measurement.fontScaleLabel} | ${label} | ${movementResult.dx} | ${movementResult.dy} | ${movementResult.maxAxisPx} | ${movementResult.distancePx} | ${movementResult.within12CssPx ? '通过' : '失败'} |`);
    }
    lines.push(`| ${measurement.fontScaleLabel} | 按钮可见可用 | — | — | — | — | ${Object.values(measurement.controlsVisible).every(Boolean) ? '通过' : '失败'} |`);
  }
  lines.push('');
  lines.push(`布局总检查：${layout.allLayoutPass ? '通过' : '失败'}`);
  lines.push('');
  lines.push('截图证据：`reports/session2-layout-100-before.png`、`session2-layout-100-after-top.png`、`session2-layout-200-before.png`、`session2-layout-200-after-top.png`。');
  lines.push('');
  lines.push('## 3. 十次语言/目的地轮换后的内存');
  lines.push('');
  const memory = stress.memory;
  lines.push('轮换方式：10 轮，每轮切换一次语言（中文↔English）并选择下一个目的地（F1→F10）；每轮后渲染路由、列表和打印预览。');
  lines.push('');
  lines.push('| 阶段 | usedJSHeapSize (MiB) | totalJSHeapSize (MiB) | DOM 元素数 |');
  lines.push('| --- | ---: | ---: | ---: |');
  lines.push(`| 初始并强制 GC | ${mib(memory.before.memory?.usedJSHeapSize ?? 0)} | ${mib(memory.before.memory?.totalJSHeapSize ?? 0)} | ${memory.before.domElements} |`);
  lines.push(`| 10 次轮换后并强制 GC | ${mib(memory.afterTenRotations.memory?.usedJSHeapSize ?? 0)} | ${mib(memory.afterTenRotations.memory?.totalJSHeapSize ?? 0)} | ${memory.afterTenRotations.domElements} |`);
  lines.push(`| 再重复打开 10 次详图后 | ${mib(memory.afterRepeatedDetails.memory?.usedJSHeapSize ?? 0)} | ${mib(memory.afterRepeatedDetails.memory?.totalJSHeapSize ?? 0)} | ${memory.afterRepeatedDetails.domElements} |`);
  lines.push('');
  lines.push(`- 十次轮换后保留的 JS 堆增量：**${memory.retainedAfterRotationsMiB} MiB**（${memory.retainedAfterRotationsBytes} bytes，已通过 CDP \`HeapProfiler.collectGarbage\` 强制回收）`);
  lines.push(`- 重复详图后的堆增量：${mib(memory.heapGrowthAfterDetailsBytes ?? 0)} MiB`);
  lines.push('');
  lines.push('### 轮换身份记录');
  lines.push('');
  lines.push('| 轮次 | 请求语言 | 实际语言 | 目的地 | 路线状态 | 路线身份 |');
  lines.push('| ---: | --- | --- | --- | --- | --- |');
  for (const row of stress.rotationLog) {
    lines.push(`| ${row.round} | ${row.requestedLanguage} | ${row.lang} | ${row.destinationId} | ${row.routeStatus} | \`${row.routeId}\` |`);
  }
  lines.push('');
  lines.push('## 4. 重复调出详图的额外下载');
  lines.push('');
  const downloads = stress.repeatedDetailDownloads;
  lines.push(`- 重复打开 ${downloads.requestedCalls} 次 ${downloads.floor} 层详图，观察到响应 ${downloads.observedResponses} 个。`);
  lines.push(`- 响应体总计：**${downloads.totalBodyKiB} KiB**（${downloads.totalBodyBytes} bytes）`);
  lines.push(`- 首次响应体：${downloads.firstBodyKiB} KiB（${downloads.firstBodyBytes} bytes）`);
  lines.push(`- 首次之后多下载：**${downloads.additionalAfterFirstKiB} KiB**（${downloads.additionalAfterFirstBytes} bytes）`);
  lines.push(`- 平均每次响应体：${kib(downloads.averageBodyBytes)} KiB`);
  lines.push('');
  lines.push('| 次序 | 状态 | 响应体 (bytes) |');
  lines.push('| ---: | ---: | ---: |');
  downloads.responses.forEach((item, index) => {
    lines.push(`| ${index + 1} | ${item.status} | ${item.bodyBytes} |`);
  });
  lines.push('');
  lines.push('## 5. 行为一致性验证');
  lines.push('');
  lines.push('Race、坡道封路、无路阻止复制/打印、纸质存档审计和失败重开由 `npm run verify:e2e` 执行；结果见 `reports/e2e-results.json`。本基准脚本只测量上述网络、布局、内存和下载指标。');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const server = await startServer();
  let browser;
  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      playwrightVersion: JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'playwright', 'package.json'), 'utf8')).version,
      browserVersion: null,
      executablePath: chromium.executablePath()
    },
    viewport: VIEWPORT,
    thresholds: { budgetBytes: BUDGET_BYTES, layoutLimitCssPx: LAYOUT_LIMIT_PX, dwellMs: DWELL_MS, rotations: ROTATIONS, detailRepeats: DETAIL_REPEATS },
    sessions: []
  };

  try {
    const launchOptions = {
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--enable-precise-memory-info',
        '--js-flags=--expose-gc'
      ]
    };
    if (fs.existsSync(chromium.executablePath())) {
      launchOptions.executablePath = chromium.executablePath();
    }
    browser = await chromium.launch(launchOptions);
    report.environment.browserVersion = browser.version();

    const budget = await runBudgetSession(browser, server.baseUrl);
    const layout = await runLayoutSession(browser, server.baseUrl);
    const stress = await runStressAndDetailSession(browser, server.baseUrl);
    report.sessions = [budget, layout, stress];

    report.checks = {
      budgetPass: budget.budgetPass,
      noFloorDetailDuringEntrance: budget.noFloorDetailInRecord,
      layoutPass: layout.allLayoutPass,
      memoryMeasured: Boolean(stress.memory.before.memory && stress.memory.afterTenRotations.memory),
      detailRepeatCountObserved: stress.repeatedDetailDownloads.observedResponses === DETAIL_REPEATS,
      pass: budget.budgetPass &&
        budget.noFloorDetailInRecord &&
        layout.allLayoutPass &&
        Boolean(stress.memory.before.memory && stress.memory.afterTenRotations.memory) &&
        stress.repeatedDetailDownloads.observedResponses === DETAIL_REPEATS
    };

    fs.writeFileSync(path.join(reportsDir, 'benchmark.json'), JSON.stringify(report, null, 2), 'utf8');
    fs.writeFileSync(path.join(reportsDir, 'MEASUREMENTS.md'), renderMarkdown(report), 'utf8');

    console.log('\nBenchmark summary');
    console.log(`- budget: ${budget.scriptImageBodyKiB} / 220 KiB, detail requests=${budget.floorDetailRequestCountDuringDwell}, pass=${budget.budgetPass}`);
    for (const measurement of layout.measurements) {
      console.log(`- layout ${measurement.fontScaleLabel}: destination ${measurement.destinationMovement.maxAxisPx}px, exit ${measurement.exitMovement.maxAxisPx}px, pass=${measurement.layoutPass}`);
    }
    console.log(`- heap retained after 10 rotations: ${stress.memory.retainedAfterRotationsMiB} MiB`);
    console.log(`- detail extra after first: ${stress.repeatedDetailDownloads.additionalAfterFirstKiB} KiB over ${stress.repeatedDetailDownloads.observedResponses} calls`);
    console.log(`- report: ${path.join(reportsDir, 'MEASUREMENTS.md')}`);

    if (!report.checks.pass) {
      console.error('Benchmark thresholds failed');
      process.exitCode = 1;
    }
  } finally {
    await browser?.close().catch(() => {});
    await stopServer(server);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
