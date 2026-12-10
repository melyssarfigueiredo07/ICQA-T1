(function(){
  "use strict";

  // ---------- window.GRID.state: armazenamento nativo do Grid, compartilhado e ao vivo ----------
  // Estado vazio de um time. Sempre listas NOVAS: reaproveitar um objeto padrão faria times novos
  // compartilharem as mesmas listas (e o que se cadastra num aparece no outro).
  function novoEstado(){ return { teamName:"", reps:[], tasks:[], pontos:[], lost:[], folgas:[], solicitacoes:[], escalaModo:"folga" }; }
  // O estado do Grid guarda um conjunto de dados por time: { times: { vinicius:{...}, harley:{...} } }.
  // Dados antigos (sem "times", direto na raiz) são lidos como Time Vinicius. `state` = dados do time ativo.
  var ICQA_AREA_FIXA = {
    "internas":"qualidade", "qp":"qualidade", "rk":"qualidade", "pdd":"qualidade", "pd":"qualidade", "cem":"qualidade",
    "inbound":"qualidade",
    "inbound audit":"inventario",
    "contagem":"inventario"
  };
  var TIMES = [
    {key:"vinicius", nome:"Time Vinicius", areaFixa:ICQA_AREA_FIXA, views:["equipe"]},
    {key:"harley", nome:"Time Harley", areaFixa:{}, views:["equipe"],
     seedTasks:["Contagem","Stock Audit","Lost","RR/ER","Hunter"]}
  ];
  var timeAtual = TIMES[0].key;
  var UNIFICADO = "unificado", modoUnificado = false; // "Calendário unificado" no seletor de time (não é um time)
  // Guias do Calendário unificado, na ordem da barra, e o filtro de time de cada uma (todos os times ou um só).
  var UNIFICADO_VIEWS = ["calendario","aniversarios"]; // Dimensionamento, Pontos alinhados e Controle de Lost não aparecem em turno nenhum
  var filtroTime = {calendario:"todos", aniversarios:"todos", dimensionamento:"todos"};
  var root = { times:{} };
  function timeDef(key){ var k = key||timeAtual; return TIMES.filter(function(t){ return t.key===k; })[0] || TIMES_BASE.filter(function(t){ return t.key===k; })[0] || TIMES[0]; }

  // ---------- turnos: cada pessoa vê só o turno em que está cadastrada ----------
  // O T1 são os times atuais (TIMES_BASE). Os demais turnos e suas pessoas ficam em root.turnos, no mesmo documento
  // do Grid. A separação é só na tela: quem consegue abrir o documento lê o estado inteiro.
  // Cada pessoa do turno tem um papel (TL ou PS) e, se for TL, as equipes que responde. TL e PS veem o turno inteiro.
  // Entrada pelo LDAP (tela de entrada), salva neste navegador por 1 hora. O LDAP não comprova identidade, e a tela avisa.
  // Administradores (turnos-config.js, também em LDAP) veem todos os turnos e cadastram as pessoas.
  // TIMES passa a ser só o turno ativo: o resto do painel já trabalha em cima dele.
  var TIMES_BASE = TIMES.slice();
  var TURNO_BASE = "T1", turnoAtivo = TURNO_BASE, turnoAplicado = false, TURNO_CHAVE = "painel-reps-turno";
  var LOGIN_CHAVE = "painel-reps-login", LOGIN_MS = 60 * 60 * 1000, LDAP_RE = /^[a-z0-9][a-z0-9._-]{1,39}$/;
  var sessao = null;  // {ldap, ate}: quem usa o painel neste navegador; ate = hora em que a entrada vence
  var pessoa = null;  // {ldap, admin, turnos}: o que essa pessoa vê
  var assinaturaEquipes = "", assinaturaAdmin = "";
  function separacaoLigada(){ return Array.isArray(window.PAINEL_ADMINS) && window.PAINEL_ADMINS.length > 0; }
  function ehAdmin(){ return !!(pessoa && pessoa.admin); }
  function ldapNorm(s){ return String(s == null ? "" : s).trim().toLowerCase(); }
  function ldapValido(s){ return LDAP_RE.test(ldapNorm(s)); }
  // Pessoas de um turno no formato do cadastro: {ldap, papel: "TL" ou "PS", equipes: [chaves]}.
  // Cadastro antigo (listas "tl" e "ps", só LDAP) vira pessoas sem equipe. E-mail não entra.
  function pessoasDoRegistro(t){
    t = t || {};
    if(Array.isArray(t.pessoas)){
      return t.pessoas.filter(function(p){ return p && ldapValido(p.ldap); }).map(function(p){
        return {ldap: ldapNorm(p.ldap), papel: p.papel === "PS" ? "PS" : "TL", equipes: Array.isArray(p.equipes) ? p.equipes.slice() : []};
      });
    }
    var antigas = [];
    (Array.isArray(t.tl) ? t.tl : []).forEach(function(l){ antigas.push({ldap: l, papel: "TL"}); });
    (Array.isArray(t.ps) ? t.ps : []).forEach(function(l){ antigas.push({ldap: l, papel: "PS"}); });
    return antigas.filter(function(p){ return ldapValido(p.ldap); }).map(function(p){ return {ldap: ldapNorm(p.ldap), papel: p.papel, equipes: []}; });
  }
  // Cadastro dos turnos para leitura (não grava nada). O T1 existe sempre e vem primeiro.
  function turnosCadastro(){
    var bruto = root && root.turnos && typeof root.turnos === "object" ? root.turnos : {}, out = {};
    var ids = [TURNO_BASE].concat(Object.keys(bruto).filter(function(id){ return id !== TURNO_BASE; }));
    ids.forEach(function(id){
      var t = bruto[id] || {};
      var antigo = !Array.isArray(t.pessoas);
      var emails = antigo ? (Array.isArray(t.tl) ? t.tl : []).concat(Array.isArray(t.ps) ? t.ps : []).filter(function(x){ return String(x).indexOf("@") > -1; }) : [];
      out[id] = {
        nome: t.nome || id,
        equipes: Array.isArray(t.equipes) ? t.equipes.filter(function(e){ return e && e.key && e.nome; }) : [],
        pessoas: pessoasDoRegistro(t),
        antigo: antigo,
        emailAntigo: emails.length
      };
    });
    return out;
  }
  // Times de um turno: no T1, os de TIMES_BASE; nos outros, os cadastrados pelo administrador (com todas as abas).
  function equipesDoTurno(id){
    var t = turnosCadastro()[id];
    var base = id === TURNO_BASE ? TIMES_BASE.slice() : [];
    // Times dos turnos: sem Dimensionamento, Pontos alinhados e Controle de Lost (o Calendário unificado fica com o turno).
    var extras = t ? t.equipes.map(function(e){ return {key: e.key, nome: e.nome, areaFixa: {}, views: ["equipe"]}; }) : [];
    return base.concat(extras);
  }
  // O que a pessoa vê: administrador, todos os turnos; TL ou PS, o turno inteiro em que está cadastrada.
  function acessoDe(ldap){
    var l = ldapNorm(ldap);
    if(!ldapValido(l)) return {ldap: "", admin: false, turnos: []};
    var admin = (window.PAINEL_ADMINS || []).map(ldapNorm).indexOf(l) > -1;
    var cad = turnosCadastro();
    var turnos = Object.keys(cad).filter(function(id){
      if(!equipesDoTurno(id).length) return false;
      return admin || cad[id].pessoas.some(function(p){ return p.ldap === l; });
    });
    turnos.sort(function(a, b){ return (a === TURNO_BASE ? 0 : 1) - (b === TURNO_BASE ? 0 : 1); });
    return {ldap: l, admin: admin, turnos: turnos};
  }
  // Põe os times do turno no lugar dos times ativos. "trocouTurno": o primeiro time do turno vira o ativo.
  function aplicarTurno(id, trocouTurno){
    turnoAtivo = id;
    document.body.classList.toggle("fora-t1", id !== TURNO_BASE);
    filtroTime = {calendario:"todos", aniversarios:"todos", dimensionamento:"todos"};
    document.querySelectorAll(".filtro-time").forEach(function(el){ delete el.dataset.atual; });
    var eq = equipesDoTurno(id);
    TIMES.length = 0;
    eq.forEach(function(t){ TIMES.push(t); });
    assinaturaEquipes = id + "|" + eq.map(function(t){ return t.key; }).join(",");
    if(trocouTurno || !TIMES.some(function(t){ return t.key === timeAtual; })) timeAtual = TIMES[0].key;
    limparFiltros();
    formAberto = {}; formAntes = {};
    dimUndo = null; dimMsg = "";
    usarDados(root);
    resetRepForm(); resetTaskForm(); resetPontoForm(); resetLostForm(); resetFolgaForm();
    formPadrao();
    buildTimeSel();
    renderAll();
    mostrarDiagnosticoDoTurno();
  }
  function lerTurnoSalvo(){ try { return localStorage.getItem(TURNO_CHAVE) || ""; } catch(e){ return ""; } }
  function guardarTurnoSalvo(id){ try { localStorage.setItem(TURNO_CHAVE, id); } catch(e){} }
  // Seletor de turno: aparece com a separação ligada. Com um turno só, fica desabilitado (mostra onde a pessoa está).
  function atualizarSeletorTurno(){
    var sel = document.getElementById("turnoSel");
    if(!sel) return;
    var mostrar = separacaoLigada() && !!pessoa && pessoa.turnos.length > 0;
    sel.style.display = mostrar ? "" : "none";
    if(!mostrar) return;
    var cad = turnosCadastro();
    sel.innerHTML = pessoa.turnos.map(function(id){ return '<option value="'+esc(id)+'">'+esc(cad[id].nome)+'</option>'; }).join("");
    sel.value = turnoAtivo;
    sel.disabled = pessoa.turnos.length < 2;
  }
  function trocarTurnoPelaTela(id){
    if(!pessoa || pessoa.turnos.indexOf(id) < 0 || id === turnoAtivo) return;
    guardarTurnoSalvo(id);
    aplicarTurno(id, true);
    chatConfigMostrar();
    document.getElementById("formsStatus").textContent = "Aguardando leitura de " + id + "…";
    formsAtualizarDaPlanilha(false);
    atualizarSeletorTurno();
    renderTurnosAdmin(false);
  }
  function bloquearPainel(msg){
    document.body.classList.add("gate-bloqueado");
    var el = document.getElementById("gateMsg");
    if(el){ el.textContent = msg; el.style.display = "block"; }
  }
  function liberarPainel(){
    document.body.classList.remove("gate-bloqueado");
    var el = document.getElementById("gateMsg");
    if(el){ el.textContent = ""; el.style.display = "none"; }
  }
  // ----- entrada pelo LDAP (tela de entrada) -----
  function lerSessao(){
    var s = null;
    try { s = JSON.parse(localStorage.getItem(LOGIN_CHAVE) || "null"); } catch(e){ s = null; }
    if(!s || typeof s !== "object" || !ldapValido(s.ldap) || !(s.ate > Date.now())) return null;
    if ((window.PAINEL_ADMINS || []).map(ldapNorm).indexOf(ldapNorm(s.ldap)) >= 0 && s.adminValidado !== true) return null;
    return {ldap: ldapNorm(s.ldap), ate: s.ate, adminValidado: s.adminValidado === true};
  }
  function gravarSessao(){ try { localStorage.setItem(LOGIN_CHAVE, JSON.stringify(sessao)); } catch(e){} }
  function apagarSessao(){ try { localStorage.removeItem(LOGIN_CHAVE); } catch(e){} }
  // Tela de entrada: enquanto estiver aberta, nada do painel aparece.
  function mostrarLogin(msg){
    var ov = document.getElementById("loginOverlay"), campo = document.getElementById("loginLdap"), erro = document.getElementById("loginErro");
    var jaAberta = !!ov && ov.style.display === "flex";
    document.body.classList.add("login-aberto", "gate-bloqueado");
    var gate = document.getElementById("gateMsg"); if(gate) gate.style.display = "none";
    if(ov) ov.style.display = "flex";
    if(erro && msg !== undefined) erro.textContent = msg;
    if(campo && !jaAberta) setTimeout(function(){ campo.focus(); }, 30);
  }
  function esconderLogin(){
    document.body.classList.remove("login-aberto");
    var ov = document.getElementById("loginOverlay");
    if(ov) ov.style.display = "none";
  }
  function entrarPainel(valor){
    var ldap = ldapNorm(valor);
    if(!ldap){ mostrarLogin("Digite seu LDAP."); return; }
    if(!ldapValido(ldap)){ mostrarLogin("Digite só o LDAP, sem @ nem espaços."); return; }
    var admin = (window.PAINEL_ADMINS || []).map(ldapNorm).indexOf(ldap) >= 0;
    if(admin){
      var campo = document.getElementById("loginSenha");
      if(!campo.value){ mostrarLogin("Digite a senha de administrador."); campo.focus(); return; }
      if(!window.crypto || !crypto.subtle){ mostrarLogin("Validação indisponível: abra o GRID em HTTPS."); return; }
      var senha = campo.value; campo.value = "";
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(senha)).then(function(buf){
        var hash = Array.prototype.map.call(new Uint8Array(buf), function(b){ return ("0"+b.toString(16)).slice(-2); }).join("");
        if(hash !== "05eef46598af4e14fd7ee75bd4c2f6b7903acb0858b1b20eaa0efb02225f77d8"){ mostrarLogin("Senha incorreta."); campo.focus(); return; }
        concluirEntrada(ldap, true);
      }).catch(function(){ mostrarLogin("Não foi possível validar a senha."); });
      return;
    }
    concluirEntrada(ldap, false);
  }
  function concluirEntrada(ldap, admin){
    sessao = {ldap: ldap, ate: Date.now() + LOGIN_MS, adminValidado: admin};
    gravarSessao();
    document.getElementById("loginLdap").value = "";
    esconderLogin();
    reavaliarAcesso();
    if(lido) formsLerTodos(true);
  }
  // Sair apaga a entrada e recarrega a página, para não sobrar na tela nada de quem saiu.
  function sairDoPainel(){
    apagarSessao();
    location.reload();
  }
  function atualizarQuemLogado(){
    var quem = document.getElementById("quemLogado"), sair = document.getElementById("btnSair");
    var mostrar = separacaoLigada() && !!sessao;
    if(quem){ quem.style.display = mostrar ? "" : "none"; quem.textContent = mostrar ? sessao.ldap : ""; }
    if(sair) sair.style.display = mostrar ? "" : "none";
  }
  // Ao abrir: com entrada válida neste navegador, segue; sem ela, pede o LDAP antes de mostrar qualquer coisa.
  function iniciarAcesso(){
    if(!separacaoLigada()) return;
    sessao = lerSessao();
    if(!sessao){ mostrarLogin(""); return; }
    bloquearPainel("Carregando o painel…");
  }
  // Decide o que esta pessoa vê. Roda depois de cada leitura do Grid, porque cadastro, pessoas e equipes podem ter mudado.
  // Antes da primeira leitura não decide nada: sem o cadastro, quem não é admin pareceria "sem turno".
  function reavaliarAcesso(){
    if(!separacaoLigada()){ document.body.classList.remove("sem-admin"); esconderLogin(); return; }
    atualizarQuemLogado();
    if(!sessao){ mostrarLogin(); return; }
    esconderLogin();
    if(!lido){ bloquearPainel("Carregando o painel…"); return; }
    pessoa = acessoDe(sessao.ldap);
    if(pessoa.admin && !sessao.adminValidado){ sessao = null; apagarSessao(); mostrarLogin("Entre novamente como administrador."); return; }
    document.body.classList.toggle("sem-admin", !pessoa.admin);
    atualizarVisibilidadeTurnosAdmin();
    if(!pessoa.turnos.length){
      bloquearPainel("Você não está cadastrado como TL ou PS de nenhum turno. Fale com o administrador do painel.");
      atualizarSeletorTurno();
      return;
    }
    liberarPainel();
    var quero = turnoAplicado ? turnoAtivo : (lerTurnoSalvo() || turnoAtivo);
    var escolhido = pessoa.turnos.indexOf(quero) > -1 ? quero : pessoa.turnos[0];
    var assinatura = escolhido + "|" + equipesDoTurno(escolhido).map(function(t){ return t.key; }).join(",");
    if(!turnoAplicado || assinatura !== assinaturaEquipes){
      turnoAplicado = true;
      aplicarTurno(escolhido, escolhido !== turnoAtivo);
    }
    atualizarSeletorTurno();
    renderTurnosAdmin(false);
  }

  // ----- painel do administrador: pessoas (TL ou PS) de cada turno, equipes e criação de turno -----
  var turnosAdminPreferencias = {};
  function chaveVisibilidadeTurnos(){ return "painel-reps-admin-oculto:" + (sessao ? sessao.ldap : ""); }
  function turnosAdminOculto(){
    var chave = chaveVisibilidadeTurnos();
    if(Object.prototype.hasOwnProperty.call(turnosAdminPreferencias, chave)) return turnosAdminPreferencias[chave];
    try { return localStorage.getItem(chave) === "1"; } catch(e){ return false; }
  }
  function atualizarVisibilidadeTurnosAdmin(){
    var painel = document.getElementById("turnosAdmin"), botao = document.getElementById("turnosAdminToggle");
    var admin = ehAdmin(), oculto = admin && turnosAdminOculto();
    if(painel) painel.style.display = admin && !oculto ? "" : "none";
    if(botao){
      botao.style.display = admin ? "" : "none";
      botao.textContent = oculto ? "Mostrar turnos e responsáveis" : "Ocultar turnos e responsáveis";
      botao.setAttribute("aria-expanded", String(admin && !oculto));
    }
  }
  function alternarTurnosAdmin(){
    if(!ehAdmin()) return;
    var chave = chaveVisibilidadeTurnos(), oculto = !turnosAdminOculto();
    turnosAdminPreferencias[chave] = oculto;
    try { localStorage.setItem(chave, oculto ? "1" : "0"); } catch(e){}
    atualizarVisibilidadeTurnosAdmin();
  }
  function registroTurno(id){
    if(!root.turnos || typeof root.turnos !== "object") root.turnos = {};
    if(!root.turnos[id]) root.turnos[id] = {nome: id, pessoas: [], equipes: []};
    return root.turnos[id];
  }
  function turnosMsg(texto){ var el = document.getElementById("turnosAdminMsg"); if(el) el.textContent = texto || ""; }
  // O cadastro inteiro, já no formato novo, pronto para gravar.
  function turnosParaGravar(){
    var cad = turnosCadastro(), out = {};
    Object.keys(cad).forEach(function(id){
      out[id] = {nome: cad[id].nome, equipes: cad[id].equipes, pessoas: cad[id].pessoas};
    });
    return out;
  }
  // Grava o cadastro com "patch" (só a chave "turnos", sem número de versão). Assim o Grid não recusa a gravação
  // por causa de outra alteração feita ao mesmo tempo, e as equipes não são mexidas. Ao confirmar, a tela adota
  // o estado que o Grid devolveu.
  function gravarTurnos(msg){
    if(!ehAdmin()) return;
    if(!lido){ turnosMsg("Ainda lendo o Grid. Tente de novo em alguns segundos."); return; }
    var enviado = turnosParaGravar();
    turnosMsg("Salvando no Grid…");
    window.GRID.state.patch({turnos: enviado}).then(function(res){
      return (res && res.state && res.state.times) ? res : window.GRID.state.get();
    }).then(function(res){
      aplicarLeitura(res);
      var gravado = JSON.stringify((res.state && res.state.turnos) || null) === JSON.stringify(enviado);
      turnosMsg(gravado ? msg : "Salvo, mas o Grid mostra outra versão do cadastro. Confira a lista.");
      renderTurnosAdmin(true);
    }).catch(function(err){
      console.error("Cadastro de turnos não gravado:", err);
      turnosMsg("Não salvou no Grid (" + erroGrid(err) + "). Tente de novo.");
    });
  }
  function turnoCardHTML(id, t){
    var eq = equipesDoTurno(id), nomeDe = {};
    eq.forEach(function(e){ nomeDe[e.key] = e.nome; });
    var tlDe = function(chave){
      return t.pessoas.filter(function(p){ return p.papel === "TL" && p.equipes.indexOf(chave) > -1; }).map(function(p){ return p.ldap; });
    };
    var equipesHTML = eq.map(function(e){
      var fixa = TIMES_BASE.some(function(b){ return b.key === e.key; });
      var tls = tlDe(e.key);
      return '<span class="turno-chip">' + esc(e.nome) + ' <small' + (tls.length ? '' : ' class="turno-sem"') + '>' +
        (tls.length ? 'TL: ' + esc(tls.join(", ")) : 'sem TL') + '</small>' +
        (fixa ? '' : ' <button type="button" class="turno-x" data-act="turno-equipe-remover" data-turno="' + esc(id) + '" data-key="' + esc(e.key) + '" title="Remover equipe" aria-label="Remover ' + esc(e.nome) + '">×</button>') +
      '</span>';
    }).join("");
    var pessoasHTML = t.pessoas.map(function(p){
      var onde = p.equipes.length ? p.equipes.map(function(k){ return nomeDe[k] || k; }).join(", ") : "turno inteiro";
      return '<div class="turno-pessoa"><b>' + esc(p.ldap) + '</b><span class="tag ' + (p.papel === "TL" ? "tag-teal" : "tag-amber") + '">' + p.papel + '</span>' +
        '<span class="hint">' + esc(onde) + '</span>' +
        '<button type="button" class="turno-x" data-act="turno-pessoa-remover" data-turno="' + esc(id) + '" data-ldap="' + esc(p.ldap) + '" title="Remover" aria-label="Remover ' + esc(p.ldap) + '">×</button></div>';
    }).join("") || '<div class="hint">Ninguém cadastrado neste turno ainda.</div>';
    var checks = eq.map(function(e){
      return '<label class="turno-check"><input type="checkbox" data-pessoa-equipe value="' + esc(e.key) + '"> ' + esc(e.nome) + '</label>';
    }).join("");
    var nTL = t.pessoas.filter(function(p){ return p.papel === "TL"; }).length, nPS = t.pessoas.length - nTL;
    var inicial = id === TURNO_BASE && (window.PAINEL_LISTA_INICIAL_T1 || []).length;
    var alerta = t.emailAntigo ? '<div class="turno-alerta">' + t.emailAntigo + ' cadastro(s) com e-mail foram descartados: cadastre de novo com o LDAP.</div>' : '';
    return '<div class="turno-card" data-turno="' + esc(id) + '">' +
      '<div class="turno-card-head"><b>' + esc(t.nome) + '</b><span class="hint">' + eq.length + ' equipe(s) · ' + nTL + ' TL · ' + nPS + ' PS</span></div>' +
      alerta +
      (inicial ? '<div class="turno-inicial"><span class="hint">Lista inicial do T1 pronta (' + window.PAINEL_LISTA_INICIAL_T1.length + ' pessoas).</span>' +
        ' <button type="button" class="btn btn-primary" data-act="turno-lista-inicial" data-turno="' + esc(id) + '">Aplicar lista inicial do T1</button></div>' : '') +
      '<div class="turno-chips">' + equipesHTML + '</div>' +
      '<div class="turno-pessoas">' + pessoasHTML + '</div>' +
      '<div class="turno-add">' +
        '<div class="turno-add-linha">' +
          '<div class="field"><label>LDAP</label><input type="text" data-pessoa-ldap placeholder="ldap"></div>' +
          '<div class="field"><label>Papel</label><select data-pessoa-papel><option value="TL">TL</option><option value="PS">PS</option></select></div>' +
          '<div class="field" style="flex:0;"><label>&nbsp;</label><button type="button" class="btn btn-primary" data-act="turno-pessoa-add" data-turno="' + esc(id) + '">Adicionar pessoa</button></div>' +
        '</div>' +
        '<div class="turno-checks"><span class="hint">Equipes: o TL marca a equipe que responde. O PS deixa vazio para ver o turno inteiro.</span><div>' + checks + '</div></div>' +
      '</div>' +
      '<div class="turno-novo-equipe"><div class="field grow2"><label>Nova equipe</label><input type="text" data-turno-equipe placeholder="Nome da equipe"></div>' +
        '<div class="field" style="flex:0;"><label>&nbsp;</label><button type="button" class="btn" data-act="turno-equipe-add" data-turno="' + esc(id) + '">Adicionar equipe</button></div></div>' +
    '</div>';
  }
  // Redesenha só quando o cadastro mudou: senão some o que o administrador está digitando a cada leitura.
  function renderTurnosAdmin(forcar){
    var lista = document.getElementById("turnosAdminLista");
    if(!lista || !ehAdmin()) return;
    var cad = turnosCadastro(), assinatura = JSON.stringify(cad);
    if(!forcar && assinatura === assinaturaAdmin) return;
    assinaturaAdmin = assinatura;
    lista.innerHTML = Object.keys(cad).map(function(id){ return turnoCardHTML(id, cad[id]); }).join("");
  }
  function turnoPessoaAdicionar(id, card){
    if(!ehAdmin() || !card) return;
    var ldap = ldapNorm(card.querySelector("[data-pessoa-ldap]").value);
    var papel = card.querySelector("[data-pessoa-papel]").value === "PS" ? "PS" : "TL";
    var equipes = Array.prototype.map.call(card.querySelectorAll("[data-pessoa-equipe]:checked"), function(c){ return c.value; });
    if(!ldapValido(ldap)){ turnosMsg("Digite o LDAP: só o login, sem @ nem espaços."); return; }
    if(papel === "TL" && !equipes.length){ turnosMsg("Um TL responde por equipe: marque ao menos uma equipe para ele."); return; }
    var reg = registroTurno(id);
    var lista = pessoasDoRegistro(reg).filter(function(p){ return p.ldap !== ldap; });
    lista.push({ldap: ldap, papel: papel, equipes: papel === "TL" ? equipes : []});
    reg.pessoas = lista;
    gravarTurnos(ldap + " cadastrado como " + papel + " no " + reg.nome + ".");
  }
  function turnoPessoaRemover(id, ldap){
    if(!ehAdmin()) return;
    var reg = registroTurno(id);
    reg.pessoas = pessoasDoRegistro(reg).filter(function(p){ return p.ldap !== ldap; });
    gravarTurnos(ldap + " removido do " + reg.nome + ".");
  }
  // Aplica a lista inicial do T1 (turnos-config.js): troca as pessoas do T1 pelas da lista.
  function turnoListaInicial(id){
    if(!ehAdmin() || id !== TURNO_BASE) return;
    var lista = window.PAINEL_LISTA_INICIAL_T1 || [];
    if(!lista.length){ turnosMsg("A lista inicial do T1 não está configurada."); return; }
    var pessoas = lista.filter(function(p){ return p && ldapValido(p.ldap); }).map(function(p){
      var eq = (Array.isArray(p.equipes) ? p.equipes : []).filter(function(k){ return TIMES_BASE.some(function(b){ return b.key === k; }); });
      return {ldap: ldapNorm(p.ldap), papel: p.papel === "PS" ? "PS" : "TL", equipes: p.papel === "PS" ? [] : eq};
    });
    var reg = registroTurno(id);
    reg.pessoas = pessoas;
    gravarTurnos("Lista inicial do T1 aplicada: " + pessoas.length + " pessoas.");
  }
  function turnoAdicionarEquipe(id, card){
    if(!ehAdmin() || !card) return;
    var campo = card.querySelector("[data-turno-equipe]");
    var nome = String(campo.value || "").trim().replace(/\s+/g, " ");
    if(!nome){ turnosMsg("Digite o nome da equipe."); return; }
    var reg = registroTurno(id);
    if(equipesDoTurno(id).some(function(t){ return normNome(t.nome) === normNome(nome); })){ turnosMsg("Já existe a equipe \"" + nome + "\" no " + reg.nome + "."); return; }
    reg.equipes = (reg.equipes || []).concat([{key: "eq-" + uid(), nome: nome}]);
    campo.value = "";
    gravarTurnos("Equipe \"" + nome + "\" adicionada ao " + reg.nome + ".");
  }
  function turnoRemoverEquipe(id, key){
    if(!ehAdmin()) return;
    var eq = equipesDoTurno(id), alvo = eq.filter(function(t){ return t.key === key; })[0];
    if(!alvo) return;
    if(TIMES_BASE.some(function(t){ return t.key === key; })){ turnosMsg("As equipes do T1 não são removidas por aqui."); return; }
    if(eq.length < 2){ turnosMsg("O turno precisa ter pelo menos uma equipe."); return; }
    var reg = registroTurno(id);
    reg.equipes = (reg.equipes || []).filter(function(e){ return e.key !== key; });
    reg.pessoas = pessoasDoRegistro(reg).map(function(p){
      return {ldap: p.ldap, papel: p.papel, equipes: p.equipes.filter(function(k){ return k !== key; })};
    });
    gravarTurnos("Equipe \"" + alvo.nome + "\" removida do " + reg.nome + ". Os dados dela continuam no Grid, só deixam de aparecer.");
  }
  function turnoCriar(){
    if(!ehAdmin()) return;
    var campoNome = document.getElementById("turnoNovoNome"), campoEq = document.getElementById("turnoNovoEquipes");
    var nome = String(campoNome.value || "").trim().replace(/\s+/g, " ");
    if(!nome){ turnosMsg("Digite o nome do turno, por exemplo T2."); return; }
    var cad = turnosCadastro();
    if(Object.keys(cad).some(function(id){ return normNome(id) === normNome(nome); })){ turnosMsg("Já existe o turno " + nome + "."); return; }
    var nomes = [], vistos = {};
    String(campoEq.value || "").split(",").forEach(function(s){
      var n = s.trim().replace(/\s+/g, " "), k = normNome(n);
      if(n && !vistos[k]){ vistos[k] = true; nomes.push(n); }
    });
    if(!nomes.length){ turnosMsg("Informe pelo menos uma equipe para o turno, separadas por vírgula."); return; }
    var reg = registroTurno(nome);
    reg.nome = nome; reg.pessoas = [];
    reg.equipes = nomes.map(function(n){ return {key: "eq-" + uid(), nome: n}; });
    campoNome.value = ""; campoEq.value = "";
    gravarTurnos(nome + " criado com " + nomes.length + " equipe(s). Agora cadastre as pessoas (TL e PS).");
  }
  var state = novoEstado();
  var editing = { rep:null, ponto:null, lost:null, task:null, folga:null };
  var pollTimer = null;
  var saveTimer = null;
  var lastUpdatedAt = null;

  var VIEWS = [
    {key:"equipe", label:"Equipe"},
    {key:"dimensionamento", label:"Dimensionamento"},
    {key:"calendario", label:"Calendário"},
    {key:"aniversarios", label:"Aniversários"}
  ];

  var Cal = window.EscalaCal;
  var STATUS_LABEL = {ativo:"Ativo", folga:"Folga", ferias:"Férias", licenca:"Licença", afastado:"Afastado", treinamento:"Treinamento"};
  var STATUS_TAG = {ativo:"tag-green", folga:"tag-folga", ferias:"tag-ferias", licenca:"tag-licenca", afastado:"tag-rust", treinamento:"tag-treino"};
  var ESC_COR = {A:"var(--rust)", B:"var(--escB)", C:"var(--escC)", D:"var(--escD)"};
  var dimDate = null, dimFollow = true, dimFiltro = "todos", lastToday = null;
  var dimView = "cards", dimUndo = null, dimMsg = "";
  var dimArea = "todas"; // "todas" | "inventario" | "qualidade": quais áreas aparecem no Dimensionamento
  var CATEGORIA_LABEL = {inventario:"Inventário", qualidade:"Qualidade", ps_operacoes:"PS Operação", ps_icqa:"PS ICQA", insumos:"Insumo"};
  var CLASSE_LABEL = {rep:"Rep", ps:"PS"};
  var CLASSE_TAG = {rep:"tag-teal", ps:"tag-amber"};
  var ESCALAS = ["A","B","C","D"];

  function uid(){ return Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
  function esc(s){
    return String(s==null?"":s).replace(/[&<>"']/g, function(c){
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
    });
  }
  function fmtDate(d){
    if(!d) return "—";
    var parts = d.split("-");
    if(parts.length!==3) return d;
    return parts[2]+"/"+parts[1]+"/"+parts[0];
  }
  function fmtMoney(v){
    v = Number(v)||0;
    return "R$ " + v.toLocaleString("pt-BR", {minimumFractionDigits:2, maximumFractionDigits:2});
  }
  function todayISO(){
    var d = new Date();
    var m = String(d.getMonth()+1).padStart(2,"0");
    var day = String(d.getDate()).padStart(2,"0");
    return d.getFullYear()+"-"+m+"-"+day;
  }
  function escRank(e){
    if(!e) return 1000;
    var i = ESCALAS.indexOf(e);
    return i>-1 ? i : 100;
  }
  // Ordena sem alterar state.reps: escala A→D (outras, depois "sem escala"), depois ordem alfabética.
  function sortReps(list){
    return list.slice().sort(function(a,b){
      var ea = a.escala||"", eb = b.escala||"";
      var ra = escRank(ea), rb = escRank(eb);
      if(ra!==rb) return ra-rb;
      if(ra===100 && ea!==eb) return ea.localeCompare(eb, "pt-BR");
      return String(a.nome||"").localeCompare(String(b.nome||""), "pt-BR", {sensitivity:"base"});
    });
  }
  function repClasse(r){ return r && r.classe==="ps" ? "ps" : "rep"; }
  // Versão anterior gravava "PS Operação"/"PS ICQA" em `classe`; agora isso é a Área e `classe` é Rep/PS.
  function migrateReps(){
    (state.reps||[]).forEach(function(r){
      if(r.classe==="ps_operacoes" || r.classe==="ps_icqa"){ r.categoria = r.classe; r.classe = "ps"; }
    });
  }
  function repInitials(nome){
    var p = String(nome||"?").trim().split(/\s+/);
    return ((p[0]||"?")[0] + (p.length>1 ? p[p.length-1][0] : "")).toUpperCase();
  }
  // HV e uma regra derivada da admissao, nao uma permissao manual.
  function acessoHVAutomatico(admissao, hoje){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(admissao || "")) return "nao";
    var a = admissao.split("-").map(Number);
    var origem = new Date(a[0], a[1]-1, a[2]);
    if(origem.getFullYear()!==a[0] || origem.getMonth()!==a[1]-1 || origem.getDate()!==a[2]) return "nao";
    var limite = new Date(a[0], a[1]+2, 1);
    var ultimo = new Date(limite.getFullYear(), limite.getMonth()+1, 0).getDate();
    var data = limite.getFullYear()+"-"+String(limite.getMonth()+1).padStart(2,"0")+"-"+String(Math.min(a[2],ultimo)).padStart(2,"0");
    return (hoje || todayISO()) >= data ? "sim" : "nao";
  }
  function atualizarHVFormulario(){
    document.getElementById("repAcessoHV").value = acessoHVAutomatico(document.getElementById("repAdmissao").value);
  }
  function atualizarHVRegistros(){
    Object.keys(root.times || {}).forEach(function(k){
      (root.times[k].reps || []).forEach(function(r){ r.acessoHV = acessoHVAutomatico(r.admissao); });
    });
  }
  function repFlags(r){
    var f = [];
    if(acessoHVAutomatico(r.admissao)==="sim") f.push("Acesso ao HV");
    if(repClasse(r)==="rep"){
      if(r.terceiraContagem==="sim") f.push("3ª contagem");
      if(r.maquina==="sim") f.push("Máquina");
    }
    return f;
  }
  function repSkillNames(r){
    if(repEhPS(r)) return [];
    return (r.skills||[]).map(function(tid){
      var t = state.tasks.find(function(x){return x.id===tid;});
      return t ? t.nome : "";
    }).filter(Boolean);
  }
  // Fim inclusivo: início + duração - 1 (ex.: 10/10 com 30 dias termina em 08/11; retorno em 09/11).
  function afastFim(r){
    if(!r || !r.afastInicio || !(Number(r.afastDias)>0)) return "";
    return Cal.addDays(r.afastInicio, Number(r.afastDias)-1);
  }
  function plural(n, um, varios){ return n + " " + (n===1 ? um : varios); }
  // Tempo de casa até hoje, pela data de admissão. curto=true mostra só as duas maiores unidades (card).
  function tempoCasaTexto(r, curto){
    if(!r.admissao) return "";
    var d = Cal.diferenca(r.admissao, todayISO());
    if(!d) return "";
    if(d.negativo) return "Começa em " + plural(d.totalDias, "dia", "dias");
    var p = [];
    if(d.anos>0) p.push(plural(d.anos, "ano", "anos"));
    if(d.meses>0) p.push(plural(d.meses, "mês", "meses"));
    if(d.dias>0) p.push(plural(d.dias, "dia", "dias"));
    if(p.length===0) return "Admitido hoje";
    if(curto) p = p.slice(0,2);
    return p.length>1 ? p.slice(0,-1).join(", ") + " e " + p[p.length-1] : p[0];
  }
  function diasDeCasaTexto(r){
    var d = r.admissao ? Cal.diferenca(r.admissao, todayISO()) : null;
    return d && !d.negativo ? d.totalDias.toLocaleString("pt-BR") + " dias" : "";
  }
  function periodoTexto(r){
    var fim = afastFim(r);
    return fim ? fmtDate(r.afastInicio)+" → "+fmtDate(fim)+" · "+Number(r.afastDias)+" d" : "";
  }
  // Situação PELA ESCALA em uma data: férias/licença (dentro do período), afastado, ou conforme a escala (ativo/folga).
  // Não considera as folgas extras (banco de horas / troca de folga): ver effStatus.
  function baseStatus(r, iso){
    var st = r.status || "ativo";
    if(st==="afastado") return "afastado";
    if(st==="ferias" || st==="licenca"){
      var fim = afastFim(r);
      if(!fim) return st;
      if(iso>=r.afastInicio && iso<=fim) return st;
    }
    if(feriasDe(r, iso)) return "ferias"; // férias agendadas no Calendário
    if(treinoDe(r, iso)) return "treinamento"; // treinamento agendado: a pessoa não conta como trabalhando
    if(ESCALAS.indexOf(r.escala)>-1){
      var marcado = Cal.isMarcado(r.escala, iso);
      var folga = modoEscalaDe(r)==="trabalho" ? !marcado : marcado;
      return folga ? "folga" : "ativo";
    }
    return "ativo";
  }
  // ---------- folgas extras: banco de horas e troca de folga ----------
  // state.folgas: { id, repId, tipo:"banco", data, dataFim?, obs }  → folga extra em [data, dataFim]
  //               { id, repId, tipo:"troca", dataFolga, dataTrabalho, obs } → trabalha em dataTrabalho (era folga)
  //                                                                            e folga em dataFolga (era dia de trabalho)
  //               { id, repId, tipo:"ferias", data, dias, obs } → férias de `data` por `dias` dias (fim = data + dias − 1)
  //               { id, repId, tipo:"treinamento", data, dataFim?, obs } → fora da contagem de trabalho em [data, dataFim]
  // O efeito é sempre calculado sobre a situação pela escala (nunca soma/subtrai "no escuro"): folga extra só
  // vale em dia de trabalho e a troca só vale em dia de folga; fora disso o agendamento fica "sem efeito".
  var folgaIgnorar = ""; // id ignorado ao simular (edição/prévia no formulário)
  // Férias agendadas: fim inclusivo = início + dias − 1 (mesma regra das férias do cadastro do rep).
  function feriasFim(f){
    var n = Math.floor(Number(f && f.dias));
    return (f && isoOk(f.data) && n>=1) ? Cal.addDays(f.data, n-1) : "";
  }
  function feriasDe(r, iso){
    var L = state.folgas || [];
    for(var i=0;i<L.length;i++){
      var f = L[i];
      if(!f || f.tipo!=="ferias" || f.repId!==r.id || f.id===folgaIgnorar) continue;
      var fim = feriasFim(f);
      if(fim && iso>=f.data && iso<=fim) return f;
    }
    return null;
  }
  // Treinamento agendado que cobre o dia (ou null). Vale como as férias: o dia não conta como trabalhando.
  function treinoDe(r, iso){
    var L = state.folgas || [];
    for(var i=0;i<L.length;i++){
      var f = L[i];
      if(!f || f.tipo!=="treinamento" || f.repId!==r.id || f.id===folgaIgnorar) continue;
      var fim = f.dataFim || f.data;
      if(isoOk(f.data) && iso>=f.data && iso<=fim) return f;
    }
    return null;
  }
  function ajusteAplicado(r, iso, base){
    var L = state.folgas || [];
    for(var i=0;i<L.length;i++){
      var f = L[i], tipo = null;
      if(!f || f.repId!==r.id || f.id===folgaIgnorar) continue;
      if(f.tipo==="troca"){
        if(iso===f.dataFolga) tipo = "troca-folga";
        else if(iso===f.dataTrabalho) tipo = "troca-trabalho";
      }else if(f.tipo==="banco" && f.data && iso>=f.data && iso<=(f.dataFim||f.data)){
        tipo = "banco";
      }
      if(!tipo) continue;
      if(tipo==="troca-trabalho" ? base==="folga" : base==="ativo") return {tipo:tipo, f:f};
    }
    return null;
  }
  // Ajuste extra que está valendo para o rep nessa data (ou null).
  function extraDe(r, iso){
    var base = baseStatus(r, iso);
    return (base==="ativo" || base==="folga") ? ajusteAplicado(r, iso, base) : null;
  }
  // Situação real em uma data: a da escala, já contando folga de banco de horas e troca de folga.
  function effStatus(r, iso){
    var base = baseStatus(r, iso);
    if(base!=="ativo" && base!=="folga") return base;
    var aj = ajusteAplicado(r, iso, base);
    if(!aj) return base;
    return aj.tipo==="troca-trabalho" ? "ativo" : "folga";
  }
  var EXTRA_NOTA = {"banco":"Folga extra · banco de horas", "troca-folga":"Folga extra · troca de folga", "troca-trabalho":"Trabalha · troca de folga"};
  function statusNote(r, iso){
    var ex = extraDe(r, iso);
    if(ex) return EXTRA_NOTA[ex.tipo];
    var st = effStatus(r, iso);
    if(st==="ativo") return "";
    var fim = "";
    if(st==="ferias"){ var fa = feriasDe(r, iso); fim = fa ? feriasFim(fa) : afastFim(r); }
    else if(st==="licenca"){ fim = afastFim(r); }
    else if(st==="treinamento"){ var tr = treinoDe(r, iso); fim = tr ? (tr.dataFim||"") : ""; }
    return STATUS_LABEL[st] + (fim ? " até "+fmtDate(fim) : "");
  }
  // Rótulo curto da situação (tags): troca "Folga" por "Folga extra" / "Trabalha (troca)" quando for o caso.
  function statusRotulo(r, iso){
    var ex = extraDe(r, iso);
    if(ex) return ex.tipo==="troca-trabalho" ? "Trabalha (troca)" : "Folga extra";
    return STATUS_LABEL[effStatus(r, iso)];
  }
  // Áreas usadas para separar quem está presente (Área cadastrada do rep). Fora dessas vai em "Sem área".
  var AREAS_PRESENCA = ["inventario","qualidade","ps_operacoes","ps_icqa","insumos"];
  var AREA_CURTA = {inventario:"Inv", qualidade:"Qual", ps_operacoes:"PS Op", ps_icqa:"PS ICQA", insumos:"Insumo", outra:"Outras"};
  var AREA_MINI = {inventario:"Inv", qualidade:"Qual", ps_operacoes:"Op", ps_icqa:"ICQA", insumos:"Ins", outra:"Out"}; // rótulo dos blocos pequenos do calendário
  function areaDe(r){ return AREAS_PRESENCA.indexOf(r.categoria)>-1 ? r.categoria : "outra"; }
  function areaNome(k){ return k==="outra" ? "Sem área" : (CATEGORIA_LABEL[k]||k); }
  function areaEhPS(k){ return k.indexOf("ps_")===0; }
  // Cada área tem uma cor própria em todo o painel (classe a-inv, a-qual, a-psop, a-psicqa, a-outra).
  var AREA_ID = {inventario:"inv", qualidade:"qual", ps_operacoes:"psop", ps_icqa:"psicqa", insumos:"insumos"};
  function areaCls(k){ return "a-"+(AREA_ID[k]||"outra"); }
  function areaCor(k){ return "var(--"+areaCls(k)+")"; }
  // Pessoas em um dia, TODAS as classes (rep e PS), com a quebra por Área cadastrada:
  // pela escala, folgas extras, trocas e total. Invariante: total = base − banco − trocaFolga + trocaTrab.
  // areas[k] = {key, cad (cadastrados), ps (quantos são PS), base, total (presentes)}.
  function contagemDia(iso){
    var c = {iso:iso, base:0, total:0, banco:[], trocaFolga:[], trocaTrab:[], ausentes:[], areas:{}};
    sortReps(state.reps).forEach(function(r){
      var k = areaDe(r), a = c.areas[k] || (c.areas[k] = {key:k, cad:0, ps:0, base:0, total:0});
      a.cad++; if(repEhPS(r)) a.ps++;
      var b = baseStatus(r, iso);
      var ex = (b==="ativo" || b==="folga") ? ajusteAplicado(r, iso, b) : null;
      if(b==="ativo"){ c.base++; a.base++; }
      if(b==="ferias" || b==="licenca") c.ausentes.push({r:r, tipo:b});
      var eff = ex ? (ex.tipo==="troca-trabalho" ? "ativo" : "folga") : b;
      if(eff==="ativo"){ c.total++; a.total++; }
      if(ex) (ex.tipo==="banco" ? c.banco : ex.tipo==="troca-folga" ? c.trocaFolga : c.trocaTrab).push({r:r, f:ex.f});
    });
    return c;
  }
  // Áreas que têm gente cadastrada, na ordem de exibição.
  function areasDoDia(cd){
    return AREAS_PRESENCA.concat(["outra"]).filter(function(k){ return cd.areas[k]; }).map(function(k){ return cd.areas[k]; });
  }
  // Tarefas com área fixa: só reps dessa Área entram no dimensionamento (nome sem acento/maiúscula).

  function normNome(s){
    return String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  }
  function areaFixa(nome){ return timeDef().areaFixa[normNome(nome)] || ""; }
  function tarefaArea(t){ return areaFixa(t.nome) || t.categoria || "inventario"; }
  function repEhPS(r){ return repClasse(r)==="ps" || String(r.categoria||"").indexOf("ps_")===0; }
  // PS não participa de nenhuma tarefa. Em tarefa de área fixa, só reps daquela Área.
  function repElegivel(t, r){
    if(repEhPS(r)) return false;
    var f = areaFixa(t.nome);
    return !f || r.categoria===f;
  }
  function repMotivoFora(r){ return repEhPS(r) ? "PS não considerado" : "fora da área"; }
  // Time novo: cria as tarefas iniciais uma única vez (ids fixos, então dois acessos simultâneos não duplicam).
  function seedTasks(key){
    var seed = timeDef(key).seedTasks;
    if(!seed || state.seeded) return;
    state.seeded = true;
    if(!(state.tasks||[]).length){
      state.tasks = seed.map(function(nome){
        return {id:"seed-"+normNome(nome).replace(/[^a-z0-9]+/g,"-"), nome:nome, categoria:"inventario", repIds:[]};
      });
    }
  }
  function migrateTasks(){
    seedTasks();
    var ps = {}, byId = {};
    (state.reps||[]).forEach(function(r){ byId[r.id] = r; if(repEhPS(r)){ ps[r.id] = true; if((r.skills||[]).length) r.skills = []; } });
    (state.tasks||[]).forEach(function(t){
      var f = areaFixa(t.nome); if(f) t.categoria = f;
      if((t.repIds||[]).some(function(rid){return ps[rid];})) t.repIds = t.repIds.filter(function(rid){return !ps[rid];});
      // tarefa de área fixa: reps de outra área saem das marcações
      if(f && (t.repIds||[]).some(function(rid){ return byId[rid] && !repElegivel(t, byId[rid]); })){
        t.repIds = t.repIds.filter(function(rid){ return !byId[rid] || repElegivel(t, byId[rid]); });
      }
    });
  }
  function repName(id){
    var r = state.reps.find(function(x){return x.id===id;});
    return r ? r.nome : "(rep removido)";
  }
  function showFormError(id, msg){
    var el = document.getElementById(id);
    if(!el) return;
    el.textContent = msg;
    el.style.display = "block";
  }
  function clearFormError(id){
    var el = document.getElementById(id);
    if(!el) return;
    el.style.display = "none";
  }

  // ---------- feedback visual: aviso rápido, estado da gravação e destaque do que mudou ----------
  var toastTimer = null;
  function toast(msg, tipo){
    var el = document.getElementById("toast");
    if(!el) return;
    el.textContent = msg;
    el.className = "toast show" + (tipo ? " "+tipo : "");
    if(toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ el.classList.remove("show"); }, 2800);
  }
  var saveEstadoTimer = null;
  function setSaveState(s){ // "pend" (salvando) | "ok" | "err" | "idle" (escondido)
    var el = document.getElementById("saveState");
    if(!el) return;
    el.dataset.s = s;
    el.querySelector(".ss-txt").textContent = s==="pend" ? "Salvando…" : (s==="err" ? "Não salvo" : "Salvo");
    if(saveEstadoTimer){ clearTimeout(saveEstadoTimer); saveEstadoTimer = null; }
    if(s==="ok") saveEstadoTimer = setTimeout(function(){ el.dataset.s = "idle"; }, 4000);
  }
  function reduzMov(){ return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); }
  function alturaNav(){ var n = document.getElementById("subnav"); return n ? n.offsetHeight : 0; }
  // Rola até o item (se estiver fora da tela) e pisca para mostrar o que acabou de mudar.
  function destacar(chave, rolar){
    var el = null;
    try{ el = document.querySelector('[data-key="'+String(chave).replace(/["\\]/g, "\\$&")+'"]'); }catch(e){}
    if(!el) return;
    if(rolar){
      var r = el.getBoundingClientRect(), vh = window.innerHeight || document.documentElement.clientHeight || 0;
      if(r.top < alturaNav()+16 || r.bottom > vh-24) el.scrollIntoView({block:"center", behavior: reduzMov() ? "auto" : "smooth"});
    }
    el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
  }

  // ---------- formulários recolhíveis (mesmo padrão nas 5 abas) ----------
  // Abrem sozinhos só quando a lista está vazia (primeiro uso); depois valem a escolha da pessoa.
  // "Editar" abre o formulário e, ao salvar ou cancelar, ele volta a ficar como estava.
  var FORMS = {
    rep:   {painel:"repFormPanel",   foco:"repNome",    lista:function(){ return state.reps; }},
    task:  {painel:"taskFormPanel",  foco:"taskNome",   lista:function(){ return state.tasks; }},
    folga: {painel:"folgaFormPanel", foco:"folgaRep",   lista:function(){ return state.folgas||[]; }},
    ponto: {painel:"pontoFormPanel", foco:"pontoTexto", lista:function(){ return state.pontos; }},
    lost:  {painel:"lostFormPanel",  foco:"lostMu",     lista:function(){ return state.lost; }}
  };
  var formAberto = {}; // escolha atual de cada formulário (true = aberto); ausente = ainda não decidido
  var formAntes = {};  // como o formulário estava antes de abrir só para editar
  function aplicarForm(k){
    var p = document.getElementById(FORMS[k].painel);
    if(!p) return;
    var aberto = !!formAberto[k], b = p.querySelector(".form-head");
    p.classList.toggle("collapsed", !aberto);
    b.setAttribute("aria-expanded", aberto ? "true" : "false");
    b.querySelector(".fh-state").textContent = aberto ? "Ocultar" : "Abrir";
  }
  function aplicarForms(){ Object.keys(FORMS).forEach(aplicarForm); }
  function formPadrao(){
    Object.keys(FORMS).forEach(function(k){ if(formAberto[k]===undefined) formAberto[k] = FORMS[k].lista().length===0; });
    aplicarForms();
  }
  function abrirForm(k, foco){
    formAberto[k] = true; aplicarForm(k);
    if(!foco) return;
    var el = document.getElementById(FORMS[k].foco), p = document.getElementById(FORMS[k].painel);
    if(el && el.focus) el.focus({preventScroll:true});
    if(p && p.scrollIntoView){
      var rr = p.getBoundingClientRect(), vh = window.innerHeight || document.documentElement.clientHeight || 0;
      if(rr.top < alturaNav() || rr.top > vh-140) p.scrollIntoView({block:"start", behavior: reduzMov() ? "auto" : "smooth"});
    }
  }
  function alternarForm(k){
    if(formAberto[k]){ formAberto[k] = false; aplicarForm(k); }
    else abrirForm(k, true);
  }
  function abrirParaEditar(k){
    if(formAntes[k]===undefined) formAntes[k] = !!formAberto[k];
    abrirForm(k, true);
  }
  function fecharAposEditar(k){
    if(formAntes[k]===undefined) return;
    formAberto[k] = formAntes[k]; delete formAntes[k]; aplicarForm(k);
  }

  function scheduleSave(){
    if(saveTimer) clearTimeout(saveTimer);
    setSaveState("pend");
    saveTimer = setTimeout(function(){ saveTimer = null; persist(); }, 250);
  }
  var lido = false; // só grava depois de ter lido o estado do Grid com sucesso (senão sobrescreveria com vazio)
  function aviso(msg){
    var el = document.getElementById("avisoGrid");
    if(!el) return;
    el.textContent = msg || "";
    el.style.display = msg ? "block" : "none";
  }
  var gravando = 0; // gravações em andamento (o "Salvo" só aparece quando não resta nenhuma)
  function persist(){
    if(!lido){ setSaveState("err"); aviso("Sem conexão com o Grid: a alteração NÃO foi salva. Aguarde a reconexão e repita."); return; }
    var contado = true;
    function fim(){ if(contado){ contado = false; gravando--; } }
    gravando++; setSaveState("pend");
    window.GRID.state.set(root, lastUpdatedAt).then(function(res){
      fim();
      lastUpdatedAt = res.updated_at;
      aviso("");
      if(!gravando && !saveTimer) setSaveState("ok");
    }).catch(function(err){
      fim();
      setSaveState("err");
      console.error("Falha ao salvar no Grid:", err);
      aviso("Não foi possível salvar no Grid agora (outra pessoa pode ter alterado ao mesmo tempo). Recarregue a página antes de continuar.");
    });
  }
  // ---------- proteção contra leituras vazias/atrasadas do Grid ----------
  // O Grid às vezes devolve estado vazio (ou uma versão antiga) por um instante. Nunca adotamos isso
  // depois de já termos dados, e NADA é gravado por causa de uma leitura: só ações do usuário gravam.
  var teveDados = false;
  function temDados(r){
    if(!r) return false;
    var lista = r.times && typeof r.times==="object" ? Object.keys(r.times).map(function(k){ return r.times[k]; }) : [r];
    return lista.some(function(t){ return t && ((t.reps||[]).length || (t.tasks||[]).length || (t.pontos||[]).length || (t.lost||[]).length); });
  }
  function tempo(v){ var n = Date.parse(v); return isNaN(n) ? null : n; }
  function leituraValida(res){
    if(!teveDados) return true;
    var a = tempo(res.updated_at), b = tempo(lastUpdatedAt);
    if(a!==null && b!==null && a<b) return false;
    return temDados(res.state);
  }
  function lerGrid(tentativas){
    return window.GRID.state.get().then(function(res){
      if(!temDados(res.state) && tentativas>0){
        return new Promise(function(ok){ setTimeout(ok, 700); }).then(function(){ return lerGrid(tentativas-1); });
      }
      return res;
    });
  }
  function aplicarLeitura(res){
    lastUpdatedAt = res.updated_at;
    usarDados(res.state);
    if(temDados(res.state)) teveDados = true;
    reavaliarAcesso(); // cadastro de turnos, TL/PS e equipes pode ter mudado
  }
  // ---------- Calendário unificado ----------
  // No seletor de time, "Calendário unificado" mostra o Calendário com os dois times juntos. `state` vira a junção
  // dos dois (só na memória): cada time continua guardado à parte em root.times, e as gravações voltam para o
  // time da pessoa. Por isso a soma dos números da guia unificada é a soma dos números de cada time.
  function estadoUnificado(){
    var u = novoEstado();
    u.teamName = "Calendário unificado";
    u.modoPorRep = {};
    TIMES.forEach(function(t, i){
      var d = root.times[t.key] || novoEstado();
      (d.reps||[]).forEach(function(r){ u.reps.push(r); u.modoPorRep[r.id] = d.escalaModo || "folga"; });
      u.folgas = u.folgas.concat(d.folgas||[]);
      u.tasks = u.tasks.concat(d.tasks||[]); u.pontos = u.pontos.concat(d.pontos||[]); u.lost = u.lost.concat(d.lost||[]);
      if(i===0) u.escalaModo = d.escalaModo || "folga";
    });
    return u;
  }
  // `state` é o time ativo ou, na guia unificada, a junção dos dois (refeita a cada mudança).
  function atualizarEstadoAtivo(){
    if(!modoUnificado){ state = timeComDados(timeAtual); return; } // existe mesmo antes da primeira leitura do Grid
    var f = UNIFICADO_VIEWS.indexOf(viewAtual)>-1 ? filtroTime[viewAtual] : "todos";
    state = f==="todos" ? estadoUnificado() : timeComDados(f);
  }
  // Dados de um time, criando o registro se ainda não existir. Gravar aqui grava no time.
  function timeComDados(key){ return root.times[key] || (root.times[key] = novoEstado()); }
  // Roda `fn` com `state` apontando para o time dado (para montar a parte de um time no consolidado).
  function comTime(key, fn){
    var salvo = state;
    state = timeComDados(key);
    try{ return fn(); }finally{ state = salvo; }
  }
  // Filtro de time de uma guia do Calendário unificado (botões na barra de cada guia).
  function renderFiltrosTime(){
    var opcoes = [{key:"todos", nome:"Todos os times"}].concat(TIMES);
    document.querySelectorAll(".filtro-time").forEach(function(el){
      var tab = el.dataset.tab, atual = filtroTime[tab];
      if(el.dataset.atual===atual && el.childElementCount) return;
      el.dataset.atual = atual;
      el.innerHTML = opcoes.map(function(o){
        var on = o.key===atual;
        return '<button type="button" class="seg-btn'+(on?' on':'')+'" data-act="filtro-time" data-tab="'+tab+'" data-v="'+o.key+'" aria-pressed="'+(on?'true':'false')+'">'+esc(o.nome)+'</button>';
      }).join("");
    });
  }
  function mudarFiltroTime(tab, v){
    if(!(tab in filtroTime) || filtroTime[tab]===v) return;
    filtroTime[tab] = v;
    dimUndo = null; dimMsg = "";
    atualizarEstadoAtivo();
    resetRepForm(); resetTaskForm(); resetPontoForm(); resetLostForm(); resetFolgaForm();
    renderAll();
  }
  // Time que guarda a pessoa ou o agendamento (é para onde a gravação vai).
  function timeDoRep(repId){
    var k = TIMES.filter(function(t){ var d = root.times[t.key]; return d && (d.reps||[]).some(function(r){ return r.id===repId; }); })[0];
    return k ? k.key : timeAtual;
  }
  function timeDaFolga(id){
    var k = TIMES.filter(function(t){ var d = root.times[t.key]; return d && (d.folgas||[]).some(function(f){ return f && f.id===id; }); })[0];
    return k ? k.key : null;
  }
  // Modo da escala de cada pessoa: na guia unificada, cada rep segue a configuração do próprio time.
  function modoEscalaDe(r){ return state.modoPorRep ? (state.modoPorRep[r.id] || "folga") : state.escalaModo; }
  // Nas listas de escolha da guia unificada, cada pessoa mostra o time de origem.
  function sufixoTime(r){ return modoUnificado ? " · "+timeDef(timeDoRep(r.id)).nome : ""; }
  // Grava o agendamento no time da pessoa; se a pessoa mudou de time na edição, o agendamento muda de time junto.
  function gravarFolga(entry, idAntigo){
    var destino = timeDoRep(entry.repId), time = root.times[destino] || (root.times[destino] = novoEstado());
    if(!Array.isArray(time.folgas)) time.folgas = [];
    if(idAntigo){
      var origem = timeDaFolga(idAntigo);
      entry.id = idAntigo;
      if(origem && origem!==destino) root.times[origem].folgas = root.times[origem].folgas.filter(function(f){ return f.id!==idAntigo; });
      var i = time.folgas.findIndex(function(x){ return x.id===idAntigo; });
      if(i>-1) time.folgas[i] = entry; else time.folgas.push(entry);
    }else{
      entry.id = uid();
      time.folgas.push(entry);
    }
    atualizarEstadoAtivo();
  }
  // Seletor de time no topo: na guia unificada mostra "Calendário unificado" e esconde o nome do time.
  function aplicarTopo(){
    var sel = document.getElementById("timeSel"), nome = document.getElementById("teamNameInput");
    var valor = modoUnificado ? UNIFICADO : timeAtual;
    if(sel && sel.value!==valor) sel.value = valor;
    if(nome){
      nome.style.display = modoUnificado ? "none" : "";
      if(!modoUnificado) nome.value = state.teamName || "";
    }
  }
  // Título da página do Calendário: a mesma página, com o nome da guia em que está.
  function aplicarTituloCalendario(){
    var t = document.querySelector("#view-calendario .view-title"), s = document.querySelector("#view-calendario .view-sub");
    var f = filtroTime.calendario;
    if(t) t.textContent = "Calendário";
    if(s) s.textContent = f==="todos" ? "Quantas pessoas trabalham por dia somando os times, com folgas extras, trocas e férias" : "Quantas pessoas trabalham por dia no "+timeDef(f).nome+", com folgas extras, trocas e férias";
  }

  // Lê o estado cru do Grid (formato novo ou antigo) e deixa `state` apontando para os dados do time ativo.
  function usarDados(raw){
    raw = raw || {};
    if(raw.times && typeof raw.times==="object"){
      root = raw;
    }else{
      // Estado sem "times": formato antigo, ou só o cadastro de turnos gravado antes de qualquer equipe.
      // O cadastro não pode virar dado de equipe: fica na raiz, e o resto (formato antigo) vai para o T1.
      var turnosCru = raw.turnos, resto = Object.assign({}, raw);
      delete resto.turnos;
      root = { times:{} };
      if(turnosCru) root.turnos = turnosCru;
      if(Object.keys(resto).length){ root.times[TIMES_BASE[0].key] = resto; }
    }
    state = root.times[timeAtual] = Object.assign(novoEstado(), root.times[timeAtual]||{});
    if(!Array.isArray(state.folgas)) state.folgas = [];
    if(!state.teamName) state.teamName = timeDef().nome;
    // (a estrutura nova só é gravada na próxima ação do usuário, nunca ao abrir)
    atualizarHVRegistros();
    migrateReps();
    migrateTasks();
    // as tarefas iniciais de cada time existem desde a leitura (a guia unificada mostra o Harley sem trocar de time)
    TIMES_BASE.concat(TIMES).forEach(function(t){ comTime(t.key, function(){ seedTasks(t.key); }); });
    atualizarEstadoAtivo();
    aplicarTopo();
    ajustarAbas();
  }
  // ---------- backup / restauração (cópia fora do Grid) ----------
  function backupTexto(){ return ehAdmin() ? JSON.stringify(root, null, 1) : ""; }
  function backupAbrir(){
    if(!ehAdmin()) return;
    document.getElementById("backupText").value = "";
    document.getElementById("backupMsg").textContent = "";
    document.getElementById("backupOverlay").style.display = "flex";
  }
  function backupFechar(){ document.getElementById("backupOverlay").style.display = "none"; }
  function backupMsg(t){ document.getElementById("backupMsg").textContent = t; }
  function backupGerar(){
    var ta = document.getElementById("backupText");
    ta.value = backupTexto(); ta.select();
    backupMsg("Backup gerado (todos os times). Copie o texto e guarde num arquivo.");
  }
  function backupBaixar(){
    try{
      var blob = new Blob([backupTexto()], {type:"application/json"});
      var url = URL.createObjectURL(blob);
      var l = document.createElement("a");
      l.href = url; l.download = "painel-reps-backup.json";
      document.body.appendChild(l); l.click(); document.body.removeChild(l);
      URL.revokeObjectURL(url);
      backupMsg("Se o download não iniciar, use \"Gerar backup\" e copie o texto.");
    }catch(e){ backupMsg("Download bloqueado aqui. Use \"Gerar backup\" e copie o texto."); }
  }
  function backupRestaurar(){
    if(!ehAdmin()) return;
    var dados;
    try{ dados = JSON.parse(document.getElementById("backupText").value); }catch(e){ backupMsg("Texto inválido: cole o JSON do backup."); return; }
    if(!dados || typeof dados!=="object" || !(dados.times || Array.isArray(dados.reps))){ backupMsg("Formato não reconhecido."); return; }
    if(!temDados(dados)){ backupMsg("Esse backup está vazio; nada foi restaurado."); return; }
    if(!lido){ backupMsg("Sem conexão com o Grid; tente de novo em instantes."); return; }
    usarDados(dados);
    teveDados = true;
    persist();
    resetRepForm(); resetTaskForm(); resetPontoForm(); resetLostForm(); resetFolgaForm();
    renderAll();
    backupMsg("Backup restaurado.");
    toast("Backup restaurado");
  }
  function trocarTime(key){
    var unificado = key===UNIFICADO;
    if(!unificado && !modoUnificado && key===timeAtual) return; // mesmo time, nada a trocar
    if(unificado && modoUnificado) return;                      // já está na guia unificada
    if(!unificado) timeAtual = key;
    modoUnificado = unificado;
    dimUndo = null; dimMsg = "";
    limparFiltros();
    formAberto = {}; formAntes = {};
    usarDados(root);
    resetRepForm(); resetTaskForm(); resetPontoForm(); resetLostForm(); resetFolgaForm();
    formPadrao();
    renderAll();
  }
  // Leva um rep para outro time: o cadastro, as folgas agendadas e as perdas dele vão junto.
  // Tarefas e pontos do time de origem deixam de citar o rep. Retorna o nome do time de destino.
  function transferRep(id, destKey){
    var rep = state.reps.find(function(r){return r.id===id;});
    if(!rep || !destKey || destKey===timeAtual || !root.times) return "";
    var dest = root.times[destKey] = Object.assign(novoEstado(), root.times[destKey]||{});
    if(!dest.teamName) dest.teamName = timeDef(destKey).nome;
    var levarFolgas = (state.folgas||[]).filter(function(f){return f.repId===id;});
    var levarLost = state.lost.filter(function(l){return l.repId===id;});
    state.reps = state.reps.filter(function(r){return r.id!==id;});
    state.folgas = (state.folgas||[]).filter(function(f){return f.repId!==id;});
    state.lost = state.lost.filter(function(l){return l.repId!==id;});
    state.tasks.forEach(function(t){ t.repIds = (t.repIds||[]).filter(function(x){return x!==id;}); });
    state.pontos.forEach(function(p){ p.repIds = (p.repIds||[]).filter(function(x){return x!==id;}); });
    dest.reps.push(rep);
    dest.folgas = (dest.folgas||[]).concat(levarFolgas);
    dest.lost = (dest.lost||[]).concat(levarLost);
    return timeDef(destKey).nome;
  }
  function buildTimeSel(){
    var sel = document.getElementById("timeSel");
    sel.innerHTML = TIMES.map(function(t){ return '<option value="'+esc(t.key)+'">'+esc(t.nome)+'</option>'; }).join("") +
      '<option value="'+UNIFICADO+'">Calendário unificado</option>';
    sel.value = modoUnificado ? UNIFICADO : timeAtual;
    sel.onchange = function(e){ trocarTime(e.target.value); }; // onchange: refazer a lista (ao trocar de turno) não empilha ouvintes
  }
  function startPolling(){
    if(pollTimer) return;
    pollTimer = setInterval(function(){
      window.GRID.state.get().then(function(res){
        if(res.updated_at !== lastUpdatedAt && leituraValida(res)){
          aplicarLeitura(res);
          renderAll();
        }
      }).catch(function(){});
    }, 5000);
  }
  function loadAndRender(){
    lerGrid(3).then(function(res){
      aplicarLeitura(res);
      lido = true;
      aviso("");
      document.body.classList.remove("is-loading");
      reavaliarAcesso(); // só agora decide o acesso: o cadastro já foi lido
      formPadrao();
      renderAll();
      startPolling();
      startFormsAuto();
    }).catch(function(err){
      console.error("Falha ao carregar do Grid:", err);
      aviso("Não foi possível ler os dados do Grid. Nada será gravado até a conexão voltar; tentando de novo…");
      setTimeout(loadAndRender, 3000);
    });
  }

  // ---------- nav ----------
  // Abas disponíveis no time ativo (sem `views` = todas). Os dados das abas ocultas ficam guardados.
  var viewAtual = VIEWS[0].key, navTime = null;
  function viewsDoTime(){
    if(modoUnificado) return UNIFICADO_VIEWS.map(function(k){ return VIEWS.filter(function(v){ return v.key===k; })[0]; });
    var permitidas = timeDef().views;
    return VIEWS.filter(function(v){ return !permitidas || permitidas.indexOf(v.key)>-1; });
  }
  function ajustarAbas(){
    var chave = modoUnificado ? UNIFICADO : timeAtual;
    if(navTime===chave) return;
    navTime = chave;
    buildNav();
    var ok = viewsDoTime().some(function(v){ return v.key===viewAtual; });
    showView(ok ? viewAtual : viewsDoTime()[0].key);
    aplicarTituloCalendario();
  }
  var VIEW_ICONS = {
    equipe: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.4"/><path d="M2.8 20c0-3.4 2.8-6 6.2-6s6.2 2.6 6.2 6"/><circle cx="17.4" cy="9.2" r="2.6"/><path d="M17.6 14.2c2.4.3 4.2 2.3 4.2 4.8"/></svg>',
    dimensionamento: '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><path d="M14 17h6.5M17.2 13.7v6.6"/></svg>',
    calendario: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15.5" rx="2.2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    pontos: '<svg viewBox="0 0 24 24"><rect x="4" y="3.5" width="16" height="17.5" rx="2.2"/><path d="M8 9.5l1.6 1.6L12.5 8M8 15.5l1.6 1.6 2.9-3M14.5 10h2.5M14.5 16h2.5"/></svg>',
    aniversarios: '<svg viewBox="0 0 24 24"><path d="M4 20h16M5.5 20v-7.5h13V20"/><path d="M5.5 15.5c2 1.4 4.5 1.4 6.5 0s4.5-1.4 6.5 0"/><path d="M12 12.5V9"/><circle cx="12" cy="6.8" r="1.8"/></svg>',
    lost: '<svg viewBox="0 0 24 24"><path d="M12 3.5l9 16H3z"/><path d="M12 10v4.2M12 17.2v.1"/></svg>'
  };
  function buildNav(){
    var nav = document.getElementById("navList");
    nav.innerHTML = "";
    viewsDoTime().forEach(function(v){
      var el = document.createElement("button");
      var ativa = v.key===viewAtual;
      el.type = "button";
      el.className = "tab-item" + (ativa ? " active" : "");
      el.dataset.view = v.key;
      el.id = "tab-"+v.key;
      el.setAttribute("role", "tab");
      el.setAttribute("aria-controls", "view-"+v.key);
      el.setAttribute("aria-selected", ativa ? "true" : "false");
      el.tabIndex = ativa ? 0 : -1;
      el.innerHTML = '<span class="tab-ico" aria-hidden="true">'+(VIEW_ICONS[v.key]||"")+'</span><span class="tab-label">'+v.label+'</span><span class="tab-badge" hidden></span>';
      el.addEventListener("click", function(){ showView(v.key); });
      nav.appendChild(el);
    });
    medirNav();
  }
  // Contadores nas abas: o que importa ver sem abrir a aba (pendências em âmbar).
  function renderNavBadges(){
    var hoje = todayISO(), pedidos = contarPedidos();
    var semCob = state.tasks.filter(function(t){ return coberturaTarefa(t).sem; }).length;
    var pend = state.pontos.filter(function(p){ return p.status!=="concluido"; }).length;
    var agend = (state.folgas||[]).filter(function(f){ return f && typeof f==="object" && folgaFim(f) && folgaFim(f)>=hoje; }).length;
    var info = {
      equipe:{n:state.reps.length, tip:state.reps.length+" pessoa(s) cadastrada(s)"},
      dimensionamento:{n:state.tasks.length, warn:semCob>0, tip:state.tasks.length+" tarefa(s)"+(semCob ? " · "+semCob+" sem cobertura na data" : "")},
      calendario:{n:agend, warn:(pedidos.pendentes+pedidos.avisar)>0, tip:agend+" agendamento(s) em andamento ou futuros"+(pedidos.pendentes ? " · "+pedidos.pendentes+" pedido(s) aguardando aprovação" : "")+(pedidos.avisar ? " · "+pedidos.avisar+" pessoa(s) para avisar" : "")},
      aniversarios:{n:anivNoMes(todayISO().slice(0,7)).itens.length, tip:"Aniversariantes do mês, do turno"},
      pontos:{n:pend, warn:pend>0, tip:pend+" ponto(s) pendente(s)"},
      lost:{n:state.lost.length, tip:state.lost.length+" registro(s)"}
    };
    Array.prototype.forEach.call(document.querySelectorAll(".tab-item"), function(el){
      var i = info[el.dataset.view], b = el.querySelector(".tab-badge");
      if(!i || !b) return;
      b.hidden = !i.n;
      b.textContent = i.n;
      b.classList.toggle("warn", !!i.warn);
      el.title = i.tip;
    });
  }
  // A barra de abas fica fixa no topo; guardamos a altura dela para o índice do Calendário grudar logo abaixo.
  function medirNav(){
    var h = alturaNav();
    if(h) document.documentElement.style.setProperty("--nav-h", h+"px");
  }
  function showView(key){
    var mudou = key!==viewAtual, anterior = viewAtual;
    viewAtual = key;
    if(mudou && anterior==="dimensionamento") dimUndo = null; // a desfazer é da guia que saiu da tela
    atualizarEstadoAtivo();
    document.body.classList.toggle("tela-calendario", key==="calendario");
    Array.prototype.forEach.call(document.querySelectorAll(".view"), function(v){
      var on = v.dataset.view===key;
      v.classList.toggle("active", on);
      if(on && mudou){ v.classList.remove("enter"); void v.offsetWidth; v.classList.add("enter"); }
    });
    Array.prototype.forEach.call(document.querySelectorAll(".tab-item"), function(n){
      var on = n.dataset.view===key;
      n.classList.toggle("active", on);
      n.setAttribute("aria-selected", on ? "true" : "false");
      n.tabIndex = on ? 0 : -1;
    });
    if(key==="calendario" && calSujo){ calSujo = false; renderDim(); renderMes(); }
    if(mudou && window.pageYOffset>0) window.scrollTo(0, 0);
    if(mudou && modoUnificado) renderAll(); // a guia nova é desenhada com o time (ou os times) do filtro dela
    atualizarScroll();
  }
  function tickClock(){
    var d = new Date();
    document.getElementById("clockFoot").textContent = d.toLocaleDateString("pt-BR", {weekday:"short", day:"2-digit", month:"short", year:"numeric"});
    document.getElementById("equipeMeta").textContent = d.toLocaleDateString("pt-BR", {weekday:"short", day:"2-digit", month:"short"}) + " · " + d.toLocaleTimeString("pt-BR", {hour:"2-digit", minute:"2-digit"});
    var t = todayISO();
    if(lastToday!==null && t!==lastToday){
      lastToday = t;
      atualizarHVRegistros();
      atualizarHVFormulario();
      if(dimFollow){ dimDate = t; folgasMes = t.slice(0,7); }
      renderAll();
    }
    lastToday = t;
  }

  // =====================================================================
  // EQUIPE
  // =====================================================================
  function renderRepSkillsChecklist(selectedIds){
    var wrap = document.getElementById("repSkills");
    if(state.tasks.length===0){
      wrap.innerHTML = '<span class="hint">Cadastre tarefas na aba Dimensionamento para marcar aqui.</span>';
      return;
    }
    wrap.innerHTML = state.tasks.map(function(t){
      var checked = selectedIds && selectedIds.indexOf(t.id)>-1 ? "checked" : "";
      return '<label><input type="checkbox" class="rep-skill-check" value="'+t.id+'" '+checked+'>'+esc(t.nome)+'</label>';
    }).join("");
  }
  function getCheckedRepSkills(){
    return Array.prototype.slice.call(document.querySelectorAll(".rep-skill-check:checked")).map(function(c){return c.value;});
  }

  function stripCell(label, val, valCls, borderCls, caption){
    return '<div class="strip-cell'+(borderCls?' b-'+borderCls:'')+'">' +
      '<div class="strip-label">'+label+'</div>' +
      '<div class="strip-value'+(valCls?' '+valCls:'')+'">'+val+'</div>' +
      '<div class="strip-caption">'+caption+'</div>' +
    '</div>';
  }

  // Card de apresentação da equipe: quem está presente hoje (reps e PS), por situação, por Área e por escala.
  function renderTeamCard(){
    var el = document.getElementById("equipeStrip");
    var hoje = todayISO(), reps = state.reps, n = reps.length;
    var nome = state.teamName || timeDef().nome;
    var dia = new Date().toLocaleDateString("pt-BR", {weekday:"long", day:"2-digit", month:"long"});
    el.removeAttribute("aria-busy");
    if(!n){
      el.innerHTML = '<div class="tc-head"><div><div class="tc-name">'+esc(nome)+'</div><div class="tc-sub">Nenhuma pessoa cadastrada ainda · '+esc(dia)+'</div></div></div>';
      return;
    }
    var c = {ativo:0, folga:0, ferias:0, licenca:0, afastado:0, treinamento:0};
    reps.forEach(function(r){ c[effStatus(r, hoje)]++; });
    var cd = contagemDia(hoje), areas = areasDoDia(cd), nPS = reps.filter(repEhPS).length;
    var extras = cd.banco.length + cd.trocaFolga.length, trocas = cd.trocaTrab.length;
    var porEsc = {};
    reps.forEach(function(r){
      var k = ESCALAS.indexOf(r.escala)>-1 ? r.escala : "", o = porEsc[k] || (porEsc[k] = {cad:0, pres:0});
      o.cad++; if(effStatus(r, hoje)==="ativo") o.pres++;
    });
    var escKeys = ESCALAS.filter(function(e){ return porEsc[e]; }).concat(porEsc[""] ? [""] : []);
    function linha(rotulo, pres, cad, cor){
      var pct = cad ? Math.round(pres/cad*100) : 0;
      return '<div class="tc-row"><span class="tc-lbl">'+rotulo+'</span><span class="tc-mini"><i style="width:'+pct+'%; background:'+cor+'"></i></span><b class="num">'+pres+'/'+cad+'</b></div>';
    }
    var seg = ["ativo","folga","ferias","licenca","afastado"].filter(function(k){ return c[k]>0; }).map(function(k){
      return '<i class="tc-s-'+k+'" style="width:'+(c[k]/n*100).toFixed(2)+'%" title="'+STATUS_LABEL[k]+' '+c[k]+'"></i>';
    }).join("");
    var pills = ["ativo","folga","ferias","licenca","afastado"].map(function(k){
      return '<span class="tc-pill tc-p-'+k+(c[k]?'':' zero')+'"><b>'+c[k]+'</b> '+(k==="ativo" ? "Presentes" : STATUS_LABEL[k]+(k==="afastado"?"s":""))+'</span>';
    }).join("");
    el.innerHTML =
      '<div class="tc-head">' +
        '<div><div class="tc-name">'+esc(nome)+'</div>' +
        '<div class="tc-sub">'+n+' pessoa'+(n>1?'s':'')+' cadastrada'+(n>1?'s':'')+(nPS ? ' · '+nPS+' PS' : '')+' · '+esc(dia)+'</div></div>' +
        '<div class="tc-big"><b>'+c.ativo+'</b><span>de '+n+' presentes hoje</span></div>' +
      '</div>' +
      '<div class="tc-seg" role="img" aria-label="Situação da equipe hoje">'+seg+'</div>' +
      '<div class="tc-pills">'+pills+'</div>' +
      ((extras || trocas) ? '<div class="tc-extra">Hoje: '+(extras ? plural(extras, "folga extra", "folgas extras") : "")+(extras && trocas ? " · " : "")+(trocas ? plural(trocas, "pessoa trabalhando em troca de folga", "pessoas trabalhando em troca de folga") : "")+'</div>' : '') +
      '<div class="tc-cols">' +
        '<div class="tc-col"><div class="tc-col-title">Presentes por área</div>' +
          areas.map(function(ar){ return linha('<span class="esc-dot" style="background:'+areaCor(ar.key)+'"></span>'+esc(areaNome(ar.key)), ar.total, ar.cad, areaCor(ar.key)); }).join("") +
        '</div>' +
        '<div class="tc-col"><div class="tc-col-title">Presentes por escala</div>' +
          escKeys.map(function(k){ return linha(k ? '<span class="esc-dot" style="background:'+ESC_COR[k]+'"></span>'+escalaBotao(k, "Escala "+k) : 'Sem escala', porEsc[k].pres, porEsc[k].cad, k ? ESC_COR[k] : 'var(--text-faint)'); }).join("") +
        '</div>' +
      '</div>';
  }
  // Busca e filtros rápidos da Equipe (valem só nesta tela; voltam ao padrão ao trocar de time).
  var repFiltro = "todos", repBusca = "";
  var REP_CHIPS = [["todos","Todos"], ["presentes","Presentes hoje"], ["ausentes","Fora hoje"], ["rep","Reps"], ["ps","PS"]];
  function repPassa(r, hoje, q){
    var st = effStatus(r, hoje);
    if(repFiltro==="presentes" && st!=="ativo") return false;
    if(repFiltro==="ausentes" && st==="ativo") return false;
    if(repFiltro==="rep" && repClasse(r)!=="rep") return false;
    if(repFiltro==="ps" && repClasse(r)!=="ps") return false;
    if(q){
      var alvo = normNome([r.nome, r.ldap, r.re, r.groot, r.email, CATEGORIA_LABEL[r.categoria], r.escala ? "escala "+r.escala : "", repSkillNames(r).join(" ")].join(" "));
      if(alvo.indexOf(q)<0) return false;
    }
    return true;
  }
  function limparFiltros(){
    repFiltro = "todos"; repBusca = ""; pontoFiltro = "todos"; pontoBusca = "";
    ["repBusca","pontoBusca"].forEach(function(id){ var el = document.getElementById(id); if(el) el.value = ""; });
  }
  function renderEquipe(){
    sincronizarAreasRep();
    renderTeamCard();
    if(!editing.rep) renderRepSkillsChecklist(getCheckedRepSkills());
    renderRepGrid();
  }
  function renderRepGrid(){
    var grid = document.getElementById("repGrid");
    var empty = document.getElementById("repEmpty");
    var bar = document.getElementById("repToolbar");
    if(state.reps.length===0){
      grid.innerHTML = "";
      empty.style.display = "block";
      bar.style.display = "none";
      return;
    }
    empty.style.display = "none";
    bar.style.display = "";
    var hoje = todayISO(), q = normNome(repBusca);
    var cont = {todos:state.reps.length, presentes:0, ausentes:0, rep:0, ps:0};
    state.reps.forEach(function(r){
      if(effStatus(r, hoje)==="ativo") cont.presentes++; else cont.ausentes++;
      cont[repClasse(r)]++;
    });
    document.getElementById("repChips").innerHTML = REP_CHIPS.map(function(c){
      var on = repFiltro===c[0];
      return '<button type="button" class="fchip'+(on?' on':'')+(cont[c[0]]?'':' zero')+'" data-act="rep-filtro" data-v="'+c[0]+'" aria-pressed="'+(on?'true':'false')+'">'+c[1]+'<b>'+cont[c[0]]+'</b></button>';
    }).join("");
    var visiveis = sortReps(state.reps.filter(function(r){ return repPassa(r, hoje, q); }));
    if(visiveis.length===0){
      grid.innerHTML = '<div class="hint" style="grid-column:1/-1;padding:14px 4px;">Nenhum rep encontrado com esse filtro ou busca. <button type="button" class="btn-ghost" data-act="rep-limpar">Limpar filtros</button></div>';
      return;
    }
    var out = "", lastEsc = null;
    visiveis.forEach(function(r){
      var ge = r.escala||"";
      if(ge!==lastEsc){
        lastEsc = ge;
        var n = visiveis.filter(function(x){return (x.escala||"")===ge;}).length;
        out += '<div class="grp-head">'+(ge?escalaBotao(ge, "Escala "+ge):"Sem escala")+' <span class="grp-n">· '+n+' rep'+(n!==1?"s":"")+'</span></div>';
      }
      out += repCardHTML(r);
    });
    grid.innerHTML = out;
  }

  function field(label, val, cls){
    return val ? '<div class="sq-field"><span class="sq-label">'+label+'</span><span class="sq-val'+(cls?' '+cls:'')+'">'+esc(val)+'</span></div>' : "";
  }
  function repTags(r){
    var cl = repClasse(r);
    return '<span class="tag '+CLASSE_TAG[cl]+'">'+CLASSE_LABEL[cl]+'</span>' +
      (CATEGORIA_LABEL[r.categoria] ? '<span class="tag tag-dark">'+CATEGORIA_LABEL[r.categoria]+'</span>' : "") +
      (function(){ var eff = effStatus(r, todayISO()); return '<span class="tag '+STATUS_TAG[eff]+'">'+statusRotulo(r, todayISO())+'</span>'; })();
  }
  function qrow(label, val, cls){
    return val ? '<div class="sq-row"><span>'+label+'</span><b class="'+(cls||"")+'">'+esc(val)+'</b></div>' : "";
  }
  function feriasAgendadas(r){
    return (state.folgas||[]).filter(function(f){ return f && f.tipo==="ferias" && f.repId===r.id && feriasFim(f); })
      .sort(function(x,y){ return x.data.localeCompare(y.data); });
  }
  function repCardHTML(r){
    var escCls = ESCALAS.indexOf(r.escala)>-1 ? " esc-"+r.escala.toLowerCase() : "";
    var eff = effStatus(r, todayISO());
    var stCls = (eff==="ferias"||eff==="licenca"||eff==="folga"||eff==="treinamento") ? " st-"+eff : "";
    var afastado = (r.status==="ferias"||r.status==="licenca") ? periodoTexto(r) : "";
    var rows = (r.escala ? '<div class="sq-row"><span>Escala</span>'+escalaBotao(r.escala)+'</div>' : "") +
      qrow("Admissão", r.admissao ? fmtDate(r.admissao) : "", "num") +
      qrow("Tempo de casa", tempoCasaTexto(r, true)) +
      qrow(r.status==="licenca" ? "Licença" : "Férias", afastado, "num") +
      (function(){
        var prox = feriasAgendadas(r).filter(function(f){ return feriasFim(f)>=todayISO(); })[0];
        return prox ? qrow("Férias agendadas", diaMes(prox.data)+" → "+diaMes(feriasFim(prox)), "num") : "";
      })();
    var flags = repFlags(r);
    var skills = repSkillNames(r);
    var tarefas = skills.length ? skills.slice(0,2).join(", ") + (skills.length>2 ? " +"+(skills.length-2) : "") : "";
    return '<div class="card rep-card'+escCls+stCls+'" data-key="rep:'+esc(r.id)+'">' +
      '<div class="rep-top"><div class="rep-avatar">'+esc(repInitials(r.nome))+'</div><div class="rep-name">'+esc(r.nome)+'</div></div>' +
      '<div class="card-tags">'+repTags(r)+'</div>' +
      (rows ? '<div class="sq-rows">'+rows+'</div>' : "") +
      (flags.length ? '<div class="sq-flags">'+flags.map(function(f){return '<span class="flag">✓ '+f+'</span>';}).join("")+'</div>' : "") +
      '<div class="sq-foot">' +
        '<button class="btn-ghost" data-act="ficha" data-id="'+r.id+'">Ver ficha</button>' +
        '<span class="row-actions">' +
          '<button class="btn-ghost" data-act="transfer-rep" data-id="'+r.id+'">Transferir</button>' +
          '<button class="btn-ghost" data-act="edit-rep" data-id="'+r.id+'">Editar</button>' +
          '<button class="btn-ghost" data-act="del-rep" data-id="'+r.id+'">Excluir</button>' +
        '</span>' +
      '</div>' +
      (transferAberto===r.id ? transferPainelHTML(r) : "") +
    '</div>';
  }
  // Escolha do time de destino, aberta no próprio card da pessoa.
  var transferAberto = null;
  function transferPainelHTML(r){
    var outros = TIMES.filter(function(t){ return t.key!==timeAtual; });
    if(!outros.length) return "";
    return '<div class="transfer-box">' +
      '<label for="tr-'+esc(r.id)+'">Transferir '+esc(r.nome.split(" ")[0])+' para</label>' +
      '<div class="transfer-row"><select id="tr-'+esc(r.id)+'">'+outros.map(function(t){ return '<option value="'+t.key+'">'+esc(t.nome)+'</option>'; }).join("")+'</select>' +
      '<button type="button" class="btn btn-primary" data-act="transfer-go" data-id="'+esc(r.id)+'">Confirmar</button>' +
      '<button type="button" class="btn" data-act="transfer-cancel">Cancelar</button></div>' +
      '<div class="hint">Leva o cadastro, as folgas agendadas e as perdas dela.</div>' +
    '</div>';
  }

  function openFicha(id){
    var r = state.reps.find(function(x){return x.id===id;});
    if(!r) return;
    function row(label, val, cls){ return val ? '<div class="ficha-row"><span>'+label+'</span><b class="'+(cls||"")+'">'+esc(val)+'</b></div>' : ""; }
    function sec(title, inner){ return inner ? '<div class="ficha-sec"><div class="ficha-sec-title">'+title+'</div>'+inner+'</div>' : ""; }
    var effHoje = effStatus(r, todayISO());
    var trabalho = (r.escala ? '<div class="ficha-row"><span>Escala</span>'+escalaBotao(r.escala)+'</div>' : "") + row("Admissão", r.admissao ? fmtDate(r.admissao) : "", "num") +
      row("Tempo de casa", tempoCasaTexto(r, false)) + row("Total de dias de casa", diasDeCasaTexto(r), "num") +
      row("Situação hoje", statusRotulo(r, todayISO())) +
      ((r.status==="ferias"||r.status==="licenca") ? row(r.status==="licenca"?"Licença":"Férias", periodoTexto(r)) : "");
    var feriasSec = feriasAgendadas(r).map(function(f){
      return row(fmtDate(f.data)+" → "+fmtDate(feriasFim(f)), plural(Math.floor(Number(f.dias)), "dia", "dias")+(f.obs ? " · "+f.obs : ""), "num");
    }).join("");
    var flags = repFlags(r);
    var contato = row("CPF", r.cpf, "num") + row("Aniversário", r.aniversario ? fmtDate(r.aniversario) : "", "num") +
      row("LDAP", r.ldap) + row("RE", r.re, "num") + row("ID Groot", r.groot, "num") + row("Email", r.email) + row("Telefone", r.telefone, "num") + row("Endereço", r.endereco);
    var skills = repSkillNames(r);
    document.getElementById("fichaBox").innerHTML =
      '<div class="ficha-head"><div class="rep-avatar">'+esc(repInitials(r.nome))+'</div><div><div class="ficha-name">'+esc(r.nome)+'</div><div class="card-tags" style="margin:6px 0 0;padding:0;border:0;">'+repTags(r)+'</div></div></div>' +
      sec("Trabalho", row("Time", state.teamName) + trabalho) +
      sec("Férias agendadas", feriasSec) +
      sec("Habilitações", flags.length ? '<div class="sq-flags">'+flags.map(function(f){return '<span class="flag">✓ '+f+'</span>';}).join("")+'</div>' : "") +
      sec("Dados pessoais e contato", contato) +
      '<div class="ficha-foot"><button class="btn" data-act="close-ficha">Fechar</button></div>';
    document.getElementById("fichaOverlay").style.display = "flex";
  }
  function escalaBotao(e, label){
    return ESCALAS.indexOf(e)<0 ? esc(e) : '<button type="button" class="escala-link" data-act="escala-mes" data-escala="'+esc(e)+'" title="Ver calendário mensal da escala">'+esc(label||e)+'</button>';
  }
  function abrirEscalaMes(e){
    if(ESCALAS.indexOf(e)<0) return;
    var ym = folgasMes || todayISO().slice(0,7), first = new Date(ym+'-01T00:00:00Z').getUTCDay(), cells = [];
    for(var j=0;j<first;j++) cells.push('<div></div>');
    for(var d=1;d<=diasDoMes(ym);d++){
      var iso=ym+'-'+String(d).padStart(2,'0'), on=escalaTrabalha(e,iso);
      cells.push('<div class="escala-dia '+(on?'trabalho':'folga')+'"><b>'+d+'</b><small>'+(on?'Trabalho':'Folga')+'</small></div>');
    }
    document.getElementById('fichaBox').innerHTML='<div class="escala-modal-head"><strong>Escala '+esc(e)+' · '+esc(mesLabel(ym))+'</strong><button class="btn" data-act="close-ficha">Fechar</button></div><p>Calendário base da escala (sem trocas ou folgas individuais).</p><div class="escala-mes-grid">'+['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].map(function(x){return '<b>'+x+'</b>';}).join('')+cells.join('')+'</div>';
    document.getElementById('fichaOverlay').style.display='flex';
  }
  function closeFicha(){ document.getElementById("fichaOverlay").style.display = "none"; }

  function updateSkillsVisibility(){
    var ps = document.getElementById("repClasse").value==="ps";
    ["repTerceiraContagem","repMaquina"].forEach(function(id){ document.getElementById(id).closest(".field").style.display = ps ? "none" : ""; });
    var area = document.getElementById("repCategoria");
    var previous = area.value;
    var allowed = ps ? ["ps_operacoes", "ps_icqa"] : ["inventario", "qualidade", "insumos"];
    area.innerHTML = allowed.map(function(k){return '<option value="'+k+'">'+CATEGORIA_LABEL[k]+'</option>';}).join("");
    area.value = allowed.indexOf(previous)>=0 ? previous : allowed[0];
    document.getElementById("repSkillsField").style.display = "none";
  }
  function updatePeriodUI(){
    var st = document.getElementById("repStatus").value;
    var show = (st==="ferias" || st==="licenca");
    document.querySelectorAll(".period-field").forEach(function(el){ el.style.display = show ? "" : "none"; });
    document.getElementById("repAfastInicioLabel").textContent = st==="licenca" ? "Início da licença" : "Início das férias";
    var ini = document.getElementById("repAfastInicio").value;
    var dias = Number(document.getElementById("repAfastDias").value)||0;
    var fim = (ini && dias>0) ? Cal.addDays(ini, dias-1) : "";
    document.getElementById("repAfastFim").textContent = fim ? fmtDate(fim)+" · retorno em "+fmtDate(Cal.addDays(fim,1)) : "—";
    updateSkillsVisibility();
  }
  function startRepEdit(rep){
    if(!rep) return;
    abrirParaEditar("rep");
    editing.rep = rep.id;
    document.getElementById("repFormTitle").textContent = "Editar rep";
    document.getElementById("repNome").value = rep.nome;
    document.getElementById("repEscala").value = rep.escala||"";
    document.getElementById("repClasse").value = repClasse(rep);
    document.getElementById("repAdmissao").value = rep.admissao||"";
    atualizarHVFormulario();
    document.getElementById("repTerceiraContagem").value = rep.terceiraContagem||"nao";
    document.getElementById("repMaquina").value = rep.maquina||"nao";
    updateSkillsVisibility();
    document.getElementById("repCategoria").value = rep.categoria||"inventario";
    document.getElementById("repStatus").value = rep.status || "ativo";
    document.getElementById("repAfastInicio").value = rep.afastInicio || "";
    document.getElementById("repAfastDias").value = Number(rep.afastDias)>0 ? rep.afastDias : "";
    clearFormError("repFormError");
    updatePeriodUI();
    document.getElementById("repCpf").value = rep.cpf||"";
    document.getElementById("repAniversario").value = rep.aniversario||"";
    document.getElementById("repLdap").value = rep.ldap||"";
    document.getElementById("repRe").value = rep.re||"";
    document.getElementById("repGroot").value = rep.groot||"";
    document.getElementById("repEmail").value = rep.email||"";
    document.getElementById("repEndereco").value = rep.endereco||"";
    document.getElementById("repTelefone").value = rep.telefone||"";
    renderRepSkillsChecklist(rep.skills||[]);
    document.getElementById("repSaveBtn").textContent = "Salvar";
    document.getElementById("repCancelBtn").style.display = "inline-block";
  }
  function resetRepForm(){
    editing.rep = null;
    fecharAposEditar("rep");
    document.getElementById("repFormTitle").textContent = "Adicionar rep";
    document.getElementById("repNome").value = "";
    document.getElementById("repEscala").value = "A";
    document.getElementById("repClasse").value = "rep";
    document.getElementById("repAdmissao").value = "";
    atualizarHVFormulario();
    document.getElementById("repTerceiraContagem").value = "nao";
    document.getElementById("repMaquina").value = "nao";
    updateSkillsVisibility();
    document.getElementById("repCategoria").value = "inventario";
    document.getElementById("repStatus").value = "ativo";
    document.getElementById("repAfastInicio").value = "";
    document.getElementById("repAfastDias").value = "";
    clearFormError("repFormError");
    updatePeriodUI();
    document.getElementById("repCpf").value = "";
    document.getElementById("repAniversario").value = "";
    document.getElementById("repLdap").value = "";
    document.getElementById("repRe").value = "";
    document.getElementById("repGroot").value = "";
    document.getElementById("repEmail").value = "";
    document.getElementById("repEndereco").value = "";
    document.getElementById("repTelefone").value = "";
    renderRepSkillsChecklist([]);
    document.getElementById("repSaveBtn").textContent = "Adicionar";
    document.getElementById("repCancelBtn").style.display = "none";
  }
  function saveRep(){
    var nome = document.getElementById("repNome").value.trim();
    if(!nome){ document.getElementById("repNome").focus(); return; }
    updateSkillsVisibility();
    var data = {
      nome: nome,
      escala: document.getElementById("repEscala").value,
      classe: document.getElementById("repClasse").value,
      admissao: document.getElementById("repAdmissao").value,
      acessoHV: acessoHVAutomatico(document.getElementById("repAdmissao").value),
      categoria: document.getElementById("repCategoria").value,
      status: document.getElementById("repStatus").value,
      afastInicio: "",
      afastDias: 0,
      cpf: document.getElementById("repCpf").value.trim(),
      aniversario: document.getElementById("repAniversario").value,
      ldap: document.getElementById("repLdap").value.trim(),
      re: document.getElementById("repRe").value.trim(),
      groot: document.getElementById("repGroot").value.trim(),
      email: document.getElementById("repEmail").value.trim(),
      endereco: document.getElementById("repEndereco").value.trim(),
      telefone: document.getElementById("repTelefone").value.trim(),
      skills: (document.getElementById("repClasse").value==="ps" || /^ps_/.test(document.getElementById("repCategoria").value)) ? [] : getCheckedRepSkills()
    };
    if(data.classe==="rep"){
      data.terceiraContagem = document.getElementById("repTerceiraContagem").value;
      data.maquina = document.getElementById("repMaquina").value;
    }
    if(data.status==="ferias" || data.status==="licenca"){
      var ini = document.getElementById("repAfastInicio").value;
      var dias = Number(document.getElementById("repAfastDias").value)||0;
      if(!ini || dias<1){
        showFormError("repFormError", "Informe a data de início e a duração (em dias) "+(data.status==="ferias"?"das férias":"da licença")+", ou mude o status.");
        return;
      }
      data.afastInicio = ini;
      data.afastDias = dias;
    }
    clearFormError("repFormError");
    var editou = !!editing.rep, idSalvo;
    if(editing.rep){
      var rep = state.reps.find(function(r){return r.id===editing.rep;});
      if(rep){ Object.assign(rep, data); idSalvo = rep.id; }else{ data.id = uid(); idSalvo = data.id; state.reps.push(data); }
    }else{
      data.id = uid();
      idSalvo = data.id;
      state.reps.push(data);
    }
    migrateTasks();
    resetRepForm();
    scheduleSave();
    renderAll();
    toast((editou ? "Atualizado: " : "Adicionado: ")+nome);
    destacar("rep:"+idSalvo, editou);
    if(!editou){ var campo = document.getElementById("repNome"); if(campo.offsetParent) campo.focus({preventScroll:true}); }
  }
  function deleteRep(id){
    var alvo = state.reps.find(function(r){return r.id===id;});
    state.reps = state.reps.filter(function(r){return r.id!==id;});
    state.pontos.forEach(function(p){ p.repIds = (p.repIds||[]).filter(function(rid){return rid!==id;}); });
    state.lost = state.lost.filter(function(l){return l.repId!==id;});
    state.tasks.forEach(function(t){ t.repIds = (t.repIds||[]).filter(function(rid){return rid!==id;}); });
    state.folgas = (state.folgas||[]).filter(function(f){return f.repId!==id;});
    if(editing.rep===id) resetRepForm();
    scheduleSave();
    renderAll();
    toast("Excluído: "+(alvo ? alvo.nome : "rep"));
  }

  // =====================================================================
  // DIMENSIONAMENTO (cards por tarefa)
  // =====================================================================
  function dimDiaLabel(iso){
    var p = iso.split("-");
    return new Date(Date.UTC(+p[0], +p[1]-1, +p[2])).toLocaleDateString("pt-BR", {weekday:"short", day:"2-digit", month:"2-digit", timeZone:"UTC"});
  }
  function escalaTrabalha(esc, iso){
    var marcado = Cal.isMarcado(esc, iso);
    return state.escalaModo==="trabalho" ? marcado : !marcado;
  }
  // Painel do dia (aba Calendário) só é desenhado com a aba aberta; ao abri-la, showView desenha o que ficou pendente.
  var calSujo = false;
  function calAtiva(){ return viewAtual==="calendario"; }
  function renderDim(){
    if(!dimDate) dimDate = todayISO();
    document.querySelectorAll(".dim-data-input").forEach(function(inp){ if(inp.value!==dimDate) inp.value = dimDate; });
    document.getElementById("escalaModo").value = state.escalaModo==="trabalho" ? "trabalho" : "folga";

    // barra da aba Dimensionamento: presentes na data (todos, PS incluídos) por área
    var cdDia = contagemDia(dimDate), areasDia = areasDoDia(cdDia);
    document.getElementById("dimBarInfo").textContent = (state.reps.length ? cdDia.total+" de "+state.reps.length+" presentes · "+areasDia.map(function(ar){ return AREA_CURTA[ar.key]+" "+ar.total; }).join(" · ") : "Nenhum rep cadastrado");
    if(!calAtiva()){ calSujo = true; return; }

    // contadores do dia com TODOS (reps e PS); os presentes por área ficam nos blocos por área (renderMes)
    var c = {ativo:0, folga:0, ferias:0, licenca:0, afastado:0, treinamento:0};
    state.reps.forEach(function(r){ c[effStatus(r, dimDate)]++; });
    var extraFolga = cdDia.banco.length + cdDia.trocaFolga.length;
    document.getElementById("dimStrip").innerHTML =
      stripCell("Trabalhando", c.ativo, "green", "green", "Presentes na data" + (cdDia.trocaTrab.length ? " · "+cdDia.trocaTrab.length+" em troca" : "")) +
      stripCell("Folga", c.folga, "folga", "folga", extraFolga ? "Escala + "+extraFolga+" folga"+(extraFolga>1?"s":"")+" extra"+(extraFolga>1?"s":"") : "Pela escala") +
      stripCell("Férias", c.ferias, "ferias", "ferias", "Em férias") +
      stripCell("Licença", c.licenca, "licenca", "licenca", "Em licença") +
      stripCell("Afastados", c.afastado, "rust", "rust", "Afastados");

    // escalas A–D na semana em torno da data (quem a escala manda trabalhar); contagens por dia e por área ficam no calendário
    var dias = [];
    for(var i=-3;i<=3;i++) dias.push(Cal.addDays(dimDate, i));
    var hoje = todayISO();
    var html = '<table><thead><tr><th></th>' + dias.map(function(d){
      return '<th>'+dimDiaLabel(d)+(d===hoje?'<br>hoje':'')+'</th>';
    }).join("") + '</tr></thead><tbody>';
    ESCALAS.forEach(function(e){
      var membros = state.reps.filter(function(r){return r.escala===e;});
      var disp = membros.filter(function(r){return effStatus(r, dimDate)==="ativo";}).length;
      html += '<tr><td class="lbl"><span class="esc-dot" style="background:'+ESC_COR[e]+'"></span>'+escalaBotao(e, "Escala "+e)+
        ' <span class="hint">('+disp+'/'+membros.length+')</span></td>' + dias.map(function(d){
        var on = escalaTrabalha(e, d);
        return '<td class="d '+(on?'on':'off')+(d===dimDate?' sel':'')+'" data-act="dim-dia" data-iso="'+d+'">'+(on?'Trabalha':'Folga')+'</td>';
      }).join("") + '</tr>';
    });
    document.getElementById("dimSemana").innerHTML = html + '</tbody></table>';

    document.getElementById("dimLegenda").innerHTML =
      ['ativo','folga','ferias','licenca','afastado'].map(function(k){
        return '<span class="tag '+STATUS_TAG[k]+'">'+STATUS_LABEL[k]+'</span>';
      }).join("") + '<span class="hint">· Escala marcada nos calendários = '+(state.escalaModo==="trabalho"?"dia de trabalho":"folga")+' · PS contam nos presentes (separados por área), mas não entram nas tarefas · o total do dia já desconta banco de horas e trocas de folga</span>';

    var hint = document.getElementById("dimHint");
    if(Cal.foraDosCalendarios(dimDate)){
      hint.textContent = "Data fora dos calendários enviados (set–dez/2026): a escala é projetada pelo ciclo de 52 semanas deduzido deles.";
      hint.style.display = "block";
    }else{
      hint.style.display = "none";
    }
  }
  function nmHTML(rid){
    var r = state.reps.find(function(x){return x.id===rid;});
    if(!r) return esc("(rep removido)");
    var st = effStatus(r, dimDate);
    var nota = statusNote(r, dimDate);
    return '<span class="nm st-'+st+'">'+esc(r.nome)+'</span>' + (nota ? ' <small>('+esc(nota)+')</small>' : "");
  }
  // ----- preenchimento dinâmico -----
  function elegiveis(t){ return sortReps(state.reps).filter(function(r){ return repElegivel(t, r); }); }
  function subconjunto(t, modo){
    var el = elegiveis(t);
    if(modo==="disp") return el.filter(function(r){ return effStatus(r, dimDate)==="ativo"; });
    if(modo.indexOf("esc:")===0) return el.filter(function(r){ return r.escala===modo.slice(4); });
    return el;
  }
  function todosMarcados(t, lista){
    var ids = t.repIds||[];
    return lista.length>0 && lista.every(function(r){ return ids.indexOf(r.id)>-1; });
  }
  function snapshotMarcacoes(){
    var m = {};
    state.tasks.forEach(function(t){ m[t.id] = (t.repIds||[]).slice(); });
    return m;
  }
  // Aplica uma alteração em massa guardando um nível de "Desfazer" (só se algo mudou).
  function mutarMarcacoes(label, fn){
    var antes = snapshotMarcacoes(), json = JSON.stringify(antes);
    var extra = fn();
    var mudou = JSON.stringify(snapshotMarcacoes()) !== json;
    if(mudou){
      dimUndo = {label:label, snap:antes};
      scheduleSave();
    }
    dimMsg = extra || (mudou ? label : "Nada a alterar.");
    renderTasks();
    return mudou;
  }
  function addIds(t, lista){
    t.repIds = t.repIds || [];
    lista.forEach(function(r){ if(t.repIds.indexOf(r.id)<0) t.repIds.push(r.id); });
  }
  function removeIds(t, lista){
    var rm = {}; lista.forEach(function(r){ rm[r.id] = true; });
    t.repIds = (t.repIds||[]).filter(function(rid){ return !rm[rid]; });
  }
  function fillTask(t, modo){
    var lista = subconjunto(t, modo);
    if(!lista.length) return;
    var nome = modo==="todos" ? "todos" : (modo==="disp" ? "disponíveis na data" : "Escala "+modo.slice(4));
    if(todosMarcados(t, lista)) mutarMarcacoes(t.nome+": "+nome+" desmarcados", function(){ removeIds(t, lista); });
    else mutarMarcacoes(t.nome+": "+nome+" marcados", function(){ addIds(t, lista); });
  }
  function clearTask(t){
    mutarMarcacoes(t.nome+": marcações limpas", function(){ t.repIds = []; });
  }
  function clearAll(){
    mutarMarcacoes("Todas as marcações limpas", function(){ state.tasks.forEach(function(t){ t.repIds = []; }); });
  }
  function fillBySkills(area){
    var n = 0, ignoradas = 0;
    mutarMarcacoes(area ? "Preenchido pelas habilidades ("+CATEGORIA_LABEL[area]+")" : "Preenchido pelas habilidades", function(){
      state.reps.forEach(function(r){
        if(repEhPS(r)) return;
        (r.skills||[]).forEach(function(tid){
          var t = state.tasks.find(function(x){ return x.id===tid; });
          if(!t || (area && tarefaArea(t)!==area)) return;
          if(!repElegivel(t, r)){ ignoradas++; return; }
          t.repIds = t.repIds || [];
          if(t.repIds.indexOf(r.id)<0){ t.repIds.push(r.id); n++; }
        });
      });
      return n ? "Preenchido pelas habilidades: "+n+" marcação(ões) adicionada(s)"+(ignoradas?" ("+ignoradas+" fora da área ignorada(s))":"")+"." :
        "Nenhuma marcação nova: as habilidades já estão marcadas"+(ignoradas?" ou ficam fora da área":"")+".";
    });
  }
  // Limpa as marcações de todas as tarefas de uma área (volta com "Desfazer").
  function limparArea(area){
    var tarefas = state.tasks.filter(function(t){ return tarefaArea(t)===area && (t.repIds||[]).length; });
    if(!tarefas.length){ dimMsg = "Nada a limpar em "+CATEGORIA_LABEL[area]+"."; renderTasks(); return; }
    mutarMarcacoes("Limpo: "+CATEGORIA_LABEL[area], function(){
      tarefas.forEach(function(t){ t.repIds = []; });
      return "";
    });
  }
  function undoMarcacoes(){
    if(!dimUndo) return;
    var u = dimUndo; dimUndo = null;
    state.tasks.forEach(function(t){ if(u.snap[t.id]) t.repIds = u.snap[t.id].slice(); });
    scheduleSave();
    dimMsg = "Desfeito: "+u.label;
    renderTasks();
  }
  function taskTools(t){
    var ids = t.repIds||[];
    function b(modo, texto, lista){
      var on = todosMarcados(t, lista);
      return '<button class="chip-btn'+(on?' on':'')+'" data-act="task-fill" data-mode="'+modo+'" data-id="'+t.id+'"'+(lista.length?'':' disabled')+
        ' title="'+(on?'Desmarcar':'Marcar')+' '+esc(texto)+'">'+texto+' <small>'+lista.length+'</small></button>';
    }
    return '<div class="task-tools"><span class="tt-label">Marcar:</span>' +
      b("todos", "Todos", subconjunto(t, "todos")) +
      ESCALAS.map(function(e){
        return b("esc:"+e, '<span class="esc-dot" style="background:'+ESC_COR[e]+'"></span>'+e, subconjunto(t, "esc:"+e));
      }).join("") +
      b("disp", "Disponíveis", subconjunto(t, "disp")) +
      '<button class="chip-btn clear" data-act="task-clear" data-id="'+t.id+'"'+(ids.length?'':' disabled')+'>Limpar</button>' +
    '</div>';
  }
  function repVisivelNoFiltro(r){
    if(repEhPS(r)) return false;
    if(dimFiltro==="resp") return state.tasks.some(function(t){ return (t.repIds||[]).indexOf(r.id)>-1; });
    if(dimFiltro==="disp") return effStatus(r, dimDate)==="ativo";
    return true;
  }
  // Matriz do dimensionamento: uma tabela por área, com as tarefas da área nas colunas e os reps elegíveis nas linhas.
  function renderMatriz(){
    document.getElementById("taskMatrix").innerHTML = matrizHTML();
  }
  // Matriz do time em uso (texto): usada na visão de um time e, por time, no consolidado.
  function matrizHTML(){
    var reps = sortReps(state.reps).filter(repVisivelNoFiltro);
    if(!reps.length) return '<div class="hint">Nenhum rep nesse filtro.</div>';
    var secoes = secoesDimensionamento();
    return (secoes.length ? secoes.map(function(s){ return matrizSecaoHTML(s, reps); }).join("") : '<div class="hint">Nenhuma tarefa nesta área ainda.</div>') +
      '<div class="hint" style="margin-top:8px;">Clique numa célula para marcar/desmarcar · no nome da tarefa para marcar todos os elegíveis · no nome do rep para marcar as tarefas dele nesta área. “—” = fora da área; PS não aparecem.</div>';
  }
  function matrizSecaoHTML(s, reps){
    var linhas = reps.filter(function(r){ return s.tarefas.some(function(t){ return repElegivel(t, r); }); });
    var disponiveis = linhas.filter(function(r){ return effStatus(r, dimDate)==="ativo"; }).length;
    var cabecalho = '<section class="dim-sec '+areaCls(s.key)+'"><header class="dim-sec-head"><span class="ab-dot"></span><b>'+esc(s.nome)+'</b><span class="dim-sec-n">'+
      plural(s.tarefas.length, "tarefa", "tarefas")+' · '+plural(linhas.length, "rep", "reps")+' · '+disponiveis+' disponíveis na data</span>'+acoesAreaHTML(s.key)+'</header>';
    if(!linhas.length) return cabecalho + '<div class="hint">Nenhum rep elegível para estas tarefas.</div></section>';
    var head = '<tr><th class="mx-corner">Rep \\ Tarefa</th>' + s.tarefas.map(function(t){
      var ids = t.repIds||[], fixa = areaFixa(t.nome);
      var resp = state.reps.filter(function(r){ return ids.indexOf(r.id)>-1 && repElegivel(t, r); });
      var disp = resp.filter(function(r){ return effStatus(r, dimDate)==="ativo"; }).length;
      return '<th class="mx-col"><button class="mx-colbtn" data-act="mx-col" data-id="'+t.id+'" title="Marcar/desmarcar todos os elegíveis de '+esc(t.nome)+'">'+
        esc(t.nome)+(fixa ? '<small>só '+CATEGORIA_LABEL[fixa]+' (sem PS)</small>' : '')+'<small class="mx-cnt">'+disp+'/'+resp.length+' disp.</small></button></th>';
    }).join("") + '</tr>';
    var corpo = linhas.map(function(r){
      var st = effStatus(r, dimDate);
      var celulas = s.tarefas.map(function(t){
        if(!repElegivel(t, r)) return '<td class="mx-cell na" title="Fora da área desta tarefa">—</td>';
        var on = (t.repIds||[]).indexOf(r.id)>-1;
        return '<td class="mx-cell"><button class="mx-btn'+(on?' on st-'+st:'')+'" data-act="mx-cell" data-task="'+t.id+'" data-rep="'+r.id+'" aria-pressed="'+(on?"true":"false")+'">'+(on?'✓':'')+'</button></td>';
      }).join("");
      return '<tr><th class="mx-row st-'+st+'"><button class="mx-rowbtn" data-act="mx-row" data-id="'+r.id+'" data-area="'+s.key+'" title="Marcar/desmarcar as tarefas deste rep nesta área">'+
        (r.escala?'<span class="esc-dot" style="background:'+ESC_COR[r.escala]+'"></span>':'')+esc(r.nome)+
        (statusNote(r, dimDate)?' <small>'+esc(statusNote(r, dimDate))+'</small>':'')+'</button></th>'+celulas+'</tr>';
    }).join("");
    return cabecalho + '<div class="mx-scroll"><table class="mx"><thead>'+head+'</thead><tbody>'+corpo+'</tbody></table></div></section>';
  }
  function toggleMatrizCol(t){
    var lista = elegiveis(t);
    if(!lista.length) return;
    if(todosMarcados(t, lista)) mutarMarcacoes(t.nome+": todos desmarcados", function(){ removeIds(t, lista); });
    else mutarMarcacoes(t.nome+": todos marcados", function(){ addIds(t, lista); });
  }
  function toggleMatrizRow(r, area){
    var ts = state.tasks.filter(function(t){ return repElegivel(t, r) && (!area || tarefaArea(t)===area); });
    if(!ts.length) return;
    var tudo = ts.every(function(t){ return (t.repIds||[]).indexOf(r.id)>-1; });
    mutarMarcacoes(r.nome+": "+(tudo?"desmarcado":"marcado")+" em "+(area ? "as tarefas de "+CATEGORIA_LABEL[area] : "todas as tarefas"), function(){
      ts.forEach(function(t){ if(tudo) removeIds(t, [r]); else addIds(t, [r]); });
    });
  }
  function renderDimToolbar(){
    Array.prototype.forEach.call(document.querySelectorAll("[data-act='dim-view']"), function(b){
      var on = b.dataset.mode===dimView;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-act='dim-area']"), function(b){
      var on = b.dataset.area===dimArea;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    document.getElementById("dimUndoBtn").disabled = !dimUndo;
    document.getElementById("dimUndoBtn").title = dimUndo ? "Desfazer: "+dimUndo.label : "Nada para desfazer";
    document.getElementById("dimClearAll").disabled = !state.tasks.some(function(t){ return (t.repIds||[]).length; });
    var m = document.getElementById("dimMsg");
    m.textContent = dimMsg;
    m.style.display = dimMsg ? "inline" : "none";
  }
  // Responsáveis elegíveis da tarefa e quantos estão disponíveis na data de referência.
  // sem = tem responsáveis, mas ninguém trabalha na data (cobertura zerada); semResp = ninguém marcado ainda.
  function coberturaTarefa(t){
    var ids = t.repIds||[];
    var resp = state.reps.filter(function(r){ return ids.indexOf(r.id)>-1 && repElegivel(t, r); });
    var disp = resp.filter(function(r){ return effStatus(r, dimDate)==="ativo"; }).length;
    return {resp:resp, disp:disp, semResp:resp.length===0, sem:resp.length>0 && disp===0};
  }
  // Cartão de uma tarefa: responsáveis, cobertura na data e as caixas de quem pode assumir.
  function tarefaCardHTML(t){
    var ids = t.repIds||[];
    var area = tarefaArea(t), fixa = areaFixa(t.nome);
    var cb = coberturaTarefa(t), resp = cb.resp, disp = cb.disp;
    var fora = state.reps.filter(function(r){return ids.indexOf(r.id)>-1 && !repElegivel(t, r);});
    var alerta = cb.semResp ? '<span class="tag tag-amber" title="Marque abaixo quem é responsável por esta tarefa">Sem responsáveis</span>' :
      (cb.sem ? '<span class="tag tag-rust" title="Os responsáveis não estão disponíveis em '+fmtDate(dimDate)+'">Sem cobertura na data</span>' : '');
    var cov;
    if(resp.length===0){
      cov = '<div class="cov"><div class="cov-head"><span>Sem responsáveis'+(fixa?' de '+CATEGORIA_LABEL[fixa]:'')+'</span></div></div>';
    }else{
      var pct = Math.round(disp/resp.length*100);
      var cls = disp===0 ? "cov-bad" : (pct<50 ? "cov-mid" : "cov-ok");
      cov = '<div class="cov"><div class="cov-head"><span>Disponíveis na data</span><b>'+disp+' de '+resp.length+'</b></div>' +
        '<div class="cov-bar"><div class="cov-fill '+cls+'" style="width:'+pct+'%"></div></div></div>';
    }
    var lista = sortReps(state.reps).filter(function(r){
      var elegivel = repElegivel(t, r), atribuido = ids.indexOf(r.id)>-1;
      if(!elegivel && !atribuido) return false;
      if(dimFiltro==="resp") return atribuido;
      if(dimFiltro==="disp") return elegivel && effStatus(r, dimDate)==="ativo";
      return true;
    });
    var repChecks = state.reps.length ? (lista.length ? lista.map(function(r){
      var isResp = ids.indexOf(r.id)>-1;
      var foraArea = !repElegivel(t, r);
      var st = foraArea ? "fora" : effStatus(r, dimDate);
      var nota = foraArea ? repMotivoFora(r) : [r.escala ? r.escala : "", statusNote(r, dimDate)].filter(Boolean).join(" · ");
      var exr = foraArea ? null : extraDe(r, dimDate);
      return '<label class="rep-box'+(r.escala ? ' esc-'+String(r.escala).toLowerCase() : '')+' st-'+st+(isResp?' is-resp':'')+(exr ? (exr.tipo==="troca-trabalho" ? ' ex-trab' : ' ex-folga') : '')+'"><input type="checkbox" class="task-rep-toggle" data-task="'+t.id+'" data-rep="'+r.id+'" '+(isResp?"checked":"")+'>'+
        '<i class="rb-dot"></i>'+esc(r.nome)+(nota?' <small>'+esc(nota)+'</small>':'')+'</label>';
    }).join("") : '<span class="hint">Nenhum rep nesse filtro'+(fixa?' (só reps de '+CATEGORIA_LABEL[fixa]+', sem PS)':'')+'.</span>') : '<span class="hint">Cadastre reps na aba Equipe.</span>';
    return '<div class="card" data-key="task:'+esc(t.id)+'">' +
      '<div class="card-head">' +
        '<div class="card-title">'+esc(t.nome)+'</div>' +
        '<div class="row-actions">' +
          '<button class="btn-ghost" data-act="edit-task" data-id="'+t.id+'">Editar</button>' +
          '<button class="btn-ghost" data-act="del-task" data-id="'+t.id+'">Excluir</button>' +
        '</div>' +
      '</div>' +
      '<div class="card-tags"><span class="tag tag-dark">'+(CATEGORIA_LABEL[area]||"—")+'</span>' +
        (fixa ? '<span class="tag tag-folga">só reps de '+CATEGORIA_LABEL[fixa]+' (sem PS)</span>' : '') + alerta + '</div>' +
      cov +
      taskTools(t) +
      '<div class="card-section-label">Reps responsáveis</div>' +
      '<div class="check-list">'+repChecks+'</div>' +
      (fora.length ? '<div class="hint" style="margin-top:8px;">'+fora.length+' rep(s) de outra área ou PS estão atribuídos e são ignorados no cálculo. Desmarque para limpar.</div>' : '') +
    '</div>';
  }
  // Tarefas agrupadas por área (Inventário e Qualidade primeiro; o que sobrar vai em "Outras"). Dentro da área, ordem de cadastro.
  function secoesDimensionamento(){
    var ordem = ["inventario","qualidade"], grupos = {};
    state.tasks.forEach(function(t){ var k = tarefaArea(t); (grupos[k] = grupos[k] || []).push(t); });
    var chaves = ordem.concat(Object.keys(grupos).filter(function(k){ return ordem.indexOf(k)<0; }));
    return chaves.filter(function(k){ return grupos[k] && (dimArea==="todas" || dimArea===k); }).map(function(k){
      return {key:k, nome:CATEGORIA_LABEL[k] || "Outras", tarefas:grupos[k]};
    });
  }
  // Botões de uma área: preencher pelas habilidades só dela, ou limpar só as marcações dela.
  function acoesAreaHTML(area){
    return '<span class="dim-sec-acoes"><button class="btn" data-act="fill-skills-area" data-area="'+area+'" title="Marca os reps nas tarefas de '+esc(CATEGORIA_LABEL[area])+' que eles sabem realizar">Preencher habilidades</button>'+
      '<button class="btn" data-act="clear-area" data-area="'+area+'" title="Limpa as marcações de todas as tarefas de '+esc(CATEGORIA_LABEL[area])+'">Limpar área</button></span>';
  }
  // Seção de uma área no modo Cards: cabeçalho com contagens e os cartões da área.
  function secaoTarefasHTML(s){
    var coberturas = s.tarefas.map(coberturaTarefa);
    var sem = coberturas.filter(function(c){ return c.sem; }).length, semResp = coberturas.filter(function(c){ return c.semResp; }).length;
    var avisos = (sem ? '<span class="tag tag-rust">'+sem+' sem cobertura na data</span>' : '') + (semResp ? '<span class="tag tag-amber">'+semResp+' sem responsáveis</span>' : '');
    var elegiveis = state.reps.filter(function(r){ return !repEhPS(r) && s.tarefas.some(function(t){ return repElegivel(t, r); }); });
    var disp = elegiveis.filter(function(r){ return effStatus(r, dimDate)==="ativo"; }).length;
    return '<section class="dim-sec '+areaCls(s.key)+'">' +
      '<header class="dim-sec-head"><span class="ab-dot"></span><b>'+esc(s.nome)+'</b><span class="dim-sec-n">'+plural(s.tarefas.length, "tarefa", "tarefas")+' · '+disp+' de '+plural(elegiveis.length, "rep", "reps")+' disponíveis na data</span>'+
      (avisos ? '<span class="dim-sec-avisos">'+avisos+'</span>' : '')+acoesAreaHTML(s.key)+'</header>' +
      '<div class="card-grid">'+s.tarefas.map(tarefaCardHTML).join("")+'</div>' +
    '</section>';
  }
  function renderTasks(){
    var todos = modoUnificado && filtroTime.dimensionamento==="todos";
    document.getElementById("view-dimensionamento").classList.toggle("dim-consolidado", todos);
    if(todos) return renderTasksTodos();
    document.getElementById("taskGrid").inert = false; document.getElementById("taskMatrix").inert = false;
    var cobs = state.tasks.map(coberturaTarefa);
    var nSem = cobs.filter(function(c){ return c.sem; }).length, nSemResp = cobs.filter(function(c){ return c.semResp; }).length;
    var metaEl = document.getElementById("taskMeta");
    metaEl.textContent = state.tasks.length + " tarefa(s)" + (nSem ? " · "+nSem+" sem cobertura na data" : "") + (nSemResp ? " · "+nSemResp+" sem responsáveis" : "");
    metaEl.classList.toggle("warn", nSem>0);
    var grid = document.getElementById("taskGrid");
    var empty = document.getElementById("taskEmpty");
    var matriz = document.getElementById("taskMatrix");
    renderDimToolbar();
    if(state.tasks.length===0){
      grid.innerHTML = "";
      matriz.innerHTML = "";
      empty.style.display = "block";
      renderResumo();
      return;
    }
    empty.style.display = "none";
    grid.style.display = dimView==="cards" ? "" : "none";
    matriz.style.display = dimView==="matriz" ? "block" : "none";
    if(dimView==="matriz"){ renderMatriz(); grid.innerHTML = ""; renderResumo(); return; }
    matriz.innerHTML = "";
    var secoes = secoesDimensionamento();
    grid.innerHTML = secoes.length ? secoes.map(secaoTarefasHTML).join("") : '<div class="hint">Nenhuma tarefa nesta área ainda.</div>';

    renderResumo();
  }
  // Dimensionamento com "Todos os times": cada time em seu bloco, só para ver (sem ações de escrita).
  function renderTasksTodos(){
    var grid = document.getElementById("taskGrid"), matriz = document.getElementById("taskMatrix"), empty = document.getElementById("taskEmpty");
    var totalTarefas = TIMES.reduce(function(n, t){ return n + ((root.times[t.key] || {}).tasks || []).length; }, 0);
    document.getElementById("taskMeta").textContent = totalTarefas + " tarefa(s) nos dois times";
    renderDimToolbar();
    empty.style.display = "none";
    grid.style.display = dimView==="cards" ? "" : "none";
    matriz.style.display = dimView==="matriz" ? "block" : "none";
    var blocos = '<div class="hint dim-so-leitura">Visão do turno, só para ver. Para marcar responsáveis, escolha um time no filtro acima.</div>' +
      TIMES.map(function(t){ return comTime(t.key, function(){ return dimTimeHTML(t); }); }).join("");
    grid.innerHTML = dimView==="cards" ? blocos : "";
    matriz.innerHTML = dimView==="matriz" ? blocos : "";
    grid.inert = true; matriz.inert = true;
    renderResumo();
  }
  function dimTimeHTML(t){
    var corpo = dimView==="matriz" ? matrizHTML() : (secoesDimensionamento().map(secaoTarefasHTML).join("") || '<div class="hint">Nenhuma tarefa nesta área ainda.</div>');
    return '<section class="dim-time-bloco"><header class="dim-time-head"><b>'+esc(t.nome)+'</b><span class="dim-sec-n">'+plural(state.tasks.length, "tarefa", "tarefas")+'</span></header>'+corpo+'</section>';
  }
  function renderResumo(){
    var wrap = document.getElementById("resumoGrid");
    var icons = {inventario:"📋", qualidade:"✅"};
    function repsDaTarefa(t){
      return (t.repIds||[]).filter(function(rid){
        var r = state.reps.find(function(x){return x.id===rid;});
        return r && repElegivel(t, r);
      });
    }

    var invTasks = state.tasks.filter(function(t){ return tarefaArea(t)==="inventario"; });
    var invItems = invTasks.map(function(t){
      var names = repsDaTarefa(t).map(nmHTML).join(", ") || "—";
      return '<div class="resumo-item"><span class="dot">•</span><div><b>'+esc(t.nome)+':</b> '+names+'</div></div>';
    }).join("") || '<div class="hint">Nenhuma tarefa nessa área ainda.</div>';

    var qltTasks = state.tasks.filter(function(t){ return tarefaArea(t)==="qualidade"; });
    var repTaskMap = {};
    qltTasks.forEach(function(t){
      repsDaTarefa(t).forEach(function(rid){
        if(!repTaskMap[rid]) repTaskMap[rid] = [];
        repTaskMap[rid].push(t.nome);
      });
    });
    var qltRepIds = Object.keys(repTaskMap).sort(function(a,b){ return repName(a).localeCompare(repName(b)); });
    var qltItems = qltRepIds.map(function(rid){
      return '<div class="resumo-item"><span class="dot check">✓</span><div><b>'+nmHTML(rid)+':</b> '+esc(repTaskMap[rid].join(", "))+'</div></div>';
    }).join("") || '<div class="hint">Nenhuma tarefa nessa área ainda.</div>';

    var cards = { inventario: invItems, qualidade: qltItems };

    wrap.innerHTML = ["inventario","qualidade"].map(function(cat){
      return '<div class="resumo-card">' +
        '<div class="resumo-head">' +
          '<div class="resumo-icon">'+icons[cat]+'</div>' +
          '<div class="resumo-title">'+CATEGORIA_LABEL[cat]+'</div>' +
        '</div>' +
        '<div class="resumo-list">'+cards[cat]+'</div>' +
      '</div>';
    }).join("");
  }
  function syncTaskAreaLock(){
    var f = areaFixa(document.getElementById("taskNome").value);
    var sel = document.getElementById("taskCategoria"), hint = document.getElementById("taskAreaHint");
    if(f){
      sel.value = f; sel.disabled = true;
      hint.textContent = "Área fixa desta tarefa: só reps de " + CATEGORIA_LABEL[f] + ", sem PS.";
      hint.style.display = "block";
    }else{
      sel.disabled = false;
      hint.style.display = "none";
    }
  }
  function startTaskEdit(t){
    if(!t) return;
    abrirParaEditar("task");
    editing.task = t.id;
    document.getElementById("taskFormTitle").textContent = "Editar tarefa";
    document.getElementById("taskNome").value = t.nome;
    document.getElementById("taskCategoria").value = t.categoria||"inventario";
    syncTaskAreaLock();
    document.getElementById("taskSaveBtn").textContent = "Salvar";
    document.getElementById("taskCancelBtn").style.display = "inline-block";
  }
  function resetTaskForm(){
    editing.task = null;
    fecharAposEditar("task");
    document.getElementById("taskFormTitle").textContent = "Adicionar tarefa";
    document.getElementById("taskNome").value = "";
    document.getElementById("taskCategoria").value = "inventario";
    syncTaskAreaLock();
    document.getElementById("taskSaveBtn").textContent = "Adicionar";
    document.getElementById("taskCancelBtn").style.display = "none";
  }
  function saveTask(){
    var nome = document.getElementById("taskNome").value.trim();
    if(!nome){ document.getElementById("taskNome").focus(); return; }
    var categoria = areaFixa(nome) || document.getElementById("taskCategoria").value;
    var editou = !!editing.task, idSalvo;
    if(editing.task){
      var t = state.tasks.find(function(x){return x.id===editing.task;});
      if(t){ t.nome = nome; t.categoria = categoria; idSalvo = t.id; }
      else{ idSalvo = uid(); state.tasks.push({id:idSalvo, nome:nome, categoria:categoria, repIds:[]}); }
    }else{
      idSalvo = uid();
      state.tasks.push({id:idSalvo, nome:nome, categoria:categoria, repIds:[]});
    }
    resetTaskForm();
    scheduleSave();
    renderAll();
    toast((editou ? "Tarefa atualizada: " : "Tarefa adicionada: ")+nome);
    destacar("task:"+idSalvo, editou);
    if(!editou){ var campo = document.getElementById("taskNome"); if(campo.offsetParent) campo.focus({preventScroll:true}); }
  }
  function deleteTask(id){
    var alvo = state.tasks.find(function(t){return t.id===id;});
    state.tasks = state.tasks.filter(function(t){return t.id!==id;});
    state.reps.forEach(function(r){ r.skills = (r.skills||[]).filter(function(tid){return tid!==id;}); });
    if(editing.task===id) resetTaskForm();
    scheduleSave();
    renderAll();
    toast("Tarefa excluída: "+(alvo ? alvo.nome : ""));
  }
  function toggleTaskRep(taskId, repId){
    var t = state.tasks.find(function(x){return x.id===taskId;});
    if(!t) return;
    var alvo = state.reps.find(function(x){return x.id===repId;});
    if(alvo && repEhPS(alvo)) return;
    t.repIds = t.repIds || [];
    var idx = t.repIds.indexOf(repId);
    if(idx>-1) t.repIds.splice(idx,1); else t.repIds.push(repId);
    dimMsg = "";
    scheduleSave();
    renderTasks();
  }

  // =====================================================================
  // PONTOS ALINHADOS
  // =====================================================================
  function pontoRepsForCategoria(cat){
    return sortReps(state.reps.filter(function(r){ return r.categoria===cat; }));
  }
  function renderPontoRepsChecklist(selectedIds){
    var cat = document.getElementById("pontoCategoria").value;
    var list = pontoRepsForCategoria(cat);
    var wrap = document.getElementById("pontoReps");
    if(list.length===0){
      wrap.innerHTML = '<span class="hint">Nenhum rep cadastrado nessa área ainda.</span>';
      return;
    }
    wrap.innerHTML = list.map(function(r){
      var checked = selectedIds && selectedIds.indexOf(r.id)>-1 ? "checked" : "";
      return '<label><input type="checkbox" class="ponto-rep-check" value="'+r.id+'" '+checked+'>'+esc(r.nome)+'</label>';
    }).join("");
  }
  function getCheckedPontoReps(){
    return Array.prototype.slice.call(document.querySelectorAll(".ponto-rep-check:checked")).map(function(c){return c.value;});
  }
  // Filtro e busca da lista de pontos (valem só nesta tela).
  var pontoFiltro = "todos", pontoBusca = "";
  var PONTO_CHIPS = [["todos","Todos"], ["pendentes","Pendentes"], ["concluidos","Concluídos"]];
  function renderPontos(){
    var hoje = todayISO(), tot = state.pontos.length;
    var pend = state.pontos.filter(function(p){ return p.status!=="concluido"; });
    var conc = tot - pend.length;
    document.getElementById("pontosMeta").textContent = tot + " registro(s)";
    if(!editing.ponto) renderPontoRepsChecklist(getCheckedPontoReps());

    var maisAntigo = pend.reduce(function(m, p){ return (isoOk(p.data) && (!m || p.data<m.data)) ? p : m; }, null);
    var diasParado = maisAntigo ? Math.max(0, Cal.diasDesdeEpoch(hoje) - Cal.diasDesdeEpoch(maisAntigo.data)) : 0;
    document.getElementById("pontosStrip").innerHTML =
      stripCell("Registros", tot, "", "teal", "Pontos alinhados") +
      stripCell("Pendentes", pend.length, pend.length ? "amber" : "", "amber", pend.length ? "ainda a resolver" : "nada pendente") +
      stripCell("Concluídos", conc, conc ? "green" : "", "green", tot ? Math.round(conc/tot*100)+"% do total" : "—") +
      stripCell("Pendente mais antigo", maisAntigo ? plural(diasParado, "dia", "dias") : "—", maisAntigo && diasParado>14 ? "rust" : "", maisAntigo && diasParado>14 ? "rust" : "", maisAntigo ? esc(fmtDate(maisAntigo.data)+" · "+(CATEGORIA_LABEL[maisAntigo.categoria]||"")) : "Sem pendências");
    document.getElementById("pontoToolbar").style.display = tot ? "" : "none";
    var cont = {todos:tot, pendentes:pend.length, concluidos:conc};
    document.getElementById("pontoChips").innerHTML = PONTO_CHIPS.map(function(c){
      var on = pontoFiltro===c[0];
      return '<button type="button" class="fchip'+(on?' on':'')+(cont[c[0]]?'':' zero')+'" data-act="ponto-filtro" data-v="'+c[0]+'" aria-pressed="'+(on?'true':'false')+'">'+c[1]+'<b>'+cont[c[0]]+'</b></button>';
    }).join("");

    var body = document.getElementById("pontoTableBody");
    var empty = document.getElementById("pontoEmpty");
    // pendentes primeiro; dentro de cada grupo, os mais recentes no topo
    var q = normNome(pontoBusca);
    var list = state.pontos.filter(function(p){
      if(pontoFiltro==="pendentes" && p.status==="concluido") return false;
      if(pontoFiltro==="concluidos" && p.status!=="concluido") return false;
      if(q && normNome(p.texto+" "+(p.repIds||[]).map(repName).join(" ")+" "+(CATEGORIA_LABEL[p.categoria]||"")).indexOf(q)<0) return false;
      return true;
    }).sort(function(a,b){
      var ga = a.status==="concluido" ? 1 : 0, gb = b.status==="concluido" ? 1 : 0;
      return (ga-gb) || (b.data||"").localeCompare(a.data||"");
    });
    if(tot===0){ body.innerHTML=""; empty.style.display="block"; return; }
    empty.style.display = "none";
    if(list.length===0){
      body.innerHTML = '<tr><td colspan="6" class="hint" style="padding:14px 12px;">Nenhum ponto neste filtro ou busca.</td></tr>';
      return;
    }
    body.innerHTML = list.map(function(p){
      var concl = p.status==="concluido";
      var statusCls = concl ? "tag-green" : "tag-amber";
      var statusLabel = concl ? "Concluído" : "Pendente";
      var nomes = (p.repIds||[]).map(repName).join(", ") || "—";
      return '<tr data-key="ponto:'+esc(p.id)+'">' +
        '<td class="num">'+fmtDate(p.data)+'</td>' +
        '<td><span class="tag tag-dark">'+(CATEGORIA_LABEL[p.categoria]||"—")+'</span></td>' +
        '<td>'+esc(nomes)+'</td>' +
        '<td>'+esc(p.texto)+'</td>' +
        '<td><button type="button" class="tag tag-btn '+statusCls+'" data-act="toggle-ponto" data-id="'+esc(p.id)+'" title="'+(concl ? 'Clique para reabrir (volta a pendente)' : 'Clique para marcar como concluído')+'">'+statusLabel+'</button></td>' +
        '<td class="row-actions">' +
          '<button class="btn-ghost" data-act="edit-ponto" data-id="'+p.id+'">Editar</button>' +
          '<button class="btn-ghost" data-act="del-ponto" data-id="'+p.id+'">Excluir</button>' +
        '</td>' +
      '</tr>';
    }).join("");
  }
  function togglePonto(id){
    var p = state.pontos.find(function(x){return x.id===id;});
    if(!p) return;
    p.status = p.status==="concluido" ? "pendente" : "concluido";
    scheduleSave();
    renderAll();
    toast(p.status==="concluido" ? "Ponto concluído" : "Ponto reaberto: voltou para pendente");
    destacar("ponto:"+p.id, true);
  }
  function startPontoEdit(p){
    if(!p) return;
    abrirParaEditar("ponto");
    editing.ponto = p.id;
    document.getElementById("pontoFormTitle").textContent = "Editar ponto";
    document.getElementById("pontoCategoria").value = p.categoria||"inventario";
    document.getElementById("pontoData").value = p.data;
    document.getElementById("pontoTexto").value = p.texto;
    document.getElementById("pontoStatus").value = p.status;
    renderPontoRepsChecklist(p.repIds||[]);
    document.getElementById("pontoSaveBtn").textContent = "Salvar";
    document.getElementById("pontoCancelBtn").style.display = "inline-block";
  }
  function resetPontoForm(){
    editing.ponto = null;
    fecharAposEditar("ponto");
    document.getElementById("pontoFormTitle").textContent = "Registrar ponto";
    document.getElementById("pontoCategoria").value = "inventario";
    document.getElementById("pontoData").value = todayISO();
    document.getElementById("pontoTexto").value = "";
    document.getElementById("pontoStatus").value = "pendente";
    renderPontoRepsChecklist([]);
    document.getElementById("pontoSaveBtn").textContent = "Registrar";
    document.getElementById("pontoCancelBtn").style.display = "none";
  }
  function savePonto(){
    var texto = document.getElementById("pontoTexto").value.trim();
    var repIds = getCheckedPontoReps();
    if(!texto || repIds.length===0){ document.getElementById("pontoTexto").focus(); return; }
    var data = {
      categoria: document.getElementById("pontoCategoria").value,
      data: document.getElementById("pontoData").value || todayISO(),
      texto: texto,
      status: document.getElementById("pontoStatus").value,
      repIds: repIds
    };
    var editou = !!editing.ponto, idSalvo;
    if(editing.ponto){
      var p = state.pontos.find(function(p){return p.id===editing.ponto;});
      if(p){ Object.assign(p, data); idSalvo = p.id; }else{ data.id = uid(); idSalvo = data.id; state.pontos.push(data); }
    }else{
      data.id = uid();
      idSalvo = data.id;
      state.pontos.push(data);
    }
    resetPontoForm();
    scheduleSave();
    renderAll();
    toast(editou ? "Ponto atualizado" : "Ponto registrado");
    destacar("ponto:"+idSalvo, editou);
    if(!editou){ var campo = document.getElementById("pontoTexto"); if(campo.offsetParent) campo.focus({preventScroll:true}); }
  }
  function deletePonto(id){
    state.pontos = state.pontos.filter(function(p){return p.id!==id;});
    if(editing.ponto===id) resetPontoForm();
    scheduleSave();
    renderAll();
    toast("Ponto excluído");
  }

  // =====================================================================
  // LOST
  // =====================================================================
  function fillRepSelect(sel){
    var current = sel.value;
    if(state.reps.length===0){
      sel.innerHTML = '<option value="">Nenhum rep cadastrado</option>';
      return;
    }
    sel.innerHTML = sortReps(state.reps).map(function(r){ return '<option value="'+r.id+'">'+esc(r.nome)+(r.escala?' · Escala '+esc(r.escala):'')+'</option>'; }).join("");
    if(current) sel.value = current;
  }
  function computeLostByMU(){
    var map = {};
    state.lost.forEach(function(l){
      var mu = (l.mu||"").trim() || "—";
      if(!map[mu]) map[mu] = {mu:mu, quantidade:0, valor:0};
      map[mu].quantidade += Number(l.quantidade)||0;
      map[mu].valor += Number(l.valor)||0;
    });
    return Object.keys(map).map(function(k){return map[k];}).sort(function(a,b){return b.valor-a.valor;});
  }
  function computeLostByRep(){
    var map = {};
    state.lost.forEach(function(l){
      if(!map[l.repId]) map[l.repId] = {repId:l.repId, quantidade:0, valor:0};
      map[l.repId].quantidade += Number(l.quantidade)||0;
      map[l.repId].valor += Number(l.valor)||0;
    });
    return Object.keys(map).map(function(k){return map[k];}).sort(function(a,b){return b.valor-a.valor;});
  }
  function renderLost(){
    fillRepSelect(document.getElementById("lostRep"));
    var total = state.lost.reduce(function(s,l){return s+(Number(l.valor)||0);}, 0);
    var byRep = computeLostByRep();
    var offender = byRep[0];
    var muRows = computeLostByMU(), muTop = muRows[0];
    var strip = document.getElementById("lostStrip");
    strip.innerHTML =
      stripCell("Registros", state.lost.length, "", "", "Lost registrados") +
      stripCell("Valor total perdido", fmtMoney(total), "rust", "rust", "Somado de todos os MU") +
      stripCell("MU mais crítico", muTop ? esc(muTop.mu) : "—", "rust", "rust", muTop ? fmtMoney(muTop.valor)+" · "+(total>0 ? Math.round(muTop.valor/total*100) : 0)+"% do total" : "Sem registros ainda") +
      stripCell("Rep ofensor", offender ? esc(repName(offender.repId)) : "—", "rust", "rust", offender ? fmtMoney(offender.valor)+" acumulado" : "Sem registros ainda");

    document.getElementById("lostMeta").textContent = state.lost.length + " registro(s)";

    // barra de cada MU proporcional à maior perda (valor; se não houver valor, quantidade)
    var maxV = muRows.reduce(function(m, x){ return Math.max(m, x.valor); }, 0), maxQ = muRows.reduce(function(m, x){ return Math.max(m, x.quantidade); }, 0);
    document.getElementById("lostMuTableBody").innerHTML = muRows.length ? muRows.map(function(m){
      var pct = maxV>0 ? m.valor/maxV*100 : (maxQ>0 ? m.quantidade/maxQ*100 : 0);
      return '<tr><td>'+esc(m.mu)+'<span class="minibar" title="Proporção da maior perda"><i style="width:'+pct.toFixed(1)+'%"></i></span></td><td class="num">'+m.quantidade+'</td><td class="num" style="text-align:right;">'+fmtMoney(m.valor)+'</td></tr>';
    }).join("") : '<tr><td colspan="3" class="hint" style="padding:14px 12px;">Sem registros ainda.</td></tr>';

    var body = document.getElementById("lostTableBody");
    var empty = document.getElementById("lostEmpty");
    if(state.lost.length===0){ body.innerHTML=""; empty.style.display="block"; return; }
    empty.style.display = "none";
    body.innerHTML = state.lost.slice().reverse().map(function(l){
      return '<tr data-key="lost:'+esc(l.id)+'">' +
        '<td>'+esc(repName(l.repId))+'</td>' +
        '<td>'+esc(l.mu||"—")+'</td>' +
        '<td class="num">'+(Number(l.quantidade)||0)+'</td>' +
        '<td class="num" style="text-align:right;">'+fmtMoney(l.valor)+'</td>' +
        '<td class="row-actions">' +
          '<button class="btn-ghost" data-act="edit-lost" data-id="'+l.id+'">Editar</button>' +
          '<button class="btn-ghost" data-act="del-lost" data-id="'+l.id+'">Excluir</button>' +
        '</td>' +
      '</tr>';
    }).join("");
  }
  function startLostEdit(l){
    if(!l) return;
    abrirParaEditar("lost");
    editing.lost = l.id;
    document.getElementById("lostFormTitle").textContent = "Editar lost";
    document.getElementById("lostRep").value = l.repId;
    document.getElementById("lostMu").value = l.mu||"";
    document.getElementById("lostQuantidade").value = l.quantidade;
    document.getElementById("lostValor").value = l.valor;
    document.getElementById("lostSaveBtn").textContent = "Salvar";
    document.getElementById("lostCancelBtn").style.display = "inline-block";
  }
  function resetLostForm(){
    editing.lost = null;
    fecharAposEditar("lost");
    document.getElementById("lostFormTitle").textContent = "Registrar lost";
    document.getElementById("lostMu").value = "";
    document.getElementById("lostQuantidade").value = "";
    document.getElementById("lostValor").value = "";
    document.getElementById("lostSaveBtn").textContent = "Registrar";
    document.getElementById("lostCancelBtn").style.display = "none";
  }
  function saveLost(){
    var repId = document.getElementById("lostRep").value;
    var mu = document.getElementById("lostMu").value.trim();
    if(!repId || !mu){ document.getElementById("lostMu").focus(); return; }
    var data = {
      repId: repId,
      mu: mu,
      quantidade: Number(document.getElementById("lostQuantidade").value)||0,
      valor: Number(document.getElementById("lostValor").value)||0
    };
    var editou = !!editing.lost, idSalvo;
    if(editing.lost){
      var l = state.lost.find(function(l){return l.id===editing.lost;});
      if(l){ Object.assign(l, data); idSalvo = l.id; }else{ data.id = uid(); idSalvo = data.id; state.lost.push(data); }
    }else{
      data.id = uid();
      idSalvo = data.id;
      state.lost.push(data);
    }
    resetLostForm();
    scheduleSave();
    renderAll();
    toast(editou ? "Lost atualizado" : "Lost registrado: "+mu);
    destacar("lost:"+idSalvo, editou);
    if(!editou){ var campo = document.getElementById("lostMu"); if(campo.offsetParent) campo.focus({preventScroll:true}); }
  }
  function deleteLost(id){
    state.lost = state.lost.filter(function(l){return l.id!==id;});
    if(editing.lost===id) resetLostForm();
    scheduleSave();
    renderAll();
    toast("Lost excluído");
  }

  // =====================================================================
  // FOLGAS EXTRAS (banco de horas e troca de folga)
  // =====================================================================
  var folgasMes = "", folgaFiltroRep = "", folgaFiltroPer = "mes", folgaTocado = false;
  var folgaOcultaBanco = false, folgaOcultaPassados = true; // a lista mostra o banco de horas e esconde as datas já passadas
  var ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
  function isoOk(s){ return ISO_RE.test(String(s||"")); }
  function diasEntre(a, b){ return Cal.diasDesdeEpoch(b) - Cal.diasDesdeEpoch(a) + 1; } // inclusivo
  function diaSemana(iso){
    if(!isoOk(iso)) return "";
    var p = iso.split("-");
    return new Date(Date.UTC(+p[0], +p[1]-1, +p[2])).toLocaleDateString("pt-BR", {weekday:"short", timeZone:"UTC"});
  }
  function diaMes(iso){ if(!isoOk(iso)) return "—"; var p = iso.split("-"); return p[2]+"/"+p[1]; }
  function ehFimDeSemana(iso){
    if(!isoOk(iso)) return false;
    var p = iso.split("-"), d = new Date(Date.UTC(+p[0], +p[1]-1, +p[2])).getUTCDay();
    return d===0 || d===6;
  }
  function mesLabel(ym){
    var p = ym.split("-");
    var s = new Date(Date.UTC(+p[0], +p[1]-1, 1)).toLocaleDateString("pt-BR", {month:"long", year:"numeric", timeZone:"UTC"});
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function addMeses(ym, n){
    var p = ym.split("-"), m0 = (+p[1]-1) + n;
    var y = +p[0] + Math.floor(m0/12), m = ((m0%12)+12)%12;
    return y + "-" + String(m+1).padStart(2,"0");
  }
  function diasDoMes(ym){ var p = ym.split("-"); return new Date(Date.UTC(+p[0], +p[1], 0)).getUTCDate(); }
  function repPorId(id){ return state.reps.find(function(x){return x.id===id;}); }

  function folgaDatas(f){
    if(f.tipo==="ferias") return [f.data, feriasFim(f)].filter(isoOk).sort();
    return (f.tipo==="troca" ? [f.dataFolga, f.dataTrabalho] : [f.data, f.dataFim||f.data]).filter(isoOk).sort();
  }
  var TIPO_ROTULO = {banco:"Banco de horas", troca:"Troca de folga", ferias:"Férias", treinamento:"Treinamento"};
  var TIPO_TAG = {banco:"tag-dark", troca:"tag-amber", ferias:"tag-ferias", treinamento:"tag-treino"};
  function folgaIni(f){ return folgaDatas(f)[0] || ""; }
  function folgaFim(f){ var d = folgaDatas(f); return d[d.length-1] || ""; }

  // Por que um dia não muda nada (ou "" se muda).
  function motivoSemEfeito(r, iso, base, nome){
    var n = nome || r.nome; // a lista de agendamentos passa o nome curto
    if(base==="folga") return n+" já está de folga em "+diaMes(iso)+" pela escala";
    if(base==="ferias") return n+" está de férias em "+diaMes(iso);
    if(base==="licenca") return n+" está de licença em "+diaMes(iso);
    if(base==="treinamento") return n+" está em treinamento em "+diaMes(iso);
    if(base==="afastado") return n+" está afastado(a) em "+diaMes(iso);
    return n+" já trabalha em "+diaMes(iso)+" pela escala";
  }

  // Lê o formulário.
  function folgaLerForm(){
    var g = function(id){ return document.getElementById(id).value; };
    var tipo = g("folgaTipo");
    var trei = tipo==="treinamento";
    return {tipo: (tipo==="troca" || tipo==="ferias" || trei) ? tipo : "banco", repId:g("folgaRep"), data:g(trei ? "folgaTreinoIni" : "folgaData"), dataFim:g(trei ? "folgaTreinoFim" : "folgaDataFim"),
            trabalha:g("folgaTrabalha"), folgaEm:g("folgaFolgaEm"), feriasIni:g("folgaFeriasIni"), feriasDias:g("folgaFeriasDias"), obs:g("folgaObs").trim()};
  }
  // Avalia o agendamento contra a escala de hoje (ignorando o que está sendo editado) e monta a prévia do impacto.
  function folgaAvaliar(d){
    var res = {ok:false, erro:"", incompleto:false, linhas:[], entry:null};
    var r = repPorId(d.repId);
    if(!r){ res.erro = "Escolha a pessoa."; res.incompleto = true; return res; }
    folgaIgnorar = editing.folga || "";
    try{
      var i, iso, base, antes;
      if(d.tipo==="banco"){
        if(!isoOk(d.data)){ res.erro = "Informe a data da folga."; res.incompleto = true; return res; }
        var fim = isoOk(d.dataFim) ? d.dataFim : d.data;
        if(fim < d.data){ res.erro = "A data final não pode ser antes da data inicial."; return res; }
        var n = diasEntre(d.data, fim);
        if(n>31){ res.erro = "O período pode ter no máximo 31 dias."; return res; }
        var ef = 0, motivos = [];
        for(i=0;i<n;i++){
          iso = Cal.addDays(d.data, i); base = baseStatus(r, iso);
          if(base==="ativo"){
            if(ajusteAplicado(r, iso, "ativo")){
              motivos.push(r.nome+" já tem agendamento em "+diaMes(iso));
              res.linhas.push({iso:iso, cls:"mute", txt:"já tem agendamento — sem efeito"});
            }else{
              ef++; antes = contagemDia(iso).total;
              res.linhas.push({iso:iso, cls:"ok", antes:antes, depois:antes-1, rot:"folga"});
            }
          }else{
            motivos.push(motivoSemEfeito(r, iso, base));
            res.linhas.push({iso:iso, cls:"mute", txt:(base==="folga" ? "já é folga pela escala" : STATUS_LABEL[base].toLowerCase())+" — sem efeito"});
          }
        }
        if(!ef){
          res.erro = n===1 ? "Sem efeito: "+motivos[0]+"." : "Nenhum dia do período muda a contagem: "+motivos.slice(0,2).join("; ")+(motivos.length>2?"…":"")+".";
          return res;
        }
        res.ok = true;
        res.entry = {tipo:"banco", repId:r.id, data:d.data, dataFim: fim!==d.data ? fim : "", obs:d.obs};
      }else if(d.tipo==="ferias"){
        if(!isoOk(d.feriasIni)){ res.erro = "Informe o início das férias."; res.incompleto = true; return res; }
        var nDias = Math.floor(Number(d.feriasDias));
        if(!(nDias>=1)){ res.erro = "Informe a duração das férias, em dias."; res.incompleto = true; return res; }
        if(nDias>90){ res.erro = "As férias podem ter no máximo 90 dias."; return res; }
        var fimF = Cal.addDays(d.feriasIni, nDias-1), trab = 0, folg = 0, aus = 0, perdem = 0, menor = null, sobrepoe = null;
        for(i=0;i<nDias;i++){
          iso = Cal.addDays(d.feriasIni, i);
          var outra = feriasDe(r, iso);
          if(outra && !sobrepoe) sobrepoe = outra;
          base = baseStatus(r, iso);
          if(base==="ativo") trab++; else if(base==="folga") folg++; else aus++;
          if(effStatus(r, iso)==="ativo"){
            perdem++;
            var tot = contagemDia(iso).total - 1;
            if(menor===null || tot<menor.v) menor = {iso:iso, v:tot};
          }
        }
        if(sobrepoe){ res.erro = r.nome+" já tem férias agendadas de "+fmtDate(sobrepoe.data)+" a "+fmtDate(feriasFim(sobrepoe))+"."; return res; }
        if(!trab && !folg){ res.erro = "Sem efeito: "+r.nome+" já está ausente (férias, licença ou afastamento) em todo o período."; return res; }
        res.linhas.push({cls:"ok", texto:"Férias de "+fmtDate(d.feriasIni)+" ("+diaSemana(d.feriasIni)+") a "+fmtDate(fimF)+" ("+diaSemana(fimF)+") · "+plural(nDias, "dia", "dias")+" · retorno em "+fmtDate(Cal.addDays(fimF, 1))});
        if(perdem) res.linhas.push({cls:"ok", texto:"Pessoas trabalhando cai 1 em "+plural(perdem, "dia", "dias")+" · menor dia: "+diaMes(menor.iso)+" com "+menor.v});
        if(folg) res.linhas.push({cls:"mute", texto:plural(folg, "dia", "dias")+" caem em folga pela escala (viram férias, sem mudar a presença)"});
        if(aus) res.linhas.push({cls:"mute", texto:plural(aus, "dia", "dias")+" já eram férias, licença ou afastamento pelo cadastro"});
        var dentro = (state.folgas||[]).filter(function(f){
          return f.repId===r.id && f.id!==editing.folga && (f.tipo==="banco" || f.tipo==="troca" || f.tipo==="treinamento") && folgaDatas(f).some(function(x){ return x>=d.feriasIni && x<=fimF; });
        }).length;
        if(dentro) res.linhas.push({cls:"warn", texto:plural(dentro, "agendamento", "agendamentos")+" de banco de horas, troca ou treinamento dentro do período deixa(m) de ter efeito (a pessoa já estará de férias)"});
        res.ok = true;
        res.entry = {tipo:"ferias", repId:r.id, data:d.feriasIni, dias:nDias, obs:d.obs};
      }else if(d.tipo==="treinamento"){
        if(!isoOk(d.data)){ res.erro = "Informe o início do treinamento."; res.incompleto = true; return res; }
        var fimT = isoOk(d.dataFim) ? d.dataFim : d.data;
        if(fimT < d.data){ res.erro = "A data final não pode ser antes da data inicial."; return res; }
        var nT = diasEntre(d.data, fimT);
        if(nT>31){ res.erro = "O treinamento pode ter no máximo 31 dias."; return res; }
        var efeitoT = 0, folgaT = 0;
        for(i=0;i<nT;i++){
          iso = Cal.addDays(d.data, i);
          var efT = effStatus(r, iso);
          if(efT==="ativo"){
            efeitoT++; antes = contagemDia(iso).total;
            res.linhas.push({iso:iso, cls:"ok", antes:antes, depois:antes-1, rot:"treinamento"});
          }else if(baseStatus(r, iso)==="folga"){
            folgaT++;
            res.linhas.push({iso:iso, cls:"mute", txt:"já é folga pela escala · vira treinamento, sem mudar a contagem"});
          }else{
            res.linhas.push({iso:iso, cls:"mute", txt:(efT==="folga" ? "já é folga" : STATUS_LABEL[efT].toLowerCase())+" — sem efeito"});
          }
        }
        if(!efeitoT && !folgaT){ res.erro = "Sem efeito: "+r.nome+" não trabalha em nenhum dia do período."; return res; }
        var dentroT = (state.folgas||[]).filter(function(f){
          return f.repId===r.id && f.id!==editing.folga && (f.tipo==="banco" || f.tipo==="troca") && folgaDatas(f).some(function(x){ return x>=d.data && x<=fimT; });
        }).length;
        if(dentroT) res.linhas.push({cls:"warn", texto:plural(dentroT, "agendamento", "agendamentos")+" de banco de horas/troca dentro do período deixa(m) de ter efeito (a pessoa já estará em treinamento)"});
        res.ok = true;
        res.entry = {tipo:"treinamento", repId:r.id, data:d.data, dataFim: fimT!==d.data ? fimT : "", obs:d.obs};
      }else{
        if(!isoOk(d.trabalha) || !isoOk(d.folgaEm)){ res.erro = "Informe os dois dias da troca."; res.incompleto = true; return res; }
        if(d.trabalha===d.folgaEm){ res.erro = "Os dois dias da troca precisam ser diferentes."; return res; }
        var bT = baseStatus(r, d.trabalha), bF = baseStatus(r, d.folgaEm), erros = [];
        if(bT!=="folga") erros.push(motivoSemEfeito(r, d.trabalha, bT)+(bT==="ativo" ? " — escolha um dia que seria folga" : ""));
        else if(ajusteAplicado(r, d.trabalha, "folga")) erros.push(r.nome+" já tem agendamento em "+diaMes(d.trabalha));
        if(bF!=="ativo") erros.push(motivoSemEfeito(r, d.folgaEm, bF)+(bF==="folga" ? " — escolha um dia que seria de trabalho" : ""));
        else if(ajusteAplicado(r, d.folgaEm, "ativo")) erros.push(r.nome+" já tem agendamento em "+diaMes(d.folgaEm));
        var okT = !(bT!=="folga" || ajusteAplicado(r, d.trabalha, "folga")), okF = !(bF!=="ativo" || ajusteAplicado(r, d.folgaEm, "ativo"));
        if(okT){ antes = contagemDia(d.trabalha).total; res.linhas.push({iso:d.trabalha, cls:"ok", antes:antes, depois:antes+1, rot:"trabalha"}); }
        if(okF){ antes = contagemDia(d.folgaEm).total; res.linhas.push({iso:d.folgaEm, cls:"ok", antes:antes, depois:antes-1, rot:"folga"}); }
        if(erros.length){ res.erro = erros.join(". ")+"."; return res; }
        res.ok = true;
        res.entry = {tipo:"troca", repId:r.id, dataTrabalho:d.trabalha, dataFolga:d.folgaEm, obs:d.obs};
      }
    }finally{
      folgaIgnorar = "";
    }
    return res;
  }

  function folgaPreview(){
    var box = document.getElementById("folgaPreview");
    var d = folgaLerForm(), av = folgaAvaliar(d), html = "";
    if(av.linhas.length){
      var max = 8, mostra = av.linhas.slice(0, max);
      html = mostra.map(function(l){
        if(l.texto!==undefined) return '<div class="fp-line '+l.cls+'">'+esc(l.texto)+'</div>';
        if(l.cls==="ok"){
          var rot = l.rot==="trabalha" ? "Trabalha" : l.rot==="treinamento" ? "Treinamento" : "Folga";
          return '<div class="fp-line ok"><b>'+fmtDate(l.iso)+'</b> <span>'+esc(diaSemana(l.iso))+'</span> · '+rot+' · pessoas trabalhando: '+l.antes+' → <b>'+l.depois+'</b></div>';
        }
        return '<div class="fp-line mute"><b>'+fmtDate(l.iso)+'</b> <span>'+esc(diaSemana(l.iso))+'</span> · '+esc(l.txt)+'</div>';
      }).join("");
      if(av.linhas.length>max) html += '<div class="fp-line mute">… e mais '+(av.linhas.length-max)+' dia(s)</div>';
    }else if(av.incompleto){
      html = '<div class="fp-line mute">'+(d.tipo==="banco" ? "Escolha a pessoa e a data para ver quantas pessoas trabalham no dia." : d.tipo==="treinamento" ? "Escolha a pessoa e o início do treinamento para ver quantas pessoas deixam de trabalhar." : d.tipo==="ferias" ? "Escolha a pessoa, o início e a duração para ver o impacto na contagem." : "Escolha a pessoa e os dois dias para ver o impacto na contagem.")+'</div>';
    }
    // antes de a pessoa mexer no formulário o aviso fica discreto (a data de hoje vem preenchida por padrão)
    if(av.erro && !av.incompleto) html += '<div class="fp-line '+(folgaTocado ? 'bad' : 'mute')+'">'+esc(av.erro)+'</div>';
    box.innerHTML = html;
  }
  function folgaFormMudou(){
    var tipo = document.getElementById("folgaTipo").value;
    if(tipo!=="troca" && tipo!=="ferias" && tipo!=="treinamento") tipo = "banco";
    document.querySelectorAll("[data-folga]").forEach(function(el){
      el.style.display = el.dataset.folga===tipo ? "" : "none";
    });
    document.querySelectorAll(".tipo-btn").forEach(function(b){
      var on = b.dataset.v===tipo;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    var iniF = document.getElementById("folgaFeriasIni").value, diasF = Math.floor(Number(document.getElementById("folgaFeriasDias").value)) || 0;
    var fimCalc = (isoOk(iniF) && diasF>=1 && diasF<=366) ? Cal.addDays(iniF, diasF-1) : "";
    document.getElementById("folgaFeriasFim").textContent = fimCalc ? fmtDate(fimCalc)+" · retorno em "+fmtDate(Cal.addDays(fimCalc, 1)) : "—";
    clearFormError("folgaFormError");
    folgaPreview();
  }
  function resetFolgaForm(){
    editing.folga = null;
    fecharAposEditar("folga");
    document.getElementById("folgaFormTitle").textContent = "Agendar";
    document.getElementById("folgaTipo").value = "banco";
    document.getElementById("folgaData").value = todayISO();
    document.getElementById("folgaDataFim").value = "";
    document.getElementById("folgaTreinoIni").value = todayISO();
    document.getElementById("folgaTreinoFim").value = "";
    document.getElementById("folgaTrabalha").value = "";
    document.getElementById("folgaFolgaEm").value = "";
    document.getElementById("folgaFeriasIni").value = "";
    document.getElementById("folgaFeriasDias").value = "30";
    document.getElementById("folgaObs").value = "";
    document.getElementById("folgaSaveBtn").textContent = "Agendar";
    document.getElementById("folgaCancelBtn").style.display = "none";
    folgaTocado = false;
    folgaFormMudou();
  }
  function startFolgaEdit(f){
    if(!f) return;
    var r = repPorId(f.repId);
    if(!r){ toast("Esse agendamento é de uma pessoa que não está mais cadastrada. Exclua-o.", "warn"); return; }
    abrirParaEditar("folga");
    editing.folga = f.id;
    document.getElementById("folgaFormTitle").textContent = "Editar agendamento";
    document.getElementById("folgaTipo").value = (f.tipo==="troca" || f.tipo==="ferias" || f.tipo==="treinamento") ? f.tipo : "banco";
    fillFolgaRepSelect();
    document.getElementById("folgaRep").value = f.repId;
    document.getElementById("folgaData").value = f.tipo==="ferias" ? "" : (f.data || "");
    document.getElementById("folgaDataFim").value = f.dataFim || "";
    document.getElementById("folgaTreinoIni").value = f.tipo==="treinamento" ? (f.data || "") : "";
    document.getElementById("folgaTreinoFim").value = f.tipo==="treinamento" ? (f.dataFim || "") : "";
    document.getElementById("folgaFeriasIni").value = f.tipo==="ferias" ? (f.data || "") : "";
    document.getElementById("folgaFeriasDias").value = f.tipo==="ferias" ? (f.dias || "") : "30";
    document.getElementById("folgaTrabalha").value = f.dataTrabalho || "";
    document.getElementById("folgaFolgaEm").value = f.dataFolga || "";
    document.getElementById("folgaObs").value = f.obs || "";
    document.getElementById("folgaSaveBtn").textContent = "Salvar";
    document.getElementById("folgaCancelBtn").style.display = "inline-block";
    folgaTocado = true;
    folgaFormMudou();
  }
  function saveFolga(){
    var av = folgaAvaliar(folgaLerForm());
    if(!av.ok){ showFormError("folgaFormError", av.erro || "Revise os dados."); return; }
    clearFormError("folgaFormError");
    var entry = av.entry, editou = !!editing.folga;
    gravarFolga(entry, editing.folga || "");
    folgasMes = folgaIni(entry).slice(0,7) || folgasMes; // mostra o mês do agendamento para ver o efeito
    resetFolgaForm();
    scheduleSave();
    renderAll();
    toast((editou ? "Agendamento atualizado: " : "Agendado: ")+(TIPO_ROTULO[entry.tipo]||"")+" · "+repName(entry.repId));
    destacar("cal:"+folgaIni(entry), false);
    destacar("dia:"+folgaIni(entry), false);
    destacar("folga:"+entry.id, editou);
  }
  function deleteFolga(id){
    var dono = timeDaFolga(id);
    if(dono) root.times[dono].folgas = root.times[dono].folgas.filter(function(f){return f.id!==id;});
    atualizarEstadoAtivo();
    if(editing.folga===id) resetFolgaForm();
    scheduleSave();
    renderAll();
    toast("Agendamento excluído");
  }

  function fillFolgaRepSelect(){
    var sel = document.getElementById("folgaRep"), atual = sel.value;
    var lista = sortReps(state.reps);
    if(!lista.length){ sel.innerHTML = '<option value="">Nenhum rep cadastrado</option>'; return; }
    sel.innerHTML = lista.map(function(r){
      var ps = repEhPS(r) ? ' · '+(areaEhPS(areaDe(r)) ? areaNome(areaDe(r)) : 'PS') : '';
      return '<option value="'+esc(r.id)+'">'+esc(r.nome)+(r.escala?' · Escala '+esc(r.escala):'')+esc(ps)+esc(sufixoTime(r))+'</option>';
    }).join("");
    if(atual && lista.some(function(r){return r.id===atual;})) sel.value = atual;
  }
  function fillFolgaFiltroRep(){
    var sel = document.getElementById("folgaFiltroRep");
    var lista = sortReps(state.reps);
    if(folgaFiltroRep && !lista.some(function(r){return r.id===folgaFiltroRep;})) folgaFiltroRep = "";
    sel.innerHTML = '<option value="">Todas as pessoas</option>' + lista.map(function(r){ return '<option value="'+esc(r.id)+'">'+esc(r.nome)+esc(sufixoTime(r))+'</option>'; }).join("");
    sel.value = folgaFiltroRep;
    renderFolgaPerChips();
  }
  var PER_OPC = [["mes","Mês exibido"],["futuras","De hoje em diante"],["todas","Todos"]];
  function renderFolgaPerChips(){
    document.getElementById("folgaPerChips").innerHTML = PER_OPC.map(function(p){
      var on = folgaFiltroPer===p[0];
      return '<button type="button" class="fchip'+(on?' on':'')+'" data-act="folga-per" data-v="'+p[0]+'" aria-pressed="'+(on?'true':'false')+'">'+p[1]+'</button>';
    }).join("");
  }

  // O que o agendamento está fazendo hoje na contagem (tags + detalhe).
  function folgaEfeito(f){
    var r = repPorId(f.repId), tags = [], det = [];
    if(!r) return {tags:[{cls:"tag-rust", txt:"pessoa removida"}], det:[]};
    if(f.tipo==="ferias"){
      var fimFe = feriasFim(f), nFe = Math.floor(Number(f.dias));
      if(!fimFe) return {tags:[{cls:"tag-rust", txt:"datas inválidas"}], det:[]};
      var tr = 0, fo = 0, au = 0, antigoIgn = folgaIgnorar;
      folgaIgnorar = f.id; // o que a pessoa seria sem estas férias
      try{
        for(var q=0;q<nFe && q<400;q++){
          var bq = baseStatus(r, Cal.addDays(f.data, q));
          if(bq==="ativo") tr++; else if(bq==="folga") fo++; else au++;
        }
      }finally{ folgaIgnorar = antigoIgn; }
      if(!tr && !fo) tags.push({cls:"tag-rust", txt:"sem efeito"});
      else tags.push({cls:"tag-ferias", txt: tr ? plural(tr, "dia de trabalho", "dias de trabalho")+" em férias" : "só dias de folga"});
      if(fo && tr) det.push("inclui "+plural(fo, "dia", "dias")+" de folga pela escala");
      if(au) det.push("já ausente (férias/licença/afastado) em "+plural(au, "dia", "dias"));
      return {tags:tags, det:det};
    }
    if(f.tipo==="treinamento"){
      var fimTr = f.dataFim || f.data, nTr = (isoOk(f.data) && isoOk(fimTr)) ? diasEntre(f.data, fimTr) : 0;
      if(!(nTr>0)) return {tags:[{cls:"tag-rust", txt:"datas inválidas"}], det:[]};
      var efTr = 0, jaTr = 0, ausTr = 0, antigoIgnTr = folgaIgnorar;
      folgaIgnorar = f.id; // o que a pessoa seria sem este treinamento
      try{
        for(var kTr=0;kTr<nTr && kTr<400;kTr++){
          var eTr = effStatus(r, Cal.addDays(f.data, kTr));
          if(eTr==="ativo") efTr++; else if(eTr==="folga") jaTr++; else ausTr++;
        }
      }finally{ folgaIgnorar = antigoIgnTr; }
      if(efTr===nTr) tags.push({cls:"tag-treino", txt:"−1 em "+(nTr===1 ? "1 dia" : nTr+" dias")});
      else if(efTr===0) tags.push({cls:"tag-rust", txt:"sem efeito"});
      else tags.push({cls:"tag-treino", txt:"−1 em "+efTr+" de "+nTr+" dias"});
      if(jaTr) det.push("já é folga em "+plural(jaTr, "dia", "dias"));
      if(ausTr) det.push("já ausente (férias, licença, afastado ou treinamento) em "+plural(ausTr, "dia", "dias"));
      return {tags:tags, det:det};
    }
    if(f.tipo==="troca"){
      if(!isoOk(f.dataTrabalho) || !isoOk(f.dataFolga)) return {tags:[{cls:"tag-rust", txt:"datas inválidas"}], det:[]};
      var bT = baseStatus(r, f.dataTrabalho), bF = baseStatus(r, f.dataFolga);
      var aT = bT==="folga" ? ajusteAplicado(r, f.dataTrabalho, "folga") : null, aF = bF==="ativo" ? ajusteAplicado(r, f.dataFolga, "ativo") : null;
      var okT = !!aT && aT.f===f, okF = !!aF && aF.f===f;
      tags.push({cls: okT?"tag-green":"tag-rust", txt: okT ? "+1 trabalha em "+diaMes(f.dataTrabalho) : "trabalha: sem efeito"});
      tags.push({cls: okF?"tag-green":"tag-rust", txt: okF ? "−1 folga em "+diaMes(f.dataFolga) : "folga: sem efeito"});
      if(!okT) det.push(aT ? "dia de trabalho já coberto por outro agendamento" : motivoSemEfeito(r, f.dataTrabalho, bT, nomeCurto(r.nome)));
      if(!okF) det.push(aF ? "folga já coberta por outro agendamento" : motivoSemEfeito(r, f.dataFolga, bF, nomeCurto(r.nome)));
      return {tags:tags, det:det};
    }
    var d0 = f.data, fimOk = !f.dataFim || isoOk(f.dataFim), n = (isoOk(d0) && fimOk) ? diasEntre(d0, f.dataFim||d0) : 0, ef = 0, ja = 0, aus = 0, cob = 0;
    if(!(n>0)) return {tags:[{cls:"tag-rust", txt:"datas inválidas"}], det:[]};
    for(var i=0;i<n && i<400;i++){
      var iso = Cal.addDays(d0, i), base = baseStatus(r, iso);
      if(base==="ativo"){ var aj = ajusteAplicado(r, iso, "ativo"); if(aj && aj.f===f) ef++; else cob++; }
      else if(base==="folga") ja++; else aus++;
    }
    if(ef===n && n>0) tags.push({cls:"tag-green", txt:"−1 em "+(n===1 ? "1 dia" : n+" dias")});
    else if(ef===0) tags.push({cls:"tag-rust", txt:"sem efeito"});
    else tags.push({cls:"tag-amber", txt:"−1 em "+ef+" de "+n+" dias"});
    if(ja) det.push("já é folga pela escala em "+plural(ja, "dia", "dias"));
    if(aus) det.push("ausente (férias/licença/afastado) em "+plural(aus, "dia", "dias"));
    if(cob) det.push("já agendado em outro registro em "+plural(cob, "dia", "dias"));
    return {tags:tags, det:det};
  }
  function folgaDatasTexto(f){
    if(f.tipo==="ferias"){
      var fimT = feriasFim(f);
      return (isoOk(f.data) && fimT) ? '<b>'+diaMes(f.data)+'</b> a <b>'+fmtDate(fimT)+'</b> · '+plural(Math.floor(Number(f.dias)), "dia", "dias") : "—";
    }
    if(f.tipo==="troca") return 'Trabalha <b>'+(isoOk(f.dataTrabalho)?diaMes(f.dataTrabalho):"—")+'</b> → Folga <b>'+(isoOk(f.dataFolga)?diaMes(f.dataFolga):"—")+'</b>';
    if(!isoOk(f.data)) return "—";
    if(isoOk(f.dataFim) && f.dataFim!==f.data) return '<b>'+diaMes(f.data)+'</b> a <b>'+fmtDate(f.dataFim)+'</b> · '+diasEntre(f.data, f.dataFim)+' dias';
    return '<b>'+fmtDate(f.data)+'</b> · '+esc(diaSemana(f.data));
  }

  function nomesLista(l){ return l.map(function(x){ return x.r.nome; }).join(", "); }

  // Um bloco por área: quantas pessoas trabalham no dia em foco (número exato), menor/maior dia do mês e uma barra por dia (clicável).
  function blocosAreaHTML(dias, sel, hoje){
    var ym = dias[0].iso.slice(0,7);
    var ref = sel || (hoje.slice(0,7)===ym ? hoje : dias[0].iso); // dia em foco: o escolhido; senão hoje (se for deste mês); senão o dia 1
    return areasDoDia(dias[0]).map(function(a0){
      var k = a0.key, cad = a0.cad, min = Infinity, max = -1, diaMin = dias[0].iso, diaMax = dias[0].iso, alterados = 0;
      var h = function(n){ return (cad ? n/cad*100 : 0).toFixed(1)+"%"; };
      var barras = dias.map(function(cd){
        var a = cd.areas[k], ok = Math.min(a.total, a.base), perdeu = Math.max(0, a.base-a.total), ganhou = Math.max(0, a.total-a.base);
        if(a.total<min){ min = a.total; diaMin = cd.iso; } if(a.total>max){ max = a.total; diaMax = cd.iso; } if(a.total!==a.base) alterados++;
        var dica = diaSemana(cd.iso)+" "+diaMes(cd.iso)+": "+a.total+" de "+cad+(a.total!==a.base ? " (pela escala "+a.base+")" : "");
        return '<button type="button" class="ab-bar'+(ehFimDeSemana(cd.iso)?' fds':'')+(cd.iso===hoje?' hoje':'')+(cd.iso===sel?' sel':'')+'" data-act="dim-dia" data-iso="'+cd.iso+'" data-total="'+a.total+'" title="'+esc(dica)+'" aria-label="'+esc(areaNome(k)+", "+dica)+'">' +
          '<span class="bs"><i class="b-ok" style="height:'+h(ok)+'"></i>'+(perdeu ? '<i class="b-lost" style="height:'+h(perdeu)+'"></i>' : '')+(ganhou ? '<i class="b-gain" style="height:'+h(ganhou)+'"></i>' : '')+'</span></button>';
      }).join("");
      var aRef = dias[Number(ref.slice(8))-1].areas[k], dlRef = aRef.total - aRef.base, subs = [];
      if(aRef.ps && !areaEhPS(k)) subs.push(aRef.ps+" PS");
      if(dlRef) subs.push('<span class="dn">'+(dlRef<0 ? "−" : "+")+Math.abs(dlRef)+" por folga extra/troca</span>");
      return '<div class="area-block '+areaCls(k)+(areaAberta===k ? ' aberta' : '')+'" data-area="'+k+'">' +
        '<div class="ab-head"><span class="ab-dot"></span>'+esc(areaNome(k))+'<span class="ab-cad">'+plural(cad, "cadastrado", "cadastrados")+'</span></div>' +
        '<div class="ab-main"><b>'+aRef.total+'</b><span>de '+cad+' trabalhando em '+esc(diaSemana(ref)+" "+diaMes(ref))+'</span></div>' +
        (subs.length ? '<div class="ab-sub">'+subs.join(" · ")+'</div>' : '') +
        '<div class="ab-bars">'+barras+'</div>' +
        '<div class="ab-foot"><span>Menor: <b>'+min+'</b> · '+esc(diaSemana(diaMin)+" "+diaMes(diaMin))+'</span><span>Maior: <b>'+max+'</b> · '+esc(diaSemana(diaMax)+" "+diaMes(diaMax))+'</span></div>' +
        (alterados ? '<div class="ab-foot"><span class="dn">'+plural(alterados, "dia", "dias")+' com folga extra ou troca na área</span></div>' : '') +
      '</div>';
    }).join("");
  }

  function renderMes(){
    if(!calAtiva()){ calSujo = true; return; } // ao abrir a aba, showView desenha
    var hoje = todayISO();
    if(!/^\d{4}-\d{2}$/.test(folgasMes)) folgasMes = hoje.slice(0,7);
    var ym = folgasMes, nd = diasDoMes(ym);
    document.getElementById("mesSub").innerHTML = 'Mês · '+esc(mesLabel(ym))+' <small>folgas extras, trocas e férias já descontadas</small>';
    var inpMes = document.getElementById("folgasMesInput");
    if(inpMes.value!==ym) inpMes.value = ym;

    var equipe = state.reps.length;
    var strip = document.getElementById("folgasStrip");
    var areasBox = document.getElementById("mesAreasBox");
    if(!equipe){
      areasBox.style.display = "";
      strip.innerHTML = ""; document.getElementById("mesAreas").innerHTML = '<div class="hint" style="padding:10px 2px;">Cadastre reps na aba Equipe para ver quantas pessoas trabalham em cada dia.</div>';
    }else{
      areasBox.style.display = "";
      var dias = [], nBanco = 0, nTF = 0, nTT = 0, menor = null, maior = null, feriasPessoas = {}, feriasPD = 0;
      for(var d=1; d<=nd; d++){
        var iso = ym+"-"+String(d).padStart(2,"0"), cd = contagemDia(iso);
        dias.push(cd);
        nBanco += cd.banco.length; nTF += cd.trocaFolga.length; nTT += cd.trocaTrab.length;
        cd.ausentes.forEach(function(x){ if(x.tipo==="ferias"){ feriasPessoas[x.r.id] = true; feriasPD++; } });
        if(menor===null || cd.total<menor.total) menor = cd;
        if(maior===null || cd.total>maior.total) maior = cd;
      }
      strip.innerHTML =
        stripCell("Equipe", equipe, "", "teal", areasDoDia(dias[0]).map(function(ar){ return '<span class="kp '+areaCls(ar.key)+'"><i></i>'+AREA_CURTA[ar.key]+" "+ar.cad+'</span>'; }).join(" · ")) +
        stripCell("Folgas extras", nBanco+nTF, nBanco+nTF ? "rust" : "", "rust", "banco "+nBanco+" · troca "+nTF+" (pessoa-dias)") +
        stripCell("Trabalham em troca", nTT, nTT ? "green" : "", "green", "dias de trabalho extra") +
        stripCell("Em férias", Object.keys(feriasPessoas).length, Object.keys(feriasPessoas).length ? "ferias" : "", "ferias", "pessoas no mês · "+feriasPD+" pessoa-dias") +
        stripCell("Menor dia", menor.total, "amber", "amber", diaSemana(menor.iso)+" "+diaMes(menor.iso)) +
        stripCell("Maior dia", maior.total, "teal", "teal", diaSemana(maior.iso)+" "+diaMes(maior.iso));

      // ----- blocos por área e tabela dia a dia -----
      var sel = (dimDate && dimDate.slice(0,7)===ym) ? dimDate : "";
      document.getElementById("mesAreas").innerHTML = blocosAreaHTML(dias, sel, hoje);
    }
    renderAreaDetalhe();
    var hint = document.getElementById("folgasHint");
    if(Cal.foraDosCalendarios(ym+"-01") || Cal.foraDosCalendarios(ym+"-"+String(nd).padStart(2,"0"))){
      hint.textContent = "Mês fora dos calendários enviados (set–dez/2026): a escala é projetada pelo ciclo de 52 semanas deduzido deles.";
      hint.style.display = "block";
    }else{
      hint.style.display = "none";
    }
  }

  // Quadros da lista de agendamentos: um por tipo, nesta ordem. Registro sem tipo conhecido cai em banco de horas.
  var AGENDA_TIPOS = ["banco","troca","ferias","treinamento"];
  var AGENDA_DICA = {banco:"folga num dia de trabalho", troca:"trabalha numa folga, folga num dia de trabalho", ferias:"sai da contagem pelo período", treinamento:"não conta como trabalhando no período"};
  var AGENDA_VAZIO = {banco:"Nenhum banco de horas neste filtro.", troca:"Nenhuma troca de folga neste filtro.", ferias:"Nenhuma férias neste filtro.", treinamento:"Nenhum treinamento neste filtro."};
  function tipoDoAgendamento(f){ return f && TIPO_ROTULO[f.tipo] ? f.tipo : "banco"; }
  // Nome e primeiro sobrenome para os quadros: "Ana Beatriz Pereira de Oliveira" vira "Ana Pereira".
  // Partículas (de, da, e...) não contam. Com duas ou três partes, a segunda é o sobrenome; com mais,
  // o primeiro sobrenome é o penúltimo nome, porque os sobrenomes costumam ser os dois últimos.
  var PARTICULAS_NOME = {de:1, da:1, do:1, das:1, dos:1, e:1};
  function nomeCurto(nome){
    var partes = String(nome||"").trim().split(/\s+/).filter(function(p){ return p && !PARTICULAS_NOME[p.toLowerCase()]; });
    if(partes.length<2) return partes.join(" ");
    return partes[0]+" "+partes[Math.max(1, partes.length-2)];
  }
  function agendaQuadroHTML(tipo, lista, linha, vazio){
    var corpo = lista.length ? lista.map(function(f){ return linha(f); }).join("") : '<tr><td colspan="5"><span class="hint">'+esc(vazio || AGENDA_VAZIO[tipo])+'</span></td></tr>';
    return '<section class="agenda-quadro" data-tipo="'+tipo+'">' +
      '<header class="agenda-quadro-head"><span class="tag '+TIPO_TAG[tipo]+'">'+esc(TIPO_ROTULO[tipo])+'</span><b class="num">'+lista.length+'</b><span class="hint">'+esc(AGENDA_DICA[tipo])+'</span></header>' +
      '<table><thead><tr><th>Pessoa</th><th>Datas</th><th>Efeito na contagem</th><th>Observação</th><th></th></tr></thead><tbody>'+corpo+'</tbody></table>' +
    '</section>';
  }
  // Banco de horas em blocos por dia: cada dia do período vira um bloco com quem folga nele.
  // Com "Datas passadas" oculto, os dias já passados saem dos blocos.
  function agendaQuadroBancoHTML(lista, vazio, hoje){
    var dias = {}, efeito = {};
    lista.forEach(function(f){
      var ds = folgaDatas(f);
      if(!ds.length) return;
      efeito[f.id] = folgaEfeito(f).tags;
      var n = Math.min(31, diasEntre(ds[0], ds[ds.length-1]));
      for(var i = 0; i < n; i++){
        var iso = Cal.addDays(ds[0], i);
        if(folgaOcultaPassados && iso < hoje) continue;
        (dias[iso] = dias[iso] || []).push(f);
      }
    });
    var isos = Object.keys(dias).sort();
    var corpo = isos.length ? '<div class="banco-dias">' + isos.map(function(iso){
      var itens = dias[iso].slice().sort(function(a, b){ return repName(a.repId).localeCompare(repName(b.repId), "pt-BR"); });
      return '<div class="banco-dia' + (iso === hoje ? ' hoje' : '') + (iso < hoje ? ' fd-passado' : '') + '">' +
        '<div class="banco-dia-head"><b>' + esc(diaSemana(iso)) + ' ' + esc(diaMes(iso)) + '</b><span>' + plural(itens.length, "pessoa", "pessoas") + '</span></div>' +
        itens.map(function(f){
          var r = repPorId(f.repId);
          var nome = r ? r.nome + (modoUnificado ? " · " + timeDef(timeDoRep(r.id)).nome : "") : "";
          // o efeito na contagem aparece só no primeiro dia do pedido, para não repetir
          var tags = iso === folgaIni(f) ? efeito[f.id].map(function(t){ return '<span class="tag ' + t.cls + '">' + esc(t.txt) + '</span>'; }).join(" ") : "";
          return '<div class="banco-pessoa" data-key="folga:' + esc(f.id) + '">' +
            '<span class="agenda-pessoa" title="' + esc(nome) + '">' + esc(r ? nomeCurto(r.nome) : "(rep removido)") + '</span>' +
            (f.obs ? '<span class="banco-obs">' + esc(f.obs) + '</span>' : '') +
            (tags ? '<span class="banco-efeito">' + tags + '</span>' : '') +
            '<span class="banco-acoes"><button class="btn-ghost" data-act="edit-folga" data-id="' + esc(f.id) + '">Editar</button><button class="btn-ghost" data-act="del-folga" data-id="' + esc(f.id) + '">Excluir</button></span>' +
          '</div>';
        }).join("") + '</div>';
      }).join("") + '</div>' : '<div class="hint agenda-vazio">' + esc(vazio) + '</div>';
    return '<section class="agenda-quadro" data-tipo="banco">' +
      '<header class="agenda-quadro-head"><span class="tag ' + TIPO_TAG.banco + '">' + esc(TIPO_ROTULO.banco) + '</span><b class="num">' + lista.length + '</b><span class="hint">' + esc(AGENDA_DICA.banco) + '</span></header>' +
      corpo + '</section>';
  }
  function renderFolgas(){
    var hoje = todayISO();
    if(!/^\d{4}-\d{2}$/.test(folgasMes)) folgasMes = hoje.slice(0,7);
    var ym = folgasMes;
    document.getElementById("calIdxN").textContent = (state.folgas||[]).length || "";
    document.getElementById("folgasMeta").textContent = (state.folgas||[]).length + " agendamento(s)";
    fillFolgaRepSelect();
    fillFolgaFiltroRep();
    renderMes();

    // ----- lista de agendamentos -----
    var todos = (state.folgas||[]).filter(function(f){
      if(folgaFiltroRep && f.repId!==folgaFiltroRep) return false;
      var ds = folgaDatas(f);
      if(!ds.length) return folgaFiltroPer==="todas";
      if(folgaFiltroPer==="mes") return f.tipo==="troca" ? ds.some(function(x){return x.slice(0,7)===ym;}) : (ds[0].slice(0,7)<=ym && ds[ds.length-1].slice(0,7)>=ym);
      if(folgaFiltroPer==="futuras") return ds[ds.length-1]>=hoje;
      return true;
    }).sort(function(a,b){ return folgaIni(a).localeCompare(folgaIni(b)) || repName(a.repId).localeCompare(repName(b.repId), "pt-BR"); });
    // ----- agendamentos em quadros, um por tipo (o mesmo filtro de pessoa e período vale para todos) -----
    var linha = function(f){
      try{
        var r = repPorId(f.repId), ef = folgaEfeito(f), passado = folgaFim(f) && folgaFim(f)<hoje;
        var nome = r ? '<span class="agenda-pessoa" title="'+esc(r.nome+(modoUnificado ? " · "+timeDef(timeDoRep(r.id)).nome : ""))+'">'+esc(nomeCurto(r.nome))+'</span>' : '<span class="hint">(rep removido)</span>';
        return '<tr class="'+(passado?'fd-passado':'')+'" data-key="folga:'+esc(f.id)+'">' +
          '<td>'+nome+'</td>' +
          '<td class="num">'+folgaDatasTexto(f)+'</td>' +
          '<td>'+ef.tags.map(function(t){return '<span class="tag '+t.cls+'">'+esc(t.txt)+'</span>';}).join(" ")+(ef.det.length?'<div class="hint">'+esc(ef.det.join(" · "))+'</div>':'')+'</td>' +
          '<td>'+esc(f.obs||"")+'</td>' +
          '<td class="row-actions">' +
            '<button class="btn-ghost" data-act="edit-folga" data-id="'+esc(f.id)+'">Editar</button>' +
            '<button class="btn-ghost" data-act="del-folga" data-id="'+esc(f.id)+'">Excluir</button>' +
          '</td>' +
        '</tr>';
       }catch(e){
        // um registro com dados estranhos não pode apagar a lista inteira
        return '<tr><td colspan="4"><span class="hint">Registro com dados inválidos.</span></td><td class="row-actions"><button class="btn-ghost" data-act="del-folga" data-id="'+esc(f && f.id)+'">Excluir</button></td></tr>';
       }
    };
    // Banco de horas e datas passadas: os botões mostram ou escondem cada um, e o texto diz a ação.
    var passou = function(f){ try{ var fim = folgaFim(f); return !!fim && fim<hoje; }catch(e){ return false; } };
    var doTipo = function(tipo){ return todos.filter(function(f){ return tipoDoAgendamento(f)===tipo; }); };
    var chipsOcultar = [["banco", folgaOcultaBanco ? "Mostrar banco de horas" : "Ocultar banco de horas", doTipo("banco").length], ["passados", folgaOcultaPassados ? "Mostrar datas passadas" : "Ocultar datas passadas", todos.filter(passou).length]];
    document.getElementById("folgaOcultaChips").innerHTML = chipsOcultar.map(function(c){
      return '<button type="button" class="fchip" data-act="folga-oculta" data-v="'+c[0]+'">'+c[1]+' <b>'+c[2]+'</b></button>';
    }).join("");
    document.getElementById("folgasLista").innerHTML = AGENDA_TIPOS.filter(function(tipo){ return !(tipo==="banco" && folgaOcultaBanco); }).map(function(tipo){
      var lista = doTipo(tipo), mostrar = folgaOcultaPassados ? lista.filter(function(f){ return !passou(f); }) : lista;
      var vazio = !mostrar.length && folgaOcultaPassados && lista.some(function(f){ return passou(f); }) ? "Só há datas passadas neste filtro. Use “Datas passadas” para ver." : AGENDA_VAZIO[tipo];
      return tipo==="banco" ? agendaQuadroBancoHTML(mostrar, vazio, hoje) : agendaQuadroHTML(tipo, mostrar, linha, vazio);
    }).join("");
    folgaPreview();
  }

  // ----- Pedidos (respostas do forms) aguardando aprovação, separados por time -----
  // Cada pedido fica em root.times[time].solicitacoes: {id, nome, repId, tipo, data, dataFim, dataFolga, dataTrabalho, dias, obs, status, recebidoEm, folgaId, avisado}.
  // status: "pendente" | "aprovada" | "recusada". Aprovado e ainda não avisado vira lembrete para avisar a pessoa.
  var pedidoErro = {}, pedidoEscolha = {}, pedidosHTMLAnterior = "";
  function pedidosDoTime(key){ var t = root.times[key]; return t && Array.isArray(t.solicitacoes) ? t.solicitacoes : []; }
  function pedidoDe(key, id){ return pedidosDoTime(key).filter(function(p){ return p.id===id; })[0] || null; }
  function repDoTime(key, repId){ var t = root.times[key]; return ((t && t.reps) || []).filter(function(r){ return r.id===repId; })[0] || null; }
  // Pessoa do pedido pelo nome digitado no forms: só vale quando bate com um único rep do time.
  function repDoNomePedido(key, nome){
    var alvo = normNome(nome), achados = ((root.times[key] && root.times[key].reps) || []).filter(function(r){ return normNome(r.nome)===alvo; });
    return achados.length===1 ? achados[0].id : "";
  }
  function contarPedidos(){
    var c = {pendentes:0, avisar:0};
    TIMES.forEach(function(t){
      pedidosDoTime(t.key).forEach(function(p){
        if(p.status==="pendente") c.pendentes++;
        else if(p.status==="aprovada" && !p.avisado) c.avisar++;
      });
    });
    return c;
  }
  function pedidoDatasHTML(p){
    return folgaDatasTexto({tipo:p.tipo, data:p.data, dataFim:p.dataFim, dataFolga:p.dataFolga, dataTrabalho:p.dataTrabalho, dias:p.dias});
  }
  function pedidoPendenteHTML(key, p){
    var reps = ((root.times[key] && root.times[key].reps) || []).slice().sort(function(a,b){ return a.nome.localeCompare(b.nome, "pt-BR"); });
    var atual = pedidoEscolha[p.id] || p.repId || repDoNomePedido(key, p.nome);
    var opcoes = '<option value="">Escolha a pessoa</option>' + reps.map(function(r){
      return '<option value="'+esc(r.id)+'"'+(r.id===atual ? ' selected' : '')+'>'+esc(r.nome)+(r.escala ? ' · Escala '+esc(r.escala) : '')+'</option>';
    }).join("");
    return '<div class="pedido" data-pedido="'+esc(p.id)+'">' +
      '<div class="pedido-quem"><b>'+esc(p.nome||"(sem nome)")+'</b><span class="tag '+(TIPO_TAG[p.tipo]||"tag-teal")+'">'+esc(TIPO_ROTULO[p.tipo]||p.tipo)+'</span></div>' +
      '<div class="pedido-datas">'+pedidoDatasHTML(p)+'</div>' +
      (p.obs ? '<div class="hint">'+esc(p.obs)+'</div>' : '') +
      (p.saldo || p.escala || p.lider ? '<div class="hint">Saldo de horas: '+esc(p.saldo||"—")+' · Escala: '+esc(p.escala||"—")+' · Líder: '+esc(p.lider||"—")+'</div>' : '') +
      '<div class="pedido-acoes"><select data-pedido-rep="'+esc(p.id)+'" aria-label="Pessoa do pedido">'+opcoes+'</select>' +
        '<button type="button" class="btn btn-primary" data-act="pedido-aprovar" data-time="'+esc(key)+'" data-id="'+esc(p.id)+'">Aprovar e agendar</button>' +
        '<button type="button" class="btn-ghost" data-act="pedido-recusar" data-time="'+esc(key)+'" data-id="'+esc(p.id)+'">Recusar</button></div>' +
      (pedidoErro[p.id] ? '<div class="pedido-erro">'+esc(pedidoErro[p.id])+'</div>' : '') +
    '</div>';
  }
  function pedidoAvisoHTML(key, p){
    var r = repDoTime(key, p.repId);
    return '<div class="pedido aviso" data-pedido="'+esc(p.id)+'">' +
      '<div class="pedido-quem">Avisar <b>'+esc(r ? r.nome : p.nome)+'</b> que o pedido de '+esc((TIPO_ROTULO[p.tipo]||"folga").toLowerCase())+' foi aprovado e agendado</div>' +
      '<div class="pedido-datas">'+pedidoDatasHTML(p)+'</div>' +
      '<div class="pedido-acoes"><button type="button" class="btn btn-primary" data-act="pedido-avisado" data-time="'+esc(key)+'" data-id="'+esc(p.id)+'">Já avisei</button></div>' +
    '</div>';
  }
  // Carimbo da resposta ("07/11/2026 12:58:12", dia/mês/ano) vira aaaa-mm-dd hh:mm:ss, para ordenar por data e não por texto.
  function chaveRecebido(s){
    var m = String(s || "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if(!m) return String(s || "");
    return m[3] + "-" + String(m[2]).padStart(2, "0") + "-" + String(m[1]).padStart(2, "0") + " " +
      String(m[4] || 0).padStart(2, "0") + ":" + String(m[5] || 0).padStart(2, "0") + ":" + String(m[6] || 0).padStart(2, "0");
  }
  function pedidosGrupoHTML(key, itens, linha, vazio){
    var ordem = itens.slice().sort(function(a,b){ return chaveRecebido(a.recebidoEm).localeCompare(chaveRecebido(b.recebidoEm)); });
    return '<div class="pedido-time" data-time="'+esc(key)+'">' +
      '<header class="pedido-time-head"><b>'+esc(timeDef(key).nome)+'</b><span class="num">'+ordem.length+'</span></header>' +
      (ordem.length ? ordem.map(function(p){ return linha(key, p); }).join("") : '<div class="hint pedido-vazio">'+esc(vazio)+'</div>') +
    '</div>';
  }
  function renderPedidos(){
    var htmlPend = "", htmlAvisar = "";
    TIMES.forEach(function(t){
      var lista = pedidosDoTime(t.key);
      htmlPend += pedidosGrupoHTML(t.key, lista.filter(function(p){ return p.status==="pendente"; }), pedidoPendenteHTML, "Nenhum pedido aguardando aprovação.");
      htmlAvisar += pedidosGrupoHTML(t.key, lista.filter(function(p){ return p.status==="aprovada" && !p.avisado; }), pedidoAvisoHTML, "Ninguém para avisar.");
    });
    // só reescreve as listas quando algo mudou, para não perder a pessoa escolhida numa linha
    var assinatura = htmlPend + "\u0001" + htmlAvisar;
    if(assinatura!==pedidosHTMLAnterior){
      pedidosHTMLAnterior = assinatura;
      document.getElementById("pedidosPend").innerHTML = htmlPend;
      document.getElementById("pedidosAvisos").innerHTML = htmlAvisar;
    }
    var c = contarPedidos();
    document.getElementById("pedidosPendN").textContent = c.pendentes ? c.pendentes+" aguardando" : "";
    document.getElementById("pedidosAvisoN").textContent = c.avisar ? c.avisar+" para avisar" : "";
    document.getElementById("calIdxPedidos").textContent = (c.pendentes+c.avisar) || "";
  }
  // Aprova: valida com a escala do time do pedido e, se der certo, agenda direto no calendário.
  function aprovarPedido(key, id){
    var p = pedidoDe(key, id);
    if(!p || p.status!=="pendente") return;
    var sel = document.querySelector('[data-pedido-rep="'+id+'"]'), r = repDoTime(key, sel ? sel.value : "");
    if(!r){ pedidoErro[id] = "Escolha uma pessoa deste time."; renderAll(); return; }
    var d = {tipo:p.tipo, repId:r.id, data:p.data||"", dataFim:p.dataFim||"", trabalha:p.dataTrabalho||"", folgaEm:p.dataFolga||"", feriasIni:p.data||"", feriasDias:p.dias||"", obs:p.obs||""};
    var antigo = editing.folga, av;
    editing.folga = null; // aprovar outro pedido não deve ignorar o agendamento que está aberto no formulário
    try{ av = comTime(key, function(){ return folgaAvaliar(d); }); }finally{ editing.folga = antigo; }
    if(!av.ok){ pedidoErro[id] = av.erro || "Este pedido não pode ser agendado."; renderAll(); return; }
    delete pedidoErro[id];
    gravarFolga(av.entry, "");
    p.status = "aprovada"; p.repId = r.id; p.folgaId = av.entry.id; p.decididoEm = todayISO(); p.avisado = false;
    folgasMes = folgaIni(av.entry).slice(0,7) || folgasMes; // mostra no calendário o mês do agendamento
    scheduleSave();
    renderAll();
    toast("Agendado: "+(TIPO_ROTULO[p.tipo]||"")+" · "+r.nome+". Avise a pessoa.");
  }
  function recusarPedido(key, id){
    var p = pedidoDe(key, id);
    if(!p || p.status!=="pendente") return;
    p.status = "recusada"; p.decididoEm = todayISO(); delete pedidoErro[id];
    scheduleSave();
    renderAll();
    toast("Pedido recusado");
  }
  function marcarAvisado(key, id){
    var p = pedidoDe(key, id);
    if(!p || p.status!=="aprovada") return;
    p.avisado = true; p.avisadoEm = todayISO();
    scheduleSave();
    renderAll();
    toast("Pessoa avisada");
  }
  // Áreas disponíveis por classificação, independentemente do time.
  function sincronizarAreasRep(){
    updateSkillsVisibility();
  }

  // ----- Respostas do forms, lidas sozinhas da planilha pelo Grid -----
  // Cada resposta vira um pedido pendente. A coluna de cada campo sai do nome do cabeçalho.
  // Sem coluna de time, o time sai do nome (só vale quando bate com um único rep) ou do nome do time no líder.
  var formsLendo = false, formsDiagnostico = {}, formsFila = [];
  // Ordem = ordem na tela. Formulário de banco de horas: Nome, Data, Saldo de horas, Escala e Líder.
  var FORMS_CAMPOS = [
    {k:"carimbo", rotulo:"Carimbo (data e hora da resposta)", pistas:["carimbo", "timestamp", "data/hora", "data e hora"]},
    {k:"nome", rotulo:"Nome", pistas:["nome", "colaborador", "pessoa", "ldap", "rep"]},
    {k:"data", rotulo:"Data", pistas:["inicio", "inicial", "data"]},
    {k:"saldo", rotulo:"Saldo de horas", pistas:["saldo"]},
    {k:"escala", rotulo:"Escala", pistas:["escala"]},
    {k:"lider", rotulo:"Líder", pistas:["lider", "gestor", "chefe"]},
    {k:"time", rotulo:"Time", pistas:["time", "equipe"]},
    {k:"tipo", rotulo:"Tipo do pedido (sem coluna: banco de horas)", pistas:["tipo", "solicit"]},
    {k:"dataFolga", rotulo:"Dia de folga (troca)", pistas:["folga"]},
    {k:"dataTrabalho", rotulo:"Dia de trabalho (troca)", pistas:["trabalh"]},
    {k:"dataFim", rotulo:"Data final", pistas:["final", "fim", "ate"]},
    {k:"dias", rotulo:"Dias (férias)", pistas:["dias", "quantidade"]},
    {k:"obs", rotulo:"Observação", pistas:["observ", "coment"]}
  ];
  function dataValida(y, mo, d){
    var t = new Date(Date.UTC(y, mo-1, d));
    return t.getUTCFullYear()===y && t.getUTCMonth()===mo-1 && t.getUTCDate()===d ? y+"-"+String(mo).padStart(2,"0")+"-"+String(d).padStart(2,"0") : "";
  }
  // Data do forms: 2026-11-09, 09/11/2026 (dia/mês, como no Brasil) ou 11/25/2026 (mês/dia, quando o segundo número passa de 12).
  function dataDoForms(txt){
    var s = String(txt || "").trim(), m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    // número de 5 dígitos é data como serial da planilha (dias desde 30/12/1899), quando o Grid devolve valores sem formatação
    if(/^\d{5}$/.test(s)){ var dia = new Date((+s - 25569) * 86400000); return dataValida(dia.getUTCFullYear(), dia.getUTCMonth()+1, dia.getUTCDate()); }
    if(m) return dataValida(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})/);
    if(!m) return "";
    var a = +m[1], b = +m[2], y = +m[3] < 100 ? +m[3] + 2000 : +m[3];
    return b > 12 ? dataValida(y, a, b) : dataValida(y, b, a);
  }
  function tipoDoForms(txt){
    var s = normNome(txt);
    if(s.indexOf("banco") > -1) return "banco";
    if(s.indexOf("troca") > -1) return "troca";
    if(s.indexOf("ferias") > -1) return "ferias";
    if(s.indexOf("treina") > -1) return "treinamento";
    return "";
  }
  function timeDoForms(txt, turno, times){
    turno = turno || turnoAtivo; times = times || TIMES;
    var s = normNome(txt);
    if(turno === TURNO_BASE) return s.indexOf("harley") > -1 ? "harley" : (s.indexOf("vinicius") > -1 ? "vinicius" : "");
    if(!s) return "";
    var clean = function(x){return normNome(x).replace(/^(time|equipe|tl|ps|lider|gestor)\s+/, "").trim();};
    var q = clean(s), matches = times.filter(function(t){return q === clean(t.nome) || q === clean(t.key);});
    if(!matches.length) matches = times.filter(function(t){var n = clean(t.nome); return n.length >= 3 && (" "+q+" ").indexOf(" "+n+" ") >= 0;});
    return matches.length === 1 ? matches[0].key : "";
  }
  function timeDoNomeForms(nome, times){
    var achados = (times || TIMES).filter(function(t){ return repDoNomePedido(t.key, nome) !== ""; }); // as respostas do forms são do T1
    return achados.length === 1 ? achados[0].key : "";
  }
  // Importa as respostas lidas como pedidos pendentes. "prefixo" (opcional) abre a mensagem, ex.: de onde vieram as linhas.
  // Antes de criar pedidos, pega o estado mais novo do Grid (como o polling faz a cada 5 s).
  function sincronizarEstado(){
    if(saveTimer || gravando) return Promise.resolve();
    return window.GRID.state.get().then(function(res){
      if(!saveTimer && !gravando && res.updated_at !== lastUpdatedAt && leituraValida(res)){ aplicarLeitura(res); renderAll(); }
    }).catch(function(){});
  }
  // Aviso no Chat: o link do webhook do espaço é colado no Painel e fica só neste navegador (localStorage).
  // Nunca vai para o documento do Grid, que recusa chaves de API.
  var CHAT_CHAVE = "painel-reps-chat-webhook", CHAT_LINK = "https://grid.adminml.com/d/01M32FJN749JESZP7A0YTSZKRT/view";
  // Menção por time: ID do líder no Chat (Vinicius e Harley).
  var CHAT_MENCOES = {vinicius: "users/115181501054816205248", harley: "users/110599869128578133441"};
  var chatWebhookMemoria = {}, chatEnviando = false;
  function chatWebhookLer(){
    if(chatWebhookMemoria[turnoAtivo] !== undefined) return chatWebhookMemoria[turnoAtivo];
    try { return localStorage.getItem(CHAT_CHAVE + (turnoAtivo === TURNO_BASE ? "" : ":"+turnoAtivo)) || ""; } catch(e){ return ""; }
  }
  function chatWebhookGuardar(valor){
    chatWebhookMemoria[turnoAtivo] = valor;
    try { localStorage.setItem(CHAT_CHAVE + (turnoAtivo === TURNO_BASE ? "" : ":"+turnoAtivo), valor); return true; } catch(e){ return false; }
  }
  function chatConfigMostrar(){
    var campo = document.getElementById("chatWebhook"), st = document.getElementById("chatStatus");
    if(!campo || !st) return;
    var tem = !!chatWebhookLer();
    campo.placeholder = tem ? "Webhook salvo neste navegador (cole outro para trocar)" : "Cole o link do webhook do espaço";
    st.textContent = tem ? "Avisos no Chat ligados neste navegador." : "Avisos no Chat desligados: cole o webhook e clique em Salvar.";
  }
  function chatConfigSalvar(){
    if(!formsPermitido()) return;
    var campo = document.getElementById("chatWebhook"), st = document.getElementById("chatStatus");
    var valor = campo ? campo.value.trim() : "";
    if(!valor){ if(st) st.textContent = "Cole o link do webhook antes de salvar."; return; }
    if(valor.indexOf("https://chat.googleapis.com/") !== 0){ if(st) st.textContent = "O link precisa começar com https://chat.googleapis.com/"; return; }
    var guardou = chatWebhookGuardar(valor);
    if(campo) campo.value = "";
    chatConfigMostrar();
    if(st && !guardou) st.textContent = "Este navegador não guarda o webhook: os avisos saem só enquanto esta página estiver aberta.";
    avisarChatPendentes();
  }
  function textoAvisoChat(p, mencao){
    var dia = /^\d{4}-\d{2}-\d{2}$/.test(p.data || "") ? p.data.slice(8, 10) + "/" + p.data.slice(5, 7) + "/" + p.data.slice(0, 4) : (p.data || "");
    return (mencao ? "<" + mencao + "> " : "") + "Nova solicitação de banco de horas: " + (p.nome || "") + ", dia " + dia +
      ", saldo " + (p.saldo || "não informado") + ", escala " + (p.escala || "não informada") + ". Aprovar no <" + CHAT_LINK + "|Painel de Reps>.";
  }
  // Pedidos do forms ainda sem aviso (avisoChat === false). Pedidos antigos, sem o campo, não são avisados.
  function avisosPendentes(){
    var lista = [];
    TIMES.forEach(function(t){ pedidosDoTime(t.key).forEach(function(p){ if(p.origem === "forms" && p.avisoChat === false && p.status === "pendente") lista.push({key:t.key, p:p}); }); });
    return lista;
  }
  // Manda o aviso de cada solicitação pendente, uma vez. Se falhar, o pedido segue pendente e o próximo ciclo tenta de novo.
  function avisarChatPendentes(){
    if(!formsPermitido()) return;
    var webhook = chatWebhookLer();
    if(!webhook || chatEnviando) return;
    var turnoChat = turnoAtivo, fila = avisosPendentes();
    if(!fila.length) return;
    chatEnviando = true;
    var mudou = false;
    fila.reduce(function(antes, item){
      return antes.then(function(){
        if(!formsPermitido(turnoChat)) return;
        return fetch(webhook, {method: "POST", headers: {"Content-Type": "application/json; charset=UTF-8"}, body: JSON.stringify({text: textoAvisoChat(item.p, turnoChat === TURNO_BASE ? (CHAT_MENCOES[item.key] || "") : "")})})
          .then(function(r){ if(!r.ok) throw new Error("HTTP " + r.status); item.p.avisoChat = true; mudou = true; })
          .catch(function(e){ console.warn("Aviso no Chat não enviado:", e); });
      });
    }, Promise.resolve()).then(function(){
      chatEnviando = false;
      if(mudou) scheduleSave();
    });
  }
  // Quais colunas da planilha são cada campo, pelo nome do cabeçalho (o campo Data entra por último). Coluna não achada: -1.
  function formsColunas(cab){
    var usados = {}, col = {};
    FORMS_CAMPOS.slice().sort(function(a, b){ return (a.k === "data") - (b.k === "data"); }).forEach(function(campo){
      var palpite = -1;
      cab.some(function(h, i){
        if(usados[i] || !campo.pistas.some(function(p){ return normNome(h).indexOf(p) > -1; })) return false;
        palpite = i; return true;
      });
      if(palpite > -1) usados[palpite] = true;
      col[campo.k] = palpite;
    });
    return col;
  }
  function formsPermitido(turno){ return !!(lido && sessao && sessao.ate > Date.now() && pessoa && pessoa.turnos.indexOf(turno || turnoAtivo) >= 0); }
  var FORMS_TURNOS_PADRAO = {
    t2: {sheetId:"1p2VMmFtrTNnNrZ1QWDrWS0DYuV-8SZI5h_I90KB-NYk", sheetGid:1858060994},
    t3: {sheetId:"1FNXAqmMfC7aFQQzeLb1XQg349jXlOJAXGXeDFXgsmaY", sheetGid:1000328091}
  };
  function formsConfig(id){
    var base = FORMS_TURNOS_PADRAO[String(id).trim().toLowerCase().replace(/^turno\s*/, "").replace(/\s+/g, "")] || {}, saved = (root.formsPorTurno || {})[id] || {};
    var cfg = Object.assign({}, base, saved);
    if(!cfg.sheetId && base.sheetId){ cfg.sheetId = base.sheetId; cfg.sheetGid = base.sheetGid; }
    return cfg;
  }
  var formsConfigRenderKey = "";
  function renderFormsTurno(){
    var c = formsConfig(turnoAtivo), key = JSON.stringify([turnoAtivo,c]);
    if(key === formsConfigRenderKey) return;
    formsConfigRenderKey = key;
    document.getElementById("formsTurnoConfig").hidden = true;
    document.getElementById("formsTurnoToggle").setAttribute("aria-expanded", "false");
    document.getElementById("formsTurnoLink").value = c.link || "";
    document.getElementById("formsSheetConfig").hidden = turnoAtivo === TURNO_BASE || !ehAdmin();
    document.getElementById("formsSheetId").value = c.sheetId || "";
    document.getElementById("formsSheetTab").value = c.sheetTab || "";
    var a = document.getElementById("formsTurnoOpen"); a.hidden = !c.link; if(c.link) a.href = c.link; else a.removeAttribute("href");
    document.getElementById("formsTurnoMsg").textContent = "";
  }
  function salvarFormsTurno(){
    if(!lido || !sessao || sessao.ate <= Date.now() || !pessoa || pessoa.turnos.indexOf(turnoAtivo) < 0) return;
    var link = document.getElementById("formsTurnoLink").value.trim(), msg = document.getElementById("formsTurnoMsg");
    if(link && !/^https:\/\/(forms\.gle\/|docs\.google\.com\/forms\/)/i.test(link)){ msg.textContent = "Informe um link válido do Google Forms."; return; }
    if(!root.formsPorTurno) root.formsPorTurno = {};
    root.formsPorTurno[turnoAtivo] = Object.assign({}, formsConfig(turnoAtivo), {link:link}); formsConfigRenderKey = ""; renderFormsTurno(); scheduleSave(); document.getElementById("formsTurnoConfig").hidden = false; document.getElementById("formsTurnoToggle").setAttribute("aria-expanded", "true"); msg.textContent = "Configuração registrada; aguarde a confirmação de salvamento do Grid.";
  }
  function salvarFormsSheet(){
    if(!formsPermitido() || !ehAdmin() || turnoAtivo === TURNO_BASE) return;
    var raw = document.getElementById("formsSheetId").value.trim(), m = raw.match(/\/spreadsheets\/d\/([\w-]+)/), id = m ? m[1] : raw;
    var msg = document.getElementById("formsSheetMsg");
    if(!/^[\w-]{20,}$/.test(id) || id === FORMS_PLANILHA_ID || Object.keys(root.formsPorTurno || {}).some(function(k){return k !== turnoAtivo && formsConfig(k).sheetId === id;})){ msg.textContent = "Informe uma planilha de respostas exclusiva deste turno (não o Forms)."; return; }
    if(!root.formsPorTurno) root.formsPorTurno = {};
    root.formsPorTurno[turnoAtivo] = Object.assign({}, formsConfig(turnoAtivo), {sheetId:id, sheetGid:raw.match(/[?#&]gid=(\d+)/) ? Number(raw.match(/[?#&]gid=(\d+)/)[1]) : (id === formsConfig(turnoAtivo).sheetId ? formsConfig(turnoAtivo).sheetGid : null), sheetTab:document.getElementById("formsSheetTab").value.trim()});
    scheduleSave(); msg.textContent = "Configuração registrada. Aguarde o salvamento e a próxima leitura.";
  }
  function formsImportar(linhas, col, prefixo, silencioso, turno){
    turno = turno || turnoAtivo;
    if(!formsPodeLer()) return;
    var times = equipesDoTurno(turno);
    var status = document.getElementById("formsStatus");
    var jaTem = {};
    times.forEach(function(t){ pedidosDoTime(t.key).forEach(function(p){ if(p.chave) jaTem[p.chave] = true; }); }); // checagem de repetidos olha o T1 em qualquer turno
    var res = {criados:0, repetidos:0, semTime:[], tipo:[], semData:[]};
    linhas.forEach(function(linha, n){
      var v = function(k){ return col[k] >= 0 ? String(linha[col[k]] || "").trim() : ""; };
      var nome = v("nome"), quem = nome || "linha " + (n + 2);
      if(!nome && !v("data") && !v("tipo")) return; // linha em branco
      // sem coluna de tipo (este formulário é de banco de horas), todas as linhas entram como banco
      var tipo = col.tipo >= 0 ? tipoDoForms(v("tipo")) : "banco";
      if(!tipo){ res.tipo.push(quem); return; }
      var dados = {data:dataDoForms(v("data")), dataFim:dataDoForms(v("dataFim")), dataFolga:dataDoForms(v("dataFolga")), dataTrabalho:dataDoForms(v("dataTrabalho")), dias:parseInt(v("dias"), 10) || 0};
      if(tipo === "ferias" && !dados.dias && dados.data && dados.dataFim) dados.dias = diasEntre(dados.data, dados.dataFim);
      var completo = tipo === "troca" ? (dados.dataFolga && dados.dataTrabalho) : (tipo === "ferias" ? (dados.data && dados.dias > 0) : dados.data);
      if(!completo){ res.semData.push(quem); return; }
      // time: coluna Time, depois o nome no cadastro (um único rep), depois o nome do time no líder (ex.: Time Vinicius)
      // sem time na coluna, no cadastro nem no líder: a linha fica de fora e aparece na mensagem
      var key = timeDoForms(v("time"), turno, times) || timeDoNomeForms(nome, times) || timeDoForms(v("lider"), turno, times);
      if(!key && turno !== TURNO_BASE && times.length === 1 && !v("time") && !v("lider")) key = times[0].key;
      if(!key){ res.semTime.push(quem); return; }
      var recebido = v("carimbo");
      var chave = [recebido, normNome(nome), tipo, dados.data, dados.dataFim, dados.dataFolga, dados.dataTrabalho, dados.dias].join("|");
      if(jaTem[chave]){ res.repetidos++; return; }
      jaTem[chave] = true;
      var time = timeComDados(key);
      if(!Array.isArray(time.solicitacoes)) time.solicitacoes = [];
      time.solicitacoes.push({id:uid(), nome:nome, repId:repDoNomePedido(key, nome), tipo:tipo, data:dados.data, dataFim:dados.dataFim, dataFolga:dados.dataFolga, dataTrabalho:dados.dataTrabalho, dias:dados.dias, obs:v("obs"), saldo:v("saldo"), escala:v("escala"), lider:v("lider"), status:"pendente", recebidoEm:recebido, origem:"forms", avisoChat:false, chave:chave});
      res.criados++;
    });
    // leitura automática sem nada novo: não grava, não redesenha e não troca a mensagem da caixa
    
    if(res.criados){ scheduleSave(); renderAll(); }
    var partes = (prefixo ? [prefixo] : []).concat(["Importados: " + res.criados]);
    if(!(col.tipo >= 0)) partes.push("sem coluna de tipo: entram como banco de horas");
    if(res.repetidos) partes.push("já estavam na lista: " + res.repetidos);
    if(res.semTime.length) partes.push("sem time (o nome não está no cadastro e o Líder não traz o nome do time): " + res.semTime.join(", "));
    if(res.tipo.length) partes.push("tipo não reconhecido: " + res.tipo.join(", "));
    if(res.semData.length) partes.push("faltam datas: " + res.semData.join(", "));
    formsDiagnostico[turno] = partes.join(" · ");
    if(turno === turnoAtivo) status.textContent = formsDiagnostico[turno];
    if(!silencioso || res.criados) toast("Importados " + res.criados + " pedido(s)");
  }

  // ----- Planilha de respostas do forms, lida pelo Grid (Grid.sheets) -----
  // Só funciona com o Painel aberto no Grid, com o Google do dono conectado e a planilha vinculada ao documento.
  // Fora do Grid o botão avisa, e o CSV continua funcionando.
  var FORMS_PLANILHA_ID = "1YfsjQmcCwMwtKyzoTksEtkDGdAZgdIwzZS7ppAsEkO0";
  // Valor da resposta do Grid: vem direto ({values}) ou dentro de data ({data:{values}}).
  function gridCampo(r, k){
    if(!r) return null;
    if(r[k] !== undefined) return r[k];
    return r.data && r.data[k] !== undefined ? r.data[k] : null;
  }
  // Erro do Grid como texto: {error, detail} (ex.: "Unable to parse range"), Error comum ou objeto vazio.
  function erroGrid(e){
    if(e == null || e === "") return "erro sem detalhe";
    if(typeof e === "string"){
      if(e.charAt(0) === "{"){ try { return erroGrid(JSON.parse(e)); } catch(_){} }
      return e;
    }
    var msg = e.detail || e.message || e.error || "";
    if(typeof msg === "object") msg = JSON.stringify(msg);
    if(e.error && String(msg).indexOf(e.error) < 0) msg = e.error + ": " + msg;
    if(e.status) msg = "HTTP " + e.status + (msg ? " · " + msg : "");
    return msg || "erro sem detalhe";
  }
  // Lê a aba de respostas pelo Grid, mostra as colunas e já importa os pedidos (os que já estão na lista não se repetem).
  // "silencioso": leitura automática. Sem Grid ela não faz nada, e uma leitura por vez basta.
  function formsAtualizarDaPlanilha(silencioso, turnoLeitura){
    turnoLeitura = turnoLeitura || turnoAtivo;
    if(!formsPodeLer()) return;
    var status = document.getElementById("formsStatus");
    if(!window.Grid || !Grid.sheets){
      if(!silencioso) status.textContent = "Abra o Painel pelo Grid para ler a planilha do forms. Por aqui, use o CSV.";
      return;
    }
    if(formsLendo){ if(!formsFila.some(function(x){return x.turno === turnoLeitura;})) formsFila.push({turno:turnoLeitura, silencioso:silencioso}); return; }
    var cfg = formsConfig(turnoLeitura), planilha = turnoLeitura === TURNO_BASE ? FORMS_PLANILHA_ID : cfg.sheetId;
    if(turnoLeitura !== TURNO_BASE && (planilha === FORMS_PLANILHA_ID || Object.keys(FORMS_TURNOS_PADRAO).some(function(k){return k !== String(turnoLeitura).toLowerCase() && FORMS_TURNOS_PADRAO[k].sheetId === planilha;}))) { if(turnoAtivo === turnoLeitura) status.textContent = "Planilha pertence a outro turno. Corrija a configuração."; return; }
    if(!planilha){ status.textContent = "Planilha de respostas ainda não configurada para este turno."; return; }
    function leituraAtual(){ return formsPodeLer() && (turnoLeitura === TURNO_BASE || formsConfig(turnoLeitura).sheetId === planilha); }
    formsLendo = true;
    if(!silencioso && turnoAtivo === turnoLeitura) status.textContent = "Lendo a planilha do forms...";
    var aba = "";
    Promise.resolve().then(function(){ return Grid.sheets.info(planilha); }).then(function(info){
      var abas = gridCampo(info, "sheets") || [];
      abas = abas.map(function(a){ return a.properties || a; });
      var escolhida = turnoLeitura === TURNO_BASE ? abas.filter(function(a){return /respost/i.test(a.title || "");})[0] || abas[0] :
        (cfg.sheetTab && abas.filter(function(a){return a.title === cfg.sheetTab;})[0]) ||
        (cfg.sheetGid != null && abas.filter(function(a){return String(a.sheetId != null ? a.sheetId : a.id) === String(cfg.sheetGid);})[0]) ||
        (abas.filter(function(a){return /respost|response/i.test(a.title || "");}).length === 1 ? abas.filter(function(a){return /respost|response/i.test(a.title || "");})[0] : null) || (abas.length === 1 ? abas[0] : null);
      if(!escolhida || !escolhida.title) throw new Error("aba de respostas não localizada. Abas disponíveis: " + abas.map(function(a){return a.title;}).join(", "));
      aba = escolhida.title;
      return Promise.resolve().then(function(){return Grid.sheets.get(planilha, aba + "!A1:Z5000");}).catch(function(e){return Grid.sheets.get(planilha, "'" + aba.replace(/'/g,"''") + "'!A1:Z5000");});
    }).then(function(dados){
      if(!leituraAtual()) return;
      // a leitura voltou: se a caixa dizia que a atualização automática parou, ela volta ao normal
      if(silencioso && status.textContent.indexOf("Atualização automática parada") === 0) status.textContent = "";
      var linhas = (gridCampo(dados, "values") || []).filter(function(l){ return Array.isArray(l) && l.some(function(c){ return String(c == null ? "" : c).trim() !== ""; }); });
      var n = linhas.length > 1 ? linhas.length - 1 : 0;
      if(!n){
        if(!silencioso) status.textContent = "A aba “" + aba + "” ainda não tem respostas (só o cabeçalho, ou vazia).";
        avisarChatPendentes(); // ainda tenta os avisos que ficaram para trás
        return;
      }
      var lidas = "Lidas " + n + " resposta(s) da aba “" + aba + "”";
      var cab = linhas[0].map(function(h){ return String(h == null ? "" : h).trim(); });
      // antes de criar pedidos, pega o estado mais novo do Grid: duas janelas abertas não criam o mesmo pedido nem o mesmo aviso
      return sincronizarEstado().then(function(){
        if(!leituraAtual()) return;
        var col = formsColunas(cab);
        if(turnoLeitura !== TURNO_BASE){
          var findCol = function(re){return cab.findIndex(function(h){return re.test(normNome(h));});};
          var exatos = {nome:"nome", data:"data", saldo:"saldo de horas", escala:"escala", lider:"lider", carimbo:"carimbo de data/hora"};
          Object.keys(exatos).forEach(function(k){ var i = cab.findIndex(function(h){return normNome(h) === exatos[k];}); if(i >= 0) col[k] = i; });
          var dt = findCol(/data.*(folga|banco)|dia.*folga|data.*solicit|dia.*banco/);
          if(dt >= 0 && col.dataTrabalho < 0){col.data = dt; col.dataFolga = -1;}
          if(col.tipo >= 0 && !linhas.slice(1).some(function(l){return tipoDoForms(l[col.tipo]);})) col.tipo = -1;
          if(col.nome < 0 || (col.data < 0 && col.dataFolga < 0)) throw new Error("Cabeçalhos não reconhecidos: " + cab.join(" | "));
        }
        formsImportar(linhas.slice(1), col, silencioso ? "Atualização automática · " + lidas : lidas, silencioso, turnoLeitura);
        avisarChatPendentes();
      });
    }).catch(function(e){
      if(!leituraAtual()) return;
      var msg = "Não consegui ler a planilha pelo Grid: " + erroGrid(e) + ". Confira se o Google do dono está conectado e se a planilha está vinculada a este documento.";
      formsDiagnostico[turnoLeitura] = msg; if(turnoAtivo === turnoLeitura) status.textContent = msg;
    }).then(function(){ formsLendo = false; var next = formsFila.shift(); if(next) setTimeout(function(){formsAtualizarDaPlanilha(next.silencioso, next.turno);}, 1000); });
  }
  // Planilha ao vivo: com o Painel aberto no Grid, lê a aba a cada minuto e importa só o que é novo.
  var FORMS_AUTO_MS = 60000, formsAutoTimer = null;
  // Quem lê: qualquer Painel aberto e logado lê as planilhas de todos os turnos com forms, qualquer que seja o turno
  // na tela. O que cada pessoa VÊ continua separado por turno; a leitura só grava pedidos no estado do Grid.
  function formsPodeLer(){ return !!(lido && sessao && sessao.ate > Date.now()); }
  function formsTurnosParaLer(){
    var ids = [TURNO_BASE];
    Object.keys(turnosCadastro()).forEach(function(id){ if(id !== TURNO_BASE && formsConfig(id).sheetId && equipesDoTurno(id).length) ids.push(id); });
    return ids;
  }
  function formsLerTodos(silencioso){
    if(!formsPodeLer()) return;
    formsTurnosParaLer().forEach(function(t){ formsAtualizarDaPlanilha(silencioso, t); });
  }
  // Ao abrir um turno, a linha de status mostra a última leitura dele (a leitura já aconteceu em segundo plano).
  function mostrarDiagnosticoDoTurno(){
    var status = document.getElementById("formsStatus");
    if(status && formsDiagnostico[turnoAtivo]) status.textContent = formsDiagnostico[turnoAtivo];
  }
  function startFormsAuto(){
    if(formsAutoTimer) return;
    chatConfigMostrar();
    function ciclo(){ formsLerTodos(true); }
    ciclo();
    formsAutoTimer = setInterval(ciclo, FORMS_AUTO_MS);
  }
  // Pedidos e Agendamentos podem ser ocultados: o cabeçalho fica, com o botão para mostrar de novo.
  var secOcultas = {};
  function secToggle(id){
    secOcultas[id] = !secOcultas[id];
    var el = document.getElementById(id);
    if(!el) return;
    el.classList.toggle("oculta", !!secOcultas[id]);
    var b = el.querySelector(".sec-toggle");
    if(b){ b.textContent = secOcultas[id] ? "Mostrar" : "Ocultar"; b.setAttribute("aria-expanded", secOcultas[id] ? "false" : "true"); }
  }
  // Caixa de área: ao clicar, abre quem está trabalhando e quem está fora dela no dia em foco.
  var areaAberta = null;
  function pessoasDoDia(iso){
    var por = {};
    sortReps(state.reps).forEach(function(r){
      var k = areaDe(r), g = por[k] || (por[k] = {trab:[], fora:[]}), st = effStatus(r, iso);
      (st==="ativo" ? g.trab : g.fora).push({r:r, st:st, ex:extraDe(r, iso), nota:statusNote(r, iso)});
    });
    return por;
  }
  function chipPessoa(x){
    var cls = "who st-"+x.st+(x.ex ? (x.ex.tipo==="troca-trabalho" ? " ex-trab" : " ex-folga") : "");
    var sub = x.st==="ativo" ? (x.ex ? x.nota : (x.r.escala ? "Escala "+x.r.escala : "")) : (x.nota || STATUS_LABEL[x.st]);
    return '<span class="'+cls+'" title="'+esc(x.r.nome+(x.nota ? " · "+x.nota : ""))+'">'+esc(x.r.nome)+(sub ? ' <i>'+esc(sub)+'</i>' : '')+'</span>';
  }
  function areaDetalheHTML(k, iso){
    var g = pessoasDoDia(iso)[k] || {trab:[], fora:[]}, cd = contagemDia(iso), a = cd.areas[k];
    return '<div class="dd-area '+areaCls(k)+'" data-area="'+k+'">' +
      '<div class="dda-head"><span class="ab-dot"></span>'+esc(areaNome(k))+' · '+esc(diaSemana(iso)+" "+diaMes(iso))+'<span class="dda-n"><b>'+(a ? a.total : 0)+'</b> de '+(a ? a.cad : 0)+'</span></div>' +
      '<div class="dda-sec"><div class="dda-lbl">Trabalhando ('+g.trab.length+')</div><div class="dda-chips">'+(g.trab.length ? g.trab.map(chipPessoa).join("") : '<span class="hint">Ninguém nesta área</span>')+'</div></div>' +
      (g.fora.length ? '<div class="dda-sec"><div class="dda-lbl">Fora ('+g.fora.length+')</div><div class="dda-chips">'+g.fora.map(chipPessoa).join("")+'</div></div>' : '') +
    '</div>';
  }
  function renderAreaDetalhe(){
    var box = document.getElementById("areaDetalhe");
    if(!box) return;
    var existe = !!areaAberta && !!document.querySelector('#mesAreas .area-block[data-area="'+areaAberta+'"]');
    if(!existe) areaAberta = null;
    box.innerHTML = areaAberta ? areaDetalheHTML(areaAberta, dimDate || todayISO()) : "";
    box.style.display = areaAberta ? "" : "none";
    Array.prototype.forEach.call(document.querySelectorAll("#mesAreas .area-block"), function(b){ b.classList.toggle("aberta", b.dataset.area===areaAberta); });
  }
  // ---------- render all ----------
  // ---------- Aniversários: um calendário só, com os reps de todos os times ----------
  // Lê direto de root.times (o time ativo já está lá), então o painel mostra os dois times ao mesmo tempo.
  var anivMes = "", anivAno = 0;
  // Quadro anual: 12 meses com a lista de aniversariantes de cada um (os dois times), pelo ano escolhido.
  function renderAnual(){
    var hoje = todayISO(), grid = document.getElementById("anualGrid");
    if(!anivAno) anivAno = Number(hoje.slice(0,4));
    document.getElementById("anoTitulo").textContent = anivAno;
    var total = 0, semData = 0, meses = [];
    for(var m=1; m<=12; m++){
      var ym = anivAno+"-"+String(m).padStart(2,"0"), dados = anivNoMes(ym);
      total += dados.itens.length; semData = dados.sem;
      meses.push({ym:ym, itens:dados.itens.slice().sort(function(a,b){ return a.dia-b.dia || (normNome(a.r.nome)<normNome(b.r.nome) ? -1 : 1); })});
    }
    document.getElementById("anoTotal").innerHTML = total+" aniversariante"+(total===1 ? "" : "s")+" em "+anivAno+
      (semData ? " · "+semData+" sem data cadastrada" : "")+
      ' <span class="anual-legenda"><i class="am-time t-vinicius"></i>Time Vinicius <i class="am-time t-harley"></i>Time Harley</span>';
    var atual = hoje.slice(0,7);
    grid.innerHTML = meses.map(function(x){
      var nome = mesLabel(x.ym).split(" de ")[0];
      var lista = x.itens.slice(0,6).map(function(i){
        return '<li><span class="am-dia">'+String(i.dia).padStart(2,"0")+'</span><span class="am-nome" title="'+esc(i.r.nome)+'">'+esc(i.r.nome)+'</span><i class="am-time t-'+i.time.key+'" title="'+esc(i.time.nome)+'"></i></li>';
      }).join("");
      var mais = x.itens.length>6 ? '<li class="am-mais">+'+(x.itens.length-6)+' mais</li>' : "";
      return '<button type="button" class="anual-mes'+(x.ym===atual ? ' atual' : '')+(x.itens.length ? '' : ' vazio')+'" data-act="anual-mes" data-ym="'+x.ym+'" title="Abrir '+esc(nome)+' no calendário de aniversários" aria-label="'+esc(nome+": "+plural(x.itens.length, "aniversariante", "aniversariantes"))+'">' +
        '<span class="am-head"><b>'+esc(nome)+'</b><span class="am-n">'+x.itens.length+'</span></span>' +
        (x.itens.length ? '<ul class="am-lista">'+lista+mais+'</ul>' : '<span class="am-vazio">Sem aniversários</span>') +
      '</button>';
    }).join("");
  }
  function anivNoMes(ym){
    var nd = diasDoMes(ym), dias = [], lista = [], ano = Number(ym.slice(0,4));
    TIMES.forEach(function(t){
      var d = root.times[t.key];
      if(!d || !Array.isArray(d.reps)) return;
      d.reps.forEach(function(r){
        var iso = String(r.aniversario||"");
        if(!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
        var dia = Number(iso.slice(8));
        // 29/02 cai em 28/02 nos anos que não são bissextos
        if(iso.slice(5,7)==="02" && dia===29 && nd===28) dia = 28;
        if(iso.slice(5,7)!==ym.slice(5,7)) return;
        lista.push({r:r, time:t, dia:dia, idade:ano-Number(iso.slice(0,4))});
      });
    });
    return {itens:lista, nd:nd, sem: TIMES.reduce(function(n,t){ var d = root.times[t.key]; return n + (d && Array.isArray(d.reps) ? d.reps.filter(function(r){ return !r.aniversario; }).length : 0); }, 0)};
  }
  function anivChip(x){
    var tip = x.r.nome+" · "+x.time.nome+" · completa "+x.idade+(x.idade===1 ? " ano" : " anos");
    return '<span class="aniv-who t-'+x.time.key+'" title="'+esc(tip)+'">'+esc(x.r.nome)+' <i>'+x.idade+'</i></span>';
  }
  function renderAniversarios(){
    var hoje = todayISO();
    if(!/^\d{4}-\d{2}$/.test(anivMes)) anivMes = hoje.slice(0,7);
    var ym = anivMes, ano = Number(ym.slice(0,4)), mes = Number(ym.slice(5,7));
    var dados = anivNoMes(ym), nd = dados.nd;
    document.getElementById("anivMesSub").innerHTML = 'Mês · '+esc(mesLabel(ym));
    document.getElementById("anivMesInput").value = ym;
    document.getElementById("anivMeta").textContent = dados.itens.length+" aniversariante(s) no mês" + (dados.sem ? " · "+dados.sem+" sem data cadastrada" : "");

    var visiveis = dados.itens.filter(function(x){ return filtroTime.aniversarios==="todos" || x.time.key===filtroTime.aniversarios; });
    var por = {};
    visiveis.forEach(function(x){ (por[x.dia] = por[x.dia] || []).push(x); });
    var cells = [], vazios = new Date(Date.UTC(ano, mes-1, 1)).getUTCDay(), i;
    for(i=0;i<vazios;i++) cells.push('<span class="cal-blank" aria-hidden="true"></span>');
    for(i=1;i<=nd;i++){
      var iso = ym+"-"+String(i).padStart(2,"0"), lista = (por[i]||[]).slice().sort(function(a,b){ return normNome(a.r.nome)<normNome(b.r.nome) ? -1 : 1; });
      cells.push('<div class="cal-day aniv-day'+(ehFimDeSemana(iso)?' fds':'')+(iso===hoje?' hoje':'')+'">' +
        '<span class="cd-top"><b class="cd-n">'+i+'</b>'+(iso===hoje?'<em>hoje</em>':'')+(lista.length?'<span class="cd-tot num">'+lista.length+'</span>':'')+'</span>' +
        '<span class="aniv-list">'+lista.map(anivChip).join("")+'</span></div>');
    }
    document.getElementById("anivGrid").innerHTML = cells.join("");
    var hint = document.getElementById("anivHint");
    hint.style.display = visiveis.length ? "none" : "";
    hint.textContent = "Nenhum aniversariante neste mês"+(filtroTime.aniversarios==="todos" ? "" : " para "+timeDef(filtroTime.aniversarios).nome)+".";
  }
  function setAnivMes(ym){ if(/^\d{4}-\d{2}$/.test(ym)){ anivMes = ym; renderAniversarios(); } }
  document.getElementById("anivPrev").addEventListener("click", function(){ setAnivMes(addMeses(anivMes || todayISO().slice(0,7), -1)); });
  document.getElementById("anoPrev").addEventListener("click", function(){ anivAno = (anivAno || Number(todayISO().slice(0,4))) - 1; renderAnual(); });
  document.getElementById("anoNext").addEventListener("click", function(){ anivAno = (anivAno || Number(todayISO().slice(0,4))) + 1; renderAnual(); });
  document.getElementById("anivNext").addEventListener("click", function(){ setAnivMes(addMeses(anivMes || todayISO().slice(0,7), 1)); });
  document.getElementById("anivHoje").addEventListener("click", function(){ setAnivMes(todayISO().slice(0,7)); });
  document.getElementById("anivMesInput").addEventListener("change", function(e){ setAnivMes(e.target.value); });

  function renderAll(){
    renderFormsTurno();
    renderFiltrosTime();
    aplicarTituloCalendario();
    renderEquipe();
    renderDim();
    renderTasks();
    renderFolgas();
    renderPedidos();
    renderAniversarios();
    renderAnual();
    renderPontos();
    renderLost();
    renderNavBadges();
  }

  var SEC_IDS = {"sec-dia":"sec-dia", "sec-pedidos":"sec-pedidos", "sec-agendar":"folgaFormPanel", "sec-lista":"sec-lista"};
  function secAtiva(key){
    Array.prototype.forEach.call(document.querySelectorAll("#calIndex .fchip"), function(c){ c.classList.toggle("on", c.dataset.sec===key); });
  }
  var calSpyTrava = false, calSpyTimer = null;
  function irParaSecao(key){
    var el = document.getElementById(SEC_IDS[key]);
    if(!el) return;
    calSpyTrava = true; if(calSpyTimer) clearTimeout(calSpyTimer);
    calSpyTimer = setTimeout(function(){ calSpyTrava = false; }, 900); // a rolagem do próprio clique não troca a seção marcada
    if(key==="sec-agendar") abrirForm("folga", false);
    el.scrollIntoView({block:"start", behavior: reduzMov() ? "auto" : "smooth"});
    secAtiva(key);
  }
  function calSpy(){
    if(viewAtual!=="calendario" || calSpyTrava) return;
    var idx = document.getElementById("calIndex"), limite = alturaNav() + (idx ? idx.offsetHeight : 0) + 36, atual = "sec-dia";
    Object.keys(SEC_IDS).forEach(function(k){
      var el = document.getElementById(SEC_IDS[k]);
      if(el && el.getBoundingClientRect().top <= limite) atual = k;
    });
    var de = document.documentElement;
    if(window.pageYOffset>0 && window.innerHeight + window.pageYOffset >= de.scrollHeight - 4) atual = "sec-lista";
    secAtiva(atual);
  }
  // Sombra na barra de abas quando há conteúdo rolando por baixo dela + seção ativa do Calendário.
  // Sombra na barra de abas quando há conteúdo rolando por baixo dela + seção ativa do Calendário.
  var rafScroll = 0;
  function atualizarScroll(){
    var nav = document.getElementById("subnav");
    if(nav) nav.classList.toggle("stuck", nav.getBoundingClientRect().top<=0 && window.pageYOffset>0);
    calSpy();
  }

  // ---------- events ----------
  function pendingDelete(btn, doDelete, id){
    if(btn.dataset.confirm){
      doDelete(id);
      return;
    }
    btn.dataset.confirm = "1";
    btn.textContent = "Confirmar?";
    btn.classList.add("btn-danger-confirm");
    setTimeout(function(){
      if(btn.isConnected){
        btn.dataset.confirm = "";
        btn.textContent = "Excluir";
        btn.classList.remove("btn-danger-confirm");
      }
    }, 2500);
  }

  // Botão de duas etapas (sem confirm(), que o iframe do Grid bloqueia).
  function pendingAction(btn, fn){
    function reset(){
      btn.dataset.confirm = "";
      if(btn.dataset.orig) btn.textContent = btn.dataset.orig;
      btn.classList.remove("btn-danger-confirm");
    }
    if(btn.dataset.confirm){ reset(); fn(); return; }
    btn.dataset.orig = btn.textContent;
    btn.dataset.confirm = "1";
    btn.textContent = "Confirmar?";
    btn.classList.add("btn-danger-confirm");
    setTimeout(function(){ if(btn.isConnected && btn.dataset.confirm) reset(); }, 2500);
  }
  function handleDimAct(act, btn){
    var t, r;
    if(act==="dim-prev"){ setDimDate(Cal.addDays(dimDate, -1)); }
    else if(act==="dim-next"){ setDimDate(Cal.addDays(dimDate, 1)); }
    else if(act==="dim-hoje"){ setDimDate(todayISO()); }
    else if(act==="goto-view"){ if(viewsDoTime().some(function(v){ return v.key===btn.dataset.view; })) showView(btn.dataset.view); }
    else if(act==="dim-view"){ dimView = btn.dataset.mode==="matriz" ? "matriz" : "cards"; renderTasks(); }
    else if(act==="fill-skills"){ fillBySkills(); }
    else if(act==="fill-skills-area"){ fillBySkills(btn.dataset.area); }
    else if(act==="clear-area"){ limparArea(btn.dataset.area); }
    else if(act==="dim-area"){ dimArea = btn.dataset.area; renderTasks(); }
    else if(act==="anual-mes"){ setAnivMes(btn.dataset.ym); document.getElementById("anivGrid").scrollIntoView({block:"start", behavior: reduzMov() ? "auto" : "smooth"}); }
    else if(act==="undo"){ undoMarcacoes(); }
    else if(act==="clear-all"){ pendingAction(btn, clearAll); }
    else if(act==="task-fill"){ t = state.tasks.find(function(x){return x.id===btn.dataset.id;}); if(t) fillTask(t, btn.dataset.mode); }
    else if(act==="task-clear"){ t = state.tasks.find(function(x){return x.id===btn.dataset.id;}); if(t) pendingAction(btn, function(){ clearTask(t); }); }
    else if(act==="mx-col"){ t = state.tasks.find(function(x){return x.id===btn.dataset.id;}); if(t) toggleMatrizCol(t); }
    else if(act==="mx-row"){ r = state.reps.find(function(x){return x.id===btn.dataset.id;}); if(r && !repEhPS(r)) toggleMatrizRow(r, btn.dataset.area); }
    else if(act==="mx-cell"){ toggleTaskRep(btn.dataset.task, btn.dataset.rep); }
    else return false;
    return true;
  }

  document.addEventListener("click", function(e){
    var btn = e.target.closest("[data-act]");
    if(!btn){
      var caixa = e.target.closest("#mesAreas .area-block");
      if(caixa){ areaAberta = areaAberta===caixa.dataset.area ? null : caixa.dataset.area; renderAreaDetalhe(); }
      return;
    }
    var act = btn.dataset.act, id = btn.dataset.id;
    if(document.body.classList.contains("gate-bloqueado") && act !== "sair") return;
    if(act==="dim-dia"){
      setDimDate(btn.dataset.iso);
      return;
    }
    if(handleDimAct(act, btn)) return;
    if(act==="escala-mes"){ abrirEscalaMes(btn.dataset.escala); }
    else if(act==="ficha"){ openFicha(id); }
    else if(act==="close-ficha"){ closeFicha(); }
    else if(act==="edit-rep"){ startRepEdit(state.reps.find(function(r){return r.id===id;})); }
    else if(act==="del-rep"){ pendingDelete(btn, deleteRep, id); }
    else if(act==="edit-task"){ startTaskEdit(state.tasks.find(function(t){return t.id===id;})); }
    else if(act==="del-task"){ pendingDelete(btn, deleteTask, id); }
    else if(act==="edit-ponto"){ startPontoEdit(state.pontos.find(function(p){return p.id===id;})); }
    else if(act==="del-ponto"){ pendingDelete(btn, deletePonto, id); }
    else if(act==="edit-lost"){ startLostEdit(state.lost.find(function(l){return l.id===id;})); }
    else if(act==="del-lost"){ pendingDelete(btn, deleteLost, id); }
    else if(act==="toggle-form"){ if(FORMS[btn.dataset.form]) alternarForm(btn.dataset.form); }
    else if(act==="open-form"){ if(FORMS[btn.dataset.form]) abrirForm(btn.dataset.form, true); }
    else if(act==="rep-filtro"){ repFiltro = btn.dataset.v; renderRepGrid(); }
    else if(act==="transfer-rep"){ transferAberto = transferAberto===id ? null : id; renderRepGrid(); }
    else if(act==="transfer-cancel"){ transferAberto = null; renderRepGrid(); }
    else if(act==="transfer-go"){
      var destino = document.getElementById("tr-"+id).value, nomeDestino = transferRep(id, destino);
      transferAberto = null;
      if(editing.rep===id) resetRepForm();
      if(nomeDestino){ scheduleSave(); renderAll(); toast("Transferido para "+nomeDestino); }
    }
    else if(act==="rep-limpar"){ repFiltro = "todos"; repBusca = ""; document.getElementById("repBusca").value = ""; renderRepGrid(); }
    else if(act==="ponto-filtro"){ pontoFiltro = btn.dataset.v; renderPontos(); }
    else if(act==="toggle-ponto"){ togglePonto(id); }
    else if(act==="folga-tipo"){ document.getElementById("folgaTipo").value = btn.dataset.v; folgaTocado = true; folgaFormMudou(); }
    else if(act==="folga-per"){ folgaFiltroPer = btn.dataset.v; renderFolgas(); }
    else if(act==="chat-salvar"){ chatConfigSalvar(); }
    else if(act==="turno-pessoa-add"){ turnoPessoaAdicionar(btn.dataset.turno, btn.closest(".turno-card")); }
    else if(act==="turno-pessoa-remover"){ turnoPessoaRemover(btn.dataset.turno, btn.dataset.ldap); }
    else if(act==="turno-lista-inicial"){ pendingAction(btn, function(){ turnoListaInicial(btn.dataset.turno); }); } // dois cliques: substitui as pessoas do T1
    else if(act==="turno-equipe-add"){ turnoAdicionarEquipe(btn.dataset.turno, btn.closest(".turno-card")); }
    else if(act==="turno-equipe-remover"){ turnoRemoverEquipe(btn.dataset.turno, btn.dataset.key); }
    else if(act==="turnos-admin-toggle"){ alternarTurnosAdmin(); }
    else if(act==="turno-criar"){ turnoCriar(); }
    else if(act==="sair"){ sairDoPainel(); }
    else if(act==="sec-toggle"){ secToggle(btn.dataset.sec); }
    else if(act==="folga-oculta"){ if(btn.dataset.v==="banco") folgaOcultaBanco = !folgaOcultaBanco; else folgaOcultaPassados = !folgaOcultaPassados; renderFolgas(); }
    else if(act==="filtro-time"){ mudarFiltroTime(btn.dataset.tab, btn.dataset.v); }
    else if(act==="pedido-aprovar"){ aprovarPedido(btn.dataset.time, id); }
    else if(act==="pedido-recusar"){ recusarPedido(btn.dataset.time, id); }
    else if(act==="pedido-avisado"){ marcarAvisado(btn.dataset.time, id); }
    else if(act==="goto-sec"){ irParaSecao(btn.dataset.sec); }
    else if(act==="edit-folga"){ startFolgaEdit((state.folgas||[]).find(function(f){return f.id===id;})); }
    else if(act==="del-folga"){ pendingDelete(btn, deleteFolga, id); }
    else if(act==="backup-open"){ backupAbrir(); }
    else if(act==="backup-close"){ backupFechar(); }
    else if(act==="backup-gerar"){ backupGerar(); }
    else if(act==="backup-baixar"){ backupBaixar(); }
    else if(act==="backup-restaurar"){ pendingAction(btn, backupRestaurar); }
  });

  document.getElementById("fichaOverlay").addEventListener("click", function(e){ if(e.target.id==="fichaOverlay") closeFicha(); });
  document.getElementById("backupOverlay").addEventListener("click", function(e){ if(e.target.id==="backupOverlay") backupFechar(); });
  var CANCELAR_EDICAO = {rep:function(){ resetRepForm(); }, task:function(){ resetTaskForm(); }, ponto:function(){ resetPontoForm(); }, lost:function(){ resetLostForm(); }, folga:function(){ resetFolgaForm(); }};
  document.addEventListener("keydown", function(e){
    var t = e.target, painel = (t && t.closest) ? t.closest(".form-panel[data-form]") : null;
    if(e.key==="Escape"){
      closeFicha(); backupFechar();
      // Esc dentro de um formulário em edição cancela a edição
      if(painel && editing[painel.dataset.form]) CANCELAR_EDICAO[painel.dataset.form]();
      return;
    }
    // Enter num campo de texto/data/número do formulário = salvar (nos campos de várias linhas, Enter quebra a linha)
    if(e.key==="Enter" && !e.shiftKey && !e.isComposing && painel && t.tagName==="INPUT" && t.type!=="checkbox" && t.type!=="button"){
      var salvar = painel.querySelector(".fbody .btn-primary");
      if(salvar){ e.preventDefault(); salvar.click(); }
    }
  });
  // Setas, Home e End percorrem as abas
  document.getElementById("navList").addEventListener("keydown", function(e){
    var k = e.key;
    if(k!=="ArrowRight" && k!=="ArrowLeft" && k!=="Home" && k!=="End") return;
    var abas = viewsDoTime(), i = 0;
    abas.forEach(function(v, n){ if(v.key===viewAtual) i = n; });
    var j = k==="Home" ? 0 : k==="End" ? abas.length-1 : (i + (k==="ArrowRight" ? 1 : -1) + abas.length) % abas.length;
    e.preventDefault();
    showView(abas[j].key);
    var alvo = document.querySelector('.tab-item[data-view="'+abas[j].key+'"]');
    if(alvo) alvo.focus();
  });
  window.addEventListener("scroll", function(){
    if(rafScroll) return;
    rafScroll = window.requestAnimationFrame(function(){ rafScroll = 0; atualizarScroll(); });
  }, {passive:true});
  window.addEventListener("resize", function(){ medirNav(); atualizarScroll(); });
  // se a pessoa rolar por conta própria logo depois de clicar numa seção do índice, a marcação volta a acompanhar a rolagem
  ["wheel","touchstart","keydown"].forEach(function(ev){ window.addEventListener(ev, function(){ calSpyTrava = false; }, {passive:true}); });
  document.getElementById("repBusca").addEventListener("input", function(e){ repBusca = e.target.value; renderRepGrid(); });
  document.getElementById("pontoBusca").addEventListener("input", function(e){ pontoBusca = e.target.value; renderPontos(); });

  document.addEventListener("change", function(e){ if(e.target.dataset && e.target.dataset.pedidoRep) pedidoEscolha[e.target.dataset.pedidoRep] = e.target.value; });
  document.addEventListener("change", function(e){
    if(e.target.classList.contains("dim-data-input")){ setDimDate(e.target.value); return; }
    if(e.target.classList.contains("task-rep-toggle")){
      toggleTaskRep(e.target.dataset.task, e.target.dataset.rep);
    }
  });

  function setDimDate(iso){
    if(!iso) return;
    dimDate = iso;
    dimFollow = (iso===todayISO());
    folgasMes = iso.slice(0,7); // o painel é um só: mudar a data de referência leva o calendário para o mês dela
    renderDim();
    renderTasks();
    renderFolgas(); // redesenha o calendário e a lista de agendamentos do mês
  }
  // (botões ‹ › Hoje e o campo de data existem no Calendário e no Dimensionamento: tratados por data-act / classe)
  document.getElementById("dimFiltro").addEventListener("change", function(e){ dimFiltro = e.target.value; renderTasks(); });
  document.getElementById("escalaModo").addEventListener("change", function(e){
    var modo = e.target.value==="trabalho" ? "trabalho" : "folga";
    // a escala é a mesma para os dois times: na guia unificada a escolha vale para os dois
    TIMES.forEach(function(t){
      if(!modoUnificado && t.key!==timeAtual) return;
      (root.times[t.key] || (root.times[t.key] = novoEstado())).escalaModo = modo;
    });
    atualizarEstadoAtivo();
    scheduleSave();
    renderAll();
  });
  ["repStatus","repAfastInicio","repAfastDias","repClasse","repCategoria"].forEach(function(id){
    document.getElementById(id).addEventListener("input", updatePeriodUI);
    document.getElementById(id).addEventListener("change", updatePeriodUI);
  });

  document.getElementById("taskNome").addEventListener("input", syncTaskAreaLock);
  document.getElementById("repSaveBtn").addEventListener("click", saveRep);
  document.getElementById("repCancelBtn").addEventListener("click", resetRepForm);
  document.getElementById("taskSaveBtn").addEventListener("click", saveTask);
  document.getElementById("taskCancelBtn").addEventListener("click", resetTaskForm);
  document.getElementById("pontoSaveBtn").addEventListener("click", savePonto);
  document.getElementById("pontoCancelBtn").addEventListener("click", resetPontoForm);
  document.getElementById("lostSaveBtn").addEventListener("click", saveLost);
  document.getElementById("lostCancelBtn").addEventListener("click", resetLostForm);

  ["folgaTipo","folgaRep","folgaData","folgaDataFim","folgaTreinoIni","folgaTreinoFim","folgaTrabalha","folgaFolgaEm","folgaFeriasIni","folgaFeriasDias","folgaObs"].forEach(function(id){
    document.getElementById(id).addEventListener("input", function(){ folgaTocado = true; folgaFormMudou(); });
    document.getElementById(id).addEventListener("change", function(){ folgaTocado = true; folgaFormMudou(); });
  });
  document.getElementById("folgaSaveBtn").addEventListener("click", saveFolga);
  document.getElementById("folgaCancelBtn").addEventListener("click", resetFolgaForm);
  function setFolgasMes(ym){ if(/^\d{4}-\d{2}$/.test(ym)){ folgasMes = ym; renderFolgas(); } }
  document.getElementById("folgasPrev").addEventListener("click", function(){ setFolgasMes(addMeses(folgasMes || todayISO().slice(0,7), -1)); });
  document.getElementById("folgasNext").addEventListener("click", function(){ setFolgasMes(addMeses(folgasMes || todayISO().slice(0,7), 1)); });
  document.getElementById("folgasHoje").addEventListener("click", function(){ setFolgasMes(todayISO().slice(0,7)); });
  document.getElementById("folgasMesInput").addEventListener("change", function(e){ setFolgasMes(e.target.value); });
  document.getElementById("folgaFiltroRep").addEventListener("change", function(e){ folgaFiltroRep = e.target.value; renderFolgas(); });

  document.getElementById("pontoCategoria").addEventListener("change", function(){
    renderPontoRepsChecklist(editing.ponto ? getCheckedPontoReps() : []);
  });

  document.getElementById("teamNameInput").addEventListener("input", function(e){
    if(modoUnificado) return;
    state.teamName = e.target.value;
    renderTeamCard();
    scheduleSave();
  });

  // ---------- init ----------
  dimDate = todayISO();
  Array.prototype.forEach.call(document.querySelectorAll(".view"), function(v){
    v.id = "view-"+v.dataset.view;
    v.setAttribute("role", "tabpanel");
    v.setAttribute("aria-labelledby", "tab-"+v.dataset.view);
  });
  buildNav();
  buildTimeSel();
  showView(VIEWS[0].key);
  document.getElementById("repAdmissao").addEventListener("input", atualizarHVFormulario);
  document.getElementById("repAdmissao").addEventListener("change", atualizarHVFormulario);
  resetRepForm();
  resetTaskForm();
  resetPontoForm();
  resetLostForm();
  document.getElementById("formsTurnoToggle").addEventListener("click", function(){
    var panel = document.getElementById("formsTurnoConfig");
    panel.hidden = !panel.hidden;
    this.setAttribute("aria-expanded", String(!panel.hidden));
    if(!panel.hidden) document.getElementById("formsTurnoLink").focus();
  });
  document.getElementById("formsSheetSave").addEventListener("click", salvarFormsSheet);
  document.getElementById("formsReadNow").addEventListener("click", function(){formsLerTodos(false);});
  document.getElementById("formsSheetRead").addEventListener("click", function(){formsAtualizarDaPlanilha(false);});
  document.getElementById("formsTurnoSave").addEventListener("click", salvarFormsTurno);
  resetFolgaForm();
  aplicarForms();
  if(document.fonts && document.fonts.ready) document.fonts.ready.then(medirNav);
  tickClock();
  setInterval(tickClock, 1000);
  document.getElementById("turnoSel").addEventListener("change", function(e){ trocarTurnoPelaTela(e.target.value); });
  document.getElementById("loginForm").addEventListener("submit", function(e){ e.preventDefault(); entrarPainel(document.getElementById("loginLdap").value); });
  document.getElementById("loginLdap").addEventListener("input", function(){
    var admin = (window.PAINEL_ADMINS || []).map(ldapNorm).indexOf(ldapNorm(this.value)) >= 0;
    document.getElementById("loginSenhaWrap").style.display = admin ? "" : "none";
    if(!admin) document.getElementById("loginSenha").value = "";
  });
  iniciarAcesso();
  setInterval(function(){ if(sessao && !(sessao.ate > Date.now())) sairDoPainel(); }, 30000); // 1 hora depois da entrada, pede o LDAP de novo
  loadAndRender();

})();