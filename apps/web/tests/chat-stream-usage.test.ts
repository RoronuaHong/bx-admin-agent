import { describe, expect, test } from "vitest";
import type { ChatEvent } from "@bx/shared";
import { applyStreamEvent } from "../src/chat-stream";
import type { StreamReply, StreamRun } from "../src/chat-stream";

// usage 事件分支只用 queueScrollIfCurrent；其余 host 方法用空实现补齐接口。
const host = {
  thinkPhaseEnd: () => {},
  thinkPhaseStart: () => {},
  queueScrollIfCurrent: () => {},
  stickThinkingToBottom: () => {},
  scheduleConfirmExpiry: () => {},
  localizeError: (_t: unknown, fallback: string) => fallback,
  localizeStopMarker: () => "已停止生成",
  openReasoning: () => {},
  closeReasoning: () => {},
  rememberModel: () => {},
};

function makeRun(): StreamRun {
  return {
    convId: "c1",
    reply: { id: 1, text: "" } as StreamReply,
    state: { error: "" },
    chosenModel: "m",
    sawTerminal: false,
    lastSeq: 0,
  };
}

const usageEvent = (fields: Record<string, unknown>): ChatEvent =>
  ({ type: "usage", tokens: 100, budget: 200, window: 128000, turns: 3, dropped: 0,
      toolResultsCleared: 0, ...fields }) as unknown as ChatEvent;

describe("usage 事件可观测字段透传", () => {
  test("后端已发的执行统计字段全部进入 reply.usage，不再被丢弃", () => {
    const run = makeRun();
    applyStreamEvent(run, usageEvent({
      toolFailures: 2, synthesisRounds: 1, toolRepeatMax: 3, rounds: 7, toolCalls: 9,
      modelRetries: 1, modelFallbacks: 1, toolFusions: 2, pseudoCallRetries: 1,
      groundingRetries: 4, groundingVerifications: 2, ungrounded: true,
      classifierCalls: 5, classifierFailures: 1, costTokens: 321,
      toolResultsOffloaded: 6, summarized: true,
    }), host);

    expect(run.reply.usage).toMatchObject({
      tokens: 100, budget: 200, window: 128000, turns: 3, dropped: 0,
      toolResultsCleared: 0, toolResultsOffloaded: 6, summarized: true,
      toolFailures: 2, synthesisRounds: 1, toolRepeatMax: 3, rounds: 7, toolCalls: 9,
      modelRetries: 1, modelFallbacks: 1, toolFusions: 2, pseudoCallRetries: 1,
      groundingRetries: 4, groundingVerifications: 2, ungrounded: true,
      classifierCalls: 5, classifierFailures: 1, costTokens: 321,
    });
  });

  test("后端未发的字段保持 undefined，不臆造零值", () => {
    const run = makeRun();
    applyStreamEvent(run, usageEvent({}), host);
    expect(run.reply.usage!.toolFailures).toBeUndefined();
    expect(run.reply.usage!.rounds).toBeUndefined();
    expect(run.reply.usage!.ungrounded).toBeUndefined();
    expect(run.reply.usage!.tokens).toBe(100);
  });

  test("usage 事件仍更新游标 lastSeq", () => {
    const run = makeRun();
    applyStreamEvent(run, { type: "usage", seq: 12, tokens: 1, budget: 2, window: 3,
      turns: 0, dropped: 0, toolResultsCleared: 0 } as unknown as ChatEvent, host);
    expect(run.lastSeq).toBe(12);
  });
});

describe("工具步骤本地计时", () => {
  test("tool_call 给步骤打上 startedAt，供 running 步骤显示已用时", () => {
    const run = makeRun();
    const before = Date.now();
    applyStreamEvent(run, {
      type: "tool_call", id: "tc1", name: "count_list_by_time", status: "running",
    } as unknown as ChatEvent, host);
    const after = Date.now();
    const step = run.reply.steps![0]!;
    expect(step.status).toBe("running");
    expect(step.startedAt).toBeGreaterThanOrEqual(before);
    expect(step.startedAt).toBeLessThanOrEqual(after);
  });
});
