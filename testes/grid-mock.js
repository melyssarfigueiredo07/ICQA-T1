// Mock do endpoint de estado do Grid (contrato de html_sdk.md):
//   GET /state -> {state, updated_at}
//   PUT /state {state, if_updated_at} -> 200 {state, updated_at} | 409 {error:'state_conflict', current_updated_at}
const http = require('http');
let doc = {state: {}};
let seq = 0;
let updated = null;
const iso = n => new Date(Date.UTC(2026, 10, 16, 12, 0, 0) + n * 1000).toISOString();
let puts = 0, conflicts = 0;

http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');
  if(req.method === 'OPTIONS'){ res.statusCode = 204; return res.end(); }
  if(req.url === '/_stats'){ return res.end(JSON.stringify({puts, conflicts})); }
  if(req.method === 'GET'){ return res.end(JSON.stringify({state: doc.state, updated_at: updated})); }
  if(req.method === 'PUT'){
    let b = '';
    req.on('data', c => b += c);
    req.on('end', () => {
      const body = JSON.parse(b);
      puts++;
      if(body.if_updated_at && body.if_updated_at !== updated){
        conflicts++;
        res.statusCode = 409;
        return res.end(JSON.stringify({error: 'state_conflict', current_updated_at: updated}));
      }
      doc = {state: body.state};
      seq++;
      updated = iso(seq);
      res.end(JSON.stringify({state: doc.state, updated_at: updated}));
    });
    return;
  }
  res.statusCode = 404;
  res.end('{}');
}).listen(8787, () => console.log('grid mock on 8787'));
