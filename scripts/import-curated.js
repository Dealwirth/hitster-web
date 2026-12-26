#!/usr/bin/env node
/**
 * Imports the curated lists in data/curated/*.tsv.
 *
 * Line format: year|artist|title[|genre][|tags]
 *  - year 0 means "unknown, take it from the release metadata"
 *  - without a genre field the file name is the genre (classics-* files carry
 *    the genre per line and are tagged `classics`)
 *
 * Usage: node scripts/import-curated.js [--only=jazz,classics] [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DATA, artistKey, titleKey, buildExistingIndex, loadCatalog, resolveDeezerFull,
  resolveItunes, groupFlag, genreForArtist, readResolvedCache, writeResolvedCache,
} from './lib/track-resolver.js';

const CURATED = path.join(DATA, 'curated');
const SOURCE = path.join(DATA, 'songs.source.tsv');
const CACHE = path.join(DATA, '.cache', 'curated-import.json');
const REPORT = path.join(DATA, 'curated-report.json');

const VALID_GENRES = new Set([
  'pop', 'rock', 'indie', 'electronic', 'hiphop', 'rnb', 'funk', 'metal',
  'punk', 'country', 'folk', 'jazz', 'schlager', 'deutschpop', 'deutschrap',
  'latin', 'reggae', 'film', 'klassik', 'ndw', 'ska',
]);

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const only = args.find((a) => a.startsWith('--only='))?.split('=')[1]?.split(',') || null;
const log = (...m) => console.log('[curated]', ...m);

function readSourceKeys() {
  const keys = new Set();
  for (const line of fs.readFileSync(SOURCE, 'utf8').split('\n')) {
    const p = line.split('|');
    if (p.length >= 5) keys.add(`${titleKey(p[4])}|${artistKey(p[3])}`);
  }
  return keys;
}

function parseFile(file) {
  const base = path.basename(file, '.tsv');
  const isClassics = base.startsWith('classics');
  const fileGenre = isClassics ? null : base;
  const rows = [];
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const p = line.split('|').map((s) => s.trim());
    if (p.length < 3) continue;
    const year = Number(p[0]);
    const artist = p[1];
    const title = p[2];
    if (!artist || !title) continue;
    let genre = fileGenre;
    let tags = [];
    for (const extra of p.slice(3)) {
      if (!extra) continue;
      if (VALID_GENRES.has(extra)) genre = extra;
      else if (extra === 'G' || extra === 'S') tags.push(`group=${extra}`);
      else tags.push(...extra.split(',').map((t) => t.trim()).filter(Boolean));
    }
    if (!genre || !VALID_GENRES.has(genre)) {
      log(`skip invalid genre in ${base}: ${line}`);
      continue;
    }
    if (isClassics) tags.push('classics');
    rows.push({
      year: Number.isFinite(year) && year >= 1950 && year <= 2026 ? year : 0,
      artist,
      title,
      genre,
      tags: [...new Set(tags.filter((t) => !t.startsWith('group=')))],
      forcedGroup: tags.includes('group=G') ? true : tags.includes('group=S') ? false : null,
      file: base,
    });
  }
  return rows;
}

const COMPILATION = /\b(greatest hits|best of|essential|gold|collection|anthology|hits|icon|definitive|ultimate|very best)\b/i;

function decideYear(curatedYear, hit) {
  if (!curatedYear) return hit.albumYear || hit.year || 2000;
  const albumYear = hit.albumYear;
  if (albumYear && Math.abs(albumYear - curatedYear) <= 1 && !COMPILATION.test(hit.album || '')) return albumYear;
  return curatedYear;
}

async function main() {
  const files = fs.readdirSync(CURATED)
    .filter((name) => name.endsWith('.tsv'))
    .filter((name) => !only || only.some((prefix) => name.startsWith(prefix)))
    .map((name) => path.join(CURATED, name));
  const all = files.flatMap(parseFile);
  log(`${all.length} curated rows in ${files.length} files`);

  const catalog = loadCatalog();
  const existing = buildExistingIndex(catalog.songs);
  const sourceKeys = readSourceKeys();

  const fresh = [];
  const seen = new Set();
  for (const row of all) {
    const key = `${titleKey(row.title)}|${artistKey(row.artist)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (sourceKeys.has(key)) continue;
    if (existing.find(row.title, row.artist)) continue;
    fresh.push(row);
  }
  log(`${fresh.length} rows not in catalog`);

  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { cache = {}; }

  let cursor = 0;
  let done = 0;
  let failed = 0;
  const rows = [];
  const added = [];

  async function worker() {
    while (cursor < fresh.length) {
      const row = fresh[cursor++];
      const cacheKey = `${row.title}|${row.artist}`;
      if (cache[cacheKey] === undefined) {
        const knownGenre = genreForArtist(row.artist, row.genre);
        let hit = null;
        try {
          hit = await resolveDeezerFull({ ...row, year: row.year || null }, { knownGenre });
          if (!hit) hit = await resolveItunes({ ...row, year: row.year || null });
        } catch (err) {
          log('lookup failed', cacheKey, err.message);
        }
        cache[cacheKey] = hit;
      }
      const hit = cache[cacheKey];
      done += 1;
      if (done % 100 === 0) {
        writeResolvedCache(mergeCache(readResolvedCache(), cache));
        fs.writeFileSync(CACHE, JSON.stringify(cache));
        log(`${done}/${fresh.length} resolved (${failed} without preview)`);
      }
      if (!hit) { failed += 1; continue; }

      const year = decideYear(row.year, hit);
      const genre = row.genre;
      const group = row.forcedGroup ?? groupFlag(row.artist);
      const tags = [...new Set([...row.tags, 'curated'])];
      added.push({
        title: row.title, artist: row.artist, year, genre, group, tags,
        source: row.file, matchedTitle: hit.matchTitle || hit.title, matchedArtist: hit.matchArtist || hit.artist,
        album: hit.album, deezerGenre: hit.deezerGenre || null, popularity: hit.popularity || null,
      });
      rows.push(`${year}|${genre}|${group ? 'G' : 'S'}|${row.artist}|${row.title}|${tags.join(',')}`);
    }
  }

  await Promise.all(Array.from({ length: 6 }, worker));
  fs.writeFileSync(CACHE, JSON.stringify(cache));
  writeResolvedCache(mergeCache(readResolvedCache(), cache));

  added.sort((a, b) => a.year - b.year);
  const byFile = added.reduce((acc, s) => ((acc[s.source] = (acc[s.source] || 0) + 1), acc), {});
  fs.writeFileSync(REPORT, JSON.stringify({
    generatedAt: new Date().toISOString(), total: all.length, resolved: added.length, failed, byFile, added,
  }, null, 2));

  if (DRY) {
    log(`dry run: ${added.length} rows ready`);
  } else {
    const lines = fs.readFileSync(SOURCE, 'utf8').replace(/\n+$/, '').split('\n');
    const have = new Set(lines.map((line) => {
      const p = line.split('|');
      return p.length >= 5 ? `${titleKey(p[4])}|${artistKey(p[3])}` : '';
    }));
    const unique = rows.filter((row) => {
      const p = row.split('|');
      const k = `${titleKey(p[4])}|${artistKey(p[3])}`;
      if (have.has(k)) return false;
      have.add(k);
      return true;
    });
    lines.push(...unique);
    lines.sort((a, b) => {
      const ay = Number(a.split('|')[0]) || 0;
      const by = Number(b.split('|')[0]) || 0;
      if (ay !== by) return ay - by;
      return a.localeCompare(b);
    });
    fs.writeFileSync(SOURCE, `${lines.join('\n')}\n`);
    log(`wrote ${unique.length} rows to data/songs.source.tsv`);
  }
  log(`resolved ${added.length}, without preview ${failed}`);
  log('by file', JSON.stringify(byFile));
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
