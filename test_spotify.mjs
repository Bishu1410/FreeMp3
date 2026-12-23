import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildExtraYtDlpArgs,
  isYouTubeBotOrClientError,
} from './lib/song_pipeline.mjs';
import {
  isSpotifyUrl,
  parseSpotifyEmbedHtml,
  parseSpotifyUrl,
} from './lib/spotify.mjs';

test('parseSpotifyUrl supports playlists, albums, tracks, intl paths, and URIs', () => {
  const playlist = parseSpotifyUrl(
    'https://open.spotify.com/playlist/02d3dszOlM4I9ZQAajDVbv?si=b-LTv3BgQK6x-_CYckoHXA&utm_source=native-share-menu'
  );
  assert.deepEqual(playlist, {
    type: 'playlist',
    id: '02d3dszOlM4I9ZQAajDVbv',
    embedUrl: 'https://open.spotify.com/embed/playlist/02d3dszOlM4I9ZQAajDVbv',
    canonicalUrl: 'https://open.spotify.com/playlist/02d3dszOlM4I9ZQAajDVbv',
  });

  const intlAlbum = parseSpotifyUrl('https://open.spotify.com/intl-en/album/12345ABC?si=xyz');
  assert.equal(intlAlbum.type, 'album');
  assert.equal(intlAlbum.id, '12345ABC');

  const uriTrack = parseSpotifyUrl('spotify:track:7fyiYhn7STpHvT5g0lbncC');
  assert.equal(uriTrack.type, 'track');
  assert.equal(uriTrack.embedUrl, 'https://open.spotify.com/embed/track/7fyiYhn7STpHvT5g0lbncC');

  assert.equal(isSpotifyUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), false);
  assert.equal(parseSpotifyUrl('not a url'), null);
});

test('parseSpotifyEmbedHtml extracts and normalizes tracks with maxTracks cap', () => {
  const payload = {
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              type: 'playlist',
              name: 'Road Trip',
              subtitle: 'Tester',
              trackList: [
                { title: 'Ik Vaari Aa', subtitle: 'Pritam,\u00a0Arijit Singh', duration: 274000 },
                { title: 'Matargashti', subtitle: 'Mohit Chauhan', duration: 300000 },
                { title: 'Third Song', subtitle: 'Artist C', duration: 200000 },
              ],
            },
          },
        },
      },
    },
  };
  const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script></html>`;

  const parsed = parseSpotifyEmbedHtml(html, { maxTracks: 2 });
  assert.equal(parsed.name, 'Road Trip');
  assert.equal(parsed.totalTracks, 3);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.tracks.length, 2);
  assert.equal(parsed.tracks[0].query, 'Ik Vaari Aa - Pritam, Arijit Singh');
  assert.equal(parsed.songsText, 'Ik Vaari Aa - Pritam, Arijit Singh\nMatargashti - Mohit Chauhan');
});

test('parseSpotifyEmbedHtml supports single track entity', () => {
  const payload = {
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              type: 'track',
              name: 'Husn',
              artists: [{ name: 'Anuv Jain' }],
              duration: 217000,
            },
          },
        },
      },
    },
  };
  const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script></html>`;

  const parsed = parseSpotifyEmbedHtml(html);
  assert.equal(parsed.tracks.length, 1);
  assert.equal(parsed.songsText, 'Husn - Anuv Jain');
});

test('buildExtraYtDlpArgs adds js runtime, cookies, proxy, and player clients', () => {
  assert.deepEqual(buildExtraYtDlpArgs({}), ['--js-runtimes', 'node']);
  assert.deepEqual(buildExtraYtDlpArgs({ jsRuntime: 'none' }), []);
  assert.deepEqual(
    buildExtraYtDlpArgs({
      jsRuntime: 'node',
      cookiesFile: '/tmp/cookies.txt',
      proxyUrl: 'http://user:pass@proxy:8080',
      playerClients: 'android,tv_embedded',
    }),
    [
      '--js-runtimes',
      'node',
      '--cookies',
      '/tmp/cookies.txt',
      '--proxy',
      'http://user:pass@proxy:8080',
      '--extractor-args',
      'youtube:player_client=android,tv_embedded',
    ]
  );
});

test('isYouTubeBotOrClientError detects common cloud IP and client failures', () => {
  assert.equal(
    isYouTubeBotOrClientError("ERROR: [youtube] Sign in to confirm you're not a bot."),
    true
  );
  assert.equal(isYouTubeBotOrClientError('HTTP Error 403: Forbidden'), true);
  assert.equal(isYouTubeBotOrClientError('Requested format is not available'), true);
  assert.equal(isYouTubeBotOrClientError('No such file or directory'), false);
});
