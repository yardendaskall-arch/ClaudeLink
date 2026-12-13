'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { lineDiff, createdPreview } = require('./diff');

const IGNORE_DIRS = new Set(['node_modules', '__pycache__', 'venv', '.venv']);
const MAX_FILES = 5000;
const MAX_DEPTH = 10;
const KEEP_TEXT = 256 * 1024; // keep content of text files up to this size for diffing
const MAX_EVENTS = 600;
const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.pdf', '.zip', '.gz', '.tar', '.tgz',
  '.mp3', '.mp4', '.mov', '.wav', '.woff', '.woff2', '.ttf', '.otf', '.so', '.dylib', '.exe', '.bin', '.wasm',
]);

const posix = (p) => p.split(path.sep).join('/');

// ---------- scanning ----------

function scanTree(root) {
  const out = new Map();
  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH || out.size >= MAX_FILES) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!IGNORE_DIRS.has(e.name)) walk(abs, depth + 1);
      } else if (e.isFile()) {
        let st;
        try { st = fs.statSync(abs); } catch { continue; }
        out.set(posix(path.relative(root, abs)), { mtimeMs: st.mtimeMs, size: st.size });
        if (out.size >= MAX_FILES) return;
      }
    }
  };
  walk(root, 0);
  return out;
}

function readText(abs, size) {
  if (BINARY_EXT.has(path.extname(abs).toLowerCase())) return null;
  if (size > KEEP_TEXT) return null;
  try {
    const buf = fs.readFileSync(abs);
    if (buf.subarray(0, 2000).includes(0)) return null;
    return buf.toString('utf8');
  } catch { return null; }
}

// ---------- attribution & parsing ----------

function attributePath(rel) {
  if (rel === 'PLAN.md' || rel.startsWith('plan/')) return 'planner';
  if (rel.startsWith('output/')) return 'creator';
  if (rel.startsWith('runs/')) return 'runner';
  const notes = rel.match(/^notes\/([a-z]+)\//);
  if (notes) return notes[1];
  const status = rel.match(/^link\/status\/([^/]+)\.md$/);
  if (status) return status[1];
  if (rel === 'BRIEF.md') return 'human';
  if (rel === 'link/DONE') return 'planner';
  return null;
}

const isMessagePath = (rel) => /^link\/messages\/[^/]+$/.test(rel);
const isStatusPath = (rel) => /^link\/status\/[^/]+\.md$/.test(rel);

function parseFrontMatter(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const fm = {};
  let i = 0;
  if (lines[0] && /^---\s*$/.test(lines[0])) i = 1;
  for (; i < lines.length; i++) {
    const m = lines[i].match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
    if (!m) break;
    fm[m[1].toLowerCase()] = m[2].replace(/\s{2,}#.*$/, '').trim();
  }
  let bodyStart = i;
  if (lines[bodyStart] !== undefined && /^---\s*$/.test(lines[bodyStart])) bodyStart++;
  return { fm, body: lines.slice(bodyStart).join('\n').trim() };
}

function parseRoleList(v) {
  if (!v) return [];
  return v.split(/[,+&\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function parseMessage(rel, text, stat) {
  const name = path.posix.basename(rel);
  const { fm, body } = parseFrontMatter(text);
  const fn = name.match(/^(\d{10,13})[-_]([A-Za-z]+)-to-(.+?)(?:\.\w+)?$/);
  const from = (fm.from || (fn && fn[2]) || 'unknown').toLowerCase();
  let to = parseRoleList(fm.to);
  if (!to.length && fn) to = parseRoleList(fn[3]);
  if (!to.length) to = ['all'];
  let ts = null;
  if (fn) {
    const n = Number(fn[1]);
    ts = fn[1].length === 10 ? n * 1000 : n;
    if (Math.abs(ts - Date.now()) > 3 * 86400 * 1000) ts = null; // implausible, use file time
  }
  if (ts === null) ts = Math.round(stat.mtimeMs);
  return {
    id: name,
    path: rel,
    ts,
    from,
    to,
    type: (fm.type || 'update').toLowerCase(),
    re: fm.re || null,
    body,
  };
}

function parseStatus(rel, text, stat) {
  const role = rel.match(/^link\/status\/([^/]+)\.md$/)[1];
  const { fm, body } = parseFrontMatter(text);
  return {
    role,
    state: (fm.state || '').toLowerCase() || null,
    doing: fm.doing || (fm.state ? '' : body.split('\n')[0] || ''),
    seen: fm.seen || null,
    mtime: Math.round(stat.mtimeMs),
  };
}

const byTime = (a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1);

// ---------- the workspace ----------

class Workspace extends EventEmitter {
  constructor(root, { interval = 500 } = {}) {
    super();
    this.root = root;
    this.interval = interval;
    this.known = new Map(); // rel -> {mtimeMs, size, text, lastEvent}
    this.pending = new Map(); // rel -> {mtimeMs, size}  (waiting for the file to settle)
    this.messages = new Map(); // rel -> message
    this.statuses = {}; // role -> status
    this.lastActivity = {}; // role -> ts
    this.events = [];
    this.seq = 0;
    this.done = null;
    this.brief = '';
    this.timer = null;
  }

  abs(rel) { return path.join(this.root, ...rel.split('/')); }

  start() {
    const tree = scanTree(this.root);
    for (const [rel, st] of tree) {
      const text = readText(this.abs(rel), st.size);
      this.known.set(rel, { mtimeMs: st.mtimeMs, size: st.size, text, lastEvent: null });
      this.ingest(rel, text, st, null);
      const role = isMessagePath(rel) && this.messages.get(rel) ? this.messages.get(rel).from : attributePath(rel);
      if (role) this.lastActivity[role] = Math.max(this.lastActivity[role] || 0, Math.round(st.mtimeMs));
    }
    this.timer = setInterval(() => this.poll(), this.interval);
    this.timer.unref?.();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // Update the derived views (messages, statuses, DONE, BRIEF) from a file's content.
  ingest(rel, text, st, ev) {
    if (text == null) return;
    if (isMessagePath(rel)) {
      const msg = parseMessage(rel, text, st);
      this.messages.set(rel, msg);
      if (ev) ev.message = msg;
    } else if (isStatusPath(rel)) {
      const s = parseStatus(rel, text, st);
      this.statuses[s.role] = s;
      if (ev) ev.status = s;
    } else if (rel === 'link/DONE') {
      this.done = { ts: Math.round(st.mtimeMs), text: text.trim() };
      if (ev) ev.done = this.done;
    } else if (rel === 'BRIEF.md') {
      this.brief = text;
      if (ev) ev.brief = text;
    }
  }

  poll() {
    let cur;
    try { cur = scanTree(this.root); } catch { return; }
    for (const [rel, st] of cur) {
      const k = this.known.get(rel);
      if (k && k.mtimeMs === st.mtimeMs && k.size === st.size) { this.pending.delete(rel); continue; }
      const p = this.pending.get(rel);
      // Only report once the file has stopped changing for one poll, so we never read half a write.
      if (!p || p.mtimeMs !== st.mtimeMs || p.size !== st.size) {
        this.pending.set(rel, { mtimeMs: st.mtimeMs, size: st.size });
        continue;
      }
      this.pending.delete(rel);
      this.commit(rel, st, k ? 'modified' : 'created');
    }
    for (const rel of [...this.known.keys()]) {
      if (!cur.has(rel)) { this.pending.delete(rel); this.commitDelete(rel); }
    }
    for (const rel of [...this.pending.keys()]) if (!cur.has(rel)) this.pending.delete(rel);
  }

  commit(rel, st, kind) {
    const text = readText(this.abs(rel), st.size);
    const prev = this.known.get(rel);
    let diff = null;
    if (text != null) {
      if (kind === 'created' || !prev || prev.text == null) diff = createdPreview(text);
      else diff = lineDiff(prev.text, text);
    }
    const ev = {
      id: ++this.seq,
      ts: Date.now(),
      kind,
      path: rel,
      size: st.size,
      isText: text != null,
      added: diff ? diff.added : 0,
      removed: diff ? diff.removed : 0,
      diff,
      role: attributePath(rel),
    };
    this.ingest(rel, text, st, ev);
    if (ev.message) ev.role = ev.message.from;
    this.known.set(rel, { mtimeMs: st.mtimeMs, size: st.size, text, lastEvent: ev.id });
    this.record(ev);
  }

  commitDelete(rel) {
    const prev = this.known.get(rel);
    this.known.delete(rel);
    const ev = {
      id: ++this.seq, ts: Date.now(), kind: 'deleted', path: rel,
      size: prev ? prev.size : 0, isText: !!(prev && prev.text != null),
      added: 0, removed: prev && prev.text ? prev.text.split('\n').length : 0,
      diff: null, role: attributePath(rel),
    };
    if (isMessagePath(rel)) {
      const m = this.messages.get(rel);
      this.messages.delete(rel);
      ev.message = { id: path.posix.basename(rel), path: rel, deleted: true };
      if (m) ev.role = m.from;
    } else if (isStatusPath(rel)) {
      const role = rel.match(/^link\/status\/([^/]+)\.md$/)[1];
      delete this.statuses[role];
      ev.status = { role, deleted: true };
    } else if (rel === 'link/DONE') {
      this.done = null;
      ev.done = false;
    }
    this.record(ev);
  }

  record(ev) {
    if (ev.role) this.lastActivity[ev.role] = ev.ts;
    this.events.push(ev);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    this.emit('activity', ev);
  }

  // Latest diff we hold for a file (for the viewer).
  lastDiffFor(rel) {
    for (let i = this.events.length - 1; i >= 0; i--) {
      if (this.events[i].path === rel) return this.events[i];
    }
    return null;
  }

  files() {
    const out = [];
    for (const [rel, k] of this.known) {
      const msg = this.messages.get(rel);
      out.push({
        path: rel,
        size: k.size,
        mtime: Math.round(k.mtimeMs),
        role: msg ? msg.from : attributePath(rel),
      });
    }
    return out;
  }

  snapshot() {
    return {
      root: this.root,
      files: this.files(),
      messages: [...this.messages.values()].sort(byTime),
      statuses: this.statuses,
      lastActivity: this.lastActivity,
      events: this.events.slice(-200),
      done: this.done,
      brief: this.brief,
      serverTime: Date.now(),
    };
  }

  // Human -> agents message. Written atomically so the watcher never sees a partial file.
  sendHuman({ to = ['all'], body, type = 'update' }) {
    const recipients = (Array.isArray(to) ? to : parseRoleList(String(to))).join('+') || 'all';
    const name = `${Date.now()}-human-to-${recipients}.md`;
    const dir = path.join(this.root, 'link', 'messages');
    const tmpDir = path.join(this.root, 'link', '.tmp');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    const content = `from: human\nto: ${(Array.isArray(to) ? to : parseRoleList(String(to))).join(', ') || 'all'}\ntype: ${type}\n---\n${body.trim()}\n`;
    const tmp = path.join(tmpDir, name);
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, path.join(dir, name));
    return name;
  }

  reopen() {
    fs.rmSync(path.join(this.root, 'link', 'DONE'), { force: true });
  }
}

module.exports = { Workspace, scanTree, parseMessage, parseStatus, parseFrontMatter, attributePath };
