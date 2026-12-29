import http from 'node:http';
import dgram from 'node:dgram';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TAILSCALE_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DROPS_FILE = path.join(DATA_DIR, 'drops.json');
const STREAM_PROFILES_FILE = path.join(DATA_DIR, 'stream-profiles.json');
const STREAM_BENCHMARKS_FILE = path.join(DATA_DIR, 'stream-benchmarks.json');
const FILES_DIR = path.join(DATA_DIR, 'files');
const NOTES_DIR = path.join(DATA_DIR, 'notes');
const RAG_INDEX_FILE = path.join(DATA_DIR, 'rag-index.json');
const VIDEOS_DIR = process.env.VIDEOS_DIR || path.join(os.homedir(), 'Videos');
const PROJECTS_ROOT = 'G:\\My Drive\\Antigravity\\Projects';
const ROG_ALLY_DIR = path.join(PROJECTS_ROOT, 'Rog Ally');
const AUTOMATE_DIR = path.join(PROJECTS_ROOT, 'automate my day');
const AUTOMATE_PY = path.join(AUTOMATE_DIR, '.venv', 'Scripts', 'python.exe');
const YT_READY_DIR = path.join(AUTOMATE_DIR, 'modules', 'youtube', 'ready_for_upload');
const YT_UPLOADED_DIR = path.join(AUTOMATE_DIR, 'modules', 'youtube', 'uploaded');
const DEFAULT_RAG_FOLDERS = [
  'Cert Training Guide',
  'RHCSA Exam200',
  'aws',
  'training and certs',
  'Learning Studio',
  'youtube channels',
];

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8085);

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(FILES_DIR, { recursive: true });
fs.mkdirSync(NOTES_DIR, { recursive: true });
if (!fs.existsSync(DROPS_FILE)) {
  fs.writeFileSync(DROPS_FILE, '[]', 'utf8');
}

const DEFAULT_STREAM_PROFILES = [
  {
    id: 'rog-ally',
    name: 'ROG Ally (1080p · 120Hz)',
    device: 'ROG Ally',
    resolution: '1920x1080',
    fps: 120,
    bitrateMbps: 35,
    codec: 'HEVC / AV1',
    hdr: true,
    notes: 'Best for home Wi-Fi or direct Tailscale with VRR/120Hz.',
  },
  {
    id: 'z-fold-6',
    name: 'Galaxy Z Fold 6 (Unfolded · 120Hz)',
    device: 'Z Fold 6 / Z Fold 3',
    resolution: '2160x1856',
    fps: 120,
    bitrateMbps: 30,
    codec: 'HEVC',
    hdr: true,
    notes: 'Custom aspect ratio for unfolded inner display with controller.',
  },
  {
    id: 'chromebook',
    name: 'Chromebook (1080p · 60Hz)',
    device: 'Chromebook',
    resolution: '1920x1080',
    fps: 60,
    bitrateMbps: 20,
    codec: 'H.264 / HEVC',
    hdr: false,
    notes: 'Balanced bandwidth for remote work & casual gaming over Tailscale.',
  },
  {
    id: 'away-cellular',
    name: 'Away / Cellular Saver (720p · 60Hz)',
    device: 'Any Mobile (5G / DERP)',
    resolution: '1280x720',
    fps: 60,
    bitrateMbps: 10,
    codec: 'HEVC',
    hdr: false,
    notes: 'Resilient preset when routed through Tailscale DERP or hotel Wi-Fi.',
  },
];

function loadStreamProfilesState() {
  try {
    if (fs.existsSync(STREAM_PROFILES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STREAM_PROFILES_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.profiles) && parsed.profiles.length) {
        return {
          activeId: parsed.activeId || parsed.profiles[0].id,
          profiles: parsed.profiles,
        };
      }
    }
  } catch {
    // Fallback to defaults
  }
  return { activeId: DEFAULT_STREAM_PROFILES[0].id, profiles: DEFAULT_STREAM_PROFILES };
}

function saveStreamProfilesState(state) {
  fs.writeFileSync(STREAM_PROFILES_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function loadStreamBenchmarks() {
  try {
    if (fs.existsSync(STREAM_BENCHMARKS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STREAM_BENCHMARKS_FILE, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    // Fallback to empty list
  }
  return [];
}

function saveStreamBenchmarks(list) {
  fs.writeFileSync(STREAM_BENCHMARKS_FILE, JSON.stringify(list.slice(0, 30), null, 2), 'utf8');
}

function parseTailscalePingOutput(peer, rawOutput) {
  const lines = String(rawOutput || '').split(/\r?\n/).filter(Boolean);
  const latencies = [];
  let route = 'Unreachable';
  let directCount = 0;
  let derpRegion = '';

  for (const line of lines) {
    const msMatch = line.match(/in\s+([\d.]+)\s*ms/i);
    if (msMatch) {
      latencies.push(Number(msMatch[1]));
    }
    const derpMatch = line.match(/via\s+DERP\(([^)]+)\)/i);
    if (derpMatch) {
      derpRegion = derpMatch[1];
    } else if (/via\s+\d+\.\d+\.\d+\.\d+:\d+/i.test(line) || /via\s+\[[^\]]+\]:\d+/i.test(line)) {
      directCount++;
    }
  }

  if (directCount > 0) {
    route = 'Direct';
  } else if (derpRegion) {
    route = `DERP (${derpRegion})`;
  } else if (latencies.length > 0) {
    route = 'Tailnet';
  }

  const received = latencies.length;
  const minMs = received ? Number(Math.min(...latencies).toFixed(1)) : null;
  const maxMs = received ? Number(Math.max(...latencies).toFixed(1)) : null;
  const avgMs = received ? Number((latencies.reduce((a, b) => a + b, 0) / received).toFixed(1)) : null;
  const jitterMs = received >= 2 ? Number((maxMs - minMs).toFixed(1)) : 0;

  let grade = 'F';
  let verdict = 'Unreachable';
  if (received > 0) {
    if (route === 'Direct' && avgMs <= 20 && jitterMs <= 10) {
      grade = 'A';
      verdict = 'Ultra-Low Latency Direct (120 FPS Ready)';
    } else if (avgMs <= 45 && jitterMs <= 20) {
      grade = 'B';
      verdict = route === 'Direct' ? 'Good Direct Stream (60-120 FPS)' : 'Good Relayed Stream (60 FPS)';
    } else if (avgMs <= 90) {
      grade = 'C';
      verdict = 'Playable · Use Cellular Saver Preset';
    } else {
      grade = 'D';
      verdict = 'High Latency · Expect Input Lag';
    }
  }

  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    peer,
    timestamp: new Date().toISOString(),
    received,
    minMs,
    avgMs,
    maxMs,
    jitterMs,
    route,
    grade,
    verdict,
  };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf',
};

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv']);

function sanitizeFileName(raw) {
  const base = path.basename(String(raw || 'upload.bin')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return base || `upload-${Date.now()}.bin`;
}

function resolveSafeChild(rootDir, relPath) {
  const normalizedRoot = path.resolve(rootDir);
  const target = path.resolve(normalizedRoot, relPath);
  if (!target.startsWith(normalizedRoot + path.sep) && target !== normalizedRoot) {
    return null;
  }
  return target;
}

function streamFileWithRange(req, res, fullPath, downloadName = null) {
  let stat;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('File not found');
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const totalSize = stat.size;
  const headers = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  };

  if (downloadName) {
    headers['Content-Disposition'] = `attachment; filename="${sanitizeFileName(downloadName)}"`;
  }

  const range = req.headers.range;
  if (range && !downloadName) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), totalSize - 1) : Math.min(start + 4 * 1024 * 1024 - 1, totalSize - 1);
    if (start >= totalSize || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
      res.end();
      return;
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
    headers['Content-Length'] = end - start + 1;
    res.writeHead(206, headers);
    fs.createReadStream(fullPath, { start, end }).pipe(res);
    return;
  }

  headers['Content-Length'] = totalSize;
  res.writeHead(200, headers);
  fs.createReadStream(fullPath).pipe(res);
}

function scanVideos(dir, baseDir, depth = 0, out = []) {
  if (depth > 3 || !fs.existsSync(dir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (/preview files|cache|temp/i.test(entry.name)) continue;
      scanVideos(full, baseDir, depth + 1, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!VIDEO_EXTS.has(ext)) continue;
      try {
        const st = fs.statSync(full);
        const rel = path.relative(baseDir, full).replace(/\\/g, '/');
        const folder = path.dirname(rel) === '.' ? 'Videos' : path.dirname(rel);
        out.push({
          name: entry.name,
          relPath: rel,
          folder,
          ext,
          sizeBytes: st.size,
          sizeMb: Number((st.size / 1024 ** 2).toFixed(1)),
          mtimeMs: st.mtimeMs,
        });
      } catch {
        // Skip unreadable files
      }
    }
  }
  return out;
}

let steamGamesCache = { ts: 0, games: [] };

function scanSteamGames() {
  const now = Date.now();
  if (steamGamesCache.games.length && now - steamGamesCache.ts < 60000) {
    return steamGamesCache.games;
  }
  const vdfPath = 'C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf';
  const libs = new Set(['C:\\Program Files (x86)\\Steam']);
  if (fs.existsSync(vdfPath)) {
    try {
      const raw = fs.readFileSync(vdfPath, 'utf8');
      for (const m of raw.matchAll(/"path"\s+"([^"]+)"/g)) {
        libs.add(m[1].replace(/\\\\/g, '\\'));
      }
    } catch {
      // Fallback to default Steam library
    }
  }

  const map = new Map();
  for (const lib of libs) {
    const sa = path.join(lib, 'steamapps');
    if (!fs.existsSync(sa)) continue;
    let files;
    try {
      files = fs.readdirSync(sa).filter((f) => /^appmanifest_\d+\.acf$/i.test(f));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const acf = fs.readFileSync(path.join(sa, f), 'utf8');
        const idMatch = acf.match(/"appid"\s+"(\d+)"/);
        const nameMatch = acf.match(/"name"\s+"([^"]+)"/);
        if (!idMatch || !nameMatch) continue;
        const appId = idMatch[1];
        const name = nameMatch[1];
        if (/Steamworks|Proton|Runtime|Redistributable|Soundtrack|Dedicated Server/i.test(name)) continue;
        map.set(appId, { appId, name });
      } catch {
        // Skip unreadable manifest
      }
    }
  }
  const games = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  steamGamesCache = { ts: now, games };
  return games;
}

async function captureScreenJpeg(maxWidth = 1280) {
  const tmpFile = path.join(os.tmpdir(), `champc-peek-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`);
  const escaped = tmpFile.replace(/'/g, "''");
  const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$g.Dispose()
$targetW = [Math]::Min(${maxWidth}, $bounds.Width)
$targetH = [int][Math]::Round($bounds.Height * ($targetW / $bounds.Width))
$scaled = New-Object System.Drawing.Bitmap($targetW, $targetH)
$sg = [System.Drawing.Graphics]::FromImage($scaled)
$sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$sg.DrawImage($bmp, 0, 0, $targetW, $targetH)
$sg.Dispose()
$bmp.Dispose()
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]75)
$scaled.Save('${escaped}', $codec, $ep)
$scaled.Dispose()
`;
  const r = await runPowerShell(ps, 8000);
  try {
    if (!r.ok || !fs.existsSync(tmpFile)) return null;
    return fs.readFileSync(tmpFile);
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // Ignore cleanup error
    }
  }
}

// Local Study & Notes RAG Engine (Ollama nomic-embed-text)
let ragIndex = { updatedAt: null, files: {}, chunks: [] };
let ragIndexing = false;

function loadRagIndex() {
  try {
    if (fs.existsSync(RAG_INDEX_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(RAG_INDEX_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.chunks)) {
        ragIndex = parsed;
      }
    }
  } catch {
    ragIndex = { updatedAt: null, files: {}, chunks: [] };
  }
}
loadRagIndex();

function collectNoteFiles() {
  const roots = [
    { label: 'Custom Notes', dir: NOTES_DIR },
    ...DEFAULT_RAG_FOLDERS.map((name) => ({ label: name, dir: path.join(PROJECTS_ROOT, name) })),
  ];
  const found = [];
  const skipDir = /^(node_modules|\.git|__pycache__|dist|build|assets|output|models|venv|\.venv)$/i;

  function walk(dir, label, depth) {
    if (depth > 3 || found.length >= 160 || !fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (found.length >= 160) break;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skipDir.test(e.name)) continue;
        walk(full, label, depth + 1);
      } else if (e.isFile() && /\.(md|txt)$/i.test(e.name)) {
        try {
          const st = fs.statSync(full);
          if (st.size > 0 && st.size <= 45 * 1024) {
            found.push({
              fullPath: full,
              label,
              relName: `${label}/${path.relative(path.join(PROJECTS_ROOT, label), full).replace(/\\/g, '/')}`.replace(/\/+\.\.\//g, '/'),
              title: e.name,
              mtimeMs: st.mtimeMs,
            });
          }
        } catch {
          // Skip unreadable file
        }
      }
    }
  }

  for (const r of roots) walk(r.dir, r.label, 0);
  return found;
}

function chunkText(text, maxLen = 850, overlap = 120) {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  const chunks = [];
  let i = 0;
  while (i < clean.length && chunks.length < 25) {
    const slice = clean.slice(i, i + maxLen).trim();
    if (slice.length > 40) chunks.push(slice);
    if (i + maxLen >= clean.length) break;
    i += maxLen - overlap;
  }
  return chunks;
}

async function embedBatch(texts) {
  const res = await fetch('http://127.0.0.1:11434/api/embed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'nomic-embed-text:latest', input: texts }),
  });
  if (!res.ok) throw new Error(`Ollama embed error ${res.status}`);
  const data = await res.json();
  return data.embeddings || [];
}

function cosineSim(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

async function rebuildRagIndex() {
  if (ragIndexing) return { ok: false, message: 'Indexing already in progress.' };
  ragIndexing = true;
  try {
    const files = collectNoteFiles();
    const prevFiles = ragIndex.files || {};
    const prevChunksByPath = new Map();
    for (const c of ragIndex.chunks || []) {
      if (!prevChunksByPath.has(c.fullPath)) prevChunksByPath.set(c.fullPath, []);
      prevChunksByPath.get(c.fullPath).push(c);
    }

    const nextFiles = {};
    const nextChunks = [];
    let embeddedCount = 0;

    for (const f of files) {
      nextFiles[f.fullPath] = { mtimeMs: f.mtimeMs, label: f.label, title: f.title };
      if (prevFiles[f.fullPath]?.mtimeMs === f.mtimeMs && prevChunksByPath.has(f.fullPath)) {
        nextChunks.push(...prevChunksByPath.get(f.fullPath));
        continue;
      }
      const raw = fs.readFileSync(f.fullPath, 'utf8');
      const parts = chunkText(raw);
      if (!parts.length) continue;
      const vecs = await embedBatch(parts);
      for (let i = 0; i < parts.length && i < vecs.length; i++) {
        nextChunks.push({
          fullPath: f.fullPath,
          source: `${f.label} / ${f.title}`,
          folder: f.label,
          text: parts[i],
          vec: vecs[i],
        });
        embeddedCount++;
      }
    }

    ragIndex = {
      updatedAt: new Date().toISOString(),
      files: nextFiles,
      chunks: nextChunks,
    };
    fs.writeFileSync(RAG_INDEX_FILE, JSON.stringify(ragIndex), 'utf8');
    return {
      ok: true,
      fileCount: Object.keys(nextFiles).length,
      chunkCount: nextChunks.length,
      newlyEmbedded: embeddedCount,
    };
  } finally {
    ragIndexing = false;
  }
}

// Automate My Day YouTube Studio Job Runner
let activeYtJob = null;
let lastYtJob = {
  id: null,
  name: 'Idle',
  running: false,
  exitCode: null,
  startedAt: null,
  finishedAt: null,
  logs: [],
};

const AUTOMATE_TASKS = {
  'check-views': {
    label: 'Check YouTube Views',
    cmd: AUTOMATE_PY,
    args: ['modules\\youtube\\check_views.py'],
  },
  'smart-cutter': {
    label: 'Smart Highlight Cutter',
    cmd: AUTOMATE_PY,
    args: ['modules\\youtube\\smart_cutter.py'],
  },
  'upload-shorts': {
    label: 'Upload Ready Shorts',
    cmd: AUTOMATE_PY,
    args: ['modules\\youtube\\upload_shorts.py'],
  },
  'anatomy-short': {
    label: 'Generate Daily Anatomy Short',
    cmd: AUTOMATE_PY,
    args: ['modules\\anatomy_shorts\\pipeline.py'],
  },
  'morning-briefing': {
    label: 'Run Morning Briefing',
    cmd: AUTOMATE_PY,
    args: ['modules\\briefing\\daily_briefing.py'],
  },
  'pc-optimizer': {
    label: 'Gaming PC Optimizer',
    cmd: 'powershell.exe',
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'modules\\gaming\\pc_optimizer.ps1'],
  },
};

function startAutomateTask(taskId) {
  if (activeYtJob) {
    return { ok: false, message: `Job "${lastYtJob.name}" is already running.` };
  }
  const spec = AUTOMATE_TASKS[taskId];
  if (!spec) {
    return { ok: false, message: `Unknown task: ${taskId}` };
  }

  const jobState = {
    id: taskId,
    name: spec.label,
    running: true,
    exitCode: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    logs: [`[${new Date().toLocaleTimeString()}] Starting ${spec.label}...`],
  };
  lastYtJob = jobState;

  const child = spawn(spec.cmd, spec.args, {
    cwd: AUTOMATE_DIR,
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
  });
  activeYtJob = child;

  const appendLines = (chunk) => {
    const lines = chunk.toString('utf8').split(/\r?\n/).filter((l) => l.length > 0);
    for (const l of lines) {
      jobState.logs.push(l);
      if (jobState.logs.length > 140) jobState.logs.shift();
    }
  };

  child.stdout.on('data', appendLines);
  child.stderr.on('data', appendLines);
  child.on('close', (code) => {
    jobState.running = false;
    jobState.exitCode = code;
    jobState.finishedAt = new Date().toISOString();
    jobState.logs.push(`[${new Date().toLocaleTimeString()}] Finished with exit code ${code}.`);
    if (activeYtJob === child) activeYtJob = null;
  });
  child.on('error', (err) => {
    jobState.running = false;
    jobState.exitCode = -1;
    jobState.finishedAt = new Date().toISOString();
    jobState.logs.push(`[Error] ${err.message}`);
    if (activeYtJob === child) activeYtJob = null;
  });

  return { ok: true, message: `Started ${spec.label}.`, job: jobState };
}

function listYtBucket(dir) {
  if (!fs.existsSync(dir)) return [];
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase()))
      .map((e) => {
        const st = fs.statSync(path.join(dir, e.name));
        return {
          name: e.name,
          sizeMb: Number((st.size / 1024 ** 2).toFixed(1)),
          mtimeMs: st.mtimeMs,
        };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return [];
  }
}

function runExec(cmd, args, timeoutMs = 6000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: (stdout || '').toString().trim(),
        stderr: (stderr || '').toString().trim(),
      });
    });
  });
}

function runPowerShell(script, timeoutMs = 8000) {
  return runExec(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    timeoutMs,
  );
}

// Accurate CPU % sampler using os.cpus() tick deltas + 60-point telemetry ring buffer
let prevCpuSample = sampleCpuTicks();
let latestCpuPct = 0;
const TELEMETRY_HISTORY_MAX = 60;
const telemetryHistory = [];

function recordTelemetryPoint() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const ramPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0;
  const gpu = gpuCache.data;
  const vramPct =
    gpu && gpu.vramTotalMb > 0 ? Math.round((gpu.vramUsedMb / gpu.vramTotalMb) * 100) : null;
  telemetryHistory.push({
    ts: Date.now(),
    cpuPct: latestCpuPct,
    ramPct,
    gpuPct: gpu ? gpu.utilPct : null,
    gpuTempC: gpu ? gpu.tempC : null,
    vramPct,
  });
  if (telemetryHistory.length > TELEMETRY_HISTORY_MAX) {
    telemetryHistory.shift();
  }
}

function sampleCpuTicks() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  return { idle, total };
}

setInterval(() => {
  const cur = sampleCpuTicks();
  const idleDiff = cur.idle - prevCpuSample.idle;
  const totalDiff = cur.total - prevCpuSample.total;
  prevCpuSample = cur;
  if (totalDiff > 0) {
    latestCpuPct = Math.max(0, Math.min(100, Math.round((1 - idleDiff / totalDiff) * 100)));
  }
  recordTelemetryPoint();
}, 2000).unref();

// Tailscale Ops Task Runner
let activeOpsJob = null;
let lastOpsJob = {
  id: null,
  name: 'Idle',
  running: false,
  exitCode: null,
  startedAt: null,
  finishedAt: null,
  logs: [],
};

const OPS_TASKS = {
  'sync-steam': {
    label: 'Sync Steam Games to Sunshine',
    description: 'Scans Steam libraries and updates Sunshine/Apollo app entries.',
    script: 'Sync-SunshineSteamGames.ps1',
  },
  'sync-xbox': {
    label: 'Sync Xbox Games to Sunshine',
    description: 'Scans Xbox / Game Pass installs and updates Sunshine/Apollo app entries.',
    script: 'Sync-SunshineXboxGames.ps1',
  },
  'sync-devices': {
    label: 'Sync Tailscale Devices & Bundle',
    description: 'Syncs Tailscale peers and exports Antigravity config bundle.',
    script: 'Sync-TailscaleDevices.ps1',
  },
  'test-streaming': {
    label: 'Test Tailscale Streaming',
    description: 'Runs end-to-end streaming port, firewall, and Tailscale diagnostics.',
    script: 'Test-TailscaleStreaming.ps1',
  },
  'doctor-cli': {
    label: 'Run PowerShell Doctor Audit',
    description: 'Executes Invoke-TailscaleDoctor.ps1 and streams structured audit output.',
    script: 'Invoke-TailscaleDoctor.ps1',
  },
};

function startOpsTask(taskId) {
  if (activeOpsJob) {
    return { ok: false, message: `Ops job "${lastOpsJob.name}" is already running.` };
  }
  const spec = OPS_TASKS[taskId];
  if (!spec) {
    return { ok: false, message: `Unknown ops task: ${taskId}` };
  }
  const scriptPath = path.join(TAILSCALE_ROOT, spec.script);
  if (!fs.existsSync(scriptPath)) {
    return { ok: false, message: `Script not found: ${spec.script}` };
  }

  const jobState = {
    id: taskId,
    name: spec.label,
    running: true,
    exitCode: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    logs: [`[${new Date().toLocaleTimeString()}] Starting ${spec.label} (${spec.script})...`],
  };
  lastOpsJob = jobState;

  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    {
      cwd: TAILSCALE_ROOT,
      windowsHide: true,
    },
  );
  activeOpsJob = child;

  const appendLines = (chunk) => {
    const lines = chunk.toString('utf8').split(/\r?\n/).filter((l) => l.length > 0);
    for (const l of lines) {
      jobState.logs.push(l);
      if (jobState.logs.length > 180) jobState.logs.shift();
    }
  };

  child.stdout.on('data', appendLines);
  child.stderr.on('data', appendLines);
  child.on('close', (code) => {
    jobState.running = false;
    jobState.exitCode = code;
    jobState.finishedAt = new Date().toISOString();
    jobState.logs.push(`[${new Date().toLocaleTimeString()}] Finished with exit code ${code}.`);
    if (activeOpsJob === child) activeOpsJob = null;
  });
  child.on('error', (err) => {
    jobState.running = false;
    jobState.exitCode = -1;
    jobState.finishedAt = new Date().toISOString();
    jobState.logs.push(`[Error] ${err.message}`);
    if (activeOpsJob === child) activeOpsJob = null;
  });

  return { ok: true, message: `Started ${spec.label}.`, job: jobState };
}

function sendWakeOnLan(macRaw, broadcast = '255.255.255.255', port = 9) {
  const cleanMac = String(macRaw || '').trim().toUpperCase().replace(/-/g, ':');
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleanMac)) {
    return Promise.resolve({ ok: false, message: 'Invalid MAC address. Expected format AA:BB:CC:DD:EE:FF.' });
  }
  const safePort = Number(port);
  if (!Number.isInteger(safePort) || safePort < 1 || safePort > 65535) {
    return Promise.resolve({ ok: false, message: 'Invalid UDP port (must be 1-65535).' });
  }
  const safeBroadcast = String(broadcast || '255.255.255.255').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(safeBroadcast)) {
    return Promise.resolve({ ok: false, message: 'Invalid broadcast IPv4 address.' });
  }

  const macBytes = Buffer.from(cleanMac.split(':').map((hex) => parseInt(hex, 16)));
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * 6);
  }

  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    socket.on('error', (err) => {
      try {
        socket.close();
      } catch {
        // Ignore close error
      }
      resolve({ ok: false, message: `WoL UDP error: ${err.message}` });
    });
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        socket.send(packet, 0, packet.length, safePort, safeBroadcast, (err) => {
          try {
            socket.close();
          } catch {
            // Ignore close error
          }
          if (err) {
            resolve({ ok: false, message: `Failed to send WoL packet: ${err.message}` });
          } else {
            resolve({
              ok: true,
              mac: cleanMac,
              broadcast: safeBroadcast,
              port: safePort,
              message: `Sent Wake-on-LAN magic packet to ${cleanMac} via ${safeBroadcast}:${safePort}.`,
            });
          }
        });
      } catch (err) {
        try {
          socket.close();
        } catch {
          // Ignore close error
        }
        resolve({ ok: false, message: `WoL send failed: ${err.message}` });
      }
    });
  });
}

let doctorCache = { ts: 0, data: null };

async function runDoctorChecks(force = false) {
  const now = Date.now();
  if (!force && doctorCache.data && now - doctorCache.ts < 10000) {
    return doctorCache.data;
  }

  const psDiag = `
$sshd = Get-Service -Name 'sshd' -ErrorAction SilentlyContinue
$sshListening = @(Get-NetTCPConnection -State Listen -LocalPort 22 -ErrorAction SilentlyContinue).Count -gt 0
$fwSunshine = @(Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'Sunshine|Apollo|Moonlight' -and $_.Enabled -eq 'True' }).Count
$drives = @(Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue | Where-Object { $_.Name -in @('C','G') } | ForEach-Object {
  $freeGb = if ($null -ne $_.Free) { [Math]::Round($_.Free / 1GB, 1) } else { $null }
  $usedGb = if ($null -ne $_.Used) { [Math]::Round($_.Used / 1GB, 1) } else { $null }
  [PSCustomObject]@{ name = $_.Name; freeGb = $freeGb; usedGb = $usedGb }
})
[PSCustomObject]@{
  sshdStatus = if ($null -ne $sshd) { "$($sshd.Status)" } else { 'Not Installed' }
  sshdStartType = if ($null -ne $sshd) { "$($sshd.StartType)" } else { 'None' }
  sshListening = $sshListening
  fwSunshineCount = $fwSunshine
  drives = $drives
} | ConvertTo-Json -Compress -Depth 4
`;

  const [tailnet, sunshine, streamingHub, psRes, ollamaRes] = await Promise.all([
    getTailnetPeers(),
    getSunshineStatus(),
    getStreamingHubStatus(force),
    runPowerShell(psDiag, 7000),
    fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(2500) })
      .then(async (r) => ({ ok: r.ok, data: r.ok ? await r.json() : null }))
      .catch(() => ({ ok: false, data: null })),
  ]);

  let sys = {
    sshdStatus: 'Unknown',
    sshdStartType: 'Unknown',
    sshListening: false,
    fwSunshineCount: 0,
    drives: [],
  };
  if (psRes.ok && psRes.stdout) {
    try {
      sys = { ...sys, ...JSON.parse(psRes.stdout) };
    } catch {
      // Keep defaults
    }
  }

  const checks = [];

  // 1. Tailscale daemon & peers
  const self = tailnet?.self;
  const peers = tailnet?.peers || [];
  const onlinePeers = peers.filter((p) => p.online);
  const directPeers = onlinePeers.filter((p) => Boolean(p.curAddr));
  const relayedPeers = onlinePeers.filter((p) => !p.curAddr && Boolean(p.relay));
  checks.push({
    id: 'tailscale-mesh',
    category: 'Network',
    title: 'Tailscale Daemon & Mesh',
    status: self?.ip ? 'pass' : 'fail',
    detail: self?.ip
      ? `${self.name} (${self.ip}) · ${onlinePeers.length}/${peers.length} peers online (${directPeers.length} direct, ${relayedPeers.length} DERP)`
      : 'Tailscale CLI did not return an active self IP.',
    fixHint: self?.ip ? '' : 'Start Tailscale on Windows or run `tailscale up`.',
  });

  // 2. OpenSSH Server & Chromebook key
  const chromebookPubPath = path.join(TAILSCALE_ROOT, 'chromebook', 'chromebook.pub');
  const hasChromebookPub = fs.existsSync(chromebookPubPath);
  let sshStatus = 'fail';
  if (sys.sshdStatus === 'Running' && sys.sshListening) {
    sshStatus = hasChromebookPub ? 'pass' : 'warn';
  } else if (sys.sshdStatus === 'Running') {
    sshStatus = 'warn';
  }
  checks.push({
    id: 'openssh-chromebook',
    category: 'Remote Access',
    title: 'OpenSSH & Chromebook Key',
    status: sshStatus,
    detail: `sshd: ${sys.sshdStatus} (${sys.sshdStartType}) · Port 22: ${sys.sshListening ? 'Listening' : 'Closed'} · chromebook.pub: ${hasChromebookPub ? 'Present' : 'Missing'}`,
    fixHint:
      sshStatus === 'pass'
        ? ''
        : 'Run chromebook/setup-windows-ssh.ps1 and chromebook/add-chromebook-key.ps1 in Admin PowerShell.',
  });

  // 3. Sunshine / Apollo & Firewall
  const liveSessions = (streamingHub?.sessions || []).filter((s) => s.listening).length;
  const streamStatus = sunshine?.online && sys.fwSunshineCount > 0 ? 'pass' : sunshine?.online ? 'warn' : 'fail';
  checks.push({
    id: 'sunshine-streaming',
    category: 'Streaming',
    title: 'Sunshine / Apollo & Firewall',
    status: streamStatus,
    detail: `Host: ${sunshine?.online ? sunshine.state : 'Offline'} · ${liveSessions}/${(streamingHub?.sessions || []).length} sessions listening · ${sys.fwSunshineCount} firewall rule(s)`,
    fixHint:
      streamStatus === 'pass'
        ? ''
        : 'Start Sunshine/Apollo and run Enable-SunshineFirewall.ps1 as Administrator.',
  });

  // 4. Wake-on-LAN & Power Plan
  const hasMac = Boolean(streamingHub?.macAddress);
  checks.push({
    id: 'wol-power',
    category: 'Power',
    title: 'Wake-on-LAN & Power Plan',
    status: hasMac ? 'pass' : 'warn',
    detail: `MAC: ${streamingHub?.macAddress || 'Unavailable'} (${streamingHub?.macAdapter || 'N/A'}) · Plan: ${streamingHub?.powerPlan || 'Unknown'}`,
    fixHint: hasMac ? '' : 'Run Enable-WakeOnLan.ps1 to verify NIC Wake-on-LAN settings.',
  });

  // 5. Local AI (Ollama)
  const modelCount = (ollamaRes.data?.models || []).length;
  checks.push({
    id: 'ollama-ai',
    category: 'Local AI',
    title: 'Ollama Inference Engine',
    status: ollamaRes.ok ? 'pass' : 'warn',
    detail: ollamaRes.ok
      ? `Reachable on 127.0.0.1:11434 · ${modelCount} local model(s) installed`
      : 'Ollama not reachable on 127.0.0.1:11434',
    fixHint: ollamaRes.ok ? '' : 'Launch Ollama if you want Local AI and Notes RAG active.',
  });

  // 6. Storage Health
  const driveList = Array.isArray(sys.drives) ? sys.drives : sys.drives ? [sys.drives] : [];
  const lowDrive = driveList.find((d) => typeof d.freeGb === 'number' && d.freeGb < 25);
  const driveSummary = driveList
    .map((d) => `${d.name}: ${d.freeGb ?? '?'} GB free`)
    .join(' · ');
  checks.push({
    id: 'storage-health',
    category: 'System',
    title: 'Disk Free Space (C: / G:)',
    status: driveList.length === 0 ? 'warn' : lowDrive ? 'warn' : 'pass',
    detail: driveSummary || 'Could not query drive free space.',
    fixHint: lowDrive ? `Drive ${lowDrive.name}: is below 25 GB free.` : '',
  });

  // 7. Sync Bundle Freshness
  const syncLogPath = path.join(TAILSCALE_ROOT, 'logs', 'sync-latest.md');
  let syncStatus = 'warn';
  let syncDetail = 'No logs/sync-latest.md found yet.';
  if (fs.existsSync(syncLogPath)) {
    try {
      const st = fs.statSync(syncLogPath);
      const ageHours = Math.round((Date.now() - st.mtimeMs) / 3600000);
      syncStatus = ageHours <= 168 ? 'pass' : 'warn';
      syncDetail = `Last sync ${ageHours < 1 ? '<1h' : `${ageHours}h`} ago (${new Date(st.mtimeMs).toLocaleString()})`;
    } catch {
      syncDetail = 'Unable to read sync log timestamp.';
    }
  }
  checks.push({
    id: 'sync-bundle',
    category: 'Sync',
    title: 'Tailscale Device & Config Sync',
    status: syncStatus,
    detail: syncDetail,
    fixHint: syncStatus === 'pass' ? '' : 'Run Sync Tailscale Devices & Bundle from the Ops Runner below.',
  });

  const summary = {
    pass: checks.filter((c) => c.status === 'pass').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
  };

  const hostIp = self?.ip || streamingHub?.tailscaleIp || '100.82.93.43';
  const user = os.userInfo().username || 'chase';

  doctorCache = {
    ts: now,
    data: {
      ok: true,
      checkedAt: new Date().toISOString(),
      summary,
      checks,
      chromebook: {
        hostIp,
        user,
        sshCmd: `ssh ${user}@${hostIp}`,
        aliasCmd: 'ssh champc',
        tuiCmd: 'bash /mnt/chromeos/GoogleDrive/MyDrive/Antigravity/Projects/Tailscale/chromebook/champc-tui.sh',
        tunnelCommandCenter: `ssh -L 8085:127.0.0.1:8085 champc`,
        tunnelOllama: `ssh -L 11434:127.0.0.1:11434 champc`,
      },
    },
  };
  return doctorCache.data;
}

// Cached GPU, Tailscale, and Sunshine probes
let gpuCache = { ts: 0, data: null };
let tsCache = { ts: 0, data: null };
let sunshineCache = { ts: 0, data: null };

async function getGpuStats() {
  const now = Date.now();
  if (gpuCache.data && now - gpuCache.ts < 2500) return gpuCache.data;
  const res = await runExec('nvidia-smi', [
    '--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total',
    '--format=csv,noheader,nounits',
  ], 3000);
  if (res.ok && res.stdout) {
    const line = res.stdout.split(/\r?\n/)[0];
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length >= 5) {
      gpuCache = {
        ts: now,
        data: {
          name: parts[0],
          utilPct: Number(parts[1]) || 0,
          tempC: Number(parts[2]) || 0,
          vramUsedMb: Number(parts[3]) || 0,
          vramTotalMb: Number(parts[4]) || 0,
        },
      };
      return gpuCache.data;
    }
  }
  return gpuCache.data;
}

async function getTailnetPeers() {
  const now = Date.now();
  if (tsCache.data && now - tsCache.ts < 5000) return tsCache.data;
  const res = await runExec('tailscale', ['status', '--json'], 4000);
  if (!res.ok || !res.stdout) return tsCache.data || { self: null, peers: [] };
  try {
    const parsed = JSON.parse(res.stdout);
    const self = parsed.Self
      ? {
          name: parsed.Self.HostName,
          dnsName: (parsed.Self.DNSName || '').replace(/\.$/, ''),
          ip: (parsed.Self.TailscaleIPs || [])[0] || '',
          os: parsed.Self.OS || '',
          online: true,
        }
      : null;

    const peers = Object.values(parsed.Peer || {})
      .map((p) => ({
        name: p.HostName,
        dnsName: (p.DNSName || '').replace(/\.$/, ''),
        ip: (p.TailscaleIPs || [])[0] || '',
        os: p.OS || '',
        online: Boolean(p.Online),
        active: Boolean(p.Active),
        relay: p.Relay || '',
        curAddr: p.CurAddr || '',
        lastSeen: p.LastSeen || '',
      }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));

    tsCache = { ts: now, data: { self, peers } };
    return tsCache.data;
  } catch {
    return tsCache.data || { self: null, peers: [] };
  }
}

async function getSunshineStatus() {
  const now = Date.now();
  if (sunshineCache.data && now - sunshineCache.ts < 4000) return sunshineCache.data;
  const res = await runExec('curl.exe', ['-s', '--max-time', '2', 'http://127.0.0.1:47989/serverinfo'], 3000);
  const online = res.ok && res.stdout.includes('status_code="200"');
  const stateMatch = res.stdout.match(/<state>([^<]+)<\/state>/);
  sunshineCache = {
    ts: now,
    data: {
      online,
      state: stateMatch ? stateMatch[1] : online ? 'ONLINE' : 'OFFLINE',
    },
  };
  return sunshineCache.data;
}

let streamingHubCache = { ts: 0, data: null };

async function getStreamingHubStatus(force = false) {
  const now = Date.now();
  if (!force && streamingHubCache.data && now - streamingHubCache.ts < 8000) {
    return streamingHubCache.data;
  }

  const ps = `
$schemeOut = (& powercfg /getactivescheme) -join ' '
$powerPlan = 'Unknown'
if ($schemeOut -match '\\((.+)\\)') { $powerPlan = $Matches[1].Trim() }
$duoSvc = Get-Service -Name '*Duo*' -ErrorAction SilentlyContinue | Select-Object -First 1
$duoInstalled = (Test-Path 'C:\\Program Files\\Duo') -or ($null -ne $duoSvc)
$duoStatus = if ($null -ne $duoSvc) { "$($duoSvc.Status)" } elseif ($duoInstalled) { 'Installed' } else { 'Not Installed' }
$lanIp = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
  $_.InterfaceAlias -notmatch 'Loopback|vEthernet|Tailscale|VMware' -and $_.IPAddress -notlike '169.254.*'
} | Select-Object -ExpandProperty IPAddress | Select-Object -First 1)
$activeAdapter = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object {
  $_.Status -eq 'Up' -and $_.Name -notmatch 'VMware|Tailscale|vEthernet|Loopback'
} | Select-Object -First 1
$macAddress = if ($null -ne $activeAdapter -and $activeAdapter.MacAddress) { ($activeAdapter.MacAddress -replace '-', ':') } else { '' }
$macAdapter = if ($null -ne $activeAdapter) { $activeAdapter.Name } else { '' }
$listening = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object {
  $_.LocalPort -in @(47989, 38000, 38100, 38200)
} | Select-Object -ExpandProperty LocalPort -Unique)
$userNames = @('Chandler', 'Chance', 'Cham')
$accounts = @{}
foreach ($n in $userNames) {
  $u = Get-LocalUser -Name $n -ErrorAction SilentlyContinue
  $accounts[$n] = ($null -ne $u -and $u.Enabled)
}
[PSCustomObject]@{
  powerPlan = $powerPlan
  awayModeActive = ($powerPlan -eq 'Away Remote Streaming')
  duoInstalled = $duoInstalled
  duoStatus = $duoStatus
  lanIp = if ($lanIp.Count -gt 0) { $lanIp[0] } else { '' }
  macAddress = $macAddress
  macAdapter = $macAdapter
  listeningPorts = $listening
  accounts = $accounts
} | ConvertTo-Json -Compress -Depth 4
`;

  const [psRes, tailnet, sunshine] = await Promise.all([
    runPowerShell(ps, 6000),
    getTailnetPeers(),
    getSunshineStatus(),
  ]);

  let info = {
    powerPlan: 'Unknown',
    awayModeActive: false,
    duoInstalled: false,
    duoStatus: 'Not Installed',
    lanIp: '',
    macAddress: '',
    macAdapter: '',
    listeningPorts: [],
    accounts: { Chandler: false, Chance: false, Cham: false },
  };
  if (psRes.ok && psRes.stdout) {
    try {
      info = { ...info, ...JSON.parse(psRes.stdout) };
    } catch {
      // Keep defaults on parse error
    }
  }

  const listeningSet = new Set((info.listeningPorts || []).map((p) => Number(p)));
  const tailscaleIp = tailnet?.self?.ip || '100.82.93.43';
  const lanIp = info.lanIp || '192.168.1.194';

  const sessions = [
    {
      id: 'main',
      name: 'Main (chase)',
      account: 'chase',
      port: 47989,
      devices: 'All Devices (Lock-Screen Unlock)',
      accountReady: true,
      listening: Boolean(sunshine?.online) || listeningSet.has(47989),
      engine: 'Sunshine',
    },
    {
      id: 'chandler',
      name: 'Chandler',
      account: 'Chandler',
      port: 38000,
      devices: 'ROG Ally',
      accountReady: Boolean(info.accounts?.Chandler),
      listening: listeningSet.has(38000),
      engine: 'DuoStream',
    },
    {
      id: 'chance',
      name: 'Chance',
      account: 'Chance',
      port: 38100,
      devices: 'ROG Ally',
      accountReady: Boolean(info.accounts?.Chance),
      listening: listeningSet.has(38100),
      engine: 'DuoStream',
    },
    {
      id: 'cham',
      name: 'Cham',
      account: 'Cham',
      port: 38200,
      devices: 'Shared Ally, Z Fold 3, Z Fold 6',
      accountReady: Boolean(info.accounts?.Cham),
      listening: listeningSet.has(38200),
      engine: 'DuoStream',
    },
  ];

  streamingHubCache = {
    ts: now,
    data: {
      ok: true,
      powerPlan: info.powerPlan,
      awayModeActive: Boolean(info.awayModeActive),
      duoInstalled: Boolean(info.duoInstalled),
      duoStatus: info.duoStatus,
      lanIp,
      tailscaleIp,
      macAddress: info.macAddress || '',
      macAdapter: info.macAdapter || '',
      sessions,
    },
  };
  return streamingHubCache.data;
}

function loadDrops() {
  try {
    const raw = fs.readFileSync(DROPS_FILE, 'utf8');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveDrops(drops) {
  fs.writeFileSync(DROPS_FILE, JSON.stringify(drops.slice(0, 50), null, 2), 'utf8');
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function handleAction(action, payload) {
  switch (action) {
    case 'lock': {
      await runExec('rundll32.exe', ['user32.dll,LockWorkStation']);
      return { ok: true, message: 'Workstation locked.' };
    }
    case 'monitor-off': {
      const ps = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class M { [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l); }'
[M]::SendMessage([IntPtr]0xFFFF, 0x0112, [IntPtr]0xF170, [IntPtr]2) | Out-Null
`;
      await runPowerShell(ps);
      return { ok: true, message: 'Display sleep signal sent.' };
    }
    case 'hide-overlays': {
      const ps = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class H { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n); }'
$targets = Get-Process -Name 'OpenClaw.Tray.WinUI' -ErrorAction SilentlyContinue
$count = 0
foreach ($p in $targets) {
  if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
    [H]::ShowWindow($p.MainWindowHandle, 0) | Out-Null
    $count++
  }
}
Write-Output $count
`;
      const res = await runPowerShell(ps);
      return { ok: true, message: `Hidden ${res.stdout || '0'} floating overlay window(s).` };
    }
    case 'launch-steam-bp': {
      await runPowerShell('Start-Process "steam://open/bigpicture"');
      return { ok: true, message: 'Launched Steam Big Picture.' };
    }
    case 'media-playpause':
    case 'media-next':
    case 'vol-mute':
    case 'vol-up':
    case 'vol-down': {
      const vkMap = {
        'media-playpause': '0xB3',
        'media-next': '0xB0',
        'vol-mute': '0xAD',
        'vol-up': '0xAF',
        'vol-down': '0xAE',
      };
      const vk = vkMap[action];
      const ps = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class K { [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); }'
[K]::keybd_event(${vk}, 0, 0, [UIntPtr]::Zero)
[K]::keybd_event(${vk}, 0, 2, [UIntPtr]::Zero)
`;
      await runPowerShell(ps);
      return { ok: true, message: `Sent ${action}.` };
    }
    case 'ping-peer': {
      const peer = String(payload?.peer || '').trim();
      if (!/^[a-zA-Z0-9._-]{1,64}$/.test(peer)) {
        return { ok: false, message: 'Invalid peer name.' };
      }
      const res = await runExec('tailscale', ['ping', '--c', '2', peer], 8000);
      const output = res.stdout || res.stderr || 'No reply';
      return { ok: res.ok && output.includes('pong'), message: output };
    }
    case 'open-url': {
      const url = String(payload?.url || '').trim();
      if (!/^https?:\/\/[^\s"'`<>]{1,2048}$/i.test(url)) {
        return { ok: false, message: 'Only valid http(s) URLs are allowed.' };
      }
      await runPowerShell(`Start-Process -FilePath '${url.replace(/'/g, "''")}'`);
      return { ok: true, message: `Opened URL on ${os.hostname()}.` };
    }
    case 'toggle-away-mode': {
      const batPath = path.join(ROG_ALLY_DIR, 'TOGGLE-AWAY-STREAM-MODE.bat');
      if (!fs.existsSync(batPath)) {
        return { ok: false, message: 'TOGGLE-AWAY-STREAM-MODE.bat not found.' };
      }
      await runPowerShell(`Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','"${batPath.replace(/'/g, "''")}"'`);
      streamingHubCache.ts = 0;
      return { ok: true, message: 'Triggered Away Stream Mode toggle on CHAMPC (approve UAC if prompted).' };
    }
    case 'display-only-1': {
      await runExec('DisplaySwitch.exe', ['/internal'], 5000);
      return { ok: true, message: 'Switched Windows to Monitor 1 (Laptop) only.' };
    }
    case 'display-only-2': {
      await runExec('DisplaySwitch.exe', ['/external'], 5000);
      return { ok: true, message: 'Switched Windows to Monitor 2 (Ultrawide) only.' };
    }
    case 'display-extend': {
      await runExec('DisplaySwitch.exe', ['/extend'], 5000);
      return { ok: true, message: 'Restored Extended Dual Monitors (1 + 2).' };
    }
    case 'key-enter':
    case 'key-esc':
    case 'key-ctrl-v':
    case 'key-paste-enter':
    case 'key-alt-tab':
    case 'key-alt-f4':
    case 'key-win-d':
    case 'audio-picker': {
      const seqMap = {
        'key-enter': { label: 'Enter', cmds: '[K]::Tap(0x0D)' },
        'key-esc': { label: 'Esc', cmds: '[K]::Tap(0x1B)' },
        'key-ctrl-v': { label: 'Ctrl+V', cmds: '[K]::Combo(0xA2, 0x56)' },
        'key-paste-enter': { label: 'Paste + Enter', cmds: '[K]::Combo(0xA2, 0x56); Start-Sleep -Milliseconds 120; [K]::Tap(0x0D)' },
        'key-alt-tab': { label: 'Alt+Tab', cmds: '[K]::Combo(0xA4, 0x09)' },
        'key-alt-f4': { label: 'Alt+F4', cmds: '[K]::Combo(0xA4, 0x73)' },
        'key-win-d': { label: 'Win+D', cmds: '[K]::Combo(0x5B, 0x44)' },
        'audio-picker': { label: 'Audio Output Switcher (Win+Ctrl+V)', cmds: '[K]::Combo3(0x5B, 0xA2, 0x56)' },
      };
      const spec = seqMap[action];
      const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;
public class K {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void Tap(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    Thread.Sleep(30);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
  }
  public static void Combo(byte mod, byte vk) {
    keybd_event(mod, 0, 0, UIntPtr.Zero);
    Thread.Sleep(25);
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    Thread.Sleep(40);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
    keybd_event(mod, 0, 2, UIntPtr.Zero);
  }
  public static void Combo3(byte m1, byte m2, byte vk) {
    keybd_event(m1, 0, 0, UIntPtr.Zero);
    keybd_event(m2, 0, 0, UIntPtr.Zero);
    Thread.Sleep(25);
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    Thread.Sleep(40);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
    keybd_event(m2, 0, 2, UIntPtr.Zero);
    keybd_event(m1, 0, 2, UIntPtr.Zero);
  }
}
"@
${spec.cmds}
`;
      await runPowerShell(ps, 5000);
      return { ok: true, message: `Sent ${spec.label}.` };
    }
    case 'set-res-2560x1600':
    case 'set-res-1920x1200':
    case 'set-res-1920x1080':
    case 'set-res-1600x900': {
      const m = /^set-res-(\d+)x(\d+)$/.exec(action);
      const targetW = Number(m[1]);
      const targetH = Number(m[2]);
      const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class DispRes {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra;
    public int dmFields; public int dmPositionX; public int dmPositionY;
    public int dmDisplayOrientation; public int dmDisplayFixedOutput;
    public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight;
    public int dmDisplayFlags; public int dmDisplayFrequency;
    public int dmICMMethod; public int dmICMIntent; public int dmMediaType; public int dmDitherType;
    public int dmReserved1; public int dmReserved2; public int dmPanningWidth; public int dmPanningHeight;
  }
  [DllImport("user32.dll", CharSet = CharSet.Ansi)] public static extern bool EnumDisplaySettings(string dev, int modeNum, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Ansi)] public static extern int ChangeDisplaySettings(ref DEVMODE dm, int flags);
  public static string SetMode(int w, int h) {
    DEVMODE best = new DEVMODE();
    bool found = false;
    int bestHz = 0;
    for (int i = 0; ; i++) {
      DEVMODE dm = new DEVMODE();
      dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
      if (!EnumDisplaySettings(null, i, ref dm)) break;
      if (dm.dmPelsWidth == w && dm.dmPelsHeight == h && dm.dmBitsPerPel == 32 && dm.dmDisplayFrequency >= bestHz) {
        best = dm;
        bestHz = dm.dmDisplayFrequency;
        found = true;
      }
    }
    if (!found) return "UNSUPPORTED";
    int rc = ChangeDisplaySettings(ref best, 0);
    return rc == 0 ? ("OK:" + w + "x" + h + "@" + bestHz + "Hz") : ("ERR:" + rc);
  }
}
"@
Write-Output ([DispRes]::SetMode(${targetW}, ${targetH}))
`;
      const r = await runPowerShell(ps, 6000);
      const out = (r.stdout || '').trim();
      if (out.startsWith('OK:')) {
        return { ok: true, message: `Display set to ${out.slice(3)}.` };
      }
      if (out === 'UNSUPPORTED') {
        return { ok: false, message: `${targetW}x${targetH} is not supported by the active monitor (install Apollo/VDD for custom resolutions).` };
      }
      return { ok: false, message: `Resolution change failed (${out || r.stderr || 'unknown'}).` };
    }
    case 'sunshine-mon-1':
    case 'sunshine-mon-2': {
      const fKey = action === 'sunshine-mon-1' ? '0x70' : '0x71';
      const label = action === 'sunshine-mon-1' ? 'Monitor 1' : 'Monitor 2';
      const ps = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class SK { [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); }'
[SK]::keybd_event(0xA2, 0, 0, [UIntPtr]::Zero)
[SK]::keybd_event(0xA4, 0, 0, [UIntPtr]::Zero)
[SK]::keybd_event(0xA0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 35
[SK]::keybd_event(${fKey}, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 50
[SK]::keybd_event(${fKey}, 0, 2, [UIntPtr]::Zero)
[SK]::keybd_event(0xA0, 0, 2, [UIntPtr]::Zero)
[SK]::keybd_event(0xA4, 0, 2, [UIntPtr]::Zero)
[SK]::keybd_event(0xA2, 0, 2, [UIntPtr]::Zero)
`;
      await runPowerShell(ps);
      return { ok: true, message: `Sent Sunshine switch hotkey -> ${label}.` };
    }
    case 'pull-windows-m1': {
      const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class WinPull {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public static int PullToPrimary(int px, int py, int pw, int ph) {
    int moved = 0;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || IsIconic(h) || GetWindowTextLength(h) == 0) return true;
      int cloaked = 0;
      DwmGetWindowAttribute(h, 14, out cloaked, 4);
      if (cloaked != 0) return true;
      RECT r;
      if (!GetWindowRect(h, out r)) return true;
      int w = r.Right - r.Left;
      int hh = r.Bottom - r.Top;
      if (w < 120 || hh < 80) return true;
      int cx = r.Left + w / 2;
      int cy = r.Top + hh / 2;
      bool onPrimary = (cx >= px && cx < px + pw && cy >= py && cy < py + ph);
      if (!onPrimary) {
        ShowWindow(h, 9);
        int nw = Math.Min(w, pw - 80);
        int nh = Math.Min(hh, ph - 80);
        int nx = px + Math.Max(40, (pw - nw) / 2);
        int ny = py + Math.Max(40, (ph - nh) / 2);
        SetWindowPos(h, IntPtr.Zero, nx, ny, nw, nh, 0x0004 | 0x0040);
        moved++;
      }
      return true;
    }, IntPtr.Zero);
    return moved;
  }
}
"@
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$count = [WinPull]::PullToPrimary($wa.X, $wa.Y, $wa.Width, $wa.Height)
Write-Output $count
`;
      const r = await runPowerShell(ps, 8000);
      return { ok: true, message: `Pulled ${r.stdout || '0'} window(s) onto Monitor 1.` };
    }
    default:
      return { ok: false, message: `Unknown action: ${action}` };
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && pathname === '/api/telemetry') {
      const [gpu, tailnet, sunshine] = await Promise.all([
        getGpuStats(),
        getTailnetPeers(),
        getSunshineStatus(),
      ]);
      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      return sendJson(res, 200, {
        hostname: os.hostname(),
        platform: `${os.type()} ${os.release()}`,
        uptimeSec: Math.floor(os.uptime()),
        cpu: {
          model: os.cpus()[0]?.model || 'CPU',
          cores: os.cpus().length,
          utilPct: latestCpuPct,
        },
        memory: {
          usedGb: Number(((totalMem - freeMem) / 1024 ** 3).toFixed(1)),
          totalGb: Number((totalMem / 1024 ** 3).toFixed(1)),
          usedPct: Math.round(((totalMem - freeMem) / totalMem) * 100),
        },
        gpu,
        sunshine,
        tailnet,
        timestamp: Date.now(),
      });
    }

    if (req.method === 'GET' && pathname === '/api/telemetry/history') {
      if (telemetryHistory.length === 0) recordTelemetryPoint();
      return sendJson(res, 200, { ok: true, points: telemetryHistory });
    }

    if (req.method === 'GET' && pathname === '/api/ops/doctor') {
      const force = urlObj.searchParams.get('refresh') === '1';
      const report = await runDoctorChecks(force);
      return sendJson(res, 200, report);
    }

    if (req.method === 'GET' && pathname === '/api/ops/tasks') {
      const tasks = Object.entries(OPS_TASKS).map(([id, spec]) => ({
        id,
        label: spec.label,
        description: spec.description,
        script: spec.script,
        exists: fs.existsSync(path.join(TAILSCALE_ROOT, spec.script)),
      }));
      return sendJson(res, 200, { ok: true, tasks, job: lastOpsJob });
    }

    if (req.method === 'POST' && pathname === '/api/ops/run') {
      const body = await readJsonBody(req);
      const result = startOpsTask(String(body.task || ''));
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (req.method === 'POST' && pathname === '/api/ops/stop') {
      if (!activeOpsJob) return sendJson(res, 200, { ok: true, message: 'No ops job running.' });
      try {
        activeOpsJob.kill();
      } catch {
        // Ignore
      }
      return sendJson(res, 200, { ok: true, message: 'Stop signal sent to ops job.' });
    }

    if (req.method === 'POST' && pathname === '/api/ops/wol') {
      const body = await readJsonBody(req);
      const result = await sendWakeOnLan(body.mac, body.broadcast || '255.255.255.255', body.port || 9);
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (req.method === 'GET' && pathname === '/api/streaming/profiles') {
      const state = loadStreamProfilesState();
      return sendJson(res, 200, { ok: true, ...state });
    }

    if (req.method === 'POST' && pathname === '/api/streaming/profiles/select') {
      const body = await readJsonBody(req);
      const id = String(body.id || '').trim();
      const state = loadStreamProfilesState();
      const found = state.profiles.find((p) => p.id === id);
      if (!found) {
        return sendJson(res, 400, { ok: false, message: `Unknown streaming profile: ${id}` });
      }
      state.activeId = found.id;
      saveStreamProfilesState(state);
      return sendJson(res, 200, { ok: true, activeId: found.id, profile: found, message: `Active profile set to ${found.name}.` });
    }

    if (req.method === 'GET' && pathname === '/api/streaming/benchmarks') {
      return sendJson(res, 200, { ok: true, benchmarks: loadStreamBenchmarks() });
    }

    if (req.method === 'POST' && pathname === '/api/streaming/benchmark') {
      const body = await readJsonBody(req);
      const peer = String(body.peer || '').trim();
      const count = Math.max(2, Math.min(8, Number(body.count || 4)));
      if (!/^[a-zA-Z0-9._-]{1,64}$/.test(peer)) {
        return sendJson(res, 400, { ok: false, message: 'Invalid Tailscale peer name.' });
      }
      const pingRes = await runExec('tailscale', ['ping', '--c', String(count), peer], 12000);
      const output = pingRes.stdout || pingRes.stderr || '';
      const benchmark = parseTailscalePingOutput(peer, output);
      const history = loadStreamBenchmarks();
      history.unshift(benchmark);
      saveStreamBenchmarks(history);
      return sendJson(res, 200, {
        ok: benchmark.received > 0,
        benchmark,
        benchmarks: history.slice(0, 30),
        message:
          benchmark.received > 0
            ? `${peer}: Grade ${benchmark.grade} · ${benchmark.avgMs} ms avg (${benchmark.route})`
            : `No pong received from ${peer}.`,
      });
    }

    if (req.method === 'GET' && pathname === '/api/streaming/status') {
      const force = urlObj.searchParams.get('refresh') === '1';
      const data = await getStreamingHubStatus(force);
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/action') {
      const body = await readJsonBody(req);
      const result = await handleAction(body.action, body);
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (req.method === 'GET' && pathname === '/api/clipboard/pull') {
      const r = await runPowerShell('Get-Clipboard -Raw -ErrorAction SilentlyContinue');
      return sendJson(res, 200, { ok: true, text: r.stdout || '' });
    }

    if (req.method === 'POST' && pathname === '/api/clipboard/push') {
      const body = await readJsonBody(req);
      const text = String(body.text || '');
      if (!text) return sendJson(res, 400, { ok: false, message: 'Empty text.' });
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      await runPowerShell(
        `$t = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')); Set-Clipboard -Value $t`,
      );
      return sendJson(res, 200, { ok: true, message: `Copied to ${os.hostname()} clipboard.` });
    }

    if (req.method === 'GET' && pathname === '/api/drops') {
      return sendJson(res, 200, { ok: true, drops: loadDrops() });
    }

    if (req.method === 'POST' && pathname === '/api/drops') {
      const body = await readJsonBody(req);
      const text = String(body.text || '').trim();
      if (!text) return sendJson(res, 400, { ok: false, message: 'Note cannot be empty.' });
      const drops = loadDrops();
      const entry = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        text,
        isUrl: /^https?:\/\/\S+$/i.test(text),
        createdAt: new Date().toISOString(),
      };
      drops.unshift(entry);
      saveDrops(drops);
      return sendJson(res, 201, { ok: true, drop: entry, drops });
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/drops/')) {
      const id = pathname.slice('/api/drops/'.length);
      const drops = loadDrops().filter((d) => d.id !== id);
      saveDrops(drops);
      return sendJson(res, 200, { ok: true, drops });
    }

    // Ollama Local AI Proxy (127.0.0.1:11434)
    if (req.method === 'GET' && pathname === '/api/ai/models') {
      try {
        const [tagsRes, psRes] = await Promise.all([
          fetch('http://127.0.0.1:11434/api/tags'),
          fetch('http://127.0.0.1:11434/api/ps'),
        ]);
        const tags = tagsRes.ok ? await tagsRes.json() : { models: [] };
        const ps = psRes.ok ? await psRes.json() : { models: [] };
        const models = (tags.models || [])
          .filter((m) => !String(m.name || '').includes('embed'))
          .map((m) => ({
            name: m.name,
            sizeGb: Number(((m.size || 0) / 1024 ** 3).toFixed(1)),
            paramSize: m.details?.parameter_size || '',
            quant: m.details?.quantization_level || '',
          }));
        const loaded = (ps.models || []).map((m) => ({
          name: m.name,
          vramGb: Number(((m.size_vram || 0) / 1024 ** 3).toFixed(1)),
        }));
        return sendJson(res, 200, { ok: true, models, loaded });
      } catch (err) {
        return sendJson(res, 502, { ok: false, message: 'Ollama is not reachable on 127.0.0.1:11434.' });
      }
    }

    if (req.method === 'POST' && pathname === '/api/ai/unload') {
      const body = await readJsonBody(req);
      const model = String(body.model || '').trim();
      if (!model) return sendJson(res, 400, { ok: false, message: 'Model name required.' });
      const r = await fetch('http://127.0.0.1:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, keep_alive: 0 }),
      });
      return sendJson(res, r.ok ? 200 : 502, { ok: r.ok, message: r.ok ? `Unloaded ${model} from VRAM.` : 'Unload failed.' });
    }

    if (req.method === 'POST' && pathname === '/api/ai/chat') {
      const body = await readJsonBody(req, 512 * 1024);
      const model = String(body.model || '').trim();
      const messages = Array.isArray(body.messages) ? body.messages : [];
      if (!model || !messages.length) {
        return sendJson(res, 400, { ok: false, message: 'Model and messages are required.' });
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const upstream = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages, stream: true }),
        signal: ac.signal,
      });

      if (!upstream.ok || !upstream.body) {
        const errText = await upstream.text().catch(() => 'Ollama error');
        return sendJson(res, 502, { ok: false, message: errText });
      }

      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      });

      const reader = upstream.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
      } catch {
        // Client disconnected or aborted
      } finally {
        res.end();
      }
      return;
    }

    // File Drop Storage APIs (data/files/)
    if (req.method === 'GET' && pathname === '/api/files') {
      const files = fs
        .readdirSync(FILES_DIR, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => {
          const full = path.join(FILES_DIR, e.name);
          const st = fs.statSync(full);
          const ext = path.extname(e.name).toLowerCase();
          return {
            name: e.name,
            ext,
            isVideo: VIDEO_EXTS.has(ext),
            sizeBytes: st.size,
            sizeMb: Number((st.size / 1024 ** 2).toFixed(2)),
            mtimeMs: st.mtimeMs,
          };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      return sendJson(res, 200, { ok: true, files });
    }

    if (req.method === 'POST' && pathname === '/api/files/upload') {
      const rawName = decodeURIComponent(String(req.headers['x-file-name'] || 'upload.bin'));
      let safeName = sanitizeFileName(rawName);
      let destPath = path.join(FILES_DIR, safeName);
      if (fs.existsSync(destPath)) {
        const ext = path.extname(safeName);
        const stem = path.basename(safeName, ext);
        safeName = `${stem}-${Date.now().toString(36)}${ext}`;
        destPath = path.join(FILES_DIR, safeName);
      }

      const ws = fs.createWriteStream(destPath);
      let written = 0;
      req.on('data', (chunk) => {
        written += chunk.length;
      });
      await new Promise((resolve, reject) => {
        ws.on('finish', resolve);
        ws.on('error', reject);
        req.on('error', reject);
        req.pipe(ws);
      });
      return sendJson(res, 201, {
        ok: true,
        name: safeName,
        sizeBytes: written,
        message: `Uploaded ${safeName} (${(written / 1024 ** 2).toFixed(2)} MB).`,
      });
    }

    if (req.method === 'GET' && pathname.startsWith('/api/files/stream/')) {
      const name = sanitizeFileName(decodeURIComponent(pathname.slice('/api/files/stream/'.length)));
      const full = resolveSafeChild(FILES_DIR, name);
      if (!full) return sendJson(res, 400, { ok: false, message: 'Invalid filename.' });
      return streamFileWithRange(req, res, full, null);
    }

    if (req.method === 'GET' && pathname.startsWith('/api/files/download/')) {
      const name = sanitizeFileName(decodeURIComponent(pathname.slice('/api/files/download/'.length)));
      const full = resolveSafeChild(FILES_DIR, name);
      if (!full) return sendJson(res, 400, { ok: false, message: 'Invalid filename.' });
      return streamFileWithRange(req, res, full, name);
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/files/')) {
      const name = sanitizeFileName(decodeURIComponent(pathname.slice('/api/files/'.length)));
      const full = resolveSafeChild(FILES_DIR, name);
      if (!full || !fs.existsSync(full)) return sendJson(res, 404, { ok: false, message: 'File not found.' });
      fs.unlinkSync(full);
      return sendJson(res, 200, { ok: true, message: `Deleted ${name}.` });
    }

    // Local Videos & Captures Library (read-only)
    if (req.method === 'GET' && pathname === '/api/media/videos') {
      const videos = scanVideos(VIDEOS_DIR, VIDEOS_DIR).sort((a, b) => b.mtimeMs - a.mtimeMs);
      const folders = [...new Set(videos.map((v) => v.folder))].sort();
      return sendJson(res, 200, { ok: true, root: VIDEOS_DIR, folders, videos });
    }

    if (req.method === 'GET' && pathname === '/api/media/stream') {
      const rel = urlObj.searchParams.get('path') || '';
      const full = resolveSafeChild(VIDEOS_DIR, rel);
      if (!full) return sendJson(res, 400, { ok: false, message: 'Invalid video path.' });
      return streamFileWithRange(req, res, full, null);
    }

    if (req.method === 'GET' && pathname === '/api/media/download') {
      const rel = urlObj.searchParams.get('path') || '';
      const full = resolveSafeChild(VIDEOS_DIR, rel);
      if (!full) return sendJson(res, 400, { ok: false, message: 'Invalid video path.' });
      return streamFileWithRange(req, res, full, path.basename(full));
    }

    // Live Screen Peek & Remote Game/App Launcher
    if (req.method === 'GET' && pathname === '/api/screen/peek') {
      const width = Math.max(480, Math.min(1920, Number(urlObj.searchParams.get('w') || 1280)));
      const jpg = await captureScreenJpeg(width);
      if (!jpg) return sendJson(res, 500, { ok: false, message: 'Screen capture failed.' });
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': jpg.length,
        'Cache-Control': 'no-store',
      });
      res.end(jpg);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/launcher/games') {
      const games = scanSteamGames();
      const quickApps = [
        { id: 'steam-bp', name: 'Steam Big Picture', category: 'Gaming' },
        { id: 'xbox-app', name: 'Xbox App', category: 'Gaming' },
        { id: 'emulation', name: 'Shared Emulation', category: 'Gaming' },
        { id: 'discord', name: 'Discord', category: 'Social' },
        { id: 'chrome', name: 'Google Chrome', category: 'Browser' },
        { id: 'explorer', name: 'File Explorer', category: 'System' },
        { id: 'taskmgr', name: 'Task Manager', category: 'System' },
      ];
      return sendJson(res, 200, { ok: true, games, quickApps });
    }

    if (req.method === 'POST' && pathname === '/api/launcher/launch') {
      const body = await readJsonBody(req);
      if (body.appId) {
        const appId = String(body.appId).trim();
        if (!/^\d{1,10}$/.test(appId)) {
          return sendJson(res, 400, { ok: false, message: 'Invalid Steam AppID.' });
        }
        await runPowerShell(`Start-Process "steam://rungameid/${appId}"`);
        return sendJson(res, 200, { ok: true, message: `Launching Steam App ${appId} on ${os.hostname()}…` });
      }
      const quickId = String(body.quickId || '').trim();
      const quickMap = {
        'steam-bp': 'Start-Process "steam://open/bigpicture"',
        'xbox-app': 'Start-Process "explorer.exe" "shell:AppsFolder\\Microsoft.GamingApp_8wekyb3d8bbwe!Microsoft.Xbox.App"',
        emulation: 'Start-Process "explorer.exe" "C:\\Sync\\Emulation"',
        discord: 'Start-Process "$env:LOCALAPPDATA\\Discord\\Update.exe" -ArgumentList "--processStart Discord.exe"',
        chrome: 'Start-Process "chrome.exe"',
        explorer: 'Start-Process "explorer.exe"',
        taskmgr: 'Start-Process "taskmgr.exe"',
      };
      if (!quickMap[quickId]) {
        return sendJson(res, 400, { ok: false, message: 'Unknown app target.' });
      }
      await runPowerShell(quickMap[quickId]);
      return sendJson(res, 200, { ok: true, message: `Launched ${quickId} on ${os.hostname()}.` });
    }

    // Private Study & Notes AI (RAG) APIs
    if (req.method === 'GET' && pathname === '/api/notes/status') {
      const folderCounts = {};
      for (const meta of Object.values(ragIndex.files || {})) {
        folderCounts[meta.label] = (folderCounts[meta.label] || 0) + 1;
      }
      return sendJson(res, 200, {
        ok: true,
        indexing: ragIndexing,
        updatedAt: ragIndex.updatedAt,
        fileCount: Object.keys(ragIndex.files || {}).length,
        chunkCount: (ragIndex.chunks || []).length,
        folders: folderCounts,
      });
    }

    if (req.method === 'POST' && pathname === '/api/notes/index') {
      const result = await rebuildRagIndex();
      return sendJson(res, result.ok ? 200 : 409, result);
    }

    if (req.method === 'POST' && pathname === '/api/notes/ask') {
      const body = await readJsonBody(req);
      const question = String(body.question || '').trim();
      const model = String(body.model || 'qwen2.5:latest').trim();
      const mode = String(body.mode || 'qa'); // 'qa' | 'quiz'
      const folderFilter = String(body.folder || 'ALL');
      if (!question) return sendJson(res, 400, { ok: false, message: 'Question is required.' });
      if (!(ragIndex.chunks || []).length) {
        return sendJson(res, 400, { ok: false, message: 'Notes index is empty. Tap Index Notes first.' });
      }

      const [qVec] = await embedBatch([question]);
      const pool =
        folderFilter === 'ALL'
          ? ragIndex.chunks
          : ragIndex.chunks.filter((c) => c.folder === folderFilter);

      const top = pool
        .map((c) => ({ ...c, score: cosineSim(qVec, c.vec) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

      const contextBlock = top
        .map((c, idx) => `[Source ${idx + 1}: ${c.source}]\n${c.text}`)
        .join('\n\n---\n\n');

      const systemPrompt =
        mode === 'quiz'
          ? 'You are a concise certification & study tutor. Using ONLY the provided local notes, create 3 high-value multiple-choice or short-answer quiz questions with an Answer Key at the bottom. Cite [Source N] for each answer.'
          : 'You are a private local study assistant. Answer the user using ONLY the provided local notes below. Cite sources as [Source N]. If the notes do not contain the answer, say so clearly.';

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const upstream = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: true,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: `Local Notes:\n${contextBlock}\n\nRequest: ${question}` },
          ],
        }),
        signal: ac.signal,
      });

      if (!upstream.ok || !upstream.body) {
        return sendJson(res, 502, { ok: false, message: 'Ollama chat failed.' });
      }

      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      });

      // Emit retrieved sources first as a metadata line
      res.write(
        `${JSON.stringify({
          sources: top.map((c, i) => ({
            num: i + 1,
            source: c.source,
            score: Number(c.score.toFixed(2)),
          })),
        })}\n`,
      );

      const reader = upstream.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
      } catch {
        // Aborted
      } finally {
        res.end();
      }
      return;
    }

    // Automate My Day YouTube Studio APIs
    if (req.method === 'GET' && pathname === '/api/yt/status') {
      const ready = listYtBucket(YT_READY_DIR);
      const uploaded = listYtBucket(YT_UPLOADED_DIR);
      let briefingSnippet = '';
      const briefingPath = path.join(AUTOMATE_DIR, 'daily_briefing.md');
      if (fs.existsSync(briefingPath)) {
        try {
          briefingSnippet = fs.readFileSync(briefingPath, 'utf8').slice(0, 1800);
        } catch {
          briefingSnippet = '';
        }
      }
      return sendJson(res, 200, {
        ok: true,
        dir: AUTOMATE_DIR,
        readyCount: ready.length,
        uploadedCount: uploaded.length,
        job: lastYtJob,
        briefingSnippet,
      });
    }

    if (req.method === 'GET' && pathname === '/api/yt/videos') {
      const bucket = urlObj.searchParams.get('bucket') === 'uploaded' ? 'uploaded' : 'ready';
      const dir = bucket === 'uploaded' ? YT_UPLOADED_DIR : YT_READY_DIR;
      return sendJson(res, 200, { ok: true, bucket, videos: listYtBucket(dir) });
    }

    if (req.method === 'GET' && pathname === '/api/yt/stream') {
      const bucket = urlObj.searchParams.get('bucket') === 'uploaded' ? 'uploaded' : 'ready';
      const file = sanitizeFileName(urlObj.searchParams.get('file') || '');
      const full = resolveSafeChild(bucket === 'uploaded' ? YT_UPLOADED_DIR : YT_READY_DIR, file);
      if (!full) return sendJson(res, 400, { ok: false, message: 'Invalid file.' });
      return streamFileWithRange(req, res, full, null);
    }

    if (req.method === 'GET' && pathname === '/api/yt/download') {
      const bucket = urlObj.searchParams.get('bucket') === 'uploaded' ? 'uploaded' : 'ready';
      const file = sanitizeFileName(urlObj.searchParams.get('file') || '');
      const full = resolveSafeChild(bucket === 'uploaded' ? YT_UPLOADED_DIR : YT_READY_DIR, file);
      if (!full) return sendJson(res, 400, { ok: false, message: 'Invalid file.' });
      return streamFileWithRange(req, res, full, file);
    }

    if (req.method === 'POST' && pathname === '/api/yt/run') {
      const body = await readJsonBody(req);
      const result = startAutomateTask(String(body.task || ''));
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (req.method === 'POST' && pathname === '/api/yt/stop') {
      if (!activeYtJob) return sendJson(res, 200, { ok: true, message: 'No job running.' });
      try {
        activeYtJob.kill();
      } catch {
        // Ignore
      }
      return sendJson(res, 200, { ok: true, message: 'Stop signal sent.' });
    }

    // Static assets
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);
    if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    fs.createReadStream(fullPath).pipe(res);
  } catch (err) {
    sendJson(res, 500, { ok: false, message: err?.message || 'Internal error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Tailnet Command Center listening on http://${HOST}:${PORT}`);
});
