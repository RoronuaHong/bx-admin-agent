// Prompt caching 最佳实践对齐：
// - Anthropic 通道：system 稳定段 + 最后一个工具都打 cache_control: ephemeral，
//   使 system + 工具定义合成同一个可缓存前缀（跨轮命中，省掉每轮重复计费）。
// - OpenAI 兼容通道：默认不打标记（避免严格网关 400），MODEL_<ID>_PROMPT_CACHE=true 才显式开启。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callAgent } from "../src/models.js";
import { config, listModels, type ModelEntry } from "../src/config.js";

function makeModel(provider: ModelEntry["provider"], promptCache?: boolean): ModelEntry {
  return {
    id: "cacheprobe",
    label: "probe",
    provider,
    name: provider === "anthropic" ? "claude-3-7-sonnet-20250219" : "probe-model",
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    apiKeys: ["k"],
    vision: "none",
    timeoutMs: 1000,
    contextWindow: 128000,
    promptCache,
  };
}

const sse = (data: unknown) =>
  new Response(`data: ${JSON.stringify(data)}\ndata: [DONE]\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });

const anthropicSse = [
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}',
  "",
  'event: message_stop',
  'data: {"type":"message_stop"}',
  "",
].join("\n");

let captured: Record<string, unknown> | null = null;

beforeEach(() => {
  config.maxOutputTokens = 8192;
  captured = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const tools = [
  { name: "fs_read", description: "read", parameters: { type: "object", properties: {} } },
  { name: "fs_write", description: "write", parameters: { type: "object", properties: {} } },
];

describe("prompt caching 对齐最佳实践", () => {
  it("Anthropic：system 稳定段与最后一个工具打 cache_control，合成单一缓存前缀", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: { body?: string }) => {
        captured = init?.body ? JSON.parse(init.body) : null;
        return new Response(anthropicSse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }),
    );
    await callAgent(
      makeModel("anthropic"),
      [{ role: "user", content: "hi" }],
      [],
      undefined,
      undefined,
      { systemParts: { stable: "stable rules", dynamic: "now" }, tools },
    );
    const system = captured?.system as Array<Record<string, unknown>>;
    expect(system[0]).toMatchObject({ text: "stable rules", cache_control: { type: "ephemeral" } });
    expect(system[1]).toMatchObject({ text: "now" });
    expect(system[1]).not.toHaveProperty("cache_control");
    const sentTools = captured?.tools as Array<Record<string, unknown>>;
    expect(sentTools).toHaveLength(2);
    expect(sentTools[0]).not.toHaveProperty("cache_control");
    expect(sentTools[1]).toMatchObject({ name: "fs_write", cache_control: { type: "ephemeral" } });
  });

  it("OpenAI 兼容通道默认不打标记（保护严格网关）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: { body?: string }) => {
        captured = init?.body ? JSON.parse(init.body) : null;
        return sse({ choices: [{ delta: { content: "ok" } }] });
      }),
    );
    await callAgent(
      makeModel("openai", false),
      [{ role: "user", content: "hi" }],
      [],
      undefined,
      undefined,
      { systemParts: { stable: "stable rules", dynamic: "" }, tools },
    );
    const messages = captured?.messages as Array<Record<string, unknown>>;
    expect(messages[0]).toEqual({ role: "system", content: "stable rules" });
    const sentTools = captured?.tools as Array<Record<string, unknown>>;
    expect(sentTools.every((t) => !("cache_control" in t))).toBe(true);
  });

  it("OpenAI 兼容通道显式开启时：稳定段打 cache_control，最后一个工具打标", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: { body?: string }) => {
        captured = init?.body ? JSON.parse(init.body) : null;
        return sse({ choices: [{ delta: { content: "ok" } }] });
      }),
    );
    await callAgent(
      makeModel("openai", true),
      [{ role: "user", content: "hi" }],
      [],
      undefined,
      undefined,
      { systemParts: { stable: "stable rules", dynamic: "" }, tools },
    );
    const messages = captured?.messages as Array<Record<string, unknown>>;
    expect(messages[0].content).toEqual([
      { type: "text", text: "stable rules", cache_control: { type: "ephemeral" } },
    ]);
    const sentTools = captured?.tools as Array<Record<string, unknown>>;
    expect(sentTools[0]).not.toHaveProperty("cache_control");
    expect(sentTools[1]).toMatchObject({ cache_control: { type: "ephemeral" } });
  });

  it("动态段（每轮变化的时间戳）不进 cache_control 块，否则缓存前缀每轮被击穿", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: { body?: string }) => {
        captured = init?.body ? JSON.parse(init.body) : null;
        return sse({ choices: [{ delta: { content: "ok" } }] });
      }),
    );
    await callAgent(
      makeModel("openai", true),
      [{ role: "user", content: "hi" }],
      [],
      undefined,
      undefined,
      { systemParts: { stable: "stable rules", dynamic: "当前时间：Unix 毫秒 1798087200000" }, tools },
    );
    const messages = captured?.messages as Array<Record<string, unknown>>;
    const blocks = messages[0].content as Array<Record<string, unknown>>;
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ text: "stable rules", cache_control: { type: "ephemeral" } });
    expect(blocks[1]).toMatchObject({ text: "当前时间：Unix 毫秒 1798087200000" });
    expect(blocks[1]).not.toHaveProperty("cache_control");
  });

  it("MODEL_<ID>_PROMPT_CACHE 默认 false，只有显式开启才为 true", () => {
    const saved = new Map<string, string | undefined>();
    const keys = ["MODEL_PROVIDERS", "MODEL_CACHEPROBE_PROVIDER", "MODEL_CACHEPROBE_NAME", "MODEL_CACHEPROBE_PROMPT_CACHE"];
    for (const k of keys) saved.set(k, process.env[k]);
    try {
      process.env.MODEL_PROVIDERS = "cacheprobe";
      process.env.MODEL_CACHEPROBE_PROVIDER = "openai";
      process.env.MODEL_CACHEPROBE_NAME = "probe";
      delete process.env.MODEL_CACHEPROBE_PROMPT_CACHE;
      expect(listModels()[0].promptCache).toBe(false);
      process.env.MODEL_CACHEPROBE_PROMPT_CACHE = "true";
      expect(listModels()[0].promptCache).toBe(true);
      process.env.MODEL_CACHEPROBE_PROMPT_CACHE = "off";
      expect(listModels()[0].promptCache).toBe(false);
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
