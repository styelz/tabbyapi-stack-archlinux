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


def first_gguf_shard_path(path: Path) -> Path:
    """llama.cpp must open shard 00001; later splits are often the largest file."""
    parsed = parse_gguf_shard(path.name)
    if not parsed:
        return path
    stem, _index, total = parsed
    candidate = path.with_name(f"{stem}-00001-of-{total:05d}.gguf")
    if candidate.is_file():
        return candidate
    if path.parent.is_dir():
        for sibling in path.parent.glob("*.gguf"):
            other = parse_gguf_shard(sibling.name)
            if (
                other
                and other[0].lower() == stem.lower()
                and other[1] == 1
                and other[2] == total
            ):
                return sibling
    return path


def resolve_mmproj_file(model_path: Path | str, mmproj: str | Path | None) -> str:
    """Turn a profile mmproj filename into a path beside the GGUF."""
    raw = str(mmproj or "").strip()
    if not raw:
        return ""
    given = Path(raw)
    if given.is_file():
        return str(given.resolve())
    parent = Path(model_path)
    folder = parent.parent if parent.is_file() or parent.suffix.lower() == ".gguf" else parent
    beside = folder / given.name
    if beside.is_file():
        return str(beside.resolve())
    return raw


def _gguf_group_size(members: Iterable[Path]) -> int:
    total = 0
    for item in members:
        try:
            if item.is_file():
                total += int(item.stat().st_size)
        except OSError:
            continue
    return total


def select_local_gguf_weight(files: Iterable[Path], hint: str = "") -> Path | None:
    """Pick one weight file from a folder, preferring the first split shard."""
    pool = [Path(item) for item in files if Path(item).suffix.lower() == ".gguf"]
    weights = [item for item in pool if not is_mmproj_name(item.name)] or pool
    if not weights:
        return None
    groups: dict[str, list[Path]] = {}
    for item in weights:
        parsed = parse_gguf_shard(item.name)
        key = parsed[0].lower() if parsed else item.name.lower()
        groups.setdefault(key, []).append(item)
    hint_name = Path(str(hint or "")).name.lower()
    hint_stem = Path(hint_name).stem.lower() if hint_name else ""
    chosen: list[Path] | None = None
    if hint_name:
        for members in groups.values():
            if any(
                item.name.lower() == hint_name or item.stem.lower() == hint_stem
                for item in members
            ):
                chosen = members
                break
    if chosen is None:
        chosen = max(groups.values(), key=_gguf_group_size)
    for item in chosen:
        parsed = parse_gguf_shard(item.name)
        if parsed and parsed[1] == 1:
            return item
    picked = max(chosen, key=lambda item: item.stat().st_size if item.is_file() else 0)
    return first_gguf_shard_path(picked)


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


QUANT_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9])(IQ\d(?:_[A-Z0-9]+)?|Q\d(?:_[0-9KMSL]+)*|BF16|F16|F32)(?![A-Za-z0-9])",
    re.IGNORECASE,
)
PREFERRED_GGUF_QUANTS = (
    "Q4_K_M",
    "Q4_K_S",
    "Q5_K_M",
    "Q4_0",
    "Q5_K_S",
    "Q6_K",
    "IQ4_XS",
    "Q3_K_M",
    "Q8_0",
    "Q2_K",
)


def gguf_quant_token(name: str) -> str:
    """Return the quant tag in a GGUF filename or repo id, if any."""
    text = Path(str(name or "")).name
    shard = parse_gguf_shard(text)
    stem = shard[0] if shard else Path(text).stem
    matches = QUANT_TOKEN_RE.findall(stem.replace("-", "_"))
    if not matches:
        matches = QUANT_TOKEN_RE.findall(str(name or "").replace("-", "_"))
    return matches[-1].upper() if matches else ""


def _gguf_group_key(path: str) -> str:
    name = Path(str(path or "")).name
    shard = parse_gguf_shard(name)
    stem = shard[0] if shard else Path(name).stem
    return stem.lower()


def _file_path_size(item: dict[str, Any] | str) -> tuple[str, int | None]:
    if isinstance(item, str):
        return item, None
    path = str(item.get("path") or item.get("name") or "").strip()
    size = item.get("size_bytes")
    if size is None:
        size = item.get("size")
    try:
        size_bytes = int(size) if size is not None else None
    except (TypeError, ValueError):
        size_bytes = None
    return path, size_bytes


def select_gguf_download_paths(
    files: Iterable[dict[str, Any] | str],
    *,
    hint: str = "",
    requested: Iterable[str] | None = None,
) -> list[str]:
    """Pick one GGUF weight set plus sidecars. Multi-quant repos otherwise fill the disk."""
    rows: list[tuple[str, int | None]] = []
    for item in files:
        path, size = _file_path_size(item)
        if path and not path.endswith("/"):
            rows.append((path, size))
    if not rows:
        return []
    gguf_rows = [(path, size) for path, size in rows if path.lower().endswith(".gguf")]
    if not gguf_rows:
        return [path for path, _size in rows]
    others = [path for path, _size in rows if not path.lower().endswith(".gguf")]
    mmproj = [path for path, _size in gguf_rows if is_mmproj_name(path)]
    weights = [(path, size) for path, size in gguf_rows if not is_mmproj_name(path)]
    groups: dict[str, list[tuple[str, int | None]]] = {}
    for path, size in weights:
        groups.setdefault(_gguf_group_key(path), []).append((path, size))
    if not groups:
        return others + mmproj

    wanted = [str(name).strip() for name in (requested or []) if str(name).strip()]
    chosen_key = ""
    if wanted:
        wanted_names = {Path(name).name.lower() for name in wanted}
        wanted_paths = {name.lower() for name in wanted}
        for key, members in groups.items():
            if any(
                path.lower() in wanted_paths or Path(path).name.lower() in wanted_names
                for path, _size in members
            ):
                chosen_key = key
                break
    if not chosen_key:
        hint_quant = gguf_quant_token(hint)
        if hint_quant:
            for key, members in groups.items():
                token = gguf_quant_token(members[0][0])
                if token == hint_quant:
                    chosen_key = key
                    break
    if not chosen_key:
        by_quant = {
            gguf_quant_token(members[0][0]): key for key, members in groups.items()
        }
        for quant in PREFERRED_GGUF_QUANTS:
            if quant in by_quant:
                chosen_key = by_quant[quant]
                break
    if not chosen_key:
        def group_size(members: list[tuple[str, int | None]]) -> int:
            total = 0
            known = False
            for _path, size in members:
                if size is not None:
                    known = True
                    total += size
            return total if known else 0

        chosen_key = min(groups, key=lambda key: (group_size(groups[key]) or 10**18, key))

    chosen = [path for path, _size in groups[chosen_key]]
    chosen.sort()
    return others + mmproj + chosen


def gguf_download_size_bytes(
    files: Iterable[dict[str, Any] | str],
    selected: Iterable[str],
) -> int | None:
    wanted = {str(path) for path in selected}
    total = 0
    known = False
    for item in files:
        path, size = _file_path_size(item)
        if path not in wanted or size is None:
            continue
        known = True
        total += size
    return total if known else None
