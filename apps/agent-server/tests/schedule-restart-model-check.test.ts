// 定时任务「重启」必须重新检查模型可用性：清掉旧冷却 + 刷新额度预检缓存后再触发一期运行。
import { afterEach, beforeEach, expect, test } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { listModels } from "../src/config.js";
import { createSchedule, deleteSchedule, restartSchedule } from "../src/schedules.js";
import {
  noteDailyQuotaExhausted,
  quotaCooldownStatus,
  quotaCooldownUntil,
} from "../src/model-availability.js";
import { resetCatalogForTest } from "../src/model-catalog.js";
import { findExhaustedQuotaModels, resetQuotaPreflightForTest } from "../src/model-quota.js";

const OWNER = `vitest-restart-recheck-${process.pid}`;
const ENV_KEYS = [
  "MODEL_PROVIDERS",
  "MODEL_PROBE_NAME",
  "MODEL_PROBE_BASE_URL",
  "MODEL_PROBE_API_KEY",
  "MODEL_QUOTA_PREFLIGHT_HOSTS",
  "MODEL_CATALOG_HOSTS",
  "MODEL_CATALOG_DISCOVERY",
  "MODEL_COOLDOWN_PERSIST",
];
const savedEnv: Record<string, string | undefined> = {};
let server: http.Server;
let quotaRemaining = 0;
let quotaHits = 0;
let scheduleId: string | undefined;

beforeEach(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  quotaCooldownUntil.clear();
  quotaCooldownStatus.clear();
  resetQuotaPreflightForTest();
  resetCatalogForTest();
  quotaHits = 0;
  quotaRemaining = 0;

  server = http.createServer((req, res) => {
    if (req.url === "/api/v1/key") {
      quotaHits += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: {
            free_model_daily_requests: { used: 50 - quotaRemaining, limit: 50, remaining: quotaRemaining },
          },
        }),
      );
      return;
    }
    if (req.url === "/api/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ id: "kept/model:free", pricing: { prompt: "0", completion: "0" }, context_length: 1000 }],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  process.env.MODEL_PROVIDERS = "probe";
  process.env.MODEL_PROBE_NAME = "kept/model:free";
  process.env.MODEL_PROBE_BASE_URL = baseUrl;
  process.env.MODEL_PROBE_API_KEY = "k-test";
  process.env.MODEL_QUOTA_PREFLIGHT_HOSTS = "127.0.0.1";
  process.env.MODEL_CATALOG_HOSTS = "127.0.0.1";
  delete process.env.MODEL_CATALOG_DISCOVERY;
  process.env.MODEL_COOLDOWN_PERSIST = "off";
});

afterEach(async () => {
  if (scheduleId) await deleteSchedule(scheduleId, OWNER).catch(() => false);
  scheduleId = undefined;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  quotaCooldownUntil.clear();
  quotaCooldownStatus.clear();
  resetQuotaPreflightForTest();
  resetCatalogForTest();
});

test("重启会重新检查模型可用性：清掉旧冷却、刷新额度缓存，再触发一期运行", async () => {
  const schedule = await createSchedule({
    conversationId: "conv-restart-recheck",
    ownerKey: OWNER,
    prompt: "跑一期",
    cron: "0 9 * * *",
  });
  scheduleId = schedule.id;
  const model = listModels()[0]!;

  // 上次运行把额度耗尽的模型冷却到日切，预检缓存里也是「耗尽」（remaining=0）。
  expect((await findExhaustedQuotaModels([model])).has(model.id)).toBe(true);
  noteDailyQuotaExhausted(model.id);
  expect(quotaCooldownUntil.get(model.id)!).toBeGreaterThan(Date.now());
  expect(quotaCooldownStatus.get(model.id)).toBe("402");
  const hitsBefore = quotaHits;

  // 额度已回充：重启必须重新查，而不是复用旧缓存 / 旧冷却。
  quotaRemaining = 40;
  const updated = await restartSchedule(schedule.id, OWNER);

  expect(updated).not.toBeNull();
  expect(updated!.enabled).toBe(true);
  expect(updated!.runRequestedAt).toBeGreaterThan(0);
  expect(quotaHits).toBeGreaterThan(hitsBefore);
  expect(quotaCooldownUntil.has(model.id)).toBe(false);
  expect(quotaCooldownStatus.has(model.id)).toBe(false);
  expect((await findExhaustedQuotaModels([model])).size).toBe(0);
});

test("目录发现关闭时，重启仍会重查额度（不会因早退跳过检查）", async () => {
  process.env.MODEL_CATALOG_DISCOVERY = "off";
  const schedule = await createSchedule({
    conversationId: "conv-restart-recheck-off",
    ownerKey: OWNER,
    prompt: "跑一期",
    cron: "0 9 * * *",
  });
  scheduleId = schedule.id;
  const model = listModels()[0]!;
  await findExhaustedQuotaModels([model]);
  noteDailyQuotaExhausted(model.id);
  const hitsBefore = quotaHits;

  quotaRemaining = 40;
  await restartSchedule(schedule.id, OWNER);

  expect(quotaHits).toBeGreaterThan(hitsBefore);
  expect(quotaCooldownUntil.has(model.id)).toBe(false);
  expect((await findExhaustedQuotaModels([model])).size).toBe(0);
});
