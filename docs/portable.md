# Paseo-X Windows 部署指南

[English](#english)

<a id="quota"></a>
## x.8 反重力额度刷新

在每台主机上安装 [x.8 正式版](#stable)，确保反重力已登录、已启用提供方，且会话导航和额度插件正在运行。使用同一反重力账号的主机可[双向开启共享](#share)，优先复用彼此的官方读数。每 30 秒交换一次已有快照，向官方查询的时机如下。

| 触发条件 | 查询规则 |
| --- | --- |
| 最近 30 分钟有反重力会话更新 | 每 30 分钟查询一次 |
| 最近 30 分钟没有反重力会话更新 | 每 2 小时查询一次 |
| 打开额度面板 | 没有官方读数或距上次查询已满 15 分钟时查询 |
| 手动刷新 | 复用 60 秒内的有效结果，超过后重新查询 |
| 额度重置 | 重置后补查一次 |

读数满 30 分钟会标为「已过时」。空闲时仍按两小时间隔查询。查询失败时保留有效读数和原时间，延长重试间隔。复用读数时，刷新不会改变时间。上述周期适用于反重力，Codex 继续使用自身的额度查询机制。

<a id="desktop-quota"></a>
### Windows 桌面「使用情况」的两个刷新按钮

侧栏「共享额度」可直接使用上述规则。要让桌面端打开「使用情况」时按需查询，并让面板右上角和反重力卡片上的刷新箭头都能请求官方读数，在查看额度的每台 Windows 电脑另装以下补丁。`setup.cmd install` 只安装插件。

退出 0.22.1 客户端，在解压目录运行下列命令。如需同时安装多个补丁，请依次安装[文件粘贴](#desktop-paste)、[历史刷新](#desktop-history)、额度刷新。各补丁使用独立备份，按实际安装位置调整 `$resources`。

```powershell
$resources = "$env:LOCALAPPDATA\Programs\Paseo\resources"
$backup = "$env:LOCALAPPDATA\PaseoSetup\Paseo-X\quota-0221-backup"
node tools/desktop-quota.cjs install $resources $backup
node tools/desktop-quota.cjs check $resources $backup
```

看到 `patched` 后重新打开客户端。回滚或升级桌面版前，先退出客户端，用上面相同的路径运行 `node tools/desktop-quota.cjs restore $resources $backup`，再按需恢复历史和粘贴补丁。

<a id="preview"></a>
## 会话文件

按下文「单机与升级」安装 x.8 正式版。每台存放文件的主机还要在解压目录执行以下命令。请保持与安装插件时相同的 Python 环境。

```powershell
.\setup.cmd preview-runtime install
.\setup.cmd preview-runtime check
```

首次下载约 400 MB，组件位于当前用户的 `%LOCALAPPDATA%\PaseoSetup\Paseo-X\preview-runtime`。启动后用 `paseo plugin ls` 确认 `paseo-x-preview` 正在运行。手机使用支持插件的 Paseo 客户端配对主机，无需安装转换组件。主机需要在线。

点对话底部或面板菜单中的「会话文件」。图片可缩放、切换和全屏查看。视频可拖动进度、调速和全屏播放。PPT、Word、Excel 和 PDF 可翻页、打开缩略图并放大。Office 首次打开需等待转换，显示静态打印页面，字体和分页可能与原件不同。编辑或播放动画请下载原件。手机或大文件下载请按提示在定位后的文件菜单中操作。

列表收录回复中可识别的本地链接、路径和已完成的写入或编辑记录，限当前工作区内仍存在的文件。仅通过命令生成且回复里没有路径的文件，可以从工作区文件树打开。Office 转换使用副本，禁用宏和文档更新。插件启动和运行期间每 6 小时清理主机 `~/.paseo/paseo-x/preview-cache` 中超过 24 小时的转换结果。回退插件保留独立预览组件。

## 侧栏排序

「按 Agent」「项目」「主机」默认固定首次显示的顺序。新项目和新会话排在同组末尾。点击侧栏顶部的上下箭头，选「固定顺序」，拖动右侧六点手柄，再点「完成」。项目连同会话一起移动，会话只能在同组内调整。键盘聚焦手柄后也可用上下键移动。

各视图分别保存顺序。「最近」默认按活动时间排列，也可以固定。切回「按活动时间」会暂时停用自定义顺序，重新选「固定顺序」可恢复。设置保存在当前客户端，手机与电脑各自独立。

<a id="codex-sync"></a>
## 原生会话同步

在每台原主机上同时升级侧栏和同步任务。已使用独立 `Paseo-SessionSync` 任务的主机，按下方「后台与同步恢复」执行 `upgrade-sync`。新装主机启用 `background sync-on` 即可。

首次导入时，普通开发需求中提到“测试”或 `test` 不会单独触发过滤。独立的测试标签、连通性探针和临时测试会话仍会跳过。更新同步脚本后，后台会重新检查原同步起点以来尚未绑定的候选会话，保留已有绑定和归档状态。

点击侧栏「同步检查」，各在线主机会并行唤醒自己的后台同步任务。每台主机完成后，侧栏自动更新会话列表、归档和绿勾。显示「同步中」时无需再点。遇到「手动同步不可用」，请检查该主机的侧栏和后台任务是否都已升级，任务是否正在运行。

已结束且索引完整的 Codex 会话，核对最终答复并确认无写入占用后，手动同步可跳过通常的 65 秒等待。正在生成回复、有排队消息或仍被占用的会话会延后处理。超过 90 秒未收到确认时，侧栏提示超时，后台任务继续运行。

<a id="desktop-history"></a>
### 已打开的 Codex 会话自动刷新

每台保存会话的主机都要更新本仓库的侧栏插件和同步脚本。更新后，已核对会话的最近活动排序和时间使用原生提问及最终答复的时间。运行中的会话沿用实时状态。同步器不覆盖官方后台管理的会话文件。

在看会话的 Windows 0.22.1 桌面端安装下列补丁。退出客户端，在含本次修复的目录运行命令。按实际安装位置调整 `$resources`。已有文件粘贴补丁的主机可直接叠加。

```powershell
$resources = "$env:LOCALAPPDATA\Programs\Paseo\resources"
$backup = "$env:LOCALAPPDATA\PaseoSetup\Paseo-X\history-0221-backup"
node tools/desktop-history.cjs install $resources $backup
node tools/desktop-history.cjs check $resources $backup
```

看到 `patched` 后重新打开客户端。插件在后台完成核对时通知已打开的标签按需补读。手动点击「同步检查」还会复核已打开且核对成功的 Codex 会话。未打开的会话不会因此启动。原生手机端和未安装补丁的客户端仍使用自身的刷新机制。

保留本机备份。回滚或升级桌面客户端前，若已安装[额度补丁](#desktop-quota)，先将其还原。然后用历史补丁的备份路径执行 `node tools/desktop-history.cjs restore $resources $backup`。若另有文件粘贴补丁，最后再按其说明恢复。还原会检验原始脚本、Brotli 和 gzip 文件。

「模型连接失败」表示该次模型请求中断，可展开原文，在原会话重试。「历史同步失败」表示记录读取或写入遇到问题。同步检查不会向模型重发问题。

已绑定的会话在 Codex 归档后，同步器先补齐能确认的末尾缺失内容，逐条核对提问和已完成轮次的最终答复。核对成功后，侧栏将会话移入归档。在 Codex 中恢复后，侧栏会在后续同步中重新显示它。Paseo 手动设置的隐藏、归档和回收站状态优先。

反重力桌面版已绑定的会话跟随原生归档和恢复，手动隐藏、归档和回收站优先。索引暂时缺失时保留已确认的归档。搜索索引落后时，只有原始记录里的两份提问一致、已索引部分也逐条匹配，才会用完整提问核对历史。反重力的绿勾表示提问序列和最近一条最终答复一致。末条答复无法核实或内容冲突时保留现有记录，显示待核对。

绿勾表示最近一次核对一致。同一条回复分段保存时，同步器会按顺序拼接相邻片段后再比对全文。核对结果超过 5 分钟、主机离线或缺少记录时，绿勾消失。历史中间存在缺口或答复冲突时保留原记录，等待复核。侧栏约每 90 秒更新一次。

<a id="doubao"></a>
## 豆包工作（Windows x64 试用）

在执行任务的电脑上[安装并登录豆包 CLI](https://www.doubao.com/work/docs/zh-cn/articles/247733152152-install-cli-agent.md)。已验证版本为 2.41.1。在解压目录运行 `doubao auth status --verify` 和 `node tools/test-doubao.cjs`，确认登录有效且刷新模型不会新建对话。

在 Paseo 配置的 `agents.providers` 下添加一个 `doubao` 条目。请将示例路径换成本机 Node 和已安装的桥接文件绝对路径，保留其他提供方。用 `paseo plugin ls` 找到 `paseo-agent-sidebar`，其同级目录下的 `acp/bridge.cjs` 可调用同版本的同步程序来补全任务提问。升级后请更新此路径。已有同名插件时只启用一个入口。

```json
{
  "doubao": {
    "extends": "acp",
    "label": "豆包工作",
    "enabled": true,
    "command": ["C:/Program Files/nodejs/node.exe", "C:/Paseo-X/acp/bridge.cjs", "doubao"],
    "options": { "supportsMcpServers": false }
  }
}
```

用 `paseo daemon reload` 加载配置，通过 `paseo provider models doubao` 检查模型。在新建会话时选择对应主机和「豆包工作」。豆包 ACP 仅接受标准输入输出形式的 MCP，此配置关闭了 Paseo 对豆包的 MCP 注入，保留豆包默认工具审批。

需要同步现有历史时，先确认同步任务和桥接均为当前版本。使用旧版独立任务的电脑按下方说明升级同步程序。第一次启用会把当前账号可导出的未归档对话写入本机 Paseo，建议同一账号先只启用一台电脑。选择该任务的状态目录运行一次：

```powershell
$state = Join-Path $env:USERPROFILE '.paseo/paseo-x/native-sync'
# 使用独立 Paseo-SessionSync 的旧版安装改用下面一行
# $state = Join-Path $env:LOCALAPPDATA 'PaseoSetup/sync'
python sync/doubao_reader.py --enable $state
```

后台与「同步检查」共用一个读取器。先用当前账号的双向索引核对 ACP 会话和云端编号。没有 ACP 绑定的旧记录通过 CLI 的 `--resume` 沿用原编号，工作目录为用户目录下的 `DoubaoWork/Paseo`，只能发送文字。需交互授予工具权限的操作请在豆包工作中完成。Paseo 新建的会话继续使用 ACP。

豆包 CLI 的会话清单不含项目归属。同步器只读豆包工作桌面端当前账号的本机缓存，用项目列表和会话列表中的项目编号、会话编号交叉核对。确认后在侧栏按原项目名分组。没有项目或无法确认归属的新导入会话放在「历史会话」。缓存缺失时保留已有分组。原生项目新建、改名或移动会话后，等豆包工作刷新本机列表，再点「同步检查」或等待后台同步。空项目不显示，分组不会创建目录、移动文件或回写豆包。

同步按顺序核对主会话提问和回复。前文一致且原末答是新回复的逐字前缀时，沿用原消息编号补齐末答，再追加新轮次。提问和回复都为空的记录不算文字轮次。内置「服务通知」按当前账号的会话类型、状态和名称识别，单列为通知，不导入聊天。名称相同的普通会话照常检查。

定时任务有时只导出回复。同步器仅在同一账号、同一会话的任务指令与本机执行记录逐字相符，且前后提问、最终答复能唯一定位时，才把导入生成的提问占位符换成原文。不会按任务名称或执行频率推填。已有消息编号、真实提问和回复均保留。侧栏按会话显示「仅提问」「仅回复」的轮数，汇总仍将这类会话列为「原文不全」。真正的导出失败和无文本分别统计。

绿勾仅覆盖主会话文字，附件、工具记录、归档和子任务不在核验范围。切换账号会停止该账号的同步。移走状态目录中的 `doubao.json` 可暂停读取，已导入的内容仍保留。

<a id="stable"></a>
## x.8 正式版

下载 [0.22.1-x.8 正式版](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.8) 中的 `Paseo-X-0.22.1-x.8-windows-x64.zip` 和同名 `.sha256` 文件。安装时保留本机的会话数据库。

## 单机与升级

1. 准备 Windows x64、Python 3.12、Node.js 24 或 26 和 npm。初次安装需要联网。在 PowerShell 中用 `python --version` 和 `npm.cmd --version` 检查环境。
2. 对照发布包旁的 SHA-256 文件核验 ZIP，解压到本机。结束当前任务后退出桌面程序、停止所选后台和同步工作进程。安装器不会代为终止会话。
3. 双击 `setup.cmd`。没有桌面版时会下载官方 0.22.1 x64 安装程序、核对固定 SHA-256 并运行。如果官方程序自动启动，请先退出，再运行 `.\setup.cmd install`。已有桌面版也可以直接运行该命令跳过自动下载。其他版本应先核对兼容性。
4. 在每台主机运行 `.\setup.cmd check`，核对 `Installed 0.22.1-x.8`。启动 Paseo 后用官方 `paseo plugin ls` 确认 `paseo-agent-sidebar`、`agy-desktop-usage` 和 `paseo-x-preview` 处于 running 状态。首次使用需要在本机登录相应 Agent。

已安装 x.1 的主机保留原有 Agent 命令、桥接、同步计划和反重力提供方。安装时根据本机名称和 server ID 匹配旧路由，迁移项目关联及共享偏好。无法判断归属时停止。不要用另一台机器的配置。原 0.21.4-x.3 部署请先使用[旧版升级包](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.1)及[原手册](operations.zh-CN.md)。新旧共享协议不同，混合版本期间使用本机读数。

## 后台与同步恢复

在默认 Windows 用户配置中按需开启。每台主机分别设置，登录后运行。休眠、关机和注销期间不能提供服务。

| 命令 | 作用 |
| --- | --- |
| `setup.cmd background enable` | 登录及每 3 分钟检查官方后台，已停止时启动。退出桌面后仍可使用，沿用本机监听、配对和中继配置 |
| `setup.cmd background sync-on` | 新安装使用，每分钟同步原生会话。首次开启从当前时间起导入，写入历史和归类 |
| `setup.cmd background status` | 查看任务。后台检查任务在两轮之间显示 Ready 属正常现象 |
| `setup.cmd background sync-off` | 停止并移除新建的原生同步任务 |
| `setup.cmd background disable` | 移除后台自动检查，保留当前服务和会话 |

已有独立后台任务的主机继续使用原入口。维护、升级或卸载前先停用已开启的任务，再运行 `paseo daemon stop`。升级后按需重新启用。手机需要已配对且客户端兼容会话导航。

原有 `Paseo-SessionSync` 主机沿用原任务。确认最近一轮已结束，在下轮执行前停止该任务，运行 `.\setup.cmd upgrade-sync` 后重新启动任务。只升级已知的原版脚本，保留原目录、筛选起点、重试和绑定。已有修改时请核对差异。回退脚本时先停止任务，再从同机 `%LOCALAPPDATA%\PaseoSetup\sync\backups\before-*` 对应版本恢复本次更新过的脚本。从 x.7 升级时，涉及 `sync.py`、`codex-history.cjs`、`codex_reader.py` 和 `agy_reader.py`。扩展回滚与任务回滚分开执行。

侧栏显示上次成功检查时间，点开可查看各主机及等待写入、待重试、待核对的会话数。原客户端持有写锁时等它正常释放。后台每分钟检查一次健康状态，持续异常三次后通过 Paseo 请求通知，恢复后重新计数。监控模式下超过 5 分钟无报告视为超时。通知依赖后台在线、客户端设置与推送通道。

同步器每轮写入前刷新文件并原子替换，主状态损坏时用同机 `state.last-good.json` 恢复。若主副本都损坏，保留现场，等待从同机备份恢复后重试。新安装的状态在 `~/.paseo/paseo-x/native-sync`。请勿删除状态或从另一台主机复制。

<a id="codex"></a>
## Codex 会话占用

已有独立同步任务的主机应先按上文升级同步脚本。对已绑定的 Codex 会话只补入可核对的新历史，写入前后重新检查会话和队列。运行中或未确认释放的会话会延后同步，避免在同步时重启会话。

在会话导航中右键、长按会话或点击「…」，查看当前主机、会话和占用来源。只有空闲且由新版 PaseoX 启动器持有的会话才可点「释放占用」。后台任务、待审批请求或排队消息会阻止释放。原生 Codex 持有时，请在原客户端结束操作后刷新。

自动释放仅适用于 Windows 上已经通过 `%LOCALAPPDATA%\PaseoSetup\codex\launch.cjs` 运行的 stdio Codex 会话。普通安装保留现有提供方配置。需要启用时，在会话所属主机的 x.8 解压目录执行以下命令。

```powershell
python -B tools/update_codex.py check
python -B tools/update_codex.py install
python -B tools/update_codex.py check
```

首次检查应显示 `Original launcher installed`，更新后显示 `x.6 launcher installed`。脚本核对现有启动命令及原版文件，备份 `launch.cjs` 后在同目录安装 `idle.cjs` 并更新启动器。若检测到官方默认命令或本机自定义脚本，请保留现有设置。

启动器更新独立于扩展安装，无需重启 daemon。旧启动器进程继续运行，侧栏会提示其无法主动释放。下次启动的新进程在会话空闲 60 秒后自动释放占用，再次发送消息时沿用原会话 ID。若原生 Codex 已接手，请等它释放。

回退时等使用新版启动器的进程正常退出，再用同一份安装包执行 `python -B tools/update_codex.py rollback`。脚本从 `%LOCALAPPDATA%\PaseoSetup\codex\backups\before-x6` 恢复原文件并移除新增的 `idle.cjs`。扩展回滚需单独执行。

## 增加设备

每台设备先独立安装。官方主机注册决定会话导航中的可见设备。已配对的设备无需重复注册。下面的 studio 是用户已验证的 SSH 别名。命令中的 REGISTRATION_ID 和 SERVER_ID 是不同标识，均从 `paseo host ls --json` 查看。

```powershell
paseo host add ssh://studio --label Studio
paseo host ls --json
paseo host update REGISTRATION_ID --label Workstation
```

<a id="share"></a>
普通浏览不需要新增路由。需要远程管理时，执行 `.\setup.cmd discover` 导入在线、已知 server ID、且地址为简单 SSH 别名的注册项。列表不全时手工添加。显式路由只用于受信任的个人设备，端点 ID 不匹配时不执行远程操作。重命名或删除时同步维护官方注册和本地路由。

```powershell
.\setup.cmd label Office
.\setup.cmd list
.\setup.cmd add SERVER_ID Studio studio
.\setup.cmd rename SERVER_ID Workstation
.\setup.cmd share SERVER_ID on
```

每一对要交换额度的设备都需在双方添加对端并开启共享。每 30 秒尝试拉取直连设备本地快照，不转发第三方数据。涉及账号摘要、主机标识、读数与时间，仅在可信的 Paseo 和 SSH 环境开启。反重力按上次登录名、Codex 按账号 ID 分别匹配。网络分区时各端可能分别刷新。断线保留未过期快照，重连后按时间合并。

```powershell
.\setup.cmd share SERVER_ID off
.\setup.cmd remove SERVER_ID
paseo host rm REGISTRATION_ID
```

## 可选能力

- 使用反重力桌面版并已登录时，停止 Paseo 后运行 `.\setup.cmd install --antigravity`。从本机固定版本桌面包构建观察器。已有自定义 agydesktop 配置时保留原配置，使用普通 install。
- `.\setup.cmd sync` 预览本地历史同步。`.\setup.cmd sync --apply` 会写入历史和归类，首次默认从当前时间起处理新增会话。`.\setup.cmd sync --apply --watch` 在前台每分钟执行，Ctrl+C 退出。原有同步工作进程继续使用原入口，避免重复写入。Codex 原生项目归类需要能找到 codex.exe。各 Agent 的原生客户端、登录和提供方需自行配置。
- 对独立测试环境，把 `--home 目录` 放在子命令前面。不要在测试目录对真实账号运行写入同步。安装状态、路由和备份位于所选 Paseo 主目录的 paseo-x 下，不要提交这些文件。

## 回滚与卸载

停止对应的客户端、后台和同步进程。运行 `.\setup.cmd rollback` 撤回最近一次扩展安装，或 `.\setup.cmd uninstall` 恢复首次安装前的插件注册。两者保留本地文件、快照、会话数据库、主机注册及官方程序。插件路径发生外部变化时先核对配置。旧双机恢复后使用原同步计划。

## English

<a id="quota-en"></a>
### Antigravity usage in x.8

Install x.8 on each host. Sign in to Antigravity, enable its provider and check that the sidebar and usage plugins are running. With sharing enabled on both ends, connected hosts on the same account exchange snapshots every 30 seconds and reuse the latest official reading.

| Trigger | When Paseo-X checks with Antigravity |
| --- | --- |
| An Antigravity conversation changed in the past 30 minutes | Every 30 minutes |
| No such change | Every two hours |
| Open the usage panel | If the last official reading is missing or at least 15 minutes old |
| Click refresh | Reuse a valid result from the last 60 seconds, otherwise query again |
| A quota window resets | Once after the reset |

A reading shows as stale after 30 minutes, even during the two-hour idle interval. Failed queries preserve valid readings and their timestamps, with longer delays between retries. Reusing a reading keeps the original time. Codex follows its own refresh schedule.

The sidebar’s shared usage panel supports these rules directly. To apply them on opening the desktop Usage panel and when clicking either the panel’s refresh arrow or the Antigravity card’s arrow, install the [desktop usage patch](#desktop-quota) on each viewing PC. Close the 0.22.1 client and run the linked PowerShell commands from the extracted kit. Adjust `$resources` for your installation. If using multiple patches, apply [file paste](#desktop-paste), [history](#desktop-history) and usage in that order, with separate backups. Verify `patched` and restart the client. Before upgrades or removal, close the client and run `node tools/desktop-quota.cjs restore $resources $backup` with the original usage backup path, then restore the other patches in reverse order.

<a id="preview-en"></a>
### Session files

Install the x.8 Windows release as described below. On each Windows host that stores files, run `.\setup.cmd preview-runtime install` and `.\setup.cmd preview-runtime check` using the Python interpreter used to install the plugin. The first download is about 400 MB. Verify that `paseo-x-preview` is running with `paseo plugin ls`. A paired phone needs a plugin-capable client and the original host online.

Open **会话文件** below the chat or from the panel menu to browse images, play videos and read PDF or Office pages. Office rendering takes a moment on first open. Print layout and fonts may differ. Download the original to edit or play slide animations. On phones and for large files, follow the prompt to the file menu. The list includes recognized paths in replies and completed writes or edits within the workspace. Use the file tree for unlisted outputs. The host clears converted files older than a day at startup and every six hours. Plugin rollback keeps the separate runtime.

### Sidebar order

The Agent, Project and Host views keep their initial order and append new entries to each group. Recent starts in activity order. Use the up/down arrow button, select fixed order, drag a six-dot handle within its group and choose Done. A focused handle also responds to the arrow keys. Each view remembers its custom order on the current device, even after you switch to activity order.

<a id="codex-sync-en"></a>
### Native sync

Update both the sidebar and sync worker on each original host. Use `upgrade-sync` as described below for an existing standalone worker, or enable `background sync-on` on a fresh install.

The updated worker rechecks unbound candidates from the original start date. Ordinary requests mentioning tests are eligible for import. Standalone test labels, connectivity probes and temporary test sessions remain excluded.

Tap **同步检查** to wake the sync workers on connected hosts in parallel. The sidebar updates each host’s sessions, archive and checks as its worker finishes. If manual sync is unavailable, verify that the host runs the updated sidebar and background worker. The sidebar stops waiting after 90 seconds while the worker continues.

For [open-tab refresh on Windows](#desktop-history), update the sidebar and worker on each source host. Close the 0.22.1 desktop client and run the commands above on the viewing PC. Use a separate history backup. If you installed the usage patch, restore it first, then restore history before removing the paste patch or upgrading the app. The desktop subscribes to verified history positions per host. Only open Codex chats catch up. A manual check also rechecks open chats at the current position. Mobile clients keep their existing refresh behavior. The sidebar uses verified native prompt and answer times for recent activity. Connection errors can be expanded to show the original message. Sync never resends a failed model request.

For a completed, fully indexed Codex turn with a final answer and no writer lock, a manual run can skip the usual 65-second delay. Active, queued or occupied sessions wait for a later pass.

When you archive a linked session in Codex, the worker appends verified missing history at the end and checks the prompts and completed turns’ final answers before moving the session to the sidebar archive. Restore it in Codex to bring it back after sync. Manual hide, archive and trash choices in Paseo take precedence. Conflicting answers and gaps in earlier turns need review. The sidebar refreshes every 90 seconds and clears the green check when a host disconnects, a check is missing or its result is five minutes old.

Linked Antigravity Desktop chats follow native archive and restore actions. Manual sidebar choices take precedence. A missing index preserves the last confirmed archive. If search indexing lags, the worker uses the full trajectory only when both copies of each prompt agree and the indexed prefix matches. A green check verifies the prompts and latest final reply. An unverifiable or conflicting reply stays intact and is flagged for review.

<a id="doubao-en"></a>
### Doubao Work preview on Windows x64

[Install and sign in to the Doubao CLI](https://www.doubao.com/work/docs/zh-cn/articles/247733152152-install-cli-agent.md) on the executing host. Version 2.41.1 was tested. Run `doubao auth status --verify` and `node tools/test-doubao.cjs` from the extracted archive. Add the [provider entry above](#doubao) under `agents.providers` using absolute paths. Use `paseo plugin ls` to locate the installed `paseo-agent-sidebar` directory. Select `acp/bridge.cjs` in its parent directory so the matching sync reader can restore task prompts. Update this path after upgrades. Then run `paseo daemon reload` and `paseo provider models doubao`. This configuration disables Paseo MCP injection for Doubao because its ACP transport accepts only stdio servers.

To import the signed-in account's unarchived chats on one host, run `python sync/doubao_reader.py --enable STATE_DIRECTORY` with that host's active sync directory. Background and manual sync verify exported questions and replies. Both check the desktop app's local project and conversation lists for matching account, project and conversation IDs. Refresh the lists in Doubao Work after reorganizing projects. Grouping only changes sidebar labels. Empty projects are omitted. If the cache is unavailable, existing labels remain and new imports go to the history group.

Sync separates the built-in service notification feed from chats using desktop metadata. It skips rows without text on either side and counts one-sided turns separately from conflicts and export failures. A scheduled prompt can replace an imported placeholder only when the same account's job, execution record, neighbouring questions and final answer identify the turn unambiguously. Sync can extend a final reply when all earlier turns match and the original answer is an exact prefix. CLI-only conversations resume by cloud ID with text prompts from `~/DoubaoWork/Paseo`. Interactive approvals require the native app. Attachments, tools, archive changes and subtasks are outside this check. Remove the opt-in file `doubao.json` to pause future imports.

### Stable x.8

Download `Paseo-X-0.22.1-x.8-windows-x64.zip` and its `.sha256` file from the [0.22.1-x.8 release](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.8). Use Windows x64, Python 3.12 and Node.js 24 or 26 with npm. Verify the archive checksum, extract it and close the selected desktop, daemon and sync workers.

In the default Windows profile, `setup.cmd background enable` checks the daemon at login and every three minutes. On fresh installations, `setup.cmd background sync-on` enables native history writes and placement every minute. The user must stay signed in and the PC awake. Check tasks with `setup.cmd background status`. Before maintenance, run `setup.cmd background sync-off` and `setup.cmd background disable` for the tasks you enabled, then stop the daemon. Re-enable after upgrades.

Keep existing standalone services. On legacy hosts, stop Paseo-SessionSync between cycles, run `.\setup.cmd upgrade-sync` and restart the same task. To revert the worker while stopped, restore the files changed by the upgrade from the corresponding local `backups/before-*` directories. For upgrades from x.7 these are `sync.py`, `codex-history.cjs`, `codex_reader.py` and `agy_reader.py`. The worker recovers from a valid local state copy and waits if both copies are damaged. Tap the sidebar time to see pending sessions. Persistent service failures request one notification after three failed checks. Delivery depends on the daemon and client notification settings.

- Double-click `setup.cmd` to bootstrap the pinned official desktop if missing. The installer verifies its SHA-256 before running. Close the app if it starts automatically, then run `setup.cmd install`. With an existing 0.22.1 installation, use `setup.cmd install` directly. Confirm that `setup.cmd check` reports `Installed 0.22.1-x.8` on each host and verify running plugins with `paseo plugin ls` after restart.
- The x.1 migration reads local routes and project links without replacing existing provider commands or scheduled sync. Upgrade both ends for the new usage protocol. Upgrade 0.21.4 through the original x.1 kit first.
- Register hosts with `paseo host add ssh://studio --label Studio`. Use `paseo host ls --json` to distinguish registration IDs from server IDs. The sidebar follows the official host list. Run `setup.cmd discover` to import online SSH aliases for management, or `setup.cmd add SERVER_ID Studio studio`. Use `rename` and `remove` for routes and `paseo host update` and `paseo host rm` for registrations.
- Enable `setup.cmd share SERVER_ID on` on both trusted peers. The 30-second pull exchanges account digests and matching local readings. No third-party forwarding. Disconnected groups can refresh separately. Use `off` to revoke.
- With Antigravity Desktop installed, use `setup.cmd install --antigravity` for the optional provider. Keep existing custom providers. Configure native agents separately. Preview history with `setup.cmd sync`. Adding `--apply` writes to native project assignments and Paseo history. Add `--watch` to run every minute in the foreground. Keep the original worker on migrated hosts.
- With the daemon stopped, use `setup.cmd rollback` for the last overlay or `setup.cmd uninstall` for the original registrations. Installed files, private settings, backups, the desktop and conversation database remain in place. Pass `--home PATH` before a subcommand to select an isolated home.

### Codex launcher

Right-click or long-press a Codex session in the sidebar, or use its ellipsis menu. Check the host, title and owner. **释放占用** releases just that session when the updated PaseoX launcher holds it and it is idle. Running tasks, pending approvals and queued messages prevent release. If native Codex owns the lock, finish the operation there and refresh.

This update applies only to Windows hosts already running stdio Codex through `%LOCALAPPDATA%\PaseoSetup\codex\launch.cjs`. Run these commands from the extracted kit on the host that owns the session.

```powershell
python -B tools/update_codex.py check
python -B tools/update_codex.py install
python -B tools/update_codex.py check
```

The check changes from `Original launcher installed` to `x.6 launcher installed`. The updater checks the existing provider command, saves the original launcher, installs `idle.cjs` beside it and replaces `launch.cjs`. Providers and the daemon stay unchanged. Keep default or customized providers as configured.

Upgrade an existing standalone sync worker first. For linked Codex sessions, the worker appends verified history only after the runtime closes or the launcher releases the session. It rechecks the session and queue before committing.

Existing launcher processes continue to run. The sidebar indicates when they cannot release a lock on request. New launcher processes release idle sessions after 60 seconds and resume the same session ID on the next message once the lock is free.

To revert, wait for updated launcher processes to exit normally. Run `python -B tools/update_codex.py rollback` from the same kit. It restores the original launcher from `%LOCALAPPDATA%\PaseoSetup\codex\backups\before-x6` and removes the added helper. Overlay rollback is separate.

<a id="desktop-paste"></a>
### Optional desktop file paste

For the pinned Windows 0.22.1 desktop, close the client and run these commands in PowerShell from the extracted kit. Set `$resources` to the actual installation if it differs.

```powershell
$resources = "$env:LOCALAPPDATA\Programs\Paseo\resources"
$backup = "$env:LOCALAPPDATA\PaseoSetup\Paseo-X\renderer-backup"
node tools/desktop-paste.cjs install $resources $backup
node tools/desktop-paste.cjs check $resources $backup
```

Apply this patch before history and usage if installing them together. To remove it or upgrade the desktop, restore usage and history first if present, then use `restore` with this patch’s original paths. The script checks all three renderer assets and refuses unfamiliar builds. Restart the client. Copy files in Explorer and press Ctrl+V in a connected chat. Documents upload to the selected host in order, with a file counter and a 50 MiB limit per file. Images and text keep their existing handlers. Check the attachment list before sending.
