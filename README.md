# YouTube Song Link Generator

A zero-dependency Python 3 CLI tool that reads a list of 1 to 50 song names from a text file and generates clickable YouTube search URLs saved to both `.csv` and `.txt` files.

## Prerequisites

This script uses only the Python 3 standard library (`python3` 3.9+ recommended; no `pip install` needed).

On macOS, if `python3` triggers an `xcode-select` prompt, install Python 3 first via either:
- **Xcode Command Line Tools:**
  ```bash
  xcode-select --install
  ```
- **Official Python installer:** Download macOS Python 3 from https://www.python.org/downloads/

## Input Format

Create a plain text file (for example `songs.txt`) with 1 to 50 songs, one per line. Blank lines and `#` comments are ignored. See `songs.example.txt` for an example.

## Usage

```bash
cd /Users/bishu/Desktop/youtube-song-links
python3 song_links.py --input songs.example.txt
```

This creates:
- `output/youtube_links.csv` — columns: `index,song,search_label,youtube_url`
- `output/youtube_links.txt` — numbered lines with song name, search label, and YouTube search URL

### Options

| Flag | Default | Description |
| --- | --- | --- |
| `-i, --input` | `songs.txt` | Input text file with 1–50 songs |
| `-o, --output-dir` | `output` | Directory for generated `.csv` and `.txt` files |
| `--prefix` | `youtube_links` | Output base filename without extension |
| `--suffix` | `""` | Optional modifier appended to each query (e.g., `"official audio"`) |
| `--deduplicate` | `False` | Remove case-insensitive duplicate songs while preserving order |
| `--urls-only` | `False` | Write only raw URLs (one per line) to the `.txt` file |

### Example with Options

```bash
python3 song_links.py \
  --input songs.example.txt \
  --output-dir output \
  --suffix "official audio" \
  --deduplicate
```

## Running Tests

```bash
python3 -m unittest test_song_links.py -v
```

---

## MP3 Downloader (`download_mp3.mjs` via Arroxy's `yt-dlp-bridge` SDK)

Reads the generated YouTube links from `output/youtube_links.csv` (or a `.txt` link list), resolves each YouTube search URL (`/results?search_query=...`) to its top matching video, and downloads/converts each track to `.mp3` into `output/mp3/` using Arroxy's [`yt-dlp-bridge`](https://github.com/antonio-orionus/Arroxy/tree/main/packages/yt-dlp-bridge) SDK.

### Prerequisites (bash on macOS Apple Silicon)

- **Node.js >= 22.13**
- **`yt-dlp`**, **`ffmpeg`**, and **`ffprobe`** on `PATH`

Run in `bash`:

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.bash_profile
source ~/.bash_profile
brew install node yt-dlp ffmpeg
```

Then install the Node dependency:

```bash
cd /Users/bishu/Desktop/youtube-song-links
npm install
```

### Usage (bash)

You can use the `bash` launcher [run_mp3.sh](run_mp3.sh) (auto-loads Homebrew PATH and runs `npm install` if needed) or invoke `node` directly:

```bash
# Dry run (inspect planned yt-dlp-bridge commands without downloading)
bash run_mp3.sh --dry-run --limit 3

# Download all songs from output/youtube_links.csv into output/mp3/
bash run_mp3.sh
```

### Options

| Flag | Default | Description |
| --- | --- | --- |
| `-i, --input` | `output/youtube_links.csv` | Input `.csv` or `.txt` file containing YouTube URLs |
| `-o, --output-dir` | `output/mp3` | Output directory for downloaded `.mp3` files |
| `-b, --bitrate` | `192` | MP3 bitrate in kbps |
| `-c, --concurrency` | `3` | Parallel downloads at once |
| `-l, --limit` | `all` | Process only the first N links |
| `--delay` | `0` | Delay between `yt-dlp` requests (seconds) |
| `--deduplicate` | `false` | Skip duplicate URLs |
| `--no-thumbnail` | `false` | Skip embedding thumbnail cover art |
| `--dry-run` | `false` | Print planned commands without running downloads |
| `--yt-dlp` | `yt-dlp` | Custom path to `yt-dlp` binary |
| `--ffmpeg` | `ffmpeg` | Custom path to `ffmpeg` binary |

### Running Node Tests

```bash
npm test
```

---

## Web App (Vercel Free Frontend + Free Docker Backend)

Because Vercel Hobby serverless functions have a **60-second max timeout** and do not ship `yt-dlp` / `ffmpeg` binaries for multi-minute MP3 batch conversion + ZIP creation, the web app is split cleanly into two free parts:

1. **Frontend (`web/`) on Vercel (Free Hobby tier)**: Mobile-first React + Vite UI where users paste plain-text songs, watch live per-song progress (link found -> downloading -> converting -> ready), and download the final `.zip`.
2. **Backend (`backend/`) in Docker (Free Tier)**: Node.js HTTP + Server-Sent Events (SSE) API using Arroxy's `yt-dlp-bridge`, `yt-dlp`, `ffmpeg`, and streaming `archiver` ZIP packaging.

### Free Backend Hosting Comparison

| Option | Cost / Card | Pros | Caveats |
| --- | --- | --- | --- |
| **Render Free Web Service** (`render.yaml`) | Free, **no card** | 1-click Docker Blueprint, HTTPS URL, 750 hrs/mo | 512 MB RAM (keep `CONCURRENCY=2`), sleeps after 15 min idle (~50s wake), datacenter IP may need `YTDLP_COOKIES_B64` |
| **Local Mac + Cloudflare Tunnel** (`cloudflared`) | Free, **no card** | Residential IP (avoids YouTube bot checks), uses full Mac CPU/RAM | Only online while your Mac is running |
| **Oracle Cloud Always Free ARM VM** | Free (card check) | 24/7 always-on, up to 4 ARM vCPU / 24 GB RAM | Requires card verification & Linux VPS setup |

### Option A: Deploy Backend for Free on Render + Frontend on Vercel (`bash`)

1. **Push this project to a GitHub repository (`bash`):**
   ```bash
   cd /Users/bishu/Desktop/youtube-song-links
   git init
   git add .
   git commit -m "Add parallel MP3 pipeline, Docker backend, and Vercel web UI"
   git branch -M main
   git remote add origin https://github.com/<YOUR_USERNAME>/<YOUR_REPO>.git
   git push -u origin main
   ```

2. **Deploy the Backend on Render (Free):**
   - Sign in at https://render.com with GitHub (no credit card required).
   - Click **New +** -> **Blueprint** -> select your GitHub repo. Render automatically reads [render.yaml](render.yaml) and builds [backend/Dockerfile](backend/Dockerfile).
   - Wait for the deploy to become **Live**, and copy your backend URL (for example `https://youtube-song-links-backend.onrender.com`).
   - *(Optional, only if YouTube asks for bot verification on Render's cloud IP)*: Export a secondary YouTube account's `cookies.txt` locally and encode it in `bash`:
     ```bash
     base64 -i cookies.txt | tr -d '\n'
     ```
     Add that output in Render -> **Environment** as `YTDLP_COOKIES_B64`.

3. **Deploy the Frontend on Vercel (Free):**
   - Sign in at https://vercel.com with GitHub (or use the Vercel CLI in `bash`):
     ```bash
     cd /Users/bishu/Desktop/youtube-song-links/web
     npm install
     npx vercel login
     npx vercel --prod
     ```
   - In Vercel Project Settings -> **Root Directory**, set `web` (if connecting via GitHub).
   - In Vercel Project Settings -> **Environment Variables**, add:
     - `VITE_API_BASE_URL` = `https://youtube-song-links-backend.onrender.com`
   - Trigger a redeploy (`npx vercel --prod`) so Vite bakes in `VITE_API_BASE_URL`. (You can also paste/change the backend URL directly inside the web app's gear icon on your phone!)

### Option B: Run Backend Locally + Free Cloudflare Quick Tunnel (`bash`)

If Render's cloud IP hits YouTube bot checks, run the backend on your Mac and expose it with a free HTTPS URL:

```bash
# Terminal 1 (bash): start backend
cd /Users/bishu/Desktop/youtube-song-links/backend
npm install
node server.mjs

# Terminal 2 (bash): install & start Cloudflare Quick Tunnel
brew install cloudflared
cloudflared tunnel --url http://localhost:8787
```

Copy the generated `https://*.trycloudflare.com` URL and paste it into the web app's Settings gear icon (or set it as `VITE_API_BASE_URL` in Vercel).
