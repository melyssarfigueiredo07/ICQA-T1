// Testa o envio do lote ao Google Planilhas.
// Parte A: planilha "ligada" com Grid simulado (window.Grid) e aba simulada (window.open). Usa uma cópia do app com um ID de teste.
// Parte B: o app de verdade, sem ID ligado e sem Grid: o envio fica desligado e o app avisa.
// Parte C: cópia com ID, mas fora do Grid: o envio fica desligado.
// Uso: node test-google.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ORIGEM = require('path').resolve(__dirname, '..', 'controle-rq');
const PASTA = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'controle-rq-testes-'));
const COPIA = path.join(PASTA, 'google-teste');
const ID = 'PLANILHA_TESTE_123';
const DOC = '01M7J64B17CD8HS33DAQG024XC';
const HEAD = ['sku', 'quantity', 'warehouse_id', 'address_id', 'reason'];
const URL_ABA = `https://docs.google.com/spreadsheets/d/${ID}/edit#gid=42`;

let total = 0, falhas = 0;
const check = (nome, ok, extra = '') => {
  total++; if (!ok) falhas++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${nome}${!ok && extra ? ' -> ' + extra : ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = s => parseInt(String(s).replace(/\D+/g, ''), 10) || 0;

// cópia do app com o ID de teste; o app de verdade fica com GOOGLE_SHEET_ID vazio até a planilha ser ligada
fs.mkdirSync(COPIA, { recursive: true });
for (const f of ['index.html', 'app.js', 'styles.css']) {
  let txt = fs.readFileSync(path.join(ORIGEM, f), 'utf8');
  if (f === 'app.js') {
    if (!txt.includes("const GOOGLE_SHEET_ID = '';")) throw new Error('constante GOOGLE_SHEET_ID não encontrada');
    txt = txt.replace("const GOOGLE_SHEET_ID = '';", `const GOOGLE_SHEET_ID = '${ID}';`);
  }
  fs.writeFileSync(path.join(COPIA, f), txt);
}

// Grid simulado: sheets.info devolve uma aba; sheets.batch é registrado e pode falhar, como pede o teste
function instalarGrid() {
  window.__g = { chamadas: [], janelas: [], ordem: 0, bloquear: false, falha: null,
    abas: [{ title: 'Baja de RQ', sheetId: 42, rowCount: 1000, columnCount: 5 }] };
  const g = window.__g;
  window.Grid = {
    configure(o) { g.chamadas.push({ t: 'configure', o, n: ++g.ordem }); },
    sheets: {
      info(id) { g.chamadas.push({ t: 'info', id, n: ++g.ordem }); return Promise.resolve({ sheets: g.abas }); },
      batch(id, ops) {
        g.chamadas.push({ t: 'batch', id, ops, n: ++g.ordem });
        return new Promise((ok, erro) => setTimeout(() => (g.falha ? erro(g.falha) : ok({ ok: true })), 50));
      }
    }
  };
}
// window.open: registra cada aba pedida; com bloquear = true devolve null, como um navegador que bloqueia pop-up
function espiarAbas() {
  window.__g = window.__g || { chamadas: [], janelas: [], ordem: 0, bloquear: false, falha: null, abas: [] };
  const g = window.__g;
  window.open = function (url, alvo) {
    const j = { url, alvo, n: ++g.ordem, location: { href: '' }, fechada: false, close() { this.fechada = true; } };
    g.janelas.push(j);
    return g.bloquear ? null : j;
  };
}
// entra como administrador digitando o login (o app não identifica sozinho)
function entrarComoAdmin() {
  document.addEventListener('DOMContentLoaded', () => {
    const c = document.querySelector('#acesso-usuario');
    if (c) { c.value = 'mrfigueiredo'; document.querySelector('#acesso-form').requestSubmit(); }
  });
}

async function sessao(app, comGrid) {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], timeout: 60000 });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  p.on('dialog', d => d.accept());
  if (comGrid) await p.addInitScript(instalarGrid);
  await p.addInitScript(espiarAbas);
  await p.goto(app + '?usuario=mrfigueiredo');   // prévia fora do Grid: o usuário vem do parâmetro
  await p.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 15000 });
  return { b, p };
}
const fecharAvisos = async p => {
  for (let i = 0; i < 5; i++) {
    if (await p.isVisible('#modal')) { await p.click('#modal-ok'); await sleep(300); } else break;
  }
};
async function cadastrar(p, nome, turno) {
  await p.click('[data-tab="resp"]');
  await p.fill('#r-nome', nome);
  await p.selectOption('#r-turno', turno);
  await p.fill('#r-cargo', 'Conferente');
  await p.fill('#r-login', nome.toLowerCase().replace(/\s+/g, '.'));
  await p.click('#formResp button[type=submit]');
  await sleep(300);
}
// salva um lote como administrador e devolve o texto do lembrete que aparece no fim
async function lote(p, linhas, nome) {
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
  const texto = await p.textContent('#modal-msg');
  await fecharAvisos(p);
  await sleep(300);
  return texto;
}
const linhasPl = p => p.$$eval('#planilhas-list tr[data-id]', trs => trs.map(tr => ({
  id: tr.dataset.id,
  abrir: !!tr.querySelector('[data-pl-google-abrir]'),
  enviar: !!tr.querySelector('[data-pl-google]')
})));
const envios = p => p.evaluate(() => window.__g.chamadas.filter(c => c.t === 'batch').map(c => ({ id: c.id, ops: c.ops, n: c.n })));
const janelas = p => p.evaluate(() => window.__g.janelas.map(j => ({ url: j.url, alvo: j.alvo, n: j.n, href: j.location.href, fechada: j.fechada })));
const configs = p => p.evaluate(() => window.__g.chamadas.filter(c => c.t === 'configure').map(c => c.o.docId));
const tsv = values => values.map(l => l.map(v => String(v ?? '')).join('\t')).join('\n');

async function parteA() {
  console.log('\nParte A: planilha ligada (Grid simulado)');
  const { b, p } = await sessao(`file://${COPIA}/index.html`, true);
  await cadastrar(p, 'Bruno Costa', 'T1');
  await cadastrar(p, 'Ana Silva', 'T2');
  await p.click('[data-tab="baixas"]');
  check('status diz que a planilha Google está ligada', /ligada/.test(await p.textContent('#g-status')), await p.textContent('#g-status'));

  // 1) primeiro lote: a aba abre vazia antes do envio, recebe o endereço depois, e o enviado é o que aparece em "Ver planilha"
  const t1 = await lote(p, [['mlb950', 9, 'sku', 'ORIG-B'], ['mlb951', 3, 'saldo', 'ORIG-C']], 'Bruno Costa');
  const e1 = await envios(p);
  const j1 = await janelas(p);
  check('lembrete diz que a planilha foi enviada e aberta', t1.includes('enviada ao Google Planilhas e aberta numa aba nova'), t1);
  check('envio para o ID da planilha, com o documento do Grid', e1.length === 1 && e1[0].id === ID && (await configs(p)).every(d => d === DOC), JSON.stringify(e1.map(x => x.id)));
  check('uma aba vazia é aberta antes do envio', j1.length === 1 && j1[0].url === '' && j1[0].alvo === '_blank' && j1[0].n < e1[0].n, JSON.stringify(j1));
  const ops1 = e1[0].ops;
  check('envio limpa as linhas abaixo do cabeçalho e escreve o lote a partir da A1',
    ops1.length === 2 && ops1[0].op === 'clear' && ops1[0].range === 'Baja de RQ!A2:E1000' && ops1[1].op === 'set' && ops1[1].range === 'Baja de RQ!A1:E3',
    JSON.stringify(ops1.map(o => [o.op, o.range])));
  const v1 = ops1[1].values;
  check('cabeçalho do modelo e uma linha por baixa', JSON.stringify(v1[0]) === JSON.stringify(HEAD) && v1.length === 3, JSON.stringify(v1));
  check('linha com SKU, quantidade, warehouse e endereço do modelo',
    JSON.stringify(v1[1].slice(0, 4)) === JSON.stringify(['MLB950', 9, 'BRRJ02', 'RQ-0-005-000-00-00']), JSON.stringify(v1[1]));
  check('a aba abre na planilha com o gid da aba', j1[0].href === URL_ABA, j1[0].href);
  await p.locator('#planilhas-list tr[data-id]').nth(0).locator('[data-pl-ver]').click();
  await sleep(200);
  check('o enviado é o mesmo conteúdo de "Ver planilha"', (await p.inputValue('#pv-tsv')) === tsv(v1), await p.inputValue('#pv-tsv'));

  // 2) segundo lote: o envio troca as linhas, e só a planilha mais recente tem "Abrir no Google"
  const t2 = await lote(p, [['mlb960', 4, 'saldo', 'ORIG-A']], 'Ana Silva');
  const e2 = await envios(p);
  const r2 = await linhasPl(p);
  check('segundo lote troca as linhas: cabeçalho e uma linha', e2.length === 2 && e2[1].ops[1].range === 'Baja de RQ!A1:E2' && e2[1].ops[1].values.length === 2, JSON.stringify(e2[1] && e2[1].ops[1].range));
  check('lembrete do segundo lote diz que foi aberta', t2.includes('aberta numa aba nova'), t2);
  check('só a planilha mais recente tem "Abrir no Google"', r2.length === 2 && r2[0].abrir && !r2[1].abrir, JSON.stringify(r2));
  check('todas as planilhas podem ser enviadas de novo', r2.every(r => r.enviar), JSON.stringify(r2));

  // 3) reenviar uma planilha antiga: manda as linhas dela, e ela passa a ser a que está no Google
  await p.locator('#planilhas-list tr[data-id]').nth(1).locator('[data-pl-google]').click();
  await p.waitForFunction(() => /Planilha enviada/.test(document.querySelector('#modal-msg').textContent), null, { timeout: 15000 });
  const t3 = await p.textContent('#modal-msg');
  await fecharAvisos(p);
  await sleep(200);
  const e3 = await envios(p);
  const j3 = await janelas(p);
  const r3 = await linhasPl(p);
  check('reenviar manda as linhas da planilha antiga', e3.length === 3 && JSON.stringify(e3[2].ops[1].values) === JSON.stringify(v1), JSON.stringify(e3[2] && e3[2].ops[1].values));
  check('reenviar abre uma aba nova na planilha', j3.length === 3 && j3[2].url === '' && j3[2].href === URL_ABA, JSON.stringify(j3));
  check('o aviso do reenvio diz que foi aberta', t3.includes('aberta numa aba nova'), t3);
  check('"Abrir no Google" passa para a planilha reenviada', r3.length === 2 && !r3[0].abrir && r3[1].abrir, JSON.stringify(r3));

  // 4) pop-up bloqueado: o lote é salvo e enviado; a planilha fica com "Abrir no Google" para abrir depois
  await p.evaluate(() => { window.__g.bloquear = true; });
  const t4 = await lote(p, [['mlb970', 2, 'saldo', 'ORIG-D']], 'Bruno Costa');
  await p.evaluate(() => { window.__g.bloquear = false; });
  const e4 = await envios(p);
  const r4 = await linhasPl(p);
  check('pop-up bloqueado: o envio acontece mesmo assim', e4.length === 4, String(e4.length));
  check('pop-up bloqueado: o aviso explica e aponta o botão', t4.includes('bloqueou a aba nova') && t4.includes('Abrir no Google'), t4);
  check('pop-up bloqueado: a planilha nova fica com "Abrir no Google"', r4.length === 3 && r4[0].abrir && !r4[1].abrir && !r4[2].abrir, JSON.stringify(r4));

  // 5) erro do Grid (conta não conectada): a aba aberta é fechada; o lote continua salvo
  await p.evaluate(() => { window.__g.falha = new Error('{"error":"google_not_connected"}'); });
  const t5 = await lote(p, [['mlb980', 5, 'saldo', 'ORIG-E']], 'Ana Silva');
  await p.evaluate(() => { window.__g.falha = null; });
  const j5 = await janelas(p);
  const r5 = await linhasPl(p);
  const st5 = await p.textContent('#st-linhas');
  check('erro do Grid: o aviso diz o motivo', t5.includes('Não foi possível enviar ao Google Planilhas') && t5.includes('não está conectado'), t5);
  check('erro do Grid: a aba aberta no clique é fechada', j5[j5.length - 1].fechada === true, JSON.stringify(j5.map(j => j.fechada)));
  check('erro do Grid: a planilha fica na lista, sem "Abrir" e com "Enviar ao Google"', r5.length === 4 && !r5[0].abrir && r5[0].enviar, JSON.stringify(r5));
  check('erro do Grid: as baixas foram salvas mesmo assim', num(st5) === 5, st5);

  // 6) depois do erro, o mesmo botão envia de novo e a planilha vira a atual
  await p.locator('#planilhas-list tr[data-id]').nth(0).locator('[data-pl-google]').click();
  await p.waitForFunction(() => /Planilha enviada/.test(document.querySelector('#modal-msg').textContent), null, { timeout: 15000 });
  await fecharAvisos(p);
  await sleep(200);
  const r6 = await linhasPl(p);
  check('depois do erro, "Enviar ao Google" envia de novo e a planilha vira a atual', r6[0].abrir && !r6[1].abrir, JSON.stringify(r6));
  await b.close();
}

async function parteB() {
  console.log('\nParte B: app sem planilha ligada e sem Grid');
  const { b, p } = await sessao(`file://${ORIGEM}/index.html`, false);
  await cadastrar(p, 'Bruno Costa', 'T1');
  await p.click('[data-tab="baixas"]');
  check('status diz que a planilha Google não está ligada', /não ligada/.test(await p.textContent('#g-status')), await p.textContent('#g-status'));
  const t = await lote(p, [['mlb950', 9, 'sku', 'ORIG-B']], 'Bruno Costa');
  check('o lote é salvo e o aviso diz que a planilha Google não foi ligada',
    t.includes('Planilha gerada') && t.includes('Não foi possível enviar ao Google Planilhas: a planilha Google ainda não foi ligada ao controle'), t);
  check('nenhuma aba é aberta', (await janelas(p)).length === 0);
  const lp = await linhasPl(p);
  check('sem botões do Google na lista', lp.length === 1 && lp.every(r => !r.abrir && !r.enviar), JSON.stringify(lp));
  await b.close();
}

async function parteC() {
  console.log('\nParte C: planilha ligada, mas fora do Grid');
  const { b, p } = await sessao(`file://${COPIA}/index.html`, false);
  await cadastrar(p, 'Bruno Costa', 'T1');
  await p.click('[data-tab="baixas"]');
  check('status diz que o envio só funciona dentro do Grid', /fora do Grid/.test(await p.textContent('#g-status')), await p.textContent('#g-status'));
  const t = await lote(p, [['mlb950', 9, 'sku', 'ORIG-B']], 'Bruno Costa');
  check('o aviso diz que a tela não está dentro do Grid', t.includes('esta tela não está dentro do Grid'), t);
  const lp = await linhasPl(p);
  check('nenhuma aba é aberta e não há botões do Google', (await janelas(p)).length === 0 && lp.every(r => !r.abrir && !r.enviar), JSON.stringify(lp));
  await b.close();
}

(async () => {
  await parteA();
  await parteB();
  await parteC();
  console.log(`\n${total - falhas}/${total} checks passaram`);
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('ERRO', e); process.exit(1); });
