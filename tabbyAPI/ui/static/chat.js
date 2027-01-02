/* chat.js — Coordinator. Builds the chat HTML shell, calls module init
 * functions, handles the chat log, streaming, message rendering, compose area,
 * sidebar, and coordinates between Chat and Code modes.
 *
 * Helper functions and SVG constants are in chat-core.js (window.TabbyChatCore,
 * also exposed as window globals for backwards compatibility).
 * Terminal management   → code-terminal.js (window.TabbyCodeTerminal)
 * Preview / browser tabs → code-preview.js (window.TabbyCodePreview)
 * File tree / git pane   → code-files.js   (window.TabbyCodeFiles)
 * Editor tab management  → code-editor.js  (window.TabbyCodeEditor)
 */

// tabbyChatAbortKeepsGoing — moved to chat-core.js

// tabbyIsSsePing .. tabbyLooksLikeChatNotImage, SVG constants — moved to chat-core.js

function mountChat(root) {
  root.innerHTML = `
    <div class="chat-shell" id="chat-shell">
      <button type="button" class="chat-backdrop" id="chat-backdrop" hidden aria-label="Close chats"></button>
      <aside class="chat-sidebar" id="chat-sidebar">
        <div class="chat-side-head">
          <button class="chat-side-action" type="button" id="chat-new">
            <span class="chat-side-action-mark" aria-hidden="true"></span>
            <span class="chat-side-action-label">New chat</span>
          </button>
          <button class="chat-side-action" type="button" id="chat-folder-new" hidden>
            <span class="chat-side-action-mark" aria-hidden="true"></span>
            <span class="chat-side-action-label">New folder</span>
          </button>
        </div>
        <div class="chat-side-search">
          <input id="chat-search" type="search" placeholder="Search chats" autocomplete="off" />
          <button type="button" class="search-mode-toggle" id="search-mode-toggle" aria-label="Switch to semantic search" title="Text search">
            <svg class="search-mode-icon is-text" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="5.2" fill="none" stroke="currentColor" stroke-width="1.5"/><line x1="10.8" y1="10.8" x2="14" y2="14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
            <svg class="search-mode-icon is-semantic" viewBox="0 0 16 16" aria-hidden="true" hidden><path d="M8 1.6l1.5 3.1 3.4.5-2.5 2.4.6 3.4L8 9.4 4.9 11l.7-3.4-2.5-2.4 3.4-.5Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>
          </button>
        </div>
        <div class="semantic-status" id="semantic-status" hidden></div>
        <div class="chat-nav-list" id="chat-nav-list"></div>
        <div class="chat-side-foot">
          <button class="btn danger" type="button" id="chat-clear">Clear history</button>
        </div>
        <button type="button" class="chat-resize" id="chat-sidebar-resize" aria-label="Resize chat list" title="Drag to resize"></button>
      </aside>
      <div class="chat-wrap">
        <div class="toolbar chat-toolbar">
          <button class="rail-toggle" type="button" id="chat-sidebar-toggle" aria-label="Hide sidebar" title="Hide sidebar">${CHEVRON_SVG}</button>
          <span class="chat-title" id="chat-title">New chat</span>
          <span class="spacer"></span>
          <div class="chat-mode" id="chat-width" role="group" aria-label="Chat width">
            <button type="button" class="chat-mode-btn is-active" data-width="narrow">Narrow</button>
            <button type="button" class="chat-mode-btn" data-width="full">Full</button>
          </div>
          <div class="chat-mode" id="chat-mode" role="group" aria-label="Chat mode">
            <button type="button" class="chat-mode-btn is-active" data-mode="chat">Chat</button>
            <button type="button" class="chat-mode-btn" data-mode="code">Code</button>
          </div>
          <span class="chat-safe-mode-badge" id="chat-safe-mode" hidden role="status">Safe Mode ON</span>
          <div class="chat-more">
            <button class="btn ghost" type="button" id="chat-more" aria-haspopup="true" aria-expanded="false">More</button>
            <div class="chat-more-menu" id="chat-more-menu" hidden>
              <button type="button" data-more="rename">Rename</button>
              <button type="button" data-more="pin">Pin</button>
              <button type="button" data-more="export">Export markdown</button>
              <button type="button" data-more="copy">Copy entire chat</button>
              <button type="button" data-more="regen">Regenerate last reply</button>
              <button type="button" data-more="settings">Sampling</button>
              <button type="button" data-more="instructions" hidden>Workspace instructions</button>
              <button type="button" data-more="handoff">Continue in new chat</button>
              <button type="button" data-more="keys">Keyboard shortcuts</button>
              <button type="button" data-more="sidebar">Hide sidebar</button>
              <button type="button" data-more="chatpane" hidden>Hide chat</button>
              <button type="button" data-more="thread" hidden>New chat in this workspace</button>
              <button type="button" data-more="delete">Delete this chat</button>
            </div>
          </div>
          <button class="rail-toggle" type="button" id="chat-log-toggle" hidden aria-expanded="true" aria-controls="chat-log-wrap" aria-label="Hide chat" title="Hide chat">${CHEVRON_SVG}</button>
          <button class="rail-toggle" type="button" id="chat-files-toggle" hidden aria-expanded="true" aria-controls="chat-files" aria-label="Hide files" title="Hide files">${CHEVRON_SVG}</button>
        </div>
          <div class="chat-view">
          <div class="chat-stage" id="chat-stage">
          <div class="chat-tabs" id="chat-tabs" role="tablist" aria-label="Open files" hidden></div>
          <div class="chat-stage-main" id="chat-stage-main">
          <div class="chat-log-wrap" id="chat-log-wrap">
            <div class="chat-tabs chat-chat-tabs" id="chat-chat-tabs" role="tablist" aria-label="Chat" hidden></div>
            <div class="chat-log-bar" id="chat-log-bar" hidden>
              <span>Chat</span>
              <span class="spacer"></span>
              <button type="button" class="btn ghost chat-icon" id="chat-log-hide" aria-label="Hide chat" title="Hide chat">×</button>
            </div>
            <div class="chat-find" id="chat-find" hidden>
              <input id="chat-find-input" type="search" placeholder="Find in chat" autocomplete="off" />
              <span class="chat-find-count" id="chat-find-count"></span>
              <button type="button" class="btn ghost chat-icon" id="chat-find-prev" aria-label="Previous match" title="Previous match">↑</button>
              <button type="button" class="btn ghost chat-icon" id="chat-find-next" aria-label="Next match" title="Next match">↓</button>
              <button type="button" class="btn ghost chat-icon" id="chat-find-close" aria-label="Close find" title="Close find">×</button>
            </div>
            <div class="chat-empty" id="chat-empty" hidden>
              <h2 id="chat-empty-title">Console chat</h2>
              <p id="chat-empty-copy">Talk to the loaded model. Slash commands switch models and start pictures. Attach files for this chat only. Pasted images stay on this host.</p>
              <div class="chat-suggests" id="chat-suggests">
                <button type="button" data-suggest="help">Usage guide</button>
                <button type="button" data-suggest="list models">List models</button>
                <button type="button" data-suggest="What model is loaded?">What's loaded?</button>
                <button type="button" data-suggest="generate an image of a harbor at dusk">Harbor at dusk</button>
              </div>
            </div>
            <div class="chat-log" id="chat-log"></div>
            <button class="btn chat-jump" type="button" id="chat-jump" hidden>Return to bottom</button>
          </div>
          <div class="chat-code-pane" id="chat-code-pane">
          <div class="chat-tabs chat-code-tabs" id="chat-code-tabs" role="tablist" aria-label="Open files" hidden></div>
          <div class="chat-code-pane-main">
          <div class="chat-editor-col" id="chat-editor-col" hidden>
            <div class="editor-breadcrumb" id="editor-breadcrumb"></div>
            <div class="chat-find" id="editor-find" hidden>
              <input id="editor-find-input" type="search" placeholder="Find in file" autocomplete="off" />
              <span class="chat-find-count" id="editor-find-count"></span>
              <button type="button" class="btn ghost chat-icon" id="editor-find-prev" aria-label="Previous match" title="Previous match">↑</button>
              <button type="button" class="btn ghost chat-icon" id="editor-find-next" aria-label="Next match" title="Next match">↓</button>
              <button type="button" class="btn ghost chat-icon" id="editor-find-close" aria-label="Close find" title="Close find">×</button>
            </div>
            <div class="chat-find chat-project-find" id="project-find" hidden>
              <input id="project-find-input" type="search" placeholder="Find in files" autocomplete="off" />
              <input id="project-replace-input" type="search" placeholder="Replace" autocomplete="off" />
              <span class="chat-find-count" id="project-find-count"></span>
              <button type="button" class="btn ghost" id="project-find-go">Find</button>
              <button type="button" class="btn ghost" id="project-replace-one">Replace</button>
              <button type="button" class="btn ghost" id="project-replace-all">All</button>
              <button type="button" class="btn ghost chat-icon" id="project-find-close" aria-label="Close find" title="Close find">×</button>
            </div>
            <div class="chat-editors" id="chat-editors">
            <section class="chat-editor" id="chat-editor" aria-label="File editor"></section>
            <button type="button" class="chat-resize" id="chat-split-resize" hidden aria-label="Resize split editor" title="Drag to resize"></button>
            <section class="chat-editor chat-editor-split" id="chat-editor-split" hidden aria-label="Split editor"></section>
            </div>
          </div>
          <section class="chat-preview" id="chat-preview" hidden>
            <button type="button" class="chat-resize" id="chat-preview-resize" aria-label="Resize preview" title="Drag to resize"></button>
            <div class="chat-preview-chrome">
              <div class="chat-preview-tabs-row">
                <div class="chat-preview-tabs" id="chat-preview-tabs" role="tablist" aria-label="Browser tabs"></div>
                <button type="button" class="btn ghost chat-icon" id="chat-preview-new" aria-label="New tab" title="New tab">+</button>
                <span class="spacer"></span>
                <button type="button" class="btn ghost" id="chat-preview-tab" title="Open preview as a tab">Tab</button>
                <button type="button" class="btn ghost chat-icon" id="chat-preview-close" aria-label="Close preview" title="Close preview">×</button>
              </div>
              <div class="chat-preview-head">
                <button type="button" class="btn ghost chat-icon" id="chat-preview-back" aria-label="Back" title="Back">←</button>
                <button type="button" class="btn ghost chat-icon" id="chat-preview-forward" aria-label="Forward" title="Forward">→</button>
                <button type="button" class="btn ghost chat-icon" id="chat-preview-reload" aria-label="Reload" title="Reload">↻</button>
                <input id="chat-preview-url" class="chat-preview-url" type="text" spellcheck="false" autocomplete="off" aria-label="Address" placeholder="Page path or URL" />
              </div>
            </div>
            <div class="chat-preview-frames" id="chat-preview-frames"></div>
          </section>
          </div>
          </div>
          </div>
          </div>
          <section class="chat-term" id="chat-term" hidden>
            <button type="button" class="chat-resize chat-resize-y" id="chat-term-resize" aria-label="Resize terminal" title="Drag to resize"></button>
            <div class="chat-term-head">
              <strong>Terminal</strong>
              <div class="chat-term-tabs" id="chat-term-tabs" hidden></div>
              <button type="button" class="btn ghost chat-icon" id="chat-term-new" aria-label="New terminal" title="New terminal">+</button>
              <span class="muted" id="chat-term-note"></span>
              <span class="spacer"></span>
              <button type="button" class="btn ghost chat-icon" id="chat-term-close" aria-label="Close terminal" title="Close terminal">×</button>
            </div>
            <div class="chat-term-xterm" id="chat-term-xterm"></div>
          </section>
        </div>
        <div class="chat-compose">
          <button type="button" class="chat-resize chat-resize-y" id="chat-compose-resize" aria-label="Resize input" title="Drag to resize"></button>
          <div class="chat-compose-body">
          <div class="chat-todo-list" id="chat-todo-list" hidden>
            <div class="chat-todo-head">
              <button type="button" class="chat-todo-toggle" id="chat-todo-toggle" aria-expanded="true" aria-controls="chat-todo-items">
                <span class="chat-todo-chevron" aria-hidden="true"></span>
                <span class="chat-todo-title" id="chat-todo-title">Todos</span>
              </button>
              <button type="button" class="btn primary chat-todo-build" id="chat-todo-build" hidden title="Implement this plan" aria-label="Implement this plan">Build</button>
            </div>
            <ul class="chat-todo-items" id="chat-todo-items"></ul>
          </div>
          <div class="chat-followups" id="chat-followups" hidden></div>
          <ul class="slash-menu" id="history-menu" hidden></ul>
          <ul class="slash-menu" id="slash-menu" hidden></ul>
          <div class="chat-edit-bar" id="chat-edit-bar" hidden>
            <span>Editing a sent message. Send replaces that turn.</span>
            <button class="btn ghost" type="button" id="chat-edit-cancel">Cancel</button>
          </div>
          <div class="chat-attach" id="chat-attach" hidden>
            <div class="chat-attach-list" id="chat-attach-list"></div>
          </div>
          <div class="chat-queue" id="chat-queue" hidden>
            <span class="chat-queue-mark">Queued</span>
            <span class="chat-queue-text" id="chat-queue-text"></span>
            <button class="btn" type="button" id="chat-steer" hidden>Steer</button>
            <button class="btn ghost chat-queue-clear" type="button" id="chat-queue-clear" aria-label="Remove queued message">×</button>
          </div>
          <div class="chat-loading" id="chat-flight-away" hidden>
            <span class="chat-loading-mark">Busy</span>
            <span class="chat-loading-text" id="chat-flight-away-text">A reply is still running in another chat.</span>
            <button class="btn" type="button" id="chat-flight-back">Switch back</button>
          </div>
          <div class="chat-loading" id="chat-loading" hidden>
            <span class="chat-loading-mark">Loading</span>
            <span class="chat-loading-text" id="chat-loading-text">The model is loading. Chat is paused until it is ready.</span>
            <span class="chat-loading-time" id="chat-loading-time"></span>
          </div>
            <div class="chat-loading" id="chat-waiting" hidden>
            <span class="chat-loading-mark" id="chat-waiting-mark">Queued</span>
            <span class="chat-loading-text" id="chat-waiting-text">The stack is being used. You are in a queue.</span>
            <span class="chat-loading-time" id="chat-waiting-time"></span>
          </div>
          <div class="chat-comfy-hint" id="chat-comfy-hint" hidden>
            <span class="chat-comfy-hint-mark">Comfy</span>
            <span class="chat-comfy-hint-text" id="chat-comfy-hint-text">This looks like a chat, not a picture. Switch to the coding model?</span>
            <button class="btn primary" type="button" id="chat-switch-llm">Switch to LLM</button>
          </div>
          <div class="chat-comfy-hint" id="chat-gguf-base-hint" hidden>
            <span class="chat-comfy-hint-mark">GGUF</span>
            <span class="chat-comfy-hint-text">This is a base (completion) model, not a chat model. Odd words are expected. Switch to qwen, or download an instruct GGUF.</span>
            <button class="btn primary" type="button" id="chat-switch-qwen">Switch to qwen</button>
          </div>
          <div class="chat-comfy-hint" id="chat-code-write-hint" hidden>
            <span class="chat-comfy-hint-mark" id="chat-code-write-mark">Code</span>
            <span class="chat-comfy-hint-text" id="chat-code-write-text">This model cannot write Code files. Switch to qwen or gemma to edit the project.</span>
            <button class="btn primary" type="button" id="chat-code-write-qwen">Switch to qwen</button>
          </div>
          <div class="chat-comfy-hint chat-safe-mode-hint" id="chat-safe-mode-hint" hidden>
            <span class="chat-comfy-hint-mark">Safe Mode ON</span>
            <span class="chat-comfy-hint-text" id="chat-safe-mode-text">Chat is text-only. Model-initiated tools and Code Agent actions are disabled.</span>
          </div>
          <div class="changes-summary" id="chat-changes-summary" hidden></div>
          <div class="chat-run" id="chat-run" hidden>
            <span class="think-icon is-processing" id="chat-run-icon" aria-hidden="true"><span class="think-spark"></span></span>
            <span class="chat-run-label" id="chat-run-label" role="status">Working</span>
            <span class="chat-run-time" id="chat-run-time" aria-hidden="true"></span>
          </div>
          <form class="chat-form" id="chat-form">
            <textarea id="chat-input" rows="3" placeholder="Talk to the loaded model. Type / for commands. ↑↓ recalls what you sent."></textarea>
            <input id="chat-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden />
            <input id="chat-context" type="file" multiple hidden />
            <input id="chat-upload" type="file" multiple accept=".html,.htm,.css,.js,.mjs,.json,.jsx,.ts,.tsx,.md,.txt,.svg,.xml,.yml,.yaml,.csv,.py,.sh,.php,.toml,.ini,.conf,.png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif,text/plain,text/html,text/css,text/javascript,application/json" hidden />
            <input id="chat-upload-dir" type="file" multiple webkitdirectory directory hidden />
            <div class="chat-form-actions">
              <div class="chat-attach-wrap">
                <button class="btn ghost chat-icon" type="button" id="chat-attach-btn" aria-haspopup="true" aria-expanded="false" aria-label="Attach image or files" title="Attach image or files">📎</button>
                <div class="chat-attach-menu" id="chat-attach-menu" hidden></div>
              </div>
              <button class="btn ghost chat-icon" type="button" id="chat-mic" hidden aria-pressed="false" aria-label="Voice input" title="Voice input">${MIC_SVG}</button>
              <span class="chat-mic-status" id="chat-mic-status" hidden>Listening</span>
              <div class="chat-speak" id="chat-speak" hidden>
                <button class="btn ghost chat-icon" type="button" id="chat-speak-pause" aria-label="Pause speaking" title="Pause speaking">${PAUSE_SVG}</button>
                <button class="btn ghost chat-icon" type="button" id="chat-speak-stop" aria-label="Stop speaking" title="Stop speaking">${STOP_SVG}</button>
              </div>
              <span id="chat-count"></span>
              <span class="chat-keys"><kbd>Enter</kbd> send · <kbd>Shift</kbd>+<kbd>Enter</kbd> line · <kbd>Esc</kbd> close</span>
              <div class="chat-agent" id="chat-agent" hidden>
                <button type="button" class="btn ghost chat-agent-btn" id="chat-agent-btn" aria-haspopup="menu" aria-expanded="false" aria-label="Code prompt mode" title="Agent / Ask / Plan (Shift+Tab)">Agent</button>
                <div class="chat-agent-menu" id="chat-agent-menu" hidden role="menu">
                  <button type="button" role="menuitem" data-agent="agent">Agent<span class="chat-agent-hint">Edit files</span></button>
                  <button type="button" role="menuitem" data-agent="ask">Ask<span class="chat-agent-hint">Read-only</span></button>
                  <button type="button" role="menuitem" data-agent="plan">Plan<span class="chat-agent-hint">Design, then Build</span></button>
                </div>
              </div>
              <button class="btn primary chat-send" type="submit" id="chat-send">Send</button>
            </div>
          </form>
          </div>
        </div>
      </div>
      <aside class="chat-files" id="chat-files" hidden>
        <button type="button" class="chat-resize" id="chat-files-resize" aria-label="Resize files pane" title="Drag to resize"></button>
        <nav class="code-activity-bar" id="code-activity-bar" aria-label="Files view">
          <button type="button" class="code-activity-btn is-active" data-activity="explorer" aria-label="Explorer" title="Explorer">${ACT_EXPLORER_SVG}</button>
          <button type="button" class="code-activity-btn" data-activity="search" aria-label="Search" title="Search">${ACT_SEARCH_SVG}</button>
          <button type="button" class="code-activity-btn" data-activity="git" aria-label="Git" title="Git">${ACT_GIT_SVG}</button>
          <button type="button" class="code-activity-btn" data-activity="changes" aria-label="Changes" title="Changes">${ACT_CHANGES_SVG}</button>
        </nav>
        <div class="code-activity-content" id="code-activity-content">
          <div class="chat-files-head" id="chat-files-head">
            <span id="chat-files-head-title">Files</span>
            <span class="chat-files-count" id="chat-files-count"></span>
            <span class="spacer"></span>
            <div class="chat-more chat-files-more">
              <button class="btn ghost chat-icon" type="button" id="chat-files-more" aria-haspopup="true" aria-expanded="false" aria-label="More file actions" title="More">⋯</button>
              <div class="chat-more-menu" id="chat-files-more-menu" hidden>
                <button type="button" data-files-more="refresh">Refresh</button>
                <button type="button" data-files-more="zip" id="chat-files-zip">Download zip</button>
                <button type="button" data-files-more="clone">Clone git repo</button>
                <button type="button" data-files-more="clear" id="chat-files-clear">Clear files</button>
              </div>
            </div>
            <button class="btn ghost chat-icon chat-files-close" type="button" id="chat-files-close" aria-label="Hide files" title="Hide files">×</button>
            <div class="chat-files-actions" id="chat-files-actions-explorer">
              <button class="btn ghost chat-icon" type="button" id="chat-files-new" aria-label="New">${FILES_NEW_SVG}</button>
              <div class="chat-more chat-files-upload-wrap">
                <button class="btn ghost chat-icon" type="button" id="chat-files-upload" aria-label="Upload" aria-haspopup="true" aria-expanded="false">${FILES_UPLOAD_SVG}</button>
                <div class="chat-more-menu" id="chat-files-upload-menu" hidden>
                  <button type="button" data-upload="files">Files</button>
                  <button type="button" data-upload="folder">Folder</button>
                  <button type="button" data-upload="gallery">From gallery</button>
                </div>
              </div>
              <button class="btn ghost chat-icon" type="button" id="chat-files-site" aria-label="Open site">${FILES_SITE_SVG}</button>
              <button class="btn ghost chat-icon" type="button" id="chat-files-preview" aria-label="Preview">${FILES_PREVIEW_SVG}</button>
              <button class="btn ghost chat-icon" type="button" id="chat-files-term" aria-label="Terminal" aria-keyshortcuts="Control+\`" title="Terminal (Ctrl+\`)">${FILES_TERM_SVG}</button>
            </div>
          </div>
          <div class="code-activity-panel" id="activity-panel-explorer">
            <div class="chat-files-filter" id="chat-files-filter-wrap">
              <input id="chat-files-filter" type="search" placeholder="Filter files" autocomplete="off" />
            </div>
            <div class="chat-files-tree" id="chat-files-tree"></div>
          </div>
          <div class="code-activity-panel" id="activity-panel-search" hidden>
            <div class="code-search-bar">
              <input id="code-search-input" type="search" placeholder="Find in files" autocomplete="off" />
              <button type="button" class="btn ghost" id="code-search-go">Find</button>
            </div>
            <div class="code-search-count" id="code-search-count"></div>
            <div class="code-search-results" id="code-search-results"></div>
          </div>
          <div class="code-activity-panel" id="activity-panel-git" hidden>
            <div class="chat-files-history" id="chat-files-git">
              <button type="button" class="chat-resize chat-resize-y" id="chat-files-git-resize" aria-label="Resize git pane" title="Drag to resize"></button>
              <div class="chat-files-history-head chat-git-bar">
                <button type="button" class="chat-git-toggle" id="chat-files-git-toggle" aria-expanded="false">
                  <span class="chat-files-twist" aria-hidden="true"></span>
                  <span class="chat-files-history-title">Git</span>
                  <span class="chat-files-history-count" id="chat-files-git-count"></span>
                </button>
                <div class="chat-git-toolbar" id="chat-files-git-tools" role="toolbar" aria-label="Git"></div>
              </div>
              <div class="chat-files-history-list" id="chat-files-git-list"></div>
            </div>
            <div class="chat-files-history" id="chat-files-history">
              <button type="button" class="chat-resize chat-resize-y" id="chat-files-history-resize" aria-label="Resize history pane" title="Drag to resize"></button>
              <button type="button" class="chat-files-history-head" id="chat-files-history-toggle" aria-expanded="true">
                <span class="chat-files-twist" aria-hidden="true"></span>
                <span class="chat-files-history-title">History</span>
                <span class="chat-files-history-count" id="chat-files-history-count"></span>
              </button>
              <div class="chat-files-history-list" id="chat-files-history-list"></div>
            </div>
          </div>
          <div class="code-activity-panel" id="activity-panel-changes" hidden>
            <div class="chat-files-history" id="chat-files-changes">
              <button type="button" class="chat-resize chat-resize-y" id="chat-files-changes-resize" aria-label="Resize changes pane" title="Drag to resize"></button>
              <button type="button" class="chat-files-history-head" id="chat-files-changes-toggle" aria-expanded="true">
                <span class="chat-files-twist" aria-hidden="true"></span>
                <span class="chat-files-history-title">Changes</span>
                <span class="chat-files-history-count" id="chat-files-changes-count"></span>
              </button>
              <div class="chat-files-history-list" id="chat-files-changes-list"></div>
            </div>
          </div>
        </div>
      </aside>
    </div>
  `;
  const shell = root.querySelector("#chat-shell");
  const log = root.querySelector("#chat-log");
  const emptyEl = root.querySelector("#chat-empty");
  const jumpBtn = root.querySelector("#chat-jump");
  const form = root.querySelector("#chat-form");
  const input = root.querySelector("#chat-input");
  const todoListEl = root.querySelector("#chat-todo-list");
  const todoToggleEl = root.querySelector("#chat-todo-toggle");
  const todoTitleEl = root.querySelector("#chat-todo-title");
  const todoItemsEl = root.querySelector("#chat-todo-items");
  const todoBuildBtn = root.querySelector("#chat-todo-build");
  const sendBtn = root.querySelector("#chat-send");
  const agentWrap = root.querySelector("#chat-agent");
  const agentBtn = root.querySelector("#chat-agent-btn");
  const agentMenu = root.querySelector("#chat-agent-menu");
  const queueBar = root.querySelector("#chat-queue");
  const queueTextEl = root.querySelector("#chat-queue-text");
  const steerBtn = root.querySelector("#chat-steer");
  const queueClearBtn = root.querySelector("#chat-queue-clear");
  const flightAwayBar = root.querySelector("#chat-flight-away");
  const flightAwayText = root.querySelector("#chat-flight-away-text");
  const flightBackBtn = root.querySelector("#chat-flight-back");
  const navList = root.querySelector("#chat-nav-list");
  const searchEl = root.querySelector("#chat-search");
  const searchModeToggle = root.querySelector("#search-mode-toggle");
  const semanticStatusEl = root.querySelector("#semantic-status");
  let semanticMode = false;
  let semanticResults = null;
  let semanticEmbedding = false;
  const moreBtn = root.querySelector("#chat-more");
  const moreMenu = root.querySelector("#chat-more-menu");
  const editBar = root.querySelector("#chat-edit-bar");
  const attachBar = root.querySelector("#chat-attach");
  const attachList = root.querySelector("#chat-attach-list");
  const attachBtn = root.querySelector("#chat-attach-btn");
  const attachMenu = root.querySelector("#chat-attach-menu");
  const fileInput = root.querySelector("#chat-file");
  const contextInput = root.querySelector("#chat-context");
  const uploadInput = root.querySelector("#chat-upload");
  const uploadDirInput = root.querySelector("#chat-upload-dir");
  const micBtn = root.querySelector("#chat-mic");
  const micStatus = root.querySelector("#chat-mic-status");
  const speakBar = root.querySelector("#chat-speak");
  const speakPauseBtn = root.querySelector("#chat-speak-pause");
  const speakStopBtn = root.querySelector("#chat-speak-stop");
  let stopMic = () => false;
  const countEl = root.querySelector("#chat-count");
  const loadingBar = root.querySelector("#chat-loading");
  const loadingTextEl = root.querySelector("#chat-loading-text");
  const loadingTimeEl = root.querySelector("#chat-loading-time");
  const waitingBar = root.querySelector("#chat-waiting");
  const waitingMark = root.querySelector("#chat-waiting-mark");
  const waitingTextEl = root.querySelector("#chat-waiting-text");
  const waitingTimeEl = root.querySelector("#chat-waiting-time");
  const comfyHint = root.querySelector("#chat-comfy-hint");
  const switchLlmBtn = root.querySelector("#chat-switch-llm");
  const ggufBaseHint = root.querySelector("#chat-gguf-base-hint");
  const switchQwenBtn = root.querySelector("#chat-switch-qwen");
  const codeWriteHint = root.querySelector("#chat-code-write-hint");
  const codeWriteMark = root.querySelector("#chat-code-write-mark");
  const codeWriteText = root.querySelector("#chat-code-write-text");
  const codeWriteQwenBtn = root.querySelector("#chat-code-write-qwen");
  const safeModeBadge = root.querySelector("#chat-safe-mode");
  const safeModeHint = root.querySelector("#chat-safe-mode-hint");
  const changesSummaryEl = root.querySelector("#chat-changes-summary");
  const runBar = root.querySelector("#chat-run");
  const runLabel = root.querySelector("#chat-run-label");
  const runTime = root.querySelector("#chat-run-time");
  const filesPane = root.querySelector("#chat-files");
  const activityBar = root.querySelector("#code-activity-bar");
  const activityContent = root.querySelector("#code-activity-content");
  const filesHeadTitle = root.querySelector("#chat-files-head-title");
  const activityExplorerActions = root.querySelector("#chat-files-actions-explorer");
  const codeSearchInput = root.querySelector("#code-search-input");
  const codeSearchGoBtn = root.querySelector("#code-search-go");
  const codeSearchCountEl = root.querySelector("#code-search-count");
  const codeSearchResults = root.querySelector("#code-search-results");
  const filesTree = root.querySelector("#chat-files-tree");
  const filesGitList = root.querySelector("#chat-files-git-list");
  const filesGitToggle = root.querySelector("#chat-files-git-toggle");
  const filesGitTools = root.querySelector("#chat-files-git-tools");
  const filesGitPane = root.querySelector("#chat-files-git");
  const filesGitCountEl = root.querySelector("#chat-files-git-count");
  const filesFilterEl = root.querySelector("#chat-files-filter");
  const filesHistoryList = root.querySelector("#chat-files-history-list");
  const filesChangesList = root.querySelector("#chat-files-changes-list");
  const filesChangesToggle = root.querySelector("#chat-files-changes-toggle");
  const filesChangesPane = root.querySelector("#chat-files-changes");
  const tabsBar = root.querySelector("#chat-tabs");
  const codeTabsBar = root.querySelector("#chat-code-tabs");
  const chatTabsBar = root.querySelector("#chat-chat-tabs");
  const logWrap = root.querySelector("#chat-log-wrap");
  const editorPane = root.querySelector("#chat-editor");
  const editorSplitPane = root.querySelector("#chat-editor-split");
  const editorCol = root.querySelector("#chat-editor-col");
  const codePane = root.querySelector("#chat-code-pane");
  const breadcrumbEl = root.querySelector("#editor-breadcrumb");
  const followupsEl = root.querySelector("#chat-followups");
  const projectFindBar = root.querySelector("#project-find");
  const projectFindInput = root.querySelector("#project-find-input");
  const projectReplaceInput = root.querySelector("#project-replace-input");
  const projectFindCount = root.querySelector("#project-find-count");
  const termTabsEl = root.querySelector("#chat-term-tabs");
  const termNewBtn = root.querySelector("#chat-term-new");
  const folderNewBtn = root.querySelector("#chat-folder-new");
  const previewPane = root.querySelector("#chat-preview");
  const previewFrames = root.querySelector("#chat-preview-frames");
  const previewTabsEl = root.querySelector("#chat-preview-tabs");
  const previewUrlInput = root.querySelector("#chat-preview-url");
  const previewNewBtn = root.querySelector("#chat-preview-new");
  const previewBackBtn = root.querySelector("#chat-preview-back");
  const previewForwardBtn = root.querySelector("#chat-preview-forward");
  const previewReloadBtn = root.querySelector("#chat-preview-reload");
  const previewTabBtn = root.querySelector("#chat-preview-tab");
  const previewCloseBtn = root.querySelector("#chat-preview-close");
    const PREVIEW_SANDBOX = "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation";
  const termPane = root.querySelector("#chat-term");
  const termHost = root.querySelector("#chat-term-xterm");
  const termNote = root.querySelector("#chat-term-note");
  const termCloseBtn = root.querySelector("#chat-term-close");
  const filesPreviewBtn = root.querySelector("#chat-files-preview");
  const filesTermBtn = root.querySelector("#chat-files-term");
  const editorFindBar = root.querySelector("#editor-find");
  const editorFindInput = root.querySelector("#editor-find-input");
  const editorFindCountEl = root.querySelector("#editor-find-count");
  const editorFindPrevBtn = root.querySelector("#editor-find-prev");
  const editorFindNextBtn = root.querySelector("#editor-find-next");
  const editorFindCloseBtn = root.querySelector("#editor-find-close");
  const filesZipBtn = root.querySelector("#chat-files-zip");
  const filesClearBtn = root.querySelector("#chat-files-clear");
  const filesNewBtn = root.querySelector("#chat-files-new");
  const filesUploadBtn = root.querySelector("#chat-files-upload");
  const filesUploadMenu = root.querySelector("#chat-files-upload-menu");
  const filesMoreBtn = root.querySelector("#chat-files-more");
  const filesMoreMenu = root.querySelector("#chat-files-more-menu");
  const filesHistoryPane = root.querySelector("#chat-files-history");
  const filesHistoryToggle = root.querySelector("#chat-files-history-toggle");
  const filesChangesCountEl = root.querySelector("#chat-files-changes-count");
  const filesHistoryCountEl = root.querySelector("#chat-files-history-count");
  const filesCountEl = root.querySelector("#chat-files-count");
  const filesSiteBtn = root.querySelector("#chat-files-site");
  const filesToggleBtn = root.querySelector("#chat-files-toggle");
  const filesCloseBtn = root.querySelector("#chat-files-close");
  const chatLogToggle = root.querySelector("#chat-log-toggle");
  const chatLogBar = root.querySelector("#chat-log-bar");
  const chatLogHide = root.querySelector("#chat-log-hide");
  const findBar = root.querySelector("#chat-find");
  const findInput = root.querySelector("#chat-find-input");
  const findCountEl = root.querySelector("#chat-find-count");
  const findPrevBtn = root.querySelector("#chat-find-prev");
  const findNextBtn = root.querySelector("#chat-find-next");
  const findCloseBtn = root.querySelector("#chat-find-close");
  const DEFAULT_PLACEHOLDER = input.getAttribute("placeholder") || "";
  let filesListing = [];
  let filesSelected = "";
  let filesSelectedSet = new Set();
  let filesFilter = "";
  let splitOpen = false;
  let splitPath = "";
  let lastHistoryRun = "";
  let gitStatus = null;
  let gitLogRows = [];
  let gitCommitMsg = "";
  let gitFocusMessage = false;
  let gitToolSig = "";
  let gitBusy = false;
  let gitAction = "";
  let gitReq = 0;
  let gitPaintSig = "";
  let gitRefreshing = false;
  let gitRefreshAgain = false;
  let gitRefreshTimer = 0;
  let projectFindHits = [];
  let projectFindIndex = 0;
  let activityPanel = "explorer";
  let activitySearchHits = [];
  let activitySearchIndex = -1;
  let termSlots = [{ id: "1", label: "1" }];
  let termSlot = "1";
  let speakUtter = null;
  let speakWatch = 0;
  let speakPaused = false;
  let filesFocusDir = "";
  let extraFolders = [];
  let folderOpen = Object.create(null);
  function uiPrefs() {
    return (window.TabbyUI && TabbyUI.prefs) || window.TABBY_UI_PREFS || {};
  }
  function uiLayout() {
    const layout = uiPrefs().layout;
    return layout && typeof layout === "object" ? layout : {};
  }
  function patchPrefs(patch) {
    if (window.TabbyUI && typeof TabbyUI.patchPrefs === "function") {
      TabbyUI.patchPrefs(patch);
    }
  }
  (function adoptExtraFolders() {
    const raw = uiPrefs().extraFolders;
    if (Array.isArray(raw)) extraFolders = raw.map((item) => String(item || "").trim()).filter(Boolean);
  })();
  let filesOpenFolders = new Set();
  let filesSeenPaths = new Set();
  let filesRevealed = "";
  let filesTreeReady = false;
  let filesEntry = "";
  let filesHistory = [];
  let filesHistoryPath = "";
  let filesHistoryReq = 0;
  let filesChanged = [];
  const changesByChat = Object.create(null);
  const listingByChat = Object.create(null);
  // Code mode opens files as tabs beside Chat in the main column. Each tab keeps
  // its own buffer so switching away does not throw away unsaved edits.
  let openTabs = [];
  let activeTab = "";
  let tabsChat = "";
  let tabsByChat = Object.create(null);
  let logScroll = 0;
  let findQuery = "";
  let findHits = [];
  let findIndex = 0;
  let editorFindQuery = "";
  let editorFindHits = [];
  let editorFindIndex = 0;
  let previewOpen = false;
  let previewReloadAt = 0;
  let previewUrl = "";
  let previewRoot = "";
  let browserTabs = [];
  let activeBrowserTab = "";
  let browserTabSeq = 0;
  const PREVIEW_TAB = "__preview__";
  let termOpen = false;
  let termWanted = false;
  let termGen = 0;
  let termSocket = null;
  let termTerm = null;
  let termFit = null;
  const termClients = Object.create(null);
  let draftsTimer = 0;
  let draftsChat = "";
  const TREE_DRAG = "application/x-tabby-path";
  const STAGE_TAB_DRAG = "application/x-tabby-stage-tab";
  const menu = root.querySelector("#slash-menu");
  const historyMenu = root.querySelector("#history-menu");
  const titleEl = root.querySelector("#chat-title");
  const SYSTEM = { role: "system", content: "Console chat. No file tools." };
  const CODE_PLACEHOLDER = "Describe the page or files to create, or attach files from the Files pane.";
  const ASK_PLACEHOLDER = "Ask about the project. Files will not be changed.";
  const PLAN_PLACEHOLDER = "Describe what to plan. Review it, then click Build to implement.";
  const BUILD_PROMPT = "Implement the approved plan above. Do not wait for more confirmation.";
  const AGENT_EMPTY_NUDGE =
    "Continue. You stopped without changing files. Apply the user's last request now with Write or StrReplace, then give a short summary.";
  const AGENT_CLAIM_NUDGE =
    "You described a file change but did not apply it. Call Write or StrReplace now. If a replace failed, Read the file and retry with the exact current text. Do not say you are done.";
  const AGENT_WORK_NUDGE =
    "The user asked for a change. Call Write or StrReplace now. Do not only describe the problem, and do not say you will edit later.";
  const AGENT_NO_EDIT_REPLY =
    "I didn't change any files. Send the request again if you still want the edit applied.";
  const AGENT_DONE_NUDGE =
    "The file edits already landed. Reply with a short summary only. Do not call tools.";
  const MAX_AGENT_EMPTY_NUDGES = 2;
  const SKIP_INSPECT_RESULT =
    "Already applied in this turn. Do not inspect this file again. If the request is done, summarize with no tools.";
  let livePlanChecklist = null;
  let planChecklistOpen = true;
  let planChecklistBuilding = false;
  const AGENT_LABELS = { agent: "Agent", ask: "Ask", plan: "Plan" };
  const AGENT_ORDER = ["agent", "ask", "plan"];

  function normalizeAgent(value) {
    const kind = String(value || "").trim().toLowerCase();
    return AGENT_LABELS[kind] ? kind : "agent";
  }

  function isBuildPromptText(text) {
    return String(text || "").trim().startsWith(BUILD_PROMPT);
  }

  function looksLikeCodeProjectPrompt(text) {
    const lower = String(text || "").toLowerCase();
    return (
      /\bindex\.html\b/.test(lower)
      || /\bstyles\.css\b/.test(lower)
      || /\bapp\.js\b/.test(lower)
      || /\blanding page\b/.test(lower)
      || /\bone-pager\b/.test(lower)
    );
  }

  function promptLooksLikeHowto(text) {
    return /^\s*(how\s+(?:do|can|would)|what(?:'s| is)|why\b|explain)\b/i.test(String(text || ""));
  }

  function promptWantsPictures(text) {
    const raw = String(text || "").trim();
    const lower = raw.toLowerCase();
    if (promptLooksLikeHowto(raw)) return false;
    if (
      /\bdo(?:\s+not|n't)\s+(?:generate|draw|create|render|make)\s+(?:any\s+)?(?:new\s+)?(?:images?|pictures?|photos?|pics?)\b/i.test(lower)
      || /\bno\s+new\s+(?:images?|pictures?|photos?)\b/i.test(lower)
      || /\bwithout\s+(?:any\s+)?(?:new\s+)?(?:images?|pictures?|photos?)\b/i.test(lower)
    ) {
      return false;
    }
    return (
      /qwen-image:/i.test(raw)
      || /^(generate an image)/i.test(raw)
      || /^\/image\b/i.test(raw)
      || /\b(generate|draw|paint|render|create|make|replace)\b[\s\S]{0,80}\b(images?|pictures?|photos?|logos?|posters?|icons?)\b/i.test(lower)
    );
  }

  function promptWantsFileWork(text) {
    const raw = String(text || "");
    const lower = raw.toLowerCase();
    if (promptLooksLikeHowto(raw)) return false;
    return (
      looksLikeCodeProjectPrompt(raw)
      || /\b(write|implement|scaffold)\b/i.test(lower)
      || /\b(create|make|build|add)\b[\s\S]{0,80}\b(files?|pages?|sites?|websites?|apps?|html|css|javascript|components?)\b/i.test(lower)
      || /\b(edit|fix|change|update|delete|rename)\b[\s\S]{0,80}\b(files?|html|css|js|code|folder)\b/i.test(lower)
      || /\b(undo|restore)\b/i.test(lower)
      || /\b(broken|isn'?t working|not working|nothing happens)\b/i.test(lower)
      || /\b(?:here is|this is|see) the problem\b/i.test(lower)
      || /\bthe problem with\b/i.test(lower)
      || /\b(hamburger|nav-toggle)\b/i.test(lower)
      || /\bduplicate\b/i.test(lower)
      || /\b(run|execute)\b[\s\S]{0,40}\b(command|shell|tests?|npm|pip)\b/i.test(lower)
    );
  }

  function userItemWantsEdits(item) {
    if (!item) return false;
    const text = String(item.content || "");
    if (promptLooksLikeHowto(text)) return false;
    if (promptWantsFileWork(text)) return true;
    if (item.imageData) return true;
    const files = Array.isArray(item.attachedFiles) ? item.attachedFiles : [];
    return files.some((file) => file && file.kind === "image");
  }

  function isAgentNudgeText(text) {
    const raw = String(text || "");
    return (
      raw === AGENT_EMPTY_NUDGE
      || raw === AGENT_CLAIM_NUDGE
      || raw === AGENT_WORK_NUDGE
      || raw === AGENT_DONE_NUDGE
    );
  }

  function readonlyModeHint(agent, text) {
    const kind = normalizeAgent(agent);
    if (kind !== "ask" && kind !== "plan") return [];
    const pics = promptWantsPictures(text);
    const files = promptWantsFileWork(text);
    if (kind === "plan") return pics && !files ? ["chat"] : [];
    if (files) return ["agent"];
    if (pics) return ["agent", "chat"];
    return [];
  }

  function precedingUserText(idx) {
    for (let i = idx - 1; i >= 0; i -= 1) {
      const item = messages[i];
      if (item && item.role === "user" && !isHiddenUserTurn(item)) {
        return String(item.content || "");
      }
    }
    return "";
  }

  function readCodeAgent() {
    return normalizeAgent(uiPrefs().codeAgent);
  }

  let codeAgent = readCodeAgent();

  function hideAgentMenu() {
    if (!agentMenu || !agentBtn) return;
    agentMenu.hidden = true;
    agentBtn.setAttribute("aria-expanded", "false");
  }

  function codePlaceholder() {
    if (codeAgent === "ask") return ASK_PLACEHOLDER;
    if (codeAgent === "plan") return PLAN_PLACEHOLDER;
    return CODE_PLACEHOLDER;
  }
  const TEXT_SUFFIXES = new Set([
    ".html", ".htm", ".css", ".js", ".mjs", ".json", ".jsx", ".ts", ".tsx",
    ".md", ".txt", ".svg", ".xml", ".yml", ".yaml", ".csv", ".py", ".sh",
    ".php", ".toml", ".ini", ".conf",
  ]);
  const IMAGE_SUFFIXES = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
  const RASTER_STUB_MAX_BYTES = 512;
  const BINARY_SUFFIXES = new Set([
    ".zip", ".gz", ".tgz", ".tar", ".7z", ".rar", ".pdf", ".doc", ".docx",
    ".xls", ".xlsx", ".ppt", ".pptx", ".exe", ".dll", ".so", ".dylib", ".wasm",
    ".woff", ".woff2", ".ttf", ".otf", ".eot", ".mp3", ".mp4", ".webm", ".mov",
    ".avi", ".wav", ".ogg", ".flac", ".iso", ".bin", ".dat", ".db", ".sqlite",
    ".pkl", ".npy", ".pt", ".onnx", ".safetensors", ".gguf", ".whl", ".pyc",
  ]);
  const INSPECT_MAX_BYTES = 2 * 1024 * 1024;
  const HEX_RENDER_MAX_BYTES = 256 * 1024;
  const ATTACH_TEXT_LIMIT = 80_000;
  const MAX_ATTACH = 12;
  const SIDEBAR_W_MIN = 180;
  const SIDEBAR_W_MAX = 520;
  const SIDEBAR_W_DEFAULT = 268;
  const FILES_W_MIN = 160;
  const FILES_W_MAX = 560;
  const FILES_W_DEFAULT = 250;
  const PREVIEW_W_MIN = 22;
  const PREVIEW_W_MAX = 78;
  const PREVIEW_W_DEFAULT = 42;
  const SPLIT_W_MIN = 22;
  const SPLIT_W_MAX = 78;
  const SPLIT_W_DEFAULT = 50;
  const TERM_H_MIN = 80;
  const TERM_H_DEFAULT = 220;
  const COMPOSE_H_MIN = 56;
  const COMPOSE_ROWS_MAX = 10;
  const FILES_SPLIT_MIN = 64;
  const CHAT_COL_MIN = 280;
  const MAX_CHATS = 50;
  const narrowChat = window.matchMedia("(max-width: 900px)");
  // Below 900px the pane is a bottom sheet over the chat, so it starts closed
  // there no matter what the desktop preference says.
  let filesOpen = narrowChat.matches ? false : readFilesOpen();
  let chatOpen = readChatOpen();
  // Chat sits beside a file only after a tab is dragged out of the group.
  let chatBeside = false;
  let historyOpen = readHistoryOpen();
  let changesOpen = readChangesOpen();
  let gitOpen = readGitOpen();

  function readFilesOpen() {
    return uiLayout().filesOpen !== false;
  }

  function readChatOpen() {
    return uiLayout().chatOpen !== false;
  }

  function readHistoryOpen() {
    return uiLayout().historyOpen !== false;
  }

  function readChangesOpen() {
    return uiLayout().changesOpen !== false;
  }

  function readGitOpen() {
    return uiLayout().gitOpen === true;
  }

  function newId() {
    if (globalThis.crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return `c-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function emptyChat(mode, parentId) {
    const now = Date.now();
    const chat = {
      id: newId(),
      title: mode === "code" && !parentId ? "New workspace" : "New chat",
      createdAt: now,
      updatedAt: now,
      pinned: false,
      titleLocked: false,
      mode: mode === "code" ? "code" : "chat",
      parentId: "",
      folder: "",
      messages: [{ ...SYSTEM }],
    };
    if (mode === "code") {
      const parent = String(parentId || "").trim();
      if (parent && parent !== chat.id) chat.parentId = parent;
    }
    return chat;
  }

  function chatMode(chat) {
    return chat && chat.mode === "code" ? "code" : "chat";
  }

  function chatParentId(chat) {
    if (!chat || chatMode(chat) !== "code") return "";
    const parent = String(chat.parentId || "").trim();
    if (!parent || parent === chat.id) return "";
    return parent;
  }

  function workspaceId(chat) {
    if (!chat) return "";
    if (chatMode(chat) !== "code") return chat.id;
    return chatParentId(chat) || chat.id;
  }

  function activeWorkspaceId() {
    return workspaceId(activeChat());
  }

  function chatsShareWorkspace(chatId) {
    const other = store.chats.find((item) => item.id === chatId);
    if (!other) return store.activeId === chatId;
    return workspaceId(other) === activeWorkspaceId();
  }

  function isWorkspaceRoot(chat) {
    return chatMode(chat) === "code" && !chatParentId(chat);
  }

  function nestedChats(rootId) {
    return store.chats.filter((item) => chatParentId(item) === rootId);
  }

  function expandWorkspace(rootId) {
    if (!rootId) return;
    wsOpen[rootId] = true;
    persistWsOpen();
  }

  function addCodeWorkspace() {
    const root = emptyChat("code");
    const chat = emptyChat("code", root.id);
    store.chats.unshift(root);
    store.chats.unshift(chat);
    expandWorkspace(root.id);
    return chat;
  }

  function newestModeChat(mode, pred) {
    return store.chats
      .filter((item) => chatMode(item) === mode && pred(item))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
  }

  function fallbackCodeChat(preferParentId) {
    const parentId = String(preferParentId || "").trim();
    if (parentId) {
      const sibling = newestModeChat("code", (item) => chatParentId(item) === parentId);
      if (sibling) return sibling;
    }
    const other = newestModeChat("code", (item) => Boolean(chatParentId(item)));
    if (other) return other;
    const parent = parentId
      && store.chats.find((item) => item.id === parentId && isWorkspaceRoot(item));
    const root = parent || newestModeChat("code", isWorkspaceRoot);
    if (root) {
      const chat = emptyChat("code", root.id);
      store.chats.unshift(chat);
      expandWorkspace(root.id);
      return chat;
    }
    return addCodeWorkspace();
  }

  function emptyLastByMode(raw) {
    const last = raw && raw.lastByMode && typeof raw.lastByMode === "object" ? raw.lastByMode : {};
    return {
      chat: String(last.chat || ""),
      code: String(last.code || ""),
    };
  }

  function activeMode() {
    return chatMode(activeChat());
  }

  function rememberActiveMode() {
    const chat = activeChat();
    if (!chat) return;
    if (!store.lastByMode) store.lastByMode = emptyLastByMode(null);
    store.lastByMode[chatMode(chat)] = chat.id;
  }

  function preferredCodeChat(chat) {
    if (!chat || !isWorkspaceRoot(chat)) return chat;
    const kids = nestedChats(chat.id)
      .filter((item) => hasUserTurn(item) || item.pinned)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return kids[0] || chat;
  }

  function chatForMode(mode) {
    const want = mode === "code" ? "code" : "chat";
    const remembered = store.lastByMode && store.lastByMode[want];
    const hit = remembered
      && store.chats.find((item) => item.id === remembered && chatMode(item) === want);
    if (hit) {
      const picked = want === "code" ? preferredCodeChat(hit) : hit;
      if (want === "code" && isWorkspaceRoot(picked)) return picked;
      if (hasUserTurn(picked) || picked.pinned || picked.id === store.activeId) return picked;
    }
    const fallback = store.chats
      .filter((item) => (
        chatMode(item) === want
        && (
          hasUserTurn(item)
          || item.pinned
          || (want === "code" && isWorkspaceRoot(item))
        )
      ))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
    return want === "code" ? preferredCodeChat(fallback) : fallback;
  }

  function generatedMediaNames(text) {
    const names = new Set();
    const re = /generated-[A-Za-z0-9._-]+\.(?:png|jpe?g|webp|gif|wav|flac|mp3|mp4|webm)/gi;
    String(text || "").replace(re, (name) => {
      names.add(name.toLowerCase());
      return name;
    });
    return names;
  }

  function jobMarkIds(text) {
    const ids = [];
    const re = /tabby-image-job:\s*(\S+)/gi;
    String(text || "").replace(re, (_match, id) => {
      ids.push(String(id).toLowerCase());
      return _match;
    });
    return ids;
  }

  function dropDuplicateMediaReplies(list) {
    const out = [];
    const seenJobs = new Set();
    (Array.isArray(list) ? list : []).forEach((item) => {
      if (!item || item.role !== "assistant") {
        out.push(item);
        return;
      }
      const content = String(item.content || "");
      const ids = jobMarkIds(content);
      if (ids.length && ids.every((id) => seenJobs.has(id))) return;
      const names = generatedMediaNames(content);
      const prev = out[out.length - 1];
      const prevContent = prev && prev.role === "assistant" ? String(prev.content || "") : "";
      const prevNames = generatedMediaNames(prevContent);
      let overlap = false;
      names.forEach((name) => {
        if (prevNames.has(name)) overlap = true;
      });
      if (names.size && prevNames.size && overlap) {
        if (prevContent.includes("tabby-image-job:") && !content.includes("tabby-image-job:")) {
          out[out.length - 1] = item;
        }
        ids.forEach((id) => seenJobs.add(id));
        return;
      }
      ids.forEach((id) => seenJobs.add(id));
      out.push(item);
    });
    return out;
  }

  function cloneMessages(list) {
    return (Array.isArray(list) ? list : []).map((item) => {
      const out = {
        role: item.role === "assistant" || item.role === "system" || item.role === "tool"
          ? item.role
          : "user",
        content: String(item.content || ""),
      };
      if (out.role === "assistant" && item.reasoning) {
        out.reasoning = String(item.reasoning);
      }
      if (out.role === "assistant") {
        const elapsed = Number(item.elapsed_s);
        if (Number.isFinite(elapsed) && elapsed > 0) out.elapsed_s = Math.round(elapsed);
        const status = tabbyCleanStatusLabel(item.status_label);
        if (status) out.status_label = status;
        const agent = normalizeAgent(item.agent);
        if (agent === "ask" || agent === "plan") out.agent = agent;
        if (item.origin) out.origin = String(item.origin);
        const model = cleanReplyModel(item.model);
        if (model) out.model = model;
        if (Array.isArray(item.steps) && item.steps.length) {
          out.steps = item.steps
            .filter((step) => step && typeof step === "object")
            .map((step) => persistableStep(step));
        }
        if (Array.isArray(item.tool_calls) && item.tool_calls.length) {
          out.tool_calls = item.tool_calls.map((call) => Object.assign({}, call));
        }
        if (Array.isArray(item.checklist) && item.checklist.length) {
          const rows = item.checklist
            .filter((row) => row && typeof row === "object" && String(row.text || "").trim())
            .map((row) => {
              const status = row.status === "in-progress" || row.status === "completed"
                ? row.status
                : "pending";
              return { text: String(row.text).replace(/\s+/g, " ").trim(), status };
            });
          if (rows.length) out.checklist = rows;
        }
      }
      if (out.role === "tool") {
        if (item.tool_call_id) out.tool_call_id = String(item.tool_call_id);
        if (item.name) out.name = String(item.name);
      }
      if (item.hidden) out.hidden = true;
      if (item.createdAt) out.createdAt = Number(item.createdAt) || 0;
      if (item.historyRun) {
        const run = String(item.historyRun).replace(/\s+/g, "").trim();
        if (run) out.historyRun = run.slice(0, 64);
      }
      if (item.imageData && String(item.imageData).startsWith("data:image")) {
        out.imageData = String(item.imageData);
      }
      if (item.imagePreview) out.imagePreview = String(item.imagePreview);
      if (item.imageName) out.imageName = String(item.imageName);
      if (Array.isArray(item.attachedFiles) && item.attachedFiles.length) {
        out.attachedFiles = item.attachedFiles.slice(0, MAX_ATTACH).map((file) => {
          const path = String((file && file.path) || "").slice(0, 240);
          const kind = file && file.kind === "image" ? "image" : "text";
          const row = { path, kind };
          if (kind === "text" && typeof file.text === "string") {
            row.text = file.text.length > ATTACH_TEXT_LIMIT
              ? `${file.text.slice(0, ATTACH_TEXT_LIMIT)}\n…(truncated)`
              : file.text;
          }
          if (kind === "image") {
            if (file.dataUrl && String(file.dataUrl).startsWith("data:image")) {
              row.dataUrl = String(file.dataUrl);
            }
            if (file.preview) row.preview = String(file.preview);
          }
          return row;
        }).filter((file) => file.path);
      }
      return out;
    });
  }

  function cloneUsage(raw) {
    if (!raw || typeof raw !== "object") return null;
    const prompt = Number(raw.prompt_tokens);
    const completion = Number(raw.completion_tokens);
    const total = Number(raw.total_tokens);
    const used = Number.isFinite(total) && total > 0
      ? Math.round(total)
      : Math.max(0, Math.round((Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0)));
    if (used <= 0) return null;
    const out = {
      prompt_tokens: Math.max(0, Math.round(Number.isFinite(prompt) ? prompt : 0)),
      completion_tokens: Math.max(0, Math.round(Number.isFinite(completion) ? completion : 0)),
      total_tokens: used,
    };
    if (raw.estimated) out.estimated = true;
    return out;
  }

  function estimateTokensFromMessages(list) {
    let chars = 0;
    (Array.isArray(list) ? list : []).forEach((item) => {
      if (!item || item.role === "system") return;
      chars += String(item.content || "").length;
      if (item.reasoning) chars += String(item.reasoning).length;
      (item.attachedFiles || []).forEach((file) => {
        chars += String((file && file.path) || "").length;
        chars += String((file && file.text) || "").length;
      });
    });
    return Math.max(0, Math.round(chars / 4));
  }

  function contextWindowMax(data) {
    const model = (data && data.model) || {};
    const n = Number(model.max_seq_len);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function contextUsageHidden(data) {
    if (!data || data.down) return true;
    if (!contextWindowMax(data)) return true;
    const mode = String(data.gpu_mode || "").toLowerCase();
    if (mode === "comfy") return true;
    if (data.comfy_up && !data.tabby_model && !data.llama_up) return true;
    return !data.tabby_model && mode !== "llama";
  }

  let liveContext = null;

  function usageFromChat(chat, list) {
    const live = liveContextUsage(chat && chat.id);
    if (live) return live;
    const stored = cloneUsage(chat && chat.usage);
    if (stored) return stored;
    const used = estimateTokensFromMessages(list || (chat && chat.messages) || []);
    if (used <= 0) {
      return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated: true };
    }
    return { prompt_tokens: used, completion_tokens: 0, total_tokens: used, estimated: true };
  }

  function paintActiveContext() {
    const data = TabbyUI.lastGpuStatus;
    if (contextUsageHidden(data)) {
      TabbyUI.paintContextUsage({ hide: true });
      return;
    }
    const chat = activeChat();
    const list = chat && chat.id === store.activeId ? messages : (chat && chat.messages);
    const usage = usageFromChat(chat, list);
    if (
      chat
      && usage.estimated
      && usage.total_tokens > 0
      && !cloneUsage(chat.usage)
      && !(liveContext && liveContext.chatId === chat.id)
    ) {
      chat.usage = usage;
    }
    TabbyUI.paintContextUsage({
      used: usage.total_tokens,
      max: contextWindowMax(data),
      estimated: Boolean(usage.estimated),
    });
  }

  function applyUsage(raw, chatId) {
    const usage = cloneUsage(raw);
    if (!usage) return;
    const id = chatId || store.activeId;
    const chat = store.chats.find((item) => item.id === id);
    if (chat) chat.usage = usage;
    if (liveContext && liveContext.chatId === id) {
      if (usage.prompt_tokens > 0) {
        liveContext.prompt_tokens = usage.prompt_tokens;
        liveContext.promptExact = true;
      }
      if (usage.completion_tokens > 0) {
        liveContext.completion_tokens = Math.max(
          liveContext.completion_tokens,
          usage.completion_tokens
        );
        liveContext.completionExact = true;
      }
      liveContext.estimated = Boolean(usage.estimated);
    }
    if (id === store.activeId) paintActiveContext();
  }

  function liveContextUsage(chatId) {
    if (!liveContext || !chatId || liveContext.chatId !== chatId) return null;
    const prompt = Math.max(0, Math.round(liveContext.prompt_tokens || 0));
    const completion = Math.max(0, Math.round(liveContext.completion_tokens || 0));
    const total = prompt + completion;
    if (total <= 0) return null;
    return {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: total,
      estimated: Boolean(liveContext.estimated),
    };
  }

  function liveTokensFromText(text) {
    const n = String(text || "").length;
    if (n <= 0) return 0;
    return Math.max(1, Math.round(n / 4));
  }

  function liveTokensFromToolCalls(calls) {
    if (!Array.isArray(calls) || !calls.length) return 0;
    let chars = 0;
    calls.forEach((call) => {
      const fn = (call && call.function) || {};
      chars += String((fn && fn.name) || (call && call.name) || "").length;
      const args = fn && fn.arguments != null ? fn.arguments : (call && call.arguments);
      if (typeof args === "string") chars += args.length;
      else if (args && typeof args === "object") chars += JSON.stringify(args).length;
    });
    return chars > 0 ? Math.max(1, Math.round(chars / 4)) : 1;
  }

  function paintLiveContext() {
    if (liveContext && liveContext.chatId === store.activeId) paintActiveContext();
  }

  function beginLiveContext(chatId) {
    const id = chatId || store.activeId;
    const chat = store.chats.find((item) => item.id === id);
    const list = liveMessages(id);
    const stored = cloneUsage(chat && chat.usage);
    const estimatedPrompt = estimateTokensFromMessages(list || []);
    const prompt = stored && stored.total_tokens > 0 ? stored.total_tokens : estimatedPrompt;
    liveContext = {
      chatId: id,
      prompt_tokens: Math.max(0, prompt),
      completion_tokens: 0,
      estimated: !(stored && stored.total_tokens > 0),
      promptExact: false,
      completionExact: false,
    };
    paintLiveContext();
  }

  function noteLivePrompt(raw) {
    if (!liveContext) return;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return;
    liveContext.prompt_tokens = Math.round(n);
    liveContext.promptExact = true;
    liveContext.estimated = false;
    paintLiveContext();
  }

  function formatPrefillProgress(progress) {
    if (!progress || typeof progress !== "object") return "";
    const total = Math.max(0, Math.round(Number(progress.total) || 0));
    if (!total) return "";
    const processed = Math.max(0, Math.round(Number(progress.processed) || 0));
    const pct = Math.max(0, Math.min(100, Math.round((processed / total) * 100)));
    const timeMs = Number(progress.time_ms);
    let rate = "";
    if (Number.isFinite(timeMs) && timeMs > 0 && processed > 0) {
      const tps = processed / (timeMs / 1000);
      if (Number.isFinite(tps) && tps > 0) {
        rate = ` · ${tps < 10 ? tps.toFixed(1) : Math.round(tps)} tok/s`;
      }
    }
    return `Reading prompt ${processed.toLocaleString()} / ${total.toLocaleString()} (${pct}%)${rate}`;
  }

  function canShowPrefillLabel(current) {
    const text = String(current || "").trim();
    if (!text) return true;
    return /^(Thinking|Building|Continuing|Summarizing|Planning|Reading project|Reading prompt)\b/i.test(text);
  }

  function noteLiveCompletion(raw, absolute) {
    if (!liveContext) return;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return;
    const next = absolute
      ? Math.round(n)
      : liveContext.completion_tokens + Math.round(n);
    if (next < liveContext.completion_tokens) return;
    liveContext.completion_tokens = next;
    if (absolute) liveContext.completionExact = true;
    paintLiveContext();
  }

  function noteLiveStreamText(text) {
    if (!liveContext || liveContext.completionExact) return;
    const add = liveTokensFromText(text);
    if (add > 0) noteLiveCompletion(add, false);
  }

  function noteLiveStreamTools(calls) {
    if (!liveContext || liveContext.completionExact) return;
    const add = liveTokensFromToolCalls(calls);
    if (add > 0) noteLiveCompletion(add, false);
  }

  function takeStreamUsage(raw, chatId) {
    const usage = cloneUsage(raw);
    if (!usage) return;
    const id = chatId || store.activeId;
    if (liveContext && liveContext.chatId === id) {
      if (usage.prompt_tokens > 0) noteLivePrompt(usage.prompt_tokens);
      if (usage.completion_tokens > 0) {
        noteLiveCompletion(usage.completion_tokens, true);
        applyUsage(usage, id);
      }
      return;
    }
    applyUsage(usage, id);
  }

  function settleLiveContext(chatId) {
    if (!liveContext) return;
    if (chatId && liveContext.chatId !== chatId) return;
    const id = liveContext.chatId;
    const live = liveContextUsage(id);
    const exact = Boolean(liveContext.promptExact || liveContext.completionExact);
    liveContext = null;
    if (live && (exact || live.completion_tokens > 0)) {
      applyUsage(live, id);
      return;
    }
    if (id === store.activeId) paintActiveContext();
  }

  function defaultChatTitle(chat) {
    if (isWorkspaceRoot(chat)) return "New workspace";
    return "New chat";
  }

  function isPlaceholderTitle(title) {
    const raw = String(title || "").trim();
    return !raw || raw === "New chat" || raw === "New workspace";
  }

  function isHiddenUserTurn(item) {
    if (!item || item.role !== "user") return false;
    if (item.hidden) return true;
    return isBuildPromptText(item.content);
  }

  function titleFromMessages(list, chat) {
    const first = (list || []).find(
      (item) => item.role === "user" && !isHiddenUserTurn(item) && userTurnHasContent(item)
    );
    if (!first) return chat ? defaultChatTitle(chat) : "New chat";
    const text = String(first.content || "").replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 56);
    const names = (first.attachedFiles || []).map((file) => file.path).filter(Boolean);
    return names.length ? names.join(", ").slice(0, 56) : "New chat";
  }

  function userTurnHasContent(item) {
    if (!item || item.role !== "user") return false;
    if (String(item.content || "").trim()) return true;
    if (item.imageData) return true;
    return Array.isArray(item.attachedFiles) && item.attachedFiles.length > 0;
  }

  function hasUserTurn(chat) {
    return (chat.messages || []).some(
      (item) => userTurnHasContent(item) && !isHiddenUserTurn(item)
    );
  }

  function assistantHasToolCalls(item) {
    return Boolean(item && Array.isArray(item.tool_calls) && item.tool_calls.length);
  }

  function assistantTurnFinished(item) {
    if (!item || item.role !== "assistant") return false;
    if (assistantHasToolCalls(item)) return false;
    return true;
  }

  function awaitsAnswer(chat) {
    const list = (chat && chat.messages) || [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const item = list[i];
      if (!item || isHiddenUserTurn(item)) continue;
      if (item.role === "tool" || assistantHasToolCalls(item)) continue;
      if (assistantTurnFinished(item)) return false;
      if (item.role === "user") return userTurnHasContent(item);
    }
    return false;
  }

  function normalizeTurnActive(raw) {
    if (!raw || typeof raw !== "object") return null;
    const agent = normalizeAgent(raw.agent) || "agent";
    return { agent, startedAt: Number(raw.startedAt) || 0 };
  }

  function pendingCodeToolState(list) {
    const messages = Array.isArray(list) ? list : [];
    let assistantIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const item = messages[i];
      if (!item) continue;
      if (item.role === "tool") continue;
      if (item.role === "assistant" && assistantHasToolCalls(item)) {
        assistantIndex = i;
        break;
      }
      break;
    }
    if (assistantIndex < 0) return null;
    const assistant = messages[assistantIndex];
    const done = new Set();
    for (let i = assistantIndex + 1; i < messages.length; i += 1) {
      const item = messages[i];
      if (!item || item.role !== "tool") break;
      if (item.tool_call_id) done.add(String(item.tool_call_id));
    }
    const calls = Array.isArray(assistant.tool_calls) ? assistant.tool_calls : [];
    const remaining = calls.filter((call) => {
      const id = String((call && call.id) || "");
      return id && !done.has(id);
    });
    return { assistant, remaining, done };
  }

  function savedCodeToolRounds(list) {
    return (Array.isArray(list) ? list : []).filter(
      (item) => item && item.role === "assistant" && assistantHasToolCalls(item)
    ).length;
  }

  function codeTurnCanContinue(chat) {
    if (!chat || chatMode(chat) !== "code" || isWorkspaceRoot(chat)) return false;
    if (!normalizeTurnActive(chat.turnActive)) return false;
    if (awaitsAnswer(chat)) return true;
    const pending = pendingCodeToolState(chat.messages);
    return Boolean(pending && pending.remaining.length);
  }

  function markCodeTurnActive(chat, agent) {
    if (!chat || chatMode(chat) !== "code" || isWorkspaceRoot(chat)) return;
    chat.turnActive = {
      agent: normalizeAgent(agent) || "agent",
      startedAt: Date.now(),
    };
  }

  function clearCodeTurnActive(chatId) {
    const chat = store.chats.find((item) => item.id === chatId);
    if (chat && chat.turnActive) delete chat.turnActive;
  }

  function codeTurnResumeChat() {
    store.chats.forEach((chat) => {
      if (chat && chat.turnActive && !codeTurnCanContinue(chat)) delete chat.turnActive;
    });
    const candidates = store.chats.filter((chat) => codeTurnCanContinue(chat));
    if (!candidates.length) return null;
    const active = candidates.find((chat) => chat.id === store.activeId);
    if (active) return active;
    const remembered = candidates.find((chat) => chat.id === (store.lastByMode && store.lastByMode.code));
    if (remembered) return remembered;
    return candidates.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  }

  function remainingToolCalls(pending) {
    if (!pending || !Array.isArray(pending.remaining)) return [];
    return pending.remaining.map((call) => Object.assign({}, call));
  }

  // Clone-on-reload leftovers share a title and timestamp. This is not
  // "one folder per title" — distinct projects with the same name stay.
  function collapseDuplicateWorkspaces(chats, activeId, lastByMode) {
    const last = lastByMode && typeof lastByMode === "object" ? lastByMode : emptyLastByMode(null);
    const kids = new Map();
    chats.forEach((chat) => {
      const parent = chatParentId(chat);
      if (!parent) return;
      if (!kids.has(parent)) kids.set(parent, []);
      kids.get(parent).push(chat);
    });
    const groups = new Map();
    const drop = new Set();
    const remap = new Map();
    chats.forEach((chat) => {
      if (!isWorkspaceRoot(chat)) return;
      const title = String(chat.title || "").trim();
      if (isPlaceholderTitle(title)) return;
      const key = `${title}\0${Number(chat.updatedAt) || 0}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(chat);
    });
    groups.forEach((roots) => {
      if (roots.length < 2) return;
      const withKids = roots.filter((root) => kids.has(root.id));
      const kept = (withKids[0] || roots[0]);
      roots.forEach((root) => {
        if (root.id === kept.id) return;
        drop.add(root.id);
        remap.set(root.id, kept.id);
      });
    });
    const protect = new Set([activeId, last.code].filter(Boolean));
    chats.forEach((chat) => {
      if (protect.has(chat.id)) {
        const parent = chatParentId(chat);
        if (parent) protect.add(parent);
      }
    });
    chats.forEach((chat) => {
      if (!isWorkspaceRoot(chat) || drop.has(chat.id)) return;
      const title = String(chat.title || "").trim();
      if (!isPlaceholderTitle(title)) return;
      if (protect.has(chat.id) || kids.has(chat.id)) return;
      drop.add(chat.id);
    });
    chats.forEach((chat) => {
      const parent = chatParentId(chat);
      if (parent && remap.has(parent)) chat.parentId = remap.get(parent);
    });
    const next = chats.filter((chat) => !drop.has(chat.id));
    let nextActive = String(activeId || "");
    if (drop.has(nextActive)) nextActive = remap.get(nextActive) || (next[0] && next[0].id) || "";
    const nextLast = { chat: String(last.chat || ""), code: String(last.code || "") };
    if (drop.has(nextLast.code)) nextLast.code = remap.get(nextLast.code) || "";
    return { chats: next, activeId: nextActive, lastByMode: nextLast };
  }

  function normalizeStore(raw) {
    const chats = [];
    const seen = new Set();
    const incoming = raw && Array.isArray(raw.chats) ? raw.chats : [];
    incoming.forEach((item) => {
      if (!item || typeof item !== "object") return;
      const id = String(item.id || newId());
      if (seen.has(id)) return;
      seen.add(id);
      const messages = dropDuplicateMediaReplies(cloneMessages(item.messages));
      if (!messages.some((msg) => msg.role === "system")) messages.unshift({ ...SYSTEM });
      const row = {
        id,
        title: String(item.title || titleFromMessages(messages, item) || "New chat"),
        updatedAt: Number(item.updatedAt) || Date.now(),
        pinned: Boolean(item.pinned),
        titleLocked: Boolean(item.titleLocked),
        mode: item.mode === "code" ? "code" : "chat",
        parentId: "",
        messages,
      };
      const createdAt = Number(item.createdAt) || 0;
      if (createdAt > 0) row.createdAt = createdAt;
      const folder = String(item.folder || "").trim();
      if (row.mode === "chat" && folder) row.folder = folder;
      const usage = cloneUsage(item.usage);
      if (usage) row.usage = usage;
      chats.push(row);
      if (row.mode === "code") {
        const parent = String(item.parentId || "").trim();
        if (parent && parent !== id) row.parentId = parent;
        const turnActive = parent ? normalizeTurnActive(item.turnActive) : null;
        if (turnActive) row.turnActive = turnActive;
      }
    });
    const roots = new Set(
      chats.filter((chat) => isWorkspaceRoot(chat)).map((chat) => chat.id)
    );
    for (let i = chats.length - 1; i >= 0; i -= 1) {
      const parent = chatParentId(chats[i]);
      if (parent && !roots.has(parent)) chats.splice(i, 1);
    }
    const collapsed = collapseDuplicateWorkspaces(
      chats,
      String((raw && raw.activeId) || ""),
      emptyLastByMode(raw)
    );
    chats.length = 0;
    chats.push(...collapsed.chats);
    if (!chats.length) chats.push(emptyChat());
    let activeId = collapsed.activeId || String((raw && raw.activeId) || "");
    if (!chats.some((chat) => chat.id === activeId)) activeId = chats[0].id;
    const lastByMode = collapsed.lastByMode || emptyLastByMode(raw);
    if (!chats.some((chat) => chat.id === lastByMode.chat && chatMode(chat) === "chat")) {
      lastByMode.chat = "";
    }
    if (!chats.some((chat) => chat.id === lastByMode.code && chatMode(chat) === "code")) {
      lastByMode.code = "";
    }
    chats.filter((chat) => isWorkspaceRoot(chat) && hasUserTurn(chat)).forEach((root) => {
      const lifted = emptyChat("code", root.id);
      lifted.messages = cloneMessages(root.messages);
      lifted.title = titleFromMessages(lifted.messages, lifted);
      lifted.updatedAt = root.updatedAt || Date.now();
      if (root.turnActive) {
        lifted.turnActive = normalizeTurnActive(root.turnActive);
        delete root.turnActive;
      }
      root.messages = [{ ...SYSTEM }];
      chats.unshift(lifted);
      if (activeId === root.id) activeId = lifted.id;
      if (lastByMode.code === root.id) lastByMode.code = lifted.id;
    });
    const isEmptyThread = (chat) => (
      Boolean(chatParentId(chat))
      && !hasUserTurn(chat)
      && !chat.pinned
      && isPlaceholderTitle(chat.title)
    );
    const threadForRoot = (rootId) => {
      const kids = chats
        .filter((chat) => chatParentId(chat) === rootId)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return kids.find((item) => hasUserTurn(item) || item.pinned) || kids[0] || null;
    };
    const active = chats.find((chat) => chat.id === activeId);
    if (active && isWorkspaceRoot(active)) {
      let thread = threadForRoot(active.id);
      if (!thread) {
        thread = emptyChat("code", active.id);
        chats.unshift(thread);
      }
      activeId = thread.id;
    }
    if (lastByMode.code) {
      const remembered = chats.find((chat) => chat.id === lastByMode.code);
      if (remembered && isWorkspaceRoot(remembered)) {
        const thread = threadForRoot(remembered.id);
        lastByMode.code = thread ? thread.id : "";
      }
    }
    for (let i = chats.length - 1; i >= 0; i -= 1) {
      if (chats[i].id === activeId || chats[i].id === lastByMode.code) continue;
      if (!isEmptyThread(chats[i])) continue;
      const parent = chatParentId(chats[i]);
      const others = chats.some((item, idx) => idx !== i && chatParentId(item) === parent);
      if (!others) continue;
      chats.splice(i, 1);
    }
    chats.filter((chat) => isWorkspaceRoot(chat)).forEach((root) => {
      if (threadForRoot(root.id)) return;
      chats.unshift(emptyChat("code", root.id));
    });
    backfillCreatedAt(chats);
    return { version: 1, activeId, chats, lastByMode };
  }

  function chatOriginStamps(chat) {
    const stamps = [];
    const push = (n) => {
      const v = Number(n) || 0;
      if (v > 0) stamps.push(v);
    };
    if (!chat) return stamps;
    push(chat.createdAt);
    push(chat.updatedAt);
    (chat.messages || []).forEach((msg) => push(msg && msg.createdAt));
    return stamps;
  }

  // Creation time, not the last image-job echo. A bumped updatedAt used to
  // pull old workspaces above one that was just created.
  function backfillCreatedAt(chats) {
    const kids = new Map();
    chats.forEach((chat) => {
      const parent = chatParentId(chat);
      if (!parent) return;
      if (!kids.has(parent)) kids.set(parent, []);
      kids.get(parent).push(chat);
    });
    chats.forEach((chat) => {
      if (Number(chat.createdAt) > 0) return;
      const stamps = chatOriginStamps(chat);
      if (isWorkspaceRoot(chat)) {
        (kids.get(chat.id) || []).forEach((child) => {
          stamps.push(...chatOriginStamps(child));
        });
      }
      chat.createdAt = stamps.length ? Math.min(...stamps) : Date.now();
    });
  }

  function wipeClientUiStorage() {
    const dropPrefixed = (storage) => {
      const drop = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith("tabby-ui-") && key !== "tabby-ui-epoch") drop.push(key);
      }
      drop.forEach((key) => storage.removeItem(key));
    };
    try {
      dropPrefixed(localStorage);
    } catch {
      /* ignore */
    }
    try {
      dropPrefixed(sessionStorage);
    } catch {
      /* ignore */
    }
  }

  let persistReady = false;
  let sessionRestoring = true;
  let store = normalizeStore(null);
  let messages = cloneMessages(store.chats.find((chat) => chat.id === store.activeId).messages);
  let pendingEditIndex = -1;
  let pendingImage = null;
  let pendingFiles = [];
  let uploadWantsAttach = false;
  let uploadWantsContext = false;
  let uploadTargetDir = "";
  const SKIP_UPLOAD_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", ".mypy_cache"]);
  const SKIP_UPLOAD_FILES = new Set([".ds_store", "thumbs.db"]);
  let renaming = false;
  let settings = {
    temperature: null,
    top_p: null,
    min_p: null,
    frequency_penalty: null,
    presence_penalty: null,
    max_tokens: null,
  };
  const SAMPLER_KEYS = ["temperature", "top_p", "min_p", "frequency_penalty", "presence_penalty", "max_tokens"];
  (function adoptSamplers() {
    const raw = uiPrefs().samplers;
    if (!raw || typeof raw !== "object") return;
    SAMPLER_KEYS.forEach((key) => {
      if (raw[key] == null) settings[key] = null;
      else if (Number.isFinite(Number(raw[key]))) settings[key] = Number(raw[key]);
    });
  })();
  if (uiLayout().sidebarHidden) {
    shell.classList.add("is-sidebar-hidden");
  }
  function clampStored(n, fallback, min, max) {
    const value = Number(n);
    if (Number.isFinite(value)) return Math.min(max, Math.max(min, Math.round(value)));
    return fallback;
  }
  function readFilesFr() {
    const parts = uiLayout().filesFr;
    if (!Array.isArray(parts)) return { tree: 2, git: 1, changes: 1, history: 1 };
    const nums = parts.map((n) => Number.parseFloat(n));
    if (
      parts.length === 4 &&
      nums.every((n) => Number.isFinite(n) && n >= 0.15 && n <= 20)
    ) {
      return { tree: nums[0], git: nums[1], changes: nums[2], history: nums[3] };
    }
    if (parts.length === 3 && nums.every((n) => Number.isFinite(n) && n >= 0.15 && n <= 20)) {
      return { tree: nums[0], git: 1, changes: nums[1], history: nums[2] };
    }
    return { tree: 2, git: 1, changes: 1, history: 1 };
  }
  const layoutNow = uiLayout();
  let sidebarW = clampStored(layoutNow.sidebarW, SIDEBAR_W_DEFAULT, SIDEBAR_W_MIN, SIDEBAR_W_MAX);
  let filesW = clampStored(layoutNow.filesW, FILES_W_DEFAULT, FILES_W_MIN, FILES_W_MAX);
  let previewW = clampStored(layoutNow.previewW, PREVIEW_W_DEFAULT, PREVIEW_W_MIN, PREVIEW_W_MAX);
  let splitW = clampStored(layoutNow.splitW, SPLIT_W_DEFAULT, SPLIT_W_MIN, SPLIT_W_MAX);
  let termH = clampStored(layoutNow.termH, TERM_H_DEFAULT, TERM_H_MIN, 800);
  let composeH = clampStored(layoutNow.composeH, 0, 0, 800);
  let chatWide = layoutNow.chatWide === true;
  let filesFr = readFilesFr();
  const STATIC_COMMANDS = [
    { slash: "/help", send: "help", hint: "Usage guide" },
    { slash: "/list models", send: "list models", hint: "Installed profiles" },
    { slash: "/restart", send: "restart", hint: "Bounce the API" },
    { slash: "/comfy", send: "switch to comfy", hint: "Unload LLM; image gen" },
    { slash: "/flux", send: "switch to flux", hint: "Same as comfy" },
    { slash: "/llm", send: "switch to llm", hint: "Reload last coding model" },
    { slash: "/image", send: "generate an image of ", hint: "Describe a picture", keepOpen: true },
  ];
  let commands = STATIC_COMMANDS.slice();
  let menuItems = [];
  let menuIndex = 0;
  let historyItems = [];
  let historyIndex = 0;
  let recallIndex = -1;
  let recallDraft = "";

  function fillSlashCommands(data) {
    if (!data) return;
    rememberGpu(data);
    const profiles = data.profiles || [];
    const labels = data.profile_labels || {};
    const readyMap = data.profile_ready || {};
    const extra = profiles.map((name) => ({
      slash: `/${name}`,
      send: `switch to ${name}`,
      hint: data.profile === name
        ? "Loaded now"
        : readyMap[name] === false
          ? "Not installed — download"
          : labels[name] || "Switch model",
    }));
    commands = [...STATIC_COMMANDS.slice(0, 3), ...extra, ...STATIC_COMMANDS.slice(3)];
    if (input.value.startsWith("/")) renderMenu();
    paintCompose();
  }

  TabbyUI.api("status")
    .then((data) => fillSlashCommands(data))
    .catch(() => {});

  function activeChat() {
    return store.chats.find((chat) => chat.id === store.activeId);
  }

  function lastWorkspaceThread(parentId, chats) {
    const siblings = (chats || []).filter((other) => chatParentId(other) === parentId);
    if (!siblings.length) return null;
    if (siblings.some((other) => other.id === store.activeId || hasUserTurn(other) || other.pinned)) {
      return null;
    }
    return siblings.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
  }

  function chatIsKept(item, chats) {
    if (!item) return false;
    if (item.id === store.activeId || hasUserTurn(item) || item.pinned) return true;
    if (isWorkspaceRoot(item)) return true;
    const parent = chatParentId(item);
    if (!parent) return false;
    const last = lastWorkspaceThread(parent, chats || store.chats);
    return Boolean(last && last.id === item.id);
  }

  function listedChats() {
    const mode = activeMode();
    const q = String((searchEl && searchEl.value) || "").trim().toLowerCase();
    return store.chats
      .filter((chat) => chatMode(chat) === mode)
      .filter((chat) => chatIsKept(chat, store.chats))
      .filter((chat) => {
        if (!q) return true;
        if (String(chat.title || "").toLowerCase().includes(q)) return true;
        if (chatFolderName(chat).toLowerCase().includes(q)) return true;
        if ((chat.messages || []).some((msg) => String(msg.content || "").toLowerCase().includes(q))) {
          return true;
        }
        if (isWorkspaceRoot(chat)) {
          return store.chats.some((child) => (
            chatParentId(child) === chat.id
            && (
              String(child.title || "").toLowerCase().includes(q)
              || (child.messages || []).some((msg) => String(msg.content || "").toLowerCase().includes(q))
            )
          ));
        }
        return false;
      })
      .sort((a, b) => {
        const pinOf = (item) => {
          if (chatMode(item) === "chat") return Boolean(item.pinned);
          return Boolean(isWorkspaceRoot(item) && item.pinned);
        };
        const pin = Number(pinOf(b)) - Number(pinOf(a));
        if (pin) return pin;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
  }

  let persistTail = Promise.resolve();
  let persistGen = 0;
  const COMPOSE_STORE_KEY = "tabby-chat-compose";
  const composeDrafts = Object.create(null);
  let composeDraftLast = "";
  try {
    const saved = JSON.parse(sessionStorage.getItem(COMPOSE_STORE_KEY) || "{}");
    if (saved && typeof saved === "object") {
      const rows = saved.drafts && typeof saved.drafts === "object" ? saved.drafts : saved;
      Object.keys(rows).forEach((id) => {
        const text = String(rows[id] || "");
        if (id && text) composeDrafts[id] = text;
      });
      composeDraftLast = String(saved.lastId || "");
    }
  } catch {
    /* ignore */
  }

  function persistComposeDrafts() {
    try {
      sessionStorage.setItem(COMPOSE_STORE_KEY, JSON.stringify({
        lastId: composeDraftLast,
        drafts: composeDrafts,
      }));
    } catch {
      /* ignore */
    }
  }

  function rememberCompose(chatId) {
    const id = chatId || store.activeId;
    if (!id) return;
    if (recallIndex >= 0) return;
    const text = String((input && input.value) || "");
    composeDraftLast = id;
    if (text) composeDrafts[id] = text;
    else delete composeDrafts[id];
    persistComposeDrafts();
  }

  function restoreCompose(chatId) {
    if (!input) return;
    const id = chatId || store.activeId;
    const text = id ? String(composeDrafts[id] || "") : "";
    if (input.value !== text) {
      input.value = text;
      const n = text.length;
      try {
        input.setSelectionRange(n, n);
      } catch {
        /* ignore */
      }
    }
    resizeInput();
  }

  function forgetComposeDrafts(ids) {
    let changed = false;
    (ids || []).forEach((id) => {
      if (!id) return;
      if (Object.prototype.hasOwnProperty.call(composeDrafts, id)) {
        delete composeDrafts[id];
        changed = true;
      }
      if (composeDraftLast === id) composeDraftLast = "";
    });
    if (changed) persistComposeDrafts();
  }

  function persist(opts) {
    rememberActiveMode();
    const chat = activeChat();
    if (chat && !isWorkspaceRoot(chat)) {
      chat.messages = cloneMessages(messages);
      if (!chat.titleLocked) chat.title = titleFromMessages(chat.messages, chat);
      const root = store.chats.find((item) => item.id === workspaceId(chat));
      if (
        root
        && isWorkspaceRoot(root)
        && !root.titleLocked
        && isPlaceholderTitle(root.title)
        && !isPlaceholderTitle(chat.title)
      ) {
        root.title = chat.title;
      }
    }
    const previous = store.chats.slice();
    store.chats = store.chats.filter((item) => chatIsKept(item, store.chats));
    const units = store.chats.filter((item) => !chatParentId(item));
    if (units.length > MAX_CHATS) {
      const extras = units
        .filter((item) => (
          item.id !== store.activeId
          && item.id !== activeWorkspaceId()
          && !item.pinned
        ))
        .sort((a, b) => workspaceActivity(a) - workspaceActivity(b));
      const drop = new Set();
      let remaining = units.length;
      extras.forEach((item) => {
        if (remaining <= MAX_CHATS) return;
        drop.add(item.id);
        remaining -= 1;
        if (isWorkspaceRoot(item)) {
          store.chats.forEach((child) => {
            if (chatParentId(child) === item.id) drop.add(child.id);
          });
        }
      });
      store.chats = store.chats.filter((item) => !drop.has(item.id));
    }
    const kept = new Set(store.chats.map((item) => item.id));
    paintToolbar();
    renderSidebar();
    paintActiveContext();
    if (!persistReady || window.TABBY_SUSPEND_PERSIST) return persistTail;
    previous.forEach((item) => {
      if (kept.has(item.id)) return;
      forgetTabs(item.id);
    });
    forgetComposeDrafts(Object.keys(composeDrafts).filter((id) => !kept.has(id)));
    const flush = Boolean(opts && opts.flush);
    const snapshot = flush ? JSON.parse(JSON.stringify(store)) : null;
    const gen = (persistGen += 1);
    persistTail = persistTail
      .then(() => {
        if (!flush && gen !== persistGen) return;
        return TabbyUI.api("chats", { method: "PUT", body: flush ? snapshot : store });
      })
      .catch(() => {});
    return persistTail;
  }

  function workspaceActivity(item) {
    if (!item) return 0;
    if (!isWorkspaceRoot(item)) return item.updatedAt || 0;
    return Math.max(
      item.updatedAt || 0,
      ...nestedChats(item.id).map((child) => child.updatedAt || 0)
    );
  }

  function touchActive() {
    const chat = activeChat();
    if (!chat || isWorkspaceRoot(chat)) return;
    chat.updatedAt = Date.now();
  }

  function paintToolbar() {
    const chat = activeChat();
    const title = chat
      ? (isWorkspaceRoot(chat) ? workspaceDisplayTitle(chat) : (chat.title || "New chat"))
      : (activeMode() === "code" ? "New workspace" : "New chat");
    if (!renaming) {
      titleEl.textContent = title;
      titleEl.title = "Click to rename";
    }
    const pinBtn = moreMenu && moreMenu.querySelector('[data-more="pin"]');
    if (pinBtn) {
      const target = pinTarget(store.activeId);
      pinBtn.hidden = !target;
      if (target) {
        pinBtn.textContent = isWorkspaceRoot(target)
          ? (target.pinned ? "Unpin workspace" : "Pin workspace")
          : (target.pinned ? "Unpin" : "Pin");
      }
    }
    const threadBtn = moreMenu && moreMenu.querySelector('[data-more="thread"]');
    if (threadBtn) {
      threadBtn.hidden = activeMode() !== "code";
    }
    const instructBtn = moreMenu && moreMenu.querySelector('[data-more="instructions"]');
    if (instructBtn) instructBtn.hidden = activeMode() !== "code";
    if (folderNewBtn) folderNewBtn.hidden = activeMode() !== "chat";
    const deleteBtn = moreMenu && moreMenu.querySelector('[data-more="delete"]');
    if (deleteBtn) {
      deleteBtn.textContent = isWorkspaceRoot(chat) ? "Delete this workspace" : "Delete this chat";
    }
    const sideBtn = moreMenu && moreMenu.querySelector('[data-more="sidebar"]');
    if (sideBtn) {
      sideBtn.textContent = shell.classList.contains("is-sidebar-hidden") ? "Show sidebar" : "Hide sidebar";
    }
    const chatPaneBtn = moreMenu && moreMenu.querySelector('[data-more="chatpane"]');
    if (chatPaneBtn) {
      const split = stageSplit();
      const can = split.fold || split.previewAsTab || (split.code && split.hasCodeView);
      chatPaneBtn.hidden = !can;
      if (can) chatPaneBtn.textContent = split.showLog ? "Hide chat" : "Show chat";
    }
    const toggleBtn = root.querySelector("#chat-sidebar-toggle");
    if (toggleBtn) {
      const hidden = isNarrowChat()
        ? !shell.classList.contains("is-sidebar-open")
        : shell.classList.contains("is-sidebar-hidden");
      // Points at the edge it would move the pane toward.
      toggleBtn.classList.toggle("is-flipped", hidden);
      toggleBtn.setAttribute("aria-expanded", hidden ? "false" : "true");
      toggleBtn.setAttribute("aria-label", hidden ? "Show sidebar" : "Hide sidebar");
      toggleBtn.title = hidden ? "Show sidebar" : "Hide sidebar";
    }
    paintMode();
    paintEmpty();
  }

  function paintMode() {
    const mode = activeMode();
    const code = mode === "code";
    shell.classList.toggle("is-code", code);
    shell.classList.toggle("is-files-open", code && filesOpen);
    root.querySelectorAll(".chat-mode-btn").forEach((btn) => {
      const on = btn.dataset.mode === mode;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
    if (filesPane) filesPane.hidden = !code || !filesOpen;
    paintChatWidth();
    if (attachBtn) {
      attachBtn.setAttribute("aria-label", code ? "Attach files" : "Attach image or files");
      attachBtn.title = code ? "Attach image or project files" : "Attach image or files";
    }
    if (searchEl) searchEl.placeholder = code ? "Search workspaces" : "Search chats";
    const newBtn = root.querySelector("#chat-new");
    if (newBtn) {
      const label = newBtn.querySelector(".chat-side-action-label");
      const text = code ? "New workspace" : "New chat";
      if (label) label.textContent = text;
      else newBtn.textContent = text;
    }
    paintTabs();
    paintView();
    paintFilesToggle();
    paintCodeAgent();
    paintPlanChecklist();
    if (activeMode() !== "chat") paintFollowups("");
  }

  function paintCodeAgent() {
    const code = activeMode() === "code";
    if (agentWrap) agentWrap.hidden = !code;
    if (agentBtn) {
      const label = AGENT_LABELS[codeAgent] || "Agent";
      agentBtn.textContent = label;
      agentBtn.dataset.agent = codeAgent;
      agentBtn.setAttribute("aria-label", `Code prompt mode: ${label}`);
      agentBtn.setAttribute("aria-keyshortcuts", "Shift+Tab");
      agentBtn.title = `${label} · Shift+Tab to cycle`;
    }
    if (agentMenu) {
      agentMenu.querySelectorAll("[data-agent]").forEach((item) => {
        item.classList.toggle("is-on", item.dataset.agent === codeAgent);
      });
    }
  }

  function setCodeAgent(agent) {
    codeAgent = normalizeAgent(agent);
    patchPrefs({ codeAgent });
    hideAgentMenu();
    paintCodeAgent();
    paintCompose();
  }

  function cycleCodeAgent() {
    if (activeMode() !== "code") return;
    if (agentBtn && agentBtn.disabled) return;
    const idx = AGENT_ORDER.indexOf(codeAgent);
    const next = AGENT_ORDER[((idx < 0 ? 0 : idx) + 1) % AGENT_ORDER.length];
    setCodeAgent(next);
  }

  function paintFilesToggle() {
    if (!filesToggleBtn) return;
    const code = activeMode() === "code";
    filesToggleBtn.hidden = !code;
    if (!code) return;
    const count = filesListing.length;
    // Open means the chevron points right, the way the pane would fold away.
    filesToggleBtn.classList.toggle("is-flipped", filesOpen);
    // The file count lives in the pane header, so a closed pane keeps a dot.
    filesToggleBtn.classList.toggle("is-marked", !filesOpen && count > 0);
    filesToggleBtn.setAttribute("aria-expanded", filesOpen ? "true" : "false");
    const files = count === 1 ? "1 file" : `${count} files`;
    filesToggleBtn.setAttribute("aria-label", filesOpen ? "Hide files" : "Show files");
    filesToggleBtn.title = filesOpen ? "Hide the files pane" : `Show the files pane (${files})`;
  }

  function setFilesOpen(open) {
    filesOpen = !!open;
    // A phone visit should not overwrite the desktop choice.
    if (!narrowChat.matches) persistLayout();
    paintMode();
    reclampPaneWidths();
    if (filesOpen) refreshFiles();
  }

  /** What shares the row with the transcript: a file, a docked preview, or both. */
  function stageSplit() {
    const tab = activeTabRow();
    const code = activeMode() === "code";
    const previewAsTab = previewOpen && isPreviewTab(tab);
    const viewingFile = Boolean(tab) && !previewAsTab;
    const showEditorWhenOpen = Boolean(tab) && !previewAsTab;
    // Dock beside a file. Chat stays the grouped tab until Preview is active.
    const dockedPreview = previewOpen && viewingFile;
    const hasCodeView = viewingFile || dockedPreview || previewAsTab;
    // Opening a file stays in the tab group. Split only after a tab is dragged out.
    const torn = code && chatBeside && hasCodeView;
    const fold = torn;
    const showEditor = showEditorWhenOpen && (torn || Boolean(activeTab));
    let showLog;
    if (!code) showLog = true;
    else if (torn) showLog = chatOpen && !previewAsTab;
    else showLog = !hasCodeView;
    return { tab, code, previewAsTab, showEditor, dockedPreview, fold, showLog, torn, hasCodeView };
  }

  function paintChatLogToggle() {
    if (!chatLogToggle) return;
    const split = stageSplit();
    const can = split.fold || split.previewAsTab || (split.code && split.hasCodeView);
    chatLogToggle.hidden = !can;
    if (!can) return;
    const open = split.showLog;
    chatLogToggle.classList.toggle("is-flipped", !open);
    chatLogToggle.classList.toggle("is-marked", !open);
    chatLogToggle.setAttribute("aria-expanded", open ? "true" : "false");
    chatLogToggle.setAttribute("aria-label", open ? "Hide chat" : "Show chat");
    chatLogToggle.title = open ? "Hide the chat" : "Show the chat";
  }

  function setChatOpen(open) {
    const next = !!open;
    if (chatOpen === next) {
      paintChatLogToggle();
      paintView();
      return;
    }
    chatOpen = next;
    persistLayout();
    paintTabs();
    paintView();
    paintToolbar();
  }

  function showChatBeside() {
    const wasPreviewTab = previewOpen && isPreviewTab(activeTabRow());
    if (chatBeside) {
      if (!chatOpen) setChatOpen(true);
      if (wasPreviewTab) activateTab("");
      return;
    }
    if (wasPreviewTab || activeTab) activateTab("");
  }

  function revealChatBesideFile() {
    const split = stageSplit();
    if (split.torn) {
      if (!chatOpen) setChatOpen(true);
      return;
    }
    if (activeTab) activateTab("");
  }

  function splitStageFromTab(path) {
    if (activeMode() !== "code") return;
    const codeTab = path
      ? findTab(path)
      : [...openTabs].reverse().find((item) => item && item.path);
    if (!codeTab && !openTabs.length) return;
    chatBeside = true;
    chatOpen = true;
    if (path) {
      if (activeTab !== path) {
        activateTab(path);
        return;
      }
    } else if (!activeTab && codeTab) {
      activateTab(codeTab.path);
      return;
    }
    paintTabsAndFiles();
  }

  function joinStageTabs() {
    if (!chatBeside) return;
    chatBeside = false;
    paintTabsAndFiles();
  }

  function setChatMode(mode) {
    const next = mode === "code" ? "code" : "chat";
    if (activeMode() === next) return;
    persist();
    rememberCompose(store.activeId);
    const existing = chatForMode(next);
    if (existing) {
      loadChat(existing.id);
      return;
    }
    cancelEdit();
    clearPendingImage();
    const chat = next === "code" ? addCodeWorkspace() : emptyChat(next);
    if (next !== "code") store.chats.unshift(chat);
    store.activeId = chat.id;
    messages = cloneMessages(chat.messages);
    persist();
    resetRecall();
    restoreCompose(chat.id);
    renderLog();
    filesSelected = "";
    refreshFiles();
    hideHistoryMenu();
    hideMoreMenu();
    paintCompose();
    input.focus();
  }

  function readWsOpen() {
    const raw = uiPrefs().wsOpen;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
  }

  let wsOpen = readWsOpen();

  function persistWsOpen() {
    patchPrefs({ wsOpen });
  }

  function setWorkspaceOpen(id, open) {
    if (!id) return;
    wsOpen[id] = Boolean(open);
    persistWsOpen();
    renderSidebar();
  }

  function expandableWorkspaceIds() {
    const list = listedChats();
    const seen = new Set();
    const ids = [];
    list.forEach((chat) => {
      const rootId = isWorkspaceRoot(chat) ? chat.id : chatParentId(chat);
      if (!rootId || seen.has(rootId)) return;
      seen.add(rootId);
      if (listedWorkspaceKids(rootId, list).length) ids.push(rootId);
    });
    return ids;
  }

  function setAllWorkspacesOpen(open) {
    const next = Boolean(open);
    expandableWorkspaceIds().forEach((id) => {
      wsOpen[id] = next;
    });
    persistWsOpen();
    renderSidebar();
  }

  function workspaceExpanded(id) {
    const q = String((searchEl && searchEl.value) || "").trim();
    if (q) return true;
    if (Object.prototype.hasOwnProperty.call(wsOpen, id)) return wsOpen[id] === true;
    return true;
  }

  function workspaceDisplayTitle(root) {
    const raw = String((root && root.title) || "").trim();
    if (raw && !isPlaceholderTitle(raw)) return raw;
    const kids = nestedChats(root && root.id)
      .filter((item) => hasUserTurn(item) || item.pinned)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const fromChild = String((kids[0] && kids[0].title) || "").trim();
    if (fromChild && !isPlaceholderTitle(fromChild)) return fromChild;
    return "New workspace";
  }

  function listedWorkspaceKids(rootId, listed) {
    const pool = Array.isArray(listed) && listed.length ? listed : store.chats;
    return pool
      .filter((chat) => chatParentId(chat) === rootId)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function listedWorkspaceRows() {
    const list = listedChats();
    const byId = new Map(store.chats.map((chat) => [chat.id, chat]));
    const roots = [];
    const seen = new Set();
    list.forEach((chat) => {
      const rootId = chatParentId(chat) || chat.id;
      if (seen.has(rootId)) return;
      seen.add(rootId);
      const root = byId.get(rootId);
      if (root && isWorkspaceRoot(root)) roots.push(root);
    });
    roots.sort((a, b) => {
      const pin = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pin) return pin;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    const rows = [];
    roots.forEach((root) => {
      const kids = listedWorkspaceKids(root.id, list);
      const showKids = kids.length > 0 && workspaceExpanded(root.id);
      rows.push({ chat: root, kind: "root", kids: kids.length, showKids });
      if (showKids) {
        kids.forEach((child) => rows.push({ chat: child, kind: "child", kids: 0, showKids: false }));
      }
    });
    return rows;
  }

  function navTimeLabel(ts) {
    const n = Number(ts) || 0;
    if (!n) return "";
    const delta = Date.now() - n;
    if (delta < 60_000) return "now";
    if (delta < 3_600_000) return `${Math.max(1, Math.floor(delta / 60_000))}m`;
    if (delta < 86_400_000) return `${Math.max(1, Math.floor(delta / 3_600_000))}h`;
    if (delta < 14 * 86_400_000) return `${Math.max(1, Math.floor(delta / 86_400_000))}d`;
    try {
      return new Date(n).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch {
      return "";
    }
  }

  function navRowMeta(item, kind) {
    if (inFlight && item.id === flightChatId) return "live";
    if (kind === "root") return "";
    return navTimeLabel(item.updatedAt);
  }

  function navRowTools(kind, pinned) {
    const thread = kind === "root"
      ? `<button type="button" class="btn ghost chat-icon" data-nav="thread" aria-label="New chat in this workspace" title="New chat">${FILES_NEW_SVG}</button>`
      : "";
    const pinLabel = kind === "root"
      ? (pinned ? "Unpin workspace" : "Pin workspace")
      : (pinned ? "Unpin" : "Pin");
    const pin = kind !== "child"
      ? `<button type="button" class="btn ghost chat-icon" data-nav="pin" aria-label="${pinLabel}" title="${pinLabel}">${NAV_STAR_SVG}</button>`
      : "";
    const delLabel = kind === "root" ? "Delete workspace" : "Delete chat";
    return `<span class="chat-nav-tools">`
      + thread
      + pin
      + `<button type="button" class="btn ghost chat-icon" data-nav="rename" aria-label="Rename" title="Rename">${NAV_RENAME_SVG}</button>`
      + `<button type="button" class="btn ghost chat-icon danger" data-nav="delete" aria-label="${delLabel}" title="${delLabel}">${NAV_CLOSE_SVG}</button>`
      + `</span>`;
  }

  function navRowHtml(item, kind, kidCount) {
    const canExpand = kind === "root" && kidCount > 0;
    const expanded = canExpand && workspaceExpanded(item.id);
    let twist = "";
    if (kind === "root") {
      twist = canExpand
        ? `<button type="button" class="chat-nav-twist${expanded ? " is-open" : ""}" data-nav="twist" aria-label="${expanded ? "Collapse workspace" : "Expand workspace"}"></button>`
        : `<span class="chat-nav-twist is-empty" aria-hidden="true"></span>`;
    }
    const fallback = kind === "root" ? "New workspace" : "New chat";
    const title = kind === "root" ? workspaceDisplayTitle(item) : (item.title || fallback);
    const pin = kind !== "child" && item.pinned
      ? `<span class="chat-nav-pin" title="Pinned">${NAV_STAR_SVG}</span>`
      : "";
    const when = navRowMeta(item, kind);
    return twist
      + `<span class="chat-nav-title">${TabbyUI.escapeHtml(title)}</span>`
      + pin
      + (when ? `<span class="chat-nav-when">${TabbyUI.escapeHtml(when)}</span>` : "")
      + navRowTools(kind, item.pinned);
  }

  function navRowEl(row, active) {
    const item = row.chat;
    const isRoot = row.kind === "root";
    const current = isRoot && Boolean(active) && chatParentId(active) === item.id;
    const selected = item.id === store.activeId && !isRoot;
    const canExpand = isRoot && row.kids > 0;
    const expanded = canExpand && workspaceExpanded(item.id);
    const btn = document.createElement("div");
    btn.className = "chat-nav"
      + (selected ? " is-active" : "")
      + (current ? " is-current" : "")
      + (row.kind !== "child" && item.pinned ? " is-pinned" : "")
      + (inFlight && item.id === flightChatId ? " is-busy" : "")
      + (row.kind === "child" ? " is-child" : "")
      + (isRoot ? " is-workspace" : "")
      + (canExpand ? " is-branch" : "")
      + (expanded ? " is-open" : "");
    btn.dataset.id = item.id;
    btn.setAttribute("role", "button");
    btn.tabIndex = 0;
    if (activeMode() === "chat") btn.draggable = true;
    if (row.kind === "root") {
      btn.setAttribute("aria-expanded", canExpand ? (expanded ? "true" : "false") : "false");
    }
    btn.innerHTML = navRowHtml(item, row.kind, row.kids || 0);
    return btn;
  }

  function openWorkspaceNav(id) {
    const kids = listedWorkspaceKids(id, listedChats());
    if (kids.length) {
      if (!workspaceExpanded(id)) expandWorkspace(id);
      const current = activeChat();
      if (current && !isWorkspaceRoot(current) && workspaceId(current) === id) {
        renderSidebar();
        return;
      }
      loadChat(kids[0].id);
      return;
    }
    startNestedChat(id);
  }

  /* ── Semantic search via embeddings ── */

  function cosineSim(a, b) {
    let dot = 0, magA = 0, magB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      magA += a[i] * a[i];
      magB += b[i] * b[i];
    }
    return dot / (Math.sqrt(magA) * Math.sqrt(magB) + 1e-8);
  }

  function embeddingV1Base() {
    const ui = TabbyUI.base();
    return ui.endsWith("/ui") ? ui.slice(0, -3) : "/v1";
  }

  function chatEmbeddingText(chat) {
    const title = String(chat.title || "").trim();
    const first = (chat.messages || []).find(
      (item) => item.role === "user" && String(item.content || "").trim()
    );
    const body = first ? String(first.content || "").replace(/\s+/g, " ").trim().slice(0, 200) : "";
    return (title + " " + body).trim();
  }

  function embCacheKey(chatId) {
    return "tabby-chat-emb-" + chatId;
  }

  function getCachedEmbedding(chatId) {
    try {
      const raw = sessionStorage.getItem(embCacheKey(chatId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.vec)) return parsed;
      return null;
    } catch { return null; }
  }

  function setCachedEmbedding(chatId, title, vec) {
    try {
      sessionStorage.setItem(embCacheKey(chatId), JSON.stringify({ title, vec }));
    } catch { /* quota */ }
  }

  function clearCachedEmbedding(chatId) {
    try { sessionStorage.removeItem(embCacheKey(chatId)); } catch { /* */ }
  }

  async function fetchEmbeddings(texts) {
    const base = embeddingV1Base();
    const response = await fetch(base + "/embeddings", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ model: "qwen3-embedding", input: texts }),
    });
    if (!response.ok) {
      const msg = await response.text().catch(() => "");
      throw new Error(msg || "Embeddings request failed (" + response.status + ")");
    }
    const data = await response.json();
    return (data.data || []).sort((a, b) => a.index - b.index).map((item) => item.embedding);
  }

  async function ensureChatEmbeddings(chats, onProgress) {
    const need = [];
    chats.forEach((chat) => {
      const cached = getCachedEmbedding(chat.id);
      const title = String(chat.title || "").trim();
      if (cached && cached.title === title) return;
      need.push(chat);
    });
    if (!need.length) return;
    const BATCH = 20;
    let done = 0;
    for (let i = 0; i < need.length; i += BATCH) {
      const batch = need.slice(i, i + BATCH);
      const texts = batch.map(chatEmbeddingText);
      const vecs = await fetchEmbeddings(texts);
      batch.forEach((chat, idx) => {
        if (vecs[idx]) setCachedEmbedding(chat.id, String(chat.title || "").trim(), vecs[idx]);
      });
      done += batch.length;
      if (onProgress) onProgress(done, need.length);
    }
  }

  function setSemanticStatus(text, busy) {
    if (!semanticStatusEl) return;
    if (!text) { semanticStatusEl.hidden = true; return; }
    semanticStatusEl.hidden = false;
    semanticStatusEl.textContent = text;
    semanticStatusEl.classList.toggle("is-busy", Boolean(busy));
  }

  async function runSemanticSearch(query) {
    if (!query.trim()) { semanticResults = null; renderSidebar(); return; }
    semanticEmbedding = true;
    const allChats = store.chats.filter((chat) => chatMode(chat) === activeMode() && chatIsKept(chat, store.chats));
    setSemanticStatus("Embedding chats…", true);
    try {
      await ensureChatEmbeddings(allChats, (done, total) => {
        setSemanticStatus(`Embedding chats… ${done}/${total}`, true);
      });
    } catch (err) {
      semanticMode = false;
      semanticResults = null;
      semanticEmbedding = false;
      updateSearchModeUI();
      setSemanticStatus("Embeddings unavailable — using text search", false);
      setTimeout(() => setSemanticStatus("", false), 4000);
      renderSidebar();
      return;
    }
    setSemanticStatus("Searching…", true);
    let queryVec;
    try {
      const vecs = await fetchEmbeddings([query]);
      queryVec = vecs[0];
    } catch (err) {
      semanticMode = false;
      semanticResults = null;
      semanticEmbedding = false;
      updateSearchModeUI();
      setSemanticStatus("Embeddings unavailable — using text search", false);
      setTimeout(() => setSemanticStatus("", false), 4000);
      renderSidebar();
      return;
    }
    const scored = [];
    allChats.forEach((chat) => {
      const cached = getCachedEmbedding(chat.id);
      if (!cached || !cached.vec) return;
      const sim = cosineSim(queryVec, cached.vec);
      scored.push({ chat, score: sim });
    });
    scored.sort((a, b) => b.score - a.score);
    semanticResults = scored.filter((r) => r.score > 0.1).slice(0, 30);
    semanticEmbedding = false;
    setSemanticStatus("", false);
    renderSidebar();
  }

  function updateSearchModeUI() {
    if (!searchModeToggle) return;
    const textIcon = searchModeToggle.querySelector(".is-text");
    const semIcon = searchModeToggle.querySelector(".is-semantic");
    if (textIcon) textIcon.hidden = semanticMode;
    if (semIcon) semIcon.hidden = !semanticMode;
    searchModeToggle.title = semanticMode ? "Semantic search" : "Text search";
    searchModeToggle.setAttribute("aria-label", semanticMode ? "Switch to text search" : "Switch to semantic search");
    searchModeToggle.classList.toggle("is-semantic-active", semanticMode);
    if (searchEl) searchEl.placeholder = semanticMode ? "Semantic search (Enter to search)" : "Search chats";
  }

  function invalidateChatEmbedding(chatId) {
    clearCachedEmbedding(chatId);
  }

  /* ── End semantic search ── */

  function renderSidebar() {
    if (!navList) return;
    const code = activeMode() === "code";
    if (code) {
      const rows = listedWorkspaceRows();
      if (!rows.length) {
        const hasQuery = searchEl && searchEl.value.trim();
        navList.innerHTML = hasQuery
          ? '<div class="chat-nav-empty">No workspaces match.</div>'
          : '<div class="empty-state"><div class="empty-state-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h4l2 2H18.5A1.5 1.5 0 0 1 20 9.5v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5v-9Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg></div><h3>No workspaces yet</h3><p>Start typing below to begin.</p></div>';
        return;
      }
      const active = activeChat();
      const frag = document.createDocumentFragment();
      let group = null;
      rows.forEach((row) => {
        const btn = navRowEl(row, active);
        if (row.kind === "root") {
          group = document.createElement("div");
          group.className = "chat-nav-group"
            + (row.showKids ? " is-open" : "")
            + (row.kids > 0 ? " is-branch" : "")
            + (active && chatParentId(active) === row.chat.id ? " is-current" : "");
          group.dataset.id = row.chat.id;
          group.setAttribute("role", "group");
          group.setAttribute("aria-label", workspaceDisplayTitle(row.chat));
          group.appendChild(btn);
          frag.appendChild(group);
          return;
        }
        if (row.kind === "child" && group) {
          group.appendChild(btn);
          return;
        }
        group = null;
        frag.appendChild(btn);
      });
      navList.replaceChildren(frag);
      return;
    }
    if (semanticMode && semanticResults) {
      if (!semanticResults.length) {
        navList.innerHTML = '<div class="chat-nav-empty">No semantic matches.</div>';
        return;
      }
      const active = activeChat();
      const frag = document.createDocumentFragment();
      semanticResults.forEach((result) => {
        const el = navRowEl({ chat: result.chat, kind: "flat", kids: 0, showKids: false }, active);
        const when = el.querySelector(".chat-nav-when");
        if (when) when.remove();
        const badge = document.createElement("span");
        badge.className = "chat-nav-when semantic-score";
        badge.textContent = Math.round(result.score * 100) + "%";
        el.appendChild(badge);
        frag.appendChild(el);
      });
      navList.replaceChildren(frag);
      return;
    }
    const chats = listedChats();
    if (!chats.length && !knownFolders().length) {
      const hasQuery = searchEl && searchEl.value.trim();
      navList.innerHTML = hasQuery
        ? '<div class="chat-nav-empty">No chats match.</div>'
        : '<div class="empty-state"><div class="empty-state-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7A2.5 2.5 0 0 1 16.5 16H10l-4.2 3.2A.6.6 0 0 1 5 18.7V6.5Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg></div><h3>No chats yet</h3><p>Start typing below to begin.</p></div>';
      return;
    }
    const active = activeChat();
    const frag = document.createDocumentFragment();
    const pinned = chats.filter((chat) => chat.pinned);
    const rest = chats.filter((chat) => !chat.pinned);
    pinned.forEach((chat) => frag.appendChild(navRowEl({ chat, kind: "flat", kids: 0, showKids: false }, active)));
    knownFolders().forEach((name) => {
      const kids = rest.filter((chat) => chatFolderName(chat) === name);
      if (!kids.length && !extraFolders.includes(name)) return;
      const group = document.createElement("div");
      const open = folderExpanded(name);
      group.className = "chat-nav-group chat-nav-folder" + (open ? " is-open" : "");
      group.dataset.folder = name;
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", name);
      const head = document.createElement("button");
      head.type = "button";
      head.className = "chat-nav-folder-head";
      head.dataset.nav = "folder-twist";
      head.setAttribute("aria-expanded", open ? "true" : "false");
      head.textContent = name;
      group.appendChild(head);
      kids.forEach((chat) => group.appendChild(navRowEl({ chat, kind: "flat", kids: 0, showKids: false }, active)));
      frag.appendChild(group);
    });
    rest.filter((chat) => !chatFolderName(chat)).forEach((chat) => {
      frag.appendChild(navRowEl({ chat, kind: "flat", kids: 0, showKids: false }, active));
    });
    navList.replaceChildren(frag);
  }

  function paintEmpty() {
    if (!emptyEl) return;
    const empty = !messages.some((item) => (
      item.role === "assistant" || (userTurnHasContent(item) && !isHiddenUserTurn(item))
    ));
    emptyEl.hidden = !empty;
    if (logWrap) logWrap.classList.toggle("is-empty", empty);
    if (!empty) return;
    const code = activeMode() === "code";
    const title = emptyEl.querySelector("#chat-empty-title");
    const copy = emptyEl.querySelector("#chat-empty-copy");
    const suggests = emptyEl.querySelector("#chat-suggests");
    if (title) title.textContent = code ? "Code mode" : "Console chat";
    if (copy) {
      copy.textContent = code
        ? "A workspace is a project folder. Chats under it share those files. Agent edits files, Ask answers without changing them, and Plan writes a design you Build. Or create files in the Files pane."
        : "Talk to the loaded model. Slash commands switch models and start pictures. Attach files for this chat only. Pasted images stay on this host.";
    }
    if (suggests) {
      suggests.innerHTML = code
        ? '<button type="button" data-suggest="Create a simple landing page with a logo and a header photo">Landing page</button>' +
          '<button type="button" data-suggest="qwen-image: a logo that says Cafe">Cafe logo</button>' +
          '<button type="button" data-suggest="Write a small HTML/CSS/JS todo app">Todo app</button>'
        : '<button type="button" data-suggest="help">Usage guide</button>' +
          '<button type="button" data-suggest="list models">List models</button>' +
          '<button type="button" data-suggest="What model is loaded?">What\'s loaded?</button>' +
          '<button type="button" data-suggest="generate an image of a harbor at dusk">Harbor at dusk</button>';
    }
  }

  function dropWorkspace(chatId) {
    if (!chatId) return Promise.resolve();
    forgetTabs(chatId);
    return TabbyUI.api(`workspace/${encodeURIComponent(chatId)}`, { method: "DELETE" }).catch(() => {});
  }

  function tabsAreDirty(tabs) {
    return (tabs || []).some((tab) => tab && tab.dirty);
  }

  function anyDirtyTabs() {
    if (tabsAreDirty(openTabs)) return true;
    return Object.keys(tabsByChat).some((id) => tabsAreDirty(tabsByChat[id] && tabsByChat[id].openTabs));
  }

  function cloneTab(tab) {
    if (!tab) return tab;
    const copy = { ...tab, loading: false };
    if (tab.cropBox) copy.cropBox = { ...tab.cropBox };
    if (Array.isArray(tab.punchSeeds)) copy.punchSeeds = tab.punchSeeds.map((seed) => ({ ...seed }));
    if (Array.isArray(tab.punchBoxes)) copy.punchBoxes = tab.punchBoxes.map((box) => ({ ...box }));
    if (tab.resizeNatural) copy.resizeNatural = { ...tab.resizeNatural };
    if (Array.isArray(tab.caret)) copy.caret = tab.caret.slice();
    if (Array.isArray(tab.diff)) copy.diff = tab.diff.slice();
    return copy;
  }

  function cloneOpenTabs(tabs) {
    return (tabs || []).map((tab) => cloneTab(tab));
  }

  function cloneListingRows(rows) {
    return (rows || []).map((row) => (row && typeof row === "object" ? { ...row } : row));
  }

  function stashCurrentTabs() {
    stashEditor();
    if (!tabsChat) return;
    tabsByChat[tabsChat] = {
      openTabs: cloneOpenTabs(openTabs),
      activeTab,
      browserTabs: browserTabs.map((tab) => ({
        id: tab.id,
        path: tab.path,
        title: tab.title,
        url: tab.url,
      })),
      activeBrowserTab,
    };
    changesByChat[tabsChat] = filesChanged.slice();
    rememberCurrentListing(tabsChat);
  }

  function rememberCurrentListing(chatId) {
    if (!chatId) return;
    listingByChat[chatId] = {
      files: cloneListingRows(filesListing),
      selected: filesSelected,
      entry: filesEntry,
      focusDir: filesFocusDir,
      openFolders: Array.from(filesOpenFolders),
    };
  }

  function reloadRestoredFileTabs() {
    openTabs.forEach((tab) => {
      if (!tab || isPreviewTab(tab) || isHistoryTab(tab) || tab.dirty) return;
      if (tab.kind === "image") return;
      tab.state = "loading";
      tab.loading = false;
      tab.rev = 0;
      tab.text = "";
      tab.original = "";
    });
  }

  function restoreTabsFor(chatId) {
    const saved = chatId ? tabsByChat[chatId] : null;
    if (!saved) {
      resetTabs();
      return;
    }
    openTabs = cloneOpenTabs(saved.openTabs);
    activeTab = saved.activeTab && openTabs.some((tab) => tab.path === saved.activeTab)
      ? saved.activeTab
      : "";
    restoreBrowserTabList(saved.browserTabs, saved.activeBrowserTab);
    reloadRestoredFileTabs();
    if (editorPane) editorPane.dataset.key = "";
  }

  function forgetTabs(chatId) {
    if (!chatId) return;
    delete tabsByChat[chatId];
    delete changesByChat[chatId];
    delete listingByChat[chatId];
    if (tabsChat === chatId) {
      resetTabs();
      tabsChat = "";
    }
  }

  function switchWorkspaceTabs(chatId) {
    if (tabsChat === chatId) return;
    stashCurrentTabs();
    if (window.TabbyMonaco) window.TabbyMonaco.dispose();
    if (editorPane) editorPane.dataset.key = "";
    previewRoot = "";
    if (tabsChat) flushDrafts();
    tabsChat = chatId || "";
    restoreTabsFor(tabsChat);
    resetFilesTreeState();
    draftsChat = "";
    const savedListing = chatId && listingByChat[chatId];
    if (savedListing) {
      filesListing = cloneListingRows(savedListing.files);
      filesSelected = savedListing.selected || "";
      filesEntry = savedListing.entry || "";
      filesFocusDir = savedListing.focusDir || "";
      filesOpenFolders = new Set(savedListing.openFolders || []);
    } else {
      filesListing = [];
      filesSelected = "";
      filesEntry = "";
      filesFocusDir = "";
    }
    filesChanged = (chatId && changesByChat[chatId] ? changesByChat[chatId] : []).slice();
    gitStatus = null;
    gitLogRows = [];
    gitBusy = false;
    gitAction = "";
    gitPaintSig = "";
    gitToolSig = "";
    gitFocusMessage = false;
    gitRefreshAgain = false;
    if (gitRefreshTimer) {
      clearTimeout(gitRefreshTimer);
      gitRefreshTimer = 0;
    }
    paintFiles();
    paintFilesChanges();
    closeTerm();
    previewOpen = Boolean(findTab(PREVIEW_TAB));
    if (previewPane) previewPane.hidden = !previewOpen;
    if (filesPreviewBtn) filesPreviewBtn.classList.toggle("is-on", previewOpen);
    paintBrowserChrome();
    if (previewOpen) ensurePreviewLoaded();
    if (window.TabbyLsp) window.TabbyLsp.reset();
  }

  function warnDirtyUnload(event) {
    persist();
    rememberCompose();
    flushDrafts(true);
    if (!anyDirtyTabs()) return;
    event.preventDefault();
    event.returnValue = "";
  }

  function fileUrl(chatId, path) {
    return TabbyUI.path(`workspace/${encodeURIComponent(chatId)}/file?path=${encodeURIComponent(path)}`);
  }

  function fileSuffix(path) {
    const name = String(path || "").split("/").pop() || "";
    const at = name.lastIndexOf(".");
    return at >= 0 ? name.slice(at).toLowerCase() : "";
  }

  function fileDir(path) {
    const text = String(path || "");
    const slash = text.lastIndexOf("/");
    return slash >= 0 ? text.slice(0, slash) : "";
  }

  function fileBase(path) {
    const text = String(path || "");
    const slash = text.lastIndexOf("/");
    return slash >= 0 ? text.slice(slash + 1) : text;
  }

  function folderAncestors(path) {
    const parts = String(path || "").split("/").filter(Boolean);
    const dirs = [];
    for (let i = 1; i < parts.length; i += 1) {
      dirs.push(parts.slice(0, i).join("/"));
    }
    return dirs;
  }

  function resetFilesTreeState() {
    filesOpenFolders.clear();
    filesSeenPaths = new Set();
    filesRevealed = "";
    filesFocusDir = "";
    filesTreeReady = false;
  }

  function buildFilesTree(rows) {
    const root = { name: "", path: "", kind: "dir", children: [] };
    const dirs = new Map([["", root]]);

    function ensureDir(path) {
      if (dirs.has(path)) return dirs.get(path);
      const parent = ensureDir(fileDir(path));
      const node = { name: fileBase(path), path, kind: "dir", children: [] };
      parent.children.push(node);
      dirs.set(path, node);
      return node;
    }

    rows.forEach((row) => {
      const path = String(row.path || "").replace(/\\/g, "/").replace(/^\/+/, "");
      if (!path) return;
      if (row.kind === "dir") {
        ensureDir(path);
        return;
      }
      ensureDir(fileDir(path)).children.push({
        name: fileBase(path),
        path,
        kind: "file",
        row,
      });
    });

    function sortNode(node) {
      node.children.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
      });
      node.children.forEach((child) => {
        if (child.kind === "dir") sortNode(child);
      });
    }
    sortNode(root);
    return root;
  }

  function syncTreeFolders(rows) {
    const paths = rows.map((row) => String(row.path || ""));
    filesSeenPaths = new Set(paths);
    const live = new Set();
    rows.forEach((row) => {
      const path = String(row.path || "");
      if (!path) return;
      if (row.kind === "dir") live.add(path);
      folderAncestors(path).forEach((dir) => live.add(dir));
    });
    [...filesOpenFolders].forEach((dir) => {
      if (!live.has(dir)) filesOpenFolders.delete(dir);
    });
    if (filesFocusDir && !live.has(filesFocusDir)) filesFocusDir = "";
  }

  function revealSelectedIfNeeded() {
    if (!filesTreeReady) {
      filesRevealed = filesSelected;
      filesTreeReady = true;
      return;
    }
    if (!filesSelected || filesSelected === filesRevealed) return;
    filesRevealed = filesSelected;
    folderAncestors(filesSelected).forEach((dir) => filesOpenFolders.add(dir));
  }

  function toggleFolder(path) {
    if (!path) return;
    if (filesOpenFolders.has(path)) filesOpenFolders.delete(path);
    else filesOpenFolders.add(path);
    paintFilesTree();
  }

  function expandAllFolders() {
    filesListing.forEach((row) => {
      const path = String(row.path || "");
      if (row.kind === "dir" && path) filesOpenFolders.add(path);
      folderAncestors(path).forEach((dir) => filesOpenFolders.add(dir));
    });
    paintFilesTree();
  }

  function collapseAllFolders() {
    filesOpenFolders.clear();
    filesRevealed = "";
    paintFilesTree();
  }

  function isPendingFile(path) {
    return pendingFiles.some((file) => file.path === path);
  }

  function listingFromData(data, fallback) {
    const live = Array.isArray(data && data.files) ? data.files : fallback || [];
    const deleted = Array.isArray(data && data.deleted)
      ? data.deleted.map((row) => ({ ...row, missing: true, kind: row.kind || "text" }))
      : [];
    return live.concat(deleted);
  }

  function applyListing(data, chatId) {
    if (chatId && chatId !== activeWorkspaceId()) return false;
    const prev = filesListing;
    filesListing = listingFromData(data, filesListing);
    filesEntry = typeof data.entry === "string" ? data.entry : filesEntry;
    noteNewListingFiles(prev, filesListing);
    paintFiles();
    return true;
  }

  function selectedRow() {
    return filesListing.find((row) => row.path === filesSelected) || null;
  }

  function paintSectionCount(el, count) {
    if (!el) return;
    el.textContent = count ? String(count) : "";
  }

  function paintChangesPane() {
    if (filesChangesPane) filesChangesPane.classList.toggle("is-collapsed", !changesOpen);
    if (filesChangesToggle) filesChangesToggle.setAttribute("aria-expanded", changesOpen ? "true" : "false");
    paintSectionCount(filesChangesCountEl, changeRows().length);
  }

  function paintHistoryPane() {
    if (filesHistoryPane) filesHistoryPane.classList.toggle("is-collapsed", !historyOpen);
    if (filesHistoryToggle) {
      filesHistoryToggle.setAttribute("aria-expanded", historyOpen ? "true" : "false");
    }
    const n = filesSelected && filesHistoryPath === filesSelected ? filesHistory.length : 0;
    paintSectionCount(filesHistoryCountEl, n);
  }

  function gitDirtyCount() {
    const files = gitStatus && Array.isArray(gitStatus.files) ? gitStatus.files : [];
    return files.length;
  }

  function paintGitPane() {
    if (filesGitPane) filesGitPane.classList.toggle("is-collapsed", !gitOpen);
    if (filesGitToggle) filesGitToggle.setAttribute("aria-expanded", gitOpen ? "true" : "false");
    paintSectionCount(filesGitCountEl, gitDirtyCount());
    paintGitToolbar();
  }

  function setChangesOpen(open) {
    changesOpen = Boolean(open);
    persistLayout();
    paintChangesPane();
  }

  function setHistoryOpen(open) {
    historyOpen = Boolean(open);
    persistLayout();
    paintHistoryPane();
  }

  function setGitOpen(open) {
    gitOpen = Boolean(open);
    persistLayout();
    paintGitPane();
    if (gitOpen) refreshGit();
  }

  function paintFilesHead() {
    paintFilesToggle();
    paintHistoryPane();
    paintChangesPane();
    paintGitPane();
    const fileRows = filesListing.filter((row) => row.kind !== "dir" && !row.missing);
    const total = fileRows.reduce((sum, row) => sum + (Number(row.size) || 0), 0);
    if (filesCountEl) {
      filesCountEl.textContent = fileRows.length
        ? `${fileRows.length} · ${TabbyUI.formatBytes(total)}`
        : "";
    }
    const liveRows = filesListing.filter((row) => !row.missing);
    if (filesZipBtn) filesZipBtn.disabled = !liveRows.length;
    if (filesClearBtn) filesClearBtn.disabled = !liveRows.length;
    if (filesSiteBtn) {
      filesSiteBtn.disabled = !filesEntry;
      const row = selectedRow();
      const target = row && row.page ? row.path : filesEntry;
      filesSiteBtn.setAttribute(
        "aria-label",
        target ? `Open ${target}` : "No page yet"
      );
    }
    if (filesPreviewBtn) {
      const tab = activeTabRow();
      const md = Boolean(tab && /\.md$/i.test(tab.path || ""));
      filesPreviewBtn.disabled = !filesEntry && !md && !previewOpen;
      filesPreviewBtn.classList.toggle("is-on", previewOpen);
    }
    if (filesTermBtn) filesTermBtn.classList.toggle("is-on", termOpen);
    paintActivityBar();
  }

  /* --- Activity-bar panel switching --- */

  var ACTIVITY_TITLES = { explorer: "Files", search: "Search", git: "Git", changes: "Changes" };

  function setActivityPanel(panel) {
    if (panel === activityPanel) return;
    activityPanel = panel;
    paintActivityBar();
  }

  function paintActivityBar() {
    if (!activityBar) return;
    activityBar.querySelectorAll(".code-activity-btn").forEach(function (btn) {
      var on = btn.dataset.activity === activityPanel;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
    var panels = activityContent
      ? activityContent.querySelectorAll(".code-activity-panel")
      : [];
    panels.forEach(function (p) {
      p.hidden = p.id !== "activity-panel-" + activityPanel;
    });
    if (filesHeadTitle) filesHeadTitle.textContent = ACTIVITY_TITLES[activityPanel] || "Files";
    // Show explorer-specific actions only in explorer panel
    if (activityExplorerActions) activityExplorerActions.hidden = activityPanel !== "explorer";
    // Count badge: only in explorer
    if (filesCountEl) filesCountEl.hidden = activityPanel !== "explorer";
    // More menu: show in explorer, hide in others
    var moreWrap = filesPane && filesPane.querySelector(".chat-files-more");
    if (moreWrap) moreWrap.hidden = activityPanel !== "explorer";
    // When switching to git, expand it and refresh
    if (activityPanel === "git") {
      gitOpen = true;
      paintGitPane();
      refreshGit();
    }
    if (activityPanel === "changes") {
      changesOpen = true;
      paintChangesPane();
    }
  }

  /* --- Activity bar: Search panel --- */

  async function runActivitySearch() {
    if (!codeSearchInput) return;
    var pattern = codeSearchInput.value;
    if (!pattern) {
      activitySearchHits = [];
      activitySearchIndex = -1;
      if (codeSearchCountEl) codeSearchCountEl.textContent = "";
      if (codeSearchResults) codeSearchResults.innerHTML = "";
      return;
    }
    try {
      var data = await TabbyUI.api("workspace/" + encodeURIComponent(activeWorkspaceId()) + "/grep", {
        method: "POST",
        body: { pattern: pattern, literal: true },
      });
      activitySearchHits = data.hits || [];
      activitySearchIndex = activitySearchHits.length ? 0 : -1;
      if (codeSearchCountEl) {
        codeSearchCountEl.textContent = activitySearchHits.length
          ? activitySearchHits.length + " result" + (activitySearchHits.length === 1 ? "" : "s")
          : "No results";
      }
      paintActivitySearchResults();
    } catch (err) {
      if (codeSearchCountEl) codeSearchCountEl.textContent = "Error";
      if (codeSearchResults) codeSearchResults.innerHTML = "";
    }
  }

  function paintActivitySearchResults() {
    if (!codeSearchResults) return;
    if (!activitySearchHits.length) {
      codeSearchResults.innerHTML = '<p class="muted chat-files-empty">No matches.</p>';
      return;
    }
    // Group by file
    var groups = Object.create(null);
    var order = [];
    activitySearchHits.forEach(function (hit) {
      if (!groups[hit.path]) {
        groups[hit.path] = [];
        order.push(hit.path);
      }
      groups[hit.path].push(hit);
    });
    var frag = document.createDocumentFragment();
    order.forEach(function (path) {
      var fileRow = document.createElement("div");
      fileRow.className = "code-search-file";
      var fileLabel = document.createElement("button");
      fileLabel.type = "button";
      fileLabel.className = "code-search-file-name";
      fileLabel.textContent = path;
      fileLabel.dataset.searchPath = path;
      fileRow.appendChild(fileLabel);
      groups[path].forEach(function (hit) {
        var hitRow = document.createElement("button");
        hitRow.type = "button";
        hitRow.className = "code-search-hit";
        hitRow.dataset.searchPath = hit.path;
        hitRow.dataset.searchLine = String(hit.line);
        var lineNum = document.createElement("span");
        lineNum.className = "code-search-line";
        lineNum.textContent = String(hit.line);
        var lineText = document.createElement("span");
        lineText.className = "code-search-text";
        lineText.textContent = hit.text;
        hitRow.appendChild(lineNum);
        hitRow.appendChild(lineText);
        fileRow.appendChild(hitRow);
      });
      frag.appendChild(fileRow);
    });
    codeSearchResults.innerHTML = "";
    codeSearchResults.appendChild(frag);
  }

  function paintFilesTree() {
    if (!filesTree) return;
    if (!filesListing.length) {
      if (filesTree.querySelector(".empty-state")) return;
      filesOpenFolders.clear();
      filesSeenPaths = new Set();
      filesRevealed = "";
      filesTreeReady = false;
      filesTree.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-state-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h4l2 2H18.5A1.5 1.5 0 0 1 20 9.5v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5v-9Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg></div>' +
          '<h3>Empty workspace</h3>' +
          '<p>Pick a template or start from scratch.</p>' +
          '<div class="template-grid">' +
            '<button type="button" class="template-card" data-template="blank">' +
              '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h8l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M14 4v4h4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>' +
              'Blank' +
            '</button>' +
            '<button type="button" class="template-card" data-template="website">' +
              '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M3 9h18" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="6" cy="6.5" r=".8" fill="currentColor"/><circle cx="8.5" cy="6.5" r=".8" fill="currentColor"/><circle cx="11" cy="6.5" r=".8" fill="currentColor"/></svg>' +
              'Website' +
            '</button>' +
            '<button type="button" class="template-card" data-template="python">' +
              '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c-1.7 0-3 .5-3.8 1.2C7.4 4 7 5 7 6v2h5v1H6.5C5 9 3 10.2 3 13c0 2.8 1.5 4 3.5 4H9v-2.5C9 13 10.2 12 12 12h4c1.3 0 2-1 2-2V6c0-1.3-1-2.5-2.5-3C14.5 2.3 13.3 2 12 2Zm-1.5 2a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z" fill="currentColor"/><path d="M12 22c1.7 0 3-.5 3.8-1.2.8-.8 1.2-1.8 1.2-2.8v-2h-5v-1h5.5c1.5 0 3.5-1.2 3.5-4 0-2.8-1.5-4-3.5-4H15v2.5c0 1.5-1.2 2.5-3 2.5H8c-1.3 0-2 1-2 2v4c0 1.3 1 2.5 2.5 3 1 .7 2.2 1 3.5 1Zm1.5-2a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z" fill="currentColor"/></svg>' +
              'Python' +
            '</button>' +
            '<button type="button" class="template-card" data-template="node">' +
              '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l8.5 5v10L12 22l-8.5-5V7L12 2Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M12 22V12m0 0l8.5-5M12 12L3.5 7" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>' +
              'Node.js' +
            '</button>' +
          '</div>' +
          '<div class="empty-state-actions">' +
            '<button type="button" class="btn" data-empty="upload">Upload files</button>' +
            '<button type="button" class="btn" data-empty="clone">Clone repo</button>' +
          '</div>' +
        '</div>';
      filesTree.querySelector('[data-empty="upload"]').addEventListener("click", function () { if (filesUploadBtn) filesUploadBtn.click(); });
      filesTree.querySelector('[data-empty="clone"]').addEventListener("click", function () { cloneGitRepo(); });
      filesTree.querySelectorAll("[data-template]").forEach(function (card) {
        card.addEventListener("click", function () { applyWorkspaceTemplate(card.dataset.template); });
      });
      return;
    }
    syncTreeFolders(filesListing);
    revealSelectedIfNeeded();
    const needle = String(filesFilter || "").trim().toLowerCase();
    const frag = document.createDocumentFragment();
    const walk = (nodes, depth) => {
      nodes.forEach((node) => {
        if (needle) {
          const hay = `${node.path || ""} ${node.name || ""}`.toLowerCase();
          const childHit = node.kind === "dir" && node.children && node.children.some(function hit(child) {
            if (`${child.path || ""} ${child.name || ""}`.toLowerCase().includes(needle)) return true;
            return Boolean(child.children && child.children.some(hit));
          });
          if (!hay.includes(needle) && !childHit) return;
        }
        const isDir = node.kind === "dir";
        const expanded = isDir && (filesOpenFolders.has(node.path) || Boolean(needle));
        const row = node.row;
        const item = document.createElement("div");
        const missing = Boolean(row && row.missing);
        const selected = !isDir && (filesSelectedSet.has(node.path) || node.path === filesSelected);
        item.className =
          "chat-file" +
          (isDir ? " is-dir" : "") +
          (expanded ? " is-expanded" : "") +
          (selected ? " is-active" : "") +
          (!isDir && findTab(node.path) ? " is-open" : "") +
          (!isDir && isPendingFile(node.path) ? " is-attached" : "") +
          (!isDir && missing ? " is-missing" : "") +
          (filesSelectedSet.has(node.path) ? " is-picked" : "");
        item.dataset.path = node.path;
        item.dataset.kind = node.kind;
        item.draggable = !missing;
        item.style.setProperty("--depth", String(depth));
        const action = isDir ? "toggle" : "open";
        const rasterStub = !isDir && !missing && row
          && IMAGE_SUFFIXES.has(fileSuffix(node.path))
          && listingRasterIsStub(row);
        const size = missing ? "deleted" : rasterStub ? "pending" : !isDir && row ? TabbyUI.formatBytes(row.size) : "";
        item.innerHTML =
          `<button type="button" class="chat-file-open" data-file="${action}" title="${TabbyUI.escapeHtml(node.path)}"${
            isDir ? ` aria-expanded="${expanded ? "true" : "false"}"` : ""
          }>` +
          `<span class="chat-file-icon" aria-hidden="true">${isDir ? TREE_FOLDER_SVG : TREE_FILE_SVG}</span>` +
          `<span class="chat-file-name">${TabbyUI.escapeHtml(node.name)}</span>` +
          `</button>` +
          (size ? `<span class="chat-file-size">${TabbyUI.escapeHtml(size)}</span>` : "<span></span>") +
          (isDir
            ? ""
            : `<span class="chat-file-tools">` +
              (missing
                ? `<button type="button" class="btn ghost chat-icon" data-file="restore" aria-label="Restore file" title="Restore from History">↺</button>`
                : `<button type="button" class="btn ghost chat-icon${isPendingFile(node.path) ? " is-on" : ""}" data-file="attach" aria-label="Add to chat" title="Add to chat">📎</button>` +
                  `<button type="button" class="btn ghost chat-icon" data-file="download" aria-label="Download file" title="Download">↓</button>` +
                  `<button type="button" class="btn ghost chat-icon danger" data-file="delete" aria-label="Delete file" title="Delete">×</button>`) +
              `</span>`);
        frag.appendChild(item);
        if (isDir && expanded) walk(node.children, depth + 1);
      });
    };
    walk(buildFilesTree(filesListing).children, 0);
    filesTree.replaceChildren(frag);
  }

  function isChangePath(path) {
    const clean = String(path || "").replace(/^\/+/, "");
    if (!clean || clean.startsWith("__")) return false;
    // The "Writing files" status is not a real path.
    if (clean === "files" && !listingHas(clean) && !findTab(clean)) return false;
    return true;
  }

  function noteChange(path, written, extra) {
    const clean = String(path || "").replace(/^\/+/, "");
    if (!isChangePath(clean)) return;
    const prev = filesChanged.find((row) => row.path === clean);
    filesChanged = filesChanged.filter((row) => row.path !== clean);
    const run = (extra && extra.run) || lastHistoryRun || (prev && prev.run) || "";
    filesChanged.unshift({
      path: clean,
      ts: Date.now(),
      written: Boolean(written || (prev && prev.written)),
      run,
      created: Boolean(
        (extra && extra.created)
        || (prev && prev.created && prev.run && prev.run === run)
      ),
    });
    if (filesChanged.length > 40) filesChanged.length = 40;
    paintFilesChanges();
  }

  function dropChange(path) {
    const clean = String(path || "").replace(/^\/+/, "");
    if (!clean) return;
    filesChanged = filesChanged.filter((row) => row.path !== clean);
    paintFilesChanges();
  }

  function noteAgentWrite(path, extra) {
    if (!path) return;
    noteChange(path, true, extra);
    filesSelected = path;
    filesFocusDir = fileDir(path);
  }

  function changeRows() {
    filesChanged = filesChanged.filter((row) => row && isChangePath(row.path));
    const seen = new Set();
    const rows = [];
    filesChanged.forEach((row) => {
      if (seen.has(row.path)) return;
      seen.add(row.path);
      rows.push(row);
    });
    openTabs.forEach((tab) => {
      if (!tab || isHistoryTab(tab) || isPreviewTab(tab) || !tab.dirty) return;
      if (seen.has(tab.path)) return;
      seen.add(tab.path);
      rows.push({ path: tab.path, ts: Date.now(), written: false });
    });
    return rows;
  }

  function paintFilesChanges() {
    if (!filesChangesList) return;
    paintChangesPane();
    const rows = changeRows();
    if (!rows.length) {
      filesChangesList.innerHTML =
        '<p class="muted chat-files-empty">Edits from you and the model show up here.</p>';
      return;
    }
    const frag = document.createDocumentFragment();
    const runId = lastHistoryRun || (rows.find((row) => row.run) || {}).run || "";
    if (runId) {
      const bar = document.createElement("div");
      bar.className = "chat-changes-run";
      bar.innerHTML =
        '<button type="button" class="btn ghost" data-change="keep-all">Keep all</button>' +
        '<button type="button" class="btn ghost" data-change="discard-run">Discard this run</button>';
      frag.appendChild(bar);
    }
    rows.forEach((row) => {
      const tab = findTab(row.path);
      const item = document.createElement("div");
      item.className =
        "chat-history" + (selectedPathFromTab(activeTab) === row.path && !isHistoryTab(activeTabRow()) ? " is-active" : "");
      item.dataset.path = row.path;
      const dirty = Boolean(tab && tab.dirty);
      item.innerHTML =
        `<button type="button" class="chat-history-open" data-change="open" title="Edit this file and its diff">${TabbyUI.escapeHtml(row.path)}</button>` +
        `<span class="chat-file-size">${dirty ? "unsaved" : "edited"}</span>` +
        `<span class="chat-file-tools">` +
        `<button type="button" class="btn ghost chat-icon" data-change="discard" aria-label="Discard changes" title="Discard changes">↩</button>` +
        `</span>`;
      frag.appendChild(item);
    });
    filesChangesList.replaceChildren(frag);
  }

  function paletteFileItems() {
    return filesListing
      .filter((row) => row && row.path && row.kind !== "dir" && !row.missing)
      .map((row) => ({
        id: row.path,
        path: row.path,
        label: row.path.split("/").pop() || row.path,
        hint: row.path,
      }));
  }

  function openJumpPalette() {
    if (activeMode() !== "code" || typeof window.TabbyPalette !== "object") return;
    TabbyPalette.open({
      title: "Jump to file",
      placeholder: "File name…",
      items: paletteFileItems(),
      onPick: (item) => openFileTab(item.path, { host: editorFocusHost() }),
    });
  }

  function editorFocusHost() {
    if (splitOpen && window.TabbyMonaco && TabbyMonaco.focusedHost() === "split") return "split";
    return "main";
  }

  function insertAtMention(path) {
    const start = input.selectionStart || 0;
    const value = input.value || "";
    const before = value.slice(0, start);
    const at = before.lastIndexOf("@");
    const prefix = at >= 0 ? value.slice(0, at) : before;
    const after = value.slice(start);
    const token = `@${path}`;
    setCompose(`${prefix}${token} ${after}`);
    const pos = (prefix + token + " ").length;
    input.setSelectionRange(pos, pos);
    attachProjectFile(path, { toggle: false }).catch((err) => {
      addBubble("assistant", `Error: ${err.message}`);
    });
  }

  function maybeOpenAtPalette() {
    if (activeMode() !== "code" || typeof window.TabbyPalette !== "object") return false;
    const start = input.selectionStart || 0;
    const before = (input.value || "").slice(0, start);
    const match = before.match(/(^|[\s])@([^\s@]*)$/);
    if (!match) {
      TabbyPalette.close();
      return false;
    }
    TabbyPalette.open({
      title: "Attach file",
      placeholder: "File name…",
      query: match[2] || "",
      items: paletteFileItems(),
      onPick: (item) => insertAtMention(item.path),
    });
    return true;
  }

  function keepAllChanges() {
    filesChanged = filesChanged.map((row) => ({ ...row, run: "", created: false }));
    lastHistoryRun = "";
    paintFilesChanges();
  }

  function chatOriginTs(chat) {
    let earliest = 0;
    ((chat && chat.messages) || []).forEach((item) => {
      const ts = Number(item && item.createdAt) || 0;
      if (ts && (!earliest || ts < earliest)) earliest = ts;
    });
    return earliest;
  }

  function historySpecFromMessages(list) {
    const runs = [];
    const created = [];
    let since = 0;
    (list || []).forEach((item) => {
      if (!item) return;
      const run = String(item.historyRun || "").trim();
      if (run && !runs.includes(run)) runs.push(run);
      const ts = Number(item.createdAt) || 0;
      if (ts && (!since || ts < since)) since = ts;
      (item.steps || []).forEach((step) => {
        const change = step && step.change;
        if (!change) return;
        const path = String(change.path || "").replace(/^\/+/, "");
        if (change.created && path && !created.includes(path)) created.push(path);
        const stepRun = String(change.run || "").trim();
        if (stepRun && !runs.includes(stepRun)) runs.push(stepRun);
      });
    });
    filesChanged.forEach((row) => {
      if (!row) return;
      if (row.run && runs.includes(row.run) && row.created && row.path && !created.includes(row.path)) {
        created.push(row.path);
      }
    });
    return { runs, created, since };
  }

  function laterWorkspaceChats(chat) {
    const rootId = workspaceId(chat);
    const since = chatOriginTs(chat);
    if (!rootId || !since) return [];
    return store.chats.filter((item) => {
      if (!item || item.id === chat.id) return false;
      if (isWorkspaceRoot(item) || workspaceId(item) !== rootId) return false;
      const start = chatOriginTs(item);
      return start && start >= since;
    });
  }

  function dropLaterMessagesSince(since, keepChatId, rootId) {
    if (!since) return;
    const workspace = rootId || activeWorkspaceId();
    store.chats.forEach((item) => {
      if (!item || workspaceId(item) !== workspace) return;
      if (item.id === keepChatId) return;
      const rows = Array.isArray(item.messages) ? item.messages : [];
      item.messages = rows.filter((msg) => {
        if (!msg || msg.role === "system") return true;
        const ts = Number(msg.createdAt) || 0;
        return !ts || ts < since;
      });
    });
  }

  async function revertCodeHistory(spec, workspaceHint) {
    const runs = ((spec && spec.runs) || []).map((item) => String(item || "").trim()).filter(Boolean);
    const created = ((spec && spec.created) || []).map((item) => String(item || "").replace(/^\/+/, "")).filter(Boolean);
    const since = Number(spec && spec.since) || 0;
    if (!runs.length && !since && !created.length) return true;
    const workspace = workspaceHint || activeWorkspaceId();
    if (!workspace) return true;
    try {
      const data = await TabbyUI.api(`workspace/${encodeURIComponent(workspace)}/history/restore-run`, {
        method: "POST",
        body: { run: runs[0] || "", runs, created, since },
      });
      if (workspace === activeWorkspaceId()) {
        filesChanged = filesChanged.filter((row) => {
          if (!row) return false;
          if (row.run && runs.includes(row.run)) return false;
          if (since && Number(row.ts) >= since) return false;
          return true;
        });
        if (runs.includes(lastHistoryRun) || (since && lastHistoryRun && !filesChanged.some((row) => row.run === lastHistoryRun))) {
          lastHistoryRun = "";
        }
        const restored = new Set([].concat(data && data.restored ? data.restored : [], data && data.deleted ? data.deleted : []));
        openTabs.forEach((tab) => {
          if (!tab || !restored.has(tab.path) || tab.dirty) return;
          tab.size = -1;
          tab.state = "loading";
          tab.sniffed = "";
        });
        await refreshFiles();
        paintFilesChanges();
      }
      return true;
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
      return false;
    }
  }

  async function discardAgentRun() {
    const run = lastHistoryRun;
    if (!run) return;
    const created = filesChanged.filter((row) => row.run === run && row.created).map((row) => row.path);
    await revertCodeHistory({ runs: [run], created });
  }

  /* ---- Accept / Reject changes summary ---- */
  const PENDING_REVIEW_KEY = "tabby-pending-review";
  let pendingReview = null; // { chatId, run, files: [{ path, kind, lines, oldString, newString }] }

  function loadPendingReview() {
    try {
      const raw = sessionStorage.getItem(PENDING_REVIEW_KEY);
      if (raw) pendingReview = JSON.parse(raw);
    } catch { /* ignore */ }
  }

  function savePendingReview() {
    try {
      if (pendingReview) {
        sessionStorage.setItem(PENDING_REVIEW_KEY, JSON.stringify(pendingReview));
      } else {
        sessionStorage.removeItem(PENDING_REVIEW_KEY);
      }
    } catch { /* ignore */ }
  }

  function clearPendingReview() {
    pendingReview = null;
    savePendingReview();
    paintChangesSummary();
  }

  function collectPendingFiles(steps, run) {
    const files = [];
    const seen = new Map();
    if (!Array.isArray(steps)) return files;
    steps.forEach((step) => {
      if (!step || step.type !== "tool") return;
      const name = String(step.name || "").toLowerCase();
      const change = step.change;
      if (!change || !change.path) return;
      const path = String(change.path).replace(/\\/g, "/").replace(/^\/+/, "");
      const isWrite = /^write$/i.test(name) || change.kind === "write";
      const isReplace = /^strreplace$/i.test(name) || change.kind === "edit";
      if (!isWrite && !isReplace) return;
      const args = step.args || {};
      const created = Boolean(change.created);
      const lines = estimateLines(step);
      const entry = {
        path,
        kind: created ? "created" : "edited",
        lines,
        status: "pending",
      };
      if (isReplace) {
        entry.toolName = "StrReplace";
        entry.oldString = String(args.old_string || "");
        entry.newString = String(args.new_string || "");
      } else {
        entry.toolName = "Write";
        entry.created = created;
      }
      if (seen.has(path)) {
        const prev = seen.get(path);
        prev.lines += lines;
        if (created) prev.kind = "created";
        if (!prev.edits) prev.edits = [];
        prev.edits.push(entry);
      } else {
        entry.edits = [];
        files.push(entry);
        seen.set(path, entry);
      }
    });
    return files;
  }

  function estimateLines(step) {
    const args = step.args || {};
    const contents = args.contents || args.new_string || "";
    if (!contents) return 0;
    return String(contents).split("\n").length;
  }

  function showPendingReview(chatId, run, steps) {
    const files = collectPendingFiles(steps, run);
    if (!files.length) return;
    pendingReview = { chatId, run, files };
    savePendingReview();
    paintChangesSummary();
  }

  function paintChangesSummary() {
    if (!changesSummaryEl) return;
    if (!pendingReview || !pendingReview.files || !pendingReview.files.length) {
      changesSummaryEl.hidden = true;
      changesSummaryEl.innerHTML = "";
      return;
    }
    if (pendingReview.chatId && store.activeId !== pendingReview.chatId) {
      changesSummaryEl.hidden = true;
      return;
    }
    const allSettled = pendingReview.files.every((f) => f.status !== "pending");
    if (allSettled) {
      changesSummaryEl.hidden = true;
      changesSummaryEl.innerHTML = "";
      pendingReview = null;
      savePendingReview();
      return;
    }
    const frag = document.createDocumentFragment();
    const head = document.createElement("div");
    head.className = "changes-summary-head";
    const pending = pendingReview.files.filter((f) => f.status === "pending").length;
    head.innerHTML = `<span>Changes Summary · ${pending} file${pending !== 1 ? "s" : ""} pending</span>`;
    frag.appendChild(head);

    pendingReview.files.forEach((file, idx) => {
      const row = document.createElement("div");
      row.className = "changes-summary-file" + (file.status === "accepted" ? " is-accepted" : file.status === "reverted" ? " is-reverted" : "");
      row.dataset.idx = idx;
      const badge = document.createElement("span");
      badge.className = "badge " + (file.kind === "created" ? "is-created" : "is-edited");
      badge.textContent = file.kind === "created" ? "Created" : "Edited";
      const name = document.createElement("span");
      name.className = "changes-file-name";
      name.textContent = file.path;
      name.title = file.path;
      const lines = document.createElement("span");
      lines.className = "changes-file-lines";
      lines.textContent = file.lines ? `${file.lines} line${file.lines !== 1 ? "s" : ""}` : "";
      row.append(badge, name, lines);
      if (file.status === "pending") {
        const btns = document.createElement("span");
        btns.className = "changes-file-btns";
        btns.innerHTML =
          `<button type="button" class="btn accept-file" data-action="accept-file" data-idx="${idx}" title="Accept this file">✓</button>` +
          `<button type="button" class="btn revert-file" data-action="revert-file" data-idx="${idx}" title="Revert this file">✗</button>`;
        row.appendChild(btns);
      }
      frag.appendChild(row);
    });

    const actions = document.createElement("div");
    actions.className = "changes-summary-actions";
    actions.innerHTML =
      '<button type="button" class="btn accept-all" data-action="accept-all">Accept All</button>' +
      '<button type="button" class="btn revert-all" data-action="revert-all">Revert All</button>';
    frag.appendChild(actions);

    changesSummaryEl.replaceChildren(frag);
    changesSummaryEl.hidden = false;
  }

  async function revertSingleFile(file) {
    if (!file || file.status !== "pending") return false;
    const wsId = activeWorkspaceId();
    if (!wsId) return false;
    if (file.toolName === "Write" && file.created) {
      try {
        await TabbyUI.api(
          `workspace/${encodeURIComponent(wsId)}/file?path=${encodeURIComponent(file.path)}`,
          { method: "DELETE" }
        );
      } catch (err) {
        addBubble("assistant", `Cannot revert ${file.path}: ${err.message}`);
        return false;
      }
    } else if (file.toolName === "StrReplace") {
      const edits = [file].concat(file.edits || []).filter((e) => e.toolName === "StrReplace");
      for (let i = edits.length - 1; i >= 0; i--) {
        const edit = edits[i];
        try {
          await TabbyUI.api(
            `workspace/${encodeURIComponent(wsId)}/tools`,
            {
              method: "POST",
              body: {
                name: "StrReplace",
                arguments: { path: edit.path, old_string: edit.newString, new_string: edit.oldString },
                agent: "agent",
                user_text: "",
                history_run: "",
              },
            }
          );
        } catch (err) {
          addBubble("assistant", `Cannot revert edit in ${edit.path}: ${err.message}`);
          return false;
        }
      }
    } else if (file.toolName === "Write" && !file.created) {
      addBubble("assistant", `Cannot revert ${file.path} individually — original content not saved. Use "Revert All" to undo the entire run.`);
      return false;
    }
    return true;
  }

  async function acceptAllChanges() {
    if (!pendingReview) return;
    pendingReview.files.forEach((f) => { if (f.status === "pending") f.status = "accepted"; });
    savePendingReview();
    paintChangesSummary();
  }

  async function revertAllChanges() {
    if (!pendingReview) return;
    const wsId = activeWorkspaceId();
    if (!wsId) return;
    if (pendingReview.run) {
      const created = pendingReview.files.filter((f) => f.status === "pending" && f.created).map((f) => f.path);
      const pending = pendingReview.files.filter((f) => f.status === "pending");
      if (pending.length) {
        try {
          await revertCodeHistory({ runs: [pendingReview.run], created });
          pending.forEach((f) => { f.status = "reverted"; });
        } catch (err) {
          addBubble("assistant", `Error reverting: ${err.message}`);
        }
      }
    } else {
      for (const file of pendingReview.files) {
        if (file.status !== "pending") continue;
        const ok = await revertSingleFile(file);
        file.status = ok ? "reverted" : "pending";
      }
    }
    savePendingReview();
    paintChangesSummary();
    refreshFiles();
  }

  if (changesSummaryEl) {
    changesSummaryEl.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn || !pendingReview) return;
      const action = btn.dataset.action;
      if (action === "accept-all") {
        await acceptAllChanges();
        return;
      }
      if (action === "revert-all") {
        await revertAllChanges();
        return;
      }
      const idx = Number(btn.dataset.idx);
      const file = pendingReview.files[idx];
      if (!file) return;
      if (action === "accept-file") {
        file.status = "accepted";
        savePendingReview();
        paintChangesSummary();
      } else if (action === "revert-file") {
        const ok = await revertSingleFile(file);
        if (ok) {
          file.status = "reverted";
          savePendingReview();
          paintChangesSummary();
          refreshFiles();
        }
      }
    });
  }
  /* ---- End Accept / Reject changes summary ---- */

  function contextBrief() {
    const turns = messages.filter((item) => item && (item.role === "user" || item.role === "assistant"));
    const recent = turns.slice(-8);
    const lines = [];
    recent.forEach((item) => {
      const role = item.role === "user" ? "User" : "Assistant";
      const text = String(item.content || "").replace(/\s+/g, " ").trim().slice(0, 400);
      if (text) lines.push(`${role}: ${text}`);
    });
    const title = (activeChat() && activeChat().title) || "chat";
    return `Continued from “${title}”.\n\n${lines.join("\n")}\n\nContinue from this brief. Do not repeat the whole history.`;
  }

  function continueInNewChat() {
    const brief = contextBrief();
    if (activeMode() === "code") {
      const nested = startNestedChat(activeWorkspaceId());
      if (nested) setCompose(brief);
      return;
    }
    startNewChat();
    setCompose(brief);
  }

  async function openWorkspaceInstructions() {
    const path = "AGENTS.md";
    const exists = filesListing.some((row) => row.path === path);
    if (!exists) {
      try {
        await TabbyUI.api(`workspace/${encodeURIComponent(activeWorkspaceId())}/file?path=${encodeURIComponent(path)}`, {
          method: "PUT",
          body: { contents: "# Workspace instructions\n\n" },
        });
        await refreshFiles();
      } catch (err) {
        addBubble("assistant", `Error: ${err.message}`);
        return;
      }
    }
    openFileTab(path);
  }

  function applyFenceToFile(code) {
    const tab = activeTabRow();
    if (!tab || isHistoryTab(tab) || isPreviewTab(tab) || !window.TabbyMonaco) return;
    const go = () => {
      TabbyMonaco.setValue(code);
      onMonacoChange(code);
      saveTab();
    };
    if (tab.dirty) {
      TabbyUI.confirmModal({
        title: "Replace this file?",
        text: `${tab.path} has unsaved edits.`,
        yes: "Replace",
        no: "Cancel",
      }).then((ok) => { if (ok) go(); });
      return;
    }
    go();
  }

  function insertFenceAtCursor(code) {
    if (window.TabbyMonaco && TabbyMonaco.insertAtCursor(code)) {
      onMonacoChange(TabbyMonaco.getValue());
      return;
    }
    insertCompose(code);
  }

  function paintFollowups(text) {
    if (!followupsEl) return;
    if (activeMode() !== "chat" || inFlight) {
      followupsEl.hidden = true;
      followupsEl.replaceChildren();
      return;
    }
    const chips = TabbyUI.followUpSuggestions ? TabbyUI.followUpSuggestions(text) : [];
    if (!chips.length) {
      followupsEl.hidden = true;
      followupsEl.replaceChildren();
      return;
    }
    followupsEl.hidden = false;
    followupsEl.replaceChildren();
    chips.forEach((label) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      btn.addEventListener("click", () => {
        setCompose(label);
        form.requestSubmit();
      });
      followupsEl.appendChild(btn);
    });
  }

  function stopSpeakWatch() {
    if (!speakWatch) return;
    clearInterval(speakWatch);
    speakWatch = 0;
  }

  function paintSpeak() {
    if (!speakBar) return;
    const active = Boolean(speakUtter);
    speakBar.hidden = !active;
    if (!speakPauseBtn) return;
    const paused = Boolean(active && speakPaused);
    speakPauseBtn.innerHTML = paused ? PLAY_SVG : PAUSE_SVG;
    const pauseLabel = paused ? "Resume speaking" : "Pause speaking";
    speakPauseBtn.setAttribute("aria-label", pauseLabel);
    speakPauseBtn.title = pauseLabel;
    speakPauseBtn.classList.toggle("is-live", active && !paused);
  }

  function clearSpeak() {
    speakUtter = null;
    speakPaused = false;
    stopSpeakWatch();
    paintSpeak();
  }

  function watchSpeak() {
    if (speakWatch) return;
    const started = Date.now();
    speakWatch = setInterval(() => {
      if (!speakUtter) {
        stopSpeakWatch();
        paintSpeak();
        return;
      }
      const synth = window.speechSynthesis;
      if (Date.now() - started < 800) return;
      if (synth && !synth.pending && !synth.speaking && !synth.paused && !speakPaused) {
        clearSpeak();
      }
    }, 250);
  }

  function stopSpeak() {
    if (window.speechSynthesis) speechSynthesis.cancel();
    clearSpeak();
  }

  function applySpeakPause() {
    const synth = window.speechSynthesis;
    if (!synth || !speakUtter) return;
    if (speakPaused) {
      synth.pause();
      // Chromium often ignores the first pause() until a boundary, and
      // speechSynthesis.paused can stay false after cancel()/speak().
      if (!synth.paused) synth.pause();
    } else {
      synth.resume();
      if (synth.paused) synth.resume();
    }
  }

  function toggleSpeakPause() {
    if (!window.speechSynthesis || !speakUtter) return;
    speakPaused = !speakPaused;
    applySpeakPause();
    paintSpeak();
  }

  function speakText(text) {
    stopSpeak();
    if (!window.speechSynthesis) return;
    const utter = new SpeechSynthesisUtterance(String(text || "").slice(0, 4000));
    utter.onstart = () => {
      if (speakUtter !== utter) return;
      if (speakPaused) applySpeakPause();
    };
    utter.onboundary = () => {
      if (speakUtter !== utter || !speakPaused) return;
      const synth = window.speechSynthesis;
      if (synth && synth.speaking && !synth.paused) synth.pause();
    };
    utter.onpause = () => {
      if (speakUtter === utter) paintSpeak();
    };
    utter.onresume = () => {
      if (speakUtter === utter) paintSpeak();
    };
    utter.onend = () => {
      if (speakUtter !== utter) return;
      clearSpeak();
    };
    utter.onerror = () => {
      if (speakUtter !== utter) return;
      clearSpeak();
    };
    speakUtter = utter;
    speakPaused = false;
    // cancel() can leave paused stuck true; resume so speak() starts clean.
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(utter);
    paintSpeak();
    watchSpeak();
  }

  if (speakPauseBtn) speakPauseBtn.addEventListener("click", toggleSpeakPause);
  if (speakStopBtn) speakStopBtn.addEventListener("click", stopSpeak);

  function selectedFilePaths() {
    const picked = [...filesSelectedSet];
    if (picked.length) return picked;
    return filesSelected ? [filesSelected] : [];
  }

  async function runProjectFind() {
    if (!projectFindInput) return;
    const pattern = projectFindInput.value;
    if (!pattern) {
      projectFindHits = [];
      if (projectFindCount) projectFindCount.textContent = "";
      return;
    }
    try {
      const data = await TabbyUI.api(`workspace/${encodeURIComponent(activeWorkspaceId())}/grep`, {
        method: "POST",
        body: { pattern, literal: true },
      });
      projectFindHits = data.hits || [];
      projectFindIndex = 0;
      if (projectFindCount) {
        projectFindCount.textContent = projectFindHits.length
          ? `1/${projectFindHits.length}`
          : "0";
      }
      const hit = projectFindHits[0];
      if (hit) openFileTab(hit.path, { line: hit.line });
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  function cycleProjectFind(delta) {
    if (!projectFindHits.length) {
      runProjectFind();
      return;
    }
    projectFindIndex = (projectFindIndex + delta + projectFindHits.length) % projectFindHits.length;
    const hit = projectFindHits[projectFindIndex];
    if (projectFindCount) {
      projectFindCount.textContent = `${projectFindIndex + 1}/${projectFindHits.length}`;
    }
    if (hit) openFileTab(hit.path, { line: hit.line });
  }

  async function runProjectReplace(all) {
    const find = projectFindInput && projectFindInput.value;
    const repl = projectReplaceInput ? projectReplaceInput.value : "";
    if (!find) return;
    const paths = all
      ? [...new Set(projectFindHits.map((hit) => hit.path))]
      : (projectFindHits[projectFindIndex] ? [projectFindHits[projectFindIndex].path] : selectedFilePaths());
    if (!paths.length) return;
    const ok = await TabbyUI.confirmModal({
      title: all ? "Replace all?" : "Replace in file?",
      text: `Replace “${find}” in ${paths.length} file${paths.length === 1 ? "" : "s"}.`,
      yes: "Replace",
      no: "Cancel",
    });
    if (!ok) return;
    try {
      await TabbyUI.api(`workspace/${encodeURIComponent(activeWorkspaceId())}/replace`, {
        method: "POST",
        body: { find, replace: repl, paths },
      });
      await refreshFiles();
      runProjectFind();
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  function openProjectFind() {
    setActivityPanel("search");
    if (projectFindBar) projectFindBar.hidden = false;
    if (projectFindInput) {
      projectFindInput.focus();
      projectFindInput.select();
    }
    if (codeSearchInput) {
      codeSearchInput.focus();
      codeSearchInput.select();
    }
  }

  function closeProjectFind() {
    if (projectFindBar) projectFindBar.hidden = true;
  }

  function toggleSplitEditor() {
    splitOpen = !splitOpen;
    if (editorSplitPane) editorSplitPane.hidden = !splitOpen;
    const handle = root.querySelector("#chat-split-resize");
    if (handle) handle.hidden = !splitOpen;
    if (editorCol) editorCol.classList.toggle("has-split", splitOpen);
    if (splitOpen) {
      const other = openTabs.find((tab) => tab.path && tab.path !== activeTab && !isPreviewTab(tab) && !isHistoryTab(tab));
      splitPath = (other && other.path) || activeTab || "";
      mountSplitEditor();
    } else if (window.TabbyMonaco) {
      TabbyMonaco.disposeHost("split");
      splitPath = "";
    }
    if (window.TabbyMonaco) TabbyMonaco.layout();
  }

  function mountSplitEditor() {
    if (!splitOpen || !editorSplitPane) return;
    const tab = findTab(splitPath) || activeTabRow();
    if (!tab || isPreviewTab(tab) || isHistoryTab(tab)) {
      editorSplitPane.innerHTML =
        '<div class="chat-editor-head"><strong>Split</strong></div>' +
        '<div class="chat-editor-body"><p class="muted">Open a file in this pane.</p></div>';
      return;
    }
    splitPath = tab.path;
    const view = tabView(tab) === "diff" ? "ready" : tabView(tab);
    editorSplitPane.innerHTML =
      '<div class="chat-editor-head">' +
      `<strong>${TabbyUI.escapeHtml(tab.path)}</strong>` +
      '<span class="spacer"></span>' +
      '<button type="button" class="btn ghost chat-icon chat-file-close" data-split-close aria-label="Close file" title="Close file">×</button>' +
      "</div>" +
      editorBodyHtml(tab, view);
    fillHexDump(editorSplitPane, tab);
    const host = editorSplitPane.querySelector(".code-monaco");
    if (!host || !window.TabbyMonaco) return;
    TabbyMonaco.onChange(onMonacoChange);
    TabbyMonaco.showFile(host, {
      host: "split",
      path: tab.path,
      text: tab.text || "",
      line: tab.revealLine,
    }).catch((err) => {
      const body = editorSplitPane.querySelector(".chat-editor-body");
      if (body) body.outerHTML = monacoLoadErrorHtml(err && err.message);
    });
  }

  function showMarkdownPreview(tab) {
    if (!tab || !/\.md$/i.test(tab.path || "") || !previewFrames || !previewPane) return false;
    const inner = TabbyUI.renderMarkdown(tab.text || "", { inlineImages: true });
    previewOpen = true;
    previewPane.hidden = false;
    previewFrames.replaceChildren();
    const frame = document.createElement("iframe");
    frame.className = "chat-preview-frame";
    frame.title = tab.path;
    frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>body{font:16px/1.5 system-ui,sans-serif;padding:1.5rem;max-width:52rem;margin:0 auto;color:#e8ecf4;background:#0b0d12}pre{overflow:auto;background:#161b22;padding:0.75rem;border-radius:0.5rem}a{color:#7aa2ff}img{max-width:100%}</style></head><body>${inner}</body></html>`;
    previewFrames.appendChild(frame);
    previewPane.classList.add("is-md");
    if (filesPreviewBtn) filesPreviewBtn.classList.add("is-on");
    return true;
  }

  async function cloneGitRepo() {
    const url = await TabbyUI.promptModal({
      title: "Clone git repo",
      text: "HTTPS URL only.",
      value: "https://",
      yes: "Clone",
    });
    if (!url) return;
    try {
      await withGitBusy("clone", async () => {
        await TabbyUI.api(`workspace/${encodeURIComponent(activeWorkspaceId())}/clone`, {
          method: "POST",
          body: { url },
        });
        gitOpen = true;
        persistLayout();
        await refreshFiles();
        await refreshGit();
      });
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  var TEMPLATE_MAIN = { website: "index.html", python: "main.py", node: "index.js" };

  async function applyWorkspaceTemplate(name) {
    var chatId = activeWorkspaceId();
    if (!chatId) return;
    if (name === "blank") {
      if (filesNewBtn) filesNewBtn.click();
      return;
    }
    try {
      var data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/template`,
        { method: "POST", body: { template: name } }
      );
      if (data && data.listing) {
        filesListing = listingFromData(data, []);
        filesEntry = typeof data.entry === "string" ? data.entry : "";
      }
      await refreshFiles();
      var main = TEMPLATE_MAIN[name];
      if (main && filesListing.some(function (r) { return r.path === main; })) {
        openFileTab(main, { focus: true });
      }
    } catch (err) {
      addBubble("assistant", "Template error: " + (err.message || err));
    }
  }

  function gitTabKey(path, staged) {
    return `__git__/${staged ? "staged" : "work"}/${path}`;
  }

  function openGitDiff(path, staged) {
    if (!path) return;
    const key = gitTabKey(path, staged);
    stashEditor();
    if (!findTab(key)) {
      openTabs.push({
        path: key,
        filePath: path,
        revId: staged ? "staged" : "work",
        revTs: Date.now(),
        size: 0,
        kind: "diff",
        git: true,
        staged: Boolean(staged),
        editable: false,
        state: "loading",
        rev: 0,
        original: "",
        text: "",
        diff: [],
        dirty: false,
        busy: false,
        note: "",
        gone: false,
        caret: null,
        scrollTop: 0,
        scrollLeft: 0,
      });
    }
    activeTab = key;
    filesSelected = path;
    paintTabsAndFiles();
    if (narrowChat.matches && filesOpen) setFilesOpen(false);
  }

  function gitFileMark(row) {
    if (!row) return "";
    if (row.index === "?" && row.work === "?") return "U";
    if (row.staged && row.unstaged) return "M";
    if (row.staged) return row.index === "A" ? "A" : row.index === "D" ? "D" : "S";
    if (row.work === "D") return "D";
    return "M";
  }

  function gitBusyLabel(act) {
    switch (act) {
      case "fetch":
        return "Fetching…";
      case "pull":
        return "Pulling…";
      case "push":
        return "Pushing…";
      case "commit":
        return "Committing…";
      case "init":
        return "Initializing…";
      case "clone":
        return "Cloning…";
      case "checkout":
        return "Switching branch…";
      case "clear-creds":
        return "Forgetting token…";
      case "refresh":
        return "Refreshing…";
      case "sync":
        return "Syncing…";
      case "stage-all":
        return "Staging…";
      case "unstage-all":
        return "Unstaging…";
      case "commit-all":
        return "Committing…";
      case "creds":
        return "Saving token…";
      case "toggle":
        return "Updating…";
      default:
        return "Working…";
    }
  }

  function gitCounts() {
    const repo = Boolean(gitStatus && gitStatus.repo);
    return {
      repo,
      ahead: repo ? Number(gitStatus.ahead) || 0 : 0,
      behind: repo ? Number(gitStatus.behind) || 0 : 0,
      upstream: repo ? String(gitStatus.upstream || "") : "",
    };
  }

  function gitToolButton(act, label, svg, badge) {
    const busy = gitBusy && gitAction === act;
    const disabled = Boolean(gitBusy && act !== "more");
    const cls = `btn ghost chat-icon chat-git-tool${busy ? " is-busy" : ""}`;
    const bits = [
      'type="button"',
      `class="${cls}"`,
      `data-git-tool="${TabbyUI.escapeHtml(act)}"`,
      `aria-label="${TabbyUI.escapeHtml(label)}"`,
      `title="${TabbyUI.escapeHtml(label)}"`,
    ];
    if (disabled) bits.push("disabled");
    if (busy) bits.push('aria-busy="true"');
    if (act === "more") bits.push('aria-haspopup="menu"');
    const mark = badge ? `<span class="chat-git-badge">${TabbyUI.escapeHtml(String(badge))}</span>` : "";
    return `<button ${bits.join(" ")}>${svg}${mark}</button>`;
  }

  function paintGitToolbar() {
    if (!filesGitTools) return;
    const counts = gitCounts();
    const sig = JSON.stringify({
      mode: activeMode(),
      busy: gitBusy,
      action: gitAction,
      repo: counts.repo,
      known: gitStatus != null,
      ahead: counts.ahead,
      behind: counts.behind,
      upstream: counts.upstream,
    });
    if (sig === gitToolSig) return;
    gitToolSig = sig;
    if (activeMode() !== "code") {
      filesGitTools.innerHTML = "";
      return;
    }
    const buttons = [];
    if (counts.repo) {
      const publish = !counts.upstream;
      buttons.push(gitToolButton("pull", counts.behind ? `Pull ↓${counts.behind}` : "Pull", GIT_PULL_SVG, counts.behind || ""));
      buttons.push(gitToolButton("push", publish ? "Publish Branch" : (counts.ahead ? `Push ↑${counts.ahead}` : "Push"), GIT_PUSH_SVG, counts.ahead || ""));
      const syncLabel = counts.ahead || counts.behind ? `Sync ↓${counts.behind} ↑${counts.ahead}` : "Sync";
      buttons.push(gitToolButton("sync", syncLabel, GIT_SYNC_SVG));
      buttons.push(gitToolButton("fetch", "Fetch", GIT_FETCH_SVG));
      buttons.push(gitToolButton("commit", "Commit", GIT_COMMIT_SVG));
      buttons.push(gitToolButton("branch", "Checkout to…", GIT_BRANCH_SVG));
    } else if (gitStatus) {
      buttons.push(gitToolButton("clone", "Clone Repository", GIT_CLONE_SVG));
      buttons.push(gitToolButton("init", "Initialize Repository", GIT_INIT_SVG));
    }
    buttons.push(gitToolButton("refresh", "Refresh", GIT_REFRESH_SVG));
    buttons.push(gitToolButton("more", "More Actions", GIT_MORE_SVG));
    filesGitTools.innerHTML = buttons.join("");
  }

  function gitActionBtn(act, label, extraClass) {
    const busy = gitBusy && gitAction === act;
    const cls = `${extraClass || "btn ghost"}${busy ? " is-busy" : ""}`;
    const text = busy ? gitBusyLabel(act) : label;
    const bits = [`type="button"`, `class="${cls}"`, `data-git="${TabbyUI.escapeHtml(act)}"`];
    if (gitBusy) bits.push("disabled");
    if (busy) bits.push('aria-busy="true"');
    return `<button ${bits.join(" ")}>${text}</button>`;
  }

  async function withGitBusy(act, fn) {
    if (gitBusy) return;
    gitBusy = true;
    gitAction = act;
    paintGitList(true);
    const gitTaskId = "git:" + act + ":" + Date.now();
    const gitLabels = { clone: "Cloning repo", pull: "Git pull", push: "Git push", sync: "Git sync", fetch: "Git fetch", init: "Git init", commit: "Git commit", "commit-all": "Git commit all", checkout: "Git checkout" };
    if (window.TabbyTasks) TabbyTasks.add({ id: gitTaskId, type: "git", label: gitLabels[act] || "Git " + act, progress: null, status: "running", startedAt: Date.now() });
    try {
      await fn();
      if (window.TabbyTasks) TabbyTasks.update(gitTaskId, { status: "done", label: (gitLabels[act] || "Git " + act) + " done" });
    } catch (err) {
      if (window.TabbyTasks) TabbyTasks.update(gitTaskId, { status: "failed", label: (gitLabels[act] || "Git " + act) + " failed" });
      throw err;
    } finally {
      gitBusy = false;
      gitAction = "";
      paintGitList(true);
    }
  }

  function listingHasGitDir() {
    return filesListing.some((row) => {
      const first = String(row.path || "").replace(/\\/g, "/").split("/")[0];
      return first === ".git";
    });
  }

  function gitListSignature() {
    return JSON.stringify({
      mode: activeMode(),
      busy: gitBusy,
      action: gitAction,
      status: gitStatus,
      log: gitLogRows,
      selected: selectedPathFromTab(activeTab),
      gitTab: isGitTab(activeTabRow()),
      listingHasGit: listingHasGitDir(),
    });
  }

  function paintGitList(force) {
    if (!filesGitList) return;
    paintGitPane();
    filesGitList.setAttribute("aria-busy", gitBusy ? "true" : "false");
    filesGitList.classList.toggle("is-busy", gitBusy);
    const sig = gitListSignature();
    if (!force && sig === gitPaintSig && filesGitList.childElementCount) {
      if (gitFocusMessage) focusGitMessage();
      return;
    }
    gitPaintSig = sig;
    if (activeMode() !== "code") {
      filesGitList.innerHTML = "";
      return;
    }
    if (gitBusy && !gitStatus) {
      filesGitList.innerHTML = `<p class="muted chat-files-empty">${gitBusyLabel(gitAction)}</p>`;
      return;
    }
    const listingHasGit = listingHasGitDir();
    if (!gitStatus || !gitStatus.repo) {
      const err = gitStatus && gitStatus.error
        ? `<p class="muted chat-files-empty">${TabbyUI.escapeHtml(gitStatus.error)}</p>`
        : listingHasGit
          ? '<p class="muted chat-files-empty">This workspace has a .git folder, but git status did not load.</p>'
          : '<p class="muted chat-files-empty">No git repository in this workspace.</p>';
      const actions = listingHasGit
        ? `<div class="chat-git-actions">${gitActionBtn("refresh", "Retry")}</div>`
        : `<div class="chat-git-actions">${gitActionBtn("clone", "Clone git repo")}${gitActionBtn("init", "Initialize repository")}</div>`;
      filesGitList.innerHTML = err + actions;
      return;
    }
    const oldMsg = filesGitList.querySelector("#chat-git-message");
    const keepMsg = oldMsg && document.activeElement === oldMsg
      ? { start: oldMsg.selectionStart, end: oldMsg.selectionEnd }
      : null;
    const branch = gitStatus.branch || "HEAD";
    let track = "";
    if (gitStatus.ahead) track += ` ↑${gitStatus.ahead}`;
    if (gitStatus.behind) track += ` ↓${gitStatus.behind}`;
    const files = Array.isArray(gitStatus.files) ? gitStatus.files : [];
    const frag = document.createDocumentFragment();
    if (gitStatus.error) {
      const note = document.createElement("p");
      note.className = "muted chat-files-empty";
      note.textContent = gitStatus.error;
      frag.appendChild(note);
    }
    const head = document.createElement("div");
    head.className = "chat-git-head";
    const branchTitle = gitStatus.upstream ? `Checkout to… (${gitStatus.upstream})` : "Checkout to…";
    head.innerHTML =
      `<button type="button" class="chat-git-branch" data-git="branch" title="${TabbyUI.escapeHtml(branchTitle)}"${gitBusy ? " disabled" : ""}>${TabbyUI.escapeHtml(branch)}${TabbyUI.escapeHtml(track)}</button>`;
    frag.appendChild(head);
    const commitWrap = document.createElement("div");
    commitWrap.className = "chat-git-commit";
    commitWrap.innerHTML =
      `<textarea id="chat-git-message" rows="2" placeholder="Message (Ctrl+Enter to commit)"${gitBusy ? " disabled" : ""}>${TabbyUI.escapeHtml(gitCommitMsg)}</textarea>`;
    frag.appendChild(commitWrap);
    if (!files.length) {
      const empty = document.createElement("p");
      empty.className = "muted chat-files-empty";
      empty.textContent = "No local changes.";
      frag.appendChild(empty);
    } else {
      files.forEach((row) => {
        const item = document.createElement("div");
        item.className =
          "chat-history" +
          (selectedPathFromTab(activeTab) === row.path && isGitTab(activeTabRow()) ? " is-active" : "");
        item.dataset.path = row.path;
        const staged = Boolean(row.staged);
        item.innerHTML =
          `<label class="chat-git-stage"><input type="checkbox" data-git="toggle" ${staged ? "checked" : ""} ${gitBusy ? "disabled" : ""} aria-label="Stage ${TabbyUI.escapeHtml(row.path)}" /></label>` +
          `<button type="button" class="chat-history-open" data-git="open" title="Diff ${TabbyUI.escapeHtml(row.path)}">${TabbyUI.escapeHtml(row.path)}</button>` +
          `<span class="chat-file-size">${TabbyUI.escapeHtml(gitFileMark(row))}</span>`;
        frag.appendChild(item);
      });
    }
    if (gitLogRows.length) {
      const logHead = document.createElement("p");
      logHead.className = "chat-git-log-title";
      logHead.textContent = "Recent commits";
      frag.appendChild(logHead);
      gitLogRows.slice(0, 12).forEach((row) => {
        const item = document.createElement("div");
        item.className = "chat-history chat-git-log";
        item.innerHTML =
          `<span class="chat-history-open" title="${TabbyUI.escapeHtml(row.subject || "")}">${TabbyUI.escapeHtml(row.short || "")} ${TabbyUI.escapeHtml(row.subject || "")}</span>`;
        frag.appendChild(item);
      });
    }
    filesGitList.replaceChildren(frag);
    const msg = filesGitList.querySelector("#chat-git-message");
    if (msg) {
      msg.value = gitCommitMsg;
      msg.addEventListener("input", () => {
        gitCommitMsg = msg.value;
      });
      msg.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          gitHandle("commit");
        }
      });
      if (keepMsg) {
        gitFocusMessage = false;
        msg.focus();
        msg.setSelectionRange(keepMsg.start, keepMsg.end);
      } else if (gitFocusMessage) {
        focusGitMessage();
      }
    }
  }

  function focusGitMessage() {
    const box = filesGitList && filesGitList.querySelector("#chat-git-message");
    if (!box) return false;
    gitFocusMessage = false;
    box.focus();
    return true;
  }

  function refreshGitSoon() {
    if (gitRefreshTimer) return;
    gitRefreshTimer = setTimeout(() => {
      gitRefreshTimer = 0;
      refreshGit();
    }, inFlight ? 1500 : 400);
  }

  async function refreshGit() {
    const chatId = activeWorkspaceId();
    if (!filesGitList || activeMode() !== "code" || !chatId) {
      gitStatus = null;
      gitLogRows = [];
      gitPaintSig = "";
      gitToolSig = "";
      paintGitList(true);
      return;
    }
    if (gitRefreshing) {
      gitRefreshAgain = true;
      return;
    }
    gitRefreshing = true;
    const req = (gitReq += 1);
    try {
      const data = await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/git`);
      if (req !== gitReq || chatId !== activeWorkspaceId()) return;
      gitStatus = data && data.repo ? data : { repo: false, files: [], has_creds: Boolean(data && data.has_creds), error: data && data.error };
      if (gitStatus.repo && (!inFlight || !gitLogRows.length)) {
        try {
          const log = await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/git/log`);
          if (req !== gitReq || chatId !== activeWorkspaceId()) return;
          gitLogRows = Array.isArray(log.commits) ? log.commits : [];
        } catch {
          gitLogRows = [];
        }
      } else if (!gitStatus.repo) {
        gitLogRows = [];
      }
    } catch (err) {
      if (req !== gitReq || chatId !== activeWorkspaceId()) return;
      gitStatus = {
        repo: false,
        files: [],
        error: (err && err.message) || "Could not load git status.",
      };
    } finally {
      gitRefreshing = false;
      if (req === gitReq && chatId === activeWorkspaceId()) {
        paintGitList();
      }
      if (gitRefreshAgain) {
        gitRefreshAgain = false;
        refreshGit();
      }
    }
  }

  async function gitPromptToken() {
    const token = await TabbyUI.promptModal({
      title: "Git remote token",
      text: "HTTPS personal access token. Stored only in this workspace jail.",
      label: "Token",
      type: "password",
      autocomplete: "off",
      yes: "Save",
    });
    return token || "";
  }

  async function runGitAction(action, extra) {
    const chatId = activeWorkspaceId();
    if (!chatId) return null;
    const body = Object.assign({ action }, extra || {});
    const data = await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/git`, {
      method: "POST",
      body,
    });
    if (data && data.needs_auth) {
      const token = await gitPromptToken();
      if (!token) throw new Error(data.error || "A personal access token is required.");
      await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/git`, {
        method: "POST",
        body: { action: "creds", token },
      });
      return runGitAction(action, extra);
    }
    if (data && data.repo) gitStatus = data;
    if (data && Array.isArray(data.files)) gitStatus = data;
    return data;
  }

  async function gitCommit(stageAll) {
    const message = String(gitCommitMsg || "").trim();
    if (!message) {
      gitFocusMessage = true;
      const wasOpen = gitOpen;
      if (!wasOpen) setGitOpen(true);
      if (wasOpen) focusGitMessage();
      return;
    }
    const files = (gitStatus && gitStatus.files) || [];
    const staged = files.some((row) => row.staged);
    const stagePaths = stageAll || !staged ? files.map((row) => row.path) : [];
    if (!stageAll && !staged && stagePaths.length) {
      const ok = await TabbyUI.confirmModal({
        title: "Commit all changes",
        text: "Nothing is staged. Stage all changes and commit?",
        yes: "Commit all",
        no: "Cancel",
      });
      if (!ok) return;
    }
    await withGitBusy(stageAll ? "commit-all" : "commit", async () => {
      if (stagePaths.length) await runGitAction("stage", { paths: stagePaths });
      await runGitAction("commit", { message });
      gitCommitMsg = "";
      await refreshGit();
    });
  }

  async function gitHandle(act, path, staged) {
    if (act === "open" && path) {
      openGitDiff(path, Boolean(staged));
      return;
    }
    if (gitBusy) return;
    try {
      if (act === "clone") {
        await cloneGitRepo();
        return;
      }
      if (act === "toggle" && path) {
        await withGitBusy("toggle", async () => {
          const row = (gitStatus && gitStatus.files || []).find((item) => item.path === path);
          await runGitAction(row && row.staged ? "unstage" : "stage", { paths: [path] });
          await refreshGit();
        });
        return;
      }
      if ((act === "stage" || act === "unstage") && path) {
        await withGitBusy("toggle", async () => {
          await runGitAction(act, { paths: [path] });
          await refreshGit();
        });
        return;
      }
      if (act === "stage-all" || act === "unstage-all") {
        const files = (gitStatus && gitStatus.files) || [];
        const paths = act === "stage-all"
          ? files.filter((row) => row.unstaged || !row.staged).map((row) => row.path)
          : files.filter((row) => row.staged).map((row) => row.path);
        if (!paths.length) return;
        await withGitBusy(act, async () => {
          await runGitAction(act === "stage-all" ? "stage" : "unstage", { paths });
          await refreshGit();
        });
        return;
      }
      if (act === "creds") {
        const token = await gitPromptToken();
        if (!token) return;
        await withGitBusy("creds", async () => {
          await runGitAction("creds", { token });
          await refreshGit();
        });
        return;
      }
      if (act === "init" || act === "fetch" || act === "pull" || act === "push" || act === "sync" || act === "clear-creds" || act === "refresh") {
        if (act === "refresh") {
          await withGitBusy("refresh", async () => {
            await refreshGit();
          });
          return;
        }
        if (act === "sync") {
          await withGitBusy("sync", async () => {
            await runGitAction("pull");
            await runGitAction("push");
            await refreshGit();
          });
          return;
        }
        await withGitBusy(act, async () => {
          await runGitAction(act);
          if (act === "init") await refreshFiles();
          else await refreshGit();
        });
        return;
      }
      if (act === "commit" || act === "commit-all") {
        await gitCommit(act === "commit-all");
        return;
      }
      if (act === "branch") {
        const name = await TabbyUI.promptModal({
          title: "Branch",
          text: "Checkout an existing branch, or create a new one.",
          label: "Branch name",
          value: (gitStatus && gitStatus.branch) || "",
          yes: "Checkout",
        });
        if (!name) return;
        const current = gitStatus && gitStatus.branch;
        if (name === current) return;
        await withGitBusy("checkout", async () => {
          try {
            await runGitAction("checkout", { name });
          } catch (err) {
            await runGitAction("checkout", { name, create: true });
          }
          await refreshGit();
        });
      }
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  function chatFolderName(chat) {
    return chatMode(chat) === "chat" ? String(chat.folder || "").trim() : "";
  }

  function saveExtraFolders() {
    const used = new Set();
    store.chats.forEach((chat) => {
      const name = chatFolderName(chat);
      if (name) used.add(name);
    });
    extraFolders = extraFolders.filter((name) => name && !used.has(name));
    patchPrefs({ extraFolders });
  }

  function knownFolders() {
    const names = new Set(extraFolders);
    store.chats.forEach((chat) => {
      const name = chatFolderName(chat);
      if (name) names.add(name);
    });
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  function folderExpanded(name) {
    if (Object.prototype.hasOwnProperty.call(folderOpen, name)) return folderOpen[name] !== false;
    return true;
  }

  function setFolderOpen(name, open) {
    folderOpen[name] = Boolean(open);
    renderSidebar();
  }

  function setAllFoldersOpen(open) {
    const next = Boolean(open);
    knownFolders().forEach((name) => {
      folderOpen[name] = next;
    });
    renderSidebar();
  }

  async function promptNewFolder(assignId) {
    const name = await TabbyUI.promptModal({
      title: "New folder",
      text: "Name for this group of chats.",
      value: "",
      yes: "Create",
    });
    const folder = String(name || "").trim().slice(0, 80);
    if (!folder) return;
    const id = assignId || store.activeId;
    const chat = store.chats.find((item) => item.id === id);
    if (chat && chatMode(chat) === "chat") setChatFolder(id, folder);
    else if (!extraFolders.includes(folder)) {
      extraFolders.push(folder);
      saveExtraFolders();
      renderSidebar();
    }
  }

  async function renameChatFolder(oldName) {
    const next = await TabbyUI.promptModal({
      title: "Rename folder",
      text: "New folder name.",
      value: oldName,
      yes: "Rename",
    });
    const name = String(next || "").trim().slice(0, 80);
    if (!name || name === oldName) return;
    store.chats.forEach((chat) => {
      if (chatFolderName(chat) === oldName) chat.folder = name;
    });
    extraFolders = extraFolders.map((item) => (item === oldName ? name : item));
    if (folderOpen[oldName] != null) {
      folderOpen[name] = folderOpen[oldName];
      delete folderOpen[oldName];
    }
    saveExtraFolders();
    persist();
    renderSidebar();
  }

  function setChatFolder(id, folder) {
    const chat = store.chats.find((item) => item.id === id);
    if (!chat || chatMode(chat) !== "chat") return;
    const name = String(folder || "").trim().slice(0, 80);
    if (name) chat.folder = name;
    else delete chat.folder;
    saveExtraFolders();
    persist();
    renderSidebar();
  }

  async function openChange(path) {
    if (!path) return;
    filesSelected = path;
    filesFocusDir = fileDir(path);
    await refreshHistory();
    if (filesHistory.length) openHistoryTab(path, filesHistory[0]);
    else openFileTab(path);
  }

  function historyTabKey(path, id) {
    return `__history__/${id}/${path}`;
  }

  function isHistoryTab(tab) {
    return Boolean(tab && tab.kind === "diff");
  }

  function isGitTab(tab) {
    return Boolean(tab && tab.git);
  }

  function isPreviewPath(path) {
    return path === PREVIEW_TAB;
  }

  function isPreviewTab(tab) {
    return Boolean(tab && (tab.kind === "preview" || tab.path === PREVIEW_TAB));
  }

  function selectedPathFromTab(path) {
    if (isPreviewPath(path)) return "";
    const tab = findTab(path);
    if (isHistoryTab(tab)) return tab.filePath || "";
    return path || "";
  }

  function activeHistoryId() {
    const tab = activeTabRow();
    return isHistoryTab(tab) ? tab.revId : "";
  }

  function paintFilesHistory() {
    if (!filesHistoryList) return;
    paintHistoryPane();
    if (!filesSelected) {
      filesHistoryList.innerHTML =
        '<p class="muted chat-files-empty">Select a file to see its history.</p>';
      return;
    }
    if (filesHistoryPath !== filesSelected) {
      filesHistoryList.innerHTML = '<p class="muted chat-files-empty">Loading…</p>';
      return;
    }
    if (!filesHistory.length) {
      filesHistoryList.innerHTML =
        '<p class="muted chat-files-empty">No history yet. Edits keep a version here.</p>';
      return;
    }
    const openId = activeHistoryId();
    const frag = document.createDocumentFragment();
    filesHistory.forEach((row) => {
      const item = document.createElement("div");
      item.className = "chat-history" + (row.id === openId ? " is-active" : "");
      item.dataset.id = row.id;
      item.innerHTML =
        `<button type="button" class="chat-history-open" data-history="open" title="Compare to the latest file">${TabbyUI.escapeHtml(timeLabel(row.ts))}</button>` +
        `<span class="chat-file-size">${TabbyUI.escapeHtml(TabbyUI.formatBytes(row.bytes))}</span>` +
        `<span class="chat-file-tools">` +
        `<button type="button" class="btn ghost chat-icon" data-history="restore" aria-label="Restore this version" title="Restore this version">↺</button>` +
        `</span>`;
      frag.appendChild(item);
    });
    filesHistoryList.replaceChildren(frag);
  }

  async function refreshHistory() {
    const chatId = activeWorkspaceId();
    const path = filesSelected;
    if (!path || activeMode() !== "code" || !chatId) {
      filesHistory = [];
      filesHistoryPath = "";
      paintFilesHistory();
      return;
    }
    const req = (filesHistoryReq += 1);
    try {
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/history?path=${encodeURIComponent(path)}`
      );
      if (req !== filesHistoryReq || chatId !== activeWorkspaceId() || filesSelected !== path) return;
      filesHistory = Array.isArray(data.versions) ? data.versions : [];
      filesHistoryPath = path;
    } catch {
      if (req !== filesHistoryReq || chatId !== activeWorkspaceId()) return;
      filesHistory = [];
      filesHistoryPath = path;
    }
    paintFilesHistory();
  }

  // Past this many characters the editor drops the highlight overlay; retinting
  // a huge file on every keystroke costs more than the colour is worth.
  const HIGHLIGHT_LIMIT = 120_000;

  function fileLang(path) {
    return window.TabbyHighlight ? window.TabbyHighlight.pathLanguage(path) : "";
  }

  function looksLikeTextBytes(bytes) {
    const raw = bytes || new Uint8Array();
    if (!raw.length) return true;
    for (let i = 0; i < raw.length; i += 1) {
      if (raw[i] === 0) return false;
    }
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      return false;
    }
    let weird = 0;
    for (let i = 0; i < raw.length; i += 1) {
      const b = raw[i];
      if (b < 32 && b !== 9 && b !== 10 && b !== 13) weird += 1;
    }
    return weird / raw.length < 0.02;
  }

  function formatHexDump(bytes) {
    const raw = bytes || new Uint8Array();
    const lines = ["Offset    00 01 02 03 04 05 06 07  08 09 0A 0B 0C 0D 0E 0F  ASCII"];
    const n = raw.length;
    for (let i = 0; n === 0 ? i === 0 : i < n; i += 16) {
      const cells = [];
      let ascii = "";
      for (let j = 0; j < 16; j += 1) {
        if (i + j < n) {
          const b = raw[i + j];
          cells.push(b.toString(16).padStart(2, "0"));
          ascii += b >= 32 && b < 127 ? String.fromCharCode(b) : ".";
        } else {
          cells.push("  ");
        }
      }
      const hex = `${cells.slice(0, 8).join(" ")}  ${cells.slice(8).join(" ")}`;
      lines.push(`${i.toString(16).padStart(8, "0")}  ${hex}  |${ascii}|`);
      if (n === 0) break;
    }
    return lines.join("\n");
  }

  function fillHexDump(root, tab) {
    const pre = root && root.querySelector(".chat-hex");
    if (pre) pre.textContent = tab && tab.hex ? tab.hex : "";
  }

  function editorLangLabel(tab, view) {
    if (isHistoryTab(tab)) return "vs previous";
    const suffix = fileSuffix(tab.path).replace(/^\./, "");
    if (view === "image" || tab.kind === "image" || IMAGE_SUFFIXES.has(fileSuffix(tab.path))) {
      if (suffix === "jpg" || suffix === "jpeg") return "jpeg";
      return suffix || "image";
    }
    if (view === "hex") return "hex";
    if (view === "binary") return suffix || "binary";
    return fileLang(tab.path) || (window.TabbyMonaco ? window.TabbyMonaco.languageFor(tab.path) : "");
  }

  function fileHighlight(path, text) {
    return window.TabbyHighlight
      ? window.TabbyHighlight.highlight(fileLang(path), text)
      : TabbyUI.escapeHtml(text);
  }

  function findTab(path) {
    return openTabs.find((tab) => tab.path === path) || null;
  }

  function activeTabRow() {
    return activeTab ? findTab(activeTab) : null;
  }

  function editorBox() {
    return editorPane ? editorPane.querySelector(".chat-files-edit") : null;
  }

  function tabLabel(tab) {
    if (isPreviewTab(tab)) return "Preview";
    if (isGitTab(tab)) {
      const base = (tab.filePath || tab.path).split("/").pop() || "file";
      return `${base} · git`;
    }
    if (isHistoryTab(tab)) {
      const base = (tab.filePath || tab.path).split("/").pop() || "file";
      return `${base} · ${timeLabel(tab.revTs)}`;
    }
    const base = tab.path.split("/").pop() || tab.path;
    const clash = openTabs.some((other) => other !== tab && (other.path.split("/").pop() || "") === base);
    return clash ? tab.path : base;
  }

  function confirmDropEdits(path) {
    return TabbyUI.confirmModal({
      title: "Discard changes?",
      text: `${path} has edits you have not saved.`,
      yes: "Discard",
      no: "Keep editing",
    });
  }

  function editorTabForHost(hostHint, pathHint) {
    let tab = activeTabRow();
    const focused = hostHint || (window.TabbyMonaco && window.TabbyMonaco.focusedHost
      ? window.TabbyMonaco.focusedHost()
      : "");
    if (focused === "split" && splitPath) tab = findTab(splitPath) || tab;
    if (pathHint) tab = findTab(pathHint) || tab;
    return { tab, focused };
  }

  /** Keep the live editor buffer in the tab so a re-render or tab switch restores it. */
  function stashEditor(hostHint, pathHint) {
    const { tab, focused } = editorTabForHost(hostHint, pathHint);
    if (!tab || isPreviewTab(tab)) return;
    if (window.TabbyMonaco && window.TabbyMonaco.getEditor(focused)) {
      tab.text = window.TabbyMonaco.getValue(focused);
      tab.caret = window.TabbyMonaco.getCaret(focused);
      return;
    }
    const box = editorBox();
    if (!box) return;
    tab.text = box.value;
    tab.scrollTop = box.scrollTop;
    tab.scrollLeft = box.scrollLeft;
    tab.caret = [box.selectionStart, box.selectionEnd];
  }

  function makeStageTab(opts) {
    const item = document.createElement("div");
    item.className = "chat-tab" + (opts.active ? " is-active" : "") + (opts.dirty ? " is-dirty" : "") + (opts.collapsed ? " is-collapsed" : "");
    item.dataset.tab = opts.path;
    item.draggable = true;
    item.innerHTML = opts.html;
    return item;
  }

  function paintTabs() {
    if (!tabsBar) return;
    const split = stageSplit();
    const show = activeMode() === "code" && openTabs.length > 0;
    const torn = Boolean(split.torn);
    tabsBar.hidden = !show || torn;
    if (codeTabsBar) codeTabsBar.hidden = !show || !torn;
    if (chatTabsBar) chatTabsBar.hidden = !show || !torn || !split.showLog;
    if (!show) {
      tabsBar.replaceChildren();
      if (codeTabsBar) codeTabsBar.replaceChildren();
      if (chatTabsBar) chatTabsBar.replaceChildren();
      return;
    }
    const chatFrag = document.createDocumentFragment();
    const codeFrag = document.createDocumentFragment();
    const collapsed = (split.fold && !chatOpen) || split.previewAsTab;
    const chatActive = torn ? Boolean(split.showLog) : !activeTab;
    const canFocus = split.fold && chatOpen && Boolean(activeTab);
    const chatTitle = collapsed ? "Show chat" : canFocus ? "Show chat beside the file" : "Chat";
    const hideBtn = split.fold && chatOpen
      ? '<button type="button" class="chat-tab-close is-keep" data-chat-hide aria-label="Hide chat" title="Hide chat">×</button>'
      : "";
    chatFrag.appendChild(makeStageTab({
      path: "",
      active: chatActive,
      collapsed,
      html: `<button type="button" class="chat-tab-open" title="${chatTitle}">Chat</button>` + hideBtn,
    }));
    const paintOne = (tab, frag) => {
      const name = TabbyUI.escapeHtml(tabLabel(tab));
      const title = isPreviewTab(tab) ? "Preview" : TabbyUI.escapeHtml(tab.path);
      frag.appendChild(makeStageTab({
        path: tab.path,
        active: tab.path === activeTab,
        dirty: Boolean(tab.dirty),
        html:
          `<button type="button" class="chat-tab-open" title="${title}">${name}</button>` +
          `<button type="button" class="chat-tab-close" data-tab-close aria-label="Close ${name}">×</button>`,
      }));
    };
    const fileFrag = torn ? codeFrag : chatFrag;
    openTabs.forEach((tab) => {
      if (!isPreviewTab(tab)) paintOne(tab, fileFrag);
    });
    const preview = findTab(PREVIEW_TAB);
    if (preview) paintOne(preview, fileFrag);
    if (torn) {
      tabsBar.replaceChildren();
      if (chatTabsBar) chatTabsBar.replaceChildren(chatFrag);
      if (codeTabsBar) codeTabsBar.replaceChildren(codeFrag);
    } else {
      tabsBar.replaceChildren(chatFrag);
      if (chatTabsBar) chatTabsBar.replaceChildren();
      if (codeTabsBar) codeTabsBar.replaceChildren();
    }
  }

  function paintBreadcrumb() {
    if (!breadcrumbEl) return;
    const tab = activeTabRow();
    if (!tab || isPreviewTab(tab) || isHistoryTab(tab) || !tab.path) {
      breadcrumbEl.innerHTML = "";
      breadcrumbEl.hidden = true;
      return;
    }
    breadcrumbEl.hidden = false;
    const parts = tab.path.split("/");
    const frag = document.createDocumentFragment();
    parts.forEach((part, i) => {
      if (i > 0) {
        const sep = document.createElement("span");
        sep.className = "sep";
        sep.textContent = "/";
        frag.appendChild(sep);
      }
      const span = document.createElement("span");
      const isLast = i === parts.length - 1;
      span.className = "crumb";
      span.textContent = part;
      if (!isLast) {
        const dir = parts.slice(0, i + 1).join("/");
        span.addEventListener("click", () => {
          folderAncestors(dir + "/x").forEach((d) => filesOpenFolders.add(d));
          filesOpenFolders.add(dir);
          filesFocusDir = dir;
          if (!filesOpen) setFilesOpen(true);
          paintFilesTree();
          requestAnimationFrame(() => {
            const node = filesTree && filesTree.querySelector(`[data-path="${CSS.escape(dir)}"]`);
            if (node) node.scrollIntoView({ block: "nearest" });
          });
        });
      }
      frag.appendChild(span);
    });
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    frag.appendChild(spacer);
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn ghost chat-icon chat-file-close";
    closeBtn.dataset.fileClose = tab.path;
    closeBtn.setAttribute("aria-label", "Close file");
    closeBtn.title = "Close file";
    closeBtn.textContent = "×";
    frag.appendChild(closeBtn);
    breadcrumbEl.replaceChildren(frag);
  }

  function paintEditorHead() {
    if (!editorPane) return;
    const tab = activeTabRow();
    if (!tab) return;
    const size = editorPane.querySelector(".chat-editor-size");
    if (size) size.textContent = TabbyUI.formatBytes(tab.size);
    const note = editorPane.querySelector(".chat-editor-note");
    if (note) note.textContent = tab.gone && !tab.note ? "This file is no longer in the project." : tab.note;
    const save = editorPane.querySelector("[data-edit='save']");
    if (save) {
      save.disabled = !tab.dirty || tab.busy;
      save.textContent = tab.busy ? "Saving" : tab.dirty ? "Save" : "Saved";
    }
    const revert = editorPane.querySelector("[data-edit='revert']");
    if (revert) revert.hidden = !tab.dirty;
    paintCropReadout(tab);
    const apply = editorPane.querySelector("[data-edit='crop-apply']");
    if (apply) {
      const box = tab.cropBox;
      apply.disabled = tab.busy || !box || box.w < 1 || box.h < 1;
      apply.textContent = tab.busy ? "Cropping" : "Apply";
    }
    paintPunchHead(tab);
    paintResizeHead(tab);
  }

  /** A reload keeps showing the text it already has instead of flashing. */
  function tabView(tab) {
    if (isHistoryTab(tab)) {
      return tab.state === "loading" && tab.rev > 0 ? "diff" : tab.state;
    }
    return tab.state === "loading" && tab.rev > 0 ? "ready" : tab.state;
  }

  function editorSpinnerHtml() {
    return (
      '<div class="chat-editor-spinner-host" role="status" aria-label="Loading">' +
      '<span class="chat-editor-file-icon" aria-hidden="true">📄</span>' +
      '<span class="chat-editor-spinner" aria-hidden="true"></span>' +
      "</div>"
    );
  }

  function editorBodyHtml(tab, view) {
    if (view === "image") {
      const src = `${fileUrl(activeWorkspaceId(), tab.path)}&v=${tab.size}`;
      const img = `<img alt="" src="${TabbyUI.escapeHtml(src)}" />`;
      if (tab.punching) {
        return (
          `<div class="chat-editor-body is-image is-punch"><div class="chat-punch-stage">${img}` +
          '<canvas class="chat-punch-canvas" data-punch-canvas></canvas>' +
          '<div class="chat-punch-marquee" hidden data-punch-marquee></div></div></div>'
        );
      }
      if (tab.resizing) {
        const handles = ["nw", "n", "ne", "w", "e", "sw", "s", "se"]
          .map((name) => `<button type="button" class="chat-crop-handle" data-resize-handle="${name}" aria-label="Resize ${name}"></button>`)
          .join("");
        return (
          `<div class="chat-editor-body is-image is-resize"><div class="chat-image-stage chat-resize-stage">${img}` +
          `<div class="chat-resize-box" data-resize-box>${handles}</div></div></div>`
        );
      }
      if (!tab.cropping) {
        return `<div class="chat-editor-body is-image"><div class="chat-image-stage">${img}</div></div>`;
      }
      const handles = ["nw", "n", "ne", "w", "e", "sw", "s", "se"]
        .map((name) => `<button type="button" class="chat-crop-handle" data-crop-handle="${name}" aria-label="Resize ${name}"></button>`)
        .join("");
      return (
        `<div class="chat-editor-body is-image is-crop"><div class="chat-crop-stage">${img}` +
        '<div class="chat-crop-shade" data-crop-shade="n"></div>' +
        '<div class="chat-crop-shade" data-crop-shade="s"></div>' +
        '<div class="chat-crop-shade" data-crop-shade="e"></div>' +
        '<div class="chat-crop-shade" data-crop-shade="w"></div>' +
        `<div class="chat-crop-box" data-crop-box>${handles}</div></div></div>`
      );
    }
    if (view === "hex") {
      const note = tab.hexTruncated
        ? `<p class="muted">Showing first ${TabbyUI.formatBytes(HEX_RENDER_MAX_BYTES)} of ${TabbyUI.formatBytes(tab.size)}.</p>`
        : "";
      return `<div class="chat-editor-body is-hex">${note}<pre class="chat-hex"></pre></div>`;
    }
    if (view === "binary") {
      return '<div class="chat-editor-body"><p class="muted">This file is too large to preview. Download it to open it.</p></div>';
    }
    if (view === "error") {
      return '<div class="chat-editor-body"><p class="muted">Could not read this file.</p></div>';
    }
    if (view !== "ready" && view !== "diff") {
      return `<div class="chat-editor-body is-loading">${editorSpinnerHtml()}</div>`;
    }
    if (!window.TabbyMonaco) {
      // The host has to exist or mountMonaco returns before ensureMonaco()
      // and this skeleton stays on screen forever.
      return (
        '<div class="chat-editor-body is-monaco"><div class="code-monaco">' +
        '<div class="editor-skeleton">' +
        '<div class="skeleton-line" style="width:60%"></div>' +
        '<div class="skeleton-line" style="width:80%"></div>' +
        '<div class="skeleton-line" style="width:45%"></div>' +
        '<div class="skeleton-line" style="width:70%"></div>' +
        '<div class="skeleton-line" style="width:55%"></div>' +
        '</div><p class="muted">Loading editor…</p></div></div>'
      );
    }
    const spin = window.monaco ? "" : editorSpinnerHtml();
    return `<div class="chat-editor-body is-monaco"><div class="code-monaco">${spin}</div></div>`;
  }

  function renderEditorPane() {
    if (!editorPane) return;
    const tab = activeTabRow();
    if (!tab) return;
    // Code turns repaint the listing every 600 ms; only rebuild when the file,
    // its state, or a reloaded revision actually changed, so typing survives.
    const view = tabView(tab);
    const key = `${activeWorkspaceId()}|${tab.path}|${view}|${tab.rev}|${tab.cropping ? "crop" : tab.punching ? "punch" : tab.resizing ? "resize" : ""}`;
    if (editorPane.dataset.key === key) {
      paintEditorHead();
      return;
    }
    editorPane.dataset.key = key;
    const title = isHistoryTab(tab) ? tab.filePath || tab.path : tab.path;
    const lang = editorLangLabel(tab, view);
    const tools =
      view === "ready" || view === "diff"
        ? (view === "diff"
            ? '<button type="button" class="btn ghost" data-edit="restore">Restore old</button>'
            :           '<button type="button" class="btn ghost" data-edit="compare">Changes</button>') +
          '<button type="button" class="btn ghost" data-edit="revert" hidden>Revert</button>' +
          (/\.md$/i.test(tab.path || "") ? '<button type="button" class="btn ghost" data-edit="md-preview">Preview</button>' : "") +
          '<button type="button" class="btn ghost" data-edit="split">Split</button>' +
          '<button type="button" class="btn primary" data-edit="save" disabled>Saved</button>'
        : view === "image" && !isHistoryTab(tab)
          ? (tab.cropping
              ? '<span class="chat-crop-readout" data-crop-readout></span>' +
                '<button type="button" class="btn ghost" data-edit="crop-cancel">Cancel</button>' +
                '<button type="button" class="btn primary" data-edit="crop-apply">Apply</button>'
              : tab.punching
                ? '<span class="chat-crop-readout" data-punch-readout></span>' +
                  '<button type="button" class="btn ghost" data-edit="punch-cancel">Cancel</button>' +
                  '<button type="button" class="btn primary" data-edit="punch-apply">Make transparent</button>'
                : tab.resizing
                  ? '<span class="chat-crop-readout" data-resize-readout></span>' +
                    '<button type="button" class="btn ghost" data-edit="resize-cancel">Cancel</button>' +
                    '<button type="button" class="btn primary" data-edit="resize-apply">Apply</button>'
                  : '<button type="button" class="btn ghost" data-edit="crop">Crop</button>' +
                    '<button type="button" class="btn ghost" data-edit="resize">Resize</button>' +
                    '<button type="button" class="btn ghost" data-edit="punch">Make transparent</button>')
          : "";
    editorPane.innerHTML =
      '<div class="chat-editor-head">' +
      `<strong>${TabbyUI.escapeHtml(title)}</strong>` +
      '<span class="chat-editor-size"></span>' +
      (lang ? `<span class="chat-editor-lang">${TabbyUI.escapeHtml(lang)}</span>` : "") +
      '<span class="spacer"></span>' +
      (isHistoryTab(tab)
        ? ""
        : '<button type="button" class="btn ghost chat-icon" data-edit="download" aria-label="Download file" title="Download">↓</button>') +
      tools +
      (tab.path && !isPreviewTab(tab) && !isHistoryTab(tab)
        ? ""
        : '<button type="button" class="btn ghost chat-icon chat-file-close" data-edit="close" aria-label="Close file" title="Close file">×</button>') +
      "</div>" +
      (view === "image" && tab.punching
        ? '<div class="chat-punch-bar">' +
          "<span>Click a color or drag a box to erase. Click again to add more.</span>" +
          `<label class="chat-punch-tol">Tolerance <input type="range" min="0" max="80" value="${tab.punchTolerance ?? 28}" data-punch-tolerance /></label>` +
          '<button type="button" class="btn ghost" data-edit="punch-contiguous">Connected</button>' +
          "</div>"
        : view === "image" && tab.resizing
          ? '<div class="chat-resize-bar">' +
            '<label class="chat-resize-dim">Width <input type="number" min="1" max="8192" inputmode="numeric" data-resize-w /></label>' +
            '<label class="chat-resize-dim">Height <input type="number" min="1" max="8192" inputmode="numeric" data-resize-h /></label>' +
            '<button type="button" class="btn ghost" data-edit="resize-lock" aria-pressed="false">Lock aspect</button>' +
            "</div>"
          : "") +
      editorBodyHtml(tab, view) +
      '<p class="muted chat-editor-note"></p>';
    fillHexDump(editorPane, tab);
    mountMonaco(tab, view);
    if (view === "image" && tab.cropping) mountCropOverlay(tab);
    if (view === "image" && tab.punching) mountPunchOverlay(tab);
    if (view === "image" && tab.resizing) mountResizePreview(tab);
    paintEditorHead();
  }

  function onMonacoChange(text, host, pathHint) {
    let tab = activeTabRow();
    if (host === "split" && splitPath) tab = findTab(splitPath) || tab;
    if (pathHint) tab = findTab(pathHint) || tab;
    if (!tab) return;
    tab.text = text;
    queueDrafts();
    const path = isHistoryTab(tab) ? tab.filePath : tab.path;
    if (window.TabbyLsp && path) window.TabbyLsp.didChange(path, text);
    const next = text !== String(tab.original || "");
    if (next === tab.dirty) {
      paintEditorHead();
      return;
    }
    tab.dirty = next;
    tab.note = "";
    if (next && path) noteChange(path);
    paintEditorHead();
    paintTabs();
    paintFilesChanges();
  }

  function monacoLoadErrorHtml(message) {
    const detail = message ? `<p class="muted">${TabbyUI.escapeHtml(message)}</p>` : "";
    return (
      `<div class="chat-editor-body"><p class="muted">Code editor failed to load.</p>${detail}` +
      '<button type="button" class="btn" data-edit="retry-editor">Retry</button></div>'
    );
  }

  function remountEditor() {
    if (editorPane) editorPane.dataset.key = "";
    renderEditorPane();
  }

  function mountMonaco(tab, view) {
    const host = editorPane.querySelector(".code-monaco");
    if (!host) return;
    const doMount = () => {
      if (!window.TabbyMonaco) return;
      window.TabbyMonaco.onChange(onMonacoChange);
      window.TabbyMonaco.onSave((host, path) => saveTab(host, path));
      const path = isHistoryTab(tab) ? tab.filePath || tab.path : tab.path;
      const pending =
        view === "diff"
          ? window.TabbyMonaco.showDiff(host, {
              path,
              original: tab.oldText || "",
              modified: tab.text || tab.original || "",
            })
          : window.TabbyMonaco.showFile(host, {
              path,
              text: tab.text || "",
              caret: tab.caret,
              line: tab.revealLine,
            });
      if (tab.revealLine) tab.revealLine = 0;
      Promise.resolve(pending).catch((err) => {
        const body = editorPane.querySelector(".chat-editor-body");
        if (body) body.outerHTML = monacoLoadErrorHtml(err && err.message);
      });
    };
    if (window.TabbyMonaco) {
      doMount();
    } else {
      TabbyCodeEditor.ensureMonaco().then(doMount).catch((err) => {
        const body = editorPane.querySelector(".chat-editor-body");
        if (body) body.outerHTML = monacoLoadErrorHtml(err && err.message);
      });
    }
  }

  function syncEditorScroll() {
    const box = editorBox();
    if (!box) return;
    const pre = editorPane.querySelector(".code-hl");
    const gutter = editorPane.querySelector(".code-edit-gutter");
    if (pre) {
      pre.scrollTop = box.scrollTop;
      pre.scrollLeft = box.scrollLeft;
    }
    if (gutter) gutter.scrollTop = box.scrollTop;
  }

  function paintHighlight() {
    const tab = activeTabRow();
    const box = editorBox();
    if (!tab || !box) return;
    const wrap = editorPane.querySelector(".code-edit");
    const text = box.value;
    const gutter = editorPane.querySelector(".code-edit-gutter");
    if (gutter) {
      const lines = text.split("\n").length;
      if (gutter.dataset.lines !== String(lines)) {
        gutter.dataset.lines = String(lines);
        let acc = "";
        for (let n = 1; n <= lines; n += 1) acc += `${n}\n`;
        gutter.textContent = acc;
      }
    }
    const code = editorPane.querySelector(".code-hl code");
    if (code && wrap && !wrap.classList.contains("is-plain")) {
      // The trailing newline keeps the overlay as tall as the textarea.
      code.innerHTML = `${fileHighlight(tab.path, text)}\n`;
    }
    if (gutter && editorFindHits.length) {
      const marks = new Set(editorFindHits.map(([start]) => text.slice(0, start).split("\n").length));
      gutter.querySelectorAll(".is-find-line").forEach((node) => node.classList.remove("is-find-line"));
      // Gutter is plain text; a data attr is enough for CSS line tint via box-shadow later.
      gutter.dataset.findLines = [...marks].join(",");
    } else if (gutter) {
      gutter.dataset.findLines = "";
    }
    syncEditorScroll();
  }

  let highlightFrame = 0;

  function queueHighlight() {
    if (highlightFrame) return;
    highlightFrame = requestAnimationFrame(() => {
      highlightFrame = 0;
      paintHighlight();
    });
  }

  function ensureTabLoaded(tab) {
    if (!tab || isPreviewTab(tab) || tab.state !== "loading" || tab.loading) return;
    if (isGitTab(tab)) {
      const chatId = activeWorkspaceId();
      tab.loading = true;
      const staged = tab.staged ? "1" : "";
      TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/git/diff?path=${encodeURIComponent(tab.filePath || "")}&staged=${staged}`
      )
        .then((data) => {
          tab.loading = false;
          if (chatId !== activeWorkspaceId() || !findTab(tab.path)) return;
          tab.oldText = String(data.original || "");
          tab.original = String(data.original || "");
          tab.text = String(data.modified || "");
          tab.state = "diff";
          tab.rev += 1;
          if (activeTab === tab.path) renderEditorPane();
          if (splitOpen && splitPath === tab.path) mountSplitEditor();
          paintTabs();
          paintGitList();
        })
        .catch(() => {
          tab.loading = false;
          if (chatId !== activeWorkspaceId() || !findTab(tab.path)) return;
          tab.state = "error";
          tab.rev += 1;
          if (activeTab === tab.path) renderEditorPane();
          if (splitOpen && splitPath === tab.path) mountSplitEditor();
        });
      return;
    }
    if (isHistoryTab(tab)) {
      const chatId = activeWorkspaceId();
      tab.loading = true;
      TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/history/rev?path=${encodeURIComponent(tab.filePath || "")}&id=${encodeURIComponent(tab.revId || "")}`
      )
        .then((data) => {
          tab.loading = false;
          if (chatId !== activeWorkspaceId() || !findTab(tab.path)) return;
          tab.diff = Array.isArray(data.diff) ? data.diff : [];
          tab.oldText = String(data.contents || "");
          tab.original = String(data.latest || "");
          tab.text = String(data.latest || "");
          tab.size = Number(data.bytes) || tab.size;
          tab.revTs = Number(data.ts) || tab.revTs;
          tab.state = "diff";
          tab.rev += 1;
          if (activeTab === tab.path) renderEditorPane();
          if (splitOpen && splitPath === tab.path) mountSplitEditor();
          paintTabs();
          paintFilesHistory();
        })
        .catch(() => {
          tab.loading = false;
          if (chatId !== activeWorkspaceId() || !findTab(tab.path)) return;
          tab.state = "error";
          tab.rev += 1;
          if (activeTab === tab.path) renderEditorPane();
          if (splitOpen && splitPath === tab.path) mountSplitEditor();
        });
      return;
    }
    if (tab.kind === "image") {
      tab.state = "image";
      return;
    }
    // Drafts restored after a reload omit listing metadata. A missing
    // `editable` must not hide unsaved text behind the binary stub.
    const suffix = fileSuffix(tab.path);
    const editable =
      tab.editable ||
      TEXT_SUFFIXES.has(suffix) ||
      (tab.dirty && typeof tab.text === "string");
    if (!editable) {
      const size = Number(tab.size) || 0;
      if (size > INSPECT_MAX_BYTES) {
        tab.state = "binary";
        tab.sniffed = "";
        return;
      }
      const chatId = activeWorkspaceId();
      tab.loading = true;
      fetch(fileUrl(chatId, tab.path), { credentials: "same-origin" })
        .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error("read"))))
        .then((buf) => {
          tab.loading = false;
          if (chatId !== activeWorkspaceId() || !findTab(tab.path)) return;
          if (buf.byteLength > INSPECT_MAX_BYTES) {
            tab.size = buf.byteLength;
            tab.state = "binary";
            tab.sniffed = "";
            tab.rev += 1;
            if (activeTab === tab.path) renderEditorPane();
            if (splitOpen && splitPath === tab.path) mountSplitEditor();
            return;
          }
          const bytes = new Uint8Array(buf);
          tab.size = bytes.length;
          if (BINARY_SUFFIXES.has(suffix) || !looksLikeTextBytes(bytes)) {
            const slice = bytes.length > HEX_RENDER_MAX_BYTES
              ? bytes.subarray(0, HEX_RENDER_MAX_BYTES)
              : bytes;
            tab.hex = formatHexDump(slice);
            tab.hexTruncated = bytes.length > HEX_RENDER_MAX_BYTES;
            tab.sniffed = "hex";
            tab.editable = false;
            tab.state = "hex";
          } else {
            const text = new TextDecoder("utf-8").decode(bytes);
            tab.original = text;
            if (tab.dirty && typeof tab.text === "string" && tab.text !== text) {
              tab.dirty = true;
            } else {
              tab.text = text;
              tab.dirty = false;
              tab.caret = null;
              tab.scrollTop = 0;
              tab.scrollLeft = 0;
            }
            tab.hex = "";
            tab.hexTruncated = false;
            tab.sniffed = "text";
            tab.editable = true;
            tab.kind = "text";
            tab.state = "ready";
          }
          tab.rev += 1;
          if (activeTab === tab.path) renderEditorPane();
          if (splitOpen && splitPath === tab.path) mountSplitEditor();
          paintTabs();
        })
        .catch(() => {
          tab.loading = false;
          if (chatId !== activeWorkspaceId() || !findTab(tab.path)) return;
          if (tab.dirty && typeof tab.text === "string") {
            tab.state = "ready";
            tab.gone = true;
          } else {
            tab.state = "error";
          }
          tab.rev += 1;
          if (activeTab === tab.path) renderEditorPane();
          if (splitOpen && splitPath === tab.path) mountSplitEditor();
        });
      return;
    }
    tab.editable = true;
    if (!tab.kind) tab.kind = "text";
    const chatId = activeWorkspaceId();
    tab.loading = true;
    fetch(fileUrl(chatId, tab.path), { credentials: "same-origin" })
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error("read"))))
      .then((text) => {
        tab.loading = false;
        if (chatId !== activeWorkspaceId() || !findTab(tab.path)) return;
        tab.original = text;
        if (tab.dirty && typeof tab.text === "string" && tab.text !== text) {
          tab.dirty = true;
        } else {
          tab.text = text;
          tab.dirty = false;
          tab.caret = null;
          tab.scrollTop = 0;
          tab.scrollLeft = 0;
        }
        tab.state = "ready";
        tab.rev += 1;
        if (activeTab === tab.path) renderEditorPane();
        if (splitOpen && splitPath === tab.path) mountSplitEditor();
        paintTabs();
      })
      .catch(() => {
        tab.loading = false;
        if (chatId !== activeWorkspaceId() || !findTab(tab.path)) return;
        if (tab.dirty && typeof tab.text === "string") {
          tab.state = "ready";
          tab.gone = true;
        } else {
          tab.state = "error";
        }
        tab.rev += 1;
        if (activeTab === tab.path) renderEditorPane();
        if (splitOpen && splitPath === tab.path) mountSplitEditor();
      });
  }

  function paintPreviewDock() {
    if (!previewTabBtn) return;
    const asTab = previewOpen && isPreviewTab(activeTabRow());
    previewTabBtn.textContent = asTab ? "Side" : "Tab";
    previewTabBtn.title = asTab ? "Show preview beside the editor" : "Open preview as a tab";
    previewTabBtn.setAttribute("aria-label", previewTabBtn.title);
  }

  function paintView() {
    const tab = activeTabRow();
    if (activeTab && !tab) activeTab = "";
    const split = stageSplit();
    const { code, previewAsTab, showEditor, showLog } = split;
    const logWasHidden = Boolean(logWrap && logWrap.hidden);
    shell.classList.toggle("is-chat-focus", !code && showLog);
    shell.classList.toggle("is-code-context", Boolean(split.torn) && showLog && (showEditor || split.dockedPreview));
    shell.classList.toggle("is-stage-split", Boolean(split.torn));
    shell.classList.toggle("is-chat-folded", split.fold && !chatOpen);
    if (!logWasHidden && !showLog) logScroll = log.scrollTop;
    if (logWrap) logWrap.hidden = !showLog;
    if (chatLogBar) chatLogBar.hidden = true;
    if (editorCol) editorCol.hidden = !showEditor;
    if (editorPane) editorPane.hidden = !showEditor;
    const showPreview = previewOpen && (previewAsTab || showEditor || Boolean(split.torn));
    if (previewPane) {
      previewPane.hidden = !showPreview;
      previewPane.classList.toggle("is-tab", previewAsTab);
    }
    if (codePane) codePane.hidden = !(code && (showEditor || showPreview));
    paintPreviewDock();
    paintChatLogToggle();
    const logChanged = logWasHidden === showLog;
    if (showEditor) {
      if (logWasHidden && showLog) restoreLogScroll();
      ensureTabLoaded(tab);
      renderEditorPane();
      if (splitOpen) {
        const other = findTab(splitPath);
        if (other) ensureTabLoaded(other);
        if (editorSplitPane) editorSplitPane.hidden = false;
        const handle = root.querySelector("#chat-split-resize");
        if (handle) handle.hidden = false;
        if (editorCol) editorCol.classList.add("has-split");
        mountSplitEditor();
      }
      if (logChanged) scheduleEditorLayout();
      return;
    }
    if (editorPane) editorPane.dataset.key = "";
    if (window.TabbyMonaco) window.TabbyMonaco.dispose();
    // display:none drops the scroll offset, so put the log back where it was.
    if (logWasHidden && showLog) restoreLogScroll();
  }

  function restoreLogScroll() {
    if (followLog) stickLog();
    else {
      log.scrollTop = logScroll;
      paintJump();
    }
  }

  function scheduleEditorLayout() {
    requestAnimationFrame(() => {
      if (window.TabbyMonaco) window.TabbyMonaco.layout();
    });
  }

  function paintTabsAndFiles() {
    paintFilesHead();
    paintFilesTree();
    paintFilesHistory();
    paintFilesChanges();
    paintTabs();
    paintBreadcrumb();
    paintView();
  }

  function activateTab(path) {
    if (activeTab === path) return;
    stashEditor();
    activeTab = path;
    if (!isPreviewPath(path)) {
      filesSelected = selectedPathFromTab(path);
      if (filesSelected) filesFocusDir = fileDir(filesSelected);
    }
    paintTabsAndFiles();
    if (!isPreviewPath(path)) refreshHistory();
  }

  function listingHas(path) {
    return filesListing.some((row) => row.path === path);
  }

  function resolveWorkspaceImage(hint, href) {
    const clean = String(hint || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (clean && listingHas(clean)) return clean;
    if (clean) {
      const webp = clean.replace(/\.(png|jpe?g|gif)$/i, ".webp");
      if (webp !== clean && listingHas(webp)) return webp;
      const png = clean.replace(/\.webp$/i, ".png");
      if (png !== clean && listingHas(png)) return png;
      const base = (clean.split("/").pop() || "").toLowerCase();
      const stem = base.replace(/\.[^.]+$/, "");
      const match = filesListing.find((row) => {
        if (row.kind !== "image") return false;
        const name = (row.path.split("/").pop() || "").toLowerCase();
        return name === base || name.replace(/\.[^.]+$/, "") === stem;
      });
      if (match) return match.path;
    }
    const fromHref = String(href || "").split(/[?#]/, 1)[0].split("/").pop() || "";
    if (fromHref && listingHas(fromHref)) return fromHref;
    const hrefMatch = filesListing.find((row) => (row.path.split("/").pop() || "") === fromHref);
    return hrefMatch ? hrefMatch.path : "";
  }

  async function openImageFromLink(link) {
    const hinted = (link.getAttribute("data-file") || "").trim();
    const href = link.getAttribute("href") || "";
    let path = resolveWorkspaceImage(hinted, href);
    if (!path || !filesListing.length) {
      await refreshFiles();
      path = resolveWorkspaceImage(hinted, href);
    }
    if (path) openFileTab(path);
  }

  function retargetCodeImageLinks(scope) {
    const root = scope && scope.querySelectorAll ? scope : log;
    if (!root || activeMode() !== "code") return;
    root.querySelectorAll(".md-image-link").forEach((link) => {
      const hinted = (link.getAttribute("data-file") || "").trim();
      const href = link.getAttribute("href") || "";
      const path = resolveWorkspaceImage(hinted, href);
      if (path) {
        link.setAttribute("data-file", path);
        const name = link.querySelector(".md-image-link-name");
        if (name && name.textContent !== path) name.textContent = path;
      }
      const img = link.querySelector(".md-image-link-thumb");
      const filePath = path || hinted;
      if (!img || !filePath || img.dataset.fallback) return;
      img.dataset.fallback = "1";
      img.addEventListener("error", () => {
        const chatId = activeWorkspaceId();
        if (!chatId) return;
        img.src = `${fileUrl(chatId, filePath)}&v=${Date.now()}`;
      }, { once: true });
    });
  }

  function openFileTab(path, opts) {
    const row = filesListing.find((item) => item.path === path);
    if (!row) return;
    stashEditor();
    if (!findTab(path)) {
      openTabs.push({
        path,
        size: Number(row.size) || 0,
        mtime: Number(row.mtime) || 0,
        kind: row.kind,
        editable: Boolean(row.editable),
        state: "loading",
        rev: 0,
        original: "",
        text: "",
        dirty: false,
        busy: false,
        note: "",
        gone: false,
        caret: null,
        scrollTop: 0,
        scrollLeft: 0,
      });
    }
    if (opts && opts.host === "split") {
      if (!splitOpen) {
        splitOpen = true;
        if (editorSplitPane) editorSplitPane.hidden = false;
        const handle = root.querySelector("#chat-split-resize");
        if (handle) handle.hidden = false;
        if (editorCol) editorCol.classList.add("has-split");
      }
      splitPath = path;
      if (opts.line) {
        const tab = findTab(path);
        if (tab) tab.revealLine = Number(opts.line) || 1;
      }
      paintTabsAndFiles();
      return;
    }
    activeTab = path;
    filesSelected = path;
    if (opts && opts.line) {
      const tab = findTab(path);
      if (tab) tab.revealLine = Number(opts.line) || 1;
    }
    paintTabsAndFiles();
    refreshHistory();
    if (narrowChat.matches && filesOpen) setFilesOpen(false);
  }

  function openHistoryTab(path, version) {
    const key = historyTabKey(path, version.id);
    stashEditor();
    if (!findTab(key)) {
      openTabs.push({
        path: key,
        filePath: path,
        revId: version.id,
        revTs: Number(version.ts) || 0,
        size: Number(version.bytes) || 0,
        kind: "diff",
        editable: false,
        state: "loading",
        rev: 0,
        original: "",
        text: "",
        diff: [],
        dirty: false,
        busy: false,
        note: "",
        gone: false,
        caret: null,
        scrollTop: 0,
        scrollLeft: 0,
      });
    }
    activeTab = key;
    filesSelected = path;
    paintTabsAndFiles();
    if (narrowChat.matches && filesOpen) setFilesOpen(false);
  }

  async function loadFileHistory(path) {
    const chatId = activeWorkspaceId();
    if (!path || activeMode() !== "code" || !chatId) return [];
    const data = await TabbyUI.api(
      `workspace/${encodeURIComponent(chatId)}/history?path=${encodeURIComponent(path)}`
    );
    return Array.isArray(data.versions) ? data.versions : [];
  }

  async function applyRestore(path, revId, options) {
    const data = await TabbyUI.api(
      `workspace/${encodeURIComponent(activeWorkspaceId())}/history/restore`,
      { method: "POST", body: { path, id: revId } }
    );
    const tab = findTab(path);
    if (tab) {
      tab.dirty = false;
      tab.state = "loading";
    }
    openTabs.forEach((item) => {
      if (isHistoryTab(item) && item.filePath === path) {
        item.state = "loading";
        item.rev += 1;
      }
    });
    applyListing(data);
    if (!options || options.open !== false) openFileTab(data.path || path);
    refreshHistory();
  }

  async function restoreHistory(path, revId) {
    if (!path || !revId) return;
    const gone = Boolean((filesListing.find((item) => item.path === path) || {}).missing);
    const yes = await TabbyUI.confirmModal({
      title: gone ? "Restore deleted file?" : "Restore this version?",
      text: gone
        ? `Restore “${path}” from History?`
        : `Replace “${path}” with this older version? The current file is kept in history.`,
      yes: "Restore",
      no: "Cancel",
    });
    if (!yes) return;
    try {
      await applyRestore(path, revId);
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function restoreDeletedFile(path) {
    const row = filesListing.find((item) => item.path === path);
    let revId = row && row.rev;
    if (!revId) {
      const versions = await loadFileHistory(path);
      revId = versions[0] && versions[0].id;
    }
    if (!revId) throw new Error("No history to restore for that file.");
    await restoreHistory(path, revId);
  }

  async function discardChange(path, options) {
    const opts = options || {};
    const clean = String(path || "").replace(/^\/+/, "");
    if (!clean) return false;
    const row = filesChanged.find((item) => item.path === clean);
    const tab = findTab(clean);
    const written = Boolean(row && row.written);
    if (!opts.skipConfirm) {
      const yes = await TabbyUI.confirmModal({
        title: "Discard changes?",
        text: written
          ? `Undo the last write to “${clean}”? The current file is kept in History.`
          : `Discard unsaved edits to “${clean}”?`,
        yes: "Discard",
        no: "Cancel",
      });
      if (!yes) return false;
    }
    try {
      if (written) {
        if (tab) tab.dirty = false;
        const versions = await loadFileHistory(clean);
        if (versions.length) {
          await applyRestore(clean, versions[0].id, { open: false });
        } else if (filesListing.some((item) => item.path === clean)) {
          await deleteProjectFile(clean, { skipConfirm: true });
        }
      } else if (tab && tab.dirty) {
        revertTabAt(clean);
      }
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
      return false;
    }
    dropChange(clean);
    return true;
  }

  async function discardAllChanges() {
    const rows = changeRows();
    if (!rows.length) return;
    const yes = await TabbyUI.confirmModal({
      title: "Discard all changes?",
      text: `Undo changes to ${rows.length} file${rows.length === 1 ? "" : "s"}? Unsaved edits and last writes are thrown away.`,
      yes: "Discard",
      no: "Cancel",
    });
    if (!yes) return;
    for (const row of rows) {
      await discardChange(row.path, { skipConfirm: true });
    }
  }

  async function closeTab(path) {
    if (isPreviewPath(path) || isPreviewTab(findTab(path))) {
      hidePreview();
      return;
    }
    const tab = findTab(path);
    if (!tab) return;
    if (activeTab === path) stashEditor();
    if (tab.dirty && !(await confirmDropEdits(tab.path))) return;
    const at = openTabs.indexOf(tab);
    if (at < 0) return;
    openTabs.splice(at, 1);
    if (activeTab === path) {
      const next = openTabs[at] || openTabs[at - 1] || null;
      activeTab = next ? next.path : "";
      filesSelected = isPreviewPath(activeTab) ? filesSelected : selectedPathFromTab(activeTab);
      if (editorPane) editorPane.dataset.key = "";
    }
    if (!openTabs.length) chatBeside = false;
    paintTabsAndFiles();
  }

  function resetTabs() {
    openTabs = [];
    activeTab = "";
    if (editorPane) editorPane.dataset.key = "";
    previewOpen = false;
    chatBeside = false;
    if (previewPane) {
      previewPane.hidden = true;
      previewPane.classList.remove("is-tab", "is-md");
    }
    clearBrowserTabs();
    if (filesPreviewBtn) filesPreviewBtn.classList.remove("is-on");
  }

  /** Fold a fresh listing into the open tabs: drop gone files, reload rewrites. */
  function syncTabs() {
    for (let i = openTabs.length - 1; i >= 0; i -= 1) {
      const tab = openTabs[i];
      if (isHistoryTab(tab) || isPreviewTab(tab)) continue;
      const row = filesListing.find((item) => item.path === tab.path);
      if (!row) {
        if (tab.dirty) tab.gone = true;
        else openTabs.splice(i, 1);
        continue;
      }
      tab.gone = false;
      tab.kind = row.kind;
      if (tab.sniffed === "text") tab.editable = true;
      else if (tab.sniffed === "hex") tab.editable = false;
      else tab.editable = Boolean(row.editable);
      const size = Number(row.size) || 0;
      const mtime = Number(row.mtime) || 0;
      if (size === tab.size && mtime === (Number(tab.mtime) || 0)) continue;
      tab.size = size;
      tab.mtime = mtime;
      // A code turn rewrote the file. Unsaved edits win until the user decides.
      if (!tab.dirty && !tab.busy) {
        tab.state = "loading";
        tab.sniffed = "";
      }
    }
    if (activeTab && !findTab(activeTab)) activeTab = "";
    // Keep a tree/history selection when Chat is showing so a deleted file
    // can still be restored from History.
    if (activeTab && !isPreviewPath(activeTab)) filesSelected = selectedPathFromTab(activeTab);
  }

  function paintFiles() {
    syncTabs();
    paintTabsAndFiles();
    refreshHistory();
    if (!inFlight) refreshGitSoon();
  }

  let cropDrag = null;
  let cropResize = null;

  function isImageTab(tab) {
    return Boolean(tab && (tab.kind === "image" || IMAGE_SUFFIXES.has(fileSuffix(tab.path))));
  }

  function clampCropBox(box, nw, nh) {
    let x = Math.round(box.x);
    let y = Math.round(box.y);
    let w = Math.round(box.w);
    let h = Math.round(box.h);
    if (w < 1) w = 1;
    if (h < 1) h = 1;
    if (x < 0) {
      w += x;
      x = 0;
    }
    if (y < 0) {
      h += y;
      y = 0;
    }
    if (x + w > nw) w = nw - x;
    if (y + h > nh) h = nh - y;
    if (w < 1) {
      w = 1;
      x = Math.max(0, Math.min(x, nw - 1));
    }
    if (h < 1) {
      h = 1;
      y = Math.max(0, Math.min(y, nh - 1));
    }
    return { x, y, w, h };
  }

  function resizeCropBox(origin, handle, dx, dy, natural, square) {
    const nw = natural.w;
    const nh = natural.h;
    if (handle === "move") {
      const w = origin.w;
      const h = origin.h;
      return {
        x: Math.round(Math.max(0, Math.min(origin.x + dx, nw - w))),
        y: Math.round(Math.max(0, Math.min(origin.y + dy, nh - h))),
        w,
        h,
      };
    }
    let x = origin.x;
    let y = origin.y;
    let w = origin.w;
    let h = origin.h;
    const east = handle.includes("e");
    const west = handle.includes("w");
    const north = handle.includes("n");
    const south = handle.includes("s");
    if (east) w = origin.w + dx;
    if (west) {
      x = origin.x + dx;
      w = origin.w - dx;
    }
    if (south) h = origin.h + dy;
    if (north) {
      y = origin.y + dy;
      h = origin.h - dy;
    }
    if (w < 1) {
      x = east ? origin.x + origin.w - 1 : origin.x;
      w = 1;
    }
    if (h < 1) {
      y = south ? origin.y + origin.h - 1 : origin.y;
      h = 1;
    }
    if (square) {
      const side = Math.max(1, Math.round(Math.max(Math.abs(w), Math.abs(h))));
      if (west) x = origin.x + origin.w - side;
      else if (!east) x = origin.x + (origin.w - side) / 2;
      if (north) y = origin.y + origin.h - side;
      else if (!south) y = origin.y + (origin.h - side) / 2;
      w = side;
      h = side;
    }
    return clampCropBox({ x, y, w, h }, nw, nh);
  }

  function paintCropReadout(tab) {
    const readout = editorPane && editorPane.querySelector("[data-crop-readout]");
    if (!readout || !tab || !tab.cropBox) return;
    const natural = tab.cropNatural;
    const box = tab.cropBox;
    readout.textContent = natural
      ? `${box.w} × ${box.h} of ${natural.w} × ${natural.h}`
      : `${box.w} × ${box.h}`;
  }

  function paintCropOverlay(tab) {
    const body = editorPane && editorPane.querySelector(".chat-editor-body.is-crop");
    if (!body || !tab || !tab.cropBox) return;
    const img = body.querySelector("img");
    const boxEl = body.querySelector("[data-crop-box]");
    if (!img || !boxEl || !img.naturalWidth) return;
    const sx = img.clientWidth / img.naturalWidth;
    const sy = img.clientHeight / img.naturalHeight;
    const { x, y, w, h } = tab.cropBox;
    boxEl.style.left = `${x * sx}px`;
    boxEl.style.top = `${y * sy}px`;
    boxEl.style.width = `${Math.max(1, w * sx)}px`;
    boxEl.style.height = `${Math.max(1, h * sy)}px`;
    const n = body.querySelector('[data-crop-shade="n"]');
    const s = body.querySelector('[data-crop-shade="s"]');
    const e = body.querySelector('[data-crop-shade="e"]');
    const west = body.querySelector('[data-crop-shade="w"]');
    if (n) {
      n.style.left = "0";
      n.style.top = "0";
      n.style.right = "0";
      n.style.height = `${Math.max(0, y * sy)}px`;
    }
    if (s) {
      s.style.left = "0";
      s.style.top = `${(y + h) * sy}px`;
      s.style.right = "0";
      s.style.bottom = "0";
    }
    if (west) {
      west.style.left = "0";
      west.style.top = `${y * sy}px`;
      west.style.width = `${Math.max(0, x * sx)}px`;
      west.style.height = `${Math.max(0, h * sy)}px`;
    }
    if (e) {
      e.style.left = `${(x + w) * sx}px`;
      e.style.top = `${y * sy}px`;
      e.style.right = "0";
      e.style.height = `${Math.max(0, h * sy)}px`;
    }
    paintCropReadout(tab);
    const apply = editorPane.querySelector("[data-edit='crop-apply']");
    if (apply) {
      apply.disabled = tab.busy || w < 1 || h < 1;
      apply.textContent = tab.busy ? "Cropping" : "Apply";
    }
  }

  function defaultCropBox(nw, nh) {
    const insetX = Math.max(1, Math.round(nw * 0.08));
    const insetY = Math.max(1, Math.round(nh * 0.08));
    return clampCropBox(
      { x: insetX, y: insetY, w: nw - insetX * 2, h: nh - insetY * 2 },
      nw,
      nh
    );
  }

  function mountCropOverlay(tab) {
    if (cropResize) {
      cropResize.disconnect();
      cropResize = null;
    }
    const body = editorPane && editorPane.querySelector(".chat-editor-body.is-crop");
    if (!body || !tab) return;
    const stage = body.querySelector(".chat-crop-stage");
    const img = body.querySelector("img");
    if (!stage || !img) return;

    const ready = () => {
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      if (!nw || !nh) return;
      tab.cropNatural = { w: nw, h: nh };
      if (!tab.cropBox) tab.cropBox = defaultCropBox(nw, nh);
      paintCropOverlay(tab);
    };
    if (img.complete && img.naturalWidth) ready();
    else img.addEventListener("load", ready, { once: true });

    if (typeof ResizeObserver === "function") {
      cropResize = new ResizeObserver(() => paintCropOverlay(tab));
      cropResize.observe(img);
    }

    const naturalFromClient = (clientX, clientY) => {
      const rect = img.getBoundingClientRect();
      const width = rect.width || 1;
      const height = rect.height || 1;
      return {
        x: ((clientX - rect.left) / width) * (img.naturalWidth || 1),
        y: ((clientY - rect.top) / height) * (img.naturalHeight || 1),
      };
    };

    stage.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || tab.busy) return;
      const handleEl = event.target.closest("[data-crop-handle]");
      const onBox = event.target.closest("[data-crop-box]");
      const natural = tab.cropNatural;
      if (!natural) return;
      event.preventDefault();
      stage.setPointerCapture(event.pointerId);
      const at = naturalFromClient(event.clientX, event.clientY);
      if (!handleEl && !onBox) {
        const x = Math.round(Math.max(0, Math.min(at.x, natural.w - 1)));
        const y = Math.round(Math.max(0, Math.min(at.y, natural.h - 1)));
        tab.cropBox = { x, y, w: 1, h: 1 };
        cropDrag = {
          tab,
          handle: "se",
          start: { x, y },
          origin: { ...tab.cropBox },
        };
        paintCropOverlay(tab);
        return;
      }
      cropDrag = {
        tab,
        handle: handleEl ? handleEl.dataset.cropHandle : "move",
        start: at,
        origin: { ...tab.cropBox },
      };
    });
    stage.addEventListener("pointermove", (event) => {
      if (!cropDrag || cropDrag.tab !== tab || !tab.cropNatural) return;
      const at = naturalFromClient(event.clientX, event.clientY);
      tab.cropBox = resizeCropBox(
        cropDrag.origin,
        cropDrag.handle,
        at.x - cropDrag.start.x,
        at.y - cropDrag.start.y,
        tab.cropNatural,
        event.shiftKey
      );
      paintCropOverlay(tab);
    });
    const endDrag = (event) => {
      if (!cropDrag || cropDrag.tab !== tab) return;
      cropDrag = null;
      try {
        stage.releasePointerCapture(event.pointerId);
      } catch {
        /* already released */
      }
    };
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);
  }

  function beginCrop(tab) {
    if (!tab || !isImageTab(tab) || isHistoryTab(tab)) return;
    clearPunchState(tab);
    clearResizeState(tab);
    dropSizeDrag();
    if (punchResize) {
      punchResize.disconnect();
      punchResize = null;
    }
    tab.cropping = true;
    tab.cropBox = null;
    tab.cropNatural = null;
    tab.note = "";
    if (editorPane) editorPane.dataset.key = "";
    renderEditorPane();
  }

  function beginCropPath(path) {
    openFileTab(path);
    const tab = findTab(path);
    if (tab) beginCrop(tab);
  }

  function cancelCrop(tab) {
    if (!tab || !tab.cropping) return;
    tab.cropping = false;
    tab.cropBox = null;
    tab.cropNatural = null;
    tab.note = "";
    cropDrag = null;
    if (editorPane) editorPane.dataset.key = "";
    renderEditorPane();
  }

  async function applyCrop(tab) {
    if (!tab || !tab.cropping || tab.busy || !tab.cropBox) return;
    const { x, y, w, h } = tab.cropBox;
    if (w < 1 || h < 1) return;
    const chatId = activeWorkspaceId();
    const path = tab.path;
    tab.busy = true;
    tab.note = "";
    paintEditorHead();
    try {
      const data = await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/crop`, {
        method: "POST",
        body: { path, x, y, width: w, height: h },
      });
      if (chatId !== activeWorkspaceId()) return;
      tab.busy = false;
      tab.cropping = false;
      tab.cropBox = null;
      tab.cropNatural = null;
      cropDrag = null;
      applyListing(data);
      const live = findTab(path) || tab;
      const saved = filesListing.find((item) => item.path === path);
      live.size = saved ? Number(saved.size) || Number(data.bytes) || live.size : Number(data.bytes) || live.size;
      live.state = "image";
      live.rev += 1;
      live.note = "Cropped.";
      reloadPreviewIfNeeded();
      if (editorPane) editorPane.dataset.key = "";
      paintTabsAndFiles();
    } catch (err) {
      tab.busy = false;
      tab.note = err.message;
      paintEditorHead();
    }
  }

  const RESIZE_MAX = 8192;
  let sizeDrag = null;
  let sizeObs = null;

  function dropSizeDrag() {
    sizeDrag = null;
    if (sizeObs) {
      sizeObs.disconnect();
      sizeObs = null;
    }
  }

  function clearResizeState(tab) {
    if (!tab) return;
    tab.resizing = false;
    tab.resizeW = null;
    tab.resizeH = null;
    tab.resizeNatural = null;
    sizeDrag = null;
  }

  function resizeDim(value) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return 0;
    return Math.max(1, Math.min(RESIZE_MAX, n));
  }

  function applyResizeHandle(origin, handle, dx, dy, lock) {
    const east = handle.includes("e");
    const west = handle.includes("w");
    const north = handle.includes("n");
    const south = handle.includes("s");
    const dw = east ? dx : west ? -dx : 0;
    const dh = south ? dy : north ? -dy : 0;
    if (lock && origin.w && origin.h) {
      const useWidth = east || west
        ? !(north || south) || Math.abs(dw / origin.w) >= Math.abs(dh / origin.h)
        : false;
      if (useWidth) {
        const w = resizeDim(origin.w + dw);
        return { w, h: resizeDim((w * origin.h) / origin.w) };
      }
      const h = resizeDim(origin.h + dh);
      return { w: resizeDim((h * origin.w) / origin.h), h };
    }
    return {
      w: dw ? resizeDim(origin.w + dw) : origin.w,
      h: dh ? resizeDim(origin.h + dh) : origin.h,
    };
  }

  function resizeChanged(tab) {
    const natural = tab && tab.resizeNatural;
    const w = Number(tab && tab.resizeW);
    const h = Number(tab && tab.resizeH);
    if (!natural || w < 1 || h < 1) return false;
    return w !== natural.w || h !== natural.h;
  }

  function paintResizePreview(tab) {
    const stage = editorPane && editorPane.querySelector(".chat-resize-stage");
    if (!stage || !tab || !tab.resizeW || !tab.resizeH) return;
    stage.style.setProperty("--resize-w", String(tab.resizeW));
    stage.style.setProperty("--resize-h", String(tab.resizeH));
    stage.style.aspectRatio = `${tab.resizeW} / ${tab.resizeH}`;
  }

  function paintResizeHead(tab) {
    if (!tab || !tab.resizing) return;
    const readout = editorPane && editorPane.querySelector("[data-resize-readout]");
    const natural = tab.resizeNatural;
    const w = tab.resizeW;
    const h = tab.resizeH;
    if (readout) {
      readout.textContent = natural && w && h
        ? `${w} × ${h} of ${natural.w} × ${natural.h}`
        : w && h ? `${w} × ${h}` : "";
    }
    const apply = editorPane && editorPane.querySelector("[data-edit='resize-apply']");
    if (apply) {
      apply.disabled = tab.busy || !resizeChanged(tab);
      apply.textContent = tab.busy ? "Resizing" : "Apply";
    }
    const lock = editorPane && editorPane.querySelector("[data-edit='resize-lock']");
    if (lock) {
      const on = tab.resizeLock === true;
      lock.classList.toggle("is-on", on);
      lock.setAttribute("aria-pressed", on ? "true" : "false");
      lock.textContent = on ? "Unlock aspect" : "Lock aspect";
    }
    const wIn = editorPane && editorPane.querySelector("[data-resize-w]");
    const hIn = editorPane && editorPane.querySelector("[data-resize-h]");
    if (wIn && document.activeElement !== wIn && w) wIn.value = String(w);
    if (hIn && document.activeElement !== hIn && h) hIn.value = String(h);
    paintResizePreview(tab);
  }

  function setResizeNatural(tab, nw, nh) {
    if (!tab || !nw || !nh) return;
    tab.resizeNatural = { w: nw, h: nh };
    if (!tab.resizeW || !tab.resizeH) {
      tab.resizeW = nw;
      tab.resizeH = nh;
    }
    paintResizeHead(tab);
  }

  function setResizeWidth(tab, value) {
    if (!tab || !tab.resizing) return;
    const prevW = tab.resizeW;
    const prevH = tab.resizeH;
    const w = resizeDim(value);
    tab.resizeW = w;
    if (tab.resizeLock === true && prevW && prevH) {
      tab.resizeH = resizeDim((w * prevH) / prevW);
    }
    paintResizeHead(tab);
  }

  function setResizeHeight(tab, value) {
    if (!tab || !tab.resizing) return;
    const prevW = tab.resizeW;
    const prevH = tab.resizeH;
    const h = resizeDim(value);
    tab.resizeH = h;
    if (tab.resizeLock === true && prevW && prevH) {
      tab.resizeW = resizeDim((h * prevW) / prevH);
    }
    paintResizeHead(tab);
  }

  function toggleResizeLock(tab) {
    if (!tab || !tab.resizing) return;
    tab.resizeLock = tab.resizeLock !== true;
    paintResizeHead(tab);
  }

  function mountResizePreview(tab) {
    dropSizeDrag();
    const body = editorPane && editorPane.querySelector(".chat-editor-body.is-resize");
    if (!body || !tab) return;
    const stage = body.querySelector(".chat-resize-stage");
    const img = body.querySelector("img");
    if (!stage || !img) return;
    const ready = () => setResizeNatural(tab, img.naturalWidth, img.naturalHeight);
    if (img.complete && img.naturalWidth) ready();
    else img.addEventListener("load", ready, { once: true });
    paintResizePreview(tab);
    if (typeof ResizeObserver === "function") {
      sizeObs = new ResizeObserver(() => paintResizePreview(tab));
      sizeObs.observe(stage);
    }
    const onSizeMove = (event) => {
      if (!sizeDrag || sizeDrag.tab !== tab) return;
      const lock = event.shiftKey ? tab.resizeLock !== true : tab.resizeLock === true;
      const next = applyResizeHandle(
        sizeDrag.origin,
        sizeDrag.handle,
        (event.clientX - sizeDrag.start.x) / sizeDrag.scaleX,
        (event.clientY - sizeDrag.start.y) / sizeDrag.scaleY,
        lock
      );
      tab.resizeW = next.w;
      tab.resizeH = next.h;
      paintResizeHead(tab);
    };
    const onSizeEnd = (event) => {
      if (!sizeDrag || sizeDrag.tab !== tab) return;
      const el = sizeDrag.el;
      sizeDrag = null;
      if (!el) return;
      try {
        el.releasePointerCapture(event.pointerId);
      } catch {
        /* already released */
      }
    };
    for (const handleEl of stage.querySelectorAll("[data-resize-handle]")) {
      handleEl.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || tab.busy || !tab.resizeW || !tab.resizeH) return;
        event.preventDefault();
        event.stopPropagation();
        handleEl.setPointerCapture(event.pointerId);
        const rect = stage.getBoundingClientRect();
        sizeDrag = {
          tab,
          el: handleEl,
          handle: handleEl.dataset.resizeHandle,
          start: { x: event.clientX, y: event.clientY },
          origin: { w: tab.resizeW, h: tab.resizeH },
          scaleX: (rect.width || 1) / tab.resizeW,
          scaleY: (rect.height || 1) / tab.resizeH,
        };
      });
      handleEl.addEventListener("pointermove", onSizeMove);
      handleEl.addEventListener("pointerup", onSizeEnd);
      handleEl.addEventListener("pointercancel", onSizeEnd);
    }
  }

  function beginResize(tab) {
    if (!tab || !isImageTab(tab) || isHistoryTab(tab)) return;
    clearPunchState(tab);
    if (punchResize) {
      punchResize.disconnect();
      punchResize = null;
    }
    tab.cropping = false;
    tab.cropBox = null;
    tab.cropNatural = null;
    cropDrag = null;
    if (cropResize) {
      cropResize.disconnect();
      cropResize = null;
    }
    tab.resizing = true;
    tab.resizeW = null;
    tab.resizeH = null;
    tab.resizeNatural = null;
    tab.resizeLock = false;
    tab.note = "";
    if (editorPane) editorPane.dataset.key = "";
    renderEditorPane();
  }

  function beginResizePath(path) {
    openFileTab(path);
    const tab = findTab(path);
    if (tab) beginResize(tab);
  }

  function cancelResize(tab) {
    if (!tab || !tab.resizing) return;
    clearResizeState(tab);
    dropSizeDrag();
    tab.note = "";
    if (editorPane) editorPane.dataset.key = "";
    renderEditorPane();
  }

  async function applyResize(tab) {
    if (!tab || !tab.resizing || tab.busy || !resizeChanged(tab)) return;
    const w = resizeDim(tab.resizeW);
    const h = resizeDim(tab.resizeH);
    const chatId = activeWorkspaceId();
    const path = tab.path;
    tab.busy = true;
    tab.note = "";
    paintEditorHead();
    try {
      const data = await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/resize`, {
        method: "POST",
        body: { path, width: w, height: h },
      });
      if (chatId !== activeWorkspaceId()) return;
      tab.busy = false;
      clearResizeState(tab);
      dropSizeDrag();
      applyListing(data);
      const live = findTab(path) || tab;
      const saved = filesListing.find((item) => item.path === path);
      live.size = saved ? Number(saved.size) || Number(data.bytes) || live.size : Number(data.bytes) || live.size;
      live.state = "image";
      live.rev += 1;
      live.note = data.dimensions ? `Resized to ${data.dimensions.replace("x", " × ")}.` : "Resized.";
      reloadPreviewIfNeeded();
      if (editorPane) editorPane.dataset.key = "";
      paintTabsAndFiles();
    } catch (err) {
      tab.busy = false;
      tab.note = err.message;
      paintEditorHead();
    }
  }

  const PUNCH_TOLERANCE_DEFAULT = 28;
  let punchDrag = null;
  let punchResize = null;

  function punchSelectionCount(tab) {
    return (tab && tab.punchCount) || 0;
  }

  function clearPunchState(tab) {
    if (!tab) return;
    tab.punching = false;
    tab.punchSeeds = [];
    tab.punchBoxes = [];
    tab.punchNatural = null;
    tab.punchSource = null;
    tab.punchMask = null;
    tab.punchCount = 0;
    punchDrag = null;
  }

  function paintPunchHead(tab) {
    if (!tab || !tab.punching) return;
    const readout = editorPane && editorPane.querySelector("[data-punch-readout]");
    if (readout) {
      const n = punchSelectionCount(tab);
      readout.textContent = n ? `${n.toLocaleString()} px selected` : "No selection";
    }
    const apply = editorPane && editorPane.querySelector("[data-edit='punch-apply']");
    if (apply) {
      apply.disabled = tab.busy || punchSelectionCount(tab) < 1;
      apply.textContent = tab.busy ? "Saving" : "Make transparent";
    }
    const slider = editorPane && editorPane.querySelector("[data-punch-tolerance]");
    if (slider && Number(slider.value) !== Number(tab.punchTolerance)) {
      slider.value = String(tab.punchTolerance ?? PUNCH_TOLERANCE_DEFAULT);
    }
    const toggle = editorPane && editorPane.querySelector("[data-edit='punch-contiguous']");
    if (toggle) {
      const on = tab.punchContiguous !== false;
      toggle.classList.toggle("is-on", on);
      toggle.setAttribute("aria-pressed", on ? "true" : "false");
      toggle.textContent = on ? "Connected" : "All matching";
    }
  }

  function colorDist2(data, index, r, g, b) {
    const dr = data[index] - r;
    const dg = data[index + 1] - g;
    const db = data[index + 2] - b;
    return dr * dr + dg * dg + db * db;
  }

  function dilatePunchMask(mask, width, height) {
    const out = new Uint8Array(mask);
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        if (!mask[row + x]) continue;
        if (x) out[row + x - 1] = 1;
        if (x + 1 < width) out[row + x + 1] = 1;
        if (y) out[row - width + x] = 1;
        if (y + 1 < height) out[row + width + x] = 1;
      }
    }
    return out;
  }

  function rebuildPunchMask(tab) {
    const source = tab && tab.punchSource;
    if (!source) {
      if (tab) tab.punchCount = 0;
      return;
    }
    const { width, height, data } = source;
    const mask = new Uint8Array(width * height);
    const tol = Number(tab.punchTolerance);
    const tol2 = (Number.isFinite(tol) ? tol : PUNCH_TOLERANCE_DEFAULT) ** 2;
    const contiguous = tab.punchContiguous !== false;
    const seeds = Array.isArray(tab.punchSeeds) ? tab.punchSeeds : [];
    const boxes = Array.isArray(tab.punchBoxes) ? tab.punchBoxes : [];

    const matches = (x, y, r, g, b) => {
      const i = (y * width + x) * 4;
      if (data[i + 3] < 8) return false;
      return colorDist2(data, i, r, g, b) <= tol2;
    };

    const flood = (sx, sy) => {
      if (sx < 0 || sy < 0 || sx >= width || sy >= height) return;
      const start = (sy * width + sx) * 4;
      if (data[start + 3] < 8) return;
      const r = data[start];
      const g = data[start + 1];
      const b = data[start + 2];
      if (contiguous) {
        const queue = [[sx, sy]];
        for (let q = 0; q < queue.length; q += 1) {
          const x = queue[q][0];
          const y = queue[q][1];
          const index = y * width + x;
          if (mask[index] || !matches(x, y, r, g, b)) continue;
          mask[index] = 1;
          if (x) queue.push([x - 1, y]);
          if (x + 1 < width) queue.push([x + 1, y]);
          if (y) queue.push([x, y - 1]);
          if (y + 1 < height) queue.push([x, y + 1]);
        }
        return;
      }
      for (let y = 0; y < height; y += 1) {
        const row = y * width;
        for (let x = 0; x < width; x += 1) {
          if (matches(x, y, r, g, b)) mask[row + x] = 1;
        }
      }
    };

    seeds.forEach((seed) => flood(Math.round(seed.x), Math.round(seed.y)));
    boxes.forEach((box) => {
      const x0 = Math.max(0, Math.round(box.x));
      const y0 = Math.max(0, Math.round(box.y));
      const x1 = Math.min(width, Math.round(box.x + box.w));
      const y1 = Math.min(height, Math.round(box.y + box.h));
      if (x1 <= x0 || y1 <= y0) return;
      for (let y = y0; y < y1; y += 1) {
        const row = y * width;
        for (let x = x0; x < x1; x += 1) {
          if (data[(row + x) * 4 + 3] >= 8) mask[row + x] = 1;
        }
      }
    });

    let punched = 0;
    for (let i = 0; i < mask.length; i += 1) if (mask[i]) punched += 1;
    const grown = punched ? dilatePunchMask(mask, width, height) : mask;
    if (grown !== mask) {
      punched = 0;
      for (let i = 0; i < grown.length; i += 1) if (grown[i]) punched += 1;
    }
    tab.punchMask = grown;
    tab.punchCount = punched;
  }

  function paintPunchOverlay(tab) {
    const body = editorPane && editorPane.querySelector(".chat-editor-body.is-punch");
    if (!body || !tab) return;
    const img = body.querySelector("img");
    const canvas = body.querySelector("[data-punch-canvas]");
    if (!img || !canvas || !img.clientWidth || !tab.punchSource) return;
    const { width, height, data } = tab.punchSource;
    const mask = tab.punchMask;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const preview = ctx.createImageData(width, height);
    preview.data.set(data);
    if (mask) {
      const out = preview.data;
      for (let i = 0, p = 0; i < mask.length; i += 1, p += 4) {
        if (mask[i]) out[p + 3] = 0;
      }
    }
    ctx.putImageData(preview, 0, 0);
    canvas.style.width = `${img.clientWidth}px`;
    canvas.style.height = `${img.clientHeight}px`;
    paintPunchHead(tab);
  }

  async function imageDataFromUrl(url) {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) throw new Error("Could not read that image.");
    const blob = await res.blob();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(blob);
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      ctx.drawImage(bitmap, 0, 0);
      if (bitmap.close) bitmap.close();
    } else {
      const href = URL.createObjectURL(blob);
      try {
        const image = await new Promise((resolve, reject) => {
          const node = new Image();
          node.onload = () => resolve(node);
          node.onerror = () => reject(new Error("Could not read that image."));
          node.src = href;
        });
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        ctx.drawImage(image, 0, 0);
      } finally {
        URL.revokeObjectURL(href);
      }
    }
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  }

  function mountPunchOverlay(tab) {
    if (punchResize) {
      punchResize.disconnect();
      punchResize = null;
    }
    const body = editorPane && editorPane.querySelector(".chat-editor-body.is-punch");
    if (!body || !tab) return;
    const stage = body.querySelector(".chat-punch-stage");
    const img = body.querySelector("img");
    const marquee = body.querySelector("[data-punch-marquee]");
    if (!stage || !img) return;

    const chatId = activeWorkspaceId();
    const path = tab.path;
    const src = fileUrl(chatId, path);
    imageDataFromUrl(`${src}${src.includes("?") ? "&" : "?"}v=${tab.size || 0}`)
      .then((pixels) => {
        if (activeWorkspaceId() !== chatId || !tab.punching || tab.path !== path) return;
        tab.punchSource = pixels;
        tab.punchNatural = { w: pixels.width, h: pixels.height };
        rebuildPunchMask(tab);
        paintPunchOverlay(tab);
      })
      .catch((err) => {
        if (activeWorkspaceId() !== chatId || tab.path !== path) return;
        tab.note = err.message || "Could not read that image.";
        paintEditorHead();
      });

    if (img.complete && img.naturalWidth) paintPunchOverlay(tab);
    else img.addEventListener("load", () => paintPunchOverlay(tab), { once: true });
    if (typeof ResizeObserver === "function") {
      punchResize = new ResizeObserver(() => paintPunchOverlay(tab));
      punchResize.observe(img);
    }

    const naturalFromClient = (clientX, clientY) => {
      const rect = img.getBoundingClientRect();
      const width = rect.width || 1;
      const height = rect.height || 1;
      const nw = (tab.punchNatural && tab.punchNatural.w) || img.naturalWidth || 1;
      const nh = (tab.punchNatural && tab.punchNatural.h) || img.naturalHeight || 1;
      return {
        x: ((clientX - rect.left) / width) * nw,
        y: ((clientY - rect.top) / height) * nh,
        rect,
        nw,
        nh,
      };
    };

    const paintMarquee = (a, b, natural) => {
      if (!marquee || !natural) return;
      const sx = (img.clientWidth || 1) / natural.nw;
      const sy = (img.clientHeight || 1) / natural.nh;
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const w = Math.abs(b.x - a.x);
      const h = Math.abs(b.y - a.y);
      marquee.hidden = w < 1 && h < 1;
      marquee.style.left = `${x * sx}px`;
      marquee.style.top = `${y * sy}px`;
      marquee.style.width = `${Math.max(1, w * sx)}px`;
      marquee.style.height = `${Math.max(1, h * sy)}px`;
    };

    stage.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || tab.busy || !tab.punchSource) return;
      event.preventDefault();
      stage.setPointerCapture(event.pointerId);
      const at = naturalFromClient(event.clientX, event.clientY);
      punchDrag = { tab, start: at, last: at };
      paintMarquee(at, at, at);
    });
    stage.addEventListener("pointermove", (event) => {
      if (!punchDrag || punchDrag.tab !== tab) return;
      const at = naturalFromClient(event.clientX, event.clientY);
      punchDrag.last = at;
      paintMarquee(punchDrag.start, at, at);
    });
    const endDrag = (event) => {
      if (!punchDrag || punchDrag.tab !== tab) return;
      const start = punchDrag.start;
      const last = punchDrag.last || start;
      punchDrag = null;
      if (marquee) marquee.hidden = true;
      try {
        stage.releasePointerCapture(event.pointerId);
      } catch {
        /* already released */
      }
      const nw = start.nw;
      const nh = start.nh;
      const x0 = Math.round(Math.max(0, Math.min(start.x, last.x, nw - 1)));
      const y0 = Math.round(Math.max(0, Math.min(start.y, last.y, nh - 1)));
      const x1 = Math.round(Math.min(nw, Math.max(start.x, last.x) + 1));
      const y1 = Math.round(Math.min(nh, Math.max(start.y, last.y) + 1));
      const w = Math.max(1, x1 - x0);
      const h = Math.max(1, y1 - y0);
      const dx = (last.x - start.x) * ((img.clientWidth || 1) / nw);
      const dy = (last.y - start.y) * ((img.clientHeight || 1) / nh);
      if (Math.hypot(dx, dy) < 6) {
        tab.punchSeeds = (tab.punchSeeds || []).concat({ x: x0, y: y0 });
      } else {
        tab.punchBoxes = (tab.punchBoxes || []).concat({ x: x0, y: y0, w, h });
      }
      tab.note = "";
      rebuildPunchMask(tab);
      paintPunchOverlay(tab);
    };
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);
  }

  function beginPunch(tab) {
    if (!tab || !isImageTab(tab) || isHistoryTab(tab)) return;
    tab.cropping = false;
    tab.cropBox = null;
    tab.cropNatural = null;
    cropDrag = null;
    if (cropResize) {
      cropResize.disconnect();
      cropResize = null;
    }
    clearResizeState(tab);
    dropSizeDrag();
    tab.punching = true;
    tab.punchSeeds = [];
    tab.punchBoxes = [];
    tab.punchNatural = null;
    tab.punchSource = null;
    tab.punchMask = null;
    tab.punchCount = 0;
    if (tab.punchTolerance == null) tab.punchTolerance = PUNCH_TOLERANCE_DEFAULT;
    if (tab.punchContiguous == null) tab.punchContiguous = true;
    tab.note = "";
    if (editorPane) editorPane.dataset.key = "";
    renderEditorPane();
  }

  function beginPunchPath(path) {
    openFileTab(path);
    const tab = findTab(path);
    if (tab) beginPunch(tab);
  }

  function cancelPunch(tab) {
    if (!tab || !tab.punching) return;
    clearPunchState(tab);
    tab.note = "";
    if (punchResize) {
      punchResize.disconnect();
      punchResize = null;
    }
    if (editorPane) editorPane.dataset.key = "";
    renderEditorPane();
  }

  function setPunchTolerance(tab, value) {
    if (!tab || !tab.punching) return;
    const next = Math.max(0, Math.min(80, Number(value)));
    if (!Number.isFinite(next) || next === tab.punchTolerance) return;
    tab.punchTolerance = next;
    rebuildPunchMask(tab);
    paintPunchOverlay(tab);
  }

  function togglePunchContiguous(tab) {
    if (!tab || !tab.punching) return;
    tab.punchContiguous = tab.punchContiguous === false;
    rebuildPunchMask(tab);
    paintPunchOverlay(tab);
  }

  async function applyPunch(tab) {
    if (!tab || !tab.punching || tab.busy || punchSelectionCount(tab) < 1) return;
    const chatId = activeWorkspaceId();
    const path = tab.path;
    tab.busy = true;
    tab.note = "";
    paintEditorHead();
    try {
      const data = await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/punch`, {
        method: "POST",
        body: {
          path,
          seeds: tab.punchSeeds || [],
          boxes: (tab.punchBoxes || []).map((box) => ({
            x: box.x,
            y: box.y,
            width: box.w,
            height: box.h,
          })),
          tolerance: tab.punchTolerance ?? PUNCH_TOLERANCE_DEFAULT,
          contiguous: tab.punchContiguous !== false,
        },
      });
      if (chatId !== activeWorkspaceId()) return;
      const written = data.path || path;
      tab.busy = false;
      clearPunchState(tab);
      if (punchResize) {
        punchResize.disconnect();
        punchResize = null;
      }
      if (written !== path) retargetPath(path, written);
      applyListing(data);
      const live = findTab(written) || tab;
      const saved = filesListing.find((item) => item.path === written);
      live.size = saved ? Number(saved.size) || Number(data.bytes) || live.size : Number(data.bytes) || live.size;
      live.state = "image";
      live.kind = "image";
      live.rev += 1;
      const n = Number(data.punched) || 0;
      live.note = n ? `Made ${n.toLocaleString()} pixels transparent.` : "Made transparent.";
      (data.rewritten || []).forEach((rel) => {
        const other = findTab(rel);
        if (!other || other.dirty) return;
        other.state = "loading";
        other.loading = false;
        other.rev += 1;
        ensureTabLoaded(other);
      });
      reloadPreviewIfNeeded();
      if (editorPane) editorPane.dataset.key = "";
      paintTabsAndFiles();
    } catch (err) {
      tab.busy = false;
      tab.note = err.message;
      paintEditorHead();
    }
  }

  async function saveTab(hostHint, pathHint) {
    stashEditor(hostHint, pathHint);
    const { tab } = editorTabForHost(hostHint, pathHint);
    if (!tab || !tab.dirty || tab.busy) return;
    const path = isHistoryTab(tab) ? tab.filePath : tab.path;
    if (!path) return;
    const contents = tab.text;
    const chatId = activeWorkspaceId();
    tab.busy = true;
    tab.note = "";
    paintEditorHead();
    try {
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/file?path=${encodeURIComponent(path)}`,
        { method: "PUT", body: { contents } }
      );
      tab.busy = false;
      if (chatId !== activeWorkspaceId()) return;
      filesListing = listingFromData(data, filesListing);
      filesEntry = typeof data.entry === "string" ? data.entry : filesEntry;
      const live = findTab(path) || tab;
      live.original = contents;
      live.text = contents;
      live.dirty = false;
      live.gone = false;
      live.note = "Saved.";
      tab.original = contents;
      tab.text = contents;
      tab.dirty = false;
      tab.note = "Saved.";
      const saved = filesListing.find((item) => item.path === path);
      live.size = saved ? Number(saved.size) || 0 : live.size;
      noteChange(path, true);
      queueDrafts();
      reloadPreviewIfNeeded(path);
      if (window.TabbyLsp) window.TabbyLsp.didSave(path, contents);
      paintFilesHead();
      paintFilesTree();
      paintTabs();
      paintEditorHead();
      paintFilesChanges();
      refreshHistory();
      refreshGit();
    } catch (err) {
      tab.busy = false;
      tab.note = err.message;
      paintEditorHead();
    }
  }

  function revertTabAt(path) {
    const tab = findTab(path);
    if (!tab || isHistoryTab(tab) || !tab.dirty) return;
    tab.dirty = false;
    tab.note = "";
    tab.caret = null;
    tab.text = tab.original || "";
    queueDrafts();
    if (window.TabbyLsp) window.TabbyLsp.didChange(tab.path, tab.text);
    if (activeTab === tab.path && window.TabbyMonaco && window.TabbyMonaco.getEditor()) {
      window.TabbyMonaco.setValue(tab.text);
      paintEditorHead();
      paintTabs();
      paintFilesChanges();
      return;
    }
    if (activeTab === tab.path) {
      tab.state = "loading";
      paintTabs();
      paintView();
      return;
    }
    paintTabs();
    paintFilesChanges();
  }

  function revertTab() {
    const tab = activeTabRow();
    if (!tab || isHistoryTab(tab)) return;
    revertTabAt(tab.path);
  }

  function showPreviewFromMint(minted, opts) {
    opts = opts || {};
    const spec = {
      path: minted.path || "",
      url: minted.href,
      title: fileBase(minted.path || ""),
    };
    previewOpen = true;
    ensurePreviewTab();
    if (previewPane) {
      previewPane.hidden = false;
      previewPane.classList.remove("is-md");
    }
    if (opts.newTab && browserTabs.length) addBrowserTab(spec);
    else if (!browserTabs.length) addBrowserTab(spec);
    else loadBrowserTab(activeBrowserTabRow(), spec);
    if (filesPreviewBtn) filesPreviewBtn.classList.add("is-on");
    if (activeTab !== PREVIEW_TAB) activateTab(PREVIEW_TAB);
    else paintTabsAndFiles();
  }

  async function openSite() {
    const wanted = previewPagePath();
    if (!filesEntry && !wanted) return;
    const chatId = activeWorkspaceId();
    // Prefer a known preview URL so the new tab can load on this click.
    // about:blank is the fallback when the token is not minted yet.
    const known = wanted ? hrefFromPreviewPath(wanted) : "";
    const tab = window.open(known || "about:blank", "_blank");
    if (tab) {
      try { tab.opener = null; } catch {
        /* ignore */
      }
    }
    try {
      const minted = known
        ? { href: known, path: wanted }
        : await mintPreview(wanted);
      if (chatId !== activeWorkspaceId()) {
        if (tab) tab.close();
        return;
      }
      if (tab) {
        if (!known) tab.location.replace(minted.href);
        return;
      }
      showPreviewFromMint(minted);
    } catch (err) {
      if (tab) tab.close();
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  function collectDrafts(chatId) {
    stashEditor();
    const saved = chatId && tabsByChat[chatId];
    const list = saved ? saved.openTabs : openTabs;
    const tabs = [];
    const seen = new Set();
    (list || []).forEach((tab) => {
      if (!tab) return;
      const path = isHistoryTab(tab) ? tab.filePath || tab.path : tab.path;
      if (!tab.dirty || IMAGE_SUFFIXES.has(fileSuffix(path))) return;
      if (tab.state === "hex" || tab.state === "binary") return;
      if (seen.has(path)) return;
      seen.add(path);
      tabs.push({
        path,
        text: String(tab.text || ""),
        caret: Array.isArray(tab.caret) ? tab.caret : undefined,
      });
    });
    return tabs;
  }

  function queueDrafts() {
    if (draftsTimer) clearTimeout(draftsTimer);
    draftsTimer = setTimeout(() => {
      draftsTimer = 0;
      flushDrafts();
    }, 800);
  }

  function flushDrafts(keepalive) {
    const chatId = tabsChat || activeWorkspaceId();
    if (!chatId) return;
    stashCurrentTabs();
    const drafts = collectDrafts(chatId);
    const body = JSON.stringify({ drafts });
    const url = TabbyUI.path(`workspace/${encodeURIComponent(chatId)}/drafts`);
    if (keepalive) {
      fetch(url, {
        method: "PUT",
        body,
        credentials: "same-origin",
        keepalive: true,
        headers: { "Content-Type": "application/json", Accept: "application/json" },
      }).catch(() => {});
      return;
    }
    TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/drafts`, {
      method: "PUT",
      body: { drafts },
    }).catch(() => {});
  }

  async function loadDrafts(chatId) {
    if (!chatId || activeMode() !== "code") return;
    try {
      const data = await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/drafts`);
      const drafts = Array.isArray(data.drafts) ? data.drafts : [];
      drafts.forEach((draft) => {
        if (!draft || !draft.path || typeof draft.text !== "string") return;
        if (IMAGE_SUFFIXES.has(fileSuffix(draft.path))) return;
        let tab = findTab(draft.path);
        if (!tab) {
          const row = filesListing.find((item) => item.path === draft.path);
          openTabs.push({
            path: draft.path,
            text: draft.text,
            original: "",
            dirty: true,
            // rev > 0 keeps the draft on screen while the disk copy loads.
            state: "loading",
            rev: 1,
            size: row ? Number(row.size) || 0 : 0,
            kind: (row && row.kind) || "text",
            editable: true,
            busy: false,
            note: "",
            gone: !row,
            caret: Array.isArray(draft.caret) ? draft.caret : null,
            scrollTop: 0,
            scrollLeft: 0,
          });
          tab = findTab(draft.path);
        } else if (!tab.dirty) {
          tab.text = draft.text;
          tab.dirty = tab.text !== tab.original;
          if (Array.isArray(draft.caret)) tab.caret = draft.caret;
        }
      });
      draftsChat = chatId;
      if (drafts.length) {
        syncTabs();
        paintTabsAndFiles();
      }
    } catch {
      /* drafts are optional */
    }
  }

  function previewSuffix(path) {
    return [".html", ".htm", ".css", ".js", ".mjs"].includes(fileSuffix(path));
  }

  function nextBrowserTabId() {
    browserTabSeq += 1;
    return `bt${browserTabSeq}`;
  }

  function activeBrowserTabRow() {
    return browserTabs.find((tab) => tab.id === activeBrowserTab) || null;
  }

  function setPreviewRootFromHref(href) {
    try {
      const url = new URL(href, window.location.href);
      const match = url.pathname.match(/^(.*\/code\/[^/]+\/[^/]+\/[^/]+\/)/);
      if (!match) return "";
      previewRoot = `${url.origin}${match[1]}`;
      return previewRoot;
    } catch {
      return "";
    }
  }

  function pathFromPreviewHref(href) {
    if (!href || href === "about:blank") return "";
    try {
      const url = new URL(href, window.location.href);
      if (!previewRoot) setPreviewRootFromHref(href);
      if (!previewRoot) return "";
      const root = new URL(previewRoot, window.location.href);
      if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return "";
      return decodeURIComponent(url.pathname.slice(root.pathname.length)).replace(/^\//, "");
    } catch {
      return "";
    }
  }

  function hrefFromPreviewPath(path) {
    if (!previewRoot) return "";
    return new URL(String(path || "").replace(/^\//, ""), previewRoot).href;
  }

  function browserTabLabel(tab) {
    if (!tab) return "New tab";
    if (tab.title && tab.title !== "New tab") return tab.title;
    if (tab.path) return fileBase(tab.path);
    if (tab.url && tab.url !== "about:blank") {
      try {
        return new URL(tab.url, window.location.href).hostname || tab.url;
      } catch {
        return tab.url;
      }
    }
    return "New tab";
  }

  function browserAddressValue(tab) {
    if (!tab) return "";
    if (tab.path) return tab.path;
    if (tab.url && tab.url !== "about:blank") return tab.url;
    return "";
  }

  function restoreBrowserTabList(rows, activeId) {
    blankPreviewFrame();
    browserTabs = [];
    activeBrowserTab = "";
    (rows || []).forEach((row) => {
      if (!row) return;
      const id = row.id || nextBrowserTabId();
      const num = Number(String(id).replace(/^bt/, ""));
      if (Number.isFinite(num) && num >= browserTabSeq) browserTabSeq = num;
      browserTabs.push({
        id,
        path: row.path || "",
        title: row.title || "",
        url: row.url || "",
        frame: null,
      });
    });
    activeBrowserTab = activeId && browserTabs.some((tab) => tab.id === activeId)
      ? activeId
      : (browserTabs[0] ? browserTabs[0].id : "");
  }

  function paintBrowserChrome() {
    if (previewTabsEl) {
      const ids = browserTabs.map((tab) => tab.id).join("\0");
      const rebuilt = previewTabsEl.dataset.ids !== ids || previewTabsEl.dataset.active !== activeBrowserTab;
      if (rebuilt) {
        const frag = document.createDocumentFragment();
        browserTabs.forEach((tab) => {
          const item = document.createElement("div");
          const name = browserTabLabel(tab);
          item.className = "chat-preview-tab" + (tab.id === activeBrowserTab ? " is-active" : "");
          item.dataset.btab = tab.id;
          item.setAttribute("role", "tab");
          item.setAttribute("aria-selected", tab.id === activeBrowserTab ? "true" : "false");
          item.innerHTML =
            `<button type="button" class="chat-preview-tab-open" title="${TabbyUI.escapeHtml(tab.path || tab.url || name)}">${TabbyUI.escapeHtml(name)}</button>` +
            `<button type="button" class="chat-preview-tab-close" data-btab-close aria-label="Close ${TabbyUI.escapeHtml(name)}">×</button>`;
          frag.appendChild(item);
        });
        previewTabsEl.replaceChildren(frag);
        previewTabsEl.dataset.ids = ids;
        previewTabsEl.dataset.active = activeBrowserTab;
        const current = previewTabsEl.querySelector(".chat-preview-tab.is-active");
        if (current) current.scrollIntoView({ inline: "nearest", block: "nearest" });
      } else {
        browserTabs.forEach((tab) => {
          const item = previewTabsEl.querySelector(`[data-btab="${tab.id}"]`);
          if (!item) return;
          const name = browserTabLabel(tab);
          const btn = item.querySelector(".chat-preview-tab-open");
          if (btn && btn.textContent !== name) {
            btn.textContent = name;
            btn.title = tab.path || tab.url || name;
          }
        });
      }
    }
    if (previewUrlInput && document.activeElement !== previewUrlInput) {
      previewUrlInput.value = browserAddressValue(activeBrowserTabRow());
    }
    browserTabs.forEach((tab) => {
      if (tab.frame) tab.frame.classList.toggle("is-idle", tab.id !== activeBrowserTab);
    });
  }

  function ensureBrowserFrame(tab) {
    if (!tab) return null;
    if (tab.frame && tab.frame.isConnected) return tab.frame;
    const frame = document.createElement("iframe");
    frame.title = "Site preview";
    if ("credentialless" in HTMLIFrameElement.prototype) {
      frame.credentialless = true;
      frame.sandbox = `${PREVIEW_SANDBOX} allow-same-origin`;
    } else {
      frame.sandbox = PREVIEW_SANDBOX;
    }
    frame.dataset.btab = tab.id;
    frame.classList.toggle("is-idle", tab.id !== activeBrowserTab);
    if (previewFrames) previewFrames.appendChild(frame);
    tab.frame = frame;
    return frame;
  }

  function loadBrowserTab(tab, spec) {
    if (!tab) return;
    spec = spec || {};
    tab.url = spec.url || "";
    if (spec.path != null) tab.path = spec.path;
    if (spec.title) tab.title = spec.title;
    else if (tab.path) tab.title = fileBase(tab.path);
    const frame = ensureBrowserFrame(tab);
    tab.readyAt = 0;
    frame.src = tab.url || "about:blank";
    if (tab.id === activeBrowserTab) previewUrl = tab.url;
    paintBrowserChrome();
  }

  function activateBrowserTab(id) {
    const tab = browserTabs.find((item) => item.id === id);
    if (!tab) return;
    activeBrowserTab = tab.id;
    previewUrl = tab.url || "";
    paintBrowserChrome();
  }

  function addBrowserTab(spec) {
    spec = spec || {};
    const tab = {
      id: nextBrowserTabId(),
      path: spec.path || "",
      title: spec.title || (spec.path ? fileBase(spec.path) : "New tab"),
      url: spec.url || "",
      frame: null,
    };
    const at = browserTabs.findIndex((item) => item.id === activeBrowserTab);
    browserTabs.splice(at >= 0 ? at + 1 : browserTabs.length, 0, tab);
    activeBrowserTab = tab.id;
    if (tab.url) loadBrowserTab(tab, spec);
    else {
      ensureBrowserFrame(tab);
      previewUrl = "";
      paintBrowserChrome();
      if (previewUrlInput) {
        previewUrlInput.value = "";
        previewUrlInput.focus();
        previewUrlInput.select();
      }
    }
    return tab;
  }

  function closeBrowserTab(id) {
    const at = browserTabs.findIndex((tab) => tab.id === id);
    if (at < 0) return;
    const tab = browserTabs[at];
    if (tab.frame) tab.frame.remove();
    browserTabs.splice(at, 1);
    if (!browserTabs.length) {
      hidePreview();
      return;
    }
    if (activeBrowserTab === id) {
      const next = browserTabs[at] || browserTabs[at - 1];
      activeBrowserTab = next.id;
      previewUrl = next.url || "";
    }
    paintBrowserChrome();
  }

  function newBlankBrowserTab() {
    if (!previewOpen) return;
    addBrowserTab({});
  }

  function postToActivePreview(kind) {
    const tab = activeBrowserTabRow();
    if (!tab || !tab.frame || !tab.frame.contentWindow) return;
    tab.frame.contentWindow.postMessage({ source: "tabby-preview-host", kind }, "*");
  }

  function nextScreenshotId() {
    return `shot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function waitPreviewMessage(tab, kinds, timeoutMs) {
    return new Promise((resolve, reject) => {
      const frame = tab && tab.frame;
      if (!frame || !frame.contentWindow) {
        reject(new Error("Preview browser is not open."));
        return;
      }
      const want = new Set(Array.isArray(kinds) ? kinds : [kinds]);
      const timer = setTimeout(() => {
        window.removeEventListener("message", onMsg);
        reject(new Error("The preview page did not reply in time."));
      }, timeoutMs);
      function onMsg(event) {
        if (event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data || data.source !== "tabby-preview") return;
        if (!want.has(data.kind)) return;
        clearTimeout(timer);
        window.removeEventListener("message", onMsg);
        resolve(data);
      }
      window.addEventListener("message", onMsg);
    });
  }

  async function waitPreviewReady(tab, timeoutMs) {
    const src = tab && tab.frame ? (tab.frame.getAttribute("src") || "") : "";
    if (!src || src === "about:blank") {
      throw new Error("No page is open in the preview browser.");
    }
    if (tab.readyAt && !previewReloadAt) return { kind: "ready" };
    return waitPreviewMessage(tab, ["ready", "nav"], timeoutMs);
  }

  async function ensurePreviewForScreenshot(path) {
    if (previewPane && previewPane.classList.contains("is-md")) {
      throw new Error("ScreenshotPreview is for the site preview, not Markdown.");
    }
    const wanted = String(path || "").replace(/^\/+/, "").trim();
    if (!previewOpen || !browserTabs.length) {
      const page = previewPagePath(wanted);
      if (!filesEntry && !page && !wanted) {
        throw new Error("No page is open in the preview browser. Write an HTML or PHP file first.");
      }
      await showPreview({ path: wanted || page });
    } else if (wanted) {
      const tab = activeBrowserTabRow();
      if (!tab || tab.path !== wanted) {
        await goPreviewAddress(wanted);
      }
    }
    const tab = activeBrowserTabRow();
    if (!tab || !tab.frame) {
      throw new Error("No page is open in the preview browser.");
    }
    if (browserTabNeedsLoad(tab)) await ensurePreviewLoaded();
    if (!tab.readyAt || previewReloadAt) {
      await waitPreviewReady(tab, 8000);
      previewReloadAt = 0;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return tab;
  }

  function requestPreviewScreenshot(tab, { full = false } = {}) {
    return new Promise((resolve, reject) => {
      const frame = tab && tab.frame;
      if (!frame || !frame.contentWindow) {
        reject(new Error("Preview browser is not open."));
        return;
      }
      const id = nextScreenshotId();
      const timer = setTimeout(() => {
        window.removeEventListener("message", onMsg);
        reject(new Error("The preview page did not return a screenshot."));
      }, 12000);
      function onMsg(event) {
        if (event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data || data.source !== "tabby-preview" || data.kind !== "screenshot") return;
        if (data.id && data.id !== id) return;
        clearTimeout(timer);
        window.removeEventListener("message", onMsg);
        resolve(data);
      }
      window.addEventListener("message", onMsg);
      frame.contentWindow.postMessage({
        source: "tabby-preview-host",
        kind: "screenshot",
        id,
        full: Boolean(full),
      }, "*");
    });
  }

  async function capturePreviewScreenshot({ path = "", full = false } = {}) {
    const tab = await ensurePreviewForScreenshot(path);
    const shot = await requestPreviewScreenshot(tab, { full });
    if (!shot || shot.ok === false || !String(shot.dataUrl || "").startsWith("data:image")) {
      throw new Error(String((shot && shot.error) || "Could not capture the preview."));
    }
    return {
      dataUrl: String(shot.dataUrl),
      width: Number(shot.width) || 0,
      height: Number(shot.height) || 0,
      path: tab.path || pathFromPreviewHref(tab.url) || path || "",
    };
  }

  async function executeScreenshotPreview(args) {
    args = args && typeof args === "object" ? args : {};
    const path = String(args.path || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
    const full = args.full_page === true || args.full === true;
    try {
      const shot = await capturePreviewScreenshot({ path, full });
      const preview = await resizeDataUrl(shot.dataUrl, 320, 0.72);
      const compact = shot.dataUrl.length > 1_200_000
        ? await resizeDataUrl(shot.dataUrl, 1280, 0.82)
        : shot.dataUrl;
      const where = shot.path || "the preview";
      const size = shot.width && shot.height ? ` at ${shot.width}×${shot.height}` : "";
      return {
        label: shot.path ? `Screenshot of ${shot.path}` : "Screenshot preview",
        result: `Captured the in-UI preview of ${where}${size}. Look at the attached screenshot for layout, overlap, and color.`,
        change: null,
        imageData: compact,
        imagePreview: preview,
      };
    } catch (err) {
      if (err && err.name === "AbortError") throw err;
      return {
        label: "Tool error",
        result: err && err.message ? String(err.message) : "Could not screenshot the preview browser.",
        change: null,
      };
    }
  }

  function safePreviewHref(href) {
    const text = String(href || "").trim();
    if (!text) return "";
    const lower = text.toLowerCase();
    if (lower.startsWith("javascript:") || lower.startsWith("vbscript:")) return "";
    return text;
  }

  function looksLikeUrl(text) {
    return /^(https?:|about:|data:|blob:)/i.test(text);
  }

  async function mintPreview(wanted) {
    const chatId = activeWorkspaceId();
    if (!chatId) return { href: "", path: "" };
    const data = await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}/preview`, {
      method: "POST",
      body: { path: wanted || "" },
    });
    const href = new URL(TabbyUI.path(data.url), window.location.href).href;
    setPreviewRootFromHref(href);
    return { href, path: data.path || wanted || "" };
  }

  async function mintPreviewUrl(wanted) {
    const minted = await mintPreview(wanted);
    return minted.href;
  }

  async function openPreviewHref(href, opts) {
    opts = opts || {};
    const raw = safePreviewHref(href);
    if (!raw) {
      if (opts.newTab) addBrowserTab({});
      return;
    }
    let url = raw;
    try {
      url = new URL(raw, previewRoot || window.location.href).href;
    } catch {
      url = raw;
    }
    const path = pathFromPreviewHref(url);
    const spec = {
      url,
      path,
      title: path ? fileBase(path) : browserTabLabel({ url, path, title: "" }),
    };
    if (opts.newTab || !activeBrowserTabRow()) addBrowserTab(spec);
    else loadBrowserTab(activeBrowserTabRow(), spec);
  }

  async function goPreviewAddress(raw) {
    const text = String(raw || "").trim();
    let tab = activeBrowserTabRow();
    if (!tab) tab = addBrowserTab({});
    if (!text) {
      loadBrowserTab(tab, { url: "about:blank", path: "", title: "New tab" });
      return;
    }
    if (looksLikeUrl(text)) {
      await openPreviewHref(text);
      return;
    }
    try {
      if (!previewRoot) await mintPreview(text);
      const path = text.replace(/^\//, "");
      const href = hrefFromPreviewPath(path) || (await mintPreview(path)).href;
      loadBrowserTab(tab, { url: href, path, title: fileBase(path) });
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  function previewPagePath(explicit) {
    if (explicit) return explicit;
    const row = selectedRow();
    if (row && row.page) return row.path;
    return filesEntry || "";
  }

  function ensurePreviewTab() {
    if (findTab(PREVIEW_TAB)) return;
    openTabs.push({
      path: PREVIEW_TAB,
      kind: "preview",
      state: "ready",
      rev: 0,
      original: "",
      text: "",
      dirty: false,
      busy: false,
      note: "",
      gone: false,
    });
  }

  function blankPreviewFrame() {
    previewUrl = "";
    browserTabs.forEach((tab) => {
      if (tab.frame) {
        tab.frame.src = "about:blank";
        tab.frame.remove();
        tab.frame = null;
      }
    });
    if (previewFrames) previewFrames.replaceChildren();
  }

  function clearBrowserTabs() {
    blankPreviewFrame();
    browserTabs = [];
    activeBrowserTab = "";
    previewRoot = "";
    if (previewTabsEl) {
      previewTabsEl.replaceChildren();
      previewTabsEl.dataset.ids = "";
      previewTabsEl.dataset.active = "";
    }
    if (previewUrlInput) previewUrlInput.value = "";
  }

  function dockPreview() {
    if (!previewOpen) return;
    const other = [...openTabs].reverse().find((item) => !isPreviewTab(item));
    activateTab(other ? other.path : "");
  }

  function browserTabNeedsLoad(tab) {
    if (!tab || !tab.path && !tab.url) return false;
    if (!tab.frame) return true;
    const src = tab.frame.getAttribute("src") || "";
    return !src || src === "about:blank";
  }

  async function ensurePreviewLoaded() {
    if (!previewOpen || !findTab(PREVIEW_TAB)) return;
    const pending = browserTabs.filter((tab) => browserTabNeedsLoad(tab));
    if (!pending.length && browserTabs.length) return;
    try {
      if (!browserTabs.length) {
        const wanted = previewPagePath();
        if (!filesEntry && !wanted) return;
        const minted = await mintPreview(wanted);
        if (!previewOpen) return;
        addBrowserTab({ path: minted.path, url: minted.href, title: fileBase(minted.path) });
        return;
      }
      const seed = pending.find((tab) => tab.path) || pending[0];
      if (!previewRoot) await mintPreview(seed.path || "");
      if (!previewOpen) return;
      pending.forEach((tab) => {
        const href = tab.path ? hrefFromPreviewPath(tab.path) : tab.url;
        if (!href) return;
        loadBrowserTab(tab, {
          url: href,
          path: tab.path || pathFromPreviewHref(href),
          title: tab.title || (tab.path ? fileBase(tab.path) : ""),
        });
      });
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function showPreview(opts) {
    opts = opts || {};
    const wanted = previewPagePath(opts.path);
    if (!filesEntry && !wanted) {
      addBubble("assistant", "Error: No page to open yet. Ask for an HTML or PHP file first.");
      return;
    }
    const chatId = activeWorkspaceId();
    try {
      const minted = await mintPreview(wanted);
      if (chatId !== activeWorkspaceId()) return;
      showPreviewFromMint(minted, opts);
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  function hidePreview() {
    const at = openTabs.findIndex((tab) => isPreviewTab(tab));
    if (at >= 0) {
      if (activeTab === PREVIEW_TAB) {
        const next = openTabs[at + 1] || openTabs[at - 1] || null;
        activeTab = next ? next.path : "";
        if (editorPane) editorPane.dataset.key = "";
      }
      openTabs.splice(at, 1);
    }
    previewOpen = false;
    clearBrowserTabs();
    if (previewPane) {
      previewPane.hidden = true;
      previewPane.classList.remove("is-tab", "is-md");
    }
    if (filesPreviewBtn) filesPreviewBtn.classList.remove("is-on");
    paintTabsAndFiles();
  }

  function reloadBrowserTab(tab) {
    if (!tab || !tab.frame) return;
    const url = tab.url || tab.frame.getAttribute("src") || "";
    if (!url || url === "about:blank") return;
    tab.readyAt = 0;
    previewReloadAt = Date.now();
    tab.frame.src = "about:blank";
    setTimeout(() => {
      if (previewOpen && tab.frame) tab.frame.src = url;
    }, 30);
  }

  function reloadPreviewIfNeeded(path) {
    if (!previewOpen || !browserTabs.length) return;
    const suffix = path ? fileSuffix(path) : "";
    const image = Boolean(path) && IMAGE_SUFFIXES.has(suffix);
    if (path && !previewSuffix(path) && !image) return;
    // A replaced header.webp does not change the HTML, so the open preview
    // would keep painting the previous picture until a full reload.
    const all = !path || suffix === ".css" || suffix === ".js" || suffix === ".mjs" || image;
    browserTabs.forEach((tab) => {
      if (all || !tab.path || tab.path === path) reloadBrowserTab(tab);
    });
  }

  function onPreviewMessage(event) {
    const data = event.data;
    if (!data || data.source !== "tabby-preview") return;
    const tab = browserTabs.find((item) => item.frame && item.frame.contentWindow === event.source);
    if (!tab) return;
    if (data.kind === "screenshot") return;
    if (data.kind === "open") {
      openPreviewHref(data.href, { newTab: true });
      return;
    }
    if (data.kind === "ready" || data.kind === "nav") {
      tab.readyAt = Date.now();
      if (previewReloadAt) previewReloadAt = 0;
    }
    if (data.href) {
      tab.url = data.href;
      tab.path = pathFromPreviewHref(data.href);
    }
    if (data.title) tab.title = data.title;
    else if (tab.path) tab.title = fileBase(tab.path);
    if (tab.id === activeBrowserTab) previewUrl = tab.url || "";
    paintBrowserChrome();
  }

  function previewHasFocus(target) {
    if (!previewOpen || !previewPane) return false;
    if (target && previewPane.contains(target)) return true;
    return isPreviewTab(activeTabRow()) && !(target && target.closest(".chat-compose, #chat-editor, textarea, input"));
  }

  function wsUrl(suffix) {
    const href = new URL(TabbyUI.path(suffix), window.location.href);
    href.protocol = href.protocol === "https:" ? "wss:" : "ws:";
    return href.href;
  }

  function syncActiveTermGlobals() {
    const client = termClients[termSlot];
    termTerm = client && client.term ? client.term : null;
    termFit = client && client.fit ? client.fit : null;
    termSocket = client && client.socket ? client.socket : null;
  }

  function fitTerm() {
    syncActiveTermGlobals();
    if (termFit && termTerm) {
      try {
        termFit.fit();
      } catch {
        /* ignore */
      }
    }
    if (termSocket && termSocket.readyState === 1 && termTerm) {
      termSocket.send(JSON.stringify({ type: "resize", cols: termTerm.cols, rows: termTerm.rows }));
    }
  }

  function waitSocketClosed(socket) {
    if (!socket || socket.readyState === 3) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      socket.addEventListener("close", done);
      socket.addEventListener("error", done);
      try {
        if (socket.readyState < 2) socket.close();
      } catch {
        done();
        return;
      }
      window.setTimeout(done, 2000);
    });
  }

  function disposeOneTermClient(slotId) {
    const id = String(slotId || "");
    const client = termClients[id];
    if (!client) return Promise.resolve();
    delete termClients[id];
    const socket = client.socket;
    client.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
    }
    const wait = waitSocketClosed(socket);
    if (client.term) {
      try {
        client.term.dispose();
      } catch {
        /* ignore */
      }
      client.term = null;
      client.fit = null;
    }
    if (client.host) client.host.remove();
    if (termSlot === id) syncActiveTermGlobals();
    return wait;
  }

  function disposeTermClient(slotId) {
    if (slotId) return disposeOneTermClient(slotId);
    const waits = Object.keys(termClients).map((id) => disposeOneTermClient(id));
    if (termHost) termHost.replaceChildren();
    termTerm = null;
    termFit = null;
    termSocket = null;
    return Promise.all(waits).then(() => {});
  }

  function closeTerm() {
    termWanted = false;
    termGen += 1;
    termOpen = false;
    if (termPane) termPane.hidden = true;
    if (filesTermBtn) filesTermBtn.classList.remove("is-on");
    disposeTermClient();
    termSlots = [{ id: "1", label: "1" }];
    termSlot = "1";
    if (termNote) termNote.textContent = "";
    paintTermTabs();
  }

  function closeTermSlot(id) {
    const slotId = String(id || termSlot || "1");
    const at = termSlots.findIndex((slot) => slot.id === slotId);
    if (at < 0) return;
    disposeTermClient(slotId);
    termSlots.splice(at, 1);
    if (!termSlots.length) {
      closeTerm();
      return;
    }
    if (termSlot === slotId) {
      const next = termSlots[at] || termSlots[at - 1];
      switchTermSlot(next.id);
      return;
    }
    paintTermTabs();
  }

  function termTheme() {
    const css = window.TabbyUI && TabbyUI.cssVar ? TabbyUI.cssVar.bind(TabbyUI) : (name) =>
      getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return {
      background: css("--bg") || "#0b0d12",
      foreground: css("--text") || "#e8ecf4",
      cursor: css("--accent") || "#7aa2ff",
    };
  }

  document.addEventListener("tabby-theme-change", () => {
    const theme = termTheme();
    Object.keys(termClients).forEach((id) => {
      if (termClients[id] && termClients[id].term) termClients[id].term.options.theme = theme;
    });
  });

  function termFontSize() {
    const z = window.TabbyUI && TabbyUI.getZoom ? TabbyUI.getZoom() / 100 : 1;
    return Math.max(8, Math.round(12 * z));
  }

  function ensureTermClient(slotId) {
    const id = String(slotId || "1");
    let client = termClients[id];
    if (client && client.host && client.host.isConnected) return client;
    const host = document.createElement("div");
    host.className = "chat-term-slot";
    host.dataset.termSlot = id;
    host.hidden = id !== termSlot;
    if (termHost) termHost.appendChild(host);
    client = client || {
      id: id,
      term: null,
      fit: null,
      socket: null,
      host: host,
      gen: 0,
      fatal: false,
      ended: false,
    };
    client.host = host;
    termClients[id] = client;
    return client;
  }

  function showTermSlot(slotId) {
    const id = String(slotId || "1");
    Object.keys(termClients).forEach((key) => {
      const client = termClients[key];
      if (client && client.host) client.host.hidden = key !== id;
    });
    syncActiveTermGlobals();
  }

  function termClientLive(client) {
    return Boolean(
      client &&
      client.term &&
      client.socket &&
      (client.socket.readyState === 0 || client.socket.readyState === 1)
    );
  }

  function connectTerm(chatId, gen, retries, slotId) {
    const slot = String(slotId || termSlot || "1");
    if (!termWanted || !chatId) return;
    if (typeof window.Terminal !== "function") {
      if (termNote) termNote.textContent = "Loading terminal…";
      TabbyCodeTerminal.ensureXterm().then(function () {
        if (!termWanted) return;
        connectTerm(chatId, gen, retries, slot);
      }).catch(function () {
        if (termNote) termNote.textContent = "Terminal failed to load.";
      });
      return;
    }
    const client = ensureTermClient(slot);
    if (gen != null && client.gen !== gen) return;
    if (termClientLive(client) && !retries) {
      if (slot === termSlot) {
        showTermSlot(slot);
        fitTerm();
        if (client.term) client.term.focus();
      }
      return;
    }
    const myGen = ++client.gen;
    if (termNote && slot === termSlot) termNote.textContent = retries ? "Reconnecting…" : "";
    client.fatal = false;
    client.ended = false;
    if (client.term) {
      try {
        client.term.dispose();
      } catch {
        /* ignore */
      }
      client.term = null;
      client.fit = null;
    }
    if (client.host) client.host.replaceChildren();
    client.term = new window.Terminal({
      cursorBlink: true,
      fontSize: termFontSize(),
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      theme: termTheme(),
    });
    if (window.FitAddon && window.FitAddon.FitAddon) {
      client.fit = new window.FitAddon.FitAddon();
      client.term.loadAddon(client.fit);
    }
    client.term.open(client.host);
    if (slot === termSlot) showTermSlot(slot);
    client.term.onData((data) => {
      if (client.socket && client.socket.readyState === 1) {
        client.socket.send(new TextEncoder().encode(data));
      }
    });
    const socket = new WebSocket(wsUrl(`workspace/${encodeURIComponent(chatId)}/shell?slot=${encodeURIComponent(slot)}`));
    client.socket = socket;
    if (slot === termSlot) syncActiveTermGlobals();
    socket.binaryType = "arraybuffer";
    socket.onopen = () => {
      if (client.gen !== myGen || client.socket !== socket) return;
      if (slot === termSlot && termNote && termNote.textContent === "Reconnecting…") termNote.textContent = "";
      if (slot === termSlot) {
        fitTerm();
        if (client.term) client.term.focus();
      }
    };
    socket.onmessage = (event) => {
      if (client.gen !== myGen || client.socket !== socket || !client.term) return;
      if (typeof event.data === "string") {
        try {
          const payload = JSON.parse(event.data);
          if (payload && payload.type === "error") {
            client.fatal = true;
            if (slot === termSlot && termNote) termNote.textContent = payload.message || "install docker";
            client.term.write(`\r\n${payload.message || "install docker"}\r\n`);
          } else if (payload && payload.type === "exit") {
            client.fatal = true;
            client.ended = true;
          }
        } catch {
          client.term.write(event.data);
        }
        return;
      }
      if (slot === termSlot && termNote && termNote.textContent === "Reconnecting…") termNote.textContent = "";
      client.term.write(new Uint8Array(event.data));
    };
    socket.onclose = () => {
      if (client.gen !== myGen || client.socket !== socket) return;
      client.socket = null;
      if (slot === termSlot) syncActiveTermGlobals();
      if (client.ended && termWanted) {
        closeTermSlot(slot);
        return;
      }
      if (!termWanted || client.fatal) {
        if (termWanted && slot === termSlot && termNote && !termNote.textContent) {
          termNote.textContent = "Disconnected.";
        }
        return;
      }
      const next = (retries || 0) + 1;
      if (next > 8) {
        if (slot === termSlot && termNote) termNote.textContent = "Disconnected.";
        return;
      }
      if (slot === termSlot && termNote) termNote.textContent = "Reconnecting…";
      window.setTimeout(() => {
        if (client.gen !== myGen || !termWanted) return;
        disposeTermClient(slot).then(() => connectTerm(activeWorkspaceId(), null, next, slot));
      }, Math.min(120 * next, 800));
    };
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (client.gen !== myGen || client.socket !== socket) return;
        if (slot === termSlot) {
          fitTerm();
          if (client.term) client.term.focus();
        }
      });
    });
  }

  function openTerm() {
    const chatId = activeWorkspaceId();
    if (!chatId) return;
    termWanted = true;
    termOpen = true;
    if (termPane) termPane.hidden = false;
    setTermH(termH, false);
    if (filesTermBtn) filesTermBtn.classList.add("is-on");
    paintTermTabs();
    const start = () => {
      if (!termWanted) return;
      if (termNote && termNote.textContent === "Loading terminal…") termNote.textContent = "";
      showTermSlot(termSlot);
      const client = termClients[termSlot];
      if (termClientLive(client)) {
        fitTerm();
        if (client.term) client.term.focus();
        return;
      }
      connectTerm(chatId, null, 0, termSlot);
    };
    if (typeof window.Terminal !== "function") {
      if (termNote) termNote.textContent = "Loading terminal…";
      TabbyCodeTerminal.ensureXterm().then(start).catch(() => {
        if (termNote) termNote.textContent = "Terminal failed to load.";
      });
      return;
    }
    start();
  }

  function toggleTerm() {
    if (termOpen) closeTerm();
    else openTerm();
  }

  function paintTermTabs() {
    if (!termTabsEl) return;
    termTabsEl.hidden = !termOpen || termSlots.length < 1;
    termTabsEl.replaceChildren();
    termSlots.forEach((slot) => {
      const item = document.createElement("div");
      item.className = "chat-term-tab" + (slot.id === termSlot ? " is-active" : "");
      item.dataset.termSlot = slot.id;
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "chat-term-tab-open";
      openBtn.dataset.termSlot = slot.id;
      openBtn.textContent = slot.label || slot.id;
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "chat-term-tab-close";
      closeBtn.dataset.termClose = slot.id;
      closeBtn.setAttribute("aria-label", "Close terminal " + (slot.label || slot.id));
      closeBtn.textContent = "×";
      item.appendChild(openBtn);
      item.appendChild(closeBtn);
      termTabsEl.appendChild(item);
    });
  }

  function switchTermSlot(id) {
    const next = String(id || "1");
    if (next === termSlot && termOpen && termClientLive(termClients[next])) {
      showTermSlot(next);
      fitTerm();
      return;
    }
    termSlot = next;
    if (!termSlots.some((slot) => slot.id === next)) {
      termSlots.push({ id: next, label: next });
    }
    paintTermTabs();
    if (!termOpen) {
      openTerm();
      return;
    }
    showTermSlot(next);
    const client = termClients[next];
    if (termClientLive(client)) {
      fitTerm();
      if (client.term) client.term.focus();
      return;
    }
    connectTerm(activeWorkspaceId(), null, 0, next);
  }

  function addTermSlot() {
    const used = new Set(termSlots.map((slot) => slot.id));
    let n = 1;
    while (used.has(String(n)) && n <= 8) n += 1;
    if (n > 8) {
      if (termNote) termNote.textContent = "Terminal limit is 8.";
      return;
    }
    switchTermSlot(String(n));
  }

  function collectEditorFindHits(query) {
    const tab = activeTabRow();
    const box = editorBox();
    const text = box ? box.value : tab && tab.text;
    const needle = String(query || "").toLowerCase();
    if (!needle || text == null) return [];
    const hay = String(text).toLowerCase();
    const hits = [];
    let from = 0;
    while (from <= hay.length) {
      const at = hay.indexOf(needle, from);
      if (at < 0) break;
      hits.push([at, at + needle.length]);
      from = at + Math.max(1, needle.length);
      if (hits.length > 400) break;
    }
    return hits;
  }

  function paintEditorFindBar() {
    if (!editorFindCountEl) return;
    if (!editorFindQuery) {
      editorFindCountEl.textContent = "";
      return;
    }
    editorFindCountEl.textContent = editorFindHits.length
      ? `${editorFindIndex + 1} / ${editorFindHits.length}`
      : "0 / 0";
  }

  function revealEditorFindHit(index) {
    const box = editorBox();
    if (!box || !editorFindHits.length) {
      paintEditorFindBar();
      return;
    }
    editorFindIndex = ((index % editorFindHits.length) + editorFindHits.length) % editorFindHits.length;
    const [start, end] = editorFindHits[editorFindIndex];
    box.focus();
    box.setSelectionRange(start, end);
    const line = box.value.slice(0, start).split("\n").length;
    const lineH = parseFloat(getComputedStyle(box).lineHeight) || 18;
    box.scrollTop = Math.max(0, (line - 3) * lineH);
    paintEditorFindBar();
    queueHighlight();
  }

  function runEditorFind(query, jump) {
    editorFindQuery = String(query || "");
    editorFindHits = collectEditorFindHits(editorFindQuery);
    editorFindIndex = 0;
    paintEditorFindBar();
    if (jump !== false && editorFindHits.length) revealEditorFindHit(0);
    else queueHighlight();
  }

  function openEditorFind() {
    if (window.TabbyMonaco && window.TabbyMonaco.getEditor()) {
      window.TabbyMonaco.find();
      return;
    }
    if (editorFindBar) editorFindBar.hidden = false;
    if (editorFindInput) {
      editorFindInput.focus();
      editorFindInput.select();
      runEditorFind(editorFindInput.value);
    }
  }

  function closeEditorFind() {
    editorFindQuery = "";
    editorFindHits = [];
    editorFindIndex = 0;
    if (editorFindBar) editorFindBar.hidden = true;
    if (editorFindInput) editorFindInput.value = "";
    paintEditorFindBar();
    queueHighlight();
  }

  let filesRefreshTimer = 0;

  function noteNewListingFiles(prev, next) {
    if (!inFlight || !chatsShareWorkspace(flightChatId)) return;
    const before = new Set(
      (prev || [])
        .filter((row) => row && row.kind !== "dir")
        .map((row) => String(row.path || "").replace(/^\/+/, ""))
        .filter(Boolean)
    );
    (next || []).forEach((row) => {
      if (!row || row.kind === "dir" || row.missing) return;
      const path = String(row.path || "").replace(/^\/+/, "");
      if (!path || before.has(path)) return;
      noteChange(path, true);
    });
  }

  async function refreshFiles() {
    const chatId = activeWorkspaceId();
    if (tabsChat !== chatId) {
      switchWorkspaceTabs(chatId);
    }
    if (activeMode() !== "code" || !chatId) {
      filesListing = [];
      filesSelected = "";
      filesEntry = "";
      paintFiles();
      return;
    }
    if (!filesListing.length && filesTree && !filesTree.querySelector(".empty-state")) {
      const widths = [60, 80, 45, 70, 55, 75, 40, 65];
      const frag = document.createDocumentFragment();
      for (let i = 0; i < 8; i++) {
        const row = document.createElement("div");
        row.className = "skeleton-row";
        row.setAttribute("aria-hidden", "true");
        row.style.width = widths[i] + "%";
        frag.appendChild(row);
      }
      filesTree.replaceChildren(frag);
    }
    try {
      const data = await TabbyUI.api(`workspace/${encodeURIComponent(chatId)}`);
      if (chatId !== activeWorkspaceId()) return;
      const prev = filesListing;
      filesListing = listingFromData(data, []);
      filesEntry = typeof data.entry === "string" ? data.entry : "";
      noteNewListingFiles(prev, filesListing);
      if (filesSelected && !filesListing.some((row) => row.path === filesSelected)) {
        filesSelected = "";
      }
      rememberCurrentListing(chatId);
    } catch {
      if (chatId !== activeWorkspaceId()) return;
      // A 502 during GPU switch used to wipe a good listing. Keep it.
    }
    paintFiles();
    retargetCodeImageLinks();
    if (chatId && draftsChat !== chatId) loadDrafts(chatId);
    if (window.TabbyLsp && chatId) window.TabbyLsp.setChat(chatId);
    if (previewOpen) ensurePreviewLoaded();
  }

  /** Code turns stream one status per write, so coalesce the listing calls. */
  function refreshFilesSoon() {
    if (filesRefreshTimer) return;
    filesRefreshTimer = setTimeout(() => {
      filesRefreshTimer = 0;
      refreshFiles();
    }, 600);
  }

  let followLog = true;
  let pinningLog = false;
  let pinLogRaf = 0;

  function nearBottom() {
    return log.scrollHeight - log.scrollTop - log.clientHeight < 96;
  }

  function paintJump() {
    if (!jumpBtn) return;
    const overflow = log.scrollHeight > log.clientHeight + 8;
    jumpBtn.hidden = !overflow || followLog || nearBottom();
  }

  function pinLogNow() {
    pinningLog = true;
    log.scrollTop = log.scrollHeight;
    pinningLog = false;
  }

  function stickLog(force) {
    if (force) followLog = true;
    if (!followLog) {
      paintJump();
      return;
    }
    pinLogNow();
    if (pinLogRaf) cancelAnimationFrame(pinLogRaf);
    pinLogRaf = requestAnimationFrame(() => {
      pinLogRaf = requestAnimationFrame(() => {
        pinLogRaf = 0;
        if (followLog) pinLogNow();
        paintJump();
      });
    });
  }

  const logSizeObs = window.ResizeObserver
    ? new ResizeObserver(() => {
        if (followLog) stickLog();
        else paintJump();
      })
    : null;
  if (logSizeObs) logSizeObs.observe(log);

  function watchLogChild(node) {
    if (logSizeObs && node) logSizeObs.observe(node);
  }

  function resizeInput() {
    const maxH = composeMax();
    if (composeH > 0) {
      input.style.height = `${Math.min(composeH, maxH)}px`;
      input.style.maxHeight = `${maxH}px`;
    } else {
      input.style.maxHeight = `${maxH}px`;
      input.style.height = "auto";
      const minH = parseFloat(getComputedStyle(input).minHeight) || 0;
      input.style.height = `${Math.min(Math.max(input.scrollHeight, minH), maxH)}px`;
    }
    if (countEl) {
      const n = input.value.length;
      countEl.textContent = n >= 400 ? `${n.toLocaleString()} chars` : "";
    }
  }

  function hideMoreMenu() {
    if (!moreMenu || !moreBtn) return;
    moreMenu.hidden = true;
    moreBtn.setAttribute("aria-expanded", "false");
  }

  function hideFilesMoreMenu() {
    if (!filesMoreMenu || !filesMoreBtn) return;
    filesMoreMenu.hidden = true;
    filesMoreBtn.setAttribute("aria-expanded", "false");
  }

  function hideUploadMenu() {
    if (!filesUploadMenu || !filesUploadBtn) return;
    filesUploadMenu.hidden = true;
    filesUploadBtn.setAttribute("aria-expanded", "false");
  }

  function hidePopovers() {
    hideMoreMenu();
    hideFilesMoreMenu();
    hideAttachMenu();
    hideUploadMenu();
    hideAgentMenu();
    if (window.TabbyPalette) TabbyPalette.close();
    if (TabbyUI.hideContextMenu) TabbyUI.hideContextMenu();
  }

  function setSidebarOpen(open) {
    shell.classList.toggle("is-sidebar-open", open);
    const backdrop = root.querySelector("#chat-backdrop");
    if (backdrop) backdrop.hidden = !open;
    paintToolbar();
  }

  function isNarrowChat() {
    return window.matchMedia("(max-width: 900px)").matches;
  }

  function setSidebarHidden(hidden) {
    shell.classList.toggle("is-sidebar-hidden", hidden);
    persistLayout();
    paintToolbar();
    reclampPaneWidths();
  }

  function reclampPaneWidths() {
    if (isNarrowChat()) return;
    setPaneWidth("sidebar", sidebarW, false);
    setPaneWidth("files", filesW, false);
    setPreviewW(previewW, false);
    setTermH(termH, false);
    if (composeH > 0) setComposeH(composeH, false);
  }

  function applyPaneWidths() {
    shell.style.setProperty("--chat-sidebar-w", `${sidebarW}px`);
    shell.style.setProperty("--chat-files-w", `${filesW}px`);
    shell.style.setProperty("--chat-preview-w", `${previewW}%`);
    shell.style.setProperty("--chat-split-w", `${splitW}%`);
    shell.style.setProperty("--chat-term-h", `${termH}px`);
    const sideHandle = root.querySelector("#chat-sidebar-resize");
    const filesHandle = root.querySelector("#chat-files-resize");
    const previewHandle = root.querySelector("#chat-preview-resize");
    const termHandle = root.querySelector("#chat-term-resize");
    if (sideHandle) sideHandle.setAttribute("aria-valuenow", String(sidebarW));
    if (filesHandle) filesHandle.setAttribute("aria-valuenow", String(filesW));
    if (previewHandle) previewHandle.setAttribute("aria-valuenow", String(previewW));
    if (termHandle) termHandle.setAttribute("aria-valuenow", String(termH));
    if (window.TabbyMonaco) window.TabbyMonaco.layout();
    if (termOpen) fitTerm();
  }

  function paintChatWidth() {
    const code = activeMode() === "code";
    shell.classList.toggle("is-chat-wide", chatWide);
    const widthGroup = root.querySelector("#chat-width");
    if (widthGroup) widthGroup.hidden = code;
    root.querySelectorAll("#chat-width [data-width]").forEach((btn) => {
      const on = (btn.dataset.width === "full") === chatWide;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function setChatWide(next) {
    chatWide = Boolean(next);
    paintChatWidth();
    persistLayout();
  }

  function persistLayout() {
    const layout = {
      sidebarHidden: shell.classList.contains("is-sidebar-hidden"),
      sidebarW,
      filesW,
      previewW,
      splitW,
      termH,
      composeH,
      filesFr: [filesFr.tree, filesFr.git || 1, filesFr.changes, filesFr.history],
      historyOpen,
      changesOpen,
      gitOpen,
      chatOpen,
      chatWide,
    };
    if (!narrowChat.matches) layout.filesOpen = filesOpen;
    else layout.filesOpen = uiLayout().filesOpen !== false;
    patchPrefs({ layout });
  }

  function persistPaneWidth() {
    persistLayout();
  }

  function clampPaneWidth(which, next) {
    const shellW = shell.clientWidth || 0;
    const leftOn = !isNarrowChat() && !shell.classList.contains("is-sidebar-hidden");
    const rightOn = !isNarrowChat() && filesPane && !filesPane.hidden;
    const other = which === "sidebar"
      ? (rightOn ? filesW : 0)
      : (leftOn ? sidebarW : 0);
    const min = which === "sidebar" ? SIDEBAR_W_MIN : FILES_W_MIN;
    const max = which === "sidebar" ? SIDEBAR_W_MAX : FILES_W_MAX;
    const room = Math.max(min, shellW - other - CHAT_COL_MIN);
    return Math.round(Math.min(max, room, Math.max(min, next)));
  }

  function setPaneWidth(which, next, persist) {
    const width = clampPaneWidth(which, next);
    if (which === "sidebar") sidebarW = width;
    else filesW = width;
    applyPaneWidths();
    if (persist) persistPaneWidth();
    return width;
  }

  function stageEl() {
    return root.querySelector("#chat-stage-main") || root.querySelector("#chat-stage");
  }

  function clampPreviewPct(next) {
    const stageW = stageEl() ? stageEl().clientWidth : 0;
    const minMain = 160;
    const minPrev = 180;
    let lo = PREVIEW_W_MIN;
    let hi = PREVIEW_W_MAX;
    if (stageW >= minMain + minPrev) {
      lo = Math.max(lo, (minPrev / stageW) * 100);
      hi = Math.min(hi, ((stageW - minMain) / stageW) * 100);
    }
    return Math.round(Math.min(hi, Math.max(lo, next)));
  }

  function setPreviewW(next, persist) {
    previewW = clampPreviewPct(next);
    applyPaneWidths();
    if (persist) persistPaneWidth();
    return previewW;
  }

  function setSplitW(next, persist) {
    splitW = Math.min(SPLIT_W_MAX, Math.max(SPLIT_W_MIN, next));
    applyPaneWidths();
    if (persist) persistPaneWidth();
    return splitW;
  }

  function termMax() {
    const view = root.querySelector(".chat-view");
    const h = view ? view.clientHeight : 0;
    return Math.max(TERM_H_MIN, Math.floor((h || 480) * 0.72));
  }

  function setTermH(next, persist) {
    termH = Math.round(Math.min(termMax(), Math.max(TERM_H_MIN, next)));
    applyPaneWidths();
    if (persist) persistPaneWidth();
    return termH;
  }

  function composeMax() {
    const style = input ? getComputedStyle(input) : null;
    const line = style ? parseFloat(style.lineHeight) : NaN;
    const size = style ? parseFloat(style.fontSize) : NaN;
    const row = Number.isFinite(line) && line > 0
      ? line
      : (Number.isFinite(size) && size > 0 ? size * 1.45 : 13);
    const pad = style
      ? (parseFloat(style.paddingTop) || 0)
        + (parseFloat(style.paddingBottom) || 0)
        + (parseFloat(style.borderTopWidth) || 0)
        + (parseFloat(style.borderBottomWidth) || 0)
      : 22;
    const rows = row * COMPOSE_ROWS_MAX + pad;
    const wrap = root.querySelector(".chat-wrap");
    const h = wrap ? wrap.clientHeight : 0;
    const room = Math.max(COMPOSE_H_MIN, (h || 400) - 180);
    return Math.max(COMPOSE_H_MIN, Math.min(rows, room));
  }

  function applyComposeH() {
    const handle = root.querySelector("#chat-compose-resize");
    if (composeH > 0) {
      const cap = composeMax();
      const h = Math.min(composeH, cap);
      shell.style.setProperty("--chat-input-h", `${h}px`);
      input.style.maxHeight = `${cap}px`;
      input.style.height = `${h}px`;
    } else {
      shell.style.removeProperty("--chat-input-h");
      input.style.maxHeight = "";
      resizeInput();
    }
    if (handle) {
      handle.setAttribute(
        "aria-valuenow",
        String(composeH > 0 ? composeH : Math.round(input.getBoundingClientRect().height))
      );
    }
    if (window.TabbyMonaco) window.TabbyMonaco.layout();
  }

  function setComposeH(next, persist) {
    if (next <= 0) composeH = 0;
    else composeH = Math.round(Math.min(composeMax(), Math.max(COMPOSE_H_MIN, next)));
    applyComposeH();
    if (persist) persistPaneWidth();
    return composeH;
  }

  function applyFilesFr() {
    if (!filesPane) return;
    filesPane.style.setProperty("--chat-files-tree-fr", String(filesFr.tree));
    filesPane.style.setProperty("--chat-files-git-fr", String(filesFr.git || 1));
    filesPane.style.setProperty("--chat-files-changes-fr", String(filesFr.changes));
    filesPane.style.setProperty("--chat-files-history-fr", String(filesFr.history));
    const gitHandle = root.querySelector("#chat-files-git-resize");
    const changesHandle = root.querySelector("#chat-files-changes-resize");
    const historyHandle = root.querySelector("#chat-files-history-resize");
    if (gitHandle) gitHandle.setAttribute("aria-valuenow", String(Math.round((filesFr.git || 1) * 100)));
    if (changesHandle) changesHandle.setAttribute("aria-valuenow", String(Math.round(filesFr.changes * 100)));
    if (historyHandle) historyHandle.setAttribute("aria-valuenow", String(Math.round(filesFr.history * 100)));
  }

  function persistFilesFr() {
    persistLayout();
  }

  function filesSplitSections() {
    if (activityPanel === "git") {
      return [
        { key: "git", el: filesGitPane, open: gitOpen },
        { key: "history", el: filesHistoryPane, open: historyOpen },
      ];
    }
    if (activityPanel === "changes") {
      return [
        { key: "changes", el: filesChangesPane, open: changesOpen },
      ];
    }
    return [
      { key: "tree", el: filesTree, open: true },
    ];
  }

  function bindDragResize(handle, opts) {
    if (!handle) return;
    const axis = opts.axis || "x";
    const invert = Boolean(opts.invert);
    const minOf = () => (typeof opts.min === "function" ? opts.min() : opts.min);
    const maxOf = () => (typeof opts.max === "function" ? opts.max() : opts.max);
    const defOf = () => (typeof opts.def === "function" ? opts.def() : opts.def);
    const scaleOf = () => (typeof opts.scale === "function" ? opts.scale() : (opts.scale || 1));
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", axis === "y" ? "horizontal" : "vertical");
    const coord = (event) => (axis === "y" ? event.clientY : event.clientX);
    const paint = () => {
      handle.setAttribute("aria-valuenow", String(Math.round(opts.get())));
      const min = minOf();
      const max = maxOf();
      if (min != null) handle.setAttribute("aria-valuemin", String(min));
      if (max != null) handle.setAttribute("aria-valuemax", String(max));
    };
    let drag = null;
    const onMove = (event) => {
      if (!drag) return;
      const delta = (coord(event) - drag.p) * drag.s;
      opts.set(drag.v + (invert ? -delta : delta), false);
      paint();
    };
    const onUp = () => {
      if (!drag) return;
      drag = null;
      handle.classList.remove("is-dragging");
      shell.classList.remove("is-resizing", "is-resizing-y");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (opts.persist) opts.persist();
      paint();
    };
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || isNarrowChat()) return;
      if (opts.enabled && !opts.enabled()) return;
      event.preventDefault();
      drag = { p: coord(event), v: opts.get(), s: scaleOf() };
      handle.classList.add("is-dragging");
      shell.classList.add("is-resizing");
      if (axis === "y") shell.classList.add("is-resizing-y");
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
    handle.addEventListener("dblclick", () => {
      if (isNarrowChat()) return;
      opts.set(defOf(), true);
      paint();
    });
    handle.addEventListener("keydown", (event) => {
      if (isNarrowChat()) return;
      const step = event.shiftKey ? (opts.shiftStep || 32) : (opts.step || 16);
      let delta = 0;
      if (axis === "x") {
        if (event.key === "ArrowLeft") delta = invert ? step : -step;
        else if (event.key === "ArrowRight") delta = invert ? -step : step;
      } else if (event.key === "ArrowUp") delta = invert ? step : -step;
      else if (event.key === "ArrowDown") delta = invert ? -step : step;
      if (event.key === "Home") {
        event.preventDefault();
        opts.set(defOf(), true);
        paint();
        return;
      }
      if (!delta) return;
      event.preventDefault();
      opts.set(opts.get() + delta, true);
      paint();
    });
    paint();
  }

  function bindFilesSplit(handle, belowKey) {
    if (!handle || !filesPane) return;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "horizontal");
    let drag = null;
    const onMove = (event) => {
      if (!drag) return;
      const dy = event.clientY - drag.y;
      let newA = drag.aH + dy;
      let newB = drag.bH - dy;
      if (newA < drag.aMin) {
        newB -= drag.aMin - newA;
        newA = drag.aMin;
      }
      if (newB < drag.bMin) {
        newA -= drag.bMin - newB;
        newB = drag.bMin;
      }
      if (newA < drag.aMin || newB < drag.bMin) return;
      const sumH = newA + newB;
      if (sumH <= 0) return;
      filesFr[drag.aKey] = drag.sumFr * (newA / sumH);
      filesFr[drag.bKey] = drag.sumFr * (newB / sumH);
      applyFilesFr();
    };
    const onUp = () => {
      if (!drag) return;
      drag = null;
      handle.classList.remove("is-dragging");
      shell.classList.remove("is-resizing", "is-resizing-y");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      persistFilesFr();
    };
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || isNarrowChat()) return;
      const visible = filesSplitSections().filter((row) => row.open && row.el);
      const below = visible.findIndex((row) => row.key === belowKey);
      if (below <= 0) return;
      const above = visible[below - 1];
      const under = visible[below];
      event.preventDefault();
      drag = {
        y: event.clientY,
        aH: above.el.getBoundingClientRect().height,
        bH: under.el.getBoundingClientRect().height,
        aMin: FILES_SPLIT_MIN,
        bMin: FILES_SPLIT_MIN,
        aKey: above.key,
        bKey: under.key,
        sumFr: filesFr[above.key] + filesFr[under.key],
      };
      handle.classList.add("is-dragging");
      shell.classList.add("is-resizing", "is-resizing-y");
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
    handle.addEventListener("dblclick", () => {
      if (isNarrowChat()) return;
      filesFr = { tree: 2, git: 1, changes: 1, history: 1 };
      applyFilesFr();
      persistFilesFr();
    });
    handle.addEventListener("keydown", (event) => {
      if (isNarrowChat()) return;
      if (event.key === "Home") {
        event.preventDefault();
        filesFr = { tree: 2, git: 1, changes: 1, history: 1 };
        applyFilesFr();
        persistFilesFr();
        return;
      }
      const step = event.shiftKey ? 0.25 : 0.12;
      let delta = 0;
      if (event.key === "ArrowUp") delta = -step;
      else if (event.key === "ArrowDown") delta = step;
      else return;
      event.preventDefault();
      const visible = filesSplitSections().filter((row) => row.open && row.el);
      const below = visible.findIndex((row) => row.key === belowKey);
      if (below <= 0) return;
      const above = visible[below - 1];
      const under = visible[below];
      const sumFr = filesFr[above.key] + filesFr[under.key];
      const nextA = Math.min(sumFr - 0.15, Math.max(0.15, filesFr[above.key] + delta));
      filesFr[above.key] = nextA;
      filesFr[under.key] = sumFr - nextA;
      applyFilesFr();
      persistFilesFr();
    });
  }

  applyPaneWidths();
  paintChatWidth();
  applyFilesFr();
  if (composeH > 0) setComposeH(composeH, false);
  else applyComposeH();
  bindDragResize(root.querySelector("#chat-sidebar-resize"), {
    axis: "x",
    min: SIDEBAR_W_MIN,
    max: SIDEBAR_W_MAX,
    def: SIDEBAR_W_DEFAULT,
    get: () => sidebarW,
    set: (next, persist) => setPaneWidth("sidebar", next, persist),
    persist: () => persistLayout(),
  });
  bindDragResize(root.querySelector("#chat-files-resize"), {
    axis: "x",
    invert: true,
    min: FILES_W_MIN,
    max: FILES_W_MAX,
    def: FILES_W_DEFAULT,
    get: () => filesW,
    set: (next, persist) => setPaneWidth("files", next, persist),
    persist: () => persistLayout(),
  });
  bindDragResize(root.querySelector("#chat-preview-resize"), {
    axis: "x",
    invert: true,
    min: PREVIEW_W_MIN,
    max: PREVIEW_W_MAX,
    def: PREVIEW_W_DEFAULT,
    scale: () => {
      const w = stageEl() ? stageEl().clientWidth : 0;
      return w > 0 ? 100 / w : 1;
    },
    step: 2,
    shiftStep: 8,
    get: () => previewW,
    set: (next, persist) => setPreviewW(next, persist),
    persist: () => persistLayout(),
  });
  bindDragResize(root.querySelector("#chat-split-resize"), {
    axis: "x",
    invert: true,
    min: SPLIT_W_MIN,
    max: SPLIT_W_MAX,
    def: SPLIT_W_DEFAULT,
    scale: () => {
      const box = root.querySelector("#chat-editors");
      const w = box ? box.clientWidth : 0;
      return w > 0 ? 100 / w : 1;
    },
    step: 2,
    shiftStep: 8,
    get: () => splitW,
    set: (next, persist) => setSplitW(next, persist),
    persist: () => persistLayout(),
  });
  bindDragResize(root.querySelector("#chat-term-resize"), {
    axis: "y",
    invert: true,
    min: TERM_H_MIN,
    max: termMax,
    def: TERM_H_DEFAULT,
    get: () => termH,
    set: (next, persist) => setTermH(next, persist),
    persist: () => persistLayout(),
  });
  bindDragResize(root.querySelector("#chat-compose-resize"), {
    axis: "y",
    invert: true,
    min: COMPOSE_H_MIN,
    max: composeMax,
    def: 0,
    get: () => (composeH > 0 ? composeH : Math.round(input.getBoundingClientRect().height)),
    set: (next, persist) => setComposeH(next, persist),
    persist: () => persistLayout(),
  });
  bindFilesSplit(root.querySelector("#chat-files-git-resize"), "git");
  bindFilesSplit(root.querySelector("#chat-files-changes-resize"), "changes");
  bindFilesSplit(root.querySelector("#chat-files-history-resize"), "history");
  window.addEventListener("tabby-zoom-change", () => {
    const size = termFontSize();
    Object.keys(termClients).forEach((id) => {
      if (termClients[id] && termClients[id].term) termClients[id].term.options.fontSize = size;
    });
    if (termOpen) fitTerm();
    resizeInput();
  });
  window.addEventListener("resize", () => {
    if (isNarrowChat()) return;
    reclampPaneWidths();
  });
  if (editorCol && window.ResizeObserver) {
    new ResizeObserver(() => {
      if (window.TabbyMonaco) window.TabbyMonaco.layout();
    }).observe(editorCol);
  }
  if (termHost && window.ResizeObserver) {
    new ResizeObserver(() => {
      if (termOpen) fitTerm();
    }).observe(termHost);
  }

  function copyText(text, btn) {
    const value = String(text || "");
    const done = () => {
      if (!btn) return;
      const prev = btn.textContent;
      btn.textContent = "Copied";
      setTimeout(() => {
        btn.textContent = prev;
      }, 1200);
    };
    const fail = () => {
      if (!btn) return;
      const prev = btn.textContent;
      btn.textContent = "Copy failed";
      setTimeout(() => {
        btn.textContent = prev;
      }, 1200);
    };
    TabbyUI.copyText(value).then(done).catch(fail);
  }

  function chatMessages(id) {
    const want = id || store.activeId;
    if (want === store.activeId) return messages;
    const chat = store.chats.find((item) => item.id === want);
    return chat ? chat.messages : [];
  }

  function insertCompose(text, { replace = false } = {}) {
    const chunk = String(text || "");
    if (!chunk) return;
    const cur = input.value;
    setCompose(replace ? chunk : cur ? `${cur.replace(/\s+$/, "")}\n\n${chunk}` : chunk);
    input.focus();
  }

  function quoteCompose(text) {
    const quoted = String(text || "")
      .trim()
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    insertCompose(quoted);
  }

  function messagePlain(idx) {
    const item = messages[idx];
    if (!item) return "";
    if (item.role === "assistant" && TabbyUI.formatAssistantContent) {
      return TabbyUI.formatAssistantContent(item.content);
    }
    return String(item.content || "");
  }

  function langExt(lang) {
    const key = String(lang || "").trim().toLowerCase();
    const map = {
      html: ".html",
      htm: ".html",
      css: ".css",
      js: ".js",
      javascript: ".js",
      mjs: ".mjs",
      json: ".json",
      jsx: ".jsx",
      ts: ".ts",
      typescript: ".ts",
      tsx: ".tsx",
      md: ".md",
      markdown: ".md",
      py: ".py",
      python: ".py",
      sh: ".sh",
      bash: ".sh",
      shell: ".sh",
      yml: ".yml",
      yaml: ".yaml",
      svg: ".svg",
      xml: ".xml",
      csv: ".csv",
      php: ".php",
      toml: ".toml",
      ini: ".ini",
      conf: ".conf",
      txt: ".txt",
    };
    return map[key] || ".txt";
  }

  function lastAssistantIndex() {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "assistant") return i;
    }
    return -1;
  }

  function stampLabel(ts) {
    if (!ts) return "";
    try {
      return new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function attachMsgActions(host, role, idx, text) {
    if (!host || idx == null || idx < 0) return;
    host.dataset.msgIdx = String(idx);
    host.querySelectorAll(".chat-meta").forEach((node) => node.remove());
    const meta = document.createElement("div");
    meta.className = "chat-meta";
    const actions = document.createElement("div");
    actions.className = "chat-actions";
    const add = (act, label, hint) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn ghost";
      btn.dataset.act = act;
      btn.dataset.idx = String(idx);
      btn.textContent = label;
      btn.setAttribute("aria-label", hint || label);
      if (hint) btn.title = hint;
      actions.appendChild(btn);
    };
    add("copy", "Copy");
    if (role === "user") {
      add("edit", "Edit");
      add("delete", "Delete");
    } else {
      if (window.speechSynthesis) add("speak", "Speak", "Read aloud");
      if (idx === lastAssistantIndex()) add("regen", "Regen");
      if (/^Error:/i.test(String(text || ""))) add("retry", "Retry");
    }
    if (canSplit(idx)) add("split", "Split", "Move this turn and later messages to a new chat");
    if (canBranch(idx)) add("branch", "Branch", "Branch conversation from here into a new chat");
    const item = messages[idx];
    let stamp = null;
    if (item && item.createdAt) {
      stamp = document.createElement("span");
      stamp.className = "chat-stamp";
      stamp.textContent = stampLabel(item.createdAt);
    }
    if (role === "user") {
      meta.appendChild(actions);
      if (stamp) meta.appendChild(stamp);
    } else {
      if (stamp) meta.appendChild(stamp);
      meta.appendChild(actions);
    }
    host.appendChild(meta);
    attachPlanBuild(host, idx);
  }

  function lastUnbuiltPlanIndex() {
    let latest = -1;
    for (let i = 0; i < messages.length; i += 1) {
      const item = messages[i];
      if (!item) continue;
      if (item.role === "assistant" && normalizeAgent(item.agent) === "plan") {
        latest = i;
      }
      if (item.role === "user" && isBuildPromptText(item.content)) latest = -1;
    }
    return latest;
  }

  function canBuildPlan(idx) {
    if (activeMode() !== "code") return false;
    if (modelLoading || inFlight) return false;
    if (!Number.isInteger(idx) || idx < 0) return false;
    return idx === lastUnbuiltPlanIndex();
  }

  function refreshPlanBuild() {
    if (!log) return;
    log.querySelectorAll(".chat-plan-build").forEach((node) => node.remove());
    const idx = lastUnbuiltPlanIndex();
    if (idx >= 0) {
      const host = log.querySelector(`[data-msg-idx="${idx}"]`);
      if (host) attachPlanBuild(host, idx);
    }
    paintPlanChecklist();
  }

  function attachPlanBuild(host, idx) {
    if (!host) return;
    host.querySelectorAll(".chat-plan-build").forEach((node) => node.remove());
    if (!canBuildPlan(idx)) return;
    const bar = document.createElement("div");
    bar.className = "chat-plan-build";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn primary";
    btn.dataset.act = "build";
    btn.dataset.idx = String(idx);
    btn.textContent = "Build";
    btn.title = "Implement this plan";
    btn.setAttribute("aria-label", "Implement this plan");
    bar.appendChild(btn);
    host.appendChild(bar);
  }

  function modeHintPill(target) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chat-mode-hint-pill";
    btn.dataset.modeHint = target;
    if (target === "chat") {
      btn.textContent = "Chat";
      btn.title = "Open Chat";
      btn.setAttribute("aria-label", "Switch to Chat");
    } else {
      btn.textContent = "Agent";
      btn.title = "Switch to Agent";
      btn.setAttribute("aria-label", "Switch to Agent");
    }
    return btn;
  }

  function attachModeHint(host, idx) {
    if (!host) return;
    host.querySelectorAll(".chat-mode-hint").forEach((node) => node.remove());
    if (activeMode() !== "code") return;
    if (!Number.isInteger(idx) || idx < 0) return;
    const item = messages[idx];
    const agent = normalizeAgent(item && item.agent);
    const targets = readonlyModeHint(agent, precedingUserText(idx));
    if (!targets.length) return;
    const here = agent === "plan" ? "Plan" : "Ask";
    const row = document.createElement("div");
    row.className = "chat-mode-hint";
    row.dataset.here = agent === "plan" ? "plan" : "ask";
    const lead = document.createElement("span");
    lead.append("This is ");
    const now = document.createElement("span");
    now.className = "chat-mode-hint-now";
    now.dataset.agent = agent === "plan" ? "plan" : "ask";
    now.textContent = here;
    lead.append(now, ". Switch to ");
    row.appendChild(lead);
    targets.forEach((target, i) => {
      if (i) {
        const sep = document.createElement("span");
        sep.textContent = " or ";
        row.appendChild(sep);
      }
      row.appendChild(modeHintPill(target));
    });
    const tail = document.createElement("span");
    if (targets.length === 1 && targets[0] === "chat") tail.textContent = " for pictures.";
    else if (targets.length === 1 && targets[0] === "agent") tail.textContent = " to write files.";
    else tail.textContent = ".";
    row.appendChild(tail);
    host.appendChild(row);
    const bubble = host.classList && host.classList.contains("bubble")
      ? host
      : host.querySelector(".bubble.assistant");
    if (bubble) {
      bubble.querySelectorAll("strong, b").forEach((el) => {
        const word = String(el.textContent || "").trim();
        if (word === "Ask" || word === "Plan") {
          el.classList.add("chat-mode-word");
          el.dataset.agent = word.toLowerCase();
        }
      });
    }
  }

  function buildApprovedPlan(idx) {
    if (inFlight || modelLoading) return;
    const planIdx = Number.isInteger(idx) && idx >= 0 ? idx : lastUnbuiltPlanIndex();
    const plan = planIdx >= 0 ? messages[planIdx] : null;
    if (!plan || plan.role !== "assistant" || normalizeAgent(plan.agent) !== "plan") return;
    const body = String(plan.content || "").trim();
    const prompt = body
      ? `${BUILD_PROMPT}\n\n<approved_plan>\n${body}\n</approved_plan>`
      : BUILD_PROMPT;
    setCodeAgent("agent");
    hidePopovers();
    void (async () => {
      if (await blockThinkingOnlyWrite(prompt, "agent")) {
        finishChecklistBuild({ chatId: store.activeId, stopped: true });
        return;
      }
      startChecklistBuild(store.activeId);
      runLoop(prompt, { hidden: true }).catch((err) => {
        addBubble("assistant", `Error: ${tabbyNetworkErrorMessage(err)}`);
        finishChecklistBuild({ chatId: store.activeId, stopped: true });
        persist();
      });
    })();
  }

  function parsePlanChecklist(text) {
    let blob = String(text || "");
    const approved = /<approved_plan>([\s\S]*?)<\/approved_plan>/i.exec(blob);
    if (approved) blob = approved[1] || "";
    const heading = blob.search(/^#{1,3}\s+(?:checklist|to-?dos?)\b/im);
    if (heading < 0) return [];
    const nl = blob.slice(heading).indexOf("\n");
    const rest = nl < 0 ? "" : blob.slice(heading + nl + 1);
    const next = rest.search(/^#{1,3}\s+/m);
    const body = next < 0 ? rest : rest.slice(0, next);
    const found = [];
    const seen = new Set();
    const itemRe = /^\s*(?:[-*]|\d+[.)])\s*\[\s*[xX ]?\s*\]\s+(.+?\S)\s*$/gm;
    let match;
    while ((match = itemRe.exec(body))) {
      const line = String(match[1] || "").replace(/\s+/g, " ").trim();
      const key = line.toLowerCase();
      if (!line || key === "none" || key === "n/a" || seen.has(key)) continue;
      seen.add(key);
      found.push(line);
    }
    return found;
  }

  function cloneChecklist(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((row) => row && typeof row === "object" && String(row.text || "").trim())
      .map((row) => ({
        text: String(row.text).replace(/\s+/g, " ").trim(),
        status: row.status === "in-progress" || row.status === "completed" ? row.status : "pending",
      }));
  }

  function mergeChecklistItems(prev, texts) {
    const oldByKey = new Map();
    cloneChecklist(prev).forEach((item) => {
      oldByKey.set(item.text.toLowerCase(), item);
    });
    return (texts || []).map((raw) => {
      const text = String(raw || "").replace(/\s+/g, " ").trim();
      const prior = oldByKey.get(text.toLowerCase());
      if (prior && (prior.status === "completed" || prior.status === "in-progress")) {
        return { text, status: prior.status };
      }
      return { text, status: "pending" };
    }).filter((item) => item.text);
  }

  function latestPlanIndexIn(list) {
    if (!Array.isArray(list)) return -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const item = list[i];
      if (item && item.role === "assistant" && normalizeAgent(item.agent) === "plan") return i;
    }
    return -1;
  }

  function latestPlanMessage(list) {
    const rows = list || messages;
    const idx = latestPlanIndexIn(rows);
    return idx >= 0 ? rows[idx] : null;
  }

  function planMessageFor(chatId) {
    const list = liveMessages(chatId);
    const idx = latestPlanIndexIn(list);
    if (idx < 0) return null;
    return { list, idx, item: list[idx] };
  }

  function planBuildOutcome(list) {
    const rows = list || messages;
    const idx = latestPlanIndexIn(rows);
    if (idx < 0) return "none";
    let sawBuild = false;
    for (let i = idx + 1; i < rows.length; i += 1) {
      const item = rows[i];
      if (!item) continue;
      if (item.role === "user" && isBuildPromptText(item.content)) {
        sawBuild = true;
        continue;
      }
      if (sawBuild && item.role === "assistant" && !(Array.isArray(item.tool_calls) && item.tool_calls.length)) {
        return item.status_label === "Stopped" ? "stopped" : "done";
      }
    }
    return sawBuild ? "building" : "unbuilt";
  }

  function visibleChecklistItems() {
    if (livePlanChecklist && livePlanChecklist.chatId === store.activeId && livePlanChecklist.items.length) {
      return livePlanChecklist.items;
    }
    const plan = latestPlanMessage(liveMessages(store.activeId));
    if (plan && Array.isArray(plan.checklist) && plan.checklist.length) return plan.checklist;
    if (plan) {
      return parsePlanChecklist(plan.content).map((text) => ({ text, status: "pending" }));
    }
    return [];
  }

  function paintPlanChecklist(opts) {
    if (!todoListEl) return;
    const items = visibleChecklistItems();
    const show = activeMode() === "code" && items.length > 0;
    todoListEl.hidden = !show;
    if (!show) {
      if (todoItemsEl) todoItemsEl.replaceChildren();
      if (todoBuildBtn) {
        todoBuildBtn.hidden = true;
        todoBuildBtn.disabled = true;
      }
      return;
    }
    const done = items.filter((item) => item.status === "completed").length;
    const current = items.find((item) => item.status === "in-progress");
    const building = planChecklistBuilding && flightChatId === store.activeId;
    if (todoTitleEl) {
      todoTitleEl.textContent = !planChecklistOpen && building && current
        ? current.text
        : `Todos (${done}/${items.length})`;
    }
    todoListEl.classList.toggle("is-open", planChecklistOpen);
    todoListEl.classList.toggle("is-building", building);
    if (todoToggleEl) {
      todoToggleEl.setAttribute("aria-expanded", planChecklistOpen ? "true" : "false");
      todoToggleEl.setAttribute("aria-label", `Todos, ${done} of ${items.length} completed`);
      todoToggleEl.title = !planChecklistOpen && building && current ? current.text : `Todos (${done}/${items.length})`;
    }
    if (todoItemsEl) todoItemsEl.hidden = !planChecklistOpen;
    const canBuild = !planChecklistBuilding && canBuildPlan(lastUnbuiltPlanIndex());
    if (todoBuildBtn) {
      todoBuildBtn.hidden = !canBuild;
      todoBuildBtn.disabled = !canBuild;
    }
    if (!todoItemsEl || !planChecklistOpen) return;
    const frag = document.createDocumentFragment();
    items.forEach((item) => {
      const row = document.createElement("li");
      const status = item.status === "in-progress" || item.status === "completed" ? item.status : "pending";
      row.className = "chat-todo-item"
        + (status === "completed" ? " is-done" : status === "in-progress" ? " is-current" : "");
      const icon = document.createElement("span");
      icon.className = "chat-todo-icon" + (status === "in-progress" ? " is-spin" : "");
      icon.setAttribute("aria-hidden", "true");
      if (status === "in-progress") {
        const spark = document.createElement("span");
        spark.className = "think-spark";
        icon.appendChild(spark);
      }
      const label = document.createElement("span");
      label.className = "chat-todo-text";
      label.textContent = item.text;
      label.title = item.text;
      row.append(icon, label);
      frag.appendChild(row);
    });
    todoItemsEl.replaceChildren(frag);
    if (opts && opts.scrollCurrent) {
      const currentEl = todoItemsEl.querySelector(".chat-todo-item.is-current");
      if (currentEl && currentEl.scrollIntoView) {
        currentEl.scrollIntoView({ block: "nearest" });
      }
    }
  }

  function syncPlanChecklist() {
    const plan = latestPlanMessage();
    if (plan) {
      if (!Array.isArray(plan.checklist) || !plan.checklist.length) {
        const texts = parsePlanChecklist(plan.content);
        if (texts.length) {
          plan.checklist = texts.map((text) => ({ text, status: "pending" }));
        }
      }
      if (
        Array.isArray(plan.checklist)
        && plan.checklist.length
        && !planChecklistBuilding
        && planBuildOutcome() === "done"
        && plan.checklist.some((item) => item.status !== "completed")
      ) {
        plan.checklist.forEach((item) => {
          item.status = "completed";
        });
        persist();
      }
    }
    paintPlanChecklist();
  }

  function beginLivePlanChecklist(chatId) {
    const found = planMessageFor(chatId);
    let base = [];
    if (found && Array.isArray(found.item.checklist) && found.item.checklist.length) {
      base = cloneChecklist(found.item.checklist);
    } else if (found) {
      base = parsePlanChecklist(found.item.content).map((text) => ({ text, status: "pending" }));
    }
    livePlanChecklist = { chatId, items: base };
    if (store.activeId === chatId) paintPlanChecklist();
  }

  function ingestLivePlanChecklist(text, chatId) {
    if (!livePlanChecklist || livePlanChecklist.chatId !== chatId) {
      livePlanChecklist = { chatId, items: [] };
    }
    const texts = parsePlanChecklist(text);
    if (!texts.length) return;
    livePlanChecklist.items = mergeChecklistItems(livePlanChecklist.items, texts);
    if (store.activeId === chatId) paintPlanChecklist();
  }

  function promoteNextChecklist(items) {
    let foundCurrent = false;
    items.forEach((item) => {
      if (item.status === "completed") return;
      if (!foundCurrent && planChecklistBuilding) {
        item.status = "in-progress";
        foundCurrent = true;
      } else if (item.status === "in-progress") {
        item.status = "pending";
      }
    });
  }

  function startChecklistBuild(chatId) {
    planChecklistBuilding = true;
    planChecklistOpen = true;
    livePlanChecklist = null;
    const found = planMessageFor(chatId);
    if (!found) {
      paintPlanChecklist();
      return;
    }
    const texts = parsePlanChecklist(found.item.content);
    if (texts.length) {
      found.item.checklist = mergeChecklistItems(found.item.checklist, texts);
    }
    const items = Array.isArray(found.item.checklist) ? found.item.checklist : [];
    items.forEach((item) => {
      if (item.status === "in-progress") item.status = "pending";
    });
    const first = items.find((item) => item.status !== "completed");
    if (first) first.status = "in-progress";
    persist();
    if (store.activeId === chatId) paintPlanChecklist({ scrollCurrent: true });
  }

  function ensurePlanChecklist(found) {
    if (!found || !found.item) return [];
    if (Array.isArray(found.item.checklist) && found.item.checklist.length) {
      return found.item.checklist;
    }
    const texts = parsePlanChecklist(found.item.content);
    if (!texts.length) return [];
    found.item.checklist = texts.map((text) => ({ text, status: "pending" }));
    return found.item.checklist;
  }

  function finishChecklistBuild({ chatId, stopped } = {}) {
    if (!planChecklistBuilding) return;
    const found = planMessageFor(chatId || flightChatId || store.activeId);
    planChecklistBuilding = false;
    const items = ensurePlanChecklist(found);
    if (!items.length) {
      persist();
      paintPlanChecklist();
      return;
    }
    if (stopped) {
      items.forEach((item) => {
        if (item.status === "in-progress") item.status = "pending";
      });
    } else {
      items.forEach((item) => {
        item.status = "completed";
      });
    }
    persist();
    paintPlanChecklist();
  }

  function checklistPathNeedles(step) {
    const args = (step && step.args) || {};
    const names = [args.path, args.to].filter(Boolean).map((value) => String(value));
    const change = (step && step.change) || null;
    if (change && change.path) names.push(String(change.path));
    if (change && change.previous) names.push(String(change.previous));
    const needles = [];
    names.forEach((raw) => {
      const path = String(raw || "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
      if (!path) return;
      const lower = path.toLowerCase();
      needles.push(lower);
      const base = lower.split("/").pop();
      if (base && base !== lower) needles.push(base);
    });
    return needles;
  }

  function itemMentionsPath(item, needles) {
    const hay = String((item && item.text) || "").toLowerCase();
    return needles.some((needle) => needle.length >= 2 && hay.includes(needle));
  }

  function completeChecklistAt(chatId, idx) {
    const found = planMessageFor(chatId);
    if (!found || !Array.isArray(found.item.checklist)) return false;
    const items = found.item.checklist;
    if (idx < 0 || !items[idx] || items[idx].status === "completed") return false;
    items[idx].status = "completed";
    promoteNextChecklist(items);
    persist();
    if (store.activeId === chatId) paintPlanChecklist({ scrollCurrent: true });
    return true;
  }

  function isRasterPath(path) {
    return IMAGE_SUFFIXES.has(fileSuffix(path));
  }

  function listingRasterIsStub(row) {
    if (!row || row.missing || row.kind === "dir") return false;
    if (!IMAGE_SUFFIXES.has(fileSuffix(row.path || ""))) return false;
    if (row.raster === true) return false;
    if (row.raster === false) return true;
    return (Number(row.size) || 0) < RASTER_STUB_MAX_BYTES;
  }

  function listingRasterReady(path) {
    const clean = String(path || "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
    if (!clean) return false;
    const lower = clean.toLowerCase();
    const base = lower.split("/").pop();
    const row = filesListing.find((item) => {
      const have = String((item && item.path) || "").replace(/\\/g, "/").toLowerCase();
      if (!have || item.missing || item.kind === "dir") return false;
      return have === lower || (base && (have.split("/").pop() || "") === base);
    });
    return Boolean(row && !listingRasterIsStub(row));
  }

  function assetItemRasterReady(item) {
    const text = String((item && item.text) || "");
    const paths = text.match(/[\w./-]+\.(?:png|jpe?g|webp|gif)\b/gi) || [];
    return paths.some((path) => listingRasterReady(path));
  }

  function advanceChecklistFromTool(step, chatId) {
    if (!planChecklistBuilding) return;
    // Only a tool that actually changed a file advances the checklist. The
    // server reports that as `change`; reads and failures have none.
    if (!step || !step.change || !step.change.path) return;
    const found = planMessageFor(chatId);
    if (!found || !Array.isArray(found.item.checklist)) return;
    const items = found.item.checklist;
    const needles = checklistPathNeedles(step);
    if (!needles.length) return;
    if (needles.some((needle) => isRasterPath(needle))) return;
    let idx = items.findIndex((item) => item.status !== "completed" && itemMentionsPath(item, needles));
    if (idx < 0) {
      idx = items.findIndex((item) => item.status === "in-progress");
      if (idx < 0) idx = items.findIndex((item) => item.status === "pending");
      if (idx < 0 || !itemMentionsPath(items[idx], needles)) return;
    }
    if (isAssetChecklistItem(items[idx])) return;
    for (let i = 0; i < idx; i += 1) {
      if (isAssetChecklistItem(items[i])) continue;
      if (items[i].status !== "completed") items[i].status = "completed";
    }
    completeChecklistAt(chatId, idx);
  }

  function isAssetChecklistItem(item) {
    const text = String((item && item.text) || "").toLowerCase();
    if (!text) return false;
    if (/\.(png|jpe?g|webp|gif|wav|flac|mp3|mp4|webm)\b/.test(text)) return true;
    if (/\b(flux|qwen-image|stable-audio|wan)\b/.test(text)) return true;
    return /\b(generate|render)\b/.test(text) && /\b(image|asset|hero|logo|photo|audio|video|sfx|clip)\b/.test(text);
  }

  function imageStatusRenderIndex(label) {
    const match = /Rendering (?:image|audio|video) (\d+) of (\d+)/i.exec(String(label || ""));
    if (!match) return null;
    return Math.max(0, Number(match[1]) - 1);
  }

  function persistChecklistIfChanged(chatId, items, before) {
    const after = items.map((item) => `${item.text}\0${item.status}`).join("\n");
    if (after === before) return;
    persist();
    if (store.activeId === chatId) paintPlanChecklist({ scrollCurrent: true });
  }

  function advanceChecklistForImageStatus(label, chatId, job) {
    if (!planChecklistBuilding) return;
    const text = String(label || "");
    const phase = String((job && (job.phase || job.status)) || "");
    const status = String((job && job.status) || "");
    const rendering = /^(Queued|Starting Comfy|Rendering image |Rendering audio|Rendering video|Rendering in Comfy|Working on the )/i.test(text)
      || /^(queued|starting_comfy|generating|running)$/i.test(phase);
    const finishing = /^Reloading the coding model$/i.test(text)
      || /^Rendered\b/i.test(text)
      || /here(?:'s| are) the \d* pictures/i.test(text)
      || phase === "restoring_llm"
      || /^(done|error)$/i.test(phase)
      || /^(done|error)$/i.test(status);
    if (!rendering && !finishing) return;
    const found = planMessageFor(chatId);
    const items = ensurePlanChecklist(found);
    if (!items.length) return;
    const before = items.map((item) => `${item.text}\0${item.status}`).join("\n");
    const firstAsset = items.findIndex(isAssetChecklistItem);
    if (firstAsset < 0) {
      if (finishing && (/^(done|error)$/i.test(phase) || /^(done|error)$/i.test(status)
        || /^Rendered\b/i.test(text) || /here(?:'s| are) the \d* pictures/i.test(text))) {
        items.forEach((item) => {
          item.status = "completed";
        });
        persistChecklistIfChanged(chatId, items, before);
        finishChecklistBuild({ chatId, stopped: false });
        return;
      }
      const current = items.findIndex((item) => item.status === "in-progress");
      if (current >= 0) items[current].status = "completed";
      if (planChecklistBuilding) promoteNextChecklist(items);
      persistChecklistIfChanged(chatId, items, before);
      return;
    }
    for (let i = 0; i < firstAsset; i += 1) {
      if (items[i].status !== "completed") items[i].status = "completed";
    }
    const assets = items
      .map((item, index) => ({ item, index }))
      .filter((row) => isAssetChecklistItem(row.item));
    if (finishing) {
      const allDone = /^(done|error)$/i.test(phase)
        || /^(done|error)$/i.test(status)
        || /^Rendered\b/i.test(text)
        || /here(?:'s| are) the \d* pictures/i.test(text);
      if (allDone) {
        items.forEach((item) => {
          item.status = "completed";
        });
      } else {
        assets.forEach((row) => {
          row.item.status = "completed";
        });
        promoteNextChecklist(items);
      }
      persistChecklistIfChanged(chatId, items, before);
      if (allDone) finishChecklistBuild({ chatId, stopped: false });
      return;
    }
    let currentAsset = 0;
    if (job && Number.isFinite(Number(job.current_index))) {
      currentAsset = Math.max(0, Number(job.current_index));
    } else {
      const fromLabel = imageStatusRenderIndex(text);
      if (fromLabel != null) currentAsset = fromLabel;
    }
    if (assets.length) currentAsset = Math.min(currentAsset, assets.length - 1);
    assets.forEach((row, offset) => {
      if (offset < currentAsset) row.item.status = "completed";
      else if (offset === currentAsset) row.item.status = "in-progress";
      else row.item.status = "pending";
    });
    let seenCurrent = false;
    items.forEach((item) => {
      if (item.status !== "in-progress") return;
      if (seenCurrent) item.status = "pending";
      else seenCurrent = true;
    });
    persistChecklistIfChanged(chatId, items, before);
  }

  function applyChecklistDoneLines(text, chatId) {
    if (!planChecklistBuilding) return;
    const found = planMessageFor(chatId);
    if (!found || !Array.isArray(found.item.checklist)) return;
    const items = found.item.checklist;
    const re = /(?:^|\n)\s*Done:\s*(.+?)\s*$/gim;
    let match;
    let changed = false;
    while ((match = re.exec(String(text || "")))) {
      const needle = String(match[1] || "").replace(/\s+/g, " ").trim().toLowerCase();
      if (!needle) continue;
      let idx = items.findIndex((item) => item.status !== "completed" && item.text.toLowerCase() === needle);
      if (idx < 0) {
        idx = items.findIndex((item) => {
          if (item.status === "completed") return false;
          const hay = item.text.toLowerCase();
          return needle.length >= 8 && (hay.includes(needle) || needle.includes(hay));
        });
      }
      if (idx < 0 || items[idx].status === "completed") continue;
      if (isAssetChecklistItem(items[idx]) && !assetItemRasterReady(items[idx])) continue;
      items[idx].status = "completed";
      changed = true;
    }
    if (!changed) return;
    promoteNextChecklist(items);
    persist();
    if (store.activeId === chatId) paintPlanChecklist({ scrollCurrent: true });
  }

  function cancelEdit() {
    pendingEditIndex = -1;
    if (editBar) editBar.hidden = true;
    paintCompose();
  }

  function beginEdit(idx) {
    if (inFlight || modelLoading) return;
    const item = messages[idx];
    if (!item || item.role !== "user") return;
    pendingEditIndex = idx;
    setCompose(item.content);
    if (item.imageData) {
      pendingImage = {
        name: item.imageName || "image",
        dataUrl: item.imageData,
        preview: item.imagePreview || item.imageData,
      };
    } else {
      pendingImage = null;
      if (fileInput) fileInput.value = "";
    }
    pendingFiles = Array.isArray(item.attachedFiles)
      ? item.attachedFiles.map((file) => ({ ...file }))
      : [];
    paintAttach();
    if (editBar) editBar.hidden = false;
    resizeInput();
    paintCompose();
    input.focus();
  }

  async function deleteTurn(idx) {
    if (inFlight || modelLoading) return;
    const item = messages[idx];
    if (!item || item.role !== "user") return;
    const later = messages.slice(idx);
    const code = activeMode() === "code";
    if (code) {
      const laterCount = later.filter((msg) => msg && msg.role !== "system").length - 1;
      const yes = await TabbyUI.confirmModal({
        title: "Delete this turn?",
        text: laterCount > 0
          ? "Remove this prompt and every reply after it? Workspace files will revert to before this turn."
          : "Remove this prompt? Workspace files will revert to before this turn.",
        yes: "Delete",
        no: "Cancel",
      });
      if (!yes) return;
      const spec = historySpecFromMessages(later);
      if (!(await revertCodeHistory(spec))) return;
      if (spec.since) {
        dropLaterMessagesSince(spec.since, store.activeId, activeWorkspaceId());
        const rootId = activeWorkspaceId();
        store.chats = store.chats.filter((chat) => {
          if (!chat || chat.id === store.activeId || isWorkspaceRoot(chat)) return true;
          if (workspaceId(chat) !== rootId) return true;
          const start = chatOriginTs(chat);
          return !start || start < spec.since;
        });
      }
      messages.splice(idx);
      if (!messages.some((msg) => msg.role === "system")) messages.unshift({ ...SYSTEM });
    } else {
      const next = messages[idx + 1];
      const drop = next && next.role === "assistant" ? 2 : 1;
      messages.splice(idx, drop);
    }
    persist();
    renderLog();
  }

  function splitStartIndex(idx) {
    const item = messages[idx];
    if (!item || item.role === "system") return -1;
    if (item.role === "assistant" && idx > 0 && messages[idx - 1].role === "user") {
      return idx - 1;
    }
    return idx;
  }

  function canSplit(idx) {
    if (inFlight || modelLoading) return false;
    const start = splitStartIndex(idx);
    if (start < 0) return false;
    return messages.slice(0, start).some((msg) => msg.role !== "system");
  }

  function splitAfterTurn(idx) {
    if (inFlight || modelLoading) return;
    const start = splitStartIndex(idx);
    if (start < 0) return;
    const tail = cloneMessages(messages.slice(start)).filter((msg) => msg.role !== "system");
    const kept = messages.slice(0, start);
    if (!kept.some((msg) => msg.role !== "system") || !tail.length) return;
    cancelEdit();
    clearPendingImage();
    const mode = activeMode();
    messages = kept;
    if (!messages.some((msg) => msg.role === "system")) messages.unshift({ ...SYSTEM });
    touchActive();
    persist();
    const current = activeChat();
    const chat = emptyChat(mode, mode === "code" ? workspaceId(current) : "");
    chat.messages = [{ ...SYSTEM }, ...tail];
    chat.title = titleFromMessages(chat.messages, chat);
    chat.updatedAt = Date.now();
    store.chats.unshift(chat);
    store.activeId = chat.id;
    messages = cloneMessages(chat.messages);
    persist();
    resetRecall();
    restoreCompose(chat.id);
    renderLog();
    refreshFiles();
    hideHistoryMenu();
    hideMoreMenu();
    setSidebarOpen(false);
    input.focus();
  }

  function canBranch(idx) {
    if (inFlight || modelLoading) return false;
    if (!Number.isInteger(idx) || idx < 0 || idx >= messages.length) return false;
    const item = messages[idx];
    if (!item || item.role === "system") return false;
    return messages.slice(0, idx + 1).some((msg) => msg.role !== "system");
  }

  function userTurnIndex(idx) {
    const item = messages[idx];
    if (!item) return -1;
    if (item.role === "user") return idx;
    if (item.role === "assistant" && idx > 0 && messages[idx - 1].role === "user") return idx - 1;
    return idx;
  }

  function branchTurnLabel(idx) {
    let n = 0;
    for (let i = 0; i <= idx; i += 1) {
      if (messages[i] && messages[i].role !== "system") n += 1;
    }
    return n;
  }

  async function branchFromTurn(idx) {
    if (!canBranch(idx)) return;
    const current = activeChat();
    if (!current) return;
    persist();
    const srcTitle = String(current.title || "New chat");
    const turnNum = branchTurnLabel(idx);
    const copied = cloneMessages(messages.slice(0, idx + 1));
    const mode = activeMode();
    const parentId = mode === "code" ? workspaceId(current) : "";
    const chat = emptyChat(mode, parentId);
    chat.messages = copied.length ? copied : [{ ...SYSTEM }];
    if (!chat.messages.some((m) => m.role === "system")) chat.messages.unshift({ ...SYSTEM });
    chat.title = "Branch of " + srcTitle;
    if (chat.title.length > 120) chat.title = chat.title.slice(0, 117) + "…";
    chat.titleLocked = true;
    chat.updatedAt = Date.now();
    chat.branchedFrom = {
      chatId: current.id,
      title: srcTitle,
      turn: idx,
    };
    store.chats.unshift(chat);
    store.activeId = chat.id;
    messages = cloneMessages(chat.messages);
    persist();
    resetRecall();
    restoreCompose(chat.id);
    renderLog();
    refreshFiles();
    hideHistoryMenu();
    hideMoreMenu();
    setSidebarOpen(false);
    input.focus();
    showBranchToast(turnNum, srcTitle);
  }

  function showBranchToast(turnNum, srcTitle) {
    let toast = document.getElementById("branch-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "branch-toast";
      toast.className = "branch-toast";
      document.body.appendChild(toast);
    }
    toast.textContent = "Branched from turn " + turnNum + " of " + srcTitle;
    toast.classList.add("is-visible");
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove("is-visible"), 3500);
  }

  function regenerateLast() {
    if (inFlight || modelLoading) return;
    let replayAgent = "";
    if (messages.length && messages[messages.length - 1].role === "assistant") {
      const popped = messages.pop();
      if (activeMode() === "code") replayAgent = normalizeAgent(popped && popped.agent);
    }
    const lastUser = [...messages].reverse().find((item) => item.role === "user");
    if (!lastUser) return;
    persist();
    renderLog();
    const opts = { replay: true };
    if (replayAgent) opts.agent = replayAgent;
    runLoop(lastUser.content, opts).catch((err) => {
      addBubble("assistant", `Error: ${tabbyNetworkErrorMessage(err)}`);
      persist();
    });
  }

  function threadMarkdown(id) {
    return chatMessages(id)
      .filter((item) => {
        if (item.role === "assistant") return true;
        return item.role === "user" && !isHiddenUserTurn(item);
      })
      .map((item) => {
        const who = item.role === "user" ? "You" : "Assistant";
        const body = item.role === "assistant" && TabbyUI.formatAssistantContent
          ? TabbyUI.formatAssistantContent(item.content)
          : item.content;
        return `## ${who}\n\n${String(body || "").trim()}\n`;
      })
      .join("\n");
  }

  function conversationMarkdown(id) {
    const want = id || store.activeId;
    const chat = store.chats.find((item) => item.id === want);
    if (chat && isWorkspaceRoot(chat)) {
      const chunks = nestedChats(chat.id)
        .slice()
        .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0))
        .map((kid) => {
          const body = threadMarkdown(kid.id).trim();
          if (!body) return "";
          const title = String(kid.title || "Chat").trim() || "Chat";
          return `# ${title}\n\n${body}\n`;
        })
        .filter(Boolean);
      return chunks.join("\n---\n\n");
    }
    return threadMarkdown(want);
  }

  function saveUrl(url, filename) {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noreferrer";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function downloadStem() {
    const chat = activeChat();
    const title = (chat && chat.title) || "chat";
    return title.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "chat";
  }

  function exportChat(id) {
    const chat = store.chats.find((item) => item.id === (id || store.activeId));
    const title = (chat && chat.title) || "chat";
    const stem = title.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "chat";
    const blob = new Blob([conversationMarkdown(id)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    saveUrl(url, `${stem}.md`);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function beginRename(id) {
    const chat = store.chats.find((item) => item.id === (id || store.activeId));
    if (!chat || renaming) return;
    renaming = true;
    const field = document.createElement("input");
    field.className = "chat-title-edit";
    field.value = chat.title || defaultChatTitle(chat);
    field.setAttribute("aria-label", "Chat title");
    titleEl.replaceWith(field);
    field.focus();
    field.select();
    const finish = (save) => {
      if (!renaming) return;
      renaming = false;
      const next = String(field.value || "").replace(/\s+/g, " ").trim().slice(0, 80);
      if (save && next) {
        chat.title = next;
        chat.titleLocked = true;
        invalidateChatEmbedding(chat.id);
        persist();
      }
      field.replaceWith(titleEl);
      paintToolbar();
    };
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      }
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    });
    field.addEventListener("blur", () => finish(true));
  }

  function pinTarget(id) {
    const chat = store.chats.find((item) => item.id === (id || store.activeId));
    if (!chat) return null;
    if (chatMode(chat) === "chat") return chat;
    if (isWorkspaceRoot(chat)) return chat;
    const root = store.chats.find((item) => item.id === workspaceId(chat));
    return root && isWorkspaceRoot(root) ? root : null;
  }

  function togglePin(id) {
    const chat = pinTarget(id);
    if (!chat) return;
    chat.pinned = !chat.pinned;
    persist();
  }

  function paintAttach() {
    const on = Boolean(pendingImage || pendingFiles.length);
    if (attachBar) attachBar.hidden = !on;
    if (!attachList) return;
    const frag = document.createDocumentFragment();
    if (pendingImage) {
      frag.appendChild(attachChip({
        key: "image",
        kind: "image",
        name: pendingImage.name || "image",
        preview: pendingImage.preview || pendingImage.dataUrl,
      }));
    }
    pendingFiles.forEach((file) => {
      frag.appendChild(attachChip({
        key: file.path,
        kind: file.kind,
        name: file.path,
        preview: file.preview,
      }));
    });
    attachList.replaceChildren(frag);
    paintFilesTree();
  }

  function attachChip(item) {
    const chip = document.createElement("div");
    chip.className = "chat-attach-chip";
    chip.dataset.key = item.key;
    if (item.kind === "image" && item.preview) {
      const img = document.createElement("img");
      img.alt = "";
      img.src = item.preview;
      chip.appendChild(img);
    }
    const name = document.createElement("span");
    name.className = "chat-attach-name";
    name.textContent = item.name;
    chip.appendChild(name);
    const clear = document.createElement("button");
    clear.className = "btn ghost chat-queue-clear";
    clear.type = "button";
    clear.dataset.detach = item.key;
    clear.setAttribute("aria-label", `Remove ${item.name}`);
    clear.textContent = "×";
    chip.appendChild(clear);
    return chip;
  }

  function hideAttachMenu() {
    if (!attachMenu || !attachBtn) return;
    attachMenu.hidden = true;
    attachBtn.setAttribute("aria-expanded", "false");
  }

  function paintAttachMenu() {
    if (!attachMenu) return;
    const frag = document.createDocumentFragment();
    const add = (key, label, extra) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.attach = key;
      if (extra) Object.assign(btn.dataset, extra);
      btn.textContent = label;
      frag.appendChild(btn);
    };
    add("image", "Attach image");
    add("gallery", "From gallery");
    if (activeMode() !== "code") {
      add("context", "Attach files");
      attachMenu.replaceChildren(frag);
      return;
    }
    add("upload", "Upload files to project");
    add("upload-folder", "Upload folder to project");
    add("upload-gallery", "Upload from gallery");
    const fileRows = filesListing.filter((row) => row.kind !== "dir");
    if (fileRows.length) {
      const mark = document.createElement("div");
      mark.className = "chat-attach-label";
      mark.textContent = "Project files";
      frag.appendChild(mark);
      fileRows.forEach((row) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.attach = "file";
        btn.dataset.path = row.path;
        btn.className = isPendingFile(row.path) ? "is-on" : "";
        btn.textContent = row.path;
        frag.appendChild(btn);
      });
    }
    attachMenu.replaceChildren(frag);
  }

  function toggleAttachMenu() {
    if (modelLoading) return;
    const open = Boolean(attachMenu && attachMenu.hidden);
    hideMoreMenu();
    hideFilesMoreMenu();
    hideUploadMenu();
    if (!open) {
      hideAttachMenu();
      return;
    }
    paintAttachMenu();
    attachMenu.hidden = false;
    if (attachBtn) attachBtn.setAttribute("aria-expanded", "true");
  }

  function clearPendingImage() {
    pendingImage = null;
    pendingFiles = [];
    if (fileInput) fileInput.value = "";
    if (contextInput) contextInput.value = "";
    if (uploadInput) uploadInput.value = "";
    if (uploadDirInput) uploadDirInput.value = "";
    paintAttach();
  }

  function detachPending(key) {
    if (key === "image") {
      pendingImage = null;
      if (fileInput) fileInput.value = "";
    } else {
      pendingFiles = pendingFiles.filter((file) => file.path !== key);
    }
    paintAttach();
  }

  function uniqueProjectPath(rel) {
    const path = String(rel || "").replace(/^\/+/, "");
    const names = new Set(filesListing.map((row) => row.path));
    if (!names.has(path)) return path;
    const suffix = fileSuffix(path);
    const stem = suffix && path.endsWith(suffix) ? path.slice(0, -suffix.length) : path;
    for (let i = 2; i < 100; i += 1) {
      const next = `${stem}-${i}${suffix}`;
      if (!names.has(next)) return next;
    }
    return `${stem}-${Date.now()}${suffix}`;
  }

  async function attachGalleryItems(items) {
    if (modelLoading) return;
    const list = Array.isArray(items) ? items : [];
    let overflow = false;
    for (const item of list) {
      if (pendingFiles.length >= MAX_ATTACH) {
        overflow = true;
        break;
      }
      const name = String((item && item.name) || "image.png");
      const url = TabbyUI.resolveUiUrl((item && item.url) || "");
      if (!url) continue;
      const path = uniqueAttachPath(name);
      if (isPendingFile(path)) continue;
      const res = await fetch(url, { credentials: "same-origin" });
      if (!res.ok) throw new Error("Could not read that image.");
      const dataUrl = await blobToDataUrl(await res.blob());
      const preview = await resizeDataUrl(dataUrl, 320, 0.72);
      const compact = await resizeDataUrl(dataUrl, 1280, 0.82);
      pendingFiles.push({ path, kind: "image", dataUrl: compact, preview });
    }
    paintAttach();
    if (overflow) addBubble("assistant", "Error: Too many attached files.");
    if (input) input.focus();
  }

  async function uploadGalleryItems(items, { attach = false, open = false } = {}) {
    if (activeMode() !== "code") {
      await attachGalleryItems(items);
      return;
    }
    const chatId = activeWorkspaceId();
    const prefix = filesFocusDir ? `${String(filesFocusDir).replace(/\/+$/, "")}/` : "images/";
    const list = Array.isArray(items) ? items : [];
    let lastPath = "";
    let written = 0;
    for (const item of list) {
      const name = String((item && item.name) || "image.png");
      const url = TabbyUI.resolveUiUrl((item && item.url) || "");
      if (!url) continue;
      const res = await fetch(url, { credentials: "same-origin" });
      if (!res.ok) throw new Error("Could not read that image.");
      const blob = await res.blob();
      if (blob.size > 8 * 1024 * 1024) {
        addBubble("assistant", `Error: ${name} must be under 8 MB.`);
        continue;
      }
      const path = uniqueProjectPath(prefix + name);
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/file`,
        { method: "POST", body: { path, bytes_b64: await blobToBase64(blob) } }
      );
      applyListing(data, chatId);
      if (chatId !== activeWorkspaceId()) continue;
      const writtenPath = data.path || path;
      written += 1;
      lastPath = writtenPath;
      if (attach) await attachProjectFile(writtenPath, { toggle: false });
    }
    if (open && lastPath && written === 1) openFileTab(lastPath);
  }

  async function pickAndAttachGallery() {
    if (!TabbyUI.pickGallery) return;
    const items = await TabbyUI.pickGallery({ title: "Attach from gallery", confirm: "Attach" });
    if (!items || !items.length) return;
    await attachGalleryItems(items);
  }

  async function pickAndUploadGallery({ attach = false } = {}) {
    if (!TabbyUI.pickGallery) return;
    const items = await TabbyUI.pickGallery({
      title: attach ? "Add from gallery" : "Upload from gallery",
      confirm: "Add to project",
    });
    if (!items || !items.length) return;
    await uploadGalleryItems(items, { attach, open: !attach && items.length === 1 });
  }

  async function consumeGalleryUse() {
    const job = TabbyUI.takeGalleryUse && TabbyUI.takeGalleryUse();
    if (!job || !Array.isArray(job.items) || !job.items.length) return;
    try {
      if (job.action === "upload") await uploadGalleryItems(job.items, { attach: false, open: job.items.length === 1 });
      else await attachGalleryItems(job.items);
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not read file."));
      reader.readAsDataURL(blob);
    });
  }

  async function blobToBase64(blob) {
    const dataUrl = await blobToDataUrl(blob);
    const at = dataUrl.indexOf(",");
    return at >= 0 ? dataUrl.slice(at + 1) : dataUrl;
  }

  async function attachProjectFile(path, opts) {
    const row = filesListing.find((item) => item.path === path);
    if (!row) return;
    if (isPendingFile(path)) {
      if (!opts || opts.toggle !== false) detachPending(path);
      return;
    }
    if (pendingFiles.length >= MAX_ATTACH) {
      addBubble("assistant", "Error: Too many attached files.");
      return;
    }
    if (row.kind === "image") {
      const res = await fetch(fileUrl(activeWorkspaceId(), path), { credentials: "same-origin" });
      if (!res.ok) throw new Error("Could not read that file.");
      const dataUrl = await blobToDataUrl(await res.blob());
      const preview = await resizeDataUrl(dataUrl, 320, 0.72);
      pendingFiles.push({ path, kind: "image", dataUrl, preview });
    } else if (row.editable) {
      const tab = findTab(path);
      let text = tab && tab.state === "ready" ? String(tab.text || "") : "";
      if (!(tab && tab.state === "ready")) {
        const res = await fetch(fileUrl(activeWorkspaceId(), path), { credentials: "same-origin" });
        if (!res.ok) throw new Error("Could not read that file.");
        text = await res.text();
      }
      if (text.length > ATTACH_TEXT_LIMIT) text = `${text.slice(0, ATTACH_TEXT_LIMIT)}\n…(truncated)`;
      pendingFiles.push({ path, kind: "text", text });
    } else {
      addBubble("assistant", "Error: That file cannot be attached.");
      return;
    }
    paintAttach();
  }

  function defaultNewPath(dir) {
    const prefix = dir ? `${String(dir).replace(/\/+$/, "")}/` : "";
    const names = new Set(filesListing.map((row) => row.path));
    if (!names.has(`${prefix}untitled.txt`)) return `${prefix}untitled.txt`;
    for (let i = 2; i < 100; i += 1) {
      const name = `${prefix}untitled-${i}.txt`;
      if (!names.has(name)) return name;
    }
    return `${prefix}untitled-${Date.now()}.txt`;
  }

  async function createUserFile(dir) {
    const folder = dir != null && dir !== ""
      ? String(dir).replace(/\/+$/, "")
      : filesFocusDir;
    const raw = await TabbyUI.promptModal({
      title: "New file",
      text: "Relative path in this chat's project.",
      label: "Path",
      yes: "Create",
      value: defaultNewPath(folder),
      placeholder: folder ? `${folder}/index.html` : "index.html",
    });
    if (raw == null) return;
    let path = String(raw).trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!path || path.includes("..") || path.startsWith("~")) {
      addBubble("assistant", "Error: Enter a relative path such as index.html.");
      return;
    }
    if (!fileSuffix(path)) path = `${path}.txt`;
    if (!TEXT_SUFFIXES.has(fileSuffix(path))) {
      addBubble("assistant", "Error: Use a text file type such as .html, .css, .js, or .txt.");
      return;
    }
    if (filesListing.some((row) => row.path === path)) {
      openFileTab(path);
      return;
    }
    try {
      const chatId = activeWorkspaceId();
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/file?path=${encodeURIComponent(path)}`,
        { method: "PUT", body: { contents: "" } }
      );
      if (!applyListing(data, chatId)) return;
      const written = data.path || path;
      filesFocusDir = fileDir(written);
      openFileTab(written);
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function createUserFolder(dir) {
    const folder = dir != null && dir !== ""
      ? String(dir).replace(/\/+$/, "")
      : filesFocusDir;
    const raw = await TabbyUI.promptModal({
      title: "New folder",
      text: "Folder name in this chat's project.",
      label: "Folder",
      yes: "Create",
      value: folder ? `${folder}/` : "",
      placeholder: folder ? `${folder}/css` : "css",
    });
    if (raw == null) return;
    const path = String(raw).trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!path || path.includes("..") || path.startsWith("~")) {
      addBubble("assistant", "Error: Enter a relative folder such as css.");
      return;
    }
    filesOpenFolders.add(path);
    try {
      const chatId = activeWorkspaceId();
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/folder?path=${encodeURIComponent(path)}`,
        { method: "PUT" }
      );
      if (!applyListing(data, chatId)) return;
      const written = data.path || path;
      filesFocusDir = written;
      filesOpenFolders.add(written);
      folderAncestors(written).forEach((dir) => filesOpenFolders.add(dir));
      paintAttach();
      paintFiles();
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  function retargetPath(from, to) {
    if (!from || !to || from === to) return;
    const tab = findTab(from);
    if (tab) {
      tab.path = to;
      if (activeTab === from) activeTab = to;
      if (editorPane && editorPane.dataset.key === from) editorPane.dataset.key = to;
    }
    openTabs.forEach((item) => {
      if (!isHistoryTab(item) || item.filePath !== from) return;
      const next = historyTabKey(to, item.revId);
      if (activeTab === item.path) activeTab = next;
      item.filePath = to;
      item.path = next;
    });
    if (filesSelected === from) filesSelected = to;
    pendingFiles.forEach((file) => {
      if (file.path === from) file.path = to;
    });
  }

  function nextCopyPath(path) {
    const slash = String(path || "").lastIndexOf("/");
    const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
    const name = slash >= 0 ? path.slice(slash + 1) : path;
    const at = name.lastIndexOf(".");
    const stem = at > 0 ? name.slice(0, at) : name;
    const ext = at > 0 ? name.slice(at) : "";
    const names = new Set(filesListing.map((row) => row.path));
    for (let i = 1; i < 100; i += 1) {
      const dest = `${dir}${stem}-copy${i === 1 ? "" : `-${i}`}${ext}`;
      if (!names.has(dest)) return dest;
    }
    return `${dir}${stem}-copy-${Date.now()}${ext}`;
  }

  async function renameProjectFile(path) {
    const raw = await TabbyUI.promptModal({
      title: "Rename file",
      text: "Relative path in this chat's project.",
      label: "Path",
      yes: "Rename",
      value: path,
    });
    if (raw == null) return;
    const dest = String(raw).trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!dest || dest === path) return;
    if (dest.includes("..") || dest.startsWith("~")) {
      addBubble("assistant", "Error: Enter a relative path such as styles.css.");
      return;
    }
    try {
      const chatId = activeWorkspaceId();
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/rename`,
        { method: "POST", body: { path, to: dest } }
      );
      if (chatId !== activeWorkspaceId()) return;
      retargetPath(path, data.path || dest);
      applyListing(data, chatId);
      paintAttach();
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function duplicateProjectFile(path) {
    const dest = nextCopyPath(path);
    const chatId = activeWorkspaceId();
    try {
      const response = await fetch(fileUrl(chatId, path), { credentials: "same-origin" });
      if (!response.ok) throw new Error("Could not read that file.");
      const bytesB64 = await blobToBase64(await response.blob());
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/file`,
        { method: "POST", body: { path: dest, bytes_b64: bytesB64 } }
      );
      if (!applyListing(data, chatId)) return;
      const written = data.path || dest;
      if (TEXT_SUFFIXES.has(fileSuffix(written))) openFileTab(written);
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function deleteProjectFile(path, options) {
    const skipConfirm = Boolean(options && options.skipConfirm);
    if (!skipConfirm) {
      const yes = await TabbyUI.confirmModal({
        title: "Delete file",
        text: `Delete “${path}”? The last version stays in History.`,
        yes: "Delete",
        no: "Cancel",
      });
      if (!yes) return;
    }
    try {
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(activeWorkspaceId())}/file?path=${encodeURIComponent(path)}`,
        { method: "DELETE" }
      );
      filesListing = listingFromData(data, []);
      filesEntry = typeof data.entry === "string" ? data.entry : "";
      const open = findTab(path);
      if (open) open.dirty = false;
      filesSelected = path;
      pendingFiles = pendingFiles.filter((file) => file.path !== path);
      dropChange(path);
      queueDrafts();
      paintAttach();
      paintFiles();
    } catch (err) {
      if (skipConfirm) throw err;
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function deleteProjectFolder(dir) {
    const prefix = String(dir || "").replace(/\/+$/, "");
    if (!prefix) return;
    const paths = filesListing
      .filter((row) => row.path === prefix || row.path.startsWith(`${prefix}/`))
      .map((row) => row.path);
    if (!paths.length) return;
    const yes = await TabbyUI.confirmModal({
      title: "Delete folder",
      text: `Delete “${prefix}” and ${paths.length} file${paths.length === 1 ? "" : "s"}?`,
      yes: "Delete",
      no: "Cancel",
    });
    if (!yes) return;
    try {
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(activeWorkspaceId())}/folder?path=${encodeURIComponent(prefix)}`,
        { method: "DELETE" }
      );
      applyListing(data);
      paths.forEach((path) => {
        const open = findTab(path);
        if (open) open.dirty = false;
        pendingFiles = pendingFiles.filter((file) => file.path !== path);
      });
      if (filesSelected === prefix || filesSelected.startsWith(`${prefix}/`)) filesSelected = "";
      paintAttach();
      paintFiles();
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function renameProjectFolder(dir) {
    const prefix = String(dir || "").replace(/\/+$/, "");
    if (!prefix) return;
    const raw = await TabbyUI.promptModal({
      title: "Rename folder",
      text: "New folder path in this chat's project.",
      label: "Folder",
      yes: "Rename",
      value: prefix,
    });
    if (raw == null) return;
    const dest = String(raw).trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!dest || dest === prefix) return;
    if (dest.includes("..") || dest.startsWith("~")) {
      addBubble("assistant", "Error: Enter a relative folder such as css.");
      return;
    }
    try {
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(activeWorkspaceId())}/folder`,
        { method: "POST", body: { path: prefix, to: dest } }
      );
      (Array.isArray(data.moved) ? data.moved : []).forEach((row) => {
        if (row && row.from && row.to) retargetPath(row.from, row.to);
      });
      applyListing(data);
      filesFocusDir = dest;
      filesOpenFolders.add(dest);
      paintAttach();
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  function treeDragPayload(event) {
    const transfer = event.dataTransfer;
    if (!transfer) return null;
    const path = transfer.getData(TREE_DRAG) || transfer.getData("text/plain");
    const kind = transfer.getData("application/x-tabby-kind") || "file";
    if (!path) return null;
    return { path, kind };
  }

  function treeHasDrag(event) {
    return Array.from((event.dataTransfer && event.dataTransfer.types) || []).includes(TREE_DRAG);
  }

  function dropDirFor(event) {
    const row = event.target.closest && event.target.closest(".chat-file");
    if (!row || !filesTree.contains(row)) return "";
    if (row.dataset.kind === "dir") return row.dataset.path || "";
    return fileDir(row.dataset.path || "");
  }

  function moveDest(src, kind, dir) {
    const name = fileBase(src);
    if (!name) return "";
    return dir ? `${dir}/${name}` : name;
  }

  function invalidTreeMove(src, kind, dest) {
    if (!src || !dest || src === dest) return true;
    if (kind === "dir" && (dest === src || dest.startsWith(`${src}/`))) return true;
    return false;
  }

  function markTreeDrop(event) {
    if (filesTree) {
      filesTree.querySelectorAll(".chat-file.is-drop-target").forEach((node) => {
        node.classList.remove("is-drop-target");
      });
    }
    const row = event.target.closest && event.target.closest(".chat-file");
    if (row && filesTree && filesTree.contains(row)) row.classList.add("is-drop-target");
  }

  async function moveProjectItem(src, kind, dir) {
    const dest = moveDest(src, kind, dir);
    if (invalidTreeMove(src, kind, dest)) return;
    const exists = kind === "dir"
      ? filesListing.some((row) => row.path === dest || row.path.startsWith(`${dest}/`))
      : filesListing.some((row) => row.path === dest);
    if (exists) {
      const yes = await TabbyUI.confirmModal({
        title: kind === "dir" ? "Replace folder?" : "Replace file?",
        text: `${dest} already exists. Replace it?`,
        yes: "Replace",
        no: "Cancel",
      });
      if (!yes) return;
      try {
        if (kind === "dir") {
          await TabbyUI.api(
            `workspace/${encodeURIComponent(activeWorkspaceId())}/folder?path=${encodeURIComponent(dest)}`,
            { method: "DELETE" }
          );
        } else {
          await TabbyUI.api(
            `workspace/${encodeURIComponent(activeWorkspaceId())}/file?path=${encodeURIComponent(dest)}`,
            { method: "DELETE" }
          );
        }
      } catch (err) {
        addBubble("assistant", `Error: ${err.message}`);
        return;
      }
    }
    try {
      if (kind === "dir") {
        const data = await TabbyUI.api(
          `workspace/${encodeURIComponent(activeWorkspaceId())}/folder`,
          { method: "POST", body: { path: src, to: dest } }
        );
        (Array.isArray(data.moved) ? data.moved : []).forEach((row) => {
          if (row && row.from && row.to) retargetPath(row.from, row.to);
        });
        applyListing(data);
        filesFocusDir = dest;
        filesOpenFolders.add(dest);
      } else {
        const data = await TabbyUI.api(
          `workspace/${encodeURIComponent(activeWorkspaceId())}/rename`,
          { method: "POST", body: { path: src, to: dest } }
        );
        retargetPath(src, data.path || dest);
        applyListing(data);
      }
      paintAttach();
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function saveCodeAsFile(code, lang) {
    const ext = langExt(lang);
    const suggested = defaultNewPath().replace(/untitled(?:-\d+)?\.txt$/, `snippet${ext}`);
    const raw = await TabbyUI.promptModal({
      title: "Save as file",
      text: "Relative path in this chat's project.",
      label: "Path",
      yes: "Save",
      value: suggested.endsWith(ext) ? suggested : `snippet${ext}`,
      placeholder: `snippet${ext}`,
    });
    if (raw == null) return;
    let path = String(raw).trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!path || path.includes("..") || path.startsWith("~")) {
      addBubble("assistant", "Error: Enter a relative path such as snippet.js.");
      return;
    }
    if (!fileSuffix(path)) path = `${path}${ext}`;
    if (!TEXT_SUFFIXES.has(fileSuffix(path))) {
      addBubble("assistant", "Error: Use a text file type such as .html, .css, .js, or .txt.");
      return;
    }
    try {
      const chatId = activeWorkspaceId();
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/file?path=${encodeURIComponent(path)}`,
        { method: "PUT", body: { contents: String(code || "") } }
      );
      if (!applyListing(data, chatId)) return;
      openFileTab(data.path || path);
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function closeOtherTabs(path) {
    const keep = path || activeTab;
    const drop = openTabs.filter((tab) => tab.path !== keep).map((tab) => tab.path);
    for (const item of drop) {
      await closeTab(item);
    }
  }

  async function closeAllTabs() {
    const drop = openTabs.map((tab) => tab.path);
    for (const item of drop) {
      await closeTab(item);
    }
  }

  function downloadZip(paths) {
    const listing = filesListing.filter((row) => row && row.path && row.kind !== "dir" && !row.missing);
    if (!listing.length) return;
    const picked = Array.isArray(paths) ? paths.filter(Boolean) : selectedFilePaths();
    const query = picked.length && picked.length < listing.length
      ? `?paths=${encodeURIComponent(picked.join(","))}`
      : "";
    fetch(TabbyUI.path(`workspace/${encodeURIComponent(activeWorkspaceId())}/zip${query}`), {
      credentials: "same-origin",
    })
      .then((response) => {
        if (!response.ok) throw new Error("Could not download the zip.");
        return response.blob();
      })
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        saveUrl(url, `${downloadStem()}.zip`);
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      })
      .catch((err) => {
        addBubble("assistant", `Error: ${err.message}`);
      });
  }

  async function clearProjectFiles() {
    const yes = await TabbyUI.confirmModal({
      title: "Clear files",
      text: "Delete every file in this workspace?",
      yes: "Clear",
      no: "Cancel",
    });
    if (!yes) return;
    try {
      await TabbyUI.api(`workspace/${encodeURIComponent(activeWorkspaceId())}`, { method: "DELETE" });
      filesListing = [];
      filesSelected = "";
      filesEntry = "";
      pendingFiles = [];
      resetTabs();
      if (tabsChat) tabsByChat[tabsChat] = { openTabs, activeTab };
      resetFilesTreeState();
      paintAttach();
      paintFiles();
    } catch (err) {
      addBubble("assistant", `Error: ${err.message}`);
    }
  }

  async function pasteCompose() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) insertCompose(text);
    } catch {
      /* clipboard permission denied */
    }
  }

  function cleanUploadRel(rel) {
    return String(rel || "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .split("/")
      .filter((part) => part && part !== "." && part !== "..");
  }

  function skipUploadParts(parts) {
    if (!parts.length) return true;
    if (parts.some((part) => SKIP_UPLOAD_DIRS.has(part))) return true;
    return SKIP_UPLOAD_FILES.has(String(parts[parts.length - 1] || "").toLowerCase());
  }

  function normalizeUploadItems(fileList) {
    return Array.from(fileList || []).filter(Boolean).map((item) => {
      if (item && item.file) {
        return { file: item.file, rel: String(item.rel || item.file.name || "file") };
      }
      const file = item;
      return { file, rel: String(file.webkitRelativePath || file.name || "file") };
    });
  }

  function readDirEntries(reader) {
    return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
  }

  function readEntryFile(entry) {
    return new Promise((resolve, reject) => entry.file(resolve, reject));
  }

  async function collectEntry(entry, prefix, out) {
    if (!entry) return;
    if (entry.isFile) {
      if (SKIP_UPLOAD_FILES.has(String(entry.name || "").toLowerCase())) return;
      const file = await readEntryFile(entry);
      out.push({ file, rel: `${prefix}${entry.name}` });
      return;
    }
    if (!entry.isDirectory || SKIP_UPLOAD_DIRS.has(entry.name)) return;
    const next = `${prefix}${entry.name}/`;
    const reader = entry.createReader();
    let batch = await readDirEntries(reader);
    while (batch.length) {
      for (const child of batch) await collectEntry(child, next, out);
      batch = await readDirEntries(reader);
    }
  }

  async function readDirHandle(dirHandle, prefix, out) {
    if (!dirHandle || SKIP_UPLOAD_DIRS.has(dirHandle.name)) return out;
    for await (const [name, handle] of dirHandle.entries()) {
      if (handle.kind === "directory") {
        if (SKIP_UPLOAD_DIRS.has(name)) continue;
        await readDirHandle(handle, `${prefix}/${name}`, out);
      } else if (handle.kind === "file") {
        if (SKIP_UPLOAD_FILES.has(String(name || "").toLowerCase())) continue;
        const file = await handle.getFile();
        out.push({ file, rel: `${prefix}/${name}` });
      }
    }
    return out;
  }

  async function itemsFromDataTransfer(dt) {
    const items = dt && dt.items;
    if (items && items.length) {
      const entries = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind !== "file") continue;
        const entry = item.webkitGetAsEntry && item.webkitGetAsEntry();
        if (entry) entries.push(entry);
      }
      if (entries.length) {
        const out = [];
        for (const entry of entries) await collectEntry(entry, "", out);
        return out;
      }
    }
    return Array.from((dt && dt.files) || []);
  }

  function uniqueAttachPath(rel) {
    const path = cleanUploadRel(rel).join("/") || "file";
    if (!isPendingFile(path)) return path;
    const suffix = fileSuffix(path);
    const stem = suffix && path.endsWith(suffix) ? path.slice(0, -suffix.length) : path;
    for (let i = 2; i < 100; i += 1) {
      const next = `${stem}-${i}${suffix}`;
      if (!isPendingFile(next)) return next;
    }
    return `${stem}-${Date.now()}${suffix}`;
  }

  function looksLikeImageFile(file, path) {
    if (IMAGE_SUFFIXES.has(fileSuffix(path))) return true;
    return /^image\/(png|jpe?g|webp|gif)\b/.test(String(file && file.type || "").toLowerCase());
  }

  async function attachLocalContextFile(file, rel) {
    if (!file || modelLoading) return false;
    const parts = cleanUploadRel(rel || file.name || "file");
    if (skipUploadParts(parts)) return false;
    const path = uniqueAttachPath(parts.join("/") || file.name || "file");
    if (pendingFiles.length >= MAX_ATTACH) {
      addBubble("assistant", "Error: Too many attached files.");
      return false;
    }
    if (looksLikeImageFile(file, path)) {
      if (file.size > 8 * 1024 * 1024) {
        addBubble("assistant", `Error: ${path} must be under 8 MB.`);
        return false;
      }
      const dataUrl = await blobToDataUrl(file);
      const preview = await resizeDataUrl(dataUrl, 320, 0.72);
      const compact = await resizeDataUrl(dataUrl, 1280, 0.82);
      pendingFiles.push({ path, kind: "image", dataUrl: compact, preview });
      paintAttach();
      return true;
    }
    if (BINARY_SUFFIXES.has(fileSuffix(path))) {
      addBubble("assistant", `Error: ${path} is not a text or image file.`);
      return false;
    }
    if (file.size > 1 * 1024 * 1024) {
      addBubble("assistant", `Error: ${path} is larger than 1 MB.`);
      return false;
    }
    let text = await file.text();
    if (text.includes("\0")) {
      addBubble("assistant", `Error: ${path} is not a text file.`);
      return false;
    }
    if (text.length > ATTACH_TEXT_LIMIT) text = `${text.slice(0, ATTACH_TEXT_LIMIT)}\n…(truncated)`;
    pendingFiles.push({ path, kind: "text", text });
    paintAttach();
    return true;
  }

  async function attachLocalContextFiles(fileList) {
    const items = normalizeUploadItems(fileList);
    let overflow = false;
    for (const item of items) {
      if (pendingFiles.length >= MAX_ATTACH) {
        overflow = true;
        break;
      }
      await attachLocalContextFile(item.file, item.rel);
    }
    if (overflow) addBubble("assistant", "Error: Too many attached files.");
  }

  async function pickLocalFiles({ attach = false, dir = "", folder = false, context = false } = {}) {
    uploadWantsAttach = attach;
    uploadWantsContext = context;
    uploadTargetDir = dir || "";
    if (context) {
      if (contextInput) contextInput.click();
      return;
    }
    if (folder && typeof window.showDirectoryPicker === "function") {
      try {
        const handle = await window.showDirectoryPicker({ mode: "read" });
        const items = [];
        await readDirHandle(handle, handle.name || "folder", items);
        await uploadLocalFiles(items, {
          attach,
          open: !attach && items.length === 1,
          dir: uploadTargetDir,
        });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    const input = folder ? uploadDirInput : uploadInput;
    if (input) input.click();
  }

  async function uploadLocalFiles(fileList, { attach = false, open = false, dir = "" } = {}) {
    const chatId = activeWorkspaceId();
    let items = normalizeUploadItems(fileList);
    const prefix = dir ? `${String(dir).replace(/\/+$/, "")}/` : "";
    if (items.length > 200) {
      addBubble("assistant", "Error: Too many files (max 200).");
      items = items.slice(0, 200);
    }
    let lastText = "";
    const errors = [];
    let skipped = 0;
    let written = 0;
    for (const item of items) {
      const parts = cleanUploadRel(item.rel);
      if (skipUploadParts(parts)) {
        skipped += 1;
        continue;
      }
      const name = prefix + parts.join("/");
      const file = item.file;
      const suffix = fileSuffix(name);
      if (!TEXT_SUFFIXES.has(suffix) && !IMAGE_SUFFIXES.has(suffix)) {
        errors.push(`${name} is not a text or image file.`);
        continue;
      }
      if (TEXT_SUFFIXES.has(suffix) && file.size > 1 * 1024 * 1024) {
        errors.push(`${name} is larger than 1 MB.`);
        continue;
      }
      if (IMAGE_SUFFIXES.has(suffix) && file.size > 8 * 1024 * 1024) {
        errors.push(`${name} must be under 8 MB.`);
        continue;
      }
      const bytesB64 = await blobToBase64(file);
      const data = await TabbyUI.api(
        `workspace/${encodeURIComponent(chatId)}/file`,
        { method: "POST", body: { path: name, bytes_b64: bytesB64 } }
      );
      applyListing(data, chatId);
      if (chatId !== activeWorkspaceId()) continue;
      const path = data.path || name;
      written += 1;
      if (attach) await attachProjectFile(path, { toggle: false });
      if (TEXT_SUFFIXES.has(fileSuffix(path))) lastText = path;
    }
    if (errors.length) {
      const extra = errors.length > 3 ? ` (+${errors.length - 3} more)` : "";
      addBubble("assistant", `Error: ${errors.slice(0, 3).join(" ")}${extra}`);
    } else if (!written && skipped) {
      addBubble("assistant", "Error: Nothing in that folder could be added.");
    }
    if (open && lastText && items.length === 1) openFileTab(lastText);
  }

  function resizeDataUrl(dataUrl, maxEdge, quality) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        let w = img.width;
        let h = img.height;
        const edge = Math.max(w, h) || 1;
        if (edge > maxEdge) {
          const scale = maxEdge / edge;
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#111318";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  async function setPendingImageFromFile(file) {
    if (!file || modelLoading) return;
    if (!/^image\//.test(file.type || "")) {
      addBubble("assistant", "Error: Attach a PNG, JPEG, WebP, or GIF.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      addBubble("assistant", "Error: Image must be under 8 MB.");
      return;
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not read image."));
      reader.readAsDataURL(file);
    });
    const preview = await resizeDataUrl(dataUrl, 320, 0.72);
    const compact = await resizeDataUrl(dataUrl, 1280, 0.82);
    pendingImage = { name: file.name || "image", dataUrl: compact, preview };
    paintAttach();
  }

  function outboundUserText(item) {
    let text = String(item.content || "");
    const files = Array.isArray(item.attachedFiles) ? item.attachedFiles : [];
    const textBlocks = files
      .filter((file) => file.kind !== "image" && file.path && typeof file.text === "string")
      .map((file) => `Attached file \`${file.path}\`:\n\`\`\`\n${file.text}\n\`\`\``);
    const imageBlocks = files
      .filter((file) => file.kind === "image" && file.path)
      .map((file) => `Attached project image: \`${file.path}\``);
    const blocks = [...imageBlocks, ...textBlocks];
    if (blocks.length) text = text ? `${text}\n\n${blocks.join("\n\n")}` : blocks.join("\n\n");
    return text;
  }

  function outboundAssistant(item, code) {
    const out = { role: "assistant", content: item.content };
    if (code && Array.isArray(item.tool_calls) && item.tool_calls.length) {
      out.tool_calls = cleanedToolCalls(item.tool_calls);
      out.content = "";
    }
    return out;
  }

  function outboundTool(item) {
    const text = String(item.content || "");
    const out = { role: "tool", content: text };
    if (item.tool_call_id) out.tool_call_id = item.tool_call_id;
    if (item.name) out.name = item.name;
    if (item.imageData && String(item.imageData).startsWith("data:image")) {
      const parts = [];
      if (text) parts.push({ type: "text", text });
      parts.push({ type: "image_url", image_url: { url: item.imageData } });
      out.content = parts;
    }
    return out;
  }

  function outboundMessages() {
    const code = activeMode() === "code";
    return messages
      .filter((item) => item.role !== "system")
      .filter((item) => code || item.role !== "tool")
      .map((item) => {
        if (item.role === "tool") return outboundTool(item);
        if (item.role === "assistant") return outboundAssistant(item, code);
        if (item.role !== "user") return { role: item.role, content: item.content };
        const text = outboundUserText(item);
        const images = [];
        if (item.imageData) images.push(item.imageData);
        (item.attachedFiles || []).forEach((file) => {
          if (file.kind === "image" && file.dataUrl && !images.includes(file.dataUrl)) {
            images.push(file.dataUrl);
          }
        });
        if (!images.length) return { role: "user", content: text };
        const content = [];
        if (text) content.push({ type: "text", text });
        images.forEach((url) => content.push({ type: "image_url", image_url: { url } }));
        return { role: "user", content };
      });
  }

  function saveSettings() {
    patchPrefs({ samplers: { ...settings } });
  }

  function showDialog({ title, html, yes = "Close" }) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "dialog-modal";
      wrap.setAttribute("role", "dialog");
      wrap.setAttribute("aria-modal", "true");
      wrap.innerHTML =
        '<div class="dialog-card">' +
        "<h2></h2>" +
        '<div class="dialog-body"></div>' +
        '<div class="dialog-actions">' +
        '<button type="button" class="btn primary dialog-yes"></button>' +
        "</div></div>";
      wrap.querySelector("h2").textContent = title || "";
      wrap.querySelector(".dialog-body").innerHTML = html || "";
      wrap.querySelector(".dialog-yes").textContent = yes;
      const finish = () => {
        document.removeEventListener("keydown", onKey);
        wrap.remove();
        resolve();
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") finish();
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

  function showShortcuts() {
    return TabbyUI.showShortcuts();
  }

  function showSettings() {
    const fields = [
      { key: "temperature", label: "Temperature", min: "0", max: "2", step: "0.1", fallback: 0.7 },
      { key: "top_p", label: "Top P", min: "0", max: "1", step: "0.05", fallback: 1 },
      { key: "min_p", label: "Min P", min: "0", max: "1", step: "0.01", fallback: 0 },
      { key: "frequency_penalty", label: "Frequency penalty", min: "-2", max: "2", step: "0.1", fallback: 0 },
      { key: "presence_penalty", label: "Presence penalty", min: "-2", max: "2", step: "0.1", fallback: 0 },
      { key: "max_tokens", label: "Max tokens", min: "16", max: "32768", step: "16", fallback: 2048 },
    ];
    const wrap = document.createElement("div");
    wrap.className = "dialog-modal";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.innerHTML =
      '<div class="dialog-card"><h2>Sampling</h2>' +
      '<div class="dialog-sampler">' +
      fields.map((field) => (
        `<label>${TabbyUI.escapeHtml(field.label)} <strong data-val="${field.key}"></strong>` +
        `<input data-key="${field.key}" type="range" min="${field.min}" max="${field.max}" step="${field.step}" /></label>`
      )).join("") +
      "</div>" +
      '<p class="muted">Leave at model default unless you want a fixed value for this account.</p>' +
      '<div class="dialog-actions">' +
      '<button type="button" class="btn" id="chat-temp-default">Model default</button>' +
      '<button type="button" class="btn primary" id="chat-temp-save">Save</button>' +
      "</div></div>";
    const paintField = (field) => {
      const range = wrap.querySelector(`[data-key="${field.key}"]`);
      const label = wrap.querySelector(`[data-val="${field.key}"]`);
      const current = settings[field.key];
      range.value = String(current == null ? field.fallback : current);
      label.textContent = current == null ? "default" : String(current);
    };
    fields.forEach((field) => {
      paintField(field);
      const range = wrap.querySelector(`[data-key="${field.key}"]`);
      const label = wrap.querySelector(`[data-val="${field.key}"]`);
      range.addEventListener("input", () => {
        label.textContent = range.value;
      });
    });
    const close = () => {
      document.removeEventListener("keydown", onKey);
      wrap.remove();
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") close();
    };
    wrap.querySelector("#chat-temp-default").addEventListener("click", () => {
      SAMPLER_KEYS.forEach((key) => { settings[key] = null; });
      saveSettings();
      close();
    });
    wrap.querySelector("#chat-temp-save").addEventListener("click", () => {
      fields.forEach((field) => {
        const range = wrap.querySelector(`[data-key="${field.key}"]`);
        settings[field.key] = Number(range.value);
      });
      saveSettings();
      close();
    });
    wrap.addEventListener("click", (ev) => {
      if (ev.target === wrap) close();
    });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(wrap);
  }

  function addBubble(role, text, stick, reasoning, idx, extra) {
    if (role === "assistant") {
      const cleaned = TabbyUI.formatAssistantContent ? TabbyUI.formatAssistantContent(text) : text;
      const isImage = looksLikeImageReply(cleaned);
      const turn = addAssistantTurn({
        content: text,
        reasoning,
        live: false,
        activity: isImage ? { kind: "image" } : undefined,
        elapsed_s: extra && extra.elapsed_s,
        status_label: extra && extra.status_label,
        steps: extra && extra.steps,
        model: extra && extra.model,
      });
      if (idx != null && idx >= 0) turn.node.dataset.msgIdx = String(idx);
      attachSwitchLlm(turn.bubble || turn.node, text);
      attachMsgActions(turn.node, "assistant", idx, text);
      attachPlanBuild(turn.node, idx);
      attachModeHint(turn.bubble || turn.node, idx);
      watchLogChild(turn.node);
      if (stick !== false) stickLog(true);
      return turn.node;
    }
    const row = document.createElement("div");
    row.className = "chat-row";
    if (idx != null && idx >= 0) row.dataset.msgIdx = String(idx);
    const node = document.createElement("div");
    node.className = `bubble ${role}`;
    node.innerHTML = TabbyUI.renderMarkdown(text);
    const preview = extra && (extra.imagePreview || extra.imageData);
    if (preview) {
      const img = document.createElement("img");
      img.className = "chat-thumb";
      img.src = preview;
      img.alt = (extra && extra.imageName) || "Attached image";
      node.appendChild(img);
    }
    const attached = extra && Array.isArray(extra.attachedFiles) ? extra.attachedFiles : [];
    if (attached.length) {
      const rowFiles = document.createElement("div");
      rowFiles.className = "chat-msg-files";
      attached.forEach((file) => {
        if (file.kind === "image" && file.preview) {
          const img = document.createElement("img");
          img.className = "chat-thumb";
          img.src = file.preview;
          img.alt = file.path || "Attached image";
          node.appendChild(img);
          return;
        }
        const chip = document.createElement("span");
        chip.className = "chat-msg-file";
        chip.textContent = file.path || "file";
        rowFiles.appendChild(chip);
      });
      if (rowFiles.childNodes.length) node.appendChild(rowFiles);
    }
    row.appendChild(node);
    attachMsgActions(row, "user", idx, text);
    log.appendChild(row);
    watchLogChild(row);
    if (stick !== false) stickLog(true);
    return row;
  }

  function isCodeWriteAttempt(text, agent) {
    if (normalizeAgent(agent) !== "agent") return false;
    const activity = activityFromPrompt(text, agent);
    return activity.kind !== "switch" && activity.kind !== "restart" && activity.kind !== "cmd";
  }

  async function blockThinkingOnlyWrite(text, agent) {
    if (!isCodeWriteAttempt(text, agent)) return false;
    const status = TabbyUI.lastGpuStatus;
    if (TabbyUI.safeModeStatus && TabbyUI.safeModeStatus(status)) {
      await TabbyUI.alertSafeModeAgent(status);
      return true;
    }
    if (!TabbyUI.codeWriteBlockKind(status)) return false;
    await TabbyUI.alertThinkingOnlyWrite(status);
    return true;
  }

  function activityFromPrompt(text, agent) {
    const raw = String(text || "").trim();
    const lower = raw.toLowerCase();
    const promptAgent = normalizeAgent(agent);
    if (promptAgent === "ask" || promptAgent === "plan") {
      return {
        label: promptAgent === "plan" ? "Planning" : "Reading project",
        kind: "chat",
        processing: true,
      };
    }
    if (/^restart$/i.test(lower) || lower === "/restart") {
      return { label: "Restarting", kind: "restart", processing: true, target: "restart" };
    }
    const sw = lower.match(/^switch to (\S+)/) || lower.match(/^\/(qwen\d*|gemma\d*|glm|comfy|flux|llm)\b/);
    if (sw) {
      const name = sw[1];
      return { label: `Loading ${name}`, kind: "switch", processing: true, target: name };
    }
    if (
      isBuildPromptText(raw)
      || looksLikeCodeProjectPrompt(raw)
      || (String(agent || "").trim() && promptWantsFileWork(raw))
    ) {
      return { label: "Building", kind: "chat", processing: true };
    }
    const refusesImages =
      /\bdo(?:\s+not|n't)\s+(?:generate|draw|create|render|make|regenerate)\s+(?:any\s+)?(?:new\s+)?(?:images?|pictures?|photos?|pics?)\b/i.test(
        lower
      ) ||
      /\bdo(?:\s+not|n't)\s+regenerate\b/i.test(lower) ||
      /\bno\s+new\s+(?:images?|pictures?|photos?)\b/i.test(lower) ||
      /\bwithout\s+(?:any\s+)?(?:new\s+)?(?:images?|pictures?|photos?)\b/i.test(lower);
    if (
      !refusesImages &&
      (/qwen-image:/i.test(raw) ||
        /^(generate an image)/i.test(raw) ||
        /^\/image\b/i.test(raw) ||
        /\b(generate|draw|paint|render|create|make|replace)\b[\s\S]{0,80}\b(image|picture|logo|poster|icon|svg)\b/i.test(lower) ||
        /\b(svg|png|jpg|jpeg|webp)\b.+\b(image|picture|logo|of)\b/i.test(lower))
    ) {
      return {
        label: "Starting the picture",
        kind: "image",
        processing: true,
        note: "Preparing the GPU.",
      };
    }
    if (/^(help|list models)$/i.test(lower) || lower === "/help" || lower === "/list models") {
      return { label: "Working", kind: "cmd", processing: true };
    }
    return { label: "Thinking", kind: "chat", processing: false };
  }

  function visibleAnswerText(text) {
    const cleaned = TabbyUI.formatAssistantContent
      ? TabbyUI.formatAssistantContent(text)
      : String(text || "");
    return cleaned.replace(/\s+/g, " ").trim();
  }

  // A reasoning model can finish inside its think trace and never emit a
  // content channel. That text is the reply; collapsing it looks empty until
  // a reload opens the saved trace.
  function reasoningShownAsAnswer(answer, reasoning) {
    const thought = visibleAnswerText(reasoning);
    const reply = visibleAnswerText(answer);
    return Boolean(thought && reply && thought === reply);
  }

  function looksLikeEditClaim(text) {
    const raw = visibleAnswerText(text);
    if (!raw) return false;
    return (
      /^(?:done|fixed|updated|restored|undone)\b/i.test(raw)
      || /\bundo complete\b/i.test(raw)
      || /\bno further edits are needed\b/i.test(raw)
      || /\bi(?:['\u2019]ve| have) (?:now )?(?:fixed|restored|removed|updated|changed|written|edited|undone|moved|added)\b/i.test(raw)
      || /\bi (?:fixed|restored|removed|updated|changed|wrote|edited|undid|moved|added)\b/i.test(raw)
      || /\bi(?:['\u2019]ll| will) (?:now )?(?:remove|fix|restore|undo|change|update|edit|write|move|add|delete)\b/i.test(raw)
      || /\blet me (?:now )?(?:remove|fix|restore|undo|change|update|edit|write)\b/i.test(raw)
    );
  }

  function displayAnswer(text) {
    const cleaned = TabbyUI.formatAssistantContent
      ? TabbyUI.formatAssistantContent(text)
      : String(text || "");
    return TabbyUI.renderMarkdown(cleaned, { inlineImages: activeMode() !== "code" });
  }

  function pinMarkdownCode(root) {
    if (!root) return;
    root.querySelectorAll(".md-code pre").forEach((pre) => {
      if (pre.scrollHeight <= pre.clientHeight + 1) return;
      pre.scrollTop = pre.scrollHeight;
    });
  }

  function looksLikeImageReply(text) {
    const cleaned = TabbyUI.formatAssistantContent
      ? TabbyUI.formatAssistantContent(text)
      : String(text || "");
    return /here's the (picture|audio|video|clip)|here are the \d+ (pictures|audio clips|videos)|\/v1\/images\/generated-/i.test(cleaned);
  }

  function jobNoun(job) {
    const kind = String((job && job.modality) || "image").toLowerCase();
    if (kind === "audio" || kind === "music") return "audio";
    if (kind === "video" || kind === "i2v") return "video";
    return "image";
  }

  function labelForJob(job) {
    if (!job) return "";
    const phase = String(job.phase || job.status || "");
    const status = String(job.status || "");
    if (status === "done" || phase === "done") return "";
    if (status === "error" || phase === "error") return "";
    const count = Number(job.count) || 0;
    const index = (Number(job.current_index) || 0) + 1;
    if (phase === "queued") return "Queued";
    if (phase === "writing_code" || phase === "coding") return "Writing the page";
    if (phase === "starting_comfy") return "Starting Comfy";
    if (phase === "generating" || phase === "running") {
      const noun = jobNoun(job);
      if (count > 1) return `Rendering ${noun} ${Math.min(index, count)} of ${count}`;
      if (noun === "image") return "Rendering in Comfy";
      return `Rendering ${noun}`;
    }
    if (phase === "restoring_llm") return "Reloading the coding model";
    if (status === "coding") return "Writing the page";
    if (status === "queued" || status === "running") {
      return `Working on the ${jobNoun(job)}`;
    }
    return "";
  }

  function detailForJob(job) {
    if (!job) return "";
    const phase = String(job.phase || job.status || "");
    const status = String(job.status || "");
    if (status === "done" || phase === "done" || status === "error" || phase === "error") {
      return "";
    }
    if (phase === "queued") {
      return "Waiting to start. Next: unload the coding model and hand the GPU to Comfy.";
    }
    if (phase === "writing_code" || phase === "coding") return "Writing the page before Comfy starts.";
    if (phase === "starting_comfy") return "Unloading the coding model so Comfy can use the GPU.";
    if (phase === "generating" || phase === "running") {
      return "Comfy is rendering the picture on the GPU.";
    }
    if (phase === "restoring_llm") {
      return "The picture is ready. Reloading the coding model onto the GPU.";
    }
    return "";
  }

  // Labels a settled header may keep across a reload. Anything else was a
  // transient live status ("Rendering image 2 of 3", "Writing index.html").
  const SETTLED_LABEL = /^(Generated|Replied|Thought|Restarted|Stopped|Loaded |Still loading$)/;
  const STOPPED_NOTE = "Generation stopped.";
  const EMPTY_REPLY_NOTE = "(empty reply)";
  const CODE_WRITE_TOOLS = /write|strreplace|search_replace|replace_in_file|apply_patch|edit_notebook|edit_file/i;
  const CODE_GENERATE_TOOLS = /generateimage|generateaudio|generatevideo|generate_image|generate_audio|generate_video/i;

  function stepToolArgs(step) {
    const raw = step && step.args;
    if (!raw) return {};
    if (typeof raw === "object" && !Array.isArray(raw)) return raw;
    try {
      return JSON.parse(String(raw));
    } catch {
      return {};
    }
  }

  function toolStepPath(step) {
    const args = stepToolArgs(step);
    return String(
      args.path
      || args.filename
      || args.file
      || (step && step.change && step.change.path)
      || ""
    ).replace(/\\/g, "/").replace(/^\/+/, "").trim();
  }

  function writeResultIsEcho(step, path) {
    const result = String((step && step.result) || "").trim();
    if (!result || !path) return false;
    const lower = result.toLowerCase();
    const name = path.toLowerCase();
    return (
      lower === name
      || lower === `wrote ${name}`
      || lower === `updated ${name}`
      || lower === `writing ${name}`
      || lower === `editing ${name}`
    );
  }

  function splitDestList(raw) {
    return String(raw || "")
      .split(",")
      .map((part) => part.trim().replace(/\\/g, "/").replace(/^\/+/, ""))
      .filter(Boolean);
  }

  function generateArgDests(step) {
    const args = stepToolArgs(step);
    const dests = [];
    const push = (value) => {
      const path = String(value || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
      if (path && !dests.includes(path)) dests.push(path);
    };
    push(args.output_path);
    if (Array.isArray(args.images)) {
      args.images.forEach((row) => {
        if (row && typeof row === "object") push(row.output_path);
      });
    }
    return dests;
  }

  function isGenerateQueueStep(step) {
    if (!step || step.type === "generate-queue") return step && step.type === "generate-queue";
    if (step.type && step.type !== "tool") return false;
    const name = String((step && (step.name || step.label)) || "");
    const label = String((step && step.label) || "");
    if (CODE_GENERATE_TOOLS.test(name) || CODE_GENERATE_TOOLS.test(label)) return true;
    return /^queuing media$/i.test(label) && Boolean(
      (step.change && step.change.kind === "generate")
      || generateArgDests(step).length
    );
  }

  function generateQueueTitle(step) {
    const dests = Array.isArray(step && step.dests) ? step.dests : [];
    if (!dests.length) return step && step.pending ? "Queuing media" : "Image queue";
    const stills = dests.every((path) => IMAGE_SUFFIXES.has(fileSuffix(path)));
    if (dests.length === 1) return `Queued ${dests[0]}`;
    return stills ? `Image queue · ${dests.length} dests` : `GPU queue · ${dests.length} dests`;
  }

  function collapseGenerateQueueSteps(list) {
    const src = Array.isArray(list) ? list : [];
    const dests = [];
    const already = [];
    let pending = false;
    let sawGenerate = false;
    const remember = (path) => {
      const dest = String(path || "").trim();
      if (dest && !dests.includes(dest)) dests.push(dest);
    };
    src.forEach((step) => {
      if (!isGenerateQueueStep(step) || (step && step.type === "generate-queue")) return;
      sawGenerate = true;
      if (!String((step && step.result) || "").trim()) pending = true;
      const change = (step && step.change) || {};
      const jobDests = splitDestList(change.dests || change.images);
      if (jobDests.length) {
        dests.length = 0;
        jobDests.forEach(remember);
      } else {
        generateArgDests(step).forEach(remember);
        splitDestList(change.added).forEach(remember);
      }
      splitDestList(change.already).forEach((path) => {
        remember(path);
        if (!already.includes(path)) already.push(path);
      });
      if (/already queued/i.test(String((step && step.result) || ""))) {
        generateArgDests(step).forEach((path) => {
          remember(path);
          if (!already.includes(path)) already.push(path);
        });
      }
    });
    if (!sawGenerate) return src.slice();
    const queue = {
      type: "generate-queue",
      dests,
      already,
      pending,
    };
    const out = [];
    let inserted = false;
    src.forEach((step) => {
      if (isGenerateQueueStep(step) && step.type !== "generate-queue") {
        if (!inserted) {
          out.push(queue);
          inserted = true;
        }
        return;
      }
      out.push(step);
    });
    return out;
  }

  function compactToolTitle(step) {
    if (step && step.type === "generate-queue") return generateQueueTitle(step);
    const name = String((step && (step.name || step.label)) || "Tool");
    const path = toolStepPath(step);
    const result = String((step && step.result) || "").trim();
    const label = String((step && step.label) || "");
    const write = CODE_WRITE_TOOLS.test(name) || CODE_WRITE_TOOLS.test(label);
    if (/screenshotpreview|screenshot_preview|screenshotbrowser/i.test(name + label)) {
      return path ? `Screenshot of ${path}` : "Screenshot preview";
    }
    if (write && path) {
      if (/^updated\b/i.test(result) || /^editing\b/i.test(label)) return `Updated ${path}`;
      if (result || /^wrote\b/i.test(label)) return `Wrote ${path}`;
      return `Writing ${path}`;
    }
    if (isGenerateQueueStep(step)) {
      const dests = splitDestList(
        (step.change && (step.change.added || step.change.dests || step.change.images)) || ""
      );
      if (dests.length === 1) return `Queued ${dests[0]}`;
      if (dests.length > 1) return generateQueueTitle({ dests, pending: !result });
      return label || name;
    }
    return label || name;
  }

  function lastPendingToolIndex(steps, incoming) {
    if (!incoming || incoming.type !== "tool") return -1;
    const incomingName = String(incoming.name || "");
    const incomingPath = toolStepPath(incoming);
    for (let i = (steps || []).length - 1; i >= 0; i -= 1) {
      const prev = steps[i];
      if (!prev || prev.type !== "tool") {
        if (prev && (prev.type === "said" || prev.type === "thought")) continue;
        return -1;
      }
      if (prev.result) return -1;
      if (incomingName && String(prev.name || "") !== incomingName) return -1;
      const prevPath = toolStepPath(prev);
      if (incomingPath && prevPath && incomingPath !== prevPath) return -1;
      return i;
    }
    return -1;
  }

  function summaryFromCodeSteps(steps) {
    const names = [];
    (steps || []).forEach((step) => {
      if (!step || step.type === "demote" || step.type === "said" || step.type === "thought") {
        return;
      }
      const tool = String(step.name || step.label || "");
      if (!CODE_WRITE_TOOLS.test(tool)) return;
      const path = toolStepPath(step);
      if (path) names.push(path);
    });
    const unique = [];
    names.forEach((path) => {
      if (!unique.includes(path)) unique.push(path);
    });
    if (!unique.length) return "";
    if (unique.length === 1) return `Wrote ${unique[0]}.`;
    return `Wrote ${unique.length} files: ${unique.join(", ")}.`;
  }

  function settledLabel({ kind, target, reasoning, answer }) {
    if (kind === "image") return looksLikeImageReply(answer) ? "Generated" : "Replied";
    if (kind === "restart" || target === "restart") return "Restarted";
    if (kind === "switch") {
      const name = String(target || "").trim();
      if (name === "comfy" || name === "flux") return "Loaded Comfy";
      return name ? `Loaded ${name}` : "Loaded the model";
    }
    return reasoning ? "Thought" : "Replied";
  }

  function persistableStep(step) {
    const out = Object.assign({}, step);
    delete out._stream;
    if (out.imageData && out.imagePreview) delete out.imageData;
    return out;
  }

  function cleanReplyModel(name) {
    let text = String(name || "").replace(/\s+/g, " ").trim();
    if (!text || /^gpt-4o$/i.test(text)) return "";
    text = text.replace(/\s*\(vision off on [^)]+\)\s*$/i, "").trim();
    const slash = text.indexOf("/");
    if (slash > 0 && slash <= 32 && !/\s/.test(text.slice(0, slash))) {
      text = text.slice(slash + 1).trim();
    }
    return text.slice(0, 80);
  }

  function displayModelName(data) {
    const status = data || TabbyUI.lastGpuStatus || {};
    const mode = String(status.gpu_mode || "").toLowerCase();
    if ((mode === "comfy" || (status.comfy_up && !status.tabby_model && !status.llama_up)) && !status.tabby_model && mode !== "llama") {
      return "Comfy";
    }
    const profile = String(status.profile || "").trim();
    const pretty = String(((status.profile_labels || {})[profile]) || "").trim();
    if (pretty) return pretty;
    if (profile) return profile;
    const id = status.model && status.model.id;
    return cleanReplyModel(id);
  }

  function addAssistantTurn({ content, reasoning, live, activity, elapsed_s, status_label, steps: initialSteps, model: initialModel }) {
    const turn = document.createElement("div");
    turn.className = live ? "chat-turn assistant is-working" : "chat-turn assistant";
    turn.setAttribute("aria-live", live ? "polite" : "off");
    if (live) turn.setAttribute("aria-busy", "true");

    const head = document.createElement(live ? "div" : "button");
    if (!live) {
      head.type = "button";
      head.className = "think-head";
    } else {
      head.className = "think-head is-live";
    }
    const icon = document.createElement("span");
    icon.className = "think-icon";
    icon.setAttribute("aria-hidden", "true");
    const spark = document.createElement("span");
    spark.className = "think-spark";
    icon.appendChild(spark);
    const chevron = document.createElement("span");
    chevron.className = "think-chevron";
    chevron.hidden = true;
    chevron.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "think-label";
    const initialLabel = tabbyCleanStatusLabel(status_label) || (activity && activity.label) || "Thinking";
    label.textContent = String(initialLabel);
    let activityLabel = String(initialLabel);
    const timeEl = document.createElement("span");
    timeEl.className = "think-time";
    const stepsEl = document.createElement("span");
    stepsEl.className = "think-steps";
    const modelEl = document.createElement("span");
    modelEl.className = "think-model";
    head.append(icon, chevron, label, timeEl, stepsEl, modelEl);
    let modelName = cleanReplyModel(initialModel);
    function paintModel() {
      const text = cleanReplyModel(modelName);
      modelEl.textContent = text;
      modelEl.hidden = !text;
      if (text) modelEl.title = `Generated by ${text}`;
      else modelEl.removeAttribute("title");
    }
    paintModel();

    const thought = document.createElement("div");
    thought.className = "think-body";
    thought.hidden = true;

    const bubble = document.createElement("div");
    bubble.className = "bubble assistant";
    // Never leave an empty styled bubble in the DOM while waiting.
    let bubbleMounted = false;
    let answerText = String(content || "");

    function ensureBubble() {
      if (bubbleMounted) return;
      turn.appendChild(bubble);
      bubbleMounted = true;
    }

    function showAnswer(html, raw) {
      const markup = String(html || "").trim();
      if (!markup) return false;
      if (raw != null) answerText = String(raw);
      bubble.classList.remove("is-stopped");
      ensureBubble();
      bubble.innerHTML = markup;
      retargetCodeImageLinks(bubble);
      if (!finished) pinMarkdownCode(bubble);
      bubble.hidden = false;
      turn.classList.add("has-answer");
      attachSwitchLlm(bubble, raw);
      return true;
    }

    function showStoppedNote() {
      bubble.classList.add("is-stopped");
      bubble.textContent = STOPPED_NOTE;
      ensureBubble();
      bubble.hidden = false;
      turn.classList.add("has-answer");
    }

    let reasoningText = reasoning ? String(reasoning) : "";
    let reasoningFromModel = Boolean(reasoningText);
    const steps = [];
    let streamMark = 0;
    if (Array.isArray(initialSteps)) {
      initialSteps.forEach((step) => {
        if (step && typeof step === "object") steps.push(step);
      });
    }
    let finished = !live;
    let expanded = false;
    let processing = Boolean(activity && activity.processing);
    const started = Date.now();
    let ticker = null;
    let kind = (activity && activity.kind) || "";
    const target = (activity && activity.target) || "";
    const storedLabel = tabbyCleanStatusLabel(status_label);
    const keptLabel = !live && SETTLED_LABEL.test(storedLabel) ? storedLabel : "";
    let wasStopped = storedLabel === "Stopped";
    let imageHoldActive = false;

    const imageProgress = document.createElement("div");
    imageProgress.className = "think-image-progress";
    imageProgress.hidden = true;
    const imageProgressLabel = document.createElement("div");
    imageProgressLabel.className = "think-image-progress-label";
    const imageProgressNote = document.createElement("div");
    imageProgressNote.className = "think-image-progress-note";
    const imageProgressDests = document.createElement("ul");
    imageProgressDests.className = "think-image-progress-dests";
    imageProgress.append(imageProgressLabel, imageProgressNote, imageProgressDests);

    turn.append(head, thought, imageProgress);
    if (visibleAnswerText(content)) {
      showAnswer(displayAnswer(content), content);
    } else if (!live && wasStopped) {
      showStoppedNote();
    } else if (!live && visibleAnswerText(reasoningText)) {
      showAnswer(displayAnswer(reasoningText), reasoningText);
    }
    let statusNotes = [];
    let lastNote = "";
    let prefillText = "";
    let prefillBlock = null;
    const storedElapsed = Number(elapsed_s);
    let elapsedSec = Number.isFinite(storedElapsed) && storedElapsed > 0
      ? Math.max(1, Math.round(storedElapsed))
      : null;

    function setProcessing(on) {
      processing = Boolean(on);
      icon.classList.toggle("is-processing", processing);
    }

    function syncTraceChrome() {
      const canExpand = hasTrace();
      chevron.hidden = !canExpand;
      head.classList.toggle("is-clickable", canExpand);
      head.classList.toggle("is-open", expanded && canExpand);
      if (canExpand) {
        if (head.tagName !== "BUTTON") head.setAttribute("role", "button");
        head.tabIndex = 0;
        head.setAttribute("aria-expanded", expanded ? "true" : "false");
      } else {
        if (head.tagName !== "BUTTON") head.removeAttribute("role");
        head.tabIndex = -1;
        head.removeAttribute("aria-expanded");
      }
    }

    function rasterDestsFromTrace() {
      const blob = [
        answerText,
        reasoningText,
        ...steps.map((step) => [
          step.content,
          toolStepPath(step),
          step.result,
          step.change && (step.change.dests || step.change.images || step.change.added),
        ].filter(Boolean).join("\n")),
      ].join("\n");
      const found = [];
      const seen = new Set();
      const re = /\b((?:[\w.-]+\/)*images\/[\w./-]+\.(?:png|jpe?g|webp|gif))\b/gi;
      let match;
      while ((match = re.exec(blob))) {
        const path = String(match[1] || "").replace(/\\/g, "/");
        const lower = path.toLowerCase();
        if (!lower || seen.has(lower)) continue;
        seen.add(lower);
        found.push(path);
      }
      const byStem = new Map();
      found.forEach((path) => {
        const stem = path.replace(/\.[^.]+$/, "").toLowerCase();
        const prev = byStem.get(stem);
        if (!prev) {
          byStem.set(stem, path);
          return;
        }
        byStem.set(stem, preferRasterDest(prev, path));
      });
      return [...byStem.values()];
    }

    function preferRasterDest(left, right) {
      const leftHas = listingHas(left);
      const rightHas = listingHas(right);
      if (leftHas !== rightHas) return rightHas ? right : left;
      if (/\.webp$/i.test(right)) return right;
      if (/\.webp$/i.test(left)) return left;
      return left;
    }

    function hideImageProgress() {
      imageProgress.hidden = true;
      imageProgressLabel.textContent = "";
      imageProgressNote.textContent = "";
      imageProgressDests.replaceChildren();
    }

    function paintImageProgress(status, note) {
      if (finished || !imageHoldActive) {
        hideImageProgress();
        return;
      }
      const title = tabbyCleanStatusLabel(status) || activityLabel || "Generating images";
      if (renderTaskId && window.TabbyTasks) TabbyTasks.update(renderTaskId, { label: title });
      const detail = String(note || "").trim() || tabbyImageProgressNote(title);
      imageProgressLabel.textContent = title;
      imageProgressNote.textContent = detail && detail !== title ? detail : tabbyImageProgressNote(title);
      const dests = rasterDestsFromTrace();
      imageProgressDests.replaceChildren();
      dests.forEach((path, index) => {
        const row = document.createElement("li");
        row.className = tabbyImageDestClass(title, index);
        row.textContent = path;
        imageProgressDests.appendChild(row);
      });
      imageProgressDests.hidden = dests.length === 0;
      imageProgress.hidden = false;
    }

    let renderTaskId = "";

    function beginImageHold(status, note) {
      if (finished) return;
      const next = tabbyCleanStatusLabel(status);
      if (!imageHoldActive) {
        imageHoldActive = true;
        kind = "image";
        renderTaskId = "render:" + Date.now() + ":" + Math.random().toString(36).slice(2, 6);
        if (window.TabbyTasks) TabbyTasks.add({ id: renderTaskId, type: "render", label: next || "Rendering", progress: null, status: "running", startedAt: Date.now() });
        expanded = false;
        if (visibleAnswerText(answerText) && !looksLikeImageReply(answerText)) {
          steps.push({ type: "said", content: String(answerText) });
          answerText = "";
          if (bubbleMounted) {
            bubble.innerHTML = "";
            bubble.hidden = true;
            turn.classList.remove("has-answer");
          }
        }
      }
      if (next && (tabbyImageRenderLabel(next) || imageHoldActive)) {
        activityLabel = next;
        label.textContent = next;
      } else if (!tabbyImageRenderLabel(activityLabel)) {
        activityLabel = "Starting Comfy";
        label.textContent = activityLabel;
      }
      head.hidden = false;
      setProcessing(true);
      paintRunStatus();
      paintThought();
      paintImageProgress(activityLabel, note);
      syncTraceChrome();
      stickLog();
    }

    // Every finished reply keeps the same static icon, whatever it was doing.
    function markSettledIcon() {
      icon.hidden = false;
      icon.classList.remove("is-processing");
      icon.classList.add("is-done");
    }

    function headLabel() {
      if (keptLabel) return keptLabel;
      if (wasStopped) return "Stopped";
      if (label.textContent === "Still loading") return "Still loading";
      return settledLabel({ kind, target, reasoning: reasoningText, answer: answerText });
    }

    function renderGenerateQueue(step) {
      const dests = Array.isArray(step && step.dests) ? step.dests : [];
      const already = new Set(Array.isArray(step && step.already) ? step.already : []);
      const row = document.createElement("div");
      row.className = "agent-step agent-step-queue";
      const title = document.createElement("div");
      title.className = "agent-step-head";
      title.textContent = generateQueueTitle(step);
      row.appendChild(title);
      if (dests.length) {
        const list = document.createElement("ul");
        list.className = "think-image-progress-dests";
        dests.forEach((path) => {
          const item = document.createElement("li");
          if (already.has(path)) item.classList.add("is-already");
          item.textContent = already.has(path) ? `${path} · already queued` : path;
          list.appendChild(item);
        });
        row.appendChild(list);
      }
      return row;
    }

    function renderAgentStep(step) {
      const kind = String((step && step.type) || "");
      if (kind === "generate-queue") return renderGenerateQueue(step);
      if (kind === "said" || kind === "thought") {
        const stepText = String((step && step.content) || "");
        const shown = kind === "thought" ? tabbyCollapseStutter(stepText) : stepText;
        const cleaned = TabbyUI.formatAssistantContent
          ? TabbyUI.formatAssistantContent(shown)
          : shown;
        if (!String(cleaned || "").trim()) return null;
        const row = document.createElement("div");
        row.className = kind === "said" ? "agent-step agent-step-said" : "agent-step agent-step-thought";
        const body = document.createElement("div");
        body.className = "agent-step-said-body";
        body.innerHTML = TabbyUI.renderMarkdown(cleaned);
        row.appendChild(body);
        return row;
      }
      const args = stepToolArgs(step);
      const path = toolStepPath(step);
      const name = String((step && (step.name || step.label)) || "Tool");
      const write = CODE_WRITE_TOOLS.test(name) || CODE_WRITE_TOOLS.test(String((step && step.label) || ""));
      const titleText = compactToolTitle(step);
      const detail = write
        ? ""
        : [args.path, args.to, args.pattern, args.glob, args.command].filter(Boolean).join(" → ");
      const result = String((step && step.result) || "").trim();
      const shot = String((step && (step.imagePreview || step.imageData)) || "");
      const showShot = shot.startsWith("data:image");
      const showResult = Boolean(result) && !(write && writeResultIsEcho(step, path));

      const isStrReplace = /strreplace|str_replace|search_replace|replace_in_file/i.test(name);
      const isWrite = /^write$/i.test(name) || (/write/i.test(name) && !isStrReplace);
      const hasDiffData = isStrReplace && args.old_string && args.new_string;
      const hasWriteData = isWrite && typeof args.contents === "string";
      const showDiff = write && (hasDiffData || hasWriteData) && Boolean(result);

      if (showDiff) {
        return renderAgentDiffWidget(step, args, path, name, titleText, result, isStrReplace, showResult, showShot, shot);
      }

      const hasBody = Boolean(detail || showResult || showShot);
      const row = document.createElement(finished && hasBody ? "details" : "div");
      row.className = "agent-step";
      const title = document.createElement(finished && hasBody ? "summary" : "div");
      title.className = "agent-step-head";
      title.textContent = titleText;
      row.appendChild(title);
      if (detail) {
        const meta = document.createElement("div");
        meta.className = "agent-step-args";
        meta.textContent = detail;
        row.appendChild(meta);
      }
      if (showResult) {
        const pre = document.createElement("pre");
        pre.className = "agent-step-result";
        pre.textContent = result;
        row.appendChild(pre);
      }
      if (showShot) {
        const img = document.createElement("img");
        img.className = "agent-step-shot";
        img.src = shot;
        img.alt = path ? `Preview of ${path}` : "Preview screenshot";
        row.appendChild(img);
      }
      return row;
    }

    function renderAgentDiffWidget(step, args, path, name, titleText, result, isStrReplace, showResult, showShot, shot) {
      const change = (step && step.change) || {};
      const created = change.created === "1" || /^wrote\b/i.test(String((step && step.label) || ""));
      const wrap = document.createElement("div");
      wrap.className = "agent-step";

      const widget = document.createElement("div");
      widget.className = "agent-diff";

      const head = document.createElement("div");
      head.className = "agent-diff-head";
      const pathSpan = document.createElement("span");
      pathSpan.textContent = path || name;
      head.appendChild(pathSpan);

      const badge = document.createElement("span");
      badge.className = isStrReplace
        ? "agent-diff-badge is-edited"
        : (created ? "agent-diff-badge is-created" : "agent-diff-badge is-edited");
      badge.textContent = isStrReplace ? "Edited" : (created ? "Created" : "Updated");
      head.appendChild(badge);

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "agent-diff-open";
      openBtn.textContent = "Open in editor";
      openBtn.addEventListener("click", () => {
        if (path) openFileTab(path);
      });
      head.appendChild(openBtn);
      widget.appendChild(head);

      const body = document.createElement("div");
      body.className = "agent-diff-body";

      if (isStrReplace) {
        const oldStr = String(args.old_string || "");
        const newStr = String(args.new_string || "");
        const oldLines = oldStr.split("\n");
        const newLines = newStr.split("\n");
        oldLines.forEach((line) => {
          const span = document.createElement("span");
          span.className = "agent-diff-line is-del";
          span.textContent = "- " + line;
          body.appendChild(span);
        });
        newLines.forEach((line) => {
          const span = document.createElement("span");
          span.className = "agent-diff-line is-add";
          span.textContent = "+ " + line;
          body.appendChild(span);
        });
      } else {
        const contents = String(args.contents || "");
        const allLines = contents.split("\n");
        const PREVIEW_LIMIT = 20;
        const needsCollapse = allLines.length > PREVIEW_LIMIT;
        const previewLines = needsCollapse ? allLines.slice(0, PREVIEW_LIMIT) : allLines;
        const highlighted = fileHighlight(path, previewLines.join("\n"));
        body.innerHTML = highlighted.split("\n").map((html) =>
          `<span class="agent-diff-line">${html}</span>`
        ).join("");

        if (needsCollapse) {
          const restHighlighted = fileHighlight(path, allLines.slice(PREVIEW_LIMIT).join("\n"));
          const restEl = document.createElement("div");
          restEl.hidden = true;
          restEl.innerHTML = restHighlighted.split("\n").map((html) =>
            `<span class="agent-diff-line">${html}</span>`
          ).join("");
          body.appendChild(restEl);

          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.className = "agent-diff-toggle";
          toggle.textContent = `Show more (${allLines.length - PREVIEW_LIMIT} lines)`;
          toggle.addEventListener("click", () => {
            const showing = !restEl.hidden;
            restEl.hidden = showing;
            toggle.textContent = showing
              ? `Show more (${allLines.length - PREVIEW_LIMIT} lines)`
              : "Show less";
          });
          widget.appendChild(body);
          widget.appendChild(toggle);
        } else {
          widget.appendChild(body);
        }
      }

      if (isStrReplace) {
        widget.appendChild(body);
      }

      const rawToggle = document.createElement("button");
      rawToggle.type = "button";
      rawToggle.className = "agent-diff-toggle";
      rawToggle.textContent = "Show raw";
      const rawPre = document.createElement("pre");
      rawPre.className = "agent-diff-raw";
      rawPre.hidden = true;
      const rawParts = [];
      if (showResult) rawParts.push(result);
      else rawParts.push(JSON.stringify(args, null, 2));
      rawPre.textContent = rawParts.join("\n\n");
      rawToggle.addEventListener("click", () => {
        const showing = !rawPre.hidden;
        rawPre.hidden = showing;
        rawToggle.textContent = showing ? "Show raw" : "Hide raw";
      });
      widget.appendChild(rawToggle);
      widget.appendChild(rawPre);

      wrap.appendChild(widget);

      if (showShot) {
        const img = document.createElement("img");
        img.className = "agent-step-shot";
        img.src = shot;
        img.alt = path ? `Preview of ${path}` : "Preview screenshot";
        wrap.appendChild(img);
      }
      return wrap;
    }

    function stepIsVisible(step) {
      if (!step || step.type === "demote") return false;
      if (step.type === "said" || step.type === "thought") {
        return Boolean(visibleAnswerText(step.content));
      }
      return true;
    }

    function thoughtDisplaySteps() {
      return collapseGenerateQueueSteps(steps).filter(stepIsVisible);
    }

    function visibleStepCount() {
      return thoughtDisplaySteps().length;
    }

    function paintStepCount() {
      const n = visibleStepCount();
      stepsEl.textContent = (finished || imageHoldActive) && n > 0
        ? (n === 1 ? "1 step" : `${n} steps`)
        : "";
      stepsEl.hidden = !stepsEl.textContent;
    }

    function hasTrace() {
      const thought = reasoningShownAsAnswer(answerText, reasoningText) ? "" : reasoningText;
      return Boolean(thought || prefillText || steps.some(stepIsVisible) || statusNotes.length);
    }

    let followThought = true;
    let pinningThought = false;
    let pinThoughtRaf = 0;

    function thoughtNearBottom() {
      return thought.scrollHeight - thought.scrollTop - thought.clientHeight < 48;
    }

    function pinThoughtNow() {
      pinningThought = true;
      thought.scrollTop = thought.scrollHeight;
      pinningThought = false;
    }

    function stickThought(force) {
      if (force) followThought = true;
      if (finished || imageHoldActive || thought.hidden || !followThought) return;
      pinThoughtNow();
      if (pinThoughtRaf) cancelAnimationFrame(pinThoughtRaf);
      pinThoughtRaf = requestAnimationFrame(() => {
        pinThoughtRaf = requestAnimationFrame(() => {
          pinThoughtRaf = 0;
          if (!finished && !imageHoldActive && !thought.hidden && followThought) pinThoughtNow();
        });
      });
    }

    thought.addEventListener("scroll", () => {
      if (pinningThought || finished || imageHoldActive) return;
      followThought = thoughtNearBottom();
    }, { passive: true });
    thought.addEventListener("load", (event) => {
      if (event.target && event.target.tagName === "IMG" && followThought && !finished && !imageHoldActive) {
        stickThought();
      }
    }, true);

    let thoughtPaintRaf = 0;

    function paintThoughtSoon() {
      if (finished) {
        if (thoughtPaintRaf) {
          cancelAnimationFrame(thoughtPaintRaf);
          thoughtPaintRaf = 0;
        }
        paintThought();
        return;
      }
      if (thoughtPaintRaf) return;
      thoughtPaintRaf = requestAnimationFrame(() => {
        thoughtPaintRaf = 0;
        paintThought();
      });
    }

    function paintLiveReason(block) {
      block.classList.add("is-live");
      const raw = tabbyCollapseStutter(String(reasoningText || ""));
      if (block._liveReason === raw) return;
      block._liveReason = raw;
      // Keep this node in place (do not rebuild the whole trace). Still
      // render markdown so live fences become .md-code instead of ``` markup.
      block.innerHTML = TabbyUI.renderMarkdown(raw);
      pinMarkdownCode(block);
    }

    let thoughtStepSig = "";

    function thoughtStepsSignature() {
      return thoughtDisplaySteps().map((step) => {
        const kind = String((step && step.type) || "");
        if (kind === "said" || kind === "thought") {
          return `${kind}:${String((step && step.content) || "").length}`;
        }
        if (kind === "generate-queue") {
          return [
            kind,
            (step.dests || []).join(","),
            (step.already || []).join(","),
            step.pending ? "1" : "0",
          ].join(":");
        }
        return [
          kind,
          (step && (step.name || step.label)) || "",
          toolStepPath(step) || "",
          String((step && step.result) || "").length,
        ].join(":");
      }).join("|") + (prefillText ? "|prefill" : "");
    }

    function freezeLiveReason() {
      if (!reasoningFromModel || !reasoningText) return;
      const lastThought = [...steps].reverse().find((item) => item && item.type === "thought");
      if (lastThought && String(lastThought.content || "") === String(reasoningText)) {
        reasoningText = "";
        reasoningFromModel = false;
        return;
      }
      steps.push({ type: "thought", content: tabbyCollapseStutter(reasoningText) });
      reasoningText = "";
      reasoningFromModel = false;
    }

    function ensureLiveReasonBlock() {
      let block = thought.querySelector(":scope > .think-reason");
      if (!reasoningText) {
        if (block) block.remove();
        return null;
      }
      if (!block) {
        block = document.createElement("div");
        block.className = "think-reason";
        thought.appendChild(block);
      } else if (block !== thought.lastElementChild) {
        thought.appendChild(block);
      }
      paintLiveReason(block);
      return block;
    }

    function appendReasonBlock(live) {
      if (!reasoningText) return;
      const block = document.createElement("div");
      block.className = "think-reason";
      if (live) paintLiveReason(block);
      else block.innerHTML = TabbyUI.renderMarkdown(tabbyCollapseStutter(reasoningText));
      thought.appendChild(block);
    }

    function ensureLivePrefillBlock() {
      if (!prefillText || reasoningFromModel || visibleAnswerText(answerText)) {
        if (prefillBlock) {
          prefillBlock.remove();
          prefillBlock = null;
        }
        return null;
      }
      if (!prefillBlock) {
        prefillBlock = document.createElement("div");
        prefillBlock.className = "think-prefill";
      }
      prefillBlock.textContent = prefillText;
      if (prefillBlock.parentNode !== thought) thought.appendChild(prefillBlock);
      else if (prefillBlock !== thought.lastElementChild) thought.appendChild(prefillBlock);
      return prefillBlock;
    }

    function clearPrefillProgress() {
      if (!prefillText && !prefillBlock) return;
      prefillText = "";
      if (prefillBlock) {
        prefillBlock.remove();
        prefillBlock = null;
      }
      if (/^Reading prompt\b/i.test(activityLabel)) {
        activityLabel = "Thinking";
        label.textContent = "Thinking";
        paintRunStatus();
      }
    }

    function paintThought() {
      paintStepCount();
      if (!hasTrace()) {
        thought.hidden = true;
        thought.innerHTML = "";
        thoughtStepSig = "";
        return;
      }
      const live = Boolean(!finished && !imageHoldActive);
      const sig = thoughtStepsSignature();
      // After the first tool row, keep growing text in place. Rebuilding the
      // whole trace every token stacks the new paint on the reply below.
      if (live && thought.childElementCount && sig === thoughtStepSig) {
        ensureLiveReasonBlock();
        ensureLivePrefillBlock();
        thought.hidden = false;
        stickThought();
        return;
      }
      const keepScroll = thought.scrollTop;
      pinningThought = true;
      thought.innerHTML = "";
      thoughtDisplaySteps().forEach((step) => {
        const row = renderAgentStep(step);
        if (row) thought.appendChild(row);
      });
      appendReasonBlock(live);
      prefillBlock = null;
      ensureLivePrefillBlock();
      thoughtStepSig = sig;
      thought.hidden = (finished || imageHoldActive) ? !expanded : false;
      if (finished || imageHoldActive) {
        thought.scrollTop = keepScroll;
        pinningThought = false;
        syncTraceChrome();
        return;
      }
      pinningThought = false;
      stickThought();
    }

    function addStatusNote(note) {
      const line = tabbyCleanStatusLabel(note);
      if (!line || line === lastNote) return;
      lastNote = line;
      if (!statusNotes.includes(line)) statusNotes.push(line);
      if (finished) return;
      if (imageHoldActive) {
        paintImageProgress(activityLabel, line);
        stickLog();
        return;
      }
      if (!reasoningFromModel && !steps.length) {
        reasoningText = line;
        paintThoughtSoon();
        thought.hidden = false;
      }
      stickLog();
    }

    function foldNotesIntoThought() {
      if (!statusNotes.length) {
        if (!reasoningText && lastNote) reasoningText = lastNote;
        return;
      }
      if (steps.length && kind !== "image") return;
      const notes = statusNotes.join("\n\n");
      if (!reasoningText || (kind === "image" && !reasoningFromModel)) {
        reasoningText = notes;
        return;
      }
      if (!reasoningFromModel && statusNotes.includes(reasoningText)) {
        reasoningText = notes;
      }
    }

    function stopWorking() {
      setProcessing(false);
      icon.classList.remove("is-processing");
      turn.classList.remove("is-working");
      head.classList.remove("is-live");
      turn.removeAttribute("aria-busy");
      turn.setAttribute("aria-live", "off");
      if (pinThoughtRaf) {
        cancelAnimationFrame(pinThoughtRaf);
        pinThoughtRaf = 0;
      }
      if (thoughtPaintRaf) {
        cancelAnimationFrame(thoughtPaintRaf);
        thoughtPaintRaf = 0;
      }
    }

    function settleThought(seconds) {
      stopWorking();
      hideImageProgress();
      imageHoldActive = false;
      if (ticker) {
        clearInterval(ticker);
        ticker = null;
      }
      if (seconds != null) elapsedSec = seconds;
      head.hidden = false;
      expanded = false;
      markSettledIcon();
      label.textContent = headLabel();
      timeEl.textContent = seconds != null ? TabbyUI.formatDuration(seconds) : "";
      paintStepCount();
      thought.hidden = true;
      syncTraceChrome();
    }

    if (live) {
      setProcessing(processing);
      if (activity && activity.note) addStatusNote(activity.note);
      ticker = setInterval(() => {
        const s = Math.floor((Date.now() - started) / 1000);
        if (s >= 1) timeEl.textContent = TabbyUI.formatDuration(s);
      }, 250);
    } else {
      settleThought(elapsedSec);
      paintThought();
    }

    function toggleThought() {
      if (!hasTrace()) return;
      if (!finished && !imageHoldActive) return;
      expanded = !expanded;
      thought.hidden = !expanded;
      syncTraceChrome();
    }
    head.addEventListener("click", toggleThought);
    head.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleThought();
      }
    });

    if (!live || store.activeId === flightChatId) {
      log.appendChild(turn);
      watchLogChild(turn);
    }

    return {
      node: turn,
      bubble,
      setActivity(text, opts) {
        if (finished || !text) return;
        const next = tabbyCleanStatusLabel(text);
        if (!next) return;
        if (
          opts
          && opts.occupancy
          && tabbyStatusLabelPriority(next) < tabbyStatusLabelPriority(activityLabel)
        ) {
          return;
        }
        activityLabel = next;
        label.textContent = next;
        head.hidden = false;
        paintRunStatus();
        if (opts && opts.processing != null) setProcessing(opts.processing);
        if (opts && opts.note) addStatusNote(opts.note);
        if (tabbyImageRenderLabel(next)) beginImageHold(next, opts && opts.note);
        else if (imageHoldActive) paintImageProgress(next, opts && opts.note);
      },
      addStatusNote,
      beginImageHold,
      setPrefillProgress(progress) {
        if (finished || imageHoldActive || reasoningFromModel) return;
        if (visibleAnswerText(answerText)) return;
        const line = formatPrefillProgress(progress);
        if (!line) return;
        prefillText = line;
        if (canShowPrefillLabel(activityLabel)) {
          activityLabel = line;
          label.textContent = line;
          head.hidden = false;
          setProcessing(true);
          paintRunStatus();
        }
        paintThoughtSoon();
        thought.hidden = false;
        stickLog();
      },
      clearPrefillProgress,
      addStep(step, origin) {
        if (!step || typeof step !== "object") return;
        clearPrefillProgress();
        if (!reasoningFromModel && reasoningText && statusNotes.includes(reasoningText)) {
          reasoningText = "";
        }
        if (step.type === "demote") {
          freezeLiveReason();
          const draft = visibleAnswerText(answerText);
          const lastSaid = [...steps].reverse().find((item) => item && item.type === "said");
          const lastText = lastSaid ? visibleAnswerText(lastSaid.content) : "";
          if (draft && draft !== lastText) {
            steps.push({ type: "said", content: String(answerText) });
          }
          answerText = "";
          if (bubbleMounted) {
            bubble.innerHTML = "";
            bubble.hidden = true;
            turn.classList.remove("has-answer");
          }
          paintThoughtSoon();
          if (hasTrace() && !imageHoldActive) thought.hidden = false;
          stickLog();
          return;
        }
        const row = Object.assign({}, step);
        if (origin === "stream") row._stream = streamMark;
        const pendingAt = lastPendingToolIndex(steps, row);
        if (pendingAt >= 0) {
          const prev = steps[pendingAt];
          steps[pendingAt] = Object.assign({}, prev, row, {
            _stream: prev._stream != null ? prev._stream : row._stream,
          });
        } else {
          freezeLiveReason();
          steps.push(row);
        }
        paintThoughtSoon();
        if (!imageHoldActive) thought.hidden = false;
        stickLog();
      },
      setReasoning(text) {
        if (!text) return;
        clearPrefillProgress();
        reasoningFromModel = true;
        reasoningText = text;
        if (!finished && !imageHoldActive && tabbyStatusLabelPriority(activityLabel) < 3) {
          activityLabel = "Thinking";
          label.textContent = "Thinking";
          head.hidden = false;
          setProcessing(false);
          paintRunStatus();
        }
        paintThoughtSoon();
        stickLog();
      },
      setAnswer(text) {
        const value = visibleAnswerText(text);
        if (!value) return;
        clearPrefillProgress();
        const imageReply = looksLikeImageReply(String(text || ""));
        if (imageHoldActive && !imageReply) return;
        showAnswer(displayAnswer(text), text);
        if (imageReply && (kind === "image" || imageHoldActive)) {
          hideImageProgress();
          if (renderTaskId && window.TabbyTasks) TabbyTasks.update(renderTaskId, { status: "done", label: "Render complete" });
          const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
          foldNotesIntoThought();
          finished = true;
          settleThought(seconds);
          paintThought();
        } else if (!finished && hasTrace() && !imageHoldActive) {
          thought.hidden = false;
        } else if (reasoningText || statusNotes.length || steps.length) {
          thought.hidden = true;
        }
        stickLog();
      },
      finish({ content: finalContent, reasoning: finalReasoning, stopped } = {}) {
        if (finished && !live) {
          return {
            reasoning: reasoningText,
            elapsed_s: elapsedSec,
            status_label: label.textContent,
            steps: steps.map(persistableStep),
            model: cleanReplyModel(modelName),
          };
        }
        const alreadySettled = finished;
        finished = true;
        clearPrefillProgress();
        if (stopped) wasStopped = true;
        if (ticker) {
          clearInterval(ticker);
          ticker = null;
        }
        stopWorking();
        if (kind === "image") {
          foldNotesIntoThought();
        } else if (finalReasoning) {
          reasoningFromModel = true;
          reasoningText = String(finalReasoning);
          foldNotesIntoThought();
        } else {
          foldNotesIntoThought();
        }
        const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
        if (!alreadySettled) elapsedSec = seconds;
        const answer = visibleAnswerText(finalContent);
        if (answer) {
          showAnswer(displayAnswer(finalContent), finalContent);
        } else if (wasStopped) {
          showStoppedNote();
        } else if (visibleAnswerText(reasoningText)) {
          showAnswer(displayAnswer(reasoningText), reasoningText);
        } else if (!bubbleMounted || !visibleAnswerText(bubble.textContent)) {
          const fromSteps = summaryFromCodeSteps(steps);
          if (fromSteps) {
            showAnswer(TabbyUI.renderMarkdown(fromSteps), fromSteps);
          } else {
            showAnswer(TabbyUI.renderMarkdown(EMPTY_REPLY_NOTE), EMPTY_REPLY_NOTE);
          }
        }
        if (!alreadySettled) {
          settleThought(seconds);
          paintThought();
        } else {
          markSettledIcon();
          label.textContent = headLabel();
        }
        stickLog();
        return {
          reasoning: reasoningText,
          elapsed_s: elapsedSec,
          status_label: label.textContent,
          steps: steps.map(persistableStep),
          model: cleanReplyModel(modelName),
        };
      },
      stopClock() {
        if (ticker) {
          clearInterval(ticker);
          ticker = null;
        }
      },
      setModel(name, opts) {
        const next = cleanReplyModel(name);
        if (!next) return;
        if (next === modelName) return;
        if (modelName && !(opts && opts.replace)) return;
        modelName = next;
        paintModel();
      },
      resetLive(opts) {
        if (finished) return;
        const replay = Boolean(opts && opts.replay);
        if (replay) {
          const keep = steps.filter((step) => step && step._stream !== streamMark);
          steps.length = 0;
          keep.forEach((step) => steps.push(step));
        } else {
          if (reasoningFromModel && reasoningText) {
            steps.push({ type: "thought", content: tabbyCollapseStutter(reasoningText) });
          }
          streamMark += 1;
        }
        reasoningText = "";
        reasoningFromModel = false;
        answerText = "";
        prefillText = "";
        prefillBlock = null;
        if (bubbleMounted) {
          bubble.innerHTML = "";
          bubble.hidden = true;
          turn.classList.remove("has-answer");
        }
        paintThought();
        if (!finished) stickThought(true);
      },
      discard() {
        finished = true;
        if (ticker) {
          clearInterval(ticker);
          ticker = null;
        }
        stopWorking();
        turn.remove();
      },
      isLive() {
        return Boolean(live && !finished);
      },
      statusText() {
        return String(label.textContent || "Thinking");
      },
      statusElapsed() {
        const s = Math.floor((Date.now() - started) / 1000);
        return s >= 1 && window.TabbyUI && TabbyUI.formatDuration
          ? TabbyUI.formatDuration(s)
          : "";
      },
    };
  }

  function addWorkingReply(activity) {
    return addAssistantTurn({ live: true, activity, model: displayModelName() });
  }

  function messageFindText(item) {
    const stepText = Array.isArray(item && item.steps)
      ? item.steps.map((step) => (
        [step && step.label, step && step.name, step && step.result, step && step.content]
          .filter(Boolean)
          .join(" ")
      )).join("\n")
      : "";
    return [item && item.content, item && item.reasoning, stepText].filter(Boolean).join("\n");
  }

  function collectFindHits(q) {
    const needle = String(q || "").trim().toLowerCase();
    if (!needle) return [];
    const hits = [];
    messages.forEach((item, idx) => {
      if (!item || item.role === "system") return;
      if (messageFindText(item).toLowerCase().includes(needle)) hits.push(idx);
    });
    return hits;
  }

  function paintFindBar() {
    if (!findCountEl) return;
    if (!findQuery.trim()) {
      findCountEl.textContent = "";
      return;
    }
    findCountEl.textContent = findHits.length
      ? `${findIndex + 1}/${findHits.length}`
      : "0/0";
  }

  function paintFindHits() {
    if (!log) return;
    log.querySelectorAll("[data-msg-idx]").forEach((node) => {
      const idx = Number(node.dataset.msgIdx);
      node.classList.toggle("is-find-hit", findHits.includes(idx));
      node.classList.toggle("is-find-current", findHits.length > 0 && findHits[findIndex] === idx);
    });
    paintFindBar();
  }

  function revealFindHit(index) {
    if (!findHits.length) {
      paintFindHits();
      return;
    }
    findIndex = ((index % findHits.length) + findHits.length) % findHits.length;
    paintFindHits();
    const node = log.querySelector(`[data-msg-idx="${findHits[findIndex]}"]`);
    if (node) node.scrollIntoView({ block: "center" });
  }

  function runFind(query, { jump = true } = {}) {
    findQuery = String(query || "");
    findHits = collectFindHits(findQuery);
    findIndex = 0;
    paintFindHits();
    if (jump && findHits.length) revealFindHit(0);
  }

  function openFind(seed) {
    revealChatBesideFile();
    if (findBar) findBar.hidden = false;
    if (findInput) {
      if (seed != null) findInput.value = seed;
      findInput.focus();
      findInput.select();
      runFind(findInput.value);
    } else {
      runFind(seed || findQuery);
    }
  }

  function closeFind() {
    findQuery = "";
    findHits = [];
    findIndex = 0;
    if (findBar) findBar.hidden = true;
    if (findInput) findInput.value = "";
    paintFindHits();
  }

  function jumpSidebarSearch() {
    const q = String((searchEl && searchEl.value) || "").trim();
    if (!q) return;
    openFind(q);
  }

  function renderBranchNote() {
    const chat = activeChat();
    if (!chat || !chat.branchedFrom) return;
    const info = chat.branchedFrom;
    if (!info.chatId) return;
    const note = document.createElement("div");
    note.className = "branch-note";
    const turnLabel = typeof info.turn === "number" ? info.turn + 1 : "?";
    const title = info.title || "another chat";
    const link = document.createElement("a");
    link.href = "#";
    link.textContent = title;
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const exists = store.chats.find((c) => c.id === info.chatId);
      if (exists) loadChat(info.chatId);
    });
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("width", "14");
    icon.setAttribute("height", "14");
    icon.setAttribute("viewBox", "0 0 16 16");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "1.5");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    icon.innerHTML = '<path d="M5 3v4a2 2 0 0 0 2 2h2"/><circle cx="5" cy="3" r="1.5"/><circle cx="11" cy="9" r="1.5"/><path d="M5 7v4a2 2 0 0 0 2 2h0"/><circle cx="5" cy="13" r="1.5"/>';
    note.appendChild(icon);
    note.append(" Branched from ");
    note.appendChild(link);
    note.append(` at turn ${turnLabel}`);
    return note;
  }

  function toolCallDisplay(call) {
    const fn = (call && call.function) || {};
    const name = String(fn.name || (call && call.name) || "Tool").trim() || "Tool";
    let args = fn.arguments != null ? fn.arguments : (call && call.arguments);
    if (typeof args === "string") {
      try {
        args = args ? JSON.parse(args) : {};
      } catch {
        args = { raw: args };
      }
    }
    if (!args || typeof args !== "object") args = {};
    return { id: call && call.id, name, args };
  }

  function takeMatchingToolResult(tools, call) {
    const list = Array.isArray(tools) ? tools : [];
    const wantId = String((call && call.id) || "").trim();
    if (wantId) {
      const byId = list.findIndex((item) => String((item && item.tool_call_id) || "") === wantId);
      if (byId >= 0) return list.splice(byId, 1)[0];
    }
    const wantName = String((call && call.name) || "").trim().toLowerCase();
    if (wantName) {
      const byName = list.findIndex((item) => String((item && item.name) || "").trim().toLowerCase() === wantName);
      if (byName >= 0) return list.splice(byName, 1)[0];
    }
    return list.length ? list.shift() : null;
  }

  function assistantRunView(list, start, end) {
    const run = [];
    for (let i = start; i < end; i += 1) {
      const item = list[i];
      if (item && (item.role === "assistant" || item.role === "tool")) {
        run.push({ item, idx: i });
      }
    }
    if (!run.length) return null;
    const last = run[run.length - 1];
    if (
      last.item.role === "assistant"
      && Array.isArray(last.item.steps)
      && last.item.steps.length
      && !assistantHasToolCalls(last.item)
    ) {
      return {
        idx: last.idx,
        content: last.item.content,
        reasoning: last.item.reasoning,
        extra: last.item,
      };
    }
    const steps = [];
    const usedTools = new Set();
    let content = "";
    let reasoning = "";
    let extra = last.item.role === "assistant" ? last.item : {};
    let idx = last.idx;
    run.forEach((row, rowIdx) => {
      const item = row.item;
      if (item.role !== "assistant") return;
      idx = row.idx;
      extra = item;
      if (item.reasoning) {
        reasoning = String(item.reasoning);
        steps.push({ type: "thought", content: reasoning });
      }
      const spoken = visibleAnswerText(item.content);
      if (spoken && !assistantHasToolCalls(item)) {
        content = item.content;
      } else if (spoken) {
        steps.push({ type: "said", content: item.content });
      }
      const following = [];
      for (let n = rowIdx + 1; n < run.length && run[n].item.role === "tool"; n += 1) {
        following.push(run[n].item);
        usedTools.add(run[n].idx);
      }
      (item.tool_calls || []).forEach((raw) => {
        const call = toolCallDisplay(raw);
        const tool = takeMatchingToolResult(following, call);
        const step = {
          type: "tool",
          name: call.name,
          label: call.name,
          args: call.args,
          result: tool ? String(tool.content || "") : "",
        };
        if (tool && (tool.imagePreview || tool.imageData)) {
          step.imagePreview = tool.imagePreview || tool.imageData;
        }
        steps.push(step);
      });
    });
    run.forEach((row) => {
      if (row.item.role !== "tool" || usedTools.has(row.idx)) return;
      steps.push({
        type: "tool",
        name: row.item.name || "Tool",
        label: row.item.name || "Tool",
        result: String(row.item.content || ""),
        imagePreview: row.item.imagePreview || row.item.imageData,
      });
    });
    if (!steps.length && !visibleAnswerText(content) && !reasoning) return null;
    return {
      idx,
      content,
      reasoning,
      extra: Object.assign({}, extra, { steps }),
    };
  }

  function renderLog(stickToEnd) {
    if (logSizeObs) {
      logSizeObs.disconnect();
      logSizeObs.observe(log);
    }
    log.replaceChildren();
    const branchNote = renderBranchNote();
    if (branchNote) log.appendChild(branchNote);
    for (let idx = 0; idx < messages.length; idx += 1) {
      const item = messages[idx];
      if (!item) continue;
      if (item.role === "user") {
        if (isHiddenUserTurn(item)) continue;
        addBubble("user", item.content, false, null, idx, item);
        continue;
      }
      if (item.role !== "assistant" && item.role !== "tool") continue;
      let end = idx + 1;
      while (end < messages.length && messages[end] && (messages[end].role === "assistant" || messages[end].role === "tool")) {
        end += 1;
      }
      const view = assistantRunView(messages, idx, end);
      if (view) addBubble("assistant", view.content, false, view.reasoning, view.idx, view.extra);
      idx = end - 1;
    }
    if (inFlight && store.activeId === flightChatId && flightWorking && flightWorking.isLive()) {
      log.appendChild(flightWorking.node);
      watchLogChild(flightWorking.node);
    }
    paintEmpty();
    paintFindHits();
    syncPlanChecklist();
    if (stickToEnd !== false) stickLog(true);
    else paintJump();
  }

  function loadChat(id, stickToEnd) {
    const target = store.chats.find((item) => item.id === id);
    if (target && isWorkspaceRoot(target)) {
      openWorkspaceNav(target.id);
      return;
    }
    if (id === store.activeId) {
      if (stickToEnd !== false) stickLog(true);
      jumpSidebarSearch();
      input.focus();
      setSidebarOpen(false);
      return;
    }
    persist();
    rememberCompose(store.activeId);
    const chat = store.chats.find((item) => item.id === id);
    if (!chat) return;
    store.activeId = id;
    messages = cloneMessages(chat.messages);
    if (!messages.some((item) => item.role === "system")) messages.unshift({ ...SYSTEM });
    const parent = chatParentId(chat);
    if (parent) expandWorkspace(parent);
    cancelEdit();
    clearPendingImage();
    persist();
    resetRecall();
    restoreCompose(id);
    renderLog(stickToEnd !== false);
    switchWorkspaceTabs(activeWorkspaceId());
    refreshFiles();
    jumpSidebarSearch();
    paintCompose();
    paintChangesSummary();
    input.focus();
    setSidebarOpen(false);
  }

  async function deleteChat(id) {
    const chat = store.chats.find((item) => item.id === id);
    if (!chat) return;
    const root = isWorkspaceRoot(chat);
    const children = root ? store.chats.filter((item) => chatParentId(item) === id) : [];
    const later = root ? [] : laterWorkspaceChats(chat);
    const doomed = root ? [chat, ...children] : [chat, ...later];
    const hasContent = doomed.some((item) => (
      hasUserTurn(item) || (item.id === store.activeId && hasUserTurn({ messages }))
    ));
    if (hasContent) {
      const named = String(chat.title || "").replace(/\s+/g, " ").trim()
        || (root ? "this workspace" : "this chat");
      const extra = root && children.length
        ? ` and ${children.length} nested chat${children.length === 1 ? "" : "s"}`
        : !root && later.length
          ? ` and ${later.length} later chat${later.length === 1 ? "" : "s"}`
          : "";
      const yes = await TabbyUI.confirmModal({
        title: root ? "Delete workspace" : "Delete chat",
        text: root
          ? `Delete workspace “${named}”${extra}? This cannot be undone.`
          : `Delete “${named}”${extra}? Workspace files will revert to before this chat.`,
        yes: "Delete",
        no: "Cancel",
      });
      if (!yes) return;
    }
    if (!root && chatMode(chat) === "code") {
      const spec = historySpecFromMessages(
        doomed.flatMap((item) => (
          item.id === store.activeId ? messages : (item.messages || [])
        ))
      );
      if (!(await revertCodeHistory(spec, workspaceId(chat)))) return;
      if (spec.since) dropLaterMessagesSince(spec.since, "", workspaceId(chat));
    }
    const ids = new Set(doomed.map((item) => item.id));
    rememberCompose(store.activeId);
    if (ids.has(store.activeId) || ids.has(flightChatId)) abortSession("stop");
    if (ids.has(store.activeId)) cancelEdit();
    if (root) await dropWorkspace(id);
    const mode = chatMode(chat);
    store.chats = store.chats.filter((item) => !ids.has(item.id));
    if (ids.has(store.activeId)) {
      const parentId = chatParentId(chat);
      const next = mode === "code"
        ? fallbackCodeChat(parentId)
        : store.chats
          .filter((item) => chatMode(item) === mode && (hasUserTurn(item) || item.pinned))
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
          || emptyChat(mode);
      if (mode !== "code" && !store.chats.some((item) => item.id === next.id)) {
        store.chats.unshift(next);
      }
      store.activeId = next.id;
      messages = cloneMessages(next.messages);
      if (!messages.some((item) => item.role === "system")) messages.unshift({ ...SYSTEM });
    }
    forgetComposeDrafts([...ids]);
    persist();
    resetRecall();
    restoreCompose(store.activeId);
    renderLog();
    hideHistoryMenu();
    hideMoreMenu();
    refreshFiles();
    paintCompose();
    input.focus();
  }

  function startNestedChat(parentId) {
    const parent = store.chats.find((item) => item.id === parentId) || activeChat();
    const rootId = parent ? workspaceId(parent) : "";
    const root = store.chats.find((item) => item.id === rootId);
    if (!root || !isWorkspaceRoot(root)) return;
    if (flightIsHere()) abortSession("stop");
    persist();
    rememberCompose(store.activeId);
    cancelEdit();
    clearPendingImage();
    const chat = emptyChat("code", rootId);
    store.chats.unshift(chat);
    store.activeId = chat.id;
    messages = cloneMessages(chat.messages);
    expandWorkspace(rootId);
    persist();
    resetRecall();
    restoreCompose(chat.id);
    renderLog();
    refreshFiles();
    hideHistoryMenu();
    hideMoreMenu();
    input.focus();
    return chat;
  }

  function startNewChat() {
    if (flightIsHere()) abortSession("stop");
    persist();
    rememberCompose(store.activeId);
    cancelEdit();
    clearPendingImage();
    if (activeMode() === "code") {
      const chat = addCodeWorkspace();
      store.activeId = chat.id;
      messages = cloneMessages(chat.messages);
      if (livePlanChecklist && livePlanChecklist.chatId !== chat.id) livePlanChecklist = null;
      persist();
      resetRecall();
      restoreCompose(chat.id);
      renderLog();
      filesSelected = "";
      switchWorkspaceTabs(activeWorkspaceId());
      refreshFiles();
      hideHistoryMenu();
      input.focus();
      return;
    }
    if (!hasUserTurn({ messages })) {
      resetRecall();
      renderLog();
      input.focus();
      return;
    }
    const chat = emptyChat("chat");
    store.chats.unshift(chat);
    store.activeId = chat.id;
    messages = cloneMessages(chat.messages);
    persist();
    resetRecall();
    restoreCompose(chat.id);
    renderLog();
    filesSelected = "";
    refreshFiles();
    hideHistoryMenu();
    input.focus();
  }

  async function clearHistory() {
    const mode = activeMode();
    const doomed = store.chats.filter((item) => chatMode(item) === mode);
    if (doomed.some(hasUserTurn) || hasUserTurn({ messages })) {
      const yes = await TabbyUI.confirmModal({
        title: "Clear history",
        text: mode === "code"
          ? "Delete all saved Code workspaces for this account?"
          : "Delete all saved Chat conversations for this account?",
        yes: "Delete all",
        no: "Cancel",
      });
      if (!yes) return;
    }
    if (inFlight && doomed.some((item) => item.id === flightChatId)) {
      abortSession("stop");
    }
    cancelEdit();
    clearPendingImage();
    await Promise.all(
      doomed.filter((item) => isWorkspaceRoot(item)).map((item) => dropWorkspace(item.id))
    );
    store.chats = store.chats.filter((item) => chatMode(item) !== mode);
    const chat = mode === "code" ? addCodeWorkspace() : emptyChat(mode);
    if (mode !== "code") store.chats.unshift(chat);
    store = {
      version: 1,
      activeId: chat.id,
      chats: store.chats,
      lastByMode: {
        chat: mode === "chat" ? chat.id : (store.lastByMode && store.lastByMode.chat) || "",
        code: mode === "code" ? chat.id : (store.lastByMode && store.lastByMode.code) || "",
      },
    };
    messages = cloneMessages(chat.messages);
    persist();
    resetRecall();
    forgetComposeDrafts(doomed.map((item) => item.id));
    restoreCompose(chat.id);
    renderLog();
    hideHistoryMenu();
    refreshFiles();
    input.focus();
  }

  function hideHistoryMenu() {
    historyMenu.hidden = true;
    historyMenu.replaceChildren();
    historyItems = [];
    historyIndex = 0;
  }

  function renderHistoryMenu(keepIndex) {
    historyItems = listedChats().filter((item) => !isWorkspaceRoot(item));
    if (!historyItems.length) {
      hideHistoryMenu();
      return;
    }
    if (!(keepIndex && historyIndex >= 0 && historyIndex < historyItems.length)) {
      const current = historyItems.findIndex((item) => item.id === store.activeId);
      historyIndex = current >= 0 ? current : 0;
    }
    const frag = document.createDocumentFragment();
    historyItems.forEach((item, idx) => {
      const li = document.createElement("li");
      li.className = idx === historyIndex ? "is-active" : "";
      const when = timeLabel(item.updatedAt);
      const main = document.createElement("span");
      main.className = "history-main";
      const label = isWorkspaceRoot(item)
        ? workspaceDisplayTitle(item)
        : (item.title || "New chat");
      main.innerHTML = `<span class="history-title">${TabbyUI.escapeHtml(label)}</span><span class="slash-hint">${TabbyUI.escapeHtml(when)}</span>`;
      const del = document.createElement("button");
      del.type = "button";
      del.className = "history-delete";
      del.setAttribute("aria-label", "Delete chat");
      del.textContent = "×";
      del.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        deleteChat(item.id);
      });
      li.append(main, del);
      li.addEventListener("mousedown", (event) => {
        if (event.target.closest(".history-delete")) return;
        event.preventDefault();
        loadChat(item.id);
        renderHistoryMenu();
      });
      frag.appendChild(li);
    });
    historyMenu.replaceChildren(frag);
    historyMenu.hidden = false;
    highlightMenu(historyMenu, historyIndex);
  }

  function onPointerDownAway(event) {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (!historyMenu.hidden && !historyMenu.contains(target)) hideHistoryMenu();
    if (moreMenu && moreBtn && !moreMenu.hidden && !moreMenu.contains(target) && !moreBtn.contains(target)) {
      hideMoreMenu();
    }
    if (
      filesMoreMenu &&
      filesMoreBtn &&
      !filesMoreMenu.hidden &&
      !filesMoreMenu.contains(target) &&
      !filesMoreBtn.contains(target)
    ) {
      hideFilesMoreMenu();
    }
    if (
      filesUploadMenu &&
      filesUploadBtn &&
      !filesUploadMenu.hidden &&
      !filesUploadMenu.contains(target) &&
      !filesUploadBtn.contains(target)
    ) {
      hideUploadMenu();
    }
    if (
      attachMenu &&
      attachBtn &&
      !attachMenu.hidden &&
      !attachMenu.contains(target) &&
      !attachBtn.contains(target)
    ) {
      hideAttachMenu();
    }
    if (
      agentMenu &&
      agentBtn &&
      !agentMenu.hidden &&
      !agentMenu.contains(target) &&
      !agentBtn.contains(target)
    ) {
      hideAgentMenu();
    }
  }

  function editorHasFocus() {
    const el = document.activeElement;
    return Boolean(
      el &&
        editorCol &&
        !editorCol.hidden &&
        (editorCol.contains(el) || (editorPane && editorPane.contains(el)))
    );
  }

  function codeViewActive() {
    return !root.hidden && activeMode() === "code";
  }

  function shouldSkipAgentCycle(event) {
    if (!menu.hidden && menuItems.length) return true;
    const el = event.target;
    if (!el || el === input) return false;
    if (agentWrap && agentWrap.contains(el)) return false;
    if (el.isContentEditable) return true;
    const tag = String(el.tagName || "").toLowerCase();
    if (tag === "textarea" || tag === "select") return true;
    if (tag === "input") {
      const type = String(el.type || "text").toLowerCase();
      return type !== "button" && type !== "checkbox" && type !== "radio"
        && type !== "file" && type !== "submit" && type !== "reset"
        && type !== "hidden" && type !== "range";
    }
    if (termPane && !termPane.hidden && termPane.contains(el)) return true;
    return false;
  }

  function onCodeShortcut(event) {
    if (event.repeat || event.isComposing || !codeViewActive()) return;
    if (document.querySelector(".dialog-modal")) return;
    const backquote = event.code === "Backquote" || event.key === "`" || event.key === "~";
    if ((event.ctrlKey || event.metaKey) && !event.altKey && backquote) {
      event.preventDefault();
      event.stopPropagation();
      toggleTerm();
      return;
    }
    if (
      event.key === "Tab" &&
      event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      if (shouldSkipAgentCycle(event)) return;
      event.preventDefault();
      event.stopPropagation();
      cycleCodeAgent();
      return;
    }
    if (
      event.altKey &&
      event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      if (window.TabbyMonaco) TabbyMonaco.format();
    }
  }

  function onGlobalKey(event) {
    if (event.key === "Escape") {
      const cropTab = activeTabRow();
      if (cropTab && cropTab.cropping) {
        cancelCrop(cropTab);
        event.preventDefault();
        return;
      }
      if (cropTab && cropTab.punching) {
        cancelPunch(cropTab);
        event.preventDefault();
        return;
      }
      if (cropTab && cropTab.resizing) {
        cancelResize(cropTab);
        event.preventDefault();
        return;
      }
      if (editorFindBar && !editorFindBar.hidden) {
        closeEditorFind();
        event.preventDefault();
        return;
      }
      if (projectFindBar && !projectFindBar.hidden) {
        closeProjectFind();
        event.preventDefault();
        return;
      }
      if (findBar && !findBar.hidden) {
        closeFind();
        event.preventDefault();
        return;
      }
      if (stopMic()) {
        event.preventDefault();
        return;
      }
      if (shell.classList.contains("is-sidebar-open")) {
        setSidebarOpen(false);
        event.preventDefault();
        return;
      }
      hidePopovers();
      hideHistoryMenu();
      hideMenu();
      if (pendingEditIndex >= 0) {
        cancelEdit();
        event.preventDefault();
        return;
      }
      if (inFlight && flightIsHere() && !input.value.trim()) {
        abortSession("stop");
        event.preventDefault();
      }
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const cropTab = activeTabRow();
      if (cropTab && (cropTab.cropping || cropTab.punching || cropTab.resizing)) {
        const tag = String((event.target && event.target.tagName) || "").toLowerCase();
        const resizeField = event.target.closest("[data-resize-w],[data-resize-h]");
        if (
          resizeField ||
          (tag !== "textarea" && tag !== "input" && tag !== "select" && !(event.target && event.target.isContentEditable))
        ) {
          event.preventDefault();
          if (cropTab.cropping) applyCrop(cropTab);
          else if (cropTab.punching) applyPunch(cropTab);
          else applyResize(cropTab);
          return;
        }
      }
    }
    if (previewHasFocus(event.target) && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "t") {
      event.preventDefault();
      newBlankBrowserTab();
      return;
    }
    if (previewHasFocus(event.target) && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "w") {
      event.preventDefault();
      closeBrowserTab(activeBrowserTab);
      return;
    }
    if (previewHasFocus(event.target) && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
      event.preventDefault();
      if (previewUrlInput) {
        previewUrlInput.focus();
        previewUrlInput.select();
      }
      return;
    }
    if (previewHasFocus(event.target) && event.altKey && event.key === "ArrowLeft") {
      event.preventDefault();
      postToActivePreview("back");
      return;
    }
    if (previewHasFocus(event.target) && event.altKey && event.key === "ArrowRight") {
      event.preventDefault();
      postToActivePreview("forward");
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (searchEl) {
        setSidebarOpen(true);
        searchEl.focus();
        searchEl.select();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") {
      if (activeMode() === "code") {
        event.preventDefault();
        openProjectFind();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "p") {
      if (activeMode() === "code") {
        event.preventDefault();
        openJumpPalette();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "\\") {
      if (activeMode() === "code") {
        event.preventDefault();
        toggleSplitEditor();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      if (editorHasFocus()) openEditorFind();
      else openFind();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "o") {
      event.preventDefault();
      startNewChat();
    }
  }

  function timeLabel(ts) {
    const delta = Date.now() - (Number(ts) || 0);
    if (delta < 60_000) return "just now";
    if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
    if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
    try {
      return new Date(ts).toLocaleDateString();
    } catch {
      return "";
    }
  }

  function cycleHistory(delta) {
    persist();
    const list = listedChats().filter((item) => !isWorkspaceRoot(item));
    if (!list.length) return false;
    hideMenu();
    if (historyMenu.hidden) {
      renderHistoryMenu();
      return true;
    }
    if (list.length >= 2) {
      let idx = historyIndex;
      if (idx < 0 || idx >= list.length) {
        idx = list.findIndex((item) => item.id === store.activeId);
        if (idx < 0) idx = 0;
      }
      const highlighted = list[idx];
      if (highlighted && highlighted.id !== store.activeId) {
        loadChat(highlighted.id);
      } else {
        idx = (idx + delta + list.length) % list.length;
        loadChat(list[idx].id);
      }
    }
    renderHistoryMenu();
    return true;
  }

  function moveHistoryHighlight(delta) {
    if (historyMenu.hidden || !historyItems.length) return false;
    historyIndex = (historyIndex + delta + historyItems.length) % historyItems.length;
    highlightMenu(historyMenu, historyIndex);
    return true;
  }

  function applyHistorySelection() {
    const item = historyItems[historyIndex];
    if (!item) {
      hideHistoryMenu();
      return false;
    }
    if (item.id !== store.activeId) loadChat(item.id);
    hideHistoryMenu();
    return true;
  }

  function userSentTexts() {
    return messages
      .filter((item) => item.role === "user" && !isHiddenUserTurn(item))
      .map((item) => item.content);
  }

  function resetRecall() {
    recallIndex = -1;
    recallDraft = "";
  }

  function setCompose(text) {
    input.value = String(text || "");
    const n = input.value.length;
    input.setSelectionRange(n, n);
    rememberCompose();
  }

  function caretOnFirstLine() {
    const start = input.selectionStart;
    return start === input.selectionEnd && !input.value.slice(0, start).includes("\n");
  }

  function caretOnLastLine() {
    const end = input.selectionEnd;
    return input.selectionStart === end && !input.value.slice(end).includes("\n");
  }

  function stepRecall(dir) {
    const list = userSentTexts();
    if (recallIndex < 0) {
      if (dir > 0 || !list.length) return false;
      recallDraft = input.value;
      recallIndex = list.length;
    }
    const next = recallIndex + dir;
    if (next < 0) return true;
    if (next >= list.length) {
      recallIndex = -1;
      setCompose(recallDraft);
      return true;
    }
    recallIndex = next;
    setCompose(list[recallIndex]);
    return true;
  }

  function expandSlash(text) {
    const raw = String(text || "").trim();
    if (!raw.startsWith("/")) return raw;
    const image = raw.match(/^\/image(?:\s+of)?\s+([\s\S]+)$/i);
    if (image) return `generate an image of ${image[1].trim()}`;
    const exact = commands.find((item) => item.slash.toLowerCase() === raw.toLowerCase());
    if (exact && !exact.keepOpen) return exact.send;
    return raw;
  }

  function filteredCommands() {
    const typed = input.value.trim();
    if (!typed.startsWith("/")) return [];
    const q = typed.toLowerCase();
    return commands.filter((item) => item.slash.toLowerCase().startsWith(q) || item.send.toLowerCase().includes(q.slice(1)));
  }

  function hideMenu() {
    menu.hidden = true;
    menu.replaceChildren();
    menuItems = [];
    menuIndex = 0;
  }

  function scrollMenuItemIntoView(listEl, itemEl) {
    if (!listEl || !itemEl) return;
    const pad = 6;
    const listBox = listEl.getBoundingClientRect();
    const itemBox = itemEl.getBoundingClientRect();
    if (itemBox.top < listBox.top + pad) {
      listEl.scrollTop -= listBox.top + pad - itemBox.top;
    } else if (itemBox.bottom > listBox.bottom - pad) {
      listEl.scrollTop += itemBox.bottom - (listBox.bottom - pad);
    }
  }

  function highlightMenu(listEl, index) {
    const nodes = listEl.querySelectorAll("li");
    nodes.forEach((li, idx) => li.classList.toggle("is-active", idx === index));
    scrollMenuItemIntoView(listEl, nodes[index]);
  }

  function renderMenu() {
    menuItems = filteredCommands();
    if (!menuItems.length) {
      hideMenu();
      return;
    }
    hideHistoryMenu();
    if (menuIndex >= menuItems.length) menuIndex = 0;
    const frag = document.createDocumentFragment();
    menuItems.forEach((item, idx) => {
      const li = document.createElement("li");
      li.className = idx === menuIndex ? "is-active" : "";
      li.innerHTML = `<span class="slash-cmd">${TabbyUI.escapeHtml(item.slash)}</span><span class="slash-hint">${TabbyUI.escapeHtml(item.hint)}</span>`;
      li.addEventListener("mousedown", (event) => {
        event.preventDefault();
        applyCommand(item, true);
      });
      frag.appendChild(li);
    });
    menu.replaceChildren(frag);
    menu.hidden = false;
    highlightMenu(menu, menuIndex);
  }

  function applyCommand(item, submitAfter) {
    if (modelLoading) {
      hideMenu();
      return false;
    }
    if (item.keepOpen) {
      input.value = item.send;
      hideMenu();
      input.focus();
      input.setSelectionRange(item.send.length, item.send.length);
      rememberCompose();
      return false;
    }
    input.value = item.send;
    hideMenu();
    rememberCompose();
    if (submitAfter) form.requestSubmit();
    return true;
  }

  function consumeSseBuffer(buffer, onEvent) {
    let rest = buffer;
    let idx;
    while ((idx = rest.indexOf("\n\n")) >= 0) {
      const chunk = rest.slice(0, idx);
      rest = rest.slice(idx + 2);
      const comments = chunk
        .split("\n")
        .filter((line) => line.startsWith(":"))
        .map((line) => line.slice(1).trim())
        .filter((line) => line && !tabbyIsSsePing(line));
      const comment = comments.join("\n");
      if (
        comment.includes("tabby-image-job:") ||
        comment.includes("tabby-image-status:") ||
        comment.includes("tabbyapi-stack-queue:") ||
        comment.includes("tabby-context-usage:") ||
        comment.includes("tabby-agent-step:")
      ) {
        onEvent({ comment });
      }
      comments.forEach((line) => {
        if (!line.includes("tabby-agent-step:")) return;
        const json = line.replace(/^[\s\S]*tabby-agent-step:\s*/, "");
        try {
          const step = JSON.parse(json);
          if (step && typeof step === "object") onEvent({ step });
        } catch {
          /* ignore */
        }
      });
      const dataLines = chunk
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim());
      if (!dataLines.length) continue;
      const payload = dataLines.join("\n");
      if (payload === "[DONE]") continue;
      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        onEvent({ content: payload });
        continue;
      }
      if (json.error) {
        const msg = json.error.message || json.error;
        onEvent({ error: typeof msg === "string" ? msg : "Chat failed" });
        continue;
      }
      if (json.usage) onEvent({ usage: json.usage });
      if (json.timings) onEvent({ timings: json.timings });
      if (json.prompt_progress) onEvent({ prompt_progress: json.prompt_progress });
      if (json.model) onEvent({ model: json.model });
      const choice = json.choices?.[0] || {};
      const delta = choice.delta || {};
      const message = choice.message || {};
      const content = delta.content || message.content || json.line || "";
      const reasoning = delta.reasoning_content || message.reasoning_content || "";
      const tools = delta.tool_calls || message.tool_calls;
      if (Array.isArray(tools) && tools.length) onEvent({ tool_calls: tools });
      if (choice.finish_reason) onEvent({ finish_reason: choice.finish_reason });
      if (content || reasoning) {
        const split = TabbyUI.splitThinkFromContent
          ? TabbyUI.splitThinkFromContent(content)
          : { content, reasoning: "" };
        onEvent({
          content: split.content,
          reasoning: (reasoning || "") + (split.reasoning || ""),
        });
      }
    }
    return rest;
  }

  function jobForThisTurn(job) {
    if (!job) return null;
    const jobChat = String(job.chat_id || "").trim();
    if (!jobChat) return job;
    const here = String(flightChatId || store.activeId || "").trim();
    const chat = store.chats.find((item) => item.id === here);
    const root = workspaceId(chat) || here;
    if (jobChat === here || jobChat === root) return job;
    return null;
  }

  function startStatusPoll(working, kind) {
    let stopped = false;
    async function tick() {
      if (stopped) return;
      try {
        const data = await TabbyUI.api("status");
        if (stopped) return;
        rememberGpu(data);
        if (working && working.setModel) {
          const named = displayModelName(data);
          if (kind === "switch" || kind === "restart") {
            working.setModel(named, { replace: true });
          } else {
            working.setModel(named);
          }
        }
        applyStackOccupancy(data, working, kind);
        if (planChecklistBuilding && data && data.job) {
          advanceChecklistForImageStatus(labelForJob(data.job), flightChatId, data.job);
        }
        const queue = data && data.stack_queue;
        if (queue && queue.queued && !queue.mine) {
          return;
        }
        if (kind === "image" || (working && working.heldJobId)) {
          const job = jobForThisTurn(data && data.job);
          const next = labelForJob(job);
          const note = detailForJob(job);
          if (next) working.setActivity(next, { processing: true, note });
          else if (note) working.addStatusNote(note);
          const wait = job && String(job.wait_text || "").trim();
          if (wait) working.addStatusNote(wait);
          const prompt = job && String(job.prompt || "").trim();
          if (prompt && kind === "image") working.addStatusNote(`Prompt: ${prompt}`);
          return;
        }
        if (kind === "switch" || kind === "restart") {
          const busy = statusIsBusy(data);
          const name = (data && data.switch_target) || "";
          if (busy && kind === "switch") {
            working.setActivity(loadingLabel("switch", name), {
              processing: true,
              note: loadingHint("switch", name),
            });
          } else if (busy && kind === "restart") {
            working.setActivity("Restarting", {
              processing: true,
              note: loadingHint("restart", name),
            });
          }
        }
      } catch {
        /* still waiting */
      }
    }
    const id = setInterval(tick, 5000);
    tick();
    return {
      stop() {
        stopped = true;
        clearInterval(id);
      },
    };
  }

  let abortController = null;
  let inFlight = false;
  const queuedByChat = Object.create(null);
  const QUEUE_STORE_KEY = "tabby-chat-queue";
  try {
    const saved = JSON.parse(sessionStorage.getItem(QUEUE_STORE_KEY) || "{}");
    if (saved && typeof saved === "object") {
      Object.keys(saved).forEach((id) => {
        const text = String(saved[id] || "").trim();
        if (id && text) queuedByChat[id] = text;
      });
    }
  } catch {
    /* ignore */
  }
  let stopKind = "";
  let userAbort = false;
  let loopBusy = false;
  let flightChatId = "";
  let flightWorking = null;
  let runClock = 0;
  let gpuMode = "";
  let comfyUp = false;
  let modelLoading = false;
  let modelWait = null;
  let modelLoadStarted = 0;
  let modelLoadTicker = null;
  let loadingHintText = "";
  let stackWaiting = false;
  let stackWaitStarted = 0;
  let stackWaitTicker = null;
  let stackWaitHint = "";
  let gateTicker = null;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function rememberGpu(data) {
    if (!data) return;
    gpuMode = String(data.gpu_mode || "").toLowerCase();
    comfyUp = Boolean(data.comfy_up);
  }

  function comfyOwnsGpu() {
    return gpuMode === "comfy" || (comfyUp && gpuMode !== "llm" && gpuMode !== "llama");
  }

  function hasSwitchLlmMark(text) {
    return /\btabby-switch-llm\b/i.test(String(text || ""));
  }

  function startLlmSwitch() {
    if (modelLoading) return;
    if (inFlight) {
      queueFollowup("switch to llm");
      return;
    }
    runLoop("switch to llm");
  }

  function startQwenSwitch() {
    if (modelLoading) return;
    if (inFlight) {
      queueFollowup("switch to qwen");
      return;
    }
    runLoop("switch to qwen");
  }

  function attachSwitchLlm(host, text) {
    if (!host || !hasSwitchLlmMark(text)) return;
    if (host.querySelector("[data-switch-llm]")) return;
    const row = document.createElement("div");
    row.className = "chat-switch-llm";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn primary";
    btn.dataset.switchLlm = "1";
    btn.textContent = "Switch to LLM";
    btn.addEventListener("click", startLlmSwitch);
    row.appendChild(btn);
    host.appendChild(row);
  }

  function paintComfyHint() {
    if (!comfyHint) return;
    if (modelLoading || inFlight) {
      comfyHint.hidden = true;
      return;
    }
    const typed = String((input && input.value) || "").trim();
    const show = comfyOwnsGpu() && tabbyLooksLikeChatNotImage(typed);
    comfyHint.hidden = !show;
  }

  function paintGgufBaseHint() {
    if (!ggufBaseHint) return;
    if (modelLoading || inFlight || comfyOwnsGpu()) {
      ggufBaseHint.hidden = true;
      return;
    }
    if (codeWriteHint && !codeWriteHint.hidden) {
      ggufBaseHint.hidden = true;
      return;
    }
    const status = TabbyUI.lastGpuStatus || {};
    ggufBaseHint.hidden = !(status.llama_up && status.gguf_base);
  }

  function paintCodeWriteHint() {
    if (!codeWriteHint) {
      paintGgufBaseHint();
      return;
    }
    if (modelLoading || inFlight || comfyOwnsGpu() || activeMode() !== "code") {
      codeWriteHint.hidden = true;
      paintGgufBaseHint();
      return;
    }
    const status = TabbyUI.lastGpuStatus || {};
    const kind = TabbyUI.codeWriteBlockKind(status);
    if (!kind) {
      codeWriteHint.hidden = true;
      paintGgufBaseHint();
      return;
    }
    if (codeWriteMark) codeWriteMark.textContent = kind === "thinking" ? "Thinking" : "Code";
    if (codeWriteText) {
      const llama = Boolean((TabbyUI.lastGpuStatus || {}).llama_up);
      codeWriteText.textContent =
        kind === "thinking"
          ? "This is a thinking chat model. It cannot write Code files. Switch to qwen or gemma to edit the project."
          : llama
            ? "This GGUF cannot call Code file tools. Switch to a Qwen or Gemma EXL profile to edit the project."
            : "This model cannot write Code files. Switch to qwen or gemma to edit the project.";
    }
    codeWriteHint.hidden = false;
    if (ggufBaseHint) ggufBaseHint.hidden = true;
  }

  function paintSafeModeChrome() {
    const on = Boolean(TabbyUI.safeModeStatus && TabbyUI.safeModeStatus(TabbyUI.lastGpuStatus));
    if (safeModeBadge) safeModeBadge.hidden = !on;
    if (!safeModeHint) return;
    safeModeHint.hidden = !on;
  }

  function comfyIsStarting(data) {
    if (TabbyUI.comfyIsStarting) return TabbyUI.comfyIsStarting(data);
    if (!data || data.comfy_up) return false;
    if (data.tabby_model || data.llama_up) return false;
    const target = String(data.switch_target || "").toLowerCase();
    if (target === "comfy" || target === "flux") return true;
    const phase = data.job && String(data.job.phase || "");
    return phase === "starting_comfy";
  }

  function statusIsBusy(data) {
    if (TabbyUI.gpuSwitchPaused) return TabbyUI.gpuSwitchPaused(data);
    return Boolean(
      data && (data.switching || data.restarting || data.busy || comfyIsStarting(data))
    );
  }

  function loadingHint(kind, name) {
    if (kind === "restart" || name === "restart") {
      return "The API is restarting. This chat will continue when it is ready.";
    }
    const label = String(name || "").trim();
    const key = label.toLowerCase();
    if (key === "comfy" || key === "flux") {
      return "Loading Comfy. Chat is paused until it is ready.";
    }
    return label
      ? `Loading ${label}. Chat is paused until the model is ready.`
      : "The model is loading. Chat is paused until it is ready.";
  }

  function loadingLabel(kind, name) {
    if (kind === "restart" || name === "restart") return "Restarting";
    const label = String(name || "").trim();
    if (label === "comfy" || label === "flux") return "Loading Comfy";
    return label ? `Loading ${label}` : "Loading the model";
  }

  function paintLoadingElapsed() {
    const elapsed = modelLoadStarted ? Math.floor((Date.now() - modelLoadStarted) / 1000) : 0;
    const clock = elapsed >= 1 ? TabbyUI.formatDuration(elapsed) : "";
    if (loadingTimeEl) loadingTimeEl.textContent = clock;
    if (loadingTextEl && loadingHintText) {
      loadingTextEl.textContent = clock
        ? `${loadingHintText} ${clock} elapsed.`
        : loadingHintText;
    }
  }

  function startLoadingClock() {
    if (!modelLoadStarted) modelLoadStarted = Date.now();
    if (modelLoadTicker) return;
    paintLoadingElapsed();
    modelLoadTicker = setInterval(paintLoadingElapsed, 250);
  }

  function stopLoadingClock() {
    if (modelLoadTicker) {
      clearInterval(modelLoadTicker);
      modelLoadTicker = null;
    }
    modelLoadStarted = 0;
    loadingHintText = "";
    if (loadingTimeEl) loadingTimeEl.textContent = "";
  }

  function setLoadingBanner(text) {
    loadingHintText = String(text || "");
    if (loadingHintText) startLoadingClock();
    else stopLoadingClock();
    paintLoadingElapsed();
    if (loadingBar) loadingBar.hidden = !modelLoading;
  }

  const STACK_QUEUE_HINT = "The stack is being used. You are in a queue.";

  function paintStackWaitElapsed() {
    const elapsed = stackWaitStarted ? Math.floor((Date.now() - stackWaitStarted) / 1000) : 0;
    const clock = elapsed >= 1 ? TabbyUI.formatDuration(elapsed) : "";
    if (waitingTimeEl) waitingTimeEl.textContent = clock;
    if (waitingTextEl && stackWaitHint) {
      waitingTextEl.textContent = clock
        ? `${stackWaitHint} ${clock} elapsed.`
        : stackWaitHint;
    }
  }

  function startStackWaitClock() {
    if (!stackWaitStarted) stackWaitStarted = Date.now();
    if (stackWaitTicker) return;
    paintStackWaitElapsed();
    stackWaitTicker = setInterval(paintStackWaitElapsed, 250);
  }

  function stopStackWaitClock() {
    if (stackWaitTicker) {
      clearInterval(stackWaitTicker);
      stackWaitTicker = null;
    }
    stackWaitStarted = 0;
    stackWaitHint = "";
    if (waitingTimeEl) waitingTimeEl.textContent = "";
  }

  function showStackQueue(hint, working) {
    const text = String(hint || "").trim();
    if (tabbyOccupancyHintIsOwnRun(text)) {
      return;
    }
    stackWaitHint = text || STACK_QUEUE_HINT;
    stackWaiting = true;
    if (waitingMark) waitingMark.textContent = "Queued";
    startStackWaitClock();
    paintStackWaitElapsed();
    if (waitingBar) waitingBar.hidden = false;
    if (working) {
      working.setActivity("Queued", {
        processing: true,
        note: stackWaitHint,
        occupancy: true,
      });
    }
    paintCompose();
  }

  function applyStackOccupancy(data, working, kind) {
    const queue = data && data.stack_queue;
    const queued = Boolean(queue && queue.queued);
    const mine = Boolean(queue && queue.mine);
    const here = flightIsHere();
    const ownChat = Boolean(
      mine
      && (here || (queue && queue.chat_id && queue.chat_id === store.activeId))
    );
    const live = working || (here ? flightWorking : null);
    if (queued && !ownChat) {
      showStackQueue((queue && queue.hint) || "", live);
      return;
    }
    if (!stackWaiting) {
      if (waitingBar) waitingBar.hidden = true;
      return;
    }
    hideStackQueue(live);
  }

  function hideStackQueue(working, resume) {
    if (!stackWaiting && !stackWaitTicker) {
      if (waitingBar) waitingBar.hidden = true;
      return;
    }
    stackWaiting = false;
    stopStackWaitClock();
    if (waitingBar) waitingBar.hidden = true;
    if (working && resume) {
      working.setActivity(resume.label || "Thinking", {
        processing: resume.processing,
        note: resume.note,
        occupancy: true,
      });
    }
    paintCompose();
  }

  function modelLooksReady(data, activity) {
    if (!data || statusIsBusy(data)) return false;
    const dest = String((activity && activity.target) || data.switch_target || "").toLowerCase();
    if (dest === "comfy" || dest === "flux") return Boolean(data.comfy_up);
    if (dest === "restart") {
      return Boolean(data.ok) && (
        Boolean(data.tabby_model)
        || Boolean(data.llama_up)
        || Boolean(data.comfy_up)
        || Boolean(data.loaded)
        || Boolean(data.health && data.health.healthy)
      );
    }
    // A leftover switch lock or sidecar status can omit tabby_model after
    // the LLM is already serving. llama.cpp and the loaded flag still count.
    // Comfy still up is not ready when we asked for an LLM.
    const modelId = String((data.model && data.model.id) || "").toLowerCase();
    const modelIsComfy = modelId === "comfy" || modelId === "flux" || modelId === "comfyui";
    return Boolean(data.tabby_model)
      || Boolean(data.llama_up)
      || Boolean(data.loaded && !data.comfy_up)
      || Boolean(data.model && !modelIsComfy && (data.model.id || data.model.max_seq_len));
  }

  async function waitForModelReady(working, activity) {
    const target = (activity && activity.target) || "";
    const kind = (activity && activity.kind) || "switch";
    const started = Date.now();
    const deadline = started + 4 * 60 * 1000;
    let sawBusy = false;
    setLoadingBanner(loadingHint(kind, target));
    if (working) {
      working.setActivity(loadingLabel(kind, target), {
        processing: true,
        note: loadingHint(kind, target),
      });
    }
    // An API restart has no useful client-side timeout: keep the composer
    // locked and the reconnecting message visible until status answers again.
    let idleFails = 0;
    while (kind === "restart" || Date.now() < deadline) {
      try {
        const data = await TabbyUI.api("status");
        rememberGpu(data);
        const name = (data && data.switch_target) || target;
        const nextKind = data && data.restarting ? "restart" : kind;
        if (statusIsBusy(data)) {
          sawBusy = true;
          idleFails = 0;
          setLoadingBanner(loadingHint(nextKind, name));
          if (working) {
            working.setActivity(loadingLabel(nextKind, name), {
              processing: true,
              note: loadingHint(nextKind, name),
            });
          }
        } else if (modelLooksReady(data, activity) && (sawBusy || Date.now() - started > 2500)) {
          const dest = String((activity && activity.target) || name || "").toLowerCase();
          const readyNote = dest === "comfy" || dest === "flux" ? "Comfy is ready." : "The model is ready.";
          if (working) working.setActivity("Ready", { processing: false, note: readyNote });
          return true;
        } else if (sawBusy && kind !== "restart") {
          // Reload finished but no model came up (VRAM fail after Comfy).
          // Do not keep the composer locked until the 4-minute deadline.
          idleFails += 1;
          if (idleFails >= 2) {
            if (working) {
              working.setActivity("Load failed", {
                processing: false,
                note: "The model did not come back. Try switch to qwen, or restart.",
              });
            }
            return false;
          }
        }
      } catch {
        sawBusy = true;
        setLoadingBanner(loadingHint(kind, target));
        if (working) {
          working.setActivity(loadingLabel(kind, target), {
            processing: true,
            note: loadingHint(kind, target),
          });
        }
      }
      await sleep(1500);
    }
    if (working) {
      working.setActivity("Still loading", {
        processing: false,
        note: "The model is taking longer than expected.",
      });
    }
    return false;
  }

  function ensureModelWait(working, activity) {
    const act = activity || { kind: "switch" };
    setLoadingBanner(loadingHint(act.kind, act.target));
    if (working) {
      working.setActivity(loadingLabel(act.kind, act.target), {
        processing: true,
        note: loadingHint(act.kind, act.target),
      });
    }
    if (modelWait) return modelWait;
    modelLoading = true;
    paintCompose();
    modelWait = waitForModelReady(working, act).finally(() => {
      modelWait = null;
      modelLoading = false;
      setLoadingBanner("");
      stopLoadingClock();
      paintCompose();
      refreshPlanBuild();
      const queued = queuedTextFor(store.activeId);
      if (queued && !inFlight && !loopBusy) {
        runLoop(takeQueue(store.activeId));
      }
    });
    return modelWait;
  }

  async function pauseForRestart(working, activity, note) {
    activity.kind = "restart";
    activity.target = "restart";
    const ready = await ensureModelWait(working, activity);
    if (stopKind || (abortController && abortController.signal.aborted)) return false;
    if (working) {
      working.setActivity("Thinking", {
        processing: true,
        note: note || "The API is back. Sending again.",
      });
    }
    return Boolean(ready);
  }

  async function syncModelGate() {
    if (modelWait) return;
    try {
      const data = await TabbyUI.api("status");
      rememberGpu(data);
      paintCompose();
      if (!statusIsBusy(data)) return;
      const target = data.switch_target || (comfyIsStarting(data) ? "comfy" : "");
      const kind = data.restarting ? "restart" : "switch";
      await ensureModelWait(null, { kind, target });
    } catch {
      // The process may disappear before status reports its restart lock.
      // Treat an unreachable API as a restart and hold chat until it returns.
      await ensureModelWait(null, { kind: "restart", target: "restart" });
    }
  }

  function startGatePoll() {
    if (gateTicker) return;
    syncModelGate();
    gateTicker = setInterval(() => {
      if (!modelWait) syncModelGate();
    }, 5000);
  }

  function onGpuStatus(event) {
    const data = event && event.detail;
    rememberGpu(data);
    fillSlashCommands(data);
    paintActiveContext();
    applyStackOccupancy(data);
    paintCodeWriteHint();
    paintSafeModeChrome();
    if (modelWait) return;
    if (data && data.down) {
      ensureModelWait(null, { kind: "restart", target: "restart" });
      return;
    }
    if (!statusIsBusy(data)) return;
    const target = data.switch_target || (comfyIsStarting(data) ? "comfy" : "");
    const kind = data.restarting ? "restart" : "switch";
    ensureModelWait(null, { kind, target });
  }

  function stopGatePoll() {
    if (!gateTicker) return;
    clearInterval(gateTicker);
    gateTicker = null;
  }

  function abortSession(kind) {
    stopKind = kind || "stop";
    if (stopKind === "stop") userAbort = true;
    stopSpeak();
    TabbyUI.api("chat", {
      method: "POST",
      body: { cancel: true, conversation_id: flightChatId || store.activeId },
    }).catch(() => {});
    if (abortController) abortController.abort();
  }

  function flightIsHere() {
    return Boolean(inFlight && flightChatId && store.activeId === flightChatId);
  }

  function flightChatTitle() {
    const chat = store.chats.find((item) => item.id === flightChatId);
    const title = String((chat && chat.title) || "").replace(/\s+/g, " ").trim();
    return title || "another chat";
  }

  function queuedTextFor(chatId) {
    return String(queuedByChat[chatId] || "").trim();
  }

  function persistQueue() {
    try {
      sessionStorage.setItem(QUEUE_STORE_KEY, JSON.stringify(queuedByChat));
    } catch {
      /* ignore */
    }
  }

  function takeQueue(chatId) {
    const id = chatId || flightChatId || store.activeId;
    const text = queuedTextFor(id);
    delete queuedByChat[id];
    persistQueue();
    return text;
  }

  function queueFollowup(text, chatId) {
    const id = chatId || store.activeId;
    if (!id) return;
    queuedByChat[id] = String(text || "").trim();
    persistQueue();
    paintCompose();
  }

  function clearQueue(chatId) {
    const id = chatId || store.activeId;
    if (id) delete queuedByChat[id];
    persistQueue();
  }

  function stopRunClock() {
    if (!runClock) return;
    clearInterval(runClock);
    runClock = 0;
  }

  function paintRunStatus() {
    const live = Boolean(!modelLoading && !stackWaiting && flightIsHere());
    if (runBar) runBar.hidden = !live;
    if (!live) {
      stopRunClock();
      return;
    }
    const working = flightWorking
      && typeof flightWorking.isLive === "function"
      && flightWorking.isLive()
      ? flightWorking
      : null;
    const text = (working && working.statusText && working.statusText()) || "Working";
    const elapsed = (working && working.statusElapsed && working.statusElapsed()) || "";
    if (runLabel && runLabel.textContent !== text) {
      runLabel.textContent = text;
      runLabel.title = text;
    }
    if (runTime) runTime.textContent = elapsed;
    if (!runClock) runClock = setInterval(paintRunStatus, 250);
  }

  function paintCompose() {
    paintRunStatus();
    if (form) form.classList.toggle("is-loading", modelLoading);
    if (waitingBar) waitingBar.hidden = modelLoading || !stackWaiting;
    const here = flightIsHere();
    const away = Boolean(inFlight && !here);
    if (flightAwayBar) {
      flightAwayBar.hidden = modelLoading || !away;
      if (away && flightAwayText) {
        flightAwayText.textContent = `A reply is still running in “${flightChatTitle()}”. Switch back to see progress.`;
      }
    }
    if (modelLoading) {
      const queuedText = queuedTextFor(store.activeId);
      if (queueBar) queueBar.hidden = !queuedText;
      if (queueTextEl) queueTextEl.textContent = queuedText;
      if (comfyHint) comfyHint.hidden = true;
      if (ggufBaseHint) ggufBaseHint.hidden = true;
      if (codeWriteHint) codeWriteHint.hidden = true;
      paintSafeModeChrome();
      if (safeModeHint) safeModeHint.hidden = true;
      if (steerBtn) {
        steerBtn.hidden = true;
        steerBtn.disabled = true;
      }
      if (loadingBar) loadingBar.hidden = false;
      if (!sendBtn) return;
      sendBtn.disabled = true;
      sendBtn.classList.add("primary");
      sendBtn.classList.remove("danger", "is-stop");
      sendBtn.setAttribute("aria-label", "Loading");
      sendBtn.textContent = "Loading";
      input.disabled = true;
      input.placeholder = loadingHintText || "The model is loading. Chat is paused until it is ready.";
      if (agentBtn) agentBtn.disabled = true;
      paintCodeAgent();
      if (editBar) editBar.hidden = pendingEditIndex < 0;
      return;
    }
    input.disabled = false;
    if (loadingBar) loadingBar.hidden = true;
    const queuedText = queuedTextFor(store.activeId);
    const action = tabbyChatComposeAction(here, input.value, queuedText);
    const hasQueue = Boolean(queuedText);
    if (queueBar) queueBar.hidden = !hasQueue || away;
    if (queueTextEl) queueTextEl.textContent = queuedText;
    if (steerBtn) {
      steerBtn.hidden = !action.showSteer;
      steerBtn.disabled = !(here && hasQueue);
    }
    if (!sendBtn) return;
    sendBtn.disabled = away;
    sendBtn.classList.toggle("primary", action.mode !== "stop");
    sendBtn.classList.toggle("danger", action.mode === "stop");
    sendBtn.classList.toggle("is-stop", action.mode === "stop");
    sendBtn.setAttribute("aria-label", away ? "Busy" : action.label);
    if (action.mode === "stop") {
      sendBtn.innerHTML = `<span class="chat-stop-icon" aria-hidden="true"></span>${action.label}`;
    } else {
      sendBtn.textContent = action.label;
    }
    input.placeholder = away
      ? `A reply is still running in “${flightChatTitle()}”. Switch back to see progress.`
      : here
        ? hasQueue
          ? "Session running. Steer the queued message or type a replacement."
          : "Session running. Type a follow-up to queue it."
        : comfyOwnsGpu()
          ? "Describe a picture, or type a question to switch back to the LLM."
          : activeMode() === "code"
            ? codePlaceholder()
            : DEFAULT_PLACEHOLDER;
    if (agentBtn) agentBtn.disabled = Boolean(modelLoading || away);
    paintCodeAgent();
    if (editBar) editBar.hidden = pendingEditIndex < 0;
    if (sessionRestoring) sendBtn.disabled = true;
    paintComfyHint();
    paintCodeWriteHint();
    paintSafeModeChrome();
  }

  function appendAssistantToChat(chatId, item) {
    if (store.activeId === chatId) {
      messages.push(item);
      persist();
      return;
    }
    const chat = store.chats.find((c) => c.id === chatId);
    if (!chat) return;
    chat.messages = cloneMessages(chat.messages);
    chat.messages.push(item);
    chat.title = titleFromMessages(chat.messages, chat);
    chat.updatedAt = Date.now();
    persist();
  }

  function lastAssistantAfterLastUser(chatId) {
    const chat = store.chats.find((item) => item.id === chatId);
    const list = chat && Array.isArray(chat.messages) ? chat.messages : liveMessages(chatId);
    let lastUser = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i] && list[i].role === "user" && !list[i].hidden) {
        lastUser = i;
        break;
      }
    }
    for (let i = list.length - 1; i > lastUser; i -= 1) {
      const item = list[i];
      if (item && item.role === "assistant") return String(item.content || "");
    }
    return "";
  }

  async function pollImageHoldReply(chatId, working) {
    const deadline = Date.now() + 8 * 60 * 1000;
    while (Date.now() < deadline) {
      if (stopKind === "stop") return "";
      await sleep(2000);
      if (stopKind === "stop") return "";
      await refreshChatFromServer(chatId);
      const content = lastAssistantAfterLastUser(chatId);
      if (looksLikeImageReply(content) || /^\s*Error:/i.test(content)) {
        if (working && working.setAnswer) working.setAnswer(content);
        if (looksLikeImageReply(content)) await attachPendingVision(chatId);
        return content;
      }
    }
    return "";
  }

  async function refreshChatFromServer(chatId) {
    try {
      const viewing = store.activeId;
      const incoming = await TabbyUI.api("chats");
      store = normalizeStore(incoming);
      store.activeId = viewing;
      const chat = store.chats.find((item) => item.id === chatId);
      if (chat && !isWorkspaceRoot(chat) && viewing === chatId) {
        messages = cloneMessages(chat.messages);
        renderLog();
        paintToolbar();
      }
      renderSidebar();
    } catch {
      /* ignore */
    }
  }

  function liveMessages(chatId) {
    if (!chatId || chatId === store.activeId) return messages;
    const chat = store.chats.find((item) => item.id === chatId);
    if (!chat) return messages;
    if (!Array.isArray(chat.messages)) chat.messages = [];
    return chat.messages;
  }

  function outboundMessagesFor(chatId) {
    const code = chatMode(store.chats.find((item) => item.id === chatId)) === "code";
    return liveMessages(chatId)
      .filter((item) => item.role !== "system")
      .filter((item) => code || item.role !== "tool")
      .map((item) => {
        if (item.role === "tool") return outboundTool(item);
        if (item.role === "assistant") return outboundAssistant(item, code);
        if (item.role !== "user") return { role: item.role, content: item.content };
        const text = outboundUserText(item);
        const images = [];
        if (item.imageData) images.push(item.imageData);
        (item.attachedFiles || []).forEach((file) => {
          if (file.kind === "image" && file.dataUrl && !images.includes(file.dataUrl)) {
            images.push(file.dataUrl);
          }
        });
        if (!images.length) return { role: "user", content: text };
        const content = [];
        if (text) content.push({ type: "text", text });
        images.forEach((url) => content.push({ type: "image_url", image_url: { url } }));
        return { role: "user", content };
      });
  }

  function touchChat(chatId) {
    const chat = store.chats.find((item) => item.id === chatId);
    if (!chat || isWorkspaceRoot(chat)) return;
    chat.updatedAt = Date.now();
  }

  const MAX_AGENT_ROUNDS = 64;
  const INSPECT_TOOL_NAMES = new Set([
    "read",
    "grep",
    "glob",
    "list",
    "list_files",
    "inspectmedia",
    "inspect_media",
    "ffprobe",
    "media_info",
  ]);

  function toolNameKey(name) {
    return String(name || "").trim().toLowerCase();
  }

  function toolCallPath(args) {
    const raw = args && typeof args === "object"
      ? (args.path || args.filename || args.file || "")
      : "";
    return String(raw).replace(/\\/g, "/").replace(/^\/+/, "").trim();
  }

  function inspectToolSignature(call) {
    return `${toolNameKey(call.name)}:${JSON.stringify(call.arguments || {})}`;
  }

  function isInspectToolCall(call) {
    return INSPECT_TOOL_NAMES.has(toolNameKey(call.name));
  }

  function isScreenshotToolCall(call) {
    return /^(screenshotpreview|screenshot_preview|screenshotbrowser|screenshot_browser)$/.test(toolNameKey(call.name));
  }

  function shouldSkipInspectTool(call, mutatedPaths, seenInspect) {
    if (!isInspectToolCall(call)) return false;
    const sig = inspectToolSignature(call);
    if (seenInspect.has(sig)) return true;
    const path = toolCallPath(call.arguments);
    return Boolean(path && mutatedPaths.has(path));
  }

  function isMutateToolCall(call) {
    const key = toolNameKey(call.name);
    if (INSPECT_TOOL_NAMES.has(key)) return false;
    return /write|strreplace|search_replace|replace_in_file|apply_patch|edit_notebook|edit_file|delete|rename|optimize|shell|bash|run_command|run_terminal_cmd|generate/.test(key);
  }

  function isCompleteJsonValue(text) {
    if (!text) return false;
    try {
      JSON.parse(text);
      return true;
    } catch {
      return false;
    }
  }

  function cleanedToolCalls(raw) {
    return normalizeToolCalls(raw).map((call) => ({
      id: call.id,
      type: "function",
      function: {
        name: call.name,
        arguments: JSON.stringify(call.arguments || {}),
      },
    }));
  }

  function mergeToolCallDeltas(existing, incoming) {
    if (!Array.isArray(incoming) || !incoming.length) {
      return Array.isArray(existing) ? existing : [];
    }
    const indexed = incoming.some((item) => item && Number.isInteger(item.index));
    if (!indexed) return incoming;
    const out = (Array.isArray(existing) ? existing : []).map((item) => {
      const row = item && typeof item === "object" ? { ...item } : {};
      row.function = { ...(row.function || {}) };
      return row;
    });
    incoming.forEach((part) => {
      if (!part || typeof part !== "object") return;
      const idx = Number.isInteger(part.index) ? part.index : out.length;
      while (out.length <= idx) {
        out.push({ type: "function", function: { name: "", arguments: "" } });
      }
      const dest = out[idx];
      if (part.id) dest.id = part.id;
      if (part.type) dest.type = part.type;
      const fn = part.function || {};
      dest.function = dest.function || {};
      if (fn.name) dest.function.name = fn.name;
      if (typeof fn.arguments === "string") {
        const prev = String(dest.function.arguments || "");
        const next = fn.arguments;
        if (!prev) dest.function.arguments = next;
        else if (prev === next) dest.function.arguments = prev;
        else if (isCompleteJsonValue(prev) && isCompleteJsonValue(next)) dest.function.arguments = next;
        else dest.function.arguments = prev + next;
      } else if (fn.arguments && typeof fn.arguments === "object") {
        dest.function.arguments = fn.arguments;
      }
    });
    return out;
  }

  const FILE_TEXT_ARG_KEYS = {
    contents: 1,
    content: 1,
    text: 1,
    old_string: 1,
    new_string: 1,
    old_str: 1,
    new_str: 1,
    command: 1,
    cmd: 1,
    pattern: 1,
    query: 1,
    patch: 1,
    input: 1,
    diff: 1,
  };

  function fileTextFromArg(value) {
    if (typeof value === "string") return value;
    if (value == null) return "";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "number") return String(value);
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }

  // A JSON file body can arrive as an object. Stringify it before the write
  // so package.json keeps double quotes instead of a Python dict repr.
  function coerceFileTextArgs(args) {
    if (!args || typeof args !== "object") return;
    Object.keys(FILE_TEXT_ARG_KEYS).forEach((key) => {
      if (!Object.prototype.hasOwnProperty.call(args, key)) return;
      const value = args[key];
      if (value == null || typeof value === "string") return;
      args[key] = fileTextFromArg(value);
    });
  }

  function normalizeToolCalls(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.map((item, index) => {
      const fn = (item && item.function) || {};
      let args = fn.arguments;
      if (typeof args === "string") {
        args = TabbyUI.parseToolArguments
          ? TabbyUI.parseToolArguments(args)
          : (() => {
              try {
                return args ? JSON.parse(args) : {};
              } catch {
                return {};
              }
            })();
      }
      if (!args || typeof args !== "object") args = {};
      coerceFileTextArgs(args);
      return {
        id: String((item && item.id) || `call_${index}`),
        name: String(fn.name || (item && item.name) || ""),
        arguments: args,
        raw: item,
      };
    }).filter((item) => item.name);
  }

  async function executeWorkspaceTool(chatId, name, args, agent, userText, historyRun, onRetry, threadId) {
    const body = JSON.stringify({
      name,
      arguments: args,
      agent,
      user_text: userText || "",
      history_run: historyRun || "",
      thread_id: threadId || "",
    });
    const maxTries = 6;
    let lastErr = null;
    for (let attempt = 0; attempt < maxTries; attempt += 1) {
      try {
        const response = await fetch(
          TabbyUI.path(`workspace/${encodeURIComponent(chatId)}/tools`),
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body,
            signal: abortController && abortController.signal,
          }
        );
        const unavailable = response.status === 502 || response.status === 503 || response.status === 504;
        if (unavailable && attempt < maxTries - 1) {
          if (typeof onRetry === "function") onRetry();
          await sleep(Math.min(2000, 300 * (attempt + 1)));
          continue;
        }
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const detail = data.detail || (data.error && data.error.message) || data.error || "Tool failed";
          return { label: "Tool error", result: String(detail), change: null };
        }
        return {
          label: data.label || name,
          result: String(data.result || ""),
          change: normalizeToolChange(data.change),
        };
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
        lastErr = err;
        const retryable = tabbyIsNetworkDrop(err) || tabbyLooksLikeRestart(err);
        if (!retryable || attempt >= maxTries - 1) {
          return {
            label: "Tool error",
            result: tabbyNetworkErrorMessage(err),
            change: null,
          };
        }
        if (typeof onRetry === "function") onRetry();
        await sleep(Math.min(2000, 300 * (attempt + 1)));
      }
    }
    return {
      label: "Tool error",
      result: tabbyNetworkErrorMessage(lastErr),
      change: null,
    };
  }

  // What a mutating tool actually touched, straight from the server. The status
  // label is prose for humans; never drive behaviour off its wording.
  function normalizeToolChange(raw) {
    if (!raw || typeof raw !== "object") return null;
    const path = String(raw.path || "");
    const kind = String(raw.kind || "");
    if (!path || !kind) return null;
    const change = { kind, path };
    if (raw.previous) change.previous = String(raw.previous);
    if (raw.created === "1" || raw.created === true) change.created = true;
    if (raw.dests) change.dests = String(raw.dests);
    if (raw.images) change.images = String(raw.images);
    if (raw.added) change.added = String(raw.added);
    if (raw.already) change.already = String(raw.already);
    return change;
  }

  function noteGenerateVision(chatId, change) {
    const chat = store.chats.find((item) => item.id === chatId);
    if (!chat || !change) return;
    const raw = String(change.images || change.dests || "");
    const dests = raw.split(",").map((part) => part.trim()).filter((path) => (
      path && IMAGE_SUFFIXES.has(fileSuffix(path))
    ));
    if (!dests.length) return;
    const have = new Set(chat.pendingVision || []);
    dests.forEach((path) => have.add(path));
    chat.pendingVision = [...have];
  }

  async function fetchWorkspaceImageCompact(chatId, path) {
    try {
      const res = await fetch(fileUrl(chatId, path), { credentials: "same-origin" });
      if (!res.ok) return "";
      const dataUrl = await blobToDataUrl(await res.blob());
      return resizeDataUrl(dataUrl, 1280, 0.82);
    } catch {
      return "";
    }
  }

  async function attachPendingVision(chatId) {
    const chat = store.chats.find((item) => item.id === chatId);
    const dests = (chat && Array.isArray(chat.pendingVision)) ? chat.pendingVision : [];
    if (!dests.length) return;
    const user = lastRealUserItemFor(chatId);
    if (!user) return;
    if (!Array.isArray(user.attachedFiles)) user.attachedFiles = [];
    const remaining = [];
    for (const path of dests) {
      if (user.attachedFiles.some((file) => file.path === path && file.dataUrl)) continue;
      const dataUrl = await fetchWorkspaceImageCompact(chatId, path);
      if (!dataUrl) {
        remaining.push(path);
        continue;
      }
      user.attachedFiles.push({ path, kind: "image", dataUrl });
    }
    chat.pendingVision = remaining;
    persist();
  }

  function lastRealUserItemFor(chatId) {
    const list = liveMessages(chatId);
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const item = list[index];
      if (!item || item.role !== "user") continue;
      if (item.hidden && isAgentNudgeText(item.content)) continue;
      return item;
    }
    return null;
  }

  function lastUserTextFor(chatId) {
    const item = lastRealUserItemFor(chatId);
    return item ? String(item.content || "") : "";
  }

  async function send(text, opts) {
    const replay = Boolean(opts && opts.replay);
    const resume = Boolean(opts && opts.resume);
    const continueTurn = Boolean(opts && opts.continueTurn);
    const chatId = (opts && opts.chatId) || flightChatId || store.activeId;
    flightChatId = chatId;
    const targetChat = store.chats.find((item) => item.id === chatId);
    const sendAgent = chatMode(targetChat) === "code"
      ? normalizeAgent((opts && opts.agent) || (targetChat && targetChat.turnActive && targetChat.turnActive.agent) || codeAgent)
      : "";
    const priorRun = (resume || continueTurn)
      ? String(((lastRealUserItemFor(chatId) || {}).historyRun) || "").trim()
      : "";
    const historyRun = sendAgent
      ? (priorRun || (crypto.randomUUID ? crypto.randomUUID() : `run-${Date.now().toString(36)}`))
      : "";
    if (historyRun) lastHistoryRun = historyRun;
    if (sendAgent === "plan") beginLivePlanChecklist(chatId);
    const viewing = store.activeId === chatId;
    if (viewing) revealChatBesideFile();
    abortController = new AbortController();
    const outboundText = expandSlash(text);
    if (isBuildPromptText(outboundText) && !planChecklistBuilding) {
      startChecklistBuild(chatId);
    }
    const list = liveMessages(chatId);
    if (resume || continueTurn) {
      const prompt = String((opts && opts.prompt) || "").trim();
      if (prompt && !hasUserTurn({ messages: list })) {
        list.push({ role: "user", content: prompt, createdAt: Date.now() });
        touchChat(chatId);
        persist();
      }
      if (viewing) renderLog();
    } else if (!replay) {
      if (pendingEditIndex >= 0 && viewing) {
        const idx = pendingEditIndex;
        pendingEditIndex = -1;
        if (editBar) editBar.hidden = true;
        const later = messages.slice(idx);
        if (sendAgent && later.length) {
          const spec = historySpecFromMessages(later);
          if (!(await revertCodeHistory(spec))) return;
          if (spec.since) dropLaterMessagesSince(spec.since, chatId);
        }
        // Truncate in place. slice() would orphan `list` and drop the new prompt.
        messages.splice(idx);
        if (!messages.some((item) => item.role === "system")) messages.unshift({ ...SYSTEM });
      }
      const userItem = { role: "user", content: outboundText, createdAt: Date.now() };
      if (historyRun) userItem.historyRun = historyRun;
      if ((opts && opts.hidden) || isBuildPromptText(outboundText)) userItem.hidden = true;
      if (viewing && pendingImage) {
        userItem.imageData = pendingImage.dataUrl;
        userItem.imagePreview = pendingImage.preview || pendingImage.dataUrl;
        userItem.imageName = pendingImage.name;
      }
      if (viewing && pendingFiles.length) {
        userItem.attachedFiles = pendingFiles.map((file) => ({ ...file }));
      }
      liveMessages(chatId).push(userItem);
      if (viewing) {
        clearPendingImage();
        touchActive();
        persist();
        renderLog();
      } else {
        if (targetChat && !targetChat.titleLocked) {
          targetChat.title = titleFromMessages(list, targetChat);
        }
        touchChat(chatId);
        persist();
      }
    } else if (viewing) {
      persist();
      renderLog();
    } else {
      persist();
    }
    const activity = (resume || continueTurn)
      ? {
        label: "Thinking",
        kind: (opts && opts.kind) || (sendAgent ? "code" : "chat"),
        processing: (opts && opts.kind) === "image",
      }
      : activityFromPrompt(outboundText, sendAgent);
    const working = addWorkingReply(activity);
    flightWorking = working;
    paintRunStatus();
    const poll = startStatusPoll(working, activity.kind);
    let assembled = "";
    let reasoning = "";
    let elapsedSec = null;
    let statusLabel = "";
    let replyModel = displayModelName();
    let streamResume = resume;
    let networkTries = 0;
    let restartTries = 0;
    let toolRounds = (resume || continueTurn) ? savedCodeToolRounds(liveMessages(chatId)) : 0;
    let toolCalls = [];
    let agentEmptyNudges = 0;
    let agentDoneNudges = 0;
    let mutateFailed = false;
    let reuseSavedAssistant = false;
    let skipCompletion = false;
    const mutatedPaths = new Set();
    const seenInspect = new Set();
    if (sendAgent) markCodeTurnActive(targetChat, sendAgent);
    if (continueTurn) {
      streamResume = false;
      const pending = pendingCodeToolState(liveMessages(chatId));
      if (pending && pending.remaining.length) {
        skipCompletion = true;
        reuseSavedAssistant = true;
        toolCalls = remainingToolCalls(pending);
      }
    }
    await persist({ flush: true });
    async function retryAfterRestart() {
      if (stopKind || restartTries >= 4) return false;
      restartTries += 1;
      // Chat can resend the last turn. Code reattaches if the flight is still
      // live, then continues from the last saved tool step after a restart.
      streamResume = Boolean(sendAgent);
      assembled = "";
      reasoning = "";
      if (working.resetLive) working.resetLive({ replay: true });
      return pauseForRestart(
        working,
        activity,
        sendAgent
          ? "The API is back. Continuing from the last saved step."
          : "The API is back. Sending again."
      );
    }
    agentTurn:
    while (true) {
    if (!skipCompletion) toolCalls = [];
    while (true) {
      if (skipCompletion) {
        skipCompletion = false;
        break;
      }
      if (!streamResume) await attachPendingVision(chatId);
      const body = streamResume
        ? { resume: true, conversation_id: chatId, stream: true }
        : { messages: outboundMessagesFor(chatId), stream: true, conversation_id: chatId };
      if (!streamResume && sendAgent) {
        body.mode = "code";
        body.chat_id = workspaceId(targetChat) || activeWorkspaceId();
        body.agent = sendAgent;
      }
      SAMPLER_KEYS.forEach((key) => {
        if (!streamResume && settings[key] != null) body[key] = settings[key];
      });
      beginLiveContext(chatId);
      try {
        const response = await fetch(TabbyUI.path("chat"), {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream, application/json" },
          body: JSON.stringify(body),
          signal: abortController.signal,
        });
        if (response.status === 401) {
          poll.stop();
          working.stopClock();
          finishChecklistBuild({ chatId, stopped: true });
          settleLiveContext(chatId);
          persist();
          window.location.href = TabbyUI.path("login");
          return;
        }
        const type = response.headers.get("content-type") || "";
        const unavailable = response.status === 502 || response.status === 503 || response.status === 504;
        if (!response.ok) {
          let data = "";
          if (type.includes("application/json")) {
            data = await response.json().catch(() => ({}));
          } else {
            data = await response.text().catch(() => "");
          }
          const detail = data && typeof data === "object" ? (data.detail || data) : {};
          if (response.status === 409 && detail && (detail.safe_mode || detail.thinking_only || detail.writes_files === false)) {
            poll.stop();
            if (working.discard) working.discard();
            finishChecklistBuild({ chatId, stopped: true });
            settleLiveContext(chatId);
            persist();
            if (detail.safe_mode) {
              await TabbyUI.alertSafeModeAgent(TabbyUI.lastGpuStatus, detail);
            } else {
              await TabbyUI.alertThinkingOnlyWrite(TabbyUI.lastGpuStatus, detail);
            }
            stopKind = "stop";
            clearCodeTurnActive(chatId);
            persist();
            return;
          }
          const msg = TabbyUI.httpErrorMessage
            ? TabbyUI.httpErrorMessage(response, data)
            : (unavailable ? `API unavailable (${response.status})` : "Chat failed");
          if (unavailable) {
            if (await retryAfterRestart()) continue;
            throw new Error(msg);
          }
          throw new Error(msg);
        } else if (type.includes("text/html")) {
          if (await retryAfterRestart()) continue;
          throw new Error("API unavailable — service may be restarting");
        } else if (type.includes("application/json")) {
          if (activity.kind === "restart") activity.kind = "chat";
          const data = await response.json();
          assembled = data.choices?.[0]?.message?.content || data.message || JSON.stringify(data);
          reasoning = data.choices?.[0]?.message?.reasoning_content || "";
          if (Array.isArray(data.choices?.[0]?.message?.tool_calls)) {
            toolCalls = mergeToolCallDeltas(toolCalls, data.choices[0].message.tool_calls);
          }
          if (data.model && working.setModel) {
            const named = cleanReplyModel(data.model);
            if (named) {
              working.setModel(named);
              replyModel = named;
            }
          }
          if (reasoning) working.setReasoning(reasoning);
          if (assembled) working.setAnswer(assembled);
          if (assembled && sendAgent === "plan") ingestLivePlanChecklist(assembled, chatId);
          if (assembled && planChecklistBuilding) {
            applyChecklistDoneLines(assembled, chatId);
            if (looksLikeImageReply(assembled)) finishChecklistBuild({ chatId, stopped: false });
          }
          if (data.usage) applyUsage(data.usage, chatId);
          settleLiveContext(chatId);
        } else {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          let htmlRestart = false;
          let streamError = "";
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            if (TabbyUI.looksLikeHtml && TabbyUI.looksLikeHtml(buf) && !assembled) {
              htmlRestart = true;
              break;
            }
            buf = consumeSseBuffer(buf, (event) => {
              if (event.error) {
                streamError = event.error;
                return;
              }
              if (event.comment) {
                const held = String(event.comment).match(/tabby-image-job:\s*([0-9a-fA-F-]{8,})/);
                if (held) {
                  working.heldJobId = held[1];
                  if (working.beginImageHold) working.beginImageHold();
                }
              }
              if (event.usage) takeStreamUsage(event.usage, chatId);
              if (event.prompt_progress && event.prompt_progress.total) {
                noteLivePrompt(event.prompt_progress.total);
                if (working.setPrefillProgress) working.setPrefillProgress(event.prompt_progress);
              }
              if (event.timings) {
                if (event.timings.prompt_n) noteLivePrompt(event.timings.prompt_n);
                if (event.timings.predicted_n != null) {
                  noteLiveCompletion(event.timings.predicted_n, true);
                }
              }
              if (event.comment && event.comment.includes("tabby-context-usage:")) {
                const raw = String(event.comment)
                  .split(/\r?\n/)
                  .map((line) => line.trim())
                  .filter((line) => /tabby-context-usage:/i.test(line))
                  .pop() || "";
                const json = raw.replace(/^[\s\S]*tabby-context-usage:\s*/i, "");
                try {
                  takeStreamUsage(JSON.parse(json), chatId);
                } catch {
                  /* ignore */
                }
              }
              if (event.comment && event.comment.includes("tabbyapi-stack-queue:")) {
                const raw = String(event.comment)
                  .split(/\r?\n/)
                  .map((line) => line.trim())
                  .filter((line) => /tabbyapi-stack-queue:/i.test(line))
                  .pop() || "";
                const hint = tabbyCleanStatusLabel(raw.replace(/^[\s\S]*tabbyapi-stack-queue:\s*/i, ""));
                showStackQueue(hint, working);
              }
              if (event.comment && event.comment.includes("tabby-image-status:")) {
                hideStackQueue(working);
                const raw = String(event.comment)
                  .split(/\r?\n/)
                  .map((line) => line.trim())
                  .filter((line) => /tabby-image-status:/i.test(line))
                  .pop() || "";
                const label = tabbyCleanStatusLabel(raw.replace(/^[\s\S]*tabby-image-status:\s*/i, ""));
                if (label) working.setActivity(label, { processing: true, note: label });
                if (planChecklistBuilding) advanceChecklistForImageStatus(label, chatId);
                if (chatsShareWorkspace(chatId)) refreshFilesSoon();
              }
              if (event.model) {
                const named = cleanReplyModel(event.model);
                if (named && working.setModel) {
                  working.setModel(named);
                  replyModel = named;
                }
              }
              if (event.step) {
                hideStackQueue(working);
                if (event.step.type === "demote") assembled = "";
                working.addStep(event.step, "stream");
                if (event.step.type === "tool" && event.step.result) {
                  advanceChecklistFromTool(event.step, chatId);
                }
              }
              if (event.tool_calls) {
                if (working.clearPrefillProgress) working.clearPrefillProgress();
                toolCalls = mergeToolCallDeltas(toolCalls, event.tool_calls);
                noteLiveStreamTools(event.tool_calls);
              }
              if (event.reasoning) {
                hideStackQueue(working, { label: "Thinking", processing: false });
                reasoning += event.reasoning;
                working.setReasoning(reasoning);
                noteLiveStreamText(event.reasoning);
              }
              if (visibleAnswerText(event.content)) {
                hideStackQueue(working, { label: activity.label || "Thinking", processing: false });
                assembled += event.content;
                working.setAnswer(assembled);
                noteLiveStreamText(event.content);
                if (sendAgent === "plan") ingestLivePlanChecklist(assembled, chatId);
                if (planChecklistBuilding) {
                  applyChecklistDoneLines(assembled, chatId);
                  if (looksLikeImageReply(assembled)) {
                    finishChecklistBuild({ chatId, stopped: false });
                  }
                }
              } else if (event.content) {
                // Preserve whitespace-only chunks for final assembly without
                // promoting an empty bubble.
                assembled += event.content;
                noteLiveStreamText(event.content);
              }
            });
          }
          if (htmlRestart) {
            if (await retryAfterRestart()) continue;
            throw new Error("API unavailable — service may be restarting");
          }
          if (!assembled && streamError && !working.heldJobId) {
            assembled = `Error: ${streamError}`;
          }
          if (activity.kind === "restart") activity.kind = "chat";
          settleLiveContext(chatId);
        }
        break;
      } catch (err) {
        const aborted = Boolean(err && err.name === "AbortError");
        if (aborted) {
          if (
            !stopKind
            && !tabbyChatAbortKeepsGoing(
              userAbort,
              assembled,
              working.heldJobId,
              lastAssistantAfterLastUser(chatId)
            )
          ) {
            stopKind = "stop";
          }
          break;
        }
        const restartLike = tabbyLooksLikeRestart(err)
          || (TabbyUI.looksLikeHtml && TabbyUI.looksLikeHtml(err && err.message));
        if (restartLike && !tabbyIsNetworkDrop(err) && !stopKind) {
          if (await retryAfterRestart()) continue;
        }
        if (tabbyIsNetworkDrop(err) && !stopKind && networkTries < 6) {
          networkTries += 1;
          streamResume = true;
          assembled = "";
          reasoning = "";
          if (working.resetLive) working.resetLive({ replay: true });
          working.setActivity("Reconnecting", {
            processing: true,
            note: "Lost the stream. Catching up.",
          });
          await sleep(Math.min(2000, 300 * networkTries));
          if (stopKind || (abortController && abortController.signal.aborted)) {
            if (!stopKind) stopKind = "stop";
            break;
          }
          continue;
        }
        if (restartLike && !stopKind) {
          if (await retryAfterRestart()) continue;
        }
        assembled = assembled || `Error: ${tabbyNetworkErrorMessage(err)}`;
        break;
      }
    }
    const emptyResume = Boolean(
      streamResume
      && sendAgent
      && !stopKind
      && !normalizeToolCalls(toolCalls).length
      && !String(assembled || "").trim()
      && !reasoning
    );
    if (emptyResume) {
      const liveChat = store.chats.find((item) => item.id === chatId) || targetChat;
      if (liveChat) liveChat.messages = liveMessages(chatId);
      if (codeTurnCanContinue(liveChat || { messages: liveMessages(chatId), mode: "code", turnActive: targetChat && targetChat.turnActive })) {
        const pending = pendingCodeToolState(liveMessages(chatId));
        streamResume = false;
        networkTries = 0;
        assembled = "";
        reasoning = "";
        if (pending && pending.remaining.length) {
          reuseSavedAssistant = true;
          toolCalls = remainingToolCalls(pending);
        } else {
          if (working.resetLive) working.resetLive();
          working.setActivity("Thinking", {
            processing: false,
            note: "The API is back. Continuing from the last saved step.",
          });
          continue agentTurn;
        }
      }
    }
    const calls = sendAgent && !stopKind ? normalizeToolCalls(toolCalls) : [];
    if (calls.length) {
      const list = liveMessages(chatId);
      if (!reuseSavedAssistant) {
        const assistantItem = { role: "assistant", content: assembled, createdAt: Date.now() };
        if (historyRun) assistantItem.historyRun = historyRun;
        if (reasoning) assistantItem.reasoning = reasoning;
        assistantItem.tool_calls = cleanedToolCalls(toolCalls);
        list.push(assistantItem);
        await persist({ flush: true });
      }
      const finishingSavedRound = reuseSavedAssistant;
      reuseSavedAssistant = false;
      const userText = lastUserTextFor(chatId);
      const workspace = workspaceId(targetChat) || activeWorkspaceId();
      let ranMutate = false;
      let ranInspect = false;
      let roundMutateFailed = false;
      for (const call of calls) {
        const skipInspect = shouldSkipInspectTool(call, mutatedPaths, seenInspect);
        working.setActivity(skipInspect ? "Skipped" : call.name, { processing: !skipInspect });
        working.addStep({ type: "tool", name: call.name, label: call.name, args: call.arguments });
        let ran;
        if (skipInspect) {
          ran = { label: "Skipped", result: SKIP_INSPECT_RESULT, change: null };
        } else if (isScreenshotToolCall(call)) {
          working.setActivity("Screenshot preview", { processing: true });
          ran = await executeScreenshotPreview(call.arguments);
        } else {
          try {
            ran = await executeWorkspaceTool(
              workspace,
              call.name,
              call.arguments,
              sendAgent,
              userText,
              historyRun,
              () => {
                working.setActivity("Reconnecting", {
                  processing: true,
                  note: "Lost the connection. Retrying the write.",
                });
              },
              chatId
            );
          } catch (err) {
            if (err && err.name === "AbortError") throw err;
            ran = {
              label: "Tool error",
              result: tabbyNetworkErrorMessage(err),
              change: null,
            };
          }
        }
        const toolStep = {
          type: "tool",
          name: call.name,
          label: ran.label,
          args: call.arguments,
          result: ran.result,
          change: ran.change,
        };
        if (ran.imagePreview) toolStep.imagePreview = ran.imagePreview;
        else if (ran.imageData) toolStep.imagePreview = ran.imageData;
        working.addStep(toolStep);
        advanceChecklistFromTool(toolStep, chatId);
        const toolItem = {
          role: "tool",
          content: ran.result,
          tool_call_id: call.id,
          name: call.name,
          createdAt: Date.now(),
        };
        if (ran.imageData) toolItem.imageData = ran.imageData;
        if (ran.imagePreview) toolItem.imagePreview = ran.imagePreview;
        if (historyRun) toolItem.historyRun = historyRun;
        list.push(toolItem);
        await persist({ flush: true });
        if (isInspectToolCall(call)) {
          seenInspect.add(inspectToolSignature(call));
          if (!skipInspect) ranInspect = true;
        }
        if (isScreenshotToolCall(call) && ran.label !== "Tool error") {
          ranInspect = true;
        }
        if (!skipInspect && isMutateToolCall(call)) {
          const written = (
            (ran.change && ran.change.path) || toolCallPath(call.arguments) || ""
          ).replace(/\\/g, "/").replace(/^\/+/, "");
          if (ran.change) {
            if (written) mutatedPaths.add(written);
            ranMutate = true;
          } else {
            roundMutateFailed = true;
            mutateFailed = true;
            if (written) mutatedPaths.delete(written);
          }
        }
        if (ran.change && ran.change.kind === "generate") {
          noteGenerateVision(chatId, ran.change);
        }
        if (ran.change && chatsShareWorkspace(chatId)) {
          const written = ran.change.path;
          if (isChangePath(written)) {
            reloadPreviewIfNeeded(written);
            if (ran.change.kind !== "delete" && ran.change.kind !== "generate" && ran.change.kind !== "shell") {
              noteAgentWrite(written, { run: historyRun, created: Boolean(ran.change.created) });
            }
          }
          refreshFilesSoon();
        }
        if (stopKind) break;
      }
      persist();
      if (!finishingSavedRound) toolRounds += 1;
      const allInspectSkipped = !ranMutate && !ranInspect && mutatedPaths.size && !roundMutateFailed;
      if (!stopKind && !streamResume && allInspectSkipped && !visibleAnswerText(assembled) && agentDoneNudges < 1 && !mutateFailed) {
        agentDoneNudges += 1;
        liveMessages(chatId).push({
          role: "user",
          content: AGENT_DONE_NUDGE,
          hidden: true,
          createdAt: Date.now(),
        });
        persist();
        assembled = "";
        reasoning = "";
        toolCalls = [];
        streamResume = false;
        networkTries = 0;
        if (working.resetLive) working.resetLive();
        working.setActivity("Summarizing", { processing: false });
        continue;
      }
      if (!stopKind && toolRounds < MAX_AGENT_ROUNDS && !allInspectSkipped) {
        if (visibleAnswerText(assembled)) working.addStep({ type: "demote" });
        assembled = "";
        reasoning = "";
        toolCalls = [];
        streamResume = false;
        networkTries = 0;
        if (working.resetLive) working.resetLive();
        working.setActivity("Thinking", { processing: false });
        continue;
      }
      if (!stopKind && toolRounds >= MAX_AGENT_ROUNDS) {
        assembled = "Stopped after 64 tool rounds. Send another message to continue.";
      }
    }
    const answer = visibleAnswerText(assembled);
    const claimedEdit = looksLikeEditClaim(assembled);
    const wantsEdits = userItemWantsEdits(lastRealUserItemFor(chatId));
    const needsEmptyNudge = !answer && !mutatedPaths.size;
    const needsClaimNudge = claimedEdit && (!mutatedPaths.size || mutateFailed);
    const needsWorkNudge = wantsEdits && !mutatedPaths.size;
    if (
      sendAgent === "agent"
      && !stopKind
      && !streamResume
      && agentEmptyNudges < MAX_AGENT_EMPTY_NUDGES
      && (needsEmptyNudge || needsClaimNudge || needsWorkNudge)
    ) {
      agentEmptyNudges += 1;
      mutatedPaths.clear();
      seenInspect.clear();
      mutateFailed = false;
      liveMessages(chatId).push({
        role: "user",
        content: needsClaimNudge
          ? AGENT_CLAIM_NUDGE
          : (needsWorkNudge ? AGENT_WORK_NUDGE : AGENT_EMPTY_NUDGE),
        hidden: true,
        createdAt: Date.now(),
      });
      persist();
      streamResume = false;
      if (answer) working.addStep({ type: "demote" });
      assembled = "";
      reasoning = "";
      toolCalls = [];
      networkTries = 0;
      if (working.resetLive) working.resetLive();
      working.setActivity("Continuing", { processing: true });
      continue;
    }
    break;
    }
    if (TabbyUI.looksLikeHtml && TabbyUI.looksLikeHtml(assembled)) {
      assembled = "";
      activity.kind = "restart";
    }
    const userStopped = stopKind === "stop";
    const imageHoldOpen =
      !userStopped
      && Boolean(working.heldJobId)
      && !looksLikeImageReply(assembled);
    if (!imageHoldOpen) poll.stop();
    hideStackQueue();
    if (planChecklistBuilding && (userStopped || looksLikeImageReply(assembled))) {
      finishChecklistBuild({ chatId, stopped: userStopped });
    }
    const waitingOnModel = activity.kind === "switch" || activity.kind === "restart";
    if (waitingOnModel) {
      await ensureModelWait(working, activity);
    }
    if (imageHoldOpen) {
      const recovered = await pollImageHoldReply(chatId, working);
      if (recovered) assembled = recovered;
      poll.stop();
    }
    if (
      sendAgent === "agent"
      && !userStopped
      && !mutatedPaths.size
      && looksLikeEditClaim(assembled)
    ) {
      assembled = AGENT_NO_EDIT_REPLY;
    }
    let savedSteps = [];
    const emptyReply = !String(assembled || "").trim() && !reasoning;
    const steerEmpty = stopKind === "steer" && emptyReply;
    const resumeEmpty = Boolean(((resume && streamResume) || networkTries) && !stopKind && emptyReply);
    const imageHoldEmpty =
      !userStopped
      && Boolean(working.heldJobId)
      && !looksLikeImageReply(assembled);
    if (resumeEmpty) {
      working.discard();
      await refreshChatFromServer(chatId);
    } else if (steerEmpty) {
      working.discard();
    } else if (imageHoldEmpty) {
      /* keep the working turn; do not persist (empty reply) */
    } else if (imageHoldOpen && looksLikeImageReply(assembled)) {
      working.discard();
      await refreshChatFromServer(chatId);
    } else {
      const done = working.finish({ content: assembled, reasoning, stopped: userStopped });
      if (done && done.reasoning) reasoning = done.reasoning;
      if (done && done.elapsed_s) elapsedSec = done.elapsed_s;
      if (done && done.status_label) statusLabel = done.status_label;
      if (done && Array.isArray(done.steps)) savedSteps = done.steps;
      if (done && done.model) replyModel = done.model;
    }
    const persistEmpty = emptyReply && !userStopped && !steerEmpty && !resumeEmpty && !imageHoldEmpty;
    if (String(assembled || "").trim() || reasoning || userStopped || savedSteps.length || persistEmpty) {
      const stepSummary = summaryFromCodeSteps(savedSteps);
      const formatted = TabbyUI.formatAssistantContent
        ? TabbyUI.formatAssistantContent(assembled)
        : assembled;
      const thought = TabbyUI.formatAssistantContent
        ? TabbyUI.formatAssistantContent(reasoning)
        : reasoning;
      const replyBody = String(formatted || "").trim()
        ? formatted
        : (String(thought || "").trim() ? thought : "");
      const item = {
        role: "assistant",
        content: replyBody || (persistEmpty ? (stepSummary || EMPTY_REPLY_NOTE) : stepSummary),
        createdAt: Date.now(),
      };
      if (historyRun) item.historyRun = historyRun;
      if (reasoning) item.reasoning = reasoning;
      if (elapsedSec) item.elapsed_s = elapsedSec;
      if (userStopped) item.status_label = "Stopped";
      else if (statusLabel) item.status_label = statusLabel;
      if (sendAgent === "ask" || sendAgent === "plan") item.agent = sendAgent;
      if (savedSteps.length) item.steps = savedSteps;
      const model = cleanReplyModel(replyModel) || displayModelName();
      if (model) {
        item.model = model;
        if (working.setModel) working.setModel(model);
      }
      if (sendAgent === "plan") {
        const texts = parsePlanChecklist(assembled);
        const live = livePlanChecklist && livePlanChecklist.chatId === chatId
          ? livePlanChecklist.items
          : [];
        if (texts.length || live.length) {
          item.checklist = mergeChecklistItems(live, texts.length ? texts : live.map((row) => row.text));
        }
        if (livePlanChecklist && livePlanChecklist.chatId === chatId) livePlanChecklist = null;
      }
      const last = messages.length ? messages[messages.length - 1] : null;
      const already = Boolean(
        last && last.role === "assistant" && String(last.content || "") === item.content
      );
      if (!already) appendAssistantToChat(chatId, item);
      if (store.activeId === chatId && working.node && working.node.isConnected) {
        attachMsgActions(
          working.node,
          "assistant",
          messages.length - 1,
          item.content || (userStopped ? STOPPED_NOTE : "")
        );
        attachPlanBuild(working.node, messages.length - 1);
        attachModeHint(working.bubble || working.node, messages.length - 1);
        paintPlanChecklist();
        stickLog();
      }
    } else if (store.activeId === chatId) {
      persist();
    }
    if (
      sendAgent === "agent"
      && mutatedPaths.size
      && savedSteps.length
      && !userStopped
      && store.activeId === chatId
    ) {
      showPendingReview(chatId, historyRun, savedSteps);
    }
    if (planChecklistBuilding) {
      finishChecklistBuild({ chatId, stopped: userStopped });
    }
    if (flightWorking === working) flightWorking = null;
    settleLiveContext(chatId);
    paintRunStatus();
    if (chatMode(store.chats.find((item) => item.id === chatId)) === "code") {
      if (chatsShareWorkspace(chatId)) refreshFiles();
    }
    clearCodeTurnActive(chatId);
    persist();
  }

  async function runLoop(firstText, opts) {
    if (modelLoading && !loopBusy) {
      if (modelWait) await modelWait.catch(() => {});
      if (modelLoading || loopBusy) return;
    }
    if (loopBusy) {
      if (modelLoading) return;
      if (firstText && !(opts && opts.replay) && flightIsHere()) queueFollowup(firstText);
      return;
    }
    loopBusy = true;
    flightChatId = store.activeId;
    inFlight = true;
    if (window.TabbyStore) TabbyStore.set("flight", { inFlight: true, chatId: flightChatId, away: false });
    stopSpeak();
    paintFollowups("");
    paintCompose();
    renderSidebar();
    let filesTicker = 0;
    if (activeMode() === "code" && codeAgent === "agent") {
      refreshFilesSoon();
      filesTicker = setInterval(() => {
        if (chatsShareWorkspace(flightChatId)) refreshFilesSoon();
      }, 2500);
    }
    try {
      let next = firstText;
      let sendOpts = opts;
      if (opts && (opts.resume || opts.continueTurn)) {
        if (opts.chatId) flightChatId = opts.chatId;
        await send("", Object.assign({}, opts, { chatId: flightChatId }));
        sendOpts = undefined;
        next = takeQueue(flightChatId);
      }
      while (next) {
        stopKind = "";
        userAbort = false;
        const writeAgent = (sendOpts && sendOpts.agent) || codeAgent;
        const flightChat = store.chats.find((item) => item.id === flightChatId);
        if (chatMode(flightChat) === "code" && await blockThinkingOnlyWrite(next, writeAgent)) {
          if (!isBuildPromptText(next) && store.activeId === flightChatId && !input.value.trim()) {
            input.value = next;
            rememberCompose();
          }
          stopKind = "stop";
          break;
        }
        const missing = TabbyUI.missingProfileToken(next, TabbyUI.lastGpuStatus);
        if (missing) {
          const result = await TabbyUI.offerMissingModelDownload(missing, TabbyUI.lastGpuStatus, {
            loadAfter: false,
          });
          if (!result || !result.ok) {
            if (store.activeId === flightChatId && !input.value.trim()) {
              input.value = next;
              rememberCompose();
            }
            break;
          }
        }
        await send(next, Object.assign({}, sendOpts || {}, { chatId: flightChatId }));
        sendOpts = undefined;
        if (stopKind === "steer") {
          next = takeQueue(flightChatId);
          continue;
        }
        if (stopKind === "stop") {
          if (!userAbort && queuedTextFor(flightChatId)) {
            const last = lastAssistantAfterLastUser(flightChatId);
            if (looksLikeImageReply(last)) {
              stopKind = "";
              next = takeQueue(flightChatId);
              continue;
            }
          }
          if (queuedTextFor(flightChatId) && store.activeId === flightChatId && !input.value.trim()) {
            input.value = takeQueue(flightChatId);
            rememberCompose();
          } else if (store.activeId === flightChatId) {
            clearQueue(flightChatId);
          }
          break;
        }
        await syncModelGate();
        if (chatMode(store.chats.find((item) => item.id === flightChatId)) === "code") {
          try {
            const data = await TabbyUI.api("status");
            if (!data || data.down) {
              await ensureModelWait(null, { kind: "restart", target: "restart" });
            } else if (statusIsBusy(data)) {
              await ensureModelWait(null, {
                kind: data.restarting ? "restart" : "switch",
                target: data.switch_target || "llm",
              });
            }
          } catch {
            await ensureModelWait(null, { kind: "restart", target: "restart" });
          }
        }
        next = takeQueue(flightChatId);
      }
    } finally {
      if (filesTicker) clearInterval(filesTicker);
      const endedChatId = flightChatId;
      if (stopKind === "stop" && endedChatId) {
        clearCodeTurnActive(endedChatId);
        persist();
      }
      inFlight = false;
      loopBusy = false;
      abortController = null;
      flightChatId = "";
      if (window.TabbyStore) TabbyStore.set("flight", { inFlight: false, chatId: "", away: false });
      paintCompose();
      renderSidebar();
      refreshPlanBuild();
      if (endedChatId && chatsShareWorkspace(endedChatId) && activeMode() === "code") {
        refreshGit();
      }
      if (endedChatId && store.activeId === endedChatId && activeMode() === "chat") {
        const last = [...messages].reverse().find((item) => item && item.role === "assistant");
        paintFollowups(last && last.content);
      } else {
        paintFollowups("");
      }
      if (planChecklistBuilding) {
        finishChecklistBuild({
          chatId: endedChatId || store.activeId,
          stopped: stopKind === "stop",
        });
      }
      input.focus();
    }
  }

  root.querySelector("#chat-new").addEventListener("click", startNewChat);
  root.querySelector("#chat-clear").addEventListener("click", clearHistory);

  if (todoToggleEl) {
    todoToggleEl.addEventListener("click", () => {
      planChecklistOpen = !planChecklistOpen;
      paintPlanChecklist();
    });
  }
  if (todoBuildBtn) {
    todoBuildBtn.addEventListener("click", () => {
      buildApprovedPlan(lastUnbuiltPlanIndex());
    });
  }
  async function maybeDownloadForSwitch(text) {
    const token = TabbyUI.missingProfileToken(text, TabbyUI.lastGpuStatus);
    if (!token) return true;
    try {
      const result = await TabbyUI.offerMissingModelDownload(token, TabbyUI.lastGpuStatus, {
        loadAfter: false,
      });
      return Boolean(result && result.ok);
    } catch (err) {
      TabbyUI.paintApiDown(err);
      return false;
    }
  }

  function pendingHasImage() {
    if (pendingImage) return true;
    return pendingFiles.some((file) => file && file.kind === "image");
  }

  async function maybeWarnBlindVision() {
    if (!pendingHasImage() || !TabbyUI.modelVisionOff()) return true;
    const switchToQwen = await TabbyUI.alertVisionOffImage(TabbyUI.lastGpuStatus);
    if (switchToQwen) {
      startQwenSwitch();
      return false;
    }
    return true;
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    stopMic();
    if (modelLoading) {
      const queued = input.value.trim();
      if (queued) {
        input.value = "";
        rememberCompose();
        queueFollowup(queued);
      }
      return;
    }
    if (sessionRestoring) return;
    if (!menu.hidden && menuItems[menuIndex]) {
      if (!applyCommand(menuItems[menuIndex])) return;
    }
    hideHistoryMenu();
    const text = input.value.trim();
    if (inFlight) {
      if (!flightIsHere()) return;
      if (text) {
        resetRecall();
        input.value = "";
        hideMenu();
        rememberCompose();
        queueFollowup(text);
      }
      return;
    }
    if (!text && !pendingImage && !pendingFiles.length) return;
    void (async () => {
      if (!(await maybeDownloadForSwitch(text))) return;
      if (!(await maybeWarnBlindVision())) return;
      resetRecall();
      input.value = "";
      resizeInput();
      hideMenu();
      rememberCompose();
      // The reply lands in the log, so bring it back into view.
      activateTab("");
      runLoop(text).catch((err) => {
        addBubble("assistant", `Error: ${tabbyNetworkErrorMessage(err)}`);
        persist();
      });
    })();
  });
  if (switchLlmBtn) {
    switchLlmBtn.addEventListener("click", () => {
      startLlmSwitch();
    });
  }
  if (switchQwenBtn) {
    switchQwenBtn.addEventListener("click", () => {
      startQwenSwitch();
    });
  }
  if (codeWriteQwenBtn) {
    codeWriteQwenBtn.addEventListener("click", () => {
      startQwenSwitch();
    });
  }
  sendBtn.addEventListener("click", (event) => {
    if (!flightIsHere()) return;
    if (input.value.trim()) return;
    event.preventDefault();
    abortSession("stop");
  });
  steerBtn.addEventListener("click", () => {
    if (!flightIsHere() || !queuedTextFor(flightChatId)) return;
    abortSession("steer");
  });
  queueClearBtn.addEventListener("click", () => {
    clearQueue(store.activeId);
    paintCompose();
    input.focus();
  });
  if (flightBackBtn) {
    flightBackBtn.addEventListener("click", () => {
      if (!flightChatId) return;
      loadChat(flightChatId);
    });
  }
  input.addEventListener("input", () => {
    if (recallIndex >= 0) resetRecall();
    rememberCompose();
    if (input.value.startsWith("/")) {
      hideHistoryMenu();
      renderMenu();
    } else {
      hideMenu();
      if (!historyMenu.hidden && input.value) hideHistoryMenu();
      maybeOpenAtPalette();
    }
    paintCompose();
    resizeInput();
  });
  input.addEventListener("keydown", (event) => {
    if (!menu.hidden && menuItems.length) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        menuIndex = (menuIndex + 1) % menuItems.length;
        highlightMenu(menu, menuIndex);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        menuIndex = (menuIndex - 1 + menuItems.length) % menuItems.length;
        highlightMenu(menu, menuIndex);
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        applyCommand(menuItems[menuIndex], true);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        hideMenu();
        return;
      }
    }
    if (event.key === "Tab") {
      if (
        activeMode() === "code" &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        cycleCodeAgent();
        return;
      }
      event.preventDefault();
      cycleHistory(event.shiftKey ? -1 : 1);
      return;
    }
    if (!historyMenu.hidden) {
      if (event.key === "ArrowDown" && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        moveHistoryHighlight(1);
        return;
      }
      if (event.key === "ArrowUp" && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        moveHistoryHighlight(-1);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        applyHistorySelection();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        hideHistoryMenu();
        return;
      }
    }
    if (event.key === "ArrowUp" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (recallIndex >= 0 || !input.value || caretOnFirstLine()) {
        if (stepRecall(-1)) {
          event.preventDefault();
          hideHistoryMenu();
          return;
        }
      }
    }
    if (event.key === "ArrowDown" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (recallIndex >= 0 || !input.value || caretOnLastLine()) {
        if (stepRecall(1)) {
          event.preventDefault();
          hideHistoryMenu();
          return;
        }
      }
    }
    if (event.key === "Escape") {
      hideHistoryMenu();
      hideMenu();
      hideMoreMenu();
      hideAgentMenu();
      if (pendingEditIndex >= 0) cancelEdit();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (modelLoading) return;
      form.requestSubmit();
    }
  });

  function openCtx(event, items) {
    hideMoreMenu();
    hideAttachMenu();
    hideHistoryMenu();
    hideMenu();
    return TabbyUI.showContextMenu(event, items);
  }

  function busyLocked() {
    return Boolean(inFlight || modelLoading);
  }

  function chatListToggleItems() {
    if (activeMode() === "code") {
      const ids = expandableWorkspaceIds();
      return [
        { label: "Expand all", disabled: !ids.some((wid) => !workspaceExpanded(wid)), run: () => setAllWorkspacesOpen(true) },
        { label: "Collapse all", disabled: !ids.some((wid) => workspaceExpanded(wid)), run: () => setAllWorkspacesOpen(false) },
      ];
    }
    const names = knownFolders();
    return [
      { label: "Expand all", disabled: !names.some((name) => !folderExpanded(name)), run: () => setAllFoldersOpen(true) },
      { label: "Collapse all", disabled: !names.some((name) => folderExpanded(name)), run: () => setAllFoldersOpen(false) },
    ];
  }

  function navMenuItems(id) {
    const chat = store.chats.find((item) => item.id === id);
    if (!chat) return [];
    const root = isWorkspaceRoot(chat);
    const kidCount = root ? listedWorkspaceKids(id, listedChats()).length : 0;
    const expanded = root && workspaceExpanded(id);
    const items = [
      { label: "Open", run: () => (root ? openWorkspaceNav(id) : loadChat(id)) },
      root ? { label: "Expand", disabled: kidCount === 0 || expanded, run: () => setWorkspaceOpen(id, true) } : null,
      root ? { label: "Collapse", disabled: kidCount === 0 || !expanded, run: () => setWorkspaceOpen(id, false) } : null,
      ...chatListToggleItems(),
      root ? { label: "New chat in this workspace", run: () => startNestedChat(id) } : null,
      { label: "Rename", run: () => {
        if (!root) loadChat(id);
        beginRename(id);
      } },
      root
        ? { label: chat.pinned ? "Unpin workspace" : "Pin workspace", run: () => togglePin(id) }
        : (chatMode(chat) === "chat"
          ? { label: chat.pinned ? "Unpin" : "Pin", run: () => togglePin(id) }
          : null),
    ];
    if (chatMode(chat) === "chat") {
      items.push(
        { sep: true },
        { label: "Move to folder…", run: () => promptNewFolder(id) },
        chatFolderName(chat) ? { label: "Remove from folder", run: () => setChatFolder(id, "") } : null
      );
    }
    items.push(
      { sep: true },
      { label: "Copy entire chat", run: () => copyText(conversationMarkdown(id)) },
      { label: "Export markdown", run: () => exportChat(id) }
    );
    items.push(
      { sep: true },
      { label: root ? "Delete workspace" : "Delete chat", danger: true, run: () => deleteChat(id) }
    );
    return items;
  }

  function messageMenuItems(idx, extra) {
    const item = messages[idx];
    if (!item) return extra || [];
    const text = messagePlain(idx);
    const items = [];
    const picked = extra && extra.picked;
    if (picked) items.push({ label: "Copy selection", run: () => copyText(picked) });
    items.push({ label: picked ? "Copy message" : "Copy", run: () => copyText(text) });
    items.push({ label: "Copy entire chat", run: () => copyText(conversationMarkdown()) });
    if (text) items.push({ label: "Quote in compose", run: () => quoteCompose(text) });
    if (item.role === "user") {
      items.push(
        { label: "Edit", disabled: busyLocked(), run: () => beginEdit(idx) },
        { label: "Delete turn", danger: true, disabled: busyLocked(), run: () => deleteTurn(idx) }
      );
    } else {
      if (window.speechSynthesis) {
        items.push({ label: "Read aloud", run: () => speakText(text) });
      }
      if (idx === lastAssistantIndex()) {
        items.push({ label: "Regenerate", disabled: busyLocked(), run: () => regenerateLast() });
      }
      if (/^Error:/i.test(String(item.content || ""))) {
        items.push({ label: "Retry", disabled: busyLocked(), run: () => regenerateLast() });
      }
    }
    if (canSplit(idx)) {
      items.push({ label: "Split to new chat", disabled: busyLocked(), run: () => splitAfterTurn(idx) });
    }
    if (canBranch(idx)) {
      items.push({ label: "Branch from here", disabled: busyLocked(), run: () => branchFromTurn(idx) });
    }
    if (extra && extra.after) items.push({ sep: true }, ...extra.after);
    return items;
  }

  function fileMenuItems(path) {
    const picked = selectedFilePaths();
    if (picked.length > 1) {
      return [
        { label: `Attach ${picked.length} files`, run: () => {
          picked.forEach((item) => attachProjectFile(item, { toggle: false }).catch((err) => addBubble("assistant", `Error: ${err.message}`)));
        } },
        { label: "Copy paths", run: () => copyText(picked.join("\n")) },
        { label: "Download zip", run: () => downloadZip(picked) },
        { sep: true },
        { label: `Delete ${picked.length} files`, danger: true, run: () => {
          TabbyUI.confirmModal({
            title: "Delete files",
            text: `Delete ${picked.length} selected files?`,
            yes: "Delete",
            no: "Cancel",
          }).then((ok) => {
            if (!ok) return;
            picked.forEach((item) => deleteProjectFile(item));
            filesSelectedSet.clear();
          });
        } },
      ];
    }
    const attached = isPendingFile(path);
    const row = filesListing.find((item) => item.path === path);
    return [
      { label: "Open", run: () => openFileTab(path) },
      row && row.kind === "image" ? { label: "Crop", run: () => beginCropPath(path) } : null,
      row && row.kind === "image" ? { label: "Resize", run: () => beginResizePath(path) } : null,
      row && row.kind === "image" ? { label: "Make transparent", run: () => beginPunchPath(path) } : null,
      { label: attached ? "Remove from chat" : "Add to chat", run: () => {
        attachProjectFile(path).catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { sep: true },
      { label: "Copy path", run: () => copyText(path) },
      { label: "Insert path", run: () => insertCompose(path) },
      { label: "Download", run: () => saveUrl(fileUrl(activeWorkspaceId(), path), path.split("/").pop() || "file") },
      { sep: true },
      { label: "Rename", run: () => renameProjectFile(path) },
      { label: "Duplicate", run: () => duplicateProjectFile(path) },
      { label: "Delete", danger: true, run: () => deleteProjectFile(path) },
      row && row.page ? { sep: true } : null,
      row && row.page ? { label: "Open in preview", run: () => showPreview({ path }) } : null,
      row && row.page ? { label: "Open in new preview tab", run: () => showPreview({ path, newTab: true }) } : null,
      row && row.page ? { label: "Open in site", run: () => openSite() } : null,
    ];
  }

  function folderMenuItems(path) {
    const open = filesOpenFolders.has(path);
    return [
      { label: "New file", run: () => {
        filesFocusDir = path;
        createUserFile(path).catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { label: "New folder", run: () => {
        createUserFolder(path).catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { label: "Upload files", run: () => {
        pickLocalFiles({ dir: path }).catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { label: "Upload folder", run: () => {
        pickLocalFiles({ dir: path, folder: true }).catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { label: "From gallery", run: () => {
        filesFocusDir = path;
        pickAndUploadGallery().catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { sep: true },
      { label: open ? "Collapse" : "Expand", run: () => toggleFolder(path) },
      { label: "Expand all", run: () => expandAllFolders() },
      { label: "Collapse all", run: () => collapseAllFolders() },
      { sep: true },
      { label: "Copy path", run: () => copyText(path) },
      { label: "Rename folder", run: () => renameProjectFolder(path) },
      { label: "Delete folder", danger: true, run: () => deleteProjectFolder(path) },
    ];
  }

  function filesPaneMenuItems() {
    return [
      { label: "New file", run: () => {
        createUserFile().catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { label: "New folder", run: () => {
        createUserFolder().catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { label: "Upload files", run: () => {
        pickLocalFiles({}).catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { label: "Upload folder", run: () => {
        pickLocalFiles({ folder: true }).catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { label: "From gallery", run: () => {
        pickAndUploadGallery().catch((err) => addBubble("assistant", `Error: ${err.message}`));
      } },
      { label: "Refresh", run: () => refreshFiles() },
      { sep: true },
      { label: "Expand all", disabled: !filesListing.length, run: () => expandAllFolders() },
      { label: "Collapse all", disabled: !filesListing.length, run: () => collapseAllFolders() },
      { sep: true },
      { label: "Download zip", disabled: !filesListing.length, run: () => downloadZip() },
      { label: "Clone git repo", run: () => cloneGitRepo() },
      { label: "Clear files", danger: true, disabled: !filesListing.length, run: () => clearProjectFiles() },
    ];
  }

  function historyMenuItems(path, version) {
    return [
      { label: "Compare to latest", run: () => openHistoryTab(path, version) },
      { label: "Restore this version", run: () => restoreHistory(path, version.id) },
    ];
  }

  function changeMenuItems(path) {
    const tab = findTab(path);
    const busy = Boolean(tab && tab.busy);
    return [
      { label: "Open Changes", run: () => openChange(path) },
      { label: "Open File", run: () => openFileTab(path) },
      { label: "Copy path", run: () => copyText(path) },
      { sep: true },
      { label: "Discard Changes", danger: true, disabled: busy, run: () => discardChange(path) },
      { label: "Discard All Changes", danger: true, disabled: !changeRows().length, run: () => discardAllChanges() },
    ];
  }

  function changesPaneMenuItems() {
    return [
      { label: changesOpen ? "Collapse" : "Expand", run: () => setChangesOpen(!changesOpen) },
      { sep: true },
      { label: "Discard All Changes", danger: true, disabled: !changeRows().length, run: () => discardAllChanges() },
    ];
  }

  function historyPaneMenuItems() {
    return [
      { label: historyOpen ? "Collapse" : "Expand", run: () => setHistoryOpen(!historyOpen) },
    ];
  }

  function gitCommandItems() {
    const counts = gitCounts();
    const lock = gitBusy;
    const files = (gitStatus && gitStatus.files) || [];
    const canStage = files.some((row) => row.unstaged || !row.staged);
    const canUnstage = files.some((row) => row.staged);
    const items = [];
    if (counts.repo) {
      const publish = !counts.upstream;
      items.push(
        { label: counts.behind ? `Pull ↓${counts.behind}` : "Pull", disabled: lock, run: () => gitHandle("pull") },
        { label: publish ? "Publish Branch" : (counts.ahead ? `Push ↑${counts.ahead}` : "Push"), disabled: lock, run: () => gitHandle("push") },
        { label: counts.ahead || counts.behind ? `Sync ↓${counts.behind} ↑${counts.ahead}` : "Sync", disabled: lock, run: () => gitHandle("sync") },
        { label: "Fetch", disabled: lock, run: () => gitHandle("fetch") },
        { sep: true },
        { label: "Commit", disabled: lock, run: () => gitHandle("commit") },
        { label: "Commit All", disabled: lock || !files.length, run: () => gitHandle("commit-all") },
        { label: "Stage All Changes", disabled: lock || !canStage, run: () => gitHandle("stage-all") },
        { label: "Unstage All Changes", disabled: lock || !canUnstage, run: () => gitHandle("unstage-all") },
        { sep: true },
        { label: "Checkout to…", disabled: lock, run: () => gitHandle("branch") },
        { sep: true }
      );
    }
    items.push({ label: "Refresh", disabled: lock, run: () => gitHandle("refresh") });
    if (!counts.repo) {
      const known = gitStatus != null;
      items.push(
        { label: "Clone Repository", disabled: lock || !known, run: () => gitHandle("clone") },
        { label: "Initialize Repository", disabled: lock || !known, run: () => gitHandle("init") }
      );
    } else {
      items.push({
        label: gitStatus.has_creds ? "Forget Remote Token" : "Set Remote Token",
        disabled: lock,
        run: () => gitHandle(gitStatus.has_creds ? "clear-creds" : "creds"),
      });
    }
    return items;
  }

  function gitPaneMenuItems() {
    return [
      { label: gitOpen ? "Collapse" : "Expand", run: () => setGitOpen(!gitOpen) },
      { sep: true },
      ...gitCommandItems(),
    ];
  }

  function gitFileMenuItems(path) {
    const row = ((gitStatus && gitStatus.files) || []).find((item) => item.path === path);
    const stagedOnly = Boolean(row && row.staged && !row.unstaged);
    const items = [
      { label: "Open Changes", run: () => openGitDiff(path, stagedOnly) },
      { label: "Open File", run: () => openFileTab(path) },
      { sep: true },
    ];
    if (!row || row.unstaged || !row.staged) {
      items.push({ label: "Stage Changes", disabled: gitBusy || !row, run: () => gitHandle("stage", path) });
    }
    if (row && row.staged) {
      items.push({ label: "Unstage Changes", disabled: gitBusy, run: () => gitHandle("unstage", path) });
    }
    items.push(
      { label: "Copy path", run: () => copyText(path) },
      { sep: true },
      ...gitCommandItems()
    );
    return items;
  }

  function tabMenuItems(path) {
    if (!path) {
      const split = stageSplit();
      const can = split.fold || split.previewAsTab;
      return [
        can && !split.showLog
          ? { label: "Show chat", run: () => showChatBeside() }
          : { label: split.fold && activeTab ? "Show chat on its own" : "Show chat", run: () => activateTab("") },
        split.fold && chatOpen ? { label: "Hide chat", run: () => setChatOpen(false) } : null,
        openTabs.length ? { label: "Close all files", run: () => closeAllTabs() } : null,
      ];
    }
    if (isPreviewPath(path)) {
      return [
        { label: "Open", run: () => activateTab(path) },
        { label: "Show beside editor", run: () => dockPreview() },
        { label: "New tab", run: () => newBlankBrowserTab() },
        { label: "Reload", run: () => reloadPreviewIfNeeded() },
        { label: "Close", run: () => hidePreview() },
        { label: "Close others", disabled: openTabs.length < 2, run: () => closeOtherTabs(path) },
        { label: "Close all", run: () => closeAllTabs() },
      ];
    }
    const tab = findTab(path);
    if (isHistoryTab(tab)) {
      if (isGitTab(tab)) {
        return [
          { label: "Open", run: () => activateTab(path) },
          { label: "Close", run: () => closeTab(path) },
          { label: "Close others", disabled: openTabs.length < 2, run: () => closeOtherTabs(path) },
          { label: "Close all", run: () => closeAllTabs() },
        ];
      }
      return [
        { label: "Open", run: () => activateTab(path) },
        { label: "Close", run: () => closeTab(path) },
        { label: "Close others", disabled: openTabs.length < 2, run: () => closeOtherTabs(path) },
        { label: "Close all", run: () => closeAllTabs() },
        { sep: true },
        { label: "Restore this version", run: () => restoreHistory(tab.filePath, tab.revId) },
      ];
    }
    return [
      { label: "Open", run: () => activateTab(path) },
      { label: "Close", run: () => closeTab(path) },
      { label: "Close others", disabled: openTabs.length < 2, run: () => closeOtherTabs(path) },
      { label: "Close all", run: () => closeAllTabs() },
      { sep: true },
      { label: "Copy path", run: () => copyText(path) },
      { label: "Download", run: () => saveUrl(fileUrl(activeWorkspaceId(), path), path.split("/").pop() || "file") },
      tab && tab.dirty ? { label: "Revert", run: () => { activateTab(path); revertTab(); } } : null,
    ];
  }

  function composeExtras() {
    return [
      { label: "Clear", disabled: !input.value, run: () => { setCompose(""); input.focus(); } },
      { label: "Attach image", run: () => { if (fileInput) fileInput.click(); } },
      { label: "From gallery", run: () => {
        pickAndAttachGallery().catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
      } },
      activeMode() === "code"
        ? { label: "Attach project file", run: () => toggleAttachMenu() }
        : { label: "Attach files", run: () => {
          pickLocalFiles({ context: true }).catch((err) => {
            addBubble("assistant", `Error: ${err.message}`);
          });
        } },
    ];
  }

  function onChatContextMenu(event) {
    if (event.target.closest(".dialog-modal, .chat-title-edit, .ctx-menu")) return;

    const field = event.target.closest("textarea, input");
    if (field && field.closest(".chat-compose")) {
      openCtx(event, TabbyUI.inputMenuItems(field, composeExtras()));
      return;
    }
    if (field && field.id === "chat-search") {
      openCtx(event, TabbyUI.inputMenuItems(field, [
        { label: "Clear", disabled: !field.value, run: () => { field.value = ""; semanticResults = null; renderSidebar(); field.focus(); } },
      ]));
      return;
    }
    if (event.target.closest(".chat-editor-body.is-diff, .code-diff")) {
      const tab = activeTabRow();
      if (isHistoryTab(tab)) {
        openCtx(event, [
          { label: "Restore this version", run: () => restoreHistory(tab.filePath, tab.revId) },
          { label: "Close", run: () => closeTab(tab.path) },
        ]);
        return;
      }
    }
    if (field && field.classList.contains("chat-files-edit")) {
      const tab = activeTabRow();
      openCtx(event, TabbyUI.inputMenuItems(field, [
        { label: "Save", disabled: !tab || !tab.dirty || tab.busy, kbd: "Ctrl+S", run: () => saveTab() },
        { label: "Revert", disabled: !tab || !tab.dirty, run: () => revertTab() },
        tab ? { label: "Copy path", run: () => copyText(tab.path) } : null,
        tab ? { label: "Download", run: () => saveUrl(fileUrl(activeWorkspaceId(), tab.path), tab.path.split("/").pop() || "file") } : null,
      ]));
      return;
    }
    if (field && field.id === "chat-git-message") {
      openCtx(event, TabbyUI.inputMenuItems(field, gitCommandItems()));
      return;
    }
    if (field && field.dataset.git === "toggle") {
      const row = field.closest(".chat-history");
      if (row && row.dataset.path) {
        openCtx(event, gitFileMenuItems(row.dataset.path));
        return;
      }
    }
    if (field) return;

    const chip = event.target.closest(".chat-attach-chip");
    if (chip && chip.dataset.key) {
      openCtx(event, [
        { label: "Remove attachment", run: () => {
          detachPending(chip.dataset.key);
          input.focus();
        } },
      ]);
      return;
    }

    const nav = event.target.closest(".chat-nav");
    if (nav && navList.contains(nav) && nav.dataset.id) {
      openCtx(event, navMenuItems(nav.dataset.id));
      return;
    }
    const group = event.target.closest(".chat-nav-group");
    if (group && navList.contains(group) && group.dataset.folder) {
      openCtx(event, [
        { label: "Rename folder", run: () => renameChatFolder(group.dataset.folder) },
        { label: folderExpanded(group.dataset.folder) ? "Collapse" : "Expand", run: () => setFolderOpen(group.dataset.folder, !folderExpanded(group.dataset.folder)) },
        { sep: true },
        ...chatListToggleItems(),
      ]);
      return;
    }
    if (group && navList.contains(group) && group.dataset.id) {
      openCtx(event, navMenuItems(group.dataset.id));
      return;
    }
    if (event.target.closest("#chat-nav-list, #chat-sidebar")) {
      openCtx(event, [
        { label: activeMode() === "code" ? "New workspace" : "New chat", run: () => startNewChat() },
        activeMode() === "chat" ? { label: "New folder", run: () => promptNewFolder() } : null,
        activeMode() === "code" ? { label: "New chat in this workspace", run: () => startNestedChat(activeWorkspaceId()) } : null,
        { label: activeMode() === "code" ? "Search workspaces" : "Search chats", kbd: "Ctrl+K", run: () => { if (searchEl) { searchEl.focus(); searchEl.select(); } } },
        { sep: true },
        ...chatListToggleItems(),
        { sep: true },
        { label: "Clear history", danger: true, run: () => clearHistory() },
      ]);
      return;
    }

    const fileRow = event.target.closest(".chat-file");
    if (fileRow && filesTree && filesTree.contains(fileRow) && fileRow.dataset.path) {
      if (fileRow.dataset.kind === "dir") {
        filesFocusDir = fileRow.dataset.path;
        openCtx(event, folderMenuItems(fileRow.dataset.path));
        return;
      }
      filesSelected = fileRow.dataset.path;
      filesFocusDir = fileDir(fileRow.dataset.path);
      paintFilesTree();
      refreshHistory();
      openCtx(event, fileMenuItems(fileRow.dataset.path));
      return;
    }
    const changeRow = event.target.closest(".chat-history");
    if (changeRow && filesChangesList && filesChangesList.contains(changeRow) && changeRow.dataset.path) {
      openCtx(event, changeMenuItems(changeRow.dataset.path));
      return;
    }
    if (event.target.closest("#chat-files-changes")) {
      openCtx(event, changesPaneMenuItems());
      return;
    }
    const gitRow = event.target.closest(".chat-history");
    if (gitRow && filesGitList && filesGitList.contains(gitRow) && gitRow.dataset.path) {
      openCtx(event, gitFileMenuItems(gitRow.dataset.path));
      return;
    }
    if (event.target.closest("#chat-files-git")) {
      openCtx(event, gitPaneMenuItems());
      return;
    }
    const historyRow = event.target.closest(".chat-history");
    if (historyRow && filesHistoryList && filesHistoryList.contains(historyRow) && filesSelected) {
      const version = filesHistory.find((row) => row.id === historyRow.dataset.id);
      if (version) {
        openCtx(event, historyMenuItems(filesSelected, version));
        return;
      }
    }
    if (event.target.closest("#chat-files-history")) {
      openCtx(event, historyPaneMenuItems());
      return;
    }
    if (historyRow && filesHistoryList && filesHistoryList.contains(historyRow) && filesSelected) {
      const version = filesHistory.find((row) => row.id === historyRow.dataset.id);
      if (version) {
        openCtx(event, historyMenuItems(filesSelected, version));
        return;
      }
    }
    if (event.target.closest("#chat-files")) {
      openCtx(event, filesPaneMenuItems());
      return;
    }

    const tabEl = event.target.closest("[data-tab]");
    if (tabEl && tabsBar && tabsBar.contains(tabEl)) {
      openCtx(event, tabMenuItems(tabEl.dataset.tab));
      return;
    }

    const code = event.target.closest(".md-code");
    if (code && log.contains(code)) {
      const body = code.querySelector("code");
      const text = body ? body.textContent || "" : "";
      const lang = ((code.querySelector(".md-code-lang") || {}).textContent || "").trim();
      const picked = TabbyUI.selectionIn(code);
      openCtx(event, [
        picked ? { label: "Copy selection", run: () => copyText(picked) } : null,
        { label: "Copy code", run: () => copyText(text) },
        { label: "Copy as markdown", run: () => copyText("```" + lang + "\n" + text.replace(/\n$/, "") + "\n```") },
        { label: "Insert into compose", run: () => insertCompose(text) },
        activeMode() === "code" ? { label: "Save as file", run: () => saveCodeAsFile(text, lang) } : null,
      ]);
      return;
    }

    const img = event.target.closest("img");
    if (img && log.contains(img) && img.src) {
      const href = img.src;
      const name = (img.alt && img.alt !== "Attached image") ? img.alt : "image.png";
      openCtx(event, [
        { label: "Open image", run: () => window.open(href, "_blank", "noreferrer") },
        { label: "Copy image URL", run: () => copyText(href) },
        { label: "Download", run: () => saveUrl(href, name.split("/").pop() || "image.png") },
      ]);
      return;
    }

    const link = event.target.closest("a[href]");
    if (link && log.contains(link)) {
      const href = link.href;
      openCtx(event, [
        { label: "Open link", run: () => window.open(href, "_blank", "noreferrer") },
        { label: "Copy URL", run: () => copyText(href) },
      ]);
      return;
    }

    const working = event.target.closest(".chat-turn.is-working");
    if (working && log.contains(working)) {
      const bubble = working.querySelector(".bubble");
      const text = bubble ? bubble.innerText || "" : "";
      openCtx(event, [
        { label: "Stop", danger: true, run: () => abortSession("stop") },
        text ? { label: "Copy", run: () => copyText(text) } : null,
        { label: "Copy entire chat", run: () => copyText(conversationMarkdown()) },
      ]);
      return;
    }

    const msg = event.target.closest("[data-msg-idx]");
    if (msg && log.contains(msg)) {
      const idx = Number(msg.dataset.msgIdx);
      const picked = TabbyUI.selectionIn(msg);
      openCtx(event, messageMenuItems(idx, { picked }));
      return;
    }

    if (event.target.closest("#chat-title")) {
      const chat = activeChat();
      const pinned = pinTarget(store.activeId);
      openCtx(event, [
        { label: "Rename", run: () => beginRename() },
        pinned
          ? {
            label: isWorkspaceRoot(pinned)
              ? (pinned.pinned ? "Unpin workspace" : "Pin workspace")
              : (pinned.pinned ? "Unpin" : "Pin"),
            run: () => togglePin(pinned.id),
          }
          : null,
        activeMode() === "code" ? { label: "New chat in this workspace", run: () => startNestedChat(workspaceId(chat)) } : null,
        { label: "Copy entire chat", run: () => copyText(conversationMarkdown()) },
        { label: "Export markdown", run: () => exportChat() },
        { sep: true },
        { label: isWorkspaceRoot(chat) ? "Delete this workspace" : "Delete this chat", danger: true, run: () => deleteChat(store.activeId) },
      ]);
      return;
    }

    if (event.target.closest("#chat-queue")) {
      openCtx(event, [
        { label: "Steer now", disabled: !(inFlight && queuedTextFor(flightChatId || store.activeId)), run: () => {
          if (steerBtn) steerBtn.click();
        } },
        { label: "Clear queue", run: () => {
          clearQueue(store.activeId);
          paintCompose();
        } },
      ]);
      return;
    }

    if (event.target.closest("#chat-editor")) {
      const tab = activeTabRow();
      openCtx(event, [
        tab ? { label: "Save", disabled: !tab.dirty || tab.busy, kbd: "Ctrl+S", run: () => saveTab() } : null,
        tab ? { label: "Revert", disabled: !tab.dirty, run: () => revertTab() } : null,
        tab ? { label: "Copy path", run: () => copyText(tab.path) } : null,
        tab ? { label: "Download", run: () => saveUrl(fileUrl(activeWorkspaceId(), tab.path), tab.path.split("/").pop() || "file") } : null,
        { sep: true },
        { label: "Close file", disabled: !tab, run: () => closeTab(activeTab) },
        stageSplit().fold
          ? { label: chatOpen ? "Hide chat" : "Show chat", run: () => (chatOpen ? setChatOpen(false) : showChatBeside()) }
          : null,
      ]);
      return;
    }

    if (event.target.closest("#chat-preview")) {
      const strip = event.target.closest("[data-btab]");
      const tabId = strip && strip.dataset.btab;
      openCtx(event, [
        { label: "New tab", run: () => newBlankBrowserTab() },
        { label: "Close tab", run: () => closeBrowserTab(tabId || activeBrowserTab) },
        { sep: true },
        isPreviewTab(activeTabRow())
          ? { label: "Show beside editor", run: () => dockPreview() }
          : { label: "Open as tab", run: () => activateTab(PREVIEW_TAB) },
        { label: "Reload", run: () => reloadPreviewIfNeeded() },
        { label: "Close preview", run: () => hidePreview() },
        stageSplit().showLog
          ? { label: "Hide chat", run: () => setChatOpen(false) }
          : { label: "Show chat", run: () => showChatBeside() },
      ]);
      return;
    }

    if (event.target.closest("#chat-log-wrap, #chat-empty")) {
      const picked = TabbyUI.selectedText();
      openCtx(event, [
        picked ? { label: "Copy selection", run: () => copyText(picked) } : null,
        { label: "Copy entire chat", run: () => copyText(conversationMarkdown()) },
        { label: "Paste into compose", run: () => pasteCompose() },
        { label: activeMode() === "code" ? "New workspace" : "New chat", kbd: "Ctrl+Shift+O", run: () => startNewChat() },
        stageSplit().fold ? { label: "Hide chat", run: () => setChatOpen(false) } : null,
        { label: "Keyboard shortcuts", run: () => showShortcuts() },
      ]);
    }
  }

  shell.addEventListener("contextmenu", onChatContextMenu);

  log.addEventListener("click", (event) => {
    const dlBtn = event.target.closest(".md-image-dl");
    if (dlBtn && log.contains(dlBtn)) {
      event.preventDefault();
      const href = dlBtn.getAttribute("data-href") || "";
      const name = dlBtn.getAttribute("data-name") || "image.png";
      if (href) saveUrl(href, name);
      return;
    }
    const imageLink = event.target.closest(".md-image-link");
    if (imageLink && log.contains(imageLink)) {
      event.preventDefault();
      openImageFromLink(imageLink);
      return;
    }
    const modeHint = event.target.closest("[data-mode-hint]");
    if (modeHint && log.contains(modeHint)) {
      event.preventDefault();
      const target = modeHint.dataset.modeHint;
      if (target === "agent") {
        setCodeAgent("agent");
        if (input) input.focus();
      } else if (target === "chat") {
        setChatMode("chat");
      }
      return;
    }
    const actBtn = event.target.closest("[data-act]");
    if (actBtn && log.contains(actBtn)) {
      event.preventDefault();
      const act = actBtn.dataset.act;
      const idx = Number(actBtn.dataset.idx);
      const item = messages[idx];
      if (act === "copy" && item) {
        const text = item.role === "assistant" && TabbyUI.formatAssistantContent
          ? TabbyUI.formatAssistantContent(item.content)
          : item.content;
        copyText(text, actBtn);
        return;
      }
      if (act === "speak" && item) {
        speakText(item.role === "assistant" && TabbyUI.formatAssistantContent
          ? TabbyUI.formatAssistantContent(item.content)
          : item.content);
        return;
      }
      if (act === "edit") beginEdit(idx);
      if (act === "delete") deleteTurn(idx);
      if (act === "split") splitAfterTurn(idx);
      if (act === "branch") branchFromTurn(idx);
      if (act === "regen" || act === "retry") regenerateLast();
      if (act === "build") buildApprovedPlan(idx);
      return;
    }
    const btn = event.target.closest(".md-code-copy, .md-code-apply, .md-code-insert");
    if (!btn || !log.contains(btn)) return;
    event.preventDefault();
    const block = btn.closest(".md-code");
    const code = block && block.querySelector("code");
    if (!code) return;
    const text = code.textContent || "";
    if (btn.classList.contains("md-code-apply")) applyFenceToFile(text);
    else if (btn.classList.contains("md-code-insert")) insertFenceAtCursor(text);
    else copyText(text, btn);
  });
  log.addEventListener("mouseup", (event) => {
    if (event.target.closest("button, a, textarea, input")) return;
    const sel = window.getSelection();
    if (sel && String(sel).trim()) return;
    if (!followLog && !nearBottom()) return;
    input.focus();
  });
  log.addEventListener("scroll", () => {
    if (pinningLog) return;
    followLog = nearBottom();
    paintJump();
  }, { passive: true });
  log.addEventListener("load", (event) => {
    if (event.target && event.target.tagName === "IMG" && followLog) stickLog();
  }, true);
  if (jumpBtn) {
    jumpBtn.addEventListener("click", () => {
      stickLog(true);
      input.focus();
    });
  }
  titleEl.addEventListener("click", () => beginRename());
  root.querySelector("#chat-sidebar-toggle").addEventListener("click", () => {
    if (isNarrowChat()) {
      setSidebarOpen(!shell.classList.contains("is-sidebar-open"));
      return;
    }
    setSidebarHidden(!shell.classList.contains("is-sidebar-hidden"));
  });
  root.querySelector("#chat-backdrop").addEventListener("click", () => setSidebarOpen(false));
  if (searchEl) {
    searchEl.addEventListener("input", () => {
      if (!semanticMode) renderSidebar();
    });
    searchEl.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      if (!semanticMode) return;
      event.preventDefault();
      const q = searchEl.value.trim();
      if (!q) { semanticResults = null; renderSidebar(); return; }
      runSemanticSearch(q);
    });
  }
  if (searchModeToggle) {
    searchModeToggle.addEventListener("click", () => {
      semanticMode = !semanticMode;
      semanticResults = null;
      updateSearchModeUI();
      setSemanticStatus("", false);
      if (!semanticMode) renderSidebar();
    });
  }
  navList.addEventListener("click", (event) => {
    const tool = event.target.closest("[data-nav]");
    const row = event.target.closest(".chat-nav");
    const group = event.target.closest(".chat-nav-group");
    if (tool) {
      const host = row || group;
      if (!host) return;
      const id = host.dataset.id;
      event.preventDefault();
      event.stopPropagation();
      if (tool.dataset.nav === "twist") {
        setWorkspaceOpen(id, !workspaceExpanded(id));
        return;
      }
      if (tool.dataset.nav === "folder-twist") {
        const folder = event.target.closest(".chat-nav-folder");
        const name = folder && folder.dataset.folder;
        if (name) setFolderOpen(name, !folderExpanded(name));
        return;
      }
      if (tool.dataset.nav === "thread") {
        startNestedChat(id);
        return;
      }
      if (tool.dataset.nav === "pin") togglePin(id);
      if (tool.dataset.nav === "rename") {
        const item = store.chats.find((chat) => chat.id === id);
        if (!isWorkspaceRoot(item)) loadChat(id);
        beginRename(id);
      }
      if (tool.dataset.nav === "delete") deleteChat(id);
      return;
    }
    if (row) {
      if (row.classList.contains("is-workspace")) {
        openWorkspaceNav(row.dataset.id);
        return;
      }
      loadChat(row.dataset.id);
      return;
    }
    if (group && group.dataset.folder) {
      setFolderOpen(group.dataset.folder, !folderExpanded(group.dataset.folder));
      return;
    }
    if (group && group.dataset.id) openWorkspaceNav(group.dataset.id);
  });
  navList.addEventListener("dragstart", (event) => {
    const row = event.target.closest(".chat-nav");
    if (!row || !navList.contains(row) || activeMode() !== "chat") return;
    event.dataTransfer.setData("application/x-tabby-chat", row.dataset.id || "");
    event.dataTransfer.effectAllowed = "move";
  });
  navList.addEventListener("dragover", (event) => {
    if (activeMode() !== "chat") return;
    if (![...event.dataTransfer.types].includes("application/x-tabby-chat")) return;
    const folder = event.target.closest(".chat-nav-folder");
    event.preventDefault();
    navList.querySelectorAll(".is-drop-target").forEach((node) => node.classList.remove("is-drop-target"));
    if (folder) folder.classList.add("is-drop-target");
  });
  navList.addEventListener("drop", (event) => {
    const id = event.dataTransfer.getData("application/x-tabby-chat");
    if (!id) return;
    event.preventDefault();
    navList.querySelectorAll(".is-drop-target").forEach((node) => node.classList.remove("is-drop-target"));
    const folder = event.target.closest(".chat-nav-folder");
    setChatFolder(id, folder ? folder.dataset.folder : "");
  });
  navList.addEventListener("dragend", () => {
    navList.querySelectorAll(".is-drop-target").forEach((node) => node.classList.remove("is-drop-target"));
  });
  navList.addEventListener("keydown", (event) => {
    const row = event.target.closest(".chat-nav");
    if (!row || event.target.closest("[data-nav]")) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (row.classList.contains("is-workspace")) {
        openWorkspaceNav(row.dataset.id);
        return;
      }
      loadChat(row.dataset.id);
    }
  });
  moreBtn.addEventListener("click", () => {
    const open = moreMenu.hidden;
    hideHistoryMenu();
    hideAttachMenu();
    moreMenu.hidden = !open;
    moreBtn.setAttribute("aria-expanded", open ? "true" : "false");
  });
  moreMenu.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-more]");
    if (!btn) return;
    hideMoreMenu();
    const act = btn.dataset.more;
    if (act === "rename") beginRename();
    if (act === "pin") togglePin();
    if (act === "export") exportChat();
    if (act === "copy") copyText(conversationMarkdown(), btn);
    if (act === "regen") regenerateLast();
    if (act === "settings") showSettings();
    if (act === "instructions") openWorkspaceInstructions();
    if (act === "handoff") continueInNewChat();
    if (act === "keys") showShortcuts();
    if (act === "thread") startNestedChat(activeWorkspaceId());
    if (act === "sidebar") {
      setSidebarHidden(!shell.classList.contains("is-sidebar-hidden"));
    }
    if (act === "chatpane") {
      if (stageSplit().showLog) setChatOpen(false);
      else showChatBeside();
    }
    if (act === "delete") deleteChat(store.activeId);
  });
  root.querySelector("#chat-mode").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-mode]");
    if (!btn) return;
    setChatMode(btn.dataset.mode);
  });
  const chatWidthGroup = root.querySelector("#chat-width");
  if (chatWidthGroup) {
    chatWidthGroup.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-width]");
      if (!btn) return;
      setChatWide(btn.dataset.width === "full");
    });
  }
  if (agentBtn && agentMenu) {
    agentBtn.addEventListener("click", () => {
      if (modelLoading || agentBtn.disabled) return;
      const open = agentMenu.hidden;
      hidePopovers();
      agentMenu.hidden = !open;
      agentBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    agentMenu.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-agent]");
      if (!btn) return;
      setCodeAgent(btn.dataset.agent);
    });
  }
  if (filesTree) {
    filesTree.addEventListener("dragstart", (event) => {
      const row = event.target.closest(".chat-file");
      if (!row || !row.dataset.path) return;
      event.dataTransfer.setData(TREE_DRAG, row.dataset.path);
      event.dataTransfer.setData("application/x-tabby-kind", row.dataset.kind || "file");
      event.dataTransfer.setData("text/plain", row.dataset.path);
      event.dataTransfer.effectAllowed = "move";
      row.classList.add("is-dragging");
    });
    filesTree.addEventListener("dragend", () => {
      filesTree.querySelectorAll(".is-dragging, .is-drop-target").forEach((node) => {
        node.classList.remove("is-dragging", "is-drop-target");
      });
      if (filesPane) filesPane.classList.remove("is-drop");
    });
    filesTree.addEventListener("click", async (event) => {
      const btn = event.target.closest("[data-file]");
      if (!btn) return;
      const row = btn.closest(".chat-file");
      const path = row && row.dataset.path;
      if (!path) return;
      if (btn.dataset.file === "toggle") {
        filesFocusDir = path;
        toggleFolder(path);
        return;
      }
      if (btn.dataset.file === "open") {
        filesFocusDir = fileDir(path);
        const fileRow = filesListing.find((item) => item.path === path);
        if (fileRow && fileRow.missing) {
          filesSelected = path;
          paintTabsAndFiles();
          refreshHistory();
          return;
        }
        if (event.altKey) {
          openFileTab(path, { host: "split" });
          return;
        }
        if (event.ctrlKey || event.metaKey) {
          if (filesSelectedSet.has(path)) filesSelectedSet.delete(path);
          else filesSelectedSet.add(path);
          filesSelected = path;
          paintFilesTree();
          return;
        }
        if (event.shiftKey) {
          const visible = [...filesTree.querySelectorAll(".chat-file:not(.is-dir)")].map((node) => node.dataset.path);
          const from = filesSelected ? visible.indexOf(filesSelected) : -1;
          const to = visible.indexOf(path);
          if (from >= 0 && to >= 0) {
            const lo = Math.min(from, to);
            const hi = Math.max(from, to);
            filesSelectedSet = new Set(visible.slice(lo, hi + 1));
          } else {
            filesSelectedSet = new Set([path]);
          }
          filesSelected = path;
          paintFilesTree();
          return;
        }
        filesSelectedSet = new Set([path]);
        openFileTab(path);
        return;
      }
      if (btn.dataset.file === "restore") {
        restoreDeletedFile(path).catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
        return;
      }
      if (btn.dataset.file === "attach") {
        attachProjectFile(path).catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
        return;
      }
      if (btn.dataset.file === "download") {
        saveUrl(fileUrl(activeWorkspaceId(), path), path.split("/").pop() || "file");
        return;
      }
      if (btn.dataset.file === "delete") {
        deleteProjectFile(path);
      }
    });
    filesTree.addEventListener("keydown", (event) => {
      const row = event.target.closest(".chat-file");
      if (!row || !filesTree.contains(row) || row.dataset.kind !== "dir") return;
      const path = row.dataset.path;
      if (!path) return;
      if (event.key === "ArrowRight" && !filesOpenFolders.has(path)) {
        event.preventDefault();
        filesFocusDir = path;
        toggleFolder(path);
      } else if (event.key === "ArrowLeft" && filesOpenFolders.has(path)) {
        event.preventDefault();
        filesFocusDir = path;
        toggleFolder(path);
      }
    });
  }
  if (filesHistoryList) {
    filesHistoryList.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-history]");
      if (!btn || !filesSelected) return;
      const row = btn.closest(".chat-history");
      const version = filesHistory.find((item) => item.id === (row && row.dataset.id));
      if (!version) return;
      if (btn.dataset.history === "open") {
        openHistoryTab(filesSelected, version);
        return;
      }
      if (btn.dataset.history === "restore") {
        restoreHistory(filesSelected, version.id);
      }
    });
  }
  if (filesChangesList) {
    filesChangesList.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-change]");
      if (!btn) return;
      if (btn.dataset.change === "keep-all") {
        keepAllChanges();
        return;
      }
      if (btn.dataset.change === "discard-run") {
        discardAgentRun();
        return;
      }
      const row = btn.closest(".chat-history");
      const path = row && row.dataset.path;
      if (btn.dataset.change === "open" && path) openChange(path);
      if (btn.dataset.change === "discard" && path) discardChange(path);
    });
  }
  if (filesChangesToggle) {
    filesChangesToggle.addEventListener("click", () => setChangesOpen(!changesOpen));
  }
  if (filesGitToggle) {
    filesGitToggle.addEventListener("click", () => setGitOpen(!gitOpen));
  }
  if (filesGitTools) {
    filesGitTools.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-git-tool]");
      if (!btn || btn.disabled) return;
      const act = btn.dataset.gitTool;
      if (act === "more") {
        openCtx(event, gitPaneMenuItems());
        return;
      }
      gitHandle(act);
    });
  }
  if (filesGitList) {
    filesGitList.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-git]");
      if (!btn) return;
      const act = btn.dataset.git;
      const row = btn.closest(".chat-history");
      const path = (row && row.dataset.path) || "";
      if (act === "toggle") return;
      gitHandle(act, path, act === "open" && gitStatus && (gitStatus.files || []).some((item) => item.path === path && item.staged && !item.unstaged));
    });
    filesGitList.addEventListener("change", (event) => {
      const box = event.target.closest("[data-git=\"toggle\"]");
      if (!box) return;
      const row = box.closest(".chat-history");
      const path = row && row.dataset.path;
      if (path) gitHandle("toggle", path);
    });
  }
  function onStageTabClick(event) {
    const item = event.target.closest("[data-tab]");
    if (!item) return;
    if (event.target.closest("[data-chat-hide]")) {
      setChatOpen(false);
      return;
    }
    if (!item.dataset.tab && !stageSplit().showLog && (stageSplit().fold || stageSplit().previewAsTab || stageSplit().hasCodeView)) {
      showChatBeside();
      return;
    }
    if (event.target.closest("[data-tab-close]")) {
      closeTab(item.dataset.tab);
      return;
    }
    if (event.altKey && item.dataset.tab) {
      openFileTab(item.dataset.tab, { host: "split" });
      return;
    }
    activateTab(item.dataset.tab);
  }

  function stageTabPathFromEvent(event) {
    const transfer = event.dataTransfer;
    if (!transfer) return null;
    if (![...transfer.types].includes(STAGE_TAB_DRAG)) return null;
    return transfer.getData(STAGE_TAB_DRAG);
  }

  function bindStageTabBar(bar) {
    if (!bar) return;
    bar.addEventListener("click", onStageTabClick);
    bar.addEventListener("dragstart", (event) => {
      const item = event.target.closest("[data-tab]");
      if (!item || !bar.contains(item)) return;
      if (event.target.closest("[data-tab-close], [data-chat-hide]")) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.setData(STAGE_TAB_DRAG, item.dataset.tab || "");
      event.dataTransfer.setData("text/plain", item.dataset.tab || "Chat");
      event.dataTransfer.effectAllowed = "move";
      item.classList.add("is-dragging");
    });
    bar.addEventListener("dragend", (event) => {
      const item = event.target.closest("[data-tab]");
      if (item) item.classList.remove("is-dragging");
      bar.classList.remove("is-drop");
      const stage = root.querySelector("#chat-stage");
      if (stage) stage.classList.remove("is-tab-drop");
    });
    bar.addEventListener("dragover", (event) => {
      if (![...(event.dataTransfer.types || [])].includes(STAGE_TAB_DRAG)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      bar.classList.add("is-drop");
    });
    bar.addEventListener("dragleave", () => bar.classList.remove("is-drop"));
    bar.addEventListener("drop", (event) => {
      const path = stageTabPathFromEvent(event);
      bar.classList.remove("is-drop");
      if (path == null) return;
      event.preventDefault();
      // Dropping back onto a tab group joins Chat and the files again.
      if (chatBeside) joinStageTabs();
    });
  }

  bindStageTabBar(tabsBar);
  bindStageTabBar(codeTabsBar);
  bindStageTabBar(chatTabsBar);

  const stageMain = root.querySelector("#chat-stage-main");
  if (stageMain) {
    stageMain.addEventListener("dragover", (event) => {
      if (![...(event.dataTransfer.types || [])].includes(STAGE_TAB_DRAG)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      stageMain.classList.add("is-tab-drop");
    });
    stageMain.addEventListener("dragleave", (event) => {
      if (event.target === stageMain) stageMain.classList.remove("is-tab-drop");
    });
    stageMain.addEventListener("drop", (event) => {
      const path = stageTabPathFromEvent(event);
      stageMain.classList.remove("is-tab-drop");
      if (path == null) return;
      if (event.target.closest("#chat-tabs, #chat-code-tabs, #chat-chat-tabs")) return;
      event.preventDefault();
      // Split only when the tab is dragged away from the tabbed group.
      if (!chatBeside) splitStageFromTab(path);
    });
  }

  if (breadcrumbEl) {
    breadcrumbEl.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-file-close]");
      if (!btn) return;
      closeTab(btn.dataset.fileClose || activeTab);
    });
  }
  if (editorSplitPane) {
    editorSplitPane.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-split-close]");
      if (!btn) return;
      if (splitPath) closeTab(splitPath);
    });
  }
  if (editorPane) {
    editorPane.addEventListener("input", (event) => {
      if (!event.target.classList.contains("chat-files-edit")) return;
      const tab = activeTabRow();
      if (!tab) return;
      tab.text = event.target.value;
      queueHighlight();
      queueDrafts();
      if (window.TabbyLsp) window.TabbyLsp.didChange(tab.path, tab.text);
      if (editorFindBar && !editorFindBar.hidden) runEditorFind(editorFindQuery, false);
      const next = tab.text !== tab.original;
      if (next === tab.dirty) return;
      tab.dirty = next;
      tab.note = "";
      paintEditorHead();
      paintTabs();
    });
    // A textarea's scroll event does not bubble, so catch it on the way down.
    editorPane.addEventListener("scroll", (event) => {
      if (event.target.classList && event.target.classList.contains("chat-files-edit")) {
        syncEditorScroll();
      }
    }, true);
    editorPane.addEventListener("keydown", (event) => {
      if (!event.target.classList.contains("chat-files-edit")) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveTab();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.code === "Space") {
        event.preventDefault();
        if (window.TabbyLsp) window.TabbyLsp.complete();
        return;
      }
      // Tab indents code instead of leaving the box; Shift+Tab still moves focus out.
      if (
        event.key === "Tab" &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        const box = event.target;
        const at = box.selectionStart;
        box.setRangeText("  ", at, box.selectionEnd, "end");
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    editorPane.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-edit]");
      if (!btn) return;
      const tab = activeTabRow();
      if (btn.dataset.edit === "save") saveTab();
      if (btn.dataset.edit === "revert") revertTab();
      if (btn.dataset.edit === "compare" && tab) {
        openChange(isHistoryTab(tab) ? tab.filePath : tab.path);
        return;
      }
      if (btn.dataset.edit === "restore" && isHistoryTab(tab)) {
        restoreHistory(tab.filePath, tab.revId);
        return;
      }
      if (btn.dataset.edit === "download" && tab) {
        saveUrl(fileUrl(activeWorkspaceId(), tab.path), tab.path.split("/").pop() || "file");
      }
      if (btn.dataset.edit === "retry-editor") remountEditor();
      if (btn.dataset.edit === "md-preview" && tab) showMarkdownPreview(tab);
      if (btn.dataset.edit === "close" && tab) {
        closeTab(tab.path);
        return;
      }
      if (btn.dataset.edit === "split") toggleSplitEditor();
      if (btn.dataset.edit === "crop" && tab) beginCrop(tab);
      if (btn.dataset.edit === "crop-cancel" && tab) cancelCrop(tab);
      if (btn.dataset.edit === "crop-apply" && tab) applyCrop(tab);
      if (btn.dataset.edit === "punch" && tab) beginPunch(tab);
      if (btn.dataset.edit === "punch-cancel" && tab) cancelPunch(tab);
      if (btn.dataset.edit === "punch-apply" && tab) applyPunch(tab);
      if (btn.dataset.edit === "punch-contiguous" && tab) togglePunchContiguous(tab);
      if (btn.dataset.edit === "resize" && tab) beginResize(tab);
      if (btn.dataset.edit === "resize-cancel" && tab) cancelResize(tab);
      if (btn.dataset.edit === "resize-apply" && tab) applyResize(tab);
      if (btn.dataset.edit === "resize-lock" && tab) toggleResizeLock(tab);
    });
    editorPane.addEventListener("input", (event) => {
      const tab = activeTabRow();
      if (!tab) return;
      const slider = event.target.closest("[data-punch-tolerance]");
      if (slider) {
        setPunchTolerance(tab, slider.value);
        return;
      }
      if (event.target.closest("[data-resize-w]")) setResizeWidth(tab, event.target.value);
      if (event.target.closest("[data-resize-h]")) setResizeHeight(tab, event.target.value);
    });
  }
  if (filesSiteBtn) {
    filesSiteBtn.addEventListener("click", () => openSite());
  }
  if (filesPreviewBtn) {
    filesPreviewBtn.addEventListener("click", () => {
      if (previewOpen) {
        hidePreview();
        return;
      }
      const tab = activeTabRow();
      if (tab && /\.md$/i.test(tab.path || "") && showMarkdownPreview(tab)) return;
      showPreview();
    });
  }
  if (filesFilterEl) {
    filesFilterEl.addEventListener("input", () => {
      filesFilter = filesFilterEl.value;
      paintFilesTree();
    });
  }
  if (projectFindInput) {
    projectFindInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        if (event.shiftKey) cycleProjectFind(-1);
        else if (projectFindHits.length && projectFindInput.value) cycleProjectFind(1);
        else runProjectFind();
      }
    });
  }
  if (projectFindCount) {
    projectFindCount.addEventListener("click", () => cycleProjectFind(1));
  }
  const projectFindGo = root.querySelector("#project-find-go");
  const projectReplaceOne = root.querySelector("#project-replace-one");
  const projectReplaceAll = root.querySelector("#project-replace-all");
  const projectFindClose = root.querySelector("#project-find-close");
  if (projectFindGo) projectFindGo.addEventListener("click", () => runProjectFind());
  if (projectReplaceOne) projectReplaceOne.addEventListener("click", () => runProjectReplace(false));
  if (projectReplaceAll) projectReplaceAll.addEventListener("click", () => runProjectReplace(true));
  if (projectFindClose) projectFindClose.addEventListener("click", () => closeProjectFind());
  if (termNewBtn) termNewBtn.addEventListener("click", () => addTermSlot());
  if (termTabsEl) {
    termTabsEl.addEventListener("click", (event) => {
      const closeBtn = event.target.closest("[data-term-close]");
      if (closeBtn) {
        closeTermSlot(closeBtn.dataset.termClose);
        return;
      }
      const btn = event.target.closest("[data-term-slot]");
      if (btn) switchTermSlot(btn.dataset.termSlot);
    });
    termTabsEl.addEventListener("auxclick", (event) => {
      if (event.button !== 1) return;
      const item = event.target.closest("[data-term-slot]");
      if (!item) return;
      event.preventDefault();
      closeTermSlot(item.dataset.termSlot);
    });
  }
  if (folderNewBtn) folderNewBtn.addEventListener("click", () => promptNewFolder());
  if (previewTabBtn) {
    previewTabBtn.addEventListener("click", () => {
      if (isPreviewTab(activeTabRow())) dockPreview();
      else activateTab(PREVIEW_TAB);
    });
  }
  if (previewNewBtn) previewNewBtn.addEventListener("click", () => newBlankBrowserTab());
  if (previewBackBtn) previewBackBtn.addEventListener("click", () => postToActivePreview("back"));
  if (previewForwardBtn) previewForwardBtn.addEventListener("click", () => postToActivePreview("forward"));
  if (previewReloadBtn) previewReloadBtn.addEventListener("click", () => reloadPreviewIfNeeded());
  if (previewCloseBtn) previewCloseBtn.addEventListener("click", () => hidePreview());
  if (previewTabsEl) {
    previewTabsEl.addEventListener("click", (event) => {
      const item = event.target.closest("[data-btab]");
      if (!item) return;
      if (event.target.closest("[data-btab-close]")) {
        closeBrowserTab(item.dataset.btab);
        return;
      }
      activateBrowserTab(item.dataset.btab);
    });
    previewTabsEl.addEventListener("auxclick", (event) => {
      if (event.button !== 1) return;
      const item = event.target.closest("[data-btab]");
      if (!item) return;
      event.preventDefault();
      closeBrowserTab(item.dataset.btab);
    });
  }
  if (previewUrlInput) {
    previewUrlInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      goPreviewAddress(previewUrlInput.value);
    });
  }
  if (filesTermBtn) {
    filesTermBtn.addEventListener("click", () => toggleTerm());
  }
  if (termCloseBtn) termCloseBtn.addEventListener("click", () => closeTerm());
  if (editorFindInput) {
    editorFindInput.addEventListener("input", () => runEditorFind(editorFindInput.value));
    editorFindInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        if (event.shiftKey) revealEditorFindHit(editorFindIndex - 1);
        else revealEditorFindHit(editorFindIndex + 1);
      }
    });
  }
  if (editorFindPrevBtn) editorFindPrevBtn.addEventListener("click", () => revealEditorFindHit(editorFindIndex - 1));
  if (editorFindNextBtn) editorFindNextBtn.addEventListener("click", () => revealEditorFindHit(editorFindIndex + 1));
  if (editorFindCloseBtn) editorFindCloseBtn.addEventListener("click", () => closeEditorFind());
  if (filesToggleBtn) {
    filesToggleBtn.addEventListener("click", () => setFilesOpen(!filesOpen));
  }
  if (chatLogToggle) {
    chatLogToggle.addEventListener("click", () => {
      if (stageSplit().showLog) setChatOpen(false);
      else showChatBeside();
    });
  }
  if (chatLogHide) {
    chatLogHide.addEventListener("click", () => setChatOpen(false));
  }
  if (filesCloseBtn) {
    filesCloseBtn.addEventListener("click", () => setFilesOpen(false));
  }
  // Activity bar panel switching
  if (activityBar) {
    activityBar.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-activity]");
      if (!btn) return;
      setActivityPanel(btn.dataset.activity);
    });
  }
  if (codeSearchInput) {
    codeSearchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        runActivitySearch();
      }
    });
  }
  if (codeSearchGoBtn) {
    codeSearchGoBtn.addEventListener("click", () => runActivitySearch());
  }
  if (codeSearchResults) {
    codeSearchResults.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-search-path]");
      if (!btn) return;
      const path = btn.dataset.searchPath;
      const line = btn.dataset.searchLine ? Number(btn.dataset.searchLine) : undefined;
      if (path) openFileTab(path, line ? { line: line } : undefined);
    });
  }
  // Crossing the breakpoint flips the pane between a column and a bottom sheet,
  // so pick the sensible default for the new shape.
  narrowChat.addEventListener("change", (event) => {
    setFilesOpen(event.matches ? false : readFilesOpen());
    paintToolbar();
  });
  if (filesNewBtn) {
    filesNewBtn.addEventListener("click", () => {
      createUserFile().catch((err) => {
        addBubble("assistant", `Error: ${err.message}`);
      });
    });
  }
  if (filesUploadBtn) {
    filesUploadBtn.addEventListener("click", () => {
      const open = Boolean(filesUploadMenu && filesUploadMenu.hidden);
      hideMoreMenu();
      hideFilesMoreMenu();
      hideAttachMenu();
      if (!filesUploadMenu) {
        pickLocalFiles({}).catch((err) => addBubble("assistant", `Error: ${err.message}`));
        return;
      }
      filesUploadMenu.hidden = !open;
      filesUploadBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }
  if (filesUploadMenu) {
    filesUploadMenu.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-upload]");
      if (!btn) return;
      hideUploadMenu();
      if (btn.dataset.upload === "gallery") {
        pickAndUploadGallery().catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
        return;
      }
      pickLocalFiles({ folder: btn.dataset.upload === "folder" }).catch((err) => {
        addBubble("assistant", `Error: ${err.message}`);
      });
    });
  }
  if (filesMoreBtn && filesMoreMenu) {
    filesMoreBtn.addEventListener("click", () => {
      const open = filesMoreMenu.hidden;
      hideMoreMenu();
      hideAttachMenu();
      hideUploadMenu();
      filesMoreMenu.hidden = !open;
      filesMoreBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    filesMoreMenu.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-files-more]");
      if (!btn) return;
      hideFilesMoreMenu();
      const act = btn.dataset.filesMore;
      if (act === "refresh") refreshFiles();
      if (act === "zip") downloadZip();
      if (act === "clone") cloneGitRepo();
      if (act === "clear") clearProjectFiles();
    });
  }
  if (filesHistoryToggle) {
    filesHistoryToggle.addEventListener("click", () => setHistoryOpen(!historyOpen));
  }
  if (filesPane) {
    filesPane.addEventListener("dragover", (event) => {
      if (treeHasDrag(event)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        filesPane.classList.add("is-drop");
        markTreeDrop(event);
        return;
      }
      if (Array.from(event.dataTransfer.types || []).includes("Files")) {
        event.preventDefault();
        filesPane.classList.add("is-drop");
      }
    });
    filesPane.addEventListener("dragleave", (event) => {
      if (event.relatedTarget && filesPane.contains(event.relatedTarget)) return;
      filesPane.classList.remove("is-drop");
      if (filesTree) filesTree.querySelectorAll(".chat-file.is-drop-target").forEach((node) => {
        node.classList.remove("is-drop-target");
      });
    });
    filesPane.addEventListener("drop", (event) => {
      event.preventDefault();
      filesPane.classList.remove("is-drop");
      if (filesTree) filesTree.querySelectorAll(".chat-file.is-drop-target").forEach((node) => {
        node.classList.remove("is-drop-target");
      });
      const dragged = treeDragPayload(event);
      if (dragged) {
        moveProjectItem(dragged.path, dragged.kind, dropDirFor(event)).catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
        return;
      }
      const files = event.dataTransfer && event.dataTransfer.files;
      if ((!event.dataTransfer || !event.dataTransfer.items || !event.dataTransfer.items.length) && (!files || !files.length)) return;
      const row = event.target.closest(".chat-file");
      const dir = row && row.dataset.kind === "dir" ? row.dataset.path : "";
      itemsFromDataTransfer(event.dataTransfer).then((picked) => {
        if (!picked.length) return;
        return uploadLocalFiles(picked, { attach: false, open: picked.length === 1, dir });
      }).catch((err) => {
        addBubble("assistant", `Error: ${err.message}`);
      });
    });
  }
  if (findInput) {
    findInput.addEventListener("input", () => runFind(findInput.value));
    findInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        if (event.shiftKey) revealFindHit(findIndex - 1);
        else revealFindHit(findIndex + 1);
      }
    });
  }
  if (findPrevBtn) findPrevBtn.addEventListener("click", () => revealFindHit(findIndex - 1));
  if (findNextBtn) findNextBtn.addEventListener("click", () => revealFindHit(findIndex + 1));
  if (findCloseBtn) findCloseBtn.addEventListener("click", () => closeFind());
  emptyEl.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-suggest]");
    if (!btn || modelLoading) return;
    input.value = btn.dataset.suggest || "";
    rememberCompose();
    resizeInput();
    form.requestSubmit();
  });
  root.querySelector("#chat-edit-cancel").addEventListener("click", cancelEdit);
  attachBtn.addEventListener("click", () => {
    toggleAttachMenu();
  });
  if (attachMenu) {
    attachMenu.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-attach]");
      if (!btn) return;
      hideAttachMenu();
      if (btn.dataset.attach === "image") {
        if (fileInput) fileInput.click();
        return;
      }
      if (btn.dataset.attach === "gallery") {
        pickAndAttachGallery().catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
        return;
      }
      if (btn.dataset.attach === "context") {
        pickLocalFiles({ context: true }).catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
        return;
      }
      if (btn.dataset.attach === "upload") {
        pickLocalFiles({ attach: true }).catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
        return;
      }
      if (btn.dataset.attach === "upload-folder") {
        pickLocalFiles({ attach: true, folder: true }).catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
        return;
      }
      if (btn.dataset.attach === "upload-gallery") {
        pickAndUploadGallery({ attach: true }).catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
        return;
      }
      if (btn.dataset.attach === "file" && btn.dataset.path) {
        attachProjectFile(btn.dataset.path).catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        });
      }
    });
  }
  if (attachList) {
    attachList.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-detach]");
      if (!btn) return;
      detachPending(btn.dataset.detach);
      input.focus();
    });
  }
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    setPendingImageFromFile(file).catch((err) => {
      addBubble("assistant", `Error: ${err.message}`);
    });
  });
  function bindUploadInput(input) {
    if (!input) return;
    input.addEventListener("change", () => {
      const files = input.files;
      const attach = uploadWantsAttach;
      const context = uploadWantsContext;
      const dir = uploadTargetDir;
      uploadWantsAttach = false;
      uploadWantsContext = false;
      uploadTargetDir = "";
      const work = context
        ? attachLocalContextFiles(files)
        : uploadLocalFiles(files, { attach, open: !attach && files && files.length === 1, dir });
      work
        .catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        })
        .finally(() => {
          input.value = "";
        });
    });
  }
  bindUploadInput(uploadInput);
  bindUploadInput(uploadDirInput);
  if (contextInput) {
    contextInput.addEventListener("change", () => {
      const files = contextInput.files;
      attachLocalContextFiles(files)
        .catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
        })
        .finally(() => {
          contextInput.value = "";
        });
    });
  }
  input.addEventListener("paste", (event) => {
    const items = event.clipboardData && event.clipboardData.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (!files.length) return;
    if (files.length === 1 && /^image\//.test(files[0].type || "")) {
      event.preventDefault();
      setPendingImageFromFile(files[0]).catch((err) => {
        addBubble("assistant", `Error: ${err.message}`);
      });
      return;
    }
    event.preventDefault();
    attachLocalContextFiles(files).catch((err) => {
      addBubble("assistant", `Error: ${err.message}`);
    });
  });
  form.addEventListener("dragover", (event) => {
    if (Array.from(event.dataTransfer.types || []).includes("Files")) {
      event.preventDefault();
      form.classList.add("is-drop");
    }
  });
  form.addEventListener("dragleave", () => form.classList.remove("is-drop"));
  form.addEventListener("drop", (event) => {
    event.preventDefault();
    form.classList.remove("is-drop");
    const files = event.dataTransfer && event.dataTransfer.files;
    if ((!event.dataTransfer || !event.dataTransfer.items || !event.dataTransfer.items.length) && (!files || !files.length)) return;
    if (activeMode() === "code") {
      itemsFromDataTransfer(event.dataTransfer).then((picked) => {
        if (!picked.length) return;
        return uploadLocalFiles(picked, { attach: true, open: picked.length === 1 });
      }).catch((err) => {
        addBubble("assistant", `Error: ${err.message}`);
      });
      return;
    }
    itemsFromDataTransfer(event.dataTransfer).then((picked) => {
      if (!picked.length) return;
      const first = picked[0].file ? picked[0] : { file: picked[0], rel: picked[0].name };
      if (picked.length === 1 && looksLikeImageFile(first.file, first.rel || first.file.name)) {
        return setPendingImageFromFile(first.file);
      }
      return attachLocalContextFiles(picked);
    }).catch((err) => {
      addBubble("assistant", `Error: ${err.message}`);
    });
  });
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (micBtn && Speech) {
    micBtn.hidden = false;
    let rec = null;
    let live = false;
    let recGen = 0;
    function paintMic() {
      micBtn.classList.toggle("is-live", live);
      micBtn.setAttribute("aria-pressed", live ? "true" : "false");
      micBtn.setAttribute("aria-label", live ? "Stop recording" : "Voice input");
      micBtn.title = live ? "Listening — click to stop" : "Voice input";
      if (micStatus) micStatus.hidden = !live;
    }
    function voiceErrorText(code, fallback) {
      if (code === "not-allowed" || code === "NotAllowedError" || code === "PermissionDeniedError") {
        return "Microphone permission was denied. Allow the mic for this site, then try again.";
      }
      if (code === "audio-capture" || code === "NotFoundError" || code === "NotReadableError") {
        return "No microphone is available.";
      }
      if (code === "network" || code === "service-not-allowed") {
        return "This browser could not reach a speech service. Google Chrome on HTTPS or localhost usually works.";
      }
      if (code === "language-not-supported") return "Voice input does not support this language.";
      if (fallback) return fallback;
      return `Voice input failed (${code || "unknown"}).`;
    }
    function haltRec() {
      if (!rec) return;
      const active = rec;
      rec = null;
      active.onresult = null;
      active.onerror = null;
      active.onend = null;
      try {
        active.abort();
      } catch {
        try {
          active.stop();
        } catch {
          /* ignore */
        }
      }
    }
    stopMic = () => {
      if (!live && !rec) return false;
      live = false;
      recGen = 0;
      haltRec();
      paintMic();
      return true;
    };
    function armRec() {
      const session = new Speech();
      const gen = recGen;
      const startedAt = Date.now();
      rec = session;
      recGen += 1;
      session.continuous = true;
      session.interimResults = true;
      session.lang = navigator.language || "en-US";
      const prefix = input.value.replace(/\s+$/, "");
      session.onresult = (ev) => {
        if (rec !== session) return;
        let spoken = "";
        for (let i = 0; i < ev.results.length; i += 1) {
          spoken += ev.results[i][0].transcript;
        }
        if (!spoken) return;
        input.value = prefix ? `${prefix} ${spoken}` : spoken;
        rememberCompose();
        resizeInput();
        paintCompose();
      };
      session.onerror = (ev) => {
        if (rec !== session) return;
        const code = ev && ev.error;
        if (code === "no-speech" || code === "aborted") return;
        live = false;
        recGen = 0;
        haltRec();
        paintMic();
        addBubble("assistant", `Error: ${voiceErrorText(code)}`);
      };
      session.onend = () => {
        if (rec === session) rec = null;
        if (!live) {
          paintMic();
          return;
        }
        if (gen === 0 && Date.now() - startedAt < 400) {
          live = false;
          recGen = 0;
          paintMic();
          addBubble("assistant", "Error: Voice input stopped immediately. Check the microphone, or try Google Chrome on HTTPS or localhost.");
          return;
        }
        try {
          armRec();
        } catch (err) {
          live = false;
          recGen = 0;
          paintMic();
          addBubble("assistant", `Error: ${voiceErrorText(err && err.name, err && err.message)}`);
        }
      };
      session.start();
    }
    micBtn.addEventListener("click", () => {
      if (live || rec) {
        stopMic();
        return;
      }
      if (input.disabled) return;
      if (!window.isSecureContext) {
        addBubble("assistant", "Error: Voice input needs HTTPS or localhost.");
        return;
      }
      live = true;
      paintMic();
      try {
        armRec();
      } catch (err) {
        live = false;
        haltRec();
        paintMic();
        addBubble("assistant", `Error: ${voiceErrorText(err && err.name, err && err.message)}`);
      }
    });
  }

  async function resumeLiveFlight() {
    let data;
    try {
      data = await TabbyUI.api("status");
    } catch {
      return;
    }
    rememberGpu(data);
    applyStackOccupancy(data);
    const queue = (data && data.stack_queue) || {};
    if (!queue.live) {
      // A reply that finished while the page was reloading is already saved
      // server-side, but the local copy still ends on the question alone.
      const done = String(queue.chat_id || "").trim() || store.activeId;
      const chat = store.chats.find((item) => item.id === done);
      if (chat && !isWorkspaceRoot(chat) && awaitsAnswer(chat)) {
        await refreshChatFromServer(done);
      }
      const resumeChat = codeTurnResumeChat();
      if (resumeChat) {
        if (store.activeId !== resumeChat.id) loadChat(resumeChat.id, true);
        runLoop("", {
          replay: true,
          continueTurn: true,
          chatId: resumeChat.id,
          agent: (resumeChat.turnActive && resumeChat.turnActive.agent) || codeAgent,
          kind: "code",
        }).catch((err) => {
          addBubble("assistant", `Error: ${err.message}`);
          persist();
        });
      }
      return;
    }
    const chatId = String(queue.chat_id || "").trim();
    if (chatId) await refreshChatFromServer(chatId);
    if (chatId) {
      const exists = store.chats.some((item) => item.id === chatId);
      const target = store.chats.find((item) => item.id === chatId);
      const mine = Boolean(queue.mine);
      const kind = String(queue.kind || "chat") === "code" ? "code" : "chat";
      const modeMatch = Boolean(target && chatMode(target) === activeMode());
      const sameWs = chatsShareWorkspace(chatId);
      // Occupancy in another mode (Chat image while Code is open) must
      // wait in place. Switching would drop the workspace and persist a wipe.
      if (exists) {
        if (store.activeId !== chatId && (sameWs || (mine && modeMatch))) {
          loadChat(chatId, true);
        }
      } else if (mine && kind === activeMode()) {
        const parent = kind === "code" ? activeWorkspaceId() : "";
        const chat = emptyChat(kind, parent);
        chat.id = chatId;
        store.chats.unshift(chat);
        store.activeId = chatId;
        messages = cloneMessages(chat.messages);
        restoreCompose(chatId);
      }
    }
    runLoop("", {
      replay: true,
      resume: true,
      prompt: queue.prompt || "",
      kind: queue.kind || "chat",
    }).catch((err) => {
      addBubble("assistant", `Error: ${err.message}`);
      persist();
    });
  }

  // ---- Mount code modules ----
  // Terminal management (code-terminal.js)
  TabbyCodeTerminal.mount({
    openTerm: openTerm,
    closeTerm: closeTerm,
    toggleTerm: toggleTerm,
    fitTerm: fitTerm,
    paintTermTabs: paintTermTabs,
    switchTermSlot: switchTermSlot,
    addTermSlot: addTermSlot,
    closeTermSlot: closeTermSlot,
    disposeTermClient: disposeTermClient,
    termFontSize: termFontSize,
    isOpen: function () { return termOpen; },
    getSlot: function () { return termSlot; },
  });

  // Preview / browser tabs (code-preview.js)
  TabbyCodePreview.mount({
    isOpen: function () { return previewOpen; },
    setOpen: function (v) { previewOpen = v; },
    getPreviewUrl: function () { return previewUrl; },
    getPreviewRoot: function () { return previewRoot; },
    PREVIEW_TAB: PREVIEW_TAB,
    previewSuffix: previewSuffix,
    activeBrowserTabRow: activeBrowserTabRow,
    restoreBrowserTabList: restoreBrowserTabList,
    paintBrowserChrome: paintBrowserChrome,
    ensureBrowserFrame: ensureBrowserFrame,
    loadBrowserTab: loadBrowserTab,
    activateBrowserTab: activateBrowserTab,
    addBrowserTab: addBrowserTab,
    closeBrowserTab: closeBrowserTab,
    newBlankBrowserTab: newBlankBrowserTab,
    clearBrowserTabs: clearBrowserTabs,
    blankPreviewFrame: blankPreviewFrame,
    postToActivePreview: postToActivePreview,
    showPreviewFromMint: showPreviewFromMint,
    paintPreviewDock: paintPreviewDock,
    dockPreview: dockPreview,
    showPreview: showPreview,
    hidePreview: hidePreview,
    reloadBrowserTab: reloadBrowserTab,
    reloadPreviewIfNeeded: reloadPreviewIfNeeded,
    ensurePreviewLoaded: ensurePreviewLoaded,
    onPreviewMessage: onPreviewMessage,
    previewHasFocus: previewHasFocus,
    goPreviewAddress: goPreviewAddress,
    openPreviewHref: openPreviewHref,
    mintPreview: mintPreview,
    mintPreviewUrl: mintPreviewUrl,
    capturePreviewScreenshot: capturePreviewScreenshot,
    executeScreenshotPreview: executeScreenshotPreview,
    showMarkdownPreview: showMarkdownPreview,
    openSite: openSite,
    ensurePreviewTab: ensurePreviewTab,
    previewPagePath: previewPagePath,
    setPreviewRootFromHref: setPreviewRootFromHref,
    pathFromPreviewHref: pathFromPreviewHref,
    hrefFromPreviewPath: hrefFromPreviewPath,
    browserTabNeedsLoad: browserTabNeedsLoad,
    ensurePreviewForScreenshot: ensurePreviewForScreenshot,
    requestPreviewScreenshot: requestPreviewScreenshot,
    waitPreviewReady: waitPreviewReady,
    browserAddressValue: browserAddressValue,
    browserTabLabel: browserTabLabel,
    safePreviewHref: safePreviewHref,
    looksLikeUrl: looksLikeUrl,
    getBrowserTabs: function () { return browserTabs; },
    getActiveBrowserTab: function () { return activeBrowserTab; },
  });

  // File tree / git pane (code-files.js)
  TabbyCodeFiles.mount({
    buildFilesTree: buildFilesTree,
    paintFilesTree: paintFilesTree,
    syncTreeFolders: syncTreeFolders,
    revealSelectedIfNeeded: revealSelectedIfNeeded,
    toggleFolder: toggleFolder,
    expandAllFolders: expandAllFolders,
    collapseAllFolders: collapseAllFolders,
    resetFilesTreeState: resetFilesTreeState,
    paintGitPane: paintGitPane,
    paintGitToolbar: paintGitToolbar,
    paintGitList: paintGitList,
    refreshGit: refreshGit,
    refreshGitSoon: refreshGitSoon,
    gitHandle: gitHandle,
    gitCommit: gitCommit,
    cloneGitRepo: cloneGitRepo,
    paintChangesPane: paintChangesPane,
    paintFilesChanges: paintFilesChanges,
    changeRows: changeRows,
    noteChange: noteChange,
    dropChange: dropChange,
    noteAgentWrite: noteAgentWrite,
    keepAllChanges: keepAllChanges,
    discardChange: discardChange,
    discardAllChanges: discardAllChanges,
    discardAgentRun: discardAgentRun,
    paintHistoryPane: paintHistoryPane,
    paintFilesHistory: paintFilesHistory,
    refreshHistory: refreshHistory,
    loadFileHistory: loadFileHistory,
    restoreHistory: restoreHistory,
    applyRestore: applyRestore,
    listingFromData: listingFromData,
    applyListing: applyListing,
    selectedRow: selectedRow,
    paintSectionCount: paintSectionCount,
    paintFilesHead: paintFilesHead,
    refreshFiles: refreshFiles,
    refreshFilesSoon: refreshFilesSoon,
    deleteProjectFile: typeof deleteProjectFile === "function" ? deleteProjectFile : undefined,
    uploadLocalFiles: uploadLocalFiles,
    downloadZip: downloadZip,
    clearProjectFiles: clearProjectFiles,
    pickLocalFiles: pickLocalFiles,
    setChangesOpen: setChangesOpen,
    setHistoryOpen: setHistoryOpen,
    setGitOpen: setGitOpen,
    paintFiles: paintFiles,
    revertCodeHistory: revertCodeHistory,
    openChange: openChange,
  });

  // Editor tab management (code-editor.js)
  TabbyCodeEditor.mount({
    findTab: findTab,
    activeTabRow: activeTabRow,
    tabLabel: tabLabel,
    isPreviewTab: isPreviewTab,
    isHistoryTab: isHistoryTab,
    isGitTab: isGitTab,
    isPreviewPath: isPreviewPath,
    selectedPathFromTab: selectedPathFromTab,
    paintTabs: paintTabs,
    activateTab: activateTab,
    paintView: paintView,
    paintTabsAndFiles: paintTabsAndFiles,
    openFileTab: openFileTab,
    closeTab: closeTab,
    closeOtherTabs: typeof closeOtherTabs === "function" ? closeOtherTabs : undefined,
    closeAllTabs: typeof closeAllTabs === "function" ? closeAllTabs : undefined,
    resetTabs: resetTabs,
    syncTabs: syncTabs,
    stashEditor: stashEditor,
    stashCurrentTabs: stashCurrentTabs,
    restoreTabsFor: restoreTabsFor,
    forgetTabs: forgetTabs,
    switchWorkspaceTabs: switchWorkspaceTabs,
    cloneTab: cloneTab,
    cloneOpenTabs: cloneOpenTabs,
    renderEditorPane: renderEditorPane,
    paintEditorHead: paintEditorHead,
    tabView: tabView,
    mountMonaco: mountMonaco,
    onMonacoChange: onMonacoChange,
    remountEditor: remountEditor,
    ensureTabLoaded: ensureTabLoaded,
    toggleSplitEditor: toggleSplitEditor,
    mountSplitEditor: mountSplitEditor,
    editorFocusHost: editorFocusHost,
    openEditorFind: openEditorFind,
    closeEditorFind: closeEditorFind,
    runEditorFind: runEditorFind,
    saveTab: saveTab,
    revertTab: revertTab,
    revertTabAt: revertTabAt,
    collectDrafts: collectDrafts,
    queueDrafts: queueDrafts,
    flushDrafts: flushDrafts,
    loadDrafts: loadDrafts,
    openHistoryTab: openHistoryTab,
    openGitDiff: openGitDiff,
    fileUrl: fileUrl,
    fileSuffix: fileSuffix,
    fileDir: fileDir,
    fileBase: fileBase,
    beginCrop: typeof beginCrop === "function" ? beginCrop : undefined,
    beginCropPath: typeof beginCropPath === "function" ? beginCropPath : undefined,
    beginResize: typeof beginResize === "function" ? beginResize : undefined,
    beginResizePath: typeof beginResizePath === "function" ? beginResizePath : undefined,
    applyFenceToFile: applyFenceToFile,
    insertFenceAtCursor: insertFenceAtCursor,
    openJumpPalette: openJumpPalette,
    openProjectFind: openProjectFind,
    closeProjectFind: closeProjectFind,
    tabsAreDirty: tabsAreDirty,
    anyDirtyTabs: anyDirtyTabs,
    confirmDropEdits: confirmDropEdits,
    showMarkdownPreview: typeof showMarkdownPreview === "function" ? showMarkdownPreview : undefined,
    paintHighlight: typeof paintHighlight === "function" ? paintHighlight : undefined,
    isImageTab: typeof isImageTab === "function" ? isImageTab : undefined,
  });
  // ---- End module mounts ----

  window.addEventListener("beforeunload", warnDirtyUnload);
  window.addEventListener("message", onPreviewMessage);
  document.addEventListener("pointerdown", onPointerDownAway);
  document.addEventListener("keydown", onGlobalKey);
  document.addEventListener("keydown", onCodeShortcut, true);
  /* Show skeleton bubbles while the chat store loads from the server. */
  if (log) {
    for (let si = 0; si < 3; si++) {
      const sk = document.createElement("div");
      sk.className = "skeleton-bubble" + (si % 2 === 0 ? "" : " is-right");
      sk.setAttribute("aria-hidden", "true");
      log.appendChild(sk);
    }
  }

  async function loadStore() {
    wipeClientUiStorage();
    let incoming = null;
    let fetched = false;
    const epoch = window.TABBY_UI_EPOCH || "";
    const acceptServerStore = (raw) => {
      if (!raw || typeof raw !== "object") return null;
      // Cached GET /chats from the previous machine at this LAN URL.
      if (epoch && raw.epoch !== epoch) return null;
      return raw;
    };
    try {
      incoming = acceptServerStore(await TabbyUI.api("chats"));
      if (!incoming && epoch) {
        incoming = acceptServerStore(await TabbyUI.api("chats", { cache: "reload" }));
      }
      fetched = Boolean(incoming);
    } catch {
      incoming = null;
    }
    // Never copy browser leftovers onto the server. A fresh ISO at the same
    // LAN URL used to re-import the previous machine's chats from localStorage
    // or a cached GET /chats, then write them back.
    store = normalizeStore(incoming);
    messages = cloneMessages(store.chats.find((chat) => chat.id === store.activeId).messages);
    persistReady = fetched;
    wipeClientUiStorage();
    restoreCompose(store.activeId);
    loadPendingReview();
    renderLog();
    paintToolbar();
    renderSidebar();
    paintActiveContext();
    paintCompose();
    paintChangesSummary();
    resizeInput();
    refreshFiles();
    startGatePoll();
    await resumeLiveFlight();
    sessionRestoring = false;
    paintCompose();
  }
  window.addEventListener("tabby-gpu-status", onGpuStatus);
  window.addEventListener("tabby-gallery-use", consumeGalleryUse);

  /* ---- TabbyStore subscriptions ---- */
  const storeUnsubs = [];
  if (window.TabbyStore) {
    storeUnsubs.push(TabbyStore.subscribe("gpu", (cur) => {
      if (!cur) return;
      if (loadingBar) loadingBar.hidden = !cur.switching;
      paintComfyHint();
      paintCodeWriteHint();
      paintSafeModeChrome();
    }));
    storeUnsubs.push(TabbyStore.subscribe("flight", (cur) => {
      const here = Boolean(cur && cur.inFlight && cur.chatId && store.activeId === cur.chatId);
      const away = Boolean(cur && cur.inFlight && !here);
      if (flightAwayBar) flightAwayBar.hidden = modelLoading || !away;
    }));
    storeUnsubs.push(TabbyStore.subscribe("page", (cur) => {
      if (!cur) return;
      if (cur.current === "chat") {
        startGatePoll();
      } else {
        stopGatePoll();
      }
    }));
  }

  loadStore();
  consumeGalleryUse();
  window.tabbyContinueInNewChat = continueInNewChat;
  window.tabbyOpenWorkspaceFile = (path, line, column) => {
    openFileTab(path, { line, column });
  };
  return {
    pause() {
      rememberCompose();
      stopMic();
      stopGatePoll();
      hideHistoryMenu();
      hideMoreMenu();
      setSidebarOpen(false);
    },
    resume() {
      startGatePoll();
      refreshFiles();
      consumeGalleryUse();
    },
    destroy() {
      stopMic();
      abortSession("stop");
      stopGatePoll();
      stopLoadingClock();
      stopRunClock();
      hideStackQueue();
      if (filesRefreshTimer) clearTimeout(filesRefreshTimer);
      if (highlightFrame) cancelAnimationFrame(highlightFrame);
      if (pinLogRaf) cancelAnimationFrame(pinLogRaf);
      if (logSizeObs) logSizeObs.disconnect();
      persist();
      rememberCompose();
      hideHistoryMenu();
      hideMoreMenu();
      storeUnsubs.forEach((fn) => fn());
      document.removeEventListener("pointerdown", onPointerDownAway);
      document.removeEventListener("keydown", onGlobalKey);
      document.removeEventListener("keydown", onCodeShortcut, true);
      window.removeEventListener("tabby-gpu-status", onGpuStatus);
      window.removeEventListener("tabby-gallery-use", consumeGalleryUse);
      window.removeEventListener("beforeunload", warnDirtyUnload);
    },
  };
}

window.mountChat = mountChat;
// tabbyChatComposeAction and tabbyLooksLikeChatNotImage are now globals
// from chat-core.js (window.TabbyChatCore).
