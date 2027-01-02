"""Exclusive GPU ownership between TabbyAPI (LLM), llama.cpp (GGUF), and ComfyUI."""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent


def comfy_paths(
    comfy_dir: Optional[Path] = None,
    windows: Optional[bool] = None,
) -> tuple[Path, Path]:
    """ComfyUI root and venv python for this OS (or a forced Windows/Linux layout)."""
    is_win = os.name == "nt" if windows is None else windows
    if comfy_dir is not None:
        root = Path(comfy_dir)
    elif os.environ.get("COMFYUI_DIR"):
        root = Path(os.environ["COMFYUI_DIR"])
    elif is_win:
        root = Path(r"D:\tabbyapi-stack\ComfyUI")
    else:
        root = ROOT.parent / "ComfyUI"
    if is_win:
        python = root / "venv" / "Scripts" / "python.exe"
    else:
        python = root / "venv" / "bin" / "python"
    return root, python


COMFY_DIR, COMFY_PYTHON = comfy_paths()
COMFY_START = COMFY_DIR / ("start.bat" if os.name == "nt" else "start.sh")
COMFY_URL = os.environ.get("COMFYUI_URL", "http://127.0.0.1:8188")
_COMFY_PARTS = urlparse(COMFY_URL)
COMFY_HOST = _COMFY_PARTS.hostname or "127.0.0.1"
COMFY_PORT = str(_COMFY_PARTS.port or 8188)
COMFY_LOG = COMFY_DIR / "comfy.log"
STATUS_PATH = ROOT / "model_profiles" / "gpu_mode.json"
WORKFLOW_PATH = ROOT / "comfy_workflows" / "flux_schnell_api.json"
IMG2IMG_WORKFLOW_PATH = ROOT / "comfy_workflows" / "flux_schnell_img2img.json"
QWEN_IMAGE_WORKFLOW_PATH = ROOT / "comfy_workflows" / "qwen_image_api.json"
STABLE_AUDIO_SFX_WORKFLOW_PATH = ROOT / "comfy_workflows" / "stable_audio_sfx.json"
STABLE_AUDIO_MUSIC_WORKFLOW_PATH = ROOT / "comfy_workflows" / "stable_audio_music.json"
WAN_T2V_WORKFLOW_PATH = ROOT / "comfy_workflows" / "wan_t2v.json"
WAN_I2V_WORKFLOW_PATH = ROOT / "comfy_workflows" / "wan_i2v.json"
GENERATED_DIR = ROOT / "pasted-images"
JOBS_PERSIST_NAME = "mcp_jobs.json"
TURN_PATH = GENERATED_DIR / "turn.json"


def persisted_jobs_block_llm_load(path: Optional[Path] = None) -> bool:
    """True when mcp_jobs.json still has a queued/running Comfy batch.

    Used by the switch_model subprocess, which must not import images.jobs
    (that would treat the live worker as dead and abandon the job on disk).
    """
    target = path or (GENERATED_DIR / JOBS_PERSIST_NAME)
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(raw, list):
        return False
    return any(
        isinstance(entry, dict) and str(entry.get("status") or "") in ("queued", "running")
        for entry in raw
    )
GALLERY_THUMB_MAX = 480
GALLERY_THUMB_QUALITY = 72
GALLERY_UPLOAD_MAX_BYTES = 8 * 1024 * 1024
GALLERY_UPLOAD_MAX_PIXELS = 40_000_000
GALLERY_UPLOAD_MAX_EDGE = 2048
CHECKPOINT_NAME = "flux1-schnell-fp8.safetensors"
FLUX_CHECKPOINT_MIN_BYTES = 1024 * 1024
QWEN_IMAGE_UNET = "qwen-image-Q4_K_M.gguf"
QWEN_IMAGE_CLIP = "qwen_2.5_vl_7b_fp8_scaled.safetensors"
QWEN_IMAGE_VAE = "qwen_image_vae.safetensors"
QWEN_IMAGE_LORA = "Qwen-Image-Lightning-8steps-V1.0.safetensors"
QWEN_IMAGE_STEPS = 8
QWEN_IMAGE_TIMEOUT = 1200
QWEN_IMAGE_PREFIX = re.compile(r"(?is)^\s*qwen-image\s*:\s*(.*)$")
AUDIO_PREFIX = re.compile(r"(?is)^\s*(?:sfx|audio)\s*:\s*(.*)$")
MUSIC_PREFIX = re.compile(r"(?is)^\s*music\s*:\s*(.*)$")
VIDEO_PREFIX = re.compile(r"(?is)^\s*(?:wan|video)\s*:\s*(.*)$")
AUDIO_DURATION_RE = re.compile(r"(?is)\b(\d{1,3})\s*(?:s|sec|secs|seconds?)\b")
STABLE_AUDIO_SFX = "stable_audio_3_small_sfx.safetensors"
STABLE_AUDIO_MUSIC = "stable_audio_3_small_music.safetensors"
STABLE_AUDIO_CLIP = "t5gemma_b_b_ul2.safetensors"
WAN_UNET = "wan2.2_ti2v_5B_fp16.safetensors"
WAN_CLIP = "umt5_xxl_fp8_e4m3fn_scaled.safetensors"
WAN_VAE = "wan2.2_vae.safetensors"
AUDIO_TIMEOUT = 600
WAN_TIMEOUT = 1200
WAN_DEFAULT_SIZE = "640x640"
WAN_DEFAULT_LENGTH = 81
WAN_FPS = 24
WAN_CLIP_SECONDS = WAN_DEFAULT_LENGTH / WAN_FPS
AUDIO_SFX_SECONDS = 10
AUDIO_MUSIC_SECONDS = 30
AUDIO_MAX_SECONDS = 120
COMFY_AV_NODES = (
    "EmptyLatentAudio",
    "VAEDecodeAudio",
    "Wan22ImageToVideoLatent",
    "CreateVideo",
    "SaveVideo",
)
GENERATED_MEDIA_SUFFIXES = (".png", ".wav", ".flac", ".mp3", ".mp4", ".webm")
MEDIA_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
    ".mp3": "audio/mpeg",
}
COMFY_UPDATE_HINT = (
    "Update ComfyUI (Status → Update all, or update.sh --comfy) and try again."
)
QWEN_IMAGE_HINTS = re.compile(
    r"(?is)\b("
    r"text|poster|button|ui|mockup|logo|sign|label|"
    r"typography|caption|lettering|"
    r"qwen-image"
    r")\b"
)
DEFAULT_PUBLIC_BASE = "http://127.0.0.1:5000/v1"


def _header(headers, *names: str) -> str:
    if headers is None:
        return ""
    getter = getattr(headers, "get", None)
    if getter is None:
        return ""
    for name in names:
        value = getter(name)
        if value is None and hasattr(headers, "get"):
            # Starlette headers are case-insensitive; dict mocks may not be.
            value = getter(name.lower()) or getter(name.title())
        text = str(value or "").strip()
        if text:
            return text.split(",")[0].strip()
    return ""


def _v1_base(proto: str, host: str, path: str) -> str:
    """Build a /v1 prefix from a public path that contains /v1."""
    proto = str(proto or "").strip().rstrip(":/")
    host = str(host or "").strip()
    path = str(path or "").strip()
    if path and "://" in path:
        parsed = urlparse(path)
        path = parsed.path or ""
        if parsed.netloc:
            host = parsed.netloc
        if parsed.scheme:
            proto = parsed.scheme
    if not proto or not host:
        return ""
    if not path.startswith("/"):
        path = f"/{path}" if path else ""
    marker = path.find("/v1/")
    if marker < 0:
        marker = path.find("/v1")
        if marker < 0 or (marker + 3 < len(path) and path[marker + 3] not in ("", "/")):
            marker = -1
    if marker >= 0:
        path = path[: marker + 3]
    elif path.rstrip("/"):
        path = f"{path.rstrip('/')}/v1"
    else:
        path = "/v1"
    return f"{proto}://{host}{path}".rstrip("/")


def _public_base_from_request(request) -> str:
    """Reconstruct the public /v1 URL the client actually called.

    Reverse proxies that strip a prefix such as /openai still leave
    X-Forwarded-Prefix or the original URI. Host + '/v1' would drop that
    prefix and return 404 image links (git.example/v1/images vs
    git.example/openai/v1/images).
    """
    if request is None:
        return ""
    headers = getattr(request, "headers", None)
    url = getattr(request, "url", None)
    proto = _header(headers, "x-forwarded-proto")
    host = _header(headers, "x-forwarded-host", "host")
    if not proto and url is not None:
        proto = str(getattr(url, "scheme", None) or "").strip()
    if not host and url is not None:
        host = str(getattr(url, "netloc", None) or "").strip()
    prefix = _header(
        headers,
        "x-forwarded-prefix",
        "x-forwarded-path",
        "x-script-name",
    )
    original = _header(
        headers,
        "x-original-url",
        "x-original-uri",
        "x-forwarded-uri",
        "x-rewrite-url",
    )
    scope = getattr(request, "scope", None)
    root_path = ""
    if isinstance(scope, dict):
        root_path = str(scope.get("root_path") or "").strip()
    if original:
        return _v1_base(proto, host, original)
    if prefix:
        return _v1_base(proto, host, prefix)
    if root_path:
        return _v1_base(proto, host, root_path)
    referer = _header(headers, "referer")
    if referer and "/v1" in referer:
        derived = _v1_base(proto, host, referer)
        if derived:
            return derived
    if proto and host:
        return f"{proto}://{host}/v1"
    return ""


def public_api_base(request=None) -> str:
    """URL prefix remote clients can fetch images from.

    Prefer the URL this request arrived on (including a reverse-proxy path
    prefix). Fall back to TABBY_PUBLIC_BASE, then Host + /v1, then localhost.

    Reverse proxies often send Host + X-Forwarded-Proto but strip a path
    prefix such as /openai. Host + '/v1' would then 404 image links.
    When the request has no extra prefix, keep TABBY_PUBLIC_BASE's prefix
    if it is the same host.
    """
    derived = _public_base_from_request(request)
    env = (os.environ.get("TABBY_PUBLIC_BASE") or "").strip().rstrip("/")
    if derived:
        derived_parts = urlparse(derived)
        derived_path = (derived_parts.path or "").rstrip("/") or "/v1"
        if derived_path == "/v1" and env:
            env_parts = urlparse(env if "://" in env else f"http://x{env}")
            env_path = (env_parts.path or "").rstrip("/") or "/v1"
            env_host = (env_parts.netloc or "").lower()
            derived_host = (derived_parts.netloc or "").lower()
            if env_path not in ("", "/v1") and (not env_host or env_host == derived_host):
                merged = _v1_base(derived_parts.scheme, derived_parts.netloc, env_path)
                if merged:
                    return merged
        return derived
    if env:
        return env
    return DEFAULT_PUBLIC_BASE


# Kept for older callers / tests that read the module constant.
PUBLIC_BASE = (os.environ.get("TABBY_PUBLIC_BASE") or DEFAULT_PUBLIC_BASE).rstrip("/")

GPU_ALIASES = {
    "comfy": "comfy",
    "flux": "comfy",
    "image": "comfy",
    "comfyui": "comfy",
}

from common.llama_runtime import (  # noqa: E402
    LLAMA_ALIASES,
    llama_loaded_id,
    llama_server_bin,
    llama_up,
    llama_url,
    llama_user_unit_path,
    start_llama_if_needed,
    stop_llama,
)


def _is_http_timeout(exc: BaseException) -> bool:
    """True for urlopen socket timeouts, including those wrapped in URLError."""
    if isinstance(exc, TimeoutError):
        return True
    reason = getattr(exc, "reason", None)
    if isinstance(reason, TimeoutError):
        return True
    text = str(reason if reason is not None else exc).lower()
    return "timed out" in text


def request_json(
    method: str,
    url: str,
    payload: dict | None = None,
    timeout: float = 30,
) -> Any:
    data = None
    headers = {}
    if payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    req = Request(url, data=data, headers=headers, method=method)
    with urlopen(req, timeout=timeout) as resp:
        body = resp.read()
        if not body:
            return None
        return json.loads(body.decode())


def read_mode() -> dict:
    if not STATUS_PATH.exists():
        return {"mode": "llm"}
    try:
        data = json.loads(STATUS_PATH.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {"mode": "llm"}
    if not isinstance(data, dict):
        return {"mode": "llm"}
    return data


def tabby_model_loaded() -> bool:
    """True when the in-process EXL container finished loading."""
    try:
        from common import model as tabby_model

        container = getattr(tabby_model, "container", None)
        return bool(container is not None and getattr(container, "loaded", False))
    except Exception:
        return False


def chat_backend_ready() -> bool:
    """True when chat has a live backend. A mode file alone is not enough."""
    if tabby_model_loaded():
        return True
    mode = (read_mode().get("mode") or "").lower()
    if mode == "comfy":
        return comfy_up()
    if mode == "llama":
        return llama_up()
    return False


def health_waiting_reason() -> Optional[str]:
    """Why /health must stay starting. None once a backend can answer."""
    if chat_backend_ready():
        return None
    mode = (read_mode().get("mode") or "").lower()
    if mode == "comfy" and comfy_unit_active():
        return "ComfyUI is still starting"
    return "Chat model is not loaded"


def should_skip_startup_load() -> bool:
    """True only when Comfy or llama-server actually owns the GPU.

    A mode file left at comfy after ComfyUI has stopped must not skip the
    LLM. That used to come up healthy with nothing loaded and stay there.
    """

    mode = (read_mode().get("mode") or "").lower()
    if mode == "llama":
        return True
    if mode == "comfy":
        return comfy_up() or comfy_unit_active()
    return False


def release_stale_comfy_mode() -> bool:
    """Point the mode file back at the last EXL when Comfy is gone.

    Returns True when the file was corrected. A booting or live Comfy is left
    alone so a restart does not load an LLM on top of Flux.
    """

    if (read_mode().get("mode") or "").lower() != "comfy":
        return False
    if comfy_up() or comfy_unit_active():
        return False
    from select_model import last_exl_profile, last_profile

    profile = last_exl_profile() or last_profile()
    if profile:
        write_mode("llm", profile=profile)
    else:
        write_mode("llm")
    return True


def write_mode(mode: str, **extra) -> dict:
    STATUS_PATH.parent.mkdir(parents=True, exist_ok=True)
    data = {"mode": mode, **extra}
    payload = json.dumps(data, indent=2)
    tmp = STATUS_PATH.with_name(STATUS_PATH.name + ".tmp")
    tmp.write_text(payload, encoding="utf-8")
    tmp.replace(STATUS_PATH)
    return data


def user_systemd_env(base: Optional[dict] = None) -> dict[str, str]:
    """Env for `systemctl --user` when sudo/sg/env_reset dropped the session bus.

    systemd 256+ refuses `--user` unless both vars are set. Always write the
    usual unix path; do not wait for the socket to exist.
    """
    env = {str(key): str(value) for key, value in dict(os.environ if base is None else base).items()}
    uid = os.getuid()
    runtime = env.get("XDG_RUNTIME_DIR") or f"/run/user/{uid}"
    env["XDG_RUNTIME_DIR"] = runtime
    if not env.get("DBUS_SESSION_BUS_ADDRESS"):
        env["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path={Path(runtime) / 'bus'}"
    return env


def systemctl_user(*args: str, **kwargs) -> subprocess.CompletedProcess:
    """`systemctl --user` with a reconstructed session bus when needed."""
    kwargs.setdefault("env", user_systemd_env())
    return subprocess.run(["systemctl", "--user", *args], **kwargs)


def comfy_up() -> bool:
    try:
        request_json("GET", f"{COMFY_URL}/system_stats", timeout=3)
        return True
    except (URLError, HTTPError, TimeoutError, OSError, json.JSONDecodeError):
        return False


def interrupt_comfy() -> bool:
    """Ask Comfy to drop the current prompt so /free and stop can proceed."""
    if not comfy_up():
        return False
    try:
        request_json("POST", f"{COMFY_URL}/interrupt", timeout=10)
        print("  ComfyUI interrupt sent")
        return True
    except (URLError, HTTPError, TimeoutError, OSError) as exc:
        print(f"  ComfyUI /interrupt failed: {exc}")
        return False


def free_comfy() -> bool:
    """Unload Flux weights. Returns False if ComfyUI is not running."""
    if not comfy_up():
        return False
    try:
        request_json(
            "POST",
            f"{COMFY_URL}/free",
            {"unload_models": True, "free_memory": True},
            timeout=60,
        )
        print("  ComfyUI models unloaded")
        return True
    except (URLError, HTTPError, TimeoutError, OSError) as exc:
        print(f"  ComfyUI /free failed: {exc}")
        return False


def _parse_pids(text: str) -> list[int]:
    pids: set[int] = set()
    for token in (text or "").replace(",", " ").replace(":", " ").split():
        try:
            pid = int(token)
        except ValueError:
            continue
        if pid > 1:
            pids.add(pid)
    pids.discard(os.getpid())
    return sorted(pids)


def comfy_pids() -> list[int]:
    """PIDs for ComfyUI/main.py or whoever is bound to the Comfy port."""
    if os.name == "nt":
        return []
    found: set[int] = set()
    main_py = str(COMFY_DIR / "main.py")
    try:
        result = subprocess.run(
            ["pgrep", "-f", main_py],
            capture_output=True,
            text=True,
        )
        found.update(_parse_pids(result.stdout or ""))
    except OSError:
        pass
    try:
        result = subprocess.run(
            ["fuser", f"{COMFY_PORT}/tcp"],
            capture_output=True,
            text=True,
        )
        found.update(_parse_pids((result.stdout or "") + " " + (result.stderr or "")))
    except OSError:
        pass
    found.discard(os.getpid())
    return sorted(pid for pid in found if pid > 1)


def kill_comfy_process(timeout: float = 10) -> None:
    """SIGTERM then SIGKILL leftover Comfy processes if systemd stop did not."""
    pids = comfy_pids()
    if not pids:
        return
    print(f"  killing ComfyUI process {', '.join(str(pid) for pid in pids)}")
    for pid in pids:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            continue
        except PermissionError as exc:
            print(f"  SIGTERM {pid} failed: {exc}")
    deadline = time.time() + timeout
    while time.time() < deadline:
        if not comfy_up() and not comfy_pids():
            print("  ComfyUI process gone")
            return
        time.sleep(0.3)
    for pid in comfy_pids():
        try:
            os.kill(pid, signal.SIGKILL)
            print(f"  SIGKILL ComfyUI pid {pid}")
        except (ProcessLookupError, PermissionError):
            continue
    time.sleep(0.4)


def comfy_unit_active() -> bool:
    """True if the user unit is active (HTTP may still be coming up)."""
    if os.name == "nt" or not comfy_user_unit_path().is_file():
        return False
    result = systemctl_user(
        "is-active",
        "--quiet",
        "comfyui",
        capture_output=True,
    )
    return result.returncode == 0


def stop_comfy_via_systemd() -> bool:
    """Stop the user unit so Flux cannot keep the GPU."""
    if os.name == "nt":
        return False
    if not comfy_user_unit_path().is_file():
        return False
    result = systemctl_user(
        "stop",
        "comfyui",
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        err = (result.stderr or result.stdout or "").strip()
        print(f"  systemctl --user stop comfyui failed: {err}")
        return False
    print("  Stopped ComfyUI via systemd")
    return True


VRAM_DRAIN_MAX_MIB = 2048
VRAM_DRAIN_TIMEOUT_S = 24.0


def gpu_used_mib() -> Optional[int]:
    """nvidia-smi used VRAM on GPU 0, or None if the query fails."""
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=memory.used",
                "--format=csv,noheader,nounits",
            ],
            text=True,
            timeout=5,
        )
        return int(out.strip().splitlines()[0])
    except (
        OSError,
        ValueError,
        IndexError,
        subprocess.CalledProcessError,
        subprocess.TimeoutExpired,
    ):
        return None


def wait_gpu_vram_drain(
    timeout: float = VRAM_DRAIN_TIMEOUT_S,
    max_used_mib: int = VRAM_DRAIN_MAX_MIB,
) -> None:
    """Wait until driver-reported used VRAM drops after Comfy exits."""
    deadline = time.time() + timeout
    used = gpu_used_mib()
    if used is None:
        time.sleep(1)
        return
    while True:
        if used <= max_used_mib:
            print(f"  GPU VRAM {used} MiB")
            return
        if time.time() >= deadline:
            print(f"  GPU VRAM still {used} MiB after stop; LLM load may hit VRAM")
            return
        time.sleep(0.4)
        nxt = gpu_used_mib()
        if nxt is None:
            return
        used = nxt


def stop_comfy(timeout: float = 30) -> None:
    """Give the GPU back before an LLM load.

    `/free` is not enough: Comfy stays up and can still hold VRAM
    (RAM-pressure cache). Stop the unit, then wait until it is gone.
    If systemd cannot talk to the user bus, kill the process.
    """
    http_up = comfy_up()
    if not http_up and not comfy_unit_active() and not comfy_pids():
        return
    if http_up:
        interrupt_comfy()
        free_comfy()
    stopped = stop_comfy_via_systemd()
    deadline = time.time() + timeout
    while time.time() < deadline:
        if not comfy_up() and not comfy_pids():
            print("  ComfyUI is down")
            wait_gpu_vram_drain()
            return
        time.sleep(0.4)
    if comfy_up() or not stopped or comfy_pids():
        print("  ComfyUI still answering after stop; killing process")
        kill_comfy_process()
    if not comfy_up() and not comfy_pids():
        print("  ComfyUI is down")
        wait_gpu_vram_drain()
        return
    print("  ComfyUI still answering after stop; LLM load may hit VRAM")


def nvidia_lib_dirs(comfy_dir: Optional[Path] = None) -> list[str]:
    """venv nvidia/*/lib folders so torchaudio can find libcudart."""

    root = Path(comfy_dir) if comfy_dir is not None else COMFY_DIR
    found = []
    for nvidia in root.glob("venv/lib/python*/site-packages/nvidia"):
        for lib in sorted(nvidia.glob("*/lib")):
            if lib.is_dir():
                found.append(str(lib))
    return found


def comfy_user_unit_path() -> Path:
    xdg = os.environ.get("XDG_CONFIG_HOME")
    base = Path(xdg) if xdg else Path.home() / ".config"
    return base / "systemd" / "user" / "comfyui.service"


def format_comfy_journal_line(line: str) -> str:
    text = line.rstrip("\n")
    if text.startswith("[comfy] "):
        return text
    return f"[comfy] {text}"


_comfy_journal_lock = threading.Lock()
_comfy_journal_started = False


def start_comfy_journal_forwarder() -> None:
    """Copy ComfyUI journal lines into this process stdout (tabbyapi unit)."""
    global _comfy_journal_started
    if os.name == "nt":
        return
    with _comfy_journal_lock:
        if _comfy_journal_started:
            return
        _comfy_journal_started = True
    thread = threading.Thread(
        target=_pump_comfy_journal,
        name="comfy-journal",
        daemon=True,
    )
    thread.start()


def _pump_comfy_journal() -> None:
    cmd = [
        "journalctl",
        "--user",
        "-u",
        "comfyui",
        "-f",
        "-n",
        "20",
        "-o",
        "cat",
        "--no-pager",
    ]
    while True:
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                env=user_systemd_env(),
            )
            assert proc.stdout is not None
            for raw in proc.stdout:
                text = raw.rstrip("\n")
                if text:
                    print(format_comfy_journal_line(text), flush=True)
            proc.wait()
        except Exception as exc:
            print(f"[comfy] journal forwarder: {exc}", flush=True)
        time.sleep(2)


def start_comfy_via_systemd() -> bool:
    """Start the user unit. Logs are also copied into journalctl --user -u tabbyapi."""
    if os.name == "nt":
        return False
    if not comfy_user_unit_path().is_file():
        return False
    result = systemctl_user(
        "start",
        "comfyui",
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        err = (result.stderr or result.stdout or "").strip()
        print(f"  systemctl --user start comfyui failed: {err}")
        return False
    print("  Started ComfyUI via systemd")
    return True


def start_comfy_if_needed(timeout: float = 90) -> None:
    if comfy_up():
        print("  ComfyUI already running")
        return
    if not COMFY_PYTHON.exists():
        raise SystemExit(f"ComfyUI python missing: {COMFY_PYTHON}")
    if not (COMFY_DIR / "main.py").exists():
        raise SystemExit(f"ComfyUI main.py missing in {COMFY_DIR}")

    print(f"  Starting ComfyUI ({COMFY_DIR})...")
    if start_comfy_via_systemd():
        deadline = time.time() + timeout
        while time.time() < deadline:
            if comfy_up():
                print("  ComfyUI is up")
                return
            time.sleep(1)
        raise SystemExit(
            f"ComfyUI did not start within {timeout:.0f}s. See journalctl --user -u tabbyapi"
        )

    COMFY_LOG.parent.mkdir(parents=True, exist_ok=True)
    log = COMFY_LOG.open("a", encoding="utf-8")
    env = os.environ.copy()
    extra = nvidia_lib_dirs()
    if extra:
        current = env.get("LD_LIBRARY_PATH", "")
        env["LD_LIBRARY_PATH"] = ":".join(extra + ([current] if current else []))
    cmd = [
        str(COMFY_PYTHON),
        "-u",
        "main.py",
        "--listen",
        COMFY_HOST,
        "--port",
        COMFY_PORT,
    ]
    kwargs: dict = {
        "cwd": str(COMFY_DIR),
        "env": env,
    }
    if os.name == "nt":
        kwargs["stdout"] = log
        kwargs["stderr"] = log
        kwargs["creationflags"] = (
            0x00000008 | 0x00000200
        )  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
        # Fallback when the user unit is missing: still land in the journal.
        if _have_systemd_cat():
            cmd = ["systemd-cat", "-t", "comfyui", "--", *cmd]
            kwargs["stdout"] = None
            kwargs["stderr"] = None
            print("  ComfyUI logs via systemd-cat (also in journalctl --user -u tabbyapi)")
        else:
            kwargs["stdout"] = log
            kwargs["stderr"] = log
    subprocess.Popen(cmd, **kwargs)
    deadline = time.time() + timeout
    while time.time() < deadline:
        if comfy_up():
            print("  ComfyUI is up")
            return
        time.sleep(1)
    raise SystemExit(f"ComfyUI did not start within {timeout:.0f}s. See {COMFY_LOG}")


def _have_systemd_cat() -> bool:
    from shutil import which

    return which("systemd-cat") is not None


def load_workflow(path: Optional[Path] = None) -> dict:
    target = path or WORKFLOW_PATH
    if not target.exists():
        raise FileNotFoundError(f"Missing workflow: {target}")
    return json.loads(target.read_text(encoding="utf-8"))


def flux_checkpoint_path(comfy_dir: Optional[Path] = None) -> Path:
    root, _python = comfy_paths(comfy_dir)
    return root / "models" / "checkpoints" / CHECKPOINT_NAME


def flux_checkpoint_ready(comfy_dir: Optional[Path] = None) -> bool:
    """True when Flux Schnell weights are on disk and large enough to load."""
    path = flux_checkpoint_path(comfy_dir)
    try:
        return path.is_file() and path.stat().st_size >= FLUX_CHECKPOINT_MIN_BYTES
    except OSError:
        return False


def _comfy_file_ready(rel: str, comfy_dir: Optional[Path] = None) -> bool:
    root, _python = comfy_paths(comfy_dir)
    path = root / "models" / rel
    try:
        return path.is_file() and path.stat().st_size >= FLUX_CHECKPOINT_MIN_BYTES
    except OSError:
        return False


def stable_audio_ready(comfy_dir: Optional[Path] = None, *, music: bool = False) -> bool:
    ckpt = STABLE_AUDIO_MUSIC if music else STABLE_AUDIO_SFX
    return _comfy_file_ready(f"checkpoints/{ckpt}", comfy_dir) and _comfy_file_ready(
        f"text_encoders/{STABLE_AUDIO_CLIP}", comfy_dir
    )


def wan_ready(comfy_dir: Optional[Path] = None) -> bool:
    return (
        _comfy_file_ready(f"diffusion_models/{WAN_UNET}", comfy_dir)
        and _comfy_file_ready(f"text_encoders/{WAN_CLIP}", comfy_dir)
        and _comfy_file_ready(f"vae/{WAN_VAE}", comfy_dir)
    )


def media_type_for_name(name: str) -> str:
    suffix = Path(name or "").suffix.lower()
    return MEDIA_TYPES.get(suffix, "application/octet-stream")


def media_kind_for_name(name: str) -> str:
    suffix = Path(name or "").suffix.lower()
    if suffix in {".mp4", ".webm"}:
        return "video"
    if suffix in {".wav", ".flac", ".mp3"}:
        return "audio"
    return "image"


def media_disposition(name: str) -> str:
    """Inline so <video>/<audio> can play; attachment forces a download."""
    return "inline" if media_kind_for_name(name) in ("video", "audio") else "attachment"


def public_generated_href(name: str) -> str:
    """Same public /v1/images URL Chat and curl already use."""
    return f"/v1/images/{Path(name).name}"


def chat_media_href(url: str) -> str:
    """Relative /v1/images path so Chat players match Gallery on LAN and HTTPS."""
    name = Path(urlparse(str(url or "")).path).name
    if name.startswith("generated-"):
        return public_generated_href(name)
    return str(url or "")


def strip_media_prefix(prompt: str) -> str:
    text = prompt or ""
    for pattern in (AUDIO_PREFIX, MUSIC_PREFIX, VIDEO_PREFIX):
        match = pattern.match(text)
        if match:
            cleaned = (match.group(1) or "").strip()
            return cleaned or text.strip()
    return text.strip()


def wants_music(prompt: str) -> bool:
    text = prompt or ""
    if AUDIO_PREFIX.match(text):
        return False
    if MUSIC_PREFIX.match(text):
        return True
    return bool(
        re.search(r"(?is)\b(music|song|track|tune|melody|instrumental)\b", text)
        and not re.search(r"(?is)\b(sfx|sound\s*effect|foley|ambience)\b", text)
    )


def audio_seconds_for_prompt(prompt: str, *, music: bool = False) -> float:
    match = AUDIO_DURATION_RE.search(prompt or "")
    if match:
        seconds = int(match.group(1))
        return float(max(1, min(AUDIO_MAX_SECONDS, seconds)))
    return float(AUDIO_MUSIC_SECONDS if music else AUDIO_SFX_SECONDS)


def requested_video_seconds(prompt: str) -> Optional[int]:
    """Largest N from 'N seconds' in a video ask, or None if they did not say."""
    found = [int(match.group(1)) for match in AUDIO_DURATION_RE.finditer(prompt or "")]
    return max(found) if found else None


def wan_asked_too_long(prompt: str) -> Optional[int]:
    """Requested seconds when that is longer than the 12 GB Wan clip."""
    asked = requested_video_seconds(prompt)
    if asked is None:
        return None
    if asked > int(round(WAN_CLIP_SECONDS)):
        return asked
    return None


def parse_wan_size(size: Optional[str]) -> tuple[int, int]:
    width, height = parse_size(size or WAN_DEFAULT_SIZE)
    width = max(256, min(768, (width // 32) * 32))
    height = max(256, min(768, (height // 32) * 32))
    return width, height


def comfy_missing_nodes(needed: tuple[str, ...] | list[str]) -> list[str]:
    if not comfy_up():
        return list(needed)
    try:
        info = request_json("GET", f"{COMFY_URL}/object_info", timeout=30)
    except Exception:
        return list(needed)
    have = set(info) if isinstance(info, dict) else set()
    return [name for name in needed if name not in have]


def require_comfy_nodes(*names: str) -> None:
    missing = comfy_missing_nodes(names)
    if missing:
        raise RuntimeError(
            "ComfyUI is missing "
            + ", ".join(missing)
            + f". {COMFY_UPDATE_HINT}"
        )


def _audio_save_class() -> str:
    # Prefer SaveAudio: SaveAudioAdvanced's v3 DynamicCombo `format` input
    # is a dict, and a plain "wav"/"flac" string is dropped so execute()
    # fails with a missing argument.
    missing = comfy_missing_nodes(("SaveAudio", "SaveAudioAdvanced"))
    if "SaveAudio" not in missing:
        return "SaveAudio"
    if "SaveAudioAdvanced" not in missing:
        return "SaveAudioAdvanced"
    raise RuntimeError(f"ComfyUI is missing SaveAudio. {COMFY_UPDATE_HINT}")


def wants_qwen_image(prompt: str) -> bool:
    """True when the chat line needs readable words, not a Flux draft."""
    from common.image_prompts import (
        FLUX_PREFIX,
        FORCE_FLUX_RE,
        SCENE_TAIL,
        rewrite_comfy_prompt,
    )

    if FORCE_FLUX_RE.search(prompt or "") or FLUX_PREFIX.match(prompt or ""):
        return False
    text = rewrite_comfy_prompt(prompt or "")
    if SCENE_TAIL in text or FLUX_PREFIX.match(text):
        return False
    if QWEN_IMAGE_PREFIX.match(text):
        return True
    return bool(QWEN_IMAGE_HINTS.search(text))


def uses_qwen_image(prompt: str) -> bool:
    """True when this prompt should render with Qwen-Image, including Flux fallback."""
    if wants_qwen_image(prompt):
        return True
    return not flux_checkpoint_ready()


def qwen_image_prompt_text(prompt: str) -> str:
    match = QWEN_IMAGE_PREFIX.match(prompt or "")
    if match:
        cleaned = (match.group(1) or "").strip()
        return cleaned or (prompt or "").strip()
    return (prompt or "").strip()


def flux_prompt_text(prompt: str) -> str:
    from common.image_prompts import FLUX_PREFIX

    match = FLUX_PREFIX.match(prompt or "")
    if match:
        cleaned = (match.group(1) or "").strip()
        return cleaned or (prompt or "").strip()
    return (prompt or "").strip()


def parse_size(size: Optional[str]) -> tuple[int, int]:
    if not size:
        return 1024, 1024
    text = size.lower().replace(" ", "")
    if "x" not in text:
        raise ValueError("size must look like 1024x1024")
    width_s, height_s = text.split("x", 1)
    width, height = int(width_s), int(height_s)
    if width < 256 or height < 256 or width > 2048 or height > 2048:
        raise ValueError("size must be between 256 and 2048")
    width = (width // 16) * 16
    height = (height // 16) * 16
    return width, height


def build_prompt(
    prompt: str,
    width: int = 1024,
    height: int = 1024,
    seed: int = 0,
    steps: int = 4,
) -> dict:
    graph = load_workflow()
    graph["1"]["inputs"]["ckpt_name"] = CHECKPOINT_NAME
    graph["2"]["inputs"]["text"] = flux_prompt_text(prompt)
    graph["5"]["inputs"]["width"] = width
    graph["5"]["inputs"]["height"] = height
    graph["6"]["inputs"]["seed"] = int(seed)
    graph["6"]["inputs"]["steps"] = int(steps)
    return graph


def build_qwen_image_prompt(
    prompt: str,
    width: int = 1024,
    height: int = 1024,
    seed: int = 0,
    steps: int = QWEN_IMAGE_STEPS,
) -> dict:
    graph = load_workflow(QWEN_IMAGE_WORKFLOW_PATH)
    graph["1"]["inputs"]["unet_name"] = QWEN_IMAGE_UNET
    graph["2"]["inputs"]["clip_name"] = QWEN_IMAGE_CLIP
    graph["3"]["inputs"]["vae_name"] = QWEN_IMAGE_VAE
    graph["4"]["inputs"]["text"] = qwen_image_prompt_text(prompt)
    graph["6"]["inputs"]["width"] = width
    graph["6"]["inputs"]["height"] = height
    graph["7"]["inputs"]["lora_name"] = QWEN_IMAGE_LORA
    graph["9"]["inputs"]["seed"] = int(seed)
    graph["9"]["inputs"]["steps"] = int(steps)
    return graph


def build_img2img_prompt(
    prompt: str,
    image_name: str,
    width: int = 1024,
    height: int = 1024,
    seed: int = 0,
    steps: int = 4,
    denoise: float = 0.75,
) -> dict:
    graph = load_workflow(IMG2IMG_WORKFLOW_PATH)
    graph["1"]["inputs"]["ckpt_name"] = CHECKPOINT_NAME
    graph["2"]["inputs"]["text"] = prompt
    graph["9"]["inputs"]["image"] = image_name
    graph["10"]["inputs"]["width"] = width
    graph["10"]["inputs"]["height"] = height
    graph["6"]["inputs"]["seed"] = int(seed)
    graph["6"]["inputs"]["steps"] = int(steps)
    graph["6"]["inputs"]["denoise"] = float(denoise)
    return graph


def build_audio_prompt(
    prompt: str,
    *,
    music: bool = False,
    seconds: Optional[float] = None,
    seed: int = 0,
) -> dict:
    path = STABLE_AUDIO_MUSIC_WORKFLOW_PATH if music else STABLE_AUDIO_SFX_WORKFLOW_PATH
    graph = load_workflow(path)
    ckpt = STABLE_AUDIO_MUSIC if music else STABLE_AUDIO_SFX
    text = strip_media_prefix(prompt)
    duration = audio_seconds_for_prompt(prompt, music=music) if seconds is None else float(seconds)
    duration = max(1.0, min(AUDIO_MAX_SECONDS, duration))
    graph["1"]["inputs"]["ckpt_name"] = ckpt
    graph["2"]["inputs"]["clip_name"] = STABLE_AUDIO_CLIP
    graph["3"]["inputs"]["text"] = text
    graph["5"]["inputs"]["seconds"] = duration
    graph["6"]["inputs"]["seed"] = int(seed)
    return graph


def _apply_audio_save_node(graph: dict) -> dict:
    save = graph["8"]["inputs"]
    save_class = _audio_save_class()
    graph["8"]["class_type"] = save_class
    prefix = save.get("filename_prefix") or "StableAudio"
    audio = save.get("audio") or ["7", 0]
    if save_class == "SaveAudio":
        graph["8"]["inputs"] = {
            "audio": audio,
            "filename_prefix": prefix,
        }
    else:
        graph["8"]["inputs"] = {
            "audio": audio,
            "filename_prefix": prefix,
            "format": {"format": "flac"},
        }
    return graph


def _apply_video_save_node(graph: dict) -> dict:
    # SaveVideo's v3 DynamicCombo expands sibling string keys (`format`,
    # `codec`) into the execute() dict. Passing that dict in the graph
    # drops `format` and the node fails.
    save = graph["11"]["inputs"]
    graph["11"]["inputs"] = {
        "video": save.get("video") or ["10", 0],
        "filename_prefix": save.get("filename_prefix") or "Wan22",
        "format": "mp4",
        "codec": "h264",
    }
    return graph


def build_wan_prompt(
    prompt: str,
    width: int = 640,
    height: int = 640,
    seed: int = 0,
    *,
    source_image: Optional[str] = None,
    length: int = WAN_DEFAULT_LENGTH,
) -> dict:
    graph = load_workflow(WAN_I2V_WORKFLOW_PATH if source_image else WAN_T2V_WORKFLOW_PATH)
    frames = max(5, min(121, int(length)))
    frames = 1 + 4 * max(1, (frames - 1) // 4)
    graph["1"]["inputs"]["unet_name"] = WAN_UNET
    graph["2"]["inputs"]["clip_name"] = WAN_CLIP
    graph["3"]["inputs"]["vae_name"] = WAN_VAE
    graph["4"]["inputs"]["text"] = strip_media_prefix(prompt)
    graph["6"]["inputs"]["width"] = int(width)
    graph["6"]["inputs"]["height"] = int(height)
    graph["6"]["inputs"]["length"] = frames
    graph["8"]["inputs"]["seed"] = int(seed)
    if source_image:
        graph["12"]["inputs"]["image"] = source_image
    return graph


def upload_input_image(path: Path) -> str:
    if not path.is_file():
        raise FileNotFoundError(f"Source image missing: {path}")
    filename = path.name
    boundary = "----TabbyImg2Img"
    header = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="image"; filename="{filename}"\r\n'
        "Content-Type: application/octet-stream\r\n\r\n"
    ).encode("utf-8")
    footer = f"\r\n--{boundary}--\r\n".encode("utf-8")
    body = header + path.read_bytes() + footer
    req = Request(
        f"{COMFY_URL}/upload/image",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urlopen(req, timeout=60) as resp:
        result = json.loads(resp.read().decode())
    if not isinstance(result, dict):
        raise RuntimeError(f"ComfyUI upload failed: {result}")
    name = result.get("name") or filename
    sub = result.get("subfolder") or ""
    return f"{sub}/{name}" if sub else str(name)


def _media_ref_if_ready(history_item: dict) -> Optional[dict]:
    outputs = history_item.get("outputs") or {}
    keys = ("images", "gifs", "audio", "videos")
    for node_out in outputs.values():
        if not isinstance(node_out, dict):
            continue
        for key in keys:
            items = node_out.get(key) or []
            if items and isinstance(items[0], dict) and items[0].get("filename"):
                return items[0]
        files = node_out.get("files") or []
        if files and isinstance(files[0], dict) and files[0].get("filename"):
            return files[0]
    return None


def _first_media_ref(history_item: dict) -> dict:
    ref = _media_ref_if_ready(history_item)
    if ref is None:
        raise RuntimeError("ComfyUI finished but produced no media")
    return ref


def _first_image_ref(history_item: dict) -> dict:
    return _first_media_ref(history_item)


PNG_SIG = b"\x89PNG\r\n\x1a\n"
_PNG_TEXT_CHUNKS = {b"tEXt", b"zTXt", b"iTXt"}


def strip_png_text(raw: bytes) -> bytes:
    """Drop PNG text chunks. Comfy embeds the workflow JSON there; Cursor WebFetch
    then saves that JSON as a .png instead of the pixels."""

    if not raw.startswith(PNG_SIG):
        return raw
    out = bytearray(PNG_SIG)
    index = 8
    while index + 8 <= len(raw):
        length = int.from_bytes(raw[index : index + 4], "big")
        chunk_end = index + 12 + length
        if chunk_end > len(raw):
            break
        kind = raw[index + 4 : index + 8]
        if kind not in _PNG_TEXT_CHUNKS:
            out.extend(raw[index:chunk_end])
        index = chunk_end
    return bytes(out)


def fetch_comfy_image(image_ref: dict) -> bytes:
    return fetch_comfy_file(image_ref)


def fetch_comfy_file(file_ref: dict) -> bytes:
    query = urlencode(
        {
            "filename": file_ref.get("filename", ""),
            "subfolder": file_ref.get("subfolder", ""),
            "type": file_ref.get("type", "output"),
        }
    )
    req = Request(f"{COMFY_URL}/view?{query}")
    with urlopen(req, timeout=120) as resp:
        return resp.read()


def _suffix_from_ref(file_ref: dict, default: str) -> str:
    name = str(file_ref.get("filename") or "")
    suffix = Path(name).suffix.lower()
    if suffix in GENERATED_MEDIA_SUFFIXES:
        return suffix
    return default


def _comfy_prompt_active(prompt_id: str) -> Optional[bool]:
    """True when Comfy still has this prompt queued or running.

    None means the queue could not be read. Callers must keep waiting.
    """
    try:
        queue = request_json("GET", f"{COMFY_URL}/queue", timeout=10)
    except (URLError, HTTPError, TimeoutError, OSError, json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(queue, dict):
        return None
    wanted = str(prompt_id)
    for key in ("queue_running", "queue_pending"):
        for item in queue.get(key) or []:
            if isinstance(item, (list, tuple)) and len(item) > 1 and str(item[1]) == wanted:
                return True
            if isinstance(item, dict) and str(
                item.get("prompt_id") or item.get("id") or ""
            ) == wanted:
                return True
    return False


def wait_for_comfy_idle(timeout: float = 1200) -> None:
    """Block while Comfy still has a queued or running prompt."""
    deadline = time.time() + max(0.0, float(timeout))
    while time.time() < deadline:
        if not comfy_up():
            return
        try:
            queue = request_json("GET", f"{COMFY_URL}/queue", timeout=10)
        except (URLError, HTTPError, TimeoutError, OSError, json.JSONDecodeError, TypeError, ValueError):
            time.sleep(0.5)
            continue
        if not isinstance(queue, dict):
            time.sleep(0.5)
            continue
        running = queue.get("queue_running") or []
        pending = queue.get("queue_pending") or []
        if not running and not pending:
            return
        time.sleep(0.5)


def _history_item_for_prompt(history: Any, prompt_id: str) -> Optional[dict]:
    if not isinstance(history, dict):
        return None
    item = history.get(prompt_id)
    if isinstance(item, dict):
        return item
    return None


def _run_comfy_graph(graph: dict, timeout: float, default_suffix: str = ".png") -> tuple[bytes, str]:
    if not comfy_up():
        raise RuntimeError(f"ComfyUI is not running at {COMFY_HOST}:{COMFY_PORT}")
    queued = request_json("POST", f"{COMFY_URL}/prompt", {"prompt": graph}, timeout=30)
    if not isinstance(queued, dict) or not queued.get("prompt_id"):
        raise RuntimeError(f"ComfyUI /prompt failed: {queued}")
    prompt_id = queued["prompt_id"]
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            history = request_json(
                "GET", f"{COMFY_URL}/history/{prompt_id}", timeout=60
            )
        except TimeoutError:
            time.sleep(0.5)
            continue
        except HTTPError:
            # Flux/Qwen checkpoint loads can make Comfy's HTTP briefly fail.
            time.sleep(0.5)
            continue
        except URLError:
            time.sleep(0.5)
            continue
        item = _history_item_for_prompt(history, prompt_id)
        if item:
            ref = _media_ref_if_ready(item)
            if ref:
                raw = fetch_comfy_file(ref)
                suffix = _suffix_from_ref(ref, default_suffix)
                if suffix == ".png":
                    raw = strip_png_text(raw)
                return raw, suffix
            status = item.get("status") or {}
            active = _comfy_prompt_active(prompt_id)
            if status.get("status_str") == "error" and active is False:
                raise RuntimeError(f"ComfyUI job failed: {status}")
            # completed/success with no file yet, or still initializing: keep waiting
        time.sleep(0.5)
    interrupt_comfy()
    raise TimeoutError(f"ComfyUI job {prompt_id} timed out after {timeout:.0f}s")


def generate_image(
    prompt: str,
    size: Optional[str] = "1024x1024",
    seed: int = 0,
    timeout: float = 300,
    source_image: Optional[Path] = None,
    denoise: Optional[float] = None,
) -> bytes:
    from common.image_prompts import rewrite_comfy_prompt

    prompt = rewrite_comfy_prompt(prompt)
    if not comfy_up():
        raise RuntimeError(f"ComfyUI is not running at {COMFY_HOST}:{COMFY_PORT}")
    width, height = parse_size(size)
    if source_image:
        uploaded = upload_input_image(Path(source_image))
        strength = 0.75 if denoise is None else float(denoise)
        graph = build_img2img_prompt(
            prompt,
            uploaded,
            width=width,
            height=height,
            seed=seed,
            denoise=strength,
        )
    elif uses_qwen_image(prompt):
        if not wants_qwen_image(prompt):
            print("  Flux Schnell is not installed; using Qwen-Image")
        timeout = max(timeout, QWEN_IMAGE_TIMEOUT)
        graph = build_qwen_image_prompt(prompt, width=width, height=height, seed=seed)
    else:
        graph = build_prompt(prompt, width=width, height=height, seed=seed)
    raw, _suffix = _run_comfy_graph(graph, timeout, ".png")
    return strip_png_text(raw)


def generate_audio(
    prompt: str,
    *,
    music: Optional[bool] = None,
    seconds: Optional[float] = None,
    seed: int = 0,
    timeout: float = AUDIO_TIMEOUT,
) -> tuple[bytes, str]:
    if not comfy_up():
        raise RuntimeError(f"ComfyUI is not running at {COMFY_HOST}:{COMFY_PORT}")
    use_music = wants_music(prompt) if music is None else bool(music)
    if not stable_audio_ready(music=use_music):
        raise RuntimeError(
            "Stable Audio 3 Small is not installed. Download it from Models."
        )
    require_comfy_nodes("EmptyLatentAudio", "VAEDecodeAudio", "CLIPLoader", "KSampler")
    graph = _apply_audio_save_node(
        build_audio_prompt(prompt, music=use_music, seconds=seconds, seed=seed)
    )
    return _run_comfy_graph(graph, timeout, ".wav")


def generate_video(
    prompt: str,
    size: Optional[str] = WAN_DEFAULT_SIZE,
    seed: int = 0,
    timeout: float = WAN_TIMEOUT,
    source_image: Optional[Path] = None,
) -> tuple[bytes, str]:
    if not comfy_up():
        raise RuntimeError(f"ComfyUI is not running at {COMFY_HOST}:{COMFY_PORT}")
    if not wan_ready():
        raise RuntimeError("Wan 2.2 5B is not installed. Download it from Models.")
    require_comfy_nodes(
        "UNETLoader",
        "Wan22ImageToVideoLatent",
        "CreateVideo",
        "SaveVideo",
        "VAEDecode",
    )
    width, height = parse_wan_size(size)
    uploaded = None
    if source_image:
        uploaded = upload_input_image(Path(source_image))
    graph = _apply_video_save_node(
        build_wan_prompt(
            prompt,
            width=width,
            height=height,
            seed=seed,
            source_image=uploaded,
        )
    )
    return _run_comfy_graph(graph, timeout, ".mp4")


def png_bytes_from_upload(raw: bytes) -> bytes:
    """Turn a PNG/JPEG/WebP/GIF upload into gallery PNG bytes."""
    import io

    from PIL import Image, ImageOps

    data = raw if isinstance(raw, (bytes, bytearray)) else bytes(raw or b"")
    if len(data) > GALLERY_UPLOAD_MAX_BYTES:
        raise ValueError("Image must be under 8 MB.")
    if len(data) < 32:
        raise ValueError("That file is not a valid image.")
    try:
        with Image.open(io.BytesIO(data)) as opened:
            opened.seek(0)
            image = ImageOps.exif_transpose(opened)
            image.load()
            if image.width * image.height > GALLERY_UPLOAD_MAX_PIXELS:
                raise ValueError("Image dimensions are too large.")
            if max(image.width, image.height) > GALLERY_UPLOAD_MAX_EDGE:
                image.thumbnail(
                    (GALLERY_UPLOAD_MAX_EDGE, GALLERY_UPLOAD_MAX_EDGE),
                    Image.Resampling.LANCZOS,
                )
            if image.mode in ("RGBA", "LA") or (
                image.mode == "P" and "transparency" in image.info
            ):
                image = image.convert("RGBA")
            elif image.mode != "RGB":
                image = image.convert("RGB")
            buffer = io.BytesIO()
            image.save(buffer, format="PNG", optimize=True)
            return buffer.getvalue()
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("Upload a PNG, JPEG, WebP, or GIF.") from exc


def save_generated_image(
    raw: bytes, owner: str | None = None, *, as_latest: bool = True, suffix: str = ".png"
) -> Path:
    return save_generated_media(raw, owner=owner, as_latest=as_latest, suffix=suffix)


def save_generated_media(
    raw: bytes,
    owner: str | None = None,
    *,
    as_latest: bool = True,
    suffix: str = ".png",
) -> Path:
    ext = suffix if str(suffix).startswith(".") else f".{suffix}"
    ext = ext.lower()
    if ext not in GENERATED_MEDIA_SUFFIXES:
        ext = ".png"
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    dest = GENERATED_DIR / f"generated-{stamp}-{os.getpid()}{ext}"
    if dest.exists():
        dest = (
            GENERATED_DIR
            / f"generated-{stamp}-{os.getpid()}-{int(time.time() * 1000) % 1000}{ext}"
        )
    if ext == ".png":
        raw = strip_png_text(raw)
    dest.write_bytes(raw)
    if as_latest and ext == ".png":
        latest = GENERATED_DIR / "generated-latest.png"
        latest.write_bytes(raw)
    ensure_gallery_thumb(dest)
    if owner:
        from common.gallery_owners import record_owner

        record_owner(dest.name, owner)
    return dest


def _read_turn() -> dict:
    if not TURN_PATH.exists():
        return {}
    try:
        data = json.loads(TURN_PATH.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}
    return data if isinstance(data, dict) else {}


def begin_image_turn(prompt: str, force_new: bool = False) -> float:
    """Start a new image batch when the user prompt changes.

    The same prompt within 180s reuses the turn so Cursor retries do not
    start another batch. force_new only applies when the prompt text changes
    or the previous turn is older than 180s.
    """
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    now = time.time()
    prev = _read_turn()
    started = float(prev.get("started") or 0)
    same_prompt = (prev.get("prompt") or "") == prompt
    age = now - started if started else 9999
    if same_prompt and started and age < 180:
        return started
    started = now - 0.25
    TURN_PATH.write_text(
        json.dumps({"started": started, "prompt": prompt}),
        encoding="utf-8",
    )
    return started


def turn_images_ready(prompt: str, count: int) -> list[Path]:
    """PNGs already saved for this prompt's current turn (newest last)."""

    prev = _read_turn()
    if (prev.get("prompt") or "") != prompt:
        return []
    started = float(prev.get("started") or 0)
    if not started or time.time() - started > 180:
        return []
    files = recent_generated_files(since=started)
    return files[: max(0, int(count))]


def current_turn_started() -> float:
    started = float(_read_turn().get("started") or 0)
    return started if started else time.time()


def recent_generated_files(
    window_sec: Optional[float] = None,
    since: Optional[float] = None,
) -> list[Path]:
    """Timestamped Flux PNGs for the current request only (not the latest alias)."""
    if not GENERATED_DIR.exists():
        return []
    if since is None:
        since = (time.time() - window_sec) if window_sec is not None else current_turn_started()
    files = []
    for path in GENERATED_DIR.iterdir():
        if not path.is_file() or not path.name.startswith("generated-"):
            continue
        if path.name == "generated-latest.png":
            continue
        if path.suffix.lower() not in GENERATED_MEDIA_SUFFIXES:
            continue
        try:
            if path.stat().st_mtime >= since:
                files.append(path)
        except OSError:
            continue
    files.sort(key=lambda item: item.stat().st_mtime)
    return files


def gallery_page(
    files: list[Path],
    page: int = 1,
    per_page: int = 24,
) -> tuple[list[Path], int, int, int]:
    """Return (slice, page, pages, per_page) for the image gallery."""
    try:
        per_page = int(per_page)
    except (TypeError, ValueError):
        per_page = 24
    per_page = max(6, min(per_page, 60))
    try:
        page = int(page)
    except (TypeError, ValueError):
        page = 1
    pages = max(1, (len(files) + per_page - 1) // per_page) if files else 1
    page = max(1, min(page, pages))
    start = (page - 1) * per_page
    return files[start : start + per_page], page, pages, per_page


def delete_generated_images(
    names: Optional[list[str]] = None, *, delete_all: bool = False
) -> list[str]:
    """Unlink generated-*.png files (and their thumbs). Never deletes other files."""
    if delete_all:
        targets = list(list_generated_files())
        latest = GENERATED_DIR / "generated-latest.png"
        if latest.is_file():
            targets.append(latest)
    else:
        targets = []
        seen: set[str] = set()
        for raw in names or []:
            path = generated_image_path(str(raw))
            if not path or path.name in seen:
                continue
            seen.add(path.name)
            targets.append(path)
    removed: list[str] = []
    for path in targets:
        try:
            path.unlink()
        except OSError:
            continue
        removed.append(path.name)
        thumb = GENERATED_DIR / "thumbs" / f"{path.stem}.jpg"
        try:
            if thumb.is_file():
                thumb.unlink()
        except OSError:
            pass
    if removed:
        from common.gallery_owners import forget_owners

        forget_owners(removed)
    return removed


def list_generated_files() -> list[Path]:
    """All timestamped generated media, newest first. Skips the latest alias."""
    if not GENERATED_DIR.exists():
        return []
    files = []
    for path in GENERATED_DIR.iterdir():
        if not path.is_file():
            continue
        if path.name == "generated-latest.png":
            continue
        if not path.name.startswith("generated-"):
            continue
        if path.suffix.lower() not in GENERATED_MEDIA_SUFFIXES:
            continue
        files.append(path)
    files.sort(key=lambda item: item.stat().st_mtime, reverse=True)
    return files


def public_image_url(
    filename: str = "generated-latest.png",
    bust: bool = True,
    api_base: Optional[str] = None,
    request=None,
) -> str:
    base = (api_base or public_api_base(request)).rstrip("/")
    url = f"{base}/images/{filename}"
    if bust:
        url = f"{url}?t={int(time.time())}"
    return url


# Live saver names: generated-YYYYMMDD-HHMMSS-PID.png (optional extra suffix).
TIMESTAMPED_GENERATED_PNG_RE = re.compile(
    r"^generated-\d{8}-\d{6}-\d+(?:-\d+)?\.(?:png|wav|flac|mp3|mp4|webm)$"
)


def is_public_generated_png(name: str) -> bool:
    """Timestamped gallery files can be fetched without a bearer (coding-PC curl)."""
    return bool(TIMESTAMPED_GENERATED_PNG_RE.match(name or ""))


def generated_image_path(name: str) -> Optional[Path]:
    if name in ("latest", "latest.png"):
        name = "generated-latest.png"
    if "/" in name or "\\" in name or name.startswith("."):
        return None
    suffix = Path(name).suffix.lower()
    if suffix not in GENERATED_MEDIA_SUFFIXES and name != "generated-latest.png":
        return None
    if not name.startswith("generated-"):
        return None
    path = (GENERATED_DIR / name).resolve()
    if path.parent != GENERATED_DIR.resolve() or not path.is_file():
        return None
    return path


def _png_name_for_thumb(name: str) -> str:
    if name.endswith(".jpg"):
        return name[: -len(".jpg")] + ".png"
    return name


def gallery_thumb_href(name: str) -> str:
    """Relative URL for the JPEG preview of a generated-*.png file."""
    stem = Path(name).stem
    return f"thumbs/{stem}.jpg"


def ensure_gallery_thumb(src: Path) -> Optional[Path]:
    """Write a small JPEG next to the gallery so the grid does not load full files."""
    dest = GENERATED_DIR / "thumbs" / f"{src.stem}.jpg"
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.is_file() and dest.stat().st_mtime >= src.stat().st_mtime:
            return dest
        kind = media_kind_for_name(src.name)
        if kind == "video":
            if _ffmpeg_video_thumb(src, dest):
                return dest
            return _placeholder_thumb(dest, "VIDEO")
        if kind == "audio":
            return _placeholder_thumb(dest, "AUDIO")
        from PIL import Image

        tmp = dest.with_name(dest.name + ".tmp")
        with Image.open(src) as im:
            if im.mode == "RGBA":
                bg = Image.new("RGB", im.size, (221, 221, 221))
                bg.paste(im, mask=im.split()[-1])
                rgb = bg
            else:
                rgb = im.convert("RGB")
            rgb.thumbnail((GALLERY_THUMB_MAX, GALLERY_THUMB_MAX))
            rgb.save(tmp, "JPEG", quality=GALLERY_THUMB_QUALITY, optimize=True)
        tmp.replace(dest)
        return dest
    except (OSError, ValueError):
        return None


def _ffmpeg_video_thumb(src: Path, dest: Path) -> bool:
    from shutil import which
    from subprocess import run

    ffmpeg = which("ffmpeg")
    if not ffmpeg:
        return False
    tmp = dest.with_name(dest.name + ".tmp.jpg")
    result = run(
        [
            ffmpeg,
            "-y",
            "-ss",
            "0",
            "-i",
            str(src),
            "-frames:v",
            "1",
            "-vf",
            f"scale={GALLERY_THUMB_MAX}:-2",
            str(tmp),
        ],
        capture_output=True,
        timeout=20,
        check=False,
    )
    if result.returncode != 0 or not tmp.is_file():
        tmp.unlink(missing_ok=True)
        return False
    tmp.replace(dest)
    return True


def _placeholder_thumb(dest: Path, label: str) -> Optional[Path]:
    try:
        from PIL import Image, ImageDraw

        tmp = dest.with_name(dest.name + ".tmp")
        im = Image.new("RGB", (480, 270), (36, 36, 40))
        draw = ImageDraw.Draw(im)
        draw.text((24, 110), label, fill=(220, 220, 220))
        im.save(tmp, "JPEG", quality=GALLERY_THUMB_QUALITY)
        tmp.replace(dest)
        return dest
    except (OSError, ValueError):
        return None


def generated_thumb_path(name: str) -> Optional[Path]:
    """Safe JPEG preview for generated media. Creates the file on first use."""
    src = generated_source_for_thumb(name)
    if not src:
        return None
    return ensure_gallery_thumb(src)


def generated_source_for_thumb(name: str) -> Optional[Path]:
    stem = Path(_png_name_for_thumb(name)).stem
    if stem == "generated-latest":
        return generated_image_path("generated-latest.png")
    for suffix in GENERATED_MEDIA_SUFFIXES:
        path = generated_image_path(f"{stem}{suffix}")
        if path:
            return path
    return None


def latest_generated_still() -> Optional[Path]:
    for path in list_generated_files():
        if path.suffix.lower() == ".png":
            return path
    latest = GENERATED_DIR / "generated-latest.png"
    if latest.is_file():
        return latest
    return None
