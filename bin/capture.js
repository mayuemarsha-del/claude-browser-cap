#!/usr/bin/env node
/*
 * capture.js <调试端口> <配方JSON路径>
 *
 * 通用浏览器自动化底座：一个进程内按配方完成
 *   导航 / 点击 / hover / 读DOM断言 / 抓接口响应 / 截图
 * 任何场景（竞品调研、验收）都走它；并行 = 每个子代理一个端口一个 Chrome。
 * 依赖 node 22 自带 WebSocket/fetch，无第三方包。
 *
 * 配方 JSON：
 * {
 *   "outDir": "/private/tmp/cap-shots",     // 截图落地目录（再用 stash-shots.sh 入库）
 *   "viewport": [1440, 2400],                // 可选
 *   "recordNetwork": true,                    // 可选，全程记录接口请求/响应
 *   "steps": [
 *     {
 *       "url": "https://example.com",         // 可选，省略=当前页继续
 *       "waitMs": 1500,                       // 导航后等待
 *       "clicks": ["text=辅助数据","css=.tab li:nth-child(2)"],  // 按序点击
 *       "clickWaitMs": 800,
 *       "hover": ["css=.metric .info"],       // 触发悬停（mouseover/enter/move）
 *       "eval": "document.title",             // 读 DOM/断言，返回值进结果
 *       "grabBody": "exportFile",             // 取 URL 含该子串的最后一个响应体（找导出地址等）
 *       "shot": "01.png",                     // 截图文件名（写到 outDir）
 *       "fullPage": true
 *     }
 *   ]
 * }
 * 选择器：text=<完整可见文本>  或  css=<CSS选择器>
 */
'use strict';
const fs = require('fs');
const path = require('path');

const PORT = process.argv[2];
const RECIPE_PATH = process.argv[3];
if (!PORT || !RECIPE_PATH) {
  console.error('用法: node capture.js <调试端口> <配方JSON路径>');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const finder = (sel) => {
  const i = sel.indexOf('=');
  const kind = sel.slice(0, i);
  const val = JSON.stringify(sel.slice(i + 1));
  return kind === 'css'
    ? `document.querySelector(${val})`
    : `[...document.querySelectorAll('*')].filter(e=>e.children.length===0&&e.textContent.trim()===${val})[0]`;
};
const clickExpr = (sel) => `(()=>{const e=${finder(sel)};if(e){e.click();return true}return false})()`;
const hoverExpr = (sel) =>
  `(()=>{const e=${finder(sel)};if(!e)return false;['mouseover','mouseenter','mousemove'].forEach(t=>e.dispatchEvent(new MouseEvent(t,{bubbles:true})));return true})()`;

(async () => {
  const recipe = JSON.parse(fs.readFileSync(RECIPE_PATH, 'utf8'));
  const outDir = recipe.outDir;
  if (!outDir) throw new Error('配方缺少 outDir');
  fs.mkdirSync(outDir, { recursive: true });

  // 找 page 目标（node fetch 默认不走代理，直连；重试抗并行启动竞态）
  let target = null;
  for (let i = 0; i < 30 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch (_) { /* 还没起好 */ }
    if (!target) await sleep(300);
  }
  if (!target) throw new Error(`端口 ${PORT} 上未找到 page 目标，确认 cap-launch-chrome.sh 已成功`);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let msgId = 0;
  const pending = new Map();
  const responses = []; // {requestId,url,status,mimeType}
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    } else if (m.method === 'Network.responseReceived') {
      const r = m.params.response;
      responses.push({ requestId: m.params.requestId, url: r.url, status: r.status, mimeType: r.mimeType });
    }
  };
  const cmd = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++msgId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await cmd('Page.enable');
  await cmd('Runtime.enable');
  const wantNet = recipe.recordNetwork || (recipe.steps || []).some((s) => s.grabBody);
  if (wantNet) await cmd('Network.enable');
  if (Array.isArray(recipe.viewport)) {
    await cmd('Emulation.setDeviceMetricsOverride', {
      width: recipe.viewport[0], height: recipe.viewport[1], deviceScaleFactor: 1, mobile: false,
    });
  }

  const results = [];
  for (const step of recipe.steps) {
    const r = { shot: step.shot };
    if (step.url) await cmd('Page.navigate', { url: step.url });
    await sleep(step.waitMs ?? 1500);

    for (const sel of step.clicks || []) {
      const x = await cmd('Runtime.evaluate', { expression: clickExpr(sel), returnByValue: true });
      (r.clicks ||= []).push({ sel, ok: x?.result?.value === true });
      await sleep(step.clickWaitMs ?? 800);
    }
    for (const sel of (Array.isArray(step.hover) ? step.hover : step.hover ? [step.hover] : [])) {
      const x = await cmd('Runtime.evaluate', { expression: hoverExpr(sel), returnByValue: true });
      (r.hover ||= []).push({ sel, ok: x?.result?.value === true });
      await sleep(step.clickWaitMs ?? 400);
    }
    if (step.eval) {
      const x = await cmd('Runtime.evaluate', { expression: step.eval, returnByValue: true, awaitPromise: true });
      r.eval = x?.result?.value;
    }
    if (step.grabBody) {
      const hit = [...responses].reverse().find((p) => p.url.includes(step.grabBody));
      if (hit) {
        try {
          const b = await cmd('Network.getResponseBody', { requestId: hit.requestId });
          r.body = { url: hit.url, status: hit.status, text: String(b.body).slice(0, 200000) };
        } catch (e) { r.body = { url: hit.url, error: e.message }; }
      } else r.body = { error: `无响应 URL 含 "${step.grabBody}"` };
    }
    if (step.shot) {
      const sp = { format: 'png' };
      if (step.fullPage) {
        const { cssContentSize } = await cmd('Page.getLayoutMetrics');
        sp.captureBeyondViewport = true;
        sp.clip = { x: 0, y: 0, width: Math.ceil(cssContentSize.width), height: Math.ceil(cssContentSize.height), scale: 1 };
      }
      const { data } = await cmd('Page.captureScreenshot', sp);
      const file = path.join(outDir, step.shot);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      r.file = file; r.bytes = fs.statSync(file).size;
    }
    results.push(r);
  }

  ws.close();
  console.log(JSON.stringify({ outDir, results }, null, 2));
  process.exit(0);
})().catch((e) => {
  console.error('capture 失败:', e.message);
  process.exit(1);
});
