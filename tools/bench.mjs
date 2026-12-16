// Замір швидкості Web App: час у «браузері» (повний HTTP-запит) і на сервері (поле perf).
// Дії роботи виконуються на тестовому замовленні TEST/Д990 (test_mode, лише admin):
// справжні замовлення не змінюються, тестові рядки прибираються в кінці.
//
// Запуск (Git Bash, з папки postobrobka-app):
//   PB_LOGIN=kubai_o node tools/bench.mjs before=<URL1> after=<URL2>
//   PB_LOGIN=kubai_o node tools/bench.mjs <URL>            (один варіант)
// Пароль спитає сам (не показується). ROUNDS=3 — скільки разів повторити кожну дію.
import readline from 'node:readline';

const ROUNDS = Number(process.env.ROUNDS || 3);
const targets = process.argv.slice(2).map((a, i) => {
  const m = a.match(/^([\w-]+)=(https:\/\/.+)$/);
  return m ? { label: m[1], url: m[2] } : { label: 'v' + (i + 1), url: a };
});
if (!targets.length) { console.error('Вкажіть адресу Web App: node tools/bench.mjs before=<URL> after=<URL>'); process.exit(2); }

function ask(q, hidden) {
  return new Promise((res) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(q); };
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); res(a); });
  });
}
const login = process.env.PB_LOGIN || await ask('Логін: ');
const password = process.env.PB_PASSWORD || await ask('Пароль: ', true);

async function call(url, body) {
  const t0 = performance.now();
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ client: 'v3', ...body }), redirect: 'follow' });
  const json = JSON.parse(await res.text());
  return { ms: Math.round(performance.now() - t0), json };
}
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
const uuid = () => crypto.randomUUID();

const results = {};
for (const t of targets) {
  process.stdout.write(`\n== ${t.label}: вхід… `);
  const lr = await call(t.url, { action: 'login', login, password });
  if (!lr.json.ok) { console.log('помилка входу: ' + lr.json.message); process.exit(1); }
  const token = lr.json.data.token;
  if (lr.json.data.role !== 'admin') { console.log('потрібна роль admin'); process.exit(1); }
  console.log('ок');
  const rec = (results[t.label] = {});
  const add = (name, r) => {
    if (!r.json.ok) throw new Error(name + ': ' + r.json.error + ' ' + r.json.message);
    const x = (rec[name] = rec[name] || { client: [], server: [], spans: [] });
    x.client.push(r.ms);
    if (r.json.perf) { x.server.push(r.json.perf.total_ms); x.spans.push(r.json.perf.ms); }
  };
  const base = { token, timing: true };
  const bench = { ...base, test_mode: true };
  await call(t.url, { ...bench, action: 'benchCleanup' });
  try {
    for (let i = 0; i < ROUNDS; i++) {
      process.stdout.write(`   раунд ${i + 1}/${ROUNDS}… `);
      add('me (база)', await call(t.url, { ...base, action: 'me' }));
      add('getBoard «Оновити»', await call(t.url, { ...bench, action: 'getBoard', refresh: true }));
      add('getBoard', await call(t.url, { ...bench, action: 'getBoard' }));
      const b = (await call(t.url, { ...bench, action: 'getBoard' })).json.data;
      const st = b.stageTypes[0], rs = b.pauseReasons[0], K = 'TEST/Д990';
      add('start', await call(t.url, { ...bench, action: 'start', order_key: K, stage_type: st, client_action_id: uuid() }));
      add('nextStage', await call(t.url, { ...bench, action: 'nextStage', order_key: K, stage_type: st, client_action_id: uuid() }));
      add('pause', await call(t.url, { ...bench, action: 'pause', order_key: K, reason: rs, client_action_id: uuid() }));
      add('resume', await call(t.url, { ...bench, action: 'resume', order_key: K, client_action_id: uuid() }));
      add('finish', await call(t.url, { ...bench, action: 'finish', order_key: K, client_action_id: uuid() }));
      await call(t.url, { ...bench, action: 'benchCleanup' });
      console.log('ок');
    }
  } finally {
    await call(t.url, { ...bench, action: 'benchCleanup' });
    await call(t.url, { token, action: 'logout' });
  }
}

// ---------- Таблиця ----------
const labels = Object.keys(results);
const actions = Object.keys(results[labels[0]]);
console.log('\nМедіана, мс. «браузер» — повний запит; «сервер» — виконання скрипта; різниця — запуск Apps Script і мережа.\n');
const head = ['дія'.padEnd(20)].concat(labels.map((l) => (l + ': браузер / сервер').padStart(28))).join('');
console.log(head);
for (const a of actions) {
  const cols = labels.map((l) => {
    const x = results[l][a];
    return x ? (median(x.client) + ' / ' + (x.server.length ? median(x.server) : '—')).padStart(28) : ''.padStart(28);
  });
  console.log(a.padEnd(20) + cols.join(''));
}
for (const l of labels) {
  console.log(`\nНайдовше всередині сервера (${l}), медіана мс:`);
  for (const a of actions) {
    const spans = results[l][a].spans;
    if (!spans.length) continue;
    const keys = [...new Set(spans.flatMap((s) => Object.keys(s)))];
    const top = keys.map((k) => [k, median(spans.map((s) => s[k] || 0))]).filter((x) => x[1] > 0)
      .sort((x, y) => y[1] - x[1]).slice(0, 6).map((x) => x[0] + ' ' + x[1]).join(', ');
    console.log('  ' + a.padEnd(20) + top);
  }
}
