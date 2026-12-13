'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.CLAUDELINK_STATE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cl-state-')), 'state.json');
const { Workspace, parseMessage, parseFrontMatter } = require('../src/workspace');
const { scaffold, launchPrompt } = require('../src/templates');
const { lineDiff } = require('../src/diff');
const { createApp, listen } = require('../server');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cl-ws-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(20); }
  throw new Error('timed out');
}

test('lineDiff counts and context', () => {
  const d = lineDiff('a\nb\nc\nd\ne\nf\ng\nh\n', 'a\nb\nc\nX\ne\nf\ng\nh\ni\n');
  assert.equal(d.added, 2);
  assert.equal(d.removed, 1);
  assert.ok(d.lines.some((l) => l.t === '+' && l.l === 'X'));
  assert.ok(d.lines.some((l) => l.t === '-' && l.l === 'd'));
});

test('message parsing: front matter, filename fallback, comments', () => {
  const stat = { mtimeMs: 1000 };
  const ts = Date.now();
  const m = parseMessage('link/messages/x.md', `from: Planner\nto: creator, runner   # who\ntype: task\n---\nDo it\n`, stat);
  assert.equal(m.from, 'planner');
  assert.deepEqual(m.to, ['creator', 'runner']);
  assert.equal(m.type, 'task');
  assert.equal(m.body, 'Do it');
  const f = parseMessage(`link/messages/${ts}-runner-to-all.md`, 'just text', stat);
  assert.equal(f.from, 'runner');
  assert.deepEqual(f.to, ['all']);
  assert.equal(f.ts, ts);
  assert.equal(f.body, 'just text');
  assert.equal(parseFrontMatter('---\nstate: working\n---\nhi').fm.state, 'working');
});

test('workspace detects created / modified / deleted files and messages', async () => {
  const root = tmp();
  scaffold(root, { name: 'T', brief: 'Make a thing' });
  const ws = new Workspace(root, { interval: 30 }).start();
  const seen = [];
  ws.on('activity', (e) => seen.push(e));
  try {
    assert.match(ws.brief, /Make a thing/);
    fs.writeFileSync(path.join(root, 'output', 'a.txt'), 'one\ntwo\n');
    const created = await waitFor(() => seen.find((e) => e.path === 'output/a.txt' && e.kind === 'created'));
    assert.equal(created.role, 'creator');
    assert.equal(created.added, 2);

    fs.writeFileSync(path.join(root, 'output', 'a.txt'), 'one\nTWO\nthree\n');
    const mod = await waitFor(() => seen.find((e) => e.path === 'output/a.txt' && e.kind === 'modified'));
    assert.equal(mod.added, 2);
    assert.equal(mod.removed, 1);

    fs.writeFileSync(path.join(root, 'link', 'status', 'runner.md'), 'state: working\ndoing: testing\n');
    await waitFor(() => ws.statuses.runner && ws.statuses.runner.doing === 'testing');

    execSay(root, ['planner', 'creator', 'task', 'Build output/a.txt']);
    const msgEv = await waitFor(() => seen.find((e) => e.message && e.message.from === 'planner'));
    assert.deepEqual(msgEv.message.to, ['creator']);
    assert.equal(msgEv.message.type, 'task');
    assert.equal(msgEv.role, 'planner');

    fs.writeFileSync(path.join(root, 'link', 'DONE'), 'finished');
    await waitFor(() => ws.done);
    fs.rmSync(path.join(root, 'link', 'DONE'));
    await waitFor(() => !ws.done);

    fs.rmSync(path.join(root, 'output', 'a.txt'));
    await waitFor(() => seen.find((e) => e.path === 'output/a.txt' && e.kind === 'deleted'));

    const snap = ws.snapshot();
    assert.ok(snap.lastActivity.creator && snap.lastActivity.planner && snap.lastActivity.runner);
    assert.equal(snap.messages.length, 1);
  } finally { ws.stop(); }
});

function execSay(root, args) {
  const r = require('child_process').spawnSync(path.join(root, 'link', 'say.sh'), args, { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

test('say.sh writes a parseable message with comma lists', () => {
  const root = tmp();
  scaffold(root, { name: 'T', brief: 'x' });
  execSay(root, ['creator', 'runner,planner', 'update', 'multi\nline']);
  const dir = path.join(root, 'link', 'messages');
  const [file] = fs.readdirSync(dir);
  assert.match(file, /^\d{13}-creator-to-runner\+planner\.md$/);
  const m = parseMessage(`link/messages/${file}`, fs.readFileSync(path.join(dir, file), 'utf8'), { mtimeMs: 0 });
  assert.deepEqual(m.to, ['runner', 'planner']);
  assert.equal(m.body, 'multi\nline');
});

test('scaffold keeps existing files and launch prompts name the folder', () => {
  const root = tmp();
  scaffold(root, { name: 'T', brief: 'first' });
  fs.writeFileSync(path.join(root, 'PROTOCOL.md'), 'custom');
  scaffold(root, { name: 'T', brief: 'second' });
  assert.equal(fs.readFileSync(path.join(root, 'PROTOCOL.md'), 'utf8'), 'custom');
  assert.match(fs.readFileSync(path.join(root, 'BRIEF.md'), 'utf8'), /second/);
  assert.ok(launchPrompt('runner', root).includes(root));
  assert.match(launchPrompt('runner', root), /RUNNER/);
});

function request(port, { method = 'GET', url, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test('http API: workspace, message, file view, path safety, host check', async () => {
  const app = createApp({ interval: 30 });
  const port = await listen(app.server, 0);
  const root = path.join(tmp(), 'proj');
  try {
    let r = await request(port, { url: '/api/state' });
    assert.equal(JSON.parse(r.body).workspace, null);

    r = await request(port, { method: 'POST', url: '/api/workspace', body: { folder: root, name: 'P', brief: 'Build X' } });
    assert.equal(r.status, 200);
    const snap = JSON.parse(r.body);
    assert.equal(snap.workspace.root, root);
    assert.ok(fs.existsSync(path.join(root, 'link', 'say.sh')));

    r = await request(port, { method: 'POST', url: '/api/message', body: { to: ['planner'], body: 'hello team' } });
    assert.equal(r.status, 200);
    await waitFor(() => app.getWorkspace().snapshot().messages.length === 1);

    r = await request(port, { url: '/api/file?path=BRIEF.md' });
    assert.match(JSON.parse(r.body).text, /Build X/);
    r = await request(port, { url: '/api/file?path=' + encodeURIComponent('../../etc/passwd') });
    assert.equal(r.status, 404);
    r = await request(port, { url: '/api/file?path=' + encodeURIComponent('/etc/passwd') });
    assert.equal(r.status, 404);

    r = await request(port, { url: '/api/prompts' });
    assert.equal(JSON.parse(r.body).length, 3);

    r = await request(port, { url: '/api/state', headers: { Host: 'evil.example.com' } });
    assert.equal(r.status, 403);
    r = await request(port, { method: 'POST', url: '/api/message', headers: { Origin: 'https://evil.example.com' }, body: { body: 'x' } });
    assert.equal(r.status, 403);

    r = await request(port, { method: 'POST', url: '/api/workspace', body: { folder: os.homedir() } });
    assert.equal(r.status, 400);
  } finally { await app.close(); }
});
