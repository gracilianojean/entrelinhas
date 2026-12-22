(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const api = async (path, options = {}) => {
    const response = await fetch(path, { credentials: 'same-origin', ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
    const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Não foi possível concluir. Tente novamente.');
    return data;
  };
  const state = { user: null, notes: [], current: null, authMode: 'login', view: 'notes', saveTimer: null, saveChains: new WeakMap(), searchItems: [], searchIndex: 0, toastTimer: null, graphScale: 1, graphOffset: { x: 0, y: 0 }, graphDrag: null, isNew: false };
  const authView = $('#authView'), appView = $('#appView'), authForm = $('#authForm');

  function setTheme(theme, persist = false) {
    const selected = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = selected;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', selected === 'light' ? '#f6f4ee' : '#171714');
    document.querySelectorAll('.theme-toggle').forEach(button => {
      const target = selected === 'light' ? 'dark' : 'light';
      button.setAttribute('aria-label', `Ativar modo ${target === 'light' ? 'claro' : 'escuro'}`);
      button.title = `Ativar modo ${target === 'light' ? 'claro' : 'escuro'}`;
      button.setAttribute('aria-pressed', String(selected === 'light'));
      const label = button.querySelector('.theme-label');
      if (label) label.textContent = `Modo ${target === 'light' ? 'claro' : 'escuro'}`;
    });
    if (persist) { try { localStorage.setItem('entrelinhas-theme', selected); } catch {} }
  }
  let initialTheme = 'dark';
  try { if (localStorage.getItem('entrelinhas-theme') === 'light') initialTheme = 'light'; } catch {}
  setTheme(initialTheme);
  document.querySelectorAll('.theme-toggle').forEach(button => button.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light', true)));

  function showToast(message) { const toast = $('#toast'); toast.textContent = message; toast.classList.add('show'); clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => toast.classList.remove('show'), 2500); }
  function setSaveStatus(status, text) { const el = $('#saveState'); el.classList.toggle('saving', status === 'saving'); el.classList.toggle('error', status === 'error'); $('#saveText').textContent = text; }
  function showAuth(mode = 'login') { state.authMode = mode; appView.hidden = true; authView.hidden = false; const reset = mode === 'reset'; const email=$('#email'), emailLabel=$('label[for="email"]'); email.hidden=reset; emailLabel.hidden=reset; email.required=!reset; $('#authTitle').innerHTML = reset ? 'Uma nova <em>senha.</em>' : mode === 'login' ? 'Suas ideias, <em>no lugar.</em>' : 'Um espaço para <em>começar.</em>'; $('#authSubtitle').textContent = reset ? 'Escolha uma nova senha para voltar ao seu espaço.' : mode === 'login' ? 'Um canto tranquilo para escrever, conectar e voltar às suas ideias.' : 'Crie sua conta e dê às suas ideias um lugar para crescer.'; $('#authSubmitText').textContent = reset ? 'Salvar senha' : mode === 'login' ? 'Entrar' : 'Criar conta'; $('#switchPrompt').textContent = mode === 'login' ? 'Ainda não tem uma conta?' : 'Já tem uma conta?'; $('#switchAuth').textContent = mode === 'login' ? 'Criar conta' : 'Entrar'; $('#switchAuth').hidden = reset; $('#forgotPassword').hidden = mode !== 'login'; $('#password').hidden = false; $('#password').required = true; $('#password').autocomplete = mode === 'login' ? 'current-password' : 'new-password'; $('#authError').textContent = ''; }
  function showApp(user) { state.user = user; authView.hidden = true; appView.hidden = false; $('#userEmail').textContent = user.email; $('#userAvatar').textContent = (user.email || 'e').trim().charAt(0).toLowerCase(); }
  function parseTime(value) { const date = new Date(value); return Number.isNaN(+date) ? 'agora' : date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', ''); }
  function renderNoteList() {
    const list = $('#noteList'); list.replaceChildren(); $('#noteCount').textContent = state.notes.length;
    if (!state.notes.length) { const empty = document.createElement('p'); empty.className = 'notes-empty'; empty.textContent = 'Suas notas aparecerão aqui.'; list.append(empty); return; }
    [...state.notes].sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0)).forEach(note => {
      const button = document.createElement('button'); button.className = `note-row${state.current?.id === note.id ? ' selected' : ''}`; button.type = 'button'; button.title = note.title || 'Sem título';
      const bullet = document.createElement('span'); bullet.className = 'note-bullet'; const title = document.createElement('span'); title.className = 'note-row-title'; title.textContent = note.title || 'Sem título'; const time = document.createElement('span'); time.className = 'note-row-time'; time.textContent = parseTime(note.updated_at); button.append(bullet, title, time); button.addEventListener('click', () => openNote(note.id)); list.append(button);
    });
  }
  function renderBacklinks() {
    const current = state.current; if (!current) return;
    const refs = state.notes.filter(n => n.id !== current.id && extractLinks(n.content).some(link => normalize(link) === normalize(current.title)));
    const section = $('#backlinks'); section.hidden = !refs.length; $('#backlinkCount').textContent = refs.length; const items = $('#backlinkItems'); items.replaceChildren();
    refs.forEach(note => { const btn = document.createElement('button'); btn.className = 'backlink-item'; btn.type = 'button'; btn.textContent = note.title || 'Sem título'; btn.addEventListener('click', () => openNote(note.id)); items.append(btn); });
  }
  function updateEditorMeta() { const date = state.current?.updated_at; $('#updatedLabel').textContent = date ? `editada em ${parseTime(date)}` : 'agora'; }
  function openNote(id) {
    const note = state.notes.find(n => n.id === id); if (!note) return;
    if (note.savedTitle === undefined) note.savedTitle = note.title || '';
    if (note.savedContent === undefined) note.savedContent = note.content || '';
    flushCurrent();
    state.current = note; state.isNew = false; $('#emptyState').hidden = true; $('#editor').hidden = false; $('#noteTitle').value = note.title || ''; $('#noteContent').value = note.content || ''; $('#noteContent').hidden = false; $('#markdownPreview').hidden = true; $('#previewToggle').innerHTML = '◉ <span>Visualizar</span>'; $('#previewToggle').dataset.preview = 'false'; $('#crumbSection').textContent = 'Todas as notas'; $('#crumbTitle').textContent = note.title || 'Sem título'; $('#editorView').hidden = false; $('#graphView').hidden = true; state.view = 'notes'; setActiveNav(); renderNoteList(); renderBacklinks(); updateEditorMeta(); updateWordCount(); closeMobileMenu();
  }
  function startNewNote() { flushCurrent(); state.current = { id: null, title: '', content: '', updated_at: null }; state.isNew = true; $('#emptyState').hidden = true; $('#editor').hidden = false; $('#noteTitle').value = ''; $('#noteContent').value = ''; $('#noteContent').hidden = false; $('#markdownPreview').hidden = true; $('#previewToggle').innerHTML = '◉ <span>Visualizar</span>'; $('#previewToggle').dataset.preview = 'false'; $('#crumbSection').textContent = 'Todas as notas'; $('#crumbTitle').textContent = 'Nova nota'; $('#backlinks').hidden = true; $('#updatedLabel').textContent = 'não salva'; $('#editorView').hidden = false; $('#graphView').hidden = true; state.view = 'notes'; setActiveNav(); renderNoteList(); $('#noteTitle').focus(); closeMobileMenu(); setSaveStatus('', 'Rascunho'); }
  function showWelcome() { state.current = null; state.isNew = false; $('#emptyState').hidden = false; $('#editor').hidden = true; $('#crumbSection').textContent = 'Todas as notas'; $('#crumbTitle').textContent = 'Seu espaço'; }
  function setActiveNav() { $$('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.view === state.view)); }
  function switchView(view) { state.view = view; setActiveNav(); $('#crumbSection').textContent = view === 'graph' ? 'Mapa de ideias' : 'Todas as notas'; if (view === 'graph') { $('#editorView').hidden = true; $('#graphView').hidden = false; $('#crumbTitle').textContent = 'Visão geral'; renderGraph(); } else { $('#graphView').hidden = true; $('#editorView').hidden = false; if (!state.current) showWelcome(); else $('#crumbTitle').textContent = state.current.title || 'Sem título'; } closeMobileMenu(); }
  function normalize(value) { return (value || '').trim().toLocaleLowerCase('pt-BR'); }
  function extractLinks(content) { return [...(content || '').matchAll(/\[\[([^\]]+)\]\]/g)].map(m => m[1].trim()).filter(Boolean); }
  function resolveTitle(link) { return state.notes.find(n => normalize(n.title) === normalize(link)); }
  function updateWordCount() { const text = $('#noteContent').value.trim(); const count = text ? text.split(/\s+/).length : 0; $('#wordCount').textContent = `${count} ${count === 1 ? 'palavra' : 'palavras'}`; }
  function readEditorContent() {
    const value = $('#noteContent').value, original = state.current?.content;
    return typeof original === 'string' && original.replace(/\r\n?/g, '\n') === value ? original : value;
  }
  function queueSave() {
    if (!state.current || state.current.deleted) return;
    const note = state.current, title = $('#noteTitle').value.trim(), content = readEditorContent();
    note.title = title; note.content = content;
    $('#crumbTitle').textContent = title || (note.id == null ? 'Nova nota' : 'Sem título');
    updateWordCount(); renderBacklinks();
    if (note.id == null && !title && !content) {
      clearTimeout(state.saveTimer); state.saveTimer = null; setSaveStatus('', 'Rascunho'); return;
    }
    if (title === note.savedTitle && content === note.savedContent) {
      clearTimeout(state.saveTimer); state.saveTimer = null;
      if (!state.saveChains.has(note)) setSaveStatus('', note.id == null ? 'Rascunho' : 'Salvo');
      return;
    }
    setSaveStatus('saving', 'Salvando');
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => { if (state.current === note && !note.deleted) saveCurrent(note, { title, content }); }, 700);
  }
  function flushCurrent() {
    clearTimeout(state.saveTimer); state.saveTimer = null;
    const note = state.current; if (!note || note.deleted) return Promise.resolve();
    const title = $('#noteTitle').value.trim(), content = readEditorContent();
    note.title = title; note.content = content;
    if (note.id == null && !title && !content) return Promise.resolve();
    if (title === note.savedTitle && content === note.savedContent) return state.saveChains.get(note) || Promise.resolve();
    return saveCurrent(note, { title, content });
  }
  function saveCurrent(note, values = { title: note.title, content: note.content }) {
    if (note.deleted) return Promise.resolve();
    const snapshot = { title: values.title, content: values.content };
    const previous = state.saveChains.get(note) || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      if (note.deleted || (snapshot.title === note.savedTitle && snapshot.content === note.savedContent)) return;
      const payload = { title: snapshot.title || 'Sem título', content: snapshot.content };
      const saved = note.id != null
        ? await api(`/api/notes/${encodeURIComponent(note.id)}`, { method: 'PUT', body: JSON.stringify(payload) })
        : await api('/api/notes', { method: 'POST', body: JSON.stringify(payload) });
      if (note.deleted) return;
      const result = saved.note || {};
      if (note.id == null) note.id = result.id;
      const index = state.notes.findIndex(n => n === note || n.id === note.id);
      if (index < 0) state.notes.unshift(note); else state.notes[index] = note;
      note.updated_at = result.updated_at || note.updated_at;
      note.savedTitle = snapshot.title; note.savedContent = snapshot.content;
      if (state.current === note) {
        state.isNew = false; renderNoteList(); renderBacklinks(); updateEditorMeta();
        $('#crumbTitle').textContent = note.title || 'Sem título';
        if (note.title === snapshot.title && note.content === snapshot.content) setSaveStatus('', 'Salvo');
      }
      // If the user typed during the request, queue exactly the latest state.
      if (!note.deleted && (note.title !== note.savedTitle || note.content !== note.savedContent)) saveCurrent(note, { title: note.title, content: note.content });
    }).catch(error => {
      if (state.current === note && !note.deleted) { setSaveStatus('error', 'Falha ao salvar'); showToast(error.message); }
      // Keep the unsaved snapshot in memory so the next edit can retry it.
    });
    state.saveChains.set(note, task);
    task.finally(() => { if (state.saveChains.get(note) === task) state.saveChains.delete(note); }).catch(() => {});
    return task;
  }

  async function loadNotes() { const data = await api('/api/notes'); state.notes = Array.isArray(data.notes) ? data.notes : []; renderNoteList(); if (state.notes.length) openNote([...state.notes].sort((a,b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0))[0].id); else showWelcome(); setSaveStatus('', 'Em dia'); }
  async function createDemoNotes() {
    const demos = [
      { title: 'Um lugar para começar', content: 'Este espaço é seu. Uma ideia pequena já é um bom começo.\n\nExperimente conectar esta nota com [[Ideias que quero explorar]] e veja como as coisas se encontram.' },
      { title: 'Ideias que quero explorar', content: 'Uma lista sem compromisso:\n\n- O que tenho curiosidade de aprender?\n- Que projeto eu começaria se não precisasse estar perfeito?\n\nVoltar para [[Um lugar para começar]] quando quiser.' }
    ];
    for (const note of demos) { const data = await api('/api/notes', { method: 'POST', body: JSON.stringify(note) }); if (data.note) state.notes.push(data.note); }
  }
  async function authenticate(event) {
    event.preventDefault(); $('#authError').textContent = ''; const email = $('#email').value.trim(), password = $('#password').value; const mode = state.authMode;
    if (mode === 'reset') { if(password.length<8){$('#authError').textContent='A senha precisa ter pelo menos 8 caracteres.';return;} const params=new URLSearchParams(location.hash.slice(1)); const accessToken=params.get('access_token'); if(!accessToken||params.get('type')!=='recovery'){$('#authError').textContent='Link inválido ou expirado. Solicite uma nova recuperação.';return;} try {const data=await api('/api/auth/reset',{method:'POST',body:JSON.stringify({access_token:accessToken,password})}); history.replaceState(null,'',location.pathname); showAuth('login'); $('#authError').textContent=data.message||'Senha atualizada. Entre com sua nova senha.';}catch(error){$('#authError').textContent=error.message;} return; }
    if (!email || !password) { $('#authError').textContent = 'Preencha e-mail e senha.'; return; }
    if (mode === 'register' && password.length < 8) { $('#authError').textContent = 'A senha precisa ter pelo menos 8 caracteres.'; $('#password').focus(); return; }
    const button = $('.auth-submit'); button.disabled = true; $('#authSubmitText').textContent = mode === 'login' ? 'Entrando…' : 'Criando…';
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register'; const auth = await api(endpoint, { method: 'POST', body: JSON.stringify({ email, password }) });
      if (mode === 'register' && auth.confirmationRequired) { $('#authError').textContent = auth.message; return; }
      const me = await api('/api/auth/me'); showApp(me.user);

      await loadNotes();
    } catch (error) { $('#authError').textContent = error.message; } finally { button.disabled = false; $('#authSubmitText').textContent = mode === 'login' ? 'Entrar' : 'Criar conta'; }
  }
  function escapeHtml(s) { return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function markdownToHtml(source) {
    let text = escapeHtml(source || '');
    text = text.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    text = text.replace(/\[\[([^\]]+)\]\]/g, (_, raw) => { const name = raw.trim(); const target = resolveTitle(name); return target ? `<a href="#" class="internal-link" data-note-id="${encodeURIComponent(String(target.id))}">${escapeHtml(target.title || name)}</a>` : `<span class="unresolved-link">${escapeHtml(name)}</span>`; });
    return text.split('\n').map(line => { if (/^### /.test(line)) return `<h3>${line.slice(4)}</h3>`; if (/^## /.test(line)) return `<h2>${line.slice(3)}</h2>`; if (/^# /.test(line)) return `<h1>${line.slice(2)}</h1>`; if (/^[-*] /.test(line)) return `<div class="md-list-item">• ${line.slice(2)}</div>`; if (!line.trim()) return '<br>'; return `<p>${line}</p>`; }).join('');
  }
  function openInternalLink(id) { const note = state.notes.find(n => String(n.id) === String(id)); if (note) openNote(note.id); }
  async function deleteCurrent() {
    if (!state.current) return; clearTimeout(state.saveTimer); state.saveTimer = null;
    if (!state.current.id) { state.current = null; showWelcome(); return; }
    if (!window.confirm(`Excluir “${state.current.title || 'Sem título'}”? Esta ação não pode ser desfeita.`)) return;
    const note = state.current, chain = state.saveChains.get(note); note.deleted = true;
    try { if (chain) await chain.catch(() => {}); await api(`/api/notes/${encodeURIComponent(note.id)}`, { method: 'DELETE' }); state.notes = state.notes.filter(n => n !== note); state.current = null; renderNoteList(); if (state.notes.length) openNote(state.notes[0].id); else showWelcome(); setSaveStatus('', 'Em dia'); showToast('Nota excluída'); }
    catch (error) { note.deleted = false; showToast(error.message); }
  }
  async function logout() { clearTimeout(state.saveTimer); state.saveTimer = null; for (const note of state.notes) note.deleted = true; if (state.current) state.current.deleted = true; try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {} state.user = null; state.notes = []; state.current = null; $('#email').value = ''; $('#password').value = ''; showAuth('login'); }
  function search(query = '') {
    const q = normalize(query); state.searchItems = state.notes.filter(n => !q || normalize(n.title).includes(q) || normalize(n.content).includes(q)).slice(0, 30); state.searchIndex = 0; renderSearchResults();
  }
  function renderSearchResults() {
    const host = $('#searchResults'); host.replaceChildren();
    if (!state.searchItems.length) { const msg = document.createElement('div'); msg.className = 'search-no-results'; msg.textContent = 'Nenhuma nota encontrada.'; host.append(msg); return; }
    state.searchItems.forEach((note, index) => { const button = document.createElement('button'); button.className = `search-result${index === state.searchIndex ? ' active' : ''}`; button.type = 'button'; const title = document.createElement('span'); title.className = 'result-title'; title.textContent = note.title || 'Sem título'; const preview = document.createElement('span'); preview.className = 'result-preview'; preview.textContent = (note.content || '').replace(/\s+/g, ' ').slice(0, 110) || 'Nota sem conteúdo'; button.append(title, preview); button.addEventListener('click', () => { closeSearch(); openNote(note.id); }); host.append(button); });
  }
  function openSearch() { $('#searchOverlay').hidden = false; $('#searchInput').value = ''; search(''); $('#searchInput').focus(); }
  function closeSearch() { $('#searchOverlay').hidden = true; }
  function closeMobileMenu() { $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('show'); }
  function toggleMobileMenu() { $('#sidebar').classList.toggle('open'); $('#scrim').classList.toggle('show'); }
  function renderGraph() {
    const svg = $('#graphSvg'), canvas = $('#graphCanvas'), empty = $('#graphEmpty'); svg.replaceChildren();
    const width = canvas.clientWidth, height = canvas.clientHeight; if (!width || !height) return;
    const notes = state.notes; empty.hidden = notes.length > 0; $('#graphTotal').textContent = `${notes.length} ${notes.length === 1 ? 'nota' : 'notas'}`; if (!notes.length) return;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`); const positions = new Map(); const cx = width/2, cy = height/2;
    notes.forEach((note, i) => { const angle = (2*Math.PI*i/notes.length)-Math.PI/2; const radius = notes.length === 1 ? 0 : Math.min(width,height)*.31; positions.set(String(note.id), { x: cx + Math.cos(angle)*radius, y: cy + Math.sin(angle)*radius }); });
    const defs = document.createElementNS('http://www.w3.org/2000/svg','g');
    notes.forEach(note => extractLinks(note.content).forEach(link => { const target = resolveTitle(link); if (!target || String(target.id) === String(note.id)) return; const a=positions.get(String(note.id)), b=positions.get(String(target.id)); if (!a || !b) return; const edge=document.createElementNS('http://www.w3.org/2000/svg','line'); edge.setAttribute('x1',a.x);edge.setAttribute('y1',a.y);edge.setAttribute('x2',b.x);edge.setAttribute('y2',b.y);edge.setAttribute('class','graph-edge'); defs.append(edge); }));
    const nodes=document.createElementNS('http://www.w3.org/2000/svg','g'); notes.forEach(note => { const pos=positions.get(String(note.id)); const group=document.createElementNS('http://www.w3.org/2000/svg','g'); group.setAttribute('class',`graph-node${state.current?.id===note.id?' is-selected':''}`); group.setAttribute('transform',`translate(${pos.x},${pos.y})`); const circle=document.createElementNS('http://www.w3.org/2000/svg','circle'); circle.setAttribute('r','6'); const text=document.createElementNS('http://www.w3.org/2000/svg','text'); text.setAttribute('y','23'); text.textContent=(note.title||'Sem título').length>22?`${note.title.slice(0,20)}…`:note.title||'Sem título'; group.append(circle,text); group.addEventListener('click', e => { if (!state.graphDrag?.moved) openNote(note.id); }); nodes.append(group); });
    const transform=document.createElementNS('http://www.w3.org/2000/svg','g'); transform.setAttribute('id','graphTransform'); transform.append(defs,nodes); svg.append(transform); applyGraphTransform();
  }
  function applyGraphTransform() { const g=$('#graphTransform'); if (g) g.setAttribute('transform',`translate(${state.graphOffset.x} ${state.graphOffset.y}) scale(${state.graphScale})`); }
  function graphZoom(factor) { state.graphScale=Math.max(.5,Math.min(2.5,state.graphScale*factor)); applyGraphTransform(); }
  function graphFit() { state.graphScale=1; state.graphOffset={x:0,y:0}; applyGraphTransform(); }
  // A exportação mantém exatamente o conteúdo Markdown; o título vira o nome do arquivo.
  function exportMarkdown() {
    if (!state.current) return;
    const title = $('#noteTitle').value.trim() || 'Sem título';
    const filename = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').replace(/\.(md|markdown)$/i, '').slice(0, 180) || 'nota';
    const content = readEditorContent();
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = `${filename}.md`; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Nota exportada em Markdown');
  }
  async function importMarkdown(event) {
    const input = event.currentTarget, file = input.files && input.files[0];
    if (!file) return;
    try {
      const title = file.name.replace(/\.(md|markdown)$/i, '').trim() || 'Sem título';
      if (title.length > 200) throw new Error('O nome do arquivo deve ter no máximo 200 caracteres.');
      let content;
      try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()); }
      catch (_) { throw new Error('Não foi possível ler o arquivo como texto UTF-8.'); }
      if (content.length > 20000) throw new Error('A nota excede o limite de 20.000 caracteres.');
      const data = await api('/api/notes', { method: 'POST', body: JSON.stringify({title, content}) });
      if (!data.note?.id) throw new Error('Não foi possível importar esta nota.');
      state.notes.unshift(data.note); renderNoteList();
      showToast('Nota Markdown importada');
    } catch (error) { showToast(error.message || 'Não foi possível importar esta nota.'); }
    finally { input.value = ''; }
  }
  $('#exportMarkdown').addEventListener('click', exportMarkdown);
  $('#importMarkdown').addEventListener('click', () => $('#markdownFile').click());
  $('#markdownFile').addEventListener('change', importMarkdown);
  $('#switchAuth').addEventListener('click', () => showAuth(state.authMode === 'login' ? 'register' : 'login'));
  $('#forgotPassword').addEventListener('click', async () => { const email=$('#email').value.trim(); if(!email){$('#authError').textContent='Informe seu email para receber o link.';$('#email').focus();return;} const button=$('#forgotPassword');button.disabled=true;try{const d=await api('/api/auth/recover',{method:'POST',body:JSON.stringify({email})});$('#authError').textContent=d.message||'Se houver uma conta para este email, você receberá instruções.';}catch(e){$('#authError').textContent=e.message;}finally{button.disabled=false;} });
  authForm.addEventListener('submit', authenticate);
  $('#newNote').addEventListener('click', startNewNote); $('#sidebarAdd').addEventListener('click', startNewNote); $('#topNew').addEventListener('click', startNewNote); $('#emptyCreate').addEventListener('click', startNewNote);
  $('#noteTitle').addEventListener('input', queueSave); $('#noteContent').addEventListener('input', queueSave);
  $('#noteContent').addEventListener('keydown', event => { if (event.key === 'Tab') { event.preventDefault(); const el=event.currentTarget, start=el.selectionStart,end=el.selectionEnd; el.setRangeText('  ',start,end,'end'); queueSave(); } });
  $('#deleteNote').addEventListener('click', deleteCurrent); $('#logout').addEventListener('click', logout);
  $('#previewToggle').addEventListener('click', () => { const preview = $('#previewToggle').dataset.preview !== 'true'; $('#previewToggle').dataset.preview = String(preview); $('#noteContent').hidden = preview; $('#markdownPreview').hidden = !preview; $('#previewToggle').innerHTML = preview ? '✎ <span>Editar</span>' : '◉ <span>Visualizar</span>'; if (preview) $('#markdownPreview').innerHTML = markdownToHtml($('#noteContent').value); });
  $('#searchButton').addEventListener('click', openSearch); $('#searchInput').addEventListener('input', e => search(e.target.value)); $('#searchOverlay').addEventListener('click', e => { if (e.target === $('#searchOverlay')) closeSearch(); });
  $('#menuToggle').addEventListener('click', toggleMobileMenu); $('#closeSidebar').addEventListener('click', closeMobileMenu); $('#scrim').addEventListener('click', closeMobileMenu);
  $$('.nav-item').forEach(button => button.addEventListener('click', () => switchView(button.dataset.view)));
  $('#zoomIn').addEventListener('click', () => graphZoom(1.2)); $('#zoomOut').addEventListener('click', () => graphZoom(.83)); $('#zoomFit').addEventListener('click', graphFit);
  $('#graphCanvas').addEventListener('wheel', e => { if ($('#graphView').hidden) return; e.preventDefault(); graphZoom(e.deltaY < 0 ? 1.08 : .92); }, { passive:false });
  $('#graphCanvas').addEventListener('pointerdown', e => { if (e.target.closest('.graph-node')) { state.graphDrag={x:e.clientX,y:e.clientY,startX:state.graphOffset.x,startY:state.graphOffset.y,moved:false}; return; } state.graphDrag={x:e.clientX,y:e.clientY,startX:state.graphOffset.x,startY:state.graphOffset.y,moved:false}; e.currentTarget.setPointerCapture(e.pointerId); });
  $('#graphCanvas').addEventListener('pointermove', e => { if(!state.graphDrag) return; const dx=e.clientX-state.graphDrag.x,dy=e.clientY-state.graphDrag.y; if(Math.abs(dx)+Math.abs(dy)>4) state.graphDrag.moved=true; if(state.graphDrag.moved){state.graphOffset={x:state.graphDrag.startX+dx,y:state.graphDrag.startY+dy};applyGraphTransform();} });
  $('#graphCanvas').addEventListener('pointerup', () => { state.graphDrag=null; });
  $('#copyLink').addEventListener('click', async () => { if(!state.current) return; try { await navigator.clipboard.writeText(`${location.origin}${location.pathname}#note=${encodeURIComponent(state.current.id)}`); showToast('Link copiado'); } catch (_) { showToast('Não foi possível copiar o link'); } });
  document.addEventListener('click', e => { const link=e.target.closest('.internal-link'); if(link){e.preventDefault();openInternalLink(decodeURIComponent(link.dataset.noteId));} });
  document.addEventListener('keydown', e => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform), mod = mac ? e.metaKey : e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!authView.hidden) return; openSearch(); }
    if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); if (!authView.hidden) return; startNewNote(); }
    if (e.key === 'Escape') { closeSearch(); closeMobileMenu(); }
    if (!$('#searchOverlay').hidden) { if(e.key==='ArrowDown'){e.preventDefault();state.searchIndex=Math.min(state.searchItems.length-1,state.searchIndex+1);renderSearchResults();} if(e.key==='ArrowUp'){e.preventDefault();state.searchIndex=Math.max(0,state.searchIndex-1);renderSearchResults();} if(e.key==='Enter'&&state.searchItems[state.searchIndex]){openNote(state.searchItems[state.searchIndex].id);closeSearch();} }
  });
  window.addEventListener('resize', () => { if(!$('#graphView').hidden) renderGraph(); });
  async function boot() {
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.get('type') === 'recovery' && params.get('access_token')) { showAuth('reset'); $('#email').value = ''; return; }
    showAuth('login');
    try { const data = await api('/api/auth/me'); if (!data.user) return; showApp(data.user); await loadNotes(); const hash=new URLSearchParams(location.hash.replace(/^#/,'')); const id=hash.get('note'); if(id) openNote(id); }
    catch (_) { showAuth('login'); }
  }
  boot();
})();
