// 配置令牌端点补测：全局管理中间件的无/错/正确令牌，以及 /health 探活豁免。
import { beforeAll, expect, test } from "vitest";

process.env.AGENT_ADMIN_TOKEN = "endpoint-admin-token";

let app: ReturnType<(typeof import("../src/app.js"))["createApp"]>;
beforeAll(async () => {
  app = (await import("../src/app.js")).createApp();
});

const headers = (token?: string) => ({
  "content-type": "application/json",
  ...(token ? { "x-admin-token": token } : {}),
});

test("/health 探活不需要令牌（原行为不变）", async () => {
  expect((await app.request("/health")).status).toBe(200);
});

test("/chat/* 写请求拒绝跨站 Origin（无 CSRF token 时的兜底）", async () => {
  const body = JSON.stringify({ ticket: "not-a-ticket", answer: "yes" });
  const base = { ...headers(), cookie: "bx_agent_oid=csrfOwner01" };

  const crossSite = await app.request("/chat/confirm", {
    method: "POST",
    headers: { ...base, origin: "https://evil.example.com" },
    body,
  });
  expect(crossSite.status).toBe(403);
  expect(((await crossSite.json()) as { code?: string }).code).toBe("CSRF_ORIGIN_REJECTED");

  const devOrigin = await app.request("/chat/confirm", {
    method: "POST",
    headers: { ...base, origin: "http://localhost:5173" },
    body,
  });
  // 通过来源闸门后由业务 handler 自己裁决（无效票据返回 403，但不是 CSRF 拒绝）。
  expect(((await devOrigin.json()) as { code?: string }).code).not.toBe("CSRF_ORIGIN_REJECTED");
});

test("/skills/* 写请求同样过 CSRF 来源闸门", async () => {
  const res = await app.request("/skills/gate_probe/enabled", {
    method: "PUT",
    headers: {
      ...headers("endpoint-admin-token"),
      cookie: "bx_agent_oid=csrfOwner02",
      origin: "https://evil.example.com",
    },
    body: JSON.stringify({ enabled: false }),
  });
  expect(res.status).toBe(403);
  expect(((await res.json()) as { code?: string }).code).toBe("CSRF_ORIGIN_REJECTED");
});

test("同源判定包含 scheme（反代终止 TLS 时用 X-Forwarded-Proto）", async () => {
  const res = await app.request("/chat/confirm", {
    method: "POST",
    headers: {
      ...headers(),
      cookie: "bx_agent_oid=csrfOwner03",
      host: "agent.example.test",
      origin: "http://agent.example.test",
      "x-forwarded-proto": "https",
    },
    body: JSON.stringify({ ticket: "none", answer: "yes" }),
  });
  expect(res.status).toBe(403);
  expect(((await res.json()) as { code?: string }).code).toBe("CSRF_ORIGIN_REJECTED");
});

test("/mcp/servers：缺失 / 错误 401，正确令牌 200", async () => {
  const missing = await app.request("/mcp/servers", { headers: headers() });
  expect(missing.status).toBe(401);
  expect(((await missing.json()) as { code?: string }).code).toBe("ADMIN_TOKEN_REQUIRED");

  const wrong = await app.request("/mcp/servers", { headers: headers("bad-token") });
  expect(wrong.status).toBe(401);
  expect(((await wrong.json()) as { code?: string }).code).toBe("ADMIN_TOKEN_INVALID");

  expect((await app.request("/mcp/servers", { headers: headers("endpoint-admin-token") })).status).toBe(200);
});

test("/chat/mcp/servers/:id/reload 虽在 /chat/* 下仍需令牌（会重建 stdio 连接）", async () => {
  const missing = await app.request("/chat/mcp/servers/zz-unknown/reload", {
    method: "POST",
    headers: headers(),
  });
  expect(missing.status).toBe(401);
  expect(((await missing.json()) as { code?: string }).code).toBe("ADMIN_TOKEN_REQUIRED");

  const ok = await app.request("/chat/mcp/servers/zz-unknown/reload", {
    method: "POST",
    headers: headers("endpoint-admin-token"),
  });
  expect(ok.status).toBe(404);
});

test("管理端新增 HTTP MCP 同样禁止指向本机 / 私网", async () => {
  const body = JSON.stringify({ id: "ssrf_probe_mcp", label: "x", transport: "http", url: "http://127.0.0.1:9/mcp" });
  const privateTarget = await app.request("/mcp/servers", {
    method: "POST",
    headers: headers("endpoint-admin-token"),
    body,
  });
  expect(privateTarget.status).toBe(400);
  expect(((await privateTarget.json()) as { code?: string }).code).toBe("MCP_SERVER_PRIVATE_TARGET");
});

test("/notify/channels 写端点同样被全局令牌闸门覆盖", async () => {
  const body = JSON.stringify({ id: "gate_probe", kind: "webhook", url: "https://example.com/hook" });
  const missing = await app.request("/notify/channels", { method: "POST", headers: headers(), body });
  expect(missing.status).toBe(401);
  const wrong = await app.request("/notify/channels", { method: "POST", headers: headers("bad-token"), body });
  expect(wrong.status).toBe(401);
});

test("/subagents/reload 继承管理令牌（非 /chat/* 路径），正确令牌返回类型清单", async () => {
  const missing = await app.request("/subagents/reload", { method: "POST", headers: headers() });
  expect(missing.status).toBe(401);
  expect(((await missing.json()) as { code?: string }).code).toBe("ADMIN_TOKEN_REQUIRED");

  const ok = await app.request("/subagents/reload", {
    method: "POST",
    headers: headers("endpoint-admin-token"),
  });
  expect(ok.status).toBe(200);
  const data = (await ok.json()) as { types?: unknown };
  expect(Array.isArray(data.types)).toBe(true);
});
