import { test, expect } from "vitest";
import { annotateMcpToolSpec, applyPathDefaults, compactToolSchema, pathDefaultsForTool } from "../src/mcp/path-defaults.js";

const defaults = pathDefaultsForTool(
  { "*": { screenname: "ignored" }, ZohoSalesIQ_getConversationsList: { screenname: "castleapp" } },
  "ZohoSalesIQ_getConversationsList",
);

test("pathDefaults：工具级配置覆盖通配", () => {
  expect(defaults).toEqual({ screenname: "castleapp" });
  expect(pathDefaultsForTool(undefined, "ZohoSalesIQ_getConversationsList")).toBeUndefined();
});

test("applyPathDefaults：用配置的 portal 覆盖模型猜测的 screenname", () => {
  const out = applyPathDefaults(
    { path_variables: { screenname: "test" }, query_params: { limit: 1 } },
    defaults,
  ) as { path_variables: { screenname: string }; query_params: { limit: number } };
  expect(out.path_variables.screenname).toBe("castleapp");
  expect(out.query_params.limit).toBe(1);
});

test("applyPathDefaults：没传 path_variables 时补上固定值", () => {
  const out = applyPathDefaults({ query_params: { limit: 1 } }, defaults) as {
    path_variables: { screenname: string };
  };
  expect(out.path_variables.screenname).toBe("castleapp");
});

test("annotateMcpToolSpec：把固定 screenname 写进说明，禁止再猜 test/default", () => {
  const presented = annotateMcpToolSpec({
    description: "List conversations",
    parameters: {
      type: "object",
      properties: {
        path_variables: { type: "object", properties: { screenname: { type: "string" } } },
      },
    },
    defaults,
  });
  expect(presented.description).toContain("path_variables.screenname 必须为 castleapp");
  const props = presented.parameters.properties as {
    path_variables: { properties: { screenname: { const: string } } };
  };
  expect(props.path_variables.properties.screenname.const).toBe("castleapp");
});

test("compactToolSchema：剔除纯校验/展示字段与重复 pattern 尾巴，保留选参必需字段", () => {
  const raw = {
    type: "object",
    additionalProperties: false,
    properties: {
      app_id: {
        type: "string",
        title: "App Id",
        pattern: "(\\d{1,19})",
        description: "Regex pattern for validating IDs. Pattern should be followed - (\\d{1,19}(,\\d{1,19})*)",
        default: "1",
      },
      nested: {
        type: "array",
        items: { type: "object", additionalProperties: false, title: "Item", properties: { id: { type: "string" } } },
      },
      status: { type: "string", enum: ["open", "closed"] },
    },
    required: ["app_id"],
  };
  const slim = compactToolSchema(raw) as any;
  expect(slim).not.toHaveProperty("additionalProperties");
  expect(slim.properties.app_id).not.toHaveProperty("title");
  expect(slim.properties.app_id.pattern).toBe("(\\d{1,19})");
  expect(slim.properties.app_id.description).toBe("Regex pattern for validating IDs");
  expect(slim.properties.app_id.default).toBe("1");
  expect(slim.properties.status.enum).toEqual(["open", "closed"]);
  expect(slim.required).toEqual(["app_id"]);
  expect(slim.properties.nested.items).not.toHaveProperty("additionalProperties");
  expect(slim.properties.nested.items.properties.id).toEqual({ type: "string" });
  // 原对象不被原地修改（MCP hub 原始 inputSchema 仍完整）
  expect(raw.properties.app_id).toHaveProperty("title");
  expect(raw.properties.app_id.description).toContain("Pattern should be followed");
});
