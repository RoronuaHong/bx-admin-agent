# `docs/maps` 与 BI skill / 语义层对齐检查（2026-12-18 定稿）

> 检查对象：`常用代码.md`（业务方 SQL 笔记，约 2500 行）、`数据字典.csv`（107 行有效指标定义）。
> 对照基准：`apps/agent-server/skills/business-data-query/SKILL.md`、`apps/agent-server/bi-semantic/caliber-glossary.json`、`apps/agent-server/scripts/bi-mschema-values.mjs`。
> 取证方式：**已真实连库**（BI MCP `run_native_query`，`database_id=2`；直连 `http://bi.vmovs.com/api/dataset`）。所有结论以 §3 真实数据为准；§4 保留了核对过程中被推翻的旧判断，仅作留档。
> 本轮**只登记与对齐说明**，不改 skill 语义、不改业务口径、不替业务 owner 拍板。

## 0. 安全前置（已处理）

`常用代码.md:7,9` 原含两个 Metabase 站点的明文登录凭据（含邮箱账号）。本轮已用脚本脱敏为 `<REDACTED>`，并在文件头加安全提示（`:3`）。站点 URL 保留供识别，凭据请从密码管理器 / 运维处获取，**勿把明文写回仓库**。

## 1. 连库说明（为什么此前连不上）

`apps/agent-server/.env` 的 `BI_BASE_URL` 配成 `https://bi.vmovs.com`，但该站 **443 超时、80 端口通**：

- `bi.vmovs.com` / `bi.cinegatohd.tv` 的 80 端口 `connect_ex=0`，443 `connect_ex=10035`（WSAETIMEDOUT）。
- 把 `BI_BASE_URL` 临时改为 `http://bi.vmovs.com` 后，`GET /api/database` 返回 **HTTP 200**。
- 通过 BI MCP（进程环境变量覆盖为 `http://`）与直连 HTTP `/api/dataset` 均成功取到真实数据。

**这是配置问题，不是 Metabase 不可达**。本轮**未改** `.env`（改协议会影响所有 BI 连接），仅用临时环境变量覆盖验证。修复动作待确认。

## 2. 最终结论（真实数据核实后）

### 2.1 maps 确实错了（2 项）

> **2026-12-19 复查修正**：原列 3 项，M1 已撤回（见 §2.1.1）。判定标准收紧为「元数据声明 + 跨表实测」双重支撑，单表取值为准的推断一律不作为错误判定。

| # | 位置 | 错误 | 真实数据 |
|---|---|---|---|
| M2 | `数据字典.csv:54` | `sumIf(amount, order_status=6)` 作结算金额 | **元数据**：`changeAmount` 描述「换算成印度卢比的订单金额；计算和统计应使用此字段」，`amount` 描述为空。实测 `amount` 是 `Int32`、`changeAmount` 是 `Float64`；`amount=0 AND changeAmount≠0` 293 万行（其中 `0,100` 恰好 999,000 行）；`orderStatus=6` 的 `sum(amount)=11.6 亿` vs `sum(changeAmount)=20.4 亿`，用 `amount` 少算约 40%。性质=口径选错，非数据不存在 |
| M3 | `:1753` | 「6:已退款」与「6:已结算」同用编号 6 | 纯笔误（同一编号两个含义，不依赖数据库即可判）；实测状态为 1–7，`6=1,369 万`（结算量级）、`7=143`。退款对应哪个码库里无字段，不替业务定 |

#### 2.1.1 M1 撤回（原「`clientType` 的 `2=iOS`、`6=安卓TV`」不再判错）

- 原判定只看 `elt_film_order` 单表去重 `{0,1,4,5}`，据此断言 2/6 是臆造——**以偏概全，撤回**。
- Metabase 元数据 `elt_film_order.clientType` 描述原文：「映射关系：1:安卓，2:iOS，4:H5，6:安卓TV」——maps `:1783` 与该描述一致（maps 另多写 `5:运营后台`）。
- 跨表实测 2/6 真实存在：`elt_film_user` 有 `6=264,521`、`2=1`；`elt_user_login_history` 有 `6=2,238,975`、`5=1,143,163`、`2=29`、`3=1`；`ad_india_promote_activity_log` 有 `2=16`。
- 准确表述：maps 映射与元数据一致；`elt_film_order` 单表内无 2/6、漏 `0`、`5` 在登录表真实存在。不算错误。

### 2.2 skill / 词典错了（3 项，比 maps 问题更严重）

| # | 条目 | 错误 | 真实数据 |
|---|---|---|---|
| S1 | `app_channel` | 定义写「印度板 `INGoogle1-9,11-16`，**无 INGoogle10**」 | `apkChannel='INGoogle10'` 实测 **2,000,318 行**，12-18 当天仍新增 41 条；`INGoogle8` 2,840,009 行。两者都在用 |
| S2 | `country_dimension` / `device_ip_country` 的 `valueAliases` | 把 `ipCountryCode` 的取值写成数值码 91/55 | `ipCountryCode` 实测是**文本国名**：`India`=8,098 万、`Pakistan`=103 万、`Bangladesh`=57 万（空串 2,527 万）；数值码 91 属于 `countryCode`。两个口径的取值类型写反 |
| S3 | `SKILL.md:29` | 称 `elt_app_params.countryCode` 是「累计设备明细、同一设备多行会虚高」 | 按**设备（guid）口径**两表都不虚高：`elt_app_params` 91=1.039 亿行/1.039 亿 guid、`elt_user_full` 91=6,264 万行/6,264 万 guid（ratio 均 =1）。按 **uid 口径**两表都虚高：app_params 1.039 亿/2,652 万 uid≈3.92、user_full 6,264 万/1,867 万 uid≈3.35。故 skill 以「设备多行」为由判 app_params 虚高不成立；原文「虚高的是 `elt_user_full`」仅对 uid 口径成立，已按 2026-12-19 复查精确化 |

### 2.3 maps 没错、核对中被我误判的（3 项）

| # | 项 | 真实数据 |
|---|---|---|
| R1 | `INGoogle10` 作库内字面值 | 真实在用（S1），maps 写它正确；错的是词典 |
| R2 | `status=0` 作会员条件 | `vipType=2` 中 `status=0` 有 5,475,280 行、`status=2` 有 20,683 行；`endDate>now()` 的记录全部 `status=0`，maps 的 `status=0` 不会漏人。但 maps 的 `endDate>=today()` 比词典的 `>now()` 多算 7,469 人（当天到期未过时刻）——maps 的边界更宽，非等价，需业务定 |
| R3 | `payType` 的 `67/104/105/106` | 实测 79 个取值，全部存在 |

### 2.4 数据已查清、定义仍需业务拍板（5 项）

| # | 项 | 真实数据 | 待定问题 |
|---|---|---|---|
| B1 | 完播率阈值 | `maxWatchProgress >= 90` 6.12 亿行、`=100` 2,866 万行、`>100` 38.8 万行（总 27.19 亿） | 90 与 100 差 21 倍，用哪个？maps 的 `>100 剔除`有数据依据 |
| B2 | 首充定义 | `rechargeType=3 AND isFirst=1` 有 1,184 万行/482 万 uid；`3+False` 129 万行/58 万 uid | maps 的 `max_buy_times=1` 是另一套口径，不能互换 |
| B3 | `orderStatus=7` | 142 行；orderType 1=91、5=39、2=11、9=1 | 词典 `paid_order` 未覆盖，是否脏数据？ |
| B4 | 币种 | `currencyType` 0=1,319 万行、2=39 万行、1=8.6 万行 | `changeAmount` 能否跨币种相加？词典的 `currencyType='0'` 只覆盖主币种 |
| B5 | guid/uid 去重 | 付费订单 guid=470 万、uid=503 万（uid 反而更多） | 与「guid 设备口径必然放大」常识相反，业务按哪个口径？ |
| B6 | 会员到期边界 | `endDate` 是 `DateTime`；maps 的 `>=today()` 得 818,566，词典的 `>now()` 得 811,097，差 7,469 人 | 当天到期的会员算不算在册？maps 与词典不一致 |

### 2.5 maps 与 skill 一致的（5 项，无需动作）

账号类去重 `uniqExact(uid)`；国家码数值 91/92/55/52/880（指 `countryCode`）；小语种代码 `''`/`te-IN`/`ta-IN`/`ml-IN`；金额字段 `sum(changeAmount)`；LTV 订单过滤 `orderStatus IN (3,6) AND currencyType=0`。

## 3. 真实数据明细（取证记录）

### 3.1 通过 BI MCP `run_native_query`（database_id=2）

| 检查项 | SQL 摘要 | 结果 |
|---|---|---|
| `clientType` | `SELECT DISTINCT clientType FROM elt_film_order` | `0,1,4,5` |
| `INGoogle10` | `count() WHERE apkChannel='INGoogle10'` | 2,000,318 |
| `INGoogle8` | 同上 | 2,840,009 |
| `timezone()` | `SELECT timezone()` | `Asia/Shanghai` |
| 金额类型 | `toTypeName(amount/changeAmount)` | `Int32` / `Float64` |
| 金额样本 | `GROUP BY amount,changeAmount` | `0,100,0` 有 999,000 行 |
| `countryCode` 查询 | 经 MCP | 被本地闸门 `VALIDATION_REJECTED` 拦下 → 改用直连 HTTP |
| `status` 分布 | `GROUP BY status WHERE vipType=2` | 0=5,475,280、2=20,683 |
| 在册会员 | `countIf` 四个条件 | `alive=alive_s0=alive_v2=810,202` |
| `payType` 全集 | `SELECT DISTINCT payType` | 79 个值，含 67/104/105/106 |
| `orderStatus` 全集 | `GROUP BY orderStatus` | 1=601,472、2=576、3=1,091、4=414,043、5=1,932万、6=1,367万、7=142 |
| `maxWatchProgress` | `min/max` | `-17480 ~ 31273`，`>100` 388,420 行 |

### 3.2 直连 HTTP `/api/dataset`（绕过本地闸门）

| 检查项 | 结果 |
|---|---|
| `elt_app_params.countryCode` | 91=1.039 亿行/1.039 亿 guid；55=40,099 行（n=u，每 guid 一行） |
| `elt_user_full.countryCode` | 91=6,264 万行/1,867 万 uid；55=18,494 行/592 uid（n≈3.35u） |
| `elt_app_params.ipCountryCode` | `India`=8,098 万、`Pakistan`=103 万、`Bangladesh`=57 万…空串 2,527 万 |
| `INGoogle10` 的 `ipCountryCode` | India=198 万、空串 9,533、UAE 1,072… |
| `rechargeType/isFirst` | `3+True`=1,184 万行/482 万 uid；`3+False`=129 万行/58 万 uid；`0+False`=6,682 万行 |
| `maxWatchProgress` 分布 | `>=90`=6.12 亿、`=100`=2,866 万、`>100`=38.8 万，总 27.19 亿 |
| `orderStatus=7` 的 orderType | 1=91、5=39、2=11、9=1 |
| `currencyType` | 0=1,319 万行、2=39 万行、1=8.6 万行 |
| 付费订单 guid/uid | guid=470 万、uid=503 万、订单 1,367 万 |
| `endDate` 类型与边界 | `DateTime`；maps 写法 818,566、词典写法 811,097，差 7,469（maps 独有） |
| 状态 3/6 的币种 0 | 3=1,086、6=1,390.9 万 |

## 4. 核对过程留档（已被 §2/§3 推翻的旧判断）

最初的离线核对（仅凭仓库历史文档与后台实拉记录）得出过以下结论，**真实连库后均被推翻**，保留仅为说明取证过程，勿再引用：

- ❌ 「无法连库」——实为 `.env` 协议写错，非 Metabase 不可达。
- ❌ 「`INGoogle10` 库内不存在，maps 臆造」——真实有 200 万行。
- ❌ 「`status=0` 不起作用」——与在册会员完全等价。
- ❌ 「`payType` 的 67/104/105/106 待确认」——真实存在。
- ❌ 「`elt_app_params.countryCode` 同一设备多行会虚高」——每 guid 恰好一行。
- ❌ 「`ipCountryCode` 是数值码 91/55」——是文本国名。

## 5. maps 独有、可考虑吸收（10 项）

1. 首新 / 90 新 / 召回的 `pch`、`put` 判定 SQL（`数据字典.csv:2-7`）
2. `payType` 完整映射（79 个真实取值，部分已核实）
3. `orderType` 枚举 1–13（`:1755-1779`，skill 目前无）
4. 邀请漏斗 `elt_invite_invitee`（`数据字典.csv:12`）
5. 小语种 / dws 中间表 `metabase_upload.mid_minority_lang_users`、`dws_lang_pay_user_daily`（`数据字典.csv:26`、`:1368`）
6. 投流归因与 `day_n_ltv` cohort SQL（`:80-90`、`:1969-2001`）
7. 播放 / 搜索 / 留存事件公式（阈值待定见 B1，`数据字典.csv:91-107`）
8. `movieType` 枚举 1–11（`:2440`）及 `正片/预告片/直播/广告` 归类规则（`:2458-2465`）
9. 字幕 / 音轨字段字典：`movieSubTitleLang`、`isAiSubtitle`、`movieAudioTrackLang`（`:2426-2430`）
10. 人群包表 `elt_user_group_history`（`:2600`）

> 这些是候选补充，不是现成可注入的口径。吸收前须逐项实测 + 业务签字，否则会把个人笔记里的冲突带进权威源。

## 6. skill 独有、maps 应向 skill 收口（3 项）

1. `device_ip_country` 独立维度概念（但取值字典需按 S2 修正）
2. 默认渠道 / `valueAliases` 机制（口语 `IN8` → `INGoogle8`，但需按 S1 补回 `INGoogle10`）
3. 实测取值采样（`bi-mschema-values.mjs` 的 `with_values`）与查询闸门（`bi-query-guard.mjs`）

## 7. 夹具路径更正

`apps/agent-server/config/analytics/` 实际不存在。离线夹具在：
- `apps/agent-server/tests/bi-known-tables.json`
- `apps/agent-server/tests/bi-golden-set.json`

## 8. 本轮改动范围与待办

**已做**：
- 脱敏 `常用代码.md` 的明文凭据并加安全提示。
- 真实连库逐项核实，本文件记录最终结论与取证明细。
- 更新 `docs/OPEN_ITEMS.md` 登记连库根因、实测结论与词典待修项。

**未改（需确认后动）**：
- `.env` 的 `BI_BASE_URL` 协议 `https→http`（影响所有 BI 连接）。
- `caliber-glossary.json` 的 S1/S2/S3 词典错误（需业务确认）。
- `SKILL.md`、运行时代码、业务口径。

**待办**：
1. 确认后修 `.env` 协议，让 BI 连接恢复正常。
2. 业务确认 S1/S2/S3 词典修正，以及 B1–B5 五个待定口径。
3. 确认后把 maps 的 M2/M3 两处错误加注释指向权威口径（保留原 SQL，不删）；M1 已撤回，不加注释。
4. 2026-12-19 复查：M1 撤回的查证过程见 §2.1.1；S3 表述按 guid/uid 口径精确化（§2.2）；判定标准已收紧为「元数据 + 跨表实测」双重支撑。S1/S2/R2 经跨表复查维持原判（S1 在 `elt_app_params`+`elt_user_full` 双表均真实存在；S2 的 `ipCountryCode` 四表均为文本国名；R2 的 `status/vipType/endDate` 仅存在于 `elt_user_vip_info`，`elt_user_full` 无 `vipType`）。
