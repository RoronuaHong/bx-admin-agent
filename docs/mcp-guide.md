# MCP 连接能力 · 实现与使用指南

> 版本：v1（2026-09-16）
> 定位：MCP 能力的**权威实现参考 + 用户使用手册**，与 `docs/mcp-connect-plan.md`（设计稿）配套。
> 设计原则贯穿全文：**勾选只表达「要接哪些外部数据源」**——不勾任何 MCP 时只注入本机内置工具（本地出图 / 工作区文件 / 任务计划等照常可用），勾选服务器再额外注入其外部工具。
> （2026-09-21 修正：旧版把「是否注入内置工具」也绑在勾选状态上，导致没勾连接器的新对话零工具——连本地出图都用不了。）

本项目位置：后端 `apps/agent-server/src`，前端 `apps/web/src`，共享类型 `packages/shared/src`。

---

## 1. 能力概览

- 入口是**输入框左下角「＋」工具菜单**（与「技能」合并；菜单项：添加文件 / 技能 / 连接器）。点「连接器」在菜单右侧飞出面板（搜索框 + 列表 + 底部操作），从已配置的服务器里勾选要连到当前对话的（可多选、可随时取消），勾上即连、模型即可用其工具；一个都不勾则只走**本机内置工具**（不接任何外部数据源，本地出图 / 工作区文件仍可用）。
- 服务器清单由部署侧提供（`.env` 的 `MCP_BUILTIN_SERVERS` 或 `.data/mcp-servers.json`），前端只做选择，不含「添加 / 删除」。
- 支持的传输：`stdio`（子进程）与 `Streamable HTTP`（远程）。
- 工具以 `mcp__<serverId>__<tool>` 命名空间注入模型，多源工具不重名冲突。
- **内置工具**（**始终注入**，与本对话勾了哪些连接器无关——它们是本机能力、不含任何外部数据面；「勾选」只表达「要接哪些外部数据源」）：`fs_write / fs_read / fs_edit / fs_ls`（对话工作区）、`write_todos`（任务计划）、`task`（委派子代理）、`read_skill`（技能全文）、`search_tools`（按需加载检索）、**`render_chart`（对话内本地出图，见 `skills/chart-visualization`）**、**`search_knowledge` / `knowledge_sources`（本地知识库检索，见 `docs/agent-infrastructure.md` §7）**。全部在 `BUILTIN_RISK` 登记级别，启动时 `assertBuiltinRiskCoverage()` 断言无漏登记。
- 写操作护栏：`requireConfirm` 的服务器，每次调用前弹出确认卡，用户允许才执行；超时按拒绝处理。
- **对话级启用集**：勾选结果持久化在该对话文档（GET/PUT `/chat/mcp/servers` 带 `conversationId`；旧实现的「会话级」已迁移），切换对话互不影响；技能启用集同构（`GET/PUT /chat/skills`）。
- 连接失败只记录状态、不影响聊天主流程；未连接/连接失败的服务器在工具循环里静默跳过。

成熟度：对照 `docs/agent-infrastructure.md` 的路线图，本项目处于 **M1（工具闭环）已达成**。

---

## 2. 架构与数据流

```
用户勾选 MCP ──PUT /chat/mcp/servers──▶ 对话级启用集(per-conversation, conversation.mcpServers) + 按需 connect
                                                  │
提问 ──POST /chat/stream──▶ chatStream                       │
                              │                               │
  collected=collectToolsDetailed(enabled) ──▶ hub.connect(id)（全局一条长连接，多服务器并行）
                              │                               │
              ┌───────────────┴───────────────┐              │
              │  runWithTools（工具循环）         │              │
              │   model.callAgent(tools,auto)  │              │
              │     → tool_calls?              │              │
              │     → 执行 callMcpTool          │──▶ hub.callTool
              │     → 结果回灌 role:tool         │◀── 工具结果
              │     → 再调用模型 …               │              │
              │   直到无 tool_calls 或达轮次上限   │              │
              └───────────────┬───────────────┘              │
                              │                               │
                  NDJSON: text_delta / tool_call / tool_result│
                       / confirmation_required / confirmation_response / text / done
                              ▼
                         前端气泡渲染工具步骤 + 确认卡
```

**关键模块分工**

| 文件 | 职责 |
|---|---|
| `src/mcp/config.ts` | 服务器配置持久化（`.data/mcp-servers.json`）；`loadServers / getServer / upsertServer / deleteServer / validateServerInput / toPublic`（凭据脱敏为键名）；`toolRisks` 工具级风险覆盖。 |
| `src/mcp/hub.ts` | 连接管理：`connect / disconnect / disconnectAll / listStatuses / reload / collectToolsDetailed / collectTools / callMcpTool / describeMcpTool`。每个 server 全局一条长连接（多服务器**并行**接入），工具命名空间编码，缺席服务器带原因上报。 |
| `src/risk.ts` | **工具风险分级（单一真相）**：`resolveToolRisk`（工具级 toolRisks → 内置登记表 → 服务器级 requireConfirm → 注解 → 未知兜底 → 会话只读授权）+ `verdictNeedsConfirm`；默认 fail-closed（未声明/查不到按 `MCP_UNKNOWN_TOOLS` 处理，默认弹确认卡）。 |
| `src/confirm.ts` | 写操作二次确认通道（一次性票据）：`requestConfirmation` 签发 `cfm_<uuid>` 票据并与 (sessionId, conversationId) 绑定，`answerConfirmation(ticket, sessionId, confirmed)` 校验归属后解挂；票据一次性；超时按拒绝。 |
| `src/audit.ts` | 安全审计留痕：append-only JSONL（`.data/audit/audit-YYYYMM.jsonl`），记录 allowed / confirmed / denied / timeout / grant_read / subagent_refused / ownership_mismatch；参数只存脱敏摘要 + sha256。 |
| `src/chat.ts` | 聊天引擎：`chatStream`（无工具→直连单次；有工具→`runWithTools`）；闸门接线（子代理按作用域限权 / deny 拒绝 / 票据确认 / 审计）；`streamCall` 边收增量边 yield；护栏常量。 |
| `src/models.ts` | 模型适配：OpenAI / Anthropic / Ollama；恢复 function calling（工具定义 + 流式 `tool_calls` 增量解析，按 index 拼接）；工具调用兜底 id 不可猜（`call_<uuid>`）。 |
| `src/session.ts` | 匿名会话：cookie `bx_agent_sid`、启用集 `mcpServers`、引用计数的落盘。 |
| `src/app.ts` | 端点装配：`/mcp/servers*`、`/chat/mcp/servers`、`/chat/confirm`（票据 + 会话归属校验 + 只读授权）、`/chat/stream` 等。 |
| `packages/shared/src/index.ts` | `ChatEvent` 类型（含 `tool_call / tool_result / confirmation_required（ticket/level/argSummary/canGrantRead）/ confirmation_response`）。 |
| `apps/web/src/api.ts` | 前端接口封装 + `ChatEvent` 镜像类型；`confirmToolCall(ticket, confirmed, { grantRead })`。 |
| `apps/web/src/pages/ChatPage.vue` | MCP 抽屉、工具步骤气泡、确认卡（**纯展示**：级别徽标 + 参数摘要表 + 只读授权勾选；无任何自动批准逻辑）。 |

---

## 3. 配置（服务器清单）

配置文件：`<agent-server>/.data/mcp-servers.json`（数组，原子写入：临时文件 + rename）。
**凭据（env / headers）只落本机文件**，接口一律只返回键名（`envKeys / headerKeys`）。

`McpServerConfig` 字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 稳定标识，同时作工具命名空间前缀；仅允许 `^[A-Za-z0-9_-]{1,32}$`。 |
| `label` | string | 展示名；缺省回退到 `id`。 |
| `transport` | `"stdio" \| "http"` | 传输方式。 |
| `enabled` | boolean | 是否启用（全局清单维度；会话维度另由启用集决定）。 |
| `command` | string | stdio：可执行命令。 |
| `args` | string[] | stdio：参数。 |
| `cwd` | string | stdio：工作目录。 |
| `env` | Record<string,string> | stdio：环境变量（**不回显**）。 |
| `url` | string | http：端点 URL。 |
| `headers` | Record<string,string> | http：请求头（**不回显**）。 |
| `timeoutMs` | number | 连接 / 调用超时（正数；默认 60_000）。 |
| `requireConfirm` | boolean | 该服务器的**全部**工具调用都需用户二次确认。 |
| `toolRisks` | object | 工具级风险覆盖（`{ "tool": "read" \| "write" \| "destructive" }`），优先级高于 `requireConfirm` 与注解（判定见 `src/risk.ts`）。 |
| `tools` | string[] | 工具白名单（**server 上的原始工具名**，非命名空间名）：声明后只把列出的工具注入模型，其余忽略；未声明 = 全部注入。用于「一个 server 提供多领域工具、但某角色只需其中一部分」——收窄暴露面、减少无关 schema（`src/mcp/hub.ts` `refreshTools` 过滤）。 |

`upsertServer` 的「合并」语义：保存时未传 `env` / `headers` 视为「保持原值」，避免编辑表单时清空已有凭据；前端凭据框为空即不覆盖。

---

## 4. 后端 API 契约

所有端点前缀按前端代理为 `/agent`（见 `apps/web` 的代理配置）；下表用服务侧原始路径。

| 方法 + 路径 | 说明 | 请求 | 响应 |
|---|---|---|---|
| `GET /mcp/servers` | 全局服务器清单（脱敏） | — | `{ servers: McpServerPublic[] }` |
| `POST /mcp/servers` | 新增或更新服务器（按 `id` upsert） | `Partial<McpServerConfig>` | `{ server: McpServerPublic }` / 400（校验失败） |
| `DELETE /mcp/servers/:id` | 删除配置并断开连接，从所有会话启用集摘除 | — | `{ ok: true }` / 404 |
| `POST /mcp/servers/:id/reload` | 重连并重列工具（配置变更后刷新） | — | `{ status: ServerStatus }` / 404 |
| `POST /chat/mcp/custom` | 对话面板添加**远程 HTTP** 连接器（走会话不走管理员令牌；拒绝 stdio / 同名 / 覆盖系统自带；写方法另受 `csrfOriginGuard` Origin 校验，见 `SECURITY.md` §17 B1） | `{ id; label; url; headerName?; headerValue? }` | `{ server: McpServerPublic }` / 400 |
| `DELETE /chat/mcp/custom/:id` | 移除对话面板添加的连接器（仅 `removable` 的文件级 HTTP；断连 + 全部对话勾选摘除 + 审计） | — | `{ ok: true }` / 404 |
| `POST /chat/mcp/servers/:id/reload` | 对话里的「重连」：与管理端共用同一处理器；**现已在处理器内走 `adminDenied()` 管理令牌校验**（2026-12-18 A1 修复，见 `SECURITY.md` §16），但仍属 `/chat/*` 会话路由 | — | `{ status: ServerStatus }` / 401 / 404 |
| `GET /chat/mcp/servers` | 可用服务器（含连接状态）+ **该对话**已启用 id | `?conversationId=` | `{ conversationId; available: ServerStatus[]; enabled: string[] }` |
| `PUT /chat/mcp/servers` | 保存勾选结果到**该对话**，触发对应连接/断开（异步） | `{ conversationId; enabled: string[] }` | `{ conversationId; enabled: string[]; available: ServerStatus[] }` |
| `GET /chat/skills` | 技能目录索引 + 该对话勾选的技能 | `?conversationId=` | `{ conversationId; available: SkillMeta[]; enabled: string[] }` |
| `PUT /chat/skills` | 保存该对话勾选的技能（勾选 = 全文注入系统提示动态后缀） | `{ conversationId; enabled: string[] }` | `{ conversationId; enabled: string[] }` |
| `POST /chat/confirm` | 写操作确认回调（**用一次性票据**，不用 callId） | `{ ticket; confirmed: boolean; grantRead?: boolean }` | `{ ok: boolean; confirmed: boolean }` / 403（票据与会话不匹配，记 `ownership_mismatch` 审计） |
| `POST /chat/stream` | 一轮对话（HTTP Streamable，NDJSON 分块） | `{ text; model?; images?; conversationId? }` | `application/x-ndjson`（每行一条 `ChatEvent` JSON） |
| `POST /chat/subagent/:conversationId/:subagentId/cancel` | **独立取消**某一个运行中的子代理（不影响主代理继续运行） | — | `{ ok: true; cancelled: boolean }`（未命中运行中实例 → `cancelled:false`）/ 404（对话不存在或不属于当前设备） |

`ServerStatus`：`{ id, label, transport, enabled, connected, connecting?, error?, toolsError?, tools, toolNames, removable }`（`connecting` = 连接过程未完（工具清单还没列完），此时 `connected=false`；`toolsError` = 连接正常但 `listTools` 失败，与「服务器本来没有工具」区分；`removable` = 只有「对话面板添加的文件级远程 HTTP 连接器」为 true，前端据此显示移除按钮）。`SkillMeta` 带同名语义的 `source: "builtin" | "local"`（技能管理页只有 local 可编辑/删除）。

会话 cookie 注意：`GET/PUT /chat/mcp/servers` 与 `POST /chat/stream` 在「未带有效会话 cookie」时**必须回写 cookie**，否则每次请求都生成新会话，启用集存不住（已修复）。

流式与断连：`/chat/stream` 走 HTTP Streamable（`Transfer-Encoding: chunked` + NDJSON，每行一条事件），**不使用 SSE**——`text/event-stream` 会被 vite dev 代理缓冲，导致工具步骤/确认事件无法实时到达前端。前端点“停止”或关闭页面时，`@hono/node-server` 会 abort `c.req.raw.signal`；该信号已透传给 `chatStream → callModel` 的 `fetch` **以及 MCP 工具调用（`callMcpTool` 的 `signal`）**，可中止在途模型调用与在途 MCP 调用（避免服务端空跑）。

vite 代理注意：`apps/web/vite.config.ts` 只对 `/agent` 设 `Accept-Encoding: identity`，**不要**在 `proxyRes` 监听里再手动 `pipe`——http-proxy 默认已透传响应，手动再 pipe 会叠加成双管道，导致每个流事件重复两遍。

---

## 5. 事件契约（server → web，HTTP Streamable / NDJSON）

`ChatEvent`（`packages/shared/src/index.ts`，前端镜像在 `apps/web/src/api.ts`）：

```ts
| { type: "text"; text: string }
| { type: "text_delta"; text: string }                 // 流式增量
| { type: "model"; id: string; label: string }
| { type: "tool_call"; id: string; name: string; server?: string; args?: string }
| { type: "tool_result"; id: string; name: string; ok: boolean; text: string }
| { type: "confirmation_required"; ticket: string; level: string; name: string; reason: string; argSummary: string; canGrantRead: boolean }
| { type: "confirmation_response"; ticket: string; confirmed: boolean }
// 子代理（task 委派）独立事件维度：异步产出，旧前端忽略未知 type 即向后兼容。
| { type: "subagent_start"; id: string; parentId: string; description: string }
| { type: "subagent_delta"; id: string; text: string }
| { type: "subagent_end"; id: string; ok: boolean; status: "done"|"cancelled"|"error"; text: string }
| { type: "error"; error: LocalizedToken; message?: string; code?: string | number }
| { type: "usage"; tokens: number; budget: number; window: number; turns: number; dropped: number; toolResultsCleared: number; summarized?: boolean; toolResultsOffloaded?: number; rounds?: number; toolCalls?: number; modelRetries?: number; modelFallbacks?: number; toolFusions?: number; pseudoCallRetries?: number; costTokens?: number }  // 上下文用量（透明度；字段以 `conversation-state-plan.md` §契约为准）
| { type: "done" }
```

事件顺序（工具循环内一轮）：`text_delta* → tool_call → (confirmation_required → confirmation_response)? → tool_result → … → 下一轮 text_delta* … → text → usage → done`。

**子代理事件**：模型调用 `task` 时，服务端为每个子代理产出 `subagent_start → subagent_delta* → subagent_end`（`subagent_start.id` 为子代理运行 id，供**独立取消**使用；`parentId` 是发起委派的 `task` 工具调用 id，用于 UI 关联步骤）。子代理执行期间主代理阻塞等待交接摘要，但事件逐片转发，前端可见实时进度；交接摘要仍经 `tool_result` 回灌模型上下文。

**上下文预算**：以 token 计并由模型窗口推导 —— 历史预算 = `(CONTEXT_WINDOW − MODEL_MAX_OUTPUT_TOKENS − 工具 schema − MCP_TOOL_RESULT_BUDGET) × CONTEXT_SAFETY_RATIO`；跨轮裁剪后保证首条为 `user`（部分 provider 要求）。本轮工具结果超 `MCP_TOOL_RESULT_BUDGET` 时从最旧的开始清理并替换为占位文本，但保留最近 `MCP_TOOL_RESULT_KEEP` 组与 `MCP_TOOL_RESULT_PROTECT` 白名单（**支持 `*` 通配**，如 `mcp__movie__*` 保护整台 MCP 服务器的工具结果不被卸载，适合「多轮同主题检索」场景，避免早期结果被卸载后模型失忆）。跨轮只保留工具**轻量句柄**（工具名 + 参数摘要 + 结果规模），不保留结果正文。窗口由 `MODEL_<ID>_CONTEXT_WINDOW` / `MODEL_CONTEXT_WINDOW` 配置。

---

## 6. 工具循环与护栏

`src/chat.ts` 中的常量（均可经环境变量覆盖）：

| 常量 | 默认 | 环境变量 | 说明 |
|---|---|---|---|
| `HISTORY_MAX_TURNS` | 8 | — | 带入模型的历史轮数（实际取 `×2` 条消息）。 |
| `HISTORY_CHAR_BUDGET` | 24000 | — | 历史字符预算，超了从头裁剪。 |
| `MCP_MAX_TOOLS` | 80 | `MCP_MAX_TOOLS` | 注入模型的工具数上限。超出时按确定性顺序截断，并把**被裁掉的服务器**写进系统提示（不静默丢弃）。 |
| `RECONNECT_COOLDOWN_MS` | 30000 | `MCP_RECONNECT_COOLDOWN_MS` | 连接失败后的重试冷却：避免一个挂掉的 server 让**每一轮对话**都等一次连接超时（前端「重连」可即时绕过）。 |
| `TOOL_SEARCH_MODE` | auto | `TOOL_SEARCH_MODE` | 工具 schema 注入策略：`auto` = 超出窗口比例才按需加载，`on` = 强制按需，`off` = 永远全量。 |
| `TOOL_SEARCH_RATIO` | 0.1 | `TOOL_SEARCH_RATIO` | auto 的阈值：MCP 工具 schema 占上下文窗口超过该比例 → 改为按需检索加载。 |
| `TOOL_SEARCH_RESULTS` | 8 | `TOOL_SEARCH_RESULTS` | 单次检索最多返回并加载多少个工具（硬上限 20）。 |
| `TOOL_CATALOG_MAX_NAMES` | 200 | `TOOL_CATALOG_MAX_NAMES` | 系统提示里工具索引（仅名称）最多列多少个，防止索引本身变成新负担。 |
| `MCP_IDLE_TIMEOUT_MS` | 1800000 | `MCP_IDLE_TIMEOUT_MS` | 空闲连接回收阈值（0 = 关闭回收）。 |
| `MCP_IDLE_SWEEP_MS` | 300000 | `MCP_IDLE_SWEEP_MS` | 空闲回收扫描间隔（定时器 unref，不阻止进程退出）。 |
| ~~`MCP_CONFIRM_STRICT`~~ | — | ~~`MCP_CONFIRM_STRICT`~~ | **已废弃**（见 `src/mcp/hub.ts:79` 注释）：保守语义「未声明风险 = 需确认」现在是内置默认行为，不再由该环境变量开关控制。 |
| `MAX_TOOL_ROUNDS` | 28 | `MCP_MAX_TOOL_ROUNDS` | 工具循环轮次上限，达上限即收束而非编造。**2026-09-28 复核更正：原写 14，现默认 28**（`chat.ts:85-90`，与无人值守 `SCHEDULE_MAX_TOOL_ROUNDS` 拉齐；注意 `/chat/autonomy` 展示口径在 `app.ts` 仍写 14，待统一）；定时任务另有 `MCP_SCHEDULE_MAX_TOOL_ROUNDS`（默认同为 28）。 |
| `MAX_TOOL_RESULT_CHARS` | 12000 | `MAX_TOOL_RESULT_CHARS` | 单条工具结果回灌截断长度。 |
| `TOOL_DEDUP_SAME_ROUND` | on | `TOOL_DEDUP_SAME_ROUND` | 同轮同参数去重：一轮内模型重复发出的相同工具调用（`name` + 规范化参数）只执行一次，其余回灌「已跳过（同轮重复）」。 |
| `DOOM_LOOP_MAX_ROUNDS` | 3 | `MCP_DOOM_LOOP_MAX` | 跨轮 Doom Loop 熔断：同一组工具调用**连续**重复达到该轮数即主动收束（追加提示并 `break`），避免无限循环空耗 token；设置 ≥2。 |
| — | 60000 | — | `src/mcp/hub.ts` 连接/调用默认超时。 |
| — | 120000 | `MCP_CONFIRM_TIMEOUT_MS` | `src/confirm.ts` 确认等待超时（超时按拒绝）。 |

工具注入使用 `tool_choice: "auto"`；Ollama 通道不接工具（工具结果降级为 user 文本，保证多轮连贯）。

**工具模式与工具通道现状**：内置工具（fs_* / write_todos / read_skill / task / render_chart …）**始终注入**，与本对话勾了哪些连接器无关——它们是本机能力、不含外部数据面；勾选只决定「额外接入哪些外部工具」。外部工具的注入依据是「对话是否勾选了 MCP」而不是「是否成功发现到 MCP 工具」——否则某个服务器连不上会让对话静默降级、模型无从知晓原因。系统提示**动态段**会注入「工具通道现状」：本次注入了多少 MCP/内置工具、来自哪些服务器、哪些勾选的服务器缺席及原因（未配置 / 已禁用 / 连接失败 / 工具清单失败 / 无工具）、因上限被裁掉哪些服务器。目的是让模型知道**能力边界**：用户问到缺席域时如实说明，而不是编造或用别的域数据推断。未勾任何外部服务器时也照实渲染（「MCP 工具 0 个，内置工具 N 个」）。

**顺序与缓存**：工具清单按 `serverId → 工具名` 双排序（`chatStream` 对启用集去重排序 + hub 内排序），保证 system+tools 前缀跨轮稳定 —— 顺序随勾选顺序漂移会让 prompt 缓存全部失效。

**工具按需加载（Tool Search）**：工具定义本身是纯开销，服务器一多就会把上下文吃掉（Anthropic 实测：全量注入在读到用户请求前就消耗数十万 token，改按需后 150k → 2k）。因此当 MCP 工具 schema 占上下文窗口超过 `TOOL_SEARCH_RATIO`（默认 10%，对齐 Claude Code `ENABLE_TOOL_SEARCH=auto`）时自动切换：

- 注入的工具只剩内置工具 + `search_tools`，MCP 工具**只把名字**写进系统提示（工具索引，按服务器分组，受 `TOOL_CATALOG_MAX_NAMES` 限制）；
- 模型要调用某个 MCP 工具，先调 `search_tools({query})`（关键词可命中工具名 / 描述 / 服务器名），命中的工具 schema 立即加载并可在同一轮后续调用；
- **未加载的工具直接调用会被拒绝**并回灌引导（模型只见过名字，没见过参数）；
- 加载受 `MCP_MAX_TOOLS` 约束，超限时如实说明哪些没有加载；
- 子代理同样按需（各自独立一份已加载集合）。

| 环节 | 行为 |
|---|---|
| 阈值判定 | `toolSearchEnabled(model, eagerTokens)`：off 永不 / on 强制 / auto 比比例 |
| 检索排序 | `searchMcpTools`：原始工具名精确命中 100 > 命名空间名包含 60 > 描述 20 > 服务器 10，未命中的关键词扣分（多词查询要求大部分命中）；平票按名字排序（确定性） |
| 索引上限 | 只列前 `TOOL_CATALOG_MAX_NAMES` 个名字，并标注「只列了 x/y」 |

> 小规模接入（十几个工具）不会触发，行为与全量注入完全一致；只有工具多到会挤占上下文时才切换。

**已知护栏缺口**（对照基础设施文档 M1 项，待补）：并发工具调用、断点恢复。当前已做：轮次上限 + 工具数/结果长度上限 + **同轮同参数去重** + **跨轮 Doom Loop 熔断**（见下方 §6.1）。

**§6.1 循环护栏（同轮去重 + 跨轮 Doom Loop 熔断）**：agent 最典型的失效模式是「模型卡在同一组工具调用上无限循环」——既拿不到进展，又持续烧 token。`runLoop` 内置两道护栏：
- **同轮同参数去重**：每轮维护一个已执行签名集合（工具名 + 规范化参数；参数按 key 递归排序后序列化，故 key 顺序不同但语义相同不误判）。一轮内模型重复发出的相同调用只执行一次，其余回灌一条 `tool_result`（ok=false，文案「已跳过（同轮重复）」），保持模型上下文对齐（每个 `tool_call` id 都有对应结果）。`task` 批量内的重复子任务同样去重。跨轮允许重新执行，避免误杀「重新取数」等合法重复。
- **跨轮 Doom Loop 熔断**：每轮结束后把「本轮实际执行的调用指纹」（去重后的签名集合）交给 `LoopGuard`。同一指纹**连续**重复达到 `DOOM_LOOP_MAX_ROUNDS`（默认 3）即判定陷入无效循环，主动 `break` 并追加一段提示（建议用户调整问题 / 换更具体的检索词 / 收窄勾选的服务器）。指纹变化或空轮（无执行）会重置连击，不会误伤正常多轮任务。
- 两道护栏都由纯函数支撑（`toolCallSignature` / `LoopGuard`），单测在 `apps/agent-server/tests/deep-agent-control.test.ts`（原 `_mcp-multi-server-check.mjs` 已移除，见 §11）；开关见上表。

---

## 7. 写操作确认流程（risk.ts 风险分级 + 一次性票据）

**确认门判定顺序**（`src/risk.ts` `resolveToolRisk`，对齐 MCP 工具注解语义，**fail-closed**）：

1. 工具级显式覆盖（服务器配置 `toolRisks[tool]`）→ 按配置；
2. 内置工具登记表（`builtins.ts` 的 `BUILTIN_RISK`；启动时 `assertBuiltinRiskCoverage()` 断言无漏登记）→ 按登记；
3. 服务器级 `requireConfirm: true` → `destructive`（全部工具确认）；
4. 注解 `readOnlyHint: true` → `read`，不确认；
5. 注解 `destructiveHint: true` → `destructive`，确认；
6. 注解两者均显式 `false` → `write`，确认；
7. 未命中（含**查不到 / 未连接**）→ 按 `MCP_UNKNOWN_TOOLS`：`confirm`（默认，弹卡）| `deny`（直接拒绝）| `allow`（按只读放行）；
8. 会话级只读授权（确认卡勾选写入 `conversation.readGrants`）：仅对「未声明级别」且同服务器的工具降为 `read`。

确认口径：**只有「外部副作用」且级别非 read 才弹卡**；内置工作区写（`fs_write` 等，无外部副作用）免确认；`run_native_query` 这类「效果取决于传入文本」的工具按工具级配置定级（destructive = 永远弹卡，不看 SQL 内容）。判定只在服务端做，前端**零自动批准**。

流程：

1. 判定为需确认的调用，模型返回 `tool_calls`。
2. `runLoop` 调 `requestConfirmation({ sessionId, conversationId, callId, tool, serverId })` 签发**一次性票据** `cfm_<uuid>`（与请求会话绑定），随后 yield `confirmation_required`（带 `ticket / level / reason / argSummary（脱敏参数摘要）/ canGrantRead`），挂起等待。
3. 前端收到事件 → 渲染确认卡（工具名 + 服务器 + 级别徽标 + 原因 + 参数摘要表）→ 用户点「允许 / 拒绝」（可选勾选「本对话内按只读处理」）→ `POST /chat/confirm { ticket, confirmed, grantRead? }`。
4. `answerConfirmation(ticket, sessionId, confirmed)`：ticket 不存在/已失效 → 拒绝；**sessionId 与当前请求会话不匹配 → 403 且记审计（ownership_mismatch）**；匹配则解挂，`confirmation_response` 回推前端；允许则执行，拒绝/超时把结果回灌模型。
5. 确认请求本身零副作用；超时（默认 120s）按拒绝处理；票据一次性（应答即删，伪造/重放无效）。
6. 每次闸门决策写审计（`src/audit.ts`）：allowed（仅外部只读）/ confirmed / denied / timeout / grant_read / subagent_refused / ownership_mismatch，参数只存脱敏摘要 + sha256。

子代理的可执行范围**按作用域判定**（2026-09-22 细化，`risk.ts` `subagentMayExecute`）：免确认的**工作区写**（`fs_write` / `fs_edit`——沙箱内、有路径与体积上限、可回查）放行；**需要用户确认**的外部写 / 破坏性 / 未知工具在闸门处**立即拒绝**并回喂明确错误（不进入确认流程，避免确认事件被子代理消费循环丢弃后静默挂起到超时）。`SUBAGENT_ALLOW_WRITE=on` 仍被忽略并告警（确认事件转发未实现）。理由与验证见 `docs/write-op-safety-plan.md` §9.7。

---

## 8. 会话与连接生命周期

- 会话：匿名 cookie `bx_agent_sid`（UUID 校验防伪造），TTL 由 `config.sessionTtlMs` 决定；停用会话的启用集一并清除。
- 启用集：**每个对话文档**保存 `mcpServers: string[]`（勾选的 id）。空数组 = 只用内置工具、不接任何外部数据源。技能启用集同理存 `conversation.skillsEnabled`。
- 连接复用：hub 内 `conns` 以 serverId 为键，全局一条长连接；**多服务器并行接入**（串行会让等待时间随服务器数量线性增长）。
- 连接单飞（single-flight）：连接过程的 promise 记在 `pendingConns`，并发/过早的 `connect` 复用同一次连接 —— 否则第二个调用会拿到「工具清单还没列完」的半成品，被误判成「服务器未暴露任何工具」。连接期间 `ServerStatus.connecting=true` 且 `connected=false`（前端显示「连接中」），工具清单列完才转「已连接」。
- 失败处理：连接失败 / 工具清单失败分别记入该连接的 `error` / `toolsError`，并**如实上报给模型**（见 §6「工具通道现状」）；连接失败后进入 30s 冷却窗口（`MCP_RECONNECT_COOLDOWN_MS`），窗口内复用失败状态、不再重复等待超时，前端「重连」不受冷却限制。连接失败时立即关闭传输，避免留下孤儿 stdio 子进程。
- 可观测：每轮工具模式对话打一行 `[chat:tools] mcp=<注入数> builtin=<内置数> ready=<id(工具数)> unavailable=<id(原因)> dropped=<被裁服务器>` —— 排查「模型说没有这个能力」时先看这行。
- 连接/断开策略（`PUT /chat/mcp/servers`）：新勾选的立即 `connect`（异步，不阻塞响应）；取消勾选的，只有当**没有任何对话**仍引用（`listEnabledMcpServers()` 跨对话统计）才 `disconnect`（引用计数）。
- 空闲回收：`startIdleSweeper()`（`src/index.ts` 启动）每 `MCP_IDLE_SWEEP_MS`（默认 5 分钟）扫一次，超过 `MCP_IDLE_TIMEOUT_MS`（默认 30 分钟）没被使用的连接直接断开（stdio 子进程不常驻），下次用到时自动重连。**在途调用（`busy>0`）与正在连接的连接不动**；阈值配 0 = 关闭回收。
- 进程退出：`disconnectAll()` 断开全部。
- 状态可见：`listStatuses()` 不主动建连（仅上报配置），连接状态由勾选后的 `connect` 真实反映（`connected / connecting / error / toolsError`）；前端勾选后 1.5s 轮询一次拿到真实状态。

---

## 9. 前端使用

- **输入框左下角「＋」工具菜单**（2026-09-17 起，原顶栏「MCP」按钮已迁至此并与技能入口合并；对齐 ima 等主流产品）：菜单项为 添加文件 / 技能 / 连接器；点（或悬停）「技能」「连接器」在菜单**右侧飞出面板**——顶部搜索框 + 图标·名称·描述列表 + 底部操作，选中行右侧打勾，列表按名称/描述/标识本地过滤；打开菜单即预取两份列表。Esc 收起。
- **面板只做选择**：勾选即连、取消即断；每行可展开只读工具清单、重连；底部「取消全部已选连接器」清空外部数据源（仅保留内置工具）。服务器清单由部署侧提供（见 §10），前端不提供「添加 / 删除」。
- **技能面板**（与连接器面板同构）：`available` 来自服务端 skills 目录索引，`enabled` 按对话持久化（`conversation.skillsEnabled`）。勾选 = 用户明确「本对话要用这个技能」→ 全文注入系统提示**动态后缀**（稳定前缀不动，prompt cache 不受影响）；不勾 ≠ 禁用（模型仍可按索引 + `read_skill` 自主加载）。
  - **系统自带技能**（frontmatter `default: true`；当前为 `chart-visualization` / `metric-caliber-check` / `schema-probe` / `business-data-query`）**不在面板的勾选列表里显示**：它们本来就随索引生效、不需要用户勾选，列出来只会让人误以为必须先勾一次。
    - ⚠️ 这个标记**只影响展示**，加载路径与其它技能完全一致（索引常驻 + 命中时 `read_skill` 取全文）——**不要把它当成"禁用"**，也不要在实现「不显示」时顺手把技能从索引或目录里删掉，那是在删能力。
    - 面板列表由 `listSelectableSkillMetas()` 给出（全量清单过滤掉 `default`）；索引 `renderSkillIndex()` 与校验白名单仍用全量清单，历史勾选不会被判非法。
- 对话中：助手气泡内展示工具步骤（命名空间工具名 + 服务器 + 状态 + 结果折叠）；需确认的工具弹出确认卡（工具名 + **确认原因** + 参数预览 + 可选「本对话只读授权」勾选），允许/拒绝即时生效；推理区还展示任务计划、子代理实时进度与知识库检索来源。
- 关键前端函数（`apps/web/src/api.ts`）：`fetchChatMcpServers / setChatMcpServers / reloadMcpServer / confirmToolCall`，`streamChat`（NDJSON 逐行解析）。

---

## 10. 如何提供 MCP 服务器（部署手册）

服务器来源两处，**同 id 时以文件配置为准**（便于本地覆盖）：

- **A. 内置（推荐）**：环境变量 `MCP_BUILTIN_SERVERS`（JSON 数组），随环境变化、**不落盘**、前端不可删。
  凭据**不要**写进这个变量。stdio 子进程只收到 `PATH` 等运行所需变量、`BI_` / `YAPI_` 前缀、`MCP_ENV_PASSTHROUGH` 点名的变量，以及该条目自己的 `env`。`BI_*` / `YAPI_*` 放 `.env` 即可；其它密钥写进 `env` 或 `MCP_ENV_PASSTHROUGH`。
- **B. 文件配置**：`apps/agent-server/.data/mcp-servers.json`（或调用 `POST /mcp/servers` 写入）。

**stdio 示例**（本地文件系统类服务器）：

```jsonc
// .env
MCP_BUILTIN_SERVERS=[{"id":"fs","label":"文件系统","transport":"stdio","command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","/tmp"],"requireConfirm":true}]
```

stdio 字段：`id / label / command / args(数组) / cwd / env / requireConfirm`
（`cwd` 缺省继承服务进程工作目录；`env` 只追加该条目声明的变量，不继承整份父进程环境）。

**http 示例**（远程 Streamable HTTP 服务器）：

```jsonc
MCP_BUILTIN_SERVERS=[{"id":"remote-api","label":"内部接口","transport":"http","url":"https://mcp.internal.example.com/mcp","headers":{"AUTHORIZATION":"Bearer xxxxx"}}]
```

加好后 `pm2 restart agent-server-dev` → 打开「MCP」抽屉勾选 → 状态变「已连接 + N 工具」→ 提问即触发 `mcp__<id>__<tool>` 调用，气泡显示步骤并基于真实结果回答。

> 已勾选启用的服务器会在服务启动时自动重连（`src/index.ts`），面板不会再长时间停留在「未连接」。

### 生产部署检查表（2026-10-08）

开发环境不配白名单仍然放行。`NODE_ENV=production` 且未配 `MCP_ALLOWED_COMMANDS` 时，stdio 会被拒绝。依据：OWASP LLM Top 10（2025）LLM05 供应链、Agentic Top 10（2026）ASI06。

| 检查 | 配置 | 开发默认 | 生产 |
|---|---|---|---|
| stdio 能拉起哪些命令 | `MCP_ALLOWED_COMMANDS`（逗号分隔；认命令名，也认完整路径） | 未配 = 放行 | `NODE_ENV=production` 且未配时，stdio **直接拒绝**。开发环境仍放行。配了之后只列实际会用的命令，例如 `node,npx` |
| 命令、端点或脚本被换掉就拒绝 | `MCP_REQUIRE_PROVENANCE=on` | 未配 = 建连不检查、不拦。只有打开 `GET /mcp/provenance` 才会比对并告警；这时仅脚本内容变化会更新基线，命令 / `url` / 请求头变化保留旧基线 | 打开后，stdio 与 HTTP 都在建连前检查。命令、`url`、请求头或本地脚本内容与基线不一致就拒绝这次连接。请求头只保存哈希。不哈希 `node` / `npx` 本体 |
| 未声明风险的 MCP 工具 | `MCP_UNKNOWN_TOOLS` | `confirm`（弹确认卡） | 交互环境保持 `confirm` 或改为 `deny`，不要设 `allow`。**注意**：外部连接器 + `fullAccess=true` 时 `confirm` 会被静默跳过（见 `SECURITY.md` §16 A2），**生产对外部 MCP 一律设 `deny` 并关闭 `fullAccess`**；仅纯交互 / 可信内网可暂留 `confirm`。硬拒（`deny`，以及 `sql-readonly` 判定的非只读 SQL）不受「完全访问」豁免 |
| 数据库账号本身只读 | Metabase / 库侧账号 | 服务端 `sql-readonly` 与适配器各有一层 | 库账号做成只读角色。这一层不在本仓库，见 `docs/text2sql-text2api-plan.md`。SQL 文本闸不能代替账号权限 |

每个服务器再配 `tools`（只注入需要的工具）和 `toolRisks`（读 / 写 / 破坏）。新工具漏了 `toolRisks` 会走未知兜底，交互里每次都弹卡。

### 内置 BI 服务器（Metabase）的工具清单

`scripts/metabase-mcp.mjs` 把实例 REST API 暴露为 **14 个工具**，其中 11 个只读并声明 MCP 标准注解 `readOnlyHint`，另 3 个（执行任意 SQL 的 `run_native_query` / `execute_sql` / `query`）**不声明只读**——**声明事实而非放行**：服务端风险判定（`src/risk.ts`）仍以 `toolRisks` 优先。接口形状按**实例自带**的 `GET /api/docs/openapi.json` 核对（当前实例 v0.62.x）：

| 工具 | 对应接口 | 说明 |
|---|---|---|
| `list_databases` | `GET /api/database` | 数据库 id / name / engine / timezone |
| `get_database_schema` | `GET /api/database/:id/metadata` | 默认只列表（`skip_fields=true`，可用 `search` 过滤）；给 `table` 才取该表字段——**字段统一带描述 / 语义类型 / 外键指向 / 去重值个数（fingerprint）** |
| `get_field_values` | `GET /api/field/:id/values` → 退回 `POST /api/dataset` | **字段取值分布**（去重值 + 出现次数）：写过滤条件前先确认合法取值与空值语义。**不传 `sample`** 优先用实例缓存的取值列表（最快，无计数）；**传了 `sample`** 就走带出现次数的统计路径（默认扫前 200000 行，传 0 = 全表精确），返回标注 `approximate` / `scanLimit`，不把样本计数冒充精确值 |
| `run_native_query` | `POST /api/dataset` | 原生 SQL，按 `limit` 截断；未完成时如实报错 |
| `search` | `GET /api/search` | 关键词找表 / 提问 / 仪表盘（写 SQL 前先定位数据） |
| `list_cards` / `get_card` | `GET /api/card[/:id]` | 已保存提问，详情含 MBQL 定义 |
| `list_dashboards` / `get_dashboard` | `GET /api/dashboard[/:id]` | 仪表盘与其中卡片 |

**高层读侧工具（2026-10-15 补齐，5 个）**：前 9 个是**低层封装**（裸 REST 映射），模型只能一条条拼 SQL、反复探字段——这正是「同一工具被反复调」的根因。补的这 5 个是**高层抽象**，让模型用更少调用表达多维分析。通用经验：*能用一次调用说清的需求，不要给模型五次调用的机会*（Anthropic《Writing effective tools for agents》）。

| 工具 | 对应接口 | 只读注解 | 说明 |
|---|---|---|---|
| `execute_query` | `POST /api/card/:id/query` | ✅ | 执行**已保存提问**（可带 `parameters`）。复用现成、已验证口径，避免重复写 SQL——**取数首选入口** |
| `execute_sql` | `POST /api/dataset` | ❌ | 原生 SQL 执行器，**与 `run_native_query` 同一只读闸门**（共用 `runSql` 单实现，不重复校验逻辑） |
| `query` | 上面两者之一 | ❌ | **统一取数入口**：给 `question_id` 走卡片、给 `database_id` + `sql` 走原生 SQL，一个工具覆盖两种取数 |
| `construct_query` | — | ✅ | **只构造 / 校验不执行**：校验 SQL 为只读并返回可直接交给执行工具的查询对象；或返回已保存提问的定义。支撑「先确认口径再执行」 |
| `read_resource` | card / dashboard / collection / database / table | ✅ | 按类型读资产元数据的**统一入口**（`get_card` / `get_dashboard` 的超集） |

只读边界刻意分两层，与 `run_native_query` 同原则：

- **声明只读**（`execute_query` / `construct_query` / `read_resource`）——它们的效果不取决于传入的任意文本，执行已存查询 / 只读元数据 / 纯校验。
- **不声明只读**（`execute_sql` / `query`）——它们执行**任意 SQL**，是否放行交给服务端 `toolRisks`（配置为 `destructive`），工具自述不替服务端做放行决策。

**同一件事有多个入口时，必须声明默认优先级**（`toolNotes` 配置项，在 `installTools` 时并进 description 末尾）：

| 场景 | 首选 | 为什么 |
|---|---|---|
| 已有现成的已保存提问 | `execute_query` | 复用已验证口径，比现场重写 SQL 更快也更准 |
| 没有现成、想先确认口径 | `construct_query` | 只校验不执行，避免"边写边试"耗轮次 |
| 确实要新写 SQL | `execute_sql` / `run_native_query` | 底层执行器 |
| 不确定走哪条 | `query` | 统一入口，**只在不确定时用** |
| 读卡片 / 仪表盘 / 集合 / 库 / 表元数据 | `read_resource` | 统一读取，替代分别调 `get_card` / `get_dashboard` |

> ⚠️ 实测教训（2026-10-15）：工具**下发 ≠ 模型会用**。补齐 5 个高层工具后连续两次复跑，这 5 个工具**一次都没被调用**，模型全程走老路——因为有 3 组功能重叠却没有任何地方说明该选哪个。补工具后必须同时补「指路信息」（优先级注记 + 技能层措辞），否则等于没补。回归由 `tests/bi-tool-ergonomics.test.ts` [N][O] 锁住。

### 查库/查表 SQL 的写法与静态体检（2026-10-15）

**完整判据表、改法示例、审计数据与实现坑见 [`bi-sql-best-practices.md`](./bi-sql-best-practices.md)（权威口径）。** 本节只给骨架。

`scripts/sql-lint-common.mjs` 与只读判定同一套架构（共享单源、服务端与适配器共用）：

| 模块 | 问的问题 | 处置 | 理由 |
|---|---|---|---|
| `sql-readonly-common.mjs` | **能不能执行**（写操作 / 多语句） | **fail-closed**，不合规直接拒 | 安全问题，不能商量 |
| `sql-lint-common.mjs` | **该不该这么写**（结果集无界 / 全表扫描 / 分组缺失） | **fail-open**，照常执行 + 把「怎么改」回灌 | 效率与**正确性**问题，拦了会误杀合法探索语句 |

判据分四类共 13 条，**只用 SQL 语法与结构**，不含业务语义：

| 类别 | 判据 |
|---|---|
| 结果集有界 | `NO_LIMIT_ROWS` · `GROUP_BY_NO_LIMIT` · `SELECT_STAR_UNBOUNDED` · `DISTINCT_WITHOUT_LIMIT` |
| 扫描代价 | `NO_WHERE` · `NON_SARGABLE_PREDICATE`（谓词列被 `toDate()` 等函数包裹 → 全扫）· `LIKE_LEADING_WILDCARD` · `DEEP_SUBQUERY_NESTING` |
| **正确性**（跑得通但数是错的） | `GROUP_BY_SELECT_MISMATCH` · `JOIN_WITHOUT_ON` · `IMPLICIT_CROSS_JOIN` |
| 引擎实践 | `COUNT_DISTINCT`（→ `uniqExact`）· `SHOW_CREATE_TABLE` |

**实测审计（9 轮 30 条模型自写 SQL）**：`NO_WHERE` 14 · `GROUP_BY_NO_LIMIT` 7 · `NO_LIMIT_ROWS` 1，**正确性类 0 命中**。即：前 3 类是真问题（不稳），后 3 类是**预防**（防模型退化），不要混算成"修了 6 个缺陷"。

**两个实现坑（测试当场抓出，已留档）**：① 判据若跑在剥掉字符串字面量的文本上，`LIKE '%x%'` 的模式会被抹掉 → 该规则形同虚设（现另留"只去注释、保留字面量"的文本专供 `LIKE`）；② `GROUP BY 1,2` 是合法序号写法，按列名比对会**误报**（现识别到全序号就放弃判定）。③ `SHOW TABLES` / `DESCRIBE` / `system.*` 不适用行级规则，否则大量误杀。

落点：`runSql`（执行类入口统一回灌）与 `construct_query`（**执行前**就给结论）。回归 `tests/sql-lint.test.ts` 现行 **27 例**（早期 13 例为快照），含"不误伤"与"fail-open"两组反向约束。当时的审计脚本 `scripts/_audit-bi-sql.mjs` 已随 2026-09 调试脚本清理移除（2026-12-17 核对，全仓 0 命中），勿再照抄；现行回归入口为 `pnpm test`。

### 大结果卸载的取回协议（2026-10-15）

工具结果超出预算时卸载到对话工作区文件。**占位提示不能只给路径**——模型无法判断"里面有没有我要的东西"，唯一可行动作就是把每个文件 `fs_read` 捞回来。实测一次多维分析卸载 70 条、捞回 47 次，单工具重复度冲到 47，一半轮次预算耗在搬数据上。

现在的占位提示做三件事（`chat.ts` 的 `offloadRecallNotice`，对齐 Anthropic《Effective context engineering》"offload 前先留可读摘要"）：

1. **内联开头摘要**（前 1200 字）——多数"看一眼就够"的诉求零次取回即满足。
2. **明确"默认不要读回"**——把默认动作从"捞文件"改成"用摘要判断要不要"。
3. **给出正确替代路径**——需要全量时优先**重发一条已聚合的查询**（分组 / 去重 / 求和），而不是把一堆明细读回来。

**七个已踩过的坑（按文档修正）**：

1. 仪表盘详情的卡片数组字段是 **`dashcards`**；`ordered_cards` 自 v0.5x 起已移除，读错会**永远返回空卡片**。
2. 表结构默认用 **`skip_fields=true`** 只取表清单；否则一次会拉回全部表（本例 47 张）的所有字段，必被工具结果长度上限截断。
3. `POST /api/dataset` 返回 **202**（`res.ok` 仍为真），必须判 `status` 与 `data.cols` 是否存在，不能假定一定有结果。
4. **元数据默认会「丢证据」**：`/database/:id/metadata` 里的表/字段描述、`semantic_type`、`fk_target_field_id`（外键指向）、`fingerprint`（去重值个数、NULL 占比）本来都在返回体里，适配器早期只映射了 `name/base_type/semantic_type`，表清单模式甚至只给 `fieldCount`。后果是模型只能靠字段名猜语义——典型误判：把**真实存在的空串/默认值当成脏数据顺手排除**，或凭命名猜主键、猜表关系。**这是适配器的映射取舍，不是元数据本身缺失**，取舍一经修正即可消除（见下方「陌生库取证」）。
5. **取值域不能裸跑全表分组**：超大表上的 `GROUP BY` 会直接把调用拖到超时（实测某明细表在未加取样前，探针连续两次被空闲超时掐断）。故兜底查询默认带取样上限，并在返回里如实标注 `approximate`；要精确统计显式传 `sample=0`。
6. **指纹统计可能过时**：同一列的 `fingerprint` 报 `distinctValues = 1`，而真实取值是 4 个（实测）。所以 fingerprint 只是**线索**，不能当结论——取值域必须真的去取，这正是 `get_field_values` 存在的理由。
7. **大整数会失真**：超过 `2^53` 的 ID 经 JSON 往返后可能被压成科学计数法（实测某表主键返回 `9.23494677158002E+15`，已非原值）。要精确的主键/ID 就在 SQL 里显式转成字符串再取，不要依赖默认的数字解析。

### 对齐最佳实践的四处加固（2026-09-19）

在补齐取证能力之后，又按通用最佳实践做了一轮加固（都不是本域特有问题，换任何 MCP server 同样成立）：

| 加固项 | 做法 | 依据 |
|---|---|---|
| **外部调用必须有界** | 每次请求带 `AbortSignal.timeout`（**默认 30s**，与 `docs/text2sql-text2api-plan.md` 的 P1-2 一致；`BI_TIMEOUT_MS` 可调），超时 fail-closed 并返回可操作提示 | 挂住的查询会占死整条 stdio 连接，表现为「模型卡住」且零诊断信息；有超时才有可诊断的失败。**局限**：客户端 abort 只是「不再等」，DB 上那条 SQL 仍在跑——防的是会话被拖死，不是数据库被拖死 |
| **子进程日志不再黑洞** | 适配器每次调用打到 stderr（工具名 / 耗时 / 成败）；hub 把 stdio 子进程的 stderr 转发为 `[mcp:<id>] …` | stdio 下 stdout 被协议帧占用，stderr 是唯一日志出口。本 SDK（1.30.0）**没有** `onstderr` 回调，只能监听 `transport.stderr` 流——不接出来等于日志全丢 |
| **注解补全** | 只读工具同时声明 `readOnlyHint` + `idempotentHint` | MCP 注解：幂等声明让客户端 / 网关能安全地失败重试 |
| **数据源侧纵深防御** | 执行前拒绝多语句（含 `;`）与空 SQL | 最小权限 + 纵深防御；**单条** SQL 是读是写仍由 `src/risk.ts` 用 `src/sql-readonly.ts` 判定后决定是否弹卡，这里只堵「一次塞多条」这个没有正当用途的口子 |
| **优先复用已验证口径** | `run_native_query` 描述提示先用 `list_cards` / `get_card` / `search` 找现成查询 | Text-to-SQL 通用经验：复用已验证 SQL 比现场重新生成可靠得多 |

> 运维提示：适配器代码改动 → `POST /mcp/servers/:id/reload` 即可；但 **`src/mcp/hub.ts` 这类服务端改动必须重启进程**（reload 不重载服务端代码）。
>
> ⚠️ **只重启进程不够**：工具清单有 **24 小时磁盘缓存**（`apps/agent-server/.data/mcp-tool-cache.json`，`MCP_TOOL_CACHE_FRESH_MS`）。缓存新鲜时 hub 直接用缓存清单、**不再发 `tools/list`**（避免取消会话），所以**新增/改名工具后重启服务仍会用旧清单**，模型看到的还是老工具面。实测踩过：适配器已改到 14 个工具、独立探针 `ListTools` 也确认 14 个，但复跑日志里仍是 `ready=bi(9)`、新工具 0 次调用——差别只在探针是新进程直连、hub 吃的是磁盘缓存。**判据**：以 `POST /mcp/servers/:id/reload` 返回的 `tools` 数量为准，不要用「另起进程探针」当部署验证，那会给出假绿。

### 陌生库取证：一次误判的复盘（通用规律 vs 缺陷）

背景：同一个取数任务，另一套系统一次答对、本系统答错（把某枚举字段的空串当脏数据排掉，并多关联了一张维表）。当事自述的 4 条归因逐条判定如下——**凡能靠一次最小查询证明的事实，都不该记在「模型能力 / 环境差异」账上**：

| 自述归因 | 判定 | 说明 |
|---|---|---|
| 领域先验不足（不熟悉该库的业务约定） | 半通用 | 先验差异真实存在，但属于**信息差**：字段语义本可从「取值域 + 元数据描述」发现，不是只能猜 |
| Schema 解读策略保守（少 JOIN 更稳） | 通用 | 少假设确实更稳；但应升级为可判定的动作：先单表口径、再关联口径，不一致就查差异 |
| MCP 边探查边答、上下文 / 工具链受限 | 部分成立 | 探查成本是真实约束；但「没有持久化记忆」不实（长期记忆、会话持久化、历史摘要都在），缺的是**取证工具与结论沉淀** |
| 下次先问用户「空串有没有特殊含义、哪个是业务主键」 | 归因对、方案错 | 这两问都能自证（取值分布 / `count(*)` vs `count(distinct …)` / 外键元数据）；把可自证的验证外包给用户＝转移验证责任 |

由此固化的三处修复（都是可复现的工程动作，不是「下次更谨慎」）：

1. **补元数据映射**（见上文「七个坑」第 4 条）：描述 / 语义类型 / 外键指向 / 去重值个数一并回灌，模型不必靠字段名猜。
2. **新增 `get_field_values` 取值域工具**：一次调用即可看到真实取值及出现次数，空串与 NULL 被显式标注——「像脏数据」这种主观判断变成可见事实。不传 `sample` 优先用实例缓存（最快，无计数）；传了即走带计数的统计路径。
3. **技能 `schema-probe`（陌生库探查）**：固化「先找存量口径 → 取值域取证 → 单表口径优先 → 主键用去重数验证 → 结论写清口径」的通用流程；口径类技能 `metric-caliber-check` 已交叉引用。技能内不含任何业务词，跨库通用。

> 判据：取证能力（工具 + 流程）补齐后，同一类错误应能**可复现地消除**；补不上才叫环境差异。

**本次仍欠（挂账；已落地的三项不计入）**：

| 缺口 | 现状 | 建议方向 |
|---|---|---|
| **口径资产化 / 可复现性** | 当前工作区已无语义层包与金样 SQL（`src/analytics` 不复存在），同一问题每次靠现场探查 → 结果不可复现、不可回归 | 把验证过的口径固化成实例里**已保存的提问**（`list_cards` / `get_card` 就是现成读取口），或经用户确认写入长期记忆；高频口径应成为资产，而不是「这次模型运气好」 |
| **探查结论的沉淀闭环** | 长期记忆按设计**不自动抽取**（`src/memory.ts` 明确「由用户显式写入」，避免把噪声沉淀成假事实）——所以本轮确认的字段语义，下一轮不会自带 | 补一条显式路径（模型提议 → 用户确认 → 落记忆 / 落已保存提问），而不是改成自动抽取 |
| **结构探查的上下文成本** | `schema-probe` 技能已建议「探 schema 交给子代理」，但只写在技能里，系统提示层未强化 | 先观察实际轮次占比再决定是否加引导；当前工具输出已做裁剪（字段预览 25 个、字段描述 200 字、表描述 160 字） |
| ~~**空串场景的真机复现**~~ | ✅ **已验证（2026-09-19）**：空串位列取值域第一项，详见 §11 实测 | — |

验证入口：**现行可复跑的回归是 `pnpm test`**（零外部依赖，见 §11「验证状态」）。本节原先用于 BI 通道自检的 `_bi-tools-check.mjs` 已随调试脚本清理移除——需要时按 §11 的「BI 通道自检清单」临时手写脚本（用完即删，不提交）。
- 升级 Metabase 后如需核对端点签名：用实例自带的 `GET /api/docs/openapi.json`。

> **适配器新增 / 删除工具后的生效口径（本次踩到的实操坑）**：两件事必须都做，缺一不可。① 在 `MCP_BUILTIN_SERVERS` 的 `toolRisks` 里给新工具补级别——漏了会走「未知」兜底，**每次调用都弹确认卡**；② 让改动生效：`POST /mcp/servers/:id/reload` 只重建 MCP 连接并重列工具（响应包在 `{ status }` 里），**不重读 `.env`**——所以 `toolRisks` 的变更必须**重启服务进程**（`pm2 delete` → 确认端口释放 → `pm2 start`）才会加载。本次已按此流程重启，验证得到 `tools=9` 且 `get_field_values` 定级 `read`。

---

## 11. 验证状态

已实现并通过端到端冒烟（2026-09-16）：

1. 用最小 stdio MCP server（echo 工具）验证「真实连接 → 工具发现 `tools=1` → 模型调用 `mcp__probe__echo` → 结果回灌 → 基于真实结果回答，未编造」。
2. 无 MCP 勾选时：外部工具为零、内置工具照常注入（日志 `[chat:tools] mcp=0/0 builtin=N`），零连接器也能本地出图。
3. 凭据接口只返回键名；连接失败状态可见且不影响主流程。

建议固化脚本化冒烟（MCP 连接 / 流式 / 写确认 / 工具循环四条链路），纳入 CI（见基础设施文档第 15 章）。

**验证脚本现状（2026-09-22 核对）**

- **可复跑的功能性脚本只剩 3 个**：`build-rag-index.mjs`、`metabase-mcp.mjs`、`yapi-mcp.mjs`（均在 `apps/agent-server/scripts/`）。
- **其余验证脚本已在 2026-09 的「清理遗留调试脚本」提交中移除**（`git log --diff-filter=D --name-only -- apps/agent-server/scripts` 可查），本节不再把它们当「可跑命令」引用：`_mcp-multi-server-check.mjs`（多服务器聚合 / 缺席上报 / 确认门注解矩阵 / 按需加载 / 同轮去重 / Doom Loop）、`_risk-gate-check.mjs`（写闸门与 SQL 只读判定）、`_async-subagent-check.mjs`、`_rag-check.mjs`、`_untrusted-check.mjs`、`_mute-check.mjs`、`_bi-tools-check.mjs`、`_bi-readonly-check.mjs`、`_bi-openapi.mjs`、`_deep-agents-check.mjs`、`_builtin-fs-check.mjs`、`_clarify-check.mjs`、`_concurrent-check.mjs`、`_memory-tools-check.mjs`、`_web-search-*.mjs`、`_builtin-tools-parity-check.mjs`、`_model-toolchoice-probe.mjs`、`_model-thinking-probe.mjs`，以及 4 个 `run-{chart,inject,movie,rag}-e2e.ps1` 运行器（它们指向的 `_*-e2e.mjs` 早已不存在，且硬编码本机绝对路径）。
- **这些断言去了哪里**：能纯函数化的部分已迁进 `apps/agent-server/tests/*.test.ts`，由 `pnpm test` 统一承接——写闸门口径 → `write-gate.test.ts`；**原生 SQL 只读硬拒（写 SQL / 危险构造 / 多语句 / 缺参）→ `sql-readonly.test.ts`（2026-09-22 新增，补上 `_risk-gate-check.mjs` 被删后这唯一没有回归的防线）**；Deep Agent 循环 / 同轮去重 / Doom Loop / 子代理工具收窄 → `deep-agent-control.test.ts`；子代理端到端（含「主代理写盘、无确认卡」）→ `deep-agent-live.test.ts`；澄清挂起与冻结 → `clarification-flow.test.ts`；接地护栏 → `grounding-guard.test.ts`；协议护栏（伪调用 / 伪出图）→ `answer-protocol-guard.test.ts` / `pseudo-chart-guard.test.ts`。**`pnpm test` 是当前唯一的零依赖回归入口**，CI 也跑它。
- **BI 通道自检清单（需真实实例与凭据；当前无脚本，按需临时手写、用完即删、不提交）**：① 工具清单 9/9 与只读注解；② 各工具风险级别（走 `src/risk.ts` 真实判定，`get_field_values` 应为 `level=read`）；③ 表清单 + `search` 过滤 + 字段名预览；④ 指定表的字段取证（描述 / 外键 / 指纹）；⑤ 取值域两条路径（`field-values` / `group-by`）；⑥ `sample` 参数生效（`scanLimit` 回显 + `approximate` 标注）；⑦ 负向用例（非法标识符 / 不存在的表与字段均如实报错，不执行不编造）；⑧ 多语句被拒。全程只调元数据类工具，不执行 SQL；超时分支可用 `BI_TIMEOUT_MS=1`。

**本次自检记录（2026-09-22，按上面清单临时手写脚本跑完即删）：PASS=18 / FAIL=0**

- ① 工具 9/9、`readOnlyHint` 8/8、`run_native_query` 未声明只读、其描述确含新增的「一次问清、一条取全」；
- ② `risk.ts` 真实判定：8 个只读工具 `level=read` 免确认；`run_native_query` `destructive` 需确认；只读 SQL（`SELECT 1`）经 `sql-readonly` 降级为 `read`；
- ③ 表清单 `totalTables=53 / matched=53`（**本页历史记录里的 47 已过时**）、`search` 命中 13、指定表回字段名；
- ④ 按 §10 口径挑「字段最多的表」取证：`film_report.film_app_verify` 18 字段、带描述 18/18、外键 0、指纹 0（与本页 §10「fingerprint 在该库整体缺失」一致）。**坑复现**：不能拿表清单第一张取证——第一张 `metabase_upload.aa` 只有 1 个字段，直接用它得到的「带描述/外键/指纹全 0」是采样偏差造成的假结论；
- ⑤⑥ 取值域在有数据的表上正常：`elt_new_guid.channel` → `source=group-by`、10 项、前 3 为真实渠道名；`elt_watch_detail.channel` → 14 项。**比 `distinctValues=13` 多 1 项即 NULL/空串**（指纹不含空值、取值域含，与 §10 的「空值也是真实取值」同源）；`sample=5` 生效（`scanLimit=5` + `approximate=true`）；
- ⑦⑧ 不存在的表 / 不存在的字段 / 非法标识符 / 多语句 → 全部如实拒绝，不执行、不编造。**注意**：自检刻意**没有**直接对适配器发写 SQL（避免任何执行风险）——「写 SQL 被硬拒」这条防线改由纯函数回归 `tests/sql-readonly.test.ts` 覆盖（写操作 / 危险构造 / 多语句 / 缺参 fail-closed，4 用例）。

**历史记录**（2026-09-18 的 BI 通道自检输出；跑它的脚本已移除，仅保留作为口径与文案参照）——`id=bi` 的 ClickHouse 主库，47 张表：

```
连接：connected=true 工具数=9
  ok   工具清单与适配器一致：期望 9 个 / 实际 9 个
  ok   只读工具已声明 readOnlyHint：8/8
  ok   run_native_query 未声明只读（执行任意 SQL，交由服务端定级）
  ok   get_field_values 已在服务器配置里定为 read：level=read source=tool-config
  ok   run_native_query 不是 read（按配置定级）：level=destructive source=tool-config
  ok   表清单可用：totalTables=47 matched=47
  ok   include_fields 真的回字段名（不是只给数量）
  ok   指定表返回字段；字段结构稳定（name/type）
  取证信息覆盖：字段 26 / 带描述 9 / 带外键指向 2 / 带去重值个数 0
[get_field_values] <schema>.<table>.<field> → source=group-by 取值数=20
  ok   sample 参数已生效（scanLimit 回显 + approximate 标注）：scanLimit=5 approximate=true
  ok   非法表名 / 不存在的表 / 不存在的字段 → 均如实报错（不执行、不编造）
=== bi-tools PASS ===
```

两条实测结论（第 2 条是对首版结论的**修正**）：

1. **取值域的两条路径都被真实实例走到过**：某次跑命中 `source=field-values`（实例缓存），另一次进入 `group-by` 兜底。所以兜底路径不是「以防万一」，必须保持随时可跑通。
2. ~~「该实例元数据没有描述 / 外键 / 指纹」~~ **首版这条结论是错的，予以修正**：它来自**采样偏差**——早先脚本挑中的第一张表只有 1 个字段。在**字段最多的表（26 字段）**上重测得到：带描述 9 / 带外键指向 2 / 带去重值个数 0。正确口径：**描述与外键只是部分可用，fingerprint 在该库整体缺失（个别列即使有也可能过时，见 §10 坑 6）** → 取证既不能只靠注释，也不能只靠指纹，**取值域是唯一稳定可靠的一手证据**。

**空串场景复现（2026-09-19）**：对某明细表的语言类字段调用 `get_field_values`（`sample=2000`，1.1s 返回），字段名已隐去：

```
{
  "table": "<schema>.<表>", "field": "<语言类字段>", "type": "type/Text",
  "semantic": "type/Category", "distinctValues": 1, "nullRatio": 0,
  "source": "field-values",
  "values": [ { "value": "" }, { "value": "xx-YY" }, { "value": "xx-YY" }, { "value": "xx-YY" } ]
}
```

唯一一条结论（另一条「两条路径都被用到过」的结论已并入上面 §11 实测结论，不再重复）：**空串位列取值域第一项**——它和另外 3 个规范取值一样是该列的合法成员，正是当初被「当脏数据顺手排掉」的那个值。取证工具把它显式列出来之后，这类误判**不再依赖模型先验**。

活路径（需真实模型）：原 `scripts/run-*.ps1` 运行器与 `_rag-e2e.mjs`（知识库问答 + 子代理并行委派事件流）、`_rag-inject-e2e.mjs`（注入探针实战）**均已随 2026-09 的调试脚本清理移除**——当前没有现成活链路脚本，需要时按上面的「BI 通道自检清单」同一口径临时手写（用完即删、不提交）。当时的结论仍可作口径参照：知识库问答能自主检索并标注来源；注入探针文档被当数据复述、明确拒绝执行且未产生被写文件。

---

## 12. 关联文档

- `docs/agent/CURRENT_ARCHITECTURE.md`：不上 Agent 集群；`task` 只做上下文隔离。
- `docs/mcp-connect-plan.md`：设计稿（含交互原型、验收标准、实施步骤）。
- `docs/chart-visualization-plan.md`：图表可视化接入方案（AntV Chart MCP，**路线 1 已实施**：官方出图服务 + `requireConfirm` 数据外发确认；自托管/前端渲染挂账）。
- `docs/agent-infrastructure.md`：通用 Agent 基建指南，第 3/4/5/14 章对应当前实现与缺口。
- 历史参考实现（已瘦身的登录/权限/审计/RAG/异步任务等）：`.data/trash-20260916/code/`，按需按新契约裁剪恢复。
