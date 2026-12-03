// Duas pessoas na tela unificada: salvam lotes ao mesmo tempo, editam e apagam, e renomeiam responsável.
const { chromium } = require('playwright');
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
const APP = require('url').pathToFileURL(require('path').resolve(__dirname, '..', 'controle-rq', 'index.html')).href;
const resultados = [];
const check = (nome, cond, extra = '') => { resultados.push(!!cond); console.log((cond ? 'PASS ' : 'FAIL ') + nome + (cond ? '' : '  ' + extra)); };
const servidor = async () => (await (await fetch('http://127.0.0.1:8787/doc/state')).json()).state;

(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], timeout: 60000 });
  const erros = [];
  const abrir = async () => {
    const ctx = await b.newContext({ acceptDownloads: true, viewport: { width: 1000, height: 900 } });
    await ctx.addInitScript(SHIM);
    const p = await ctx.newPage();
    p.on('pageerror', e => erros.push(e.message));
    p.on('dialog', d => d.accept());
    await p.goto(APP);
    await p.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 15000 });
    return p;
  };
  const esperaGravado = p => p.waitForFunction(() => {
    const s = document.querySelector('#sync');
    return !s.classList.contains('busy') && /^(Salvo|Sincronizado|Atualizado)/.test(s.textContent);
  }, null, { timeout: 30000 });
  const linha = async (p, sku, qtd, motivo) => {
    const tr = p.locator('#massa-rows tr').last();
    await tr.locator('[data-m=sku]').fill(sku);
    await tr.locator('[data-m=quantidade]').fill(String(qtd));
    await tr.locator('[data-m=motivo]').selectOption(motivo);
    await tr.locator('[data-m=quantidade]').press('Enter');
  };
  const salvarLote = async (p) => {
    await p.click('#massa-salvar');
    await p.waitForSelector('#modal-sel:not([hidden])', { timeout: 20000 });
    await p.selectOption('#modal-sel', 'Ana Silva');
    await p.click('#modal-ok');
    await sleepN(1500);
    if (await p.isVisible('#modal')) await p.click('#modal-ok');   // só aparece aviso quando alguma linha não entrou
  };

  // A cadastra a responsável e salva o primeiro lote
  const A = await abrir();
  await A.click('[data-tab="resp"]');
  await A.fill('#r-nome', 'Ana Silva');
  await A.fill('#r-login', 'ana.silva');
  await A.click('#formResp button[type=submit]');
  await esperaGravado(A);
  await A.click('[data-tab="baixas"]');
  await A.click('#massa-add');
  await linha(A, 'mlb100', 2, 'saldo');
  await A.locator('#massa-rows tr').last().locator('[data-m=sku]').fill('mlb101');
  await A.locator('#massa-rows tr').last().locator('[data-m=quantidade]').fill('3');
  await A.locator('#massa-rows tr').last().locator('[data-m=motivo]').selectOption('sku');
  await esperaGravado(A);
  await salvarLote(A);
  await esperaGravado(A);
  const s1 = await servidor();
  check('primeiro lote gravado (2 baixas)', s1.baixas.length === 2, JSON.stringify(s1.baixas.map(x => x.sku)));

  // B abre e vê as baixas do primeiro lote
  const B = await abrir();
  const bVe = await B.$$eval('#rows tr[data-id]', t => t.length);
  check('B vê as 2 baixas salvas', bVe === 2, String(bVe));

  // concorrência: A e B salvam lotes ao mesmo tempo (mesma versão de partida)
  await A.click('#massa-add');
  await linha(A, 'mlb102', 1, 'saldo');
  await B.click('#massa-add');
  await linha(B, 'mlb103', 2, 'sku');
  await Promise.all([esperaGravado(A), esperaGravado(B)]);
  await Promise.all([salvarLote(A), salvarLote(B)]);
  await Promise.all([esperaGravado(A), esperaGravado(B)]);
  await sleepN(1000);
  const s2 = await servidor();
  const skus2 = s2.baixas.map(x => x.sku).sort();
  check('salvamentos simultâneos: as 4 baixas estão no Grid', JSON.stringify(skus2) === JSON.stringify(['MLB100', 'MLB101', 'MLB102', 'MLB103']), JSON.stringify(skus2));
  check('nenhuma baixa duplicada na concorrência', new Set(skus2).size === skus2.length, JSON.stringify(skus2));
  check('planilhas: cada baixa aparece em exatamente uma planilha, sem planilha vazia', s2.planilhas.length >= 2 && s2.planilhas.length <= 3 && s2.planilhas.every(p => p.baixas > 0) && s2.planilhas.reduce((s, p) => s + p.baixas, 0) === s2.baixas.length, JSON.stringify(s2.planilhas.map(p => p.baixas)));

  // mesma linha nas duas telas: A e B veem o mesmo rascunho e salvam ao mesmo tempo (caso do MLB102 duplicado)
  await A.click('#massa-add');
  await linha(A, 'mlb104', 4, 'saldo');
  await esperaGravado(A);
  await B.reload();
  await B.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 15000 });
  await B.waitForFunction(() => [...document.querySelectorAll('#massa-rows input[data-m=sku]')].some(i => i.value === 'MLB104'), null, { timeout: 15000 });
  await Promise.all([salvarLote(A), salvarLote(B)]);
  await Promise.all([esperaGravado(A), esperaGravado(B)]);
  await sleepN(1000);
  const s2b = await servidor();
  const n104 = s2b.baixas.filter(x => x.sku === 'MLB104').length;
  check('mesma linha salva pelas duas telas ao mesmo tempo: entra uma vez', n104 === 1, String(n104));
  check('e gera uma só planilha para ela', s2b.planilhas.length - s2.planilhas.length === 1, String(s2b.planilhas.length - s2.planilhas.length));

  // edição de A enquanto B apaga outra baixa
  const linhaA = A.locator('#rows tr').filter({ has: A.locator('input[data-f=sku][value="MLB100"]') });
  await linhaA.locator('[data-f=quantidade]').fill('9');
  await linhaA.locator('[data-f=quantidade]').press('Tab');
  const linhaB = B.locator('#rows tr').filter({ has: B.locator('input[data-f=sku][value="MLB101"]') });
  await linhaB.locator('[data-del]').click();
  await B.click('#modal-ok');
  await Promise.all([esperaGravado(A), esperaGravado(B)]);
  await sleepN(1000);
  const s3 = await servidor();
  const m100 = s3.baixas.find(x => x.sku === 'MLB100');
  check('edição de A (MLB100 = 9) foi gravada', m100 && Number(m100.quantidade) === 9, JSON.stringify(m100));
  check('exclusão de B (MLB101) foi gravada', !s3.baixas.some(x => x.sku === 'MLB101'));

  // A renomeia a responsável: B vê o nome novo nas baixas salvas
  const nomeInp = A.locator('#resp-rows input[data-rf=nome]').first();
  await A.click('[data-tab="resp"]');
  await nomeInp.fill('Ana Souza');
  await nomeInp.press('Tab');
  await esperaGravado(A);
  await sleepN(1000);
  await B.reload();
  await B.waitForFunction(() => /ok|warn/.test(document.querySelector('#sync').className), null, { timeout: 15000 });
  const respsB = await B.$$eval('#rows select[data-f=responsavel]', s => s.map(x => x.value));
  check('B vê o nome renomeado nas baixas salvas', respsB.length > 0 && respsB.every(n => n === 'Ana Souza'), JSON.stringify(respsB));
  const s4 = await servidor();
  check('servidor: baixas com o nome novo', s4.baixas.every(x => x.responsavel === 'Ana Souza'));

  check('nenhum erro de JavaScript', erros.length === 0, erros.join(' | '));
  await b.close();
  console.log(`\n${resultados.filter(Boolean).length}/${resultados.length} checks passaram`);
})().catch(e => { console.error('ERRO NO TESTE', e); process.exit(1); });

function sleepN(ms) { return new Promise(r => setTimeout(r, ms)); }
