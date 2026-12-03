// Testa a base de SKUs no lançamento: ao digitar o SKU aparecem descrição, marca, seller e estoque no BRRJ02;
// ao digitar a quantidade aparece o valor em seguro (unitário e total); o resumo do lote soma só as linhas
// completas; a baixa salva guarda os dados da base. Sem a base (dataset não publicado ou fora do Grid) o
// lançamento segue normal. Usa um Grid simulado (window.Grid.dataset) na prévia local.
// Uso: node test-skus.js   (APP=file:///.../index.html para outro caminho)
const { chromium } = require('playwright');
const APP = process.env.APP || require('url').pathToFileURL(require('path').resolve(__dirname, '..', 'controle-rq', 'index.html')).href;
let total = 0, falhas = 0;
const check = (nome, ok, extra = '') => {
  total++; if (!ok) falhas++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${nome}${!ok && extra ? ' -> ' + extra : ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = s => parseInt(String(s).replace(/\D+/g, ''), 10) || 0;

const BASE = [
  { SKU: 'MLB950', DESCRICAO: 'Fone bluetooth XYZ', MARCA: 'Acme', DOMINIO: 'HEADPHONES', SELLER: 'LOJA ABC', QTD: 25, CUSTO_UNIT_BRL: 12.3, VALOR_TOTAL_BRL: 307.5, ATUALIZADO_EM: '2026-12-03T10:00:00Z' },
  { SKU: 'MLB951', DESCRICAO: 'Cabo USB-C 1m', MARCA: '', DOMINIO: 'CABLES', SELLER: 'LOJA XYZ', QTD: 4, CUSTO_UNIT_BRL: null, VALOR_TOTAL_BRL: null, ATUALIZADO_EM: '2026-12-03T10:00:00Z' }
];

// Grid simulado: o dataset devolve a base (ou erro, se o teste pedir)
function instalarGridBase(cfg) {
  window.__loads = 0;
  window.Grid = {
    configure(o) { window.__docId = o.docId; },
    dataset(nome) {
      window.__datasetNome = nome;
      return {
        load() {
          window.__loads++;
          if (cfg.erro) return Promise.reject({ detail: cfg.erro });
          return Promise.resolve(JSON.parse(JSON.stringify(cfg.base)));
        },
        meta() { return Promise.resolve({}); }
      };
    }
  };
}

async function abrir(browser, cfg) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  p.on('dialog', d => d.accept());
  p.on('pageerror', e => console.log('ERRO DE PAGINA: ' + e.message));
  if (cfg) await p.addInitScript(instalarGridBase, cfg);
  await p.goto(APP + '?usuario=mrfigueiredo');   // prévia fora do Grid: o usuário vem do parâmetro
  await p.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 15000 });
  await p.waitForFunction(() => !/carregando/.test(document.querySelector('#base-status').textContent), null, { timeout: 15000 });
  return { ctx, p };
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
const linha = (p, i) => p.locator('#massa-rows tr').nth(i);

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], timeout: 60000 });
  try {
    // 1) Grid com a base publicada
    const { ctx: cA, p: A } = await abrir(browser, { base: BASE, erro: null });
    const st = await A.textContent('#base-status');
    check('o cabeçalho mostra quantos SKUs a base tem e quando foi atualizada',
      st.includes('Base de SKUs: 2 SKUs') && st.includes('atualizada'), st);
    check('a base é lida ao abrir, uma vez', (await A.evaluate(() => window.__loads)) === 1);
    check('o dataset lido é o da base de SKUs', (await A.evaluate(() => window.__datasetNome)) === 'base_skus_brrj02');

    await cadastrar(A, 'Bruno Costa', 'T1');
    await A.click('[data-tab="baixas"]');
    await A.click('#massa-add');
    await linha(A, 0).locator('[data-m=sku]').fill('mlb950');
    let det = await linha(A, 0).locator('[data-det]').textContent();
    check('digitar o SKU mostra a descrição, a marca, o seller e o estoque no BRRJ02',
      det.includes('Fone bluetooth XYZ') && det.includes('Acme') && det.includes('LOJA ABC') && det.includes('estoque 25 un.'), det);
    check('o detalhe mostra o valor em seguro do estoque', /R\$\s307,50 em seguro/.test(det), det);
    await linha(A, 0).locator('[data-m=quantidade]').fill('3');
    let seg = await linha(A, 0).locator('[data-seg]').textContent();
    check('a quantidade mostra o seguro unitário e o total da linha',
      /R\$\s12,30/.test(seg) && /R\$\s36,90/.test(seg), seg);

    await A.click('#massa-add');
    await linha(A, 1).locator('[data-m=sku]').fill('mlb951');
    await linha(A, 1).locator('[data-m=quantidade]').fill('2');
    det = await linha(A, 1).locator('[data-det]').textContent();
    check('SKU sem marca mostra "sem marca" e não mostra seguro quando o custo não existe',
      det.includes('Cabo USB-C 1m') && det.includes('sem marca') && !det.includes('em seguro'), det);
    check('sem custo, a quantidade não mostra valor em seguro', (await linha(A, 1).locator('[data-seg]').textContent()).trim() === '');

    await A.click('#massa-add');
    await linha(A, 2).locator('[data-m=sku]').fill('mlb999');
    await linha(A, 2).locator('[data-m=quantidade]').fill('1');
    det = await linha(A, 2).locator('[data-det]').textContent();
    check('SKU que não está na base avisa que não tem estoque no BRRJ02', det.includes('SKU não encontrada na base'), det);

    await A.click('#massa-add');
    await linha(A, 3).locator('[data-m=sku]').fill('mlb950');
    await linha(A, 3).locator('[data-m=quantidade]').fill('5');
    seg = await linha(A, 3).locator('[data-seg]').textContent();
    check('a linha incompleta (sem motivo) mostra o seguro, mas não entra no resumo', /R\$\s61,50/.test(seg), seg);

    // motivos: linhas 1 e 2 completas; a 3 e a 4 ficam incompletas (sem motivo)
    await linha(A, 0).locator('[data-m=motivo]').selectOption('saldo');
    await linha(A, 0).locator('[data-m=origemReingresso]').fill('ORIG-B');
    await linha(A, 1).locator('[data-m=motivo]').selectOption('sku');
    await sleep(200);
    const resumo = await A.textContent('#massa-stats');
    check('o resumo soma o seguro só das linhas completas', /2 completas · seguro R\$\s36,90/.test(resumo), resumo);

    // tira as incompletas para poder salvar
    for (const i of [3, 2]) {
      await linha(A, i).locator('[data-mdel]').click();
      await sleep(300);
      await fecharAvisos(A);
    }
    await A.click('#massa-salvar');
    await A.waitForSelector('#modal-sel:not([hidden])', { timeout: 15000 });
    await A.selectOption('#modal-sel', 'Bruno Costa');
    await A.click('#modal-ok');
    await A.waitForFunction(() => /Planilha gerada/.test(document.querySelector('#modal-msg').textContent), null, { timeout: 20000 });
    await fecharAvisos(A);
    await sleep(300);

    const salvas = await A.$$eval('#rows tr[data-id]', trs => trs.map(t => ({
      sku: (t.querySelector('[data-f=sku]') || {}).value || '',
      texto: t.textContent
    })));
    const m950 = salvas.find(x => x.sku === 'MLB950');
    const m951 = salvas.find(x => x.sku === 'MLB951');
    check('as baixas salvas trazem a descrição da base', !!m950 && m950.texto.includes('Fone bluetooth XYZ') && !!m951 && m951.texto.includes('Cabo USB-C 1m'),
      JSON.stringify(salvas.map(x => x.sku)));
    check('a baixa salva mostra o valor em seguro da quantidade', !!m950 && /R\$\s36,90/.test(m950.texto), m950 && m950.texto);
    check('a baixa sem custo não mostra valor em seguro', !!m951 && !/seguro R\$/.test(m951.texto), m951 && m951.texto);
    await cA.close();

    // 2) Grid com a base indisponível (dataset ainda não publicado): o lançamento segue normal
    const { ctx: cB, p: B } = await abrir(browser, { base: [], erro: 'dataset ainda não publicado' });
    const stB = await B.textContent('#base-status');
    check('sem base publicada, o cabeçalho diz o motivo', stB.includes('indisponível') && stB.includes('dataset ainda não publicado'), stB);
    await cadastrar(B, 'Bruno Costa', 'T1');
    await B.click('[data-tab="baixas"]');
    await B.click('#massa-add');
    await linha(B, 0).locator('[data-m=sku]').fill('mlb950');
    det = await linha(B, 0).locator('[data-det]').textContent();
    check('sem base, o SKU mostra o motivo no lugar do detalhe', det.includes('dataset ainda não publicado'), det);
    await linha(B, 0).locator('[data-m=quantidade]').fill('2');
    await linha(B, 0).locator('[data-m=motivo]').selectOption('sku');
    await B.click('#massa-salvar');
    await B.waitForSelector('#modal-sel:not([hidden])', { timeout: 15000 });
    await B.selectOption('#modal-sel', 'Bruno Costa');
    await B.click('#modal-ok');
    await B.waitForFunction(() => /Planilha gerada/.test(document.querySelector('#modal-msg').textContent), null, { timeout: 20000 });
    await fecharAvisos(B);
    check('sem base, o lote é salvo normalmente', (await B.$$eval('#rows tr[data-id]', t => t.length)) === 1);
    await cB.close();

    // 3) prévia fora do Grid (sem window.Grid): o detalhe não aparece e o cabeçalho diz que é só no Grid
    const { ctx: cC, p: C } = await abrir(browser, null);
    check('fora do Grid, o cabeçalho diz que a base é só dentro do Grid', (await C.textContent('#base-status')).includes('disponível só dentro do Grid'));
    await C.click('#massa-add');
    await linha(C, 0).locator('[data-m=sku]').fill('mlb950');
    check('fora do Grid, o SKU não mostra detalhe', (await linha(C, 0).locator('[data-det]').textContent()).trim() === '');
    await cC.close();
  } catch (e) {
    check('execução do teste', false, String(e && e.message || e).split('\n').slice(0, 3).join(' | '));
  } finally {
    await browser.close();
    console.log(`\n${total - falhas}/${total} checks passaram`);
    process.exit(falhas ? 1 : 0);
  }
})();
