# Paseo-X Windows 部署指南

[English](#english)

<a id="preview"></a>
## x.7 开发版的会话文件

使用 `feature/preview-x7` 分支构建的 Windows 包，按下方步骤安装。每台存放文件的主机还要在解压目录执行以下命令。请保持与安装插件时相同的 Python 环境。

```powershell
.\setup.cmd preview-runtime install
.\setup.cmd preview-runtime check
```

首次下载约 400 MB，组件位于当前用户的 `%LOCALAPPDATA%\PaseoSetup\Paseo-X\preview-runtime`。启动后用 `paseo plugin ls` 确认 `paseo-x-preview` 正在运行。手机使用支持插件的 Paseo 客户端配对主机，无需安装转换组件。主机需要在线。

点对话底部或面板菜单中的「会话文件」。图片可缩放、切换和全屏查看。视频可拖动进度、调速和全屏播放。PPT、Word、Excel 和 PDF 可翻页、打开缩略图并放大。Office 首次打开需等待转换，显示静态打印页面，字体和分页可能与原件不同。编辑或播放动画请下载原件。手机或大文件下载请按提示在定位后的文件菜单中操作。

列表收录回复中可识别的本地链接、路径和已完成的写入或编辑记录，限当前工作区内仍存在的文件。仅通过命令生成且回复里没有路径的文件，可以从工作区文件树打开。Office 转换使用副本，禁用宏和文档更新。插件启动和运行期间每 6 小时清理主机 `~/.paseo/paseo-x/preview-cache` 中超过 24 小时的转换结果。回退插件保留独立预览组件。

<a id="codex-sync"></a>
## x.7 开发版的 Codex 会话同步

在每台原主机上同时升级侧栏和同步任务。已使用独立 `Paseo-SessionSync` 任务的主机，按下方「后台与同步恢复」执行 `upgrade-sync`。新装主机启用 `background sync-on` 即可。

点击侧栏「同步检查」，各在线主机会并行唤醒自己的后台同步任务。每台主机完成后，侧栏自动更新会话列表、归档和绿勾。显示「同步中」时无需再点。遇到「手动同步不可用」，请检查该主机的侧栏和后台任务是否都已升级，任务是否正在运行。

已结束且索引完整的 Codex 会话，核对最终答复并确认无写入占用后，手动同步可跳过通常的 65 秒等待。正在生成回复、有排队消息或仍被占用的会话会延后处理。超过 90 秒未收到确认时，侧栏提示超时，后台任务继续运行。

已绑定的会话在 Codex 归档后，同步器先补齐能确认的末尾缺失内容，逐条核对提问和已完成轮次的最终答复。核对成功后，侧栏将会话移入归档。在 Codex 中恢复后，侧栏会在后续同步中重新显示它。Paseo 手动设置的隐藏、归档和回收站状态优先。

绿勾表示最近一次核对一致。核对结果超过 5 分钟、主机离线或缺少记录时，绿勾消失。历史中间存在缺口或答复冲突时保留原记录，等待复核。侧栏约每 90 秒更新一次。

## x.6 正式版

下载 [0.22.1-x.6 正式版](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.6) 中的 `Paseo-X-0.22.1-x.6-windows-x64.zip` 和同名 `.sha256` 文件。安装时保留本机的会话数据库。

## 单机与升级

1. 准备 Windows x64、Python 3.12、Node.js 24 或 26 和 npm。初次安装需要联网。在 PowerShell 中用 `python --version` 和 `npm.cmd --version` 检查环境。
2. 对照发布包旁的 SHA-256 文件核验 ZIP，解压到本机。结束当前任务后退出桌面程序、停止所选后台和同步工作进程。安装器不会代为终止会话。
3. 双击 `setup.cmd`。没有桌面版时会下载官方 0.22.1 x64 安装程序、核对固定 SHA-256 并运行。如果官方程序自动启动，请先退出，再运行 `.\setup.cmd install`。已有桌面版也可以直接运行该命令跳过自动下载。其他版本应先核对兼容性。
4. 运行 `.\setup.cmd check` 检查注册，启动 Paseo 后用官方 `paseo plugin ls` 确认 `paseo-agent-sidebar` 和 `agy-desktop-usage` 处于 running 状态。首次使用需要在本机登录相应 Agent。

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

原有 `Paseo-SessionSync` 主机沿用原任务。确认最近一轮已结束，在下轮执行前停止该任务，运行 `.\setup.cmd upgrade-sync` 后重新启动任务。只升级已知的原版脚本，保留原目录、筛选起点、重试和绑定。已有修改时请核对差异。回退脚本时先停止任务，再从同机 `%LOCALAPPDATA%\PaseoSetup\sync\backups\before-*` 对应版本恢复本次更新过的 `sync.py`、`codex-history.cjs` 和 `codex_reader.py`（x.7）。扩展回滚与任务回滚分开执行。

侧栏显示上次成功检查时间，点开可查看各主机及等待写入、待重试、待核对的会话数。原客户端持有写锁时等它正常释放。后台每分钟检查一次健康状态，持续异常三次后通过 Paseo 请求通知，恢复后重新计数。监控模式下超过 5 分钟无报告视为超时。通知依赖后台在线、客户端设置与推送通道。

同步器每轮写入前刷新文件并原子替换，主状态损坏时用同机 `state.last-good.json` 恢复。若主副本都损坏，保留现场，等待从同机备份恢复后重试。新安装的状态在 `~/.paseo/paseo-x/native-sync`。请勿删除状态或从另一台主机复制。

<a id="codex"></a>
## Codex 会话占用

已有独立同步任务的主机应先按上文升级同步脚本。x.6 对已绑定的 Codex 会话只补入可核对的新历史，写入前后重新检查会话和队列。运行中或未确认释放的会话会延后同步，避免在同步时重启会话。

在 x.6 会话导航中右键、长按会话或点击「…」，查看当前主机、会话和占用来源。只有空闲且由新版 PaseoX 启动器持有的会话才可点「释放占用」。后台任务、待审批请求或排队消息会阻止释放。原生 Codex 持有时，请在原客户端结束操作后刷新。

自动释放仅适用于 Windows 上已经通过 `%LOCALAPPDATA%\PaseoSetup\codex\launch.cjs` 运行的 stdio Codex 会话。普通安装保留现有提供方配置。需要启用时，在会话所属主机的 x.6 解压目录执行以下命令。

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

<a id="preview-en"></a>
### Session files in the x.7 development build

Use the Windows build from `feature/preview-x7` when following the installation steps below. On each Windows host that stores files, run `.\setup.cmd preview-runtime install` and `.\setup.cmd preview-runtime check` using the Python interpreter used to install the plugin. The first download is about 400 MB. Verify that `paseo-x-preview` is running with `paseo plugin ls`. A paired phone needs a plugin-capable client and the original host online.

Open **会话文件** below the chat or from the panel menu to browse images, play videos and read PDF or Office pages. Office rendering takes a moment on first open. Print layout and fonts may differ. Download the original to edit or play slide animations. On phones and for large files, follow the prompt to the file menu. The list includes recognized paths in replies and completed writes or edits within the workspace. Use the file tree for unlisted outputs. The host clears converted files older than a day at startup and every six hours. Plugin rollback keeps the separate runtime.

<a id="codex-sync-en"></a>
### Codex sync in the x.7 development build

Update both the sidebar and sync worker on each original host. Use `upgrade-sync` as described below for an existing standalone worker, or enable `background sync-on` on a fresh install.

Tap **同步检查** to wake the sync workers on connected hosts in parallel. The sidebar updates each host’s sessions, archive and checks as its worker finishes. If manual sync is unavailable, verify that the host runs the updated sidebar and background worker. The sidebar stops waiting after 90 seconds while the worker continues.

For a completed, fully indexed Codex turn with a final answer and no writer lock, a manual run can skip the usual 65-second delay. Active, queued or occupied sessions wait for a later pass.

When you archive a linked session in Codex, the worker appends verified missing history at the end and checks the prompts and completed turns’ final answers before moving the session to the sidebar archive. Restore it in Codex to bring it back after sync. Manual hide, archive and trash choices in Paseo take precedence. Conflicting answers and gaps in earlier turns need review. The sidebar refreshes every 90 seconds and clears the green check when a host disconnects, a check is missing or its result is five minutes old.

### Stable x.6

Download `Paseo-X-0.22.1-x.6-windows-x64.zip` and its `.sha256` file from the [0.22.1-x.6 release](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.6). Use Windows x64, Python 3.12 and Node.js 24 or 26 with npm. Verify the archive checksum, extract it and close the selected desktop, daemon and sync workers.

In the default Windows profile, `setup.cmd background enable` checks the daemon at login and every three minutes. On fresh installations, `setup.cmd background sync-on` enables native history writes and placement every minute. The user must stay signed in and the PC awake. Check tasks with `setup.cmd background status`. Before maintenance, run `setup.cmd background sync-off` and `setup.cmd background disable` for the tasks you enabled, then stop the daemon. Re-enable after upgrades.

Keep existing standalone services. On legacy hosts, stop Paseo-SessionSync between cycles, run `.\setup.cmd upgrade-sync` and restart the same task. To revert the worker while stopped, restore the files changed by the upgrade from the corresponding local `backups/before-*` directories. These include `sync.py`, `codex-history.cjs` and, in x.7, `codex_reader.py`. The worker recovers from a valid local state copy and waits if both copies are damaged. Tap the sidebar time to see pending sessions. Persistent service failures request one notification after three failed checks. Delivery depends on the daemon and client notification settings.

- Double-click `setup.cmd` to bootstrap the pinned official desktop if missing. The installer verifies its SHA-256 before running. Close the app if it starts automatically, then run `setup.cmd install`. With an existing 0.22.1 installation, use `setup.cmd install` directly. Check registration with `setup.cmd check` and verify running plugins with `paseo plugin ls` after restart.
- The x.1 migration reads local routes and project links without replacing existing provider commands or scheduled sync. Upgrade both ends for the new usage protocol. Upgrade 0.21.4 through the original x.1 kit first.
- Register hosts with `paseo host add ssh://studio --label Studio`. Use `paseo host ls --json` to distinguish registration IDs from server IDs. The sidebar follows the official host list. Run `setup.cmd discover` to import online SSH aliases for management, or `setup.cmd add SERVER_ID Studio studio`. Use `rename` and `remove` for routes and `paseo host update` and `paseo host rm` for registrations.
- Enable `setup.cmd share SERVER_ID on` on both trusted peers. The 30-second pull exchanges account digests and matching local readings. No third-party forwarding. Disconnected groups can refresh separately. Use `off` to revoke.
- With Antigravity Desktop installed, use `setup.cmd install --antigravity` for the optional provider. Keep existing custom providers. Configure native agents separately. Preview history with `setup.cmd sync`. Adding `--apply` writes to native project assignments and Paseo history. Add `--watch` to run every minute in the foreground. Keep the original worker on migrated hosts.
- With the daemon stopped, use `setup.cmd rollback` for the last overlay or `setup.cmd uninstall` for the original registrations. Installed files, private settings, backups, the desktop and conversation database remain in place. Pass `--home PATH` before a subcommand to select an isolated home.

### Codex launcher

Right-click or long-press a Codex session in the x.6 sidebar, or use its ellipsis menu. Check the host, title and owner. **释放占用** releases just that session when the updated PaseoX launcher holds it and it is idle. Running tasks, pending approvals and queued messages prevent release. If native Codex owns the lock, finish the operation there and refresh.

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

### Optional desktop file paste

For the pinned Windows 0.22.1 desktop, close the client and run these commands in PowerShell from the extracted kit. Set `$resources` to the actual installation if it differs.

```powershell
$resources = "$env:LOCALAPPDATA\Programs\Paseo\resources"
$backup = "$env:LOCALAPPDATA\PaseoSetup\Paseo-X\renderer-backup"
node tools/desktop-paste.cjs install $resources $backup
node tools/desktop-paste.cjs check $resources $backup
```

Keep the backup and use the same paths with `restore` before upgrading the desktop or removing this patch. The script checks all three renderer assets and refuses unfamiliar builds. Restart the client. Copy files in Explorer and press Ctrl+V in a connected chat. Documents upload to the selected host in order, with a file counter and a 50 MiB limit per file. Images and text keep their existing handlers. Check the attachment list before sending.
