#!/usr/bin/env python3
"""Generate clickable YouTube search URLs for a list of 1 to 50 songs."""

from __future__ import annotations

import argparse
import csv
from dataclasses import dataclass
from pathlib import Path
import sys
from typing import Sequence
from urllib.parse import urlencode

MIN_SONGS = 1
MAX_SONGS = 50
YOUTUBE_SEARCH_BASE = "https://www.youtube.com/results"


@dataclass(frozen=True)
class SongLink:
    """Represents a song entry and its generated YouTube search link."""

    index: int
    song: str
    search_label: str
    youtube_url: str


def parse_songs_file(
    input_path: Path,
    *,
    deduplicate: bool = False,
    min_songs: int = MIN_SONGS,
    max_songs: int = MAX_SONGS,
) -> list[str]:
    """Read, clean, and validate song names from a text file.

    Blank lines and lines starting with '#' are ignored.
    """
    if not input_path.exists():
        raise FileNotFoundError(f"Input file not found: {input_path}")
    if not input_path.is_file():
        raise ValueError(f"Input path is not a file: {input_path}")

    raw_lines = input_path.read_text(encoding="utf-8").splitlines()
    songs: list[str] = []
    seen: set[str] = set()

    for line in raw_lines:
        cleaned = line.strip()
        if not cleaned or cleaned.startswith("#"):
            continue

        if deduplicate:
            key = cleaned.casefold()
            if key in seen:
                continue
            seen.add(key)

        songs.append(cleaned)

    count = len(songs)
    if count < min_songs:
        raise ValueError(
            f"Expected at least {min_songs} song(s), found {count} in {input_path}."
        )
    if count > max_songs:
        raise ValueError(
            f"Expected at most {max_songs} songs, found {count} in {input_path}."
        )

    return songs


def build_youtube_search_url(song: str, suffix: str = "") -> tuple[str, str]:
    """Build a URL-encoded YouTube search URL and human-readable search label."""
    query = f"{song} {suffix}".strip() if suffix.strip() else song
    encoded = urlencode({"search_query": query})
    return f"YouTube Search: {query}", f"{YOUTUBE_SEARCH_BASE}?{encoded}"


def generate_song_links(songs: Sequence[str], suffix: str = "") -> list[SongLink]:
    """Generate SongLink records for a validated sequence of song names."""
    results: list[SongLink] = []
    for idx, song in enumerate(songs, start=1):
        search_label, youtube_url = build_youtube_search_url(song, suffix=suffix)
        results.append(
            SongLink(
                index=idx,
                song=song,
                search_label=search_label,
                youtube_url=youtube_url,
            )
        )
    return results


def write_csv_output(records: Sequence[SongLink], csv_path: Path) -> None:
    """Write song links to a UTF-8 CSV file."""
    csv_path.parent.mkdir(parents=True, exist_ok=True)
    with csv_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["youtube_url"])
        for item in records:
            writer.writerow([item.youtube_url])


def write_txt_output(
    records: Sequence[SongLink],
    txt_path: Path,
    *,
    urls_only: bool = False,
) -> None:
    """Write song links to a UTF-8 text file."""
    txt_path.parent.mkdir(parents=True, exist_ok=True)
    if urls_only:
        lines = [item.youtube_url for item in records]
    else:
        lines = [
            f"{item.index}. {item.song} | {item.search_label} | {item.youtube_url}"
            for item in records
        ]
    txt_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def build_arg_parser() -> argparse.ArgumentParser:
    """Create the CLI argument parser."""
    parser = argparse.ArgumentParser(
        description=(
            "Read 1 to 50 song names from a text file and generate CSV and TXT "
            "files containing clickable YouTube search URLs."
        )
    )
    parser.add_argument(
        "-i",
        "--input",
        type=Path,
        default=Path("songs.txt"),
        help="Path to input text file with one song per line (default: songs.txt).",
    )
    parser.add_argument(
        "-o",
        "--output-dir",
        type=Path,
        default=Path("output"),
        help="Directory where CSV and TXT output files will be written (default: output).",
    )
    parser.add_argument(
        "--prefix",
        default="youtube_links",
        help="Base filename for output files without extension (default: youtube_links).",
    )
    parser.add_argument(
        "--suffix",
        default="",
        help="Optional search modifier appended to each song query (e.g. 'official audio').",
    )
    parser.add_argument(
        "--deduplicate",
        action="store_true",
        help="Remove case-insensitive duplicate song entries while preserving order.",
    )
    parser.add_argument(
        "--urls-only",
        action="store_true",
        help="Write only raw YouTube URLs (one per line) to the TXT output file.",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entry point."""
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    try:
        songs = parse_songs_file(args.input, deduplicate=args.deduplicate)
    except (FileNotFoundError, ValueError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    records = generate_song_links(songs, suffix=args.suffix)
    csv_path = args.output_dir / f"{args.prefix}.csv"
    txt_path = args.output_dir / f"{args.prefix}.txt"

    write_csv_output(records, csv_path)
    write_txt_output(records, txt_path, urls_only=args.urls_only)

    print(f"Processed {len(records)} song(s).")
    print(f"CSV saved to: {csv_path.resolve()}")
    print(f"TXT saved to: {txt_path.resolve()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
