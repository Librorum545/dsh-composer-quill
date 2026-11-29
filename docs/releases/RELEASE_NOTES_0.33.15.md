# 0.33.15 — 护栏、缓存与两处会漏东西的边界

这一版把前一轮审计剩下的八项全部做完：错误码、账本竞态、附件围栏、历史退避、候选序号、发布工作流、CI 缓存、测试严谨度与界面文案。功能行为只改了两处用户能看见的地方（英文界面的连接符与用量行的量词），其余都是「让它在该失败的时候真的失败」。

## 行为变化

| 场景 | 之前 | 现在 |
| --- | --- | --- |
| `/usage`、`/models` 收到坏请求 | 一律 500，并把 provider 原文回给浏览器 | 400（`invalid-request`）、413（`body-too-large`）各归各位；5xx 只说「see the composer-quill log for details」 |
| 同一请求的等待者 | 收到生产者的内部错误原文（provider 文本、socket 细节） | 只收到 `prediction failed` / `cancelled`，原文只进日志 |
| 启动时读取账本 | 读盘期间完成的调用被整体替换掉 | 先记进 `accumulated`，读完加性合并，总数不再倒退 |
| 附件文件名 / 正文 | 名字原样插进句子，正文用裸 `"""` 围栏 | 名字压平并截到 80 字；围栏按内容里最长的引号串加一 |
| 英文界面的连接符 | 全角冒号、`3 次 · 8.6k 入` | `label: value`、`3 calls · 8.6k in · 4.6k out` |
| 发布工作流 | 两个 tag 挨得近会互相顶掉；没有部署环境 | `concurrency` 排队不取消，`environment: npm-publish` |
| CI | 每次重新下载依赖与 Chromium | npm / pip / Chromium 三处缓存 |

## 账本那条为什么要「加性」合并

`mergeLedgerData` 对每个字段取 `Math.max`，那是给「同一批调用写到了两处」用的——同一批调用的数字相同，取大不会重复计数。而「读盘期间新发生的调用」是**另一批**调用，取大等于把它们丢掉，所以新路径用 `addLedgerData` 做加法，并在 `usageLedger` 上记一个 `loaded` 标记：读完就停止累积，第二次读取不会重复计算。

## 测试本身的四类假绿

1. **读一个不存在的字段**：保留期用例断言 `Object.keys(snap.days ?? {}).length <= 1`，而 `usageSnapshot` 从来没有 `days`——它读的是 `undefined`，`0 <= 1` 永远成立。
2. **只断言「被拒了」**：405 / 401 用例不看状态码，把它们改成 403 / 400 不会红，而调用方会去改凭据或请求体。
3. **两个空字符串也算相等**：「灰字不消失」以前在什么都没画的时候也通过。
4. **token-only 路由没有浏览器覆盖**：`history` / `usage` / `models` 的令牌只在单测里出现过。

对应修法与证据：`pruneDays`/`dayKey` 导出后直接驱动边界；405/401 断言状态码与 `error.code`；S24 要求 chip 存在且一致；新场景 S71 让模拟器真的校验 `x-composer-quill-token` 并计数 401。把 `token()` 改成返回空串时，S71 连同 S5/S14/S45/S46/S69 一起红——这正是「没有令牌就什么都读不到」的样子。

## 验证

- `npm test` **240** 项；`PYTHONIOENCODING=utf-8 python dev/verify/verify_daily.py` **83/83**；`npx tsc -p tsconfig.json` 0 错误；`npm run check:client`、`npm run check:version` 一致。
- 变异（各自还原）：`pruneDays` 改成空操作、405 改 400、401 改 403、`token()` 返回空串、S24 注入空 chip、词表删键 + `labelLine` 写死冒号、`cancel-in-progress` 改 true、删 `environment`、钉住的 npm 换 `latest`、给测试工作流加 `id-token: write`、删浏览器缓存步骤——全部按预期变红。
- CI 缓存实测：冷的那次 23 行 Chromium 下载进度，热的那次 0 行；这一步墙钟没变好（32s → 37s），因为 apt 依赖每次都要装，缓存省的是下载量与 CDN 抖动。

## 升级说明

宿主与浏览器都改过：**重启 DSH** 才会加载新的 `index.js`；只按 `Ctrl+R` 只会更新浏览器端。已发布的 0.33.14 里 README 的用例数还是 217/79，这一版起是 240/83。

## 仍未处理

审计里最后两条待确认项留到下一轮：`undoOffer` 在真实宿主一帧延迟时可能瞬间收回；`composerForDock` 的祖先启发式在特定 DOM 结构下可能让整个 dock 停止绘制（[#16](https://github.com/yugyq/dsh-composer-quill/issues/16)）。
