'use strict';
// Usage statistics computed from Claude Code transcripts (~/.claude/projects/*/*.jsonl).
// Active time = sum of gaps between consecutive messages, each gap capped at 5 minutes.
// Files are read incrementally: only the bytes added since the last scan are parsed.
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const APPDATA = process.env.APPDATA || (process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support')
  : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
const CACHE_FILE = path.join(APPDATA, 'claude-discord-rpc', 'stats-cache.json');
const GAP_CAP = 5 * 60e3;
const CACHE_VERSION = 1;

let cache = null;
let scanning = null;

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function loadCache() {
  if (cache) return cache;
  try {
    const c = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (c.version === CACHE_VERSION) { cache = c; return cache; }
  } catch {}
  cache = { version: CACHE_VERSION, files: {} };
  return cache;
}
function saveCache() {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
  } catch {}
}

function bump(entry, ts, field, n = 1) {
  const k = dayKey(ts);
  const d = entry.days[k] || (entry.days[k] = { ms: 0, prompts: 0, edits: 0, tools: 0 });
  d[field] += n;
}

async function scanFile(file, stat, entry) {
  const start = entry.offset || 0;
  if (start >= stat.size) return;
  const stream = fs.createReadStream(file, { start, encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let consumed = start;
  for await (const line of rl) {
    consumed += Buffer.byteLength(line, 'utf8') + 1;
    if (!line.startsWith('{')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.isSidechain) continue;
    if (e.cwd && !entry.cwd) entry.cwd = e.cwd;
    const ts = e.timestamp ? Date.parse(e.timestamp) : NaN;
    if (!Number.isFinite(ts)) continue;
    if (!entry.firstTs) entry.firstTs = ts;
    if (entry.lastTs && ts > entry.lastTs) bump(entry, ts, 'ms', Math.min(ts - entry.lastTs, GAP_CAP));
    if (!entry.lastTs || ts > entry.lastTs) entry.lastTs = ts;
    const content = Array.isArray(e.message?.content) ? e.message.content : null;
    if (e.type === 'user' && (typeof e.message?.content === 'string' || (content && content.some(b => b.type === 'text')))) bump(entry, ts, 'prompts');
    if (e.type === 'assistant' && content) for (const b of content) if (b.type === 'tool_use') {
      bump(entry, ts, 'tools');
      if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name)) bump(entry, ts, 'edits');
    }
  }
  // A last line still being written has no newline: re-read it next time.
  entry.offset = Math.min(consumed, stat.size);
}

// Rescans what changed. Safe to call often: concurrent calls share one scan.
function refresh() {
  if (scanning) return scanning;
  scanning = (async () => {
    const c = loadCache();
    const seen = new Set();
    let dirs = [];
    try { dirs = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true }).filter(d => d.isDirectory()); } catch {}
    for (const d of dirs) {
      const dir = path.join(PROJECTS_DIR, d.name);
      let files = [];
      try { files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')); } catch { continue; }
      for (const f of files) {
        const full = path.join(dir, f);
        seen.add(full);
        let stat; try { stat = fs.statSync(full); } catch { continue; }
        let entry = c.files[full];
        if (entry && entry.mtime === stat.mtimeMs && entry.size === stat.size) continue;
        if (!entry || stat.size < (entry.offset || 0)) entry = c.files[full] = { offset: 0, days: {} };
        try { await scanFile(full, stat, entry); } catch {}
        entry.mtime = stat.mtimeMs; entry.size = stat.size;
      }
    }
    // Transcripts deleted by Claude Code cleanup keep counting: their history is still yours.
    for (const k of Object.keys(c.files)) if (!seen.has(k)) c.files[k].gone = true;
    saveCache();
  })().finally(() => { scanning = null; });
  return scanning;
}

// projectNameOf(cwd) -> display name (git root folder name).
function aggregate(projectNameOf) {
  const c = loadCache();
  const now = Date.now();
  const today = dayKey(now);
  const weekKeys = new Set(Array.from({ length: 7 }, (_, i) => dayKey(now - i * 86400e3)));
  const out = {
    today: { ms: 0, prompts: 0, edits: 0, tools: 0 }, week: { ms: 0, prompts: 0, edits: 0, tools: 0 },
    total: { ms: 0, prompts: 0, edits: 0, tools: 0 }, sessions: 0, sessionsToday: 0,
    days: {}, projects: {}, streak: 0,
  };
  for (const e of Object.values(c.files)) {
    out.sessions++;
    if (e.lastTs && dayKey(e.lastTs) === today) out.sessionsToday++;
    const name = e.cwd ? projectNameOf(e.cwd) : '?';
    const p = out.projects[name] || (out.projects[name] = { name, today: 0, week: 0, total: 0, edits: 0, last: 0 });
    p.last = Math.max(p.last, e.lastTs || 0);
    for (const [k, d] of Object.entries(e.days || {})) {
      const day = out.days[k] || (out.days[k] = { ms: 0, prompts: 0, edits: 0, tools: 0 });
      for (const f of ['ms', 'prompts', 'edits', 'tools']) {
        day[f] += d[f]; out.total[f] += d[f];
        if (k === today) out.today[f] += d[f];
        if (weekKeys.has(k)) out.week[f] += d[f];
      }
      p.total += d.ms; p.edits += d.edits;
      if (k === today) p.today += d.ms;
      if (weekKeys.has(k)) p.week += d.ms;
    }
  }
  // Streak: consecutive days with activity, ending today (or yesterday if nothing yet today).
  let t = now;
  if (!(out.days[today]?.ms > 0)) t -= 86400e3;
  while (out.days[dayKey(t)]?.ms > 0) { out.streak++; t -= 86400e3; }
  return out;
}

function fmtDuration(ms, lang = 'fr') {
  const m = Math.round(ms / 60000);
  if (m < 1) return '';
  if (m < 60) return lang === 'en' ? `${m}m` : `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (lang === 'en') return r ? `${h}h ${r}m` : `${h}h`;
  return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
}

module.exports = { refresh, aggregate, fmtDuration, dayKey };
