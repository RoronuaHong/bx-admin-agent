// 7×24 心跳守护：检查 MongoDB、后端 /health 与前端 dev server，挂掉自动拉起/重启。
// 由 PM2 以 autorestart 托管；Windows 定时任务每分钟跑 heartbeat-bootstrap.mjs 兜底重建 PM2。
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ECOSYSTEM = path.join(ROOT, "ecosystem.dev.config.cjs");
const LOG_DIR = path.join(ROOT, "apps", "agent-server", "logs");
const LOG_FILE = path.join(LOG_DIR, "heartbeat-watchdog.log");
const STATUS_FILE = path.join(ROOT, "apps", "agent-server", ".data", "heartbeat.json");
const MONGO_ENV_FILE = path.join(ROOT, "apps", "agent-server", ".env");
const MONGO_SERVICE = "MongoDB";
const POWERSHELL = (() => {
  const candidate = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return fs.existsSync(candidate) ? candidate : "powershell.exe";
})();

function positiveEnv(name, fallback) {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const INTERVAL_MS = positiveEnv("HEARTBEAT_WATCHDOG_INTERVAL_MS", 30_000);
const FAIL_THRESHOLD = positiveEnv("HEARTBEAT_WATCHDOG_FAIL_THRESHOLD", 2);
const HTTP_TIMEOUT_MS = positiveEnv("HEARTBEAT_WATCHDOG_HTTP_TIMEOUT_MS", 5_000);

const TARGETS = [
  {
    name: "agent-server-dev",
    url: "http://127.0.0.1:8787/health",
    verify: (status, body) => {
      if (status < 200 || status >= 300) return false;
      try {
        return JSON.parse(body)?.ok === true;
      } catch {
        return false;
      }
    },
  },
  {
    name: "web-dev",
    url: "http://127.0.0.1:5173/",
    verify: (status) => status >= 200 && status < 500,
  },
];

fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
const failures = new Map(TARGETS.map((target) => [target.name, 0]));
const LOG_MAX_BYTES = 10 * 1024 * 1024;
const LOG_KEEP_BYTES = 2 * 1024 * 1024;

function rotateLog(file) {
  try {
    const size = fs.statSync(file).size;
    if (size <= LOG_MAX_BYTES) return;
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(LOG_KEEP_BYTES);
    const read = fs.readSync(fd, buf, 0, LOG_KEEP_BYTES, size - LOG_KEEP_BYTES);
    fs.closeSync(fd);
    const nl = buf.indexOf(0x0a);
    fs.writeFileSync(file, nl >= 0 ? buf.subarray(nl + 1, read) : buf.subarray(0, read));
  } catch {
    // 轮转失败不阻断心跳
  }
}

function log(message) {
  rotateLog(LOG_FILE);
  const line = `${new Date().toISOString()} [heartbeat] ${message}\n`;
  fs.appendFileSync(LOG_FILE, line, "utf-8");
  process.stdout.write(line);
}

const require = createRequire(import.meta.url);

function pm2Cli() {
  if (process.env.PM2_CLI && fs.existsSync(process.env.PM2_CLI)) return process.env.PM2_CLI;
  try {
    return require.resolve("pm2/bin/pm2");
  } catch {
    // nvm 的 current 是符号链接：process.execPath 可能是 .../nvm/current/node.exe，
    // 而全局 pm2 实际装在同级版本目录 .../nvm/vXX.XX.X/node_modules/pm2。
    const nodeDir = path.dirname(process.execPath);
    const nvmRoot = path.dirname(nodeDir);
    const candidates = [path.join(nodeDir, "node_modules", "pm2", "bin", "pm2")];
    if (path.basename(nvmRoot).toLowerCase() === "nvm" && fs.existsSync(nvmRoot)) {
      for (const entry of fs.readdirSync(nvmRoot).filter((e) => /^v\d+\./.test(e)).sort().reverse()) {
        candidates.push(path.join(nvmRoot, entry, "node_modules", "pm2", "bin", "pm2"));
      }
    }
    const found = candidates.find((p) => fs.existsSync(p));
    if (found) return found;
    return candidates[0];
  }
}

// 与 ecosystem.dev.config.cjs 同口径：清掉 IDE 注入的 preload / safe-delete shim，
// 避免 Windows 上 pm2 命令经 cmd.exe 卡住后 spawnSync ETIMEDOUT。
function pm2Env() {
  const env = { ...process.env };
  delete env.CODEBUDDY_SAFE_DELETE_ENABLED;
  env.NODE_OPTIONS = "";
  // 计划任务以精简 PATH 运行：pm2 拉起的子进程既要 git（release 标记），
  // 也要 node/npx（stdio MCP 如 zoho-salesiq 靠 npx 启动，缺了会整条取数链路失效）。
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const extras = [
    path.dirname(process.execPath), // nvm\current：node.exe / npm.cmd / npx.cmd
    "C:\\Program Files\\Git\\bin",
    "C:\\Program Files\\Git\\cmd",
    path.join(systemRoot, "System32"),
    path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0"),
  ].filter((p) => fs.existsSync(p));
  const parts = (env.PATH || "").split(";").filter(Boolean);
  const seen = new Set(parts.map((p) => p.toLowerCase()));
  env.PATH = [...parts, ...extras.filter((p) => !seen.has(p.toLowerCase()))].join(";");
  return env;
}

function pm2(args) {
  return execFileSync(process.execPath, [pm2Cli(), ...args], {
    cwd: ROOT,
    encoding: "utf-8",
    env: pm2Env(),
    windowsHide: true,
    timeout: 60_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function pm2Status(name) {
  try {
    const list = JSON.parse(pm2(["jlist"]));
    return list.find((item) => item?.name === name)?.pm2_env?.status ?? "missing";
  } catch {
    return "unknown";
  }
}

function heal(name, reason) {
  const status = pm2Status(name);
  try {
    if (status === "missing" || status === "unknown") {
      pm2(["start", ECOSYSTEM, "--only", name]);
      log(`${name} 进程状态=${status}，已从 ecosystem 拉起（${reason}）`);
    } else if (status === "online") {
      pm2(["restart", name]);
      log(`${name} 进程在线但心跳异常，已重启（${reason}）`);
    } else {
      pm2(["restart", name]);
      log(`${name} 状态=${status}，已重启（${reason}）`);
    }
  } catch (error) {
    log(`${name} 拉起失败：${String(error?.message || error)}`);
  }
}

// ---- MongoDB（后端强依赖：服务停了 HTTP 仍 200，但任务留档/冷却会降级为进程内存）----
function mongoEndpoint() {
  try {
    const lines = fs.readFileSync(MONGO_ENV_FILE, "utf-8").split(/\r?\n/);
    const line = lines.find((l) => /^\s*MONGO_URI\s*=/.test(l));
    const uri = line?.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "");
    if (uri) {
      const hostPart = uri.replace(/^mongodb(?:\+srv)?:\/\//, "").split("/")[0];
      const hostPort = hostPart.includes("@") ? hostPart.slice(hostPart.lastIndexOf("@") + 1) : hostPart;
      const [host, port] = hostPort.split(":");
      return { host: host || "127.0.0.1", port: Number(port) || 27017 };
    }
  } catch {
    // 读不到配置时回退默认本地端口
  }
  return { host: "127.0.0.1", port: 27017 };
}

const MONGO = mongoEndpoint();

function probeMongo() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: MONGO.host, port: MONGO.port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(HTTP_TIMEOUT_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function psCommand(script, timeout = 30_000) {
  return execFileSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf-8",
    windowsHide: true,
    timeout,
    env: pm2Env(),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function healMongo(reason) {
  try {
    // 无论服务 Stopped 还是 Running 但端口不通，统一先优雅停止（忽略未运行错误）再启动
    const script =
      `try{Stop-Service -Name '${MONGO_SERVICE}' -Force -ErrorAction Stop}catch{}; ` +
      `Start-Service -Name '${MONGO_SERVICE}' -ErrorAction Stop`;
    psCommand(script, 60_000);
    log(`${MONGO_SERVICE} 服务已重启（${reason}）`);
    return true;
  } catch (error) {
    log(`${MONGO_SERVICE} 服务拉起失败：${String(error?.stderr || error?.message || error).trim()}`);
    return false;
  }
}

let mongoFailures = 0;
async function checkMongo() {
  if (await probeMongo()) {
    mongoFailures = 0;
    return true;
  }
  const count = ++mongoFailures;
  if (count >= FAIL_THRESHOLD) {
    mongoFailures = 0;
    healMongo(`MongoDB ${MONGO.host}:${MONGO.port} 连接失败，连续 ${count} 次心跳失败`);
  } else {
    log(`MongoDB 心跳失败 ${count}/${FAIL_THRESHOLD}（${MONGO.host}:${MONGO.port} 连接失败）`);
  }
  return false;
}

function probe(url) {
  return new Promise((resolve) => {
    const request = http.get(url, (response) => {
      let body = "";
      response.setEncoding("utf-8");
      response.on("data", (chunk) => {
        if (body.length < 8_000) body += chunk;
      });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.on("error", () => resolve(null));
    request.setTimeout(HTTP_TIMEOUT_MS, () => {
      request.destroy();
      resolve(null);
    });
  });
}

async function check(target) {
  const result = await probe(target.url);
  const ok = !!result && target.verify(result.status, result.body);
  if (ok) {
    failures.set(target.name, 0);
    return true;
  }
  const count = (failures.get(target.name) || 0) + 1;
  failures.set(target.name, count);
  const detail = result ? `HTTP ${result.status}` : "连接失败";
  if (count >= FAIL_THRESHOLD) {
    failures.set(target.name, 0);
    heal(target.name, `${detail}，连续 ${count} 次心跳失败`);
  } else {
    log(`${target.name} 心跳失败 ${count}/${FAIL_THRESHOLD}（${detail}）`);
  }
  return false;
}

function writeStatus(results) {
  const total = Object.keys(results).length;
  const okCount = Object.values(results).filter(Boolean).length;
  const status = {
    at: new Date().toISOString(),
    ok: okCount === total,
    okCount,
    total,
    services: results,
  };
  try {
    fs.writeFileSync(STATUS_FILE, JSON.stringify(status, null, 2) + "\n", "utf-8");
  } catch (error) {
    log(`心跳状态落盘失败：${String(error?.message || error)}`);
  }
  return status;
}

let timer = null;

async function tick() {
  const results = {};
  try {
    results.mongo = await checkMongo();
  } catch (error) {
    results.mongo = false;
    log(`MongoDB 心跳检查异常：${String(error?.message || error)}`);
  }
  for (const target of TARGETS) {
    try {
      results[target.name] = await check(target);
    } catch (error) {
      results[target.name] = false;
      log(`${target.name} 心跳检查异常：${String(error?.message || error)}`);
    }
  }
  const status = writeStatus(results);
  if (status.ok) log(`心跳正常 ${status.okCount}/${status.total}`);
}

function shutdown() {
  if (timer) clearInterval(timer);
  log("心跳守护退出");
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

log(`心跳守护启动：间隔 ${INTERVAL_MS}ms，失败阈值 ${FAIL_THRESHOLD}`);
await tick();
timer = setInterval(() => void tick(), INTERVAL_MS);
