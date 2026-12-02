'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
let S = null;
const TITLES = { presence: 'Présence', sessions: 'Sessions', settings: 'Réglages', discord: 'Discord', claude: 'Claude Code' };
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
$$('[data-img]').forEach(i => i.addEventListener('change', () => {
  window.rpc.setConfig({ images: { [i.dataset.img]: i.value.trim() } }); toast('Image enregistrée');
}));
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
  $('#smallBadge').className = 'dart-small ' + st;
  const btn = a?.buttons?.[0];
  $('#pvButton').hidden = !btn;
  if (btn) { $('#pvButton').textContent = btn.label; $('#pvButton').href = btn.url; $('#pvButton').target = '_blank'; }

  // big status
  const pulse = $('#bigStatus .pulse');
  let title, sub;
  if (!d.ready) { title = 'Discord introuvable'; sub = "Ouvre l'application Discord sur ce PC (pas la version web)."; pulse.className = 'pulse err'; }
  else if (s.paused) { title = 'En pause'; sub = 'Ta présence est masquée sur Discord.'; pulse.className = 'pulse warn'; }
  else if (!a) { title = 'En attente'; sub = 'Lance Claude Code pour afficher ta présence.'; pulse.className = 'pulse'; }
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
  $$('[data-img]').forEach(i => { if (document.activeElement !== i) i.value = c.images[i.dataset.img] || ''; });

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
