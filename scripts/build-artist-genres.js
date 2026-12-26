#!/usr/bin/env node
/**
 * Builds data/artist-genres.json from Wikidata (P136 genre) for every artist in
 * the catalog plus the Billboard candidate pool. Used by the importers so that
 * a genre is assigned per artist instead of per album (Deezer album genres are
 * noisy for compilations).
 *
 * Usage: node scripts/build-artist-genres.js [--refresh]
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT, norm, artistKey, loadCatalog } from './lib/track-resolver.js';

const OUT = path.join(DATA, 'artist-genres.json');
const BILLBOARD_CACHE = path.join(DATA, '.cache', 'billboard-import.json');
const RAW = path.join(DATA, '.cache-billboard-raw.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PRIORITY = [
  [/schlager|volksmusik|volkstuemlich/i, 'schlager'],
  [/deutschrap|german hip hop|german rap/i, 'deutschrap'],
  [/hip hop|hip-hop|rap\b/i, 'hiphop'],
  [/metal|hardcore punk/i, 'metal'],
  [/punk/i, 'punk'],
  [/ska/i, 'ska'],
  [/reggae|dancehall|dub\b/i, 'reggae'],
  [/latin|reggaeton|salsa|bachata|merengue|cumbia|mambo/i, 'latin'],
  [/country|americana|bluegrass/i, 'country'],
  [/folk/i, 'folk'],
  [/jazz|swing|bebop|big band/i, 'jazz'],
  [/classical|opera|baroque/i, 'klassik'],
  [/soundtrack|film score|musical/i, 'film'],
  [/disco|funk/i, 'funk'],
  [/r&b|rhythm and blues|soul|blues/i, 'rnb'],
  [/electronic|house music|techno|trance|dance music|dance-pop|edm|electro|synth/i, 'electronic'],
  [/indie|alternative|shoegaze|grunge/i, 'indie'],
  [/rock|rock and roll|rock'n'roll/i, 'rock'],
  [/pop/i, 'pop'],
];

function genreFromLabels(labels) {
  const text = labels.join(' | ');
  for (const [re, genre] of PRIORITY) if (re.test(text)) return genre;
  return null;
}

function candidateArtists() {
  const names = new Set();
  for (const song of loadCatalog().songs) names.add(song.artist);
  for (const [key, hit] of Object.entries(readJson(BILLBOARD_CACHE, {}))) {
    if (!hit) continue;
    const [title, artist] = key.split('|');
    if (title && artist) names.add(artist);
  }
  if (fs.existsSync(RAW)) {
    try {
      const weeks = JSON.parse(fs.readFileSync(RAW, 'utf8'));
      for (const week of weeks) for (const row of week.data || []) if (row.artist) names.add(row.artist);
    } catch { /* ignore */ }
  }
  return [...names];
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function labelVariants(artist) {
  const clean = String(artist).replace(/\s+feat\..*$/i, '').replace(/\s+Featuring\s+.*$/i, '').trim();
  const variants = new Set([clean, clean.replace(/&/g, 'and'), clean.replace(/\band\b/g, '&')]);
  if (/^the /i.test(clean)) variants.add(clean.replace(/^the /i, ''));
  else variants.add(`The ${clean}`);
  return [...variants].filter((v) => v.length > 1).slice(0, 3);
}

async function sparql(query) {
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'HitsterWeb/4.13 (+https://github.com/openhands/hitster-web)', accept: 'application/sparql-results+json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch {
      await sleep(1200 * (i + 1));
    }
  }
  return null;
}

async function main() {
  const refresh = process.argv.includes('--refresh');
  const existing = readJson(OUT, { genres: {} });
  const known = existing.genres || {};
  const artists = candidateArtists();
  const pending = artists.filter((artist) => !known[artistKey(artist)]);
  console.log(`[genres] ${artists.length} artists, ${pending.length} to resolve`);

  const chunks = [];
  for (let i = 0; i < pending.length; i += 40) chunks.push(pending.slice(i, i + 40));

  let done = 0;
  for (const chunk of chunks) {
    const values = [];
    const lookup = new Map();
    for (const artist of chunk) {
      for (const variant of labelVariants(artist)) {
        const safe = variant.replace(/["\\]/g, '');
        values.push(`"${safe}"@en`);
        lookup.set(norm(variant), artist);
      }
    }
    const query = `SELECT ?name ?genreLabel WHERE {
      VALUES ?name { ${values.join(' ')} }
      ?artist rdfs:label ?name ; wdt:P136 ?genre .
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,de". }
    }`;
    const data = await sparql(query);
    const byArtist = new Map();
    for (const row of data?.results?.bindings || []) {
      const artist = lookup.get(norm(row.name.value));
      if (!artist) continue;
      if (!byArtist.has(artist)) byArtist.set(artist, new Set());
      byArtist.get(artist).add(row.genreLabel.value);
    }
    for (const artist of chunk) {
      const labels = [...(byArtist.get(artist) || [])];
      const genre = genreFromLabels(labels);
      if (genre) known[artistKey(artist)] = genre;
      else if (labels.length === 0) known[artistKey(artist)] = null;
    }
    done += chunk.length;
    if (done % 200 < 40) {
      fs.writeFileSync(OUT, `${JSON.stringify({ generatedAt: new Date().toISOString(), source: 'Wikidata P136', genres: known }, null, 0)}\n`);
      console.log(`[genres] ${done}/${pending.length}`);
    }
    await sleep(400);
  }

  for (const [key, value] of Object.entries(known)) if (!value) delete known[key];
  fs.writeFileSync(OUT, `${JSON.stringify({ generatedAt: new Date().toISOString(), source: 'Wikidata P136', genres: known }, null, 0)}\n`);
  const counts = Object.values(known).reduce((acc, g) => ((acc[g] = (acc[g] || 0) + 1), acc), {});
  console.log(`[genres] ${Object.keys(known).length} artists tagged`, JSON.stringify(counts));
}

main().catch((err) => { console.error(err); process.exit(1); });
