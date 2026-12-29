// 工具风险分级（单一真相，写操作安全闸门 P0-1）。
// 原则：工具危不危险，由「工具自己的声明 + 服务端策略」决定；判定只在服务端做；
// 默认 fail-closed（未声明 / 查不到 = 未知 = 按最保守处理，绝不静默放行）。
// 判定与参数内容无关、与模型措辞无关。
import type { RiskLevel } from "@bx/shared";
import { BUILTIN_RISK } from "./builtins.js";
import { describeMcpTool, type McpToolFacts } from "./mcp/hub.js";
import { isReadOnlySql } from "./sql-readonly.js";

/** 判据来源，便于排障与审计。 */
export type RiskSource = "tool-config" | "builtin" | "server-config" | "annotation" | "default" | "grant" | "sql-readonly";

export interface RiskVerdict {
  /** 生效级别。 */
  level: RiskLevel;
  /** 是否来自「未知」兜底（决定能否被会话级只读授权覆盖）。 */
  unknown: boolean;
  /** 未声明工具按 MCP_UNKNOWN_TOOLS=deny 配置为直接拒绝（不进入确认流程）。 */
  deny: boolean;
  /** 人话原因，进确认卡与审计。 */
  reason: string;
  /** 判据来源。 */
  source: RiskSource;
  /** 是否有外部副作用（false = 仅本对话工作区）。 */
  external: boolean;
  /** 所属 MCP 服务器（内置工具为 undefined）。 */
  serverId?: string;
}

export type UnknownToolPolicy = "confirm" | "deny" | "allow";

/** 未声明 / 查不到的工具的处理口径：confirm（默认，弹确认卡）| deny（直接拒绝）| allow（按只读放行）。 */
export function unknownToolPolicy(): UnknownToolPolicy {
  const raw = (process.env.MCP_UNKNOWN_TOOLS || "confirm").trim().toLowerCase();
  return raw === "deny" || raw === "allow" ? (raw as UnknownToolPolicy) : "confirm";
}

export const MCP_PREFIX = "mcp__";

function unknownVerdict(reason: string, serverId?: string): RiskVerdict {
  const policy = unknownToolPolicy();
  if (policy === "allow") {
    return {
      level: "read",
      unknown: true,
      deny: false,
      reason: `${reason}；未声明级别，按当前口径（allow）放行`,
      source: "default",
      external: true,
      ...(serverId ? { serverId } : {}),
    };
  }
  return {
    level: "destructive",
    unknown: true,
    deny: policy === "deny",
    reason: policy === "deny" ? `${reason}；未声明级别，按当前口径（deny）直接拒绝` : reason,
    source: "default",
    external: true,
    ...(serverId ? { serverId } : {}),
  };
}

/**
 * 判定优先级（从上到下，先命中先用）：
 * 1. 工具级显式覆盖（服务器配置的 toolRisks）
 * 2. 内置工具登记表（builtins.BUILTIN_RISK）
 * 3. 服务器级 requireConfirm: true → destructive
 * 4. 注解 readOnlyHint: true → read
 * 5. 注解 destructiveHint: true → destructive
 * 6. 注解 readOnlyHint/destructiveHint 均 false → write
 * 7. 未命中（含查不到）→ MCP_UNKNOWN_TOOLS 兜底（默认 confirm）
 * 8. unknown 且该服务器在会话级只读授权名单里 → 降为 read（仅对未声明工具生效）
 */
export function resolveToolRisk(
  namespacedName: string,
  grantServers?: ReadonlySet<string>,
  args?: Record<string, unknown>,
): RiskVerdict {
  if (!namespacedName.startsWith(MCP_PREFIX)) {
    const builtin = BUILTIN_RISK[namespacedName];
    if (builtin) {
      return {
        level: builtin.level,
        unknown: false,
        deny: false,
        reason: builtin.reason,
        source: "builtin",
        external: builtin.scope === "external",
      };
    }
    // 既不是内置工具也带不上 MCP 命名空间：执行层本来就会失败，但闸门仍按未知保守处理。
    return unknownVerdict("工具不在已登记清单中（未声明级别）");
  }

  const described = describeMcpTool(namespacedName);
  if (!described) {
    // 查不到（未连接 / 已被裁剪 / 名字不存在）：fail-closed，绝不静默放行。
    // 仍从命名空间解析所属服务器：会话级只读授权按服务器生效，不受连接状态影响。
    const serverId = namespacedName.slice(MCP_PREFIX.length).split("__")[0] || undefined;
    const verdict = unknownVerdict("工具未连接或不在当前注册表中（未声明级别）", serverId);
    return applyGrant(verdict, grantServers);
  }

  // 用 serverId 精确切前缀：工具原名编码后仍可能含 "__"（如 a__b），split("__").pop() 会把它截掉，
  // 导致 SQL 工具名匹配不上 readOnlySqlTools 清单、服务端硬拒被静默跳过。
  const bare = namespacedName.startsWith(`${MCP_PREFIX}${described.serverId}__`)
    ? namespacedName.slice(MCP_PREFIX.length + described.serverId.length + 2)
    : namespacedName.slice(MCP_PREFIX.length).split("__").pop() || namespacedName;
  // 通配 "*"：本服务器全部未单独声明的工具按同一级别处理（如纯生成类服务器整体定 read）。
  const toolOverride =
    described.toolRisks?.[bare] ?? described.toolRisks?.[namespacedName] ?? described.toolRisks?.["*"];
  const base = { ...(described.serverId ? { serverId: described.serverId } : {}), external: true };
  const downgraded = readOnlySqlOk(described, bare, args) && toolOverride === "destructive";
  // 原生 SQL 工具（readOnlySqlTools 声明的，如 bi 的 run_native_query）：本次若是非只读查询，
  // 服务端闸门直接硬拒——双重保险：即便 MCP 适配器层被绕过/改坏，这里仍拦一道。
  // 与服务端 src/sql-readonly.ts 口径一致（首词白名单 + 全文黑名单 + 危险构造）。
  const sqlRejected = isNativeSqlRejected(described.readOnlySqlTools, bare, args);

  let verdict: RiskVerdict;
  if (toolOverride === "read" || toolOverride === "write" || toolOverride === "destructive") {
    verdict = {
      ...base,
      level: downgraded ? "read" : toolOverride,
      unknown: false,
      deny: false,
      reason: downgraded
        ? "该工具为原生 SQL 工具，服务端判定本次为只读查询"
        : `工具级配置将该操作定为 ${toolOverride}`,
      source: downgraded ? "sql-readonly" : "tool-config",
    };
  } else if (described.requireConfirm) {
    verdict = {
      ...base,
      level: "destructive",
      unknown: false,
      deny: false,
      reason: `服务器「${described.serverId}」配置为默认需确认`,
      source: "server-config",
    };
  } else {
    const hints = described.annotations || {};
    if (hints.readOnlyHint === true) {
      verdict = { ...base, level: "read", unknown: false, deny: false, reason: "该工具声明为只读（readOnlyHint）", source: "annotation" };
    } else if (hints.destructiveHint === true) {
      verdict = {
        ...base,
        level: "destructive",
        unknown: false,
        deny: false,
        reason: "该工具声明为破坏性操作（destructiveHint）",
        source: "annotation",
      };
    } else if (hints.readOnlyHint === false && hints.destructiveHint === false) {
      verdict = { ...base, level: "write", unknown: false, deny: false, reason: "该工具声明为写操作（非只读非破坏性）", source: "annotation" };
    } else {
      verdict = unknownVerdict("该工具未声明操作级别", described.serverId);
    }
  }

  // 原生 SQL 服务端硬拒：对所有分支统一生效（含注解/未声明级别），不受会话只读授权影响。
  // 之前只在 toolOverride 分支判，工具注册表没配 override 时这道纵深防御被静默跳过。
  if (sqlRejected) {
    return {
      ...verdict,
      level: "destructive",
      unknown: false,
      deny: true,
      reason: `该工具（${bare}）为原生 SQL 工具，服务端判定本次为非只读查询，按只读策略拒绝执行`,
      source: "sql-readonly",
    };
  }
  // 会话级只读授权：仅对「未声明级别」且同服务器的工具生效（第 8 条）。
  return applyGrant(verdict, grantServers);
}

/**
 * 适配器取哪个字段执行由它自己决定，所以只要带了 SQL 字段就每个都得是只读，不能「一个合格就放行」。
 * query 工具支持只传 question_id 执行已保存卡片（无原生 SQL，适配器侧是 runCard），服务端不应因此硬拒。
 */
function sqlArgsReadOnly(args?: Record<string, unknown>): boolean {
  const fields = [args?.query, args?.sql].filter((v) => v !== undefined && v !== null);
  if (fields.length === 0) {
    return args?.question_id !== undefined && args?.question_id !== null;
  }
  return fields.every((v) => isReadOnlySql(v));
}

function readOnlySqlOk(d: McpToolFacts, bare: string, args?: Record<string, unknown>): boolean {
  if (!d.readOnlySqlTools?.includes(bare)) return false;
  return sqlArgsReadOnly(args);
}

/** 原生 SQL 工具的非只读查询判定（服务端硬拒判据）。仅对 `readOnlySqlTools` 声明的工具生效；可单测。 */
export function isNativeSqlRejected(
  readOnlySqlTools: string[] | undefined,
  bare: string,
  args?: Record<string, unknown>,
): boolean {
  if (!readOnlySqlTools?.includes(bare)) return false;
  return !sqlArgsReadOnly(args);
}

/**
 * 第 8 条：unknown 且服务器在授权名单里 → 降为 read。 */
function applyGrant(verdict: RiskVerdict, grantServers?: ReadonlySet<string>): RiskVerdict {
  if (verdict.unknown && !verdict.deny && verdict.serverId && grantServers?.has(verdict.serverId)) {
    return { ...verdict, level: "read", reason: `${verdict.reason}；本对话已授权该服务器按只读处理`, source: "grant" };
  }
  return verdict;
}

/**
 * 是否**硬拒**本次调用（不进入确认流程、不受 `fullAccess` 影响）。
 *
 * 2026-10-06 修订。此前 chat.ts 写的是 `verdict.deny && !ctx.fullAccess`，而 `fullAccess` 缺省为 true
 * （开箱即完全授权），于是 `deny` 在**默认配置下从不生效**——这造成两个真实后果：
 * 1. 运维显式配置的 `MCP_UNKNOWN_TOOLS=deny` 被默认开启的开关**静默覆盖**，形同失效；
 * 2. `source=sql-readonly` 的原生 SQL 非只读硬拒同样被跳过，「适配器粗筛 + 服务端硬拒」这道
 *    纵深防御在默认配置下**只剩适配器一层**（MCP 适配器 `scripts/metabase-mcp.mjs` 仍会拦写 SQL，
 *    故数据库不会被改，但少了一层）。
 *
 * 为什么这次收紧不违反「完全访问」的产品决策：确认疲劳（`verdictNeedsConfirm` 那个口径）针对的是
 * **人审确认**——问多了用户会退化成橡皮图章。而 `deny` 不是「要不要问」，是「按运维写下的安全策略
 * 根本不该执行」；让显式配置失效本就说不通。故本次只把 `deny` 移出 `fullAccess` 的作用域，
 * **确认卡跳过逻辑一行未动**（完全访问的便利性完全保留）。
 */
export function isHardDenied(v: RiskVerdict): boolean {
  return v.deny === true;
}


/**
 * 该次调用是否需要用户确认（deny 由调用方先行拒绝，不走本判定）。
 *
 * 口径依据（2026-09-22）：闸门只留给**不可逆 / 跨出信任边界**的动作——闸门过密会制造确认疲劳，
 * 用户退化成橡皮图章，反而降低整体安全性；工作区写在沙箱内、有路径与体积上限，属可逆的本地动作。
 *
 * 2026-09-24 修订（docs/artifact-delivery-plan.md §15.2）：**destructive 一律进闸门**，不再看 scope。
 * 因为上面「免确认」的前提是「可逆」，而删除（如 fs_delete，scope 仍是 workspace）**不可逆**——
 * 只看 `external` 会让沙箱内的不可逆动作绕过闸门。
 */
export function verdictNeedsConfirm(v: RiskVerdict): boolean {
  if (v.level === "destructive") return true;
  if (!v.external) return false;
  return v.level !== "read";
}

/**
 * 完全访问也不能免掉的确认：创建 / 恢复定时任务。
 * 这类调用不是「做一件事」，而是登记一个以后无人值守、反复执行并对外推送的任务——
 * 确认疲劳的论证针对的是频繁的一次性操作，不覆盖这种扩权；工具结果里的注入也正是借它持久化。
 */
export function confirmIgnoresFullAccess(name: string, argsJson: string): boolean {
  if (name !== "manage_schedule") return false;
  try {
    const action = String((JSON.parse(argsJson || "{}") as { action?: unknown }).action || "").trim();
    return action === "create" || action === "resume";
  } catch {
    return true;
  }
}

/**
 * 子代理能否执行该操作（P0-5，2026-09-22 按作用域细化）。
 *
 * 判据不是「写不写」，而是「**用户还能不能在场拍板**」：子代理的确认事件送不进用户可见的事件流
 * （送不出去就只能挂到超时），所以只有「本来就需要用户确认」的动作才必须留给主对话。
 * 与 `verdictNeedsConfirm` 是同一条判据的另一面（**且必须同源**：否则子代理会执行「本来需要用户确认」
 * 的动作，而它的确认事件送不进用户可见事件流，只能挂到超时——2026-09-24 随 §15.2 一并收口）：
 * - 只读：放行；
 * - 非只读但**无外部副作用**（`scope: workspace`，沙箱内、路径与体积有上限、可回查）：放行——
 *   它自身免确认，不存在确认事件送不出去的问题；
 * - 非只读且有外部副作用（需用户确认）：拒绝，交由主对话发起（那里会弹确认卡）。
 *
 * `allowWrite`（主代理传 true）只用于表达「调用方自己已能弹确认卡」的场景，默认口径不受影响。
 *
 * `readonly`（子代理类型声明）是更严格的一层：连「本来免确认的工作区写」也一并拒绝，
 * 只读调用仍放行。工具白名单在 chat.ts 已按 BUILTIN_RISK 剥掉非 read 内置工具，这里作为第二道闸，
 * MCP 写工具（无法静态按级别剥离）也在此被拒，拒绝由调用点记 `subagent_refused` 审计。
 */
export function subagentMayExecute(v: RiskVerdict, allowWrite: boolean, readonly = false): boolean {
  if (readonly && v.level !== "read") return false;
  if (allowWrite) return true;
  if (v.level === "read") return true;
  // 与 verdictNeedsConfirm 同源：需要用户确认的动作一律留给主对话。
  return !verdictNeedsConfirm(v);
}
