"""Apply a model profile to config.yml, optionally asking which one to use."""

from __future__ import annotations

import argparse
import json
import sys
import time
from copy import deepcopy
from pathlib import Path

from ruamel.yaml import YAML

ROOT = Path(__file__).resolve().parent
PROFILES_DIR = ROOT / "model_profiles"
CONFIG_PATH = ROOT / "config.yml"
LAST_PATH = PROFILES_DIR / "last.json"
SETTINGS_MODEL_KEYS = ("vision", "vision_offload")
INTERNAL_PROFILE_STEMS = frozenset({"settings_model"})
CATALOG_PATH = ROOT / "deploy" / "arch" / "models.json"


def is_internal_profile(name: str | None) -> bool:
    """True for sidecar YAML in model_profiles/, not a switchable profile."""
    return str(name or "").strip().lower() in INTERNAL_PROFILE_STEMS


def available_profiles() -> list[str]:
    return sorted(
        path.stem
        for path in PROFILES_DIR.glob("*.yml")
        if not is_internal_profile(path.stem)
    )


PROFILE_META_KEYS = frozenset({"pretty", "local", "thinking_only", "safe_mode"})
LLAMACPP_BACKENDS = frozenset({"llamacpp", "llama.cpp", "llama", "gguf"})
EXL2_BACKENDS = frozenset({"exllamav2", "exl2"})
EXL3_BACKENDS = frozenset({"exllamav3", "exl3"})


def profile_aliases() -> dict[str, str]:
    aliases = {}
    names = available_profiles()
    for index, name in enumerate(names, start=1):
        aliases[str(index)] = name
        aliases[name.upper()] = name
        aliases[name] = name
        aliases[name.lower()] = name
        folder = profile_model_name(name)
        if folder:
            aliases[str(folder).lower()] = name
    return aliases


_yaml_cache: dict[str, tuple[int, int, object]] = {}


def reset_yaml_cache_for_tests() -> None:
    _yaml_cache.clear()


def load_yaml(path: Path):
    yaml = YAML()
    yaml.preserve_quotes = True
    yaml.width = 4096
    path = Path(path)
    try:
        stat = path.stat()
    except OSError:
        with path.open(encoding="utf-8") as handle:
            return yaml, yaml.load(handle)
    key = str(path)
    hit = _yaml_cache.get(key)
    if hit and hit[0] == stat.st_mtime_ns and hit[1] == stat.st_size:
        return yaml, deepcopy(hit[2])
    with path.open(encoding="utf-8") as handle:
        data = yaml.load(handle)
    _yaml_cache[key] = (stat.st_mtime_ns, stat.st_size, data)
    return yaml, data


def save_yaml(yaml: YAML, data, path: Path):
    path = Path(path)
    with path.open("w", encoding="utf-8") as handle:
        yaml.dump(data, handle)
    _yaml_cache.pop(str(path), None)


def last_profile() -> str | None:
    name = _last_data().get("profile")
    return str(name) if name else None


def write_last(name: str):
    data = _last_data()
    data["profile"] = name
    if profile_backend(name) == "llamacpp":
        data["llama"] = name
    else:
        data["exl"] = name
    LAST_PATH.write_text(json.dumps(data), encoding="utf-8")


def is_embedding_folder(folder_name: str) -> bool:
    return "embedding" in (folder_name or "").lower()


def _gguf_in(path: Path) -> list[Path]:
    if path.is_file() and path.suffix.lower() == ".gguf":
        return [path]
    if not path.is_dir():
        return []
    return sorted(path.glob("*.gguf"))


def model_folder_ready(folder_name: str, models_dir: Path | None = None) -> bool:
    if not folder_name or is_embedding_folder(folder_name):
        return False
    return profile_model_folder(folder_name, models_dir=models_dir) is not None


def _gguf_named(base: Path, folder_name: str) -> list[Path]:
    """Find a profile model_name that is a .gguf file, not a models/ folder."""
    target = Path(folder_name).name.lower()
    if not target.endswith(".gguf") or not base.is_dir():
        return []
    try:
        children = list(base.iterdir())
    except OSError:
        return []
    for child in children:
        if child.is_file() and child.name.lower() == target:
            return [child]
        if child.is_dir():
            hit = child / Path(folder_name).name
            if hit.is_file():
                return [hit]
            nested = [item for item in _gguf_in(child) if item.name.lower() == target]
            if nested:
                return nested
    return []


def resolve_gguf_path(folder_name: str, models_dir: Path | None = None) -> Path | None:
    if not folder_name:
        return None
    base = models_dir or (ROOT / "models")
    path = base / folder_name
    files = _gguf_in(path) or _gguf_named(base, folder_name)
    if not files:
        return None
    if len(files) == 1:
        return files[0]
    named = [item for item in files if item.stem.lower() == Path(folder_name).stem.lower()]
    if named:
        return named[0]
    weights = [item for item in files if "mmproj" not in item.name.lower()]
    pool = weights or files
    return max(pool, key=lambda item: item.stat().st_size if item.is_file() else 0)


def profile_model_folder(model_name: str, models_dir: Path | None = None) -> str | None:
    """models/ directory name for a profile model_name (folder or nested .gguf)."""
    raw = str(model_name or "").strip()
    if not raw:
        return None
    base = models_dir or (ROOT / "models")
    path = base / raw
    if path.is_dir() and ((path / "config.json").is_file() or _gguf_in(path)):
        return path.name
    gguf = resolve_gguf_path(raw, models_dir=models_dir)
    if gguf is None:
        return None
    parent = gguf.parent
    try:
        rel = parent.resolve().relative_to(base.resolve())
    except ValueError:
        return parent.name
    if str(rel) in (".", ""):
        return gguf.name
    return rel.parts[0]


def resolve_mmproj_path(folder_name: str, models_dir: Path | None = None) -> Path | None:
    base = models_dir or (ROOT / "models")
    gguf = resolve_gguf_path(folder_name, models_dir=models_dir)
    path = gguf.parent if gguf is not None else (base / folder_name)
    if path.is_file():
        path = path.parent
    if not path.is_dir():
        return None
    hits = sorted(path.glob("*mmproj*.gguf")) + sorted(path.glob("*mmproj*.bin"))
    return hits[0] if hits else None


def _config_quant_method(folder_name: str, models_dir: Path | None = None) -> str:
    path = (models_dir or (ROOT / "models")) / folder_name / "config.json"
    if not path.is_file():
        return ""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return ""
    if not isinstance(data, dict):
        return ""
    cfg = data.get("quantization_config") if isinstance(data.get("quantization_config"), dict) else {}
    return str(cfg.get("quant_method") or data.get("quant_method") or "").lower()


def profile_backend(name: str | None, profile: dict | None = None) -> str:
    """Return llamacpp, exllamav2, or exllamav3."""
    model_cfg: dict = {}
    if profile and isinstance(profile.get("model"), dict):
        model_cfg = dict(profile.get("model") or {})
    elif name:
        path = PROFILES_DIR / f"{name}.yml"
        if path.is_file():
            try:
                _, data = load_yaml(path)
            except Exception:
                data = {}
            model_cfg = dict((data or {}).get("model") or {})
    backend = str(model_cfg.get("backend") or "").strip().lower()
    if backend in LLAMACPP_BACKENDS:
        return "llamacpp"
    if backend in EXL2_BACKENDS:
        return "exllamav2"
    if backend in EXL3_BACKENDS:
        return "exllamav3"
    folder = str(model_cfg.get("model_name") or name or "")
    if folder.lower().endswith(".gguf") or _gguf_in((ROOT / "models") / folder):
        cfg_json = (ROOT / "models") / folder / "config.json"
        if not cfg_json.is_file():
            return "llamacpp"
    quant = _config_quant_method(folder)
    if quant in {"exl2", "gptq"}:
        return "exllamav2"
    return "exllamav3"


def last_exl_profile() -> str | None:
    data = _last_data()
    name = data.get("exl") or data.get("profile")
    if name and profile_backend(str(name)) != "llamacpp":
        return str(name)
    for alias in available_profiles():
        if profile_backend(alias) != "llamacpp":
            return alias
    return None


def last_llama_profile() -> str | None:
    data = _last_data()
    name = data.get("llama")
    if name and profile_backend(str(name)) == "llamacpp":
        return str(name)
    for alias in available_profiles():
        if profile_backend(alias) == "llamacpp":
            return alias
    return None


def _last_data() -> dict:
    if not LAST_PATH.exists():
        return {}
    try:
        data = json.loads(LAST_PATH.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}
    return data if isinstance(data, dict) else {}


def profile_model_name(name: str, profiles_dir: Path | None = None) -> str | None:
    path = (profiles_dir or PROFILES_DIR) / f"{name}.yml"
    if not path.is_file():
        return None
    _, data = load_yaml(path)
    folder = (data.get("model") or {}).get("model_name")
    return str(folder) if folder else None


def ready_llm_folders(models_dir: Path | None = None) -> list[str]:
    base = models_dir or (ROOT / "models")
    if not base.is_dir():
        return []
    found: list[str] = []
    try:
        children = list(base.iterdir())
    except OSError:
        return []
    for child in sorted(children, key=lambda path: path.name.lower()):
        if child.is_dir() and model_folder_ready(child.name, models_dir=base):
            found.append(child.name)
    return found


def profile_for_folder(folder: str, profiles_dir: Path | None = None) -> str | None:
    want = str(folder or "").strip().lower()
    if not want:
        return None
    for path in sorted((profiles_dir or PROFILES_DIR).glob("*.yml")):
        if is_internal_profile(path.stem):
            continue
        raw = profile_model_name(path.stem, profiles_dir=profiles_dir) or ""
        resolved = (profile_model_folder(raw) or raw).strip().lower()
        if resolved == want or raw.lower() == want:
            return path.stem
    return None


def folder_for_choice(name: str | None, models_dir: Path | None = None) -> str | None:
    if not name:
        return None
    folder = profile_model_name(name)
    resolved = profile_model_folder(folder, models_dir=models_dir) if folder else None
    if resolved:
        return resolved
    resolved = profile_model_folder(name, models_dir=models_dir)
    if resolved:
        return resolved
    if model_folder_ready(name, models_dir=models_dir):
        return name
    return None


def _load_catalog(path: Path | None = None) -> dict:
    target = path or CATALOG_PATH
    if not target.is_file():
        return {}
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}
    return data if isinstance(data, dict) else {}


def _id_tokens(raw: str) -> list[str]:
    return [part.strip() for part in (raw or "").replace(" ", ",").split(",") if part.strip()]


def expand_choice_ids(raw: str, catalog: dict | None = None) -> list[str]:
    tokens = _id_tokens(raw)
    data = catalog if catalog is not None else _load_catalog()
    sets = data.get("sets") or {}
    if len(tokens) == 1 and tokens[0] in sets:
        tokens = [str(item) for item in sets[tokens[0]] if item]
    picks = {
        str(row["id"]): [str(item) for item in (row.get("items") or []) if item]
        for row in (data.get("picks") or [])
        if isinstance(row, dict) and row.get("id")
    }
    out: list[str] = []
    seen: set[str] = set()
    for token in tokens:
        pieces = picks.get(token) or [token]
        for piece in pieces:
            if piece not in seen:
                seen.add(piece)
                out.append(piece)
    return out


def catalog_selected_ids(catalog: dict | None = None) -> list[str]:
    data = catalog if catalog is not None else _load_catalog()
    selected = (data.get("sets") or {}).get("selected") or []
    if isinstance(selected, list) and selected:
        return [str(item) for item in selected if item]
    return []


def folder_for_id(
    token: str,
    models_dir: Path | None = None,
    profiles_dir: Path | None = None,
    catalog: dict | None = None,
) -> str | None:
    folder = profile_model_name(token, profiles_dir=profiles_dir)
    resolved = profile_model_folder(folder, models_dir=models_dir) if folder else None
    if resolved:
        return resolved
    item = ((catalog if catalog is not None else _load_catalog()).get("items") or {}).get(token) or {}
    dest = str(item.get("dest") or "")
    if dest.startswith("tabby/models/"):
        name = Path(dest).name
        if model_folder_ready(name, models_dir=models_dir):
            return name
    if token.startswith("local-"):
        for name in ready_llm_folders(models_dir=models_dir):
            safe = "".join(ch if ch.isalnum() or ch in "._-" else "-" for ch in name).strip("-")
            if f"local-{safe}" == token:
                return name
    resolved = profile_model_folder(token, models_dir=models_dir)
    if resolved:
        return resolved
    return None


def first_ready_folder(
    ids: str | None = None,
    models_dir: Path | None = None,
    profiles_dir: Path | None = None,
    catalog: dict | None = None,
) -> str | None:
    """Startup folder from the user's selected ids, else the only LLM on disk."""
    data = catalog if catalog is not None else _load_catalog()
    tokens = expand_choice_ids(ids or "", data)
    if not tokens:
        tokens = catalog_selected_ids(data)
    for token in tokens:
        folder = folder_for_id(
            token, models_dir=models_dir, profiles_dir=profiles_dir, catalog=data
        )
        if folder:
            return folder
    ready = ready_llm_folders(models_dir=models_dir)
    if len(ready) == 1:
        return ready[0]
    return None


def configured_model_name(config_path: Path | None = None) -> str | None:
    path = config_path or CONFIG_PATH
    if not path.is_file():
        return None
    try:
        _, data = load_yaml(path)
    except OSError:
        return None
    folder = ((data or {}).get("model") or {}).get("model_name")
    return str(folder) if folder else None


def _sync_gpu_mode_profile(name: str) -> None:
    status = PROFILES_DIR / "gpu_mode.json"
    try:
        data = json.loads(status.read_text(encoding="utf-8")) if status.is_file() else {}
    except (json.JSONDecodeError, OSError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    if str(data.get("mode") or "llm").lower() == "comfy":
        return
    extra = {key: value for key, value in data.items() if key not in ("mode", "profile")}
    status.write_text(
        json.dumps({"mode": "llm", "profile": name, **extra}, indent=2) + "\n",
        encoding="utf-8",
    )


def apply_bare_model(folder: str):
    if not CONFIG_PATH.exists():
        raise SystemExit(f"Missing {CONFIG_PATH}")
    yaml, config = load_yaml(CONFIG_PATH)
    if not isinstance(config, dict):
        config = {}
    if not isinstance(config.get("model"), dict):
        config["model"] = {}
    config["model"]["model_name"] = folder
    save_yaml(yaml, config, CONFIG_PATH)
    write_last(folder)
    print(f"Using {folder}")
    print(f"  model: {folder}")
    return {"model": {"model_name": folder}}


def apply_startup_folder(folder: str) -> str:
    profile = profile_for_folder(folder)
    if profile:
        apply_profile(profile)
        _sync_gpu_mode_profile(profile)
        return profile
    apply_bare_model(folder)
    _sync_gpu_mode_profile(folder)
    return folder


def seed_install_profile(
    configured_folder: str | None = None,
    ids: str | None = None,
) -> str | None:
    """Point config at an LLM that is actually in models/, not a hardcoded default."""
    folder = configured_folder if configured_folder is not None else configured_model_name()
    if folder and model_folder_ready(folder):
        return last_profile() or profile_for_folder(folder) or folder
    current = last_profile()
    current_folder = folder_for_choice(current)
    if current_folder:
        return apply_startup_folder(current_folder)
    chosen = first_ready_folder(ids=ids)
    if not chosen:
        return None
    return apply_startup_folder(chosen)


def retarget_startup_model(model_name: str | None) -> tuple[str | None, bool]:
    """Return (folder to load, True if config.yml was rewritten)."""
    if model_name and model_folder_ready(model_name):
        return model_name, False
    before = last_profile()
    chosen = seed_install_profile(configured_folder=model_name)
    if not chosen:
        return None, False
    folder = folder_for_choice(chosen) or (
        chosen if model_folder_ready(chosen) else None
    )
    changed = chosen != before or (model_name != folder)
    return folder, changed


def settings_model_path() -> Path:
    return PROFILES_DIR / "settings_model.yml"


def load_settings_model_overrides() -> dict:
    """Vision flags last saved in Settings. Empty until the admin clicks Save."""
    path = settings_model_path()
    if not path.is_file():
        return {}
    _yaml, data = load_yaml(path)
    if not isinstance(data, dict):
        return {}
    return {key: data[key] for key in SETTINGS_MODEL_KEYS if key in data}


def effective_settings_model_overrides(load_kwargs: dict | None = None) -> dict:
    """Sidecar from Settings Save, or config.yml vision:true from a Save that predates the sidecar."""
    overrides = load_settings_model_overrides()
    if overrides:
        return overrides
    src = load_kwargs if isinstance(load_kwargs, dict) else {}
    if src.get("vision") is not True:
        return {}
    out = {"vision": True}
    if "vision_offload" in src:
        out["vision_offload"] = src["vision_offload"]
    return out


def remember_settings_model(updates: dict) -> dict:
    """Persist Settings vision/vision_offload so a later profile switch cannot wipe them."""
    if not isinstance(updates, dict):
        return load_settings_model_overrides()
    current = load_settings_model_overrides()
    changed = False
    for key in SETTINGS_MODEL_KEYS:
        if key not in updates:
            continue
        current[key] = updates[key]
        changed = True
    if not changed:
        return current
    path = settings_model_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    yaml = YAML()
    yaml.preserve_quotes = True
    yaml.width = 4096
    with path.open("w", encoding="utf-8") as handle:
        yaml.dump(current, handle)
    return current


def apply_settings_model_overrides(model_cfg: dict, overrides: dict | None = None) -> dict:
    if not isinstance(model_cfg, dict):
        return model_cfg
    extra = overrides if overrides is not None else load_settings_model_overrides()
    for key, value in extra.items():
        model_cfg[key] = value
    return model_cfg


def sync_settings_overlay(config: dict | None = None) -> None:
    """Write Settings vision flags into the loaded model's tabby_config.yml."""
    overrides = load_settings_model_overrides()
    if not overrides:
        return
    if config is None and CONFIG_PATH.is_file():
        _yaml, config = load_yaml(CONFIG_PATH)
    model = config.get("model") if isinstance(config, dict) else None
    if not isinstance(model, dict):
        return
    model_name = model.get("model_name")
    if not model_name:
        return
    dest = ROOT / "models" / str(model_name) / "tabby_config.yml"
    if dest.is_file():
        yaml, overlay = load_yaml(dest)
        if not isinstance(overlay, dict):
            overlay = {}
        section = overlay.get("model")
        if not isinstance(section, dict):
            section = {}
            overlay["model"] = section
        apply_settings_model_overrides(section, overrides)
        save_yaml(yaml, overlay, dest)
        return
    write_tabby_overlay({"model": {"model_name": model_name, **overrides}})


def write_tabby_overlay(profile: dict):
    """Write per-folder tabby_config.yml so /v1/model/load picks up tool/reasoning settings."""
    model_cfg = dict(profile.get("model") or {})
    apply_settings_model_overrides(model_cfg)
    model_name = model_cfg.pop("model_name", None)
    if not model_name:
        return

    dest = ROOT / "models" / model_name / "tabby_config.yml"
    if not dest.parent.exists():
        print(f"  skip overlay: {dest.parent} does not exist")
        return

    overlay = {"model": model_cfg}
    draft_cfg = profile.get("draft_model")
    if draft_cfg:
        overlay["draft_model"] = dict(draft_cfg)

    yaml = YAML()
    yaml.preserve_quotes = True
    yaml.width = 4096
    with dest.open("w", encoding="utf-8") as handle:
        yaml.dump(overlay, handle)
    print(f"  overlay: {dest}")


def apply_profile(name: str):
    profile_path = PROFILES_DIR / f"{name}.yml"
    if not profile_path.exists():
        raise SystemExit(f"Missing profile: {profile_path}")
    if not CONFIG_PATH.exists():
        raise SystemExit(f"Missing {CONFIG_PATH}")

    _prof_yaml, profile = load_yaml(profile_path)
    pretty = profile.get("pretty") or name
    if profile_backend(name, profile) == "llamacpp":
        write_last(name)
        print(f"Using {pretty}")
        print(f"  model: {(profile.get('model') or {}).get('model_name', name)}")
        return profile

    yaml, config = load_yaml(CONFIG_PATH)

    pretty = profile.pop("pretty", name)
    for key in list(profile):
        if key in PROFILE_META_KEYS or not isinstance(profile.get(key), dict):
            profile.pop(key, None)
    model_now = config.get("model") if isinstance(config, dict) else None
    overrides = effective_settings_model_overrides(
        model_now if isinstance(model_now, dict) else None
    )
    if isinstance(profile.get("model"), dict):
        apply_settings_model_overrides(profile["model"], overrides)
    write_tabby_overlay(profile)
    for section, values in profile.items():
        if not isinstance(values, dict):
            raise SystemExit(
                f"Profile {name}: '{section}' must be a section of key/value pairs, "
                f"got {type(values).__name__}"
            )
        if section not in config or config[section] is None:
            config[section] = {}
        for key, value in values.items():
            config[section][key] = value
    if overrides:
        if not isinstance(config.get("model"), dict):
            config["model"] = {}
        apply_settings_model_overrides(config["model"], overrides)

    save_yaml(yaml, config, CONFIG_PATH)
    write_last(name)
    print(f"Using {pretty}")
    print(f"  model: {profile.get('model', {}).get('model_name', name)}")
    return profile


def disable_profile_vision(name: str, *, apply: bool = True) -> dict:
    """Turn vision off on a profile and optionally re-apply it (overlay + config.yml)."""
    profile_path = PROFILES_DIR / f"{name}.yml"
    if not profile_path.is_file():
        raise SystemExit(f"Missing profile: {profile_path}")

    yaml, data = load_yaml(profile_path)
    if not isinstance(data, dict):
        raise SystemExit(f"Profile {name} is empty")
    model_cfg = data.get("model")
    if not isinstance(model_cfg, dict):
        model_cfg = {}
        data["model"] = model_cfg
    model_cfg["vision"] = False
    remember_settings_model({"vision": False})
    pretty = str(data.get("pretty") or name)
    if "vision off" not in pretty.lower():
        from common.switch_times import gpu_label
        from common.vision_defaults import pretty_with_vision_note

        data["pretty"] = pretty_with_vision_note(pretty, False, gpu_label())
    save_yaml(yaml, data, profile_path)
    if apply:
        return apply_profile(name)
    return data


def timed_input(prompt: str, timeout: float, default: str) -> str:
    """Read a line. If nothing is typed before timeout, return default."""
    print(prompt, end="", flush=True)
    if sys.platform == "win32":
        import msvcrt

        chars: list[str] = []
        deadline = time.monotonic() + timeout
        while True:
            if msvcrt.kbhit():
                ch = msvcrt.getwch()
                if ch in ("\r", "\n"):
                    print()
                    return "".join(chars).strip() or default
                if ch == "\x08":
                    if chars:
                        chars.pop()
                        sys.stdout.write("\b \b")
                        sys.stdout.flush()
                    continue
                if ch in ("\x00", "\xe0"):
                    msvcrt.getwch()
                    continue
                if ch == "\x03":
                    raise KeyboardInterrupt
                chars.append(ch)
                sys.stdout.write(ch)
                sys.stdout.flush()
                continue
            if not chars and time.monotonic() >= deadline:
                print()
                return default
            time.sleep(0.05)

    import select

    ready, _, _ = select.select([sys.stdin], [], [], timeout)
    if ready:
        return sys.stdin.readline().strip() or default
    print()
    return default


def ask_profile() -> str:
    names = available_profiles()
    current = last_profile() if last_profile() in names else (names[0] if names else "qwen")
    print()
    print("Which model?")
    print()
    for index, name in enumerate(names, start=1):
        _, data = load_yaml(PROFILES_DIR / f"{name}.yml")
        pretty = data.get("pretty", name)
        print(f"  {index}) {pretty}  [{name}]")
    print()
    default_key = str(names.index(current) + 1) if current in names else "1"
    raw = timed_input(
        f"Input [{default_key}] ({current}, auto in 5s)> ",
        timeout=5,
        default="",
    ).strip()
    if not raw:
        print(f"No choice. Using {current}.")
        return current
    aliases = profile_aliases()
    name = aliases.get(raw) or aliases.get(raw.upper()) or aliases.get(raw.lower())
    if not name:
        print("Invalid choice. Keeping the last model.")
        return current
    return name


def main():
    names = available_profiles()
    parser = argparse.ArgumentParser(description="Select a TabbyAPI model profile")
    parser.add_argument("profile", nargs="?", choices=names)
    parser.add_argument("--ask", action="store_true", help="Prompt even if a profile is given")
    parser.add_argument(
        "--seed-installed",
        action="store_true",
        help="Point startup at an LLM folder that is actually in models/",
    )
    parser.add_argument(
        "--ids",
        default="",
        help="Installer pick ids (same as TABBY_MODELS). Used with --seed-installed",
    )
    args = parser.parse_args()

    if args.seed_installed:
        name = seed_install_profile(ids=args.ids or None)
        if name:
            print(f"Startup profile: {name}")
        else:
            print("No installed LLM; API will start without a model.")
        return 0

    name = args.profile
    if args.ask or not name:
        if sys.stdin.isatty():
            name = ask_profile()
        else:
            name = name or last_profile() or "qwen"
            print(f"No TTY; using {name}")

    apply_profile(name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
