// tool_result.executed 契约回归。
// 后端每一条 `yield { type: "tool_result" }` 都必须显式给出 executed：
//   - 闸门/授权/澄清/取消/拒绝 = false（未执行，UI 显示黄色）
//   - 真正调用过工具（无论成败）= true（UI 显示成功/失败）
// 这里用源码契约测试锁住 13+ 分支，避免某处漏字段后前端静默回退成红色「失败」。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const CHAT = readFileSync(fileURLToPath(new URL("../src/chat.ts", import.meta.url)), "utf8");

/** 按花括号配平抽出每个 `yield { ... }`，再筛出 tool_result 分支。 */
function yieldBranches(source: string): string[] {
  const branches: string[] = [];
  let buffer: string[] = [];
  let depth = 0;
  let inYield = false;
  for (const line of source.split(/\r?\n/)) {
    if (!inYield && /\byield\s*\{/.test(line)) {
      inYield = true;
      buffer = [];
      depth = 0;
    }
    if (!inYield) continue;
    buffer.push(line);
    for (const ch of line) {
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
    }
    if (depth <= 0) {
      branches.push(buffer.join("\n"));
      inYield = false;
    }
  }
  return branches;
}

const toolResultBranches = yieldBranches(CHAT).filter((b) => /type:\s*["']tool_result["']/.test(b));

test("[E1] 所有 tool_result 分支都显式声明 executed，覆盖 13+ 处", () => {
  expect(toolResultBranches.length, "tool_result yield 分支数").toBeGreaterThanOrEqual(13);
  // 允许 `executed,`（ES 简写）或 `executed: <expr>`，两者都是显式声明；缺的是完全没写。
  const missing = toolResultBranches.filter((b) => !/\bexecuted\s*(?:,|:)/.test(b));
  expect(missing, "这些分支没有 executed 字段，前端会把「未执行」误判为失败").toEqual([]);
});

test("[E2] 未执行类分支必须 executed:false（闸门/授权/暂缓/拒绝/不在允许清单）", () => {
  const refusalMarkers = [
    "builtinRefusal",
    "repeatStopNotice",
    "mcpScopeRefusal",
    "ownBusinessToolRefusal",
    "admitDirectListCall",
    "visitorSendRefusal",
    "subagentMayExecute",
    "isHardDenied",
    "clarifyRequestedThisRound",
    "ctx.unattended",
    "answer.confirmed",
    "ctx.allowBuiltins",
  ];
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const marker of refusalMarkers) {
    // 拒绝路径有的直接 return，有的 yield；两者都必须在同一分支里带 executed:false。
    expect(CHAT, `找不到包含 ${marker} 的拒绝分支`).toMatch(new RegExp(escape(marker)));
    const nearby = CHAT.match(new RegExp(`${escape(marker)}[\\s\\S]{0,900}?\\bexecuted:\\s*false\\b`));
    expect(nearby, `${marker} 分支必须 executed:false`).toBeTruthy();
  }
});

test("[E3] 真正执行过的分支必须 executed:true 或透传 out.executed", () => {
  const executedBranches = toolResultBranches.filter((b) =>
    /builtin\.ok|result\.isError|out\.executed|callMcpTool|search_tools/.test(b),
  );
  expect(executedBranches.length).toBeGreaterThan(0);
  for (const branch of executedBranches) {
    expect(branch, "执行过的分支不得写死 executed:false").not.toMatch(/\bexecuted:\s*false\b/);
    expect(branch).toMatch(/\bexecuted:\s*(true|out\.executed)\b/);
  }
});

test("[E4] 自有业务工具「查过」只看真实执行，不看点名", () => {
  expect(CHAT, "usedOwnBusiness 已废弃，不得重新声明").not.toMatch(/\blet usedOwnBusiness\b/);
  expect(CHAT, "不得再按点名把 BI 记成查过").not.toMatch(/\busedOwnBusiness = true\b/);
  // 前缀统一由 risk.ts 的 MCP_PREFIX 派生（P1-5），不得再硬编码 mcp__bi__。
  expect(CHAT, "BI_MCP_PREFIX 必须由 MCP_PREFIX 派生").toMatch(/const BI_MCP_PREFIX = `\$\{MCP_PREFIX\}bi__`;/);
  expect(CHAT, "不得再硬编码 mcp__bi__").not.toMatch(/mcp__bi__/);
  // 串行 + 并行两条 MCP 路径都要在真正调用后置位（上游失败也算执行过；P1-9 的异常 catch 同样置位）。
  expect(CHAT, "并行 MCP 路径调用后置位").toMatch(
    /await callMcpTool\(c\.name[\s\S]{0,600}?c\.name\.startsWith\(BI_MCP_PREFIX\)\) ownBusinessExecuted = true/,
  );
  expect(CHAT, "串行 MCP 路径调用后置位").toMatch(
    /await callMcpTool\(call\.name[\s\S]{0,600}?call\.name\.startsWith\(BI_MCP_PREFIX\)\) ownBusinessExecuted = true/,
  );
  expect((CHAT.match(/ownBusinessExecuted &&/g) || []).length).toBeGreaterThanOrEqual(3);
});
