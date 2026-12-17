import { afterEach, describe, expect, test, vi } from "vitest";
import { wakeChatSchedule } from "../src/api";

afterEach(() => vi.unstubAllGlobals());

function stubFetch() {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetched = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ schedule: { id: "s1", wakeReason: "外部事件" } }) } as Response;
  });
  vi.stubGlobal("fetch", fetched);
  return calls;
}

describe("事件唤醒 API", () => {
  test("调用专用 /wake 端点（不是 /run）并带上 reason", async () => {
    const calls = stubFetch();
    await wakeChatSchedule("s1", "库存告警");

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/agent/chat/schedules/s1/wake");
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ reason: "库存告警" });
  });

  test("reason 为空时发空 body，由服务端填缺省「外部事件」", async () => {
    const calls = stubFetch();
    await wakeChatSchedule("s1");

    expect(calls[0].url).toBe("/agent/chat/schedules/s1/wake");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({});
  });

  test("id 中的特殊字符被编码，返回 schedule 原样透传", async () => {
    const calls = stubFetch();
    const result = await wakeChatSchedule("s/1?x=2", "r");
    expect(calls[0].url).toBe("/agent/chat/schedules/s%2F1%3Fx%3D2/wake");
    expect(result).toEqual({ id: "s1", wakeReason: "外部事件" });
  });
});
