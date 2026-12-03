(() => {
  'use strict';

  // ---------- configuração ----------
  const POLL_MS = 10000;   // leitura periódica do Grid (só com a aba visível): 6 req/min por aba
  const SAVE_MS = 1500;    // alterações agrupadas: no máximo ~40 gravações/min por aba (limite do Grid: 60/min)
  const NOTIF_GUARDADAS = 500;   // notificações de reingresso guardadas no Grid (as mais recentes): cada gravação as carrega
  const NOTIF_MOSTRADAS = 100;   // quantas aparecem na lista da aba Reingresso
  const ADMINS = ['mrfigueiredo', 'matccosta'];   // administradores: cadastram e editam responsáveis, limpam reingressos e relatórios
  const POLL_OCULTA_MS = 60000;                   // com a aba oculta, lê o Grid no máximo a cada 60 s (para as notificações do Chrome)
  const TURNOS = ['T1', 'T2', 'T3', 'T4'];
  const CARGOS = ['Operador', 'Conferente', 'Líder', 'Supervisor', 'Coordenador', 'Gerente'];
  const TURNO_CLS = { T1: 't-t1', T2: 't-t2', T3: 't-t3', T4: 't-t4' };

  // Motivos: label = nome curto na tela; nome = texto completo; reason = texto exato do modelo de chamado (Baja de RQ)
  const MOTIVOS = {
    saldo: {
      label: 'Saldo sistêmico',
      nome: 'Saldo Sistêmico Incorreto',
      reason: 'Entrada sistémica mayor que física. Problem ID #13966888'
    },
    sku: {
      label: 'Meli SKU invertida',
      nome: 'Meli SKU Invertida',
      reason: 'Meli SKU Invertida: Cada SKU tiene un EAN diferente. Problem ID #10637539'
    },
    cx: {
      label: 'CX',
      nome: 'CX',
      reason: ''
    }
  };

  // Modelo da planilha de solicitação de baixa (Baja de RQ): só estas colunas; warehouse e endereço são fixos
  const TEMPLATE_HEAD = ['sku', 'quantity', 'warehouse_id', 'address_id', 'reason'];
  const TEMPLATE_LARG = [16, 12, 16, 24, 80];
  const WAREHOUSE_FIXO = 'BRRJ02';
  const RQ_FIXO = 'RQ-0-005-000-00-00';
  const EMAIL_SUPORTE = 'soporteME@mercadolibre.com';
  // Google Planilhas: o lote vai para uma cópia da RQ BASE ligada a este controle no Grid, e a planilha abre numa aba nova.
  // GOOGLE_DOC_ID é o documento do Grid; GOOGLE_SHEET_ID é o trecho do link entre /d/ e /edit; GOOGLE_ABA vazio = primeira aba.
  // Com GOOGLE_SHEET_ID vazio, o envio fica desligado e o app avisa.
  const GOOGLE_DOC_ID = '01M7J64B17CD8HS33DAQG024XC';
  const GOOGLE_SHEET_ID = '';
  const GOOGLE_ABA = '';
  const GOOGLE_ERROS = {
    google_not_connected: 'o Google do controle não está conectado. Peça ao dono do controle para conectar o Google',
    unauthorized: 'você não tem acesso a este controle no Grid',
    google_workspace_api: 'o Google Planilhas recusou a gravação. Tente de novo em instantes'
  };
  // base de SKUs (estoque no BRRJ02 e valor em seguro): dataset publicado no Grid pelo atualizar_base_skus.py
  const BASE_SKU_DATASET = 'base_skus_brrj02';
  const BASE_SKU_MINUTOS = 30;   // a base é lida de novo de tempos em tempos
  let baseSkus = null;           // Map SKU -> detalhe; null enquanto a base não foi lida
  let baseSkusMsg = '';          // o que dizer quando a base não está disponível
  let baseSkusAtualizada = '';   // quando o job publicou a base (ATUALIZADO_EM)

  // ---------- utilidades ----------
  const $ = s => document.querySelector(s);
  const norm = s => String(s ?? '').trim().toLowerCase();
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const hhmm = () => new Date().toTimeString().slice(0, 5);
  const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const fmtBR = iso => { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };
  const uniq = arr => [...new Set(arr.map(v => String(v ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const byNome = (a, b) => a.nome.localeCompare(b.nome, 'pt-BR');
  const hasData = s => !!s && ((Array.isArray(s.baixas) && s.baixas.length > 0) || (Array.isArray(s.responsaveis) && s.responsaveis.length > 0));

  const pad = n => String(n).padStart(2, '0');
  const fmtDataHora = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('pt-BR'); };
  const slug = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'sem-nome';
  const stamp = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
  };

  // ---------- armazenamento: window.GRID.state (compartilhado e ao vivo) ----------
  // Fora do Grid (prévia local) não existe estado compartilhado: usa uma cópia só em memória.
  const preview = !(window.GRID && window.GRID.state);
  let memDoc = { state: {}, updated_at: null };
  const store = preview ? {
    get: () => Promise.resolve(JSON.parse(JSON.stringify(memDoc))),
    set: data => { memDoc = { state: JSON.parse(JSON.stringify(data)), updated_at: new Date().toISOString() }; return Promise.resolve(JSON.parse(JSON.stringify(memDoc))); }
  } : window.GRID.state;

  // ---------- modelo de dados ----------
  // { responsaveis:[{id,nome,turno,cargo,baixa,reingresso}],
  //   baixas:[{id,sku,quantidade,origemReingresso,skuReingresso,responsavel,turno,data,motivo,planilhaId,planilhaArq,reingresso}],
  //   rascunhos:[{id,sku,quantidade,origemReingresso,skuReingresso,motivo,data}],
  //   planilhas:[{id,arquivo,tipo,criadaEm,responsaveis,baixas,compartilhada,compartilhadaEm,linhas,googleEm,googleGid}],
  //   notificacoes:[{id,tipo,planilhaId,arquivo,criadaEm,baixas,unidades,responsaveis}] }
  //   responsável: baixa e reingresso são as funções (cadastro antigo sem a marca vale como responsável por baixa)
  //   baixa: planilhaId = planilha emitida que a registrou como pendente de reingresso (só depois da emissão);
  //          reingresso = null ou {por, data, em}, quando um responsável por reingresso confirma
  //   origemReingresso = texto livre por baixa;  motivo = '' | 'saldo' | 'sku' | 'cx'
  //   semReingresso = true: saldo sistêmico marcado como "não irá fazer reingresso"; a baixa não tem planilhaId, então
  //          não entra na fila de reingresso nem gera notificação (continua na planilha e nas baixas salvas)
  //   warehouse e endereço RQ são fixos (WAREHOUSE_FIXO, RQ_FIXO); campos antigos desses dados ficam guardados, sem uso
  const emptyRoot = () => ({ responsaveis: [], baixas: [], rascunhos: [], planilhas: [], notificacoes: [], preferencias: [] });
  const qtdBaixa = v => Number(v) || 0;
  const qtdRascunho = v => (v === '' || v == null) ? '' : (Number(v) || 0);
  // dados antigos guardavam uma lista de motivos (motivos: [...]); fica só o primeiro
  const motivoDe = r => {
    if (MOTIVOS[r.motivo]) return r.motivo;
    if (Array.isArray(r.motivos) && MOTIVOS[r.motivos[0]]) return r.motivos[0];
    return '';
  };
  const normBaixa = b => ({ ...b, quantidade: qtdBaixa(b.quantidade), origemReingresso: String(b.origemReingresso || ''), motivo: motivoDe(b), motivos: undefined });
  const normRasc = r => ({ ...r, quantidade: qtdRascunho(r.quantidade), origemReingresso: String(r.origemReingresso || ''), motivo: motivoDe(r), motivos: undefined });
  function normRoot(s) {
    s = s || {};
    return {
      responsaveis: Array.isArray(s.responsaveis) ? s.responsaveis.slice() : [],
      baixas: (Array.isArray(s.baixas) ? s.baixas : []).map(normBaixa),
      rascunhos: (Array.isArray(s.rascunhos) ? s.rascunhos : []).map(normRasc),
      planilhas: Array.isArray(s.planilhas) ? s.planilhas.slice() : [],
      notificacoes: Array.isArray(s.notificacoes) ? s.notificacoes.slice() : [],
      preferencias: Array.isArray(s.preferencias) ? s.preferencias.slice() : []
    };
  }
  // Cada alteração local é uma operação. Ao gravar, as operações são reaplicadas sobre o estado do Grid,
  // então a gravação de outra pessoa não apaga as nossas (e vice-versa).
  function applyOps(base, ops) {
    let r = normRoot(base);
    for (const op of ops) {
      if (op.t === 'replace') { r = normRoot(op.root); continue; }
      const list = r[op.c];
      const i = list.findIndex(x => x.id === (op.t === 'add' ? op.rec.id : op.id));
      if (op.t === 'add') {
        if (i >= 0) list[i] = { ...op.rec };
        else if (op.c === 'rascunhos') list.push({ ...op.rec });
        else list.unshift({ ...op.rec });
        if (op.c === 'notificacoes' && list.length > NOTIF_GUARDADAS) list.length = NOTIF_GUARDADAS;
      }
      else if (op.t === 'set' && i >= 0) list[i] = { ...list[i], ...op.patch };
      else if (op.t === 'del' && i >= 0) list.splice(i, 1);
    }
    return r;
  }

  // ---------- estado ----------
  let serverRoot = emptyRoot(), serverAt = null, loaded = false; // último estado confirmado pelo Grid
  let pending = [], view = emptyRoot();                          // alterações ainda não gravadas e o que aparece na tela
  let timer = null, inFlight = false, needRender = false;
  const F = { de: '', ate: '', turno: '', sku: '', origem: '', nome: '' };

  const findResp = nome => { const n = norm(nome); return n ? view.responsaveis.find(r => norm(r.nome) === n) : undefined; };
  const turnoOf = b => { const r = findResp(b.responsavel); return r ? r.turno : (b.turno || ''); };
  // funções do responsável (cadastro antigo, sem a marca, continua como responsável por baixa)
  const podeBaixa = r => r.baixa !== false;
  const podeReingresso = r => r.reingresso === true;
  // a baixa entra na fila de reingresso quando a planilha do lote é emitida; sai quando é confirmada
  const confirmadoReingresso = b => !!(b.reingresso && b.reingresso.por);
  const pendenteReingresso = b => !!b.planilhaId && !confirmadoReingresso(b);

  // ---------- quem está usando: identificado pelo Grid (/api/v1/me), sem pedir login ----------
  // administradores são os de ADMINS; quem está no cadastro com a função de baixa e/ou reingresso faz isso;
  // os demais são visualizadores: veem o controle e não mudam nada
  let usuario = null;        // login de quem está no Grid; null se o Grid não identificou
  let identificado = false;  // a identificação já terminou, com ou sem resultado
  const souAdmin = () => !!usuario && ADMINS.includes(usuario);
  const meuResp = () => (usuario ? view.responsaveis.find(r => norm(r.usuario) === usuario) : undefined);
  const podeLancarBaixa = () => souAdmin() || !!(meuResp() && podeBaixa(meuResp()));
  const podeConfirmarReingresso = () => souAdmin() || !!(meuResp() && podeReingresso(meuResp()));
  // administradores editam tudo; os outros só lançam baixa ou confirmam reingresso, conforme o cadastro de cada um
  function aplicarPermissoes() {
    const adm = souAdmin(), lanca = podeLancarBaixa(), confirma = podeConfirmarReingresso();
    const trava = (sel, ok) => document.querySelectorAll(sel).forEach(el => { el.disabled = !ok; });
    trava('#formResp input, #formResp select, #formResp button, #resp-rows input, #resp-rows select, #resp-rows button', adm);
    trava('#massa-add, #massa-limpar, #massa-salvar, #massa-rows input, #massa-rows select, #massa-rows button', lanca);
    trava('#rows input, #rows select, #rows button, #btn-limpar, #btn-importar, #rel-apagar, #reing-limpar', adm);
    trava('[data-pl-excluir]', adm);
    trava('[data-pl-toggle]', lanca);
    trava('#reing-rows [data-rconf], #reing-rows [data-rdesf], #reing-rows [data-rr]', confirma);
    trava('#notif-pref', !!usuario);
    trava('[data-pl-google]', lanca);   // enviar ao Google grava na planilha: só quem lança baixa
    trava('#notif-limpar', adm);   // limpar notificações de reingresso: só administradores
    $('#resp-aviso').hidden = adm;
    document.querySelector('[data-tab="resp"]').hidden = !adm;   // cadastro de responsáveis: só administradores
  }
  // papel de quem está usando: administrador, responsável por baixa e/ou reingresso, ou visualizador
  function papel() {
    if (souAdmin()) return 'administrador';
    const r = meuResp();
    if (!r) return 'visualizador';   // ainda não está no cadastro
    const funcoes = [podeBaixa(r) ? 'baixa' : '', podeReingresso(r) ? 'reingresso' : ''].filter(Boolean);
    return funcoes.length ? `responsável por ${funcoes.join(' e ')}` : 'visualizador';
  }
  function renderQuem() {
    const el = $('#quem');
    if (!identificado) { el.textContent = 'Identificando…'; el.className = 'quem'; return; }
    if (!usuario) { el.textContent = 'Sem identificação · visualizador'; el.className = 'quem err'; return; }
    el.textContent = `Você: ${usuario} · ${papel()}`;
    el.className = 'quem';
  }
  // identificação automática: o login de quem está no Grid (/api/v1/me); na prévia fora do Grid, ?usuario= para testar
  async function identificarUsuario() {
    if (preview) return norm(new URLSearchParams(window.location.search).get('usuario') || '') || null;
    try {
      const r = await fetch('/api/v1/me', { credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) return null;
      const d = await r.json();
      if (!d || d.is_public === true) return null;   // identidade pública não é um usuário do controle
      const campo = [d.ldap, d.caller_id, d.username, d.login, d.user].find(v => typeof v === 'string' && v.trim());
      return campo ? norm(String(campo).split('@')[0]) : null;
    } catch (err) { return null; }
  }
  async function identificar() {
    usuario = await Promise.race([identificarUsuario(), sleep(6000).then(() => null)]);
    identificado = true;
    banner(textoBanner());
    renderAll();
  }
  // aviso no topo: a prévia fora do Grid, ou quem o Grid não identificou (o controle fica só para visualização)
  function textoBanner() {
    if (preview) return 'Prévia fora do Grid: as alterações não são salvas. Abra o documento no Grid para usar de verdade.';
    if (identificado && !usuario) return 'Não consegui identificar você no Grid: o controle está só para visualização.';
    return '';
  }
  // só um campo de edição segura o redesenho (um botão com o foco não precisa disso)
  const gridFocused = () => { const ae = document.activeElement; return !!(ae && ae.matches && ae.matches('input,select,textarea') && ae.closest('#rows,#resp-rows,#massa-rows,#reing-rows')); };

  // campos que faltam para a linha virar uma baixa do chamado
  function faltas(r) {
    const f = [];
    if (!r.sku) f.push('SKU');
    if (!(Number(r.quantidade) > 0)) f.push('quantidade');
    if (!MOTIVOS[r.motivo]) f.push('motivo');
    return f;
  }
  const completa = r => faltas(r).length === 0;
  // linha sem nada digitado: origem de reingresso e data podem vir copiados da linha anterior
  const vazia = r => !r.sku && !(Number(r.quantidade) > 0) && !r.motivo && !r.skuReingresso;

  // ---------- status, avisos e diálogos ----------
  function setStatus(txt, cls) { const el = $('#sync'); el.textContent = txt; el.className = 'sync ' + (cls || ''); }
  function banner(msg) { const el = $('#banner'); el.textContent = msg || ''; el.hidden = !msg; }

  // diálogos próprios: as janelas nativas do navegador são bloqueadas dentro do iframe do Grid
  function dialog(msg, ok, cancel, danger) {
    return new Promise(resolve => {
      const m = $('#modal'), okB = $('#modal-ok'), noB = $('#modal-no'), sel = $('#modal-sel');
      $('#modal-msg').textContent = msg;
      sel.hidden = true;
      okB.textContent = ok;
      okB.className = danger ? 'btn-danger-solid' : 'btn-add';
      noB.hidden = !cancel;
      noB.textContent = cancel || '';
      m.hidden = false;
      okB.focus();
      const done = v => { m.hidden = true; okB.onclick = noB.onclick = m.onkeydown = null; resolve(v); };
      okB.onclick = () => done(true);
      noB.onclick = () => done(false);
      m.onkeydown = e => { if (e.key === 'Escape' && cancel) done(false); };
    });
  }
  const confirmar = (msg, ok, danger = false) => dialog(msg, ok, 'Cancelar', danger);
  const avisar = msg => dialog(msg, 'Entendi', null, false);
  // escolha de uma opção da lista (ex.: responsável do lote); devolve o valor ou null
  function escolher(msg, opcoes, ok) {
    return new Promise(resolve => {
      const m = $('#modal'), okB = $('#modal-ok'), noB = $('#modal-no'), sel = $('#modal-sel');
      $('#modal-msg').textContent = msg;
      sel.innerHTML = opcoes.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
      sel.hidden = false;
      okB.textContent = ok;
      okB.className = 'btn-add';
      noB.hidden = false;
      noB.textContent = 'Cancelar';
      m.hidden = false;
      sel.focus();
      const done = v => { m.hidden = true; sel.hidden = true; okB.onclick = noB.onclick = m.onkeydown = null; resolve(v); };
      okB.onclick = () => done(sel.value);
      noB.onclick = () => done(null);
      m.onkeydown = e => { if (e.key === 'Escape') done(null); };
    });
  }

  // ---------- sincronização com o Grid ----------
  function takeServer(res) {
    serverRoot = normRoot(res.state);
    serverAt = res.updated_at || null;
    loaded = true;
    view = applyOps(serverRoot, pending);
  }
  // leitura periódica: ignora uma resposta mais antiga do que a que já temos
  function adoptIfNewer(res) {
    const novo = Date.parse(res.updated_at), atual = Date.parse(serverAt);
    if (serverAt && !isNaN(novo) && !isNaN(atual) && novo < atual) return false;
    takeServer(res);
    return true;
  }
  function scheduleFlush(ms) { if (!timer) timer = setTimeout(() => { timer = null; flush(); }, ms); }
  function flushNow() { if (timer) { clearTimeout(timer); timer = null; } flush(); }
  function commit(ops) {
    pending.push(...ops);
    view = applyOps(serverRoot, pending);
    renderSoon();
    setStatus(loaded ? 'Salvando…' : 'Carregando…', 'busy');
    scheduleFlush(SAVE_MS);
  }

  async function flush() {
    if (!loaded || !pending.length) return;     // nunca grava antes de ler o estado do Grid
    if (inFlight) { scheduleFlush(300); return; }
    inFlight = true;
    const n = pending.length;
    const next = applyOps(serverRoot, pending.slice(0, n));
    try {
      const res = serverAt ? await store.set(next, serverAt) : await store.set(next);
      serverRoot = next;
      serverAt = res.updated_at || serverAt;
      pending.splice(0, n);
      view = applyOps(serverRoot, pending);
      if (pending.length) { setStatus('Salvando…', 'busy'); scheduleFlush(SAVE_MS); }
      else setStatus(preview ? 'Prévia · não salvo fora do Grid' : `Salvo · ${hhmm()}`, preview ? 'warn' : 'ok');
      renderSoon();
    } catch (err) {
      if (err && err.error === 'state_conflict') {
        // outra pessoa gravou antes: pega o estado atual e refaz as nossas alterações por cima
        try {
          takeServer(await store.get());
          renderSoon();
          setStatus('Atualizado por outra pessoa · reaplicando…', 'warn');
          scheduleFlush(0);
        } catch (e) {
          setStatus('Sem conexão com o Grid — alterações mantidas nesta tela', 'err');
          scheduleFlush(5000);
        }
      } else {
        setStatus('Sem conexão com o Grid — tentando de novo…', 'err');
        scheduleFlush(5000);
      }
    } finally {
      inFlight = false;
    }
  }

  let ultimaLeitura = 0;
  async function poll() {
    if (preview || !loaded || inFlight) return;
    // com a aba oculta, lê o Grid só de vez em quando (para as notificações do Chrome, sem passar do limite)
    if (document.hidden && Date.now() - ultimaLeitura < POLL_OCULTA_MS) return;
    ultimaLeitura = Date.now();
    try {
      const res = await store.get();
      if (res.updated_at !== serverAt) {
        if (adoptIfNewer(res)) { if (!pending.length) setStatus(`Atualizado · ${hhmm()}`, 'ok'); renderSoon(); }
      } else if (!pending.length) {
        setStatus(`Sincronizado · ${hhmm()}`, 'ok');
      }
    } catch (e) {
      setStatus('Sem conexão com o Grid — exibindo a última cópia', 'err');
    }
  }

  async function load() {
    let res = await store.get();
    // um documento novo pode voltar vazio por um instante: tenta mais duas vezes antes de aceitar
    for (let i = 0; i < 2 && !hasData(res.state); i++) { await sleep(700); res = await store.get(); }
    takeServer(res);
    view.notificacoes.forEach(n => notificadas.add(n.id));   // o que já existia ao abrir não gera notificação
    baseLida = true;
    banner(textoBanner());
    renderAll();
    setStatus(preview ? 'Prévia · não salvo fora do Grid' : `Sincronizado · ${hhmm()}`, preview ? 'warn' : 'ok');
    if (pending.length) scheduleFlush(0);
  }
  async function loadWithRetry() {
    try { await load(); }
    catch (err) {
      setStatus('Não foi possível ler o Grid — nada será gravado até a conexão voltar', 'err');
      banner('Sem leitura do Grid. Tentando de novo em instantes…');
      setTimeout(loadWithRetry, 3000);
    }
  }

  // ---------- abas ----------
  function showTab(t, focus = true) {
    if (t === 'resp' && !souAdmin()) t = 'baixas';   // cadastro de responsáveis: só administradores
    document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
    $('#tab-baixas').hidden = t !== 'baixas';
    $('#tab-reingresso').hidden = t !== 'reingresso';
    $('#tab-relatorio').hidden = t !== 'relatorio';
    $('#tab-resp').hidden = t !== 'resp';
    if (focus) { const alvo = { baixas: '#massa-add', reingresso: '#reing-filtro', resp: '#r-nome' }[t]; $(alvo)?.focus(); }
  }
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

  // ---------- render ----------
  // Não redesenha a grid enquanto alguém edita uma célula (o foco se perderia).
  function renderSoon() {
    if (gridFocused()) { needRender = true; updateStats(); updateMassaStats(); return; }
    renderAll();
  }
  document.addEventListener('focusout', () => setTimeout(() => { if (needRender && !gridFocused()) renderAll(); }, 0));

  function renderAll() {
    needRender = false;
    refreshSelects();
    renderResp();
    renderBaixas();
    renderMassa();
    renderRelatorio();
    renderPlanilhas();
    renderReingresso();
    renderAviso();
    renderQuem();
    renderChrome();
    aplicarPermissoes();
  }

  function setOptions(sel, html, value) {
    if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
    if (value !== undefined && [...sel.options].some(o => o.value === value)) sel.value = value;
  }
  function refreshSelects() {
    const origens = uniq(view.baixas.map(b => b.origemReingresso));
    const nomes = uniq([...view.responsaveis.map(r => r.nome), ...view.baixas.map(b => b.responsavel)]);
    setOptions($('#f-origem'), '<option value="">Todos</option>' + origens.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join(''), F.origem);
    setOptions($('#f-nome'), '<option value="">Todos</option>' + nomes.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join(''), F.nome);
    $('#dl-origem').innerHTML = origens.map(v => `<option value="${esc(v)}">`).join('');
    F.origem = $('#f-origem').value;
    F.nome = $('#f-nome').value;
  }

  function renderResp() {
    const list = view.responsaveis.slice().sort(byNome);
    $('#resp-rows').innerHTML = list.length ? list.map(r => {
      const opts = (!r.turno || TURNOS.includes(r.turno)) ? TURNOS : [...TURNOS, r.turno];
      return `
        <tr data-id="${esc(r.id)}">
          <td><input data-rf="nome" value="${esc(r.nome)}"></td>
          <td><select data-rf="turno">${opts.map(t => `<option ${t === r.turno ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></td>
          <td><input data-rf="cargo" list="dl-cargo" value="${esc(r.cargo)}"></td>
          <td><input data-rf="login" class="${r.usuario ? '' : 'semlogin'}" value="${esc(r.usuario || '')}" placeholder="login"></td>
          <td class="chk"><input type="checkbox" data-rf="baixa" title="Responsável por baixa" ${podeBaixa(r) ? 'checked' : ''}></td>
          <td class="chk"><input type="checkbox" data-rf="reingresso" title="Responsável por reingresso" ${podeReingresso(r) ? 'checked' : ''}></td>
          <td class="actions"><button class="btn-danger" data-rdel title="Remover">✕</button></td>
        </tr>`;
    }).join('')
      : '<tr><td colspan="7" class="empty">Nenhum responsável cadastrado ainda.</td></tr>';
    const semLogin = list.filter(r => !r.usuario).length;
    $('#st-resp').textContent = `${list.length} ${list.length === 1 ? 'responsável' : 'responsáveis'}${semLogin ? ` · ${semLogin} sem login` : ''}`;
  }

  function turnoHTML(t) { return t ? `<span class="turno ${TURNO_CLS[t] || 't-none'}">${esc(t)}</span>` : '<span class="turno t-none">—</span>'; }
  function respOpts(sel) {
    const nomes = view.responsaveis.filter(podeBaixa).slice().sort(byNome).map(r => r.nome);
    if (sel && !nomes.some(n => norm(n) === norm(sel))) nomes.unshift(sel);
    return nomes.map(n => `<option ${n === sel ? 'selected' : ''}>${esc(n)}</option>`).join('');
  }
  function motivoSelect(atual, attrs) {
    const opts = [['', '— motivo —'], ...Object.keys(MOTIVOS).map(k => [k, MOTIVOS[k].label])];
    return `<select ${attrs}>${opts.map(([v, t]) => `<option value="${v}" ${v === (atual || '') ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  }
  // ---------- base de SKUs: detalhe da SKU e valor em seguro (dataset do Grid) ----------
  const skuKey = s => String(s ?? '').trim().toUpperCase();
  const brl = v => (v == null || isNaN(v)) ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const detalheDe = sku => (baseSkus && skuKey(sku) ? (baseSkus.get(skuKey(sku)) || null) : null);
  // o que aparece sob o SKU no lançamento: descrição, marca, seller, estoque no BRRJ02 e seguro do estoque
  function detalheSkuHTML(sku) {
    if (!skuKey(sku)) return '';
    if (!baseSkus) return (window.Grid && baseSkusMsg) ? `<span>${esc(baseSkusMsg)}</span>` : '';
    const d = detalheDe(sku);
    if (!d) return '<span class="pend-txt">SKU não encontrada na base (sem estoque no BRRJ02 na última atualização)</span>';
    const seguro = d.valorTotal != null ? ` · ${esc(brl(d.valorTotal))} em seguro` : '';
    return `<span title="${esc(d.descricao)}">${esc(d.descricao || 'sem descrição')}</span><br>`
      + `<span>${esc(d.marca || 'sem marca')} · ${esc(d.seller || 'sem seller')} · estoque ${esc(d.estoque)} un.${seguro}</span>`;
  }
  // valor em seguro da linha: unitário e unitário × quantidade lançada
  function seguroLinhaHTML(sku, qtd) {
    const d = detalheDe(sku);
    if (!d || d.custoUnit == null) return '';
    const q = Number(qtd) || 0;
    return q
      ? `seguro ${esc(brl(d.custoUnit))} × ${esc(q)} = <strong>${esc(brl(d.custoUnit * q))}</strong>`
      : `seguro ${esc(brl(d.custoUnit))} por unidade`;
  }
  // dados da base guardados na baixa no momento do salvamento (ficam mesmo que a base mude depois)
  function snapshotSku(sku) {
    const d = detalheDe(sku);
    return {
      descricaoSku: d ? d.descricao : '', marcaSku: d ? d.marca : '', sellerSku: d ? d.seller : '',
      seguroUnit: d && d.custoUnit != null ? d.custoUnit : null
    };
  }
  // atualiza o detalhe e o seguro de uma linha da lançamento sem redesenhar a tabela (o foco continua no campo)
  function atualizarDetalheLinha(tr) {
    const sku = tr.querySelector('[data-m="sku"]')?.value;
    const qtd = tr.querySelector('[data-m="quantidade"]')?.value;
    const det = tr.querySelector('[data-det]'), seg = tr.querySelector('[data-seg]');
    if (det) det.innerHTML = detalheSkuHTML(sku);
    if (seg) seg.innerHTML = seguroLinhaHTML(sku, qtd);
  }
  function atualizarBaseStatus() {
    const el = $('#base-status');
    if (!el) return;
    if (!baseSkus) { el.textContent = `Base de SKUs: ${baseSkusMsg || 'carregando…'}`; return; }
    const quando = baseSkusAtualizada ? ` · atualizada ${fmtDataHora(baseSkusAtualizada)}` : '';
    el.textContent = `Base de SKUs: ${baseSkus.size} SKUs${quando}${baseSkusMsg ? ` · ${baseSkusMsg}` : ''}`;
  }
  // lê a base publicada no Grid; se ela não estiver disponível, o lançamento segue sem o detalhe
  async function carregarBaseSkus() {
    if (!window.Grid || !window.Grid.dataset) {
      baseSkusMsg = 'disponível só dentro do Grid';
      atualizarBaseStatus();
      return;
    }
    try {
      window.Grid.configure({ docId: GOOGLE_DOC_ID });
      const linhas = await window.Grid.dataset(BASE_SKU_DATASET).load();
      if (!Array.isArray(linhas)) throw new Error('formato da base não reconhecido');
      const mapa = new Map();
      for (const l of linhas) {
        const sku = skuKey(l.SKU);
        if (!sku) continue;
        mapa.set(sku, {
          descricao: l.DESCRICAO || '', marca: l.MARCA || '', seller: l.SELLER || '', dominio: l.DOMINIO || '',
          estoque: Number(l.QTD) || 0,
          custoUnit: l.CUSTO_UNIT_BRL == null ? null : Number(l.CUSTO_UNIT_BRL),
          valorTotal: l.VALOR_TOTAL_BRL == null ? null : Number(l.VALOR_TOTAL_BRL)
        });
      }
      baseSkus = mapa;
      baseSkusAtualizada = linhas.length ? (linhas[0].ATUALIZADO_EM || '') : '';
      baseSkusMsg = '';
    } catch (err) {
      // a última base lida continua valendo; o aviso diz o motivo
      const motivo = (err && (err.detail || err.message)) || 'falha ao ler';
      baseSkusMsg = `${baseSkus ? 'não consegui atualizar' : 'indisponível'} (${motivo})`;
    }
    atualizarBaseStatus();
    renderSoon();
  }
  function rowHTML(b) {
    return `
      <td><input data-f="sku" class="sku" value="${esc(b.sku)}"><div class="sku-det" title="${esc(b.descricaoSku || '')}">${esc(b.descricaoSku || '')}</div></td>
      <td><input data-f="quantidade" type="number" min="1" step="1" value="${esc(b.quantidade)}">${b.seguroUnit != null ? `<div class="sku-det">seguro ${esc(brl(b.seguroUnit))} × ${esc(b.quantidade)} = <strong>${esc(brl(b.seguroUnit * (Number(b.quantidade) || 0)))}</strong></div>` : ''}</td>
      <td><input data-f="origemReingresso" list="dl-origem" value="${esc(b.origemReingresso)}"></td>
      <td><select data-f="responsavel">${respOpts(b.responsavel)}</select></td>
      <td data-turno>${turnoHTML(turnoOf(b))}</td>
      <td>${motivoSelect(b.motivo, 'data-f="motivo"')}${b.semReingresso ? ' <span class="pill">Não faz reingresso</span>' : ''}</td>
      <td><input data-f="skuReingresso" class="sku" value="${esc(b.skuReingresso)}"></td>
      <td><input data-f="data" type="date" value="${esc(b.data)}"></td>
      <td class="actions"><button class="btn-danger" data-del title="Remover">✕</button></td>`;
  }
  function matches(b) {
    if (F.de && b.data < F.de) return false;
    if (F.ate && b.data > F.ate) return false;
    if (F.turno && turnoOf(b) !== F.turno) return false;
    if (F.sku && !String(b.sku).toLowerCase().includes(F.sku)) return false;
    if (F.origem && norm(b.origemReingresso) !== norm(F.origem)) return false;
    if (F.nome && norm(b.responsavel) !== norm(F.nome)) return false;
    return true;
  }
  function renderBaixas(flashId) {
    const list = view.baixas.filter(matches);
    const tb = $('#rows');
    if (!list.length) {
      tb.innerHTML = `<tr><td colspan="9" class="empty">${view.baixas.length ? 'Nenhuma baixa corresponde aos filtros.'
        : 'Nenhuma baixa salva ainda. Lance as baixas no bloco de cima e clique em Salvar.'}</td></tr>`;
    } else {
      const frag = document.createDocumentFragment();
      list.forEach(b => {
        const tr = document.createElement('tr');
        tr.dataset.id = b.id;
        if (b.id === flashId) tr.classList.add('flash');
        tr.innerHTML = rowHTML(b);
        frag.appendChild(tr);
      });
      tb.replaceChildren(frag);
    }
    updateStats();
    aplicarPermissoes();
  }
  function updateStats() {
    const list = view.baixas.filter(matches);
    const units = list.reduce((s, x) => s + (Number(x.quantidade) || 0), 0);
    const filtrado = list.length !== view.baixas.length;
    $('#st-linhas').textContent = `${list.length} ${list.length === 1 ? 'baixa' : 'baixas'}${filtrado ? ` de ${view.baixas.length}` : ''}`;
    $('#st-qtd').textContent = `${units} ${units === 1 ? 'unidade' : 'unidades'}`;
  }

  // ---------- lançamento em grade (rascunho guardado no Grid) ----------
  function novaLinha(ref) {
    return {
      id: uid(), sku: '', quantidade: '', origemReingresso: ref ? ref.origemReingresso : '',
      skuReingresso: '', motivo: '', semReingresso: false, data: (ref && ref.data) || todayISO()
    };
  }
  function renderMassa(focusId) {
    const tb = $('#massa-rows');
    const rows = view.rascunhos;
    tb.innerHTML = rows.length ? rows.map((r, i) => `
      <tr data-id="${esc(r.id)}">
        <td class="idx">${i + 1}</td>
        <td><input data-m="sku" class="sku" value="${esc(r.sku)}" autocomplete="off"><div class="sku-det" data-det>${detalheSkuHTML(r.sku)}</div></td>
        <td><input data-m="quantidade" type="number" min="1" step="1" value="${esc(r.quantidade)}"><div class="sku-det" data-seg>${seguroLinhaHTML(r.sku, r.quantidade)}</div></td>
        <td><input data-m="origemReingresso" list="dl-origem" value="${esc(r.origemReingresso)}" autocomplete="off"></td>
        <td>${motivoSelect(r.motivo, 'data-m="motivo"')}<label class="sem-reing" ${r.motivo === 'saldo' ? '' : 'hidden'}><input type="checkbox" data-m="semReingresso" ${r.semReingresso ? 'checked' : ''}> Não irá fazer reingresso</label></td>
        <td><input data-m="skuReingresso" class="sku" value="${esc(r.skuReingresso)}" autocomplete="off"></td>
        <td><input data-m="data" type="date" value="${esc(r.data)}"></td>
        <td class="actions"><button class="btn-danger" data-mdel title="Remover linha">✕</button></td>
      </tr>`).join('')
      : '<tr><td colspan="8" class="empty">Nenhuma linha. Clique em "+ Linha" para começar.</td></tr>';
    if (focusId) tb.querySelector(`tr[data-id="${focusId}"] [data-m="sku"]`)?.focus();
    updateMassaStats();
  }
  function updateMassaStats() {
    const linhas = view.rascunhos;
    const completas = linhas.filter(completa);
    const seguro = completas.reduce((s, r) => { const d = detalheDe(r.sku); return d && d.custoUnit != null ? s + d.custoUnit * (Number(r.quantidade) || 0) : s; }, 0);
    $('#massa-stats').textContent = `${linhas.length} ${linhas.length === 1 ? 'linha' : 'linhas'} · ${completas.length} completa${completas.length === 1 ? '' : 's'}${seguro ? ` · seguro ${brl(seguro)}` : ''}`;
  }

  // ---------- relatório: quanto cada responsável fez, origem com mais reingressos e resumo por turno ----------
  const R = { de: '', ate: '', turno: '' };
  const ABERTOS = new Set();   // responsáveis com o detalhe aberto (mantido entre os redesenhos)
  const ORIGEM_VAZIA = '(sem origem)';
  const casaRelatorio = b => (!R.de || b.data >= R.de) && (!R.ate || b.data <= R.ate) && (!R.turno || turnoOf(b) === R.turno);
  const ordemTurno = t => (TURNOS.indexOf(t) >= 0 ? TURNOS.indexOf(t) : TURNOS.length);
  const numPt = (v, casas) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
  const pctDe = (parte, total) => (total ? Math.round(parte / total * 100) : 0);
  // origens de reingresso: reingressos (baixas), unidades, responsáveis e SKUs distintos; a de mais unidades vem primeiro
  function rankingOrigens(lista) {
    const m = new Map();
    lista.forEach(b => {
      const txt = String(b.origemReingresso || '').trim();
      const k = norm(txt);
      if (!m.has(k)) m.set(k, { origem: txt || ORIGEM_VAZIA, vazia: !txt, n: 0, un: 0, resp: new Set(), skus: new Set() });
      const g = m.get(k);
      g.n += 1;
      g.un += Number(b.quantidade) || 0;
      g.resp.add(norm(b.responsavel));
      g.skus.add(norm(b.sku));
    });
    return [...m.values()]
      .map(g => ({ origem: g.origem, vazia: g.vazia, n: g.n, un: g.un, resp: g.resp.size, skus: g.skus.size }))
      .sort((a, b) => (a.vazia - b.vazia) || (b.un - a.un) || (b.n - a.n) || a.origem.localeCompare(b.origem, 'pt-BR'));
  }
  function renderRelatorio() {
    const lista = view.baixas.filter(casaRelatorio);
    const soma = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
    const unidades = b => Number(b.quantidade) || 0;
    const totN = lista.length;
    const totUn = soma(lista, unidades);
    // quem entra: cadastrados (no turno deles, mesmo sem baixa) e quem aparece nas baixas sem cadastro (no turno da baixa)
    const pessoas = new Map();
    view.responsaveis.forEach(r => pessoas.set(norm(r.nome), { nome: r.nome, cargo: r.cargo || '', turno: TURNOS.includes(r.turno) ? r.turno : '' }));
    lista.forEach(b => {
      const k = norm(b.responsavel);
      if (k && !pessoas.has(k)) pessoas.set(k, { nome: b.responsavel, cargo: '', turno: TURNOS.includes(b.turno) ? b.turno : '' });
    });
    const pes = [...pessoas.values()]
      .filter(p => !R.turno || p.turno === R.turno)
      .map(p => {
        const mine = lista.filter(b => norm(b.responsavel) === norm(p.nome));
        const datas = mine.map(b => b.data).filter(Boolean).sort();
        return {
          ...p,
          n: mine.length,
          un: soma(mine, unidades),
          saldo: mine.filter(b => b.motivo === 'saldo').length,
          sku: mine.filter(b => b.motivo === 'sku').length,
          cx: mine.filter(b => b.motivo === 'cx').length,
          ultima: datas[datas.length - 1] || '',
          itens: mine.slice().sort((a, b) => String(b.data).localeCompare(String(a.data)) || String(a.sku).localeCompare(String(b.sku)))
        };
      })
      .sort((a, b) => b.un - a.un || ordemTurno(a.turno) - ordemTurno(b.turno) || a.nome.localeCompare(b.nome, 'pt-BR'));
    let pos = 0;
    pes.forEach(p => { p.pos = p.n ? ++pos : null; });
    const detalhe = p => p.itens.map(b => `<div>${esc(b.sku)} · ${esc(b.quantidade)} un. · ${esc(MOTIVOS[b.motivo] ? MOTIVOS[b.motivo].label : 'sem motivo')} · origem: ${esc(String(b.origemReingresso || '').trim() || '—')} · SKU reingresso: ${esc(b.skuReingresso || '—')} · ${esc(b.data ? fmtBR(b.data) : '—')}</div>`).join('');
    const linhaResp = p => {
      const pct = pctDe(p.un, totUn);
      const aberto = p.n > 0 && ABERTOS.has(norm(p.nome));
      return `
        <tr class="resumo${p.n ? '' : ' zero'}${aberto ? ' aberto' : ''}" data-nome="${esc(p.nome)}">
          <td class="idx">${p.pos || '—'}</td>
          <td><strong>${esc(p.nome)}</strong></td>
          <td>${turnoHTML(p.turno)}</td>
          <td>${esc(p.cargo || '—')}</td>
          <td class="num">${p.n}</td>
          <td><div class="barra"><span class="bar-track"><i data-pct="${pct}"></i></span><b>${p.un}</b></div></td>
          <td class="num">${p.n ? pct + '%' : '—'}</td>
          <td class="num">${p.n ? numPt(p.un / p.n, 1) : '—'}</td>
          <td class="num">${p.saldo}</td>
          <td class="num">${p.sku}</td>
          <td class="num">${p.cx}</td>
          <td>${p.ultima ? esc(fmtBR(p.ultima)) : '—'}</td>
        </tr>${p.n ? `
        <tr class="det"${aberto ? '' : ' hidden'}><td colspan="12">${detalhe(p)}</td></tr>` : ''}`;
    };
    $('#rel-resp-rows').innerHTML = pes.length ? pes.map(linhaResp).join('') + `
        <tr class="total">
          <td></td><td>Total</td><td></td><td></td>
          <td class="num">${totN}</td>
          <td><b>${totUn}</b> un.</td>
          <td class="num">${totUn ? '100%' : '—'}</td>
          <td class="num">${totN ? numPt(totUn / totN, 1) : '—'}</td>
          <td class="num">${lista.filter(b => b.motivo === 'saldo').length}</td>
          <td class="num">${lista.filter(b => b.motivo === 'sku').length}</td>
          <td class="num">${lista.filter(b => b.motivo === 'cx').length}</td>
          <td></td>
        </tr>` : '<tr><td colspan="12" class="empty">Nenhum responsável com os filtros atuais.</td></tr>';
    $('#rel-resp-rows').querySelectorAll('[data-pct]').forEach(el => { el.style.width = el.dataset.pct + '%'; });
    // origem de reingresso com mais reingressos
    const origens = rankingOrigens(lista);
    const lider = origens.find(g => !g.vazia && g.n > 0);
    let posO = 0;
    $('#rel-origem-rows').innerHTML = origens.length ? origens.map(g => `
        <tr class="${lider && g === lider ? 'top' : ''}${g.vazia ? ' zero' : ''}">
          <td class="idx">${g.vazia ? '—' : ++posO}</td>
          <td><strong>${esc(g.origem)}</strong></td>
          <td class="num">${g.n}</td>
          <td class="num">${g.un}</td>
          <td class="num">${pctDe(g.un, totUn)}%</td>
          <td class="num">${g.resp}</td>
          <td class="num">${g.skus}</td>
        </tr>`).join('')
      : '<tr><td colspan="7" class="empty">Nenhuma baixa com os filtros atuais.</td></tr>';
    // resumo por turno (com a origem líder de cada turno)
    const chaves = R.turno ? [R.turno] : [...TURNOS, ''];
    $('#rel-turno-rows').innerHTML = chaves.map(t => {
      const lt = lista.filter(b => turnoOf(b) === t);
      if (!TURNOS.includes(t) && !lt.length) return '';
      const un = soma(lt, unidades);
      const resp = new Set(lt.map(b => norm(b.responsavel)).filter(Boolean)).size;
      const l = rankingOrigens(lt).find(g => !g.vazia && g.n > 0);
      return `
        <tr>
          <td>${turnoHTML(t)}</td>
          <td class="num">${lt.length}</td>
          <td class="num">${un}</td>
          <td class="num">${pctDe(un, totUn)}%</td>
          <td class="num">${resp}</td>
          <td>${esc(l ? l.origem : '—')}</td>
        </tr>`;
    }).join('');
    const comBaixa = pes.filter(p => p.n > 0).length;
    $('#rel-baixas').textContent = `${totN} ${totN === 1 ? 'baixa' : 'baixas'}`;
    $('#rel-un').textContent = `${totUn} ${totUn === 1 ? 'unidade' : 'unidades'}`;
    $('#rel-resp').textContent = `${comBaixa} ${comBaixa === 1 ? 'responsável' : 'responsáveis'} com baixa`;
    $('#rel-origem').textContent = lider ? `Origem com mais reingressos: ${lider.origem} (${lider.un} un.)` : 'Origem com mais reingressos: —';
  }

  // ---------- planilha de solicitação de baixa (modelo Baja de RQ) e lembrete obrigatório de compartilhamento ----------
  // destinatários obrigatórios: o TL responsável pela baixa de cada responsável da planilha + o suporte
  function destinatarios(p) {
    const tls = (p.responsaveis || []).map(nome => `TL responsável pela baixa (responsável: ${nome})`);
    return [...tls, `Suporte: ${EMAIL_SUPORTE}`];
  }
  function renderPlanilhas() {
    const lista = view.planilhas;
    const pend = lista.filter(p => !p.compartilhada);
    const atual = googleAtual();
    renderGoogleStatus();
    $('#planilhas-list').innerHTML = lista.length ? lista.map(p => `
      <tr class="${p.compartilhada ? 'ok' : 'pend'}" data-id="${esc(p.id)}">
        <td class="arq" title="${esc(p.arquivo)}">${esc(p.arquivo)}</td>
        <td>${esc(fmtDataHora(p.criadaEm))}</td>
        <td class="num">${p.baixas}</td>
        <td>${esc((p.responsaveis || []).join(', '))}</td>
        <td class="status">
          ${p.compartilhada
            ? `<span class="ok-txt">Compartilhada em ${esc(fmtDataHora(p.compartilhadaEm))}</span>`
            : `<span class="pend-txt">OBRIGATÓRIO: ${esc(destinatarios(p).join(' + '))}</span>`}
          <button class="btn-ghost small" data-pl-ver>Ver planilha</button>
          ${googleLigado() && Array.isArray(p.linhas) ? '<button class="btn-ghost small" data-pl-google>Enviar ao Google</button>' : ''}
          ${googleLigado() && atual && atual.id === p.id ? '<button class="btn-ghost small" data-pl-google-abrir>Abrir no Google</button>' : ''}
          <button class="btn-ghost small" data-pl-toggle>${p.compartilhada ? 'Desfazer' : 'Marcar compartilhada'}</button>
          <button class="btn-danger" data-pl-excluir title="Excluir esta planilha da lista">Excluir</button>
        </td>
      </tr>`).join('')
      : '<tr><td colspan="5" class="empty">Nenhuma planilha gerada ainda.</td></tr>';
    $('#lembrete').hidden = pend.length === 0;
    $('#lembrete-txt').textContent = `${pend.length} planilha(s) ainda não compartilhada(s). Compartilhe obrigatoriamente com o TL responsável e com ${EMAIL_SUPORTE}.`;
  }

  // ---------- planilha .xlsx do modelo (gerada aqui, sem bibliotecas externas) ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  const crc32 = bytes => { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const enc = new TextEncoder();
  const colName = i => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

  // estilos: 0 = travado (warehouse_id e address_id), 1 = cabeçalho, 2 = destravado (sku, quantity e reason)
  const STYLES_TEMPLATE = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFD9EAD3"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyProtection="1"><protection locked="0"/></xf>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  // o .xlsx no formato padrão do Excel: textos em sharedStrings, propriedades do arquivo e uma aba "Template";
  // a aba é protegida sem senha, com warehouse_id e address_id travados e a lista suspensa do motivo
  function xlsxTemplate(header, rows, widths) {
    const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const textos = [];
    const indice = new Map();
    let refs = 0;
    const textoRef = s => {
      refs++;
      if (!indice.has(s)) { indice.set(s, textos.length); textos.push(s); }
      return indice.get(s);
    };
    const todas = [header, ...rows];
    const celula = (v, ref, estilo) => {
      if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}" s="${estilo}"><v>${v}</v></c>`;
      if (v === '' || v == null) return `<c r="${ref}" s="${estilo}"/>`;
      return `<c r="${ref}" s="${estilo}" t="s"><v>${textoRef(String(v))}</v></c>`;
    };
    const linhas = todas.map((linha, i) => `<row r="${i + 1}" spans="1:${linha.length}">${linha.map((v, j) => celula(v, colName(j) + (i + 1), i === 0 ? 1 : (j === 2 || j === 3 ? 0 : 2))).join('')}</row>`).join('');
    const colunas = `<cols>${widths.map((w, j) => `<col min="${j + 1}" max="${j + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
    const motivos = [MOTIVOS.saldo.reason, MOTIVOS.sku.reason].map(esc).join(',');
    const validacao = `<dataValidations count="1"><dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" errorTitle="Motivo" error="Escolha um dos motivos do modelo." sqref="E2:E1000"><formula1>"${motivos}"</formula1></dataValidation></dataValidations>`;
    const planilha = XML + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<dimension ref="A1:${colName(header.length - 1)}${todas.length}"/>` +
      '<sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="15"/>' + colunas +
      `<sheetData>${linhas}</sheetData>` +
      '<sheetProtection sheet="1" objects="1" scenarios="1"/>' + validacao +
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';
    const sst = XML + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${refs}" uniqueCount="${textos.length}">` +
      textos.map(t => `<si><t xml:space="preserve">${esc(t)}</t></si>`).join('') + '</sst>';
    const agora = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const files = {};
    files['[Content_Types].xml'] = XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>';
    files['_rels/.rels'] = XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>';
    files['docProps/core.xml'] = XML + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>Solicitação de baixa RQ</dc:title><dc:creator>Controle de RQ</dc:creator>' +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${agora}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${agora}</dcterms:modified></cp:coreProperties>`;
    files['docProps/app.xml'] = XML + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Controle de RQ</Application></Properties>';
    files['xl/workbook.xml'] = XML + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="16000" windowHeight="9000"/></bookViews>' +
      '<sheets><sheet name="Template" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029"/></workbook>';
    files['xl/_rels/workbook.xml.rels'] = XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>';
    files['xl/styles.xml'] = STYLES_TEMPLATE;
    files['xl/sharedStrings.xml'] = sst;
    files['xl/worksheets/sheet1.xml'] = planilha;
    return zipBlob(files);
  }

  // zip sem compressão (método STORE), com CRC-32, como o .xlsx exige
  function zipBlob(files) {
    const partes = [], central = [];
    let offset = 0;
    const agora = new Date();
    const hora = (agora.getHours() << 11) | (agora.getMinutes() << 5) | (agora.getSeconds() >> 1);
    const data = ((agora.getFullYear() - 1980) << 9) | ((agora.getMonth() + 1) << 5) | agora.getDate();
    const entradas = Object.entries(files);
    for (const [nome, texto] of entradas) {
      const nomeB = enc.encode(nome), dados = enc.encode(texto), crc = crc32(dados);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, hora, true); lh.setUint16(12, data, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, dados.length, true); lh.setUint32(22, dados.length, true); lh.setUint16(26, nomeB.length, true); lh.setUint16(28, 0, true);
      partes.push(new Uint8Array(lh.buffer), nomeB, dados);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, hora, true); ch.setUint16(14, data, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, dados.length, true); ch.setUint32(24, dados.length, true); ch.setUint16(28, nomeB.length, true);
      ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true);
      ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), nomeB);
      offset += 30 + nomeB.length + dados.length;
    }
    const tamCentral = central.reduce((s, p) => s + p.length, 0);
    const eocd = new DataView(new ArrayBuffer(22));
    eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(4, 0, true); eocd.setUint16(6, 0, true);
    eocd.setUint16(8, entradas.length, true); eocd.setUint16(10, entradas.length, true);
    eocd.setUint32(12, tamCentral, true); eocd.setUint32(16, offset, true); eocd.setUint16(20, 0, true);
    return new Blob([...partes, ...central, new Uint8Array(eocd.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  // linhas do modelo: sku, quantity, warehouse_id e address_id fixos, reason com o texto do motivo (CX não tem texto no modelo)
  const templateLinha = b => [b.sku, Number(b.quantidade) || 0, WAREHOUSE_FIXO, RQ_FIXO, MOTIVOS[b.motivo] ? MOTIVOS[b.motivo].reason : ''];

  // gera SEMPRE uma planilha nova do lote, com as colunas do modelo, e registra o lembrete de compartilhamento
  async function gerarPlanilha(lista, nomeBase, nomes) {
    const arquivo = `controle-rq-lote-${nomeBase}-${stamp()}.xlsx`;
    const linhas = lista.map(templateLinha);
    baixar(xlsxTemplate(TEMPLATE_HEAD, linhas, TEMPLATE_LARG), arquivo);
    const p = {
      id: uid(), arquivo, tipo: 'lote', criadaEm: new Date().toISOString(), responsaveis: nomes,
      baixas: lista.length, compartilhada: false, compartilhadaEm: '', linhas
    };
    // emitir a planilha registra cada baixa do lote como pendente de reingresso, menos as marcadas "não irá fazer reingresso";
    // a notificação sai só para o item pendente com origem de reingresso preenchida. Tudo numa única gravação, para não ficar
    // meio registrado (a ordem se inverte porque cada inclusão vai para o topo)
    const itens = lista.filter(b => !b.semReingresso && String(b.origemReingresso || '').trim() !== '').reverse().map(b => ({
      id: uid(), tipo: 'item-pendente', baixaId: b.id, planilhaId: p.id, arquivo, criadaEm: p.criadaEm,
      sku: b.sku, quantidade: Number(b.quantidade) || 0, responsavel: b.responsavel || ''
    }));
    commit([
      { t: 'add', c: 'planilhas', rec: p },
      ...lista.map(b => ({ t: 'set', c: 'baixas', id: b.id, patch: { planilhaId: b.semReingresso ? null : p.id, planilhaArq: arquivo } })),
      ...itens.map(rec => ({ t: 'add', c: 'notificacoes', rec }))
    ]);
    flushNow();
    return p;
  }
  async function lembreteModal(p, resumo) {
    await avisar(`${resumo}\nPlanilha gerada: ${p.arquivo}\n\nLEMBRETE OBRIGATÓRIO: compartilhe esta planilha com:\n- ${destinatarios(p).join('\n- ')}\n\nEla fica na lista de planilhas geradas (nesta tela) até você marcar como compartilhada.`);
  }

  // ---------- Google Planilhas: o lote vai para a planilha ligada ao controle e ela abre numa aba nova ----------
  // a planilha ligada guarda só o último lote enviado: cada envio troca as linhas abaixo do cabeçalho
  function googleLigado() { return !!GOOGLE_SHEET_ID && !!(window.Grid && window.Grid.sheets); }
  function motivoSemGoogle() { return GOOGLE_SHEET_ID ? 'esta tela não está dentro do Grid' : 'a planilha Google ainda não foi ligada ao controle'; }
  function googleLink(gid) { return `https://docs.google.com/spreadsheets/d/${GOOGLE_SHEET_ID}/edit#gid=${gid}`; }
  // a planilha que está no Google agora é a enviada por último
  function googleAtual() {
    return view.planilhas
      .filter(p => p.googleEm && typeof p.googleGid === 'number')
      .sort((a, b) => (a.googleEm < b.googleEm ? 1 : a.googleEm > b.googleEm ? -1 : 0))[0] || null;
  }
  function renderGoogleStatus() {
    const el = $('#g-status');
    if (el) el.textContent = !GOOGLE_SHEET_ID ? 'Google Planilhas: não ligada' : googleLigado() ? 'Google Planilhas: ligada' : 'Google Planilhas: fora do Grid';
  }
  function motivoGoogle(err) {
    // o SDK pode trazer o código em code, em error ou só no texto da mensagem
    const txt = String((err && (err.code || err.error || err.message)) || '');
    const chave = Object.keys(GOOGLE_ERROS).find(k => txt.includes(k));
    if (chave) return GOOGLE_ERROS[chave];
    if (/\b403\b/.test(txt) || (err && (err.status === 403 || err.statusCode === 403))) return 'a planilha não está ligada a este controle. Peça ao dono do controle para ligar a planilha';
    return `a gravação na planilha Google falhou${txt ? ` (${txt.slice(0, 80)})` : ''}`;
  }
  // grava o cabeçalho e as linhas do lote na primeira aba da planilha; devolve o id da aba
  async function gravarGoogle(p) {
    const G = window.Grid;
    G.configure({ docId: GOOGLE_DOC_ID });
    const info = await G.sheets.info(GOOGLE_SHEET_ID);
    const abas = (info && info.sheets) || [];
    const aba = GOOGLE_ABA ? abas.find(a => a.title === GOOGLE_ABA) : abas[0];
    if (!aba) throw Object.assign(new Error('aba não encontrada'), { code: 'aba_nao_encontrada' });
    const fim = p.linhas.length + 1;
    await G.sheets.batch(GOOGLE_SHEET_ID, [
      { op: 'clear', range: `${aba.title}!A2:E${Math.max(aba.rowCount || 0, fim, 2)}` },
      { op: 'set', range: `${aba.title}!A1:E${fim}`, values: [TEMPLATE_HEAD, ...p.linhas] }
    ]);
    return aba.sheetId;
  }
  // envia a planilha e a abre; "janela" é a aba aberta no clique (null se o navegador bloqueou)
  async function enviarGoogle(p, janela) {
    if (!googleLigado()) { if (janela) janela.close(); return { ok: false, motivo: motivoSemGoogle() }; }
    if (!Array.isArray(p.linhas)) { if (janela) janela.close(); return { ok: false, motivo: 'esta planilha não tem o conteúdo guardado' }; }
    let gid;
    try { gid = await gravarGoogle(p); }
    catch (err) { if (janela) janela.close(); return { ok: false, motivo: motivoGoogle(err) }; }
    commit([{ t: 'set', c: 'planilhas', id: p.id, patch: { googleEm: new Date().toISOString(), googleGid: gid } }]);
    flushNow();
    if (janela) janela.location.href = googleLink(gid);
    return { ok: true, aberta: !!janela };
  }

  // ---------- Salvar lote ----------
  // grava tudo que está pendente antes de uma operação atômica
  async function gravarPendencias() {
    for (let i = 0; i < 6 && (pending.length || inFlight); i++) {
      if (inFlight) { await sleep(150); continue; }
      await flush();
    }
    return pending.length === 0;
  }
  // Salvar lote: grava as linhas escolhidas numa única alteração do Grid, condicionada à versão lida.
  // Se outra pessoa gravou antes, relê o estado e recalcula o lote: linhas já salvas por ela não entram de novo.
  async function salvarLote(ids, nome, turno) {
    if (!(await gravarPendencias())) return { erro: 'pendente' };
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      let lido;
      try { lido = await store.get(); }
      catch (err) { return { erro: 'rede' }; }
      takeServer(lido);
      const ok = view.rascunhos.filter(r => ids.includes(r.id) && completa(r));
      const ignoradas = ids.length - ok.length;
      if (!ok.length) return { lote: [], ignoradas };
      const lote = ok.map(c => ({
        id: uid(), sku: c.sku, quantidade: Number(c.quantidade), origemReingresso: c.origemReingresso,
        skuReingresso: c.skuReingresso, responsavel: nome, turno, motivo: c.motivo, data: c.data || todayISO(),
        semReingresso: c.motivo === 'saldo' && !!c.semReingresso, ...snapshotSku(c.sku)
      }));
      const limpar = view.rascunhos.filter(r => ids.includes(r.id) || vazia(r));
      const ops = [
        ...lote.map(rec => ({ t: 'add', c: 'baixas', rec })),
        ...limpar.map(l => ({ t: 'del', c: 'rascunhos', id: l.id })),
        { t: 'add', c: 'rascunhos', rec: novaLinha(lote[lote.length - 1]) }
      ];
      const next = applyOps(serverRoot, ops);
      try {
        const res = serverAt ? await store.set(next, serverAt) : await store.set(next);
        serverRoot = next;
        serverAt = res.updated_at || serverAt;
        view = applyOps(serverRoot, pending);
        renderSoon();
        return { lote, ignoradas };
      } catch (err) {
        // conflito: outra pessoa gravou antes; relê o estado e recalcula o lote
        if (err && err.error === 'state_conflict') continue;
        // outra falha (rede): não dá para saber se gravou. Não tenta de novo aqui; quem clicar de novo relê o Grid antes
        return { erro: 'rede' };
      }
    }
    return { erro: 'conflito' };
  }

  $('#massa-add').addEventListener('click', () => {
    const last = view.rascunhos[view.rascunhos.length - 1];
    const linha = novaLinha(last);
    commit([{ t: 'add', c: 'rascunhos', rec: linha }]);
    renderMassa(linha.id);
  });
  $('#massa-limpar').addEventListener('click', async () => {
    if (!view.rascunhos.length) return;
    if (!await confirmar(`Apagar as ${view.rascunhos.length} linha(s) do lançamento?`, 'Apagar', true)) return;
    commit(view.rascunhos.map(r => ({ t: 'del', c: 'rascunhos', id: r.id })));
  });
  $('#massa-salvar').addEventListener('click', async () => {
    const linhas = view.rascunhos;
    const ok = linhas.filter(completa);
    const incompletas = linhas.map((r, i) => ({ r, i })).filter(({ r }) => !vazia(r) && !completa(r));
    if (incompletas.length) {
      await avisar('Há linhas incompletas. Preencha o que falta ou apague a linha:\n' +
        incompletas.map(({ r, i }) => `linha ${i + 1}: falta ${faltas(r).join(', ')}`).join('\n'));
      return;
    }
    if (!ok.length) { await avisar('Nenhuma linha preenchida. Preencha SKU, quantidade e motivo.'); return; }
    if (!podeLancarBaixa()) { await avisar('Você não tem a função Responsável por baixa. Peça a um administrador para marcar a função no cadastro.'); return; }
    let escolhido;
    if (souAdmin()) {
      const elegiveis = view.responsaveis.filter(podeBaixa).slice().sort(byNome);
      if (!elegiveis.length) { await avisar('Nenhum responsável marcado como "Responsável por baixa". Marque a função no cadastro de responsáveis.'); showTab('resp'); return; }
      escolhido = await escolher(`Quem é o responsável por este lote (${ok.length} baixa(s))?`, elegiveis.map(r => ({ value: r.nome, label: r.nome })), 'Salvar lote');
      if (!escolhido) return;
    } else {
      escolhido = meuResp().nome;   // quem lança a baixa é o próprio responsável
    }
    const r = findResp(escolhido);
    const nome = r ? r.nome : escolhido;
    const turno = r ? r.turno : '';
    const cx = ok.filter(c => c.motivo === 'cx').length;
    if (cx && !await confirmar(`${cx} baixa(s) com motivo CX: o modelo da planilha ainda não tem o texto desse motivo, então a coluna reason fica em branco nessas linhas. Salvar e gerar a planilha mesmo assim?`, 'Gerar mesmo assim', true)) return;
    // antes de gravar, abre a aba da planilha no Google enquanto o clique ainda vale (o navegador bloqueia abas abertas depois);
    // a aba recebe o endereço da planilha quando o envio terminar
    const janela = googleLigado() ? window.open('', '_blank') : null;
    const res = await salvarLote(ok.map(c => c.id), nome, turno);
    if (res.erro) {
      if (janela) janela.close();
      const msgs = {
        pendente: 'Não foi possível gravar as alterações pendentes. Tente de novo em instantes.',
        conflito: 'Outra pessoa está salvando ao mesmo tempo. Tente de novo.',
        rede: 'Não foi possível confirmar o salvamento no Grid. Confira "Baixas salvas" antes de tentar de novo, para não lançar a mesma baixa duas vezes.'
      };
      await avisar(msgs[res.erro]);
      return;
    }
    if (!res.lote.length) { if (janela) janela.close(); await avisar('Essas linhas já foram salvas por outra pessoa ou deixaram de estar completas. A tela foi atualizada.'); return; }
    // cada salvamento gera uma planilha nova, só com as colunas do modelo, e a envia ao Google Planilhas
    const p = await gerarPlanilha(res.lote, slug(nome), [nome]);
    const g = googleLigado() ? await enviarGoogle(p, janela) : { ok: false, motivo: motivoSemGoogle() };
    const extra = res.ignoradas ? ` ${res.ignoradas} linha(s) não entraram (já salvas por outra pessoa ou deixaram de estar completas).` : '';
    const linhaGoogle = g.ok
      ? (g.aberta ? '\nA planilha foi enviada ao Google Planilhas e aberta numa aba nova.' : '\nA planilha foi enviada ao Google Planilhas. O navegador bloqueou a aba nova: use "Abrir no Google" na lista de planilhas geradas.')
      : `\nNão foi possível enviar ao Google Planilhas: ${g.motivo}.${googleLigado() ? ' Use "Enviar ao Google" na lista quando resolver.' : ''}`;
    await lembreteModal(p, `${res.lote.length} baixa(s) salvas para ${nome}.${extra}${linhaGoogle}`);
  });
  massaEventos();
  function massaEventos() {
    const tb = $('#massa-rows');
    tb.addEventListener('input', e => {
      const inp = e.target.closest('[data-m]');
      if (!inp || inp.tagName === 'SELECT' || inp.type === 'checkbox') return;   // a caixa é gravada no evento change
      const id = inp.closest('tr').dataset.id;
      const f = inp.dataset.m;
      let v = inp.value;
      if (f === 'quantidade') v = v === '' ? '' : (parseInt(v, 10) || 0);
      else if (f === 'sku' || f === 'skuReingresso') v = v.trim().toUpperCase();
      commit([{ t: 'set', c: 'rascunhos', id, patch: { [f]: v } }]);
      if (f === 'sku' || f === 'quantidade') { atualizarDetalheLinha(inp.closest('tr')); updateMassaStats(); }
    });
    tb.addEventListener('change', e => {
      const chk = e.target.closest('[data-m="semReingresso"]');
      if (chk) { commit([{ t: 'set', c: 'rascunhos', id: chk.closest('tr').dataset.id, patch: { semReingresso: chk.checked } }]); return; }
      const sel = e.target.closest('[data-m="motivo"]');
      if (!sel) return;
      const id = sel.closest('tr').dataset.id;
      // "não irá fazer reingresso" só vale para saldo sistêmico: ao trocar o motivo, a marca é desmarcada
      const saldo = sel.value === 'saldo';
      const caixa = sel.closest('td').querySelector('.sem-reing');
      if (caixa) { caixa.hidden = !saldo; if (!saldo) caixa.querySelector('input').checked = false; }
      commit([{ t: 'set', c: 'rascunhos', id, patch: saldo ? { motivo: sel.value } : { motivo: sel.value, semReingresso: false } }]);
    });
    tb.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const inp = e.target.closest('[data-m]');
      if (!inp) return;
      e.preventDefault();
      const id = inp.closest('tr').dataset.id;
      const idx = view.rascunhos.findIndex(x => x.id === id);
      const prox = view.rascunhos[idx + 1];
      if (prox) { tb.querySelector(`tr[data-id="${prox.id}"] [data-m="${inp.dataset.m}"]`)?.focus(); return; }
      const linha = novaLinha(view.rascunhos[idx]);
      commit([{ t: 'add', c: 'rascunhos', rec: linha }]);
      renderMassa(linha.id);
    });
    tb.addEventListener('click', async e => {
      const btn = e.target.closest('[data-mdel]');
      if (!btn) return;
      const id = btn.closest('tr').dataset.id;
      const r = view.rascunhos.find(x => x.id === id);
      if (!r) return;
      if (!vazia(r) && !await confirmar('Remover esta linha do lançamento?', 'Remover', true)) return;
      commit([{ t: 'del', c: 'rascunhos', id }]);
    });
  }

  // ---------- Responsáveis ----------
  $('#r-turno').innerHTML = TURNOS.map(t => `<option>${t}</option>`).join('');
  $('#r-turno').value = 'T1';
  $('#dl-cargo').innerHTML = CARGOS.map(c => `<option value="${esc(c)}">`).join('');

  $('#formResp').addEventListener('submit', e => {
    e.preventDefault();
    if (!souAdmin()) { avisar('Só os administradores cadastram responsáveis.'); return; }
    const nome = $('#r-nome').value.trim();
    const turno = $('#r-turno').value;
    const cargo = $('#r-cargo').value.trim();
    const baixa = $('#r-baixa').checked;
    const reingresso = $('#r-reingresso').checked;
    if (!nome) { $('#r-nome').focus(); return; }
    if (!baixa && !reingresso) { avisar('Marque pelo menos uma função: Responsável por baixa ou Responsável por reingresso.'); return; }
    const login = norm($('#r-login').value);
    if (!login) { avisar('Informe o login do Grid de quem vai usar o controle.'); $('#r-login').focus(); return; }
    if (login && view.responsaveis.some(r => norm(r.usuario) === login)) { avisar(`O login "${login}" já está em outro responsável.`); return; }
    if (findResp(nome)) {
      avisar(`Já existe um responsável cadastrado como "${nome}".`).then(() => $('#r-nome').select());
      return;
    }
    commit([{ t: 'add', c: 'responsaveis', rec: { id: uid(), nome, turno, cargo, baixa, reingresso, usuario: login } }]);
    $('#r-login').value = '';
    $('#r-nome').value = '';
    $('#r-cargo').value = '';
    $('#r-nome').focus();
  });

  $('#resp-rows').addEventListener('change', e => {
    if (!souAdmin()) return;
    const inp = e.target.closest('[data-rf]');
    if (!inp) return;
    const id = inp.closest('tr').dataset.id;
    const r = view.responsaveis.find(x => x.id === id);
    if (!r) return;
    const f = inp.dataset.rf;
    if (f === 'login') {
      const login = norm(inp.value);
      if (!login) { inp.value = r.usuario || ''; avisar('O login não pode ficar vazio: sem login a pessoa não usa o controle.'); return; }
      if (login && view.responsaveis.some(x => x.id !== id && norm(x.usuario) === login)) {
        inp.value = r.usuario || '';
        avisar(`O login "${login}" já está em outro responsável.`);
        return;
      }
      commit([{ t: 'set', c: 'responsaveis', id, patch: { usuario: login } }]);
      return;
    }
    if (f === 'baixa' || f === 'reingresso') {
      const funcoes = { baixa: podeBaixa(r), reingresso: podeReingresso(r), [f]: inp.checked };
      if (!funcoes.baixa && !funcoes.reingresso) {
        inp.checked = true;   // não pode ficar sem função: desfaz a marcação
        avisar('Cada responsável precisa ter pelo menos uma função: Responsável por baixa ou Responsável por reingresso.');
        return;
      }
      commit([{ t: 'set', c: 'responsaveis', id, patch: { [f]: inp.checked } }]);
      return;
    }
    const v = inp.value.trim();
    if (f === 'nome') {
      if (!v) { inp.value = r.nome; return; }
      if (view.responsaveis.some(x => x.id !== id && norm(x.nome) === norm(v))) {
        inp.value = r.nome;
        avisar('Já existe um responsável com esse nome.');
        return;
      }
      // renomear também atualiza as baixas já salvas com o nome antigo
      const ops = [{ t: 'set', c: 'responsaveis', id, patch: { nome: v } }];
      view.baixas.filter(b => norm(b.responsavel) === norm(r.nome))
        .forEach(b => ops.push({ t: 'set', c: 'baixas', id: b.id, patch: { responsavel: v } }));
      view.baixas.filter(b => b.reingresso && norm(b.reingresso.por) === norm(r.nome))
        .forEach(b => ops.push({ t: 'set', c: 'baixas', id: b.id, patch: { reingresso: { ...b.reingresso, por: v } } }));
      commit(ops);
    } else {
      commit([{ t: 'set', c: 'responsaveis', id, patch: { [f]: v } }]);
    }
  });

  $('#resp-rows').addEventListener('click', async e => {
    if (!souAdmin()) return;
    const btn = e.target.closest('[data-rdel]');
    if (!btn) return;
    const id = btn.closest('tr').dataset.id;
    const r = view.responsaveis.find(x => x.id === id);
    if (!r) return;
    if (!await confirmar(`Remover ${r.nome} do cadastro? As baixas já salvas com este nome são mantidas.`, 'Remover', true)) return;
    commit([{ t: 'del', c: 'responsaveis', id }]);
  });

  // ---------- Baixas salvas (edição direta na tabela) ----------
  $('#rows').addEventListener('change', e => {
    const inp = e.target.closest('[data-f]');
    if (!inp) return;
    const id = inp.closest('tr').dataset.id;
    const b = view.baixas.find(x => x.id === id);
    if (!b) return;
    const f = inp.dataset.f;
    let v = inp.value;
    if (f === 'quantidade') {
      v = parseInt(v, 10);
      if (!(v > 0)) { inp.value = b.quantidade; return; }
    } else if (f === 'sku' || f === 'skuReingresso') {
      v = v.trim().toUpperCase();
    } else if (f === 'data') {
      if (!v) { inp.value = b.data; return; }
    } else if (f === 'motivo') {
      v = inp.value;
    } else {
      v = v.trim();
    }
    const patch = { [f]: v };
    if (f === 'responsavel') { const r = findResp(v); patch.turno = r ? r.turno : ''; }
    commit([{ t: 'set', c: 'baixas', id, patch }]);
    inp.value = v;
    if (f === 'origemReingresso' || f === 'responsavel') refreshSelects();
  });

  $('#rows').addEventListener('click', async e => {
    const btn = e.target.closest('[data-del]');
    if (!btn) return;
    const id = btn.closest('tr').dataset.id;
    const b = view.baixas.find(x => x.id === id);
    if (!b) return;
    if (!await confirmar(`Remover a baixa de ${b.sku} (${b.quantidade} un.)?`, 'Remover', true)) return;
    commit([{ t: 'del', c: 'baixas', id }]);
  });

  // ---------- filtros ----------
  function readFilters() {
    F.de = $('#f-de').value;
    F.ate = $('#f-ate').value;
    F.turno = $('#f-turno').value;
    F.sku = $('#f-sku').value.trim().toLowerCase();
    F.origem = $('#f-origem').value;
    F.nome = $('#f-nome').value;
    renderBaixas();
  }
  ['#f-de', '#f-ate', '#f-turno', '#f-sku', '#f-origem', '#f-nome'].forEach(id => {
    $(id).addEventListener('input', readFilters);
    $(id).addEventListener('change', readFilters);
  });
  $('#btn-limpar-filtros').addEventListener('click', () => {
    ['#f-de', '#f-ate', '#f-sku', '#f-turno', '#f-origem', '#f-nome'].forEach(id => { $(id).value = ''; });
    readFilters();
  });

  // ---------- exportações ----------
  function baixar(blob, nome) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // backup no mesmo formato do JSON base (inclui rascunho e planilhas)
  $('#btn-backup').addEventListener('click', () => {
    const data = { responsaveis: view.responsaveis, baixas: view.baixas, rascunhos: view.rascunhos, planilhas: view.planilhas, notificacoes: view.notificacoes };
    baixar(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `controle-rq-backup-${todayISO()}.json`);
  });

  $('#btn-importar').addEventListener('click', () => $('#file-import').click());
  $('#file-import').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); }
    catch (err) { await avisar('Arquivo inválido: não é um JSON.'); return; }
    if (!data || !Array.isArray(data.responsaveis) || !Array.isArray(data.baixas)) {
      await avisar('Arquivo inválido: precisa ter as listas "responsaveis" e "baixas" (mesmo formato do backup).');
      return;
    }
    if (!await confirmar(`Substituir TODOS os dados deste controle pelos ${data.baixas.length} lançamentos e ${data.responsaveis.length} responsáveis do arquivo?`, 'Substituir', true)) return;
    commit([{ t: 'replace', root: {
      responsaveis: data.responsaveis,
      baixas: data.baixas,
      rascunhos: Array.isArray(data.rascunhos) ? data.rascunhos : [],
      planilhas: Array.isArray(data.planilhas) ? data.planilhas : [],
      notificacoes: Array.isArray(data.notificacoes) ? data.notificacoes : []
    } }]);
  });

  $('#btn-limpar').addEventListener('click', async () => {
    if (!view.baixas.length) return;
    if (!await confirmar(`Apagar TODAS as ${view.baixas.length} baixas salvas? O cadastro de responsáveis é mantido.`, 'Apagar tudo', true)) return;
    commit(view.baixas.map(b => ({ t: 'del', c: 'baixas', id: b.id })));
  });

  // ---------- relatório: filtros próprios (período e turno) e detalhe por responsável ----------
  function lerRelatorio() {
    R.de = $('#rel-de').value;
    R.ate = $('#rel-ate').value;
    R.turno = $('#rel-turno').value;
    renderRelatorio();
  }
  ['#rel-de', '#rel-ate', '#rel-turno'].forEach(id => {
    $(id).addEventListener('input', lerRelatorio);
    $(id).addEventListener('change', lerRelatorio);
  });
  $('#rel-limpar').addEventListener('click', () => {
    $('#rel-de').value = '';
    $('#rel-ate').value = '';
    $('#rel-turno').value = '';
    lerRelatorio();
  });
  // limpar relatórios: apaga as baixas que aparecem no relatório (respeita os filtros de período e turno)
  $('#rel-apagar').addEventListener('click', async () => {
    const lista = view.baixas.filter(casaRelatorio);
    if (!lista.length) { await avisar('Não há baixas neste relatório para limpar.'); return; }
    const un = lista.reduce((s, b) => s + (Number(b.quantidade) || 0), 0);
    const filtrado = !!(R.de || R.ate || R.turno);
    const escopo = filtrado ? 'as baixas que aparecem neste relatório (com os filtros atuais)' : 'TODAS as baixas salvas';
    const msg = `Apagar ${escopo}: ${lista.length} ${lista.length === 1 ? 'baixa' : 'baixas'} e ${un} ${un === 1 ? 'unidade' : 'unidades'}? Isso não pode ser desfeito; use Backup antes se quiser guardar uma cópia. O cadastro de responsáveis e as planilhas geradas são mantidos.`;
    if (!await confirmar(msg, 'Apagar', true)) return;
    commit(lista.map(b => ({ t: 'del', c: 'baixas', id: b.id })));
  });
  // clique num responsável abre ou fecha o detalhe das baixas dele
  $('#rel-resp-rows').addEventListener('click', e => {
    const tr = e.target.closest('tr.resumo');
    const det = tr && tr.nextElementSibling;
    if (!det || !det.classList.contains('det')) return;
    const k = norm(tr.dataset.nome);
    if (ABERTOS.has(k)) ABERTOS.delete(k); else ABERTOS.add(k);
    const aberto = ABERTOS.has(k);
    tr.classList.toggle('aberto', aberto);
    det.hidden = !aberto;
  });

  // ---------- planilhas geradas: marcar como compartilhada ----------
  $('#planilhas-list').addEventListener('click', async e => {
    const ver = e.target.closest('[data-pl-ver]');
    if (ver) { abrirPlanilha(ver.closest('[data-id]').dataset.id); return; }
    const gAbrir = e.target.closest('[data-pl-google-abrir]');
    if (gAbrir) {
      const p = view.planilhas.find(x => x.id === gAbrir.closest('[data-id]').dataset.id);
      if (p && typeof p.googleGid === 'number' && googleLigado() && !window.open(googleLink(p.googleGid), '_blank')) {
        await avisar(`O navegador bloqueou a aba nova. Abra este endereço: ${googleLink(p.googleGid)}`);
      }
      return;
    }
    const gEnviar = e.target.closest('[data-pl-google]');
    if (gEnviar) {
      const p = view.planilhas.find(x => x.id === gEnviar.closest('[data-id]').dataset.id);
      if (!p) return;
      const janela = window.open('', '_blank');   // clique do usuário: a aba abre antes do envio
      const r = await enviarGoogle(p, janela);
      await avisar(r.ok
        ? (r.aberta ? 'Planilha enviada ao Google Planilhas e aberta numa aba nova.' : 'Planilha enviada ao Google Planilhas. O navegador bloqueou a aba nova: use "Abrir no Google" nesta lista.')
        : `Não foi possível enviar ao Google Planilhas: ${r.motivo}.`);
      return;
    }
    const exc = e.target.closest('[data-pl-excluir]');
    if (exc) {
      const id = exc.closest('[data-id]').dataset.id;
      const p = view.planilhas.find(x => x.id === id);
      if (!p) return;
      const aviso = p.compartilhada ? '' : ' Ela ainda não foi marcada como compartilhada.';
      if (!await confirmar(`Excluir a planilha ${p.arquivo} da lista?${aviso} As baixas continuam salvas, e o arquivo que já está no seu computador não é apagado.`, 'Excluir', true)) return;
      if (planilhaAberta === id) { planilhaAberta = null; $('#pv-card').hidden = true; }
      commit([{ t: 'del', c: 'planilhas', id }]);
      return;
    }
    const btn = e.target.closest('[data-pl-toggle]');
    if (!btn) return;
    const id = btn.closest('[data-id]').dataset.id;
    const p = view.planilhas.find(x => x.id === id);
    if (!p) return;
    if (!p.compartilhada) {
      const ok = await confirmar(`Confirma que a planilha ${p.arquivo} foi compartilhada com: ${destinatarios(p).join(', ')}?`, 'Sim, compartilhei');
      if (!ok) return;
      commit([{ t: 'set', c: 'planilhas', id, patch: { compartilhada: true, compartilhadaEm: new Date().toISOString() } }]);
    } else {
      commit([{ t: 'set', c: 'planilhas', id, patch: { compartilhada: false, compartilhadaEm: '' } }]);
    }
  });
  // "Ver planilhas": mostra a aba Baixas, leva até a lista de planilhas e destaca o cartão (mesmo que ele já esteja na tela)
  $('#lembrete-ver').addEventListener('click', () => {
    showTab('baixas', false);
    const pendente = view.planilhas.find(p => !p.compartilhada) || view.planilhas[0];
    if (pendente) abrirPlanilha(pendente.id, false);
    const cartao = $('#planilhas-card');
    if (!cartao) return;
    cartao.scrollIntoView({ behavior: 'smooth', block: 'start' });
    cartao.classList.remove('destaque');
    void cartao.offsetWidth;   // reinicia a animação do destaque
    cartao.classList.add('destaque');
    cartao.addEventListener('animationend', () => cartao.classList.remove('destaque'), { once: true });
  });

  // ---------- planilha aberta na tela: conferir, copiar para o Google Sheets ou baixar o .xlsx ----------
  let planilhaAberta = null;
  function abrirPlanilha(id, rolar = true) {
    const p = view.planilhas.find(x => x.id === id);
    if (!p) return;
    planilhaAberta = id;
    $('#pv-titulo').textContent = p.arquivo;
    $('#pv-info').textContent = `${p.baixas} ${p.baixas === 1 ? 'baixa' : 'baixas'} · ${(p.responsaveis || []).join(', ')} · gerada em ${fmtDataHora(p.criadaEm)}`;
    const linhas = Array.isArray(p.linhas) ? p.linhas : null;
    if (linhas) {
      $('#pv-tabela').innerHTML = linhas.map(l => `<tr>${l.map((v, j) => `<td${j === 1 ? ' class="num"' : ''}>${esc(v)}</td>`).join('')}</tr>`).join('');
      $('#pv-tsv').value = [TEMPLATE_HEAD, ...linhas].map(l => l.map(v => String(v ?? '')).join('\t')).join('\n');
    } else {
      $('#pv-tabela').innerHTML = '<tr><td colspan="5" class="empty">O conteúdo desta planilha não foi guardado (ela é anterior a esta versão). Gere um novo lote para ter a planilha na tela.</td></tr>';
      $('#pv-tsv').value = '';
    }
    $('#pv-card').hidden = false;
    if (rolar) $('#pv-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  $('#pv-copiar').addEventListener('click', async () => {
    const area = $('#pv-tsv');
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    if (!ok && navigator.clipboard) {
      try { await navigator.clipboard.writeText(area.value); ok = true; } catch (err) { ok = false; }
    }
    await avisar(ok
      ? 'Tabela copiada. Abra o Google Sheets, cole numa cópia da RQ BASE (Ctrl+V) e baixe como .xlsx por lá.'
      : 'Não consegui copiar automaticamente. O texto já está selecionado na caixa abaixo: use Ctrl+C.');
  });
  $('#pv-baixar').addEventListener('click', () => {
    const p = view.planilhas.find(x => x.id === planilhaAberta);
    if (!p || !Array.isArray(p.linhas)) { avisar('Esta planilha não tem o conteúdo guardado. Gere um novo lote para baixar o arquivo.'); return; }
    baixar(xlsxTemplate(TEMPLATE_HEAD, p.linhas, TEMPLATE_LARG), p.arquivo);
  });
  $('#pv-fechar').addEventListener('click', () => {
    planilhaAberta = null;
    $('#pv-card').hidden = true;
  });

  // ---------- reingresso: baixas pendentes (entram quando a planilha do lote é emitida) e notificações ----------
  const nomePlanilha = b => b.planilhaArq || (view.planilhas.find(p => p.id === b.planilhaId) || {}).arquivo || '—';
  const unidadesDe = lista => lista.reduce((s, b) => s + (Number(b.quantidade) || 0), 0);
  function renderReingresso() {
    const registradas = view.baixas.filter(b => b.planilhaId || confirmadoReingresso(b));
    const pend = registradas.filter(pendenteReingresso);
    const filtro = $('#reing-filtro').value;
    const lista = filtro === 'pendentes' ? pend : filtro === 'confirmados' ? registradas.filter(confirmadoReingresso) : registradas;
    const opts = view.responsaveis.filter(podeReingresso).slice().sort(byNome)
      .map(r => `<option value="${esc(r.nome)}">${esc(r.nome)}</option>`).join('');
    $('#reing-rows').innerHTML = lista.length ? lista.slice()
      .sort((a, b) => String(a.data).localeCompare(String(b.data)) || String(a.sku).localeCompare(String(b.sku)))
      .map(b => {
        const conf = confirmadoReingresso(b);
        return `
          <tr data-id="${esc(b.id)}" class="${conf ? 'ok' : 'pend'}">
            <td>${esc(b.sku)}</td>
            <td class="num">${esc(b.quantidade)}</td>
            <td>${esc(b.origemReingresso || '—')}</td>
            <td>${esc(b.skuReingresso || '—')}</td>
            <td>${esc(b.responsavel || '—')}</td>
            <td class="arq" title="${esc(nomePlanilha(b))}">${esc(nomePlanilha(b))}</td>
            <td>${conf
              ? `${esc(b.reingresso.por)} · ${esc(fmtBR(b.reingresso.data))}`
              : (souAdmin() ? `<select data-rr="por"><option value="">— escolha quem fez —</option>${opts}</select>` : esc(meuResp() ? meuResp().nome : '—'))}</td>
            <td class="actions">${conf
              ? '<button class="btn-ghost small" data-rdesf>Desfazer</button>'
              : '<button class="btn-add small" data-rconf>Confirmar</button>'}</td>
          </tr>`;
      }).join('')
      : `<tr><td colspan="8" class="empty">${filtro === 'pendentes'
        ? 'Nenhuma baixa pendente de reingresso. Ela entra aqui quando a planilha do lote é emitida.'
        : 'Nada para mostrar com este filtro.'}</td></tr>`;
    const un = unidadesDe(pend);
    $('#reing-pend').textContent = `${pend.length} ${pend.length === 1 ? 'pendente' : 'pendentes'}`;
    $('#reing-un').textContent = `${un} ${un === 1 ? 'unidade' : 'unidades'}`;
    renderNotificacoes();
    aplicarPermissoes();
  }
  // uma notificação por item novo (e as de lote, de versões anteriores); a lista mostra as mais recentes
  function renderNotificacoes() {
    const porId = new Map(view.baixas.map(b => [b.id, b]));
    const lista = view.notificacoes.slice(0, NOTIF_MOSTRADAS);
    $('#notif-list').innerHTML = lista.length ? lista.map(n => {
      if (!n.baixaId) {
        const abertas = view.baixas.filter(b => b.planilhaId === n.planilhaId && pendenteReingresso(b));
        return `
          <tr class="${abertas.length ? 'pend' : 'ok'}">
            <td>${esc(fmtDataHora(n.criadaEm))}</td>
            <td>Lote: ${esc(n.baixas)} ${n.baixas === 1 ? 'baixa' : 'baixas'} (${esc(n.unidades)} un.)</td>
            <td>${esc((n.responsaveis || []).join(', ') || '—')}</td>
            <td class="arq" title="${esc(n.arquivo)}">${esc(n.arquivo)}</td>
            <td>${abertas.length ? `<span class="pend-txt">${abertas.length} ainda pendente${abertas.length === 1 ? '' : 's'}</span>` : 'sem pendências'}</td>
          </tr>`;
      }
      const b = porId.get(n.baixaId);
      const situacao = !b ? 'baixa removida'
        : confirmadoReingresso(b) ? `<span class="ok-txt">confirmado por ${esc(b.reingresso.por)} · ${esc(fmtBR(b.reingresso.data))}</span>`
        : '<span class="pend-txt">pendente</span>';
      return `
        <tr class="${b && pendenteReingresso(b) ? 'pend' : 'ok'}">
          <td>${esc(fmtDataHora(n.criadaEm))}</td>
          <td>${esc(n.sku)} · ${esc(n.quantidade)} un.</td>
          <td>${esc(n.responsavel || '—')}</td>
          <td class="arq" title="${esc(n.arquivo)}">${esc(n.arquivo)}</td>
          <td>${situacao}</td>
        </tr>`;
    }).join('')
      : '<tr><td colspan="5" class="empty">Nenhuma notificação ainda. Uma é gerada para cada item pendente de reingresso que tem origem preenchida.</td></tr>';
    if (baseLida) notificarNovas();
  }
  // aviso para todos que abrem o controle enquanto houver baixas pendentes de reingresso: mostra o último item pendente
  function renderAviso() {
    const pend = view.baixas.filter(pendenteReingresso);
    const porId = new Map(pend.map(b => [b.id, b]));
    const ultimo = view.notificacoes.find(n => n.baixaId && porId.has(n.baixaId));
    const b = ultimo && porId.get(ultimo.baixaId);
    $('#aviso-reingresso').hidden = !pend.length;
    if (pend.length) {
      const novo = b ? `Último item pendente de reingresso: ${b.sku} · ${b.quantidade} un. · ${b.responsavel || '—'} · planilha ${nomePlanilha(b)}.` : '';
      const total = `Pendentes no total: ${pend.length} ${pend.length === 1 ? 'baixa' : 'baixas'} (${unidadesDe(pend)} un.).`;
      $('#aviso-reingresso-txt').textContent = [novo, total, 'Confirme na aba Reingresso.'].filter(Boolean).join(' ');
    }
    const badge = $('#tab-badge-reingresso');
    badge.hidden = !pend.length;
    badge.textContent = pend.length ? String(pend.length) : '';
  }
  $('#reing-filtro').addEventListener('change', renderReingresso);
  $('#aviso-reingresso-ver').addEventListener('click', () => { $('#reing-filtro').value = 'pendentes'; showTab('reingresso'); });
  $('#reing-rows').addEventListener('click', async e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const id = tr.dataset.id;
    const b = view.baixas.find(x => x.id === id);
    if (!b) return;
    if (e.target.closest('[data-rconf]')) {
      if (!podeConfirmarReingresso()) { await avisar('Você não tem a função Responsável por reingresso. Peça a um administrador para marcar a função no cadastro.'); return; }
      const r = souAdmin() ? findResp(tr.querySelector('[data-rr="por"]')?.value || '') : meuResp();
      if (!r || !podeReingresso(r)) { await avisar('Escolha quem fez o reingresso (um responsável marcado como "Responsável por reingresso").'); return; }
      commit([{ t: 'set', c: 'baixas', id, patch: { reingresso: { por: r.nome, data: todayISO(), em: new Date().toISOString() } } }]);
      return;
    }
    if (e.target.closest('[data-rdesf]')) {
      if (!podeConfirmarReingresso()) return;
      if (!await confirmar(`Desfazer a confirmação do reingresso de ${b.sku}? A baixa volta para pendentes.`, 'Desfazer')) return;
      commit([{ t: 'set', c: 'baixas', id, patch: { reingresso: null } }]);
    }
  });

  // ---------- notificações do Chrome (com o controle aberto, inclusive em segundo plano) ----------
  const notificadas = new Set();   // notificações que este navegador já tratou
  let baseLida = false;
  const chromeOk = () => typeof window.Notification === 'function';
  const chromeAtivo = () => chromeOk() && window.Notification.permission === 'granted';
  function prefNotificar() {
    const p = usuario ? view.preferencias.find(x => x.id === usuario) : null;
    return p && p.notificar === 'meus' ? 'meus' : 'todos';
  }
  function renderChrome() {
    const st = $('#notif-chrome-st'), bt = $('#notif-ativar'), sel = $('#notif-pref');
    if (!chromeOk()) { st.textContent = 'Notificações do Chrome não estão disponíveis nesta tela.'; bt.hidden = true; }
    else if (window.Notification.permission === 'granted') { st.textContent = 'Notificações do Chrome ativas.'; bt.hidden = true; }
    else if (window.Notification.permission === 'denied') { st.textContent = 'Bloqueadas no Chrome: libere nas configurações do site.'; bt.hidden = true; }
    else { st.textContent = 'Ative para receber no Chrome.'; bt.hidden = false; }
    sel.value = prefNotificar();
  }
  function notificarNovas() {
    const novas = view.notificacoes.filter(n => n.baixaId && !notificadas.has(n.id));
    novas.forEach(n => notificadas.add(n.id));
    if (!novas.length || !chromeAtivo()) return;
    const meu = meuResp();
    const pref = prefNotificar();
    novas.slice().reverse().forEach(n => {   // da mais antiga para a mais nova
      if (pref === 'meus' && (!meu || norm(n.responsavel) !== norm(meu.nome))) return;
      try {
        new Notification('Reingresso pendente', {
          body: `${n.sku} · ${n.quantidade} un. · ${n.responsavel || '—'} · planilha ${n.arquivo}`,
          tag: n.id
        });
      } catch (err) { /* o navegador recusou a notificação nesta tela */ }
    });
  }
  // lista da aba Reingresso conforme o filtro "Mostrar"
  function listaReingresso() {
    const registradas = view.baixas.filter(b => b.planilhaId || confirmadoReingresso(b));
    const filtro = $('#reing-filtro').value;
    return filtro === 'pendentes' ? registradas.filter(pendenteReingresso)
      : filtro === 'confirmados' ? registradas.filter(confirmadoReingresso) : registradas;
  }
  $('#notif-ativar').addEventListener('click', async () => {
    if (chromeOk()) { try { await window.Notification.requestPermission(); } catch (err) { /* sem resposta do navegador */ } }
    renderChrome();
  });
  $('#notif-pref').addEventListener('change', e => {
    if (!usuario) return;
    commit([{ t: 'add', c: 'preferencias', rec: { id: usuario, notificar: e.target.value === 'meus' ? 'meus' : 'todos' } }]);
  });
  // limpar reingressos (só administradores): tira as baixas do filtro atual da fila e apaga as notificações delas
  $('#reing-limpar').addEventListener('click', async () => {
    if (!souAdmin()) return;
    const lista = listaReingresso();
    if (!lista.length) { await avisar('Não há reingressos neste filtro para limpar.'); return; }
    const ids = new Set(lista.map(b => b.id));
    const avisos = view.notificacoes.filter(n => n.baixaId && ids.has(n.baixaId)).map(n => n.id);
    const un = unidadesDe(lista);
    const msg = `Tirar ${lista.length} ${lista.length === 1 ? 'baixa' : 'baixas'} (${un} un.) da fila de reingresso e apagar as notificações delas? As baixas continuam em Baixas salvas. Não pode ser desfeito.`;
    if (!await confirmar(msg, 'Limpar reingressos', true)) return;
    commit([
      ...lista.map(b => ({ t: 'set', c: 'baixas', id: b.id, patch: { planilhaId: null, planilhaArq: null, reingresso: null } })),
      ...avisos.map(id => ({ t: 'del', c: 'notificacoes', id }))
    ]);
  });

  // limpar notificações de reingresso (só administradores): apaga as notificações guardadas; baixas e fila não mudam
  $('#notif-limpar').addEventListener('click', async () => {
    if (!souAdmin()) return;
    const todas = view.notificacoes.slice();
    if (!todas.length) { await avisar('Não há notificações de reingresso para limpar.'); return; }
    const msg = `Apagar ${todas.length} ${todas.length === 1 ? 'notificação' : 'notificações'} de reingresso? As baixas e a fila de reingresso não mudam. Não pode ser desfeito.`;
    if (!await confirmar(msg, 'Limpar notificações', true)) return;
    commit(todas.map(n => ({ t: 'del', c: 'notificacoes', id: n.id })));
  });

  // ---------- início ----------
  setInterval(poll, POLL_MS);
  carregarBaseSkus();
  setInterval(carregarBaseSkus, BASE_SKU_MINUTOS * 60000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushNow(); else poll(); });
  window.addEventListener('pagehide', flushNow);
  // se ainda há alterações não gravadas, avisa antes de fechar a página
  window.addEventListener('beforeunload', e => { if (pending.length || inFlight) { e.preventDefault(); e.returnValue = ''; } });
  renderAll();
  showTab('baixas', false);
  identificar();
  loadWithRetry();
})();
