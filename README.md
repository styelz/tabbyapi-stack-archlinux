# tabbyapi-stack

A self-hosted coding assistant, web workspace, and image generator for an Arch Linux machine with an NVIDIA GPU.

Use it from Cursor, VS Code, Continue, Cline, another OpenAI-compatible client, or the built-in browser IDE. Editors keep their own tools and files. Prompts, project files, and generated images stay on hardware you control.

## Install

**New machine:** boot the [TSOS installer ISO](iso/README.md). The installer starts on its own.

**Official Arch live USB:**

```bash
curl https://tiny.ee/tsos-installer.sh | bash
```

**Already running Arch** (NVIDIA GPU, internet). Run as your user, not root:

```bash
sudo pacman -S --needed git
git clone https://github.com/styelz/tabbyapi-stack-archlinux.git "$HOME/tabbyapi-stack"
cd "$HOME/tabbyapi-stack"
bash install.sh
```

The menu defaults to **Simple** (timezone, LAN access, minimal coding and image models from Hugging Face, plus GPU-compatible optional models with disk-size estimates). The default is Qwen 9B, the CPU embedder, and Qwen-Image (~29 GiB of weights); 8 GB GPUs use Flux instead. Choose **Advanced** for encryption, full model control, bind address, public URL, reverse SSH, Omarchy, auto-update, or to turn the screensaver off. **Restore from backup** reuses a Status / `tsctl` stack backup (models plus any saved config, users, and chats) and, on the ISO, only asks which disk to wipe.

Re-run is safe: existing weights are skipped. USB caches, unattended install, and recovery: [Arch install guide](tabbyAPI/deploy/arch/README.md).

## What you get

- An OpenAI-compatible API for local chat, tool use, vision, and embeddings
- Switchable language-model profiles tuned for a 12 GB NVIDIA card
- Flux Schnell and Qwen-Image through ComfyUI, plus optional Stable Audio 3 Small and Wan 2.2 5B packs for short SFX/music and ~3 s clips
- A browser UI with Chat, Code, Status, Models, Gallery, Logs, and user accounts

The language model and ComfyUI share one GPU. The stack unloads one before starting the other. The CPU embedding model can stay loaded.

## Start and sign in

The API starts at boot, even before login.

```bash
curl -sS http://127.0.0.1:5000/health
systemctl --user status tabbyapi
tsctl status
```

Open `http://127.0.0.1:5000/v1/ui` on the GPU host (or `/v1/ui` under a public URL you configured). Sign in with the Linux account that installed the stack.

That first account is the administrator. **Users** creates extra Tabby-only accounts (not Linux users). Chats, Code projects, and images are per account. Each account can **Download backup** / **Restore backup** from the account menu.

## Browser UI

**Chat** is the same Chat Completions pipeline as an editor, without file tools. **Code** is a project folder on this host (Monaco, file tools, preview, container terminal). **Agent** can write; **Ask** and **Plan** only inspect. A page-plus-images job streams the file writes, then collapses that transcript and shows live image generation.

## Safe Mode

Administrators can turn **Safe Mode** on or off for a model on the **Models** page (Safe Mode On/Off beside Vision). The flag is stored on that profile as `safe_mode: true`. Missing or false keeps the usual behavior. Shipped profiles start unrestricted. Chat and Code show **Safe Mode ON** while that loaded model is serving. Switching models applies the destination profile’s flag.

Safe Mode is a chat/tool policy, not a weight sandbox. It does not isolate model loading, native parsers, or the operating system. Prompt text and the chat template cannot turn it off.

A split GGUF needs every shard in the same folder (`…-00001-of-00002.gguf` plus `…-00002-of-00002.gguf`). llama.cpp loads that set from the first shard, even when a later shard is the largest file. The Models download page lists those Hugging Face or ModelScope file locations. If a shard is missing, the folder stays Incomplete and llama.cpp stops instead of restarting in a loop.

When Safe Mode is on for the loaded model:

- Chat stays text-only. Markdown and code fences come back as text.
- `POST /v1/chat/completions` drops request tools and response `tool_calls`, including Read, Grep, List, and Glob. Editors do not receive model-initiated tool calls.
- Code **Agent** is refused. Write, Shell, and GenerateImage / GenerateAudio / GenerateVideo are refused.
- **Ask** and **Plan** can still read the Code workspace.
- User-typed phrases still work, including `switch to qwen`, `restart`, and `generate an image…`.
- Switching to an unrestricted model restores tools.

| Page | What it is for |
|---|---|
| **Status** | Profile, GPU mode, queue, health, restart, updates, stack backup |
| **Models** | Administrator: search Hugging Face, Alibaba Qwen, or ModelScope for EXL2/EXL3/GGUF, see GGUF shard files and Hub locations, download catalog LLMs, Flux/Qwen-Image, and optional audio/video packs, delete unused weights |
| **Gallery** | Generated images, audio, and video (administrators see every account) |
| **Logs** | TabbyAPI and ComfyUI output |
| **Users** | Administrator: create, reset, or delete Tabby accounts |
| **Settings** | Administrator: `config.yml`, `tabby.env`, screensaver, GPU. Shell: `tsctl` (`start|stop|restart|status`) |

<img width="1919" height="1122" alt="Chat" src="https://github.com/user-attachments/assets/03456b83-b6a5-46e9-a96f-9d752ed34fdb" />

<img width="1919" height="1123" alt="Code" src="https://github.com/user-attachments/assets/11dca1dd-7036-4a11-9c12-043e417014e7" />

<img width="1919" height="1123" alt="Status" src="https://github.com/user-attachments/assets/1b7ab6fe-6a12-4947-b1bd-23bae0175447" />

## Connect an editor

| Setting | Value |
|---|---|
| Base URL | `http://<gpu-host>:5000/v1` on a trusted LAN/Tailscale network, or your HTTPS `/v1` URL |
| Model name | `gpt-4o` |
| API key | Your UI login password |

Leave the model name as **`gpt-4o`**. It is only a label so editors keep tool support; inference still uses the local profile from `list models` or Status. Do not send Tabby workspace tools from an editor.

Some clients require HTTPS. Advanced install can set a reverse SSH tunnel to a host that already has a certificate. Details: [Arch install guide](tabbyAPI/deploy/arch/README.md).

![Using help, switching models, generating an image, and building a page](docs/ide-chat.gif)

## Commands

Send the whole message as the command (`switch to qwen`, or `please switch to qwen`).

| Message | Result |
|---|---|
| `help` | In-chat user guide |
| `list models` | Installed profiles; marks the loaded one |
| `restart` | Restart the API; reload the last language model |
| `switch to qwen` | Everyday coding profile |
| `switch to qwen35` / `switch to qwen36` | Larger profile for long or difficult work |
| `switch to gemma` / `switch to gemma26` | General-purpose profile |
| `switch to glm` | Thinking chat (no coding tools) |
| `switch to comfy` / `switch to flux` | Unload the language model; start image, audio, or short video generation |
| `switch to llm` | Stop ComfyUI; restore the last language model |

Only installed profiles appear in `list models`. On an RTX 4070 Ti 12 GB, a warm switch is about 15 seconds to 3 minutes. First boot can take longer while Triton compiles.

## Images

```text
generate an image of a neon diner on a rainy street at night
```

The GPU moves to ComfyUI, the image URL comes from this same server (including any reverse-proxy prefix such as `/openai/v1`), then the previous language model reloads. For several images in a row: `switch to comfy`, send prompts, then `switch to qwen`.

- Flux Schnell is the default for photos and drafts.
- Prefix `qwen-image:` for logos, posters, or readable text.
- Attach a photo in the same message for Flux img2img.
- Files also appear in **Gallery**.

`POST /v1/images/generations` returns `b64_json` and a URL (including any reverse-proxy prefix). Editor agents that mix pages and images: [AGENTS.md](AGENTS.md).

## Audio and video

Optional Models-page packs (not Simple install). Short clips on 12 GB; longer or 720p jobs may run out of VRAM.

```text
generate audio of rain on a tin roof
music: lo-fi beat with warm piano
generate a video of a red bicycle rolling down a cobblestone street
animate this
```

`POST /v1/audio/generations` and `POST /v1/videos/generations` use the same wait-until-files-exist contract as images (`b64_json` + `url`). Video defaults to 640×640, 81 frames. Then `switch to qwen`.

## Update

On the GPU host:

```bash
tsctl updates git          # or: bash "$HOME/tabbyapi-stack/update.sh" --git
tsctl updates all          # pull, deps, and restart
```

**Update git** pulls code. It does not rebuild the Code sandbox image or refresh Python deps. After the pull, Status (or `update.sh`) offers Restart or Skip; the API only needs a bounce when Python it already loaded changed. The TTY screensaver restarts on its own if `tabby-saver.py` or its unit changed in that pull. **Update all** also refreshes dependencies, rebuilds a missing sandbox image, and restarts. Status and the **tsctl Updates** menu can do the same. Auto-update (default every 7 days) runs Update all when the API is idle; **Settings → Updates** or `tsctl updates disable` turns it off. Config, `tabby.env`, weights, and the venv stay. This is not a full Arch upgrade.

## More

- [Arch install and troubleshooting](tabbyAPI/deploy/arch/README.md)
- [Editor and agent notes](AGENTS.md)
- [Upstream TabbyAPI](tabbyAPI/README.md)

## License

TabbyAPI is [AGPL-3.0](LICENSE), matching [upstream TabbyAPI](https://github.com/theroyallab/tabbyAPI). ComfyUI, custom nodes, and model weights keep their own licenses.
