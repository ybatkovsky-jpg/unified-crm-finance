import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
const S = 'D:/CLAUDE/Project/unified-crm-finance/.session/rel04';
const CERT = path.join(S, 'certs');
const key = fs.readFileSync(path.join(CERT, 'key.pem'));
const cert = fs.readFileSync(path.join(CERT, 'cert.pem'));
const BACKEND = { host: '127.0.0.1', port: Number(process.env.BACKEND_PORT || 3018) };
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
const HTTP_PORT = Number(process.env.HTTP_PORT || 3080);
const PUBLIC_HOST = process.env.PUBLIC_HOST || 'localhost:3443';
const normIp = (ip) => (ip && ip.startsWith('::ffff:')) ? ip.slice(7) : (ip || '');
function handler(req, res) {
  const headers = { ...req.headers };
  for (const h of ['host','forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','x-forwarded-port','x-real-ip']) delete headers[h];
  const ip = normIp(req.socket.remoteAddress);
  headers['x-real-ip'] = ip;
  headers['x-forwarded-for'] = ip;
  headers['x-forwarded-proto'] = 'https';
  headers['x-forwarded-host'] = PUBLIC_HOST;
  headers['x-forwarded-port'] = '443';
  headers['host'] = PUBLIC_HOST;
  const p = http.request({ host: BACKEND.host, port: BACKEND.port, method: req.method, path: req.url, headers }, (pr) => {
    const rh = { ...pr.headers };
    rh['strict-transport-security'] = 'max-age=300';
    res.writeHead(pr.statusCode || 502, rh);
    pr.pipe(res);
  });
  p.on('error', () => { try { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('bad gateway'); } catch {} });
  req.pipe(p);
}
for (const addr of ['127.0.0.1', '127.0.0.2']) {
  https.createServer({ key, cert }, handler).listen(HTTPS_PORT, addr, () => console.log('HTTPS proxy on ' + addr + ':' + HTTPS_PORT));
}
http.createServer((req, res) => { res.writeHead(308, { location: 'https://' + PUBLIC_HOST + req.url }); res.end(); }).listen(HTTP_PORT, '127.0.0.1', () => console.log('HTTP redirect on 127.0.0.1:' + HTTP_PORT));
