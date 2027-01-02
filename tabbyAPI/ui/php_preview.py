"""Run a Code-mode PHP project in that chat's container and proxy preview hits.

Static HTML preview still serves files from disk. A workspace with ``.php``
files starts ``php -S`` inside the chat sandbox (cwd ``/work``) and the
preview route forwards the browser request there, so ``index.php`` executes
instead of downloading as source. The PHP process is per chat: another
workspace cannot see this project's files.
"""

from __future__ import annotations

import socket
import threading
import time
from urllib.parse import urljoin, urlparse

import httpx

from ui import codebox

PHP_PORT = 8765
PHP_START_WAIT_S = 12
PHP_INSTALL_TIMEOUT_S = 180
_HOP_HEADERS = frozenset(
    {
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailers",
        "transfer-encoding",
        "upgrade",
        "content-encoding",
        "content-length",
        "host",
    }
)

_lock = threading.Lock()
_ready: dict[tuple[str, str], str] = {}


class PhpPreviewError(RuntimeError):
    pass


def drop_chat(username: str, chat_id: str) -> None:
    with _lock:
        _ready.pop((username, chat_id), None)


def drop_user(username: str) -> None:
    with _lock:
        dead = [key for key in _ready if key[0] == username]
        for key in dead:
            _ready.pop(key, None)


def looks_like_html(content_type: str, body: bytes) -> bool:
    ctype = str(content_type or "").lower()
    if "html" in ctype:
        return True
    start = body.lstrip()[:32].lower()
    return start.startswith(b"<!doctype html") or start.startswith(b"<html")


def preview_prefix(request_path: str, rel: str) -> str:
    """Path prefix that keeps rewritten URLs on this preview token."""
    path = str(request_path or "")
    tail = str(rel or "").lstrip("/")
    if tail and path.endswith("/" + tail):
        return path[: -(len(tail) + 1)]
    if tail and path.endswith(tail):
        return path[: -len(tail)].rstrip("/")
    return path.rstrip("/")


def rewrite_location(location: str, *, prefix: str, backend: str) -> str:
    raw = str(location or "").strip()
    if not raw:
        return raw
    parsed = urlparse(raw)
    backend_parsed = urlparse(backend)
    if parsed.scheme and parsed.netloc:
        if parsed.hostname not in {
            backend_parsed.hostname,
            "127.0.0.1",
            "localhost",
            "0.0.0.0",
        }:
            return raw
        path = parsed.path or "/"
        query = f"?{parsed.query}" if parsed.query else ""
        frag = f"#{parsed.fragment}" if parsed.fragment else ""
        return f"{prefix}{path}{query}{frag}"
    if raw.startswith("/"):
        return f"{prefix}{raw}"
    return raw


def rewrite_cookie_path(value: str, prefix: str) -> str:
    parts = [part.strip() for part in str(value or "").split(";")]
    if not parts:
        return value
    out = [parts[0]]
    saw_path = False
    for part in parts[1:]:
        if part.lower().startswith("path="):
            saw_path = True
            current = part.split("=", 1)[1].strip() or "/"
            if current == "/":
                out.append(f"Path={prefix}/")
            else:
                out.append(part)
        else:
            out.append(part)
    if not saw_path:
        out.append(f"Path={prefix}/")
    return "; ".join(out)


def _php_listening(ip: str) -> bool:
    if not ip:
        return False
    try:
        with socket.create_connection((ip, PHP_PORT), timeout=0.4):
            return True
    except OSError:
        return False


def _php_installed(username: str, chat_id: str) -> bool:
    code, _output = codebox.run_shell(
        username, chat_id, "command -v php >/dev/null", timeout=20
    )
    return code == 0


def _install_php(username: str, chat_id: str) -> None:
    # The sandbox remounts /etc/passwd as the Tabby login, but leaves the
    # image /etc/shadow (uid 1000 is locked `node`). sudo then fails PAM
    # account validation and asks for a password, even with NOPASSWD apt.
    # Preview installs php-cli as container root instead.
    code, output = codebox.run_shell(
        username,
        chat_id,
        "apt-get update && DEBIAN_FRONTEND=noninteractive "
        "apt-get install -y --no-install-recommends php-cli",
        timeout=PHP_INSTALL_TIMEOUT_S,
        as_root=True,
    )
    if code != 0 or not _php_installed(username, chat_id):
        detail = (output or "php-cli install failed").strip()
        raise PhpPreviewError(detail[:800] or "PHP is not available in this chat container.")


def ensure_php_server(username: str, chat_id: str) -> str:
    """Start this chat's PHP preview server. Returns the container IP."""
    try:
        codebox.ensure_container(username, chat_id)
    except codebox.CodeboxError as exc:
        raise PhpPreviewError(str(exc)) from exc
    ip = codebox.container_ip(username, chat_id)
    key = (username, chat_id)
    with _lock:
        cached = _ready.get(key)
    if cached and cached == ip and _php_listening(ip):
        return ip
    if not _php_installed(username, chat_id):
        _install_php(username, chat_id)
    if not _php_listening(ip):
        try:
            codebox.exec_detached(
                username,
                chat_id,
                [
                    "bash",
                    "-lc",
                    f"php -S 0.0.0.0:{PHP_PORT} -t /work >/tmp/tabby-php-preview.log 2>&1",
                ],
            )
        except codebox.CodeboxError as exc:
            raise PhpPreviewError(str(exc)) from exc
        deadline = time.time() + PHP_START_WAIT_S
        while time.time() < deadline:
            ip = codebox.container_ip(username, chat_id) or ip
            if _php_listening(ip):
                break
            time.sleep(0.15)
        else:
            raise PhpPreviewError("PHP preview did not start in this chat container.")
    with _lock:
        _ready[key] = ip
    return ip


def _forward_headers(headers: dict[str, str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for key, value in headers.items():
        if key.lower() in _HOP_HEADERS:
            continue
        out[key] = value
    return out


def proxy_php(
    *,
    username: str,
    chat_id: str,
    method: str,
    rel: str,
    query: str,
    headers: dict[str, str],
    body: bytes,
    request_path: str,
) -> tuple[int, dict[str, str], bytes]:
    ip = ensure_php_server(username, chat_id)
    backend = f"http://{ip}:{PHP_PORT}"
    path = "/" + str(rel or "").lstrip("/")
    url = urljoin(backend + "/", path.lstrip("/"))
    if query:
        url = f"{url}?{query}"
    prefix = preview_prefix(request_path, rel)
    try:
        with httpx.Client(timeout=30.0, follow_redirects=False) as client:
            reply = client.request(
                method.upper(),
                url,
                headers=_forward_headers(headers),
                content=body or None,
            )
    except httpx.HTTPError as exc:
        drop_chat(username, chat_id)
        raise PhpPreviewError("PHP preview is not reachable.") from exc
    out_headers: dict[str, str] = {}
    for key, value in reply.headers.items():
        lower = key.lower()
        if lower in _HOP_HEADERS:
            continue
        if lower == "location":
            out_headers[key] = rewrite_location(value, prefix=prefix, backend=backend)
            continue
        if lower == "set-cookie":
            out_headers[key] = rewrite_cookie_path(value, prefix)
            continue
        out_headers[key] = value
    return reply.status_code, out_headers, reply.content
