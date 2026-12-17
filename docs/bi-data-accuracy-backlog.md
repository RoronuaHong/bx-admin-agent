# BI 取数正确性优化待办（2026-12-09 梳理）

> 背景：数据工程师反馈「数据取的不对」。本文做**根因梳理、优化清单，并记录已实施的低风险优化**（见 §5）；不修改业务口径、不凭猜测改数字、不动运行中的服务。
> 范围：`business-data-query` 技能 + BI(Metabase/ClickHouse) 取数链路 + 口径词典/闸门 + 验证闭环。
> 边界：本轮**没有**具体提问/SQL/返回数字，也**没有** BI 凭据做实时复算；文中结论来自仓库文档与代码记录，需用真实案例逐条对号入座。A/B 类（文档与技能文本）低风险优化已实施并通过单元测试，C 类运行时改动未动。

## 0. 结论摘要

「数不对」分四层，主因在口径层：

1. **口径层（主因）**：会员存量反推、首充当新增、设备级虚高、国家口径混用、预聚合中间表、未跑完的当天——都会直接给出错数或反向结论。
2. **SQL 生成层**：过滤值写错（valueMatch 31.3%）、元数据缺描述、JOIN/列名幻觉、分组不完整静默给错值。
3. **工具/结果层**：静默截断让计数/金额系统性偏小、上游故障被译成「库里没有」、闸门误伤/误放行、未执行却当成查过。
4. **治理/验证层**：口径 owner 是占位、A/B 冻结、无端到端冒烟、skill 未触发（`business-data-query` 已于 2026-12-16 恢复，见 §1 P0-1）。

## 1. 待优化清单

状态图例：✅ 已落地（仍需回归）｜🟡 已写进技能/词典，缺真实数据复算｜🔴 开放｜⏸ 冻结/暂缓

### P0

- **P0-1 恢复技能可用**（✅ 已闭环，2026-12-16）
  - 问题：管理页曾显示「已全局关闭」，`business-data-query` 在运行时 `.data/skills-state.json` 的 `disabled` 列表里，索引/`read_skill`/勾选三处都拿不到它。
  - 已完成：从 `disabled` 移除 `business-data-query`（现为 `disabled: []`）；`read_skill` 对禁用技能改为准确文案。
  - 验收：目录接口 `enabled=true`；系统提示索引含该技能一行；`read_skill business-data-query` 能返回正文；`OPEN_ITEMS` 同步闭环。
  - 证据：`apps/agent-server/.data/skills-state.json`（gitignored）；`apps/agent-server/src/skills.ts` `listSkillCatalog`/`readSkill`；`docs/skill-management-plan.md:37,44`。

- **P0-2 业务口径正式签字**（🔴）
  - 问题：10/10 口径状态 `approved`，但 owner 全是 `verify-demo` 占位；18 条 FK 签字全空。收入 `amount` vs `changeAmount`、已支付订单 `=6` vs `IN (3,6)` 仍待业务确认。技术上已生效，治理上没有正式背书。
  - 要做什么：业务 owner 逐条签字并替换占位；回填 `openQuestions`；核对卡片旧口径迁移或标例外。
  - 验收：词典 owner 为真实责任人 + 签字日期；闸门、技能、卡片三处口径一致；冲突项有明确弃用理由。
  - 证据：`docs/bi-metabase-todo.md:214`；`docs/bi-metabase-decisions.md:44-53`。

- **P0-3 会员存量 / 首充口径真实复算**（🟡）
  - 问题：技能与词典已写明「历史存量不能用 `startDate/endDate` 反推，须用开通流水重建」「首充≠新增（64% 为回流、约 2.8 倍）」，但没有看到这两个结论在真实数据上复算通过的记录。
  - 要做什么：选两个基准日，并行跑旧反推查询与流水重建查询，用「新增 − 流失 = 期末 − 期初」交叉验证；首充拆新增/回流/流失三口径。
  - 验收：两基准日存量方向与瀑布对得上；差异可逐项解释；报告里写明用的是哪个口径。
  - 证据：`apps/agent-server/skills/business-data-query/SKILL.md:33-36`；`apps/agent-server/bi-semantic/caliber-glossary.json` `member_stock`/`new_member`。

- **P0-4 账号 / 设备去重回归**（🟡）
  - 问题：`elt_user_full` 一号多机，`guid`/`count()` 计数实测虚高约 1.6 倍；`elt_user_full_history.vipExpireDay` 快照只留近 30 天、有整日缺失，早期偏低且算反趋势。
  - 要做什么：同一问题并行跑 `uniqExact(uid)` 与旧设备口径，记录差异；代码执行器路径（`run_tool_code` 的 pandas）也按 uid 去重。
  - 验收：默认账号口径；用户显式指定 guid 时才用设备口径并注明；差异有书面记录。
  - 证据：`SKILL.md:34,36`；`docs/bi-sql-best-practices.md:95`。

- **P0-5 国家维度实测回归**（🟡）
  - 问题：注册国、设备 IP 国、累计设备明细 `countryCode`、网络/语言推断列、`elt_film_user.country`（实测全空）曾混用，4 道金样必失分；`ipCountryCode` 取值查询曾被硬拒规则静默跳过。
  - 要做什么：按「账号注册国」和「设备 IP 所在国」各跑一组真实查询；确认事实表通过关联键 JOIN 到对应维表；修取值查询被闸门误拦。
  - 验收：#120/#121/#125/#126 通过；交付中写明用的是哪个国家口径；`search_values ipCountryCode` 能返回取值。
  - 证据：`SKILL.md:28-29,97`；`docs/bi-metabase-decisions.md:47`；`docs/bi-metabase-todo.md:137`。

### P1

- **P1-1 过滤值写错（valueMatch 31.3%）**（🟡 技能指路已补，A/B 未跑）
  - 问题：金样 51 题带业务过滤值，旧报告全对仅 15/48；JoinCorrect 为真的 24 题里仍有 10 题值写错。漏得最多的是渠道/应用码、埋点事件名、素材 id。`SKILL.md` 此前未引用 `search_values`，存在「工具已注册但 0 调用」的事故形态。
  - 要做什么：技能里补 `search_values` / `valueAliases` 指路与调用次序；用词字典重跑金样；对 token/轮数成本做 A/B。
  - 已完成（2026-12-09）：`SKILL.md` 步骤 2 已补 `search_values` 指路——过滤值 / 枚举值不确定时（渠道码、事件名、素材 id）先查库内真实取值，不按问题词猜值。
  - 剩余：词字典重跑金样；token/轮数 A/B。
  - 验收：重跑报告给出新 valueMatch 与置信区间；明确是否显著提升；技能文本含工具名。
  - 证据：`docs/bi-metabase-optimization-plan.md:768`；`docs/bi-metabase-todo.md:136,215`。

- **P1-2 元数据补描述**（🔴）
  - 问题：781 个字段只有 207 个有描述，卡片用到却没描述的列 187 个；`channel`、`eventName`、`orderStatus`、`amount` 正是过滤值所在列。
  - 要做什么：在 Metabase 给高频列补描述与取值说明；同步 `search_columns` / `get_caliber_context` 的检索文本。
  - 验收：高频列有描述；留一法召回不下降；模型不再靠猜取值。
  - 证据：`docs/bi-metabase-optimization-plan.md:769`。

- **P1-3 JOIN / 列存在性预检**（✅ 已闭环）
  - 问题：JOIN 引用未声明表/别名、凭一张表字段猜别的表也有同名列、`SELECT` 裸列未进 `GROUP BY`（静默给错值）；历史 Code 47/60 类错误来自已移除的旧 NL→SQL 子系统，当前 `lintSql` 是 fail-open 提示。
  - 已完成（2026-12-16）：本轮新增 `sql-lint.test.ts` G4（多 JOIN 悬空引用、限定列漏分组、合法 self-join/表名即别名不误报）与 G5（适配器两处 `lintSummary(lintSql(...))` 回灌、技能正文含 `search_columns` / `get_table_relationships`），同批 3 文件 44 项相关回归全绿。
  - 验收：旧错误形态有测试固化；技能步骤 3 的取证要求与 lint 回灌在代码/技能里可观测。
  - 证据：`docs/audit/dialog-reply-audit-20261019.md:214-221`；`SKILL.md:18,47-48`；`tests/sql-lint.test.ts`。

- **P1-4 静默截断 / 失败误译回归**（✅ 已闭环）
  - 问题：`result_overflow_mode='break'` 曾让 >1e6 行结果静默截断、金额/计数偏小；Code 115 `UNKNOWN_SETTING` 曾把全部查询打 400 且误导去改 SQL。
  - 已完成（2026-12-16，本轮核验工作区已有改动、非本轮新写）：overflow mode 只接受 `throw` / `break`，空值/乱码/大小写异常一律回落 fail-loud 的 `throw`；`bi-query-settings.test.ts` S9/S10 与 `bi-guardrail-findings.test.ts` 归因断言已核验，锁住“超限报错、故障不说成缺数、Code 115 不必改业务 SQL”。
  - 验收：本轮复跑 3 文件 44 项相关回归全绿（bi-query-settings / bi-guardrail-findings / sql-lint）；不依赖真实 BI。
  - 证据：`docs/agent/REVIEW_FINDINGS_2026-10-17.md:13-14`；`SKILL.md:102`；`tests/bi-query-settings.test.ts`。

- **P1-5 闸门误伤评审**（🔴）
  - 问题：列别名 `as call`、函数 `truncate` 被关键词黑名单误判；`ipCountryCode` 取值查询被国家维度硬拒；`checkCaliber()` 写死列名，与「schema 驱动」原则冲突。
  - 要做什么：关键词只在语句级位置判定；取值查询与分组统计分开；新增口径检查默认走 schema 驱动。
  - 验收：金样不再被误拒；安全闸门与只读语义仍 fail-closed；有评审记录。
  - 证据：`docs/bi-metabase-optimization-plan.md:777`；`docs/audit/dialog-reply-audit-20261019.md:242-244`。

- **P1-6 卡片直查后门**（🔴）
  - 问题：`execute_query(question_id)` 曾直接 `POST /card/:id/query`，绕过 `assertSql` / `lintSql` / SETTINGS / 只读校验，且全量取回后才切片。
  - 要做什么：纳入与原生查询同一校验链和结果上限。
  - 验收：两条路径行为一致；有回归测试。
  - 证据：`docs/agent/REVIEW_FINDINGS_2026-10-17.md:38`。

### P2

- **P2-1 skill 触发端到端**（🟡 用例已补，真实模型复跑待做）
  - 问题：验证基线里出现过 ⚠️ 未触发 `read_skill`、退化为检索+联网。
  - 已完成（2026-12-16）：`tests/bi-skill-gate-e2e.test.ts` 断言首轮系统提示含 `business-data-query` 索引行、`read_skill` 工具可见、技能正文未被提前注入，并跑通 `read_skill` → 技能闸重试 → 取数收敛的端到端链路。
  - 仍缺：真实模型随机触发复跑（mock 模型只能证明链路，不能证明模型一定主动调用）。
  - 证据：`docs/verification-plan-20261019.md:5,78-80,173`；`tests/bi-skill-gate-e2e.test.ts`。

- **P2-2 BI 凭据冒烟**（🔴）
  - 问题：环境无 BI 凭据，2.3/2.5 真实只读 SQL 冒烟无法执行；运行期未端到端验证。
  - 要做什么：运维注入只读凭据，在评测/开发环境跑真实查询。
  - 验收：真实 SQL 冒烟通过并留记录。
  - 证据：`docs/bi-metabase-todo.md:51,134`。

- **P2-3 A/B 全量重跑**（⏸）
  - 问题：用户 2026-11-12 明确暂缓；目标达成记为「0%（未验证）」，优化只有解法没有结果。
  - 要做什么：恢复重跑，对比 JoinCorrect / valueMatch / token / 轮数。
  - 验收：有量化提分与成本数字；「目标达成」不再是 0%。
  - 证据：`docs/bi-metabase-todo.md:183,215`。

- **P2-4 中间表与未同步日交付纪律**（🟡）
  - 问题：`metabase_upload.mid_channel_source_guid` 等中间表与明细口径差数倍、时段覆盖不全；当天未跑完的数据混入均值/环比会造出「断崖下跌」。
  - 要做什么：用中间表必须声明覆盖时段与口径局限；均值/环比/占比/趋势必须剔除未跑完的当天。
  - 验收：交付格式检查里逐条核对；无「只标注却照样计入平均」。
  - 证据：`SKILL.md:38,51,83`。

## 2. 本次不做

- 不根据猜测修改任何业务口径或历史数字；口径以用户/业务签字的既有定义为准。
- 不在没有真实数据复算的情况下宣称「优化已生效」。
- 不改 `SKILL.md` 的 `default: true` 语义（它只控制面板展示，不是能力开关）。
- 不删改 `.codebuddy/` 目录。

## 3. 需要补齐的输入

要定位数据工程师指的那一条具体数字，还需：

1. 原始提问（含时间范围、粒度、过滤条件）。
2. 模型实际生成的 SQL / 使用的工具调用记录。
3. 返回的数字、数据工程师认为正确的数字与依据口径。
4. 发生日期/对话 ID，便于拉 trace 复核。

拿到后按本文 §1 的六类口径逐条对号入座，再决定是改技能、改词典、改闸门，还是修正数据源口径。

## 4. 模型 / 代码职责清单与 `SKILL.md` 自身问题复查（2026-12-09）

> 总纲：`docs/domain-adaptation-guide.md:26`——「语义判断交给模型，服务端只做护栏（不在引擎里写业务 if/else）」。
> 结论：分工本身正确；真正要修的是本节 S 系列技能文本错误，以及 §1 中模型侧信息缺失项。

### 4.1 模型必须做的（语义判断，代码不能替代）

| 环节 | 模型要判断什么 | 为什么代码不能替代 | 证据 |
|---|---|---|---|
| 1 确定问的是什么 | 时间范围、粒度、过滤条件；主体是不是自有业务数据；歧义时「先检索」还是「先问」 | 依赖用户措辞的语义；代码只能给判据（能否举出第二个说得通的解释），不能穷举业务读法 | `SKILL.md:16`；`src/system-prompt.ts:101-103,110-112` |
| 2 找存量口径 | 判断卡片/提问是否「同一口径」；多定义冲突时选主口径并说明弃用理由 | 「语义等价」与「哪个更可靠」是业务权衡，工具只返回定义和列表 | `SKILL.md:17,105,110` |
| 3 取证 | 扫哪些列、用 FK 硬边还是按列名候选、判断「这个来源给不了」再换源 | `search_columns`/`get_table_relationships` 只给证据，是否够用、是否同口径要模型判 | `SKILL.md:18-19,22` |
| 4 取数 | 写 SQL：表/字段/谓词/JOIN/聚合/去重主体；近似 vs 精确是否需用户确认；**未跑完的一天是否剔除** | lint 只看 SQL 结构，判不了「数据今天跑完没有」「这是不是趋势口径」 | `SKILL.md:44-51,72-74`；`scripts/sql-lint-common.mjs` 无第 8 条规则 |
| 5 核对 | 量级是否合理、NULL/空串是否静默排除、瀑布是否平、归因有无维度支撑、回答是否接地 | 确定性校验只能查数值一致/grounding，合理性与因果归因是语义判断 | `SKILL.md:21,111,113`；`docs/verification-plan-20261019.md:50` |
| 6 交付 | 口径契约、四类不确定标注、子问题逐条覆盖、报告语言跟随用户 | 模板能管格式，内容取舍和诚实性说明必须模型做 | `SKILL.md:78-87,95,106-107,112` |
| 护栏恢复 | 被技能闸拦后按提示下一轮重新调 BI 工具，而不是改说「库里没有」 | 编排决策，依赖对拦截文案的理解 | `SKILL.md:118-122`；`src/chat.ts:1294-1298` |

### 4.2 代码确定性承担（不该交给模型）

- **硬闸**：只读语义 fail-closed、技能闸硬拒、连接器范围闸、写操作二次确认。
- **软提示**：SQL 结构体检 7 类规则（LIMIT / 扫描 / 谓词 / 分组 / JOIN / 嵌套 / 列式写法），fail-open 不阻断。
- **资源边界**：查询级 `SETTINGS`、结果超限 `throw`、上游错误分类、查询缓存去重。
- **取数工具**：`get_database_schema`、`search_columns`、`search_values`、`get_table_relationships`（18 条 FK 硬边）、`list_cards`/`get_card`、`construct_query`/`run_native_query`。
- **事后校验**：数值一致性、grounding 两阶段核验、输出 schema、在线评测七维确定性打分——**不做 LLM-as-judge**（`docs/SECURITY.md:321`）。

### 4.3 技能文本自身确认问题（S 系列）

状态图例同 §1。

- **S-1 护栏章节事实错误**（✅ 已闭环）
  - 问题：`SKILL.md` 护栏章节把两道闸混为一谈——专名提示确实 advisory/fail-open，但 BI 技能闸 `ownBusinessToolRefusal` 是硬拒；且检查的是「本批工具调用开始前已可见的技能」，**同一批刚 `read_skill` 完仍会被拦，下一次助手工具轮重试**。文档说「读完自动放行、不再阻断」会让模型按文档操作仍取不到数。
  - 已完成（2026-12-09）：拆成「专名提示（advisory）」与「BI 技能闸（硬拒）」两段；写明同批 `read_skill` 后本批仍拦、下一次工具轮直接重试，且不得表述成连接失败/没有数据。
  - 已完成（2026-12-16）：循环在同批拦截后主动回灌重试引导；补 `tests/bi-skill-gate-e2e.test.ts`，断言首次 BI 未执行、下一次工具轮重试成功、`callMcpTool` 只调用一次。
  - 验收：文本、运行时与端到端用例一致。
  - 证据：`SKILL.md`「被专名护栏挡住时的恢复步骤」、`tests/bi-skill-gate-e2e.test.ts` vs `src/chat.ts`。

- **S-2 lint 能力过度承诺**（✅ 已修）
  - 问题：`SKILL.md` 曾写「工具会在执行前把上面这些体检出来」，但 8 条里第 8 条（未跑完的一天）没有任何 lint 规则。
  - 已完成（2026-12-09）：改为「结构类（第 1–7 条）工具会体检；第 8 条属业务时点判断，工具不会提示，必须自己识别」。
  - 验收：技能不再承诺工具检查第 8 条。
  - 证据：`SKILL.md`「SQL 怎么写」末段。

- **S-3 补充文档一致性声明不实**（✅ 已修）
  - 问题：`SKILL.md` 曾说 `docs/bi-sql-best-practices.md`「内容与此处一致」，但该文件是另一套 20 条判据、缺第 8 条。
  - 已完成（2026-12-09）：双向修——技能改为「补充文档侧重 SQL 结构判据，业务时点类以本技能为准」；`docs/bi-sql-best-practices.md` 新增 §2.9「不由静态体检覆盖的业务时点规则（无 lint 码）」，把「未跑完的一天」写进去，不新增 lint 码。
  - 验收：两处不再互相矛盾。
  - 证据：`SKILL.md`「SQL 怎么写」引用段；`docs/bi-sql-best-practices.md:125+`。

- **S-4 歧义处理自相矛盾**（✅ 已修）
  - 问题：`SKILL.md` 步骤 1 要求「检索分不开再问」（与系统提示第 6/8 条一致）；但「多语言」与「注意」要求「不要卡住等确认，选最贴近口径先算并标注」。同一情形两套指令。
  - 已完成（2026-12-09）：统一判据——**会改变数字或动作的关键歧义按步骤 1 先澄清**；可并列交付的歧义（如语言 / 地区两套口径）按可得口径先算并标注另一种，不卡住等确认；两处互相指向，避免各自被读成通用规则。
  - 验收：三处措辞一致，且与 `system-prompt.ts:101-103,110-112` 不冲突。
  - 证据：`SKILL.md` 步骤 1、「多语言与国际化支持」、「注意」。

- **S-5 Markdown 加粗嵌套错误**（✅ 已修）
  - `SKILL.md` 步骤 2 原来的 `**先找存量口径；有就**直接执行**，不要照着重写**` 渲染错位，重点「直接执行」不突出。
  - 已完成（2026-12-09）：改为 `**先找存量口径；有就直接执行，不要照着重写**`，并保留承重短语「直接执行」「不要只读它的定义」（`bi-tool-ergonomics.test.ts [O]` 依赖）。
  - 验收：加粗范围正确、测试通过。

### 4.4 复查确认「不是问题」的部分

- 「陌生库探查」= `apps/agent-server/skills/schema-probe/`，「指标口径核对」= `skills/metric-caliber-check/`，引用都在，不是死引用。
- 所有提到的工具名都已注册：`search_columns`、`get_table_relationships`、`list_cards`/`get_card`、`construct_query`、`execute_query`、`execute_sql`、`query`、`get_database_schema`、`search_values`、`get_metric_definitions`、`get_caliber_context`、内置 `read_skill`/`run_tool_code`。
- 系统提示第 6/8 条确实存在且与技能引用一致（`src/system-prompt.ts:101-103,110-112`）；`read_skill` 参数是目录名，示例写法正确。
- guid 计数告警确实实现于 `src/tool-code-lint.ts:20-34`。
- frontmatter 合规（`name`/`description`/`roles: generic`/`default: true`），正文 123 行未超 500 行提示线。

## 5. 影响面分类与已实施的低风险优化（2026-12-09）

判断口径：**「影响现有 Deep Agent」= 改引擎代码 / 运行时闸门 / 工具注册 / system prompt / 词典生效状态 / 运行配置**。只改文档或技能正文不动这些，即归为低风险。**2026-12-09 梳理时技能全局关闭、对现有对话零影响；2026-12-16 已恢复启用，后续技能正文改动会直接影响现有对话。**

### 5.1 分类

| 类别 | 包含项 | 对 Deep Agent 的影响 | 本轮处理 |
|---|---|---|---|
| **A 零运行时影响** | `docs/bi-sql-best-practices.md` §2.9 补「未跑完的一天」；`docs/README.md` 索引；待办文档状态更新 | 纯文档，引擎不读这些文件 | ✅ 已实施 |
| **B 只改技能文本** | P1-1 技能指路（`search_values`）；S-1～S-5；P2-4 交付纪律（原有） | 不动引擎/闸门/工具；技能已恢复启用；S-1 的门禁时序已补端到端用例与主动重试 | ✅ 已实施并闭环（2026-12-16） |
| **C 会影响运行时** | P0-1 打开技能；P0-2 口径签字改词典；P0-3/4/5 真实复算；P1-5 闸门误伤；P1-6 卡片直查后门；P2-1 skill 真机复跑；P2-2 凭据冒烟；P2-3 A/B 重跑 | 改能力可用性、闸门行为、词典/配置或产生真实查询 | 🟡 P0-1 与 P2-1 用例骨架已闭环；其余待业务签字 / 凭据 / 专项评审 |

### 5.2 已实施改动清单

- `apps/agent-server/skills/business-data-query/SKILL.md`
  - 步骤 1：关键歧义先澄清，可并列交付的歧义先算并标注（S-4）。
  - 步骤 2：修复加粗嵌套（S-5），补 `search_values` 指路（P1-1）。
  - 「SQL 怎么写」末段：改为「结构类第 1–7 条工具体检；第 8 条业务时点自己识别」（S-2）；引用段改为「补充文档侧重结构判据，业务时点以本技能为准」（S-3）。
  - 「多语言」与「注意」：明确可并列交付例外，消除与步骤 1 的冲突（S-4）。
  - 「被专名护栏挡住时」：拆开 advisory 专名提示与硬拒 BI 技能闸，写明同批 `read_skill` 后下一次助手工具轮重试（同一次请求内，无需用户重新发问）；运行时已主动回灌重试引导并有 E2E 用例（S-1）。
- `docs/bi-sql-best-practices.md`：新增 §2.9「不由静态体检覆盖的业务时点规则（无 lint 码）」，补上「未跑完的一天」，不新增 lint 码（S-3）。
- 本待办文档：S-1～S-5 标记已修，P1-1 标记「技能指路已补、A/B 未跑」。

### 5.3 验证

- 承重短语保留：`直接执行` / `不要只读它的定义` / `大结果不要往回捞` / `重新发一条已经聚合好的查询` / `换一个候选来源试一次` / `不要说成` / `逐个子问题过一遍` / `先把能答的部分答完并交付` / `## SQL 怎么写` / `结果集要有界` / `谓词要可裁剪` / `分组要完整` / `别写出笛卡尔积` / `docs/bi-sql-best-practices.md`；步骤编号仍连续。
- 验证命令（在 `apps/agent-server` 下）：`npx vitest run tests/bi-tool-ergonomics.test.ts tests/skills-local.test.ts --reporter=dot`。
- 结果：**2 个测试文件 / 26 个用例全通过**（2026-12-09 实测）；`bi-tool-ergonomics` 单独跑为 21/21。未跑全量套件，未做真实 BI 查询冒烟。
