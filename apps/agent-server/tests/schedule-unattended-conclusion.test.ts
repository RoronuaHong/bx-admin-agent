// 定时任务无人值守结论协议的端到端验证（2026-09-30，docs/scheduled-spike-detection-plan.md）：
// 本轮取证失败（接地护栏纠正用尽）时，预警任务的正文必须带 [NO_DATA] 首行标记，
// 报告任务的正文保持模型写的诚实兜底原文 —— 判据是**状态**，不是正文措辞。
// 复用 deep-agent-live 的 mock 手法：本地 mock OpenAI SSE 服务驱动真实 chatStream（无需真实模型）。
import { test, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";

// env 必须在 import 前设置（chat.ts 的常量在模块加载时读取）。
process.env.MONGO_URI = "mongodb://127.0.0.1:1"; // 端口拒绝 → 降级内存
process.env.MODEL_PROVIDERS = "mock";
process.env.MODEL_MOCK_PROVIDER = "openai";
process.env.MODEL_MOCK_NAME = "mock";
process.env.MODEL_MOCK_BASE_URL = "http://127.0.0.1:8792/v1";
process.env.MODEL_MOCK_API_KEY = "x";
process.env.MODEL_MOCK_CONTEXT_WINDOW = "128000";

const PORT = 8792;
/** 模型自由发挥的诚实兜底措辞（修复前它不会被换成协议句 → 预警正文没有首行标记）。 */
const HONEST_TEXT = "这次没有实际取数，没法下结论。";
/** 弱模型把注入指引原样复述成正文的失败形态（实测：任务计划块 + 硬性规则）。 */
const ECHO_GUIDE_TEXT = [
  "当前任务计划（由 write_todos 维护；每完成一步就更新状态，不要另起一份）：",
  "[x] 重新取最近 60 分钟会话量（完整计数）",
  "[x] 对照阈值 300 判定是否触发预警",
  "本次是定时预警检查（不是周期报告）。硬性规则：",
  "1) 正文第一行单独输出且只输出下列标记之一（方括号保留）：",
  "2) 不要写时间窗口、当前数量、阈值或任何条数。禁止自行换算 cron。",
  "3) 禁止 render_chart、export_data、写报告 HTML、基于截断片段估算/外推。",
].join("\n");

function textChunk(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`;
}

/** 弱模型把接地护栏的纠正提示逐字复述进 thinking 通道（实测故障形态）。 */
const GUIDE_ECHO_THINKING =
  "本条回复已作废：本轮没有任何工具返回的数据。请重新作答，二选一。" +
  "直接给出改好的回答正文：不要复述本条提示、不要说明你选了哪条路径。";
function reasoningChunk(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { reasoning: text } }] })}`;
}

function sse(lines: string[]): string {
  return lines.concat("data: [DONE]").join("\n\n") + "\n\n";
}

const server = http.createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    let buf = "";
    for await (const c of req) buf += c;
    const body = JSON.parse(buf) as { tools?: unknown[]; messages?: Array<{ content?: string }> };
    const echoMode = String(body.messages?.at(-1)?.content || "").includes("【echo】");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (!body.tools?.length) {
      // 无工具调用 = 护栏的辅助调用：分诊（DATA/NO_DATA 二选一）与诚实兜底要分开回。
      const sys = String(body.messages?.[0]?.content || "");
      if (sys.includes("只输出 DATA 或 NO_DATA")) {
        // 复述指引的文本不含事实断言，分诊按 NO_DATA 放行（ungrounded=false）—— 复现真实失败路径。
        res.end(sse([textChunk(echoMode ? "NO_DATA" : "DATA")]));
        return;
      }
      res.end(sse([textChunk(HONEST_TEXT)]));
      return;
    }
    // 主循环：只输出正文、不调任何工具 —— 零证据收束，触发接地护栏；
    // 同时在 reasoning 通道复述内部纠正提示，覆盖思考流外泄回归。
    res.end(sse([reasoningChunk(GUIDE_ECHO_THINKING), textChunk(echoMode ? ECHO_GUIDE_TEXT : "本轮没有取到可核对的数据。")]));
  } else {
    res.writeHead(404);
    res.end();
  }
});

let chatStream: (typeof import("../src/chat.js"))["chatStream"];
let createConversation: (typeof import("../src/conversations.js"))["createConversation"];
let fsRemoveConversation: (typeof import("../src/fs-store.js"))["fsRemoveConversation"];
let parseAlertMarker: (typeof import("../src/schedule-alert.js"))["parseAlertMarker"];

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  ({ chatStream } = await import("../src/chat.js"));
  ({ createConversation } = await import("../src/conversations.js"));
  ({ fsRemoveConversation } = await import("../src/fs-store.js"));
  ({ parseAlertMarker } = await import("../src/schedule-alert.js"));
});

afterAll(() => {
  server.close();
});

/** 跑一轮无人值守对话，返回最终上屏正文与 usage 里的未取证标记。 */
async function runUnattended(conversationId: string, conclusion: "alert" | "report", echo = false) {
  await createConversation({ id: conversationId, title: "verify", agentId: "support", mcpServers: ["mock"], model: "mock" });
  const texts: string[] = [];
  const thinkings: string[] = [];
  let ungrounded = false;
  for await (const ev of chatStream(
    conversationId,
    echo ? "检查一次当前情况并给出结论【echo】" : "检查一次当前情况并给出结论",
    { sessionId: `sched-${conversationId}`, unattendedConclusion: conclusion },
    undefined,
  )) {
    if (ev.type === "text") texts.push((ev as { text: string }).text);
    else if (ev.type === "thinking_delta") thinkings.push((ev as { text: string }).text);
    else if (ev.type === "usage" && (ev as { ungrounded?: boolean }).ungrounded) ungrounded = true;
  }
  fsRemoveConversation(conversationId);
  return { text: texts.join("").trim(), thinking: thinkings.join(""), ungrounded };
}

test("预警任务取证失败 → 正文首行是 [NO_DATA]（不认模型自由措辞）", async () => {
  const { text, ungrounded } = await runUnattended("verify-sched-alert", "alert");
  expect(ungrounded, "这一轮应被判为「未取得工具数据」").toBe(true);
  expect(parseAlertMarker(text), `预警正文首行必须是协议标记，实际：${text}`).toBe("NO_DATA");
  // 协议句取代模型的自由措辞：后者是交互语境的话术，在这里只是噪音。
  expect(text).not.toContain(HONEST_TEXT);
}, 30000);

test("报告任务取证失败 → 保留诚实兜底原文，且未取证状态照常上报", async () => {
  const { text, ungrounded } = await runUnattended("verify-sched-report", "report");
  expect(ungrounded).toBe(true);
  // 报告没有首行标记协议：正文原样保留，由调度器按 ungrounded 记「未产出结论」。
  expect(text).toContain(HONEST_TEXT);
  expect(parseAlertMarker(text)).toBe(null);
}, 30000);

test("预警任务复述注入指引 → 正文换成 [NO_DATA] 协议句，规则不进对话气泡", async () => {
  const { text, ungrounded } = await runUnattended("verify-sched-echo", "alert", true);
  // 复述指引不含事实断言，接地分诊放行 → ungrounded=false，靠指引回显检测兜底。
  expect(ungrounded).toBe(false);
  expect(parseAlertMarker(text), `预警正文首行必须是协议标记，实际：${text}`).toBe("NO_DATA");
  expect(text).not.toContain("硬性规则");
  expect(text).not.toContain("当前任务计划");
}, 30000);

test("预警任务把内部纠正提示写进 thinking → 思考流不进事件缓冲（不流式外泄/不落库重放）", async () => {
  const { text, thinking } = await runUnattended("verify-sched-thinking", "alert");
  expect(thinking).toBe("");
  expect(text).not.toContain("本条回复已作废");
  expect(parseAlertMarker(text)).toBe("NO_DATA");
}, 30000);
