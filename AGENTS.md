# Herdr Mods 开发指南

适用于整个仓库。用户的新要求优先；用户操作说明见 [README.md](README.md)，接口以接收方已安装的 Herdr 类型声明为准。本文件只保留开发约束与易回退的契约，不记录会话流水、测试数量或历史性能采样。

## 开发与安装

- 面向 **Herdr App** 原生模块，本机安装，支持本机及 SSH Unix 远端；不是 TUI 插件或 VS Code 扩展。搜索远端需要 Python 3 与 rg，无 pip 包；Node 仅用于开发测试；SSH 远端无新增依赖。
- 低内存、响应快：按需执行、有界结果、可取消、虚拟列表；不要默认引入全仓索引、常驻搜索服务或代码同步。
- 修改接口/UI 前，读取 `HERDR_APP_HOME`（默认 `~/.config/herdr-app`）下的 `AGENTS.md`、存在时的 `AGENTS.local.md`、相关 `herdr.d.ts` / `gpui-kit.d.ts` 以及涉及的官方模块源码。
- 官方指南、类型、模块和布局可能在启动/升级时重写；**先克隆再扩展**。先改仓库源码，再由安装器同步，不只修安装目录。
- 安装器会修改运行中的 App、合并快捷键并接入增强布局，**不是纯构建命令**。检查 `.herdr-code-search-owned`，拒绝覆盖第三方同名模块或定制 Files；补丁锚点不匹配应停止。备份在 `code-search-backups/<timestamp>/`，安装失败不保证事务回滚。
- `upstream.js` 是安装时克隆的快照，不自动跟随 Herdr 升级；`file-search/search-base.js` 等不在源码目录是正常的。`code-search-files` 为独立编辑器 Mod（不再克隆官方 `files`，不依赖 `upstream.js`）。公共代码（含 `editor-router.js`）通过安装器打包，禁止运行时跨 mod 导入；更改共享逻辑后同步所有受影响 bundle。
- 键位合并在模块加载前执行；跳过无变化的 `keys.json` 写入（重载会清掉 `cx.bind_keys`）。只迁移安装器明确识别的官方/自有旧绑定，保留无关自定义绑定。当前 `cmd-p` 为 file-search，`cmd-alt-p` 为 smart-picker。
- 保留其他任务的未提交改动。每完成一个能力，验证后单独创建本地 commit；提交不代表授权 push。不要提交本机配置、内网域名、密钥、备份、截图或搜索内容。

```sh
python3 scripts/install.py                         # 全量安装并同步已连通远端 CLI
python3 scripts/install.py --skip-remote-cli       # 跳过远端 CLI 同步
python3 scripts/install.py --sync-cli              # 仅同步 CLI 及相关 hooks/Codex 配置
python3 scripts/install.py --only sticky-notes     # 另支持 scratch-close、file-search
python3 scripts/install.py --only code-search-files # 仅更新编辑器模块
python3 scripts/install.py --only code-search      # 同步 code-search、file-search 与 Files 集成
```

`--only file-search` 同时同步 Files 集成，要求两个模块已安装；`--only` 不改键位/布局。`.env` 中的 `HERDR_GIT_MR_BASE_URL` 仅供本机配置，完整安装以 `0600` 同步。

Files 原子保存 Python 内核统一位于 `mods/code-search-files/file-save.js` 的 `REMOTE_WRITE_PY`。原生本机仍使用 Herdr `writeTextFile`，SSH 沿用 argv 分片协议；Web 经 stdin 入口复用同一临时文件写入/权限/replace 内核，并保留 1 MiB、普通 UTF-8 文件、严格权限错误及替换前再次校验的策略。不要重新在 `web/server/files.py` 实现保存分支。

## 代码入口

| 范围 | 入口 |
| --- | --- |
| 搜索 UI、worker/RPC、关键词历史、最近文件 | [mods/code-search/](mods/code-search/)、[mods/file-search/](mods/file-search/) |
| Files 编辑保存、查找、语法、Blame | [mods/code-search-files/](mods/code-search-files/)、[mods/files-panel/](mods/files-panel/) |
| Git Changes、顶部栏与 CLI 请求监听 | [mods/git-changes/](mods/git-changes/)、[mods/git-tabs/](mods/git-tabs/) |
| 便签、临时终端、关闭保护 | [mods/sticky-notes/](mods/sticky-notes/)、[mods/scratch-terminal/](mods/scratch-terminal/)、[mods/scratch-close/](mods/scratch-close/) |
| Agents、Space 侧栏、Smart Picker | [mods/session-agents/](mods/session-agents/)、[mods/compact-spaces/](mods/compact-spaces/)、[mods/smart-picker/](mods/smart-picker/) |
| 通知、完成信箱、资源监控、下载 | [mods/system-toast/](mods/system-toast/)、[mods/done-inbox/](mods/done-inbox/)、[mods/remote-status/](mods/remote-status/)、[mods/remote-download/](mods/remote-download/) |
| 安装、官方模块补丁、CLI、测试 | [scripts/](scripts/)、[bin/](bin/)、[tests/](tests/) |

`sidebar-chrome` 等克隆模块的入口由 `scripts/*_patch.py` 生成。修改对应补丁，不手工维护安装副本。EditorState 语言映射与配色位于 `mods/code-search-files/syntax.js`。

便签保存流程由 `mods/sticky-notes/persistence.js` 共享：原生 `main.js` 注入 Herdr 文件/索引接口，Web `server/notes.js` 注入 Node/SHA 接口。共享层不得导入 GPUI/Node 或访问全局文件系统。原生默认保存顺序与回退语义保持不变；Web 的旧文件保留、错误分类和索引格式由适配器决定。完整安装及 `--only sticky-notes` 均须打包该文件；无需运行时跨 mod 导入。重构验证使用临时 bundle，未经本次明确安装需求不覆盖运行中的原生模块。

搜索生命周期由 `mods/code-search/task.js` 共享：argv/RPC 解析、worker 退出与错误、单飞轮询、启动超时、取消重试。原生注入当前回调的 `cx.sleep`/Herdr exec；Web 注入 Node sleep/core 连接回收，禁止把原生 cx 保存在任务中。UI 防抖调度、历史/最近文件、候选选择仍归各端。完整及 `--only file-search` 的文件搜索 bundle 必须包含 `task.js`；code-search 完整安装时先发布依赖再发布入口；file-search 先在临时 bundle 中检查全部依赖。

## 原生 GPUI 约束

`web/` 是独立的 Node.js + Chromium 网页客户端，不适用本节 GPUI 运行时限制。它通过 `hc connect` generation 1 framed 协议复用 core，沉浸模式要求全屏且 Keyboard Lock 成功；受限模式可非全屏并保留浏览器快捷键。退出全屏/关闭网页仅断开 viewer；显式结束终端必须确认。连接档案只加密配置，不迁移私钥；登录后解密并直连所选 core，不默认依赖本机 MacBook。App 的焦点/弹窗不同步。浏览器测试必须使用独立 `HC_SESSION`、socket 和 XDG 目录，不向用户已有终端写测试输入，不停止用户 core。Web 依赖和构建独立于 mod 安装器；新增浏览器能力要更新 `web/README.md` 的支持范围。

- 没有 DOM、CSS、浏览器或 Node 运行时；使用 `cx.timer` / `cx.sleep`，不用 `setTimeout`。属性优先从 `herdr.props()` 读取，`init` 参数可能为空。
- 不跨回调保存 `cx`；输入/编辑器状态在 init 或有效回调创建，不在 render 分配。`checking()` 下不启动实际任务。
- 虚拟行 renderer 在布局阶段执行，不能注册点击事件；在列表上使用 `on_item_click((key, cx) => ...)`，key 是字符串。列表必须有明确高度，尺寸与 `settings().zoom` 保持一致。
- 分组、语法分词等只在数据变化时计算，不逐帧扫描；异步读取/搜索均校验请求代次，点击绑定路径身份，防止旧结果或重排打开错文件。
- 快捷键依赖真实焦点路径。Files 使用 `CodeSearchFiles || (CodeSearchFiles > Input)`，action 与 mod command 统一经 `handleCommand`；不要靠全局缓存焦点、blur 宽限期或延迟 focus 从终端抢键。终端 `cmd-f` 保持 `terminal.search`。
- overlay 尺寸 ≤1 表示窗口比例；无装饰 launcher 使用 `frame: "none"` 和 2×2 像素，不能把 1 当 1px。临时终端先关闭 launcher，再打开 dialog 并订阅终端地址，不高频轮询等终端出现。

## 搜索与 Files 契约

- 打开搜索时固定机器、目录、space/tab；点击结果在原目标的 Files 打开并关闭弹窗。代码搜索保留 90% 弹窗、默认收起筛选、可折叠文件分组，避免重复路径和底部预览布局。
- 输入防抖 800ms；空输入/纯空格不枚举、不启动 worker。清空取消任务：代码搜索清空结果，**⌘P 恢复最近打开列表**。
- 当前 `exec()` 缓冲完整输出：远端 Python worker 管理 rg 和队列，UI 串行 RPC 拉取（间隔 ≥180ms，每批 ≤160 行）；完成即停。取消须 kill/wait rg，处理取消早于启动；失联租约 8s、扫描 25s、exec 40s 兜底。
- 内容搜索最多 2,000 匹配行或 2 MiB 结果，单文件 ≤2 MiB；Files 常规编辑读取上限是 1 MiB。Files 遇到 >1 MiB 文件自动切入 `mods/code-search-files/large-file.js` 的分块只读预览（256 KiB 窗口、行/UTF-8 对齐、4,000 字节长行截断保护）、`rg --byte-offset` 索引搜索（顺带批量预取前 6 窗口 + 12 块内存 LRU + 防抖）、`/tmp/herdr-large-preview-<uid>/`（`0700`/`0600`、2 GiB LRU，1–48 MiB 自动后台缓存）本地缓存加速，以及通过 `hc exec -i` 二进制流的原子字节区间 splice 片段编辑与 ≤8 MiB 降级全量编辑（`fs/promises` 读写暂存经 `appHome()/data/code-editor/stage/` 以遵守 Herdr 能力沙箱，不改动 `file-save.js` `REMOTE_WRITE_PY` 的 `stdin` 入口 1 MiB 策略）。rg 使用 2 线程、禁 mmap、regex/DFA 各 1 MiB、无 PCRE2，超 2,000 字节长行保留位置并省略内容。修改边界需同步测试。
- 文件名搜索为 casefold 连续片段/顺序子序列，空格词全部匹配，文件名优先；查询 ≤256 字符。`rg --files --null` 不应用内容搜索的文件大小限制；有界堆保留 top 200，仍须扫描后续路径。RPC 是 ≤512 KiB 的 `replace: true` 快照，不追加分页；超时保留候选并提示不完整。
- 用户值走 argv/JSON，查询放 rg `--` 后；glob 按分号/换行分隔，不拆花括号内逗号，`.git` 始终排除。正确处理 NUL 文件名分隔与 LF 内容终止、中文/冒号/引号/换行路径。兼容 rg 0.10.0（无 `--max-columns-preview`），新增参数前核验目标版本。
- socket 使用短路径 `/tmp/herdr-code-search-<uid>/<token>.sock`，目录 0700 并校验归属。空闲无搜索 worker；Files 自身 watch/poll 不属于搜索任务。`worker.py` 的 preview 仅保留内部操作/测试，当前搜索 UI 不调用。
- 查询、结果和源码片段不持久化。关键词历史仅会话内存：全局搜索/文件内查找各 50 条、每条 ≤4096 UTF-16 单元；方向键仅绑定关键词输入焦点，向下越过最新记录恢复原输入。
- ⌘P 最近文件按机器 + Space + root 隔离，LRU 总计 200 条、显示 50 条；`file-search.recent-files.v1` 仅持久化定位信息。仅 Files 成功加载或已有同文件编辑器后记录，失败或取消打开不入历史，重复打开置顶。
- `code-search-files` 为独立 Mod Pane / Mod Tab 编辑器，不强依赖布局中的 `files`/`panel-body`/`panel` 节点；布局中的官方 `files` 保留原版 `{"mod": "files", "props": {"bare": true}}`，布局根注册 `link_handlers: ["code-search-files"]`。统一路由位于 `mods/code-search-files/editor-router.js`（由安装器打包到 `code-search`、`file-search`、`git-tabs`、`git-changes`、`files-panel` 和 `code-search-files`）：同 Tab 复用已有 `code-search-files` pane（经 `code-search.open-file` 带 `targetPane` 投递），无则 `pane.split` 右侧分屏，`focus: false` 保持终端焦点。
- 编辑器默认可编辑、支持最多 16 个多文件缓冲标签与可折叠目录树（复用 `herdr.repoStatus.v2` 并支持 `drag_paths`）；rg UTF-8 字节列号转换为编辑器 UTF-16 偏移。顶栏 **Files** 按钮（`git-tabs/files-tab.js`）与 `⌘⇧E`（`files-panel`）统一走 `toggleFilesPanelInTab`：当前 Tab 无编辑器窗格时右侧分屏打开带目录树的 `code-search-files`（并隐藏旧 layout `panel` 抽屉），已有时直接关闭窗格（脏文件先确认）并按 Tab 在内存中保存当前会话定位信息（不存文件内容），下次 toggle 重新打开时自动恢复所有已打开标签、固定状态与目录树状态（仅按需加载激活标签）；分屏顶栏提供 `↗ 独立标签` 按钮将完整会话迁至独立 `Files` 标签页并关闭原分屏；编辑器内 `⌘E`（绑定 `mod:code-search-files` 与 `CodeSearchFiles` 上下文）与左上角文件夹按钮切换目录树展开/收起；编辑器内 `⌘W`（绑定 `mod:code-search-files` 与 `CodeSearchFiles` 上下文）多文件时关闭当前标签，单文件/无文件时关闭编辑器窗格并回终端，已固定（pinned）标签不关闭且不被上限回收、固定组始终在前，绝不误关含 Agent 的标签页，脏文件先确认；`close()` 250ms 窗口内把未保存修改写入 `appHome()/data/code-editor/`（`drafts.json` CAS 合并索引、`entries/` 不可变正文，上限 16 份，兼容旧内联草稿）兜底原生窗格 `×`。
- 终端链接拦截由 `mods/code-search-files/link.js` + `link-model.js` 实现：本机仅处理宿主已校验的文本路径，SSH 远端经 3s `sh` 探测存在性与文件/目录类型，二进制/媒体后缀返回 `"pass"` 交回系统默认打开。
- 本机保存用 `writeTextFile(path, text, expected)`；远端用同目录临时文件、SHA-256 CAS、权限/软链接保留与原子替换。冲突提供重新加载/强制覆盖；离开脏文件先确认。
- 文件内查找基于已加载且含未保存修改的文本，最多 5,000 匹配，无新 worker。全程复用原生 `Editor`（不再切换只读 `findView` 或启动本机语法子进程），仅在正文右上角叠放 VS Code 风格悬浮搜索框，保证开关查找零画面变化；搜索期间可直接在原生 `Editor` 拖选文字后按 `⌘F` 或点「搜选中」替换关键词；`Esc` 关闭悬浮框并归还焦点到原生 `Editor`（或原 Blame）。防抖时清旧结果，Enter 先执行待查询。
- Blame 全文件有界（3,000 行 / 512 KiB），失败降级当前行按需加载；窄分屏打开整页 Blame 使用原生 `pane.zoom`，退出自动还原。Git 读取禁 optional locks/fsmonitor，diff 另禁 autoRefreshIndex；Changes 不引入常驻轮询。Changes 使用独立 Tab，保留来源 tab；分支 Diff 基于 merge-base，Untracked 单列，MM 在暂存/未暂存各自出现。

## 其他模块不可回退的行为

- **便签**：按打开时的稳定 Space ID 归属，旧无归属便签只迁移一次；默认本 Space，可显示其他 Space。关闭编辑器或整个 overlay 都保存，Esc 先关编辑器再退出。保存到自动创建的 `~/Documents/herdr_sticky_notes/`；冲突另存，改名/迁移仅清理未被外部改过的旧文件。Delete/Backspace 仅在卡片选择态弹确认，Enter 确认，Esc/外部点击/取消撤销；删除先保存再移除索引，**保留本地文件、不进废纸篓**。索引/草稿在 `appHome()/data/sticky-notes/`，不用按 overlay 分仓的 localStorage，不扫 Documents，最多 300 张；尺寸以 `mod.json` 为准（当前 68%×72%）。
- **Agent 关闭保护**：按当前 program/有效状态判断；`program.shell=true` 优先排除，quit 后残留的 `pane.app` 不能触发确认。同 Tab 其他分屏仍有 Agent 则继续保护。确认锁定原 tab ID 且执行前检查存在；Enter/确认才关闭，Esc/外部点击/再次 Cmd+W/销毁仅取消。
- **Agent 标题与侧栏**：Codex 等用实时终端标题；agy 的 `report.msg` 不是标题。只按明确 conversation ID 读服务或有界 annotations 元数据，不读聊天历史、不猜 cwd/最近会话。标题与缓存绑定会话、终端创建时间及前台 PID，旧 worker 校验身份后才写入；无标题回退手动名/程序名，不新增轮询。保留当前极简侧栏与细线图标，字号由补丁维护（主列表 12.5px、子 Agent 12px），不改终端全局字体。
- **hopen/hget**：经 `hc label` 同步请求，不用 OSC 7501 或 SSH 转发。顶栏 500ms（后台 2000ms）纯内存扫描、按请求 ID 去重并清 label，不能因窗口后台跳过；空闲不重绘。CLI 同步检查所有权，不覆盖第三方文件。下载保持确认、4 MiB 二进制分片、取消清 `.part`、目录临时包 finally 清理、避重名原子落盘。
- **通知/完成信箱**：只替换可确定的来源字段，保留事件标题和正文，不按当前焦点猜来源。前后台完成通知进入持久化 done-inbox，按 address+seq 去重，确认写 seen；不因超时消失，仍遵守有界存储（items 100、seen 200）。普通 Toast 在信箱上方显示并按原超时消失；堆叠动画用原生 transition。后台系统通知保留唤起和跳回目标能力。
- **资源监控/复制提示**：资源采样仅可见且聚焦 SSH Space 时运行，单飞、退避，失焦/本机停止；优先 cgroup 配额与 Working Set。复制提示使用被动鼠标事件，无后台轮询；Codex 配置保留注释、尊重显式 `never`，不伪造 TERM_PROGRAM。

## 验证与交付

按改动范围验证；纯文档修改只核对事实、链接和 diff，无需运行搜索、测试套件或安装。

```sh
npm test
herdr-app check ./mods/code-search
# 依赖生成文件的模块检查完整 bundle 或安装副本；按 HERDR_APP_HOME 调整：
herdr-app check ~/.config/herdr-app/mods/code-search-files
herdr-app status
herdr-app shot /tmp/herdr-mods.png
```

- `herdr-app check` 只检查初始/eager 元素，不代表异步与虚拟行可用。UI 改动必须检查真实截图及异步结果，按范围覆盖滚动/缩放/空结果/错误/焦点；Files 联动实际验证远端打开、行列定位、回终端仍保留文件、返回树解除上下文。
- **用户体验优先于性能刷分**：`scripts/bench_perf.py` 内置 UX Gate（[tests/ux-invariants.test.js](tests/ux-invariants.test.js)，亦可单独运行 `npm run test:ux`），校验实时刷新 SLA、交互保真与数据零丢失红线。性能优化只允许消除无效开销，禁止通过拉大刷新延迟、删减交互能力或擅自放宽 UX 红线阈值来换取基准分数；放宽任何 UX SLA 须先获用户明确同意。
- worker 改动覆盖非法正则、ignore/glob、特殊路径、结果/文件边界、取消回收、失联清理及旧 rg 兼容；文件名模式另测排序、末尾最优候选、空查询和 NUL 分块。性能需要时运行 `scripts/benchmark.py`，不把历史采样当保证。
- 临时验证模块/窗口使用独立名称，结束后关闭并移出安装目录，不干扰用户终端。交付说明实际改动、安装状态、验证结果和未验证项。
- 功能交互变化更新 README；只有开发约束或跨模块契约变化才更新本文件，避免再次堆积逐功能操作说明。
