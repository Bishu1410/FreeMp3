import React, { useEffect, useMemo, useRef, useState } from 'react';

const MAX_SONGS = 50;
const DEFAULT_BACKEND_URL = 'https://youtube-song-links-backend.onrender.com';
const STORAGE_BACKEND_KEY = 'songlinks_backend_url';
const STORAGE_THEME_KEY = 'songlinks_theme';
const STORAGE_MOOD_KEY = 'songlinks_mood';

const MOODS = [
  {
    id: 'studio',
    name: 'Studio',
    vibe: 'Minimal · Crisp',
    darkSwatches: ['#08090c', '#34d399', '#38bdf8'],
    lightSwatches: ['#f5f6f8', '#059669', '#0284c7'],
  },
  {
    id: 'rose-pine',
    name: 'Rosé Pine',
    vibe: 'Cozy · Warm dusk',
    darkSwatches: ['#191724', '#ebbcba', '#c4a7e7'],
    lightSwatches: ['#faf4ed', '#d7827e', '#907aa9'],
  },
  {
    id: 'catppuccin',
    name: 'Catppuccin',
    vibe: 'Pastel · Creamy',
    darkSwatches: ['#1e1e2e', '#cba6f7', '#a6e3a1'],
    lightSwatches: ['#eff1f5', '#8839ef', '#40a02b'],
  },
  {
    id: 'everforest',
    name: 'Everforest',
    vibe: 'Calm · Botanical',
    darkSwatches: ['#232a2e', '#a7c080', '#dbbc7f'],
    lightSwatches: ['#fdf6e3', '#8da101', '#35a77c'],
  },
  {
    id: 'gruvbox',
    name: 'Gruvbox',
    vibe: 'Retro · Earthy',
    darkSwatches: ['#1d2021', '#d8a657', '#ea6962'],
    lightSwatches: ['#fbf1c7', '#af3a03', '#6c782e'],
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    vibe: 'Sleek · Focused',
    darkSwatches: ['#1a1b26', '#7aa2f7', '#73daca'],
    lightSwatches: ['#e1e2e7', '#3760bf', '#387068'],
  },
];

function getInitialTheme() {
  const saved = window.localStorage.getItem(STORAGE_THEME_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return 'dark';
}

function getInitialMood() {
  const saved = window.localStorage.getItem(STORAGE_MOOD_KEY);
  if (MOODS.some((m) => m.id === saved)) return saved;
  return 'studio';
}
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
  return DEFAULT_BACKEND_URL;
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

function isTerminalStatus(status) {
  return status === 'ready' || status === 'failed' || status === 'cancelled';
}

function trackBadgeLabel(track) {
  switch (track.status) {
    case 'queued':
      return 'Queued';
    case 'searching':
      return 'Finding link';
    case 'downloading':
      return `${track.progress}%`;
    case 'converting':
      return 'Converting';
    case 'done':
      return 'Ready';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return track.status;
  }
}

export default function App() {
  const [theme, setTheme] = useState(getInitialTheme);
  const [mood, setMood] = useState(getInitialMood);
  const [moodOpen, setMoodOpen] = useState(false);
  const [backendUrl, setBackendUrl] = useState(getInitialBackendUrl);
  const [backendDraft, setBackendDraft] = useState(backendUrl);
  const [showSettings, setShowSettings] = useState(!backendUrl);
  const [healthState, setHealthState] = useState(backendUrl ? 'waking' : 'offline');

  const [songsText, setSongsText] = useState('');
  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [fetchingSpotify, setFetchingSpotify] = useState(false);
  const [spotifyNotice, setSpotifyNotice] = useState('');
  const [spotifyError, setSpotifyError] = useState('');
  const [bitrateKbps, setBitrateKbps] = useState(192);
  const [concurrency, setConcurrency] = useState(2);
  const [embedThumbnail, setEmbedThumbnail] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [job, setJob] = useState(null);

  const eventSourceRef = useRef(null);
  const pollTimerRef = useRef(null);
  const spotifyAbortRef = useRef(null);
  const moodMenuRef = useRef(null);

  const activeMood = useMemo(() => MOODS.find((m) => m.id === mood) || MOODS[0], [mood]);
  const songCount = useMemo(() => countSongs(songsText), [songsText]);
  const isOverLimit = songCount > MAX_SONGS;
  const isJobActive = Boolean(job && !isTerminalStatus(job.status));

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem(STORAGE_THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-mood', mood);
    window.localStorage.setItem(STORAGE_MOOD_KEY, mood);
  }, [mood]);

  useEffect(() => {
    if (!moodOpen) return;
    function handleOutsideClick(event) {
      if (moodMenuRef.current && !moodMenuRef.current.contains(event.target)) {
        setMoodOpen(false);
      }
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') setMoodOpen(false);
    }
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [moodOpen]);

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
      if (spotifyAbortRef.current) spotifyAbortRef.current.abort();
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
          if (isTerminalStatus(next.status)) {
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
          if (isTerminalStatus(next.status)) {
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
    if (clean) {
      setBackendUrl(clean);
      window.localStorage.setItem(STORAGE_BACKEND_KEY, clean);
      setShowSettings(false);
    } else {
      resetBackendUrl();
    }
  }

  function resetBackendUrl() {
    const fallback = normalizeBaseUrl(import.meta.env.VITE_API_BASE_URL) || DEFAULT_BACKEND_URL;
    window.localStorage.removeItem(STORAGE_BACKEND_KEY);
    setBackendUrl(fallback);
    setBackendDraft(fallback);
    setShowSettings(false);
  }

  async function handleFetchSpotify() {
    setErrorMessage('');
    setSpotifyNotice('');
    setSpotifyError('');

    if (!backendUrl) {
      setShowSettings(true);
      setSpotifyError('Set your backend server URL first (tap the gear icon at the top).');
      return;
    }

    const trimmed = spotifyUrl.trim();
    if (!trimmed) {
      setSpotifyError('Paste a public Spotify playlist, album, or track URL.');
      return;
    }

    if (spotifyAbortRef.current) spotifyAbortRef.current.abort();
    const controller = new AbortController();
    spotifyAbortRef.current = controller;

    setFetchingSpotify(true);
    try {
      const response = await fetch(`${backendUrl}/api/spotify/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed, maxTracks: MAX_SONGS }),
        signal: controller.signal,
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || `Backend returned HTTP ${response.status}`);
      }

      setHealthState('ok');
      setSongsText(payload.songsText || '');
      const count = Array.isArray(payload.tracks) ? payload.tracks.length : 0;
      const truncatedNote = payload.truncated
        ? ` (first ${MAX_SONGS} of ${payload.totalTracks})`
        : '';
      setSpotifyNotice(
        `Loaded ${count} song${count === 1 ? '' : 's'} from "${payload.name}"${truncatedNote}`
      );
    } catch (error) {
      if (error && error.name === 'AbortError') {
        return;
      }
      setSpotifyError(
        error instanceof Error
          ? error.message
          : 'Failed to reach backend to fetch Spotify songs.'
      );
    } finally {
      if (spotifyAbortRef.current === controller) {
        spotifyAbortRef.current = null;
      }
      setFetchingSpotify(false);
    }
  }

  function handleCancelSpotifyFetch() {
    if (spotifyAbortRef.current) {
      spotifyAbortRef.current.abort();
      spotifyAbortRef.current = null;
    }
    setFetchingSpotify(false);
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
    setCancelling(false);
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

  async function handleCancelJob() {
    if (!job || !isJobActive || cancelling) return;
    setCancelling(true);
    setErrorMessage('');
    stopLiveUpdates();

    try {
      const response = await fetch(`${backendUrl}/api/jobs/${job.jobId}/cancel`, {
        method: 'POST',
      });
      if (response.ok) {
        const updated = await response.json();
        setJob(updated);
      } else {
        setJob((prev) =>
          prev
            ? {
                ...prev,
                status: 'cancelled',
                phase: 'Batch cancelled',
                zipReady: false,
                tracks: prev.tracks.map((track) =>
                  track.status === 'queued' || track.status === 'searching'
                    ? { ...track, status: 'cancelled' }
                    : track
                ),
              }
            : prev
        );
      }
    } catch {
      setJob((prev) =>
        prev
          ? {
              ...prev,
              status: 'cancelled',
              phase: 'Batch cancelled',
              zipReady: false,
            }
          : prev
      );
    } finally {
      setCancelling(false);
    }
  }

  function handleDismissJob() {
    stopLiveUpdates();
    setCancelling(false);
    setJob(null);
  }

  const zipDownloadUrl = job?.zipReady && backendUrl ? `${backendUrl}/api/jobs/${job.jobId}/zip` : '';

  const statusLabel =
    healthState === 'ok'
      ? 'Ready'
      : healthState === 'waking'
        ? 'Connecting'
        : backendUrl
          ? 'Offline'
          : 'Setup needed';

  return (
    <main className={`page ${job ? 'has-job' : ''}`}>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="16" r="3" />
            </svg>
          </div>
          <div>
            <h2 className="brand-title">SongLinks</h2>
            <p className="brand-sub">Spotify &amp; text to MP3 ZIP</p>
          </div>
        </div>

        <div className="topbar-actions">
          <span className="status-pill" title={backendUrl || 'Configure backend URL'}>
            <span className={`dot ${healthState}`} />
            {statusLabel}
          </span>
          <div className="mood-picker" ref={moodMenuRef}>
            <button
              type="button"
              className={`mood-trigger ${moodOpen ? 'open' : ''}`}
              aria-haspopup="listbox"
              aria-expanded={moodOpen}
              aria-label={`Select mood theme (current: ${activeMood.name})`}
              onClick={() => setMoodOpen((open) => !open)}
            >
              <span className="mood-dots" aria-hidden="true">
                {(theme === 'dark' ? activeMood.darkSwatches : activeMood.lightSwatches).map(
                  (color, i) => (
                    <span key={i} className="mood-dot" style={{ background: color }} />
                  )
                )}
              </span>
              <span className="mood-trigger-name">{activeMood.name}</span>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            {moodOpen && (
              <div className="mood-menu" role="listbox" aria-label="Mood themes">
                <div className="mood-menu-title">Mood palette</div>
                {MOODS.map((item) => {
                  const swatches = theme === 'dark' ? item.darkSwatches : item.lightSwatches;
                  const isSelected = item.id === mood;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`mood-option ${isSelected ? 'active' : ''}`}
                      onClick={() => {
                        setMood(item.id);
                        setMoodOpen(false);
                      }}
                    >
                      <span className="mood-option-left">
                        <span className="mood-dots" aria-hidden="true">
                          {swatches.map((color, i) => (
                            <span key={i} className="mood-dot" style={{ background: color }} />
                          ))}
                        </span>
                        <span className="mood-option-meta">
                          <span className="mood-option-name">{item.name}</span>
                          <span className="mood-option-vibe">{item.vibe}</span>
                        </span>
                      </span>
                      {isSelected && (
                        <svg className="mood-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2" />
                <path d="M12 20v2" />
                <path d="m4.93 4.93 1.41 1.41" />
                <path d="m17.66 17.66 1.41 1.41" />
                <path d="M2 12h2" />
                <path d="M20 12h2" />
                <path d="m6.34 17.66-1.41 1.41" />
                <path d="m19.07 4.93-1.41 1.41" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className={`icon-btn ${showSettings ? 'active' : ''}`}
            aria-label="Backend settings"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((open) => !open)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
            </svg>
          </button>
        </div>
      </header>

      <section className="hero">
        <h1>Turn playlists into clean MP3 downloads.</h1>
        <p>
          Import a public Spotify playlist or paste song names below. We match each track, convert
          to MP3 in parallel, and bundle everything into one ZIP.
        </p>
      </section>

      {showSettings && (
        <form className="card settings-panel" onSubmit={saveBackendUrl}>
          <div className="settings-head">
            <label className="field-label" htmlFor="backend-url-input">
              Backend API URL
            </label>
            {backendUrl && (
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setShowSettings(false)}
              >
                Close
              </button>
            )}
          </div>
          <div className="input-row">
            <input
              id="backend-url-input"
              type="url"
              className="text-input mono"
              placeholder="https://your-backend.onrender.com"
              value={backendDraft}
              onChange={(e) => setBackendDraft(e.target.value)}
            />
            <button type="submit" className="secondary-btn">
              Save
            </button>
            {backendUrl !== DEFAULT_BACKEND_URL && (
              <button type="button" className="ghost-btn" onClick={resetBackendUrl}>
                Reset default
              </button>
            )}
          </div>
          <p className="helper-text">
            Defaults to <code>{DEFAULT_BACKEND_URL}</code> unless you explicitly set a custom URL.
          </p>
        </form>
      )}

      <div className={`workspace ${job ? 'split' : 'single'}`}>
        <form className="card composer-card" onSubmit={handleStart}>
          <div className="spotify-box">
            <div className="label-row">
              <label className="field-label spotify-label" htmlFor="spotify-url-input">
                <svg className="spotify-icon" width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
                </svg>
                Import from Spotify
              </label>
              <span className="hint-tag">Playlist · Album · Track</span>
            </div>

            <div className="input-row">
              <input
                id="spotify-url-input"
                type="text"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="text-input"
                placeholder="Paste open.spotify.com or spotify.link URL..."
                value={spotifyUrl}
                onChange={(e) => {
                  setSpotifyUrl(e.target.value);
                  if (spotifyError) setSpotifyError('');
                }}
                disabled={submitting || fetchingSpotify}
              />
              {fetchingSpotify ? (
                <button
                  type="button"
                  className="cancel-btn"
                  onClick={handleCancelSpotifyFetch}
                >
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  className="spotify-btn"
                  onClick={handleFetchSpotify}
                  disabled={submitting || !spotifyUrl.trim()}
                >
                  Fetch Songs
                </button>
              )}
            </div>
            {spotifyError && <p className="spotify-error">{spotifyError}</p>}
            {spotifyNotice && (
              <p className="spotify-notice">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                {spotifyNotice}
              </p>
            )}
          </div>

          <div className="editor-header">
            <span className={`count-badge ${isOverLimit ? 'over' : ''}`}>
              {songCount} / {MAX_SONGS} songs
            </span>
            <div className="editor-actions">
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  setSongsText(SAMPLE_SONGS);
                  setSpotifyNotice('');
                }}
                disabled={submitting || isJobActive}
              >
                Sample
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  setSongsText('');
                  setSpotifyNotice('');
                }}
                disabled={!songsText || submitting || isJobActive}
              >
                Clear
              </button>
            </div>
          </div>

          <textarea
            className="songs-textarea"
            placeholder={`One song per line, or direct YouTube URLs\n\nAaoge Tum Kabhi - The Local Train\nHusn - Anuv Jain\nKasoor - Prateek Kuhad`}
            value={songsText}
            onChange={(e) => setSongsText(e.target.value)}
            disabled={submitting || isJobActive}
          />

          <div className="controls-grid">
            <div>
              <span className="field-label">Audio Quality</span>
              <div className="segmented" role="group" aria-label="MP3 bitrate">
                {[128, 192, 320].map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    className={`seg-btn ${bitrateKbps === rate ? 'active' : ''}`}
                    onClick={() => setBitrateKbps(rate)}
                    disabled={isJobActive}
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
                    disabled={isJobActive}
                  >
                    {workers}x
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="toggle-row">
            <span className="toggle-label">Embed cover art &amp; metadata</span>
            <button
              type="button"
              role="switch"
              aria-checked={embedThumbnail}
              className="switch"
              onClick={() => setEmbedThumbnail((v) => !v)}
              disabled={isJobActive}
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="action-row">
            <button
              type="submit"
              className="primary-btn"
              disabled={submitting || isJobActive || songCount < 1 || isOverLimit}
            >
              {submitting ? (
                <>
                  <span className="spinner" /> Starting batch...
                </>
              ) : isJobActive ? (
                <>
                  <span className="spinner" /> Processing batch...
                </>
              ) : (
                'Create MP3 ZIP'
              )}
            </button>

            {isJobActive && (
              <button
                type="button"
                className="cancel-btn large"
                onClick={handleCancelJob}
                disabled={cancelling}
              >
                {cancelling ? 'Cancelling...' : 'Cancel'}
              </button>
            )}
          </div>

          {errorMessage && <div className="error-banner">{errorMessage}</div>}
        </form>

        {job && (
          <div className="results-column">
            {job.zipReady && (
              <section className="zip-banner">
                <div>
                  <h3 className="zip-title">Your ZIP is ready</h3>
                  <p className="zip-meta">
                    {job.doneCount} track{job.doneCount === 1 ? '' : 's'} ·{' '}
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
                    onClick={handleDismissJob}
                  >
                    New
                  </button>
                </div>
              </section>
            )}

            {job.status === 'cancelled' && (
              <section className="cancelled-banner">
                <div>
                  <h3 className="cancelled-title">Batch cancelled</h3>
                  <p className="cancelled-meta">
                    {job.doneCount > 0
                      ? `${job.doneCount} track${job.doneCount === 1 ? '' : 's'} finished before stopping.`
                      : 'Queued downloads were stopped.'}
                  </p>
                </div>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={handleDismissJob}
                >
                  Clear
                </button>
              </section>
            )}

            <section className="card progress-card">
              <div className="progress-header">
                <div className="progress-title-wrap">
                  <h3 className="progress-phase">{job.phase}</h3>
                  <p className="progress-stats">
                    {job.doneCount} ready
                    {job.failedCount > 0 ? ` · ${job.failedCount} failed` : ''}
                    {job.cancelledCount > 0 ? ` · ${job.cancelledCount} cancelled` : ''} ·{' '}
                    {job.total} total · {job.concurrency}x
                  </p>
                </div>
                <div className="progress-right">
                  <span className="progress-percent">{job.overallPercent}%</span>
                  {isJobActive && (
                    <button
                      type="button"
                      className="cancel-btn compact"
                      onClick={handleCancelJob}
                      disabled={cancelling}
                    >
                      {cancelling ? 'Stopping...' : 'Cancel'}
                    </button>
                  )}
                </div>
              </div>

              <div className="bar-track">
                <div
                  className={`bar-fill ${job.status === 'cancelled' ? 'cancelled' : job.status === 'failed' ? 'failed' : ''}`}
                  style={{ width: `${job.overallPercent}%` }}
                />
              </div>

              {job.error && <div className="error-banner">{job.error}</div>}

              <div className="track-list">
                {job.tracks.map((track) => (
                  <article key={track.index} className={`track-item ${track.status}`}>
                    <div className="track-top">
                      <span className="track-index">{String(track.index).padStart(2, '0')}</span>
                      <div className="track-name-wrap">
                        <div className="track-title">{track.title || track.query}</div>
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
          </div>
        )}
      </div>
    </main>
  );
}
