# 阶段验收 2 · S1–S12 第二版构建（163 条）

> 角色：验收测试。**只读取证**：未改 `build/` 任何文件、未改仓库、未部署。
> 对象：`/home/trae/campus-radar/build`（server.js 98112B、public/、data/ 4 个文件含新增 `curated-expansion.json`、snapshot/）。
> 时间：2026-12-22 19:00–19:35。服务 `PORT=8123 node server.js` 本地启动（旧进程已停，确认加载的是新代码），headless Chromium 157 走 CDP 真实点击 + DOM 断言。
> 上一轮报告：[stage1-qa.md](./stage1-qa.md)（第 9 节 6 条复测清单）。

---

## 0. 结论

**6 条复测：5 条通过、1 条不通过（新增回归）。**
- 通过：快照资格翻转（P0-1）、阿里云地区（P0-2）、error 是否算已检测（P1-3）、过期/入口待补 CTA（P1-5/P1-6）、有日期通知页保留（P1-7）、psbc 下架（P1-8）、专科判定（P1-9）、375 首屏（P2-15）。
- **不通过**：**375px 出现 24px 横向溢出**（`scrollWidth 399 > clientWidth 375`，来源是卡片里不可断行的长串），第一阶段「无横向溢出」被这次改版打破。

**交付判断：有条件可交付。** 阻塞项 2 个（见 §6）：375 横向溢出（回归）、`trae-contest` 等 47 条证据摘录为空且被降级「待核实」（含我们自己参赛的那条）。两条都不需要重做架构，都是局部修。

---

## 1. 取样与环境

| 项 | 值 |
|---|---|
| `/api/feed` 采样 | 3 次，同一 `generated_at=2026-12-22T10:57:11.872Z`，**三次数值完全一致** |
| 一致值 | items 163 / raw 167 / merged 4 / executable 126 / eligibility_parsed 135 / link 145·157 / undetermined 12 / dead 0 / coverage 92% |
| 与上一版差异 | 144→163（新增 `curated-expansion.json` 30 条、排除 8 条、仍合并 4 条） |
| 源状态 | 1 ok（curated 121）、3 stale（devpost 27 / openrouter 18 / unicom 1）、4 failed（apple/aliyun/tencent/azure）→ 页面标「1/8 个来源正常」+ 黄色 stale 横幅 ✓ |
| 环境限制（同上一轮） | Google 域 TLS 失败、moe 420、189 412、devpost GET 403；这些**不判死链**，只记「未判定」 |

---

## 2. 第 9 节 6 条复测（逐条给证据）

### 复测 1 · 快照回落不再翻资格　**通过**
- 27 条 Devpost（全部 `stale=true`）实测 `eligibility_state=unparsed`、`executable=false`、`eligibility_note` 非空。
- 全库 `eligibility_note 非空 且 state=parsed` 的条目 = **0**（上一版是 27）。
- 页头「资格已解析 **135**」= 页脚「135/163」，`135 + 28(unparsed) = 163` 闭合。
- `server.js:323` 新增自检不变量「资格备注非空但状态为已解析（P0-1 回归）」，`audit.issues=0`。
- 快照里 Devpost 仍是 `stale`（源失败），卡片带「未更新（快照）」+「资格未解析」两段，语义自洽。

### 复测 2 · 阿里云地区　**通过**
- `aliyun-university`：`region_scope=cn`，标签 `region-cn / 中国大陆（港澳台同享）`，条件原文「大陆及港澳台全日制在校生（含专科）」。
- 专科 + 中国大陆画像实测 `verdict=yes`（上一版是 `no / 该条目仅港澳台适用`）。
- `aliyun-qoder-student`：`region-cn / 中国大陆`，与原文「Qoder CN 学生专享」一致。
- 副作用：地区组「港澳台」标签消失（0 条），属数据事实变化，非缺陷；矩阵代码仍在（港澳台画像 96 条被拦，见 §5 T6）。

### 复测 3 · error 是否还算已检测　**通过**
- `link_summary`：`unique 157 / checked 145 / undetermined 12 / ok 141 / blocked 4 / dead 0 / coverage_pct 92`，`145+12=157` 闭合。
- 页头 `dead=—`，副标题「链接失效（12 条未判定）」；页脚「链接失效 — 条（未判定 12）」；对账行「已检测 145/157 · 未判定 12 · 失效 — · 覆盖率 92%」三处同源。
- 卡片：13 张带「检测失败（未判死）」灰标（`badge-error`），hover 说明「网络错误，未判死」；`title` 里附 `error_urls` 清单。

### 复测 4 · 分省标签　**部分通过（口径修正，能力缺失）**
- 地区组从 7 个降到 6 个：`中国大陆 83 / 线上·全国不限 49 / 地区未写明 18 / 分省（按条目）9 / 中国大陆不适用 2 / 仅海外可用 2`。
- 「分省：北京 7」这个**错误标签已消失**（不再把四川/福建/辽宁/上海/湖南/重庆说成北京）✓。
- 但「分省（按条目）9」仍是一个 key，无法按省筛选；属于**把错标签换成中性标签**，不是真正的省级枚举。记为 P2（不阻塞）。

### 复测 5 · 过期与入口待补 CTA　**通过**
- 开「显示已过期」：`xibu-west-plan`（2026-05-10，过期 226 天）CTA=「**已结束 · 看公告**」，`btn--ghost` 置灰，顶部「已结束」徽标。
- 开「显示入口待补」：`ccb-college-card` / `cn-mobile-bj-campus49` 带「入口待补」徽标，CTA=「看通知（入口待补）」，正文多一段「入口待补：入口类型 notice 不是报名/领取页」；`resultMeta` 改为「含 4 条入口待补（不可直接报名）」，不再出现「显示 137 > 可上架 131」。

### 复测 6 · 有日期通知页保留　**通过**
- `constitution-11`（2026-12-31 截止，`entry_type=notice`）现在 `listed=true`，卡片徽标「官方通知页 · 非报名入口」，CTA「看官方通知」，正文「入口说明：官方通知页 · 非报名入口（有明确截止日，先看要求再找入口）」。
- 未复测项：`art-festival-8` / `integrity-education-11` / `xiaomi-mifans-club` / `college-student-of-year` 已从数据中**删除**（见 §3.2），无法复测，只能核排除理由。

### 复测 7 · psbc 下架　**通过（以删除方式）**
- `merge_report.excluded` 有记录：`psbc-youth-campus` —「原文写明 2026年8月27日起停止…新卡发行，个人已无法新办（存量卡仍可用）」；条目已不在 `items` 中。
- 同批排除 8 条：`vyce-vps-mini`(522)、`adobe-cc-student`、`cgb-faner-discontinued`、`psbc-youth-campus`、`art-festival-8`、`integrity-education-11`、`xiaomi-mifans-club`、`college-student-of-year`。

### 复测 8 · 专科判定　**通过（换实现方式）**
- `app.js:170-173` 改为：`degree-unknown` → 未知桶（「原文未写学历要求，机器无依据判定」）；`degree-partial` → 专科提示性拦截；`bachelor-plus` 规则保留但数据里已无该标签。
- 实测专科（大一/无邮箱/无卡/大陆）：三桶 符合 **66** · 不符合 **17** · 未能判定 **75**（163 条中 158 条可见）。上一版是 109/21/0 —— **未知桶真正用起来了**。
- 代价：`degree-unknown` 有 90 条，对所有画像都进未知桶，符合数从 109 掉到 66；这是「不编造」的必然结果，不是 bug（见 §7 建议）。

### 复测 9 · 375px 首屏　**首屏通过 / 横向溢出回归**
- 首卡 `top=536px`（上一版 1317px），375×812 首屏能看到统计、来源条、stale 横幅、视图 tabs、筛选条、结果条和**第一张卡的上半部**（截图核对：TRAE 大赛卡可见）。hero 462→179，来源区 458→81（单行横滑）。
- **但 `document.scrollWidth=399 > clientWidth=375`，可横向滚动 24px。** 根因：卡片内不可断行长串（`.what-v` / `.card-title`）把 `#cardGrid`（`scrollWidth 378 > clientWidth 335`）撑开，`main.container` 溢出到 398；`#filtersPanel`（fixed, `inset:auto 0 0 0`）随被撑大的初始包含块变成 399 宽。第一阶段此处为 0 溢出，**属回归**。

---

## 3. 独立复核开发声明（不采信自述，逐条实测）

| 开发声称 | 我的实测 | 判定 |
|---|---|---|
| 3.1 快照资格翻转已修 | 27 条 Devpost unparsed、0 条矛盾、135+28=163 | **成立** |
| 3.2 阿里云地区已修 | `region-cn` + 标签「中国大陆（港澳台同享）」，大陆专科生 yes | **成立** |
| 3.3 error 不算已检测 | coverage 92%、undetermined 12 三处同源、13 张灰标 | **成立** |
| 3.4 分省标签已修 | 错标签消失，改为「分省（按条目）9」 | **形式上成立**，能力未修（P2-1） |
| 3.5 过期/入口待补 CTA 已修 | 「已结束 · 看公告」「看通知（入口待补）」+ 徽标 + 说明 | **成立** |
| 3.6 有日期通知页保留 | `constitution-11` 已上架并标「非报名入口」 | **成立** |
| 3.7 psbc 已下架 | `excluded` 有理由、items 中不存在 | **成立** |
| 3.8 专科判定已修 | degree-unknown→未知桶，未知桶 75 条 | **成立**（`bachelor-plus` 仍是死键，无数据命中，无害） |
| 3.9 375 首屏已修 | 首卡 536px ✓；但 24px 横向溢出 ✗ | **部分成立** |
| 3.10 条数 163 | 42+57+30=129 − 排除 8 − 合并 4 = 117 人工 + 45 接口 + 1 解析 = 163 | **成立** |

**声明外的新发现（开发没提）**：
- **新增 30 条 `curated-expansion.json`**（运营商 3、银行 1、云/工具 12、比赛 5、活动 6、其他）——本轮之前未在任何文档中出现，需纳入下一轮抽查范围。
- **47 条被降级为「待核实（来源页可达，原文未取到）」**，其中包含 `trae-contest`，其 `evidence.excerpt` 为空字符串。
- 页头「人工已核实 70 · 待核实 47 · 官方接口 45」= **162**，与总数 163 差 1：`origin=parsed` 的 `unicom-woopai-39` 未计入任何一项。

---

## 4. 数字对账（163 条版）

| 项 | 实测 | 判定 |
|---|---|---|
| `raw_total − merged = total` | 167 − 4 = 163 | ✓ |
| `Σ by_source` | 27+18+0+0+0+0+1+121 = 167 | ✓（4 源失败计数为 0） |
| `Σ by_cat` | 比赛 52 + 学生福利 55 + AI额度 42 + 校园活动 14 = 163 | ✓ |
| `listed` | 159（163 − 4 入口待补）；`Σ hidden = notice 3 + news 1` | ✓ |
| 过期 / 隐藏后可见 | 3 条过期（1 条 listed）；默认可见 158 | ✓（159 − 1） |
| `independent_benefits` | 146 = 163 − 17（OpenRouter）；`collapsed 43` | ✓ |
| 链接 | 157 unique / 145 有结论 / 12 未判定 / 92% | ✓ 闭合 |
| 五处同源 | 页头 163 · 结果条 158/163 · 页脚 163 · 类目 chips 求和 163 · API 163 | ✓ |
| `stats.unknown_tags` | 298 = 逐条重算（`*-unknown` 求和） | ✓ |
| `evidence_strength` | A 116 + B 47 = 163，无 C | ✓ |
| `by_subcat` 求和 | 48 ≠ 学生福利 55（7 条无 subcat，2 条隐藏） | **✗ 不同源**（P2-2） |

---

## 5. 六个人物任务（重跑）

| # | 人物 | 结果 | 关键证据 |
|---|---|---|---|
| T1 | 大一新生 / 无邮箱 / 无卡 / 大陆，找 3 条今天能领的免费 AI 额度 | **部分达成**。免绑卡 AI 额度 39 条（18 条 OpenRouter 折叠为 1 卡）；375 首屏已能看到第一张卡；但 27 条 Devpost 在他视角落「未能判定」（正确），「符合」仅 66 条 | 画像三桶 66/17/75；首卡 top=536 |
| T2 | 专科生找比赛（含 TRAE） | **达成**。筛「比赛」52 条含 `trae-contest`；`aliyun-university` 不再误拦；`degree-unknown` 90 条进未知桶并写原因 | verdict 表逐条实测 |
| T3 | iPhone 查教育价差价 | **未达成（沿用上轮）**。`apple_prices` 仍未在 `app.js` 中出现（grep 计数 0），卡片看不到差价 | `grep -c apple_prices = 0` |
| T4 | 找 2 条 30 天内可报名、有时间的活动 | **部分达成**。校园活动 14 条、listed 12 条（上版 5 条）；有日期的 `constitution-11`（12-31）已在架但标「非报名入口」；真正「有日期 + 可报名」仍为 0 | 活动 listed 12，其中 active 1 |
| T5 | 家长式用户只看绑卡/扣钱 | **达成**。卡片风险行 + `no-card 91 / need-card 13 / card-unknown 27`；13 条「检测失败」不再伪装成正常 | DOM 徽标计数 |
| T6 | 港澳台/海外判断能不能用 | **达成**。港澳台画像：158 条可见中 96 条被拦、48 条未知、仅 14 条符合；`region-cn` 全部给「该条目标注中国大陆专用」 | 三桶 14/96/48 |

---

## 6. 20 条反例（第二版状态）

| # | id | 状态 | 判定 |
|---|---|---|---|
| 1 | kaggle-gpu | ok/GET 200，HEAD 404；`howto` 已改为「① 注册 Kaggle；② 完成手机号验证；③ 选 Accelerator 为 GPU（配额以页面为准）」，上一版的「探测返回 404」已清 | 通过 |
| 2 | hcsd-huaweicloud | ok/200 | 通过 |
| 3 | red-dream-journey | **cat 改为「比赛」**、hub、`cy.ncss.cn` | **不通过（口径）**：见 §7 P1-c |
| 4 | xiaomi-mifans-club | **已删除**（excluded：非活动页且正文为空） | 通过（下架） |
| 5 | self-improvement-star-2026 | hidden + expired + news，302 链仍在数据 | 通过（不展示），P2 数据未清洗 |
| 6 | dxs-activity-hub | hub + 4 条 related | 通过 |
| 7-9 | sanxiaxiang / cyber-culture / lijing-zhonghua | 已并入 hub | 通过 |
| 10 | fanjiaxiang-2026 | 已并入 hub | 通过 |
| 11 | art-festival-8 | **已删除**（省级展演报送，个人不可报名） | 通过 |
| 12 | integrity-education-11 | **已删除**（单位组织报送） | 通过 |
| 13 | constitution-11 | notice + listed + 12-31 + 「非报名入口」 | 通过（新修） |
| 14 | college-student-of-year | **已删除**（推选展示，个人不可自荐） | 通过 |
| 15 | trae-contest | 比赛、12-25、urgent、**status=待核实 / excerpt 空** | **不通过**（§7 P1-b） |
| 16 | sanchuang | 比赛、2027-01-20 | 通过 |
| 17 | career-plan | 比赛、2027-01-31 | 通过 |
| 18 | aws-free-plan | ok、「多数新用户免绑卡」 | 通过 |
| 19 | openrouter-google/lyria-4 | ok、折叠在 OpenRouter 组内 | 通过（$0 口径仍待核，P2） |
| 20 | devpost-31572 | unparsed、tz_unknown、不进 urgent、无「剩 1 天」 | 通过（P0-1 已修） |

**保留的降级项**：3 条 hub（`red-dream-journey`/`dxs-activity-hub`/`xibu-west-plan`）仍只能给总入口；4 条原活动并入 hub 后，卡片只列标题（`related_titles`），无独立详情。

**新增 30 条抽样（我加的，不属原 20 条）**：
- 链接：26 条 ok、2 条 error（`chinavolunteer`、`gdsc-lead`）、1 条 412（`cn-telecom-sc-tianyi39`）、1 条 202（`cn-telecom-hn-campus`）。
- 证据：全部 `kind=fetched`、A 级、`bytes:0`、`fetch_method=curl/webfetch`。
- **发现**：`aws-educate-free` 的 `excerpt` 写「原文：『…完全免费』」，但我抓取该页 388KB 后 `完全免费` 0 次、`completely free` 0 次，同页只有 `at your own pace`(2)、`any individual`(2) → 这段「原文」实际是**中文译文**，不是原文。`mcm-icm` 与 `apple-music` 的摘录因页面为 JS 壳（818B/245B）**无法验证**，不判虚构，但也不认「已核」。→ P1-d。

---

## 7. 问题清单

### 通过清单（可写进交付说明）
1. 快照回落不再翻资格（27 条 Devpost 恢复未解析，135+28=163 闭合）。
2. 阿里云地区修正，大陆学生不再被拦。
3. error 与覆盖率分列（92%、未判定 12、13 张灰标，三处同源）。
4. 过期 CTA「已结束 · 看公告」、入口待补 CTA「看通知（入口待补）」+ 徽标 + 说明。
5. 有日期通知页 `constitution-11` 上架并标「非报名入口」。
6. psbc 等 8 条以「排除 + 理由」下架，可审计。
7. 专科/未知学历进未知桶（三桶 66/17/75），不再假装「符合」。
8. 375 首屏出现卡片（首卡 536px）。
9. 五处数字同源、链接四数闭合、证据 A/B 无 C。
10. 同 `generated_at` 三次采样完全一致（上一版的「三个数」问题未复现）。

### 不通过清单（2 条阻塞 + 2 条证据类）
- **P1-a　375px 横向溢出回归**：`scrollWidth 399 > clientWidth 375`，可横滑 24px；`#cardGrid` sw 378 / cw 335；根因是 `.what-v`、`.card-title` 长串不换行 + 抽屉 `inset:auto 0 0 0` 随初始包含块被撑宽。影响：移动端出现「页面能左右晃」，是体验硬伤，且第一阶段已清零过。
  修法：`.card, .what-v, .card-title { overflow-wrap:anywhere; min-width:0 }`；`#cardGrid { overflow-x: clip }`；抽屉显式 `width:100vw; max-width:100vw`。
- **P1-b　`trae-contest` 证据为空且降级「待核实」**：`evidence.excerpt=""`，卡片显示「人工录入 · 待核实（来源页可达，原文未取到）」。而该页（`forum.trae.cn/t/topic/613312`）正文确有「全国全日制高校在校生，含专科、本科、硕士及博士研究生，毕业时间不早于 2027 年 1 月 16 日」「近 20 万元奖池」。**这是我们要提交的比赛条目，却成了全站最不可自证的一条。**
  修法：把该段原文逐字截入 `excerpt`（含「活动四：大学生看过来｜TRAE AI 全国大学生创造力大赛」标题行）；同时排查另外 46 条为何提取失败（多为中文页 JS 渲染）。
- **P1-c　`red-dream-journey` 被改判「比赛」，与开发自己第 4 轮的判据相反**：原文是「不论是否参赛…均可报名参加『青年红色筑梦之旅』活动；要参加赛道则必须参加活动」，无评审/奖项/作品提交；第 4 轮开发明确写「不改成比赛，改它反而制造新的口径错误」。现在改为「比赛」，且 `audit` 未报（回扫正则含「赛道」，把它放过了）。
  影响：分类可信度与「口径不反复」的承诺；也说明回扫规则用「赛道」当比赛证据太宽。
  修法：二选一并写进文档——① 回「校园活动」；② 保留「比赛」但在 `conditions` 里补上评审/奖项原文，并把 audit 正则的「赛道」改为「评审|奖项|奖金|作品提交」。
- **P1-d　新增 30 条里有「译文当原文」的证据**：`aws-educate-free` 摘录标「原文」，实为中文翻译（英文页无 `completely free`）。这与「禁止编造/原文摘录」冲突，且新数据首次进入验收就出现。
  修法：`fetch_method` 为英文页时，`excerpt` 必须存英文原句 + 中文注释分开两个字段；或把该条 `status` 降为「待核实」直到拿到可逐字核对的句子。另建议把 `bytes:0` 补成真实字节数（现在 A 级证据没有字节数，无法自证抓到了什么）。

### 剩余 P2（不阻塞交付）
- P2-1 「分省（按条目）9」无法按省筛选，只是去掉了错标签。
- P2-2 `by_subcat` 求和 48 ≠ 学生福利 55（7 条无 subcat）；二级 chips「全部二级 48」与「学生福利 53」不一致。
- P2-3 页头 `人工已核实 70 + 待核实 47 + 官方接口 45 = 162 ≠ 163`（漏 `origin=parsed` 的 `unicom-woopai-39`）。
- P2-4 `apple_prices` 仍未上卡，T3 无法比价（连续两轮未修）。
- P2-5 阶段一的「kaggle `howto` 残留 404 文案」已清（现为「注册→手机号验证→选 GPU 加速器」），该项关闭。
- P2-6 4 条活动并入 hub 后只在卡片列标题，无独立详情/日期。
- P2-7 「学生福利」桶里混 `vercel-hobby-free` / `supabase-free` / `ibm-skillsbuild` 等非学生产品（`no-student` 标签自证），类目名与内容不符。
- P2-8 OpenRouter 3 条 Lyria（含 2 条 `-preview`）仍计入「$0 模型」，`上下文 1048576` 对音乐模型不合理。
- P2-9 `self-improvement-star-2026` 仍在数据里保留 302 包装链（已隐藏，不影响用户）。
- P2-10 `bachelor-plus` 规则仍在代码里但数据无该标签（死键，无害，建议删）。

---

## 8. 是否可以交付

**结论：有条件可交付（可作为大赛提交候选版），但交付前必须清掉 2 条 P1。**

- **必须先修**：P1-a（375 横向溢出）、P1-b（TRAE 大赛证据为空）。这两条一条打体验、一条打「每条都有真实来源」的项目原则，且都出现在评委最可能先看的位置（手机首屏、我们自己参赛的那张卡）。
- **可带着交付但要写清**：P1-c（分类口径反复，建议回滚或补原文）、P1-d（译文当原文，建议改写字段并在页面注明「译文」）。
- **不影响演示**：P2 全部 10 条。其中 P2-4（Apple 比价）是上轮遗留、T3 仍不可用，建议在演示脚本里避开「比价」这个卖点，或本版明确写「比价未上线」。

**我下一轮复测的最小集**：① 375px `scrollWidth == 375`；② `trae-contest` 卡片出现非空原文摘录且状态不再是「待核实」；③ 页头三项之和 = 163；④ `Σby_subcat == 学生福利条数`；⑤ 随机 5 条 expansion 数据在原页面逐字可查。

---

**本轮消耗**：本地起服务 1 次（未部署、未改构建）、`/api/feed` 采样 4 次、外部页面 GET 约 12 次（均为核实证据/状态码）、headless Chromium 9 次加载、0 次 `refresh` 型抓取。
