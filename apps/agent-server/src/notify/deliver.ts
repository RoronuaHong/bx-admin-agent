// 结果投递：把定时任务的收束结果推到企业 IM（钉钉 / 飞书 / 企业微信机器人）。
//
// 只做两件事：① 把 Agent 产出的 Markdown 排版成 IM 能可靠显示的文本；② 按平台协议发一条消息。
// 平台差异全部收在这里：载荷形状、加签算法、成功判定（钉钉/企业微信 errcode / 飞书 code）、关键词安全设置。
//
// ⚠️ 只在文档形状上实现，未对真实机器人做过端到端实测（本机没有有效 webhook）。
//    因此对外提供「测试发送」端点：配完通道先自己发一条，别等任务到点才发现配错。
import { createHmac } from "node:crypto";
import { hostAllowed, hostOf, type NotifyChannel } from "./channels.js";
import {
  alertNextRunAt,
  decideAlertDelivery,
  parseAlertMarker,
  pickNotifyPolicy,
  type AlertMarker,
  type ScheduleAlertState,
  type ScheduleNotifyPolicy,
  type SchedulePurpose,
} from "../schedule-alert.js";
import { garbledTextReason, nextRunAtOf, nextRunOf } from "../schedules.js";
import { stripUserFacingToolTrace } from "../history.js";
/** 「打开对话」链接：群里人人都能点，只带对话 id，不带设备身份。 */
function openChatUrl(origin: string, path: string, conversationId: string): string {
  return `${origin}${path}?conv=${encodeURIComponent(conversationId)}`;
}

/** 正文预算（字符）：钉钉 markdown 硬限约 20000 字节、飞书约 30KB，这里留足余量。 */
const MAX_BODY_CHARS = 3500;
/** 单次请求超时：投递是旁路，不能把调度 tick 拖住。 */
const REQUEST_TIMEOUT_MS = 8000;
/** 消息里最多几个按钮（平台按钮数量有限，且太多反而没人点）。 */
const MAX_LINKS = 3;
/** Markdown 表格在 IM 里最多折几行（钉钉/飞书都不渲染真表格，只能折成「列=值」）。 */
const MAX_TABLE_ROWS = 8;
/** 单块图表数据最多几行：推送正文有总预算，图多时按「每张几行」摊，不能让一张图吃掉整条消息。 */
const MAX_CHART_ROWS = 6;
/** 非表格形态的图表数据（层级 / 点边结构）原样预览的字符上限：不做猜测式排版，只给可核对的片段。 */
const MAX_CHART_PREVIEW_CHARS = 300;

export interface DeliveryLink {
  title: string;
  url: string;
}

/**
 * 投递时附带的图表数据（结构取自渲染契约 ChartSpec，这里只声明用到的字段，避免与渲染层耦合）。
 * IM 两端都只认文本：图推不过去，但图里的数字是这一期的结论依据，必须一并送到。
 */
export interface DeliveryChart {
  title?: string;
  chartType?: string;
  data: unknown;
}

export interface DeliveryMessage {
  title: string;
  body: string;
  links?: DeliveryLink[];
}

export interface DeliveryOutcome {
  channelId: string;
  label: string;
  ok: boolean;
  error?: string;
}

export interface DeliverySummary {
  at: number;
  /** 全部通道都成功才为 true（无通道时为 false，调用方按「未投递」处理）。 */
  ok: boolean;
  sent: number;
  error?: string;
  results: DeliveryOutcome[];
}

export type DeliveryLang = "zh" | "en" | "pt" | "hi";

interface LangPack {
  ok: string;
  fail: string;
  alert: string;
  recovered: string;
  /** 预警启用后第一期：不论是否破线都要发。 */
  started: string;
  /** 周期报告创建后的第一期。 */
  startedReport: string;
  /** 预警启动确认。放在结论前面，不进模型原文（避免被「钉钉」过滤删掉）。 */
  armedNote: string;
  /** 周期报告的启动确认：之后每期都推，不能写成「仅异常」。 */
  armedNoteReport: string;
  /** 手动「重启」后第一期：状态行写成「已重启」，与首次启用区分。 */
  restarted: string;
  /** 周期报告手动重启后第一期。 */
  restartedReport: string;
  /** 预警手动重启确认：说明这是点「重启」触发的，不是首次启用。 */
  restartNote: string;
  /** 周期报告手动重启确认。 */
  restartNoteReport: string;
  task: string;
  /** 任务名本身已不可读时的标题，避免把「??????」再推出去。 */
  unnamed: string;
  status: string;
  /** 千问办公执行记录里的「触发方式」。 */
  trigger: string;
  triggerSchedule: string;
  triggerManual: string;
  triggerWake: string;
  /** 千问办公执行记录里的「执行耗时」。 */
  elapsed: string;
  at: string;
  open: string;
  /** 下次预警 / 下次执行的标签。数据预警要在印度时间、北京时间两个时区都显示。 */
  nextWarn: string;
  /** 非预警任务的下次执行标签（与 nextWarn 区分语义）。 */
  nextRun: string;
  empty: string;
  /** 预警检查没跑完时的结论，替代空正文。 */
  checkIncomplete: string;
  /** 预警连续多期取不到数据：检查本身失效，不是「一切正常」。 */
  staleChecks: (count: number) => string;
  /** 从连续无数据恢复取数：说明为什么这一期在「仅异常时推送」下仍然发出来。 */
  dataResumedNote: (count: number) => string;
  /** 状态行文案：从无数据恢复到有数据。 */
  dataResumed: string;
  /** 正文只有协议标记、没有一句话时补的说明（指引要求计数不完整时只写 [NO_DATA]）。 */
  bareMarker: Record<AlertMarker, string>;
  /** 无标题图表的小标题（通用显示词，与业务无关）。 */
  chart: string;
  /** 图表数据区的标题：IM 渲染不了图，这里明确告诉收件人下面是图里的数字。 */
  chartSection: (count: number) => string;
  rows: (total: number, shown: number) => string;
  truncated: string;
  /** 任务被手动暂停（不再自动执行）。 */
  paused: string;
  /** 任务被手动启用 / 恢复（开始按频率自动执行）。 */
  resumed: string;
}

/** 投递文案的四种语言（通用显示词缀，与业务无关）。 */
const LANGS: Record<DeliveryLang, LangPack> = {
  zh: {
    ok: "成功",
    fail: "失败",
    alert: "异常",
    recovered: "已恢复",
    started: "预警已启动",
    startedReport: "任务已启动",
    armedNote:
      "预警已启动。这条消息用来确认通知群能收到。\n\n" +
      "本次检查结果在下面。之后只在异常，或从无数据恢复取数时推送；正常和无数据不推。连续两期恢复正常会再通知一次。",
    armedNoteReport:
      "定时任务已启动。这条消息用来确认通知群能收到。\n\n" +
      "本次结果在下面。之后每次执行都会推送。",
    restarted: "预警已重启",
    restartedReport: "任务已重启",
    restartNote:
      "预警已重启。这是手动点「重启」按钮触发的确认，不是首次启用。\n\n" +
      "本次检查结果在下面。之后只在异常，或从无数据恢复取数时推送；正常和无数据不推。",
    restartNoteReport:
      "定时任务已重启。这是手动点「重启」按钮触发的确认，不是首次启用。\n\n" +
      "本次结果在下面。之后每次执行都会推送。",
    task: "任务",
    unnamed: "定时任务",
    status: "状态",
    trigger: "触发",
    triggerSchedule: "定时触发",
    triggerManual: "手动执行",
    triggerWake: "事件唤醒",
    elapsed: "耗时",
    at: "时间",
    open: "打开对话",
    nextWarn: "下次预警",
    nextRun: "下次执行",
    empty: "（本次未产出内容）",
  /** 预警检查没跑完：不把空结论当成业务结果。原因留在任务对话里。 */
  checkIncomplete: "这次检查没有完成，没有下结论。原因在对应的任务对话里。",
    staleChecks: (count) => `已连续 ${count} 期没有取到可核对的数据，这条预警目前起不到监控作用。请检查数据源或指令，原因在对应的任务对话里。`,
    dataResumed: "已恢复取数",
    dataResumedNote: (count) => `此前连续 ${count} 期没有取到可核对的数据，现已恢复取数。以下为本次检查结果。`,
    bareMarker: {
      NO_DATA: "这次没有取到完整的数据，没有判断是否破线。原因在对应的任务对话里。",
      SPIKE: "按任务指令判定为异常。详情在对应的任务对话里。",
      NORMAL: "本次检查未破线。",
    },
    chart: "图表",
    chartSection: (count) => `本次图表数据（${count} 张，图见对话）：`,
    rows: (total, shown) => `（表格共 ${total} 行，此处仅列前 ${shown} 行）`,
    truncated: "（内容过长已截断，完整结果见对话）",
    paused: "已暂停",
    resumed: "已启用",
  },
  en: {
    ok: "Success",
    fail: "Failed",
    alert: "Alert",
    recovered: "Recovered",
    started: "Alert armed",
    startedReport: "Task started",
    armedNote:
      "This alert is now on. This message confirms the notification channel works.\n\n" +
      "The check result is below. Later messages go out only on alert or when data collection resumes after no-data runs; normal and no-data stay quiet. Two normal checks in a row send one recovery note.",
    armedNoteReport:
      "This scheduled task is now on. This message confirms the notification channel works.\n\n" +
      "This run's result is below. Later runs are pushed every time.",
    restarted: "Alert restarted",
    restartedReport: "Task restarted",
    restartNote:
      "This alert was restarted. This is the confirmation from a manual “Restart” click, not first enablement.\n\n" +
      "The check result is below. Later messages go out only on alert or when data collection resumes after no-data runs; normal and no-data stay quiet.",
    restartNoteReport:
      "This scheduled task was restarted. This is the confirmation from a manual “Restart” click, not first enablement.\n\n" +
      "This run's result is below. Later runs are pushed every time.",
    task: "Task",
    unnamed: "Scheduled task",
    status: "Status",
    trigger: "Trigger",
    triggerSchedule: "Scheduled",
    triggerManual: "Run now",
    triggerWake: "Wake",
    elapsed: "Duration",
    at: "Time",
    open: "Open chat",
    nextWarn: "Next alert",
    nextRun: "Next run",
    empty: "(no output this run)",
    checkIncomplete: "This check did not finish, so there is no conclusion. The reason is in the task chat.",
    staleChecks: (count) =>
      `No verifiable data for ${count} runs in a row, so this alert is not monitoring anything right now. Check the data source or the instruction; details are in the task chat.`,
    dataResumed: "Data resumed",
    dataResumedNote: (count) =>
      `No verifiable data for ${count} runs in a row; data collection has resumed. This run's result is below.`,
    bareMarker: {
      NO_DATA: "No complete data this run, so there is no verdict on the threshold. The reason is in the task chat.",
      SPIKE: "Flagged as an anomaly under the task instruction. Details are in the task chat.",
      NORMAL: "This check did not cross the threshold.",
    },
    chart: "Chart",
    chartSection: (count) => `Chart data (${count}; charts live in the chat):`,
    rows: (total, shown) => `(table has ${total} rows; showing first ${shown})`,
    truncated: "(truncated; see the chat for the full result)",
    paused: "Paused",
    resumed: "Enabled",
  },
  pt: {
    ok: "Sucesso",
    fail: "Falhou",
    alert: "Alerta",
    recovered: "Recuperado",
    started: "Alerta ativado",
    startedReport: "Tarefa iniciada",
    armedNote:
      "O alerta está ativo. Esta mensagem confirma que o canal de notificação recebe.\n\n" +
      "O resultado desta verificação está abaixo. Depois disso, só anomalias ou a retomada de dados após execuções sem dados são enviadas; normal e sem dados ficam em silêncio. Duas verificações normais seguidas enviam uma recuperação.",
    armedNoteReport:
      "A tarefa agendada está ativa. Esta mensagem confirma que o canal recebe.\n\n" +
      "O resultado desta execução está abaixo. As próximas execuções são enviadas sempre.",
    restarted: "Alerta reiniciado",
    restartedReport: "Tarefa reiniciada",
    restartNote:
      "O alerta foi reiniciado. Esta é a confirmação de um clique manual em “Reiniciar”, não da primeira ativação.\n\n" +
      "O resultado desta verificação está abaixo. Depois disso, só anomalias ou a retomada de dados após execuções sem dados são enviadas; normal e sem dados ficam em silêncio.",
    restartNoteReport:
      "A tarefa agendada foi reiniciada. Esta é a confirmação de um clique manual em “Reiniciar”, não da primeira ativação.\n\n" +
      "O resultado desta execução está abaixo. As próximas execuções são enviadas sempre.",
    task: "Tarefa",
    unnamed: "Tarefa agendada",
    status: "Status",
    trigger: "Disparo",
    triggerSchedule: "Agendado",
    triggerManual: "Manual",
    triggerWake: "Evento",
    elapsed: "Duração",
    at: "Hora",
    open: "Abrir conversa",
    nextWarn: "Próximo alerta",
    nextRun: "Próxima execução",
    empty: "(sem saída nesta execução)",
    checkIncomplete: "Esta verificação não terminou, por isso não há conclusão. O motivo está na conversa da tarefa.",
    staleChecks: (count) =>
      `Sem dados verificáveis há ${count} execuções seguidas; este alerta não está monitorando nada agora. Verifique a fonte de dados ou a instrução; detalhes na conversa da tarefa.`,
    dataResumed: "Dados retomados",
    dataResumedNote: (count) =>
      `Sem dados verificáveis nas ${count} execuções anteriores; a coleta de dados foi retomada. Resultado desta verificação abaixo.`,
    bareMarker: {
      NO_DATA: "Não houve dados completos nesta execução, por isso não há veredito sobre o limite. O motivo está na conversa da tarefa.",
      SPIKE: "Marcado como anomalia conforme a instrução da tarefa. Detalhes na conversa da tarefa.",
      NORMAL: "Esta verificação não ultrapassou o limite.",
    },
    chart: "Gráfico",
    chartSection: (count) => `Dados dos gráficos (${count}; os gráficos ficam na conversa):`,
    rows: (total, shown) => `(tabela com ${total} linhas; mostrando as primeiras ${shown})`,
    truncated: "(truncado; veja a conversa para o resultado completo)",
    paused: "Pausada",
    resumed: "Ativada",
  },
  hi: {
    ok: "सफल",
    fail: "विफल",
    alert: "अलर्ट",
    recovered: "बहाल",
    started: "अलर्ट चालू",
    startedReport: "कार्य चालू",
    armedNote:
      "अलर्ट चालू हो गया है। यह संदेश पुष्टि करता है कि सूचना चैनल पहुँच रहा है।\n\n" +
      "इस जाँच का परिणाम नीचे है। आगे केवल असामान्य पर या बिना डेटा के बाद डेटा फिर मिलने पर सूचना जाएगी; सामान्य और बिना डेटा चुप रहेंगे। लगातार दो सामान्य जाँच पर एक बहाली सूचना जाएगी।",
    armedNoteReport:
      "यह निर्धारित कार्य चालू है। यह संदेश पुष्टि करता है कि सूचना चैनल पहुँच रहा है।\n\n" +
      "इस बार का परिणाम नीचे है। आगे हर बार परिणाम भेजा जाएगा।",
    restarted: "अलर्ट पुनः चालू",
    restartedReport: "कार्य पुनः चालू",
    restartNote:
      "अलर्ट पुनः चालू किया गया। यह मैनुअल “पुनः आरंभ” क्लिक की पुष्टि है, पहली बार चालू करने की नहीं।\n\n" +
      "इस जाँच का परिणाम नीचे है। आगे केवल असामान्य पर या बिना डेटा के बाद डेटा फिर मिलने पर सूचना जाएगी; सामान्य और बिना डेटा चुप रहेंगे।",
    restartNoteReport:
      "यह निर्धारित कार्य पुनः चालू किया गया। यह मैनुअल “पुनः आरंभ” क्लिक की पुष्टि है, पहली बार चालू करने की नहीं।\n\n" +
      "इस बार का परिणाम नीचे है। आगे हर बार परिणाम भेजा जाएगा।",
    task: "कार्य",
    unnamed: "अनुसूचित कार्य",
    status: "स्थिति",
    trigger: "ट्रिगर",
    triggerSchedule: "निर्धारित",
    triggerManual: "मैनुअल",
    triggerWake: "वेक",
    elapsed: "अवधि",
    at: "समय",
    open: "चैट खोलें",
    nextWarn: "अगला अलर्ट",
    nextRun: "अगला रन",
    empty: "(इस बार कोई आउटपुट नहीं)",
    checkIncomplete: "यह जाँच पूरी नहीं हुई, इसलिए कोई निष्कर्ष नहीं है। कारण कार्य की बातचीत में है।",
    staleChecks: (count) =>
      `लगातार ${count} बार जाँच योग्य डेटा नहीं मिला, इसलिए यह अलर्ट अभी कुछ भी मॉनिटर नहीं कर रहा। डेटा स्रोत या निर्देश जाँचें; विवरण कार्य की बातचीत में है।`,
    dataResumed: "डेटा फिर मिला",
    dataResumedNote: (count) =>
      `पिछली ${count} जाँचों में जाँच योग्य डेटा नहीं मिला; अब डेटा फिर मिलना शुरू हो गया है। इस जाँच का परिणाम नीचे है।`,
    bareMarker: {
      NO_DATA: "इस बार पूरा डेटा नहीं मिला, इसलिए सीमा पर कोई निष्कर्ष नहीं है। कारण कार्य की बातचीत में है।",
      SPIKE: "कार्य के निर्देश के अनुसार असामान्य माना गया। विवरण कार्य की बातचीत में है।",
      NORMAL: "इस जाँच में सीमा पार नहीं हुई।",
    },
    chart: "चार्ट",
    chartSection: (count) => `चार्ट डेटा (${count}; चार्ट चैट में हैं):`,
    rows: (total, shown) => `(तालिका में ${total} पंक्तियाँ; पहली ${shown} दिखाई गईं)`,
    truncated: "(काट दिया गया; पूरा परिणाम चैट में देखें)",
    paused: "रोकी गई",
    resumed: "सक्षम",
  },
};

/** 语言标签只按前缀识别（zh / en / pt-BR / hi），认不出按中文。 */
export function deliveryLangOf(locale?: string): DeliveryLang {
  const key = String(locale || "").trim().toLowerCase();
  if (key.startsWith("en")) return "en";
  if (key.startsWith("pt")) return "pt";
  if (key.startsWith("hi")) return "hi";
  return "zh";
}

function isTableRow(line: string): boolean {
  return /^\s*\|.*\|\s*$/.test(line);
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

/**
 * 把整块 Markdown 表格折成 IM 友好文本。
 * 钉钉 markdown 与飞书 lark_md **都不渲染真表格**——原样发过去是一堆竖线乱码，
 * 所以逐行折成「列=值」列表，超出的行数如实注明（不发假表格，也不假装全量）。
 */
function tableToLines(block: string[][], lang: LangPack): string[] {
  const header = block[0] || [];
  const rows = block.slice(1).filter((cells) => !isSeparatorRow(cells));
  const cols = header.map((h, i) => ({ title: h || `#${i + 1}`, index: i }));
  const shown = rows.slice(0, MAX_TABLE_ROWS);
  const lines = shown.map(
    (cells) =>
      `• ${cols
        .map((c) => `${c.title}=${cells[c.index] ?? ""}`)
        .filter((pair) => !pair.endsWith("="))
        .join("；")}`,
  );
  if (rows.length > shown.length) lines.push(lang.rows(rows.length, shown.length));
  return lines;
}

/** 行对象数组 → 「k=v」对（空值不落，避免 IM 里出现一串 `x=`）。 */
function rowToPairs(item: Record<string, unknown>): string {
  return Object.entries(item)
    .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "")
    .map(([key, value]) => `${key}=${typeof value === "object" ? JSON.stringify(value) : String(value)}`)
    .join("；");
}

/** 图表数据是否为「行对象数组」（可逐行折成文本）；层级 / 点边结构返回 null，不做猜测式排版。 */
function tabularData(data: unknown): Array<Record<string, unknown>> | null {
  if (!Array.isArray(data) || !data.length) return null;
  return data.every((item) => item && typeof item === "object" && !Array.isArray(item))
    ? (data as Array<Record<string, unknown>>)
    : null;
}

/**
 * 图表折成 IM 文本。
 * 图本身推不过去（两端都不渲染图），但图里那几行数字经常就是这一期的全部结论——
 * 只推一句「以上为完整监测结果」等于没推，所以把数据逐行附上，超出部分如实注明。
 */
export function chartToLines(chart: DeliveryChart, lang: LangPack | DeliveryLang = "zh"): string[] {
  const pack = typeof lang === "string" ? LANGS[lang] : lang;
  const title = String(chart.title || "").trim() || pack.chart;
  const rows = tabularData(chart.data);
  const lines = [`### ${title}`];
  if (!rows) {
    // 非表格形态：原样给一段紧凑预览（宁可难看，也不编造排版）
    const preview = JSON.stringify(chart.data ?? null);
    lines.push(
      `• ${preview.slice(0, MAX_CHART_PREVIEW_CHARS)}${preview.length > MAX_CHART_PREVIEW_CHARS ? "…" : ""}`,
    );
    return lines;
  }
  const shown = rows.slice(0, MAX_CHART_ROWS);
  for (const row of shown) lines.push(`• ${rowToPairs(row)}`);
  if (rows.length > shown.length) lines.push(pack.rows(rows.length, shown.length));
  return lines;
}

/** 正文总预算收敛：表格 + 图表都折完后再裁一次，避免叠加后超出平台上限被拒收。 */
function clampBody(body: string, pack: LangPack): string {
  if (body.length <= MAX_BODY_CHARS) return body;
  return `${body.slice(0, MAX_BODY_CHARS)}\n\n${pack.truncated}`;
}

/**
 * 对话里的协议标记只给引擎认。群消息用收件人语言的标识：
 * 异常 = 破线，正常 = 未破线，警告 = 没取到完整计数。
 */
const ALERT_MARK_ZH: Record<string, string> = {
  SPIKE: "异常",
  NORMAL: "正常",
  NO_DATA: "警告",
};

/** 钉钉 markdown 认 `<font color=#RRGGBB>`。圆点是图标，字色跟图标走。 */
const ALERT_BADGE_ZH: Record<string, string> = {
  异常: `<font color=#E5484D>🔴 异常</font>`,
  正常: `<font color=#2F9E44>🟢 正常</font>`,
  警告: `<font color=#F5C518>🟡 警告</font>`,
  已恢复: `<font color=#2F9E44>🟢 已恢复</font>`,
  已恢复取数: `<font color=#2F9E44>🟢 已恢复取数</font>`,
  预警已启动: `<font color=#4F7CFF>🔵 预警已启动</font>`,
  任务已启动: `<font color=#4F7CFF>🔵 任务已启动</font>`,
  预警已重启: `<font color=#F5A623>🟠 预警已重启</font>`,
  任务已重启: `<font color=#F5A623>🟠 任务已重启</font>`,
};

export function alertBadgeZh(label: string): string {
  return ALERT_BADGE_ZH[label] || label;
}

function presentAlertMarks(text: string, lang: DeliveryLang): string {
  return text.replace(/\[(SPIKE|NORMAL|NO_DATA)\]/gi, (_, raw: string) => {
    const key = String(raw).toUpperCase();
    if (lang === "zh") return alertBadgeZh(ALERT_MARK_ZH[key] || key);
    return `【${key}】`;
  });
}

/**
 * 群消息不复述工具字段。模型若把 complete / raw_rows 写进结论，这里改成中文；
 * 关于「能不能发钉钉」的自述整行丢掉——推不推由引擎决定，不是结论的一部分。
 */
function polishZhAlert(text: string): string {
  const replaced = text
    .replace(/（工具返回）/g, "")
    .replace(/（工具标注时区\s*Asia\/Shanghai）/g, "（上海）")
    .replace(/Asia\/Shanghai/g, "上海")
    .replace(/\bcomplete\s*:\s*true\b/gi, "计数完整")
    .replace(/\bcomplete\s*:\s*false\b/gi, "计数不完整")
    .replace(/\braw_rows\b/gi, "原始条数")
    .replace(/\bunique\b/gi, "去重条数")
    .replace(/\babove\b/gi, "超过")
    .replace(/\bover_count\b/gi, "破线桶数")
    .replace(/\*\/(\d+)/g, "每 $1 分钟");
  return replaced
    .split(/\r?\n/)
    .filter((line) => !/钉钉群|推送能力|无法确认能否直接|群消息发送/.test(line))
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 钉钉 / 飞书 markdown 会把 `_` 当斜体、把 `[词]` 当链接起点。
 * 全角替换只影响 IM 文本，不改对话里的原文。
 */
function neutralizeImMarkdown(text: string, lang: DeliveryLang): string {
  const marked = lang === "zh" ? polishZhAlert(presentAlertMarks(text, lang)) : presentAlertMarks(text, lang);
  return marked.replace(/_/g, "＿");
}

/** Markdown → IM 文本：去掉工具轨迹、躲开平台 markdown 误解析、表格折行、超长截断。 */
export function formatForIm(text: string, lang: LangPack | DeliveryLang = "zh"): string {
  const pack = typeof lang === "string" ? LANGS[lang] : lang;
  const deliveryLang: DeliveryLang =
    typeof lang === "string"
      ? lang
      : ((Object.keys(LANGS) as DeliveryLang[]).find((key) => LANGS[key] === pack) ?? "zh");
  const lines = stripUserFacingToolTrace(text).split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!isTableRow(lines[i])) {
      out.push(lines[i]);
      continue;
    }
    const block: string[][] = [];
    while (i < lines.length && isTableRow(lines[i])) {
      block.push(splitRow(lines[i]));
      i += 1;
    }
    i -= 1;
    out.push(...tableToLines(block, pack));
  }
  const merged = neutralizeImMarkdown(out.join("\n").replace(/\n{3,}/g, "\n\n").trim(), deliveryLang);
  if (merged.length <= MAX_BODY_CHARS) return merged;
  return `${merged.slice(0, MAX_BODY_CHARS)}\n\n${pack.truncated}`;
}

/** 钉钉加签：`base64(HMAC-SHA256(secret, timestamp + "\n" + secret))`，结果需 URL 编码。 */
export function dingtalkSign(secret: string, timestamp: number): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}\n${secret}`, "utf-8").digest("base64");
  return encodeURIComponent(digest);
}

/** 飞书加签：拼接串本身当密钥、待签数据为空字符串（与钉钉不是同一个算法）。 */
export function feishuSign(secret: string, timestamp: number): string {
  return createHmac("sha256", `${timestamp}\n${secret}`).update("").digest("base64");
}

/** 关键词安全设置：正文/标题必须含该词，否则平台静默拒收（HTTP 200 + errcode 310000）。 */
function applyKeyword(text: string, keyword?: string, _singleLine = false): string {
  const kw = (keyword || "").trim();
  if (!kw || text.includes(kw)) return text;
  // 贴在最后一行末尾，不要单独成段。单独一行会被当成结论（实测钉钉卡片末尾多出一个关键词）。
  const trimmed = text.replace(/\s+$/, "");
  return trimmed ? `${trimmed} ${kw}` : kw;
}

function dingtalkRequest(
  channel: NotifyChannel,
  title: string,
  body: string,
  links: DeliveryLink[],
  timestamp: number,
): { url: string; payload: unknown } {
  const url = new URL(channel.webhook);
  if (channel.secret) {
    url.searchParams.set("timestamp", String(timestamp));
    url.searchParams.set("sign", dingtalkSign(channel.secret, timestamp));
  }
  // 有链接走整体跳转 actionCard：底部一个「打开对话」按钮 + 正文末尾一条纯文本链接（兜底）。
  // singleURL 只用标准 http(s) 链接：钉钉机器人 actionCard 的 singleURL 只稳定支持 http(s)，
  // 早年用的 `dingtalk://dingtalkclient/page/link?url=…&pc_slide=true` 在不少客户端点了没反应
  // （侧边栏空白、无任何跳转），正是「打开对话显示不出来」的根因。换成 http(s) 后，PC 与移动端都会
  // 在钉钉内嵌浏览器打开，可正常加载页面。正文末尾再附一条同样链接，防个别客户端不认 singleURL 按钮。
  // 无链接才退回纯 markdown。历史上 actionCard 在部分客户端会把中文按错误编码显示成乱码，但本服务发送时
  // 已显式 charset=utf-8 + 字节级 Content-Length（见 sendToChannel），乱码前提已堵，按钮卡片可放心用。
  if (links.length) {
    const target = links[0].url.slice(0, 500);
    const linkLine = `\n\n[${links[0].title.slice(0, 20)}](${target})`;
    const payload = {
      msgtype: "actionCard",
      actionCard: {
        title: title.slice(0, 100),
        text: (body.slice(0, 17000) + linkLine).slice(0, 18000),
        singleTitle: links[0].title.slice(0, 20),
        singleURL: target,
      },
    };
    return { url: url.toString(), payload };
  }
  const payload = {
    msgtype: "markdown",
    markdown: {
      title: title.slice(0, 100),
      text: body.slice(0, 18000),
    },
  };
  return { url: url.toString(), payload };
}

function feishuRequest(
  channel: NotifyChannel,
  title: string,
  body: string,
  links: DeliveryLink[],
  timestamp: number,
): { url: string; payload: unknown } {
  // 统一走交互卡片：飞书纯文本消息不解析 Markdown，卡片才能保留标题/加粗/列表，也能挂按钮。
  const card: Record<string, unknown> = {
    config: { wide_screen_mode: true },
    header: { title: { tag: "plain_text", content: title.slice(0, 100) } },
    elements: [{ tag: "div", text: { tag: "lark_md", content: body.slice(0, 18000) } }],
  };
  if (links.length) {
    card.elements = [
      ...(card.elements as unknown[]),
      {
        tag: "action",
        actions: links.map((link) => ({
          tag: "button",
          text: { tag: "plain_text", content: link.title.slice(0, 20) },
          url: link.url.slice(0, 500),
          type: "primary",
        })),
      },
    ];
  }
  const payload: Record<string, unknown> = { msg_type: "interactive", card };
  if (channel.secret) {
    payload.timestamp = String(timestamp);
    payload.sign = feishuSign(channel.secret, timestamp);
  }
  return { url: channel.webhook, payload };
}

/**
 * 企业微信群机器人：只认 markdown / text 两种消息（没有卡片、没有按钮），
 * 按钮（打开对话）折成文内 markdown 链接；不支持加签（安全设置只有 webhook 里的 key），secret 忽略。
 * markdown content 上限 4096 字节（中文约 1300 字）：通用正文预算之后这里再按平台收紧，超长截断不整条拒收。
 */
function wecomRequest(
  channel: NotifyChannel,
  title: string,
  body: string,
  links: DeliveryLink[],
): { url: string; payload: unknown } {
  const budget = 1200;
  let content = `## ${title.slice(0, 100)}\n\n${body}`;
  if (content.length > budget) {
    content = `${content.slice(0, budget)}…`;
  } else if (links.length) {
    const tail = `\n\n${links
      .map((link) => `[${link.title.slice(0, 20)}](${link.url.slice(0, 500)})`)
      .join("  ")}`;
    if (content.length + tail.length <= budget) content += tail;
  }
  return { url: channel.webhook, payload: { msgtype: "markdown", markdown: { content } } };
}

/** 发一条消息到单个通道；失败抛错（由 deliverToChannels 收敛成结果，不让投递失败影响任务状态）。 */
export async function sendToChannel(
  channel: NotifyChannel,
  message: DeliveryMessage,
  opts: { fetchImpl?: typeof fetch; now?: number } = {},
): Promise<void> {
  const doFetch = opts.fetchImpl || fetch;
  const timestamp = opts.now ?? Date.now();
  const links = (message.links || []).slice(0, MAX_LINKS);
  const title = applyKeyword(message.title, channel.keyword, true);
  const body = applyKeyword(message.body, channel.keyword);
  const request =
    channel.kind === "feishu"
      ? feishuRequest(channel, title, body, links, timestamp)
      : channel.kind === "wecom"
        ? wecomRequest(channel, title, body, links)
        : dingtalkRequest(channel, title, body, links, timestamp);

  // 出站前按**当前**白名单复核：通道文件可能被带外改动/旧版本写入过宽域名，
  // 只在 upsert 时校验不足以挡住投递时刻的 SSRF / 数据外发。
  const host = hostOf(request.url);
  if (!host || !hostAllowed(host)) {
    throw new Error(`通知目标域名不在允许列表：${host || request.url}`);
  }
  const rawBody = Buffer.from(JSON.stringify(request.payload), "utf8");
  const res = await doFetch(request.url, {
    method: "POST",
    // 显式 UTF-8 字节 + Content-Length：缺省 charset 时部分网关按 GBK/latin1 解，中文变成乱码。
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(rawBody.length),
    },
    body: rawBody,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`${channel.kind} http ${res.status}: ${raw.slice(0, 200)}`);
  let data: { errcode?: number; errmsg?: string; code?: number; msg?: string } = {};
  try {
    data = JSON.parse(raw) as typeof data;
  } catch {
    /* 自建网关可能回非 JSON */
  }
  // 平台判定：钉钉/企业微信 errcode / 飞书 code，非 0 即拒收（HTTP 200 也会带错误码）。
  const code = channel.kind === "feishu" ? data.code : data.errcode;
  if (code !== undefined && Number(code) !== 0) {
    const reason = channel.kind === "feishu" ? data.msg : data.errmsg;
    throw new Error(`${channel.kind} 拒收 code=${code} ${reason || ""}`.trim());
  }
}

/** 并行投递到多个通道，逐个记录成败（一条通道挂掉不影响其它通道）。 */
export async function deliverToChannels(
  channels: NotifyChannel[],
  message: DeliveryMessage,
  opts: { fetchImpl?: typeof fetch; now?: number } = {},
): Promise<DeliverySummary> {
  const at = opts.now ?? Date.now();
  const results = await Promise.all(
    channels.map(async (channel): Promise<DeliveryOutcome> => {
      try {
        await sendToChannel(channel, message, opts);
        return { channelId: channel.id, label: channel.label, ok: true };
      } catch (err) {
        const error = String((err as Error)?.message || err).slice(0, 200);
        console.warn(`[notify] 投递失败 ${channel.kind}/${channel.id}：${error}`);
        return { channelId: channel.id, label: channel.label, ok: false, error };
      }
    }),
  );
  const sent = results.filter((r) => r.ok).length;
  const failures = results.filter((r) => !r.ok);
  return {
    at,
    ok: results.length > 0 && failures.length === 0,
    sent,
    ...(failures.length ? { error: failures.map((f) => `${f.label}: ${f.error}`).join("; ") } : {}),
    results,
  };
}

export type ScheduleDeliveryTrigger = "schedule" | "manual" | "wake";

export interface ScheduleDeliveryInput {
  name?: string;
  prompt: string;
  status: "success" | "failed" | "alert" | "recovered" | "started" | "restarted" | "data_resumed";
  /** 启用后的第一期：正文前附启动说明。破线时状态仍是异常，避免把告警写成普通启动。 */
  armed?: boolean;
  /** 由「重启」按钮触发：正文前附重启说明，状态写成「已重启」，与普通启动确认区分。 */
  restart?: boolean;
  text: string;
  conversationId: string;
  webOrigin?: string;
  locale?: string;
  /** 结果所在对话的路由（缺省 /chat）；由前端路由决定，服务端不猜。 */
  chatPath?: string;
  /** 本轮产出的图表数据：IM 渲染不了图，折成文本一并推送（图本身只在对话里看）。 */
  charts?: DeliveryChart[];
  /** 千问办公执行记录：定时触发 / 手动执行 / 事件唤醒。 */
  trigger?: ScheduleDeliveryTrigger;
  /** 从开跑到收尾的毫秒数。 */
  durationMs?: number;
  /** 展示用时间；缺省为组装时刻。测试可传入固定值。 */
  at?: number;
  /** 下次预警 / 下次执行的时刻；传入则在记录里用业务时区 + 北京双时区显示。 */
  nextRunAt?: number;
  /** 任务业务时区（IANA），如 Asia/Kolkata。决定主时区标签；缺省回落北京。 */
  timeZone?: string;
  /** 任务用途；alert 用「下次预警」、其余用「下次执行」。 */
  purpose?: SchedulePurpose;
  /**
   * 预警执行失败：正文改成「检查没有完成」，不用空结论冒充业务结果。
   * 周期报告的失败仍用原文。模型状态码错误不用这个，改走 modelStatus。
   */
  checkIncomplete?: boolean;
  /** 预警已连续这么多期 NO_DATA：正文改成「检查失效」说明。 */
  staleChecks?: number;
  /** 此前连续 N 期无数据、本期恢复取数：正文前附「已恢复取数」说明。 */
  dataResumedFrom?: number;
  /** 全部模型都返回 402 / 429 / 500 / 502 / 503 / 504 时，状态行和标题用状态码，正文用具体原因。 */
  modelStatus?: string;
}

/** 耗时写成收件人读得懂的短句。不足 1 秒按 1 秒计，避免推成「0 秒」。 */
function formatElapsed(ms: number, lang: DeliveryLang): string {
  const sec = Math.max(1, Math.round(Math.max(0, ms) / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (lang === "zh") {
    if (sec < 60) return `${sec} 秒`;
    if (min < 60) return rem ? `${min} 分 ${rem} 秒` : `${min} 分`;
    return `${Math.floor(min / 60)} 小时 ${min % 60} 分`;
  }
  if (lang === "pt") {
    if (sec < 60) return `${sec} s`;
    if (min < 60) return rem ? `${min} min ${rem} s` : `${min} min`;
    return `${Math.floor(min / 60)} h ${min % 60} min`;
  }
  if (sec < 60) return `${sec}s`;
  if (min < 60) return rem ? `${min}m ${rem}s` : `${min}m`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

/** 标记换成徽标后正文就只剩一个「警告」，收件人看不出发生了什么。 */
function withBareMarkerNote(raw: string, formatted: string, pack: LangPack): string {
  const match = stripUserFacingToolTrace(raw).trim().match(/^\[(SPIKE|NORMAL|NO_DATA)\]$/i);
  if (!match) return formatted;
  return `${formatted}\n\n${pack.bareMarker[match[1]!.toUpperCase() as AlertMarker]}`;
}

/**
 * 组装定时任务的结果通知。
 * 结论在前（CodeBuddy 的 summary / 千问的任务会话结果），记录在后。
 * 记录项之间用空行隔开：钉钉 markdown 会把单个换行折成同一行，
 * 「任务 / 状态 / 时间」会粘成一长串。
 */
export function buildScheduleDelivery(input: ScheduleDeliveryInput): DeliveryMessage {
  const lang = deliveryLangOf(input.locale);
  const pack = LANGS[lang];
  const readableLabel = (text: string | undefined): string => {
    const t = String(text || "").trim();
    if (!t || garbledTextReason(t)) return "";
    return t;
  };
  const name = (readableLabel(input.name) || readableLabel(input.prompt) || pack.unnamed).slice(0, 40);
  const reportArm = input.purpose === "report";
  const statusText =
    input.modelStatus
      ? input.modelStatus
      : input.status === "failed"
      ? pack.fail
      : input.status === "alert"
      ? pack.alert
      : input.status === "recovered"
      ? pack.recovered
      : input.status === "data_resumed"
      ? pack.dataResumed
      : input.status === "started"
      ? reportArm
        ? pack.startedReport
        : pack.started
      : input.status === "restarted"
      ? reportArm
        ? pack.restartedReport
        : pack.restarted
      : pack.ok;
  const triggerText =
    input.trigger === "manual"
      ? pack.triggerManual
      : input.trigger === "wake"
        ? pack.triggerWake
        : input.trigger === "schedule"
          ? pack.triggerSchedule
          : "";
  const charts = (input.charts || []).filter((chart) => chart && chart.data !== undefined);
  const chartBlock = charts.length
    ? [pack.chartSection(charts.length), ...charts.flatMap((chart) => chartToLines(chart, pack))].join("\n\n")
    : "";
  const conclusion = input.staleChecks
    ? pack.staleChecks(input.staleChecks)
    : input.checkIncomplete
    ? pack.checkIncomplete
    : input.text.trim()
      ? withBareMarkerNote(input.text, formatForIm(input.text, pack), pack)
      : pack.empty;
  // 任务名放最前，并用一级标题加大（钉钉 markdown 不认 font size，# 是能变大的写法）。
  const taskHeading = `# **${pack.task}：${name}**`;
  const record = [
    `${pack.status}：${lang === "zh" ? alertBadgeZh(statusText) : statusText}`,
    ...(triggerText ? [`${pack.trigger}：${triggerText}`] : []),
    `${pack.at}：${formatDualZoneClock(input.at ?? Date.now(), lang, input.timeZone)}`,
    ...(input.nextRunAt !== undefined
      ? [
          `${(input.purpose === "alert" ? pack.nextWarn : pack.nextRun)}：${formatDualZoneClock(
            input.nextRunAt,
            lang,
            input.timeZone,
          )}`,
        ]
      : []),
    ...(input.durationMs !== undefined && input.durationMs >= 0
      ? [`${pack.elapsed}：${formatElapsed(input.durationMs, lang)}`]
      : []),
  ];
  const armedNote =
    input.restart
      ? reportArm
        ? pack.restartNoteReport
        : pack.restartNote
      : input.armed || input.status === "started"
      ? reportArm
        ? pack.armedNoteReport
        : pack.armedNote
      : "";
  const resumedFrom =
    input.dataResumedFrom && input.dataResumedFrom > 0 ? input.dataResumedFrom : input.status === "data_resumed" ? 1 : 0;
  const resumedNote = resumedFrom ? pack.dataResumedNote(resumedFrom) : "";
  const body = clampBody(
    [taskHeading, ...(armedNote ? [armedNote] : []), ...(resumedNote ? [resumedNote] : []), conclusion, ...(chartBlock ? [chartBlock] : []), ...record].join("\n\n"),
    pack,
  );
  const origin = (input.webOrigin || "").trim().replace(/\/+$/, "");
  // 没配 WEB_ORIGIN 就不给按钮：宁可少一个按钮，也不要拼一个点不开的地址。
  const links: DeliveryLink[] = origin
    ? [
        {
          title: pack.open,
          url: openChatUrl(origin, input.chatPath || "/chat", input.conversationId),
        },
      ]
    : [];
  const titleTrigger = triggerText ? `${triggerText} · ` : "";
  return { title: `${name} · ${titleTrigger}${statusText}`, body, ...(links.length ? { links } : {}) };
}

/** 编辑保存后推到群里的配置摘要。只写已保存的字段，不解析指令里的业务阈值。 */
const CONFIG_LABELS: Record<
  DeliveryLang,
  {
    updated: string;
    purpose: string;
    alert: string;
    report: string;
    notify: string;
    onAlert: string;
    always: string;
    freq: string;
    sink: string;
    same: string;
    fresh: string;
    tools: string;
    content: string;
    unset: string;
    everyMin: (n: string) => string;
    hourly: string;
    once: string;
  }
> = {
  zh: {
    updated: "配置已更新",
    purpose: "用途",
    alert: "数据预警",
    report: "周期报告",
    notify: "通知",
    onAlert: "仅异常时推送",
    always: "每期都推送",
    freq: "频率",
    sink: "结果落点",
    same: "同一会话",
    fresh: "每期新会话",
    tools: "工具",
    content: "任务内容",
    unset: "未设置",
    everyMin: (n) => `每 ${n} 分钟执行一次`,
    hourly: "每小时执行一次",
    once: "一次性",
  },
  en: {
    updated: "Settings updated",
    purpose: "Purpose",
    alert: "Alert",
    report: "Report",
    notify: "Notify",
    onAlert: "Only on alert",
    always: "Every run",
    freq: "Schedule",
    sink: "Results",
    same: "Same chat",
    fresh: "New chat each run",
    tools: "Tools",
    content: "Instructions",
    unset: "Not set",
    everyMin: (n) => `Every ${n} minutes`,
    hourly: "Every hour",
    once: "One time",
  },
  pt: {
    updated: "Configuração atualizada",
    purpose: "Uso",
    alert: "Alerta",
    report: "Relatório",
    notify: "Aviso",
    onAlert: "Só em anomalia",
    always: "Sempre",
    freq: "Frequência",
    sink: "Resultados",
    same: "Mesma conversa",
    fresh: "Nova conversa",
    tools: "Ferramentas",
    content: "Instruções",
    unset: "Não definido",
    everyMin: (n) => `A cada ${n} minutos`,
    hourly: "A cada hora",
    once: "Uma vez",
  },
  hi: {
    updated: "सेटिंग बदली",
    purpose: "उद्देश्य",
    alert: "अलर्ट",
    report: "रिपोर्ट",
    notify: "सूचना",
    onAlert: "केवल असामान्य पर",
    always: "हर बार",
    freq: "आवृत्ति",
    sink: "परिणाम",
    same: "वही बातचीत",
    fresh: "हर बार नई बातचीत",
    tools: "उपकरण",
    content: "निर्देश",
    unset: "सेट नहीं",
    everyMin: (n) => `हर ${n} मिनट`,
    hourly: "हर घंटे",
    once: "एक बार",
  },
};

export interface ScheduleConfigSnapshot {
  name?: string;
  prompt: string;
  cron?: string;
  onceAt?: number;
  notifyPolicy?: string;
  purpose?: string;
  runMode?: string;
  mcpServers?: string[];
  skills?: string[];
  locale?: string;
  conversationId?: string;
  webOrigin?: string;
}

function configListKey(values?: string[]): string {
  return [...(values || [])].map((item) => item.trim()).filter(Boolean).sort().join("\n");
}

function configScalar(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

function configText(value: unknown): string {
  return configScalar(value).replace(/\r\n/g, "\n").trim();
}

/** 保存前后这些字段有变化才推配置通知。未读数、启用开关、换行符不算。 */
export function scheduleConfigChanged(prev: ScheduleConfigSnapshot, next: ScheduleConfigSnapshot): boolean {
  if (configText(prev.name) !== configText(next.name)) return true;
  if (configText(prev.prompt) !== configText(next.prompt)) return true;
  if (configScalar(prev.cron) !== configScalar(next.cron)) return true;
  if (configScalar(prev.onceAt) !== configScalar(next.onceAt)) return true;
  if (configScalar(prev.notifyPolicy) !== configScalar(next.notifyPolicy)) return true;
  if (configScalar(prev.purpose) !== configScalar(next.purpose)) return true;
  if ((prev.runMode || "new") !== (next.runMode || "new")) return true;
  if (configListKey(prev.mcpServers) !== configListKey(next.mcpServers)) return true;
  if (configListKey(prev.skills) !== configListKey(next.skills)) return true;
  return false;
}

export function describeScheduleTiming(
  input: { cron?: string; onceAt?: number },
  lang: DeliveryLang,
): string {
  const pack = CONFIG_LABELS[lang];
  if (input.onceAt) {
    const when = new Date(input.onceAt).toLocaleString(lang === "zh" ? "zh-CN" : lang, { hour12: false });
    return `${pack.once} ${when}`;
  }
  const cron = String(input.cron || "").trim().replace(/\s+/g, " ");
  const every = cron.match(/^\*\/(\d+) \* \* \* \*$/);
  if (every) return pack.everyMin(every[1]!);
  if (cron === "0 * * * *") return pack.hourly;
  return cron || pack.unset;
}

/**
 * 给模型看的下次执行时刻。
 * 正在跑的这一期，库里的 nextRunAt 还是「这一档」（跑完才推进）。
 * 若它已经不晚于 now，按 cron 另算下一档，避免把当前这一期说成下次。
 * 告警还没解除时，下一档按 alertNextRunAt 收紧（名义间隔的一半，不低于 5 分钟），
 * 不能报成下一档 cron 整点——那一拍引擎并不会用。
 */
export function upcomingScheduleRunAt(
  schedule: {
    enabled?: boolean;
    cron?: string;
    onceAt?: number;
    nextRunAt?: number;
    purpose?: SchedulePurpose;
    firing?: boolean;
    marker?: AlertMarker | null;
  },
  now = Date.now(),
): number | undefined {
  if (schedule.enabled === false) return undefined;
  if (schedule.onceAt !== undefined) return schedule.onceAt > now ? schedule.onceAt : undefined;
  if (schedule.nextRunAt !== undefined && schedule.nextRunAt > now) return schedule.nextRunAt;
  const cron = String(schedule.cron || "").trim();
  const hot = schedule.purpose === "alert" && (schedule.marker === "SPIKE" || schedule.firing === true);
  if (hot && cron) {
    const tight = alertNextRunAt({
      cron,
      finishedAt: now,
      purpose: "alert",
      firing: schedule.firing === true,
      marker: schedule.marker ?? null,
      cronNext: nextRunOf,
    });
    if (tight !== undefined && tight > now) return tight;
  }
  const next = nextRunAtOf(schedule, new Date(now));
  return next !== undefined && next > now ? next : undefined;
}

function formatRunClock(at: number, lang: DeliveryLang): string {
  return new Date(at).toLocaleString(lang === "zh" ? "zh-CN" : lang, { hour12: false });
}

/**
 * 数据预警要在两个业务时区都把钟点写出来：印度（IST，UTC+5:30）与北京（CST，UTC+8）。
 * 用显式 IANA 时区，不依赖服务器本地时区——否则部署在 UTC 机器上会把北京写成 UTC。
 * 两个时区都按收件人语言渲染（仅中文用「印度时间 / 北京时间」这类标签）。
 */
const BEIJING_TZ = "Asia/Shanghai";

function dlLocale(lang: DeliveryLang): string {
  return lang === "zh" ? "zh-CN" : lang === "en" ? "en-US" : lang === "pt" ? "pt-BR" : "hi-IN";
}

function clockInZone(at: number, tz: string, lang: DeliveryLang): string {
  return new Date(at).toLocaleString(dlLocale(lang), { timeZone: tz, hour12: false });
}

/**
 * 业务时区 → 给收件人看的标签。印度预警显示「印度时间」、巴西显示「巴西时间」、北京显示「北京时间」；
 * 未知时区退化为城市名（IANA 最后一段，下划线转空格）。新增业务地区只需在此补一张表。
 */
const ZONE_LABELS: Record<string, Record<DeliveryLang, string>> = {
  "Asia/Kolkata": { zh: "印度时间", en: "India", pt: "Índia", hi: "भारत" },
  "Asia/Shanghai": { zh: "北京时间", en: "Beijing", pt: "Pequim", hi: "बीजिंग" },
  "America/Sao_Paulo": { zh: "巴西时间", en: "Brazil", pt: "Brasil", hi: "ब्राज़ील" },
};

function businessZoneLabel(tz: string, lang: DeliveryLang): string {
  const hit = ZONE_LABELS[tz]?.[lang];
  if (hit) return hit;
  const city = tz.split("/").pop()?.replace(/_/g, " ") ?? tz;
  return lang === "zh" ? `${city}时间` : city;
}

/**
 * 一个时刻的双时区写法：主时区取任务自身的业务时区（businessTz），副时区固定北京（运营参考时区）。
 * 业务时区本就是北京时不重复；业务时区缺失则整体回落北京时，保证至少有时区可读。
 * 这样印度预警自动得到「印度时间 … / 北京时间 …」，巴西任务得到「巴西时间 … / 北京时间 …」。
 */
export function formatDualZoneClock(at: number, lang: DeliveryLang = "zh", businessTz?: string): string {
  const bizTz = businessTz || BEIJING_TZ;
  const biz = `${businessZoneLabel(bizTz, lang)} ${clockInZone(at, bizTz, lang)}`;
  if (bizTz === BEIJING_TZ) return biz;
  return `${biz} / ${businessZoneLabel(BEIJING_TZ, lang)} ${clockInZone(at, BEIJING_TZ, lang)}`;
}

/** list_schedules 的一行。频率是中文原文，不把 cron 交给模型换算。 */
export function formatScheduleListLine(
  schedule: {
    id: string;
    name?: string;
    prompt: string;
    enabled?: boolean;
    cron?: string;
    onceAt?: number;
    nextRunAt?: number;
    lastStatus?: string;
    locale?: string;
    purpose?: SchedulePurpose;
    alertState?: ScheduleAlertState;
    lastMarker?: AlertMarker | null;
  },
  now = Date.now(),
): string {
  const lang = deliveryLangOf(schedule.locale);
  const freq = describeScheduleTiming(schedule, lang);
  const name = schedule.name || schedule.prompt.slice(0, 20);
  const status = schedule.enabled === false ? "已暂停" : "已启用";
  const nextAt = upcomingScheduleRunAt(
    {
      ...schedule,
      firing: schedule.alertState?.firing === true,
      marker: schedule.lastMarker ?? null,
    },
    now,
  );
  return (
    `- ${schedule.id}｜${name}｜${status}｜频率：${freq}` +
    (nextAt ? `｜下次：${formatRunClock(nextAt, lang)}` : "") +
    (schedule.lastStatus ? `｜上次：${schedule.lastStatus}` : "")
  );
}

export const SCHEDULE_LIST_FREQUENCY_RULE =
  "频率和下次执行以每一行的「频率」「下次」为准。禁止把 cron 自行换算成中文，禁止把别的任务的频率安到这一行，禁止沿用对话历史里的旧频率。";

type ScheduleStatusInput = {
  name?: string;
  prompt: string;
  enabled?: boolean;
  cron?: string;
  onceAt?: number;
  nextRunAt?: number;
  locale?: string;
  purpose?: SchedulePurpose;
  firing?: boolean;
  marker?: AlertMarker | null;
  /** 业务时区（IANA）；决定主时区标签，缺省回落北京。 */
  timeZone?: string;
};

/** 给用户看的配置原句。来自已保存的任务，不从工具结果或历史回复推断。 */
export function scheduleStatusSentence(schedule: ScheduleStatusInput, now = Date.now()): string {
  const lang = deliveryLangOf(schedule.locale);
  const freq = describeScheduleTiming(schedule, lang);
  const name = (schedule.name || schedule.prompt.slice(0, 24) || "定时任务").trim();
  const status = schedule.enabled === false ? "已暂停" : "已启用";
  const nextAt = upcomingScheduleRunAt(schedule, now);
  const hot = schedule.purpose === "alert" && (schedule.marker === "SPIKE" || schedule.firing === true);
  const cronOnly = schedule.cron ? nextRunOf(schedule.cron, new Date(now)) : undefined;
  const tightened = Boolean(hot && nextAt !== undefined && cronOnly !== undefined && nextAt + 1000 < cronOnly);
  const mins = nextAt !== undefined ? Math.max(1, Math.round((nextAt - now) / 60_000)) : 0;
  const next = nextAt
    ? tightened
      ? `下次执行：${formatDualZoneClock(nextAt, lang, schedule.timeZone)}（告警未解除，约 ${mins} 分钟后复查）。`
      : `下次执行：${formatDualZoneClock(nextAt, lang, schedule.timeZone)}。`
    : "";
  return `名称：${name}。状态：${status}。频率：${freq}。${next}`;
}

/**
 * 跑完再写「下次执行」。开跑时库里的 nextRunAt 还是这一档，按 cron 会报成下一档整点；
 * 告警未解除时引擎要等跑完才收紧，这句话必须用同一套时刻。
 */
export function finishedScheduleStatusSentence(
  schedule: ScheduleStatusInput & {
    notifyPolicy?: ScheduleNotifyPolicy;
    alertState?: ScheduleAlertState;
    lastMarker?: AlertMarker | null;
  },
  text: string,
  now = Date.now(),
): string {
  const alert = schedule.purpose === "alert";
  const parsed = alert ? parseAlertMarker(text) : null;
  const marker = alert ? (parsed ?? schedule.lastMarker ?? null) : null;
  const firing =
    alert && pickNotifyPolicy(schedule.notifyPolicy) === "on_alert"
      ? decideAlertDelivery({ marker, alertState: schedule.alertState, now }).nextState.firing === true
      : schedule.alertState?.firing === true;
  return scheduleStatusSentence(
    {
      ...schedule,
      firing: alert && firing,
      marker,
    },
    now,
  );
}

/** 任务指令在问启用、频率或下次时间时，正文里的那一句由服务端写，不交给模型。 */
export function taskAsksScheduleStatus(prompt: string): boolean {
  return /是否启用|是否已经启用|执行频率|多久执行|下次执行|预警功能/.test(prompt);
}

const SCHEDULE_STATUS_LINE = /预警是否启用|预警功能|每\s*\d+\s*分钟执行|下次执行\s*[:：]/;

/** 去掉模型自己写的启用/频率句，换上已保存配置。模型常写成「无法确认」或沿用旧的 5 分钟。 */
export function applyScheduleStatus(text: string, sentence: string): string {
  const kept = String(text || "")
    .split(/\n/)
    .filter((line) => !SCHEDULE_STATUS_LINE.test(line));
  const body = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const line = sentence.trim();
  if (!line) return body;
  if (body.includes(line)) return body;
  return body ? `${body}\n- ${line}` : `- ${line}`;
}

/** 定时运行注入系统提示的本任务配置。模型照抄，不再从 cron 或历史回复推断。 */
export function scheduleRunFacts(schedule: ScheduleStatusInput, now = Date.now()): string {
  return (
    "本任务当前配置（若指令要求说明是否启用、执行频率或下次时间，不要自己写，也不要写成无法确认；" +
    "服务端会在正文末尾附上这句。告警未解除时，附上的下次执行是跑完后的复查时刻，不是 cron 的下一档整点。" +
    "禁止换算 cron，禁止沿用本对话更早回复）：" +
    scheduleStatusSentence(schedule, now)
  );
}

/** 编辑保存后的配置通知。字段之间空行，避免钉钉把换行粘成一行。 */
export function buildScheduleConfigDelivery(input: ScheduleConfigSnapshot): DeliveryMessage {
  const lang = deliveryLangOf(input.locale);
  const pack = LANGS[lang];
  const labels = CONFIG_LABELS[lang];
  const name = (String(input.name || "").trim() || String(input.prompt || "").trim() || pack.unnamed).slice(0, 40);
  // 用途看 purpose。老数据没有 purpose 时才用通知策略回填，避免两个字段互相覆盖。
  const isAlert = input.purpose ? input.purpose === "alert" : input.notifyPolicy === "on_alert";
  const lines = [
    `# **${pack.task}：${name}**`,
    labels.updated,
    `${labels.purpose}：${isAlert ? labels.alert : labels.report}`,
    `${labels.notify}：${input.notifyPolicy === "on_alert" ? labels.onAlert : labels.always}`,
    `${labels.freq}：${describeScheduleTiming(input, lang)}`,
    `${labels.sink}：${input.runMode === "same" ? labels.same : labels.fresh}`,
  ];
  const tools = [...(input.mcpServers || []), ...(input.skills || [])].map((item) => item.trim()).filter(Boolean);
  if (tools.length) lines.push(`${labels.tools}：${tools.join("、")}`);
  // 任务内容是用户原文。不能走结论排版：那会删掉提到钉钉的行，也会把 */5 改写成「每 5 分钟」。
  const content = String(input.prompt || "")
    .replace(/\r\n/g, "\n")
    .trim()
    .replace(/_/g, "＿");
  lines.push(`${labels.content}：\n${content || labels.unset}`);
  const origin = String(input.webOrigin || "").trim().replace(/\/+$/, "");
  const links: DeliveryLink[] = origin && input.conversationId
    ? [
        {
          title: pack.open,
          url: openChatUrl(origin, "/chat", input.conversationId),
        },
      ]
    : [];
  return {
    title: `${name} · ${labels.updated}`,
    body: clampBody(lines.join("\n\n"), pack),
    ...(links.length ? { links } : {}),
  };
}

/**
 * 任务启停切换通知（暂停 / 启用）。手动改开关时单独推一条，让用户确认状态变化；
 * 与「配置更新通知」互补——配置通知只在启用任务且改了内容时发，且不覆盖启用 / 暂停本身。
 */
export function buildScheduleToggleDelivery(input: {
  name?: string;
  prompt: string;
  enabled: boolean;
  cron?: string;
  onceAt?: number;
  nextRunAt?: number;
  locale?: string;
  purpose?: SchedulePurpose;
  notifyPolicy?: ScheduleNotifyPolicy;
  /** 业务时区（IANA）；决定主时区标签，缺省回落北京。 */
  timeZone?: string;
  conversationId?: string;
  webOrigin?: string;
}): DeliveryMessage {
  const lang = deliveryLangOf(input.locale);
  const pack = LANGS[lang];
  const name = (String(input.name || "").trim() || String(input.prompt || "").trim() || pack.unnamed).slice(0, 40);
  const statusText = input.enabled ? pack.resumed : pack.paused;
  const badge = lang === "zh"
    ? input.enabled
      ? `<font color=#2F9E44>🟢 ${statusText}</font>`
      : `<font color=#E5484D>🔴 ${statusText}</font>`
    : statusText;
  const lines = [
    `# **${pack.task}：${name}**`,
    `${pack.status}：${badge}`,
  ];
  if (input.enabled) {
    const next = upcomingScheduleRunAt({ ...input, enabled: true }, Date.now());
    lines.push(
      next ? `下次执行：${formatDualZoneClock(next, lang, input.timeZone)}` : "下次执行：已按频率排期",
    );
    if (input.notifyPolicy === "on_alert") {
      lines.push("通知策略：仅异常或从无数据恢复取数时推送（正常 / 无数据不推群）。");
    }
  } else {
    lines.push("任务已暂停，不再按频率自动执行。恢复请在任务卡片重新启用。");
  }
  const content = String(input.prompt || "").replace(/\r\n/g, "\n").trim().replace(/_/g, "＿");
  if (content) lines.push(`任务内容：\n${content}`);
  const origin = String(input.webOrigin || "").trim().replace(/\/+$/, "");
  const links: DeliveryLink[] = origin && input.conversationId
    ? [
        {
          title: pack.open,
          url: openChatUrl(origin, "/chat", input.conversationId),
        },
      ]
    : [];
  return {
    title: `${name} · ${statusText}`,
    body: clampBody(lines.join("\n\n"), pack),
    ...(links.length ? { links } : {}),
  };
}
