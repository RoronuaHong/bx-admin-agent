// 定时运行最小权限工具白名单（OWASP LLM08 / Anthropic 工具最小化）：
// 只注入定时任务真正需要的内置工具，削掉每轮重复的 ~9k → ~4k tool schema tokens。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { builtinToolSpecs } from "../src/builtins.js";
import { SCHEDULE_ALLOWED_BUILTINS, SCHEDULE_DENIED_BUILTINS } from "../src/schedule-alert.js";

const appSource = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const chatSource = readFileSync(new URL("../src/chat.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");

const allNames = new Set(builtinToolSpecs().map((s) => s.name));

describe("定时运行最小权限内置工具白名单", () => {
  it("白名单全部是真实内置工具，且与拒绝清单互斥", () => {
    for (const name of SCHEDULE_ALLOWED_BUILTINS) {
      expect(allNames.has(name), `未知内置工具：${name}`).toBe(true);
      expect(SCHEDULE_DENIED_BUILTINS, `白名单与拒绝清单冲突：${name}`).not.toContain(name);
    }
  });

  it("覆盖报告指引点名的内置工具，且明显少于全量（省 token）", () => {
    expect(SCHEDULE_ALLOWED_BUILTINS).toContain("count_list_by_time");
    expect(SCHEDULE_ALLOWED_BUILTINS).toContain("render_chart");
    expect(appSource).toContain("若本期用 count_list_by_time 取了完整小时计数");
    expect(appSource).toContain("图仍要用 render_chart 工具出");
    expect(SCHEDULE_ALLOWED_BUILTINS.length).toBeLessThan(allNames.size * 0.5);
  });

  it("app.ts 定时运行按 deniedTools 过滤后以 toolAllowlist 传入 consumeTask", () => {
    expect(appSource).toContain("SCHEDULE_ALLOWED_BUILTINS");
    expect(appSource).toContain("const allowedBuiltins = SCHEDULE_ALLOWED_BUILTINS.filter((name) => !deniedSet.has(name))");
    expect(appSource).toContain("toolAllowlist: allowedBuiltins,");
  });

  it("正向白名单 + ToolSearch 组合仍放行 search_tools（否则看不到未预载的 MCP 工具）", () => {
    expect(chatSource).toContain("toolSearch && spec.name === TOOL_SEARCH_NAME ? true");
  });
});
