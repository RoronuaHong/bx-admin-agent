import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchConversationIfChanged, fetchConversationsIfChanged } from "../src/api";

describe("轮询条件请求（ETag / 304）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("首次 200 缓存 ETag，未变更 304 返回 null，变更后带上新 ETag 再拉正文", async () => {
    const etag = '"list-v1"';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ conversations: [{ id: "c1", title: "t", messages: [], messageCount: 3 }] }), {
          status: 200,
          headers: { ETag: etag },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: etag } }));
    vi.stubGlobal("fetch", fetchMock);

    const first = await fetchConversationsIfChanged(false, "generic");
    expect(first?.[0]?.messageCount).toBe(3);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).not.toHaveProperty("If-None-Match");

    const unchanged = await fetchConversationsIfChanged(false, "generic");
    expect(unchanged).toBeNull();
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ "If-None-Match": etag });
  });

  it("详情接口 304 不重建气泡，200 时返回完整对话", async () => {
    const etag = '"detail-v1"';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ conversation: { id: "c1", title: "t", messages: [{ role: "user", text: "hi" }] } }), {
          status: 200,
          headers: { ETag: etag },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: etag } }));
    vi.stubGlobal("fetch", fetchMock);

    expect((await fetchConversationIfChanged("c1"))?.messages[0]?.text).toBe("hi");
    expect(await fetchConversationIfChanged("c1")).toBeNull();
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ "If-None-Match": etag });
  });
});
