#!/usr/bin/env python3
"""Atualiza a base de SKUs do Controle de RQ no Grid (estoque no BRRJ02 e valor em seguro).

A consulta roda no BigQuery com a sua conta (comando bq já autenticado). O resultado é publicado
como o dataset "base_skus_brrj02" do documento do controle. O app lê esse dataset sozinho: quando
alguém digita um SKU no lançamento, aparecem a descrição, a marca, o estoque e o valor em seguro.

Como usar, com a VPN da MELI conectada e o bq autenticado, na pasta deste script:

    python3 atualizar_base_skus.py                      # consulta e publica no Grid
    python3 atualizar_base_skus.py --simular            # mostra o que a consulta processa, sem publicar
    python3 atualizar_base_skus.py --local base.json    # salva o resultado num arquivo, sem publicar

Para atualizar sozinho todo dia, agende este comando (cron ou Agendador de Tarefas) na máquina
que tem VPN e acesso ao BigQuery. Quem publica precisa ser dono ou editor do documento no Grid.
"""
import argparse
import datetime
import json
import os
import subprocess
import sys

GRID_HOST = os.environ.get("GRID_HOST", "https://grid.melioffice.com").rstrip("/")
DOC_ID = "01M7J64B17CD8HS33DAQG024XC"        # documento do Controle de RQ no Grid
DATASET = "base_skus_brrj02"                  # nome do dataset que o app lê com Grid.dataset()
LIMITE_RECOMENDADO = 100000                   # linhas: acima disso o controle fica mais lento

# consulta da base: estoque no BRRJ02 (SKUs com quantidade > 0) e custo de seguro unitário
SQL = """WITH s AS (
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
"""


def rodar_bq(simular=False, localizacao=None):
    """Roda a consulta com o bq. Devolve a saída (JSON) ou, no modo simular, o texto do bq."""
    cmd = ["bq", "--quiet", "--format=json", "query", "--use_legacy_sql=false", "--max_rows=1000000"]
    if simular:
        cmd.append("--dry_run")
    if localizacao:
        cmd.append("--location=" + localizacao)
    cmd.append(SQL)
    p = subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        sys.exit("O BigQuery recusou a consulta. Nada foi publicado:\n"
                 + (p.stderr.strip() or p.stdout.strip()))
    return p.stdout


def texto(v):
    if v is None or str(v).strip().lower() in ("", "null"):
        return ""
    return str(v).strip()


def numero(v):
    if v is None or str(v).strip().lower() in ("", "null"):
        return None
    return float(v)


def inteiro(v):
    n = numero(v)
    return 0 if n is None else int(n)


def converter(saida_bq, agora):
    """Transforma o JSON do bq nas linhas do dataset: uma por SKU, com os nomes da consulta."""
    try:
        linhas = json.loads(saida_bq)
    except ValueError:
        sys.exit("Resposta inesperada do BigQuery (não é JSON). Nada foi publicado.")
    if not isinstance(linhas, list):
        sys.exit("Resposta inesperada do BigQuery (não é uma lista). Nada foi publicado.")
    vistos, saida = set(), []
    for l in linhas:
        sku = texto(l.get("SKU")).upper()
        if not sku:
            continue
        if sku in vistos:
            sys.exit("SKU repetido na consulta: " + sku + ". Nada foi publicado.")
        vistos.add(sku)
        saida.append({
            "SKU": sku,
            "DESCRICAO": texto(l.get("DESCRICAO")),
            "MARCA": texto(l.get("MARCA")),
            "DOMINIO": texto(l.get("DOMINIO")),
            "SELLER": texto(l.get("SELLER")),
            "QTD": inteiro(l.get("QTD")),
            "CUSTO_UNIT_BRL": numero(l.get("CUSTO_UNIT_BRL")),
            "VALOR_TOTAL_BRL": numero(l.get("VALOR_TOTAL_BRL")),
            "ATUALIZADO_EM": agora,
        })
    return saida


def http(metodo, url, corpo=None, cabecalhos=()):
    """Uma chamada HTTP com curl (como o subir_no_grid.py). Devolve (codigo_http, texto da resposta)."""
    cmd = ["curl", "-sS", "--max-time", "600", "-X", metodo, url]
    for h in cabecalhos:
        cmd += ["-H", h]
    if corpo is not None:
        cmd += ["--data-binary", "@-"]
    cmd += ["-w", "\n%{http_code}"]
    p = subprocess.run(cmd, input=corpo, capture_output=True)
    if p.returncode != 0:
        return None, p.stderr.decode("utf-8", errors="replace").strip() or "falha de conexão"
    corpo_resp, _, codigo = p.stdout.decode("utf-8", errors="replace").rpartition("\n")
    return int(codigo or 0), corpo_resp


def publicar(linhas):
    """Define o dataset, sobe a versão nova e publica. Só publica depois que o upload deu certo."""
    base = GRID_HOST + "/api/v1/documents/" + DOC_ID + "/datasets/" + DATASET
    json_hdr = ["Content-Type: application/json"]

    definicao = {"source_type": "external_push", "refresh_mode": "external", "format": "json_rows",
                 "source": "atualizar_base_skus.py",
                 "description": "Base de SKUs do BRRJ02: estoque e valor em seguro"}
    codigo, resp = http("POST", base, json.dumps(definicao).encode("utf-8"), json_hdr)
    if codigo not in (200, 201, 409):
        sys.exit("O Grid não aceitou a definição do dataset (HTTP " + str(codigo) + "): "
                 + str(resp)[:300] + ". Confira a VPN e se você é dono ou editor do documento.")

    codigo, resp = http("POST", base + "/upload-url")
    if codigo != 200:
        sys.exit("O Grid não deu lugar para o upload (HTTP " + str(codigo) + "): " + str(resp)[:300])
    try:
        info = json.loads(resp)
        upload_url, revisao = info["upload_url"], info["revision"]
    except (ValueError, KeyError):
        sys.exit("Resposta do Grid sem upload_url/revision: " + str(resp)[:300])

    corpo = json.dumps(linhas, ensure_ascii=False).encode("utf-8")
    codigo, resp = http("PUT", upload_url, corpo, json_hdr)
    if codigo not in (200, 201, 204):
        sys.exit("O upload da base falhou (HTTP " + str(codigo) + "). Nada foi publicado. " + str(resp)[:300])

    publicar_url = info.get("publish_url")
    url_publicar = GRID_HOST + publicar_url if publicar_url and publicar_url.startswith("/") else (publicar_url or base + "/publish")
    codigo, resp = http("POST", url_publicar, json.dumps({"revision": revisao}).encode("utf-8"), json_hdr)
    if codigo != 200:
        sys.exit("A publicação da revisão " + str(revisao) + " falhou (HTTP " + str(codigo) + "): " + str(resp)[:300])
    print("Base publicada no Grid: " + str(len(linhas)) + " SKUs (revisão " + str(revisao) + ").")


def main():
    ap = argparse.ArgumentParser(description="Atualiza a base de SKUs do Controle de RQ no Grid.")
    ap.add_argument("--simular", action="store_true", help="mostra quanto a consulta processa, sem publicar")
    ap.add_argument("--local", metavar="ARQUIVO", help="salva o resultado num arquivo JSON, sem publicar")
    ap.add_argument("--localizacao", help="localização do BigQuery, se a consulta pedir (ex.: US)")
    args = ap.parse_args()

    if args.simular:
        print(rodar_bq(simular=True, localizacao=args.localizacao))
        return

    agora = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    print("Consultando o BigQuery…")
    linhas = converter(rodar_bq(localizacao=args.localizacao), agora)
    if not linhas:
        sys.exit("A consulta não trouxe SKUs com estoque no BRRJ02. Nada foi publicado.")
    if len(linhas) > LIMITE_RECOMENDADO:
        print("Aviso: " + str(len(linhas)) + " SKUs, acima de 100 mil; o controle pode ficar mais lento.")

    if args.local:
        with open(args.local, "w", encoding="utf-8") as f:
            json.dump(linhas, f, ensure_ascii=False)
        print("Salvo em " + args.local + " (" + str(len(linhas)) + " SKUs). Nada foi publicado.")
        return
    publicar(linhas)


if __name__ == "__main__":
    main()
