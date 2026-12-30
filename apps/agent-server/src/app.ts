import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import type { ApiErrorPayload, ChartSpec, LocalizedToken, TodoItem } from "@bx/shared";
import { cors } from "hono/cors";
import { compress } from "hono/compress";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { config, listModels } from "./config.js";
import { answerConfirmation } from "./confirm.js";
import { connect, disconnect, listStatuses, reload } from "./mcp/hub.js";
import {
  connectorSlot,
  deleteServer,
  getServer,
  isRemovableCustomConnector,
  loadServers,
  toPublic,
  buildCustomHttpConnector,
  upsertServer,
  validateServerInput,
  type McpServerConfig,
} from "./mcp/config.js";
import { ensureSession, SESSION_COOKIE, touchSession, type Session } from "./session.js";
import { normalizeTimeZone } from "./list-count.js";
import { ensureDefaultOwnerSeeded, resolveOwner } from "./owner.js";
import { addMemory, clearMemory, listMemory, removeMemory } from "./memory.js";
import { appendAudit, listAuditEvents, type AuditDecision } from "./audit.js";
import { incCounter, renderPrometheus } from "./process-metrics.js";
import { listRunEvals, recordRunEval, summarizeEval } from "./eval-online.js";
import { exportRunOtlp } from "./otlp.js";
import { listAnomalies, observeRun } from "./anomaly.js";
import { verifyMemoryIntegrity } from "./memory.js";
import { autonomyFor } from "./autonomy.js";
import { verifyProvenance } from "./mcp/provenance.js";
import { OUTPUT_SCHEMAS } from "./output-schema.js";
import {
  addConversationReadGrant,
  appendUserTurnIfMissing,
  clearContext,
  conversationOwnedBy,
  clearConversation,
  createConversation,
  deleteConversation,
  getConversation,
  getConversationMeta,
  listConversations,
  listEnabledMcpServers,
  patchConversation,
  enqueuePending,
  dequeuePending,
  pullMcpServerFromAllConversations,
  pullSkillFromAllConversations,
  duplicateConversation,
  getFullConversation,
  loadArchivedMessages,
  renderConversationMarkdown,
  reorderConversations,
  resolveConversation,
  upsertMessages,
  SNAPSHOT_STEP_RESULT_CAP,
  SNAPSHOT_STEP_ARGS_CAP,
  capTail,
  type ConversationMeta,
  type ConversationPatch,
  type PendingMessage,
  type StoredMessage,
} from "./conversations.js";
import {
  chatStream,
  cancelSubagent,
  cancelSubagentsOfConversation,
  modelAvailabilityNotice,
  modelAvailabilityStatus,
  type ModelAvailabilityStatus,
} from "./chat.js";
import {
  createLocalSkill,
  deleteLocalSkill,
  extractSkillMdFromZip,
  importLocalSkillText,
  listEnabledSkillDirs,
  listSelectableSkillMetas,
  listSkillCatalog,
  readSkillDocument,
  setSkillEnabled,
  updateLocalSkill,
} from "./skills.js";
import { invalidateSubagentCache, listSubagentTypes } from "./subagents.js";
import { hasRole } from "./roles.js";
import {
  cancelTask,
  countRunningForOwner,
  detachTask,
  finishTask,
  finalTextOf,
  followTask,
  getLastTaskSummary,
  getRetainedTask,
  getRunningTask,
  isTaskRunning,
  loadTaskForResume,
  publishTaskEvent,
  replayRecord,
  startTask,
  type ChatTask,
} from "./chat-tasks.js";
import { fsList, fsRead, fsRemoveConversation, fsResolve, fsStat, mimeOf } from "./fs-store.js";
import {
  appendRunTrace,
  findRunTrace,
  getRelease,
  listRunTraces,
  listSpanTraces,
  newRunId,
  type RunStatus,
  type RunTrace,
} from "./trace.js";
import { buildMetrics } from "./metrics.js";
import { summarizeCost } from "./cost.js";
import { hitRateLimit } from "./rate-limit.js";
import { checkAdminToken } from "./admin-gate.js";
import { checkFetchTarget, FETCH_DNS_FAILED } from "./web-search.js";
import {
  garbledTextReason,
  getSchedule,
  kickScheduleLoop,
  listSchedules,
  patchSchedule,
  pruneRunsOfConversation,
  registerActiveScheduleRun,
  requestScheduleRun,
  restartSchedule,
  consumeRestart,
  startScheduleLoop,
  unregisterActiveScheduleRun,
  validateTiming,
  type ChatSchedule,
  type ScheduleNotifyOn,
  type ScheduleRunMode,
} from "./schedules.js";
import { isMongoUnavailableError, reportMongoFailure, STORAGE_UNAVAILABLE } from "./db.js";
import {
  createRunConversation,
  createScheduleTask,
  createTaskConversation,
  deleteScheduleWithRuns,
  knownMcpIds,
  knownSkillDirs,
  pickNotifyOn,
  recordScheduleRun,
  scheduleConversationTitle,
} from "./schedule-service.js";
import {
  commitAlertDataResumedNotice,
  commitAlertFailureNotice,
  commitAlertStaleNotice,
  decideAlertDelivery,
  decideAlertFailure,
  deliveryArmPurpose,
  needsArmNotice,
  CONCLUSION_GAP,
  CONCLUSION_GAP_AFTER_TOOLS,
  parseAlertMarker,
  pickNotifyPolicy,
  pickPurpose,
  SCHEDULE_ALERT_GUIDE,
  SCHEDULE_ALLOWED_BUILTINS,
  SCHEDULE_DENIED_BUILTINS,
  unattendedDenySentence,
  scheduleFinishedStatus,
  shouldDeliverScheduleResult,
  type ScheduleNotifyPolicy,
  type SchedulePurpose,
} from "./schedule-alert.js";
import {
  deleteChannel,
  getChannel,
  loadChannels,
  toPublic as toPublicChannel,
  upsertChannel,
  validateChannelInput,
  type NotifyChannelInput,
} from "./notify/channels.js";
import {
  buildScheduleConfigDelivery,
  buildScheduleDelivery,
  buildScheduleToggleDelivery,
  deliverToChannels,
  scheduleConfigChanged,
  scheduleRunFacts,
  scheduleStatusSentence,
  taskAsksScheduleStatus,
  upcomingScheduleRunAt,
} from "./notify/deliver.js";
import { MAX_AT_ONCE, getUploadImage, saveUpload } from "./uploads.js";

const COOKIE = SESSION_COOKIE;

// 会话中间件写入的上下文变量类型声明，使 c.set("session") / c.get("session") 类型安全。
declare module "hono" {
  interface ContextVariableMap {
    session: Session;
    /** 设备 owner 标识（轻量归属隔离）：同一中间件解析，守卫函数按它过滤。 */
    owner: string;
  }
}

/**
 * 对话级并发保护由 chat-tasks 注册表承担（异步任务底座）：
 * 同一对话同时只允许一条流在写 context —— 第二个请求返回 409，由前端转入待发队列。
 * 不同对话互不影响，可真正并行。
 */
// 单条用户输入上限（字符）：超出直接截断，避免超长输入打爆模型上下文。
const MAX_INPUT_LEN = Math.max(1, Number(process.env.CHAT_MAX_INPUT_LEN || 8000));
// 入口限流（0 = 关闭）：每 owner 每分钟发起对话次数 + 每 owner 并发运行中的对话任务数。
const RATE_STREAM_PER_MIN = Math.max(0, Number(process.env.RATE_LIMIT_STREAM_PER_MIN ?? 20));
const RATE_CONCURRENT_PER_OWNER = Math.max(0, Number(process.env.RATE_LIMIT_CONCURRENT_PER_OWNER ?? 3));
/**
 * 全局配置端点（`/chat/*` 之外）的保护。
 * `AGENT_ADMIN_TOKEN` 未配置 = 不启用（默认，等同改动前的行为）；配置后这些端点必须带
 * `x-admin-token`。配套限流（0 = 关闭）压住「reload 反复 spawn 子进程」这类昂贵操作。
 */
const ADMIN_TOKEN = String(process.env.AGENT_ADMIN_TOKEN || "").trim();
/** 内网部署确实要接私网 MCP 时设 MCP_CUSTOM_ALLOW_PRIVATE=on。 */
function customMcpAllowsPrivate(): boolean {
  return /^(1|on|true|yes)$/i.test(String(process.env.MCP_CUSTOM_ALLOW_PRIVATE || "").trim());
}
const RATE_ADMIN_PER_MIN = Math.max(0, Number(process.env.RATE_LIMIT_ADMIN_PER_MIN ?? 30));
/**
 * 定时任务（无人值守）的工具轮次预算，默认比交互式宽一倍：
 * 监测类任务要「翻 schema → 找表 → 反复取数 → 出图 → 写结论」，14 轮常常在出结论前就被截断，
 * 结果是一轮跑完却没有收尾文本。交互式有人盯着可以追问，无人值守只能靠预算给够。
 */
const SCHEDULE_MAX_TOOL_ROUNDS = Math.max(1, Number(process.env.MCP_SCHEDULE_MAX_TOOL_ROUNDS || 28));

/** 服务端兜底落库时重建步骤所需的最小事件形状（兼容旧事件缺 executed）。 */
type StepRebuildEvent = {
  type: string;
  id?: string;
  name?: string;
  server?: string;
  args?: string;
  ok?: boolean;
  executed?: boolean;
  text?: string;
};
type RebuiltStep = {
  id?: string;
  name: string;
  status: string;
  server?: string;
  args?: string;
  result?: string;
};

/** 与前端 toStored 同口径：未执行=refused，无结果=interrupted，失败=error，成功=ok。 */
export function rebuildStepsFromEvents(events: readonly StepRebuildEvent[]): RebuiltStep[] {
  const toolResults = new Map<string, { ok: boolean; executed: boolean; text?: string }>();
  for (const event of events) {
    if (event.type === "tool_result" && event.id) {
      toolResults.set(event.id, { ok: event.ok === true, executed: event.executed !== false, text: event.text });
    }
  }
  return events
    .filter((event) => event.type === "tool_call")
    .map((event) => {
      const res = event.id ? toolResults.get(event.id) : undefined;
      const status = !res ? "interrupted" : res.executed === false ? "refused" : res.ok === false ? "error" : "ok";
      const result = res?.text ? capTail(res.text, SNAPSHOT_STEP_RESULT_CAP) : undefined;
      const args = event.args ? capTail(event.args, SNAPSHOT_STEP_ARGS_CAP) : undefined;
      return {
        ...(event.id ? { id: event.id } : {}),
        name: event.name || "",
        status,
        ...(event.server ? { server: event.server } : {}),
        ...(args ? { args } : {}),
        ...(result ? { result } : {}),
      };
    });
}

/**
 * 无人值守任务的执行指引（通用流程语，不含任何业务词）。
 * 两个坑都来自「同一个对话被反复跑」这个形态：
 *   ① 上下文里有上一期的完整结论时，模型会直接复用旧数字、连数据源都不再查（监测任务等于没监测）；
 *   ② 结论全靠图表承载时，IM 推送渲染不了图，推过去只剩一句「以上为完整监测结果」。
 * 走系统提示的动态后缀注入（不进用户可见历史，也不污染稳定前缀/不影响 prompt cache）。
 */
const SCHEDULE_UNATTENDED_DENY = unattendedDenySentence();

const SCHEDULE_TASK_GUIDE =
  "本次是定时任务的新一期运行，请遵守两条：\n" +
  "1) 必须从数据源重新取数，不得沿用本对话历史轮次的结论、数字或图表数据；\n" +
  "2) 结论要能独立阅读，并且放在正文最前面：给出本次取数的口径、数据时间范围与关键结果（图表只作补充——推送/通知里不一定看得到图）。" +
  "若本期用 count_list_by_time 取了完整小时计数，时间窗口、当前数量、阈值三行由服务端按 hours 段写在正文前面，与预警同一格式，不要再写一遍。" +
  "任务名、状态、触发方式和时间由通知另附，正文不要再写一遍。" +
  "图仍要用 render_chart 工具出（图在对话里看得到），但不要在正文里写图片链接或图片占位符。\n" +
  SCHEDULE_UNATTENDED_DENY;

/** 预警任务只保留「重新取数」；出图/导出会污染 [SPIKE]/[NORMAL]/[NO_DATA] 协议（见 SCHEDULE_ALERT_GUIDE）。 */
const SCHEDULE_ALERT_TASK_GUIDE =
  "本次是定时预警检查的新一期运行：必须从数据源重新取数，不得沿用本对话历史轮次的结论或数字。\n" +
  SCHEDULE_UNATTENDED_DENY +
  " 预警检查也不允许 render_chart、export_data。";

/**
 * 断线续传的收口语（跨进程）：补齐内容之后如实说明「这一轮已经不在了」。
 * 措辞刻意把两件事分开讲——**已产出的一字不丢**（都补发了），**未完成的不会自动继续**（不假装）。
 */
const TASK_INTERRUPTED_NOTICE =
  "本轮在执行中被中断（服务重启或进程退出）：已产出的内容已全部补发到上面，未完成的部分请重新发起。";

/**
 * 「这一轮在别处跑」的收口语（只在真多实例部署下会出现）：本进程只能读到已落库的部分，
 * 后半段事件在承载该任务的那个实例上——如实说清，不假装补全。
 */
const TASK_ELSEWHERE_NOTICE = "本轮正由另一个服务实例执行：上面只补齐了已落库的部分，其余请稍后重开该对话查看。";

/** 从任务事件缓冲提取 run 级统计（usage / model / error 事件），落 run 级 trace。
 * model：buffer 有 model 事件时优先用它；该事件在**起始**发射，长 run 会被 chat-tasks.ts 的
 * 缓冲上限裁掉，故以 chatStream 旁路 sink 记录的 **实际服务模型**（servedModelId）兜底。
 * 未发起过模型调用的 run（校验失败等）sink 不写入，model 如实留空——不臆造配置模型。 */
function buildRunTrace(task: ChatTask, runId: string, status: RunStatus, sessionId?: string, ownerKey?: string, servedModelId?: string): RunTrace {
  const reversed = [...task.buffer].reverse();
  const usage = reversed.find((event) => event.type === "usage");
  const modelEvent = reversed.find((event) => event.type === "model");
  const errorEvent = reversed.find((event) => event.type === "error");
  const labelEvent = reversed.find((event) => event.type === "support_labels");
  const model = modelEvent?.id || servedModelId || undefined;
  // 看门狗停滞标记（第 3 批 P2-2）：收口时它发的 error 事件是缓冲里最后一条，
  // 不会被 2000 条上限裁掉（裁掉的是最旧的）。用它而不是状态字段——「用户先看到
  // 长时间空白才收到收口」这件事只有看门狗自己知道。
  const stalled = task.buffer.some(
    (event) => event.type === "error" && (event as { error?: { code?: string } }).error?.code === "CHAT_TASK_STALLED",
  );
  return {
    runId,
    at: task.startedAt,
    conversationId: task.conversationId,
    ...(sessionId ? { sessionId } : {}),
    ...(ownerKey ? { ownerKey } : {}),
    userText: task.userText.slice(0, 200),
    ...(model ? { model } : {}),
    status,
    durationMs: (task.settledAt || Date.now()) - task.startedAt,
    ...(usage
      ? {
          rounds: usage.rounds,
          toolCalls: usage.toolCalls,
          tokens: usage.tokens,
          costTokens: usage.costTokens,
          modelRetries: usage.modelRetries,
          modelFallbacks: usage.modelFallbacks,
          groundingRetries: usage.groundingRetries,
          groundingVerifications: usage.groundingVerifications,
          ungrounded: usage.ungrounded,
          toolFailures: usage.toolFailures,
          synthesisRounds: usage.synthesisRounds,
          toolRepeatMax: usage.toolRepeatMax,
          classifierCalls: usage.classifierCalls,
          classifierFailures: usage.classifierFailures,
        }
      : {}),
    ...(stalled ? { stalled: true } : {}),
    ...(errorEvent ? { error: String(errorEvent.message || errorEvent.error?.defaultMessage || "") } : {}),
    ...(labelEvent?.type === "support_labels" ? { supportLabels: labelEvent.labels } : {}),
    release: getRelease(),
  };
}

/**
 * 后台消费一个聊天任务：驱动 chatStream 把事件推进任务缓冲，收束后按状态落摘要与 run 级 trace；
 * 客户端已断开（无订阅者）时，服务端代为把 (用户输入, 最终回复) 回投进对话的 UI 消息快照，
 * 否则刷新后这一轮凭空消失（上下文在、界面看不到）。
 */
async function consumeTask(
  task: ChatTask,
  opts: {
    model?: string;
    images?: string[];
    attachments?: string[];
    sessionId?: string;
    ownerKey?: string;
    /** 任务级外部工具允许清单（与对话启用集取交集，只收窄）——保留给需要收窄语义的调用方。 */
    mcpAllowlist?: string[];
    /** 任务级独立启用集：任务勾了哪些就注入哪些，不与对话勾选取交集（定时任务用）。 */
    mcpServers?: string[];
    /** 本次运行的工具轮次预算；不填走交互式默认（无人值守的定时任务给更宽的预算）。 */
    maxRounds?: number;
    /** 无人值守运行：最后一轮摘掉工具，强制模型收尾写结论（不定时任务不传）。 */
    forceWrapUp?: boolean;
    /** 显式重启触发的那一期：跳过开场额度预检，让候选链亲自探测每个模型。 */
    recheckModels?: boolean;
    /** 任务级附加指引：拼进系统提示动态段，不进用户可见历史（无人值守任务用）。 */
    taskGuide?: string;
    /** 本轮不注入的内置工具名（预警任务摘掉出图/导出，避免脏产物）。 */
    omitBuiltinTools?: string[];
    /** 点名调用也会拒绝，并把拒绝写进本期工具记录（定时运行用）。 */
    denyBuiltinTools?: string[];
    /** 本次运行只放行这些内置工具（交互式显式传入才收窄；不传等价现状）。 */
    toolAllowlist?: string[];
    /** 无人值守结论协议：本轮没取到可核对的数据时，正文按 alert / report 协议结论化（定时运行用）。 */
    unattendedConclusion?: "alert" | "report";
    /** 指令问了启用/频率时附上的已保存配置原句。 */
    scheduleStatusLine?: string;
    /** 浏览器上报的 IANA 时区。 */
    timeZone?: string;
    /** 定时运行：页面正订阅时也由服务端落气泡。订阅者自己的整包保存会因体积超限失败，不落就会丢这一期。 */
    persistOutcome?: boolean;
  },
): Promise<void> {
  const runId = newRunId();
  let status: RunStatus = "failed";
  let outcomePersisted = false;
  // 提问先落库：刷新发生在这一轮还没写完时，对话里已经有用户气泡，而不是只剩一个空的助手占位。
  await appendUserTurnIfMissing(task.conversationId, task.userText, task.startedAt).catch((err) => {
    console.warn(`[chat/task] ${task.id} 提问落库失败：${String((err as Error)?.message || err)}`);
  });
  // run 级追踪旁路 sink：chatStream 在此记录实际服务模型（first-class，不依赖受限的事件缓冲）。
  const traceMeta: { servedModel?: string; runId?: string } = { runId };
  try {
    for await (const event of chatStream(task.conversationId, task.userText, opts, task.abort.signal, traceMeta)) {
      publishTaskEvent(task, event);
    }
    // 诚实状态：生成器正常结束但产出过 error 事件（如无模型/模型失败）→ 标 failed 而非 success。
    // 模型不可用失败（所有候选 402 / 429 …）走的是正文说明 + usage.modelStatus，没有 error 事件——
    // 只看 error 会把「所有模型都不可用的一期」记成 success（2026-10-12 实测：钉钉因此不推送）。
    const hadError =
      task.buffer.some((event) => event.type === "error") ||
      task.buffer.some((event) => event.type === "usage" && Boolean(event.modelStatus));
    status = hadError ? "failed" : "success";
    finishTask(task, status, false);
  } catch (error) {
    console.error(`[chat/task] ${task.id} failed:`, error);
    if (task.abort.signal.aborted) {
      status = "cancelled";
      finishTask(task, "cancelled", false);
    } else {
      status = "failed";
      publishTaskEvent(task, {
        type: "error",
        error: { code: "CHAT_TASK_FAILED", defaultMessage: CLIENT_INTERNAL_ERROR },
        message: CLIENT_INTERNAL_ERROR,
      });
      finishTask(task, "failed", false);
    }
  }
  // run 级追踪（§10 最小版）：每次任务收束落一行 JSONL。
  // model 只认 chatStream 旁路 sink 的**实际服务模型**：长 run 起始 model 事件被缓冲裁剪也不受影响，
  // 未真正发起模型调用的 run（如 0ms 校验失败）sink 为空 → model 留空，不臆造配置模型。
  const runTrace = buildRunTrace(
    task,
    runId,
    status,
    opts.sessionId,
    opts.ownerKey,
    traceMeta.servedModel,
  );
  appendRunTrace(runTrace);
  // 在线评测闭环（P1）：trace 不只是留档，回流成质量分数。
  // 纯确定性打分、不调模型（每次运行都跑，再叠评委模型等于成本翻倍）。
  recordRunEval(runTrace);
  // OTLP 导出（P2，可选）：发了就忘，不进主链路；未配端点时直接返回（零行为变化）。
  void exportRunOtlp(runTrace).catch(() => false);
  // 行为异常检测（P2）：与基线比对，只报不管（误报代价远小于「护栏自己把服务搞挂」）。
  observeRun(runTrace);
  // 交互运行：订阅者在线时由前端落库，避免和这里双写。
  // 定时运行：页面开着时前端会提交整段快照，超限被 413 拒绝后气泡就没了，所以服务端照样落。
  if (opts.persistOutcome || !task.live) {
    outcomePersisted = await persistTaskOutcome(task).catch((err) => {
      console.warn(`[chat/task] ${task.id} 结果回投失败：${String((err as Error)?.message || err)}`);
      return false;
    });
    if (outcomePersisted) {
      console.log(`[chat/task] ${task.id} 结果已回投（${task.live ? "定时运行" : "客户端断开"}）`);
    }
  }
  // 抢占后「该对话最后一条摘要」可能已属于新任务：只在本任务仍是 last 时才写回执标记，
  // 否则会把新任务的 outcomePersisted 改成旧任务的（R01 stillCurrent 守卫的同类问题）。
  const summary = getLastTaskSummary(task.conversationId);
  if (summary?.id === task.id) summary.outcomePersisted = outcomePersisted;
}

// knownMcpIds / pickNotifyOn / scheduleConversationTitle / createTaskConversation 已抽到
// schedule-service.ts（§17）：HTTP 与内置工具 `manage_schedule` 共用同一套建任务逻辑，
// 避免两条路径漂移成「网页建的回投专属对话、模型建的把结果刷进当前聊天」。

/**
 * 定时任务的结果回投对话 = **每个任务独占一个**（不再绑到「建任务时正打开的那个对话」）。
 *
 * 为什么必须独占：周期任务的每一期结果都会落进它的对话，绑在用户自己的聊天上等于每期刷屏一次；
 * 独占之后结果有一个稳定入口——任务卡片上的「打开对话」与 IM 推送里的 `?conv=` 都指向它。
 */

/**
 * 专属对话的 MCP 启用集：任务显式勾了就用任务的；没勾（= 运行时回落对话启用集）就继承来源对话的，
 * 否则专属对话落到角色/全局默认（往往是空集），老任务的工具能力会被迁移悄悄砍掉。
 */
async function taskConversationMcpServers(schedule: ChatSchedule, sourceId?: string): Promise<string[] | undefined> {
  if (schedule.mcpServers?.length) return schedule.mcpServers;
  const source = sourceId ? await getConversation(sourceId) : null;
  return source?.mcpServers;
}

/** 最近一期的会话 id：并发判定与「打开对话」都用它（缺 runs 时回落到 schedule.conversationId）。 */
function latestRunConversationId(schedule: ChatSchedule): string {
  return schedule.runs?.[0]?.conversationId || schedule.conversationId;
}

/**
 * 专属对话的存活保障（`runMode:"same"`：每期都回投同一个对话）。
 * 对话被用户删掉后必须重建——否则到点运行会把结果 upsert 进一个「无主孤儿对话」（没有 owner、没有标题），
 * 既不可见也不可整理。
 */
async function ensureTaskConversation(schedule: ChatSchedule): Promise<string> {
  if (await conversationOwnedBy(schedule.conversationId, schedule.ownerKey)) return schedule.conversationId;
  const mcp = await taskConversationMcpServers(schedule, schedule.conversationId);
  const conv = await createTaskConversation({
    ownerKey: schedule.ownerKey,
    title: scheduleConversationTitle(schedule),
    ...(mcp?.length ? { mcpServers: mcp } : {}),
  });
  await patchSchedule(schedule.id, schedule.ownerKey, { conversationId: conv.id, ownConversation: true });
  console.warn(`[scheduler] ${schedule.id} 的专属对话不可用，已重建 ${conv.id}`);
  return conv.id;
}

/**
 * 本次运行把结果写到哪个对话（docs/scheduled-task-sessions-plan.md §3.1）：
 * - `new`（缺省）：**每期开一个新会话**，各期独立可回溯；
 * - `same`：回投同一个专属对话、沿用上下文。
 */
async function ensureRunConversation(schedule: ChatSchedule, at: number): Promise<string> {
  if (schedule.runMode !== "same") {
    const conv = await createRunConversation(schedule, at);
    return conv.id;
  }
  return ensureTaskConversation(schedule);
}



/**
 * 启动维护（幂等）：把「建任务时绑在随手打开的那个对话上」的老任务迁到专属对话。
 * 只改此后结果的去向，不动老对话里已有的内容（历史报告留在原处，可自行整理）。
 */
async function migrateTaskConversations(): Promise<number> {
  const list = await listSchedules();
  let moved = 0;
  for (const schedule of list) {
    if (schedule.ownConversation) continue;
    try {
      const source = await getConversation(schedule.conversationId);
      const mcp = await taskConversationMcpServers(schedule, schedule.conversationId);
      const conv = await createTaskConversation({
        ownerKey: schedule.ownerKey,
        title: scheduleConversationTitle(schedule),
        ...(mcp?.length ? { mcpServers: mcp } : {}),
        ...(source?.agentId ? { agentId: source.agentId } : {}),
      });
      await patchSchedule(schedule.id, schedule.ownerKey, {
        conversationId: conv.id,
        ownConversation: true,
        // 老任务一律保持「每期回投同一个会话」的既有语义：既有内容都在这个会话里，
        // 悄悄换成每期新会话会让它变成没人认领的孤儿（用户想切可在任务表单里切）。
        runMode: "same",
        runs: [{ conversationId: conv.id, at: schedule.createdAt }],
      });
      moved += 1;
    } catch (err) {
      console.warn(`[scheduler] ${schedule.id} 迁移专属对话失败：${String((err as Error)?.message || err)}`);
    }
  }
  return moved + (await markLegacyRunMode());
}

/**
 * 给「已经是专属对话、但没有落点策略」的老任务补 `runMode:"same"` 与首条运行记录。
 * 幂等：有 runMode 或已有 runs 的跳过。只补标记，不动任何既有会话内容。
 */
async function markLegacyRunMode(): Promise<number> {
  const list = await listSchedules();
  let marked = 0;
  for (const schedule of list) {
    if (!schedule.ownConversation || schedule.runMode || schedule.runs?.length) continue;
    try {
      await patchSchedule(schedule.id, schedule.ownerKey, {
        runMode: "same",
        runs: [
          {
            conversationId: schedule.conversationId,
            at: schedule.lastRunAt ?? schedule.createdAt,
            ...(schedule.lastStatus ? { status: schedule.lastStatus } : {}),
          },
        ],
      });
      marked += 1;
    } catch (err) {
      console.warn(`[scheduler] ${schedule.id} 补落点策略失败：${String((err as Error)?.message || err)}`);
    }
  }
  return marked;
}

/**
 * 从任务事件缓冲里取出本轮产出的图表（render_chart 产物）。
 * 图由浏览器按 spec 现场绘制、产物只在事件流里，落库（刷新后不丢）与投递（IM 推送带数据）都从这里取。
 */
function chartsOfTask(task: ChatTask): ChartSpec[] {
  const charts: ChartSpec[] = [];
  for (const event of task.buffer) {
    if (event.type !== "chart") continue;
    charts.push({
      title: event.title,
      chartType: event.chartType,
      data: event.data,
      encode: event.encode,
      options: event.options,
    });
  }
  return charts;
}

/**
 * 本轮是否因「纠正后仍未取得工具数据」收束：读 usage 事件的协议字段，不比正文措辞——
 * 正文是模型写的诚实兜底，措辞每期都可能不同，拿它当判据必然漏判。
 */
function ungroundedOfTask(task: ChatTask): boolean {
  for (const event of task.buffer) {
    if (event.type === "usage" && event.ungrounded) return true;
  }
  return false;
}

/** 本期若因 402 / 500 / 429 收束，返回状态码。只认最后一条错误，避免把中途已换掉的模型算成本期结论。 */
function modelAvailabilityOf(task: ChatTask): {
  status: ReturnType<typeof modelAvailabilityStatus>;
  allExhausted: boolean;
} {
  for (let i = task.buffer.length - 1; i >= 0; i--) {
    const event = task.buffer[i];
    if (!event) continue;
    // 优先认 usage 的协议字段：模型不可用失败不带 error 事件（正文只是人话说明）。
    if (event.type === "usage" && event.modelStatus) {
      // 所有候选都 402 额度耗尽时，让钉钉/对话提示改成「全部耗尽，请充值」而不是「切换到仍有额度的模型」。
      return { status: event.modelStatus as ReturnType<typeof modelAvailabilityStatus>, allExhausted: Boolean(event.modelStatusAllExhausted) };
    }
    if (event.type === "error") return { status: modelAvailabilityStatus(event.message || ""), allExhausted: false };
  }
  return { status: null, allExhausted: false };
}

/** 把任务收束结果写进对话 UI 消息快照（upsertMessages 是全量替换，需先读后并）。 */
async function persistTaskOutcome(task: ChatTask): Promise<boolean> {
  let finalText = finalTextOf(task).trim();
  const hasToolCalls = task.buffer.some((event) => event.type === "tool_call");
  if (!finalText && !hasToolCalls && task.status === "failed") return false;
  if (!finalText) {
    finalText =
      task.status === "cancelled"
        ? "（已停止生成）"
        : hasToolCalls
          ? CONCLUSION_GAP_AFTER_TOOLS
          : CONCLUSION_GAP;
  }
  const doc = await getConversation(task.conversationId);
  const existing = (doc?.messages || []) as StoredMessage[];
  // 与前端 toStored 同口径：未执行=refused，无结果=interrupted，失败=error，成功=ok。
  // 与前端一样按上限裁剪查询词与返回来源，避免 fetch_url 整页撑大快照。
  const steps: StoredMessage["steps"] = rebuildStepsFromEvents(task.buffer as readonly StepRebuildEvent[]);
  // 推理面板相关字段重建（与前端 toStored 对称）：客户端断开后由服务端代为落库，
  // 思考过程 / 任务规划必须从事件缓冲里拼回，否则刷新后推理面板内容丢失。
  let thinking = "";
  let todos: TodoItem[] | undefined;
  // 图表（render_chart 产出）：图是浏览器按 spec 现场画的，产物只在事件流里。
  // 无人值守（没有订阅者）时必须由服务端代为落库，否则刷新/重进对话后整块图消失（与 thinking/steps 同理）。
  const charts = chartsOfTask(task);
  for (const event of task.buffer) {
    if (event.type === "thinking_delta") thinking += event.text;
    else if (event.type === "todos") todos = event.todos;
  }
  const postedAt = Date.now();
  const labelEvent = [...task.buffer].reverse().find((event) => event.type === "support_labels");
  const supportLabels = labelEvent?.type === "support_labels" ? labelEvent.labels : undefined;
  const assistantMessage: StoredMessage = {
    role: "assistant",
    text: finalText,
    at: postedAt,
    ...(thinking ? { thinking } : {}),
    ...(todos?.length ? { todos } : {}),
    ...(steps.length ? { steps } : {}),
    ...(charts.length ? { charts } : {}),
    ...(supportLabels ? { supportLabels } : {}),
  };
  // 提问在开跑时已经写进快照。同一期再追加一次会让刷新后出现两条一样的用户气泡。
  // 上一期用了同一段提问时不能算「已经写过」：必须是紧挨在本期回复前面的那一条。
  const last = existing[existing.length - 1];
  const prior = existing[existing.length - 2];
  const userAlreadyTail = last?.role === "user" && (last.text || "") === task.userText;
  const turnAlreadyStored =
    last?.role === "assistant" &&
    (last.text || "") === finalText &&
    prior?.role === "user" &&
    (prior.text || "") === task.userText;
  if (turnAlreadyStored) {
    if (supportLabels && last && !last.supportLabels) {
      await upsertMessages({
        id: task.conversationId,
        messages: [...existing.slice(0, -1), { ...last, supportLabels }],
      });
    }
    return true;
  }
  // 回复先落库、提问被旧基线盖掉时：把提问插回这条回复前面，不再另起一条重复回复。
  const promptMissingBeforeAnswer =
    last?.role === "assistant" &&
    (last.text || "") === finalText &&
    (last.at ?? 0) >= task.startedAt - 2000 &&
    !(prior?.role === "user" && (prior.text || "") === task.userText);
  const answered = supportLabels && last && !last.supportLabels ? { ...last, supportLabels } : last;
  const messages = promptMissingBeforeAnswer
    ? [...existing.slice(0, -1), { role: "user" as const, text: task.userText, at: task.startedAt }, answered]
    : userAlreadyTail
      ? [...existing, assistantMessage]
      : [...existing, { role: "user" as const, text: task.userText, at: task.startedAt }, assistantMessage];
  await upsertMessages({ id: task.conversationId, messages });
  return true;
}

/** 已启用任务改了配置后立刻推一条。通道失败只记日志，不影响保存。 */
async function deliverScheduleConfigUpdate(schedule: ChatSchedule): Promise<void> {
  const channels = loadChannels().filter((channel) => channel.enabled !== false);
  if (!channels.length) {
    console.warn(`[scheduler] ${schedule.id} 配置已更新，但没有启用的通知通道`);
    return;
  }
  const summary = await deliverToChannels(
    channels,
    buildScheduleConfigDelivery({
      name: schedule.name,
      prompt: schedule.prompt,
      cron: schedule.cron,
      onceAt: schedule.onceAt,
      notifyPolicy: schedule.notifyPolicy,
      purpose: schedule.purpose,
      runMode: schedule.runMode,
      mcpServers: schedule.mcpServers,
      skills: schedule.skills,
      locale: schedule.locale,
      conversationId: schedule.conversationId,
      webOrigin: config.webOrigin,
    }),
  );
  if (!summary.ok) {
    const failures = summary.results.filter((r) => !r.ok).map((r) => `${r.label}：${r.error ?? "未知错误"}`);
    console.warn(`[scheduler] ${schedule.id} 配置更新通知失败：${failures.join("；") || summary.error || "未知错误"}`);
    return;
  }
  console.log(`[scheduler] ${schedule.id} 配置更新已投递 ${summary.sent} 个通道`);
}

/** 任务启停切换通知（暂停 / 启用都推群）。通道失败只记日志，不影响保存。 */
async function deliverScheduleToggle(schedule: ChatSchedule, enabled: boolean): Promise<void> {
  const channels = loadChannels().filter((channel) => channel.enabled !== false);
  if (!channels.length) {
    console.warn(`[scheduler] ${schedule.id} 启停切换，但没有启用的通知通道`);
    return;
  }
  const summary = await deliverToChannels(
    channels,
    buildScheduleToggleDelivery({
      name: schedule.name,
      prompt: schedule.prompt,
      enabled,
      cron: schedule.cron,
      onceAt: schedule.onceAt,
      nextRunAt: schedule.nextRunAt,
      locale: schedule.locale,
      purpose: schedule.purpose,
      notifyPolicy: schedule.notifyPolicy,
      timeZone: schedule.timeZone,
      conversationId: schedule.conversationId,
      webOrigin: config.webOrigin,
    }),
  );
  if (!summary.ok) {
    const failures = summary.results.filter((r) => !r.ok).map((r) => `${r.label}：${r.error ?? "未知错误"}`);
    console.warn(`[scheduler] ${schedule.id} 启停通知失败：${failures.join("；") || summary.error || "未知错误"}`);
    return;
  }
  console.log(`[scheduler] ${schedule.id} 启停通知已投递 ${summary.sent} 个通道`);
}

/**
 * 定时任务结果投递（钉钉 / 飞书机器人）。
 * 旁路职责：任何失败只落 lastDelivery + 日志，**不改这一期的成败**——
 * 推送失败与任务本身跑成没跑成是两件事，混在一起会让状态失去诊断价值。
 * 调用方要等它写完再算下一拍：这里的回写是整份文档，不能和调度器的 nextRunAt 交错。
 *
 * `notifyPolicy=on_alert`（docs/scheduled-alert-failure-notify-plan.md）：
 * 成功按结论首行 [SPIKE]/[NORMAL]/[NO_DATA] 决定是否推。SPIKE 每期都推。
 * 没有检查结论（空正文、占位句、认不出协议标记）不推。
 * 模型接口的 400 / 401 / 402 / 403 / 404 / 408 / 413 / 422 / 429 / 500 / 502 / 503 / 504 / 529 每一期都推，并写明状态码。
 * 还欠启动确认时，这一期不论是否破线都推一条。通道没发出去就保持 armPending，下一期再试。
 */
async function deliverScheduleResult(
  schedule: ChatSchedule,
  status: "success" | "failed",
  text: string,
  charts: ChartSpec[] = [],
  meta?: {
    trigger?: "schedule" | "manual" | "wake";
    durationMs?: number;
    finishedAt?: number;
    /** 本期由「重启」按钮触发：通知文案写明「已重启」，与普通启动确认区分。 */
    restart?: boolean;
    /** 全部候选模型都因该状态码失败。钉钉写明原因，不用笼统的「失败」。 */
    modelStatus?: ModelAvailabilityStatus;
    /** 所有候选都因 402（额度/余额耗尽）失败：提示「全部耗尽，请充值」而非「切换到仍有额度的模型」。 */
    modelStatusAllExhausted?: boolean;
  },
): Promise<void> {
  const arming = needsArmNotice(schedule);
  const notifyOn: ScheduleNotifyOn[] = schedule.notifyOn?.length ? schedule.notifyOn : ["success", "failed"];
  // 启动确认是管理事件（新建 / 重新启用 / 重启），必须始终发出：
  // 「仅异常时推」的预警 notifyOn 不含 success，否则正常一期会卡在第 776 行的早返回，启动确认被吞掉。
  if (!arming && !notifyOn.includes(status)) return;

  const policy: ScheduleNotifyPolicy = pickNotifyPolicy(schedule.notifyPolicy);
  if (
    !arming &&
    !shouldDeliverScheduleResult({
      status,
      text,
      policy,
      modelStatus: Boolean(meta?.modelStatus),
    })
  ) {
    console.log(`[scheduler] ${schedule.id} 没有结论，不投递`);
    return;
  }
  let deliveryStatus: "success" | "failed" | "alert" | "recovered" | "started" | "restarted" | "data_resumed" = status;
  let alertStatePatch: ChatSchedule["alertState"] | undefined;
  let lastMarker: ReturnType<typeof parseAlertMarker> | undefined;
  let checkIncomplete = false;
  let staleChecks = 0;
  let dataResumedChecks = 0;
  let deliveryResumedFrom = 0;
  const finishedAt = meta?.finishedAt ?? Date.now();

  if (policy === "on_alert") {
    if (status === "failed") {
      const failure = decideAlertFailure({
        alertState: schedule.alertState,
        now: finishedAt,
        // 模型状态码错误每一期都通知。60 分钟合并只用于没有状态码的执行失败。
        force: arming || Boolean(meta?.modelStatus),
      });
      alertStatePatch = failure.nextState;
      if (failure.kind === "skip") {
        await patchSchedule(schedule.id, schedule.ownerKey, { alertState: failure.nextState });
        return;
      }
      deliveryStatus = "failed";
      checkIncomplete = !meta?.modelStatus && !parseAlertMarker(text);
    } else {
      const marker = parseAlertMarker(text);
      lastMarker = marker;
      const decision = decideAlertDelivery({
        marker,
        alertState: schedule.alertState,
        now: finishedAt,
        arming,
      });
      alertStatePatch = decision.nextState;
      // 用户主动触发（手动执行 / 事件唤醒）要看这一期的结果，即便正常检查 / 无数据也要推；
      // 自动触发才遵循「正常 / 无数据不推」，避免刷屏。两者都仍回写标记与告警状态。
      const userTriggered = meta?.trigger === "manual" || meta?.trigger === "wake";
      if (decision.kind === "skip" && !userTriggered) {
        // 正常 / 无数据：不推，但仍回写标记与告警状态，侧栏才能显示「已检查」。
        await patchSchedule(schedule.id, schedule.ownerKey, {
          alertState: decision.nextState,
          ...(marker ? { lastMarker: marker } : {}),
        });
        return;
      }
      if (decision.kind === "stale") staleChecks = decision.nextState.noDataStreak || 0;
      // 连续无数据后拿到有效结论（NORMAL / SPIKE）：这一期要推一条「恢复取数」，
      // 并把此前无数据的期数带进正文，让群成员知道为什么突然收到一条正常检查。
      const noDataBefore = Math.max(0, Number(schedule.alertState?.noDataStreak) || 0);
      if (decision.kind === "data_resumed") {
        dataResumedChecks = noDataBefore;
        deliveryResumedFrom = noDataBefore;
      } else if (decision.kind === "spike" && noDataBefore > 0) {
        deliveryResumedFrom = noDataBefore;
      }
      deliveryStatus =
        decision.kind === "spike"
          ? "alert"
          : decision.kind === "stale"
            ? "failed"
            : decision.kind === "started"
              ? "started"
              : decision.kind === "recovered"
                ? "recovered"
                : decision.kind === "data_resumed"
                  ? "data_resumed"
                  : "success";
    }
  } else if (arming && status === "success") {
    deliveryStatus = "started";
  }

  // 重启触发的一期：状态写成「已重启」，把「这是手动重启出来的运行」说清楚。
  // 失败的一期保留「失败」状态（不拿重启掩盖错误），但下方仍附重启说明。
  if (meta?.restart && deliveryStatus !== "failed") deliveryStatus = "restarted";

  // 通知由「通道启用」开关控制：任务到点跑完即推送所有启用通道（不再逐任务勾选）。
  const channels = loadChannels().filter((channel) => channel.enabled !== false);
  const failureState = (sent: boolean) =>
    status === "failed" && policy === "on_alert" && alertStatePatch
      ? commitAlertFailureNotice(alertStatePatch, schedule.alertState, sent)
      : staleChecks && alertStatePatch
        ? commitAlertStaleNotice(alertStatePatch, schedule.alertState, sent)
        : dataResumedChecks && alertStatePatch
          ? commitAlertDataResumedNotice(alertStatePatch, schedule.alertState, sent)
          : alertStatePatch;

  if (!channels.length) {
    console.warn(`[scheduler] ${schedule.id} 没有启用的通知通道，跳过投递`);
    const state = failureState(false);
    if (state || lastMarker || arming) {
      await patchSchedule(schedule.id, schedule.ownerKey, {
        ...(state ? { alertState: state } : {}),
        ...(lastMarker ? { lastMarker } : {}),
        ...(arming ? { armPending: true } : {}),
      });
    }
    return;
  }
  const nextRunAt = upcomingScheduleRunAt(schedule, meta?.finishedAt ?? Date.now());
  const summary = await deliverToChannels(
    channels,
    buildScheduleDelivery({
      ...(schedule.name ? { name: schedule.name } : {}),
      prompt: schedule.prompt,
      status: deliveryStatus,
      text,
      conversationId: schedule.conversationId,
      webOrigin: config.webOrigin,
      ...(charts.length ? { charts } : {}),
      ...(schedule.locale ? { locale: schedule.locale } : {}),
      ...(meta?.trigger ? { trigger: meta.trigger } : {}),
      ...(meta?.restart ? { restart: true } : {}),
      ...(meta?.durationMs !== undefined ? { durationMs: meta.durationMs } : {}),
      ...(meta?.finishedAt !== undefined ? { at: meta.finishedAt } : {}),
      ...(nextRunAt !== undefined ? { nextRunAt } : {}),
      ...(schedule.timeZone ? { timeZone: schedule.timeZone } : {}),
      ...(schedule.purpose ? { purpose: schedule.purpose } : {}),
      ...(arming ? { armed: true, purpose: deliveryArmPurpose({ purpose: schedule.purpose, notifyPolicy: policy }) } : {}),
      ...(checkIncomplete ? { checkIncomplete: true } : {}),
      ...(staleChecks ? { staleChecks } : {}),
      ...(deliveryResumedFrom ? { dataResumedFrom: deliveryResumedFrom } : {}),
      ...(meta?.modelStatus ? { modelStatus: meta.modelStatus, text: modelAvailabilityNotice(meta.modelStatus, meta.modelStatusAllExhausted) } : {}),
    }),
  );
  if (!summary.ok) console.warn(`[scheduler] ${schedule.id} 结果投递未全部成功：${summary.error || ""}`);
  else console.log(`[scheduler] ${schedule.id} 结果已投递 ${summary.sent} 个通道（状态：${deliveryStatus}${meta?.restart ? " · 重启" : ""}）`);
  await patchSchedule(schedule.id, schedule.ownerKey, {
    lastDelivery: { at: summary.at, ok: summary.ok, sent: summary.sent, ...(summary.error ? { error: summary.error } : {}) },
    ...(failureState(summary.sent > 0) ? { alertState: failureState(summary.sent > 0) } : {}),
    ...(lastMarker ? { lastMarker } : {}),
    ...(arming && summary.sent > 0 ? { armedNotifiedAt: summary.at, armPending: false } : {}),
    ...(arming && summary.sent === 0 ? { armPending: true } : {}),
  });
}

function token(code: string, defaultMessage?: string): LocalizedToken {
  return { code, defaultMessage };
}

function errorJson(c: Context, status: number, code: string, defaultMessage?: string) {
  const body: ApiErrorPayload & { message?: string; code?: string } = {
    error: token(code, defaultMessage),
    code,
    ...(defaultMessage ? { message: defaultMessage } : {}),
  };
  return c.json(body, status as never);
}

/**
 * 全局写入的管理员令牌校验。技能正文会进所有人的系统提示，自定义连接器对所有对话可见，
 * 这两类写入即使挂在设备会话路由下也要过令牌。未配置 AGENT_ADMIN_TOKEN 时放行。
 */
function adminDenied(c: Context) {
  const gate = checkAdminToken({ token: ADMIN_TOKEN, provided: c.req.header("x-admin-token") });
  if (gate.ok) return null;
  return errorJson(
    c,
    401,
    gate.reason === "missing" ? "ADMIN_TOKEN_REQUIRED" : "ADMIN_TOKEN_INVALID",
    gate.reason === "missing" ? "该端点需要 x-admin-token 头" : "x-admin-token 不正确",
  );
}

function cookieOpts() {
  return {
    httpOnly: true,
    path: "/",
    sameSite: "Lax" as const,
    maxAge: Math.floor(config.sessionTtlMs / 1000),
  };
}

async function readJson<T>(c: Context): Promise<T> {
  return c.req.json<T>().catch(() => ({} as T));
}

/** 按端点主机推导模型服务商来源（基础设施信息，仅用于下拉展示）。 */
function resolveModelSource(baseUrl: string, provider: string): string {
  const host = (baseUrl || "").replace(/^https?:\/\//, "").split("/")[0] || "";
  if (host.includes("integrate.api.nvidia.com")) return "NVIDIA";
  if (host.includes("opencode.ai")) return "Zen";
  if (host.includes("openrouter.ai")) return "OpenRouter";
  if (host.includes("tokenhub.tencentmaas.com")) return "TokenHub";
  return provider;
}

/** 对外错误不带回内部异常原文。详情只留在服务端日志。 */
const CLIENT_INTERNAL_ERROR = "服务端内部错误，详情见服务端日志";

/**
 * 按路径取请求体上限。0 表示该档关闭。
 * 对话快照和上传比普通 JSON 大，单独放宽；其余接口走通用上限。
 */
export function bodyLimitFor(path: string, general: number, messages: number, upload: number): number {
  if (/^\/chat\/upload\/?$/.test(path)) return upload;
  return /^\/chat\/conversations\/[^/]+\/messages\/?$/.test(path) ? messages : general;
}

export function createApp() {
  const app = new Hono();

  // 全局兜底错误处理：任何 handler 抛出的未捕获异常都收敛成统一的 JSON 错误，
  // 不把内部堆栈/路径泄漏给客户端（信息泄露），同时服务端留痕便于排查。
  // Mongo 不可用单独分流：它是「存储层故障」而不是程序 bug——可恢复（重连即恢复），
  // 且必须让调用方知道是存储不可用，别被当成服务端 bug 去查。
  // （2026-11-05 事故：Mongo 缺凭据 → 接口一律 500 INTERNAL_ERROR，真实原因被淹没。）
  app.onError((err, c) => {
    if (isMongoUnavailableError(err)) {
      reportMongoFailure(err);
      console.error(`[http] MongoDB 不可用 ${c.req.method} ${c.req.path}:`, err);
      return errorJson(c, STORAGE_UNAVAILABLE.status, STORAGE_UNAVAILABLE.code, STORAGE_UNAVAILABLE.message);
    }
    console.error(`[http] 未捕获异常 ${c.req.method} ${c.req.path}:`, err);
    return errorJson(c, 500, "INTERNAL_ERROR", "服务端内部错误，详情见服务端日志");
  });

  // 请求体上限（0 = 关闭）。有 Content-Length 时直接比长度；分块且不带长度时按实际字节累计，超过即 413。
  // 普通接口默认 1MB。对话快照单独放宽。上传按单文件 5MB × 一次 4 个，再留 2MB 给 multipart 开销。
  const MAX_BODY_BYTES = Math.max(0, Number(process.env.MAX_BODY_BYTES || 1_048_576));
  const MAX_MESSAGES_BODY_BYTES = Math.max(0, Number(process.env.MAX_MESSAGES_BODY_BYTES || 8 * 1_048_576));
  const MAX_UPLOAD_BODY_BYTES = Math.max(0, Number(process.env.MAX_UPLOAD_BODY_BYTES || 22 * 1_048_576));
  // CORS 来源：以配置 webOrigin 为主，额外允许 CHAT_CORS_ORIGINS（逗号分隔）与本地开发端口。
  // credentials: true 下必须给具体来源、绝不能是 "*"（否则浏览器直接拒绝带凭据的请求）。
  // 先 filter(Boolean) 去掉未配置的 webOrigin 等空项，避免把 "undefined" 当成一个来源。
  const corsOrigins = Array.from(
    new Set(
      [
        config.webOrigin,
        ...(process.env.CHAT_CORS_ORIGINS || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        "http://localhost:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:5174",
      ].filter(Boolean),
    ),
  );

  app.use(
    "*",
    cors({
      origin: corsOrigins,
      credentials: true,
    }),
  );

  // JSON 响应 gzip/deflate 压缩：对话快照含大量重复文本，压缩后体积可降一个量级；
  // 只压 application/json（SSE 的 application/x-ndjson 与流式响应不碰），并自动补 Vary: Accept-Encoding。
  app.use("*", compress({ threshold: 1024, contentTypeFilter: /^application\/json/ }));

  // 请求日志：method / path / 状态码 / 耗时，便于排查与审计。
  app.use("*", async (c, next) => {
    const start = Date.now();
    await next();
    console.log(`[http] ${c.req.method} ${c.req.path} ${c.res.status} ${Date.now() - start}ms`);
  });

  // 请求体上限：声明长度和实际读到的字节都要看，避免不带 Content-Length 的分块请求绕过。
  app.use("*", async (c, next) => {
    const limit = bodyLimitFor(c.req.path, MAX_BODY_BYTES, MAX_MESSAGES_BODY_BYTES, MAX_UPLOAD_BODY_BYTES);
    if (limit <= 0) return next();
    return bodyLimit({
      maxSize: limit,
      onError: (ctx) => errorJson(ctx, 413, "PAYLOAD_TOO_LARGE", `请求体过大（上限 ${limit} 字节）`),
    })(c, next);
  });

  // 基础安全响应头（内联实现，避免额外依赖）。
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Permitted-Cross-Domain-Policies", "none");
    // 所有 API 响应默认都不进浏览器/代理缓存：聊天、配置、审计、trace 都含私有数据，
    // no-store 杜绝「返回/前进」把上一个人的对话或令牌结果带出来。
    // 已显式声明缓存策略的路由（对话条件请求用 private, no-cache 走 ETag/304 重验）保留其指令。
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
    // 进程级指标：HTTP 层只记「方法 + 状态码」，不含路径（路径基数无界，会撑爆指标基数）。
    try {
      incCounter("bx_agent_http_requests_total", "HTTP 请求数（按方法与状态码）", {
        method: c.req.method,
        status: c.res.status,
      });
    } catch {
      /* 指标打点不能影响响应 */
    }
  });

  /**
   * 全局配置端点的准入：`/chat/*` 之外的路由默认没有身份，配了 AGENT_ADMIN_TOKEN 就必须带头部令牌。
   * 判据刻意放在 request path 上而不是路由分组里——这两组端点散落在各处，漏注册就等于没保护。
   * 未配置令牌时整段恒等放行，与改动前完全一致。
   */
  app.use("*", async (c, next) => {
    const path = c.req.path;
    // /health 留给进程探活，不带令牌也要能查。
    if (path === "/health" || path.startsWith("/chat/") || path === "/skills" || path.startsWith("/skills/")) return next();
    const denied = adminDenied(c);
    if (denied) return denied;
    if (RATE_ADMIN_PER_MIN > 0) {
      // X-Forwarded-For 客户端可伪造；只有显式声明 TRUST_PROXY=on（可信反代）时才采信。
      // 否则所有请求共用 local 桶——宁可共享限流，也不给客户端一个绕过桶的开关。
      const trustProxy = /^(1|on|true|yes)$/i.test(String(process.env.TRUST_PROXY || "").trim());
      const forwarded = trustProxy ? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() : "";
      const actor = forwarded || "local";
      const rate = hitRateLimit(`admin:${actor}`, RATE_ADMIN_PER_MIN);
      if (!rate.allowed) {
        c.header("Retry-After", String(rate.retryAfterSec));
        return errorJson(c, 429, "ADMIN_RATE_LIMITED", `操作太频繁，请 ${rate.retryAfterSec} 秒后再试`);
      }
    }
    await next();
  });

  // CSRF 兜底：/chat/* 与 /skills 只靠匿名 cookie 识别身份，没有 CSRF token。
  // 浏览器跨站写请求会带 Origin；来源既不在 CORS 白名单、也不与当前 Host 同源时一律拒绝。
  // 无 Origin 的 curl / 服务端调用不受影响（它们拿不到浏览器里的 cookie）。
  const csrfOriginGuard = async (c: Context, next: () => Promise<void>) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) {
      const origin = c.req.header("origin");
      if (origin) {
        let permitted = corsOrigins.includes(origin);
        if (!permitted) {
          try {
            // 同源判定要连 scheme 一起比；反代终止 TLS 时用 X-Forwarded-Proto 还原外部协议。
            const parsed = new URL(origin);
            const forwardedProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
            const expectedProto = forwardedProto ? `${forwardedProto}:` : new URL(c.req.url).protocol;
            permitted = parsed.host === (c.req.header("host") || "") && parsed.protocol === expectedProto;
          } catch {
            permitted = false;
          }
        }
        if (!permitted) {
          return errorJson(c, 403, "CSRF_ORIGIN_REJECTED", "请求来源不被允许");
        }
      }
    }
    await next();
  };
  app.use("/chat/*", csrfOriginGuard);
  app.use("/skills", csrfOriginGuard);
  app.use("/skills/*", csrfOriginGuard);

  // 会话中间件（仅 chat 域）：统一解析匿名 cookie 会话 + 设备 owner（轻量归属隔离），
  // 新会话/新 owner 时回写 cookie，handler 直接取 c.get("session") / c.get("owner")。
  const attachSession = async (c: Context, next: () => Promise<void>) => {
    const sessionId = getCookie(c, COOKIE);
    const session = ensureSession(sessionId);
    if (session.id !== sessionId) setCookie(c, COOKIE, session.id, cookieOpts());
    c.set("session", session);
    // 单用户兜底种子：规范 owner 未知时先从存量对话推一次（推到即落盘，
    // 之后 getDefaultCanonical 命中缓存，这里只剩一次轻量判断）。
    await ensureDefaultOwnerSeeded();
    c.set("owner", resolveOwner(c));
    await next();
  };
  app.use("/chat/*", attachSession);
  // 技能管理页与对话勾选同一套设备会话，不走管理员令牌。
  app.use("/skills", attachSession);
  app.use("/skills/*", attachSession);

  /** 归属守卫：对话不存在或不属于当前设备 → 统一 404（不区分两种情况，不泄漏存在性）。 */
  async function conversationNotFoundFor(c: Context, id: string): Promise<boolean> {
    const owner = c.get("owner");
    return !(await conversationOwnedBy(id, owner));
  }

  /** 读接口的轻量元数据：一次 $size 投影同时完成归属判定与 ETag 指纹，不载入 messages 本体。 */
  async function readableConversationMeta(c: Context, id: string): Promise<ConversationMeta | null> {
    const meta = await getConversationMeta(id);
    if (!meta) return null;
    const owner = c.get("owner");
    const owned = !meta.ownerKey || (Boolean(owner) && meta.ownerKey === owner);
    // 读接口允许本设备的对话，或定时任务的对话（IM 通知链接 `?conv=` 发在群里，群里谁点都能看）。
    // 写接口不能用它：改名、删除、续聊仍只认主人。
    return owned || Boolean(meta.scheduleId) ? meta : null;
  }

  async function conversationUnreadableFor(c: Context, id: string): Promise<boolean> {
    return !(await readableConversationMeta(c, id));
  }

  /** 导出完整历史：主文档尾部快照 + 归档集合里的旧气泡（按时间顺序拼回）。 */
  async function fullConversationForExport(id: string) {
    const doc = await getFullConversation(id);
    if (!doc) return null;
    const archived = await loadArchivedMessages(id);
    return archived.length ? { ...doc, messages: [...archived, ...doc.messages] } : doc;
  }

  /** 条件请求指纹（GitHub REST 最佳实践：轮询加 ETag/If-None-Match，未变更回 304 省序列化与带宽）。 */
  function etagOf(raw: string): string {
    return `"${createHash("sha256").update(raw).digest("hex").slice(0, 24)}"`;
  }
  /** RFC 9110：If-None-Match 用弱比较；压缩中间件会把强 ETag 降级为 W/"，必须忽略 W/ 前缀。 */
  function etagMatches(header: string | undefined, etag: string): boolean {
    if (!header) return false;
    if (header.trim() === "*") return true;
    const bare = etag.replace(/^W\//, "");
    return header.split(",").some((part) => part.trim().replace(/^W\//, "") === bare);
  }
  function notModified(c: Context, etag: string) {
    c.header("ETag", etag);
    // 对话按 cookie 归属隔离：private 禁止共享缓存留存，no-cache 强制带 If-None-Match 重验（MDN）。
    c.header("Cache-Control", "private, no-cache");
    return c.body(null, 304);
  }

  app.get("/health", (c) => c.json({ ok: true, release: getRelease() }));

  // ---- 进程级指标（P1 可观测）：Prometheus 抓取用的标准路径 ----
  // 与 `/chat/metrics` 分工不同：后者是**按 owner 的历史聚合**（每次请求现扫 JSONL，看趋势）；
  // 这里是**进程内实时计数**（模型/工具/运行/HTTP 打点累加，看当下的速率与错误率），
  // 进程重启即清零——趋势看那边，实时看这边。
  // 注意：本路径不在 admin-gate 的豁免里，配了 AGENT_ADMIN_TOKEN 后抓取需带 x-admin-token
  // （与其它全局端点同口径；默认只听 127.0.0.1，本机抓取不受影响）。
  app.get("/metrics", (c) => {
    c.header("content-type", "text/plain; version=0.0.4; charset=utf-8");
    c.header("Cache-Control", "no-store");
    return c.body(renderPrometheus());
  });

  // ---- 运行追踪（§10 最小版）：按 owner 过滤的 run 级查询（全局视角留给 CLI 直读 JSONL）----
  app.get("/chat/trace/runs", (c) => {
    const limit = Number(c.req.query("limit")) || 50;
    const conversationId = c.req.query("conversationId") || undefined;
    const runs = listRunTraces({ ownerKey: c.get("owner"), conversationId, limit });
    return c.json({ release: getRelease(), runs });
  });

  // ---- span 级追踪（llm / tool 分层）：回答「时间花在哪一次调用上」 ----
  // 归属校验必须回查 run：span 文件不带 owner，不校验就能拿别人的 runId 看整条调用链。
  app.get("/chat/trace/spans", (c) => {
    const runId = (c.req.query("runId") || "").trim();
    if (!runId) return errorJson(c, 400, "CHAT_TRACE_RUN_ID_REQUIRED", "缺少 runId");
    const run = findRunTrace(runId);
    if (!run || (run.ownerKey && run.ownerKey !== c.get("owner"))) {
      // 不存在与不属于自己统一 404（不泄漏存在性，与对话/审计同口径）。
      return errorJson(c, 404, "CHAT_TRACE_RUN_NOT_FOUND", "该运行不存在");
    }
    return c.json({ runId, spans: listSpanTraces(runId) });
  });

  // ---- Prometheus 指标（§可观测）：纯只读聚合，不新建数据源 ----
  // 与 trace / cost / audit 同口径：HTTP 侧只暴露本 owner 的指标，全局视角走 CLI 直读 JSONL。
  // 文本格式（不是 OTLP）：单机规模下先给一个能被抓的端点，缺的是 llm/tool 分层 span，不是导出格式。
  app.get("/chat/metrics", (c) => {
    const owner = c.get("owner");
    const days = Math.max(1, Math.min(90, Number(c.req.query("days")) || 7));
    const from = Date.now() - days * 86400_000;
    const runs = listRunTraces({ ownerKey: owner, limit: 200 }).filter((run) => run.at >= from);
    const audit = listAuditEvents({ ownerKey: owner, limit: 1000 }).filter((event) => event.at >= from);
    c.header("content-type", "text/plain; version=0.0.4; charset=utf-8");
    return c.body(buildMetrics({ runs, audit, release: getRelease() }));
  });

  // ---- 在线评测（P1）：把遥测回流成质量信号 ----
  // 与 trace / cost / audit 同口径：HTTP 侧只暴露本 owner 的，全局视角走 CLI 直读 JSONL。
  app.get("/chat/eval/runs", (c) => {
    const limit = Number(c.req.query("limit")) || 100;
    return c.json({ release: getRelease(), evals: listRunEvals({ ownerKey: c.get("owner"), limit }) });
  });

  app.get("/chat/eval/summary", (c) => {
    const days = Number(c.req.query("days")) || 7;
    return c.json({ release: getRelease(), summary: summarizeEval({ ownerKey: c.get("owner"), days }) });
  });

  // 行为异常（P2 / ASI09）：最近被判异常的运行。样本不足时不判（基线 counts 可见）。
  app.get("/chat/anomalies", (c) => {
    const limit = Number(c.req.query("limit")) || 50;
    return c.json({ release: getRelease(), anomalies: listAnomalies(c.get("owner"), limit) });
  });

  // 渐进式自主（P2 / ASI08）：展示当前自主度与收紧原因。只向下收紧，不放开权限。
  app.get("/chat/autonomy", (c) =>
    c.json({
      release: getRelease(),
      autonomy: autonomyFor(c.get("owner"), Number(process.env.MCP_MAX_TOOL_ROUNDS || 14)),
    }),
  );

  // MCP 服务器来源校验（P2 / ASI06）：命令形态是否与其首次登记一致（疑似被替换）。
  app.get("/mcp/provenance", (c) => c.json(verifyProvenance()));

  // 统一输出 schema 校验（P2 / LLM02·ASI10）：登记所有结构化输出的 schema 与其校验规则，
  // 供运维核对「哪些模型产出被收口校验、是否 fail-closed」。校验逻辑本身在 src/output-schema.ts，
  // 在工具执行边界对畸形结构 fail-closed（拒绝并回灌模型），此处只暴露清单。
  app.get("/chat/output-schema", (c) => c.json({ schemas: OUTPUT_SCHEMAS }));

  // ---- 成本计量（§12 最小版）：按日 / 模型聚合 + 预算告警；未配单价只计 token，不编造金额 ----
  app.get("/chat/cost/summary", (c) => {
    const days = Number(c.req.query("days")) || 7;
    return c.json(summarizeCost({ ownerKey: c.get("owner"), days }));
  });

  // ---- 安全审计留痕查询（写操作安全闸门 P0-7 的读侧）：只写不查等于半个能力 ----
  // 最小权限：HTTP 侧只返回本 owner 的事件与无主遗留事件，全局视角走 CLI 直读 JSONL。
  app.get("/chat/audit", (c) => {
    const decision = (c.req.query("decision") || "").trim();
    const events = listAuditEvents({
      ownerKey: c.get("owner"),
      limit: Number(c.req.query("limit")) || 100,
      ...(c.req.query("fromDay") ? { fromDay: c.req.query("fromDay") } : {}),
      ...(c.req.query("toDay") ? { toDay: c.req.query("toDay") } : {}),
      ...(c.req.query("tool") ? { tool: c.req.query("tool") } : {}),
      ...(decision ? { decision: decision as AuditDecision } : {}),
    });
    return c.json({ events });
  });

  // ---- 定时任务（§8：调度器复用对话任务底座；结果回投让用户回来就能看到）----
  app.get("/chat/schedules", async (c) => {
    const conversationId = c.req.query("conversationId") || undefined;
    let list = await listSchedules(c.get("owner"));
    if (conversationId) list = list.filter((s) => s.conversationId === conversationId);
    return c.json({ schedules: list });
  });

  app.post("/chat/schedules", async (c) => {
    const body = await readJson<{
      /** 建任务时所在的对话（可选）：只用来沿用它的 Agent 角色，结果回投的对话由服务端另建。 */
      conversationId?: string;
      prompt?: string;
      cron?: string;
      onceAt?: number;
      name?: string;
      mcpServers?: string[];
      /** 任务级技能勾选（目录名；服务端按清单过滤后落到任务会话与每期运行会话）。 */
      skills?: string[];
      notifyOn?: ScheduleNotifyOn[];
      /** 通知策略：always（缺省）/ on_alert（仅异常时推）。 */
      notifyPolicy?: string;
      /** 用途：report / alert。 */
      purpose?: string;
      locale?: string;
      /** Agent 角色（/support 这类非 generic 入口建任务时带上，专属对话按角色分槽）。 */
      agentId?: string;
      /** 每期结果的落点："new"（缺省，每期新会话）/ "same"（回投同一会话沿用上下文）。 */
      runMode?: string;
    }>(c);
    const owner = c.get("owner");
    // 与内置工具 `manage_schedule` 共用同一实现（§17）：建任务要连带建专属对话、配额校验、
    // MCP id 过滤与失败回滚，这些不能两处各写一套。
    const result = await createScheduleTask({
      ownerKey: owner,
      prompt: String(body.prompt || ""),
      name: body.name,
      cron: body.cron,
      onceAt: body.onceAt,
      mcpServers: body.mcpServers,
      skills: body.skills,
      notifyOn: body.notifyOn,
      notifyPolicy: pickNotifyPolicy(body.notifyPolicy),
      purpose: pickPurpose(body.purpose) as SchedulePurpose | undefined,
      locale: body.locale,
      sourceConversationId: body.conversationId,
      agentId: body.agentId,
      runMode: body.runMode === "same" || body.runMode === "new" ? (body.runMode as ScheduleRunMode) : undefined,
    });
    if (!result.ok) return errorJson(c, 400, result.code, result.error);
    return c.json({ schedule: result.schedule, conversation: result.conversation });
  });

  app.patch("/chat/schedules/:id", async (c) => {
    const body = await readJson<{
      name?: string;
      prompt?: string;
      cron?: string;
      onceAt?: number;
      enabled?: boolean;
      mcpServers?: string[];
      /** 任务级技能勾选（目录名；服务端按清单过滤）。 */
      skills?: string[];
      notifyOn?: ScheduleNotifyOn[];
      notifyPolicy?: string;
      purpose?: string;
      /** 每期结果的落点："new"（每期新会话）/ "same"（回投同一会话）；只影响此后的运行。 */
      runMode?: string;
      /** 未读期数：前端打开任一期会话后置 0。 */
      unreadRuns?: number;
    }>(c);
    if (body.cron !== undefined || body.onceAt !== undefined) {
      const timingError = validateTiming({ cron: body.cron, onceAt: body.onceAt });
      if (timingError) return errorJson(c, 400, "SCHEDULE_INVALID_TIME", timingError);
    }
    if (body.name !== undefined) {
      const reason = garbledTextReason(body.name);
      if (reason) return errorJson(c, 400, "SCHEDULE_INVALID", `任务名称${reason}`);
    }
    if (body.prompt !== undefined) {
      const reason = garbledTextReason(body.prompt);
      if (reason) return errorJson(c, 400, "SCHEDULE_INVALID", `任务内容${reason}`);
    }
    const before = await getSchedule(c.req.param("id"));
    const updated = await patchSchedule(c.req.param("id"), c.get("owner"), {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.prompt !== undefined ? { prompt: body.prompt } : {}),
      ...(body.onceAt !== undefined ? { onceAt: Number(body.onceAt) } : {}),
      ...(body.onceAt === undefined && body.cron !== undefined ? { cron: String(body.cron) } : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.mcpServers !== undefined ? { mcpServers: knownMcpIds(body.mcpServers) } : {}),
      ...(body.skills !== undefined ? { skills: knownSkillDirs(body.skills) } : {}),
      ...(body.notifyOn !== undefined ? { notifyOn: pickNotifyOn(body.notifyOn) } : {}),
      ...(body.notifyPolicy !== undefined ? { notifyPolicy: pickNotifyPolicy(body.notifyPolicy) } : {}),
      ...(body.purpose !== undefined
        ? { ...(pickPurpose(body.purpose) ? { purpose: pickPurpose(body.purpose)! } : {}) }
        : {}),
      ...(body.runMode === "same" || body.runMode === "new" ? { runMode: body.runMode as ScheduleRunMode } : {}),
      ...(body.unreadRuns !== undefined ? { unreadRuns: Number(body.unreadRuns) || 0 } : {}),
    });
    if (!updated) return errorJson(c, 404, "SCHEDULE_NOT_FOUND", "定时任务不存在");
    // 启停切换单独通知群：暂停 / 启用都推，让用户确认状态变化。与配置通知互斥——
    // 启用同时改了其它内容时只发「已启用」，不再叠一条配置更新，避免两条撞在一起。
    const enabledToggled = body.enabled !== undefined && before && before.enabled !== updated.enabled;
    if (enabledToggled) {
      await deliverScheduleToggle(updated, updated.enabled).catch((err) =>
        console.warn(`[scheduler] ${updated.id} 启停通知失败：${String((err as Error)?.message || err)}`),
      );
    } else if (
      before &&
      updated.enabled &&
      before.ownerKey === updated.ownerKey &&
      scheduleConfigChanged(before, updated)
    ) {
      // 编辑已启用任务的配置后立刻通知群：写明当前名称、用途、通知、频率、落点和任务内容。
      // 只改未读数或暂停任务不发。发送失败不让保存失败。
      await deliverScheduleConfigUpdate(updated).catch((err) =>
        console.warn(`[scheduler] ${updated.id} 配置更新通知失败：${String((err as Error)?.message || err)}`),
      );
    }
    return c.json({ schedule: updated });
  });

  app.delete("/chat/schedules/:id", async (c) => {
    // 只删任务本身。结果会话保留在对话列表里，不跟任务一起消失。
    const result = await deleteScheduleWithRuns(c.req.param("id"), c.get("owner"));
    if (!result.ok) return errorJson(c, 404, "SCHEDULE_NOT_FOUND", "定时任务不存在");
    return c.json({
      ok: true,
      removedConversations: result.removedConversations,
      keptConversations: result.keptConversations,
    });
  });

  // 立即执行：多跑一期，不改原来的 nextRunAt。reason 有内容时当作事件唤醒。
  app.post("/chat/schedules/:id/run", async (c) => {
    const body = await readJson<{ reason?: string }>(c);
    const updated = await requestScheduleRun(c.req.param("id"), c.get("owner"), body.reason);
    if (!updated) return errorJson(c, 404, "SCHEDULE_NOT_FOUND", "定时任务不存在");
    kickScheduleLoop();
    return c.json({ schedule: updated });
  });

  // 事件唤醒：与立即执行同一条路径，但一定带上唤醒说明（缺省「外部事件」）。
  app.post("/chat/schedules/:id/wake", async (c) => {
    const body = await readJson<{ reason?: string }>(c);
    const reason = String(body.reason || "").trim() || "外部事件";
    const updated = await requestScheduleRun(c.req.param("id"), c.get("owner"), reason);
    if (!updated) return errorJson(c, 404, "SCHEDULE_NOT_FOUND", "定时任务不存在");
    kickScheduleLoop();
    return c.json({ schedule: updated });
  });

  // 重启：清掉卡在「即将执行」的陈旧请求、重新启用、并触发一期运行（详见 schedules.restartSchedule）。
  app.post("/chat/schedules/:id/restart", async (c) => {
    const updated = await restartSchedule(c.req.param("id"), c.get("owner"));
    if (!updated) return errorJson(c, 404, "SCHEDULE_NOT_FOUND", "定时任务不存在");
    return c.json({ schedule: updated });
  });

  // ---- 结果投递通道（钉钉 / 飞书自定义机器人）----
  // 与 MCP 服务器同一形态：全局一份注册表，任务只存「用哪些通道」；凭据（webhook/密钥）只写不回显。
  app.get("/notify/channels", (c) => c.json({ channels: loadChannels().map(toPublicChannel) }));

  app.post("/notify/channels", async (c) => {
    const body = await readJson<NotifyChannelInput>(c);
    const existing = body.id ? getChannel(body.id) : null;
    const invalid = validateChannelInput(body, existing);
    if (invalid) return errorJson(c, 400, "NOTIFY_CHANNEL_INVALID", invalid);
    return c.json({ channel: toPublicChannel(upsertChannel(body)) });
  });

  app.delete("/notify/channels/:id", (c) => {
    const id = c.req.param("id");
    if (!deleteChannel(id)) return errorJson(c, 404, "NOTIFY_CHANNEL_NOT_FOUND", "通道不存在");
    return c.json({ ok: true });
  });

  // 测试发送：配完通道先自己发一条，别等任务到点才发现 webhook / 关键词配错。
  // 平台拒收（关键词不匹配、签名错）在这里是**业务结果而非 HTTP 错误** → 200 + ok:false + 原因。
  app.post("/notify/channels/:id/test", async (c) => {
    const channel = getChannel(c.req.param("id"));
    if (!channel) return errorJson(c, 404, "NOTIFY_CHANNEL_NOT_FOUND", "通道不存在");
    const summary = await deliverToChannels([channel], {
      title: `bx-agent · ${channel.label}`,
      body: "**通道连通性测试**：收到这条消息说明 webhook（含加签 / 关键词）配置正确。\nConnectivity test: if you can read this, the webhook works.",
    });
    return c.json({ ok: summary.ok, sent: summary.sent, ...(summary.error ? { error: summary.error } : {}) });
  });

  // ---- MCP 服务器管理（全局配置；凭据只写不回显）----
  app.get("/mcp/servers", (c) => c.json({ servers: loadServers().map(toPublic) }));

  app.post("/mcp/servers", async (c) => {
    const body = await readJson<Partial<McpServerConfig>>(c);
    const invalid = validateServerInput(body);
    if (invalid) return errorJson(c, 400, "MCP_SERVER_INVALID", invalid);
    // 管理端与聊天面板一样不许把 HTTP 连接器指向本机 / 私网（元数据接口等）。
    // 更新请求可省略 url，取已有配置做校验；显式开启 MCP_CUSTOM_ALLOW_PRIVATE 的内网部署除外。
    const id = String(body.id || "");
    const existing = id ? getServer(id) : null;
    const transport = body.transport || existing?.transport;
    const url = String(body.url || existing?.url || "");
    if (transport === "http" && url && !customMcpAllowsPrivate()) {
      let targetError: string | null;
      try {
        targetError = await checkFetchTarget(new URL(url));
      } catch {
        return errorJson(c, 400, "MCP_SERVER_INVALID", "连接器地址不是合法 URL");
      }
      if (targetError === FETCH_DNS_FAILED) {
        return errorJson(c, 400, "MCP_SERVER_UNRESOLVABLE", "连接器域名解析失败，请检查地址");
      }
      if (targetError) {
        return errorJson(c, 400, "MCP_SERVER_PRIVATE_TARGET", "连接器地址不能指向本机、私网或保留地址");
      }
    }
    const existed = connectorSlot(id) === "file";
    const saved = upsertServer(body as McpServerConfig);
    // 管理端改的是全局配置（stdio 可 spawn 子进程），与对话路径的 mcp_write 同口径留痕；
    // 管理端没有会话上下文，只记决策/工具/原因。
    appendAudit({ decision: "mcp_write", tool: saved.id, reason: existed ? "update" : "create" });
    return c.json({ server: toPublic(saved) });
  });

  app.delete("/mcp/servers/:id", async (c) => {
    const id = c.req.param("id");
    if (!deleteServer(id)) return errorJson(c, 404, "MCP_SERVER_NOT_FOUND", "服务器不存在");
    // 配置删除后断开连接，并从所有对话的启用集里摘除（避免悬空引用）。
    await disconnect(id);
    await pullMcpServerFromAllConversations(id);
    appendAudit({ decision: "mcp_write", tool: id, reason: "delete" });
    return c.json({ ok: true });
  });

  // 管理端与对话端共用一个重连处理器：reload 对未知 id 本就返回 null → 404，无需预检。
  // reload 的设计是「连接失败也返回带 error 的状态」，走到异常说明是真故障（如配置读取竞争）：
  // 接成 502 明确错误码，而不是裸 500——前端据此显示「重连失败」，而非「服务端内部错误」。
  const reloadMcpServerById = async (c: Context) => {
    // 该处理器同时挂在 /chat/* 上（全局中间件豁免路径），必须自己校验令牌：
    // reload 会断开并重建连接，stdio 服务器会重新 spawn 命令，不能只靠设备 cookie。
    const denied = adminDenied(c);
    if (denied) return denied;
    const id = c.req.param("id") || "";
    let status: Awaited<ReturnType<typeof reload>>;
    try {
      status = await reload(id);
    } catch (err) {
      console.warn(`[mcp:hub] reload threw ${id}: ${String((err as Error)?.message || err)}`);
      return errorJson(c, 502, "MCP_RELOAD_FAILED", "重连失败，请稍后重试或查看服务端日志");
    }
    if (!status) return errorJson(c, 404, "MCP_SERVER_NOT_FOUND", "服务器不存在");
    return c.json({ status });
  };
  app.post("/mcp/servers/:id/reload", reloadMcpServerById);

  // 子代理定义热重载：清缓存并在下次读取时重扫 subagents/*.md。
  // 路径不用 /chat/* 前缀，以便继承上面的管理令牌与限流（/chat/* 被显式豁免）。
  app.post("/subagents/reload", (c) => {
    const denied = adminDenied(c);
    if (denied) return denied;
    invalidateSubagentCache();
    return c.json({ types: listSubagentTypes().map((s) => s.name) });
  });

  // ---- 对话级 MCP 启用集（按对话持久化，不再是 cookie 级的全局启用集）----
  // 会话靠匿名 cookie 识别：首次访问要回写 cookie，否则每次请求都是新会话。
  app.get("/chat/mcp/servers", async (c) => {
    const session = c.get("session") as Session;
    const conversationId = c.req.query("conversationId") || session.activeConversationId || "";
    const owned = conversationId ? await conversationOwnedBy(conversationId, c.get("owner")) : false;
    const doc = owned && conversationId ? await getConversation(conversationId) : null;
    const available = listStatuses();
    const known = new Set(available.map((s) => s.id));
    const stored = doc?.mcpServers || [];
    // 只回报「当前配置里确实存在」的启用项：服务器被从 .env / 配置文件里移除后，
    // 对话的启用集里会留下悬空 id（服务器早没了、id 还在），原样回报会让前端按它计数——
    // 表现为面板里一个勾都没有、角标却显示 1。
    // 这里**只过滤、不落库**：GET 是安全方法，写操作由启动维护（pruneUnknownMcpServers）
    // 与写入路径（下面的 PUT、DELETE /mcp/servers/:id）负责。
    const enabled = stored.filter((id) => known.has(id));
    return c.json({ conversationId, available, enabled });
  });

  app.put("/chat/mcp/servers", async (c) => {
    const body = await readJson<{ conversationId?: string; enabled?: string[] }>(c);
    const session = c.get("session") as Session;
    const conversationId = await resolveConversation(
      session,
      typeof body.conversationId === "string" && body.conversationId ? body.conversationId : undefined,
      c.get("owner"),
    );
    if (await conversationNotFoundFor(c, conversationId)) {
      return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    }
    const doc = await getConversation(conversationId);
    const prev = new Set(doc?.mcpServers || []);
    const available = listStatuses();
    const known = new Set(available.map((s) => s.id));
    const next = new Set(
      (Array.isArray(body.enabled) ? body.enabled.filter((x): x is string => typeof x === "string") : []).filter(
        // 落盘前就挡住不存在的 id：悬空引用一旦写进对话文档，就只能靠读取时兜底（见上面的 GET）。
        (id) => known.has(id),
      ),
    );
    await patchConversation(conversationId, { mcpServers: [...next] });
    // 新勾选的立即建连（异步，不阻塞响应）；取消勾选的，只有当**没有任何对话**再用时才断开。
    const used = await listEnabledMcpServers();
    for (const id of next) if (!prev.has(id)) void connect(id);
    for (const id of prev) {
      if (next.has(id) || used.has(id)) continue;
      void disconnect(id);
    }
    return c.json({ conversationId, enabled: [...next], available });
  });

  // 对话里的「重连」不走管理员接口：面板上能看见的服务器，会话就可以重连（处理器与管理端共用）。
  app.post("/chat/mcp/servers/:id/reload", reloadMcpServerById);

  // 对话面板里添加远程连接器。只接受 HTTP，不接受本机命令。
  // 连接器写进全局注册表，配了管理员令牌就要带；地址不能指向本机或私网，除非显式放开。
  app.post("/chat/mcp/custom", async (c) => {
    const denied = adminDenied(c);
    if (denied) return denied;
    const body = await readJson<{ id?: string; label?: string; url?: string; headerName?: string; headerValue?: string }>(c);
    const built = buildCustomHttpConnector(body);
    if (!built.ok) return errorJson(c, 400, "MCP_SERVER_INVALID", built.error);
    const targetError = customMcpAllowsPrivate() ? null : await checkFetchTarget(new URL(built.server.url || ""));
    if (targetError === FETCH_DNS_FAILED) {
      return errorJson(c, 400, "MCP_SERVER_UNRESOLVABLE", "连接器域名解析失败，请检查地址");
    }
    if (targetError) {
      return errorJson(c, 400, "MCP_SERVER_PRIVATE_TARGET", "连接器地址不能指向本机、私网或保留地址");
    }
    const saved = upsertServer(built.server);
    void connect(saved.id);
    const session = c.get("session") as Session;
    let host = "";
    try {
      host = new URL(saved.url || "").host;
    } catch {
      host = "";
    }
    appendAudit({
      decision: "mcp_write",
      tool: saved.id,
      reason: "create",
      sessionId: session.id,
      ...(c.get("owner") ? { ownerKey: c.get("owner") } : {}),
      ...(host ? { argsSummary: [{ key: "host", value: host }] } : {}),
    });
    return c.json({ server: toPublic(saved) });
  });

  // 只移除对话面板添加的远程连接器。系统自带和本机命令仍走管理员接口。
  app.delete("/chat/mcp/custom/:id", async (c) => {
    const denied = adminDenied(c);
    if (denied) return denied;
    const id = c.req.param("id");
    const server = getServer(id);
    if (!isRemovableCustomConnector(server, connectorSlot(id))) {
      return errorJson(c, 404, "MCP_SERVER_NOT_FOUND", "只能移除在对话里添加的远程连接器");
    }
    if (!deleteServer(id)) return errorJson(c, 404, "MCP_SERVER_NOT_FOUND", "连接器不存在");
    await disconnect(id);
    await pullMcpServerFromAllConversations(id);
    const session = c.get("session") as Session;
    appendAudit({
      decision: "mcp_write",
      tool: id,
      reason: "delete",
      sessionId: session.id,
      ...(c.get("owner") ? { ownerKey: c.get("owner") } : {}),
    });
    return c.json({ ok: true });
  });

  // ---- 对话级技能（Skills）启用集：与 MCP 启用集同构（按对话持久化）----
  // available = skills 目录索引（name/description/dir）；enabled = 用户勾选的目录名。
  app.get("/chat/skills", async (c) => {
    const session = c.get("session") as Session;
    const conversationId = c.req.query("conversationId") || session.activeConversationId || "";
    const owned = conversationId ? await conversationOwnedBy(conversationId, c.get("owner")) : false;
    const doc = owned && conversationId ? await getConversation(conversationId) : null;
    const knownSkills = new Set(listEnabledSkillDirs());
    return c.json({
      conversationId,
      // 面板只列**可勾选**的技能：按对话角色过滤（观影对话只见 generic + movie 技能），
      // 并排除默认生效的技能（`default: true`，它们本来就随索引生效，不需要用户勾选）。
      available: listSelectableSkillMetas(doc?.agentId || "generic"),
      enabled: (doc?.skillsEnabled || []).filter((dir) => knownSkills.has(dir)),
    });
  });

  app.put("/chat/skills", async (c) => {
    const body = await readJson<{ conversationId?: string; enabled?: string[] }>(c);
    const session = c.get("session") as Session;
    const conversationId = await resolveConversation(
      session,
      typeof body.conversationId === "string" && body.conversationId ? body.conversationId : undefined,
      c.get("owner"),
    );
    if (await conversationNotFoundFor(c, conversationId)) {
      return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    }
    // 只接受全局开着、文件还在的目录名。不按角色收窄：观影技能只写了 roles: movie，
    // 用通用清单过滤会把合法勾选丢掉。关掉或不存在的目录不落库。
    const known = new Set(listEnabledSkillDirs());
    const next = [...new Set((Array.isArray(body.enabled) ? body.enabled : []).filter((x) => typeof x === "string" && known.has(x)))];
    await patchConversation(conversationId, { skillsEnabled: next });
    const doc = await getConversation(conversationId);
    return c.json({
      conversationId,
      enabled: next,
      available: listSelectableSkillMetas(doc?.agentId || "generic"),
    });
  });

  function skillAudit(c: Context, dir: string, reason: string) {
    const session = c.get("session") as Session | undefined;
    appendAudit({
      decision: "skill_write",
      tool: dir,
      reason,
      ...(session?.id ? { sessionId: session.id } : {}),
      ...(c.get("owner") ? { ownerKey: c.get("owner") } : {}),
    });
  }

  // ---- 技能目录（管理页）：与对话勾选 /chat/skills 分开 ----
  app.get("/skills", (c) => c.json({ skills: listSkillCatalog() }));

  app.get("/skills/:dir", (c) => {
    const doc = readSkillDocument(c.req.param("dir"));
    if (!doc) return errorJson(c, 404, "SKILL_NOT_FOUND", "技能不存在");
    return c.json(doc);
  });

  app.post("/skills", async (c) => {
    const denied = adminDenied(c);
    if (denied) return denied;
    const body = await readJson<{ dir?: string; name?: string; description?: string; roles?: string[]; body?: string }>(c);
    const result = createLocalSkill(body);
    if (!result.ok) return errorJson(c, result.status, result.code, result.error);
    skillAudit(c, result.skill.dir, "create");
    return c.json({ skill: result.skill, ...(result.warning ? { warning: result.warning } : {}) });
  });

  app.post("/skills/import", async (c) => {
    const denied = adminDenied(c);
    if (denied) return denied;
    const form = await c.req.parseBody();
    const dir = typeof form.dir === "string" ? form.dir : "";
    const file = form.file;
    if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") {
      return errorJson(c, 400, "SKILL_ARCHIVE_INVALID", "请上传 SKILL.md 或只含该文件的 zip");
    }
    const buf = Buffer.from(await (file as Blob).arrayBuffer());
    if (buf.length > 256 * 1024) return errorJson(c, 400, "SKILL_TOO_LARGE", "技能文件不能超过 256 KiB");
    const isZip = buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;
    if (isZip) {
      const extracted = extractSkillMdFromZip(buf);
      if (!extracted.ok) return errorJson(c, 400, "SKILL_ARCHIVE_INVALID", extracted.error);
      const result = importLocalSkillText(dir, extracted.text);
      if (!result.ok) return errorJson(c, result.status, result.code, result.error);
      skillAudit(c, result.skill.dir, "import");
      return c.json({ skill: result.skill, ...(result.warning ? { warning: result.warning } : {}) });
    }
    const result = importLocalSkillText(dir, buf.toString("utf-8"));
    if (!result.ok) return errorJson(c, result.status, result.code, result.error);
    skillAudit(c, result.skill.dir, "import");
    return c.json({ skill: result.skill, ...(result.warning ? { warning: result.warning } : {}) });
  });

  app.put("/skills/:dir/enabled", async (c) => {
    const denied = adminDenied(c);
    if (denied) return denied;
    const body = await readJson<{ enabled?: boolean }>(c);
    if (typeof body.enabled !== "boolean") return errorJson(c, 400, "SKILL_ENABLED_INVALID", "enabled 必须是布尔值");
    const dir = c.req.param("dir");
    const result = setSkillEnabled(dir, body.enabled);
    if (!result.ok) return errorJson(c, result.status, result.code, result.error);
    skillAudit(c, dir, body.enabled ? "enable" : "disable");
    return c.json({ skill: result.skill });
  });

  app.put("/skills/:dir", async (c) => {
    const denied = adminDenied(c);
    if (denied) return denied;
    const body = await readJson<{ name?: string; description?: string; roles?: string[]; body?: string }>(c);
    const result = updateLocalSkill(c.req.param("dir"), body);
    if (!result.ok) return errorJson(c, result.status, result.code, result.error);
    skillAudit(c, result.skill.dir, "update");
    return c.json({ skill: result.skill, ...(result.warning ? { warning: result.warning } : {}) });
  });

  app.delete("/skills/:dir", async (c) => {
    const denied = adminDenied(c);
    if (denied) return denied;
    const dir = c.req.param("dir");
    const result = deleteLocalSkill(dir);
    if (!result.ok) return errorJson(c, result.status, result.code, result.error);
    await pullSkillFromAllConversations(dir);
    skillAudit(c, dir, "delete");
    return c.json({ ok: true, notice: "已从各对话勾选中消失" });
  });

  // ---- 工具调用二次确认回调（一次性票据 + 会话归属校验，写操作安全闸门 P0-4）----
  app.post("/chat/confirm", async (c) => {
    const body = await readJson<{
      ticket?: string;
      callId?: string;
      confirmed?: boolean;
      grantRead?: boolean;
      /** 澄清类票据带回的选项值（结构化澄清 request_clarification）。 */
      value?: string;
    }>(c);
    // ticket 为主；callId 仅作旧前端兼容，但同样必须通过会话归属校验。
    const ticket = body.ticket || body.callId;
    if (!ticket) return errorJson(c, 400, "CHAT_CONFIRM_MISSING_TICKET", "缺少 ticket");
    const session = c.get("session") as Session;
    const res = answerConfirmation(ticket, session.id, body.confirmed === true, body.value);
    if (!res.ok) {
      appendAudit({
        kind: "gate",
        decision: "ownership_mismatch",
        sessionId: session.id,
        tool: "(confirm)",
        reason: res.reason,
        ticket,
      });
      return errorJson(c, 403, "CHAT_CONFIRM_OWNERSHIP_MISMATCH", res.reason || "该确认不属于当前会话");
    }
    // 会话级只读授权：批准时勾选 → 把该服务器写进对话 readGrants（仅对未声明级别工具生效）。
    if (body.grantRead === true && body.confirmed === true && res.conversationId && res.serverId) {
      await addConversationReadGrant(res.conversationId, res.serverId);
      appendAudit({
        kind: "gate",
        decision: "grant_read",
        sessionId: session.id,
        conversationId: res.conversationId,
        server: res.serverId,
        tool: "(confirm)",
        ticket,
      });
    }
    return c.json({ ok: true, confirmed: body.confirmed === true });
  });

  app.get("/models", (c) =>
    c.json({
      models: listModels().map((m) => ({
        id: m.id,
        label: m.label,
        provider: m.provider,
        source: resolveModelSource(m.baseUrl, m.provider),
        vision: m.vision,
      })),
    }),
  );

  // 一轮对话：用户输入 → 后台任务 → 流式回包（HTTP Streamable，NDJSON 分块）。
  // 执行与推送解耦：HTTP 连接只是订阅者；断开（停止按钮之外的断网/关页）任务照跑，
  // 收束后结果回投进对话消息快照，重连可用 GET /chat/task/events 续传。
  app.post("/chat/stream", async (c) => {
    try {
      const body = await readJson<{ text?: string; model?: string; images?: string[]; attachments?: string[]; conversationId?: string; agentId?: string; timeZone?: string; toolAllowlist?: string[] }>(c);
      const text = String(body.text || "").trim().slice(0, MAX_INPUT_LEN);
      if (!text) return errorJson(c, 400, "CHAT_EMPTY_INPUT", "请输入内容");
      if (body.agentId !== undefined && body.agentId !== "" && !hasRole(body.agentId)) {
        return errorJson(c, 400, "AGENT_ROLE_UNKNOWN", `未知 Agent 角色：${body.agentId}`);
      }
      const session = c.get("session") as Session;

      // 解析本次所属对话（thread）：显式传入优先；否则按角色取活跃对话
      // （首次访问会创建「默认对话」并把旧 session.messages / mcpServers 迁移进去）。
      const conversationId = await resolveConversation(
        session,
        typeof body.conversationId === "string" ? body.conversationId : undefined,
        c.get("owner"),
        typeof body.agentId === "string" && body.agentId ? body.agentId : undefined,
      );
      // 归属守卫：别人的对话统一 404（不泄漏存在性）。
      if (await conversationNotFoundFor(c, conversationId)) {
        return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
      }
      // 活跃槽按**会话自身角色**归位（generic 走旧字段；其余角色走分槽映射，多 Agent 页面互不顶掉）。
      // 不用页面角色 body.agentId：在 /generic 页打开并回复一条 support 会话时，按页面角色写会把
      // support 会话塞进 generic 槽、污染 generic 首屏恢复（见 docs/cross-role-restore-scoping.md）。
      const convDoc = await getConversation(conversationId);
      const rawAgent = convDoc?.agentId;
      const slotAgent = rawAgent && rawAgent !== "generic" && hasRole(rawAgent) ? rawAgent : "generic";
      if (slotAgent === "generic") {
        if (session.activeConversationId !== conversationId) {
          session.activeConversationId = conversationId;
          touchSession(session);
        }
      } else if (session.activeByAgent?.[slotAgent] !== conversationId) {
        session.activeByAgent = session.activeByAgent || {};
        session.activeByAgent[slotAgent] = conversationId;
        touchSession(session);
      }

      // 抢占判定（先判定、不立即取消）：同一对话已有任务在跑时，是否可由新消息接管。
      // - 无人值守（定时任务）运行：不抢占，退回 409 排队语义（§12.4 R07）。
      // - 会话 sendMode="queue"：不抢占，新消息走 409 → 前端入队，等上一轮成功收束后按序发。
      // - 其余（含另一标签页占用，或默认抢占档）：取消旧任务并由新任务接管（Interrupt 档，见 §4）。
      // 入口限流（§5/§13）：每 owner 每分钟次数；429 带 Retry-After。
      // 重要：限流在「任何取消之前」（§12.3 R06）——被 429 拒绝时旧任务不应被取消。
      const owner = c.get("owner");
      const preemptTarget = getRunningTask(conversationId);
      const canPreempt = !!preemptTarget && !preemptTarget.unattended && convDoc?.sendMode !== "queue";
      // 并发计数扣除只针对「本 owner 自己的」任务：无主对话 !ownerKey 对所有 owner 可写，
      // 若被别的设备发起的任务占用，本 owner 的 countRunningForOwner 本就不含它，再减 1 会绕过上限。
      const preemptIsMine = !!preemptTarget && !!owner && preemptTarget.ownerKey === owner;
      // 不可抢占（定时任务 / 会话 queue 档）：保留原 409 排队语义。
      // 必须在任何 429 限流之前判定：这些请求本轮不 startTask，若被限流拦成 429，
      // 前端不认该码、消息既不抢占也不入队会静默丢失；同时不该白白消耗 owner 的每分钟配额。
      if (preemptTarget && !canPreempt) {
        return errorJson(c, 409, "CONVERSATION_BUSY", "该对话正在生成中：消息可排队，或先停止当前生成");
      }
      const rate = hitRateLimit(`stream:${owner}`, RATE_STREAM_PER_MIN);
      if (!rate.allowed) {
        c.header("Retry-After", String(rate.retryAfterSec));
        return errorJson(c, 429, "CHAT_RATE_LIMITED", `发起太频繁，请 ${rate.retryAfterSec} 秒后再试`);
      }
      // 并发上限：抢占同对话只是「替换」而非「新增」并发，故计数时排除 preemptTarget。
      if (RATE_CONCURRENT_PER_OWNER > 0) {
        const concurrentExcludingPreempt = countRunningForOwner(owner) - (canPreempt && preemptIsMine ? 1 : 0);
        if (concurrentExcludingPreempt >= RATE_CONCURRENT_PER_OWNER) {
          return errorJson(c, 429, "CHAT_CONCURRENT_LIMITED", `同时运行的对话数已达上限（${RATE_CONCURRENT_PER_OWNER}），请稍候`);
        }
      }
      // 所有校验通过 → 执行抢占（取消旧任务并发 cancelled 事件）+ 开新任务。
      if (canPreempt) {
        cancelTask(conversationId);
      }
      const task = startTask({ conversationId, userText: text, ownerKey: owner });
      const timeZone = normalizeTimeZone(body.timeZone) || normalizeTimeZone(session.preferences?.timeZone);
      if (timeZone && session.preferences?.timeZone !== timeZone) {
        session.preferences = { ...(session.preferences || {}), timeZone };
        touchSession(session);
      }
      void consumeTask(task, {
        model: typeof body.model === "string" ? body.model : undefined,
        images: Array.isArray(body.images) ? body.images.filter((x): x is string => typeof x === "string") : [],
        attachments: Array.isArray(body.attachments)
          ? body.attachments.filter((x): x is string => typeof x === "string")
          : [],
        sessionId: session.id,
        ownerKey: owner,
        ...(timeZone ? { timeZone } : {}),
        ...(Array.isArray(body.toolAllowlist)
          ? { toolAllowlist: body.toolAllowlist.filter((x): x is string => typeof x === "string") }
          : {}),
      });

      const stream = streamNdjson(async (send) => {
        try {
          for await (const event of followTask(task)) {
            send(event);
          }
        } finally {
          // 订阅结束（正常收束 / 客户端断开）：摘除唤醒器并标记无订阅者。
          detachTask(task);
        }
      });
      // 任务 id 交给客户端：续传时原样带回来，避免「上一轮的游标 + 新一轮的事件」串流（见 /chat/task/events）。
      // 必须走 `c.header()`：中间件（安全头）会用上下文里的头重建最终响应，直接设在 Response 对象上会被丢掉。
      c.header("X-Chat-Task-Id", task.id);
      return stream;
    } catch (error) {
      console.error("[chat/stream] error:", error);
      return errorJson(c, 500, "CHAT_STREAM_FAILED", CLIENT_INTERNAL_ERROR);
    }
  });

  // ---- 异步任务端点（断线续传 / 显式取消 / 状态查询）----

  // 断线重连续传：从客户端游标处续读（内存优先，其次留档），必要时继续跟随。
  //  - 游标 = 客户端最后消费到的 `seq`：优先 `?from=`，也接受 SSE 习惯的 `Last-Event-ID` 头；缺省 0 = 从头。
  //  - `taskId`（可选）：客户端带上「这一轮」的任务 id，**防跨轮串流**——同一对话里旧游标配上新一轮的
  //    事件，会把 B 轮的输出画进 A 轮的气泡；不匹配一律按「没有可续传的任务」处理。
  //  - 进程重启后内存注册表为空，这里退回**留档**（`task-store`）：把断线期间产出的事件补齐，
  //    再按留档里的状态如实收口。能续的是「流的读取」，不是「这一轮的执行」（见 chat-tasks 注释）。
  app.get("/chat/task/events", async (c) => {
    const conversationId = c.req.query("conversationId") || "";
    if (await conversationUnreadableFor(c, conversationId)) {
      return errorJson(c, 404, "CHAT_TASK_NOT_FOUND", "该对话没有进行中或留档期内可续传的任务");
    }
    const rawFrom = c.req.query("from") ?? c.req.header("last-event-id") ?? "0";
    const parsedFrom = Number(rawFrom);
    const from = Number.isFinite(parsedFrom) ? Math.max(0, Math.floor(parsedFrom)) : 0;
    const wantTaskId = (c.req.query("taskId") || "").trim();
    const task = getRunningTask(conversationId) || getRetainedTask(conversationId);
    // 内存任务与本轮游标不匹配（被抢占的旧轮）：不要立刻 404——旧轮的终态与 wrapup 正文
    // 仍按 taskId 存在留档里（R34），下面会精确取回。直接 404 会让 R33 的收尾文本永远拿不到。
    const taskMatches = task && (!wantTaskId || task.id === wantTaskId);
    if (task && taskMatches) {
      return streamNdjson(async (send) => {
        let sawDone = false;
        for await (const event of followTask(task, from)) {
          if (event.type === "done") sawDone = true;
          send(event);
        }
        // 已收束的任务：客户端游标可能已经在末尾（没有可回放的事件）——补一个终态，别让连接悬着。
        if (!sawDone && task.status !== "running") send({ type: "done" });
      });
    }
    // 内存里没有这一轮：读留档（跨进程续传）。断线期间产出的事件照旧按游标补齐。
    // 带上 wantTaskId 按 taskId 精确取该轮留档（同一对话可有多轮留档，防跨轮串流）。
    const persisted = await loadTaskForResume(conversationId, wantTaskId || undefined);
    if (persisted && (!wantTaskId || persisted.record.taskId === wantTaskId)) {
      const { record, canContinue } = persisted;
      return streamNdjson(async (send) => {
        for (const event of replayRecord(record, from)) send(event);
        // 收口语由**留档的真实状态**决定，不能一律说「被中断」：
        //   · interrupted：进程重启留下的半截 → 说清「已产出的都补齐了，未完成的部分请重新发起」；
        //   · success / cancelled / failed：当时连接断了，但这一轮其实**已经跑完** → 正常收束，
        //     误报「中断」会让用户以为结果不完整（而它一字不少）；
        //   · 还在别处跑（canContinue）：只能补发已落库的部分，如实说明。
        if (canContinue) {
          send({
            type: "error",
            error: { code: "CHAT_TASK_ELSEWHERE", defaultMessage: TASK_ELSEWHERE_NOTICE },
            message: TASK_ELSEWHERE_NOTICE,
          });
        } else if (record.status === "interrupted") {
          send({
            type: "error",
            error: { code: "CHAT_TASK_INTERRUPTED", defaultMessage: TASK_INTERRUPTED_NOTICE },
            message: TASK_INTERRUPTED_NOTICE,
          });
        }
        send({ type: "done" });
      });
    }
    const finished = getLastTaskSummary(conversationId);
    if (!finished) {
      return errorJson(c, 404, "CHAT_TASK_NOT_FOUND", "该对话没有进行中或留档期内可续传的任务");
    }
    // 已收束且留档已过期（缓冲与落档都回收了）：给一个明确的终态，不假装还能续读。
    return streamNdjson(async (send) => {
      send({ type: "error", error: { code: "CHAT_TASK_ALREADY_SETTLED", defaultMessage: "任务已收束，结果已回投到对话记录" }, message: "任务已收束" });
      send({ type: "done" });
    });
  });

  // 显式取消（前端「停止」按钮）：协作式中止，abort 信号贯穿模型调用与工具执行。
  // 归属守卫：不能取消别人的任务（不存在/别人的对话统一 running=false，不泄漏）。
  app.post("/chat/cancel", async (c) => {
    const body = await readJson<{ conversationId?: string }>(c);
    const conversationId = String(body.conversationId || "").trim();
    if (!conversationId) return errorJson(c, 400, "CHAT_TASK_MISSING_CONVERSATION", "缺少 conversationId");
    if (await conversationNotFoundFor(c, conversationId)) {
      return c.json({ ok: false, running: false });
    }
    // 显式 Stop 不取消无人值守任务（定时任务）：它的生命周期由调度器管，本地一次误点不该掐断
    // 并触发 IM 失败通知。抢占路径已在 /chat/stream 单独判 unattended 返回 409。
    const ok = cancelTask(conversationId, false);
    if (ok) cancelSubagentsOfConversation(conversationId);
    return c.json({ ok, running: isTaskRunning(conversationId) });
  });

  // 独立取消某一个运行中的子代理（不影响主代理继续运行）。
  app.post("/chat/subagent/:conversationId/:subagentId/cancel", async (c) => {
    const conversationId = c.req.param("conversationId");
    const subagentId = c.req.param("subagentId");
    if (await conversationNotFoundFor(c, conversationId)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const cancelled = cancelSubagent(conversationId, subagentId);
    return c.json({ ok: true, cancelled });
  });

  // 任务状态（跑没跑、最近一次收束摘要），供前端断线后判断「后台还在跑吗」。
  // `lastEventSeq` = 当前事件序号上界：客户端据此判断自己的游标落后多少（也便于排障）。
  app.get("/chat/task/status", async (c) => {
    const conversationId = c.req.query("conversationId") || "";
    const readable = !(await conversationUnreadableFor(c, conversationId));
    const task = readable ? getRunningTask(conversationId) : undefined;
    let last = readable ? getLastTaskSummary(conversationId) : undefined;
    // 进程重启后内存注册表为空：退回留档——「上次那一轮跑到什么状态」仍然可见（running 恒为 false），
    // 前端据此才能如实收口，而不是一律显示「没有任务」。留档仍新鲜则说明是别的实例在跑（多实例部署）。
    if (readable && !task && !last) {
      const persisted = await loadTaskForResume(conversationId);
      if (persisted) {
        const { record, canContinue } = persisted;
        const settledAt = record.settledAt ?? record.updatedAt;
        last = {
          id: record.taskId,
          conversationId,
          status: canContinue ? "running" : record.status,
          startedAt: record.startedAt,
          settledAt,
          durationMs: Math.max(0, settledAt - record.startedAt),
          outcomePersisted: false,
        };
      }
    }
    return c.json({
      conversationId,
      running: Boolean(task),
      ...(task
        ? {
            task: {
              id: task.id,
              startedAt: task.startedAt,
              elapsedMs: Date.now() - task.startedAt,
              live: task.live,
              lastEventSeq: task.seq,
              userText: task.userText,
            },
          }
        : {}),
      ...(last ? { last } : {}),
    });
  });

  // ---- 长期记忆（跨对话注入的小体积事实，持久化在 .data/memory.json；按 owner 隔离）----
  // 附带完整性校验结果（ASI04）：记忆会被无条件拼进每一轮系统提示，
  // 被带外篡改必须能被看见。只报不管——改数据留给用户决定。
  app.get("/chat/memory", (c) =>
    c.json({ memory: listMemory(c.get("owner")), integrity: verifyMemoryIntegrity() }),
  );

  app.post("/chat/memory", async (c) => {
    const body = await readJson<{ text?: string }>(c);
    const text = String(body.text || "").trim();
    if (!text) return errorJson(c, 400, "MEMORY_EMPTY_TEXT", "请输入要记住的内容");
    return c.json({ memory: addMemory(text, c.get("owner")) });
  });

  // 删单条；不带 id 的 DELETE /chat/memory 表示清空（只清自己可见的）。
  app.delete("/chat/memory/:id", (c) => c.json({ ok: removeMemory(c.req.param("id"), c.get("owner")) }));
  app.delete("/chat/memory", (c) => {
    clearMemory(c.get("owner"));
    return c.json({ ok: true });
  });

  // 观影助手：原「个性化推荐 / 画像 / 反馈」5 个 HTTP 端点已于 2026-09-18 随推荐管线一并移除
  // （前端推荐面板先被删除，而这条离线管线又是豆瓣 MCP 专用：换源 TMDb 后工具名与返回格式都变了）。
  // 口味记录仍有入口：内置工具 `record_watched_movies`（builtins.ts）直接写画像，不经 HTTP。

  // ---- 聊天记录持久化 ----
  app.get("/chat/conversations", async (c) => {
    // 归属过滤：只看自己创建的 + 无主遗留（升级前的旧数据）。
    const includeArchived = c.req.query("includeArchived") === "1";
    // 多 Agent 分槽：?agentId=movie 只返回观影对话（generic 含缺省 agentId 的旧数据）。
    const agentId = c.req.query("agentId") || undefined;
    const list = await listConversations(c.get("owner"), includeArchived, agentId);
    // running：该对话是否有正在进行的流（进程内存态，不持久化），供侧栏标记"生成中"。
    const conversations = list.map((doc) => ({ ...doc, running: isTaskRunning(doc.id) }));
    const etag = etagOf(
      JSON.stringify([
        c.get("owner") || "",
        includeArchived ? 1 : 0,
        agentId || "",
        conversations.map((d) => [
          d.id,
          d.updatedAt,
          d.messageCount ?? 0,
          d.running ? 1 : 0,
          d.title,
          d.archived ? 1 : 0,
          d.pinnedAt ?? 0,
          d.sortOrder ?? 0,
        ]),
      ]),
    );
    if (etagMatches(c.req.header("If-None-Match"), etag)) return notModified(c, etag);
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    return c.json({ conversations });
  });

  app.post("/chat/conversations", async (c) => {
    const body = await readJson<{ id?: string; title?: string; agentId?: string; fullAccess?: boolean }>(c);
    // 角色合法性在服务端判定（前端不实现角色逻辑）；未知角色直接拒绝，防脏数据。
    if (body.agentId !== undefined && !hasRole(body.agentId)) {
      return errorJson(c, 400, "AGENT_ROLE_UNKNOWN", `未知 Agent 角色：${body.agentId}`);
    }
    // 客户端可以自带 id（幂等新建），但 id 已属于别人时一律按不存在处理：
    // createConversation 是按 id upsert，放过去就会改写对方标题并把整份对话回给调用方。
    if (body.id && (await getConversation(body.id)) && (await conversationNotFoundFor(c, body.id))) {
      return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    }
    const id = body.id || `conv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const agentId = body.agentId || "generic";
    // 新对话的 MCP 启用集由角色默认决定（通用助手默认 bi）。不在这里传空数组，空数组会盖掉默认勾选。
    // fullAccess：显式传入 > 角色默认（如客服 false）> true——不传字段才走角色默认，不能写成 !!body.fullAccess。
    const doc = await createConversation({
      id,
      title: body.title || "新对话",
      ownerKey: c.get("owner"),
      ...(agentId !== "generic" ? { agentId } : {}),
      ...(typeof body.fullAccess === "boolean" ? { fullAccess: body.fullAccess } : {}),
    });
    // 新建即激活：让仍不带 conversationId 的旧客户端也落在新对话上，
    // 否则回退到 activeConversationId 会读到上一个对话的启用集（新对话看起来"默认勾了 MCP"）。
    const session = c.get("session") as Session;
    if (agentId === "generic") session.activeConversationId = id;
    else {
      session.activeByAgent = session.activeByAgent || {};
      session.activeByAgent[agentId] = id;
    }
    touchSession(session);
    return c.json({ conversation: { ...doc, running: isTaskRunning(id) } });
  });

  app.post("/chat/conversations/:id/messages", async (c) => {
    const id = c.req.param("id");
    if (await conversationNotFoundFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const body = await readJson<{ messages?: StoredMessage[]; title?: string; base?: number; full?: boolean }>(c);
    if (!Array.isArray(body.messages)) {
      return errorJson(c, 400, "CHAT_CONVERSATION_INVALID_MESSAGES", "messages 必须为数组");
    }
    await upsertMessages({ id, messages: body.messages, title: body.title, base: body.base, full: body.full });
    return c.json({ ok: true });
  });

  app.delete("/chat/conversations/:id", async (c) => {
    const id = c.req.param("id");
    if (await conversationNotFoundFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    cancelTask(id); // 解耦后必须先中止后台任务：否则任务收束时的 upsert 会「复活」已删对话
    await deleteConversation(id);
    fsRemoveConversation(id); // 级联清理该对话的虚拟工作区
    // 运行记录一致性：清掉任务 runs[] 里指向该会话的条目，免得侧栏留「幽灵运行记录」。
    await pruneRunsOfConversation(c.get("owner"), id).catch(() => undefined);
    // 删掉的正好是活跃对话时清空指针，避免回退到一个已不存在的 id。
    // generic 走旧字段；其余角色走 activeByAgent——两种槽都要清（否则非 generic 页恢复会读到已删除的 id，
    // 留下悬空指针；见 docs/cross-role-restore-scoping.md）。
    const session = c.get("session") as Session;
    let slotChanged = false;
    if (session.activeConversationId === id) {
      session.activeConversationId = "";
      slotChanged = true;
    }
    if (session.activeByAgent) {
      for (const [role, activeId] of Object.entries(session.activeByAgent)) {
        if (activeId === id) {
          delete session.activeByAgent[role];
          slotChanged = true;
        }
      }
    }
    if (slotChanged) touchSession(session);
    return c.json({ ok: true });
  });

  app.post("/chat/conversations/:id/clear", async (c) => {
    const id = c.req.param("id");
    if (await conversationNotFoundFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    await clearConversation(id);
    return c.json({ ok: true });
  });

  // ---- 对话级设置与上下文（thread）----
  // 列表接口不带 messages / context（体积大），切对话时用它单独取尾部快照。
  app.get("/chat/conversations/:id", async (c) => {
    const id = c.req.param("id");
    const meta = await readableConversationMeta(c, id);
    if (!meta) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    // 返回时带 running：支持"刷新后仍能看到该对话在生成中"（例如另一标签页在跑）。
    const running = isTaskRunning(id);
    const etag = etagOf(
      `${c.get("owner") || ""}|${id}|${meta.updatedAt}|${meta.messageCount}|${meta.contextSeq ?? 0}|${running ? 1 : 0}`,
    );
    // 5s 轮询绝大多数轮次没有新消息：304 无正文，省掉整段对话的 Mongo 读取与 JSON 序列化。
    if (etagMatches(c.req.header("If-None-Match"), etag)) return notModified(c, etag);
    // 详情只给 UI 快照：不传 context / summary，前端契约不含这些字段。
    const doc = await getConversation(id, { includeContext: false });
    if (!doc) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    return c.json({ conversation: { ...doc, running } });
  });

  // 待发队列上限：PATCH 与原子入队共用同一口径。
  const QUEUE_CAP = 20;

  // 更新对话设置：标题 / 模型 / MCP 启用集 / 语言 / 待发队列 / 置顶（未提供的字段保持不变）。
  app.patch("/chat/conversations/:id", async (c) => {
    const id = c.req.param("id");
    if (await conversationNotFoundFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const body = await readJson<{
      title?: string;
      model?: string;
      mcpServers?: string[];
      locale?: string;
      pendingQueue?: PendingMessage[];
      pinnedAt?: number | null;
      archived?: boolean;
      /** 免打扰：静默该对话的后台完成提醒。 */
      muted?: boolean;
      /** 完全访问：false = 恢复写/破坏性操作的逐项确认卡（前端「完全访问」开关走这里）。 */
      fullAccess?: boolean;
      /** 生成中再次发送的模式：preempt（默认抢占）/ queue（排队等待）。非法值忽略。 */
      sendMode?: string;
    }>(c);
    const patch: ConversationPatch = {};
    if (typeof body.title === "string") patch.title = body.title;
    if (typeof body.model === "string") patch.model = body.model;
    if (Array.isArray(body.mcpServers)) {
      patch.mcpServers = body.mcpServers.filter((x): x is string => typeof x === "string");
    }
    if (typeof body.locale === "string") patch.locale = body.locale;
    if (Array.isArray(body.pendingQueue)) {
      // 整体 PATCH 曾经可绕过 QUEUE_CAP 与形状校验：这里补齐服务端边界，
      // 客户端删/改/排序仍可用 PATCH，但不能塞入畸形项或超限队列。
      if (body.pendingQueue.length > QUEUE_CAP) {
        return errorJson(c, 400, "CHAT_QUEUE_FULL", "排队消息已达上限");
      }
      const valid = body.pendingQueue.every(
        (item) =>
          item &&
          typeof item.text === "string" &&
          typeof item.at === "number" &&
          (!item.images || Array.isArray(item.images)) &&
          (!item.docs || Array.isArray(item.docs)),
      );
      if (!valid) return errorJson(c, 400, "BAD_REQUEST", "队列消息格式无效");
      patch.pendingQueue = body.pendingQueue;
    }
    // 置顶：null = 取消置顶，数字 = 置顶时间戳。
    if (body.pinnedAt === null) patch.pinnedAt = null;
    else if (typeof body.pinnedAt === "number") patch.pinnedAt = body.pinnedAt;
    if (typeof body.archived === "boolean") patch.archived = body.archived;
    if (typeof body.fullAccess === "boolean") patch.fullAccess = body.fullAccess;
    if (typeof body.muted === "boolean") patch.muted = body.muted;
    if (body.sendMode === "preempt" || body.sendMode === "queue") patch.sendMode = body.sendMode;
    const updated = await patchConversation(id, patch);
    if (!updated) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    return c.json({ conversation: updated });
  });

  // 待发队列原子入队（B6）：多标签 / 自动出队并发下，整体 PATCH 会互相覆盖丢项，这里走 $push。
  app.post("/chat/conversations/:id/queue/enqueue", async (c) => {
    const id = c.req.param("id");
    if (await conversationNotFoundFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const body = await readJson<PendingMessage>(c);
    if (!body || typeof body.text !== "string" || typeof body.at !== "number") {
      return errorJson(c, 400, "BAD_REQUEST", "队列消息格式无效");
    }
    const item: PendingMessage = {
      text: body.text,
      at: body.at,
      ...(Array.isArray(body.images) ? { images: body.images.filter((x) => typeof x === "string") } : {}),
      ...(Array.isArray(body.docs) ? { docs: body.docs.filter((x) => typeof x === "string") } : {}),
    };
    const ok = await enqueuePending(id, item, QUEUE_CAP);
    if (!ok) return errorJson(c, 409, "CHAT_QUEUE_FULL", "排队消息已达上限");
    const conversation = await getConversation(id);
    return c.json({ conversation, item, pendingQueue: conversation?.pendingQueue || [] });
  });

  // 待发队列原子出队（B6）：一次操作移除并返回队首，避免多订阅者各读到同一队首而重复发。
  app.post("/chat/conversations/:id/queue/dequeue", async (c) => {
    const id = c.req.param("id");
    if (await conversationNotFoundFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const result = await dequeuePending(id);
    if (!result) return c.json({ item: null, pendingQueue: [] });
    const conversation = await getConversation(id);
    return c.json({ item: result.item, pendingQueue: result.rest, conversation });
  });

  // 复制对话（Duplicate）：深拷贝消息/上下文/设置，生成带「 副本」后缀的新对话。
  app.post("/chat/conversations/:id/duplicate", async (c) => {
    const id = c.req.param("id");
    if (await conversationNotFoundFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const created = await duplicateConversation(id, c.get("owner"));
    if (!created) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    return c.json({ conversation: created });
  });

  // 导出对话 JSON（含模型上下文与任务规划；下载附件）。
  app.get("/chat/conversations/:id/export.json", async (c) => {
    const id = c.req.param("id");
    if (await conversationUnreadableFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const doc = await fullConversationForExport(id);
    if (!doc) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const payload = JSON.stringify(doc, null, 2);
    c.header("Content-Type", "application/json; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="conversation-${id}.json"`);
    return c.body(payload);
  });

  // 导出对话 Markdown。
  app.get("/chat/conversations/:id/export.md", async (c) => {
    const id = c.req.param("id");
    if (await conversationUnreadableFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const doc = await fullConversationForExport(id);
    if (!doc) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const payload = renderConversationMarkdown(doc);
    c.header("Content-Type", "text/markdown; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="conversation-${id}.md"`);
    return c.body(payload);
  });

  // 手动排序：body.ids 的下标即新顺序（一次提交，避免逐条 PATCH 的中间态与竞态）。
  // 归属过滤：别人（或不存在）的 id 直接丢弃，不做任何改动。
  app.post("/chat/conversations/reorder", async (c) => {
    const body = await readJson<{ ids?: string[] }>(c);
    if (!Array.isArray(body.ids)) {
      return errorJson(c, 400, "CHAT_CONVERSATION_INVALID_ORDER", "ids 必须为数组");
    }
    const owner = c.get("owner");
    const candidates = body.ids.filter((id): id is string => typeof id === "string");
    const owned: string[] = [];
    for (const id of candidates) {
      if (await conversationOwnedBy(id, owner)) owned.push(id);
    }
    await reorderConversations(owned);
    return c.json({ ok: true });
  });

  // 清空该对话的模型上下文（不影响 UI 消息快照）。
  app.post("/chat/conversations/:id/context/clear", async (c) => {
    const id = c.req.param("id");
    if (await conversationNotFoundFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    await clearContext(id);
    return c.json({ ok: true });
  });

  // ---- 对话工作区（虚拟文件系统）：文件列表与内容预览（只读 UI；写走 fs_* 工具）----
  app.get("/chat/conversations/:id/files", async (c) => {
    const id = c.req.param("id");
    if (await conversationUnreadableFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    return c.json({ conversationId: id, files: fsList(id) });
  });

  app.get("/chat/conversations/:id/files/content", async (c) => {
    const id = c.req.param("id");
    if (await conversationUnreadableFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const path = c.req.query("path") || "";
    // 大文件按行分页（与 fs_read 工具的 offset/limit 同语义：offset 从 0 起）。
    const offset = c.req.query("offset");
    const limit = c.req.query("limit");
    const paging = offset != null || limit != null ? { offset: Number(offset) || 0, limit: Number(limit) || 0 } : {};
    const result = fsRead(id, path, paging);
    if ("error" in result) return errorJson(c, 404, "WORKSPACE_FILE_NOT_FOUND", result.error);
    return c.json({ path, content: result.content, ...(result.totalLines ? { totalLines: result.totalLines } : {}) });
  });

  // ---- 工作区文件下载（CodeBuddy 式：对话里点卡片即可拿走文件）----
  // 与 /files/content（纯文本预览）分工：这里是二进制安全、带 Content-Disposition 的下载端点。
  app.get("/chat/conversations/:id/files/download", async (c) => {
    const id = c.req.param("id");
    if (await conversationUnreadableFor(c, id)) return errorJson(c, 404, "CHAT_CONVERSATION_NOT_FOUND", "对话不存在");
    const path = c.req.query("path") || "";
    // 复用 safePath：越出工作区沙箱即拒（与 fs_* 工具同一套边界）。
    const abs = fsResolve(id, path);
    if (!abs) return errorJson(c, 400, "WORKSPACE_FILE_INVALID_PATH", "非法路径（越出工作区）");
    const stat = fsStat(id, path);
    if (!stat) return errorJson(c, 404, "WORKSPACE_FILE_NOT_FOUND", "文件不存在");
    let data: Uint8Array<ArrayBuffer>;
    try {
      const nodeFs = await import("node:fs");
      const buf = nodeFs.readFileSync(abs);
      // 显式锚定到 ArrayBuffer：readFileSync 回 Buffer，其 .buffer 类型是 ArrayBufferLike；
      // TS 5.9 下 lib.dom 的 BodyInit 只接受 Uint8Array<ArrayBuffer>，否则 new Response 类型报错。
      data = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) as Uint8Array<ArrayBuffer>;
    } catch {
      return errorJson(c, 404, "WORKSPACE_FILE_NOT_FOUND", "文件读取失败");
    }
    // 中文名走 RFC5987（filename*=UTF-8''…），避免下载时乱码 / 落空。
    const dispName = encodeURIComponent(stat.path.split("/").pop() || "file");
    // inline=1：图片产物在对话气泡里 <img> 内联预览用。attachment 在部分浏览器/WebView 里
    // 作为 <img src> 时会被当成下载而不渲染，显式 inline 保证缩略图与放大弹窗可靠显示；
    // 默认仍是 attachment（点「下载」按钮的行为不变）。
    const disposition = c.req.query("inline") === "1" ? "inline" : "attachment";
    return new Response(data, {
      headers: {
        "Content-Type": mimeOf(path),
        "Content-Disposition": `${disposition}; filename*=UTF-8''${dispName}`,
        "Content-Length": String(data.length),
        "Cache-Control": "no-store",
      },
    });
  });

  // ---- 设备级偏好（原前端 localStorage：主题 / 客户端默认语言 / 上次打开的对话 / 会话排序模式）----
  function prefsPayload(session: ReturnType<typeof ensureSession>) {
    return {
      activeConversationId: session.activeConversationId || "",
      // 各非 generic 角色的活跃对话：前端非 generic 页据此按角色恢复（见 docs/cross-role-restore-scoping.md）。
      activeByAgent: session.activeByAgent || {},
      theme: session.preferences?.theme || "",
      locale: session.preferences?.locale || "",
      convSortMode: session.preferences?.convSortMode || "recent",
      showArchived: session.preferences?.showArchived === true,
      // 客户端据此判断是否需要跑「旧的 localStorage 一次性迁移」。
      migratedAt: session.preferences?.migratedAt || 0,
      timeZone: session.preferences?.timeZone || "",
    };
  }

  app.get("/chat/preferences", (c) => {
    const session = c.get("session") as Session;
    return c.json(prefsPayload(session));
  });

  app.put("/chat/preferences", async (c) => {
    const body = await readJson<{
      activeConversationId?: string;
      agentId?: string;
      theme?: "light" | "dark";
      locale?: string;
      convSortMode?: string;
      showArchived?: boolean;
      timeZone?: string;
    }>(c);
    const session = c.get("session") as Session;
    // 写入哪个角色槽：generic 走旧字段，已知非 generic 角色走 activeByAgent；未知 / 缺省一律 generic（保持旧行为）。
    const slotAgent =
      typeof body.agentId === "string" && body.agentId && body.agentId !== "generic" && hasRole(body.agentId)
        ? body.agentId
        : "generic";
    // 归属守卫：活跃对话指针不允许指向别人的对话（否则后续不带 conversationId 的请求会串台）。
    if (typeof body.activeConversationId === "string" && body.activeConversationId) {
      if (await conversationOwnedBy(body.activeConversationId, c.get("owner"))) {
        if (slotAgent === "generic") {
          session.activeConversationId = body.activeConversationId;
        } else {
          session.activeByAgent = session.activeByAgent || {};
          session.activeByAgent[slotAgent] = body.activeConversationId;
        }
      }
    } else if (body.activeConversationId === "") {
      if (slotAgent === "generic") {
        session.activeConversationId = "";
      } else if (session.activeByAgent) {
        delete session.activeByAgent[slotAgent];
      }
    }
    const prefs = session.preferences || {};
    if (body.theme === "light" || body.theme === "dark") prefs.theme = body.theme;
    if (typeof body.locale === "string") prefs.locale = body.locale;
    if (body.convSortMode === "recent" || body.convSortMode === "manual") prefs.convSortMode = body.convSortMode;
    if (typeof body.showArchived === "boolean") prefs.showArchived = body.showArchived;
    const timeZone = normalizeTimeZone(body.timeZone);
    if (timeZone) prefs.timeZone = timeZone;
    // 首次成功写偏好 = 客户端已把（可能来自旧 localStorage 的）偏好交到后端，迁移完成。
    if (!prefs.migratedAt) prefs.migratedAt = Date.now();
    session.preferences = prefs;
    touchSession(session);
    return c.json(prefsPayload(session));
  });

  app.post("/chat/upload", async (c) => {
    try {
      const form = await c.req.formData();
      const files = form.getAll("files") as Array<{
        name: string;
        type: string;
        size: number;
        arrayBuffer(): Promise<ArrayBuffer>;
      }>;
      if (!files.length) return errorJson(c, 400, "UPLOAD_NO_FILES", "未收到文件");
      if (files.length > MAX_AT_ONCE) {
        return errorJson(c, 400, "UPLOAD_TOO_MANY_FILES", `一次最多上传 ${MAX_AT_ONCE} 个文件`);
      }
      const saved = [];
      for (const file of files) {
        try {
          saved.push(await saveUpload(file, c.get("owner")));
        } catch (error) {
          return c.json(
            {
              message: error instanceof Error ? error.message : "文件保存失败",
              code: "UPLOAD_SAVE_FAILED",
              error: token("UPLOAD_SAVE_FAILED"),
            },
            400,
          );
        }
      }
      return c.json({ files: saved });
    } catch (error) {
      console.error("[chat/upload] error:", error);
      return errorJson(c, 500, "UPLOAD_FAILED", "上传失败");
    }
  });

  app.get("/chat/upload/:id", (c) => {
    const image = getUploadImage(c.req.param("id"), c.get("owner"));
    if (!image) return errorJson(c, 404, "UPLOAD_IMAGE_NOT_FOUND", "图片不存在或已过期");
    return new Response(new Uint8Array(image.data), {
      headers: {
        "Content-Type": image.mediaType,
        "Cache-Control": "private, max-age=604800",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        ...(image.mediaType.startsWith("image/") ? {} : { "Content-Disposition": "attachment" }),
      },
    });
  });

  // 未知路由统一返回 JSON 404（而非 Hono 默认 HTML 404）。
  app.notFound((c) => errorJson(c, 404, "NOT_FOUND", "资源不存在"));

  // ---- 定时调度循环（§8）：到点即复用对话任务底座执行——
  // 定时运行没有 HTTP 订阅者 → 收束后自动「结果回投」进对话消息快照。
  startScheduleLoop(async (schedule) => {
    // 上一期还在跑 → 本期跳过（排队补跑由 schedulerTick 负责）。
    // 判据必须是「最近一期的会话」：`runMode:"new"` 下本期会话还没建，
    // 用 schedule.conversationId（上一期）判定才等价于「同一任务串行、不并发重入」。
    if (isTaskRunning(latestRunConversationId(schedule))) return "skipped";
    // 专属对话被删 → 就地重建（否则结果会 upsert 进一个无主孤儿对话）。
    // 后续一律用这个 id：重建后本地 schedule 里的旧 id 已过期（投递链接也要跟着新对话走）。
    const conversationId = await ensureRunConversation(schedule, Date.now());
    if (isTaskRunning(conversationId)) return "skipped"; // 兜底：同一会话上已有任务在跑
    // 开跑前再读一次：用户刚改过的频率要以库里的为准，不能用 tick 入口的旧快照。
    const live = (await getSchedule(schedule.id)) ?? schedule;
    const wake = String(live.wakeReason || schedule.wakeReason || "").trim();
    const runTrigger = wake ? "wake" : (live.runRequestedAt ?? schedule.runRequestedAt) !== undefined ? "manual" : "schedule";
    const runStartedAt = Date.now();
    // 紧邻 startTask 前再查一次：上面 getSchedule 是 await，期间用户可能在专属对话发了交互消息
    // （unattended 只能防「被抢占」，防不了定时任务反过来顶掉交互任务）。被占则跳过本期，下 tick 补跑。
    if (isTaskRunning(conversationId)) return "skipped";
    // 重启标记必须在所有 skip 之后才消费：否则这一期被占用跳过时标记已被吞掉，
    // 下一 tick 补跑的那一期拿不到 recheckModels，「重启重新检查模型」就失效了。
    const restart = consumeRestart(schedule.id);
    const task = startTask({
      conversationId,
      userText: wake ? `【事件唤醒】${wake}\n\n${live.prompt}` : live.prompt,
      unattended: true,
    });
    // 登记本期的 abort 控制器，供删除任务时即时中断（见 schedules.ts 的 abortActiveScheduleRun）。
    registerActiveScheduleRun(schedule.id, task.abort);
    // 任务级工具清单：任务自己勾了就按任务的（独立启用集），任务没勾才回落到对话启用集
    // （见 chat.ts 的 taskServers 分支）——别按「只收窄」理解。
    // 轮次预算也放宽：没人盯着，被轮次截断就等于这一期报告没有结论。
    // forceWrapUp 兜底：预算用到最后一轮时摘掉工具，强制它用已取到的数据收尾（不然只会留下一串过程叙述）。
    // taskGuide：每期必须重新取数 + 正文要有可独立阅读的结论（上下文里躺着上期结论时尤其关键）。
    // 预警任务再追加结论协议（[SPIKE]/[NORMAL]/[NO_DATA]），投递旁路只认首行标记。
    const onAlert = pickNotifyPolicy(live.notifyPolicy) === "on_alert";
    // 预警口径两处来源：显式勾了 on_alert 策略，或任务 purpose 就是 alert。
    const isAlertRun = onAlert || live.purpose === "alert";
    // 无人值守默认拒绝改任务、删文件、跑命令/脚本；预警再拒绝出图/导出。
    // 同一份清单两处用：既从工具 schema 里摘掉（模型看不到就不会点），
    // 又在执行层兜底拒绝（模型若仍点名）——拒绝原因会记进本期运行记录。
    const deniedTools = [...SCHEDULE_DENIED_BUILTINS, ...(onAlert ? ["render_chart", "export_data"] : [])];
    // 正向最小权限白名单：只把定时任务真正需要的内置工具注入 schema（每轮省约 5000 tokens），
    // 不注入 = 模型看不到也不会点，点名调用也被 allowBuiltins 拒绝。
    // 叠 deniedTools 后预警运行自动去掉 render_chart / export_data。
    const deniedSet = new Set(deniedTools);
    const allowedBuiltins = SCHEDULE_ALLOWED_BUILTINS.filter((name) => !deniedSet.has(name));
    try {
      await consumeTask(task, {
        ownerKey: schedule.ownerKey,
        mcpServers: live.mcpServers,
        toolAllowlist: allowedBuiltins,
        // 预警要少轮次：列表截断后容易陷入「再取一页 / 再 parse」空转（实测 30+ 步、数分钟）。
        maxRounds: onAlert
          ? Math.min(SCHEDULE_MAX_TOOL_ROUNDS, Math.max(1, Number(process.env.MCP_SCHEDULE_ALERT_MAX_TOOL_ROUNDS) || 12))
          : SCHEDULE_MAX_TOOL_ROUNDS,
        forceWrapUp: true,
        // 重启触发的这一期：冷却已在重启入口清空，这里不再按旧预检名单跳过模型，亲自探测一遍。
        recheckModels: restart,
        // 预警：不注入报告型「必须出图」指引；并硬摘 render_chart / export_data。
        taskGuide: `${scheduleRunFacts(live, runStartedAt)}\n\n${onAlert ? `${SCHEDULE_ALERT_TASK_GUIDE}\n\n${SCHEDULE_ALERT_GUIDE}` : SCHEDULE_TASK_GUIDE}`,
        omitBuiltinTools: deniedTools,
        denyBuiltinTools: deniedTools,
        unattendedConclusion: isAlertRun ? "alert" : "report",
        ...(taskAsksScheduleStatus(live.prompt)
          ? {
              scheduleStatusLine: scheduleStatusSentence(live, runStartedAt),
              scheduleStatus: {
                ...(live.name ? { name: live.name } : {}),
                prompt: live.prompt,
                enabled: live.enabled,
                ...(live.cron ? { cron: live.cron } : {}),
                ...(live.onceAt !== undefined ? { onceAt: live.onceAt } : {}),
                ...(live.nextRunAt !== undefined ? { nextRunAt: live.nextRunAt } : {}),
                ...(live.locale ? { locale: live.locale } : {}),
                ...(live.purpose ? { purpose: live.purpose } : {}),
                ...(live.notifyPolicy ? { notifyPolicy: live.notifyPolicy } : {}),
                ...(live.alertState ? { alertState: live.alertState } : {}),
                ...(live.lastMarker ? { lastMarker: live.lastMarker } : {}),
              },
            }
          : {}),
        ...(live.timeZone ? { timeZone: live.timeZone } : {}),
        persistOutcome: true,
      });
    } finally {
      unregisterActiveScheduleRun(schedule.id);
    }
    // 运行期间任务被删除：即使上面的 abort 没在落库前拦住，这里也直接丢弃本期结果，
    // 不再落运行记录、不再投递 —— 否则「删了还收到预警」会复现。删除那一刻跑完的进程
    // 查 Mongo 已无此任务，必然走这里短路返回。
    if (!(await getSchedule(schedule.id))) {
      console.warn(`[scheduler] ${schedule.id} 运行期间被删除，丢弃本期结果（不落记录、不投递）`);
      return "cancelled";
    }
    const text = finalTextOf(task).trim();
    // 图表数据一并投递：IM 两端都渲染不了图，而结论常常就落在图里（只推正文 = 推一句收尾话）。
    const charts = chartsOfTask(task);
    const status = getLastTaskSummary(conversationId)?.status;
    const finished = status === "success" || status === "cancelled" ? status : "failed";
    // 跑完了却一句收尾文本都没有 = 这一期没产出结论（实测多为轮次预算耗尽）：
    // 记 success 会推一条「成功 ·（本次未产出内容）」的空报告，看着像一切正常，必须如实记 failed。
    // 报告被接地护栏拦住时正文是「没有写结论」，同样不能记成功。
    // 判据是 usage 的 ungrounded 状态而不是那句固定文案：模型写的诚实兜底措辞不固定，
    // 按文案相等判定会让「没取到数据的一期」被记成成功（还要推一条空壳报告）。
    // 预警例外：正文首行是 [NO_DATA]，属「检查过但没数据」的正常结果，仍记成功，由 marker 决定推不推。
    const ungrounded = ungroundedOfTask(task);
    const final = scheduleFinishedStatus({
      finished,
      text,
      ungrounded,
      alert: isAlertRun,
    });
    if (finished === "success" && final === "failed") {
      console.warn(`[scheduler] ${schedule.id} 本轮没有协议结论，按 failed 记账`);
    }
    const marker = isAlertRun ? parseAlertMarker(text) : null;
    const availability = modelAvailabilityOf(task);
    const finishedAt = Date.now();
    const runMeta = { trigger: runTrigger as "schedule" | "manual" | "wake", durationMs: finishedAt - runStartedAt, ...(restart ? { restart: true } : {}) };
    // 落这一期的运行记录（未读 +1、超上限的最旧几期归档）：
    // 必须在 schedulerTick 写回状态之前完成，schedulerTick 会以库里的最新值为基底合并（不会回退）。
    await recordScheduleRun(schedule, conversationId, finishedAt, final, marker || undefined, runMeta);
    // 投递失败不改这一期的成败，但必须在调度器写下一拍之前写完。
    // patchSchedule 会整份回写：若投递还在飞，调度器刚算好的 nextRunAt / 清掉的立即执行标记会被旧快照盖回去。
    if (final === "success" || final === "failed") {
      // 全部模型都是 402 / 429 / 500 / 502 / 503 / 504 时，钉钉写明状态码和原因，不用笼统的「失败」。
      // 重建过专属对话时 schedule.conversationId 是旧值，投递链接必须用解析后的 id。
      await deliverScheduleResult({ ...schedule, conversationId }, final, text, charts, {
        ...runMeta,
        finishedAt,
        ...(final === "failed" && availability.status ? { modelStatus: availability.status, modelStatusAllExhausted: availability.allExhausted } : {}),
      }).catch((err) =>
        console.warn(`[scheduler] ${schedule.id} 投递异常：${String((err as Error)?.message || err)}`),
      );
    }
    return final;
  });

  // 启动维护：老任务（绑在随手打开的那个对话上）一次性迁到专属对话；幂等，只改此后结果的去向。
  void migrateTaskConversations()
    .then((moved) => {
      if (moved) console.log(`[scheduler] ${moved} 个定时任务已迁移到专属对话`);
    })
    .catch((err) => console.warn(`[scheduler] 专属对话迁移失败：${String((err as Error)?.message || err)}`));

  return app;
}

/**
 * 流式响应保活间隔（毫秒，0 = 关闭）。
 * 长静默（模型思考几十秒 / 长工具执行）期间连接上一个字节都没有，代理与空闲超时会把连接掐掉——
 * 表现就是前端「莫名其妙断了」。周期性发一条 `ping`（传输层事件，不进任务缓冲）即可保活。
 */
const STREAM_HEARTBEAT_MS = Math.max(0, Number(process.env.CHAT_STREAM_HEARTBEAT_MS ?? 15_000));

// HTTP Streamable 流式响应：分块传输（Transfer-Encoding: chunked）+ 每行一条 JSON（NDJSON）。
// 不用 SSE（text/event-stream），因为 vite dev 代理会缓冲 SSE 导致事件无法实时到达前端。
function streamNdjson(run: (send: (event: unknown) => void) => Promise<void>, opts: { heartbeatMs?: number } = {}) {
  const encoder = new TextEncoder();
  const heartbeatMs = opts.heartbeatMs ?? STREAM_HEARTBEAT_MS;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: unknown) => {
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      let beat: NodeJS.Timeout | null = null;
      if (heartbeatMs > 0) {
        beat = setInterval(() => {
          try {
            send({ type: "ping", t: Date.now() });
          } catch {
            /* 连接已关闭：等 run 收尾统一处理 */
          }
        }, heartbeatMs);
        beat.unref();
      }
      try {
        await run(send);
      } catch (error) {
        // 流已开启后无法再改 HTTP 状态码，转成一条 error 事件推给前端。
        console.error("[chat/stream] 推送中断:", error);
        try {
          controller.enqueue(
            encoder.encode(
              JSON.stringify({
                type: "error",
                message: CLIENT_INTERNAL_ERROR,
                code: "STREAM_ERROR",
                error: token("STREAM_ERROR", CLIENT_INTERNAL_ERROR),
              }) + "\n",
            ),
          );
        } catch {
          /* controller 已关闭则忽略 */
        }
      } finally {
        if (beat) clearInterval(beat);
        try {
          controller.close();
        } catch {
          /* 已关闭则忽略 */
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
