'use strict';
// Remembers the last workspaces between runs (~/.claudelink.json, or $CLAUDELINK_STATE).
const fs = require('fs');
const os = require('os');
const path = require('path');

const file = () => process.env.CLAUDELINK_STATE || path.join(os.homedir(), '.claudelink.json');

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return { last: d.last || null, recent: Array.isArray(d.recent) ? d.recent : [] };
  } catch { return { last: null, recent: [] }; }
}

function remember(root) {
  const cur = load();
  const recent = [root, ...cur.recent.filter((r) => r !== root)].slice(0, 8);
  try { fs.writeFileSync(file(), JSON.stringify({ last: root, recent }, null, 2)); } catch { /* best effort */ }
  return { last: root, recent };
}

function forget(root) {
  const cur = load();
  const recent = cur.recent.filter((r) => r !== root);
  try { fs.writeFileSync(file(), JSON.stringify({ last: cur.last === root ? null : cur.last, recent }, null, 2)); } catch { /* best effort */ }
}

module.exports = { load, remember, forget };
