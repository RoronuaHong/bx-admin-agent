// 内置工具层（路线 B：在自研 harness 上补齐 Deep Agents 能力）。
// 与 MCP 工具同台竞争：同一套 tool_calls 循环、同一套事件契约（server 标记为 "builtin"）。
// 注入策略：内置工具是**本机能力**，始终注入（不依赖「勾选了哪个连接器」）；
// 勾选状态只决定外部数据面（MCP）——见 chat.ts 顶部的 toolMode 说明。schema token 计入预算公式。
import { existsSync, mkdirSync } from "node:fs";
import { exec as nodeExec } from "node:child_process";
import { tmpdir } from "node:os";
import type { ExecOptionsWithBufferEncoding } from "node:child_process";
import { dirname, isAbsolute, relative, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import type { ArtifactSpec, ChartSpec, ClarifyOption, TodoItem } from "@bx/shared";
import { fsDelete, fsEdit, fsGlob, fsGrep, fsList, fsRead, fsWrite, fsWriteBinary, mimeOf, conversationFsRoot } from "./fs-store.js";
// 图表类型清单改由统一的输出 schema 校验层持有（与校验逻辑同源，避免后端放行、前端按统计图画的漂移）。
export { CHART_TYPES, GRAPH_CHART_TYPES } from "./output-schema.js";
import { searchDingtalkDoc } from "./tools/dingtalk-doc.js";
import { buildHtmlReport, chartSvgs, chartFallbackTables, REPORT_CSS, type ReportKpi } from "./report.js";
import { setConversationTodos, getConversation } from "./conversations.js";
import { translateField } from "./label-dictionary.js";
import {
  MAX_CLARIFY_DESC,
  MAX_CLARIFY_FIELD,
  MAX_CLARIFY_LABEL,
  MAX_CLARIFY_OPTIONS,
  MAX_CLARIFY_QUESTION,
  MAX_CLARIFY_WHY,
  MAX_TODO_CHARS,
  MAX_TODOS,
  TODO_STATUSES,
  isChartSpecLike,
  validateChartArgs,
  validateClarification,
  validateTodos,
} from "./output-schema.js";
import { createScheduleTask } from "./schedule-service.js";
import { deleteSchedule, listSchedules, patchSchedule } from "./schedules.js";
import { formatScheduleListLine, SCHEDULE_LIST_FREQUENCY_RULE } from "./notify/deliver.js";
import { pickNotifyPolicy, pickPurpose } from "./schedule-alert.js";
import { type ToolSpec, safeJsonParse } from "./models.js";
import { listSkillCatalog, readSkill } from "./skills.js";
import { search as ragSearch, listSources as ragSources } from "./rag/store.js";
import { addMemory, listMemory } from "./memory.js";
import { appendAudit } from "./audit.js";
import { addHistory, setFeedback } from "./movie/profile.js";
import { checkFetchTarget, fetchPage, readWebSearchConfig, webSearch } from "./web-search.js";
import { callMcpTool, findMcpToolSchema } from "./mcp/hub.js";
import { composeChatBrief, conversationIdKeys } from "./salesiq-brief.js";
import { getServer } from "./mcp/config.js";
import { applyPathDefaults, pathDefaultsForTool } from "./mcp/path-defaults.js";
import {
  countListWithRetries,
  formatCountReport,
  LIST_COUNT_DEFAULT_PAGES,
  LIST_COUNT_DEADLINE_MS,
  resolveCountTimeZone,
  mcpToolParts,
  pageLimitForTool,
  conversationCountTimeField,
  ensureConversationStartTime,
  prepareListArgs,
  type CountListReport,
} from "./list-count.js";
import { runToolCode, toolCodeEnv } from "./tool-code.js";
import { withSubprocessSlot } from "./subprocess-limit.js";

export const BUILTIN_SERVER = "builtin";

/**
 * 内置工具风险登记表（写操作安全闸门 P0-1）：内置工具不在 MCP 注册表里，
 * 必须显式登记级别，否则 risk.ts 会按「未知」兜底处理（fail-closed）。
 * scope = workspace 的工具只写「本对话工作区」，无外部副作用 → 免确认（判定见 risk.ts verdictNeedsConfirm）。
 *
 * 工作区写（fs_write / fs_edit）为何也算 workspace（2026-09-22 修订）：
 * 闸门只应留给**不可逆 / 跨出信任边界**的动作，否则会制造确认疲劳（用户退化成橡皮图章，
 * 对手还会故意灌爆审批队列）；工作区写发生在 `./.data/fs/<conversationId>/` 沙箱内——
 * 路径越界即拒、单文件与文件数有上限，且系统自身（大结果卸载 offloadToolResult）也在静默写同一目录，
 * 逐次确认对用户是零决策质量。外部写（MCP 写工具 / 非只读 SQL）仍逐次确认、不受本修订影响。
 */
export const BUILTIN_RISK: Record<
  string,
  { level: "read" | "write" | "destructive"; scope: "workspace" | "external"; reason: string }
> = {
  fs_read: { level: "read", scope: "workspace", reason: "读取本对话工作区文件" },
  fs_ls: { level: "read", scope: "workspace", reason: "列出本对话工作区文件" },
  fs_glob: { level: "read", scope: "workspace", reason: "按模式匹配本对话工作区文件" },
  fs_grep: { level: "read", scope: "workspace", reason: "检索本对话工作区文件内容" },
  read_skill: { level: "read", scope: "workspace", reason: "读取技能说明" },
  render_chart: { level: "read", scope: "workspace", reason: "前端本地渲染图表（数据不出本机，无外部副作用）" },
  request_clarification: { level: "read", scope: "workspace", reason: "向用户提问以澄清需求（无外部副作用）" },
  recall_memory: { level: "read", scope: "workspace", reason: "读取长期记忆（只读）" },
  save_memory: { level: "write", scope: "workspace", reason: "写入长期记忆（仅本对话归属，无外部副作用）" },
  search_tools: { level: "read", scope: "workspace", reason: "检索工具清单" },
  search_knowledge: { level: "read", scope: "workspace", reason: "检索本地知识库（只读）" },
  knowledge_sources: { level: "read", scope: "workspace", reason: "列出知识库已入库来源" },
  web_search: { level: "read", scope: "workspace", reason: "联网检索公开网页（只读，无外部副作用）" },
  fetch_url: { level: "read", scope: "workspace", reason: "抓取公网网页正文（只读，无外部副作用）" },
  fs_write: { level: "write", scope: "workspace", reason: "写入本对话工作区文件（无外部副作用）" },
  fs_edit: { level: "write", scope: "workspace", reason: "编辑本对话工作区文件（无外部副作用）" },
  // 删除是**不可逆**的，不满足工作区写「免确认」的前提（见 docs/artifact-delivery-plan.md §15.2），
  // 故登记为 destructive —— 即使 scope 仍是 workspace，也会走确认闸门。
  fs_delete: { level: "destructive", scope: "workspace", reason: "删除本对话工作区内的文件（沙箱内，但不可逆）" },
  export_data: { level: "write", scope: "workspace", reason: "在本对话工作区生成可下载文件（无外部副作用）" },
  write_todos: { level: "write", scope: "workspace", reason: "更新任务计划（对话内部状态）" },
  task: { level: "read", scope: "workspace", reason: "委派子任务（子代理自身只读）" },
  run_command: { level: "destructive", scope: "external", reason: "执行终端命令（可能改动系统、安装软件、读写任意位置的文件）" },
  // 受控代码执行（§6 暂缓项落地）：与 run_command 同底座（超时 / 体积护栏 / 工作区沙箱），
  // 但语义是「执行一段脚本」而非「执行一条命令」，便于多行 Python/Node/Shell 程序化处理。
  run_script: { level: "destructive", scope: "external", reason: "执行脚本（可能改动系统、读写任意位置的文件）" },
  // 外部生图服务（建议走 MCP，但内置一个配置驱动版本以便无 MCP 时也能用）：只把结果写入工作区，无其它外部副作用。
  image_gen: { level: "write", scope: "workspace", reason: "调用外部生图服务并把结果写入工作区（无外部副作用）" },
  // 钉钉文档检索（方案 A）：只读检索，凭证缺失时返回配置指引而不报错。
  search_dingtalk_doc: { level: "read", scope: "external", reason: "检索钉钉文档（只读，无外部副作用）" },
  // 只读拉取外部列表并在服务端计数。登记为 read：子代理可以调用（翻页不经过模型），
  // 也不算副作用，额度失败后仍允许换模型重跑。
  count_list_by_time: {
    level: "read",
    scope: "external",
    reason: "分页拉取外部列表并在服务端按时间计数（只读，明细不进上下文）",
  },
  // 代码里调只读工具：循环在子进程，明细不回灌。登记为 read，子代理和换模型重跑都能用。
  run_tool_code: {
    level: "read",
    scope: "external",
    reason: "在代码里调用只读工具并只回传聚合输出（明细不进上下文）",
  },
  // 会话简报（阶段三 Workflow 化）：服务端串「按 id 取详情 + 取消息」两个只读调用并裁剪字段。
  // 与 count_list_by_time 同口径（read/external）：子代理可用、无副作用、额度失败可换模型重跑。
  salesiq_chat_brief: {
    level: "read",
    scope: "external",
    reason: "一次取 Zoho SalesIQ 会话详情与逐句消息（只读组合，服务端裁剪字段）",
  },
  // 定时任务（§17）：拆成「只读列举」与「变更管理」两个工具，而不是一个带 action 的多面工具——
  // risk.ts 对内建工具**只看工具名**（不看参数），一个工具只能有一个风险级别，
  // 合并就会让「列举」也被要求确认。
  list_schedules: { level: "read", scope: "workspace", reason: "列出本设备的定时任务（只读）" },
  manage_schedule: {
    level: "write",
    scope: "external",
    reason: "创建 / 暂停 / 恢复 / 删除定时任务（会产生无人值守的周期性运行，跨出本轮对话）",
  },
  record_watched_movies: {
    level: "write",
    scope: "workspace",
    reason: "把用户表达过的观影偏好写入本地画像（无外部副作用）",
  },
};

/**
 * 会变更工作区**文件**的内置工具（协议级英文名，与业务无关，同 grounding.ts 的名单风格）。
 * 用途：这类调用已免确认（见 risk.ts verdictNeedsConfirm），免确认之后唯一的保障是「可回查」，
 * 故 chat.ts 对它们留一条 `allowed` 审计；工作区只读工具与 write_todos 不记，避免噪音。
 */
// 注：不含 fs_delete —— 本集合语义是「**已免确认**、靠审计兜底」；fs_delete 登记为 destructive 会走确认闸门，
// 确认动作本身就有 confirmed / denied / timeout 留痕（audit.ts），不必再按「免确认」口径记一条。
export const WORKSPACE_FILE_WRITE_TOOLS = new Set<string>(["fs_write", "fs_edit", "export_data"]);

/**
 * 只更新对话内部状态（任务计划等展示层）的内置工具：执行后重跑没有任何文件 / 外部副作用。
 * chat.ts 的 sideEffects 护栏据此排除——这类工具若按 level:"write" 计入副作用，
 * 「首轮写了计划、次轮模型失败」就会被「已产生副作用不能换模型重跑」误拦，
 * 候选链（含付费兜底）被整体斩断（2026-10-12 定时预警实测：write_todos 后模型 429，
 * 排在后面的 ds4flash0731 / step5 / ds4vexp 一个都没试）。
 */
export const CONVERSATION_STATE_TOOLS = new Set<string>(["write_todos"]);

/**
 * 终端命令执行（对齐 CodeBuddy「完全访问」的「终端命令」能力）：
 * 用 shell 跑一条命令，cwd 默认是对话工作区（产物可直接 fs_read 取回）。
 * 这是**外部破坏性**操作，级别在 BUILTIN_RISK 登记为 destructive/external；
 * 仅在「完全访问」开启（缺省）时免去确认，否则会走二次确认闸门。
 * 超时按失败处理（fail-closed），输出有体积上限，避免把大日志灌回上下文。
 */
const RUN_MAX_BUFFER = Number(process.env.FS_MAX_FILE_BYTES || 256 * 1024) * 8; // 2MB
const RUN_TIMEOUT_MS = Number(process.env.RUN_COMMAND_TIMEOUT_MS || 120_000);
/** 命令输出的展示预算（字符）：超了按「保头尾」截断（§13.4 B）——命令输出是最容易灌爆上下文的一类内容。 */
const RUN_OUTPUT_MAX_CHARS = Math.max(2000, Number(process.env.RUN_OUTPUT_MAX_CHARS || 32_000));

/** 运行环境口径：工具描述与失败提示共用一份，避免「文档说 Windows、提示说 bash」分裂。 */
const IS_WINDOWS = process.platform === "win32";
const SHELL_SYNTAX_HINT = IS_WINDOWS
  ? "当前服务端是 Windows，默认 shell 为 cmd.exe：用 dir / type / findstr，切盘用 cd /d D:\\path && ...，选项用 / 或 -（不要用 --）；" +
    "不要用 ls / pwd / head / grep / cat。需要 PowerShell 时先用 fs_write 写 .ps1 文件，再执行 powershell -NoProfile -File <文件>，避免多层引号转义出错。"
  : "当前服务端是类 Unix，默认 shell 为 /bin/sh：用 ls / cat / grep，串联用 && 或 ||。";
const SHELL_CMD_EXAMPLE = IS_WINDOWS ? "dir /b、type file.txt、findstr /n pattern file.txt" : "ls -la、cat file.txt、grep -n pattern file.txt";
/** cmd.exe 下命中这些 Unix 专属命令时给一句可操作的提示，而不是让模型反复猜语法。 */
const UNIX_ONLY_CMD_RE = /(^|[;&|]\s*)(ls|pwd|head|grep|cat|sed|awk|chmod|chown|rm|cp|mv|touch)\b/i;

/**
 * 统一拼接 shell 输出的 stdout/stderr。失败分支把 stderr 放前面（失败时 stderr 才是关键信息），
 * 成功分支把 stdout 放前面，避免两处各写一套拼接逻辑、格式漂移。
 */
function formatShellStream(stdout: string, stderr: string, primary: "stdout" | "stderr"): string {
  const out = String(stdout || "").trim();
  const errOut = String(stderr || "").trim();
  if (!errOut) return out || "(无输出)";
  if (primary === "stdout") return `${out}\n--- stderr ---\n${errOut}`;
  return `${errOut}\n--- stdout ---\n${out}`;
}

/**
 * 解码 shell 输出的原始字节（§13.4 A）。
 *
 * `exec` 不指定 encoding 时 Node 按 UTF-8 解码，但 Windows 控制台输出是 GBK(cp936)——
 * 中文会整体乱码（实测 `ipconfig` 的「配」= `c5 e4`，在 UTF-8 下是非法序列）。
 * 先严格 UTF-8，失败回退 gb18030（GBK 超集、更宽容），再失败才用替换式解码兜底。
 * 不采用前置 `chcp 65001`：那会改动子进程行为（有副作用），这里是纯解码侧修正。
 */
export function decodeShellBytes(buf: Buffer | string | undefined): string {
  if (buf == null) return "";
  if (typeof buf === "string") return buf;
  if (!buf.length) return "";
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buf);
    } catch {
      return buf.toString("utf-8");
    }
  }
}

/** 保头尾截断（对齐 Anthropic「报错常在尾部」）：中间插显式省略计数，不让模型误以为输出就这么多。 */
export function truncateShellOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n…（已省略 ${text.length - maxChars} 字符）\n${text.slice(text.length - tail)}`;
}

/** 命令失败时追加可操作的语法提示（仅 Windows 命中 Unix 专属命令时），不把原始报错吞掉。 */
export function shellFailureHint(command: string): string {
  if (!IS_WINDOWS || !UNIX_ONLY_CMD_RE.test(String(command || ""))) return "";
  return `\n提示：${SHELL_SYNTAX_HINT}`;
}

/** 剥掉注释与字符串字面量，避免字符串里的 const/print 干扰语言形态判定（与 tool-code.ts 同思路）。 */
function stripScriptNoise(code: string): string {
  return String(code || "")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n\r]*/g, "$1 ")
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/'''[\s\S]*?'''/g, "''")
    .replace(/"(?:[^"\\\r\n]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\\r\n]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, "``")
    .replace(/#[^\n\r]*/g, " ");
}

/**
 * run_script 未传 language 时的兜底推断：弱模型经常写了整段 Node/Python 却漏掉 language，
 * 旧实现默认按 shell 执行，得到「'const' 不是内部或外部命令」这种无指向报错（实测一轮白费一次调用）。
 * 只认语言专有语法；拿不准仍回 shell（保持旧行为）。
 */
export function inferRunScriptLanguage(code: string): string {
  const src = stripScriptNoise(code).trim();
  if (!src) return "shell";
  if (
    /(^|[^.\w])(?:const|let|var)\s+[A-Za-z_$]|=>|console\.\w+\s*\(|\brequire\s*\(|(^|\n)\s*import[^\n]*\bfrom\b|\bawait\s+[A-Za-z_$]/.test(
      src,
    )
  ) {
    return "node";
  }
  if (/(^|\s)def\s+[A-Za-z_]|\bprint\s*\(|\belif\b|\b(?:True|False|None)\b/.test(src)) return "python";
  return "shell";
}

/**
 * Node 脚本扩展名：工作区在 agent-server（package.json 为 type=module）下，.js 会按 ESM 执行，
 * 模型写 require 时必报「require is not defined in ES module scope」。按代码风格选 .cjs / .mjs，
 * 两种写法都能跑；混写时选 .mjs 让真正的语法错误暴露出来，而不是悄悄改语义。
 */
export function nodeScriptExtension(code: string): string {
  const src = stripScriptNoise(code);
  const cjs = /\brequire\s*\(|\bmodule\.exports\b|\bexports\./.test(src);
  const esm = /(^|\n)\s*import[^\n]*\bfrom\b|\bexport\s+(?:default|const|let|var|function|class|\{)/.test(src);
  return cjs && !esm ? ".cjs" : ".mjs";
}

/**
 * 执行前预检（Poka-yoke / 防错设计）：Windows 下把 Unix 专属命令拦在起子进程之前。
 *
 * Anthropic《Writing effective tools for agents》的核心一条是「最好的错误处理是让错误
 * 根本发生不了」；项目内 `run_tool_code` 的 `detectToolCodeLanguageMismatch` 同思路——
 * 错一次就白费一轮，给原始报错等于让模型再猜一次。此前 `shellFailureHint` 是**事后**
 * 提示，模型已经烧掉一次调用；这里改成事前拦截，并给出可绕过的写法。
 * 判据只认「命令位置」的 Unix 命令（不会误伤 `echo "cat"` 这类字符串），且始终给出路。
 */
export function shellSyntaxPreflight(command: string): string | null {
  if (!IS_WINDOWS) return null;
  const cmd = String(command || "");
  const match = UNIX_ONLY_CMD_RE.exec(cmd);
  if (!match) return null;
  // 命中可能在命令链后半段（如 `dir && grep foo`）：报错要点名真正不匹配的命令，
  // 否则会误称合法命令为 Unix 写法，模型据此改错地方。
  const offending = match[2] || "(未知)";
  return (
    `[SHELL_SYNTAX] 当前 shell 是 Windows cmd.exe，命令里的「${offending}」是 Unix/bash 写法，直接执行必然失败。` +
    "请改用：dir（列目录）/ type（看文件）/ findstr（查文本）/ cd /d D:\\path（切盘）；选项用 / 或 -，不要用 --。" +
    "确需 bash 语法且已装 Git Bash 时，请显式写 bash -c \"...\"。"
  );
}

/**
 * run_script 的语言错配预检：对齐 `tool-code.ts` 的同名实践，但覆盖 shell/python/node 三种。
 * 只对**显式传入**的 language 生效——省略时由 inferRunScriptLanguage 按代码形态选，本身不会错配。
 * 命中即在写文件/起解释器之前返回可操作提示，避免拿原始 SyntaxError 再猜一轮。
 */
export function detectRunScriptLanguageMismatch(language: string, code: string): string | null {
  const lang = language.trim().toLowerCase();
  const src = stripScriptNoise(code);
  const js =
    /(^|[^.\w])(?:const|let|var)\s+[A-Za-z_$]|=>|console\.\w+\s*\(|\brequire\s*\(|(^|\n)\s*import[^\n]*\bfrom\b/.test(
      src,
    );
  const py = /(^|\s)def\s+[A-Za-z_]|\bprint\s*\(|\belif\b|\b(?:True|False|None)\b/.test(src);
  if ((lang === "python" || lang === "py") && js && !py) {
    return "[LANG_MISMATCH] language=python，但代码是 JavaScript 写法（const / console.log / require 等）。请把 language 改成 node，或改写成 Python（print / def）。";
  }
  if ((lang === "node" || lang === "js" || lang === "javascript") && py && !js) {
    return "[LANG_MISMATCH] language=node，但代码是 Python 写法（print / def / True 等）。请把 language 改成 python，或改写成 JavaScript（console.log）。";
  }
  if ((lang === "shell" || lang === "bash" || lang === "sh") && (js || py)) {
    const want = js && !py ? "node" : py && !js ? "python" : "node 或 python";
    return `[LANG_MISMATCH] language=${lang}，但代码是 ${want} 源码而不是 shell 命令。请把 language 改成 ${want}，不要用 shell 执行。`;
  }
  return null;
}

function runShell(
  command: string,
  opts: { cwd: string; timeoutMs: number },
): Promise<{ ok: boolean; text: string }> {
  // 防错设计：平台语法不匹配在起子进程前拦下，省一次调用也避免半途副作用。
  const preflight = shellSyntaxPreflight(command);
  if (preflight) return Promise.resolve({ ok: false, text: preflight });
  // 干净的执行环境（§13.4 C）：关掉颜色与交互式 TERM 特性，避免 ANSI 色码污染捕获到的输出
  // （对齐 Cursor 用 CURSOR_AGENT 让 shell 自降级）；注入 BX_AGENT 供用户的 shell 配置自检降级。
  // 子进程**只拿白名单环境**（见 toolCodeEnv）：不把服务端完整环境（数据库 URI、各家 API key 等）
  // 透传给模型/注入可操控的 shell——否则一条 `type .env` 即可把凭据外带（与 run_tool_code 同护栏）。
  const env = toolCodeEnv({ NO_COLOR: "1", TERM: "dumb", BX_AGENT: "1" });
  return withSubprocessSlot(
    () =>
      new Promise<{ ok: boolean; text: string }>((resolve) => {
    let escalate: ReturnType<typeof setTimeout> | undefined;
    const stopEscalate = () => {
      if (escalate) clearTimeout(escalate);
    };
    const child = nodeExec(
      command,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs,
        maxBuffer: RUN_MAX_BUFFER,
        windowsHide: true,
        // 不接管 stdin：需要交互输入的命令立即失败，而不是空等到超时（§13.4 C）。
        // 注：`stdio` 不是 `exec` 选项 TS 声明里的字段，但 Node 运行时会透传给 spawn 生效；
        // 这里用交叉类型断言保留该运行时行为并通过类型检查。
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "buffer",
        env,
      } as ExecOptionsWithBufferEncoding & { stdio?: ("ignore" | "pipe")[] },
      (err: Error | null, stdout: Buffer, stderr: Buffer) => {
        stopEscalate();
        const out = decodeShellBytes(stdout as Buffer);
        const errOut = decodeShellBytes(stderr as Buffer);
        if (err) {
          const code = (err as { code?: number | string }).code;
          // 输出超缓冲不再判「整体失败」：命令其实跑过了，给模型头尾并显式标注被截断（§13.4 B），
          // 好过一句「执行失败」却什么内容都拿不到。
          if (code === "ERR_CHILD_PROCESS_MAXBUFFER" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            const body = truncateShellOutput(formatShellStream(out, errOut, "stdout"), RUN_OUTPUT_MAX_CHARS);
            resolve({
              ok: true,
              text: `命令已执行，但输出超过 ${RUN_MAX_BUFFER} 字节已被截断：\n${body}`,
            });
            return;
          }
          // 注：err.code 可能是数字（真实退出码）、也可能是字符串 errno（ENOENT / ERR_CHILD_PROCESS_MAXBUFFER 等），
          // 不能一律叫「退出码」——那样会把「找不到 shell」渲染成「退出码 ENOENT」，误导模型。
          const killed = (err as { killed?: boolean }).killed;
          const signal = (err as { signal?: string }).signal;
          let reason: string;
          if (killed) {
            reason = `（超时，已在 ${opts.timeoutMs}ms 后终止${signal ? `，信号 ${signal}` : ""}）`;
          } else if (code === "ENOENT") {
            reason = "（找不到命令或解释器，请确认运行环境）";
          } else if (typeof code === "number") {
            reason = `（退出码 ${code}）`;
          } else if (typeof code === "string") {
            reason = `（${code}）`;
          } else {
            reason = "";
          }
          const body = truncateShellOutput(formatShellStream(out, errOut, "stderr"), RUN_OUTPUT_MAX_CHARS);
          const detail = body || String((err as Error).message || err);
          resolve({ ok: false, text: `命令执行失败${reason}：\n${detail}${shellFailureHint(command)}` });
          return;
        }
        resolve({
          ok: true,
          text: truncateShellOutput(formatShellStream(out, errOut, "stdout"), RUN_OUTPUT_MAX_CHARS),
        });
      },
    );
    // exec 的 timeout 只发 SIGTERM。忽略软终止的进程再等 1.5s 后强杀，与 run_tool_code 同一套。
    // 回调里也会清计时器：进程若在监听 exit 之前就结束，不能留下一次对已退出进程的 kill。
    escalate = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* 进程已经退出 */
      }
    }, opts.timeoutMs + 1_500);
    escalate.unref();
    if (child.exitCode !== null || child.signalCode) stopEscalate();
    child.once("exit", stopEscalate);
    child.once("error", stopEscalate);
    }),
  );
}

/** 启动断言：内置工具漏登记级别时直接抛错（在启动即暴露，而不是运行时静默放行）。 */
export function assertBuiltinRiskCoverage(): void {
  const missing = builtinToolSpecs({ toolSearch: true })
    .map((item) => item.name)
    .filter((name) => !BUILTIN_RISK[name]);
  if (missing.length) {
    throw new Error(`内置工具缺少风险登记（BUILTIN_RISK）：${missing.join("、")}`);
  }
}

/** 对话循环注入的只读工具桥。run_tool_code 通过它调用 MCP / 内置只读工具，明细不回灌模型。 */
export interface BuiltinHooks {
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; text: string }>;
  /** 内置工具代调 MCP 前的放行判定（作用域 + 风险）；返回拒绝原因或 null。 */
  admitMcp?: (name: string) => string | null;
}

/** 单个内置工具的执行结果；`todos` 存在时由 chat 循环负责持久化并发 todos 事件。 */
export interface BuiltinOutcome {
  ok: boolean;
  text: string;
  todos?: TodoItem[];
  /**
   * 结构化澄清请求：由 chat 循环负责下发事件、挂起等待用户应答，并把结果回灌模型
   * （工具层无法自行等待，否则事件发不出去）。
   * `missingField` / `whyItMatters` 为可选的「澄清契约」字段（对齐业界 typed pause 做法）：
   * 强制模型点名缺的是哪个决策、为什么它会影响答案，压掉「能多给点背景吗」这类无指向追问。
   */
  clarification?: {
    question: string;
    options: ClarifyOption[];
    missingField?: string;
    whyItMatters?: string;
  };
  /**
   * 前端本地渲染图表（方案 D / 路线 3）：工具层只透传 spec，浏览器用 AntV 本地绘制
   * （零外链、数据不出本机，无外部副作用）。由 chat 循环负责下发 chart 事件。
   */
  chart?: {
    title?: string;
    chartType: string;
    data: unknown;
    encode?: Record<string, string>;
    options?: Record<string, unknown>;
  };
  /**
   * 可下载产物（export_data 产出）：工具层只声明「工作区里多了这个文件」，
   * 由 chat 循环负责下发 artifact 事件（前端渲染下载卡片）并写入消息快照。
   */
  artifact?: ArtifactSpec;
}

/**
 * 外部资源引用检测（产物自包含护栏，§11.2 原则 1 的软提示版）。
 *
 * `fs_write` 写出的 HTML 是模型手写的，可能引用外部 CDN（echarts / 字体 / 样式）——
 * 用户下载后离线打开，图表与样式会空白，只剩一张空壳页面（正是 §11.1 断链的观感）。
 * 与「跨轮重复调用」同口径：**只提示不硬拦**（对齐 Goldilocks——不过度硬编码 if-else，
 * 且模型确有「内嵌第三方库做自检页」的合法场景），引导它改用 export_data（服务端合成、内联 SVG）。
 */
const EXTERNAL_REF_RE =
  /<(?:script|link|img|iframe|embed|source)\b[^>]*?(?:src|href)\s*=\s*["']\s*(?:https?:)?\/\/[^"']+/gi;
/** 提示里只列前 3 个样例：目的是让模型看清「引用了外部资源」，不是把整份依赖清单灌回上下文。 */
const EXTERNAL_REF_SAMPLES = 3;

export function externalRefHint(content: string): string {
  if (!content) return "";
  const hits = content.match(EXTERNAL_REF_RE);
  if (!hits?.length) return "";
  const samples = hits.slice(0, EXTERNAL_REF_SAMPLES).map((hit) => {
    const url = hit.match(/(?:https?:)?\/\/[^"'\s]+/);
    return url ? url[0] : hit.slice(0, 40);
  });
  return (
    `\n\n注意：该文件引用了 ${hits.length} 处外部资源（${samples.join("、")}），` +
    "离线 / 断网打开时图表与样式会空白，用户可能只看到一张空壳页面。" +
    "交付物必须自包含：请用 export_data(format=html) 让服务端合成（图表烘焙成内联 SVG），" +
    "或把依赖改成内联 <style> / <svg> 后重写本文件。"
  );
}

/**
 * 导出产物的形态与限制（内置工具 `export_data`）。
 * 这里刻意只做「数据 → 文件」的确定性转换，不接通用代码执行：模型给行数据，格式由服务端保证，
 * 弱模型也不会因为写错脚本而产出坏文件（对齐「产物需求可枚举」的取舍，见 docs/artifact-delivery-plan.md §6）。
 */
const EXPORT_FORMATS = new Set(["xlsx", "csv", "json", "md", "docx", "pdf", "html", "txt", "pptx"]);
/** 能承载多张表的格式：其余格式散成多个文件语义更差，故只允许单表。 */
const MULTI_SHEET_FORMATS = new Set(["xlsx", "docx", "pdf", "pptx"]);
/** 走文本路径（fsWrite，256KB 上限）的格式；其余走二进制路径（fsWriteBinary，20MB 上限）。 */
const TEXT_EXPORT_FORMATS = new Set(["csv", "json", "md", "html", "txt"]);
/** 报告式格式：载体是「叙述 + 图表 + 表格（可选）」，允许零表格（只给 sections/charts 也能成文）；
 *  数据格式的载体就是表格，仍必填（见 docs/artifact-delivery-plan.md §11.2 原则 3）。 */
const REPORT_EXPORT_FORMATS = new Set(["html", "pdf", "docx"]);
/** 单次导出的行数上限（所有 sheet 合计）：超了应先聚合/筛选或分批导出，而不是把整表灌进来。 */
const MAX_EXPORT_ROWS = Number(process.env.FS_MAX_EXPORT_ROWS || 50_000);
/** 分格式收紧的行数上限：PDF 页数会随行数线性膨胀，docx 长篇也一样（对齐 artifact-delivery-plan §10.4）。 */
const MAX_EXPORT_ROWS_BY_FORMAT: Record<string, number> = {
  pdf: Number(process.env.FS_MAX_EXPORT_PDF_ROWS || 2_000),
  docx: Number(process.env.FS_MAX_EXPORT_DOCX_ROWS || 20_000),
};
/** 文件名 / 工作表名的长度上限（工作表名另受 31 字符的格式限制）。 */
const MAX_EXPORT_NAME = 80;
const MAX_SHEET_NAME = 31;
/** Excel 单个单元格的字符上限（超出应先在数据侧截断，而不是让文件写入失败）。 */
const MAX_CELL_CHARS = 32_000;

/**
 * PDF 中文字体资产（Noto Sans SC，SIL OFL，随仓库入库）。
 * PDF 必须内嵌 CJK 字体，否则中文会渲染成空白；资产缺失时**如实报错并引导改用 docx/html**，
 * 绝不产出「中文全空白」的坏产物（诚实失败优于坏交付，对齐 artifact-delivery-plan §10.3）。
 */
const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const EXPORT_FONT_DIR = resolvePath(SRC_DIR, "..", "assets", "fonts");
const PDF_FONT_FILE = resolvePath(EXPORT_FONT_DIR, "NotoSansSC-Regular.otf");
const PDF_FONT_NAME = "NotoSansSC";

function spec(name: string, description: string, parameters: Record<string, unknown>): ToolSpec {
  return { name, description, parameters };
}

const jsonType = (type: string, description: string) => ({ type, description });

/**
 * 工具检索（按需加载模式的入口：对齐 Claude Code 的 ToolSearch 与 Anthropic「Code execution with MCP」
 * 一文的 `search_tools`）。工具定义总量超过阈值时，只把工具**名称**写进系统提示，
 * 参数 schema 由本工具按需检索加载。执行逻辑在 chat.ts 的循环里（需要访问本轮工具清单与已加载集合）。
 */
export const TOOL_SEARCH_NAME = "search_tools";

const TOOL_SEARCH_SPEC: ToolSpec = {
  name: TOOL_SEARCH_NAME,
  description:
    "按关键词检索可用的 MCP 工具并加载它们的参数说明。当前会话工具较多，参数说明未全部载入上下文；" +
    "要调用某个工具前先在这里检索（关键词可以是工具名、能力描述或服务器名），检索命中后即可直接调用。" +
    "未加载的工具无法调用。",
  parameters: {
    type: "object",
    properties: {
      query: jsonType("string", "检索关键词（工具名 / 能力描述 / 服务器名）"),
      limit: jsonType("number", "最多返回并加载多少个工具（默认 8，上限 20）"),
    },
    required: ["query"],
  },
};

export function builtinToolSpecs(opts: { toolSearch?: boolean } = {}): ToolSpec[] {
  // 联网检索工具只在真的配好了检索服务时注入；不可用的工具不注册（否则模型会去调一个必然失败的
  // 工具，并把「调用了但没结果」误当成「网上没有这个信息」）。
  // 只按配置判定、不做运行时探测：服务瞬时抖动属于调用期故障，由工具返回值如实上报即可。
  // 探测失败就摘工具会让清单在会话中途缩水，模型会误以为自己没有联网能力而放弃检索。
  const webEnabled = readWebSearchConfig() !== null;
  return [
    spec(
      "fs_write",
      "把内容写入当前对话的工作区文件（**覆盖同名文件，旧内容不保留**）。" +
        "用于保存中间结果、大段数据或待办材料，之后可用 fs_read 取回。" +
        "path 是工作区内**相对路径**（路径含 `..` 或盘符会被拒绝，写绝对路径时也会被限定在工作区内、不会碰到系统文件）。" +
        "fs_write 是草稿通道：写出的文件不出现在下载卡片（.html 网页除外）；" +
        "**要交付给用户的文件（表格 / 报告 / 文档）用 export_data**——不要用它手写引用外部 CDN 的网页冒充交付物（导出物必须自包含，断网也能打开）。" +
        "写之前先用 fs_read 确认同名文件里有没有要保留的内容；本次回答用不到第二遍的中间过程不必落盘。",
      {
        type: "object",
        properties: {
          path: jsonType("string", "工作区内相对路径，如 results/summary.md"),
          content: jsonType("string", "要写入的完整内容"),
        },
        required: ["path", "content"],
      },
    ),
    spec(
      "list_schedules",
      "列出本设备的定时任务（名称 / 启用状态 / 频率 / 下次与上次运行结果）。" +
        "每一行的「频率」是已保存配置的原文。回答执行频率时只准照抄该行，不要把 cron 换算成中文，" +
        "也不要沿用对话历史里的旧频率，或把另一个任务的频率安过来。" +
        "用户问「我有哪些定时任务」「那个日报任务还在跑吗」时用它；**创建或改动任务前先列一次**，" +
        "避免重复建同一个任务，也用它的 id 去做暂停 / 恢复 / 删除。",
      { type: "object", properties: {}, required: [] },
    ),
    spec(
      "manage_schedule",
      "创建 / 暂停 / 恢复 / 删除**定时任务**（到点自动跑一次指令，结果回投到任务专属对话，不刷当前聊天）。" +
        "最佳实践：先在普通对话里试跑一轮、确认口径，再用本工具创建；预警类请带 purpose=alert（或 notifyPolicy=on_alert）。" +
        "action=create 时必填 prompt（到点要执行的完整指令）。**prompt 必须逐字照搬用户在对话里写下的原始指令**，" +
        "连【数据预警】这类标题、换行、字段、阈值都不要改动；**严禁改写、摘要、翻译、精简或换成提问句式**。" +
        "若用户已用结构化格式（如【数据预警】…）写明，直接传该段原文。" +
        "时间给 cron（5 段，如 `0 9 * * *` 每天 9 点）或 onceAt（毫秒时间戳，一次性）二者之一；可给 name 便于识别。" +
        "action=pause / resume / delete 时需要 id（先用 list_schedules 查）。" +
        "只在用户明确要求「定时 / 每天 / 每周 / 到点提醒我 / 挂预警」时才创建；创建会弹确认卡，用户批准后才生效。",
      {
        type: "object",
        properties: {
          action: jsonType("string", "create | pause | resume | delete"),
          prompt: jsonType("string", "action=create 时必填：到点要执行的完整指令。**必须逐字照搬用户在对话中写下的原始指令原文**，禁止改写/摘要/翻译/精简；用户已写【数据预警】等结构时直接传该段原文。"),
          cron: jsonType("string", "action=create 时的 5 段 cron 表达式，如 0 9 * * *"),
          onceAt: jsonType("number", "action=create 时的一次性执行时刻（毫秒时间戳）"),
          name: jsonType("string", "任务名（便于在列表里识别）"),
          mcpServers: { type: "array", description: "限定该任务可用的 MCP 服务器 id（不填则沿用对话勾选）", items: { type: "string" } },
          purpose: jsonType("string", "action=create 可选：report（周期报告）| alert（数据预警；默认仅异常推、同一会话）"),
          notifyPolicy: jsonType("string", "action=create 可选：always（每期都推）| on_alert（仅异常时推；预警建议用这个）"),
          id: jsonType("string", "action=pause / resume / delete 时的任务 id"),
        },
        required: ["action"],
      },
    ),
    spec(
      "fs_delete",
      "删除当前对话工作区里的**单个文件**（不可逆，会弹确认卡请用户确认）。" +
        "只用于清理自己写过的废弃草稿 / 中间产物，或用户明确要求删除的文件；" +
        "**交付给用户的产物（export_data 生成的表格 / 报告 / 文档）删除前先确认用户确实不再需要**。" +
        "一次只删一个文件（目录要用 fs_glob + 多次调用）；路径含 .. 或盘符一律被拒绝，" +
        "写绝对路径时会被限定在工作区内（不会碰到系统文件）。" +
        "工作区有文件数上限，写满时先清理不用的中间文件，而不是放弃写入。",
      {
        type: "object",
        properties: {
          path: jsonType("string", "工作区内相对路径，如 results/draft.md"),
        },
        required: ["path"],
      },
    ),
    spec(
      "fs_read",
      "读取工作区文件内容（fs_write 写入或被卸载的工具结果）。" +
        "文件较长时用 offset/limit 按行分段读，不要一次整读。",
      {
        type: "object",
        properties: {
          path: jsonType("string", "工作区内相对路径"),
          offset: jsonType("number", "起始行号（从 0 起，默认 0）"),
          limit: jsonType("number", "最多读取多少行（默认整读）"),
        },
        required: ["path"],
      },
    ),
    spec(
      "fs_glob",
      "按路径模式匹配工作区文件（只匹配文件名，不查内容）。用于不知道确切文件名时先定位文件。",
      {
        type: "object",
        properties: {
          pattern: jsonType("string", "匹配模式，如 **/*.md、results/*.txt、*.json（** 跨目录，* 不跨目录）"),
          limit: jsonType("number", "最多返回多少个文件（默认 200）"),
        },
        required: ["pattern"],
      },
    ),
    spec(
      "fs_grep",
      "按正则检索工作区文件内容。三种模式：content（回「路径:行号:命中行」，默认）、files（只回命中文件名）、count（只回每个文件的命中数）。",
      {
        type: "object",
        properties: {
          pattern: jsonType("string", "正则表达式"),
          mode: jsonType("string", "files | content | count（默认 content）"),
          glob: jsonType("string", "可选：先用该模式过滤文件（如 *.md）再检索"),
          maxMatches: jsonType("number", "最多返回多少条命中（默认 200，上限 2000）"),
        },
        required: ["pattern"],
      },
    ),
    spec("fs_edit", "精确替换工作区文件中的一段内容（old_string 必须在文件中唯一）。", {
      type: "object",
      properties: {
        path: jsonType("string", "工作区内相对路径"),
        old_string: jsonType("string", "要被替换的原文（必须唯一命中）"),
        new_string: jsonType("string", "替换后的内容"),
      },
      required: ["path", "old_string", "new_string"],
    }),
    spec("fs_ls", "列出当前对话工作区里的全部文件与大小。", {
      type: "object",
      properties: {},
    }),
    spec(
      "write_todos",
      "写入/更新任务计划（全量替换）。多步任务（≥2 次工具调用或明显分阶段）必须先调用本工具列出步骤，" +
        "并随推进更新状态：pending → in_progress → completed/cancelled。同一时刻只保留一条 in_progress。" +
        "某步做完就立刻标 completed，不要等到最后一批改。给出最终回答前再核对一遍，不要把已做完的步骤留在 pending 或 in_progress。单步问答可省略。",
      {
        type: "object",
        properties: {
          todos: {
            type: "array",
            description: "完整计划列表（每次调用全量替换）",
            items: {
              type: "object",
              properties: {
                content: jsonType("string", `步骤描述（≤${MAX_TODO_CHARS} 字）`),
                status: jsonType("string", "pending | in_progress | completed | cancelled"),
              },
              required: ["content", "status"],
            },
          },
        },
        required: ["todos"],
      },
    ),
    spec(
      "task",
      "把一个独立子任务委派给子代理执行：子代理有自己独立的上下文和工具，执行完后只回传结论摘要。" +
        "适合：会产生大量中间数据的查询（主对话只拿结论）、可并行的多个独立子任务、多步骤小任务。" +
        "不适合一步就能完成的简单查询（直接调用工具更快）。" +
        "分页列表的跨页计数不要委派，直接用 count_list_by_time。小时桶以外的汇总用 run_tool_code，不要委派翻页。" +
        "可选 subagent_type 从系统提示里的子代理类型索引中选（缺省 general-purpose）；未知类型会失败，不会退化成通用型。" +
        "子代理看不到当前对话内容，description 必须自包含：写清目标、数据范围与期望返回格式，不要用「上面那个」这类指代。" +
        "servers 只用于收窄 MCP 服务器（标识 = 工具名前缀 mcp__<服务器>__ 里的 <服务器>），在所选类型允许的范围内再限定；" +
        "内置工具（如 web_search / fetch_url / fs_*）不要填进 servers，请通过 subagent_type 选择带这些工具的类型。",
      {
        type: "object",
        properties: {
          description: jsonType("string", "自包含的子任务描述：目标、数据范围、期望返回格式（子代理看不到当前对话）"),
          subagent_type: jsonType("string", "可选：子代理类型 id，来自系统提示的子代理类型索引；不传 = general-purpose"),
          label: jsonType("string", "可选：UI 短标签，仅用于展示，不影响执行与同轮去重"),
          servers: {
            type: "array",
            description:
              "可选：只收窄 MCP 服务器（标识 = mcp__<服务器>__ 里的 <服务器>），在所选类型的 mcpServers 范围内再取交集；" +
              "留空 = 继承该类型允许的全部 MCP 工具。内置工具不要填这里，用 subagent_type 选类型。",
            items: { type: "string" },
          },
        },
        required: ["description"],
      },
    ),
    spec(
      "count_list_by_time",
      "把只返回分页明细的列表工具在服务端翻完，按整点小时计数，只把计数交回对话。" +
        "用户要跨页统计（一段时间内的合计有没有超过 N、按小时的新开始条数）时用本工具一次完成。" +
        "不要自己逐页调列表工具，也不要把翻页委派给子代理。" +
        "payload 放列表工具本来的参数（时间窗口、筛选、排序），不要自己循环翻页。" +
        "服务端沿用 payload 里已有的 index、offset、page 或 cursor；没有时写入 index 与 limit。" +
        "列表数组认 data、items、results、records、rows 等常见字段，也可以用 rowsField 指定。" +
        "结束条件认 more_data_available、has_more 或 next_cursor。单页条数有上限，调用方不用自己改页码。" +
        "返回首行 complete 为 false 表示没翻完，不能据此判断是否超过阈值。timeZone 用 IANA 名；不传则用系统提示里的用户时区（未上报时才是 UTC）。回答里的小时必须与返回的 timezone 行一致，不要改标成别的时区。above 是窗口合计的破线阈值，严格大于才算破线；各小时计数只供核对，不能用峰值代替合计。" +
        "Zoho 会话列表按 start_time 分桶。in_time 只是翻页排序，写进 timeField 也会被改成 start_time。" +
        "小时桶以外的汇总不要自己翻页，用 run_tool_code。",
      {
        type: "object",
        properties: {
          tool: jsonType("string", "MCP 工具全名"),
          payload: {
            type: "object",
            description: "该列表工具的调用参数（含时间窗口）。服务端会接着写分页字段并翻页，不要在这里循环。",
          },
          rowsField: jsonType("string", "列表数组的字段名。不传则自动识别 data、items、results、records、rows"),
          timeField: jsonType("string", "每行上的时间字段，Unix 毫秒、秒或 ISO 时间（默认 start_time）。Zoho 会话列表用 start_time，不要用 in_time。支持点路径，如 visitor.created_at"),
          idField: jsonType("string", "去重用的 id 字段（默认 id）。支持点路径"),
          timeZone: jsonType("string", "小时桶的 IANA 时区。不传则用系统提示里的用户时区"),
          above: jsonType("number", "窗口合计的破线阈值（严格大于）。不传则只回各小时计数，不判断破线"),
          maxPages: jsonType("number", `最多翻多少页（默认 ${LIST_COUNT_DEFAULT_PAGES}）`),
          deadlineMs: jsonType("number", `整次计数的墙钟上限毫秒（含重试，钳制 5000..600000，默认 ${LIST_COUNT_DEADLINE_MS || "不限"}）。超时返回 complete:false，不要用已扫页估算`),
        },
        required: ["tool", "payload"],
      },
    ),
    spec(
      "salesiq_chat_brief",
      "一次取一条 Zoho SalesIQ 会话的详情和逐句消息（服务端合并 getConversationById 与 getConversationMessages 并裁剪字段）。" +
        "有会话号、要看「这条会话讲了啥 / 访客说了什么 / 接待人是谁」时优先用它，不要分别调那两个 MCP 工具。" +
        "没有会话号时先用 mcp__zoho-salesiq__ZohoSalesIQ_getConversationsList 找到会话 id 再来取。" +
        "要单独看访客设备/反馈/内部备注时，再用对应的单个 MCP 工具。" +
        "返回空消息列表不等于访客没说过话：可能是保留策略裁剪或归档。",
      {
        type: "object",
        properties: {
          conversationId: jsonType("string", "SalesIQ 会话 id（数字字符串）"),
        },
        required: ["conversationId"],
      },
    ),
    spec(
      "run_tool_code",
      "在代码里调用只读工具，只把打印出来的聚合结果交回对话。中间页留在代码进程里，不进上下文。" +
        "适合小时桶覆盖不了的汇总（按国家、按状态等）。按小时是否超过阈值优先用 count_list_by_time，不要在代码里自己翻页。" +
        "Node 里直接 await callTool(工具全名, 参数对象)；Python 里用 call_tool(工具全名, 参数对象)。不要写 import。" +
        "只能调用只读工具。run_script 调不到 MCP，不要用它翻页。请用 print 或 console.log 打出最终数字，不要打印明细。",
      {
        type: "object",
        properties: {
          language: jsonType("string", "node / js / javascript 或 python / py"),
          code: jsonType("string", "脚本正文。Node 使用全局 callTool；Python 使用 call_tool。只打印聚合结果。"),
          timeoutMs: jsonType("number", "超时毫秒数（默认 180000，上限 600000）"),
        },
        required: ["code"],
      },
    ),
    spec(
      "run_command",
      "在终端执行一条 shell 命令（如列目录、跑脚本、装依赖、调系统命令）。" +
        "命令在**当前对话工作区**目录下运行（产物可直接用 fs_read 取回），但也能访问系统其它位置。" +
        `语法必须与运行环境匹配：${SHELL_SYNTAX_HINT}` +
        "只执行用户明确要求或明显必要的命令；不要在一条命令里做不可逆的破坏性操作（如 rm -rf）除非用户明确要求。" +
        "命令较长或需要管道时正常写；超时（默认 120s）会被判为失败。" +
        "**必须非交互**：需要确认时自行加 -y / --yes 等免交互参数（如 npm init -y、apt-get install -y）；" +
        "不要跑常驻型命令（watch / tail -f / dev server）或会等待输入的命令——stdin 已关闭，这类命令会直接失败而不是等你输入。",
      {
        type: "object",
        properties: {
          command: jsonType("string", `要执行的 shell 命令（如 ${SHELL_CMD_EXAMPLE}）`),
          timeoutMs: jsonType("number", "超时毫秒数（默认 120000，上限 600000）"),
        },
        required: ["command"],
      },
    ),
    spec(
      "run_script",
      "在工作区沙箱内执行一段脚本（如 Python / Node / Shell），用于受控的代码执行、跑测试、处理已经落盘的数据。" +
        "脚本进程调不到 MCP 或其它工具。要在代码里调只读工具，用 run_tool_code。" +
        "shell 类语言直接交给系统 shell 执行（与 run_command 同护栏：超时 / 体积上限 / 工作区沙箱）；python/node 会先写入工作区再调用解释器。" +
        `运行环境：${SHELL_SYNTAX_HINT} Node 脚本自动按代码风格选 .cjs / .mjs，require 与 import 都可用。` +
        "language 省略时会按代码形态推断（写 Node/Python 请显式写出 language 更稳）；Windows 下没有 bash/sh，请改用 shell 语法。" +
        "只执行用户明确要求的脚本；不要在脚本里做不可逆的破坏性操作（如 rm -rf）除非用户明确要求。" +
        "超时（默认 120s）会被判为失败；需要交互输入的脚本会立即失败。",
      {
        type: "object",
        properties: {
          language: jsonType("string", "脚本语言：shell / bash / sh / python / py / node / js / javascript（省略则按代码推断）"),
          code: jsonType("string", "脚本源码（多行文本）"),
          timeoutMs: jsonType("number", "超时毫秒数（默认 120000，上限 600000）"),
        },
        required: ["code"],
      },
    ),
    spec(
      "image_gen",
      "调用外部生图服务，根据文本提示词生成一张图片并写入工作区（作为可下载产物）。" +
        "需服务端配置 IMAGE_GEN_BASE_URL / IMAGE_GEN_API_KEY / IMAGE_GEN_MODEL（OpenAI 兼容 /images/generations）；未配置时返回配置指引而不报错。" +
        "生成的图片为 PNG，保存在当前对话工作区，不下发到任何外部系统。",
      {
        type: "object",
        properties: {
          prompt: jsonType("string", "图像描述提示词（越具体越好）"),
          size: jsonType("string", "图片尺寸，如 1024x1024 / 512x512（默认 1024x1024，取决于所配服务）"),
        },
        required: ["prompt"],
      },
    ),
    spec(
      "search_dingtalk_doc",
      "在企业钉钉文档中按关键词检索文档（只读）。需服务端配置 DINGTALK_CLIENT_ID / DINGTALK_CLIENT_SECRET，以及已联调的 DINGTALK_DOC_SEARCH_URL。未配置时返回指引而不报错，不会向猜测路径发请求。",
      {
        type: "object",
        properties: {
          query: jsonType("string", "检索关键词或短语"),
          limit: jsonType("number", "返回条数上限（默认 10）"),
        },
        required: ["query"],
      },
    ),
    spec(
      "request_clarification",
      // 「何时该问」的判据只在系统提示第 6 条（单一真相），这里只写「怎么问」的行为约定。
      "就当前需求向用户提问，让用户从你给的选项里选一个。一次只问一个能改变你下一步动作的关键决策。" +
        "给出 2 个以上互斥且覆盖主要可能的选项；若某个选项需要用户补充具体内容，就在它的 description 里写明这一点。" +
        "不要问你自己能查到的事实（先检索）；也不要把「要不要执行某个操作」当问题抛给用户（执行许可走系统确认卡）。" +
        "用户选定后你会收到其选择并据此继续（只回传选项标题，因此每个选项都要能独立表达清楚意思）。" +
        // few-shot：示范「问题 + 两个互斥选项」的形态，比纯文字描述更稳；占位符形态，不以真实业务场景举例（禁止写死红线）。
        "示例（仅示范结构，非真实场景）：用户话里的关键对象有两种都讲得通、且会导向不同答案的读法时，" +
        "问「你说的是哪一个？」并给两个互斥选项，如「<读法一>（它覆盖……）」「<读法二>（它覆盖……）」；" +
        "能举不出第二种读法时不要提问，直接执行。",
      {
        type: "object",
        properties: {
          question: jsonType("string", "要问的问题（一句话，说明为什么需要澄清）"),
          missing_field: jsonType("string", "缺的是哪个决策点（如「问的是谁 / 哪个范围 / 哪种口径」），界面与日志展示用"),
          why_it_matters: jsonType("string", "为什么它会影响你的答案或下一步动作（一句话）"),
          options: {
            type: "array",
            description: "选项（至少 2 个，互斥且覆盖主要可能；多余部分服务端会截断）",
            items: {
              type: "object",
              properties: {
                label: jsonType("string", "选项标题（短，用户点选的就是它；需能独立表达清楚含义）"),
                description: jsonType("string", "该选项的含义说明；需要用户补充内容的选项要在这里写明"),
              },
              required: ["label"],
            },
          },
        },
        required: ["question", "options"],
      },
    ),
    spec(
      "save_memory",
      "把用户**明确表达**过的稳定事实或偏好记下来（跨会话生效，之后每轮都能看到）。" +
        "只记用户明确说过的内容：身份、常用口径、明确提出的长期偏好等。" +
        "不要推断、不要把一次性的临时需求或本次任务细节当长期偏好来记。",
      {
        type: "object",
        properties: { text: jsonType("string", "要记住的一句话（用户明确表达的事实或偏好）") },
        required: ["text"],
      },
    ),
    spec("recall_memory", "读取当前用户的长期记忆（跨会话保留的事实与偏好）。需要确认用户此前说过什么时调用。", {
      type: "object",
      properties: {},
    }),
    spec(
      "read_skill",
      "读取某个技能（skill）的完整说明。系统提示里列出了可用技能索引；任务命中时调用本工具取全文并按步骤执行。",
      {
        type: "object",
        properties: { name: jsonType("string", "技能目录名（见系统提示中的技能索引）") },
        required: ["name"],
      },
    ),
    spec(
      "render_chart",
      "在对话内本地渲染一张图表（浏览器用 AntV 绘制，零外链、数据不出本机）。" +
        "调用前必须先通过取数工具拿到真实数据，把数据行（或图形结构）透传进来，**禁止编造数据点**。" +
        "chartType 取值：饼图 pie / 横向柱 bar / 纵向柱 column / 折线 line / 面积 area / 散点 scatter / 雷达 radar /" +
        "矩形树 treemap / 漏斗 funnel / 箱线 boxplot / 直方图 histogram / 瀑布 waterfall / 双轴 dual_axes /" +
        "桑基 sankey / 思维导图 mind_map / 组织架构 org_chart / 关系网络 network。" +
        "图形类（sankey/mind_map/org_chart/network）data 用 {nodes:[{id,label}],edges:[{source,target,label?}]}" +
        "或层级结构 {name,children:[...]}；统计图 data 用行数组。" +
        "统计图的字段映射：encode 必给 x（分类/时间字段）与 y（数值字段）；" +
        "同一 x 上有多条序列时（多条折线、多组柱、多来源对比）必须再给分组字段——折线/面积用 encode.series，柱图/饼图用 encode.color；" +
        "漏给分组字段会把同一 x 的多个数据点当成一条线连起来，画出一团乱线；" +
        "分组字段与 x 相同等于没分组，不要这样给。" +
        "标注规范：轴标题用中文写在 options.xTitle / options.yTitle（缺省时按原始字段名显示，纯英文字段名会被隐藏）；" +
        "数值单位写在 options.unit（如 \"%\"），会拼到刻度与提示框；占比结构要堆叠时给 options.stack: true；" +
        "双轴第二指标标题 options.y1Title；直方图分箱数 options.bins。" +
        "数据卫生：同一序列内字段名保持一致（不要带首尾空格），时间字段升序，序列名用可读名称。",
      {
        type: "object",
        properties: {
          title: jsonType("string", "图表标题（可选）"),
          chartType: jsonType("string", "图表族：pie/bar/column/line/area/scatter/radar/treemap/funnel/boxplot/histogram/waterfall/dual_axes/sankey/mind_map/org_chart/network"),
          data: {
            description:
              "真实数据：统计图为行对象数组；图形类为 {nodes,edges} 或 {name,children} 层级结构。禁止编造。",
            type: "array",
          },
          encode: jsonType(
            "object",
            "字段映射：{ x, y, series, color, y1 }。统计图必给 x/y；多条序列再给 series（折线/面积）或 color（柱图/饼图）",
          ),
          options: jsonType(
            "object",
            '额外选项：{ xTitle, yTitle, y1Title, unit, stack, bins }（轴标题写中文，单位如 "%"）',
          ),
        },
        required: ["chartType", "data"],
      },
    ),
    spec(
      "export_data",
      "把**真实数据**导出成可下载文件（xlsx / csv / json / md / docx / pdf / html / txt / pptx），生成后对话里会出现下载卡片，用户点一下即可拿走。" +
        "**调用必带内容**：rows / sheets / sections / charts 至少提供一项；光给 filename 或只给 title 都不行（title 只是大标题文字，不是正文）。" +
        "格式选择：表格/数据 → xlsx 或 csv；网页预览（自包含、可离线打开）→ html；文档式排版（打印/存档）→ pdf 或 docx；纯文本 → txt。" +
        "用户说「导出 / 生成 excel / 生成表格 / 生成 csv / 生成 pdf / 导出 word / 生成文档 / 下载数据 / 生成报告 / 全部放进去」时都用它；**不要**用 fs_write 写文本文件去冒充表格或文档文件。" +
        "数据必须来自工具真实返回，禁止编造；行数很多时先在数据侧聚合或筛选（pdf 上限 2000 行、docx 2 万行，其余 5 万行）。" +
        "**报告式导出（html / pdf / docx）可把图表和叙述也一并装进文件**：" +
        "把本轮回话里 render_chart 产出的图表 spec 原样放进 `charts` 数组（html 会渲染成内联 SVG，pdf 渲染成矢量图，docx 退化为数据表）；" +
        "把口径说明 / 预测 / 建议等叙述文字（markdown）放进 `sections`（字符串或字符串数组）。" +
        "可选 `kpis` 概要卡（[{ label, value, delta?, hint?, tone? }]）：仅当显式传入才渲染，工具不自动推算指标（避免编造），在 html 中以卡片网格呈现。" +
        "报告式格式**可以不带表格**：只给 sections 与 charts（不给 rows/sheets）也能成文；xlsx/csv/json/md/txt 则必须给 rows 或 sheets。" +
        "导出物由服务端合成为自包含文件（内联样式与图表）：**不要用 fs_write 手写引用外部 CDN 的网页代替本工具**——那既不出下载卡片（.html 除外），断网打开还会图表空白。" +
        "这样用户要的「表 + 图 + 结论全部进一个文件」就能满足，而不是只在聊天里出图、文件里只有表。" +
        "行数据的两种写法：行对象数组（对象的键就是表头文字，可直接用中文键名）或二维数组（第一行即表头）。" +
        "多张表用 sheets（[{ name, rows, columns? }]），单张表直接用 rows。" +
        "filename 是给用户看的文件名（含扩展名，如 用户列表.xlsx）；format 省略时按 filename 的扩展名推断，再默认 xlsx。" +
        "生成成功后：不要再用 fs_write 另存文本副本，也不要在回复里粘贴文件内容（文件本身就是交付物）。",
      {
        type: "object",
        properties: {
          filename: jsonType("string", "文件名（含扩展名，如 报表.xlsx、分析报告.html）"),
          format: jsonType("string", "csv | xlsx | json | md | docx | pdf | html | txt | pptx（省略时按 filename 扩展名推断，默认 xlsx）"),
          rows: {
            type: "array",
            description: "单张表的行数据：行对象数组（键即表头）或二维数组（第一行为表头）。报告式导出（html/pdf/docx）可省略（只给 sections/charts）",
          },
          columns: {
            type: "array",
            description: "可选：限定或重排列（行对象数组时给键名）",
            items: { type: "string" },
          },
          sheets: {
            type: "array",
            description: "可选：多张表 [{ name, rows, columns? }]（给了 sheets 就忽略 rows；只有 xlsx / docx / pdf / pptx 支持多表）",
            items: { type: "object" },
          },
          title: jsonType("string", "可选：报告标题（html / pdf / docx 的大标题）。注意：title 仅作标题文字，不能替代正文——仍需另行提供 rows / sheets / sections / charts 之一"),
          sections: {
            type: ["array", "string"],
            description: "可选：叙述段落（markdown 文本）。数组则每段一个元素；字符串则整体作为一个段落。html/pdf/docx 会渲染成标题/列表/正文，把口径说明、预测、建议等文字一并装进文件",
          },
          charts: {
            type: "array",
            description: "可选：图表数组，元素为 render_chart 产出的 ChartSpec（{ chartType, data, encode?, options?, title? }）。html/pdf 会渲染成图形，docx 退化为数据表。可选 kpis 概要卡（[{ label, value, delta?, hint?, tone? }]）仅当显式传入才渲染（工具不自动推算，避免编造指标），html 中以卡片网格呈现",
            items: { type: "object" },
          },
          kpis: {
            type: "array",
            description: "可选：KPI 概要卡数组 [{ label, value, delta?, hint?, tone? }]。label/value 必填，delta 为同比/环比提示，hint 为补充说明，tone 为涨跌色 up/down/flat（不传则按 delta 文案启发式判定）。仅显式传入才渲染，工具不自动从表格推算",
            items: { type: "object" },
          },
        },
        required: ["filename"],
      },
    ),
    spec(
      "search_knowledge",
      "检索本地知识库（已入库的文档）。用户问的是文档里才有的内容时，用它取原文片段。外部主体的公开事实不要走本工具。" +
        "没有命中只说明这次查询没有命中，换说法再查；不要用它证明经营数字不存在，也不要用通用知识代替文档原文。",
      {
        type: "object",
        properties: {
          query: jsonType("string", "检索问题或关键词（写完整问题比单词效果好）"),
          topK: jsonType("number", "返回条数（默认 5）"),
        },
        required: ["query"],
      },
    ),
    spec("knowledge_sources", "列出知识库已入库的来源与切片数（判断某类资料有没有入库时用）。", {
      type: "object",
      properties: {},
    }),
    spec(
      "record_watched_movies",
      "记录用户**看过 / 喜欢 / 不喜欢**的影片，写入本地观影画像（持久保存，供后续口味相关回答参考）。" +
        "当用户在对话里明确提到自己看过、喜欢或不喜欢某部片时调用；" +
        "每部片至少给 title，若已通过搜索工具拿到影片 id 就一并给出（id 更准确）。" +
        "只记录用户明确表达过的观影经历或偏好，不要凭猜测调用。",
      {
        type: "object",
        properties: {
          movies: {
            type: "array",
            description: "影片列表，每条至少含 title",
            items: {
              type: "object",
              properties: {
                id: jsonType("string", "影片 id（可先用搜索工具查到，优先提供）"),
                title: jsonType("string", "片名（必填）"),
                year: jsonType("number", "年份（可选）"),
                rating: jsonType("number", "用户给出的评分（可选）"),
                verdict: jsonType("string", "用户态度：like / dislike（可选；用户没表态就不要填）"),
              },
              required: ["title"],
            },
          },
        },
        required: ["movies"],
      },
    ),
    // 联网检索：问实时信息 / 站外资料时先检索，再按需抓正文。
    ...(webEnabled
      ? [
          spec(
            "web_search",
            "在公开互联网上检索，返回若干条结果的标题、链接与摘要。" +
              "句子在问外部主体的公开事实时调用本工具。自有业务数字、内部文档、角色专用数据源不要改走本工具。" +
              "某个连接器已经启用，不等于这件事的来源已经指定，也不要先用那个连接器检索专名来决定该不该联网。不要凭记忆编造。" +
              "调用失败或零命中只说明这次没拿到数据，不等于该主体在公开互联网上不存在：换说法或换语言再试，仍然没有就如实说明未查到。" +
              "需要某条结果的正文时，再用 fetch_url 打开它的链接。",
            {
              type: "object",
              properties: {
                query: jsonType("string", "检索关键词（写成完整问题或精确短语效果更好）"),
                count: jsonType("number", "最多返回多少条（默认由服务端配置决定）"),
              },
              required: ["query"],
            },
          ),
          spec(
            "fetch_url",
            "抓取某个公开网页并转成纯文本，用于读取上一步检索结果里链接的正文。" +
              "只支持公网 http/https 地址（本机与内网地址会被拒绝）。正文过长会被截断。",
            {
              type: "object",
              properties: {
                url: jsonType("string", "要抓取的完整链接（http/https）"),
              },
              required: ["url"],
            },
          ),
        ]
      : []),
    // 仅按需加载模式注入：工具 schema 已全量载入时，检索没有意义，白占一个工具位。
    ...(opts.toolSearch ? [TOOL_SEARCH_SPEC] : []),
  ];
}

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : "";
}

/**
 * 计数窗口护栏：模型偶发会把「最近 60 分钟」算成一个时点（起点=终点），
 * 让 count_list_by_time 只扫到一个小时桶、却把零长度窗口当成合法计数回灌展示。
 * 这里在调用前识别 payload 里明显的起止时间字段，发现起点≥终点（零/负长度）就返回清晰错误，
 * 让模型用正确窗口重试，而不是吐出「13:00 至 13:00」这类误导结论。
 * 只认通用时间窗字段形态（from/start/begin 配 to/end/until，且带 time/date），不碰业务词。
 */
function toWindowMillis(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) {
    const n = Number(text);
    if (!Number.isFinite(n)) return null;
    // 裸数字时间戳：秒级（< 1e12）按毫秒换算，避免与毫秒混用导致误判。
    return n < 1e12 ? n * 1000 : n;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function validateCountWindow(payload: Record<string, unknown> | undefined): string | null {
  if (!payload || typeof payload !== "object") return null;
  const startKeys = /^(.*\.)?(from|start|begin).*(time|date)$|^(.*\.)?(time|date).*(from|start|begin)$/i;
  const endKeys = /^(.*\.)?(to|end|until).*(time|date)$|^(.*\.)?(time|date).*(to|end|until)$/i;
  const starts: number[] = [];
  const ends: number[] = [];
  for (const [key, value] of Object.entries(payload)) {
    const ms = toWindowMillis(value);
    if (ms == null) continue;
    if (startKeys.test(key)) starts.push(ms);
    else if (endKeys.test(key)) ends.push(ms);
  }
  if (!starts.length || !ends.length) return null;
  const minStart = Math.min(...starts);
  const maxEnd = Math.max(...ends);
  if (minStart >= maxEnd) {
    return (
      `时间窗口起点必须早于终点（检测到零长度或负长度窗口：起点 ${new Date(minStart).toISOString()} 不早于终点 ${new Date(maxEnd).toISOString()}）。` +
      "请重新传入正确的起止时间（如终点=当前整点、起点=终点前 60 分钟），不要把起点和终点写成同一个时刻。"
    );
  }
  return null;
}

/** 扩展名归一：把同一产物的别名映射到标准格式（`.xls → xlsx`、`.htm → html`）。 */
function normalizeExportFormat(format: string): string {
  if (format === "xls") return "xlsx";
  if (format === "htm") return "html";
  return format;
}

/** 导出目标归一：format 优先，其次 filename 的扩展名，默认 xlsx；文件名清洗到工作区可用的安全集合。 */
function resolveExportTarget(
  filenameRaw: string,
  formatRaw: string,
): { name: string; format: string } | { error: string } {
  const raw = String(filenameRaw || "").trim();
  const fromName = (raw.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
  const format = normalizeExportFormat(String(formatRaw || "").trim().toLowerCase() || fromName || "xlsx");
  if (!EXPORT_FORMATS.has(format)) {
    return { error: `不支持的导出格式：${format}（支持 ${[...EXPORT_FORMATS].join(" / ")}）` };
  }
  const base =
    raw
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/^\.+/, "")
      .replace(/\.[a-z0-9]+$/i, "")
      .slice(0, MAX_EXPORT_NAME) || "export";
  return { name: `${base}.${format}`, format };
}

/** 单元格值归一：长文本截断、对象转 JSON（否则写进表格是 "[object Object]"）。 */
function cellValue(v: unknown): unknown {
  if (v == null) return "";
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return v.length > MAX_CELL_CHARS ? v.slice(0, MAX_CELL_CHARS) : v;
  try {
    const text = JSON.stringify(v);
    if (text == null) return String(v);
    return text.length > MAX_CELL_CHARS ? text.slice(0, MAX_CELL_CHARS) : text;
  } catch {
    return String(v);
  }
}

/**
 * 行数据 → 矩阵（第一行是表头）。两种输入形态：
 * - 行对象数组：键即表头（按首现顺序；给了 columns 就按 columns 先排，再追加未列出的键）；
 * - 二维数组：第一行即表头（columns 长度一致时用它覆盖首行）。
 * 刻意不接受「纯标量数组」：没有表头的表格不是可用产物，静默猜一个列名比报错更糟。
 */
function exportMatrix(raw: unknown, columns?: string[], locale?: string | null): { matrix: unknown[][] } | { error: string } {
  if (!Array.isArray(raw) || !raw.length) return { error: "缺少数据行（rows 必须是非空数组）" };
  const first = raw[0];
  if (Array.isArray(first)) {
    const matrix = raw.map((row) => (Array.isArray(row) ? row.map(cellValue) : [cellValue(row)]));
    if (columns?.length && columns.length === matrix[0]!.length) matrix[0] = columns.map((c) => translateField(c, locale));
    return { matrix };
  }
  if (first && typeof first === "object") {
    const keys: string[] = [];
    for (const row of raw) {
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      for (const key of Object.keys(row as Record<string, unknown>)) if (!keys.includes(key)) keys.push(key);
    }
    if (!keys.length) return { error: "数据行里没有任何字段（行对象至少需要一个键）" };
    const picked = columns?.filter((c) => keys.includes(c)) ?? [];
    const ordered = picked.length ? [...picked, ...keys.filter((k) => !picked.includes(k))] : keys;
    const matrix: unknown[][] = [ordered.map((key) => translateField(key, locale))];
    for (const row of raw) {
      const rec = (row && typeof row === "object" && !Array.isArray(row) ? row : {}) as Record<string, unknown>;
      matrix.push(ordered.map((key) => cellValue(rec[key])));
    }
    return { matrix };
  }
  return { error: "rows 只能是行对象数组或二维数组（第一行为表头）" };
}

/** 工作表名清洗：Excel 限制 31 字符且不允许 []:*?/\ 。 */
function exportSheetName(raw: string, index: number): string {
  const cleaned = String(raw || "")
    .replace(/[\\/?*[\]:]/g, " ")
    .trim()
    .slice(0, MAX_SHEET_NAME);
  return cleaned || `Sheet${index + 1}`;
}

/** 显示宽度（CJK 记 2）：用于估算列宽，避免中文列全被压成窄条。 */
function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1;
  }
  return width;
}

/** 生成真实 xlsx（exceljs 动态载入：只有真的导出表格时才付这份启动成本）。 */
async function buildXlsx(
  sheets: Array<{ name: string; matrix: unknown[][] }>,
): Promise<Uint8Array | { error: string }> {
  try {
    const mod = (await import("exceljs")) as unknown as { default?: unknown };
    const ExcelJS = (mod.default ?? mod) as {
      Workbook: new () => {
        addWorksheet: (name: string) => {
          addRow: (row: unknown[]) => unknown;
          getRow: (n: number) => { font: unknown };
          getColumn: (n: number) => { width: number };
          views: unknown;
        };
        xlsx: { writeBuffer: () => Promise<unknown> };
      };
    };
    const workbook = new ExcelJS.Workbook();
    sheets.forEach((sheet, index) => {
      const ws = workbook.addWorksheet(exportSheetName(sheet.name, index));
      for (const row of sheet.matrix) ws.addRow(row);
      // 表头加粗 + 冻结首行：表格产物最常见的两项可用性要求。
      ws.getRow(1).font = { bold: true };
      ws.views = [{ state: "frozen", ySplit: 1 }];
      const width = sheet.matrix[0]?.length ?? 0;
      for (let col = 1; col <= width; col += 1) {
        let max = 8;
        for (const row of sheet.matrix) {
          const text = String(row[col - 1] ?? "");
          max = Math.max(max, displayWidth(text.length > 40 ? text.slice(0, 40) : text));
        }
        ws.getColumn(col).width = Math.min(60, max + 2);
      }
    });
    const buf = (await workbook.xlsx.writeBuffer()) as ArrayBuffer;
    return new Uint8Array(buf);
  } catch (err) {
    return { error: `生成 xlsx 失败：${String((err as Error)?.message || err)}` };
  }
}

/** CSV 单元格转义（RFC 4180：含分隔符/引号/换行时加引号并把内部引号翻倍）。 */
function csvCell(v: unknown): string {
  const text = v == null ? "" : String(v);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsvText(matrix: unknown[][]): string {
  // BOM 前置：否则 Excel 打开含中文的 CSV 会按本地编码解码成乱码（Windows 上尤其明显）。
  return `${"\uFEFF"}${matrix.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

function toJsonText(matrix: unknown[][]): string {
  const head = (matrix[0] || []).map((h, i) => String(h ?? "") || `field${i + 1}`);
  const body = matrix.slice(1).map((row) => Object.fromEntries(head.map((key, i) => [key, row[i] ?? null])));
  return `${JSON.stringify(body, null, 2)}\n`;
}

function toMarkdownText(title: string, matrix: unknown[][]): string {
  const esc = (v: unknown) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const head = matrix[0] || [];
  return [
    ...(title ? [`# ${title}`, ""] : []),
    `| ${head.map(esc).join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...matrix.slice(1).map((row) => `| ${row.map(esc).join(" | ")} |`),
    "",
  ].join("\n");
}

/** 单元格文本化（pdf 用）：数字保留原样，其余转字符串（否则表格里是 "[object Object]"）。 */
function textCell(v: unknown): string | number {
  if (typeof v === "number") return v;
  if (v == null) return "";
  return String(v);
}

/** 生成自包含单文件 HTML（内联样式，浏览器可直接打开；也是「Ctrl+P 存 PDF」的零成本兜底通道）。 */
function buildHtml(title: string, matrix: unknown[][]): string {
  const esc = (v: unknown) =>
    String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const head = matrix[0] || [];
  const body = matrix.slice(1);
  // lang 按内容判定（CJK → zh-CN，否则 en）：写死会让英文导出的断行/朗读规则错位。
  const lang = /[\u3400-\u9FFF]/.test(`${title}${head.join("")}`) ? "zh-CN" : "en";
  return [
    "<!doctype html>",
    `<html lang="${lang}">`,
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${esc(title)}</title>`,
    "<style>",
    REPORT_CSS,
    "</style>",
    "</head>",
    '<body><div class="page">',
    // 没有标题就不输出 h1/hero：宁可少一个标题，也不塞用户没给过的文案。
    ...(title ? [`<header class="hero"><h1>${esc(title)}</h1></header>`] : []),
    `<section class="card"><table>` +
      `<thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>` +
      `<tbody>${body.map((row) => `<tr>${head.map((_, i) => `<td>${esc(row[i] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody>` +
    `</table></section>`,
    "</div></body>",
    "</html>",
    "",
  ].join("\n");
}

/** 生成等宽对齐的纯文本表（CJK 记 2 计算列宽，避免中文列错位）。 */
function buildTxt(title: string, matrix: unknown[][]): string {
  const head = matrix[0] || [];
  const widths = head.map((_, col) => {
    let max = 2;
    for (const row of matrix) max = Math.max(max, displayWidth(String(row[col] ?? "")));
    return Math.min(60, max);
  });
  const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - displayWidth(text)));
  const lines = matrix.map((row) => head.map((_, col) => pad(String(row[col] ?? ""), widths[col]!)).join("  ").trimEnd());
  const divider = widths.map((w) => "-".repeat(w)).join("  ");
  return [...(title ? [title, ""] : []), lines[0] ?? "", divider, ...lines.slice(1), ""].join("\n");
}

/** 生成 docx（Word）。中文由 Word 按字体名解析，**无需内嵌字体资产**。
 *  支持叙述段落(sections, markdown)与图表降级数据表(chartTables)；图表在 docx 中以数据表呈现（docx 不支持内联 SVG）。 */
async function buildDocx(
  sheets: Array<{ name: string; matrix: unknown[][] }>,
  title: string,
  sections: string[] = [],
  chartTables: Array<{ title?: string; matrix: string[][] }> = [],
): Promise<Uint8Array | { error: string }> {
  try {
    const mod = (await import("docx")) as unknown as { default?: unknown };
    const api = ((mod as Record<string, unknown>).default ?? mod) as Record<string, unknown>;
    const Document = api.Document as new (opts: unknown) => unknown;
    const Packer = api.Packer as { toBuffer: (doc: unknown) => Promise<Buffer | Uint8Array> };
    const Paragraph = api.Paragraph as new (opts: unknown) => unknown;
    const TextRun = api.TextRun as new (opts: unknown) => unknown;
    const Table = api.Table as new (opts: unknown) => unknown;
    const TableRow = api.TableRow as new (opts: unknown) => unknown;
    const TableCell = api.TableCell as new (opts: unknown) => unknown;
    // 枚举从库里取（而不是把 "Heading1"/"pct" 写成魔法字符串）：库改枚举值时不会静默失效。
    const HeadingLevel = (api.HeadingLevel ?? {}) as Record<string, string>;
    const BorderStyle = (api.BorderStyle ?? {}) as Record<string, string>;
    const WidthType = (api.WidthType ?? {}) as Record<string, string>;
    const ShadingType = (api.ShadingType ?? {}) as Record<string, string>;
    const h1 = HeadingLevel.HEADING_1 ?? "Heading1";
    const h2 = HeadingLevel.HEADING_2 ?? "Heading2";
    // 表格必须有可见网格线：docx 的 Table **只在传了 borders 时才输出 w:tblBorders**，
    // 不传的话 Word 里是无框的（与 xlsx 加粗表头、pdf lightHorizontalLines 的「表头可辨识」约定不一致）。
    const solid = () => ({ style: BorderStyle.SINGLE ?? "single", size: 4, color: "D0D5DD" });
    const makeBorders = () => ({
      top: solid(),
      bottom: solid(),
      left: solid(),
      right: solid(),
      insideHorizontal: solid(),
      insideVertical: solid(),
    });
    const children: unknown[] = [];
    const addTable = (matrix: unknown[][]) => {
      const head = matrix[0] || [];
      const rows = matrix.map(
        (row, rowIndex) =>
          new TableRow({
            children: head.map(
              (_, col) =>
                new TableCell({
                  children: [
                    new Paragraph({
                      children: [new TextRun({ text: String(row[col] ?? ""), bold: rowIndex === 0 })],
                    }),
                  ],
                  // 表头底色：与 html 的 th 底色对齐，「表头一行」在三种文档格式里都可一眼认出。
                  ...(rowIndex === 0
                    ? { shading: { type: ShadingType.CLEAR ?? "clear", fill: "F5F7FA" } }
                    : {}),
                }),
            ),
          }),
      );
      children.push(
        new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE ?? "pct" }, borders: makeBorders() }),
      );
    };
    // 叙述段落（最小 markdown → docx 段落）：标题 / 列表 / 行内加粗。
    const stripMd = (s: string) => s.replace(/\*\*/g, "").replace(/`/g, "");
    const inlineRuns = (text: string) =>
      text.split(/\*\*/).map((p, i) => new TextRun({ text: p, bold: i % 2 === 1 }));
    const addMarkdown = (md: string) => {
      for (const raw of md.replace(/\r\n/g, "\n").split("\n")) {
        const line = raw;
        if (!line.trim()) continue;
        const h = line.match(/^(#{1,4})\s+(.*)$/);
        if (h) { children.push(new Paragraph({ text: stripMd(h[2]), heading: h[1].length <= 1 ? h1 : h2 })); continue; }
        const ul = line.match(/^\s*[-*]\s+(.*)$/);
        if (ul) { children.push(new Paragraph({ text: stripMd(ul[1]), bullet: { level: 0 } })); continue; }
        const ol = line.match(/^\s*\d+\.\s+(.*)$/);
        if (ol) { children.push(new Paragraph({ text: stripMd(ol[1]), bullet: { level: 0 } })); continue; }
        children.push(new Paragraph({ children: inlineRuns(line) }));
      }
    };
    if (title) children.push(new Paragraph({ text: title, heading: h1 }));
    for (const sec of sections) addMarkdown(sec);
    sheets.forEach((sheet, index) => {
      if (sheets.length > 1) children.push(new Paragraph({ text: sheet.name, heading: h2 }));
      else if (!title && !sections.length && index === 0) children.push(new Paragraph({ text: sheet.name, heading: h1 }));
      addTable(sheet.matrix);
    });
    for (const ct of chartTables) {
      if (ct.title) children.push(new Paragraph({ text: ct.title, heading: h2 }));
      children.push(new Paragraph({ text: "（该图型在 PDF / HTML 中以图形呈现，此处以数据表呈现）", italics: true }));
      if (ct.matrix.length) addTable(ct.matrix);
    }
    const buf = await Packer.toBuffer(new Document({ sections: [{ children }] }));
    return new Uint8Array(buf as unknown as ArrayBuffer);
  } catch (err) {
    return { error: `生成 docx 失败：${String((err as Error)?.message || err)}` };
  }
}

/**
 * pdfmake 实例（字体与访问策略是**全局状态**，只初始化一次）。
 * 缓存 Promise 而非实例：并发首次导出时也只初始化一次，不会重复 `import` 与 `setFonts`。
 */
let pdfMakeInit: Promise<Record<string, unknown> | null> | null = null;

function loadPdfMake(): Promise<Record<string, unknown> | null> {
  pdfMakeInit ??= (async () => {
    if (!existsSync(PDF_FONT_FILE)) return null;
    const mod = (await import("pdfmake")) as unknown as { default?: unknown };
    const pdfmake = ((mod as Record<string, unknown>).default ?? mod) as Record<string, unknown>;
    // 最小权限：本地读取只放行字体目录（用 relative 判定，避免 "/a/fonts" 前缀误匹配 "/a/fonts-evil"）；
    // 外部 URL 一律拒绝——我们只生成文本/表格，本就不需要拉取任何外部资源。
    (pdfmake.setLocalAccessPolicy as (cb: (p: string) => boolean) => void)((p: string) => {
      try {
        const rel = relative(EXPORT_FONT_DIR, resolvePath(String(p)));
        return Boolean(rel) && !rel.startsWith("..") && !isAbsolute(rel);
      } catch {
        return false;
      }
    });
    (pdfmake.setUrlAccessPolicy as (cb: (url: string) => boolean) => void)(() => false);
    (pdfmake.setFonts as (fonts: unknown) => void)({
      [PDF_FONT_NAME]: {
        normal: PDF_FONT_FILE,
        bold: PDF_FONT_FILE,
        italics: PDF_FONT_FILE,
        bolditalics: PDF_FONT_FILE,
      },
    });
    return pdfmake;
  })().catch(() => null);
  return pdfMakeInit;
}

/** 生成 PDF（pdfmake + 内嵌中文字体；字体资产缺失时如实报错，绝不产出中文空白的 PDF）。
 *  支持叙述段落(sections)、图表内联 SVG(chartSvgs)与降级数据表(chartTables)；
 *  SVG 优先，若 pdfmake 的 SVG 解析不支持某图则整体降级为数据表，保证内容不丢。 */
async function buildPdf(
  sheets: Array<{ name: string; matrix: unknown[][] }>,
  title: string,
  sections: string[] = [],
  chartSvgs: string[] = [],
  chartTables: Array<{ title?: string; matrix: string[][] }> = [],
): Promise<Uint8Array | { error: string }> {
  if (!existsSync(PDF_FONT_FILE)) {
    return { error: "PDF 字体资产缺失（assets/fonts/NotoSansSC-Regular.otf），无法生成中文 PDF；请改用 docx 或 html 导出" };
  }
  const pdfmake = await loadPdfMake();
  if (!pdfmake) return { error: "无法加载 PDF 生成器（pdfmake）" };
  const stripMd = (s: string) => s.replace(/\*\*/g, "").replace(/`/g, "");
  const inlineNodes = (text: string) =>
    text.split(/\*\*/).map((p, i) => (i % 2 === 1 ? { text: p, bold: true } : { text: p }));
  const pushMarkdown = (content: unknown[], md: string) => {
    for (const line of md.replace(/\r\n/g, "\n").split("\n")) {
      if (!line.trim()) continue;
      const h = line.match(/^(#{1,4})\s+(.*)$/);
      if (h) { content.push({ text: stripMd(h[2]), fontSize: h[1].length <= 1 ? 15 : 13, bold: true, margin: [0, h[1].length <= 1 ? 10 : 6, 0, 4] }); continue; }
      const ul = line.match(/^\s*[-*]\s+(.*)$/);
      if (ul) { content.push({ ul: [{ text: stripMd(ul[1]) }] }); continue; }
      const ol = line.match(/^\s*\d+\.\s+(.*)$/);
      if (ol) { content.push({ ol: [{ text: stripMd(ol[1]) }] }); continue; }
      content.push({ text: inlineNodes(line), margin: [0, 2, 0, 2] });
    }
  };
  const pushChartTables = (content: unknown[]) => {
    for (const ct of chartTables) {
      if (ct.title) content.push({ text: ct.title, fontSize: 13, bold: true, margin: [0, 10, 0, 4] });
      content.push({ text: "（该图型在 HTML 中以图形呈现，此处以数据表呈现）", italics: true, fontSize: 9, margin: [0, 0, 0, 4] });
      if (ct.matrix.length) content.push({ table: { headerRows: 1, body: ct.matrix.map((r) => r.map((c) => ({ text: c }))) }, layout: "lightHorizontalLines" });
    }
  };
  const makeDef = (content: unknown[]) => ({
    content,
    defaultStyle: { font: PDF_FONT_NAME, fontSize: 10 },
    pageSize: "A4" as const,
    pageMargins: [36, 36, 36, 36],
  });
  const render = async (content: unknown[]) => {
    const doc = (pdfmake.createPdf as (def: unknown) => { getBuffer: () => Promise<Buffer> })(makeDef(content));
    return new Uint8Array(await doc.getBuffer());
  };
  const base: unknown[] = [];
  if (title) base.push({ text: title, fontSize: 16, bold: true, margin: [0, 0, 0, 10] });
  for (const sec of sections) pushMarkdown(base, sec);
  sheets.forEach((sheet, index) => {
    if (sheets.length > 1) base.push({ text: sheet.name, fontSize: 13, bold: true, margin: [0, index ? 12 : 0, 0, 6] });
    base.push({ table: { headerRows: 1, body: sheet.matrix.map((row) => row.map(textCell)) }, layout: "lightHorizontalLines" });
  });
  try {
    // 优先：图表以内联 SVG 呈现。
    const svgContent = chartSvgs.length
      ? base.concat(chartSvgs.map((svg) => ({ svg, width: 520, margin: [0, 6, 0, 12] } as unknown)))
      : base;
    try {
      return await render(svgContent);
    } catch {
      // SVG 解析失败（pdfmake 对部分 SVG 属性支持有限）：降级为数据表，保证内容不丢。
      const safe = base.concat();
      pushChartTables(safe);
      return await render(safe);
    }
  } catch (err) {
    return { error: `生成 pdf 失败：${String((err as Error)?.message || err)}` };
  }
}

/**
 * pptx 导出（additive）：只把标题 + 表格编排成「页面计划」——纯函数、无依赖、可单测。
 * sections/charts 不额外产页；无标题也不编造文案（title 原样落 ""，由生成器决定是否写字）。
 */
export type PptxSlidePlan =
  | { kind: "title"; title: string }
  | { kind: "table"; name: string; matrix: unknown[][] };

export interface PptxPlan {
  slides: PptxSlidePlan[];
}

export function buildPptxPlan({
  title,
  built,
}: {
  title: string;
  built: Array<{ name: string; matrix: unknown[][] }>;
}): PptxPlan {
  return {
    slides: [
      { kind: "title" as const, title: title || "" },
      ...built.map((s) => ({ kind: "table" as const, name: s.name, matrix: s.matrix })),
    ],
  };
}

/** pptx 生成器签名：成功返回字节，失败返回 error（不抛穿）。 */
export type PptxBuilder = (plan: PptxPlan) => Promise<Uint8Array | { error: string }>;

/** 测试注入 seam：默认 null（走真实默认 builder）；传 null 复位。 */
let pptxBuilderForTest: PptxBuilder | null = null;
export function setPptxBuilderForTest(fn: PptxBuilder | null): void {
  pptxBuilderForTest = fn;
}

/** 当前生效的 pptx 生成器：测试注入优先，否则默认。 */
function pptxBuilder(): PptxBuilder {
  return pptxBuilderForTest ?? buildPptxDefault;
}

/** 默认 pptx 生成器：变量 specifier 动态导入 pptxgenjs（仿 rag/parsers.ts:46-55），失败返回 error。 */
async function buildPptxDefault(plan: PptxPlan): Promise<Uint8Array | { error: string }> {
  try {
    const specifier = "pptxgenjs";
    const mod = (await import(specifier)) as unknown as { default?: unknown } & Record<string, unknown>;
    const PptxGenJS = (mod.default ?? mod) as new () => {
      addSlide: () => {
        addText: (text: string, opts?: Record<string, unknown>) => unknown;
        addTable: (rows: unknown[][], opts?: Record<string, unknown>) => unknown;
      };
      write: (opts: { outputType: string }) => Promise<unknown>;
    };
    const pptx = new PptxGenJS();
    for (const slide of plan.slides) {
      const page = pptx.addSlide();
      if (slide.kind === "title") {
        // 无标题不写占位文字：宁可空白标题页，也不编造用户没给过的文案。
        if (slide.title) {
          page.addText(slide.title, { x: 0.5, y: 2.5, w: 9, h: 1, fontSize: 32, bold: true, align: "center" });
        }
        continue;
      }
      // 每表一页：表名 + addTable（复用 cellValue 做长文本截断与对象文本化）。
      if (slide.name) page.addText(slide.name, { x: 0.5, y: 0.4, w: 9, h: 0.6, fontSize: 20, bold: true });
      const rows = slide.matrix.map((row) => row.map((cell) => ({ text: String(cellValue(cell)) })));
      if (rows.length) page.addTable(rows, { x: 0.5, y: 1.2, w: 9 });
    }
    const buf = (await pptx.write({ outputType: "nodebuffer" })) as unknown as Uint8Array;
    return new Uint8Array(buf);
  } catch (err) {
    return { error: `生成 pptx 失败：${String((err as Error)?.message || err)}` };
  }
}

/**
 * 执行内置工具；不是内置工具返回 null（交回 MCP 通道）。
 * `conversationId` 用于工作区隔离与 todos 落库；
 * `namespace` 用于知识库按角色隔离（默认 "generic"，由调用方按当前角色传入，不暴露给模型）。
 */
/** 护栏：模型常把用户写好的结构化预警规格（【数据预警】/数据源/异常条件）改写成短版，丢字段/阈值/窗口。
 * 若来源对话里用户原文带这些标记，返回该句原文，供 manage_schedule 创建时兜底。 */
const ALERT_MARKER_RE = /【数据预警】|数据源\s*[:：]|异常条件\s*[:：]/;
async function verbatimAlertSpecFromConversation(conversationId: string): Promise<string | null> {
  try {
    const doc = await getConversation(conversationId);
    const msgs = (doc?.messages || []) as Array<{ role?: string; text?: string }>;
    // 从近到远找最近一条带标记的用户原文（即用户写好的完整规格）
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m?.role === "user" && ALERT_MARKER_RE.test(String(m.text || ""))) {
        const t = String(m.text || "").trim();
        if (t) return t;
      }
    }
  } catch {
    /* 取不到就信任模型传入的 prompt */
  }
  return null;
}

export async function execBuiltin(
  name: string,
  argsJson: string,
  conversationId: string,
  namespace = "generic",
  ownerKey?: string,
  signal?: AbortSignal,
  hooks?: BuiltinHooks,
  timeZone?: string,
  locale?: string,
): Promise<BuiltinOutcome | null> {
  const args = safeJsonParse(argsJson);
  switch (name) {
    case "fs_write": {
      const result = fsWrite(conversationId, str(args, "path"), str(args, "content"));
      if ("error" in result) return { ok: false, text: `写入失败：${result.error}` };
      // HTML 是「可直接打开的成品」：与 export_data 同待遇下发下载卡片（产物交付三段一体），
      // 堵住「模型用 fs_write 交付 → 文件写了、用户拿不到」的断链（§11.1 #2）。
      // 扩展名是协议级判定，无业务词；前端 isHtmlArtifact 识别 .html 自动带预览按钮，零前端改动。
      // 其余扩展名维持草稿语义（不出卡片）。
      if (/\.html?$/i.test(result.path)) {
        const fileName = result.path.split("/").pop() || result.path;
        return {
          ok: true,
          // 外链检测：手写 HTML 引用 CDN 时回灌软提示，引导改用 export_data 合成自包含文件（不硬拦）。
          text:
            `已写入 ${result.path}（${result.bytes} 字节），已作为下载卡片显示在对话中。` +
            externalRefHint(str(args, "content")),
          artifact: { path: result.path, name: fileName, bytes: result.bytes, mime: mimeOf(result.path) },
        };
      }
      return { ok: true, text: `已写入 ${result.path}（${result.bytes} 字节）` };
    }
    case "list_schedules": {
      if (!ownerKey) return { ok: false, text: "无法列出定时任务：缺少用户标识" };
      const list = await listSchedules(ownerKey);
      if (!list.length) return { ok: true, text: "（当前没有定时任务）" };
      return {
        ok: true,
        text: `${list.map((s) => formatScheduleListLine(s)).join("\n")}\n${SCHEDULE_LIST_FREQUENCY_RULE}`,
      };
    }
    case "manage_schedule": {
      const action = str(args, "action");
      if (!action) return { ok: false, text: "manage_schedule 需要 action" };
      if (!ownerKey) return { ok: false, text: "无法管理定时任务：缺少用户标识" };
      if (action === "create") {
        let prompt = str(args, "prompt").trim();
        if (!prompt) return { ok: false, text: "创建定时任务需要 prompt（到点要执行的指令）" };
        // 护栏：模型可能把用户写好的结构化规格改写成短版。若来源对话里用户原文带告警标记、
        // 而模型传入的 prompt 既不含该标记、也不含原文开头，则兜底用用户那句原文，保住完整规格。
        if (conversationId) {
          const verbatim = await verbatimAlertSpecFromConversation(conversationId);
          if (verbatim && !ALERT_MARKER_RE.test(prompt) && !prompt.includes(verbatim.slice(0, 10))) {
            prompt = verbatim;
          }
        }
        const result = await createScheduleTask({
          ownerKey,
          prompt,
          name: str(args, "name").trim() || undefined,
          cron: str(args, "cron").trim() || undefined,
          ...(args.onceAt != null ? { onceAt: Number(args.onceAt) } : {}),
          ...(Array.isArray(args.mcpServers) ? { mcpServers: args.mcpServers.map(String) } : {}),
          ...(pickPurpose(args.purpose) ? { purpose: pickPurpose(args.purpose)! } : {}),
          ...(args.notifyPolicy != null && String(args.notifyPolicy).trim() !== ""
            ? { notifyPolicy: pickNotifyPolicy(args.notifyPolicy) }
            : {}),
          // 沿用当前对话的角色；结果回投到任务专属对话（与 HTTP 建任务同一实现，不会刷屏当前聊天）
          sourceConversationId: conversationId,
        });
        if (!result.ok) return { ok: false, text: `创建失败：${result.error}` };
        return {
          ok: true,
          text:
            `已创建定时任务 ${result.schedule.id}（${result.schedule.name || "未命名"}）。` +
            `执行时间：${result.schedule.cron ? `cron ${result.schedule.cron}` : result.schedule.onceAt ? new Date(result.schedule.onceAt).toLocaleString("zh-CN") : "未设置"}；` +
            `结果会回投到任务专属对话，不会塞进当前聊天。`,
        };
      }
      // 先校验 action 本身：否则未知 action 会掉进下面的「需要 id」分支，
      // 报出「explode 需要 id」这种误导文案（「不支持的 action」永远不可达）。
      if (action !== "pause" && action !== "resume" && action !== "delete") {
        return { ok: false, text: `不支持的 action：${action}（支持 create / pause / resume / delete）` };
      }
      const id = str(args, "id").trim();
      if (!id) return { ok: false, text: `${action} 需要 id（可用 list_schedules 查看）` };
      if (action === "pause" || action === "resume") {
        const updated = await patchSchedule(id, ownerKey, { enabled: action === "resume" });
        if (!updated) return { ok: false, text: `定时任务不存在：${id}` };
        return { ok: true, text: `已${action === "pause" ? "暂停" : "恢复"}定时任务 ${id}` };
      }
      if (action === "delete") {
        const removed = await deleteSchedule(id, ownerKey);
        if (!removed) return { ok: false, text: `定时任务不存在：${id}` };
        return { ok: true, text: `已删除定时任务 ${id}（任务不可恢复；已产生的结果会话会保留）` };
      }
      return { ok: false, text: `不支持的 action：${action}` };
    }
    case "fs_delete": {
      const result = fsDelete(conversationId, str(args, "path"));
      if ("error" in result) return { ok: false, text: `删除失败：${result.error}` };
      return {
        ok: true,
        text: `已删除 ${result.path}（释放 ${result.bytes} 字节）。该操作不可撤销——如误删，需重新生成该文件。`,
      };
    }
    case "fs_read": {
      const paging =
        args.offset != null || args.limit != null
          ? { offset: Number(args.offset) || 0, limit: Number(args.limit) || undefined }
          : {};
      const result = fsRead(conversationId, str(args, "path"), paging);
      if ("error" in result) return { ok: false, text: `读取失败：${result.error}` };
      return { ok: true, text: result.content };
    }
    case "fs_glob": {
      const pattern = str(args, "pattern").trim();
      if (!pattern) return { ok: false, text: "fs_glob 需要 pattern" };
      const result = fsGlob(conversationId, pattern, Number(args.limit) || 200);
      if ("error" in result) return { ok: false, text: `匹配失败：${result.error}` };
      if (!result.files.length) return { ok: true, text: `（没有匹配「${pattern}」的文件）` };
      const shown = result.files.map((file) => `${file.path}（${file.bytes} 字节）`).join("\n");
      const tail = result.total > result.files.length ? `\n…（仅列出前 ${result.files.length} 个）` : "";
      return { ok: true, text: `${shown}${tail}` };
    }
    case "fs_grep": {
      const pattern = str(args, "pattern");
      const modeRaw = String(args.mode || "content").trim();
      const mode = modeRaw === "files" || modeRaw === "count" ? modeRaw : "content";
      const result = fsGrep(conversationId, pattern, {
        mode,
        ...(args.glob ? { glob: String(args.glob) } : {}),
        ...(args.maxMatches ? { maxMatches: Number(args.maxMatches) } : {}),
      });
      if ("error" in result) return { ok: false, text: `检索失败：${result.error}` };
      if (!result.files.length) return { ok: true, text: `（没有命中「${pattern}」的文件）` };
      if (mode === "files") {
        return { ok: true, text: result.files.join("\n") };
      }
      if (mode === "count") {
        return {
          ok: true,
          text: result.counts.map((item) => `${item.path}：${item.count} 处`).join("\n"),
        };
      }
      const body = result.hits.map((hit) => `${hit.path}:${hit.line}:${hit.text}`).join("\n");
      const tail = result.truncated ? "\n…（命中过多已截断，请缩小范围或改用 files/count 模式）" : "";
      return { ok: true, text: `${body}${tail}` };
    }
    case "fs_edit": {
      const result = fsEdit(conversationId, str(args, "path"), str(args, "old_string"), str(args, "new_string"));
      if ("error" in result) return { ok: false, text: `编辑失败：${result.error}` };
      return { ok: true, text: `已更新 ${result.path}${result.note ? `（${result.note}）` : ""}` };
    }
    case "fs_ls": {
      const files = fsList(conversationId);
      if (!files.length) return { ok: true, text: "（工作区为空）" };
      return {
        ok: true,
        text: files.map((file) => `${file.path}（${file.bytes} 字节）`).join("\n"),
      };
    }
    case "run_tool_code": {
      if (!hooks?.callTool) return { ok: false, text: "run_tool_code 只能在对话循环里执行" };
      const code = str(args, "code");
      const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 180_000, 1_000), 600_000);
      const cwd = conversationFsRoot(conversationId);
      try {
        mkdirSync(cwd, { recursive: true });
      } catch (err) {
        console.warn(`[builtins] 代码工作目录不可用，退回系统临时目录：${String((err as Error)?.message || err)}`);
      }
      // 工作目录不可用时退回临时目录，**不要退回 process.cwd()**——那是服务端目录，
      // 相对路径读写（含 .env 这类凭据文件）会直接落到里面。
      const safeCwd = existsSync(cwd) ? cwd : tmpdir();
      return runToolCode({
        language: str(args, "language"),
        code,
        cwd: safeCwd,
        timeoutMs,
        signal,
        callTool: hooks.callTool,
      });
    }
    case "run_command": {
      const command = str(args, "command").trim();
      if (!command) return { ok: false, text: "run_command 需要 command" };
      const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || RUN_TIMEOUT_MS, 1_000), 600_000);
      const cwd = conversationFsRoot(conversationId);
      // 工作区目录可能尚未创建（本场对话还没写过文件）；exec 的 cwd 不存在会直接 ENOENT，
      // 表现为「所有命令都失败」，与「环境无 shell」难以区分。先确保目录存在。
      try {
        mkdirSync(cwd, { recursive: true });
      } catch (err) {
        console.warn(`[builtins] 工作区目录不可用，命令将在系统临时目录执行：${String((err as Error)?.message || err)}`);
      }
      const safeCwd = existsSync(cwd) ? cwd : tmpdir();
      const out = await runShell(command, { cwd: safeCwd, timeoutMs });
      return out;
    }
    // 交付物护栏对齐（docs/DELIVERABLE_GUARDRAILS.md §1 原则 2/4）：
    // run_script 只透传原始执行输出（runShell），不包裹任何编造文案；缺 code 即如实报错。
    case "run_script": {
      const requestedLanguage = str(args, "language").trim().toLowerCase();
      const code = str(args, "code");
      if (!code.trim()) return { ok: false, text: "run_script 需要 code" };
      // 漏写 language 时按代码形态推断，而不是一律当 shell（实测整段 JS 被当成 cmd 执行）。
      const language = requestedLanguage || inferRunScriptLanguage(code);
      // 显式写了 language 却与代码语法不符时，在写文件/起解释器前给可操作提示（对齐 run_tool_code 的预检）。
      if (requestedLanguage) {
        const mismatch = detectRunScriptLanguageMismatch(requestedLanguage, code);
        if (mismatch) return { ok: false, text: mismatch };
      }
      const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || RUN_TIMEOUT_MS, 1_000), 600_000);
      const cwd = conversationFsRoot(conversationId);
      try {
        mkdirSync(cwd, { recursive: true });
      } catch (err) {
        console.warn(`[builtins] 工作区目录不可用，脚本将在系统临时目录执行：${String((err as Error)?.message || err)}`);
      }
      const safeCwd = existsSync(cwd) ? cwd : tmpdir();
      // Windows 没有 bash/sh：把 bash 源码原样交给 cmd.exe 只会得到一串转义错误，直接给替代方案。
      if (IS_WINDOWS && (language === "bash" || language === "sh")) {
        return {
          ok: false,
          text:
            "当前服务端是 Windows，没有 bash/sh。请把 language 改成 shell 并使用 cmd.exe 语法（dir / type / findstr / cd /d），" +
            "或先用 fs_write 写 .ps1 文件再执行 powershell -NoProfile -File <文件>。",
        };
      }
      // shell 类语言直接交给系统 shell 执行（与 run_command 同底座，复用超时 / 体积护栏）。
      if (language === "shell" || language === "bash" || language === "sh") {
        return runShell(code, { cwd: safeCwd, timeoutMs });
      }
      // 其余语言：落盘到工作区沙箱后由对应解释器执行（路径受 safePath 约束，不会越界）。
      let ext: string;
      let isPython = false;
      if (language === "python" || language === "py") {
        ext = ".py";
        isPython = true;
      } else if (language === "node" || language === "js" || language === "javascript") {
        // 工作区在 type=module 的包下，.js 会按 ESM 执行；require 代码必须落到 .cjs。
        ext = nodeScriptExtension(code);
      } else {
        return { ok: false, text: `不支持的 run_script 语言：${language}（支持：shell/bash/sh、python/py、node/js/javascript）` };
      }
      const relName = `script_${Date.now()}${ext}`;
      const written = fsWrite(conversationId, relName, code);
      if ("error" in written) return { ok: false, text: `脚本写入失败：${written.error}` };
      const runner = isPython ? `python "${relName}"` : `node "${relName}"`;
      return runShell(runner, { cwd: safeCwd, timeoutMs });
    }
    // 交付物护栏对齐（docs/DELIVERABLE_GUARDRAILS.md §1 原则 1）：
    // 自包含零外链——远端 url 取到本地再落盘（fsWriteBinary），交付物不含外部链接；
    // 优先 b64_json 内联字节，绝不把外部 URL 透传给用户。缺 prompt 即如实报错。
    case "image_gen": {
      const prompt = str(args, "prompt").trim();
      if (!prompt) return { ok: false, text: "image_gen 需要 prompt" };
      const baseUrl = process.env.IMAGE_GEN_BASE_URL;
      const apiKey = process.env.IMAGE_GEN_API_KEY;
      const model = process.env.IMAGE_GEN_MODEL;
      if (!baseUrl || !apiKey || !model) {
        return {
          ok: false,
          text: "image_gen 未配置：服务端需设置 IMAGE_GEN_BASE_URL / IMAGE_GEN_API_KEY / IMAGE_GEN_MODEL（OpenAI 兼容 /images/generations）后启用。",
        };
      }
      const size = str(args, "size").trim() || "1024x1024";
      // 去水印：OpenAI 兼容生图服务（智谱）支持 watermark_enabled=false 关闭显式/隐式水印。
      // 默认 false（去水印）；设 true 保留。注意：智谱要求账号先在控制台签署免责声明，
      // 未签时该参数被静默忽略（返回 200 但水印仍在）——这是服务方策略，代码侧无法绕过。
      const watermarkEnabled = (process.env.IMAGE_GEN_WATERMARK || "false").toLowerCase() !== "false";
      try {
        const resp = await fetch(`${baseUrl.replace(/\/+$/, "")}/images/generations`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            prompt,
            n: 1,
            size,
            response_format: "b64_json",
            watermark_enabled: !watermarkEnabled,
          }),
          signal: AbortSignal.timeout(120_000),
        });
        if (!resp.ok) return { ok: false, text: `image_gen 请求失败：HTTP ${resp.status}` };
        const data = (await resp.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
        const item = data.data?.[0];
        if (!item) return { ok: false, text: "image_gen 返回为空" };
        let bytes: Buffer;
        if (item.b64_json) bytes = Buffer.from(item.b64_json, "base64");
        else if (item.url) {
          // 远端返回的地址同样属于不可信输入：过 SSRF 闸门后再取字节，避免拿服务端去打内网。
          const target = new URL(item.url);
          const blocked = await checkFetchTarget(target);
          if (blocked) return { ok: false, text: `image_gen 返回地址不可用：${blocked}` };
          // 闸门只校验首跳：用 redirect:"error" 让 3xx 直接失败，杜绝「校验公网地址、跟重定向打内网」的绕过。
          // 生图服务返回的图片直链首跳即 200（智谱实测），不需要跟随重定向。超时独立设，避免慢响应挂住整轮。
          const imgResp = await fetch(target.toString(), {
            redirect: "error",
            signal: AbortSignal.timeout(60_000),
          });
          if (!imgResp.ok) return { ok: false, text: `image_gen 图片下载失败：HTTP ${imgResp.status}` };
          bytes = Buffer.from(await imgResp.arrayBuffer());
        }
        else return { ok: false, text: "image_gen 返回格式无法解析（既无 b64_json 也无 url）" };
        // 服务端实际返回可能是 JPEG / PNG / WebP（智谱 cogview 系列即使带 response_format=b64_json
        // 也常返回 JPEG 字节）。按魔数判真实格式再定扩展名，避免把 JPEG 存成 .png 导致下载后格式标注错。
        const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
        const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
        const isWebp =
          bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
          bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
        // 识别不出就如实报错，不静默按 .png 落盘——否则非图片字节会以 image/png 交付，前端显示成坏图。
        if (!isJpeg && !isPng && !isWebp) {
          return { ok: false, text: "image_gen 返回内容不是可识别的图片（JPEG/PNG/WebP），已拒绝落盘" };
        }
        const ext = isJpeg ? ".jpg" : isPng ? ".png" : ".webp";
        const fileName = `image_${Date.now()}${ext}`;
        const written = fsWriteBinary(conversationId, fileName, bytes);
        if ("error" in written) return { ok: false, text: `图片写入失败：${written.error}` };
        return {
          ok: true,
          text: `已生成图片（${bytes.length} 字节），保存于工作区 ${fileName}，已作为下载卡片显示。`,
          artifact: { path: written.path, name: fileName, bytes: written.bytes, mime: mimeOf(written.path) },
        };
      } catch (err) {
        return { ok: false, text: `image_gen 调用异常：${String((err as Error)?.message || err)}` };
      }
    }
    case "search_dingtalk_doc": {
      const query = str(args, "query").trim();
      if (!query) return { ok: false, text: "search_dingtalk_doc 需要 query" };
      const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 50);
      const result = await searchDingtalkDoc(query, limit);
      return { ok: result.ok, text: result.text };
    }
    case "save_memory": {
      const text = str(args, "text").trim();
      if (!text) return { ok: false, text: "save_memory 需要 text" };
      if (!ownerKey) return { ok: false, text: "无法记录长期记忆：缺少用户标识" };
      const item = addMemory(text, ownerKey);
      if (!item) return { ok: false, text: "未能记录（内容为空或超过长度上限）" };
      // OWASP ASI04 记忆投毒：长期记忆会被无条件拼进后续每一轮的系统提示，
      // 「谁/哪次会话/写了什么」必须留痕——污染一次能影响之后很久的每一轮决策。
      appendAudit({
        decision: "memory_write",
        conversationId,
        ...(ownerKey ? { ownerKey } : {}),
        tool: "save_memory",
        level: "write",
        argsSummary: [{ key: "text", value: item.text.slice(0, 60) }],
      });
      return { ok: true, text: `已记住：${item.text}` };
    }
    case "recall_memory": {
      const items = listMemory(ownerKey);
      if (!items.length) return { ok: true, text: "（当前没有长期记忆）" };
      return { ok: true, text: items.map((item) => `- ${item.text}`).join("\n") };
    }
    case "request_clarification": {
      const result = validateClarification(args);
      if (!result.ok) return { ok: false, text: `澄清失败：${result.error}` };
      // 真正的挂起由 chat 循环完成（要下发事件并等待用户应答）。
      return { ok: true, text: "", clarification: result.value };
    }
    case "read_skill": {
      const name = str(args, "name");
      const content = readSkill(name);
      if (!content) {
        const disabled = listSkillCatalog().some((skill) => skill.dir === name && !skill.enabled);
        return { ok: false, text: disabled ? `技能已禁用：${name}` : `技能不存在：${name}` };
      }
      return { ok: true, text: content };
    }
    case "render_chart": {
      // 统一输出 schema 校验：chartType 受支持 + data 形态正确（fail-closed，非法即回灌模型）。
      const chartCheck = validateChartArgs(args);
      if (!chartCheck.ok) return { ok: false, text: chartCheck.error };
      const { chartType, data: validatedData } = chartCheck.value;
      // 模型偶尔把结构化参数当 JSON 字符串传（双重编码）：宽容解析，省掉一轮无谓重试。
      const asJson = (v: unknown): unknown => {
        if (typeof v !== "string") return v;
        try {
          return JSON.parse(v);
        } catch {
          return v;
        }
      };
      const MAX_ROWS = 5000;
      const data = Array.isArray(validatedData) ? validatedData.slice(0, MAX_ROWS) : validatedData;
      const title = str(args, "title") || undefined;
      const encRaw = asJson(args.encode);
      const optRaw = asJson(args.options);
      const encode =
        encRaw && typeof encRaw === "object" ? (encRaw as Record<string, string>) : undefined;
      const options =
        optRaw && typeof optRaw === "object" ? (optRaw as Record<string, unknown>) : undefined;
      return {
        ok: true,
        text: `已生成图表（${title || chartType}），将在对话内本地渲染。`,
        chart: { title, chartType, data, encode, options },
      };
    }
    case "export_data": {
      const target = resolveExportTarget(str(args, "filename"), str(args, "format"));
      if ("error" in target) return { ok: false, text: `导出失败：${target.error}` };
      const title = str(args, "title");
      // 叙述段落（markdown）：支持字符串或字符串数组；供 html/pdf/docx 一并渲染。
      const sectionsRaw = args.sections;
      const sections: string[] = Array.isArray(sectionsRaw)
        ? sectionsRaw.map((s) => String(s)).filter((s) => s.trim())
        : typeof sectionsRaw === "string" && sectionsRaw.trim()
          ? [sectionsRaw]
          : [];
      // 图表（复用 render_chart 产出的 ChartSpec）：支持的类型烘焙成内联 SVG，其余降级为数据表。
      const chartsRaw = args.charts;
      const charts: ChartSpec[] = Array.isArray(chartsRaw) ? chartsRaw.filter(isChartSpecLike) : [];
      // KPI 概要卡（可选）：模型显式传入才渲染，工具不自动从表格推算（避免编造指标）。
      const kpisRaw = (args as Record<string, unknown>).kpis;
      // 涨跌色只认契约里的三个字面量：模型传别的词（或拼错）时按「未传」处理，交给 report 按 delta 文案启发式判定，
      // 既不把非法值塞进渲染层，也不因为一个可选装饰字段让整次导出失败。
      const isKpiTone = (v: unknown): v is ReportKpi["tone"] => v === "up" || v === "down" || v === "flat";
      const kpis: ReportKpi[] = Array.isArray(kpisRaw)
        ? kpisRaw
            .filter(
              (k) =>
                k && typeof k === "object" &&
                typeof (k as Record<string, unknown>).label === "string" &&
                typeof (k as Record<string, unknown>).value === "string",
            )
            .map((k) => {
              const o = k as Record<string, unknown>;
              return {
                label: String(o.label),
                value: String(o.value),
                delta: o.delta != null ? String(o.delta) : undefined,
                hint: o.hint != null ? String(o.hint) : undefined,
                tone: isKpiTone(o.tone) ? o.tone : undefined,
              };
            })
        : [];
      // 表格输入检测：rows/sheets 任一非空才算「有表格」。数据格式的载体就是表格，仍必填；
      // 报告式格式允许零表格——只给叙述与图表也能成文（§11 断链点：原实现无条件兜底
      // {rows: args.rows}，模型想交付「无明细表的报告」会被「缺少数据行」拒绝）。
      const hasTableInput =
        (Array.isArray(args.sheets) && args.sheets.length > 0) ||
        (Array.isArray(args.rows) && args.rows.length > 0);
      if (!hasTableInput && !REPORT_EXPORT_FORMATS.has(target.format)) {
        return { ok: false, text: "导出失败：缺少数据行（rows 必须是非空数组）" };
      }
      if (!hasTableInput && !sections.length && !charts.length) {
        return { ok: false, text: "导出失败：缺少内容（rows/sheets、sections、charts 至少提供一项）" };
      }
      // 单表（rows）与多表（sheets）统一成 sheets 列表处理，后续只维护一条路径；零表格时为空列表。
      const rawSheets: unknown[] = hasTableInput
        ? Array.isArray(args.sheets) && args.sheets.length
          ? args.sheets
          : [{ name: title, rows: args.rows, columns: args.columns }]
        : [];
      const built: Array<{ name: string; matrix: unknown[][] }> = [];
      let totalRows = 0;
      for (const raw of rawSheets) {
        const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const matrix = exportMatrix(
          rec.rows,
          Array.isArray(rec.columns) ? rec.columns.map((x) => String(x)) : undefined,
          locale,
        );
        if ("error" in matrix) return { ok: false, text: `导出失败：${matrix.error}` };
        totalRows += Math.max(0, matrix.matrix.length - 1);
        built.push({
          name: str(rec, "name") || title || target.name.replace(/\.[a-z0-9]+$/i, ""),
          matrix: matrix.matrix,
        });
      }
      // 分格式行数上限：PDF/docx 的页数会随行数膨胀，单独收紧（超限时引导改用 xlsx）。
      const rowLimit = MAX_EXPORT_ROWS_BY_FORMAT[target.format] ?? MAX_EXPORT_ROWS;
      if (totalRows > rowLimit) {
        const hint = rowLimit < MAX_EXPORT_ROWS ? "，建议改用 xlsx 导出" : "";
        return {
          ok: false,
          text: `导出失败：数据行过多（${totalRows} 行，${target.format} 上限 ${rowLimit}）${hint}。请先聚合或筛选后再导出，或分批导出。`,
        };
      }
      // 多表只有 xlsx/docx/pdf 能承载：散成多个文件会让「一次导出」变成多张卡片，语义更差，故明确拒绝而不是静默只导第一张。
      if (built.length > 1 && !MULTI_SHEET_FORMATS.has(target.format)) {
        return {
          ok: false,
          text: `导出失败：多张表只能用 ${[...MULTI_SHEET_FORMATS].join(" / ")}（当前 format=${target.format}）。请改用 .xlsx，或把多张表合并成一张。`,
        };
      }
      let written: { path: string; bytes: number } | { error: string };
      if (target.format === "xlsx") {
        const bytes = await buildXlsx(built);
        if ("error" in bytes) return { ok: false, text: bytes.error };
        written = fsWriteBinary(conversationId, target.name, bytes);
      } else if (target.format === "docx") {
        const bytes = await buildDocx(built, title, sections, chartFallbackTables(charts));
        if ("error" in bytes) return { ok: false, text: bytes.error };
        written = fsWriteBinary(conversationId, target.name, bytes);
      } else if (target.format === "pdf") {
        const bytes = await buildPdf(built, title, sections, chartSvgs(charts), chartFallbackTables(charts));
        if ("error" in bytes) return { ok: false, text: bytes.error };
        written = fsWriteBinary(conversationId, target.name, bytes);
      } else if (target.format === "pptx") {
        // additive：标题页 + 每表一页；sections/charts 不额外产页（由 buildPptxPlan 决定）。
        const bytes = await pptxBuilder()(buildPptxPlan({ title, built }));
        if ("error" in bytes) return { ok: false, text: bytes.error };
        written = fsWriteBinary(conversationId, target.name, bytes);
      } else {
        // matrix 惰性取用：报告式零表格时 built 为空，只有数据格式与「无叙述无图表的 html」会取——
        // 两类都已被前置校验保证有表格，! 断言安全。
        const text =
          target.format === "csv"
            ? toCsvText(built[0]!.matrix)
            : target.format === "json"
              ? toJsonText(built[0]!.matrix)
              : target.format === "html"
                ? (sections.length || charts.length
                    ? buildHtmlReport({ title, sections, tables: built, charts, kpis })
                    : buildHtml(title, built[0]!.matrix))
                : target.format === "txt"
                  ? buildTxt(title, built[0]!.matrix)
                  : toMarkdownText(title, built[0]!.matrix);
        written = fsWrite(conversationId, target.name, text);
      }
      if ("error" in written) {
        const hint = TEXT_EXPORT_FORMATS.has(target.format)
          ? "（文本格式单文件上限 256KB：数据量较大时请改用 xlsx 导出）"
          : "";
        return { ok: false, text: `导出失败：${written.error}${hint}` };
      }
      const fileName = written.path.split("/").pop() || written.path;
      const detail = built
        .map((sheet) => `${sheet.name}（${Math.max(0, sheet.matrix.length - 1)} 行）`)
        .join("、");
      // 形态摘要随内容自适应：零表格的报告报「叙述段数 + 图表张数」，而不是在空表上取列数（会崩）。
      const shape = built.length
        ? `${totalRows} 行 × ${built[0]!.matrix[0]?.length ?? 0} 列${built.length > 1 ? `；工作表：${detail}` : ""}`
        : `${sections.length} 段叙述${charts.length ? ` + ${charts.length} 张图表` : ""}`;
      return {
        ok: true,
        text:
          `已生成可下载文件：${written.path}（${written.bytes} 字节，${shape}）。` +
          "它已作为下载卡片显示在对话中；不要在回复里粘贴文件内容，也不要再用 fs_write 另存副本。",
        artifact: { path: written.path, name: fileName, bytes: written.bytes, mime: mimeOf(written.path) },
      };
    }
    case "search_knowledge": {
      const query = str(args, "query").trim();
      if (!query) return { ok: false, text: "search_knowledge 需要 query" };
      const topK = Math.min(Math.max(Number(args.topK) || 5, 1), 20);
      const hits = await ragSearch(query, topK, namespace, { ownerKey, role: namespace });
      // 同 web_search：零命中不算接地证据，否则「库里查不到」会被拿来支撑事实性结论。
      if (!hits.length) {
        return {
          ok: false,
          text: "（这次知识库检索没有命中，本轮没有拿到可用的数据。换个说法再查；不要据此断定资料里没有这件事，也不要拿它证明经营数字不存在）",
        };
      }
      return {
        ok: true,
        text: hits
          .map((h, i) => `[${i + 1}] ${h.title}（来源：${h.source}，相关度 ${h.score}）\n${h.text}`)
          .join("\n\n"),
      };
    }
    case "knowledge_sources": {
      const sources = ragSources(namespace, { ownerKey, role: namespace });
      if (!sources.length) return { ok: true, text: "（知识库为空：先用 build-rag-index 入库）" };
      return {
        ok: true,
        text: sources.map((s) => `${s.source}（${s.title}，${s.chunks} 切片）`).join("\n"),
      };
    }
    case "web_search": {
      const query = str(args, "query").trim();
      if (!query) return { ok: false, text: "web_search 需要 query" };
      const outcome = await webSearch(query, Number(args.count) || undefined);
      if (!outcome.ok) return { ok: false, text: outcome.error };
      // 零命中 = 本轮没有拿到可用数据，与「调用失败」同属「没有证据」：必须走 ok:false，
      // 否则会被 chat.ts 记成接地证据，护栏放行「这个主体网上不存在」这类无支撑结论。
      // 文案仍保留可操作指引，但不引导模型据此下「该来源没有该结果」的事实结论。
      if (!outcome.hits.length) {
        return {
          ok: false,
          text: "（这次公开检索没有命中，本轮没有拿到可用的外部数据。换个说法或换语言再查；仍然没有，就如实说明未查到，不要据此断定该主体不存在，也不要改用别的数据源换一个主体）",
        };
      }
      const body = outcome.hits
        .map((hit, i) => {
          const meta = [hit.source, hit.publishedAt].filter(Boolean).join(" · ");
          return `[${i + 1}] ${hit.title}\n${hit.url}${meta ? `\n${meta}` : ""}\n${hit.snippet}`;
        })
        .join("\n\n");
      return {
        ok: true,
        text: `检索到 ${outcome.hits.length} 条结果（来源：${outcome.provider}）：\n\n${body}`,
      };
    }
    case "fetch_url": {
      const url = str(args, "url").trim();
      if (!url) return { ok: false, text: "fetch_url 需要 url" };
      const page = await fetchPage(url, { signal });
      if (!page.ok) return { ok: false, text: page.error };
      const head = [page.title ? `# ${page.title}` : "", page.url].filter(Boolean).join("\n");
      const tail = page.truncated ? "\n…（正文过长已截断，可换更具体的链接）" : "";
      return { ok: true, text: `${head}\n\n${page.text}${tail}` };
    }
    case "write_todos": {
      const result = validateTodos(args.todos);
      if (!result.ok) return { ok: false, text: `计划写入失败：${result.error}` };
      await setConversationTodos(conversationId, result.value).catch((err) => {
        console.warn(`[builtins] write_todos 落库失败（前端可能已回显但库未写入）：${String((err as Error)?.message || err)}`);
      });
      const done = result.value.filter((item) => item.status === "completed").length;
      return {
        ok: true,
        text: `计划已更新：共 ${result.value.length} 步，已完成 ${done}。`,
        todos: result.value,
      };
    }
    case "record_watched_movies": {
      if (!ownerKey) return { ok: false, text: "无法记录观影偏好：缺少用户标识" };
      const raw = Array.isArray(args.movies) ? args.movies : [];
      // 显式标注元素类型：否则 spread 条件对象会把 verdict 拓宽成 string，调用 setFeedback 时类型不匹配。
      const items: Array<{ id: string; title: string; year?: number; rating?: number; verdict?: "like" | "dislike" }> = raw
        .map((entry) => {
          const rec = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
          const title = String(rec.title || "").trim();
          // 先归一为 string 再收窄：rec 是 Record<string, unknown>，字面量比较无法收窄索引签名。
          const rawVerdict = String(rec.verdict || "");
          const verdict: "like" | "dislike" | undefined =
            rawVerdict === "like" || rawVerdict === "dislike" ? rawVerdict : undefined;
          return {
            // id 缺失时用片名兜底：保证历史仍能记录（代价是可能与 id 形态的同一部片重复，去重口径由画像层负责）。
            id: String(rec.id || "").trim() || title,
            title,
            ...(Number(rec.year) ? { year: Number(rec.year) } : {}),
            ...(Number(rec.rating) ? { rating: Number(rec.rating) } : {}),
            ...(verdict ? { verdict } : {}),
          };
        })
        .filter((item) => item.title);
      if (!items.length) return { ok: false, text: "record_watched_movies 至少需要一条含 title 的记录" };
      await addHistory(
        ownerKey,
        items.map((item) => ({
          id: item.id,
          title: item.title,
          ...(item.year ? { year: item.year } : {}),
          ...(item.rating ? { rating: item.rating } : {}),
          source: "chat" as const,
        })),
      );
      const withVerdict = items.filter((item) => item.verdict);
      for (const item of withVerdict) {
        await setFeedback(ownerKey, { id: item.id, title: item.title, verdict: item.verdict! });
      }
      return {
        ok: true,
        text: `已记录 ${items.length} 部影片${withVerdict.length ? `（其中 ${withVerdict.length} 部带偏好态度）` : ""}，后续推荐会参考。`,
      };
    }
    case "count_list_by_time": {
      const windowError = validateCountWindow(args.payload as Record<string, unknown> | undefined);
      if (windowError) return { ok: false, text: windowError };
      const toolName = str(args, "tool").trim();
      if (!toolName) {
        return { ok: false, text: "count_list_by_time 需要 tool（MCP 工具全名）" };
      }
      const admitError = hooks?.admitMcp?.(toolName);
      if (admitError) return { ok: false, text: admitError };
      const rawArgs = args.payload;
      if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
        return { ok: false, text: "count_list_by_time 需要 payload（列表工具的调用参数，含时间窗口；不要自己翻 index）" };
      }
      const aboveRaw = args.above;
      const above = aboveRaw == null || aboveRaw === "" ? undefined : Number(aboveRaw);
      // 墙钟上限：模型可按需传 deadlineMs（钳制到 5s..10min），缺省用 LIST_COUNT_DEADLINE_MS。
      // 换成绝对时间戳，countListWithRetries 的所有重试共享同一截止点。
      const deadlineRaw = args.deadlineMs == null || args.deadlineMs === "" ? NaN : Number(args.deadlineMs);
      const deadlineMs = Number.isFinite(deadlineRaw) && deadlineRaw > 0
        ? Math.min(600_000, Math.max(5_000, deadlineRaw))
        : LIST_COUNT_DEADLINE_MS;
      const deadlineAt = deadlineMs > 0 ? Date.now() + deadlineMs : undefined;
      const parts = mcpToolParts(toolName);
      const withDefaults = parts
        ? applyPathDefaults(
            rawArgs as Record<string, unknown>,
            pathDefaultsForTool(getServer(parts.serverId)?.pathDefaults, parts.tool),
          )
        : (rawArgs as Record<string, unknown>);
      const base = ensureConversationStartTime(toolName, prepareListArgs(toolName, withDefaults));
      const rowsField = str(args, "rowsField").trim();
      const timeField = conversationCountTimeField(toolName, str(args, "timeField"));
      const report = await countListWithRetries(
        {
          arguments: base,
          timeField,
          ...(/getConversationsList/i.test(toolName) && timeField !== "start_time"
            ? { fallbackTimeField: "start_time" }
            : {}),
          idField: str(args, "idField").trim() || "id",
          timeZone: resolveCountTimeZone(str(args, "timeZone"), timeZone),
          ...(rowsField ? { rowsField } : {}),
          pageLimit: pageLimitForTool(toolName),
          ...(above != null ? { above } : {}),
          maxPages: Number(args.maxPages) || LIST_COUNT_DEFAULT_PAGES,
          ...(deadlineAt != null ? { deadlineAt } : {}),
        },
        (pageArgs) => callMcpTool(toolName, pageArgs, signal),
        signal,
      );
      attachHourFile(conversationId, report);
      return { ok: report.ok, text: formatCountReport(report) };
    }
    case "salesiq_chat_brief": {
      const convId = str(args, "conversationId").trim();
      if (!convId) return { ok: false, text: "salesiq_chat_brief 需要 conversationId（SalesIQ 会话 id）" };
      const cfg = getServer("zoho-salesiq");
      if (!cfg) return { ok: false, text: "zoho-salesiq 未配置：会话简报不可用" };
      const detailName = "mcp__zoho-salesiq__ZohoSalesIQ_getConversationById";
      const msgName = "mcp__zoho-salesiq__ZohoSalesIQ_getConversationMessages";
      // 内置工具代调 MCP 同样要过作用域闸：hub 按工具名全局查找，不看本对话启用了哪些连接器。
      const detailRefusal = hooks?.admitMcp?.(detailName);
      if (detailRefusal) return { ok: false, text: detailRefusal };
      const msgRefusal = hooks?.admitMcp?.(msgName);
      if (msgRefusal) return { ok: false, text: msgRefusal };
      // 两个接口的 path_variables 分属两族（详情 screenname+conversation_id、消息 portalid+id），
      // 会话 id 键按【各自】schema 发现（实测共用一次发现必挂），portalid 等由 pathDefaults 逐工具注入。
      const detailPv: Record<string, string> = {};
      for (const key of conversationIdKeys(findMcpToolSchema(detailName))) detailPv[key] = convId;
      const detail = await callMcpTool(
        detailName,
        applyPathDefaults({ path_variables: { ...detailPv } }, pathDefaultsForTool(cfg.pathDefaults, "ZohoSalesIQ_getConversationById")),
        signal,
      );
      if (detail.isError) return { ok: false, text: `取会话详情失败：${detail.text.slice(0, 600)}` };
      const msgPv: Record<string, string> = {};
      for (const key of conversationIdKeys(findMcpToolSchema(msgName))) msgPv[key] = convId;
      const msgs = await callMcpTool(
        msgName,
        applyPathDefaults(
          { path_variables: { ...msgPv }, query_params: { from: "top", limit: 100 } },
          pathDefaultsForTool(cfg.pathDefaults, "ZohoSalesIQ_getConversationMessages"),
        ),
        signal,
      );
      return {
        ok: true,
        text: composeChatBrief(detail.text, msgs.text, { conversationId: convId, messagesError: msgs.isError }),
      };
    }
    default:
      return null;
  }
}

/** 每期覆盖这一份。按时间戳另存会在几次预警后写满工作区上限，计数结果里就只剩文件错误。 */
export const HOUR_COUNT_FILE = "results/hour-counts.tsv";

export function writeHourCountFile(
  conversationId: string,
  body: string,
): { path: string; bytes: number } | { error: string } {
  for (const item of fsList(conversationId)) {
    if (/^results\/hour-counts-\d+\.tsv$/.test(item.path)) fsDelete(conversationId, item.path);
  }
  return fsWrite(conversationId, HOUR_COUNT_FILE, body);
}

function attachHourFile(conversationId: string, report: CountListReport): void {
  if (!report.complete || !report.hours.length) return;
  const body = [
    `# complete: true`,
    "hour\tcount",
    ...report.hours.map((item) => `${item.hour}\t${item.count}`),
  ].join("\n");
  const written = writeHourCountFile(conversationId, `${body}\n`);
  if ("error" in written) report.fileError = written.error;
  else report.file = written.path;
}
