'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Workspace } = require('./src/workspace');
const { ROLES, ROLE_DOCS, launchPrompt, scaffold } = require('./src/templates');
const store = require('./src/store');

const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_BODY = 1024 * 1024;
const MAX_VIEW = 512 * 1024;

const expandHome = (p) => (p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

function createApp({ interval = 500 } = {}) {
  let ws = null;
  const clients = new Set();

  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const broadcast = (event, data) => { for (const c of clients) send(c, event, data); };

  function meta() {
    const s = store.load();
    return { roles: ROLES, recent: s.recent, last: s.last, home: os.homedir() };
  }

  function snapshot() {
    return { ...meta(), workspace: ws ? ws.snapshot() : null };
  }

  function openWorkspace(root) {
    if (ws) ws.stop();
    ws = new Workspace(root, { interval });
    ws.start();
    ws.on('activity', (ev) => broadcast('activity', ev));
    broadcast('snapshot', snapshot());
  }

  function json(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
        catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
      });
      req.on('error', reject);
    });
  }

  // This server can write files, so only answer requests that really come from a local page.
  function isLocalRequest(req) {
    const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (!LOCAL_HOSTS.has(host)) return false;
    const origin = req.headers.origin;
    if (origin) {
      try {
        const h = new URL(origin).hostname;
        if (!LOCAL_HOSTS.has(h) && !LOCAL_HOSTS.has(`[${h}]`)) return false;
      } catch { return false; }
    }
    return true;
  }

  function serveStatic(req, res, pathname) {
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const abs = path.join(PUBLIC, rel);
    if (!abs.startsWith(PUBLIC + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      res.writeHead(404); res.end('Not found'); return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(abs).pipe(res);
  }

  // Resolve a workspace-relative path, refusing anything that escapes the workspace.
  function safeResolve(rel) {
    if (!ws || typeof rel !== 'string' || !rel) return null;
    const abs = path.resolve(ws.root, rel);
    if (abs !== ws.root && !abs.startsWith(ws.root + path.sep)) return null;
    try {
      const real = fs.realpathSync(abs);
      const realRoot = fs.realpathSync(ws.root);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
      return real;
    } catch { return null; }
  }

  async function handleApi(req, res, url) {
    const { pathname } = url;

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 1500\n\n');
      clients.add(res);
      send(res, 'snapshot', snapshot());
      const beat = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => { clearInterval(beat); clients.delete(res); });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/state') return json(res, 200, snapshot());

    if (req.method === 'GET' && pathname === '/api/prompts') {
      if (!ws) return json(res, 409, { error: 'No workspace open' });
      return json(res, 200, ROLES.map((r) => {
        let doc = ROLE_DOCS[r.id];
        try { doc = fs.readFileSync(path.join(ws.root, 'roles', `${r.id}.md`), 'utf8'); } catch { /* use default */ }
        return { role: r.id, title: r.title, prompt: launchPrompt(r.id, ws.root), doc };
      }));
    }

    if (req.method === 'GET' && pathname === '/api/file') {
      const abs = safeResolve(url.searchParams.get('path'));
      if (!abs) return json(res, 404, { error: 'File not found' });
      const st = fs.statSync(abs);
      if (!st.isFile()) return json(res, 400, { error: 'Not a file' });
      const rel = url.searchParams.get('path');
      const last = ws.lastDiffFor(rel.split(path.sep).join('/'));
      const out = { path: rel, size: st.size, mtime: Math.round(st.mtimeMs), binary: false, truncated: false, text: '', lastChange: last ? { kind: last.kind, ts: last.ts, diff: last.diff } : null };
      const fd = fs.openSync(abs, 'r');
      try {
        const len = Math.min(st.size, MAX_VIEW);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, 0);
        if (buf.subarray(0, 2000).includes(0)) out.binary = true;
        else { out.text = buf.toString('utf8'); out.truncated = st.size > MAX_VIEW; }
      } finally { fs.closeSync(fd); }
      return json(res, 200, out);
    }

    if (req.method === 'POST' && pathname === '/api/workspace') {
      const b = await readBody(req);
      const folder = typeof b.folder === 'string' ? b.folder.trim() : '';
      if (!folder) return json(res, 400, { error: 'Pick a folder for the workspace.' });
      const root = path.resolve(expandHome(folder));
      if (root === path.parse(root).root || root === os.homedir()) {
        return json(res, 400, { error: 'Use a dedicated folder (not your home folder or the drive root).' });
      }
      if (fs.existsSync(root) && !fs.statSync(root).isDirectory()) return json(res, 400, { error: 'That path is a file, not a folder.' });
      try {
        scaffold(root, { name: b.name, brief: b.brief });
      } catch (e) {
        return json(res, 400, { error: `Could not create the folder: ${e.message}` });
      }
      store.remember(root);
      openWorkspace(root);
      return json(res, 200, snapshot());
    }

    if (req.method === 'POST' && pathname === '/api/message') {
      if (!ws) return json(res, 409, { error: 'No workspace open' });
      const b = await readBody(req);
      if (typeof b.body !== 'string' || !b.body.trim()) return json(res, 400, { error: 'Write a message first.' });
      const valid = new Set([...ROLES.map((r) => r.id), 'all']);
      const to = (Array.isArray(b.to) ? b.to : [b.to || 'all']).filter((t) => valid.has(t));
      const name = ws.sendHuman({ to: to.length ? to : ['all'], body: b.body, type: b.type === 'question' ? 'question' : 'update' });
      return json(res, 200, { ok: true, name });
    }

    if (req.method === 'POST' && pathname === '/api/reopen') {
      if (!ws) return json(res, 409, { error: 'No workspace open' });
      ws.reopen();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/close') {
      if (ws) { ws.stop(); ws = null; }
      broadcast('snapshot', snapshot());
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { error: 'Unknown endpoint' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!isLocalRequest(req)) { res.writeHead(403); res.end('Forbidden'); return; }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
      return serveStatic(req, res, url.pathname);
    } catch (e) {
      if (!res.headersSent) json(res, e.status || 500, { error: e.message || 'Server error' });
      else res.end();
    }
  });

  const close = () => new Promise((resolve) => {
    if (ws) ws.stop();
    for (const c of clients) c.end();
    server.close(() => resolve());
    server.closeAllConnections?.();
  });

  // Reopen the last workspace if it still exists.
  const last = store.load().last;
  if (last && fs.existsSync(last)) { try { openWorkspace(last); } catch { /* start empty */ } }

  return { server, close, getWorkspace: () => ws };
}

function listen(server, port, tries = 10) {
  return new Promise((resolve, reject) => {
    const attempt = (p, left) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        if (err.code === 'EADDRINUSE' && left > 0 && p !== 0) attempt(p + 1, left - 1);
        else reject(err);
      };
      const onListening = () => { server.removeListener('error', onError); resolve(server.address().port); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(p, '127.0.0.1');
    };
    attempt(port, tries);
  });
}

if (require.main === module) {
  const app = createApp();
  const want = Number(process.env.PORT) || 4317;
  listen(app.server, want).then((port) => {
    console.log(`\n  ClaudeLink is running:  http://localhost:${port}\n`);
  }).catch((e) => { console.error(`Could not start: ${e.message}`); process.exit(1); });
  const bye = () => app.close().then(() => process.exit(0));
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}

module.exports = { createApp, listen };
