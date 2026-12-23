# Herdr Mods

原生 [Herdr App](https://herdr.dev/guide/) 增强模块集合，面向 SSH 远端机器和本机目录，提供代码文本搜索、快速打开文件、Files 面板联动与快捷键切换，以及支持实时会话标题的 Agents 侧边栏。

已在 Herdr App 0.1.21（兼容 0.1.18+）、远端 core 0.1.22、Linux ripgrep 0.10.0 上验证。

新增独立 [Herdr Web 子项目](web/README.md)：Node.js 服务提供密钥登录，网页支持桌面 Chromium **全屏 + Keyboard Lock** 与普通窗口/手机受限模式，支持加密连接档案和独立远端部署，连接同一批本机/SSH 终端和 Agent。已包含现有 Spaces、Tabs、分屏、会话切换、断线重连，以及 Files 编辑/CAS 保存、代码/文件搜索、Git Changes、当前行 Blame 和按 Space 的便签；具体迁移边界见子项目说明。它不修改 App 的布局或焦点，不由 mod 安装器部署。

## 功能概览与快捷键

| 功能 | 快捷键 | 命令面板入口 | 对应模块 |
| --- | --- | --- | --- |
| 代码文本搜索 | `⌘⇧F` / `Ctrl⇧F` | 搜索代码 / Search in files | `code-search` |
| 快速打开文件 | `⌘P` | 快速打开文件 / Quick Open | `file-search` |
| 查看 Git 改动（两栏独立 Tab） | 顶栏 **Changes** 按钮 / `⌘⇧G` / `Ctrl⇧G` | 查看 Git 改动 / Git Changes | `git-changes` + `git-tabs` |
| 打开/关闭 Files 面板 | 顶栏 **Files** 按钮 / `⌘⇧E` | 切换 Files 面板 / Toggle Files | `files-panel` + `git-tabs` |
| 展开/收起文件目录树 | 编辑器内 `⌘E` / 左上角文件夹按钮 | — | `code-search-files` |
| 关闭文件标签 / 编辑器窗格 | 编辑器内 `⌘W`（多文件关当前标签，最后一个关窗格回终端；已固定标签不关闭） | — | `code-search-files` |
| 复制当前文件路径 | 编辑器内 `⌘L`（复制完整路径到剪贴板） | — | `code-search-files` |
| 编辑器当前文件内查找 | 正文内 `⌘F` / `Ctrl+F`；`Esc` 关闭 | 顶栏「查找」 | `code-search-files` |
| 终端路径点击直开 | 终端内 `⌘ + Click` / `Ctrl + Click` 文件路径（含 `:行:列` 与 SSH 远端） | — | `code-search-files/link.js` |
| 终端命令行直开编辑器 | `hopen <文件[:行[:列]]>` | — | `bin/hopen` + `git-tabs` |
| 远端 SSH 下载文件到本机 | `hget <文件或目录> [...]` | — | `bin/hget` + `remote-download` |
| 原标签页切换（迁移） | `⌘⌥P` (`cmd-alt-p`) | 切换标签页 / Go to a tab | 官方 `picker` |
| 搜索跳转 Files 定位 & 提交信息 | 点击结果或 `Enter` | — | `code-search-files` |
| Agents 会话标题侧边栏 | — | — | `session-agents` |
| 便签本（悬浮窗，自动存到 ~/Documents/herdr_sticky_notes） | `⌘⇧N`；窗内 `⌘N` 新建 / `Esc`·`⌘W` 完成 | 便签本 / Sticky Notes | `sticky-notes` |
| 临时终端（当前本机或 SSH 目录） | `⌘⇧\` 打开/唤回；窗内 `⌘W` 隐藏，点 `✕` 销毁 | 临时悬浮终端 / Scratch Terminal | `scratch-terminal` + `scratch-close` |
| 每日更新检测与一键更新 | — | Herdr Mods 更新 | `mods-updater` + `git-tabs` |

### 1. 代码文本搜索（`code-search`）
- 自动绑定打开面板时的机器（SSH 或本机）、当前目录与 space/tab；可在“筛选”中修改搜索目录。
- 输入后等待 350 ms 自动搜索，或按 `Enter` 立即触发；支持大小写（`⌥⌘C`）、全词（`⌥⌘W`）、Rust 正则、隐藏文件、忽略 `.gitignore` 开关。
- 包含/排除使用 ripgrep glob，以分号或换行分隔（如 `*.{cc,h}; src/**`）。正向 glob 按 ripgrep 语义覆盖隐藏文件和 ignore 规则；`.git` 始终排除。
- 弹窗占应用窗口 90%；结果按文件分组，支持折叠/展开与普通文本匹配高亮；点击或 `↑↓` + `Enter` 关闭弹窗并在同一机器的 **Files** 面板打开文件并定位行列。
- 停止按钮可取消扫描，关闭窗口立即释放结果；搜索词和源码片段不写入持久化状态。
- 搜索框内 `↑` / `↓` 切换最近搜索关键词，向下回到最新位置恢复原输入；`Alt+↑` / `Alt+↓` 选择结果，`Enter` 搜索或打开所选结果。历史去重保留最近 50 条，关闭面板仍保留，重启 App 清空。

### 2. 快速打开文件（`file-search`）
- 按文件名、路径片段或字符顺序缩写模糊匹配（如 `fsh`），支持空格组合多个关键词（如 `src search`）；大小写不敏感，文件名完整/连续匹配优先。
- 空输入或纯空格不启动搜索，展示当前机器、Space 和目录下最近通过 ⌘P 成功打开的文件（LRU，最多显示 50 项）；重复打开置顶，清空输入立即取消搜索并恢复最近列表。历史跨重启保留，总计最多 200 条，只存文件定位信息，不记录查询词或文件内容。
- `↑↓` 选择，`Enter` 或点击直接在 **Files** 面板打开对应文件。
- 安装时会将官方默认的 `⌘P`（`mod.open:picker`）迁移到 `file-search`，同时为原 `picker` 绑定 `⌘⌥P` 并保留命令面板入口；已有自定义快捷键不会被覆盖。

### 3. 查看 Git 改动（`git-changes` + `git-tabs`）
- 直接复用顶部栏的 **Changes** 按钮（也支持 `⌘⇧G` / `Ctrl⇧G` 或命令面板），支持 **Toggle 切换**：未激活 `Changes` Tab 时在当前 space 新开或切到已有 `Changes` Tab 并刷新；当前已处于 `Changes` Tab 时再次按 `⌘⇧G` 或点击 **Changes** 按钮则自动关闭 `Changes` Tab 并回到之前的标签页（若 `Changes` 是当前 space 唯一标签页则保持不关闭）。
- **双视图切换**：顶部提供 **工作区** 与 **分支全部（PR/MR Diff）** 两种模式：
  - **工作区模式**（快捷键 `1`/`2`/`3`）：左侧清晰区分 **已暂存 · `git add`**（`git diff --cached`）、**未暂存 · 已跟踪**（`git diff`）与 **未跟踪 · Untracked**（`??` 新文件，青色独立分组与 `?` 徽标），支持 `全部` / `已暂存` / `未暂存` 筛选，并提供 **隐藏未跟踪** 开关（快捷键 `U`）一键筛掉所有 Untracked 文件；同时包含 `git add` 与工作区修改的 `MM` 文件会在暂存与未暂存两区各自列出。
  - **分支全部改动模式**（快捷键 `4` 或 `B`）：自动检测基线分支（优先 `origin/HEAD`、`origin/main` / `origin/master`、`main` / `master`，存在多个候选时可点击基线标签切换），基于 `git merge-base <base> HEAD` 与工作区对比（`git diff <mergeBase>` 并独立分组展示未跟踪新文件），一次查看 **已提交 + 已暂存 + 未暂存 + Untracked** 的完整 PR/MR 改动，同时屏蔽基线分支后续的无关提交；支持按 `全部` / `已提交` / `本地` 筛选，同样支持 **隐藏未跟踪** 开关（快捷键 `U`）随时筛掉未跟踪文件。
- **高对比 Diff 视图**：左侧文件栏采用彩色状态徽标、分组色条与高亮选中态；右侧 Diff 采用独立着色行号栏、左侧红绿指示条、鲜明 hunk 蓝条以及行内字符级差异高亮，顶部附带该文件最近一条 Git 提交信息，并可一键在右侧 **Files** 面板打开查看全文。

### 4. 独立编辑器窗格 / 标签页、多文件编辑、逐行 Git Blame 与终端点击直开（`code-search-files` / `files-panel`）
- **`code-search-files`**：已彻底解绑官方右侧 `files` 抽屉（不再克隆/修补 `upstream.js`，也不再强依赖特定布局节点），以 Herdr 原生 **Mod Pane（右侧分屏）** 或 **独立 Mod Tab** 运行；顶部栏 **Files** 按钮与 `⌘⇧E` 统一复用该编辑器面板开关逻辑。
  - **统一打开路由 & 多文件标签**：`⌘P`、`⌘⇧F`、`hopen`、`git-changes`「打开全文」与终端 `Cmd+Click` 统一在当前 Tab 右侧分屏打开编辑器；同一 Tab 再次打开其他文件时自动**复用已有编辑器窗格并新增文件标签**，不覆盖未保存文件。在编辑器内按 `⌘L` 可直接复制当前文件的完整路径并弹出提示。**固定标签（Pin）**：点击当前标签上的图钉或在任意标签上右键即可固定/取消固定；固定标签按固定顺序集中在最前，不会被 16 个标签上限自动回收，`⌘W` 也不会关闭它（需先取消固定）。支持顶栏一键 `⤢` 原生 `pane.zoom` 放大、`↗ 独立标签` 将当前 Files 面板（含全部已打开文件、固定状态与目录树状态）移至独立 `Files` 标签页，以及可折叠的内置目录树（复用 Herdr `herdr.repoStatus.v2` 缓存，支持拖拽文件/目录路径直入终端 `drag_paths`）。
  - **终端 `Cmd+Click` 直开（`link.js`）**：接入 Herdr 原生 `link_handlers`，在本机与 SSH 远端终端中按住 `⌘`（Linux/Windows `Ctrl`）点击报错栈或路径（支持 `:行:列`、`#L行`、`~` 与相对路径），直接分屏打开并定位；图片、PDF、压缩包等二进制文件自动交回系统默认打开方式。
  - **当前文件内查找**：点击代码正文后按 `⌘F` / `Ctrl+F`，或点击顶栏「查找」，在原生编辑器右上角弹出 VS Code 风格悬浮搜索框（不切换视图、不占正文行高，开关与跳转零画面抖动）。查找期间自动压暗非命中行的行号（通过 `gpui-base` 主题 `muted_foreground` 动态生效、退出立即还原，不影响侧栏与代码语法色），让当前命中行的行号高亮跳出；当目标命中位于当前视口外时自动将其居中到屏幕中部，已在当前画面内的多次命中则原地切换不强制滚动；直接基于当前原生编辑器文本（含未保存修改）搜索并跳转到匹配位置，支持大小写、全词、正则、会话内 50 条历史（`↑`/`↓`）与最多 5,000 个匹配；查找期间仍可在原生编辑器中自由选择或编辑文字，选中其他文本后按 `⌘F` 或点「搜选中」可直接替换为新搜索关键词；`Esc` 退出并将焦点与原生选区还原到当前匹配。焦点在终端时 `⌘F` 仍只打开终端搜索。
  - **直接编辑、双向实时同步、原子保存与本地草稿兜底（本机 + SSH 远端）**：打开文件即可编辑（支持软换行切换、`2 / 4` 空格缩进切换与原生 Markdown 语法着色），未保存时标签旁显示 `●` 并在顶栏出现 **`保存`**（`⌘S` / `Ctrl+S`）与 **`还原`**。**外部修改实时同步**：本机文件通过父目录 `watchFolder` 实时监听（兼容软链接目录），SSH 远端文件在窗口可见且聚焦时每 2s 以轻量 `stat` 探测变更，并在切换文件标签、窗口重新聚焦时立即校验；当前无未保存修改时原地静默重载、保留光标行列不抢焦点并短暂提示 `已同步`（同步刷新查找与 Blame）；存在未保存修改或文件在磁盘被删除时保留本地内容并弹出冲突/删除横幅供选择「重新加载」「强制覆盖/重新保存」或关闭。本机走 `writeTextFile` CAS，SSH 远端走 `python3` 分片原子写入与 SHA-256 CAS 冲突检测；未保存修改在输入停顿 0.9s 后增量备份到 `appHome()/data/code-editor/`（`drafts.json` 为索引，`entries/` 存正文，兼容旧草稿），关闭时立即补写，即便误点原生窗格顶栏 `×` 也能在下次打开时一键恢复草稿。
  - **大文件（> 1 MiB）分块只读预览、本地缓存、索引搜索与主动编辑**：当本机或 SSH 远端文件超过 1 MiB 时自动切入只读分块视图（默认 256 KiB 窗口、行/UTF-8 边界对齐、超 4,000 字节长行截断保护、二进制自动识别），工具栏支持 `开头` / `← 上页` / `下页 →` / `末尾`、百分比/字节偏移跳转（如 `42%`、`10M`、`500K`）与手动刷新。**本地缓存加速**：1–48 MiB 的 SSH 文件后台自动分片缓存到私有临时目录（`/tmp/herdr-large-preview-<uid>/`，`0700`/`0600`，按 `size:mtime:inode` 校验，总上限 2 GiB / 2048 MiB LRU 清理），> 48 MiB 可点 **「本地缓存」**（上限 256 MiB、支持取消）拉取后无缝切换本机磁盘读取与本机 `rg` 搜索。**索引搜索不卡顿**：按 `⌘F` 输入后按 `Enter` 触发一次 `rg --byte-offset` 索引搜索（最多 1,000 条），选中正文文字后按 `⌘F`（或查找期间拖选新文字后点 **「搜选中」**）可自动填入搜索框并按当前光标位置锚定发起搜索、在窗口内精准高亮匹配词；远端搜索优先围绕当前偏移批量预取前 6 处不重叠命中窗口，配合结果列表、100ms 跳转防抖、12 块内存 LRU 缓存与下一条后台预取。**主动编辑按钮**：点击 **「编辑片段」** 可对任意大小（非二进制、严格 UTF-8、无截断长行）的当前窗口进入原生编辑，保存时经 `hc exec -i` 二进制流做原子字节区间 splice + 流式 SHA-256/stat 冲突校验写回；1–8 MiB 文件另提供 **「全量编辑」**（确认后进入降级模式，关闭高亮/折叠/自动同步与草稿兜底，仅手动 `⌘S` 保存，冲突时仅允许重新加载）。
  - **当前行实时 Blame 与整页 Blame**：底部栏实时展示当前行号、短 hash、作者、时间、提交标题及可点击的 **GitLab MR (`MR !xxx ↗`) / GitHub PR (`PR #xxx ↗`)**（继续支持 `.env` 配置 `HERDR_GIT_MR_BASE_URL`）。点击 **`Blame`** 进入虚拟列表逐行视图；在较窄分屏内会自动触发原生 `pane.zoom` 放大，退出时自动还原。
- **`files-panel` & 顶栏 Files 按钮**：按 `⌘⇧E` 或点击右上角 **Files** 按钮统一在当前 Tab 右侧分屏打开带目录树的 `code-search-files` 面板；若当前 Tab 已打开该面板，再次按 `⌘⇧E` 或点击 **Files** 按钮则直接关闭面板（有未保存修改时先弹确认），并按 Tab 自动保存已打开的文件标签、固定状态、光标行与目录树状态，下次 toggle 重新打开时自动恢复（仅按需加载当前激活标签）。在编辑器窗格内按 `⌘E` 或点击左上角文件夹按钮可随时展开/收起左侧文件目录树。

### 5. 终端命令行直开编辑器（`hopen` + `git-tabs`）
- 在 Herdr App 打开的**本机或任意 SSH 远端终端**中，直接通过 `hopen` 命令在当前 Tab 右侧编辑器分屏打开文件、跳转行号或打开整页 Git Blame（跨任意布局可用，无需 SSH 端口转发、不污染 Agents 列表）：
  - `hopen path/to/file` / `hopen path/to/file:42` / `hopen path/to/file:42:10`（文件不存在时自动新建并按需创建父目录；兼容 `file#L42`、`+42 file`、`file://` URI 与含冒号/中文/空格的真实文件名）
  - `hopen -b path/to/file[:42]`：直接以整页逐行 Git Blame 视图打开（窄分屏自动原生 `pane.zoom`）
  - `hopen -k path/to/file[:42]`：在右侧分屏打开同时**保持终端键盘焦点**
  - `hopen .` / `hopen path/to/dir`：在编辑器分屏中展开浏览目标目录树
  - `hopen -c`：关闭当前 Tab 的编辑器窗格（有未保存修改时先弹确认）；`hopen --check`：一键自检当前终端环境
- **安装友好**：运行 `python3 scripts/install.py` 会自动将 `hopen` 安装到本机 `~/.local/bin/hopen`，并通过已有 `herdr-core` 连接自动同步到所有已连通的 SSH 远端机器（带所有权校验，绝不覆盖第三方同名文件）；后续新增 SSH 机器时只需运行 `python3 scripts/install.py --sync-cli`（或 `npm run sync-cli`）即可秒级同步。

### 5.1 远端 SSH 命令行下载到本机（`hget` + `remote-download`）
- 在任意 SSH 远端（或本机）Herdr 终端中执行 `hget`，Herdr App 会立即弹出**居中下载确认窗口**，显示来源机器、文件名、远端路径、文件大小与本机保存目录（默认 `~/Downloads`，可点击「更改目录…」切换并记住），确认后流式下载到本机：
  - `hget xxx.txt` / `hget a.bin b.png`：支持单个或多个任意类型/大小的普通文件（通过 `hc exec` 按 4 MiB 二进制分片流式传输，实时进度条、支持中途取消，同名默认自动重命名不覆盖）。
  - `hget ./logs`：传入目录时自动在远端打包为 `<目录名>.tar.gz` 后分片下载，完成后自动清理远端临时包。
  - `hget -o custom.txt xxx.txt`：自定义保存文件名；`hget --check`：环境自检。
  - 下载完成后弹窗提供「在 Finder 中显示」与「复制路径」按钮，并发送系统通知。
- `python3 scripts/install.py`（及 `--sync-cli`）会自动将 `hget` 安装到本机 `~/.local/bin/hget` 并同步到所有已连通的 SSH 远端机器。

### 6. Agents 会话标题侧边栏（`session-agents`）
- Freehand 使用官方彩色图标，统一显示于 Agents 列表、标签栏与启动菜单；图标安装在本机 App 的 `assets/freehand/`，也适用于 SSH 远端会话。在本机或 SSH 终端中，可手动执行 `(printf '\033]7501;app=freehand:state=idle\007'; exec freehand)` 启动并通知 Herdr；图标无需传到远端。
- Freehand 图标安装：完整安装或 `python3 scripts/install.py --only freehand` 仅合并本机 Herdr 的程序名称、启动入口及图标，不修改 Freehand 配置、不安装 hook。手动通知仅上报 `idle` 以识别 Agent 身份，不跟踪工作中/完成状态。
- 克隆官方 `agents` 模块，保留状态、优先级/分组排序、pin、键盘导航与子 agent 树；侧边栏条目与子 agent 采用更紧凑的 11px 字号。
- **Agents LFU Top-N 展示（可开关、可配置 N）**：`AGENTS` 标题栏新增 `LFU` 快捷开关胶囊（左键一键开启/关闭，右键打开配置弹窗），最右侧排序按钮改为左键直接切换 `Priority` / `Grouped by space`（若 LFU 开启则同步退出 LFU），右键打开配置弹窗；在弹窗内可开关 **「仅展示最常使用」**、通过 `− / +`、直接输入数字或快捷预设（`3 / 5 / 8 / 10 / 15 / 20`，范围 `1–50`）实时调整 `Top N`，或一键 **「重置计数」** 清空历史频次（持久化保存，同时支持 `session-agents` 与 `sheet-side-aliases`）。开启后按使用频次（聚焦切换、点击、对话轮次/待处理事件及子 agent 活跃变化，同频按最近使用时间兜底）做 LFU 排序，仅展示前 N 个 Agent 并附带使用次数（如 `12×`）、所属 Space/机器副标题与同步键盘导航顺序，底部提示隐藏数量（含待处理/运行中计数）与一键「展开全部」；即使在关闭状态下也持续静默统计使用频次（SSH 断线重连不会误增旧会话频次），随时开启即刻生效。
- **侧栏分组拖拽排序**：SPACES 栏目支持直接鼠标拖动不同 machine 标题调整各机器分组的相对顺序（保留折叠、右键设别名与组内 Space 拖拽）；AGENTS 栏目在按 Space 分组（`Grouped by space`）模式下支持鼠标拖动不同 Space 组标题调整分组相对顺序并同步键盘导航顺序，排序持久化保存。
- **SSH 远端空间一键立即重连**：网络切换（如 Wi-Fi / 有线切换）导致远端机器进入 `unreachable` 或阻塞在 `connecting` 时，无需等待 `herdr-core` 的退避重试周期——SPACES 侧栏每台离线机器标题右侧自动出现 **「重连」** 按钮（`SPACES` 栏顶提供 **重连全部离线机器** 图标按钮），右键机器标题弹窗与底部状态栏（当前远端空间离线时）亦提供 **「立即重连」** 入口；点击后通过 `hc connect` 调用 `herdr-core` 原生 `machine.connect` 立即发起拨号并刷新空间与资源状态（不移除已有机器或终端，`needs_login` 与 `rebuilt` 原有提示流程保持不变）。
- Codex 等使用自己上报的实时终端标题；agy 使用 hook 提供的明确 conversation ID 读取真实标题（ConversationService，不可用时读取该 ID 对应的 ≤64 KiB `annotations/<id>.pbtxt`）。`report.msg` 是提示词/状态摘要，不作为 agy 会话标题。
- 标签绑定 conversation ID、终端创建时间与前台进程 PID；切换会话先清空旧标题，延迟 worker 校验身份后才写入；旧版无身份标签不再采信。标题缓存也按会话/进程隔离，避免退出重开或切换后串名。完整标题、space 与主机名放入 tooltip。
- 未取得有效标题时回退手动标签名或程序名；不按 cwd/最近会话猜测，不扫描聊天记录，不新增后台轮询。hook 不依赖 LS 环境变量必定存在，标题重试在有界后台任务执行。安装后已有空闲会话在下一次 hook 事件刷新，重命名在下一次事件同步。

### 7. 远端 SSH 资源状态栏（`remote-status`）
- 克隆官方 `workspace-status` 底部状态栏，在 **SSH 远端 space** 底部左侧（紧邻远端主机名）精简展示 `CPU xx% · MEM xx% · DISK xxG free`（切回本机 `This computer` 时自动隐藏）。
- **完全懒加载**：仅在当前窗口可见/激活且聚焦在 SSH 远端 space 时才启动 3 秒定时器并采样（首次切入 450ms 自动补采一次快速算出 CPU%）；切回本机空间、窗口失焦/隐藏或聚焦本地浮窗终端时自动停止定时器，零后台轮询、无需安装远端脚本。
- 自动适配 **cgroup v2 → cgroup v1 → Linux `/proc`**，按 `/proc/1/cgroup` 与 `/proc/self/cgroup` 自动定位当前容器根 cgroup（同时支持容器 bind-mount 与宿主机完整 cgroup 树），准确读取容器配额与 Working Set 内存（`usage - inactive_file`），磁盘按当前工作目录挂载点统一显示剩余空间（如 `618G free`，`<100G` 琥珀警告、`<70G` 红色高亮）；CPU/内存支持阈值着色（≥75% 琥珀警告、≥90% 红色高亮），悬浮显示核数、内存明细与磁盘使用详情，点击立即刷新，远端离线时自动退避至 10 秒重试。

### 8. 便签本（`sticky-notes`）
- `⌘⇧N` 或命令面板「便签本」打开悬浮窗（应用窗口 88%），默认仅显示打开时当前 Space 的便签（按稳定 ID 绑定，Space 改名不影响归属）；「显示其他 Space」开关可查看全部并标明所属项目。旧版未归属便签在首次打开时绑定当前 Space，新建便签始终属于打开时的 Space。便签以卡片平铺（首行标题 + 正文预览 + 文件名/修改时间，按最近修改排序）。
- 点「＋ 新便签」或按 `⌘N`：在**窗口正中**弹出大号编辑卡片并自动聚焦，15px 字号、软换行；顶栏实时预览将保存的文件名，可选 6 种卡片颜色。单击已有卡片选中，Enter 或再次点击在同一位置编辑。
- 便签文件暂时不可读时保留卡片和恢复草稿，显示「暂不可读」；打开卡片会重新读取，成功后恢复编辑。
- **关闭即保存**：`Esc` / `⌘W` / `⌘Enter` / 点「完成」/ 点遮罩关闭编辑卡片，或关闭整个便签本（含退出 App）时，自动写入 `~/Documents/herdr_sticky_notes/<首行前 45 字>_<创建日期 YYYY-MM-DD>.txt`；首行中 `/ \ : * ? " < > |` 与控制字符替换为空格，重名追加 ` (2)`。修改首行会改名（旧文件内容未被外部改动时才删除）；外部改过的文件不覆盖，另存新名。
- 删除会先保存最新内容到 `~/Documents/herdr_sticky_notes`，再从便签本索引移除卡片，本地文件保留。清空内容后关闭也只移除卡片，保留此前保存的文件；空白新便签不保存。选中卡片按 `Delete` / `Backspace`（或编辑顶栏「删除」）打开确认弹窗；点击「确认删除」/ Enter 执行，点击弹窗外 / Esc /「取消」仅取消。编辑正文时 Delete / Backspace 仍正常删字。编辑中每 0.9s 写一份草稿到 `~/.config/herdr-app/data/sticky-notes/draft.json`，崩溃后下次打开自动恢复；便签列表索引在同目录 `index.json`（不会扫描整个 Documents）。

### 9. 临时终端（`scratch-terminal`）
- `⌘⇧\` 在当前 space 的机器和目录新建临时 shell，显示于居中浮窗；窗内按 `⌘W`（或点击窗外）仅**隐藏关闭浮窗**并保留后台终端进程，再次按 `⌘⇧\` 直接重新挂载回该终端；点击标题栏右上角 `✕` 才真正**销毁终端并关闭窗口**。
- 启动占位层无边框、阴影和背景，不闪过横线；拿到终端地址后直接显示原生终端，不再通过 8ms 轮询等待终端列表同步。实际 shell 就绪时间仍取决于本机/SSH 连接与 shell 初始化。
- 在有 Agent 的普通标签页内按 `⌘W`，弹出关闭确认；`Enter` 或点「确认关闭」才结束该标签页的终端与会话。`Esc`、点取消或弹窗外均取消，不关闭标签页。普通 shell 标签页仍直接关闭；临时终端和 Files 沿用各自的关闭行为。

### 10. Cupertino Studio 主题与浮动圆角工作区（`themes/cupertino-dark.json` / `themes/cupertino-light.json`）
- 依据 Apple Human Interface Guidelines 设计的深浅双外观主题对：深色采用中性低眩光黑曜石外壳（`#141518`）配微浮工作区卡片（`#1b1c20`），浅色采用 macOS 瓷白卡片（`#ffffff`）配暖中性浅灰外壳（`#eceef1`），所有正文、次级元数据、状态信号与 16 色 ANSI 终端配色均通过 WCAG AA（≥4.5:1）对比度校验。
- **Space 与 Agent 分层色彩标识（`theme-palette.js`）**：不同 Space 依据 `space.colors` 6 色语义色板渲染柔光图标徽章、激活左侧色条与顶栏激活标签色条；`AGENTS` 侧栏同步在 Space 分组头、置顶/优先级/LFU 行展示对应 Space 色点，并为不同 Agent 程序（Codex、Claude、Antigravity、Gemini、Cursor、Copilot、OpenCode 等）提供深浅自适应品牌色与柔光图标底托，普通终端标签（zsh/bash 等）保持中性灰，确保色彩语义清晰克制。
- 增强布局统一顶部栏高度至 `46px`（与左侧品牌区齐平），去除外壳多余分割线与单窗格高亮外框（`focus_lone: false`），将主终端区与右侧 Files 面板纳入一致的 `11px` 圆角浮动卡片，并启用 `sheet-pane` 无割裂标题栏（支持 `program_background`）与分屏淡化（`veil: 0.14`）。
- 布局默认配置为 `{"light": "cupertino-light", "dark": "cupertino-dark"}` 跟随系统/应用外观；可在 Herdr Settings 随时切换其他主题，也可运行 `python3 scripts/install.py --only theme` 单独安装或重新应用该主题与布局外观。

## 项目结构

```text
.
├── bin/
│   └── hopen                 # 单文件 Python 3 CLI：在 Herdr 终端（本机/SSH 远端）通过 hc label 打开 Files 面板
├── mods/
│   ├── code-search/          # 全局代码文本搜索 UI、纯逻辑模型、远端 rg worker 与 RPC 客户端
│   │   ├── main.js           # 原生 GPUI 搜索界面、防抖、分批拉取、Files 跳转
│   │   ├── model.js          # 目录解析、glob 切分、结果分组、文本高亮等纯函数
│   │   ├── mod.json          # overlay 尺寸与命令面板入口
│   │   ├── worker.py         # 仅用 Python 标准库的按需 rg 辅助进程与 Unix socket 服务
│   │   └── rpc.py            # 一次性 Unix socket 客户端（poll / stop）
│   ├── file-search/          # ⌘P 文件名快速打开 UI（安装时打包公共搜索基类与 worker）
│   │   ├── main.js           # 文件候选视图与路径快照选择
│   │   └── mod.json          # overlay 配置及 file-search / picker 命令面板入口
│   ├── code-search-files/    # 克隆官方 files 后的增强入口（安装时生成 upstream.js）
│   │   ├── main.js           # 消费文件打开请求、在线编辑保存、选区定位与底部提交/Blame 栏
│   │   ├── file-save.js      # 纯 JS UTF-8/Base64/SHA-256 与本机/SSH 远端原子 CAS 保存逻辑
│   │   ├── git-info.js       # 单文件最近 Git 提交信息解析与路径拆分纯函数
│   │   └── selection.js      # UTF-8 字节列号转 EditorState UTF-16 偏移
│   ├── git-changes/          # 独立 Tab 两栏 Git 改动查看器（支持 git add 已暂存与工作区）
│   │   ├── main.js           # 左侧文件列表 + 右侧虚拟滚动 Diff 视图（兼 ⌘⇧G 瞬时跳转入口）
│   │   ├── model.js          # git status/numstat/diff 解析、分组筛选、Tab 查找与行号计算
│   │   └── mod.json          # Tab 标题与命令面板入口
│   ├── git-tabs/             # 克隆官方 tabs 后的顶栏 Changes 按钮与终端 hopen 监听扩展
│   │   ├── changes-tab.js    # 复用顶栏 Changes 按钮：新建/切换独立 Changes Tab
│   │   ├── open-file-model.js # hopen label 解析、终端来源/子 agent 定位与上下文计算纯函数
│   │   └── open-file-listener.js # 监听 herdr.open-file label 并联动 Files 面板与清理 label
│   ├── files-panel/          # ⌘⇧E 与命令面板的 Files 面板切换入口
│   │   ├── main.js           # 瞬时切换 layout 并关闭自身 overlay
│   │   └── mod.json          # 命令面板入口定义
│   ├── session-agents/       # 克隆官方 agents 后的会话标题解析逻辑
│   │   └── names.js          # 终端标题 / agy 会话身份校验与安全回退
│   ├── sticky-notes/         # 便签本悬浮窗：平铺卡片、居中编辑、关闭即存 ~/Documents/herdr_sticky_notes
│   │   ├── main.js           # GPUI 视图、编辑生命周期、文件保存/改名/废纸篓与草稿恢复
│   │   ├── model.js          # 文件名（首行 45 字 + 日期）、索引解析、网格与预览纯函数
│   │   └── mod.json          # dialog overlay 尺寸与命令面板入口
│   └── remote-status/        # 克隆官方 workspace-status 后的 SSH 远端资源状态栏
│       ├── metrics.js        # cgroup v2/v1 + /proc 只读探测脚本、解析与格式化纯函数
│       └── monitor.js        # 2 秒轮询调度、失焦休眠、退避重试与状态栏渲染
├── scripts/
│   ├── install.py            # 检查、备份、安装全部模块与主题、克隆接入布局、合并快捷键与同步 CLI
│   ├── themes_installer.py   # Cupertino Studio 深浅主题安全安装器与浮动圆角工作区布局收敛
│   ├── cli_installer.py      # 本机与 SSH 远端 hopen CLI 安全安装/同步器（基于 hc exec -i）
│   ├── agents_patch.py       # 对克隆后的官方 agents 源码执行可校验的局部补丁
│   ├── tabs_patch.py         # 对克隆后的官方 tabs 源码执行可校验的局部补丁
│   ├── status_patch.py       # 对克隆后的官方 workspace-status 源码执行可校验的局部补丁
│   └── benchmark.py          # 通过 Herdr 远端通道执行只读搜索并统计耗时/传输量/RSS
├── themes/
│   ├── cupertino-dark.json   # Cupertino Studio 深色主题（WCAG AA 全量校验）
│   └── cupertino-light.json  # Cupertino Studio 浅色主题（WCAG AA 全量校验）
├── tests/
│   ├── test_worker.py        # Python worker 集成测试（内容搜索、文件名模糊排序、取消、失联回收等）
│   ├── test_hopen.py         # hopen CLI 解析、预检、tabs 补丁与本机/远端安装器测试
│   ├── open-file-listener.test.js # herdr.open-file label 解析、终端/子 agent 来源映射与去重测试
│   ├── model.test.js         # 搜索过滤、分组、高亮与 UTF-8/UTF-16 定位测试
│   ├── search-lifecycle.test.js # 空输入抑制、防抖取消与停止 worker 测试
│   ├── agent-names.test.js   # Codex 标题、agy 会话隔离与回退规则测试
│   ├── git-changes.test.js   # 文件提交信息解析、暂存/工作区 status 与 diff 解析测试
│   ├── git-blame.test.js     # 逐行 Blame、MR/PR 链接解析与 .env 覆盖测试
│   ├── remote-status.test.js # 远端 cgroup v2/v1、/proc 与磁盘指标解析测试
│   └── sticky-notes.test.js  # 便签文件名截断/清洗、重名后缀、索引容错与网格预览测试
├── package.json              # npm scripts（test / install-mod / sync-cli）
├── AGENTS.md                 # 开发约定、架构边界与维护指南
└── README.md
```

> 说明：`code-search-files/upstream.js`、`session-agents/upstream.js` 以及 `file-search` 的共享打包副本（`search-base.js`、`model.js`、`worker.py`、`rpc.py`）均由 `scripts/install.py` 在目标机器安装时生成，源码目录中不包含这些文件是正常的。

## 性能设计与边界

- **无常驻进程、无全仓索引**：不建索引、不复制代码库到本机、不常驻 daemon。每次搜索通过 Herdr `exec(..., { on })` 复用已有 SSH 连接在目标机器启动 Python 标准库辅助进程与 2 线程 ripgrep，无需在远端安装任何脚本或依赖包。
- **有界分批与自动回收**：
  - 内容搜索通过用户私有 `/tmp` 目录下的 Unix socket（0700）每次最多拉取 160 行，UI 串行轮询间隔 ≥180 ms，结束后停止轮询；虚拟列表仅渲染可见行。
  - 内容搜索上限：最多 **2,000 个匹配行**或 **2 MiB** 序列化结果，单文件 ≤**2 MiB**，最长扫描 **25 秒**，regex/DFA 上限各 1 MiB，关闭 mmap，不跟随目录软链接；超过 2,000 字节的长行保留位置并显示省略提示。
  - 文件名搜索使用 `rg --files --null` 枚举路径（默认遵守 ignore / 跳过隐藏文件，不应用内容搜索的 2 MiB 文件筛选），远端最小堆只保留评分最高的 **200 项**，每批返回 ≤**512 KiB** 替换快照，扫描完整目录以免漏掉靠后的最优匹配。
  - 取消直接 `kill/wait` ripgrep 子进程；UI 关闭、重载或断线后 **8 秒**无拉取自动退出并清理 socket；Herdr `exec` 另有 **40 秒**兜底。
- **环境要求**：目标远端需为 Unix 系统且具备 `python3` 与 `rg`（暂不支持 Windows 远端）；本机需已安装并运行 Herdr App（`herdr-app` 在 `PATH` 中）。Node.js 仅用于运行本项目 JS 测试。

## 安装与验证

```sh
npm test
python3 scripts/install.py
```

安装脚本（支持 `HERDR_APP_HOME`，默认 `~/.config/herdr-app`）会依次完成：

1. 安装 `code-search`、`files-panel`、`git-changes`，并在临时目录打包校验后安装 `file-search`。
2. 通过 `herdr-app do mod.clone` 克隆接收方当前版本的官方 `files`（为 `code-search-files`）、`agents`（为 `session-agents`）和 `tabs`（为 `git-tabs`），保留原始入口为 `upstream.js` 再应用局部扩展。
3. 克隆当前布局为 `<原布局>-code-search`（冲突时自动加序号），在副本中将 `files` 替换为 `code-search-files`、将官方 `agents` 替换为 `session-agents`、将官方 `tabs` 替换为 `git-tabs`，并切换到该增强布局。官方布局与官方模块保持不变，可随时切换回原版。
4. 合并未占用的快捷键（`cmd-shift-f`、`ctrl-shift-f`、`cmd-p`、`cmd-alt-p`、`cmd-shift-e`、`cmd-shift-g`、`ctrl-shift-g`）；升级前旧模块与 `keys.json` 会备份至 `code-search-backups/<timestamp>/`。若检测到同名第三方模块、自定义 Files 面板或缺失标准布局节点，安装器会拒绝覆盖并退出。
5. 将 `bin/hopen` 安装到本机 `~/.local/bin/hopen`，并通过 `hc machine ls --json` 与 `hc exec -i` 自动同步到所有已连通的 SSH 远端机器（仅更新含本项目所有权标记的 `hopen`，不覆盖第三方同名文件）。后续新增 SSH 远端机器时可单独运行 `python3 scripts/install.py --sync-cli`（或 `npm run sync-cli`）；也可传 `--skip-remote-cli` 仅做本机安装。

快速打开模块验证：

```sh
herdr-app do mod.open '{"name":"code-search"}'
herdr-app do mod.open '{"name":"file-search"}'
herdr-app do mod.open '{"name":"git-changes"}'
```

只读性能复现：

```sh
python3 scripts/benchmark.py <Herdr机器名> <绝对目录> include
# 文件名模式：
python3 scripts/benchmark.py <Herdr机器名> <绝对目录> config files
```

2026-12-01 远端大仓实测：`include` 2,000 行，辅助程序首批 0.226 s，分批读取完成 2.936 s，284,482 字节传输，辅助进程 RSS 采样峰值 13,460 KiB，Herdr UI 完成约 3.5 s。一次无匹配的完整扫描耗时 2.88 s，辅助进程 12,436 KiB、ripgrep 11,788 KiB（RSS 采样值，短生命周期进程可能漏采）。以上仅作该次环境下的参考记录，不构成跨机器性能保证或 Herdr 总内存上界。

参考：[Herdr Guide](https://herdr.dev/guide/)，以及安装版本生成的 `~/.config/herdr-app/AGENTS.md`、`herdr.d.ts`、`gpui-kit.d.ts`。

### 通知内容与来源

系统通知和应用内卡片保留原始事件标题（如 `An agent finished` / `An agent needs you`）及具体正文，只将对应的 `space / tab` 来源替换为 `space · 文件夹名`（shell）或 `space · session 标题`（agent）。数字及手动 tab 名不作为 shell 来源。无法唯一确定来源时保留原通知；不会用 session 标题覆盖“工作完成”等事件内容。

- 通知来源中的 agent session 标题去掉与 space 名相同的 ` | 目录名` 后缀，最多显示 40 个 Unicode 字符（含末尾 `…`）；只格式化通知来源，不改实际会话标题、事件标题或正文内容。

并行 worktree 开发便签时，可用 `python3 scripts/install.py --only sticky-notes` 仅同步便签模块，不改其他模块、布局或快捷键。

- 便签默认保存到 `~/Documents/herdr_sticky_notes/`，保存前 `mkdir -p` 自动创建；已有便签再次保存时迁入此目录，旧文件仅在内容未被外部修改时清理。删除卡片先保存并仅移除索引，不删除本地文件。

- Agent 标签页关闭确认依据当前 `program` / 有效 Agent 状态判断；`program.shell=true` 优先排除，`pane.app` 可能在 quit 后保留（如 `codex`），不得仅凭该历史字段弹确认。同 Tab 其他分屏仍运行 Agent 时继续确认。可用 `python3 scripts/install.py --only scratch-close` 单独更新关闭保护。
