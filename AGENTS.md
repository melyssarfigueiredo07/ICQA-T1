# AGENTS.md

Repositório do time ICQA. Cada pasta é um app independente, com o próprio build. Não existe build único na raiz.

## Mapa do projeto

| Pasta | O que é | Comandos | Publicação |
|---|---|---|---|
| `app/` | ICQA Tracker: painel de operações (Reps, Escalas, Planos de Ação, Dimensionamento, Almoço, Pontos Alinhados, Controle de Lost em MU, Desenvolvimento de Tarefas). React + Vite. | `npm install`, `npm run dev`, `npm run build`, `npm run lint` | `dist/` com `index.html` e `assets/` na raiz do zip |
| `app-competicao/` | Competição mensal. React + Vite. Não tem README. | `npm install`, `npm run dev`, `npm run build` | confirmar antes de publicar |
| `app-corrida/` | Corrida de Produtividade, versão GRID. Vite, sem React. | `npm install`, `npm run dev`, `npm run build` | `dist/` com `index.html` e `assets/` na raiz do zip |
| `painel-reps/` | Painel de Reps em JavaScript puro, sem build. | abrir os arquivos ou testar no navegador | zip com `index.html`, `app.js`, `escalas.js`, `styles.css`, `turnos.css` e `turnos-config.js` na raiz |
| `avisos-chat/` | `AvisoChat.gs`: script do Google Apps Script que avisa o Chat quando entra uma resposta do forms. | colar em script.google.com | não entra em pacote do GRID |

Verificado: `app/` instala, compila e passa no lint; `app-competicao/` e `app-corrida/` instalam e compilam.

## Publicar no GRID

- O GRID espera `index.html` na raiz do zip, com os assets ao lado. Exemplo: `cd dist && zip -r ../pacote.zip index.html assets`.
- O README de `app-corrida/` diz que o GRID recusou upload com `localStorage`, `sessionStorage` ou `document.cookie` (erro `invalid_file`). O `painel-reps/` usa `localStorage` e já foi aceito no GRID. Antes de usar esses recursos num app novo, teste o upload.
- Dados compartilhados: `window.GRID.state` tem `get`, `set` e `patch`. `set` envia o documento inteiro com a versão lida; se outra pessoa gravou antes, o GRID responde 409. Para alteração pontual, use `patch`, que não depende da versão. Trate o erro; não o ignore.
- Não coloque chave de API no código nem em arquivos do documento: o scanner do GRID recusa.

## Painel de Reps (`painel-reps/`)

- JavaScript puro no estilo ES5 (`var`, `function`). Não use arrow functions nem build.
- `turnos-config.js` no repositório tem as listas vazias (administradores e lista inicial do T1). As listas reais só entram no zip enviado ao GRID.
- Não commite e-mails, logins de rede (LDAP), listas de pessoas nem webhook do Chat.
- O webhook do Chat é colado no painel e fica só no navegador (`localStorage`).
- A separação por turno é de tela: os dados de todos os turnos ficam no mesmo documento do GRID.
- A leitura das planilhas de forms (T1, T2 e T3) é feita por qualquer Painel aberto e logado, independente do turno na tela. Cada planilha precisa estar vinculada ao documento no GRID; sem vínculo, o GRID responde 403.
- A entrada de administrador pede senha. O hash da senha fica em `app.js`; a senha não fica no repositório.
- `painel-reps-dados.json` é só um modelo vazio.

## Testes

- `app/`: `npm run lint`.
- `painel-reps/`: não há bateria de testes no repositório. Os testes de tela feitos até aqui (Playwright) simulam o GRID, com estado compartilhado e controle de versão. Se forem trazidos para o repositório, os caminhos precisam ser relativos.

## Git

- Mensagens de commit em português, começando pelo nome do app, por exemplo `Painel de Reps: ...`.
- O trabalho mais recente do painel está no branch `claude/restart-conversation-api-error-eb0ruz`.

## Pontos de atenção

- O painel grava as equipes com o documento inteiro. Duas gravações ao mesmo tempo podem ser recusadas (409), e o aviso aparece no topo. O cadastro de turnos já usa `patch`.
- A entrada no painel usa o LDAP digitado e não verifica identidade; a própria tela avisa isso. É separação de tela, não de segurança.
