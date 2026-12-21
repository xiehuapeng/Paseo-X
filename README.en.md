# Paseo-X

**Find the AI session you started on your desktop and pick it up from your laptop.**

[简体中文](README.md) · [Releases](https://github.com/xiehuapeng/Paseo-X/releases) · [Operations guide in Chinese](docs/operations.zh-CN.md)

Paseo-X extends [Paseo](https://github.com/getpaseo/paseo) for two Windows PCs. Browse both machines in one sidebar, find a conversation by project and return to the host that runs it. Each PC keeps its own accounts, working directories and native session database.

![Browse projects, hosts, agents and recent activity, then check usage](docs/media/tour.gif)

[Project view](docs/media/project.png) · [Usage panel](docs/media/quota.png)　The demo renders the sidebar components in an isolated web preview with sample data and substitute icons.

## Follow a project across machines

- **Find a session.** Choose 项目 (Projects) to see the host next to the project name. Switch to 最近 (Recent) to find the last conversation you worked on.
- **Hand off to another agent.** The original group stays in place. The next agent receives a summary that may omit details from earlier messages.
- **Follow Antigravity subtasks.** Inspect nested sessions, timeline events and to-dos when the native client records them.
- **Check remaining usage.** Open the gauge to see Antigravity and Codex readings with their source and timestamp. Hosts exchange snapshots for matching accounts. Readings older than 30 minutes are marked stale.

## Try the sidebar logic

[Release 0.22.1-x.1](https://github.com/xiehuapeng/Paseo-X/releases/tag/v0.22.1-x.1) targets Paseo 0.22.1. The upgrade kit expects an existing two-host setup with pairing, SSH connectivity and local agent sign-ins. You can run the grouping tests in a separate checkout without connecting an account.

```powershell
git clone https://github.com/xiehuapeng/Paseo-X.git
cd Paseo-X
node --test paseo-agent-sidebar/tests/grouping.test.mjs
```

Tested with Node.js 26. Run `git submodule update --init core` to inspect the pinned upstream source. Before upgrading an existing installation, review the [operations guide](docs/operations.zh-CN.md). Keep the checkout separate from your live installation.

## Explore the code

[Sidebar](paseo-agent-sidebar/client) · [Native history and handoff](sync) · [Usage plugin](agy-desktop-usage) · [Maintenance tools](tools)

When [reporting an issue](https://github.com/xiehuapeng/Paseo-X/issues), include the version, host type, steps to reproduce and expected behavior. Remove private conversations, account details and connection information first.
