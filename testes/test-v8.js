// Testa a planilha de solicitação de baixa (modelo Baja de RQ): colunas, travas, lista suspensa do motivo,
// aviso de CX, lembrete obrigatório e marcação como compartilhada. Estado simulado do Grid.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const APP = process.env.APP || require('url').pathToFileURL(require('path').resolve(__dirname, '..', 'controle-rq', 'index.html')).href;
const PASTA = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'controle-rq-testes-'));
const EMAIL = 'soporteME@mercadolibre.com';
const SHIM = `(() => {
  const SRV = 'http://127.0.0.1:8787/doc/state';
  let tok = null;
  // identidade de teste: /api/v1/me devolve o administrador matccosta (o app identifica sem pedir login)
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, opts) => String(url).indexOf('/api/v1/me') >= 0
    ? Promise.resolve(new Response(JSON.stringify({ caller_id: 'matccosta', ldap: 'matccosta', is_public: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    : realFetch(url, opts);
  window.GRID = { state: {
    get(){ return fetch(SRV, {cache:'no-store'}).then(r => r.json()).then(d => { tok = d.updated_at; return d; }); },
    set(data, token){
      const body = {state: data}; const t = token !== undefined ? token : tok;
      if (t) body.if_updated_at = t;
      return fetch(SRV, {method:'PUT', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)})
        .then(async r => { const d = await r.json(); if (r.status === 409) throw {error:'state_conflict', current_updated_at: d.current_updated_at}; tok = d.updated_at; return d; });
    }
  }};
})();`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const resultados = [];
const check = (nome, cond, extra = '') => { resultados.push(!!cond); console.log((cond ? 'PASS ' : 'FAIL ') + nome + (cond ? '' : '  ' + extra)); };

// lê o .xlsx com openpyxl (script em linha, sem nada da pasta de downloads no caminho de importação)
const LER_XLSX = `
import json, sys, zipfile, openpyxl
import xml.etree.ElementTree as ET
out = {}
for caminho in sys.argv[1:]:
    wb = openpyxl.load_workbook(caminho)
    ws = wb.worksheets[0]
    dvs = [[d.type, d.formula1, str(d.sqref)] for d in ws.data_validations.dataValidation]
    trancado = {ref: ws[ref].protection.locked for ref in ['A1', 'E1', 'A2', 'B2', 'C2', 'D2', 'E2']}
    linhas = [[c.value for c in row] for row in ws.iter_rows(min_row=1, max_row=ws.max_row, max_col=ws.max_column)]
    zf = zipfile.ZipFile(caminho)
    erros_xml = []
    for nome in zf.namelist():
        if nome.endswith('.xml') or nome.endswith('.rels'):
            try:
                ET.fromstring(zf.read(nome))
            except Exception as e:
                erros_xml.append(nome + ': ' + str(e))
    out[caminho.split('/')[-1]] = {'partes': zf.namelist(), 'erros_xml': erros_xml, 'abas': wb.sheetnames, 'colunas': ws.max_column, 'protegida': bool(ws.protection.sheet),
                                   'trancado': trancado, 'validacao': dvs, 'linhas': linhas}
print(json.dumps(out, ensure_ascii=False))
`;

(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], timeout: 60000 });
  const errs = [];
  const ctx = await b.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(SHIM);
  const page = await ctx.newPage();
  const baixados = [];
  page.on('download', d => baixados.push(d));
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());

  const pronto = () => page.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 15000 });
  const waitSaved = () => page.waitForFunction(() => {
    const s = document.querySelector('#sync');
    return !s.classList.contains('busy') && /^(Salvo|Sincronizado|Atualizado|Prévia)/.test(s.textContent);
  }, null, { timeout: 25000 });
  const linha = async (sku, qtd, motivo, origem) => {
    await page.click('#massa-add');
    const tr = page.locator('#massa-rows tr').last();
    await tr.locator('[data-m=sku]').fill(sku);
    await tr.locator('[data-m=quantidade]').fill(String(qtd));
    if (origem !== undefined) await tr.locator('[data-m=origemReingresso]').fill(origem);
    await tr.locator('[data-m=motivo]').selectOption(motivo);
  };
  // clica em Salvar lote, escolhe o responsável e confirma a primeira janela; devolve sem fechar as seguintes
  const iniciarSalvar = async nome => {
    await page.click('#massa-salvar');
    await page.waitForSelector('#modal-sel:not([hidden])', { timeout: 15000 });
    await page.selectOption('#modal-sel', nome);
    await page.click('#modal-ok');
  };
  const modalComTexto = (trecho, timeout = 15000) => page.waitForFunction(t => {
    const m = document.querySelector('#modal');
    return !m.hidden && document.querySelector('#modal-msg').textContent.includes(t);
  }, trecho, { timeout });
  const modalMsg = () => page.textContent('#modal-msg');
  const fecharModais = async () => {
    for (let i = 0; i < 4; i++) {
      await sleep(400);
      if (await page.isVisible('#modal')) await page.click('#modal-ok'); else break;
    }
  };
  const planilhas = () => page.$$eval('#planilhas-list tr[data-id]', trs => trs.map(t => ({
    arquivo: t.querySelector('.arq').textContent,
    compartilhada: t.classList.contains('ok'),
    status: t.querySelector('.status').textContent.replace(/\s+/g, ' ').trim()
  })));
  const lembreteTxt = () => page.textContent('#lembrete-txt');
  const lembreteVisivel = () => page.isVisible('#lembrete');
  const semRolagemLateral = () => page.evaluate(() => [...document.querySelectorAll('.table-wrap')].filter(el => el.offsetParent !== null).every(el => el.scrollWidth <= el.clientWidth + 1));

  await page.goto(APP);
  await pronto();

  // 1) o que saiu continua fora e o que voltou está na aba Baixas
  check('botão de exportar por responsável e CSV continuam fora', (await page.$('#btn-export')) === null && (await page.$('#btn-csv')) === null);
  check('botão de salvar diz que gera a planilha', (await page.textContent('#massa-salvar')).trim() === 'Salvar lote e gerar planilha', await page.textContent('#massa-salvar'));
  check('lista de planilhas e lembrete de compartilhamento voltaram', (await page.$('#planilhas-card')) !== null && (await page.$('#lembrete')) !== null);

  // 2) cadastro: Ana (T2) e Bruno (T1)
  await page.click('[data-tab="resp"]');
  for (const [nome, t, cargo] of [['Ana Silva', 'T2', 'Operador'], ['Bruno Costa', 'T1', 'Conferente']]) {
    await page.fill('#r-nome', nome);
    await page.selectOption('#r-turno', t);
    await page.fill('#r-cargo', cargo);
    await page.fill('#r-login', nome.toLowerCase().replace(/\s+/g, '.'));
    await page.click('#formResp button[type=submit]');
    await waitSaved();
  }
  await page.click('[data-tab="baixas"]');

  // 3) primeiro lote (Ana): sku sem CX; a planilha sai e o lembrete obrigatório aparece
  await linha('mlb901', 2, 'sku', 'ORIG-A');
  await linha('mlb902', 5, 'saldo', 'ORIG-B');
  await waitSaved();
  await iniciarSalvar('Ana Silva');
  await modalComTexto('LEMBRETE OBRIGATÓRIO');
  const lembrete1 = await modalMsg();
  check('lembrete cita o TL responsável pela baixa e o suporte', lembrete1.includes('TL responsável pela baixa (responsável: Ana Silva)') && lembrete1.includes(EMAIL), lembrete1);
  await page.click('#modal-ok');
  await waitSaved();
  check('um arquivo baixado, com nome do lote e data e hora', baixados.length === 1 && /^controle-rq-lote-ana-silva-\d{4}-\d{2}-\d{2}-\d{6}-\d{3}\.xlsx$/.test(baixados[0].suggestedFilename()), baixados.map(d => d.suggestedFilename()).join(', '));
  let pl = await planilhas();
  check('planilha pendente na lista, com o aviso obrigatório', pl.length === 1 && !pl[0].compartilhada && pl[0].status.includes('OBRIGATÓRIO') && pl[0].status.includes(EMAIL), JSON.stringify(pl));
  check('lembrete no topo: 1 planilha pendente', await lembreteVisivel() && /1 planilha\(s\) ainda não compartilhada/.test(await lembreteTxt()), await lembreteTxt());
  const arq1 = path.join(PASTA, 'planilha-ana.xlsx');
  await baixados[0].saveAs(arq1);
  const f1 = JSON.parse(execFileSync('python3', ['-I', '-c', LER_XLSX, arq1], { encoding: 'utf8' }))['planilha-ana.xlsx'];
  check('planilha tem uma aba só, chamada Template', JSON.stringify(f1.abas) === JSON.stringify(['Template']), JSON.stringify(f1.abas));
  check('só as cinco colunas do modelo (sem as colunas extras do Grid)', f1.colunas === 5 && JSON.stringify(f1.linhas[0]) === JSON.stringify(['sku', 'quantity', 'warehouse_id', 'address_id', 'reason']), JSON.stringify(f1.linhas[0]));
  check('linhas do lote com BRRJ02, RQ fixo e o texto de cada motivo', JSON.stringify(f1.linhas.slice(1)) === JSON.stringify([
    ['MLB901', 2, 'BRRJ02', 'RQ-0-005-000-00-00', 'Meli SKU Invertida: Cada SKU tiene un EAN diferente. Problem ID #10637539'],
    ['MLB902', 5, 'BRRJ02', 'RQ-0-005-000-00-00', 'Entrada sistémica mayor que física. Problem ID #13966888']
  ]), JSON.stringify(f1.linhas));
  check('pacote bem formado: todas as partes XML leem sem erro, com textos compartilhados e propriedades', f1.erros_xml.length === 0 && f1.partes.includes('xl/sharedStrings.xml') && f1.partes.includes('docProps/core.xml'), JSON.stringify(f1.erros_xml));
  const dirLo = path.join(PASTA, 'lo-teste');
  fs.mkdirSync(dirLo, { recursive: true });
  execFileSync('soffice', ['--headless', '--norestore', '--convert-to', 'csv', '--outdir', dirLo, arq1], { encoding: 'utf8', timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'] });
  const csv1 = fs.readFileSync(path.join(dirLo, 'planilha-ana.csv'), 'utf8');
  check('abre no LibreOffice e mostra as linhas do lote', csv1.includes('MLB901,2,BRRJ02,RQ-0-005-000-00-00') && csv1.includes('MLB902,5,BRRJ02,RQ-0-005-000-00-00'), csv1);
  check('planilha protegida (sem senha)', f1.protegida === true, JSON.stringify(f1.protegida));
  check('warehouse_id e address_id travados; sku, quantity e reason destravados',
    f1.trancado.C2 === true && f1.trancado.D2 === true && f1.trancado.A2 === false && f1.trancado.B2 === false && f1.trancado.E2 === false && f1.trancado.A1 === true,
    JSON.stringify(f1.trancado));
  check('reason com lista suspensa dos dois motivos do modelo',
    f1.validacao.length === 1 && f1.validacao[0][0] === 'list' && f1.validacao[0][2] === 'E2:E1000' &&
    f1.validacao[0][1] === '"Entrada sistémica mayor que física. Problem ID #13966888,Meli SKU Invertida: Cada SKU tiene un EAN diferente. Problem ID #10637539"',
    JSON.stringify(f1.validacao));

  // 4) segundo lote (Bruno) com CX: o aviso aparece; "Cancelar" não salva nada
  await linha('mlb950', 9, 'sku', 'ORIG-B');
  await linha('mlb951', 3, 'cx', 'ORIG-C');
  await waitSaved();
  await iniciarSalvar('Bruno Costa');
  await modalComTexto('motivo CX');
  const avisoCx = await modalMsg();
  check('aviso de CX explica que o modelo não tem o texto do motivo', avisoCx.includes('o modelo da planilha ainda não tem o texto desse motivo'), avisoCx);
  await page.click('#modal-no');
  await sleep(500);
  check('cancelar o aviso de CX não salva nem gera planilha', (await page.$$('#rows tr[data-id]')).length === 2 && baixados.length === 1 && (await planilhas()).length === 1);
  const rascunhoPreenchido = await page.$$eval('#massa-rows tr[data-id]', trs => trs.filter(t => t.querySelector('[data-m=sku]').value !== '').length);
  check('as duas linhas continuam no lançamento para corrigir', rascunhoPreenchido === 2, String(rascunhoPreenchido));

  // 5) salvar de novo e confirmar o CX: sai a segunda planilha, com o motivo em branco nas linhas CX
  await iniciarSalvar('Bruno Costa');
  await modalComTexto('motivo CX');
  await page.click('#modal-ok');
  await modalComTexto('LEMBRETE OBRIGATÓRIO');
  await page.click('#modal-ok');
  await waitSaved();
  check('segundo arquivo baixado, com o nome do Bruno', baixados.length === 2 && /^controle-rq-lote-bruno-costa-/.test(baixados[1].suggestedFilename()), baixados.map(d => d.suggestedFilename()).join(', '));
  const arq2 = path.join(PASTA, 'planilha-bruno.xlsx');
  await baixados[1].saveAs(arq2);
  const f2 = JSON.parse(execFileSync('python3', ['-I', '-c', LER_XLSX, arq2], { encoding: 'utf8' }))['planilha-bruno.xlsx'];
  check('linhas do Bruno: SKU com o texto, CX com reason em branco',
    JSON.stringify(f2.linhas.slice(1)) === JSON.stringify([
      ['MLB950', 9, 'BRRJ02', 'RQ-0-005-000-00-00', 'Meli SKU Invertida: Cada SKU tiene un EAN diferente. Problem ID #10637539'],
      ['MLB951', 3, 'BRRJ02', 'RQ-0-005-000-00-00', null]
    ]), JSON.stringify(f2.linhas));
  check('baixas no Grid: 4 no total', (await page.$$('#rows tr[data-id]')).length === 4);
  pl = await planilhas();
  check('duas planilhas pendentes, a mais nova primeiro', pl.length === 2 && pl[0].arquivo === baixados[1].suggestedFilename() && pl.every(p => !p.compartilhada), JSON.stringify(pl.map(p => p.arquivo)));
  check('lembrete: 2 planilhas pendentes', /2 planilha\(s\) ainda não compartilhada/.test(await lembreteTxt()), await lembreteTxt());

  // 6) marcar a planilha do Ana como compartilhada: pede confirmação e reduz o lembrete
  await page.locator('#planilhas-list tr[data-id]').filter({ hasText: 'ana-silva' }).locator('[data-pl-toggle]').click();
  await page.waitForFunction(e => !document.querySelector('#modal').hidden && document.querySelector('#modal-msg').textContent.includes(e), EMAIL);
  await page.click('#modal-ok');
  await waitSaved();
  pl = await planilhas();
  check('planilha do Ana marcada como compartilhada', pl.find(p => p.arquivo.includes('ana-silva')).compartilhada === true && pl.find(p => p.arquivo.includes('bruno-costa')).compartilhada === false, JSON.stringify(pl));
  check('lembrete: 1 planilha pendente', /1 planilha\(s\) ainda não compartilhada/.test(await lembreteTxt()), await lembreteTxt());

  // 7) recarregar: a lista e o lembrete continuam
  await page.reload();
  await pronto();
  pl = await planilhas();
  check('após recarregar: 2 planilhas, 1 compartilhada, lembrete com 1 pendente', pl.length === 2 && pl.filter(p => p.compartilhada).length === 1 && /1 planilha\(s\)/.test(await lembreteTxt()), JSON.stringify(pl));

  // 7b) "Ver planilhas" tem reação: a partir do Relatório, mostra a aba Baixas e destaca a lista
  await page.click('[data-tab="relatorio"]');
  await page.click('#lembrete-ver');
  await sleep(600);
  const ver1 = await page.evaluate(() => ({
    baixas: !document.querySelector('#tab-baixas').hidden,
    destaque: document.querySelector('#planilhas-card').classList.contains('destaque'),
    animacao: getComputedStyle(document.querySelector('#planilhas-card')).animationName
  }));
  check('Ver planilhas a partir do Relatório: mostra a aba Baixas e destaca a lista', ver1.baixas && ver1.destaque && ver1.animacao === 'destaque', JSON.stringify(ver1));
  await sleep(2000);
  check('o destaque termina sozinho', (await page.evaluate(() => document.querySelector('#planilhas-card').classList.contains('destaque'))) === false);
  await page.click('#lembrete-ver');
  await sleep(300);
  check('Ver planilhas na própria aba Baixas destaca mesmo com a lista já na tela', await page.evaluate(() => document.querySelector('#planilhas-card').classList.contains('destaque')));

  // 7c) "Ver planilha": a tabela do arquivo na tela, copiar e baixar a planilha aberta
  const pvBruno = await page.$$eval('#pv-tabela tr', trs => trs.map(t => [...t.children].map(td => td.textContent)));
  check('Ver planilhas abre a planilha pendente do Bruno, com as duas linhas do arquivo', pvBruno.length === 2 && pvBruno[0][0] === 'MLB950' && pvBruno[0][4] === 'Meli SKU Invertida: Cada SKU tiene un EAN diferente. Problem ID #10637539' && pvBruno[1][0] === 'MLB951' && pvBruno[1][4] === '', JSON.stringify(pvBruno));
  check('o título da planilha aberta é o arquivo do Bruno', (await page.textContent('#pv-titulo')).includes('bruno-costa'), await page.textContent('#pv-titulo'));
  const tsvPv = await page.inputValue('#pv-tsv');
  check('o texto para colar começa com o cabeçalho do modelo', tsvPv.startsWith('sku\tquantity\twarehouse_id\taddress_id\treason\n'), JSON.stringify(tsvPv.slice(0, 80)));
  await page.click('#pv-copiar');
  await page.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 10000 });
  check('Copiar tabela responde ao usuário', /Tabela copiada|Não consegui copiar/.test(await page.textContent('#modal-msg')), await page.textContent('#modal-msg'));
  await page.click('#modal-ok');
  const dlPv = page.waitForEvent('download');
  await page.click('#pv-baixar');
  const dPv = await dlPv;
  check('Baixar .xlsx da planilha aberta gera o arquivo do lote', dPv.suggestedFilename().includes('bruno-costa') && dPv.suggestedFilename().endsWith('.xlsx'), dPv.suggestedFilename());
  await page.click('#pv-fechar');
  check('Fechar esconde a planilha aberta', await page.isHidden('#pv-card'));
  await page.locator('#planilhas-list tr[data-id]').filter({ hasText: 'ana-silva' }).locator('[data-pl-ver]').click();
  const pvAna = await page.$$eval('#pv-tabela tr', trs => trs.map(t => [...t.children].map(td => td.textContent)));
  check('Ver planilha do Ana (já compartilhada) mostra as duas linhas dela', pvAna.length === 2 && pvAna[0][0] === 'MLB901' && pvAna[1][0] === 'MLB902' && pvAna[1][4] === 'Entrada sistémica mayor que física. Problem ID #13966888', JSON.stringify(pvAna));

  // 7d) excluir planilha compartilhada: confirma e fecha a planilha aberta; as baixas continuam salvas
  const baixasAntes = await page.$$eval('#rows tr[data-id]', t => t.length);
  await page.locator('#planilhas-list tr[data-id]').filter({ hasText: 'ana-silva' }).locator('[data-pl-excluir]').click();
  await page.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 10000 });
  const msgAna = await page.textContent('#modal-msg');
  check('excluir planilha compartilhada pede confirmação e avisa que as baixas continuam', msgAna.includes('Excluir a planilha') && msgAna.includes('As baixas continuam salvas') && !msgAna.includes('ainda não foi marcada'), msgAna);
  await page.click('#modal-ok');
  await waitSaved();
  const arquivosApos = await page.$$eval('#planilhas-list tr[data-id] .arq', els => els.map(e => e.textContent));
  check('a planilha excluída sai da lista e a planilha aberta na tela é fechada', arquivosApos.length === 1 && arquivosApos[0].includes('bruno-costa') && await page.isHidden('#pv-card'), JSON.stringify(arquivosApos));
  check('excluir planilha não apaga as baixas salvas', (await page.$$('#rows tr[data-id]')).length === baixasAntes, String(baixasAntes));

  // 7e) planilha pendente: avisa que ela não foi compartilhada; cancelar mantém; confirmar remove e o lembrete some
  await page.locator('#planilhas-list [data-pl-excluir]').first().click();
  await page.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 10000 });
  const msgBruno = await page.textContent('#modal-msg');
  check('excluir planilha pendente avisa que ela ainda não foi marcada como compartilhada', msgBruno.includes('ainda não foi marcada como compartilhada'), msgBruno);
  await page.click('#modal-no');
  await sleep(300);
  check('cancelar a exclusão mantém a planilha na lista', (await page.$$('#planilhas-list tr[data-id]')).length === 1);
  await page.locator('#planilhas-list [data-pl-excluir]').first().click();
  await page.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 10000 });
  await page.click('#modal-ok');
  await waitSaved();
  check('sem planilhas: a lista fica vazia e o lembrete some', (await page.textContent('#planilhas-list')).includes('Nenhuma planilha gerada ainda.') && (await page.isHidden('#lembrete')));
  check('as baixas continuam salvas depois de excluir todas as planilhas', (await page.$$('#rows tr[data-id]')).length === baixasAntes);

  // 8) backup continua como JSON; layout sem rolagem lateral
  const dl = page.waitForEvent('download');
  await page.click('#btn-backup');
  const d = await dl;
  check('backup continua sendo um JSON', /^controle-rq-backup-\d{4}-\d{2}-\d{2}\.json$/.test(d.suggestedFilename()), d.suggestedFilename());
  check('baixas sem rolagem lateral em 1000px', (await page.setViewportSize({ width: 1000, height: 800 })) === undefined && await semRolagemLateral());
  check('nenhum erro de JavaScript', errs.length === 0, errs.join(' | '));
  await b.close();
  console.log(`\n${resultados.filter(Boolean).length}/${resultados.length} checks passaram`);
})().catch(e => { console.error('ERRO NO TESTE', e); process.exit(1); });
