// Testa as notificações de reingresso: só item com origem de reingresso preenchida gera notificação; a fila
// de pendentes não muda; só o administrador pode limpar as notificações (o botão fica desabilitado para os outros).
// Prévia local (sem Grid). Uso: node test-notif.js   (APP=file:///.../index.html para outro caminho)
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
  // notificações reais (a linha de "nenhuma notificação" não conta)
  const notifs = () => p.$$eval('#notif-list tr', trs => trs.filter(t => !t.querySelector('td.empty')).map(t => t.textContent));
  const pendentes = async () => num(await p.textContent('#reing-pend'));
  const baixas = async () => num(await p.textContent('#st-linhas'));

  async function cadastrar(nome, turno) {
    await p.click('[data-tab="resp"]');
    await p.fill('#r-nome', nome);
    await p.selectOption('#r-turno', turno);
    await p.fill('#r-cargo', 'Conferente');
    await p.fill('#r-login', nome.toLowerCase().replace(/\s+/g, '.'));
    await p.click('#formResp button[type=submit]');
    await sleep(300);
  }
  // salva um lote como administrador; origem '' ou só espaços significa origem não preenchida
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
    await p.waitForFunction(() => /Planilha gerada/.test(document.querySelector('#modal-msg').textContent), null, { timeout: 20000 });
    await fecharAvisos();
    await sleep(300);
  }

  await cadastrar('Bruno Costa', 'T1');
  await p.click('[data-tab="reingresso"]');

  // 1) um lote com 3 itens: só o que tem origem gera notificação; os três entram como pendentes
  await lote([['mlb950', 9, 'sku', 'ORIG-B'], ['mlb951', 3, 'saldo', ''], ['mlb952', 2, 'saldo', '   ']], 'Bruno Costa');
  let n = await notifs();
  check('origem preenchida gera notificação; vazia e só com espaços não geram', n.length === 1 && n[0].includes('MLB950') &&
    !n.some(t => t.includes('MLB951') || t.includes('MLB952')), JSON.stringify(n));
  check('a fila de pendentes continua com os 3 itens', (await pendentes()) === 3, String(await pendentes()));

  // 2) lote só com itens sem origem: nenhuma notificação nova, mas os itens entram na fila
  await lote([['mlb960', 4, 'saldo', ''], ['mlb961', 1, 'sku', '  ']], 'Bruno Costa');
  n = await notifs();
  check('lote sem origem não gera notificação', n.length === 1, JSON.stringify(n));
  check('lote sem origem entra na fila de pendentes (5 no total)', (await pendentes()) === 5, String(await pendentes()));

  // 3) item com origem gera a notificação nova, no topo
  await lote([['mlb970', 2, 'saldo', 'ORIG-C']], 'Bruno Costa');
  n = await notifs();
  check('item com origem gera mais uma notificação, no topo', n.length === 2 && n[0].includes('MLB970'), JSON.stringify(n));

  // 4) administrador limpa as notificações: confirmação com a contagem, e nada mais muda
  check('administrador vê o botão Limpar notificações habilitado', !(await p.isDisabled('#notif-limpar')));
  await p.click('[data-tab="reingresso"]');   // o cartão de notificações fica nesta aba
  const pendAntes = await pendentes();
  const baixasAntes = await baixas();
  await p.click('#notif-limpar');
  await p.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 10000 });
  const msg = await p.textContent('#modal-msg');
  check('confirmação diz quantas notificações serão apagadas e que baixas e fila não mudam',
    msg.includes('Apagar 2 notificações de reingresso') && msg.includes('não mudam'), msg);
  await p.click('#modal-ok');
  await sleep(500);
  n = await notifs();
  check('limpar apaga todas as notificações', n.length === 0 && (await p.textContent('#notif-list')).includes('Nenhuma notificação'), JSON.stringify(n));
  check('limpar não mexe na fila de pendentes', (await pendentes()) === pendAntes, `${await pendentes()} (antes ${pendAntes})`);
  check('limpar não mexe nas baixas salvas', (await baixas()) === baixasAntes, `${await baixas()} (antes ${baixasAntes})`);

  // 5) sem notificações, avisa e não pede confirmação
  await p.click('#notif-limpar');
  await p.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 10000 });
  const msgVazio = await p.textContent('#modal-msg');
  check('sem notificações, avisa que não há o que limpar', msgVazio.includes('Não há notificações de reingresso para limpar'), msgVazio);
  await fecharAvisos();

  // 6) nova notificação depois da limpeza. Quem não é administrador fica desabilitado: coberto em test-permissoes
  await lote([['mlb980', 5, 'sku', 'ORIG-D']], 'Bruno Costa');
  check('depois da limpeza, item com origem volta a notificar', (await notifs()).length === 1);

  console.log(`\n${total - falhas}/${total} checks passaram`);
  await b.close();
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('ERRO', e); process.exit(1); });
