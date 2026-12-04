// 由 Windows 定时任务每分钟调用：PM2 守护进程丢失或进程缺失时重建整套服务。
// 这一层不检查业务健康（那是 scripts/watchdog.mjs 的职责），只保证 PM2 进程存在。
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ECOSYSTEM = path.join(ROOT, "ecosystem.dev.config.cjs");
const LOG_DIR = path.join(ROOT, "apps", "agent-server", "logs");
const LOG_FILE = path.join(LOG_DIR, "heartbeat-bootstrap.log");
const REQUIRED = ["agent-server-dev", "web-dev", "heartbeat-watchdog"];

fs.mkdirSync(LOG_DIR, { recursive: true });

function log(message) {
  fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} [bootstrap] ${message}\n`, "utf-8");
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

try {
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
} catch (error) {
  log(`兜底重建失败：${String(error?.message || error)}`);
  process.exitCode = 1;
}
