#!/usr/bin/env node
'use strict';
// Plays a scripted run of three fake agents into a workspace folder, so you can see the
// dashboard live without launching real agents:   npm run demo -- <folder> [--fast]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scaffold } = require('../src/templates');

const args = process.argv.slice(2);
const fast = args.includes('--fast');
const folderArg = args.find((a) => !a.startsWith('--')) || path.join(os.homedir(), 'claudelink', 'demo');
const root = path.resolve(folderArg.replace(/^~(?=$|\/)/, os.homedir()));
const sleep = (ms) => new Promise((r) => setTimeout(r, fast ? ms / 8 : ms));

scaffold(root, {
  name: 'Coffee shop landing page',
  brief: 'Make a one-page website for "Ember & Oak", a small neighbourhood coffee shop.\n\n- Hero, menu with 6 items and prices, opening hours, a map-less contact section\n- Single self-contained `index.html` (no build step), responsive, warm colours\n- Must load without console errors and pass a basic accessibility check',
});

let n = 0;
const w = (rel, content) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};
const say = (from, to, type, body, re) => {
  const name = `${Date.now() + n++}-${from}-to-${to}.md`;
  const tmp = path.join(root, 'link', '.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, name), `from: ${from}\nto: ${to}\ntype: ${type}\n${re ? `re: ${re}\n` : ''}---\n${body}\n`);
  fs.renameSync(path.join(tmp, name), path.join(root, 'link', 'messages', name));
  return name;
};
const status = (role, state, doing) => w(`link/status/${role}.md`, `state: ${state}\ndoing: ${doing}\nseen: ${n}\n`);

const html1 = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Ember & Oak</title>
</head>
<body>
  <h1>Ember & Oak</h1>
  <p>Coffee, roasted slowly.</p>
</body>
</html>
`;
const html2 = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Ember & Oak</title>
  <style>
    body { font-family: Georgia, serif; background: #fbf6ee; color: #2b1d14; margin: 0; }
    header { padding: 4rem 1.5rem; text-align: center; background: #3a2418; color: #fbf6ee; }
  </style>
</head>
<body>
  <header>
    <h1>Ember & Oak</h1>
    <p>Coffee, roasted slowly.</p>
  </header>
  <main>
    <h2>Menu</h2>
    <ul>
      <li>Espresso — 3.00</li>
      <li>Flat white — 4.20</li>
      <li>Cold brew — 4.50</li>
    </ul>
  </main>
</body>
</html>
`;
const html3 = html2.replace('<li>Cold brew — 4.50</li>', '<li>Cold brew — 4.50</li>\n      <li>Oat latte — 4.80</li>\n      <li>Cortado — 3.60</li>\n      <li>Cardamom bun — 3.20</li>')
  .replace('</main>', '  <h2>Hours</h2>\n    <p>Mon–Fri 7:00–17:00 · Sat–Sun 8:00–15:00</p>\n    <h2>Contact</h2>\n    <p>hello@emberandoak.example</p>\n  </main>');

(async () => {
  console.log(`Demo run in ${root}\nOpen the dashboard and point it at this folder.`);
  await sleep(2500);
  status('planner', 'working', 'Reading BRIEF.md');
  status('runner', 'working', 'Checking which tools I can run here');
  status('creator', 'working', 'Reading BRIEF.md');
  await sleep(1500);
  const h1 = say('creator', 'all', 'hello', 'Reading: one self-contained `index.html`, warm palette, 6 menu items.\n\nQuestion: any brand colours, or do I pick?');
  await sleep(1800);
  const h2 = say('runner', 'all', 'hello', 'I can run **node 22**, **python3** and a headless browser. No internet.\n\nI can check HTML validity and console errors with a headless run.');
  await sleep(2200);
  status('planner', 'working', 'Writing PLAN.md from the hellos');
  say('planner', 'creator', 'answer', 'Pick the colours yourself, keep it warm (browns, cream). No external fonts since the runner has no internet.', h1);
  await sleep(2600);
  w('PLAN.md', '# Plan\n\n## Done means\n- [ ] `output/index.html` loads with no console errors\n- [ ] 6 menu items with prices, hours, contact\n- [ ] Responsive at 375px and 1280px\n\n## Tasks\n1. **creator** – build the page skeleton and styles\n2. **creator** – add menu, hours, contact\n3. **runner** – load page headless, report console errors + screenshot at two widths\n');
  say('planner', 'creator', 'task', 'Tasks 1 and 2 in PLAN.md. Tell the runner when a first version exists.');
  say('planner', 'runner', 'task', 'Task 3 in PLAN.md. Wait for the creator\'s update, then verify against the acceptance list.');
  status('planner', 'waiting', 'Waiting for the creator to finish the first version');
  await sleep(2600);
  status('creator', 'working', 'Building the page skeleton in output/index.html');
  w('output/index.html', html1);
  await sleep(2600);
  w('output/index.html', html2);
  status('creator', 'working', 'Adding styles and the first menu items');
  await sleep(2800);
  w('output/index.html', html3);
  w('output/README.md', '# Ember & Oak\n\nOpen `index.html` in a browser. No build step.\n');
  say('creator', 'runner,planner', 'update', 'First complete version is in `output/index.html` (menu, hours, contact).\n\nPlease check console errors and the 375px layout.');
  status('creator', 'waiting', 'Waiting for the runner\'s verification');
  await sleep(2400);
  status('runner', 'working', 'Loading output/index.html in a headless browser');
  await sleep(2600);
  w('runs/001-load-index.log', '$ node scripts/headless-check.js output/index.html\nconsole errors: 0\nviewport 375x700: no horizontal scroll\nviewport 1280x800: ok\nmenu items found: 6\nexit code: 0\n');
  say('runner', 'planner,creator', 'update', '**Pass** – no console errors, 6 menu items, no horizontal scroll at 375px.\n\nEvidence: `runs/001-load-index.log`.');
  status('runner', 'waiting', 'Task 3 done, waiting for further requests');
  await sleep(2200);
  w('PLAN.md', fs.readFileSync(path.join(root, 'PLAN.md'), 'utf8').replace(/- \[ \]/g, '- [x]'));
  fs.writeFileSync(path.join(root, 'link', 'DONE'), 'Ember & Oak landing page finished.\nDeliverable: output/index.html (+ README).\nVerified by runner: runs/001-load-index.log\n');
  say('planner', 'all', 'done', 'All acceptance checks pass. Closing the run. Nice work.');
  status('planner', 'done', 'Run finished');
  status('creator', 'done', 'Run finished');
  status('runner', 'done', 'Run finished');
  console.log('Demo finished.');
})();
