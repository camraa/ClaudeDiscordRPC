# Claude Discord RPC

Discord Rich Presence for **Claude Code** on Windows, with a macOS-style interface.
Your Discord profile shows what Claude is doing: coding, thinking, waiting for you, which project, which file, which model, and how long the session has run.

![icon](build/icon.png)

## Features

- **Live presence**: working / thinking / waiting / idle, project name, edited file, model, elapsed time, and a "View on GitHub" button when the project has a GitHub remote.
- **Lives in the system tray**: closing the window only hides it, so the presence keeps running. Quit from the tray menu.
- **Starts with Windows** (on by default, starts minimized to the tray).
- **Privacy**: hide the project name, list private projects, pause for 30 min / 2 h / indefinitely.
- **Every line editable** with variables, custom images and buttons, French or English defaults.
- **Zero runtime dependencies**: Discord IPC client written from scratch. No telemetry.

## Install

Download `ClaudeDiscordRPC-Setup-x.y.z.exe` and run it. On first launch the app:

1. adds its hooks to `~/.claude/settings.json` (a backup is saved as `settings.json.claude-discord-rpc.bak`; other hooks are left untouched),
2. registers itself to start with Windows,
3. connects to the Discord desktop app (the web version has no RPC bridge).

Discord must allow activity sharing: *User Settings → Activity Privacy → Share your detected activities*.

## Customize the card

Everything Discord shows is editable in the **Carte Discord** tab, with a live preview:

- **Lines 1 and 2** for each status (working, thinking, idle, waiting, compacting), written as templates with variables:
  `{project}` `{action}` `{file}` `{tool}` `{model}` `{branch}` `{repo}` `{status}` `{edits}` `{editCount}` `{tools}` `{toolCount}` `{prompts}` `{sessions}`.
  Split a line into parts with ` · `: a part whose variable is empty disappears.
- **Hover text** of the large and small images.
- **Images**: any `https://` image URL or an Art Asset key of your Discord app. Defaults are the icons in [`assets/`](assets).
- **Activity type**: Playing, Listening, Watching or Competing, and what the member list shows.
- **Buttons**: the project's GitHub button (with its own label) plus up to two custom buttons.
- **Keep on Discord**: pin one status so Discord always shows it, whatever Claude is doing. "Suivre Claude en direct" goes back to live status. "Tester 20 s" shows a status briefly without pinning it.

The bold title of the card is the name of your Discord application: rename it in the Developer Portal (General Information → Name).

## How it works

Claude Code runs `"Claude Discord RPC.exe" --hook` for each lifecycle event (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop, PreCompact, SessionEnd…). The hook writes a small JSON state file to `%TEMP%\claude-discord-rpc\sessions` and exits (~150 ms; tool hooks run async so Claude never waits). The tray app reads those files every few seconds and sends the most recent session to Discord over the local IPC pipe.

Config: `%APPDATA%\claude-discord-rpc\config.json` · Log: `%APPDATA%\claude-discord-rpc\app.log`

## Build

```powershell
npm install
npm start          # run in dev
npm run dist       # build the NSIS installer into dist/
```

NSIS fails on very long folder paths; build from a short path such as `C:\src\ClaudeDiscordRPC`.

## Uninstall

Open the app → **Claude Code** tab → **Retirer** (removes the hooks), then uninstall from Windows Settings.

## License

MIT
