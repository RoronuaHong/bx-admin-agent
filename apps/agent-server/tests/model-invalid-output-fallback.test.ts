// 取值失败换模型重跑（按最佳实践：HTTP 200 但无可用正文、且未下发可见正文时切换候选）：
// ① 空回复模型 → 换下一个候选重跑整轮对话，usage.invalidOutputFallbacks 计数；
// ② 已下发正文后不再切换（避免两段回答拼接）；
// ③ 开关 off 时不切换（一键回滚）；
// ④ 错误码路径不受影响（仍走原冷却 / modelStatus）。
import { test, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

let handler: http.RequestListener = () => {};
const server = http.createServer((req, res) => handler(req, res));
await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const PORT = (server.address() as AddressInfo).port;

process.env.MONGO_URI = "mongodb://127.0.0.1:1";
process.env.MODEL_PROVIDERS = "emptyfirst,goodsecond";
process.env.MODEL_CALL_RETRIES = "0"; // 空回合不原地重试，快速走到取值失败切换
process.env.MODEL_SWITCH_ON_INVALID_OUTPUT = "on";
// 关掉接地护栏 / 事后核验：让「HTTP 200 空回复」走纯粹的取值失败路径，
// 不被转成「业务无数据的诚实兜底」（那是风险 2 的独立边界，见生产行为说明）。
process.env.GROUNDING_GUARD = "off";
process.env.GROUNDING_VERIFY = "off";
for (const id of ["emptyfirst", "goodsecond"]) {
  const key = id.toUpperCase();
  process.env[`MODEL_${key}_PROVIDER`] = "openai";
  process.env[`MODEL_${key}_NAME`] = id;
  process.env[`MODEL_${key}_BASE_URL`] = `http://127.0.0.1:${PORT}/v1`;
  process.env[`MODEL_${key}_API_KEY`] = "x";
  process.env[`MODEL_${key}_CONTEXT_WINDOW`] = "128000";
}

function textChunk(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`;
}
function sse(lines: string[]): string {
  return lines.concat("data: [DONE]").join("\n\n") + "\n\n";
}

type Mode = "empty" | "answer" | "answer-then-empty";
let mode: Mode = "empty";
const calls: Record<string, number> = { emptyfirst: 0, goodsecond: 0 };

handler = (req, res) => {
  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    let buf = "";
    req.on("data", (c) => (buf += c));
    req.on("end", () => {
      const body = JSON.parse(buf || "{}") as { model?: string };
      const model = String(body.model || "");
      calls[model] = (calls[model] || 0) + 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (model === "goodsecond" || mode === "answer") {
        res.end(sse([textChunk("这是第二个模型的正常结论。")]));
      } else if (mode === "answer-then-empty" && model === "emptyfirst" && calls[model] === 1) {
        // 第一轮已下发正文，之后空回复：不该再换模型重跑
        res.end(sse([textChunk("第一个模型已经写出的正文。")]));
      } else {
        // HTTP 200，但既无正文也无工具调用 = 取值失败
        res.end(sse([]));
      }
    });
    return;
  }
  res.writeHead(404);
  res.end();
};

interface RunResult {
  text: string;
  modelFallbacks: number;
  invalidOutputFallbacks: number;
  modelStatus?: string;
  models: string[];
}

let chatStream: (typeof import("../src/chat.js"))["chatStream"];
let createConversation: (typeof import("../src/conversations.js"))["createConversation"];
let fsRemoveConversation: (typeof import("../src/fs-store.js"))["fsRemoveConversation"];

beforeAll(async () => {
  ({ chatStream } = await import("../src/chat.js"));
  ({ createConversation } = await import("../src/conversations.js"));
  ({ fsRemoveConversation } = await import("../src/fs-store.js"));
});
afterAll(() => server.close());

async function run(conversationId: string): Promise<RunResult> {
  await createConversation({ id: conversationId, title: "invalid-output", mcpServers: ["mock"] });
  const result: RunResult = { text: "", modelFallbacks: -1, invalidOutputFallbacks: -1, models: [] };
  for await (const ev of chatStream(conversationId, "给我结论", { sessionId: `inv-${conversationId}` }, undefined)) {
    if (ev.type === "text") result.text += ev.text;
    else if (ev.type === "model") result.models.push(ev.id);
    else if (ev.type === "usage") {
      result.modelFallbacks = ev.modelFallbacks;
      result.invalidOutputFallbacks = ev.invalidOutputFallbacks ?? -1;
      result.modelStatus = ev.modelStatus;
    }
  }
  fsRemoveConversation(conversationId);
  return result;
}

test("HTTP 200 空回复 → 换下一个可用模型重跑整轮对话，并记 invalidOutputFallbacks", async () => {
  mode = "empty";
  calls.emptyfirst = 0;
  calls.goodsecond = 0;
  process.env.MODEL_SWITCH_ON_INVALID_OUTPUT = "on";
  const r = await run("inv-switch-on");
  expect(r.models, `应切换到 goodsecond，实际：${r.models.join(",")}`).toContain("goodsecond");
  expect(r.text).toContain("第二个模型的正常结论");
  expect(r.invalidOutputFallbacks).toBeGreaterThanOrEqual(1);
  expect(r.modelStatus).toBeUndefined(); // 取值失败不写冷却 / 不报状态码
}, 30000);

test("已向用户下发正文后不再静默换模型（无两段回答拼接）", async () => {
  mode = "answer-then-empty";
  calls.emptyfirst = 0;
  calls.goodsecond = 0;
  process.env.MODEL_SWITCH_ON_INVALID_OUTPUT = "on";
  const r = await run("inv-emitted-text");
  expect(r.text).toContain("第一个模型已经写出的正文");
  expect(r.text).not.toContain("第二个模型的正常结论");
  expect(r.invalidOutputFallbacks).toBe(0);
}, 30000);

test("开关 off → 取值失败不换模型（一键回滚）", async () => {
  mode = "empty";
  calls.emptyfirst = 0;
  calls.goodsecond = 0;
  process.env.MODEL_SWITCH_ON_INVALID_OUTPUT = "off";
  const r = await run("inv-switch-off");
  expect(r.models).not.toContain("goodsecond");
  expect(r.invalidOutputFallbacks).toBe(0);
  process.env.MODEL_SWITCH_ON_INVALID_OUTPUT = "on";
}, 30000);
