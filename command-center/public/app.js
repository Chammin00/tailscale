const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function formatUptime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m up` : `${m}m up`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function fetchTelemetry() {
  try {
    const res = await fetch('/api/telemetry', { cache: 'no-store' });
    if (!res.ok) throw new Error('Telemetry error');
    const data = await res.json();

    $('liveDot').className = 'status-dot online';
    $('hostTitle').textContent = data.hostname || 'CHAMPC';
    const selfIp = data.tailnet?.self?.ip || '';
    const selfDns = data.tailnet?.self?.dnsName || '';
    $('hostMeta').textContent = selfDns ? `${selfDns} · ${selfIp}` : selfIp;
    $('uptimeBadge').textContent = formatUptime(data.uptimeSec || 0);

    const sBadge = $('sunshineBadge');
    if (data.sunshine?.online) {
      sBadge.textContent = `Sunshine · ${data.sunshine.state === 'SUNSHINE_SERVER_FREE' ? 'Ready' : data.sunshine.state}`;
      sBadge.className = 'pill ok';
    } else {
      sBadge.textContent = 'Sunshine · Offline';
      sBadge.className = 'pill warn';
    }

    $('cpuVal').textContent = `${data.cpu.utilPct}%`;
    $('cpuBar').style.width = `${data.cpu.utilPct}%`;
    $('cpuMeta').textContent = `${data.cpu.cores} logical cores`;

    $('ramVal').textContent = `${data.memory.usedPct}%`;
    $('ramBar').style.width = `${data.memory.usedPct}%`;
    $('ramMeta').textContent = `${data.memory.usedGb} / ${data.memory.totalGb} GB`;

    if (data.gpu) {
      $('gpuName').textContent = data.gpu.name;
      $('gpuVal').textContent = `${data.gpu.utilPct}%`;
      $('gpuBar').style.width = `${data.gpu.utilPct}%`;
      $('gpuMeta').textContent = `${data.gpu.tempC} °C · ${data.gpu.vramUsedMb} / ${data.gpu.vramTotalMb} MB VRAM`;
    } else {
      $('gpuName').textContent = 'GPU unavailable';
    }

    renderPeers(data.tailnet);
  } catch {
    $('liveDot').className = 'status-dot offline';
  }
}

function renderPeers(tailnet) {
  const peers = tailnet?.peers || [];
  const onlineCount = peers.filter((p) => p.online).length;
  $('peerCount').textContent = `${onlineCount}/${peers.length} online`;

  const container = $('peerList');
  if (peers.length === 0) {
    container.innerHTML = '<p class="muted">No Tailnet peers reported.</p>';
    return;
  }

  container.innerHTML = peers
    .map((p) => {
      const dotClass = p.online ? 'online' : 'offline';
      const route = p.curAddr ? 'Direct' : p.relay ? `DERP (${p.relay})` : p.online ? 'Idle' : 'Offline';
      return `
        <div class="peer">
          <div class="peer-info">
            <div class="peer-name">
              <span class="status-dot ${dotClass}"></span>
              <span>${escapeHtml(p.name)}</span>
            </div>
            <div class="peer-sub mono">${escapeHtml(p.ip)} · ${escapeHtml(p.os)} · ${escapeHtml(route)}</div>
          </div>
          <button class="btn tiny" data-ping="${escapeHtml(p.name)}">Ping</button>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-ping]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const peer = btn.getAttribute('data-ping');
      btn.disabled = true;
      btn.textContent = '…';
      try {
        const res = await fetch('/api/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'ping-peer', peer }),
        });
        const data = await res.json();
        const firstLine = (data.message || '').split(/\r?\n/)[0];
        showToast(firstLine || `Ping ${peer}: no reply`);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Ping';
      }
    });
  });
}

async function fetchDrops() {
  const res = await fetch('/api/drops', { cache: 'no-store' });
  if (!res.ok) return;
  const data = await res.json();
  renderDrops(data.drops || []);
}

function renderDrops(drops) {
  const list = $('dropList');
  if (!drops.length) {
    list.innerHTML = '<li class="muted">No saved drops yet. Paste a link or note above.</li>';
    return;
  }

  list.innerHTML = drops
    .map((d) => {
      const time = new Date(d.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const safe = escapeHtml(d.text);
      const body = d.isUrl ? `<a href="${safe}" target="_blank" rel="noopener noreferrer">${safe}</a>` : safe;
      return `
        <li class="drop-item">
          <div class="drop-text">
            ${body}
            <span class="drop-meta mono">${time}</span>
          </div>
          <div class="drop-item-actions">
            <button class="btn tiny" data-copy="${encodeURIComponent(d.text)}">Copy</button>
            <button class="btn tiny danger" data-del="${escapeHtml(d.id)}" aria-label="Delete drop">×</button>
          </div>
        </li>
      `;
    })
    .join('');

  list.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = decodeURIComponent(btn.getAttribute('data-copy') || '');
      try {
        await navigator.clipboard.writeText(text);
        showToast('Copied to this device clipboard.');
      } catch {
        $('dropInput').value = text;
        showToast('Loaded into input box.');
      }
    });
  });

  list.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del');
      const res = await fetch(`/api/drops/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json();
      renderDrops(data.drops || []);
    });
  });
}

document.querySelectorAll('[data-action]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const action = btn.getAttribute('data-action');
    if (action === 'lock' && !confirm('Lock CHAMPC right now?')) return;
    if (action === 'key-alt-f4' && !confirm('Send Alt+F4 to close the active window on CHAMPC?')) return;
    btn.disabled = true;
    try {
      const res = await fetch('/api/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      showToast(data.message || 'Done.');
    } catch {
      showToast('Action failed.');
    } finally {
      btn.disabled = false;
    }
  });
});

$('dropForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('dropInput');
  const text = input.value.trim();
  if (!text) return;
  const res = await fetch('/api/drops', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const data = await res.json();
  if (data.ok) {
    input.value = '';
    renderDrops(data.drops || []);
    showToast('Drop saved.');
  }
});

$('pushClipBtn').addEventListener('click', async () => {
  const text = $('dropInput').value.trim();
  if (!text) return showToast('Enter text first.');
  const res = await fetch('/api/clipboard/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const data = await res.json();
  showToast(data.message || 'Sent to PC clipboard.');
});

$('pullClipBtn').addEventListener('click', async () => {
  const res = await fetch('/api/clipboard/pull', { cache: 'no-store' });
  const data = await res.json();
  if (!data.text) return showToast('PC clipboard is empty.');
  $('dropInput').value = data.text;
  try {
    await navigator.clipboard.writeText(data.text);
    showToast('Pulled PC clipboard into this device.');
  } catch {
    showToast('Pulled PC clipboard into box.');
  }
});

$('openUrlBtn').addEventListener('click', async () => {
  const url = $('dropInput').value.trim();
  if (!/^https?:\/\//i.test(url)) return showToast('Enter a full http:// or https:// URL.');
  const res = await fetch('/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'open-url', url }),
  });
  const data = await res.json();
  showToast(data.message || 'Opened on PC.');
});

let streamHubData = null;
let streamRouteMode = 'tailscale'; // 'tailscale' | 'lan'

async function fetchStreamingHub(force = false) {
  try {
    const res = await fetch(`/api/streaming/status${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
    if (!res.ok) return;
    streamHubData = await res.json();
    renderStreamingHub();
  } catch {
    // Ignore transient errors
  }
}

function renderStreamingHub() {
  const data = streamHubData;
  if (!data) return;

  const awayBadge = $('awayModeBadge');
  if (data.awayModeActive) {
    awayBadge.textContent = 'Away Mode · ON';
    awayBadge.className = 'pill ok';
  } else {
    awayBadge.textContent = `Plan · ${data.powerPlan || 'Normal'}`;
    awayBadge.className = 'pill';
  }

  const duoBadge = $('duoStatusBadge');
  if (data.duoStatus === 'Running') {
    duoBadge.textContent = 'Duo · Running';
    duoBadge.className = 'pill ok';
  } else if (data.duoInstalled) {
    duoBadge.textContent = `Duo · ${data.duoStatus}`;
    duoBadge.className = 'pill warn';
  } else {
    duoBadge.textContent = 'Duo · Not Installed';
    duoBadge.className = 'pill warn';
  }

  const hostIp = streamRouteMode === 'tailscale' ? data.tailscaleIp : data.lanIp;
  $('netModeToggleBtn').textContent = streamRouteMode === 'tailscale' ? 'Route: Tailscale' : 'Route: Home Wi-Fi';
  const macBtn = $('copyMacBtn');
  if (macBtn) {
    macBtn.textContent = data.macAddress ? `MAC ${data.macAddress}` : 'MAC · N/A';
    macBtn.disabled = !data.macAddress;
  }
  $('streamSummaryMeta').textContent = `Host ${hostIp} · Tap Copy to paste into Moonlight / Artemis`;

  const list = $('streamSessionList');
  list.innerHTML = (data.sessions || [])
    .map((s) => {
      const endpoint = s.port === 47989 ? hostIp : `${hostIp}:${s.port}`;
      const dotClass = s.listening ? 'online' : s.accountReady ? '' : 'offline';
      const stateLabel = s.listening ? 'Live' : s.accountReady ? 'Account Ready' : 'Run Setup';
      const tagClass = s.listening ? 'live' : 'pending';
      return `
        <div class="peer">
          <div class="peer-info">
            <div class="peer-name">
              <span class="status-dot ${dotClass}"></span>
              <span>${escapeHtml(s.name)}</span>
              <span class="session-tag ${tagClass}">${escapeHtml(stateLabel)}</span>
            </div>
            <div class="peer-sub mono">${escapeHtml(endpoint)} · ${escapeHtml(s.devices)}</div>
          </div>
          <button class="btn tiny primary" data-copy-endpoint="${escapeHtml(endpoint)}" data-session-name="${escapeHtml(s.name)}">Copy</button>
        </div>
      `;
    })
    .join('');

  list.querySelectorAll('[data-copy-endpoint]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ep = btn.getAttribute('data-copy-endpoint') || '';
      const name = btn.getAttribute('data-session-name') || 'Session';
      try {
        await navigator.clipboard.writeText(ep);
        showToast(`Copied ${name} (${ep}) for Moonlight.`);
      } catch {
        $('dropInput').value = ep;
        showToast(`Loaded ${ep} into input box.`);
      }
    });
  });
}

$('copyMacBtn')?.addEventListener('click', async () => {
  const mac = streamHubData?.macAddress || '';
  if (!mac) return;
  try {
    await navigator.clipboard.writeText(mac);
    showToast(`Copied CHAMPC MAC (${mac}).`);
  } catch {
    $('dropInput').value = mac;
    showToast(`Loaded MAC ${mac} into input box.`);
  }
});

$('netModeToggleBtn')?.addEventListener('click', () => {
  streamRouteMode = streamRouteMode === 'tailscale' ? 'lan' : 'tailscale';
  renderStreamingHub();
});

$('refreshStreamBtn')?.addEventListener('click', async () => {
  await fetchStreamingHub(true);
  showToast('Streaming hub refreshed.');
});

function renderMiniSpark(svgEl, values, color, fill) {
  if (!svgEl) return;
  const clean = values.map((v) => (typeof v === 'number' && !Number.isNaN(v) ? Math.max(0, Math.min(100, v)) : 0));
  if (clean.length < 2) return;
  const w = 180;
  const h = 28;
  const step = w / (clean.length - 1);
  const pts = clean.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / 100) * (h - 4)).toFixed(1)}`).join(' ');
  svgEl.innerHTML = `<polygon points="0,${h} ${pts} ${w},${h}" fill="${fill}" /><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />`;
}

async function fetchTelemetryHistory() {
  try {
    const res = await fetch('/api/telemetry/history', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const pts = data.points || [];
    if (pts.length < 2) return;
    renderMiniSpark($('cpuSpark'), pts.map((p) => p.cpuPct), '#22d3ee', 'rgba(34, 211, 238, 0.12)');
    renderMiniSpark($('gpuSpark'), pts.map((p) => p.gpuPct ?? 0), '#34d399', 'rgba(52, 211, 153, 0.12)');
    renderMiniSpark($('ramSpark'), pts.map((p) => p.ramPct), '#f59e0b', 'rgba(245, 158, 11, 0.12)');
  } catch {
    // Ignore transient errors
  }
}

fetchTelemetry();
fetchTelemetryHistory();
fetchDrops();
fetchStreamingHub();
setInterval(fetchTelemetry, 3000);
setInterval(fetchTelemetryHistory, 4000);
setInterval(() => fetchStreamingHub(false), 12000);
