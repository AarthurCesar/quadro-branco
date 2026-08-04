import { firebaseConfig, FIREBASE_SDK_VERSION } from '../firebase-config.js';

const CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/`;

export function isConfigured() {
  return Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.authDomain);
}

let loading = null;

/**
 * Carrega o SDK do Firebase sob demanda. Enquanto ninguém tenta entrar na
 * conta, o app não baixa nada disso — o modo local continua leve e offline.
 */
export function loadFirebase() {
  if (!isConfigured()) return Promise.reject(new Error('Firebase não configurado'));
  if (!loading) loading = boot();
  return loading;
}

async function boot() {
  const [appMod, authMod, dbMod] = await Promise.all([
    import(`${CDN}firebase-app.js`),
    import(`${CDN}firebase-auth.js`),
    import(`${CDN}firebase-firestore.js`),
  ]);

  const app = appMod.initializeApp(firebaseConfig);

  // Cache persistente: o app continua abrindo e aceitando alterações offline,
  // e o Firestore reenvia tudo quando a conexão volta.
  let db;
  try {
    db = dbMod.initializeFirestore(app, {
      localCache: dbMod.persistentLocalCache({ tabManager: dbMod.persistentMultipleTabManager() }),
    });
  } catch (err) {
    console.warn('Cache offline indisponível; seguindo apenas online.', err);
    db = dbMod.getFirestore(app);
  }

  const auth = authMod.getAuth(app);
  auth.useDeviceLanguage();

  return { app, auth, db, authMod, dbMod };
}

export async function signIn() {
  const { auth, authMod } = await loadFirebase();
  const provider = new authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await authMod.signInWithPopup(auth, provider);
  } catch (err) {
    const code = String(err?.code || '');
    // Alguns navegadores (e o modo standalone do PWA) bloqueiam popups.
    if (code.includes('popup-blocked') || code.includes('operation-not-supported')) {
      await authMod.signInWithRedirect(auth, provider);
      return;
    }
    throw err;
  }
}

export async function signOutUser() {
  const { auth, authMod } = await loadFirebase();
  await authMod.signOut(auth);
}

/**
 * Observa o estado de login. Chama `cb(null)` imediatamente quando o projeto
 * não está configurado, mantendo o app inteiramente em modo local.
 */
export async function watchUser(cb) {
  if (!isConfigured()) {
    cb(null);
    return () => {};
  }
  const { auth, authMod } = await loadFirebase();
  authMod.getRedirectResult(auth).catch((err) => {
    console.warn('Retorno do login por redirecionamento falhou.', err);
  });
  return authMod.onAuthStateChanged(auth, (user) => {
    cb(user ? {
      uid: user.uid,
      email: (user.email || '').toLowerCase(),
      name: user.displayName || user.email || 'Sem nome',
      photo: user.photoURL || '',
    } : null);
  });
}
