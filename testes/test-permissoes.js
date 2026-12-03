// Testa a identificação automática pelo Grid (/api/v1/me, sem pedir login) e os papéis: administrador (ADMINS),
// responsável por baixa e/ou reingresso (cadastro) e visualizador (sem função, fora do cadastro ou sem identificação).
// Também: a aba de cadastro só para administradores, as notificações do Chrome (todos x somente os meus) e
// "Limpar reingressos". Usa o mock do Grid (estado compartilhado entre contextos).
// Pré-requisito: grid-mock.js na porta 8787, com estado limpo.
const { chromium } = require('playwright');
const { scriptIdentidade } = require('./identidade.js');
const APP = process.env.APP || require('url').pathToFileURL(require('path').resolve(__dirname, '..', 'controle-rq', 'index.html')).href;
const SHIM = `(() => {
  const SRV = 'http://127.0.0.1:8787/doc/state';
  let tok = null;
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

// quem está no Grid (usuario = null simula o Grid sem identificação) e a API de notificações do Chrome
function roteiro(usuario) {
  return `window.__notifs = [];
window.Notification = class { constructor(t, o) { window.__notifs.push({ t: t, body: o && o.body, tag: o && o.tag }); } static get permission() { return 'granted'; } static requestPermission() { return Promise.resolve('granted'); } };
` + scriptIdentidade(usuario) + SHIM;
}

let total = 0, falhas = 0;
const erros = [];
const check = (nome, ok, extra = '') => {
  total++; if (!ok) falhas++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${nome}${!ok && extra ? ' -> ' + extra : ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function salvo(p) {
  await sleep(400);
  await p.waitForFunction(() => { const s = document.querySelector('#sync'); return s && !/Salvando|Carregando/.test(s.textContent); }, null, { timeout: 25000 });
  await sleep(200);
}
async function fecharAvisos(p) {
  for (let i = 0; i < 5; i++) { if (await p.isVisible('#modal')) { await p.click('#modal-ok'); await sleep(300); } else break; }
}
const modalAberto = p => p.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 15000 });
const quem = p => p.textContent('#quem');
const contaNotif = p => p.evaluate(() => window.__notifs.length);

// abre o controle como o usuário indicado (ou sem identificação); reqs guarda as leituras do estado no Grid
async function abrir(browser, usuario, consulta = '') {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(roteiro(usuario));
  const p = await ctx.newPage();
  const reqs = [];
  p.on('request', r => { if (r.url().includes('8787/doc/state')) reqs.push(r.url()); });
  p.on('dialog', d => d.accept());
  p.on('pageerror', e => erros.push(e.message));
  await p.goto(APP + consulta);
  // pronto = o Grid já foi lido e a identificação terminou
  await p.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className) && !/Identificando/.test(document.querySelector('#quem').textContent),
    null, { timeout: 25000 });
  return { ctx, p, reqs };
}

async function cadastrar(p, nome, turno, login, baixa, reingresso) {
  await p.click('[data-tab="resp"]');
  await p.fill('#r-nome', nome);
  await p.selectOption('#r-turno', turno);
  await p.fill('#r-cargo', 'Conferente');
  await p.fill('#r-login', login);
  await (baixa ? p.check('#r-baixa') : p.uncheck('#r-baixa'));
  await (reingresso ? p.check('#r-reingresso') : p.uncheck('#r-reingresso'));
  await p.click('#formResp button[type=submit]');
  await salvo(p);
}

// lança um lote; quem é administrador escolhe o responsável (responsavel), quem lança a própria baixa não escolhe
async function lancar(p, linhas, responsavel) {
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
  if (responsavel) {
    await p.waitForSelector('#modal-sel:not([hidden])', { timeout: 15000 });
    await p.selectOption('#modal-sel', responsavel);
    await p.click('#modal-ok');
  }
  await sleep(600);
  await fecharAvisos(p);
  await salvo(p);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], timeout: 60000 });
  const contextos = [];
  try {
    // 1) administrador (identificado pelo Grid): cadastra os responsáveis, cada um com login obrigatório
    const { ctx: cA, p: A, reqs: reqsA } = await abrir(browser, 'matccosta'); contextos.push(cA);
    check('administrador vê a identificação no cabeçalho', (await quem(A)) === 'Você: matccosta · administrador', await quem(A));
    check('administrador vê a aba de cadastro', !(await A.isHidden('[data-tab="resp"]')));
    check('não há tela de login nem botão Sair', (await A.$$('#acesso')).length === 0 && (await A.$$('#sair')).length === 0);
    check('administrador edita o cadastro e pode limpar', !(await A.isDisabled('#r-nome')) && !(await A.isDisabled('#btn-limpar')) &&
      !(await A.isDisabled('#reing-limpar')) && !(await A.isDisabled('#rel-apagar')));
    await cadastrar(A, 'Bruno Costa', 'T1', 'bruno', true, false);
    await cadastrar(A, 'Carla Souza', 'T2', 'carla', false, true);
    await cadastrar(A, 'Dani Lima', 'T3', 'dani', true, true);
    await A.click('[data-tab="resp"]');
    await A.fill('#r-nome', 'Outra Pessoa');
    await A.fill('#r-login', 'bruno');
    await A.click('#formResp button[type=submit]');
    await modalAberto(A);
    const msgLogin = await A.textContent('#modal-msg');
    check('login repetido em outro responsável é recusado', msgLogin.includes('já está em outro responsável'), msgLogin);
    await A.click('#modal-ok');
    await sleep(300);
    await A.fill('#r-nome', 'Sem Login');
    await A.fill('#r-login', '');
    await A.click('#formResp button[type=submit]');
    await sleep(500);
    check('responsável sem login não é cadastrado', (await A.$$('#resp-rows tr[data-id]')).length === 3 && (await A.isHidden('#modal')));
    const logins = await A.$$eval('#resp-rows tr[data-id]', trs => trs.map(tr => tr.querySelector('[data-rf="login"]').value).sort());
    check('cadastro guarda o login de cada responsável', JSON.stringify(logins) === JSON.stringify(['bruno', 'carla', 'dani']), JSON.stringify(logins));

    // 2) Bruno (só baixa), com "somente os meus" ligado
    const { ctx: cB, p: B } = await abrir(browser, 'bruno'); contextos.push(cB);
    check('quem tem só a função Baixa aparece como responsável por baixa', (await quem(B)) === 'Você: bruno · responsável por baixa', await quem(B));
    check('quem não é administrador não vê a aba de cadastro', await B.isHidden('[data-tab="resp"]'));
    check('quem não é administrador não limpa nada', (await B.isDisabled('#btn-limpar')) && (await B.isDisabled('#btn-importar')) && (await B.isDisabled('#rel-apagar')));
    check('quem tem a função Baixa pode lançar', !(await B.isDisabled('#massa-salvar')));
    await B.click('[data-tab="reingresso"]');
    await B.selectOption('#notif-pref', 'meus');
    await salvo(B);
    check('preferência "somente os meus" fica salva', (await B.inputValue('#notif-pref')) === 'meus');

    // 3) Carla (só reingresso)
    const { ctx: cC, p: C } = await abrir(browser, 'carla'); contextos.push(cC);
    check('quem tem só a função Reingresso aparece como responsável por reingresso', (await quem(C)) === 'Você: carla · responsável por reingresso', await quem(C));
    check('sem a função Baixa, não lança baixa', (await C.isDisabled('#massa-salvar')) && (await C.isDisabled('#massa-add')));
    check('quem não é administrador não cadastra', await C.isDisabled('#r-nome') && await C.isHidden('[data-tab="resp"]'));

    // 4) administrador lança um lote do Dani: Carla (todos) é notificada; Bruno (somente os meus) não
    await lancar(A, [['mlb950', 9, 'sku', 'ORIG-B'], ['mlb951', 3, 'saldo', 'ORIG-C']], 'Dani Lima');
    await C.waitForFunction(() => window.__notifs.length >= 2, null, { timeout: 25000 }).catch(() => {});
    check('Carla recebe no Chrome uma notificação por item novo', (await contaNotif(C)) === 2, String(await contaNotif(C)));
    check('a notificação mostra o item e o responsável', (await C.evaluate(() => window.__notifs[0].body)).includes('Dani Lima'));
    await sleep(11000);
    check('Bruno, com "somente os meus", não é notificado dos itens do Dani', (await contaNotif(B)) === 0, String(await contaNotif(B)));

    // 5) Carla confirma o reingresso: o nome dela é usado, sem escolher ninguém
    await C.click('[data-tab="reingresso"]');
    check('quem confirma não vê a lista de escolha: o próprio nome é usado', (await C.$$('#reing-rows select[data-rr="por"]')).length === 0);
    await C.locator('#reing-rows [data-rconf]').first().click();
    await salvo(C);
    const textoC = await C.textContent('#reing-rows');
    check('confirmação registra o nome de quem confirmou', textoC.includes('Carla Souza'), textoC.slice(0, 120));
    check('quem só confirma não limpa reingressos', (await C.isDisabled('#reing-limpar')) && (await C.isDisabled('#rel-apagar')));

    // 6) Bruno lança a própria baixa: o responsável é ele, sem escolher ninguém
    await B.click('[data-tab="baixas"]');
    await B.click('#massa-add');
    const linhaB = B.locator('#massa-rows tr').last();
    await linhaB.locator('[data-m=sku]').fill('mlb960');
    await linhaB.locator('[data-m=quantidade]').fill('4');
    await linhaB.locator('[data-m=origemReingresso]').fill('ORIG-A');
    await linhaB.locator('[data-m=motivo]').selectOption('saldo');
    await sleep(1800);
    await B.click('#massa-salvar');
    await B.waitForFunction(() => !document.querySelector('#modal').hidden, null, { timeout: 15000 });
    const avisoB = await B.textContent('#modal-msg');
    check('quem lança a própria baixa não escolhe responsável', (await B.isHidden('#modal-sel')) && avisoB.includes('salvas para Bruno Costa'), avisoB);
    await fecharAvisos(B);
    await salvo(B);
    check('a notificação do próprio lançamento chega a quem tem "somente os meus"', (await contaNotif(B)) === 1 &&
      (await B.evaluate(() => window.__notifs[0].body)).includes('MLB960'), String(await contaNotif(B)));
    await C.waitForFunction(() => window.__notifs.length >= 3, null, { timeout: 25000 }).catch(() => {});
    check('Carla, que escolheu "todos", recebe a notificação do lançamento do Bruno', (await contaNotif(C)) === 3, String(await contaNotif(C)));

    // 7) Bruno vê os pendentes mas não confirma (não tem a função Reingresso)
    await B.click('[data-tab="reingresso"]');
    const botoesB = await B.$$eval('#reing-rows [data-rconf]', bs => bs.map(b => b.disabled));
    check('quem não tem a função Reingresso não consegue confirmar', botoesB.length > 0 && botoesB.every(d => d === true), JSON.stringify(botoesB));

    // 8) visualizador: Zeca não está no cadastro. Abre o controle, vê os dados, e não muda nada
    const { ctx: cZ, p: Z } = await abrir(browser, 'zeca'); contextos.push(cZ);
    check('quem não está no cadastro é visualizador', (await quem(Z)) === 'Você: zeca · visualizador', await quem(Z));
    check('visualizador vê as baixas e a fila de reingresso', (await Z.$$eval('#rows tr[data-id]', t => t.length)) > 0 &&
      (await Z.$$eval('#reing-rows [data-rconf]', t => t.length)) > 0);
    check('visualizador não lança, não confirma e não limpa',
      (await Z.isDisabled('#massa-salvar')) && (await Z.isDisabled('#massa-add')) &&
      (await Z.$$eval('#reing-rows [data-rconf]', bs => bs.every(b => b.disabled))) &&
      (await Z.isDisabled('#reing-limpar')) && (await Z.isDisabled('#rel-apagar')) && (await Z.isDisabled('#notif-limpar')));
    check('visualizador não vê a aba de cadastro', await Z.isHidden('[data-tab="resp"]'));
    check('visualizador pode escolher a própria preferência de notificação', !(await Z.isDisabled('#notif-pref')));

    // 9) sem identificação pelo Grid: abre só para visualização, com o aviso no topo, e o acesso ao Grid continua igual
    const { ctx: cN, p: N, reqs: reqsN } = await abrir(browser, null); contextos.push(cN);
    check('sem identificação, o cabeçalho diz que não identificou', (await quem(N)) === 'Sem identificação · visualizador', await quem(N));
    check('sem identificação, o aviso aparece no topo', !(await N.isHidden('#banner')) && (await N.textContent('#banner')).includes('Não consegui identificar você no Grid'));
    check('sem identificação, o controle lê os dados e fica só para visualização',
      reqsN.length > 0 && (await N.$$eval('#rows tr[data-id]', t => t.length)) > 0 && (await N.isDisabled('#massa-salvar')) && (await N.isDisabled('#r-nome')));
    const { ctx: cQ, p: Q } = await abrir(browser, null, '?usuario=matccosta'); contextos.push(cQ);
    check('o parâmetro ?usuario= não dá acesso dentro do Grid', (await quem(Q)) === 'Sem identificação · visualizador' && (await Q.isDisabled('#massa-salvar')), await quem(Q));

    // 11) administrador limpa os reingressos pendentes: as baixas continuam em Baixas salvas
    await A.click('[data-tab="reingresso"]');
    await A.selectOption('#reing-filtro', 'pendentes');
    await sleep(200);
    check('administrador vê 2 pendentes antes de limpar', (await A.textContent('#reing-pend')).startsWith('2 '), await A.textContent('#reing-pend'));
    await A.click('#reing-limpar');
    await modalAberto(A);
    const msgLimpar = await A.textContent('#modal-msg');
    check('confirmação de limpar reingressos mostra quantas baixas saem da fila', msgLimpar.includes('2 baixas') && msgLimpar.includes('continuam em Baixas salvas'), msgLimpar);
    await A.click('#modal-ok');
    await salvo(A);
    check('pendentes saíram da fila', (await A.textContent('#reing-pend')).startsWith('0 '), await A.textContent('#reing-pend'));
    check('as 3 baixas continuam em Baixas salvas', (await A.textContent('#st-linhas')).startsWith('3 '), await A.textContent('#st-linhas'));
    let hist = await A.$$eval('#notif-list tr', trs => trs.map(t => t.textContent));
    check('notificações dos itens limpos foram apagadas; a do confirmado ficou', hist.length === 1 && hist[0].includes('MLB950'), JSON.stringify(hist));

    // 12) administrador limpa os confirmados
    await A.selectOption('#reing-filtro', 'confirmados');
    await sleep(200);
    await A.click('#reing-limpar');
    await modalAberto(A);
    await A.click('#modal-ok');
    await salvo(A);
    hist = await A.$$eval('#notif-list tr', trs => trs.map(t => t.textContent));
    check('limpar os confirmados esvazia a fila e o histórico', hist.length === 1 && hist[0].includes('Nenhuma notificação'), JSON.stringify(hist));
    check('as baixas continuam salvas depois de limpar os reingressos', (await A.textContent('#st-linhas')).startsWith('3 '));

    // 13) a preferência de notificação continua salva depois de reabrir; a identificação vem de novo do Grid
    await B.reload();
    await B.waitForFunction(() => !/Identificando/.test(document.querySelector('#quem').textContent) && /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 25000 });
    check('ao reabrir, Bruno continua identificado como responsável por baixa', (await quem(B)) === 'Você: bruno · responsável por baixa', await quem(B));
    await B.click('[data-tab="reingresso"]');
    check('preferência "somente os meus" continua salva ao reabrir', (await B.inputValue('#notif-pref')) === 'meus');

    check('sem erros de página', erros.length === 0, erros.join(' | '));
  } catch (e) {
    check('execução do teste', false, String(e && e.message || e).split('\n').slice(0, 4).join(' | '));
    for (const [i, c] of contextos.entries()) { try { await c.pages()[0].screenshot({ path: `${process.env.PASTA_FALHA || require('os').tmpdir()}/falha-permissoes-${i}.png` }); } catch (err) { /* sem página */ } }
  } finally {
    for (const c of contextos) { try { await c.close(); } catch (err) { /* já fechado */ } }
    await browser.close();
    console.log(`\n${total - falhas}/${total} checks passaram`);
    process.exit(falhas ? 1 : 0);
  }
})();
