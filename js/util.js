export const $ = (id) => document.getElementById(id);

export function newId() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

let lastStamp = 0;

/**
 * Carimbo de tempo estritamente crescente. Date.now() sozinho repete o valor
 * quando dois itens entram no mesmo milissegundo, e aí a ordenação por `order`
 * empata — o item restaurado pelo "Desfazer" reapareceria no lugar errado.
 */
export function monotonicNow() {
  const now = Date.now();
  lastStamp = now > lastStamp ? now : lastStamp + 1;
  return lastStamp;
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function initialOf(text) {
  return (String(text || '?').trim()[0] || '?').toUpperCase();
}

/** Remove uma chave de um objeto sem alterar o original. */
export function omit(obj, key) {
  const copy = { ...(obj || {}) };
  delete copy[key];
  return copy;
}

/** Emissor mínimo usado pelas stores para avisar a interface sobre mudanças. */
export function createEmitter() {
  const listeners = new Set();
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit(value) {
      for (const fn of [...listeners]) fn(value);
    },
    get size() {
      return listeners.size;
    },
  };
}

let toastTimer;

export function hideToast() {
  $('toast').classList.remove('show');
}

export function toast(message, action) {
  const box = $('toast');
  box.textContent = '';

  const span = document.createElement('span');
  span.textContent = message;
  box.append(span);

  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-btn';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      hideToast();
      action.run();
    });
    box.append(btn);
  }

  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 6000 : 3500);
}

/** Mensagem amigável para erros vindos do Firebase. */
export function describeError(err) {
  const code = err && err.code ? String(err.code) : '';
  if (code.includes('permission-denied')) return 'Você não tem permissão para isso.';
  if (code.includes('unavailable')) return 'Sem conexão. A alteração será enviada quando voltar.';
  if (code.includes('popup-blocked')) return 'O navegador bloqueou a janela de login.';
  if (code.includes('popup-closed-by-user')) return 'Login cancelado.';
  if (code.includes('network-request-failed')) return 'Falha de rede ao falar com o servidor.';
  if (code.includes('unauthorized-domain')) return 'Este domínio não está autorizado no Firebase.';
  return err && err.message ? err.message : 'Algo deu errado.';
}
