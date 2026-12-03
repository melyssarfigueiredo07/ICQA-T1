# HANDOFF.md: estado do trabalho para o Codex

Leia depois do `AGENTS.md`. Aqui está onde o trabalho parou e o que fazer agora.

Repositório: `melyssarfigueiredo07/ICQA-T1`. Branch: `claude/stoic-hopper-yce6k5`. Último commit: `ea9541b`.

## Objetivo da etapa atual

No lançamento de baixas, mostrar automaticamente o detalhe da SKU (descrição, marca, seller e estoque no BRRJ02) e o valor em seguro. Os dados vêm de uma consulta no BigQuery, publicada como dataset do Grid.

## O que já está pronto

- **App** (`controle-rq/app.js`, `index.html`, `styles.css`): lê o dataset `base_skus_brrj02` com `Grid.dataset(...).load()`. Ao digitar o SKU, mostra o detalhe. Ao digitar a quantidade, mostra o seguro unitário e o total. O resumo do lote soma o seguro das linhas completas. A baixa salva guarda uma cópia dos dados da base e mostra o seguro na lista de baixas.
- **Job** (`atualizar_base_skus.py`): roda a consulta com o `bq`, converte o resultado e publica o dataset no Grid. Modos: `--simular`, `--local ARQUIVO`, `--localizacao` (se a consulta precisar, ex.: `US`) e publicação.
- **Testes** (`testes/`, comando `npm run testes`): 10 suítes do app, o mock do Grid e o executor.

Verificado no ambiente de origem, antes da cópia para o repositório:
- Detalhe da SKU: 19/19.
- Permissões 44/44, reingresso 36/36, limpar relatórios 11/11, notificações 12/12, sem reingresso 11/11, envio ao Google 32/32.
- Job testado com `bq` falso e servidor de teste: publicação, falha de upload e falha do `bq`.

## O que não está verificado

- `test-v7.js`, `test-v8.js` e `sync-v2.js` não rodaram depois da mudança do SKU.
- As suítes em `testes/` não rodaram a partir do repositório. Só a sintaxe foi conferida.
- A consulta real no BigQuery: nomes de colunas, tipos e custo de processamento.
- A publicação real no Grid: respostas dos endpoints de dataset (códigos e campos do `upload-url`).
- A leitura do dataset real pelo app: o formato que `load()` devolve.
- Zip novo com o detalhe da SKU: não foi gerado.

## Próximos passos, nesta ordem

1. Instalar e rodar as suítes: `npm install`, `npx playwright install chromium`, `npm run testes`. Corrija falhas reais. Não enfraqueça testes para passar.
2. Rodar a consulta em modo simulação: `python3 atualizar_base_skus.py --simular` (precisa de VPN e `bq` autenticado). Se o BigQuery reclamar de coluna ou tipo, ajuste a consulta pelo schema real:
   - `bq show --schema meli-bi-data:WHOWNER.BT_FBM_STOCK_3_ADDRESS`
   - `bq show --schema meli-bi-data:WHOWNER.DM_FBM_STOCK_DIMENSIONS`
   Mantenha os nomes de saída que o app usa (ver "Contrato do dataset").
3. Conferir sem publicar: `python3 atualizar_base_skus.py --local base.json`. Confira o número de SKUs, os tipos, os nulos e os SKUs sem custo. Confirme que `INSURANCE_COST` é custo unitário em BRL (premissa atual).
4. Publicar: `python3 atualizar_base_skus.py`. Precisa ser dono ou editor do documento, com VPN.
5. Testar no Grid: no lançamento deve aparecer "Base de SKUs: N SKUs · atualizada …". Digite um SKU e uma quantidade, salve e confira o seguro na lista de baixas.
6. Gerar o zip sem enviar: `python3 -c "import subir_no_grid as s; print(s.montar_zip(), 'arquivos')"`. Depois atualize o documento pelo snippet `atualizar-controle-rq.js`, colado no console da página. Não rode `subir_no_grid.py` para atualizar: ele cria um documento novo.

## Consulta (a mesma de `atualizar_base_skus.py`)

```sql
WITH s AS (
  SELECT INVENTORY_ID, SUM(FBM_QUANTITY) AS QTD
  FROM `meli-bi-data.WHOWNER.BT_FBM_STOCK_3_ADDRESS`
  WHERE SIT_SITE_ID = 'MLB' AND WAREHOUSE_ID = 'BRRJ02' AND FBM_QUANTITY > 0
  GROUP BY 1
),
d AS (
  SELECT INVENTORY_ID,
         ANY_VALUE(ITEM_TITLE) AS DESCRICAO,
         ANY_VALUE(MARCA) AS MARCA,
         ANY_VALUE(ITE_ITEM_DOM_DOMAIN_ID) AS DOMINIO,
         ANY_VALUE(CUS_NICKNAME) AS SELLER,
         ANY_VALUE(INSURANCE_COST) AS CUSTO_UNIT_BRL
  FROM `meli-bi-data.WHOWNER.DM_FBM_STOCK_DIMENSIONS`
  WHERE SIT_SITE_ID = 'MLB'
  GROUP BY 1
)
SELECT s.INVENTORY_ID AS SKU, d.DESCRICAO, d.MARCA, d.DOMINIO, d.SELLER,
       s.QTD, d.CUSTO_UNIT_BRL, s.QTD * d.CUSTO_UNIT_BRL AS VALOR_TOTAL_BRL
FROM s LEFT JOIN d USING (INVENTORY_ID)
ORDER BY VALOR_TOTAL_BRL DESC
```

## Contrato do dataset (o que o app espera)

Formato `json_rows`: uma linha por SKU, com estes campos:
- `SKU`: texto, em maiúsculas, sem espaços.
- `DESCRICAO`, `MARCA`, `DOMINIO`, `SELLER`: texto (vazio quando não há).
- `QTD`: inteiro, estoque no BRRJ02.
- `CUSTO_UNIT_BRL`: número ou `null`.
- `VALOR_TOTAL_BRL`: número ou `null`.
- `ATUALIZADO_EM`: data e hora em ISO (UTC), igual em todas as linhas.

## Decisões tomadas (podem mudar)

- Valor em seguro da quantidade lançada = `CUSTO_UNIT_BRL` × quantidade.
- Valor do estoque = `VALOR_TOTAL_BRL` da consulta, mostrado sob o SKU.
- SKU sem custo: mostra o detalhe, sem valor em seguro.
- SKU fora da base: avisa que não tem estoque no BRRJ02 na última atualização.
- A baixa guarda uma cópia dos dados da base no momento do salvamento.
- O app relê a base a cada 30 minutos.

## Fora desta etapa

- Google Planilhas desligado: `GOOGLE_SHEET_ID` está vazio em `controle-rq/app.js`.
- Motivo CX sem texto no modelo de planilha.
