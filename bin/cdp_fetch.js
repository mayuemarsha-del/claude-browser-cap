#!/usr/bin/env node
/* Minimal CDP driver (no deps, Node 22 global WebSocket).
 * Usage:
 *   node cdp_fetch.js <port> list
 *   node cdp_fetch.js <port> new "<url>"
 *   node cdp_fetch.js <port> nav <targetId> "<url>"
 *   node cdp_fetch.js <port> eval <targetId> "<jsExpr>"
 *   node cdp_fetch.js <port> shot <targetId> "<filePath>"
 */
const [, , port, cmd, a1, a2] = process.argv;
const base = `http://127.0.0.1:${port}`;

async function listTargets() {
  const r = await fetch(`${base}/json`);
  const j = await r.json();
  return j.filter(t => t.type === 'page');
}
function connect(targetId) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
  let id = 0; const pending = new Map();
  const ready = new Promise(res => ws.addEventListener('open', () => res()));
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise(res => {
    const mid = ++id; pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  return { ready, send, close: () => ws.close() };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  if (cmd === 'list') {
    const t = await listTargets();
    console.log(JSON.stringify(t.map(x => ({ id: x.id, url: x.url, title: x.title })), null, 2));
    return;
  }
  if (cmd === 'new') {
    const r = await fetch(`${base}/json/new?${encodeURIComponent(a1)}`, { method: 'PUT' });
    console.log(JSON.stringify(await r.json()));
    return;
  }
  const c = connect(a1); await c.ready;
  await c.send('Page.enable'); await c.send('Runtime.enable');
  if (cmd === 'nav') {
    await c.send('Page.navigate', { url: a2 });
    await sleep(3500);
    const u = await c.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true });
    console.log('NAV_OK ' + (u.result?.result?.value || ''));
  } else if (cmd === 'eval') {
    const r = await c.send('Runtime.evaluate', { expression: a2, returnByValue: true, awaitPromise: true });
    const v = r.result && r.result.result ? r.result.result.value : r;
    console.log(typeof v === 'string' ? v : JSON.stringify(v));
  } else if (cmd === 'shot') {
    const lm = await c.send('Page.getLayoutMetrics');
    const cs = lm.result.cssContentSize || lm.result.contentSize;
    const shot = await c.send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.min(cs.width, 2000), height: Math.min(cs.height, 12000), scale: 1 }
    });
    require('fs').writeFileSync(a2, Buffer.from(shot.result.data, 'base64'));
    console.log('SHOT_OK ' + a2);
  }
  c.close();
  setTimeout(() => process.exit(0), 200);
})().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
