// Deletes movies that einthusan-movies.js downloaded. Nothing else can be deleted.
//
// Without input it only returns the movies: {"movies": [{"file": "Title (2026).mp4", "sizeMb": 900}]}
// With {"delete": ["Title (2026).mp4"]} it deletes those for good. They stay in the history, so they
// are not downloaded again.
const fs = require('node:fs');
const path = require('node:path');
const { readHistory, targetFile } = require('./einthusan-movies.js');

module.exports = async ({ input }) => {
  const movies = findDownloaded();
  if (!input.delete) return { movies: [...movies].map(([file, { sizeMb }]) => ({ file, sizeMb })) };

  const deleted = [];
  const failed = [];
  for (const file of new Set(input.delete)) {
    try {
      const movie = movies.get(file);
      if (!movie) throw new Error('Not a downloaded movie');
      fs.unlinkSync(movie.fullPath);
      deleted.push({ file, sizeMb: movie.sizeMb });
    } catch (error) {
      failed.push({ file, error: error.message });
    }
  }
  return { deleted, failed };
};

// The history can also name a movie you uploaded yourself. A downloaded file was last written just
// before its history entry, so leave out any file where the times differ.
function findDownloaded() {
  const movies = new Map();
  for (const movie of Object.values(readHistory())) {
    const fullPath = targetFile(movie);
    const stats = fs.lstatSync(fullPath, { throwIfNoEntry: false });
    if (!stats?.isFile()) continue;
    const delay = new Date(movie.downloadedAt) - stats.mtimeMs;
    if (!(delay > -1_000 && delay < 60_000)) continue;
    movies.set(path.basename(fullPath), { fullPath, sizeMb: Math.round(stats.size / 1024 ** 2) });
  }
  return movies;
}
