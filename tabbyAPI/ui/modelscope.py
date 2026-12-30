"""Alibaba ModelScope search, file listing, and snapshot download."""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

MODELSCOPE_OPENAPI = "https://www.modelscope.cn/openapi/v1/models"
MODELSCOPE_FILES = "https://www.modelscope.cn/api/v1/models/{repo}/repo/files"
MODELSCOPE_RESOLVE = "https://www.modelscope.cn/models/{repo}/resolve/{revision}/{path}"
USER_AGENT = "tabbyapi-stack-models"


class ModelScopeError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


def _get_json(url: str, timeout: float = 30) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise ModelScopeError("ModelScope repo not found.", 404) from exc
        raise ModelScopeError(f"ModelScope request failed ({exc.code}).", 502) from exc
    except urllib.error.URLError as exc:
        raise ModelScopeError(f"ModelScope is unreachable: {exc.reason}", 502) from exc
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ModelScopeError("ModelScope returned invalid JSON.", 502) from exc
    return data if isinstance(data, dict) else {}


def search_modelscope(
    query: str,
    *,
    owner: str = "",
    limit: int = 24,
    fetch: Callable[[str], dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    q = str(query or "").strip()
    params = {
        "search": q,
        "sort": "downloads",
        "page_size": str(max(1, min(int(limit), 50))),
        "page_number": "1",
    }
    if owner:
        params["owner"] = owner
    url = MODELSCOPE_OPENAPI + "?" + urllib.parse.urlencode(params)
    payload = (fetch or _get_json)(url)
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    rows = list((data or {}).get("models") or [])
    out = []
    for item in rows:
        repo_id = str(item.get("id") or item.get("Path") or "").strip()
        if not repo_id:
            continue
        tags = [str(tag) for tag in (item.get("tags") or [])]
        out.append(
            {
                "id": repo_id,
                "tags": tags,
                "likes": int(item.get("likes") or item.get("Likes") or 0),
                "downloads": int(item.get("downloads") or item.get("Downloads") or 0),
                "last_modified": str(item.get("last_modified") or item.get("LastUpdatedTime") or ""),
                "pipeline_tag": "",
                "gated": bool(item.get("gated")),
                "private": bool(item.get("private")),
                "source": "modelscope",
            }
        )
    return out


def list_modelscope_files(
    repo_id: str,
    revision: str = "master",
    fetch: Callable[[str], dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    repo = urllib.parse.quote(str(repo_id).strip(), safe="/")
    url = MODELSCOPE_FILES.format(repo=repo) + "?" + urllib.parse.urlencode(
        {"Recursive": "true", "Revision": revision or "master"}
    )
    payload = (fetch or _get_json)(url)
    data = payload.get("Data") if isinstance(payload.get("Data"), dict) else payload.get("data")
    files = list((data or {}).get("Files") or (data or {}).get("files") or [])
    rows = []
    for item in files:
        path = str(item.get("Path") or item.get("path") or item.get("Name") or "").strip()
        if not path:
            continue
        rows.append({"path": path, "size": item.get("Size") or item.get("size")})
    return rows


def download_modelscope_snapshot(
    repo_id: str,
    dest: Path,
    *,
    revision: str = "master",
    progress: Callable[[int, int, str], None] | None = None,
    cancelled: Callable[[], bool] | None = None,
    fetch_files: Callable[[str, str], list[dict[str, Any]]] | None = None,
    allow_paths: list[str] | None = None,
) -> None:
    files = (fetch_files or list_modelscope_files)(repo_id, revision)
    if not files:
        raise ModelScopeError("ModelScope repo has no files.", 404)
    if allow_paths:
        wanted = {str(path).strip() for path in allow_paths if str(path).strip()}
        wanted_names = {Path(path).name for path in wanted}
        files = [
            item
            for item in files
            if str(item.get("path") or "").strip() in wanted
            or Path(str(item.get("path") or "")).name in wanted_names
        ]
        if not files:
            raise ModelScopeError("ModelScope repo has none of the selected files.", 404)
    dest.mkdir(parents=True, exist_ok=True)
    total = 0
    for item in files:
        try:
            total += int(item.get("size") or 0)
        except (TypeError, ValueError):
            pass
    done = 0
    for item in files:
        if cancelled and cancelled():
            raise ModelScopeError("cancelled", 499)
        rel = str(item.get("path") or "").strip()
        if not rel or rel.endswith("/"):
            continue
        target = dest / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        url = MODELSCOPE_RESOLVE.format(
            repo=urllib.parse.quote(str(repo_id).strip(), safe="/"),
            revision=urllib.parse.quote(str(revision or "master"), safe=""),
            path=urllib.parse.quote(rel, safe="/"),
        )
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=120) as resp, target.open("wb") as out:
                while True:
                    if cancelled and cancelled():
                        raise ModelScopeError("cancelled", 499)
                    chunk = resp.read(1024 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                    done += len(chunk)
                    if progress:
                        progress(done, total, rel)
        except urllib.error.HTTPError as exc:
            raise ModelScopeError(f"Could not download {rel} ({exc.code}).", 502) from exc
        except urllib.error.URLError as exc:
            raise ModelScopeError(f"Could not download {rel}: {exc.reason}", 502) from exc
