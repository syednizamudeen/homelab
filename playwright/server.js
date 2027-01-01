// POST /run/<name> runs automations/<name>.js and returns what it returns, as JSON.
// POST /run/<name>?background=1 returns a job id straight away. Check it with GET /jobs/<id>.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const AUTOMATIONS = path.join(__dirname, 'automations');
const TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS || 240_000);
const BACKGROUND_TIMEOUT_MS = 6 * 60 * 60 * 1000;

async function run(file, input, timeoutMs) {
  // Forget the last loaded copies, so edited scripts work without a restart.
  for (const loaded of Object.keys(require.cache)) {
    if (loaded.startsWith(AUTOMATIONS)) delete require.cache[loaded];
  }
  const automation = require(file);

  const browser = await chromium.launch();
  const stop = new AbortController(); // lets scripts cancel downloads on timeout
  let timer;
  try {
    const page = await browser.newPage();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Timed out after ${timeoutMs / 1000}s`));
        stop.abort();
      }, timeoutMs);
    });
    return await Promise.race([automation({ page, input, signal: stop.signal }), timeout]);
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}

// One run at a time, to go easy on the laptop. Extra requests wait their turn.
function createQueue() {
  let last = Promise.resolve();
  return (task) => {
    const result = last.then(task);
    last = result.catch(() => {});
    return result;
  };
}
const enqueue = createQueue();
const enqueueBackground = createQueue(); // separate, so long downloads don't hold up quick runs

const jobs = new Map(); // forgotten when the container restarts
function startJob(name, file, input) {
  const id = randomUUID();
  jobs.set(id, { name, status: 'running' });
  enqueueBackground(() => run(file, input, BACKGROUND_TIMEOUT_MS)).then(
    (result) => {
      console.log(`${name}: done in background`);
      jobs.set(id, { name, status: 'done', result: result ?? null });
    },
    (error) => {
      console.error(`${name}: failed in background`, error);
      jobs.set(id, { name, status: 'failed', error: error.message });
    },
  );
  return id;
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

    const jobId = req.method === 'GET' && req.url.match(/^\/jobs\/([a-f0-9-]+)$/)?.[1];
    if (jobId) {
      const job = jobs.get(jobId);
      return job ? send(200, { ok: true, ...job }) : send(404, { ok: false, error: 'Unknown job' });
    }

    const [, name, background] =
      (req.method === 'POST' && req.url.match(/^\/run\/([a-z0-9-]+)(\?background=1)?$/)) || [];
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

    if (background) return send(202, { ok: true, job: startJob(name, file, input) });

    try {
      const result = await enqueue(() => run(file, input, TIMEOUT_MS));
      console.log(`${name}: ok`);
      send(200, { ok: true, result: result ?? null });
    } catch (error) {
      console.error(`${name}: failed`, error);
      send(500, { ok: false, error: error.message });
    }
  })
  .listen(3000, () => console.log('Playwright runner listening on :3000'));
