/* Entrelinhas — cofre das notas bloqueadas (criptografia real no aparelho).
 *
 * O que isto faz: cifra o CONTEÚDO de uma nota bloqueada com a senha da
 * pessoa, usando WebCrypto (PBKDF2-SHA256, 210 mil iterações, para derivar
 * a chave; AES-GCM 256 para cifrar). Salt (16 bytes) e IV (12 bytes) são
 * aleatórios por nota. O servidor guarda só o objeto cifrado (texto
 * cifrado em base64) — sem a senha, nem o servidor nem o Jean leem a nota.
 * É a resposta honesta ao "E2EE total": cifrar tudo quebraria busca,
 * preview e links; aqui só o conteúdo das notas bloqueadas é cifrado.
 *
 * Limites honestos (quem integra precisa mostrar isto na tela):
 * - Esquecer a senha = conteúdo irrecuperável. Não há "esqueci a senha",
 *   nem Jean nem o servidor conseguem recuperar. Sem exceção.
 * - Só o texto passado a encryptNote é cifrado. Título, etiquetas, pasta,
 *   datas e qualquer metadado fora do payload NÃO são cifrados por este
 *   módulo — quem integra decide o que entra no texto cifrado (ex.: pôr
 *   título+conteúdo juntos no plaintext) e o que fica visível fora.
 * - A busca não enxerga o conteúdo de nota bloqueada (só enxerga o que
 *   estiver fora do payload, como o título, se ele ficar fora).
 * - Senha fraca continua fraca: o PBKDF2 encarece o ataque, mas quem
 *   tiver o texto cifrado pode tentar senhas fora do app, sem limite de
 *   tentativas. Use passwordHintStrength só como dica, nunca como garantia.
 * - Exige contexto seguro (https ou localhost) no navegador, que é onde
 *   crypto.subtle existe. Funciona também em Node 20+ (globalThis.crypto).
 * - Senha errada e texto cifrado adulterado falham do mesmo jeito
 *   (autenticação do AES-GCM): não dá para distinguir um do outro.
 */
(function (root) {
  'use strict';

  const ITERATIONS = 210000;
  const SALT_BYTES = 16;
  const IV_BYTES = 12;
  // Teto de sanidade ao ler payload: iterações absurdas travariam o aparelho.
  const MAX_ITERATIONS = 2000000;

  /* ---------- base64 (Uint8Array <-> string) ---------- */
  function b64encode(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < u8.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
    }
    return btoa(bin);
  }

  function b64decode(str) {
    const bin = atob(String(str));
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }

  // Base64 válido e decodificável, sem lançar exceção.
  function tryB64decode(str) {
    if (typeof str !== 'string' || !str) return null;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(str) || str.length % 4 !== 0) return null;
    try { return b64decode(str); } catch (_) { return null; }
  }

  /* ---------- reconhecimento do payload ---------- */
  function isVaultPayload(x) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
    if (x.v !== 1 || x.alg !== 'AES-GCM' || x.kdf !== 'PBKDF2-SHA256') return false;
    if (!Number.isInteger(x.iterations) || x.iterations < 1 || x.iterations > MAX_ITERATIONS) return false;
    const salt = tryB64decode(x.salt);
    const iv = tryB64decode(x.iv);
    const data = tryB64decode(x.data);
    if (!salt || salt.length !== SALT_BYTES) return false;
    if (!iv || iv.length !== IV_BYTES) return false;
    // AES-GCM acrescenta a tag de autenticação (16 bytes) ao texto cifrado;
    // até uma nota vazia gera data com pelo menos esses 16 bytes.
    if (!data || data.length < 16) return false;
    return true;
  }

  /* ---------- chave ---------- */
  function subtle() {
    const c = root.crypto || (typeof globalThis !== 'undefined' ? globalThis.crypto : null);
    if (!c || !c.subtle || typeof c.getRandomValues !== 'function') {
      throw new Error('Criptografia não disponível neste aparelho ou navegador.');
    }
    return c;
  }

  async function deriveKey(password, salt, iterations) {
    const c = subtle();
    const material = await c.subtle.importKey(
      'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return c.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']);
  }

  /* ---------- cifrar / decifrar ---------- */
  async function encryptNote(password, plaintext) {
    if (typeof password !== 'string' || !password) {
      throw new Error('Informe uma senha para bloquear a nota.');
    }
    const c = subtle();
    const salt = c.getRandomValues(new Uint8Array(SALT_BYTES));
    const iv = c.getRandomValues(new Uint8Array(IV_BYTES));
    const key = await deriveKey(password, salt, ITERATIONS);
    const cipher = await c.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(String(plaintext ?? '')));
    return {
      v: 1,
      alg: 'AES-GCM',
      kdf: 'PBKDF2-SHA256',
      iterations: ITERATIONS,
      salt: b64encode(salt),
      iv: b64encode(iv),
      data: b64encode(new Uint8Array(cipher))
    };
  }

  async function decryptNote(password, payload) {
    if (!isVaultPayload(payload)) {
      throw new Error('Nota bloqueada inválida.');
    }
    if (typeof password !== 'string' || !password) {
      throw new Error('Senha incorreta.');
    }
    const c = subtle();
    const key = await deriveKey(password, b64decode(payload.salt), payload.iterations);
    let plain;
    try {
      plain = await c.subtle.decrypt(
        { name: 'AES-GCM', iv: b64decode(payload.iv) },
        key,
        b64decode(payload.data));
    } catch (_) {
      // Senha errada ou conteúdo adulterado: o GCM não distingue.
      throw new Error('Senha incorreta.');
    }
    return new TextDecoder().decode(plain);
  }

  /* ---------- dica de força da senha (simples e honesta) ---------- */
  // Só uma dica para a tela: comprimento e variedade contam; senhas
  // óbvias/repetidas perdem ponto. Não mede segurança de verdade —
  // uma frase longa e única vale mais que símbolos decorados.
  const COMMON = ['senha', 'password', '123456', '12345678', 'qwerty',
    'abc123', 'entrelinhas', 'brasil', 'futebol', 'amor', 'deus'];
  const LABELS = ['muito fraca', 'fraca', 'razoável', 'forte', 'muito forte'];

  function passwordHintStrength(password) {
    const pw = typeof password === 'string' ? password : '';
    if (!pw) return { score: 0, label: LABELS[0] };
    let score = 0;
    if (pw.length >= 8) score++;
    if (pw.length >= 14) score++;
    const classes = [/[a-zà-ÿ]/.test(pw), /[A-ZÀ-Ÿ]/.test(pw), /[0-9]/.test(pw),
      /[^a-zA-Zà-ÿÀ-Ÿ0-9\s]/.test(pw)].filter(Boolean).length;
    if (classes >= 3) score++;
    if (classes === 4 || pw.length >= 20) score++;
    const lower = pw.toLowerCase();
    if (COMMON.some(w => lower.includes(w))) score--;
    if (/^(.)\1+$/.test(pw)) score = 0;               // tudo o mesmo caractere
    if (/^(0123|1234|2345|3456|4567|5678|6789|abcd|qwerty)/.test(lower)) score--;
    score = Math.max(0, Math.min(4, score));
    return { score, label: LABELS[score] };
  }

  const api = {
    encryptNote, decryptNote, isVaultPayload, passwordHintStrength,
    b64encode, b64decode, ITERATIONS
  };
  root.EntreVault = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
