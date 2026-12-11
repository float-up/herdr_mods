export function buildShortcutGroups(isMac = true) {
  const mod = isMac ? '⌘' : 'Ctrl';
  const shift = isMac ? '⇧' : 'Shift';
  const alt = isMac ? '⌥' : 'Alt';
  const key = (...parts) => parts;

  return [
    {
      title: '搜索与跳转',
      items: [
        {
          keys: key(mod, shift, 'F'),
          label: '全局代码搜索',
          desc: '本机与 SSH 远端全文检索，点击直接定位到 Files',
          action: { name: 'mod.open', args: { name: 'code-search' } },
        },
        {
          keys: key(mod, 'P'),
          label: '文件快速搜索',
          desc: '按文件名或路径模糊匹配，回车直达 Files',
          action: { name: 'mod.open', args: { name: 'file-search' } },
        },
        {
          keys: key(alt, mod, 'P'),
          label: '命令与工作区切换',
          desc: '打开 Smart Picker，快速切换 Space / Tab / 命令',
          action: { name: 'mod.open', args: { name: 'smart-picker' } },
        },
        {
          keys: key(mod, shift, 'E'),
          label: '打开/关闭 Files 面板',
          desc: '在当前标签右侧分屏打开或关闭文件树与编辑器（与顶栏 Files 按钮一致）',
          action: { name: 'mod.open', args: { name: 'files-panel' } },
        },
      ],
    },
    {
      title: '工作区与效率工具',
      items: [
        {
          keys: key(mod, shift, 'N'),
          label: '项目便签本',
          desc: `便签内 ${isMac ? '⌘N' : 'Ctrl+N'} 新建，${isMac ? '⌘W' : 'Ctrl+W'} / Esc 保存返回`,
          action: { name: 'mod.open', args: { name: 'sticky-notes' } },
        },
        {
          keys: key(mod, shift, 'G'),
          label: 'Git 改动对比',
          desc: '打开或关闭 Changes 双栏 Diff 视图（含暂存与分支 Diff）',
          action: { name: 'mod.open', args: { name: 'git-changes' } },
        },
        {
          keys: key(mod, shift, '\\'),
          label: '悬浮临时终端',
          desc: `在当前目录呼出轻量终端，${isMac ? '⌘W' : 'Ctrl+W'} 隐藏保留，点 ✕ 销毁`,
          action: { name: 'mod.open', args: { name: 'scratch-terminal' } },
        },
        {
          keys: key(mod, 'E'),
          label: '展开/收起文件目录树',
          desc: '在编辑器窗格内切换左侧文件目录树显示',
        },
        {
          keys: key(mod, 'W'),
          label: '安全关闭标签页',
          desc: '关闭当前标签页或临时终端，运行中 Agent 会先确认',
        },
      ],
    },
    {
      title: '编辑器窗格内操作',
      items: [
        {
          keys: key(mod, 'F'),
          label: '当前文件内查找',
          desc: `${isMac ? '⌘G' : 'F3'} 下一个匹配，${isMac ? '⇧F3' : 'Shift+F3'} 上一个，Esc 退出`,
        },
        {
          keys: key(mod, 'S'),
          label: '保存文件修改',
          desc: '支持本机与 SSH 远端原子保存、冲突检测与草稿恢复',
        },
        {
          keys: key(mod, 'L'),
          label: '复制当前文件路径',
          desc: '复制当前打开文件的完整路径到剪贴板',
        },
        {
          keys: key(mod, 'E'),
          label: '展开/收起文件目录树',
          desc: '在编辑器窗格内切换左侧文件目录树显示',
        },
        {
          keys: key(mod, 'W'),
          label: '关闭文件标签 / 窗格',
          desc: '多文件时关闭当前标签，最后一个时关闭编辑器并回终端',
        },
      ],
    },
    {
      title: '终端直开与命令（本机 & SSH 远端）',
      items: [
        {
          keys: [isMac ? '⌘ + Click' : 'Ctrl + Click'],
          label: '点击终端文件路径直开',
          desc: '点击报错栈或文件路径（支持 :行:列 与 SSH 远端）在分屏打开',
        },
        {
          keys: ['hopen'],
          label: '命令行在编辑器打开文件',
          desc: 'hopen <文件[:行]>，-b 开逐行 Blame，-k 保持终端焦点，-c 关闭',
          mono: true,
        },
        {
          keys: ['hget'],
          label: '拉取远端文件到本机',
          desc: 'hget <远端文件或目录>，支持分片下载与进度展示',
          mono: true,
        },
      ],
    },
  ];
}
