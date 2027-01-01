function mountModels(root) {
  root.innerHTML = `
    <div class="models-page">
      <div class="page-head">
        <div>
          <h1>Models</h1>
          <p class="page-sub">Library on this host, Hugging Face, Alibaba Qwen, and ModelScope.</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn" id="models-refresh">Refresh</button>
        </div>
      </div>
      <div class="models-job" id="models-job" hidden>
        <div class="models-job-copy">
          <strong id="models-job-title">Download</strong>
          <span class="muted" id="models-job-msg"></span>
        </div>
        <div class="models-job-bar" aria-hidden="true">
          <span id="models-job-fill"></span>
        </div>
        <span class="models-job-pct" id="models-job-pct">0%</span>
        <button type="button" class="btn" id="models-job-cancel" data-action="cancel">Cancel</button>
      </div>
      <p class="error" id="models-error" hidden></p>
      <p class="muted" id="models-ok" hidden></p>
      <div class="models-layout">
        <section class="card models-pane">
          <div class="models-pane-head">
            <h2>Library</h2>
            <span class="muted" id="models-disk"></span>
          </div>
          <p class="muted" id="models-lib-empty" hidden>No models in the catalog yet.</p>
          <div class="models-lib" id="models-lib-body"></div>
        </section>
        <section class="card models-pane">
          <div class="models-pane-head">
            <h2>Discover</h2>
            <span class="muted" id="models-token-hint"></span>
          </div>
          <form class="models-search" id="models-search-form">
            <input id="models-q" type="search" placeholder="Search Hugging Face or paste org/repo" autocomplete="off" />
            <div class="range-bar models-source" role="group" aria-label="Source">
              <button type="button" class="range-seg is-active" data-source="hf">Hugging Face</button>
              <button type="button" class="range-seg" data-source="alibaba">Alibaba Qwen</button>
              <button type="button" class="range-seg" data-source="modelscope">ModelScope</button>
            </div>
            <div class="range-bar models-format" role="group" aria-label="Format">
              <button type="button" class="range-seg is-active" data-format="exl3">EXL3</button>
              <button type="button" class="range-seg" data-format="exl2">EXL2</button>
              <button type="button" class="range-seg" data-format="gguf">GGUF</button>
            </div>
            <button class="btn primary" type="submit">Search</button>
          </form>
          <div id="models-results" class="models-results"></div>
        </section>
      </div>
    </div>
  `;

  const err = root.querySelector("#models-error");
  const ok = root.querySelector("#models-ok");
  const jobEl = root.querySelector("#models-job");
  const jobTitle = root.querySelector("#models-job-title");
  const jobMsg = root.querySelector("#models-job-msg");
  const jobFill = root.querySelector("#models-job-fill");
  const jobPct = root.querySelector("#models-job-pct");
  const jobCancel = root.querySelector("#models-job-cancel");
  const diskEl = root.querySelector("#models-disk");
  const tokenHint = root.querySelector("#models-token-hint");
  const libBody = root.querySelector("#models-lib-body");
  const libEmpty = root.querySelector("#models-lib-empty");
  const resultsEl = root.querySelector("#models-results");
  const searchForm = root.querySelector("#models-search-form");
  const queryInput = root.querySelector("#models-q");
  let format = "exl3";
  let source = "hf";
  let pollTimer = 0;
  let hideTimer = 0;
  let paused = false;
  let lastJobId = "";
  let paintedJobId = "";
  let loading = false;
  let hfAlias = "";
  let hfPretty = "";
  let repoSeq = 0;
  let contextChoices = [];
  const JOB_DONE_TTL_MS = 90 * 1000;
  const JOB_DONE_HIDE_MS = 8 * 1000;
  const JOB_DISMISS_KEY = "tabby-models-dismissed-job";

  function showError(message) {
    err.hidden = !message;
    err.textContent = message || "";
    if (message) ok.hidden = true;
  }

  function showOk(message) {
    ok.hidden = !message;
    ok.textContent = message || "";
    if (message) err.hidden = true;
  }

  function destFolderHint(row) {
    const dests = row.dests || [];
    const folders = [];
    dests.forEach((dest) => {
      const match = String(dest).replace(/\\/g, "/").match(/models\/([^/]+)\//);
      const folder = match ? match[1] : "";
      if (folder && !folders.includes(folder)) folders.push(folder);
    });
    return folders.join(", ");
  }

  function kindLabel(kind) {
    if (kind === "image") return "Image";
    if (kind === "audio") return "Audio";
    if (kind === "video") return "Video";
    if (kind === "embed") return "Embed";
    return "LLM";
  }

  function timeAgo(iso) {
    if (!iso) return "";
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "";
    const days = Math.floor((Date.now() - t) / 86400000);
    if (days <= 0) return "today";
    if (days < 30) return `${days}d ago`;
    if (days < 365) return `${Math.floor(days / 30)}mo ago`;
    return `${Math.floor(days / 365)}y ago`;
  }

  function jobBusy(job) {
    const status = job && job.status;
    return status === "queued" || status === "running" || status === "cancelling";
  }

  function jobTerminal(job) {
    const status = job && job.status;
    return status === "done" || status === "error" || status === "cancelled";
  }

  function jobUpdatedAt(job) {
    const t = Date.parse((job && (job.updated_at || job.started_at)) || "");
    return Number.isFinite(t) ? t : 0;
  }

  function dismissedJobId() {
    try {
      return sessionStorage.getItem(JOB_DISMISS_KEY) || "";
    } catch (_exc) {
      return "";
    }
  }

  function rememberDismissed(id) {
    try {
      if (id) sessionStorage.setItem(JOB_DISMISS_KEY, id);
    } catch (_exc) {
      /* ignore quota / private mode */
    }
  }

  function jobIsFresh(job) {
    const t = jobUpdatedAt(job);
    return t > 0 && Date.now() - t < JOB_DONE_TTL_MS;
  }

  function shouldPaintJob(job) {
    if (!job) return false;
    if (jobBusy(job)) return true;
    if (!jobTerminal(job)) return false;
    if (job.id && job.id === dismissedJobId()) return false;
    return jobIsFresh(job);
  }

  function clearHideTimer() {
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = 0;
  }

  function dismissPaintedJob() {
    clearHideTimer();
    if (paintedJobId) rememberDismissed(paintedJobId);
    jobEl.hidden = true;
    paintedJobId = "";
  }

  function syncDownloadTask(job) {
    if (!window.TabbyTasks || !job || !job.id) return;
    const tid = "download:" + job.id;
    if (jobBusy(job)) {
      const total = Number(job.bytes_total) || 0;
      const done = Number(job.bytes_done) || 0;
      const pct = total > 0
        ? Math.max(0, Math.min(99, Math.round((done * 100) / total)))
        : Math.max(0, Math.min(100, Number(job.percent) || 0));
      const label = job.label || "Download";
      const existing = TabbyTasks.get().find((t) => t.id === tid);
      if (existing) {
        TabbyTasks.update(tid, { progress: pct, label });
      } else {
        TabbyTasks.add({ id: tid, type: "download", label, progress: pct, status: "running", startedAt: Date.now() });
      }
    } else if (job.status === "done") {
      TabbyTasks.update(tid, { status: "done", progress: 100, label: (job.label || "Download") + " complete" });
    } else if (job.status === "error" || job.status === "cancelled") {
      TabbyTasks.update(tid, { status: "failed", label: (job.label || "Download") + (job.status === "cancelled" ? " cancelled" : " failed") });
    }
  }

  function paintJob(job) {
    syncDownloadTask(job);
    if (!shouldPaintJob(job)) {
      if (!jobBusy(job)) {
        clearHideTimer();
        jobEl.hidden = true;
      }
      return;
    }
    jobEl.hidden = false;
    paintedJobId = job.id || paintedJobId;
    jobEl.classList.toggle("is-error", job.status === "error");
    jobEl.classList.toggle("is-done", job.status === "done");
    const total = Number(job.bytes_total) || 0;
    const done = Number(job.bytes_done) || 0;
    let percent = Math.max(0, Math.min(100, Number(job.percent) || 0));
    if (total > 0) {
      percent = Math.max(0, Math.min(100, Math.round((done * 100) / total)));
      if (jobBusy(job) && percent >= 100) percent = 99;
    }
    jobFill.style.width = `${percent}%`;
    jobPct.textContent = `${percent}%`;
    jobTitle.textContent = job.label || "Download";
    const bits = [job.message || job.status || ""];
    if (jobBusy(job)) {
      if (job.file) bits.push(job.file);
      if (done || total) {
        bits.push(total ? `${TabbyUI.formatBytes(done)} / ${TabbyUI.formatBytes(total)}` : TabbyUI.formatBytes(done));
      }
    }
    jobMsg.textContent = bits.filter(Boolean).join(" · ");
    const busy = jobBusy(job);
    jobCancel.hidden = false;
    jobCancel.disabled = job.status === "cancelling";
    jobCancel.textContent = busy ? "Cancel" : "Dismiss";
    jobCancel.dataset.action = busy ? "cancel" : "dismiss";
    if (jobTerminal(job) && job.status !== "error") {
      if (!hideTimer) hideTimer = window.setTimeout(dismissPaintedJob, JOB_DONE_HIDE_MS);
    } else {
      clearHideTimer();
    }
  }

  function libraryRows(data) {
    const llms = data.llms || [];
    const catalog = data.catalog || [];
    const seen = new Set();
    const rows = [];

    catalog.forEach((pick) => {
      const llm = llms.find((row) => row.catalog_id === pick.id);
      if (llm) seen.add(llm.folder || llm.id);
      const installed = Boolean(pick.installed || llm);
      const kind = pick.kind || (pick.id === "embed" ? "embed" : "llm");
      const catalogKind = kind === "llm" || kind === "embed";
      rows.push({
        id: catalogKind ? (llm ? llm.id : pick.id) : pick.id,
        catalog_id: pick.id,
        kind,
        pretty: (llm && llm.pretty) || pick.label || pick.id,
        profile: llm && llm.profile,
        folder: llm && (llm.folder || llm.id),
        local_profile: Boolean(llm && llm.local_profile),
        loaded: Boolean(llm && llm.loaded),
        max_seq_len: llm && llm.max_seq_len,
        vision: llm && llm.vision,
        safe_mode: llm && llm.safe_mode,
        dests: (pick.items || []).map((item) => item.dest).filter(Boolean),
        size_bytes: Number((llm && llm.size_bytes) || pick.size_bytes || 0),
        disk_gib: pick.disk_gib,
        min_vram_mib: pick.min_vram_mib,
        installed,
        partial: Boolean(pick.partial && !pick.installed),
        required: Boolean(pick.required),
        deletable: pick.deletable !== false,
        required_reason: pick.required_reason || "",
      });
    });

    llms.forEach((llm) => {
      const key = llm.folder || llm.id;
      if (llm.catalog_id || seen.has(key)) return;
      rows.push(Object.assign({}, llm, {
        installed: llm.installed !== false && !llm.partial,
        partial: Boolean(llm.partial),
        catalog_id: null,
        required: false,
        deletable: true,
        required_reason: "",
      }));
    });

    rows.sort((a, b) => {
      if (Boolean(a.loaded) !== Boolean(b.loaded)) return a.loaded ? -1 : 1;
      if (Boolean(a.installed) !== Boolean(b.installed)) return a.installed ? -1 : 1;
      return String(a.pretty || a.id).localeCompare(String(b.pretty || b.id));
    });
    return rows;
  }

  function contextLabel(raw) {
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0 && n % 1024 === 0) return `${n / 1024}k`;
    return String(raw);
  }

  function contextField(row) {
    if (row.kind !== "llm" || !row.installed || row.partial) return "";
    const seq = Number(row.max_seq_len);
    const value = Number.isFinite(seq) && seq > 0 ? String(Math.round(seq)) : "";
    const seen = new Set();
    const choices = [];
    const add = (item) => {
      const key = String(item);
      if (!key || seen.has(key)) return;
      seen.add(key);
      choices.push(key);
    };
    if (value) add(value);
    (contextChoices || []).forEach(add);
    const opts = choices
      .map((item) => {
        const picked = item === value ? " selected" : "";
        return `<option value="${TabbyUI.escapeHtml(item)}"${picked}>${TabbyUI.escapeHtml(contextLabel(item))}</option>`;
      })
      .join("");
    return `<div class="models-ctx">
      <span>Context</span>
      <select autocomplete="off" aria-label="Context window in tokens" title="Context window for this model" data-ctx-folder="${TabbyUI.escapeHtml(row.folder || row.id)}" data-ctx-profile="${TabbyUI.escapeHtml(row.profile || "")}" data-ctx-current="${TabbyUI.escapeHtml(value)}">${opts}</select>
    </div>`;
  }

  function visionField(row) {
    if (row.kind !== "llm" || !row.installed || row.partial) return "";
    const on = row.vision === true;
    const value = on ? "on" : "off";
    const opts = [
      ["off", "Off"],
      ["on", "On"],
    ]
      .map(([item, label]) => {
        const picked = item === value ? " selected" : "";
        return `<option value="${item}"${picked}>${label}</option>`;
      })
      .join("");
    return `<div class="models-ctx">
      <span>Vision</span>
      <select autocomplete="off" aria-label="Vision for this model" title="Load the vision tower for this model" data-vision-folder="${TabbyUI.escapeHtml(row.folder || row.id)}" data-vision-profile="${TabbyUI.escapeHtml(row.profile || "")}" data-vision-current="${value}">${opts}</select>
    </div>`;
  }

  function safeModeField(row) {
    if (row.kind !== "llm" || !row.installed || row.partial) return "";
    const on = row.safe_mode === true;
    const value = on ? "on" : "off";
    const opts = [
      ["off", "Off"],
      ["on", "On"],
    ]
      .map(([item, label]) => {
        const picked = item === value ? " selected" : "";
        return `<option value="${item}"${picked}>${label}</option>`;
      })
      .join("");
    return `<div class="models-ctx">
      <span>Safe Mode</span>
      <select autocomplete="off" aria-label="Safe Mode for this model" title="Chat only for this model. Model-initiated tools and Code Agent are disabled." data-safe-mode-folder="${TabbyUI.escapeHtml(row.folder || row.id)}" data-safe-mode-profile="${TabbyUI.escapeHtml(row.profile || "")}" data-safe-mode-current="${value}">${opts}</select>
    </div>`;
  }

  function modelPrefs(row) {
    const ctx = contextField(row);
    const vis = visionField(row);
    const safe = safeModeField(row);
    if (!ctx && !vis && !safe) return "";
    return `<div class="models-prefs">${ctx}${vis}${safe}</div>`;
  }

  function paintLibrary(data) {
    const disk = data.disk || {};
    if (disk.free_bytes != null) {
      diskEl.textContent = `${TabbyUI.formatBytes(disk.free_bytes)} free`;
    } else {
      diskEl.textContent = "";
    }
    tokenHint.textContent = data.has_token
      ? ""
      : "Set a Hugging Face token in Settings for gated repos.";
    contextChoices = Array.isArray(data.context_choices) && data.context_choices.length
      ? data.context_choices
      : [];
    const rows = libraryRows(data);
    libEmpty.hidden = rows.length > 0;
    const rowHtml = (row) => {
        const name = TabbyUI.escapeHtml(row.pretty || row.label || row.id);
        const id = TabbyUI.escapeHtml(row.id);
        const catalogId = TabbyUI.escapeHtml(row.catalog_id || "");
        const kind = TabbyUI.escapeHtml(kindLabel(row.kind));
        const size = row.installed || row.partial
          ? TabbyUI.formatBytes(row.size_bytes || 0)
          : row.disk_gib
            ? `~${row.disk_gib} GiB`
            : "—";
        const badges = [];
        if (row.loaded) badges.push('<span class="models-badge is-on">Loaded</span>');
        else if (row.installed) badges.push('<span class="models-badge is-on">Installed</span>');
        if (row.partial) badges.push('<span class="models-badge is-warn">Incomplete</span>');
        if (row.required) badges.push('<span class="models-badge">Required</span>');
        if (row.missing_shards && row.missing_shards.length) {
          badges.push(`<span class="muted">missing ${TabbyUI.escapeHtml(row.missing_shards.join(", "))}</span>`);
        }
        if (row.profile && row.installed && row.kind === "llm") {
          badges.push(
            `<button type="button" class="models-alias-btn" title="Edit display and short names" data-alias="${TabbyUI.escapeHtml(row.profile)}" data-pretty="${TabbyUI.escapeHtml(row.pretty || row.label || "")}" data-folder="${TabbyUI.escapeHtml(row.folder || row.id)}">${TabbyUI.escapeHtml(row.profile)}</button>`
          );
        } else if (row.kind === "llm" && row.installed && !row.partial) {
          badges.push(
            `<button type="button" class="models-alias-btn" title="Set display and short names" data-alias="" data-pretty="${TabbyUI.escapeHtml(row.pretty || row.label || "")}" data-folder="${TabbyUI.escapeHtml(row.folder || row.id)}">Set name</button>`
          );
        }
        if (!row.installed && row.min_vram_mib) {
          badges.push(`${Math.round(row.min_vram_mib / 1024)} GB VRAM`);
        }
        const sub = badges.join(" ") || "Not installed";
        const canLoad = row.kind === "llm" && row.profile && row.installed && !row.partial;
        const load = canLoad
          ? `<button type="button" class="btn" data-load="${TabbyUI.escapeHtml(row.profile)}"${row.loaded ? " data-reload" : ""}>${row.loaded ? "Reload" : "Load"}</button>`
          : "";
        const download = (!row.installed || row.partial) && row.catalog_id
          ? `<button type="button" class="btn primary" data-catalog="${catalogId}">Download</button>`
          : "";
        const primary = download || load;
        const locked = Boolean(row.required) || row.deletable === false;
        const lockTitle = TabbyUI.escapeHtml(row.required_reason || "Required by the Tabby stack");
        const del = row.installed || row.partial
          ? `<button type="button" class="btn danger" data-del="${id}"${
              row.loaded
                ? ' disabled title="Unload this model before deleting it"'
                : locked
                  ? ` disabled title="${lockTitle}"`
                  : ""
            }>Delete</button>`
          : "";
        const dests = destFolderHint(row);
        const destLine = dests
          ? `<div class="muted models-sub">${TabbyUI.escapeHtml(dests)}</div>`
          : "";
        const loadedClass = row.loaded ? " is-loaded" : "";
        return `<article class="models-row${loadedClass}" data-id="${id}" data-kind="${TabbyUI.escapeHtml(row.kind)}" data-catalog="${catalogId}">
          <div class="models-row-main">
            <div class="models-row-title">
              <strong>${name}</strong>
              <span class="models-row-size">${TabbyUI.escapeHtml(size)}</span>
            </div>
            <div class="models-row-meta"><span class="models-kind">${kind}</span>${sub ? ` ${sub}` : ""}</div>
            ${destLine}${modelPrefs(row)}
          </div>
          <div class="models-actions">${primary}${del}</div>
        </article>`;
    };
    const groupHeader = (label) =>
      `<div class="models-group"><span class="models-group-label">${label}</span></div>`;
    const comfyKind = (row) => row.kind === "image" || row.kind === "audio" || row.kind === "video";
    const comfyOrder = ["flux", "qwen-image", "stable-audio", "wan"];
    const stackRows = rows.filter((row) => !comfyKind(row));
    const comfyRows = rows.filter(comfyKind).sort((a, b) => {
      const aReady = a.installed || a.partial ? 0 : 1;
      const bReady = b.installed || b.partial ? 0 : 1;
      if (aReady !== bReady) return aReady - bReady;
      const aIdx = comfyOrder.indexOf(a.catalog_id || a.id);
      const bIdx = comfyOrder.indexOf(b.catalog_id || b.id);
      return (aIdx < 0 ? 99 : aIdx) - (bIdx < 0 ? 99 : bIdx);
    });
    const installed = stackRows.filter((row) => row.installed || row.partial);
    const available = stackRows.filter((row) => !row.installed && !row.partial);
    const chunks = [];
    if (installed.length) {
      chunks.push(groupHeader("Installed"), ...installed.map(rowHtml));
    }
    if (comfyRows.length) {
      chunks.push(groupHeader("ComfyUI"), ...comfyRows.map(rowHtml));
    }
    if (available.length) {
      chunks.push(groupHeader("Available to download"), ...available.map(rowHtml));
    }
    libBody.innerHTML = chunks.join("");
  }

  function paintResults(payload) {
    const rows = (payload && payload.results) || [];
    if (!rows.length) {
      resultsEl.innerHTML = payload && payload.query
        ? `<p class="muted">No ${payload.format === "gguf" ? "GGUF" : payload.format === "exl2" ? "EXL2" : "EXL3"} models matched.</p>`
        : "";
      return;
    }
    const fmtLabel = payload.format === "gguf" ? "GGUF" : payload.format === "exl2" ? "EXL2" : "EXL3";
    resultsEl.innerHTML = rows
      .map((row) => {
        const id = TabbyUI.escapeHtml(row.id);
        const badges = [];
        badges.push(
          row.compatible
            ? `<span class="models-badge is-on">${fmtLabel}</span>`
            : '<span class="models-badge is-warn">not EXL/GGUF</span>'
        );
        if (row.gated) badges.push('<span class="models-badge is-warn">gated</span>');
        if (row.source === "modelscope") badges.push('<span class="models-badge">ModelScope</span>');
        if (row.source === "alibaba") badges.push('<span class="models-badge">Alibaba Qwen</span>');
        const meta = [];
        if (row.downloads) meta.push(`${Number(row.downloads).toLocaleString()} downloads`);
        if (row.likes) meta.push(`${Number(row.likes).toLocaleString()} likes`);
        const updated = timeAgo(row.last_modified);
        if (updated) meta.push(`updated ${updated}`);
        return `<article class="models-hit" data-repo="${id}">
          <button type="button" class="models-hit-toggle" data-repo="${id}" aria-expanded="false">
            <span class="models-hit-top">
              <strong>${id}</strong>
              <span class="models-hit-badges">${badges.join("")}</span>
            </span>
            <span class="muted models-hit-meta">${TabbyUI.escapeHtml(meta.join(" · "))}</span>
            <span class="models-hit-cta">View files &amp; sizes →</span>
          </button>
          <div class="models-repo" hidden></div>
        </article>`;
      })
      .join("");
  }

  function hitRepoSlot(hit) {
    return hit && hit.querySelector ? hit.querySelector(".models-repo") : null;
  }

  function rememberAliasFrom(scope) {
    if (!scope || !scope.querySelector) return;
    const prevPretty = scope.querySelector("#models-hf-pretty");
    if (prevPretty) hfPretty = String(prevPretty.value || "").trim();
    const prevAlias = scope.querySelector("#models-hf-alias");
    if (prevAlias) hfAlias = String(prevAlias.value || "").trim();
  }

  function setHitOpen(hit, open) {
    if (!hit) return;
    hit.classList.toggle("is-open", open);
    const toggle = hit.querySelector(".models-hit-toggle");
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
    const cta = hit.querySelector(".models-hit-cta");
    if (cta) cta.innerHTML = open ? "Hide files &amp; sizes" : "View files &amp; sizes →";
  }

  function closeRepo(hit) {
    repoSeq += 1;
    const hits = hit
      ? [hit]
      : Array.from(resultsEl.querySelectorAll(".models-hit.is-open"));
    hits.forEach((el) => {
      rememberAliasFrom(el);
      setHitOpen(el, false);
      const slot = hitRepoSlot(el);
      if (!slot) return;
      slot.hidden = true;
      slot.innerHTML = "";
    });
  }

  function paintRepo(data, hit) {
    rememberAliasFrom(resultsEl);
    if (!data || !hit || !hit.isConnected) {
      closeRepo(hit || null);
      return;
    }
    resultsEl.querySelectorAll(".models-hit.is-open").forEach((el) => {
      if (el !== hit) closeRepo(el);
    });
    const slot = hitRepoSlot(hit);
    if (!slot) return;
    setHitOpen(hit, true);
    slot.hidden = false;
    const id = TabbyUI.escapeHtml(data.id);
    const note = data.gguf_only
      ? '<p class="muted">GGUF via llama.cpp. Larger than VRAM still loads (CPU offload; slower). Use an EXL3 model for vision.</p>'
      : data.compatible
        ? ""
        : '<p class="muted">This may not be an EXL2/EXL3 snapshot. Download only if you know it will load.</p>';
    const revs = data.revisions || [];
    const sized = revs.filter((rev) => rev.fits === true || rev.fits === false);
    const tight = revs.filter((rev) => rev.fits === false);
    const vramGb = Number(data.vram_gb) || 0;
    const headBadges = [];
    if (data.compatible) headBadges.push('<span class="models-badge is-on">Compatible</span>');
    if (sized.length && tight.length === sized.length) {
      const badge = tight[0].vram_badge || (vramGb ? `won't fit ${vramGb} GB` : "");
      if (badge) headBadges.push(`<span class="models-badge is-warn">${TabbyUI.escapeHtml(badge)}</span>`);
    }
    if (data.gated) headBadges.push('<span class="models-badge is-warn">gated</span>');
    const vramNote = tight.length && vramGb
      ? `<p class="muted">This GPU has ${vramGb} GB. Revisions larger than that will not load.</p>`
      : "";
    const hub = data.hub_url
      ? `<p class="muted">Hub: <a href="${TabbyUI.escapeHtml(data.hub_url)}" target="_blank" rel="noreferrer">${TabbyUI.escapeHtml(data.hub_url)}</a></p>`
      : "";
    const revRows = revs
      .map((rev) => {
        const name = TabbyUI.escapeHtml(rev.name);
        const size = rev.size_bytes != null ? TabbyUI.formatBytes(rev.size_bytes) : "size unknown";
        const downloadNote = Array.isArray(rev.download_files) && rev.gguf_files && rev.gguf_files.length > 1
          ? "downloads one quant"
          : "";
        const files = rev.files ? `${rev.files} files` : "";
        const disabled = "";
        const vramBadge = rev.vram_badge
          ? `<div class="models-sub"><span class="models-badge is-warn">${TabbyUI.escapeHtml(rev.vram_badge)}</span></div>`
          : "";
        const missing = Array.isArray(rev.missing_shards) ? rev.missing_shards : [];
        const missNote = missing.length
          ? `<div class="models-sub"><span class="models-badge is-warn">missing ${TabbyUI.escapeHtml(missing.join(", "))}</span></div>`
          : "";
        const ggufFiles = Array.isArray(rev.gguf_files) ? rev.gguf_files : [];
        const fileLines = ggufFiles
          .map((file) => {
            const loc = TabbyUI.escapeHtml(file.path || file.name || "");
            const href = file.url ? TabbyUI.escapeHtml(file.url) : "";
            const sz = file.size_bytes != null ? TabbyUI.formatBytes(file.size_bytes) : "";
            const shard = file.shard_total
              ? ` shard ${file.shard_index}/${file.shard_total}`
              : "";
            const label = href
              ? `<a href="${href}" target="_blank" rel="noreferrer"><code>${loc}</code></a>`
              : `<code>${loc}</code>`;
            const pick = file.mmproj
              ? ""
              : ` <button type="button" class="btn" data-hf="${id}" data-rev="${name}" data-file="${loc}" data-size="${file.size_bytes || ""}" data-source="${TabbyUI.escapeHtml(data.source || source)}">Download</button>`;
            return `<div class="muted models-sub">${label}${shard}${sz ? " · " + TabbyUI.escapeHtml(sz) : ""}${pick}</div>`;
          })
          .join("");
        return `<tr>
          <td><code>${name}</code>${files ? `<div class="muted models-sub">${files}${downloadNote ? " · " + downloadNote : ""}</div>` : ""}${missNote}${fileLines}</td>
          <td class="num">${TabbyUI.escapeHtml(size)}${vramBadge}</td>
          <td class="models-actions">
            <button type="button" class="btn primary" data-hf="${id}" data-rev="${name}" data-size="${rev.size_bytes || ""}" data-source="${TabbyUI.escapeHtml(data.source || source)}" ${disabled}>Download</button>
          </td>
        </tr>`;
      })
      .join("");
    slot.innerHTML = `
      <div class="models-repo-head">
        <div class="models-repo-title">
          <strong>${id}</strong>
          <span class="models-hit-badges">${headBadges.join("")}</span>
        </div>
        <button type="button" class="btn" data-repo-close>Close</button>
      </div>
      ${note}
      ${vramNote}
      ${hub}
      <label class="models-alias-field">
        <span>Display name</span>
        <input id="models-hf-pretty" type="text" maxlength="80" placeholder="Shown in the model list" autocomplete="off" spellcheck="true" value="${TabbyUI.escapeHtml((data && data.suggested_pretty) || "")}" />
      </label>
      <label class="models-alias-field">
        <span>Short name</span>
        <input id="models-hf-alias" type="text" maxlength="32" placeholder="my-model" autocomplete="off" spellcheck="false" value="${TabbyUI.escapeHtml(hfAlias)}" />
      </label>
      <p class="muted models-alias-hint">Display name is the dropdown and library. Short name is for <code>switch to …</code> (letters, digits, hyphens).</p>
      <table class="models-table models-repo-table">
        <thead><tr><th>Revision</th><th class="num">Size</th><th></th></tr></thead>
        <tbody>${revRows || '<tr><td colspan="3" class="muted">No branches listed.</td></tr>'}</tbody>
      </table>
    `;
  }

  async function loadLibrary() {
    const data = await TabbyUI.api("models");
    paintLibrary(data);
    paintJob(data.job);
    if (data.job && data.job.status === "error" && shouldPaintJob(data.job)) {
      showError(data.job.error || data.job.message);
    }
    lastJobId = (data.job && data.job.id) || lastJobId;
    refreshStatus();
    return data;
  }

  async function refreshStatus() {
    try {
      const data = await TabbyUI.api("status");
      if (typeof TabbyUI.paintGpuChip === "function") TabbyUI.paintGpuChip(data);
    } catch (_exc) {
      /* header poll will catch up */
    }
  }

  async function pollJob() {
    if (paused) return;
    try {
      const data = await TabbyUI.api("models/job");
      const job = data.job;
      paintJob(job);
      if (jobBusy(job)) return;
      stopPoll();
      if (job && (job.status === "done" || job.status === "error" || job.status === "cancelled")) {
        await loadLibrary();
        if (job.status === "error") showError(job.error || job.message || "Download failed");
      }
    } catch (exc) {
      showError(exc.message || String(exc));
    }
  }

  function startPoll() {
    if (pollTimer) return;
    pollTimer = window.setInterval(pollJob, 1000);
  }

  function stopPoll() {
    if (pollTimer) window.clearInterval(pollTimer);
    pollTimer = 0;
  }

  async function beginDownload(body) {
    showError("");
    showOk("");
    const data = await TabbyUI.api("models/download", { method: "POST", body });
    paintJob(data.job);
    startPoll();
  }

  function findHit(repoId) {
    const id = String(repoId || "");
    return Array.from(resultsEl.querySelectorAll(".models-hit[data-repo]")).find(
      (el) => el.getAttribute("data-repo") === id
    ) || null;
  }

  async function openRepo(repoId, hit) {
    showError("");
    const target = hit && hit.isConnected ? hit : findHit(repoId);
    if (!target) return;
    if (target.classList.contains("is-open") && hitRepoSlot(target) && hitRepoSlot(target).querySelector(".models-repo-head")) {
      closeRepo(target);
      return;
    }
    resultsEl.querySelectorAll(".models-hit.is-open").forEach((el) => {
      if (el !== target) closeRepo(el);
    });
    const slot = hitRepoSlot(target);
    if (!slot) return;
    const seq = ++repoSeq;
    setHitOpen(target, true);
    slot.hidden = false;
    slot.innerHTML = `<p class="muted">Loading files…</p>`;
    const data = await TabbyUI.api(
      `models/repo?id=${encodeURIComponent(repoId)}&source=${encodeURIComponent(source)}`
    );
    if (seq !== repoSeq || !target.isConnected) return;
    paintRepo(data, target);
  }

  async function saveContext(input) {
    const folder = input.getAttribute("data-ctx-folder") || "";
    const profile = input.getAttribute("data-ctx-profile") || "";
    const next = String(input.value || "").trim();
    const current = String(input.getAttribute("data-ctx-current") || "").trim();
    if (!folder || !next || next === current) return;
    input.disabled = true;
    try {
      const data = await TabbyUI.api("models/context", {
        method: "POST",
        body: { folder, profile, max_seq_len: Number(next) },
      });
      const saved = data && data.max_seq_len != null ? String(data.max_seq_len) : next;
      input.value = saved;
      input.setAttribute("data-ctx-current", saved);
      if (data && data.profile) input.setAttribute("data-ctx-profile", data.profile);
      else if (data && data.alias) input.setAttribute("data-ctx-profile", data.alias);
      showOk(
        data && data.loaded
          ? `Context set to ${saved}. Load the model again to apply it.`
          : `Context set to ${saved}.`
      );
    } finally {
      input.disabled = false;
    }
  }

  async function saveVision(input) {
    const folder = input.getAttribute("data-vision-folder") || "";
    const profile = input.getAttribute("data-vision-profile") || "";
    const next = String(input.value || "").trim();
    const current = String(input.getAttribute("data-vision-current") || "").trim();
    if (!folder || !next || next === current) return;
    input.disabled = true;
    try {
      const data = await TabbyUI.api("models/vision", {
        method: "POST",
        body: { folder, profile, vision: next === "on" },
      });
      const saved = data && data.vision === true ? "on" : "off";
      input.value = saved;
      input.setAttribute("data-vision-current", saved);
      if (data && data.profile) input.setAttribute("data-vision-profile", data.profile);
      else if (data && data.alias) input.setAttribute("data-vision-profile", data.alias);
      const label = saved === "on" ? "on" : "off";
      showOk(
        data && data.loaded
          ? `Vision ${label}. Load the model again to apply it.`
          : `Vision ${label}.`
      );
    } finally {
      input.disabled = false;
    }
  }

  async function saveSafeMode(input) {
    const folder = input.getAttribute("data-safe-mode-folder") || "";
    const profile = input.getAttribute("data-safe-mode-profile") || "";
    const next = String(input.value || "").trim();
    const current = String(input.getAttribute("data-safe-mode-current") || "").trim();
    if (!folder || !next || next === current) return;
    input.disabled = true;
    try {
      const data = await TabbyUI.api("models/safe_mode", {
        method: "POST",
        body: { folder, profile, safe_mode: next === "on" },
      });
      const saved = data && data.safe_mode === true ? "on" : "off";
      input.value = saved;
      input.setAttribute("data-safe-mode-current", saved);
      if (data && data.profile) input.setAttribute("data-safe-mode-profile", data.profile);
      else if (data && data.alias) input.setAttribute("data-safe-mode-profile", data.alias);
      const label = saved === "on" ? "on" : "off";
      showOk(`Safe Mode ${label}.`);
    } finally {
      input.disabled = false;
    }
  }

  libBody.addEventListener("change", async (event) => {
    const vision = event.target.closest("[data-vision-folder]");
    if (vision) {
      try {
        await saveVision(vision);
      } catch (exc) {
        vision.value = vision.getAttribute("data-vision-current") || "off";
        showError(exc.message || String(exc));
      }
      return;
    }
    const safeMode = event.target.closest("[data-safe-mode-folder]");
    if (safeMode) {
      try {
        await saveSafeMode(safeMode);
      } catch (exc) {
        safeMode.value = safeMode.getAttribute("data-safe-mode-current") || "off";
        showError(exc.message || String(exc));
      }
      return;
    }
    const input = event.target.closest("[data-ctx-folder]");
    if (!input) return;
    try {
      await saveContext(input);
    } catch (exc) {
      input.value = input.getAttribute("data-ctx-current") || "";
      showError(exc.message || String(exc));
    }
  });

  libBody.addEventListener("keydown", (event) => {
    const input = event.target.closest("[data-ctx-folder], [data-vision-folder], [data-safe-mode-folder]");
    if (!input) return;
    if (event.key === "Enter") {
      event.preventDefault();
      input.blur();
    }
  });

  libBody.addEventListener("click", async (event) => {
    const del = event.target.closest("[data-del]");
    const load = event.target.closest("[data-load]");
    const catalog = event.target.closest("button[data-catalog]");
    const aliasBtn = event.target.closest("[data-alias]");
    try {
      if (aliasBtn) {
        const current = aliasBtn.getAttribute("data-alias") || "";
        const folder = aliasBtn.getAttribute("data-folder") || "";
        const next = await TabbyUI.promptModal({
          title: "Model names",
          text: "Display name is the library and dropdown. Short name is for switch to …",
          fields: [
            {
              name: "pretty",
              label: "Display name",
              value: aliasBtn.getAttribute("data-pretty") || "",
              placeholder: "Qwen 27B",
              maxlength: 80,
            },
            {
              name: "alias",
              label: "Short name",
              value: current,
              placeholder: "my-model",
              maxlength: 32,
              required: true,
              minlength: 2,
            },
          ],
          yes: "Save",
        });
        if (next == null) return;
        const alias = String((next && next.alias) || "").trim();
        const pretty = String((next && next.pretty) || "").trim();
        if (!alias) return;
        if (alias === current && pretty === (aliasBtn.getAttribute("data-pretty") || "")) return;
        await TabbyUI.api("models/alias", {
          method: "POST",
          body: { folder, profile: current, alias, pretty },
        });
        await loadLibrary();
        showOk(`Named ${pretty || alias}. Send switch to ${alias} to load it.`);
        return;
      }
      if (load) {
        const token = load.getAttribute("data-load") || "";
        const reload = load.hasAttribute("data-reload");
        load.disabled = true;
        load.textContent = reload ? "Reloading" : "Loading";
        const row = load.closest(".models-row");
        if (row) {
          row.classList.add("is-switching");
          const badge = row.querySelector(".models-badge.is-on");
          if (badge) badge.textContent = reload ? "Reloading" : "Loading";
        }
        libBody.querySelectorAll("[data-load]").forEach((btn) => {
          btn.disabled = true;
        });
        showOk(reload ? "Reloading…" : "Loading…");
        if (typeof TabbyUI.switchGpu === "function") {
          await TabbyUI.switchGpu(token, { force: true });
        } else {
          await TabbyUI.api("gpu", { method: "POST", body: { mode: token } });
        }
        await loadLibrary();
        showOk(reload ? "Reloaded." : "Loaded.");
        return;
      }
      if (catalog) {
        await beginDownload({ kind: "catalog", pick_id: catalog.getAttribute("data-catalog") });
        return;
      }
      if (del) {
        if (del.disabled) return;
        const id = del.getAttribute("data-del");
        const row = del.closest(".models-row");
        const kind = (row && row.getAttribute("data-kind")) || "llm";
        const yes = await TabbyUI.confirmModal({
          title: "Delete model",
          text: `Remove ${id} from this host? This cannot be undone.`,
          yes: "Delete",
          no: "Keep",
        });
        if (!yes) return;
        await TabbyUI.api("models/delete", { method: "POST", body: { kind, id } });
        await loadLibrary();
        showOk(`Deleted ${id}`);
      }
    } catch (exc) {
      showError(exc.message || String(exc));
      try {
        await loadLibrary();
      } catch (_reloadExc) {
        /* keep the error we already showed */
      }
    }
  });

  resultsEl.addEventListener("click", async (event) => {
    if (event.target.closest("[data-repo-close]")) {
      closeRepo(event.target.closest(".models-hit"));
      return;
    }
    const download = event.target.closest("[data-hf]");
    if (download) {
      const size = download.getAttribute("data-size");
      rememberAliasFrom(resultsEl);
      try {
        const file = download.getAttribute("data-file");
        await beginDownload({
          kind: (download.getAttribute("data-source") || source) === "modelscope" ? "modelscope" : "hf",
          source: download.getAttribute("data-source") || source,
          repo_id: download.getAttribute("data-hf"),
          revision: download.getAttribute("data-rev"),
          size_bytes: size ? Number(size) : null,
          format: format,
          files: file ? [file] : null,
          alias: hfAlias || null,
          pretty: hfPretty || null,
        });
      } catch (exc) {
        showError(exc.message || String(exc));
      }
      return;
    }
    const toggle = event.target.closest(".models-hit-toggle");
    if (!toggle) return;
    const hit = toggle.closest(".models-hit");
    try {
      await openRepo(toggle.getAttribute("data-repo"), hit);
    } catch (exc) {
      closeRepo(hit);
      showError(exc.message || String(exc));
    }
  });

  searchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const q = String(queryInput.value || "").trim();
    if (!q && source === "hf") return;
    showError("");
    resultsEl.innerHTML = `<p class="muted">Searching…</p>`;
    try {
      const data = await TabbyUI.api(
        `models/search?q=${encodeURIComponent(q)}&format=${encodeURIComponent(format)}&source=${encodeURIComponent(source)}`
      );
      paintResults(data);
      const exact = data.results && data.results.length === 1 && /[\/]/.test(q);
      if (exact && data.results[0].id) {
        await openRepo(data.results[0].id, findHit(data.results[0].id));
      }
    } catch (exc) {
      resultsEl.innerHTML = "";
      showError(exc.message || String(exc));
    }
  });

  root.querySelector(".models-format").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-format]");
    if (!btn) return;
    format = btn.getAttribute("data-format") || "exl3";
    root.querySelectorAll(".models-format .range-seg").forEach((el) => {
      el.classList.toggle("is-active", el === btn);
    });
  });

  root.querySelector(".models-source").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-source]");
    if (!btn) return;
    source = btn.getAttribute("data-source") || "hf";
    root.querySelectorAll(".models-source .range-seg").forEach((el) => {
      el.classList.toggle("is-active", el === btn);
    });
    if (source === "modelscope") {
      queryInput.placeholder = "Search ModelScope or paste org/repo";
    } else if (source === "alibaba") {
      queryInput.placeholder = "Search Alibaba Qwen on Hugging Face";
    } else {
      queryInput.placeholder = "Search Hugging Face or paste org/repo";
    }
  });

  root.querySelector("#models-refresh").addEventListener("click", async () => {
    showError("");
    try {
      await loadLibrary();
    } catch (exc) {
      showError(exc.message || String(exc));
    }
  });

  jobCancel.addEventListener("click", async () => {
    try {
      if (jobCancel.dataset.action === "dismiss") {
        dismissPaintedJob();
        showOk("");
        return;
      }
      await TabbyUI.api("models/job/cancel", { method: "POST", body: {} });
      startPoll();
    } catch (exc) {
      showError(exc.message || String(exc));
    }
  });

  async function boot() {
    if (loading) return;
    loading = true;
    try {
      const data = await loadLibrary();
      if (jobBusy(data.job)) startPoll();
    } catch (exc) {
      showError(exc.message || String(exc));
    } finally {
      loading = false;
    }
  }

  boot();

  return {
    resume() {
      paused = false;
      boot();
    },
    pause() {
      paused = true;
      stopPoll();
      clearHideTimer();
    },
  };
}

window.mountModels = mountModels;
