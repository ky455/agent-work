# TRAE「我的站点」静态托管能力核实

- 核实对象：TRAE CN 的「我的站点 / 一键部署」（deployment 插件 v0.0.58 + 内置 `trae-deploy` CLI）
- 核实时间：2026-12-22
- 核实方式：官方文档 + 插件内置部署契约原文 + CLI 实测 + 线上站点 HTTP 实测（全程未改动代码、未创建新站点）
- 用途：判断「校园信息聚合站」在 TRAE 托管上能做到什么程度

---

## 0. 一句话结论

「我的站点」不是通用 PaaS，而是**两种形态二选一**：

1. **StaticWeb**：只发静态文件（HTML/CSS/JS/图片），无构建、无环境变量、无响应头、无 CORS 配置、无自有域名；
2. **FunctionWeb**：**单个** Node.js 20 常驻进程（不是 FaaS，不是函数集合），可用环境变量、可自行写响应头和 CORS、可服务端拉外部数据，但无数据库、无多服务、无持久化写入。

因此：**纯静态站能 100% 做到；需要「服务端聚合 + 跨域可控」就必须升级为 FunctionWeb；需要自定义域名、CDN 级 CORS/响应头配置、数据库、Git 自动部署的，官方均未开放。**

---

## 1. 证据等级说明

| 等级 | 来源 | 可信度 |
|---|---|---|
| A｜官方文档 | `https://docs.trae.cn/ide_deploy-artifacts`（2026-12-01 更新） | 最高，面向用户 |
| B｜官方插件契约 | 本地插件 `deployment/0.0.58/skills/deployment/` 下 `SKILL.md`、`references/static-web.md`、`references/function-web-nodejs20.md`、`references/cli-contract.md` | 高，平台实际执行的口径 |
| C｜CLI 实测 | 本机 `trae-deploy.exe --help` / `sites --help` / `sites quota` / `sites list` / `check` | 高，可复现 |
| D｜线上 HTTP 实测 | 对已上线的本站 `https://37r4jd4xpihd2jr9s1h.traesite.cn` 做 curl 探测 | 高，但只代表当前该站点行为 |
| E｜推断 | 基于 A–D + 浏览器同源策略标准推导，未直接实测 | 中，文中已标注 |

> 注意：`docs.trae.cn/llms.txt`（共 72 条）里**没有**部署/站点条目，官方文档入口是直接访问 `https://docs.trae.cn/ide_deploy-artifacts`；更细的能力边界只写在插件契约里。

---

## 2. 逐项核实结果

| # | 待确认项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 是否只支持纯静态文件 | **不是。支持两类**：StaticWeb（纯静态）、FunctionWeb（Node.js 20 单进程）。除此以外全部不支持 | A：文档「支持部署的产物类型」明确只有这两类；B：`SKILL.md` Scope 只有 `StaticWeb` / `FunctionWeb` |
| 2 | 是否支持服务端函数 | **部分支持，但不是 FaaS**。只支持「一个」Node.js 20 长驻 Web 进程，路由自己写；不支持 Python/Go/Java、不支持多服务、不支持独立 worker/定时任务、不支持部署期数据库迁移 | B：`function-web-nodejs20.md` Eligibility「runs as one server-side Node.js web process」「Reject projects that require another language runtime, multiple independently deployed services」 |
| 3 | 环境变量 | **StaticWeb：不支持**（execution config 必须为 `{}`）；**FunctionWeb：支持**，写在 execution config 的 `build.environment` / `runtime.environment`（随包明文提交，无控制台/密钥管理/加密） | B：`static-web.md`「Write `{}` … StaticWeb does not accept build or runtime configuration」；`function-web-nodejs20.md` Execution Config 示例含两个 `environment` |
| 4 | 自定义响应头 | **不支持**。CLI 无任何 header 参数；唯一可调的响应头是缓存：`deployments create --static-max-age <秒>` 影响 `Cache-Control` | C：`deployments create --help` 全部参数为 site/title/description/type/source-dir/static-max-age/artifact-path/execution-config/app-tags；B：`cli-contract.md` 命令清单无 header 类命令 |
| 5 | CORS 配置 | **不支持配置**。站点响应**不返回** `Access-Control-Allow-Origin`；响应头 `Vary` 里预留了 `Origin` 与 `X-Trae-App-Cors-Policy`，但我实测显式带 `Origin` + `X-Trae-App-Cors-Policy: *` 请求仍无任何 `Access-Control-*` 返回 → 该策略对用户不可用 | D：见 §4 证据 G/H/I/J；C：`sites update-config --help` 仅 `--access-policy/--cpu-millicores/--memory-bytes/--qps-limit/--daily-egress-limit-bytes` |
| 6 | 自定义域名 | **不支持自有域名**。只能改「平台域名前缀」，后缀固定 `traesite.cn`（`--domain-prefix`，ASCII 字母数字+中划线、5–50 字符；`--reset` 恢复默认）；无 CNAME/证书上传/域名校验接口 | C：`sites update-domain --help`、`sites list` 返回 `site_config.domain_suffix=traesite.cn`、`hostname=37r4jd4xpihd2jr9s1h.traesite.cn`；A：文档只写「修改站点 URL」；官方宣传口径为「不用买域名，也不用配置解析」 |
| 7 | 访问权限控制 | **只有两档，且是站点级**：`public`=所有人可见（拿到链接即可匿名访问）、`private`=仅自己可见。**没有**密码、IP 白名单、团队/成员、按页控制 | A：站点详情「访问权限」只有两项；B：`DeployTargetAccessPolicy` 枚举只有 `private=1`/`public=2`，且写明「team-only access is not supported」；D：本站在 `access_policy=2`，无 Cookie 的 curl 直接 200 |
| 8 | 部署方式 | **两种入口，同一 CLI 内核**：①「我的站点」→ 新建部署（预填提示词，走对话）② 对话里挂「一键部署」插件；底层都是插件内置的 `trae-deploy` CLI。**没有**独立可下载的 CLI，也没有公开 REST API / Token | A：文档安装与使用章节；B：`SKILL.md` 规定「Use the bundled `trae-deploy` CLI for every deployment operation」；C：`trae-deploy.exe --help` 仅 `check/sites/deployments/logs` |
| 9 | 能否脚本化自动重新部署 | **能，但只能在 TRAE 会话内**。`trae-deploy` 的 `sites/deployments/logs` 全命令可脚本串联（准备源目录 → `deployments create` → `deployments wait`）；但凭据来自会话身份（`credential_type=cloud_ide_jwt` + session/project 上下文），**没有** `--token/--api-key`，也没有 webhook / GitHub 集成 / CI 触发 | C：`check` 返回 `{"credential_type":"cloud_ide_jwt","session_id_configured":true,"project_id_configured":true,"user_scope_source":"jwt_tenant"}`；B：`cli-contract.md`「Account scope, credentials, and service URL are not command-line options」 |
| 10 | 有没有构建步骤 | **StaticWeb：平台不构建**——构建必须在本地/会话内完成，只上传产物 `public/`（CLI 明确「does not… run builds」）。**FunctionWeb：有远端构建**，`build.sh` + `nodejs20` 运行时，`timeout_seconds` 60–7200 | B：`static-web.md` Prepare/Build Selection、`function-web-nodejs20.md` Execution Config |
| 11 | 页面运行时能否 fetch 外部 JSON（跨域是否被拦） | **托管侧不拦，也不帮你**。站点响应无 `Content-Security-Policy`（无 `connect-src` 限制），也无跨域代理；能否成功完全取决于**被请求那一方的 CORS 头**。实测：带 `Access-Control-Allow-Origin: *` 的 API（GitHub API）可读；不带该头的站点（trae.cn 首页）浏览器侧会被拦。**E** | D：见 §4 证据 M/N；站点响应头全集见证据 A/B（无 CSP、无 ACAO） |
| 12 | 有没有官方推荐的「外部数据源 + 前端读取」做法 | **没有专门文档**。官方文档对数据源零描述；插件契约里唯一「被官方支持」的服务端数据读取方式是 **FunctionWeb 里由 Node 进程去请求外部 API，再以同源路径吐给前端**（这样天然绕开 CORS） | A：`ide_deploy-artifacts` 全文无数据源/API 章节；B：StaticWeb 契约只允许静态文件，FunctionWeb 允许单个 Node 服务 |

---

## 3. 能做 / 做不到（清单）

### 3.1 明确能做

- 发布纯静态多页站点（含 `index.html` 入口、CSS/JS/图片/字体），HTTPS 自动、`http→https` 308 自动跳转
- 静态资源按扩展名给出正确 `Content-Type`，带 ETag / Last-Modified / `X-Content-Type-Options: nosniff`
- 文件名维度缓存策略（`--static-max-age`）+ 默认的边缘缓存（实测资源 `Cache-Control: public, max-age=0, s-maxage=120`）
- 站点级访问开关：所有人可见 / 仅自己可见；暂停 / 恢复 / 删除；部署历史与回滚（`deployments rollback`）
- 站点 URL 前缀自定义（`xxx.traesite.cn`），改完立即生效、无需重新部署
- 观测：浏览量、流量消耗、QPS 峰值、延迟（站点详情「观测数据」）
- 会话内脚本化部署（CLI 全流程可编排）
- 需要后端时：升级 FunctionWeb，用**一个** Node 20 进程提供 API、环境变量、自定义响应头（含自己写 CORS 头）、服务端拉取外部数据

### 3.2 明确做不到

- ❌ 自定义域名绑定（绑 `campus.example.com`）、自有证书上传
- ❌ 平台级配置响应头（HSTS、CSP、`X-Frame-Options`、自定义 CORS 白名单）
- ❌ 静态站的环境变量 / 构建时注入
- ❌ FaaS 式多函数（每个接口一个函数）、Python/Go 等非 Node 20 运行时、多服务/微服务
- ❌ 数据库、对象存储、部署期数据迁移、持久化磁盘写入（FunctionWeb 只允许写 `TMPDIR`，重启/重部署即失，官方明确要求「durable state 必须用外部存储」）
- ❌ 独立后台 worker / 定时任务服务
- ❌ 静态站的服务端日志（官方文档：静态站点不提供服务日志）
- ❌ SPA history 路由回退：未知路径返回 TRAE 自带 404 页，**不会**回退到 `index.html`（实测 `/no-such-page-xyz` 与 `/category/welfare` 均 404）
- ❌ 团队/成员级权限、密码访问、IP 白名单
- ❌ 对外 CI：无 API Key/Token、无 webhook、无 GitHub 自动部署（`git push` 自动发布属于字节 IGA Pages 产品，不是 TRAE 一键部署）

---

## 4. 关键实测证据（原始摘录）

### A. 站点根路径响应头（`curl -I https://37r4jd4xpihd2jr9s1h.traesite.cn/`）

```http
HTTP/1.1 200 OK
Server: volc-dcdn
Content-Type: text/html; hecate-site=37r4jd4xpihd2jr9s1h; etrc=main
Content-Length: 5423
Cache-Control: private, max-age=0, must-revalidate
Etag: "a7f9cc4dc97d542b7df8f572b53da928"
Vary: Accept-Encoding, Origin, X-Trae-App-Cors-Policy
X-Content-Type-Options: nosniff
X-Powered-By: Trae Hecate Gateway (1.0.0.206+21dc7753)
```

要点：无 `Access-Control-Allow-Origin`、无 `Content-Security-Policy`、无任何可配置的自定义头；承载为火山 CDN（`volc-dcdn`）。

### B. 静态资源（`/app.js`、`/styles.css`）

```http
HTTP/1.1 200 OK
Content-Type: application/javascript; ...
Cache-Control: public, max-age=0, s-maxage=120, must-revalidate
Vary: Accept-Encoding, Origin, X-Trae-App-Cors-Policy
```

### C. 路由回退实测

```
GET /no-such-page-xyz    -> status=404（TRAE 自带「找不到该页面」页）
GET /category/welfare    -> status=404
```

### D. 方法实测

```
OPTIONS /app.js -> 200（直接返回文件本体，没有真正的预检处理）
POST    /app.js -> 200（静态文件不区分方法，也说明没有服务端逻辑）
```

### E. CORS 探测（关键）

```
GET /app.js  Origin: https://example.com
  -> 仅 Vary: Origin, X-Trae-App-Cors-Policy，无任何 Access-Control-Allow-*
GET /app.js  Origin: https://example.com  +  X-Trae-App-Cors-Policy: *
  -> 同上，仍无 Access-Control-Allow-*
```

结论：CORS 对外暴露不可由用户开启；`Vary` 里的策略维度是网关内部预留，未开放。

### F. 配额实测（`trae-deploy sites quota`）

```json
{"site_count":1,"site_limit":100,"resource_count":1,"resource_limit":120,
 "source_upload_limits":{
   "static_web":{"max_file_bytes":"1073741824","max_files":"1000","max_total_bytes":"1073741824"},
   "function_web":{"max_file_bytes":"262144000","max_total_bytes":"262144000"}}}
```

### G. 站点配置实测（`sites list`，节选）

```json
"serving_status":1,"access_policy":2,"display_status":3,
"site_config":{"domain_prefix":"37r4jd4xpihd2jr9s1h","domain_suffix":"traesite.cn",
  "hostname":"37r4jd4xpihd2jr9s1h.traesite.cn",
  "route":{"daily_egress_limit_bytes":"10737418240","qps_limit":"100","timezone":"Asia/Shanghai"}}
```

### H. 会话凭据实测（`trae-deploy check`）

```json
{"credential_type":"cloud_ide_jwt","credential_valid":true,"region":"cn",
 "project_id_configured":true,"session_id_configured":true,
 "user_scope":"default","user_scope_source":"jwt_tenant","status":"ok"}
```

### I. 第三方 JSON 的 CORS 对照

```
GET https://api.github.com/zen   -> Access-Control-Allow-Origin: *
GET https://www.trae.cn/         -> 无 Access-Control-Allow-Origin（浏览器端不可跨域读取）
```

即：跨域能否成功由**数据源**决定，与 TRAE 托管无关。

---

## 5. 数量与硬限制

| 项目 | 数值 | 来源 |
|---|---|---|
| StaticWeb 平台上限 | 1000 个文件 / 单文件 1 GiB / 总量 1 GiB | C：`sites quota` |
| FunctionWeb 上传包上限 | 单文件 250 MiB / 总量 250 MiB（ZIP 取较小值） | C：`sites quota` |
| 部署流程的自动切换阈值 | **>99 个文件或 >50 MiB 自动改走 FunctionWeb**（Agent 侧路由规则，非平台硬上限） | B：`SKILL.md` Prepare Static Resources |
| 站点数量 | 100（当前已用 1） | C：`sites list/quota` |
| QPS 默认上限 | 100（FunctionWeb 可调 `--qps-limit`） | C：`site_config.route` + `update-config --help` |
| 日流量默认上限 | 10 GiB（可调 `--daily-egress-limit-bytes`） | C：`site_config.route` |
| 构建超时（仅 FunctionWeb） | 60–7200 秒 | B：`function-web-nodejs20.md` |
| 计费 | 站点上线后持续运行会消耗积分（当前限免期暂不消耗） | A |

> 实务提醒：虽然平台允许 1000 个文件，但走 Agent 部署流程时超过 99 个文件就会被自动转成 FunctionWeb——做「每条信息一个页面」的多页站要提前规划文件数。

---

## 6. 对「校园信息聚合站」的能力映射

### 6.1 纯静态方案能到什么程度

完全够用且最稳的形态：

- 信息卡片列表、分类筛选、关键词搜索、截止时间倒计时、状态标记（已核实/待核实）—— 全部是浏览器端逻辑，实测的现有站点已经在做；
- 数据以**同源静态文件**（如 `data/benefits.json`）打进包里，前端 `fetch('./data/benefits.json')`，**零 CORS 风险**（同源）；
- 部署后链接固定、可分享、可回滚、可改 URL 前缀。

必须接受的三个限制：

1. **数据更新 = 重新部署**（没有接口、没有后台、没有定时抓取）；每次更新是一个新部署版本，可在「部署历史」回滚；
2. **不能做 history 路由**（`/benefit/123` 会 404），只能 hash 路由（`#/benefit/123`）或整页多文件；
3. 数据文件不要超过 99 个文件 / 50 MiB 的 Agent 路由阈值（单文件聚合 JSON 最省事）。

### 6.2 静态 + 外部 API 方案（风险最高，不推荐作为主路径）

能跑，但成败取决于第三方：

- 只能接**明确带 `Access-Control-Allow-Origin`** 的公开 API（如 GitHub API 实测 `*`）；
- 大多数校园/教务/商家接口不带 CORS 头、或需要鉴权（带密钥放前端即泄露）；
- 无任何官方文档背书，出问题无法归因平台。

### 6.3 FunctionWeb 方案（唯一能「真聚合」的路径）

用**一个** Node 20 进程做聚合层，可以做到静态站做不到的事：

- 服务端定时/按需拉取外部数据（绕开浏览器 CORS），前端只请求同源 `/api/...`；
- 自己写响应头（含 CORS、缓存策略）——因为响应头由你的 Node 代码产生，平台不拦；
- 环境变量放 API Key（`runtime.environment`）；
- 有限进程内定时逻辑（如 `setInterval` 刷新内存缓存）。

仍然做不到：持久化存储（进程重启/重部署即丢，必须接外部数据库或对象存储）、多服务拆分、独立 worker、部署期迁移。

**代价**：需要从「三个静态文件」升级为一个 Node 工程（`build.sh` / `run.sh` / 锁定 Node 20 兼容 / 监听 `0.0.0.0` 与 `PORT`），且文件数一旦超阈值也会被动切到这条路。

### 6.4 推荐路线

| 阶段 | 建议 | 理由 |
|---|---|---|
| 比赛演示 / 短期上线 | 6.1 纯静态 + 同源 JSON | 现有站点已达标，风险最低，实测可用 |
| 需要「数据自己动」 | 6.3 FunctionWeb 单进程聚合 | 唯一被官方支持的服务端路径 |
| 需要自定义域名 / 团队权限 / 数据库 / Git 自动部署 | **迁出 TRAE 托管**（对象存储+CDN、Vercel/Netlify、云函数等） | 这四项在「我的站点」官方口径内均无接口 |

---

## 7. 未证实 / 需注意的点（不夸大）

1. **`private`（仅自己可见）站点的鉴权机制未实测**：官方只说「只有你自己可以通过链接访问」，未说明是登录校验、还是带签名链接；未做验证，不做结论。
2. **FunctionWeb 的 `environment` 本次未实测部署**：结论来自插件契约中的 execution config schema，属文档支持级别（B），未跑过真实函数部署。
3. **浏览器端 fetch 的最终行为未做端到端实测**：结论基于站点响应头（无 CSP、无 ACAO）+ 同源策略标准推导（等级 E）；若要 100% 确认，需要临时改造一个测试页在浏览器里跑一次。
4. **`X-Trae-App-Cors-Policy` 的真实用途未知**：实测无法通过该请求头开启 ACAO，判断为网关内部维度，但官方无任何说明。
5. **第三方资料存在矛盾**：火山引擎一篇 IGA Pages 文章写「TRAE 中国版当前未提供一键部署能力」，与官方文档（2026-12-01）和本次实测不符，判断为过时内容，以 `docs.trae.cn` 为准。
6. **积分消耗规则会变**：官方标注「当前限免期」，长期成本需重新核对。

---

## 8. 依据链接

- 官方文档（产物部署 / 我的站点）：https://docs.trae.cn/ide_deploy-artifacts
- 官方文档索引（确认无独立托管/CORS/域名专题页）：https://docs.trae.cn/llms.txt
- 插件市场（一键部署）：https://docs.trae.cn/ide_marketplace
- 插件契约原文（本机）：
  - `C:\Users\keyan\.trae-cn\plugins\trae-remote-official\deployment\0.0.58\skills\deployment\SKILL.md`
  - `...\references\static-web.md`
  - `...\references\function-web-nodejs20.md`
  - `...\references\cli-contract.md`
- 实测站点：https://37r4jd4xpihd2jr9s1h.traesite.cn （本站，`access_policy=public`）
