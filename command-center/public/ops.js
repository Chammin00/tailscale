const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderSparkline(svgEl, values, strokeColor, fillColor) {
  if (!svgEl) return;
  const clean = values.map((v) => (typeof v === 'number' && !Number.isNaN(v) ? Math.max(0, Math.min(100, v)) : 0));
  if (clean.length < 2) {
    svgEl.innerHTML = `<line x1="0" y1="54" x2="240" y2="54" stroke="${strokeColor}" stroke-opacity="0.35" stroke-width="1.5" />`;
    return;
  }
  const w = 240;
  const h = 56;
  const step = w / (clean.length - 1);
  const pts = clean.map((v, i) => {
    const x = (i * step).toFixed(1);
    const y = (h - 4 - (v / 100) * (h - 8)).toFixed(1);
    return `${x},${y}`;
  });
  const line = pts.join(' ');
  const area = `0,${h} ${line} ${w},${h}`;
  svgEl.innerHTML = `
    <polygon points="${area}" fill="${fillColor}" />
    <polyline points="${line}" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
  `;
}

let cachedChampcMac = '';

async function fetchDoctor(force = false) {
  try {
    const res = await fetch(`/api/ops/doctor${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('Doctor request failed');
    const data = await res.json();

    const issues = (data.summary?.warn || 0) + (data.summary?.fail || 0);
    $('passCountPill').textContent = `${data.summary?.pass || 0} pass`;
    $('issueCountPill').textContent = `${issues} ${issues === 1 ? 'issue' : 'issues'}`;
    $('issueCountPill').className = issues > 0 ? 'pill warn mono' : 'pill ok mono';
    $('opsDot').className = data.summary?.fail > 0 ? 'status-dot offline' : 'status-dot online';
    $('opsMeta').textContent = `CHAMPC · ${data.chromebook?.hostIp || ''} · ${data.checks?.length || 0} checks`;
    $('doctorCheckedAt').textContent = `Checked ${new Date(data.checkedAt).toLocaleTimeString()}`;

    const grid = $('doctorGrid');
    grid.innerHTML = (data.checks || [])
      .map((c) => {
        const dotClass = c.status === 'pass' ? 'online' : c.status === 'fail' ? 'offline' : '';
        return `
          <div class="doc-item ${escapeHtml(c.status)}">
            <div class="doc-top">
              <div class="doc-title">
                <span class="status-dot ${dotClass}"></span>
                <span>${escapeHtml(c.title)}</span>
              </div>
              <span class="doc-cat">${escapeHtml(c.category)}</span>
            </div>
            <div class="doc-detail mono">${escapeHtml(c.detail)}</div>
            ${c.fixHint ? `<div class="doc-fix">${escapeHtml(c.fixHint)}</div>` : ''}
          </div>
        `;
      })
      .join('');

    renderChromebookCommands(data.chromebook);
  } catch {
    $('opsDot').className = 'status-dot offline';
    $('opsMeta').textContent = 'Doctor probe failed';
  }
}

function renderChromebookCommands(cb) {
  if (!cb) return;
  const items = [
    { label: 'SSH into CHAMPC (alias)', cmd: cb.aliasCmd },
    { label: 'SSH direct IP', cmd: cb.sshCmd },
    { label: 'Launch Chromebook TUI', cmd: cb.tuiCmd },
    { label: 'Tunnel Command Center (:8085)', cmd: cb.tunnelCommandCenter },
    { label: 'Tunnel Local Ollama (:11434)', cmd: cb.tunnelOllama },
  ];
  const container = $('chromebookCmdList');
  container.innerHTML = items
    .map(
      (item) => `
        <div class="cmd-item">
          <div class="cmd-meta">
            <div class="cmd-label">${escapeHtml(item.label)}</div>
            <div class="cmd-code mono">${escapeHtml(item.cmd)}</div>
          </div>
          <button class="btn tiny primary" type="button" data-copy-cmd="${encodeURIComponent(item.cmd)}">Copy</button>
        </div>
      `,
    )
    .join('');

  container.querySelectorAll('[data-copy-cmd]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cmd = decodeURIComponent(btn.getAttribute('data-copy-cmd') || '');
      try {
        await navigator.clipboard.writeText(cmd);
        showToast('Command copied to clipboard.');
      } catch {
        showToast(cmd);
      }
    });
  });
}

async function fetchSparklines() {
  try {
    const res = await fetch('/api/telemetry/history', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const pts = data.points || [];
    if (!pts.length) return;
    const last = pts[pts.length - 1];

    $('sparkMeta').textContent = `${pts.length} samples · live`;
    $('sparkCpuVal').textContent = `${last.cpuPct ?? 0}%`;
    $('sparkGpuVal').textContent = last.gpuPct !== null && last.gpuPct !== undefined ? `${last.gpuPct}%` : 'N/A';
    $('sparkRamVal').textContent = `${last.ramPct ?? 0}%`;

    renderSparkline($('sparkCpuSvg'), pts.map((p) => p.cpuPct), '#22d3ee', 'rgba(34, 211, 238, 0.14)');
    renderSparkline($('sparkGpuSvg'), pts.map((p) => p.gpuPct ?? 0), '#34d399', 'rgba(52, 211, 153, 0.14)');
    renderSparkline($('sparkRamSvg'), pts.map((p) => p.ramPct), '#f59e0b', 'rgba(245, 158, 11, 0.14)');
  } catch {
    // Ignore transient errors
  }
}

let renderedTasksOnce = false;

async function fetchOpsTasks() {
  try {
    const res = await fetch('/api/ops/tasks', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();

    if (!renderedTasksOnce && Array.isArray(data.tasks)) {
      renderedTasksOnce = true;
      const grid = $('opsTaskGrid');
      grid.innerHTML = data.tasks
        .map(
          (t) => `
            <button class="btn ops-task-btn ${t.exists ? 'primary' : ''}" type="button" data-ops-task="${escapeHtml(t.id)}" ${t.exists ? '' : 'disabled'}>
              <span>${escapeHtml(t.label)}</span>
              <span class="ops-task-desc">${escapeHtml(t.description)}</span>
            </button>
          `,
        )
        .join('');

      grid.querySelectorAll('[data-ops-task]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const task = btn.getAttribute('data-ops-task');
          const runRes = await fetch('/api/ops/run', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ task }),
          });
          const runData = await runRes.json();
          showToast(runData.message || 'Task triggered.');
          fetchOpsTasks();
        });
      });
    }

    const job = data.job;
    if (job) {
      const badge = $('opsJobBadge');
      const stopBtn = $('stopOpsJobBtn');
      if (job.running) {
        badge.textContent = `Running · ${job.name}`;
        badge.className = 'pill ok mono';
        stopBtn.classList.remove('hidden');
      } else if (job.exitCode === 0) {
        badge.textContent = `Done · ${job.name}`;
        badge.className = 'pill ok mono';
        stopBtn.classList.add('hidden');
      } else if (job.exitCode !== null) {
        badge.textContent = `Exit ${job.exitCode} · ${job.name}`;
        badge.className = 'pill warn mono';
        stopBtn.classList.add('hidden');
      } else {
        badge.textContent = 'Idle';
        badge.className = 'pill mono';
        stopBtn.classList.add('hidden');
      }

      if (job.logs && job.logs.length) {
        const box = $('opsLogBox');
        box.textContent = job.logs.join('\n');
        box.scrollTop = box.scrollHeight;
      }
    }
  } catch {
    // Ignore transient errors
  }
}

async function hydrateChampcMac() {
  try {
    const res = await fetch('/api/streaming/status', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data.macAddress) {
      cachedChampcMac = data.macAddress;
      if (!$('wolMacInput').value) {
        $('wolMacInput').value = data.macAddress;
      }
    }
  } catch {
    // Ignore
  }
}

$('refreshDoctorBtn').addEventListener('click', async () => {
  await fetchDoctor(true);
  showToast('Doctor diagnostics refreshed.');
});

$('stopOpsJobBtn').addEventListener('click', async () => {
  const res = await fetch('/api/ops/stop', { method: 'POST' });
  const data = await res.json();
  showToast(data.message || 'Stop signal sent.');
  fetchOpsTasks();
});

$('fillChampcMacBtn').addEventListener('click', () => {
  if (!cachedChampcMac) return showToast('CHAMPC MAC unavailable.');
  $('wolMacInput').value = cachedChampcMac;
  showToast(`Loaded CHAMPC MAC (${cachedChampcMac}).`);
});

$('wolForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const mac = $('wolMacInput').value.trim();
  const broadcast = $('wolBroadcastInput').value.trim() || '255.255.255.255';
  const port = Number($('wolPortInput').value || 9);
  const res = await fetch('/api/ops/wol', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mac, broadcast, port }),
  });
  const data = await res.json();
  showToast(data.message || (data.ok ? 'WoL packet sent.' : 'WoL failed.'));
});

async function fetchStreamingProfiles() {
  try {
    const res = await fetch('/api/streaming/profiles', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const profiles = data.profiles || [];
    const active = profiles.find((p) => p.id === data.activeId) || profiles[0];

    if (active) {
      $('activeProfileBadge').textContent = `Active · ${active.device}`;
      $('activeProfileMeta').textContent = `${active.resolution} @ ${active.fps} FPS · ${active.bitrateMbps} Mbps · ${active.codec}`;
    }

    const grid = $('profileGrid');
    grid.innerHTML = profiles
      .map((p) => {
        const isActive = p.id === data.activeId;
        const summary = `${p.name}: ${p.resolution} ${p.fps}fps ${p.bitrateMbps}Mbps ${p.codec} HDR=${p.hdr ? 'On' : 'Off'}`;
        return `
          <div class="profile-card ${isActive ? 'active' : ''}">
            <div class="doc-top">
              <span class="doc-title">${escapeHtml(p.name)}</span>
              <span class="doc-cat">${isActive ? 'ACTIVE' : escapeHtml(p.device)}</span>
            </div>
            <div class="profile-specs mono">
              <span class="session-tag live">${escapeHtml(p.resolution)}</span>
              <span class="session-tag">${escapeHtml(String(p.fps))} FPS</span>
              <span class="session-tag">${escapeHtml(String(p.bitrateMbps))} Mbps</span>
              <span class="session-tag">${escapeHtml(p.codec)}</span>
              <span class="session-tag">${p.hdr ? 'HDR On' : 'SDR'}</span>
            </div>
            <div class="doc-detail">${escapeHtml(p.notes)}</div>
            <div class="inline-actions">
              <button class="btn tiny ${isActive ? '' : 'primary'}" type="button" data-select-profile="${escapeHtml(p.id)}" ${isActive ? 'disabled' : ''}>${isActive ? 'Selected' : 'Set Active'}</button>
              <button class="btn tiny" type="button" data-copy-preset="${encodeURIComponent(summary)}">Copy Preset</button>
            </div>
          </div>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-select-profile]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-select-profile');
        const selRes = await fetch('/api/streaming/profiles/select', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
        });
        const selData = await selRes.json();
        showToast(selData.message || 'Profile updated.');
        fetchStreamingProfiles();
      });
    });

    grid.querySelectorAll('[data-copy-preset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const txt = decodeURIComponent(btn.getAttribute('data-copy-preset') || '');
        try {
          await navigator.clipboard.writeText(txt);
          showToast('Moonlight preset copied.');
        } catch {
          showToast(txt);
        }
      });
    });
  } catch {
    // Ignore transient errors
  }
}

async function hydrateBenchmarkPeers() {
  try {
    const res = await fetch('/api/telemetry', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const peers = data.tailnet?.peers || [];
    const sel = $('benchPeerSelect');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = peers.length
      ? peers
          .map(
            (p) =>
              `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)} (${p.online ? 'online' : 'offline'})</option>`,
          )
          .join('')
      : '<option value="champc">champc</option>';
    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    }
  } catch {
    // Ignore
  }
}

function renderBenchmarks(list) {
  const container = $('benchList');
  if (!container) return;
  if (!list.length) {
    container.innerHTML = '<div class="muted">No benchmarks recorded yet. Pick a peer above and tap Run Benchmark.</div>';
    return;
  }
  container.innerHTML = list
    .map((b) => {
      const time = new Date(b.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const metrics =
        b.received > 0
          ? `${b.avgMs} ms avg (min ${b.minMs} / max ${b.maxMs} / jitter ${b.jitterMs} ms) · ${b.route}`
          : 'Unreachable (0 replies)';
      return `
        <div class="bench-row">
          <div class="bench-left">
            <span class="grade-badge grade-${escapeHtml(b.grade)} mono">${escapeHtml(b.grade)}</span>
            <div>
              <div class="cmd-label">${escapeHtml(b.peer)} · ${escapeHtml(b.verdict)}</div>
              <div class="doc-detail mono">${escapeHtml(metrics)}</div>
            </div>
          </div>
          <span class="muted mono">${escapeHtml(time)}</span>
        </div>
      `;
    })
    .join('');
}

async function fetchBenchmarks() {
  try {
    const res = await fetch('/api/streaming/benchmarks', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    renderBenchmarks(data.benchmarks || []);
  } catch {
    // Ignore
  }
}

$('benchForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const peer = $('benchPeerSelect')?.value || '';
  if (!peer) return showToast('Select a peer first.');
  const btn = $('runBenchBtn');
  btn.disabled = true;
  btn.textContent = 'Pinging…';
  try {
    const res = await fetch('/api/streaming/benchmark', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ peer, count: 4 }),
    });
    const data = await res.json();
    showToast(data.message || 'Benchmark complete.');
    if (Array.isArray(data.benchmarks)) {
      renderBenchmarks(data.benchmarks);
    } else {
      fetchBenchmarks();
    }
  } catch {
    showToast('Benchmark failed.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run Benchmark';
  }
});

fetchDoctor(false);
fetchSparklines();
fetchOpsTasks();
hydrateChampcMac();
fetchStreamingProfiles();
hydrateBenchmarkPeers();
fetchBenchmarks();
setInterval(fetchSparklines, 3000);
setInterval(fetchOpsTasks, 2500);
