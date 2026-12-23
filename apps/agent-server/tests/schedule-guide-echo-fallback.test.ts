// 候选链「假成功」自愈的端到端验证（2026-12-23，印度客服对话量预警故障）：
// 弱模型（如 glm4flash）在预警任务里把注入指引整段复述成正文、一轮都不调工具，
// 却 HTTP 200 有正文 → 旧逻辑当成成功就地收尾，截胡了后面真正取数的候选。
// 修复后：识别「零取数 + 复述指引」为取值失败，自动换下一个候选重跑，让能取数的模型接棒。
import { test, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";

// env 必须在 import 前设置（chat.ts 的常量在模块加载时读取）。
process.env.MONGO_URI = "mongodb://127.0.0.1:1";
process.env.MODEL_PROVIDERS = "echo,good";
process.env.MODEL_SWITCH_ON_INVALID_OUTPUT = "on";
process.env.MODEL_ECHO_PROVIDER = "openai";
process.env.MODEL_ECHO_NAME = "echo";
process.env.MODEL_ECHO_BASE_URL = "http://127.0.0.1:18896/v1";
process.env.MODEL_ECHO_API_KEY = "x";
process.env.MODEL_ECHO_CONTEXT_WINDOW = "128000";
process.env.MODEL_GOOD_PROVIDER = "openai";
process.env.MODEL_GOOD_NAME = "good";
process.env.MODEL_GOOD_BASE_URL = "http://127.0.0.1:18897/v1";
process.env.MODEL_GOOD_API_KEY = "x";
process.env.MODEL_GOOD_CONTEXT_WINDOW = "128000";

const ECHO_TEXT = [
  "当前任务计划（由 write_todos 维护；每完成一步就更新状态，不要另起一份）：",
  "[x] 重新取最近 60 分钟会话量（完整计数）",
  "本次是定时预警检查（不是周期报告）。硬性规则：",
  "1) 正文第一行单独输出且只输出下列标记之一（方括号保留）：",
  "2) 不要写时间窗口、当前数量、阈值或任何条数。禁止自行换算 cron。",
  "3) 禁止 render_chart、export_data、写报告 HTML、基于截断片段估算/外推。",
].join("\n");

function sse(lines: string[]): string {
  return lines.concat("data: [DONE]").join("\n\n") + "\n\n";
}
function textChunk(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`;
}
function toolCallChunk(id: string, name: string, args: string): string {
  return `data: ${JSON.stringify({
    choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }] } }],
  })}`;
}

// 第一个候选：零工具调用、HTTP 200 有正文（假成功）。
// - "echo"：复述注入指引；
// - "honest"：仅写合法协议句 [NO_DATA]（接地护栏走诚实兜底，looksLikeGuideEcho 因标记短路）。
let echoMode: "echo" | "honest" = "echo";
const echoServer = http.createServer(async (req, res) => {
  let buf = "";
  for await (const c of req) buf += c;
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const body = JSON.parse(buf) as { tools?: unknown[]; messages?: Array<{ content?: string }> };
  if (!body.tools?.length) {
    const sys = String(body.messages?.[0]?.content || "");
    res.end(sse([textChunk(sys.includes("只输出 DATA 或 NO_DATA") ? "NO_DATA" : "这次没有取到可核对的数据。")]));
    return;
  }
  res.end(sse([textChunk(echoMode === "honest" ? "[NO_DATA]\n这次没有取到可核对的数据，没有下结论。" : ECHO_TEXT)]));
});

// 第二个候选：真正调用取数工具并给出完整计数结论。
let goodToolCalls = 0;
const goodServer = http.createServer(async (req, res) => {
  let buf = "";
  for await (const c of req) buf += c;
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const body = JSON.parse(buf) as { tools?: unknown[]; messages?: Array<{ content?: string }> };
  if (!body.tools?.length) {
    const sys = String(body.messages?.[0]?.content || "");
    res.end(sse([textChunk(sys.includes("只输出 DATA 或 NO_DATA") ? "DATA" : "这次没有取到可核对的数据。")]));
    return;
  }
  // 第 1 轮调工具，第 2 轮给结论
  const hasToolResult = body.messages?.some((m) => String(m.content || "").includes("tool_call_id")) ||
    body.messages?.some((m) => Array.isArray((m as unknown as { tool_calls?: unknown[] }).tool_calls));
  if (!hasToolResult) {
    goodToolCalls += 1;
    res.end(sse([toolCallChunk("call_1", "count_list_by_time", '{"window":"60m"}')]));
    return;
  }
  res.end(sse([textChunk("[NORMAL]\n最近 60 分钟会话量 12 条，未超过阈值 300。")]));
});

let chatStream: (typeof import("../src/chat.js"))["chatStream"];
let createConversation: (typeof import("../src/conversations.js"))["createConversation"];
let fsRemoveConversation: (typeof import("../src/fs-store.js"))["fsRemoveConversation"];
let parseAlertMarker: (typeof import("../src/schedule-alert.js"))["parseAlertMarker"];
let SCHEDULE_ALERT_GUIDE: (typeof import("../src/schedule-alert.js"))["SCHEDULE_ALERT_GUIDE"];
let patchConversation: (typeof import("../src/conversations.js"))["patchConversation"];

beforeAll(async () => {
  await new Promise<void>((r) => echoServer.listen(18896, "127.0.0.1", r));
  await new Promise<void>((r) => goodServer.listen(18897, "127.0.0.1", r));
  ({ chatStream } = await import("../src/chat.js"));
  ({ createConversation, patchConversation } = await import("../src/conversations.js"));
  ({ fsRemoveConversation } = await import("../src/fs-store.js"));
  ({ parseAlertMarker, SCHEDULE_ALERT_GUIDE } = await import("../src/schedule-alert.js"));
}, 30000);

afterAll(async () => {
  if (fsRemoveConversation) {
    fsRemoveConversation("verify-echo-fallback");
    fsRemoveConversation("verify-conv-model");
    fsRemoveConversation("verify-honest-fallback");
  }
  echoServer.close();
  goodServer.close();
});

test("预警任务首候选零取数但写了合法 [NO_DATA]（接地诚实兜底）→ 仍换候选重跑", async () => {
  echoMode = "honest";
  const before = goodToolCalls;
  await createConversation({
    id: "verify-honest-fallback",
    title: "verify",
    agentId: "support",
    mcpServers: [],
  });
  const models: string[] = [];
  for await (const ev of chatStream(
    "verify-honest-fallback",
    "检查印度对话量是否暴涨，超过 300 → 异常",
    { sessionId: "sched-honest-fallback", unattendedConclusion: "alert", taskGuide: SCHEDULE_ALERT_GUIDE },
    undefined,
  )) {
    if (ev.type === "model") models.push(ev.label);
  }
  echoMode = "echo";
  expect(models).toContain("echo");
  expect(models).toContain("good");
  expect(goodToolCalls).toBeGreaterThan(before);
  fsRemoveConversation?.("verify-honest-fallback");
}, 30000);

test("预警任务首候选复述指引零取数 → 换候选重跑，第二个候选取数并给结论", async () => {
  echoMode = "echo";
  await createConversation({
    id: "verify-echo-fallback",
    title: "verify",
    agentId: "support",
    mcpServers: [],
  });
  const texts: string[] = [];
  const models: string[] = [];
  for await (const ev of chatStream(
    "verify-echo-fallback",
    "检查印度对话量是否暴涨，超过 300 → 异常",
    { sessionId: "sched-echo-fallback", unattendedConclusion: "alert", taskGuide: SCHEDULE_ALERT_GUIDE },
    undefined,
  )) {
    if (ev.type === "text") texts.push(ev.text);
    if (ev.type === "model") models.push(ev.label);
  }
  const text = texts.join("");
  // 首候选复述指引被识破为「假成功」，换到第二个候选并真实发起取数工具调用。
  expect(models).toContain("echo");
  expect(models).toContain("good");
  expect(goodToolCalls).toBeGreaterThan(0);
  // 正文不再是被复述的指引，且首行是合法协议标记（mock 的计数结果不完整时按 [NO_DATA] 诚实收束）。
  expect(["NORMAL", "NO_DATA", "SPIKE"]).toContain(parseAlertMarker(text));
  expect(text).not.toContain("硬性规则");
  expect(text).not.toContain("当前任务计划");
}, 30000);

test("对话设置里点名的模型在定时运行中被优先采用（不再按免费优先先试 echo）", async () => {
  // 定时运行不传 opts.model，只认 conversation.model（用户在下拉里选的模型）。
  await createConversation({
    id: "verify-conv-model",
    title: "verify",
    agentId: "support",
    mcpServers: [],
  });
  await patchConversation("verify-conv-model", { model: "good" });
  const models: string[] = [];
  for await (const ev of chatStream(
    "verify-conv-model",
    "检查印度对话量是否暴涨，超过 300 → 异常",
    { sessionId: "sched-conv-model", unattendedConclusion: "alert", taskGuide: SCHEDULE_ALERT_GUIDE },
    undefined,
  )) {
    if (ev.type === "model") models.push(ev.label);
  }
  expect(models[0]).toBe("good");
  expect(models).not.toContain("echo");
}, 30000);
