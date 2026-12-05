# 文档索引

| 文档 | 内容 |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 组件划分、请求生命周期、状态机、三层缓存、并发与节流、失败降级、关键不变量、安全与隐私、已知限制 |
| [PROTOCOL.md](PROTOCOL.md) | 五条路由的请求/响应、SSE 帧规范与四种时序、状态码表、客户端约定、契约变更规则 |
| [REGRESSION.md](REGRESSION.md) | 真实对话回归清单：语料从哪来、七项判据、发版前的跑法与第一次真跑的结果 |
| [REQUEST_STATE_MACHINE.md](REQUEST_STATE_MACHINE.md) | 请求闸门的编号、判据、事实来源与副作用，以及一次请求会经过哪些闸门 |
| [REQUEST_TRIGGERS.md](REQUEST_TRIGGERS.md) | 什么时候发请求：停顿、按键、切会话、重试各走哪条路 |
| [PROMPT_REVIEW.md](PROMPT_REVIEW.md) | 提示词评审清单：改提示词前逐条勾的标准，含每条挡的是哪次事故、怎么验 |
| [DEVELOPMENT.md](DEVELOPMENT.md) | 目录结构、安装与重启要求、三层测试怎么跑、日志与排障、发布清单、常见的坑 |
| plans | 已完成的拆分与预算方案（历史记录，不代表当前实现；只在本仓库里，不随 npm 包发布） |
| releases | 0.31.19 起的 release notes（同上） |

面向使用者的说明（功能、快捷键、设置项）在仓库根目录的 [README.md](../README.md)。

## 一句话概括这个插件

在输入框里给出「接下来可能要说的话」，并在你打字时补全剩余部分：

- **不自动发送**，采纳只是写进草稿；
- **不改写原文**，补全 = 草稿 + 尾巴；
- **不拖慢宿主**，所有模型调用都在旁路，失败就静默降级。
