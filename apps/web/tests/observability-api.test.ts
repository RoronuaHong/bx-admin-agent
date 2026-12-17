import { afterEach, describe, expect, test, vi } from "vitest";
import {
  fetchTraceSpans, fetchMetrics, fetchEvalRuns, fetchEvalSummary,
  fetchAnomalies, fetchAutonomy, fetchMcpProvenance, fetchOutputSchemas,
  fetchCostSummary, fetchAuditEvents,
} from "../src/api";

afterEach(() => vi.unstubAllGlobals());

/** stub fetch：记录 URL，响应固定 {}（各封装对缺字段都有兜底）。metrics 走 text()。 */
function stub() {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => "metric 1",
    } as unknown as Response;
  }));
  return urls;
}

describe("可观测端点 API 封装（后端已有端点，前端 2026-12-17 补齐）", () => {
  test("各封装命中正确的后端路径与查询参数", async () => {
    const urls = stub();
    await fetchTraceSpans("run/1");
    await fetchMetrics(14);
    await fetchEvalRuns(20);
    await fetchEvalSummary(30);
    await fetchAnomalies(10);
    await fetchAutonomy();
    await fetchMcpProvenance();
    await fetchOutputSchemas();
    await fetchCostSummary(3);
    await fetchAuditEvents({ decision: "denied", limit: 5, fromDay: "2026-12-17" });

    expect(urls).toEqual([
      "/agent/chat/trace/spans?runId=run%2F1",
      "/agent/chat/metrics?days=14",
      "/agent/chat/eval/runs?limit=20",
      "/agent/chat/eval/summary?days=30",
      "/agent/chat/anomalies?limit=10",
      "/agent/chat/autonomy",
      "/agent/mcp/provenance",
      "/agent/chat/output-schema",
      "/agent/chat/cost/summary?days=3",
      "/agent/chat/audit?decision=denied&limit=5&fromDay=2026-12-17",
    ]);
  });

  test("metrics 走 text() 返回 Prometheus 文本，非 JSON", async () => {
    stub();
    expect(await fetchMetrics(7)).toBe("metric 1");
  });

  test("缺字段兜底为空数组/对象，不返回 undefined", async () => {
    stub();
    expect((await fetchTraceSpans("r")).spans).toEqual([]);
    expect((await fetchEvalRuns()).evals).toEqual([]);
    expect((await fetchOutputSchemas()).schemas).toEqual([]);
    expect((await fetchAuditEvents()).events).toEqual([]);
  });
});
