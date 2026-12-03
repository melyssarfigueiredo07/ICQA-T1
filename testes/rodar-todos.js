// Roda as suítes de teste do Controle de RQ, uma por vez, cada uma com o mock do Grid zerado.
// Uso:
//   node testes/rodar-todos.js                    # todas as suítes
//   node testes/rodar-todos.js test-skus.js       # só as indicadas
// Pré-requisitos: Node.js, `npm install` e `npx playwright install chromium`.
// Opcional: CHROME_PATH (um Chromium já instalado) e APP (outro endereço do app).
// A suíte test-v8 também precisa de Python 3 e do LibreOffice (comando soffice).
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const SUITES = [
  'test-limpar.js',
  'test-notif.js',
  'test-sem-reingresso.js',
  'test-skus.js',
  'test-google.js',
  'test-permissoes.js',
  'test-reingresso.js',
  'test-v7.js',
  'test-v8.js',
  'sync-v2.js',
];
const PORTA_MOCK = 8787;
const MOCK = path.join(__dirname, 'grid-mock.js');

// sobe o mock do Grid e espera ele responder; "saiu" resolve quando o processo termina
function subirMock() {
  const p = spawn(process.execPath, [MOCK], { stdio: 'ignore' });
  const saiu = new Promise(resolve => p.on('exit', resolve));
  const pronto = new Promise((resolve, reject) => {
    let tentativas = 0;
    const tentar = () => {
      http.get(`http://127.0.0.1:${PORTA_MOCK}/_stats`, res => { res.resume(); resolve(); })
        .on('error', () => {
          tentativas += 1;
          if (tentativas > 100) reject(new Error(`o mock do Grid não subiu na porta ${PORTA_MOCK}`));
          else setTimeout(tentar, 100);
        });
    };
    tentar();
  });
  return { p, saiu, pronto };
}

// derruba o mock e espera o processo terminar, para a porta ficar livre na suíte seguinte
async function pararMock(mock) {
  mock.p.kill();
  await mock.saiu;
}

// roda uma suíte, mostra a saída e guarda o texto inteiro para o resumo
function rodarSuite(nome) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(__dirname, nome)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let saida = '';
    p.stdout.on('data', d => { saida += d; process.stdout.write(d); });
    p.stderr.on('data', d => { saida += d; process.stderr.write(d); });
    p.on('close', codigo => resolve({ nome, codigo, saida }));
  });
}

// a última linha "N/N checks passaram" e a quantidade de linhas FAIL
function resumir(r) {
  const linhas = r.saida.split('\n');
  const resumo = [...linhas].reverse().find(l => /checks passaram/.test(l))
    || 'sem linha de resumo (a suíte quebrou antes do fim)';
  return { nome: r.nome, ok: r.codigo === 0, resumo: resumo.trim(), falhas: linhas.filter(l => /^FAIL/.test(l)).length };
}

(async () => {
  const pedidas = process.argv.slice(2);
  const desconhecidas = pedidas.filter(s => !SUITES.includes(s));
  if (desconhecidas.length) {
    console.error('Suíte desconhecida: ' + desconhecidas.join(', '));
    console.error('Suítes disponíveis: ' + SUITES.join(', '));
    process.exit(2);
  }
  const escolhidas = pedidas.length ? SUITES.filter(s => pedidas.includes(s)) : SUITES;

  const resultados = [];
  for (const nome of escolhidas) {
    const mock = subirMock();
    try {
      await mock.pronto;
      resultados.push(resumir(await rodarSuite(nome)));
    } finally {
      await pararMock(mock);
    }
  }

  console.log('\n=== resumo ===');
  for (const r of resultados) {
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.nome}: ${r.resumo}`);
  }
  process.exit(resultados.every(r => r.ok) ? 0 : 1);
})().catch(e => {
  console.error('ERRO no runner: ' + e.message);
  process.exit(1);
});
