#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Ensure Homebrew binaries are on PATH in bash on Apple Silicon or Intel Macs.
if [[ -x /opt/homebrew/bin/brew ]]; then
  eval "$(/opt/homebrew/bin/brew shellenv)"
elif [[ -x /usr/local/bin/brew ]]; then
  eval "$(/usr/local/bin/brew shellenv)"
fi

missing_tools=()
for cmd in node npm yt-dlp ffmpeg ffprobe; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    missing_tools+=("$cmd")
  fi
done

if [[ ${#missing_tools[@]} -gt 0 ]]; then
  echo "Missing required tools: ${missing_tools[*]}" >&2
  echo "Run these bash commands to install them on macOS:" >&2
  echo '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"' >&2
  echo '  echo '\''eval "$(/opt/homebrew/bin/brew shellenv)"'\'' >> ~/.bash_profile' >&2
  echo '  source ~/.bash_profile' >&2
  echo '  brew install node yt-dlp ffmpeg' >&2
  exit 1
fi

if [[ ! -d "$SCRIPT_DIR/node_modules/yt-dlp-bridge" ]]; then
  echo "Installing yt-dlp-bridge SDK..."
  npm install
fi

exec node "$SCRIPT_DIR/download_mp3.mjs" "$@"
