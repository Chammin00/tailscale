const $ = (id) => document.getElementById(id);

let allGames = [];
let autoTimer = null;
let currentBlobUrl = null;
let toastTimer = null;

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function takeSnapshot() {
  const btn = $('snapBtn');
  btn.disabled = true;
  const start = performance.now();
  try {
    const res = await fetch(`/api/screen/peek?w=1280&t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    if (currentBlobUrl) URL.revokeObjectURL(currentBlobUrl);
    currentBlobUrl = URL.createObjectURL(blob);

    const img = $('peekImg');
    img.src = currentBlobUrl;
    img.classList.remove('hidden');
    $('peekPlaceholder').classList.add('hidden');
    $('saveSnapBtn').href = currentBlobUrl;

    const ms = Math.round(performance.now() - start);
    const kb = Math.round(blob.size / 1024);
    const time = new Date().toLocaleTimeString();
    $('peekMeta').textContent = `Updated ${time} · ${kb} KB · ${ms} ms`;
  } catch (err) {
    $('peekMeta').textContent = `Snapshot failed: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
}

$('snapBtn').addEventListener('click', takeSnapshot);

$('autoRefreshSelect').addEventListener('change', (e) => {
  clearInterval(autoTimer);
  autoTimer = null;
  const ms = Number(e.target.value);
  if (ms > 0) {
    takeSnapshot();
    autoTimer = setInterval(takeSnapshot, ms);
    showToast(`Auto-refresh enabled (${ms / 1000}s).`);
  } else {
    showToast('Auto-refresh off.');
  }
});

async function loadLauncher() {
  const res = await fetch('/api/launcher/games', { cache: 'no-store' });
  const data = await res.json();
  allGames = data.games || [];

  const quickRow = $('quickAppRow');
  quickRow.innerHTML = (data.quickApps || [])
    .map(
      (a) =>
        `<button class="btn compact" data-quick-id="${escapeHtml(a.id)}">${escapeHtml(a.name)}</button>`,
    )
    .join('');

  quickRow.querySelectorAll('[data-quick-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const quickId = btn.getAttribute('data-quick-id');
      btn.disabled = true;
      try {
        const r = await fetch('/api/launcher/launch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ quickId }),
        });
        const d = await r.json();
        showToast(d.message || 'Launched.');
      } finally {
        btn.disabled = false;
      }
    });
  });

  renderGames();
}

function renderGames() {
  const q = $('gameSearch').value.trim().toLowerCase();
  const filtered = allGames.filter((g) => !q || g.name.toLowerCase().includes(q));
  $('gameCount').textContent = `${filtered.length} / ${allGames.length} games`;

  const grid = $('gameGrid');
  if (!filtered.length) {
    grid.innerHTML = '<p class="muted">No matching Steam games.</p>';
    return;
  }

  grid.innerHTML = filtered
    .map(
      (g) => `
      <div class="game-card">
        <div>
          <div class="game-title">${escapeHtml(g.name)}</div>
          <div class="game-id mono">AppID ${escapeHtml(g.appId)}</div>
        </div>
        <button class="btn tiny primary" data-appid="${escapeHtml(g.appId)}" data-name="${escapeHtml(g.name)}">Launch</button>
      </div>
    `,
    )
    .join('');

  grid.querySelectorAll('[data-appid]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const appId = btn.getAttribute('data-appid');
      const name = btn.getAttribute('data-name');
      btn.disabled = true;
      try {
        const r = await fetch('/api/launcher/launch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ appId }),
        });
        const d = await r.json();
        showToast(d.ok ? `Launching ${name}…` : d.message || 'Launch failed.');
      } finally {
        btn.disabled = false;
      }
    });
  });
}

$('gameSearch').addEventListener('input', renderGames);

loadLauncher();
