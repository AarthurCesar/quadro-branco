# ⬜ Quadro Branco

> **Quadro Branco** é uma aplicação web leve para organizar suas listas em quadros —
> sozinho ou junto com outras pessoas. Funciona no navegador, pode ser instalado como
> aplicativo (PWA) e continua funcionando offline.

---

## 📌 Sobre o Projeto

Cada **quadro** é uma lista com nome e ícone próprios: Tarefas, Mercado, Viagem, Casa —
o que você quiser. Você alterna entre eles pelas abas no topo.

O app tem dois modos, e a troca entre eles é transparente:

| | **Modo local** | **Modo conta** |
|---|---|---|
| Como ativa | Padrão, sem cadastro | Botão **Entrar** (conta Google) |
| Onde ficam os dados | `localStorage` do navegador | Firestore, na sua conta |
| Vários dispositivos | Não | Sim, em tempo real |
| Compartilhar quadros | Não | Sim, por e-mail |

Ao entrar pela primeira vez, o app oferece copiar os quadros que já existiam no navegador
para a sua conta. Os dados locais permanecem intactos.

### 🚀 Funcionalidades

* 🗂️ **Quadros ilimitados** com nome e ícone, criados e editados na hora.
* ✅ **Itens** com marcar/desmarcar, edição no lugar, remoção com **Desfazer** e limpeza dos concluídos.
* 👥 **Compartilhamento por e-mail** com papéis definidos pelo dono do quadro.
* 🔄 **Sincronização em tempo real** — o que uma pessoa marca aparece na tela da outra.
* 📱 **PWA instalável** pelo Chrome, no computador ou no celular.
* 🌙 **Tema claro e escuro** seguindo a preferência do sistema.
* 📴 **Funciona offline** nos dois modos; no modo conta as alterações sobem quando a rede volta.

### 👥 Como funciona o compartilhamento

O dono do quadro convida pelo **e-mail da conta Google** da pessoa e escolhe o que ela pode fazer:

| Papel | Ver itens | Adicionar, marcar e remover | Convidar e configurar |
|---|:---:|:---:|:---:|
| **Dono** | ✅ | ✅ | ✅ |
| **Pode editar** | ✅ | ✅ | — |
| **Somente leitura** | ✅ | — | — |

Não existe etapa de "aceitar convite": o quadro aparece para a pessoa assim que ela entra
com aquela conta. Quem não é dono pode sair do quadro quando quiser; só o dono pode excluí-lo.

As permissões são aplicadas pelo servidor, em `firestore.rules` — esconder botões na tela não
é proteção, então as regras verificam tudo de novo a cada leitura e escrita.

---

## ▶️ Como Rodar Localmente

O app precisa ser servido por **HTTP**. Abrir o `index.html` direto pelo Explorer (`file://`)
não funciona: o navegador bloqueia módulos JavaScript e o Service Worker.

Na pasta do projeto, use um dos comandos abaixo e acesse `http://localhost:5173`:

```bash
python -m http.server 5173
# ou
npx serve -l 5173
```

Assim já dá para usar tudo em modo local. Login e compartilhamento pedem a configuração abaixo.

---

## 🔐 Ativando a Conta Google e o Compartilhamento

Enquanto o `firebase-config.js` estiver em branco, o app roda em modo local e o botão de
entrar nem aparece. Para ligar a sincronização:

1. Crie um projeto em [console.firebase.google.com](https://console.firebase.google.com).
2. Em **Authentication → Sign-in method**, habilite o provedor **Google**.
3. Em **Firestore Database**, crie o banco (modo de produção — as regras deste repositório
   substituem as padrão).
4. Em **Configurações do projeto → Seus aplicativos**, registre um app **Web** e copie os
   valores de `apiKey`, `authDomain`, `projectId` e `appId` para o `firebase-config.js`.
5. Em **Authentication → Settings → Authorized domains**, inclua o domínio onde o app vai
   rodar (`localhost` já vem liberado).
6. Publique as regras de segurança. Pelo navegador, sem instalar nada: abra
   **Firestore Database → Rules**, apague o que estiver lá, cole todo o conteúdo do arquivo
   `firestore.rules` deste projeto e clique em **Publish**.

   Sem esse passo o Firestore usa as regras padrão, que bloqueiam tudo (ou liberam tudo, se
   você escolher o modo de teste) — em nenhum dos casos o app funciona como esperado.

   Se preferir a linha de comando, o `firebase.json` deste repositório já aponta para o
   arquivo certo:

   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use --add          # escolha o projeto criado no passo 1
   firebase deploy --only firestore:rules
   ```

7. Opcional: para publicar o site na internet, `firebase deploy --only hosting` sobe a pasta
   do projeto. Lembre-se de incluir o domínio gerado nos **Authorized domains** do passo 5.

Os valores do `firebase-config.js` são públicos por natureza: eles identificam o projeto e
não autorizam nada sozinhos. Quem protege os dados são as regras do Firestore.

---

## 🛠️ Tecnologias

* **HTML5, CSS3 e JavaScript (ES Modules)** — sem framework e sem etapa de build.
* **Firebase Authentication + Cloud Firestore** — login com Google, sincronização em tempo
  real e cache offline. O SDK é carregado sob demanda pelo CDN, só quando alguém entra na conta.
* **Service Worker & manifest.json** — instalação como aplicativo e funcionamento offline.

---

## 📂 Estrutura do Projeto

```text
quadro-branco/
├── index.html              # Estrutura da página e diálogos
├── style.css               # Estilos, tema claro/escuro e responsividade
├── firebase-config.js      # Chaves do seu projeto Firebase (você preenche)
├── firestore.rules         # Regras de segurança — quem pode ler e escrever o quê
├── manifest.json           # Configuração do PWA (nome, ícones, cores)
├── sw.js                   # Service Worker: app shell offline
├── js/
│   ├── app.js              # Interface e orquestração
│   ├── util.js             # Utilidades (toast, ids, carimbo de tempo)
│   ├── local-store.js      # Dados no localStorage (modo local)
│   ├── cloud-store.js      # Dados no Firestore (modo conta)
│   └── firebase.js         # Carregamento sob demanda do SDK e login
└── icons/                  # Ícones do aplicativo
    ├── favicon.png
    ├── icon-192.png
    ├── icon-512.png
    └── icon-maskable-512.png
```

`local-store.js` e `cloud-store.js` expõem a mesma interface, e `app.js` não sabe em qual
dos dois está falando. É isso que permite ao app funcionar igual com e sem conta.

### Modelo de dados no Firestore

```text
boards/{boardId}
  name, icon, color, type, ownerEmail, memberEmails[], roles{email: papel},
  profiles{email: {name, photo, uid}}, createdAt, updatedAt

boards/{boardId}/items/{itemId}
  text, done, order, createdAt, createdBy, updatedAt, updatedBy
```

A identidade usada nas permissões é o **e-mail verificado** da conta Google, e não o `uid` —
é isso que permite convidar alguém que ainda nem entrou no app.

---

## 📲 Como Instalar o App (Google Chrome)

1. Abra o site do **Quadro Branco** no Google Chrome.
2. Clique nos **três pontinhos** (`⋮`) no canto superior direito do navegador.
3. Selecione **"Instalar Quadro Branco..."** ou **"Adicionar à tela inicial"**.
4. Confirme a instalação. O ícone aparecerá na área de trabalho ou na lista de aplicativos.

Quando o navegador permite, o próprio app mostra um botão **Instalar** no topo.

---

## ⌨️ Dicas de Uso

* **Enter** no campo de texto adiciona o item sem precisar clicar no botão.
* **Toque no texto** de um item para editá-lo no lugar (Enter salva, Esc cancela).
* **Arraste** pelo ícone ⠿ para mudar a ordem dos itens (no teclado: foco no ícone e setas ↑ ↓).
* Itens marcados descem para **Concluídos**, que pode ser recolhido ou limpo de uma vez.
* Ao remover algo, aparece um aviso com a opção **Desfazer** por alguns segundos.
* Cada quadro tem **cor e ícone** próprios, e o app inteiro assume a cor do quadro aberto.
* **Setas ← →** alternam entre os quadros quando as abas estão em foco.
* O botão **Compartilhar** mostra quem tem acesso. Depois de convidar, envie o convite pelo
  WhatsApp ou copie a mensagem: o app não manda e-mail sozinho.
* O botão **⋯** abre nome, cor, ícone e exclusão do quadro (só para o dono).

### Publicando uma nova versão

O `sw.js` guarda o app para funcionar offline. A cada deploy, aumente o número em
`const CACHE = 'quadro-branco-vN'`: assim o navegador descarta o cache antigo e o app mostra
o aviso **"Nova versão disponível"** para quem já estava com ele aberto.
