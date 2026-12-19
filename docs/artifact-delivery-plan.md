# 产物交付与文件生成方案（Excel / CSV / PDF 等）

> 版本：v1（2026-09-22）
> 定位：解决「让 agent 生成 excel / pdf 等文件」的**交付断链**；给出「内置工具 vs 技能（Skill）」的形态判定准则与分档落地清单。
> 相关：`apps/agent-server/src/builtins.ts`、`fs-store.ts`、`app.ts`、`chat.ts`、`conversations.ts`、`packages/shared/src/index.ts`、`apps/web/src/pages/ChatPage.vue`、`apps/agent-server/skills/`、`docs/deep-agents-plan.md` §5 D5（代码执行沙箱）、`docs/chart-visualization-plan.md`（图表已落地的同族问题）。

**当前状态**

| 项 | 内容 | 状态 |
|---|---|---|
| 1 | 问题定性与断链核查（§1 / §2） | ✅ 已完成 |
| 2 | 形态判定准则（内置 / MCP / Skill / 定时任务） | ✅ 已完成（§4） |
| 3 | P0 产物交付闭环（导出工具 + 下载端点 + `file` 事件 + 下载卡片） | ✅ 已落地（`export_data`：xlsx/csv/json/md） |
| 4 | P1 工具面补齐（`fs_delete` / 上传入工作区 / 定时任务工具化） | ✅ 已完成（2026-09-24，§15 / §16 / §17） |
| 5 | P2 `run_script`（受控代码执行）/ `image_gen` | ✅ 已落地并纳入统一交付物护栏（见 §11.8 / `docs/DELIVERABLE_GUARDRAILS.md`） |
| 6 | v2 格式扩展（PDF / Word / HTML / TXT，§10） | ✅ 已落地（2026-09-23，见 §10.7） |
| 7 | v2.1 报告式导出交付断链修复（零表格报告 + fs_write 下载卡片，§11） | ✅ 已落地（2026-09-24，见 §11.4） |
| 8 | 交互式轮次耗尽「补位收尾」（全程审计产物，§12） | ✅ 已落地（2026-09-24，见 §12.3） |
| 9 | 跨轮重复调用观察提示（软提示不硬拦，§12.4） | ✅ 已落地（2026-09-24） |
| 10 | 逐轮 trace 可观测（`rounds-<runId>.jsonl`，§12.7） | ✅ 已落地（2026-09-24） |
| 11 | 手写 HTML 零外链软护栏（`externalRefHint`，§11.6） | ✅ 已落地（2026-09-24） |
| 12 | `run_command` 命令执行治理（编码 / 截断 / 干净环境 / 非交互 / 运行环境告知，§13） | ✅ 已落地（2026-09-24，2026-11-25 补运行环境告知，§13.6） |
| 13 | MCP 配置热重载缓存失效键 `mtime + size`（§14） | ✅ 已落地（2026-09-24） |
| 14 | 禁止工具侧确定性编造（导出物不注入默认标题 / 缺字段如实报错，§11.5） | ✅ 已落地（2026-09-28，见 §11.5） |
| 15 | HTML 报告零外链观感增强（REPORT_CSS 设计系统 / Hero / KPI 卡 / 卡片化 / 打印友好，§11.7） | ✅ 已落地（2026-09-28，见 §11.7） |

> 说明：第 4 项 **2026-09-24 全部落地**（`fs_delete` §15、上传附件进工作区 §16、定时任务工具化 §17）。
> 复核口径（以 `builtins.ts` 的 `BUILTIN_RISK` 登记表为准）：
> 内置工具现行 **30** 条登记 / 30 个定义 —— 文件 `fs_read` `fs_ls` `fs_glob` `fs_grep` `fs_write` `fs_edit` `fs_delete` `read_skill`；出图 `render_chart` `image_gen`；澄清/记忆 `request_clarification` `recall_memory` `save_memory` `record_watched_movies`；检索 `search_tools` `search_knowledge` `knowledge_sources` `web_search` `fetch_url`；输出/规划 `export_data` `write_todos`；委派/定时 `task` `list_schedules` `manage_schedule`；执行 `run_command` `run_tool_code` `run_script`；业务数据 `count_list_by_time` `salesiq_chat_brief` `search_dingtalk_doc`。
> 其中 **28 个**在 `execBuiltin` 里分发，`task` 与 `search_tools` 由 `chat.ts` 主循环直接处理（旧 24/22、27/25 口径已作废，见根 `README.md` §4）。

---

## 0. 一句话结论

服务端**能写文本文件，但没有任何产物出口**：工作区只支持 UTF-8 文本、没有二进制写、没有下载端点、前端只有纯文本预览。所以「生成 excel」这类需求必然退化为「写一个 `.csv` + 一句『可直接用 Excel 打开』」——**用户实际拿不到文件**。

落地结论：

1. **数据类产物（csv / xlsx / json / md）走内置工具**：新增一个通用导出工具（`export_data`），模型只给行数据，格式由服务端确定性生成（`exceljs` 仓库已装）；
2. **格式规范类知识走 Skill**：多 sheet 拆分、表头、列宽、数字/日期格式、单元格格式策略写进技能说明，按需加载，**不为每种文件格式各建一个工具**；
3. **交付通道必须补齐**：下载端点 + `file` 事件 + 前端下载卡片，三段缺一不可（对齐 CodeBuddy 里「文件即产物」的对等物）；
4. **通用 shell / 代码执行暂不给**（§6）：产物需求可枚举，而无沙箱的任意代码执行在服务端不成立。

---

## 1. 复现与断链

实测输入（web 端 `/chat`）：

```
user: 123
      上面那句话生成excel
```

模型行为（推理面板原文）：意识到「工作区只有文本工具、没有 Excel 生成工具」，于是写出 `123.csv` 并回复「已生成：123.csv，可直接用 Excel 打开」。

实际交付：**0**。CSV 落在服务端沙箱 `.data/fs/<conversationId>/` 内，前端只能点开看纯文本预览，无法下载；`.xlsx` 二进制根本无法生成。

结论：这不是模型不听话，而是工具面缺了「生成」与「交付」两段。

---

## 2. 现状核查（代码级）

| 能力 | 落点 | 判定 |
|---|---|---|
| 工作区写 | `fs-store.ts:33` `fsWrite()` → `writeFileSync(content, "utf-8")`；`fs-store.ts:12` `MAX_FILE_BYTES` 默认 256KB | ❌ **仅文本**，无二进制路径 |
| 工作区读 | `fs_read` / `fs_edit` / `fs_ls` / `fs_glob` / `fs_grep`（文本语义） | ✅ |
| 工作区 HTTP 读侧 | `app.ts:1292` `GET .../files`（列表）、`app.ts:1298` `GET .../files/content`（文本预览，支持行分页） | ❌ 只有预览，**无下载** |
| 下载出口 | 全仓 `Content-Disposition` 仅两处：`app.ts:1250`（导出对话 JSON）、`app.ts:1262`（导出对话 MD） | ❌ 工作区文件无出口 |
| 前端工作区 UI | `apps/web/src/api.ts:597` `fetchWorkspaceFiles` / `:604` `readWorkspaceFile`；`ChatPage.vue:4914-4923` 点击 = 预览，`:4925` 用 `<pre>` 展示 | ❌ 无下载按钮 |
| 事件契约 | `packages/shared/src/index.ts:88-151` `ChatEventBody`：有 `chart`，无 `file`/附件类事件 | ❌ 无产物事件 |
| 落库快照 | `conversations.ts:17-41` `StoredMessage`：有 `charts`、`thinking`、`todos`，无 `files` | ❌ 产物无法持久化（刷新即消失） |
| 上传附件 | `uploads.ts:149-166` `getUploadFile()` 注释明确「仅供本轮解析为文本注入上下文用」，带 TTL，**不进工作区** | ❌ 「上传 → 加工 → 导出」闭环不成立 |
| 相关依赖 | `package.json:18-22`：`exceljs` / `unpdf` / `mammoth` **已装** | 🟡 仅用于入库解析（`rag/parsers.ts:120-141` `parseXlsx`），生成侧未使用 |
| 代码执行 | 全仓无 shell / 脚本执行工具 | ❌ 无（见 §6） |
| 图表产物 | 内置 `render_chart` + 前端 AntV 本地渲染 + `chart` 事件 + `StoredMessage.charts` | ✅ **可复用的正确范式**（本方案的 `file` 事件与卡片直接对齐它） |

---

## 3. 对齐 CodeBuddy / Cursor 的工具面差距

| 能力 | CodeBuddy | 本项目现状 |
|---|---|---|
| 读 / 写 / 改 / 列 / 搜文件 | `read_file` / `write_to_file` / `replace_in_file` / `list_dir` / `search_file` / `search_content` | `fs_read` / `fs_write` / `fs_edit` / `fs_ls` / `fs_glob` / `fs_grep`（齐） |
| 删文件 | `delete_file` | **缺** |
| 终端 / 脚本执行 | `execute_command` | **缺**（§6 论证暂不给） |
| 代码校验 | `read_lints` | **缺**（仅在 agent 需改业务项目代码时才有价值） |
| 生图 | `image_gen` | `image_gen`（已落地；配置 `IMAGE_GEN_*` 后启用，见 §11.8） |
| 联网检索 | `web_search` / `web_fetch` | `web_search` / `fetch_url`（齐，未配服务时不注入） |
| 任务规划 | `todo_write` | `write_todos`（齐） |
| 子代理 | `task`（含 team 模式） | `task`（并行批 + 独立取消，齐；无 team） |
| 技能 | `use_skill` | `read_skill` + 技能索引（齐） |
| 长期记忆 | `update_memory` | `save_memory` / `recall_memory`（齐） |
| 结构化反问 | `ask_followup_question` | `request_clarification`（齐，带一次性票据 + 超时 fail-closed） |
| 定时任务 | `automation_update`（模型可自建） | 仅 HTTP `/chat/schedules`（前端建，**模型不能自建**） |
| 知识库 | `RAG_search` | `search_knowledge` / `knowledge_sources`（齐） |
| **产物交付** | 文件即产物（写进 IDE 工作区，用户直接可见可打开） | **缺**：无导出工具 / 无下载端点 / 无文件卡片 ← **本次问题根因** |

> 注：CodeBuddy 的「产物交付」靠的是**它跑在用户本机 IDE 里**——写文件就是交付。对话式产品的等价物只有显式下载卡片，不能靠"文件确实存在"。

---

## 4. 形态判定准则（内置 / MCP / Skill / 定时任务）

| 特征 | 归属 | 理由 |
|---|---|---|
| 本机确定性计算 / 文件 / 渲染，无凭据、无外部副作用 | **内置工具** | 进程内可审计；`scope: workspace` 可免确认（见 `builtins.ts:29-56` 风险登记表）；弱模型也能稳定命中 |
| 需要第三方系统凭据 / 协议 / 网络 | **MCP 连接器** | 隔离外部面，勾选即注入，凭据脱敏（见 `docs/mcp-guide.md`） |
| 只有「怎么做」的流程与格式约定 | **Skill** | 按需 `read_skill` 加载，不占常驻 schema token |
| 长时 / 无人值守 / 周期执行 | **定时任务** | 复用对话任务底座 + 结果回投（见 `app.ts` 的 `startScheduleLoop`） |
| 产物交付（下载） | **内置工具 + HTTP 端点 + 前端卡片** | 三段一体，任何一段缺失都等于没交付 |

**两条反模式（本项目明确避免）**

1. **为每种文件格式各建一个工具**（`export_xlsx` / `export_pdf` / `export_docx`…）：工具数量与 schema token 线性上涨（`chat.ts:180-183` 的按需加载阈值会提前触发），且弱模型在多选一里更容易选错。
2. **把格式知识写进工具描述**：工具描述是常驻 schema，逐轮计费；格式约定又需要频繁迭代，两者节奏不匹配。

**业界证据**

| 参考对象 | 形态 | 启示 |
|---|---|---|
| CodeBuddy / Cursor | 通用文件工具（读/写/改/列/搜）+ **终端执行**；Excel / PDF 靠脚本（openpyxl / reportlab 等），**不为格式建工具** | 它们是「一个通用执行口 + 用户本机可信环境」；我们的差异是**没有可信执行环境** |
| Anthropic 官方 Agent Skills | 把 xlsx / docx / pptx / pdf 做成**文档技能（Skill）**（含格式规范、校验脚本），配一个代码执行能力——而不是 20 个生成工具 | 格式知识属于技能层；工具层只提供原子能力 |
| 本项目既有范式 | `render_chart`（原子工具）+ `chart` 事件 + 前端 `ChartCard` + `StoredMessage.charts` | **产物类的正确范式已存在**，`file` 直接照搬即可 |

**本项目的最优形态**（受「无沙箱」约束）：

> 用一个**确定性导出工具**（数据 → 文件，模型零排版自由度）替代「代码执行 + 文档技能」组合；
> 格式规范（多 sheet、表头、列宽、数字格式）交给**技能**承载，不进工具 schema。

---

## 5. 方案

### P0 — 产物交付闭环（修复本次问题，推荐全做）

| # | 改动 | 文件 | 要点 |
|---|---|---|---|
| 1 | 工作区支持二进制写 | `fs-store.ts` | 新增 `fsWriteBinary()`：扩展名白名单（xlsx / pdf / zip…）+ 独立体积上限（默认 20MB，文本路径与 256KB 上限不变）；沿用 `safePath` 的越界拦截 |
| 2 | 内置工具 `export_data` | `builtins.ts` | 入参 `{ filename, format: csv\|xlsx\|json\|md, rows?, sheets?, columns? }`；用 `exceljs` 产出**真实 xlsx**（多 sheet、表头、列宽、数字/日期类型保留）；返回 `{ path, bytes, downloadUrl }`；登记 `BUILTIN_RISK`（`write` / `workspace`，与 `fs_write` 同待遇） |
| 3 | 产物事件 | `packages/shared/src/index.ts` | `ChatEventBody` 新增 `file` 变体：`{ type: "file"; path; name; bytes; mime; url }`（形状对齐 `chart`） |
| 4 | 落库 | `conversations.ts` + `chat.ts` | `StoredMessage` 增 `files?: StoredFile[]`；chat 循环下发 `file` 事件并写快照（否则刷新即消失，与 `charts` 同理）；`app.ts` 的 `persistTaskOutcome`（断线回投）同步带上 |
| 5 | 下载端点 | `app.ts` | `GET /chat/conversations/:id/files/download?path=`：归属校验（他人对话 404）+ `safePath` 白名单 + 正确 MIME + `Content-Disposition` |
| 6 | 前端下载卡片 | `ChatPage.vue` + `api.ts` | 气泡内文件卡（名称 / 大小 / 下载按钮，样式对齐 `ChartCard`）；资源面板文件行补下载按钮（现在只有预览） |
| 7 | 引导与技能 | `system-prompt.ts`（或既有引导块）+ `skills/office-export/SKILL.md` | 明确「需要交付文件时用 `export_data`；**禁止用 `fs_write` 写文本冒充 Excel**」；技能承载多 sheet 拆分规则、表头与列宽约定、数字/百分比/日期格式、超长表处理 |

- 依赖：**零新增**（`exceljs` 已在 `package.json`）。
- 回归面：`fs_write` 预览、对话导出 JSON/MD、`render_chart` 均不受影响。

### P1 — 工具面补齐

| # | 项 | 说明 |
|---|---|---|
| 8 | `fs_delete` | 工作区删文件；与 `fs_write` 同待遇（`write`/`workspace` 免确认 + `allowed` 审计），补齐 CodeBuddy 的 `delete_file` |
| 9 | 上传附件落进工作区 | 消除 `FILE_TTL_MS` 断层，形成「上传 → 加工 → 导出」闭环；需统一附件 TTL 与工作区生命周期 |
| 10 | 定时任务工具化 | 让模型自己建/改任务（现在只有前端 HTTP 能做）；属跨会话副作用，**必须走确认卡闸门** |
| 11 | `read_lints` 类校验工具 | 仅当 agent 要改业务项目代码时才具备价值（配合 `CODEBASE_ROOT`） |

### P2 — 暂缓（需专门评估）

| # | 项 | 结论 |
|---|---|---|
| 12 | `run_script` / 通用 `execute_command` | **暂不给**，论证见 §6 |
| 13 | `image_gen` | 已内置并落地：配置驱动的 OpenAI 兼容 `/images/generations`（如智谱 cogview），配 `IMAGE_GEN_*` 启用；MCP 仍是可选替代路径 |

---

## 6. 为什么暂不给 `execute_command`（对齐差异的显式取舍）

| 维度 | CodeBuddy（本机 IDE） | 本项目（服务端） |
|---|---|---|
| 执行环境 | 用户自己的机器，用户可见、可中断、可审 | 服务端进程，与全部用户会话、`.data`、`.env` 凭据同机 |
| 风险边界 | 越权影响 = 用户自己的事 | 任意代码执行 = 任意文件 / 网络 / 凭据访问，**无沙箱** |
| 模型能力 | 强模型 + 用户随时纠偏 | 弱模型随机退化（空转、参数猜错），脚本失败率与资源消耗不可控 |
| 需求覆盖 | 通用 | **产物需求可枚举**：csv / xlsx / json / md（P0）、pdf / zip（P1） |

结论：用「专用确定性生成器」覆盖 95% 场景，性价比与安全性均优于开一个通用执行口。

**若将来确需**，前置条件（缺一不可）：

1. 容器化隔离（独立进程/容器、非宿主直跑）；
2. 网络默认关闭（或域名白名单）；
3. 工作区只读挂载 + 独立可写临时目录；
4. 超时 / 内存 / 输出体积硬上限；
5. 解释器与依赖白名单（不引入 `npm install` 之类）；
6. 全量审计（命令、退出码、耗时、产物路径）。

---

## 7. Excel / PDF 等产物的最终形态建议

| 产物 | 形态 | 工具 / 载体 | 理由 |
|---|---|---|---|
| CSV | **内置工具** | `export_data`（`format: "csv"`） | 纯文本序列化，零依赖、零自由度 |
| XLSX | **内置工具**（+ Skill 承载格式约定） | `export_data`（`exceljs`）+ `skills/office-export` | 「数据 → 表格文件」是确定性转换，模型不该自己拼字节；格式策略（多 sheet / 列宽 / 数字格式）属技能层 |
| JSON / MD | 内置工具（同一工具） | `export_data` | 同属数据序列化，不额外建工具 |
| PDF | ~~P1：内置渲染工具~~ → **v2 内置扩展** | `export_data`（`format: "pdf"`），选型与实现见 §10 | 原定「待选型后并入同一工具族」，现选型完成（pdfmake + CJK 字体内嵌） |
| DOCX | ~~暂不做~~ → **v2 内置扩展** | `export_data`（`format: "docx"`），见 §10 | 用户明确要求补齐 Office 双件套（Word/PDF），推翻 v1「暂不做」决策 |
| 图表 | 已落地 | 内置 `render_chart` | 前端本地渲染，零外链 |
| 图片生成 | 已落地（内置） | `image_gen`（OpenAI 兼容生图服务） | 配 `IMAGE_GEN_*` 启用（如智谱 cogview）；远程服务不可用时如实报错，不静默跳过 |

**一句话**：Excel / CSV / JSON / MD 用「**1 个内置导出工具 + 1 个格式规范技能**」，PDF 待渲染引擎选型后并入同一工具族；**不出现「一格式一工具」**。

---

## 8. 验收标准

1. 输入「123 / 上面那句话生成excel」→ 气泡内出现 `123.xlsx` 下载卡片；下载文件为**真实 xlsx**（可被 Excel/WPS 打开，内容为 `123`）。
2. 多人/多对话隔离：他人对话的文件下载端点返回 404；路径含 `..` / 绝对路径一律拒绝。
3. 刷新页面后文件卡仍在（落库生效）；断线回投路径（`persistTaskOutcome`）同样带上文件卡。
4. 回归：`fs_write` 文本预览、对话导出 JSON/MD、`render_chart` 图表渲染无变化。
5. 零新增依赖；工具名、描述、事件字段全为协议级英文，**不含任何业务词**。

---

## 9. 挂账

- 上传附件不进工作区（P1 #9）。
- 定时任务仅前端可建（P1 #10）。
- 工作区为单机单用户假设（并发写与配额未做）。
- ~~PDF 渲染引擎选型（体积 vs 排版能力）未定~~ → 已在 §10 v2 定案。

---

## 10. v2 格式扩展：PDF / Word / HTML / TXT（2026-09-23 评审稿）

> 触发：用户在 `/chat` 实测「123 / 上述导出pdf」→ 模型只能如实回答「不支持 PDF」。
> 结论先行：**基础设施早已预埋好（`.pdf`/`.docx` 早在二进制白名单与 MIME 表里），缺的只是「生成器」一段代码与两个依赖**。

### 10.1 为什么导不了 PDF（代码级根因）

| 环节 | 落点 | 现状 |
|---|---|---|
| 格式白名单 | `builtins.ts` `EXPORT_FORMATS = new Set(["xlsx","csv","json","md"])` | ❌ pdf/docx 不在集合，`resolveExportTarget` 直接报「不支持的导出格式」 |
| 工具 schema | `builtins.ts` `export_data` spec 的 `format` 描述 | ❌ 只声明 `csv \| xlsx \| json \| md`，模型无从得知可请求 PDF |
| 生成器 | `builtins.ts` `execExportData` 分支：xlsx → `buildXlsx`；其余 → 文本序列化 | ❌ 无 PDF/DOCX 生成函数 |
| 二进制落盘 | `fs-store.ts` `BINARY_EXTS`（含 `.xlsx .xls .pdf .docx .zip`） | ✅ **已预埋** |
| MIME | `fs-store.ts` `MIME_BY_EXT`（`.pdf`/`.docx` 齐全） | ✅ **已预埋** |
| 下载卡片 / 下载端点 | artifact 事件 + `GET .../files/download`（`mimeOf` 通用） | ✅ 通用，新格式零前端改动 |
| 依赖 | `package.json`：`exceljs`（生成 xlsx）/ `unpdf`+`mammoth`（解析侧） | ❌ 缺 PDF 生成库与 DOCX 生成库 |
| 顺手的小坑 | 文件名 `x.xls` → 扩展名推断 `xls` → 报「不支持」 | 🟡 应友好映射为 `xlsx`（白名单里 `.xls` 本就指向同一产物） |

### 10.2 目标格式矩阵（对齐 ChatGPT Code Interpreter / CodeBuddy 文件产物口径）

| 格式 | 优先级 | 生成方式 | 新增依赖 | 说明 |
|---|---|---|---|---|
| xlsx | ✅ 已有 | `exceljs`（多 sheet/冻结表头/列宽） | — | 不动 |
| csv / json / md | ✅ 已有 | 文本序列化 | — | 不动 |
| **docx（Word）** | P0 本批 | `docx` npm 包（声明式：标题+表格+样式） | `docx`（纯 JS，零原生依赖） | 中文无需内嵌字体（Word 按名称取系统字体）；P0 最高性价比 |
| **pdf** | P0 本批 | `pdfmake`（声明式表格布局，字体经 vfs 注入） | `pdfmake` + NotoSansSC TTF 字体资产 | **唯一硬点：PDF 必须内嵌 CJK 字体**，否则中文全变空白；详见 10.3 |
| **html** | P0 本批 | 自包含单文件（内联 CSS 的样式表格），走 `fsWrite` 文本路径 | **零依赖** | 双重价值：①本身可预览/二次加工；②浏览器打开 Ctrl+P 即存 PDF——是 PDF 的**零成本兜底通道**（v1 §7 的兜底方案正式落地） |
| **txt** | P0 本批 | 等宽对齐纯文本（CJK 记 2 计算列宽），走 `fsWrite` | 零依赖 | 补齐 Code Interpreter 基线格式 |
| **pptx（PowerPoint）** | ✅ 已落地（2026-11-24，见风险设计文档 §8.4） | `pptxgenjs`（标题页 + 每表一页幻灯表格） | `pptxgenjs`（纯 JS，零原生依赖） | 已纳入 `EXPORT_FORMATS`；表格数据 → 每表一页幻灯，中文走系统字体无需内嵌；密集表格建议仍用 xlsx |
| **png（图表图片）** | 未做，列入后续批次（见 §10.7） | 前端 ChartCard 增加「存 PNG」按钮：G2 canvas `toDataURL` 白底合成后下载 | **零依赖、零服务端改动** | 图表本就前端本地渲染（v1 §7 判定维持），服务端重复渲染无意义 |

**不新增第二个工具**：全部并入 `export_data`（v1 §4 准则「不为每种格式各建一个工具」不变）。工具名/描述/schema 全协议级英文，不含业务词（红线）。

### 10.3 PDF 引擎选型（v1 挂账项定案）

| 方案 | 结论 | 理由 |
|---|---|---|
| **pdfmake（选定）** | ✅ | 声明式 content 定义（table/文本/分页），API 与 `docx` 包同风格；字体经 vfs 注入；纯 JS 无原生编译 |
| pdfkit | 备选 | 命令式坐标排版，表格需自写循环；与 docx 的声明式风格不统一 |
| puppeteer / 无头浏览器 | ❌ | Chromium 体积数百 MB、启动秒级，服务端不可接受（v1 §7 已否，维持） |
| pdf-lib | ❌ | 过低层（逐字符定位），表格排版全部自写，得不偿失 |

**CJK 字体内嵌（PDF 唯一硬点）**：
- 资产：`apps/agent-server/assets/fonts/NotoSansSC-Regular.ttf`（思源黑体子集，体积预计 2~8MB；完整版 ~10MB 过大，做子集裁剪）。
- 构建：pdfmake 的 `vfs_fonts.js` 由脚本从 TTF 生成，不进 npm。
- 兜底：字体资产缺失时 `format:"pdf"` 如实报错并提示改用 `docx`/`html`，**绝不输出中文空白/乱码的 PDF**（诚实失败优于坏产物）。
- `.gitignore`/LFS 取舍：字体入库（一次性资产），若嫌大改走部署时下载脚本，评审时定。

### 10.4 服务端实现落点（全部在 `apps/agent-server`）

1. **`builtins.ts`**
   - `EXPORT_FORMATS` 本批扩为 `xlsx / csv / json / md / docx / pdf / html / txt`；后于 2026-11-24 追加 `pptx`（现共 9 种，见 §10.7 注）；
   - `export_data` 工具描述与 `format` schema 同步（「生成 pdf / word 文档」话术进触发条件）；错误提示同步支持集合；
   - `resolveExportTarget`：扩展名 `xls` → 归一为 `xlsx`（小坑修复）；
   - 新增 `buildDocx(sheets)` / `buildPdf(sheets, title)` / `buildHtml(...)` / `buildTxt(...)`，全部**动态 `import`**（对齐 `buildXlsx` 现有模式：真用到才付加载成本）。
2. **多表（sheets）策略**：xlsx = 多工作表（现状）；docx / pdf = 按序「小标题 + 表格」分节（同一循环，几乎零额外成本）；html / txt = 沿用「多表仅限 xlsx/docx/pdf」拒绝路径（提示语同步）。
3. **行数上限分级**（PDF 页数会爆炸，不能沿用 5 万行一刀切）：`xlsx` 5 万（现状）/ `docx` 2 万 / `pdf` 2000 / `html` 5 万 / `txt` 5 万；超限报错并给分流建议（如「数据量较大请改用 xlsx」）。
4. **`fs-store.ts`**：零改动（白名单/MIME 已备好；html/txt 走既有文本路径）。
5. **`app.ts` / 前端 `api.ts` / `ChatPage.vue`**：零改动（下载卡片与端点按 mime/文件名通用渲染）。
6. **依赖**：`pnpm add docx pdfmake`（都在 `apps/agent-server`）；字体资产一处新增。

### 10.5 验收标准（v2）

1. 「导出pdf / 导出word」→ 气泡出现 `.pdf` / `.docx` 下载卡片；文件可被 Adobe/WPS/Word 打开，**中文正常显示**（PDF 字体内嵌验证）。
2. 多表导出：`sheets` 给 pdf/docx → 分节呈现；给 html/txt → 明确报错拒绝。
3. 超行数上限 → 明确报错 + 分流建议，不产出残缺文档。
4. 字体资产缺失时 PDF 如实报错引导替代格式（兜底路径）。
5. 回归：xlsx/csv/json/md 四种既有格式产物逐字节语义不变；`fs_write` 文本、对话导出、`render_chart` 无变化。
6. 工具 schema / 描述 / 错误提示零业务词（红线审计）。

### 10.6 评审待定项（需要用户拍板）

1. **字体方案**：NotoSansSC 子集直接入库（简单）vs 部署脚本按需下载（仓库瘦）——推荐前者（一次性 ~5MB）。
2. **pdf 2000 行上限**是否合适（可放宽到 5000，代价是百页文档）。
3. `txt` 是否要（Code Interpreter 有；本项目场景偏少，砍掉也行）。

---

## 10.7 落地记录（2026-09-23）

`export_data` 已从 4 种格式扩到 **8 种**（`xlsx / csv / json / md / docx / pdf / html / txt`），全部走同一个工具、前端与下载端点**零改动**。（2026-12-17 补注：2026-11-24 又追加 `pptx`，现行共 **9** 种，见 `superpowers/specs/2026-11-23-risk-free-implementation-design.md` §8.4。）

**新增依赖与资产**

| 项 | 内容 |
|---|---|
| `docx@^9.7.1` | 生成 Word（纯 JS，中文由 Word 按字体名解析，**无需内嵌字体**） |
| `pdfmake@^0.3.11` | 生成 PDF（声明式表格布局） |
| `assets/fonts/NotoSansSC-Regular.otf` | PDF 中文字体（Noto Sans SC，**SIL OFL 1.1**，8.3MB，同目录带 `LICENSE-NotoSansSC.txt`） |

**实现要点**

1. `EXPORT_FORMATS` 8 种；新增 `MULTI_SHEET_FORMATS = {xlsx, docx, pdf}`（其余格式多表明确拒绝）、`TEXT_EXPORT_FORMATS = {csv, json, md, html, txt}`（走 `fsWrite` 文本路径，其余走 `fsWriteBinary`）。
2. 生成器：`buildDocx` / `buildPdf` / `buildHtml` / `buildTxt`，全部**动态 `import`**（真用到才付加载成本，对齐既有 `buildXlsx`）。
3. 分格式行数上限：`pdf` 2000 行、`docx` 2 万行（PDF 页数会随行数线性膨胀），其余沿用 5 万；超限报错并**引导改用 xlsx**。
4. `pdfmake 0.3` 是**新 API**（不再是 `new PdfPrinter(fonts)`）：`setFonts()` + `setLocalAccessPolicy()` + `setUrlAccessPolicy()` + `createPdf().getBuffer()`；实例为模块单例，**只初始化一次**。安全上按最小权限：本地访问只放行字体目录，外部 URL 一律拒绝。
5. 字体缺失时 `pdf` **如实报错并引导改用 docx/html**，绝不产出中文空白/乱码的坏 PDF（诚实失败优于坏产物）。
6. 别名归一：`.xls → xlsx`、`.htm → html`（修掉 10.1 的「小坑」）。
7. **`fs-store.ts` 实际需一处改动**（§10.4 原判「零改动」不准确）：`MIME_BY_EXT` 缺 `.html/.htm`，会回落 `application/octet-stream`，已补 `text/html; charset=utf-8`。

**验证**：`tests/export-formats.test.ts` 7/7（八格式落盘非空、pdf `%PDF-` / docx `PK` 魔数、html 表格与标题、多表策略、别名归一、不支持格式拒绝、pdf 行数上限）；全量 `pnpm test` **20 文件 / 126 测试全绿**。真实产物抽检：PDF 与 docx 的中文均可被 `unpdf` / `mammoth` 正确提取，PDF 因 **pdfkit 自动 subset** 仅约 48KB（源字体 8.3MB）。

**尚未做**：`png`（图表存图属前端 ChartCard 改动）。（2026-12-17 补注：`pptx` 已于 2026-11-24 落地并纳入 `EXPORT_FORMATS`，不再是缺口。）

---

## 11. v2.1 修复：报告式导出交付断链（2026-09-24）

> 触发：实测会话（「分组统计 + 表格 + 折线图 + 饼图 + 预测与建议，全部生成到 html 里」）——
> 模型取数、核实字段、画图（`render_chart` × 2）全部成功，最终交付却失败：用户既没看到下载卡片，
> 模型收束文本还停在「参数未正常传入导致写入失败，重新写入：」。
> 事后核查：HTML 文件**其实已写到工作区**（16KB），但用户拿不到——典型的「交付断链」复发。

### 11.1 断链核查（代码级，逐层）

| # | 环节 | 落点 | 现象 / 根因 |
|---|---|---|---|
| 1 | `export_data` 报告格式表格必填 | `builtins.ts` `export_data` → `exportMatrix` | 报告式格式（html/pdf/docx）即使给了 `sections`+`charts`，只要没给 `rows`/`sheets`，`rawSheets` 无条件兜底 `{rows: args.rows}` → 「缺少数据行」直接报错。模型想交付「叙述+图表、无明细表」的报告被拒——它口中的「参数未正常传入」即此 |
| 2 | `fs_write` 不下发 artifact | `builtins.ts` `case "fs_write"` | 返回只有 text；`artifact` 事件是 `export_data` 专属。模型被 #1 拒后退而用 `fs_write` 手写 HTML → 文件写进工作区、**前端没有任何下载入口**（下载卡片三段一体缺一段，v1 §4 结论复现） |
| 3 | 手写 HTML 带外链 CDN | 模型行为（fs_write 的 content） | `<script src="https://cdn.jsdelivr.net/.../echarts.min.js">`——违反本仓导出物「**自包含、零外链**」设计原则（`report.ts` 头注）：断网 / CDN 不可达时打开就是图表空白 |
| 4 | 首次 `fs_write` 非法路径 | `fs-store.ts` `safePath` | 模型第一次传了工作区外路径 → 「非法路径」报错。`safePath` 拦截正确；但工具描述未强调「只接受相对路径」，加剧了试错轮次 |
| 5 | （附带）预测 SQL 报错 | ClickHouse `ILLEGAL_AGGREGATION` | 聚合函数套聚合，属模型写错 SQL，与交付断链无关，不计入本修复 |

### 11.2 最佳实践对齐（修复原则）

1. **导出物自包含、零外链**：HTML 报告一律由服务端合成（`report.ts` 的 `buildHtmlReport`/`buildHtml`：内联 `REPORT_CSS` 设计系统 + 图表烘焙成内联 SVG），绝不接受模型手写引用 CDN 的网页。视觉层（Hero 头、可选 KPI 概要卡、内容/图表/表格卡片化、`@media print` 打印友好）全部用**系统字体栈 + 内联 CSS 变量**实现，零 CDN / web font，断网可开、Ctrl+P 干净存 PDF（§11.7）。
2. **交付走 `export_data` 单一通道**：下载卡片 = `artifact` 事件 + 下载端点 + 前端卡片，三段一体；`fs_write` 是工作区**草稿**语义（对齐 §5 P0 #7 的引导原则）。
3. **报告与数据分离**：报告式格式（html/pdf/docx）的载体是「叙述 + 图表 + 表格（可选）」；数据格式（xlsx/csv/json/md/txt）的载体是表格（必填）。「缺表格就报错」只应约束后者——v2 只实现了「报告格式可带 sections/charts」，漏了「可**只**带 sections/charts」。
4. **诚实失败**：表格 / 叙述 / 图表三种内容全空时明确报错，不产出空文件。
5. **禁止工具侧确定性编造**：导出物里任何文案都必须来自用户的真实输入或工具真实返回；工具层绝不注入用户未提供的默认值（如默认 HTML 大标题「数据分析报告」），缺字段就如实报错而非补占位文案。把「反编造」从模型侧（接地护栏）延伸到工具侧（服务端合成），堵住确定性编造这个比模型偶发编造更隐蔽的口子。

### 11.3 修复设计（三条，全部服务端，前端零改动）

| # | 改动 | 落点 | 要点 |
|---|---|---|---|
| A | 报告格式允许零表格 | `builtins.ts` `export_data` | 新增 `REPORT_EXPORT_FORMATS = {html, pdf, docx}`：无 `rows`/`sheets` 时跳过建表（`built=[]`），只渲染 `sections`+`charts`；数据格式维持必填并提前明确报错；三者全空报「缺少内容」；总结文案适配零表格形态（原 `${built[0]!.matrix...}` 在空表时会崩） |
| B | `fs_write` 写 `.html` 下发下载卡片 | `builtins.ts` `case "fs_write"` | 命中 `.html/.htm` 扩展名（协议级判定，无业务词）时返回 `artifact`——前端既有 `isHtmlArtifact` 自动带「预览 + 下载」双按钮；其余扩展名维持草稿语义不下发卡片 |
| C | 工具描述引导 | `builtins.ts` `export_data` / `fs_write` spec | `export_data`：「报告式格式可只给 sections+charts」「导出物必须自包含，禁止用 fs_write 手写带外链 CDN 的网页代替本工具」；`fs_write`：「草稿通道，不出下载卡片（.html 除外）；交付用户的文件用 export_data；只接受工作区内相对路径」 |

### 11.4 验收标准（v2.1）

1. `export_data` html 仅 `sections`+`charts`（无 rows）→ 成功产出含 `<figure>`/内联 `<svg>` 的自包含 HTML（无 `<script` 外链），下载卡片出现。
2. html/pdf/docx 零表格可用；xlsx/csv/json/md/txt 无 rows 仍明确报「缺少数据行」。
3. 三者全空（无 rows/sections/charts）→ 明确报「缺少内容」，不产出空文件。
4. `fs_write` 写 `.html` → 对话出现下载卡片（可预览/下载）；写 `.md`/`.txt` → 无卡片（草稿语义不变）。
5. 回归：`tests/export-formats.test.ts` 既有 7 组用例全绿 + 新增零表格 / 全空拒绝 / fs_write 卡片用例；xlsx 等既有格式产物语义不变。
6. 无 `title` 的 html/pdf/docx 不输出 `<h1>`、`<title>` 留空（不编造「数据分析报告」等默认标题）。
7. 零外链观感增强（`REPORT_CSS` 设计系统，§11.7）：html 报告渲染出 `hero`（有真实 title 时）/ `kpis`（仅显式传入时）/ `card` / 内联 `<svg>`；外链 `https://` 仅 SVG 命名空间（数 = 2），确认零外链；`@media print` 去阴影保色，Ctrl+P 可干净存 PDF。

### 11.5 禁止工具侧确定性编造（2026-09-28 落地）

> 体检发现（2026-09-28）：`report.ts` 的 `buildHtmlReport` 旧实现 `title || "数据分析报告"` 会在用户未提供标题时，往 HTML 注入 `<title>数据分析报告</title>` 与 `<h1>数据分析报告</h1>`。
> 用户只要「把 123 生成 HTML」，文件却凭空多出一个报告大标题——这是**工具侧确定性编造**（每次必注入），比模型偶发编造更糟，直接违反本仓「内容必须来自真实输入、禁止编造」的一贯口径。

**修复（`report.ts` `buildHtmlReport`）**：
- 无 `title` 时不再输出 `<h1>`（`<title>` 亦随之留空），绝不塞用户没给过的文案；只保留用户真实提供的内容。
- 顺带修正语言判定：旧逻辑只用（可能为空）的 `title` 猜 `lang`，会把中文正文误判为 `en`；改为从「标题 + 正文」一起判断。

**配套契约透明化（`builtins.ts` `export_data`，见 §11.3 表 C）**：描述首句新增「调用必带内容：rows/sheets/sections/charts 至少提供一项；光给 filename 或只给 title 都不行」；`title` 字段补「title 仅作标题文字，不能替代正文」。

**回归锁死**：`tests/export-formats.test.ts` 新增 [C2]（无标题不出现 `<h1>`/「数据分析报告」）、[C3]（只给 filename+title 必须如实报错含「至少提供一项」）。

**验收（本仓反编造口径延伸）**：导出物的每一段文案都可追溯到用户真实输入或工具真实返回；工具层不补默认值、不注入占位标题。

### 11.7 零外链观感增强（2026-09-28 落地）

> 对齐审视（2026-09-28）：`report.ts` 的 HTML 产物视觉仍是朴素内联样式——能用但观感单薄，且「网页式报告打印错位」是离线交付常见短板。目标是在**零外链、不编造**前提下补齐观感：对齐一线「千问风」报告（Hero + KPI 卡 + 卡片化）的同时，规避其外链 / 打印缺陷。

**设计系统（`report.ts` `REPORT_CSS`）**：
- `:root` CSS 变量配色（品牌蓝 #3370FF + 中性灰阶），系统字体栈（system-ui / PingFang SC / Microsoft YaHei…），**零 CDN / web font**。
- 视觉层：Hero 头（仅当真有 `title` 时渲染，绝不编造默认标题）；可选 **KPI 概要卡**（`kpis`，仅模型显式传入才渲染，工具不自动从表格推算——避免编造指标）；叙述 / 图表 / 表格统一**卡片化**（圆角 + 轻阴影）；`@media print` 去阴影保色（Ctrl+P 干净存 PDF）。

**契约（`builtins.ts` `export_data`）**：新增可选 `kpis` 参数（`[{ label, value, delta?, hint?, tone? }]`）；`buildHtml`（数据表路径）复用同款 `REPORT_CSS`，报告式与数据式视觉一致。

**家族一致性（pdf / docx）**：零外链 / 反编造原则同样覆盖 `export_data` 的 pdf、docx 路径——`buildPdf`/`buildDocx` 均以 `if (title)` 守卫，缺标题时**不注入默认大标题**（与 html 同口径，§11.5）；pdf 仅引本地字体资产 `assets/fonts/NotoSansSC-Regular.otf`、docx 由 Word 按字体名解析，二者成品均不含 `https://` 外链（[C8] 锁死）。

**回归锁死**：`tests/export-formats.test.ts` 新增 [C5]（KPI 卡渲染 + 零外链）、[C6]（无 KPI 不编造容器、有标题才渲染 hero）、[C7]（全局零外链护栏：覆盖 `buildHtml`/`buildHtmlReport` 双路径与有/无标题、KPI、单/多图表等多种形态，断言无 `<script>`/`cdn`/`https://`，且仅允许 SVG 命名空间这一处 `http://`）、[C8]（零外链 / 反编造扩展到 pdf/docx 全家族：合法文件签名 + 无 `https://`/`cdn` 外链 + 缺标题不注入默认大标题）。

**验收**：13512 字节示例报告含 `hero`/`kpis`/`card`/内联 `<svg>`/`table`；外链 `https://` 数 = 2（仅 SVG 命名空间）→ 实质零外链。

### 11.8 跨工具统一护栏（2026-09-28 落地）

`export_data` 全家族（html/pdf/docx/xlsx/csv/json/md/txt）的反编造 / 自包含零外链 / 观感治理闭环后，把五条硬原则抽成**可复用规范** `docs/DELIVERABLE_GUARDRAILS.md`，覆盖所有"产出可下载/可查看文件"的内置工具，避免每加一个工具重踩坑。

- **P2 工具对齐**：`run_script`（受控代码执行）与 `image_gen`（外部生图）现已真实落地，并核对符合统一护栏——
  - `image_gen`：把远端 `url` 本地化落盘（`fsWriteBinary`），交付物不含外部链接；优先 `b64_json` 内联字节，绝不把外部 URL 透传给用户。远端 `url` 先过 SSRF 闸门（`checkFetchTarget`）并以 `redirect:"error"` 拒绝跳转、加独立超时；落盘前按字节魔数识别真实格式（JPEG→`.jpg`/PNG→`.png`/WebP→`.webp`），识别不出即报错，不静默按 `.png` 交付。启用需配 `IMAGE_GEN_BASE_URL` / `IMAGE_GEN_API_KEY` / `IMAGE_GEN_MODEL`（模板见 `.env.example`）。
  - `run_script`：只透传原始执行输出（`runShell`），不包裹编造文案。
- **CI 级硬卡点**：新增 `tests/governance-guardrails.test.ts`（[G1]–[G4]），在套件内随 CI 运行——源码级钉死「`report.ts` 零外链字面量」「无默认标题兜底 `|| "数据分析报告"`/`|| "导出数据"`」「`externalRefHint` 与 `.html` 卡片逻辑存在」「`image_gen` 本地化 / `run_script` 透传」。行为级回归仍由 `export-formats.test.ts`（[C2]–[C8]）与 `html-self-contained.test.ts`（[A]–[D]）锁死。

> 说明：本计划 §5 / §6 的「P2 暂缓 / 暂不给」表述为早期规划口径；`run_script`/`image_gen` 后续按需求实现并已达统一护栏，故本表第 5 项状态更新为「已落地并纳入护栏」。

---

## 12. 全对话审计与「轮次耗尽补位收尾」修复（2026-09-24）

> 触发：对触发 §11 的同一会话做全程逐步审计（36 步 / 14 轮 / 16 分钟，模型 glm53fx，trace：`rounds=14` 正好打满 `MAX_TOOL_ROUNDS`），对照 best practice 逐项检查取数 → 出图 → 交付 → 收束全链路。

### 12.1 逐步对照（阶段 × 最佳实践）

| 阶段 | 步骤 | 做了什么 | 对照最佳实践 | 判定 |
|---|---|---|---|---|
| 取证 | 1-2 | `read_skill`（业务取数 / 陌生库探查） | 技能先行（口径三问 / 先找存量口径再写查询） | ✅ |
| 探查 | 3-13 | list_databases → search → schema ×3 → 取值域 ×4 → get_card ×2（存量口径） | schema-probe 流程完整：元数据 → 取值域 → 存量口径，未跳步、未瞎猜字段语义 | ✅ |
| 取数 | 14-16 | 3 条 SQL（14 报 ILLEGAL_AGGREGATION，15/16 成功） | SQL 写错后同轮自愈重写，未把原始异常抛给用户 | ✅ |
| 规划 | 17 | write_todos | 计划落盘，进度可追溯 | ✅ |
| 重复探查 | 18-26 | 重读 skill、list_databases / search / schema / 取值域——与 1-13 大面积重复 | **浪费约 3-4 轮预算**；诱因是早期大结果被上下文治理替换为句柄（「需要该数据请重新调用对应工具」），模型选择重新探查而非 fs_read 句柄 | ⚠️ 效率损耗（行为符合引导，但吃掉预算，是打满 14 轮的直接推手之一） |
| 取数 | 27-28 | 主表（7 天 × 4 语言）+ 8 月全月趋势（作预测依据） | 口径与用户要求逐项对齐，预测有数据依据 | ✅ |
| 出图 | 29-31 | write_todos + render_chart ×2（折线 / 饼图） | 图表走 render_chart 通道（对话内卡片），未在正文画图占位 | ✅ |
| 交付 | 32-33 | fs_write ×2（先非法路径被拒、后写出 16KB 带 CDN 的 HTML） | §11 的断链（A/B/C 已修：export_data 零表格报告 + fs_write .html 下发卡片 + 描述引导） | ❌ 已修 |
| 补数 | 35-36 | 重跑主表 SQL（第 3 次）+ 预测汇总 SQL 报错 | 36 的失败发生在预算边缘，未再重试 | ⚠️ |
| **收束** | — | 14 轮打满 `MAX_TOOL_ROUNDS`，从未出现综合轮；最终答案 = 各轮过程叙述拼接，**停在「重新写入：」的悬空半句**，且从未告知用户文件已落盘 | 无人值守有 `forceWrapUp`（最后一轮摘工具强制收尾，预防式）；**交互式没有**——预算耗尽把半截计划当答案返回 | ❌ 本节修复 |

### 12.2 修复：轮次预算耗尽的「补位收尾」（chat.ts）

| 项 | 内容 |
|---|---|
| 现状缺口 | `forceWrapUp` 只覆盖无人值守（预防式：`round === maxRounds - 1` 前摘工具 + WRAP_UP_HINT）；交互式预算耗尽 → 无综合轮 → `synthesisText \|\| text` 回落到过程叙述拼接 |
| 修复 | 新增 `wrapUpWith()` + 循环后补位：`!synthesisText && !failure && text.trim()` 时，把过程记录（尾部 `WRAP_UP_NARRATION_CHARS=6000` 字符）交回同模型做一次**无工具**调用，按 `WRAP_UP_HINT` 口径产出最终结论；调用失败 / 空文本回落累计叙述（现状行为，绝不因此拒答） |
| 与预防式的关系 | 预防式（`forceWrapUp`，无人值守）+ 补位式（本修复，交互式兜底）两层互补，共同保证「预算总有结论」；补位式不预占工具轮次，只多花一次调用，且仅在预算耗尽这种罕见路径上发生 |
| 红线自查 | 无业务词、无词形/语言判定；触发条件纯协议（轮次预算 + 无综合轮）；「已生成文件」的告知由模型基于自身工具历史叙述，服务端不写死文案 |

### 12.3 验收标准（§12）

1. mock 端到端（`tests/wrap-up-cap.test.ts`）：模型每轮调工具打满 3 轮上限 → 发生一次无工具补位收尾调用，最终 `text` 事件是收尾结论而非悬空半句。
2. 正常收敛路径（有综合轮）不触发补位调用；失败路径（`failure`）不触发；零证据兜底路径（`ungrounded`，已设 `synthesisText`）不重复触发。
3. 全量测试回归绿；`WRAP_UP_NARRATION_CHARS` 可配，收尾送入内容取尾部防上下文膨胀。

### 12.4 追加修复：跨轮重复调用的「观察提示」（对齐 Anthropic 观察→再决策）

§12.1 的「重复探查」阶段（18-26 步与 1-13 大面积重复、主表查询跑 3 遍）浪费约 3-4 轮预算。现有护栏只覆盖两类：同轮同参去重（每轮重置）+ Doom Loop 连续熔断（≥3 次连续同签名组）；**非连续的跨轮同参重复**没有任何提示。修复（`chat.ts`）：

- 记录每个签名首次**成功执行**的轮次（`executedSigRounds`；失败后的重试不算重复）；
- 同参调用跨轮再次执行时**照常放行**（保留「刷新数据」语义），仅在回灌给模型的工具结果末尾附一句服务端观察提示：「该调用与第 N 轮的调用参数完全相同，上次结果已在上下文或已卸载到工作区；如非确需刷新数据，请基于已有结果继续，不要重复探查。」
- 提示只进模型上下文，**不进事件流与接地证据**（它是服务端引导，不是工具数据），且附在不可信定界之外；覆盖批量（只读并发，BI 查询走此路）与顺序两条执行路径。

### 12.5 全链路对照 Anthropic《Effective context engineering for AI agents》（2025-09）

| Anthropic 实践 | 本仓落点 | 判定 |
|---|---|---|
| 工具结果清理（consumed results 是「低垂果实」） | `governToolResults` 每轮结束执行（预算 12k token / 保留最近 3 组 / env 白名单保护），先卸载到工作区（fs_read 指针）落盘失败才退化为占位符 | ✅ |
| Just-in-time context（句柄 + 即时加载） | 卸载指针「需要时用 fs_read 读取，或重新调用工具」+ tool search 按需加载（对齐 Claude Code `ENABLE_TOOL_SEARCH=auto` 口径） | ✅ |
| Compaction | 历史压缩（先 prune 后 LLM 摘要，保留任务目标/接口/规模/未解决问题） | ✅ |
| 结构化笔记（recitation） | `write_todos` 持久化计划、跨轮可见 | ✅ |
| Sub-agent 架构（干净上下文 + 只回摘要） | `task` 工具：独立上下文 + 最小工具集 + 只回摘要 | ✅ |
| 工具集精简（模糊决策点是最常见失败模式） | `MCP_MAX_TOOLS` 上限 + 按需检索加载 | ✅ |
| 截断保头尾（shell 报错常在尾部） | 确认卡参数摘要、历史修剪、附件截断均头尾保留 + 显式省略计数 | ✅ |
| 跨轮重复调用治理 | 原只有同轮去重 + 连续熔断；非连续同参重复无提示 → **§12.4 补观察提示** | ⚠️→✅ |
| 运行内可观测（逐轮 token / 上下文增长） | `rounds-<runId>.jsonl` 逐轮快照（runId 由 app.ts newRunId 透传，每轮落 round/mode/toolCalls/cleared/offloaded/groundingEvidence/spentTokens） | ✅（2026-09-24，§12.7） |

### 11.6 手写 HTML 的「零外链」软护栏（2026-09-24，闭合残留缺口）

> §11.2 原则 1 要求产物自包含，但该原则原本只在 `export_data` 路径由服务端合成保证（内联 SVG）。
> 模型走 `fs_write` 手写带 CDN 的 HTML 时，文件能下载、但离线打开只剩空壳——原则未被覆盖。

| 项 | 内容 |
|---|---|
| 检测 | `builtins.ts` `externalRefHint(content)`：正则匹配 `<script/link/img/iframe/embed/source>` 的 `src`/`href` 为绝对 `http(s)://` 或协议相对 `//` 的引用 |
| 回灌 | `fs_write` 写 `.html` 成功时，把提示拼进工具结果（含引用处数 + 前 3 个样例域名），引导改用 `export_data(format=html)` 或改成内联 `<style>/<svg>` |
| 口径 | **只提示不硬拦**——与「跨轮重复调用」（§12.4）同口径，对齐 Goldilocks（不过度硬编码 if-else；模型确有「内嵌第三方库做自检页」的合法场景） |
| 不误报 | 内联 `<style>` / 内联 `<svg>` / 相对路径 `assets/logo.png` 一律放行（测试 [C] 钉住） |
| 验证 | `tests/html-self-contained.test.ts`：[A] CDN 命中并含处数与样例、[B] `//cdn` 命中、[C] 自包含不误报、[D] fs_write .html 仍出下载卡片且提示回灌 |

### 12.6 疑问清单（已拍板，按最佳实践落地）

1. **重复探查的根因可观测性**：原 trace 只有 run 级汇总、无逐轮 span，根因无法实证。→ 已实现 `rounds-<runId>.jsonl` 逐轮落盘（见 §12.7），「弱模型重规划 / fallback 切换 / 上下文治理」三种假设下次运行即可复盘。
2. **重复调用要不要硬拦**：拍板 **不硬拦**（对齐 Anthropic Goldilocks——不过度硬编码 if-else，避免脆弱拦截、牺牲「刷新数据」合法场景）。软提示已实现（§12.4），不默认加硬拦。
3. **`MCP_TOOL_RESULT_BUDGET=12k` 取值**：拍板 **保持 env 可调、不默认改**（保守方向安全；多数结果在预算内保留）。如需更激进清理，调 `MCP_TOOL_RESULT_BUDGET` 即可。

### 12.7 逐轮 trace 落盘（运行内可观测，2026-09-24）

> 对齐最佳实践「看得见每一次运行」——run 级汇总只能看「打满 14 轮」，看不到每一轮在干嘛（重复探查、预算耗尽、熔断都藏在轮次里）。

| 项 | 内容 |
|---|---|
| 落盘 | `apps/agent-server/.data/traces/rounds-<runId>.jsonl`，每轮一行 JSON（`append-only`，失败仅告警不阻断对话） |
| 字段 | `runId / round / at / mode(tool\|synthesis) / toolCallsThisRound / clearedDelta / offloadedDelta / groundingEvidence / spentTokens / note?` |
| 透传 | `app.ts newRunId()` 生成 runId → 经 `chatStream(.., traceMeta)` 的 `traceMeta.runId` → `LoopContext.runId` → 每轮结束 `appendRoundTrace` |
| 开销 | 每轮一次 `appendFileSync`（同步小写入）；只写工具轮（综合轮直接收束不落），约 14 行/次长 run，可忽略 |
| 验证 | `tests/round-trace.test.ts`：透传 runId → 断言 `rounds-<runId>.jsonl` 至少每轮一行且字段正确 |

---

## 13. run_command 命令执行治理（2026-09-24）

> 触发：用户在对话里说「你运行下 ipconfig，然后告诉我结果」→ `run_command` 失败（退出码 1），
> 返回体是 ipconfig 的用法说明，且**中文全部乱码**（`错误: 无法识别…` 显示成 `����: �޷�ʶ��…`）。

### 13.1 根因分析（两个独立问题，必须分开记）

| # | 问题 | 归属 | 证据 |
|---|---|---|---|
| 1 | **命令参数不被识别**：ipconfig 收到不认识的选项 → 打印「错误: 无法识别或不完整的命令行。」+ 用法，退出码 1 | 模型侧（Linux 习惯迁移） | 实测：`ipconfig /all`、`ipconfig -all` → 正常输出 `Windows IP 配置`；`ipconfig /?` → 只打印用法；**`ipconfig --all`、`ipconfig /foo` → 错误 + 用法，退出码 1**。Windows 的 ipconfig 认 `/` 与 `-`，**不认 `--`** |
| 2 | **输出乱码**：无论命令对错，中文输出全部不可读 | **我们的缺陷** | `runShell` 用 `child_process.exec` 且**未指定 encoding** → Node 默认按 UTF-8 解码；Windows 控制台实际输出 **GBK(cp936)**。字节证据：`Windows IP \xc5\xe4…`（`c5 e4` = GBK 的「配」，在 UTF-8 下是非法序列） |

> 关键区分：#1 是模型写错参数（换个参数就好）；#2 是稳定复现的产品缺陷——
> **即使命令写对，用户看到的仍是乱码**（`dir`、`netstat`、git 中文路径、任何中文报错都一样）。

### 13.2 最佳实践对照（实施前现状快照，2026-09-24 已修复，见 §13.4/§13.5）

| 来源 | 官方做法 | 我们现状 | 判定 |
|---|---|---|---|
| Cursor Docs › Agent › Terminal | 命令在终端执行；**Run Mode** 控制何时执行/何时询问；**sandbox** 限制未授权的文件访问与网络 | 有风险闸门 + 确认卡（`destructive/external`），**无沙箱** | ⚠️ 沙箱缺口 |
| Cursor Docs › Terminal › Troubleshooting | shell 主题（Powerlevel9k/10k）会**污染捕获到的输出**；官方给出 `CURSOR_AGENT` 环境变量让 shell 降级 | 未做任何防污染处理（ANSI 色码 / shell 配置都可能混入）；未关 stdin（遇 `pause`、`npm init` 会空等到超时） | ❌ |
| 腾讯云 WorkBuddy/CodeBuddy 安全概述 | 执行 bash **前需批准**；权限模式分级；**沙箱化 bash 工具**（隔离文件系统与网络） | 批准/分级已有；沙箱无 | ⚠️ |
| CodeBuddy Code 实践教程 | 「上下文窗口承载每条消息、每个文件、**每个命令的输出**」→ 输出会迅速填满上下文并导致性能下降 | 只有 `maxBuffer` 2MB，**超限直接报 `ERR_CHILD_PROCESS_MAXBUFFER`**——既拿不到结果，也可能一次灌爆上下文 | ❌ |
| Anthropic《Effective context engineering》 | 截断**保头尾**（报错常在尾部）；看得见每一次运行 | 超限即整体失败，无头尾截断 | ❌ |

已确认无需改的点：Node 在 Windows 上调用的是 `cmd.exe /d /s /c`（实测 `echo %CMDCMDLINE%` 证实，
`/d` 跳过 AutoRun 注册表项），因此「cmd 自动运行项污染输出」这一项**本来就不存在**。

### 13.3 缺口与优先级

| # | 缺口 | 优先级 | 说明 |
|---|---|---|---|
| A | 输出编码（GBK 乱码） | **P0** | 本次直接现象，影响所有中文命令输出 |
| B | 输出体积（超限即失败、可能灌爆上下文） | P1 | 改「截断保头尾 + 显式省略量」，不再整体失败 |
| C | 输出纯净度 / 不挂死 | P1 | `stdin: "ignore"`；`NO_COLOR=1`、`TERM=dumb`；注入 `BX_AGENT=1`（对齐 Cursor 的 `CURSOR_AGENT`） |
| D | 工具描述缺「非交互」指引 | P1 | 提示模型加 `-y/--yes`、避开 watch / `tail -f` / 会等待输入的命令 |
| E | 沙箱（隔离 FS + 网络） | P2 挂账 | Windows 真沙箱成本高；最小版可做危险命令黑名单 + 可选禁用网络 |

### 13.4 实施方案（本批做 A/B/C/D）

- **A 编码**：`exec` 改 `encoding: "buffer"` 捕获原始字节，再 `decodeShellBytes()`：
  先按 UTF-8 **严格**解码（`fatal: true`），失败则回退 `gb18030`（GBK 超集，更宽容），
  再失败才用 UTF-8 替换式解码兜底。**不采用**前置 `chcp 65001`（会改子进程行为、有副作用）。
  本机已验证 `TextDecoder` 对 `gb18030` / `gbk` / `utf-8(fatal)` 均可用。
- **B 体积**：新增 `RUN_OUTPUT_MAX_CHARS`（默认 32_000，env 可调）。超预算时**保留头尾**并插
  `…（已省略 N 字符）`；`ERR_CHILD_PROCESS_MAXBUFFER` 不再判失败，而是按「已截断」返回并标注，
  保证模型至少拿到头尾而不是什么都没有。
- **C 纯净度**：`stdin: "ignore"`（需输入的命令立即失败，不再空等 120s）；env 合并
  `NO_COLOR=1`、`TERM=dumb`、`BX_AGENT=1`（`BX_AGENT` 让用户的 shell 配置可自检降级，对齐 Cursor）。
- **D 描述**：`run_command` schema 描述补「需要确认时自行加 `-y/--yes`；不要跑 watch / `tail -f` /
  会等待输入的命令；Windows 选项用 `/` 或 `-`，不要用 `--`」。

### 13.5 验证与验收

- `tests/run-command-shell.test.ts`：
  [A] 中文输出不乱码（`ipconfig /all` 或等价命令，断言含可识别中文而非替换字符）；
  [B] 超长输出被头尾截断且含「已省略」标注，不再是失败；
  [C] 需要 stdin 的命令不会挂死（在超时时间内返回）；
  [D] env 注入生效（`BX_AGENT=1` / `NO_COLOR=1` 可被子进程读到）。
- 回归：全量测试 + lint；重启 `agent-server-dev` 后在 UI 里实际跑一次含中文输出的命令确认可读。
- 实测结果（2026-09-24）：`tests/run-command-shell.test.ts` 6/6 通过——
  [A] GBK 字节按中文还原；[A2] 端到端无替换字符；**[A3] `ipconfig /all` 输出含「配置」，乱码不再复现**；
  [B] 头尾截断含「已省略」；[C] `pause` 不再挂死；[D] `BX_AGENT=1` 对子进程可见。
  全量 27 文件 / 167 测试两轮连续全绿。

### 13.6 补漏：运行环境告知与脚本形态兜底（2026-11-25）

> 触发：审计会话 `conv_1795570069383_n8bvil`（标题「请只回复 ok」，实际在改另一个项目的 CSS）——
> 两轮 40 余次工具调用里 **10 次失败**，其中 6 次是「不知道服务端是什么 shell / 脚本该用什么扩展名」。
> 全库聚合 `messages.steps.status=error` 确认：同类失败仅此一例，但根因是 harness 层共性缺口，故按最佳实践补齐。

| # | 失败形态 | 根因 | 修法 |
|---|---|---|---|
| 1 | `ls -la` / `pwd` / `head` 连报「不是内部或外部命令」（3 次） | 系统提示与工具描述从未说明服务端 OS；`run_command` 示例还写着 `ls -la` | `system-prompt.ts` 新增 `RUNTIME_ENVIRONMENT`，写进主代理**与子代理**稳定前缀；`run_command` / `run_script` 描述按 `process.platform` 动态生成语法提示与示例 |
| 2 | 整段 JS 被当 shell 执行、`.js` 里 `require` 报 `require is not defined`（3 次） | `run_script` 缺省 `language=shell`，Node 固定落 `.js`，而工作区在 `type=module` 包下 | 省略 `language` 时按代码形态推断；Node 按 `require` / `import` 选 `.cjs` / `.mjs`；Windows 下 `bash/sh` 直接给替代方案而非丢给 cmd.exe |
| 3 | `fs_read ../../..` 只回「非法路径」 | 报错没说工作区外该走哪条路 | 越界报错指向 `run_command` 绝对路径；命令失败在原始报错后附 Windows 语法提示 |
| 4 | 手写 PowerShell 替换因 CRLF 不匹配返回 `OLD_NOT_FOUND` | 模型从 `fs_read` 复制的片段被规范化成 LF | `fs_edit` 精确匹配 0 命中时做一次 CRLF/LF 归一化重试，写回保持源文件换行风格 |
| 5 | （补漏）`fs_edit` 把超限文件的截断快照写回 | `fs_read` 超 `FS_MAX_FILE_BYTES` 会附省略标记，而 `fs_edit` 拿它整段回写 → 静默丢尾 | 检测到截断标记即拒绝编辑，明确引导改用 `run_command` 或拆分文件 |
| 6 | （补漏）`EAI_AGAIN` 被提示「重试不会成功」 | 与 `ENOTFOUND` 合并在同一分支，但前者语义是临时解析失败 | 拆出单独分支，提示稍后原样重试、不必换关键词；`ENOTFOUND`/`ENODATA` 仍按配置错误处理 |

验证：`tests/run-command-shell.test.ts` 扩到 22 例（语言推断 / 扩展名 / 端到端执行 / bash 提示 / 越界提示 / CRLF 编辑 / 截断文件拒绝 / 主子代理提示 / 执行前预检 / 预检误报），`tests/web-search-availability.test.ts` 补 `EAI_AGAIN` 可重试断言，见 §13.7；
全量 148 文件 / 1044 测试通过，`pnpm type-check` 通过。
口径：只改 harness，历史会话记录不动（它是审计证据）。

### 13.7 防错设计：把错误挡在执行前（2026-11-25）

> 对齐 Anthropic《Writing effective tools for agents》的 Poka-yoke 原则——「最好的错误处理是让错误根本发生不了」，
> 以及项目内 `run_tool_code` 已落地的 `detectToolCodeLanguageMismatch` 模式（其注释即写明「错一次就白费一轮」）。
> §13.6 的 `shellFailureHint` 是**事后**提示，模型已经烧掉一次调用；本轮把两类高频错误前移到执行前。

| 预检 | 触发 | 返回 | 绕过方式 |
|---|---|---|---|
| `shellSyntaxPreflight` | Windows 下命令位置出现 `ls/pwd/head/grep/cat/…`（不误伤字符串里的 `cat`） | `[SHELL_SYNTAX]` + `dir/type/findstr/cd /d` 正确写法，**不起子进程** | 已装 Git Bash 时显式写 `bash -c "…"` |
| `detectRunScriptLanguageMismatch` | 显式 `language` 与代码语法不符（python 写 JS / node 写 Python / shell 写源码） | `[LANG_MISMATCH]` + 应改成哪个 language，**不写文件、不起解释器** | 省略 `language` 时由代码形态推断，不受此限 |

效果：把「等命令失败 → 读原始报错 → 再猜一次」的循环压成一次调用；错误码前缀也便于模型与日志直接识别，
等价于给工具返回补了轻量的 `error_code / next_step`（不改 `BuiltinOutcome` 协议）。
验证：新增 [M] / [M2] / [M3] / [N] / [N2] 五例（[M3] 锁住「命令链后半段命中时不误报第一段合法命令」）；`governance-guardrails [G4]` 的源码窗口由固定 1400 字符改为「到下一个 case」，避免预检分支把 `runShell` 挤出窗口造成误报。

---

## 14. 附带修复：MCP 配置热重载缓存失效键（2026-09-24）

> 触发：§13 回归时 `mcp-config-hotreload [D]` 在**连续两轮全量**里随机失败（隔离开 4/4 通过）。
> 不再当作「偶发」——新增测试改变了并发时序，把它背后的真实竞态暴露出来了。

### 14.1 根因

| 层 | 问题 |
|---|---|
| 测试 | [B]/[C]/[D] 都用 `Date.now() + 1000` 推 mtime，但用例各只跑约 1ms，**相邻用例可能落在同一毫秒** → 平移后 mtime 依旧相同 → 缓存命中旧值。注释里担心的「同毫秒」恰恰没被固定 `+1000` 挡住（两者一起平移） |
| 产品 | `mcp/config.ts` 的失效键**只看 mtime**：同一毫秒内改写、且长度变化时感知不到——正是这套缓存要消灭的「文件已改、服务仍用旧值」（换 token 仍 401 的老问题） |

### 14.2 修法

- **产品**：失效键改为 **mtime + size**（`fileCacheMtime` / `fileCacheSize`，`persist()` 同步写回）。
  长度变化的改写即使 mtime 撞车也能被感知；代价仅一次 `statSync`（本来就在做）。
- **测试**：`touch()` 用**严格递增**偏移（`Date.now() + 1000 * ++tick`），保证后一次 mtime 一定大于前一次，与机器快慢无关。
- **新增 [E]**：mtime 完全不动、只改内容（长度不同）→ 断言仍然重载，把「size 参与失效」钉死。

### 14.3 遗留一致项（已闭环，2026-09-28）

~~`rag/store.ts` 的 `loadIndex` / `loadVectors` 也是「只按 mtime 失效」同一口径~~ → **已按 §14.2 同一口径补齐**：
失效键改为 `mtimeMs:size`（单次 `statSync` 同时取两值），`saveIndex`/`saveVectors` 同步写回；同毫秒改写且长度变化即可被感知，
「入库成功但检索不到」的隐患消除。
回归锁死：`tests/rag-store-invalidate.test.ts`（[A] index 同 mtime 变长必重载、[B] vectors 同 mtime 变长必重载、[C] 文件消失回落空索引）——复刻 mcp-config-hotreload 的竞态法。

---

## 15. `fs_delete`：工作区删除工具（2026-09-24，P1 第 4 项之一）

### 15.1 为什么必须补（不只是「工具集对称」）

| 理由 | 依据 |
|---|---|
| **硬约束会变成死结** | `FS_MAX_FILES` 默认 **100**；`fsWrite` / `fsWriteBinary` 在达上限时直接返回「文件数已达上限（100）」。`fs_*` 只增不删 → 长对话、反复导出、大量卸载结果会把配额吃满，且**没有任何回收手段** |
| 能力不对称 | 模型能 `fs_write` 却永远不能清理，废弃草稿与中间产物无法回收 |
| 用户直述需求 | 「把那个文件删掉」是自然指令，目前只能靠 `run_command` 代劳（external、更危险） |

### 15.2 关键设计决策：删除**要过闸门**（因为不可逆）

`risk.ts` 对工作区写「免确认」的口径依据是（`verdictNeedsConfirm` 注释，2026-09-22）：
> 闸门只留给**不可逆 / 跨出信任边界**的动作……工作区写在沙箱内、路径与体积有上限，**属可逆的本地动作**。

- **删除不满足「可逆」这一前提** → 按同一条判据，它应当进闸门。
- 故 `fs_delete` 登记为 `destructive` + `workspace`，并把闸门判据覆盖 destructive：
  `verdictNeedsConfirm = level === "destructive" || (external && level !== "read")`。
- **连带修正一处潜在不一致**：`subagentMayExecute` 与 `verdictNeedsConfirm` 本应是「同一条判据的两面」，
  但前者只看 `external`——若不一起改，**子代理会绕过闸门执行需要确认的删除**（而子代理送不出确认事件，
  会挂到超时）。两者改为共用同一判据。
- `fs_write` / `fs_edit` **保持不变**（写仍可逆，维持免确认，避免确认疲劳）。

### 15.3 实现

- `fs-store.ts` 新增 `fsDelete(conversationId, path)`：`safePath` 越界拒绝 → 非普通文件 / 不存在时**明确报错** → `rmSync`。
- `builtins.ts`：`BUILTIN_RISK` 登记（`destructive` / `workspace`）+ spec + `execBuiltin` 分支。
- 工具描述引导：只删自己写过的中间文件 / 废弃草稿；**交付产物（`export_data` 产出）删除前须确认用户不再需要**；一次只删一个文件。
- **不加入 `WORKSPACE_FILE_WRITE_TOOLS`**：该集合语义是「**已免确认** → 靠审计兜底」（`write-gate` 用例 [C]
  据此校验「名单与登记表自洽」）。`fs_delete` 走确认闸门，确认动作本身就有
  `confirmed` / `denied` / `timeout` 留痕（`audit.ts`），混进去反而破坏该不变量——
  这一点在实现时踩过一次，故在此记明。
- **路径语义（与既有 `fs_*` 描述有出入，实测为准）**：`safePath` 对含 `..` 或盘符的路径**拒绝**，
  但对绝对路径是**剥离前导斜杠后关进工作区**（`/etc/passwd` → 工作区内 `etc/passwd`），并非拒绝。
  因此 `fs_write` / `fs_read` 等描述里「绝对路径一律被拒绝」的说法**与实现不符**——
  本次只修正 `fs_delete` 自己的措辞，其余工具的措辞统一列为挂账（见 §15.6）。

### 15.4 明确不做的边界

- **不做软删除 / 回收站**：既然走确认闸门，真删即可；软删除会让「配额仍被占用」，删了个寂寞。
- **不做批量 / 目录删除**：只删单个文件，降低误伤面（批量可由多轮调用完成，也避免一条命令清空工作区）。
- **不特判卸载产物**：`governToolResults` 卸载的大结果也在工作区，删掉后原句柄失效——
  模型侧表现为 `fs_read` 报「不存在」，而卸载文案本就是「需要该数据请重新调用对应工具」，可接受。

### 15.5 验证

`tests/fs-delete.test.ts`（5/5 通过）：
[A] 删除成功并回报释放字节数 · [B] 含 `..`/盘符被拒、绝对路径被关进工作区而非解析到系统路径 ·
[C] 不存在 / 目录时明确报错 · [D] 闸门判据：destructive 需确认、子代理不可执行、
工作区写仍免确认、只读放行、外部写仍确认 · [E] 风险登记与审计口径（不在「免确认」集合内）。

全量回归：**28 文件 / 167 测试全绿**（`write-gate` 用例 [C] 的不变量在修正后恢复通过）。

### 15.6 挂账

- `fs_write` 描述里的「绝对路径与 `..` 一律被拒绝」与 `safePath` 实际行为不符（实际是关进工作区，安全性没问题，措辞不准）：
  **已于 2026-09-24 修正**为「路径含 `..` 或盘符会被拒绝，写绝对路径时也会被限定在工作区内、不会碰到系统文件」，与 `fs_delete` 措辞统一。
  `fs_read` / `fs_edit` / `fs_ls` / `fs_glob` / `fs_grep` 经核查未含该不准措辞（`safePath` 行为见 `fs-store.ts:73-80`：`..`/盘符/`\` 拒绝，裸绝对路径 `resolve(root, raw)` 关进工作区）。

---

## 16. 上传附件进工作区（2026-09-24，P1 第 4 项之二）

### 16.1 问题：闭环不成立

`uploads.ts` 的附件落在 `UPLOAD_DIR`、**7 天 TTL**，`chat.ts` 的 `buildAttachmentContext` 只把它
**解析成文本注进本轮上下文**。后果：

| 现象 | 原因 |
|---|---|
| 「上传 → 加工 → 导出」闭环不成立 | 模型拿不到原文文件，只能拿着解析文本加工；要导出结果只能凭文本重建 |
| 附件 7 天后失效 | 之后的对话里 `fs_read` 取不回原文，用户重新问就得重新上传 |
| 过期提示困惑 | 现有文案是「附件 X 已过期或不存在」——用户刚传的文件凭空消失 |

### 16.2 关键设计决策

| 决策 | 依据 |
|---|---|
| **另设导入白名单，不复用 `BINARY_EXTS`** | `BINARY_EXTS`（xlsx/pdf/docx/zip）是「产物类型」白名单；把 `.md/.txt/.csv` 加进去会让 `fsRead` **拒绝按文本读它们**（乱码比报错更糟）。故独立 `IMPORT_EXTS = pdf/docx/xlsx/xls/md/txt/csv`，即「上传侧支持的类型」 |
| **按原始字节导入** | 不重编码，避免破坏 xlsx/docx 这类二进制结构；也不受 `fsWrite` 的 256KB 文本上限约束 |
| **图片不进工作区** | png/jpeg/webp 走 vision 通道，进工作区无用途且白占 `MAX_FILES` 配额 |
| **失败不中断对话** | 配额满 / 类型不支持时，只在注入文本里附一行原因；现在有了 `fs_delete`，模型可自行清理后重试 |
| **同名覆盖** | 与 `fs_write` 同口径（覆盖同名文件），不引入分支逻辑 |

### 16.3 实现

- `fs-store.ts` 新增 `fsImportFile(conversationId, path, data)`：`safePath` 越界拒绝 → 扩展名白名单 → 体积上限 → 文件数配额 → 落盘。
- `chat.ts` `buildAttachmentContext` 增加 `conversationId` 入参，成功取到附件后同步一份到 `uploads/<原文件名>`，
  并在注入文本里回报路径与可用动作（`fs_read` 取回 / `export_data` 加工 / `fs_delete` 清理）。

### 16.4 验证

`tests/upload-to-workspace.test.ts`：
[A] 二进制附件（xlsx / pdf）导入成功且可在 `fsList` 看到 ·
[B] 文本附件（md / txt / csv）**也能导入**（不受 256KB 文本上限限制）·
[C] 不在白名单的类型被拒且不中断 · [D] 配额满时优雅降级（返回原因而非抛错）·
[E] 注入文本中包含工作区路径提示。

全量回归：**29 文件 / 172 测试全绿**。

---

## 17. 定时任务工具化（2026-09-24，P1 第 4 项之三）

### 17.1 问题：能力只挂在 HTTP 上

定时任务原本**只能经 HTTP 接口管理**（`GET/POST/PATCH/DELETE /chat/schedules`），模型无法创建或管理。
后果：用户说「每天 9 点给我跑一次报表」时，模型只能空口答应，或者诱导用户去网页端配置——**闭环断在这里**。

### 17.2 关键设计决策

| 决策 | 依据 |
|---|---|
| **拆成 `list_schedules` + `manage_schedule`，而不是一个带 `action` 的多面工具** | `risk.ts` 对内建工具**只看工具名**（不看参数），一个工具只能有一个风险级别。若合并，`list`（只读）也会被要求确认——既错又烦。两个工具分别登记 `read`/`workspace` 与 `write`/`external` |
| **抽出 `schedule-service.ts`，HTTP 与工具共用同一套建任务逻辑** | 建定时任务**不是只插一条记录**：它要连带建「任务专属对话」（否则每期结果都灌进用户当前聊天、周期任务 = 反复刷屏），还要做配额校验、MCP id 过滤、落库失败回滚删对话。这段逻辑原本只在 `app.ts` 的 POST 处理器里——**复制一份给工具**必然漂移，表现就是「网页建的回投专属对话、模型建的把结果刷进当前聊天」。故抽到共享服务层，错误带 `code`（供 HTTP 映射状态码）与 `error`（供工具用文案） |
| **`manage_schedule` 走确认闸门** | 创建 = 产生无人值守的周期运行（到点会调 MCP 工具、跨出本轮对话），属不可逆 / 跨边界动作，按 §15.2 同一口径需确认 |
| **沿用当前对话角色，结果回投专属对话** | 工具建任务时把 `sourceConversationId` 传当前对话，复用「沿用来源对话角色」的既有兼容路径；结果与 HTTP 建的任务一致回投到专属对话，不污染当前聊天 |
| **未知 `action` 先校验，再取 `id`** | 实现时测试抓到：未知 action 会先掉进「需要 id」分支，报出 `explode 需要 id` 这种误导文案；已调整判定顺序，先判定 action 合法性 |

### 17.3 实现

- `schedule-service.ts`（新）：`knownMcpIds` / `pickNotifyOn` / `scheduleConversationTitle` / `createTaskConversation`
  从 `app.ts` 迁入；新增 `createScheduleTask({...})` 作为建任务的唯一入口（含配额、校验、回滚）。
- `app.ts`：POST `/chat/schedules` 改为委托 `createScheduleTask`，删除重复的本地定义；`PATCH/DELETE` 仍用 `schedules.ts` 既有函数。
- `builtins.ts`：`BUILTIN_RISK` 登记 `list_schedules`（`read`/`workspace`）+ `manage_schedule`（`write`/`external`）；
  spec + `execBuiltin` 分支：`list` 列全部（`cron`/一次性/下次/上次状态）；`manage` 支持 `create/pause/resume/delete`。

### 17.4 验证

`tests/schedule-tools.test.ts`（6/6 通过）：
[A] **工具建任务会连带建任务专属对话**（`ownConversation=true` 且 `conversationId ≠ 当前对话`——这正是抽服务的根本目的）·
[B] `list_schedules` 能列出、登记为只读免确认 · [C] `manage_schedule` 走确认闸门 ·
[D] 暂停 → 恢复 → 删除（按 id，删除不可恢复，未知 id 明确报错）·
[E] 参数校验与 HTTP 同一套（缺 prompt / 时间非法 / 未知 action 均明确报错）·
[F] 无 `ownerKey` 时如实拒绝（不做「全员可见」兜底）。

全量回归：**30 文件 / 178 测试全绿**，lint 干净，服务重启 health 200。
