# Paseo-X

Windows 双机增强版 0.22.1-x.1。继续用桌面上的 Paseo 或已配对的手机。每台电脑保有自己的会话、账号、项目、额度缓存和连接身份。

## 0.22.1-x.1

「反重力」沿用 agydesktop 身份、桌面数据目录和本机桥接。安装时从官方桌面包加载反重力插件源码，保留子任务观察、嵌套会话、时间线和待办映射。插件入口沿用 X 的共享额度卡。完全访问保留为手动选择。既有会话补充官方持久化元数据，回放仍按原生 ID 比对。只有原生端提供了相应记录才能显示子任务。已绑定的 ACP 主会话在搜索索引落后时，仅在已索引部分与原生轨迹完全一致、输入的两份记录均相符时读取后续消息。新工作区允许不指定项目。

## 保留的 x.3 增强

反重力已绑定会话增量回放时，按完整输入摘要区分连续提问与单条消息分块。仅在原有历史与原生记录前缀一致时追加，保留原线程和历史校验。重载失败时侧栏显示「同步失败，待重试」。检查命令列出反重力各状态的会话数。

## x.1 共享额度

以下为 x.1 的刷新规则。当前版本请按 [x.8 反重力额度刷新](portable.md#quota) 配置自动查询和桌面按钮。

在「会话导航」顶部点击仪表盘图标。共享面板保留两位小数和来源时间，打开会话导航或额度面板时，如反重力四项额度中任意一项缺失或到期，先核对双机快照，再自动查询。两机在线且账号匹配时，一分钟内只发起一次自动查询。可点「查官方」手动刷新。后台定时交换已有读数，查询失败时保留有效项。反重力的原生用量卡只读合并后的本机快照，仍按官方客户端格式显示整数。Codex 原生卡保留主机自身的刷新机制，进入共享面板读取 Paseo 当前账号的用量。两端定时合并已有数据，不用定时器请求外部额度接口。

笔记本经原有 SSH 连接向台式机交换两端读数，约每 30 秒一轮。主机身份核验后，按本机反重力最近登录名摘要和 Codex 账号 ID 摘要分别匹配，传递过滤后的用量与观测时间。登录名来自客户端最近登录记录，无法确认 CLI 是否另外切换过登录。无匹配不交换。到重置时间即移除，30 分钟标过时，无重置时间最多保留一天。换号后重新查询。

## 日常维护

在当前 Windows 用户的 PowerShell 中执行以下命令。两台机器相同。

```powershell
$kit = Join-Path $env:LOCALAPPDATA 'PaseoSetup\Paseo-X\kit'
Set-Location $kit
.\paseo-x.cmd check
.\paseo-x.cmd open
.\paseo-x.cmd updates
.\paseo-x.cmd test
```

| 命令 | 作用 |
|---|---|
| check | 核查服务版本、插件状态、代码散列、时间线字段和同步周期。输出最近一次上游检查结果 |
| open | 打开本机已有 Paseo.lnk。远程主机可由登录任务独立保持在线 |
| updates | 读取官方最新发布版本，写入用户本机的 PaseoSetup/Paseo-X/update.json，绝不下载更新 |
| test | 隔离验证同步、Codex 回放和交接。存在开发依赖时也做类型与侧栏测试 |
| backup | 在本机 PaseoX-Recovery 下创建独立快照。可用 verify --snapshot 时间戳 校验 |
| install | 在独立暂存目录执行 stage 后，从空闲的 0.21.4-x.3 升级 |
| rollback | 恢复 0.21.4-x.3 程序、侧栏和同步组件，需保留旧目录和 pre-0.22.1-x.1。不会倒回或覆盖对话数据库 |

计划任务 Paseo-X-UpdateCheck 每周一 11 点在登录用户下检查 GitHub，错过后有机会补跑。任务结果可在任务计划程序中查看。桌面端选择 Stable 和 Notify。新安装的系统需先建立本机配置与原生 Agent 登录，再恢复其本地部署。此版以现有两台主机为目标。入口和扩展目录一致，桌面托管后台与独立 CLI 两种方式均受支持。保留独立后台时，勿再启动第二个占用同一主目录、端口和身份的后台。

## 代码和数据

- core 是官方 [getpaseo/paseo](https://github.com/getpaseo/paseo) 的 Git 子模块，固定 v0.22.1 提交 81466668f3492d29ab4586eb1f91632fa9b889f5。遵守上游 LICENSE、NOTICE 和各第三方许可。本仓库不分发官方二进制文件。
- paseo-agent-sidebar 与 agy-desktop-usage 分别提供会话导航和反重力额度。sampler 是本机采集程序。示例主机名、项目与 SSH 路由在部署时由 tools/host_profile.py 用本机原侧栏还原。
- sync 包含原生会话检测、交接、项目归类及回放。acp 是原生 Agent 桥接，codex 包含 Windows 启动适配与离线测试。muse 仅在原有 Muse 主机启用，adapter 对应上游提交 824aa5fb0da9bc250c8f1a6d1bfd9775b2000f06 加本地补丁，保留原 MIT 许可。
- 双机既有同步任务、ACP 启动命令、模型目录和采样配置保持原位。安装器先比对已部署文件，差异需审阅后发布。升级时不能把仓库根目录覆盖到运行目录。不要加入真实配置、模型列表、SSH 路由、日志、配对码、主机身份、原生数据库、收件箱和恢复目录。

## 发布流程

1. 使用 Git 子模块拉取指定官方提交。用 git -C core fetch origin tag v版本号 获取候选，单独开适配分支，比较 core 的协议、插件、CLI、数据库和客户端。保留前一版标签。
2. 适配后同步更新 tools/manage.py 的版本、侧栏 SDK、插件 requirements 和测试。sync/codex-history.cjs 使用官方内部时间线接口，遇到未验版本会拒绝写入。只有在候选版本隔离环境通过两项回放测试后才能放行。
3. 在构建机 paseo-agent-sidebar 内执行 npm ci --ignore-scripts。运行入口 test。使用配置好的 Muse 虚拟环境，在 muse/adapter 中把 PYTHONPATH 指向 src 后运行 python -m pytest tests/test_paseo.py tests/test_paseo_cloud.py。禁止向真实用户线程发送测试消息。
4. 提交前审核 git diff --cached 和 git ls-files，排除真实设备绑定和凭据。使用 git archive --format=zip --output=../kit.zip HEAD 生成部署包。按 SHA-256 核对，解到用户本机的 PaseoSetup/Paseo-X/stage-0221。按需执行 tools/register-update.ps1，已有任务不重复注册。
5. 两机原 kit 分别执行 backup。校验官方 Windows x64 安装包与 SHA256SUMS 后将桌面程序解到 %LOCALAPPDATA%/Programs/Paseo-Desktop-0.22.1。独立后台主机同时在 Programs/Paseo-CLI-0221 安装 @getpaseo/cli@0.22.1。
6. 将新版侧栏 package.json 与 package-lock.json 复制到 PaseoSetup/Paseo-X/releases/0.22.1-x.1/paseo-agent-sidebar，在该目录执行 npm ci --ignore-scripts。先在台式机 stage-0221 运行 paseo-x.cmd stage，空闲时用登录用户执行 paseo-x.cmd install。检查版本、服务身份、插件、会话和远程读数后再升级笔记本。桌面托管主机保持单一 Paseo 窗口，使用独立于 Paseo 的进程执行 when-idle，等全部 Agent 空闲后再正常关闭和重开客户端。升级时保留旧程序、旧 kit、插件与本机快照，禁止直接在仓库根目录运行安装操作。

## 恢复

优先回滚最近的代码改动。需恢复数据时，先在原主机运行 python -B tools/recover.py 时间戳，在受限备份目录下生成经哈希与数据库完整性检查的独立副本。保留最新快照，先停写入程序再核对同机同版本的 inventory.json 路径，按需恢复。运行依赖和二进制从原快照取回。pre-deploy 如存在，表示备份后、切换前的代码增量。禁止使用另一台主机的恢复数据，也不要将新数据库配给未经测试的旧程序。
