export interface LocalizedToken {
  code: string;
  params?: Record<string, string | number | boolean | null>;
  defaultMessage?: string;
}

export interface ApiErrorPayload {
  error: LocalizedToken;
}

/** 预警结论文本首行标记。服务端判定与前端展示共用这一份。 */
export type AlertMarker = "SPIKE" | "NORMAL" | "NO_DATA";

/** 认结论首行的协议标记，忽略正文。大小写不敏感；标记后可以换行，也可以同一行带摘要。 */
export function parseAlertMarker(text: string): AlertMarker | null {
  const first = String(text || "")
    .trim()
    .split(/\r?\n/, 1)[0]
    ?.trim() || "";
  const matched =
    first.match(/^\[(SPIKE|NORMAL|NO_DATA)\]\s*$/i) ||
    first.match(/^\[(SPIKE|NORMAL|NO_DATA)\](?:\s|$)/i);
  if (!matched) return null;
  return matched[1]!.toUpperCase() as AlertMarker;
}

/** 客服助手封闭分类的一格。high / review / low 表示分布有多集中，alert 表示到达执行线，missing 表示没有结果。都不表示已经改派或已经授权。 */
export interface SupportLabelItem {
  id: string;
  label: string;
  value: string;
  band: "high" | "review" | "low" | "missing" | "alert";
}

/** 客服助手一轮的分类结果。risk 只标记高风险，不改正文。 */
export interface SupportLabels {
  items: SupportLabelItem[];
  draft: "keep" | "flag" | "risk" | "unchecked";
}

/** 任务规划条目（Deep Agents 的 write_todos 形态：全量替换，非增量）。 */
export interface TodoItem {
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
}

/** 工具风险级别（副作用强弱；数据外发是另一正交轴，后续再扩展）。 */
export type RiskLevel = "read" | "write" | "destructive";

/** 结构化澄清的一个选项（工具 request_clarification 的产物）。 */
export interface ClarifyOption {
  label: string;
  description?: string;
}

/**
 * 图表族白名单：内置工具 `render_chart` 的校验依据，也是前端 G2 / G6 的分流依据。
 * 清单放共享包是**刻意**的——服务端工具白名单与前端渲染分流必须同源，
 * 各自维护一份的后果是「后端放行了一种新图型、前端按统计图去画」，静默降级成表格。
 */
export const CHART_TYPES = [
  "pie",
  "bar",
  "column",
  "line",
  "area",
  "scatter",
  "radar",
  "treemap",
  "funnel",
  "boxplot",
  "histogram",
  "waterfall",
  "dual_axes",
  "sankey",
  "mind_map",
  "org_chart",
  "network",
] as const;

/**
 * 关系/层级形态的图表族：`data` 是 `{nodes,edges}` 或 `{name,children}` 结构（不是行数组）。
 * 服务端 `render_chart` 用它校验 data 形态。注意它与「用哪个渲染框架」**不是一回事**：
 * sankey 用这种数据，但渲染走 G2（G2 有 sankey mark；G6 没有桑基布局，用 G6 画只会得到
 * 一堆叠在同一位置的节点），所以前端分流看的是下面的 `G6_CHART_TYPES`。
 */
export const GRAPH_CHART_TYPES = ["sankey", "mind_map", "org_chart", "network"] as const;

/** 真正走 G6 渲染的图形类（关系 / 层级 / 架构）：其余图型一律走 G2 的统计图语法。 */
export const G6_CHART_TYPES = ["mind_map", "org_chart", "network"] as const;

/**
 * 图表 spec（内置工具 render_chart 的产出）：服务端只透传，浏览器用 AntV 本地绘制
 * （零外链、数据不出本机）。
 *
 * 这个形状**三处共用同一定义**——chat 事件（`ChatEvent` 的 chart 变体）、
 * 落库快照（`StoredMessage.charts`）、前端组件（ChartCard / web 的 ChartSpec 类型）：
 * 各自声明一份的结果是「落库类型与渲染类型漂移」（旧代码就出现过落库只认 13 种图型、
 * 而工具白名单已有 17 种，且图形类的 data 被声明成数组）。
 */
export interface ChartSpec {
  /** 图表族，取值见 `CHART_TYPES`（`G6_CHART_TYPES` 里的走 G6，其余走 G2）。 */
  chartType: string;
  /** 真实数据：统计图为行对象数组，图形类为 {nodes,edges} 或 {name,children} 层级结构（来自工具取数，禁止编造）。 */
  data: unknown;
  title?: string;
  /** 字段映射（x/y/color/size/series 等）。 */
  encode?: Record<string, string>;
  /** 额外选项（轴标题、图布局等）。 */
  options?: Record<string, unknown>;
}

/**
 * 可下载产物（内置工具 `export_data` 的产出）：对话工作区里的一个真实文件，
 * 用户通过下方 `artifact` 事件对应的下载卡片取走。
 *
 * 与 `ChartSpec` 同一条纪律——**三处共用同一定义**：chat 事件（`ChatEvent` 的 artifact 变体）、
 * 落库快照（`StoredMessage.artifacts`）、前端下载卡片。各自声明一份的后果是「落库形状与渲染形状漂移」。
 *
 * 这里**不放文件内容**：内容始终留在服务端工作区，事件只带「指针 + 展示元数据」，
 * 下载走 `GET /chat/conversations/:id/files/download?path=`。
 */
export interface ArtifactSpec {
  /** 工作区内相对路径（下载端点的 path 参数，同时是前端的去重键）。 */
  path: string;
  /** 展示名（含扩展名，供下载卡片与 Content-Disposition 用）。 */
  name: string;
  /** 字节数（展示用；真实大小以下载时的文件系统状态为准）。 */
  bytes: number;
  /** MIME（下载响应的 Content-Type）。 */
  mime: string;
}

// 流式事件契约（server → web，HTTP Streamable / NDJSON 每行一条）：直连大模型时只有
// 模型标识、流式文本与终态；勾选 MCP 后额外产出工具步骤事件（tool_call / tool_result）
// 与写操作确认事件；任务规划（write_todos）产出 todos 事件。
// 支持扩展思考的模型（Claude 3.7+/4、o 系列）会在回答前产出 thinking 事件：前端渲染成
// 可折叠的「思考过程」块，取代静默规划期的「正在规划…」占位（最佳实践：实时展示推理）。
type ChatEventBody =
  | { type: "text"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "thinking"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "model"; id: string; label: string }
  | { type: "tool_call"; id: string; name: string; server?: string; args?: string }
  | {
      type: "tool_result";
      id: string;
      name: string;
      ok: boolean;
      /**
       * 是否**真正执行过**（后端区分「闸门未通过/跳过」与「真执行失败」）。
       * - `false` = 未执行（技能闸、未授权、同轮重复跳过、等待澄清等）→ UI 黄色「未执行」+ 原因；
       * - `true` 且 `ok:false` = 工具真的跑失败 → UI 红色「失败」。
       * 旧版本/未发此字段时按 `undefined` 处理（沿用红色失败，不影响既有行为）。
       */
      executed?: boolean;
      text: string;
    }
  | {
      type: "confirmation_required";
      /** 工具调用 id（UI 关联步骤用，不再用于批准）。 */
      id: string;
      /** 服务端签发的一次性确认票据（批准必须用它，与请求会话绑定）。 */
      ticket: string;
      name: string;
      server?: string;
      args?: string;
      /** 生效风险级别（read 不弹卡；write/destructive 弹卡）。 */
      level?: RiskLevel;
      reason?: string;
      /** 关键参数摘要（截断 + 敏感键脱敏），让用户知情批准。 */
      argSummary?: Array<{ key: string; value: string }>;
      /** 是否可提供「本对话只读授权」勾选（仅未声明级别的外部服务器工具）。 */
      canGrantRead?: boolean;
      /** 票据有效期（毫秒）：超时未应答按拒绝处理（fail-closed），前端据此提示时限。 */
      expiresInMs?: number;
    }
  | { type: "confirmation_response"; id: string; confirmed: boolean }
  | {
      /** 结构化澄清（工具 request_clarification）：把「散文追问」升级为带选项的选项卡。 */
      type: "clarification_required";
      id: string;
      /** 与确认卡同源的一次性票据（会话绑定、超时按「跳过」处理）。 */
      ticket: string;
      question: string;
      options: ClarifyOption[];
      /** 缺的是哪个决策点（由模型声明，界面与日志展示用；未声明时不显示）。 */
      missingField?: string;
      /** 为什么它会影响答案或下一步动作（由模型声明，一句话）。 */
      whyItMatters?: string;
      expiresInMs?: number;
    }
  | { type: "clarification_response"; id: string; answer?: string }
  | { type: "todos"; todos: TodoItem[] }
  | {
      /** 子代理（task）启动：独立事件维度，旧前端忽略未知 type 即可向后兼容。 */
      type: "subagent_start";
      /** 子代理运行 id（跨事件唯一，前端独立取消用）。 */
      id: string;
      /** 父代理发起的 task 工具调用 id（UI 关联步骤用）。 */
      parentId: string;
      description: string;
      /** 子代理类型 id（task 的 subagent_type，缺省 general-purpose）；UI 展示用，不影响执行。可选，旧前端忽略。 */
      subagentType?: string;
      /** UI 短标签（task 的 label，不参与去重与执行）；可选，旧前端忽略。 */
      label?: string;
    }
  | { type: "subagent_delta"; id: string; text: string }
  | {
      type: "subagent_end";
      id: string;
      ok: boolean;
      /** 终态：正常完成 / 被独立取消 / 执行出错。 */
      status: "done" | "cancelled" | "error";
      text: string;
    }
  | { type: "error"; error: LocalizedToken; message?: string; code?: string | number }
  /** 任务被抢占 / 用户中止：前端据此把对应气泡标记「已停止」并停止渲染后续增量（见 cancelled 事件说明）。 */
  | { type: "cancelled" }
  | ({ type: "chart" } & ChartSpec)
  /**
   * 可下载产物（`export_data` 产出）：前端渲染成下载卡片。
   * 与 chart 同构——产物实体在服务端，事件只负责「让界面知道有这个文件可下载」。
   */
  | ({ type: "artifact" } & ArtifactSpec)
  | {
      /** 本轮上下文用量（透明度）：跨轮 token 占用、预算、丢弃条数与被清理的工具结果数。 */
      type: "usage";
      /** 历史 + 本轮输入占用的 token（不含工具 schema 与输出预留）。 */
      tokens: number;
      /** 本次可用的历史 token 预算。 */
      budget: number;
      /** 模型上下文窗口（token）。 */
      window: number;
      /** 参与本次请求的历史消息条数。 */
      turns: number;
      /** 因预算被丢弃的较早消息条数。 */
      dropped: number;
      /** 本次请求是否携带了历史摘要（上下文压缩产物）。 */
      summarized?: boolean;
      /** 本轮被清理（占位化）的工具结果条数。 */
      toolResultsCleared: number;
      /** 本轮被卸载到虚拟文件系统（可 fs_read 取回）的工具结果条数。 */
      toolResultsOffloaded?: number;
      /** 真正执行过且失败的工具调用数（第 3 批 P2-2：工具健康度；闸门拒绝/同轮跳过等未执行的不计）。 */
      toolFailures?: number;
      /** 综合轮次数（无工具调用、直接收束出答案的轮数；P2-2 收敛质量）。 */
      synthesisRounds?: number;
      /** 同一工具被重复调用的最大次数（P2-2 效率维度）。 */
      toolRepeatMax?: number;
      /** 分类器调用次数（第 7 批，客服路的 Jev）。未配置密钥时为 0——「没配」不算「调用」。 */
      classifierCalls?: number;
      /** 分类器调用失败次数（网络/超时/HTTP 非 2xx；被外部中止不计）。 */
      classifierFailures?: number;
      /** 工具循环实际使用的轮次（模型调用次数）。 */
      rounds?: number;
      /** 本轮实际执行的工具调用次数。 */
      toolCalls?: number;
      /** 模型调用瞬时失败的重试次数（对用户透明的重试）。 */
      modelRetries?: number;
      /** 因主模型失败而切换到备用模型的次数（韧性降级）。 */
      modelFallbacks?: number;
      /** 因「取值失败」（HTTP 200 但无可用正文、未下发可见正文）换模型的次数，与错误码 fallback 区分。 */
      invalidOutputFallbacks?: number;
      /** 因连续失败被熔断跳过的工具调用次数。 */
      toolFusions?: number;
      /** 协议护栏拦截并纠正的次数：把工具调用写成正文文本、或用图片占位符假装出图。 */
      pseudoCallRetries?: number;
      /** 接地护栏纠正次数（零数据作答被作废并回灌提示补取数据的次数）。 */
      groundingRetries?: number;
      /** 事后核验次数（收束前对「回答 vs 本轮证据」做断言级核对的次数）。 */
      groundingVerifications?: number;
      /** 纠正后仍未取得任何工具数据、最终以确定性拒答收束。 */
      ungrounded?: boolean;
      /** 循环累计发送的 prompt token 估算（成本护栏开启时统计）。 */
      costTokens?: number;
      /**
       * 本期模型不可用的状态码（402 / 429 / 500 …）：所有候选模型都失败时才携带。
       * 调度侧据此把定时任务如实记为 failed 并推送企业 IM（没有 error 事件，正文只是人话说明）。
       */
      modelStatus?: string;
      /**
       * 所有候选模型都因「额度 / 余额耗尽（402）」失败：提示文案从「切换到仍有额度的模型」
       * 改为「所有候选模型额度均已耗尽，请充值 / 续费」——已无模型可切，再建议切换是误导。
       * 仅在 modelStatus 为 402 且有多个候选失败时才有意义。
       */
      modelStatusAllExhausted?: boolean;
    }
  | { type: "done" }
  /**
   * 客服助手这一路的封闭分类。不改页面、不换模型。
   * draft=risk 时正文仍保留，只把承诺标成高风险。代发另由服务端拒绝。
   */
  | { type: "support_labels"; labels: SupportLabels }
  /**
   * 传输层保活（长静默期的模型思考 / 长工具执行）：不占序号、不进服务端事件缓冲，
   * 前端忽略即可——它的作用只是让代理与空闲超时看到连接还活着。
   */
  | { type: "ping"; t: number };

/**
 * 事件信封：断线续传的游标来源。
 *
 * 对齐两处业界做法：SSE 的 `id:` + 重连时的 `Last-Event-ID`，以及 OpenAI Responses 流式事件的
 * `sequence_number`。服务端给每个**进入任务缓冲**的事件打上任务内单调递增的 `seq`，
 * 客户端只需记住最后消费到的 `seq`，重连时带 `?from=<seq>` 就能精确续读——
 * 既不用整段重放（整段重放会把已显示的正文再拼一遍），也不会有事件被跳过。
 * 未进入缓冲的事件（如 `text_delta` 只累加、`ping` 只保活）不带 `seq`。
 */
export interface ChatEventEnvelope {
  /** 任务内单调递增序号（同一任务内连续；跨任务不复用、不保证递增）。 */
  seq?: number;
}

export type ChatEvent = ChatEventBody & ChatEventEnvelope;
