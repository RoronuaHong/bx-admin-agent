# 未完成事项总清单（2026-12-09 汇总，2026-12-16 复核更新）

> 来源：全量梳理 `docs/` 下 87 个 `.md` 及其引用的代码 / 配置；同一事项在多处出现时，**以最新或权威文档为主**，其余列为“重复来源”。
> 状态：🔴 待决策/阻塞 ｜ 🟡 待验证/待回归 ｜ ⏸ 冻结/暂缓 ｜ ⚪ 历史/文档清理。
> 本清单**只汇总未完成项**，不代表全部应立即做；需要改运行时、业务签字、凭据或 A/B 的项，按各来源文档的阻塞条件推进。

## 0. 已闭环 / 状态更正（不列入下方待办）

- **2026-12-09 已闭环**：`business-data-query` 技能 S-1（护栏章节文本）、S-2（lint 能力措辞）、S-3（补充文档一致性）、S-4（歧义判据）、S-5（加粗格式）；P1-1 的 `search_values` 技能指路；`docs/bi-sql-best-practices.md` §2.9 补「未跑完的一天」。验证：`bi-tool-ergonomics` + `skills-local` 26/26 通过。
- **2026-12-16 已闭环**：P0-1 恢复 `business-data-query`（`.data/skills-state.json` 的 `disabled` 已清空）；`read_skill` 对禁用技能改为准确文案；BI 技能闸把系统提示已注入的技能视为可见，并在同批 `read_skill` 拦截后主动引导下一次工具轮重试；技能示例去重口径改为「用户给定时照做，趋势 / 看板优先 `uniq()` 近似」；S-1 补了 `tests/bi-skill-gate-e2e.test.ts`（同批拦截 → 下一次工具轮重试成功）。
- **P2-2 状态更正**：`apps/agent-server/.env` 已填 `BI_API_KEY` 与 `BI_BASE_URL`（值不记录），`BI_READONLY_API_KEY` 为空；本环境向已配置 BI 地址发 `/api/database` 请求超时，真实只读冒烟仍未能完成，不能直接判定凭据可用。
- **2026-12-16 已闭环（本轮核验工作区已有改动，非本轮新写）**：P1-4 静默截断 / 失败误译回归——overflow mode 收敛为 `throw`/`break` 且非法值 fail-loud；S9/S10 与 Code 115 归因断言已核验，3 文件 44 项相关回归全绿。
- **2026-12-16 已闭环**：P1-3 JOIN / 列存在性预检——本轮新增多 JOIN 悬空引用、限定列漏分组回归，并锁住适配器 lint 回灌与技能取证要求；同批 3 文件 44 项相关回归全绿。
- **2026-12-16 已闭环**：`tool_result.executed` 契约——`tests/tool-result-executed.test.ts` 锁住 13+ 个 yield 分支显式声明、拒绝类 `false`、执行类 `true`。
- **2026-12-16 已闭环**：前端「未执行」语义与 a11y——`subagentDotClass` 改为 `err`/`muted`/`ok`，确认双主题 `--warn` 已存在，补 `.step.warn .step-status`（既有）、`.mcp-dot.muted`、状态点 `aria-hidden` 与 reduced-motion 停脉冲；`tests/tool-status-mapping.test.ts` 锁住映射。
- **2026-12-16 已闭环**：`pnpm audit` / `pnpm why` 已执行——通过 `pnpm-workspace.yaml` overrides 修 `cross-spawn` / `unzipper`，直接升 `mongodb@^7.9.0`、`dompurify@^3.5.0`；剩 1 条 moderate `glob@7.2.0`（exceljs→archiver-utils 传递，patched 需 major 14，强升风险高，记为上游依赖例外）。
- **2026-12-16 已闭环**：未执行语义丢失（REVIEW_FINDINGS 的 P1-6/P1-10，**不是** BI backlog 的 P1-6 卡片后门）——废弃按点名记账的 `usedOwnBusiness`，公开检索判据只看 `ownBusinessExecuted`（上游失败也算执行过）；`app.ts` 新增 `rebuildStepsFromEvents`，快照重建保留 `refused`，无结果记 `interrupted`。`tests/tool-result-executed.test.ts` + `tests/snapshot-steps-executed.test.ts` 锁住。
- **2026-12-16 部分闭环**：P2-1 skill 触发——`tests/bi-skill-gate-e2e.test.ts` 断言技能索引、`read_skill` 工具可见、首轮不注入正文与完整取数链路；真实模型随机触发复跑仍待。
- **2026-12-17 文档状态回写（零风险，未改运行时）**：补齐同文档自相矛盾的 7 处——`AGENT_CHARTER:417`（方案 C 已落地 / 编排层已移除）、`bi-data-accuracy-backlog:14`（技能已恢复）、`engineering-optimization-review:33,78-84`（幽灵脚本与历史值已订正）、`GUARDRAIL_REMEDIATION_ROADMAP:23,99,103`（P0-4 / P1-1/2/6/10 已闭环移出待整改）、`bi-metabase-todo:135-136`（`search_values` 技能指路已补）、`phase2-plan:404`（41 键门禁已固化）。业务口径与运行时不受影响。
- **2026-12-17 失效引用标注（零风险，同上）**：`text2sql-text2api-plan.md:474` 的一次性脚本 `_complex-battery.mjs`、`agent/README.md:27,38,60,63` 的实现计划链接 / `agent-docs.ts` 落点 / analytics 配置与命令，均补「已随清理移除、勿照抄」标注并指向现行入口。
- **2026-12-17 A2a 提交状态核实（同上）**：`git show HEAD` 确认 `UNQUOTED_STRING_LITERAL` 判据与 `[S]` 用例已在仓库中，不是「仅工作区待提交」；审计文档 §6.4/§6.5 与 OPEN_ITEMS §2 同步销项。
- **2026-12-17 可验证断言回写（同上）**：`export_data` 8→9 种（补 `pptx`，2026-11-24 已落地）、`sql-lint.test.ts` 13/25→27 例、源码脚本体量 78/17/42→80/26/46、`artifact-delivery-plan.md` 工具清单补 `record_watched_movies` 并把 `pptx` 从缺口移除、`bi-metabase-todo.md` BI 凭据状态改为「已填但本环境超时」；「唯一缺口」两处收窄措辞。
- **2026-12-17 低风险落地项**：① `.env` 的 `toolNotes` 补 `get_metric_definitions` 注记；② 新增 `[K2]` 推理同语言 / `[K3]` 澄清独立性契约测试（`tests/system-prompt-contract.test.ts`）；③ `tests/risk-hard-deny.test.ts` 补工具作用域 2 条（原生 SQL 硬拒 + 会话只读授权）。验证：两文件 26/26 绿、server `tsc --noEmit` 通过。未改运行时逻辑、未提交。
- **2026-12-17 前端 usage 可观测字段接入**：后端 usage 事件已发 ~20 字段，前端 `chat-stream.ts` 原先只映射 8 个、其余全丢。现三处 usage 类型同步扩展 + 全字段映射，`usageText` 按非零展示执行统计与韧性/接地维度。新增 `tests/chat-stream-usage.test.ts`（3 条：全字段透传 / 未发字段不臆造 / lastSeq 更新）。验证：web 14 文件 97 测试全绿、workspace type-check 0。未提交。
- **2026-12-17 定时任务事件唤醒按钮（前后端断链补齐）**：后端 `/chat/schedules/:id/wake` 端点早就在（用户触发必推本期结果），前端只有「立即执行」、无唤醒入口。现新增 `wakeChatSchedule`（走专用 `/wake`）、composable `wakeTask` / `wakeTaskFromUser`（prompt 收原因、取消不触发）、任务卡片四语「事件唤醒」按钮；两个 api mock 的导出列表同步补 `wakeChatSchedule`。新增 `tests/wake-schedule-api.test.ts`（3 条：端点路径+reason / 空 body 走缺省 / id 编码）。验证：web 15 文件 100 测试全绿、workspace type-check 0。未提交。
- **2026-12-17 非 BI 缺口清理**：① 子代理定义热重载：`invalidateSubagentCache()` 原本只有测试调用、无 HTTP 端点，现加 `POST /subagents/reload`（走 `/chat/*` 之外的路径以继承管理令牌+限流）+ 前端 `reloadSubagents()` + 管理令牌测试（401/200）；② `docs/knowledge/运维/部署规范.md` 原是错挂的其它项目模板（Next.js / docker-compose / 8001），已按本仓库实际（PM2 `ecosystem.dev.config.cjs`、Vite 5173、agent-server 8787、手动 delete+start 重启）重写；未凭空造无人使用的 `ecosystem.config.cjs`。子代理确认卡转发（SUBAGENT_ALLOW_WRITE）属安全设计取舍——现状「拒绝并提示主对话发起」优于放开后 120s 挂起，保持不动。全量验证：server 155 文件/1101 测试、web 15 文件/100 测试、type-check 0，全绿。未提交。
- **2026-12-17 count_list_by_time 假卡死修复**：用户观察该工具 step 长期显示"执行中"。根因：服务端翻页无总时长上限（250 页 × 每页 MCP 60s 超时），且 tool_call→tool_result 之间无进度事件、前端 step 状态机显示死寂；并未发现真正死锁。**服务端**：`CountListRequest` 加 `deadlineAt`（绝对时间戳，重试共享），`countPagedList` 循环顶+取页后检查、超时返回 `complete:false`+原因（保留已扫页统计但 `formatCountReport` 隐去数字，不会被当真），`countListWithRetries` 超时不重试；builtins 从 `LIST_COUNT_DEADLINE_MS`(env, 默认 120s) 或模型可选 `deadlineMs`(钳制 5s..10min) 算 deadline。**前端**：`ToolStep` 加 `startedAt`，running 步骤复用现有每秒 `nowClock` 显示"执行中 · Ns/MmSs"；未加新定时器、未改协议/核心循环。契约测试字段数 41→43 三处同步。验证：server 155/1103、web 15/101、type-check 0，全绿。未提交。
- **2026-12-17 剩余项全量扫描（仅登记，未改代码）**：复核 §0 全部 9 条 2026-12-17 完成项，均能在代码/测试找到支撑，**无「标完成但没落地」**。新发现 6 条低风险残留已登记到 §6 / §7：① `bubbleContext` 41→43 键数在 3 份 phase2 文档 + README 的残留；② 后端 9 个可观测端点前端只接了 trace/runs；③ 无人值守写端到端测试缺口；④ `bi-metabase-todo.md:136` toolNotes 状态仍写待补（`:138` 已完成）；⑤ 2 份文档仍称「无 `request_clarification`」；⑥ `verification-plan` 仍建议增强 prompt。另 12 条运行时/架构项（S-7 并发、per-run allowlist、SQL 语法校验、沙箱、限流、目标约束层、队列原子端点、C16/C17、子代理确认卡、多实例双 tick、Cron DST、决策点护栏）评估为高风险，维持原挂账不动。
- **2026-12-18 安全专项审计（外来历次改动，本轮核实+文档对齐）**：`SECURITY.md` §16/§17 记录两轮数据外泄审计——A1（MCP reload 令牌）、A3（管理端 HTTP MCP 私网拦截）、A4（webhook 出站 host 复核）、A5（image_gen SSRF）、B1（`/chat/*` + `/skills` 写请求 CSRF Origin 守卫）**已修复并有针对性测试**；B2 经核实为误报；A2（fullAccess 默认覆盖 confirm）、A6/A7/A8、B3–B7 归类为产品/架构/部署决策或已知局限，不修。本轮核实：server 155 文件 / **1107** 测试全绿、type-check 0（与 §17.4 数字一致）；并把 8 处文档状态对齐——mcp-guide 的 reload 令牌/CSRF/生产 deny 口径、write-op-safety-plan 的 fullAccess 例外、GUARDRAIL 的 P1-10 勾选、agent-infrastructure 的 webhook 出站复核、SECURITY §16.4 的 1106→1107 中间态注记。**代码改动非本轮所写，仅核实与文档回写；未提交。**
- **2026-12-22 全文档状态复核与低风险对齐（零运行时改动）**：全量核对 90 份 `docs/**/*.md` 与 `OPEN_ITEMS.md`，逐条对照代码/测试。已把**实际已落地却仍标未完成**的状态订正：`enforceGrounding` 动态开启（`src/chat.ts:4804`，`OUTPUT_BEST_PRACTICE_ALIGNMENT.md` O2 升 ✅）、交互式 `/chat/stream` 透传 `toolAllowlist`（`src/app.ts:1862,1948-1949`，`BEST_PRACTICE_ALIGNMENT.md` / `SECURITY.md`）、本地文档检索与 RAG 问答（`src/rag/`，`ENTERPRISE_ROADMAP.md` §2.2）、会话级只读授权 `applyGrant`（`src/risk.ts:206-209`，`write-op-safety-plan.md:510` 勾 `[x]`）、`bi-metabase-todo.md` 1.5/1.6（已固化/拍板）；并消解 8 处状态自相矛盾（阶段 2「执行中」→「部分完成」共 6 处、`GUARDRAIL_REMEDIATION_ROADMAP` P0-2 勾选矛盾、`send-mode` 设计状态）。新发现的漏登项已补进 §2/§7（P0-1/P0-2 重试/P1-5 等护栏批次、DBA P0 五项、输出排版子项、maps `.env` 协议修复、测试/部署清单缺口）。**本轮只改文档，未动运行时/配置/测试**；`.env` 的 `BI_BASE_URL` `https→http` 修复仍待确认（见 `maps/ALIGNMENT.md:151-157`）。
- **2026-12-18 `docs/maps` 逐条对齐检查（只读核对 + 文档登记，未改 skill 语义 / 运行时）**：2 份业务笔记（`常用代码.md` 约 2500 行、`数据字典.csv` 107 行）与 `business-data-query/SKILL.md` + `caliber-glossary.json` 逐条核对，结论 **5 一致 / 13 冲突 / 10 maps 独有 / 3 skill 独有**，明细见新增的 `docs/maps/ALIGNMENT.md`。同时脱敏 `常用代码.md:7,9` 的 Metabase 明文凭据并在 `:3` 加安全提示。冲突处置：C1–C5 需业务 owner 拍板（并入 P0-2）、C6–C10 文档对齐即可、C11–C13 与 10 项独有须实测后再决定是否吸收；`apps/agent-server/config/analytics/` 不存在，夹具实际在 `tests/bi-known-tables.json` 与 `tests/bi-golden-set.json`。maps 整体只能作为「业务方实际写法」取样与反例库，**不可直接作为 skill 口径来源**，也不能反向覆盖 skill 默认口径。**追加核实（2026-12-18）**：本轮直连 `BI_BASE_URL/api/database` 仍超时（同 P2-2），未产生新实时查询；改用仓库中已保存的 Metabase / 后台实拉证据复核 C6–C10 并写入 `docs/maps/ALIGNMENT.md` §7——`clientType` 实测 `{0,1,4,5}` 证描述过期（T4）、`changeAmount` 有字段描述支撑、`SELECT timezone()` 与 `results_timezone` 均为 `Asia/Shanghai`（印度板另需 `Asia/Kolkata`）、`INGoogle10` 由运营后台 API 实拉确认库内无此值（属「口语有、库内无」）。maps 的错误性质已分层：客观笔误 / 过期枚举 / 另一套口径 / 当时未定稿，不能整份判错。**连库根因定位与实测更正（2026-12-18 续）**：此前"六种方式连不上"是 `.env` 的 `BI_BASE_URL` 写成 `https://`，该站仅 80 端口通（443 超时）、改用 `http://` 后 API 返回 200，非 Metabase 不可达。通过 BI MCP 真实连库后（明细见 `docs/maps/ALIGNMENT.md` §9）**推翻前述多条结论**：`INGoogle10` 真实有 200 万行且当天仍在新增（词典「无 10」错误）、`status=0` 与 `vipType=2 AND endDate>now()` 对在册会员完全等价（5,475,280 vs 810,202，alive 三值相同）、`payType` 的 `67/104/105/106` 真实存在、`orderStatus` 实际有 `1-7`（含 7）。**真正错**的只剩 `clientType` 的 `2/6`（实测 `{0,1,4,5}`）与 `amount` 作结算金额（`Int32`，实测 `amount=0,changeAmount=100` 近百万行）。第二轮补查（直连 HTTP 绕过本地闸门）再发现词典侧错误：`elt_app_params.ipCountryCode` 实测是**文本国名**（India/Pakistan…），而 `country_dimension`/`device_ip_country` 的 `valueAliases` 写成数值码 91/55——两个口径的取值类型写反；`elt_app_params.countryCode` 实测每 guid 恰好一行（n=u），skill 称其「同一设备多行会虚高」在本表不成立。另：`currencyType` 有 0/1/2 三种、`orderStatus=7` 有 142 行、`maxWatchProgress>=90` 与 `=100` 差 21 倍，均需业务定。复核定稿再修正两处：maps 的 `orderStatus=6` 用在「结算订单数/结算总金额」（`数据字典.csv:31` 与 `常用代码.md:1074-1075`）是**对的**，此前误列为错，maps 唯一笔误是「6:已退款」编号重复；`status=0` 正确但 `endDate` 是 `DateTime`，maps 的 `>=today()`（818,566）比词典 `>now()`（811,097）多算 7,469 人，属待业务定的边界差异。**未改** `.env` 与词典，词典错误需业务确认后修正。
- **2026-12-23 企业生产级基建差距与风险评估（仅文档，零运行时改动）**：对照「Agent 基础设施建设（From Prototype to Production）」六模块 + 十二难点，评估结论为「单机生产可用（M3/L2+），未达企业级多租户平台（M4/L3）」，差距与风险矩阵已补进 `docs/BEST_PRACTICE_ALIGNMENT.md` §12（🔴 身份与多租户、子进程 OS 级沙箱；🟡 对象存储/资产版本化/可观测栈/CI 评测门禁/多实例/备份恢复；🟢 网关粘性缓存/灰度 CD）。**用户明确补齐暂不实施**，本节只作风险登记（§12.5 另附按风险×必要性的补齐优先级清单：A 档身份/沙箱为对外前置，B 档备份恢复→CI 评测门禁→告警栈→资产版本化→对象存储→多实例，C 档非必要），供后续部署形态升级时排期；与 §10 已知局限口径一致，无新增冲突。
- **2026-12-28 低风险档 6 项闭环（护栏/输出质量，多 Agent 并行核查后落地）**：按「先做低风险」逐项核实源码并落地——① P1-5 `mcp__bi__` 常量化：`src/risk.ts` 导出 `MCP_PREFIX`、`src/chat.ts` 派生 `BI_MCP_PREFIX` 替换 6 处硬编码，`tests/tool-result-executed.test.ts` E4 锚点同步；② P1-9 工具调用异常防逃逸：`src/chat.ts` 抽出 `toolExecutionFailureText`，代码桥 / `executeOne` / 串行分支的 `execBuiltin`、`callMcpTool`、`visitorSendRefusal` 全部 try/catch，异常转成 `isError` 结果回灌且保住 `executed:true` 契约，新增 `tests/tool-execution-error.test.ts`；③ `MULTI_JOIN_UNBOUNDED` 文案校准：`scripts/sql-lint-common.mjs` 文案与「无窗或 ≥14 天」触发条件对齐，`tests/sql-lint.test.ts` 补长窗断言；④ `get_field_values` 兜底聚合归口 `runSql`：`scripts/metabase-mcp.mjs` 加 `{ data:true }` 结构化返回与行列缓存，不再直连 `/dataset`，`tests/bi-tool-ergonomics.test.ts` 补 `[U]` 锁链断言、`query:true` 计数 5→4；⑤ P3 原始 `<a>` Tabnabbing：`apps/web/src/chat-richtext.ts` 导出 `hardenAnchorRel`，在 `afterSanitizeAttributes` hook 补 `target=_blank`+`rel="noopener noreferrer"`（只补不删），新增 `apps/web/tests/chat-richtext-anchor.test.ts`；⑥ P6 结论视觉强调：`apps/web/src/components/bubble.css` 为 `mark`/`strong`/含强调的 `blockquote` 增主题化样式。另核实**此前已落地但文档仍标 ❌** 的 3 项：P1 图表深色（`ChartCard.vue:32-36` 已读 `data-theme`）、P2 代码高亮（`chat-richtext.ts:3,12,20-33` highlight.js 已接）、P5 `support-label` 深色不可见（`styles.css:48,80` `--text: var(--ink)` 已补齐），本次一并回写 `OUTPUT_BEST_PRACTICE_ALIGNMENT.md` 总表；O3 已部分落地（`src/numeric-verify.ts` L1/L2，缺表格求和）。验证：server 1146/1146、web 110/110、`pnpm type-check` 0、`pnpm build` 成功、改动文件 lint 0 error。均为工作区改动，未提交。
- **2026-12-28 中风险档 A 前 4 项闭环（护栏批次 1 + SQL 质量 + O3，多 Agent 核查后逐项落地，零运行时功能回归）**：① O3 表格求和：`src/numeric-verify.ts` 新增 L3 `verifyTableSum`（Markdown 表格明细列求和 vs 合计行，单表/唯一数值列/≥2 整数明细，排除年份/歧义，表格行从 L2 散文通道剥离避免重复计入），`tests/numeric-verify.test.ts` 补 6 例，O3 由「❌ 普通查询合计无复核」升为 ⚠️ 部分落地（缺结构化明细求和）；② `hasDateWindow` 限 WHERE 作用域：`scripts/sql-lint-common.mjs` 新增 `whereScopesOf`（括号深度+字符串字面量状态机，字面量内 `group by`/`where` 不作边界）、`splitTopLevelUnion`、`dateWindowInScope`，按最危险作用域合并，SELECT/HAVING/ORDER BY 的日期字面量不再伪造时间窗，`tests/sql-lint.test.ts` 补 [O2] 5 例；③ P0-2「Code 115 不带 SETTINGS 重试一次」：`bi-query-settings.mjs` 导出 `isUnknownSettingError`（与 `classifyUpstreamError` 115 归因共用判据），`metabase-mcp.mjs` `runSql` 用候选数组 `[execSql, check.sql]` 复用同一处 `mb("/dataset")`（`query: true` 仍恰好 4 处），首轮 115 自动剥离 SETTINGS 重试一次、再失败仅抑制 115 重复归因回落通用（若第二次报 241/307/394 等真实资源码仍照常翻译），`tests/bi-query-settings.test.ts` [S13] + `bi-tool-ergonomics.test.ts` [U] 锁住；④ P0-1 引擎判定 + wid 归一化上提：`bi-query-settings.mjs` 导出 `isClickHouseEngine`/`normalizeDatabaseId`，`runSql` 内统一归一化 wid、经 `getDatabaseMetadata(wid)` 取 engine、仅 ClickHouse 系才追加 SETTINGS（未知/非 CK 不注入，避免打挂其它引擎），`tests/bi-query-settings.test.ts` [S11]/[S12] + `bi-tool-ergonomics.test.ts` [U] 锁住。验证：server 1156/1156（219 文件）、`pnpm type-check` 0、`pnpm build` 成功、改动文件 lint 0 error。均为工作区改动，未提交。

## 1. BI / 数据正确性

| 编号 | 事项 | 状态 | 缺什么 / 阻塞 | 依赖 / 负责人 | 主来源 |
|---|---|---|---|---|---|
| P0-2 | 业务口径正式签字 | 🔴 | 10/10 口径 owner 为 `verify-demo` 占位；18 条 FK 签字 `PENDING_HUMAN_SIGNOFF`；`amount`/`changeAmount`、`=6`/`IN(3,6)` 待业务决定 | 业务 owner | `docs/bi-data-accuracy-backlog.md:28`；`apps/agent-server/bi-semantic/fk-signoff.json:7`；重复来源 `docs/bi-metabase-todo.md:73-81,144-158`、`docs/bi-metabase-decisions.md:5,44,144` |
| P0-3 | 会员存量 / 首充口径真实复算 | 🟡 | 未做两基准日实测；需「新增−流失=期末−期初」瀑布交叉验证 | BI 评测 / 凭据 | `docs/bi-data-accuracy-backlog.md:34` |
| P0-4 | 账号 / 设备去重回归 | 🟡 | 未并行跑 `uniqExact(uid)` 与旧 `guid` 口径并留差异记录 | BI 评测 / 凭据 | `docs/bi-data-accuracy-backlog.md:40` |
| P0-5 | 国家维度实测回归 | 🟡 | #120/#121/#125/#126 未实测；`ipCountryCode` 取值查询被闸门静默跳过未修 | BI 评测 + P1-5 闸门评审 | `docs/bi-data-accuracy-backlog.md:46` |
| P1-1 | 过滤值写错（valueMatch 31.3%） | 🟡 | 技能指路已补；**词字典重跑金样 + token/轮数 A/B 未做** | A/B 授权 + 模型额度 | `docs/bi-data-accuracy-backlog.md:54`；重复来源 `docs/bi-metabase-todo.md:136` |
| P1-2 | 元数据补描述 | 🔴 | 781 字段仅 207 有描述、187 卡片列无描述；`orderStatus`/`orderType` 无描述且枚举描述会过期 | 业务 / Metabase Admin | `docs/bi-data-accuracy-backlog.md:62`；重复来源 `docs/bi-metabase-todo.md:164-166`、`docs/bi-metabase-optimization-plan.md:743` |
| P1-5 | 闸门误伤评审 | 🔴 | 列别名 `as call`、函数 `truncate` 被关键词误判；`ipCountryCode` 取值查询被硬拒；`checkCaliber()` 写死列名 | 专项评审 | `docs/bi-data-accuracy-backlog.md:80`；重复来源 `docs/bi-metabase-todo.md:137` |
| P1-6 | 卡片直查后门 | 🔴 | `execute_query(question_id)` 曾绕过 `assertSql`/`lintSql`/SETTINGS/只读校验 | 开发 + 回归 | `docs/bi-data-accuracy-backlog.md:86` |
| P2-1 | skill 触发端到端 | 🟡 | 确定性 E2E 已补（索引 / `read_skill` 工具 / 技能闸重试链路）；真实模型随机触发复跑仍待 | 真实模型额度 / 验证 | `docs/bi-data-accuracy-backlog.md:94`；重复来源 `docs/verification-plan-20261019.md:5,173` |
| P2-2 | BI 凭据冒烟 | 🟡 | `BI_API_KEY` / `BI_BASE_URL` 已配置（值不记录）；**超时根因已定位为 `.env` 写成 `https://`（该站仅 80 端口通），临时改 `http://` 后 `/api/database` 200 且 `run_native_query` 真实取到数据（见 `docs/maps/ALIGNMENT.md:12-20,71-104`）**；`.env` 尚未回写协议、真实只读冒烟与 2.3/2.5 `search_values` 观测仍待 | 运维（确认后改 `.env` 协议） | `docs/bi-data-accuracy-backlog.md:100`；重复来源 `docs/bi-metabase-todo.md:134,168`、`docs/maps/ALIGNMENT.md:151-157` |
| P2-3 | A/B 全量重跑 | ⏸ | 用户 2026-11-12 明确暂缓；目标达成记为「0%（未验证）」 | 用户授权 + 模型额度 | `docs/bi-data-accuracy-backlog.md:106`；重复来源 `docs/bi-metabase-todo.md:46,116,183` |
| P2-4 | 中间表 / 未同步日交付纪律 | 🟡 | 文本规则已有，缺交付格式逐条检查留痕 | 验证 | `docs/bi-data-accuracy-backlog.md:112` |
| B1 | 5 张 Metabase 隐藏表暴露 | 🔴 | 需管理员决定暴露或标 `deprecated`；影响 7 例金样 | Metabase Admin | `docs/bi-metabase-todo.md:100-102,160-162` |
| B2 | 17 条 `openQuestions` 回填 | 🔴 | 业务口径开放问题未回填 | 业务 owner | `docs/bi-metabase-todo.md:107,155-158` |
| — | 冲突卡片改写 | 🔴 | #46/#473/#121/#125 由卡片作者决定，技术侧不代改 | 卡片作者 | `docs/bi-metabase-todo.md:81,111` |
| — | 真·结果集 EX | ⏸ | 按决定暂缓；当前 EX 仅表示「返回非空」 | 决策 | `docs/bi-metabase-optimization-plan.md:592,750` |
| — | ~~`get_metric_definitions` 的 `toolNotes` 注记~~ | ✅ 2026-12-17 | `.env` 的 `toolNotes` 已补该工具条目（口径唯一真相 / 冲突时以此为准）；`.env.example` 精简示例无需同步 | — | `docs/bi-metabase-todo.md:138`；`apps/agent-server/.env` |
| — | BI 治理闭环 0% | 🔴 | FK 0/18、owner 全占位、5 张隐藏表未决；是 P0-2/B1/B2 的汇总项 | 业务 + 管理员 | `docs/bi-metabase-todo.md:184,187` |
| — | `docs/maps` 业务笔记口径冲突（2026-12-19 复查后 M/S/R/B 分层） | 🔴 / 🟡 | 原 C1–C13 已由 `docs/maps/ALIGNMENT.md` §2.1.1/§7/§9 的实测结论取代（M1 `clientType 2/6` 撤回、C9 `INGoogle10` 实测 200 万行、C7 `amount`/C4 `status=0` 有新定性）。**当前待办**：① 运维确认后修 `.env` 的 `BI_BASE_URL` `https→http`；② 业务确认 S1/S2/S3 词典修正与 B1–B5 待定口径（并入 P0-2）；③ 确认后给 maps 的 M2/M3 两处错误加注释指向权威口径（保留原 SQL） | 运维（协议）+ 业务 owner（S/B 并入 P0-2） | `docs/maps/ALIGNMENT.md:151-160`；原始笔记 `docs/maps/常用代码.md`、`docs/maps/数据字典.csv` |

## 2. 技能 / Agent

| 事项 | 状态 | 缺什么 / 阻塞 | 依赖 | 来源 |
|---|---|---|---|---|
| 决策点主动护栏（「已读 N 个定义却 0 执行」） | 🔴 | 纯函数 + 7 条单测已落地（`src/decision-guardrail.ts:15-43`、`tests/decision-guardrail.test.ts`），但 `shouldInjectDecisionHint`/`buildDecisionHint` 未接入 `chat.ts`；仍需接线 + 真实 BI 复跑 | 开发（高风险） | `docs/text2sql-text2api-plan.md:370,446,468` |
| 「部分不可答要证据 + 全覆盖」强制执行 | 🔴 | 现仅靠技能文字引导，未在编排层强制 | 核心循环改动 + 用户确认 | `docs/text2sql-text2api-plan.md:469` |
| ~~通用角色未设 `enforceGrounding`~~ | ✅ 2026-12-22 复核 | `src/chat.ts:4804` 已按「角色声明 OR 本轮有外部数据源工具」动态开启，`tests/hallucination-contract.test.ts:56-82` 锁住；角色字段本身仍 undefined 但缺口已被动态判定覆盖 | — | `docs/agent/OUTPUT_BEST_PRACTICE_ALIGNMENT.md:24,87` |
| P1 中文枚举 / 状态原样上屏 | 🟡 | `PENDING`/`active` 等枚举无服务端映射 | 映射设计 | `docs/agent/OUTPUT_BEST_PRACTICE_ALIGNMENT.md:94` |
| 观影助手 V0 占位 | ⏸ | 文档 only；mock catalog / 用户 API / Skill/MCP/A2A 均为占位 | 产品决策 | `docs/agent/VIEWING_ASSISTANT_AGENT.md:9,100-111,193-202` |
| 真异步子代理编排 + mid-flight steer | ⏸ | 刻意未做；需 `runLoop` 契约改写 + 消息注入通道 | 开发 | `docs/deep-agents-plan.md:148` |
| ~~A2a 未加引号字符串检测~~ | ✅ 2026-12-17 复核 | 判据 `UNQUOTED_STRING_LITERAL` 与 `[S]` 用例均在 HEAD（非仅工作区），原「待提交」标注过期 | — | `docs/audit/dialog-reply-audit-20261019.md:221,230,249,255`；`apps/agent-server/scripts/sql-lint-common.mjs`；`apps/agent-server/tests/sql-lint.test.ts` |

## 3. MCP / 连接器

| 事项 | 状态 | 缺什么 / 阻塞 | 依赖 | 来源 |
|---|---|---|---|---|
| DB 层只读角色 | 🔴 | 最大安全缺口，属外部运维待办；`.env.example:210` 无 `BI_READONLY_API_KEY` | DBA / 运维 | `docs/text2sql-text2api-plan.md:13,56` |
| 行级权限 / 身份透传 | ⏸ | 保持暂缓，需 Enterprise Data Sandboxing 或按用户凭据服务 | Metabase 企业版 / 架构 | `docs/text2sql-text2api-plan.md:175,181` |
| BI/YApi/gitlab/movie 连接器只读闸实测 | 🔴 | 连接器未就绪时显示 0 工具，只读闸（红线）待实测 | 连接器就绪 + 凭据 | `docs/verification-plan-20261019.md:5,179` |
| Zoho `replyToMessage` 未放 | 🟡 | 坐席明确要「回复那一条」时再单独加 | 业务需求 | `docs/agent/support-salesiq-plan.md:74,166` |
| 钉钉企业应用凭证 | 🔴 | P0 阻塞知识库第一步；`search_dingtalk_doc` 只能返回「未配置凭证」 | Client ID/Secret | `docs/agent/ENTERPRISE_ROADMAP.md:60,127` |
| 钉钉通知通道未实推验收 / 单聊推个人未做 | 🔴 | 真·单聊推个人（OpenAPI + userid）未做 | 钉钉凭证 + 验收 | `docs/agent/PRODUCTION_READINESS.md:110,192` |
| Trace 门户权限投影未落地 | 🔴 | 代码无权限模块，trace 仅按 `ownerKey` 过滤 | 权限模块 | `docs/agent/PRODUCTION_READINESS.md:140,188,206`；`docs/agent/MULTI_AGENT_ARCHITECTURE.md:238` |
| 多项目权限隔离（ACL） | 🔴 | 无 ACL | 架构 | `docs/agent/ENTERPRISE_ROADMAP.md:31,134` |

## 4. 验证 / 评测

| 事项 | 状态 | 缺什么 / 阻塞 | 来源 |
|---|---|---|---|
| 结构化 `request_clarification` 卡未触发 | 🟡 | 本地链路与 prompt 已到位（"何时问"在系统提示第 6 条、工具描述含 few-shot、`[K3]` 锁住澄清独立性），**只剩真实模型触发率未验证**（需模型额度）；本地无需再改 prompt，避免引入回归 | `docs/verification-plan-20261019.md:178`；`tests/clarification-flow.test.ts`；`tests/system-prompt-contract.test.ts:153` |
| 视觉模型 SKIP | 🟡 | `hyvision`/`ds4vexp` 额度/可用性 | `docs/verification-plan-20261019.md:90,141` |
| 推理过程默认英文被收起 | ✅ 2026-12-17 回归已锁 | 服务端 `INTENT_LINE`（同语言、不展开英文长文）+ 前端 `ChatBubble.vue` 展开入口均已就位；补 `[K2]` 契约测试锚定措辞 | `docs/verification-plan-20261019.md:171,176`；`tests/system-prompt-contract.test.ts` |
| 元推理泄漏（记忆拟人化） | ✅ 2026-12-17 回归已锁 | `renderMemory` 改数据化/第三人称 + 显式"少问偏好不跳过澄清"已就位；补 `[K3]` 契约测试锚定 | `docs/verification-plan-20261019.md:172,177`；`tests/system-prompt-contract.test.ts` |
| 音频 / 视频 / 多 Agent 未覆盖 | 🟡 | 当前无音频、视频、多 Agent 协同（仅 `task` 单层子代理） | `docs/verification-plan-20261019.md:145` |
| 真实模型驱动端到端回归 | 🟡 | 挂账待补 | `docs/deep-agents-plan.md:484` |
| 独立取消子代理人工掐点验证 | 🟡 | 运行中点 × 独立取消某一个子代理仍未实测 | `docs/deep-agents-plan.md:149` |
| 模型行为随机性 SKIP | ⚪ | 某次运行未主动发起 `clarification_required`，按 SKIP 接受 | `docs/deep-agents-plan.md:516,520` |
| SQL 生成守卫语法校验缺口 | 🟡 | `isReadOnlySql` 不校验语法正确性；与 P1-3 / A2a 重叠 | `docs/audit/dialog-reply-audit-20261019.md:77,188` |
| 真实收益待长轨迹复跑 | 🟡 | 优化效果的真实收益未验证 | `docs/BEST_PRACTICE_ALIGNMENT.md:460` |

## 5. 基础设施 / 运维

| 事项 | 状态 | 缺什么 / 阻塞 | 来源 |
|---|---|---|---|
| 登录 / 租户 + NHI 治理 | ⏸ | 用户 2026-10-06 明确暂不需要登录体系；多端接入前置项 | `docs/BEST_PRACTICE_ALIGNMENT.md:100,512`；`docs/engineering-optimization-review.md:130` |
| 子进程 OS 级沙箱 | 🔴 | 唯一剩下的 **OS / 进程级**隔离缺口（另有 ACL、多实例限流等非同类架构项，见本表），需 microVM/container runtime | `docs/BEST_PRACTICE_ALIGNMENT.md:513`；`docs/agent/sandbox-plan.md:3` |
| 多实例限流 / 配额 | 🔴 | 均为每实例计数，无全局阈值；需 Redis / 网关 | `docs/BEST_PRACTICE_ALIGNMENT.md:514,517` |
| 出站 `REDACT_PII` 默认关闭 | 🟡 | 业务数据误报高，需业务 allowlist | `docs/BEST_PRACTICE_ALIGNMENT.md:515` |
| `AGENT_ADMIN_TOKEN` 未配置恒等放行 | 🔴 | 开放局域网部署前必须显式配置，属部署清单项 | `docs/BEST_PRACTICE_ALIGNMENT.md:516` |
| 目标约束层缺失 | 🔴 | 无「把本次任务目标固化、偏离即拦」的约束层 | `docs/BEST_PRACTICE_ALIGNMENT.md:518` |
| 交互式会话工具收窄（前端暴露） | 🟡 | 后端 `/chat/stream` 已透传 `toolAllowlist` 并接 `chat.ts:4771-4776` 正向收窄 + 执行闸门（`tests/tool-allowlist-http.test.ts`）；**剩余**：前端 UI 未暴露该参数、默认不传仍全量注入 | `docs/BEST_PRACTICE_ALIGNMENT.md:105,554`；`docs/SECURITY.md:181` |
| Provenance 严格模式需重登记 | 🟡 | `MCP_REQUIRE_PROVENANCE=on` 时需重新登记基线；非严格模式自动接受 | `docs/bi-metabase-todo.md:50` |
| `with_values` 默认开启延迟 | ⚠️ | 首次取表多 ~1s，已知副作用 | `docs/bi-metabase-todo.md:52` |
| C16/C17 CSS 下沉、队列删除/重排原子端点、图表兜底 P3-5 | 🟡 | 阶段 2 剩余项未做 | `docs/README.md:264`；`docs/engineering-optimization-review.md:202` |

## 6. 文档一致性 / 历史清理

| 事项 | 状态 | 缺什么 / 阻塞 | 来源 |
|---|---|---|---|
| B4 口径文档快照差 | 🟡 | 「8 条」→现 10 条；「96→93」→97 cases；待签字后回写 | `docs/bi-metabase-todo.md:118-129` |
| ~~主题文档仍引用已删除脚本~~ | ✅ 2026-12-17 订正 | `PRODUCTION_READINESS.md:10,89` 与 `movie-safety-policy.md:5,64` 早有"已移除/勿照抄"标注；本轮补齐其余 3 份把幽灵脚本当现行入口的引用：`bi-sql-best-practices.md`（复跑命令块 + 落点表）、`mcp-guide.md:376`、`text2sql-text2api-plan.md:312,372`、`agent-infrastructure.md:338`，均改为"已随 2026-09 清理移除、勿照抄、回归走 `pnpm test`"；全仓复验 `_audit-bi-sql` / `_bi-replay` / `_movie-grounding-gate` 仅存于留档叙述 | `docs/engineering-optimization-review.md:33,80-84`；`docs/README.md:59,104` |
| `project-review.html` 历史观点未逐段复核 | ✅ 2026-12-17 已标注 | 文首加历史快照提示（事实性内容刷新至 2026-10-10；叙述性段落未逐段复核，当前结论以 `docs/README.md` 与专题文档为准） | `docs/README.md:252`；`docs/project-review.html:248` |
| `deep-agents-plan.md:412` 历史值 | ✅ 2026-12-17 订正 | 「26 个」标为历史值并注明现行 14；勘误段同步改为 14，去掉过期「仅剩两个」说法 | `docs/deep-agents-plan.md:412`；`docs/engineering-optimization-review.md:82` |
| `docs/README.md` 工具清单 21 个快照 | ✅ 2026-12-17 订正 | 直接写现行 30，移除 21 的挂账快照 | `docs/README.md:255`；`docs/engineering-optimization-review.md:83` |
| `MULTI_AGENT_ARCHITECTURE` 整体废止条目 | ✅ 2026-12-17 清理 | §6 加整体废止说明，6 条 Worker/Supervisor/Trace 条目改为 `[x] 已废止（未落地）`，仅作历史留档 | `docs/agent/MULTI_AGENT_ARCHITECTURE.md:233,240-245` |
| `ANALYTICS_CATALOG_*.md` 失效 | ✅ 2026-12-17 清理 | 索引行改为「已移除」并删掉失效的 `catalog-digest` 刷新命令与 `catalog-inferred.json` 生成说明，标「勿照抄」 | `docs/agent/README.md:30-31` |
| ~~`AGENT_CHARTER` 结构差异清单回喂~~ | ✅ 2026-12-17 复核 | 方案 C 已于 2026-08-26 落地（`fieldDiff={pcMissing,dataExtra}` 回喂 + 字段差异裁决）；原缺口所指 workflow 编排层已随 harness 化移除，该路线不再适用 | `docs/agent/AGENT_CHARTER.md:247-250,346,417` |
| ~~`bubbleContext` 键数 41→43 残留~~ | ✅ 2026-12-17 | 历史设计快照的 41 键保留原值，在 plan:404 / design:33,87 加「现行 43 键」注记 | `docs/superpowers/plans/2026-11-19-chat-page-phase2-implementation-plan.md:404`；`docs/superpowers/specs/2026-11-18-chat-page-phase2-design.md:33,87` |
| ~~`toolNotes` 状态残留~~ | ✅ 2026-12-17 | `bi-metabase-todo.md:136` 改为「已闭环」，与 `:138` 及 `.env` 一致 | `docs/bi-metabase-todo.md:136-138` |
| ~~「无 `request_clarification`」过期表述~~ | ✅ 2026-12-17 | 4 处过期表述改为「已落地（2026-11）+ 历史结论保留」 | `docs/write-op-safety-plan.md:455`；`docs/deep-agents-plan.md:264,283,363` |
| ~~`verification-plan` 过期建议~~ | ✅ 2026-12-17 | 三条建议改为「K2/K3/E2E 已到位，只剩真机触发率」，不再建议改 prompt | `docs/verification-plan-20261019.md:171-178` |
| 未定稿文档状态对齐（2026-12-18） | ✅ 2026-12-18 已对齐 | 4 份"文档本身没写完"的状态标注对齐：① `sandbox-plan.md` 顶部加状态说明、§4 的 4 项决策整理成带技术侧建议+影响的表格（**仍待用户拍板，未替决策**）；② `VIEWING_ASSISTANT_AGENT.md` 状态行「V0 已定稿」改为「历史方案已停止推进」，与文首历史快照标注一致；③ `movie-personalized-plan.md` §8 草案标注随方案整体下线留档；④ `chat-page-phase2-design.md` 状态行「执行中」改为「部分完成」并标注 C16/C17 剩余项。**未改任何运行时代码** | `docs/agent/sandbox-plan.md:3,104`；`docs/agent/VIEWING_ASSISTANT_AGENT.md:9`；`docs/movie-personalized-plan.md:149`；`docs/superpowers/specs/2026-11-18-chat-page-phase2-design.md:4` |

## 7. 其它测试与护栏

| 事项 | 状态 | 缺什么 / 阻塞 | 来源 |
|---|---|---|---|
| S-7 补跑上限 / 队头阻塞（P2） | 🟡 | `maxCatchUpMs`；tick 内按任务异步派发 + 并发上限 | `docs/agent/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:215` |
| P1 测试补齐清单（9 项） | 🟡 部分闭环 | 已有：越权建对话 / 上传伪造类型 / SSRF / 检查失效；2026-12-17 补工具作用域 2 条（`tests/risk-hard-deny.test.ts`，原生 SQL 硬拒 + 会话只读授权不降级已登记）：9/9 绿。仍缺：无人值守写端到端 / 多实例双 tick / 时区（`validateCron` 未传 timezone，需改 `new Cron` + DST 策略） | `docs/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:325-337` |
| gold SQL 静态校验层未落地 | 🔴 | 最该补的根因之一 | `docs/agent/REVIEW_FINDINGS_OUTPUT_QUALITY_2026-10-17.md:27` |
| Jev 中文置信度校准 | 🟡 | 主要可量化缺口（另有"坐席 state 未净化"为非量化已知风险），需分桶指标 + 人工抽检回流 | `docs/agent/support-jev-plan.md:126,170` |
| 通道按 owner 归属暂缓 | ⏸ | 等登录体系上线后一起做 | `docs/agent/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:286` |
| Prompt 缓存精细化等 P2 项 | 🟡 | 时钟取整 / 固定工具集 / 消息段断点；写操作幂等键与执行结果审计、补跑上限 | `docs/agent/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:319` |
| 网关 / 网关型外部依赖 | 🟡 | 本地文档检索与知识库 RAG 问答 ✅ 已落地（`src/rag/`，`ENTERPRISE_ROADMAP.md:38,40` 已对齐）；仅剩 P3 闲聊兜底 / 写参数动态语言 / 操作说明补全 | `docs/agent/ENTERPRISE_ROADMAP.md:38,136` |
| ~~后端可观测端点前端未接~~ | ✅ 2026-12-17 封装补齐 | 前端 `api.ts` 已补 9 个封装（spans/metrics/eval runs+summary/anomalies/autonomy/provenance/output-schema/cost/audit）+ 契约测试 `tests/observability-api.test.ts`；是否上 UI 仍属产品决策，不影响封装闭环 | `apps/web/src/api.ts`；`apps/web/tests/observability-api.test.ts` |
| 无人值守写端到端测试缺口（2026-12-17 评估） | ⚪ 保持现状 | 现有 `unattended-confirm-gate.test.ts:54-68` 已锁核心安全语义（需确认的写被拒、不弹卡不执行）；补「只读工具能执行」的正向用例需重构共享 mock server 的响应调度，属测试基建改动、不划算，故不做 | `apps/agent-server/tests/unattended-confirm-gate.test.ts:54-68` |

## 8. 推进顺序建议

1. **先解除外部阻塞**：P2-2（超时根因已定位 `.env` 写成 `https://`，待确认后改 `http://` 并补只读冒烟）、P0-2 / B1 / B2（业务签字与管理员决策）、DBA P0 五项（`BI_HEAVY_QUERY_GUARDRAIL.md:174-176,257-269`）。
2. **再做真实复算**：P0-3 / P0-4 / P0-5、P1-1 重跑金样，确认口径结论在真实数据上成立。
3. **已完成的本地项**：P2-1 确定性 skill 触发 E2E、REVIEW 的 P1-6/P1-10 未执行语义、P1-3 / P1-4、BI 技能闸 S-1（均为 2026-12-16 闭环；P2-1 真机复跑仍待；BI backlog 的 P1-6 卡片后门仍开放）。
4. **再做需评审的运行时项**：P1-5 闸门误伤、P1-6 卡片直查后门、gold SQL 静态校验层、P1 测试补齐 9 项。
5. **最后处理文档与历史清理**：§6 全部可零风险批量处理。

## 9. 2026-12-22 全量扫描补登（此前未进总清单）

> 来源：全量核对 90 份 `docs/**/*.md` 的未完成标记与状态行。按「代码/护栏 / 外部阻塞 / 测试验证 / 前端」分组；均为已核实源码未落地或待验证，非重复来源。

| 事项 | 状态 | 缺什么 / 阻塞 | 来源 |
|---|---|---|---|
| 护栏批次 1：**仅剩** P1-11 `execute_query` 纳入 lint/SETTINGS/只读链（P0-1 引擎判定+wid 归一化、P0-2「`Code 115` 不带 SETTINGS 重试一次」已于 2026-12-28 闭环，见 §0） | 🔴 | `runCard` / `execute_query` 的 `question_id` 分支仍绕过校验（与 §1 P1-6 重叠）；`search_columns`/`search_values` 两处直连 SETTINGS 均查 ClickHouse 专有 `system.columns`，无需引擎门控 | `docs/agent/GUARDRAIL_REMEDIATION_ROADMAP.md:122-126`；`docs/agent/OUTPUT_BEST_PRACTICE_ALIGNMENT.md:21,56` |
| 护栏批次 3：**仅剩**纯小写单词类降 warn 档（P1-5 `mcp__bi__` 常量化、P1-9 主循环工具调用 try/catch 已于 2026-12-28 闭环，见 §0） | 🔴 | `scripts/sql-readonly-common.mjs:18-23,59` 仍硬拒 `as call`/`truncate`，需语句级关键字位置判定并维持 fail-closed | `docs/agent/GUARDRAIL_REMEDIATION_ROADMAP.md:135-139` |
| 输出质量批次 6：**仅剩** O3 服务端合计/汇总复核（已落地 L1/L2/L3 Markdown 表格求和，缺结构化明细求和）、O4 中文表头/枚举翻译、O1/O5 主循环流式合成轮结构判定（P1 图表深色、P2 代码高亮、P3 原始 `<a>`、P5 `support-label`、P6 结论强调均已于 2026-12-28 闭环或核实已落地，见 §0；O2 `enforceGrounding` 已闭环） | 🔴 | O1/O5 涉主循环运行时（最高风险）；O4 需定业务字典来源；O3 补结构化明细求和 | `docs/agent/OUTPUT_BEST_PRACTICE_ALIGNMENT.md:23-33,89-131`；`docs/agent/GUARDRAIL_REMEDIATION_ROADMAP.md:151-154` |
| SQL 质量补项：**全部闭环**（`hasDateWindow` 限 WHERE 作用域 + UNION 分支、`get_field_values` 归口 `runSql`、`MULTI_JOIN_UNBOUNDED` 文案校准，均 2026-12-28 落地，见 §0；gold SQL 静态校验层见 §4 语法校验缺口） | ✅ | — | `docs/agent/OUTPUT_BEST_PRACTICE_ALIGNMENT.md:23-33`；`docs/agent/GUARDRAIL_REMEDIATION_ROADMAP.md:152` |
| DBA P0 五项（Metabase 超时对齐、`metabase_user` profile、QUOTA、`max_concurrent_queries_for_user`、只读副本）+ 一周后查 `system.query_log` 固化阈值 | 🔴 | 外部运维/DBA，需线上变更 | `docs/agent/BI_HEAVY_QUERY_GUARDRAIL.md:174-176,257-269` |
| Metabase 自身 FK 已正确定义确认 + 核对表清单产出 | 🔴 | 管理员确认（与 P0-2 FK 签字部分重叠但为额外核查动作） | `docs/agent/bi-mcp.md:63,100,116,119` |
| 部署加固清单：`AGENT_ADMIN_TOKEN` / `NODE_ENV=production`+`MCP_ALLOWED_COMMANDS` / `MCP_UNKNOWN_TOOLS=deny` / 依赖审计与前端类型检查进非阻断 CI 等 | 🟡 | 属部署/运维落地，多为已实现开关待生产启用；与 §5 `AGENT_ADMIN_TOKEN` 重叠 | `docs/SECURITY.md:294-303` |
| 测试缺口：M1 并发工具调用/断点恢复、A4 `construct_query` 回灌 `references`、原始 prompt 真机 e2e、分槽路由 app 级 HTTP 单测、Jev 路端到端复跑、Chrome 全清单冒烟、2.3/2.5 真实 SQL 冒烟与 `search_values` 观测 | 🟡 | 需真实模型额度 / 浏览器 / 可连通 BI；部分与 P2-2 / P2-3 重叠 | `docs/mcp-guide.md:205`；`docs/agent/bi-mcp.md:96,110,118`；`docs/write-op-safety-plan.md:513`；`docs/cross-role-restore-scoping.md:98,100`；`docs/agent-stall-incident-20261014.md:89,134`；`docs/bi-metabase-todo.md:51,67` |
| 前端/产品 P2：todos 里程碑视图、步骤级锚点、对话区虚拟滚动、面向任意用户的分享链接、删除 5s 窗口硬刷新复活（`sendBeacon`）、`png` 图表存图、工作区并发写与配额、`run_script` 输出防污染与关 stdin | 🟡 / ⏸ | 前端/产品设计剩余项；分享链接依赖登录体系（§5 暂缓） | `docs/conversation-outline-panel-plan.md:199,231`；`docs/conversation-list-ux-plan.md:18,126,280,319`；`docs/artifact-delivery-plan.md:222,256,329,529` |
| 批量相似请求检测、采样减量、技能面纳入全局限流（可选纵深）、SQL 硬门方案 B / A2b / A2c | 🟡 | 内网优先级低或属可选加固，与 §5 LLM04/LLM10 重叠 | `docs/BEST_PRACTICE_ALIGNMENT.md:517,522,550`；`docs/audit/dialog-reply-audit-20261019.md:251,265` |
