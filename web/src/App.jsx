import React, { useEffect, useMemo, useRef, useState } from 'react';

const MAX_SONGS = 50;
const STORAGE_BACKEND_KEY = 'songlinks_backend_url';
const SAMPLE_SONGS = [
  'Aaoge Tum Kabhi - The Local Train',
  'Dil Mere - The Local Train',
  'Husn - Anuv Jain',
  'Alag Aasmaan - Anuv Jain',
  'Kasoor - Prateek Kuhad',
].join('\n');

function normalizeBaseUrl(raw) {
  return (raw || '').trim().replace(/\/+$/, '');
}

function getInitialBackendUrl() {
  const saved = window.localStorage.getItem(STORAGE_BACKEND_KEY);
  if (saved) return normalizeBaseUrl(saved);
  const envUrl = import.meta.env.VITE_API_BASE_URL;
  if (envUrl) return normalizeBaseUrl(envUrl);
  if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
    return 'http://localhost:8787';
  }
  return '';
}

function countSongs(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#')).length;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function trackBadgeLabel(track) {
  switch (track.status) {
    case 'queued':
      return 'Queued';
    case 'searching':
      return 'Finding link';
    case 'downloading':
      return `Downloading ${track.progress}%`;
    case 'converting':
      return 'Converting MP3';
    case 'done':
      return 'Ready';
    case 'failed':
      return 'Failed';
    default:
      return track.status;
  }
}

export default function App() {
  const [backendUrl, setBackendUrl] = useState(getInitialBackendUrl);
  const [backendDraft, setBackendDraft] = useState(backendUrl);
  const [showSettings, setShowSettings] = useState(!backendUrl);
  const [healthState, setHealthState] = useState(backendUrl ? 'waking' : 'offline');

  const [songsText, setSongsText] = useState('');
  const [bitrateKbps, setBitrateKbps] = useState(192);
  const [concurrency, setConcurrency] = useState(2);
  const [embedThumbnail, setEmbedThumbnail] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [job, setJob] = useState(null);

  const eventSourceRef = useRef(null);
  const pollTimerRef = useRef(null);

  const songCount = useMemo(() => countSongs(songsText), [songsText]);
  const isOverLimit = songCount > MAX_SONGS;

  useEffect(() => {
    let cancelled = false;
    async function checkBackend() {
      if (!backendUrl) {
        setHealthState('offline');
        return;
      }
      setHealthState('waking');
      try {
        const res = await fetch(`${backendUrl}/health`);
        if (!res.ok) throw new Error('Health check failed');
        const data = await res.json();
        if (!cancelled) {
          setHealthState(data.ok ? 'ok' : 'offline');
        }
      } catch {
        if (!cancelled) setHealthState('offline');
      }
    }
    void checkBackend();
    return () => {
      cancelled = true;
    };
  }, [backendUrl]);

  useEffect(() => {
    return () => {
      if (eventSourceRef.current) eventSourceRef.current.close();
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  function stopLiveUpdates() {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }

  function startTrackingJob(jobId, baseUrl) {
    stopLiveUpdates();

    const startPolling = () => {
      if (pollTimerRef.current) return;
      pollTimerRef.current = setInterval(async () => {
        try {
          const res = await fetch(`${baseUrl}/api/jobs/${jobId}`);
          if (!res.ok) return;
          const next = await res.json();
          setJob(next);
          if (next.status === 'ready' || next.status === 'failed') {
            stopLiveUpdates();
          }
        } catch {
          // Retry on next tick.
        }
      }, 1500);
    };

    try {
      const es = new EventSource(`${baseUrl}/api/jobs/${jobId}/events`);
      eventSourceRef.current = es;

      es.onmessage = (event) => {
        try {
          const next = JSON.parse(event.data);
          setJob(next);
          if (next.status === 'ready' || next.status === 'failed') {
            stopLiveUpdates();
          }
        } catch {
          // Ignore malformed chunk.
        }
      };

      es.onerror = () => {
        es.close();
        eventSourceRef.current = null;
        startPolling();
      };
    } catch {
      startPolling();
    }
  }

  function saveBackendUrl(event) {
    event.preventDefault();
    const clean = normalizeBaseUrl(backendDraft);
    setBackendUrl(clean);
    if (clean) {
      window.localStorage.setItem(STORAGE_BACKEND_KEY, clean);
      setShowSettings(false);
    } else {
      window.localStorage.removeItem(STORAGE_BACKEND_KEY);
    }
  }

  async function handleStart(event) {
    event.preventDefault();
    setErrorMessage('');

    if (!backendUrl) {
      setShowSettings(true);
      setErrorMessage('Set your backend server URL first (for example your Render or tunnel URL).');
      return;
    }

    if (songCount < 1 || isOverLimit) {
      setErrorMessage(`Enter between 1 and ${MAX_SONGS} songs (one per line).`);
      return;
    }

    setSubmitting(true);
    setHealthState((prev) => (prev === 'ok' ? 'ok' : 'waking'));

    try {
      const response = await fetch(`${backendUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          songsText,
          bitrateKbps,
          concurrency,
          embedThumbnail,
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || `Backend returned HTTP ${response.status}`);
      }

      setHealthState('ok');
      setJob(payload);
      startTrackingJob(payload.jobId, backendUrl);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? `${error.message}. If the free backend was sleeping, wait ~30s and try again.`
          : 'Failed to reach backend server.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  const zipDownloadUrl = job?.zipReady && backendUrl ? `${backendUrl}/api/jobs/${job.jobId}/zip` : '';

  const statusLabel =
    healthState === 'ok'
      ? 'Backend ready'
      : healthState === 'waking'
        ? 'Waking server'
        : backendUrl
          ? 'Server unreachable'
          : 'No backend URL';

  return (
    <main className="page">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="16" r="3" />
            </svg>
          </div>
          <div>
            <h2 className="brand-title">SongLinks</h2>
            <p className="brand-sub">Plain text to MP3 ZIP</p>
          </div>
        </div>

        <div className="topbar-actions">
          <span className="status-pill" title={backendUrl || 'Configure backend URL'}>
            <span className={`dot ${healthState}`} />
            {statusLabel}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Backend settings"
            onClick={() => setShowSettings((open) => !open)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
            </svg>
          </button>
        </div>
      </header>

      <section className="hero">
        <h1>Paste your song list. Get a clean MP3 ZIP.</h1>
        <p>
          Enter one song per line (or direct YouTube URLs). We find the matching YouTube link,
          convert tracks to MP3 in parallel, and package everything into one ZIP download.
        </p>
      </section>

      {showSettings && (
        <form className="card settings-panel" onSubmit={saveBackendUrl}>
          <label className="field-label" htmlFor="backend-url-input">
            Backend API URL
          </label>
          <div className="input-row">
            <input
              id="backend-url-input"
              type="url"
              className="text-input"
              placeholder="https://your-backend.onrender.com"
              value={backendDraft}
              onChange={(e) => setBackendDraft(e.target.value)}
            />
            <button type="submit" className="secondary-btn">
              Save URL
            </button>
          </div>
          <p className="helper-text">
            Point this to your free Render Docker backend or local Cloudflare tunnel URL. You can
            also bake it in via <code>VITE_API_BASE_URL</code> on Vercel.
          </p>
        </form>
      )}

      <form className="card" onSubmit={handleStart}>
        <div className="editor-header">
          <span className={`count-badge ${isOverLimit ? 'over' : ''}`}>
            {songCount} / {MAX_SONGS} songs
          </span>
          <div className="editor-actions">
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setSongsText(SAMPLE_SONGS)}
              disabled={submitting}
            >
              Load sample
            </button>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setSongsText('')}
              disabled={!songsText || submitting}
            >
              Clear
            </button>
          </div>
        </div>

        <textarea
          className="songs-textarea"
          placeholder={`Aaoge Tum Kabhi - The Local Train\nHusn - Anuv Jain\nKasoor - Prateek Kuhad`}
          value={songsText}
          onChange={(e) => setSongsText(e.target.value)}
          disabled={submitting}
        />

        <div className="controls-grid">
          <div>
            <span className="field-label">MP3 Quality</span>
            <div className="segmented" role="group" aria-label="MP3 bitrate">
              {[128, 192, 320].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  className={`seg-btn ${bitrateKbps === rate ? 'active' : ''}`}
                  onClick={() => setBitrateKbps(rate)}
                >
                  {rate}k
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="field-label">Parallel Speed</span>
            <div className="segmented" role="group" aria-label="Parallel workers">
              {[1, 2, 3, 4].map((workers) => (
                <button
                  key={workers}
                  type="button"
                  className={`seg-btn ${concurrency === workers ? 'active' : ''}`}
                  onClick={() => setConcurrency(workers)}
                >
                  {workers}x
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="toggle-row">
          <span className="toggle-label">Embed cover art &amp; ID3 metadata</span>
          <button
            type="button"
            role="switch"
            aria-checked={embedThumbnail}
            className="switch"
            onClick={() => setEmbedThumbnail((v) => !v)}
          >
            <span className="switch-thumb" />
          </button>
        </div>

        <button
          type="submit"
          className="primary-btn"
          disabled={submitting || songCount < 1 || isOverLimit}
        >
          {submitting ? (
            <>
              <span className="spinner" /> Starting parallel batch...
            </>
          ) : (
            'Find Links & Create MP3 ZIP'
          )}
        </button>

        {errorMessage && <div className="error-banner">{errorMessage}</div>}
      </form>

      {job && (
        <>
          {job.zipReady && (
            <section className="zip-banner">
              <div>
                <h3 className="zip-title">Your MP3 ZIP is ready</h3>
                <p className="zip-meta">
                  {job.doneCount} track{job.doneCount === 1 ? '' : 's'} packaged ·{' '}
                  {formatBytes(job.zipSizeBytes)}
                  {job.failedCount > 0 ? ` · ${job.failedCount} skipped` : ''}
                </p>
              </div>
              <div className="zip-actions">
                <a className="zip-download-btn" href={zipDownloadUrl} download={job.zipFileName}>
                  Download ZIP
                </a>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => {
                    stopLiveUpdates();
                    setJob(null);
                  }}
                >
                  New batch
                </button>
              </div>
            </section>
          )}

          <section className="card">
            <div className="progress-header">
              <div>
                <h3 className="progress-phase">{job.phase}</h3>
                <p className="progress-stats">
                  {job.doneCount} ready · {job.failedCount} failed · {job.total} total (
                  {job.concurrency}x parallel)
                </p>
              </div>
              <span className="progress-percent">{job.overallPercent}%</span>
            </div>

            <div className="bar-track">
              <div className="bar-fill" style={{ width: `${job.overallPercent}%` }} />
            </div>

            {job.error && <div className="error-banner">{job.error}</div>}

            <div className="track-list">
              {job.tracks.map((track) => (
                <article key={track.index} className="track-item">
                  <div className="track-top">
                    <div className="track-name-wrap">
                      <div className="track-title">
                        {track.index}. {track.title || track.query}
                      </div>
                      {track.title && track.title !== track.query && (
                        <div className="track-query">{track.query}</div>
                      )}
                    </div>
                    <span className={`badge ${track.status}`}>{trackBadgeLabel(track)}</span>
                  </div>

                  {(track.status === 'downloading' || track.status === 'converting') && (
                    <div className="mini-bar">
                      <div className="mini-bar-fill" style={{ width: `${track.progress}%` }} />
                    </div>
                  )}

                  {(track.resolvedUrl || track.error) && (
                    <div className="track-bottom">
                      {track.resolvedUrl && (
                        <a
                          className="yt-link"
                          href={track.resolvedUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {track.resolvedUrl}
                        </a>
                      )}
                      {track.error && <span className="track-err">{track.error}</span>}
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>
        </>
      )}

      <footer className="footer">
        Powered by Arroxy&apos;s <code>yt-dlp-bridge</code> SDK
      </footer>
    </main>
  );
}
