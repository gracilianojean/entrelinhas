/* Entrelinhas oficial — grátis, login real, sincronização por conta. */
'use strict';
const C = window.EntreCore, FB = window.EntreFirebase, X = window.EntreExtra, V = window.EntreVault;
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const isApp = Boolean(window.AndroidBridge) || location.protocol === 'file:';
const ATTACH_LIMIT = 5 * 1024 * 1024; // limite honesto do plano grátis (Firestore)
const state = {
  session: null, emailVerified: false, db: null,
  notes: [], folders: [], versions: [],
  view: 'notes', filter: { kind: 'all' }, sort: localStorage.getItem('entrelinhas-sort') || 'recent',
  selectedId: null, preview: false, expanded: new Set(JSON.parse(localStorage.getItem('entrelinhas-expanded') || '[]')),
  mapTag: '', mapCollection: '', mapLocalId: '', queue: [], saving: 0, lastVersionAt: {},
  calCursor: new Date(), smartFolders: JSON.parse(localStorage.getItem('entrelinhas-smart') || '[]'),
  emptyCollections: JSON.parse(localStorage.getItem('entrelinhas-collections') || '[]')
};
const noteById = id => state.notes.find(n => n.id === id);
const folderById = id => state.folders.find(f => f.id === id);
const liveNotes = () => state.notes.filter(n => !n.trashed);

function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms);
}
function setSave(mode, text) {
  const el = $('#saveState'); el.className = 'save-state' + (mode ? ' ' + mode : '');
  $('#saveText').textContent = text;
}
function modal(html) {
  const ov = $('#modalOverlay'), d = $('#modalDialog');
  d.innerHTML = html; ov.hidden = false;
  const first = d.querySelector('input,textarea,select,button'); if (first) setTimeout(() => first.focus(), 30);
  return d;
}
function closeModal() { $('#modalOverlay').hidden = true; const d = $('#modalDialog'); d.innerHTML = ''; d.classList.remove('draw-full'); }
$('#modalOverlay').addEventListener('click', e => { if (e.target.id === 'modalOverlay') closeModal(); });
function confirmBox(title, body, okLabel = 'Confirmar', danger = false) {
  return new Promise(resolve => {
    const d = modal(`<h2>${C.esc(title)}</h2><p>${body}</p>
      <div class="modal-actions"><button class="btn" data-x="0">Cancelar</button>
      <button class="btn ${danger ? 'danger' : 'primary'}" data-x="1">${C.esc(okLabel)}</button></div>`);
    d.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { closeModal(); resolve(b.dataset.x === '1'); });
  });
}
function promptBox(title, label, value = '', okLabel = 'Salvar') {
  return new Promise(resolve => {
    const d = modal(`<h2>${C.esc(title)}</h2><label>${C.esc(label)}</label>
      <input type="text" id="promptInput" value="${C.esc(value)}" maxlength="120">
      <div class="modal-actions"><button class="btn" data-x="0">Cancelar</button>
      <button class="btn primary" data-x="1">${C.esc(okLabel)}</button></div>`);
    const input = d.querySelector('#promptInput'); input.select();
    const done = v => { closeModal(); resolve(v); };
    d.querySelector('[data-x="0"]').onclick = () => done(null);
    d.querySelector('[data-x="1"]').onclick = () => done(input.value.trim());
    input.onkeydown = e => { if (e.key === 'Enter') done(input.value.trim()); };
  });
}
function menuBox(title, items) { // items: [{label, danger, fn}]
  const d = modal(`<h2>${C.esc(title)}</h2><div class="menu-list">${items.map((it, i) =>
    `<button data-i="${i}" class="${it.danger ? 'danger' : ''}">${C.esc(it.label)}</button>`).join('')}</div>
    <div class="modal-actions"><button class="btn" data-close>Fechar</button></div>`);
  d.querySelector('[data-close]').onclick = closeModal;
  d.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { closeModal(); items[Number(b.dataset.i)].fn(); });
}

/* ---------- tema ---------- */
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('entrelinhas-theme', theme);
  document.querySelector('meta[name=theme-color]').content = theme === 'light' ? '#f3ead9' : '#241610';
  $$('[data-theme-toggle]').forEach(b => {
    b.innerHTML = theme === 'light'
      ? '<svg class="theme-moon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M20.5 15.4A8.5 8.5 0 0 1 8.6 3.5 8.6 8.6 0 1 0 20.5 15.4Z"/></svg><span class="theme-label">Modo escuro</span>'
      : '<svg class="theme-sun" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg><span class="theme-label">Modo claro</span>';
    b.setAttribute('aria-label', theme === 'light' ? 'Ativar modo escuro' : 'Ativar modo claro');
  });
}
applyTheme(localStorage.getItem('entrelinhas-theme') || 'light');
$$('[data-theme-toggle]').forEach(b => b.onclick = () =>
  applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));

/* ---------- sessão e sincronização ---------- */
const SESSION_KEY = 'entrelinhas-session';
function saveSession() {
  if (state.session) localStorage.setItem(SESSION_KEY, JSON.stringify(state.session));
  else localStorage.removeItem(SESSION_KEY);
}
window.__entrelinhasSessionRefreshed = s => { state.session = s; saveSession(); };
function cacheKey() { return 'entrelinhas-cache-' + (state.session ? state.session.uid : 'anon'); }
function saveCache() {
  try { localStorage.setItem(cacheKey(), JSON.stringify({ notes: state.notes, folders: state.folders, versions: state.versions })); } catch { /* cota */ }
}
function loadCache() {
  try {
    const d = JSON.parse(localStorage.getItem(cacheKey()) || 'null');
    if (d) { state.notes = d.notes || []; state.folders = d.folders || []; state.versions = d.versions || []; }
  } catch { /* ignora */ }
}
/* Fila de escrita: funciona offline e tenta de novo quando a rede volta. */
function enqueue(op) {
  state.queue.push(op);
  try { localStorage.setItem(cacheKey() + '-queue', JSON.stringify(state.queue)); } catch { /* cota */ }
  flushQueue();
}
let flushing = false;
async function flushQueue() {
  if (flushing || !state.db || !state.session) return;
  flushing = true;
  while (state.queue.length) {
    const op = state.queue[0];
    setSave('saving', 'Salvando');
    try {
      if (op.delete) await state.db.remove(state.session.uid, op.coll, op.id);
      else await state.db.put(state.session.uid, op.coll, op.id, op.data);
      state.queue.shift();
      try { localStorage.setItem(cacheKey() + '-queue', JSON.stringify(state.queue)); } catch { /* cota */ }
    } catch (e) {
      setSave('error', navigator.onLine ? 'Falha ao salvar' : 'Sem internet — guardado aqui');
      break;
    }
  }
  flushing = false;
  if (!state.queue.length) setSave('', 'Em dia');
}
window.addEventListener('online', flushQueue);
const putNote = n => { saveCache(); enqueue({ coll: 'notes', id: n.id, data: { ...n } }); };
const putFolder = f => { saveCache(); enqueue({ coll: 'folders', id: f.id, data: { ...f } }); };
const delDoc = (coll, id) => { saveCache(); enqueue({ coll, id, delete: true }); };

async function loadAll() {
  loadCache(); renderAll();
  try {
    const uid = state.session.uid;
    const [notes, folders, versions] = await Promise.all([
      state.db.list(uid, 'notes'), state.db.list(uid, 'folders'), state.db.list(uid, 'versions')
    ]);
    // Não sobrescreve o que ainda está na fila local.
    const pending = new Set(state.queue.map(o => o.coll + '/' + o.id));
    const merge = (remote, local, coll) => {
      const map = new Map(remote.map(x => [x.id, x]));
      for (const x of local) if (pending.has(coll + '/' + x.id)) map.set(x.id, x);
      return [...map.values()];
    };
    state.notes = merge(notes, state.notes, 'notes');
    state.folders = merge(folders, state.folders, 'folders');
    state.versions = merge(versions, state.versions, 'versions');
    saveCache(); setSave('', 'Em dia');
  } catch (e) { setSave('error', 'Sem conexão — mostrando cópia local'); }
  renderAll();
}
setInterval(() => { if (state.session && state.emailVerified && !document.hidden) loadAll(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) flushQueue(); });

/* ---------- autenticação ---------- */
let authMode = 'in';
function showAuth() {
  $('#authView').hidden = false; $('#appView').hidden = true;
  $('#authDownload').hidden = isApp;
  $('#downloadAppBtn').hidden = isApp;
  const pub = location.hash.match(/^#public=([\w-]+)$/);
  if (pub) { showPublicNote(pub[1]); return; }
  if (!FB.configured()) $('#authError').textContent = 'Login ainda não configurado nesta cópia (falta a configuração do Firebase).';
}
async function enterApp() {
  let info;
  try { info = await FB.Auth.lookup(state.session.idToken); }
  catch (err) {
    // Não deu para confirmar a conta (rede/servidor): dizer isso, em vez
    // de fingir que o e-mail não foi confirmado.
    showAuth();
    $('#verifyBox').hidden = true; $('#authForm').hidden = false; $('.auth-switch').hidden = false;
    $('#authError').textContent = 'Entrei, mas não consegui confirmar sua conta agora: '
      + err.message + ' Toque em Entrar de novo.';
    return;
  }
  state.emailVerified = info.emailVerified;
  if (!state.emailVerified) {
    showAuth();
    $('#verifyBox').hidden = false; $('#authForm').hidden = true;
    $('.auth-switch').hidden = true;
    $('#verifyEmail').textContent = state.session.email || info.email || '';
    return;
  }
  $('#verifyBox').hidden = true; $('#authForm').hidden = false; $('.auth-switch').hidden = false;
  $('#authView').hidden = true; $('#appView').hidden = false;
  $('#userEmail').textContent = state.session.email || '';
  $('#userAvatar').textContent = (state.session.email || 'e')[0].toLowerCase();
  state.db = FB.makeDb(() => state.session);
  try { state.queue = JSON.parse(localStorage.getItem(cacheKey() + '-queue') || '[]'); } catch { state.queue = []; }
  state.db.putProfile(state.session.uid, { email: state.session.email, updatedAt: Date.now() }).catch(() => {});
  await loadAll(); flushQueue(); checkReminders();
  if (window.__entrelinhasPendingShare) {
    const t = window.__entrelinhasPendingShare; window.__entrelinhasPendingShare = '';
    window.__entrelinhasSharedText(t);
  }
  const hash = location.hash.match(/note=([\w-]+)/);
  if (hash && noteById(hash[1])) openNote(hash[1]);
  if (window.__entrelinhasPendingOpenNote) {
    const id = window.__entrelinhasPendingOpenNote; window.__entrelinhasPendingOpenNote = '';
    if (noteById(id)) openNote(id);
  }
}
$('#switchAuth').onclick = () => {
  authMode = authMode === 'in' ? 'up' : 'in';
  $('#authSubmitText').textContent = authMode === 'in' ? 'Entrar' : 'Criar conta grátis';
  $('#switchPrompt').textContent = authMode === 'in' ? 'Ainda não tem uma conta?' : 'Já tem conta?';
  $('#switchAuth').textContent = authMode === 'in' ? 'Criar conta grátis' : 'Entrar';
  $('#password').autocomplete = authMode === 'in' ? 'current-password' : 'new-password';
  $('#authError').textContent = '';
};
$('#authForm').onsubmit = async e => {
  e.preventDefault();
  const email = $('#email').value.trim(), password = $('#password').value;
  $('#authError').textContent = '';
  if (!email || password.length < 6) { $('#authError').textContent = 'Preencha e-mail e senha (mínimo 6 caracteres).'; return; }
  const btn = $('.auth-submit'); btn.disabled = true;
  try {
    state.session = authMode === 'in' ? await FB.Auth.signIn(email, password) : await FB.Auth.signUp(email, password);
    saveSession(); await enterApp();
  } catch (err) { $('#authError').textContent = err.message; }
  btn.disabled = false;
};
$('#forgotPassword').onclick = async () => {
  const email = $('#email').value.trim();
  if (!email) { $('#authError').textContent = 'Escreva seu e-mail acima e toque de novo.'; return; }
  try { await FB.Auth.resetPassword(email); toast('Enviamos o link para trocar a senha.'); }
  catch (err) { $('#authError').textContent = err.message; }
};
$('#verifyDone').onclick = async () => {
  try { state.session = await FB.Auth.refresh(state.session); saveSession(); await enterApp(); }
  catch { toast('Ainda não consegui confirmar. Toque no link do e-mail e tente de novo.'); }
};
$('#verifyResend').onclick = async () => {
  try { await FB.Auth.sendVerification(state.session.idToken); toast('E-mail de confirmação reenviado.'); }
  catch (err) { toast(err.message); }
};
function logout() {
  syncNativeReminders([]);
  state.session = null; saveSession();
  state.notes = []; state.folders = []; state.versions = []; state.selectedId = null;
  $('#verifyBox').hidden = true; $('#authForm').hidden = false; $('.auth-switch').hidden = false;
  showAuth();
}
$('#verifyLogout').onclick = logout;
$('#logout').onclick = logout;

/* ---------- filtros e ordenação ---------- */
function filteredNotes() {
  let list = state.notes.slice();
  const f = state.filter;
  if (f.kind === 'trash') list = list.filter(n => n.trashed);
  else {
    list = list.filter(n => !n.trashed);
    if (f.kind === 'all') list = list.filter(n => !n.archived);
    if (f.kind === 'pinned') list = list.filter(n => n.pinned && !n.archived);
    if (f.kind === 'favorites') list = list.filter(n => n.favorite && !n.archived);
    if (f.kind === 'archived') list = list.filter(n => n.archived);
    if (f.kind === 'reminders') list = list.filter(n => n.reminderAt);
    if (f.kind === 'color') list = X.notesByColor(list.filter(n => !n.archived), f.color);
    if (f.kind === 'collection') list = X.notesInCollection(list.filter(n => !n.archived), f.name);
    if (f.kind === 'tag') list = list.filter(n => !n.archived && C.noteHasTag(n, f.tag));
    /* 3.1: sem pastas — nota aparece solta em Todas as notas, tenha folderId ou não */
  }
  const by = {
    recent: (a, b) => (b.pinned - a.pinned) || (b.updatedAt - a.updatedAt),
    old: (a, b) => (b.pinned - a.pinned) || (a.updatedAt - b.updatedAt),
    title: (a, b) => (b.pinned - a.pinned) || (a.title || '').localeCompare(b.title || '')
  };
  if (state.sort === 'manual') return X.sortManual(list);
  if (f.kind === 'reminders') return list.sort((a, b) => (C.nextReminderAt(a.reminderAt, a.reminderRepeat) || a.reminderAt) - (C.nextReminderAt(b.reminderAt, b.reminderRepeat) || b.reminderAt));
  return list.sort(by[state.sort] || by.recent);
}
const ORG = [
  ['pinned', '⚑', 'Fixadas'], ['favorites', '★', 'Favoritas'],
  ['reminders', '◷', 'Lembretes'],
  ['archived', '▤', 'Arquivadas'], ['trash', '⌫', 'Lixeira']
];
function renderSidebar() {
  const live = liveNotes().filter(n => !n.archived);
  $('#noteCount').textContent = live.length;
  $('#navAllNotes').classList.toggle('active', state.view === 'notes' && state.filter.kind === 'all');
  $('#navMap').classList.toggle('active', state.view === 'graph');
  $('#orgList').innerHTML = ORG.map(([kind, sym, label]) => {
    const count = kind === 'trash' ? state.notes.filter(n => n.trashed).length
      : kind === 'reminders' ? liveNotes().filter(n => n.reminderAt).length
      : liveNotes().filter(n => kind === 'archived' ? n.archived : n[kind === 'pinned' ? 'pinned' : 'favorite'] && !n.archived).length;
    return `<button class="nav-item ${state.filter.kind === kind ? 'active' : ''}" data-org="${kind}">
      <span class="nav-symbol">${sym}</span> ${label} <span class="count">${count}</span></button>`;
  }).join('');
  $$('#orgList [data-org]').forEach(b => b.onclick = () => setFilter({ kind: b.dataset.org }, b.textContent.trim()));
  renderTags(); renderNoteList(); renderCollectionsSmart();
  $('#countsFooter').textContent = `${liveNotes().length} notas`;
  const f = state.filter, af = $('#activeFilter');
  if (f.kind === 'tag' || f.kind === 'collection') {
    af.hidden = false;
    af.innerHTML = `<span>${f.kind === 'tag' ? '#' + C.esc(f.tag) : '❏ ' + C.esc(f.name)}</span>
      <button id="clearFilter">limpar ✕</button>`;
    $('#clearFilter').onclick = () => setFilter({ kind: 'all' }, 'Todas as notas');
  } else af.hidden = true;
}
function setFilter(filter, label) {
  state.filter = filter; state.view = 'notes';
  $('#crumbSection').textContent = label || 'Todas as notas';
  $('#notesHeading').textContent = (label || 'SUAS NOTAS').toUpperCase().slice(0, 26);
  showView(); renderSidebar(); closeSidebarMobile();
}
function noteThumb(n) {
  const att = (n.attachments || []).find(a => a.thumb);
  if (att) return `<img class="thumb" src="${att.thumb}" alt="">`;
  const pv = (n.previews || []).find(p => p.image);
  if (pv) return `<img class="thumb" src="${C.esc(pv.image)}" alt="" loading="lazy" onerror="this.remove()">`;
  return '';
}

/* Pressionar a nota (segurar) abre as opções, com Apagar — Jean 2.0 */
function longPressNote(el, id) {
  let timer = null, sx = 0, sy = 0, fired = false;
  const clear = () => { if (timer) clearTimeout(timer); timer = null; el.classList.remove('long-pressing'); };
  el.addEventListener('pointerdown', e => {
    if (e.target && e.target.closest && e.target.closest('[data-drag-handle]')) return; // alça = arrastar, não pressionar
    if (e.button !== undefined && e.button !== 0) return;
    fired = false; sx = e.clientX; sy = e.clientY;
    el.classList.add('long-pressing');
    timer = setTimeout(() => {
      fired = true; el.classList.remove('long-pressing');
      if (navigator.vibrate) navigator.vibrate(35);
      const n = noteById(id); if (n) noteMenu(n);
    }, 550);
  });
  el.addEventListener('pointermove', e => {
    if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 12) clear();
  });
  ['pointerup','pointercancel','pointerleave','dragstart'].forEach(ev => el.addEventListener(ev, clear));
  el.addEventListener('click', e => {
    if (fired) { e.preventDefault(); e.stopImmediatePropagation(); fired = false; }
  }, true);
  el.addEventListener('contextmenu', e => {
    e.preventDefault();
    if (!fired) { const n = noteById(id); if (n) noteMenu(n); }
  });
}
function renderNoteList() {
  const list = filteredNotes();
  $('#noteList').innerHTML = list.length ? list.map((n, i) => `
    <div class="note-row ${n.id === state.selectedId ? 'selected' : ''}" data-row="${n.id}" ${n.color ? `style="--note-color:${X.colorById(n.color).bg}"` : ''}>
      <span class="drag-handle" data-drag-handle="${n.id}" title="Arrastar para reordenar" aria-label="Arrastar para reordenar">⋮⋮</span>
      <button class="note-row-open" data-note="${n.id}">
        ${noteThumb(n) || `<span class="note-cover" aria-hidden="true">${C.esc((n.title || 'S').trim().charAt(0).toUpperCase() || 'S')}</span>`}
        <span class="note-row-main"><span class="note-row-title">${n.pinned ? '<span class="pin">⚑</span> ' : ''}${n.locked ? '⚿ ' : ''}${C.esc(n.title || 'Sem título')}</span>
        <span class="note-row-preview">${n.locked && !unlocked.has(n.id) ? 'Nota bloqueada' : C.esc(displayContent(n).replace(/\s+/g, ' ').slice(0, 110))}</span>
        <span class="note-row-meta">${C.extractTags(displayContent(n)).slice(0, 2).map(t => `<span class="note-tag">#${C.esc(t)}</span>`).join('')}<span class="note-row-time">${n.reminderAt ? '◷ ' : ''}${shortDate(n.updatedAt)}</span></span></span>
        <span class="open-bar">Abrir nota</span>
      </button>
      ${n.trashed
        ? `<button class="row-action" data-restore="${n.id}" title="Restaurar" aria-label="Restaurar nota">↺</button>
           <button class="row-action danger" data-purge="${n.id}" title="Excluir definitivamente" aria-label="Excluir definitivamente">⌫</button>`
        : `<button class="row-action danger" data-delete="${n.id}" title="Apagar nota" aria-label="Apagar nota">⌫</button>`}
    </div>`).join('')
    : '<p class="notes-empty">Nada por aqui ainda.</p>';
  $$('#noteList [data-note]').forEach(b => { b.onclick = () => openNote(b.dataset.note); longPressNote(b, b.dataset.note); });
  wireNoteDrag($('#noteList'), list.map(n => n.id), renderNoteList);
  $$('#noteList [data-delete]').forEach(b => b.onclick = () => deleteNoteBox(noteById(b.dataset.delete)));
  $$('#noteList [data-restore]').forEach(b => b.onclick = () => restoreNote(noteById(b.dataset.restore)));
  $$('#noteList [data-purge]').forEach(b => b.onclick = () => deleteNoteForever(noteById(b.dataset.purge)));
}
function shortDate(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', '');
}
function renderTags() {
  const tags = C.tagCounts(liveNotes().filter(n => !n.archived));
  $('#tagsSection').style.display = tags.length ? '' : 'none';
  $('#tagList').innerHTML = tags.map(({ tag, count }) => {
    const depth = tag.split('/').length - 1;
    return `<button class="tag-row ${state.filter.kind === 'tag' && state.filter.tag === tag ? 'active' : ''}"
      data-tag="${C.esc(tag)}" style="padding-left:${9 + depth * 14}px"><span>#${C.esc(tag.split('/').pop())}</span>
      <span class="count">${count}</span></button>`;
  }).join('');
  $$('#tagList [data-tag]').forEach(b => b.onclick = () => setFilter({ kind: 'tag', tag: b.dataset.tag }, '#' + b.dataset.tag));
}
function renderTree() { /* 3.1: sem pastas na interface */ }

/* ---------- notas ---------- */
const TEMPLATES = {
  poema: { label: 'Poema', title: '', content: '#etiqueta\n\n' },
  ideia: { label: 'Ideia', title: '', content: '## A ideia\n\n\n## Por que importa\n\n\n## Próximo passo\n- [ ] ' },
  diario: { label: 'Diário', title: '', content: '## Como foi o dia\n\n\n## Gratidão\n- ' },
  rascunho: { label: 'Rascunho', title: '', content: '' }
};
$('#templateRow').innerHTML = Object.entries(TEMPLATES).map(([k, t]) =>
  `<button class="template-chip" data-template="${k}">${t.label}</button>`).join('');
$$('#templateRow [data-template]').forEach(b => b.onclick = () => createNote(TEMPLATES[b.dataset.template]));

function newNoteData(partial = {}) {
  const now = Date.now();
  return { id: C.uid(), title: '', content: '', folderId: null, // 2.6: nota nova nasce sem pasta (Jean); só entra em pasta se ele pedir explicitamente
    pinned: false, favorite: false, archived: false, trashed: false, reminderAt: 0, reminderRepeat: '',
    attachments: [], previews: [], dailyDate: '', createdAt: now, updatedAt: now, ...partial };
}
function createNote(template, folderId = null) {
  const n = newNoteData({ ...(template ? { title: template.title, content: template.content } : {}), folderId });
  if (!folderId && state.filter.kind !== 'all') {
    state.filter = { kind: 'all' };
    $('#crumbSection').textContent = 'Todas as notas';
    $('#notesHeading').textContent = 'TODAS AS NOTAS';
  }
  state.notes.unshift(n); putNote(n); openNote(n.id);
  setTimeout(() => $('#noteTitle').focus(), 60);
  return n;
}
$('#newNote').onclick = () => createNote();
$('#newDrawNote').onclick = () => { const n = createNote({ title: 'Desenho', content: '' }); closeSidebarMobile(); drawBox(n); };
const _ed = $('#emptyDraw'); if (_ed) _ed.onclick = () => { const n = createNote({ title: 'Desenho', content: '' }); drawBox(n); };
$('#topNew').onclick = () => createNote();
$('#sidebarAdd').onclick = () => createNote();
$('#emptyCreate').onclick = () => createNote();
$('#dailyNote').onclick = () => {
  const today = new Date().toISOString().slice(0, 10);
  const found = liveNotes().find(n => n.dailyDate === today);
  if (found) return openNote(found.id);
  const label = new Date().toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' });
  const n = newNoteData({ title: 'Diário — ' + label, content: TEMPLATES.diario.content, dailyDate: today });
  state.notes.unshift(n); putNote(n); openNote(n.id);
};
$('#navAllNotes').onclick = () => setFilter({ kind: 'all' }, 'Todas as notas');
$('#navMap').onclick = () => { state.mapLocalId = ''; state.view = 'graph'; showView(); renderMap(); closeSidebarMobile(); };
$('#sortSelect').value = state.sort;
$('#sortSelect').onchange = e => { state.sort = e.target.value; localStorage.setItem('entrelinhas-sort', state.sort); renderNoteList(); };

function showView() {
  $('#editorView').hidden = state.view !== 'notes';
  $('#graphView').hidden = state.view !== 'graph';
  $('#gridView').hidden = state.view !== 'grid';
  $('#calendarView').hidden = state.view !== 'calendar';
  $('#kanbanView').hidden = state.view !== 'kanban';
  if (state.view === 'grid') renderGrid();
  if (state.view === 'calendar') renderCalendar();
  if (state.view === 'kanban') renderKanban();
  renderSidebar();
}
function openNote(id) {
  const n = noteById(id); if (!n) return;
  state.selectedId = id; state.view = 'notes'; state.preview = false;
  history.replaceState(null, '', '#note=' + id);
  showView(); renderEditor(); closeSidebarMobile();
}
function currentNote() { return noteById(state.selectedId); }

let saveTimer = null, pendingPrev = null;
function queueNoteSave(prevSnapshot) {
  const n = currentNote(); if (!n) return;
  if (prevSnapshot && !pendingPrev) pendingPrev = prevSnapshot;
  setSave('saving', 'Salvando');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    n.updatedAt = Date.now();
    maybeVersion(n, pendingPrev); pendingPrev = null;
    if (n.locked && unlocked.has(n.id)) {
      const u = unlocked.get(n.id);
      n.vault = await V.encryptNote(u.password, u.plain); n.content = '';
      putNote(n);
    } else putNote(n);
    if (n.publicToken && !n.locked && state.session)
      FB.putPublicNote(state.session, n.publicToken,
        { ownerUid: state.session.uid, title: n.title || 'Sem título', content: n.content || '', updatedAt: Date.now() }).catch(() => {});
    if (!n.locked) syncLinkPreviews(n);
    $('#updatedLabel').textContent = 'editada ' + shortDate(n.updatedAt);
    renderSidebar();
  }, 700);
}
function maybeVersion(n, prev) {
  if (n.locked) return; // histórico não guarda texto de nota bloqueada
  if (!prev || (prev.title === n.title && prev.content === n.content)) return;
  const last = state.lastVersionAt[n.id] || 0;
  if (Date.now() - last < 60000) return;
  state.lastVersionAt[n.id] = Date.now();
  const v = { id: C.uid(), noteId: n.id, title: prev.title, content: prev.content, savedAt: Date.now() };
  state.versions.push(v);
  enqueue({ coll: 'versions', id: v.id, data: v });
  const mine = state.versions.filter(x => x.noteId === n.id).sort((a, b) => a.savedAt - b.savedAt);
  while (mine.length > 50) { const old = mine.shift(); state.versions = state.versions.filter(x => x.id !== old.id); delDoc('versions', old.id); }
  saveCache();
}
function snapshot(n) { return { title: n.title, content: n.content }; }

function renderEditor() {
  const n = currentNote();
  $('#emptyState').hidden = Boolean(n);
  $('#editor').hidden = !n;
  if (!n) { $('#crumbTitle').textContent = 'Seu espaço'; return; }
  $('#crumbTitle').textContent = n.title || 'Sem título';
  $('#updatedLabel').textContent = 'editada ' + shortDate(n.updatedAt);
  if (document.activeElement !== $('#noteTitle')) $('#noteTitle').value = n.title || '';
  if (document.activeElement !== $('#noteContent')) $('#noteContent').value = displayContent(n);
  renderChips(n); renderTools(n); renderCounts(n); renderPreview(n); renderProps(n);
  const taEl = $('#noteContent');
  taEl.readOnly = Boolean(n.locked && !unlocked.has(n.id));
  taEl.placeholder = taEl.readOnly ? '⚿ Nota bloqueada — toque em ⋯ Mais › Desbloquear' : 'Escreva… use #etiquetas e [[links]]';
  renderLinkCards(n); renderAttachments(n); renderBacklinks(n); renderRelated(n);
}
function renderChips(n) {
  const tags = C.extractTags(displayContent(n));
  const cols = X.noteCollections(n);
  $('#noteChips').innerHTML =
    `<button class="tag-chip draw-chip" data-chip-draw title="Desenhar e rabiscar nesta nota">✎ Desenhar</button>` +
    cols.map(c => `<button class="tag-chip collection-chip" data-chip-collection="${C.esc(c)}">❏ ${C.esc(c)}</button>`).join('') +
    `<button class="tag-chip collection-add" data-chip-collections title="Coleções desta nota">❏ Coleções</button>` +
    tags.map(t => `<button class="tag-chip" data-chip-tag="${C.esc(t)}">#${C.esc(t)}</button>`).join('') +
    (n.reminderAt ? `<button class="tag-chip reminder-chip" data-reminder-chip title="Editar lembrete">◷ vai notificar ${fmtReminder(n)}</button>` : '') +
    (n.color ? `<button class="tag-chip" data-color-chip style="background:${X.colorById(n.color).bg}">${X.colorById(n.color).label}</button>` : '') +
    (n.props && n.props.status ? `<span class="tag-chip">${X.STATUS_LIST.find(x => x.id === n.props.status)?.label || ''}</span>` : '') +
    (n.props && n.props.dueDate ? `<span class="tag-chip">▦ ${n.props.dueDate.split('-').reverse().join('/')}</span>` : '') +
    (n.location ? `<button class="tag-chip" data-loc-chip>◎ ${C.esc(n.location.label || 'local')}</button>` : '') +
    (n.publicToken ? `<span class="tag-chip">◎ pública por link</span>` : '') +
    (n.locked ? `<span class="tag-chip">⚿ bloqueada</span>` : '');
  wireSliding($('#noteChips'), 'button.tag-chip', b => {
    if (b.hasAttribute('data-chip-draw')) drawBox(n);
    else if (b.dataset.chipCollection) setFilter({ kind: 'collection', name: b.dataset.chipCollection }, 'Coleção: ' + b.dataset.chipCollection);
    else if (b.hasAttribute('data-chip-collections')) collectionsBox(n);
    else if (b.dataset.chipTag) setFilter({ kind: 'tag', tag: b.dataset.chipTag }, '#' + b.dataset.chipTag);
    else if (b.hasAttribute('data-reminder-chip')) reminderBox(n);
    else if (b.hasAttribute('data-color-chip')) setFilter({ kind: 'color', color: n.color }, 'Cor: ' + X.colorById(n.color).label);
    else if (b.hasAttribute('data-loc-chip')) window.open(`https://www.google.com/maps?q=${n.location.lat},${n.location.lng}`, '_blank');
  });
}
function renderCounts(n) {
  const c = C.counts(displayContent(n));
  $('#countLabel').textContent = `${c.words} palavras · ${c.chars} caracteres · ${c.verses} versos`;
}
const TOOLS = [
  ['preview', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>', 'Visualizar'],
  ['focus', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/></svg>', 'Foco'],
  ['attach', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21 12.5-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8L13 5a3.7 3.7 0 0 1 5.2 5.2l-8.2 8.2a1.8 1.8 0 0 1-2.6-2.6L15 8.2"/></svg>', 'Anexar'],
  ['draw', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20c4-1 12-9 14.5-14.5a2.1 2.1 0 0 0-3-3C10 5 4.5 12 4 20Z"/><path d="M4 20c2-4 6-8 10-10"/></svg>', 'Desenhar'],
  ['hashtag', '#', 'Etiqueta'],
  ['highlight', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 15-4.5 4.5L3 21l1.5-.5L9 16"/><path d="m14.5 4.5 5 5L10 19H5v-5Z"/><path d="M13 6l5 5"/></svg>', 'Marca-texto'],
  ['reminder', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="7"/><path d="M12 9.5V13l2.5 1.5M5 3 2.5 5.5M19 3l2.5 2.5"/></svg>', 'Lembrete'],
  ['dictate', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>', 'Ditar'],
  ['trash', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v6M14 11v6"/></svg>', 'Apagar'],
  ['more', '⋯', 'Mais']
];
/* Fileira deslizável: arrastar destaca o item sob o dedo, soltar aciona;
   toque direto também funciona; rolar na vertical cancela. */
function wireSliding(row, selector, action) {
  if (!row || row._slidingWired) return; row._slidingWired = true;
  let active = null, startY = 0, cancelled = false, dragged = false;
  const items = () => [...row.querySelectorAll(selector)];
  const clear = () => { items().forEach(b => b.classList.remove('sliding-active')); active = null; };
  const under = (x, y) => items().find(b => { const r = b.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top - 10 && y <= r.bottom + 10; }) || null;
  row.addEventListener('pointerdown', e => { cancelled = false; dragged = false; startY = e.clientY;
    active = under(e.clientX, e.clientY); if (active) active.classList.add('sliding-active'); });
  row.addEventListener('pointermove', e => { if (!active && !cancelled) return;
    if (Math.abs(e.clientY - startY) > 24) { cancelled = true; clear(); return; }
    if (cancelled) return; const b = under(e.clientX, e.clientY);
    if (b !== active) { dragged = true; clear(); active = b; if (active) active.classList.add('sliding-active'); } });
  const finish = fire => { const b = active; clear();
    if (fire && b && !cancelled) { b._slidAt = Date.now(); action(b); } cancelled = false; };
  row.addEventListener('pointerup', () => finish(true));
  row.addEventListener('pointercancel', () => finish(false));
  row.addEventListener('pointerleave', () => { if (active) finish(false); });
  row.addEventListener('click', e => { const b = e.target.closest(selector);
    if (b && Date.now() - (b._slidAt || 0) > 350 && e.detail === 0) action(b); }, true);
}
function renderTools(n) {
  $('#editorTools').innerHTML = TOOLS.map(([k, sym, label]) =>
    `<button class="tool-button ${k === 'draw' ? 'draw-tool' : ''} ${k === 'preview' && state.preview ? 'on' : ''}" data-tool="${k}" title="${label}" aria-label="${label}">${sym}${k === 'draw' ? '<span>Desenhar</span>' : ''}</button>`).join('');
  wireSliding($('#editorTools'), '[data-tool]', b => toolAction(b.dataset.tool));
}
function toolAction(k) {
  const n = currentNote(); if (!n) return;
  if (k === 'preview') { state.preview = !state.preview; renderEditor(); }
  if (k === 'focus') { document.body.classList.add('focus-mode'); $('#focusExit').hidden = false; $('#noteContent').focus(); }
  if (k === 'attach') $('#attachInput').click();
  if (k === 'draw') drawBox(n);
  if (k === 'hashtag') insertAtCursor('#');
  if (k === 'reminder') reminderBox(n);
  if (k === 'highlight') highlightBox(n);
  if (k === 'dictate') dictate();
  if (k === 'trash') deleteNoteBox(n);
  if (k === 'more') noteMenu(n);
}
$('#focusExit').onclick = () => { document.body.classList.remove('focus-mode'); $('#focusExit').hidden = true; };
function insertAtCursor(text) {
  const ta = $('#noteContent'); const n = currentNote(); if (!n) return;
  const prev = snapshot(n);
  const s = ta.selectionStart || ta.value.length;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(ta.selectionEnd || s);
  ta.focus(); ta.selectionStart = ta.selectionEnd = s + text.length;
  n.content = ta.value; queueNoteSave(prev); renderChips(n); renderCounts(n);
}
function noteMenu(n) {
  menuBox(n.title || 'Sem título', [
    { label: n.pinned ? 'Desafixar' : '⚑ Fixar', fn: () => toggleFlag(n, 'pinned') },
    { label: n.favorite ? 'Tirar das favoritas' : '★ Favoritar', fn: () => toggleFlag(n, 'favorite') },
    { label: '⧉ Duplicar', fn: () => duplicateNote(n) },
    { label: '◷ Lembrete…', fn: () => reminderBox(n) },
    { label: '◐ Cor da nota…', fn: () => colorBox(n) },
    { label: '▦ Propriedades e tipo…', fn: () => propsBox(n) },
    { label: '❏ Coleções (pôr / tirar)…', fn: () => collectionsBox(n) },
    { label: '✎ Desenhar / sobre foto…', fn: () => drawBox(n) },
    { label: '▣ Digitalizar documento…', fn: () => scanBox(n) },
    { label: '◉ Gravar áudio + transcrever…', fn: () => audioBox(n) },
    { label: n.locked ? '⚿ Desbloquear / tirar senha…' : '⚿ Bloquear com senha…', fn: () => lockBox(n) },
    { label: n.publicToken ? '◎ Link público (ver/revogar)…' : '◎ Tornar pública por link…', fn: () => publicBox(n) },
    { label: '⌘ Mapa local (ligações desta nota)', fn: () => openLocalMap(n) },
    { label: '◎ Localização…', fn: () => locationBox(n) },
    ...(isApp ? [{ label: '▦ Widget na tela inicial…', fn: () => widgetBox() }] : []),
    { label: '↺ Histórico de versões', fn: () => versionsBox(n) },
    { label: '▣ Poema em imagem', fn: () => poemImage(n) },
    { label: '↗ Compartilhar', fn: () => shareNote(n) },
    { label: '⧉ Copiar texto', fn: () => copyText((n.title ? n.title + '\n\n' : '') + n.content, 'Texto copiado.') },
    { label: '↓ Exportar .md', fn: () => downloadBlob(new Blob([C.noteToMarkdown(n, [])], { type: 'text/markdown' }), C.safeFileName(n.title) + '.md') },
    { label: '⎙ PDF / imprimir', fn: () => printNote(n) },
    { label: n.archived ? 'Desarquivar' : 'Arquivar', fn: () => toggleFlag(n, 'archived') },
    n.trashed
      ? { label: 'Restaurar da lixeira', fn: () => restoreNote(n) }
      : { label: '⌫ Apagar nota', danger: true, fn: () => deleteNoteBox(n) },
    ...(n.trashed ? [{ label: 'Excluir definitivamente', danger: true, fn: () => deleteNoteForever(n) }] : [])
  ]);
}
async function deleteNoteBox(n) {
  if (n.trashed) return deleteNoteForever(n);
  const ok = await confirmBox('Apagar esta nota?',
    `“${C.esc(n.title || 'Sem título')}” vai para a lixeira e some da lista. Dá para restaurar depois em Organização › Lixeira.`,
    'Apagar', true);
  if (!ok) return;
  n.trashed = true; n.updatedAt = Date.now(); putNote(n);
  if (state.selectedId === n.id) state.selectedId = null;
  renderAll(); toast('Nota apagada — está na lixeira.');
}
async function restoreNote(n) {
  n.trashed = false; n.updatedAt = Date.now(); putNote(n); renderAll(); toast('Nota restaurada.');
}
function toggleFlag(n, flag) { n[flag] = !n[flag]; n.updatedAt = Date.now(); putNote(n); renderAll(); }
async function deleteNoteForever(n) {
  if (!await confirmBox('Excluir definitivamente?', `“${C.esc(n.title || 'Sem título')}” e seus anexos serão apagados para sempre.`, 'Excluir', true)) return;
  for (const a of n.attachments || []) await deleteAttachmentData(a).catch(() => {});
  for (const v of state.versions.filter(v => v.noteId === n.id)) delDoc('versions', v.id);
  state.versions = state.versions.filter(v => v.noteId !== n.id);
  state.notes = state.notes.filter(x => x.id !== n.id);
  if (state.selectedId === n.id) state.selectedId = null;
  delDoc('notes', n.id); renderAll(); toast('Nota excluída.');
}
function duplicateNote(n) {
  const copy = { ...JSON.parse(JSON.stringify(n)), id: C.uid(), title: (n.title || 'Sem título') + ' (cópia)',
    createdAt: Date.now(), updatedAt: Date.now(), dailyDate: '', reminderAt: 0, reminderRepeat: '', publicToken: '' };
  state.notes.unshift(copy); putNote(copy); openNote(copy.id);
  toast('Nota duplicada. Anexos apontam para os mesmos arquivos.');
}
function moveNoteMenu(n) {
  const items = [{ label: '— Sem pasta (raiz)', fn: () => { n.folderId = null; putNote(n); renderAll(); } }];
  const walk = (pid, depth) => state.folders.filter(f => (f.parentId || null) === pid)
    .sort((a, b) => a.name.localeCompare(b.name)).forEach(f => {
      items.push({ label: '　'.repeat(depth) + '▱ ' + f.name, fn: () => { n.folderId = f.id; state.expanded.add(f.id); putNote(n); renderAll(); } });
      walk(f.id, depth + 1);
    });
  walk(null, 0);
  menuBox('Mover para…', items);
}
/* ---------- lembretes com notificação real ----------
   APK: notificação local do sistema (AlarmManager), mesmo com o app fechado.
   Site: Notification API com a aba aberta; fechado, quem avisa é o app. */
const REPEAT_LABEL = { '': '', daily: ' · todo dia', weekly: ' · toda semana' };
function fmtReminder(n) {
  const at = C.nextReminderAt(n.reminderAt, n.reminderRepeat) || n.reminderAt;
  return new Date(at).toLocaleString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
    + (REPEAT_LABEL[C.normalizeRepeat(n.reminderRepeat)] || '');
}
function nativeNotifStatus() {
  try {
    if (window.AndroidBridge && AndroidBridge.notificationStatus)
      return JSON.parse(AndroidBridge.notificationStatus());
  } catch { /* ponte antiga */ }
  return null;
}
let notifPermResolve = null;
window.__entrelinhasNotifPermission = granted => {
  if (notifPermResolve) { notifPermResolve(Boolean(granted)); notifPermResolve = null; }
  syncReminders(true);
};
window.__entrelinhasOpenNote = id => {
  if (!state.session || !state.emailVerified) { window.__entrelinhasPendingOpenNote = id; return; }
  if (noteById(id)) openNote(id);
  else { window.__entrelinhasPendingOpenNote = id; loadAll().then(() => {
    if (noteById(id)) { window.__entrelinhasPendingOpenNote = ''; openNote(id); }
  }); }
};
async function ensureNotificationPermission() {
  if (isApp && window.AndroidBridge && AndroidBridge.requestNotificationPermission) {
    const st = nativeNotifStatus();
    if (st && st.permission === 'granted') return true;
    const ok = await confirmBox('Permitir notificações?',
      'Para o Entrelinhas te avisar na hora do lembrete, mesmo com o app fechado, o Android precisa da sua permissão de notificações.',
      'Permitir');
    if (!ok) return false;
    const granted = await new Promise(resolve => {
      notifPermResolve = resolve;
      try { AndroidBridge.requestNotificationPermission(); } catch { resolve(false); }
      setTimeout(() => { if (notifPermResolve) { notifPermResolve = null; resolve(false); } }, 60000);
    });
    if (!granted) {
      const open = await confirmBox('Notificações desligadas',
        'Sem a permissão, o lembrete fica guardado mas NÃO vai notificar. Você pode ligar em Configurações › Aplicativos › Entrelinhas › Notificações.',
        'Abrir configurações');
      if (open && AndroidBridge.openNotificationSettings) AndroidBridge.openNotificationSettings();
    }
    return granted;
  }
  if ('Notification' in window) {
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') {
      toast('Notificações bloqueadas neste navegador. Libere nas configurações do site para ser avisado.', 6000);
      return false;
    }
    const ok = await confirmBox('Permitir notificações?',
      'Para avisar na hora do lembrete com esta aba aberta, o navegador precisa da sua permissão. Com o site fechado, quem notifica é o aplicativo Android.',
      'Permitir');
    if (!ok) return false;
    return (await Notification.requestPermission().catch(() => 'denied')) === 'granted';
  }
  toast('Este navegador não suporta notificações. O aviso aparece dentro do Entrelinhas.', 5000);
  return false;
}
let lastSyncSig = '';
function syncNativeReminders(items) {
  if (!window.AndroidBridge || !AndroidBridge.syncReminders) return null;
  try { return JSON.parse(AndroidBridge.syncReminders(JSON.stringify(items))); }
  catch { return null; }
}
function syncReminders(force) {
  if (!state.session || !state.emailVerified) return;
  const items = C.reminderSchedule(state.notes);
  const sig = JSON.stringify(items);
  if (force || sig !== lastSyncSig) {
    lastSyncSig = sig;
    if (isApp) syncNativeReminders(items);
  }
  armReminderTimer(items);
}
let reminderTimer = null;
function armReminderTimer(items) {
  clearTimeout(reminderTimer);
  const next = (items || C.reminderSchedule(state.notes))[0];
  const dueIn = next ? next.at - Date.now() : 0;
  if (next && dueIn > 0 && dueIn < 2147483647)
    reminderTimer = setTimeout(() => { checkReminders(); }, dueIn + 250);
}
const webNotified = new Set();
async function webNotify(n) {
  if (isApp || !('Notification' in window) || Notification.permission !== 'granted') return;
  const key = n.id + '@' + n.reminderAt;
  if (webNotified.has(key)) return;
  webNotified.add(key);
  const opts = { body: 'Lembrete do Entrelinhas — toque para abrir a nota.',
    icon: 'assets/icone-192.png', tag: 'entrelinhas-' + n.id, data: { noteId: n.id } };
  try {
    const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration().catch(() => null);
    if (reg && reg.showNotification) { await reg.showNotification(n.title || 'Sem título', opts); return; }
  } catch { /* cai no Notification direto */ }
  try {
    const notif = new Notification(n.title || 'Sem título', opts);
    notif.onclick = () => { window.focus(); openNote(n.id); notif.close(); };
  } catch { /* sem suporte */ }
}
if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', e => {
  if (e.data && e.data.type === 'open-note' && e.data.noteId) window.__entrelinhasOpenNote(e.data.noteId);
});
function reminderBox(n) {
  const val = n.reminderAt ? new Date(n.reminderAt - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
  const repeat = C.normalizeRepeat(n.reminderRepeat);
  const st = isApp ? nativeNotifStatus() : null;
  const exactWarn = st && !st.exactAlarm
    ? `<p class="reminder-warn">Neste Android, aviso na hora exata precisa de uma permissão especial. Sem ela, o aviso pode atrasar alguns minutos.
       <button class="btn" data-x="exact" type="button">Permitir hora exata</button></p>` : '';
  const where = isApp
    ? 'O celular vai notificar na hora marcada, mesmo com o aplicativo fechado.'
    : 'Com esta aba aberta, o navegador notifica na hora. Com o site fechado, quem notifica é o aplicativo Android (mesma conta).';
  const d = modal(`<h2>Lembrete</h2><p>${where}</p>
    ${n.reminderAt ? `<p class="reminder-state">◷ Vai notificar ${fmtReminder(n)}.</p>` : ''}
    <label>Data e hora</label><input type="datetime-local" id="remInput" value="${val}">
    <label>Repetir</label><select id="remRepeat">
      <option value="" ${repeat === '' ? 'selected' : ''}>Não repetir</option>
      <option value="daily" ${repeat === 'daily' ? 'selected' : ''}>Todo dia</option>
      <option value="weekly" ${repeat === 'weekly' ? 'selected' : ''}>Toda semana</option>
    </select>
    ${exactWarn}
    <div class="modal-actions">${n.reminderAt ? '<button class="btn danger" data-x="remove">Remover</button>' : ''}
    <button class="btn" data-x="cancel">Cancelar</button><button class="btn primary" data-x="save">Salvar lembrete</button></div>`);
  d.querySelector('[data-x="cancel"]').onclick = closeModal;
  const exactBtn = d.querySelector('[data-x="exact"]');
  if (exactBtn) exactBtn.onclick = () => { if (AndroidBridge.openExactAlarmSettings) AndroidBridge.openExactAlarmSettings(); };
  const rm = d.querySelector('[data-x="remove"]');
  if (rm) rm.onclick = () => {
    n.reminderAt = 0; n.reminderRepeat = ''; putNote(n);
    closeModal(); renderAll(); toast('Lembrete removido.');
  };
  d.querySelector('[data-x="save"]').onclick = async () => {
    const v = d.querySelector('#remInput').value;
    const at = v ? new Date(v).getTime() : 0;
    if (!at) { toast('Escolha a data e a hora do lembrete.'); return; }
    if (at <= Date.now() && !d.querySelector('#remRepeat').value) {
      toast('Essa hora já passou. Escolha uma hora futura.'); return;
    }
    n.reminderAt = at;
    n.reminderRepeat = C.normalizeRepeat(d.querySelector('#remRepeat').value);
    putNote(n); closeModal(); renderAll();
    const granted = await ensureNotificationPermission();
    syncReminders(true);
    toast(granted || (isApp && nativeNotifStatus() && nativeNotifStatus().permission === 'granted')
      ? '◷ Vai notificar ' + fmtReminder(n) + '.'
      : 'Lembrete guardado, mas sem permissão ele não notifica.', 5000);
  };
}
function checkReminders() {
  const due = C.dueReminders(state.notes);
  const banner = $('#reminderBanner');
  due.forEach(webNotify);
  if (!due.length) { banner.hidden = true; syncReminders(); return; }
  banner.hidden = false;
  banner.innerHTML = `<span>◷ <strong>${C.esc(due[0].title || 'Sem título')}</strong>${due.length > 1 ? ` e mais ${due.length - 1}` : ''}</span>
    <button id="remOpen">Abrir</button><button id="remDone">Concluir</button>`;
  $('#remOpen').onclick = () => openNote(due[0].id);
  $('#remDone').onclick = () => {
    due.forEach(n => {
      const next = C.nextReminderAt(n.reminderAt, n.reminderRepeat);
      n.reminderAt = next; if (!next) n.reminderRepeat = '';
      putNote(n);
    });
    banner.hidden = true; renderAll();
  };
  syncReminders();
}
setInterval(checkReminders, 30000);
function versionsBox(n) {
  const mine = state.versions.filter(v => v.noteId === n.id).sort((a, b) => b.savedAt - a.savedAt);
  const d = modal(`<h2>Histórico de versões</h2><p>${mine.length} versão(ões) guardada(s), até 50 por nota. Restaurar guarda a versão atual antes.</p>
    ${mine.length ? mine.map(v => `<button class="version-row" data-v="${v.id}"><span><strong>${C.esc(v.title || 'Sem título')}</strong>
      <small>${new Date(v.savedAt).toLocaleString('pt-BR')} · ${C.esc((v.content || '').replace(/\s+/g, ' ').slice(0, 80))}</small></span></button>`).join('')
      : '<p>Ainda não há versões. Edite a nota e volte aqui.</p>'}
    <div class="modal-actions"><button class="btn" data-close>Fechar</button></div>`);
  d.querySelector('[data-close]').onclick = closeModal;
  d.querySelectorAll('[data-v]').forEach(b => b.onclick = async () => {
    const v = state.versions.find(x => x.id === b.dataset.v);
    if (!v || !await confirmBox('Restaurar esta versão?', 'A versão atual fica guardada no histórico.', 'Restaurar')) return;
    const cur = { id: C.uid(), noteId: n.id, title: n.title, content: n.content, savedAt: Date.now() };
    state.versions.push(cur); enqueue({ coll: 'versions', id: cur.id, data: cur });
    n.title = v.title; n.content = v.content; n.updatedAt = Date.now();
    putNote(n); closeModal(); renderAll(); toast('Versão restaurada.');
  });
}
function renderBacklinks(n) {
  const title = C.norm(n.title);
  const backs = liveNotes().filter(x => x.id !== n.id && C.extractLinks(x.content).some(t => C.norm(t) === title));
  $('#backlinks').hidden = !backs.length;
  $('#backlinkCount').textContent = backs.length;
  $('#backlinkItems').innerHTML = backs.map(b => `<button class="backlink-item" data-open-note="${b.id}">${C.esc(b.title || 'Sem título')}</button>`).join('');
}
function renderRelated(n) {
  const myTags = new Set(C.extractTags(n.content));
  const myWords = new Set(C.norm(n.content).split(/[^a-z0-9]+/).filter(w => w.length > 4));
  const scored = liveNotes().filter(x => x.id !== n.id && !x.archived).map(x => {
    let score = 0;
    for (const t of C.extractTags(x.content)) if (myTags.has(t)) score += 3;
    if (C.extractLinks(n.content).some(t => C.norm(t) === C.norm(x.title))) score += 4;
    if (C.extractLinks(x.content).some(t => C.norm(t) === C.norm(n.title))) score += 4;
    for (const w of new Set(C.norm(x.content).split(/[^a-z0-9]+/))) if (myWords.has(w)) score += 0.2;
    return { x, score };
  }).filter(s => s.score >= 1).sort((a, b) => b.score - a.score).slice(0, 6);
  $('#related').hidden = !scored.length;
  $('#relatedItems').innerHTML = scored.map(({ x }) => `<button class="backlink-item" data-open-note="${x.id}">${C.esc(x.title || 'Sem título')}</button>`).join('');
}
document.addEventListener('click', e => {
  const open = e.target.closest('[data-open-note]');
  if (open) openNote(open.dataset.openNote);
  const tag = e.target.closest('[data-tag]');
  if (tag) setFilter({ kind: 'tag', tag: tag.dataset.tag }, '#' + tag.dataset.tag);
});
function renderPreview(n) {
  const pv = $('#markdownPreview'), ta = $('#noteContent');
  pv.hidden = !state.preview; ta.hidden = state.preview;
  if (!state.preview) return;
  if (n.locked && !unlocked.has(n.id)) {
    pv.hidden = false; ta.hidden = true;
    pv.innerHTML = '<div class="locked-box"><p class="lock-emoji">⚿</p><p>Nota bloqueada e cifrada.</p><button class="button button-primary" id="lockedOpen">Desbloquear</button></div>';
    $('#lockedOpen').onclick = () => lockBox(n);
    return;
  }
  pv.innerHTML = C.renderMarkdown(displayContent(n), title => {
    const found = liveNotes().find(x => C.norm(x.title) === C.norm(title));
    return found ? found.id : null;
  }) || '<p class="notes-empty">Nota vazia.</p>';
  pv.querySelectorAll('[data-task]').forEach(box => box.onchange = () => {
    const prev = snapshot(n);
    n.content = C.toggleTask(n.content, Number(box.dataset.task));
    $('#noteContent').value = n.content;
    queueNoteSave(prev); renderPreview(n);
  });
}
/* edição */
$('#noteTitle').addEventListener('input', e => {
  const n = currentNote(); if (!n) return;
  const prev = snapshot(n); n.title = e.target.value;
  $('#crumbTitle').textContent = n.title || 'Sem título';
  queueNoteSave(prev);
});
$('#noteContent').addEventListener('input', e => {
  const n = currentNote(); if (!n) return;
  const prev = snapshot(n);
  if (n.locked && unlocked.has(n.id)) { unlocked.get(n.id).plain = e.target.value; n.content = ''; }
  else n.content = e.target.value;
  queueNoteSave(prev); renderChips(n); renderCounts(n); tagSuggestions(e.target);
});
$('#noteContent').addEventListener('keydown', e => {
  if (e.key === 'Tab') { e.preventDefault(); insertAtCursor('  '); }
});
function tagSuggestions(ta) {
  const box = $('#tagSuggest');
  const before = ta.value.slice(0, ta.selectionStart);
  const m = before.match(/(?:^|\s)#([\p{L}\p{N}_/-]*)$/u);
  if (!m) { box.hidden = true; return; }
  const all = C.tagCounts(liveNotes()).map(t => t.tag).filter(t => t.startsWith(m[1].toLowerCase()) && t !== m[1].toLowerCase()).slice(0, 6);
  if (!all.length) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = all.map(t => `<button class="tag-chip" data-suggest="${C.esc(t)}">#${C.esc(t)}</button>`).join('');
  box.querySelectorAll('[data-suggest]').forEach(b => b.onclick = () => {
    const n = currentNote(); const prev = snapshot(n);
    const start = ta.selectionStart - m[1].length;
    ta.value = ta.value.slice(0, start) + b.dataset.suggest + ' ' + ta.value.slice(ta.selectionStart);
    n.content = ta.value; box.hidden = true; ta.focus();
    queueNoteSave(prev); renderChips(n);
  });
}
/* ditado */
function dictate() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('Ditado por voz não é suportado neste aparelho/navegador.'); return; }
  const rec = new SR(); rec.lang = 'pt-BR'; rec.interimResults = false;
  toast('Ouvindo… fale agora.');
  rec.onresult = e => insertAtCursor(e.results[0][0].transcript + ' ');
  rec.onerror = () => toast('Não consegui ouvir. Verifique o microfone.');
  try { rec.start(); } catch { toast('Não consegui iniciar o ditado.'); }
}
/* compartilhar / copiar / imprimir / poema em imagem */
async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { toast('Não consegui copiar neste aparelho.'); }
}
async function shareNote(n) {
  const text = (n.title ? n.title + '\n\n' : '') + n.content;
  if (navigator.share) { try { await navigator.share({ title: n.title || 'Entrelinhas', text }); return; } catch { /* cancelado */ } }
  copyText(text, 'Texto copiado para compartilhar.');
}
function printNote(n) {
  const w = window.open('', '_blank');
  if (!w) { toast('O navegador bloqueou a janela de impressão.'); return; }
  w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${C.esc(n.title)}</title>
    <style>body{font:16px/1.8 Georgia,serif;color:#222;max-width:640px;margin:40px auto;padding:0 20px}h1{font-size:28px}</style></head>
    <body><h1>${C.esc(n.title || 'Sem título')}</h1>${C.renderMarkdown(n.content, () => null)}
    <script>onload=()=>print()<\/script></body></html>`);
  w.document.close();
}
function poemImage(n) {
  const light = document.documentElement.dataset.theme === 'light';
  const lines = (n.content || '').split('\n');
  const perPage = 26, pages = Math.max(1, Math.ceil(lines.length / perPage));
  for (let p = 0; p < pages; p++) {
    const cv = document.createElement('canvas'); cv.width = 1080; cv.height = 1350;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = light ? '#f7f5ef' : '#171714'; ctx.fillRect(0, 0, 1080, 1350);
    ctx.fillStyle = light ? '#95613c' : '#d49a6a';
    ctx.font = '500 30px "DM Mono", monospace'; ctx.fillText('ENTRELINHAS', 90, 110);
    ctx.fillStyle = light ? '#302e28' : '#eeeae1';
    ctx.font = 'italic 600 54px "Playfair Display", Georgia, serif';
    wrapText(ctx, n.title || 'Sem título', 90, 200, 900, 64);
    ctx.font = '40px "DM Sans", sans-serif';
    ctx.fillStyle = light ? '#48463f' : '#cbc8bd';
    let y = 330;
    for (const line of lines.slice(p * perPage, (p + 1) * perPage)) {
      y = wrapText(ctx, line.replace(/^#+\s*/, ''), 90, y, 900, 58) + 6;
      if (y > 1230) break;
    }
    if (pages > 1) { ctx.font = '28px "DM Mono", monospace'; ctx.fillText(`${p + 1} / ${pages}`, 930, 1280); }
    cv.toBlob(blob => downloadBlob(blob, `${C.safeFileName(n.title)}${pages > 1 ? '-' + (p + 1) : ''}.png`), 'image/png');
  }
  toast(pages > 1 ? `Poema em ${pages} imagens, sem cortar versos.` : 'Imagem do poema baixada.');
}
function wrapText(ctx, text, x, y, maxW, lh) {
  const words = String(text).split(/\s+/).filter(Boolean);
  if (!words.length) return y + lh * 0.6;
  let line = '';
  for (const w of words) {
    if (ctx.measureText(line + ' ' + w).width > maxW && line) { ctx.fillText(line, x, y); y += lh; line = w; }
    else line = line ? line + ' ' + w : w;
  }
  ctx.fillText(line, x, y);
  return y + lh;
}
function downloadBlob(blob, name) {
  if (window.AndroidBridge && AndroidBridge.saveFile) {
    const reader = new FileReader();
    reader.onload = () => AndroidBridge.saveFile(name, blob.type || 'application/octet-stream', String(reader.result).split(',')[1] || '');
    reader.readAsDataURL(blob);
    toast('Arquivo salvo em Downloads.');
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ---------- pastas ---------- */
async function createFolder(parentId) {
  const name = await promptBox(parentId ? 'Nova subpasta' : 'Nova pasta', 'Nome da pasta', '', 'Criar');
  if (!name) return;
  const f = { id: C.uid(), name, parentId: parentId || null, createdAt: Date.now(), updatedAt: Date.now() };
  state.folders.push(f); if (parentId) state.expanded.add(parentId);
  state.expanded.add(f.id); putFolder(f); renderSidebar();
}
/* 3.1: pastas fora da interface (dados guardados, sem apagar nada) */
/* 2.7: primeiro card (barra de ícones) apagado a pedido do Jean.
   Ações seguem acessíveis: Nova nota no topo do menu, ＋ em PASTAS,
   seletor de ordem em TODAS AS NOTAS, × fechar, e expandir/recolher
   como botõezinhos discretos no título PASTAS. */

function folderToolAction(k) {
  if (k === 'note') createNote();
  if (k === 'sort') { $('#sortSelect').focus(); toast('Escolha a ordem em Todas as notas.'); }
  if (k === 'expand') { state.folders.forEach(f => state.expanded.add(f.id)); }
  if (k === 'collapse') { state.expanded.clear(); }
  if (k === 'close') closeSidebarMobile();
  localStorage.setItem('entrelinhas-expanded', JSON.stringify([...state.expanded]));
}
function folderMenu(id) {
  const f = folderById(id); if (!f) return;
  menuBox('▱ ' + f.name, [
    { label: '✎ Nova nota aqui', fn: () => { state.filter = { kind: 'folder', id }; createNote(null, id); } },
    { label: '▱＋ Nova subpasta', fn: () => createFolder(id) },
    { label: 'Renomear', fn: async () => { const name = await promptBox('Renomear pasta', 'Nome', f.name); if (name) { f.name = name; f.updatedAt = Date.now(); putFolder(f); renderSidebar(); } } },
    { label: 'Mover para dentro de…', fn: () => moveFolderMenu(f) },
    { label: '↑ Exportar pasta (.zip)', fn: () => exportZip(id) },
    { label: '⌫ Excluir pasta…', danger: true, fn: () => deleteFolderBox(f) }
  ]);
}
function moveFolderMenu(f) {
  const items = [{ label: '— Raiz (sem pasta mãe)', fn: () => { f.parentId = null; putFolder(f); renderSidebar(); } }];
  const walk = (pid, depth) => state.folders.filter(x => (x.parentId || null) === pid)
    .sort((a, b) => a.name.localeCompare(b.name)).forEach(x => {
      if (C.canMoveFolder(state.folders, f.id, x.id))
        items.push({ label: '　'.repeat(depth) + '▱ ' + x.name, fn: () => { f.parentId = x.id; state.expanded.add(x.id); putFolder(f); renderSidebar(); } });
      walk(x.id, depth + 1);
    });
  walk(null, 0);
  menuBox('Mover “' + f.name + '” para…', items);
}
function deleteFolderBox(f) {
  const ids = C.descendantIds(state.folders, f.id);
  const notes = state.notes.filter(n => ids.has(n.folderId));
  const d = modal(`<h2>Excluir “${C.esc(f.name)}”?</h2>
    <p>A pasta${ids.size > 1 ? ' e suas subpastas' : ''} some. As ${notes.length} nota(s) dentro dela:</p>
    <div class="menu-list">
      <button data-x="parent">Mover para ${f.parentId ? 'a pasta mãe' : 'a raiz'} (recomendado)</button>
      <button data-x="trash">Mandar para a lixeira</button>
      <button data-x="cancel">Cancelar</button>
    </div>`);
  d.querySelector('[data-x="cancel"]').onclick = closeModal;
  const run = mode => {
    notes.forEach(n => {
      if (mode === 'parent') n.folderId = f.parentId || null;
      else { n.trashed = true; }
      putNote(n);
    });
    for (const id of ids) delDoc('folders', id);
    state.folders = state.folders.filter(x => !ids.has(x.id));
    if (state.filter.kind === 'folder' && ids.has(state.filter.id)) state.filter = { kind: 'all' };
    closeModal(); renderAll(); toast('Pasta excluída.');
  };
  d.querySelector('[data-x="parent"]').onclick = () => run('parent');
  d.querySelector('[data-x="trash"]').onclick = () => run('trash');
}

/* ---------- anexos (Firestore em pedaços; limite honesto) ---------- */
const CHUNK = 600000; // caracteres base64 por documento (~450 KB binários)
const blobToBase64 = blob => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(',')[1] || '');
  r.onerror = rej; r.readAsDataURL(blob);
});
const base64ToBlob = (b64, type) => {
  const bin = atob(b64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: type || 'application/octet-stream' });
};
async function shrinkImage(file, keepOriginal = false) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return { blob: file, thumb: '' };
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85));
    const tScale = Math.min(1, 240 / Math.max(bmp.width, bmp.height));
    const tc = document.createElement('canvas');
    tc.width = Math.round(bmp.width * tScale); tc.height = Math.round(bmp.height * tScale);
    tc.getContext('2d').drawImage(bmp, 0, 0, tc.width, tc.height);
    return { blob: keepOriginal ? file : (blob && blob.size < file.size ? blob : file), thumb: tc.toDataURL('image/jpeg', 0.7) };
  } catch { return { blob: file, thumb: '' }; }
}
async function attachFiles(files, meta = {}) {
  const n = currentNote(); if (!n) { toast('Abra uma nota primeiro.'); return; }
  for (const file of files) {
    const { blob, thumb } = await shrinkImage(file, Boolean(meta.drawing));
    if (blob.size > ATTACH_LIMIT) {
      toast(`“${file.name}” passa de 5 MB — limite do plano grátis. Não anexei.`, 5000);
      continue;
    }
    const att = { id: C.uid(), noteId: n.id, name: file.name, type: blob.type || file.type || 'application/octet-stream',
      size: blob.size, thumb, chunks: 0, addedAt: Date.now(), ...meta };
    toast('Enviando ' + file.name + '…');
    try {
      const b64 = await blobToBase64(blob);
      const parts = [];
      for (let i = 0; i < b64.length; i += CHUNK) parts.push(b64.slice(i, i + CHUNK));
      att.chunks = parts.length;
      const writes = parts.map((data, idx) => ({ coll: 'attachments', id: att.id + '#' + idx, data: { noteId: n.id, idx, data } }));
      await state.db.batch(state.session.uid, writes);
      n.attachments = [...(n.attachments || []), att];
      n.updatedAt = Date.now(); putNote(n); renderAll();
      toast(meta.drawing ? 'Desenho guardado na nota.' : 'Anexo guardado na nota.');
    } catch (e) { toast('Falha no anexo: ' + e.message, 5000); }
  }
}
$('#attachInput').addEventListener('change', e => { attachFiles([...e.target.files]); e.target.value = ''; });
$('#editorBody').addEventListener('dragover', e => e.preventDefault());
$('#editorBody').addEventListener('drop', e => {
  e.preventDefault();
  if (e.dataTransfer.files.length) attachFiles([...e.dataTransfer.files]);
});
document.addEventListener('paste', e => {
  const files = [...(e.clipboardData ? e.clipboardData.files : [])];
  if (files.length && currentNote() && !$('#appView').hidden) attachFiles(files);
});
const attUrlCache = new Map();
async function attachmentBlob(att) {
  if (attUrlCache.has(att.id)) return attUrlCache.get(att.id);
  const docs = await state.db.queryEquals(state.session.uid, 'attachments', 'noteId', att.noteId || '');
  const mine = docs.filter(d => d.id.startsWith(att.id + '#')).sort((a, b) => a.idx - b.idx);
  if (!mine.length) throw new Error('Anexo não encontrado no servidor.');
  const blob = base64ToBlob(mine.map(d => d.data).join(''), att.type);
  attUrlCache.set(att.id, blob);
  return blob;
}
async function deleteAttachmentData(att) {
  const writes = [];
  for (let i = 0; i < (att.chunks || 1); i++) writes.push({ coll: 'attachments', id: att.id + '#' + i, delete: true });
  await state.db.batch(state.session.uid, writes);
  attUrlCache.delete(att.id);
}
function fmtSize(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }
function renderAttachments(n) {
  const box = $('#attachments');
  box.innerHTML = (n.attachments || []).map(a => `
    <div class="attachment" data-att="${a.id}">
      <div class="attachment-media" data-media></div>
      <div class="attachment-meta"><strong>${C.esc(a.name)}</strong><span>${C.esc(a.type || 'arquivo')} · ${fmtSize(a.size || 0)}</span>
        ${(a.drawing || /^desenho-/.test(a.name || '')) ? '<button data-att-draw>✎ Editar desenho</button>' : ''}<button data-att-open>Abrir</button><button data-att-down>Baixar</button><button data-att-del>Excluir</button></div>
    </div>`).join('');
  box.querySelectorAll('[data-att]').forEach(el => {
    const att = n.attachments.find(a => a.id === el.dataset.att);
    const media = el.querySelector('[data-media]');
    if (att.type.startsWith('image/') && att.thumb) media.innerHTML = `<img src="${att.thumb}" alt="${C.esc(att.name)}">`;
    const load = async () => URL.createObjectURL(await attachmentBlob(att));
    if (att.type.startsWith('audio/') || att.type.startsWith('video/') || att.type.startsWith('image/')) {
      load().then(url => {
        media.innerHTML = att.type.startsWith('image/') ? `<img src="${url}" alt="${C.esc(att.name)}">`
          : att.type.startsWith('audio/') ? `<audio controls src="${url}"></audio>`
          : `<video controls playsinline src="${url}"></video>`;
      }).catch(() => { media.innerHTML = '<p class="notes-empty">Não consegui carregar o anexo agora.</p>'; });
    }
    const drawBtn = el.querySelector('[data-att-draw]');
    if (drawBtn) drawBtn.onclick = () => drawBox(n, att);
    el.querySelector('[data-att-open]').onclick = async () => {
      try { window.open(await load(), '_blank'); } catch (e) { toast(e.message); }
    };
    el.querySelector('[data-att-down]').onclick = async () => {
      try { downloadBlob(await attachmentBlob(att), att.name); } catch (e) { toast(e.message); }
    };
    el.querySelector('[data-att-del]').onclick = async () => {
      if (!await confirmBox('Excluir anexo?', `“${C.esc(att.name)}” sai da nota e do servidor.`, 'Excluir', true)) return;
      n.attachments = n.attachments.filter(a => a.id !== att.id);
      putNote(n); renderAll();
      deleteAttachmentData(att).catch(() => {});
    };
  });
}

/* ---------- preview automático de links ---------- */
const previewLoading = new Set();
let fetchSeq = 0; const fetchWaiters = new Map();
window.__entrelinhasFetchReply = (id, status, body) => {
  const w = fetchWaiters.get(id); if (!w) return; fetchWaiters.delete(id);
  if (status >= 200 && status < 300) w.resolve(body); else w.reject(new Error('preview ' + status));
};
function nativeFetchText(url) {
  return new Promise((resolve, reject) => {
    const id = ++fetchSeq;
    fetchWaiters.set(id, { resolve, reject });
    AndroidBridge.fetchText(id, url);
    setTimeout(() => { if (fetchWaiters.delete(id)) reject(new Error('tempo esgotado')); }, 20000);
  });
}
function parseOpenGraph(html, host) {
  const meta = prop => {
    const re1 = new RegExp('<meta[^>]+(?:property|name)=["\']' + prop + '["\'][^>]+content=["\']([^"\']*)', 'i');
    const re2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]+(?:property|name)=["\']' + prop + '["\']', 'i');
    const m = html.match(re1) || html.match(re2);
    return m ? m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'") : '';
  };
  const title = meta('og:title') || meta('twitter:title') ||
    ((html.match(/<title[^>]*>([^<]+)/i) || [])[1] || '').trim();
  if (!title) return null;
  return { title, description: meta('og:description') || meta('description'),
    image: meta('og:image') || meta('twitter:image'), site: meta('og:site_name') || host };
}
async function fetchPreview(url) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const fallback = { url, title: host, description: url, image: '', site: host, edited: false, fallback: true };
  try {
    let data = null;
    if (window.AndroidBridge && AndroidBridge.fetchText) {
      const html = await nativeFetchText(url).catch(() => '');
      if (html) data = parseOpenGraph(html, host);
    }
    if (/youtube\.com|youtu\.be/.test(host)) {
      const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url));
      if (r.ok) { const j = await r.json(); data = { title: j.title, description: j.author_name || '', image: j.thumbnail_url || '', site: 'YouTube' }; }
    } else if (/spotify\.com/.test(host)) {
      const r = await fetch('https://open.spotify.com/oembed?url=' + encodeURIComponent(url));
      if (r.ok) { const j = await r.json(); data = { title: j.title, description: '', image: j.thumbnail_url || '', site: 'Spotify' }; }
    }
    if (!data) {
      // Microlink lê os metadados públicos (Open Graph) — plano grátis tem cota diária.
      const r = await fetch('https://api.microlink.io/?url=' + encodeURIComponent(url));
      if (r.ok) {
        const j = await r.json();
        if (j.status === 'success' && j.data) data = {
          title: j.data.title || host, description: j.data.description || '',
          image: (j.data.image && j.data.image.url) || (j.data.logo && j.data.logo.url) || '',
          site: j.data.publisher || host
        };
      }
    }
    return data ? { url, edited: false, fallback: false, ...data } : fallback;
  } catch { return fallback; }
}
async function syncLinkPreviews(n) {
  const urls = C.extractUrls(n.content).filter(C.isPublicHttpUrl);
  n.previews = (n.previews || []).filter(p => urls.includes(p.url));
  const missing = urls.filter(u => !n.previews.some(p => p.url === u) && !previewLoading.has(u));
  if (currentNote() && currentNote().id === n.id) renderLinkCards(n, missing);
  for (const url of missing) {
    previewLoading.add(url);
    const pv = await fetchPreview(url);
    previewLoading.delete(url);
    if (!C.extractUrls(n.content).includes(url)) continue;
    n.previews = [...(n.previews || []).filter(p => p.url !== url), pv];
    putNote(n);
    if (currentNote() && currentNote().id === n.id) { renderLinkCards(n); renderNoteList(); }
  }
}
function renderLinkCards(n, loading = []) {
  const box = $('#linkCards');
  const cards = (n.previews || []).map(p => `
    <div class="link-card" data-url="${C.esc(p.url)}">
      ${p.image ? `<img src="${C.esc(p.image)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
      <div class="link-card-main">
        <div class="link-card-site">${C.esc(p.site || '')}</div>
        <div class="link-card-title">${C.esc(p.title || p.url)}</div>
        ${p.description ? `<div class="link-card-desc">${C.esc(p.description)}</div>` : ''}
        <div class="link-card-actions">
          <a href="${C.esc(p.url)}" target="_blank" rel="noopener noreferrer">Abrir</a>
          <button data-pv-edit>Editar</button><button data-pv-refresh>Atualizar</button><button data-pv-remove>Remover preview</button>
        </div>
      </div>
    </div>`).join('');
  box.innerHTML = cards + loading.map(u =>
    `<div class="link-card loading"><span class="spinner"></span> Lendo ${C.esc(new URL(u).hostname)}…</div>`).join('');
  box.querySelectorAll('[data-url]').forEach(card => {
    const url = card.dataset.url;
    card.querySelector('[data-pv-remove]').onclick = () => {
      n.previews = n.previews.filter(p => p.url !== url); putNote(n); renderLinkCards(n);
      toast('Preview removido. O link continua no texto.');
    };
    card.querySelector('[data-pv-refresh]').onclick = async () => {
      n.previews = n.previews.filter(p => p.url !== url); renderLinkCards(n, [url]);
      const pv = await fetchPreview(url);
      n.previews = [...n.previews, pv]; putNote(n); renderLinkCards(n);
    };
    card.querySelector('[data-pv-edit]').onclick = () => {
      const p = n.previews.find(x => x.url === url);
      const d = modal(`<h2>Editar preview</h2>
        <label>Título</label><input type="text" id="pvTitle" value="${C.esc(p.title || '')}">
        <label>Descrição</label><textarea id="pvDesc" rows="3">${C.esc(p.description || '')}</textarea>
        <label>Imagem (endereço)</label><input type="text" id="pvImg" value="${C.esc(p.image || '')}">
        <div class="modal-actions"><button class="btn" data-x="0">Cancelar</button><button class="btn primary" data-x="1">Salvar</button></div>`);
      d.querySelector('[data-x="0"]').onclick = closeModal;
      d.querySelector('[data-x="1"]').onclick = () => {
        p.title = d.querySelector('#pvTitle').value.trim();
        p.description = d.querySelector('#pvDesc').value.trim();
        p.image = d.querySelector('#pvImg').value.trim();
        p.edited = true; p.fallback = false;
        putNote(n); closeModal(); renderLinkCards(n);
      };
    };
  });
}

/* ---------- importar / exportar ---------- */
async function exportZip() {
  const enc = new TextEncoder();
  const notes = liveNotes();
  if (!notes.length) { toast('Nenhuma nota para exportar aqui.'); return; }
  toast('Preparando o ZIP…');
  const files = []; const used = new Set(); let skippedAtt = 0;
  for (const n of notes) {
    const dir = [];
    let name = [...dir, C.safeFileName(n.title) + '.md'].join('/');
    let i = 2; while (used.has(name)) name = [...dir, `${C.safeFileName(n.title)} (${i++}).md`].join('/');
    used.add(name);
    let md = C.noteToMarkdown(n, []);
    for (const a of n.attachments || []) {
      try {
        const blob = await attachmentBlob(a);
        const attName = [...dir, 'anexos', C.safeFileName(a.name.replace(/\.[^.]+$/, '')) + (a.name.match(/\.[^.]+$/) || [''])[0]].join('/');
        files.push({ name: attName, data: new Uint8Array(await blob.arrayBuffer()) });
        md += `\n![${a.name}](anexos/${attName.split('/').pop()})\n`;
      } catch { skippedAtt++; }
    }
    files.push({ name, data: enc.encode(md) });
  }
  const zip = C.zipStore(files);
  downloadBlob(new Blob([zip], { type: 'application/zip' }), 'entrelinhas.zip');
  toast(skippedAtt ? `ZIP pronto. ${skippedAtt} anexo(s) não puderam ir.` : 'ZIP pronto, com anexos.');
}
$('#exportAllBtn').onclick = () => exportZip();
$('#importMdBtn').onclick = () => $('#mdFileInput').click();
$('#mdFileInput').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  let count = 0;
  for (const f of files) {
    const { title, content } = C.parseMarkdownFile(await f.text(), f.name);
    const n = newNoteData({ title, content });
    state.notes.unshift(n); putNote(n); count++;
  }
  renderAll(); toast(count + ' nota(s) importada(s).');
});
async function importEntries(entries) { // [{path, text}]
  const md = entries.filter(e => /\.(md|markdown)$/i.test(e.path));
  const ignored = entries.length - md.length;
  if (!md.length) { toast('Não achei arquivos Markdown aí.'); return; }
  const folderPaths = new Set(md.map(e => e.path.split('/').slice(0, -1).join('/')).filter(Boolean));
  const ok = await confirmBox('Importar pasta?',
    `${md.length} nota(s) em ${folderPaths.size} pasta(s)${ignored ? ` · ${ignored} arquivo(s) ignorado(s) (não é Markdown)` : ''}. Nada do que você tem é apagado.`,
    'Importar');
  if (!ok) return;
  const folderCache = new Map();
  const ensureFolder = path => {
    if (!path) return null;
    if (folderCache.has(path)) return folderCache.get(path);
    const parts = path.split('/');
    const parentId = ensureFolder(parts.slice(0, -1).join('/'));
    let f = state.folders.find(x => (x.parentId || null) === parentId && C.norm(x.name) === C.norm(parts[parts.length - 1]));
    if (!f) {
      f = { id: C.uid(), name: parts[parts.length - 1], parentId, createdAt: Date.now(), updatedAt: Date.now() };
      state.folders.push(f); putFolder(f);
    }
    folderCache.set(path, f.id);
    return f.id;
  };
  for (const e of md) {
    const { title, content } = C.parseMarkdownFile(e.text, e.path.split('/').pop());
    const folderId = ensureFolder(e.path.split('/').slice(0, -1).join('/'));
    const n = newNoteData({ title, content, folderId });
    state.notes.unshift(n); putNote(n);
  }
  renderAll(); toast(md.length + ' nota(s) importada(s) com as pastas.');
}
/* backup completo */
$('#backupBtn').onclick = () => {
  menuBox('Backup completo', [
    { label: '↓ Exportar backup (.json)', fn: exportBackup },
    { label: '↑ Importar backup', fn: () => $('#backupFileInput').click() }
  ]);
};
async function exportBackup() {
  toast('Preparando o backup…');
  const attachments = []; let attBytes = 0, skipped = 0;
  for (const n of state.notes) for (const a of n.attachments || []) {
    if (attBytes + (a.size || 0) > 35 * 1024 * 1024) { skipped++; continue; }
    try {
      const blob = await attachmentBlob(a);
      attachments.push({ noteId: n.id, meta: a, data: await blobToBase64(blob) });
      attBytes += a.size || 0;
    } catch { skipped++; }
  }
  const depth = f => C.folderPath(state.folders, f.id).length;
  const backup = { app: 'entrelinhas', version: 1, exportedAt: new Date().toISOString(),
    folders: state.folders.map(f => ({ ...f, depth: depth(f) })),
    notes: state.notes, versions: state.versions, attachments };
  downloadBlob(new Blob([JSON.stringify(backup)], { type: 'application/json' }),
    'entrelinhas-backup-' + new Date().toISOString().slice(0, 10) + '.json');
  toast(skipped ? `Backup pronto. ${skipped} anexo(s) ficaram fora (limite de 35 MB).` : 'Backup completo pronto.', 5000);
}
$('#backupFileInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  let backup;
  try { backup = JSON.parse(await f.text()); } catch { toast('Arquivo de backup inválido.'); return; }
  if (backup.app !== 'entrelinhas' || !Array.isArray(backup.notes)) { toast('Este arquivo não é um backup do Entrelinhas.'); return; }
  const d = modal(`<h2>Importar backup</h2>
    <p>${backup.notes.length} nota(s), ${(backup.folders || []).length} pasta(s), ${(backup.attachments || []).length} anexo(s) — de ${C.esc(String(backup.exportedAt || '').slice(0, 10))}.</p>
    <div class="menu-list">
      <button data-x="merge">Mesclar sem duplicar (recomendado)</button>
      <button data-x="replace" class="danger">Substituir tudo pelo backup</button>
      <button data-x="cancel">Cancelar</button>
    </div>`);
  d.querySelector('[data-x="cancel"]').onclick = closeModal;
  d.querySelector('[data-x="merge"]').onclick = async () => { closeModal(); await applyBackup(backup, false); };
  d.querySelector('[data-x="replace"]').onclick = async () => {
    closeModal();
    if (await confirmBox('Substituir tudo?', 'Suas notas atuais saem e entram as do backup. Isso não tem volta — exporte um backup antes se tiver dúvida.', 'Substituir tudo', true))
      await applyBackup(backup, true);
  };
});
async function applyBackup(backup, replace) {
  toast('Importando…');
  const uid = state.session.uid;
  if (replace) {
    const writes = [
      ...state.notes.map(n => ({ coll: 'notes', id: n.id, delete: true })),
      ...state.folders.map(f => ({ coll: 'folders', id: f.id, delete: true })),
      ...state.versions.map(v => ({ coll: 'versions', id: v.id, delete: true }))
    ];
    await state.db.batch(uid, writes).catch(() => {});
    state.notes = []; state.folders = []; state.versions = []; state.selectedId = null;
  }
  const merged = C.mergeBackup({ notes: state.notes, folders: state.folders },
    { notes: backup.notes, folders: backup.folders || [] });
  const noteIdMap = new Map();
  // Casa notas do backup com as criadas na mescla pela assinatura.
  const sig = n => C.norm(n.title) + '|' + C.norm(n.content).slice(0, 400) + '|' + (n.content || '').length;
  const createdBySig = new Map(merged.newNotes.map(n => [sig(n), n.id]));
  for (const bn of backup.notes) if (createdBySig.has(sig(bn))) noteIdMap.set(bn.id, createdBySig.get(sig(bn)));
  state.folders = merged.folders;
  state.notes = [...merged.newNotes, ...state.notes];
  const writes = [
    ...merged.newFolders.map(f => ({ coll: 'folders', id: f.id, data: f })),
    ...merged.newNotes.map(n => ({ coll: 'notes', id: n.id, data: n }))
  ];
  // Anexos: reenvia os pedaços com ids novos e atualiza a meta na nota.
  for (const att of backup.attachments || []) {
    const newNoteId = noteIdMap.get(att.noteId);
    if (!newNoteId) continue;
    const note = noteById(newNoteId);
    const meta = { ...att.meta, id: C.uid(), noteId: newNoteId };
    const parts = [];
    for (let i = 0; i < att.data.length; i += CHUNK) parts.push(att.data.slice(i, i + CHUNK));
    meta.chunks = parts.length;
    parts.forEach((data, idx) => writes.push({ coll: 'attachments', id: meta.id + '#' + idx, data: { noteId: newNoteId, idx, data } }));
    note.attachments = [...(note.attachments || []).filter(a => a.name !== meta.name), meta];
    writes.push({ coll: 'notes', id: note.id, data: note });
  }
  const versions = (backup.versions || []).filter(v => noteIdMap.has(v.noteId))
    .map(v => ({ ...v, id: C.uid(), noteId: noteIdMap.get(v.noteId) }));
  state.versions = [...state.versions, ...versions];
  versions.forEach(v => writes.push({ coll: 'versions', id: v.id, data: v }));
  try { await state.db.batch(uid, writes); }
  catch (e) { writes.forEach(w => enqueue(w.delete ? w : { coll: w.coll, id: w.id, data: w.data })); }
  saveCache(); renderAll();
  toast(`Backup importado: ${merged.newNotes.length} nota(s) nova(s), ${merged.skipped} já existia(m).`, 5000);
}

/* ---------- Apoie o projeto ---------- */
$('#apoieBtn').onclick = () => {
  const pix = window.ENTRELINHAS_PIX;
  const d = modal(`<div class="pix-box"><h2>Apoie o projeto</h2>
    <p>O Entrelinhas é grátis para todo mundo. Se ele te ajuda, contribua com qualquer valor pelo Pix.</p>
    <div class="pix-qr"><svg viewBox="0 0 ${pix.qrSize} ${pix.qrSize}" role="img" aria-label="QR Pix">
      <rect width="${pix.qrSize}" height="${pix.qrSize}" fill="#fff"/><path d="${pix.qrPath}" fill="#111"/></svg></div>
    <p class="pix-key">${C.esc(pix.key)}</p>
    <div class="modal-actions" style="justify-content:center">
      <button class="btn" data-x="key">Copiar chave</button>
      <button class="btn primary" data-x="code">Copiar código Pix</button>
      <button class="btn" data-x="close">Fechar</button>
    </div></div>`);
  d.querySelector('[data-x="close"]').onclick = closeModal;
  d.querySelector('[data-x="key"]').onclick = () => copyText(pix.key, 'Chave Pix copiada.');
  d.querySelector('[data-x="code"]').onclick = () => copyText(pix.payload, 'Código Pix copiado. Cole no seu banco.');
};
$('#downloadAppBtn').onclick = () => { location.href = 'entrelinhas.apk'; };

/* ---------- busca ---------- */
let searchIndex = 0;
function openSearch() {
  $('#searchOverlay').hidden = false;
  $('#searchInput').value = ''; renderSearch('');
  setTimeout(() => $('#searchInput').focus(), 30);
}
function closeSearch() { $('#searchOverlay').hidden = true; }
$('#searchButton').onclick = openSearch;
$('#searchOverlay').addEventListener('click', e => { if (e.target.id === 'searchOverlay') closeSearch(); });
function searchNotes(q) {
  const needle = C.norm(q.replace(/^#/, ''));
  const base = liveNotes().filter(n => !n.archived);
  if (!needle) return base.slice(0, 12);
  const byExtra = new Set(X.searchNotes(base.map(n => ({ ...n, content: displayContent(n) })), q).map(n => n.id));
  return base.filter(n => byExtra.has(n.id) ||
    (n.previews || []).some(p => C.norm(p.title + ' ' + p.site + ' ' + p.url).includes(needle))).slice(0, 30);
}
function renderSearch(q) {
  const results = searchNotes(q);
  searchIndex = Math.min(searchIndex, Math.max(0, results.length - 1));
  $('#searchResults').innerHTML = results.length ? results.map((n, i) => `
    <button class="search-result ${i === searchIndex ? 'active' : ''}" data-search-note="${n.id}">
      <span class="result-title">${n.locked ? '⚿ ' : ''}${C.esc(n.title || 'Sem título')}</span>
      <span class="result-preview">${C.esc((n.content || '').replace(/\s+/g, ' ').slice(0, 110))}</span>
    </button>`).join('')
    : '<div class="search-no-results">Nada encontrado.</div>';
  $$('#searchResults [data-search-note]').forEach(b => b.onclick = () => { closeSearch(); openNote(b.dataset.searchNote); });
}
$('#searchInput').addEventListener('input', e => { searchIndex = 0; renderSearch(e.target.value); });
$('#searchInput').addEventListener('keydown', e => {
  const results = $$('#searchResults [data-search-note]');
  if (e.key === 'ArrowDown') { e.preventDefault(); searchIndex = Math.min(searchIndex + 1, results.length - 1); renderSearch(e.target.value); }
  if (e.key === 'ArrowUp') { e.preventDefault(); searchIndex = Math.max(searchIndex - 1, 0); renderSearch(e.target.value); }
  if (e.key === 'Enter' && results[searchIndex]) { closeSearch(); openNote(results[searchIndex].dataset.searchNote); }
  if (e.key === 'Escape') closeSearch();
});
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); if (state.session) createNote(); }
  if (e.key === 'Escape') { closeSearch(); closeModal(); }
});

/* ---------- mapa de ideias ---------- */
const mapState = { scale: 1, x: 0, y: 0, drag: null, pinch: 0, pos: new Map(), linkMode: false, linkFrom: null };
function openLocalMap(n) {
  state.mapLocalId = n.id; state.mapTag = ''; state.mapCollection = '';
  state.view = 'graph'; showView(); renderMap(); closeSidebarMobile();
}
function mapNotes() {
  let list = liveNotes().filter(n => !n.archived);
  if (state.mapLocalId) {
    const center = list.find(n => n.id === state.mapLocalId);
    if (center) {
      const titles = new Set(C.extractLinks(displayContent(center)).map(t => C.norm(t)));
      list = list.filter(n => n.id === center.id || titles.has(C.norm(n.title)) ||
        C.extractLinks(displayContent(n)).some(t => C.norm(t) === C.norm(center.title)));
    }
  }
  if (state.mapTag) list = list.filter(n => C.noteHasTag(n, state.mapTag));
  if (state.mapCollection) list = list.filter(n => X.noteCollections(n).some(c => C.norm(c) === C.norm(state.mapCollection)));
  return list;
}
function renderMapFilters() {
  const tags = C.tagCounts(liveNotes().filter(n => !n.archived));
  $('#mapTagFilter').innerHTML = '<option value="">Todas as #etiquetas</option>' +
    tags.map(t => `<option value="${C.esc(t.tag)}" ${state.mapTag === t.tag ? 'selected' : ''}>#${C.esc(t.tag)}</option>`).join('');
  const cols = X.collectionNames(liveNotes().filter(n => !n.archived));
  $('#mapCollectionFilter').innerHTML = '<option value="">Todas as coleções</option>' +
    cols.map(c => `<option value="${C.esc(c.name)}" ${state.mapCollection === c.name ? 'selected' : ''}>❏ ${C.esc(c.name)}</option>`).join('');
  $('#mapClearFilter').hidden = !(state.mapTag || state.mapCollection || state.mapLocalId);
  const mh = document.querySelector('#graphView h1'); if (mh) mh.textContent = state.mapLocalId ? 'Mapa local' : 'Mapa de ideias';
}
$('#mapTagFilter').onchange = e => { state.mapTag = e.target.value; renderMap(); };
$('#mapCollectionFilter').onchange = e => { state.mapCollection = e.target.value; renderMap(); };
$('#mapClearFilter').onclick = () => { state.mapTag = ''; state.mapCollection = ''; state.mapLocalId = ''; renderMap(); };
function renderMap() {
  renderMapFilters();
  const notes = mapNotes();
  const canvas = $('#graphCanvas'), svg = $('#graphSvg');
  const W = canvas.clientWidth || 800, H = canvas.clientHeight || 500;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const byTitle = new Map(notes.map(n => [C.norm(n.title), n]));
  const pos = mapState.pos;
  notes.forEach((n, i) => {
    if (pos.has(n.id)) return;
    const angle = (i / Math.max(1, notes.length)) * Math.PI * 2;
    const r = Math.min(W, H) * (notes.length === 1 ? 0 : 0.33);
    pos.set(n.id, { x: W / 2 + Math.cos(angle) * r, y: H / 2 + Math.sin(angle) * r });
  });
  let edges = '';
  for (const n of notes) for (const t of C.extractLinks(n.content)) {
    const target = byTitle.get(C.norm(t));
    if (!target || target.id === n.id) continue;
    const a = pos.get(n.id), b = pos.get(target.id);
      edges += `<line class="graph-edge" data-edge-from="${n.id}" data-edge-to="${target.id}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>` +
        `<line class="graph-edge-hit" data-edge-from="${n.id}" data-edge-to="${target.id}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"><title>Tirar ligação</title></line>`;
  }
  const nodes = notes.map(n => {
    const p = pos.get(n.id);
    const label = (n.title || 'Sem título').slice(0, 26);
    return `<g class="graph-node ${n.id === state.selectedId ? 'is-selected' : ''} ${mapState.linkFrom === n.id ? 'link-from' : ''}" data-map-note="${n.id}" transform="translate(${p.x},${p.y})">
      <circle r="11"></circle><text y="26">${C.esc(label)}</text></g>`;
  }).join('');
  svg.innerHTML = `<g id="mapWorld" transform="translate(${mapState.x},${mapState.y}) scale(${mapState.scale})">${edges}${nodes}</g>`;
  $('#graphEmpty').hidden = edges.length > 0;
  $('#graphTotal').textContent = notes.length + (notes.length === 1 ? ' nota' : ' notas');
  svg.querySelectorAll('[data-map-note]').forEach(g => wireMapNode(g, svg));
  svg.querySelectorAll('.graph-edge-hit').forEach(l => l.onclick = async e => {
    e.stopPropagation();
    const from = noteById(l.dataset.edgeFrom), to = noteById(l.dataset.edgeTo);
    if (!from || !to) return;
    if (!await confirmBox('Tirar ligação?', `Tirar [[${C.esc(to.title || 'Sem título')}]] de “${C.esc(from.title || 'Sem título')}”?`, 'Tirar', true)) return;
    removeMapLink(from, to); renderMap(); renderSidebar();
    toast('Ligação tirada.');
  });
}
function addMapLink(from, to) {
  if (!from || !to || from.id === to.id) return false;
  const title = (to.title || '').trim(); if (!title) return false;
  if (C.extractLinks(from.content || '').some(t => C.norm(t) === C.norm(title))) return false;
  from.content = (from.content || '').replace(/\s*$/, '') + `\n\n[[${title}]]\n`;
  from.updatedAt = Date.now(); putNote(from);
  return true;
}
function removeMapLink(from, to) {
  const title = (to.title || '').trim(); if (!title) return;
  const re = new RegExp('\\[\\[\\s*' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\]\\]', 'gi');
  from.content = (from.content || '').replace(re, '').replace(/\n{3,}/g, '\n\n');
  from.updatedAt = Date.now(); putNote(from);
}
function setLinkMode(on, fromId = null) {
  mapState.linkMode = on; mapState.linkFrom = fromId;
  const b = $('#mapLinkMode');
  if (b) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    b.textContent = on ? (fromId ? 'Toque na outra nota…' : 'Toque na primeira nota…') : 'Ligar notas'; }
  renderMap();
}
$('#mapLinkMode').onclick = () => setLinkMode(!mapState.linkMode);
function wireMapNode(g, svg) {
  const id = g.dataset.mapNote;
  let sx = 0, sy = 0, moved = false, timer = null, longFired = false;
  g.addEventListener('pointerdown', e => {
    e.stopPropagation();
    sx = e.clientX; sy = e.clientY; moved = false; longFired = false;
    timer = setTimeout(() => { longFired = true; if (navigator.vibrate) navigator.vibrate(35);
      setLinkMode(true, id); toast('Agora toque na nota para ligar.'); }, 550);
    const onMove = ev => {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) { moved = true; clearTimeout(timer); }
      if (!moved || mapState.linkMode) return;
      const rect = svg.getBoundingClientRect();
      const p = { x: (ev.clientX - rect.left - mapState.x) / mapState.scale,
                  y: (ev.clientY - rect.top - mapState.y) / mapState.scale };
      mapState.pos.set(id, p);
      g.setAttribute('transform', `translate(${p.x},${p.y})`);
      svg.querySelectorAll(`[data-edge-from="${id}"],[data-edge-to="${id}"]`).forEach(l => {
        if (l.dataset.edgeFrom === id) { l.setAttribute('x1', p.x); l.setAttribute('y1', p.y); }
        if (l.dataset.edgeTo === id) { l.setAttribute('x2', p.x); l.setAttribute('y2', p.y); }
      });
    };
    const finish = () => {
      clearTimeout(timer);
      g.removeEventListener('pointermove', onMove);
      g.removeEventListener('pointerup', finish);
      g.removeEventListener('pointercancel', finish);
      if (moved || longFired) return;
      if (mapState.linkMode) {
        if (!mapState.linkFrom) { setLinkMode(true, id); return; }
        if (mapState.linkFrom === id) { setLinkMode(true, null); return; }
        const from = noteById(mapState.linkFrom), to = noteById(id);
        const made = addMapLink(from, to);
        setLinkMode(false);
        toast(made ? `Ligado: “${from.title || 'Sem título'}” → “${to.title || 'Sem título'}”. Toque na linha para tirar.`
                   : 'Essas notas já estão ligadas.');
        renderSidebar(); return;
      }
      openNote(id);
    };
    g.addEventListener('pointermove', onMove);
    g.addEventListener('pointerup', finish);
    g.addEventListener('pointercancel', finish);
  });
}
function applyMapTransform() {
  const w = $('#mapWorld');
  if (w) w.setAttribute('transform', `translate(${mapState.x},${mapState.y}) scale(${mapState.scale})`);
}
$('#zoomIn').onclick = () => { mapState.scale = Math.min(2.5, mapState.scale * 1.2); applyMapTransform(); };
$('#zoomOut').onclick = () => { mapState.scale = Math.max(0.4, mapState.scale / 1.2); applyMapTransform(); };
$('#zoomFit').onclick = () => { mapState.scale = 1; mapState.x = 0; mapState.y = 0; applyMapTransform(); };
(function mapGestures() {
  const canvas = $('#graphCanvas');
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    mapState.scale = Math.max(0.4, Math.min(2.5, mapState.scale * (e.deltaY < 0 ? 1.1 : 0.9)));
    applyMapTransform();
  }, { passive: false });
  canvas.addEventListener('pointerdown', e => {
    if (e.target.closest('[data-map-note]')) return;
    mapState.drag = { x: e.clientX - mapState.x, y: e.clientY - mapState.y };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', e => {
    if (!mapState.drag) return;
    mapState.x = e.clientX - mapState.drag.x;
    mapState.y = e.clientY - mapState.drag.y;
    applyMapTransform();
  });
  canvas.addEventListener('pointerup', () => { mapState.drag = null; });
  canvas.addEventListener('touchmove', e => {
    if (e.touches.length === 2) {
      e.preventDefault();
      const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      if (mapState.pinch) mapState.scale = Math.max(0.4, Math.min(2.5, mapState.scale * d / mapState.pinch));
      mapState.pinch = d; applyMapTransform();
    }
  }, { passive: false });
  canvas.addEventListener('touchend', () => { mapState.pinch = 0; });
})();

/* ---------- lateral no celular / início ---------- */
function closeSidebarMobile() {
  $('#sidebar').classList.remove('open');
  $('#scrim').classList.remove('show');
}
function openSidebarMobile() { $('#sidebar').classList.add('open'); $('#scrim').classList.add('show'); }
$('#menuToggle').addEventListener('click', openSidebarMobile);
$('#closeSidebar').addEventListener('click', closeSidebarMobile);
$('#scrim').addEventListener('click', closeSidebarMobile);
$('#notesHeading').addEventListener('click', () => setFilter({ kind: 'all' }, 'Todas as notas'));
/* deslizar da borda esquerda abre o menu */
let edgeX = null;
document.addEventListener('touchstart', e => { edgeX = e.touches[0].clientX < 28 ? e.touches[0].clientX : null; }, { passive: true });
document.addEventListener('touchmove', e => {
  if (edgeX !== null && e.touches[0].clientX - edgeX > 55) { openSidebarMobile(); edgeX = null; }
}, { passive: true });
document.addEventListener('touchend', () => { edgeX = null; }, { passive: true });
function renderAll() { renderSidebar(); renderEditor(); if (state.view === 'graph') renderMap();
  if (state.view === 'grid') renderGrid(); if (state.view === 'calendar') renderCalendar();
  if (state.view === 'kanban') renderKanban(); syncReminders(); syncWidget(); }
window.addEventListener('resize', () => { if (state.view === 'graph') renderMap(); });

if (!isApp && 'serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
window.__entrelinhasBack = () => {
  if (!$('#modalOverlay').hidden) { closeModal(); return true; }
  if (!$('#searchOverlay').hidden) { closeSearch(); return true; }
  if (document.body.classList.contains('focus-mode')) { $('#focusExit').click(); return true; }
  if ($('#sidebar').classList.contains('open')) { closeSidebarMobile(); return true; }
  return false;
};
window.__entrelinhasSharedText = text => {
  if (!text || !state.session || !state.emailVerified) { window.__entrelinhasPendingShare = text; return; }
  const n = newNoteData({ title: '', content: text });
  state.notes.unshift(n); putNote(n); openNote(n.id);
  toast('Texto compartilhado virou nota.');
};

/* ============================================================
   "Coloca tudo" (Anytype/Notion/Keep/Notas iOS) — itens 1–19.
   Limites honestos declarados na tela onde a função depende do
   aparelho/serviço: widget e biometria só no APK; transcrição
   depende do serviço do aparelho; OCR só onde o navegador tem
   TextDetector; E2EE real nas notas bloqueadas (WebCrypto),
   não na conta inteira (quebraria busca/preview/recuperação).
   ============================================================ */
const unlocked = new Map(); // id -> {plain, password} só nesta sessão
const displayContent = n => (n.locked ? (unlocked.get(n.id)?.plain ?? '') : (n.content || ''));
function saveSmart() { localStorage.setItem('entrelinhas-smart', JSON.stringify(state.smartFolders)); }
function saveEmptyCollections() { localStorage.setItem('entrelinhas-collections', JSON.stringify(state.emptyCollections)); }

/* --- 1 cor por nota + busca por cor / 17 coleções / 6 pastas inteligentes --- */
function allCollectionNames() {
  const cols = X.collectionNames(liveNotes().filter(n => !n.archived));
  for (const name of state.emptyCollections)
    if (!cols.some(c => C.norm(c.name) === C.norm(name))) cols.push({ name, count: 0 });
  return cols;
}
function renderCollectionsSmart() {
  const cols = allCollectionNames();
  const cl = $('#collectionList'); if (!cl) return;
  cl.innerHTML = cols.length ? cols.map(c =>
    `<div class="collection-row ${state.filter.kind === 'collection' && state.filter.name === c.name ? 'active' : ''}">
      <button class="nav-item collection-main" data-collection="${C.esc(c.name)}">
      <span class="nav-symbol">❏</span> ${C.esc(c.name)} <span class="count">${c.count}</span></button>
      <button class="row-menu" data-collection-menu="${C.esc(c.name)}" aria-label="Opções da coleção ${C.esc(c.name)}">⋯</button></div>`).join('')
    : '<button class="collection-empty" id="collectionEmpty">❏ Nenhuma coleção ainda.<br><strong>Criar a primeira coleção</strong></button>';
  $$('#collectionList [data-collection]').forEach(b => b.onclick = () =>
    setFilter({ kind: 'collection', name: b.dataset.collection }, 'Coleção: ' + b.dataset.collection));
  $$('#collectionList [data-collection-menu]').forEach(b => b.onclick = e => {
    e.stopPropagation(); collectionMenu(b.dataset.collectionMenu); });
  const empty = $('#collectionEmpty'); if (empty) empty.onclick = () => createCollection();
}
async function createCollection() {
  const name = await promptBox('Nova coleção', 'Nome da coleção', '', 'Criar');
  if (!name || !name.trim()) return;
  if (!state.emptyCollections.some(c => C.norm(c) === C.norm(name.trim())))
    state.emptyCollections.push(name.trim());
  saveEmptyCollections(); renderSidebar();
  toast('Coleção criada. Ponha notas nela segurando a nota › Coleções.');
}
function collectionMenu(name) {
  menuBox('❏ ' + name, [
    { label: 'Ver notas da coleção', fn: () => setFilter({ kind: 'collection', name }, 'Coleção: ' + name) },
    { label: 'Renomear coleção', fn: async () => {
        const novo = await promptBox('Renomear coleção', 'Nome', name);
        if (!novo || !novo.trim() || novo.trim() === name) return;
        const nn = novo.trim();
        state.emptyCollections = state.emptyCollections.map(c => C.norm(c) === C.norm(name) ? nn : c);
        if (!state.emptyCollections.some(c => C.norm(c) === C.norm(nn))) state.emptyCollections.push(nn);
        for (const n of state.notes) {
          const cols = X.noteCollections(n);
          if (cols.some(c => C.norm(c) === C.norm(name))) {
            n.collections = [...new Set(cols.map(c => C.norm(c) === C.norm(name) ? nn : c))];
            n.updatedAt = Date.now(); putNote(n);
          }
        }
        saveEmptyCollections();
        if (state.filter.kind === 'collection' && state.filter.name === name) state.filter.name = nn;
        renderAll(); toast('Coleção renomeada.');
      } },
    { label: '⌫ Excluir coleção…', danger: true, fn: async () => {
        if (!await confirmBox('Excluir coleção?', `“${C.esc(name)}” some da lista. As notas ficam, só saem da coleção.`, 'Excluir', true)) return;
        state.emptyCollections = state.emptyCollections.filter(c => C.norm(c) !== C.norm(name));
        for (const n of state.notes) {
          const cols = X.noteCollections(n);
          if (cols.some(c => C.norm(c) === C.norm(name))) {
            n.collections = cols.filter(c => C.norm(c) !== C.norm(name));
            n.updatedAt = Date.now(); putNote(n);
          }
        }
        saveEmptyCollections();
        if (state.filter.kind === 'collection' && state.filter.name === name)
          state.filter = { kind: 'all' };
        renderAll(); toast('Coleção excluída. Notas guardadas.');
      } }
  ]);
}
$('#addCollection').onclick = () => createCollection();
function colorBox(n) {
  modal(`<h2>Cor da nota</h2><p class="modal-text">A cor pinta a capa da linha. Busque depois pelo nome da cor (ex.: “rosa”).</p>
    <div class="swatch-row">${X.COLORS.map(c =>
      `<button class="swatch ${n.color === c.id ? 'on' : ''}" data-color="${c.id}" title="${c.label}" aria-label="${c.label}"
        style="background:${c.bg || 'var(--panel)'}"></button>`).join('')}</div>
    <div class="modal-actions"><button class="button" data-close>Fechar</button></div>`);
  $$('#modalDialog [data-color]').forEach(b => b.onclick = () => {
    n.color = b.dataset.color; n.updatedAt = Date.now(); putNote(n); closeModal(); renderAll();
  });
  $('#modalDialog [data-close]').onclick = closeModal;
}
function collectionsBox(n) {
  const mine = X.noteCollections(n);
  const all = [...new Set([...X.collectionNames(liveNotes()).map(c => c.name), ...state.emptyCollections, ...mine])];
  modal(`<h2>Coleções</h2><p class="modal-text">Coleções são listas manuais: a mesma nota pode estar em várias.</p>
    ${all.length ? all.map(name => `<label class="md-task"><input type="checkbox" data-col="${C.esc(name)}" ${mine.includes(name) ? 'checked' : ''}><span>${C.esc(name)}</span></label>`).join('') : '<p class="notes-empty">Nenhuma coleção ainda.</p>'}
    <div class="modal-actions"><button class="button" id="colNew">Nova coleção…</button><button class="button button-primary" data-close>Pronto</button></div>`);
  $$('#modalDialog [data-col]').forEach(box => box.onchange = () => {
    n.collections = X.toggleCollection(n, box.dataset.col); n.updatedAt = Date.now(); putNote(n); renderSidebar();
  });
  $('#colNew').onclick = async () => {
    const name = await promptBox('Nova coleção', 'Nome', '', 'Criar');
    if (!name || !name.trim()) return;
    n.collections = X.toggleCollection(n, name.trim()); putNote(n); collectionsBox(n);
  };
  $('#modalDialog [data-close]').onclick = () => { closeModal(); renderAll(); };
}

/* --- 14 propriedades / 16 tipos com campos --- */
function renderProps(n) { const old = $('#propsRow'); if (old) old.remove(); return; // propriedades vivem no menu …
  let row = $('#propsRow');
  if (!row) {
    row = document.createElement('div'); row.id = 'propsRow'; row.className = 'props-row';
    $('#noteChips').after(row);
  }
  const p = X.normalizeProps(n); const type = X.typeById(X.noteTypeId(n));
  const fields = X.normalizeTypeFields(type.id, n.typeFields || {});
  row.innerHTML = `
    <select id="propStatus" aria-label="Status"><option value="">Status…</option>
      ${X.STATUS_LIST.map(s => `<option value="${s.id}" ${p.status === s.id ? 'selected' : ''}>${s.label}</option>`).join('')}</select>
    <input id="propDue" type="date" value="${p.dueDate}" aria-label="Data/prazo">
    <select id="propPriority" aria-label="Prioridade"><option value="">Prioridade…</option>
      ${X.PRIORITY_LIST.map(s => `<option value="${s.id}" ${p.priority === s.id ? 'selected' : ''}>${s.label}</option>`).join('')}</select>
    <select id="propType" aria-label="Tipo">${X.NOTE_TYPES.map(t =>
      `<option value="${t.id}" ${type.id === t.id ? 'selected' : ''}>${t.label}</option>`).join('')}</select>
    ${type.fields.map(f => f.type === 'select'
      ? `<select data-type-field="${f.key}" aria-label="${f.label}"><option value="">${f.label}…</option>${f.options.map(o => `<option ${fields[f.key] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`
      : `<input data-type-field="${f.key}" type="${f.type}" value="${C.esc(fields[f.key] || '')}" placeholder="${f.label}" aria-label="${f.label}">`).join('')}`;
  const save = () => { n.updatedAt = Date.now(); putNote(n); renderChips(n); renderSidebar(); };
  $('#propStatus').onchange = e => { n.props = { ...p, status: e.target.value }; save(); };
  $('#propDue').onchange = e => { n.props = { ...X.normalizeProps(n), dueDate: e.target.value }; save(); };
  $('#propPriority').onchange = e => { n.props = { ...X.normalizeProps(n), priority: e.target.value }; save(); };
  $('#propType').onchange = e => { n.typeId = e.target.value; n.typeFields = X.normalizeTypeFields(n.typeId, n.typeFields || {}); putNote(n); renderEditor(); };
  $$('#propsRow [data-type-field]').forEach(el => el.onchange = () => {
    n.typeFields = { ...(n.typeFields || {}), [el.dataset.typeField]: el.value }; save();
  });
}
function propsBox(n) {
  const p = X.normalizeProps(n); const type = X.typeById(X.noteTypeId(n));
  const fields = X.normalizeTypeFields(type.id, n.typeFields || {});
  const d = modal(`<h2>Propriedades e tipo</h2>
    <label>Status</label><select id="propStatus"><option value="">Sem status</option>
      ${X.STATUS_LIST.map(x => `<option value="${x.id}" ${p.status === x.id ? 'selected' : ''}>${x.label}</option>`).join('')}</select>
    <label>Data / prazo</label><input id="propDue" type="date" value="${p.dueDate}">
    <label>Prioridade</label><select id="propPriority"><option value="">Sem prioridade</option>
      ${X.PRIORITY_LIST.map(x => `<option value="${x.id}" ${p.priority === x.id ? 'selected' : ''}>${x.label}</option>`).join('')}</select>
    <label>Tipo</label><select id="propType">${X.NOTE_TYPES.map(t =>
      `<option value="${t.id}" ${type.id === t.id ? 'selected' : ''}>${t.label}</option>`).join('')}</select>
    ${type.fields.map(f => `<label>${f.label}</label>` + (f.type === 'select'
      ? `<select data-type-field="${f.key}"><option value="">—</option>${f.options.map(o => `<option ${fields[f.key] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`
      : `<input data-type-field="${f.key}" type="${f.type}" value="${C.esc(fields[f.key] || '')}">`)).join('')}
    <div class="modal-actions"><button class="button button-primary" data-close>Pronto</button></div>`);
  const save = () => { n.updatedAt = Date.now(); putNote(n); renderChips(n); renderSidebar(); };
  d.querySelector('#propStatus').onchange = e => { n.props = { ...X.normalizeProps(n), status: e.target.value }; save(); };
  d.querySelector('#propDue').onchange = e => { n.props = { ...X.normalizeProps(n), dueDate: e.target.value }; save(); };
  d.querySelector('#propPriority').onchange = e => { n.props = { ...X.normalizeProps(n), priority: e.target.value }; save(); };
  d.querySelector('#propType').onchange = e => { n.typeId = e.target.value;
    n.typeFields = X.normalizeTypeFields(n.typeId, n.typeFields || {}); putNote(n); propsBox(n); };
  d.querySelectorAll('[data-type-field]').forEach(el => el.onchange = () => {
    n.typeFields = { ...(n.typeFields || {}), [el.dataset.typeField]: el.value }; save(); });
  d.querySelector('[data-close]').onclick = closeModal;
}

/* --- 2 linhas / 5 arrastar p/ reordenar / 13 calendário+kanban --- */
function cardHtml(n, i = 0) {
  const p = X.normalizeProps(n);
  return `<button class="note-line" data-card="${n.id}" data-row="${n.id}" ${n.color ? `style="--note-color:${X.colorById(n.color).bg}"` : ''}>
    <span class="drag-handle" data-drag-handle="${n.id}" title="Arrastar para reordenar" aria-label="Arrastar para reordenar">⋮⋮</span>
    ${noteThumb(n) || `<span class="note-cover" aria-hidden="true">${C.esc((n.title || 'S').trim().charAt(0).toUpperCase() || 'S')}</span>`}
    <span class="note-line-main"><h3>${n.pinned ? '⚑ ' : ''}${n.locked ? '⚿ ' : ''}${C.esc(n.title || 'Sem título')}</h3>
    <p>${n.locked && !unlocked.has(n.id) ? 'Nota bloqueada' : C.esc(displayContent(n).replace(/[#>*`]/g, '').replace(/\s+/g, ' ').slice(0, 220))}</p>
    <span class="note-line-meta">${p.status ? `<span>${X.STATUS_LIST.find(s => s.id === p.status)?.label}</span>` : ''}
    ${p.dueDate ? `<span>▦ ${p.dueDate.split('-').reverse().join('/')}</span>` : ''}
    ${C.extractTags(displayContent(n)).slice(0, 3).map(t => `<span class="note-tag">#${C.esc(t)}</span>`).join('')}
    ${n.reminderAt ? '<span>◷</span>' : ''}<span>${shortDate(n.updatedAt)}</span></span></span>
    <span class="open-bar">Abrir nota</span></button>`;
}
let dragId = null;
/* 3.1 arrastar notas (Jean): alça ⋮⋮ inicia (toque e mouse), a linha
   levanta com sombra, soltar reordena e guarda a ordem manual na nota
   (campo order, sincronizado via putNote). Soltar sobre uma coleção
   do menu põe a nota nela. Rolar a lista continua normal fora da alça;
   pressionar p/ apagar continua fora da alça. */
function applyManualOrder(ids) {
  ids.forEach((id, i) => { const n = noteById(id); if (n && n.order !== i) { n.order = i; putNote(n); } });
  state.sort = 'manual'; localStorage.setItem('entrelinhas-sort', 'manual');
  const sel = $('#sortSelect'); if (sel) sel.value = 'manual';
}
function wireNoteDrag(container, ids, rerender) {
  if (!container) return;
  container.querySelectorAll('[data-drag-handle]').forEach(handle => {
    handle.addEventListener('pointerdown', e => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const id = handle.dataset.dragHandle;
      const row = handle.closest('[data-row]');
      if (!row) return;
      const rows = ids.map(x => container.querySelector(`[data-row="${x}"]`)).filter(Boolean);
      const startY = e.clientY, startX = e.clientX;
      let moved = false, targetId = null, targetCol = null;
      row.classList.add('drag-lift');
      row.style.zIndex = '60'; row.style.position = 'relative';
      if (handle.setPointerCapture) try { handle.setPointerCapture(e.pointerId); } catch {}
      const colEls = () => $$('#collectionList [data-collection]');
      const onMove = ev => {
        const dy = ev.clientY - startY, dx = ev.clientX - startX;
        if (Math.hypot(dx, dy) > 6) moved = true;
        row.style.transform = `translate(${dx}px, ${dy}px) scale(1.03) rotate(-1deg)`;
        targetCol = null; targetId = null;
        for (const c of colEls()) {
          const r = c.getBoundingClientRect();
          const hit = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
          c.classList.toggle('drop-target', hit);
          if (hit) targetCol = c.dataset.collection;
        }
        if (!targetCol) for (const r2 of rows) {
          if (r2 === row) { r2.classList.remove('drop-before'); continue; }
          const r = r2.getBoundingClientRect();
          const hit = ev.clientY >= r.top && ev.clientY <= r.bottom;
          r2.classList.toggle('drop-before', hit);
          if (hit) targetId = r2.dataset.row;
        } else rows.forEach(r2 => r2.classList.remove('drop-before'));
      };
      const finish = commit => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', cancel);
        row.classList.remove('drag-lift');
        row.style.transform = ''; row.style.zIndex = ''; row.style.position = '';
        rows.forEach(r2 => r2.classList.remove('drop-before'));
        colEls().forEach(c => c.classList.remove('drop-target'));
        if (!commit || !moved) return;
        if (targetCol) {
          const n = noteById(id);
          if (n && !X.noteCollections(n).some(c => C.norm(c) === C.norm(targetCol))) {
            n.collections = X.toggleCollection(n, targetCol);
            n.updatedAt = Date.now(); putNote(n);
            toast(`Nota posta na coleção “${targetCol}”.`);
          } else toast('A nota já está nessa coleção.');
          renderSidebar(); return;
        }
        if (targetId && targetId !== id) {
          applyManualOrder(X.moveInList(ids, id, targetId));
          toast('Ordem guardada (ordenar: manual).');
        }
        if (rerender) rerender(); else renderSidebar();
      };
      const up = () => finish(true);
      const cancel = () => finish(false);
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', cancel);
    });
    handle.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); }, true);
  });
}
/* kanban: arrastar linha p/ outra coluna (toque e mouse) */
function wireDrag(container, onDrop) {
  if (!container) return;
  container.querySelectorAll('[data-card]').forEach(el => {
    el.addEventListener('pointerdown', e => {
      if (e.button !== undefined && e.button !== 0) return;
      const sx = e.clientX, sy = e.clientY; let moved = false;
      const onMove = ev => {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 14) {
          moved = true; dragId = el.dataset.card; el.classList.add('dragging');
          $$('#kanbanBoard .kanban-col').forEach(col => {
            const r = col.getBoundingClientRect();
            col.classList.toggle('dragover', ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom);
          });
        }
      };
      const finish = () => {
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', finish);
        el.removeEventListener('pointercancel', finish);
        el.classList.remove('dragging');
        if (!moved) { dragId = null; return; }
        const col = $$('#kanbanBoard .kanban-col').find(c => c.classList.contains('dragover'));
        $$('#kanbanBoard .kanban-col').forEach(c => c.classList.remove('dragover'));
        const n = noteById(dragId); dragId = null;
        if (col && n) {
          n.props = { ...X.normalizeProps(n), status: col.dataset.colStatus };
          n.updatedAt = Date.now(); putNote(n); renderKanban(); renderSidebar();
        }
      };
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', finish);
      el.addEventListener('pointercancel', finish);
    });
  });
}
function renderGrid() {
  const list = X.sortManual(liveNotes().filter(n => !n.archived));
  $('#cardGrid').innerHTML = list.length ? list.map((n, i) => cardHtml(n, i)).join('') : '<p class="notes-empty">Nenhuma nota ainda.</p>';
  $$('#cardGrid [data-card]').forEach(b => { b.onclick = () => openNote(b.dataset.card); longPressNote(b, b.dataset.card); });
  wireNoteDrag($('#cardGrid'), list.map(n => n.id), renderGrid);
}
function renderCalendar() {
  const cur = state.calCursor, y = cur.getFullYear(), m = cur.getMonth();
  $('#calendarTitle').textContent = cur.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  const { weeks } = X.calendarMonth(liveNotes().filter(n => !n.archived), y, m);
  const today = new Date().toISOString().slice(0, 10);
  $('#calendarGrid').innerHTML = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'].map(d => `<div class="cal-head">${d}</div>`).join('') +
    weeks.flat().map(cell => cell.day === null ? '<div class="cal-day out"></div>' :
      `<div class="cal-day ${cell.date === today ? 'today' : ''}"><span class="dnum">${cell.day}</span>
        ${cell.notes.map(n => `<button class="cal-note" data-cal-note="${n.id}" ${n.color ? `style="background:${X.colorById(n.color).bg}"` : ''}>${C.esc(n.title || 'Sem título')}</button>`).join('')}</div>`).join('');
  $$('#calendarGrid [data-cal-note]').forEach(b => b.onclick = () => openNote(b.dataset.calNote));
}
$('#calPrev').onclick = () => { state.calCursor.setMonth(state.calCursor.getMonth() - 1); renderCalendar(); };
$('#calNext').onclick = () => { state.calCursor.setMonth(state.calCursor.getMonth() + 1); renderCalendar(); };
$('#calToday').onclick = () => { state.calCursor = new Date(); renderCalendar(); };
function renderKanban() {
  const { columns, semStatus } = X.kanbanColumns(liveNotes().filter(n => !n.archived));
  $('#kanbanBoard').innerHTML = columns.map(col =>
    `<div class="kanban-col" data-col-status="${col.status}"><h3>${col.label} · ${col.notes.length}</h3>
      ${col.notes.map(n => `<button class="kanban-row" data-card="${n.id}" ${n.color ? `style="background:${X.colorById(n.color).bg}"` : ''}>
        <strong>${C.esc(n.title || 'Sem título')}</strong><span>${shortDate(n.updatedAt)}</span></button>`).join('') || '<p class="notes-empty">Vazio.</p>'}
    </div>`).join('') +
    (semStatus.length ? `<p class="notes-empty">${semStatus.length} nota(s) sem status ficam fora do quadro — ponha o status abaixo do título da nota.</p>` : '');
  $$('#kanbanBoard [data-card]').forEach(b => { b.onclick = () => openNote(b.dataset.card); longPressNote(b, b.dataset.card); });
  wireDrag($('#kanbanBoard'), () => {});
}
for (const [btn, view] of [['#navGrid', 'grid'], ['#navCalendar', 'calendar'], ['#navKanban', 'kanban']])
  $(btn).onclick = () => { state.view = view; showView(); closeSidebarMobile(); };

/* --- 10 marca-texto / 11 menu / / 12 tabelas --- */
function highlightBox(n) {
  const ta = $('#noteContent');
  const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  modal(`<h2>Marca-texto</h2><p class="modal-text">${sel ? `Marcando: “${C.esc(sel.slice(0, 60))}”` : 'Selecione um trecho na nota primeiro — ou escolha a cor e eu insiro o marcador p/ você escrever dentro.'}</p>
    <div class="swatch-row">${X.COLORS.filter(c => c.id).map(c =>
      `<button class="swatch" data-hl="${c.id}" title="${c.label}" style="background:${c.bg}"></button>`).join('')}</div>
    <div class="modal-actions"><button class="button" data-close>Fechar</button></div>`);
  $$('#modalDialog [data-hl]').forEach(b => b.onclick = () => {
    const { open, close } = X.highlightSyntax(b.dataset.hl);
    if (sel) {
      const prev = snapshot(n);
      ta.value = ta.value.slice(0, ta.selectionStart) + open + sel + close + ta.value.slice(ta.selectionEnd);
      n.content = ta.value; queueNoteSave(prev);
    } else insertAtCursor(open + 'texto' + close);
    closeModal(); renderChips(n);
  });
  $('#modalDialog [data-close]').onclick = closeModal;
}
let slashEl = null;
function closeSlash() { if (slashEl) { slashEl.remove(); slashEl = null; } }
$('#noteContent').addEventListener('input', e => {
  const ta = e.target, n = currentNote(); if (!n) return;
  const before = ta.value.slice(0, ta.selectionStart);
  const m = before.match(/(^|\n)\/([\p{L}-]*)$/u);
  closeSlash();
  if (!m) return;
  const blocks = X.slashFilter(m[2]);
  if (!blocks.length) return;
  slashEl = document.createElement('div'); slashEl.className = 'slash-menu';
  slashEl.innerHTML = blocks.map((b, i) => `<button data-slash="${b.id}" class="${i === 0 ? 'on' : ''}">${C.esc(b.label)}</button>`).join('');
  ta.parentElement.style.position = 'relative';
  slashEl.style.left = '12px'; slashEl.style.bottom = '12px';
  ta.parentElement.appendChild(slashEl);
  slashEl.querySelectorAll('[data-slash]').forEach(btn => btn.onclick = () => {
    const block = X.SLASH_BLOCKS.find(b => b.id === btn.dataset.slash);
    const prev = snapshot(n);
    const start = ta.selectionStart - m[2].length - 1;
    ta.value = ta.value.slice(0, start) + X.slashInsertText(block) + ta.value.slice(ta.selectionStart);
    n.content = ta.value; queueNoteSave(prev); closeSlash(); ta.focus();
  });
});
$('#noteContent').addEventListener('blur', () => setTimeout(closeSlash, 200));

/* --- 3.2 desenhar e rabiscar (tela cheia, botão visível na nota) --- */
const DRAW_PENS = [
  ['#171310', 'Preto'], ['#f97316', 'Laranja'], ['#b08954', 'Bege'],
  ['#c93312', 'Vermelho'], ['#2e7d4f', 'Verde'], ['#2563eb', 'Azul'],
  ['#7c3aed', 'Roxo'], ['#ffffff', 'Branco']
];
function drawBox(n, existingAtt = null) {
  if (!n) return;
  const d = modal(`<div class="draw-head"><h2>${existingAtt ? 'Editar desenho' : 'Desenhar e rabiscar'}</h2>
    <p class="modal-text">Rabisce com o dedo ou mouse. “Sobre foto” põe uma foto de fundo. Salva como imagem na nota — dá para reabrir e continuar depois.</p></div>
    <canvas id="drawCanvas" class="draw-canvas" width="1080" height="1350" aria-label="Área de desenho"></canvas>
    <div class="draw-tools" role="toolbar" aria-label="Ferramentas de desenho">
      ${DRAW_PENS.map(([c, label], i) =>
        `<button data-pen="${c}" class="pen-swatch ${i === 1 ? 'on' : ''}" style="background:${c}" title="Caneta ${label}" aria-label="Caneta ${label}"></button>`).join('')}
      <label class="draw-size-label">Grossura <input id="drawSize" type="range" min="2" max="42" value="10" aria-label="Grossura da caneta"></label>
      <button data-size="4">fino</button><button data-size="10" class="on">médio</button><button data-size="24">grosso</button>
      <button id="drawErase" aria-pressed="false">⌫ borracha</button>
      <button id="drawUndo">↩ desfazer</button><button id="drawRedo">↪ refazer</button>
      <button id="drawPhoto">▣ sobre foto…</button><button id="drawClear">limpar tudo</button>
    </div>
    <input id="drawPhotoInput" type="file" accept="image/*" hidden>
    <div class="modal-actions draw-actions"><button class="button" data-close>Cancelar</button>
    <button class="button button-primary" id="drawSave">Salvar desenho na nota</button></div>`);
  d.classList.add('draw-full');
  const cv = $('#drawCanvas'), ctx = cv.getContext('2d');
  const BG = '#fffaf2';
  ctx.fillStyle = BG; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.lineCap = ctx.lineJoin = 'round';
  let color = '#f97316', size = 10, erasing = false, drawing = false, last = null, dirty = false;
  const history = [], redoStack = [];
  const snap = () => { history.push(cv.toDataURL()); if (history.length > 30) history.shift(); redoStack.length = 0; };
  const restore = url => { const img = new Image(); img.onload = () => { ctx.fillStyle = BG; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(img, 0, 0); }; img.src = url; };
  if (existingAtt) {
    attachmentBlob(existingAtt).then(blob => {
      const img = new Image();
      img.onload = () => { const sc = Math.min(cv.width / img.width, cv.height / img.height);
        ctx.drawImage(img, (cv.width - img.width * sc) / 2, (cv.height - img.height * sc) / 2, img.width * sc, img.height * sc);
        URL.revokeObjectURL(img.src); };
      img.src = URL.createObjectURL(blob);
    }).catch(() => toast('Não consegui abrir o desenho salvo agora.', 5000));
  }
  const pos = e => { const r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height }; };
  const strokeTo = p => { ctx.strokeStyle = erasing ? BG : color; ctx.lineWidth = erasing ? size * 3 : size;
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; dirty = true; };
  cv.addEventListener('pointerdown', e => { e.preventDefault(); snap();
    drawing = true; last = pos(e); try { cv.setPointerCapture(e.pointerId); } catch { /* harness */ }
    strokeTo({ x: last.x + 0.01, y: last.y + 0.01 }); });
  cv.addEventListener('pointermove', e => { if (!drawing) return; e.preventDefault(); strokeTo(pos(e)); });
  const endStroke = () => { drawing = false; };
  cv.addEventListener('pointerup', endStroke);
  cv.addEventListener('pointercancel', endStroke);
  const setErase = on => { erasing = on; const b = $('#drawErase');
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); };
  $$('#modalDialog [data-pen]').forEach(b => b.onclick = () => { color = b.dataset.pen; setErase(false);
    $$('#modalDialog [data-pen]').forEach(x => x.classList.toggle('on', x === b)); });
  const setSize = v => { size = Number(v); $('#drawSize').value = String(size);
    $$('#modalDialog [data-size]').forEach(x => x.classList.toggle('on', Number(x.dataset.size) === size)); };
  $$('#modalDialog [data-size]').forEach(b => b.onclick = () => setSize(b.dataset.size));
  $('#drawSize').addEventListener('input', e => setSize(e.target.value));
  $('#drawErase').onclick = () => { setErase(!erasing); toast(erasing ? 'Borracha ligada.' : 'Caneta de volta.'); };
  $('#drawUndo').onclick = () => { const prev = history.pop(); if (!prev) { toast('Nada para desfazer.'); return; }
    redoStack.push(cv.toDataURL()); restore(prev); dirty = true; };
  $('#drawRedo').onclick = () => { const next = redoStack.pop(); if (!next) { toast('Nada para refazer.'); return; }
    history.push(cv.toDataURL()); restore(next); dirty = true; };
  let clearArmed = false;
  $('#drawClear').onclick = e => {
    if (!clearArmed) { clearArmed = true; e.target.textContent = 'Apagar o desenho todo? Toque de novo';
      e.target.classList.add('danger-arm'); setTimeout(() => { clearArmed = false;
        e.target.textContent = 'limpar tudo'; e.target.classList.remove('danger-arm'); }, 4000); return; }
    snap(); ctx.fillStyle = BG; ctx.fillRect(0, 0, cv.width, cv.height); dirty = true;
    clearArmed = false; e.target.textContent = 'limpar tudo'; e.target.classList.remove('danger-arm');
  };
  $('#drawPhoto').onclick = () => $('#drawPhotoInput').click();
  $('#drawPhotoInput').onchange = e => { const f = e.target.files[0]; if (!f) return;
    const img = new Image(); img.onload = () => { snap();
      const sc = Math.max(cv.width / img.width, cv.height / img.height);
      ctx.drawImage(img, (cv.width - img.width * sc) / 2, (cv.height - img.height * sc) / 2, img.width * sc, img.height * sc);
      dirty = true; URL.revokeObjectURL(img.src); };
    img.src = URL.createObjectURL(f); };
  $('#drawSave').onclick = () => {
    if (!dirty && !existingAtt) { toast('Rabisce alguma coisa primeiro.'); return; }
    cv.toBlob(async blob => {
      if (!blob) { toast('Não consegui guardar o desenho.'); return; }
      closeModal();
      const before = (n.attachments || []).length;
      await attachFiles([new File([blob], 'desenho-' + Date.now() + '.png', { type: 'image/png' })], { drawing: true });
      if (existingAtt && (n.attachments || []).length > before) {
        n.attachments = n.attachments.filter(a => a.id !== existingAtt.id);
        putNote(n); renderAll();
        deleteAttachmentData(existingAtt).catch(() => {});
      }
    }, 'image/png');
  };
  $('#modalDialog [data-close]').onclick = closeModal;
}

/* --- 8 digitalizar documento câmera→PDF (+OCR onde houver) --- */
function jpegToPdf(jpegBytes, w, h) {
  const enc = new TextEncoder(); const parts = []; let len = 0;
  const push = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
  const offsets = [];
  push('%PDF-1.4\n');
  const obj = (num, body) => { offsets[num] = len; push(`${num} 0 obj\n`); body(); push('\nendobj\n'); };
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'));
  const pw = 595, ph = Math.round(595 * h / w);
  obj(3, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>`));
  obj(4, () => { push(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`); push(jpegBytes); push('\nendstream'); });
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im Do Q`;
  obj(5, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
  const xref = len;
  push('xref\n0 6\n0000000000 65535 f \n');
  for (let i = 1; i <= 5; i++) push(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
function scanBox(n) {
  modal(`<h2>Digitalizar documento</h2><p class="modal-text">Fotografe o documento: eu endireito o contraste (preto e branco)
    e guardo como PDF na nota. ${'TextDetector' in window ? 'Este aparelho tem leitor de texto: tento reconhecer o texto também.'
    : 'Reconhecimento de texto (OCR) não está disponível neste aparelho/navegador — guardo a imagem no PDF, sem inventar texto.'}</p>
    <div class="modal-actions"><button class="button" data-close>Cancelar</button>
    <button class="button button-primary" id="scanGo">Abrir câmera</button></div>`);
  $('#modalDialog [data-close]').onclick = closeModal;
  $('#scanGo').onclick = () => { closeModal(); $('#cameraInput').click(); };
}
$('#cameraInput').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  const n = currentNote(); if (!n) return;
  try {
    toast('Digitalizando…');
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
    const ctx = cv.getContext('2d'); ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
    const img = ctx.getImageData(0, 0, cv.width, cv.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      g = Math.max(0, Math.min(255, (g - 128) * 1.5 + 140));
      d[i] = d[i + 1] = d[i + 2] = g;
    }
    ctx.putImageData(img, 0, 0);
    if ('TextDetector' in window) {
      try {
        const texts = await new TextDetector().detect(cv);
        const text = texts.map(t => t.rawValue).join('\n').trim();
        if (text) { const prev = snapshot(n); n.content = (n.content ? n.content + '\n\n' : '') + text;
          $('#noteContent').value = n.content; queueNoteSave(prev); toast('Texto reconhecido e posto na nota.'); }
      } catch { /* OCR falhou: segue só o PDF */ }
    }
    const jpeg = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.88));
    const pdf = jpegToPdf(new Uint8Array(await jpeg.arrayBuffer()), cv.width, cv.height);
    await attachFiles([new File([pdf], 'documento-' + Date.now() + '.pdf', { type: 'application/pdf' })]);
  } catch (err) { toast('Não consegui digitalizar: ' + err.message, 5000); }
});

/* --- 9 gravar áudio com transcrição --- */
let recorder = null, recChunks = [], transcriptFinal = '';
window.__entrelinhasTranscript = (text, isFinal) => {
  const el = $('#transcriptLive'); if (el) el.textContent = text;
  if (isFinal) transcriptFinal = text;
};
window.__entrelinhasTranscriptError = msg => { const el = $('#transcriptLive'); if (el) el.textContent = msg; };
function audioBox(n) {
  modal(`<h2>Gravar áudio</h2><p class="modal-text">Gravo o áudio na nota e tento transcrever a fala
    ${isApp ? 'pelo reconhecedor do aparelho' : 'pelo navegador'} — a transcrição depende do serviço do aparelho
    e pode errar; o áudio fica guardado de qualquer jeito.</p>
    <p id="transcriptLive" class="hand-note"></p>
    <div class="modal-actions"><button class="button" data-close>Fechar</button>
    <button class="button button-primary" id="recToggle">● Gravar</button></div>`);
  $('#modalDialog [data-close]').onclick = () => { stopRecording(n, false); closeModal(); };
  $('#recToggle').onclick = async e => {
    if (recorder) { stopRecording(n, true); closeModal(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recChunks = []; transcriptFinal = '';
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = ev => recChunks.push(ev.data);
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(recChunks, { type: recorder.mimeType || 'audio/webm' });
        const ext = (recorder.mimeType || '').includes('mp4') ? 'm4a' : 'webm';
        recorder = null;
        await attachFiles([new File([blob], 'audio-' + Date.now() + '.' + ext, { type: blob.type })]);
        if (transcriptFinal.trim()) {
          const prev = snapshot(n);
          n.content = (n.content ? n.content + '\n\n' : '') + transcriptFinal.trim();
          $('#noteContent').value = n.content; queueNoteSave(prev);
          toast('Áudio guardado e transcrição posta na nota.');
        }
      };
      recorder.start();
      e.target.textContent = '■ Parar e guardar';
      if (window.AndroidBridge && AndroidBridge.startTranscription) AndroidBridge.startTranscription();
      else {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (SR) {
          const rec = new SR(); rec.lang = 'pt-BR'; rec.continuous = true; rec.interimResults = true;
          rec.onresult = ev => { let t = ''; for (const r of ev.results) t += r[0].transcript;
            window.__entrelinhasTranscript(t, ev.results[ev.results.length - 1].isFinal); };
          rec.onerror = () => window.__entrelinhasTranscriptError('Transcrição indisponível aqui — o áudio fica guardado.');
          rec.start(); recorder._sr = rec;
        } else window.__entrelinhasTranscriptError('Transcrição indisponível neste navegador — o áudio fica guardado.');
      }
    } catch { toast('Sem permissão de microfone — não gravei.', 5000); }
  };
}
function stopRecording(n, keep) {
  if (!recorder) return;
  if (window.AndroidBridge && AndroidBridge.stopTranscription) AndroidBridge.stopTranscription();
  if (recorder._sr) recorder._sr.stop();
  if (keep) recorder.stop(); else { recorder.onstop = null; recorder.stop(); recorder = null; }
}

/* --- 7 nota bloqueada senha/biometria + 19 criptografia real --- */
async function lockBox(n) {
  if (!n.locked) {
    modal(`<h2>Bloquear com senha</h2><p class="modal-text">O conteúdo é <strong>cifrado no seu aparelho</strong> (AES-GCM,
      chave da sua senha). O servidor guarda só o texto cifrado — nem eu nem o Jean lemos sem a senha.
      <strong>Esquecer a senha = perder o conteúdo</strong>, sem recuperação. O título continua visível na lista.</p>
      <label class="field">Senha da nota<input id="lockPass" type="password" autocomplete="new-password"></label>
      <p class="modal-text" id="lockStrength"></p>
      <div class="modal-actions"><button class="button" data-close>Cancelar</button>
      <button class="button button-primary" id="lockGo">Bloquear</button></div>`);
    $('#lockPass').oninput = e => { const s = V.passwordHintStrength(e.target.value);
      $('#lockStrength').textContent = e.target.value ? 'Força: ' + s.label : ''; };
    $('#modalDialog [data-close]').onclick = closeModal;
    $('#lockGo').onclick = async () => {
      const pass = $('#lockPass').value;
      if (pass.length < 6) { toast('Senha de pelo menos 6 caracteres.'); return; }
      n.vault = await V.encryptNote(pass, n.content || '');
      n.content = ''; n.locked = true; n.updatedAt = Date.now();
      unlocked.set(n.id, { plain: await V.decryptNote(pass, n.vault), password: pass });
      putNote(n); closeModal(); renderAll();
      toast('Nota bloqueada e cifrada. Guarde a senha.');
    };
    return;
  }
  const hasBio = isApp && window.AndroidBridge && AndroidBridge.biometricAvailable &&
    (() => { try { return JSON.parse(AndroidBridge.biometricAvailable()).available; } catch { return false; } })();
  const hasSecret = hasBio && AndroidBridge.hasUnlockSecret && AndroidBridge.hasUnlockSecret(n.id);
  modal(`<h2>Nota bloqueada ⚿</h2><p class="modal-text">Digite a senha da nota p/ ler e editar nesta sessão.</p>
    <label class="field">Senha<input id="unlockPass" type="password" autocomplete="current-password"></label>
    ${hasBio ? '<label class="md-task"><input type="checkbox" id="bioSave"><span>Guardar a senha cifrada neste aparelho p/ destravar com a digital</span></label>' : ''}
    <div class="modal-actions"><button class="button" data-close>Fechar</button>
    ${hasSecret ? '<button class="button" id="bioGo">Destravar com digital</button>' : ''}
    <button class="button" id="unlockRemove">Tirar a senha</button>
    <button class="button button-primary" id="unlockGo">Desbloquear</button></div>`);
  $('#modalDialog [data-close]').onclick = closeModal;
  const doUnlock = async pass => {
    const plain = await V.decryptNote(pass, n.vault);
    unlocked.set(n.id, { plain, password: pass });
    if ($('#bioSave') && $('#bioSave').checked && AndroidBridge.storeUnlockSecret)
      AndroidBridge.storeUnlockSecret(n.id, pass);
    closeModal(); renderAll(); toast('Nota desbloqueada nesta sessão.');
  };
  $('#unlockGo').onclick = async () => { try { await doUnlock($('#unlockPass').value); } catch (e) { toast(e.message); } };
  const bio = $('#bioGo');
  if (bio) bio.onclick = () => {
    window.__entrelinhasBiometric = ok => {
      if (!ok) { toast('Digital não confirmada.'); return; }
      const secret = AndroidBridge.getUnlockSecret(n.id);
      if (secret) doUnlock(secret).catch(e => toast(e.message));
      else toast('Senha guardada não encontrada — digite a senha.');
    };
    AndroidBridge.biometricUnlock('Desbloquear nota');
  };
  $('#unlockRemove').onclick = async () => {
    try {
      const plain = await V.decryptNote($('#unlockPass').value, n.vault);
      n.content = plain; n.locked = false; n.vault = null; unlocked.delete(n.id);
      if (isApp && AndroidBridge.clearUnlockSecret) AndroidBridge.clearUnlockSecret(n.id);
      n.updatedAt = Date.now(); putNote(n); closeModal(); renderAll();
      toast('Senha retirada; nota voltou ao normal.');
    } catch (e) { toast(e.message); }
  };
}

/* --- 15 nota pública por link só leitura --- */
const publicUrl = token => (location.protocol === 'https:' ? location.origin + location.pathname
  : 'https://gracilianojean.github.io/entrelinhas/') + '#public=' + token;
async function publicBox(n) {
  if (n.locked) { toast('Nota bloqueada não pode ser pública.'); return; }
  if (!n.publicToken) {
    if (!await confirmBox('Tornar pública por link?',
      'Quem tiver o link lê esta nota (só leitura), sem conta. O resto das suas notas continua privado. Dá p/ revogar quando quiser; edições futuras atualizam a página pública.',
      'Publicar link')) return;
    n.publicToken = C.uid() + C.uid();
    try {
      await FB.putPublicNote(state.session, n.publicToken,
        { ownerUid: state.session.uid, title: n.title || 'Sem título', content: n.content || '', updatedAt: Date.now() });
      putNote(n); renderAll();
    } catch (e) { n.publicToken = ''; toast(e.message + ' (a regra pública precisa estar publicada no Firebase)', 6000); return; }
  }
  modal(`<h2>Link público</h2><p class="modal-text">Quem tiver este link lê a nota, sem poder editar:</p>
    <label class="field">Link<input id="publicLink" readonly value="${C.esc(publicUrl(n.publicToken))}"></label>
    <div class="modal-actions"><button class="button" id="publicRevoke">Revogar link</button>
    <button class="button" data-close>Fechar</button>
    <button class="button button-primary" id="publicCopy">Copiar link</button></div>`);
  $('#modalDialog [data-close]').onclick = closeModal;
  $('#publicCopy').onclick = () => copyText(publicUrl(n.publicToken), 'Link copiado.');
  $('#publicRevoke').onclick = async () => {
    try { await FB.deletePublicNote(state.session, n.publicToken); } catch { /* revoga local mesmo assim */ }
    n.publicToken = ''; putNote(n); closeModal(); renderAll();
    toast('Link revogado — a página pública saiu do ar.');
  };
}
async function showPublicNote(token) {
  $('#authView').hidden = true; $('#appView').hidden = true; $('#publicView').hidden = false;
  $('#publicTitle').textContent = 'Carregando…';
  try {
    const doc = await FB.getPublicNote(token);
    if (!doc) { $('#publicTitle').textContent = 'Nota não encontrada';
      $('#publicBody').innerHTML = '<p>Este link foi revogado ou nunca existiu.</p>'; return; }
    $('#publicTitle').textContent = doc.title || 'Sem título';
    $('#publicBody').innerHTML = C.renderMarkdown(doc.content || '', () => null);
  } catch (e) { $('#publicTitle').textContent = 'Não consegui abrir'; $('#publicBody').innerHTML = `<p>${C.esc(e.message)}</p>`; }
}

/* --- localização da nota (extra) --- */
function locationBox(n) {
  modal(`<h2>Localização da nota</h2><p class="modal-text">${n.location
    ? `Guardado: ${C.esc(n.location.label || '')} (${n.location.lat.toFixed(5)}, ${n.location.lng.toFixed(5)}). Toque no ◎ da nota p/ abrir no mapa.`
    : 'Guarde onde você está nesta nota. Só fica na sua conta; nada é enviado p/ fora além do mapa que você abrir.'}</p>
    <div class="modal-actions">${n.location ? '<button class="button" id="locRemove">Remover</button>' : ''}
    <button class="button" data-close>Fechar</button>
    <button class="button button-primary" id="locGo">Usar minha localização</button></div>`);
  $('#modalDialog [data-close]').onclick = closeModal;
  const rm = $('#locRemove'); if (rm) rm.onclick = () => { n.location = null; putNote(n); closeModal(); renderAll(); };
  $('#locGo').onclick = () => {
    if (!navigator.geolocation) { toast('Este aparelho não informa localização aqui.'); return; }
    toast('Pedindo localização…');
    navigator.geolocation.getCurrentPosition(async pos => {
      const { latitude: lat, longitude: lng } = pos.coords;
      let label = 'local guardado';
      try {
        const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=14`,
          { headers: { Accept: 'application/json' } });
        const d = await r.json();
        label = d.address?.suburb || d.address?.city || d.address?.town || label;
      } catch { /* sem nome do lugar: fica o genérico */ }
      n.location = { lat, lng, label }; n.updatedAt = Date.now(); putNote(n); closeModal(); renderAll();
      toast('Localização guardada na nota ◎');
    }, () => toast('Localização não permitida — nada guardado.', 5000), { timeout: 12000 });
  };
}

/* --- 4 widget Android --- */
let lastWidgetSig = '';
function syncWidget() {
  if (!isApp || !window.AndroidBridge || !AndroidBridge.syncWidget || !state.session) return;
  const items = liveNotes().filter(n => !n.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5)
    .map(n => ({ id: n.id, title: n.locked ? '⚿ Nota bloqueada' : (n.title || 'Sem título') }));
  const sig = JSON.stringify(items);
  if (sig === lastWidgetSig) return; lastWidgetSig = sig;
  try { AndroidBridge.syncWidget(sig); } catch { /* widget é extra */ }
}
function widgetBox() {
  modal(`<h2>Widget na tela inicial</h2><p class="modal-text">O widget mostra suas 5 notas recentes e o botão de nova nota.
    Ele atualiza quando o app abre/sincroniza. ${AndroidBridge.requestWidgetPin ? '' : 'Neste Android, adicione pela tela inicial: segure um espaço vazio → Widgets → entrelinhas.'}</p>
    <div class="modal-actions"><button class="button" data-close>Fechar</button>
    ${AndroidBridge.requestWidgetPin ? '<button class="button button-primary" id="widgetPin">Adicionar widget</button>' : ''}</div>`);
  $('#modalDialog [data-close]').onclick = closeModal;
  const pin = $('#widgetPin');
  if (pin) pin.onclick = () => { const ok = AndroidBridge.requestWidgetPin(); closeModal();
    if (!ok) toast('Adicione pela tela inicial: segure um espaço vazio → Widgets → entrelinhas.', 6000); };
}
window.__entrelinhasNewNote = () => { if (state.session && state.emailVerified) createNote(); };


(function init() {
  $('#downloadAppBtn').hidden = isApp;
  const pub = location.hash.match(/^#public=([\w-]+)$/);
  if (pub) { showPublicNote(pub[1]); return; }
  try { state.session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { state.session = null; }
  if (state.session && FB.configured()) enterApp().catch(() => showAuth());
  else showAuth();
})();
