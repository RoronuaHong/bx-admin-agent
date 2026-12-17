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
| P2-2 | BI 凭据冒烟 | 🟡 | `BI_API_KEY` / `BI_BASE_URL` 已配置（值不记录），但本环境请求 BI 地址超时；仍需在可达网络里跑 `/api/database` + `SELECT 1` | 运维 / 可连通环境 | `docs/bi-data-accuracy-backlog.md:100`；重复来源 `docs/bi-metabase-todo.md:134,168` |
| P2-3 | A/B 全量重跑 | ⏸ | 用户 2026-11-12 明确暂缓；目标达成记为「0%（未验证）」 | 用户授权 + 模型额度 | `docs/bi-data-accuracy-backlog.md:106`；重复来源 `docs/bi-metabase-todo.md:46,116,183` |
| P2-4 | 中间表 / 未同步日交付纪律 | 🟡 | 文本规则已有，缺交付格式逐条检查留痕 | 验证 | `docs/bi-data-accuracy-backlog.md:112` |
| B1 | 5 张 Metabase 隐藏表暴露 | 🔴 | 需管理员决定暴露或标 `deprecated`；影响 7 例金样 | Metabase Admin | `docs/bi-metabase-todo.md:100-102,160-162` |
| B2 | 17 条 `openQuestions` 回填 | 🔴 | 业务口径开放问题未回填 | 业务 owner | `docs/bi-metabase-todo.md:107,155-158` |
| — | 冲突卡片改写 | 🔴 | #46/#473/#121/#125 由卡片作者决定，技术侧不代改 | 卡片作者 | `docs/bi-metabase-todo.md:81,111` |
| — | 真·结果集 EX | ⏸ | 按决定暂缓；当前 EX 仅表示「返回非空」 | 决策 | `docs/bi-metabase-optimization-plan.md:592,750` |
| — | ~~`get_metric_definitions` 的 `toolNotes` 注记~~ | ✅ 2026-12-17 | `.env` 的 `toolNotes` 已补该工具条目（口径唯一真相 / 冲突时以此为准）；`.env.example` 精简示例无需同步 | — | `docs/bi-metabase-todo.md:138`；`apps/agent-server/.env` |
| — | BI 治理闭环 0% | 🔴 | FK 0/18、owner 全占位、5 张隐藏表未决；是 P0-2/B1/B2 的汇总项 | 业务 + 管理员 | `docs/bi-metabase-todo.md:184,187` |

## 2. 技能 / Agent

| 事项 | 状态 | 缺什么 / 阻塞 | 依赖 | 来源 |
|---|---|---|---|---|
| 决策点主动护栏（「已读 N 个定义却 0 执行」） | 🔴 | 本批未做；`ToolAnnotationsSchema` 无透传通道，需 `chat.ts` 观察 + 真实 BI 复跑 | 开发（高风险） | `docs/text2sql-text2api-plan.md:370,446,468` |
| 「部分不可答要证据 + 全覆盖」强制执行 | 🔴 | 现仅靠技能文字引导，未在编排层强制 | 核心循环改动 + 用户确认 | `docs/text2sql-text2api-plan.md:469` |
| 通用角色未设 `enforceGrounding` | 🔴 | 通用角色做数据查询时零工具数据给具体事实无拦截 | 角色配置 | `docs/agent/OUTPUT_BEST_PRACTICE_ALIGNMENT.md:87` |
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
| 交互式会话工具未收窄 | 🟡 | P2 待办：全部内置工具常驻注入，需 per-run allowlist | `docs/BEST_PRACTICE_ALIGNMENT.md:105,554` |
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

## 7. 其它测试与护栏

| 事项 | 状态 | 缺什么 / 阻塞 | 来源 |
|---|---|---|---|
| S-7 补跑上限 / 队头阻塞（P2） | 🟡 | `maxCatchUpMs`；tick 内按任务异步派发 + 并发上限 | `docs/agent/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:215` |
| P1 测试补齐清单（9 项） | 🟡 部分闭环 | 已有：越权建对话 / 上传伪造类型 / SSRF / 检查失效；2026-12-17 补工具作用域 2 条（`tests/risk-hard-deny.test.ts`，原生 SQL 硬拒 + 会话只读授权不降级已登记）：9/9 绿。仍缺：无人值守写端到端 / 多实例双 tick / 时区（`validateCron` 未传 timezone，需改 `new Cron` + DST 策略） | `docs/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:325-337` |
| gold SQL 静态校验层未落地 | 🔴 | 最该补的根因之一 | `docs/agent/REVIEW_FINDINGS_OUTPUT_QUALITY_2026-10-17.md:27` |
| Jev 中文置信度校准 | 🟡 | 主要可量化缺口（另有"坐席 state 未净化"为非量化已知风险），需分桶指标 + 人工抽检回流 | `docs/agent/support-jev-plan.md:126,170` |
| 通道按 owner 归属暂缓 | ⏸ | 等登录体系上线后一起做 | `docs/agent/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:286` |
| Prompt 缓存精细化等 P2 项 | 🟡 | 时钟取整 / 固定工具集 / 消息段断点；写操作幂等键与执行结果审计、补跑上限 | `docs/agent/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:319` |
| 网关 / 网关型外部依赖 | 🟡 | 本地文档检索 ❌ 未做；P3 闲聊兜底 / 写参数动态语言 / 操作说明补全 | `docs/agent/ENTERPRISE_ROADMAP.md:38,136` |

## 8. 推进顺序建议

1. **先解除外部阻塞**：P2-2（凭据已配置但本环境超时，需在可达网络跑 `/api/database` + `SELECT 1`）、P0-2 / B1 / B2（业务签字与管理员决策）。
2. **再做真实复算**：P0-3 / P0-4 / P0-5、P1-1 重跑金样，确认口径结论在真实数据上成立。
3. **已完成的本地项**：P2-1 确定性 skill 触发 E2E、REVIEW 的 P1-6/P1-10 未执行语义、P1-3 / P1-4、BI 技能闸 S-1（均为 2026-12-16 闭环；P2-1 真机复跑仍待；BI backlog 的 P1-6 卡片后门仍开放）。
4. **再做需评审的运行时项**：P1-5 闸门误伤、P1-6 卡片直查后门、gold SQL 静态校验层、P1 测试补齐 9 项。
5. **最后处理文档与历史清理**：§6 全部可零风险批量处理。
