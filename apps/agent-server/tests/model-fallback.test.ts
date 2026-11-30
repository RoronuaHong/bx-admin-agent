import { expect, test } from "vitest";
import {
  isDailyQuotaFailure,
  isModelDownFailure,
  modelDownCooldownMs,
  isTransientModelError,
  modelAvailabilityNotice,
  partialInterruptLine,
  describeModelCallError,
  userFacingModelFailure,
  UNCLASSIFIED_MODEL_FAILURE,
  modelAvailabilityStatus,
  orderModelCandidates,
  toolRoundsForRun,
} from "../src/chat.js";

test("402、500、503 都换模型，不在同一个模型上重试", () => {
  expect(isModelDownFailure("model http 402: 额度不足")).toBe(true);
  expect(isModelDownFailure("model http 500: internal")).toBe(true);
  expect(isTransientModelError("model http 402: 额度不足")).toBe(false);
  expect(isTransientModelError("model http 500: internal")).toBe(false);
  expect(isTransientModelError("model http 503: 模型服务暂时不可用")).toBe(false);
  expect(isModelDownFailure("model http 400: max 500")).toBe(false);
  expect(isTransientModelError("model http 400: max 500")).toBe(false);
});

test("402、500、429 都立刻换模型；当日额度用尽才按日切冷却，分钟级限流走短冷却档", () => {
  const daily = 'model http 429: {"error":{"message":"Rate limit exceeded: free-models-per-day"}}';
  const brief = "model http 429: temporarily rate-limited upstream";
  expect(isDailyQuotaFailure(daily)).toBe(true);
  expect(isModelDownFailure(daily)).toBe(true);
  expect(isTransientModelError(daily)).toBe(false);
  // 每日免费额度耗尽本质是「额度 / 余额没了」，归 402（欠费 / 额度耗尽），不再是 429 限流。
  expect(modelAvailabilityStatus(daily)).toBe("402");
  expect(isDailyQuotaFailure("model http 429: FreeUsageLimitError")).toBe(true);
  expect(isTransientModelError(brief)).toBe(false);
  // 第 5 批 C2（§4.4 三类分层）：分钟级限流也是模型级失败——进冷却表、切候选，
  // 但只冷却一个短档（默认 90s），不再是「不冷却」或「按小时/日冷却」两个坏档。
  expect(isModelDownFailure(brief)).toBe(true);
  expect(modelDownCooldownMs(brief)).toBe(90_000);
  expect(modelAvailabilityStatus(brief)).toBe("429");
  expect(modelAvailabilityStatus("model http 402: 额度不足")).toBe("402");
  expect(modelAvailabilityStatus("model http 500: internal")).toBe("500");
  expect(modelAvailabilityStatus("model http 503: 模型服务暂时不可用")).toBe("503");
  expect(isTransientModelError("model http 503: 模型服务暂时不可用")).toBe(false);
  expect(isModelDownFailure("model http 503: 模型服务暂时不可用")).toBe(false);
  expect(modelAvailabilityNotice("503")).toContain("503");
  expect(modelAvailabilityNotice("503")).toContain("请稍后重试");
  expect(modelAvailabilityNotice("429")).toContain("429");
  expect(modelAvailabilityNotice("429")).not.toContain("{");
  const raw = 'model http 402: {"error":{"message":"insufficient_quota"}}';
  const partial402 = partialInterruptLine(raw);
  expect(partial402).toContain("402");
  // 中段失败也要说清原因 + 建议，不能只甩一个裸码（与无输出路径口径一致）。
  expect(partial402).toContain("模型额度或余额不足");
  expect(partial402).toContain("请充值");
  expect(partial402).not.toContain("insufficient_quota");
  // 所有候选都 402 额度耗尽时，中段提示也改成「全部耗尽，请充值」。
  const partialExhausted = partialInterruptLine(raw, true);
  expect(partialExhausted).toContain("所有候选模型额度均已耗尽，请充值 / 续费");
  expect(partialExhausted).not.toContain("切换到仍有额度的模型");
  expect(partialInterruptLine("socket hang up")).toContain("socket hang up");
  expect(partialInterruptLine("socket hang up")).toContain("以上为中断前的中间结果");
  expect(UNCLASSIFIED_MODEL_FAILURE).not.toContain("{");
  for (const code of ["400", "401", "403", "404", "408", "413", "422", "529"] as const) {
    expect(modelAvailabilityStatus(`model http ${code}: detail`)).toBe(code);
    expect(isTransientModelError(`model http ${code}: detail`)).toBe(false);
    expect(modelAvailabilityNotice(code)).toContain(code);
    expect(modelAvailabilityNotice(code)).toContain("这次没有完成");
  }
  expect(isModelDownFailure("model http 401: unauthorized")).toBe(true);
  expect(isModelDownFailure("model http 403: forbidden")).toBe(true);
  expect(isModelDownFailure("model http 404: missing")).toBe(true);
  expect(isModelDownFailure("model http 408: timeout")).toBe(false);
  expect(isModelDownFailure("model http 529: overloaded")).toBe(false);
  expect(isModelDownFailure("model http 400: bad request")).toBe(false);
});

test("未开通的模型按小时冷却，500 只冷却一个调度周期", () => {
  expect(modelDownCooldownMs("model http 402: 额度不足")).toBeGreaterThan(60 * 60 * 1000);
  expect(modelDownCooldownMs("model http 500: internal")).toBe(10 * 60 * 1000);
});

test("预警轮次不被自主度下调；其它运行仍用收紧后的预算", () => {
  expect(toolRoundsForRun(12, 8, true)).toBe(12);
  expect(toolRoundsForRun(28, 8, false)).toBe(8);
});

test("自动模式把刚失败的模型放到队尾，从还能用的开始", () => {
  const all = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const cooling = new Map<string, number>([["a", 9_999]]);
  expect(orderModelCandidates(all, all[0]!, true, cooling, 1).map((item) => item.id)).toEqual(["b", "c", "a"]);
  expect(orderModelCandidates(all, all[1]!, false, cooling, 1).map((item) => item.id)).toEqual(["b", "c", "a"]);
});

test("自动模式先免费模型，DeepSeek-Flash 兜底，不把默认模型插到队首", () => {
  const all = [
    { id: "ds4flash0731", name: "deepseek/deepseek-flash", label: "DeepSeek-Flash" },
    { id: "step5", name: "step-5-preview", label: "Step-5-Preview" },
    { id: "spacebunny", name: "space-bunny-free", label: "Space Bunny Free" },
    { id: "ornem3u", name: "nvidia/nemotron-3-ultra-550b-a55b:free", label: "Nemotron-3-Ultra(OR免费)" },
    { id: "orling31", name: "inclusionai/ling-3.1-flash", label: "Ling-3.1-Flash(OR免费)" },
  ];
  expect(orderModelCandidates(all, all[0]!, true).map((item) => item.id)).toEqual([
    "spacebunny",
    "ornem3u",
    "orling31",
    "ds4flash0731",
    "step5",
  ]);
  const cooling = new Map<string, number>([["spacebunny", 9_999]]);
  expect(orderModelCandidates(all, all[0]!, true, cooling, 1, true).map((item) => item.id)).toEqual([
    "ornem3u",
    "orling31",
    "ds4flash0731",
    "step5",
  ]);
});

test("健康度分档不得推翻免费优先：healthy 付费模型排在 unknown 免费模型后面", () => {
  const all = [
    { id: "ds4flash0731", name: "deepseek/deepseek-flash", label: "DeepSeek-Flash" },
    { id: "step5", name: "step-5-preview", label: "Step-5-Preview" },
    { id: "ornem3u", name: "nvidia/nemotron-3-ultra-550b-a55b:free", label: "Nemotron-3-Ultra(OR免费)" },
    { id: "orling32", name: "inclusionai/ling-3.2-flash:free", label: "Ling-3.2-Flash(OR免费)" },
    { id: "orflaky", name: "liquid/lfm-3-1.7b:free", label: "LFM3-1.7B(OR免费)" },
  ];
  const health = new Map([
    ["ds4flash0731", { samples: 50, failures: 0 }], // healthy
    ["orflaky", { samples: 10, failures: 10 }], // unhealthy，组内沉底但仍在付费之前
  ]);
  expect(orderModelCandidates(all, all[0]!, true, undefined, 1, false, health).map((m) => m.id)).toEqual([
    "ornem3u",
    "orling32",
    "orflaky",
    "ds4flash0731",
    "step5",
  ]);
});

test("重检后重跑的候选也按免费优先排序，不被注册表原始顺序（付费在前）带偏", () => {
  // recheck.models = [...registered, ...added]：registered 顺序是 .env 的 MODEL_PROVIDERS，付费在前。
  const recheckModels = [
    { id: "ds4flash0731", name: "deepseek/deepseek-flash", label: "DeepSeek-Flash" },
    { id: "glm53", name: "glm-5.3", label: "GLM-5.3" },
    { id: "ornem3u", name: "nvidia/nemotron-3-ultra-550b-a55b:free", label: "Nemotron(OR免费)" },
    { id: "orcat_new_free", name: "new/model:free", label: "New(OR免费·动态发现)" },
  ];
  const retryIds = new Set(["ds4flash0731", "ornem3u", "orcat_new_free"]);
  const retryCandidates = orderModelCandidates(recheckModels, null, true).filter((m) => retryIds.has(m.id));
  expect(retryCandidates.map((m) => m.id)).toEqual(["ornem3u", "orcat_new_free", "ds4flash0731"]);
});

test("付费兜底 ds4flash0731 永不因冷却被跳过（定时运行也不能跳）", () => {
  const flash = { id: "ds4flash0731", name: "deepseek/deepseek-flash", label: "DeepSeek-Flash" };
  const free = { id: "ornem3u", name: "nvidia/nemotron:free", label: "Nemotron(OR免费)" };
  const cooling = new Map([
    [flash.id, Date.now() + 6 * 60 * 60_000], // 历史 402 留下的 6h 冷却
    [free.id, Date.now() + 6 * 60 * 60_000],
  ]);
  // 定时运行（skipCooled=true）：免费模型被跳过，付费兜底仍保留。
  expect(orderModelCandidates([free, flash], null, true, cooling, Date.now(), true).map((m) => m.id)).toEqual([
    flash.id,
  ]);
  // 交互式：兜底不冷却 → 留在 fresh 组；冷却的免费模型按既有规则沉底。兜底始终在候选链里。
  expect(orderModelCandidates([flash, free], null, true, cooling, Date.now(), false).map((m) => m.id)).toEqual([
    flash.id,
    free.id,
  ]);
});

test("定时运行跳过冷却中的模型；一个能用的都没有就返回空名单", () => {
  const all = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const cooling = new Map<string, number>([
    ["a", 9_999],
    ["b", 9_999],
    ["c", 9_999],
  ]);
  const partial = new Map<string, number>([["a", 9_999]]);
  expect(orderModelCandidates(all, all[0]!, true, partial, 1, true).map((item) => item.id)).toEqual(["b", "c"]);
  expect(orderModelCandidates(all, all[0]!, false, partial, 1, true).map((item) => item.id)).toEqual(["a", "b", "c"]);
  expect(orderModelCandidates(all, null, true, cooling, 1, true)).toEqual([]);
});

test("fetch failed 还原 cause 原因，气泡直接显示可操作的失败原因且不泄露密钥", () => {
  const err = Object.assign(new Error("fetch failed"), {
    cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
      code: "ECONNREFUSED",
      cause: new Error("api_key=should-not-leak"),
    }),
  });
  const failure = describeModelCallError(err);
  expect(failure).toContain("ECONNREFUSED");
  expect(failure).toContain("api_key=<已隐藏>");
  expect(failure).not.toContain("should-not-leak");

  const bubble = userFacingModelFailure(failure);
  expect(bubble).toContain("ECONNREFUSED");
  expect(bubble).toContain("请确认上游服务已启动");
  expect(bubble).not.toContain("should-not-leak");
  expect(userFacingModelFailure("fetch failed")).toContain("请检查网络/代理后重试");

  const raw = 'model http 400: {"error":{"message":"bad request"}}';
  expect(userFacingModelFailure(raw)).toContain("bad request");
  expect(userFacingModelFailure(raw)).not.toContain("{");
});
