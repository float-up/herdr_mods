# Herdr Code Search

原生 Herdr 代码搜索模块，支持已有 SSH 连接和本机目录。已在 Herdr App 0.1.18、远端 core 0.1.22、Linux ripgrep 0.10.0 上验证。

## 使用

- **⌘⇧E：切换 Files 面板**。Files 已展开时关闭；面板隐藏或显示 Changes 时打开 Files。
- **Agents 显示会话标题**：优先显示 agent 自己上报的实时终端标题（如 Codex session name）或 OSC 7501 状态消息中的会话标题（如 Antigravity `agy` 的 `report.msg`），主机与完整标题放在悬浮提示中，不再挤占标题宽度。未上报标题时优先回退到手动命名的标签名或程序名（避免显示自动标签序号 `1`）；不扫描会话历史、不新增后台轮询。
- **⌘P：快速打开文件**。输入文件名、路径片段或缩写（如 `fsh`），可用空格组合关键词（如 `src search`）；大小写不敏感，文件名完整/连续匹配优先。↑↓ 选择，Enter 或点击在 Files 打开。空输入或纯空格不启动搜索；清空输入立即取消搜索并清除结果。
- 原 ⌘P 的标签页切换改为 **⌘⌥P（Cmd+Option+P）**，命令面板中的 **切换标签页 / Go to a tab** 也可打开；⌘⇧F 仍用于搜索文件内容。
- 在目标 SSH 终端按 **⌘⇧F**（也绑定了 Ctrl⇧F），或在命令面板选择 **搜索代码 / Search in files**。
- 自动使用打开面板时的机器和当前目录，可修改目录。输入后等待 350 ms，或按 Enter 立即搜索。
- 支持大小写、全词、Rust 正则、隐藏文件、忽略 ignore 规则开关。
- 包含/排除使用 ripgrep glob，以分号分隔，例如 `*.{cc,h}; src/**`。正向 glob 按 ripgrep 语义覆盖隐藏文件和 ignore 规则；`.git` 始终排除。
- 弹窗占应用窗口的 90%；结果按文件分组，显示文件名、目录、命中数及行号；支持折叠/展开，普通文本匹配高亮。目录、包含/排除等高级选项在“筛选”中。
- 点击匹配行（或 ↑↓ 选择后 Enter）关闭搜索弹窗，在同一 SSH 机器的 **Files** 面板中打开文件并定位代码行。Files 为只读预览，沿用当前 Herdr 的 1 MiB 读取上限。
- 停止按钮取消搜索；关闭窗口释放结果。搜索词和源码片段不写入模块持久化状态。

## 性能设计与范围

不建索引，不复制代码库到本机，不常驻 daemon。每次搜索通过 Herdr `exec(..., {on})` 启动 Python 标准库辅助程序和两个线程的 ripgrep，复用 Herdr 管理的 SSH 连接。无需写入远端脚本、安装 Python 包或暴露 TCP 端口。

辅助程序通过用户私有目录中的 Unix socket 提供最多 160 行一批的结果。UI 在搜索期间串行拉取，间隔至少 180 ms；结束后停止轮询，虚拟列表只构建可见行。取消请求直接 kill/wait ripgrep；UI 崩溃、重载、断线后 8 秒无拉取自动回收。Herdr exec 另设 40 秒兜底。

边界是明确的：最多 2,000 个**匹配行**或 2 MiB 序列化结果；扫描最多 25 秒；单文件最多 2 MiB；正则编译/DFA 各限制 1 MiB；不使用 mmap、不跟随目录软链接。超过 2,000 字节的行保留位置，但片段显示 ripgrep 的长行提示。预览只读取单个 ≤2 MiB 文件并显示命中前 2 行、后 5 行。达到结果上限或超时会显示提示，可以缩小目录/文件范围重搜。

这是文本搜索，不包含语义符号索引、替换、VS Code 扩展或 LSP。依赖目标机器上的 Unix、Python 3 和 ripgrep；Windows 远端暂不支持。

文件名搜索单独使用 `rg --files --null` 枚举当前目录，默认遵守 ignore 规则、跳过隐藏文件。按字符顺序模糊匹配，不支持错别字编辑距离；多个关键词必须都匹配路径。只保留评分最高的 200 项，不因早期匹配过多停止扫描，也不缓存完整文件列表。结果每批是替换快照，单批最多 512 KiB；同样有 25 秒超时、取消和 8 秒失联清理。只枚举路径，不读取内容，文件名搜索没有内容搜索的 2 MiB 文件筛选，但 Files 预览仍限 1 MiB。

## 安装与验证

```sh
npm test
python3 scripts/install.py
herdr-app do mod.open '{"name":"code-search"}'
```

安装器写入 `~/.config/herdr-app/mods/code-search` 和未占用的快捷键，并通过官方 clone 命令复制 Files 为 `code-search-files`、复制当前布局为 `<原布局>-code-search`，只在副本中接入搜索定位，然后切换到增强布局。官方文件不变；用布局切换可回到原版。Files 联动要求增强布局保留标准 `files`、`panel-body`、`panel` 节点。原 Files 源码由安装器从接收方已安装版本克隆为 `upstream.js`，因此不需要从开发机复制它。

安装器还会打包 `file-search`（快速打开文件），将共用 JS/worker 复制进该模块，运行时不跨模块读取源码。⌘P 若仍是官方 `mod.open:picker` 会迁移到文件搜索；其他自定义冲突绑定保留，并可通过命令面板打开文件搜索。

已有 keys 和模块升级前版本保存在 `~/.config/herdr-app/code-search-backups/<timestamp>/`；同名第三方模块或自定义 Files 面板会拒绝覆盖。支持 `HERDR_APP_HOME`。文件打开请求仅含机器、路径、行列（不含源码）；消费后清空。Files 保留当前目录上下文直到返回目录树，以避免切换键盘焦点时丢失目标文件。

测试覆盖 ignore/glob、中文和带换行/引号文件名、参数注入边界、旧版兼容的输出解析、结果上限、无结果/非法正则、实际取消子进程、失联自动退出、文件大小边界及上下文读取。`herdr-app check` 后还需在真实窗口验证虚拟列表和异步结果。

性能复现（只读搜索）：

```sh
python3 scripts/benchmark.py <Herdr机器名> <绝对目录> include
# 文件名模式：
python3 scripts/benchmark.py <Herdr机器名> <绝对目录> config files
```

2026-12-01 远端大仓实测：`include` 2,000 行，辅助程序首批 0.226 s，分批读取完成 2.936 s，284,482 字节传输，辅助进程 RSS 采样峰值 13,460 KiB。Herdr 真正 UI 完成约 3.5 s。一次无匹配的完整扫描耗时 2.88 s，辅助进程 12,436 KiB、ripgrep 11,788 KiB（RSS 采样值；短生命周期进程可能漏采）。这些是该机器该次缓存/负载下的数据，不是跨机器性能保证，也不是 Herdr 总内存。

参考：[Herdr Guide](https://herdr.dev/guide/)，以及安装版本生成的 `~/.config/herdr-app/AGENTS.md`、`herdr.d.ts`、`gpui-kit.d.ts`。
