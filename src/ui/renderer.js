'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
let S = null;
const TITLES = { card: 'Carte Discord', presence: 'Présence', stats: 'Statistiques', sessions: 'Sessions', settings: 'Réglages', discord: 'Discord', claude: 'Claude Code' };
const STATUS = {
  working: ['Au travail', 'Claude modifie ton code en ce moment.'],
  thinking: ['Réfléchit', 'Claude prépare sa réponse.'],
  waiting: ['En attente de toi', 'Claude demande une autorisation.'],
  compacting: ['Compacte le contexte', 'Claude résume la conversation.'],
  idle: ['Inactif', 'La session est ouverte, Claude attend ta prochaine demande.'],
  chatting: ['Discute avec Claude', "Tu es dans l'app Claude ou sur claude.ai."],
};
const STATUS_LABEL = { working: 'Au travail', thinking: 'Réfléchit', idle: 'Inactif', waiting: 'En attente', compacting: 'Compacte', chatting: 'Discute' };

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 1800);
}
function fmtElapsed(start) {
  const s = Math.max(0, Math.floor((Date.now() - start) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
  const p = n => String(n).padStart(2, '0');
  return `${h ? p(h) + ':' : ''}${p(m)}:${p(sec)} écoulées`;
}
function fmtDur(ms) {
  const m = Math.round((ms || 0) / 60000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
}
function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  if (m < 60 * 24) return `il y a ${Math.floor(m / 60)} h ${m % 60} min`;
  return `il y a ${Math.round(m / 1440)} j`;
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ------------------------------------------------ navigation & window
let page = 'presence';
$$('.nav-item').forEach(b => b.addEventListener('click', () => {
  page = b.dataset.page;
  $$('.nav-item').forEach(x => x.classList.toggle('active', x === b));
  $$('.page').forEach(p => p.classList.toggle('active', p.id === `page-${page}`));
  $('#pageTitle').textContent = TITLES[page];
  if (page === 'stats') loadStats();
}));
$$('[data-win]').forEach(b => b.addEventListener('click', () => window.rpc.win(b.dataset.win)));
$('#quitBtn').addEventListener('click', () => window.rpc.win('quit'));
window.addEventListener('blur', () => document.body.classList.add('blurred'));
window.addEventListener('focus', () => document.body.classList.remove('blurred'));
$('.titlebar').addEventListener('dblclick', () => window.rpc.win('zoom'));

// ------------------------------------------------ controls
$$('[data-cfg]').forEach(i => i.addEventListener('change', async () => {
  await window.rpc.setConfig({ [i.dataset.cfg]: i.checked });
}));
$('#autostart').addEventListener('change', e => window.rpc.setAutostart(e.target.checked));
$$('#langSeg button').forEach(b => b.addEventListener('click', () => window.rpc.setConfig({ lang: b.dataset.lang })));
$$('#pauseSeg button').forEach(b => b.addEventListener('click', () => {
  const v = Number(b.dataset.pause);
  window.rpc.pause(v === -1 ? 60 * 24 * 365 : v);
  toast(v === 0 ? 'Présence en direct' : v === -1 ? 'Présence en pause' : `Pause ${b.textContent}`);
}));
$$('[data-step]').forEach(b => b.addEventListener('click', () => {
  const v = Math.min(240, Math.max(5, (S?.config.idleTimeoutMinutes || 45) + Number(b.dataset.step)));
  window.rpc.setConfig({ idleTimeoutMinutes: v });
}));
$('#privateProjects').addEventListener('change', e => {
  window.rpc.setConfig({ privateProjects: e.target.value.split(',').map(s => s.trim()).filter(Boolean) });
  toast('Projets privés enregistrés');
});
$('#saveClientId').addEventListener('click', () => {
  const v = $('#clientId').value.trim();
  if (!/^\d{17,21}$/.test(v)) { toast('Application ID invalide'); return; }
  window.rpc.setConfig({ clientId: v }); toast('Reconnexion à Discord…');
});
$('#openPortal').addEventListener('click', e => { e.preventDefault(); window.rpc.open('devportal'); });
$('#installHooks').addEventListener('click', async () => { await window.rpc.installHooks(); toast('Hooks réinstallés'); });
$('#uninstallHooks').addEventListener('click', async () => { await window.rpc.uninstallHooks(); toast('Hooks retirés'); });
$$('[data-open]').forEach(b => b.addEventListener('click', () => window.rpc.open(b.dataset.open)));

// ------------------------------------------------ hotkey recorder
const isMac = navigator.platform.startsWith('Mac');
function prettyAcc(acc) {
  if (!acc) return '';
  return acc.replace(/CommandOrControl|CmdOrCtrl/g, isMac ? '⌘' : 'Ctrl').replace(/Command/g, '⌘').replace(/Alt/g, isMac ? '⌥' : 'Alt')
    .replace(/Shift/g, isMac ? '⇧' : 'Shift').replace(/\+/g, ' + ');
}
function keyName(e) {
  const c = e.code;
  if (/^Key[A-Z]$/.test(c)) return c.slice(3);
  if (/^Digit\d$/.test(c)) return c.slice(5);
  if (/^F\d{1,2}$/.test(c)) return c;
  if (/^Numpad\d$/.test(c)) return 'num' + c.slice(6);
  const map = { Space: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End',
    PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', Delete: 'Delete', Backquote: '`', Minus: '-', Equal: '=', Pause: 'Pause' };
  return map[c] || null;
}
const hk = $('#hotkey');
hk.addEventListener('focus', () => { hk.classList.add('rec'); hk.value = 'Appuie sur les touches…'; });
hk.addEventListener('blur', () => { hk.classList.remove('rec'); hk.value = prettyAcc(S?.config.hotkey) || 'Aucun'; });
hk.addEventListener('keydown', e => {
  e.preventDefault();
  if (e.key === 'Escape') { hk.blur(); return; }
  const mods = [];
  if (e.ctrlKey) mods.push(isMac ? 'Control' : 'CommandOrControl');
  if (e.metaKey) mods.push(isMac ? 'CommandOrControl' : 'Super');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  const k = keyName(e);
  if (!k) { hk.value = prettyAcc(mods.join('+')) + ' + …'; return; }
  if (!mods.length && !/^F\d/.test(k)) { hk.value = 'Ajoute Ctrl, Alt ou Shift'; return; }
  const acc = [...mods, k].join('+');
  window.rpc.setConfig({ hotkey: acc });
  toast(`Raccourci : ${prettyAcc(acc)}`);
  hk.blur();
});
$('#hotkeyClear').addEventListener('click', () => { window.rpc.setConfig({ hotkey: '' }); toast('Raccourci retiré'); });

// ------------------------------------------------ updates
$('#updCheck').addEventListener('click', async () => { await window.rpc.update('check'); toast('Recherche de mise à jour…'); });
$('#updInstall').addEventListener('click', () => window.rpc.update('install'));
function updateText(u) {
  switch (u?.status) {
    case 'dev': return "Version de développement : pas de mise à jour automatique.";
    case 'checking': return 'Recherche en cours…';
    case 'downloading': return `Téléchargement de la ${u.version || 'nouvelle version'}… ${u.percent || 0} %`;
    case 'downloaded': return `La ${u.version} est prête : elle s'installera au prochain redémarrage de l'app.`;
    case 'latest': return `À jour${u.checkedAt ? ` · vérifié ${ago(u.checkedAt)}` : ''}.`;
    case 'error': return `Impossible de vérifier : ${u.error || 'erreur inconnue'}`;
    default: return 'Vérification automatique toutes les 4 heures.';
  }
}

// ------------------------------------------------ render
function render(s) {
  if (!s) return;
  S = s;
  const c = s.config;
  $('#ver').textContent = `v${s.version}`;

  // account
  const d = s.discord;
  $('#meName').textContent = d.user ? d.user.name : 'Discord';
  $('#meSub').textContent = d.ready ? `@${d.user?.username || 'connecté'}` : 'Discord introuvable';
  $('#meDot').className = 'dot ' + (d.ready ? 'ok' : 'err');
  const av = $('#avatar');
  const avUrl = d.user?.avatar ? `https://cdn.discordapp.com/avatars/${d.user.id}/${d.user.avatar}.png?size=64` : null;
  if (avUrl && av.dataset.url !== avUrl) { av.dataset.url = avUrl; av.replaceChildren(Object.assign(new Image(), { src: avUrl })); }
  $('#discordBadge').textContent = d.ready ? `Connecté · @${d.user?.username}` : (d.error ? d.error : 'Discord fermé');
  $('#discordBadge').className = 'badge ' + (d.ready ? 'ok' : 'err');

  // pause segmented
  const remaining = s.pausedUntil ? s.pausedUntil - Date.now() : 0;
  const pIdx = !s.paused ? '0' : remaining > 1e8 ? '-1' : remaining > 31 * 60e3 ? '120' : '30';
  $$('#pauseSeg button').forEach(b => b.classList.toggle('on', b.dataset.pause === pIdx));

  // preview card
  const a = s.activity;
  const st = s.current?.status || 'idle';
  $('.dcard').classList.toggle('off', !a || s.paused);
  $('#pvDetails').textContent = a ? a.details : 'Aucune session';
  $('#pvState').textContent = a ? (a.state || '') : 'Ouvre Claude Code pour commencer';
  $('#pvElapsed').dataset.start = a?.timestamps?.start || '';
  setImg($('#pvLarge'), a?.assets?.large_image || META?.images.large);
  setImg($('#pvSmall'), a ? a.assets?.small_image : '');
  $('#pvHead').textContent = TYPE_HEAD[a?.type ?? c.activityType] || TYPE_HEAD[0];
  $$('[data-appname]').forEach(e => { e.textContent = s.appName || 'Claude Code'; });
  const btn = a?.buttons?.[0];
  $('#pvButton').hidden = !btn;
  if (btn) { $('#pvButton').textContent = btn.label; $('#pvButton').href = btn.url; $('#pvButton').target = '_blank'; }

  // big status
  const pulse = $('#bigStatus .pulse');
  let title, sub;
  if (!d.ready) { title = 'Discord introuvable'; sub = "Ouvre l'application Discord sur cet ordinateur (pas la version web)."; pulse.className = 'pulse err'; }
  else if (s.paused) { title = 'En pause'; sub = 'Ta présence est masquée sur Discord.' + (c.hotkey ? ` ${prettyAcc(c.hotkey)} pour reprendre.` : ''); pulse.className = 'pulse warn'; }
  else if (!a) { title = 'En attente'; sub = 'Lance Claude Code pour afficher ta présence.'; pulse.className = 'pulse'; }
  else if (s.pinned) { title = 'Statut fixe'; sub = `Discord affiche toujours « ${STATUS[s.pinned][0]} ». Change-le dans Carte Discord.`; pulse.className = 'pulse live'; }
  else { [title, sub] = STATUS[st] || STATUS.idle; pulse.className = 'pulse live'; }
  $('#bigTitle').textContent = title; $('#bigSub').textContent = sub;
  $('#stSessions').textContent = s.sessions.length;
  $('#stTools').textContent = s.sessions.reduce((n, x) => n + (x.toolCount || 0), 0);
  $('#stEdits').textContent = s.sessions.reduce((n, x) => n + (x.editCount || 0), 0);

  // settings
  $$('[data-cfg]').forEach(i => { i.checked = !!c[i.dataset.cfg]; });
  $('#autostart').checked = !!s.autostart;
  $$('#langSeg button').forEach(b => b.classList.toggle('on', b.dataset.lang === c.lang));
  $('#idleVal').textContent = c.idleTimeoutMinutes;
  if (document.activeElement !== $('#privateProjects')) $('#privateProjects').value = (c.privateProjects || []).join(', ');
  if (document.activeElement !== $('#clientId')) $('#clientId').value = c.clientId;
  if (document.activeElement !== hk) hk.value = prettyAcc(c.hotkey) || 'Aucun';
  $('#hotkeySub').textContent = c.hotkey && s.hotkey && s.hotkey.accelerator === c.hotkey && !s.hotkey.ok
    ? 'Ce raccourci est déjà pris par une autre app : choisis-en un autre.'
    : 'Met en pause ou relance ta présence, même quand la fenêtre est fermée.';
  $('#osName').textContent = s.platform === 'darwin' ? 'du Mac' : s.platform === 'win32' ? 'de Windows' : 'de la session';
  $('#detectGroup').hidden = $('#detectTitle').hidden = s.platform !== 'win32';
  $('#updVer').textContent = s.version;
  $('#updSub').textContent = updateText(s.update);
  $('#updInstall').hidden = s.update?.status !== 'downloaded';
  $('#updCheck').hidden = s.update?.status === 'dev';

  // hooks
  const h = s.hooks;
  $('#hooksBadge').textContent = h.installed ? 'Installés' : h.count ? 'Incomplets' : 'Absents';
  $('#hooksBadge').className = 'badge ' + (h.installed ? 'ok' : 'err');
  $('#hooksSub').textContent = h.error ? `settings.json illisible : ${h.error}` : `${h.count}/${h.total} événements reliés à cette app`;
  $('#otherRpc').hidden = !h.otherRpc;

  // sessions
  const list = $('#sessionList');
  list.replaceChildren();
  if (!s.sessions.length) list.append(el('div', 'empty', 'Aucune session Claude Code ouverte.'));
  s.sessions.forEach((x, i) => {
    const row = el('div', 'row sess');
    const ico = el('div', 'sess-ico', (x.project || '?')[0].toUpperCase());
    const main = el('div', 'sess-main');
    main.append(el('div', 'sess-name', x.project + (x.branch ? `  ·  ${x.branch}` : '')));
    main.append(el('div', 'sess-sub', [x.model, `${x.prompts || 0} demandes`, `${x.toolCount || 0} outils`, `actif ${ago(x.updatedAt)}`].filter(Boolean).join(' · ')));
    const onDiscord = i === 0 && s.current?.status !== 'chatting';
    const badge = el('div', 'badge' + (onDiscord ? ' ok' : ''), onDiscord ? 'Sur Discord' : (STATUS[x.status] || STATUS.idle)[0]);
    row.append(ico, main, badge);
    list.append(row);
  });

  renderEditor(false);
  renderScopeOptions();
  renderProfiles();
}

setInterval(() => {
  const e = $('#pvElapsed'); const start = Number(e.dataset.start);
  e.textContent = start && S?.config.showElapsed ? fmtElapsed(start) : '';
}, 1000);

window.rpc.onState(render);
window.rpc.getState().then(render);

// ------------------------------------------------ statistics
async function loadStats() {
  const st = await window.rpc.stats();
  if (!st) return;
  $('#sToday').textContent = fmtDur(st.today.ms);
  $('#sTodaySub').textContent = `${st.today.prompts} demandes · ${st.today.edits} modifs`;
  $('#sWeek').textContent = fmtDur(st.week.ms);
  $('#sWeekSub').textContent = `${st.week.prompts} demandes · ${st.week.edits} modifs`;
  $('#sTotal').textContent = fmtDur(st.total.ms);
  $('#sTotalSub').textContent = `${st.sessions} sessions · ${st.total.edits} modifs`;
  $('#sStreak').textContent = st.streak;

  const bars = $('#bars'); bars.replaceChildren();
  const days = Array.from({ length: 14 }, (_, i) => Date.now() - (13 - i) * 86400e3);
  const max = Math.max(1, ...days.map(t => st.days[dayKey(t)]?.ms || 0));
  const WD = ['di', 'lu', 'ma', 'me', 'je', 've', 'sa'];
  days.forEach((t, i) => {
    const ms = st.days[dayKey(t)]?.ms || 0;
    const b = el('div', 'bar' + (i === 13 ? ' today' : '') + (ms ? '' : ' zero'));
    const fill = el('i'); fill.style.height = `${Math.max(2, (ms / max) * 100)}%`;
    const d = st.days[dayKey(t)];
    b.title = `${new Date(t).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} : ${fmtDur(ms)}${d ? ` · ${d.prompts} demandes` : ''}`;
    b.append(fill, el('span', null, i === 13 ? 'auj.' : WD[new Date(t).getDay()]));
    bars.append(b);
  });

  const wrap = $('#projStats'); wrap.replaceChildren();
  const projects = Object.values(st.projects).filter(p => p.name !== '?' && p.total > 0).sort((a, b) => b.week - a.week || b.total - a.total).slice(0, 10);
  if (!projects.length) wrap.append(el('div', 'empty', 'Pas encore de session Claude Code sur cet ordinateur.'));
  const top = Math.max(1, ...projects.map(p => p.total));
  for (const p of projects) {
    const row = el('div', 'row sess');
    const alias = S?.config.projects?.[p.name]?.alias;
    const main = el('div', 'sess-main');
    main.append(el('div', 'sess-name', alias ? `${alias}  (${p.name})` : p.name));
    main.append(el('div', 'sess-sub', `${p.edits} modifications · ${p.last ? ago(p.last) : ''}`));
    const bar = el('div', 'pbar'); const f = el('i'); f.style.width = `${(p.total / top) * 100}%`; bar.append(f); main.append(bar);
    const time = el('div', 'proj-time', fmtDur(p.total)); time.append(el('small', null, p.week ? `${fmtDur(p.week)} cette semaine` : 'rien cette semaine'));
    row.append(el('div', 'sess-ico', p.name[0].toUpperCase()), main, time);
    wrap.append(row);
  }
}
setInterval(() => { if (page === 'stats') loadStats(); }, 60e3);

// ------------------------------------------------ card editor
let META = null;
let edStatus = 'working';
let edFrame = 0;
let scope = '';           // '' = shared card, otherwise a project name
let lastField = null;
let pendingPatch = {};
let saveTimer = null;
const TYPE_HEAD = { 0: 'Joue à', 2: 'Écoute', 3: 'Regarde', 5: 'Participe à' };
const IMG_ROWS = [['large', 'Grande image', false], ['working', 'Au travail', true], ['thinking', 'Réfléchit', true],
  ['idle', 'Inactif', true], ['waiting', 'En attente', true], ['compacting', 'Compacte', true], ['chatting', 'Discute', true]];

// Shows an image when it is an https URL. Asset keys cannot be previewed here.
function setImg(img, src) {
  const isLarge = img.id === 'pvLarge' || img.id === 'edLarge';
  if (src && /^https?:/i.test(src)) { if (baseSrc(img) !== src) img.src = src; img.hidden = false; }
  else if (isLarge) { img.src = '../../build/icon.png'; img.hidden = false; }
  else { img.removeAttribute('src'); img.hidden = true; }
}
function defaults() { return META.defaults[S?.config.lang] || META.defaults.fr; }
function deepMergeLocal(a, b) {
  const o = { ...a };
  for (const [k, v] of Object.entries(b || {})) o[k] = v && typeof v === 'object' && !Array.isArray(v) && a && a[k] && typeof a[k] === 'object' ? deepMergeLocal(a[k], v) : v;
  return o;
}
// Values stored at the level being edited (shared card or one project).
function own() { return scope ? (S.config.projects?.[scope] || {}) : S.config; }
// What the shared card shows for a key, used as placeholder when editing a project.
function scoped(patch) { return scope ? { projects: { [scope]: patch } } : patch; }
function saveSoon(patch) {
  clearTimeout(saveTimer);
  pendingPatch = deepMergeLocal(pendingPatch, patch);
  saveTimer = setTimeout(async () => {
    const p = pendingPatch; pendingPatch = {};
    await window.rpc.setConfig(p);
    toast(scope ? `Enregistré pour ${scope}` : 'Enregistré');
    refreshPreview();
  }, 350);
}

async function refreshPreview() {
  if (!META) return;
  const a = await window.rpc.preview(edStatus, edFrame, scope || undefined);
  if (!a) return;
  $('#edDetails').textContent = a.details;
  $('#edState').textContent = a.state || '';
  $('#edElapsed').hidden = !a.timestamps;
  setImg($('#edLarge'), a.assets?.large_image);
  setImg($('#edSmall'), a.assets?.small_image);
  $('#edHead').textContent = TYPE_HEAD[a.type ?? 0] || TYPE_HEAD[0];
  const wrap = $('#edButtons'); wrap.replaceChildren();
  for (const b of a.buttons || []) { const e = el('a', 'dbutton', b.label); e.href = b.url; e.target = '_blank'; wrap.append(e); }
  const n = framesData().length + 1;
  const frameTxt = n > 1 ? ` Texte ${edFrame + 1} sur ${n}.` : '';
  $('#edSampleHint').textContent = (edStatus === 'chatting' ? 'Aperçu quand tu discutes avec Claude.'
    : S?.current ? 'Aperçu avec ta session en cours.' : 'Aperçu avec un exemple (aucune session ouverte).') + frameTxt;
}

// Extra rotating texts for the edited status: own value, else the shared card's, else the defaults.
let framesOverride = null;
function framesData() {
  if (framesOverride) return framesOverride;
  const o = own().templates?.[edStatus]?.extra;
  if (Array.isArray(o)) return o;
  if (scope) { const g = S.config.templates?.[edStatus]?.extra; if (Array.isArray(g)) return g; }
  return defaults()[edStatus]?.extra || [];
}
function collectFrames() {
  return $$('#extraFrames .frame').map(f => ({
    details: f.querySelector('[data-x="details"]').value,
    state: f.querySelector('[data-x="state"]').value,
  }));
}
function saveFrames(list) { saveSoon(scoped({ templates: { [edStatus]: { extra: list } } })); }
function renderFrames() {
  const box = $('#extraFrames'); box.replaceChildren();
  framesData().forEach((fr, i) => {
    const n = i + 1;
    const f = el('div', 'frame');
    const head = el('div', 'row frame-head'); head.dataset.frame = n;
    const txt = el('div', 'row-text'); txt.append(el('div', null, `Texte ${n + 1}`));
    const acts = el('div', 'inline');
    const show = el('button', 'btn', 'Aperçu'); show.dataset.showFrame = n;
    const del = el('button', 'btn icon danger', '✕'); del.title = 'Retirer ce texte';
    del.addEventListener('click', () => {
      const list = collectFrames(); list.splice(i, 1);
      if (edFrame >= n) edFrame = Math.max(0, edFrame - 1);
      saveFrames(list); renderFramesLater(list);
    });
    acts.append(show, del); head.append(txt, acts);
    f.append(head);
    for (const [k, label] of [['details', 'Ligne 1'], ['state', 'Ligne 2']]) {
      const r = el('div', 'row col'); const t = el('div', 'row-text'); t.append(el('div', null, label));
      const inp = el('input', 'field'); inp.dataset.x = k; inp.spellcheck = false; inp.value = fr[k] || '';
      inp.addEventListener('focus', () => { lastField = inp; selectFrame(n); });
      inp.addEventListener('input', () => saveFrames(collectFrames()));
      r.append(t, inp); f.append(r);
    }
    box.append(f);
  });
  $$('[data-show-frame]').forEach(b => { b.onclick = () => selectFrame(Number(b.dataset.showFrame)); });
  markFrame();
}
// Renders from a list not yet saved (the state update arrives a bit later).
function renderFramesLater(list) {
  framesOverride = list;
  renderFrames();
  framesOverride = null;
  refreshPreview();
}
function markFrame() { $$('.frame-head').forEach(h => h.classList.toggle('on', Number(h.dataset.frame) === edFrame)); }
function selectFrame(n) { if (edFrame === n) return; edFrame = n; markFrame(); refreshPreview(); }

function renderEditor(force) {
  if (!META || !S) return;
  const c = S.config, o = own(), d = defaults();
  const busy = i => document.activeElement === i && !force;
  const g = (k, sub) => sub ? c.templates?.[sub]?.[k] : c[k];
  $$('[data-tpl]').forEach(i => {
    const k = i.dataset.tpl;
    i.placeholder = (scope && g(k, edStatus)) || d[edStatus][k];
    if (!busy(i)) i.value = o.templates?.[edStatus]?.[k] || '';
  });
  $$('[data-glob]').forEach(i => {
    const k = i.dataset.glob;
    i.placeholder = (scope && c[k]) || d[k];
    if (!busy(i)) i.value = o[k] || '';
  });
  $$('[data-btn]').forEach(i => {
    const n = i.dataset.btn, k = i.dataset.key;
    if (scope) i.placeholder = c.buttons?.[n]?.[k] || (k === 'url' ? 'https://…' : 'Texte');
    if (!busy(i)) i.value = o.buttons?.[n]?.[k] || '';
  });
  $$('[data-imgkey]').forEach(i => {
    const key = i.dataset.imgkey;
    i.placeholder = (scope && c.images?.[key]) || 'Image par défaut';
    if (!busy(i)) i.value = o.images?.[key] || '';
    const v = o.images?.[key] || c.images?.[key] || META.images[key];
    const th = i.parentElement.querySelector('.thumb');
    if (/^https?:/i.test(v)) { if (baseSrc(th) !== v) th.src = v; } else th.removeAttribute('src');
  });
  const typ = o.activityType ?? c.activityType ?? 0, disp = o.statusDisplay ?? c.statusDisplay ?? 0;
  $$('#typeSeg button').forEach(b => b.classList.toggle('on', Number(b.dataset.type) === Number(typ)));
  $$('#displaySeg button').forEach(b => b.classList.toggle('on', Number(b.dataset.display) === Number(disp)));
  $('#rotVal').textContent = c.rotationSeconds || 20;

  // project group
  $('#projGroup').hidden = !scope;
  if (scope) {
    $('#projName2').textContent = scope;
    if (!busy($('#projAlias'))) $('#projAlias').value = o.alias || '';
    $('#projAlias').placeholder = scope;
    $('#projHidden').checked = !!o.hidden;
  }
  if (force || !framesDone) { framesDone = true; renderFrames(); }
}
let framesDone = false;

function selectStatus(st) {
  edStatus = st; edFrame = 0;
  $$('#edStatusSeg button').forEach(b => b.classList.toggle('on', b.dataset.status === st));
  $('#edStatusName').textContent = $('#edStatusName2').textContent = STATUS_LABEL[st];
  renderEditor(true); refreshPreview();
}

// ---- scope (shared card or one project)
let scopeKey = '';
function renderScopeOptions() {
  const sel = $('#scopeSel');
  const own = S.config.projects || {};
  const names = [...new Set([...(S.projects || []), ...Object.keys(own).filter(k => own[k])])];
  if (scope && !names.includes(scope)) names.unshift(scope);
  const key = JSON.stringify([names, Object.keys(own).filter(k => own[k]), scope]);
  if (key === scopeKey) return;
  scopeKey = key;
  sel.replaceChildren();
  sel.append(new Option('Tous les projets', ''));
  for (const n of names) sel.append(new Option(own[n] ? `${n}  ·  personnalisé` : n, n));
  sel.value = scope;
}
$('#scopeSel').addEventListener('change', e => {
  clearTimeout(saveTimer);
  if (Object.keys(pendingPatch).length) { window.rpc.setConfig(pendingPatch); pendingPatch = {}; }
  scope = e.target.value; edFrame = 0; scopeKey = '';
  $('#scopeHint').textContent = scope
    ? `Ce que tu remplis ici ne vaut que pour ${scope}. Un champ vide reprend la carte commune.`
    : 'Réglages communs à tous les projets.';
  renderScopeOptions(); renderEditor(true); refreshPreview();
});
$('#projAlias').addEventListener('input', e => { if (scope) saveSoon(scoped({ alias: e.target.value.trim() })); });
$('#projHidden').addEventListener('change', e => { if (scope) window.rpc.setConfig(scoped({ hidden: e.target.checked })).then(refreshPreview); });
$('#projDelete').addEventListener('click', async () => {
  if (!scope) return;
  const name = scope;
  await window.rpc.setConfig({ projects: { [name]: null } });
  toast(`${name} suit de nouveau la carte commune`);
  setTimeout(() => { scopeKey = ''; renderScopeOptions(); renderEditor(true); refreshPreview(); }, 250);
});

// ---- profiles
let profKey = '';
function renderProfiles() {
  const names = Object.keys(S.config.profiles || {});
  const key = JSON.stringify([names, S.config.activeProfile]);
  if (key === profKey) return;
  profKey = key;
  const box = $('#profileList'); box.replaceChildren();
  for (const n of names) {
    const row = el('div', 'row prof-row');
    const t = el('div', 'row-text'); t.append(el('div', null, n));
    if (S.config.activeProfile === n) t.append(el('small', null, 'Profil actif'));
    const acts = el('div', 'inline');
    const load = el('button', 'btn' + (S.config.activeProfile === n ? '' : ' primary'), 'Charger');
    load.addEventListener('click', async () => {
      await window.rpc.profile('load', n); toast(`Profil « ${n} » chargé`);
      setTimeout(() => { renderEditor(true); refreshPreview(); }, 250);
    });
    const upd = el('button', 'btn', 'Mettre à jour'); upd.title = 'Remplacer ce profil par la carte actuelle';
    upd.addEventListener('click', async () => { await window.rpc.profile('save', n); toast(`Profil « ${n} » mis à jour`); });
    const del = el('button', 'btn icon danger', '✕'); del.title = 'Supprimer ce profil';
    del.addEventListener('click', async () => { await window.rpc.profile('delete', n); toast(`Profil « ${n} » supprimé`); });
    acts.append(load, upd, del); row.append(t, acts); box.append(row);
  }
}
$('#profileSave').addEventListener('click', async () => {
  const n = $('#profileName').value.trim();
  if (!n) { toast('Donne un nom au profil'); $('#profileName').focus(); return; }
  clearTimeout(saveTimer);
  if (Object.keys(pendingPatch).length) { await window.rpc.setConfig(pendingPatch); pendingPatch = {}; }
  await window.rpc.profile('save', n);
  $('#profileName').value = '';
  toast(`Profil « ${n} » enregistré`);
});
$('#profileName').addEventListener('keydown', e => { if (e.key === 'Enter') $('#profileSave').click(); });

async function initEditor() {
  META = await window.rpc.meta();
  const chips = $('#varChips');
  for (const [k, desc] of META.variables) {
    const b = el('button', 'chip', `{${k}}`); b.title = desc;
    b.addEventListener('mousedown', e => e.preventDefault()); // keep the caret in the field
    b.addEventListener('click', () => {
      const f = lastField && document.body.contains(lastField) ? lastField : $('[data-tpl="details"]');
      const s0 = f.selectionStart ?? f.value.length, s1 = f.selectionEnd ?? f.value.length;
      const ins = `{${k}}`;
      f.value = f.value.slice(0, s0) + ins + f.value.slice(s1);
      f.focus(); f.setSelectionRange(s0 + ins.length, s0 + ins.length);
      f.dispatchEvent(new Event('input'));
    });
    chips.append(b);
  }
  const rows = $('#imgRows');
  for (const [key, label, round] of IMG_ROWS) {
    const row = el('div', 'row img-row');
    const txt = el('div', 'row-text'); txt.append(el('div', null, label));
    const th = el('img', 'thumb' + (round ? ' round' : '')); th.alt = '';
    const inp = el('input', 'field mono'); inp.dataset.imgkey = key; inp.spellcheck = false;
    const reset = el('button', 'btn icon', '↺'); reset.title = 'Image par défaut';
    reset.addEventListener('click', () => { inp.value = ''; saveSoon(scoped({ images: { [key]: '' } })); });
    inp.addEventListener('input', () => saveSoon(scoped({ images: { [key]: inp.value.trim() } })));
    row.append(txt, th, inp, reset);
    rows.append(row);
  }
  $$('#edStatusSeg button').forEach(b => b.addEventListener('click', () => selectStatus(b.dataset.status)));
  $$('[data-tpl], [data-glob], [data-btn]').forEach(i => i.addEventListener('focus', () => { lastField = i; }));
  $$('[data-tpl]').forEach(i => i.addEventListener('focus', () => selectFrame(0)));
  $$('[data-tpl]').forEach(i => i.addEventListener('input', () => saveSoon(scoped({ templates: { [edStatus]: { [i.dataset.tpl]: i.value } } }))));
  $$('[data-glob]').forEach(i => i.addEventListener('input', () => saveSoon(scoped({ [i.dataset.glob]: i.value }))));
  $$('[data-reset-tpl]').forEach(b => b.addEventListener('click', () => {
    const i = $(`[data-tpl="${b.dataset.resetTpl}"]`); i.value = ''; i.dispatchEvent(new Event('input'));
  }));
  $$('[data-reset-glob]').forEach(b => b.addEventListener('click', () => {
    const i = $(`[data-glob="${b.dataset.resetGlob}"]`); i.value = ''; i.dispatchEvent(new Event('input'));
  }));
  $$('[data-btn]').forEach(i => i.addEventListener('input', () => {
    const buttons = [0, 1].map(n => ({
      label: $(`[data-btn="${n}"][data-key="label"]`).value.trim(),
      url: $(`[data-btn="${n}"][data-key="url"]`).value.trim(),
    })).filter(b => b.label || b.url);
    saveSoon(scoped({ buttons }));
  }));
  $$('#typeSeg button').forEach(b => b.addEventListener('click', () => saveSoon(scoped({ activityType: Number(b.dataset.type) }))));
  $$('#displaySeg button').forEach(b => b.addEventListener('click', () => saveSoon(scoped({ statusDisplay: Number(b.dataset.display) }))));
  $('#addFrame').addEventListener('click', () => {
    const list = [...collectFrames(), { details: '', state: '' }];
    edFrame = list.length;
    renderFramesLater(list);
    const inputs = $$('#extraFrames .frame:last-child input');
    if (inputs[0]) inputs[0].focus();
    toast('Texte ajouté : remplis la ligne 1 pour qu\'il s\'affiche');
  });
  $$('[data-rot]').forEach(b => b.addEventListener('click', () => {
    const v = Math.min(300, Math.max(10, (S?.config.rotationSeconds || 20) + Number(b.dataset.rot)));
    window.rpc.setConfig({ rotationSeconds: v });
  }));
  $('#resetCard').addEventListener('click', async () => {
    if (scope) {
      const { alias, hidden } = own();
      await window.rpc.setConfig({ projects: { [scope]: null } });
      if (alias || hidden) await window.rpc.setConfig({ projects: { [scope]: { alias, hidden } } });
      toast(`${scope} suit de nouveau la carte commune`);
    } else {
      await window.rpc.setConfig({ templates: {}, largeText: '', smallText: '', githubLabel: '', buttons: [], images: {}, activityType: 0, statusDisplay: 0, rotationSeconds: 20 });
      toast('Carte remise par défaut');
    }
    setTimeout(() => { renderEditor(true); refreshPreview(); }, 250);
  });
  renderEditor(true);
  refreshPreview();
  setInterval(refreshPreview, 4000);
}
initEditor();

// ------------------------------------------------ test on Discord + pin
function renderLive() {
  const live = $('#liveStatus'), btn = $('#testDiscord');
  if (!S) return;
  const pin = $('#pinDiscord');
  pin.textContent = S.pinned === edStatus ? 'Suivre Claude en direct' : 'Garder sur Discord';
  pin.classList.toggle('primary', S.pinned === edStatus);
  if (S.pinned && !S.test) {
    btn.textContent = 'Tester 20 s'; btn.disabled = false;
    live.textContent = `Statut fixe sur Discord : « ${STATUS_LABEL[S.pinned]} »`;
    return;
  }
  if (S.test) {
    const left = Math.max(0, Math.ceil((S.test.until - Date.now()) / 1000));
    btn.textContent = `Test en cours · ${left} s`; btn.disabled = true;
    live.textContent = `Discord affiche « ${STATUS_LABEL[S.test.status]} »`;
  } else {
    btn.textContent = 'Tester 20 s'; btn.disabled = false;
    const cur = S.current?.status;
    live.textContent = !S.discord.ready ? 'Discord introuvable'
      : cur ? `Sur Discord maintenant : « ${STATUS_LABEL[cur] || cur} »` : 'Aucune session sur Discord';
  }
}
$('#testDiscord').addEventListener('click', async () => {
  await window.rpc.testStatus(edStatus);
  toast(`« ${STATUS_LABEL[edStatus]} » affiché sur Discord pendant 20 s`);
});
$('#pinDiscord').addEventListener('click', async () => {
  if (S?.pinned === edStatus) {
    await window.rpc.setConfig({ pinnedStatus: null });
    toast('Discord suit de nouveau Claude en direct');
  } else {
    await window.rpc.setConfig({ pinnedStatus: edStatus });
    toast(`« ${STATUS_LABEL[edStatus]} » reste sur Discord`);
  }
});
window.rpc.onState(renderLive);
setInterval(renderLive, 1000);

// Images that failed to load (often right after the computer starts, before the network is up)
// are retried every 10 s.
document.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !/^https?:/i.test(img.src)) return;
  const tries = Number(img.dataset.tries || 0);
  if (tries > 30) return;
  img.dataset.tries = tries + 1;
  const base = img.src.replace(/[?&]retry=\d+$/, '');
  setTimeout(() => { if (img.src.startsWith(base)) img.src = `${base}${base.includes('?') ? '&' : '?'}retry=${Date.now()}`; }, 10000);
}, true);

function baseSrc(img) { return (img.getAttribute('src') || '').replace(/[?&]retry=\d+$/, ''); }
