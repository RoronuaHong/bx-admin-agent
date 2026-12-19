// 虚拟文件系统（Deep Agents 的 FilesystemMiddleware 定位：*required scaffolding*）。
// 作用：给大结果/中间产物一个「落盘 + 指针」的中间态，替代"要么塞上下文、要么清成占位符"。
// backend：磁盘 `.data/fs/<conversationId>/`（单机单用户起步；后续可换 GridFS/对象存储）。
// 安全：所有路径都限制在该对话命名空间内 —— 拒绝绝对路径、`..`、反斜杠；单文件与总量有上限。
// 两条写入路径，刻意分开：
//   · `fsWrite`（文本，256KB 上限）—— 模型自己读写的中间结果；
//   · `fsWriteBinary`（字节，20MB 上限 + 扩展名白名单）—— 生成给用户下载的产物文件（xlsx/zip…）。
// 读取侧只服务文本语义：二进制扩展名在 `fsRead` 处明确拒绝（乱码比报错更糟）。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DATA_DIR } from "./store-util.js";

const FS_ROOT = resolve(DATA_DIR, "fs");

const MAX_FILE_BYTES = Number(process.env.FS_MAX_FILE_BYTES || 256 * 1024);
const MAX_FILES = Number(process.env.FS_MAX_FILES || 100);
/**
 * 二进制产物的独立上限（默认 20MB）：与文本上限刻意分开——
 * 文本上限管的是「塞进模型上下文的中间结果」，二进制管的是「交给用户下载的真实文件」，
 * 后者按体积大得多的量级设计（表格导出、将来的文档/压缩包），共用一个上限只会两头都不合适。
 */
const MAX_BINARY_BYTES = Number(process.env.FS_MAX_BINARY_BYTES || 20 * 1024 * 1024);

/** 越界路径的报错同时给出替代路径，避免模型在 fs_* 上反复换写法（实测曾因此白费一次调用）。 */
const INVALID_PATH_ERROR =
  "非法路径（fs_* 只接受当前对话工作区内的相对路径；工作区外的文件请用 run_command 以绝对路径读取）";

/**
 * 允许二进制落盘的扩展名白名单（小写含点）。白名单之外一律拒绝：
 * 工作区不是任意二进制仓库，放行未知扩展名等于给「下载任意字节」开后门。
 * 文本类扩展名（csv/json/md/txt）不在此列——它们走 `fsWrite` 的文本路径。
 */
const BINARY_EXTS = new Set([".xlsx", ".xls", ".pdf", ".docx", ".zip", ".pptx", ".png", ".jpg", ".jpeg", ".webp"]);

/** 扩展名 → MIME（下载响应与产物卡片共用一份；未知扩展名回落 application/octet-stream）。 */
const MIME_BY_EXT: Record<string, string> = {
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function extOf(path: string): string {
  const name = String(path || "").split(/[/\\]/).pop() || "";
  const idx = name.lastIndexOf(".");
  return idx > 0 ? name.slice(idx).toLowerCase() : "";
}

/** 路径 → MIME（未知扩展名不猜，回落二进制流，避免「按文本发给浏览器」造成乱码）。 */
export function mimeOf(path: string): string {
  return MIME_BY_EXT[extOf(path)] || "application/octet-stream";
}

function convDir(conversationId: string): string {
  const id = String(conversationId || "").replace(/[^a-zA-Z0-9_-]/g, "_");
  return join(FS_ROOT, id || "anonymous");
}

/** 对话工作区根目录（供 run_command 等需要 cwd 的工具使用，避免重复推导路径）。 */
export function conversationFsRoot(conversationId: string): string {
  return convDir(conversationId);
}

/** 校验并解析对话内相对路径；越界/非法返回 null。 */
function safePath(conversationId: string, rawPath: string): string | null {
  const raw = String(rawPath || "").trim().replace(/^\/+/, "");
  if (!raw) return null;
  if (raw.includes("\\") || raw.includes("..") || /^[a-zA-Z]:/.test(raw)) return null;
  const root = convDir(conversationId);
  const target = resolve(root, raw);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return target;
}

/** 写文件（覆盖）。返回实际写入的相对路径。 */
export function fsWrite(conversationId: string, path: string, content: string): { path: string; bytes: number } | { error: string } {
  const target = safePath(conversationId, path);
  if (!target) return { error: INVALID_PATH_ERROR };
  const bytes = Buffer.byteLength(content, "utf-8");
  if (bytes > MAX_FILE_BYTES) return { error: `内容过大（${bytes} 字节，上限 ${MAX_FILE_BYTES}）` };
  try {
    mkdirSync(dirname(target), { recursive: true });
    if (!existsSync(dirname(target))) return { error: "无法创建工作区目录" };
    const count = countFiles(conversationId);
    if (!existsSync(target) && count >= MAX_FILES) return { error: `文件数已达上限（${MAX_FILES}）` };
    writeFileSync(target, content, "utf-8");
    return { path: normalizeRel(conversationId, target), bytes };
  } catch (err) {
    return { error: String((err as Error)?.message || err) };
  }
}

/**
 * 写二进制文件（覆盖；仅供产物生成用）。
 * 与 `fsWrite` 的差异只有两点：**按字节写**、**扩展名白名单**。路径安全判定完全复用 `safePath`。
 */
export function fsWriteBinary(
  conversationId: string,
  path: string,
  data: Uint8Array,
): { path: string; bytes: number } | { error: string } {
  const target = safePath(conversationId, path);
  if (!target) return { error: INVALID_PATH_ERROR };
  const ext = extOf(path);
  if (!BINARY_EXTS.has(ext)) {
    return { error: `不允许写入该类型的二进制文件：${ext || "(无扩展名)"}（允许：${[...BINARY_EXTS].join("、")}）` };
  }
  const bytes = data.byteLength;
  if (bytes > MAX_BINARY_BYTES) {
    return { error: `文件过大（${bytes} 字节，上限 ${MAX_BINARY_BYTES}）` };
  }
  try {
    mkdirSync(dirname(target), { recursive: true });
    const count = countFiles(conversationId);
    if (!existsSync(target) && count >= MAX_FILES) return { error: `文件数已达上限（${MAX_FILES}）` };
    writeFileSync(target, data);
    return { path: normalizeRel(conversationId, target), bytes };
  } catch (err) {
    return { error: String((err as Error)?.message || err) };
  }
}

/**
 * 解析工作区内相对路径为**绝对路径**（越界/非法返回 null）。
 * 给下载端点用：它需要把文件交给 HTTP 响应，而不是读成字符串。
 * 注意：调用方必须只在服务端内部使用该绝对路径，绝不回传给模型或前端。
 */
export function fsResolve(conversationId: string, path: string): string | null {
  return safePath(conversationId, path);
}

/** 查询工作区文件状态（存在且是普通文件时返回字节数）；不存在/越界返回 null。 */
export function fsStat(conversationId: string, path: string): { path: string; bytes: number } | null {
  const target = safePath(conversationId, path);
  if (!target) return null;
  try {
    if (!existsSync(target) || !statSync(target).isFile()) return null;
    return { path: normalizeRel(conversationId, target), bytes: statSync(target).size };
  } catch {
    return null;
  }
}

/**
 * 读文件；支持按**行**分页（对齐参考实现的 read_file offset/limit）：
 * offset 从 0 起，limit 为最多返回行数；不传即整读（向后兼容）。
 * 分页时回报总行数与实际区间，便于模型决定是否需要继续翻。
 */
export function fsRead(
  conversationId: string,
  path: string,
  opts: { offset?: number; limit?: number } = {},
): { content: string; totalLines?: number } | { error: string } {
  const target = safePath(conversationId, path);
  if (!target) return { error: INVALID_PATH_ERROR };
  // 二进制产物（xlsx 等）按 UTF-8 读出来是乱码：明确拒绝胜过把乱码喂给模型。
  // 产物文件的用途是「交给用户下载」，本来也不需要读回内容。
  if (BINARY_EXTS.has(extOf(path))) {
    return { error: `${extOf(path)} 是二进制文件，无法按文本读取（产物文件提供下载，不必读回内容）` };
  }
  try {
    if (!existsSync(target) || !statSync(target).isFile()) return { error: `文件不存在：${path}` };
    let content = readFileSync(target, "utf-8");
    if (content.length > MAX_FILE_BYTES) {
      content = `${content.slice(0, MAX_FILE_BYTES)}\n…（文件过大，仅返回前 ${MAX_FILE_BYTES} 字符）`;
    }
    const hasPaging = opts.offset != null || opts.limit != null;
    if (!hasPaging) return { content };
    const lines = content.split("\n");
    const offset = Math.max(0, Math.floor(Number(opts.offset) || 0));
    const limit = Math.max(1, Math.floor(Number(opts.limit) || lines.length));
    const slice = lines.slice(offset, offset + limit);
    const shown = slice.length
      ? `\n\n…（共 ${lines.length} 行，本次返回第 ${offset + 1}–${offset + slice.length} 行；继续读请传 offset=${
          offset + slice.length
        }）`
      : `\n\n…（共 ${lines.length} 行，offset=${offset} 已超出范围）`;
    return { content: slice.join("\n") + shown, totalLines: lines.length };
  } catch (err) {
    return { error: String((err as Error)?.message || err) };
  }
}

/** 需要转义的正则元字符（逐字符处理，避免正则字面量嵌套）。 */
const REGEX_META = new Set([".", "*", "+", "?", "^", "$", "{", "}", "(", ")", "|", "[", "]", "\\"]);

/**
 * glob 模式 → 正则；非法（空 / 含 `..` / 绝对路径 / 盘符）返回 null。
 * 支持单星（不跨目录）、问号，以及双星递归（双星后带斜杠表示任意层级前缀）。
 */
function globToRegex(pattern: string): RegExp | null {
  const trimmed = String(pattern || "").trim();
  // 绝对路径 / 盘符在「去掉前导斜杠」之前判定：否则 /etc/x 会被规范化成相对模式而静默通过（反馈不清晰）。
  if (!trimmed || trimmed.includes("..") || trimmed.includes("\\") || /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("/")) {
    return null;
  }
  const raw = trimmed.replace(/^\/+/, "");
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === "*") {
      if (raw[i + 1] === "*") {
        i += 1;
        if (raw[i + 1] === "/") {
          out += "(?:.*/)?"; // **/ 匹配任意层级前缀（含零层）
          i += 1;
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*"; // 单层：不跨目录
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += REGEX_META.has(ch) ? `\\${ch}` : ch;
    }
  }
  try {
    return new RegExp(`^${out}$`);
  } catch {
    return null;
  }
}

/** glob 匹配（限工作区内）。返回相对路径列表（已排序）与命中总数。 */
export function fsGlob(
  conversationId: string,
  pattern: string,
  limit = 200,
): { files: Array<{ path: string; bytes: number }>; total: number } | { error: string } {
  const re = globToRegex(pattern);
  if (!re) return { error: "非法匹配模式（只允许工作区内的相对路径模式，不支持 .. 与绝对路径）" };
  const matched = fsList(conversationId).filter((file) => re.test(file.path));
  return { files: matched.slice(0, Math.max(1, limit)), total: matched.length };
}

export interface GrepHit {
  path: string;
  line: number;
  text: string;
}

/** 单行回显上限：命中行可能极长，截断避免把上下文撑爆。 */
const GREP_LINE_CHARS = 200;

// 单次 fsGrep 的硬预算：即便漏过下面的启发式，也保证单次调用最多占用这么久（再长就截断返回）。
const FS_GREP_BUDGET_MS = 2000;

/**
 * 识别「嵌套量词」正则：一个组内部含可变量词（* + {m,}），而该组本身又被量化。
 * 这类模式在长行上会指数级回溯、卡死事件循环（ReDoS）——模型输出可被 prompt 注入操控，属不可信输入。
 * 固定量词 {n}、可选 ? 不计入。
 *
 * 判定只认「量词紧跟着一个含量词的组」这一种形态：同一层里先后出现的多个量词
 * （`a+b+`、`\d+\.\d+`、`^\s*#+\s+(.*)$`）是线性匹配的常用写法，绝不能当成灾难性回溯拒掉。
 * 组关闭时把「含量词」向上传递一层，`((a+)b)+` 这类套了两层的写法也照样拦。
 */
/**
 * 两组分支是否「可重叠匹配」——重叠正是交替组被量化后产生指数回溯（ReDoS）的根源：
 * - 任一分支可匹配空串（a* / a? / {0,} / 空分支）或含 `.*` `.+`（可匹配任意串）；
 * - 或任一分支是另一分支的前缀（剥离量词字符后比较，避免 `a+` 与 `ab` 误判为无重叠）。
 * 安全情形（`(a|b)*`、`(abc|abd)*`）不命中：分支互斥、无重叠。
 */
function branchesOverlap(branches: string[]): boolean {
  const norm = branches.map((b) => b.trim());
  const emptyCapable = (b: string) => b === "" || /[*?]/.test(b) || /\{0(,0?)?\}/.test(b);
  const universal = (b: string) => /\.\*|\.\+/.test(b);
  if (norm.some(emptyCapable) || norm.some(universal)) return true;
  const stripped = norm.map((b) => b.replace(/[+*?]/g, "").replace(/\{\d+(?:,\d*)?\}/g, ""));
  for (let i = 0; i < stripped.length; i++) {
    for (let j = 0; j < stripped.length; j++) {
      if (i === j) continue;
      if (stripped[i] && stripped[j].startsWith(stripped[i])) return true;
    }
  }
  return false;
}

export function isCatastrophicPattern(src: string): boolean {
  // 先去掉转义字符，再做括号配对扫描。
  const s = src.replace(/\\[.+*?(){}[\]|^$]/g, "");
  interface Group {
    innerQuant: boolean; // 内部是否已含可变量词
    hasAlt: boolean; // 是否含顶层 | 交替
    branches: string[]; // 交替各分支原文（用于重叠判定）
    cur: string;
  }
  const stack: Group[] = [{ innerQuant: false, hasAlt: false, branches: [], cur: "" }];
  // 最近一次关闭的组：若该组内部含量词或被量化后含可重叠交替，即命中灾难性回溯。
  let lastClosed: { innerQuant: boolean; hasAlt: boolean; branches: string[] } | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "(") {
      lastClosed = null;
      stack.push({ innerQuant: false, hasAlt: false, branches: [], cur: "" });
    } else if (c === ")") {
      const g = stack.pop();
      if (!g) continue;
      g.branches.push(g.cur);
      const top = stack[stack.length - 1];
      if (top) {
        if (g.innerQuant) top.innerQuant = true;
        if (g.hasAlt) top.hasAlt = true;
      }
      lastClosed = { innerQuant: g.innerQuant, hasAlt: g.hasAlt, branches: g.branches };
    } else if (c === "*" || c === "+") {
      // 无界量词：其后紧跟的若是「含量词的组」或「含可重叠交替的组」，即指数回溯。
      if (lastClosed && (lastClosed.innerQuant || (lastClosed.hasAlt && branchesOverlap(lastClosed.branches)))) {
        return true;
      }
      lastClosed = null;
      const top = stack[stack.length - 1];
      if (top) {
        top.innerQuant = true;
        top.cur += c;
      }
    } else if (c === "{") {
      // 仅 {m,}（开放量词）危险；{m} / {m,n} 有限次，不构成指数回溯。
      const m = /^\{(\d+)(?:,(\d*))?\}?/.exec(s.slice(i));
      if (m) {
        const open = m[2] !== undefined && m[2] === "";
        if (open) {
          if (lastClosed && (lastClosed.innerQuant || (lastClosed.hasAlt && branchesOverlap(lastClosed.branches)))) {
            return true;
          }
        }
        lastClosed = null;
        const top = stack[stack.length - 1];
        if (open && top) top.innerQuant = true;
        i += m[0].length - 1;
      }
    } else if (c === "|") {
      lastClosed = null;
      const top = stack[stack.length - 1];
      if (top) {
        top.hasAlt = true;
        top.branches.push(top.cur);
        top.cur = "";
      }
    } else {
      lastClosed = null;
      const top = stack[stack.length - 1];
      if (top) top.cur += c;
    }
  }
  return false;
}

/**
 * 内容检索（限工作区内）。三种模式：
 * - files：只回命中文件名（默认 200 个封顶）
 * - content：回 `路径:行号:命中行`
 * - count：只回每个文件的命中数
 * 正则来自模型，长度与命中数都设上限（防误伤与失控）；二进制文件（含 \0）跳过。
 */
export function fsGrep(
  conversationId: string,
  pattern: string,
  opts: { mode?: "files" | "content" | "count"; glob?: string; maxMatches?: number } = {},
):
  | { files: string[]; hits: GrepHit[]; counts: Array<{ path: string; count: number }>; truncated: boolean }
  | { error: string } {
  const raw = String(pattern || "");
  if (!raw.trim()) return { error: "缺少检索模式" };
  if (raw.length > 200) return { error: "检索模式过长（上限 200 字符）" };
  // ReDoS 护栏：拒绝明显的嵌套量词（如 (a+)+、(.*)*），避免长行上指数级回溯卡死事件循环。
  if (isCatastrophicPattern(raw)) {
    return { error: "检索模式含嵌套量词，易导致回溯卡死；请改用更简单的正则（避免 (x+)+ 这类写法）" };
  }
  let re: RegExp;
  try {
    re = new RegExp(raw);
  } catch {
    return { error: "检索模式不是合法正则" };
  }
  const mode = opts.mode === "files" || opts.mode === "count" ? opts.mode : "content";
  const maxMatches = Math.max(1, Math.min(2000, Math.floor(Number(opts.maxMatches) || 200)));
  let candidates = fsList(conversationId);
  if (opts.glob) {
    const gre = globToRegex(opts.glob);
    if (!gre) return { error: "非法 glob 过滤条件" };
    candidates = candidates.filter((file) => gre.test(file.path));
  }
  const files: string[] = [];
  const hits: GrepHit[] = [];
  const counts: Array<{ path: string; count: number }> = [];
  let truncated = false;
  const startedAt = Date.now(); // 单次预算上限（防御性兜底，双重保险于嵌套量词启发式）
  for (const file of candidates) {
    if (Date.now() - startedAt > FS_GREP_BUDGET_MS) {
      truncated = true;
      break;
    }
    const target = safePath(conversationId, file.path);
    if (!target) continue;
    let text: string;
    try {
      text = readFileSync(target, "utf-8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue; // 二进制跳过
    let count = 0;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (Date.now() - startedAt > FS_GREP_BUDGET_MS) {
        truncated = true;
        break;
      }
      const line = lines[i]!;
      if (!re.test(line)) continue;
      count += 1;
      if (mode === "content") {
        if (hits.length >= maxMatches) {
          truncated = true;
          break;
        }
        hits.push({
          path: file.path,
          line: i + 1,
          text: line.length > GREP_LINE_CHARS ? `${line.slice(0, GREP_LINE_CHARS)}…` : line,
        });
      }
    }
    if (count > 0) {
      files.push(file.path);
      if (mode === "count") counts.push({ path: file.path, count });
    }
    if (truncated) break;
  }
  return { files, hits, counts, truncated };
}

/**
 * 精确替换（对齐 Deep Agents 的 edit_file：old_string 必须唯一命中）。
 * 换行符兜底：模型从 fs_read 复制出来的片段常被规范化成 LF，而源文件在 Windows 上是 CRLF；
 * 先按原文精确匹配，唯独 0 命中时再按 LF/CRLF 归一化重试一次（仍要求唯一），
 * 写回时恢复源文件原本的换行风格，避免整份文件的 diff 被换行符淹没。
 */
export function fsEdit(
  conversationId: string,
  path: string,
  oldString: string,
  newString: string,
): { path: string; note?: string } | { error: string } {
  const file = fsRead(conversationId, path);
  if ("error" in file) return file;
  // fsEdit 是把 fsRead 的整段内容写回：若读取已被 MAX_FILE_BYTES 截断，写回就会静默丢掉尾部。
  // 宁可明确拒绝，也不让「编辑成功」掩盖数据丢失（与交付护栏的诚实失败同口径）。
  if (file.content.includes("…（文件过大，仅返回前 ")) {
    return { error: "文件超过读取上限，fs_edit 不能安全替换（写回会截断文件）；请改用 run_command 或拆分文件" };
  }
  const occurrences = file.content.split(oldString).length - 1;
  if (occurrences === 1) {
    const written = fsWrite(conversationId, path, file.content.replace(oldString, newString));
    return "error" in written ? written : { path: written.path };
  }
  if (occurrences > 1) return { error: `old_string 命中 ${occurrences} 处，需要唯一` };

  const crlf = file.content.includes("\r\n");
  const normalized = file.content.replace(/\r\n/g, "\n");
  const normalizedOld = oldString.replace(/\r\n/g, "\n");
  const normalizedHits = normalized.split(normalizedOld).length - 1;
  if (normalizedHits === 0) return { error: "old_string 未在文件中找到" };
  if (normalizedHits > 1) return { error: `old_string 命中 ${normalizedHits} 处，需要唯一` };
  const merged = normalized.replace(normalizedOld, newString.replace(/\r\n/g, "\n"));
  const restored = crlf ? merged.replace(/\n/g, "\r\n") : merged;
  const written = fsWrite(conversationId, path, restored);
  if ("error" in written) return written;
  return { path: written.path, note: "已按换行符归一化后替换（源文件 CRLF / 输入 LF）" };
}

export function fsList(conversationId: string): Array<{ path: string; bytes: number }> {
  const root = convDir(conversationId);
  if (!existsSync(root)) return [];
  const out: Array<{ path: string; bytes: number }> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      try {
        out.push({ path: normalizeRel(conversationId, full), bytes: statSync(full).size });
      } catch {
        /* 忽略瞬时变化 */
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function countFiles(conversationId: string): number {
  return fsList(conversationId).length;
}

function normalizeRel(conversationId: string, absolute: string): string {
  const root = convDir(conversationId);
  return absolute.slice(root.length).replace(/^[/\\]/, "").replace(/\\/g, "/");
}

/**
 * 允许导入工作区的**上传附件**类型（§16）：与 uploads 侧支持的类型一致。
 *
 * 刻意**不复用 `BINARY_EXTS`**：后者是「产物类型」白名单（xlsx/pdf/docx/zip），
 * 把 .md/.txt/.csv 加进去会让 `fsRead` 拒绝按文本读它们（二进制按 UTF-8 读是乱码，
 * 报错胜过喂乱码）。两类白名单语义不同，必须分开。
 */
const IMPORT_EXTS = new Set([".pdf", ".docx", ".xlsx", ".xls", ".md", ".txt", ".csv"]);
const MAX_IMPORT_BYTES = Number(process.env.FS_MAX_IMPORT_BYTES || 20 * 1024 * 1024);

/**
 * 把已上传的文档附件**按原始字节**导入工作区（§16）：让「上传 → 加工 → 导出」闭环成立。
 * 与 `fsWrite` 的差异：不重编码（保住 xlsx/docx 的结构），且不受文本路径 256KB 上限约束。
 */
export function fsImportFile(
  conversationId: string,
  path: string,
  data: Uint8Array,
): { path: string; bytes: number } | { error: string } {
  const target = safePath(conversationId, path);
  if (!target) return { error: INVALID_PATH_ERROR };
  const ext = extOf(path);
  if (!IMPORT_EXTS.has(ext)) {
    return { error: `不允许导入该类型：${ext || "(无扩展名)"}（允许：${[...IMPORT_EXTS].join("、")}）` };
  }
  const bytes = data.byteLength;
  if (bytes > MAX_IMPORT_BYTES) {
    return { error: `文件过大（${bytes} 字节，上限 ${MAX_IMPORT_BYTES}）` };
  }
  try {
    mkdirSync(dirname(target), { recursive: true });
    const count = countFiles(conversationId);
    if (!existsSync(target) && count >= MAX_FILES) return { error: `文件数已达上限（${MAX_FILES}）` };
    writeFileSync(target, data);
    return { path: normalizeRel(conversationId, target), bytes };
  } catch (err) {
    return { error: String((err as Error)?.message || err) };
  }
}

/**
 * 删除工作区内**单个文件**（§15）。
 *
 * 只删文件、不删目录，也不支持批量：误伤面按「一条命令最多毁掉一个文件」收口，
 * 批量需求由多轮调用完成（每轮各自过闸门）。路径安全判定复用 `safePath`（越界一律拒绝）。
 * 返回删除前的字节数，便于模型在结果里回报「删掉了多大」。
 */
export function fsDelete(conversationId: string, path: string): { path: string; bytes: number } | { error: string } {
  const target = safePath(conversationId, path);
  if (!target) return { error: INVALID_PATH_ERROR };
  if (!existsSync(target)) return { error: `文件不存在：${normalizeRel(conversationId, target)}` };
  try {
    if (!statSync(target).isFile()) return { error: "只能删除文件，不能删除目录" };
    const bytes = statSync(target).size;
    rmSync(target);
    return { path: normalizeRel(conversationId, target), bytes };
  } catch (err) {
    return { error: `删除失败：${String((err as Error)?.message || err)}` };
  }
}

/** 删除对话级联删除其工作区（对话删除时调用）。 */
export function fsRemoveConversation(conversationId: string): void {
  try {
    rmSync(convDir(conversationId), { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

/** 把大工具结果卸载成文件并返回指针文本（D2 的 offloading：替代"清成占位符"后仍可取回）。 */
export function offloadToolResult(
  conversationId: string,
  toolCallId: string,
  toolName: string,
  content: string,
): { path: string; bytes: number } | { error: string } {
  const safeName = String(toolName || "tool").replace(/[^a-zA-Z0-9_-]/g, "_");
  const path = `results/${toolCallId.replace(/[^a-zA-Z0-9_-]/g, "_")}_${safeName}.txt`;
  return fsWrite(conversationId, path, content);
}
