# Chrome 实测报告

- 生成时间：2026-12-09T16:34:24.999Z
- 运行环境：linux / arm64 / Node v20.20.2
- 浏览器：159.0.8154.6（Playwright 1.65.2）
- 窗口：768×1024 CSS px，三个全新 BrowserContext（新会话）
- 总体结论：**全部通过**

## 1. 入口停留 3 秒网络额度

- 脚本与图像响应体合计：**64.58 KiB**（66135 bytes）
- 保留额度：**220 KiB**（220 KiB = 225280 bytes）
- 剩余额度：**155.42 KiB**；额度检查：通过
- 入口段楼层详图请求数：**0**；记录中无楼层详图：是
- 资源数：5

| 资源 | 类型 | 状态 | 响应体 (KiB) |
| --- | --- | ---: | ---: |
| `/src/app.js` | script | 200 | 35.65 |
| `/src/i18n.js` | script | 200 | 14.71 |
| `/src/engine.js` | script | 200 | 6.73 |
| `/src/data.js` | script | 200 | 6.48 |
| `/src/detail-service.js` | script | 200 | 1.01 |

## 2. 首次打开详图前后的控件位移

位移阈值：每个控件的 `dx`、`dy` 均不得超过 12 CSS px。

| 字号 | 控件 | dx (px) | dy (px) | 最大轴位移 (px) | 距离 (px) | 结果 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| original / 100% | 目的地选择 | 0 | 0 | 0 | 0 | 通过 |
| original / 100% | 退出按钮 | 0 | 0 | 0 | 0 | 通过 |
| original / 100% | 按钮可见可用 | — | — | — | — | 通过 |
| 200% | 目的地选择 | 0 | 0 | 0 | 0 | 通过 |
| 200% | 退出按钮 | 0 | 0 | 0 | 0 | 通过 |
| 200% | 按钮可见可用 | — | — | — | — | 通过 |

布局总检查：通过

截图证据：`reports/session2-layout-100-before.png`、`session2-layout-100-after-top.png`、`session2-layout-200-before.png`、`session2-layout-200-after-top.png`。

## 3. 十次语言/目的地轮换后的内存

轮换方式：10 轮，每轮切换一次语言（中文↔English）并选择下一个目的地（F1→F10）；每轮后渲染路由、列表和打印预览。

| 阶段 | usedJSHeapSize (MiB) | totalJSHeapSize (MiB) | DOM 元素数 |
| --- | ---: | ---: | ---: |
| 初始并强制 GC | 1.767 | 2.384 | 226 |
| 10 次轮换后并强制 GC | 1.842 | 2.369 | 294 |
| 再重复打开 10 次详图后 | 2.624 | 3.021 | 346 |

- 十次轮换后保留的 JS 堆增量：**0.075 MiB**（79116 bytes，已通过 CDP `HeapProfiler.collectGarbage` 强制回收）
- 重复详图后的堆增量：0.781 MiB

### 轮换身份记录

| 轮次 | 请求语言 | 实际语言 | 目的地 | 路线状态 | 路线身份 |
| ---: | --- | --- | --- | --- | --- |
| 1 | en | en | f1-b | reachable | `route:f1-a>f1-b:corr-1-a-b` |
| 2 | zh-CN | zh-CN | f2-b | reachable | `route:f1-a>f2-b:ramp-west-1|corr-2-a-b` |
| 3 | en | en | f3-b | reachable | `route:f1-a>f3-b:ramp-west-1|corr-2-a-b|lift-central-2` |
| 4 | zh-CN | zh-CN | f4-b | reachable | `route:f1-a>f4-b:ramp-west-1|corr-2-a-b|lift-central-2|lift-central-3` |
| 5 | en | en | f5-b | reachable | `route:f1-a>f5-b:ramp-west-1|corr-2-a-b|lift-central-2|lift-central-3|lift-central-4` |
| 6 | zh-CN | zh-CN | f6-b | reachable | `route:f1-a>f6-b:ramp-west-1|corr-2-a-b|lift-central-2|lift-central-3|lift-central-4|lift-central-5` |
| 7 | en | en | f7-b | reachable | `route:f1-a>f7-b:ramp-west-1|corr-2-a-b|lift-central-2|lift-central-3|lift-central-4|lift-central-5|lift-central-6` |
| 8 | zh-CN | zh-CN | f8-b | reachable | `route:f1-a>f8-b:ramp-west-1|corr-2-a-b|lift-central-2|lift-central-3|lift-central-4|lift-central-5|lift-central-6|lift-central-7` |
| 9 | en | en | f9-b | reachable | `route:f1-a>f9-b:ramp-west-1|corr-2-a-b|lift-central-2|lift-central-3|lift-central-4|lift-central-5|lift-central-6|lift-central-7|lift-central-8` |
| 10 | zh-CN | zh-CN | f10-b | reachable | `route:f1-a>f10-b:ramp-west-1|corr-2-a-b|lift-central-2|lift-central-3|lift-central-4|lift-central-5|lift-central-6|lift-central-7|lift-central-8|lift-central-9` |

## 4. 重复调出详图的额外下载

- 重复打开 10 次 2 层详图，观察到响应 10 个。
- 响应体总计：**14.99 KiB**（15350 bytes）
- 首次响应体：1.5 KiB（1535 bytes）
- 首次之后多下载：**13.49 KiB**（13815 bytes）
- 平均每次响应体：1.5 KiB

| 次序 | 状态 | 响应体 (bytes) |
| ---: | ---: | ---: |
| 1 | 200 | 1535 |
| 2 | 200 | 1535 |
| 3 | 200 | 1535 |
| 4 | 200 | 1535 |
| 5 | 200 | 1535 |
| 6 | 200 | 1535 |
| 7 | 200 | 1535 |
| 8 | 200 | 1535 |
| 9 | 200 | 1535 |
| 10 | 200 | 1535 |

## 5. 行为一致性验证

Race、坡道封路、无路阻止复制/打印、纸质存档审计和失败重开由 `npm run verify:e2e` 执行；结果见 `reports/e2e-results.json`。本基准脚本只测量上述网络、布局、内存和下载指标。
