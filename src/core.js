'use strict';
// Core logic: Claude Code hooks, session state, presence text, Discord IPC.
// No Electron imports here, so the hook path stays fast.
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const { EventEmitter } = require('events');

const DEFAULT_CLIENT_ID = '1577634618507530250';
const MARKER = '_claudeDiscordRpc';

const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const CONFIG_DIR = path.join(APPDATA, 'claude-discord-rpc');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const LOG_FILE = path.join(CONFIG_DIR, 'app.log');
const STATE_DIR = path.join(os.tmpdir(), 'claude-discord-rpc', 'sessions');
const CLAUDE_SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PostToolUseFailure', 'Notification', 'Stop', 'SubagentStop', 'PreCompact', 'SessionEnd'];
const ASYNC_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

const DEFAULT_CONFIG = {
  clientId: DEFAULT_CLIENT_ID,
  lang: 'fr',
  hideProject: false,
  privateProjects: [],
  showFile: true,
  showModel: true,
  showGithubButton: true,
  showElapsed: true,
  idleTimeoutMinutes: 45,
  startHidden: true,
  images: { large: 'claude', working: 'working', thinking: 'thinking', idle: 'idle', waiting: 'waiting' },
};

// ------------------------------------------------------------------ utils
function log(...a) {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    try { if (fs.statSync(LOG_FILE).size > 512 * 1024) fs.writeFileSync(LOG_FILE, ''); } catch {}
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${a.join(' ')}\n`);
  } catch {}
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; }
}
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
function deepMerge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])
      ? deepMerge(base[k], v) : v;
  }
  return out;
}
function loadConfig() {
  const user = readJson(CONFIG_FILE, null);
  if (!user) writeJsonAtomic(CONFIG_FILE, DEFAULT_CONFIG);
  return deepMerge(DEFAULT_CONFIG, user || {});
}
function saveConfig(patch) {
  writeJsonAtomic(CONFIG_FILE, deepMerge(loadConfig(), patch));
  return loadConfig();
}
function clamp(s, max = 128) {
  s = String(s || '').trim();
  if (s.length > max) s = s.slice(0, max - 1) + '…';
  if (s.length < 2) s = s.padEnd(2, ' ');
  return s;
}

// ------------------------------------------------------------------ hooks install
function readClaudeSettings() {
  if (!fs.existsSync(CLAUDE_SETTINGS)) return {};
  const raw = fs.readFileSync(CLAUDE_SETTINGS, 'utf8').replace(/^﻿/, '');
  if (!raw.trim()) return {};
  return JSON.parse(raw); // throws on invalid JSON: never overwrite a file we can't parse
}
function stripOurHooks(settings) {
  if (!settings.hooks) return settings;
  for (const ev of Object.keys(settings.hooks)) {
    const groups = (settings.hooks[ev] || [])
      .map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !h[MARKER]) }))
      .filter(g => g.hooks.length > 0);
    if (groups.length) settings.hooks[ev] = groups; else delete settings.hooks[ev];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  return settings;
}
function installHooks(command) {
  const settings = readClaudeSettings();
  const backup = CLAUDE_SETTINGS + '.claude-discord-rpc.bak';
  if (fs.existsSync(CLAUDE_SETTINGS) && !fs.existsSync(backup)) fs.copyFileSync(CLAUDE_SETTINGS, backup);
  stripOurHooks(settings);
  settings.hooks = settings.hooks || {};
  for (const ev of HOOK_EVENTS) {
    const hook = { type: 'command', command, timeout: 10, [MARKER]: true };
    if (ASYNC_EVENTS.has(ev)) hook.async = true;
    (settings.hooks[ev] = settings.hooks[ev] || []).push({ matcher: '', hooks: [hook] });
  }
  writeJsonAtomic(CLAUDE_SETTINGS, settings);
  log('hooks installed ->', command);
}
function uninstallHooks() {
  if (!fs.existsSync(CLAUDE_SETTINGS)) return;
  writeJsonAtomic(CLAUDE_SETTINGS, stripOurHooks(readClaudeSettings()));
  log('hooks removed');
}
function hooksStatus(command) {
  try {
    const s = readClaudeSettings();
    const ours = HOOK_EVENTS.filter(ev => (s.hooks?.[ev] || []).some(g => (g.hooks || []).some(h => h[MARKER] && h.command === command)));
    const other = Object.values(s.hooks || {}).flat().some(g => (g.hooks || []).some(h => /claude-rpc/i.test(h.command || '') && !h[MARKER]));
    return { installed: ours.length === HOOK_EVENTS.length, count: ours.length, total: HOOK_EVENTS.length, otherRpc: other };
  } catch (e) { return { installed: false, count: 0, total: HOOK_EVENTS.length, error: e.message }; }
}

// ------------------------------------------------------------------ hook mode
function runHook(raw, argEvent) {
  let input = {};
  try { input = JSON.parse(raw || '{}'); } catch (e) { log('hook: bad JSON on stdin:', e.message, JSON.stringify(String(raw).slice(0, 200))); return; }
  if (!input.session_id) { log('hook: no session_id, ignored'); return; }
  const id = String(input.session_id || 'unknown').replace(/[^\w.-]/g, '_');
  const ev = input.hook_event_name || argEvent || '';
  const file = path.join(STATE_DIR, `${id}.json`);
  // Keep a tombstone so transcript detection does not bring a closed session back.
  if (ev === 'SessionEnd') { writeJsonAtomic(file, { id, ended: true, updatedAt: Date.now() }); return; }

  const now = Date.now();
  const st = readJson(file, null) || { id, startedAt: now, toolCount: 0, editCount: 0, prompts: 0 };
  st.cwd = input.cwd || st.cwd || '';
  st.transcript = input.transcript_path || st.transcript || '';
  st.updatedAt = now;
  switch (ev) {
    case 'SessionStart': st.status = 'idle'; st.tool = null; break;
    case 'UserPromptSubmit': st.status = 'thinking'; st.tool = null; st.prompts++; break;
    case 'PreToolUse': {
      st.status = 'working';
      st.tool = input.tool_name || 'tool';
      const ti = input.tool_input || {};
      const f = ti.file_path || ti.notebook_path || ti.path || '';
      st.file = f ? String(f).split(/[\\/]/).pop() : null;
      st.toolCount++;
      if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(st.tool)) st.editCount++;
      break;
    }
    case 'PostToolUse': case 'PostToolUseFailure': st.status = 'thinking'; break;
    case 'PreCompact': st.status = 'compacting'; break;
    case 'Notification': st.status = /permission/i.test(String(input.message || '')) ? 'waiting' : 'idle'; break;
    case 'Stop': st.status = 'idle'; st.tool = null; break;
  }
  writeJsonAtomic(file, st);
}

// ------------------------------------------------------------------ session info
const gitCache = new Map();
function gitInfo(cwd) {
  if (!cwd) return {};
  const c = gitCache.get(cwd);
  if (c && Date.now() - c.t < 30000) return c.v;
  const v = {};
  let dir = cwd;
  for (let i = 0; i < 25; i++) {
    const g = path.join(dir, '.git');
    if (fs.existsSync(g)) {
      let gitDir = g, commonDir = g;
      try {
        if (fs.statSync(g).isFile()) {
          const m = fs.readFileSync(g, 'utf8').match(/gitdir:\s*(.+)/);
          if (m) gitDir = commonDir = path.resolve(dir, m[1].trim());
          const cd = path.join(gitDir, 'commondir');
          if (fs.existsSync(cd)) commonDir = path.resolve(gitDir, fs.readFileSync(cd, 'utf8').trim());
        }
      } catch {}
      try {
        const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
        const m = head.match(/ref: refs\/heads\/(.+)/);
        v.branch = m ? m[1] : head.slice(0, 7);
      } catch {}
      try {
        const cfg = fs.readFileSync(path.join(commonDir, 'config'), 'utf8');
        const m = cfg.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/);
        const gh = m && m[1].match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/);
        if (gh) v.github = `https://github.com/${gh[1]}/${gh[2]}`;
      } catch {}
      v.root = dir;
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  gitCache.set(cwd, { t: Date.now(), v });
  return v;
}

const modelCache = new Map();
function modelFromTranscript(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const stat = fs.statSync(file);
    const c = modelCache.get(file);
    if (c && c.mtime === stat.mtimeMs) return c.model;
    const size = Math.min(stat.size, 256 * 1024);
    const buf = Buffer.alloc(size);
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, size, stat.size - size);
    fs.closeSync(fd);
    const all = [...buf.toString('utf8').matchAll(/"model"\s*:\s*"([^"]+)"/g)].map(m => m[1]).filter(m => m.startsWith('claude'));
    const model = all.length ? all[all.length - 1] : (c && c.model) || null;
    modelCache.set(file, { mtime: stat.mtimeMs, model });
    return model;
  } catch { return null; }
}
function prettyModel(id) {
  if (!id) return null;
  const m = id.match(/claude-(?:\d+-(?:\d+-)?)?(opus|sonnet|haiku|fable)-?(\d+)?(?:-(\d))?/i);
  if (!m) return id;
  const ver = m[2] ? (m[3] ? `${m[2]}.${m[3]}` : m[2]) : '';
  return `${m[1][0].toUpperCase()}${m[1].slice(1)}${ver ? ' ' + ver : ''}`;
}

// ------------------------------------------------------------------ presence text
const T = {
  fr: {
    working: p => `Code sur ${p}`, thinking: p => `Réfléchit sur ${p}`, idle: p => `En pause sur ${p}`,
    waiting: p => `Attend une réponse · ${p}`, compacting: p => `Compacte le contexte · ${p}`,
    secret: 'un projet secret', aFile: 'un fichier', edit: f => `Modifie ${f}`, write: f => `Écrit ${f}`, read: f => `Lit ${f}`,
    bash: 'Lance une commande', search: 'Fouille le code', web: 'Navigue sur le web', agent: 'Délègue à un agent',
    todo: 'Organise ses tâches', tool: t => `Utilise ${t}`, thinkingState: 'Réfléchit…', idleState: 'Prêt pour la suite',
    waitingState: 'Demande une autorisation', tools: n => `${n} outil${n > 1 ? 's' : ''} utilisé${n > 1 ? 's' : ''}`,
    edits: n => `${n} modification${n > 1 ? 's' : ''}`, github: 'Voir sur GitHub',
    s: { working: 'Au travail', thinking: 'Réfléchit', idle: 'Inactif', waiting: 'En attente', compacting: 'Compacte' },
  },
  en: {
    working: p => `Coding on ${p}`, thinking: p => `Thinking about ${p}`, idle: p => `Idling in ${p}`,
    waiting: p => `Waiting for input · ${p}`, compacting: p => `Compacting context · ${p}`,
    secret: 'a secret project', aFile: 'a file', edit: f => `Editing ${f}`, write: f => `Writing ${f}`, read: f => `Reading ${f}`,
    bash: 'Running a command', search: 'Searching the code', web: 'Browsing the web', agent: 'Delegating to an agent',
    todo: 'Planning tasks', tool: t => `Using ${t}`, thinkingState: 'Thinking…', idleState: 'Ready for more',
    waitingState: 'Asking for permission', tools: n => `${n} tool${n > 1 ? 's' : ''} used`,
    edits: n => `${n} edit${n > 1 ? 's' : ''}`, github: 'View on GitHub',
    s: { working: 'Working', thinking: 'Thinking', idle: 'Idle', waiting: 'Waiting', compacting: 'Compacting' },
  },
};

function projectName(st) {
  const g = gitInfo(st.cwd);
  return path.basename(g.root || st.cwd || '') || 'Claude Code';
}
function isHidden(st, cfg) {
  if (cfg.hideProject) return true;
  const name = projectName(st).toLowerCase();
  return (cfg.privateProjects || []).some(p => String(p).trim().toLowerCase() === name);
}
function toolLabel(t, st, cfg) {
  const f = cfg.showFile && st.file && !isHidden(st, cfg) ? st.file : t.aFile;
  const tool = st.tool || '';
  if (/^(Edit|MultiEdit|NotebookEdit)$/.test(tool)) return t.edit(f);
  if (tool === 'Write') return t.write(f);
  if (tool === 'Read') return t.read(f);
  if (/^(Bash|PowerShell)$/.test(tool)) return t.bash;
  if (/^(Grep|Glob|LS)$/.test(tool)) return t.search;
  if (/^(WebFetch|WebSearch)$/.test(tool) || /browser|chrome/i.test(tool)) return t.web;
  if (/^(Task|Agent)$/.test(tool)) return t.agent;
  if (/todo|update_plan/i.test(tool)) return t.todo;
  return t.tool(tool.startsWith('mcp__') ? tool.split('__').pop() : (tool || 'tools'));
}

function buildActivity(st, cfg) {
  const t = T[cfg.lang] || T.fr;
  const hidden = isHidden(st, cfg);
  const proj = hidden ? t.secret : projectName(st);
  const status = st.status || 'idle';
  const model = cfg.showModel ? prettyModel(modelFromTranscript(st.transcript)) : null;
  const g = hidden ? {} : gitInfo(st.cwd);

  let state;
  if (status === 'working') state = toolLabel(t, st, cfg);
  else if (status === 'thinking') state = model ? `${t.thinkingState} · ${model}` : t.thinkingState;
  else if (status === 'waiting') state = t.waitingState;
  else {
    const bits = [];
    if (model) bits.push(model);
    if (st.editCount) bits.push(t.edits(st.editCount));
    else if (st.toolCount) bits.push(t.tools(st.toolCount));
    state = bits.join(' · ') || t.idleState;
  }

  const activity = {
    details: clamp((t[status] || t.idle)(proj)),
    state: clamp(state),
    assets: {
      large_image: cfg.images.large || undefined,
      large_text: clamp(model ? `Claude Code · ${model}` : 'Claude Code'),
      small_image: cfg.images[status] || cfg.images.idle || undefined,
      small_text: clamp(t.s[status] || status),
    },
    instance: false,
  };
  if (cfg.showElapsed) activity.timestamps = { start: st.startedAt };
  if (cfg.showGithubButton && g.github) activity.buttons = [{ label: t.github, url: g.github }];
  return activity;
}

// ------------------------------------------------------------------ transcript detection
// Finds Claude Code sessions on its own, by reading the transcripts Claude Code writes to
// ~/.claude/projects/<project>/<session>.jsonl. Works for sessions opened before the app
// started and between hook events.
const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const transcriptCache = new Map();

function readSlice(file, start, size) {
  const buf = Buffer.alloc(size);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, size, start); } finally { fs.closeSync(fd); }
  return buf.toString('utf8');
}
function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    try { out.push(JSON.parse(line)); } catch {}
  }
  return out;
}
function sessionFromTranscript(file, stat) {
  const c = transcriptCache.get(file);
  if (c && c.mtime === stat.mtimeMs) return c.st;
  const id = path.basename(file, '.jsonl');
  const head = parseLines(readSlice(file, 0, Math.min(stat.size, 16 * 1024)));
  const tailSize = Math.min(stat.size, 128 * 1024);
  const tail = parseLines(readSlice(file, stat.size - tailSize, tailSize)).filter(e => !e.isSidechain);
  const first = head.find(e => e.timestamp);
  const st = {
    id, transcript: file, startedAt: first ? Date.parse(first.timestamp) : stat.birthtimeMs,
    updatedAt: stat.mtimeMs, status: 'idle', tool: null, file: null, toolCount: 0, editCount: 0, prompts: 0, auto: true,
  };
  for (const e of [...head, ...tail]) if (e.cwd) { st.cwd = e.cwd; }
  // Stats from the visible tail.
  for (const e of tail) {
    const content = e.message && Array.isArray(e.message.content) ? e.message.content : [];
    if (e.type === 'assistant') for (const b of content) if (b.type === 'tool_use') {
      st.toolCount++;
      if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name)) st.editCount++;
    }
    if (e.type === 'user' && (typeof e.message?.content === 'string' || content.some(b => b.type === 'text'))) st.prompts++;
  }
  // Status from the last meaningful entry.
  for (let i = tail.length - 1; i >= 0; i--) {
    const e = tail[i];
    if (e.type !== 'user' && e.type !== 'assistant') continue;
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === 'assistant') {
      const tu = [...content].reverse().find(b => b.type === 'tool_use');
      if (tu) {
        st.status = 'working'; st.tool = tu.name;
        const f = tu.input && (tu.input.file_path || tu.input.notebook_path || tu.input.path);
        st.file = f ? String(f).split(/[\\/]/).pop() : null;
      } else st.status = e.message?.stop_reason === 'end_turn' || content.some(b => b.type === 'text') ? 'idle' : 'thinking';
    } else st.status = 'thinking'; // a prompt or a tool result: Claude is on it
    break;
  }
  transcriptCache.set(file, { mtime: stat.mtimeMs, st });
  return st;
}
function scanTranscripts(maxAgeMs) {
  const out = [];
  const now = Date.now();
  let dirs = [];
  try { dirs = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    const dir = path.join(PROJECTS_DIR, d.name);
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const full = path.join(dir, f);
      let stat; try { stat = fs.statSync(full); } catch { continue; }
      if (now - stat.mtimeMs > maxAgeMs) continue;
      try { out.push({ ...sessionFromTranscript(full, stat) }); } catch (e) { log('transcript', f, e.message); }
    }
  }
  return out;
}

function listSessions(cfg) {
  let files = [];
  try { files = fs.readdirSync(STATE_DIR).filter(f => f.endsWith('.json')); } catch {}
  const now = Date.now();
  const maxAge = cfg.idleTimeoutMinutes * 60e3;
  const fromHooks = new Map();
  for (const f of files) {
    const full = path.join(STATE_DIR, f);
    const st = readJson(full, null);
    if (!st) continue;
    if (now - (st.updatedAt || 0) > 24 * 3600e3) { try { fs.unlinkSync(full); } catch {} continue; }
    fromHooks.set(st.id, st);
  }
  // Hook state is more precise; transcripts fill in sessions the hooks have not reported yet
  // and keep a session alive while Claude writes to it between hook events.
  const merged = new Map();
  for (const t of scanTranscripts(maxAge)) {
    const h = fromHooks.get(t.id);
    if (h && h.ended && t.updatedAt <= h.updatedAt + 5000) continue; // closed session
    if (h && !h.ended) {
      if (!h.transcript) h.transcript = t.transcript;
      if (!h.cwd) h.cwd = t.cwd;
      if (t.updatedAt > h.updatedAt + 15000) { h.status = t.status; h.tool = t.tool; h.file = t.file; }
      h.updatedAt = Math.max(h.updatedAt, t.updatedAt);
      merged.set(t.id, h);
    } else merged.set(t.id, t);
  }
  for (const [id, h] of fromHooks) if (!h.ended && !merged.has(id)) merged.set(id, h);

  const out = [];
  for (const st of merged.values()) {
    const age = (now - st.updatedAt) / 60000;
    if (age > cfg.idleTimeoutMinutes) continue;
    if ((st.status === 'working' || st.status === 'thinking' || st.status === 'compacting') && age > 10) st.status = 'idle';
    st.project = projectName(st);
    st.branch = gitInfo(st.cwd).branch || null;
    st.model = prettyModel(modelFromTranscript(st.transcript));
    out.push(st);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

// ------------------------------------------------------------------ Discord IPC
class DiscordIPC extends EventEmitter {
  constructor(clientId) {
    super();
    this.clientId = clientId; this.sock = null; this.ready = false; this.user = null;
    this.buf = Buffer.alloc(0); this.pending = undefined; this.lastSent = null; this.timer = null; this.closed = false;
  }
  connect(i = 0) {
    if (this.closed || this.sock) return;
    if (i > 9) { this.retry(); return; }
    const sock = net.createConnection(`\\\\?\\pipe\\discord-ipc-${i}`);
    sock.once('error', () => { sock.destroy(); this.connect(i + 1); });
    sock.once('connect', () => {
      this.sock = sock;
      sock.removeAllListeners('error');
      sock.on('error', e => log('ipc error', e.message));
      sock.on('close', () => {
        const was = this.ready;
        this.sock = null; this.ready = false; this.user = null; this.lastSent = null; this.buf = Buffer.alloc(0);
        if (was) { log('discord disconnected'); this.emit('change'); }
        this.retry();
      });
      sock.on('data', d => this.onData(d));
      this.send(0, { v: 1, client_id: this.clientId });
    });
  }
  retry() { if (this.closed || this.timer) return; this.timer = setTimeout(() => { this.timer = null; this.connect(0); }, 4000); }
  send(op, obj) {
    if (!this.sock) return;
    const json = Buffer.from(JSON.stringify(obj));
    const h = Buffer.alloc(8); h.writeInt32LE(op, 0); h.writeInt32LE(json.length, 4);
    this.sock.write(Buffer.concat([h, json]));
  }
  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 8) {
      const op = this.buf.readInt32LE(0), len = this.buf.readInt32LE(4);
      if (this.buf.length < 8 + len) break;
      let msg = {}; try { msg = JSON.parse(this.buf.subarray(8, 8 + len).toString()); } catch {}
      this.buf = this.buf.subarray(8 + len);
      if (op === 3) this.send(4, msg);
      else if (op === 2) { log('discord closed connection:', JSON.stringify(msg)); this.lastError = msg.message; this.sock && this.sock.destroy(); }
      else if (msg.evt === 'READY') {
        this.ready = true; this.user = msg.data?.user || null; this.lastError = null;
        log('connected to Discord as', this.user?.username || '?');
        this.flush(); this.emit('change');
      } else if (msg.evt === 'ERROR') { this.lastError = msg.data?.message; log('discord error:', JSON.stringify(msg.data)); this.emit('change'); }
    }
  }
  setActivity(activity) { this.pending = activity || null; this.flush(); }
  flush() {
    if (!this.ready || this.pending === undefined) return;
    const key = JSON.stringify(this.pending);
    if (key === this.lastSent) return;
    this.lastSent = key;
    this.send(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: this.pending || undefined }, nonce: `${Date.now()}-${Math.random()}` });
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    if (this.ready) { this.pending = null; this.flush(); }
    const s = this.sock;
    setTimeout(() => s && s.destroy(), 300);
  }
}

module.exports = {
  CONFIG_FILE, LOG_FILE, CLAUDE_SETTINGS, DEFAULT_CONFIG,
  log, loadConfig, saveConfig, installHooks, uninstallHooks, hooksStatus, runHook,
  listSessions, buildActivity, DiscordIPC,
};
