const $ = (id) => document.getElementById(id);

let activeController = null;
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

function formatText(raw) {
  const parts = String(raw || '').split(/```/);
  return parts
    .map((p, idx) => {
      if (idx % 2 === 1) {
        const nl = p.indexOf('\n');
        const code = nl >= 0 ? p.slice(nl + 1) : p;
        return `<pre><code>${escapeHtml(code)}</code></pre>`;
      }
      return escapeHtml(p).replace(/`([^`]+)`/g, '<code>$1</code>');
    })
    .join('');
}

async function refreshStatus() {
  const res = await fetch('/api/notes/status', { cache: 'no-store' });
  const data = await res.json();
  if (!data.ok) return;

  if (data.fileCount > 0) {
    $('indexMeta').textContent = `${data.fileCount} files · ${data.chunkCount} chunks indexed locally`;
  } else {
    $('indexMeta').textContent = 'Not indexed yet — tap Index Notes';
  }

  const sel = $('folderSelect');
  const prev = sel.value || 'ALL';
  const folders = Object.entries(data.folders || {});
  sel.innerHTML =
    '<option value="ALL">All Folders</option>' +
    folders
      .map(([name, count]) => `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${count})</option>`)
      .join('');
  sel.value = prev;
}

async function loadModels() {
  try {
    const res = await fetch('/api/ai/models', { cache: 'no-store' });
    const data = await res.json();
    if (!data.ok || !data.models?.length) return;
    const sel = $('modelSelect');
    sel.innerHTML = data.models
      .map((m) => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`)
      .join('');
    const pref = data.models.find((m) => m.name === 'qwen2.5:latest') || data.models[0];
    sel.value = pref.name;
  } catch {
    // Keep default option
  }
}

$('reindexBtn').addEventListener('click', async () => {
  const btn = $('reindexBtn');
  btn.disabled = true;
  btn.textContent = 'Indexing…';
  try {
    const res = await fetch('/api/notes/index', { method: 'POST' });
    const data = await res.json();
    if (data.ok) {
      showToast(`Indexed ${data.fileCount} files (${data.chunkCount} chunks, ${data.newlyEmbedded} new).`);
      refreshStatus();
    } else {
      showToast(data.message || 'Index failed.');
    }
  } catch {
    showToast('Index request failed.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Index Notes';
  }
});

async function runAsk(questionText) {
  const question = (questionText ?? $('questionInput').value).trim();
  if (!question || activeController) return;

  $('answerCard').classList.remove('hidden');
  $('sourcesRow').innerHTML = '';
  $('answerBody').innerHTML = '<span class="muted">Searching local vectors &amp; generating…</span>';
  $('ansSpeed').textContent = 'Retrieving…';

  activeController = new AbortController();
  $('askBtn').classList.add('hidden');
  $('stopBtn').classList.remove('hidden');

  let fullText = '';
  try {
    const res = await fetch('/api/notes/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question,
        model: $('modelSelect').value,
        mode: $('modeSelect').value,
        folder: $('folderSelect').value,
      }),
      signal: activeController.signal,
    });

    if (!res.ok || !res.body) {
      const err = await res.json().catch(() => ({ message: `HTTP ${res.status}` }));
      throw new Error(err.message || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.sources) {
            $('sourcesRow').innerHTML = obj.sources
              .map((s) => `<span class="source-chip">[${s.num}] ${escapeHtml(s.source)} (${s.score})</span>`)
              .join('');
            $('ansSpeed').textContent = 'Streaming…';
          }
          if (obj.message?.content) {
            fullText += obj.message.content;
            $('answerBody').innerHTML = formatText(fullText);
          }
          if (obj.eval_count && obj.eval_duration) {
            const tps = (obj.eval_count / (obj.eval_duration / 1e9)).toFixed(1);
            $('ansSpeed').textContent = `${tps} tok/s · RTX 4080`;
          }
        } catch {
          // Ignore partial JSON
        }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      showToast('Stopped.');
    } else {
      $('answerBody').innerHTML = `<span class="muted">Error: ${escapeHtml(err.message)}</span>`;
    }
  } finally {
    activeController = null;
    $('askBtn').classList.remove('hidden');
    $('stopBtn').classList.add('hidden');
  }
}

$('askForm').addEventListener('submit', (e) => {
  e.preventDefault();
  runAsk();
});

$('stopBtn').addEventListener('click', () => {
  if (activeController) activeController.abort();
});

document.querySelectorAll('[data-sample]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const q = btn.getAttribute('data-sample');
    $('questionInput').value = q;
    runAsk(q);
  });
});

refreshStatus();
loadModels();
