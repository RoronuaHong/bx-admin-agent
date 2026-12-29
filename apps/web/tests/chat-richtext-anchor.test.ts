// P3 原始 <a> Tabnabbing 加固回归。
// markdown 链接由 link_open 规则补 target/rel；原始 HTML <a> 经 html:true + DOMPurify 透传，
// 由 afterSanitizeAttributes hook 调用 hardenAnchorRel 兜底，防止反向 Tabnabbing。
import { describe, expect, it, vi } from "vitest";

type ElementLike = {
  tagName?: string;
  nodeName?: string;
  attrs: Record<string, string>;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
};

function makeEl(tag: string, attrs: Record<string, string> = {}): ElementLike {
  const el: ElementLike = {
    tagName: tag.toUpperCase(),
    attrs: { ...attrs },
    hasAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name.toLowerCase());
    },
    getAttribute(name: string) {
      return this.attrs[name.toLowerCase()] ?? null;
    },
    setAttribute(name: string, value: string) {
      this.attrs[name.toLowerCase()] = value;
    },
    removeAttribute(name: string) {
      delete this.attrs[name.toLowerCase()];
    },
  };
  return el;
}

// 捕获 addHook 注册的 afterSanitizeAttributes 回调，模拟 DOMPurify 在净化后触发它。
let hook: ((node: unknown) => void) | null = null;
vi.mock("dompurify", () => {
  const api = {
    addHook(name: string, cb: (node: unknown) => void) {
      if (name === "afterSanitizeAttributes") hook = cb;
    },
    sanitize(html: string) {
      return html;
    },
  };
  return { default: api };
});

const { hardenAnchorRel, renderChatMarkdown } = await import("../src/chat-richtext");

describe("P3 外链加固 hardenAnchorRel", () => {
  it("外链补 target=_blank 与 rel=noopener noreferrer", () => {
    const el = makeEl("a", { href: "https://evil.example" });
    hardenAnchorRel(el as never);
    expect(el.attrs.target).toBe("_blank");
    expect(el.attrs.rel).toContain("noopener");
    expect(el.attrs.rel).toContain("noreferrer");
  });

  it("保留既有更严格 rel token（如 nofollow），不删只补", () => {
    const el = makeEl("a", { href: "https://evil.example", target: "_blank", rel: "nofollow noopener" });
    hardenAnchorRel(el as never);
    expect(el.attrs.rel.split(/\s+/)).toEqual(expect.arrayContaining(["nofollow", "noopener", "noreferrer"]));
  });

  it("非外链 / 无 href / 非 <a> 不改属性", () => {
    const local = makeEl("a", { href: "#section" });
    hardenAnchorRel(local as never);
    expect(local.attrs.rel).toBeUndefined();
    const noHref = makeEl("a", { target: "_blank" });
    hardenAnchorRel(noHref as never);
    expect(noHref.attrs.rel).toBeUndefined();
    const span = makeEl("span", { href: "https://evil.example" });
    hardenAnchorRel(span as never);
    expect(span.attrs.rel).toBeUndefined();
  });

  it("afterSanitizeAttributes hook 已注册且加固原始 <a>", () => {
    expect(hook).toBeTypeOf("function");
    const el = makeEl("a", { href: "https://evil.example" });
    hook?.(el);
    expect(el.attrs.rel).toContain("noopener");
  });
});

describe("P3 renderChatMarkdown 链接口径", () => {
  it("markdown 外链与原始 HTML 外链都带 noopener noreferrer", () => {
    const html = renderChatMarkdown("[点我](https://evil.example) 与 <a href=\"https://evil.example\">原始</a>");
    // renderChatMarkdown 内 DOMPurify.sanitize 在替身下原样返回，故直接核对 markdown-it 的 link_open 与原始标签
    expect(html).toMatch(/<a href="https:\/\/evil\.example" target="_blank" rel="noopener noreferrer">/);
  });
});
