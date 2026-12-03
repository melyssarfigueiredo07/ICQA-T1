// Testa o Relatório: quanto cada responsável fez, origem de reingresso com mais reingressos, resumo por turno,
// filtros, detalhe por responsável e layout. Números conferidos à mão no cenário abaixo.
const { chromium } = require('playwright');
const APP = process.env.APP || require('url').pathToFileURL(require('path').resolve(__dirname, '..', 'controle-rq', 'index.html')).href;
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
const hoje = (() => {
  const d = new Date();
  const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const [y, m, dia] = iso.split('-');
  return `${dia}/${m}/${y}`;
})();

(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], timeout: 60000 });
  const errs = [];
  const ctx = await b.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(SHIM);
  const page = await ctx.newPage();
  const downloads = [];
  page.on('download', d => downloads.push(d.suggestedFilename()));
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
  const salvar = async nome => {
    await page.click('#massa-salvar');
    await page.waitForSelector('#modal-sel:not([hidden])', { timeout: 15000 });
    await page.selectOption('#modal-sel', nome);
    await page.click('#modal-ok');
    // cada lote mostra o lembrete obrigatório da planilha; fecha os avisos que aparecerem
    await page.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 10000 }).catch(() => {});
    for (let i = 0; i < 4; i++) {
      if (await page.isVisible('#modal')) { await page.click('#modal-ok'); await sleep(300); } else break;
    }
    await waitSaved();
  };
  const txt = s => s.replace(/\s+/g, ' ').trim();
  const resumos = () => page.$$eval('#rel-resp-rows tr.resumo', trs => trs.map(t => ({
    nome: t.dataset.nome, cls: t.className, cols: [...t.children].map(td => td.textContent.replace(/\s+/g, ' ').trim())
  })));
  const totalResp = () => page.$eval('#rel-resp-rows tr.total', tr => [...tr.children].map(td => td.textContent.replace(/\s+/g, ' ').trim()));
  const origens = () => page.$$eval('#rel-origem-rows tr', trs => trs.map(t => ({ cls: t.className, cols: [...t.children].map(td => td.textContent.replace(/\s+/g, ' ').trim()) })));
  const turnos = () => page.$$eval('#rel-turno-rows tr', trs => trs.map(t => [...t.children].map(td => td.textContent.replace(/\s+/g, ' ').trim())));
  const kpis = () => page.evaluate(() => ({
    baixas: document.querySelector('#rel-baixas').textContent,
    un: document.querySelector('#rel-un').textContent,
    resp: document.querySelector('#rel-resp').textContent,
    origem: document.querySelector('#rel-origem').textContent
  }));
  const semRolagemLateral = () => page.evaluate(() => [...document.querySelectorAll('.table-wrap')].filter(el => el.offsetParent !== null).every(el => el.scrollWidth <= el.clientWidth + 1));
  const semRolagemPagina = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);

  let k;
  await page.goto(APP);
  await pronto();

  // 1) guia com o nome novo
  const guias = await page.$$eval('nav.tabs [data-tab]', els => els.map(e => e.textContent.trim()));
  check('guias: Baixas, Reingresso, Relatório e Cadastro de responsáveis', JSON.stringify(guias) === JSON.stringify(['Baixas', 'Reingresso', 'Relatório', 'Cadastro de responsáveis']), JSON.stringify(guias));

  // 2) cadastro: Ana (T2), Bruno (T1), Carla (T3) e Diego (T2, sem baixas)
  await page.click('[data-tab="resp"]');
  for (const [nome, t, cargo] of [['Ana Silva', 'T2', 'Operador'], ['Bruno Costa', 'T1', 'Conferente'], ['Carla Dias', 'T3', 'Líder'], ['Diego Lima', 'T2', 'Supervisor']]) {
    await page.fill('#r-nome', nome);
    await page.selectOption('#r-turno', t);
    await page.fill('#r-cargo', cargo);
    await page.fill('#r-login', nome.toLowerCase().replace(/\s+/g, '.'));
    await page.click('#formResp button[type=submit]');
    await waitSaved();
  }
  await page.click('[data-tab="baixas"]');

  // 3) baixas preenchidas:
  //    Ana: MLB901 2 un (sku, ORIG-A) · MLB902 5 un (saldo, ORIG-B) · MLB903 1 un (cx, ORIG-A)
  //    Bruno: MLB950 9 un (sku, ORIG-B) · MLB951 3 un (cx, ORIG-C)
  //    Carla: MLB960 4 un (saldo, sem origem)
  await linha('mlb901', 2, 'sku', 'ORIG-A');
  await linha('mlb902', 5, 'saldo', 'ORIG-B');
  await linha('mlb903', 1, 'cx', 'ORIG-A');
  await waitSaved();
  await salvar('Ana Silva');
  await linha('mlb950', 9, 'sku', 'ORIG-B');
  await linha('mlb951', 3, 'cx', 'ORIG-C');
  await waitSaved();
  await salvar('Bruno Costa');
  await linha('mlb960', 4, 'saldo', '');
  await waitSaved();
  await salvar('Carla Dias');
  check('cada salvamento gera a planilha do lote (três arquivos)', downloads.length === 3 && downloads.every(n => /^controle-rq-lote-/.test(n)), downloads.join(', '));

  // 4) guia Relatório: totais e quanto cada responsável fez
  await page.click('[data-tab="relatorio"]');
  check('guia Relatório aberta', (await page.isVisible('#tab-relatorio')) && !(await page.isVisible('#tab-baixas')));
  k = await kpis();
  check('KPIs: 6 baixas, 24 unidades, 3 responsáveis com baixa', k.baixas === '6 baixas' && k.un === '24 unidades' && k.resp === '3 responsáveis com baixa', JSON.stringify(k));
  check('origem líder: ORIG-B com 14 unidades', k.origem === 'Origem com mais reingressos: ORIG-B (14 un.)', k.origem);
  const rs = await resumos();
  check('quatro responsáveis na tabela, por unidades', JSON.stringify(rs.map(r => r.nome)) === JSON.stringify(['Bruno Costa', 'Ana Silva', 'Carla Dias', 'Diego Lima']), JSON.stringify(rs.map(r => r.nome)));
  const bruno = rs.find(r => r.nome === 'Bruno Costa'), ana = rs.find(r => r.nome === 'Ana Silva'), carla = rs.find(r => r.nome === 'Carla Dias'), diego = rs.find(r => r.nome === 'Diego Lima');
  // colunas: #, responsável, turno, cargo, baixas, unidades, %, média, saldo, sku inv., cx, última
  check('Bruno: 1º, T1, 2 baixas, 12 un., 50%, média 6,0, 0 saldo, 1 SKU inv., 1 CX',
    bruno && JSON.stringify(bruno.cols) === JSON.stringify(['1', 'Bruno Costa', 'T1', 'Conferente', '2', '12', '50%', '6,0', '0', '1', '1', hoje]), JSON.stringify(bruno && bruno.cols));
  check('Ana: 2º, T2, 3 baixas, 8 un., 33%, média 2,7, 1 saldo, 1 SKU inv., 1 CX',
    ana && JSON.stringify(ana.cols) === JSON.stringify(['2', 'Ana Silva', 'T2', 'Operador', '3', '8', '33%', '2,7', '1', '1', '1', hoje]), JSON.stringify(ana && ana.cols));
  check('Carla: 3º, T3, 1 baixa, 4 un., 17%, média 4,0, 1 saldo',
    carla && JSON.stringify(carla.cols) === JSON.stringify(['3', 'Carla Dias', 'T3', 'Líder', '1', '4', '17%', '4,0', '1', '0', '0', hoje]), JSON.stringify(carla && carla.cols));
  check('Diego (sem baixas): linha zerada, sem posição', diego && diego.cls.includes('zero') && diego.cols[0] === '—' && diego.cols[4] === '0' && diego.cols[6] === '—', JSON.stringify(diego && diego.cols));
  check('linha de total: 6 baixas, 24 un., 100%, média 4,0, 2 saldo, 2 SKU inv., 2 CX',
    JSON.stringify(await totalResp()) === JSON.stringify(['', 'Total', '', '', '6', '24 un.', '100%', '4,0', '2', '2', '2', '']), JSON.stringify(await totalResp()));
  check('detalhe fechado por padrão', (await page.$eval('#rel-resp-rows tr.resumo[data-nome="Bruno Costa"]', tr => tr.nextElementSibling.hidden)) === true);

  // 5) origem de reingresso com mais reingressos
  const og = await origens();
  check('origens na ordem de unidades, sem origem por último', og.length === 4 && og.map(o => o.cols[1]).join('|') === 'ORIG-B|ORIG-A|ORIG-C|(sem origem)', JSON.stringify(og.map(o => o.cols[1])));
  check('ORIG-B: 2 reingressos, 14 un., 58%, 2 responsáveis, 2 SKUs, destacada',
    og[0] && og[0].cls.includes('top') && JSON.stringify(og[0].cols) === JSON.stringify(['1', 'ORIG-B', '2', '14', '58%', '2', '2']), JSON.stringify(og[0] && og[0].cols));
  check('ORIG-A: 2 reingressos, 3 un., 13%, 1 responsável, 2 SKUs',
    og[1] && JSON.stringify(og[1].cols) === JSON.stringify(['2', 'ORIG-A', '2', '3', '13%', '1', '2']), JSON.stringify(og[1] && og[1].cols));
  check('sem origem fica por último, sem destaque',
    og[3] && og[3].cls.includes('zero') && og[3].cols[0] === '—' && og[3].cols[1] === '(sem origem)' && !og[3].cls.includes('top'), JSON.stringify(og[3] && og[3].cols));

  // 6) resumo por turno, com a origem líder de cada turno
  const tu = await turnos();
  check('resumo por turno: T1 ORIG-B, T2 ORIG-B, T3 sem origem, T4 zerado',
    JSON.stringify(tu) === JSON.stringify([
      ['T1', '2', '12', '50%', '1', 'ORIG-B'],
      ['T2', '3', '8', '33%', '1', 'ORIG-B'],
      ['T3', '1', '4', '17%', '1', '—'],
      ['T4', '0', '0', '0%', '0', '—']
    ]), JSON.stringify(tu));

  // 7) detalhe por responsável: abre e fecha, cada baixa como foi preenchida
  const brunoName = page.locator('#rel-resp-rows tr.resumo[data-nome="Bruno Costa"] td:nth-child(2)');
  await brunoName.click();
  const detAberto = await page.$eval('#rel-resp-rows tr.resumo[data-nome="Bruno Costa"]', tr => ({ hidden: tr.nextElementSibling.hidden, texto: tr.nextElementSibling.textContent.replace(/\s+/g, ' ').trim() }));
  check('clique abre o detalhe de Bruno com cada baixa e a origem', detAberto.hidden === false && detAberto.texto.includes('MLB950 · 9 un.') && detAberto.texto.includes('origem: ORIG-B') && detAberto.texto.includes('MLB951 · 3 un.') && detAberto.texto.includes('origem: ORIG-C'), JSON.stringify(detAberto));
  await brunoName.click();
  check('segundo clique fecha o detalhe', (await page.$eval('#rel-resp-rows tr.resumo[data-nome="Bruno Costa"]', tr => tr.nextElementSibling.hidden)) === true);
  await brunoName.click();
  await page.selectOption('#rel-turno', 'T1');
  check('o detalhe aberto continua aberto ao trocar o filtro', (await page.$eval('#rel-resp-rows tr.resumo[data-nome="Bruno Costa"]', tr => tr.nextElementSibling.hidden)) === false);
  await page.selectOption('#rel-turno', '');

  // 8) filtro de turno T2: só Ana e Diego, origem líder dentro de T2
  await page.selectOption('#rel-turno', 'T2');
  k = await kpis();
  check('filtro T2: 3 baixas, 8 unidades, 1 responsável com baixa', k.baixas === '3 baixas' && k.un === '8 unidades' && k.resp === '1 responsável com baixa', JSON.stringify(k));
  check('filtro T2: origem líder é ORIG-B (5 un.)', k.origem === 'Origem com mais reingressos: ORIG-B (5 un.)', k.origem);
  const rsT2 = await resumos();
  check('filtro T2: Ana com 100% e Diego zerado', JSON.stringify(rsT2.map(r => r.nome)) === JSON.stringify(['Ana Silva', 'Diego Lima']) && rsT2[0].cols[6] === '100%', JSON.stringify(rsT2.map(r => [r.nome, r.cols[6]])));
  check('filtro T2: só a linha de T2 no resumo por turno', (await turnos()).length === 1, JSON.stringify(await turnos()));
  await page.selectOption('#rel-turno', '');

  // 9) filtro de período que não tem baixas: tudo zerado
  await page.fill('#rel-de', '2999-01-01');
  await page.dispatchEvent('#rel-de', 'change');
  k = await kpis();
  check('período futuro: 0 baixas e sem origem líder', k.baixas === '0 baixas' && k.un === '0 unidades' && k.origem === 'Origem com mais reingressos: —', JSON.stringify(k));
  const origensVazias = await origens();
  check('período futuro: responsáveis zerados e origem com a mensagem de vazio', (await resumos()).every(r => r.cls.includes('zero')) && origensVazias.length === 1 && origensVazias[0].cols[0] === 'Nenhuma baixa com os filtros atuais.', JSON.stringify(origensVazias));
  await page.click('#rel-limpar');
  k = await kpis();
  check('limpar filtros volta a 6 baixas', k.baixas === '6 baixas', JSON.stringify(k));

  // 10) layout: uma tabela por vez sem rolagem lateral, e os dois quadros lado a lado em tela larga
  check('relatório sem rolagem lateral em 1280px', await semRolagemLateral());
  check('página sem rolagem lateral em 1280px', await semRolagemPagina());
  const topos = await page.$$eval('.grid-rel > section.card', els => els.map(e => Math.round(e.getBoundingClientRect().top)));
  check('origem e resumo por turno lado a lado em 1280px', topos.length === 2 && Math.abs(topos[0] - topos[1]) <= 1, JSON.stringify(topos));
  const lateral = await page.$eval('aside.side', e => Math.round(e.getBoundingClientRect().width));
  check('lateral mais estreita (até 150px)', lateral <= 150, String(lateral));
  await page.setViewportSize({ width: 800, height: 800 });
  const topos800 = await page.$$eval('.grid-rel > section.card', els => els.map(e => Math.round(e.getBoundingClientRect().top)));
  check('em tela estreita os dois quadros empilham', topos800.length === 2 && topos800[1] > topos800[0] + 10, JSON.stringify(topos800));
  check('em 800px a página não rola para o lado (só a tabela, dentro da caixa dela)', await semRolagemPagina());
  await page.setViewportSize({ width: 1000, height: 800 });
  check('relatório sem rolagem lateral em 1000px', await semRolagemLateral());
  check('página sem rolagem lateral em 1000px', await semRolagemPagina());
  await page.click('[data-tab="baixas"]');
  check('baixas sem rolagem lateral em 1000px', await semRolagemLateral());

  // 11) recarregar: o relatório continua igual; backup continua disponível
  await page.reload();
  await pronto();
  await page.click('[data-tab="relatorio"]');
  k = await kpis();
  check('após recarregar: 6 baixas e origem líder ORIG-B', k.baixas === '6 baixas' && k.origem === 'Origem com mais reingressos: ORIG-B (14 un.)', JSON.stringify(k));
  await page.click('[data-tab="baixas"]');
  const dl = page.waitForEvent('download');
  await page.click('#btn-backup');
  const d = await dl;
  check('backup é um JSON', /^controle-rq-backup-\d{4}-\d{2}-\d{2}\.json$/.test(d.suggestedFilename()), d.suggestedFilename());
  check('três planilhas e o backup foram baixados nesta sessão', downloads.length === 4 && /^controle-rq-backup-/.test(downloads[3]), downloads.join(', '));

  check('nenhum erro de JavaScript', errs.length === 0, errs.join(' | '));
  await b.close();
  console.log(`\n${resultados.filter(Boolean).length}/${resultados.length} checks passaram`);
})().catch(e => { console.error('ERRO NO TESTE', e); process.exit(1); });
