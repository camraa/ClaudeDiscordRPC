'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
let S = null;
const TITLES = { card: 'Carte Discord', presence: 'Présence', sessions: 'Sessions', settings: 'Réglages', discord: 'Discord', claude: 'Claude Code' };
const STATUS = {
  working: ['Au travail', 'Claude modifie ton code en ce moment.'],
  thinking: ['Réfléchit', 'Claude prépare sa réponse.'],
  waiting: ['En attente de toi', 'Claude demande une autorisation.'],
  compacting: ['Compacte le contexte', 'Claude résume la conversation.'],
  idle: ['Inactif', 'La session est ouverte, Claude attend ta prochaine demande.'],
};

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
function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  return `il y a ${Math.floor(m / 60)} h ${m % 60} min`;
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

// ------------------------------------------------ navigation & window
$$('.nav-item').forEach(b => b.addEventListener('click', () => {
  $$('.nav-item').forEach(x => x.classList.toggle('active', x === b));
  $$('.page').forEach(p => p.classList.toggle('active', p.id === `page-${b.dataset.page}`));
  $('#pageTitle').textContent = TITLES[b.dataset.page];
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
  $('#pvState').textContent = a ? a.state : 'Ouvre Claude Code pour commencer';
  $('#pvElapsed').dataset.start = a?.timestamps?.start || '';
  setImg($('#pvLarge'), a?.assets?.large_image || META?.images.large);
  setImg($('#pvSmall'), a ? a.assets?.small_image : '');
  $('#pvHead').textContent = TYPE_HEAD[c.activityType] || TYPE_HEAD[0];
  $$('[data-appname]').forEach(e => { e.textContent = s.appName || 'Claude Code'; });
  renderEditor(false);
  const btn = a?.buttons?.[0];
  $('#pvButton').hidden = !btn;
  if (btn) { $('#pvButton').textContent = btn.label; $('#pvButton').href = btn.url; $('#pvButton').target = '_blank'; }

  // big status
  const pulse = $('#bigStatus .pulse');
  let title, sub;
  if (!d.ready) { title = 'Discord introuvable'; sub = "Ouvre l'application Discord sur ce PC (pas la version web)."; pulse.className = 'pulse err'; }
  else if (s.paused) { title = 'En pause'; sub = 'Ta présence est masquée sur Discord.'; pulse.className = 'pulse warn'; }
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
    const badge = el('div', 'badge' + (i === 0 ? ' ok' : ''), i === 0 ? 'Sur Discord' : (STATUS[x.status] || STATUS.idle)[0]);
    row.append(ico, main, badge);
    list.append(row);
  });
}

setInterval(() => {
  const e = $('#pvElapsed'); const start = Number(e.dataset.start);
  e.textContent = start && S?.config.showElapsed ? fmtElapsed(start) : '';
}, 1000);

window.rpc.onState(render);
window.rpc.getState().then(render);

// ------------------------------------------------ card editor
let META = null;
let edStatus = 'working';
let lastField = null;
let pendingPatch = {};
let saveTimer = null;
const TYPE_HEAD = { 0: 'Joue à', 2: 'Écoute', 3: 'Regarde', 5: 'Participe à' };
const STATUS_NAMES = { working: 'Au travail', thinking: 'Réfléchit', idle: 'Inactif', waiting: 'En attente', compacting: 'Compacte' };
const IMG_ROWS = [['large', 'Grande image', false], ['working', 'Au travail', true], ['thinking', 'Réfléchit', true],
  ['idle', 'Inactif', true], ['waiting', 'En attente', true], ['compacting', 'Compacte', true]];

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
  for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === 'object' && !Array.isArray(v) && a[k] ? deepMergeLocal(a[k], v) : v;
  return o;
}
function saveSoon(patch) {
  clearTimeout(saveTimer);
  pendingPatch = deepMergeLocal(pendingPatch, patch);
  saveTimer = setTimeout(async () => {
    const p = pendingPatch; pendingPatch = {};
    await window.rpc.setConfig(p);
    toast('Enregistré');
    refreshPreview();
  }, 350);
}

async function refreshPreview() {
  if (!META) return;
  const a = await window.rpc.preview(edStatus);
  $('#edDetails').textContent = a.details;
  $('#edState').textContent = a.state;
  $('#edElapsed').hidden = !a.timestamps;
  setImg($('#edLarge'), a.assets?.large_image);
  setImg($('#edSmall'), a.assets?.small_image);
  $('#edHead').textContent = TYPE_HEAD[a.type ?? 0] || TYPE_HEAD[0];
  const wrap = $('#edButtons'); wrap.replaceChildren();
  for (const b of a.buttons || []) { const e = el('a', 'dbutton', b.label); e.href = b.url; e.target = '_blank'; wrap.append(e); }
  $('#edSampleHint').textContent = S?.current ? 'Aperçu avec ta session en cours.' : 'Aperçu avec un exemple (aucune session ouverte).';
}

function renderEditor(force) {
  if (!META || !S) return;
  const c = S.config, d = defaults();
  const busy = i => document.activeElement === i && !force;
  $$('[data-tpl]').forEach(i => { i.placeholder = d[edStatus][i.dataset.tpl]; if (!busy(i)) i.value = c.templates?.[edStatus]?.[i.dataset.tpl] || ''; });
  $$('[data-glob]').forEach(i => { i.placeholder = d[i.dataset.glob]; if (!busy(i)) i.value = c[i.dataset.glob] || ''; });
  $$('[data-btn]').forEach(i => { if (!busy(i)) i.value = c.buttons?.[i.dataset.btn]?.[i.dataset.key] || ''; });
  $$('[data-imgkey]').forEach(i => {
    const key = i.dataset.imgkey;
    i.placeholder = 'Image par défaut';
    if (!busy(i)) i.value = c.images?.[key] || '';
    const v = c.images?.[key] || META.images[key];
    const th = i.parentElement.querySelector('.thumb');
    if (/^https?:/i.test(v)) { if (baseSrc(th) !== v) th.src = v; } else th.removeAttribute('src');
  });
  $$('#typeSeg button').forEach(b => b.classList.toggle('on', Number(b.dataset.type) === Number(c.activityType || 0)));
  $$('#displaySeg button').forEach(b => b.classList.toggle('on', Number(b.dataset.display) === Number(c.statusDisplay || 0)));
}

function selectStatus(st) {
  edStatus = st;
  $$('#edStatusSeg button').forEach(b => b.classList.toggle('on', b.dataset.status === st));
  $('#edStatusName').textContent = $('#edStatusName2').textContent = STATUS_NAMES[st];
  renderEditor(true); refreshPreview();
}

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
    reset.addEventListener('click', () => { inp.value = ''; saveSoon({ images: { [key]: '' } }); });
    inp.addEventListener('input', () => saveSoon({ images: { [key]: inp.value.trim() } }));
    row.append(txt, th, inp, reset);
    rows.append(row);
  }
  $$('#edStatusSeg button').forEach(b => b.addEventListener('click', () => selectStatus(b.dataset.status)));
  $$('[data-tpl], [data-glob], [data-btn]').forEach(i => i.addEventListener('focus', () => { lastField = i; }));
  $$('[data-tpl]').forEach(i => i.addEventListener('input', () => saveSoon({ templates: { [edStatus]: { [i.dataset.tpl]: i.value } } })));
  $$('[data-glob]').forEach(i => i.addEventListener('input', () => saveSoon({ [i.dataset.glob]: i.value })));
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
    saveSoon({ buttons });
  }));
  $$('#typeSeg button').forEach(b => b.addEventListener('click', () => saveSoon({ activityType: Number(b.dataset.type) })));
  $$('#displaySeg button').forEach(b => b.addEventListener('click', () => saveSoon({ statusDisplay: Number(b.dataset.display) })));
  $('#resetCard').addEventListener('click', async () => {
    await window.rpc.setConfig({ templates: {}, largeText: '', smallText: '', githubLabel: '', buttons: [], images: {}, activityType: 0, statusDisplay: 0 });
    toast('Carte remise par défaut');
    setTimeout(() => { renderEditor(true); refreshPreview(); }, 250);
  });
  renderEditor(true);
  refreshPreview();
  setInterval(refreshPreview, 4000);
}
initEditor();

// ------------------------------------------------ test on Discord + image retry
const STATUS_LABEL = { working: 'Au travail', thinking: 'Réfléchit', idle: 'Inactif', waiting: 'En attente', compacting: 'Compacte' };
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

// Images that failed to load (often right after Windows starts, before the network is up)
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
