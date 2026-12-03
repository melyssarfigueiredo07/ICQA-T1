# AGENTS.md

Instruções para agentes (Codex e similares) que trabalham neste repositório. Este arquivo vale para o projeto inteiro. As regras gerais do usuário ficam no AGENTS.md global (`~/.codex/AGENTS.md`).

Estado atual, consulta e próximos passos: leia `HANDOFF.md` logo depois deste arquivo.

## O que é o projeto

Controle de RQ do ICQA RJ02: app web estático que roda dentro do Grid (plataforma de documentos da MELI, em iframe). Controla as baixas de RQ (solicitações de baixa de estoque): lançamento em grade, salvamento de lote, planilha de solicitação de baixa (modelo "Baja de RQ"), fila e notificações de reingresso, relatório, cadastro de responsáveis, envio para o Google Planilhas e detalhe da SKU com valor em seguro (base do BRRJ02).

Não há build, framework nem dependências de runtime. Tudo roda no navegador.

## Estrutura

- `controle-rq/`: o app. `index.html`, `app.js` (lógica), `styles.css`.
- `subir_no_grid.py`: cria um documento novo no Grid a partir de `controle-rq/` e gera `controle-rq-grid.zip`. Exige a VPN da MELI.
- `atualizar-controle-rq.js`: snippet para colar no console da página do documento no Grid. Atualiza o documento existente com o zip, sem perder dados. Documento atual: `01M7J64B17CD8HS33DAQG024XC`.
- `atualizar_base_skus.py`: job que roda a consulta da base de SKUs no BigQuery (com o comando `bq` do usuário) e publica o dataset `base_skus_brrj02` no Grid.
- `testes/`: suítes Playwright do app e o mock do Grid (ver "Testes").
- `controle-rq-dados.json` e `painel-reps-dados.json`: estruturas vazias que o app atual não usa. Não remover sem confirmar com quem mantém.

## Prévia local

Abra `controle-rq/index.html` no navegador. Fora do Grid nada é salvo: a prévia guarda os dados só em memória. Para testar como um usuário específico, use `index.html?usuario=login`. Esse parâmetro só vale fora do Grid.

## Testes

Pré-requisitos: Node.js LTS, `npm install` e `npx playwright install chromium` (ou `CHROME_PATH` apontando para um Chromium já instalado). A suíte `test-v8` também precisa de Python 3 e do LibreOffice (comando `soffice`).

- Todas: `npm run testes` (ou `node testes/rodar-todos.js`).
- Algumas: `node testes/rodar-todos.js test-skus.js test-permissoes.js`.

Cada suíte sobe o mock do Grid (porta 8787) do zero. Cada suíte termina com uma linha "N/N checks passaram". Quando mudar o app, rode pelo menos `test-permissoes.js`, `test-reingresso.js` e `test-skus.js`, além das suítes da área alterada.

## Regras de negócio

- **Identificação:** quem usa o controle é identificado pelo Grid (`GET /api/v1/me`, campo `ldap`). Não há tela de login nem botão Sair.
- **Administradores:** constante `ADMINS` em `app.js` (mrfigueiredo e matccosta). Cadastram responsáveis, limpam reingressos, relatórios e notificações, e importam ou apagam tudo.
- **Responsável por baixa e/ou reingresso:** cadastro com o login do Grid. Lança baixa com a função Baixa e confirma reingresso com a função Reingresso.
- **Visualizador:** quem não está no cadastro, quem está no cadastro sem função e quem o Grid não identifica. Vê o controle e não altera nada.
- **Motivos:** `saldo` (Saldo Sistêmico Incorreto; pode marcar "Não irá fazer reingresso"), `sku` (Meli SKU Invertida) e `cx` (sem texto no modelo, então o campo reason fica em branco).
- **Planilha da Baja de RQ:** colunas `sku, quantity, warehouse_id, address_id, reason`. `BRRJ02` e `RQ-0-005-000-00-00` são fixos. Cada salvamento gera uma planilha nova, com lembrete para compartilhar com o TL responsável e com o suporte.
- **Reingresso:** a baixa entra na fila quando a planilha do lote é emitida. A notificação sai por item novo, e só se a origem de reingresso estiver preenchida. Baixa marcada "não irá fazer reingresso" fica fora da fila e não gera notificação.
- **Google Planilhas:** envio por `Grid.sheets` para a planilha ligada em `GOOGLE_SHEET_ID`. Com o ID vazio, o envio fica desligado. Quem pode ver o documento consegue gravar na planilha ligada: é o modelo do Grid.
- **Base de SKUs:** lida com `Grid.dataset('base_skus_brrj02').load()`. Sem a base, o lançamento segue sem o detalhe. A baixa salva uma cópia dos dados da base no momento do salvamento (descrição, marca, seller e valor em seguro unitário).
- **Estado compartilhado:** `window.GRID.state` (get e set com `if_updated_at`; conflito 409 é tratado). Coleções: `responsaveis`, `baixas`, `rascunhos`, `planilhas`, `notificacoes`, `preferencias`.

## Regras do Grid (não quebrar)

- Em `Grid.configure` não definir `baseUrl`. O `docId` é um literal, nunca derivado do caminho da página.
- O iframe do Grid bloqueia `alert`, `confirm` e `prompt`. Use os modais do app (`avisar`, `confirmar`, `escolher`).
- Download de arquivo pelo iframe não funcionou. Por isso a planilha vai para o Google Planilhas.
- Zip para o Grid: `index.html` na raiz, até 500 arquivos, até 25 MB por arquivo, sem executáveis (`.exe`, `.sh`, `.py`, `.bat`).
- Datasets: até 500 MB por dataset. O recomendado é até 100 mil linhas.

## Convenções de código

- JavaScript puro, sem build. Siga o estilo de `app.js`: funções curtas, `$` como seletor, textos da interface em português do Brasil.
- Mudança pequena e focada. Não reformate código que você não tocou.
- Dados de teste são fictícios. Não coloque dados pessoais, segredos ou tokens no código, nos testes ou nas mensagens de commit.

## Git

- Branch de trabalho: `claude/stoic-hopper-yce6k5`. Não commite na `main` sem combinar.
- Mensagens de commit em português. Não cite modelos de IA em commits, PRs nem arquivos do repositório.
- Não abra Pull Request sem pedido explícito. Não reescreva histórico de branch já publicada.

## Antes de entregar

1. Rode as suítes relevantes.
2. Confira o zip. `python3 subir_no_grid.py` monta o zip a partir de `controle-rq/` e recusa o zip se faltar `index.html` na raiz ou se houver executáveis.
3. Atualize o documento no Grid: pelo snippet `atualizar-controle-rq.js` (documento existente) ou pelo `subir_no_grid.py` (documento novo).

## Pendências conhecidas

- Google Planilhas desligado: falta preencher `GOOGLE_SHEET_ID` em `controle-rq/app.js` e o dono ligar a planilha ao documento (`PUT /api/v1/sheets/{ID}/link?doc_id=...`, com VPN).
- Job da base de SKUs: quem roda é o dono, com VPN e `bq` autenticado. O agendamento fica na máquina dele.
- Depois da mudança do detalhe da SKU, ainda não rodaram as suítes `test-v7.js`, `test-v8.js` e `sync-v2.js`. Rode `npm run testes` para confirmar.
