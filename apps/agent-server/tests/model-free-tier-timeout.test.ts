// 2026-12-24「一小时打光 50 req/天」端到端回归：
// 复现 trace 里 08:10 / 09:00 两期的真实形态——免费模型 180s 超时后原地重试 3 次，
// 白烧 3 次共享日额度 + 9 分钟。修复后免费模型轮内不原地重试（MODEL_FREE_CALL_RETRIES=0），
// 一次超时即交候选链切到付费兜底；「免费优先、付费兜底」排序不变。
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
process.env.MODEL_PROVIDERS = "freetimeout,paidok";
process.env.MODEL_CALL_RETRIES = "2"; // 付费模型仍按默认重试
process.env.MODEL_FREE_CALL_RETRIES = "0"; // 免费档轮内不原地重试
process.env.GROUNDING_GUARD = "off";
process.env.GROUNDING_VERIFY = "off";
process.env.MODEL_CATALOG_DISCOVERY = "off";
process.env.MODEL_QUOTA_PREFLIGHT = "off";
for (const id of ["freetimeout", "paidok"]) {
  const key = id.toUpperCase();
  process.env[`MODEL_${key}_PROVIDER`] = "openai";
  process.env[`MODEL_${key}_NAME`] = id;
  process.env[`MODEL_${key}_BASE_URL`] = `http://127.0.0.1:${PORT}/v1`;
  process.env[`MODEL_${key}_API_KEY`] = "x";
  process.env[`MODEL_${key}_CONTEXT_WINDOW`] = "128000";
}
process.env.MODEL_FREETIMEOUT_LABEL = "FreeTimeout(OR免费)";
process.env.MODEL_FREETIMEOUT_TIMEOUT_MS = "400"; // 模拟 180s 超时，缩短到 400ms 便于回归

const calls: Record<string, number> = { freetimeout: 0, paidok: 0 };

handler = (req, res) => {
  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    let buf = "";
    req.on("data", (c) => (buf += c));
    req.on("end", () => {
      const model = String((JSON.parse(buf || "{}") as { model?: string }).model || "");
      calls[model] = (calls[model] || 0) + 1;
      if (model === "freetimeout") {
        // 永不响应：客户端在 model.timeoutMs 后判定超时（与 180s 超时同路径）
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: "付费兜底结论" } }] })}`;
      res.end(`${chunk}\n\ndata: [DONE]\n\n`);
    });
    return;
  }
  res.writeHead(404);
  res.end();
};

let chatStream: (typeof import("../src/chat.js"))["chatStream"];
let createConversation: (typeof import("../src/conversations.js"))["createConversation"];
let fsRemoveConversation: (typeof import("../src/fs-store.js"))["fsRemoveConversation"];

beforeAll(async () => {
  ({ chatStream } = await import("../src/chat.js"));
  ({ createConversation } = await import("../src/conversations.js"));
  ({ fsRemoveConversation } = await import("../src/fs-store.js"));
});

afterAll(() => server.close());

test("免费模型超时只打 1 次即切付费兜底，不在原地重试烧共享日额度", async () => {
  calls.freetimeout = 0;
  calls.paidok = 0;
  const convId = "ft-timeout-1";
  await createConversation({ id: convId, title: "free-timeout", mcpServers: [] });
  let text = "";
  let servedModel = "";
  const started = Date.now();
  for await (const ev of chatStream(convId, "给我结论", { sessionId: `ft-${convId}` })) {
    if (ev.type === "text") text += ev.text;
    else if (ev.type === "model") servedModel = ev.id;
  }
  const elapsed = Date.now() - started;
  fsRemoveConversation(convId);

  expect(calls.freetimeout, "旧行为会烧 3 次（1 + MODEL_CALL_RETRIES=2）").toBe(1);
  expect(calls.paidok, "付费兜底接住并答完").toBeGreaterThanOrEqual(1);
  expect(servedModel, "最终服务模型是付费兜底").toBe("paidok");
  expect(text).toContain("付费兜底结论");
  expect(elapsed, "不叠加 3×400ms 超时").toBeLessThan(3000);
}, 30000);
