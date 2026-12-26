#!/usr/bin/env node
/**
 * Seeds data/.cache/resolved.json from an existing data/catalog.json.
 *
 * The cache is gitignored, so a fresh clone would re-resolve every song before
 * build-catalog can rebuild. Copying the already verified previews/artwork from
 * the committed catalog keeps rebuilds offline and instant.
 *
 * Usage: node scripts/seed-resolved-cache.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA, readResolvedCache, writeResolvedCache } from './lib/track-resolver.js';

const catalog = JSON.parse(fs.readFileSync(path.join(DATA, 'catalog.json'), 'utf8'));
const cache = readResolvedCache();
let seeded = 0;

for (const song of catalog.songs) {
  const key = `${song.title}|${song.artist}`;
  if (cache[key]) continue;
  if (!song.deezerId && !song.itunesId) continue;
  cache[key] = {
    source: song.source || (song.itunesId ? 'itunes' : 'deezer'),
    sourceId: String(song.itunesId || song.deezerId || ''),
    deezerId: song.deezerId || null,
    itunesId: song.itunesId || null,
    art: song.art || null,
    duration: song.duration || null,
    isrc: song.isrc || null,
    score: song.matchScore || 20,
    matchedTitle: song.title,
    matchedArtist: song.artist,
    album: song.album || null,
    popularity: song.popularity ?? null,
    spotifyId: song.spotifyId || null,
  };
  seeded += 1;
}

writeResolvedCache(cache);
console.log(`[seed] ${seeded} cache entries from catalog, ${Object.keys(cache).length} total`);
