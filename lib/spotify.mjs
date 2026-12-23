/**
 * Zero-dependency Spotify URL parser and public embed scraper.
 * Extracts track titles and artists from playlist, album, or track links
 * via Spotify's public embed page (`__NEXT_DATA__`), without API keys.
 */

export const DEFAULT_MAX_SPOTIFY_TRACKS = 50;

const SPOTIFY_HOSTS = new Set(['open.spotify.com', 'play.spotify.com']);
const SPOTIFY_SHORT_HOSTS = new Set(['spotify.link', 'spotify.app.link', 'spoti.fi']);
const SPOTIFY_URI_RE = /spotify:(playlist|album|track):([A-Za-z0-9]+)/i;
const SPOTIFY_PATH_RE = /^(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(playlist|album|track)\/([A-Za-z0-9]+)(?:\/|$)/i;
const HTTP_URL_IN_TEXT_RE = /https?:\/\/\S+/i;

function extractCandidateUrl(rawInput) {
  const input = String(rawInput ?? '').trim();
  if (!input) return '';

  const uriMatch = SPOTIFY_URI_RE.exec(input);
  if (uriMatch) return uriMatch[0];

  const urlMatch = HTTP_URL_IN_TEXT_RE.exec(input);
  if (urlMatch) {
    // Trim common trailing punctuation from mobile share text
    return urlMatch[0].replace(/[),.;!?]+$/, '');
  }

  return input;
}

export function isSpotifyShortUrl(rawInput) {
  const candidate = extractCandidateUrl(rawInput);
  if (!candidate) return false;
  try {
    const parsed = new URL(candidate);
    return SPOTIFY_SHORT_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function normalizeWhitespace(value) {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse a Spotify URL or URI into `{ type, id, embedUrl, canonicalUrl }`, or return `null`.
 */
export function parseSpotifyUrl(rawInput) {
  const input = extractCandidateUrl(rawInput);
  if (!input) return null;

  const uriMatch = SPOTIFY_URI_RE.exec(input);
  if (uriMatch) {
    const type = uriMatch[1].toLowerCase();
    const id = uriMatch[2];
    return {
      type,
      id,
      embedUrl: `https://open.spotify.com/embed/${type}/${id}`,
      canonicalUrl: `https://open.spotify.com/${type}/${id}`,
    };
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }

  if (!SPOTIFY_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }

  const trimmedPath = parsed.pathname.replace(/^\/+/, '');
  const pathMatch = SPOTIFY_PATH_RE.exec(trimmedPath);
  if (!pathMatch) return null;

  const type = pathMatch[1].toLowerCase();
  const id = pathMatch[2];
  return {
    type,
    id,
    embedUrl: `https://open.spotify.com/embed/${type}/${id}`,
    canonicalUrl: `https://open.spotify.com/${type}/${id}`,
  };
}

export function isSpotifyUrl(rawInput) {
  return parseSpotifyUrl(rawInput) !== null;
}

function formatTrackQuery(title, artistSubtitle) {
  const cleanTitle = normalizeWhitespace(title);
  const cleanArtists = normalizeWhitespace(artistSubtitle);
  if (!cleanTitle) return '';
  if (!cleanArtists) return cleanTitle;
  return `${cleanTitle} - ${cleanArtists}`;
}

/**
 * Parse tracks out of the HTML of a Spotify `/embed/{type}/{id}` page.
 */
export function parseSpotifyEmbedHtml(html, { maxTracks = DEFAULT_MAX_SPOTIFY_TRACKS } = {}) {
  const match = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/i.exec(
    String(html ?? '')
  );
  if (!match) {
    throw new Error(
      'Could not read Spotify playlist data. Make sure the link is public and valid.'
    );
  }

  let nextData;
  try {
    nextData = JSON.parse(match[1]);
  } catch {
    throw new Error('Spotify returned malformed page data.');
  }

  const entity = nextData?.props?.pageProps?.state?.data?.entity;
  if (!entity || typeof entity !== 'object') {
    throw new Error(
      'Spotify playlist or track data was not found. It may be private, deleted, or region-locked.'
    );
  }

  const entityType = normalizeWhitespace(entity.type || 'playlist').toLowerCase();
  const name = normalizeWhitespace(entity.name || entity.title || 'Spotify');
  const subtitle = normalizeWhitespace(entity.subtitle || '');

  let rawTracks = [];
  if (Array.isArray(entity.trackList) && entity.trackList.length > 0) {
    rawTracks = entity.trackList.map((item) => ({
      title: normalizeWhitespace(item?.title),
      artists: normalizeWhitespace(item?.subtitle),
      durationMs: typeof item?.duration === 'number' ? item.duration : null,
      uri: typeof item?.uri === 'string' ? item.uri : null,
    }));
  } else if (entityType === 'track' && (entity.name || entity.title)) {
    const artistNames = Array.isArray(entity.artists)
      ? entity.artists.map((a) => normalizeWhitespace(a?.name)).filter(Boolean).join(', ')
      : subtitle;
    rawTracks = [
      {
        title: normalizeWhitespace(entity.name || entity.title),
        artists: artistNames,
        durationMs: typeof entity.duration === 'number' ? entity.duration : null,
        uri: typeof entity.uri === 'string' ? entity.uri : null,
      },
    ];
  }

  const normalizedTracks = rawTracks
    .map((track) => ({
      ...track,
      query: formatTrackQuery(track.title, track.artists),
    }))
    .filter((track) => track.query.length > 0);

  if (normalizedTracks.length === 0) {
    throw new Error('No playable tracks were found in that Spotify link.');
  }

  const limit = Math.max(1, Number.isFinite(maxTracks) ? Math.trunc(maxTracks) : DEFAULT_MAX_SPOTIFY_TRACKS);
  const totalTracks = normalizedTracks.length;
  const tracks = normalizedTracks.slice(0, limit);
  const truncated = totalTracks > tracks.length;

  return {
    type: entityType,
    name,
    subtitle,
    totalTracks,
    truncated,
    maxTracks: limit,
    tracks,
    songsText: tracks.map((track) => track.query).join('\n'),
  };
}

async function resolveSpotifyShortUrl(shortUrl, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(shortUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      },
      signal: controller.signal,
    });
    if (res.url && parseSpotifyUrl(res.url)) {
      return res.url;
    }
    const body = await res.text().catch(() => '');
    const openMatch = /https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:playlist|album|track)\/[A-Za-z0-9]+/i.exec(
      body
    );
    if (openMatch) return openMatch[0];
    return null;
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new Error('Timed out while resolving the shortened Spotify link.');
    }
    throw new Error(
      `Could not resolve Spotify short link: ${error instanceof Error ? error.message : String(error)}`
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch and parse tracks from a public Spotify playlist, album, or track URL.
 * Also supports mobile share short links (spotify.link / spotify.app.link / spoti.fi)
 * and URLs pasted with surrounding share-sheet text.
 */
export async function fetchSpotifyTracks(
  rawUrl,
  { maxTracks = DEFAULT_MAX_SPOTIFY_TRACKS, fetchImpl = fetch, timeoutMs = 15_000 } = {}
) {
  const candidate = extractCandidateUrl(rawUrl);
  let parsed = parseSpotifyUrl(candidate);

  if (!parsed && isSpotifyShortUrl(candidate)) {
    const resolvedUrl = await resolveSpotifyShortUrl(candidate, { fetchImpl, timeoutMs });
    parsed = resolvedUrl ? parseSpotifyUrl(resolvedUrl) : null;
  }

  if (!parsed) {
    throw new Error(
      'Invalid Spotify link. Paste a public open.spotify.com or spotify.link playlist, album, or track URL.'
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetchImpl(parsed.embedUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: controller.signal,
    });
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new Error('Timed out while fetching Spotify playlist data.');
    }
    throw new Error(`Failed to reach Spotify: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`Spotify returned HTTP ${response.status}. Make sure the link is public.`);
  }

  const html = await response.text();
  const result = parseSpotifyEmbedHtml(html, { maxTracks });

  return {
    ...result,
    sourceUrl: parsed.canonicalUrl,
    spotifyId: parsed.id,
  };
}
