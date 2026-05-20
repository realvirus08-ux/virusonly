// ═══════════════════════════════════════════════════════════════
// FiveM Maestro — server.js  (Node.js + Express backend)
// Place at project root. Run: node server.js
// Requires: npm install express cors archiver dotenv
// ═══════════════════════════════════════════════════════════════
'use strict';

require('dotenv').config();

const express  = require('express');
const cors     = require('cors');
const path     = require('path');
const archiver = require('archiver');

const { buildMasterSystemPrompt } = require('./training/MASTER_SYSTEM_PROMPT');

const app = express();

// ── Middleware ────────────────────────────────────────────────
app.use(cors({ origin: process.env.ALLOWED_ORIGIN || '*' }));
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── Model config ──────────────────────────────────────────────
const MODELS = {
  opus:   'claude-opus-4-6',
  sonnet: 'claude-sonnet-4-6',
  haiku:  'claude-haiku-4-5-20251001',
};

const PRICES = {
  'claude-opus-4-6':           { input: 5,  output: 25 },
  'claude-sonnet-4-6':         { input: 3,  output: 15 },
  'claude-haiku-4-5-20251001': { input: 1,  output: 5  },
};

// ── Parse --- FILE: ... --- blocks from AI response ───────────
function parseFiles(text) {
  const files = {};
  const re = /---\s*FILE:\s*([^\n\-]+?)\s*---\n([\s\S]*?)---\s*END FILE\s*---/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    files[m[1].trim()] = m[2].trim();
  }
  return files;
}

// ── Call Claude API ───────────────────────────────────────────
async function callClaude(systemPrompt, messages, modelKey, maxTokens = 8192) {
  const model = MODELS[modelKey] || MODELS.sonnet;

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type':          'application/json',
      'x-api-key':             process.env.ANTHROPIC_API_KEY,
      'anthropic-version':     '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system:     systemPrompt,
      messages,
    }),
  });

  const data = await response.json();

  if (data.error) {
    throw new Error(`Claude API error: ${data.error.message}`);
  }

  return {
    text:  data.content?.[0]?.text || '',
    usage: data.usage || { input_tokens: 0, output_tokens: 0 },
    model,
  };
}

// ── Calc cost ─────────────────────────────────────────────────
function calcCost(model, inTok, outTok) {
  const p = PRICES[model] || PRICES['claude-sonnet-4-6'];
  return ((inTok / 1_000_000) * p.input) + ((outTok / 1_000_000) * p.output);
}

// ════════════════════════════════════════════════════════════════
// ROUTES
// ════════════════════════════════════════════════════════════════

// ── POST /api/generate ────────────────────────────────────────
app.post('/api/generate', async (req, res) => {
  const {
    messages,
    framework = 'QBCore',
    mode      = 'maestro',
    tags      = 'job,nui',
    model     = 'sonnet',
  } = req.body;

  if (!messages || !messages.length) {
    return res.status(400).json({ error: 'No messages provided' });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: 'ANTHROPIC_API_KEY not set in .env' });
  }

  try {
    const systemPrompt = buildMasterSystemPrompt(framework, mode, tags);
    const maxTokens    = (mode === 'maestro') ? 8192 : 4096;
    const result       = await callClaude(systemPrompt, messages, model, maxTokens);
    const files        = parseFiles(result.text);
    const cost         = calcCost(result.model, result.usage.input_tokens, result.usage.output_tokens);

    return res.json({
      text:  result.text,
      files,
      usage: result.usage,
      cost:  cost.toFixed(6),
      model: result.model,
    });
  } catch (err) {
    console.error('[/api/generate]', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// ── POST /api/fix ─────────────────────────────────────────────
app.post('/api/fix', async (req, res) => {
  const {
    code,
    error:     errMsg   = 'No error provided',
    filename            = 'script.lua',
    framework           = 'QBCore',
  } = req.body;

  if (!code) {
    return res.status(400).json({ error: 'No code provided' });
  }

  const systemPrompt = buildMasterSystemPrompt(framework, 'fix', 'debug,bugfix');
  const userMessage  =
    `File: ${filename}\n\nError message:\n${errMsg}\n\nCode:\n\`\`\`\n${code}\n\`\`\``;

  try {
    const result = await callClaude(
      systemPrompt,
      [{ role: 'user', content: userMessage }],
      'sonnet',
      4096,
    );
    return res.json({
      text:  result.text,
      files: parseFiles(result.text),
    });
  } catch (err) {
    console.error('[/api/fix]', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// ── POST /api/download ────────────────────────────────────────
app.post('/api/download', (req, res) => {
  const { files, resourceName = 'fivem-resource' } = req.body;

  if (!files || !Object.keys(files).length) {
    return res.status(400).json({ error: 'No files provided' });
  }

  // Sanitise resource folder name
  const safeName = resourceName
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'fivem-resource';

  res.setHeader('Content-Type',        'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}.zip"`);
  res.setHeader('Cache-Control',       'no-cache');

  const archive = archiver('zip', { zlib: { level: 9 } });

  archive.on('error', err => {
    console.error('[/api/download] archiver error:', err.message);
    // Headers already sent; nothing more to do
  });

  archive.pipe(res);

  // Add every generated file under the resource folder
  for (const [filePath, content] of Object.entries(files)) {
    archive.append(content, { name: `${safeName}/${filePath}` });
  }

  // Auto-generate README.md if the AI did not produce one
  if (!files['README.md']) {
    const readme = [
      `# ${safeName}`,
      '',
      'Generated by FiveM Maestro AI',
      '',
      '## Installation',
      `1. Copy the \`${safeName}\` folder into your server's \`resources/\` directory`,
      `2. Add \`ensure ${safeName}\` to your \`server.cfg\``,
      '3. Run the SQL file in \`sql/install.sql\` if present',
      '4. Edit settings in \`config/config.lua\`',
      '5. Restart your server',
      '',
      '## Dependencies',
      'Check the \`dependencies\` block in \`fxmanifest.lua\`.',
      'Ensure all listed resources start **before** this one in \`server.cfg\`.',
    ].join('\n');

    archive.append(readme, { name: `${safeName}/README.md` });
  }

  archive.finalize();
});

// ── GET /api/health ───────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  res.json({
    ok:      true,
    version: '2.0.0',
    apiKey:  process.env.ANTHROPIC_API_KEY ? 'set' : 'MISSING',
    time:    new Date().toISOString(),
  });
});

// ── Serve frontend for all other routes ──────────────────────
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Start ─────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '3000', 10);

app.listen(PORT, () => {
  console.log('');
  console.log('  ✅  FiveM Maestro is running');
  console.log(`  🌐  http://localhost:${PORT}`);
  console.log(`  🔑  API key: ${process.env.ANTHROPIC_API_KEY ? 'set ✅' : 'MISSING ❌  — edit .env'}`);
  console.log('');
});
