# ZhiVault

> 命名说明：产品、扩展、数据库与配置键统一命名为 **ZhiVault**；仓库文件夹名 `ZhiHub` 是历史目录名，改目录名不影响代码运行。IndexedDB 历史库名 `zhihub-scanner` 为兼容已有浏览器缓存而保留。

ZhiVault 是一套纯本地运行的个人知乎知识库系统。它把“两度关注扫描 → 答主主页采集 → 后台 AI 提纯 → 无裂图阅读 → Obsidian ZIP 导出”拆成薄采集扩展、FastAPI 本地服务和 React 宽屏管理台三层。

数据写入本机 `backend/data/zhivault.db`，服务只监听 `127.0.0.1:8765`。插件不需要打包，管理台也不依赖云端数据库或 Redis。

## 架构

```text
zhivault/
├── extension/                 Chrome MV3 薄采集端
│   ├── manifest.json
│   ├── background.js
│   ├── content.js             知乎同源请求与错误分类
│   ├── sidepanel/             两度关注扫描 + 主页采集控制台（含后端地址配置）
│   └── utils/
│       ├── rate_limiter.js    三档频率、阅读停顿、自适应退避
│       ├── keep_awake.js      防休眠与系统通知
│       ├── db.js              本地 IndexedDB 缓存
│       └── api_client.js      与本地后端通信（自动携带 Token，支持自定义地址）
├── backend/
│   ├── app/
│   │   ├── main.py            FastAPI 入口、CORS、静态管理台
│   │   ├── security.py        本地 Token 鉴权、Host/Origin/CSRF 防护中间件
│   │   ├── database.py        SQLite WAL + 外键
│   │   ├── models.py          6 张核心表
│   │   ├── routers/           ingest / tasks / radar / contents / ai / export / proxy
│   │   └── services/          清洗、AI Worker、密钥加密、ZIP 导出
│   ├── data/                  本地 SQLite、访问令牌与加密密钥（均不入库 Git）
│   ├── tests/                 pytest
│   └── requirements.txt
├── frontend/                  React + TypeScript + Vite + Tailwind + shadcn 风格组件
│   └── src/pages/             雷达、采集台、内容库、AI 与导出
└── tests/                     扩展 E2E、管理台 UI smoke、频率单测
```

## 一键启动

需要 Python 3.11+ 和 Node.js 20+。Windows、macOS、Linux 命令一致。

Windows 可以直接双击仓库根目录的 `start-zhivault.cmd`。脚本会自动检查并安装缺失依赖、按需构建管理台、在后台启动本地服务、等待健康检查通过并打开 `http://127.0.0.1:8765`；如果服务已经运行，则直接打开管理台。

也可以从 PowerShell 手动运行：

```powershell
python -m pip install -r backend/requirements.txt
npm --prefix frontend install
npm --prefix frontend run build
python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8765
```

启动后打开：

- 管理台：`http://127.0.0.1:8765`
- API 文档：`http://127.0.0.1:8765/docs`
- 健康检查：`http://127.0.0.1:8765/api/health`

也可以使用脚本：

```powershell
npm run build
npm start
```

开发管理台时，另开一个终端运行 `npm --prefix frontend run dev`，访问 `http://127.0.0.1:5173`；Vite 会把 `/api` 代理到 `8765`。

## 加载扩展

1. 先确认本地后端已在 `127.0.0.1:8765` 启动。
2. 打开 `chrome://extensions/`，开启“开发者模式”。
3. 点击“加载已解压的扩展程序”，选择仓库里的 `extension/` 目录。
4. 打开并登录 `https://www.zhihu.com/`，点击工具栏中的“ZhiVault 采集器”打开 Side Panel。

扩展权限只包含 Side Panel、标签页、脚本注入、存储、防休眠、通知，以及知乎和本地后端的访问权限。

## 本地安全机制

- **API Token 鉴权**：除 `/api/health`、`/api/auth/token` 和公开图床代理 `/api/proxy/image` 外，所有 `/api/*` 接口都要求 `X-ZhiVault-Token` 请求头。令牌首次启动时生成在 `backend/data/auth_token`（也可用环境变量 `ZHIVAULT_API_TOKEN` 覆盖），不入 Git。
- **Web / 扩展自动携带令牌**：FastAPI 托管管理台页面时会自动注入令牌；Vite 开发模式由前端自动调用 `/api/auth/token` 获取；扩展同样自动获取并缓存令牌。手动调用 API 时可先请求 `GET /api/auth/token` 获取令牌。
- **CORS 与跨站防护**：`allow_credentials=False`，不再放行任意 `chrome-extension://*` 的凭据请求；中间件额外校验 `Host`（仅本机回环地址，防 DNS Rebinding）、`Origin`（仅回环 HTTP 与扩展来源）与 `Sec-Fetch-Site`，跨站网页无法读取本地接口或令牌。设置 `ZHIVAULT_EXTENSION_ID` 可进一步锁定唯一扩展 ID。
- **API Key 加密落盘**：数据库中只保存密文。Windows 使用 DPAPI（当前系统用户绑定），其他平台使用 `backend/data/secret.key` 本地密钥加密；历史明文 Key 首次读取时自动迁移为密文。修改 AI Base URL 而未填写新 Key 时，测试连接/拉取模型不会复用旧 Key 发往新地址。
- **扩展后端地址可配置**：侧边栏底部“本地后端”可修改后端地址（支持自定义端口或局域网/远程地址）。本机回环任意端口直接生效；非本机地址保存时会通过 `chrome.permissions.request` 请求该主机访问权限。

## 使用流程

### 1. 两度关注扫描

在扩展侧边栏的“关注扫描”页留空起点或填入主页链接/`url_token`，点击“开始扫描”。扫描在知乎标签页内携带当前登录态逐页请求，结果会持续同步到本地后端。

遇到验证码时任务进入“待验证”，在知乎页面人工完成后点击“验证后继续”，会从失败的这一页恢复。侧边栏关闭时任务也会停在最后一个完整页面。

扫描频率固定为严格串行：正文请求 `2–4s`、热评 `2.5–5s`，每 `30–40` 次进入 `20–40s` 冷却，并有 12% 概率插入 `6–12s` 阅读停顿。连续成功 30 次会缓慢降低退避倍率。

### 2. 答主雷达与采集队列

打开管理台首页“答主雷达”，可选择某一个一级关注者查看其关注列表，或按全部一级关注聚合共同关注排行。支持按昵称/简介搜索、最低共同关注、最低粉丝数、隐藏一级关注，以及共同关注数、粉丝数和昵称排序，并一键加入全量或增量任务。

在“采集控制台”可粘贴任意知乎主页链接创建任务，查看 `回答 → 文章 → 想法 → 热评 → 完成` 阶段进度，并暂停、继续或重试失败任务。

### 3. 扩展主页采集

在侧边栏切到“主页采集”：

1. 输入主页链接/`url_token`，或点击“识别当前页”。
2. 选择频率预设：均衡档、保守挂机档、试探快速档。
3. 点击“创建并开始”，或领取 Web 管理台已排队的任务。
4. 正文每页写入后立即更新 `paging.next` 断点；正文阶段结束后单独同步 `comment_v5` 首页热评，不递归抓子评论。

增量任务连续命中 5 条已入库内容会提前结束当前内容类型，继续下一阶段。

### 4. 内容库阅读

“内容库”支持按作者、内容类型、AI 分类、处理状态、推荐/过滤、最低字数、最低评分、最低赞同、最低评论、隐藏盐选截断、关键词和回收站筛选，并可按评分、入库时间、赞同、评论或发布时间排序。右上角“导出当前结果”会直接导出当前筛选集。

点击条目打开右侧宽屏阅读抽屉。正文在读取时从原始 HTML/想法 JSON 清洗为 Markdown，公式渲染为 KaTeX，图片经 `/api/proxy/image` 代理并带本地缓存头。抽屉内可人工改分类、评分、推荐状态或移入回收站。

### 5. AI 提纯

进入“AI 与导出”：

1. 填写兼容 OpenAI 协议的 Base URL、API Key 和 Model；可自动读取 `/models`，也可手动输入模型名。
2. 点击“保存配置”，再“测试连通性”。API Key 加密后写入本机 SQLite，读取配置时不会回传明文。
3. 选择思考强度（默认 `low`，也支持 `medium`、`high` 或关闭）；供应商不支持 `reasoning_effort` 时自动回退。
4. 调整预设分类、筛选偏好、最小纯文本字数、最小赞同数和并发数（1–5）。默认提供 14 个领域分类与“其他杂谈”兜底。
5. 先看 Token 预估，再“随机试跑 5 篇”；试跑不会修改数据库状态。
6. 启动全量 AI 或暂停；后台队列会实时展示最近处理的分类、评分和摘要，失败项可单独重置重试。

本地 Ollama 可把 Base URL 设为 `http://127.0.0.1:11434/v1`，API Key 填任意非空占位字符串。

模型只接收：标题 + 正文前 1000 字 + 正文末 500 字 + 最多 3 条热评（每条 80 字）。不会发送知乎 Cookie、原始 HTML 或完整登录态。

### 6. Obsidian ZIP 导出

在“AI 与导出”底部可按作者、内容类型、分类、处理状态、推荐结果、最低评分、最低字数、最低赞同、最低评论和回收站筛选，并配置目录组织后导出 ZIP。

导出包包含：

- 完整 YAML Frontmatter
- AI 摘要与正文 Markdown
- 热门评论
- `00_AI精选总览.md` 分类索引表与相对路径链接
- `{YYYY-MM-DD}_{标题}_{id}.md` 安全文件名

## 自动验证

先启动本地后端，再运行完整验证：

```powershell
npm run check
npm test
npm run test:ui
npm run test:e2e
```

- `check`：扩展 JS 语法、前端 TypeScript、后端字节码检查
- `test`：扩展限速与 URL 单测 + 后端 29 项 pytest（清洗、公式、想法、评论、AI Worker、模型接口、筛选、雷达、ZIP，以及鉴权、防 SSRF、密钥加密、外链协议安全测试）
- `test:ui`：Seed 演示数据，用浏览器检查四页、阅读抽屉、KaTeX 与 390px 窄屏无横向溢出
- `test:e2e`：真实加载 MV3 扩展，验证验证码暂停恢复、两度关注聚合、主页正文与热评采集

E2E 会优先读取 `CHROME_PATH`，否则查找本机 Playwright Chromium 或已安装的 Chrome。

## 防封策略

| 档位 | 正文列表 | 热评 | 长冷却 |
| --- | --- | --- | --- |
| 均衡档（默认） | 2.0–4.0s | 2.5–5.0s | 每 30–40 次，20–40s |
| 保守挂机档 | 4.0–8.0s | 6.0–12.0s | 每 25 次，45–90s |
| 试探快速档 | 1.2–2.5s | 1.8–3.2s | 每 40 次，15–25s |

所有知乎请求严格串行。触发 `403`、`429` 或验证码后，人工恢复会把退避倍率上调至 `1.5`，再次触发升至 `2.0`、上限 `2.5`；连续成功 30 次后每次回落 `0.1`，最低回到 `1.0`。

## 数据与限制

- SQLite 启动时启用 `WAL`、`NORMAL` 同步和 `foreign_keys=ON`。
- ZIP 导出按 200 条一批游标读取，在线程池内增量写入临时文件并流式返回，大批量导出不会长时间阻塞事件循环或把整库正文堆在内存里；服务关闭时会先停止后台 AI Worker（最多等待 5 秒让当前批次收尾）。
- 图片代理逐跳校验重定向目标仅限 `zhimg.com` 且解析到公网 IP，限制仅允许常见位图类型、最大 12MB，防止开放重定向 SSRF 与超大文件拖垮内存。
- 正文入库时只计算纯文本长度和盐选截断标记；清洗与图片代理延迟到阅读时执行。
- 知乎若调整动态签名，`content.js` 会把它归类为验证失败并暂停，不会尝试绕过签名或验证码。
- 插件上报后端失败时会把关注批次暂存在扩展本地存储，后续批次会自动重试，不会阻塞知乎扫描。
