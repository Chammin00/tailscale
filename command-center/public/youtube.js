const $ = (id) => document.getElementById(id);

let currentBucket = 'ready';
let currentVideos = [];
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

function formatDate(ms) {
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function playShort(name) {
  const enc = encodeURIComponent(name);
  const streamUrl = `/api/yt/stream?bucket=${currentBucket}&file=${enc}`;
  const dlUrl = `/api/yt/download?bucket=${currentBucket}&file=${enc}`;
  $('playerTitle').textContent = name;
  $('playerDownload').href = dlUrl;
  const player = $('shortPlayer');
  player.src = streamUrl;
  $('playerCard').classList.remove('hidden');
  $('playerCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  player.play().catch(() => {});
}

$('closePlayerBtn').addEventListener('click', () => {
  const player = $('shortPlayer');
  player.pause();
  player.removeAttribute('src');
  player.load();
  $('playerCard').classList.add('hidden');
});

async function pollStatus() {
  try {
    const res = await fetch('/api/yt/status', { cache: 'no-store' });
    const data = await res.json();
    if (!data.ok) return;

    $('studioMeta').textContent = `automate my day · ${data.readyCount} ready · ${data.uploadedCount} uploaded`;
    $('tabReady').textContent = `Ready (${data.readyCount})`;
    $('tabUploaded').textContent = `Uploaded (${data.uploadedCount})`;

    const job = data.job || {};
    const badge = $('jobBadge');
    const dot = $('jobDot');
    const stopBtn = $('stopJobBtn');

    if (job.running) {
      badge.textContent = `Running: ${job.name}`;
      badge.className = 'pill ok mono';
      dot.className = 'status-dot';
      stopBtn.classList.remove('hidden');
    } else {
      badge.textContent = job.id ? `${job.name} (exit ${job.exitCode})` : 'Idle';
      badge.className = job.exitCode && job.exitCode !== 0 ? 'pill warn mono' : 'pill mono';
      dot.className = 'status-dot online';
      stopBtn.classList.add('hidden');
    }

    if (Array.isArray(job.logs) && job.logs.length) {
      const box = $('logBox');
      box.textContent = job.logs.join('\n');
      box.scrollTop = box.scrollHeight;
    }
  } catch {
    // Ignore transient poll failure
  }
}

async function loadBucket(bucket) {
  currentBucket = bucket;
  $('tabReady').classList.toggle('active', bucket === 'ready');
  $('tabUploaded').classList.toggle('active', bucket === 'uploaded');
  const res = await fetch(`/api/yt/videos?bucket=${bucket}`, { cache: 'no-store' });
  const data = await res.json();
  currentVideos = data.videos || [];
  renderShorts();
}

function renderShorts() {
  const q = $('shortSearch').value.trim().toLowerCase();
  const filtered = currentVideos.filter((v) => !q || v.name.toLowerCase().includes(q));
  const list = $('shortsList');

  if (!filtered.length) {
    list.innerHTML = '<li class="muted">No matching Shorts in this folder.</li>';
    return;
  }

  list.innerHTML = filtered
    .slice(0, 60)
    .map((v) => {
      const enc = encodeURIComponent(v.name);
      return `
        <li class="media-item">
          <div class="media-meta">
            <div class="media-name">${escapeHtml(v.name)}</div>
            <div class="media-sub mono">${v.sizeMb} MB · ${formatDate(v.mtimeMs)}</div>
          </div>
          <div class="media-actions">
            <button class="btn tiny primary" data-play="${escapeHtml(v.name)}">Preview</button>
            <a class="btn tiny" href="/api/yt/download?bucket=${currentBucket}&file=${enc}" download style="text-decoration:none;display:inline-flex;align-items:center;">Save</a>
          </div>
        </li>
      `;
    })
    .join('');

  list.querySelectorAll('[data-play]').forEach((btn) => {
    btn.addEventListener('click', () => playShort(btn.getAttribute('data-play')));
  });
}

document.querySelectorAll('[data-task]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const task = btn.getAttribute('data-task');
    btn.disabled = true;
    try {
      const res = await fetch('/api/yt/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task }),
      });
      const data = await res.json();
      showToast(data.message || 'Started.');
      pollStatus();
    } finally {
      btn.disabled = false;
    }
  });
});

$('stopJobBtn').addEventListener('click', async () => {
  const res = await fetch('/api/yt/stop', { method: 'POST' });
  const data = await res.json();
  showToast(data.message || 'Stopped.');
  pollStatus();
});

$('tabReady').addEventListener('click', () => loadBucket('ready'));
$('tabUploaded').addEventListener('click', () => loadBucket('uploaded'));
$('shortSearch').addEventListener('input', renderShorts);

pollStatus();
loadBucket('ready');
setInterval(pollStatus, 2500);
