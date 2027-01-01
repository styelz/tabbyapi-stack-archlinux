"""Administrator model library: local weights, catalog picks, Hugging Face search."""

from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

TABBY_ROOT = Path(__file__).resolve().parents[1]
CATALOG_PATH = TABBY_ROOT / "deploy" / "arch" / "models.json"
PROFILES_DIR = TABBY_ROOT / "model_profiles"
MODELS_DIR = TABBY_ROOT / "models"
JOB_PATH = PROFILES_DIR / "download_job.json"
FETCH_MODELS_PATH = TABBY_ROOT / "deploy" / "arch" / "fetch_models.py"

DISK_HEADROOM_BYTES = 2 * 1024 * 1024 * 1024
MAX_SEQ_CAP = 32768
SEARCH_LIMIT = 40
REVISION_SIZE_CAP = 10
BUSY_STATUSES = frozenset({"queued", "running", "cancelling"})
TERMINAL_STATUSES = frozenset({"done", "error", "cancelled"})
# Finished banners stay on the Models page until this TTL; after that the API
# omits the job so a leftover download_job.json cannot stick around all day.
JOB_DONE_TTL_SEC = 90
HF_URL_RE = re.compile(
    r"(?:https?://)?(?:www\.)?huggingface\.co/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)",
    re.IGNORECASE,
)
MODELSCOPE_URL_RE = re.compile(
    r"(?:https?://)?(?:www\.)?modelscope\.cn/(?:models/)?([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)",
    re.IGNORECASE,
)
SEARCH_SOURCES = frozenset({"hf", "alibaba", "modelscope"})
REPO_ID_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
QUANT_REV_RE = re.compile(r"(bpw|exl\d|exllama)", re.IGNORECASE)
ALIAS_RE = re.compile(r"^[a-z][a-z0-9](?:[a-z0-9.-]{0,30}[a-z0-9])?$")
SHIPPED_PROFILE_ALIASES = frozenset(
    {"qwen", "qwen35", "qwen36", "gemma", "gemma26", "glm"}
)
RESERVED_ALIASES = frozenset(
    {
        "comfy",
        "flux",
        "image",
        "comfyui",
        "llm",
        "llama",
        "llamacpp",
        "gguf",
        "help",
        "restart",
        "list",
        "models",
        "generate",
        "embed",
        "qwen-image",
        "audio",
        "video",
        "sfx",
        "music",
        "wan",
        "settings_model",
    }
)
FORMAT_NEEDLES = {
    "exl3": ("exl3", "exllamav3"),
    "exl2": ("exl2", "exllamav2"),
    "gguf": ("gguf",),
}
COMFY_KINDS = frozenset({"image", "audio", "video"})
COMFY_REQUIRED_REASON = "Required for image generation on this stack"
ALL_EXL_NEEDLES = FORMAT_NEEDLES["exl3"] + FORMAT_NEEDLES["exl2"]

_JOB_LOCK = threading.Lock()
_CANCEL = threading.Event()
_THREAD: threading.Thread | None = None
_ACTIVE_PATHS: "ModelPaths | None" = None
_FETCH_MOD = None


class ModelsError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class DownloadCancelled(Exception):
    """Raised from tqdm when the administrator cancels a download."""


@dataclass
class ModelPaths:
    root: Path = TABBY_ROOT
    models_dir: Path = MODELS_DIR
    profiles_dir: Path = PROFILES_DIR
    catalog_path: Path = CATALOG_PATH
    job_path: Path = JOB_PATH
    comfy_dir: Path | None = None

    def resolved_comfy(self) -> Path:
        if self.comfy_dir is not None:
            return Path(self.comfy_dir)
        from common.gpu_mode import COMFY_DIR

        return Path(COMFY_DIR)


def default_paths() -> ModelPaths:
    return ModelPaths()


def fetch_models_mod():
    global _FETCH_MOD
    if _FETCH_MOD is None:
        spec = importlib.util.spec_from_file_location("tabby_fetch_models", FETCH_MODELS_PATH)
        if spec is None or spec.loader is None:
            raise ModelsError("fetch_models.py is missing", 500)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _FETCH_MOD = mod
    return _FETCH_MOD


def hf_token() -> str | None:
    token = os.environ.get("HF_TOKEN") or os.environ.get("HUGGING_FACE_HUB_TOKEN")
    token = (token or "").strip()
    return token or None


def iso_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def path_size(path: Path) -> int:
    if not path.exists():
        return 0
    if path.is_file():
        try:
            return int(path.stat().st_size)
        except OSError:
            return 0
    total = 0
    try:
        for child in path.rglob("*"):
            if child.is_file():
                try:
                    total += int(child.stat().st_size)
                except OSError:
                    continue
    except OSError:
        return total
    return total


def library_size(path: Path) -> int:
    """On-disk size for the library, including leftover quants and partial files."""
    return path_size(path)


def folder_has_payload(folder: Path) -> bool:
    """True when a models folder still holds files worth listing or deleting."""
    if not folder.is_dir():
        return False
    try:
        for child in folder.rglob("*"):
            if child.is_file():
                return True
    except OSError:
        return False
    return False


def folder_has_finished_weights(folder: Path) -> bool:
    """True when the folder already has a loadable weight set."""
    root = Path(folder)
    if not root.is_dir():
        return False
    gguf_files = list(root.glob("*.gguf"))
    if gguf_files:
        from common.gguf_files import folder_gguf_report

        return bool(folder_gguf_report(root).get("complete"))
    if not (root / "config.json").is_file():
        return False
    fm = fetch_models_mod()
    shards = fm.shards_complete(root)
    if shards is False:
        return False
    return any(root.glob("*.safetensors")) or any(root.glob("model*.safetensors"))


def cleanup_finished_download(dest: Path) -> None:
    """Drop Hub cache leftovers after a download has usable weights."""
    root = Path(dest)
    if not root.is_dir():
        return
    if not folder_has_finished_weights(root):
        return
    for pattern in ("*.incomplete", "*.part"):
        try:
            leftovers = list(root.rglob(pattern))
        except OSError:
            leftovers = []
        for path in leftovers:
            try:
                path.unlink()
            except OSError:
                continue
    cache = root / ".cache"
    if cache.exists():
        shutil.rmtree(cache, ignore_errors=True)


def sweep_download_leftovers(paths: ModelPaths | None = None) -> None:
    """Clean finished folders and empty leftovers when no download is running."""
    p = paths or default_paths()
    job = read_job(p)
    if job_is_busy(job):
        return
    if not p.models_dir.is_dir():
        return
    try:
        children = list(p.models_dir.iterdir())
    except OSError:
        return
    for child in children:
        if not child.is_dir():
            continue
        if not folder_has_payload(child):
            try:
                child.rmdir()
            except OSError:
                shutil.rmtree(child, ignore_errors=True)
            continue
        if folder_has_finished_weights(child):
            cleanup_finished_download(child)


def _weights_folder(model_name: str, models_dir: Path) -> str:
    from select_model import profile_model_folder

    raw = str(model_name or "").strip()
    if not raw:
        return ""
    return str(profile_model_folder(raw, models_dir=models_dir) or raw)


def disk_usage_for(path: Path) -> dict[str, int]:
    target = path if path.exists() else path.parent
    try:
        usage = shutil.disk_usage(target)
    except OSError:
        return {"free_bytes": 0, "total_bytes": 0, "used_bytes": 0}
    return {
        "free_bytes": int(usage.free),
        "total_bytes": int(usage.total),
        "used_bytes": int(usage.used),
    }


def sanitize_folder_name(raw: str) -> str:
    name = str(raw or "").strip()
    if not name or name in (".", "..") or any(ch in name for ch in "/\\\0"):
        raise ModelsError(f"Invalid folder name: {raw!r}")
    cleaned = []
    prev_dash = False
    for ch in name:
        if ch.isalnum() or ch in "._-":
            cleaned.append(ch)
            prev_dash = ch == "-"
        elif not prev_dash:
            cleaned.append("-")
            prev_dash = True
    out = "".join(cleaned).strip(".-")
    if not out or out in (".", ".."):
        raise ModelsError(f"Invalid folder name: {raw!r}")
    return out[:180]


MIN_SEQ_LEN = 256
# 512k is the longest Q4 cache that can still load beside 4 bpw 9B weights on 12 GB.
MAX_SEQ_LEN = 524288
CONTEXT_LEN_CHOICES = list(range(8192, MAX_SEQ_LEN + 1, 8192))


def _context_len_choices() -> list[int]:
    return list(CONTEXT_LEN_CHOICES)


def _reset_profile_map_cache() -> None:
    from common.phrase_switch import reset_profile_map_cache

    reset_profile_map_cache()


def optional_seq_len(raw: Any) -> int | None:
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    return value if value >= MIN_SEQ_LEN else None


def parse_seq_len(raw: Any) -> int:
    value = optional_seq_len(raw)
    if value is None:
        raise ModelsError("Context must be a number of at least 256 tokens")
    if value > MAX_SEQ_LEN:
        raise ModelsError(f"Context cannot exceed {MAX_SEQ_LEN} tokens")
    if value % 256:
        raise ModelsError("Context must be a multiple of 256")
    return value


def parse_vision(raw: Any) -> bool:
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (int, float)) and raw in (0, 1):
        return bool(int(raw))
    text = str(raw or "").strip().lower()
    if text in {"1", "true", "on", "yes", "enable", "enabled"}:
        return True
    if text in {"0", "false", "off", "no", "disable", "disabled"}:
        return False
    raise ModelsError("Vision must be on or off")


def parse_safe_mode(raw: Any) -> bool:
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (int, float)) and raw in (0, 1):
        return bool(int(raw))
    text = str(raw or "").strip().lower()
    if text in {"1", "true", "on", "yes", "enable", "enabled"}:
        return True
    if text in {"0", "false", "off", "no", "disable", "disabled"}:
        return False
    raise ModelsError("Safe Mode must be on or off")


def normalize_alias(raw: str) -> str:
    alias = str(raw or "").strip().lower()
    if alias.endswith(".yml"):
        alias = alias[:-4]
    if not ALIAS_RE.fullmatch(alias) or "--" in alias or ".." in alias:
        raise ModelsError(
            "Short name must be 2–32 characters: start with a letter, then letters, "
            "digits, or hyphens."
        )
    if alias in RESERVED_ALIASES:
        raise ModelsError(f"{alias} is reserved. Pick another short name.")
    return alias


def optional_alias(raw: Any) -> str | None:
    text = str(raw or "").strip()
    if not text:
        return None
    return normalize_alias(text)


def optional_pretty(raw: Any) -> str | None:
    text = " ".join(str(raw or "").split())
    if not text:
        return None
    return text[:80]


def _pretty_label(*parts: str) -> str:
    from common.model_labels import pretty_model_label

    return pretty_model_label(*parts)


def is_shipped_alias(alias: str) -> bool:
    return str(alias or "").strip().lower() in SHIPPED_PROFILE_ALIASES


def names_local_path(profiles_dir: Path) -> Path:
    from common.model_labels import NAMES_LOCAL

    return Path(profiles_dir) / NAMES_LOCAL


def load_name_overrides(profiles_dir: Path) -> dict[str, dict]:
    from common.model_labels import load_name_overrides as _load

    return _load(profiles_dir)


def save_name_overrides(profiles_dir: Path, data: dict[str, dict]) -> None:
    path = names_local_path(profiles_dir)
    cleaned: dict[str, dict] = {}
    for key, value in (data or {}).items():
        stem = str(key or "").strip().lower()
        if not stem or not isinstance(value, dict):
            continue
        pretty = str(value.get("pretty") or "").strip()
        if pretty:
            cleaned[stem] = {"pretty": pretty[:80]}
    if not cleaned:
        path.unlink(missing_ok=True)
        return
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(cleaned, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def set_name_override(profiles_dir: Path, alias: str, pretty: str | None) -> None:
    key = str(alias or "").strip().lower()
    if not key:
        return
    data = load_name_overrides(profiles_dir)
    text = optional_pretty(pretty)
    if text:
        data[key] = {"pretty": text}
    else:
        data.pop(key, None)
    save_name_overrides(profiles_dir, data)


def move_name_override(profiles_dir: Path, old: str, new: str) -> None:
    src = str(old or "").strip().lower()
    dest = str(new or "").strip().lower()
    if not src or src == dest:
        return
    data = load_name_overrides(profiles_dir)
    rec = data.pop(src, None)
    if rec and dest:
        data[dest] = rec
    save_name_overrides(profiles_dir, data)


def is_local_profile(alias: str, data: dict | None = None) -> bool:
    if isinstance(data, dict) and data.get("local"):
        return True
    return str(alias or "").strip().lower().startswith("hf-")


def hf_folder_name(repo_id: str, revision: str | None) -> str:
    name = sanitize_folder_name(str(repo_id).rsplit("/", 1)[-1])
    rev = str(revision or "").strip()
    if rev and rev.lower() not in ("main", "master"):
        name = f"{name}-{sanitize_folder_name(rev)}"
    return name


def parse_repo_id(raw: str) -> str | None:
    text = str(raw or "").strip()
    if not text:
        return None
    match = HF_URL_RE.search(text)
    if match:
        return match.group(1)
    match = MODELSCOPE_URL_RE.search(text)
    if match:
        return match.group(1)
    trimmed = text.strip().strip("/")
    if trimmed.lower().startswith("huggingface.co/"):
        trimmed = trimmed.split("/", 1)[1]
    if trimmed.lower().startswith("modelscope.cn/"):
        trimmed = trimmed.split("/", 1)[1]
        if trimmed.lower().startswith("models/"):
            trimmed = trimmed.split("/", 1)[1]
    if REPO_ID_RE.match(trimmed):
        return trimmed
    return None


def _tag_blob(repo_id: str, tags: list[str] | tuple[str, ...] | None) -> str:
    parts = [str(repo_id or "")]
    parts.extend(str(tag) for tag in (tags or []))
    return " ".join(parts).lower()


def matches_format(repo_id: str, tags: list[str] | None, fmt: str) -> bool:
    needles = FORMAT_NEEDLES.get((fmt or "exl3").lower()) or FORMAT_NEEDLES["exl3"]
    blob = _tag_blob(repo_id, tags)
    return any(needle in blob for needle in needles)


def is_gguf_only(repo_id: str, tags: list[str] | None) -> bool:
    blob = _tag_blob(repo_id, tags)
    has_gguf = "gguf" in blob
    has_exl = any(needle in blob for needle in ALL_EXL_NEEDLES)
    return has_gguf and not has_exl


def is_exllama_compatible(repo_id: str, tags: list[str] | None) -> bool:
    blob = _tag_blob(repo_id, tags)
    if is_gguf_only(repo_id, tags):
        return False
    return any(needle in blob for needle in ALL_EXL_NEEDLES)


def is_gguf_compatible(repo_id: str, tags: list[str] | None) -> bool:
    return is_gguf_only(repo_id, tags) or "gguf" in _tag_blob(repo_id, tags)


def normalize_format(fmt: str | None) -> str:
    value = str(fmt or "exl3").strip().lower()
    return value if value in FORMAT_NEEDLES else "exl3"


def load_catalog(path: Path | None = None) -> dict:
    target = path or CATALOG_PATH
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _loaded_match_key(loaded: str | None) -> str:
    raw = str(loaded or "").strip()
    if not raw:
        return ""
    path = Path(raw)
    if path.suffix.lower() == ".gguf":
        parent = path.parent.name
        return (parent or path.name).lower()
    if "/" in raw or "\\" in raw:
        return path.name.lower()
    return raw.lower()


def _llama_loaded_folder(paths: ModelPaths | None = None) -> str | None:
    """models/ folder currently served by llama.cpp, if that process is up."""
    try:
        from common.llama_runtime import llama_up, read_llama_runtime
    except Exception:
        return None
    try:
        if not llama_up():
            return None
    except Exception:
        return None
    try:
        runtime = read_llama_runtime() or {}
    except Exception:
        runtime = {}
    models_dir = paths.models_dir if paths is not None else MODELS_DIR
    model = str(runtime.get("model") or "").strip()
    if model:
        path = Path(model)
        try:
            rel = path.resolve().relative_to(models_dir.resolve())
            if rel.parts:
                return rel.parts[0]
        except (OSError, ValueError):
            pass
        if path.suffix.lower() == ".gguf" and path.parent.name:
            return path.parent.name
        if path.name:
            return path.name
    profile = str(runtime.get("profile") or "").strip()
    if profile:
        try:
            from select_model import folder_for_choice

            folder = folder_for_choice(profile, models_dir=models_dir)
            if folder:
                return folder
        except Exception:
            pass
    return None


def _loaded_folder() -> str | None:
    # The public UI runs in the sidecar, where loaded_tabby_name() is the
    # llama.cpp dummy id (gpt-4o) rather than the models/ folder.
    llama_folder = _llama_loaded_folder()
    if llama_folder:
        return llama_folder
    try:
        from images.jobs import loaded_tabby_name

        name = loaded_tabby_name()
        if name:
            return str(name)
    except Exception:
        pass
    return None


def read_job(paths: ModelPaths | None = None) -> dict | None:
    target = (paths or default_paths()).job_path
    if not target.is_file():
        return None
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return data if isinstance(data, dict) else None


def write_job(data: dict, paths: ModelPaths | None = None) -> dict:
    target = (paths or default_paths()).job_path
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = dict(data)
    payload["updated_at"] = iso_now()
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    tmp.replace(target)
    return payload


def patch_job(paths: ModelPaths | None = None, **fields: Any) -> dict | None:
    with _JOB_LOCK:
        current = read_job(paths) or {}
        if not current:
            return None
        current.update(fields)
        return write_job(current, paths)


def job_is_busy(job: dict | None) -> bool:
    return bool(job) and str(job.get("status") or "") in BUSY_STATUSES


def parse_job_time(job: dict | None) -> datetime | None:
    if not job:
        return None
    raw = str(job.get("updated_at") or job.get("started_at") or "").strip()
    if not raw:
        return None
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        when = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return when.astimezone(timezone.utc)


def job_is_visible(job: dict | None, now: datetime | None = None) -> bool:
    if not job:
        return False
    if job_is_busy(job):
        return True
    if str(job.get("status") or "") not in TERMINAL_STATUSES:
        return True
    when = parse_job_time(job)
    if when is None:
        return False
    clock = now or datetime.now(timezone.utc)
    if clock.tzinfo is None:
        clock = clock.replace(tzinfo=timezone.utc)
    return (clock - when).total_seconds() < JOB_DONE_TTL_SEC


def public_job(job: dict | None, now: datetime | None = None) -> dict | None:
    return job if job_is_visible(job, now) else None


def recover_stale_job(paths: ModelPaths | None = None) -> dict | None:
    """Mark a running job as interrupted if this process is no longer downloading it."""
    job = read_job(paths)
    if not job_is_busy(job):
        return job
    alive = _THREAD is not None and _THREAD.is_alive()
    if alive:
        return job
    job["status"] = "error"
    job["error"] = (
        "Download interrupted (API restarted). Partial files were kept; you can try again."
    )
    job["message"] = job["error"]
    return write_job(job, paths)


def _hf_http_error_message(exc: BaseException) -> tuple[str, int, bool]:
    text = str(exc)
    status = getattr(exc, "status_code", None) or getattr(
        getattr(exc, "response", None), "status_code", None
    )
    try:
        status = int(status) if status is not None else None
    except (TypeError, ValueError):
        status = None
    gated = status in (401, 403) or "401" in text or "403" in text or "gated" in text.lower()
    if gated:
        return (
            "This repo is gated. Set a Hugging Face token in Settings.",
            403,
            True,
        )
    if status == 404 or "404" in text:
        return ("Hugging Face repo not found.", 404, False)
    return (f"Hugging Face request failed: {text}", 502, False)


def _hf_api(token: str | None = None):
    from huggingface_hub import HfApi

    return HfApi(token=token if token is not None else hf_token())


def normalize_source(source: str | None) -> str:
    key = str(source or "hf").strip().lower()
    if key in {"alibaba", "qwen", "aliyun"}:
        return "alibaba"
    if key in {"modelscope", "ms", "alibaba-modelscope"}:
        return "modelscope"
    return "hf"


def _list_models(api, query: str, fmt: str, limit: int, author: str = "") -> tuple[Any, bool]:
    """Search the Hub for EXL2/EXL3 repos. `direction` is gone in recent huggingface_hub."""
    kwargs: dict[str, Any] = {
        "search": query,
        "sort": "downloads",
        "limit": limit,
        "filter": fmt,
    }
    if author:
        kwargs["author"] = author
    try:
        return api.list_models(**kwargs), True
    except TypeError:
        kwargs.pop("filter", None)
        try:
            return api.list_models(**kwargs), False
        except TypeError:
            kwargs.pop("limit", None)
            kwargs.pop("author", None)
            return api.list_models(**kwargs), False


def search_models(
    query: str,
    fmt: str = "exl3",
    hf_api=None,
    limit: int = SEARCH_LIMIT,
    source: str = "hf",
    modelscope_fetch=None,
) -> dict:
    fmt = normalize_format(fmt)
    source = normalize_source(source)
    q = str(query or "").strip()
    if source == "modelscope":
        return _search_modelscope(q, fmt, limit=limit, fetch=modelscope_fetch)
    exact = parse_repo_id(q)
    api = hf_api or _hf_api()
    results: list[dict] = []
    if exact:
        try:
            info = api.model_info(exact)
        except Exception as exc:
            message, status, gated = _hf_http_error_message(exc)
            raise ModelsError(message, status) from exc
        repo_id = str(getattr(info, "id", None) or exact)
        tags = list(getattr(info, "tags", None) or [])
        compatible = (
            is_gguf_compatible(repo_id, tags)
            if fmt == "gguf"
            else (is_exllama_compatible(repo_id, tags) and not is_gguf_only(repo_id, tags))
        )
        card = _model_card(info, repo_id, tags, compatible)
        card["source"] = source
        results.append(card)
        return {
            "ok": True,
            "query": q,
            "format": fmt,
            "source": source,
            "results": results,
            "has_token": bool(hf_token()),
        }

    if source != "alibaba" and len(q) < 2:
        return {
            "ok": True,
            "query": q,
            "format": fmt,
            "source": source,
            "results": [],
            "has_token": bool(hf_token()),
        }

    search_q = q if q else ("Qwen" if source == "alibaba" else q)
    author = "Qwen" if source == "alibaba" else ""
    try:
        listing, used_filter = _list_models(api, search_q, fmt, limit, author=author)
    except Exception as exc:
        message, status, _gated = _hf_http_error_message(exc)
        raise ModelsError(message, status) from exc

    for info in listing:
        repo_id = str(getattr(info, "id", None) or getattr(info, "modelId", None) or "")
        if not repo_id:
            continue
        tags = list(getattr(info, "tags", None) or [])
        if fmt != "gguf" and is_gguf_only(repo_id, tags):
            continue
        if fmt == "gguf" and not is_gguf_compatible(repo_id, tags):
            continue
        if not used_filter and not matches_format(repo_id, tags, fmt):
            continue
        card = _model_card(info, repo_id, tags, True)
        card["source"] = source
        results.append(card)
        if len(results) >= 24:
            break
    return {
        "ok": True,
        "query": q,
        "format": fmt,
        "source": source,
        "results": results,
        "has_token": bool(hf_token()),
    }


def _search_modelscope(query: str, fmt: str, limit: int, fetch=None) -> dict:
    from ui.modelscope import ModelScopeError, search_modelscope

    q = str(query or "").strip() or "Qwen"
    try:
        rows = search_modelscope(q, owner="", limit=limit, fetch=fetch)
    except ModelScopeError as exc:
        raise ModelsError(str(exc), exc.status) from exc
    results = []
    for row in rows:
        repo_id = row["id"]
        tags = list(row.get("tags") or [])
        if fmt != "gguf" and is_gguf_only(repo_id, tags):
            continue
        if fmt == "gguf" and not is_gguf_compatible(repo_id, tags):
            continue
        compatible = (
            is_gguf_compatible(repo_id, tags)
            if fmt == "gguf"
            else (is_exllama_compatible(repo_id, tags) and not is_gguf_only(repo_id, tags))
        )
        row["compatible"] = compatible
        results.append(row)
        if len(results) >= 24:
            break
    return {
        "ok": True,
        "query": query,
        "format": fmt,
        "source": "modelscope",
        "results": results,
        "has_token": False,
    }


def _model_card(info: Any, repo_id: str, tags: list[str], compatible: bool) -> dict:
    likes = getattr(info, "likes", None)
    downloads = getattr(info, "downloads", None)
    modified = getattr(info, "last_modified", None) or getattr(info, "lastModified", None)
    if hasattr(modified, "isoformat"):
        modified = modified.isoformat()
    return {
        "id": repo_id,
        "tags": tags,
        "likes": int(likes or 0),
        "downloads": int(downloads or 0),
        "last_modified": str(modified or ""),
        "pipeline_tag": str(getattr(info, "pipeline_tag", None) or ""),
        "compatible": bool(compatible),
        "gated": bool(getattr(info, "gated", False)),
        "private": bool(getattr(info, "private", False)),
    }


def _is_quant_revision(name: str) -> bool:
    text = str(name or "").strip()
    if not text:
        return False
    if text.lower() in ("main", "master"):
        return True
    return bool(QUANT_REV_RE.search(text))


def _revision_files(api, repo_id: str, revision: str) -> list[dict[str, Any]]:
    info = api.model_info(repo_id, revision=revision, files_metadata=True)
    siblings = list(getattr(info, "siblings", None) or [])
    rows = []
    for sibling in siblings:
        name = str(getattr(sibling, "rfilename", None) or getattr(sibling, "path", None) or "")
        if not name or name.endswith("/"):
            continue
        rows.append({"path": name, "size": getattr(sibling, "size", None)})
    return rows


def _revision_size(api, repo_id: str, revision: str) -> tuple[int | None, int]:
    files = _revision_files(api, repo_id, revision)
    total = 0
    known = False
    for item in files:
        size = item.get("size")
        if size is not None:
            known = True
            total += int(size)
    return (total if known else None, len(files))


def _gguf_download_plan(
    files: list[dict[str, Any]],
    *,
    hint: str = "",
    requested: list[str] | None = None,
) -> tuple[list[str], int | None]:
    from common.gguf_files import gguf_download_size_bytes, select_gguf_download_paths

    selected = select_gguf_download_paths(files, hint=hint, requested=requested)
    return selected, gguf_download_size_bytes(files, selected)


def _repo_file_rows(raw_files: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows = []
    for item in raw_files:
        path = str(item.get("path") or item.get("name") or "").strip()
        if not path:
            continue
        rows.append({"path": path, "size": item.get("size"), "size_bytes": item.get("size_bytes")})
    return rows


def gpu_vram_gb(vram_mib: int) -> int:
    return max(1, int(round(int(vram_mib) / 1024.0))) if vram_mib else 0


def revision_vram_fit(size_bytes: int | None, vram_mib: int, *, offload: bool = False) -> dict:
    """On-disk snapshot vs this GPU. File size stands in for resident weights."""
    need_mib = 0
    if size_bytes is not None and int(size_bytes) > 0:
        need_mib = int(round(int(size_bytes) / (1024 * 1024)))
    if vram_mib <= 0 or need_mib <= 0:
        return {"fits": None, "need_mib": need_mib, "vram_badge": ""}
    if need_mib > int(vram_mib):
        if offload:
            return {
                "fits": True,
                "need_mib": need_mib,
                "vram_badge": f"CPU offload on {gpu_vram_gb(vram_mib)} GB",
            }
        return {
            "fits": False,
            "need_mib": need_mib,
            "vram_badge": f"won't fit {gpu_vram_gb(vram_mib)} GB",
        }
    return {"fits": True, "need_mib": need_mib, "vram_badge": ""}


def inspect_repo(
    repo_id: str,
    revision: str | None = None,
    hf_api=None,
    gpu: dict | None = None,
    source: str = "hf",
    modelscope_fetch=None,
) -> dict:
    parsed = parse_repo_id(repo_id)
    if not parsed:
        text = str(repo_id or "").strip()
        parsed = text if REPO_ID_RE.match(text) else None
    if not parsed:
        raise ModelsError("repo id is required")
    source = normalize_source(source)
    if source == "modelscope":
        return _inspect_modelscope(parsed, revision, gpu=gpu, fetch=modelscope_fetch)
    api = hf_api or _hf_api()
    if gpu is None:
        from common.switch_times import detect_gpu

        gpu = detect_gpu()
    vram_mib = int((gpu or {}).get("vram_mib") or 0)
    try:
        info = api.model_info(parsed, revision=revision or None)
        refs = api.list_repo_refs(parsed)
    except Exception as exc:
        message, status, _gated = _hf_http_error_message(exc)
        raise ModelsError(message, status) from exc

    tags = list(getattr(info, "tags", None) or [])
    branches = []
    for ref in list(getattr(refs, "branches", None) or []):
        name = str(getattr(ref, "name", None) or "")
        if name:
            branches.append(name)
    quant = [name for name in branches if _is_quant_revision(name)]
    chosen = list(quant)
    if "main" in branches and "main" not in chosen:
        chosen.insert(0, "main")
    if not chosen:
        chosen = branches[:REVISION_SIZE_CAP]
    if revision and revision not in chosen:
        chosen.insert(0, revision)
    chosen = chosen[:REVISION_SIZE_CAP]

    from common.gguf_files import gguf_file_rows, missing_gguf_shards

    revisions = []
    gguf_repo = is_gguf_only(parsed, tags) or is_gguf_compatible(parsed, tags)
    for name in chosen:
        size_bytes = None
        files = 0
        file_rows: list[dict[str, Any]] = []
        try:
            raw_files = _revision_files(api, parsed, name)
            files = len(raw_files)
            known = False
            total = 0
            for item in raw_files:
                if item.get("size") is not None:
                    known = True
                    total += int(item["size"])
            size_bytes = total if known else None
            file_rows = gguf_file_rows(
                raw_files, repo_id=parsed, revision=name, source="hf"
            )
        except Exception:
            size_bytes, files = None, 0
        gguf_files = [row for row in file_rows if row.get("gguf")]
        missing = missing_gguf_shards(row["name"] for row in gguf_files)
        download_files: list[str] = []
        download_size = size_bytes
        if gguf_repo and file_rows:
            download_files, planned = _gguf_download_plan(
                file_rows, hint=f"{parsed} {name}"
            )
            if planned is not None:
                download_size = planned
        revisions.append(
            {
                "name": name,
                "size_bytes": download_size,
                "files": files,
                "gguf_files": gguf_files if gguf_repo else [],
                "download_files": download_files,
                "missing_shards": missing,
                **revision_vram_fit(
                    download_size, vram_mib, offload=is_gguf_only(parsed, tags)
                ),
            }
        )

    gguf = is_gguf_only(parsed, tags)
    compatible = is_gguf_compatible(parsed, tags) if gguf else (
        is_exllama_compatible(parsed, tags) and not gguf
    )
    return {
        "ok": True,
        "id": parsed,
        "tags": tags,
        "compatible": compatible,
        "gguf_only": gguf,
        "gated": bool(getattr(info, "gated", False)),
        "private": bool(getattr(info, "private", False)),
        "revisions": revisions,
        "vram_mib": vram_mib,
        "vram_gb": gpu_vram_gb(vram_mib),
        "folder_name": hf_folder_name(parsed, revision or (chosen[0] if chosen else "main")),
        "suggested_pretty": _pretty_label(parsed) or parsed.rsplit("/", 1)[-1],
        "has_token": bool(hf_token()),
        "source": source,
        "hub_url": f"https://huggingface.co/{parsed}",
    }


def _inspect_modelscope(
    repo_id: str,
    revision: str | None,
    gpu: dict | None,
    fetch=None,
) -> dict:
    from common.gguf_files import gguf_file_rows, missing_gguf_shards
    from ui.modelscope import ModelScopeError, list_modelscope_files

    if gpu is None:
        from common.switch_times import detect_gpu

        gpu = detect_gpu()
    vram_mib = int((gpu or {}).get("vram_mib") or 0)
    rev = str(revision or "master").strip() or "master"
    try:
        raw_files = list_modelscope_files(repo_id, rev, fetch=fetch)
    except ModelScopeError as exc:
        raise ModelsError(str(exc), exc.status) from exc
    tags = []
    names = [str(item.get("path") or "") for item in raw_files]
    if any(name.lower().endswith(".gguf") for name in names):
        tags.append("gguf")
    size_bytes = 0
    known = False
    for item in raw_files:
        if item.get("size") is not None:
            known = True
            size_bytes += int(item["size"])
    file_rows = gguf_file_rows(raw_files, repo_id=repo_id, revision=rev, source="modelscope")
    gguf_files = [row for row in file_rows if row.get("gguf")]
    missing = missing_gguf_shards(row["name"] for row in gguf_files)
    gguf = bool(gguf_files)
    compatible = gguf or is_exllama_compatible(repo_id, tags)
    total = size_bytes if known else None
    download_files: list[str] = []
    if gguf:
        download_files, planned = _gguf_download_plan(
            file_rows, hint=f"{repo_id} {rev}"
        )
        if planned is not None:
            total = planned
    return {
        "ok": True,
        "id": repo_id,
        "tags": tags,
        "compatible": compatible,
        "gguf_only": gguf,
        "gated": False,
        "private": False,
        "revisions": [
            {
                "name": rev,
                "size_bytes": total,
                "files": len(raw_files),
                "gguf_files": gguf_files,
                "download_files": download_files,
                "missing_shards": missing,
                **revision_vram_fit(total, vram_mib, offload=gguf),
            }
        ],
        "vram_mib": vram_mib,
        "vram_gb": gpu_vram_gb(vram_mib),
        "folder_name": hf_folder_name(repo_id, "main" if rev in {"master", "main"} else rev),
        "suggested_pretty": _pretty_label(repo_id) or repo_id.rsplit("/", 1)[-1],
        "has_token": False,
        "source": "modelscope",
        "hub_url": f"https://www.modelscope.cn/models/{repo_id}",
    }


def _detect_vram_mib() -> int:
    try:
        from common.switch_times import detect_gpu

        return int((detect_gpu() or {}).get("vram_mib") or 0)
    except Exception:
        return 0


def baseline_image_pick_id(rows: list[dict], vram_mib: int) -> str:
    """Qwen-Image on cards that can run it; Flux on smaller GPUs."""
    by_id = {str(row.get("id") or ""): row for row in rows}
    qwen = by_id.get("qwen-image") or {}
    need = int(qwen.get("min_vram_mib") or 0)
    if vram_mib > 0 and need > vram_mib and "flux" in by_id:
        return "flux"
    if "qwen-image" in by_id:
        return "qwen-image"
    return "flux" if "flux" in by_id else ""


def annotate_comfy_required(rows: list[dict], vram_mib: int) -> list[dict]:
    """Lock the image pack this stack needs; leave optional Comfy packs deletable."""
    baseline = baseline_image_pick_id(rows, vram_mib)
    present = {
        str(row.get("id") or "")
        for row in rows
        if row.get("kind") == "image" and (row.get("installed") or row.get("partial"))
    }
    required_id = ""
    if baseline and baseline in present:
        required_id = baseline
    elif len(present) == 1:
        required_id = next(iter(present))
    for row in rows:
        kind = str(row.get("kind") or "")
        if kind not in COMFY_KINDS:
            row["required"] = False
            row["deletable"] = True
            row["required_reason"] = ""
            continue
        required = bool(required_id) and str(row.get("id") or "") == required_id
        row["required"] = required
        row["deletable"] = not required
        row["required_reason"] = COMFY_REQUIRED_REASON if required else ""
    return rows


def catalog_pick_rows(
    paths: ModelPaths | None = None,
    vram_mib: int | None = None,
) -> list[dict]:
    p = paths or default_paths()
    fm = fetch_models_mod()
    catalog = load_catalog(p.catalog_path)
    tabby = p.root
    comfy = p.resolved_comfy()
    rows = []
    for pick in fm.catalog_picks(catalog):
        pick_id = str(pick.get("id") or "")
        if not pick_id:
            continue
        items = []
        ready_all = True
        any_present = False
        size = 0
        for item_id in [str(x) for x in (pick.get("items") or []) if x]:
            item = (catalog.get("items") or {}).get(item_id) or {}
            dest = fm.dest_path(item, tabby, comfy)
            ready = fm.is_ready(dest, item)
            present = dest.exists()
            ready_all = ready_all and ready
            any_present = any_present or present
            size += path_size(dest)
            items.append(
                {
                    "id": item_id,
                    "dest": str(dest),
                    "ready": ready,
                    "kind": item.get("kind") or "snapshot",
                }
            )
        kind = str(pick.get("kind") or "").strip().lower()
        if kind not in ("llm", "embed", "image", "audio", "video"):
            kind = (
                "image"
                if pick_id in ("flux", "qwen-image")
                else ("embed" if pick_id == "embed" else "llm")
            )
        rows.append(
            {
                "id": pick_id,
                "label": pick.get("label") or pick_id,
                "kind": kind,
                "disk_gib": int(pick.get("disk_gib") or 0),
                "min_vram_mib": int(pick.get("min_vram_mib") or 0),
                "installed": ready_all and bool(items),
                "partial": any_present and not ready_all,
                "size_bytes": size,
                "items": items,
            }
        )
    resolved_vram = _detect_vram_mib() if vram_mib is None else int(vram_mib)
    return annotate_comfy_required(rows, resolved_vram)


def _profile_map(profiles_dir: Path, models_dir: Path | None = None) -> dict[str, dict]:
    mapping: dict[str, dict] = {}
    if not profiles_dir.is_dir():
        return mapping
    from ruamel.yaml import YAML
    from select_model import is_internal_profile

    yaml = YAML(typ="safe")
    overrides = load_name_overrides(profiles_dir)
    models = models_dir if models_dir is not None else MODELS_DIR
    for path in sorted(profiles_dir.glob("*.yml")):
        if is_internal_profile(path.stem):
            continue
        try:
            data = yaml.load(path.read_text(encoding="utf-8")) or {}
        except (OSError, Exception):
            continue
        if not isinstance(data, dict):
            continue
        alias = path.stem
        model_cfg = data.get("model") if isinstance(data.get("model"), dict) else {}
        raw_folder = str((model_cfg or {}).get("model_name") or "")
        folder = _weights_folder(raw_folder, models) if raw_folder else ""
        pretty = str(data.get("pretty") or folder or raw_folder or alias)
        ov = overrides.get(alias.lower()) or {}
        if ov.get("pretty"):
            pretty = str(ov["pretty"])
        else:
            pretty = _pretty_label(pretty) or pretty
        entry = {
            "alias": alias,
            "folder": folder or raw_folder,
            "pretty": pretty,
            "local": is_local_profile(alias, data),
            "path": str(path),
            "max_seq_len": optional_seq_len(
                model_cfg.get("cache_size") or model_cfg.get("max_seq_len")
            ),
            "vision": bool(model_cfg.get("vision")) if "vision" in model_cfg else None,
            "safe_mode": data.get("safe_mode") is True,
        }
        mapping[alias.lower()] = entry
        if folder:
            mapping[folder.lower()] = entry
        if raw_folder and raw_folder.lower() != str(folder or "").lower():
            mapping[raw_folder.lower()] = entry
    return mapping


def library_llms(paths: ModelPaths | None = None, loaded: str | None = None) -> list[dict]:
    p = paths or default_paths()
    from select_model import is_embedding_folder

    profiles = _profile_map(p.profiles_dir, models_dir=p.models_dir)
    catalog_folders: dict[str, str] = {}
    catalog = load_catalog(p.catalog_path)
    for item_id, item in (catalog.get("items") or {}).items():
        dest = str(item.get("dest") or "")
        if dest.startswith("tabby/models/"):
            catalog_folders[Path(dest).name] = str(item_id)
    rows = []
    if not p.models_dir.is_dir():
        return rows
    try:
        children = list(p.models_dir.iterdir())
    except OSError:
        return rows
    loaded_key = _loaded_match_key(loaded)
    for child in sorted(children, key=lambda path: path.name.lower()):
        if not child.is_dir():
            continue
        gguf_files = list(child.glob("*.gguf"))
        has_cfg = (child / "config.json").is_file()
        if not folder_has_payload(child):
            continue
        fm = fetch_models_mod()
        incomplete_dl = fm.has_incomplete_downloads(child)
        from common.gguf_files import folder_gguf_report

        gguf_report = folder_gguf_report(child) if gguf_files else {}
        incomplete_gguf = bool(gguf_files) and not gguf_report.get("complete", True)
        leftover_only = not has_cfg and not gguf_files
        partial = incomplete_gguf or incomplete_dl or leftover_only
        entry = profiles.get(child.name.lower()) or {}
        embed = is_embedding_folder(child.name)
        pretty = entry.get("pretty") or _pretty_label(child.name) or child.name
        rows.append(
            {
                "id": child.name,
                "kind": "embed" if embed else "llm",
                "label": pretty,
                "folder": child.name,
                "size_bytes": library_size(child),
                "profile": None if embed else (entry.get("alias") or None),
                "pretty": pretty,
                "loaded": (not embed) and bool(loaded_key) and loaded_key == child.name.lower(),
                "catalog_id": catalog_folders.get(child.name),
                "local_profile": bool(entry.get("local")),
                "max_seq_len": entry.get("max_seq_len"),
                "vision": entry.get("vision"),
                "safe_mode": bool(entry.get("safe_mode")),
                "installed": not partial,
                "partial": partial,
                "missing_shards": list(gguf_report.get("missing_shards") or []),
            }
        )
    return rows


def library_comfy(paths: ModelPaths | None = None, kind: str = "image") -> list[dict]:
    rows = []
    for pick in catalog_pick_rows(paths):
        if pick["kind"] != kind:
            continue
        if not pick["installed"] and not pick["partial"]:
            continue
        rows.append(
            {
                "id": pick["id"],
                "kind": kind,
                "label": pick["label"],
                "folder": None,
                "size_bytes": pick["size_bytes"],
                "profile": None,
                "pretty": pick["label"],
                "loaded": False,
                "catalog_id": pick["id"],
                "installed": pick["installed"],
                "partial": pick["partial"],
                "items": pick["items"],
                "required": bool(pick.get("required")),
                "deletable": pick.get("deletable") is not False,
                "required_reason": pick.get("required_reason") or "",
            }
        )
    return rows


def library_images(paths: ModelPaths | None = None) -> list[dict]:
    return library_comfy(paths, "image")


def library_state(
    paths: ModelPaths | None = None,
    loaded: str | None = None,
) -> dict:
    p = paths or default_paths()
    recover_stale_job(p)
    sweep_download_leftovers(p)
    loaded_name = loaded if loaded is not None else _loaded_folder()
    return {
        "ok": True,
        "llms": library_llms(p, loaded=loaded_name),
        "images": library_images(p),
        "audio": library_comfy(p, "audio"),
        "video": library_comfy(p, "video"),
        "catalog": catalog_pick_rows(p),
        "disk": disk_usage_for(p.models_dir),
        "loaded": loaded_name,
        "job": public_job(read_job(p)),
        "has_token": bool(hf_token()),
        "context_choices": list(_context_len_choices()),
    }


def job_state(paths: ModelPaths | None = None) -> dict:
    p = paths or default_paths()
    recover_stale_job(p)
    return {"ok": True, "job": public_job(read_job(p))}


def _need_bytes(reported: int | None, disk_gib: int = 0) -> int:
    size = int(reported or 0)
    if size <= 0 and disk_gib > 0:
        size = int(disk_gib) * 1024 * 1024 * 1024
    return size + DISK_HEADROOM_BYTES


def _assert_disk(paths: ModelPaths, need: int) -> None:
    free = disk_usage_for(paths.models_dir)["free_bytes"]
    if need > DISK_HEADROOM_BYTES and free < need:
        raise ModelsError(
            f"Not enough disk space (need about {need / (1024 ** 3):.1f} GiB free, "
            f"have {free / (1024 ** 3):.1f} GiB).",
            409,
        )
    if free < DISK_HEADROOM_BYTES:
        raise ModelsError(
            f"Not enough disk space (need at least 2 GiB free, have {free / (1024 ** 3):.1f} GiB).",
            409,
        )


def start_download(
    body: dict,
    paths: ModelPaths | None = None,
    spawn: bool = True,
    hf_api=None,
) -> dict:
    p = paths or default_paths()
    kind = str((body or {}).get("kind") or "").strip().lower()
    source = normalize_source((body or {}).get("source"))
    if kind == "modelscope" or source == "modelscope":
        kind = "modelscope"
    if kind not in ("catalog", "hf", "modelscope"):
        raise ModelsError("kind must be catalog, hf, or modelscope")

    recover_stale_job(p)
    with _JOB_LOCK:
        if job_is_busy(read_job(p)):
            raise ModelsError("A download is already running", 409)

        if kind == "catalog":
            job = _prepare_catalog_job(body, p)
        elif kind == "modelscope":
            job = _prepare_hf_job(body, p, hf_api=hf_api)
            job["kind"] = "modelscope"
            job["source"] = "modelscope"
            job["revision"] = str(body.get("revision") or "master").strip() or "master"
        else:
            job = _prepare_hf_job(body, p, hf_api=hf_api)
            job["source"] = source
        write_job(job, p)

    global _ACTIVE_PATHS, _THREAD
    _ACTIVE_PATHS = p
    _CANCEL.clear()
    if spawn:
        thread = threading.Thread(
            target=_run_job, args=(job["id"],), daemon=True, name="tabby-model-dl"
        )
        _THREAD = thread
        thread.start()
    return {"ok": True, "job": job}


def _prepare_catalog_job(body: dict, paths: ModelPaths) -> dict:
    pick_id = str(body.get("pick_id") or body.get("id") or "").strip()
    if not pick_id:
        raise ModelsError("pick_id is required")
    rows = {row["id"]: row for row in catalog_pick_rows(paths)}
    pick = rows.get(pick_id)
    if not pick:
        raise ModelsError(f"Unknown catalog pick {pick_id!r}")
    if pick["installed"]:
        raise ModelsError(f"{pick['label']} is already installed", 409)
    _assert_disk(paths, _need_bytes(pick.get("size_bytes"), pick.get("disk_gib") or 0))
    dests = [item["dest"] for item in pick.get("items") or []]
    return {
        "id": str(uuid.uuid4()),
        "status": "queued",
        "kind": "catalog",
        "pick_id": pick_id,
        "label": pick["label"],
        "repo_id": None,
        "revision": None,
        "folder": None,
        "dests": dests,
        "percent": 0,
        "bytes_done": 0,
        "bytes_total": int(pick.get("size_bytes") or 0)
        or int(pick.get("disk_gib") or 0) * 1024 * 1024 * 1024,
        "file": "",
        "message": f"Queued {pick['label']}",
        "error": None,
        "started_at": iso_now(),
    }


def _prepare_hf_job(body: dict, paths: ModelPaths, hf_api=None) -> dict:
    repo_id = parse_repo_id(str(body.get("repo_id") or body.get("id") or ""))
    if not repo_id:
        raise ModelsError("repo_id is required")
    default_rev = (
        "master"
        if str(body.get("kind") or body.get("source") or "").strip().lower()
        in {"modelscope", "ms"}
        else "main"
    )
    revision = str(body.get("revision") or default_rev).strip() or default_rev
    folder = hf_folder_name(repo_id, revision)
    dest = (paths.models_dir / folder).resolve()
    models_root = paths.models_dir.resolve()
    if dest != models_root and models_root not in dest.parents:
        raise ModelsError("Download path is outside the models directory")
    fm = fetch_models_mod()
    fmt = str(body.get("format") or "").strip().lower()
    if not fmt:
        fmt = "gguf" if "gguf" in repo_id.lower() else "exl3"
    has_cfg = dest.exists() and (dest / "config.json").is_file()
    has_gguf = dest.exists() and any(dest.glob("*.gguf"))
    incomplete_gguf = False
    if has_gguf:
        from common.gguf_files import folder_gguf_report

        incomplete_gguf = not folder_gguf_report(dest).get("complete", True)
    if (
        dest.exists()
        and (has_cfg or has_gguf)
        and not incomplete_gguf
        and not fm.has_incomplete_downloads(dest)
    ):
        raise ModelsError(f"{folder} is already installed", 409)

    size_bytes = body.get("size_bytes")
    try:
        size_bytes = int(size_bytes) if size_bytes is not None else None
    except (TypeError, ValueError):
        size_bytes = None
    requested = body.get("files") or body.get("file") or []
    if isinstance(requested, str):
        requested = [requested]
    requested = [str(name).strip() for name in requested if str(name).strip()]
    download_files: list[str] = []
    source = normalize_source(body.get("source") or body.get("kind"))
    if fmt == "gguf" or requested:
        raw_files: list[dict[str, Any]] = []
        try:
            if source == "modelscope" or str(body.get("kind") or "").strip().lower() == "modelscope":
                from ui.modelscope import list_modelscope_files

                raw_files = _repo_file_rows(list_modelscope_files(repo_id, revision or "master"))
            else:
                api = hf_api or _hf_api()
                raw_files = _repo_file_rows(_revision_files(api, repo_id, revision))
        except Exception:
            raw_files = []
        if raw_files:
            download_files, planned = _gguf_download_plan(
                raw_files,
                hint=f"{repo_id} {revision} {folder}",
                requested=requested or None,
            )
            if planned is not None:
                size_bytes = planned
    if size_bytes is None:
        try:
            api = hf_api or _hf_api()
            size_bytes, _files = _revision_size(api, repo_id, revision)
        except Exception:
            size_bytes = None
    _assert_disk(paths, _need_bytes(size_bytes))
    return {
        "id": str(uuid.uuid4()),
        "status": "queued",
        "kind": "hf",
        "pick_id": None,
        "label": f"{repo_id}@{revision}",
        "repo_id": repo_id,
        "revision": revision,
        "folder": folder,
        "alias": optional_alias(body.get("alias") or body.get("name") or ""),
        "pretty": optional_pretty(body.get("pretty") or ""),
        "format": fmt,
        "files": download_files,
        "dests": [str(dest)],
        "percent": 0,
        "bytes_done": 0,
        "bytes_total": int(size_bytes or 0),
        "file": "",
        "message": f"Queued {repo_id}",
        "error": None,
        "started_at": iso_now(),
    }


def cancel_download(paths: ModelPaths | None = None) -> dict:
    p = paths or default_paths()
    job = read_job(p)
    if not job_is_busy(job):
        raise ModelsError("No download is running", 409)
    _CANCEL.set()
    patched = patch_job(p, status="cancelling", message="Cancelling…")
    return {"ok": True, "job": patched}


def path_download_bytes(path: Path) -> int:
    """Bytes currently on disk for a download folder, including partial files."""
    root = Path(path)
    if not root.exists():
        return 0
    if root.is_file():
        try:
            return int(root.stat().st_size)
        except OSError:
            return 0
    total = 0
    for dirpath, _dirnames, filenames in os.walk(root):
        for name in filenames:
            try:
                total += int((Path(dirpath) / name).stat().st_size)
            except OSError:
                continue
    return total


def byte_percent(done: int, total: int, *, finished: bool = False) -> int:
    if finished:
        return 100
    if total <= 0:
        return 0
    return max(0, min(99, int(done * 100 / total)))


def job_watch_roots(job: dict, paths: ModelPaths) -> list[Path]:
    roots: list[Path] = []
    seen: set[str] = set()

    def add(path: Path) -> None:
        key = str(path)
        if key in seen:
            return
        seen.add(key)
        roots.append(path)

    folder = str(job.get("folder") or "").strip()
    if folder:
        add(paths.models_dir / folder)
    fm = None
    for raw in job.get("dests") or []:
        text = str(raw or "").strip()
        if not text:
            continue
        dest = Path(text)
        if dest.is_absolute():
            add(dest)
            continue
        if fm is None:
            fm = fetch_models_mod()
        try:
            add(fm.dest_path({"dest": text}, paths.root, paths.resolved_comfy()))
        except Exception:
            add(paths.root / text)
    return roots


def job_download_bytes(job: dict, paths: ModelPaths) -> int:
    return sum(path_download_bytes(root) for root in job_watch_roots(job, paths))


def publish_byte_progress(paths: ModelPaths) -> dict | None:
    job = read_job(paths)
    if not job_is_busy(job):
        return job
    done = job_download_bytes(job or {}, paths)
    total = int((job or {}).get("bytes_total") or 0)
    if total and done > total:
        total = done
    return patch_job(
        paths,
        bytes_done=done,
        bytes_total=total,
        percent=byte_percent(done, total),
    )


def _start_byte_monitor(paths: ModelPaths) -> tuple[threading.Event, threading.Thread]:
    stop = threading.Event()

    def loop() -> None:
        publish_byte_progress(paths)
        while not stop.wait(0.5):
            if _CANCEL.is_set():
                break
            publish_byte_progress(paths)

    thread = threading.Thread(target=loop, name="model-download-bytes", daemon=True)
    thread.start()
    return stop, thread


def _job_tqdm_class(paths: ModelPaths) -> Callable:
    from tqdm.auto import tqdm

    class JobTqdm(tqdm):
        def __init__(self, *args, **kwargs):
            kwargs.setdefault("disable", False)
            kwargs.setdefault("mininterval", 0.5)
            super().__init__(*args, **kwargs)

        def update(self, n=1):
            if _CANCEL.is_set():
                raise DownloadCancelled("cancelled")
            result = super().update(n)
            # Hugging Face snapshot_download uses this bar for file counts, not
            # bytes. Byte progress comes from the folder-size monitor.
            desc = str(self.desc or "").strip()
            if desc:
                patch_job(paths, file=desc, status="running")
            return result

    return JobTqdm


def _run_job(job_id: str) -> None:
    paths = _ACTIVE_PATHS or default_paths()
    job = read_job(paths) or {}
    if str(job.get("id") or "") != job_id:
        return
    patch_job(paths, status="running", message="Starting download")
    stop_monitor, monitor = _start_byte_monitor(paths)
    try:
        if _CANCEL.is_set():
            raise DownloadCancelled("cancelled")
        if job.get("kind") == "catalog":
            _run_catalog_job(job, paths)
        elif job.get("kind") == "modelscope":
            _run_modelscope_job(job, paths)
        else:
            _run_hf_job(job, paths)
        if _CANCEL.is_set():
            raise DownloadCancelled("cancelled")
        for root in job_watch_roots(read_job(paths) or job, paths):
            cleanup_finished_download(root)
        done_bytes = job_download_bytes(read_job(paths) or job, paths)
        total_bytes = int((read_job(paths) or job).get("bytes_total") or 0) or done_bytes
        final = {
            "status": "done",
            "percent": 100,
            "bytes_done": done_bytes or total_bytes,
            "bytes_total": total_bytes,
            "message": "Download finished",
            "error": None,
            "file": "",
        }
        if job.get("kind") in {"hf", "modelscope"} and job.get("folder"):
            maybe_write_hf_profile(
                job["folder"],
                repo_id=job.get("repo_id") or "",
                revision=job.get("revision") or "",
                alias=job.get("alias") or None,
                pretty=job.get("pretty") or None,
                paths=paths,
            )
            final["profile"] = profile_alias_for_folder(job["folder"], paths)
        patch_job(paths, **final)
    except DownloadCancelled:
        patch_job(
            paths,
            status="cancelled",
            message="Cancelled. Partial files were kept so you can resume.",
            error=None,
        )
    except ModelsError as exc:
        patch_job(paths, status="error", error=str(exc), message=str(exc))
    except SystemExit as exc:
        if _CANCEL.is_set() or "cancelled" in str(exc).lower():
            patch_job(
                paths,
                status="cancelled",
                message="Cancelled. Partial files were kept so you can resume.",
                error=None,
            )
        else:
            patch_job(paths, status="error", error=str(exc), message=str(exc))
    except Exception as exc:
        message, _status, _gated = _hf_http_error_message(exc)
        if "gated" in str(exc).lower() or "401" in str(exc) or "403" in str(exc):
            patch_job(paths, status="error", error=message, message=message)
        else:
            patch_job(paths, status="error", error=str(exc) or "Download failed", message=str(exc))
    finally:
        stop_monitor.set()
        monitor.join(timeout=2)


def _run_catalog_job(job: dict, paths: ModelPaths) -> None:
    fm = fetch_models_mod()
    catalog = load_catalog(paths.catalog_path)
    pick_id = str(job.get("pick_id") or "")
    picks = {str(row["id"]): row for row in fm.catalog_picks(catalog)}
    pick = picks.get(pick_id) or {}
    item_ids = [str(x) for x in (pick.get("items") or []) if x]
    items = catalog.get("items") or {}
    progress_cls = _job_tqdm_class(paths)
    for index, item_id in enumerate(item_ids, start=1):
        if _CANCEL.is_set():
            raise DownloadCancelled("cancelled")
        item = items.get(item_id)
        if not item:
            raise ModelsError(f"Catalog item {item_id!r} is missing")
        patch_job(
            paths,
            message=f"Downloading {item_id} ({index}/{len(item_ids)})",
            file=item_id,
        )
        fm.ensure_item(
            item_id,
            item,
            paths.root,
            paths.resolved_comfy(),
            None,
            tqdm_class=progress_cls,
        )
        dest = fm.dest_path(item, paths.root, paths.resolved_comfy())
        if dest.is_dir():
            cleanup_finished_download(dest)


def _job_download_files(job: dict, paths: ModelPaths) -> list[str]:
    files = [str(name).strip() for name in (job.get("files") or []) if str(name).strip()]
    if files or str(job.get("format") or "") != "gguf":
        return files
    repo_id = str(job.get("repo_id") or "")
    revision = str(job.get("revision") or "main")
    raw_files: list[dict[str, Any]] = []
    try:
        if job.get("kind") == "modelscope":
            from ui.modelscope import list_modelscope_files

            raw_files = _repo_file_rows(list_modelscope_files(repo_id, revision or "master"))
        else:
            raw_files = _repo_file_rows(_revision_files(_hf_api(), repo_id, revision))
    except Exception:
        return []
    planned, _size = _gguf_download_plan(
        raw_files,
        hint=f"{repo_id} {revision} {job.get('folder') or ''}",
    )
    return planned


def _run_hf_job(job: dict, paths: ModelPaths) -> None:
    fm = fetch_models_mod()
    repo_id = str(job.get("repo_id") or "")
    revision = str(job.get("revision") or "main")
    folder = str(job.get("folder") or hf_folder_name(repo_id, revision))
    dest = paths.models_dir / folder
    dest.parent.mkdir(parents=True, exist_ok=True)
    item = {
        "kind": "snapshot",
        "repo": repo_id,
        "revision": revision,
        "dest": f"tabby/models/{folder}",
        "ready": ["config.json"] if job.get("format") != "gguf" else [],
    }
    download_files = _job_download_files(job, paths)
    if download_files:
        item["allow_patterns"] = download_files
    patch_job(paths, message=f"Downloading {repo_id}", file=repo_id)
    fm.download_item(item, dest, tqdm_class=_job_tqdm_class(paths))
    _assert_downloaded_weights(dest)
    cleanup_finished_download(dest)


def _assert_downloaded_weights(dest: Path) -> None:
    from common.gguf_files import folder_gguf_report, incomplete_gguf_message

    has_cfg = (dest / "config.json").is_file()
    has_gguf = any(dest.glob("*.gguf"))
    if not has_cfg and not has_gguf:
        raise ModelsError(
            "Download finished but the folder has no config.json or .gguf file."
        )
    if has_gguf:
        report = folder_gguf_report(dest)
        if report.get("missing_shards"):
            raise ModelsError(incomplete_gguf_message(dest), 409)
    fm = fetch_models_mod()
    if fm.has_incomplete_downloads(dest) and not has_cfg and not has_gguf:
        raise ModelsError(
            "Download finished but partial files are still present.",
            409,
        )


def _run_modelscope_job(job: dict, paths: ModelPaths) -> None:
    from ui.modelscope import ModelScopeError, download_modelscope_snapshot

    repo_id = str(job.get("repo_id") or "")
    revision = str(job.get("revision") or "master")
    folder = str(job.get("folder") or hf_folder_name(repo_id, "main"))
    dest = paths.models_dir / folder
    dest.parent.mkdir(parents=True, exist_ok=True)
    patch_job(paths, message=f"Downloading {repo_id} from ModelScope", file=repo_id)

    def progress(done: int, total: int, name: str) -> None:
        percent = min(100, int(done * 100 / total)) if total else 0
        patch_job(
            paths,
            percent=percent,
            bytes_done=done,
            bytes_total=total or (read_job(paths) or {}).get("bytes_total") or 0,
            file=name,
            status="running",
        )

    try:
        download_modelscope_snapshot(
            repo_id,
            dest,
            revision=revision,
            progress=progress,
            cancelled=_CANCEL.is_set,
            allow_paths=_job_download_files(job, paths) or None,
        )
    except ModelScopeError as exc:
        if str(exc) == "cancelled" or _CANCEL.is_set():
            raise DownloadCancelled("cancelled") from exc
        raise ModelsError(str(exc), exc.status) from exc
    _assert_downloaded_weights(dest)
    cleanup_finished_download(dest)


def profile_slug(folder_name: str) -> str:
    raw = str(folder_name or "").lower()
    out: list[str] = []
    prev_dash = False
    for ch in raw:
        if ch.isalnum():
            out.append(ch)
            prev_dash = False
        elif not prev_dash:
            out.append("-")
            prev_dash = True
    slug = "".join(out).strip("-")[:40] or "model"
    return slug


def profile_alias_for_folder(folder: str, paths: ModelPaths | None = None) -> str | None:
    p = paths or default_paths()
    locals_for = _local_profiles_for_folder(folder, p)
    if locals_for:
        return _preferred_local_stem(locals_for)
    mapping = _profile_map(p.profiles_dir, models_dir=p.models_dir)
    entry = mapping.get(str(folder).lower())
    return entry.get("alias") if entry else None


def profile_defaults_from_config(
    folder: Path,
    pretty: str | None = None,
    *,
    vram_mib: int | None = None,
    gpu: dict | None = None,
) -> dict:
    from common.switch_times import detect_gpu
    from common.vision_defaults import (
        decide_kv_cache,
        decide_vision,
        gpu_size_label,
        parse_param_billions,
        pretty_with_vision_note,
        weight_mib,
    )

    max_seq = MAX_SEQ_CAP
    capable = False
    ggufs = list(folder.glob("*.gguf")) if folder.is_dir() else []
    cfg_path = folder / "config.json"
    if not cfg_path.is_file() and ggufs:
        pretty_name = pretty or _pretty_label(folder.name) or folder.name
        mmproj = next((p for p in ggufs if "mmproj" in p.name.lower()), None)
        weights = [p for p in ggufs if p != mmproj]
        from common.llama_runtime import clamp_gguf_ctx, guess_llama_chat_template

        ctx = clamp_gguf_ctx(max_seq, weights[0] if weights else folder)
        model = {
            "backend": "llamacpp",
            "model_name": folder.name,
            "n_gpu_layers": -1,
            "max_seq_len": ctx,
            "vision": bool(mmproj),
        }
        if mmproj:
            model["mmproj"] = mmproj.name
        template = guess_llama_chat_template(weights[0] if weights else folder)
        if template:
            model["chat_template"] = template
        return {
            "pretty": pretty_name,
            "model": model,
            "sampling": {"override_preset": "safe_defaults"},
        }
    if cfg_path.is_file():
        try:
            data = json.loads(cfg_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            data = {}
        if isinstance(data, dict):
            raw = (
                data.get("max_position_embeddings")
                or data.get("max_seq_len")
                or (data.get("text_config") or {}).get("max_position_embeddings")
            )
            try:
                parsed = int(raw)
            except (TypeError, ValueError):
                parsed = 0
            if parsed > 0:
                max_seq = min(parsed, MAX_SEQ_CAP)
            model_type = str(data.get("model_type") or "").lower()
            if data.get("vision_config") or "vision" in model_type or "vl" in model_type:
                capable = True
    resolved_gpu = gpu
    if vram_mib is None:
        resolved_gpu = detect_gpu()
        vram_mib = int(resolved_gpu.get("vram_mib") or 0)
    choice = decide_vision(
        capable=capable,
        vram_mib=int(vram_mib or 0),
        params_b=parse_param_billions(folder.name),
        weight_mib=weight_mib(folder),
    )
    pretty_name = pretty or folder.name
    if capable and not choice["vision"]:
        pretty_name = pretty_with_vision_note(
            pretty_name, False, gpu_size_label(int(vram_mib or 0), resolved_gpu)
        )
    kv = decide_kv_cache(
        max_seq=max_seq,
        vram_mib=int(vram_mib or 0),
        params_b=parse_param_billions(folder.name),
        weight_mib=weight_mib(folder),
        folder_name=folder.name,
    )
    model = {
        "model_name": folder.name,
        "max_seq_len": kv["max_seq_len"],
        "cache_size": kv["cache_size"],
        "cache_mode": "Q4",
        "chunk_size": 4096,
        "max_batch_size": 1,
        "autosplit_reserve": kv["autosplit_reserve"],
        "vision": choice["vision"],
    }
    if choice["vision_offload"]:
        model["vision_offload"] = True
    _apply_family_model_defaults(folder.name, model)
    data = {
        "pretty": pretty_name,
        "model": model,
        "sampling": {"override_preset": "safe_defaults"},
    }
    if _thinking_only_folder(folder.name):
        data["thinking_only"] = True
    return data


def _thinking_only_folder(folder_name: str) -> bool:
    name = str(folder_name or "").lower()
    if "glm" not in name:
        return False
    return "thinking" in name or "4.1" in name or "41v" in name


def _apply_family_model_defaults(folder_name: str, model: dict) -> None:
    """Fill shipped-profile tokens that a Hugging Face download would omit."""
    if _thinking_only_folder(folder_name):
        model.setdefault("reasoning", True)
        model.setdefault("reasoning_start_token", "<think>")
        model.setdefault("reasoning_end_token", "</think>")
        model.setdefault("answer_start_token", "<answer>")
        model.setdefault("answer_end_token", "</answer>")
        model.setdefault("start_in_reasoning", "always")
        return
    from common.phrase_switch import guess_tool_format

    fmt = guess_tool_format(folder_name)
    if fmt:
        model.setdefault("tool_format", fmt)


def _write_profile_yaml(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    from ruamel.yaml import YAML

    yaml = YAML()
    yaml.preserve_quotes = True
    yaml.width = 4096
    with path.open("w", encoding="utf-8") as handle:
        yaml.dump(data, handle)


def _load_profile_yaml(path: Path) -> dict:
    from ruamel.yaml import YAML

    yaml = YAML(typ="safe")
    try:
        data = yaml.load(path.read_text(encoding="utf-8")) or {}
    except (OSError, Exception):
        return {}
    return data if isinstance(data, dict) else {}


def _alias_owner_label(alias: str, other: str, paths: ModelPaths) -> str:
    data = _load_profile_yaml(paths.profiles_dir / f"{alias}.yml")
    pretty = str(data.get("pretty") or "")
    folder = _weights_folder(other, paths.models_dir) or other
    return _pretty_label(pretty) or _pretty_label(folder) or pretty or folder or other


def _alias_taken_by_other(alias: str, folder: str, paths: ModelPaths) -> str | None:
    dest = paths.profiles_dir / f"{alias}.yml"
    if not dest.is_file():
        return None
    data = _load_profile_yaml(dest)
    other = str(((data.get("model") or {}) or {}).get("model_name") or "")
    if not other:
        return None
    other_folder = _weights_folder(other, paths.models_dir).lower()
    want_folder = _weights_folder(folder, paths.models_dir).lower()
    if other_folder and want_folder and other_folder == want_folder:
        return None
    if other.lower() == str(folder).lower():
        return None
    return _alias_owner_label(alias, other, paths)


def maybe_write_hf_profile(
    folder: str,
    repo_id: str = "",
    revision: str = "",
    alias: str | None = None,
    pretty: str | None = None,
    paths: ModelPaths | None = None,
) -> str | None:
    p = paths or default_paths()
    wanted = optional_alias(alias) if alias else None
    existing = profile_alias_for_folder(folder, p)
    explicit = optional_pretty(pretty)
    pretty_name = explicit or _pretty_label(repo_id, revision) or _pretty_label(folder) or folder
    if wanted:
        dest = p.profiles_dir / f"{wanted}.yml"
        existing_wanted = _load_profile_yaml(dest) if dest.is_file() else {}
        if (
            existing_wanted
            and is_shipped_alias(wanted)
            and not is_local_profile(wanted, existing_wanted)
        ):
            other = str(((existing_wanted.get("model") or {}) or {}).get("model_name") or "")
            other_folder = _weights_folder(other, p.models_dir)
            this_folder = _weights_folder(folder, p.models_dir)
            if other and other_folder.lower() != this_folder.lower():
                raise ModelsError(
                    f"{wanted} is already used by {_alias_owner_label(wanted, other, p)}"
                )
            if explicit:
                _write_profile_pretty(wanted, explicit, folder, p)
            _collapse_extra_local_profiles(folder, wanted, p)
            return wanted
        taken = _alias_taken_by_other(wanted, folder, p)
        if taken:
            raise ModelsError(f"{wanted} is already used by {taken}")
        if existing == wanted:
            if explicit:
                _write_profile_pretty(existing, explicit, folder, p)
            _collapse_extra_local_profiles(folder, wanted, p)
            return wanted
    elif existing:
        if explicit:
            _write_profile_pretty(existing, explicit, folder, p)
        _collapse_extra_local_profiles(folder, existing, p)
        return existing
    if wanted:
        stem = wanted
        dest = p.profiles_dir / f"{stem}.yml"
    else:
        slug = profile_slug(folder)
        stem = f"hf-{slug}"
        dest = p.profiles_dir / f"{stem}.yml"
        n = 2
        while dest.exists():
            stem = f"hf-{slug}-{n}"
            dest = p.profiles_dir / f"{stem}.yml"
            n += 1
            if n > 50:
                raise ModelsError("Could not allocate a profile name")
    data = profile_defaults_from_config(p.models_dir / folder, pretty=pretty_name)
    data["local"] = True
    _write_profile_yaml(dest, data)
    _reset_profile_map_cache()
    _collapse_extra_local_profiles(folder, stem, p)
    return stem


def _folder_match_keys(folder: str, paths: ModelPaths) -> set[str]:
    raw = str(folder or "").strip()
    keys: set[str] = set()
    if raw:
        keys.add(raw.lower())
        resolved = _weights_folder(raw, paths.models_dir)
        if resolved:
            keys.add(resolved.lower())
        dest = paths.models_dir / raw
        if dest.is_dir():
            for gguf in dest.glob("*.gguf"):
                keys.add(gguf.name.lower())
    return {key for key in keys if key}


def _profile_folder_keys(data: dict, paths: ModelPaths) -> set[str]:
    raw = str(((data.get("model") or {}) or {}).get("model_name") or "").strip()
    keys: set[str] = set()
    if raw:
        keys.add(raw.lower())
        resolved = _weights_folder(raw, paths.models_dir)
        if resolved:
            keys.add(resolved.lower())
    return {key for key in keys if key}


def _preferred_local_stem(files: list[Path]) -> str:
    names = [path.stem for path in files]

    def rank(stem: str) -> tuple[int, int]:
        hf = stem.lower().startswith("hf-")
        try:
            idx = names.index(stem)
        except ValueError:
            idx = 0
        if hf:
            return (1, -idx)
        return (0, -idx)

    return min(names, key=rank)


def _local_profiles_for_folder(folder: str, paths: ModelPaths) -> list[Path]:
    want = _folder_match_keys(folder, paths)
    if not want or not paths.profiles_dir.is_dir():
        return []
    found: list[Path] = []
    from select_model import is_internal_profile

    for path in sorted(paths.profiles_dir.glob("*.yml")):
        if is_internal_profile(path.stem):
            continue
        data = _load_profile_yaml(path)
        if not is_local_profile(path.stem, data):
            continue
        if _profile_folder_keys(data, paths) & want:
            found.append(path)
    return found


def _collapse_extra_local_profiles(folder: str, keep: str, paths: ModelPaths) -> None:
    keep_stem = str(keep or "").strip()
    if not keep_stem:
        return
    dest = paths.profiles_dir / f"{keep_stem}.yml"
    for extra in _local_profiles_for_folder(folder, paths):
        if extra.resolve() == dest.resolve():
            continue
        extra.unlink(missing_ok=True)
        retarget_profile_refs(extra.stem, keep_stem, paths)
    _reset_profile_map_cache()


def _patch_json_profile(path: Path, old: str, new: str, key: str = "profile") -> None:
    if not path.is_file() or not old or old == new:
        return
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return
    if not isinstance(data, dict):
        return
    if str(data.get(key) or "") != old:
        return
    data[key] = new
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def retarget_profile_refs(old: str, new: str, paths: ModelPaths | None = None) -> None:
    p = paths or default_paths()
    if not old or old == new:
        return
    _patch_json_profile(p.profiles_dir / "last.json", old, new)
    _patch_json_profile(p.profiles_dir / "gpu_mode.json", old, new)
    times_path = p.profiles_dir / "switch_times.local.json"
    if not times_path.is_file():
        return
    try:
        data = json.loads(times_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return
    if not isinstance(data, dict) or old not in data:
        return
    if new not in data:
        data[new] = data[old]
    del data[old]
    tmp = times_path.with_name(times_path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    tmp.replace(times_path)


def _write_profile_pretty(alias: str, pretty: str, folder: str, paths: ModelPaths) -> None:
    text = optional_pretty(pretty)
    if not text or not alias:
        return
    src = paths.profiles_dir / f"{alias}.yml"
    data = _load_profile_yaml(src) if src.is_file() else {}
    shipped = is_shipped_alias(alias) and not is_local_profile(alias, data)
    if shipped:
        set_name_override(paths.profiles_dir, alias, text)
    else:
        if not data:
            dest_folder = paths.models_dir / folder
            data = profile_defaults_from_config(dest_folder, pretty=text)
        data["pretty"] = text
        data["local"] = True
        model_cfg = data.get("model")
        if not isinstance(model_cfg, dict):
            model_cfg = {}
            data["model"] = model_cfg
        if folder:
            model_cfg["model_name"] = folder
        _write_profile_yaml(src, data)
        set_name_override(paths.profiles_dir, alias, None)
    _reset_profile_map_cache()


def _gguf_backend(model_cfg: dict | None) -> bool:
    backend = str((model_cfg or {}).get("backend") or "").lower()
    return backend in {"llamacpp", "llama", "llama.cpp", "gguf"}


def _last_profile_name(paths: ModelPaths) -> str:
    last_path = paths.profiles_dir / "last.json"
    try:
        data = json.loads(last_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, TypeError):
        return ""
    if not isinstance(data, dict):
        return ""
    return str(data.get("profile") or "").strip()


def _sync_config_model(alias: str, fields: dict, paths: ModelPaths) -> None:
    if _last_profile_name(paths) != alias:
        return
    config_path = Path(paths.root) / "config.yml"
    if not config_path.is_file():
        return
    from select_model import load_yaml, save_yaml

    yaml, config = load_yaml(config_path)
    if not isinstance(config, dict):
        return
    section = config.get("model")
    if not isinstance(section, dict):
        config["model"] = {}
        section = config["model"]
    for key, value in fields.items():
        section[key] = value
    save_yaml(yaml, config, config_path)


def _sync_config_context(alias: str, seq: int, model_cfg: dict, paths: ModelPaths) -> None:
    if _gguf_backend(model_cfg):
        return
    _sync_config_model(alias, {"max_seq_len": seq, "cache_size": seq}, paths)


def _write_settings_vision(_alias: str, fields: dict, paths: ModelPaths) -> None:
    dest = paths.profiles_dir / "settings_model.yml"
    current: dict = {}
    if dest.is_file():
        data = _load_profile_yaml(dest)
        if isinstance(data, dict):
            current = data
    current.update(fields)
    _write_profile_yaml(dest, current)


def set_profile_context(body: dict, paths: ModelPaths | None = None) -> dict:
    p = paths or default_paths()
    folder = str((body or {}).get("folder") or (body or {}).get("id") or "").strip()
    current = str((body or {}).get("profile") or "").strip()
    seq = parse_seq_len((body or {}).get("max_seq_len") or (body or {}).get("context"))
    if folder:
        folder = sanitize_folder_name(folder)
    elif current:
        entry = _profile_map(p.profiles_dir, models_dir=p.models_dir).get(current.lower()) or {}
        folder = str(entry.get("folder") or "")
        if not folder:
            raise ModelsError(f"Unknown profile {current!r}", 404)
    else:
        raise ModelsError("folder or profile is required")

    dest_folder = (p.models_dir / folder).resolve()
    models_root = p.models_dir.resolve()
    if dest_folder != models_root and models_root not in dest_folder.parents:
        raise ModelsError("Path is outside the models directory")
    if not dest_folder.is_dir():
        raise ModelsError(f"{folder} is not installed", 404)

    existing = profile_alias_for_folder(folder, p) or maybe_write_hf_profile(folder, paths=p)
    if not existing:
        raise ModelsError("Could not create a profile for this model", 500)
    src = p.profiles_dir / f"{existing}.yml"
    data = _load_profile_yaml(src) if src.is_file() else {}
    if not data:
        data = profile_defaults_from_config(dest_folder)
        data["local"] = True
    model_cfg = data.get("model")
    if not isinstance(model_cfg, dict):
        model_cfg = {}
        data["model"] = model_cfg
    model_cfg["max_seq_len"] = seq
    if not _gguf_backend(model_cfg):
        model_cfg["cache_size"] = seq
    if folder:
        model_cfg.setdefault("model_name", folder)
    _write_profile_yaml(src, data)
    _sync_config_context(existing, seq, model_cfg, p)
    _reset_profile_map_cache()
    loaded_name = None if paths is not None else _loaded_folder()
    return {
        "ok": True,
        "alias": existing,
        "folder": folder,
        "max_seq_len": seq,
        "loaded": bool(loaded_name and _loaded_match_key(loaded_name) == folder.lower()),
    }


def set_profile_vision(body: dict, paths: ModelPaths | None = None) -> dict:
    p = paths or default_paths()
    folder = str((body or {}).get("folder") or (body or {}).get("id") or "").strip()
    current = str((body or {}).get("profile") or "").strip()
    enabled = parse_vision(
        (body or {}).get("vision") if "vision" in (body or {}) else (body or {}).get("use_vision")
    )
    if folder:
        folder = sanitize_folder_name(folder)
    elif current:
        entry = _profile_map(p.profiles_dir, models_dir=p.models_dir).get(current.lower()) or {}
        folder = str(entry.get("folder") or "")
        if not folder:
            raise ModelsError(f"Unknown profile {current!r}", 404)
    else:
        raise ModelsError("folder or profile is required")

    dest_folder = (p.models_dir / folder).resolve()
    models_root = p.models_dir.resolve()
    if dest_folder != models_root and models_root not in dest_folder.parents:
        raise ModelsError("Path is outside the models directory")
    if not dest_folder.is_dir():
        raise ModelsError(f"{folder} is not installed", 404)

    existing = profile_alias_for_folder(folder, p) or maybe_write_hf_profile(folder, paths=p)
    if not existing:
        raise ModelsError("Could not create a profile for this model", 500)
    src = p.profiles_dir / f"{existing}.yml"
    data = _load_profile_yaml(src) if src.is_file() else {}
    if not data:
        data = profile_defaults_from_config(dest_folder)
        data["local"] = True
    model_cfg = data.get("model")
    if not isinstance(model_cfg, dict):
        model_cfg = {}
        data["model"] = model_cfg
    model_cfg["vision"] = enabled
    if enabled and "vision_offload" not in model_cfg:
        from common.switch_times import detect_gpu
        from common.vision_defaults import VISION_OFFLOAD_VRAM_MIB

        vram_mib = int((detect_gpu() or {}).get("vram_mib") or 0)
        if vram_mib > 0 and vram_mib < VISION_OFFLOAD_VRAM_MIB:
            model_cfg["vision_offload"] = True
    if folder:
        model_cfg.setdefault("model_name", folder)
    from common.switch_times import gpu_label
    from common.vision_defaults import pretty_with_vision_note

    pretty = str(data.get("pretty") or existing)
    data["pretty"] = pretty_with_vision_note(pretty, enabled, gpu_label())
    _write_profile_yaml(src, data)
    sync_fields = {"vision": enabled}
    if "vision_offload" in model_cfg:
        sync_fields["vision_offload"] = model_cfg["vision_offload"]
    _sync_config_model(existing, sync_fields, p)
    _write_settings_vision(existing, sync_fields, p)
    _reset_profile_map_cache()
    loaded_name = None if paths is not None else _loaded_folder()
    return {
        "ok": True,
        "alias": existing,
        "folder": folder,
        "vision": enabled,
        "loaded": bool(loaded_name and _loaded_match_key(loaded_name) == folder.lower()),
    }


def set_profile_safe_mode(body: dict, paths: ModelPaths | None = None) -> dict:
    p = paths or default_paths()
    folder = str((body or {}).get("folder") or (body or {}).get("id") or "").strip()
    current = str((body or {}).get("profile") or "").strip()
    enabled = parse_safe_mode((body or {}).get("safe_mode"))
    if folder:
        folder = sanitize_folder_name(folder)
    elif current:
        entry = _profile_map(p.profiles_dir, models_dir=p.models_dir).get(current.lower()) or {}
        folder = str(entry.get("folder") or "")
        if not folder:
            raise ModelsError(f"Unknown profile {current!r}", 404)
    else:
        raise ModelsError("folder or profile is required")

    dest_folder = (p.models_dir / folder).resolve()
    models_root = p.models_dir.resolve()
    if dest_folder != models_root and models_root not in dest_folder.parents:
        raise ModelsError("Path is outside the models directory")
    if not dest_folder.is_dir():
        raise ModelsError(f"{folder} is not installed", 404)

    existing = profile_alias_for_folder(folder, p) or maybe_write_hf_profile(folder, paths=p)
    if not existing:
        raise ModelsError("Could not create a profile for this model", 500)
    src = p.profiles_dir / f"{existing}.yml"
    data = _load_profile_yaml(src) if src.is_file() else {}
    if not data:
        data = profile_defaults_from_config(dest_folder)
        data["local"] = True
    model_cfg = data.get("model")
    if not isinstance(model_cfg, dict):
        model_cfg = {}
        data["model"] = model_cfg
    if folder:
        model_cfg.setdefault("model_name", folder)
    data["safe_mode"] = enabled
    _write_profile_yaml(src, data)
    _reset_profile_map_cache()
    loaded_name = None if paths is not None else _loaded_folder()
    return {
        "ok": True,
        "alias": existing,
        "folder": folder,
        "safe_mode": enabled,
        "loaded": bool(loaded_name and _loaded_match_key(loaded_name) == folder.lower()),
    }


def set_profile_alias(body: dict, paths: ModelPaths | None = None) -> dict:
    p = paths or default_paths()
    wanted_raw = (body or {}).get("alias") or (body or {}).get("name") or ""
    pretty_in = optional_pretty((body or {}).get("pretty") or (body or {}).get("label") or "")
    folder = str((body or {}).get("folder") or (body or {}).get("id") or "").strip()
    current = str((body or {}).get("profile") or "").strip()
    if folder:
        folder = sanitize_folder_name(folder)
    elif current:
        entry = _profile_map(p.profiles_dir, models_dir=p.models_dir).get(current.lower()) or {}
        folder = str(entry.get("folder") or "")
        if not folder:
            raise ModelsError(f"Unknown profile {current!r}", 404)
    else:
        raise ModelsError("folder or profile is required")

    dest_folder = (p.models_dir / folder).resolve()
    models_root = p.models_dir.resolve()
    if dest_folder != models_root and models_root not in dest_folder.parents:
        raise ModelsError("Path is outside the models directory")
    if not dest_folder.is_dir():
        raise ModelsError(f"{folder} is not installed", 404)

    existing = profile_alias_for_folder(folder, p)
    existing_data = (
        _load_profile_yaml(p.profiles_dir / f"{existing}.yml") if existing else {}
    )
    if not str(wanted_raw).strip():
        if not existing:
            raise ModelsError("Short name is required")
        wanted = existing
    elif existing and str(wanted_raw).strip().lower() == existing.lower():
        wanted = existing
    else:
        wanted = normalize_alias(wanted_raw)

    taken = _alias_taken_by_other(wanted, folder, p)
    if taken:
        raise ModelsError(f"{wanted} is already used by {taken}")

    if existing == wanted:
        if pretty_in:
            _write_profile_pretty(wanted, pretty_in, folder, p)
        _collapse_extra_local_profiles(folder, wanted, p)
        return {
            "ok": True,
            "alias": wanted,
            "folder": folder,
            "pretty": pretty_in
            or str(
                (load_name_overrides(p.profiles_dir).get(wanted.lower()) or {}).get("pretty")
                or existing_data.get("pretty")
                or _pretty_label(folder)
                or folder
            ),
        }

    dest = p.profiles_dir / f"{wanted}.yml"
    if existing:
        src = p.profiles_dir / f"{existing}.yml"
        data = dict(existing_data) if existing_data else {}
        if not data:
            data = profile_defaults_from_config(dest_folder, pretty=pretty_in or folder)
        if pretty_in:
            data["pretty"] = pretty_in
        elif not data.get("pretty"):
            data["pretty"] = _pretty_label(folder) or folder
        data["local"] = True
        model_cfg = data.get("model")
        if not isinstance(model_cfg, dict):
            model_cfg = {}
            data["model"] = model_cfg
        model_cfg["model_name"] = folder
        _write_profile_yaml(dest, data)
        shipped = is_shipped_alias(existing) and not is_local_profile(existing, existing_data)
        if src.is_file() and src.resolve() != dest.resolve() and not shipped:
            src.unlink(missing_ok=True)
        move_name_override(p.profiles_dir, existing, wanted)
        if pretty_in and not shipped:
            set_name_override(p.profiles_dir, wanted, None)
        retarget_profile_refs(existing, wanted, p)
    else:
        maybe_write_hf_profile(
            folder, alias=wanted, pretty=pretty_in, paths=p
        )
    _collapse_extra_local_profiles(folder, wanted, p)
    _reset_profile_map_cache()
    return {
        "ok": True,
        "alias": wanted,
        "folder": folder,
        "pretty": pretty_in or _pretty_label(folder) or folder,
    }


def delete_model(
    body: dict,
    paths: ModelPaths | None = None,
    loaded: str | None = None,
) -> dict:
    p = paths or default_paths()
    kind = str((body or {}).get("kind") or "").strip().lower()
    ident = str((body or {}).get("id") or body.get("folder") or "").strip()
    if kind not in ("llm", "image", "embed", "audio", "video"):
        raise ModelsError("kind must be llm, image, audio, video, or embed")
    if not ident:
        raise ModelsError("id is required")

    recover_stale_job(p)
    job = read_job(p)
    if job_is_busy(job):
        dests = [Path(x).resolve() for x in (job.get("dests") or []) if x]
        if kind in ("llm", "embed"):
            target = (p.models_dir / ident).resolve()
            if any(
                dest == target or target in dest.parents or dest in target.parents
                for dest in dests
            ):
                raise ModelsError("Cannot delete a model while it is downloading", 409)
        else:
            if ident == job.get("pick_id"):
                raise ModelsError("Cannot delete a model while it is downloading", 409)

    loaded_name = loaded if loaded is not None else _loaded_folder()
    if kind in ("llm", "embed"):
        folder = sanitize_folder_name(ident)
        dest = (p.models_dir / folder).resolve()
        models_root = p.models_dir.resolve()
        if dest != models_root and models_root not in dest.parents:
            raise ModelsError("Path is outside the models directory")
        if not dest.exists():
            raise ModelsError(f"{folder} is not installed", 404)
        if loaded_name and _loaded_match_key(loaded_name) == folder.lower():
            raise ModelsError("Unload this model before deleting it", 409)
        extras = _local_profiles_for_folder(folder, p)
        if dest.is_dir():
            shutil.rmtree(dest)
        else:
            dest.unlink()
        removed = []
        for profile in extras:
            profile.unlink(missing_ok=True)
            removed.append(profile.stem)
        return {"ok": True, "deleted": folder, "profiles": removed}

    rows = {row["id"]: row for row in catalog_pick_rows(p)}
    pick = rows.get(ident)
    if not pick or pick["kind"] not in ("image", "audio", "video"):
        raise ModelsError(f"Unknown {kind} pick {ident!r}")
    if pick.get("required") or pick.get("deletable") is False:
        raise ModelsError(
            str(pick.get("required_reason") or "")
            or f"{pick.get('label') or ident} is required by the Tabby stack",
            409,
        )
    deleted = []
    for item in pick.get("items") or []:
        dest = Path(item["dest"])
        if dest.is_file():
            dest.unlink()
            deleted.append(str(dest))
        elif dest.is_dir():
            shutil.rmtree(dest)
            deleted.append(str(dest))
    return {"ok": True, "deleted": ident, "files": deleted}
