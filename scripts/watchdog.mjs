// 7×24 心跳守护：检查后端 /health 与前端 dev server，掉线/异常自动拉起。
// 由 PM2 以 autorestart 托管；Windows 定时任务每分钟跑 heartbeat-bootstrap.mjs 兜底重建 PM2。
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ECOSYSTEM = path.join(ROOT, "ecosystem.dev.config.cjs");
const LOG_DIR = path.join(ROOT, "apps", "agent-server", "logs");
const LOG_FILE = path.join(LOG_DIR, "heartbeat-watchdog.log");
const STATUS_FILE = path.join(ROOT, "apps", "agent-server", ".data", "heartbeat.json");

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

function log(message) {
  const line = `${new Date().toISOString()} [heartbeat] ${message}\n`;
  fs.appendFileSync(LOG_FILE, line, "utf-8");
  process.stdout.write(line);
}

const require = createRequire(import.meta.url);

function pm2Cli() {
  try {
    return require.resolve("pm2/bin/pm2");
  } catch {
    return path.join(path.dirname(process.execPath), "node_modules", "pm2", "bin", "pm2");
  }
}

// 与 ecosystem.dev.config.cjs 同口径：清掉 IDE 注入的 preload / safe-delete shim，
// 避免 Windows 上 pm2 命令经 cmd.exe 卡住后 spawnSync ETIMEDOUT。
function pm2Env() {
  const env = { ...process.env };
  delete env.CODEBUDDY_SAFE_DELETE_ENABLED;
  env.NODE_OPTIONS = "";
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
  const okCount = Object.values(results).filter(Boolean).length;
  const status = {
    at: new Date().toISOString(),
    ok: okCount === TARGETS.length,
    okCount,
    total: TARGETS.length,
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
