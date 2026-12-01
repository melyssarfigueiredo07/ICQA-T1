// Cole no console do navegador (F12 > Console) com a página do Grid aberta.
// Escolhe um .zip e envia como nova versão do documento informado.
(() => {
  const bruto = prompt('ID do documento no Grid (26 caracteres):', '01M32FJN749JESZP7A0YTSZKRT') || '';
  const m = bruto.match(/[0-9A-Z]{26}/);
  if (!m) { console.log('ID inválido'); return; }
  const docId = m[0];

  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.zip';
  inp.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:#ff0;padding:8px';
  document.body.prepend(inp);

  inp.onchange = async () => {
    const arq = inp.files[0];
    inp.remove();
    if (!arq) { console.log('Nenhum arquivo escolhido.'); return; }
    if (!/\.zip$/i.test(arq.name)) { console.log('Escolha um arquivo .zip'); return; }
    if (!confirm('Enviar "' + arq.name + '" como nova versão do documento ' + docId + '?\nA versão anterior continua no histórico.')) {
      console.log('Envio cancelado.');
      return;
    }
    const fd = new FormData();
    fd.append('file', arq);
    try {
      const r = await fetch('/api/v1/documents/' + docId + '/versions', {method: 'POST', body: fd, credentials: 'include'});
      console.log('STATUS', r.status, await r.text());
    } catch (e) {
      console.log('Falha no envio:', e);
    }
  };
  inp.click();
})();
