// P1-10：服务端兜底重建步骤时必须保留 executed 语义。
// 未执行 ≠ 失败；完全没收到结果 ≠ 成功。
import { expect, test } from "vitest";

process.env.MONGO_URI = "mongodb://127.0.0.1:1";
const { rebuildStepsFromEvents } = await import("../src/app.js");

test("[S1] 重建步骤：refused / interrupted / error / ok 四态不混淆，旧事件缺 executed 仍按 ok", () => {
  const steps = rebuildStepsFromEvents([
    { type: "tool_call", id: "a", name: "read_ok" },
    { type: "tool_result", id: "a", ok: true, executed: true, text: "ok" },
    { type: "tool_call", id: "b", name: "gate_refused" },
    { type: "tool_result", id: "b", ok: false, executed: false, text: "工具门禁拦截" },
    { type: "tool_call", id: "c", name: "scope_refused" },
    { type: "tool_result", id: "c", ok: true, executed: false, text: "未执行" },
    { type: "tool_call", id: "d", name: "no_result" },
    { type: "tool_call", id: "e", name: "legacy_ok" },
    { type: "tool_result", id: "e", ok: true, text: "legacy" },
    { type: "tool_call", id: "f", name: "failed" },
    { type: "tool_result", id: "f", ok: false, executed: true, text: "5xx" },
  ]);

  const byName = Object.fromEntries(steps.map((step) => [step.name, step.status]));
  expect(byName).toEqual({
    read_ok: "ok",
    gate_refused: "refused",
    scope_refused: "refused",
    no_result: "interrupted",
    legacy_ok: "ok",
    failed: "error",
  });
  // 未执行步骤的拒绝文案仍要留痕（用户能看到为什么没跑），不能被当成成功结果。
  expect(steps.find((step) => step.name === "gate_refused")?.result).toContain("工具门禁拦截");
});
