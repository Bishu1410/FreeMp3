#!/usr/bin/env node
/**
 * Parallel YouTube link finder, MP3 converter, and ZIP packager backend.
 * Designed for free Docker hosting (Render, Koyeb, Oracle Cloud) or local tunnel.
 */

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';

import archiver from 'archiver';
import { loadConfig } from 'yt-dlp-bridge/config';
import { checkEnvironment } from 'yt-dlp-bridge/environment';
import { toStructuredError } from 'yt-dlp-bridge/errors';

import {
  buildChildEnv,
  DEFAULT_BITRATE_KBPS,
  DEFAULT_JS_RUNTIME,
  downloadTrackAsMp3,
  MAX_SONGS,
  parsePlainTextSongs,
  resolveVideoTarget,
  runWithConcurrency,
} from '../lib/song_pipeline.mjs';
import { fetchSpotifyTracks } from '../lib/spotify.mjs';

const PORT = Number.parseInt(process.env.PORT ?? '8787', 10);
const WORKSPACE_ROOT = path.resolve(
  process.env.JOBS_DIR ?? path.join(os.tmpdir(), 'song-links-jobs')
);
const DEFAULT_BACKEND_CONCURRENCY = clampInt(
  Number.parseInt(process.env.DEFAULT_CONCURRENCY ?? '2', 10),
  1,
  4,
  2
);
const MAX_CONCURRENCY = clampInt(Number.parseInt(process.env.MAX_CONCURRENCY ?? '4', 10), 1, 6, 4);
const JOB_TTL_MS = Number.parseInt(process.env.JOB_TTL_MS ?? String(30 * 60 * 1000), 10);
const MAX_STORED_JOBS = Number.parseInt(process.env.MAX_STORED_JOBS ?? '10', 10);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '*')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

const jobs = new Map();

function clampInt(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

async function resolveCookiesFile() {
  const b64 = process.env.YTDLP_COOKIES_B64?.trim();
  if (b64) {
    const target = path.join(os.tmpdir(), 'ytdlp-cookies.txt');
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    await writeFile(target, decoded, { encoding: 'utf8', mode: 0o600 });
    return target;
  }
  return process.env.YTDLP_MCP_COOKIES_FILE?.trim() || undefined;
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  let allowOrigin = '*';
  if (!ALLOWED_ORIGINS.includes('*')) {
    allowOrigin = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0] ?? '*';
  }
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Expose-Headers': 'Content-Disposition, Content-Length',
  };
}

function sendJson(req, res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...corsHeaders(req),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 256 * 1024) {
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Request body too large.'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};

  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON request body.'), { statusCode: 400 });
  }
}

function serializeJob(job) {
  const doneCount = job.tracks.filter((t) => t.status === 'done').length;
  const failedCount = job.tracks.filter((t) => t.status === 'failed').length;
  const cancelledCount = job.tracks.filter((t) => t.status === 'cancelled').length;
  const finishedCount = doneCount + failedCount + cancelledCount;
  const trackProgressSum = job.tracks.reduce((sum, track) => {
    if (track.status === 'done' || track.status === 'failed' || track.status === 'cancelled') {
      return sum + 100;
    }
    if (track.status === 'converting') return sum + 95;
    if (track.status === 'downloading') return sum + Math.min(90, Math.max(15, track.progress));
    if (track.status === 'searching') return sum + 8;
    return sum;
  }, 0);

  const overallPercent =
    job.status === 'ready'
      ? 100
      : job.status === 'cancelled'
        ? Math.min(
            99,
            job.tracks.length > 0
              ? Math.round(
                  job.tracks.reduce((sum, t) => {
                    if (t.status === 'done' || t.status === 'failed') return sum + 100;
                    if (t.status === 'cancelled') return sum + t.progress;
                    return sum + t.progress;
                  }, 0) / job.tracks.length
                )
              : 0
          )
        : job.tracks.length > 0
          ? Math.min(99, Math.round(trackProgressSum / job.tracks.length))
          : 0;

  return {
    jobId: job.jobId,
    status: job.status,
    phase: job.phase,
    total: job.tracks.length,
    doneCount,
    failedCount,
    cancelledCount,
    finishedCount,
    overallPercent,
    bitrateKbps: job.bitrateKbps,
    concurrency: job.concurrency,
    zipReady: Boolean(job.zipPath && job.status === 'ready'),
    zipSizeBytes: job.zipSizeBytes,
    zipFileName: job.zipFileName,
    error: job.error,
    createdAt: job.createdAt,
    tracks: job.tracks.map((track) => ({
      index: track.index,
      query: track.query,
      status: track.status,
      progress: track.progress,
      resolvedUrl: track.resolvedUrl,
      title: track.title,
      fileName: track.fileName,
      error: track.error,
    })),
  };
}

function broadcastJob(job) {
  const payload = `data: ${JSON.stringify(serializeJob(job))}\n\n`;
  for (const client of job.sseClients) {
    try {
      client.write(payload);
    } catch {
      job.sseClients.delete(client);
    }
  }
}

async function createZipFromMp3Files(mp3Files, zipPath) {
  await new Promise((resolve, reject) => {
    const output = createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 6 } });

    output.on('close', resolve);
    output.on('error', reject);
    archive.on('error', reject);

    archive.pipe(output);

    const usedNames = new Set();
    for (const filePath of mp3Files) {
      const base = path.basename(filePath);
      let entryName = base;
      let counter = 2;
      while (usedNames.has(entryName.toLowerCase())) {
        const ext = path.extname(base);
        const stem = base.slice(0, base.length - ext.length);
        entryName = `${stem} (${counter})${ext}`;
        counter += 1;
      }
      usedNames.add(entryName.toLowerCase());
      archive.file(filePath, { name: entryName });
    }

    void archive.finalize();
  });

  const info = await stat(zipPath);
  return info.size;
}

async function processJob(job, runtimeConfig) {
  const mp3Dir = path.join(job.dir, 'mp3');
  await mkdir(mp3Dir, { recursive: true });

  job.status = 'processing';
  job.phase = 'Resolving YouTube links & downloading MP3s in parallel';
  broadcastJob(job);

  try {
    await runWithConcurrency(job.tracks, job.concurrency, async (track) => {
      if (job.cancelled) {
        if (track.status === 'queued' || track.status === 'searching') {
          track.status = 'cancelled';
        }
        return;
      }

      track.status = 'searching';
      track.progress = 5;
      broadcastJob(job);

      try {
        const videoTarget = await resolveVideoTarget(track.inputUrl, {
          ytdlpBin: runtimeConfig.config.ytdlpPath,
          env: runtimeConfig.env,
          timeoutMs: runtimeConfig.config.defaultTimeoutMs,
          cookiesFile: runtimeConfig.cookiesFile,
          proxyUrl: runtimeConfig.proxyUrl,
          jsRuntime: runtimeConfig.jsRuntime,
          playerClients: runtimeConfig.playerClients,
        });

        if (job.cancelled) {
          track.status = 'cancelled';
          return;
        }

        track.resolvedUrl = videoTarget.url;
        track.title = videoTarget.title ?? track.query;
        track.status = 'downloading';
        track.progress = 15;
        broadcastJob(job);

        let lastBroadcast = 0;
        const mp3Path = await downloadTrackAsMp3(videoTarget, track.index, {
          outputDir: mp3Dir,
          bitrateKbps: job.bitrateKbps,
          embedThumbnail: job.embedThumbnail,
          ytdlpBin: runtimeConfig.config.ytdlpPath,
          env: runtimeConfig.env,
          timeoutMs: runtimeConfig.config.defaultTimeoutMs,
          cookiesFile: runtimeConfig.cookiesFile,
          proxyUrl: runtimeConfig.proxyUrl,
          jsRuntime: runtimeConfig.jsRuntime,
          playerClients: runtimeConfig.playerClients,
          onProgress: (percent) => {
            if (job.cancelled) return;
            track.progress = Math.max(track.progress, Math.min(92, percent));
            const now = Date.now();
            if (now - lastBroadcast >= 500) {
              lastBroadcast = now;
              broadcastJob(job);
            }
          },
          onPhase: (phase) => {
            if (job.cancelled) return;
            if (phase === 'converting') {
              track.status = 'converting';
              track.progress = 95;
              broadcastJob(job);
            }
          },
        });

        if (job.cancelled) {
          track.status = 'cancelled';
          return;
        }

        if (!mp3Path) {
          throw new Error('MP3 output file path was not reported by yt-dlp.');
        }

        track.filePath = mp3Path;
        track.fileName = path.basename(mp3Path);
        track.status = 'done';
        track.progress = 100;
        broadcastJob(job);
      } catch (error) {
        if (job.cancelled) {
          track.status = 'cancelled';
          return;
        }
        const structured = toStructuredError(error);
        track.status = 'failed';
        track.error = structured.message;
        broadcastJob(job);
      }
    });

    if (job.cancelled) {
      await rm(job.dir, { recursive: true, force: true }).catch(() => {});
      job.status = 'cancelled';
      job.phase = 'Batch cancelled';
      broadcastJob(job);
      return;
    }

    const successfulFiles = job.tracks
      .filter((track) => track.status === 'done' && track.filePath)
      .map((track) => track.filePath);

    if (successfulFiles.length === 0) {
      job.status = 'failed';
      job.phase = 'No audio tracks could be downloaded';
      job.error = 'All requested songs failed to download.';
      broadcastJob(job);
      return;
    }

    job.status = 'zipping';
    job.phase = `Packaging ${successfulFiles.length} MP3 file(s) into ZIP`;
    broadcastJob(job);

    const timestamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const zipFileName = `songs-mp3-${timestamp}.zip`;
    const zipPath = path.join(job.dir, zipFileName);
    const zipSizeBytes = await createZipFromMp3Files(successfulFiles, zipPath);

    // Delete individual MP3s after zipping to minimize ephemeral disk usage.
    await rm(mp3Dir, { recursive: true, force: true }).catch(() => {});

    job.zipPath = zipPath;
    job.zipFileName = zipFileName;
    job.zipSizeBytes = zipSizeBytes;
    job.status = 'ready';
    job.phase = 'ZIP archive ready to download';
    broadcastJob(job);
  } catch (error) {
    job.status = 'failed';
    job.phase = 'Job failed unexpectedly';
    job.error = error instanceof Error ? error.message : String(error);
    broadcastJob(job);
  } finally {
    for (const client of job.sseClients) {
      try {
        client.end();
      } catch {
        // Ignore already-closed stream.
      }
    }
    job.sseClients.clear();
  }
}

async function cleanupExpiredJobs() {
  const now = Date.now();
  const entries = [...jobs.values()].sort((a, b) => a.createdAt - b.createdAt);

  for (const job of entries) {
    const isTerminal =
      job.status === 'ready' || job.status === 'failed' || job.status === 'cancelled';
    const expired = isTerminal && now - job.createdAt > JOB_TTL_MS;
    const overLimit = isTerminal && jobs.size > MAX_STORED_JOBS;
    if (!expired && !overLimit) continue;

    jobs.delete(job.jobId);
    await rm(job.dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  await mkdir(WORKSPACE_ROOT, { recursive: true });
  const baseConfig = loadConfig();
  const cookiesFile = await resolveCookiesFile();
  const proxyUrl = process.env.YTDLP_PROXY?.trim() || undefined;
  const jsRuntime = process.env.YTDLP_JS_RUNTIME?.trim() || DEFAULT_JS_RUNTIME;
  const playerClients = process.env.YTDLP_PLAYER_CLIENTS?.trim() || undefined;
  const env = buildChildEnv(baseConfig.ffmpegPath);
  const envReport = await checkEnvironment(baseConfig);
  const runtimeConfig = {
    config: baseConfig,
    env,
    cookiesFile,
    proxyUrl,
    jsRuntime,
    playerClients,
  };

  setInterval(() => {
    void cleanupExpiredJobs();
  }, 60_000).unref();

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders(req));
        res.end();
        return;
      }

      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        const deps = Object.fromEntries(
          envReport.dependencies
            .filter((dep) => ['yt-dlp', 'ffmpeg', 'ffprobe'].includes(dep.name))
            .map((dep) => [dep.name, dep.status])
        );
        sendJson(req, res, 200, {
          ok: deps['yt-dlp'] === 'available' && deps.ffmpeg === 'available',
          dependencies: deps,
          maxSongs: MAX_SONGS,
          defaultConcurrency: DEFAULT_BACKEND_CONCURRENCY,
          maxConcurrency: MAX_CONCURRENCY,
          spotifySupport: true,
          cookiesConfigured: Boolean(cookiesFile),
          proxyConfigured: Boolean(proxyUrl),
          jsRuntime,
          playerClients: playerClients ?? 'default+fallback(android,tv_embedded)',
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/spotify/extract') {
        const body = await readJsonBody(req);
        const spotifyUrl = typeof body.url === 'string' ? body.url.trim() : '';
        const requestedMax = clampInt(Number(body.maxTracks), 1, MAX_SONGS, MAX_SONGS);
        try {
          const result = await fetchSpotifyTracks(spotifyUrl, { maxTracks: requestedMax });
          sendJson(req, res, 200, result);
        } catch (error) {
          sendJson(req, res, 400, {
            error:
              error instanceof Error ? error.message : 'Could not extract songs from Spotify link.',
          });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/jobs') {
        const body = await readJsonBody(req);
        const songsText = typeof body.songsText === 'string' ? body.songsText : '';
        let parsedSongs;
        try {
          parsedSongs = parsePlainTextSongs(songsText, {
            deduplicate: body.deduplicate !== false,
            minSongs: 1,
            maxSongs: MAX_SONGS,
          });
        } catch (error) {
          sendJson(req, res, 400, {
            error: error instanceof Error ? error.message : 'Invalid songs input.',
          });
          return;
        }

        const requestedBitrate = Number(body.bitrateKbps);
        const bitrateKbps = [128, 192, 256, 320].includes(requestedBitrate)
          ? requestedBitrate
          : DEFAULT_BITRATE_KBPS;

        const concurrency = clampInt(
          Number(body.concurrency),
          1,
          MAX_CONCURRENCY,
          DEFAULT_BACKEND_CONCURRENCY
        );
        const embedThumbnail = body.embedThumbnail !== false;

        const jobId = crypto.randomUUID();
        const jobDir = path.join(WORKSPACE_ROOT, jobId);
        await mkdir(jobDir, { recursive: true });

        const job = {
          jobId,
          dir: jobDir,
          status: 'queued',
          phase: 'Queued',
          cancelled: false,
          bitrateKbps,
          concurrency,
          embedThumbnail,
          zipPath: null,
          zipFileName: null,
          zipSizeBytes: 0,
          error: null,
          createdAt: Date.now(),
          sseClients: new Set(),
          tracks: parsedSongs.map((item, idx) => ({
            index: idx + 1,
            query: item.label,
            inputUrl: item.inputUrl,
            status: 'queued',
            progress: 0,
            resolvedUrl: null,
            title: null,
            filePath: null,
            fileName: null,
            error: null,
          })),
        };

        jobs.set(jobId, job);
        void cleanupExpiredJobs();
        void processJob(job, runtimeConfig);

        sendJson(req, res, 202, serializeJob(job));
        return;
      }

      const jobMatch = /^\/api\/jobs\/([0-9a-f-]{36})$/i.exec(url.pathname);
      if (req.method === 'GET' && jobMatch) {
        const job = jobs.get(jobMatch[1]);
        if (!job) {
          sendJson(req, res, 404, { error: 'Job not found or expired.' });
          return;
        }
        sendJson(req, res, 200, serializeJob(job));
        return;
      }

      const cancelMatch = /^\/api\/jobs\/([0-9a-f-]{36})\/cancel$/i.exec(url.pathname);
      if (req.method === 'POST' && cancelMatch) {
        const job = jobs.get(cancelMatch[1]);
        if (!job) {
          sendJson(req, res, 404, { error: 'Job not found or expired.' });
          return;
        }
        const isTerminal =
          job.status === 'ready' || job.status === 'failed' || job.status === 'cancelled';
        if (!isTerminal) {
          job.cancelled = true;
          job.status = 'cancelled';
          job.phase = 'Batch cancelled';
          for (const track of job.tracks) {
            if (track.status === 'queued' || track.status === 'searching') {
              track.status = 'cancelled';
            }
          }
          broadcastJob(job);
          for (const client of job.sseClients) {
            try {
              client.end();
            } catch {
              // Ignore already-closed stream.
            }
          }
          job.sseClients.clear();
          await rm(job.dir, { recursive: true, force: true }).catch(() => {});
        }
        sendJson(req, res, 200, serializeJob(job));
        return;
      }

      const eventsMatch = /^\/api\/jobs\/([0-9a-f-]{36})\/events$/i.exec(url.pathname);
      if (req.method === 'GET' && eventsMatch) {
        const job = jobs.get(eventsMatch[1]);
        if (!job) {
          sendJson(req, res, 404, { error: 'Job not found or expired.' });
          return;
        }

        res.writeHead(200, {
          ...corsHeaders(req),
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        res.write(`data: ${JSON.stringify(serializeJob(job))}\n\n`);

        if (job.status === 'ready' || job.status === 'failed' || job.status === 'cancelled') {
          res.end();
          return;
        }

        job.sseClients.add(res);
        const keepAlive = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(keepAlive);
          }
        }, 15_000);

        req.on('close', () => {
          clearInterval(keepAlive);
          job.sseClients.delete(res);
        });
        return;
      }

      const zipMatch = /^\/api\/jobs\/([0-9a-f-]{36})\/zip$/i.exec(url.pathname);
      if (req.method === 'GET' && zipMatch) {
        const job = jobs.get(zipMatch[1]);
        if (!job) {
          sendJson(req, res, 404, { error: 'Job not found or expired.' });
          return;
        }
        if (job.status !== 'ready' || !job.zipPath) {
          sendJson(req, res, 409, { error: 'ZIP archive is not ready yet.' });
          return;
        }

        res.writeHead(200, {
          ...corsHeaders(req),
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${job.zipFileName}"`,
          'Content-Length': String(job.zipSizeBytes),
          'Cache-Control': 'no-store',
        });

        createReadStream(job.zipPath).pipe(res);
        return;
      }

      sendJson(req, res, 404, { error: 'Not found.' });
    } catch (error) {
      const statusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error
          ? error.statusCode
          : 500;
      sendJson(req, res, statusCode, {
        error: error instanceof Error ? error.message : 'Internal server error.',
      });
    }
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`MP3 ZIP backend listening on http://0.0.0.0:${PORT}`);
    console.log(
      `Dependencies: ${envReport.dependencies
        .filter((d) => ['yt-dlp', 'ffmpeg', 'ffprobe'].includes(d.name))
        .map((d) => `${d.name}=${d.status}`)
        .join(', ')}`
    );
  });
}

void main();
