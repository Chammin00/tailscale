const $ = (id) => document.getElementById(id);

const STORAGE_KEY = 'champc_ai_chat_v1';
const MODEL_KEY = 'champc_ai_model_v1';

let messages = [];
let activeController = null;
let loadedModels = [];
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

function formatAssistantHtml(raw) {
  let text = raw || '';
  let thinkHtml = '';
  const thinkMatch = text.match(/<think>([\s\S]*?)(<\/think>|$)/i);
  if (thinkMatch) {
    const thought = thinkMatch[1].trim();
    if (thought) {
      thinkHtml = `<details class="think-box"><summary>Reasoning</summary><div>${escapeHtml(thought)}</div></details>`;
    }
    text = text.replace(/<think>[\s\S]*?(<\/think>|$)/i, '').trim();
  }

  const parts = text.split(/```/);
  const rendered = parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        const firstNl = part.indexOf('\n');
        const code = firstNl >= 0 ? part.slice(firstNl + 1) : part;
        return `<pre><code>${escapeHtml(code)}</code></pre>`;
      }
      return escapeHtml(part).replace(/`([^`]+)`/g, '<code>$1</code>');
    })
    .join('');

  return thinkHtml + rendered;
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-40)));
    localStorage.setItem(MODEL_KEY, $('modelSelect').value);
  } catch {
    // Ignore storage quota issues
  }
}

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (Array.isArray(saved)) messages = saved;
  } catch {
    messages = [];
  }
}

async function refreshModels() {
  try {
    const res = await fetch('/api/ai/models', { cache: 'no-store' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message || 'Ollama offline');

    loadedModels = data.loaded || [];
    if (loadedModels.length) {
      const summary = loadedModels.map((m) => `${m.name} (${m.vramGb} GB VRAM)`).join(', ');
      $('vramStatus').textContent = `Loaded: ${summary}`;
    } else {
      $('vramStatus').textContent = 'RTX 4080 VRAM idle (0 GB loaded)';
    }

    const sel = $('modelSelect');
    const prev = sel.value || localStorage.getItem(MODEL_KEY) || '';
    const models = data.models || [];
    if (!models.length) {
      sel.innerHTML = '<option value="">No Ollama models found</option>';
      return;
    }

    sel.innerHTML = models
      .map((m) => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)} · ${m.sizeGb} GB</option>`)
      .join('');

    const preferred =
      models.find((m) => m.name === prev)?.name ||
      models.find((m) => m.name === 'qwen2.5:latest')?.name ||
      models.find((m) => m.name === 'llama3.2:3b')?.name ||
      models[0].name;
    sel.value = preferred;
  } catch (err) {
    $('vramStatus').textContent = err.message || 'Ollama unreachable';
  }
}

function renderChat() {
  const feed = $('chatFeed');
  if (!messages.length) {
    feed.innerHTML = `
      <div class="empty-state">
        <h2>Private RTX 4080 AI on Your Tailnet</h2>
        <p>Everything runs locally on CHAMPC via Ollama—zero cloud logs, instant over 5G.</p>
        <div class="quick-prompts">
          <button class="btn tiny" data-quick="Give me 3 strong Slay the Spire 2 deckbuilding tips.">Slay the Spire tips</button>
          <button class="btn tiny" data-quick="Write a quick PowerShell one-liner to check top 5 RAM processes.">PowerShell helper</button>
          <button class="btn tiny" data-quick="Summarize how Tailscale WireGuard direct connections work in 3 bullets.">How Tailscale works</button>
        </div>
      </div>
    `;
    feed.querySelectorAll('[data-quick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('promptInput').value = btn.getAttribute('data-quick');
        sendPrompt();
      });
    });
    return;
  }

  feed.innerHTML = messages
    .map((m, idx) => {
      const isUser = m.role === 'user';
      const contentHtml = isUser ? escapeHtml(m.content) : formatAssistantHtml(m.content);
      return `
        <article class="msg ${isUser ? 'user' : 'assistant'}" data-idx="${idx}">
          <div class="msg-role">
            <span>${isUser ? 'You' : escapeHtml(m.model || 'Assistant')}</span>
            ${!isUser ? `<button class="btn tiny" data-copy-idx="${idx}">Copy</button>` : ''}
          </div>
          <div class="msg-content">${contentHtml || '<span class="muted">…</span>'}</div>
        </article>
      `;
    })
    .join('');

  feed.querySelectorAll('[data-copy-idx]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-copy-idx'));
      const text = messages[idx]?.content || '';
      try {
        await navigator.clipboard.writeText(text);
        showToast('Copied reply.');
      } catch {
        showToast('Clipboard unavailable.');
      }
    });
  });

  feed.scrollTop = feed.scrollHeight;
}

async function sendPrompt() {
  const input = $('promptInput');
  const text = input.value.trim();
  const model = $('modelSelect').value;
  if (!text || !model || activeController) return;

  input.value = '';
  input.style.height = 'auto';

  messages.push({ role: 'user', content: text });
  const assistantMsg = { role: 'assistant', content: '', model };
  messages.push(assistantMsg);
  renderChat();

  activeController = new AbortController();
  $('sendBtn').classList.add('hidden');
  $('stopBtn').classList.remove('hidden');

  const startTs = performance.now();
  let tokenCount = 0;

  try {
    const payloadMessages = messages
      .slice(0, -1)
      .map((m) => ({ role: m.role, content: m.content }));

    const res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: payloadMessages }),
      signal: activeController.signal,
    });

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`);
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
          if (obj.message?.content) {
            assistantMsg.content += obj.message.content;
            tokenCount++;
            const feed = $('chatFeed');
            const last = feed.querySelector('.msg.assistant:last-child .msg-content');
            if (last) last.innerHTML = formatAssistantHtml(assistantMsg.content);
            feed.scrollTop = feed.scrollHeight;
          }
          if (obj.eval_count && obj.eval_duration) {
            const tps = (obj.eval_count / (obj.eval_duration / 1e9)).toFixed(1);
            $('tokenSpeed').textContent = `${tps} tok/s · RTX 4080`;
          }
        } catch {
          // Ignore partial JSON lines
        }
      }
    }

    if (tokenCount > 0 && $('tokenSpeed').textContent.startsWith('Private')) {
      const sec = Math.max(0.1, (performance.now() - startTs) / 1000);
      $('tokenSpeed').textContent = `${(tokenCount / sec).toFixed(1)} tok/s`;
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      showToast('Generation stopped.');
    } else {
      assistantMsg.content += `\n\n[Error: ${err.message}]`;
    }
  } finally {
    activeController = null;
    $('sendBtn').classList.remove('hidden');
    $('stopBtn').classList.add('hidden');
    saveState();
    renderChat();
    refreshModels();
  }
}

$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  sendPrompt();
});

$('promptInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendPrompt();
  }
});

$('promptInput').addEventListener('input', (e) => {
  e.target.style.height = 'auto';
  e.target.style.height = `${Math.min(150, e.target.scrollHeight)}px`;
});

$('stopBtn').addEventListener('click', () => {
  if (activeController) activeController.abort();
});

$('newChatBtn').addEventListener('click', () => {
  if (activeController) activeController.abort();
  messages = [];
  saveState();
  renderChat();
  showToast('Started a new chat.');
});

$('unloadBtn').addEventListener('click', async () => {
  const targets = loadedModels.length ? loadedModels.map((m) => m.name) : [$('modelSelect').value].filter(Boolean);
  if (!targets.length) return showToast('No model loaded in VRAM.');
  for (const model of targets) {
    await fetch('/api/ai/unload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    });
  }
  showToast('Freed RTX 4080 VRAM.');
  refreshModels();
});

$('modelSelect').addEventListener('change', saveState);

loadState();
renderChat();
refreshModels();
