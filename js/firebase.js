/* Entrelinhas — Firebase Auth + Firestore via REST (site e APK, sem SDK).
   A configuração real é injetada na publicação em js/config.js. */
(function (root) {
  'use strict';
  const cfg = () => root.ENTRELINHAS_CONFIG || {};
  const configured = () => Boolean(cfg().apiKey && cfg().projectId && !String(cfg().apiKey).includes('COLE_AQUI'));

  /* Ponte nativa do APK: o WebView (origem file://) esbarra em CORS; o app
     faz o HTTPS por nós, só para os hosts do Firebase. No site, fetch normal. */
  let bridgeSeq = 0; const bridgeWaiters = new Map();
  root.__entrelinhasBridgeReply = (id, status, body) => {
    const w = bridgeWaiters.get(id); if (!w) return; bridgeWaiters.delete(id);
    w({ status, body });
  };
  function httpJson(method, url, body, headers) {
    const bridge = root.AndroidBridge;
    if (bridge && typeof bridge.http === 'function' && /^https:\/\/(identitytoolkit|securetoken|firestore)\.googleapis\.com\//.test(url)) {
      return new Promise((resolve, reject) => {
        const id = ++bridgeSeq;
        bridgeWaiters.set(id, r => {
          let data = null; try { data = r.body ? JSON.parse(r.body) : null; } catch { /* mantém null */ }
          // status < 0: a ponte nativa não conseguiu falar com o servidor
          // (sem internet, DNS, TLS). Vira erro nomeado, nunca silêncio.
          if (r.status < 0 && !(data && data.error)) data = { error: { message: 'CONNECTION_FAILED' } };
          resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, data });
        });
        // Content-Type explícito: sem ele o HttpsURLConnection manda
        // application/x-www-form-urlencoded e o Google não lê o JSON
        // (login/criar conta falhavam no APK com MISSING_EMAIL).
        try { bridge.http(id, method, url, body ? JSON.stringify(body) : '',
          JSON.stringify({ 'Content-Type': 'application/json', ...(headers || {}) })); }
        catch (e) { bridgeWaiters.delete(id); reject(e); }
        setTimeout(() => { if (bridgeWaiters.delete(id)) reject(new Error('Tempo esgotado falando com o servidor.')); }, 30000);
      });
    }
    return fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(headers || {}) }, body: body ? JSON.stringify(body) : undefined })
      .then(async r => { let data = null; try { data = await r.json(); } catch { /* sem corpo */ } return { ok: r.ok, status: r.status, data }; });
  }

  const AUTH = 'https://identitytoolkit.googleapis.com/v1/accounts:';
  const authUrl = action => `${AUTH}${action}?key=${encodeURIComponent(cfg().apiKey)}`;
  function authError(data, fallback) {
    const msg = data && data.error && data.error.message || '';
    const map = {
      EMAIL_EXISTS: 'Este e-mail já tem conta. Tente entrar.',
      EMAIL_NOT_FOUND: 'Não achei conta com este e-mail.',
      INVALID_PASSWORD: 'Senha incorreta.',
      INVALID_LOGIN_CREDENTIALS: 'E-mail ou senha incorretos.',
      WEAK_PASSWORD: 'A senha precisa de pelo menos 6 caracteres.',
      INVALID_EMAIL: 'E-mail inválido.',
      TOO_MANY_ATTEMPTS_TRY_LATER: 'Muitas tentativas. Espere um pouco e tente de novo.',
      USER_DISABLED: 'Esta conta foi desativada.',
      CONNECTION_FAILED: 'Sem conexão com o servidor. Confira a internet e tente de novo.',
      MISSING_EMAIL: 'Escreva seu e-mail.',
      MISSING_PASSWORD: 'Escreva sua senha.',
      OPERATION_NOT_ALLOWED: 'Login por e-mail não está liberado no servidor.',
      ADMIN_ONLY_OPERATION: 'O servidor recusou o pedido. Tente de novo; se continuar, avise o Jean.',
      INVALID_ID_TOKEN: 'Sessão expirada. Entre de novo.',
      TOKEN_EXPIRED: 'Sessão expirada. Entre de novo.',
      USER_NOT_FOUND: 'Não achei conta com este e-mail.'
    };
    const key = Object.keys(map).find(k => msg.startsWith(k));
    if (key) return new Error(map[key]);
    const code = msg.split(/[\s:]/)[0];
    return new Error(fallback || (code
      ? `Não deu certo agora (${code}). Tente de novo.`
      : 'Não deu certo agora. Tente de novo.'));
  }
  async function authCall(action, body, fallback) {
    if (!configured()) throw new Error('Login ainda não configurado nesta cópia.');
    const r = await httpJson('POST', authUrl(action), body);
    if (!r.ok) throw authError(r.data, fallback);
    return r.data;
  }
  const sessionFrom = d => ({
    uid: d.localId, email: d.email, idToken: d.idToken, refreshToken: d.refreshToken,
    expiresAt: Date.now() + (Number(d.expiresIn || 3600) - 60) * 1000
  });

  const Auth = {
    configured,
    async signUp(email, password) {
      const d = await authCall('signUp', { email, password, returnSecureToken: true });
      const s = sessionFrom(d);
      await Auth.sendVerification(s.idToken).catch(() => {});
      return s;
    },
    async signIn(email, password) {
      const d = await authCall('signInWithPassword', { email, password, returnSecureToken: true });
      return sessionFrom(d);
    },
    sendVerification: idToken => authCall('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken }),
    resetPassword: email => authCall('sendOobCode', { requestType: 'PASSWORD_RESET', email }),
    async lookup(idToken) {
      const d = await authCall('lookup', { idToken });
      const u = (d.users || [])[0] || {};
      return { email: u.email, emailVerified: Boolean(u.emailVerified) };
    },
    async refresh(session) {
      const r = await httpJson('POST', `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(cfg().apiKey)}`,
        { grant_type: 'refresh_token', refresh_token: session.refreshToken });
      if (!r.ok) throw authError(r.data, 'Sessão expirada. Entre de novo.');
      return { ...session, uid: r.data.user_id, idToken: r.data.id_token, refreshToken: r.data.refresh_token,
        expiresAt: Date.now() + (Number(r.data.expires_in || 3600) - 60) * 1000 };
    }
  };

  /* ---------- Firestore REST: codificação de valores ---------- */
  function encodeValue(v) {
    if (v === null || v === undefined) return { nullValue: null };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (typeof v === 'string') return { stringValue: v };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
    return { mapValue: { fields: encodeFields(v) } };
  }
  function encodeFields(obj) { const f = {}; for (const [k, v] of Object.entries(obj)) if (v !== undefined) f[k] = encodeValue(v); return f; }
  function decodeValue(v) {
    if (!v) return null;
    if ('nullValue' in v) return null;
    if ('booleanValue' in v) return v.booleanValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return v.doubleValue;
    if ('stringValue' in v) return v.stringValue;
    if ('timestampValue' in v) return Date.parse(v.timestampValue);
    if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
    if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
    return null;
  }
  function decodeFields(fields) { const o = {}; for (const [k, v] of Object.entries(fields || {})) o[k] = decodeValue(v); return o; }

  function makeDb(getSession) {
    const base = () => `https://firestore.googleapis.com/v1/projects/${cfg().projectId}/databases/(default)/documents`;
    async function call(method, path, body) {
      let s = getSession();
      if (!s) throw new Error('Sem sessão.');
      if (Date.now() > s.expiresAt) { s = await Auth.refresh(s); root.__entrelinhasSessionRefreshed && root.__entrelinhasSessionRefreshed(s); }
      const r = await httpJson(method, base() + path, body, { Authorization: 'Bearer ' + s.idToken });
      if (!r.ok) {
        if (r.status < 0) throw new Error('Sem conexão com o servidor. Confira a internet e tente de novo.');
        const msg = r.data && r.data.error && r.data.error.message;
        throw new Error(msg || ('Erro do servidor (' + r.status + ').'));
      }
      return r.data;
    }
    const docPath = (uid, coll, id) => `/users/${uid}/${coll}/${encodeURIComponent(id)}`;
    return {
      async list(uid, coll) {
        const out = []; let pageToken = '';
        do {
          const q = `?pageSize=300${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`;
          const d = await call('GET', `/users/${uid}/${coll}${q}`);
          for (const doc of d.documents || []) {
            const id = decodeURIComponent(doc.name.split('/').pop());
            out.push({ id, ...decodeFields(doc.fields) });
          }
          pageToken = d.nextPageToken || '';
        } while (pageToken);
        return out;
      },
      async queryEquals(uid, coll, field, value) {
        const d = await call('POST', `/users/${uid}:runQuery`, {
          structuredQuery: {
            from: [{ collectionId: coll }],
            where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: encodeValue(value) } }
          }
        });
        return (Array.isArray(d) ? d : []).filter(r => r.document).map(r => ({
          id: decodeURIComponent(r.document.name.split('/').pop()),
          ...decodeFields(r.document.fields)
        }));
      },
      async put(uid, coll, id, data) {
        const { id: _drop, ...fields } = data;
        await call('PATCH', docPath(uid, coll, id), { fields: encodeFields(fields) });
      },
      async remove(uid, coll, id) { await call('DELETE', docPath(uid, coll, id)); },
      async putProfile(uid, data) {
        await call('PATCH', `/users/${uid}`, { fields: encodeFields(data) });
      },
      // Escrita em lote (commit) para importações/backup sem centenas de pedidos.
      async batch(uid, writes) {
        for (let i = 0; i < writes.length; i += 400) {
          const slice = writes.slice(i, i + 400);
          const body = { writes: slice.map(w => {
            const name = `projects/${cfg().projectId}/databases/(default)/documents/users/${uid}/${w.coll}/${w.id}`;
            if (w.delete) return { delete: name };
            const { id: _d, ...fields } = w.data;
            return { update: { name, fields: encodeFields(fields) } };
          }) };
          await call('POST', ':commit', body);
        }
      }
    };
  }

  /* Nota pública por link (só leitura): documento em public/{token}.
     Leitura sem login (regra pública só desse documento); escrita/exclusão
     só do dono autenticado. Revogar = apagar o documento. */
  const publicBase = () => `https://firestore.googleapis.com/v1/projects/${cfg().projectId}/databases/(default)/documents/public`;
  async function getPublicNote(token) {
    if (!configured()) throw new Error('Nota pública ainda não configurada nesta cópia.');
    const r = await httpJson('GET', publicBase() + '/' + encodeURIComponent(token));
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('Não consegui abrir esta nota pública agora.');
    return decodeFields(r.data.fields || {});
  }
  async function putPublicNote(session, token, data) {
    const r = await httpJson('PATCH', publicBase() + '/' + encodeURIComponent(token),
      { fields: encodeFields(data) }, { Authorization: 'Bearer ' + session.idToken });
    if (!r.ok) throw new Error('Não consegui publicar a nota agora.');
  }
  async function deletePublicNote(session, token) {
    const r = await httpJson('DELETE', publicBase() + '/' + encodeURIComponent(token),
      null, { Authorization: 'Bearer ' + session.idToken });
    if (!r.ok && r.status !== 404) throw new Error('Não consegui revogar o link agora.');
  }

  root.EntreFirebase = { Auth, makeDb, configured, encodeFields, decodeFields, httpJson, getPublicNote, putPublicNote, deletePublicNote };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.EntreFirebase;
})(typeof window !== 'undefined' ? window : globalThis);
