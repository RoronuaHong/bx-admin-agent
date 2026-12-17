// S-1 端到端回归：同一批工具调用里的 read_skill 不能给 BI 放行，
// 但工具结果回灌后循环会主动要求下一次助手工具轮重试，模型无需等用户重新发问。
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "bx-s1-"));
process.env.AGENT_DATA_DIR = dataDir; // 无 skills-state.json = 没有全局禁用项
process.env.MONGO_URI = "mongodb://127.0.0.1:1";
process.env.MODEL_PROVIDERS = "mock";
process.env.MODEL_MOCK_PROVIDER = "openai";
process.env.MODEL_MOCK_NAME = "mock";
process.env.MODEL_MOCK_API_KEY = "x";
process.env.MODEL_MOCK_CONTEXT_WINDOW = "128000";

vi.mock("../src/mcp/hub.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/mcp/hub.js")>();
  return {
    ...actual,
    collectToolsDetailed: vi.fn(async () => ({
      tools: [
        {
          serverId: "bi",
          name: "mcp__bi__query",
          tool: "query",
          description: "查询自有业务数据",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, title: "查询" },
        },
      ],
      ready: [{ id: "bi", label: "BI", tools: 1 }],
      unavailable: [],
    })),
    callMcpTool: vi.fn(async () => ({ isError: false, text: "最近7天订单 280279 笔。" })),
  };
});

const BI_TOOL = "mcp__bi__query";
const BI_RESULT = "最近7天订单 280279 笔。";
const RETRY_HINT = "现在直接再调用那个自有业务工具取数";

let step = 0;
let sawRetryHint = false;
let sawSkillIndex = false;
let sawReadSkillTool = false;
let sawFullSkillInjected = false;

function sse(lines: string[]): string {
  return lines.concat("data: [DONE]").join("\n\n") + "\n\n";
}
function toolCall(id: string, name: string, args: unknown): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] })}`;
}
function toolCallBatch(calls: Array<{ id: string; name: string; args?: unknown }>): string {
  return `data: ${JSON.stringify({
    choices: [
      {
        delta: {
          tool_calls: calls.map((c, i) => ({
            index: i,
            id: c.id,
            function: { name: c.name, ...(c.args !== undefined ? { arguments: JSON.stringify(c.args) } : {}) },
          })),
        },
      },
    ],
  })}`;
}
function text(t: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}`;
}

const server = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404);
    res.end();
    return;
  }
  let buf = "";
  for await (const chunk of req) buf += chunk;
  const body = JSON.parse(buf) as {
    tools?: Array<{ function?: { name?: string } }>;
    messages?: unknown[];
  };
  res.writeHead(200, { "Content-Type": "text/event-stream" });

  // 事后核验等无工具调用：按“没有 unsupported 断言”直接放行。
  if (!body.tools?.length) {
    res.end(sse([text('{"unsupported":[]}')]));
    return;
  }
  const serialized = JSON.stringify(body.messages || []);
  if (serialized.includes(RETRY_HINT)) sawRetryHint = true;
  if (body.tools?.some((tool) => tool.function?.name === "read_skill")) sawReadSkillTool = true;
  if (step === 0) {
    // 首轮只该有「技能索引一行 + read_skill 工具」，不该把技能正文整篇塞进系统提示。
    sawSkillIndex = serialized.includes("- business-data-query");
    sawFullSkillInjected = serialized.includes("BI 技能闸");
  }

  const n = step++;
  if (n === 0) {
    // 同一批读完技能就调 BI：技能正文还没回灌，BI 必须被技能闸拦住。
    res.end(
      sse([
        text("先按技能流程取数。"),
        toolCallBatch([
          { id: "c_skill", name: "read_skill", args: { name: "business-data-query" } },
          { id: "c_bi_1", name: BI_TOOL, args: {} },
        ]),
      ]),
    );
    return;
  }
  if (n === 1) {
    // 下一次助手工具轮才重试；此时技能正文已可见。
    res.end(sse([toolCall("c_bi_2", BI_TOOL, {})]));
    return;
  }
  res.end(sse([text(BI_RESULT)]));
});

let chatStream: (typeof import("../src/chat.js"))["chatStream"];
let createConversation: (typeof import("../src/conversations.js"))["createConversation"];
let fsRemoveConversation: (typeof import("../src/fs-store.js"))["fsRemoveConversation"];
let callMcpTool: (typeof import("../src/mcp/hub.js"))["callMcpTool"];

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.MODEL_MOCK_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  ({ chatStream } = await import("../src/chat.js"));
  ({ createConversation } = await import("../src/conversations.js"));
  ({ fsRemoveConversation } = await import("../src/fs-store.js"));
  ({ callMcpTool } = await import("../src/mcp/hub.js"));
});

afterAll(() => {
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test("S-1：同批 read_skill 不授权 BI；下一次工具轮重试成功", async () => {
  const id = "verify-bi-skill-gate";
  const conv = await createConversation({ id, title: "verify", mcpServers: ["bi"] });
  (conv as { model: string }).model = "mock";

  const results: Array<{ name: string; ok: boolean; executed: boolean; text: string }> = [];
  let finalText = "";
  for await (const ev of chatStream(id, "最近7天订单量是多少？", { sessionId: "s1-session" }, undefined)) {
    if (ev.type === "tool_result") {
      const e = ev as { name: string; ok: boolean; executed: boolean; text?: string };
      results.push({ name: e.name, ok: e.ok, executed: e.executed, text: String(e.text || "") });
    } else if (ev.type === "text") {
      finalText += String((ev as { text?: string }).text || "");
    }
  }
  fsRemoveConversation(id);

  const skillRead = results.find((r) => r.name === "read_skill");
  const biCalls = results.filter((r) => r.name === BI_TOOL);
  expect(sawSkillIndex, "系统提示应注入 business-data-query 技能索引行").toBe(true);
  expect(sawReadSkillTool, "read_skill 工具应对模型可见，才能按需加载正文").toBe(true);
  expect(sawFullSkillInjected, "首轮不应直接注入技能全文，否则 read_skill 触发链路测不到").toBe(false);
  expect(skillRead?.ok, "read_skill 应成功读到技能正文").toBe(true);
  expect(biCalls, "应先拦后放，共两次 BI 工具结果").toHaveLength(2);
  expect(biCalls[0].ok, "同批 BI 调用不得执行").toBe(false);
  expect(biCalls[0].executed).toBe(false);
  expect(biCalls[0].text, "拒绝文案必须说明是工具门禁，不是查询失败").toContain("工具门禁拦截");
  expect(sawRetryHint, "工具结果回灌后应主动要求下一次工具轮重试").toBe(true);
  expect(biCalls[1].ok, "下一次工具轮重试应成功").toBe(true);
  expect(biCalls[1].text).toContain("280279");
  expect(vi.mocked(callMcpTool), "只有重试真正触达 MCP，第一次拦截不调用").toHaveBeenCalledTimes(1);
  expect(finalText).toContain("280279");
}, 25000);
