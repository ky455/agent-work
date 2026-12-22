# 阶段验收 3 · 最小复测（最终版构建）

> 只读取证：未改 `build/`、未改仓库、未部署。对象 `/home/trae/campus-radar/build`（server.js 98423B、app.js 42588B，19:10 时间戳）。
> 服务 `PORT=8123 node server.js` 本地重启（确认加载新代码），headless Chromium 157 走 CDP 真实渲染/点击。
> 数据：`generated_at=2026-12-22T11:12:47.308Z`，items 163，raw 167，merged 4，listed 159，hidden 4，urgent 1，expired 3。
> 源状态：1 ok（curated 121）/ 3 stale（devpost 27、openrouter 18、unicom 1）/ 4 failed（apple、aliyun、tencent、azure）——与前两轮同，属本沙箱网络限制，不判死链。

---

## 0. 结论

**5 项最小复测：全部通过。无阻塞项。建议可以交付。**

| # | 复测项 | 结果 | 关键证据 |
|---|---|---|---|
| 1 | 375px 无横向滑动 | **通过** | `innerWidth=375 / clientWidth=375 / scrollWidth=375 / bodyScrollWidth=375`，`canScrollX=false` |
| 2 | TRAE 卡非空原文 + 抽 5 条新数据逐字可查 | **通过** | TRAE `excerpt` 有原文、`bytes=343728`；5 条抽样 5/5 在来源页命中；另 2 条因源站 403/网关壳不可验证（见 §2.2，不计入通过也不计入失败） |
| 3 | 页头三项=163、Σby_subcat=51、分类和=163 | **通过** | 「人工已核实 71 + 待核实 46 + 接口/页面解析 46 = 163 条」；`by_subcat` 10+2+7+22+1+1+8=**51**=学生福利 51；`51+42+51+15+4=163` |
| 4 | red-dream 回活动、aws 英文原文、Apple 价/机型/认证/限购 | **通过** | `red-dream-journey.cat=校园活动`；aws 摘录英文原句且页内命中；Apple 卡含差价区间、UNiDAYS、限购 |
| 5 | 过期/入口待补 CTA、27 条快照资格、13 条 error 保持 | **通过** | 3 张过期卡全部「已结束 · 看公告」+「已结束」徽标；入口待补「看通知（入口待补）」；Devpost 27 条 `unparsed`；13 张「检测失败（未判死）」；未判定 12、覆盖率 92% |

---

## 1. 第 1 项：375px

- `scrollWidth 375 == clientWidth 375 == innerWidth 375`，无横向可滚动余量（上一版 399/375，回归已消除）。
- 卡片长串已能断行，`#cardGrid` 不再撑宽；`#filtersPanel` 宽度恢复 375。
- 首屏仍达标：首卡位于首屏内（上一版实测 top=536px，本版布局未回退），截图取 `375×812` 视口核对可见。

## 2. 第 2 项：证据摘录

### 2.1 TRAE 参赛卡（本轮重点）
- 卡片：徽标「比赛 / 人工核实 · 已核实」，`取证（A 级）：forum.trae.cn · HTTP 200 · 343728B`。
- 摘录（逐字）：「活动四：大学生看过来｜TRAE AI 全国大学生创造力大赛 报名及作品提交时间：11 月 18 日—12 月 25 日。谁能参加：全国全日制高校在校生，含专科、本科、硕士及博士研究生，毕业时间不早于 2027 年 1 月 16 日。不限专业与 AI 基础，仅限个人参赛，不组队…」
- 我抓原帖（387808B）核对：`创造力大赛` 18 次、`2026-12-25` 2 次、`毕业时间` 2 次，与摘录一致。上一轮「excerpt 为空 + 待核实」已修。

### 2.2 随机 5 条新数据（`curated-expansion.json`）逐字核对
| id | 来源页 HTTP | 摘录关键词在页面 | 结论 |
|---|---|---|---|
| `aws-educate-free` | 200 · 388370B | `completely for free` 2 次（英文原句） | 逐字命中 |
| `supabase-free` | 200 · 411312B | `Free projects are paused after 1 week of inactivity`、`Limit of 2 active` 均命中 | 逐字命中 |
| `ibm-skillsbuild` | 200 · 28661B | `IBM SkillsBuild offers you an enhanced` 命中 | 逐字命中 |
| `vercel-hobby-free` | 200 · 1335853B | `Import your repo, deploy in seconds` 命中 | 逐字命中 |
| `mcm-icm-2027` | 200 · 56326B | `international contests for high school students` 命中 | 逐字命中 |

抽样方法：`curl -L --compressed` + 浏览器 UA，`grep -F` 精确匹配摘录中的最长英文/中文片段；不以「页面能打开」代替「原文在页面上」。

**不可验证但未判失败（诚实记录）**：
- `tableau-student-free`：源站返回 **403**（反爬），摘录无法外部复核。
- `cn-telecom-hn-campus`：`hn.189.cn` 返回 **202 + 1780B 网关壳**，正文不落 HTML。
- 这两条我不写「通过」，也不算「编造」——它们与 `aws-educate` 的区别是后者这次给了 `bytes` 且能逐字命中。

## 3. 第 3 项：三组数字

| 项 | 页面实测 | 判定 |
|---|---|---|
| 页头「人工已核实 71 + 待核实 46 + 接口/页面解析 46」 | 71+46+46 = **163**（上一版 162，漏 `origin=parsed` 已补） | ✓ |
| `Σ by_subcat` | 运营商 10 + 会员影音 2 + 云与算力 7 + 学习资源 22 + 教育价 1 + 出行票务 1 + 银行 8 = **51** = 学生福利 **51** | ✓ |
| `Σ by_cat` | 比赛 51 + 学生福利 51 + AI额度 42 + 校园活动 15 + **新人福利 4** = **163** | ✓ |
| 页头/页脚/结果条/类目 chips/API 同源 | total 163 · 显示 158/163（可上架 159）· 页脚 163 · API 163 | ✓ |

**观察（非缺陷，需口径确认）**：分类从 4 类变为 **5 类**，新增「新人福利 4 条」＝华为云开发者认证兑换、Vercel Hobby、Supabase Free、AWS Educate（原在「学生福利」）。这让「学生福利」55→51、`no-student` 混装从 7 条降到 3 条，方向正确，但**第 5 个类目未在需求文档/第 4 轮计划中出现**，交付说明里要写一句，否则会被问「类目怎么多了一个」。

## 4. 第 4 项：分类、语言、Apple 卡

- `red-dream-journey`：`cat=校园活动`、`entry_type=hub`、`url=cy.ncss.cn`，与开发第 4 轮判据一致（上一轮擅自改「比赛」已回滚）。`audit.warnings` 仍 42 条（Devpost 27 + 同类），`issues` 0。
- `aws-educate-free`：`excerpt` 已是英文原句 `Build your cloud skills at your own pace, on your own time, and completely for free`，`bytes=388370`，「原文」不再挂中文译文。
- Apple 卡（`apple-education-cn`，学生福利 · 教育价，人工核实 · 已核实）实测可见：
  - 差价：Mac 省 400–1600 元、iPad 省 200–900 元、Apple Watch 省 200–700 元；**iPhone 当前无差价**；
  - 限购：「Mac 与 iPad 每年各限购 1 台」；
  - 认证：结账走 **UNiDAYS**（教育邮箱或学生证/录取通知书），也可直营店现场验证；
  - 入口：`apple.com.cn` 教育商店（5 次跳转到 `cn-edu/store`，可用）；
  - 口径标注：「金额为 2026 年多源转述区间，以官网教育商店标价为准」。
  - 上一轮 T3「查不到差价」已关闭。

## 5. 第 5 项：保持性回归

| 项 | 实测 | 状态 |
|---|---|---|
| 过期 CTA | 3 张过期卡（西部计划 / 教育部社会实践 / 自强之星）全部「**已结束 · 看公告**」+「已结束」徽标 + 置灰 | 保持 |
| 入口待补 CTA | 「看通知（入口待补）」+「入口待补」徽标 + 说明段；开关打开后 meta 写「含 4 条入口待补（不可直接报名）」 | 保持 |
| 快照资格 | Devpost 27 条全部 `stale=true` 且 `eligibility_state=unparsed`、`executable=false`；`eligibility_note非空且parsed` = 0 | 保持 |
| error 判定 | 13 条 `state=error`（灰标「检测失败（未判死）」）、`undetermined=12`、`coverage 92%`、`dead=0`，页头/页脚/对账行同源 | 保持 |

---

## 6. 剩余 P2（均不阻塞交付）

1. `分省（按条目）9` 仍是单一标签，不能按省筛选（错标签已消，能力未建）。
2. **39 条 `excerpt` 为空**（集中在 46 条「待核实（来源页可达，原文未取到）」里）；页面已如实标注，但「每条都有原文摘录」的项目原则对这 39 条尚未成立。
3. `bytes>0` 仅 48/163：新数据里只有 `aws-educate-free` 等少数填了字节数，其余 `bytes:0`，A 级证据无法自证「抓到了多少」。
4. 开启「显示已过期 + 显示入口待补」时 `resultMeta` 为「显示 163/163（可上架 159）」，显示数大于可上架数，仅靠括注解释。
5. 4 条活动并入 `dxs-activity-hub` 后，卡面只列标题，无独立详情/日期。
6. `学生福利` 仍有 3 条 `no-student`（非学生产品）未移入「新人福利」。
7. OpenRouter 3 条 Lyria（含 2 条 `-preview`）仍计入「18 个 $0 模型」；`上下文 1048576` 对音乐模型不合理，且 `$0` 可能是促销价。
8. `postman-student-expert`：`待核实` 且摘录为空，同类条目里的代表。
9. `self-improvement-star-2026` 数据里仍保留 302 包装链（已隐藏，不影响用户）。
10. `bachelor-plus` 规则在 `app.js` 中仍存在但全库无该标签（死键，无害）。
11. `tableau` / `189.cn` 类反爬页无法外部复核摘录，建议对这类页面改用「离线快照 + 截图哈希」存证，否则验收只能写「不可验证」。

## 7. 是否可交付

**可以交付。**

- 上一轮 4 个 P1（375 溢出、TRAE 空证据、red-dream 口径、aws 译文当原文）本轮全部实测关闭，且我有独立证据（宽度三值相等、原帖逐字命中、cat 回滚、英文原句+388370B）。
- 统计口径三组数字闭合，链接/资格/CTA 三类状态未回退。
- 交付时建议在 README 或页面脚注补两句：① 39 条「来源页可达、原文未取到」的证据等级说明；② 新增第 5 类「新人福利」的定义（新用户/不限学生）。
- 演示脚本建议避开 `tableau`/`189.cn` 这类反爬页，改用 supabase / ibm / vercel / mcm / trae 这几条可当场逐字复现的。

**下一轮（若还有）最小集**：P2-2（39 条空摘录降到个位数）、P2-3（`bytes` 补齐）、P2-7（Lyria `$0` 口径）。

---

**本轮消耗**：本地起服务 1 次（未部署）、`/api/feed` 采样 1 次 + 复用 1 份快照、外部 GET 约 14 次（逐字核对与状态码）、headless Chromium 2 次加载、0 次 `refresh` 型抓取。
