import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import "./chat-code.css";
import type { UiLocale } from "./ui-locale";
import { repairTables } from "./md-tables";

const md = new MarkdownIt({
  html: true,
  linkify: true,
  breaks: true,
  highlight: highlightCode,
});

/**
 * 代码块语法高亮（highlight.js，同步执行——契合本模块同步渲染 + 缓存架构）。
 * 注：shiki 是 2025+ 主流（VS Code 级高亮），但它是异步的，需把 renderChatMarkdown 改成 async 并重写缓存，
 * 代价过大，故不采用；highlight.js 的 common 子集已覆盖 BI 场景常见语言（sql/json/bash/js/ts/py…）。
 */
function highlightCode(str: string, lang: string): string {
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(str, { language: lang, ignoreIllegals: true }).value;
    } catch {
      /* 落到自动识别 */
    }
  }
  try {
    return hljs.highlightAuto(str).value;
  } catch {
    return ""; // 交给 markdown-it 默认转义，不影响内容正确性
  }
}

const defaultLinkOpen =
  md.renderer.rules.link_open ||
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet("target", "_blank");
  tokens[idx].attrSet("rel", "noopener noreferrer");
  return defaultLinkOpen(tokens, idx, options, env, self);
};

/**
 * 这里是渲染**模型输出**的最后一道防线：内容可能来自抓取回来的网页，不能当可信输入。
 * 富文本里的行内排版样式要保留（折叠块、表格、Markdown 注入都依赖它），但能用来劫持页面的
 * CSS 必须拦掉——`position:fixed + inset:0 + z-index` 就能铺一层假 UI 做钓鱼 overlay。
 * 所以按**属性白名单**逐条过滤声明，而不是整体放行整个 style。
 */
const SAFE_STYLE_PROPS = new Set([
  "color", "background", "background-color", "opacity",
  "font", "font-family", "font-size", "font-weight", "font-style",
  "text-align", "text-decoration", "text-indent", "line-height", "letter-spacing", "white-space",
  "vertical-align", "word-break", "overflow-wrap", "float", "clear",
  "width", "max-width", "height", "max-height",
  "border", "border-color", "border-width", "border-style", "border-radius", "border-collapse",
  "padding", "padding-left", "padding-right", "margin", "margin-left", "margin-right",
]);

/**
 * 按白名单重写一整条 style：只保留安全声明，整条为空就干脆去掉这个属性。
 * 注意钩子必须挂在 `afterSanitizeAttributes` 上——`uponSanitizeAttribute` 只处理「本来要被丢掉」
 * 的属性，而 `style` 在 DOMPurify 的白名单里，改 `attrValue` 根本不会被调用（实测确认过）。
 */
function filterStyleDeclarations(raw: string): string {
  return raw
    .split(";")
    .map((decl) => decl.trim())
    .filter(Boolean)
    .filter((decl) => {
      const colon = decl.indexOf(":");
      if (colon <= 0) return false;
      const prop = decl.slice(0, colon).trim().toLowerCase();
      const value = decl.slice(colon + 1).trim().toLowerCase();
      if (!SAFE_STYLE_PROPS.has(prop)) return false;
      // 白名单属性仍可能在值里夹带危险内容：url() / javascript: / expression() / 转义
      return !/url\(|javascript:|expression\(|\\/.test(value);
    })
    .join("; ");
}

/** 最小元素接口，便于无 DOM 环境对链接加固做单测。 */
export interface AnchorAttributesHost {
  tagName?: string;
  nodeName?: string;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

/**
 * P3：给净化后的外链补 target="_blank" + rel="noopener noreferrer"，防反向 Tabnabbing。
 * markdown 链接已由 link_open 规则加固；原始 HTML <a> 经 html:true + DOMPurify 透传时不会自动补 rel，
 * 故在 afterSanitizeAttributes 里统一兜底。只补不删，保留 nofollow 等更严格的既有 token。
 */
export function hardenAnchorRel(el: AnchorAttributesHost): void {
  const tag = (el.tagName || el.nodeName || "").toUpperCase();
  if (tag !== "A" || !el.hasAttribute("href")) return;
  const href = el.getAttribute("href") || "";
  const external = /^(?:https?:|ftp:|mailto:|\/\/)/i.test(href) || el.getAttribute("target") === "_blank";
  if (!external) return;
  el.setAttribute("target", "_blank");
  const tokens = (el.getAttribute("rel") || "").split(/\s+/).filter(Boolean).map((t) => t.toLowerCase());
  for (const needed of ["noopener", "noreferrer"]) {
    if (!tokens.includes(needed)) tokens.push(needed);
  }
  el.setAttribute("rel", tokens.join(" "));
}

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  const el = node as unknown as AnchorAttributesHost & Element | null;
  if (!el || typeof el.hasAttribute !== "function") return;
  hardenAnchorRel(el);
  if (!el.hasAttribute("style")) return;
  const kept = filterStyleDeclarations(el.getAttribute("style") || "");
  if (kept) el.setAttribute("style", kept);
  else el.removeAttribute("style");
});

/** 超过该行的表格默认折叠（与 history.ts 上下文表格折叠阈值一致），避免长表占满首屏。 */
const LONG_TABLE_ROWS = 12;

/**
 * 折叠块标题：渲染层生成、会直接显示给用户，必须跟随界面语言。
 * （模型正文里的中文属于内容本身，不做翻译；这里只处理我们注入的 UI 文案。）
 */
const FOLD_LABELS: Record<UiLocale, { tools: string; longTable: (rows: number) => string }> = {
  zh: {
    tools: "工具执行明细（已在工具步骤中展示）",
    longTable: (rows) => `完整数据表（${rows} 行，点击展开）`,
  },
  en: {
    tools: "Tool trace (already shown in the tool steps)",
    longTable: (rows) => `Full table (${rows} rows, click to expand)`,
  },
  "pt-BR": {
    tools: "Detalhes da execução (já exibidos nas etapas de ferramentas)",
    longTable: (rows) => `Tabela completa (${rows} linhas, clique para expandir)`,
  },
  hi: {
    tools: "टूल निष्पादन विवरण (टूल चरणों में दिखाया गया)",
    longTable: (rows) => `पूरी तालिका (${rows} पंक्तियाँ, विस्तार के लिए क्लिक करें)`,
  },
};

/**
 * 前端渲染后处理：把不应占据首屏的内部内容折叠起来、把渲染不出来的产物摘掉（纯展示层，不动模型输出）。
 *  1) [本轮已执行的工具] 段——模型把内部工具轨迹回显进回答，而工具步骤气泡已单独展示过，这里默认收起；
 *  2) 超长数据表——明细表行数过多时默认收起，汇总/短表保持展开；
 *  3) 破图占位符——图片指向不可解析的地址时摘掉（见下面 pass 3 的说明）。
 */
function foldAgentBlocks(html: string, locale: UiLocale): string {
  if (typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const body = doc.body;
  const labels = FOLD_LABELS[locale];

  // 标题层级下沉：模型在气泡里写 `#`/`##` 会被渲染成 h1/h2，与整页唯一的 <h1>（助手名）撞车，
  // 还会出现「h1 之后直接 h3」的跳级（WCAG 1.3.1 / 2.4.6）。整页标题已是 h1，
  // 这里把气泡内所有标题统一降一级（h1→h2 … h5→h6，h6 封顶），让文档大纲只剩一个 h1、
  // 气泡内容从 h2 起、相对层级不丢、也不产生跳级。
  for (const h of Array.from(body.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
    const level = Number(h.tagName.charAt(1));
    if (level >= 6) continue;
    const nh = doc.createElement("h" + (level + 1));
    if (h.className) nh.className = h.className;
    if (h.id) nh.id = h.id;
    while (h.firstChild) nh.appendChild(h.firstChild);
    h.parentNode!.replaceChild(nh, h);
  }

  // 1) [本轮已执行的工具] 段落 + 其后连续的列表（工具调用清单）整体收起。
  const heads = Array.from(body.querySelectorAll("p, h1, h2, h3, h4, h5, h6"));
  for (const h of heads) {
    const txt = (h.textContent || "").trim();
    if (txt !== "[本轮已执行的工具]" && txt !== "本轮已执行的工具") continue;
    const details = doc.createElement("details");
    details.className = "agent-tool-trace";
    const summary = doc.createElement("summary");
    summary.textContent = labels.tools;
    details.appendChild(summary);
    const nodes: Node[] = [h];
    let sib = h.nextElementSibling;
    while (sib && (sib.tagName === "UL" || sib.tagName === "OL")) {
      nodes.push(sib);
      sib = sib.nextElementSibling;
    }
    h.parentNode!.insertBefore(details, h);
    for (const n of nodes) details.appendChild(n);
  }

  // 2) 超长表格收起（保留汇总/短表展开）。
  const wrappers = Array.from(body.querySelectorAll(".table-wrapper"));
  for (const w of wrappers) {
    const table = w.querySelector("table");
    if (!table) continue;
    const rowCount = table.querySelectorAll("tbody tr").length || table.querySelectorAll("tr").length;
    if (rowCount <= LONG_TABLE_ROWS) continue;
    const details = doc.createElement("details");
    details.className = "agent-long-table";
    const summary = doc.createElement("summary");
    summary.textContent = labels.longTable(rowCount);
    w.parentNode!.insertBefore(details, w);
    details.appendChild(summary);
    details.appendChild(w);
  }

  // 3) 破图占位符摘掉：图片目标不是可解析的图片地址（模型用 `![标题](chart)` 这类占位符假装出图——
  //    图根本没出，只是正文里留了一行 Markdown 图片语法），浏览器会按相对 URL 去请求 → 404，
  //    留给用户的是一个破图图标：比「没有图」更糟，它看起来像图挂了而不是没出图。
  //    这类占位符不是内容（alt 是图标题、没有图就没有意义），直接摘掉；服务端同口径护栏见
  //    chat.ts 的 unresolvableImageTargets（渲染层是历史消息的最后一道防线）。
  for (const img of Array.from(body.querySelectorAll("img"))) {
    const src = (img.getAttribute("src") || "").trim();
    if (/^(?:https?:|data:|\/\/)/i.test(src)) continue;
    img.remove();
  }

  // 表格可访问性：MarkdownIt 渲染出的 <th> 默认不带 scope，列数一多读屏只会逐格念、
  // 分不清「这一格属于哪一列」，WCAG 1.3.1 要求表头与单元格建立关联。
  // 表头行在 thead 的给 scope=col，tbody 内若出现行表头（th）给 scope=row。
  body.querySelectorAll("table thead th").forEach((th) => th.setAttribute("scope", "col"));
  body.querySelectorAll("table tbody th").forEach((th) => th.setAttribute("scope", "row"));

  return body.innerHTML;
}

// 缓存上限：切换会话时旧气泡会被卸载、新气泡重挂载，缓存里同时存在多个会话的气泡正文。
// 原来 80 项一到就 clear()，两个大会话来回切会反复清空重渲染整批气泡；改成超出后淘汰最早一项。
// 另设累计字符预算：key 是全文原文、value 是 sanitize 后的 HTML，极端长正文（消息体上限 8MB）下
// 单条就可能占几 MB，光靠条数上限挡不住内存膨胀，超预算时同样从头淘汰。
const MD_CACHE_MAX = 400;
const MD_CACHE_CHARS = 2_000_000;
const mdCache = new Map<string, string>();
let mdCacheChars = 0;

export function renderChatMarkdown(text: string, locale: UiLocale = "zh"): string {
  // 以全文为键：截断首尾会忽略中间内容，导致「长度相等 + 首尾相同但中间不同」两段文本命中同一键、返回陈旧渲染。
  // 缓存上限 80 项，键长无所谓；带上语言：同一段正文在不同语言下折叠块标题不同。
  const key = `${locale}\u0000${text}`;
  const hit = mdCache.get(key);
  if (hit) return hit;
  const raw = md.render(repairTables(text))
    .replace(/<table>/g, '<div class="table-wrapper"><table>')
    .replace(/<\/table>/g, "</table></div>");
  const folded = foldAgentBlocks(raw, locale);
  const html = DOMPurify.sanitize(folded, {
    ALLOWED_TAGS: [
      "p","br","hr","strong","em","b","i","s","del","ins","u","sup","sub","mark",
      "h1","h2","h3","h4","h5","h6",
      "ul","ol","li","dl","dt","dd",
      "blockquote","pre","code","kbd","samp",
      "table","thead","tbody","tfoot","tr","th","td","colgroup","col",
      "div","span","details","summary",
      "a","img",
    ],
    ALLOWED_ATTR: ["href","src","alt","title","class","style","target","rel","width","height","align","id","name","type","start","colspan","rowspan","scope"],
    ALLOW_DATA_ATTR: false,
    FORCE_BODY: true,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|ftp|mailto):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  });
  const cost = key.length + html.length;
  while (
    mdCache.size >= MD_CACHE_MAX ||
    (mdCacheChars + cost > MD_CACHE_CHARS && mdCache.size > 0)
  ) {
    const oldest = mdCache.keys().next().value;
    if (oldest === undefined) break;
    mdCacheChars -= (oldest as string).length + (mdCache.get(oldest as string)?.length ?? 0);
    mdCache.delete(oldest as string);
  }
  mdCache.set(key, html);
  mdCacheChars += cost;
  return html;
}
