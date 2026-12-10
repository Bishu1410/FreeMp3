"""Unit tests for song_links.py."""

from __future__ import annotations

import csv
from pathlib import Path
import tempfile
import unittest

import song_links


class TestSongLinks(unittest.TestCase):
    """Test parsing, validation, URL generation, and file output."""

    def test_parse_songs_ignores_blanks_and_comments(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            input_file = Path(tmpdir) / "songs.txt"
            input_file.write_text(
                "# Header comment\n\n  Track One  \n# Mid comment\nTrack Two\n\n",
                encoding="utf-8",
            )
            songs = song_links.parse_songs_file(input_file)
            self.assertEqual(songs, ["Track One", "Track Two"])

    def test_parse_songs_deduplicate_preserves_order(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            input_file = Path(tmpdir) / "songs.txt"
            input_file.write_text(
                "Song A\nsong a\nSong B\nSONG B\nSong C\n",
                encoding="utf-8",
            )
            songs = song_links.parse_songs_file(input_file, deduplicate=True)
            self.assertEqual(songs, ["Song A", "Song B", "Song C"])

    def test_parse_songs_rejects_empty_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            input_file = Path(tmpdir) / "empty.txt"
            input_file.write_text("# Only comments\n\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                song_links.parse_songs_file(input_file)

    def test_parse_songs_rejects_more_than_50_songs(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            input_file = Path(tmpdir) / "too_many.txt"
            lines = [f"Song {i}" for i in range(1, 52)]
            input_file.write_text("\n".join(lines), encoding="utf-8")
            with self.assertRaises(ValueError):
                song_links.parse_songs_file(input_file)

    def test_parse_songs_accepts_50_songs(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            input_file = Path(tmpdir) / "fifty.txt"
            lines = [f"Song {i}" for i in range(1, 51)]
            input_file.write_text("\n".join(lines), encoding="utf-8")
            songs = song_links.parse_songs_file(input_file)
            self.assertEqual(len(songs), 50)

    def test_build_youtube_search_url_encodes_special_characters(self) -> None:
        label, url = song_links.build_youtube_search_url(
            "AC/DC & Friends + Live", suffix="official audio"
        )
        self.assertEqual(label, "YouTube Search: AC/DC & Friends + Live official audio")
        self.assertTrue(url.startswith("https://www.youtube.com/results?search_query="))
        self.assertIn("AC%2FDC+%26+Friends+%2B+Live+official+audio", url)

    def test_main_writes_csv_and_txt_outputs(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            input_file = root / "songs.txt"
            out_dir = root / "out"
            input_file.write_text("Song One\nSong Two\n", encoding="utf-8")

            exit_code = song_links.main(
                ["--input", str(input_file), "--output-dir", str(out_dir)]
            )
            self.assertEqual(exit_code, 0)

            csv_file = out_dir / "youtube_links.csv"
            txt_file = out_dir / "youtube_links.txt"
            self.assertTrue(csv_file.is_file())
            self.assertTrue(txt_file.is_file())

            with csv_file.open("r", encoding="utf-8", newline="") as handle:
                rows = list(csv.reader(handle))
            self.assertEqual(
                rows[0], ["index", "song", "search_label", "youtube_url"]
            )
            self.assertEqual(len(rows), 3)
            self.assertEqual(rows[1][1], "Song One")
            self.assertIn("search_query=Song+One", rows[1][3])

            txt_lines = txt_file.read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(len(txt_lines), 2)
            self.assertIn("1. Song One", txt_lines[0])


if __name__ == "__main__":
    unittest.main()
