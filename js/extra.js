/* Entrelinhas — extras puros (sem DOM): cores, pastas inteligentes,
   propriedades, tipos, coleções, kanban, calendário, marca-texto,
   tabelas, menu "/", reordenação manual e busca integrada.
   Testável em Node e no navegador, no mesmo padrão do core.js.

   Campos novos assumidos na nota (todos opcionais; nota antiga sem
   eles continua válida):
     color: '' | id de COLORS
     props: { status, dueDate: 'AAAA-MM-DD', priority }
     typeId: id de NOTE_TYPES (ausente = 'nota')
     typeFields: { chave: valor } conforme os fields do tipo
     collections: ['Nome', ...] (coleções manuais)
     order: número p/ reordenação manual (ausente = fim da lista)

   Convenções: comparações de texto são insensíveis a acento e caixa.
   Helpers de lista (notesByColor, collectionNames, notesInCollection,
   kanbanColumns, calendarMonth, searchNotes) ignoram notas na lixeira
   (trashed); matchSmart julga uma nota só e não olha a lixeira —
   quem chama filtra antes, se quiser. */
(function (root) {
  'use strict';
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const isNote = n => !!n && typeof n === 'object';
  const live = notes => (Array.isArray(notes) ? notes : []).filter(n => isNote(n) && !n.trashed);

  // 'AAAA-MM-DD' válido de verdade (rejeita 2026-02-31) ou ''.
  function validDate(v) {
    const m = String(v || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return '';
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    const dt = new Date(y, mo - 1, d);
    return (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) ? m[0] : '';
  }
  const pad2 = n => String(n).padStart(2, '0');
  const localDay = ms => { const d = new Date(ms); return isNaN(d) ? '' : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

  // #etiquetas do conteúdo (mesma regra do core.js, duplicada p/ este
  // módulo funcionar sozinho, sem depender da ordem de carga).
  function extractTags(text) {
    const tags = new Set();
    const clean = String(text || '').replace(/https?:\/\/\S+/gi, ' ').replace(/`[^`]*`/g, ' ');
    const re = /(?:^|[\s(>])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;
    let m;
    while ((m = re.exec(clean))) {
      const t = m[1].replace(/\/+$/, '').replace(/-$/, '');
      if (t && !/^\d+$/.test(t)) tags.add(t.toLowerCase());
    }
    return [...tags];
  }

  /* ---------- 1. Cores de nota (papel / marca-texto) ---------- */
  const COLORS = [
    { id: 'limao',    label: 'Limão',    bg: 'rgba(163,230,53,.45)' },
    { id: 'laranja',  label: 'Laranja',  bg: 'rgba(251,146,60,.45)' },
    { id: 'lilas',    label: 'Lilás',    bg: 'rgba(192,132,252,.40)' },
    { id: 'amarelo',  label: 'Amarelo',  bg: 'rgba(250,204,21,.45)' },
    { id: 'rosa',     label: 'Rosa',     bg: 'rgba(244,114,182,.40)' },
    { id: 'azul',     label: 'Azul',     bg: 'rgba(96,165,250,.40)' },
    { id: 'vermelho', label: 'Vermelho', bg: 'rgba(248,113,113,.40)' },
    { id: '',         label: 'Sem cor',  bg: '' }
  ];
  // Aceita id ou rótulo, com/sem acento e caixa ("Lilás", "ROSA"); resto = ''.
  function normalizeColor(v) {
    const q = norm(v);
    if (!q || q === 'sem cor' || q === 'nenhuma') return '';
    const hit = COLORS.find(c => c.id && (norm(c.id) === q || norm(c.label) === q));
    return hit ? hit.id : '';
  }
  const colorById = id => COLORS.find(c => c.id === normalizeColor(id)) || COLORS[COLORS.length - 1];
  const notesByColor = (notes, colorId) => {
    const want = normalizeColor(colorId);
    return live(notes).filter(n => normalizeColor(n.color) === want);
  };

  /* ---------- 3. Propriedades (status / prazo / prioridade) ---------- */
  const STATUS_LIST = [
    { id: 'a-fazer', label: 'A fazer' },
    { id: 'fazendo', label: 'Fazendo' },
    { id: 'feito',   label: 'Feito' }
  ];
  const PRIORITY_LIST = [
    { id: 'baixa', label: 'Baixa' },
    { id: 'media', label: 'Média' },
    { id: 'alta',  label: 'Alta' }
  ];
  const STATUS_ALIASES = { 'a-fazer': 'a-fazer', 'a fazer': 'a-fazer', afazer: 'a-fazer', pendente: 'a-fazer',
    fazendo: 'fazendo', 'em andamento': 'fazendo', 'em-andamento': 'fazendo',
    feito: 'feito', feita: 'feito', concluido: 'feito', concluida: 'feito', pronto: 'feito' };
  const PRIORITY_ALIASES = { baixa: 'baixa', media: 'media', alta: 'alta' };
  const normalizeStatus = v => STATUS_ALIASES[norm(v)] || '';
  const normalizePriority = v => PRIORITY_ALIASES[norm(v)] || '';

  function normalizeProps(note) {
    const p = (isNote(note) && isNote(note.props)) ? note.props : {};
    let due = validDate(p.dueDate);
    if (!due && (typeof p.dueDate === 'number' || p.dueDate instanceof Date)) due = localDay(p.dueDate);
    return { status: normalizeStatus(p.status), dueDate: due, priority: normalizePriority(p.priority) };
  }

  /* ---------- 4. Tipos de nota com campos próprios ---------- */
  const NOTE_TYPES = [
    { id: 'nota',   label: 'Nota',   fields: [] },
    { id: 'poema',  label: 'Poema',  fields: [
      { key: 'tema',  label: 'Tema',  type: 'text' },
      { key: 'forma', label: 'Forma', type: 'select', options: ['Soneto', 'Verso livre', 'Haicai', 'Cordel', 'Quadra', 'Outro'] }
    ] },
    { id: 'diario', label: 'Diário', fields: [
      { key: 'humor', label: 'Humor', type: 'select', options: ['Ótimo', 'Bom', 'Neutro', 'Triste', 'Ansioso', 'Cansado'] }
    ] },
    { id: 'tarefa', label: 'Tarefa', fields: [
      { key: 'prazo',       label: 'Prazo',       type: 'date' },
      { key: 'responsavel', label: 'Responsável', type: 'text' }
    ] },
    { id: 'livro',  label: 'Livro',  fields: [
      { key: 'autor',     label: 'Autor',          type: 'text' },
      { key: 'avaliacao', label: 'Avaliação (0 a 5)', type: 'number' }
    ] },
    { id: 'ideia',  label: 'Ideia',  fields: [
      { key: 'potencial', label: 'Potencial', type: 'select', options: ['Baixo', 'Médio', 'Alto'] }
    ] }
  ];
  const typeById = id => NOTE_TYPES.find(t => t.id === norm(id)) || NOTE_TYPES[0];
  const noteTypeId = note => typeById(isNote(note) ? note.typeId : '').id;

  // Só campos do tipo, valores saneados; chave desconhecida é descartada.
  function normalizeTypeFields(typeId, values) {
    const type = NOTE_TYPES.find(t => t.id === norm(typeId));
    const src = isNote(values) ? values : {};
    const out = {};
    if (!type) return out;
    for (const f of type.fields) {
      const v = src[f.key];
      if (f.type === 'number') {
        const num = (v === '' || v == null) ? NaN : Number(String(v).replace(',', '.'));
        out[f.key] = Number.isFinite(num) ? Math.min(5, Math.max(0, num)) : '';
      } else if (f.type === 'date') {
        out[f.key] = validDate(v) || ((typeof v === 'number' || v instanceof Date) ? localDay(v) : '');
      } else if (f.type === 'select') {
        const hit = (f.options || []).find(o => norm(o) === norm(v));
        out[f.key] = hit || '';
      } else {
        out[f.key] = String(v ?? '').trim().slice(0, 200);
      }
    }
    return out;
  }

  /* ---------- 5. Coleções manuais ---------- */
  const noteCollections = note => {
    const seen = new Set(); const out = [];
    for (const raw of (isNote(note) && Array.isArray(note.collections) ? note.collections : [])) {
      const name = String(raw || '').trim();
      if (name && !seen.has(norm(name))) { seen.add(norm(name)); out.push(name); }
    }
    return out;
  };
  function collectionNames(notes) {
    const counts = new Map(); // norm -> {name (1ª grafia vista), count}
    for (const n of live(notes)) for (const name of noteCollections(n)) {
      const key = norm(name);
      if (!counts.has(key)) counts.set(key, { name, count: 0 });
      counts.get(key).count++;
    }
    return [...counts.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }
  const notesInCollection = (notes, name) => {
    const want = norm(name);
    return want ? live(notes).filter(n => noteCollections(n).some(c => norm(c) === want)) : [];
  };
  // Não mexe na nota: devolve o novo array de coleções p/ quem chama salvar.
  function toggleCollection(note, name) {
    const current = noteCollections(note);
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) return current;
    return current.some(c => norm(c) === norm(clean))
      ? current.filter(c => norm(c) !== norm(clean))
      : [...current, clean];
  }

  /* ---------- 2. Pastas inteligentes ---------- */
  // Sintaxe: termos livres (todos precisam aparecer) + filtros
  //   #tag  cor:rosa  status:feito|fazendo|a-fazer  prioridade:alta|media|baixa
  //   pasta:nome  tipo:poema  colecao:nome  antes:AAAA-MM-DD  depois:AAAA-MM-DD
  //   fixada  favorita  com:lembrete  com:anexo
  // Nome com espaço vai entre aspas: pasta:"Poesia antiga".
  // Filtro repetido: vale o último. Chave desconhecida (ex.: "http://…")
  // vira termo livre. Data inválida é ignorada. Query vazia casa tudo.
  const SMART_KEYS = { cor: 'color', color: 'color', status: 'status', prioridade: 'priority', prio: 'priority',
    pasta: 'folder', folder: 'folder', tipo: 'type', type: 'type', colecao: 'collection', collection: 'collection',
    antes: 'before', before: 'before', depois: 'after', after: 'after' };

  function parseSmartQuery(str) {
    const q = { terms: [], tags: [], color: '', status: '', priority: '', folder: '', type: '',
      collection: '', before: '', after: '', pinned: false, favorite: false,
      hasReminder: false, hasAttachment: false, raw: String(str || '') };
    const tokens = q.raw.match(/[^\s"]+:"[^"]*"|"[^"]*"|\S+/g) || [];
    for (const token of tokens) {
      const bare = token.replace(/^"|"$/g, '');
      const word = norm(bare);
      if (['fixada', 'fixado', 'pinned'].includes(word)) { q.pinned = true; continue; }
      if (['favorita', 'favorito', 'fav'].includes(word)) { q.favorite = true; continue; }
      if (bare.startsWith('#') && bare.length > 1) { q.tags.push(norm(bare.slice(1))); continue; }
      const kv = bare.match(/^([\p{L}]+):(.*)$/u);
      if (kv) {
        const key = norm(kv[1]);
        const value = kv[2].replace(/^"|"$/g, '');
        if (key === 'com' || key === 'has') {
          const what = norm(value);
          if (what === 'lembrete' || what === 'lembretes') { q.hasReminder = true; continue; }
          if (what === 'anexo' || what === 'anexos') { q.hasAttachment = true; continue; }
        } else if (SMART_KEYS[key]) {
          const field = SMART_KEYS[key];
          if (field === 'color') q.color = normalizeColor(value);
          else if (field === 'status') q.status = normalizeStatus(value);
          else if (field === 'priority') q.priority = normalizePriority(value);
          else if (field === 'type') q.type = NOTE_TYPES.some(t => t.id === norm(value)) ? norm(value) : '';
          else if (field === 'before' || field === 'after') q[field] = validDate(value);
          else q[field] = value.trim();
          continue;
        }
      }
      if (bare) q.terms.push(bare);
    }
    return q;
  }
  const hasSmartFilters = q => !!(q.tags.length || q.color || q.status || q.priority || q.folder ||
    q.type || q.collection || q.before || q.after || q.pinned || q.favorite || q.hasReminder || q.hasAttachment);

  // ctx opcional: { folders: [{id, name, parentId}] } p/ resolver pasta:nome
  // (casa qualquer trecho do caminho, ex.: pasta:poesia acha Poesia/Antiga;
  // sem ctx usa note.folderName, se existir).
  function folderNamesOf(note, ctx) {
    if (ctx && Array.isArray(ctx.folders) && note.folderId) {
      const byId = new Map(ctx.folders.map(f => [f.id, f]));
      const parts = []; let cur = byId.get(note.folderId); const seen = new Set();
      while (cur && !seen.has(cur.id)) { seen.add(cur.id); parts.unshift(String(cur.name || '')); cur = byId.get(cur.parentId); }
      if (parts.length) return parts;
    }
    return note.folderName ? [String(note.folderName)] : [];
  }

  function matchSmart(note, query, ctx) {
    if (!isNote(note)) return false;
    const q = (query && typeof query === 'object') ? query : parseSmartQuery(query);
    const props = normalizeProps(note);
    if (q.color && normalizeColor(note.color) !== q.color) return false;
    if (q.status && props.status !== q.status) return false;
    if (q.priority && props.priority !== q.priority) return false;
    if (q.type && noteTypeId(note) !== q.type) return false;
    if (q.pinned && !note.pinned) return false;
    if (q.favorite && !note.favorite) return false;
    if (q.hasReminder && !note.reminderAt) return false;
    if (q.hasAttachment && !(Array.isArray(note.attachments) && note.attachments.length)) return false;
    if (q.collection && !noteCollections(note).some(c => norm(c) === norm(q.collection))) return false;
    if (q.folder) {
      const want = norm(q.folder);
      const parts = folderNamesOf(note, ctx);
      const path = norm(parts.join('/'));
      if (!parts.some(p => norm(p).includes(want)) && !path.includes(want)) return false;
    }
    if (q.before || q.after) { // exclusivo dos dois lados, pelo dia local de updatedAt
      const day = localDay(note.updatedAt);
      if (!day) return false;
      if (q.before && !(day < q.before)) return false;
      if (q.after && !(day > q.after)) return false;
    }
    if (q.tags.length) {
      const tags = extractTags(note.content);
      for (const want of q.tags) if (!tags.some(t => t === want || t.startsWith(want + '/'))) return false;
    }
    if (q.terms.length) {
      const hay = norm(`${note.title || ''}\n${note.content || ''}`);
      for (const term of q.terms) if (!hay.includes(norm(term))) return false;
    }
    return true;
  }

  /* ---------- 11. Reordenação manual ---------- */
  // Move fromId p/ a posição de toId (o arrastado assume o lugar do alvo).
  // Id ausente ou fromId === toId: devolve cópia igual. Nunca mexe no original.
  function moveInList(ids, fromId, toId) {
    const list = Array.isArray(ids) ? [...ids] : [];
    const from = list.indexOf(fromId);
    const to = list.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return list;
    list.splice(from, 1);
    list.splice(to, 0, fromId);
    return list;
  }
  // order numérico crescente; sem order vai p/ o fim; desempate updatedAt desc.
  // É só ordenação: não descarta nota nenhuma (lixeira inclusa).
  function sortManual(notes) {
    const ord = n => (typeof n.order === 'number' && Number.isFinite(n.order)) ? n.order : Infinity;
    return [...(Array.isArray(notes) ? notes : [])].sort((a, b) =>
      (ord(a) - ord(b)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
  }

  /* ---------- 6. Kanban ---------- */
  // Decisão: nota sem status NÃO entra em coluna nenhuma (nem vira
  // "a-fazer" disfarçada); ela volta em semStatus (array, .length conta),
  // p/ a interface mostrar "sem status: N" e deixar o Jean decidir.
  function kanbanColumns(notes) {
    const columns = STATUS_LIST.map(s => ({ status: s.id, label: s.label, notes: [] }));
    const semStatus = [];
    for (const n of live(notes)) {
      const col = columns.find(c => c.status === normalizeProps(n).status);
      if (col) col.notes.push(n); else semStatus.push(n);
    }
    for (const c of columns) c.notes = sortManual(c.notes);
    return { columns, semStatus: sortManual(semStatus) };
  }

  /* ---------- 7. Calendário do mês ---------- */
  // Semana começa domingo. Nota entra pelo props.dueDate; sem prazo,
  // pelo dia local do reminderAt. Célula fora do mês: {day:null, date:null}.
  function calendarMonth(notes, year, month0) {
    const first = new Date(year, month0, 1);
    if (isNaN(first)) return { weeks: [] };
    const y = first.getFullYear(), mo = first.getMonth();
    const daysInMonth = new Date(y, mo + 1, 0).getDate();
    const byDay = new Map();
    for (const n of live(notes)) {
      const due = normalizeProps(n).dueDate || (n.reminderAt ? localDay(n.reminderAt) : '');
      if (!due) continue;
      if (!byDay.has(due)) byDay.set(due, []);
      byDay.get(due).push(n);
    }
    const cells = [];
    for (let i = 0; i < first.getDay(); i++) cells.push({ day: null, date: null, notes: [] });
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${y}-${pad2(mo + 1)}-${pad2(d)}`;
      cells.push({ day: d, date, notes: sortManual(byDay.get(date) || []) });
    }
    while (cells.length % 7) cells.push({ day: null, date: null, notes: [] });
    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    return { weeks };
  }

  /* ---------- 8. Marca-texto ==texto== / ==cor:texto== ---------- */
  // Amarelo é o padrão sem prefixo; cor inválida/sem cor também cai no padrão.
  function highlightSyntax(colorId) {
    const id = normalizeColor(colorId);
    return (!id || id === 'amarelo') ? { open: '==', close: '==' } : { open: `==${id}:`, close: '==' };
  }
  function applyHighlight(text, colorId) {
    const { open, close } = highlightSyntax(colorId);
    return open + String(text ?? '') + close;
  }
  // Entrada JÁ escapada em HTML: não escapa de novo. Só cores da paleta
  // viram <mark class="hl-cor">; prefixo desconhecido (==foo:x==) fica
  // literal, e ==nota: importante== continua marca-texto amarelo comum.
  const HL_RE = /==(?:(limao|laranja|lilas|amarelo|rosa|azul|vermelho):)?([^=\n]+?)==/g;
  function renderHighlights(htmlEscapado) {
    return String(htmlEscapado ?? '').replace(HL_RE, (all, color, inner) => {
      if (!inner.trim()) return all;
      if (!color && /^[a-z]+:/.test(inner) && !COLORS.some(c => c.id && inner.startsWith(c.id + ':'))) {
        // "==foo:bar==" com foo fora da paleta: literal. Mas texto comum
        // com dois-pontos e espaço ("==nota: importante==") marca normal.
        if (!/^[a-z]+:\s/.test(inner)) return all;
      }
      return `<mark class="hl-${color || 'amarelo'}">${inner}</mark>`;
    });
  }

  /* ---------- 9. Tabelas Markdown (GFM) ---------- */
  const splitRow = line => {
    let s = String(line).trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const cells = []; let cur = '';
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; }
      else if (s[i] === '|') { cells.push(cur.trim()); cur = ''; }
      else cur += s[i];
    }
    cells.push(cur.trim());
    return cells;
  };
  const isSeparator = line => {
    if (!String(line).includes('-')) return false;
    const cells = splitRow(line);
    return cells.length > 0 && cells.every(c => /^:?-{1,}:?$/.test(c));
  };
  // Primeira tabela GFM do texto, ou null. Linhas curtas são completadas
  // com '' e longas cortadas na largura do cabeçalho.
  function parseTable(text) {
    const lines = String(text || '').split('\n');
    for (let i = 0; i + 1 < lines.length; i++) {
      if (!lines[i].includes('|') || !isSeparator(lines[i + 1])) continue;
      const headers = splitRow(lines[i]);
      if (headers.length !== splitRow(lines[i + 1]).length) continue;
      const rows = [];
      for (let j = i + 2; j < lines.length && lines[j].includes('|') && lines[j].trim(); j++) {
        const row = splitRow(lines[j]).slice(0, headers.length);
        while (row.length < headers.length) row.push('');
        rows.push(row);
      }
      return { headers, rows };
    }
    return null;
  }
  const escCell = v => String(v ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
  function tableToMarkdown(headers, rows) {
    const head = (Array.isArray(headers) && headers.length ? headers : ['Coluna 1']).map(escCell);
    const line = cells => `| ${cells.join(' | ')} |`;
    const out = [line(head), line(head.map(() => '---'))];
    for (const r of (Array.isArray(rows) ? rows : [])) {
      const cells = head.map((_, i) => escCell(Array.isArray(r) ? r[i] : ''));
      out.push(line(cells));
    }
    return out.join('\n');
  }
  function insertTableTemplate(cols, rows) {
    const c = Math.min(10, Math.max(1, Math.floor(cols) || 3));
    const r = Math.min(20, Math.max(0, Math.floor(rows) || 0));
    const headers = Array.from({ length: c }, (_, i) => `Coluna ${i + 1}`);
    return tableToMarkdown(headers, Array.from({ length: r }, () => Array(c).fill('')));
  }

  /* ---------- 10. Menu "/" de blocos ---------- */
  const SLASH_BLOCKS = [
    { id: 'titulo',       label: 'Título',       keywords: 'cabecalho heading h2', insert: '## ' },
    { id: 'lista',        label: 'Lista',        keywords: 'topicos itens bullet', insert: '- ' },
    { id: 'tarefa',       label: 'Tarefa',       keywords: 'checkbox feito pendente', insert: '- [ ] ' },
    { id: 'citacao',      label: 'Citação',      keywords: 'quote verso destaque', insert: '> ' },
    { id: 'tabela',       label: 'Tabela',       keywords: 'colunas linhas grade', insert: () => insertTableTemplate(3, 2) },
    { id: 'divisor',      label: 'Divisor',      keywords: 'linha separador hr', insert: '---\n' },
    { id: 'codigo',       label: 'Código',       keywords: 'code bloco programacao', insert: '```\n\n```' },
    { id: 'marca-texto',  label: 'Marca-texto',  keywords: 'destaque grifo highlight cor', insert: '==texto==' },
    { id: 'link-interno', label: 'Link interno', keywords: 'ligacao outra nota wiki', insert: '[[Título da nota]]' },
    { id: 'data-hoje',    label: 'Data de hoje', keywords: 'dia calendario agora',
      insert: (d = new Date()) => `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}` }
  ];
  // insert pode ser texto ou função (data/tabela): resolve p/ texto final.
  const slashInsertText = block => (typeof block.insert === 'function' ? block.insert() : String(block.insert ?? ''));
  function slashFilter(query) {
    const q = norm(String(query || '').replace(/^\//, ''));
    if (!q) return [...SLASH_BLOCKS];
    return SLASH_BLOCKS.filter(b => norm(`${b.id} ${b.label} ${b.keywords || ''}`).includes(q));
  }

  /* ---------- 13. Busca integrada (inclui cor) ---------- */
  // Com sintaxe de pasta inteligente (cor:rosa, #tag, status:feito…)
  // delega p/ matchSmart. Sem sintaxe, cada termo precisa casar em algum
  // lugar: título, conteúdo, #tag, nome/id da cor, status, prioridade,
  // tipo ou coleção. Query vazia devolve todas as notas vivas.
  function searchNotes(notes, query, ctx) {
    const list = live(notes);
    const parsed = parseSmartQuery(query);
    if (hasSmartFilters(parsed)) return list.filter(n => matchSmart(n, parsed, ctx));
    const terms = parsed.terms.map(norm).filter(Boolean);
    if (!terms.length) return list;
    return list.filter(n => {
      const props = normalizeProps(n);
      const color = colorById(n.color);
      const status = STATUS_LIST.find(s => s.id === props.status);
      const prio = PRIORITY_LIST.find(p => p.id === props.priority);
      const type = typeById(n.typeId);
      const hay = norm([
        n.title || '', n.content || '', extractTags(n.content).map(t => '#' + t).join(' '),
        color.id, color.label, props.status, status ? status.label : '',
        props.priority, prio ? prio.label : '', type.id, type.label,
        noteCollections(n).join(' ')
      ].join('\n'));
      return terms.every(t => hay.includes(t));
    });
  }

  const api = {
    COLORS, normalizeColor, colorById, notesByColor,
    parseSmartQuery, matchSmart,
    STATUS_LIST, PRIORITY_LIST, normalizeStatus, normalizePriority, normalizeProps,
    NOTE_TYPES, typeById, noteTypeId, normalizeTypeFields,
    collectionNames, notesInCollection, toggleCollection, noteCollections,
    kanbanColumns, calendarMonth,
    highlightSyntax, applyHighlight, renderHighlights,
    parseTable, tableToMarkdown, insertTableTemplate,
    SLASH_BLOCKS, slashFilter, slashInsertText,
    moveInList, sortManual, searchNotes
  };
  root.EntreExtra = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
