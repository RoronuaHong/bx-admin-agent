// P1-9：工具执行期异常不得逃逸 runLoop，须转成「执行过但失败」的 tool_result 回灌。
// 两道锚点：① 纯函数 toolExecutionFailureText 对各类异常输入稳健；
// ② 源码契约：三处执行路径（代码桥 / 并发 executeOne / 串行分支）的 execBuiltin 与
//    callMcpTool / visitorSendRefusal 均在 try/catch 内，且 catch 不漏 executed 语义。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { toolExecutionFailureText } from "../src/chat.js";

const CHAT = readFileSync(fileURLToPath(new URL("../src/chat.ts", import.meta.url)), "utf8");

test("[A] toolExecutionFailureText 对 Error / 字符串 / undefined 均稳健且含工具名", () => {
  expect(toolExecutionFailureText("fs_read", new Error("boom"))).toBe("工具 fs_read 执行异常：boom");
  expect(toolExecutionFailureText("mcp__bi__run_native_query", "timeout")).toBe(
    "工具 mcp__bi__run_native_query 执行异常：timeout",
  );
  expect(toolExecutionFailureText("x", undefined)).toContain("未知异常");
  expect(toolExecutionFailureText("x", null)).toContain("未知异常");
});

test("[B] 三处 execBuiltin 与三处 callMcpTool 均被 try/catch 包裹", () => {
  const builtinCalls = (CHAT.match(/await execBuiltin\(/g) || []).length;
  const mcpCalls = (CHAT.match(/await callMcpTool\(/g) || []).length;
  const guardedBuiltin = (CHAT.match(/try \{\s*\w+ = await execBuiltin\(/g) || []).length;
  const guardedMcp = (CHAT.match(/try \{\s*\w+ = await callMcpTool\(/g) || []).length;
  expect(builtinCalls).toBeGreaterThanOrEqual(3);
  expect(guardedBuiltin, "每处 execBuiltin 都应在 try 内").toBe(builtinCalls);
  expect(mcpCalls).toBeGreaterThanOrEqual(3);
  expect(guardedMcp, "每处 callMcpTool 都应在 try 内").toBe(mcpCalls);
});

test("[C] catch 分支把异常转成失败结果，且执行类异常保持 executed:true", () => {
  // 定义 1 处 + 代码桥 3 处 + executeOne 3 处 + 串行分支 2 处调用。
  const uses = (CHAT.match(/toolExecutionFailureText\(/g) || []).length;
  expect(uses, "工具异常 catch 应覆盖 execBuiltin / callMcpTool / visitorSendRefusal").toBeGreaterThanOrEqual(8);
  expect(CHAT).toMatch(/catch \(err\) \{[\s\S]{0,200}?toolExecutionFailureText\(/);
  // executeOne 的异常 catch 显式给出 executed:true（保住 tool_result.executed 契约）。
  expect(CHAT).toMatch(/rawText: toolExecutionFailureText\(c\.name, err\)[\s\S]{0,80}?executed: true/);
});
