// 由 Windows 定时任务每分钟调用：MongoDB 服务、PM2 守护进程或进程缺失时重建整套服务。
// 业务健康（HTTP + Mongo 端口）由 scripts/watchdog.mjs 每 30 秒检查并自愈。
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ECOSYSTEM = path.join(ROOT, "ecosystem.dev.config.cjs");
const LOG_DIR = path.join(ROOT, "apps", "agent-server", "logs");
const LOG_FILE = path.join(LOG_DIR, "heartbeat-bootstrap.log");
const MONGO_SERVICE = "MongoDB";
const MONGO_ENV_FILE = path.join(ROOT, "apps", "agent-server", ".env");
const POWERSHELL = (() => {
  const candidate = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return fs.existsSync(candidate) ? candidate : "powershell.exe";
})();
const REQUIRED = ["agent-server-dev", "web-dev", "heartbeat-watchdog"];

fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_MAX_BYTES = 10 * 1024 * 1024;
const LOG_KEEP_BYTES = 2 * 1024 * 1024;

function rotateLog() {
  try {
    const size = fs.statSync(LOG_FILE).size;
    if (size <= LOG_MAX_BYTES) return;
    const fd = fs.openSync(LOG_FILE, "r");
    const buf = Buffer.alloc(LOG_KEEP_BYTES);
    const read = fs.readSync(fd, buf, 0, LOG_KEEP_BYTES, size - LOG_KEEP_BYTES);
    fs.closeSync(fd);
    const nl = buf.indexOf(0x0a);
    fs.writeFileSync(LOG_FILE, nl >= 0 ? buf.subarray(nl + 1, read) : buf.subarray(0, read));
  } catch {
    // 轮转失败不阻断兜底重建
  }
}

function log(message) {
  rotateLog();
  fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} [bootstrap] ${message}\n`, "utf-8");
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

// ---- MongoDB 服务（后端强依赖；先于 PM2 进程修复，避免后端以降级模式运行）----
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

function psCommand(script, timeout = 30_000) {
  return execFileSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf-8",
    windowsHide: true,
    timeout,
    env: pm2Env(),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// 端口探测用 Node net（与 watchdog 同口径），避免 PowerShell 子进程输出误判
function probeMongo() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: MONGO.host, port: MONGO.port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(2_000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

async function ensureMongo() {
  if (await probeMongo()) return;
  try {
    // 无论服务是 Stopped 还是 Running 但端口不通，统一先优雅停止（忽略未运行错误）再启动
    const script =
      `try{Stop-Service -Name '${MONGO_SERVICE}' -Force -ErrorAction Stop}catch{}; ` +
      `Start-Service -Name '${MONGO_SERVICE}' -ErrorAction Stop`;
    psCommand(script, 60_000);
    log(`${MONGO_SERVICE} 服务异常（${MONGO.host}:${MONGO.port} 无监听），已重启`);
  } catch (error) {
    log(`${MONGO_SERVICE} 服务拉起失败：${String(error?.stderr || error?.message || error).trim()}`);
  }
}

async function main() {
  await ensureMongo();
  let list;
  try {
    list = JSON.parse(pm2(["jlist"]));
  } catch {
    log("PM2 jlist 失败，尝试 pm2 resurrect");
    try {
      pm2(["resurrect"]);
    } catch {
      log("pm2 resurrect 失败，继续尝试直接启动 ecosystem");
    }
    list = JSON.parse(pm2(["jlist"]));
  }
  const byName = new Map(list.map((item) => [item?.name, item]));
  const unhealthy = REQUIRED.filter((name) => {
    const item = byName.get(name);
    return !item || (item.pm2_env?.status ?? "missing") !== "online";
  });
  if (!unhealthy.length) {
    log("全部服务在线，无需重建");
  } else {
    log(`异常进程：${unhealthy.join(", ")}，逐个修复`);
    for (const name of unhealthy) {
      const item = byName.get(name);
      try {
        if (!item) {
          pm2(["start", ECOSYSTEM, "--only", name]);
          log(`${name}：进程缺失，已从 ecosystem 拉起`);
        } else {
          pm2(["restart", name]);
          log(`${name}：状态=${item.pm2_env?.status ?? "missing"}，已重启`);
        }
      } catch (error) {
        log(`${name}：修复失败 ${String(error?.message || error)}`);
      }
    }
  }
}

await main().catch((error) => {
  log(`兜底重建失败：${String(error?.message || error)}`);
  process.exitCode = 1;
});
