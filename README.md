# Claude Discord RPC

Discord Rich Presence for **Claude Code** on Windows and macOS, with a macOS-style interface.
Your Discord profile shows what Claude is doing: coding, thinking, waiting for you, which project, which file, which model, how long the session has run, and how much you coded today.

![icon](build/icon.png)

## Features

- **Live presence**: working / thinking / waiting / idle / compacting, project name, edited file, model, elapsed time, and a "View on GitHub" button when the project has a GitHub remote.
- **Chatting with Claude**: shows "Chatting with Claude" when the Claude desktop app or claude.ai is in the foreground (Windows; window titles never leave your computer).
- **Coding stats**: time coded today, this week and in total, day streak, per-project time, a 14-day chart. Computed locally from Claude Code's history, usable in the card (`{todayTime}`, `{streak}`, `{projectToday}`…).
- **Rotating texts**: give a status several texts and Discord cycles through them (every 20 s by default).
- **Per-project cards**: a display name, hidden projects, and their own texts, images and buttons.
- **Profiles**: save card setups (e.g. "Stream", "Work") and switch from the app or the tray icon.
- **Pause hotkey**: `Ctrl+Alt+P` by default, works with the window closed.
- **Automatic updates** from GitHub releases.
- **Lives in the system tray / menu bar**: closing the window only hides it. Quit from the tray menu.
- **Starts with your computer** (on by default, starts hidden).
- **Privacy**: hide the project name, list private projects, pause for 30 min / 2 h / indefinitely. No telemetry.

## Install

**Windows**: download `ClaudeDiscordRPC-Setup-x.y.z.exe` from the [releases](https://github.com/camraa/ClaudeDiscordRPC/releases) and run it.
Windows SmartScreen may warn because the installer is not code-signed: *More info → Run anyway*.

**macOS**: download `ClaudeDiscordRPC-x.y.z.dmg`, drag the app to Applications, then right click → *Open* the first time (the app is not notarized). Automatic updates need a signed build, so on macOS download new versions from the releases page.

On first launch the app:

1. adds its hooks to `~/.claude/settings.json` (a backup is saved as `settings.json.claude-discord-rpc.bak`; other hooks are left untouched),
2. registers itself to start with your computer,
3. connects to the Discord desktop app (the web version has no RPC bridge).

Discord must allow activity sharing: *User Settings → Activity Privacy → Share your detected activities*.

## Customize the card

Everything Discord shows is editable in the **Carte Discord** tab, with a live preview:

- **Card for**: edit the shared card, or pick a project to give it its own settings (empty fields fall back to the shared card).
- **Lines 1 and 2** for each status (working, thinking, idle, waiting, compacting, chatting), written as templates with variables:
  `{project}` `{action}` `{file}` `{tool}` `{model}` `{branch}` `{repo}` `{status}` `{edits}` `{editCount}` `{tools}` `{toolCount}` `{prompts}` `{sessions}`
  `{todayTime}` `{weekTime}` `{totalTime}` `{projectToday}` `{projectTotal}` `{streak}` `{todayEdits}` `{chatApp}`.
  Split a line into parts with ` · `: a part whose variable is empty disappears.
- **Extra texts** that alternate with the first one, and how often they change.
- **Hover text** of the large and small images.
- **Images**: any `https://` image URL or an Art Asset key of your Discord app. Defaults are the icons in [`assets/`](assets).
- **Activity type**: Playing, Listening, Watching or Competing, and what the member list shows.
- **Buttons**: the project's GitHub button (with its own label) plus up to two custom buttons.
- **Keep on Discord**: pin one status so Discord always shows it. "Tester 20 s" shows a status briefly without pinning it.
- **Profiles**: save the current card under a name and load it later.

The bold title of the card is the name of your Discord application: rename it in the Developer Portal (General Information → Name).

## How it works

Claude Code runs `"Claude Discord RPC" --hook` for each lifecycle event (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop, PreCompact, SessionEnd…). The hook writes a small JSON state file to the temp folder (`claude-discord-rpc/sessions`) and exits (tool hooks run async so Claude never waits). The app also reads Claude Code's transcripts in `~/.claude/projects` to find sessions opened before it started and to compute the stats. It sends the most recent session to Discord over the local IPC socket.

Config and log: `%APPDATA%\claude-discord-rpc\` on Windows, `~/Library/Application Support/claude-discord-rpc/` on macOS.

## Build

```powershell
npm install
npm start            # run in dev
npm run dist         # Windows installer into dist/
npm run dist:mac     # macOS dmg + zip (on a Mac)
```

NSIS fails on very long folder paths; build from a short path such as `C:\src\ClaudeDiscordRPC`.
Pushing a `v*` tag builds the macOS version on GitHub Actions and attaches it to the release.

### Code signing

The builds are not signed, which is why Windows SmartScreen and macOS Gatekeeper warn on first install. Signing needs a paid certificate (Windows) or an Apple Developer account (macOS, 99 $/year). For open-source projects, [SignPath Foundation](https://signpath.org) offers free Windows signing.

## Uninstall

Open the app → **Claude Code** tab → **Retirer** (removes the hooks), then uninstall from Windows Settings, or move the app to the Trash on macOS.

## License

MIT
