# Paseo-X

**一个工作空间，多个 AI Agent。随时接着做。**

[English](README.en.md) · [版本记录](https://github.com/xiehuapeng/Paseo-X/releases) · [部署与恢复](docs/portable.md)

Paseo-X 基于 [Paseo](https://github.com/getpaseo/paseo)，把不同 AI Agent 的会话放进同一个工作空间。你可以按项目找回原生对话，把任务交给另一个 Agent，或在切换设备后回到原主机继续工作。

![按 Agent、项目、最近活动和主机浏览会话，查看剩余额度](docs/media/tour.gif)

[Agent 视图](docs/media/agent.png) · [项目视图](docs/media/project.png) · [额度面板](docs/media/quota.png)

演示在独立 Web 环境中渲染真实侧栏组件，使用示例数据和替代图标。

## 一个项目，多个 Agent

- **找回对话**　忘了上次用哪个 Agent 审查代码？按项目或最近活动查找会话。侧栏会显示原生历史的同步状态。
- **交接任务**　切换 Agent 时保留原分组，并传递对话摘要。摘要可能省略细节，关键要求请在交接后核对。
- **跟进子任务**　查看 Antigravity（反重力）原生记录中的嵌套会话、时间线和待办。可见内容取决于原生端记录。
- **查看额度**　在同一面板核对 Codex 和反重力的剩余额度、来源与时间。超过 30 分钟的读数会标为过时。

## 跨设备使用示例

假设你在工作站上启动了一次代码审查，之后换到笔记本。打开「主机」视图，选中工作站上的原会话，就能继续跟进。每台主机保留自己的账号、工作目录和原生会话库。只有账号匹配时，两端才交换额度快照。

**x.8 新功能**　[反重力额度](docs/portable.md#quota)在最近 30 分钟有活动时每 30 分钟查询一次，空闲时改为每 2 小时一次。启用共享的同账号主机可复用查询结果。要在桌面「使用情况」面板打开时按需查询，或通过顶部和反重力卡片的刷新箭头查询官方额度，请另装[桌面额度补丁](docs/portable.md#desktop-quota)。

从[会话文件](docs/portable.md#preview)远程查看原主机上的图片、视频、PDF 和 Office 文档。启用[原生同步](docs/portable.md#codex-sync)后，点击「同步检查」即可同步在线主机。已绑定的 Codex 和反重力会话可跟随原生归档和恢复。项目和会话可固定顺序并拖动调整。Windows 主机还可选配[豆包工作](docs/portable.md#doubao)。

## Windows 安装

**[下载 0.22.1-x.8 正式版 · Windows x64](https://github.com/xiehuapeng/Paseo-X/releases/download/v0.22.1-x.8/Paseo-X-0.22.1-x.8-windows-x64.zip)** · [SHA-256](https://github.com/xiehuapeng/Paseo-X/releases/download/v0.22.1-x.8/Paseo-X-0.22.1-x.8-windows-x64.sha256) · [更新说明](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.8)

本版支持按会话释放 Codex 占用。已使用 PaseoSetup 启动器的主机启用 [Windows 启动器更新](docs/portable.md#codex) 后，新启动的受管会话空闲 60 秒自动释放，下次发消息时沿用原会话 ID。也可右键或长按侧栏会话查看占用来源，按需释放。

可以从单机起步，之后按需添加主机。先安装 Python 3.12 和 Node.js 24 或 26（含 npm），退出 Paseo 并停止目标后台，在解压目录双击 `setup.cmd`。已有官方 Paseo 0.22.1 时只安装扩展。未安装时，入口会在 Windows x64 下载并核验固定版本的官方安装程序。

[安装、添加主机与回滚](docs/portable.md) · [原双机稳定版 x.1](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.1)

默认安装会话导航、额度和会话文件插件。文件预览需另装主机端组件。原生历史写入、反重力适配和跨主机共享需分别启用。开启后台任务后，退出桌面程序仍可继续同步，点击侧栏时间即可查看各主机状态。升级既有双机时请先看迁移说明，两端都升级后再验证共享。

只想试试会话分组逻辑？在独立目录运行以下测试，无需登录 Agent。

```powershell
git clone https://github.com/xiehuapeng/Paseo-X.git
cd Paseo-X
node --test paseo-agent-sidebar/tests/grouping.test.mjs
```

上面的测试已在 Node.js 26 验证。需要查看上游源码时运行 `git submodule update --init core`。旧版双机升级另见[维护手册](docs/operations.zh-CN.md)，不要把仓库直接覆盖到运行目录。

## 继续探索

[会话导航](paseo-agent-sidebar/client) · [原生历史与交接](sync) · [额度插件](agy-desktop-usage) · [维护工具](tools)

遇到问题时，欢迎在 [Issues](https://github.com/xiehuapeng/Paseo-X/issues) 写明版本、主机类型、复现步骤和预期结果。请先移除会话内容、账号和连接信息。
