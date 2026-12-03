// Testa reingresso, funções do responsável e as notificações por item, contra o mock do Grid (estado compartilhado
// entre dois usuários, cada um num contexto do navegador). Pré-requisito: grid-mock.js na porta 8787, com estado limpo.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const APP = process.env.APP || require('url').pathToFileURL(require('path').resolve(__dirname, '..', 'controle-rq', 'index.html')).href;
const PASTA = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'controle-rq-testes-'));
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

let total = 0, falhas = 0;
const erros = [];
const check = (nome, ok, extra = '') => {
  total++; if (!ok) falhas++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${nome}${!ok && extra ? ' -> ' + extra : ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

// espera a gravação no Grid terminar (o app agrupa alterações e grava em ~1,5 s)
async function salvo(p) {
  await sleep(400);
  await p.waitForFunction(() => { const s = document.querySelector('#sync'); return s && !/Salvando|Carregando/.test(s.textContent); }, null, { timeout: 20000 });
  await sleep(200);
}
async function fecharAvisos(p) {
  for (let i = 0; i < 5; i++) { if (await p.isVisible('#modal')) { await p.click('#modal-ok'); await sleep(300); } else break; }
}
const modalAberto = p => p.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 15000 });

async function abrir(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(SHIM);
  const p = await ctx.newPage();
  p.on('dialog', d => d.accept());
  p.on('pageerror', e => erros.push(e.message));
  await p.goto(APP);
  await p.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 20000 });
  return { ctx, p };
}

async function cadastrar(p, nome, turno, baixa, reingresso) {
  await p.click('[data-tab="resp"]');
  await p.fill('#r-nome', nome);
  await p.selectOption('#r-turno', turno);
  await p.fill('#r-cargo', 'Conferente');
  await p.fill('#r-login', nome.toLowerCase().replace(/\s+/g, '.'));
  await (baixa ? p.check('#r-baixa') : p.uncheck('#r-baixa'));
  await (reingresso ? p.check('#r-reingresso') : p.uncheck('#r-reingresso'));
  await p.click('#formResp button[type=submit]');
  await salvo(p);
}

async function linhaPorNome(p, nome) {
  for (const tr of await p.$$('#resp-rows tr[data-id]')) {
    if ((await tr.$eval('[data-rf="nome"]', i => i.value)) === nome) return tr;
  }
  return null;
}

// lança uma baixa na aba Baixas e emite a planilha com o responsável indicado
async function emitirLote(p, linhas, responsavel) {
  await p.click('[data-tab="baixas"]');
  for (const [sku, qtd, motivo, origem] of linhas) {
    await p.click('#massa-add');
    const tr = p.locator('#massa-rows tr').last();
    await tr.locator('[data-m=sku]').fill(sku);
    await tr.locator('[data-m=quantidade]').fill(String(qtd));
    await tr.locator('[data-m=origemReingresso]').fill(origem);
    await tr.locator('[data-m=motivo]').selectOption(motivo);
  }
  await sleep(1800);
  await p.click('#massa-salvar');
  await p.waitForSelector('#modal-sel:not([hidden])', { timeout: 15000 });
  await p.selectOption('#modal-sel', responsavel);
  await p.click('#modal-ok');
  await sleep(600);
  await fecharAvisos(p);
  await salvo(p);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], timeout: 60000 });
  try {
    const { ctx: ctxA, p: A } = await abrir(browser);

    // 1) funções no cadastro de responsáveis
    await A.click('[data-tab="resp"]');
    check('cadastro: "Responsável por baixa" vem marcado e "por reingresso" desmarcado',
      (await A.isChecked('#r-baixa')) && !(await A.isChecked('#r-reingresso')));
    await A.uncheck('#r-baixa');
    await A.fill('#r-nome', 'Sem Funcao');
    await A.fill('#r-login', 'semfuncao');
    await A.click('#formResp button[type=submit]');
    await modalAberto(A);
    const msgSemFuncao = await A.textContent('#modal-msg');
    check('cadastro sem nenhuma função é recusado', msgSemFuncao.includes('Marque pelo menos uma função'), msgSemFuncao);
    await A.click('#modal-ok');
    await sleep(300);
    await cadastrar(A, 'Bruno Costa', 'T1', true, false);
    await cadastrar(A, 'Carla Souza', 'T2', false, true);
    await cadastrar(A, 'Dani Lima', 'T3', true, true);
    const funcoes = await A.$$eval('#resp-rows tr[data-id]', trs => Object.fromEntries(trs.map(tr => [
      tr.querySelector('[data-rf="nome"]').value,
      { baixa: tr.querySelector('[data-rf="baixa"]').checked, reingresso: tr.querySelector('[data-rf="reingresso"]').checked }
    ])));
    check('tabela de responsáveis mostra as funções gravadas',
      funcoes['Bruno Costa']?.baixa === true && funcoes['Bruno Costa']?.reingresso === false &&
      funcoes['Carla Souza']?.baixa === false && funcoes['Carla Souza']?.reingresso === true &&
      funcoes['Dani Lima']?.baixa === true && funcoes['Dani Lima']?.reingresso === true, JSON.stringify(funcoes));

    // 2) linhas só digitadas (sem salvar) não viram pendência nem notificação
    await A.click('[data-tab="baixas"]');
    for (const [sku, qtd, motivo, origem] of [['mlb950', 9, 'sku', 'ORIG-B'], ['mlb951', 3, 'saldo', 'ORIG-C']]) {
      await A.click('#massa-add');
      const tr = A.locator('#massa-rows tr').last();
      await tr.locator('[data-m=sku]').fill(sku);
      await tr.locator('[data-m=quantidade]').fill(String(qtd));
      await tr.locator('[data-m=origemReingresso]').fill(origem);
      await tr.locator('[data-m=motivo]').selectOption(motivo);
    }
    await salvo(A);
    await A.click('[data-tab="reingresso"]');
    check('antes da emissão não há pendência de reingresso', (await A.textContent('#reing-pend')).startsWith('0 '), await A.textContent('#reing-pend'));
    check('antes da emissão o aviso para todos não aparece', await A.isHidden('#aviso-reingresso'));
    check('antes da emissão não há notificação', (await A.$$('#notif-list tr[data-id], #notif-list tr')).length === 1 &&
      (await A.textContent('#notif-list')).includes('Nenhuma notificação'));

    // 3) emissão de 2 itens: uma notificação para cada item novo
    await A.click('[data-tab="baixas"]');
    await A.click('#massa-salvar');
    await A.waitForSelector('#modal-sel:not([hidden])', { timeout: 15000 });
    const opcoes = await A.$$eval('#modal-sel option', os => os.map(o => o.value));
    check('escolha do responsável do lote só lista quem tem a função Baixa',
      JSON.stringify(opcoes) === JSON.stringify(['Bruno Costa', 'Dani Lima']), JSON.stringify(opcoes));
    await A.selectOption('#modal-sel', 'Bruno Costa');
    await A.click('#modal-ok');
    await sleep(600);
    await fecharAvisos(A);
    await salvo(A);
    check('emitir a planilha registra as 2 baixas como pendentes de reingresso',
      (await A.textContent('#reing-pend')).startsWith('2 '), await A.textContent('#reing-pend'));
    check('unidades pendentes = 12', (await A.textContent('#reing-un')).startsWith('12 '), await A.textContent('#reing-un'));
    let notifs = await A.$$eval('#notif-list tr[data-id], #notif-list tr', trs => trs.map(t => t.textContent));
    check('uma notificação por item novo (2 itens, 2 notificações)',
      notifs.length === 2 && notifs[0].includes('MLB950') && notifs[1].includes('MLB951'), JSON.stringify(notifs));
    check('as notificações mostram o item, o responsável e a situação pendente',
      notifs.every(t => t.includes('Bruno Costa') && t.includes('pendente') && t.includes('controle-rq-lote-bruno-costa')), JSON.stringify(notifs));
    const aviso = await A.textContent('#aviso-reingresso-txt');
    check('aviso para todos mostra o último item pendente e o total',
      !(await A.isHidden('#aviso-reingresso')) && aviso.includes('MLB950') && aviso.includes('9 un.') &&
      aviso.includes('Pendentes no total: 2 baixas (12 un.)'), aviso);
    check('badge da aba Reingresso mostra 2', (await A.textContent('#tab-badge-reingresso')).trim() === '2' && !(await A.isHidden('#tab-badge-reingresso')));

    // 3b) outro usuário, em outro navegador, abre o controle e vê o mesmo aviso
    const { ctx: ctxB, p: B } = await abrir(browser);
    check('outro usuário que abre o controle vê o aviso de reingresso pendente',
      !(await B.isHidden('#aviso-reingresso')) && (await B.textContent('#aviso-reingresso-txt')).includes('Pendentes no total: 2 baixas'),
      await B.textContent('#aviso-reingresso-txt'));
    await B.click('[data-tab="reingresso"]');
    check('outro usuário vê as 2 pendências na aba Reingresso', (await B.$$('#reing-rows tr[data-id]')).length === 2);
    await ctxB.close();

    // 4) confirmar o reingresso: escolhe quem fez entre quem tem a função Reingresso
    await A.click('[data-tab="reingresso"]');
    const primeira = A.locator('#reing-rows tr[data-id]').first();
    const opsPor = await primeira.locator('[data-rr="por"]').evaluate(s => [...s.options].map(o => o.value));
    check('escolha de quem fez o reingresso só lista quem tem a função Reingresso',
      JSON.stringify(opsPor) === JSON.stringify(['', 'Carla Souza', 'Dani Lima']), JSON.stringify(opsPor));
    await primeira.locator('[data-rconf]').click();
    await modalAberto(A);
    const msgSemEscolha = await A.textContent('#modal-msg');
    check('confirmar sem escolher quem fez é recusado', msgSemEscolha.includes('Escolha quem fez'), msgSemEscolha);
    await A.click('#modal-ok');
    await sleep(300);
    await primeira.locator('[data-rr="por"]').selectOption('Carla Souza');
    await primeira.locator('[data-rconf]').click();
    await salvo(A);
    check('confirmar tira a baixa da lista de pendentes',
      (await A.$$('#reing-rows tr[data-id]')).length === 1 && (await A.textContent('#reing-pend')).startsWith('1 '));
    const avisoRestante = await A.textContent('#aviso-reingresso-txt');
    check('o aviso passa para o item que ainda está pendente',
      avisoRestante.includes('MLB951') && avisoRestante.includes('Pendentes no total: 1 baixa (3 un.)'), avisoRestante);
    check('badge acompanha as pendências restantes', (await A.textContent('#tab-badge-reingresso')).trim() === '1');
    notifs = await A.$$eval('#notif-list tr', trs => trs.map(t => t.textContent));
    check('a notificação do item confirmado mostra quem fez; nenhuma notificação nova',
      notifs.length === 2 && notifs[0].includes('confirmado por Carla Souza'), JSON.stringify(notifs));
    await A.selectOption('#reing-filtro', 'confirmados');
    await sleep(200);
    const textoConf = await A.textContent('#reing-rows');
    check('filtro "Confirmados" mostra quem fez e a data',
      textoConf.includes('Carla Souza') && /\d{2}\/\d{2}\/\d{4}/.test(textoConf), textoConf.slice(0, 160));

    // 5) desfazer devolve a baixa para pendentes, sem gerar notificação nova
    await A.locator('#reing-rows [data-rdesf]').first().click();
    await modalAberto(A);
    await A.click('#modal-ok');
    await salvo(A);
    check('desfazer devolve a baixa para pendentes', (await A.textContent('#reing-pend')).startsWith('2 '), await A.textContent('#reing-pend'));
    notifs = await A.$$eval('#notif-list tr', trs => trs.map(t => t.textContent));
    check('desfazer não gera notificação nova e volta a mostrar "pendente"',
      notifs.length === 2 && notifs[0].includes('pendente') && !notifs[0].includes('confirmado'), JSON.stringify(notifs));
    await A.selectOption('#reing-filtro', 'pendentes');
    await sleep(200);

    // 6) confirmar as duas: aviso e badge somem; cada notificação mostra quem fez
    for (const quem of ['Carla Souza', 'Dani Lima']) {
      const r0 = A.locator('#reing-rows tr[data-id]').first();
      await r0.locator('[data-rr="por"]').selectOption(quem);
      await r0.locator('[data-rconf]').click();
      await salvo(A);
    }
    check('com todas confirmadas, o aviso e o badge somem',
      (await A.isHidden('#aviso-reingresso')) && (await A.isHidden('#tab-badge-reingresso')));
    const histConf = await A.textContent('#notif-list');
    check('cada notificação mostra quem fez o reingresso',
      histConf.includes('confirmado por Carla Souza') && histConf.includes('confirmado por Dani Lima'), histConf.slice(0, 200));

    // 7) um item novo que sobe depois gera uma notificação nova
    await emitirLote(A, [['mlb960', 4, 'saldo', 'ORIG-A']], 'Bruno Costa');
    notifs = await A.$$eval('#notif-list tr', trs => trs.map(t => t.textContent));
    check('um item novo que sobe depois gera mais uma notificação (3 no total)', notifs.length === 3 && notifs[0].includes('MLB960'), JSON.stringify(notifs));
    const avisoNovo = await A.textContent('#aviso-reingresso-txt');
    check('o aviso passa a mostrar o item novo', !(await A.isHidden('#aviso-reingresso')) && avisoNovo.includes('MLB960') &&
      avisoNovo.includes('Pendentes no total: 1 baixa (4 un.)'), avisoNovo);

    // 8) renomear um responsável atualiza quem fez na confirmação
    await A.click('[data-tab="resp"]');
    const campoCarla = await (await linhaPorNome(A, 'Carla Souza')).$('[data-rf="nome"]');
    await campoCarla.fill('Carla Souza Lima');
    await campoCarla.dispatchEvent('change');
    await salvo(A);
    await A.click('[data-tab="reingresso"]');
    await A.selectOption('#reing-filtro', 'confirmados');
    await sleep(200);
    check('renomear o responsável atualiza o nome na confirmação de reingresso',
      (await A.textContent('#reing-rows')).includes('Carla Souza Lima'));
    await A.selectOption('#reing-filtro', 'pendentes');

    // 9) não deixa um responsável ficar sem nenhuma função
    await A.click('[data-tab="resp"]');
    const linhaCarla = await linhaPorNome(A, 'Carla Souza Lima');
    await linhaCarla.$eval('[data-rf="reingresso"]', i => i.click());   // era a única função dela
    await modalAberto(A);
    check('remover a última função é recusado', (await A.textContent('#modal-msg')).includes('pelo menos uma função'));
    await A.click('#modal-ok');
    await sleep(300);
    check('a marcação volta ao estado anterior', await linhaCarla.$eval('[data-rf="reingresso"]', i => i.checked));

    // 10) dados antigos (cadastro sem as marcas, baixa sem planilha e notificações de lote de versões anteriores)
    const legado = path.join(PASTA, 'legado-sem-funcoes.json');
    fs.writeFileSync(legado, JSON.stringify({
      responsaveis: [{ id: 'leg1', nome: 'Legado Antigo', turno: 'T1', cargo: 'Operador' }],
      baixas: [{ id: 'leg-b1', sku: 'MLB777', quantidade: 2, origemReingresso: 'ORIG-L', skuReingresso: '', responsavel: 'Legado Antigo', turno: 'T1', data: '2026-11-01', motivo: 'saldo' }],
      rascunhos: [], planilhas: [],
      notificacoes: [
        { id: 'nl1', tipo: 'reingresso', planilhaId: 'antiga', arquivo: 'controle-rq-lote-antigo.xlsx', criadaEm: '2026-11-01T10:00:00.000Z', baixas: 2, unidades: 5, responsaveis: ['Legado Antigo'] },
        { id: 'nl2', tipo: 'item-pendente', baixaId: 'nao-existe', planilhaId: 'antiga', arquivo: 'controle-rq-lote-antigo.xlsx', criadaEm: '2026-11-01T10:00:01.000Z', sku: 'MLB888', quantidade: 1, responsavel: 'Legado Antigo' }
      ]
    }));
    await A.click('[data-tab="baixas"]');
    await A.setInputFiles('#file-import', legado);
    await modalAberto(A);
    await A.click('#modal-ok');
    await salvo(A);
    await A.click('[data-tab="resp"]');
    const linhaLegado = await linhaPorNome(A, 'Legado Antigo');
    check('cadastro antigo continua como responsável por baixa, sem reingresso',
      !!linhaLegado && (await linhaLegado.$eval('[data-rf="baixa"]', i => i.checked)) === true &&
      (await linhaLegado.$eval('[data-rf="reingresso"]', i => i.checked)) === false);
    await A.click('[data-tab="reingresso"]');
    check('baixa antiga, sem planilha emitida, não entra na fila de reingresso',
      (await A.textContent('#reing-pend')).startsWith('0 '), await A.textContent('#reing-pend'));
    notifs = await A.$$eval('#notif-list tr', trs => trs.map(t => t.textContent));
    check('notificação de lote de versão anterior aparece como "Lote"',
      notifs.some(t => t.includes('Lote: 2 baixas (5 un.)') && t.includes('sem pendências')), JSON.stringify(notifs));
    check('notificação de item cuja baixa foi removida mostra "baixa removida"',
      notifs.some(t => t.includes('MLB888') && t.includes('baixa removida')), JSON.stringify(notifs));

    check('sem erros de página', erros.length === 0, erros.join(' | '));
    await ctxA.close();
  } catch (e) {
    check('execução do teste', false, String(e && e.message || e).split('\n')[0]);
  } finally {
    await browser.close();
    console.log(`\n${total - falhas}/${total} checks passaram`);
    process.exit(falhas ? 1 : 0);
  }
})();
