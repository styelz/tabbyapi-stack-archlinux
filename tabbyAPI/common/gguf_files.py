"""GGUF shard names, completeness, and Hub file locations."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Iterable

GGUF_SHARD_RE = re.compile(
    r"^(?P<stem>.+)-(?P<index>\d{5})-of-(?P<total>\d{5})\.gguf$",
    re.IGNORECASE,
)
HF_FILE_URL = "https://huggingface.co/{repo}/resolve/{revision}/{path}"
MODELSCOPE_FILE_URL = "https://www.modelscope.cn/models/{repo}/resolve/{revision}/{path}"


def is_mmproj_name(name: str) -> bool:
    return "mmproj" in str(name or "").lower()


def parse_gguf_shard(name: str) -> tuple[str, int, int] | None:
    match = GGUF_SHARD_RE.match(Path(str(name or "")).name)
    if not match:
        return None
    return match.group("stem"), int(match.group("index")), int(match.group("total"))


def gguf_file_rows(
    files: Iterable[dict[str, Any]],
    *,
    repo_id: str = "",
    revision: str = "main",
    source: str = "hf",
) -> list[dict[str, Any]]:
    """Normalize Hub file rows and attach a public download URL."""
    rows: list[dict[str, Any]] = []
    rev = str(revision or "main").strip() or "main"
    repo = str(repo_id or "").strip()
    url_tmpl = MODELSCOPE_FILE_URL if source == "modelscope" else HF_FILE_URL
    for item in files:
        path = str(item.get("path") or item.get("name") or "").strip()
        if not path or path.endswith("/"):
            continue
        size = item.get("size_bytes")
        if size is None:
            size = item.get("size")
        try:
            size_bytes = int(size) if size is not None else None
        except (TypeError, ValueError):
            size_bytes = None
        shard = parse_gguf_shard(path)
        row = {
            "path": path,
            "name": Path(path).name,
            "size_bytes": size_bytes,
            "gguf": path.lower().endswith(".gguf"),
            "mmproj": is_mmproj_name(path),
            "shard_index": shard[1] if shard else None,
            "shard_total": shard[2] if shard else None,
            "shard_stem": shard[0] if shard else None,
            "url": url_tmpl.format(repo=repo, revision=rev, path=path) if repo else "",
        }
        rows.append(row)
    rows.sort(key=lambda row: (not row["gguf"], row["path"].lower()))
    return rows


def missing_gguf_shards(names: Iterable[str]) -> list[str]:
    """Return expected shard filenames that are not in `names`."""
    present: dict[tuple[str, int], set[int]] = {}
    originals: dict[tuple[str, int, int], str] = {}
    for raw in names:
        parsed = parse_gguf_shard(raw)
        if not parsed:
            continue
        stem, index, total = parsed
        key = (stem.lower(), total)
        present.setdefault(key, set()).add(index)
        originals[(stem.lower(), total, index)] = Path(str(raw)).name
    missing: list[str] = []
    for (stem, total), seen in present.items():
        width = 5
        sample = next(iter(originals[(stem, total, idx)] for idx in seen), "")
        parsed = parse_gguf_shard(sample)
        stem_text = parsed[0] if parsed else stem
        for index in range(1, total + 1):
            if index not in seen:
                missing.append(f"{stem_text}-{index:0{width}d}-of-{total:0{width}d}.gguf")
    return missing


def folder_gguf_report(folder: Path) -> dict[str, Any]:
    """Local folder completeness for split GGUF weights."""
    files = []
    if folder.is_dir():
        files = [path for path in folder.glob("*.gguf") if path.is_file()]
    names = [path.name for path in files]
    missing = missing_gguf_shards(names)
    weights = [path for path in files if not is_mmproj_name(path.name)]
    return {
        "files": names,
        "weight_files": [path.name for path in weights],
        "missing_shards": missing,
        "complete": bool(weights) and not missing,
        "split": any(parse_gguf_shard(name) for name in names),
    }


def incomplete_gguf_message(folder: Path, missing: list[str] | None = None) -> str:
    report = folder_gguf_report(folder)
    gaps = missing if missing is not None else list(report["missing_shards"])
    if not gaps:
        return ""
    shown = ", ".join(gaps[:4])
    extra = f" (+{len(gaps) - 4} more)" if len(gaps) > 4 else ""
    return (
        f"{folder.name} is a split GGUF and is missing {shown}{extra}. "
        "Download every shard into the same folder before loading."
    )
