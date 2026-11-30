# 0.33.17 — 三条「写在表旁」的缺口，各补一条会红的检查

0.33.16 的规则表遍历之后，我在 CHANGELOG 里留了三行「仍然没有覆盖」，那不是免责声明，是待办。这一版把它们各自变成一条会失败的检查；其中一条当场抓到一个真缺陷——转录预算实际能被超出**一倍多**。

## 行为变化

| 之前 | 现在 |
| --- | --- |
| 词表里可能有没人用的键，删了也没人知道 | 一条检查把两份词表的每条键拿去源码里找出处，发现两条死键：`usage.failed`（早被 `usage.failedDetail` 取代）、`settings.language.auto`（并进了带 `{locale}` 的 `autoWith`），已删 |
| 「跟随系统」选项的括号写死在代码里 | 走 `settings.language.autoWith` 的 `{locale}` 占位符，中英各自成句 |
| 转录预算只校验「越往外越大」这种形状 | 造 400 条消息实测：行数 ≤ `rows`、字符 ≤ `chars`、最新一行必须在；最新一行单独超预算时必须被 `shorten` 成 `[… omitted …]` |
| **预算用完后，更早的消息被压到 40 字下限继续收** | 预算真的是上限：实测 3200 字预算从 **7216 字** 回到 **3151 字** |
| `META_PATTERNS` 的样本是自造句子 | 负样本是探针真跑出来的 44 条建议（`dev/probes/meta-corpus.json`，去重、全部已上屏），正面样本只引用本仓记录过的两句，并断言那句话仍在 `CHANGELOG.md` 里 |

## 那个真缺陷值多少

`transcriptOf()` 从尾部往前收行，每行按 `JSON.stringify` 长度记账。预算是 3200，但代码在「放不下」时会把更早的消息压到 `Math.max(40, …)` 的 40 字下限，然后仍然收下——于是 400 条消息的会话产出 **7216 字**，模型拿到的是两倍于预算的转录。预算之所以没炸成本，是因为它同时受 `rows` 限制，而 200 行的小消息远小于 3200 字也很少见；一旦消息短、轮次多，就会稳定超出。

修法是一行：剩余空间不足一行时停止，而不是继续塞 40 字的碎片。变异（去掉这一行）立刻回到 7216 字并让检查变红。

## 三条检查各自怎么被证明会失败

| 检查 | 变异 |
| --- | --- |
| 没有死键 | 往词表里塞一条 `'zz.dead': '没人用'` → `dead translation keys: zz.dead` |
| 预算真的是上限 | 去掉那道 `break` → `chars 7216`，红 |
| meta 语料没被判错 | 往真实语料里塞一句「无需补写，草稿已经完整。」→ 红 |

## 验证

- `npm test`：**261** 条（0.33.16 是 258，新增 3 条）
- 浏览器场景：**83/83**
- `npx tsc -p tsconfig.json`：0 错误
- `npm run check:client`：`client.js matches client/ sources.`
- `npm run check:version`：`0.33.17 (package.json, client/prelude.js and client.js agree)`
- `npm pack --dry-run`：37 文件

## 升级

浏览器端与宿主都改过（`client/`、`index.js` 的 `transcriptOf`），重启 DSH 才会全量生效；`Ctrl+R` 只更新浏览器那一半。

## 仍然没做

`dev/probes/meta-corpus.json` 只有 44 条，且全部来自同一次探针的参数（`deepseek-flash`、`temperature: 1`）。要让它随真实使用长大，得靠开启 capture 跑一周，把 `capture` 行的 `tail` 并进语料——那是下一步，不是这一版。
