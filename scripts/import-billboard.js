#!/usr/bin/env node
/**
 * Imports Billboard Hot 100 hits into the catalog.
 *
 * Source: mhollingshead/billboard-hot-100 (weekly charts since 1958).
 * Every song peaking at or above the configured threshold is resolved to a
 * Deezer preview (iTunes as a fallback) and appended to data/songs.source.tsv.
 * The chart debut year is the authoritative release year; Deezer album dates
 * are reissue dates and are only used when they predate the debut by a year.
 *
 * Usage: node scripts/import-billboard.js [--max-peak=12] [--limit=N] [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DATA, artistKey, titleKey, buildExistingIndex, loadCatalog, resolveDeezerFull,
  resolveDeezerLoose, resolveItunes, groupFlag, genreForArtist, readResolvedCache,
  writeResolvedCache,
} from './lib/track-resolver.js';

const RAW = path.join(DATA, '.cache-billboard-raw.json');
const RAW_URL = 'https://raw.githubusercontent.com/mhollingshead/billboard-hot-100/main/all.json';
const CACHE = path.join(DATA, '.cache', 'billboard-import.json');
const SOURCE = path.join(DATA, 'songs.source.tsv');
const REPORT = path.join(DATA, 'billboard-report.json');

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : fallback;
};
const MAX_PEAK = Number(argValue('max-peak', 12));
const RETRY_MISSING = args.includes('--retry-missing');
const LIMIT = Number(argValue('limit', 0));
const WORKERS = Number(argValue('workers', 6));
const DRY = args.includes('--dry-run');

const log = (...m) => console.log('[billboard]', ...m);

function cleanArtist(value = '') {
  let artist = String(value)
    .replace(/\s+Featuring\s+/gi, ' feat. ')
    .replace(/\s+/g, ' ')
    .trim();
  if (artist.length > 3 && artist === artist.toUpperCase()) {
    artist = artist.toLowerCase().replace(/(^|[\s/(&.])([a-z])/g, (m, p, c) => p + c.toUpperCase());
  }
  return artist;
}

function cleanTitle(value = '') {
  return String(value).replace(/\s+/g, ' ').trim();
}

async function loadRaw() {
  if (!fs.existsSync(RAW)) {
    log('downloading Billboard Hot 100 archive (44 MB) …');
    const res = await fetch(RAW_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fs.writeFileSync(RAW, Buffer.from(await res.arrayBuffer()));
  }
  return JSON.parse(fs.readFileSync(RAW, 'utf8'));
}

function collect(weeks) {
  const songs = new Map();
  for (const week of weeks) {
    for (const row of week.data || []) {
      if (row.this_week === null) continue;
      const key = `${titleKey(row.song)}|${artistKey(row.artist)}`;
      const date = week.date;
      const cur = songs.get(key);
      if (!cur) {
        songs.set(key, {
          title: cleanTitle(row.song),
          artist: cleanArtist(row.artist),
          peak: row.peak_position ?? row.this_week,
          weeks: row.weeks_on_chart ?? 1,
          first: date,
          last: date,
        });
      } else {
        cur.peak = Math.min(cur.peak, row.peak_position ?? row.this_week);
        cur.weeks = Math.max(cur.weeks, row.weeks_on_chart ?? cur.weeks);
        if (date < cur.first) cur.first = date;
        if (date > cur.last) cur.last = date;
      }
    }
  }
  return [...songs.values()];
}

function parseSourceKeys() {
  const keys = new Set();
  for (const line of fs.readFileSync(SOURCE, 'utf8').split('\n')) {
    const p = line.split('|');
    if (p.length >= 5) keys.add(`${titleKey(p[4])}|${artistKey(p[3])}`);
  }
  return keys;
}

/** Dominant genre per artist from the existing catalog. */
function artistGenres(songs) {
  const counts = new Map();
  for (const song of songs) {
    const key = artistKey(song.artist);
    if (!counts.has(key)) counts.set(key, new Map());
    const genres = counts.get(key);
    genres.set(song.genre, (genres.get(song.genre) || 0) + 1);
  }
  const map = new Map();
  for (const [artist, genres] of counts) {
    const [genre, count] = [...genres.entries()].sort((a, b) => b[1] - a[1])[0];
    const total = [...genres.values()].reduce((a, b) => a + b, 0);
    if (count >= Math.max(2, total * 0.6)) map.set(artist, genre);
  }
  return map;
}

const COMPILATION = /\b(greatest hits|best of|essential|gold|collection|anthology|hits|icon|definitive|ultimate|very best)\b/i;

function decideYear(chartYear, hit) {
  const albumYear = hit.albumYear;
  if (chartYear >= 1965 && albumYear && albumYear === chartYear - 1 && !COMPILATION.test(hit.album || '')) {
    return albumYear;
  }
  return chartYear;
}

async function main() {
  const weeks = await loadRaw();
  const catalog = loadCatalog();
  const existing = buildExistingIndex(catalog.songs);
  const sourceKeys = parseSourceKeys();
  const artistGenre = artistGenres(catalog.songs);

  const all = collect(weeks)
    .filter((song) => Number.isFinite(song.peak) && song.peak <= MAX_PEAK)
    .map((song) => ({ ...song, chartYear: Number(song.first.slice(0, 4)) }))
    .filter((song) => song.chartYear >= 1950 && song.chartYear <= 2026);

  const fresh = all.filter((song) => {
    const key = `${titleKey(song.title)}|${artistKey(song.artist)}`;
    if (sourceKeys.has(key)) return false;
    return !existing.find(song.title, song.artist);
  });
  log(`${all.length} songs peak<=${MAX_PEAK}, ${fresh.length} not in catalog`);
  fresh.sort((a, b) => a.peak - b.peak || a.chartYear - b.chartYear);

  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { cache = {}; }

  let todo = LIMIT ? fresh.slice(0, LIMIT) : fresh;
  if (RETRY_MISSING) todo = todo.filter((song) => cache[`${song.title}|${song.artist}`] === null);
  log(`resolving ${todo.length} songs with ${WORKERS} workers`);

  let done = 0;
  let failed = 0;
  const rows = [];
  const added = [];

  let cursor = 0;
  async function worker() {
    while (cursor < todo.length) {
      const song = todo[cursor++];
      const cacheKey = `${song.title}|${song.artist}`;
      const cached = cache[cacheKey];
      if (cached !== undefined && !(RETRY_MISSING && cached === null)) continue;
      const knownGenre = genreForArtist(song.artist, artistGenre.get(artistKey(song.artist)) || null);
      let hit = null;
      try {
        hit = await resolveDeezerFull({ ...song, year: song.chartYear }, { knownGenre });
        if (!hit) hit = await resolveDeezerLoose({ ...song, year: song.chartYear });
        if (!hit) hit = await resolveItunes({ ...song, year: song.chartYear });
      } catch (err) {
        log('lookup failed', cacheKey, err.message);
      }
      cache[cacheKey] = hit;
      done += 1;
      if (done % 200 === 0) {
        writeResolvedCache(mergeCache(readResolvedCache(), cache));
        fs.writeFileSync(CACHE, JSON.stringify(cache));
        log(`${done}/${todo.length} resolved (${failed} without preview)`);
      }
      if (!hit) { failed += 1; continue; }

      const year = decideYear(song.chartYear, hit);
      const genre = knownGenre || hit.genre || 'pop';
      const group = groupFlag(song.artist);
      added.push({
        title: song.title,
        artist: song.artist,
        year,
        genre,
        group,
        tags: [song.peak <= 12 ? 'chart' : 'billboard'],
        peak: song.peak,
        weeks: song.weeks,
        chartYear: song.chartYear,
        deezerGenre: hit.deezerGenre || null,
        album: hit.album,
        popularity: hit.popularity || null,
        matchTitle: hit.matchTitle || hit.title,
        matchArtist: hit.matchArtist || hit.artist,
      });
      rows.push(`${year}|${genre}|${group ? 'G' : 'S'}|${song.artist}|${song.title}|chart`);
    }
  }

  await Promise.all(Array.from({ length: WORKERS }, worker));
  fs.writeFileSync(CACHE, JSON.stringify(cache));
  writeResolvedCache(mergeCache(readResolvedCache(), cache));

  added.sort((a, b) => a.year - b.year);
  const byGenre = added.reduce((acc, s) => ((acc[s.genre] = (acc[s.genre] || 0) + 1), acc), {});
  const byDecade = added.reduce((acc, s) => {
    const d = `${Math.floor(s.year / 10) * 10}s`;
    acc[d] = (acc[d] || 0) + 1;
    return acc;
  }, {});
  fs.writeFileSync(REPORT, JSON.stringify({
    generatedAt: new Date().toISOString(), maxPeak: MAX_PEAK, candidates: all.length,
    resolved: added.length, failed, byGenre, byDecade, added,
  }, null, 2));

  if (DRY) {
    log(`dry run: ${added.length} rows ready (not written)`);
  } else {
    const lines = fs.readFileSync(SOURCE, 'utf8').replace(/\n+$/, '').split('\n');
    const have = new Set(lines.map((line) => {
      const p = line.split('|');
      return p.length >= 5 ? `${titleKey(p[4])}|${artistKey(p[3])}` : '';
    }));
    const uniqueRows = rows.filter((row) => {
      const p = row.split('|');
      const k = `${titleKey(p[4])}|${artistKey(p[3])}`;
      if (have.has(k)) return false;
      have.add(k);
      return true;
    });
    lines.push(...uniqueRows);
    lines.sort((a, b) => {
      const ay = Number(a.split('|')[0]) || 0;
      const by = Number(b.split('|')[0]) || 0;
      if (ay !== by) return ay - by;
      return a.localeCompare(b);
    });
    fs.writeFileSync(SOURCE, `${lines.join('\n')}\n`);
    log(`wrote ${uniqueRows.length} rows to data/songs.source.tsv`);
  }
  log(`resolved ${added.length}, without preview ${failed}`);
  log('genres', JSON.stringify(byGenre));
  log('decades', JSON.stringify(byDecade));
}

function mergeCache(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (!value) continue;
    target[key] = {
      source: value.itunesId ? 'itunes' : 'deezer',
      sourceId: String(value.itunesId || value.deezerId || ''),
      deezerId: value.deezerId || null,
      itunesId: value.itunesId || null,
      art: value.art || null,
      duration: value.duration || null,
      isrc: value.isrc || null,
      score: value.score || 20,
      matchedTitle: value.matchTitle || value.title,
      matchedArtist: value.matchArtist || value.artist,
      album: value.album || null,
      popularity: value.popularity || null,
      spotifyId: null,
    };
  }
  return target;
}

main().catch((err) => { console.error(err); process.exit(1); });
