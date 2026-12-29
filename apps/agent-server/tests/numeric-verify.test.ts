import { describe, expect, it } from "vitest";
import {
  buildNumericHint,
  extractTotalClaims,
  verifyNumericConsistency,
} from "../src/numeric-verify.js";

describe("extractTotalClaims", () => {
  it("抽取「共 N 条」式声明", () => {
    const claims = extractTotalClaims("本次共 128 条记录，已处理完毕");
    expect(claims).toHaveLength(1);
    expect(claims[0].value).toBe(128);
    expect(claims[0].unit).toBe("条");
  });

  it("抽取「合计: N 个」并去逗号", () => {
    const claims = extractTotalClaims("合计: 1,200 个");
    expect(claims[0].value).toBe(1200);
    expect(claims[0].unit).toBe("个");
  });

  it("无总数声明时返回空", () => {
    expect(extractTotalClaims("这是一段没有数字结论的话")).toHaveLength(0);
  });
});

describe("verifyNumericConsistency - L1 跨源总数", () => {
  it("工具总数与回答总数不一致 → 报不一致", () => {
    const out = verifyNumericConsistency({
      evidence: "【来源 x】\n共 30 条\n| a | b |\n|---|---|\n| 1 | 2 |",
      answer: "共 12 条，华东占多数。",
    });
    expect(out.some((m) => m.includes("30") && m.includes("12"))).toBe(true);
  });

  it("工具总数与回答总数一致 → 不报", () => {
    const out = verifyNumericConsistency({
      evidence: "共 30 条",
      answer: "共 30 条，华东占多数。",
    });
    expect(out).toHaveLength(0);
  });

  it("工具未声明总数时跳过（避免分页误报）", () => {
    const out = verifyNumericConsistency({
      evidence: "| a | b |\n|---|---|\n| 1 | 2 |",
      answer: "共 12 条",
    });
    expect(out).toHaveLength(0);
  });

  it("单位不同不误伤", () => {
    const out = verifyNumericConsistency({
      evidence: "共 30 个",
      answer: "共 30 条",
    });
    expect(out).toHaveLength(0);
  });

  it("证据多来源各带总数、回答命中其一 → 不误报（原实现拿第一个比，每期假阳性）", () => {
    const out = verifyNumericConsistency({
      evidence: "【来源 A】\n共 100 条\n【来源 B】\n共 5 条",
      answer: "本期共 100 条记录，其中异常 5 条。",
    });
    expect(out).toHaveLength(0);
  });
});

describe("verifyNumericConsistency - L2 自洽求和", () => {
  it("分项求和等于合计 → 不报", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "华东: 420\n华北: 310\n华南: 280\n其它: 190\n合计: 1200",
    });
    expect(out).toHaveLength(0);
  });

  it("分项求和不等于合计 → 报不一致", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "华东: 420\n华北: 310\n华南: 280\n合计: 800",
    });
    // 420+310+280 = 1010 ≠ 800
    expect(out.some((m) => m.includes("1010") && m.includes("800"))).toBe(true);
  });

  it("无合计声明时跳过", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "华东: 420\n华北: 310",
    });
    expect(out).toHaveLength(0);
  });

  it("定时预警正文含日期/时间、合计与当前数量同值 → 不误报（实测每期多跑一轮回灌的根因）", () => {
    const realAlert = [
      "[NORMAL]",
      "- 时间窗口：2026-12-24 10:00 至 2026-12-24 11:00（Asia/Shanghai）",
      "- 当前数量：16（2026-12-24 10:00 为 3，2026-12-24 11:00 为 13），计数完整",
      "- 阈值：超过 300；合计 16，未破线",
      "- 名称：印度客服对话量预警。状态：已启用。频率：每 10 分钟执行一次。",
    ].join("\n");
    expect(verifyNumericConsistency({ evidence: "共 16 条", answer: realAlert })).toHaveLength(0);
  });

  it("斜杠/点分日期同样不当分项", () => {
    const out = verifyNumericConsistency({
      evidence: "共 16 条",
      answer: "时间窗口：2026/12/24 至 2026.12.25\n当前数量：16\n合计 16，未破线",
    });
    expect(out).toHaveLength(0);
  });

  it("真实分项求和不等于合计仍然报", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "时间窗口：2026-12-24 10:00 至 11:00\n华东: 420\n华北: 310\n华南: 280\n合计: 800",
    });
    expect(out.some((m) => m.includes("1010") && m.includes("800"))).toBe(true);
  });
});

describe("verifyNumericConsistency - L3 Markdown 表格求和", () => {
  it("表格明细求和等于合计 → 不报", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "| 地区 | 新增用户 |\n|---|---|\n| 华东 | 420 |\n| 华北 | 310 |\n| 华南 | 280 |\n| 合计 | 1010 |",
    });
    expect(out).toHaveLength(0);
  });

  it("表格明细求和不等于合计 → 报不一致（不重复计入 L2）", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "| 地区 | 新增用户 |\n|---|---|\n| 华东 | 420 |\n| 华北 | 310 |\n| 华南 | 280 |\n| 合计 | 800 |",
    });
    expect(out.filter((m) => m.includes("1010") && m.includes("800"))).toHaveLength(1);
  });

  it("含千分位逗号的金额表同样校验", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "| 渠道 | 金额 |\n|---|---|\n| A | 1,200 |\n| B | 300 |\n| 合计 | 1,500 |",
    });
    expect(out).toHaveLength(0);
  });

  it("合计行有多个整数单元格（口径歧义）→ 跳过不误判", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "| 地区 | 用户 | 订单 |\n|---|---|---|\n| 华东 | 420 | 10 |\n| 合计 | 800 | 10 |",
    });
    expect(out).toHaveLength(0);
  });

  it("年份列 / 百分比列 / 非整数明细不混进求和", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "| 年份 | 地区 | 占比 |\n|---|---|---|\n| 2026 | 华东 | 60% |\n| 2025 | 华北 | 40% |\n| 合计 | — | 100% |",
    });
    expect(out).toHaveLength(0);
  });

  it("表格与散文分项混排：各自独立校验，不跨通道重复计数", () => {
    const out = verifyNumericConsistency({
      evidence: "",
      answer: "华东: 420\n华北: 310\n合计: 730\n\n| 渠道 | 金额 |\n|---|---|\n| A | 100 |\n| B | 200 |\n| 合计 | 300 |",
    });
    expect(out).toHaveLength(0);
  });
});

describe("buildNumericHint", () => {
  it("包裹数据块并带首尾提示", () => {
    const hint = buildNumericHint("- 测试条目");
    expect(hint).toContain("数值校验发现");
    expect(hint).toContain("- 测试条目");
    expect(hint).toContain("不要复述本提示");
  });
});
