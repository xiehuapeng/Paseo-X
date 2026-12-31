# Paseo-X

**One workspace. Multiple AI agents. Anywhere.**

[简体中文](README.md) · [Releases](https://github.com/xiehuapeng/Paseo-X/releases) · [Setup guide](docs/portable.md#english)

Paseo-X extends [Paseo](https://github.com/getpaseo/paseo) with a shared view of your AI coding sessions. Find native conversations by project, hand work to another agent, or reconnect to the original host when you switch devices.

![Browse agents, projects, recent sessions and hosts, then check usage](docs/media/tour.gif)

[Agent view](docs/media/agent.png) · [Project view](docs/media/project.png) · [Usage panel](docs/media/quota.png)

The demo renders the sidebar components in an isolated web preview with sample data and substitute icons.

## One project, multiple agents

- **Find a conversation.** Forgot which agent reviewed your code? Browse by project or recent activity. The sidebar shows the sync status of native sessions.
- **Hand off a task.** Switch agents while keeping the original group. The next agent receives a summary that may omit details, so check important requirements after a handoff.
- **Follow subtasks.** Inspect nested sessions, timeline events and to-dos when Antigravity records them.
- **Check usage.** See remaining Codex and Antigravity allowances, sources and timestamps in one panel. Readings older than 30 minutes are marked stale.

## Example: switching devices

Start a code review on your workstation, then open the Hosts view on your laptop to follow the same session on the workstation. Each host keeps its own accounts, working directories and native session database. Hosts exchange usage snapshots only for matching accounts.

**New in x.8** — Paseo-X checks [Antigravity usage](docs/portable.md#quota-en) every 30 minutes if there was activity in the past 30 minutes, or every two hours when idle. Connected hosts sharing the same account can reuse the result. Install the [desktop usage patch](docs/portable.md#desktop-quota) to check on opening the Usage panel and enable official queries from the refresh arrows in the panel header and on the Antigravity card.

Browse [session files](docs/portable.md#preview-en) on paired clients. Enable [native sync](docs/portable.md#codex-sync-en) and tap **同步检查** to sync connected hosts on demand. Linked Codex and Antigravity sessions can follow native archive and restore actions. Keep projects and chats in a fixed order or drag them to rearrange them. Windows users can also try [Doubao Work](docs/portable.md#doubao-en).

## Install on Windows

**[Download 0.22.1-x.8 for Windows x64](https://github.com/xiehuapeng/Paseo-X/releases/download/v0.22.1-x.8/Paseo-X-0.22.1-x.8-windows-x64.zip)** · [SHA-256](https://github.com/xiehuapeng/Paseo-X/releases/download/v0.22.1-x.8/Paseo-X-0.22.1-x.8-windows-x64.sha256) · [Release notes](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.8)

On PCs already using the PaseoSetup launcher, install the [optional Windows launcher update](docs/portable.md#codex-launcher). Newly started Codex sessions release their lock after 60 idle seconds and resume under the same ID on the next message. Right-click or long-press a session to check who holds the lock and release it when idle.

Start with one PC and add hosts as needed. Install Python 3.12 and Node.js 24 or 26 with npm. Close Paseo, stop the target daemon and double-click `setup.cmd` in the extracted folder. It adds the overlay to Paseo 0.22.1 or downloads and verifies the pinned Windows x64 installer if the desktop is missing.

[Installation, hosts and rollback](docs/portable.md#english) · [Original paired release x.1](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.1)

The default overlay adds the sidebar, usage and session file plugins. File previews require a separate runtime on the host. Native history writes, the Antigravity integration and usage sharing each need separate setup. Optional background tasks keep syncing after the desktop closes. Tap the sidebar timestamp to check each host. For paired upgrades, read the migration notes first and upgrade both ends before testing shared usage.

To explore session grouping without signing in to an agent, run these tests in a separate checkout.

```powershell
git clone https://github.com/xiehuapeng/Paseo-X.git
cd Paseo-X
node --test paseo-agent-sidebar/tests/grouping.test.mjs
```

Tested with Node.js 26. Run `git submodule update --init core` to inspect the pinned upstream source. See the [legacy operations guide](docs/operations.zh-CN.md) for the original paired setup. Keep the checkout separate from your live installation.

## Explore the code

[Sidebar](paseo-agent-sidebar/client) · [Native history and handoff](sync) · [Usage plugin](agy-desktop-usage) · [Maintenance tools](tools)

When [reporting an issue](https://github.com/xiehuapeng/Paseo-X/issues), include the version, host type, steps to reproduce and expected behavior. Remove private conversations, account details and connection information first.
