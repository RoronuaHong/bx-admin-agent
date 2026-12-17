// 工具/子代理状态映射契约：未执行 ≠ 失败，取消 ≠ 成功。
// 采用源码断言（与 bubble-context-contract.test.ts 同口径）：映射函数在 composable 内未导出，
// 但一旦把 refused 改回 error、或把取消点改回绿点，这里必须变红。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const stream = read("../src/chat-stream.ts");
const core = read("../src/composables/chat/useChatPageCore.ts");
const bubble = read("../src/components/ChatBubble.vue");
const bubbleCss = read("../src/components/bubble.css");
const pageCss = read("../src/pages/chat-page.css");
const styles = read("../src/styles.css");

describe("tool_result.executed → 前端状态映射", () => {
  it("executed===false 映射为 refused，缺省仍按 error（向后兼容）", () => {
    expect(stream).toContain('step.status = event.ok ? "ok" : event.executed === false ? "refused" : "error";');
  });

  it("refused 用 warn 类与「未执行」文案，不回落成失败红", () => {
    expect(core).toContain('if (status === "refused") return "warn";');
    expect(core).toContain('if (status === "refused") return tx("未执行"');
    expect(bubbleCss).toContain(".step.warn .step-status");
    expect(bubbleCss).toContain(".mcp-dot.warn");
    expect(styles).toContain("--warn:");
    expect(styles).toContain("--warn-soft:");
  });

  it("子代理错误用 err、取消用 muted、完成才用 ok", () => {
    expect(core).toContain('if (status === "error" || status === "interrupted") return "err";');
    expect(core).toContain('if (status === "cancelled") return "muted";');
    expect(bubbleCss).toContain(".mcp-dot.err");
    expect(bubbleCss).toContain(".mcp-dot.muted");
    expect(pageCss).toContain(".mcp-dot.muted");
  });

  it("状态点装饰化 + 减少动态效果时不闪烁", () => {
    expect(bubble.match(/class="mcp-dot"[^>]*aria-hidden="true"/g)?.length, "两处状态点都应 aria-hidden").toBe(2);
    expect(bubbleCss).toMatch(/prefers-reduced-motion[\s\S]*?\.mcp-dot\.running[\s\S]*?animation:\s*none/);
    expect(pageCss).toMatch(/prefers-reduced-motion[\s\S]*?\.mcp-dot\.running[\s\S]*?animation:\s*none/);
  });
});
