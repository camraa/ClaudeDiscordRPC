'use strict';
// Detects when you are chatting with Claude outside Claude Code: the Claude desktop app or
// claude.ai in a browser, when that window is in the foreground. Windows only.
// One long-lived PowerShell process reports the foreground window every 3 seconds; window
// titles are only matched here and are never sent to Discord.
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

const BROWSERS = /^(chrome|msedge|firefox|brave|opera|vivaldi|arc|zen|librewolf|waterfox|thorium)$/i;
const CLAUDE_TAB = /(^|\s[-–—|]\s)Claude(\s[-–—|]\s|$)/;
const KEEP_MS = 2 * 60e3; // still "chatting" for 2 minutes after leaving the window

const PS = String.raw`
param([int]$ParentPid)
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class FG {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
}
"@
while ($true) {
  if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { exit }
  $h = [FG]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 512
  [void][FG]::GetWindowText($h, $sb, 512)
  $p = 0; [void][FG]::GetWindowThreadProcessId($h, [ref]$p)
  $n = (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName
  [Console]::Out.WriteLine((@{ p = "$n"; t = $sb.ToString() } | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  Start-Sleep -Seconds 3
}
`;

class ChatWatcher {
  constructor(log) { this.log = log; this.proc = null; this.last = null; this.since = 0; this.app = null; }
  start() {
    if (this.proc || process.platform !== 'win32') return;
    const script = path.join(os.tmpdir(), 'claude-discord-rpc', 'foreground.ps1');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, '﻿' + PS);
    this.proc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, String(process.pid)],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    this.proc.stdout.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        try { this.onForeground(JSON.parse(line)); } catch {}
      }
    });
    this.proc.stderr.on('data', d => this.log && this.log('chat watcher:', d.toString().trim().slice(0, 200)));
    this.proc.on('exit', () => { this.proc = null; });
  }
  stop() { if (this.proc) { try { this.proc.kill(); } catch {} this.proc = null; } this.last = null; }
  onForeground({ p, t }) {
    let app = null;
    if (/^claude$/i.test(p) && t) app = 'desktop';            // Claude desktop app window
    else if (BROWSERS.test(p) && CLAUDE_TAB.test(t || '')) app = 'web'; // claude.ai tab in front
    if (app) {
      if (!this.last || Date.now() - this.last > KEEP_MS) this.since = Date.now();
      this.last = Date.now(); this.app = app;
    }
  }
  // { app: 'desktop' | 'web', since } while chatting, else null.
  state() {
    if (!this.last || Date.now() - this.last > KEEP_MS) return null;
    return { app: this.app, since: this.since };
  }
}

module.exports = { ChatWatcher };
