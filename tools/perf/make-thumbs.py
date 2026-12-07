#!/usr/bin/env python3
"""Build the gallery's derived thumbnails from the untouched originals.

    python tools/perf/make-thumbs.py            # only missing/stale files
    python tools/perf/make-thumbs.py --force    # rebuild everything

Output:
    media/prompt/thumbs/<name>.webp      md, long edge 960, quality 82
    media/prompt/thumbs/sm/<name>.webp   sm, long edge 480, quality 82

Only the top-level `image` of each work in works.js is read. `shots` keep
their originals: the viewer's contact sheet and the detail stage use the full
file. No runtime dependency is added; Pillow is only needed to run this script.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[2]
WORKS = ROOT / "works.js"
OUT = ROOT / "media" / "prompt" / "thumbs"
QUALITY = 82
SIZES = {"md": 960, "sm": 480}


def work_images() -> list[Path]:
    text = WORKS.read_text(encoding="utf-8")
    # top-level entries only: shots have their own "image" lines indented deeper
    paths = re.findall(r'^\s{4}"image":\s*"([^"]+)"', text, flags=re.M)
    seen: list[Path] = []
    for rel in paths:
        p = ROOT / rel
        if p not in seen:
            seen.append(p)
    return seen


def target(src: Path, kind: str) -> Path:
    folder = OUT if kind == "md" else OUT / "sm"
    return folder / (src.stem + ".webp")


def build(src: Path, kind: str, force: bool) -> dict:
    dst = target(src, kind)
    long_edge = SIZES[kind]
    if not force and dst.exists() and dst.stat().st_mtime >= src.stat().st_mtime:
        with Image.open(dst) as im:
            return {"src": str(src.relative_to(ROOT)), "dst": str(dst.relative_to(ROOT)),
                    "width": im.width, "height": im.height, "bytes": dst.stat().st_size, "skipped": True}

    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im)
        if im.mode not in ("RGB", "L"):
            im = im.convert("RGB")
        if im.mode == "L":
            im = im.convert("RGB")
        w, h = im.size
        scale = min(1.0, long_edge / max(w, h))
        nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
        if (nw, nh) != (w, h):
            im = im.resize((nw, nh), Image.Resampling.LANCZOS)
        dst.parent.mkdir(parents=True, exist_ok=True)
        im.save(dst, "WEBP", quality=QUALITY, method=6)
    with Image.open(dst) as im:
        return {"src": str(src.relative_to(ROOT)), "dst": str(dst.relative_to(ROOT)),
                "width": im.width, "height": im.height, "bytes": dst.stat().st_size, "skipped": False}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--json", type=Path, default=ROOT / "tmp" / "perf" / "thumbs.json")
    args = ap.parse_args()

    images = work_images()
    if not images:
        print("no images found in works.js", file=sys.stderr)
        return 1
    rows = []
    added = 0
    for src in images:
        if not src.exists():
            print(f"missing source: {src}", file=sys.stderr)
            return 1
        for kind in ("md", "sm"):
            row = build(src, kind, args.force)
            rows.append(row)
            if not row["skipped"]:
                added += row["bytes"]
            print(f'{kind} {row["width"]:>4}x{row["height"]:<4} {row["bytes"]/1024:7.1f} kB  {row["dst"]}')

    args.json.parent.mkdir(parents=True, exist_ok=True)
    args.json.write_text(json.dumps({"quality": QUALITY, "sizes": SIZES, "files": rows}, indent=2), encoding="utf-8")
    total = sum(r["bytes"] for r in rows)
    print(f"\n{len(rows)} files, {total/1024/1024:.2f} MB total; {added/1024/1024:.2f} MB written this run")
    print(f"manifest: {args.json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())