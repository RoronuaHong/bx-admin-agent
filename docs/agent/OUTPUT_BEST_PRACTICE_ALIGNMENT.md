# 输出质量 vs 最佳实践 · 对齐对照（含示例）

> 2026-10-17，基于三份审查（`REVIEW_FINDINGS_OUTPUT_QUALITY_2026-10-17.md` 三子 agent + `REVIEW_FINDINGS_2026-10-17.md` 护栏 + `GUARDRAIL_REMEDIATION_ROADMAP.md`）+ 联网检索的**输出规范最佳实践**。
> 状态图例：✅ 已对齐　⚠️ 部分对齐（有机制但不强制/有缺口）　❌ 未对齐（缺失或失效）
> 所有结论以当前 `src` 实际代码为准（注：`src/analytics/*`、`src/output-tools.ts` 当前快照不存在，最终回答是模型 `outcome.text` 原样上屏）。

## 最佳实践依据（检索）
- **结论先行 + 总分总 + 数字可溯源**：CSDN「结论先行协议」、Pydantic AI structured output、Anthropic Output Styles。
- **text-to-SQL 质量**：schema 感知 + 安全边界 + 自纠错（d23.io、arXiv 2512.22250）、「Text-to-SQL Agent 落地：Schema 感知、安全边界与自纠错」——生成后必须**验算**（聚合口径、成本/超时）。
- **结构化排版**：SQL/JSON 用代码块、结构化数据用表格、重点数字突出、净化不可信内容（DOMPurify）。

---

## 总表（逐项状态）

| # | 维度 | 检查项 | 最佳实践要求 | 状态 | 证据 |
|---|---|---|---|---|---|
| S1 | SQL | 编译期静态校验（GROUP BY/聚合/别名） | 生成即校验，错误不靠运行时静默 | ❌ | 仅 fail-open `lintSql` |
| S2 | SQL | 静默给错数防护（截断/超行） | 触及上限必须明示 | ✅ | `result_overflow_mode` 默认 `'throw'`（fail-loud） |
| S3 | SQL | 只读校验 | 写操作 fail-closed | ⚠️ | `runSql` 强拦（2026-12-28 `get_field_values` 兜底聚合已归口 `runSql`）；`execute_query`/`query` 的 `question_id` 分支仍绕过 |
| S4 | SQL | 方言/版本兼容 | 非 ClickHouse 不注入 CK 语法 | ✅ | 2026-12-28：`runSql` 经 `getDatabaseMetadata(wid)` 取 engine、`isClickHouseEngine` 门控，仅 ClickHouse 系追加 SETTINGS；未知/非 CK 不注入；115 自动剥离 SETTINGS 重试一次 |
| S5 | SQL | 重聚合护栏 | 高基数/长窗拦截 | ✅ | `HEAVY` 已覆盖 `uniqExactIf/Array/State/OrNull` 家族 |
| O1 | 正确率 | 结论先行 + 总分总 | 运行时强制结构 | ⚠️ | `WRAP_UP_HINT` 结构硬指令 + `wrapUpWith`/`hasCaliberSection` 校验闭环已落地；主循环流式合成轮仍靠契约 |
| O2 | 正确率 | 数字可溯源 / 不编造 | 零证据不收束 | ✅ | `grounding` 两阶段强；`enforceGrounding` 已按「角色声明 OR 本轮有外部数据源工具」动态开启（`src/chat.ts:4804`），通用角色取数同样受拦 |
| O3 | 正确率 | 合计 / 汇总自检 | 服务端确定性重算 | ⚠️ | 部分落地：`src/numeric-verify.ts` L1 跨源「共 N 条」+ L2「分项:数字 vs 合计」+ L3 Markdown 表格明细列求和 vs 合计行（`GROUNDING_NUMERIC_VERIFY` 默认 on，`tests/numeric-verify.test.ts` 21 例）；仍缺结构化明细求和 |
| O4 | 正确率 | 中文表头 / 枚举翻译 | 服务端翻译层 | ❌ | `label-dictionary.ts` 为空字典、仅 `export_data` 生效；聊天正文表头=模型键名，枚举直出 |
| O5 | 正确率 | 口径 / 来源声明 | 运行时强制 | ⚠️ | 已有结构硬指令 + `hasCaliberSection` 校验闭环；主循环流式合成轮仍靠契约 |
| P1 | 排版 | 图表深色主题 | 随主题切换 | ✅ | 2026-12-28 核实已落地：`ChartCard.vue:32-36` `isDark()` 读 `data-theme`、`themeObserver` 监听属性、卡片用 `var(--surface)` |
| P2 | 排版 | 代码块语法高亮 | SQL/JSON 着色 | ✅ | 2026-12-28 核实已落地：`chat-richtext.ts` highlight.js 同步高亮 + `chat-code.css` 双主题 `.hljs-*` token 色 |
| P3 | 排版 | 不可信内容净化 | 链接 target/rel 加固 | ✅ | 2026-12-28 闭环：markdown 链接 `link_open` + 原始 `<a>` 经 `hardenAnchorRel` hook 补 `target=_blank`/`rel="noopener noreferrer"`（`chat-richtext-anchor.test.ts`） |
| P4 | 排版 | 表格 / 长文 a11y | scope、折叠 | ✅ | `chat-richtext.ts` 已做 |
| P5 | 排版 | 关键标签主题适配 | 深色可读 | ✅ | 2026-12-28 核实已落地：`styles.css:48,80` 双主题 `--text: var(--ink)`，`support-label` 随主题反色 |
| P6 | 排版 | 结论视觉强调 | 重点数字突出 | ✅ | 2026-12-28 闭环：`bubble.css` 为 `mark`/`strong`/含强调 `blockquote` 增主题化强调样式 |

---

## 一、SQL 质量

### S1 ❌ 编译期静态校验缺失
- **最佳实践**：gold SQL 在编译期校验 GROUP BY 完整性、聚合/别名一致性、窗口函数、`SELECT *`，错误在生成时拦截而非 ClickHouse 执行后静默给错值。
- **现状**：唯一静态校验是运行时 **fail-open** 的 `lintSql`（`sql-lint-common.mjs`），只提示不拦；`JOIN_DANGLING_REF` 仅正则、对子查询/CTE 覆盖有限。
- **当前问题示例**：模型生成
  ```sql
  SELECT region, uniqExactIf(guid, is_paid) FROM elt_watch_detail GROUP BY region
  ```
  CK 宽松模式下 `uniqExactIf` 内部列 `guid` 不在 GROUP BY 也可能"跑通"，返回**口径错的值**而非报错；无任何编译期拦截。
- **目标示例**：编译期 `validateGoldGroupBy` 命中 → 返回 `verified_query_gold_group_by:<id>` 拒绝，提示"检查 SELECT 列是否都落在 GROUP BY 或聚合内"，绝不把 CK 原始异常抛给用户。

### S2 ✅ 静默给错数防护（默认 fail-loud）
- **现状**：`bi-query-settings.mjs` 默认 `max_result_rows=1e6` + `result_overflow_mode='throw'`（fail-loud：触及上限直接报错而非静默截断给半截数据）；旧 `break` 静默截断行为仍可通过 `BI_CH_RESULT_OVERFLOW_MODE=break` 显式还原（看板场景）。`classifyUpstreamError` 已识别 Code 115 / UNKNOWN_SETTING（如自动追加的 `max_estimated_execution_cost` 在目标 CH 版本不支持）。
- **原问题示例**：某高基数 `GROUP BY user_id` 返回 1.2M 行 → CK 静默砍到 1M，**金额/计数系统性偏小，无任何提示**——比报错更危险。默认改 `'throw'` 后该路径默认报错而非静默给错数。
- **残留（非默认路径）**：`runSql` 仍只按工具 `limit` 判截断，未读 CK `rows_truncated`；若显式设 `break`，截断仍无提示。属可观测加固项，不影响默认 fail-loud 语义。

### S3 ⚠️ 只读校验（有强拦但有后门）
- ✅：`runSql → assertSql → isReadOnlySql`（fail-closed，拦 INSERT/UPDATE/DELETE/DDL）。
- ✅ 2026-12-28：`get_field_values` 兜底聚合 SQL 已归口 `runSql`（`{ data:true }` 结构化返回 + 缓存，不再直连 `/dataset`），与原生取数共用校验/SETTINGS/反馈链。
- ❌：`execute_query(question_id)` 与 `query` 的 question_id 分支直接 `POST /card/:id/query`，**绕过 lint/SETTINGS/只读/口径硬拦**（`metabase-mcp.mjs:839/892`）。

### S4 ❌ 方言/版本兼容
- **现状**：`runSql`（`metabase-mcp.mjs:251`）无条件 `appendClickHouseSettings`（CK 专有语法），未先取 engine；非 CK 引擎（误填/未来 PG/MySQL/H2）会语法错误 400。
- **目标**：取 engine，仅 ClickHouse 系才 append；wid 归一化上提共用。

### S5 ✅ 重聚合护栏已覆盖变体
- **现状**：`HEAVY_EXACT_AGG_NOWINDOW` 正则已改为 `/\buniq\s*exact\s*\w*\s*\(/i`，覆盖 `uniqExactIf(`/`uniqExactArray`/`uniqExactState` 等线上事故形态（见 `GUARDRAIL_REMEDIATION_ROADMAP.md` P0-5）。

---

## 二、输出正确率与总结质量

### O1 ⚠️ 结论先行 / 总分总（结构硬指令已落地，运行时判定以主循环契约为准）
- **最佳实践**：先给结论（数字+口径），再展开明细；长文有总分总骨架。
- **现状**：`ANSWER_SHAPE_EXAMPLE` 仍只示范骨架；本轮已补 `WRAP_UP_HINT` 结构硬指令与 `wrapUpWith`/`hasCaliberSection` 校验闭环（见总表），主循环流式合成轮的结构判定仍以契约回归为准。
- **当前问题示例**（弱模型可能产出）：
  > | 区域 | 新增用户 |
  > |---|---|
  > | 华东 | 420 |
  > | 华北 | 310 |
  > | … | … |
  >
  > （直接贴 30 行表，没有任何结论句、口径、来源）
- **目标示例**（最佳实践）：
  > **结论**：近 7 天（2026-10-10~17）新增用户共 1,200，华东占比 35% 最高。
  > **口径**：按注册时间、全部状态、已排除 3 条状态为空的记录。**来源**：`<接口/表>`。
  > **明细**：华东 420 / 华北 310 / 华南 280 / 其它 190。需按城市拆分可再取。

### O2 ✅ 数字可溯源 / 不编造
- ✅ 已落地：`grounding.ts` 零证据拦截 + 受约束诚实兜底 + 两阶段核验（抽断言/判支持，来源走服务端集合比对）。
- ✅ 通用角色缺口已补（2026-12-22 状态对齐）：`roles.ts` 虽未给通用角色声明 `enforceGrounding`，但 `src/chat.ts:4804` 已改为 `roleEnforceGrounding === true || hasExternalDataSource(groundingTools)`——本轮存在外部数据源工具（MCP/联网/知识库）时动态开启，通用角色做数据查询零工具数据给具体事实同样受拦（`tests/hallucination-contract.test.ts:56-82` 锁住）。仅挂工作区工具时不开启，避免把写代码/翻译逼去凑证据。

### O3 ⚠️ 合计 / 汇总自检（2026-12-28 核实已部分落地）
- ✅ 部分落地：`src/numeric-verify.ts`（O3 整改项）零模型调用、fail-soft 两层校验——L1 `verifyCrossSource` 比对工具文本「共 N 条」与回答总数（64-82）；L2 `verifySelfSum` 比对回答内「分项: 数字」行与「合计/总计: N」（85-110）。已接入主链 `src/chat.ts:100,457-458,2920-2936`（`GROUNDING_NUMERIC_VERIFY` 默认 `"on"`），不一致则 `buildNumericHint` 回灌复核一轮（不阻断）；`tests/numeric-verify.test.ts` 8-130 锁住。
- ✅ L3（2026-12-28）：`verifyTableSum` 解析 Markdown 表格明细列求和 vs 合计行（`TABLE_ROW_RE`/`PURE_INT_RE`，单表+合计行仅一整数列锁定数值列+≥2 整数明细，排除年份/与合计同值；表格行从 L2 散文通道剥离避免重复计入）；`tests/numeric-verify.test.ts` 补 6 例（21/21）。
- ❌ 仍缺：L2 只认 `标签: 数字` 行（`PART_RE` `:29`），不解析 JSON 结构化明细；L1 不对工具明细行做确定性求和（区别于 `schedule-alert.ts:204-236`）。
- **目标**：扩展 `numeric-verify.ts` 增加结构化明细求和功能（不触及主循环，fail-soft 低风险）。

### O4 ❌ 中文表头 / 枚举翻译层缺失
- **现状**：`builtins.ts:855`"对象的键就是表头文字，可直接用中文键名"——表头完全靠模型自觉填中文；枚举值（如 `PENDING`/`active`）原样透传，无服务端映射。
- **当前问题示例**：
  > | status | created_at | client_type |
  > |---|---|---|
  > | PENDING | 2026-10-15 08:12 | 3 |
- **目标示例**（最佳实践，服务端至少告警/可映射）：
  > | 状态 | 创建时间 | 客户端类型 |
  > |---|---|---|
  > | 待处理 | 2026-10-15 08:12 | Android |

### O5 ⚠️ 口径 / 来源声明
- **现状**：总表所列结构硬指令 + `hasCaliberSection` 校验闭环已落地；`grounding.ts` 的 verify 仍只查"来源是否存在"，不查"是否声明"，主循环流式合成轮的无口径吻合结论仍靠契约兜底。

---

## 三、排版与输出规范

### P1 ✅ 图表深色主题（2026-12-28 核实已落地，下文为改前快照）
- **现行代码**：`ChartCard.vue:32-36` `isDark()` 已改读 `document.documentElement.getAttribute("data-theme")==="dark"`；`:586-590` `themeObserver` 监听 `attributeFilter:["data-theme"]`；G6 `:92` `dark/light`、G2 `:114` `classicDark/classic`；卡片背景 `:638` 用 `var(--surface,#fff)`，`styles.css:45-52,80-84` 双主题已声明 `--text/--surface/--border/--warn`。
- ~~改前现状~~：`isDark()` 读 `.dark` 类（全仓无），G2/G6 始终 light 渲染；`themeObserver` 监听 `class` 不触发。

### P2 ✅ 代码块语法高亮（2026-12-28 核实已落地，下文为改前快照）
- **现行代码**：`chat-richtext.ts:1-13,20-33` 引入 `highlight.js/lib/common` 并向 `MarkdownIt` 传 `highlight: highlightCode`（同步高亮，失败自动识别/默认转义）；`chat-code.css:1-96` 为浅/深双主题定义 `.hljs-*` token 色；`apps/web/package.json:21` 配套依赖。
- ~~改前现状~~：markdown-it 未传 `highlight`，SQL/JSON 全为等宽纯文本。

### P3 ✅ 不可信内容净化（2026-12-28 闭环原始 `<a>` Tabnabbing 缺口）
- ✅：DOMPurify 自定义 `ALLOWED_TAGS/ATTR` + `ALLOWED_URI_REGEXP` 拦截 `javascript:` + 净化 `style` 属性白名单，链路扎实（`chat-richtext.ts:28-66`）。
- ✅（2026-12-28）：导出 `hardenAnchorRel`，在 `afterSanitizeAttributes` hook 内给原始 HTML `<a>` 补 `target="_blank"` + `rel="noopener noreferrer"`（只补不删、保留 `nofollow` 等既有 token）；markdown 链接仍由 `link_open` 规则加固；`apps/web/tests/chat-richtext-anchor.test.ts` 锁住（见 `OPEN_ITEMS.md:33`）。
- ~~改前缺口~~：原始 HTML `<a href="https://evil">` 经 `html:true` 透传不补 `target/rel`，存在反向 Tabnabbing 风险。

### P4 ✅ 表格 / 长文 a11y
- `chat-richtext.ts` 自动补 `scope=col/row`、>12 行表与工具轨迹默认折叠、标题层级降一级避免跳级——对齐最佳实践。

### P5 ✅ support-label 深色可读（2026-12-28 核实已落地，下文为改前快照）
- **现行代码**：`bubble.css:787-795` 仍写 `color: var(--text,#1f2430)`，但 `styles.css:48,80` 已在 `:root` 与 `html[data-theme="dark"]` 下统一声明 `--text: var(--ink)`（浅 `#141413` / 深 `#f2f2ec`），回退深字不再生效；`chat-page.css:3232-3248` 的 high/review/alert band 只改半透明背景，`missing/low` 用主题感知 `--muted`。
- ~~改前现状~~：`--text` 未定义回退深色，深色下对比度 ~1.2:1（违 WCAG 1.4.3）。

### P6 ✅ 结论视觉强调（2026-12-28 闭环）
- **现行代码**：`bubble.css` 为 `.md :deep(mark)`（`--warn-soft` 底色 + `--accent` 下划线）、`.md :deep(strong)`（`--accent` 混入 `--ink`）、`.md :deep(blockquote):has(strong)` / `:has(mark)`（`--accent-soft` 底 + 3px `--accent` 左轨）增主题化强调，浅/深双主题可读（见 `OPEN_ITEMS.md:33`）。
- ~~改前现状~~：`.md` 只统一排版，`<mark>` 无样式，无结论卡片/数字高亮。

---

## 四、整改优先级（回指路线图批次 6）
1. **输出正确率**（最高优先，会直接给错数）：O3 服务端合计复核（仅剩表格求和）+ O4 中文表头/枚举翻译层 + O1/O5 结构判定（O2 通用角色 `enforceGrounding` 已闭环）
2. **SQL 质量**：S1 gold SQL 静态校验 + S4 方言兼容 + S3 `execute_query`/`query` 的 `question_id` 后门（S2 截断明示、S5 HEAVY 补网、`get_field_values` 归口 `runSql`、`MULTI_JOIN_UNBOUNDED` 文案校准已闭环）
3. **排版**：✅ P1+P5 深色适配、P3 原始 `<a>` 加固、P2 高亮、P6 结论视觉强调均已于 2026-12-28 闭环或核实已落地；仅剩 M2 warn 药丸 / M6 M7 表格包裹与流式性能
