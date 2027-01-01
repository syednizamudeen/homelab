// Logs in to Einthusan, finds recently added movies and saves the good ones for Jellyfin, using the
// site's own "download now" link. The account must include downloads.
//
// A movie is saved if it is from 2026 or later, its Storyline and Performance ratings are 2.5 or
// more, and it has not been downloaded before. Unrated movies don't pass.
//
// Needs MOVIE_USER and MOVIE_PASS in .env. Run it in the background, because movies take longer than
// the normal time limit: POST /run/einthusan-movies?background=1
//
// Optional input, with the defaults:
//   {"language": "tamil", "days": 14, "minYear": 2026, "minRating": 2.5, "download": true}
// With "download": false it only returns the movies it would save, in a few seconds.
// With "only": ["<id>"] it saves just those movies from the list, whatever their year and ratings.
//
// Einthusan's terms ban automated access, so the account could be blocked. Keep runs rare.
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const SITE = 'https://einthusan.tv';
const MAX_PAGES = 10;
const MOVIES_DIR = '/movies';
const HISTORY_FILE = path.join(MOVIES_DIR, '.downloaded.json');
const KEEP_FREE_BYTES = 10 * 1024 ** 3;
const CHECKED_RATINGS = ['Storyline', 'Performance']; // the others don't suit every kind of film

module.exports = async ({ page, input, signal }) => {
  const { language = 'tamil', days = 14, minYear = 2026, minRating = 2.5, download = true, only } = input;

  await login(page, language);
  const movies = await findRecent(page, language, days);
  return saveMovies(page, movies, { minYear, minRating, download, only, signal });
};
Object.assign(module.exports, { readHistory, targetFile }); // for delete-movies.js

async function login(page, language) {
  const { MOVIE_USER, MOVIE_PASS } = process.env;
  if (!MOVIE_USER || !MOVIE_PASS) throw new Error('Set MOVIE_USER and MOVIE_PASS in .env');

  // Say no to the cookie popup whenever it appears.
  const disagree = page.getByRole('button', { name: 'DISAGREE', exact: true });
  await page.addLocatorHandler(disagree, () => disagree.click());

  await page.goto(`${SITE}/login/?lang=${language}`, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-email').fill(MOVIE_USER);
  await page.locator('#login-password').fill(MOVIE_PASS);
  await page.locator('#login-submit').click();

  try {
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
  } catch {
    const message = await page.locator('#UINotify .info').allInnerTexts();
    throw new Error(`Login failed: ${message.join(' ').trim() || 'no message from the site'}`);
  }
}

async function findRecent(page, language, days) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const movies = [];

  // The list is newest first, so stop at the first page that reaches an older movie.
  for (let number = 1; number <= MAX_PAGES; number++) {
    const found = await readPage(page, language, number);
    const recent = found.filter((movie) => new Date(movie.addedAt) >= since);
    movies.push(...recent);
    if (recent.length < found.length) break;
  }
  return movies;
}

async function readPage(page, language, number) {
  const url = `${SITE}/movie/results/?find=Recent&lang=${language}&page=${number}`;
  const cards = page.locator('#UIMovieSummary > ul > li');

  // The site sometimes returns an empty page or drops the connection, so try twice.
  for (let attempt = 1; ; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await cards.first().waitFor({ timeout: 20_000 });
      break;
    } catch (error) {
      if (attempt === 2) throw new Error(`Could not read page ${number} of the movie list: ${error.message}`);
      await page.waitForTimeout(5_000);
    }
  }

  // The site puts your user ID here only when you are logged in.
  if (!(await page.locator('#login-popup').getAttribute('data-user'))) {
    throw new Error('Login failed: the movie list still shows as logged out');
  }

  return cards.evaluateAll((items) =>
    items.map((item) => {
      const text = (selector) => item.querySelector(selector)?.textContent.trim() || null;
      const link = (selector) => item.querySelector(selector)?.href || null;
      const people = [...item.querySelectorAll('.prof')].map((person) => ({
        name: person.querySelector('p').textContent.trim(),
        role: person.querySelector('label').textContent.trim(),
      }));
      // Scores by category, such as {"Action": 2.7, "Storyline": 3.9}. Empty if too few people voted.
      const ratings = Object.fromEntries(
        [...item.querySelectorAll('.average-rating li')].map((rating) => [
          rating.querySelector('label').textContent.trim(),
          Number(rating.querySelector('p').dataset.value),
        ]),
      );
      return {
        title: text('h3'),
        year: Number(item.querySelector('.info p').firstChild.textContent),
        dubbed: Boolean(item.querySelector('.dubbed')),
        ratings,
        synopsis: text('.synopsis'),
        cast: people.filter((p) => ['Lead', 'Supporting'].includes(p.role)).map((p) => p.name),
        directors: people.filter((p) => p.role === 'Director').map((p) => p.name),
        addedAt: item.querySelector('time').getAttribute('datetime'),
        url: link('a.title'),
        poster: item.querySelector('.block1 img')?.src || null,
        imdb: link('.extras a[href*="imdb.com"]'),
        trailer: link('.extras a[href*="youtube.com"]'),
      };
    }),
  );
}

async function saveMovies(page, movies, { minYear, minRating, download, only, signal }) {
  const history = readHistory();
  const wanted = [];
  const downloaded = [];
  const skipped = [];
  const notMatching = [];
  const failed = [];
  const notFound = new Set(only);

  for (const movie of movies) {
    const label = `${movie.title} (${movie.year})`;
    try {
      const id = movieId(movie.url);
      if (only && !notFound.delete(id)) continue;
      const file = targetFile(movie);
      const entry = { id, title: movie.title, year: movie.year };
      if (!history[id] && fs.existsSync(file)) remember(history, entry);
      const reason = only ? null : reasonToSkip(movie, minYear, minRating);
      if (history[id]) skipped.push(label);
      else if (reason) notMatching.push({ movie: label, reason });
      else wanted.push({ label, file, entry, url: movie.url, ratings: movie.ratings });
    } catch (error) {
      failed.push({ movie: label, error: error.message });
    }
  }

  for (const id of notFound) failed.push({ movie: id, error: 'No longer in the list' });

  for (const { label, file, entry, url } of download ? wanted : []) {
    try {
      const size = await saveFile(await findLink(page, url), file, signal);
      remember(history, entry);
      downloaded.push({ movie: label, file, sizeMb: Math.round(size / 1024 ** 2) });
    } catch (error) {
      if (signal.aborted) throw error; // out of time, so don't try the rest
      failed.push({ movie: label, error: error.message });
    }
  }

  // Fail the job, so n8n notices. Movies that did download are kept and skipped next time.
  if (failed.length) {
    throw new Error(`Downloaded ${downloaded.length}, failed ${JSON.stringify(failed)}`);
  }
  if (!download) {
    const available = wanted.map(({ label, entry, ratings }) => ({ id: entry.id, movie: label, ratings }));
    return { available, skipped, notMatching };
  }
  return { downloaded, skipped, notMatching };
}

function reasonToSkip({ year, ratings }, minYear, minRating) {
  if (year < minYear) return `older than ${minYear}`;
  const scores = CHECKED_RATINGS.map((name) => [name, ratings?.[name]]);
  if (scores.some(([, score]) => typeof score !== 'number')) return 'not enough ratings yet';
  const low = scores.filter(([, score]) => score < minRating);
  if (!low.length) return null;
  return `below ${minRating}: ${low.map(([name, score]) => `${name} ${score.toFixed(2)}`).join(', ')}`;
}

// Remembers finished movies by their Einthusan id, so deleted or renamed ones are not fetched again.
// To download a movie again, delete its file and its entry here.
function readHistory() {
  return fs.existsSync(HISTORY_FILE) ? JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')) : {};
}

function remember(history, { id, title, year }) {
  history[id] = { title, year, downloadedAt: new Date().toISOString() };
  fs.writeFileSync(`${HISTORY_FILE}.tmp`, JSON.stringify(history, null, 2));
  fs.renameSync(`${HISTORY_FILE}.tmp`, HISTORY_FILE);
}

function movieId(url) {
  const id = String(url).startsWith(`${SITE}/movie/watch/`) && new URL(url).pathname.split('/')[3];
  if (!id) throw new Error(`Not a movie link: ${url}`);
  return id;
}

// Jellyfin recognises "Title (Year).mp4".
function targetFile({ title, year }) {
  const safeTitle = String(title).replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!safeTitle || !Number.isInteger(year)) throw new Error('Each movie needs a title and a year');
  return path.join(MOVIES_DIR, `${safeTitle} (${year}).mp4`);
}

async function findLink(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const button = page.locator('#download-content[href^="http"]');
  await button.waitFor({ state: 'attached', timeout: 30_000 }).catch(() => {
    throw new Error('No "download now" link. Does this account include downloads?');
  });
  const link = new URL(await button.getAttribute('href'));
  if (link.protocol !== 'https:' || !link.hostname.endsWith('.einthusan.io')) {
    throw new Error(`Unexpected download site: ${link.hostname}`);
  }
  return link;
}

async function saveFile(link, file, signal) {
  const response = await fetch(link, { signal });
  const size = Number(response.headers.get('content-length'));
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !size || /text|json/.test(type)) {
    await response.body?.cancel();
    throw new Error(`Download refused (status ${response.status}, type "${type}")`);
  }

  const disk = fs.statfsSync(MOVIES_DIR);
  if (disk.bavail * disk.bsize - size < KEEP_FREE_BYTES) {
    await response.body.cancel();
    throw new Error('Not enough disk space (keeps 10 GB free)');
  }

  // Keep a temporary name until it is complete, so Jellyfin never sees half a movie.
  const partial = `${file}.part`;
  try {
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(partial), { signal });
    const saved = fs.statSync(partial).size;
    if (saved !== size) throw new Error(`Incomplete download (${saved} of ${size} bytes)`);
    fs.renameSync(partial, file);
  } catch (error) {
    fs.rmSync(partial, { force: true });
    throw error;
  }
  return size;
}
