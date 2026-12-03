# Herdr Code Search 开发指南

本文件适用于整个项目，整理自 2026-12-01 的开发会话及当前源码。用于后续开发交接；具体接口以接收方已安装 Herdr 版本为准，后续用户要求优先。用户使用说明见 [README.md](README.md)。

## 用户需求与已确定的交互

- 为 **Herdr App 的 SSH 远端机器**提供类似 VS Code 的代码文本搜索，同时支持本机目录。不是 Herdr TUI 插件，也不是 VS Code 扩展。
- **低内存、响应快**是核心要求。保持按需搜索、远端执行、有界结果、可取消、虚拟列表；不要默认引入全仓索引、常驻服务或代码库同步。
- 用户明确要求不同文件的结果容易区分，尽可能多显示结果。当前采用文件分组、标题底色、文件名/目录/命中数、普通文本匹配高亮；文件标题 38px、匹配行 28px；分组可折叠。
- 搜索弹窗宽高均为应用窗口的 90%，高级筛选默认收起。不要恢复初版大量留白、重复路径的双行结果和底部预览布局。
- **点击命中行必须在 Herdr 的 Files 面板展示目标文件**，同时关闭搜索弹窗并定位代码行；↑↓ 选择、Enter 打开。初版的 nvim 新标签页跳转已经被替换，不是当前默认行为。
- 搜索绑定打开时的机器、目录、space/tab；不要在结果点击时根据新的焦点重新推断机器。
- 支持大小写、全词、正则、包含/排除 glob、隐藏文件和 ignore 开关。快捷键为 `cmd-shift-f` / `ctrl-shift-f`，已有冲突绑定跳过。
- 新增 **⌘P 文件模糊搜索**：文件名/路径的连续片段或顺序字符缩写，空格分词全部匹配；文件名匹配优先。回车或点击仍走 Files 联动，不跳到外部编辑器。用户明确授权将官方 `cmd-p` picker 迁移为文件搜索，原 picker 保留命令面板入口；无关自定义绑定不覆盖。
- 用户补充要求：空输入（含纯空格）不启动搜索，打开面板也不枚举文件；清空输入立即取消任务并清空结果。原 picker 快捷键改为 **Cmd+Option+P**，Herdr 配置键名为 `cmd-alt-p`。
- **Cmd+Shift+E** 切换 Files：Files 可见且 panel-body.active 为 files 时 hide；其他情况先 select Files 再 show。`files-panel` 瞬时入口执行后关闭自身。不要只 toggle panel（可能仍显示 Changes），也不要向隐藏 Files 发送 mod command（只送达可见实例）。
- **Files 当前文件内查找**：正文内 `⌘F` / `Ctrl+F` 或顶栏「查找」打开并聚焦搜索框；支持选区预填、大小写、全词、正则、循环跳转与 Blame 视图，`Esc` 关闭后回到正文。搜索已加载文本（含未保存编辑），UTF-16 偏移，最多 5,000 个匹配，无额外 worker。Herdr 0.1.18 的 `EditorState` / `InputState` 有更深层的 `Input` key context，`cx.bind_keys` 必须使用 `CodeSearchFiles || (CodeSearchFiles > Input)`，仅根节点 `CodeSearchFiles` 或 `on_key_down` 会被原生 `input::Search` / `input::Escape` 抢先。重载 `keys.json` 会清掉 `cx.bind_keys`：安装器先合并键位再加载模块，内容不变时禁止重写 keys 文件；手动修改键位后需要重新加载 Files 模块。`mod:code-search-files` 保留直接命令入口；原生 action 与模块命令统一由 `handleCommand` 处理，不再重复维护 `on_key_down` 分支。查找时切换为全文高亮虚拟列表：普通命中黄色、当前命中橙色，复用原文本和行偏移，只对可见行生成高亮片段；通过固定版本 highlight.js 11.11.1 的纯 JS token emitter 保留文件语法配色，搜索背景不覆盖语法前景色，两种视图共用 `editorSyntax` 色表，C/C++ 基础类型与存储修饰符（int/char/const/static 等）按原生 storage→keyword 规则用紫色、类名保持黄色；两套解析器仍有细粒度分类差异，不能宣称所有语言 token 与原生完全一致。文本快照变化才重新分词，最多 60,000 个语法 span（含 BSD 许可与可复现构建脚本，运行时无 Node/DOM/远端依赖），按 UTF-16 正确处理 Tab/CRLF/跨行/零宽匹配；原生编辑器实例与未保存修改保留，Esc 返回原编辑器（从 Blame 进入时返回 Blame）。GPUI 0.1.18 编辑器失焦后不绘制选区，且未开放持久高亮 API，不能只用 `set_selected_range` 代替可见高亮；匹配跳转同时滚动虚拟列表并设置原编辑器选区，禁止用延时 focus 抢回焦点；大文件查询防抖期间清空旧结果，Enter 先执行待搜索查询；已复制的编辑器文本传给查找重算，避免重复 FFI 全文读取。快捷键只依据原生焦点路径生效，终端 `cmd-f` 保持 `terminal.search`，全局不新增 `cmd-f`。旧版 `files-find` 路由已移除，安装时仅迁移其自有 global/terminal 绑定并将自有旧模块移入备份；禁止根据全局缓存焦点或 blur 宽限期从终端转发到 Files。
- **Files 文件查看器在线编辑与原子保存（本机 + SSH 远端）**：`code-search-files` 打开文件时默认可编辑（`EditorState.new({ readonly: false })`），监听 `change` 事件维护 `dirty` 状态与行偏移，顶栏展示未保存标记 `●` 及 `保存`（`⌘S` / `Ctrl+S`）/ `还原` 按钮。本机保存直接调用原生 `writeTextFile(path, text, expected)`；SSH 远端因 `writeTextFile` 不支持 `on`，通过 `file-save.js` 使用 `exec('python3', ...)` 按 48 KiB base64 分片写同目录临时文件、校验原文件 SHA-256（CAS 冲突检测）并保留权限与软链接后 `os.replace` 原子替换。外部修改冲突时弹出内联提示栏（支持「重新加载」/「强制覆盖」）；未保存时返回目录树、切换 Blame 或打开其他文件均弹出保存确认栏；再次 `hopen` 同一文件时仅跳转行号不丢失未保存改动。
- **Files 文件查看器逐行 Git Blame 与 MR/PR 链接（方案 C）**：打开文件时并行执行只读 `git log -n 1`、`git remote get-url` 与有界全文件 `git blame --porcelain`（≤3,000 行 / ≤512 KiB，超时或超限自动降级为当前光标行按需 `git blame -L N,N --porcelain`，全程带 `--no-optional-locks -c core.fsmonitor=false`）：
  1. 默认编辑器模式下通过轻量光标跟踪（160ms 检查 `selected_range()`）实时在底部 34px 信息栏显示**当前光标行**的行号、短 hash、作者、相对时间、提交标题（未提交修改行显示 `NEW / 本地未提交修改`，非 Git 仓库静默不显示）；
  2. 顶栏提供 **`Blame`** 开关按钮，可一键切换至虚拟列表整页逐行 Blame 视图（左侧 Blame 列含时间热度条、连续同提交弱化、点击/`↑↓`切行、`Esc` 切回编辑器）；打开整页 Blame 时自动调用 `layout.resize` 将右侧 `panel` 向左扩展（目标 `1040px`，上限由安装器将增强布局 `panel.max` 提升至 `1200px`），退出 Blame 或返回目录树时自动恢复扩展前宽度；
  3. 自动按需解析当前提交对应的 **GitLab / Codebase MR** 或 **GitHub PR**（先匹配提交摘要/正文，再通过 `git log --ancestry-path --merges --reverse -n 5 <sha>..HEAD` 回溯首个合入的 Merge Commit，结果在内存按 SHA 有界缓存），底部栏的 commit hash 与 `MR !xxx ↗` / `PR #xxx ↗` 徽标均支持 `cx.open_url()` 直接在浏览器打开；支持通过 gitignored `.env` 中的 `HERDR_GIT_MR_BASE_URL` 覆盖非 GitHub 仓库的 MR/Commit 网页基础 URL（`install.py` 以 `0600` 权限同步到 `~/.config/herdr-app/mods/code-search-files/.env`，切勿将内网域名提交进仓库）。
- **Git 两栏改动插件 (`git-changes` + `git-tabs`)**：不使用居中弹窗，直接复用顶部栏的 **Changes** 按钮（克隆官方 `tabs` 为 `git-tabs`，通过 `scripts/tabs_patch.py` 替换 `Changes` 按钮点击逻辑），同时保留 `cmd-shift-g` / `ctrl-shift-g` 与命令面板入口（通过 1×1 瞬时 launcher 触发）。支持 **Toggle 切换**：未处于 `Changes` Tab 时，在当前 space 新建独立 `Changes` Tab（`tab.new { name: 'Changes', mod: 'git-changes', props: { target } }`）或切到已有 `git-changes` Tab 刷新，并记住来源标签页；当 `Changes` Tab 已激活时再次触发则切回来源标签页并关闭 `Changes` Tab（若为 space 唯一标签页则不关闭）。两栏设计，支持顶部双视图切换：
  1. **工作区模式**（`1`/`2`/`3`）：左侧按「已暂存 · git add」、「未暂存 · 已跟踪」与「未跟踪 · Untracked」三区独立分组展示（`MM` 文件在暂存与未暂存两区各自可见，Untracked 文件使用青色 `?` 徽标），右侧展示 `git diff --cached` / `git diff` / 未跟踪新文件 diff；
  2. **分支全部改动 / PR Diff 模式**（`4`/`B`）：自动检测基线分支（`origin/HEAD`、`origin/main`、`origin/master`、`main`、`master`，多候选可点击切换），通过 `git merge-base <base> HEAD` 与 `git diff <mergeBase>` 展示已跟踪分支净改动，并将 `未跟踪 · Untracked` 单独分区展示（完整覆盖 **已提交 + 已暂存 + 未暂存 + Untracked**，排除基线后续无关提交），支持按 `全部`/`已提交`/`本地` 筛选；
  3. **一键筛掉 Untracked（`U`）**：两种视图共享 `隐藏未跟踪` 开关（会话内记忆状态），开启后从列表与计数中过滤所有 Untracked 文件，并在顶部提示已隐藏数量与「恢复显示」入口。
  UI 采用高对比清晰风格（彩色状态徽标、分组与选中色条、着色行号槽、红绿左侧边栏、鲜明蓝色 hunk 栏、有界行内字符级差异高亮），顶部显示文件最近提交信息，并支持在当前 Tab 右侧展开 Files 查看全文。所有 git 读命令均带 `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false`，不常驻轮询。
- Agents 使用 `session-agents` 官方克隆：Codex 等优先展示自己上报的实时终端标题；agy 的 `report.msg` 是提示词/状态摘要，**不能作为会话标题**。`bin/herdr-agy-title-sync` 在 hook 中按明确 conversation ID 读取 ConversationService，缺少 LS 环境变量或 API 不可用时读取该 ID 的 ≤64 KiB `annotations/<id>.pbtxt` 元数据（不读聊天历史，不按 cwd/最近会话猜测）。`herdr.session-title` 同时绑定 `herdr.session-id` 与 `herdr.session-owner`（终端 created_ms + 前台 PID）；旧版无身份标签不采信。hook 先注册会话并清空旧标题，再分离有界重试 worker；按终端加锁，写入前检查会话/进程身份，禁止旧 worker 覆盖新会话。内存标题缓存按会话/PID 隔离。未取得标题回退手动标签名或程序名；主机放入 tooltip，保留状态、分组/优先级、pin、导航与子 agent，不新增后台轮询。已有空闲会话和手动重命名在下一次 hook 事件同步。

- **极简深色左侧栏（`compact-spaces` + `session-agents` + `sidebar-chrome`）**：整体适配 Dark 主题的极简风格，字号与主窗口（标签栏 `12.8px` / 面板头 `12px`）对齐：
  1. `compact-spaces` 的 space 名称采用 `12.5px`（选中态加粗高亮 + 左侧 2px accent 细条），移除带彩色实底背景的字母方块与右侧 git ahead/behind 箭头，改为无背景的细线轮廓 SVG（Git 仓库 `space-repo.svg`、普通目录 `space-folder.svg`、家目录 `space-home.svg`、worktree `branch.svg`，若名称以 emoji 开头则直接无底色展示该 emoji）；不同 machine 组之间使用 `1px` 细边框线（`border_t(1)`）分隔；
  2. `session-agents` 采用 `12.5px` 列表字号（子 agent `12px`）与 `15px` 图标比例，不同 space 分组（及优先级分组）之间使用 `1px` 细边框线分隔，激活行统一使用左侧 2px accent 细条；
  3. 克隆官方 `workspace-chrome` 为 `sidebar-chrome`（经 `scripts/chrome_patch.py` 补丁），统一顶部品牌栏（`13px`）与底部 Settings / Add machine（`12.5px`，`64px` 高度）的字号与间距。
- **终端命令行直开 Files 面板（`bin/hopen` + `git-tabs/open-file-listener.js`）**：通过 `hc label "$HC_TERMINAL_ID" "herdr.open-file=<JSON>"` 将本机或 SSH 远端终端的文件/目录打开请求实时经 `herdr-core` 同步到本机 Herdr App（无需 SSH 端口转发、不使用 OSC 7501 以免将普通终端误标为 Agent）。常驻顶栏 `git-tabs` 在 `init()` 启动 200ms 纯内存扫描（不跑外部命令、空闲不重绘；因自定义 label 变更不会自动触发 mod `render()`，且不可用 `window()?.visible` 跳过以免被遮挡/后台触发丢请求），并用 `localStorage` + `globalThis` 记录已消费 ID（避免跨机时钟偏差与重启回放），消费后调用 `hc label <addr> herdr.open-file=` 清理。支持 `file[:line[:col]]`、`#Lline`、`+line`、`file://`、`-b/--blame`、`-k/--keep-focus`、目录树（`hopen .`）、`-c/--close` 与 `--check`。`code-search-files` 必须先执行 `super.render(cx)` 更新上下文再消费 `code-search.open-file`，否则首次切换目录上下文时 `upstream.refresh()` 会清空刚打开的文件。`scripts/install.py` 默认安装本机 `~/.local/bin/hopen` 并经 `hc exec -i` 自动同步到所有已连通的非临时 SSH 远端（带 `# herdr-code-search-owned` 所有权校验），同时支持 `--sync-cli` 与 `--skip-remote-cli`。
- **远端 SSH 命令行下载到本机（`bin/hget` + `mods/remote-download/` + `git-tabs`）**：复用 `hc label "$HC_TERMINAL_ID" "herdr.download-file=<JSON>"` 通道，常驻顶栏 `git-tabs` 监听消费并清理 label 后调用 `openOverlay({ mod: 'remote-download', kind: 'dialog', modal: true })` 弹出确认窗口（`remote-download/mod.json` 必须声明 `"place": "none"` 防止 Herdr 自动停靠到布局右侧）。确认后本机通过 `exec('python3', ...)` 调用 `hc exec --on <machine>` 按 4 MiB 原始二进制分片拉取（无 8 MiB 单次输出上限、无 base64 膨胀、支持任意大小与实时进度、可中途取消并清理 `.part`），目录先在远端 `tarfile` 打包为临时 `.tar.gz` 后分片拉取并在 `finally` 清理；落盘自动避重名（`name (1).ext`）并原子 `os.replace`，记住用户通过 `pickFolder` 选择的目录（存在 `shared('remote-download.dest-dir')`），完成后支持 `open -R` 在 Finder 中显示与复制路径。`scripts/install.py` 与 `--sync-cli` 自动将 `hget` 同步到本机与所有已连通 SSH 远端。
- **底部状态栏增强与快捷键帮助（`remote-status`）**：克隆官方 `workspace-status` 为 `remote-status`（通过 `scripts/status_patch.py` 做锚点校验补丁，仅替换增强布局中官方 `workspace-status` 引用）。移除底部状态栏中全局 agents 数量、git 分支与右侧命令面板提示；左侧仅保留当前主机名以及 **SSH 远端 space（`space.machine` 非空）**的精简指标 `CPU xx% · MEM xx% · DISK xx%`，切回本机时隐藏资源指标；右侧改为「快捷键」按钮，点击打开 `Herdr Mods 常用快捷键` 弹窗（`shortcuts.js` + `shortcuts-data.js`，展示本项目新增的全局搜索、文件搜索、Smart Picker、Files、便签本、Git Changes、临时终端、`hopen`/`hget` 等，并支持点击直达）。**完全懒加载**：仅在窗口可见/聚焦且当前聚焦于 SSH 远端 space 时按需启动 2 秒轮询（首次切入 450ms 自动补采一次出 CPU%），无聚焦 SSH 空间或窗口失焦/隐藏时立即取消定时器（零空转、不安装远端脚本、单飞防重入、连续失败自动退避至 10s）。优先读取 **cgroup v2 / cgroup v1 容器配额**（内存按 Working Set = `usage - inactive_file` 计算），回退普通 Linux `/proc/stat` + `/proc/meminfo`；磁盘按当前工作目录执行 `df -kP`。阈值 ≥75% 琥珀警告、≥90% 红色预警，悬浮 tooltip 展示详细核数、内存明细与磁盘剩余空间，点击立即刷新。

- **便签本（`sticky-notes`）**：`⌘⇧N` / 命令面板打开 88% dialog 悬浮窗，便签卡片平铺；新建/编辑在窗口中央弹出大号 Textarea 并自动聚焦（`⌘N` 新建，`Esc`/`⌘W`/`⌘Enter`/遮罩完成；`mod:sticky-notes` 键位段把 ⌘N/⌘W/Esc 留给便签而非 space/tab/直接关弹窗（编辑态按 Esc 仅关闭当前编辑卡片并保存，列表态再按 Esc 才退出整个便签本））。**关闭编辑卡片或关闭整个便签本（`close()`）时保存**到 `~/Documents/herdr_sticky_notes/<首行前45个字符>_<创建日期>.txt`（文件名清洗、重名 ` (n)`；首行变化则写新文件后删除未被外部改动的旧文件；`writeTextFile` 期望值冲突时另存不覆盖）。删除先保存最新非空内容再移除索引卡片，本地便签文件夹中的文件保留；清空后关闭也保留此前文件，禁止移到废纸篓。列表索引与崩溃草稿存 `appHome()/data/sticky-notes/{index,draft}.json`，不用 `localStorage`（overlay props 含 overlay id，会按次分仓），不扫描整个 Documents，最多 300 张。
- **后台系统通知（`system-toast`）与右下角完成消息堆叠信箱（`done-inbox`）**：通过增强布局根节点 `"toast": "system-toast"` 接管所有 Herdr 通知（包括 agent 任务完成/需要介入以及所有 `notify()`），并在 `work-body.floating`（`edge: "right", align: "end"`）挂载常驻的 `done-inbox` 堆叠信箱。窗口聚焦且可见（`window()?.active && window()?.visible`）时非完成类通知照常渲染应用内 Toast；未聚焦、最小化或切换到其他桌面 Space 时，在 macOS 上优先通过 `terminal-notifier` 发送系统通知（通过 `-execute` 组合 `osascript` `activate` + `herdr-app` + `herdr-app do <action>` 跨全屏 Space 唤起并跳回对应 agent），缺失或权限拒绝时自动回退至参数化 `osascript`（Linux 回退 `notify-send`），发送完成后关闭应用内 overlay。对于 **agent 完成工作** 的通知（以及 `agents()` 中新进入 `status === "done"` 的状态，按 `address + seq` 去重），无论应用在前台还是后台均持久化写入 `shared("done-inbox.items")` 并在右下角以**三层字典翻页堆叠卡片**展示（无消息时自动隐藏；展示当前页 `1 / N`、支持 `‹ / ›` 翻页、收起为角标、点击卡片跳转并撕页、点击 `Done` 仅撕页确认或 `Clear` 全部确认，撕页与下一页上浮均采用 GPUI 原生 `.transition()` 动画，无 JS 帧定时器），**永不超时消失、不被其他消息顶掉**，且确认后记录 `shared("done-inbox.seen")` 防止同一 `seq` 重复回弹；当右下角堆叠信箱处于显示状态时，前台新到达的普通瞬态 Toast（复制提示、需要确认、登录提示等）自动路由到 `shared("done-inbox.transient")` 渲染在堆叠信箱**正上方**并按原超时自动消失，彻底避免重叠遮挡。通知仅替换精确匹配的来源字段/行：shell 用目录名、agent 用 session 标题（保留 space）；原生 Herdr 0.1.18 的 `title` 是 `An agent finished` 等事件，`body` 是 `space / tab` 来源，禁止根据 action 直接覆盖整个 title。正文中的完成结果、待处理事项与其他详细内容原样保留，来源也可能由其他通知生产者放在 title。PaneInfo 用 `id` 定位；来源不明确时保留原通知，不按当前焦点猜测。

- **临时终端（`scratch-terminal` + `scratch-close`）**：`cmd-shift-\` 在当前 space 的机器/cwd 经 `hc run --bg --rm` 创建临时 shell，嵌入 54% × 48% modal dialog，`⌘W` / `✕` 销毁。launcher 使用 `frame: "none"`、`width/height: 2` 的无装饰 popup；Herdr overlay 的尺寸 **≤1 表示窗口比例**，不能用 `width: 1` 表示 1px（会出现贯穿窗口的横线）。拿到地址即交给原生 terminal block 订阅，不用 `terminals()` 高频轮询阻塞展示。关闭 launcher 必须在打开 dialog 之前，以免抢走新终端焦点。
- **Agent 对话选中即复制（`scripts/codex_copy_installer.py` + `git-tabs/copy-toast-watcher.js`）**：Herdr App 原生终端默认 `copy_on_select: true` 与 `clipboard_write: true`（支持本机与远端 OSC 52），`agy` 与 `claude` 默认已开启 `copyOnSelect`；唯独 Codex CLI 的 `[tui].copy_on_select` 默认 `"auto"`，在 Herdr App（`TERM_PROGRAM=ghostty`）下会跟随 Ghostty 默认值关闭。`install.py`（含 `--sync-cli`）自动保留注释与格式将本机及已连通 SSH 远端已有 `~/.codex/config.toml` 的 `[tui].copy_on_select` 设为 `"always"`（若用户显式设为 `"never"` 则跳过尊重，未装 Codex 的机器不新建文件）；不做任何针对 Ghostty 或 `TERM_PROGRAM` 的伪造。同时在常驻顶栏 `git-tabs` 挂载被动鼠标监听（`on_mouse_down_out` + `on_window_mouse_move` + `on_window_mouse_up("left")`），零后台轮询，在终端/Agent 内拖选、双击或 Shift+点击导致剪贴板更新（含远端 SSH OSC 52 短延迟）后，经 `notify()` 弹出 1.6s 自动消失的「已复制」应用内 Toast（连续复制先关闭上一条，`system-toast` 跳过对「已复制」通知的内容改写）。

## 先读哪里

开始修改 Herdr 接口或 UI 前，读取应用配置目录中的：

1. `AGENTS.md`，以及存在时的 `AGENTS.local.md`。
2. `herdr.d.ts`：执行命令、远端调用、共享状态、overlay 等接口。
3. `gpui-kit.d.ts`：原生 UI、输入状态、虚拟列表、EditorState。
4. 涉及的官方模块源码，例如 `mods/files/main.js` 和 `mods/tabs/main.js`。

默认配置目录是 `~/.config/herdr-app`；设置了 `HERDR_APP_HOME` 时以它为准。官方入口：<https://herdr.dev/guide/>。不要编辑应用生成的指南和类型文件；官方布局/模块会在启动或升级时被重写，**必须先克隆再扩展**。

## 代码地图

| 路径 | 职责 |
| --- | --- |
| `mods/code-search/main.js` | 原生搜索界面、输入防抖、任务生命周期、分批拉取、Files 跳转 |
| `mods/code-search/model.js` | 目录选择、过滤器解析、分组、普通文本高亮等纯函数 |
| `mods/code-search/mod.json` | overlay 尺寸、命令面板入口 |
| `mods/code-search/worker.py` | Python 标准库辅助进程：运行/回收 rg、有界解析与队列、Unix socket 服务 |
| `mods/code-search/rpc.py` | 一次性 socket 客户端，拉取或停止搜索 |
| `mods/code-search-files/main.js` | 继承接收方 Files 副本，消费打开请求、在线编辑保存、设置选区并显示 Git Blame / 提交信息 |
| `mods/code-search-files/file-save.js` | 纯 JS UTF-8/Base64/SHA-256 编码与本机/SSH 远端原子 CAS 保存逻辑 |
| `mods/code-search-files/git-info.js` | 单文件最近 Git 提交信息解析与路径拆分纯函数 |
| `mods/code-search-files/selection.js` | UTF-8 字节列号转 EditorState 的 UTF-16 偏移 |
| `mods/code-search-files/find.js` | 当前文本查找、Unicode 全词判断、匹配计数与循环跳转 |
| `mods/code-search-files/find-view.js` | 全文查找视图的行切片、Tab 展开、语法与搜索高亮合并 |
| `mods/code-search-files/syntax.js` | 文件类型检测、轻量 token emitter 与主题语法颜色映射（syntax-vendor.js / syntax-LICENSE.txt 为固定版本依赖） |
| `scripts/build_syntax.py` | 开发时重建固定版本语法解析包；安装和运行无需 npm |
| `mods/git-changes/main.js` | 独立 Tab 两栏 Git 改动查看器（左文件列表 + 右虚拟 Diff，含 `git add` 暂存区） |
| `mods/git-changes/model.js` | git status/numstat/diff 解析、分组筛选、Tab 查找与行号计算 |
| `mods/git-changes/mod.json` | Tab 标题与命令面板入口 |
| `bin/hopen` | 单文件 Python 3 CLI：在 Herdr 本机/SSH 远端终端通过 `hc label` 打开 Files 面板 |
| `mods/git-tabs/changes-tab.js` | 顶栏 Changes 按钮新建/切换独立 Changes Tab 逻辑 |
| `mods/git-tabs/open-file-model.js` | `herdr.open-file` label 解析、终端/子 agent 来源映射与上下文目录计算纯函数 |
| `mods/git-tabs/open-file-listener.js` | 常驻顶栏监听 `herdr.open-file` label、投递给 Files 面板并清理 label |
| `scripts/tabs_patch.py` | 对安装时克隆的 Tabs 做可校验的局部补丁（Changes 按钮 + `hopen` 监听） |
| `scripts/cli_installer.py` | 本机与 SSH 远端 `hopen` CLI 安装与同步逻辑 |
| `mods/file-search/main.js` | 文件名快速打开 UI，继承安装时打包的 search-base.js |
| `mods/file-search/mod.json` | ⌘P 文件搜索及原 picker 的命令面板入口 |
| `mods/files-panel/` | ⌘⇧E 与命令面板的 Files 打开入口 |
| `mods/session-agents/names.js` | agent 上报标题选择与安全回退 |
| `scripts/agents_patch.py` | 对安装时克隆的 Agents 做可校验的局部补丁 |
| `mods/sticky-notes/main.js` | 便签本悬浮窗、居中编辑、关闭保存/改名/废纸篓、草稿恢复 |
| `mods/sticky-notes/model.js` | 便签文件名（首行 45 字 + 日期）、索引、网格与预览纯函数 |
| `mods/system-toast/main.js` | 未聚焦/切桌面时将所有 Herdr 通知转为系统通知，聚焦时保持应用内 Toast |
| `mods/system-toast/model.js` | 窗口焦点判定、通知格式化、`terminal-notifier`/`osascript` 派发与回退纯函数 |
| `mods/remote-status/metrics.js` | SSH 远端 cgroup v2/v1 + `/proc` + `df` 探测脚本与解析格式化纯函数 |
| `mods/remote-status/monitor.js` | 底部状态栏 2 秒轮询监控、窗口休眠/退避与精简 UI 渲染 |
| `scripts/status_patch.py` | 对安装时克隆的 Workspace Status 做可校验的局部补丁 |
| `scripts/install.py` | 检查、备份、安装模块、克隆并接入布局、合并快捷键 |
| `scripts/codex_copy_installer.py` | 本机与 SSH 远端 `~/.codex/config.toml` 同步 `[tui].copy_on_select = "always"` |
| `scripts/keys_installer.py` | 安装模块前合并快捷键；跳过无变化的写入以保留原生输入绑定 |
| `scripts/benchmark.py` | 在目标机器运行只读搜索，记录分批时间、传输量与 RSS |
| `tests/` | Python worker 集成测试与 JS 纯函数测试 |
| `artifacts/` | 本地截图和性能记录，已忽略，不作为分发必需文件 |

`code-search-files/upstream.js` **由安装器在接收方生成**：克隆其已安装的官方 Files，将原入口保存为 `upstream.js`，再安装本项目的继承入口。源码目录没有这个文件是正常的；Files 模块要在安装目录检查。`herdr-app check` 可能生成 `jsconfig.json`、类型文件，不要把这些当作需要手工维护的业务代码。

## 搜索架构与性能边界

当前 Herdr `exec()` 返回完整缓冲输出，没有公开流式输出或取消句柄。因此实现是：

1. 输入等待 800ms，或 Enter 立即触发；新查询废弃旧任务和旧结果。
2. 通过 `exec('python3', ['-c', workerSource, ...], { on })` 在目标机器启动 worker；源码通过参数传递，不安装远端脚本。
3. worker 启动 ripgrep，自己保管结果队列。长时间 exec 不输出搜索结果。
4. UI 串行调用短时 RPC，间隔至少 180ms，每次最多 160 行；搜索完成即停止轮询。
5. 停止请求 kill/wait 实际 rg 子进程；取消可能先于远端启动到达，保留短暂重试。失联 8 秒自动回收，Herdr exec 另有 40 秒兜底。

保留以下边界，修改时同时更新测试和说明：

| 项目 | 当前值/行为 |
| --- | --- |
| 总结果 | 最多 2,000 个匹配行或 2 MiB 序列化结果；不是每个匹配词一个结果 |
| 扫描时限 | 25 秒，部分结果有明确状态提示 |
| 单文件 | 搜索 ≤2 MiB；当前 Files 读取接口 ≤1 MiB，两者不同 |
| rg | 2 线程、关闭 mmap、regex/DFA 各 1 MiB，不启用 PCRE2 |
| 长行 | 超过 2,000 字节由 rg 输出省略提示，保留位置 |
| socket | `/tmp/herdr-code-search-<uid>/<token>.sock`，父目录权限 0700，校验归属/权限 |

- 空闲时无搜索 worker 或索引进程；不要将 Files 自身的 watch/poll 描述为搜索 worker 的行为。
- 不将查询、结果和源码片段写入持久化状态。`shared()` 会持久化，因此共享键仅存必要的文件定位元数据。
- 用户字符串通过 argv/JSON 传递，查询放在 rg `--` 之后；不要拼接 shell 命令。
- glob 以分号或换行分隔，保留 `*.{cc,h}` 中的逗号。正向 glob 按 rg 语义覆盖 ignore/隐藏规则；`.git` 始终排除。
- rg `--null` 的文件名分隔符是 NUL，行内容终止是 LF；支持带冒号、引号、换行和中文的路径，不能简单逐行切分全部输出。
- `worker.py` 仍保留 `preview` 操作及测试，但当前搜索界面已不调用它。不要把旧的上下文预览功能当作现行 UI。
- 文件名模式 `mode: files` 用 `rg --files --null` 只枚举路径，默认 ignore/隐藏规则生效；不应用内容搜索的 2 MiB 文件限制。远端最小堆只保留 top 200，必须扫描后面的路径以免漏掉更优候选，不建立常驻文件索引。匹配为 casefold 后的连续片段/顺序子序列，多个空格关键词全部匹配，不是编辑距离算法。查询最多 256 字符。
- 文件名 RPC 是 `replace: true` 的有界排序快照（≤512 KiB），不是追加分页；UI 每次替换候选、以路径保持选择。点击使用路径身份，防止排序变化打开另一文件。超时保留候选并提示不完整。

## Herdr / GPUI 实际踩坑

- UI 是 `gpui-kit` / `gpui-base` 的原生 GPUI，**没有 DOM、CSS、浏览器或 Node API**。运行时不使用 `setTimeout`，使用 `cx.timer` / `cx.sleep`。
- 读取本实例属性优先用 `herdr.props()`；本版本 `init` 的 props 参数实际可能为 undefined。
- 不跨回调保存 `cx`，使用每个事件、timer、spawn 提供的 context。
- `InputState` / `EditorState` 在 init 或有效回调中创建，不在 render 中分配。检查模式用 `checking()` 避免执行远端任务。
- 虚拟列表的行 renderer 在布局阶段调用，**不能注册 `on_click` 等事件**。在列表上注册 `on_item_click((key, cx) => ...)`；key 是字符串，不是带 `.key` 的事件对象。
- 虚拟列表需要明确高度；只有一串 `flex_1()` / `size_full()` 可能画出空列表。用根节点尺寸计算可用高度，并按 `settings().zoom` 换算。
- 结果分组只在数据或折叠状态变化时更新，不要在每帧重做扫描；列表事件要防止旧查询的点击落到新结果上。
- 文件读取、搜索回包均需校验请求代次/实例任务身份，防止旧结果覆盖新结果。
- `herdr-app check` 仅验证初始和 eager 元素，不执行所有异步状态或虚拟行渲染；检查通过不代表 UI 可用。
- macOS 的系统临时目录过长，曾导致 `AF_UNIX path too long`，因此 socket 使用短的 `/tmp` 路径。
- 已验证的远端 rg 是 **0.10.0**，不支持 `--max-columns-preview`。新增 rg 参数前检查兼容性，不要假设所有机器都是最新版。

## Files 联动契约

当前官方 Files 没有公开的指定文件打开命令，所以通过克隆扩展，不修改原版。

- 增强布局保留节点 ID：`files`、`panel-body`、`panel`；只有 `files.content.mod` 改为 `code-search-files`。
- 搜索发布 `code-search.open-file`：请求 id、space、on、绝对路径、line、column。Files 消费后清空。
- `code-search.files-context` 固定 cwd/on/space/tab。聚焦 EditorState 会暂时改变原 Files 的 location 推断，若不固定就可能退回目录树；只在原 space/tab 生效，用户返回目录树时清除。
- 安装器对克隆的 `upstream.js` 做窄范围补丁以支持这个上下文。升级 Herdr 后检查锚点和行为，不能盲目假设官方源码永远不变。
- Files 用 `readTextFile(path, { on })` 读取，保持只读、语法高亮和原文件树/Git 装饰。rg 列号是 UTF-8 字节偏移，设置选区前必须转 UTF-16。
- 搜索跳转展开 Files、选中 Files stack、将面板宽度设为 780px，并关闭搜索弹窗。更改布局或导航时检查原机器、原 tab 和文件路径是否仍正确。

## 安装、分发与环境

插件安装在运行 Herdr App 的本机；远端只要求 Unix、Python 3 和 rg，无额外 pip 包或插件安装。Node 仅用于本项目 JS 测试，不是插件运行依赖。当前不支持 Windows 远端。

```sh
python3 scripts/install.py
```

安装需要 `herdr-app` 在 PATH 且 App 正在运行，会修改正在使用的配置并切换增强布局，不是纯构建命令：

- 安装 `code-search` 和 `code-search-files`；先检查所有权标记，拒绝覆盖同名第三方模块。
- 同时安装 `file-search`：在临时目录打包 `search-base.js`（来自 code-search/main.js）、model.js、worker.py、rpc.py，check 通过后复制。修改公共逻辑须重新安装同步所有模块，不要运行时跨 mod 导入源码。源码目录缺少打包文件是预期行为，验证完整 bundle 或安装后的模块。
- 克隆当前布局为 `<原布局>-code-search`（冲突则加序号），原版可通过布局切换恢复。已接入的当前布局不重复克隆。
- 快捷键只填未占用项，不覆盖冲突；配置和旧模块备份到 `code-search-backups/<timestamp>/`。
- 唯一已有绑定迁移是本次用户指定的官方 `cmd-p: mod.open:picker` → `mod.open:file-search`。更具体的 section 或其他自定义绑定冲突仍跳过。
- 当前 Files 已被他人自定义或布局缺少标准节点时拒绝自动接入，不要为了安装成功直接覆盖。
- `upstream.js` 是首次克隆版本的快照，不会自动跟随 Herdr 升级；安装失败也不是事务回滚，排障时核对已写入的步骤。
- 安装器克隆官方 Agents 为 `session-agents`，保留 upstream.js 并用 agents_patch.py 生成入口；只替换增强布局中的官方 agents 引用，遇到定制模块保留。锚点不匹配时停止，不直接修改官方模块。

先改项目源码，再用安装脚本同步；不要只修安装目录而遗漏可分发源码。文档变更无需重装 App。给其他人分发整个项目并让其运行安装器，不要打包本机机器名、用户配置、备份或搜索结果。

## 验证与交付

- **Agent 标签页关闭保护（`scratch-close`）**：终端 `cmd-w` 检测当前 tab 的 agent 后打开 `modal: false` 居中确认 dialog；Enter/确认按钮才以捕获的 tab ID 执行 `tab.close { id, confirmed: true }`。Esc、取消按钮、点击外部、再次 Cmd+W 或销毁弹窗都只取消；不保留三秒双击确认计时器或 Toast。确认前检查原 tab 仍存在，禁止落到新的聚焦 tab。临时终端销毁和 Files 焦点内关闭不受影响。

- **Files 内 `⌘W`**：`CodeSearchFiles || (CodeSearchFiles > Input)` 绑定 `close-panel`，目录树点击获得根焦点，编辑器/查找框/Blame 依靠原生焦点路径。收起 `panel` 后回到终端，不关闭 tab；未保存修改走原保存确认栏，放弃时还原编辑器后收起。终端的 `cmd-w` 不变，不根据缓存焦点路由。

- 当前项目每实现一个能力，验证通过后立即单独创建一次 Git commit；不将多个已完成能力积攒到一次提交。提交不代表授权 push。
- **搜索关键词历史**：全局代码搜索与 Files 当前文件查找各保留最近 50 条去重关键词（每条 ≤4096 个 UTF-16 单元），仅存会话内存，关闭面板仍保留、重启 App 清空。只在关键词输入框的 `SearchKeywordHistory > Input` 原生焦点路径绑定 ↑/↓，向下越过最新记录恢复原输入；全局搜索 Alt+↑/↓ 选结果，文件查找 Enter/Shift+Enter 切换命中，终端及编辑器方向键不变。公共 `mods/code-search/history.js` 由安装器复制到 Files/file-search bundle，禁止运行时跨模块导入。

按改动范围执行，纯文档修改不需要运行搜索或安装：

```sh
npm test
herdr-app check ./mods/code-search
# Files 依赖安装器生成的 upstream.js；以下路径按 HERDR_APP_HOME 调整：
herdr-app check ~/.config/herdr-app/mods/code-search-files
herdr-app status
herdr-app shot /tmp/herdr-code-search.png
```

涉及 UI/Files 时必须看真实截图和异步结果，检查：分组折叠、滚动、窗口尺寸/缩放、筛选展开、空结果/错误状态，以及实际打开远端文件并定位行列；焦点切回终端后不应丢失文件，返回目录树应解除定位上下文。临时验证模块和窗口使用独立名称，结束后收起并移出安装目录，不干扰用户终端。

涉及 worker 时验证：无结果、非法正则、ignore/glob、中文和特殊文件名、结果/文件大小边界、取消确实回收子进程、UI 失联清理，以及旧版 rg 兼容性。文件名模式另测排序、多关键词/缩写、空查询、NUL 分块和最佳候选在扫描末尾；数量随新增测试变化，不将历史数量当成完成标准。

只读性能复现：

```sh
python3 scripts/benchmark.py <Herdr机器名> <绝对目录> include
```

会话历史验证环境为 Herdr App 0.1.18、core 0.1.22、Linux rg 0.10.0。一次远端大仓搜索实测首批约 0.23 秒，2,000 行分批完成约 2.94 秒，UI 约 3.5 秒；辅助进程 RSS 约 13 MiB，另一次扫描 rg 约 12 MiB。它们是当时的采样记录，不是性能保证、精确内存上界或 Herdr 总内存。新环境先发现机器与目录，不硬编码历史主机。

交付说明应给出具体交互变化、安装/布局状态和实际验证结果；区分自动测试、截图验证与未验证行为。功能改变时同步 README 和本文件，避免后续开发回退到初版设计。

- 通知来源中的 agent session 标题去掉与 space 名相同的 ` | 目录名` 后缀，最多显示 40 个 Unicode 字符（含末尾 `…`）；只格式化通知来源，不改实际会话标题、事件标题或正文内容。

- **便签 Space 归属**：打开时捕获 `focused().space` / active Space 的稳定 ID；索引与崩溃草稿均保存 `space`、`spaceName`。旧便签仅在缺失归属时迁移当前 Space，之后不随改名/切换重新绑定。默认只显示本 Space，「显示其他 Space」显示全部并标明所属 Space；跨 Space 编辑保留原归属，新建仍归打开时的 Space。并行开发使用 `scripts/install.py --only sticky-notes`，仅安装本模块，不覆盖其他模块、键位和布局。

- **便签删除确认**：单击卡片选中、Enter/再次点击编辑；列表态 Delete/Backspace 或编辑器顶栏「删除」打开居中确认层，锁定便签 ID。Enter/确认按钮先保存最新内容到 `~/Documents/herdr_sticky_notes` 再移除索引卡片，保留本地文件，外部点击/Esc/取消仅撤销，取消后恢复原编辑器焦点；重复 Delete 和长按 Enter 不确认。正文删字键不拦截。删除任务排在已有保存后，保存失败保留文本与卡片；不要恢复旧版 2.5 秒双击删除逻辑。

- 便签默认保存到 `~/Documents/herdr_sticky_notes/`，保存前 `mkdir -p` 自动创建；已有便签再次保存时迁入此目录，旧文件仅在内容未被外部修改时清理。删除卡片先保存并仅移除索引，不删除本地文件。

- Agent 标签页关闭确认依据当前 `program` / 有效 Agent 状态判断；`program.shell=true` 优先排除，`pane.app` 可能在 quit 后保留（如 `codex`），不得仅凭该历史字段弹确认。同 Tab 其他分屏仍运行 Agent 时继续确认。可用 `python3 scripts/install.py --only scratch-close` 单独更新关闭保护。

- **⌘P 最近打开文件**：空输入（含纯空格）显示机器 + Space + 搜索 root 隔离的 LRU 最近文件，最多显示 50 条、总历史 200 条，持久化 `file-search.recent-files.v1` 仅存 on/space/root/相对路径。清空输入取消 worker 并恢复历史，不枚举目录。仅 Files 成功加载（或同文件已有编辑器）后记录；失败/取消未保存确认不入历史，重新打开置顶。`recent-files.js` 在安装时复制到 file-search / Files，禁止跨模块运行时导入。`--only file-search` 同步两个模块并保留 upstream/布局/键位。
