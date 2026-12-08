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
* 🔐 **Quadro de anotações** para guardar senhas, códigos e lembretes: a senha fica escondida com ••••, com botões para mostrar e copiar.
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

## 🔔 Lembretes da Agenda

Ao abrir, enquanto os avisos estiverem desligados, o app pergunta se a pessoa quer ativá-los
(um toque). Em **⚙️ Configurações** dá para ligar/desligar e definir a antecedência
(na hora, 5, 15 ou 30 minutos, 1 ou 2 horas, ou 1 dia antes). Compromissos sem horário são
avisados às 8h do dia.

### Lembretes progressivos e destaque na tela

Por padrão, compromissos com horário ganham **lembretes cada vez mais próximos nas últimas
24 horas**, além do aviso na antecedência escolhida:

| Faltando | 24 h | 19 h | 14 h | 9 h | 6 h | 3 h | 2 h | 1 h | 30 min | 10 min | na hora |
|---|---|---|---|---|---|---|---|---|---|---|---|

Para não virar uma enxurrada:

- todos os lembretes de um compromisso usam a mesma notificação: o novo **substitui** o anterior
  (e toca de novo), em vez de empilhar;
- passos de 2 h ou mais que cairiam **entre 22h e 7h são pulados**;
- passos anteriores à criação do compromisso não contam (criar algo para daqui a 4 h não avisa
  na hora; o próximo aviso é o de 3 h);
- se o agendador ficar parado, só sai o passo mais recente, nunca vários de uma vez;
- passos a menos de 10 min da antecedência escolhida são descartados;
- cada passo sai **uma vez por aparelho** (registro em `pushLog` no servidor e no
  `localStorage` com o app aberto).

> Quem já tinha colado o `firestore.rules`: cole de novo para o servidor respeitar o botão de
> desligar os progressivos (sem isso eles continuam ligados, e o resto funciona normal).

Compromissos de **dia inteiro** ganham lembretes na véspera às 20h, no dia às 8h e às 13h.

Dá para desligar em **⚙️ → Lembrar mais vezes no último dia**. O cronograma fica em
`js/schedule.js`, usado tanto pelo app quanto pelo servidor.

No topo da tela, **⏰ Nas próximas 24 horas** mostra os compromissos de todas as agendas que
começam em menos de um dia (e os de dia inteiro de hoje e amanhã), com quanto falta. Tocar num
deles abre a agenda naquele dia. Esse destaque aparece mesmo com os avisos desligados.

### 📆 Pela Google Agenda (recomendado em Xiaomi)

Alguns celulares (Xiaomi/Redmi/Poco, entre outros) congelam o navegador e só entregam os avisos
do site quando o app é aberto. Para esses casos, cada pessoa pode conectar a própria **Google
Agenda** em **⚙️ → Conectar Google Agenda**. O servidor cria na conta dela uma agenda separada,
"Quadro Branco", e mantém lá uma cópia dos compromissos de todas as agendas de que ela participa
(até 60 dias à frente), com lembretes **1 dia, 5 h, 1 h, 30 min e 10 min antes** (dia inteiro:
véspera às 8h e às 20h). Quem avisa é o app da Google Agenda.

- O app só tem acesso às agendas que ele mesmo criou (escopo `calendar.app.created`), nunca à
  agenda principal.
- Mudanças feitas no app vão para a Google Agenda em segundos; o cron também confere a cada 10 min.
- Compromisso concluído ou apagado sai da Google Agenda.

**Configuração (uma vez), no [Google Cloud Console](https://console.cloud.google.com/) do mesmo
projeto do Firebase:**

1. **APIs e serviços → Biblioteca →** "Google Calendar API" → **Ativar**.
2. **Google Auth Platform → Acesso a dados → Adicionar ou remover escopos →** marque
   `.../auth/calendar.app.created` → Salvar.
3. **Google Auth Platform → Público-alvo → Publicar app** (status "Em produção"). Em "Teste", o
   acesso expira em 7 dias. Como o app não passa pela verificação do Google, ao conectar aparece
   "O Google não verificou este app": toque em **Avançado → Acessar Quadro Branco**. É normal
   para uso pessoal (até 100 pessoas).
4. **Google Auth Platform → Clientes → Criar cliente →** tipo **Aplicativo da Web**. Em
   **URIs de redirecionamento autorizados**, adicione
   `https://quadro-branco-blond.vercel.app/api/gcal-callback`. Copie o **ID do cliente** e a
   **Chave secreta**.
5. Na Vercel, crie `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` com esses valores e faça
   **Redeploy**.

Depois, cada pessoa abre ⚙️ → **Conectar Google Agenda**. No celular, confira no app da Google
Agenda (☰ → Configurações → a conta) que a agenda "Quadro Branco" está marcada para sincronizar.

Os avisos funcionam em duas camadas:

| | **Com o app aberto** | **Com o app fechado** |
|---|:---:|:---:|
| Modo local | ✅ | — |
| Modo conta | ✅ | ✅ (depois da configuração abaixo) |

Com o app aberto, o próprio navegador agenda o aviso. Para avisar com o app fechado, o
aparelho se inscreve para receber **Web Push** e uma função no servidor (`api/reminders.js`,
na Vercel) envia o aviso na hora certa. No iPhone, o push só funciona com o app instalado na
tela de início (iOS 16.4 ou mais novo).

### Ativando o envio com o app fechado

Tudo é feito pelo navegador, sem mexer no código:

1. **Chaves do push (VAPID).** Gere um par de chaves em um destes jeitos:
   `npx web-push generate-vapid-keys` no terminal, ou um gerador online de "VAPID keys".
2. **Conta de serviço do Firebase.** No console do Firebase, abra **Configurações do projeto →
   Contas de serviço → Gerar nova chave privada**. Baixa um arquivo `.json`; guarde-o com
   cuidado e não o coloque no repositório.
3. **Variáveis na Vercel.** Em **Project → Settings → Environment Variables**, crie:

   | Nome | Valor |
   |---|---|
   | `VAPID_PUBLIC_KEY` | a chave pública do passo 1 |
   | `VAPID_PRIVATE_KEY` | a chave privada do passo 1 |
   | `VAPID_SUBJECT` | `mailto:` seguido do seu e-mail |
   | `FIREBASE_SERVICE_ACCOUNT` | o conteúdo inteiro do `.json` do passo 2 |
   | `CRON_SECRET` | uma senha longa qualquer, inventada por você |

   Depois, faça um **Redeploy** para as variáveis valerem.
4. **Regras do Firestore.** Cole de novo o `firestore.rules` em **Firestore Database → Rules →
   Publish**: ele agora inclui a coleção `pushSubs`, onde ficam as inscrições dos aparelhos.
5. **Agendador.** A função precisa ser chamada a cada poucos minutos. O plano gratuito da Vercel
   só permite um cron por dia, então use um agendador gratuito como o
   [cron-job.org](https://cron-job.org): crie uma tarefa **a cada 5 minutos** (ou a cada minuto,
   para avisos mais pontuais) chamando

   ```text
   https://SEU-SITE.vercel.app/api/reminders?key=SEU_CRON_SECRET
   ```

   A resposta mostra quantos avisos foram enviados, por exemplo
   `{"ok":true,"subscriptions":3,"sent":1,...}`.
6. Opcional: em **Firestore → TTL**, crie uma política no campo `expireAt` da coleção
   `pushLog` para o Firestore apagar sozinho os registros de avisos enviados (a função já
   limpa os antigos a cada execução, então isso é só um reforço).

Enquanto esses passos não forem feitos, os avisos continuam funcionando, mas só com o app aberto.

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
├── sw.js                   # Service Worker: app shell offline e push
├── api/                    # Funções da Vercel: envio dos lembretes por push
├── package.json            # Dependências só das funções em api/ (o app não tem build)
├── js/
│   ├── app.js              # Interface e orquestração
│   ├── util.js             # Utilidades (toast, ids, carimbo de tempo)
│   ├── local-store.js      # Dados no localStorage (modo local)
│   ├── cloud-store.js      # Dados no Firestore (modo conta)
│   ├── reminders.js        # Lembretes da agenda (avisos e inscrição de push)
│   ├── schedule.js         # Cronograma dos lembretes (app e servidor usam o mesmo)
│   ├── upcoming.js         # Destaque "Nas próximas 24 horas"
│   ├── gcal.js             # ⚙️ Google Agenda (conectar/desconectar)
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
