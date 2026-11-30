// 定时任务长期复用同一个会话时，context 会把 MongoDB 单文档写爆（16MB / code 10334）。
// 这里锁住「追加前按最旧端裁剪 + 摘要水位线同步前移」的护栏，避免修完又回归。
process.env.MONGO_URI = "mongodb://127.0.0.1:1";
process.env.CONTEXT_MAX_TURNS = "6";
process.env.CONTEXT_BYTE_SOFT_LIMIT = "2000";

import { expect, test } from "vitest";
import type { ChatTurn } from "../src/session.js";

const {
  appendContext,
  createConversation,
  getConversation,
  setConversationSummary,
  trimContextForAppend,
  CONTEXT_MAX_TURNS,
  CONTEXT_BYTE_SOFT_LIMIT,
} = await import("../src/conversations.js");

const turn = (text: string): ChatTurn => ({ role: "user", text });

test("[A] 轮数护栏：只保留最新轮，给本次新增留出预算", () => {
  const existing = Array.from({ length: 20 }, (_, i) => turn(`${i}`));
  const incoming = [turn("new-1"), turn("new-2")];
  const { next, droppedExisting, droppedIncoming } = trimContextForAppend(existing, incoming);
  expect(CONTEXT_MAX_TURNS).toBe(6);
  expect(next.map((t) => t.text)).toEqual(["16", "17", "18", "19", "new-1", "new-2"]);
  expect(droppedExisting).toBe(16);
  expect(droppedIncoming).toBe(0);
});

test("[B] 字节护栏：大文本按最旧端丢弃，保留下来的总字节不超预算", () => {
  const existing = Array.from({ length: 8 }, (_, i) => turn(`旧${i}` + "x".repeat(500)));
  const incoming = [turn("本轮新增" + "y".repeat(200))];
  const { next, droppedExisting, droppedIncoming } = trimContextForAppend(existing, incoming);
  expect(droppedExisting + droppedIncoming).toBeGreaterThan(0);
  const bytes = (t: ChatTurn) => Buffer.byteLength(JSON.stringify(t), "utf8");
  expect(next.reduce((n, t) => n + bytes(t), 0)).toBeLessThanOrEqual(CONTEXT_BYTE_SOFT_LIMIT);
});

test("[C] appendContext 裁剪后同步前移 summaryCovered，水位线仍指向未压缩的边界", async () => {
  const id = `conv_test_context_guard_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await createConversation({ id, title: "context guard" });
  await appendContext(id, Array.from({ length: 10 }, (_, i) => turn(`t${i}`)));
  expect((await getConversation(id))!.context).toHaveLength(6);

  await setConversationSummary(id, "既有摘要", 6);
  await appendContext(id, [turn("new-a"), turn("new-b")]);
  const doc = (await getConversation(id))!;
  expect(doc.context).toHaveLength(6);
  expect(doc.context!.slice(-2).map((t) => t.text)).toEqual(["new-a", "new-b"]);
  expect(doc.summaryCovered).toBe(4);
  expect(doc.contextSeq).toBe(12);
});
