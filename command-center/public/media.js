const $ = (id) => document.getElementById(id);

let allVideos = [];
let activeFolder = 'ALL';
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

function playVideo(title, streamUrl, downloadUrl) {
  const card = $('playerCard');
  const player = $('videoPlayer');
  $('playerTitle').textContent = title;
  $('playerDownload').href = downloadUrl;
  player.src = streamUrl;
  card.classList.remove('hidden');
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  player.play().catch(() => {});
}

$('closePlayerBtn').addEventListener('click', () => {
  const player = $('videoPlayer');
  player.pause();
  player.removeAttribute('src');
  player.load();
  $('playerCard').classList.add('hidden');
});

async function loadFiles() {
  const res = await fetch('/api/files', { cache: 'no-store' });
  const data = await res.json();
  const files = data.files || [];
  $('fileCount').textContent = `${files.length} file${files.length === 1 ? '' : 's'}`;

  const list = $('fileList');
  if (!files.length) {
    list.innerHTML = '<li class="muted">No dropped files yet. Upload from your phone or PC above.</li>';
    return;
  }

  list.innerHTML = files
    .map((f) => {
      const enc = encodeURIComponent(f.name);
      return `
        <li class="media-item">
          <div class="media-meta">
            <div class="media-name">${escapeHtml(f.name)}</div>
            <div class="media-sub mono">${f.sizeMb} MB · ${formatDate(f.mtimeMs)}</div>
          </div>
          <div class="media-actions">
            ${f.isVideo ? `<button class="btn tiny primary" data-play-file="${enc}" data-title="${escapeHtml(f.name)}">Play</button>` : ''}
            <a class="btn tiny" href="/api/files/download/${enc}" download style="text-decoration:none;display:inline-flex;align-items:center;">Download</a>
            <button class="btn tiny danger" data-del-file="${enc}" aria-label="Delete file">×</button>
          </div>
        </li>
      `;
    })
    .join('');

  list.querySelectorAll('[data-play-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const enc = btn.getAttribute('data-play-file');
      playVideo(btn.getAttribute('data-title'), `/api/files/stream/${enc}`, `/api/files/download/${enc}`);
    });
  });

  list.querySelectorAll('[data-del-file]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const enc = btn.getAttribute('data-del-file');
      const res = await fetch(`/api/files/${enc}`, { method: 'DELETE' });
      const data = await res.json();
      showToast(data.message || 'Deleted.');
      loadFiles();
    });
  });
}

function uploadFile(file) {
  return new Promise((resolve, reject) => {
    const prog = $('uploadProgress');
    prog.classList.remove('hidden');
    $('uploadLabel').textContent = `Uploading ${file.name}…`;
    $('uploadPct').textContent = '0%';
    $('uploadBar').style.width = '0%';

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files/upload');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));

    const startTs = performance.now();
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        const sec = Math.max(0.1, (performance.now() - startTs) / 1000);
        const mbps = (e.loaded / 1024 ** 2 / sec).toFixed(1);
        $('uploadPct').textContent = `${pct}% (${mbps} MB/s)`;
        $('uploadBar').style.width = `${pct}%`;
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(JSON.parse(xhr.responseText));
      } else {
        reject(new Error(`Upload failed (HTTP ${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(file);
  });
}

async function handleSelectedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const file of files) {
    try {
      const res = await uploadFile(file);
      showToast(res.message || `Uploaded ${file.name}`);
    } catch (err) {
      showToast(err.message);
    }
  }
  $('uploadProgress').classList.add('hidden');
  $('fileInput').value = '';
  loadFiles();
}

$('fileInput').addEventListener('change', (e) => handleSelectedFiles(e.target.files));

const dz = $('dropzone');
dz.addEventListener('dragover', (e) => {
  e.preventDefault();
  dz.classList.add('dragover');
});
dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
dz.addEventListener('drop', (e) => {
  e.preventDefault();
  dz.classList.remove('dragover');
  handleSelectedFiles(e.dataTransfer.files);
});

async function loadVideos() {
  const res = await fetch('/api/media/videos', { cache: 'no-store' });
  const data = await res.json();
  allVideos = data.videos || [];
  renderFolderPills(data.folders || []);
  renderVideos();
}

function renderFolderPills(folders) {
  const container = $('folderPills');
  const items = ['ALL', ...folders];
  container.innerHTML = items
    .map(
      (f) =>
        `<button type="button" class="folder-pill ${f === activeFolder ? 'active' : ''}" data-folder="${escapeHtml(f)}">${escapeHtml(f === 'ALL' ? 'All Folders' : f)}</button>`,
    )
    .join('');

  container.querySelectorAll('[data-folder]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFolder = btn.getAttribute('data-folder');
      renderFolderPills(folders);
      renderVideos();
    });
  });
}

function renderVideos() {
  const q = $('videoSearch').value.trim().toLowerCase();
  const filtered = allVideos.filter((v) => {
    const folderOk = activeFolder === 'ALL' || v.folder === activeFolder;
    const queryOk = !q || v.name.toLowerCase().includes(q) || v.folder.toLowerCase().includes(q);
    return folderOk && queryOk;
  });

  $('videoCount').textContent = `${filtered.length} / ${allVideos.length} clips`;
  const list = $('videoList');

  if (!filtered.length) {
    list.innerHTML = '<li class="muted">No matching clips found.</li>';
    return;
  }

  list.innerHTML = filtered
    .slice(0, 80)
    .map((v) => {
      const enc = encodeURIComponent(v.relPath);
      return `
        <li class="media-item">
          <div class="media-meta">
            <div class="media-name">${escapeHtml(v.name)}</div>
            <div class="media-sub mono">${escapeHtml(v.folder)} · ${v.sizeMb} MB · ${formatDate(v.mtimeMs)}</div>
          </div>
          <div class="media-actions">
            <button class="btn tiny primary" data-stream="${enc}" data-title="${escapeHtml(v.name)}">Stream</button>
            <a class="btn tiny" href="/api/media/download?path=${enc}" download style="text-decoration:none;display:inline-flex;align-items:center;">Save</a>
          </div>
        </li>
      `;
    })
    .join('');

  list.querySelectorAll('[data-stream]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const enc = btn.getAttribute('data-stream');
      playVideo(btn.getAttribute('data-title'), `/api/media/stream?path=${enc}`, `/api/media/download?path=${enc}`);
    });
  });
}

$('videoSearch').addEventListener('input', renderVideos);

loadFiles();
loadVideos();
