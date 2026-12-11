# Herdr Web

连接当前 Herdr Core 的独立网页客户端。Node.js 服务运行在安装 Herdr 的机器上，复用已有本机/SSH 终端；桌面 App 与网页的焦点、弹窗和选中标签相互独立。

当前已迁移终端、Files、代码/文件搜索、Git Changes 与便签的主要工作流，仍不是全部原生 mod 的等价移植。

## 启动

需要 Node.js **22.12+**、PATH 中可用的 `hc`、桌面 Chrome / Chromium 系列浏览器。Files 需要目标机器有 Python 3；搜索另需 rg，Git 功能需 git；不安装远端插件。终端协议已在 core **0.1.23** 上实测；较旧版本通过握手检测，其他 Chromium 浏览器需自行验证键位。

```sh
cd web
npm ci
npm run keygen
npm run build
npm start
```

打开 <http://localhost:4318>，输入 `web/.env` 中的 `HERDR_WEB_KEY`，再点击「进入全屏沉浸模式」。`keygen` 创建权限 0600 的 `.env`，不会输出或覆盖已有密钥；已有文件时直接使用，或自行编辑配置。`.env`、依赖和构建产物均不提交。

也可以从仓库根目录运行 `npm run web:build` / `npm run web:start` / `npm run web:test`。生产启动直接执行 Node.js 服务，前端必须先构建，不依赖 Vite 开发服务器。

登录后可选择沉浸模式或普通窗口/手机受限模式，选择前不连接 core。浏览器要求由用户点击进入全屏，所以入口页仍提供登录和进入按钮。沉浸模式全屏成功但 Keyboard Lock 失败不进入工作区，可返回选择受限模式。退出全屏立即隐藏并禁用工作区、释放网页 viewer；终端和 Agent 继续运行。长按 Esc 可以退出浏览器键盘锁定。

## 支持范围

| 功能 | 当前行为 |
| --- | --- |
| 密钥验证 | 服务端验证；HttpOnly / SameSite=Strict cookie，8 小时到期；注销立即断开该会话 WebSocket |
| Spaces / Tabs | 读取 core 的 `herdr-app` 文档；保留机器归属和现有分屏方向，网页独立选中 |
| Agents | 按 Space 分组，显示机器名、数量与状态，可折叠；子 Agent 沿父终端归属，无法确定归属时独立显示；点击同时切换对应网页 Space/Tab |
| 侧栏布局 | 拖动右边缘调宽（200–480px，保留终端空间）；拖动工作空间 / Agents 分隔线调整上下比例；双击重置、方向键微调，浏览器记住尺寸 |
| 现有终端 | xterm.js 实时输入输出、滚动、尺寸变化、鼠标字节、粘贴、浏览器剪贴板 |
| 全部会话 | ⌘/Ctrl K 按标题、路径、地址筛选，最多显示 100 条 |
| 终端查找 | ⌘/Ctrl F，Enter / ↑ / ↓ 跳转，Esc 返回终端 |
| 标签页切换 | 点击标签，或 Ctrl Shift [ / ] |
| Files | ⌘/Ctrl Shift E；目录浏览、隐藏文件开关、CodeMirror 编辑、行号/语法、⌘/Ctrl S 原子保存；未保存离开确认（切换文件等待期间的新输入也会再次确认）、外部冲突重新加载/强制覆盖 |
| 文件内查找 | Files 内 ⌘/Ctrl F，基于未保存文本；大小写、全词、正则与循环跳转 |
| 文件搜索 | ⌘/Ctrl P；路径/名称模糊匹配，空输入不枚举，最多 200 个候选 |
| 代码搜索 | ⌘/Ctrl Shift F；大小写/全词/正则、包含/排除 glob、隐藏/ignore 开关；按文件分组，点击/Enter 打开 Files 定位 |
| Git Changes | ⌘/Ctrl Shift G；工作区暂存/未暂存/未跟踪分组、基于 merge-base 的分支改动、基线切换、隐藏未跟踪、虚拟 Diff/行内高亮与全文跳转 |
| 当前行 Blame | Files 顶栏 Blame；按当前光标行查询，展示作者/提交，按需解析 GitHub PR 或 GitLab/兼容仓库 MR 链接 |
| 便签 | ⌘/Ctrl Shift N；按 Space 卡片展示，⌘/Ctrl N 新建，Esc/⌘W/⌘Enter 关闭编辑器并保存；移除确认后保留文件 |
| 断线 | 1–15 秒退避重连，重新读取快照并 attach 同一终端，不重启任务 |
| 退出 | 退出全屏、关闭网页或停止服务仅断开客户端 |

尚未迁移新建/调整空间结构和完整 Tab 关闭逻辑、临时终端、通知信箱、远端资源监控、hopen/hget 事件消费和下载。Blame 当前是手动查询光标行，未迁移整页逐行视图/自动光标跟踪。原生 mod pane 仍显示未迁移提示，可通过网页顶栏打开对应功能。系统通知、图片粘贴、Kitty 图形/特殊键盘协议与桌面端的全部一致性尚未验证。xterm 自动回复当前与普通输入共用 DATA；未使用私有 xterm API 区分自动回复。

Files 与搜索打开时固定机器、目录及空间，不随之后终端焦点变化。目录按需枚举，最多 1,500 项；编辑上限 1 MiB、UTF-8 普通文件，保留 CRLF 和权限/软链接。保存通过 `machine.exec` 的 stdin 传文本，以 SHA-256 检查原内容，同目录临时文件再原子替换；本服务同一路径写入串行。外部进程与最终替换间仍有极短的竞争窗口，属于文件系统无跨进程条件替换原语的限制。断线/退出全屏保留当前网页内未保存编辑，刷新/关闭网页会提示离开；未将源码草稿写入持久状态。语法包首次打开文件才加载（JS/TS、Python、C/C++、JSON、Markdown）。

搜索复用原生 Python worker/RPC：800ms 防抖、Enter 立即执行、25 秒扫描、2,000 行/2 MiB 总内容结果、单文件 2 MiB、160 行一批、两次 poll 至少 180ms、同次搜索复用独立控制连接、空输入/关闭取消任务。rg 0.10 参数兼容；有超时/截断提示。文件名模式按有界 top 200 替换快照，按路径选择。结果/源码不落盘，无索引或后台常驻搜索进程。查询历史与最近文件暂未迁移。

Changes 的 Git 读取沿用禁 optional locks/fsmonitor/autoRefreshIndex，路径走 argv 与 literal pathspec，无后台轮询，不提供 Git 暂存/提交写操作。Diff 最多 4,000 行；大输出拒绝显示不完整结果。分支筛选“仅已提交”沿用原模块的文件级语义，带本地改动的文件整体归入“本地”。

便签文件保存在运行 Node 服务的机器 `~/Documents/herdr_sticky_notes/`，使用首行 45 字和日期命名、避重名，外部冲突另存；最多 300 张、单张 128 KiB。网页索引独立存放在 `HERDR_APP_HOME/data/sticky-notes-web/index.json`（默认 `~/.config/herdr-app`），不与原生 App 的便签索引双向合并。改标题另存时保留旧文件，清空和移除卡片也保留已保存文件。正常关闭编辑器/便签本时保存；意外断网/退出全屏仅保留网页内文本，恢复全屏后可以继续，尚无服务端崩溃草稿恢复。

界面采用石墨灰底色与低饱和绿色选中态，提供线条图标、会话搜索入口、独立滚动的 Spaces/Agents 区域和紧凑终端边框。侧栏尺寸仅保存到浏览器 localStorage，不写入 Herdr 配置、不保存终端内容。Space 分组按机器限定的 ID 判断，不按名称或 cwd 猜测。

同时查看同一终端时，core 按最后活动 viewer 决定终端尺寸。网页获得焦点或输入时可能触发桌面端同一终端重排，这是共享 PTY 的行为。每个浏览器连接最多显示 8 个终端，每个终端保留 5,000 行浏览器滚动历史、初次请求 1,500 行 core 历史。

全屏锁定不意味着能接管操作系统保留键。除已接入 Files/搜索/便签上下文的键位外，未实现的 ⌘/Ctrl W、N、T、R、L 等浏览器冲突操作会在收到事件时被拦截并提示。操作系统截获的组合键无法保证送达网页。Chrome 扩展也可能影响快捷键。

## 从另一台电脑访问

远程浏览器必须使用 **HTTPS**，普通局域网 `http://IP:4318` 无法满足 Keyboard Lock 的安全上下文要求。可用 SSH 隧道保持 localhost：

```sh
ssh -N -L 4318:127.0.0.1:4318 user@herdr-host
```

然后在访问端打开 <http://localhost:4318>；服务端仍使用默认 origin。或者在反向代理上终止 HTTPS：

```dotenv
HERDR_WEB_HOST=127.0.0.1
HERDR_WEB_PORT=4318
HERDR_WEB_ORIGIN=https://herdr.example.com
```

代理必须转发 WebSocket Upgrade，并保留浏览器-facing Host 和 Origin。只接受配置的一个精确 origin；不信任 `X-Forwarded-*`。HTTPS origin 使用 Secure cookie。示例 Nginx location（放入已配置证书的 HTTPS server）：

```nginx
location / {
    proxy_pass http://127.0.0.1:4318;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 75s;
}
```

也可以配置 `HERDR_WEB_TLS_CERT` / `HERDR_WEB_TLS_KEY` 直接提供 HTTPS，并用 `HERDR_WEB_HOST` 选择监听地址。证书必须被客户端信任。`HERDR_WEB_HC` 可覆盖 hc 可执行文件路径；`HC_SESSION` / `HC_SOCKET` 等沿用 core 的选择规则。

服务不记录密钥、终端输出或查询内容；会话仅保存在服务内存，重启服务后重新登录。登录按连接来源限速，代理后多个客户端会共用代理的额度。所有控制接口和 WebSocket 都验证登录与 Origin，最多 8 个并发网页连接。输入和输出队列有界，core CREDIT 在 xterm 实际消费输出后才返回。

## 验证和架构

```sh
npm test
npm run build
npm run test:browser          # 本机已安装 Google Chrome
npm run test:browser:headed   # 可见浏览器手动观察
```

浏览器测试启动独立 core session、独立 socket/XDG 目录与 Python 回显终端，覆盖真实 Chrome 全屏/键盘锁定、认证拒绝、输入输出、400 KB 连续输出流控、WebSocket 故障重连、退出全屏和锁定失败，以及侧栏横纵拖拽、尺寸恢复、分组折叠/跳转与窄屏布局，文件搜索→打开→编辑→保存/冲突、全文搜索、Git 两种视图和便签保存/移除。文件测试覆盖 CRLF、特殊路径、权限、软链接、超限和并发冲突。测试不会操作用户现有终端。测试截图写入 gitignored `artifacts/`。

`server/core.js` 实现 [herdr-core generation 1 framed 协议](https://github.com/herdrdev/herdr-core/blob/main/schema/README.md)，通过 `hc connect` 接入，无 shell 命令拼接。`server/bridge.js` 将受限的 viewer 操作转接 WebSocket；状态事件在内存合并，文档变更/重连时才重读布局，没有周期性轮询。网页端在本地绘制界面，不调用 `herdr-app do`，不更改 App 焦点，也不直接改写其配置文件。

构建通过仓库相对路径复用 Agent 标题、Git Diff/分组、Blame/MR、便签命名与搜索高亮/列号逻辑；服务端读取仓库内搜索 worker/RPC 并按次携带到目标机器。`web/` 需要与仓库一起保留，不能单独复制源码目录后构建。

便签现在直接复用 `mods/sticky-notes/persistence.js` 的保存流程（命名、重名重试、CAS 冲突另存、索引提交顺序）。原生端注入 `readTextFile/writeTextFile`，网页端注入 Node 文件操作与 SHA 校验；两端保留现有各自索引，不做数据迁移。网页端保留改名前的旧文件，原生端仍仅在新索引提交后清理未被外部修改的旧文件。带 `(2)` 等后缀的网页便签正常编辑会更新原文件，不再反复生成副本。

共享文件更新后，两端需要分别打包/部署才生效：原生安装器将共享文件放在模块本目录，Web 发布时携带仓库内对应文件并重启服务。业务重构本身不自动安装或热替换正在运行的 App 模块。

Files 保存内核也已共享：Web 导入 `mods/code-search-files/file-save.js` 的 `REMOTE_WRITE_PY` 并使用 stdin 入口，原生 SSH 继续使用原有 base64 分片入口，共用临时文件写入、权限保留和原子替换逻辑。原生本机仍调用 Herdr 原生 CAS 文件 API，不增加 Python 依赖。Web 的有界读取/保存、严格权限报错及最终摘要复核保留为入口策略。定向安装可用 `python3 scripts/install.py --only code-search` 同步两类搜索与 Files，另用 `--only sticky-notes` 同步便签，不改键位或布局。

搜索生命周期也已共享 `mods/code-search/task.js`：启动 argv、RPC 校验、worker 退出/错误、单飞轮询、启动超时与有界取消重试。800ms 防抖、180ms 轮询、40s worker 超时使用同一组常量；原生 `cx.sleep` 和 Web core 连接仍由各端适配，UI/历史/最近文件不改。切换任务后旧 poll 返回值会被丢弃；Web 增加与原生一致的 10 秒未就绪判断，报错后取消旧任务。搜索 worker 与 RPC Python 文件未改动。

## 加密连接档案与脱离 MacBook 部署

连接档案只包含连接配置，**不包含 SSH 私钥、SSH agent、CloudIDE 登录票据或运行中进程**。AES-256-GCM + 随机盐/IV + scrypt（N=32768/r=8/p=1），文件权限 0600；认证成功后才解密到服务端会话内存。连接目录 API 只返回名称和 ID；密钥错误或文件被修改会拒绝加载。登录密钥 `HERDR_WEB_KEY` 与档案密钥可以不同；导出时设置 `HERDR_VAULT_KEY`，否则使用登录密钥；浏览器的档案密钥输入留空表示复用登录密钥。

在目前能访问远端的机器导出（不覆盖已有文件）：

```sh
cd web
npm run connections -- export connections.vault
# 也可以在路径后指定一个或多个 hc machine name
npm run connections -- check connections.vault
```

普通 SSH 解析为实际 hostname/user/port/proxyJump；依赖 ProxyCommand 的 CloudIDE 连接保存为 `ssh-config` 档案及迁移说明，部署机器需要同名 SSH Host、连接工具和登录态。保存的 ProxyCommand **不会自动执行或安装**，运行时仅采用部署机器自己的 SSH 配置。已知远端 core ID 写入档案并在握手校验，目标身份改变时需核对并重新导出。known_hosts 严格检查，不关闭主机验证，不转发 SSH agent。

手工配置的示例在 `deploy/ssh-profiles.example.json`、`deploy/local-profiles.example.json`。生成加密档案：

```sh
npm run connections -- pack connections.vault deploy/local-profiles.example.json
```

把整个仓库（含已构建的 `web/dist`，或在部署机器重新构建）和加密档案放到常在线机器，在 `web/.env` 设置：

```dotenv
HERDR_WEB_VAULT=/absolute/path/connections.vault
HERDR_WEB_KEY=your-random-login-key-at-least-32-characters
HERDR_WEB_HC=/home/developer/.local/bin/herdr-core
HERDR_WEB_ORIGIN=https://your-web-origin.example.com
```

浏览器登录解密后可选择连接。每个浏览器会话选一个远端 core，空间与终端实时从该 core 读取。SSH 模式服务直接执行 `ssh … herdr-core connect`，**不经过 MacBook core**；local 模式直接连接服务所在空间自己的 core。在 CloudIDE 空间内运行是最少依赖的方式，不需要把 MacBook SSH 凭据迁过去。不同连接间不迁移网页未保存编辑；先保存/放弃再切换。

`npm start` 在 `web/` 内执行；任意 cwd 可用 `npm --prefix /absolute/path/herdr_mods/web start`。构建要求 Node 22.12+；已构建产物的服务端也在 Node 20.20.2 验证过，可用 `node --env-file=.env server/main.js`（cwd 为 web），只需生产依赖 `ws`。Linux user-systemd 示例见 `deploy/herdr-web.service.example`，路径需调整。测试部署使用 hc 的独立后台终端并不依赖 SSH 会话寿命，但不保证空间停止/回收后自动恢复；常驻服务应配置进程管理与空间保活策略。

MacBook 关机不影响远端部署的 Web/core，但**远端空间必须保持运行，访问设备必须能到达 HTTPS 入口或 SSH 隧道**。CloudIDE/企业 SSO、网络入口、端口配额仍由平台控制；加密档案不绕过这些要求。没有 HTTPS 入口时，可从任意已配置 SSH 的电脑运行：

```sh
ssh -N -L 4318:127.0.0.1:4318 your-cloudide-host
```

服务 origin 对应 `http://localhost:4318`，访问该地址即可。手机通常应使用平台提供的已认证 HTTPS 入口。

## 普通窗口与手机受限模式

登录后选择「普通窗口 / 手机接入」，无需 Fullscreen 或 Keyboard Lock，仍要求 HTTPS/localhost。桌面 Chrome 已实测，手机以 Chrome 的 390px 视口与移动 UA 测试；未宣称真机 iOS/Android 兼容性全部验证。

受限的是**键盘接管能力**，不是账号权限：Files/搜索/Git/便签仍可通过按钮使用，普通文字和终端输入可用；网页不拦截应用级快捷键，Ctrl/Cmd W/T/N/L/R/P/F/S/K 等浏览器组合键不送入终端/编辑器。触控栏提供 Esc/Tab/↑/↓/Ctrl C/Enter，手机侧栏用「空间」按钮展开。

沉浸模式终端内 `⌘W` / `Ctrl W` 打开结束当前终端的确认框；确认会结束真实终端及依赖进程（桌面端同步受影响），**不是只关闭网页连接**。Files 内依然是收起 Files 并检查脏文件，便签内依然是保存/关闭卡片。受限模式用「结束当前终端」按钮，不接管浏览器关闭标签页。Chrome 全屏 Keyboard Lock 的真实按键测试已验证 Cmd W 确认和取消后终端继续运行。
