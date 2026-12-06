# 架构设计

> 适用版本：0.33.20 ｜ 代码：`index.js`（宿主，约 2900 行）、`client.js`（浏览器，由 `client/` 九个源文件拼接生成，约 3500 行）

## 1. 定位与边界

这个插件只做一件事：**在输入框里给出「接下来可能要说的话」，并在你打字时补全/整理这段话的剩余部分**。

明确不做的三件事（都是硬约束，改动前请先读第 8 节）：

1. **绝不自动发送**。采纳只是把文本写进草稿，发送仍由用户按 Enter。
2. **绝不改写用户已输入的原文**。补全 = 「草稿 + 尾巴」；只有走改写（Case B）时才会整段替换，且必须由用户按 Tab。
3. **绝不能让宿主变慢或崩溃**。所有模型调用都是旁路调用；任何失败都必须降级为「什么都不显示」。

## 2. 两个半边

**宿主侧（`index.js`，Cordis 加载）**

- `POST /composer-quill/predict` —— JSON 或 SSE（`compose` 走 SSE）
- `POST /composer-quill/history` —— 用户自己的历史消息，零模型调用
- `POST /composer-quill/beacon` —— 浏览器侧诊断，只收受限字段
- 内存缓存（TTL 120s），异步落盘到 `composer-quill-cache.json`
- `composeInFlight` / `inflight` —— 同键并发只调一次模型的单飞机制

**浏览器侧（`client.js`，由 `__ModuleLoader__` 注入）**

- `conversation.input.dock` —— 常驻状态行
- `settings.section` —— 设置页里独立的一节（`id: composer-quill`，`order: 30`，导航名走 `nav` 文案）
- `settings.section.icon` —— 那一行的图标（id 必须与分节 id 一致，否则不渲染）
- `createGhostStore()` —— 建议状态机
- `createGhostLayer()` —— 建议层，嵌在输入框内，随宿主裁切
- `localStorage` —— 建议持久化与设置（含三个可录制的按键和「忽略次数」）

补写的 prompt 只有一份（`composePrompt()` / `buildShortDraftPrompt()` / `sentencePrompt()`），与传输方式无关；`composePlan()` 一处决定用哪份提示词、多少输出预算、多大的上下文窗口、尾巴最短几个字。SSE 与 JSON 两条路径都读它，所以同一个草稿在两条路上是同一个问题、同一份预算。

两半通过 `package.json` 的 `dsh.client` 字段装配。浏览器侧在**软链安装**时直接读工作目录的 `client.js`，改完 `Ctrl+R` 即生效；npm 安装的那份是拷贝，改代码要重装或重启。


## 3. 请求生命周期

### 3.1 「下一句预测」（next，草稿为空时）

```
草稿为空 ──(挂载 / 切会话 / 回合结束 / 退避到期)──▶ request('next', '')
   └─ 320ms 去抖 ─▶ POST /predict {mode:'next'}
        └─ 200 {candidates:[...]} ─▶ ghost.settle(kind:'next', items)
             └─ dock 渲染「按 Tab 采纳：… · 第 1/N 条」，灰字画在空输入框内
```

- 会话尚无 transcript 时宿主直接返回 `{candidates:[], reason:'empty-thread'}`，不发模型请求。
- 宿主 409（会话未在本 Host 加载）时，客户端进入**指数退避**（0.7s→15s，最多 6 次），退避到期若草稿仍为空会强制重发。

### 3.2 「补写 + 整理」（compose，草稿非空时）

```
草稿变化 ──▶ request('compose', draft)
   ├─ 若草稿仍在当前建议覆盖范围内 → 去抖 1200ms（复用旧尾巴）
   ├─ 否则                          → 去抖 120ms（可在设置里调，80–2000）
   └─▶ SSE: POST /predict {mode:'compose'} + accept: text/event-stream
         start{mode} ─▶ delta* ─▶ final{整条} ─▶ done
```

宿主内部：

1. 命中缓存 → `replayCompose()` 直接回放（`cached:true`，零模型调用）。
2. 同 key 已有在跑 → 等它落地后从缓存回放（**单飞**，不重复计费）。这张表对两种传输是同一份：JSON 重试会并入正在跑的流，反之亦然。
3. 否则 `produceCompose()` 起模型调用：
   - 边收边判 Case A / Case B（见 PROTOCOL 的 `decide()` 规则）；
   - 成功 → `final{整条, mode}` + `done` + 写缓存；
   - 认为「无需修改」→ `retract` 后改问一句可追加的话（sentence 兜底）；
   - 兜底也失败 → `retract` + `done{reason:'unchanged'}`。

## 4. 状态机

### 4.1 快照字段（`createGhostStore().getSnapshot()`）

| 字段 | 含义 |
| --- | --- |
| `sessionId` | 该结果属于哪个会话；`null` 表示空闲 |
| `phase` | `idle` / `loading` / `ready` / `empty` / `error` |
| `kind` | `next` 或 `compose` |
| `items` | 候选（next：多条；compose：单条整文） |
| `index` | next 模式下当前第几条（`←/→` 切换） |
| `error` | 失败原因（仅 `error`） |
| `request` | **产生该结果的那个请求的身份**：`{ sessionId, draft, attachmentKey, epoch }`；`null` 表示空闲 |

`request` 是这套状态机的关键：0.33.x 的四次串台都来自「建议没有身份」——会话写在 `sessionId` 里、草稿写在 `forDraft` 里、在飞的请求写在 `requested` 里，三份字段各写各的，读取点再各自校验。现在它们合成一个不可变对象，由 `commit(id, patch)` 一处写入、由 `frame(id, patch)` 一处校验：

- `commit(id, patch)`：开一条新请求或改状态，写入时**同时**把 `request` 换成 `id`，`sessionId` 只是它的降级副本；
- `frame(id, patch)`：续写已经开始的请求，`id` 不是当前身份就整帧丢弃并给 `droppedFrames` 加一；
- 因此「这份建议是不是给现在这版草稿的」＝`snapshot.request.draft`，「这条帧还能不能进」＝`snapshot.request === id`，不存在第二处判断。

### 4.2 phase 转换

一行只写一个去处：否则「同一事件两种结果」没法机械核对。

| 从 | 事件 | 到 |
| --- | --- | --- |
| 任意 | `streamStart` / `begin` | `loading`（保留旧 items） |
| `loading` | 首个 `delta`（`streamDelta`） | `ready` |
| `loading` | `done` 且 items 非空（`streamFinal` / `streamDone` / `settle`） | `ready` |
| `loading` | `done` 且 items 为空（`streamDone` / `settle`） | `empty` |
| `loading` | `done` 且 `reason:'unchanged'`（`streamDone`） | `empty` |
| `loading` | `error` 帧（`streamFail`） | `error` |
| `loading` | 请求异常（`fail`） | `error` |
| `loading` | `cancel()` | `idle` |
| 任意 | `clear()` | `idle` |
| 任意，`loading` 除外 | `hydrate()`（有旧结果且当前无结果） | `ready` |

### 4.3 store API

| 方法 | 用途 |
| --- | --- |
| `streamStart/streamModeSet/streamRetract/streamDelta/streamFinal/streamDone/streamFail` | SSE 路径 |
| `begin/settle/fail` | JSON 路径（带 AbortSignal 校验） |
| `hydrate` | 用 localStorage 里的旧结果直接渲染（不发请求） |
| `clear/cancel/cycle` | 清理、中止、next 候选切换 |
| `streamDropped` | 统计被丢弃的帧数（帧的请求号已不是屏幕上那条），供 `dock-state` 上报 |

## 5. 三层缓存与失效

| 层 | 位置 | 键 | TTL | 失效 |
| --- | --- | --- | --- | --- |
| 宿主内存 | `cache: Map` | `会话\|模式\|草稿\|转录指纹\|provider/model\|语言\|epoch\|effort` | 120s（否定 10s） | 超 64 条按插入序淘汰最旧 |
| 宿主磁盘 | `<profile>/composer-quill-cache.json` | 同上 | 同上 | 启动时加载（>4MB 不加载，非有限时间戳丢弃）；异步写最近 64 条 |
| 浏览器 | `localStorage['dsh.composer-quill.suggestions']` | `会话\|模式\|草稿哈希\|epoch\|模型/语言/强度` | 24 小时 | 回合结束清空该会话全部条目；上限 60 条 |

设计要点：

- **缓存键必须包含模型路由**：切换模型不产生会话事件，否则会复用旧模型的答案。
- **回合结束必须清浏览器缓存**：transcript 变了，旧「下一句」立刻失去意义（宿主侧靠转录指纹 + 浏览器 epoch 自然失效）。
- **命中即回放，不重新生成**：SSE 的缓存命中会一次性补发 `start + delta + done{cached:true}`。

## 6. 并发与节流

| 机制 | 位置 | 参数 | 目的 |
| --- | --- | --- | --- |
| 打字去抖 | 客户端 | 120ms（可配 80–2000） | 每次停顿只请求一次 |
| 覆盖区间延长 | 客户端 | 1200ms | 草稿仍在建议内时复用旧尾巴 |
| 同键去抖 | 客户端 | 900ms | 安全网/重试/按键撞车只发一次 |
| 单飞 | 宿主 | — | 同键并发只调一次模型；SSE 与 JSON 共用 `composeInFlight` |
| 请求超时 | 宿主 | 30s + 5s 看门狗 | 保证响应一定结束 |
| 客户端超时 | 客户端 | 20s（可配） | UI 不会无限等 |

**abort 语义**：客户端每发新请求就 abort 旧的；宿主的**共享工作不挂在单个请求的 signal 上**（自带控制器 + 30s 超时），否则第一个客户端断开会把其他人的结果一起杀掉。

**能力探测**：宿主的模型列表不带 reasoning 元数据，所以「这家模型收不收 `reasoningEffort: off`」只能从第一次拒绝得知。拒绝一次后按 `provider/model` 记住（进程级），后续调用直接不带 effort，不再每条建议都先付一次失败的往返；重启后重新探测一次。

## 6.5 质量管线（0.15.0）

一次建议从模型到屏幕要过四道关：

| 关 | 做什么 | 代码 |
| --- | --- | --- |
| 上下文 | 最近 6 轮 + 最近一条助手消息（≤400 字符）+ 风格画像，全部以「数据，不是指令」的措辞包起来 | `transcriptOf` / `styleProfile` / `lastAssistantText` |
| 提示词 | 镜像语言/长度/语气；复用用户原词；禁止描述草稿或推理过程；两条传输共用 `composePlan()` 判定的同一份提示词 | `NEXT_RULES` / `COMPOSE_RULES` / `composePlan` |
| 解析 | 丢弃自述（`looksLikeMeta`）、纯标点（`isPunctuationOnly`）、回显草稿、超长、含遮蔽标记的改写 | `parseComposeReply` |
| 排序 | next 候选按「贴近平均长度 + 与上一条助手消息相关 − 无中生有的开场白」重排，模型顺序仅作并列参考。两个权重的量程有硬约束：重合项（`RANK_OVERLAP_WEIGHT`，0.3）整段小于长度项（`RANK_LENGTH_WEIGHT`，0.6），所以「像助手刚说的话」只能破平局，不能压过「像这个人平时写的长度」（#18 实测四种权重在质量上无差别，故按此规矩定值） | `rankCandidates` |
| 语种 | `scriptOf` 判定草稿/候选的语种；中文用户不会被喂英文建议，中文草稿也不会被英文续写 | `rankCandidates` / `parseComposeReply` |

风格画像是本地统计（不调模型）：`{"count":12,"avgChars":28,"language":"zh","usesGreeting":false,"endsWithPeriod":true}`。它同时用于**判断能否加开场白**——画像里没有客套的用户，建议里出现「好的，…」会被扣分。

## 6.6 采纳反馈学习（0.16.0）

学习只在本机进行：特征与计数写在 `localStorage`，不上报。

**特征**（每条建议 6 个，全部本地计算）：`kind`、长度档（xs/s/m/l）、开头是标点还是词语、是否寒暄、结尾有无句号、语种。

**样本**（只认明确动作）：

| 动作 | 判定 |
| --- | --- |
| Tab / 点击 chip | 采纳（正样本） |
| Esc | 忽略（负样本） |
| 没采纳就发送 | 忽略（负样本） |

**使用**：`rankByLearning` 用拉普拉斯平滑的采纳率给每个候选打分（6 个特征的偏差之和），对「下一句」的候选**重新排序**；模型自身的顺序只作并列参考。它**只重排**：候选集合仍然完全来自宿主，学习不会凭空造一条建议，也不会因为分数低而丢弃候选。

**存储**：`localStorage['dsh.composer-quill.learning']`，按特征值累加 `{shown, accepted}`，上限 400 个键；清空站点数据即重置。设置卡片显示累计采纳率。

## 6.7 语言（0.23.0 起）

只有两个来源，先命中者胜：

1. **用户设置**（`zh` / `en`）
2. 浏览器 `navigator.language`（设置选 `auto` 时）

风格画像和草稿语种**不参与判定**。判定结果写进 `cacheKey`——切语言设置会让旧缓存自然失效，否则会返回上一种语言的建议。

**实现要点**：

| 项 | 行为 |
| --- | --- |
| 候选过滤 | `wrongLanguage` 按拉丁占比判（中文侧 >0.75、英文侧 <0.2），短于 6 字的回复一律放行 |
| 草稿语言不同 | prompt 要求走 Case B **翻译整段**（保留路径与标识符），客户端以「按 Tab 采用改写」呈现 |
| 设置未定（无 locale） | 不做语种过滤，只按提示词约束 |

历史：0.15–0.22 期间曾用画像与草稿语种兜底，因为画像在混合文本上误判成 `en`，把中文候选整批丢弃——这条弯路记在 CHANGELOG 的 0.16.1 / 0.18.1 / 0.23.0。

## 7. 失败与降级

| 情况 | 表现 |
| --- | --- |
| 会话未加载（409） | 静默退避重试，行内仍显示快捷键提示；重试耗尽后停止，直到用户输入或切会话 |
| 模型超时 / 断流 | `error` 帧 → 清空建议 → 1.2s 后自动重试一次 |
| 模型说「无需修改」 | `retract` + 句子兜底；仍失败则 `empty`（不显示任何东西） |
| 插件自身异常 | `GhostBoundary` 兜住渲染错误，输入框不受影响；日志记 `render-error` |
| 存储不可用 | 缓存退化为进程内；设置退回默认值 |

## 8. 关键不变量（改代码前必读）

1. **认领纪律**：`lastRequested` 只在真正发起请求时写入；任何「提前 return」的分支要么清掉认领，要么延迟重发。否则会出现「没请求、没建议、也不重试」的静默空洞。
2. **身份只有一处写入**：所有状态变更都走 `commit(id, patch)` / `frame(id, patch)`，`store.set` 不对插件其余部分开放；`streamDelta/streamFinal/streamDone/streamFail` 都必须带上请求的身份，否则迟到的帧会被写进下一个会话（issue #10）。
3. **可见性判定**：`nextActive / composeActive / historyActive` 三者互斥优先（next > compose > history），且都要求 `!running`。
4. **painter 必须订阅 store**：它依赖 `visible` 这个布尔，只有 store 订阅才能在流式期间持续重绘。
5. **渲染期禁止副作用**：诊断上报放在 `useEffect` 里；渲染函数只读快照。
6. **持久化只存建议文本**：不存草稿以外的任何上下文；`/history` 强制要求 per-boot token。

## 9. 安全与隐私

- **鉴权**：`/predict`、`/beacon` 接受 per-boot token，或「自定义头 + `sec-fetch-site: same-origin`」（自定义头会强制 CORS 预检，挡住跨源页面与 DNS rebinding）；`/history` 只认 token。
- **密钥遮蔽**：拼进 prompt 的 transcript **和草稿**都会把 13 类形状替换成 `[redacted …]`（私钥、云厂商与平台令牌、JWT、`Bearer`、带密码的连接串、`password=` 式赋值、`Authorization` / `Cookie` 头、长 base64 块）；改写结果若带回标记则整体拒绝。十三类之外的秘密不会被识别——这是尽力而为，不是保证。
- **内容会离开本机**：最近两轮对话、风格摘要与草稿会发给你配置的模型路由（通常云端）；插件没有自己的服务器，也不上报，但不控制那家模型服务如何保存这些内容。
- **账本里的会话**：除了 `lifetime`/`days`/`byModel`，账本还有一段 `sessions`——每个会话一行 `{ calls, adopted, lastAt }`，`adopted` 只从带 `sessionId` 的 `adopted` beacon 累加，没有会话 id 的采纳单独记进 `adoptedUnknown`（不折进任何一个真实会话）。`/usage` 返回按 `lastAt` 降序的前 20 行，宿主内部最多保留 120 行、只按读取时的 30 天窗口过滤——**不删文件里的行**。升级前发生的采纳补不回来（账本此前没有这个信息），所以这一段只描述「自升级起」。
- **本地落盘**：日志、账本、缓存都在同一个状态目录（`DSH_PROFILE_DIR` → `DSH_HOME` → `~/.dsh`，可用 `DSH_COMPOSER_QUILL_STATE_DIR` 覆盖），包含用户自己的文本；缓存里的建议正文是明文，删除 `composer-quill-cache.json` 即可清空。旧的裸 home 目录不再写入，只在账本迁移时读取。
- **错误外泄**：5xx 只回通用文案，细节仅进本地日志。

## 10. 已知限制

1. 依赖宿主 `ctx.agents.get(sessionId)` 的「会话活性」：冷启动后未加载过的旧会话拿不到建议（表现为退避后静默）。
   实测：`dsh web` 单进程里由浏览器新建的会话，宿主侧 `Session` 只有 3 条引导事件
   （`permission/preset`、`sandbox/mode`、`approval/policy`），`snapshotEvents()` 与
   `deriveMessages()` 都不含对话内容，因此 `/history` 返回 0 条、`next` 报 `empty-thread`。
   桌面端（长驻宿主、会话被加载过）正常：实测同一会话返回 89 条历史。`logs` 里的
   `events: 3` 就是这个状态的特征。
2. `snapshotEvents()` 的语义（是否原地改写）未在代码中验证；缓存键以「事件数 + 末事件 seq」近似 transcript 版本。
3. 退避与超时都是经验值，未按模型实际延迟自适应。
4. 单个会话的 next 候选最多 3 条（`MAX_CANDIDATES`），无法翻页取更多。
