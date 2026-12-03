// Testa "Não irá fazer reingresso" no lançamento de baixas: a opção aparece só para Saldo sistêmico; a baixa marcada
// vai para a planilha e para as baixas salvas, mas não entra na fila de reingresso (em nenhum filtro) nem gera notificação.
// Prévia local (sem Grid). Uso: node test-sem-reingresso.js   (APP=file:///.../index.html para outro caminho)
const { chromium } = require('playwright');
const APP = process.env.APP || require('url').pathToFileURL(require('path').resolve(__dirname, '..', 'controle-rq', 'index.html')).href;
let total = 0, falhas = 0;
const check = (nome, ok, extra = '') => {
  total++; if (!ok) falhas++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${nome}${!ok && extra ? ' -> ' + extra : ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = s => parseInt(String(s).replace(/\D+/g, ''), 10) || 0;

// entra como administrador digitando o login (o app não identifica sozinho)
function entrarComoAdmin() {
  document.addEventListener('DOMContentLoaded', () => {
    const c = document.querySelector('#acesso-usuario');
    if (c) { c.value = 'mrfigueiredo'; document.querySelector('#acesso-form').requestSubmit(); }
  });
}

(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], timeout: 60000 });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  p.on('dialog', d => d.accept());
  await p.goto(APP + '?usuario=mrfigueiredo');   // prévia fora do Grid: o usuário vem do parâmetro
  await p.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 15000 });

  const fecharAvisos = async () => {
    for (let i = 0; i < 5; i++) {
      if (await p.isVisible('#modal')) { await p.click('#modal-ok'); await sleep(300); } else break;
    }
  };
  // notificações e fila reais (a linha de "vazio" não conta)
  const notifs = () => p.$$eval('#notif-list tr', trs => trs.filter(t => !t.querySelector('td.empty')).map(t => t.textContent));
  const fila = () => p.$$eval('#reing-rows tr', trs => trs.filter(t => !t.querySelector('td.empty')).map(t => t.textContent));
  const pendentes = async () => num(await p.textContent('#reing-pend'));

  async function cadastrar(nome, turno) {
    await p.click('[data-tab="resp"]');
    await p.fill('#r-nome', nome);
    await p.selectOption('#r-turno', turno);
    await p.fill('#r-cargo', 'Conferente');
    await p.fill('#r-login', nome.toLowerCase().replace(/\s+/g, '.'));
    await p.click('#formResp button[type=submit]');
    await sleep(300);
  }

  await cadastrar('Bruno Costa', 'T1');
  await p.click('[data-tab="baixas"]');

  // 1) lançamento: a opção só aparece na linha de Saldo sistêmico, e a marca fica na linha certa
  const linhas = [
    ['mlb950', 9, 'saldo', 'ORIG-B', true],
    ['mlb951', 3, 'sku', 'ORIG-C', false],
    ['mlb952', 2, 'saldo', 'ORIG-D', false]
  ];
  for (const [sku, qtd, motivo, origem, semReing] of linhas) {
    await p.click('#massa-add');
    const tr = p.locator('#massa-rows tr').last();
    await tr.locator('[data-m=sku]').fill(sku);
    await tr.locator('[data-m=quantidade]').fill(String(qtd));
    await tr.locator('[data-m=origemReingresso]').fill(origem);
    await tr.locator('[data-m=motivo]').selectOption(motivo);
    if (semReing) await tr.locator('[data-m=semReingresso]').check();
  }
  await sleep(1800);
  const caixas = await p.$$eval('#massa-rows tr', trs => trs.map(t => {
    const l = t.querySelector('.sem-reing');
    return { visivel: !!l && !l.hidden, marcada: !!l && l.querySelector('input').checked };
  }));
  check('a opção aparece só nas linhas de Saldo sistêmico', caixas[0].visivel && !caixas[1].visivel && caixas[2].visivel, JSON.stringify(caixas));
  check('só a primeira linha está marcada', caixas[0].marcada && !caixas[1].marcada && !caixas[2].marcada, JSON.stringify(caixas));

  // 2) salvar: a marcada vai para a planilha e para as baixas salvas, mas fica fora da fila e não gera notificação
  await p.click('#massa-salvar');
  await p.waitForSelector('#modal-sel:not([hidden])', { timeout: 15000 });
  await p.selectOption('#modal-sel', 'Bruno Costa');
  await p.click('#modal-ok');
  await p.waitForFunction(() => /Planilha gerada/.test(document.querySelector('#modal-msg').textContent), null, { timeout: 20000 });
  await fecharAvisos();
  await sleep(300);

  check('a planilha tem as 3 baixas, incluindo a marcada', num(await p.textContent('#planilhas-list tr[data-id] td.num')) === 3,
    await p.textContent('#planilhas-list'));
  const baixasLinhas = await p.$$eval('#rows tr', trs => trs.map(t => ({
    sku: (t.querySelector('[data-f=sku]') || {}).value || '',
    marca: t.textContent.includes('Não faz reingresso')
  })));
  const marcadas = baixasLinhas.filter(x => x.marca).map(x => x.sku);
  check('a lista de baixas salvas mostra a marca só na baixa marcada', JSON.stringify(marcadas) === JSON.stringify(['MLB950']), JSON.stringify(baixasLinhas));
  check('a fila de pendentes tem só as 2 sem marcação', (await pendentes()) === 2, String(await pendentes()));
  let f = await fila();
  check('a fila mostra MLB951 e MLB952, não MLB950', f.length === 2 && !f.some(t => t.includes('MLB950')), JSON.stringify(f));
  await p.click('[data-tab="reingresso"]');
  await p.selectOption('#reing-filtro', 'todos');
  await sleep(200);
  f = await fila();
  check('o filtro Todos também não mostra a baixa marcada', f.length === 2 && !f.some(t => t.includes('MLB950')), JSON.stringify(f));
  const n = await notifs();
  check('a baixa marcada não gera notificação; as outras duas geram', n.length === 2 && !n.some(t => t.includes('MLB950')), JSON.stringify(n));

  // 3) a planilha guarda o cabeçalho e as 3 linhas do modelo, incluindo a marcada
  await p.click('[data-tab="baixas"]');
  await p.locator('#planilhas-list tr[data-id]').nth(0).locator('[data-pl-ver]').click();
  await sleep(200);
  const tsv = await p.inputValue('#pv-tsv');
  check('a planilha tem cabeçalho e as 3 linhas, incluindo MLB950', tsv.split('\n').length === 4 && tsv.includes('MLB950'), tsv);

  // 4) a linha nova que sobra depois de salvar: mudar o motivo esconde a opção e desmarca a caixa
  await p.click('#massa-add');
  const nova = p.locator('#massa-rows tr').last();
  await nova.locator('[data-m=motivo]').selectOption('saldo');
  await nova.locator('[data-m=semReingresso]').check();
  await nova.locator('[data-m=motivo]').selectOption('sku');
  check('trocar o motivo para outro esconde a opção', await nova.locator('.sem-reing').isHidden());
  await nova.locator('[data-m=motivo]').selectOption('saldo');
  check('voltar para saldo não mantém a marca anterior', !(await nova.locator('[data-m=semReingresso]').isChecked()));

  console.log(`\n${total - falhas}/${total} checks passaram`);
  await b.close();
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('ERRO', e); process.exit(1); });
