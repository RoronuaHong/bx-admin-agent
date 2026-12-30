import type { ArtifactSpec, LocalizedToken, ApiErrorPayload, ChatEvent, ChartSpec, AlertMarker } from "@bx/shared";
export type { AlertMarker };

export class ApiError extends Error {
  status?: number;
  token?: LocalizedToken;
  code?: string;
  constructor(message: string, options?: { status?: number; token?: LocalizedToken; code?: string }) {
    super(message);
    this.name = "ApiError";
    this.status = options?.status;
    this.token = options?.token;
    this.code = options?.code || options?.token?.code;
  }
}

export function getApiErrorToken(error: unknown): LocalizedToken | undefined {
  return error instanceof ApiError ? error.token : undefined;
}

/** 错误码读取的唯一入口：判定分支只比字符串，绝不拿 token 对象去比。
 *  `ApiError.code` 构造时已用 `token.code` 兜底（见 ApiError 构造），这里再兼容任意自带 `code` 的错误对象。 */
export function getApiErrorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.trim()) return code.trim();
  return getApiErrorToken(error)?.code;
}

function normalizeToken(data: unknown, fallbackCode?: string): LocalizedToken | undefined {
  const raw = (data && typeof data === "object" ? data : {}) as Partial<LocalizedToken>;
  const code = typeof raw.code === "string" && raw.code.trim() ? raw.code.trim() : fallbackCode;
  if (!code) return undefined;
  return {
    code,
    params: raw.params && typeof raw.params === "object" ? (raw.params as Record<string, string | number | boolean | null>) : undefined,
    defaultMessage: typeof raw.defaultMessage === "string" ? raw.defaultMessage : undefined,
  };
}

async function parseJson(res: Response) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const payload = data as Partial<ApiErrorPayload> & { message?: string; code?: string };
    const token = normalizeToken(payload.error, payload.code);
    throw new ApiError(payload.message || token?.defaultMessage || `HTTP ${res.status}`, {
      status: res.status,
      token,
      code: payload.code,
    });
  }
  return data;
}

async function jsonFetch(path: string, options?: RequestInit) {
  const res = await fetch(path, {
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  return parseJson(res);
}

/** 条件 GET 的 ETag 缓存：轮询接口未变更时 304 无正文，省掉重复解析 MB 级快照。 */
const etagCache = new Map<string, string>();

async function conditionalJsonFetch(path: string): Promise<unknown | null> {
  const prev = etagCache.get(path);
  const res = await fetch(path, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(prev ? { "If-None-Match": prev } : {}),
    },
  });
  if (res.status === 304) return null;
  const etag = res.headers.get("ETag");
  if (etag) etagCache.set(path, etag);
  else etagCache.delete(path);
  return parseJson(res);
}

export interface ModelInfo {
  id: string;
  label: string;
  provider: "anthropic" | "openai" | "ollama";
  source?: string;
  vision: "direct" | "ocr" | "none";
}

/** 模型选择器的「自动」模式：运行时挑一个可用模型（哪个能用用哪个）。 */
export const MODEL_AUTO_ID = "auto";

export async function fetchModels(): Promise<ModelInfo[]> {
  const data = (await jsonFetch("/agent/models")) as { models: ModelInfo[] };
  return data.models || [];
}

// 注：观影助手原有的「个性化推荐面板」已整体移除（前端 UI + 这里的客户端 API 层）。
// 服务端的 `/agent/chat/movie/*` 端点与 movie 模块仍在（供 Agent 自身与工具使用）。
export interface UploadResult {
  id: string;
  name: string;
  size: number;
}

export async function uploadFiles(files: File[]): Promise<UploadResult[]> {
  const form = new FormData();
  for (const f of files) form.append("files", f);
  const res = await fetch("/agent/chat/upload", { method: "POST", credentials: "include", body: form });
  const data = (await parseJson(res)) as { files: UploadResult[] };
  return data.files || [];
}

/** NDJSON 逐行消费（每个事件一行 JSON；非法行跳过，不打断流）。 */
async function readNdjson(body: ReadableStream<Uint8Array>, onEvent: (event: ChatEvent) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          onEvent(JSON.parse(line) as ChatEvent);
        } catch {
          // 单条事件非法时跳过，不中断流
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * 一轮对话（HTTP Streamable，NDJSON 分块）：每个事件一行 JSON，text_delta 流式增量，text 为最终全文，done 结束。
 * 任务 id 在响应头 `X-Chat-Task-Id` 里：续传时带回去，服务端据此确认「接的还是同一轮」。
 * `onStart` 在**拿到响应头时立刻回调**——流中途断开时函数会抛错，但这一轮的任务 id 已经交出去了，
 * 调用方仍能按它续传（放在返回值里就太晚了）。
 */
export async function streamChat(
  text: string,
  opts: { conversationId?: string; model?: string; images?: string[]; attachments?: string[]; agentId?: string; timeZone?: string },
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
  onStart?: (info: { taskId?: string }) => void,
): Promise<{ taskId?: string }> {
  const res = await fetch("/agent/chat/stream", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, ...opts }),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as Partial<ApiErrorPayload> & { message?: string; code?: string };
    const token = normalizeToken(data.error, data.code || "CHAT_STREAM_FAILED");
    throw new ApiError(data.message || token?.defaultMessage || "Request failed", {
      status: res.status,
      token,
      code: data.code,
    });
  }
  const taskId = res.headers.get("X-Chat-Task-Id") || undefined;
  onStart?.(taskId ? { taskId } : {});
  await readNdjson(res.body, onEvent);
  return taskId ? { taskId } : {};
}

/**
 * 这些服务端终态码**不是**「模型不可用」：中断（服务重启）/ 无进展收口 / 已收束 / 流异常
 * 都不该把模型记进 auto 模式的失败黑名单（否则一次服务重启就会让「自动」跳过本来好用的模型）。
 * /chat 与 /movie 两个页面共用同一份口径。
 */
export const NOT_MODEL_FAULT_CODES = new Set([
  "CHAT_TASK_INTERRUPTED",
  "CHAT_TASK_STALLED",
  "CHAT_TASK_ELSEWHERE",
  "CHAT_TASK_ALREADY_SETTLED",
  "STREAM_ERROR",
]);

/**
 * 断线续传：带上次消费到的 `seq` 重新挂上后台任务的事件流（对齐 SSE 的 `Last-Event-ID` 重连语义）。
 * 返回 true = 已接上（终态会在事件流里给出；正文由服务端补一条 `text` 快照，前端替换即可，
 * 不会把已显示的内容拼两遍）；返回 false = 服务端已没有可续传的任务（进程重启后连留档也没有、
 * 收束后留档已过期、或 `taskId` 不匹配——游标属于更早的一轮），调用方应如实收口而不是假装还在跑。
 */
export async function resumeChatTaskEvents(
  conversationId: string,
  cursor: { from: number; taskId?: string },
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const from = Math.max(0, Math.floor(cursor.from) || 0);
  const taskParam = cursor.taskId ? `&taskId=${encodeURIComponent(cursor.taskId)}` : "";
  const res = await fetch(
    `/agent/chat/task/events?conversationId=${encodeURIComponent(conversationId)}&from=${from}${taskParam}`,
    {
      credentials: "include",
      // 与 ?from= 同值：既保留 SSE 习惯（服务端也认这个头），也让中间层日志一眼看出在续传。
      headers: { "Last-Event-ID": String(from) },
      signal,
    },
  );
  if (!res.ok || !res.body) return false;
  await readNdjson(res.body, onEvent);
  return true;
}

/** 清空指定对话的服务端模型上下文（不影响 UI 消息快照）。 */
export async function clearConversationContext(id: string) {
  return jsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}/context/clear`, { method: "POST" });
}

/** 本地渲染图表的 spec（render_chart 产出；前端 ChartCard 按它绘制）。
 *  形状定义在 @bx/shared（与 chat 事件、服务端落库快照共用一份），这里只做转出。 */
export type { ArtifactSpec, ChartSpec };

// ---- 会话持久化（服务端存储）----
export interface StoredMessage {
  id?: string | number;
  role: "user" | "assistant";
  text: string;
  /** 这条消息出现的时刻（毫秒）。只用于气泡上的时间，不参与模型上下文。 */
  at?: number;
  images?: { id: string; name: string }[];
  /**
   * 扩展思考（reasoning）文本：支持思考的模型才有，仅作展示、不回灌模型上下文。
   * 必须持久化，否则刷新后推理面板里的思考过程丢失。
   */
  thinking?: string;
  /** 累计思考耗时（毫秒）：推理面板标题展示用（对齐 ChatGPT「Thought for Ns」）。 */
  thinkMs?: number;
  /** 工具调用步骤摘要（推理面板展示用）。 */
  steps?: unknown[];
  /** 任务规划（write_todos 产出，推理面板展示用）。 */
  todos?: unknown[];
  /**
   * 本地渲染图表（render_chart 产出的 spec）：图的渲染产物只存在内存里，
   * 必须随快照落库，否则刷新/重进对话后图表卡片消失（与 thinking/steps 同理）。
   * 一轮可出多张（如「两张图对比」），故为数组——单字段会让后一张覆盖前一张。
   */
  charts?: ChartSpec[];
  /** @deprecated 旧的单张结构（历史快照）：读取时并入 charts；写入一律用 charts。 */
  chart?: ChartSpec;
  /**
   * 可下载产物（export_data 产出的 ArtifactSpec 数组）：产物实体始终在服务端工作区，
   * 快照只存「指针 + 展示元数据」，必须随快照落库，否则刷新后下载卡片消失（与 charts 同理）。
   */
  artifacts?: ArtifactSpec[];
  /** 客服助手封闭分类。刷新后仍显示，不回灌模型。 */
  supportLabels?: import("@bx/shared").SupportLabels;
}

/** 排队中的待发消息（后端持久化，`conversation.pendingQueue`）。 */
export interface PendingMessage {
  text: string;
  images?: string[];
  docs?: string[];
  at: number;
}

export interface ConversationDto {
  id: string;
  title: string;
  messages: StoredMessage[];
  /** 列表投影只带条数、不带 messages 本体；增量落库拿它当基线。 */
  messageCount?: number;
  createdAt: number;
  updatedAt: number;
  /** 服务端是否正在为该对话生成（进程内存态）→ 侧栏状态点。 */
  running?: boolean;
  // ---- 对话级设置（每个对话独立；空 = 用服务端/设备默认）----
  model?: string;
  mcpServers?: string[];
  /** 该对话用户勾选的技能（skills 目录名）；空 = 全部走按需加载。 */
  skillsEnabled?: string[];
  locale?: string;
  pendingQueue?: PendingMessage[];
  /** 生成中再次发送的模式：preempt（默认抢占）/ queue（排队等待）；缺省按抢占处理。 */
  sendMode?: "preempt" | "queue";
  /** 置顶时间戳；null / 缺省 = 未置顶。置顶项固定排在列表最上（新的置顶在上）。 */
  pinnedAt?: number | null;
  /** 手动顺序（「手动排序」模式下生效）；未排过的项没有该字段。 */
  sortOrder?: number;
  /** 归档标记；归档对话默认不在列表显示，需显式 includeArchived。 */
  archived?: boolean;
  /** 免打扰：静默该对话的后台完成提醒（不弹提示，不影响消息落库与状态点）。 */
  muted?: boolean;
  /** 完全访问：true = 写/破坏性/外部操作不逐项弹确认卡（默认 true）。 */
  fullAccess?: boolean;
  /** Agent 角色（generic = 通用助手，movie = 观影助手…）；缺省 = generic（旧对话向后兼容）。
   *  多 Agent 分槽用：列表按角色过滤，回复人设 / 技能 / 模型也按它取。服务端一直回传，这里补类型声明。 */
  agentId?: string;
}

function conversationListPath(includeArchived = false, agentId?: string): string {
  const params = new URLSearchParams();
  if (includeArchived) params.set("includeArchived", "1");
  if (agentId) params.set("agentId", agentId);
  const qs = params.toString() ? `?${params.toString()}` : "";
  return `/agent/chat/conversations${qs}`;
}

export async function fetchConversations(includeArchived = false, agentId?: string): Promise<ConversationDto[]> {
  const data = (await jsonFetch(conversationListPath(includeArchived, agentId))) as { conversations: ConversationDto[] };
  return data.conversations || [];
}

/** 侧栏 5s 轮询专用：服务端元数据未变时返回 null（304），不刷新本地列表。 */
export async function fetchConversationsIfChanged(
  includeArchived = false,
  agentId?: string,
): Promise<ConversationDto[] | null> {
  const data = (await conditionalJsonFetch(conversationListPath(includeArchived, agentId))) as {
    conversations: ConversationDto[];
  } | null;
  return data ? data.conversations || [] : null;
}

export async function createConversation(payload: { id?: string; title?: string; agentId?: string }) {
  const data = (await jsonFetch("/agent/chat/conversations", {
    method: "POST",
    body: JSON.stringify(payload),
  })) as { conversation: ConversationDto };
  return data.conversation;
}

export async function saveConversationMessages(
  id: string,
  messages: StoredMessage[],
  opts?: { title?: string; base?: number; full?: boolean },
) {
  const body: Record<string, unknown> = { messages };
  if (opts?.title !== undefined) body.title = opts.title;
  // 增量落库：带 base 时 messages 只含「自 base 起的新增 / 最后一条变更」，不再回写整段对话。
  if (opts?.base !== undefined) body.base = opts.base;
  if (opts?.full) body.full = true;
  return jsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}/messages`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** 复制对话（Duplicate）：返回新对话 DTO。 */
export async function duplicateConversation(id: string): Promise<ConversationDto> {
  const data = (await jsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}/duplicate`, {
    method: "POST",
  })) as { conversation: ConversationDto };
  return data.conversation;
}

/** 导出对话下载链接（MD / JSON）；直接用浏览器下载。 */
export function conversationExportUrl(id: string, format: "md" | "json"): string {
  return `/agent/chat/conversations/${encodeURIComponent(id)}/export.${format}`;
}

/** 独立取消某一个运行中的子代理（不影响主代理）。 */
export async function cancelSubagent(conversationId: string, subagentId: string) {
  return jsonFetch(`/agent/chat/subagent/${encodeURIComponent(conversationId)}/${encodeURIComponent(subagentId)}/cancel`, {
    method: "POST",
  });
}

export async function fetchConversation(id: string): Promise<ConversationDto> {
  const data = (await jsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}`)) as { conversation: ConversationDto };
  return data.conversation;
}

/** 当前对话 5s 同步专用：ETag 未变返回 null（304），不下载也不重建气泡。 */
export async function fetchConversationIfChanged(id: string): Promise<ConversationDto | null> {
  const data = (await conditionalJsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}`)) as {
    conversation: ConversationDto;
  } | null;
  return data ? data.conversation : null;
}

export async function deleteConversation(id: string) {
  return jsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function clearConversation(id: string) {
  return jsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}/clear`, { method: "POST" });
}

/** 更新对话级设置（只传要改的字段；服务端未提供的字段保持不变）。 */
export async function patchConversation(
  id: string,
  patch: {
    title?: string;
    model?: string;
    mcpServers?: string[];
    skillsEnabled?: string[];
    locale?: string;
    pendingQueue?: PendingMessage[];
    sendMode?: "preempt" | "queue";
    pinnedAt?: number | null;
    /** 归档开关：true = 收进归档区（侧栏默认不显示，需打开「显示归档」）。 */
    archived?: boolean;
    /** 免打扰：静默该对话的「后台任务完成」提醒。 */
    muted?: boolean;
    /** 完全访问：true = 不逐项弹确认卡（默认 true）。 */
    fullAccess?: boolean;
  },
): Promise<ConversationDto> {
  const data = (await jsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })) as { conversation: ConversationDto };
  return data.conversation;
}

/** 原子入队：服务端 $push，返回当前完整队列（含其它标签页并发入的项），避免整数组覆盖丢项。 */
export async function enqueueConversationMessage(
  id: string,
  item: PendingMessage,
): Promise<{ pendingQueue: PendingMessage[]; conversation: ConversationDto }> {
  return jsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}/queue/enqueue`, {
    method: "POST",
    body: JSON.stringify(item),
  }) as Promise<{ pendingQueue: PendingMessage[]; conversation: ConversationDto }>;
}

/** 原子出队：服务端一次操作移除队首，返回被移除项与剩余队列（多订阅者不会重复发同一条）。 */
export async function dequeueConversationMessage(
  id: string,
): Promise<{ item: PendingMessage | null; pendingQueue: PendingMessage[]; conversation?: ConversationDto }> {
  return jsonFetch(`/agent/chat/conversations/${encodeURIComponent(id)}/queue/dequeue`, {
    method: "POST",
  }) as Promise<{ item: PendingMessage | null; pendingQueue: PendingMessage[]; conversation?: ConversationDto }>;
}

/** 批量写入手动顺序：`ids` 的下标即新顺序（一次提交，服务端按下标写 `sortOrder`）。 */
export async function reorderConversations(ids: string[]) {
  return jsonFetch("/agent/chat/conversations/reorder", {
    method: "POST",
    body: JSON.stringify({ ids }),
  });
}

// ---- 设备级偏好（原前端 localStorage：主题 / 默认语言 / 上次打开的对话 / 会话排序模式）----

/** 会话列表排序模式：recent = 普通区按最近活动；manual = 按用户手动顺序。 */
export type ConvSortMode = "recent" | "manual";

export interface ChatPreferences {
  activeConversationId: string;
  /** 各非 generic 角色的「上次打开的对话」（后端维护）；前端非 generic 页据此恢复自己上次那条。 */
  activeByAgent?: Record<string, string>;
  theme: "" | "light" | "dark";
  locale: string;
  convSortMode: ConvSortMode;
  /** 侧栏「显示归档」开关（归档对话默认收起，打开后拉进列表）。 */
  showArchived: boolean;
  /** 浏览器 IANA 时区。空 = 还没上报。 */
  timeZone: string;
  /** 非 0 = 客户端已完成过偏好同步（据此跳过旧 localStorage 的一次性迁移）。 */
  migratedAt: number;
}

function toPreferences(data: Partial<ChatPreferences>): ChatPreferences {
  return {
    activeConversationId: data.activeConversationId || "",
    activeByAgent:
      data.activeByAgent && typeof data.activeByAgent === "object"
        ? (data.activeByAgent as Record<string, string>)
        : {},
    theme: data.theme || "",
    locale: data.locale || "",
    convSortMode: data.convSortMode === "manual" ? "manual" : "recent",
    showArchived: data.showArchived === true,
    timeZone: data.timeZone || "",
    migratedAt: data.migratedAt || 0,
  };
}

export async function fetchChatPreferences(): Promise<ChatPreferences> {
  return toPreferences((await jsonFetch("/agent/chat/preferences")) as Partial<ChatPreferences>);
}

export async function saveChatPreferences(patch: {
  activeConversationId?: string;
  /** 写入哪个角色槽（缺省 generic）；非 generic 角色写 activeByAgent[agentId]。 */
  agentId?: string;
  theme?: "light" | "dark";
  locale?: string;
  convSortMode?: ConvSortMode;
  showArchived?: boolean;
  timeZone?: string;
}): Promise<ChatPreferences> {
  const data = (await jsonFetch("/agent/chat/preferences", {
    method: "PUT",
    body: JSON.stringify(patch),
  })) as Partial<ChatPreferences>;
  return toPreferences(data);
}

// ---- MCP 服务器（全局配置 + 会话启用集）----
export interface McpServerPublic {
  id: string;
  label: string;
  transport: "stdio" | "http";
  enabled: boolean;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  timeoutMs?: number;
  requireConfirm?: boolean;
  envKeys: string[];
  headerKeys: string[];
}

export interface McpServerStatus {
  id: string;
  label: string;
  transport: string;
  enabled: boolean;
  connected: boolean;
  /** 新建对话/任务默认勾选（服务端配置 defaultEnabled）。 */
  defaultEnabled?: boolean;
  /** 连接过程进行中（尚未列完工具）。 */
  connecting?: boolean;
  error?: string;
  /** 连接正常但工具清单（listTools）获取失败的原因。 */
  toolsError?: string;
  tools: number;
  toolNames: string[];
  /** 对话面板里添加的远程连接器，可以在同一处移除。 */
  removable?: boolean;
}

export interface McpServerInput extends Partial<Omit<McpServerPublic, "envKeys" | "headerKeys">> {
  id: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

// 以下三个是「服务器增删改」的 API 层：当前前端只有启用/禁用（按对话持久化），
// 暂无管理面板 UI；保留给后续管理界面或直接 curl 服务端端点使用。
export async function fetchMcpServers(): Promise<McpServerPublic[]> {
  const data = (await jsonFetch("/agent/mcp/servers")) as { servers: McpServerPublic[] };
  return data.servers || [];
}

/** 对话面板添加远程 MCP。只接受 http(s)，本机命令不走这里。 */
export async function saveCustomMcpServer(input: {
  id: string;
  label: string;
  url: string;
  headerName?: string;
  headerValue?: string;
}): Promise<McpServerPublic> {
  const data = (await jsonFetch("/agent/chat/mcp/custom", {
    method: "POST",
    body: JSON.stringify(input),
  })) as { server: McpServerPublic };
  return data.server;
}

/** 移除对话面板添加的远程连接器。系统自带和本机命令不走这里。 */
export async function deleteCustomMcpServer(id: string) {
  return jsonFetch(`/agent/chat/mcp/custom/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function saveMcpServer(payload: McpServerInput): Promise<McpServerPublic> {
  const data = (await jsonFetch("/agent/mcp/servers", {
    method: "POST",
    body: JSON.stringify(payload),
  })) as { server: McpServerPublic };
  return data.server;
}

export async function deleteMcpServer(id: string) {
  return jsonFetch(`/agent/mcp/servers/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function reloadMcpServer(id: string): Promise<McpServerStatus> {
  const data = (await jsonFetch(`/agent/chat/mcp/servers/${encodeURIComponent(id)}/reload`, {
    method: "POST",
  })) as { status: McpServerStatus };
  return data.status;
}

/** 热重载子代理定义（subagents/*.md）：清缓存并重扫，返回生效的类型名。需管理令牌。 */
export async function reloadSubagents(): Promise<{ types: string[] }> {
  return jsonFetch("/agent/subagents/reload", { method: "POST" }) as Promise<{ types: string[] }>;
}

export async function fetchChatMcpServers(
  conversationId?: string,
): Promise<{ available: McpServerStatus[]; enabled: string[] }> {
  const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
  const data = (await jsonFetch(`/agent/chat/mcp/servers${query}`)) as {
    available: McpServerStatus[];
    enabled: string[];
  };
  return { available: data.available || [], enabled: data.enabled || [] };
}

export async function setChatMcpServers(
  enabled: string[],
  conversationId?: string,
): Promise<{ available: McpServerStatus[]; enabled: string[] }> {
  const data = (await jsonFetch("/agent/chat/mcp/servers", {
    method: "PUT",
    body: JSON.stringify({ enabled, ...(conversationId ? { conversationId } : {}) }),
  })) as { available: McpServerStatus[]; enabled: string[] };
  return { available: data.available || [], enabled: data.enabled || [] };
}

// ---- 技能（Skills）：对话级勾选，与 MCP 启用集同构 ----
export interface SkillMeta {
  /** 展示名（SKILL.md frontmatter name，缺省为目录名）。 */
  name: string;
  description: string;
  /** skills 目录名（勾选集存的值 / read_skill 的入参）。 */
  dir: string;
  /** 系统自带或本地添加。只有 local 能在对话面板里移除。 */
  source?: "builtin" | "local";
}

export async function fetchChatSkills(
  conversationId?: string,
): Promise<{ available: SkillMeta[]; enabled: string[] }> {
  const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
  const data = (await jsonFetch(`/agent/chat/skills${query}`)) as {
    available: SkillMeta[];
    enabled: string[];
  };
  return { available: data.available || [], enabled: data.enabled || [] };
}

export async function setChatSkills(
  enabled: string[],
  conversationId?: string,
): Promise<{ available: SkillMeta[]; enabled: string[] }> {
  const data = (await jsonFetch("/agent/chat/skills", {
    method: "PUT",
    body: JSON.stringify({ enabled, ...(conversationId ? { conversationId } : {}) }),
  })) as { available: SkillMeta[]; enabled: string[] };
  return { available: data.available || [], enabled: data.enabled || [] };
}

/** 技能目录（管理页）。与对话勾选分开：这里管文件和全局开关。 */
export interface SkillCatalogItem extends SkillMeta {
  source: "builtin" | "local";
  enabled: boolean;
  bytes: number;
  roles?: string[];
  default?: boolean;
}

export interface SkillDocument {
  skill: SkillCatalogItem;
  content: string;
  body: string;
}

export interface SkillWriteResponse {
  skill: SkillCatalogItem;
  warning?: string;
}

export async function fetchSkillCatalog(): Promise<SkillCatalogItem[]> {
  const data = (await jsonFetch("/agent/skills")) as { skills: SkillCatalogItem[] };
  return data.skills || [];
}

export async function fetchSkillDocument(dir: string): Promise<SkillDocument> {
  return jsonFetch(`/agent/skills/${encodeURIComponent(dir)}`) as Promise<SkillDocument>;
}

export async function createSkill(input: {
  dir: string;
  name: string;
  description: string;
  roles: string[];
  body: string;
}): Promise<SkillWriteResponse> {
  return jsonFetch("/agent/skills", { method: "POST", body: JSON.stringify(input) }) as Promise<SkillWriteResponse>;
}

export async function updateSkill(
  dir: string,
  input: { name: string; description: string; roles: string[]; body: string },
): Promise<SkillWriteResponse> {
  return jsonFetch(`/agent/skills/${encodeURIComponent(dir)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  }) as Promise<SkillWriteResponse>;
}

export async function deleteSkill(dir: string): Promise<{ ok: boolean; notice?: string }> {
  return jsonFetch(`/agent/skills/${encodeURIComponent(dir)}`, { method: "DELETE" }) as Promise<{ ok: boolean; notice?: string }>;
}

export async function setSkillEnabled(dir: string, enabled: boolean): Promise<{ skill: SkillCatalogItem }> {
  return jsonFetch(`/agent/skills/${encodeURIComponent(dir)}/enabled`, {
    method: "PUT",
    body: JSON.stringify({ enabled }),
  }) as Promise<{ skill: SkillCatalogItem }>;
}

export async function importSkillFile(dir: string, file: File): Promise<SkillWriteResponse> {
  const form = new FormData();
  form.set("dir", dir);
  form.set("file", file);
  const res = await fetch("/agent/skills/import", {
    method: "POST",
    credentials: "include",
    body: form,
  });
  return parseJson(res) as Promise<SkillWriteResponse>;
}

/**
 * 应答确认 / 澄清：必须携带服务端签发的一次性票据；grantRead=true 时附带会话级只读授权。
 * 澄清（request_clarification）用同一通道回传用户选中的选项值 `value`。
 */
export async function confirmToolCall(
  ticket: string,
  confirmed: boolean,
  opts: { grantRead?: boolean; value?: string } = {},
) {
  return jsonFetch("/agent/chat/confirm", {
    method: "POST",
    body: JSON.stringify({
      ticket,
      confirmed,
      ...(opts.grantRead ? { grantRead: true } : {}),
      ...(opts.value ? { value: opts.value } : {}),
    }),
  });
}

/** 显式取消某对话的后台任务（执行与推送解耦后，「停止」不再等于断开连接）。 */
export async function cancelChatTask(conversationId: string): Promise<{ ok: boolean; running: boolean }> {
  return jsonFetch("/agent/chat/cancel", {
    method: "POST",
    body: JSON.stringify({ conversationId }),
  });
}

export interface ChatTaskStatus {
  conversationId: string;
  running: boolean;
  /** `lastEventSeq` = 服务端事件序号上界（与本地游标比对可判断落后多少；排障用）。 */
  task?: { id: string; startedAt: number; elapsedMs: number; live: boolean; lastEventSeq?: number; userText?: string };
  last?: { id: string; status: string; startedAt: number; settledAt: number; durationMs: number; outcomePersisted: boolean };
}

/** 查询某对话的任务状态（断线后判断「后台还在跑吗」）。 */
export async function fetchChatTaskStatus(conversationId: string): Promise<ChatTaskStatus> {
  return jsonFetch(`/agent/chat/task/status?conversationId=${encodeURIComponent(conversationId)}`);
}

/** 便捷判定：该对话是否还有后台任务在跑（网络错误时按 false 处理）。 */
export async function isChatTaskRunning(conversationId: string): Promise<boolean> {
  try {
    return (await fetchChatTaskStatus(conversationId)).running;
  } catch {
    return false;
  }
}

// ---- 长期记忆（按 owner 隔离）----

export interface MemoryItemDto {
  id: string;
  text: string;
  createdAt: number;
}

export async function fetchMemory(): Promise<MemoryItemDto[]> {
  const data = (await jsonFetch("/agent/chat/memory")) as { memory: MemoryItemDto[] };
  return data.memory || [];
}

export async function addMemoryItem(text: string): Promise<MemoryItemDto | null> {
  const data = (await jsonFetch("/agent/chat/memory", {
    method: "POST",
    body: JSON.stringify({ text }),
  })) as { memory: MemoryItemDto | null };
  return data.memory;
}

export async function removeMemoryItem(id: string): Promise<boolean> {
  const data = (await jsonFetch(`/agent/chat/memory/${encodeURIComponent(id)}`, { method: "DELETE" })) as { ok: boolean };
  return Boolean(data.ok);
}

// ---- 对话工作区（虚拟文件系统，只读 UI）----

export interface WorkspaceFile {
  path: string;
  bytes: number;
}

export async function fetchWorkspaceFiles(conversationId: string): Promise<WorkspaceFile[]> {
  const data = (await jsonFetch(
    `/agent/chat/conversations/${encodeURIComponent(conversationId)}/files`,
  )) as { files: WorkspaceFile[] };
  return data.files || [];
}

export async function readWorkspaceFile(conversationId: string, path: string): Promise<string> {
  const data = (await jsonFetch(
    `/agent/chat/conversations/${encodeURIComponent(conversationId)}/files/content?path=${encodeURIComponent(path)}`,
  )) as { content: string };
  return data.content || "";
}

/** 工作区文件下载链接（对话卡片 / 资源面板「下载」按钮用；二进制安全，中文名走 RFC5987）。 */
export function workspaceDownloadUrl(conversationId: string, path: string): string {
  return `/agent/chat/conversations/${encodeURIComponent(conversationId)}/files/download?path=${encodeURIComponent(path)}`;
}

/** 工作区文件内联预览链接（图片产物在对话里 <img> 直显用；服务端回 Content-Disposition: inline）。 */
export function workspaceInlineUrl(conversationId: string, path: string): string {
  return `${workspaceDownloadUrl(conversationId, path)}&inline=1`;
}

// ---- 定时任务（服务端持久化；到点执行，结果回投对话，可选推送到 IM 机器人）----

export type ScheduleStatus = "success" | "failed" | "cancelled" | "skipped" | "error";
/** 触发投递的状态白名单（跳过/取消一律不推）。 */
export type ScheduleNotifyOn = "success" | "failed";
/** 通知策略：always=每期都推；on_alert=仅异常（+恢复）时推。 */
export type ScheduleNotifyPolicy = "always" | "on_alert";
/** 任务用途：报告 / 预警（表单回填；引擎以 notifyPolicy 为准）。 */
export type SchedulePurpose = "report" | "alert";

export interface ScheduleAlertState {
  firing?: boolean;
  lastAlertAt?: number;
  normalStreak?: number;
}

export interface ScheduleDto {
  id: string;
  conversationId: string;
  /** 结果回投的对话是本任务专属（服务端创建，每个任务一个）；旧数据可能缺省。 */
  ownConversation?: boolean;
  /**
   * 每期结果的落点（docs/scheduled-task-sessions-plan.md §3.1）：
   * "new"（缺省）= 每期开一个新会话，各期独立可回溯；"same" = 每期回投同一会话、沿用上下文。
   */
  runMode?: "new" | "same";
  /** 各期运行记录（新的在前，受服务端上限截断）。 */
  runs?: Array<{
    conversationId: string;
    at: number;
    status?: ScheduleStatus;
    marker?: AlertMarker;
    trigger?: "schedule" | "manual" | "wake";
    durationMs?: number;
  }>;
  /** 未读期数（>0 时侧栏显示角标；打开任一期会话后清零）。 */
  unreadRuns?: number;
  name?: string;
  prompt: string;
  /** 周期任务：5 段 cron（分 时 日 月 周）。与 onceAt 二选一。 */
  cron?: string;
  /** 一次性任务：目标时刻（毫秒）。跑完自动停用。 */
  onceAt?: number;
  /** 任务级外部工具允许清单（MCP 服务器 id）：与对话启用集取交集，只收窄不放开。 */
  mcpServers?: string[];
  /** 任务角色（建任务时确定；每期运行会话继承）。旧数据可能缺省。 */
  agentId?: string;
  /** 任务级技能勾选（技能目录名）：落到任务会话与每期运行会话，随运行注入系统提示。 */
  skills?: string[];
  notifyOn?: ScheduleNotifyOn[];
  /** 通知策略（docs/scheduled-spike-detection-plan.md）。缺省 always。 */
  notifyPolicy?: ScheduleNotifyPolicy;
  /** 用途：report / alert。 */
  purpose?: SchedulePurpose;
  /** 预警是否仍在告警中，以及恢复计数（只读）。 */
  alertState?: ScheduleAlertState;
  /** 最近一期预警结论标记（只读）。 */
  lastMarker?: AlertMarker;
  locale?: string;
  lastDelivery?: { at: number; ok: boolean; sent: number; error?: string };
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
  lastStatus?: ScheduleStatus;
  lastNote?: string;
  nextRunAt?: number;
  /** 因对话占用而开始排队等待的时刻（只读）。 */
  queuedSince?: number;
  /** 已排队的立即执行 / 事件唤醒（只读）。 */
  runRequestedAt?: number;
}

export interface ScheduleInput {
  /** 建任务时所在的对话（可选）：只用来沿用它的 Agent 角色；结果回投的对话由服务端另建。 */
  conversationId?: string;
  /** Agent 角色（/support 等非 generic 入口建任务时带上，专属对话按角色分槽）。 */
  agentId?: string;
  prompt: string;
  name?: string;
  cron?: string;
  onceAt?: number;
  mcpServers?: string[];
  /** 任务级技能勾选（技能目录名）。 */
  skills?: string[];
  notifyOn?: ScheduleNotifyOn[];
  notifyPolicy?: ScheduleNotifyPolicy;
  purpose?: SchedulePurpose;
  locale?: string;
  /** 每期结果的落点；缺省 "new"（每期新会话）。 */
  runMode?: "new" | "same";
}

export async function fetchSchedules(conversationId?: string): Promise<ScheduleDto[]> {
  const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
  const data = (await jsonFetch(`/agent/chat/schedules${query}`)) as { schedules: ScheduleDto[] };
  return data.schedules || [];
}

/** 新建定时任务：服务端同时创建任务专属对话（结果只回到那里），一并返回给前端接进侧栏。 */
export async function createChatSchedule(
  payload: ScheduleInput,
): Promise<{ schedule: ScheduleDto; conversation?: ConversationDto }> {
  const data = (await jsonFetch("/agent/chat/schedules", {
    method: "POST",
    body: JSON.stringify(payload),
  })) as { schedule: ScheduleDto; conversation?: ConversationDto };
  return data;
}

/** PATCH 入参：在「建任务入参」之上多两个只能由客户端/调度器改的字段。 */
export interface SchedulePatchInput extends Partial<Omit<ScheduleInput, "conversationId">> {
  enabled?: boolean;
  /** 未读期数（打开任一期会话后置 0）。 */
  unreadRuns?: number;
}

export async function patchChatSchedule(id: string, patch: SchedulePatchInput): Promise<ScheduleDto> {
  const data = (await jsonFetch(`/agent/chat/schedules/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })) as { schedule: ScheduleDto };
  return data.schedule;
}

/** 立即执行一期。不改原来的下次时间。reason 有内容时当作事件唤醒。 */
export async function runChatSchedule(id: string, reason?: string): Promise<ScheduleDto> {
  const data = (await jsonFetch(`/agent/chat/schedules/${encodeURIComponent(id)}/run`, {
    method: "POST",
    body: JSON.stringify(reason ? { reason } : {}),
  })) as { schedule: ScheduleDto };
  return data.schedule;
}

/** 事件唤醒：走专用 /wake 端点，reason 为空时服务端填「外部事件」。用户触发必推本期结果。 */
export async function wakeChatSchedule(id: string, reason?: string): Promise<ScheduleDto> {
  const data = (await jsonFetch(`/agent/chat/schedules/${encodeURIComponent(id)}/wake`, {
    method: "POST",
    body: JSON.stringify(reason ? { reason } : {}),
  })) as { schedule: ScheduleDto };
  return data.schedule;
}

/** 重启任务：清掉卡在「即将执行」的陈旧请求、重新启用、并触发一期运行。 */
export async function restartChatSchedule(id: string): Promise<ScheduleDto> {
  const data = (await jsonFetch(`/agent/chat/schedules/${encodeURIComponent(id)}/restart`, {
    method: "POST",
  })) as { schedule: ScheduleDto };
  return data.schedule;
}

/** 删除任务。结果会话会保留；removedConversations 恒为 0。 */
export async function deleteChatSchedule(id: string): Promise<{ removedConversations?: number; keptConversations?: number }> {
  const data = (await jsonFetch(`/agent/chat/schedules/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })) as { removedConversations?: number; keptConversations?: number };
  return data || {};
}

// ---- 结果投递通道（钉钉 / 飞书自定义机器人；凭据只写不回显）----

export type NotifyChannelKind = "dingtalk" | "feishu" | "wecom";

export interface NotifyChannelDto {
  id: string;
  kind: NotifyChannelKind;
  label: string;
  /** 只回域名：凭据（webhook 含 token）留在服务端。 */
  host: string;
  hasSecret: boolean;
  keyword?: string;
  /** 通道级启用开关（缺省 true）。关闭后所有引用它的任务都跳过投递。 */
  enabled?: boolean;
  createdAt: number;
}

export interface NotifyChannelInput {
  id?: string;
  kind: NotifyChannelKind;
  label?: string;
  /** 新建时必填；更新时留空 = 保持原值（前端拿不到脱敏后的原文）。 */
  webhook?: string;
  secret?: string;
  keyword?: string;
  /** 通道级启用开关（仅 upsert 透传：保存时带 id + enabled 即切换）。 */
  enabled?: boolean;
}

export async function fetchNotifyChannels(): Promise<NotifyChannelDto[]> {
  const data = (await jsonFetch("/agent/notify/channels")) as { channels: NotifyChannelDto[] };
  return data.channels || [];
}

export async function saveNotifyChannel(payload: NotifyChannelInput): Promise<NotifyChannelDto> {
  const data = (await jsonFetch("/agent/notify/channels", {
    method: "POST",
    body: JSON.stringify(payload),
  })) as { channel: NotifyChannelDto };
  return data.channel;
}

export async function deleteNotifyChannel(id: string): Promise<void> {
  await jsonFetch(`/agent/notify/channels/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** 测试发送：平台拒收（关键词/签名错）返回 ok:false + 原因，不算 HTTP 错误。 */
export async function testNotifyChannel(id: string): Promise<{ ok: boolean; error?: string }> {
  const data = (await jsonFetch(`/agent/notify/channels/${encodeURIComponent(id)}/test`, {
    method: "POST",
  })) as { ok: boolean; error?: string };
  return { ok: Boolean(data.ok), ...(data.error ? { error: data.error } : {}) };
}

// ---- 运行追踪（可观测）：run 级摘要，服务端按 owner 过滤，只看本设备的运行 ----

export interface RunTraceDto {
  runId: string;
  at: number;
  conversationId: string;
  model?: string;
  status: "success" | "failed" | "cancelled";
  durationMs: number;
  rounds?: number;
  toolCalls?: number;
  tokens?: number;
  costTokens?: number;
  modelRetries?: number;
  modelFallbacks?: number;
  /** 接地护栏纠正次数：>0 说明本轮有过「零数据作答」被拦。 */
  groundingRetries?: number;
  /** 事后核验次数：>0 说明收束前做过断言级核对。 */
  groundingVerifications?: number;
  /** 纠正用尽仍未取得工具数据 → 以确定性拒答收束（有编造倾向的信号）。 */
  ungrounded?: boolean;
  error?: string;
  release?: string;
  userText?: string;
}

export async function fetchTraceRuns(limit = 50): Promise<{ release?: string; runs: RunTraceDto[] }> {
  const data = (await jsonFetch(`/agent/chat/trace/runs?limit=${encodeURIComponent(String(limit))}`)) as {
    release?: string;
    runs?: RunTraceDto[];
  };
  return { release: data.release, runs: data.runs || [] };
}

// ---- 可观测端点封装（2026-12-17）：后端已暴露，前端此前只接了 trace/runs ----
// 仅封装调用与返回形状，不含 UI；是否上展示层由产品决定。
export interface SpanTraceDto {
  spanId: string;
  kind?: string;
  name?: string;
  start?: number;
  durationMs?: number;
  [key: string]: unknown;
}
export async function fetchTraceSpans(runId: string): Promise<{ runId: string; spans: SpanTraceDto[] }> {
  const data = (await jsonFetch(`/agent/chat/trace/spans?runId=${encodeURIComponent(runId)}`)) as {
    runId?: string;
    spans?: SpanTraceDto[];
  };
  return { runId: data.runId || runId, spans: data.spans || [] };
}

export async function fetchMetrics(days = 7): Promise<string> {
  const res = await fetch(`/agent/chat/metrics?days=${encodeURIComponent(String(days))}`, { credentials: "include" });
  if (!res.ok) throw new ApiError(`HTTP ${res.status}`, { status: res.status });
  return res.text();
}

export async function fetchEvalRuns(limit = 100): Promise<{ release?: string; evals: unknown[] }> {
  const data = (await jsonFetch(`/agent/chat/eval/runs?limit=${encodeURIComponent(String(limit))}`)) as {
    release?: string;
    evals?: unknown[];
  };
  return { release: data.release, evals: data.evals || [] };
}

export async function fetchEvalSummary(days = 7): Promise<{ release?: string; summary: unknown }> {
  const data = (await jsonFetch(`/agent/chat/eval/summary?days=${encodeURIComponent(String(days))}`)) as {
    release?: string;
    summary?: unknown;
  };
  return { release: data.release, summary: data.summary || {} };
}

export async function fetchAnomalies(limit = 50): Promise<{ release?: string; anomalies: unknown[] }> {
  const data = (await jsonFetch(`/agent/chat/anomalies?limit=${encodeURIComponent(String(limit))}`)) as {
    release?: string;
    anomalies?: unknown[];
  };
  return { release: data.release, anomalies: data.anomalies || [] };
}

export async function fetchAutonomy(): Promise<{ release?: string; autonomy: unknown }> {
  const data = (await jsonFetch("/agent/chat/autonomy")) as { release?: string; autonomy?: unknown };
  return { release: data.release, autonomy: data.autonomy || {} };
}

export async function fetchMcpProvenance(): Promise<unknown> {
  return jsonFetch("/agent/mcp/provenance");
}

export async function fetchOutputSchemas(): Promise<{ schemas: unknown[] }> {
  const data = (await jsonFetch("/agent/chat/output-schema")) as { schemas?: unknown[] };
  return { schemas: data.schemas || [] };
}

export async function fetchCostSummary(days = 7): Promise<unknown> {
  return jsonFetch(`/agent/chat/cost/summary?days=${encodeURIComponent(String(days))}`);
}

export interface AuditEventDto {
  at?: number;
  decision?: string;
  tool?: string;
  reason?: string;
  [key: string]: unknown;
}
export async function fetchAuditEvents(opts: { decision?: string; limit?: number; fromDay?: string } = {}): Promise<{ events: AuditEventDto[] }> {
  const params = new URLSearchParams();
  if (opts.decision) params.set("decision", opts.decision);
  if (opts.limit) params.set("limit", String(opts.limit));
  if (opts.fromDay) params.set("fromDay", opts.fromDay);
  const qs = params.toString();
  const data = (await jsonFetch(`/agent/chat/audit${qs ? `?${qs}` : ""}`)) as { events?: AuditEventDto[] };
  return { events: data.events || [] };
}
