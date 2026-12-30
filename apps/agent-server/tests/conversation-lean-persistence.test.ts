// 对话快照瘦身与轮询条件请求回归：
// ① 无界数组上限 + 旧消息归档（MongoDB「避免无界数组」，防 16MB 文档上限）；
// ② 列表投影不带 messages 本体，只带 messageCount；
// ③ ETag / If-None-Match → 304，避免 5s 轮询反复回传 MB 级快照。
import { describe, expect, it } from "vitest";
import {
  capStoredMessages,
  CHAT_MESSAGE_CAP,
  clearConversation,
  createConversation,
  deleteConversation,
  getConversation,
  getConversationMeta,
  listConversations,
  upsertMessages,
} from "../src/conversations.js";
import { createApp } from "../src/app.js";
import { getMongoClient, MONGO_DB_NAME } from "../src/db.js";

const uniq = (tag: string) => `conv_lean_${tag}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

describe("对话快照瘦身与条件请求", () => {
  it("capStoredMessages 保留尾部并交出归档头部", () => {
    const all = Array.from({ length: CHAT_MESSAGE_CAP + 5 }, (_, i) => ({
      role: "user" as const,
      text: `m${i}`,
      at: i,
    }));
    const { kept, archived } = capStoredMessages(all);
    expect(kept).toHaveLength(CHAT_MESSAGE_CAP);
    expect(archived).toHaveLength(5);
    expect(kept[0]?.text).toBe("m5");
    expect(archived[4]?.text).toBe("m4");
    expect(capStoredMessages(all.slice(0, 10)).archived).toHaveLength(0);
  });

  it("listConversations 只带元信息与 messageCount，不传输 messages 本体", async () => {
    const id = uniq("projection");
    await createConversation({ id, title: "lean" });
    await upsertMessages({ id, messages: [{ role: "user", text: "u1" }, { role: "assistant", text: "a1" }] });
    const meta = await getConversationMeta(id);
    expect(meta?.messageCount).toBe(2);
    expect("messages" in (meta || {})).toBe(false);
    const list = await listConversations();
    const found = list.find((d) => d.id === id);
    expect(found?.messages).toEqual([]);
    expect(found?.messageCount).toBe(2);
    await deleteConversation(id);
  });

  it("超上限落库时主文档被收紧，旧气泡进入归档集合", async () => {
    const id = uniq("cap");
    await createConversation({ id, title: "cap" });
    const total = CHAT_MESSAGE_CAP + 7;
    const all = Array.from({ length: total }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      text: `msg-${i}`,
      at: i + 1,
    }));
    await upsertMessages({ id, messages: all });
    const meta = await getConversationMeta(id);
    expect(meta?.messageCount).toBe(CHAT_MESSAGE_CAP);
    const client = await getMongoClient();
    const doc = await client.db(MONGO_DB_NAME).collection("chat_conversations").findOne({ id });
    expect((doc?.messages as unknown[]) || []).toHaveLength(CHAT_MESSAGE_CAP);
    expect((doc?.messages as Array<{ text: string }>)[0]?.text).toBe("msg-7");
    const archived = await client.db(MONGO_DB_NAME).collection("chat_message_archive").find({ conversationId: id }).toArray();
    expect(archived.reduce((n, d) => n + ((d.messages as unknown[]) || []).length, 0)).toBe(7);
    await deleteConversation(id);
    await client.db(MONGO_DB_NAME).collection("chat_message_archive").deleteMany({ conversationId: id });
  });

  it("GET /chat/conversations/:id 不回传模型上下文，且 gzip 压缩后弱 ETag 仍命中 304", async () => {
    const app = createApp();
    const id = uniq("lean_detail");
    const owner = `lean_detail_${Math.random().toString(36).slice(2, 10)}`;
    const cookie = `bx_agent_oid=${owner}`;
    await createConversation({ id, title: "lean detail", ownerKey: owner });
    await upsertMessages({ id, messages: [{ role: "user", text: "u1" }] });
    try {
      const first = await app.request(`/chat/conversations/${id}`, {
        headers: { Cookie: cookie, "Accept-Encoding": "gzip" },
      });
      expect(first.status).toBe(200);
      expect(first.headers.get("Content-Encoding")).toBe("gzip");
      expect(first.headers.get("Vary")).toContain("Accept-Encoding");
      const weakEtag = first.headers.get("ETag");
      expect(weakEtag?.startsWith("W/")).toBe(true);
      const raw = await new Response(first.body).arrayBuffer();
      const inflated = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
      const body = JSON.parse(inflated) as { conversation: Record<string, unknown> };
      expect(Array.isArray(body.conversation.messages)).toBe(true);
      expect("context" in body.conversation).toBe(false);
      expect("summary" in body.conversation).toBe(false);

      const unchanged = await app.request(`/chat/conversations/${id}`, {
        headers: { Cookie: cookie, "Accept-Encoding": "gzip", "If-None-Match": weakEtag! },
      });
      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe("");
    } finally {
      await deleteConversation(id);
    }
  });

  it("GET /chat/conversations 与 /:id 命中 ETag 时返回 304 且无正文", async () => {
    const app = createApp();
    const id = uniq("etag");
    // 测试并行跑在同一 Mongo 库上：用独立 owner + agentId 隔离列表，
    // 避免其它用例新建/删除对话把本用例的列表 ETag 顶掉。
    const owner = `lean_etag_${Math.random().toString(36).slice(2, 10)}`;
    const agentId = `lean_etag_${Math.random().toString(36).slice(2, 10)}`;
    const cookie = `bx_agent_oid=${owner}`;
    await createConversation({ id, title: "etag", ownerKey: owner, agentId });
    await upsertMessages({ id, messages: [{ role: "user", text: "u1" }] });
    try {
      const listPath = `/chat/conversations?agentId=${agentId}`;
      const first = await app.request(listPath, { headers: { Cookie: cookie } });
      const listEtag = first.headers.get("ETag");
      expect(first.status).toBe(200);
      expect(listEtag).toBeTruthy();
      expect(first.headers.get("Cache-Control")).toBe("private, no-cache");
      const unchanged = await app.request(listPath, {
        headers: { Cookie: cookie, "If-None-Match": listEtag! },
      });
      expect(unchanged.status).toBe(304);
      expect(unchanged.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(await unchanged.text()).toBe("");

      const detail = await app.request(`/chat/conversations/${id}`, { headers: { Cookie: cookie } });
      const detailEtag = detail.headers.get("ETag");
      expect(detail.status).toBe(200);
      expect(detail.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(detailEtag).toBeTruthy();
      const detailUnchanged = await app.request(`/chat/conversations/${id}`, {
        headers: { Cookie: cookie, "If-None-Match": detailEtag! },
      });
      expect(detailUnchanged.status).toBe(304);
      expect(await detailUnchanged.text()).toBe("");

      // 有新消息时 ETag 必须变化，不能把新消息当成 304。
      await upsertMessages({ id, messages: [{ role: "assistant", text: "a1" }], base: 1 });
      const changed = await app.request(`/chat/conversations/${id}`, {
        headers: { Cookie: cookie, "If-None-Match": detailEtag! },
      });
      expect(changed.status).toBe(200);
      expect(changed.headers.get("ETag")).not.toBe(detailEtag);
    } finally {
      await deleteConversation(id);
    }
  });

  it("导出包含归档旧气泡，删除对话时清理归档块", async () => {
    const app = createApp();
    const id = uniq("export_archive");
    const owner = `lean_export_${Math.random().toString(36).slice(2, 10)}`;
    const cookie = `bx_agent_oid=${owner}`;
    await createConversation({ id, title: "export", ownerKey: owner });
    const total = CHAT_MESSAGE_CAP + 3;
    const all = Array.from({ length: total }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      text: `msg-${i}`,
      at: i + 1,
    }));
    await upsertMessages({ id, messages: all });
    try {
      const res = await app.request(`/chat/conversations/${id}/export.json`, { headers: { Cookie: cookie } });
      expect(res.status).toBe(200);
      const exported = (await res.json()) as { messages: Array<{ text: string }> };
      expect(exported.messages).toHaveLength(total);
      expect(exported.messages[0]?.text).toBe("msg-0");
      expect(exported.messages[total - 1]?.text).toBe(`msg-${total - 1}`);
    } finally {
      await deleteConversation(id);
    }
    const client = await getMongoClient();
    const leftover = await client.db(MONGO_DB_NAME).collection("chat_message_archive").countDocuments({ conversationId: id });
    expect(leftover).toBe(0);
  });

  it("messageCount 计算字段在新建/增量/清空后始终与 messages 一致", async () => {
    const id = uniq("computed");
    const client = await getMongoClient();
    const check = async (expected: number) => {
      expect((await getConversation(id))?.messages).toHaveLength(expected);
      expect((await getConversationMeta(id))?.messageCount).toBe(expected);
      expect((await listConversations()).find((d) => d.id === id)?.messageCount).toBe(expected);
      const raw = await client.db(MONGO_DB_NAME).collection("chat_conversations").findOne({ id });
      expect(raw?.messageCount).toBe(expected);
    };
    await createConversation({ id, title: "computed" });
    try {
      await check(0);
      await upsertMessages({ id, messages: [{ role: "user", text: "u1" }] });
      await check(1);
      await upsertMessages({ id, messages: [{ role: "assistant", text: "a1" }], base: 1 });
      await check(2);
      await clearConversation(id);
      await check(0);
    } finally {
      await deleteConversation(id);
    }
  });
});
