# Herdr Web

连接当前 Herdr Core 的独立网页客户端。Node.js 服务运行在安装 Herdr 的机器上，复用已有本机/SSH 终端；桌面 App 与网页的焦点、弹窗和选中标签相互独立。

这是会话终端客户端首版，并非全部原生 mod 的网页移植。

## 启动

需要 Node.js **22.12+**、PATH 中可用的 `hc`、桌面 Chrome / Chromium 系列浏览器。终端协议已在 core **0.1.23** 上实测；较旧版本通过握手检测，其他 Chromium 浏览器需自行验证键位。

```sh
cd web
npm ci
npm run keygen
npm run build
npm start
```

打开 <http://localhost:4318>，输入 `web/.env` 中的 `HERDR_WEB_KEY`，再点击「进入全屏沉浸模式」。`keygen` 创建权限 0600 的 `.env`，不会输出或覆盖已有密钥；已有文件时直接使用，或自行编辑配置。`.env`、依赖和构建产物均不提交。

也可以从仓库根目录运行 `npm run web:build` / `npm run web:start` / `npm run web:test`。生产启动直接执行 Node.js 服务，前端必须先构建，不依赖 Vite 开发服务器。

普通窗口会显示错误说明，工作区不可用，尚未全屏时不连接 core。浏览器要求由用户点击进入全屏，所以入口页仍提供登录和进入按钮。全屏成功但 Keyboard Lock 失败也不进入工作区。退出全屏立即隐藏并禁用工作区、释放网页 viewer；终端和 Agent 继续运行。长按 Esc 可以退出浏览器键盘锁定。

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
| 断线 | 1–15 秒退避重连，重新读取快照并 attach 同一终端，不重启任务 |
| 退出 | 退出全屏、关闭网页或停止服务仅断开客户端 |

首版不提供新建/关闭/调整空间结构，不迁移 Files、文件编辑保存、代码搜索、Git Changes、便签、通知信箱、hopen/hget。原生 mod pane 显示明确的未迁移提示，不执行 GPUI 脚本。系统通知、图片粘贴、Kitty 图形/特殊键盘协议与桌面端的全部一致性尚未验证。xterm 自动回复当前与普通输入共用 DATA；未使用私有 xterm API 区分自动回复。

界面采用石墨灰底色与低饱和绿色选中态，提供线条图标、会话搜索入口、独立滚动的 Spaces/Agents 区域和紧凑终端边框。侧栏尺寸仅保存到浏览器 localStorage，不写入 Herdr 配置、不保存终端内容。Space 分组按机器限定的 ID 判断，不按名称或 cwd 猜测。

同时查看同一终端时，core 按最后活动 viewer 决定终端尺寸。网页获得焦点或输入时可能触发桌面端同一终端重排，这是共享 PTY 的行为。每个浏览器连接最多显示 8 个终端，每个终端保留 5,000 行浏览器滚动历史、初次请求 1,500 行 core 历史。

全屏锁定不意味着能接管操作系统保留键。未实现的 ⌘/Ctrl W、N、T、R、L、P、S 等浏览器冲突操作会在收到事件时被拦截并提示。操作系统截获的组合键无法保证送达网页。Chrome 扩展也可能影响快捷键。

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

浏览器测试启动独立 core session、独立 socket/XDG 目录与 Python 回显终端，覆盖真实 Chrome 全屏/键盘锁定、认证拒绝、输入输出、400 KB 连续输出流控、WebSocket 故障重连、退出全屏和锁定失败，以及侧栏横纵拖拽、尺寸恢复、分组折叠/跳转与窄屏布局。测试不会操作用户现有终端。测试截图写入 gitignored `artifacts/`。

`server/core.js` 实现 [herdr-core generation 1 framed 协议](https://github.com/herdrdev/herdr-core/blob/main/schema/README.md)，通过 `hc connect` 接入，无 shell 命令拼接。`server/bridge.js` 将受限的 viewer 操作转接 WebSocket；状态事件在内存合并，文档变更/重连时才重读布局，没有周期性轮询。网页端在本地绘制界面，不调用 `herdr-app do`，不更改 App 焦点，也不直接改写其配置文件。

构建通过仓库相对路径复用 `mods/session-agents/names.js`，其余原生业务逻辑可在后续迁移阶段逐项复用。`web/` 需要与仓库一起保留，不能单独复制源码目录后构建。
