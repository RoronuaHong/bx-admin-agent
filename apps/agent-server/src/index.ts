import "./load-env.js";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { assertBuiltinRiskCoverage } from "./builtins.js";
import { config, defaultModel, listModels } from "./config.js";
import { listEnabledMcpServers, pruneOversizedConversations, pruneUnknownMcpServers } from "./conversations.js";
import { loadServers } from "./mcp/config.js";
import { connect, disconnectAll, startIdleSweeper } from "./mcp/hub.js";
import {
  interruptOwnRunningTasks,
  recoverStaleTasks,
  startTaskRetentionSweeper,
  startTaskWatchdog,
} from "./chat-tasks.js";
import { startTraceRetentionSweeper } from "./trace.js";
import { initTaskStore } from "./task-store.js";
import { initModelCooldown } from "./model-cooldown.js";
import { restoreModelCooldowns } from "./chat.js";
import { jevTimeoutInfo } from "./jev.js";

// 启动断言：内置工具漏登记风险级别直接拒绝启动（否则会在运行时静默按「未知」兜底）。
assertBuiltinRiskCoverage();
if ((process.env.SUBAGENT_ALLOW_WRITE || "off").toLowerCase() === "on") {
  console.warn(
    "[安全] SUBAGENT_ALLOW_WRITE=on 已被忽略：子代理确认事件转发尚未实现，放开会让「需要用户确认」的操作静默挂起到超时。" +
      "子代理的可执行范围由作用域决定（工作区内的写可执行；外部写/破坏性操作在闸门处直接拒绝）。",
  );
}

const app = createApp();

// 安全启动闸门：公开监听 + 没有管理令牌 = 把「改 MCP 配置 → spawn 任意命令」向局域网放行，
// 等于未鉴权远程代码执行。宁可拒绝启动，也不让这种配置悄悄跑起来（fail-closed）。
const adminToken = (process.env.AGENT_ADMIN_TOKEN || "").trim();
if ((config.host === "0.0.0.0" || config.host === "::") && !adminToken) {
  console.error(
    "[安全] 拒绝启动：HOST=0.0.0.0 会监听全部网卡，但 AGENT_ADMIN_TOKEN 未配置。" +
      "MCP 服务器管理与通知通道端点无鉴权，局域网内任意主机都能改写 MCP 配置（含 stdio 命令）。" +
      "若要公开部署，请先设置 AGENT_ADMIN_TOKEN（并在请求里带 x-admin-token 头）。",
  );
  process.exit(1);
}

// 进程退出前：先把自己还在跑的任务标成 interrupted（状态写实，晚到的重连据此如实收口），
// 再断开全部 MCP 连接（stdio 子进程随之回收）。pm2 的 kill_timeout 很短，故两件事都只做最少的必要动作。
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void interruptOwnRunningTasks(signal)
      .catch(() => 0)
      .then(() => disconnectAll())
      .finally(() => process.exit(0));
  });
}
serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () => {
  const models = listModels();
  const summary = models.length ? models.map((m) => `${m.id}:${m.provider}/${m.name}`).join(", ") : "(none)";
  console.log(`agent-server http://${config.host}:${config.port} models=[${summary}]`);
  if (config.host === "0.0.0.0" || config.host === "::") {
    console.warn(
      "[安全] 正在监听全部网卡：MCP 服务器管理与通知通道端点无鉴权，局域网内可任意改写 MCP 配置（含 stdio 命令）。确认需要再这样部署。",
    );
  }
  if (!defaultModel()) {
    console.warn("[警告] 未配置任何模型（MODEL_PROVIDERS），聊天将提示未配置。");
  }
  // 周期回收空闲 MCP 连接（stdio 子进程不常驻），下次用到时自动重连。
  startIdleSweeper();
  // trace 保留期清理（§10 #8）：超出 TRACE_RETENTION_DAYS（默认 30 天）的 run/rounds/spans 落盘回收，
  // 避免磁盘随运行量无限增长；保留期关闭时不启用。
  startTraceRetentionSweeper();
  // 周期回收「已收束任务的事件留档」（断线续传的取数窗口，过期即释放内存）。
  startTaskRetentionSweeper();
  // 无进展看门狗：服务端判定「这一轮还活着吗」——长时间没有任何实质事件就主动收口，
  // 免得极端情况下（某处 await 永不返回且不理会 abort）前端气泡永远停在「执行中」。
  startTaskWatchdog();
  // 任务留档（跨进程续传的读侧）：连得上 Mongo 才做启动恢复——把上一次进程留下的
  // running 僵尸任务标成 interrupted，晚到的重连据此如实收口（不重放、不重试）。
  void initTaskStore().then(async (ok) => {
    if (ok) await recoverStaleTasks();
  });
  // 模型冷却状态持久化（P0-2）：连得上 Mongo 就把「还在冷却期」的模型状态读回来，
  // 重启后第一个请求的候选链直接跳过它们，不再从头重打已耗尽配额的模型。
  // 连不上 / 开关关闭时静默跳过，行为回到「进程内 Map、重启即清」的现状。
  void initModelCooldown().then(async (ok) => {
    if (ok) await restoreModelCooldowns();
  });
  // 启动自愈：历史上无界增长的对话（实测 22386 条 / 7.3MB）收紧到上限并归档旧气泡，
  // 避免内存工作集与 5s 轮询被单个超大文档拖垮。
  void pruneOversizedConversations().catch((err) => {
    console.warn(`[conversations] 启动收紧超长对话失败：${String((err as Error)?.message || err)}`);
  });
  // 客服分类器 Jev 的超时推导依据（第 7 批）：与看门狗阈值同一思路——「为什么这次等了 N 秒」必须可解释。
  // 未配置 JEV_API_KEY 时只说明推导口径，不表示它会被调用。
  const jevTimeout = jevTimeoutInfo();
  console.log(
    `[jev] 超时阈值 ${jevTimeout.timeoutMs}ms = clamp(2 × 实测成功 p95, 保底 ${jevTimeout.floorMs}ms, 封顶 ${jevTimeout.maxMs}ms)` +
      `（样本 ${jevTimeout.samples} 条${jevTimeout.overridden ? "；已被 JEV_TIMEOUT_MS 覆盖" : ""}）`,
  );
  // 启动维护：把「配置里已不存在」的 MCP id 从各对话启用集里摘掉。
  // 服务器的增减多来自 .env（只在启动时读），除了 DELETE 端点没有别的清理点；
  // 放在这里而不是 GET 里，见 conversations.ts 的 pruneUnknownMcpServers 注释（安全方法语义）。
  void pruneUnknownMcpServers(loadServers().map((s) => s.id)).then((n) => {
    if (n) console.log(`[mcp] 启动维护：${n} 个对话的启用集里含已移除的服务器，已摘除`);
  });
  // 任意对话启用了的 MCP 服务器：启动后自动重连，否则面板会一直显示"未连接"，与勾选状态矛盾。
  void listEnabledMcpServers().then((ids) => {
    for (const id of ids) void connect(id);
  });
});
