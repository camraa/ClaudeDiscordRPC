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

const APPDATA = process.env.APPDATA || (process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support')
  : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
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
  activityType: 0,        // 0 Joue à, 2 Écoute, 3 Regarde, 5 Participe à
  statusDisplay: 0,       // texte dans la liste des membres : 0 nom de l'app, 1 ligne 2, 2 ligne 1
  templates: {},          // { working: { details, state }, ... } — vide = texte par défaut
  largeText: '', smallText: '', githubLabel: '',
  buttons: [],            // [{ label, url }] boutons perso (2 max avec GitHub)
  images: {},             // { large, working, thinking, idle, waiting, compacting } : URL https ou clé d'asset
  pinnedStatus: null,     // statut affiché en permanence sur Discord (null = suit Claude en direct)
  rotationSeconds: 20,    // durée de chaque texte quand un statut en a plusieurs
  projects: {},           // réglages par projet : { "<nom>": { alias, hidden, templates, images, buttons, ... } }
  profiles: {},           // cartes enregistrées : { "<nom>": { templates, images, ... } }
  hotkey: 'CommandOrControl+Alt+P', // pause / reprise
  detectChat: true,       // afficher « Discute avec Claude » (app de bureau, claude.ai)
  autoUpdate: true,
  configVersion: 2,
};
const CARD_KEYS = ['templates', 'largeText', 'smallText', 'githubLabel', 'buttons', 'images',
  'activityType', 'statusDisplay', 'rotationSeconds', 'projects', 'showElapsed', 'showGithubButton'];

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
  const json = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmp, json);
  // On Windows the rename fails with EPERM while another process (a parallel hook, the app)
  // has the target open. Retry briefly, then fall back to a direct write.
  for (let i = 0; i < 8; i++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) {
      if (e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES') { try { fs.unlinkSync(tmp); } catch {} throw e; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
  try { fs.unlinkSync(tmp); } catch {}
  fs.writeFileSync(file, json);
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
  let user = readJson(CONFIG_FILE, null);
  if (!user) { user = { clientId: DEFAULT_CLIENT_ID, configVersion: 2 }; writeJsonAtomic(CONFIG_FILE, user); }
  if (!user.configVersion || user.configVersion < 2) {
    // 1.0.x stored asset keys that do not exist in the Discord app: switch to the hosted images.
    const old = { large: 'claude', working: 'working', thinking: 'thinking', idle: 'idle', waiting: 'waiting' };
    const imgs = { ...(user.images || {}) };
    for (const [k, v] of Object.entries(old)) if (imgs[k] === v) delete imgs[k];
    user = { ...user, images: imgs, configVersion: 2 };
    writeJsonAtomic(CONFIG_FILE, user);
  }
  return deepMerge(DEFAULT_CONFIG, user);
}
function mergePatch(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = Object.keys(v).length === 0 ? {} : mergePatch(base && typeof base[k] === 'object' && !Array.isArray(base[k]) ? base[k] : {}, v);
    } else out[k] = v;
  }
  return out;
}
function saveConfig(patch) {
  const user = readJson(CONFIG_FILE, {}) || {};
  writeJsonAtomic(CONFIG_FILE, mergePatch(user, patch));
  return loadConfig();
}
// Replaces whole keys (no merge), e.g. when loading a profile.
function replaceConfig(values) {
  const user = readJson(CONFIG_FILE, {}) || {};
  for (const [k, v] of Object.entries(values)) { if (v === undefined) delete user[k]; else user[k] = v; }
  writeJsonAtomic(CONFIG_FILE, user);
  return loadConfig();
}
function saveProfile(name) {
  const cfg = loadConfig();
  const snap = {};
  for (const k of CARD_KEYS) snap[k] = JSON.parse(JSON.stringify(cfg[k] ?? null));
  return saveConfig({ profiles: { [name]: snap }, activeProfile: name });
}
function loadProfile(name) {
  const p = loadConfig().profiles?.[name];
  if (!p) return loadConfig();
  const values = { activeProfile: name };
  for (const k of CARD_KEYS) values[k] = p[k] === null ? undefined : p[k];
  return replaceConfig(values);
}
function deleteProfile(name) {
  const user = readJson(CONFIG_FILE, {}) || {};
  if (user.profiles) delete user.profiles[name];
  if (user.activeProfile === name) delete user.activeProfile;
  writeJsonAtomic(CONFIG_FILE, user);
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
// Every line shown on Discord is a template the user can edit. Variables are written {name}.
// Segments are separated by " · "; a segment whose variable is empty is dropped, so
// "Réfléchit… · {model}" becomes "Réfléchit…" when the model is hidden.
const STATUSES = ['working', 'thinking', 'idle', 'waiting', 'compacting', 'chatting'];
const ASSET_BASE = 'https://raw.githubusercontent.com/camraa/ClaudeDiscordRPC/main/assets/';
const DEFAULT_IMAGES = {
  large: ASSET_BASE + 'claude.png',
  working: ASSET_BASE + 'working.png',
  thinking: ASSET_BASE + 'thinking.png',
  idle: ASSET_BASE + 'idle.png',
  waiting: ASSET_BASE + 'waiting.png',
  compacting: ASSET_BASE + 'compacting.png',
  chatting: ASSET_BASE + 'chatting.png',
};

const T = {
  fr: {
    secret: 'un projet secret', aFile: 'un fichier', edit: f => `Modifie ${f}`, write: f => `Écrit ${f}`, read: f => `Lit ${f}`,
    bash: 'Lance une commande', search: 'Fouille le code', web: 'Navigue sur le web', agent: 'Délègue à un agent',
    todo: 'Organise ses tâches', tool: t => `Utilise ${t}`,
    tools: n => n ? `${n} outil${n > 1 ? 's' : ''} utilisé${n > 1 ? 's' : ''}` : '',
    edits: n => n ? `${n} modification${n > 1 ? 's' : ''}` : '',
    s: { working: 'Au travail', thinking: 'Réfléchit', idle: 'Inactif', waiting: 'En attente', compacting: 'Compacte', chatting: 'Discute' },
    days: n => n ? `${n} jour${n > 1 ? 's' : ''}` : '', desktop: "l'app Claude", web: 'claude.ai',
  },
  en: {
    secret: 'a secret project', aFile: 'a file', edit: f => `Editing ${f}`, write: f => `Writing ${f}`, read: f => `Reading ${f}`,
    bash: 'Running a command', search: 'Searching the code', web: 'Browsing the web', agent: 'Delegating to an agent',
    todo: 'Planning tasks', tool: t => `Using ${t}`,
    tools: n => n ? `${n} tool${n > 1 ? 's' : ''} used` : '',
    edits: n => n ? `${n} edit${n > 1 ? 's' : ''}` : '',
    s: { working: 'Working', thinking: 'Thinking', idle: 'Idle', waiting: 'Waiting', compacting: 'Compacting', chatting: 'Chatting' },
    days: n => n ? `${n} day${n > 1 ? 's' : ''}` : '', desktop: 'the Claude app', web: 'claude.ai',
  },
};

const DEFAULT_TEMPLATES = {
  fr: {
    working: { details: 'Code sur {project}', state: '{action}', extra: [{ details: '{project} · {branch}', state: "{projectToday} sur ce projet aujourd'hui" }] },
    thinking: { details: 'Réfléchit sur {project}', state: 'Réfléchit… · {model}' },
    idle: { details: 'En pause sur {project}', state: '{model} · {edits}', extra: [{ details: "{todayTime} de code aujourd'hui", state: 'Série de {streak}' }] },
    waiting: { details: 'Attend une réponse · {project}', state: 'Demande une autorisation' },
    compacting: { details: 'Compacte le contexte · {project}', state: '{model}' },
    chatting: { details: 'Discute avec Claude', state: 'Sur {chatApp}' },
    largeText: 'Claude Code · {model}', smallText: '{status}', githubLabel: 'Voir sur GitHub',
  },
  en: {
    working: { details: 'Coding on {project}', state: '{action}', extra: [{ details: '{project} · {branch}', state: '{projectToday} on this project today' }] },
    thinking: { details: 'Thinking about {project}', state: 'Thinking… · {model}' },
    idle: { details: 'Idling in {project}', state: '{model} · {edits}', extra: [{ details: '{todayTime} of coding today', state: '{streak} streak' }] },
    waiting: { details: 'Waiting for input · {project}', state: 'Asking for permission' },
    compacting: { details: 'Compacting context · {project}', state: '{model}' },
    chatting: { details: 'Chatting with Claude', state: 'On {chatApp}' },
    largeText: 'Claude Code · {model}', smallText: '{status}', githubLabel: 'View on GitHub',
  },
};

const VARIABLES = [
  ['project', 'Nom du projet'], ['action', 'Ce que fait Claude (Modifie main.js…)'], ['file', 'Fichier en cours'],
  ['tool', 'Outil utilisé (Edit, Bash…)'], ['model', 'Modèle (Opus 5.5)'], ['branch', 'Branche git'], ['repo', 'Dépôt GitHub (owner/repo)'],
  ['status', 'Statut (Au travail…)'], ['edits', '« 3 modifications »'], ['editCount', 'Nombre de modifications'],
  ['tools', '« 9 outils utilisés »'], ['toolCount', "Nombre d'outils"], ['prompts', 'Nombre de demandes'], ['sessions', 'Sessions ouvertes'],
  ['todayTime', "Temps de code aujourd'hui"], ['weekTime', 'Temps sur 7 jours'], ['totalTime', 'Temps total'],
  ['projectToday', "Temps sur ce projet aujourd'hui"], ['projectTotal', 'Temps total sur ce projet'],
  ['streak', 'Série de jours (« 3 jours »)'], ['todayEdits', "Modifications aujourd'hui"], ['chatApp', "Où tu discutes (app, claude.ai)"],
];

// Project settings (alias, hidden, own templates/images/buttons) layered over the global ones.
function effectiveConfig(cfg, project) {
  const p = cfg.projects && cfg.projects[project];
  if (!p) return cfg;
  const merged = deepMerge(cfg, p);
  if (p.hidden) merged.hideProject = true;
  return merged;
}
function projectName(st) {
  if (st.projectOverride) return st.projectOverride;
  if (st.sample) return 'mon-projet';
  const g = gitInfo(st.cwd);
  return path.basename(g.root || st.cwd || '') || 'Claude Code';
}
function isHidden(st, cfg) {
  if (cfg.hideProject) return true;
  const name = projectName(st).toLowerCase();
  return (cfg.privateProjects || []).some(p => String(p).trim().toLowerCase() === name);
}
function toolLabel(t, tool, file) {
  const f = file || t.aFile;
  if (/^(Edit|MultiEdit|NotebookEdit)$/.test(tool)) return t.edit(f);
  if (tool === 'Write') return t.write(f);
  if (tool === 'Read') return t.read(f);
  if (/^(Bash|PowerShell)$/.test(tool)) return t.bash;
  if (/^(Grep|Glob|LS)$/.test(tool)) return t.search;
  if (/^(WebFetch|WebSearch)$/.test(tool) || /browser|chrome/i.test(tool)) return t.web;
  if (/^(Task|Agent)$/.test(tool)) return t.agent;
  if (/todo|update_plan/i.test(tool)) return t.todo;
  return t.tool(shortTool(tool) || 'tools');
}
function shortTool(tool) { return tool && tool.startsWith('mcp__') ? tool.split('__').pop() : (tool || ''); }

function buildVars(st, cfg, ctx = {}) {
  const t = T[cfg.lang] || T.fr;
  const hidden = isHidden(st, cfg);
  const name = projectName(st);
  const alias = cfg.projects?.[name]?.alias;
  const stats = ctx.stats, fmt = ctx.fmt || (() => '');
  const lang = cfg.lang === 'en' ? 'en' : 'fr';
  const proj = stats && stats.projects[name];
  const status = st.status || 'idle';
  const g = hidden ? {} : gitInfo(st.cwd);
  const file = cfg.showFile && !hidden ? (st.file || '') : '';
  const model = cfg.showModel ? (st.model || prettyModel(modelFromTranscript(st.transcript)) || '') : '';
  return {
    project: hidden ? t.secret : (alias || name),
    action: status === 'working' ? toolLabel(t, st.tool || '', file) : t.s[status] || '',
    file, tool: status === 'working' ? shortTool(st.tool) : '',
    model, branch: g.branch || '', repo: g.github ? g.github.replace('https://github.com/', '') : '',
    status: t.s[status] || status,
    edits: t.edits(st.editCount || 0), editCount: String(st.editCount || 0),
    tools: t.tools(st.toolCount || 0), toolCount: String(st.toolCount || 0),
    prompts: String(st.prompts || 0), sessions: String(ctx.sessions || 1),
    todayTime: stats ? fmt(stats.today.ms, lang) : '', weekTime: stats ? fmt(stats.week.ms, lang) : '',
    totalTime: stats ? fmt(stats.total.ms, lang) : '',
    projectToday: proj && !hidden ? fmt(proj.today, lang) : '', projectTotal: proj && !hidden ? fmt(proj.total, lang) : '',
    streak: stats ? t.days(stats.streak) : '', todayEdits: stats && stats.today.edits ? String(stats.today.edits) : '',
    chatApp: st.chatApp ? t[st.chatApp] || st.chatApp : '',
  };
}
function renderTemplate(tpl, vars) {
  return String(tpl || '').split(' · ').map(seg => {
    let empty = false;
    const out = seg.replace(/\{(\w+)\}/g, (m, k) => {
      if (!(k in vars)) return m;
      const v = vars[k];
      if (v === '' || v == null) { empty = true; return ''; }
      return String(v);
    });
    return empty ? '' : out.trim();
  }).filter(Boolean).join(' · ');
}
// Texts shown for a status, in rotation order: the main one, then the extra ones.
function framesFor(cfg, status) {
  const d = (DEFAULT_TEMPLATES[cfg.lang] || DEFAULT_TEMPLATES.fr)[status];
  const c = (cfg.templates || {})[status] || {};
  const extra = Array.isArray(c.extra) ? c.extra : (d.extra || []);
  return [{ details: c.details || d.details, state: c.state || d.state }, ...extra.filter(x => x && (x.details || x.state))];
}
function templatesFor(cfg) {
  const d = DEFAULT_TEMPLATES[cfg.lang] || DEFAULT_TEMPLATES.fr;
  const c = cfg.templates || {};
  const out = {};
  for (const s of STATUSES) out[s] = { details: c[s]?.details || d[s].details, state: c[s]?.state || d[s].state };
  out.largeText = cfg.largeText || d.largeText;
  out.smallText = cfg.smallText || d.smallText;
  out.githubLabel = cfg.githubLabel || d.githubLabel;
  return out;
}
function validUrl(u) { return /^https?:\/\/\S+$/i.test(u || ''); }

function buildActivity(st, globalCfg, ctx = {}) {
  const status = STATUSES.includes(st.status) ? st.status : 'idle';
  const cfg = st.status === 'chatting' ? globalCfg : effectiveConfig(globalCfg, projectName(st));
  const vars = buildVars({ ...st, status }, cfg, ctx);
  const tpl = templatesFor(cfg);
  // Rotation: keep the texts whose first line is not empty, show one per period.
  const frames = framesFor(cfg, status)
    .map(f => ({ details: renderTemplate(f.details, vars), state: renderTemplate(f.state, vars) }))
    .filter((f, i) => i === 0 || f.details);
  const period = Math.max(10, Number(cfg.rotationSeconds) || 20) * 1000;
  const idx = ctx.frame != null ? Math.min(ctx.frame, frames.length - 1) : Math.floor(Date.now() / period) % frames.length;
  const frame = frames[idx] || frames[0];
  const details = frame.details || vars.status;
  const state = frame.state || vars.status;
  const img = { ...DEFAULT_IMAGES, ...(cfg.images || {}) };

  const activity = {
    details: clamp(details),
    state: clamp(state),
    assets: {},
    instance: false,
  };
  if ([0, 2, 3, 5].includes(Number(cfg.activityType))) activity.type = Number(cfg.activityType);
  if ([0, 1, 2].includes(Number(cfg.statusDisplay))) activity.status_display_type = Number(cfg.statusDisplay);
  if (img.large) {
    activity.assets.large_image = img.large;
    const lt = renderTemplate(tpl.largeText, vars); if (lt) activity.assets.large_text = clamp(lt);
  }
  if (img[status]) {
    activity.assets.small_image = img[status];
    const sm = renderTemplate(tpl.smallText, vars); if (sm) activity.assets.small_text = clamp(sm);
  }
  if (!Object.keys(activity.assets).length) delete activity.assets;
  if (cfg.showElapsed) activity.timestamps = { start: st.startedAt };

  const buttons = [];
  const g = isHidden(st, cfg) ? {} : gitInfo(st.cwd);
  if (cfg.showGithubButton && g.github) buttons.push({ label: clamp(renderTemplate(tpl.githubLabel, vars) || 'GitHub', 32), url: g.github });
  for (const b of cfg.buttons || []) {
    const label = renderTemplate(b.label, vars), url = renderTemplate(b.url, vars);
    if (label && validUrl(url)) buttons.push({ label: clamp(label, 32), url });
  }
  if (buttons.length) activity.buttons = buttons.slice(0, 2);
  return activity;
}

// Sample session used to preview a status when no real session matches.
function sampleSession(status) {
  return {
    id: 'preview', status, cwd: '', tool: status === 'working' ? 'Edit' : null, file: 'index.ts',
    startedAt: Date.now() - 42 * 60e3, updatedAt: Date.now(), editCount: 3, toolCount: 12, prompts: 4,
    model: 'Opus 5.5', sample: true,
  };
}
function previewActivity(cfg, status, current, ctx) {
  const base = current ? { ...current, status } : sampleSession(status);
  if (status === 'chatting') { base.chatApp = base.chatApp || 'desktop'; }
  if (current && status === 'working' && !base.tool) { base.tool = 'Edit'; base.file = base.file || 'index.ts'; }
  const a = buildActivity(base, cfg, ctx);
  return a;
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
  try {
    const all = fs.readdirSync(STATE_DIR);
    files = all.filter(f => f.endsWith('.json'));
    for (const f of all) if (f.endsWith('.tmp')) { // leftovers of interrupted writes
      const full = path.join(STATE_DIR, f);
      try { if (Date.now() - fs.statSync(full).mtimeMs > 60e3) fs.unlinkSync(full); } catch {}
    }
  } catch {}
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
function ipcPath(i) {
  if (process.platform === 'win32') return `\\\\?\\pipe\\discord-ipc-${i}`;
  const dir = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || '/tmp';
  return path.join(dir.replace(/\/$/, ''), `discord-ipc-${i}`);
}
class DiscordIPC extends EventEmitter {
  constructor(clientId) {
    super();
    this.clientId = clientId; this.sock = null; this.ready = false; this.user = null;
    this.buf = Buffer.alloc(0); this.pending = undefined; this.lastSent = null; this.timer = null; this.closed = false;
  }
  connect(i = 0) {
    if (this.closed || this.sock) return;
    if (i > 9) { this.retry(); return; }
    const sock = net.createConnection(ipcPath(i));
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
  listSessions, buildActivity, previewActivity, templatesFor, DiscordIPC,
  STATUSES, VARIABLES, DEFAULT_TEMPLATES, DEFAULT_IMAGES, CARD_KEYS,
  saveProfile, loadProfile, deleteProfile, framesFor, effectiveConfig, projectName,
};
