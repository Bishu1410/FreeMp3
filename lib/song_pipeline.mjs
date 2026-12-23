/**
 * Shared parallel YouTube search resolution and MP3 download pipeline
 * powered by Arroxy's `yt-dlp-bridge` SDK.
 */

import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { planWorkflow } from 'yt-dlp-bridge';
import { infoDictSchema, isPlaylistLike } from 'yt-dlp-bridge/info';
import { parseYtDlpOutputLine, YtDlpDownloadProgressTracker } from 'yt-dlp-bridge/parsers';
import { runCommand } from 'yt-dlp-bridge/runner';

export const DEFAULT_BITRATE_KBPS = 192;
export const DEFAULT_CONCURRENCY = 3;
export const DEFAULT_SEARCH_CANDIDATES = 5;
export const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
export const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
export const MAX_SONGS = 50;

const YOUTUBE_SEARCH_BASE = 'https://www.youtube.com/results';
const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

export function isHttpUrl(value) {
  return /^https?:\/\/\S+$/i.test(value);
}

/**
 * Parse plain-text song names or raw YouTube URLs (1 to `maxSongs`).
 * Blank lines and lines starting with `#` are ignored.
 */
export function parsePlainTextSongs(
  text,
  { deduplicate = true, minSongs = 1, maxSongs = MAX_SONGS } = {}
) {
  const lines = text.split(/\r?\n/);
  const items = [];
  const seen = new Set();

  for (const rawLine of lines) {
    const cleaned = rawLine.trim();
    if (!cleaned || cleaned.startsWith('#')) continue;

    const key = cleaned.toLowerCase();
    if (deduplicate && seen.has(key)) continue;
    seen.add(key);

    if (isHttpUrl(cleaned)) {
      items.push({ label: cleaned, inputUrl: cleaned });
    } else {
      const params = new URLSearchParams({ search_query: cleaned });
      items.push({
        label: cleaned,
        inputUrl: `${YOUTUBE_SEARCH_BASE}?${params.toString()}`,
      });
    }
  }

  if (items.length < minSongs) {
    throw new Error(`Please provide at least ${minSongs} song(s).`);
  }
  if (items.length > maxSongs) {
    throw new Error(`Please provide at most ${maxSongs} songs per batch (got ${items.length}).`);
  }

  return items;
}

/**
 * Determine whether a URL is a YouTube search URL (`/results?search_query=...` or `/search?q=...`),
 * matching Arroxy's `src/shared/urlIntent.ts` classification.
 */
export function isYouTubeSearchUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return false;

  const segments = parsed.pathname.split('/').filter(Boolean);
  return (
    (segments[0] === 'results' || segments[0] === 'search') &&
    (parsed.searchParams.has('search_query') || parsed.searchParams.has('q'))
  );
}

function isConcreteYouTubeVideoUrl(candidate) {
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (host === 'youtu.be' && segments.length === 1 && Boolean(segments[0])) {
    return true;
  }
  if (!YOUTUBE_HOSTS.has(host)) return false;
  if (segments[0] === 'watch' && Boolean(parsed.searchParams.get('v'))) return true;
  return segments.length === 2 && (segments[0] === 'shorts' || segments[0] === 'live');
}

function toWatchUrlFromEntry(entry) {
  for (const candidate of [entry.webpage_url, entry.url]) {
    if (typeof candidate === 'string' && isConcreteYouTubeVideoUrl(candidate)) {
      return candidate;
    }
  }

  if (
    typeof entry.id === 'string' &&
    YOUTUBE_VIDEO_ID_RE.test(entry.id) &&
    (entry.ie_key === undefined || entry.ie_key === 'Youtube')
  ) {
    return `https://www.youtube.com/watch?v=${entry.id}`;
  }

  return null;
}

/**
 * Walk a parsed `infoDictSchema` object and return the first concrete YouTube video entry.
 */
export function pickFirstVideoFromInfoDict(info) {
  if (!isPlaylistLike(info)) {
    const url = toWatchUrlFromEntry(info);
    return url ? { url, title: info.title ?? undefined, id: info.id ?? undefined } : null;
  }

  for (const entry of info.entries) {
    if (isPlaylistLike(entry)) {
      const nested = pickFirstVideoFromInfoDict(entry);
      if (nested) return nested;
      continue;
    }

    const url = toWatchUrlFromEntry(entry);
    if (url) {
      return { url, title: entry.title ?? undefined, id: entry.id ?? undefined };
    }
  }

  return null;
}

export function extractVideoId(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase() === 'youtu.be') {
      return parsed.pathname.split('/').filter(Boolean)[0];
    }
    const v = parsed.searchParams.get('v');
    if (v) return v;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 2 && (segments[0] === 'shorts' || segments[0] === 'live')) {
      return segments[1];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function parseProbeJsonOutput(stdout) {
  let lastJsonError = null;
  const lines = stdout.split(/\r?\n/).flatMap((line) => {
    const trimmed = line.trim();
    return trimmed ? [trimmed] : [];
  });
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.startsWith('{')) continue;
    try {
      return JSON.parse(line);
    } catch (error) {
      lastJsonError = error;
    }
  }
  if (lastJsonError) throw lastJsonError;
  return JSON.parse(stdout);
}

export function buildProbePlan(searchUrl, { sleepRequests = 0 } = {}) {
  return planWorkflow(
    {
      kind: 'probe',
      url: searchUrl,
      selection: {
        playlistMode: 'playlist',
        playlistScope: {
          items: { kind: 'first', count: DEFAULT_SEARCH_CANDIDATES },
        },
      },
    },
    {
      configFiles: { mode: 'disabled' },
      plugins: { mode: 'native' },
      pacing: sleepRequests > 0 ? { sleepRequests } : undefined,
    }
  );
}

export function buildMediaPlan({
  videoUrl,
  outputDir,
  tempDir,
  reportFile,
  bitrateKbps = DEFAULT_BITRATE_KBPS,
  embedThumbnail = true,
  sleepRequests = 0,
}) {
  return planWorkflow(
    {
      kind: 'media',
      url: videoUrl,
      output: {
        directory: outputDir,
        tempDirectory: tempDir,
        template: '%(title).180B [%(id)s].%(ext)s',
        report: {
          finalPath: reportFile,
        },
      },
      audio: {
        convert: {
          target: 'mp3',
          lossy: true,
          bitrateKbps,
        },
      },
      embed: {
        metadata: true,
        thumbnail: embedThumbnail,
        chapters: false,
      },
      resume: {
        writeInfoJson: false,
      },
    },
    {
      configFiles: { mode: 'disabled' },
      plugins: { mode: 'native' },
      pacing: sleepRequests > 0 ? { sleepRequests } : undefined,
    }
  );
}

export const DEFAULT_JS_RUNTIME = 'node';
export const FALLBACK_PLAYER_CLIENTS = 'android,tv_embedded';

const YOUTUBE_BOT_OR_CLIENT_ERROR_RE =
  /sign in to confirm|not a bot|http error 403|forbidden|requested format is not available|signature extraction|n challenge|sabr|player response|unable to extract/i;

export function isYouTubeBotOrClientError(errorOrMessage) {
  const text =
    errorOrMessage instanceof Error
      ? `${errorOrMessage.message}\n${errorOrMessage.stderr ?? ''}`
      : String(errorOrMessage ?? '');
  return YOUTUBE_BOT_OR_CLIENT_ERROR_RE.test(text);
}

export function buildExtraYtDlpArgs({
  cookiesFile,
  proxyUrl,
  jsRuntime = DEFAULT_JS_RUNTIME,
  playerClients,
} = {}) {
  const extra = [];
  if (jsRuntime && jsRuntime.toLowerCase() !== 'none') {
    extra.push('--js-runtimes', jsRuntime);
  }
  if (cookiesFile) {
    extra.push('--cookies', cookiesFile);
  }
  if (proxyUrl) {
    extra.push('--proxy', proxyUrl);
  }
  if (playerClients) {
    extra.push('--extractor-args', `youtube:player_client=${playerClients}`);
  }
  return extra;
}

function enrichYouTubeError(error, { cookiesFile, proxyUrl } = {}) {
  if (!isYouTubeBotOrClientError(error)) return error;
  if (error instanceof Error && /YTDLP_COOKIES_B64|YTDLP_PROXY/.test(error.message)) {
    return error;
  }
  const hints = [];
  if (!cookiesFile) hints.push('YTDLP_COOKIES_B64');
  if (!proxyUrl) hints.push('YTDLP_PROXY');
  if (hints.length === 0) return error;

  const baseMessage = error instanceof Error ? error.message : String(error);
  const enriched = new Error(
    `${baseMessage} (Cloud datacenter IP was blocked/restricted by YouTube. Configure ${hints.join(
      ' or '
    )} on Render, or run the backend locally with a Cloudflare tunnel.)`
  );
  if (error instanceof Error && error.stderr) enriched.stderr = error.stderr;
  return enriched;
}

export function buildChildEnv(ffmpegBin) {
  if (!ffmpegBin) return process.env;
  const parsedDir = path.dirname(ffmpegBin);
  if (!parsedDir || parsedDir === '.') return process.env;
  const delimiter = process.platform === 'win32' ? ';' : ':';
  return {
    ...process.env,
    PATH: `${parsedDir}${delimiter}${process.env.PATH ?? ''}`,
  };
}

export async function resolveVideoTarget(
  rawUrl,
  {
    ytdlpBin = 'yt-dlp',
    env = process.env,
    sleepRequests = 0,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    cookiesFile,
    proxyUrl,
    jsRuntime = DEFAULT_JS_RUNTIME,
    playerClients,
  } = {}
) {
  if (!isYouTubeSearchUrl(rawUrl)) {
    return {
      url: rawUrl,
      title: undefined,
      id: extractVideoId(rawUrl),
      probedFromSearch: false,
    };
  }

  const probePlan = buildProbePlan(rawUrl, { sleepRequests });
  const runProbe = async (clients) => {
    const extraArgs = buildExtraYtDlpArgs({
      cookiesFile,
      proxyUrl,
      jsRuntime,
      playerClients: clients,
    });
    return runCommand(ytdlpBin, [...extraArgs, ...probePlan.args], {
      cwd: probePlan.cwd,
      env,
      timeoutMs,
      maxOutputBytes: MAX_OUTPUT_BYTES,
    });
  };

  let result;
  try {
    result = await runProbe(playerClients);
  } catch (error) {
    if (!playerClients && isYouTubeBotOrClientError(error)) {
      try {
        result = await runProbe(FALLBACK_PLAYER_CLIENTS);
      } catch (retryError) {
        throw enrichYouTubeError(retryError, { cookiesFile, proxyUrl });
      }
    } else {
      throw enrichYouTubeError(error, { cookiesFile, proxyUrl });
    }
  }

  const parsedJson = parseProbeJsonOutput(result.stdout);
  const validated = infoDictSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new Error(`Unexpected yt-dlp probe JSON for ${rawUrl}: ${validated.error.message}`);
  }

  const firstVideo = pickFirstVideoFromInfoDict(validated.data);
  if (!firstVideo) {
    throw new Error(`No YouTube video results found for search URL: ${rawUrl}`);
  }

  return {
    ...firstVideo,
    probedFromSearch: true,
  };
}

export async function downloadTrackAsMp3(
  videoTarget,
  jobIndex,
  {
    outputDir,
    bitrateKbps = DEFAULT_BITRATE_KBPS,
    embedThumbnail = true,
    sleepRequests = 0,
    ytdlpBin = 'yt-dlp',
    env = process.env,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    cookiesFile,
    proxyUrl,
    jsRuntime = DEFAULT_JS_RUNTIME,
    playerClients,
    onProgress,
    onPhase,
  }
) {
  const runTempDir = path.join(outputDir, '.tmp', `job-${jobIndex}`);
  const reportFile = path.join(runTempDir, 'final_path.txt');
  await mkdir(runTempDir, { recursive: true });

  const mediaPlan = buildMediaPlan({
    videoUrl: videoTarget.url,
    outputDir,
    tempDir: runTempDir,
    reportFile,
    bitrateKbps,
    embedThumbnail,
    sleepRequests,
  });

  const runDownload = async (clients) => {
    const tracker = new YtDlpDownloadProgressTracker();
    const extraArgs = buildExtraYtDlpArgs({
      cookiesFile,
      proxyUrl,
      jsRuntime,
      playerClients: clients,
    });
    await runCommand(ytdlpBin, [...extraArgs, ...mediaPlan.args], {
      cwd: mediaPlan.cwd,
      env,
      timeoutMs,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      onStderrLine: (line) => {
        const event = parseYtDlpOutputLine(line);
        if (!event) return;
        if (event.kind === 'requested-formats') {
          tracker.setRequestedFormats(event.formats);
        } else if (event.kind === 'download-progress') {
          const combined = tracker.update(event.progress);
          if (combined.percent !== null && onProgress) {
            onProgress(Math.round(combined.percent));
          }
        } else if (event.kind === 'postprocess' && event.phase === 'extractingAudio' && onPhase) {
          onPhase('converting');
        }
      },
    });
  };

  try {
    try {
      await runDownload(playerClients);
    } catch (error) {
      if (!playerClients && isYouTubeBotOrClientError(error)) {
        try {
          await runDownload(FALLBACK_PLAYER_CLIENTS);
        } catch (retryError) {
          throw enrichYouTubeError(retryError, { cookiesFile, proxyUrl });
        }
      } else {
        throw enrichYouTubeError(error, { cookiesFile, proxyUrl });
      }
    }

    const reported = await readFile(reportFile, 'utf8').catch(() => '');
    const mp3Path = reported
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);

    return mp3Path ?? null;
  } finally {
    await rm(runTempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Bounded-concurrency worker pool preserving output order matching `items`.
 */
export async function runWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, Math.min(Math.trunc(concurrency) || 1, items.length || 1));
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;
      results[current] = await worker(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}
