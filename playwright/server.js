// POST /run/<name> runs automations/<name>.js and returns what it returns, as JSON.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const AUTOMATIONS = path.join(__dirname, 'automations');
const TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS || 240_000);

async function run(file, input) {
  // Forget the last loaded copy, so edited scripts work without a restart.
  delete require.cache[file];
  const automation = require(file);

  const browser = await chromium.launch();
  let timer;
  try {
    const page = await browser.newPage();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Timed out after ${TIMEOUT_MS / 1000}s`)),
        TIMEOUT_MS,
      );
    });
    return await Promise.race([automation({ page, input }), timeout]);
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}

// One browser at a time, to go easy on the laptop. Extra requests wait their turn.
let queue = Promise.resolve();
function enqueue(job) {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req.setEncoding('utf8')) body += chunk;
  return body.trim() ? JSON.parse(body) : {};
}

http
  .createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });

    const name = req.method === 'POST' && req.url.match(/^\/run\/([a-z0-9-]+)$/)?.[1];
    const file = name && path.join(AUTOMATIONS, `${name}.js`);
    if (!file || !fs.existsSync(file)) {
      return send(404, { ok: false, error: 'Not found. Use POST /run/<automation-name>' });
    }

    let input;
    try {
      input = await readJson(req);
    } catch {
      return send(400, { ok: false, error: 'Request body is not valid JSON' });
    }

    try {
      const result = await enqueue(() => run(file, input));
      console.log(`${name}: ok`);
      send(200, { ok: true, result: result ?? null });
    } catch (error) {
      console.error(`${name}: failed`, error);
      send(500, { ok: false, error: error.message });
    }
  })
  .listen(3000, () => console.log('Playwright runner listening on :3000'));
