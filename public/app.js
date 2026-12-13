'use strict';
/* ClaudeLink dashboard. One SSE stream keeps everything live; the server sends a full
   snapshot on (re)connect and then one `activity` event per file change. */

const $ = (id) => document.getElementById(id);
const ROLE_COLOR = { planner: '#8aa4ff', runner: '#f2b45a', creator: '#4cd1a0', human: '#f08bb6' };
const roleColor = (r) => ROLE_COLOR[r] || '#8b98a8';

const S = {
  meta: { roles: [], recent: [], home: '' },
  ws: null, // workspace snapshot
  files: new Map(),
  messages: new Map(),
  statuses: {},
  lastActivity: {},
  events: [],
  done: null,
  brief: '',
  filter: 'all',
  tab: 'activity',
  expanded: new Set(),
  skew: 0,
};

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => Date.now() + S.skew;

function ago(ts) {
  const s = Math.max(0, Math.round((now() - ts) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), 1800);
}
async function copy(text, label = 'Copied') {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  toast(label);
}
async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Tiny, safe markdown: code fences, inline code, bold, links, bullets, headings, paragraphs.
function md(src) {
  const parts = String(src || '').split(/```[^\n]*\n([\s\S]*?)```/g);
  let html = '';
  parts.forEach((chunk, i) => {
    if (i % 2) { html += `<pre><code>${esc(chunk.replace(/\n$/, ''))}</code></pre>`; return; }
    const blocks = chunk.split(/\n{2,}/);
    for (const b of blocks) {
      if (!b.trim()) continue;
      const lines = b.split('\n');
      if (lines.every((l) => /^\s*[-*]\s+/.test(l) || /^\s*\d+[.)]\s+/.test(l))) {
        html += `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, ''))}</li>`).join('')}</ul>`;
      } else if (/^#{1,4}\s/.test(b)) {
        html += `<h4>${inline(b.replace(/^#{1,4}\s+/, '').split('\n')[0])}</h4>`;
        const rest = b.split('\n').slice(1).join('\n');
        if (rest.trim()) html += `<p>${inline(rest).replace(/\n/g, '<br>')}</p>`;
      } else {
        html += `<p>${inline(b).replace(/\n/g, '<br>')}</p>`;
      }
    }
  });
  return html;
}
function inline(t) {
  return esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer noopener">$2</a>');
}

// ---------- state ----------
function applySnapshot(data) {
  S.meta = { roles: data.roles, recent: data.recent, home: data.home };
  S.ws = data.workspace;
  S.files = new Map();
  S.messages = new Map();
  if (S.ws) {
    S.ws.files.forEach((f) => S.files.set(f.path, f));
    S.ws.messages.forEach((m) => S.messages.set(m.path, m));
    S.statuses = S.ws.statuses;
    S.lastActivity = S.ws.lastActivity;
    S.events = S.ws.events.slice().reverse();
    S.done = S.ws.done;
    S.brief = S.ws.brief;
    S.skew = S.ws.serverTime - Date.now();
  }
  renderAll();
}

function applyActivity(ev) {
  if (!S.ws) return;
  if (ev.kind === 'deleted') S.files.delete(ev.path);
  else S.files.set(ev.path, { path: ev.path, size: ev.size, mtime: ev.ts, role: ev.role });
  if (ev.message) {
    if (ev.message.deleted) S.messages.delete(ev.path);
    else S.messages.set(ev.path, ev.message);
  }
  if (ev.status) {
    if (ev.status.deleted) delete S.statuses[ev.status.role];
    else S.statuses[ev.status.role] = ev.status;
  }
  if (ev.done !== undefined) S.done = ev.done || null;
  if (ev.brief !== undefined) S.brief = ev.brief;
  if (ev.role) S.lastActivity[ev.role] = ev.ts;
  S.events.unshift(ev);
  if (S.events.length > 400) S.events.pop();
  ev._fresh = true;
  renderAgents(); renderMessages(); renderFeed(); renderFiles(); renderDone(); renderBrief();
}

// ---------- rendering ----------
function show(view) {
  $('setupView').classList.toggle('hidden', view !== 'setup');
  $('dash').classList.toggle('hidden', view !== 'dash');
  $('btnSetup').classList.toggle('hidden', view !== 'dash');
  $('wsChip').classList.toggle('hidden', view !== 'dash');
}

function renderAll() {
  if (!S.ws) { renderSetup(); show('setup'); return; }
  if ($('dash').classList.contains('hidden')) show('dash');
  $('wsChip').textContent = S.ws.root;
  renderAgents(); renderMessages(); renderFeed(); renderFiles(); renderDone(); renderBrief();
}

function renderSetup(prefill) {
  const recent = S.meta.recent || [];
  $('recent').classList.toggle('hidden', !recent.length);
  $('recentList').innerHTML = recent.map((r) => `<button type="button" data-path="${esc(r)}">${esc(r)}</button>`).join('');
  if (prefill) {
    $('fName').value = prefill.name || '';
    $('fFolder').value = prefill.folder || '';
    $('fBrief').value = prefill.brief || '';
  } else if (!$('fFolder').value) {
    $('fFolder').value = '~/claudelink/my-project';
  }
  $('fError').textContent = '';
}

function agentStats(role) {
  let sent = 0, touched = 0;
  S.messages.forEach((m) => { if (m.from === role) sent++; });
  S.files.forEach((f) => { if (f.role === role && !f.path.startsWith('link/')) touched++; });
  return { sent, touched };
}

function renderAgents() {
  const html = S.meta.roles.map((r) => {
    const st = S.statuses[r.id];
    const last = S.lastActivity[r.id];
    const age = last ? (now() - last) / 1000 : Infinity;
    const active = age < 45;
    let label, cls = '';
    if (!last) label = 'not seen yet';
    else if (st && st.state && age < 600) label = active && st.state === 'waiting' ? 'waiting' : st.state;
    else label = active ? 'active' : 'quiet';
    if (active && label !== 'waiting' && label !== 'done') cls = 'active';
    const { sent, touched } = agentStats(r.id);
    const doing = st && st.doing ? st.doing : '';
    return `<div class="card agent" style="--c:${r.color}">
      <div class="agent-top"><span class="agent-name">${esc(r.title)}</span><span class="pill ${cls}"><span class="dot"></span>${esc(label)}</span></div>
      <div class="tag">${esc(r.tagline)}</div>
      <div class="doing ${doing ? '' : 'empty'}">${doing ? esc(doing) : 'Nothing reported yet'}</div>
      <div class="agent-meta"><span>${last ? 'last seen ' + ago(last) : 'waiting for launch'}</span><span>${sent} msg</span><span>${touched} file${touched === 1 ? '' : 's'}</span></div>
      <div class="agent-actions"><button class="btn small" data-act="prompt" data-role="${r.id}">Launch prompt</button><button class="btn small ghost" data-act="rolecard" data-role="${r.id}">Role card</button></div>
    </div>`;
  }).join('');
  $('agentCards').innerHTML = html;
}

function renderDone() {
  $('doneBanner').classList.toggle('hidden', !S.done);
  if (S.done) $('doneText').textContent = S.done.text || 'The planner marked the work as done.';
}
function renderBrief() { $('briefBody').innerHTML = md(S.brief.replace(/^# .*\n+/, '')) || '<p class="muted">No brief yet.</p>'; }

function msgSummary(m) { return (m.body || '').replace(/\s+/g, ' ').slice(0, 110); }

function renderMessages() {
  const box = $('messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const list = [...S.messages.values()].sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
  $('msgCount').textContent = list.length ? `${list.length} message${list.length === 1 ? '' : 's'}` : '';
  if (!list.length) {
    box.innerHTML = `<div class="empty"><b>No messages yet</b>Launch the three agents. They introduce themselves here, then plan, build and check each other's work.</div>`;
    return;
  }
  box.innerHTML = list.map((m) => {
    const to = (m.to || ['all']).map((t) => `<span class="to-chip" style="--tc:${t === 'all' ? '#8b98a8' : roleColor(t)}">${esc(t === 'all' ? 'everyone' : t)}</span>`).join('<span class="arrow">,</span> ');
    return `<article class="msg ${m.from === 'human' ? 'human' : ''}" style="--c:${roleColor(m.from)}">
      <div class="msg-head"><span class="who">${esc(m.from)}</span><span class="arrow">→</span>${to}<span class="type ${esc(m.type)}">${esc(m.type)}</span><span class="time" title="${esc(m.id)}">${clock(m.ts)}</span></div>
      ${m.re ? `<div class="re">↳ replying to ${esc(m.re)}</div>` : ''}
      <div class="md">${md(m.body)}</div>
    </article>`;
  }).join('');
  if (atBottom || !renderMessages.once) box.scrollTop = box.scrollHeight;
  renderMessages.once = true;
}

function evVisible(ev) {
  const cat = ev.message ? 'messages' : ev.status ? 'status' : 'files';
  return S.filter === 'all' || S.filter === cat;
}

function splitPath(p) {
  const i = p.lastIndexOf('/');
  return i < 0 ? ['', p] : [p.slice(0, i + 1), p.slice(i + 1)];
}

function diffHtml(diff) {
  if (!diff || !diff.lines.length) return '<div class="muted" style="padding:8px 10px">No visible changes</div>';
  const rows = diff.lines.map((l) => {
    if (l.t === '~') return `<div class="s">… ${l.n} unchanged line${l.n === 1 ? '' : 's'}</div>`;
    return `<div class="${l.t === '+' ? 'a' : l.t === '-' ? 'd' : 'c'}">${esc(l.l)}</div>`;
  }).join('');
  return `<div class="diff">${rows}${diff.truncated ? '<div class="s">… truncated</div>' : ''}</div>`;
}

function renderFeed() {
  const box = $('activity');
  const items = S.events.filter(evVisible);
  if (!items.length) {
    box.innerHTML = `<div class="empty" style="padding:40px 0"><b>Nothing yet</b>File changes show up here the moment an agent creates or edits something.</div>`;
    return;
  }
  box.innerHTML = items.slice(0, 200).map((ev) => {
    const open = S.expanded.has(ev.id);
    const live = ev.message && !ev.message.deleted ? ev.message : null;
    const st = ev.status && !ev.status.deleted ? ev.status : null;
    const [dir, name] = splitPath(ev.path);
    let icon, title, sub, detail;
    if (live) {
      icon = { c: 'msg', s: '✉' };
      title = `<span class="ev-path"><span class="role" style="--c:${roleColor(live.from)}">${esc(live.from)}</span> <span class="dir">→</span> ${esc(live.to.join(', '))} <span class="type ${esc(live.type)}">${esc(live.type)}</span></span>`;
      sub = `<span class="ev-text">${esc(msgSummary(live))}</span>`;
      detail = `<div class="md">${md(live.body)}</div>`;
    } else if (st) {
      icon = { c: 'modified', s: '●' };
      title = `<span class="ev-path"><span class="role" style="--c:${roleColor(st.role)}">${esc(st.role)}</span> <span class="dir">status</span> ${esc(st.state || '')}</span>`;
      sub = `<span class="ev-text">${esc(st.doing || 'no details')}</span>`;
      detail = diffHtml(ev.diff);
    } else {
      icon = { c: ev.kind, s: ev.kind === 'created' ? '+' : ev.kind === 'modified' ? '~' : '−' };
      title = `<span class="ev-path" title="${esc(ev.path)}"><span class="dir">${esc(dir)}</span>${esc(name)}</span>`;
      const who = ev.role ? `<span class="role" style="--c:${roleColor(ev.role)}">${esc(ev.role)}</span>` : '<span class="muted">unattributed</span>';
      const nums = ev.isText ? `<span class="plus">+${ev.added}</span><span class="minus">−${ev.removed}</span>` : `<span class="muted">${fmtSize(ev.size)}</span>`;
      const verb = ev.kind === 'created' ? 'created' : ev.kind === 'modified' ? 'wrote to' : 'deleted';
      sub = `${who}<span>${verb}</span>${ev.kind === 'deleted' && !ev.removed ? '' : nums}`;
      detail = diffHtml(ev.diff);
    }
    const canOpen = ev.kind !== 'deleted';
    return `<div class="ev ${ev._fresh ? 'fresh' : ''}" data-id="${ev.id}">
      <div class="ev-line"><span class="ico ${icon.c}">${icon.s}</span>${title}<span class="ev-time" data-ts="${ev.ts}">${ago(ev.ts)}</span></div>
      <div class="ev-sub">${sub}</div>
      ${open ? `<div class="diffbox">${detail}${canOpen ? `<div class="diff-actions"><button class="btn small" data-act="openfile" data-path="${esc(ev.path)}">Open file</button></div>` : ''}</div>` : ''}
    </div>`;
  }).join('');
  items.forEach((ev) => { ev._fresh = false; });
}

function renderFiles() {
  const list = [...S.files.values()];
  $('fileCount').textContent = list.length || '';
  const groups = new Map();
  for (const f of list) {
    const top = f.path.includes('/') ? f.path.split('/')[0] + '/' : 'folder root';
    if (!groups.has(top)) groups.set(top, []);
    groups.get(top).push(f);
  }
  const order = ['folder root', 'output/', 'runs/', 'plan/', 'link/', 'roles/', 'notes/'];
  const keys = [...groups.keys()].sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  $('files').innerHTML = keys.map((k) => {
    const rows = groups.get(k).sort((a, b) => b.mtime - a.mtime).map((f) => {
      const [dir, name] = splitPath(f.path);
      return `<div class="file" data-act="openfile" data-path="${esc(f.path)}"><span class="ev-path" title="${esc(f.path)}"><span class="dir">${esc(dir)}</span>${esc(name)}</span>${f.role ? `<span class="role" style="--c:${roleColor(f.role)};font-size:12px">${esc(f.role)}</span>` : ''}<span class="size">${fmtSize(f.size)}</span><span class="ev-time" data-ts="${f.mtime}">${ago(f.mtime)}</span></div>`;
    }).join('');
    return `<div class="group">${esc(k)}</div>${rows}`;
  }).join('') || '<div class="empty" style="padding:40px 0">No files yet</div>';
}

// ---------- modal ----------
function openModal(title, sub, bodyHtml, copyText) {
  $('modalTitle').textContent = title;
  $('modalSub').textContent = sub || '';
  $('modalBody').innerHTML = bodyHtml;
  const c = $('modalCopy');
  c.classList.toggle('hidden', !copyText);
  c.onclick = () => copy(copyText, 'Copied to clipboard');
  $('modal').classList.remove('hidden');
}
const closeModal = () => $('modal').classList.add('hidden');

async function openFile(p) {
  try {
    const f = await api(`/api/file?path=${encodeURIComponent(p)}`);
    let body;
    if (f.binary) body = '<div class="muted">Binary file; preview not available.</div>';
    else {
      const change = f.lastChange && f.lastChange.diff && f.lastChange.kind !== 'created'
        ? `<h4 style="margin:0 0 6px">Last change (${esc(ago(f.lastChange.ts))})</h4>${diffHtml(f.lastChange.diff)}<h4 style="margin:14px 0 6px">Contents</h4>` : '';
      body = `${change}<pre>${esc(f.text)}</pre>${f.truncated ? '<div class="muted">… truncated</div>' : ''}`;
    }
    openModal(f.path, `${fmtSize(f.size)} · modified ${ago(f.mtime)}`, body, f.binary ? null : f.text);
  } catch (e) { toast(e.message); }
}

async function openPrompt(roleId, card) {
  try {
    const all = await api('/api/prompts');
    const p = all.find((x) => x.role === roleId);
    if (card) openModal(`roles/${roleId}.md`, 'What this agent is told to do. Edit the file to change it.', `<div class="md">${md(p.doc)}</div>`, p.doc);
    else openModal(`${p.title} launch prompt`, 'Paste this as the first message of a Claude session that has access to the shared folder.', `<pre class="prompt">${esc(p.prompt)}</pre>`, p.prompt);
  } catch (e) { toast(e.message); }
}

// ---------- events ----------
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-act],[data-id],.tab,[data-f],#recentList button');
  if (!t) return;
  if (t.dataset.act === 'prompt') return openPrompt(t.dataset.role, false);
  if (t.dataset.act === 'rolecard') return openPrompt(t.dataset.role, true);
  if (t.dataset.act === 'openfile') { e.stopPropagation(); return openFile(t.dataset.path); }
  if (t.classList.contains('tab')) {
    S.tab = t.dataset.tab;
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === t));
    $('activity').classList.toggle('hidden', S.tab !== 'activity');
    $('files').classList.toggle('hidden', S.tab !== 'files');
    $('filters').classList.toggle('hidden', S.tab !== 'activity');
    return;
  }
  if (t.dataset.f) {
    S.filter = t.dataset.f;
    document.querySelectorAll('#filters button').forEach((b) => b.classList.toggle('active', b === t));
    return renderFeed();
  }
  if (t.dataset.id) {
    const id = Number(t.dataset.id);
    if (S.expanded.has(id)) S.expanded.delete(id); else S.expanded.add(id);
    return renderFeed();
  }
  if (t.closest('#recentList')) {
    $('fFolder').value = t.dataset.path;
    $('fName').value = '';
    return $('fBrief').focus();
  }
});

$('modalClose').onclick = closeModal;
$('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
$('wsChip').onclick = () => copy(S.ws.root, 'Folder path copied');
$('btnReopen').onclick = () => api('/api/reopen', {}).catch((e) => toast(e.message));

$('btnSetup').onclick = () => {
  const brief = S.brief.replace(/^# .*\n+/, '').trim();
  const name = (S.brief.match(/^# (.*)/) || [])[1] || '';
  renderSetup({ name, folder: S.ws.root, brief });
  show('setup');
  $('fSubmit').textContent = 'Save & open';
  $('fCancel').classList.remove('hidden');
};
$('fCancel').onclick = () => { $('fCancel').classList.add('hidden'); $('fSubmit').textContent = 'Create workspace'; show('dash'); };

$('setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('fError').textContent = '';
  $('fSubmit').disabled = true;
  try {
    const data = await api('/api/workspace', { folder: $('fFolder').value, name: $('fName').value, brief: $('fBrief').value });
    applySnapshot(data);
    show('dash');
    $('fCancel').classList.add('hidden');
    $('fSubmit').textContent = 'Create workspace';
  } catch (err) { $('fError').textContent = err.message; }
  $('fSubmit').disabled = false;
});

$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = $('msgInput').value.trim();
  if (!body) return;
  try {
    await api('/api/message', { to: [$('toSel').value], body });
    $('msgInput').value = '';
  } catch (err) { toast(err.message); }
});
$('msgInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('composer').requestSubmit(); }
});

// ---------- live connection ----------
function connect() {
  const es = new EventSource('/api/events');
  const conn = $('conn');
  es.onopen = () => { conn.className = 'conn live'; $('connText').textContent = 'live'; };
  es.onerror = () => { conn.className = 'conn off'; $('connText').textContent = 'reconnecting…'; };
  es.addEventListener('snapshot', (e) => applySnapshot(JSON.parse(e.data)));
  es.addEventListener('activity', (e) => applyActivity(JSON.parse(e.data)));
}

// keep relative times and presence fresh
setInterval(() => {
  if (!S.ws) return;
  document.querySelectorAll('.ev-time[data-ts]').forEach((el) => { el.textContent = ago(Number(el.dataset.ts)); });
  renderAgents();
}, 5000);

connect();
