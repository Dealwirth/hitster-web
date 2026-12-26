#!/usr/bin/env node
/**
 * Adds cross-cutting tags to data/songs.source.tsv:
 *  - chart    Billboard Hot 100 top hits
 *  - classics the curated "everybody knows this" list
 *  - german   German-language songs (widens the Deutsch version pool)
 *
 * Tags live in the source TSV so build-catalog keeps them.
 * Usage: node scripts/tag-catalog.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT, norm, artistKey, titleKey } from './lib/track-resolver.js';

const SOURCE = path.join(DATA, 'songs.source.tsv');
const CURATED = path.join(DATA, 'curated');
const RAW = path.join(DATA, '.cache-billboard-raw.json');
const GERMAN_GENRES = new Set(['deutschpop', 'deutschrap', 'schlager', 'ndw']);

function readSongs() {
  const lines = fs.readFileSync(SOURCE, 'utf8').replace(/\n+$/, '').split('\n');
  const songs = [];
  for (const line of lines) {
    const p = line.split('|');
    if (p.length < 5) { songs.push({ raw: line }); continue; }
    songs.push({
      year: Number(p[0]), genre: p[1], group: p[2], artist: p[3], title: p[4],
      tags: new Set((p[5] || '').split(',').map((t) => t.trim()).filter(Boolean)),
      raw: line,
    });
  }
  return songs;
}

function index(songs) {
  const exact = new Map();
  const byTitle = new Map();
  for (const song of songs) {
    if (!song.title) continue;
    exact.set(`${titleKey(song.title)}|${artistKey(song.artist)}`, song);
    const t = titleKey(song.title);
    if (!byTitle.has(t)) byTitle.set(t, []);
    byTitle.get(t).push(song);
  }
  return {
    find(title, artist) {
      const t = titleKey(title);
      const a = artistKey(artist);
      const direct = exact.get(`${t}|${a}`);
      if (direct) return direct;
      for (const song of byTitle.get(t) || []) {
        const sa = artistKey(song.artist);
        if (sa === a || sa.includes(a) || a.includes(sa)) return song;
      }
      return null;
    },
  };
}

// Acts with German lyrics outside the German-genre buckets (rock, punk, metal,
// indie). German-language pop/rap/schlager/NDW is covered by the genres above.
const GERMAN_LANGUAGE_ARTISTS = `
rammstein|die toten hosen|die arzte|kraftklub|jennifer rostrock|madsen|tomte|killerpilze|panik|
selig|oomph|eisbrecher|mono inc|unheilig|bohse onkelz|betontod|frei.wild|helleluya|massendefekt|
callejon|donots|seeed|deichkind|beginner|absolute beginner|blumentopf|dendemann|max herre|freundeskreis|
jan delay|samy deluxe|afrob|torch|advanced chemistry|fettes brot|fanta 4|die fantastischen vier|
frittenbude|prinz pi|casper|sido|bushido|kool savas|haftbefehl|kollegah|farid bang|ssio|luciano|
nina chuba|01099|domiziana|tlow|t low|apache 207|capital bra|samra|raf camora|bonez mc|gzuz|kontra k|
trettmann|ufo361|shindy|bausa|rin|nura|juju|shirin david|badmomzjay|katja krasavice|sxtn|
clueso|max giesinger|tim bendzko|andreas bourani|mark forster|namika|wincent weiss|cro|lea|
wir sind helden|juli|silbermond|revolverheld|sportfreunde stiller|annenmaykantereit|ich ich|
puhdys|city|karat|silly|renft|electra|hoehnER|hohner|bap|bläck fööss|black fooss|daf|
der plan|fehlfarben|ideal|nena|spliff|trio|hubert kah|spider murphy gang|geier sturzflug|
falco|peter schilling|joachim witt|opus|sts|rainhard fendrich|georg danzer|wolfgang ambros|
hannes wader|konstantin wecker|reinhard mey|udo jurgens|roy black|nicole|andrea berg|matthias reim|
wolfgang petry|mickie krause|dj otzi|andreas gabalier|santiano|vanessa mai|michelle|beatrice egli|
roland kaiser|helene fischer|guildo horn|stefan raab|erste allgemeine verunsicherung|eav|unheilig|
blumfeld|tocotronic|die sterne|kante|mittagspause|abwarts|die goldenen zitronen|element of crime|
annett louisan|faber|selig|ton steine scherben|haindling|drahdiwaberl|ostbahn kurti|
`.split('|').map((name) => artistKey(name)).filter(Boolean);

function germanArtists() {
  return new Set(GERMAN_LANGUAGE_ARTISTS);
}

function billboardHits(maxPeak = 12) {
  const keys = new Set();
  if (!fs.existsSync(RAW)) return keys;
  const weeks = JSON.parse(fs.readFileSync(RAW, 'utf8'));
  const seen = new Map();
  for (const week of weeks) {
    for (const row of week.data || []) {
      const key = `${titleKey(row.song)}|${artistKey(row.artist)}`;
      const peak = row.peak_position ?? row.this_week;
      if (!seen.has(key) || peak < seen.get(key)) seen.set(key, peak);
    }
  }
  for (const [key, peak] of seen) if (peak <= maxPeak) keys.add(key);
  return keys;
}

function classicsRows() {
  const rows = [];
  for (const file of fs.readdirSync(CURATED).filter((f) => f.startsWith('classics') && f.endsWith('.tsv'))) {
    for (const line of fs.readFileSync(path.join(CURATED, file), 'utf8').split('\n')) {
      const parts = line.trim().split('|');
      if (parts.length >= 3 && !line.startsWith('#')) rows.push({ year: Number(parts[0]), artist: parts[1], title: parts[2] });
    }
  }
  return rows;
}

function main() {
  const songs = readSongs();
  const finder = index(songs);
  const hits = billboardHits(12);
  const germans = germanArtists();

  let chart = 0;
  let classics = 0;
  let german = 0;

  const allHits = billboardHits(1000);
  for (const song of songs) {
    if (!song.title) continue;
    const key = `${titleKey(song.title)}|${artistKey(song.artist)}`;
    const isHit = hits.has(key);
    // `chart` means a genuine top-12 hit; every other chart entry is `billboard`
    // so familiarity filters and fame ranking stay honest.
    if (allHits.has(key) && !isHit) {
      if (song.tags.delete('chart')) chart -= 1;
      song.tags.add('billboard');
    }
    if (isHit && !song.tags.has('chart')) { song.tags.add('chart'); song.tags.delete('billboard'); chart += 1; }
    if ((GERMAN_GENRES.has(song.genre) || germans.has(artistKey(song.artist))) && !song.tags.has('german')) {
      song.tags.add('german'); german += 1;
    }
  }

  const missing = [];
  for (const row of classicsRows()) {
    const song = finder.find(row.title, row.artist);
    if (!song) { missing.push(`${row.year} ${row.artist} – ${row.title}`); continue; }
    if (!song.tags.has('classics')) { song.tags.add('classics'); classics += 1; }
  }

  const out = songs.map((song) => {
    if (!song.title) return song.raw;
    return [song.year, song.genre, song.group, song.artist, song.title, [...song.tags].join(',')].join('|');
  });
  fs.writeFileSync(SOURCE, `${out.join('\n')}\n`);

  console.log(`[tags] chart=${chart} classics=${classics} german=${german}`);
  if (missing.length) {
    console.log(`[tags] ${missing.length} classics not in catalog:`);
    for (const line of missing) console.log('  -', line);
  }
}

main();
