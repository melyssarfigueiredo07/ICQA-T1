// Testa "Limpar relatórios" na prévia local: apaga só o que aparece no relatório, respeita o filtro de turno,
// cancela sem apagar, avisa quando não há nada, e mantém responsáveis e planilhas geradas.
// Uso: APP=file:///.../index.html node test-limpar.js
const { chromium } = require('playwright');
const APP = process.env.APP || require('url').pathToFileURL(require('path').resolve(__dirname, '..', 'controle-rq', 'index.html')).href;
let total = 0, falhas = 0;
const check = (nome, ok, extra = '') => {
  total++; if (!ok) falhas++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${nome}${!ok && extra ? ' -> ' + extra : ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = s => parseInt(String(s).replace(/\D+/g, ''), 10) || 0;

(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], timeout: 60000 });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  p.on('dialog', d => d.accept());
  // entra como administrador, digitando o login na tela de entrada
  await p.goto(APP + '?usuario=mrfigueiredo');   // prévia fora do Grid: o usuário vem do parâmetro
  await p.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 15000 });

  const modalAberto = () => p.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 10000 });
  const msgModal = () => p.textContent('#modal-msg');
  const pill = id => p.textContent(id);
  const fecharAvisos = async () => {
    for (let i = 0; i < 5; i++) { if (await p.isVisible('#modal')) { await p.click('#modal-ok'); await sleep(300); } else break; }
  };

  async function cadastrar(nome, turno) {
    await p.click('[data-tab="resp"]');
    await p.fill('#r-nome', nome);
    await p.selectOption('#r-turno', turno);
    await p.fill('#r-cargo', 'Conferente');
    await p.fill('#r-login', nome.toLowerCase().replace(/\s+/g, '.'));
    await p.click('#formResp button[type=submit]');
    await sleep(300);
  }

  async function lote(linhas, nome) {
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
    await p.selectOption('#modal-sel', nome);
    await p.click('#modal-ok');
    await sleep(600);
    await fecharAvisos();
    await sleep(300);
  }

  // cenário: Bruno (T1) com 2 baixas e 12 unidades; Ana (T2) com 1 baixa e 4 unidades; 2 lotes = 2 planilhas
  await cadastrar('Bruno Costa', 'T1');
  await cadastrar('Ana Silva', 'T2');
  await lote([['mlb950', 9, 'sku', 'ORIG-B'], ['mlb951', 3, 'saldo', 'ORIG-C']], 'Bruno Costa');
  await lote([['mlb960', 4, 'saldo', 'ORIG-A']], 'Ana Silva');

  await p.click('[data-tab="relatorio"]');
  await sleep(300);
  check('relatório mostra as 3 baixas e 16 unidades antes de limpar',
    num(await pill('#rel-baixas')) === 3 && num(await pill('#rel-un')) === 16, `${await pill('#rel-baixas')} / ${await pill('#rel-un')}`);

  // 1) filtro de turno T1: o botão só mira as baixas do relatório filtrado
  await p.selectOption('#rel-turno', 'T1');
  await sleep(200);
  check('filtro T1 deixa 2 baixas no relatório', num(await pill('#rel-baixas')) === 2, await pill('#rel-baixas'));

  await p.click('#rel-apagar');
  await modalAberto();
  const msg1 = await msgModal();
  check('confirmação com filtro diz o escopo e a contagem (2 baixas, 12 unidades)',
    msg1.includes('com os filtros atuais') && msg1.includes('2 baixas') && msg1.includes('12 unidades'), msg1);

  // 2) cancelar não apaga nada
  await p.click('#modal-no');
  await sleep(300);
  check('cancelar fecha a confirmação sem apagar', await p.isHidden('#modal') && num(await pill('#st-linhas')) === 3, await pill('#st-linhas'));

  // 3) confirmar com filtro T1 apaga só as baixas de T1
  await p.click('#rel-apagar');
  await modalAberto();
  await p.click('#modal-ok');
  await sleep(500);
  // a tabela de baixas é editável: o SKU está no value dos inputs (não no textContent); o app grava em maiúsculas
  const valores = (await p.$$eval('#rows input', els => els.map(e => String(e.value)).join('|'))).toUpperCase();
  check('confirmar com T1 apaga só as 2 baixas de T1; a da Ana continua',
    num(await pill('#st-linhas')) === 1 && valores.includes('MLB960') && !valores.includes('MLB950') && !valores.includes('MLB951'),
    `${await pill('#st-linhas')} | ${valores.slice(0, 160)}`);
  check('relatório com T1 fica zerado depois de limpar', num(await pill('#rel-baixas')) === 0, await pill('#rel-baixas'));

  // 4) sem baixas no recorte: avisa e não pede confirmação
  await p.click('#rel-apagar');
  await modalAberto();
  const msg2 = await msgModal();
  check('recorte vazio avisa que não há baixas para limpar', msg2.includes('Não há baixas neste relatório'), msg2);
  await p.click('#modal-ok');
  await sleep(300);

  // 5) sem filtro: o escopo passa a ser todas as baixas salvas
  await p.click('#rel-limpar');
  await sleep(200);
  await p.click('#rel-apagar');
  await modalAberto();
  const msg3 = await msgModal();
  check('sem filtro, a confirmação diz TODAS as baixas salvas (1 baixa, 4 unidades)',
    msg3.includes('TODAS as baixas salvas') && msg3.includes('1 baixa') && msg3.includes('4 unidades'), msg3);
  await p.click('#modal-ok');
  await sleep(500);
  check('sem filtro, limpar zera o relatório e a lista de baixas',
    num(await pill('#rel-baixas')) === 0 && num(await pill('#st-linhas')) === 0,
    `${await pill('#rel-baixas')} / ${await pill('#st-linhas')}`);

  // 6) responsáveis e planilhas geradas continuam
  await p.click('[data-tab="resp"]');
  await sleep(200);
  check('cadastro de responsáveis mantido (2)', num(await pill('#st-resp')) === 2, await pill('#st-resp'));
  await p.click('[data-tab="baixas"]');
  await sleep(200);
  const planilhas = await p.$$eval('#planilhas-list tr[data-id]', t => t.length);
  check('planilhas geradas mantidas (2 lotes)', planilhas === 2, String(planilhas));

  console.log(`\n${total - falhas}/${total} checks passaram`);
  await b.close();
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('ERRO', e); process.exit(1); });
