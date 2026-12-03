// Simula /api/v1/me no navegador de teste: o app identifica quem está usando pelo login devolvido aqui.
// login = null simula o Grid sem identificação (resposta 401). Devolve o texto de um script para addInitScript.
function scriptIdentidade(login) {
  return `(() => {
    const real = window.fetch.bind(window);
    const eu = ${JSON.stringify(login)};
    window.fetch = (url, opts) => {
      if (String(url).indexOf('/api/v1/me') >= 0) {
        if (!eu) return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401, headers: { 'Content-Type': 'application/json' } }));
        return Promise.resolve(new Response(JSON.stringify({ caller_id: eu, ldap: eu, is_public: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      return real(url, opts);
    };
  })();`;
}
module.exports = { scriptIdentidade };
