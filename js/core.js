/* Entrelinhas — núcleo puro (testável em Node e no navegador). */
(function (root) {
  'use strict';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const uid = () => (root.crypto && crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  /* ---------- #etiquetas ---------- */
  // Reconhece #tag e #pai/filha; ignora título Markdown (# Título) e fragmento de URL.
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
  function tagCounts(notes) {
    const counts = new Map();
    for (const n of notes) for (const t of extractTags(n.content)) {
      const parts = t.split('/');
      for (let i = 1; i <= parts.length; i++) {
        const key = parts.slice(0, i).join('/');
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    return [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag));
  }
  const noteHasTag = (note, tag) => extractTags(note.content).some(t => t === tag || t.startsWith(tag + '/'));

  /* ---------- [[links]] ---------- */
  function extractLinks(text) {
    const out = []; const re = /\[\[([^\]\n]+)\]\]/g; let m;
    while ((m = re.exec(String(text || '')))) { const t = m[1].split('|')[0].trim(); if (t) out.push(t); }
    return out;
  }
  function extractUrls(text) {
    const out = []; const re = /https?:\/\/[^\s<>"')\]]+/gi; let m;
    while ((m = re.exec(String(text || '')))) out.push(m[0].replace(/[.,;:!?]+$/, ''));
    return [...new Set(out)];
  }
  function isPublicHttpUrl(u) {
    try {
      const url = new URL(u);
      if (!/^https?:$/.test(url.protocol)) return false;
      const h = url.hostname.toLowerCase();
      if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
        const [a, b] = h.split('.').map(Number);
        if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return false;
      }
      if (h.includes(':')) return false; // IPv6 literal: fora
      return h.includes('.');
    } catch { return false; }
  }

  /* ---------- Markdown seguro ---------- */
  function renderMarkdown(text, resolveTitle) {
    const lines = String(text || '').split('\n');
    let html = '', inList = false, taskIndex = -1;
    const inline = s => {
      let t = esc(s);
      t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
      t = t.replace(/==([a-z]+):([^=]+)==/g, (all, cor, txt) =>
        ['limao','laranja','lilas','amarelo','rosa','azul','vermelho'].includes(cor)
          ? `<mark class="hl-${cor}">${txt}</mark>` : all);
      t = t.replace(/==([^=]+)==/g, '<mark class="hl-amarelo">$1</mark>');
      t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
      t = t.replace(/\[\[([^\]]+)\]\]/g, (all, inner) => {
        const title = inner.split('|')[0].trim();
        const id = resolveTitle ? resolveTitle(title) : null;
        return id
          ? `<button type="button" class="internal-link" data-open-note="${esc(id)}">${esc(title)}</button>`
          : `<span class="unresolved-link" title="Nota ainda não criada">${esc(title)}</span>`;
      });
      t = t.replace(/(https?:\/\/[^\s<]+)/g, u => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
      t = t.replace(/(^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu, (all, pre, tag) =>
        `${pre}<button type="button" class="tag-chip inline" data-tag="${esc(tag.toLowerCase())}">#${esc(tag)}</button>`);
      return t;
    };
    const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
    for (let li = 0; li < lines.length; li++) {
      const raw = lines[li];
      const line = raw.replace(/\r$/, '');
      // Tabela Markdown: cabeçalho + linha de --- + linhas
      if (line.includes('|') && li + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[li + 1]) && lines[li + 1].includes('-')) {
        if (inList) { html += '</div>'; inList = false; }
        const head = cells(line); li++;
        let body = '';
        while (li + 1 < lines.length && lines[li + 1].includes('|') && lines[li + 1].trim()) {
          li++; const row = cells(lines[li]);
          body += '<tr>' + head.map((_, i) => `<td>${inline(row[i] || '')}</td>`).join('') + '</tr>';
        }
        html += '<table><thead><tr>' + head.map(h => `<th>${inline(h)}</th>`).join('') +
          '</tr></thead><tbody>' + body + '</tbody></table>';
        continue;
      }
      const task = line.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/);
      const item = line.match(/^\s*[-*]\s+(.*)$/);
      if (task) {
        taskIndex++;
        if (!inList) { html += '<div class="md-list">'; inList = true; }
        const done = task[1].toLowerCase() === 'x';
        html += `<label class="md-task${done ? ' done' : ''}"><input type="checkbox" data-task="${taskIndex}" ${done ? 'checked' : ''}><span>${inline(task[2])}</span></label>`;
        continue;
      }
      if (item) {
        if (!inList) { html += '<div class="md-list">'; inList = true; }
        html += `<p class="md-list-item">${inline(item[1])}</p>`;
        continue;
      }
      if (inList) { html += '</div>'; inList = false; }
      const h = line.match(/^(#{1,3})\s+(.*)$/);
      if (h) { html += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`; continue; }
      if (/^\s*---+\s*$/.test(line)) { html += '<hr>'; continue; }
      if (/^\s*>\s?/.test(line)) { html += `<blockquote>${inline(line.replace(/^\s*>\s?/, ''))}</blockquote>`; continue; }
      if (!line.trim()) { html += '<p class="md-blank"></p>'; continue; }
      html += `<p>${inline(line)}</p>`;
    }
    if (inList) html += '</div>';
    return html;
  }
  function toggleTask(text, index) {
    let i = -1;
    return String(text || '').split('\n').map(line => {
      const m = line.match(/^(\s*[-*]\s+\[)( |x|X)(\]\s+.*)$/);
      if (!m) return line;
      i++;
      if (i !== index) return line;
      return m[1] + (m[2].toLowerCase() === 'x' ? ' ' : 'x') + m[3];
    }).join('\n');
  }
  function counts(text) {
    const t = String(text || '');
    return {
      words: (t.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []).length,
      chars: t.length,
      verses: t.split('\n').filter(l => l.trim()).length
    };
  }

  /* ---------- Pastas ---------- */
  function folderPath(folders, id) {
    const byId = new Map(folders.map(f => [f.id, f]));
    const parts = []; let cur = byId.get(id); const seen = new Set();
    while (cur && !seen.has(cur.id)) { seen.add(cur.id); parts.unshift(cur.name); cur = byId.get(cur.parentId); }
    return parts;
  }
  function descendantIds(folders, id) {
    const out = new Set([id]); let grew = true;
    while (grew) { grew = false; for (const f of folders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); grew = true; } }
    return out;
  }
  const canMoveFolder = (folders, id, newParentId) => !newParentId || !descendantIds(folders, id).has(newParentId);
  function folderNoteCount(folders, notes, id, includeSub = true) {
    const ids = includeSub ? descendantIds(folders, id) : new Set([id]);
    return notes.filter(n => !n.trashed && ids.has(n.folderId)).length;
  }

  /* ---------- ZIP (store + leitura deflate) ---------- */
  const CRC_TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
  function crc32(bytes) { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zipStore(files) { // files: [{name, data:Uint8Array}]
    const enc = new TextEncoder(); const chunks = []; const central = []; let offset = 0;
    const u16 = v => new Uint8Array([v & 255, (v >> 8) & 255]);
    const u32 = v => new Uint8Array([v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255]);
    for (const f of files) {
      const name = enc.encode(f.name); const crc = crc32(f.data); const size = f.data.length;
      const local = [u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(size), u32(size), u16(name.length), u16(0), name, f.data];
      const localLen = local.reduce((a, c) => a + c.length, 0);
      chunks.push(...local);
      central.push(u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(size), u32(size), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name);
      offset += localLen;
    }
    const centralLen = central.reduce((a, c) => a + c.length, 0);
    const end = [u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(centralLen), u32(offset), u16(0)];
    const all = [...chunks, ...central, ...end];
    const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
    let p = 0; for (const c of all) { out.set(c, p); p += c.length; }
    return out;
  }
  function safeZipPath(name) {
    const parts = String(name || '').replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
    if (parts.some(p => p === '..')) return null;
    return parts.join('/');
  }
  async function unzip(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= 0 && i > bytes.length - 66000; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Arquivo ZIP inválido.');
    const total = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder(); const out = [];
    for (let n = 0; n < total; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('ZIP corrompido.');
      const method = dv.getUint16(p + 10, true);
      const compSize = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const localOff = dv.getUint32(p + 42, true);
      const name = dec.decode(bytes.slice(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      const safe = safeZipPath(name);
      if (!safe || name.endsWith('/')) continue;
      const lNameLen = dv.getUint16(localOff + 26, true);
      const lExtraLen = dv.getUint16(localOff + 28, true);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const comp = bytes.slice(start, start + compSize);
      let data;
      if (method === 0) data = comp;
      else if (method === 8) {
        if (typeof DecompressionStream === 'undefined') throw new Error('Este aparelho não consegue abrir ZIP compactado.');
        const stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } else throw new Error('ZIP com método não suportado.');
      out.push({ name: safe, data });
    }
    return out;
  }

  /* ---------- Frontmatter / nomes ---------- */
  const safeFileName = s => (String(s || 'sem-titulo').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 90) || 'sem-titulo');
  function noteToMarkdown(note, folderNames) {
    const tags = extractTags(note.content);
    const fm = ['---', `title: ${JSON.stringify(note.title || 'Sem título')}`];
    if (tags.length) fm.push(`tags: [${tags.join(', ')}]`);
    if (folderNames && folderNames.length) fm.push(`folder: ${JSON.stringify(folderNames.join('/'))}`);
    fm.push(`created: ${new Date(note.createdAt || Date.now()).toISOString()}`);
    fm.push(`updated: ${new Date(note.updatedAt || Date.now()).toISOString()}`, '---', '');
    return fm.join('\n') + (note.content || '') + '\n';
  }
  function parseMarkdownFile(text, fileName) {
    let body = String(text || ''), title = '';
    const m = body.match(/^---\n([\s\S]*?)\n---\n?/);
    if (m) {
      const t = m[1].match(/^title:\s*(.+)$/m);
      if (t) { try { title = JSON.parse(t[1]); } catch { title = t[1].replace(/^"|"$/g, ''); } }
      body = body.slice(m[0].length);
    }
    if (!title) { const h = body.match(/^#\s+(.+)$/m); title = h ? h[1].trim() : safeFileName(String(fileName || 'Nota').replace(/\.(md|markdown)$/i, '')); }
    return { title: String(title).slice(0, 200), content: body.replace(/\n$/, '') };
  }

  /* ---------- Pix (valor livre) ---------- */
  function crc16(str) {
    let crc = 0xFFFF;
    for (let i = 0; i < str.length; i++) {
      crc ^= str.charCodeAt(i) << 8;
      for (let k = 0; k < 8; k++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }
  function pixPayload(key, name, city) {
    const f = (id, v) => id + String(v.length).padStart(2, '0') + v;
    const merchant = f('00', 'br.gov.bcb.pix') + f('01', key);
    const base = f('00', '01') + f('01', '11') + f('26', merchant) + f('52', '0000') + f('53', '986') +
      f('58', 'BR') + f('59', name.slice(0, 25)) + f('60', city.slice(0, 15)) + f('62', f('05', '***')) + '6304';
    return base + crc16(base);
  }

  /* ---------- Backup: mesclar sem duplicar ---------- */
  function mergeBackup(current, incoming) {
    const folderKey = f => norm(f.name) + '|' + (f.parentKey || '');
    const curFolders = current.folders.map(f => ({ ...f }));
    const byId = new Map(curFolders.map(f => [f.id, f]));
    const keyOf = f => { const parts = []; let c = f; const seen = new Set(); while (c && !seen.has(c.id)) { seen.add(c.id); parts.unshift(norm(c.name)); c = byId.get(c.parentId); } return parts.join('/'); };
    const existingKeys = new Map(curFolders.map(f => [keyOf(f), f.id]));
    const idMap = new Map(); const newFolders = [];
    const sorted = [...incoming.folders].sort((a, b) => (a.depth || 0) - (b.depth || 0));
    for (const f of sorted) {
      const parentMapped = f.parentId ? idMap.get(f.parentId) : null;
      const parent = parentMapped ? byId.get(parentMapped) : null;
      const key = (parent ? keyOf(parent) + '/' : '') + norm(f.name);
      if (existingKeys.has(key)) { idMap.set(f.id, existingKeys.get(key)); continue; }
      const nf = { id: uid(), name: f.name, parentId: parentMapped || null, createdAt: f.createdAt || Date.now(), updatedAt: Date.now() };
      curFolders.push(nf); byId.set(nf.id, nf); existingKeys.set(key, nf.id); idMap.set(f.id, nf.id); newFolders.push(nf);
    }
    const sig = n => norm(n.title) + '|' + norm(n.content).slice(0, 400) + '|' + (n.content || '').length;
    const existing = new Set(current.notes.map(sig));
    const newNotes = []; let skipped = 0;
    for (const n of incoming.notes) {
      if (existing.has(sig(n))) { skipped++; continue; }
      const nn = { ...n, id: uid(), folderId: n.folderId ? (idMap.get(n.folderId) || null) : null };
      newNotes.push(nn); existing.add(sig(nn));
    }
    return { folders: curFolders, newFolders, newNotes, skipped, idMap };
  }

  /* ---------- Lembretes (notificação real) ---------- */
  // Modelo na nota: reminderAt (epoch ms da próxima ocorrência) +
  // reminderRepeat: '' | 'daily' | 'weekly'. Backup antigo sem o campo
  // continua válido (normalizeRepeat devolve '').
  const normalizeRepeat = v => (v === 'daily' || v === 'weekly') ? v : '';
  // Próxima ocorrência estritamente depois de `now`. Único vencido devolve 0
  // (quem avisa é o banner dentro do app; não reagendar passado).
  function nextReminderAt(at, repeat, now = Date.now()) {
    at = Number(at) || 0;
    if (!at) return 0;
    if (at > now) return at;
    const r = normalizeRepeat(repeat);
    if (!r) return 0;
    const d = new Date(at);
    const step = r === 'daily' ? 1 : 7;
    do { d.setDate(d.getDate() + step); } while (d.getTime() <= now);
    return d.getTime();
  }
  // Lista p/ agendar no aparelho: notas vivas com lembrete, próxima
  // ocorrência futura, ordenada. Título é o único conteúdo que sai da nota.
  function reminderSchedule(notes, now = Date.now()) {
    return (notes || [])
      .filter(n => n && !n.trashed && n.reminderAt)
      .map(n => ({ id: n.id, title: String(n.title || 'Sem título').slice(0, 200),
        at: nextReminderAt(n.reminderAt, n.reminderRepeat, now),
        repeat: normalizeRepeat(n.reminderRepeat) }))
      .filter(x => x.at > now)
      .sort((a, b) => a.at - b.at);
  }
  // Lembretes vencidos aguardando conclusão dentro do app.
  const dueReminders = (notes, now = Date.now()) =>
    (notes || []).filter(n => n && !n.trashed && n.reminderAt && n.reminderAt <= now);

  const api = { esc, uid, norm, extractTags, tagCounts, noteHasTag, extractLinks, extractUrls, isPublicHttpUrl, renderMarkdown, toggleTask, counts, folderPath, descendantIds, canMoveFolder, folderNoteCount, crc32, zipStore, unzip, safeZipPath, safeFileName, noteToMarkdown, parseMarkdownFile, crc16, pixPayload, mergeBackup, normalizeRepeat, nextReminderAt, reminderSchedule, dueReminders };
  root.EntreCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
