import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_PATH = path.resolve(__dirname, '..', 'server.mjs');
const TEST_PORT = 18085;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

let child = null;

async function waitForServer(url, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/telemetry/history`);
      if (res.ok) return;
    } catch {
      // Retry until server binds
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Test server failed to start in time');
}

describe('Tailnet Command Center v2 API & Static Assets', () => {
  before(async () => {
    child = spawn(process.execPath, [SERVER_PATH], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(TEST_PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    await waitForServer(BASE_URL);
  });

  after(() => {
    if (child && !child.killed) {
      child.kill();
    }
  });

  it('serves updated index.html with Ops & Doctor link and sparklines', async () => {
    const res = await fetch(`${BASE_URL}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /\/ops\.html/);
    assert.match(html, /id="cpuSpark"/);
    assert.match(html, /id="gpuSpark"/);
    assert.match(html, /id="ramSpark"/);
  });

  it('serves ops.html, ops.css, and ops.js with correct content types', async () => {
    const [htmlRes, cssRes, jsRes] = await Promise.all([
      fetch(`${BASE_URL}/ops.html`),
      fetch(`${BASE_URL}/ops.css`),
      fetch(`${BASE_URL}/ops.js`),
    ]);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') || '', /application\/javascript/);
  });

  it('blocks path traversal outside public/', async () => {
    const res = await fetch(`${BASE_URL}/../server.mjs`);
    assert.equal(res.status, 404);
  });

  it('returns live telemetry and telemetry history ring buffer', async () => {
    const [telRes, histRes] = await Promise.all([
      fetch(`${BASE_URL}/api/telemetry`),
      fetch(`${BASE_URL}/api/telemetry/history`),
    ]);
    assert.equal(telRes.status, 200);
    const tel = await telRes.json();
    assert.ok(tel.hostname);
    assert.equal(typeof tel.cpu.utilPct, 'number');
    assert.equal(typeof tel.memory.usedPct, 'number');

    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.equal(hist.ok, true);
    assert.ok(Array.isArray(hist.points) && hist.points.length >= 1);
    assert.equal(typeof hist.points[0].cpuPct, 'number');
    assert.equal(typeof hist.points[0].ramPct, 'number');
  });

  it('returns ops tasks registry including doctor-cli', async () => {
    const res = await fetch(`${BASE_URL}/api/ops/tasks`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.tasks));
    const doctorTask = data.tasks.find((t) => t.id === 'doctor-cli');
    assert.ok(doctorTask, 'doctor-cli task should exist');
    assert.equal(doctorTask.exists, true);
  });

  it('runs 7-point doctor diagnostics and returns Chromebook quick-connect commands', async () => {
    const res = await fetch(`${BASE_URL}/api/ops/doctor?refresh=1`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.checks.length, 7);
    assert.equal(
      data.summary.pass + data.summary.warn + data.summary.fail,
      data.checks.length,
    );
    assert.ok(data.chromebook?.sshCmd?.startsWith('ssh '));
    assert.match(data.chromebook?.tuiCmd || '', /champc-tui\.sh/);
  });

  it('validates Wake-on-LAN payloads and sends valid magic packets', async () => {
    const badMac = await fetch(`${BASE_URL}/api/ops/wol`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mac: 'not-a-mac' }),
    });
    assert.equal(badMac.status, 400);

    const badPort = await fetch(`${BASE_URL}/api/ops/wol`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mac: 'AA:BB:CC:DD:EE:FF', port: 99999 }),
    });
    assert.equal(badPort.status, 400);

    const okWol = await fetch(`${BASE_URL}/api/ops/wol`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mac: '00:11:22:33:44:55', broadcast: '127.0.0.1', port: 9 }),
    });
    assert.equal(okWol.status, 200);
    const wolData = await okWol.json();
    assert.equal(wolData.ok, true);
    assert.equal(wolData.mac, '00:11:22:33:44:55');
  });

  it('rejects unknown ops tasks cleanly', async () => {
    const res = await fetch(`${BASE_URL}/api/ops/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'does-not-exist' }),
    });
    assert.equal(res.status, 400);
  });

  it('supports drops CRUD roundtrip cleanly', async () => {
    const createRes = await fetch(`${BASE_URL}/api/drops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'https://tailscale.com/test-drop-check' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.ok, true);
    assert.equal(created.drop.isUrl, true);

    const delRes = await fetch(`${BASE_URL}/api/drops/${encodeURIComponent(created.drop.id)}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    const deleted = await delRes.json();
    assert.equal(deleted.ok, true);
    assert.ok(!deleted.drops.some((d) => d.id === created.drop.id));
  });

  it('lists and switches Moonlight/Apollo streaming device profiles', async () => {
    const listRes = await fetch(`${BASE_URL}/api/streaming/profiles`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.ok, true);
    assert.ok(Array.isArray(listData.profiles) && listData.profiles.length >= 4);

    const prevActive = listData.activeId;
    const selRes = await fetch(`${BASE_URL}/api/streaming/profiles/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'chromebook' }),
    });
    assert.equal(selRes.status, 200);
    const selData = await selRes.json();
    assert.equal(selData.ok, true);
    assert.equal(selData.activeId, 'chromebook');

    const badRes = await fetch(`${BASE_URL}/api/streaming/profiles/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'invalid-device-id' }),
    });
    assert.equal(badRes.status, 400);

    // Restore original active profile
    await fetch(`${BASE_URL}/api/streaming/profiles/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: prevActive }),
    });
  });

  it('validates streaming benchmark payloads and lists benchmark history', async () => {
    const listRes = await fetch(`${BASE_URL}/api/streaming/benchmarks`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.ok, true);
    assert.ok(Array.isArray(listData.benchmarks));

    const badPeer = await fetch(`${BASE_URL}/api/streaming/benchmark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ peer: 'bad peer; rm -rf /' }),
    });
    assert.equal(badPeer.status, 400);
  });
});
