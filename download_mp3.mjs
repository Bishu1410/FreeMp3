#!/usr/bin/env node
/**
 * Resolve YouTube search/video links from CSV or TXT and download each track
 * in parallel as an MP3 into an output folder using Arroxy's `yt-dlp-bridge` SDK.
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { loadConfig } from 'yt-dlp-bridge/config';
import { checkEnvironment } from 'yt-dlp-bridge/environment';
import { toStructuredError } from 'yt-dlp-bridge/errors';

import {
  buildChildEnv,
  buildMediaPlan,
  buildProbePlan,
  DEFAULT_BITRATE_KBPS,
  DEFAULT_CONCURRENCY,
  downloadTrackAsMp3,
  isHttpUrl,
  isYouTubeSearchUrl,
  parseProbeJsonOutput,
  pickFirstVideoFromInfoDict,
  resolveVideoTarget,
  runWithConcurrency,
} from './lib/song_pipeline.mjs';

const DEFAULT_INPUT = 'output/youtube_links.csv';
const DEFAULT_OUTPUT_DIR = 'output/mp3';

export {
  buildMediaPlan,
  buildProbePlan,
  isYouTubeSearchUrl,
  parseProbeJsonOutput,
  pickFirstVideoFromInfoDict,
  runWithConcurrency,
};

/**
 * Parse a single CSV line respecting RFC 4180 quoted fields.
 */
export function parseCsvRow(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }

  fields.push(current.trim());
  return fields;
}

/**
 * Extract YouTube URLs from a `.csv` or `.txt` file.
 */
export function parseLinksContent(content, filePath, { deduplicate = false } = {}) {
  const rawLines = content.split(/\r?\n/);
  const ext = path.extname(filePath).toLowerCase();
  const urls = [];
  const seen = new Set();

  const pushUrl = (candidate) => {
    const cleaned = candidate.trim();
    if (!cleaned || !isHttpUrl(cleaned)) return;
    if (deduplicate && seen.has(cleaned)) return;
    seen.add(cleaned);
    urls.push(cleaned);
  };

  if (ext === '.csv') {
    let urlColIndex = -1;
    let headerChecked = false;

    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const cells = parseCsvRow(trimmed);
      if (!headerChecked) {
        headerChecked = true;
        const lower = cells.map((cell) => cell.toLowerCase());
        const headerIdx = lower.findIndex((h) => h === 'youtube_url' || h === 'url');
        if (headerIdx >= 0) {
          urlColIndex = headerIdx;
          continue;
        }
      }

      if (urlColIndex >= 0) {
        pushUrl(cells[urlColIndex] ?? '');
      } else {
        const match = cells.find((cell) => isHttpUrl(cell));
        if (match) pushUrl(match);
      }
    }
    return urls;
  }

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (trimmed.includes('|')) {
      const parts = trimmed.split('|').map((part) => part.trim());
      const match = [...parts].reverse().find((part) => isHttpUrl(part));
      if (match) pushUrl(match);
      continue;
    }

    pushUrl(trimmed);
  }

  return urls;
}

export function parseCliArgs(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      input: { type: 'string', short: 'i', default: DEFAULT_INPUT },
      'output-dir': { type: 'string', short: 'o', default: DEFAULT_OUTPUT_DIR },
      bitrate: { type: 'string', short: 'b', default: String(DEFAULT_BITRATE_KBPS) },
      concurrency: { type: 'string', short: 'c', default: String(DEFAULT_CONCURRENCY) },
      limit: { type: 'string', short: 'l' },
      delay: { type: 'string', default: '0' },
      deduplicate: { type: 'boolean', default: false },
      'no-thumbnail': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'yt-dlp': { type: 'string' },
      ffmpeg: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });

  const bitrateKbps = Number.parseInt(values.bitrate, 10);
  if (!Number.isFinite(bitrateKbps) || bitrateKbps <= 0) {
    throw new Error(`Invalid --bitrate value: ${values.bitrate}`);
  }

  const concurrency = Number.parseInt(values.concurrency, 10);
  if (!Number.isFinite(concurrency) || concurrency <= 0) {
    throw new Error(`Invalid --concurrency value: ${values.concurrency}`);
  }

  const limit = values.limit !== undefined ? Number.parseInt(values.limit, 10) : undefined;
  if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
    throw new Error(`Invalid --limit value: ${values.limit}`);
  }

  const sleepRequests = Number.parseFloat(values.delay);
  if (!Number.isFinite(sleepRequests) || sleepRequests < 0) {
    throw new Error(`Invalid --delay value: ${values.delay}`);
  }

  return {
    inputPath: path.resolve(values.input),
    outputDir: path.resolve(values['output-dir']),
    bitrateKbps,
    concurrency,
    limit,
    sleepRequests,
    deduplicate: values.deduplicate,
    embedThumbnail: !values['no-thumbnail'],
    dryRun: values['dry-run'],
    ytdlpPath: values['yt-dlp'],
    ffmpegPath: values.ffmpeg,
    help: values.help,
  };
}

function printHelp() {
  console.log(`Usage: node download_mp3.mjs [options]

Reads YouTube links from a CSV or TXT file, resolves any search URLs to their
top YouTube video match, and downloads tracks in parallel as MP3s using Arroxy's
yt-dlp-bridge SDK.

Options:
  -i, --input <path>       Input CSV or TXT file (default: ${DEFAULT_INPUT})
  -o, --output-dir <dir>   Output folder for MP3 files (default: ${DEFAULT_OUTPUT_DIR})
  -b, --bitrate <kbps>     MP3 bitrate in kbps (default: ${DEFAULT_BITRATE_KBPS})
  -c, --concurrency <n>    Parallel downloads at once (default: ${DEFAULT_CONCURRENCY})
  -l, --limit <n>          Only process the first N links
      --delay <seconds>    Delay between yt-dlp requests in seconds (default: 0)
      --deduplicate        Skip duplicate URLs in the input file
      --no-thumbnail       Skip embedding album/video cover art
      --dry-run            Show planned yt-dlp-bridge commands without downloading
      --yt-dlp <path>      Custom path to yt-dlp binary
      --ffmpeg <path>      Custom path to ffmpeg binary
  -h, --help               Show this help message`);
}

async function verifyDependencies(config) {
  const report = await checkEnvironment(config);
  const byName = new Map(report.dependencies.map((dep) => [dep.name, dep]));
  const missing = ['yt-dlp', 'ffmpeg', 'ffprobe'].filter(
    (name) => byName.get(name)?.status !== 'available'
  );

  if (missing.length > 0) {
    console.error(`Missing required system dependencies: ${missing.join(', ')}`);
    console.error('Install them on macOS with Homebrew:');
    console.error('  brew install yt-dlp ffmpeg');
    return false;
  }

  return true;
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    console.error(`Argument error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  if (options.help) {
    printHelp();
    return 0;
  }

  let content;
  try {
    content = await readFile(options.inputPath, 'utf8');
  } catch (error) {
    console.error(
      `Failed to read input file ${options.inputPath}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return 1;
  }

  let urls = parseLinksContent(content, options.inputPath, {
    deduplicate: options.deduplicate,
  });
  if (options.limit !== undefined) {
    urls = urls.slice(0, options.limit);
  }

  if (urls.length === 0) {
    console.error(`No valid http(s) links found in ${options.inputPath}.`);
    return 1;
  }

  console.log(
    `Loaded ${urls.length} link(s) from ${options.inputPath} (concurrency: ${options.concurrency})`
  );
  console.log(`Output folder: ${options.outputDir}`);

  if (options.dryRun) {
    for (let i = 0; i < urls.length; i += 1) {
      const url = urls[i];
      const idx = i + 1;
      if (isYouTubeSearchUrl(url)) {
        const probePlan = buildProbePlan(url, { sleepRequests: options.sleepRequests });
        console.log(`[${idx}/${urls.length}] Search URL -> will probe top match:`);
        console.log(`  probe args: ${JSON.stringify(probePlan.redactedArgs)}`);
      } else {
        console.log(`[${idx}/${urls.length}] Direct video URL -> ${url}`);
      }
      if (idx === 1) {
        const sampleMediaPlan = buildMediaPlan({
          videoUrl: isYouTubeSearchUrl(url) ? 'https://www.youtube.com/watch?v=RESOLVED_ID' : url,
          outputDir: options.outputDir,
          tempDir: path.join(options.outputDir, '.tmp', 'job-1'),
          reportFile: path.join(options.outputDir, '.tmp', 'job-1', 'final_path.txt'),
          bitrateKbps: options.bitrateKbps,
          embedThumbnail: options.embedThumbnail,
          sleepRequests: options.sleepRequests,
        });
        console.log(`  sample mp3 plan args: ${JSON.stringify(sampleMediaPlan.redactedArgs)}`);
      }
    }
    return 0;
  }

  const baseConfig = loadConfig();
  const config = {
    ...baseConfig,
    ytdlpPath: options.ytdlpPath ?? baseConfig.ytdlpPath,
    ffmpegPath: options.ffmpegPath ?? baseConfig.ffmpegPath,
  };

  const depsOk = await verifyDependencies(config);
  if (!depsOk) return 1;

  await mkdir(options.outputDir, { recursive: true });
  const env = buildChildEnv(config.ffmpegPath);
  let results = [];

  try {
    results = await runWithConcurrency(urls, options.concurrency, async (rawUrl, zeroIdx) => {
      const idx = zeroIdx + 1;
      console.log(`[${idx}/${urls.length}] Starting: ${rawUrl}`);

      try {
        const videoTarget = await resolveVideoTarget(rawUrl, {
          ytdlpBin: config.ytdlpPath,
          env,
          sleepRequests: options.sleepRequests,
          timeoutMs: config.defaultTimeoutMs,
        });

        console.log(
          `[${idx}/${urls.length}] ${
            videoTarget.probedFromSearch ? 'Matched' : 'Target'
          }: ${videoTarget.title ?? videoTarget.url}`
        );

        let lastMilestone = -1;
        const mp3Path = await downloadTrackAsMp3(videoTarget, idx, {
          outputDir: options.outputDir,
          bitrateKbps: options.bitrateKbps,
          embedThumbnail: options.embedThumbnail,
          sleepRequests: options.sleepRequests,
          ytdlpBin: config.ytdlpPath,
          env,
          timeoutMs: config.defaultTimeoutMs,
          onProgress: (percent) => {
            const milestone = Math.floor(percent / 50) * 50;
            if (milestone > lastMilestone && milestone > 0 && milestone < 100) {
              lastMilestone = milestone;
              console.log(`[${idx}/${urls.length}] Downloading... ${milestone}%`);
            }
          },
          onPhase: (phase) => {
            if (phase === 'converting') {
              console.log(`[${idx}/${urls.length}] Converting to MP3...`);
            }
          },
        });

        console.log(`[${idx}/${urls.length}] Saved: ${mp3Path ?? options.outputDir}`);
        return {
          index: idx,
          inputUrl: rawUrl,
          resolvedUrl: videoTarget.url,
          title: videoTarget.title ?? null,
          mp3Path,
          status: 'ok',
        };
      } catch (error) {
        const structured = toStructuredError(error);
        console.error(`[${idx}/${urls.length}] Failed (${structured.kind}): ${structured.message}`);
        return {
          index: idx,
          inputUrl: rawUrl,
          resolvedUrl: null,
          title: null,
          mp3Path: null,
          status: 'failed',
          error: { kind: structured.kind, message: structured.message },
        };
      }
    });
  } finally {
    await rm(path.join(options.outputDir, '.tmp'), { recursive: true, force: true }).catch(
      () => {}
    );
  }

  const reportPath = path.join(options.outputDir, 'download_report.json');
  await writeFile(reportPath, `${JSON.stringify(results, null, 2)}\n`, 'utf8');

  const succeeded = results.filter((entry) => entry.status === 'ok').length;
  const failed = results.length - succeeded;
  console.log(`\nDone: ${succeeded} succeeded, ${failed} failed.`);
  console.log(`Report written to: ${reportPath}`);

  return failed > 0 ? 1 : 0;
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
