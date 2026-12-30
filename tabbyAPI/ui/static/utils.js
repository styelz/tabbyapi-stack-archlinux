(() => {
  const MARKER = "/v1/ui";
  let authRedirecting = false;

  function uiBase() {
    const path = window.location.pathname || "";
    const idx = path.indexOf(MARKER);
    if (idx >= 0) return path.slice(0, idx + MARKER.length);
    return MARKER;
  }

  /** Public /v1 prefix, including a reverse-proxy path such as /openai/v1. */
  function v1Base() {
    const ui = uiBase();
    if (ui.endsWith("/ui")) return ui.slice(0, -3) || "/v1";
    return "/v1";
  }

  function uiPath(suffix) {
    const base = uiBase();
    const part = String(suffix || "").replace(/^\/+/, "");
    return part ? `${base}/${part}` : `${base}/`;
  }

  function redirectToLogin() {
    if (authRedirecting) return;
    authRedirecting = true;
    window.location.replace(uiPath("login"));
  }

  /** Map server paths (/v1/ui/...) onto the browser's proxy prefix. */
  function resolveUiUrl(url) {
    const value = String(url || "");
    if (value.startsWith(MARKER)) return uiBase() + value.slice(MARKER.length);
    if (value.startsWith("/ui/")) return uiBase() + value.slice(3);
    if (value === "/ui") return `${uiBase()}/`;
    if (value.includes("/v1/images/") || value.startsWith("/v1/images/")) {
      return rewriteV1Url(value);
    }
    return value;
  }

  function generatedImageName(pathname) {
    const value = String(pathname || "");
    const marker = value.indexOf("/v1/images/");
    if (marker < 0) return "";
    const name = decodeURIComponent(value.slice(marker + "/v1/images/".length).split(/[?#]/, 1)[0]);
    if (!name || name.includes("/") || name.includes("\\") || name.includes("..")) return "";
    return name;
  }

  /** Keep /v1/images links on the same reverse-proxy prefix as this UI. */
  function rewriteV1Url(url) {
    const value = String(url || "");
    if (!value) return value;
    const prefix = v1Base();
    const apply = (pathname, search, hash, origin) => {
      const marker = pathname.indexOf("/v1");
      if (marker < 0) return "";
      const after = pathname.slice(marker + 3);
      if (after && after[0] !== "/") return "";
      const nextPath = prefix + after;
      return (origin || "") + nextPath + (search || "") + (hash || "");
    };
    if (value.startsWith("/")) {
      return apply(value, "", "", "") || value;
    }
    try {
      const parsed = new URL(value, window.location.href);
      // Chat stores the URL from the request that generated the file. Viewing
      // LAN Chat after an HTTPS job (or the reverse) used to keep the foreign
      // origin and strip /openai, so <video> 404ed while Gallery played.
      if (parsed.origin !== window.location.origin) {
        const name = generatedImageName(parsed.pathname);
        return name ? `${prefix}/images/${name}` : value;
      }
      const rebuilt = apply(parsed.pathname, parsed.search, parsed.hash, parsed.origin);
      return rebuilt || value;
    } catch (_) {
      return value;
    }
  }

  function apiUrl(path) {
    const value = String(path || "");
    if (value.startsWith("http")) return value;
    if (value.startsWith(uiBase() + "/") || value === uiBase()) return value;
    if (value.startsWith(MARKER + "/")) return uiBase() + value.slice(MARKER.length);
    if (value.startsWith("/ui/")) return uiBase() + value.slice(3);
    if (value.startsWith("/")) return uiPath(value.slice(1));
    return uiPath(value);
  }

  function compactText(value, max = 180) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
  }

  function looksLikeHtml(value) {
    // Proxy 502 pages start with a document. Do not match <h1> / <body> inside
    // a Code reply that quotes the HTML it just wrote.
    return /^(?:<\s*!doctype[\s>]|<\s*html\b)/i.test(String(value || "").trim());
  }

  /** Proxy 502/503/504 pages are HTML; never dump that markup into the UI. */
  function httpErrorMessage(response, data) {
    const status = response && response.status;
    const unavailable = status === 502 || status === 503 || status === 504;
    if (unavailable) {
      return `API unavailable (${status}) — service may be restarting`;
    }
    if (data && typeof data === "object") {
      const detail = data.detail;
      if (Array.isArray(detail) && detail.length) {
        const first = detail[0];
        const msg = (first && (first.msg || first.message)) || first;
        if (msg) return compactText(msg);
      } else if (typeof detail === "string" && detail.trim()) {
        return compactText(detail);
      }
      if (typeof data.message === "string" && data.message.trim()) {
        return compactText(data.message);
      }
    }
    if (typeof data === "string" && data.trim()) {
      if (looksLikeHtml(data)) {
        const heading = data.match(/<\s*h[1-6][^>]*>([\s\S]*?)<\s*\/\s*h[1-6]>/i);
        const stripped = (heading ? heading[1] : data).replace(/<[^>]+>/g, " ");
        return compactText(stripped) || `Request failed (${status})`;
      }
      return compactText(data);
    }
    return status ? `Request failed (${status})` : "Request failed";
  }

  async function api(path, options = {}) {
    const headers = Object.assign({ Accept: "application/json" }, options.headers || {});
    if (options.body && typeof options.body !== "string" && !(options.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.body);
    }
    const url = apiUrl(path);
    let response;
    try {
      response = await fetch(url, Object.assign(
        { credentials: "same-origin", cache: "no-store" },
        options,
        { headers }
      ));
    } catch (err) {
      if (err && err.name === "AbortError") throw err;
      throw new Error("API unreachable — service may be restarting");
    }
    if (response.status === 401 && !String(url).includes("/auth/login")) {
      redirectToLogin();
      throw new Error("Not authenticated");
    }
    const type = response.headers.get("content-type") || "";
    const data = type.includes("application/json") ? await response.json() : await response.text();
    if (!response.ok) {
      throw new Error(httpErrorMessage(response, data));
    }
    return data;
  }

  function drainNdjson(buf, onEvent, flush) {
    let rest = buf;
    let nl = rest.indexOf("\n");
    while (nl >= 0) {
      const line = rest.slice(0, nl).trim();
      rest = rest.slice(nl + 1);
      if (line) onEvent(JSON.parse(line));
      nl = rest.indexOf("\n");
    }
    if (flush && rest.trim()) {
      onEvent(JSON.parse(rest.trim()));
      return "";
    }
    return rest;
  }

  async function readNdjson(response, onEvent) {
    const emit = (event) => {
      if (typeof onEvent === "function") onEvent(event);
      return event;
    };
    if (!response || !response.body || typeof response.body.getReader !== "function") {
      const text = await response.text();
      let last = null;
      drainNdjson(String(text || ""), (event) => {
        last = emit(event);
      }, true);
      return last;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let last = null;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      buf = drainNdjson(buf, (event) => {
        last = emit(event);
      }, false);
    }
    buf += decoder.decode();
    drainNdjson(buf, (event) => {
      last = emit(event);
    }, true);
    return last;
  }

  function $(sel, root = document) {
    return root.querySelector(sel);
  }

  function $all(sel, root = document) {
    return Array.from(root.querySelectorAll(sel));
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function formatBytes(n) {
    if (!n) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    let v = n;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function formatDuration(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    if (h) return `${h}h ${pad(m)}m ${pad(sec)}s`;
    if (m) return `${m}m ${pad(sec)}s`;
    return `${sec}s`;
  }

  function formatAssistantContent(text) {
    let out = String(text || "");
    out = out.replace(/<(?:think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|thinking|reasoning)>/gi, "");
    out = out.replace(/<(?:think|thinking|reasoning)\b[^>]*>[\s\S]*$/gi, "");
    const wrapped = out.match(/^\s*<answer>\s*([\s\S]*?)\s*<\/answer>\s*$/i);
    if (wrapped) {
      out = wrapped[1];
    } else {
      out = out.replace(/^\s*<answer>\s*/i, "").replace(/\s*<\/answer>\s*$/i, "");
    }
    out = out.replace(/[ \t]*tabby-image-job:\s*[0-9a-fA-F-]{8,}[ \t]*/gi, "");
    out = out.replace(/^[ \t]*tabby-switch-llm[ \t]*\n?/gim, "");
    out = out.replace(/<mode_hint\b[^>]*>[\s\S]*?<\/mode_hint>/gi, "");
    out = out.replace(/^\d+\s+image\(s\) from this turn:\s*$/gim, "");
    out = out.replace(/^\d+\.\s+generated-\d{8}-\d{6}-\d+\.png\s*$/gim, "");
    out = out.replace(/^These URLs are on this API host\.[^\n]*$/gim, "");
    out = out.replace(/^Another picture:\s*[^\n]+$/gim, "");
    out = out.replace(/^This picture:\s*/gim, "");
    // Model-only image dest reminders. The GPU already has the plan.
    out = out.replace(/Write the page now\.[^\n]*/gi, "");
    out = out.replace(/Point img src or CSS url\(\) at these exact (?:local )?paths:[^\n]*/gi, "");
    out = out.replace(/Write HTML, CSS, and JS only[^\n]*/gi, "");
    out = out.replace(/Do not Write PNG[^\n]*/gi, "");
    out = out.replace(/Write every HTML\/CSS\/JS file for this page now\.[^\n]*/gi, "");
    out = out.replace(/Do not generate images\.[^\n]*/gi, "");
    out = out.replace(/Do not dump the page in chat[^\n]*/gi, "");
    out = out.replace(/The GPU will save those PNG files[^\n]*/gi, "");
    out = out.replace(/\n{3,}/g, "\n\n");
    return out.trim();
  }

  function parseToolArguments(raw) {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
    const text = String(raw || "").trim();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      /* concatenated JSON objects — keep the first */
    }
    if (!text.startsWith("{") && !text.startsWith("[")) return {};
    let depth = 0;
    let inStr = false;
    let escape = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (inStr) {
        if (escape) {
          escape = false;
          continue;
        }
        if (ch === "\\") {
          escape = true;
          continue;
        }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === "{" || ch === "[") depth += 1;
      else if (ch === "}" || ch === "]") {
        depth -= 1;
        if (depth === 0) {
          try {
            const value = JSON.parse(text.slice(0, i + 1));
            return value && typeof value === "object" ? value : {};
          } catch {
            return {};
          }
        }
      }
    }
    return {};
  }

  function splitThinkFromContent(text) {
    const raw = String(text || "");
    if (!raw) return { content: "", reasoning: "" };
    const thinkBlocks = [];
    let rest = raw.replace(/<(?:think|thinking|reasoning)\b[^>]*>([\s\S]*?)<\/(?:think|thinking|reasoning)>/gi, (_, body) => {
      thinkBlocks.push(String(body || "").trim());
      return "";
    });
    rest = rest.replace(/<(?:think|thinking|reasoning)\b[^>]*>([\s\S]*)$/gi, (_, body) => {
      thinkBlocks.push(String(body || "").trim());
      return "";
    });
    const answer = rest.match(/<answer\b[^>]*>([\s\S]*?)<\/answer>/i);
    if (answer) rest = answer[1];
    return { content: rest, reasoning: thinkBlocks.filter(Boolean).join("\n") };
  }

  function isImageHref(href) {
    const value = String(href || "");
    if (/\.(mp4|webm|wav|flac|mp3)(\?|$)/i.test(value)) return false;
    return (
      /\.(png|jpg|jpeg|webp)(\?|$)/i.test(value) ||
      value.includes("/gallery/file/") ||
      value.includes("/v1/images/")
    );
  }

  function isVideoHref(href) {
    return /\.(mp4|webm)(\?|$)/i.test(String(href || ""));
  }

  function isAudioHref(href) {
    return /\.(wav|flac|mp3)(\?|$)/i.test(String(href || ""));
  }

  function workspaceImageHint(alt) {
    const label = String(alt || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!label || label.includes("..") || /^(https?:)?\/\//i.test(label)) return "";
    return /\.(png|jpe?g|webp|gif)$/i.test(label) ? label : "";
  }

  function markdownHrefAllowed(href) {
    const value = String(href || "").trim();
    if (!value) return false;
    // URL parsing normalizes tricks like "java\tscript:" that prefix checks miss.
    let parsed;
    try {
      parsed = new URL(value, window.location.href);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (/^(https?:)?\/\//i.test(value)) return true;
    if (value.startsWith("/v1/ui/") || value.startsWith("/v1/images/")) return true;
    // resolveUiUrl maps /v1/images onto a reverse-proxy prefix such as /openai/v1.
    if ((parsed.pathname || "").includes("/v1/images/")) return true;
    if (value.startsWith("/")) return false;
    if (value.includes("..")) return false;
    return true;
  }

  function markdownImage(href, alt, inlineImages) {
    if (isVideoHref(href)) return markdownPlayer(href, "video");
    if (isAudioHref(href)) return markdownPlayer(href, "audio");
    const resolved = resolveUiUrl(href);
    const allowed = markdownHrefAllowed(resolved);
    const safeHref = escapeHtml(allowed ? resolved : "#");
    const safeAlt = escapeHtml(alt || "");
    const cleanHref = String(href || "").split(/[?#]/, 1)[0];
    const fallback = cleanHref.slice(cleanHref.lastIndexOf("/") + 1) || "Generated image";
    let label = alt || fallback;
    try {
      label = decodeURIComponent(label);
    } catch (_) {
      // Keep the original label when a URL contains malformed escapes.
    }
    if (inlineImages === false) {
      const fileHint = workspaceImageHint(label);
      const fileAttr = fileHint ? ` data-file="${escapeHtml(fileHint)}"` : "";
      const thumb = allowed
        ? `<img class="md-image-link-thumb" src="${safeHref}" alt="${safeAlt}">`
        : "";
      return (
        `<a class="md-image-link" href="${safeHref}"${fileAttr}>` +
        thumb +
        `<span class="md-image-link-kind">Image</span>` +
        `<span class="md-image-link-name">${escapeHtml(label)}</span>` +
        `<span class="md-image-link-open">Open</span></a>`
      );
    }
    if (!allowed) {
      return `<span class="md-image-link-name">${escapeHtml(label)}</span>`;
    }
    return (
      `<figure class="md-image">` +
      `<img src="${safeHref}" alt="${safeAlt}">` +
      `<button type="button" class="btn ghost md-image-dl" data-href="${safeHref}" data-name="${escapeHtml(fallback)}">Download</button>` +
      `</figure>`
    );
  }

  function markdownPlayer(href, kind) {
    const resolved = resolveUiUrl(href);
    const allowed = markdownHrefAllowed(resolved);
    const safeHref = escapeHtml(allowed ? resolved : "#");
    const cleanHref = String(href || "").split(/[?#]/, 1)[0];
    const fallback = cleanHref.slice(cleanHref.lastIndexOf("/") + 1) || kind;
    if (!allowed) {
      return `<span class="md-image-link-name">${escapeHtml(fallback)}</span>`;
    }
    if (kind === "video") {
      return (
        `<figure class="md-image md-video">` +
        `<video src="${safeHref}" controls playsinline preload="metadata"></video>` +
        `<button type="button" class="btn ghost md-image-dl" data-href="${safeHref}" data-name="${escapeHtml(fallback)}">Download</button>` +
        `</figure>`
      );
    }
    return (
      `<figure class="md-image md-audio">` +
      `<audio src="${safeHref}" controls></audio>` +
      `<button type="button" class="btn ghost md-image-dl" data-href="${safeHref}" data-name="${escapeHtml(fallback)}">Download</button>` +
      `</figure>`
    );
  }

  const CHAT_HIGHLIGHT_LIMIT = 80_000;

  function codeBlockHtml(lang, code) {
    const guessed =
      !String(lang || "").trim()
      && window.TabbyHighlight
      && window.TabbyHighlight.guessLanguage
        ? window.TabbyHighlight.guessLanguage(code)
        : "";
    const label = String(lang || guessed || "").trim() || "code";
    const highlightLang = String(lang || guessed || "").trim();
    const kind = window.TabbyHighlight ? window.TabbyHighlight.language(highlightLang) : "";
    const src = String(code ?? "");
    let body;
    if (window.TabbyHighlight && src.length <= CHAT_HIGHLIGHT_LIMIT) {
      body = window.TabbyHighlight.highlight(highlightLang, src);
    } else {
      body = escapeHtml(src);
    }
    const langClass = kind ? ` class="language-${kind}"` : "";
    return (
      `<div class="md-code">` +
      `<div class="md-code-head"><span class="md-code-lang">${escapeHtml(label)}</span>` +
      `<span class="md-code-tools">` +
      `<button type="button" class="md-code-copy">Copy</button>` +
      `<button type="button" class="md-code-apply">Apply</button>` +
      `<button type="button" class="md-code-insert">Insert</button>` +
      `</span></div>` +
      `<pre><code${langClass}>${body}</code></pre></div>`
    );
  }

  function stripFenceIndent(line, indent) {
    if (!indent) return line;
    if (line.startsWith(indent)) return line.slice(indent.length);
    let n = 0;
    while (n < indent.length && n < line.length && (line[n] === " " || line[n] === "\t")) n += 1;
    return line.slice(n);
  }

  function extractFences(raw) {
    const fences = [];
    const lines = String(raw || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const out = [];
    const openRe = /^(\s*)(`{3,}|~{3,})[ \t]*([\w+-]*)(.*)$/;
    for (let i = 0; i < lines.length; i += 1) {
      const open = openRe.exec(lines[i]);
      if (!open) {
        out.push(lines[i]);
        continue;
      }
      const indent = open[1];
      const marker = open[2];
      const lang = open[3] || "";
      const rest = open[4] || "";
      const fenceChar = marker[0];
      const closeSame = rest.match(fenceChar === "`" ? /`{3,}[ \t]*$/ : /~{3,}[ \t]*$/);
      if (closeSame && rest.slice(0, closeSame.index).trim()) {
        const code = rest.slice(0, closeSame.index).trim();
        const token = `@@CODE${fences.length}@@`;
        fences.push(codeBlockHtml(lang, code));
        out.push(`${indent}${token}`);
        continue;
      }
      if (rest.includes(fenceChar)) {
        out.push(lines[i]);
        continue;
      }
      const body = [];
      i += 1;
      const closeRe =
        fenceChar === "`"
          ? new RegExp(`^\\s*\`{${marker.length},}[ \\t]*$`)
          : new RegExp(`^\\s*~{${marker.length},}[ \\t]*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        body.push(stripFenceIndent(lines[i], indent));
        i += 1;
      }
      const token = `@@CODE${fences.length}@@`;
      fences.push(codeBlockHtml(lang, body.join("\n")));
      out.push(`${indent}${token}`);
    }
    return { text: extractImplicitCode(out.join("\n"), fences), fences };
  }

  function lineCodeKind(line) {
    const raw = String(line || "");
    if (!raw.trim()) return "";
    if (/^@@(?:CODE|IMG)\d+@@$/.test(raw.trim())) return false;
    const t = raw.trim();
    if (/^#{1,3}\s+/.test(t)) return false;
    if (/^\s*<!DOCTYPE/i.test(raw) || /^\s*<\/?[a-zA-Z][\w:-]*\b/.test(raw)) return "html";
    if (/^\s*(?:const|let|var)\s+(?:[\w$]+|\[[^\]]+\]|\{[^}]+\})\s*=/.test(raw)) return "js";
    if (/^\s*(?:async\s+)?function\s+\w+\s*\(/.test(raw)) return "js";
    if (/^\s*class\s+\w+(?:\s+extends\s+\w+)?\s*\{/.test(raw)) return "js";
    if (/^\s*import\s+.+\sfrom\s+['"]/.test(raw)) return "js";
    if (/^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|\{)/.test(raw)) {
      return "js";
    }
    if (/^\s*(?:document|window|console)\./.test(raw)) return "js";
    if (/^\s*(?:if|for|while|switch|catch)\s*\(/.test(raw)) return "js";
    if (/^\s*try\s*\{\s*$/.test(raw)) return "js";
    if (/^\s*\}?\s*else\s*(?:if\s*\(.*\)\s*)?\{\s*$/.test(raw)) return "js";
    if (/^\s*\}?\s*(?:catch\s*\(.*\)|finally)\s*\{\s*$/.test(raw)) return "js";
    if (/^\s*return\b/.test(raw) && /[;(){}=]/.test(raw)) return "js";
    if (/\)\s*=>/.test(raw) || /\b\w+\s*=>\s*[{\(\[]/.test(raw)) return "js";
    if (/`[^`]*\$\{/.test(raw) || (/\$\{[\w$.]+\}/.test(raw) && /=/.test(raw))) return "js";
    if (/^\s*(?:async\s+)?def\s+\w+\s*\(.*\)\s*:\s*$/.test(t)) return "python";
    if (/^\s*class\s+\w+[^:]*:\s*$/.test(t) && !/\{/.test(t)) return "python";
    if (/^\s*--[\w-]+\s*:/.test(raw)) return "css";
    if (/^\s*(?:[.#][\w-]+|:root|@(?:media|keyframes|supports|layer)\b)[^{]*\{\s*$/.test(raw)) {
      return "css";
    }
    if (/^\s*(?:html|body|div|span|nav|header|footer|main|section|article|aside|p|a|ul|ol|li|button|input|img|h[1-6]|canvas|video|audio|figure)\b[^{]*\{\s*$/.test(raw)) {
      return "css";
    }
    const cssProp = /^\s*([a-z][\w-]*)\s*:\s*([^;]+);\s*$/.exec(raw);
    if (cssProp && !/\s/.test(cssProp[1])) {
      const name = cssProp[1];
      const val = cssProp[2];
      if (
        /^(?:align|animation|aspect|backdrop|background|border|bottom|box|clip|color|column|content|cursor|display|filter|flex|float|font|gap|grid|height|inset|isolation|justify|left|letter|line|list|margin|max|min|mix|object|opacity|order|outline|overflow|padding|place|pointer|position|right|row|scroll|text|top|transform|transition|user|vertical|visibility|white|width|word|z-index)(?:-|$)/i.test(name)
        || /(?:px|rem|em|vh|vw|%|#|rgb|hsl|var\(|url\()/i.test(val)
      ) {
        return "css";
      }
    }
    if (/^\s*[{}());,[\]]+\s*$/.test(raw) || /^\s*[)}\]]+[;,]?\s*$/.test(raw)) return "cont";
    const punct = (raw.match(/[{}();=<>[\]]/g) || []).length;
    if (punct >= 3 && /[{};]/.test(raw) && /(?:[=(){}]|=>|<\/?)/.test(raw)) return "code";
    if (/^(?: {4}|\t)/.test(raw) && /[{};=]|<\/?[a-zA-Z]/.test(raw)) return "code";
    return false;
  }

  function extractImplicitCode(src, fences) {
    const lines = String(src || "").split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const kind = lineCodeKind(lines[i]);
      if (!kind || kind === "cont") {
        out.push(lines[i]);
        i += 1;
        continue;
      }
      const start = i;
      i += 1;
      let strongLines = 1;
      let lastCode = start;
      while (i < lines.length) {
        const next = lineCodeKind(lines[i]);
        if (next === false) break;
        if (!next) {
          if (i - lastCode > 1) break;
          i += 1;
          continue;
        }
        lastCode = i;
        if (next !== "cont") strongLines += 1;
        i += 1;
      }
      while (i > lastCode + 1) i -= 1;
      const body = lines.slice(start, i);
      const joined = body.join("\n");
      const strong = /<!DOCTYPE|<html\b|^\s*(?:async\s+)?function\s+\w+/im.test(joined);
      if (strongLines >= 3 || (strong && strongLines >= 2)) {
        const lang = window.TabbyHighlight && window.TabbyHighlight.guessLanguage
          ? window.TabbyHighlight.guessLanguage(joined)
          : "";
        const token = `@@CODE${fences.length}@@`;
        fences.push(codeBlockHtml(lang, joined));
        out.push(token);
      } else {
        out.push(...body);
      }
    }
    return out.join("\n");
  }

  function autolink(html, used, inlineImages) {
    return html.replace(
      /(https?:\/\/[^\s<]+|\/v1\/ui\/gallery\/file\/[^\s<]+|\/ui\/gallery\/file\/[^\s<]+|\/v1\/images\/generated-[^\s<]+)/g,
      (url) => {
        const href = resolveUiUrl(url);
        if (used.has(url) || used.has(href)) return "";
        if (isVideoHref(href)) {
          used.add(href);
          used.add(url);
          return markdownPlayer(href, "video");
        }
        if (isAudioHref(href)) {
          used.add(href);
          used.add(url);
          return markdownPlayer(href, "audio");
        }
        if (isImageHref(href)) {
          used.add(href);
          used.add(url);
          return markdownImage(href, "", inlineImages);
        }
        return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${escapeHtml(url)}</a>`;
      }
    );
  }

  function formatInline(text, used, inlineImages) {
    let html = escapeHtml(text);
    html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    return autolink(html, used, inlineImages);
  }

  function isFenceToken(line) {
    return /^@@CODE\d+@@$/.test(line.trim()) || /^@@IMG\d+@@$/.test(line.trim());
  }

  function renderBlocks(src, used, inlineImages) {
    const lines = String(src || "").split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const at = i;
      const line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }
      if (isFenceToken(line)) {
        out.push(line.trim());
        i += 1;
        continue;
      }
      const heading = /^(#{1,3})\s+(\S.*)$/.exec(line);
      if (heading) {
        const level = heading[1].length;
        out.push(`<h${level}>${formatInline(heading[2], used, inlineImages)}</h${level}>`);
        i += 1;
        continue;
      }
      // The marker must have real text after it. "1. " and "- " used to match
      // the loose test and then fail the item regex, so i never moved and the
      // painter pushed empty lists until the tab ran out of memory.
      const ordered = /^\s*\d+\.\s+\S/.test(line);
      const bullet = /^\s*[-*]\s+\S/.test(line);
      if (ordered || bullet) {
        const itemRe = ordered ? /^\s*\d+\.\s+(\S.*)$/ : /^\s*[-*]\s+(\S.*)$/;
        const otherListRe = ordered ? /^\s*[-*]\s+\S/ : /^\s*\d+\.\s+\S/;
        const tag = ordered ? "ol" : "ul";
        const items = [];
        while (i < lines.length) {
          const item = itemRe.exec(lines[i]);
          if (!item) break;
          const parts = [formatInline(item[1], used, inlineImages)];
          i += 1;
          while (i < lines.length) {
            const raw = lines[i];
            if (!raw.trim()) {
              let j = i + 1;
              while (j < lines.length && !lines[j].trim()) j += 1;
              if (j >= lines.length) break;
              if (itemRe.test(lines[j]) || otherListRe.test(lines[j])) break;
              if (isFenceToken(lines[j]) || /^\s+/.test(lines[j])) {
                i += 1;
                continue;
              }
              break;
            }
            if (itemRe.test(raw) || otherListRe.test(raw)) break;
            if (/^#{1,3}\s+\S/.test(raw)) break;
            if (isFenceToken(raw)) {
              parts.push(raw.trim());
              i += 1;
              continue;
            }
            if (/^\s+/.test(raw)) {
              parts.push(`<br>${formatInline(raw.trim(), used, inlineImages)}`);
              i += 1;
              continue;
            }
            break;
          }
          items.push(`<li>${parts.join("")}</li>`);
        }
        if (items.length) {
          out.push(`<${tag}>${items.join("")}</${tag}>`);
          continue;
        }
      }
      const para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !isFenceToken(lines[i]) &&
        !/^#{1,3}\s+\S/.test(lines[i]) &&
        !/^\s*[-*]\s+\S/.test(lines[i]) &&
        !/^\s*\d+\.\s+\S/.test(lines[i])
      ) {
        para.push(lines[i]);
        i += 1;
      }
      if (i === at) {
        para.push(line);
        i += 1;
      }
      if (para.length) {
        out.push(`<p>${para.map((part) => formatInline(part, used, inlineImages)).join("<br>")}</p>`);
      }
    }
    return out.join("");
  }

  function renderMarkdown(text, options) {
    const inlineImages = !options || options.inlineImages !== false;
    const used = new Set();
    const images = [];
    const extracted = extractFences(String(text || ""));
    let src = extracted.text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
      const href = String(url || "").trim();
      used.add(href);
      used.add(resolveUiUrl(href));
      const token = `@@IMG${images.length}@@`;
      images.push(markdownImage(href, alt, inlineImages));
      return token;
    });
    let html = renderBlocks(src, used, inlineImages);
    html = html.replace(/@@IMG(\d+)@@/g, (_, i) => images[Number(i)] || "");
    html = html.replace(/@@CODE(\d+)@@/g, (_, i) => extracted.fences[Number(i)] || "");
    return html;
  }

  function copyText(text) {
    const value = String(text || "");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(value);
    }
    return new Promise((resolve, reject) => {
      try {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  }

  function selectedText() {
    const sel = window.getSelection();
    return sel ? String(sel).trim() : "";
  }

  function selectionIn(node) {
    if (!node) return "";
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !String(sel).trim()) return "";
    const range = sel.getRangeAt(0);
    if (!node.contains(range.commonAncestorContainer)) return "";
    return String(sel).trim();
  }

  function placeCaret(el, start, end) {
    if (!el || typeof el.focus !== "function") return;
    el.focus();
    if (start == null || end == null || typeof el.setSelectionRange !== "function") return;
    const len = String(el.value || "").length;
    const from = Math.max(0, Math.min(start, len));
    const to = Math.max(from, Math.min(end, len));
    try {
      el.setSelectionRange(from, to);
    } catch {
      /* number inputs and similar fields have no selection */
    }
  }

  function editCut(el) {
    if (!el || el.readOnly || el.disabled) return Promise.resolve();
    const start = el.selectionStart;
    const end = el.selectionEnd;
    if (start == null || start === end) return Promise.resolve();
    const chunk = el.value.slice(start, end);
    return copyText(chunk).then(() => {
      placeCaret(el, start, end);
      el.setRangeText("", start, end, "end");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function editPaste(el, armed) {
    if (!el || el.readOnly || el.disabled) return Promise.resolve();
    const start = armed && armed.start != null ? armed.start : el.selectionStart;
    const end = armed && armed.end != null ? armed.end : el.selectionEnd;
    const apply = (text) => {
      if (!text) return false;
      placeCaret(el, start, end);
      const len = String(el.value || "").length;
      const from = Math.max(0, Math.min(start == null ? len : start, len));
      const to = Math.max(from, Math.min(end == null ? len : end, len));
      el.setRangeText(String(text), from, to, "end");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    };
    const fallback = () => {
      placeCaret(el, start, end);
      try {
        return document.execCommand("paste");
      } catch {
        return false;
      }
    };
    // Prefer a read started in the pointerdown that chose Paste. Starting it
    // later, after the menu button is gone, is no longer a user gesture, so
    // the browser rejects the read and nothing is inserted.
    let read = armed && armed.read;
    if (!read && navigator.clipboard && navigator.clipboard.readText) {
      try {
        read = navigator.clipboard.readText();
      } catch (err) {
        read = Promise.reject(err);
      }
    }
    if (!read) {
      if (fallback()) return Promise.resolve();
      return Promise.reject(new Error("Clipboard paste is not available"));
    }
    return Promise.resolve(read).then((text) => {
      if (!apply(text)) fallback();
    }).catch(() => {
      fallback();
    });
  }

  function inputMenuItems(el, extras) {
    if (!el) return extras || [];
    const start = el.selectionStart == null ? 0 : el.selectionStart;
    const end = el.selectionEnd == null ? 0 : el.selectionEnd;
    const hasSel = start !== end;
    const hasVal = Boolean(el.value);
    const locked = Boolean(el.readOnly || el.disabled);
    const items = [
      {
        label: "Cut",
        disabled: locked || !hasSel,
        kbd: "Ctrl+X",
        run: () => editCut(el),
      },
      {
        label: "Copy",
        disabled: !hasSel,
        kbd: "Ctrl+C",
        run: () => copyText(el.value.slice(start, end)),
      },
      {
        label: "Paste",
        disabled: locked,
        kbd: "Ctrl+V",
        arm: () => {
          const job = { start: el.selectionStart, end: el.selectionEnd, read: null };
          try {
            if (navigator.clipboard && navigator.clipboard.readText) job.read = navigator.clipboard.readText();
          } catch (err) {
            job.read = Promise.reject(err);
          }
          return job;
        },
        run: (armed) => editPaste(el, armed).catch(() => {}),
      },
      {
        label: "Select all",
        disabled: !hasVal,
        kbd: "Ctrl+A",
        run: () => {
          el.focus();
          el.select();
        },
      },
    ];
    if (extras && extras.length) items.push({ sep: true }, ...extras);
    return items;
  }

  let ctxMenu = null;
  let ctxCleanup = null;

  function hideContextMenu() {
    if (ctxCleanup) {
      ctxCleanup();
      ctxCleanup = null;
    }
    if (ctxMenu) {
      ctxMenu.remove();
      ctxMenu = null;
    }
  }

  function normalizeMenuItems(items) {
    const out = [];
    (items || []).forEach((item) => {
      if (!item) return;
      if (item === "—" || item === "-" || item.sep) {
        if (out.length && !out[out.length - 1].sep) out.push({ sep: true });
        return;
      }
      out.push(item);
    });
    while (out.length && out[out.length - 1].sep) out.pop();
    return out;
  }

  function showContextMenu(event, items) {
    const list = normalizeMenuItems(items);
    if (!list.length) return false;
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    hideContextMenu();
    const menu = document.createElement("div");
    menu.className = "ctx-menu";
    menu.setAttribute("role", "menu");
    const buttons = [];
    let index = -1;
    let setActive = () => {};
    list.forEach((item) => {
      if (item.sep) {
        const hr = document.createElement("div");
        hr.className = "ctx-sep";
        hr.setAttribute("role", "separator");
        menu.appendChild(hr);
        return;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.tabIndex = -1;
      btn.id = `ctx-item-${buttons.length}`;
      btn.setAttribute("role", "menuitem");
      btn.className = "ctx-item" + (item.danger ? " is-danger" : "");
      btn.disabled = Boolean(item.disabled);
      const label = document.createElement("span");
      label.textContent = item.label || "";
      btn.appendChild(label);
      if (item.kbd) {
        const kbd = document.createElement("kbd");
        kbd.textContent = item.kbd;
        btn.appendChild(kbd);
      }
      btn.addEventListener("pointerenter", () => {
        if (!btn.disabled) setActive(buttons.indexOf(btn));
      });
      let armed = null;
      let fired = false;
      const fire = (ev) => {
        if (fired || btn.disabled) return;
        fired = true;
        if (ev) ev.preventDefault();
        const run = item.run;
        const payload = armed;
        const result = typeof run === "function" ? run(payload) : null;
        hideContextMenu();
        return result;
      };
      // pointerdown is the gesture browsers accept for a clipboard read, and
      // the field still has its caret. preventDefault keeps that caret from
      // moving onto the menu button before Paste runs.
      btn.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        if (!btn.disabled && typeof item.arm === "function") {
          try { armed = item.arm(); } catch (err) { armed = Promise.reject(err); }
        }
        ev.preventDefault();
      });
      btn.addEventListener("pointerup", (ev) => {
        if (ev.button !== 0) return;
        if (ev.target !== btn && !btn.contains(ev.target)) return;
        fire(ev);
      });
      btn.addEventListener("click", fire);
      menu.appendChild(btn);
      buttons.push(btn);
    });
    if (!buttons.length) return false;
    // A mousedown on a menu button would blur the field the menu was opened
    // from, and Paste then reads the clipboard with no focused document.
    menu.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
    });
    index = buttons.findIndex((btn) => !btn.disabled);
    setActive = (next, dir) => {
      if (!buttons.length) return;
      const step = dir < 0 ? -1 : 1;
      let i = ((next % buttons.length) + buttons.length) % buttons.length;
      let guard = 0;
      while (buttons[i].disabled && guard < buttons.length) {
        i = (i + step + buttons.length) % buttons.length;
        guard += 1;
      }
      if (buttons[i].disabled) return;
      index = i;
      buttons.forEach((btn, n) => {
        const on = n === index;
        btn.classList.toggle("is-active", on);
        if (on) menu.setAttribute("aria-activedescendant", btn.id);
      });
    };
    if (index >= 0) setActive(index, 1);
    document.body.appendChild(menu);
    const x = event && event.clientX != null ? event.clientX : 8;
    const y = event && event.clientY != null ? event.clientY : 8;
    const rect = menu.getBoundingClientRect();
    const pad = 8;
    let left = x;
    let top = y;
    if (left + rect.width > window.innerWidth - pad) left = window.innerWidth - rect.width - pad;
    if (top + rect.height > window.innerHeight - pad) top = Math.max(pad, y - rect.height);
    if (left < pad) left = pad;
    if (top < pad) top = pad;
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;

    const onKey = (ev) => {
      if (!ctxMenu) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        hideContextMenu();
        return;
      }
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        ev.stopPropagation();
        setActive(index + 1, 1);
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        ev.stopPropagation();
        setActive(index - 1, -1);
        return;
      }
      if (ev.key === "Home") {
        ev.preventDefault();
        ev.stopPropagation();
        setActive(0, 1);
        return;
      }
      if (ev.key === "End") {
        ev.preventDefault();
        ev.stopPropagation();
        setActive(buttons.length - 1, -1);
        return;
      }
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        ev.stopPropagation();
        const btn = buttons[index];
        if (btn && !btn.disabled) btn.click();
        return;
      }
      // Any other key belongs to the field that opened the menu.
      hideContextMenu();
    };
    const onPointer = (ev) => {
      if (ctxMenu && ctxMenu.contains(ev.target)) return;
      hideContextMenu();
    };
    const onReposition = () => hideContextMenu();
    const timer = setTimeout(() => {
      document.addEventListener("pointerdown", onPointer, true);
      document.addEventListener("keydown", onKey, true);
      window.addEventListener("resize", onReposition);
      window.addEventListener("scroll", onReposition, true);
    }, 0);
    ctxCleanup = () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition, true);
    };
    ctxMenu = menu;
    return true;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function logLevelClass(line) {
    if (/\b(ERROR|CRITICAL)\b/i.test(line)) return "lvl-error";
    if (/\bWARN(ING)?\b/i.test(line)) return "lvl-warning";
    if (/\bDEBUG\b/i.test(line)) return "lvl-debug";
    return "lvl-info";
  }

  function progressModal({ title = "Working", note = "" } = {}) {
    const existing = document.querySelector(".dialog-modal[data-progress]");
    if (existing && existing._tabbyProgress && !existing._tabbyProgress.closed) {
      const handle = existing._tabbyProgress;
      if (handle.busy) return handle;
      handle.close();
    }

    const wrap = document.createElement("div");
    wrap.className = "dialog-modal";
    wrap.dataset.progress = "1";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.innerHTML =
      '<div class="dialog-card dialog-progress is-busy">' +
      '<div class="progress-head">' +
      '<div class="progress-head-main"><span class="progress-spin" aria-hidden="true"></span><h2></h2></div>' +
      '<span class="muted progress-elapsed">0s</span></div>' +
      '<div class="progress-status">' +
      '<p class="progress-note"></p>' +
      '<p class="progress-idle"></p>' +
      '</div>' +
      '<div class="progress-meter is-indeterminate" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
      '<div class="progress-meter-fill"></div></div>' +
      '<div class="progress-log-wrap">' +
      '<p class="progress-log-hint muted">Waiting for the first log lines…</p>' +
      '<pre class="log-view progress-log" aria-live="polite"></pre></div>' +
      '<div class="dialog-actions"></div></div>';
    wrap.querySelector("h2").textContent = title;
    wrap.querySelector(".progress-note").textContent = note || "Working…";
    document.body.appendChild(wrap);

    const card = wrap.querySelector(".dialog-progress");
    const view = wrap.querySelector(".progress-log");
    const hintEl = wrap.querySelector(".progress-log-hint");
    const actionsEl = wrap.querySelector(".dialog-actions");
    const noteEl = wrap.querySelector(".progress-note");
    const idleEl = wrap.querySelector(".progress-idle");
    const elapsedEl = wrap.querySelector(".progress-elapsed");
    const meterEl = wrap.querySelector(".progress-meter");
    const fillEl = wrap.querySelector(".progress-meter-fill");
    const MAX_LINES = 800;
    const handle = {};
    wrap._tabbyProgress = handle;

    let busy = true;
    let closed = false;
    let stick = true;
    let buffer = [];
    let journal = null;
    let journalRetry = 0;
    let updateTimer = 0;
    let updateSeen = 0;
    let updateRunning = false;
    let updatePrompt = null;
    let clockTimer = 0;
    let currentPercent = null;
    let currentStep = "";
    let lastLogAt = Date.now();
    let idleLatched = false;
    let statusNoteOverride = "";
    const startedAt = Date.now();
    const initialNote = note || "Working…";

    function tickElapsed() {
      elapsedEl.textContent = formatDuration((Date.now() - startedAt) / 1000);
      if (busy) paintIdleHint();
    }
    clockTimer = setInterval(tickElapsed, 500);
    tickElapsed();
    setHintVisible();

    function setHintVisible() {
      if (!hintEl) return;
      hintEl.hidden = buffer.length > 0;
    }

    function paintNote() {
      if (statusNoteOverride) {
        noteEl.textContent = statusNoteOverride;
      } else if (currentStep) {
        noteEl.textContent = currentStep;
      } else {
        noteEl.textContent = initialNote;
      }
      paintIdleHint();
    }

    function paintIdleHint() {
      if (!idleEl) return;
      if (!busy || statusNoteOverride || !currentStep) {
        idleLatched = false;
        if (idleEl.textContent) idleEl.textContent = "";
        return;
      }
      const idle = Date.now() - lastLogAt;
      if (idle >= 8000) idleLatched = true;
      if (!idleLatched) {
        if (idleEl.textContent) idleEl.textContent = "";
        return;
      }
      const wait = formatDuration(Math.max(idle, 0) / 1000);
      const next = `Still working (${wait} since last log line). This step can take a few minutes.`;
      if (idleEl.textContent !== next) idleEl.textContent = next;
    }

    function setProgress(percent, step) {
      if (step) currentStep = String(step);
      if (percent != null && Number.isFinite(Number(percent))) {
        const next = Math.max(0, Math.min(100, Math.round(Number(percent))));
        if (currentPercent == null || next >= currentPercent || next >= 100) {
          currentPercent = next;
          meterEl.classList.remove("is-indeterminate");
          fillEl.style.width = `${currentPercent}%`;
          meterEl.setAttribute("aria-valuenow", String(currentPercent));
          meterEl.setAttribute(
            "aria-valuetext",
            currentStep ? `${currentPercent}% · ${currentStep}` : `${currentPercent}%`
          );
        }
      }
      if (!statusNoteOverride) paintNote();
    }

    function setStep(step) {
      if (!step) return;
      currentStep = String(step);
      if (!statusNoteOverride) paintNote();
    }

    function applyLineProgress(line) {
      const text = String(line || "");
      const pct = /==>\s*\[(\d+)%\]\s*(.*)$/.exec(text);
      if (pct) {
        setProgress(Number(pct[1]), pct[2]);
        return;
      }
      const git = /^(?:remote:\s*)?(Receiving objects|Resolving deltas|Counting objects|Compressing objects|Writing objects):\s+(\d+)%/.exec(text);
      if (git) {
        const mapped = currentPercent == null ? Number(git[2]) : Math.max(currentPercent, Math.round(20 + (Number(git[2]) * 50) / 100));
        setProgress(mapped, `${git[1]} ${git[2]}%`);
        return;
      }
      const rsync = /^\s*[\d,]+\s+(\d+)%\s+[\d.]+[kMGT]?B\/s/i.exec(text);
      if (rsync) {
        setProgress(Number(rsync[1]), currentStep || `${rsync[1]}% copied`);
        return;
      }
    }

    function trimView() {
      if (buffer.length <= MAX_LINES) return;
      buffer = buffer.slice(-MAX_LINES);
      renderAll();
    }

    function renderAll() {
      const frag = document.createDocumentFragment();
      for (const line of buffer) {
        const span = document.createElement("span");
        span.className = logLevelClass(line);
        span.textContent = line;
        frag.appendChild(span);
        frag.appendChild(document.createTextNode("\n"));
      }
      view.replaceChildren(frag);
      if (stick) view.scrollTop = view.scrollHeight;
      setHintVisible();
    }

    function appendLine(line) {
      const text = String(line || "").replace(/\r$/, "");
      if (!text) return;
      lastLogAt = Date.now();
      applyLineProgress(text);
      buffer.push(text);
      setHintVisible();
      if (buffer.length > MAX_LINES) {
        trimView();
        return;
      }
      const span = document.createElement("span");
      span.className = logLevelClass(text);
      span.textContent = text;
      view.appendChild(span);
      view.appendChild(document.createTextNode("\n"));
      if (stick) view.scrollTop = view.scrollHeight;
    }

    function ingestText(text) {
      const incoming = String(text || "").split(/\r\n|\n|\r/).filter((line) => line !== "");
      if (!incoming.length) return;
      const last = buffer[buffer.length - 1];
      const idx = last ? incoming.lastIndexOf(last) : -1;
      const extra = idx >= 0 ? incoming.slice(idx + 1) : incoming;
      extra.forEach(appendLine);
    }

    view.addEventListener("scroll", () => {
      stick = view.scrollTop + view.clientHeight >= view.scrollHeight - 24;
    }, { passive: true });

    function stopJournal() {
      if (journalRetry) {
        clearTimeout(journalRetry);
        journalRetry = 0;
      }
      if (journal) {
        journal.close();
        journal = null;
      }
    }

    function extrasFromHistory(lines) {
      const last = buffer[buffer.length - 1];
      if (last == null) return lines.slice();
      const idx = lines.lastIndexOf(last);
      if (idx >= 0) return lines.slice(idx + 1);
      const have = new Set(buffer.slice(-200));
      return lines.filter((line) => !have.has(line));
    }

    function startJournal() {
      if (closed || journal) return;
      journal = new EventSource(uiPath("logs/stream"));
      journal.addEventListener("log", (event) => {
        try {
          appendLine(JSON.parse(event.data).line || event.data);
        } catch {
          appendLine(event.data);
        }
      });
      journal.onopen = () => {
        api("logs/history?lines=120")
          .then((data) => {
            const lines = Array.isArray(data.lines) ? data.lines : [];
            extrasFromHistory(lines).forEach(appendLine);
          })
          .catch(() => {});
      };
      journal.onerror = () => {
        if (!journal || journal.readyState !== EventSource.CLOSED) return;
        journal.close();
        journal = null;
        if (closed || !busy) return;
        journalRetry = setTimeout(() => {
          journalRetry = 0;
          startJournal();
        }, 800);
      };
    }

    function stopUpdateLog() {
      if (updateTimer) {
        clearInterval(updateTimer);
        updateTimer = 0;
      }
    }

    async function pullUpdateLog() {
      try {
        const data = await api("update/log?lines=500");
        updateRunning = Boolean(data.running);
        const lines = Array.isArray(data.lines) ? data.lines : [];
        if (lines.length < updateSeen) updateSeen = 0;
        const extra = lines.slice(updateSeen);
        updateSeen = lines.length;
        extra.forEach(appendLine);
        if (typeof data.percent === "number") setProgress(data.percent, data.step || currentStep);
        else if (data.step) setStep(data.step);
        if (data.prompt && typeof data.prompt === "object") updatePrompt = data.prompt;
        if (updateRunning && !extra.length) paintIdleHint();
      } catch {
        /* API is down during restart; journal catch-up covers boot logs. */
      }
    }

    function startUpdateLog() {
      if (closed || updateTimer) return;
      pullUpdateLog();
      updateTimer = setInterval(pullUpdateLog, 800);
    }

    function looksReady(data) {
      if (!data || data.ok === false) return false;
      if (gpuSwitchPaused(data)) return false;
      const health = data.health || {};
      return Boolean(data.tabby_model || data.comfy_up || data.llama_up || health.healthy);
    }

    function updateLooksFailed(text) {
      return /Git command failed|Failed to restart tabbyapi|did not become healthy|Update failed|Install failed/i.test(text);
    }

    function updateLooksDone(text) {
      return /Update finished\.|==> \[100%\] (Git update finished|API healthy|Finished)\b/i.test(
        text
      );
    }

    async function waitUntilReady(opts = {}) {
      const requireDown = Boolean(opts.requireDown);
      const watchUpdate = Boolean(opts.watchUpdate);
      let sawBusy = false;
      let sawUpdateRunning = false;
      let updateGoneAt = 0;
      let lastUptime = null;
      const started = Date.now();
      const deadline = started + (Number(opts.timeoutMs) || (watchUpdate ? 45 * 60 * 1000 : 20 * 60 * 1000));
      while (!closed) {
        if (Date.now() > deadline) {
          throw new Error("Timed out waiting for TabbyAPI. See the log above.");
        }
        try {
          const data = await api("status");
          paintGpuFromStatus(data);
          const name = (data && data.switch_target) || "";
          const up = Number(data && data.uptime_s);
          if (Number.isFinite(up)) {
            if (lastUptime != null && up + 5 < lastUptime) sawBusy = true;
            lastUptime = up;
          }
          if (watchUpdate && (updateRunning || currentStep) && !(data && data.restarting)) {
            statusNoteOverride = "";
            paintIdleHint();
          }
          if (data && (data.restarting || data.switching || data.busy)) {
            sawBusy = true;
            if (data.restarting) {
              statusNoteOverride = "";
              setStep("Restarting the API…");
            } else if (!(watchUpdate && (updateRunning || currentStep))) {
              statusNoteOverride = "";
              setStep(name ? `Loading ${name}…` : "Loading…");
            }
          } else if (looksReady(data) && sawBusy && !watchUpdate) {
            paintGpuFromStatus(data);
            return data;
          } else if (
            looksReady(data) &&
            !requireDown &&
            !watchUpdate &&
            Date.now() - started > 2500
          ) {
            paintGpuFromStatus(data);
            return data;
          } else if (
            requireDown &&
            looksReady(data) &&
            updateLooksFailed(buffer.join("\n"))
          ) {
            throw new Error("The update failed before a restart. See the log above.");
          }
          if (watchUpdate) {
            const text = buffer.join("\n");
            if (updateRunning) {
              sawUpdateRunning = true;
              updateGoneAt = 0;
            } else if (sawUpdateRunning && !updateGoneAt) {
              updateGoneAt = Date.now();
            }
            if (updateLooksFailed(text) && !updateRunning) {
              throw new Error("The update failed. See the log above.");
            }
            if (looksReady(data) && updateLooksDone(text) && !updateRunning) {
              paintGpuFromStatus(data);
              return data;
            }
            if (
              looksReady(data) &&
              sawUpdateRunning &&
              !updateRunning &&
              updateGoneAt &&
              Date.now() - updateGoneAt > 2500
            ) {
              paintGpuFromStatus(data);
              return data;
            }
          }
        } catch (err) {
          if (err && /failed before a restart|The update failed|Timed out waiting/i.test(err.message || "")) throw err;
          sawBusy = true;
          if (window.TabbyUI && window.TabbyUI.paintApiDown) window.TabbyUI.paintApiDown(err);
          statusNoteOverride = "API is down. Waiting for it to come back…";
          paintNote();
        }
        await sleep(1500);
      }
      return null;
    }

    function setActions(items) {
      actionsEl.replaceChildren();
      (items || []).forEach((item) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn";
        if (item.primary) btn.classList.add("primary");
        if (item.danger) btn.classList.add("danger");
        btn.textContent = item.label || "OK";
        btn.addEventListener("click", () => {
          if (typeof item.run === "function") item.run();
        });
        actionsEl.appendChild(btn);
      });
      const focusBtn =
        actionsEl.querySelector(".btn.primary, .btn.danger") || actionsEl.querySelector(".btn");
      if (focusBtn) focusBtn.focus();
    }

    function close() {
      if (closed) return;
      closed = true;
      busy = false;
      stopJournal();
      stopUpdateLog();
      if (clockTimer) clearInterval(clockTimer);
      document.removeEventListener("keydown", onKey);
      wrap.remove();
    }

    const onKey = (ev) => {
      if (ev.key !== "Escape") return;
      if (busy) {
        ev.preventDefault();
        return;
      }
      close();
    };
    wrap.addEventListener("click", (ev) => {
      if (ev.target !== wrap || busy) return;
      close();
    });
    document.addEventListener("keydown", onKey);

    Object.assign(handle, {
      setTitle(value) {
        wrap.querySelector("h2").textContent = value || "Working";
      },
      setNote(value) {
        statusNoteOverride = "";
        if (value) currentStep = value;
        noteEl.textContent = value || "";
        paintIdleHint();
      },
      setProgress,
      setBusy(value) {
        busy = Boolean(value);
        card.classList.toggle("is-busy", busy);
        if (!busy) {
          statusNoteOverride = "";
          meterEl.classList.remove("is-indeterminate");
          if (currentPercent == null) setProgress(100, currentStep);
          else paintIdleHint();
        }
      },
      appendLine,
      ingestText,
      startJournal,
      stopJournal,
      startUpdateLog,
      stopUpdateLog,
      waitUntilReady,
      setActions,
      close,
      get busy() {
        return busy;
      },
      get closed() {
        return closed;
      },
      get updatePrompt() {
        return updatePrompt;
      },
    });
    return handle;
  }

  function paintGpuFromStatus(data) {
    window.TabbyUI && window.TabbyUI.paintGpuChip(data);
  }

  async function followRestart(modal) {
    const progress = modal || progressModal({
      title: "Restarting",
      note: "Restarting TabbyAPI. The UI will drop for about a minute.",
    });
    progress.setBusy(true);
    progress.setTitle("Restarting");
    progress.setNote("Restarting TabbyAPI. The UI will drop for about a minute.");
    progress.setActions([]);
    progress.startJournal();
    try {
      const result = await api("restart", { method: "POST", body: {} });
      if (result && result.message) progress.setNote(result.message);
      if (result && result.ok === false) {
        progress.setBusy(false);
        progress.stopJournal();
        throw new Error(result.message || "Could not start a restart.");
      }
    } catch (err) {
      if (err && /Could not start a restart/i.test(err.message || "")) throw err;
      progress.appendLine(String((err && err.message) || err));
    }
    await progress.waitUntilReady({ requireDown: true });
    progress.stopJournal();
    progress.stopUpdateLog();
    progress.setTitle("API is back");
    progress.setProgress(100, "TabbyAPI is healthy again. Reload the UI if pages look stale.");
    progress.setBusy(false);
    return progress;
  }

  function alertModal({ title, text, ok = "OK" } = {}) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "dialog-modal";
      wrap.setAttribute("role", "dialog");
      wrap.setAttribute("aria-modal", "true");
      wrap.innerHTML =
        '<div class="dialog-card">' +
        "<h2></h2>" +
        '<pre class="dialog-text"></pre>' +
        '<div class="dialog-actions">' +
        '<button type="button" class="btn primary dialog-yes"></button>' +
        "</div></div>";
      wrap.querySelector("h2").textContent = title || "Notice";
      wrap.querySelector(".dialog-text").textContent = text || "";
      wrap.querySelector(".dialog-yes").textContent = ok;
      const finish = () => {
        document.removeEventListener("keydown", onKey);
        wrap.remove();
        resolve(true);
      };
      const onKey = (ev) => {
        if (ev.key === "Escape" || ev.key === "Enter") {
          ev.preventDefault();
          finish();
        }
      };
      wrap.querySelector(".dialog-yes").addEventListener("click", finish);
      wrap.addEventListener("click", (ev) => {
        if (ev.target === wrap) finish();
      });
      document.addEventListener("keydown", onKey);
      document.body.appendChild(wrap);
      wrap.querySelector(".dialog-yes").focus();
    });
  }

  function modelVisionOff(data) {
    const status = data || window.TabbyUI.lastGpuStatus || {};
    const card = status.model || {};
    return card.use_vision === false;
  }

  function thinkingOnlyStatus(data) {
    const status = data || window.TabbyUI.lastGpuStatus || {};
    if (status.thinking_only) return true;
    const profile = String(status.profile || "").trim().toLowerCase();
    const map = status.profile_thinking_only || {};
    return Boolean(profile && map[profile]);
  }

  function safeModeStatus(data) {
    const status = data || window.TabbyUI.lastGpuStatus || {};
    return status.safe_mode === true;
  }

  function codingFamilyStatus(data) {
    const status = data || window.TabbyUI.lastGpuStatus || {};
    if (thinkingOnlyStatus(status)) return false;
    if (status.llama_up && !status.tabby_model) return false;
    const blob = [status.profile, status.tabby_model].map((part) => String(part || "").toLowerCase()).join(" ");
    return /\bqwen/.test(blob) || /\bgemma/.test(blob);
  }

  function codeWriteBlockKind(data, detail) {
    if (detail && detail.thinking_only) return "thinking";
    if (detail && detail.writes_files === false && !codingFamilyStatus(data)) return "no_tools";
    const status = data || window.TabbyUI.lastGpuStatus || {};
    if (thinkingOnlyStatus(status)) return "thinking";
    if (status.writes_files === false && !codingFamilyStatus(status)) return "no_tools";
    return "";
  }

  function alertVisionOffImage(data) {
    const status = data || window.TabbyUI.lastGpuStatus || {};
    const profile = String(status.profile || "").trim();
    const pretty = profilePrettyName(profile, status) || profile || "This model";
    return confirmModal({
      title: "This model cannot see pictures",
      text:
        pretty +
        " has vision off, so it will not see your screenshot.\n" +
        "Switch to qwen to look at it, or send the text only.",
      yes: "Switch to qwen",
      no: "Send anyway",
    });
  }

  function alertThinkingOnlyWrite(data, detail) {
    const status = data || window.TabbyUI.lastGpuStatus || {};
    const profile = String(status.profile || "").trim();
    const pretty = profilePrettyName(profile, status) || profile || "This model";
    const kind = codeWriteBlockKind(status, detail);
    if (kind === "thinking") {
      return alertModal({
        title: "Thinking model",
        text:
          pretty +
          " is a thinking chat model. It cannot write Code files.\n" +
          "Switch to qwen or gemma to edit the project.",
        ok: "OK",
      });
    }
    return alertModal({
      title: "Cannot edit files",
      text:
        pretty +
        " cannot write Code files.\n" +
        "Switch to qwen or gemma to edit the project.",
      ok: "OK",
    });
  }

  function alertSafeModeAgent(data, detail) {
    const status = data || window.TabbyUI.lastGpuStatus || {};
    const profile = String(status.profile || "").trim();
    const pretty = profilePrettyName(profile, status) || profile || "This model";
    const fromServer = detail && typeof detail === "object" ? String(detail.message || "").trim() : "";
    return alertModal({
      title: "Safe Mode ON",
      text:
        fromServer ||
        (
          pretty +
          " has Safe Mode on. Chat is text-only. " +
          "Model-initiated tools and Code Agent actions are disabled. " +
          "Ask and Plan can still read the project."
        ),
      ok: "OK",
    });
  }

  function confirmModal({ title, text, yes = "Restart", no = "Skip", other = "" } = {}) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "dialog-modal";
      wrap.setAttribute("role", "dialog");
      wrap.setAttribute("aria-modal", "true");
      wrap.innerHTML =
        '<div class="dialog-card">' +
        "<h2></h2>" +
        '<pre class="dialog-text"></pre>' +
        '<div class="dialog-actions">' +
        '<button type="button" class="btn dialog-no"></button>' +
        (other ? '<button type="button" class="btn dialog-other"></button>' : "") +
        '<button type="button" class="btn danger dialog-yes"></button>' +
        "</div></div>";
      wrap.querySelector("h2").textContent = title || "Confirm";
      wrap.querySelector(".dialog-text").textContent = text || "";
      wrap.querySelector(".dialog-no").textContent = no;
      wrap.querySelector(".dialog-yes").textContent = yes;
      const otherBtn = wrap.querySelector(".dialog-other");
      if (otherBtn) otherBtn.textContent = other;
      const finish = (value) => {
        document.removeEventListener("keydown", onKey);
        wrap.remove();
        resolve(value);
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") finish(false);
      };
      wrap.querySelector(".dialog-no").addEventListener("click", () => finish(false));
      wrap.querySelector(".dialog-yes").addEventListener("click", () => finish(true));
      if (otherBtn) otherBtn.addEventListener("click", () => finish("other"));
      wrap.addEventListener("click", (ev) => {
        if (ev.target === wrap) finish(false);
      });
      document.addEventListener("keydown", onKey);
      document.body.appendChild(wrap);
      wrap.querySelector(".dialog-yes").focus();
    });
  }

  function promptModal({
    title,
    text,
    label,
    yes = "Save",
    no = "Cancel",
    type = "text",
    minlength = 0,
    autocomplete = "off",
    value = "",
    placeholder = "",
    fields,
  } = {}) {
    return new Promise((resolve) => {
      const specs = Array.isArray(fields) && fields.length
        ? fields
        : [{ name: "value", label, value, placeholder, type, minlength, autocomplete, required: true }];
      const multi = Array.isArray(fields) && fields.length > 0;
      const wrap = document.createElement("div");
      wrap.className = "dialog-modal";
      wrap.setAttribute("role", "dialog");
      wrap.setAttribute("aria-modal", "true");
      const fieldHtml = specs
        .map((spec) => {
          const name = String(spec.name || "value");
          return (
            '<label><span class="dialog-label"></span>' +
            `<input class="dialog-input" data-field="${name.replace(/"/g, "")}" /></label>`
          );
        })
        .join("");
      wrap.innerHTML =
        '<div class="dialog-card">' +
        "<h2></h2>" +
        '<p class="dialog-text" hidden></p>' +
        '<form class="dialog-form">' +
        fieldHtml +
        '<div class="dialog-actions">' +
        '<button type="button" class="btn dialog-no"></button>' +
        '<button type="submit" class="btn primary dialog-yes"></button>' +
        "</div></form></div>";
      wrap.querySelector("h2").textContent = title || "Enter a value";
      const textEl = wrap.querySelector(".dialog-text");
      if (text) {
        textEl.hidden = false;
        textEl.textContent = text;
      }
      const inputs = Array.from(wrap.querySelectorAll(".dialog-input"));
      specs.forEach((spec, index) => {
        const lab = wrap.querySelectorAll(".dialog-label")[index];
        const input = inputs[index];
        if (lab) lab.textContent = spec.label || "";
        if (!input) return;
        input.type = spec.type === "password" || type === "password" ? "password" : "text";
        input.autocomplete = spec.autocomplete || autocomplete || "off";
        if (spec.placeholder) input.placeholder = spec.placeholder;
        if (spec.value) input.value = String(spec.value);
        const min = Number(spec.minlength || minlength) || 0;
        if (min) {
          input.minLength = min;
          input.required = true;
        }
        if (spec.required) input.required = true;
        if (spec.maxlength) input.maxLength = Number(spec.maxlength) || spec.maxlength;
      });
      wrap.querySelector(".dialog-no").textContent = no;
      wrap.querySelector(".dialog-yes").textContent = yes;
      const finish = (result) => {
        document.removeEventListener("keydown", onKey);
        wrap.remove();
        resolve(result);
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          finish(null);
        }
      };
      wrap.querySelector(".dialog-no").addEventListener("click", () => finish(null));
      wrap.querySelector("form").addEventListener("submit", (ev) => {
        ev.preventDefault();
        const values = {};
        let first = "";
        for (let i = 0; i < specs.length; i += 1) {
          const spec = specs[i];
          const input = inputs[i];
          const raw = String((input && input.value) || "");
          const min = Number(spec.minlength || minlength) || 0;
          if (min && raw.length < min) return;
          if ((spec.required || (!multi && i === 0)) && !raw.trim()) return;
          const key = spec.name || "value";
          values[key] = raw;
          if (!first) first = raw;
        }
        finish(multi ? values : first);
      });
      wrap.addEventListener("click", (ev) => {
        if (ev.target === wrap) finish(null);
      });
      document.addEventListener("keydown", onKey);
      document.body.appendChild(wrap);
      const firstInput = inputs[0];
      if (firstInput) {
        firstInput.focus();
        if (firstInput.value) firstInput.select();
      }
    });
  }

  function shortcutRow(label, keysHtml) {
    return "<li><span>" + label + '</span><span class="shortcut-keys">' + keysHtml + "</span></li>";
  }

  function showShortcuts() {
    const existing = document.querySelector(".dialog-modal[data-shortcuts]");
    if (existing) {
      existing.querySelector(".dialog-yes") && existing.querySelector(".dialog-yes").focus();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "dialog-modal";
      wrap.dataset.shortcuts = "1";
      wrap.setAttribute("role", "dialog");
      wrap.setAttribute("aria-modal", "true");
      wrap.innerHTML =
        '<div class="dialog-card">' +
        "<h2>Keyboard shortcuts</h2>" +
        '<div class="dialog-body"><div class="shortcuts">' +
        '<section><h3>Composer</h3><ul class="shortcuts-list">' +
        shortcutRow("Send", "<kbd>Enter</kbd>") +
        shortcutRow("New line", "<kbd>Shift</kbd>+<kbd>Enter</kbd>") +
        shortcutRow("Slash commands", "<kbd>/</kbd>") +
        shortcutRow("Attach a project file", "<kbd>@</kbd>") +
        shortcutRow("Recall sent text", "<kbd>↑</kbd><kbd>↓</kbd>") +
        "</ul></section>" +
        '<section><h3>Chats</h3><ul class="shortcuts-list">' +
        shortcutRow("Cycle chats", "<kbd>Tab</kbd>") +
        shortcutRow("Search chats", "<kbd>Ctrl</kbd>+<kbd>K</kbd>") +
        shortcutRow("Find in chat", "<kbd>Ctrl</kbd>+<kbd>F</kbd>") +
        shortcutRow("New chat", "<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd>") +
        shortcutRow("Stop or close", "<kbd>Esc</kbd>") +
        "</ul></section>" +
        '<section><h3>Workspace</h3><ul class="shortcuts-list">' +
        shortcutRow("Jump to file", "<kbd>Ctrl</kbd>+<kbd>P</kbd>") +
        shortcutRow("Find in files", "<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>") +
        shortcutRow("Save file", "<kbd>Ctrl</kbd>+<kbd>S</kbd>") +
        shortcutRow("Split editor", "<kbd>Ctrl</kbd>+<kbd>\\</kbd>") +
        shortcutRow("Go to definition", "<kbd>F12</kbd>") +
        shortcutRow("Find references", "<kbd>Shift</kbd>+<kbd>F12</kbd>") +
        shortcutRow("Format document", "<kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd>") +
        shortcutRow("Cycle Agent / Ask / Plan", "<kbd>Shift</kbd>+<kbd>Tab</kbd>") +
        shortcutRow("Toggle terminal", "<kbd>Ctrl</kbd>+<kbd>`</kbd>") +
        shortcutRow("New preview tab", "<kbd>Ctrl</kbd>+<kbd>T</kbd>") +
        shortcutRow("Close preview tab", "<kbd>Ctrl</kbd>+<kbd>W</kbd>") +
        shortcutRow("Focus preview address", "<kbd>Ctrl</kbd>+<kbd>L</kbd>") +
        shortcutRow("More actions", "<kbd>Right-click</kbd>") +
        "</ul></section>" +
        "</div></div>" +
        '<div class="dialog-actions">' +
        '<button type="button" class="btn primary dialog-yes">Close</button>' +
        "</div></div>";
      const finish = () => {
        document.removeEventListener("keydown", onKey);
        wrap.remove();
        resolve();
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          finish();
        }
      };
      wrap.querySelector(".dialog-yes").addEventListener("click", finish);
      wrap.addEventListener("click", (ev) => {
        if (ev.target === wrap) finish();
      });
      document.addEventListener("keydown", onKey);
      document.body.appendChild(wrap);
      wrap.querySelector(".dialog-yes").focus();
    });
  }

  const THEME_BOOT = window.TABBY_THEME_BOOT || {};
  const THEME_FAMILIES = THEME_BOOT.FAMILIES || ["midnight", "ember", "glacier", "moss", "contrast"];
  const THEME_LABELS = THEME_BOOT.LABELS || {
    midnight: "Midnight",
    ember: "Ember",
    glacier: "Glacier",
    moss: "Moss",
    contrast: "Contrast",
  };
  const THEME_MODES = THEME_BOOT.MODES || ["dark", "light", "system"];
  const MODE_LABELS = THEME_BOOT.MODE_LABELS || { dark: "Dark", light: "Light", system: "System" };
  const PREFS_SAVE_MS = 400;

  function clonePrefs(raw) {
    try {
      return JSON.parse(JSON.stringify(raw && typeof raw === "object" ? raw : {}));
    } catch {
      return {};
    }
  }

  let prefsState = clonePrefs(window.TABBY_UI_PREFS);
  window.TABBY_UI_PREFS = prefsState;
  let prefsTimer = 0;
  let prefsDirty = false;
  let prefsFlushing = Promise.resolve();

  function mergePrefsPatch(base, patch) {
    const next = Object.assign({}, base, patch);
    if (patch && patch.layout) {
      next.layout = Object.assign({}, base.layout || {}, patch.layout);
    }
    if (patch && patch.samplers) {
      next.samplers = Object.assign({}, base.samplers || {}, patch.samplers);
    }
    if (patch && patch.wsOpen) {
      next.wsOpen = Object.assign({}, base.wsOpen || {}, patch.wsOpen);
    }
    return next;
  }

  function suspendPersistence() {
    window.TABBY_SUSPEND_PERSIST = true;
    prefsDirty = false;
    if (prefsTimer) {
      clearTimeout(prefsTimer);
      prefsTimer = 0;
    }
  }

  function flushPrefs() {
    if (window.TABBY_SUSPEND_PERSIST) return prefsFlushing;
    if (prefsTimer) {
      clearTimeout(prefsTimer);
      prefsTimer = 0;
    }
    if (!prefsDirty) return prefsFlushing;
    prefsDirty = false;
    const snapshot = clonePrefs(prefsState);
    prefsFlushing = prefsFlushing
      .then(() => api("prefs", { method: "PUT", body: snapshot }))
      .catch(() => {});
    return prefsFlushing;
  }

  function schedulePrefsSave() {
    if (prefsTimer) clearTimeout(prefsTimer);
    prefsTimer = setTimeout(() => {
      prefsTimer = 0;
      flushPrefs();
    }, PREFS_SAVE_MS);
  }

  function patchPrefs(patch) {
    prefsState = mergePrefsPatch(prefsState, patch);
    window.TABBY_UI_PREFS = prefsState;
    if (window.TabbyUI) window.TabbyUI.prefs = prefsState;
    prefsDirty = true;
    schedulePrefsSave();
    return prefsState;
  }

  window.addEventListener("pagehide", () => {
    flushPrefs();
  });

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function getTheme() {
    const v = prefsState.theme;
    if (THEME_FAMILIES.includes(v)) return v;
    return THEME_BOOT.family ? THEME_BOOT.family() : "midnight";
  }

  function getMode() {
    const v = prefsState.mode;
    if (THEME_MODES.includes(v)) return v;
    return THEME_BOOT.mode ? THEME_BOOT.mode() : "dark";
  }

  function resolvedTheme() {
    return THEME_BOOT.resolved ? THEME_BOOT.resolved() : `${getTheme()}-dark`;
  }

  function applyTheme() {
    const id = resolvedTheme();
    if (THEME_BOOT.apply) THEME_BOOT.apply(id);
    else document.documentElement.setAttribute("data-theme", id);
    document.dispatchEvent(
      new CustomEvent("tabby-theme-change", {
        detail: { theme: getTheme(), mode: getMode(), resolved: id },
      })
    );
  }

  function setTheme(family) {
    if (!THEME_FAMILIES.includes(family)) return;
    patchPrefs({ theme: family });
    applyTheme();
  }

  function setMode(mode) {
    if (!THEME_MODES.includes(mode)) return;
    patchPrefs({ mode });
    applyTheme();
  }

  const ZOOM_MIN = 75;
  const ZOOM_MAX = 150;
  const ZOOM_STEP = 5;
  const ZOOM_DEFAULT = 100;

  function clampZoom(n) {
    const stepped = Math.round(Number(n) / ZOOM_STEP) * ZOOM_STEP;
    if (!Number.isFinite(stepped)) return ZOOM_DEFAULT;
    return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, stepped));
  }

  function getZoom() {
    return clampZoom(prefsState.zoom);
  }

  function applyZoom(pct) {
    const value = clampZoom(pct == null ? getZoom() : pct);
    document.documentElement.style.setProperty("--ui-zoom", String(value / 100));
    return value;
  }

  function zoomFactor() {
    return getZoom() / 100;
  }

  function setZoom(pct) {
    const value = applyZoom(pct);
    patchPrefs({ zoom: value });
    window.dispatchEvent(new Event("tabby-zoom-change"));
    window.dispatchEvent(new Event("resize"));
    return value;
  }

  applyZoom();

  function followUpSuggestions(text) {
    const clean = String(text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const out = [];
    const seen = new Set();
    const add = (value) => {
      const item = String(value || "").replace(/\s+/g, " ").trim();
      if (item.length < 8 || item.length > 90) return;
      const key = item.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(item);
    };
    const questions = clean.match(/[^.!?]{12,80}\?/g) || [];
    questions.slice(0, 2).forEach((item) => add(item));
    add("Explain that in more detail");
    add("Give a concrete example");
    if (/\b(how|steps|install|setup|config)/i.test(clean)) add("Walk through the steps");
    return out.slice(0, 3);
  }

  if (window.matchMedia) {
    const schemeQuery = matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => {
      if (getMode() === "system") applyTheme();
    };
    if (schemeQuery.addEventListener) schemeQuery.addEventListener("change", onScheme);
    else if (schemeQuery.addListener) schemeQuery.addListener(onScheme);
  }

  function jobBusyStatus(status) {
    return status === "queued" || status === "running" || status === "cancelling";
  }

  function downloadJobLine(job) {
    if (!job) return "";
    const bits = [];
    if (job.message) bits.push(job.message);
    if (job.file && job.file !== job.message) bits.push(job.file);
    const total = Number(job.bytes_total) || 0;
    const done = Number(job.bytes_done) || 0;
    if (done || total) {
      bits.push(total ? `${formatBytes(done)} / ${formatBytes(total)}` : formatBytes(done));
    }
    return bits.join(" · ");
  }

  function paintDownloadJob(modal, job) {
    if (!modal || !job) return;
    const line = downloadJobLine(job);
    const total = Number(job.bytes_total) || 0;
    const done = Number(job.bytes_done) || 0;
    let percent = job.percent;
    if (total > 0) {
      percent = Math.max(0, Math.min(100, Math.round((done * 100) / total)));
      if (jobBusyStatus(job.status) && percent >= 100) percent = 99;
    }
    if (percent != null) modal.setProgress(percent, line || job.status || "Downloading");
    else if (line) modal.setNote(line);
    if (line && line !== modal._lastDownloadLine) {
      modal._lastDownloadLine = line;
      modal.appendLine(line);
    }
  }

  function missingProfileToken(text, data) {
    const raw = String(text || "").trim();
    const lower = raw.toLowerCase();
    let token = "";
    const sw = lower.match(/^\/?(?:please\s+)?(?:switch(?:\s+to)?|use)\s+(\S+)/);
    const slash = lower.match(/^\/([a-z][\w.-]*)\s*$/);
    if (sw) token = sw[1].replace(/[!.]+$/, "");
    else if (slash) token = slash[1];
    if (!token || token === "comfy" || token === "flux" || token === "llm") return "";
    if (token === "help" || token === "restart" || token === "list" || token === "models") return "";
    const readyMap = (data && data.profile_ready) || {};
    if (readyMap[token] === false) return token;
    return "";
  }

  function profilePrettyName(token, data) {
    const labels = (data && data.profile_labels) || {};
    return labels[token] || token;
  }

  async function confirmMissingModelDownload(token, data) {
    const pretty = profilePrettyName(token, data);
    if (!window.TabbyUI || !window.TabbyUI.isAdmin) {
      await confirmModal({
        title: "Model not installed",
        text: `${pretty} is not on this machine. An administrator can download it on the Models page.`,
        yes: "OK",
        no: "Close",
      });
      return false;
    }
    return confirmModal({
      title: "Download model?",
      text: `${pretty} is not installed. Download it from Hugging Face now? This can take a while.`,
      yes: "Download",
      no: "Cancel",
    });
  }

  async function followCatalogDownload(token, { pretty } = {}) {
    const label = pretty || token;
    const modal = progressModal({
      title: `Downloading ${label}`,
      note: "Starting download from Hugging Face…",
    });
    modal.setActions([{
      label: "Cancel",
      run: () => {
        api("models/job/cancel", { method: "POST", body: {} }).catch(() => {});
      },
    }]);

    let started;
    try {
      started = await api("models/download", { method: "POST", body: { kind: "catalog", pick_id: token } });
    } catch (err) {
      const msg = (err && err.message) || String(err);
      if (/already running/i.test(msg)) {
        started = await api("models/job");
      } else {
        modal.setBusy(false);
        modal.setTitle("Download failed");
        modal.setNote(msg);
        modal.appendLine(msg);
        modal.setActions([{ label: "Close", primary: true, run: () => modal.close() }]);
        return { ok: false, reason: "error", error: msg, modal };
      }
    }
    if (!(started && started.job)) {
      modal.setBusy(false);
      modal.setTitle("Download failed");
      modal.setNote("The download did not start.");
      modal.setActions([{ label: "Close", primary: true, run: () => modal.close() }]);
      return { ok: false, reason: "error", modal };
    }
    paintDownloadJob(modal, started.job);

    while (!modal.closed) {
      await sleep(1000);
      if (modal.closed) break;
      let data;
      try {
        data = await api("models/job");
      } catch (err) {
        modal.appendLine((err && err.message) || String(err));
        continue;
      }
      const job = data.job || {};
      paintDownloadJob(modal, job);
      if (jobBusyStatus(job.status)) continue;
      modal.setBusy(false);
      if (job.status === "done") {
        modal.setTitle("Download finished");
        modal.setNote(job.message || `${label} is installed.`);
        modal.setProgress(100, job.message || "Download finished");
        modal.setActions([{ label: "Close", primary: true, run: () => modal.close() }]);
        return { ok: true, job, modal };
      }
      const failed = job.status === "cancelled" ? "Download cancelled" : "Download failed";
      modal.setTitle(failed);
      modal.setNote(job.error || job.message || failed);
      modal.setActions([{ label: "Close", primary: true, run: () => modal.close() }]);
      return { ok: false, reason: job.status || "error", job, modal };
    }
    return { ok: false, reason: "closed", modal };
  }

  async function refreshGpuAfterDownload() {
    try {
      const next = await api("status");
      if (window.TabbyUI && typeof window.TabbyUI.paintGpuChip === "function") {
        window.TabbyUI.paintGpuChip(next);
      }
      return next;
    } catch (_) {
      return null;
    }
  }

  async function offerMissingModelDownload(token, data, opts) {
    opts = opts || {};
    if (!(await confirmMissingModelDownload(token, data))) {
      return { ok: false, reason: "cancelled" };
    }
    const pretty = profilePrettyName(token, data);
    const result = await followCatalogDownload(token, { pretty });
    if (result.ok) {
      await refreshGpuAfterDownload();
      if (opts.loadAfter !== false && result.modal && !result.modal.closed) {
        result.modal.setActions([
          { label: "Close", run: () => result.modal.close() },
          {
            label: `Load ${token}`,
            primary: true,
            run: async () => {
              result.modal.close();
              await api("gpu", { method: "POST", body: { mode: token } });
              await refreshGpuAfterDownload();
            },
          },
        ]);
      }
    }
    return result;
  }

  function gpuIsServing(data) {
    return Boolean(
      data && (data.tabby_model || data.llama_up || data.comfy_up || data.loaded)
    );
  }

  function comfyIsStarting(data) {
    if (!data || data.comfy_up) return false;
    if (data.tabby_model || data.llama_up) return false;
    const target = String(data.switch_target || "").toLowerCase();
    if (target === "comfy" || target === "flux") return true;
    const phase = data.job && String(data.job.phase || "");
    return phase === "starting_comfy";
  }

  function gpuSwitchPaused(data) {
    if (!data) return false;
    if (data.restarting || data.down) return true;
    if (comfyIsStarting(data)) return true;
    if (gpuIsServing(data)) return false;
    return Boolean(data.switching || data.busy);
  }

  /** Derive the gpu store slice from raw status data. */
  function gpuStoreValue(data) {
    if (!data) return { status: null, switching: false, serving: false, mode: "" };
    return {
      status: data,
      switching: gpuSwitchPaused(data),
      serving: gpuIsServing(data),
      mode: String(data.gpu_mode || "").toLowerCase(),
    };
  }

  /** Push gpu status into TabbyStore when available. */
  function syncGpuStore(data) {
    if (window.TabbyStore) TabbyStore.set("gpu", gpuStoreValue(data));
  }

  window.TabbyUI = {
    base: uiBase,
    path: uiPath,
    redirectToLogin,
    resolveUiUrl,
    api,
    $,
    $all,
    copyText,
    selectedText,
    selectionIn,
    editCut,
    editPaste,
    inputMenuItems,
    hideContextMenu,
    showContextMenu,
    alertModal,
    thinkingOnlyStatus,
    safeModeStatus,
    codingFamilyStatus,
    codeWriteBlockKind,
    modelVisionOff,
    alertVisionOffImage,
    alertThinkingOnlyWrite,
    alertSafeModeAgent,
    confirmModal,
    promptModal,
    progressModal,
    followRestart,
    isAdmin: false,
    missingProfileToken,
    confirmMissingModelDownload,
    followCatalogDownload,
    offerMissingModelDownload,
    showShortcuts,
    escapeHtml,
    looksLikeHtml,
    httpErrorMessage,
    readNdjson,
    formatBytes,
    formatDuration,
    formatAssistantContent,
    parseToolArguments,
    splitThinkFromContent,
    followUpSuggestions,
    renderMarkdown,
    cssVar,
    getTheme,
    setTheme,
    getMode,
    setMode,
    getZoom,
    zoomFactor,
    setZoom,
    applyZoom,
    resolvedTheme,
    applyTheme,
    prefs: prefsState,
    patchPrefs,
    flushPrefs,
    suspendPersistence,
    THEME_FAMILIES,
    THEME_LABELS,
    THEME_MODES,
    MODE_LABELS,
    skeletonRows(count, container) {
      const n = Math.max(0, Number(count) || 0);
      const frag = document.createDocumentFragment();
      for (let i = 0; i < n; i += 1) {
        const row = document.createElement("div");
        row.className = "skeleton-row";
        row.setAttribute("aria-hidden", "true");
        frag.appendChild(row);
      }
      if (container) {
        container.replaceChildren(frag);
      }
      return frag;
    },
    clearSkeleton(container) {
      if (!container) return;
      const items = container.querySelectorAll(".skeleton-row, .skeleton-bubble, .skeleton-card");
      items.forEach((el) => el.remove());
    },
    lastGpuStatus: null,
    gpuIsServing,
    comfyIsStarting,
    gpuSwitchPaused,
    formatTokenCount(count) {
      const n = Math.max(0, Number(count) || 0);
      if (n >= 1000000 - 500) return `${(n / 1000000).toFixed(1)}M`;
      if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
      return String(Math.round(n));
    },
    paintContextUsage(info) {
      const chip = document.getElementById("context-chip");
      if (!chip) return;
      const max = Number(info && info.max);
      if (!info || info.hide || !(max > 0)) {
        chip.hidden = true;
        chip.classList.remove("warning", "error");
        chip.setAttribute("aria-expanded", "false");
        const panel = document.getElementById("context-menu-panel");
        if (panel) panel.hidden = true;
        return;
      }
      const used = Math.max(0, Number(info.used) || 0);
      const estimated = Boolean(info.estimated);
      const pct = (used / max) * 100;
      const clamped = Math.max(0, Math.min(100, pct));
      const circ = 2 * Math.PI * 14;
      const arc = chip.querySelector(".progress-arc");
      if (arc) arc.setAttribute("stroke-dashoffset", String(circ - (clamped / 100) * circ));
      chip.classList.toggle("warning", pct >= 75 && pct < 90);
      chip.classList.toggle("error", pct >= 90);
      const rounded = Math.min(100, Math.round(pct));
      const pctLabel = document.getElementById("context-chip-pct");
      if (pctLabel) pctLabel.textContent = `${rounded}%`;
      const tokens = `${this.formatTokenCount(used)} / ${this.formatTokenCount(max)} tokens`;
      chip.title = estimated ? `${tokens} (estimated)` : tokens;
      chip.setAttribute("aria-label", `Context window usage: ${rounded}%`);
      chip.hidden = false;
      const tokenEl = document.getElementById("context-usage-tokens");
      if (tokenEl) tokenEl.textContent = tokens;
      const pctEl = document.getElementById("context-usage-pct");
      if (pctEl) pctEl.textContent = `${rounded}%`;
      const note = document.getElementById("context-usage-note");
      if (note) note.hidden = pct < 75;
      const est = document.getElementById("context-usage-est");
      if (est) est.hidden = !estimated;
    },
    paintGpuChip(data) {
      const chip = document.getElementById("gpu-chip");
      if (!chip) return;
      const labelEl = document.getElementById("gpu-chip-label") || chip;
      if (!data) {
        this.paintApiDown();
        return;
      }
      this.lastGpuStatus = data;
      const queue = data.stack_queue || {};
      const holderTitle = String(queue.hint || "The stack is being used")
        .replace(/\s*You are in a queue\.?/gi, "")
        .replace(/\s*You are number \d+\.?/gi, "")
        .replace(/\s*Your previous request is still running\.?/gi, "")
        .replace(/\s*Your request will wait\.?/gi, "")
        .trim();
      if (data.gpu_waiting) {
        const name = data.switch_target || data.profile || "model";
        const text = `WAITING · ${name}`;
        labelEl.textContent = text;
        chip.className = "chip warn is-busy";
        chip.title = holderTitle || `Waiting to switch to ${name}`;
        chip.setAttribute("aria-label", text);
        window.dispatchEvent(new CustomEvent("tabby-gpu-status", { detail: data }));
        syncGpuStore(data);
        return;
      }
      if (this.gpuSwitchPaused(data)) {
        const name = data.switch_target || data.profile || "model";
        const key = String(name).toLowerCase();
        const comfy = key === "comfy" || key === "flux";
        const text = data.restarting || data.down ? "RESTARTING" : `LOADING · ${name}`;
        labelEl.textContent = text;
        chip.className = "chip warn is-busy";
        chip.title = data.restarting
          ? "API is restarting"
          : comfy
            ? "Loading Comfy. Chat is paused until it is ready."
            : `Loading ${name}. Chat is paused until the model is ready.`;
        chip.setAttribute("aria-label", text);
        window.dispatchEvent(new CustomEvent("tabby-gpu-status", { detail: data }));
        syncGpuStore(data);
        return;
      }
      if (queue.busy && !queue.mine) {
        const kind = String(queue.kind || "chat");
        const kindLabel =
          kind === "image" ? "images" : kind === "code" ? "code" : kind === "gpu" ? "gpu" : "chat";
        const text = `IN USE · ${kindLabel}`;
        labelEl.textContent = text;
        chip.className = "chip warn";
        chip.title = holderTitle || "The stack is being used";
        chip.setAttribute("aria-label", text);
        window.dispatchEvent(new CustomEvent("tabby-gpu-status", { detail: data }));
        syncGpuStore(data);
        return;
      }
      const loaded = this.gpuIsServing(data);
      const mode = loaded ? (data.gpu_mode || "gpu") : "idle";
      const pretty = ((data.profile_labels || {})[data.profile] || "").trim();
      const label = pretty || data.profile || data.tabby_model || "idle";
      const text = loaded
        ? `${String(mode).toUpperCase()} · ${label}`
        : `UNLOADED · ${label}`;
      labelEl.textContent = text;
      chip.className = "chip" + (loaded && mode === "llm" ? " ok" : " warn");
      const parts = ["Click to switch model"];
      if (!loaded) parts.unshift("Nothing is serving");
      if (data.profile && pretty && data.profile !== pretty) parts.push(data.profile);
      if (data.tabby_model && data.tabby_model !== pretty && data.tabby_model !== label) {
        parts.push(data.tabby_model);
      }
      if (data.model && data.model.use_vision === false) {
        parts.push("Vision off — pictures are not seen");
      }
      chip.title = parts.join(" · ");
      chip.setAttribute("aria-label", `GPU and model: ${text}`);
      window.dispatchEvent(new CustomEvent("tabby-gpu-status", { detail: data }));
      syncGpuStore(data);
    },
    paintApiDown(err) {
      const chip = document.getElementById("gpu-chip");
      if (!chip) return;
      const labelEl = document.getElementById("gpu-chip-label") || chip;
      const raw = (err && err.message) || "";
      const prev = this.lastGpuStatus || {};
      const code = ((raw.match(/\((\d{3})\)/) || [])[1] || "").trim();
      const bounce = Boolean(
        prev.switching
          || prev.restarting
          || prev.busy
          || prev.gpu_waiting
          || (prev.profile && (code === "502" || code === "503" || code === "504"))
      );
      if (bounce) {
        const text = "RESTARTING";
        labelEl.textContent = text;
        chip.className = "chip warn is-busy";
        chip.title = raw || "API is restarting";
        chip.setAttribute("aria-label", text);
        this.lastGpuStatus = Object.assign({}, prev, {
          down: true,
          restarting: true,
          busy: true,
          switch_target: prev.switch_target || prev.profile || "llm",
        });
        window.dispatchEvent(new CustomEvent("tabby-gpu-status", { detail: this.lastGpuStatus }));
        syncGpuStore(this.lastGpuStatus);
        return;
      }
      let detail = "reconnecting";
      if (code) detail = code;
      else if (/unreachable/i.test(raw)) detail = "unreachable";
      else if (/restart/i.test(raw)) detail = "restarting";
      const text = `DOWN · ${detail}`;
      labelEl.textContent = text;
      chip.className = "chip bad";
      chip.title = raw || "API unavailable";
      chip.setAttribute("aria-label", text);
      this.lastGpuStatus = Object.assign({}, prev, { down: true });
      window.dispatchEvent(new CustomEvent("tabby-gpu-status", { detail: this.lastGpuStatus }));
      syncGpuStore(this.lastGpuStatus);
    },
  };
})();
