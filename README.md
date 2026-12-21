# Paseo-X

**在笔记本上找到台式机的 AI 会话，接着做。**

[English](README.en.md) · [版本记录](https://github.com/xiehuapeng/Paseo-X/releases) · [部署与恢复](docs/operations.zh-CN.md)

Paseo-X 为 [Paseo](https://github.com/getpaseo/paseo) 增加了 Windows 双机工作流。把两台电脑接入同一个侧栏，按项目找到会话，查看它在哪台机器运行，再切回原主机继续工作。两台电脑各自保留账号、工作目录和原生会话库。

![按项目、主机、Agent 和最近活动浏览会话，再打开共享额度](docs/media/tour.gif)

[项目视图](docs/media/project.png) · [额度面板](docs/media/quota.png)　演示使用真实侧栏组件、示例数据和替代图标，在独立的 Web 环境中渲染。

## 从一个项目开始

- **找到会话**　打开「会话导航」，选择「项目」。同名项目会标明主机，切到「最近」可以按活动时间找回刚才的工作。
- **换一个 Agent 接手**　交接时传递此前对话的摘要，保留原分组。接手的 Agent 可能看不到所有历史细节。
- **跟进反重力子任务**　查看原生记录提供的嵌套会话、时间线和待办。原生端未记录的子任务无法补出。
- **核对剩余额度**　点击仪表盘，查看反重力和 Codex 的读数、来源和时间。双机按账号匹配后交换快照。超过 30 分钟的读数会标为过时。

## 试用前先读

当前版本 [0.22.1-x.1](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.1) 基于 Paseo 0.22.1。发布包用于升级已配置的双机环境，需要已有的主机绑定、SSH 连接和本机 Agent 登录。新用户可以先在独立目录运行侧栏分组测试，无需连接真实账号。

```powershell
git clone https://github.com/xiehuapeng/Paseo-X.git
cd Paseo-X
node --test paseo-agent-sidebar/tests/grouping.test.mjs
```

上面的测试已在 Node.js 26 验证。需要查看上游源码时运行 `git submodule update --init core`。升级已有环境前请阅读[维护手册](docs/operations.zh-CN.md)，不要把仓库直接覆盖到运行目录。

## 继续探索

[会话导航](paseo-agent-sidebar/client) · [原生历史与交接](sync) · [额度插件](agy-desktop-usage) · [维护工具](tools)

遇到问题时，欢迎在 [Issues](https://github.com/xiehuapeng/Paseo-X/issues) 写明版本、主机类型、复现步骤和预期结果。请先移除会话内容、账号和连接信息。
