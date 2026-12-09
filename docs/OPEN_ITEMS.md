# 未完成事项总清单（2026-12-09 汇总）

> 来源：全量梳理 `docs/` 下 87 个 `.md` 及其引用的代码 / 配置；同一事项在多处出现时，**以最新或权威文档为主**，其余列为“重复来源”。
> 状态：🔴 待决策/阻塞 ｜ 🟡 待验证/待回归 ｜ ⏸ 冻结/暂缓 ｜ ⚪ 历史/文档清理。
> 本清单**只汇总未完成项**，不代表全部应立即做；需要改运行时、业务签字、凭据或 A/B 的项，按各来源文档的阻塞条件推进。

## 0. 已闭环 / 状态更正（不列入下方待办）

- **2026-12-09 已闭环**：`business-data-query` 技能 S-1（护栏章节文本）、S-2（lint 能力措辞）、S-3（补充文档一致性）、S-4（歧义判据）、S-5（加粗格式）；P1-1 的 `search_values` 技能指路；`docs/bi-sql-best-practices.md` §2.9 补「未跑完的一天」。验证：`bi-tool-ergonomics` + `skills-local` 26/26 通过。
- **S-1 仍有一项未完成**：同一轮 `read_skill` 后技能闸仍拦、下一轮重试的**端到端用例**待补（见 §2）。
- **P0-1 状态确认**：`apps/agent-server/.data/skills-state.json:3` 仍为 `disabled: ["business-data-query"]`，技能确实全局关闭。
- **P2-2 状态更正**：文档原写「无 BI 凭据」，但 `apps/agent-server/.env:482` 现已填 `BI_API_KEY`（值不记录）、`:484` 填 `BI_BASE_URL`；是否具备真实 SQL 冒烟条件需重新判定。

## 1. BI / 数据正确性

| 编号 | 事项 | 状态 | 缺什么 / 阻塞 | 依赖 / 负责人 | 主来源 |
|---|---|---|---|---|---|
| P0-1 | 恢复 `business-data-query` 技能可用 | 🔴 | 技能在 `.data/skills-state.json` 的 `disabled` 列表里，索引/`read_skill`/勾选三处都拿不到 | 管理员在 `/skills` 打开 | `docs/bi-data-accuracy-backlog.md:22` |
| P0-2 | 业务口径正式签字 | 🔴 | 10/10 口径 owner 为 `verify-demo` 占位；18 条 FK 签字 `PENDING_HUMAN_SIGNOFF`；`amount`/`changeAmount`、`=6`/`IN(3,6)` 待业务决定 | 业务 owner | `docs/bi-data-accuracy-backlog.md:28`；`apps/agent-server/bi-semantic/fk-signoff.json:7`；重复来源 `docs/bi-metabase-todo.md:73-81,144-158`、`docs/bi-metabase-decisions.md:5,44,144` |
| P0-3 | 会员存量 / 首充口径真实复算 | 🟡 | 未做两基准日实测；需「新增−流失=期末−期初」瀑布交叉验证 | BI 评测 / 凭据 | `docs/bi-data-accuracy-backlog.md:34` |
| P0-4 | 账号 / 设备去重回归 | 🟡 | 未并行跑 `uniqExact(uid)` 与旧 `guid` 口径并留差异记录 | BI 评测 / 凭据 | `docs/bi-data-accuracy-backlog.md:40` |
| P0-5 | 国家维度实测回归 | 🟡 | #120/#121/#125/#126 未实测；`ipCountryCode` 取值查询被闸门静默跳过未修 | BI 评测 + P1-5 闸门评审 | `docs/bi-data-accuracy-backlog.md:46` |
| P1-1 | 过滤值写错（valueMatch 31.3%） | 🟡 | 技能指路已补；**词字典重跑金样 + token/轮数 A/B 未做** | A/B 授权 + 模型额度 | `docs/bi-data-accuracy-backlog.md:54`；重复来源 `docs/bi-metabase-todo.md:136` |
| P1-2 | 元数据补描述 | 🔴 | 781 字段仅 207 有描述、187 卡片列无描述；`orderStatus`/`orderType` 无描述且枚举描述会过期 | 业务 / Metabase Admin | `docs/bi-data-accuracy-backlog.md:62`；重复来源 `docs/bi-metabase-todo.md:164-166`、`docs/bi-metabase-optimization-plan.md:743` |
| P1-3 | JOIN / 列存在性预检落地 | 🟡 | `JOIN_DANGLING_REF`、`GROUP_BY_SELECT_MISMATCH` 等形态需回归用例 + 轨迹可观测 | 开发 | `docs/bi-data-accuracy-backlog.md:68` |
| P1-4 | 静默截断 / 失败误译回归 | 🟡 | 需确认 `result_overflow_mode='throw'` 默认生效、5xx/超时文案不出现「库里没有」 | 开发 | `docs/bi-data-accuracy-backlog.md:74` |
| P1-5 | 闸门误伤评审 | 🔴 | 列别名 `as call`、函数 `truncate` 被关键词误判；`ipCountryCode` 取值查询被硬拒；`checkCaliber()` 写死列名 | 专项评审 | `docs/bi-data-accuracy-backlog.md:80`；重复来源 `docs/bi-metabase-todo.md:137` |
| P1-6 | 卡片直查后门 | 🔴 | `execute_query(question_id)` 曾绕过 `assertSql`/`lintSql`/SETTINGS/只读校验 | 开发 + 回归 | `docs/bi-data-accuracy-backlog.md:86` |
| P2-1 | skill 触发端到端 | 🔴 | 基线出现过未触发 `read_skill`；`verification-plan` §H 未闭环 | 开发 / 验证 | `docs/bi-data-accuracy-backlog.md:94`；重复来源 `docs/verification-plan-20261019.md:5,173` |
| P2-2 | BI 凭据冒烟 | 🟡 | 需重新核对 `.env` 现有 `BI_API_KEY` 是否可用于真实只读 SQL 冒烟 | 运维 | `docs/bi-data-accuracy-backlog.md:100`；重复来源 `docs/bi-metabase-todo.md:134,168` |
| P2-3 | A/B 全量重跑 | ⏸ | 用户 2026-11-12 明确暂缓；目标达成记为「0%（未验证）」 | 用户授权 + 模型额度 | `docs/bi-data-accuracy-backlog.md:106`；重复来源 `docs/bi-metabase-todo.md:46,116,183` |
| P2-4 | 中间表 / 未同步日交付纪律 | 🟡 | 文本规则已有，缺交付格式逐条检查留痕 | 验证 | `docs/bi-data-accuracy-backlog.md:112` |
| B1 | 5 张 Metabase 隐藏表暴露 | 🔴 | 需管理员决定暴露或标 `deprecated`；影响 7 例金样 | Metabase Admin | `docs/bi-metabase-todo.md:100-102,160-162` |
| B2 | 17 条 `openQuestions` 回填 | 🔴 | 业务口径开放问题未回填 | 业务 owner | `docs/bi-metabase-todo.md:107,155-158` |
| — | 冲突卡片改写 | 🔴 | #46/#473/#121/#125 由卡片作者决定，技术侧不代改 | 卡片作者 | `docs/bi-metabase-todo.md:81,111` |
| — | 真·结果集 EX | ⏸ | 按决定暂缓；当前 EX 仅表示「返回非空」 | 决策 | `docs/bi-metabase-optimization-plan.md:592,750` |
| — | `get_metric_definitions` 的 `toolNotes` 注记 | 🟡 | `.env` 的 `toolNotes` 仍未写该工具条目（Agent 侧展示优化） | 开发 | `docs/bi-metabase-todo.md:138` |
| — | BI 治理闭环 0% | 🔴 | FK 0/18、owner 全占位、5 张隐藏表未决；是 P0-2/B1/B2 的汇总项 | 业务 + 管理员 | `docs/bi-metabase-todo.md:184,187` |

## 2. 技能 / Agent

| 事项 | 状态 | 缺什么 / 阻塞 | 依赖 | 来源 |
|---|---|---|---|---|
| S-1 端到端用例（同轮 `read_skill` 后技能闸仍拦、下一轮重试） | 🟡 | 文本已修，缺端到端用例 | 开发 / 验证 | `docs/bi-data-accuracy-backlog.md:165` |
| 决策点主动护栏（「已读 N 个定义却 0 执行」） | 🔴 | 本批未做；`ToolAnnotationsSchema` 无透传通道，需 `chat.ts` 观察 + 真实 BI 复跑 | 开发（高风险） | `docs/text2sql-text2api-plan.md:370,446,468` |
| 「部分不可答要证据 + 全覆盖」强制执行 | 🔴 | 现仅靠技能文字引导，未在编排层强制 | 核心循环改动 + 用户确认 | `docs/text2sql-text2api-plan.md:469` |
| 通用角色未设 `enforceGrounding` | 🔴 | 通用角色做数据查询时零工具数据给具体事实无拦截 | 角色配置 | `docs/agent/OUTPUT_BEST_PRACTICE_ALIGNMENT.md:87` |
| P1 中文枚举 / 状态原样上屏 | 🟡 | `PENDING`/`active` 等枚举无服务端映射 | 映射设计 | `docs/agent/OUTPUT_BEST_PRACTICE_ALIGNMENT.md:94` |
| 观影助手 V0 占位 | ⏸ | 文档 only；mock catalog / 用户 API / Skill/MCP/A2A 均为占位 | 产品决策 | `docs/agent/VIEWING_ASSISTANT_AGENT.md:9,100-111,193-202` |
| 真异步子代理编排 + mid-flight steer | ⏸ | 刻意未做；需 `runLoop` 契约改写 + 消息注入通道 | 开发 | `docs/deep-agents-plan.md:148` |
| A2a 未加引号字符串检测 | 🟡 | 代码已落地但标注「待提交」 | 提交 / 发布 | `docs/audit/dialog-reply-audit-20261019.md:230,249` |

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
| 结构化 `request_clarification` 卡未触发 | 🟡 | 模型倾向散文式澄清，需强化 system prompt 指引 | `docs/verification-plan-20261019.md:178` |
| 视觉模型 SKIP | 🟡 | `hyvision`/`ds4vexp` 额度/可用性 | `docs/verification-plan-20261019.md:90,141` |
| 推理过程默认英文被收起 | 🟡 | 降低可解释性；需服务端语言强制或前端展开 | `docs/verification-plan-20261019.md:171,176` |
| 元推理泄漏（记忆拟人化） | 🔴 | 长期记忆注入的用户偏好被误当本轮指令，需改注入措辞 | `docs/verification-plan-20261019.md:172,177` |
| 音频 / 视频 / 多 Agent 未覆盖 | 🟡 | 当前无音频、视频、多 Agent 协同（仅 `task` 单层子代理） | `docs/verification-plan-20261019.md:145` |
| 真实模型驱动端到端回归 | 🟡 | 挂账待补 | `docs/deep-agents-plan.md:484` |
| 独立取消子代理人工掐点验证 | 🟡 | 运行中点 × 独立取消某一个子代理仍未实测 | `docs/deep-agents-plan.md:149` |
| 模型行为随机性 SKIP | ⚪ | 某次运行未主动发起 `clarification_required`，按 SKIP 接受 | `docs/deep-agents-plan.md:516,520` |
| SQL 生成守卫语法校验缺口 | 🟡 | `isReadOnlySql` 不校验语法正确性；与 P1-3 / A2a 重叠 | `docs/audit/dialog-reply-audit-20261019.md:77,188` |
| `pnpm audit` / `pnpm why` 未执行 | 🟡 | 废弃传递依赖归属链与 advisory 状态未知；另留 1 条 dev-only `picomatch` 无修复版例外 | `docs/engineering-optimization-review.md:7,167` |
| 真实收益待长轨迹复跑 | 🟡 | 优化效果的真实收益未验证 | `docs/BEST_PRACTICE_ALIGNMENT.md:460` |

## 5. 基础设施 / 运维

| 事项 | 状态 | 缺什么 / 阻塞 | 来源 |
|---|---|---|---|
| 登录 / 租户 + NHI 治理 | ⏸ | 用户 2026-10-06 明确暂不需要登录体系；多端接入前置项 | `docs/BEST_PRACTICE_ALIGNMENT.md:100,512`；`docs/engineering-optimization-review.md:130` |
| 子进程 OS 级沙箱 | 🔴 | 唯一剩下的架构级隔离缺口，需 microVM/container runtime | `docs/BEST_PRACTICE_ALIGNMENT.md:513`；`docs/agent/sandbox-plan.md:3` |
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
| 主题文档仍引用已删除脚本 | ⚪ | `mcp-guide.md:376`、`bi-sql-best-practices.md:151,181`、`agent-infrastructure.md:336,466`、`PRODUCTION_READINESS.md:10,89`、`movie-safety-policy.md:5,64` | `docs/engineering-optimization-review.md:80-84` |
| `project-review.html` 历史观点未逐段复核 | ⚪ | 与各章正文细节无关的历史观点表述 | `docs/README.md:252` |
| `deep-agents-plan.md:410` 历史值 | ⚪ | 「26 个 `_` 前缀脚本」为历史值（现行 14） | `docs/engineering-optimization-review.md:82` |
| `README.md` 工具清单 21 个快照 | ⚪ | 挂账历史描述（现行 30） | `docs/engineering-optimization-review.md:83` |
| `MULTI_AGENT_ARCHITECTURE` 整体废止条目 | ⚪ | M0–M3 整体废止，5 项均「未落地」，需最终清理 | `docs/agent/MULTI_AGENT_ARCHITECTURE.md:3,238-242` |
| `ANALYTICS_CATALOG_*.md` 失效 | ⚪ | 随 `src/analytics` 删除而失效 | `docs/agent/README.md:30-31` |
| `AGENT_CHARTER` 结构差异清单回喂 | 🟡 | 「PC 列定义字段 vs 接口返回字段」未显式回喂模型 | `docs/agent/AGENT_CHARTER.md:248,417` |

## 7. 其它测试与护栏

| 事项 | 状态 | 缺什么 / 阻塞 | 来源 |
|---|---|---|---|
| S-7 补跑上限 / 队头阻塞（P2） | 🟡 | `maxCatchUpMs`；tick 内按任务异步派发 + 并发上限 | `docs/agent/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:215` |
| P1 测试补齐清单（9 项） | 🟡 | 越权建对话 / 上传伪造类型 / 工具作用域 / SSRF / 无人值守写 / 检查失效 / 时区 / 多实例并发 | `docs/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:325-337` |
| `tool_result.executed` 13 分支零测试 | 🟡 | 未执行/失败语义无回归保护 | `docs/agent/REVIEW_FINDINGS_2026-10-17.md:18`；`docs/agent/GUARDRAIL_REMEDIATION_ROADMAP.md:87` |
| P1-6 / P1-10 未执行语义丢失 | 🔴 | 未执行的库被当成「查过」；服务端重建 steps 丢弃 `executed` | `docs/agent/REVIEW_FINDINGS_2026-10-17.md:33,37` |
| 前端「未执行」语义三套冲突 + 配色 / a11y | 🟡 | `--warn` 变量不存在、`.step.warn .step-status` 缺失、aria/reduced-motion 缺口 | `docs/agent/REVIEW_FINDINGS_2026-10-17.md:42-43,54,56` |
| gold SQL 静态校验层未落地 | 🔴 | 最该补的根因之一 | `docs/agent/REVIEW_FINDINGS_OUTPUT_QUALITY_2026-10-17.md:27` |
| Jev 中文置信度校准 | 🟡 | 唯一持续缺口，需分桶指标 + 人工抽检回流 | `docs/agent/support-jev-plan.md:126,170` |
| 通道按 owner 归属暂缓 | ⏸ | 等登录体系上线后一起做 | `docs/agent/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:286` |
| Prompt 缓存精细化等 P2 项 | 🟡 | 时钟取整 / 固定工具集 / 消息段断点；写操作幂等键与执行结果审计、补跑上限 | `docs/agent/DEEP_AGENT_FULLCHAIN_AUDIT_2026-10-18.md:319` |
| 网关 / 网关型外部依赖 | 🟡 | 本地文档检索 ❌ 未做；P3 闲聊兜底 / 写参数动态语言 / 操作说明补全 | `docs/agent/ENTERPRISE_ROADMAP.md:38,136` |

## 8. 推进顺序建议

1. **先解除阻塞**：P0-1（打开技能）、P2-2（核实 BI 凭据是否已可用）、P0-2 / B1 / B2（业务签字与管理员决策）。
2. **再做真实复算**：P0-3 / P0-4 / P0-5、P1-1 重跑金样，确认口径结论在真实数据上成立。
3. **再动运行时**：P1-5 闸门评审、P1-6 后门、P1-3 / P1-4 回归、P2-1 skill 触发用例——这些会改行为，需单独评审与端到端验证。
4. **最后处理文档与历史清理**：§6 全部可零风险批量处理。
