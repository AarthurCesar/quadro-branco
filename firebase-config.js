/**
 * Configuração do seu projeto Firebase.
 *
 * Enquanto os campos estiverem em branco, o Quadro Branco funciona normalmente
 * em modo local (dados só neste navegador, sem login e sem compartilhamento).
 *
 * Para ligar a sincronização e o compartilhamento, veja o passo a passo na
 * seção "Ativando a conta Google e o compartilhamento" do README.md.
 *
 * Estes valores são públicos por natureza — eles identificam o projeto, não
 * autorizam nada. Quem protege os dados são as regras em firestore.rules.
 */
export const firebaseConfig = {
  apiKey: "AIzaSyBML9qglc6beZZIVq6NHOxjor5iLtvqR5c",
  authDomain: "quadro-branco-69f05.firebaseapp.com",
  projectId: "quadro-branco-69f05",
  storageBucket: "quadro-branco-69f05.firebasestorage.app",
  messagingSenderId: "663436750197",
  appId: "1:663436750197:web:4dff3f3e9f85b4d035373c",
  measurementId: "G-VJP68Y3EXN"
};

/** Versão do SDK do Firebase carregada sob demanda a partir do CDN do Google. */
export const FIREBASE_SDK_VERSION = '12.17.0';
