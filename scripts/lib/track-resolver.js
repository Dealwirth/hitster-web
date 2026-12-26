/**
 * Shared iTunes/Deezer lookup used by the catalog importers.
 *
 * iTunes is the primary source because one request returns title, artist,
 * release date, genre, artwork and a 30 second preview. Deezer is the fallback
 * for tracks iTunes does not carry.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '../..');
export const DATA = path.join(ROOT, 'data');

const UA = 'HitsterWeb/4.13 (+https://github.com/openhands/hitster-web)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function norm(value = '') {
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Artist key used for lookups: keeps collaborations but drops trailing credits. */
export function artistKey(value = '') {
  return norm(value)
    .replace(/\b(feat|featuring|ft|with)\b.*$/, '')
    .replace(/^the /, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Title key without version suffixes, so remasters match the original. */
export function titleKey(value = '') {
  return norm(value)
    .replace(/\b(remaster(ed)?|radio edit|single version|album version|mono|stereo|deluxe|bonus track|edit|version)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Title without any parenthetical or dash suffix. */
export function baseTitle(value = '') {
  return titleKey(
    String(value)
      .replace(/\s*[([].*?[)\]]\s*/g, ' ')
      .replace(/\s+-\s+.*$/, ' ')
  );
}

export function tokens(value) {
  return new Set(norm(value).split(' ').filter(Boolean));
}

export function jaccard(a, b) {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  return inter / (A.size + B.size - inter);
}

const BAD_TRACK = /\b(karaoke|tribute|instrumental|made famous|in the style of|originally performed|cover version|8 ?bit|nightcore|lullaby|music box|string quartet|piano tribute|backing track|demo|re-?recorded)\b/i;
const LIVE_TRACK = /\b(live|unplugged|session)\b/i;
const BAD_COLLECTION = /\b(karaoke|tribute|in the style of|made famous|cover version|hits of|songs of|performs the songs)\b/i;
const ART_ALBUM = /\b(greatest hits|best of|essential|gold|collection|anthology|very best|hits|icon|definitive|ultimate)\b/i;

const GENRE_RULES = [
  [/deutschrap|german rap|hip-hop\/rap.*deutsch/i, 'deutschrap'],
  [/schlager/i, 'schlager'],
  [/deutschpop|german pop|neue deutsche welle/i, 'deutschpop'],
  [/hip-hop|rap/i, 'hiphop'],
  [/r&b|soul/i, 'rnb'],
  [/metal|hardcore/i, 'metal'],
  [/punk/i, 'punk'],
  [/ska/i, 'ska'],
  [/reggae|dancehall|dub/i, 'reggae'],
  [/latin|salsa|reggaeton|bachata|merengue|cumbia|regional mexican|música mexicana/i, 'latin'],
  [/country|americana|bluegrass/i, 'country'],
  [/folk|singer\/songwriter/i, 'folk'],
  [/jazz|swing|big band|bebop/i, 'jazz'],
  [/soundtrack|musical|original score|filmmusik|disney/i, 'film'],
  [/classical|klassik|opera|baroque|romantic/i, 'klassik'],
  [/funk|disco/i, 'funk'],
  [/electronic|dance|house|techno|trance|edm|club|dubstep|electro/i, 'electronic'],
  [/indie|alternative/i, 'indie'],
  [/rock|rock und roll|rock'n'roll|grunge|hard rock/i, 'rock'],
  [/pop/i, 'pop'],
];

export function genreFromItunes(name) {
  for (const [re, genre] of GENRE_RULES) if (re.test(String(name || ''))) return genre;
  return null;
}

export function isGroupName(artist = '') {
  return /\s(&|and|feat\.?|featuring|vs\.?|x|with)\s/i.test(artist)
    || /\b(band|orchestra|ensemble|quartet|quintet|trio|duo|sisters|brothers|boys|girls|kids|choir|collective|project|crew|posse|gang|family|experience|section|players|combo|revue|show)\b/i.test(artist)
    || /^the\s/i.test(artist);
}

let artistTypes = null;
export function loadArtistTypes() {
  if (artistTypes) return artistTypes;
  artistTypes = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA, 'artist-types.json'), 'utf8'));
    for (const [name, entry] of Object.entries(raw.artists || {})) artistTypes.set(norm(name), entry);
  } catch { /* optional */ }
  return artistTypes;
}

let artistGenres = null;
export function loadArtistGenres() {
  if (artistGenres) return artistGenres;
  artistGenres = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA, 'artist-genres.json'), 'utf8'));
    for (const [name, genre] of Object.entries(raw.genres || {})) artistGenres.set(name, genre);
  } catch { /* optional */ }
  return artistGenres;
}

/** Genre for an artist: Wikidata map first, then the catalog's dominant genre. */
export function genreForArtist(artist, catalogGenre = null) {
  if (catalogGenre) return catalogGenre;
  const map = loadArtistGenres();
  return map.get(artistKey(artist)) || map.get(norm(artist)) || null;
}

export function groupFlag(artist) {
  const types = loadArtistTypes();
  const hit = types.get(norm(artist)) || types.get(artistKey(artist));
  if (hit && typeof hit.group === 'boolean') return hit.group;
  return isGroupName(artist);
}

export function loadCatalog() {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, 'catalog.json'), 'utf8'));
  } catch {
    return { songs: [] };
  }
}

/** Index of existing songs for duplicate detection. */
export function buildExistingIndex(songs) {
  const exact = new Map();
  const byTitle = new Map();
  for (const song of songs) {
    exact.set(`${titleKey(song.title)}|${artistKey(song.artist)}`, song);
    const t = titleKey(song.title);
    if (!byTitle.has(t)) byTitle.set(t, []);
    byTitle.get(t).push(song);
  }
  return {
    exact,
    find(title, artist) {
      const t = titleKey(title);
      const a = artistKey(artist);
      const direct = exact.get(`${t}|${a}`);
      if (direct) return direct;
      for (const song of byTitle.get(t) || []) {
        const sa = artistKey(song.artist);
        if (sa === a || sa.includes(a) || a.includes(sa)) return song;
        if (jaccard(sa, a) >= 0.6) return song;
      }
      return null;
    },
  };
}

export class RateLimiter {
  constructor(perSecond) {
    this.gap = 1000 / perSecond;
    this.next = 0;
  }
  async wait() {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.gap;
    if (at > now) await sleep(at - now);
  }
}

export const itunesLimiter = new RateLimiter(4);
export const deezerLimiter = new RateLimiter(9);

let itunesBlockedUntil = 0;
let itunesForbidden = 0;
export function itunesAvailable() {
  return Date.now() > itunesBlockedUntil;
}

export async function fetchJson(url, { timeout = 15000, tries = 3, provider = null } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': UA } });
      if (res.status === 403) {
        itunesForbidden += 1;
        if (itunesForbidden >= 3) itunesBlockedUntil = Date.now() + 10 * 60 * 1000;
        throw Object.assign(new Error('HTTP 403'), { blocked: itunesForbidden >= 3 });
      }
      if (res.status === 429) throw Object.assign(new Error('HTTP 429'), { throttled: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      itunesForbidden = 0;
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (err.blocked) break;
      await sleep(err.throttled ? 1500 * (i + 1) : 600 * (i + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function titleMatches(resultTitle, wanted) {
  const a = titleKey(resultTitle);
  const b = titleKey(wanted);
  if (a === b) return 2;
  const ab = baseTitle(resultTitle);
  const bb = baseTitle(wanted);
  if (ab && bb && ab === bb) return 2;
  if (a.startsWith(b) || b.startsWith(a)) return 1;
  if (jaccard(a, b) >= 0.8) return 1;
  return 0;
}

function artistMatches(resultArtist, wanted) {
  const a = artistKey(resultArtist);
  const b = artistKey(wanted);
  if (!a || !b) return 0;
  if (a === b) return 2;
  if (a.includes(b) || b.includes(a)) return 2;
  // Billboard credits often add "With The ...", "& His Orchestra" or a feature.
  const firstA = a.split(' ').slice(0, 3).join(' ');
  const firstB = b.split(' ').slice(0, 3).join(' ');
  if (firstA && firstB && (a.startsWith(firstB) || b.startsWith(firstA))) return 1;
  const j = jaccard(a, b);
  if (j >= 0.66) return 1;
  return 0;
}

function yearOf(date) {
  const m = /^(\d{4})/.exec(String(date || ''));
  return m ? Number(m[1]) : null;
}

/**
 * Resolve a single track.
 * @param {{title:string, artist:string, year?:number, genre?:string, chartYear?:number}} want
 * @returns {Promise<null|{itunesId:number, title:string, artist:string, year:number|null,
 *   genre:string|null, art:string, previewUrl:string, duration:number|null, album:string|null,
 *   isrc:string|null, score:number, minYear:number|null, liveOnly:boolean}>}
 */
export async function resolveItunes(want) {
  if (!itunesAvailable()) return null;
  const queries = [
    `${want.title} ${want.artist}`,
    `${want.title}`,
  ];
  let best = null;
  let bestScore = 0;
  const seen = new Set();
  const candidates = [];
  for (const q of queries) {
    await itunesLimiter.wait();
    let data;
    try {
      data = await fetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=25&country=DE`);
    } catch {
      continue;
    }
    for (const item of data?.results || []) {
      if (!item?.previewUrl || !item.trackName || !item.artistName) continue;
      if (seen.has(item.trackId)) continue;
      seen.add(item.trackId);
      candidates.push(item);
      if (BAD_TRACK.test(item.trackName) || BAD_TRACK.test(item.collectionName || '')) continue;
      if (BAD_COLLECTION.test(item.collectionName || '') || BAD_COLLECTION.test(item.artistName)) continue;
      const tm = titleMatches(item.trackName, want.title);
      if (!tm) continue;
      const am = artistMatches(item.artistName, want.artist);
      if (!am) continue;
      const isLive = LIVE_TRACK.test(item.trackName) || LIVE_TRACK.test(item.collectionName || '');
      let score = 10 + tm * 6 + am * 5;
      if (!isLive) score += 3;
      if (ART_ALBUM.test(item.collectionName || '')) score -= 2;
      const y = yearOf(item.releaseDate);
      if (y && want.year) {
        const d = Math.abs(y - want.year);
        if (d === 0) score += 3;
        else if (d <= 2) score += 1;
        else if (d >= 8) score -= 2;
      }
      if (score > bestScore) {
        bestScore = score;
        best = { item, tm, am, isLive, year: y };
      }
    }
    if (bestScore >= 30) break;
  }
  if (!best) return null;

  // Earliest plausible original release among matching, non-live candidates.
  const years = [];
  for (const cand of candidates) {
    if (!cand.previewUrl) continue;
    if (LIVE_TRACK.test(cand.trackName) || LIVE_TRACK.test(cand.collectionName || '')) continue;
    if (BAD_TRACK.test(cand.trackName)) continue;
    if (!titleMatches(cand.trackName, want.title) || !artistMatches(cand.artistName, want.artist)) continue;
    const y = yearOf(cand.releaseDate);
    if (y) years.push(y);
  }
  const minYear = years.length ? Math.min(...years) : null;

  const item = best.item;
  const art = (item.artworkUrl100 || '').replace('100x100bb', '600x600bb');
  return {
    itunesId: item.trackId,
    title: item.trackName,
    artist: item.artistName,
    year: best.year,
    genre: genreFromItunes(item.primaryGenreName),
    itunesGenre: item.primaryGenreName || null,
    art,
    previewUrl: item.previewUrl,
    duration: item.trackTimeMillis ? Math.round(item.trackTimeMillis / 1000) : null,
    album: item.collectionName || null,
    isrc: null,
    score: bestScore,
    minYear,
    liveOnly: best.isLive,
    matchTitle: item.trackName,
    matchArtist: item.artistName,
  };
}

export async function resolveDeezer(want) {
  await deezerLimiter.wait();
  let data;
  try {
    data = await fetchJson(`https://api.deezer.com/2.0/search?q=${encodeURIComponent(`${want.title} ${want.artist}`)}&limit=25`);
  } catch {
    return null;
  }
  let best = null;
  for (const item of data?.data || []) {
    if (!item.preview || !item.title) continue;
    if (BAD_TRACK.test(item.title) || BAD_TRACK.test(item.album?.title || '')) continue;
    if (LIVE_TRACK.test(item.title) || LIVE_TRACK.test(item.album?.title || '')) continue;
    if (!titleMatches(item.title, want.title)) continue;
    if (!artistMatches(item.artist?.name || '', want.artist)) continue;
    const score = 10 + titleMatches(item.title, want.title) * 6 + artistMatches(item.artist?.name || '', want.artist) * 5
      + (typeof item.rank === 'number' && item.rank > 300000 ? 2 : 0);
    if (!best || score > best.score) best = { item, score };
  }
  if (!best) return null;
  const item = best.item;
  return {
    itunesId: null,
    deezerId: item.id,
    title: item.title,
    artist: item.artist?.name || want.artist,
    year: null,
    genre: null,
    art: item.album?.cover_xl || item.album?.cover_big || null,
    previewUrl: item.preview,
    duration: item.duration || null,
    album: item.album?.title || null,
    isrc: item.isrc || null,
    score: best.score,
    minYear: null,
    liveOnly: false,
    popularity: item.rank || null,
    albumId: item.album?.id || null,
  };
}

const albumCache = new Map();
const DEEZER_GENRES = [
  [/german rap|deutschrap/i, 'deutschrap'],
  [/schlager|volksmusik/i, 'schlager'],
  [/german pop|deutschpop/i, 'deutschpop'],
  [/rap|hip hop|hip-hop/i, 'hiphop'],
  [/r&b|soul|blues/i, 'rnb'],
  [/metal/i, 'metal'],
  [/punk/i, 'punk'],
  [/ska/i, 'ska'],
  [/reggae|dancehall/i, 'reggae'],
  [/latin|salsa|reggaeton|bachata/i, 'latin'],
  [/country/i, 'country'],
  [/folk/i, 'folk'],
  [/jazz/i, 'jazz'],
  [/film|games|soundtrack/i, 'film'],
  [/classical|klassik/i, 'klassik'],
  [/funk|disco/i, 'funk'],
  [/electro|dance|house|techno/i, 'electronic'],
  [/alternative|indie/i, 'indie'],
  [/rock/i, 'rock'],
  [/pop/i, 'pop'],
];

export function genreFromDeezer(genres = []) {
  const names = genres.map((g) => (typeof g === 'string' ? g : g?.name)).filter(Boolean);
  for (const name of names) {
    for (const [re, genre] of DEEZER_GENRES) if (re.test(name)) return genre;
  }
  return null;
}

export async function deezerAlbum(albumId) {
  if (!albumId) return null;
  if (albumCache.has(albumId)) return albumCache.get(albumId);
  await deezerLimiter.wait();
  let album = null;
  try {
    album = await fetchJson(`https://api.deezer.com/2.0/album/${albumId}`);
  } catch { album = null; }
  const entry = album && !album.error ? {
    id: album.id,
    title: album.title,
    releaseYear: Number(String(album.release_date || '').slice(0, 4)) || null,
    art: album.cover_xl || album.cover_big || null,
    genres: album.genres?.data || [],
    tracks: album.nb_tracks || null,
  } : null;
  albumCache.set(albumId, entry);
  return entry;
}

/** Deezer lookup including album metadata (genre, cover, release year). */
const ARTIST_ALIASES = [
  [/\bthe (\d) seasons\b/gi, (m, n) => ({ 4: 'four', 5: 'five' }[n] || n) + ' seasons'],
  [/\bthe four seasons\b/gi, 'frankie valli and the four seasons'],
  [/\bfeat\.?\b.*$/gi, ''],
  [/\bfeaturing\b.*$/gi, ''],
  [/\bwith the\b.*$/gi, ''],
  [/\band his orchestra\b/gi, ''],
  [/\band the all stars\b/gi, ''],
];

function looseArtist(value = '') {
  let out = String(value);
  for (const [re, rep] of ARTIST_ALIASES) out = out.replace(re, rep);
  return out.replace(/\s{2,}/g, ' ').trim();
}

function looseTitle(value = '') {
  return String(value)
    .replace(/\s*[-–]\s*(pt\.?\s*\d+|part\s*\d+)\s*$/i, '')
    .replace(/\s*[\(\[](remaster(ed)?|single|album|radio|mono|stereo)[^\)\]]*[\)\]]/gi, '')
    .trim();
}

/**
 * Second-chance Deezer lookup for chart songs whose strict search failed: tries
 * cleaned artist/title variants and accepts a title-only hit when it is popular,
 * which recovers naming variants such as "The 4 Seasons" vs "Frankie Valli".
 */
export async function resolveDeezerLoose(want) {
  const title = looseTitle(want.title);
  const artist = looseArtist(want.artist);
  const queries = [...new Set([
    `${title} ${artist}`,
    `${want.title} ${want.artist}`,
    title,
  ])].filter(Boolean);
  for (const query of queries) {
    await deezerLimiter.wait();
    let data;
    try {
      data = await fetchJson(`https://api.deezer.com/2.0/search?q=${encodeURIComponent(query)}&limit=25`);
    } catch {
      continue;
    }
    let best = null;
    for (const item of data?.data || []) {
      if (!item.preview || !item.title) continue;
      if (BAD_TRACK.test(item.title) || BAD_TRACK.test(item.album?.title || '')) continue;
      if (LIVE_TRACK.test(item.title) || LIVE_TRACK.test(item.album?.title || '')) continue;
      const t = titleMatches(item.title, want.title) || titleMatches(item.title, title);
      if (!t) continue;
      const a = artistMatches(item.artist?.name || '', want.artist) || artistMatches(item.artist?.name || '', artist);
      const rank = Number(item.rank) || 0;
      if (!a && rank < 350000) continue;
      const score = 8 + t * 6 + a * 5 + (rank > 300000 ? 2 : 0) + (rank > 600000 ? 2 : 0);
      if (!best || score > best.score) best = { item, score };
    }
    if (!best) continue;
    const item = best.item;
    return {
      itunesId: null,
      deezerId: item.id,
      title: item.title,
      artist: item.artist?.name || want.artist,
      year: null,
      genre: null,
      art: item.album?.cover_xl || item.album?.cover_big || null,
      previewUrl: item.preview,
      duration: item.duration || null,
      album: item.album?.title || null,
      isrc: item.isrc || null,
      score: best.score,
      minYear: null,
      liveOnly: false,
      popularity: item.rank || null,
      albumId: item.album?.id || null,
      loose: true,
    };
  }
  return null;
}

export async function resolveDeezerFull(want, { knownGenre = null } = {}) {
  const hit = await resolveDeezer(want);
  if (!hit) return null;
  // The album lookup only adds genre/cover detail; skip it when both are known
  // so the bulk import stays at one request per song.
  const album = knownGenre && hit.art ? null : await deezerAlbum(hit.albumId);
  const genre = knownGenre || genreFromDeezer(album?.genres) || hit.genre || null;
  return {
    ...hit,
    album: album?.title || hit.album,
    art: album?.art || hit.art,
    albumYear: album?.releaseYear || null,
    genre,
    deezerGenre: album?.genres?.map((g) => g.name).join(', ') || null,
  };
}

/**
 * Infer the release year for a chart song. `chartYear` is the Billboard debut
 * year; iTunes picks up the original album when it is within a year before the
 * debut, but its dates are unreliable for early rock'n'roll reissues.
 */
export function inferYear(chartYear, minYear) {
  if (!chartYear) return minYear || null;
  if (chartYear < 1965) return chartYear;
  if (minYear && minYear <= chartYear && minYear >= chartYear - 1) return minYear;
  return chartYear;
}

/** Catalog resolution cache used by build-catalog.js (`title|artist` keys). */
export function readResolvedCache() {
  const file = path.join(DATA, '.cache', 'resolved.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

export function writeResolvedCache(cache) {
  const dir = path.join(DATA, '.cache');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'resolved.json');
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache));
  fs.renameSync(tmp, file);
}
