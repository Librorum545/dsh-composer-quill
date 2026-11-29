# AGENTS.md

给在本仓库里动手的 agent 的导航与硬规矩。更细的目录、测试与排障说明在 `docs/DEVELOPMENT.md`；全部文档索引在 `docs/DETAIL.md`。

## 仓库结构

| 路径 | 是什么 |
| --- | --- |
| `index.js` | 宿主（手写 ESM，无构建）：五条路由、模型调用、缓存、日志 |
| `client/*.js` | 浏览器源码（九段共用同一个闭包），由 `npm run build:client` 拼成根目录 `client.js` |
| `client.js` | 构建产物，不要手改 |
| `test/smoke-test.mjs` | 离线单测（`npm test`），第一条就检查 `client.js` 与 `client/` 是否同步 |
| `dev/harness/` | 浏览器模拟器（假 DSH + 假 fetch）；`dev/verify/` 是 Playwright 场景与真机脚本 |
| `docs/` | 架构、协议、请求闸门、开发与发版；`docs/releases/` 是历史版本说明 |
| `README.md` / `README.en.md` | 面向使用者的功能、按键与设置说明 |
| `locale/` | 插件市场的标题与描述；界面文案内联在 `client/prelude.js` |

## 先读哪份

- 改请求、按键、设置：`docs/ARCHITECTURE.md`、`docs/REQUEST_STATE_MACHINE.md`、`docs/REQUEST_TRIGGERS.md`
- 改路由、SSE、缓存、日志字段：`docs/PROTOCOL.md` 与 `index.js`
- 跑测试、装进 profile、发版、按症状排障：`docs/DEVELOPMENT.md`
- 改用户可见行为：同步 `README.md` 与 `README.en.md`，行为变化另写 `docs/releases/` 里的一篇

## 硬规矩

1. **先查文档，再改代码**。遇到「这不应该发生」，第一轮不要写代码：先查那个原语本身的语义（浏览器 API、框架生命周期、协议规定、别人踩过的同类坑），结论写进提交信息或 CHANGELOG 时带上出处。三个交过学费的例子在 `docs/DEVELOPMENT.md` 4.2 节。
2. **改完必须重建**：
   - 改 `client/` → `npm run build:client`，否则 `npm run check:client` 与 `npm test` 会红；
   - 改 `dev/harness/src.js` → `node dev/harness/build.mjs`，否则浏览器跑的还是旧 bundle。
3. **每个修复都要有能失败的证据**。新增行为配一条会红的检查（单测或浏览器场景），并做一次变异反证：把修复改回去，那条检查必须变红。没有失败用例钉着的代码不留。
4. **发版**见 `docs/DEVELOPMENT.md` 第 5 节。推之前跑全量：`npm test`、`npm run test:ui`、`npx tsc -p tsconfig.json`、`npm run check:client`。只为测试改动不单独发版本号。
