# 园区轮椅通行导览（12 层 / 80 连接）

一个可直接在 Chrome 中演练的无障碍园区导览前端。它把“入口列表、当前封闭路段、当前可达路线”作为首屏核心，楼层详图只在用户真正打开楼层时请求；语言、字号、目的地、迟到详图和园区通告共享同一套版本化路网状态。

## 实测结果

以下结果由 `scripts/benchmark.mjs` 在 Chrome for Testing 159.0.8154.6（Playwright 1.65.2，Linux arm64）中自动测得；窗口固定为 **768×1024 CSS px**，共创建 **3 个全新 BrowserContext 会话**。完整数据见 [`reports/MEASUREMENTS.md`](reports/MEASUREMENTS.md) 与 [`reports/benchmark.json`](reports/benchmark.json)。

| 验收项 | 实测 | 结论 |
| --- | ---: | --- |
| 入口列表停留 3 秒，脚本 + 图像响应体 | **64.58 KiB**（66,135 bytes） | ≤ 220 KiB，通过；剩余 155.42 KiB |
| 入口 3 秒网络记录中的楼层详图请求 | **0** | 通过 |
| 100% 字号，首次打开详图前后目的地选择位移 | **0 px / 0 px**（dx/dy） | ≤ 12 CSS px |
| 200% 字号，首次打开详图前后目的地选择位移 | **0 px / 0 px**（dx/dy） | ≤ 12 CSS px |
| 100% 字号，退出按钮位移 | **0 px / 0 px** | ≤ 12 CSS px |
| 200% 字号，退出按钮位移 | **0 px / 0 px** | ≤ 12 CSS px |
| 10 轮语言 + 目的地轮换后强制 GC 的 JS 堆增量 | **+0.075 MiB**（1.768 → 1.842 MiB used） | 已记录 |
| 重复打开 10 次 2 层详图总下载 | **14.99 KiB**（10 × 1535 bytes） | 已记录 |
| 首次详图之后重复下载的额外响应体 | **13.49 KiB**（13,815 bytes） | 已记录 |
| 引擎单元测试 | **6/6 通过** | `npm test` |
| Playwright 端到端一致性检查 | **23/23 通过** | `npm run verify:e2e` |

基准中的十轮轮换真实切换了目的地：F1→F10，并交替使用 English / 中文；每轮都记录了实际路线身份，详见报告表格。

## 快速运行

```bash
npm install
npx playwright install chromium

# 普通 Debian/Ubuntu 若缺少 Chromium 运行库或中文字体，可执行（无需 root）：
npm run setup:browser-runtime

npm start
# 打开 http://127.0.0.1:4173
```

其他命令：

```bash
npm test             # 路线引擎与 80 条连接样例测试
npm run verify:e2e   # 慢详图竞态、封路、无路、打印/复制拦截、存档审计、失败重试
npm run benchmark    # 生成 reports/benchmark.json 与 reports/MEASUREMENTS.md
```

`server.js` 是零框架 Node HTTP 服务：

- 静态提供 `index.html`、`src/` 和样式；
- `GET /api/health` 返回样例规模；
- `GET /api/floors/:floor/detail` 按需返回楼层平面图数据；
- 支持 `?delay=ms` 故意制造慢响应（上限 5 秒）；
- 支持 `?fail=1` 注入详图 500，用于验证失败后的重试。

## 样例路网

`src/data.js` 确定性生成：

- **12 个楼层**，每层 5 个平面节点；
- **80 条可通行连接**：
  - 每层 4 条通道，共 48 条；
  - 10 条西侧无障碍坡道（F1–F11 相邻层）；
  - 11 条中央无障碍电梯；
  - 11 条东侧无障碍电梯。
- 初始通告封闭 `lift-central-1`（F1↔F2 中央电梯），默认目的地为 F2 展厅 A；当前首选路线因此是：

```text
f1-a → ramp-west-1 → f2-a → corr-2-a-b → f2-b
route:f1-a>f2-b:ramp-west-1|corr-2-a-b
```

当 `ramp-west-1` 随后封闭时，目的地仍保持 `f2-b`，引擎自动选择东侧电梯替代路径；若 F1↔F2 的坡道和两部电梯全部封闭，则明确给出切断集合和“无路”原因。

## 关键正确性设计

### 1. 旧详图不能覆盖新状态

- 每次打开详图都有递增的 `detailSeq` 和 `AbortController`；迟到或被替换的响应会被序号检查丢弃。
- 详图接口只返回静态平面几何；封闭/通行状态始终在渲染时从最新 `state.closedEdgeIds` 计算。
- 通告先更新版本号和封闭集合，再统一重算路线、列表、打印预览、隐藏打印单和已打开详图。
- 因此即使详图响应故意迟到，列表、详图和可打印路线也只以最新路段版本为准。

### 2. 选择身份与路线身份分离

- `destinationId` 是访客选择，语言切换、字号切换、封路和路线重算都不会清空它。
- `route.id` 由起点、终点和有序边 ID 生成：

```text
route:{start}>{destination}:{edge-id|edge-id|...}
```

- 切换语言或字号不会改变图、权值或封闭集合，所以同一目的地的路线身份保持不变；封路后才产生新的路线身份。

### 3. 打印件与历史存档

- 页面上的“可打印路线”预览和真正打印的 `#print-sheet` 都由同一个最新文档模型生成。
- 点击打印且路线可达时，会写入一条包含时间、语言、目的地、路线 ID、边集合、路段版本和完整文本快照的纸质记录（持久化到 `localStorage`）。
- 后续通告封闭存档中的边时，存档标记为 `superseded` 或 `invalid`，但仍可展开核对。
- 当前路线不可达时，打印和复制在动作入口再次校验并被阻止；不会调用 `window.print()` 或剪贴板，也不会新增“失效路线”的可复制/可打印记录。
- 浏览器原生打印样式只输出 `#print-sheet`，应用界面不会进入打印页。

### 4. 就地演练台与测试钩子

页面底部提供四个演练按钮：

- **迟到详图 + 换目的地 + 收通告**：复现题述竞态；
- **封闭首选坡道**：保留 F2 选择并切换替代路线；
- **封闭全部跨层连接**：复现确实无路；
- **重置到初始样例**：恢复 12 层 / 80 连接和初始通告（不清空已产生的纸质存档）。

控制台/自动化可使用：

```js
window.guide.setLanguage('en');
window.guide.setFontScale(2);
window.guide.setDestination('f3-b');
window.guide.receiveNotice({ kind: 'closure', edgeId: 'ramp-west-1' });
window.guide.openFloor(2, { delay: 1200 });
window.guide.openFloor(7, { fail: true });
window.guide.resetRehearsal();
window.guide.runRaceScenario();
```

`scripts/verify-e2e.mjs` 会实际启动服务和 Chrome，覆盖上述完整链路，并保存 `reports/e2e-results.json` 与关键截图。

### 5. 布局、字号和网络预算

- 顶部控制栏使用 `position: sticky`，打开下方详图不会改变目的地选择和退出按钮的视口坐标；基准实测两种字号下位移均为 0。
- `html[data-font-scale="2"]` 将根字号设为 200%，所有间距、控件和地图文字主要使用 `rem` / CSS 变量缩放；768px 宽度下控件自动换行，无横向溢出。
- 不加载外部字体、外部图片、CDN 脚本或分析脚本；品牌图标和 favicon 为内联 SVG/data URI，楼层图由数据渲染为内联 SVG。
- 首屏只加载 5 个 ES 模块脚本和 1 个 CSS；没有任何 `/api/floors/*/detail` 请求，直到用户点击楼层。

## 目录

```text
index.html                  页面结构与打印区域
server.js                   静态服务 + 楼层详图/延迟/失败 API
src/data.js                 12 层、80 连接确定性样例与双语名称
src/engine.js               Dijkstra、Yen 备选路径、连通切断分析
src/i18n.js                 中文/English 文案与时间格式化
src/detail-service.js       按需详图 fetch 封装
src/app.js                  状态机、渲染、竞态序号、打印存档和演练 API
src/styles.css              响应式布局、200% 字号、地图和打印样式
tests/engine.test.mjs       Node 内置测试
scripts/verify-e2e.mjs      Playwright 23 项端到端检查
scripts/benchmark.mjs       三会话网络/布局/内存/重复下载基准
scripts/setup-browser-runtime.sh  最小容器中的本地 Chrome 库和中文字体准备
reports/                    已生成的实测报告、JSON 和截图
```
