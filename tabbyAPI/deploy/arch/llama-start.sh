#!/bin/bash
set -euo pipefail
TABBY_DIR="${TABBY_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
ENV_FILE="${LLAMA_ENV_FILE:-$TABBY_DIR/model_profiles/llama.env}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi
SERVER="${LLAMA_SERVER:-}"
if [[ -z "$SERVER" || ! -x "$SERVER" ]]; then
  for candidate in \
    "${LLAMA_DIR:-}/llama-server" \
    "${LLAMA_DIR:-}/build/bin/llama-server" \
    "$(dirname "$TABBY_DIR")/llama.cpp/llama-server" \
    "$(dirname "$TABBY_DIR")/llama.cpp/build/bin/llama-server"
  do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      SERVER="$candidate"
      break
    fi
  done
fi
if [[ -z "$SERVER" ]]; then
  SERVER="$(command -v llama-server || true)"
fi
if [[ -z "$SERVER" || ! -x "$SERVER" ]]; then
  echo "llama-server binary not found. Set LLAMA_SERVER or install llama.cpp." >&2
  exit 1
fi
if [[ -z "${LLAMA_MODEL:-}" ]]; then
  echo "LLAMA_MODEL is not set. Switch to a GGUF profile first." >&2
  exit 1
fi
if [[ ! -f "$LLAMA_MODEL" ]]; then
  echo "GGUF missing: $LLAMA_MODEL" >&2
  exit 1
fi
# Split GGUFs need every shard beside the first file. A missing 00002 makes
# llama-server exit immediately; fail here so systemd is not left looping.
# llama.cpp also refuses to load shard 00002 even when every file is present.
LLAMA_MODEL="$(python3 - "$LLAMA_MODEL" <<'PY'
import re, sys
from pathlib import Path
path = Path(sys.argv[1])
match = re.match(r"^(?P<stem>.+)-(?P<index>\d{5})-of-(?P<total>\d{5})\.gguf$", path.name, re.I)
if match:
    total = int(match.group("total"))
    stem = match.group("stem")
    missing = [
        f"{stem}-{index:05d}-of-{total:05d}.gguf"
        for index in range(1, total + 1)
        if not (path.parent / f"{stem}-{index:05d}-of-{total:05d}.gguf").is_file()
    ]
    if missing:
        print("Split GGUF is missing: " + ", ".join(missing), file=sys.stderr)
        raise SystemExit(1)
    first = path.parent / f"{stem}-00001-of-{total:05d}.gguf"
    if first.is_file():
        path = first
print(path)
PY
)"
if [[ -n "${LLAMA_MMPROJ:-}" && "${LLAMA_MMPROJ}" != /* && -f "$(dirname "$LLAMA_MODEL")/${LLAMA_MMPROJ}" ]]; then
  LLAMA_MMPROJ="$(dirname "$LLAMA_MODEL")/${LLAMA_MMPROJ}"
fi
ARGS=(
  --host "${LLAMA_HOST:-127.0.0.1}"
  --port "${LLAMA_PORT:-5002}"
  --alias "${LLAMA_ALIAS:-gpt-4o}"
  --jinja
  -m "$LLAMA_MODEL"
  -c "${LLAMA_CTX:-32768}"
)
# -1 / empty / 999 used to mean "all layers". llama.cpp now treats an explicit
# ngl as pinned, which disables --fit and OOMs a 32k KV cache on 12 GB.
ngl="${LLAMA_NGL:-auto}"
if [[ -z "$ngl" || "$ngl" == "-1" || "$ngl" == "999" ]]; then
  ngl=auto
fi
ARGS+=(-ngl "$ngl")
# Exclusive GPU: one slot. llama.cpp --parallel auto opened 4x 32k KV on
# qwen38guff, then spilled into --cache-ram (default 8 GiB) until the
# 32 GB host locked. VRAM stayed ~85%. Disk swap is an OOM cushion only;
# do not put the KV cache in RAM. Small batches keep CPU-offload graphs
# from allocating a second huge arena during a long reply, and they let
# Stop interrupt prefill between chunks instead of waiting out a 512-token
# llama_decode.
ARGS+=(
  --parallel "${LLAMA_PARALLEL:-1}"
  --fit "${LLAMA_FIT:-on}"
  --fit-target "${LLAMA_FIT_TARGET:-2048}"
  --flash-attn "${LLAMA_FLASH_ATTN:-on}"
  --cache-type-k "${LLAMA_CACHE_K:-q8_0}"
  --cache-type-v "${LLAMA_CACHE_V:-q8_0}"
  --cache-ram "${LLAMA_CACHE_RAM:-0}"
  --batch-size "${LLAMA_BATCH:-64}"
  --ubatch-size "${LLAMA_UBATCH:-32}"
)
if [[ "${LLAMA_KV_UNIFIED:-on}" != "off" && "${LLAMA_KV_UNIFIED:-on}" != "0" ]]; then
  ARGS+=(--kv-unified)
fi
if [[ -n "${LLAMA_MMPROJ:-}" ]]; then
  ARGS+=(--mmproj "$LLAMA_MMPROJ")
fi
if [[ -n "${LLAMA_CHAT_TEMPLATE:-}" ]]; then
  ARGS+=(--chat-template "$LLAMA_CHAT_TEMPLATE")
fi
exec "$SERVER" "${ARGS[@]}"
