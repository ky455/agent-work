# 阶段验收 · S1–S12 第一版构建（校园福利雷达）

> 角色：验收测试。**只读取证**：未改 `build/` 任何文件、未改仓库、未部署、未新建 Agent。
> 被验收对象：`/home/trae/campus-radar/build`（server.js 2103 行、public/、data/、snapshot/、run.sh）。
> 执行时间：2026-12-22 18:37–19:05（Asia/Shanghai）。服务以 `PORT=8123 node server.js` 本地启动，浏览器为 headless Chromium 157（CDP 直连，真实 DOM/点击，非静态推断）。

---

## 0. 结论先说

- **S1（链接判定）成立**：`kaggle /code`、`developer.huaweicloud /college/hcsd.html` 实测 **HEAD 404 / GET 200**，现在 `state=ok, method=GET, head_status=404`，不再假死链；`dead=0`，`blocked=4`（403）与 dead 分列。
- **S4（证据）成立**：94 条人工条目 `evidence.kind=manual`，`page_url` 全为真实官方 URL，`excerpt` 为原文句子，全文不再出现 `data/curated`。
- **S2（时间）成立**：`dayDiffCN` 实测 今天=0/昨天=−1，卡片显示「今天截止 / 已过期 1 天」，无 `-0` 陷阱；27 条 `tz_unknown` 不进紧急排序（`urgent=1`，仅 TRAE 大赛）。
- **S3（分类）成立**：`trae-contest` / `sanchuang` / `career-plan` 已在「比赛」；`subcat` 已进筛选（学生福利下出现二级 chips，选「银行」只剩银行 9 条）。
- **但存在 2 个 P0 会直接说假话**：① 快照回落路径把 27 条 Devpost 从「资格未解析」翻成「已解析/可照做」（页头 139、页脚可照做 127，正确值 112/100，且卡片上的 `eligibility_note` 仍写着「机器未解析」，同一条目自相矛盾）；② `aliyun-university` 地区标签写成「港澳台」，**中国大陆学生被判「该条目仅港澳台适用」**，而原文是「大陆及港澳台全日制在校生（含专科）」。
- 另有 **链接覆盖口径虚高**：13 条探测失败（`state=error`）被算进「已检测 136/136」，页面「链接失效 0」+ 卡片无任何标记。

对账口径：`151（原始）− 11（合并/去重/硬闸）= 140（收录）`，`Σby_cat = 46+42+40+12 = 140` ✓，`Σby_source = 151` ✓，`merged 11 条 dropped_id 全部 ≠ kept_id`（`azure-students@auto` 已可区分，第 3 轮 1.7 已修）。

---

## 1. 取样与稳定性（先说可信度）

| 项 | 值 |
|---|---|
| `/api/feed` 采样 | 3 次（18:37:21 构建，同 `generated_at=2026-12-22T10:37:21.024Z`） |
| 三次一致性 | 完全一致：items 140 / raw 144 / merged 4 / exec 127 / elig 139 / urgent 1 / expired 3 / link 136/136 / dead 0 |
| 另一次首帧（快照直出） | `generated_at=10:34:59Z`：items 140 / raw **151** / merged **11** / exec **100** / elig **112** |
| 判定 | **同一构建产物，两次响应给出两套对账数字与两套资格解析数**。本次「三采样一致」只是在缓存 TTL 内一致，不能当作可信；P0-1 就是由这条差异暴露出来的 |

> 环境说明：本沙箱对外网络部分受限（Google 域 TLS 失败、`moe.gov.cn` 返回 420、`189.cn` 返回 412、devpost GET 403）。这些**一律不判死链**，只记为「检测方不可达」。源抓取失败因此出现 4/8，正好命中了快照回落路径——这不是我制造的异常，而是生产上每次源抖动都会走到的路径。

---

## 2. 数字对账（逐项复算，不抄页面）

| 复算项 | 我的实测 | 判定 |
|---|---|---|
| `items.length` | 140（快照与重建后同为 140） | ✓ |
| `raw_total − merged = total` | 151 − 11 = 140；快照首帧 144 − 4 = 140 | ✓ 两条链路都自洽，但 raw 会随源成败在 151/144 之间跳 |
| `Σ by_source` | 27+18+4+1+1+1+1+98 = 151 | ✓ |
| `Σ by_cat` | 比赛 46 + 学生福利 42 + AI额度 40 + 校园活动 12 = 140 | ✓ |
| `listed` | 131（140 − 9 入口待补）；`Σhidden = notice 7 + news 2 = 9` | ✓ |
| 过期 | 3 条（`xibu-west-plan` 2026-05-10、`moe-social-practice` 09-04、`self-improvement-star` 12-15） | ✓ |
| `daily 可见` | 140 − 9 隐藏 − 3 过期 = 128；DOM `显示 130/140`（130 = 131 listed − 1 过期且 listed；另 2 条过期本就在隐藏里） | △ 页面不解释「131 可上架 − 3 过期 ≠ 130」的差 1 |
| `independent_benefits` | 123 = 140 − 17（OpenRouter 18 条=1 项），`group_dup=17`、`collapsed=43`（27+18−2） | ✓ 公式可复算 |
| `merge_report.merged[7..10]` | 4 条活动（`fanjiaxiang-2026`/`cyber-culture-festival-9`/`lijing-zhonghua-2026`/`sanxiaxiang-2026`）→ `dxs-activity-hub` | ✓ 有 dropped_id/kept_id/reason |
| `Σ tag counts` vs `unknown_tags` | 245 = 逐条重算 | ✓ |
| 五处同源（页头/结果条/页脚/来源chips/API） | 总数 140 = 140 = 140；API 140 | ✓ 同一次 `generated_at` |
| 来源 chips 之和 | 27+18+0+0+0+0+1+98 = **144** ≠ 页头 140 | △ chips 是「原始条数」，页面只在对账行用 `144−4` 解释，chips 上没标「原始」 |

**数字结论**：算术全对；会「变」的是**分母口径**（源成功=151、源失败=144）和**状态口径**（elig 112 vs 139）。

---

## 3. 20 条反例抽查（逐条，含证据）

HTTP 为我本机 GET/HEAD 实测（浏览器 UA，`-L` 跟跳转）；「页面类型」按 `<title>` 与正文判定。

| # | id | 实测 | 页面类型 | 判定 |
|---|---|---|---|---|
| 1 | kaggle-gpu | HEAD 404 / GET 200 → `state=ok, method=GET`；title=「Kaggle Notebooks — Run AI & ML Code Online」 | 通用 Notebook 列表页，非 GPU 领取页 | **部分不通过**：死链误判已修 ✓；但 `howto` 仍写「当前领取页探测返回 404，可能已改版」，与「链接正常」互斥（P2-10） |
| 2 | hcsd-huaweicloud | HEAD 404 / GET 200 → ok；title=「华为云高校_学生开发者计划HCSD」 | 学生计划页 ✓ | 通过（分类记为「校园活动」偏怪，P3） |
| 3 | red-dream-journey | `cy.ncss.cn` 200，title「全国大学生创业服务网」 | 门户首页（hub_url=true） | **降级通过**：已从 FAQ 换成总入口并打 hub 标记，卡片写「这是活动总入口」；但仍非单条活动页 |
| 4 | xiaomi-mifans-club | 302 → `web.vip.miui.com/page/info/...postId=30720273` | 社区帖 | 通过（`entry_type=news`，已隐藏、不进列表） |
| 5 | self-improvement-star-2026 | 302 包装链仍在数据里；`deadline=2026-12-15` 已过期 | 短链包装 | 通过（已隐藏），但数据侧未清洗跳转链（P3） |
| 6 | dxs-activity-hub | 200，title「教育部中国大学生在线」 | 聚合入口 | 通过：hub 标记 + 「另 4 条同入口活动已并入本条」 |
| 7 | sanxiaxiang-2026 | 已并入 hub（`dropped_id` 有记录） | — | 通过（并入后无独立卡，见 P1-7 可发现性） |
| 8 | cyber-culture-festival-9 | 同上 | — | 通过 |
| 9 | lijing-zhonghua-2026 | 同上 | — | 通过 |
| 10 | fanjiaxiang-2026 | 同上（`conditions` 抽成操作路径的问题条目已不在列表） | — | 通过 |
| 11 | art-festival-8 | HEAD/GET 均 420（反爬）；`notice` | 政策通知页 | 通过（隐藏），但无正文入口，用户永远点不到（P3） |
| 12 | integrity-education-11 | GET 420；`notice` | 政策通知页 | 通过（隐藏） |
| 13 | constitution-11 | GET 420；`notice`；`deadline=2026-12-31` 仍有效 | 政策通知页 | **通过但可惜**：唯一还在有效期内、有截止日的活动被硬隐藏，默认不可见（P2-13b） |
| 14 | college-student-of-year | 200；`notice` | 评选通知 | 通过（隐藏） |
| 15 | trae-contest | 200，title「【长期置顶】TRAE 社区福利活动合集」 | 合集帖（含「活动四：TRAE AI 全国大学生创造力大赛」原段） | **分类通过**（已在「比赛」）；入口指向合集帖而非公告 `604504`/大赛专区（P2-16） |
| 16 | sanchuang | 200，title「三创赛」 | 赛事官网 | 通过 |
| 17 | career-plan | 200，title「全国大学生职业规划大赛」 | 赛事官网 | 通过 |
| 18 | aws-free-plan | 200，title「AWS Free Tier」 | 官方免费层 | 通过（`no-card` 与「多数新用户免绑卡」一致）；但 `cat=学生福利` + 标签「不限学生」矛盾（P3） |
| 19 | openrouter-google/lyria-4 等 18 条 | 18 条 url 各自模型页；`dedupe_group=openrouter` 折叠 1 卡 | 模型页 | **待核**：3 条 Google Lyria（含 2 条 `-preview`）url 无 `:free`，且 `上下文 1048576 tokens` 对音乐模型不合理；「18 个 $0」按接口单价算成立，但需区分促销/preview（P2-19） |
| 20 | devpost-31572 | 200（HEAD）/403（GET 反爬）；`deadline_tz=unknown` | 赛事页 | **不通过（回归）**：时区 ✓、不再「剩 1 天」✓、不进 urgent ✓；但 `eligibility_state` 被翻成 `parsed`、`executable=true`，卡片没有「资格未解析」（P0-1） |

补充必抽：
- `psbc-youth-campus`：原文自带「2026-08-27 起停止新卡发行」，仍在架、CTA「去领取」、无停发标记 → **不通过**（P1-8）。画像里它的学历告警被 `need_card` 的 blocks 盖住不显示（`verdictRow` 只在无 blocks 时显示 unknowns）。
- `aliyun-university` vs `aliyun-qoder-student`：未合并 ✓（两条「300 元」确实不同产品，开发判断正确），但前者地区标签错 → **不通过**（P0-2）。
- `google-ai-student`：`need-card` + `region-not-cn` 与原文「须绑付款方式 / 18岁以上支持地区」一致 ✓；大陆用户被明确拦「该条目在中国大陆不适用」✓。
- `cerebras-trial`：`need-card` + `region-overseas` 与原文「须添加已验证付款方式」一致 ✓。

---

## 4. 六个人物任务（真实 DOM 点击 + 断言）

| # | 人物/任务 | 结果 |
|---|---|---|
| T1 | 大一新生、无学校邮箱、无信用卡 → 3 条今天能领的免费 AI 额度 | **未达成**。免绑卡的 AI 额度有 39 条，但 18 条是 OpenRouter 同源（折叠 1 卡），且 **375px 首屏 0 张卡**（首卡 top=1317px）。桌面首屏前 5 张是 TRAE 大赛/机械创新大赛/Google AI Pro/TokenHub/Conatus，不是「今天就能领」。附：27 条 Devpost 在他视角显示「符合」（P0-1） |
| T2 | 专科生 → 找出自己能报的比赛（含 TRAE） | **部分达成**。筛「比赛」46 条里能看到 TRAE 大赛 ✓；但 `psbc` 的「原文只列本硕博」被绑卡原因覆盖不显示；`aliyun-university` 被误拦（P0-2）；判定链里的 `bachelor-plus` 标签在 `tag_catalog` 中不存在（学历组只有 degree-unknown/junior-ok/degree-any/degree-partial），该规则**永远不触发**（P1-9） |
| T3 | iPhone 用户查教育价差价 | **未能验证**：`apple-education-cn` 上架、subcat=教育价、跳 `apple.com.cn/cn-edu/store`（5 次跳转）；但 `apple_prices` 明细未在卡片渲染（app.js 未引用该字段），页面看不到差价数字 |
| T4 | 找 2 条 30 天内能报名、有明确时间的活动 | **不通过**。校园活动 12 条中 5 条可上架，默认可见 4 条，**有 deadline 的 0 条**（唯一有日期且未过期的 `constitution-11` 被硬隐藏） |
| T5 | 家长式用户只看「要不要绑卡/会不会扣钱」 | **部分达成**。卡片有风险行 + 绑卡标签，`no-card` 91 条 / `need-card` 13 条 / `card-unknown` 27 条；但「检测失败 13 条」无标记、`no-card` 文案在 `aws` 上是「多数新用户免绑卡」这种模糊表述 |
| T6 | 港澳台/海外学生判断哪些用不了 | **达成**。港澳台画像：130 条里 85 条被拦，`region-cn` 条目全部给出「该条目标注中国大陆专用」；`trae-contest` 被正确拦（大陆专用）。唯一错标是 `aliyun-university` 反过来关了大陆学生 |

---

## 5. 375px 渲染与结构检查

| 检查项 | 实测 | 判定 |
|---|---|---|
| 横向溢出 | `scrollWidth=375 = innerWidth`，body 同值 | ✓ 无溢出（未回归） |
| 筛选抽屉 | `.filters` 改 `position:fixed`，默认在视口外（top 818）；点「筛选」后 `is-open` + mask + `body.drawer-open` 全部生效；Esc 可关 | ✓ S9 成立 |
| 首屏占用 | hero 462 + 来源区 **458** + 视图 tabs 151 + 筛选条 44 + 列表头 43 → **首卡 top=1317px，首屏可见卡片 0 张** | ✗ 未达成「首屏卡片区 ≥2 屏」 |
| 标签组 | 6 组；`.tag-list` 仍 `overflow-x:auto`，scrollWidth 458 vs clientWidth 347，无渐隐/箭头提示 | △ 仅 6 组尚可，但「右边还有」仍不可见 |
| 地区标签数 | 7 类（≤8 ✓）：中国大陆 81 / 线上·全国不限 41 / 分省：北京 7 / 未写明 5 / 中国大陆不适用 2 / 港澳台 2 / 仅海外可用 2 | ✓ 数量达标，但「分省：北京」标签错（P1-4） |

---

## 6. 问题清单（按严重级别）

### P0-1　快照回落把 27 条 Devpost 的资格状态翻成「已解析 / 可照做」，且与同条目的 `eligibility_note` 自相矛盾
- **证据**：`/api/feed`（`generated_at=10:37:21`）中 `devpost-31572` 同时存在 `eligibility_state:"parsed"`、`executable:true` 与 `eligibility_note:"参赛资格…机器未解析"`；27 条全部如此。页头「资格已解析 **139**」、页脚「可照做 **127**」；同构建首次响应（`10:34:59`，8 源全通）是 **112 / 100**。快照里存的是 `eligibility_state:"unparsed"`，但**没有 `eligibility_unparsed` 字段**，`server.js:1141-1142` 用 `base.eligibility_unparsed === true` 判定，缺字段即回落 `eligibilityStateOf(conditions)`；S12 已把 `conditions` 里的「需人工确认」占位句删掉 → 重算成 `parsed`。DOM 侧：Devpost 卡无「资格未解析」段（`.elig-note` 为 null）、CTA「去报名」、画像里落「符合」桶。
- **严重级别**：P0（数据说假话 + 修好的东西在回落路径失效）
- **影响场景**：T1（大一新生以为能报）、T2/T6 画像三桶（「未能判定」被清成 0）、五处数字（139/127 与 112/100 两套）
- **建议修法**：① `finalize()` 增加兜底 `eligibility_unparsed = base.eligibility_unparsed === true || base.eligibility_state === 'unparsed' || !!base.eligibility_note`；② 快照写入时保留 `eligibility_unparsed` 原始字段（别只存派生结果）；③ 加自检不变量：`eligibility_note` 非空 ⇒ `state=unparsed`、`executable=false`，违反即 `audit.issues` 报错；④ `recon.eligibility_parsed` 与卡片逐条重算做断言，不一致直接降级构建。

### P0-2　`aliyun-university` 地区标签与原文相反，中国大陆学生被拦
- **证据**：`region_scope="hmt"`、tag `region-hmt`、「港澳台」；`conditions` 原文「**大陆及港澳台**全日制在校生（含专科）；学信网核验…」。专科生画像（地区=中国大陆）实测 `verdict=no`，理由「该条目仅港澳台适用」。这是云工开物 300 元券，主力用户就是大陆学生。
- **严重级别**：P0（把一条头部权益对主力用户关掉）
- **影响场景**：T1 / T2 / 大陆全体；地区分布 `hmt=2` 里也含它
- **建议修法**：`region_scope` 支持多值（`["cn","hmt"]`）或新增 `region-hmt-or-cn`；至少改回 `cn` 并在 `why` 写明「港澳台同享」；`profileVerdict` 的地区矩阵按集合判断，不要单值相等。

### P1-3　13 条「检测失败」被算进「已检测 136/136」，页面显示「链接失效 0」且卡片无标记
- **证据**：`link_check`：`checked=136, ok=119, blocked=4, dead=0, error=13, coverage_pct=100`；`server.js:1741` 只要 `checked_at_ms` 存在就 `checked += 1`，`error` 分支只自增不计入任何展示；`app.js:253` `lc.checked >= lc.unique_urls` 即显示 `confirmed_dead(=0)`。13 条含 `google-ai-student`、`colab-free`、`google-ai-studio`、`cn-telecom-sc`、`cn-telecom-fj`、`art-festival-8`、`constitution-11` 等。`linkInfo()` 有 `error` 分支但 `deadBadge` 不渲染它 → 卡片与「正常」无区别。
- **严重级别**：P1（覆盖率虚高 100%，掩盖 13/136 无结论）
- **影响场景**：T5 家长式用户、全站信任；与「死链必须标注」直接相关
- **建议修法**：`coverage_pct` 分母改为「有结论数」（`ok+blocked+dead`），另出 `undetermined=13`；页头/页脚/对账行加「未判定 13」；卡片对 `state=error` 渲染「检测失败（未判死）」灰标；`error` 与 `blocked` 同属「不确定」，不得计入 ok。

### P1-4　地区标签「分省：北京 7」把 6 个省错标成北京
- **证据**：`tag_catalog` 地区组唯一 `region-prov` 标签 label=「分省：北京」count=7；7 条实际是北京、四川、福建、辽宁、上海、湖南、重庆（逐条 tag label 各自正确，catalog 取了首条 label）。DOM chips 实测文本就是「分省：北京 7」。
- **严重级别**：P1（标签与原文不一致，筛出来的结果错）
- **影响场景**：所有按地区筛选的用户；运营商/银行分省权益的核心筛选维度
- **建议修法**：`region-prov` 按省拆 key（`region-prov-北京`…），或 catalog label 改为「分省（7 条，见卡片）」并禁用单一省份语义；不要用一个 key 承载多省。

### P1-5　过期条目 CTA 仍是「去领取 / 打开总入口」，没有「已结束」
- **证据**：开「显示已过期」后，`xibu-west-plan`（截止 2026-05-10，已过期 226 天）卡片 CTA=「打开总入口」、可点击跳 `xibu.youth.cn`；`cardHtml` 的 `ctaLabel` 只判 `dead`/`hub`/`cat`，不看 `dl.kind==='expired'`。
- **严重级别**：P1（与第 3 轮 4.5.3 明确要求冲突，用户白跑）
- **影响场景**：T6、所有开过期开关的用户
- **建议修法**：`expired` 时 CTA 置灰为「已结束 · 看公告」，保留链接但明确不可报名；卡片顶部加「已结束」徽标。

### P1-6　「显示入口待补」打开后，通知页/资讯页仍显示「去领取」且不说明入口问题
- **证据**：勾选 `showHidden` 后 `art-festival-8` 卡片顶部是「校园活动 人工核实 · 页面解析」，CTA「去领取」，`hidden_reason`（「入口类型 notice 不是报名/领取页」）**从未渲染**（app.js 无引用）。同时 `resultMeta` 变成「显示 **137** / 140 条（可上架 **131**）」，显示数大于可上架数。
- **严重级别**：P1（把通知页包装成领取页，正是第 3 轮反对的事）
- **建议修法**：`listed=false` 的卡片强制加「官方通知页 · 非报名入口」徽标，CTA 改「看通知」；`resultMeta` 在 `showHidden` 时改为「含 N 条入口待补（不可直接报名）」。

### P1-7　校园活动基本被清空：可上架 5 条、默认可见 4 条、有截止日期 0 条
- **证据**：校园活动 12 条 → `listed` 5（`xibu-west-plan` 已过期、`red-dream-journey`/`dxs-activity-hub` hub 无日期、`hsd-huawei-ambassador`/`hcsd-huaweicloud` apply 无日期）。4 条并入 hub 后只留一句「另 4 条同入口活动已并入本条」，`related_ids` 没有可展开清单。
- **严重级别**：P1（T4 直接不可完成；分类从 19 条降到 4 条可见，内容可用性大幅下降）
- **影响场景**：T4、活动类全部用户
- **建议修法**：① hub 卡片渲染 `related_ids` 的标题清单（至少文字列表）；② 保留有日期、可报名的活动（如 `constitution-11` 12-31 截止）不要因 `notice` 一刀切隐藏，改为「通知页 + 入口未找到」弱提示；③ 活动列表明确分段「近期可报名 / 未公布日期」。

### P1-8　`psbc-youth-campus` 原文写明「停发」，仍作为可领取条目在架
- **证据**：`conditions` 含「2026年8月27日起，停止『青春主题信用卡（银联版）』的新卡发行工作」；卡面无停发标记，CTA「去领取」，无 `deadline`（`deadline_state=standing`）。
- **严重级别**：P1（用户按卡去办，办不了）
- **建议修法**：数据加 `deadline_state=discontinued` 或 `status_note`，卡片顶部「已停发（存量卡仍可用）」，默认隐藏或降级排序。

### P1-9　专科判定规则引用不存在的标签键，规则永不触发
- **证据**：`app.js:169` `hasTag(item,'bachelor-plus')`；`tag_catalog` 学历组仅 `degree-unknown / junior-ok / degree-any / degree-partial`。专科画像实测 130 条里「未能判定 0」——本该进未知桶的 `degree-unknown`（72 条）全部显示为「符合」。
- **严重级别**：P1（画像三桶名存实亡；「未写明」被读成「符合」）
- **影响场景**：T2、所有学历字段用户在 T1 的「能不能领」判断
- **建议修法**：删除 `bachelor-plus` 死键；专科视角下「无 `junior-ok` 且 `degree-unknown`」进未知桶并写明「原文未提专科」；`degree-partial` 保留提示性拦截（措辞与 P0-1 一致）。

### P2 级（逐条，证据同上文，均为实测）
- **P2-10** `kaggle-gpu` 的 `howto` 仍写「当前领取页探测返回 404，可能已改版」，与 `link_status.state=ok/GET 200` 矛盾（S1 修好后的文案残留）。
- **P2-11** 44 条人工条目 `status="页面解析"`，`verifyBadge()` 渲染成「人工核实 · 页面解析」，两种核实方式混在同一徽标里。
- **P2-12** 95 条无 `deadline` 条目中 **30 条** `deadline_note` 仍是「常设 / 无固定截止（人工录入时未给出日期）」，把内部口径印到卡片上（第 4 轮 1.8 承诺改「官网未公布具体日期」）。
- **P2-13** 错误状态：静态托管（无 `/api/feed`）实测，`resultMeta` 暴露 `数据加载失败：Unexpected token '<', "<!DOCTYPE "...`，同时下方仍显示通用空状态「没有匹配的条目 · 换个标签……」——两句话互相矛盾，且泄露技术报错。
- **P2-13b** `constitution-11`（2026-12-31 截止、仍在有效期）因 `entry_type=notice` 被硬隐藏，默认不可见。
- **P2-14** 空状态不指出是哪条筛选把结果砍到 0（「银行 + no-card」实测 0 条时文案仍是通用句）；「隐藏不符合画像」为 0 条时也不说明隐藏了多少。
- **P2-15** 375px 首屏 0 卡片（首卡 1317px），来源区占 458px；`.tag-list` 横向滚动无渐隐提示。
- **P2-16** `trae-contest` 的 `url` 是「社区福利活动合集」帖（`613312`），更准确是公告 `forum.trae.cn/t/topic/604504` 或「大学生创造力大赛专区」；`value` 的「13.9 万」我按官方奖项可复算（3+2+1.5+4×0.8+4×0.5+4×0.3+5×0.2=13.9 万，不含 300×200 京东卡），但页面原文只写「近 20 万元奖池」，需注明「按奖项逐项加总」。
- **P2-17** `by_subcat` 只有 7 类（计划 10 类）；「全部二级 42」> 学生福利可上架 40（2 条 notice 隐藏），二级计数与可上架数不同源。
- **P2-18** `apple_prices` 明细未上卡（T3 无法比价）；教育商店 URL 5 次跳转。
- **P2-19** OpenRouter 18 条里 3 条 Google Lyria（含 2 条 `-preview`）url 无 `:free`，`上下文 1048576 tokens` 对音乐模型不合理，建议按能力/促销状态复核后再计入「$0 模型」。
- **P3（记录，不阻塞）**：`aws-free-plan` cat=学生福利 但标签「不限学生」；`hcsd` 归「校园活动」；`self-improvement-star` 数据里仍是 302 包装链；来源 chips 未标「原始条数」；`显示 130/140` 与 `可上架 131 − 过期 3` 差 1 未解释。

---

## 7. 我确认成立的修复（避免只报坏消息）

| 项 | 实测证据 |
|---|---|
| S1 HEAD→GET 复核 | kaggle/hcsd `head_status=404, http_status=200, method=GET, state=ok`；`dead=0` |
| S1 三态显示 | `links` 未检测完不显示 0（代码 `checked < unique → '—'`）；本次 `136/136` 才显示数字 |
| S2 时间 | `dayDiffCN` 今天=0/昨天=−1；「今天截止」「已过期 1 天」「时区未标」均正确；无 `-0` |
| S2 时区 | 27 条 `tz_unknown` 不进 urgent（`urgent=1` 只有 TRAE）；卡片写「时区未标，以官方页为准」 |
| S3 分类 | 3 条比赛已归「比赛」，筛选「比赛」46 条含 TRAE |
| S3 subcat | 学生福利下二级 chips 出现；「银行」9 条全部是银行；「云与算力」9 条 |
| S4 证据 | 94 条人工条目 B 级、真实 URL + 原文摘录、全文无 `data/curated` |
| S5 地区收敛 | 地区标签 31 → **7**（≤8 达标），碎片消失 |
| S7 对账 | `recon` 块单一出口，五处数字同源；`merged` 11 条 dropped≠kept |
| S8 排序/折叠 | 首屏前 5 不含 Devpost；Devpost/OpenRouter 折叠 2 张组卡；`140 条 · 123 项独立权益` 同屏 |
| S9 移动端 | 抽屉 + 44px 筛选条生效，无横向溢出 |
| S10 快照 | 首帧 `from_snapshot=true` 有提示；3 个源「未更新（快照）」徽标正确；4 个失败源 chips 标红 |
| 去重 | Apple 4→1（保人工版）、阿里云两条未误合（正确）、Azure `azure-students@auto` 可区分 |

---

## 8. 本轮未验证 / 不可验证（不当作通过）

1. **未部署**，未访问线上站点；本文所有结论只对 `build/` 本地实例负责（`http://127.0.0.1:8123`）。
2. `moe.gov.cn`(420)、`189.cn`(412)、Google 域（本机 TLS 失败）、devpost GET(403) 属检测方不可达，**未判死链**，也未人工打开核对正文。
3. T1 的「3 分钟内」未做真人计时，只做首屏可见性断言（移动端首屏 0 卡）。
4. 未跑 `?refresh=1` 冷构建计时（会触发 7 源抓取，避免额外请求）。
5. 未做录屏；截图存于本机 `/tmp/qa/*.png`（未纳入交付），关键状态均以 DOM 文本/接口 JSON 记录在上文。

---

## 9. 建议的复测清单（修完给我，我按这 6 条验）

1. `curl /api/feed` 造一次源失败（或直接读快照回落响应），断言 **无** `eligibility_note` 非空而 `state=parsed` 的条目；`eligibility_parsed` 在 112 与源成功时一致。
2. 大陆专科生画像下 `aliyun-university` 判「符合」并写明「港澳台同享」。
3. `link_check` 出现 `error>0` 时，页头/页脚显示「未判定 N」，`coverage_pct` 不等于 100，卡片有灰标。
4. 地区 chips：`分省：北京` 只命中北京条目；地区组 ≤8。
5. 开「显示已过期」：过期卡 CTA 为「已结束」；开「显示入口待补」：notice 卡有「非报名入口」标注。
6. 375px 首屏能看到 ≥1 张卡（首卡 top < 812）。

---

**本轮消耗说明**：本地起服务 1 次（未部署、未改构建）、`/api/feed` 采样 4 次、23 个 URL 的 HEAD/GET 探测（各 1 次）、headless Chromium 8 次页面加载（含 1 次静态错误态）、未触发抓取型 `refresh`。
