import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildMediaPlan,
  buildProbePlan,
  isYouTubeSearchUrl,
  parseCliArgs,
  parseCsvRow,
  parseLinksContent,
  parseProbeJsonOutput,
  pickFirstVideoFromInfoDict,
  runWithConcurrency,
} from './download_mp3.mjs';
import { parsePlainTextSongs } from './lib/song_pipeline.mjs';

test('parseCsvRow handles quoted commas and escaped quotes', () => {
  const row = parseCsvRow('1,"Song, ""Live""",https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.deepEqual(row, [
    '1',
    'Song, "Live"',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  ]);
});

test('parseLinksContent reads youtube_url column from CSV', () => {
  const csv = [
    'youtube_url',
    'https://www.youtube.com/results?search_query=Song+A',
    'https://www.youtube.com/results?search_query=Song+A',
    'https://www.youtube.com/results?search_query=Song+B',
  ].join('\n');

  assert.deepEqual(parseLinksContent(csv, 'output/youtube_links.csv'), [
    'https://www.youtube.com/results?search_query=Song+A',
    'https://www.youtube.com/results?search_query=Song+A',
    'https://www.youtube.com/results?search_query=Song+B',
  ]);

  assert.deepEqual(parseLinksContent(csv, 'output/youtube_links.csv', { deduplicate: true }), [
    'https://www.youtube.com/results?search_query=Song+A',
    'https://www.youtube.com/results?search_query=Song+B',
  ]);
});

test('parseLinksContent reads pipe-delimited TXT output', () => {
  const txt = [
    '# comment',
    '1. Song A | YouTube Search: Song A | https://www.youtube.com/results?search_query=Song+A',
    'https://youtu.be/dQw4w9WgXcQ',
  ].join('\n');

  assert.deepEqual(parseLinksContent(txt, 'output/youtube_links.txt'), [
    'https://www.youtube.com/results?search_query=Song+A',
    'https://youtu.be/dQw4w9WgXcQ',
  ]);
});

test('isYouTubeSearchUrl detects YouTube search URLs only', () => {
  assert.equal(
    isYouTubeSearchUrl('https://www.youtube.com/results?search_query=Aaoge+Tum+Kabhi'),
    true
  );
  assert.equal(isYouTubeSearchUrl('https://music.youtube.com/search?q=Baarishein'), true);
  assert.equal(isYouTubeSearchUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), false);
  assert.equal(isYouTubeSearchUrl('https://example.com/results?search_query=test'), false);
});

test('pickFirstVideoFromInfoDict picks the first concrete video entry', () => {
  const info = {
    _type: 'playlist',
    id: 'search-results',
    entries: [
      {
        _type: 'url',
        id: 'UC1234567890',
        title: 'Channel result',
        url: 'https://www.youtube.com/@SomeChannel',
        ie_key: 'YoutubeTab',
      },
      {
        _type: 'url',
        id: 'dQw4w9WgXcQ',
        title: 'First Video',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        ie_key: 'Youtube',
      },
    ],
  };

  assert.deepEqual(pickFirstVideoFromInfoDict(info), {
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    title: 'First Video',
    id: 'dQw4w9WgXcQ',
  });
});

test('buildProbePlan and buildMediaPlan produce valid yt-dlp-bridge args', () => {
  const probePlan = buildProbePlan('https://www.youtube.com/results?search_query=Song+A');
  assert.equal(probePlan.kind, 'probe');
  assert.ok(probePlan.args.includes('--dump-single-json'));
  assert.ok(probePlan.args.includes('--flat-playlist'));

  const mediaPlan = buildMediaPlan({
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    outputDir: '/tmp/mp3-out',
    tempDir: '/tmp/mp3-out/.tmp/job-1',
    reportFile: '/tmp/mp3-out/.tmp/job-1/final_path.txt',
    bitrateKbps: 192,
    embedThumbnail: true,
    sleepRequests: 0,
  });
  assert.equal(mediaPlan.kind, 'media');
  assert.equal(mediaPlan.cwd, '/tmp/mp3-out');
  assert.ok(mediaPlan.args.includes('--audio-format'));
  assert.ok(mediaPlan.args.includes('mp3'));
  assert.ok(mediaPlan.args.includes('192K'));
});

test('parseProbeJsonOutput skips non-JSON progress lines before JSON', () => {
  const stdout = [
    '[youtube:search] Extracting URL: https://www.youtube.com/results?search_query=Song',
    '[download] Downloading item 1 of 5',
    '{"_type":"playlist","id":"search","entries":[]}',
  ].join('\n');

  assert.deepEqual(parseProbeJsonOutput(stdout), {
    _type: 'playlist',
    id: 'search',
    entries: [],
  });
});

test('parseCliArgs parses defaults and custom options', () => {
  const parsed = parseCliArgs([
    '--input',
    'output/youtube_links.csv',
    '--output-dir',
    'output/mp3',
    '--bitrate',
    '320',
    '--concurrency',
    '4',
    '--limit',
    '5',
    '--dry-run',
  ]);
  assert.equal(parsed.bitrateKbps, 320);
  assert.equal(parsed.concurrency, 4);
  assert.equal(parsed.limit, 5);
  assert.equal(parsed.dryRun, true);
});

test('runWithConcurrency preserves input order and caps active workers', async () => {
  let active = 0;
  let maxActive = 0;
  const output = await runWithConcurrency([10, 20, 30, 40, 50], 2, async (value) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    return value * 2;
  });

  assert.equal(maxActive <= 2, true);
  assert.deepEqual(output, [20, 40, 60, 80, 100]);
});

test('parsePlainTextSongs builds search URLs and preserves direct URLs', () => {
  const items = parsePlainTextSongs(
    '# comment\n\nAaoge Tum Kabhi - The Local Train\nhttps://youtu.be/dQw4w9WgXcQ\n'
  );
  assert.equal(items.length, 2);
  assert.equal(
    items[0].inputUrl,
    'https://www.youtube.com/results?search_query=Aaoge+Tum+Kabhi+-+The+Local+Train'
  );
  assert.equal(items[1].inputUrl, 'https://youtu.be/dQw4w9WgXcQ');
});
