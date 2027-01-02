"""UI console chat stop / queue / steer. Keep in sync with ui/static/chat.js."""

from __future__ import annotations

import json
import unittest
import re
from pathlib import Path

CHAT_JS = Path(__file__).resolve().parents[1] / "ui" / "static" / "chat.js"
CHAT_CSS = Path(__file__).resolve().parents[1] / "ui" / "static" / "styles.css"


def clean_reply_model(name: str) -> str:
    text = " ".join(str(name or "").split())
    if not text or text.lower() == "gpt-4o":
        return ""
    text = re.sub(r"\s*\(vision off on [^)]+\)\s*$", "", text, flags=re.I).strip()
    slash = text.find("/")
    if 0 < slash <= 32 and not re.search(r"\s", text[:slash]):
        text = text[slash + 1 :].strip()
    return text[:80]


def abort_keeps_going(
    user_abort: bool,
    assembled: str = "",
    held_job_id: str = "",
    recovered: str = "",
) -> bool:
    if user_abort:
        return False
    blob = f"{assembled or ''}\n{recovered or ''}"
    if re.search(
        r"here's the (picture|audio|video|clip)|here are the \d+ (pictures|audio clips|videos)|/v1/images/generated-",
        blob,
        flags=re.I,
    ):
        return True
    if " ".join(str(assembled or "").split()).strip():
        return True
    return bool(held_job_id)


def compose_action(in_flight: bool, typed: str, queued: str) -> tuple[str, bool]:
    text = (typed or "").strip()
    has_queue = bool((queued or "").strip())
    if not in_flight:
        return "send", False
    if text:
        return "queue", has_queue
    return "stop", has_queue


class ChatComposeActionTests(unittest.TestCase):
    def test_idle_send_never_steers(self):
        self.assertEqual(compose_action(False, "hello", ""), ("send", False))
        self.assertEqual(compose_action(False, "", "later"), ("send", False))

    def test_in_flight_empty_input_is_stop(self):
        self.assertEqual(compose_action(True, "", ""), ("stop", False))
        self.assertEqual(compose_action(True, "  ", "queued"), ("stop", True))

    def test_in_flight_typed_text_queues(self):
        self.assertEqual(compose_action(True, "more detail", ""), ("queue", False))
        self.assertEqual(compose_action(True, "instead", "old"), ("queue", True))


class ChatJsStopQueueSteerTests(unittest.TestCase):
    def setUp(self):
        self.src = CHAT_JS.read_text(encoding="utf-8")

    def test_code_image_reply_shows_the_picture_and_reloads_preview(self):
        utils = Path(__file__).resolve().parents[1] / "ui" / "static" / "utils.js"
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn("md-image-link-thumb", utils.read_text(encoding="utf-8"))
        self.assertIn(".md-image-link-thumb", css)
        self.assertIn("function retargetCodeImageLinks(", self.src)
        self.assertIn("IMAGE_SUFFIXES.has(suffix)", self.src)
        self.assertIn("function preferRasterDest(", self.src)

    def test_terminal_retries_when_xterm_is_not_global(self):
        start = self.src.index("function connectTerm(")
        window = self.src[start : start + 900]
        self.assertNotIn("xterm.js is missing.", window)
        self.assertIn("TabbyCodeTerminal.ensureXterm()", window)
        self.assertIn("Terminal failed to load.", window)

    def test_switching_terminal_tabs_keeps_live_sessions(self):
        switch = self.src.split("function switchTermSlot(")[1].split("function addTermSlot(")[0]
        self.assertIn("termClientLive(termClients[next])", switch)
        self.assertIn("showTermSlot(next)", switch)
        self.assertNotIn("disposeTermClient()", switch)
        open_term = self.src.split("function openTerm(")[1].split("function toggleTerm(")[0]
        self.assertIn("termClientLive(client)", open_term)
        self.assertNotIn("disposeTermClient()", open_term)
        connect = self.src.split("function connectTerm(")[1].split("function openTerm(")[0]
        self.assertIn("termClients[id]", self.src)
        self.assertIn("shell?slot=", connect)
        self.assertIn("client.term.open(client.host)", connect)

    def test_closing_last_terminal_closes_the_pane(self):
        close_slot = self.src.split("function closeTermSlot(")[1].split("function termTheme(")[0]
        self.assertIn("if (!termSlots.length)", close_slot)
        self.assertIn("closeTerm()", close_slot)
        self.assertNotIn("addTermSlot()", close_slot)
        self.assertNotIn("openTerm()", close_slot)
        close_term = self.src.split("function closeTerm(")[1].split("function closeTermSlot(")[0]
        self.assertIn("termPane.hidden = true", close_term)
        self.assertIn("disposeTermClient()", close_term)
        self.assertNotIn("openTerm()", close_term)
        self.assertNotIn("connectTerm(", close_term)
        paint = self.src.split("function paintTermTabs(")[1].split("function switchTermSlot(")[0]
        self.assertIn("dataset.termClose", paint)
        self.assertIn("closeTermSlot(closeBtn.dataset.termClose)", self.src)
        connect = self.src.split("function connectTerm(")[1].split("function openTerm(")[0]
        self.assertIn('payload.type === "exit"', connect)
        self.assertIn("closeTermSlot(slot)", connect)

    def test_terminal_tab_runtime_keeps_sessions_and_closes_last(self):
        node = __import__("shutil").which("node")
        if not node:
            self.skipTest("node is not installed")
        script = r"""
const fs = require("fs");
const src = fs.readFileSync(process.argv[1], "utf8");
function grab(name, nextName) {
  const start = src.indexOf("  function " + name + "(");
  const end = src.indexOf("  function " + nextName + "(", start + 1);
  if (start < 0 || end < 0) throw new Error("missing " + name);
  return src.slice(start, end);
}
const sandbox = {
  termSlots: [{ id: "1", label: "1" }, { id: "2", label: "2" }],
  termSlot: "1",
  termOpen: true,
  termWanted: true,
  termGen: 0,
  termClients: Object.create(null),
  disposed: [],
  connected: [],
  paneHidden: false,
  termPane: null,
  filesTermBtn: { classList: { remove() {}, add() {} } },
  termNote: { textContent: "" },
};
sandbox.termPane = {
  set hidden(v) { sandbox.paneHidden = v; },
  get hidden() { return sandbox.paneHidden; },
};
const code = `
let termSlots = sandbox.termSlots;
let termSlot = sandbox.termSlot;
let termOpen = sandbox.termOpen;
let termWanted = sandbox.termWanted;
let termGen = sandbox.termGen;
const termClients = sandbox.termClients;
const termPane = sandbox.termPane;
const filesTermBtn = sandbox.filesTermBtn;
const termNote = sandbox.termNote;
function paintTermTabs() {}
function disposeTermClient(slotId) {
  sandbox.disposed.push(slotId || "*");
  if (!slotId) {
    Object.keys(termClients).forEach((id) => delete termClients[id]);
  } else {
    delete termClients[slotId];
  }
  return Promise.resolve();
}
function termClientLive(client) {
  return Boolean(client && client.term && client.socket && client.socket.readyState === 1);
}
function showTermSlot(id) { sandbox.termSlot = id; }
function fitTerm() {}
function activeWorkspaceId() { return "chat"; }
function connectTerm(chatId, gen, retries, slot) {
  sandbox.connected.push(String(slot || termSlot));
  termClients[String(slot || termSlot)] = { term: { id: "new", focus() {} }, socket: { readyState: 1 } };
}
function setTermH() {}
function openTerm() {
  termOpen = true;
  sandbox.termOpen = true;
  sandbox.paneHidden = false;
  connectTerm("chat", null, 0, termSlot);
}
` + grab("closeTerm", "closeTermSlot") + grab("closeTermSlot", "termTheme")
  + grab("switchTermSlot", "addTermSlot") + grab("addTermSlot", "collectEditorFindHits") + `
sandbox.termClients["1"] = { term: { id: "keep-1", focus() {} }, socket: { readyState: 1 } };
sandbox.termClients["2"] = { term: { id: "keep-2", focus() {} }, socket: { readyState: 1 } };
termClients["1"] = sandbox.termClients["1"];
termClients["2"] = sandbox.termClients["2"];
switchTermSlot("2");
if (sandbox.disposed.length) throw new Error("switch disposed a live session");
if (sandbox.connected.length) throw new Error("switch reconnected a live session");
if (termClients["1"].term.id !== "keep-1" || termClients["2"].term.id !== "keep-2") {
  throw new Error("switch lost a live session");
}
switchTermSlot("1");
if (termClients["1"].term.id !== "keep-1") throw new Error("returning to tab 1 restarted it");
closeTermSlot("1");
if (!termOpen || sandbox.paneHidden) throw new Error("closing one of two terminals closed the pane");
if (!termClients["2"] || termClients["2"].term.id !== "keep-2") {
  throw new Error("closing tab 1 dropped the remaining session");
}
closeTermSlot("2");
if (termOpen || !sandbox.paneHidden) throw new Error("closing the last terminal left the pane open");
if (sandbox.connected.length) throw new Error("closing the last terminal reopened a session");
process.stdout.write(JSON.stringify({ ok: true, paneHidden: sandbox.paneHidden, termOpen }));
`;
require("vm").runInNewContext(code, { sandbox, require, process, console });
"""
        proc = __import__("subprocess").run(
            [node, "-e", script, str(CHAT_JS)],
            check=False,
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr or proc.stdout)
        payload = json.loads(proc.stdout)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["paneHidden"])
        self.assertFalse(payload["termOpen"])

    def test_loading_editor_keeps_monaco_mount_host(self):
        start = self.src.index("if (!window.TabbyMonaco)")
        end = self.src.index("Loading editor", start)
        window = self.src[start:end]
        self.assertIn('class="code-monaco"', window)
        self.assertIn("is-monaco", window)
        self.assertNotIn("chat-editor-body is-loading", window)

    def test_json_file_args_are_stringified_before_write(self):
        self.assertIn("function coerceFileTextArgs(args)", self.src)
        self.assertIn("function fileTextFromArg(value)", self.src)
        norm = self.src.split("function normalizeToolCalls(")[1].split(
            "async function executeWorkspaceTool("
        )[0]
        self.assertIn("coerceFileTextArgs(args)", norm)

    def test_compose_helper_matches_python_matrix(self):
        self.assertIn("function tabbyChatComposeAction(inFlight, typed, queued)", self.src)
        self.assertIn('mode: "send"', self.src)
        self.assertIn('mode: "queue"', self.src)
        self.assertIn('mode: "stop"', self.src)
        self.assertIn("showSteer", self.src)

    def test_running_status_stays_on_the_composer(self):
        self.assertIn('id="chat-run"', self.src)
        self.assertIn('id="chat-run-label"', self.src)
        self.assertIn("function paintRunStatus()", self.src)
        self.assertIn("function stopRunClock()", self.src)
        start = self.src.index("function paintRunStatus()")
        window = self.src[start : start + 900]
        self.assertIn("flightIsHere()", window)
        self.assertIn("!modelLoading", window)
        self.assertIn("!stackWaiting", window)
        self.assertIn("statusText()", window)
        destroy = self.src.index("destroy() {")
        self.assertIn("stopRunClock()", self.src[destroy : destroy + 500])
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".chat-run[hidden]", css)
        self.assertIn(".chat-run .think-icon", css)

    def test_chat_waits_out_api_restart_then_resends(self):
        core = Path(__file__).resolve().parents[1] / "ui" / "static" / "chat-core.js"
        self.assertIn("function tabbyLooksLikeRestart(err, status)", core.read_text(encoding="utf-8"))
        self.assertIn("async function pauseForRestart(working, activity, note)", self.src)
        self.assertIn("async function retryAfterRestart()", self.src)
        self.assertIn("The API is restarting. This chat will continue when it is ready.", self.src)
        self.assertIn("The API is back. Sending again.", self.src)
        self.assertIn("streamResume = Boolean(sendAgent)", self.src)
        self.assertIn(
            "if (!stopKind && toolRounds < MAX_AGENT_ROUNDS && !allInspectSkipped)",
            self.src,
        )
        self.assertNotIn(
            "if (!stopKind && !streamResume && toolRounds < MAX_AGENT_ROUNDS && !allInspectSkipped)",
            self.src,
        )
        self.assertIn("The API is back. Continuing from the last saved step.", self.src)
        self.assertIn("if (data && data.down)", self.src)
        self.assertNotIn("Restarting. Chat is paused until the API is ready.", self.src)

    def test_workspace_write_retries_a_dropped_fetch(self):
        self.assertIn("function tabbyNetworkErrorMessage(err)", self.src)
        self.assertIn("Lost the connection to the API. Retry the message.", self.src)
        self.assertIn("Lost the connection. Retrying the write.", self.src)
        self.assertIn("const maxTries = 6", self.src)
        tool_src = self.src.split("async function executeWorkspaceTool(")[1].split(
            "function normalizeToolChange("
        )[0]
        self.assertIn("tabbyIsNetworkDrop(err)", tool_src)
        self.assertIn("tabbyLooksLikeRestart(err)", tool_src)
        self.assertIn("typeof onRetry === \"function\"", tool_src)
        self.assertIn("thread_id: threadId || \"\"", tool_src)
        self.assertNotIn("throw new Error", tool_src)

    def test_drops_persist_media_echo_in_store(self):
        self.assertIn("function generatedMediaNames(text)", self.src)
        self.assertIn("function dropDuplicateMediaReplies(list)", self.src)
        self.assertIn("dropDuplicateMediaReplies(cloneMessages(item.messages))", self.src)
        self.assertIn("tabby-image-job:", self.src)

    def test_send_button_becomes_stop_during_session(self):
        self.assertIn('label: "Stop"', self.src)
        self.assertIn("abortSession(\"stop\")", self.src)
        self.assertIn("classList.toggle(\"is-stop\"", self.src)
        self.assertIn("chat-stop-icon", self.src)

    def test_abort_controller_cancels_fetch(self):
        self.assertIn("new AbortController()", self.src)
        self.assertIn("signal: abortController.signal", self.src)
        self.assertIn('err.name === "AbortError"', self.src)
        self.assertNotRegex(self.src, r"if \(inFlight\) return;")

    def test_live_thought_formats_fences_without_rebuilding_trace(self):
        self.assertIn("function paintThoughtSoon()", self.src)
        self.assertIn("function paintLiveReason(block)", self.src)
        self.assertIn('block.classList.add("is-live")', self.src)
        self.assertIn("block.innerHTML = TabbyUI.renderMarkdown(raw);", self.src)
        self.assertIn("function pinMarkdownCode(root)", self.src)
        self.assertIn("pinMarkdownCode(block);", self.src)
        css_src = CHAT_CSS.read_text(encoding="utf-8")
        self.assertRegex(css_src, r"\.md-code pre \{[^}]*white-space: pre-wrap")
        self.assertRegex(css_src, r"\.md-code pre \{[^}]*overflow-wrap: anywhere")
        self.assertNotIn("max-height: min(28rem, 55vh)", css_src)
        self.assertNotIn("max-height: 280px", css_src)
        self.assertNotIn("if (block.textContent !== reasoningText) block.textContent = reasoningText;", self.src)
        self.assertIn("function thoughtStepsSignature()", self.src)
        self.assertIn("function ensureLiveReasonBlock()", self.src)
        self.assertIn("if (live && thought.childElementCount && sig === thoughtStepSig)", self.src)
        self.assertIn("function freezeLiveReason()", self.src)
        self.assertIn("function appendReasonBlock(live)", self.src)
        self.assertIn("thought.appendChild(block);", self.src)
        self.assertNotIn("thought.insertBefore(block, thought.firstChild);", self.src)
        self.assertIn("freezeLiveReason();", self.src)
        self.assertIn('steps.push({ type: "thought", content: reasoningText });', self.src)
        paint = self.src.split("function paintThought()")[1].split("function addStatusNote(")[0]
        self.assertLess(paint.find("steps.forEach("), paint.find("appendReasonBlock(live)"))
        add_step = self.src.split("addStep(step, origin)")[1].split("setReasoning(text)")[0]
        self.assertIn("freezeLiveReason();", add_step)
        self.assertLess(add_step.find("if (step.type === \"demote\")"), add_step.rfind("freezeLiveReason();"))
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".think-reason.is-live", css)
        self.assertIn("contain: paint", css)
        self.assertIn(".think-body > *", css)

    def test_reply_model_name_does_not_flip_during_stream(self):
        self.assertIn("if (modelName && !(opts && opts.replace)) return;", self.src)
        self.assertIn("working.setModel(named, { replace: true })", self.src)
        poll = self.src.split("function startStatusPoll")[1].split("function sleep(")[0]
        self.assertIn('kind === "switch" || kind === "restart"', poll)
        self.assertIn("text.replace(/\\s*\\(vision off on [^)]+\\)\\s*$/i", self.src)
        self.assertEqual(
            clean_reply_model(
                "turboderp/Qwen3.8-27B-exl3 SC_3.00bpw_H4_V4 (vision off on RTX 4070 Ti 12 GB)"
            ),
            "Qwen3.8-27B-exl3 SC_3.00bpw_H4_V4",
        )
        self.assertEqual(
            clean_reply_model("Qwen3.8-27B-exl3-SC_3.00bpw_H4_V4"),
            "Qwen3.8-27B-exl3-SC_3.00bpw_H4_V4",
        )
        self.assertEqual(clean_reply_model("gpt-4o"), "")

    def test_typed_text_during_session_is_queued(self):
        self.assertIn("function queueFollowup(", self.src)
        self.assertIn("if (inFlight)", self.src)
        self.assertIn("queueFollowup(text)", self.src)
        self.assertIn('label: "Queue"', self.src)
        self.assertIn("id=\"chat-queue\"", self.src)

    def test_compose_draft_survives_reload(self):
        self.assertIn("tabby-chat-compose", self.src)
        self.assertIn("function rememberCompose(", self.src)
        self.assertIn("function restoreCompose(", self.src)
        self.assertIn("rememberCompose()", self.src.split('input.addEventListener("input"')[1].split("input.addEventListener")[0])
        self.assertIn("rememberCompose(store.activeId)", self.src.split("function loadChat")[1].split("async function deleteChat")[0])
        self.assertIn("restoreCompose(id)", self.src.split("function loadChat")[1].split("async function deleteChat")[0])
        load_store = self.src.split("async function loadStore()")[1].split(
            'window.addEventListener("tabby-gpu-status"'
        )[0]
        self.assertIn("restoreCompose(store.activeId)", load_store)
        self.assertIn("sessionStorage.setItem(COMPOSE_STORE_KEY", self.src)
        wipe_at = self.src.index("function wipeClientUiStorage(")
        self.assertGreater(self.src.index("tabby-chat-compose"), wipe_at)

    def test_finished_media_abort_flushes_queued_followup(self):
        self.assertIn("function tabbyChatAbortKeepsGoing(", self.src)
        self.assertIn("if (stopKind === \"stop\") userAbort = true", self.src)
        self.assertIn("!tabbyChatAbortKeepsGoing(", self.src)
        self.assertIn("if (!userAbort && queuedTextFor(flightChatId))", self.src)
        self.assertIn("tabby-chat-queue", self.src)
        self.assertTrue(
            abort_keeps_going(False, "Here's the picture.\n![](/v1/images/generated-1.png)")
        )
        self.assertTrue(abort_keeps_going(False, "", "job-1"))
        self.assertFalse(abort_keeps_going(True, "Here's the picture."))
        self.assertFalse(abort_keeps_going(False, "", ""))

    def test_gguf_base_model_gets_a_composer_hint(self):
        self.assertIn('id="chat-gguf-base-hint"', self.src)
        self.assertIn("function paintGgufBaseHint()", self.src)
        self.assertIn("base (completion) model", self.src)
        self.assertIn("switch to qwen", self.src)
        self.assertIn("gguf_base", self.src)

    def test_code_write_hint_for_models_without_file_tools(self):
        self.assertIn('id="chat-code-write-hint"', self.src)
        self.assertIn("function paintCodeWriteHint()", self.src)
        self.assertIn("cannot write Code files", self.src)
        self.assertIn("codeWriteBlockKind", self.src)
        self.assertIn("writes_files", self.src)

    def test_queued_message_can_steer(self):
        self.assertIn("id=\"chat-steer\"", self.src)
        self.assertIn("abortSession(\"steer\")", self.src)
        self.assertIn('if (stopKind === "steer")', self.src)
        self.assertIn("showSteer: hasQueue", self.src)

    def test_empty_stop_does_not_keep_working_bubble(self):
        self.assertIn("working.discard()", self.src)
        self.assertIn("function abortSession(kind)", self.src)
        self.assertIn("conversation_id: flightChatId || store.activeId", self.src)

    def test_split_save_and_preview_opener(self):
        self.assertIn("function editorTabForHost(hostHint, pathHint)", self.src)
        self.assertIn("function stashEditor(hostHint, pathHint)", self.src)
        self.assertIn("saveTab(host, path)", self.src)
        self.assertIn("tab.opener = null", self.src)
        self.assertIn("function applyListing(data, chatId)", self.src)
        self.assertIn("store.activeId = viewing", self.src)

    def test_screenshot_preview_tool_runs_in_the_console(self):
        self.assertIn("function isScreenshotToolCall(call)", self.src)
        self.assertIn("async function executeScreenshotPreview(args)", self.src)
        self.assertIn("function capturePreviewScreenshot(", self.src)
        self.assertIn("kind: \"screenshot\"", self.src)
        self.assertIn("isScreenshotToolCall(call)", self.src)
        self.assertIn("agent-step-shot", self.src)
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".agent-step-shot", css)
        outbound = self.src.split("function outboundTool(item)")[1].split(
            "function outboundMessages()"
        )[0]
        self.assertIn("image_url", outbound)
        self.assertIn("item.imageData", outbound)

    def test_search_chats_sends_the_current_thread_id(self):
        self.assertIn(
            "async function executeWorkspaceTool(chatId, name, args, agent, userText, historyRun, onRetry, threadId)",
            self.src,
        )
        tool_src = self.src.split("async function executeWorkspaceTool(")[1].split(
            "function normalizeToolChange("
        )[0]
        self.assertIn("thread_id: threadId || \"\"", tool_src)
        self.assertIn("chatId", self.src.split("ran = await executeWorkspaceTool(")[1].split("} catch (err)")[0])

    def test_finished_reply_keeps_elapsed_time(self):
        self.assertIn("item.elapsed_s = elapsedSec", self.src)
        self.assertIn("item.status_label = statusLabel", self.src)
        self.assertNotIn("Replied in ${elapsed}", self.src)
        self.assertIn("timeEl.textContent = seconds != null ? TabbyUI.formatDuration(seconds) : \"\"", self.src)

    def test_model_wait_unlocks_when_gpu_is_serving(self):
        self.assertIn("TabbyUI.gpuSwitchPaused", self.src)
        self.assertNotIn("if (data.units && data.units.comfyui) return true", self.src)
        ready = self.src.split("function modelLooksReady")[1].split("async function waitForModelReady")[0]
        self.assertIn("data.llama_up", ready)
        self.assertIn("data.loaded", ready)
        after = self.src.split("await syncModelGate();")[1].split("next = takeQueue")[0]
        self.assertNotIn("!data.tabby_model", after)
        self.assertIn("statusIsBusy(data)", after)
        utils = Path(__file__).resolve().parents[1] / "ui" / "static" / "utils.js"
        utils_src = utils.read_text(encoding="utf-8")
        self.assertIn("const loaded = this.gpuIsServing(data);", utils_src)

    def test_coding_job_status_is_not_picture_planning(self):
        self.assertIn('if (phase === "writing_code" || phase === "coding") return "Writing the page"', self.src)
        self.assertNotIn('if (phase === "writing_code" || phase === "coding") return "Planning the picture"', self.src)

    def test_mode_toggle_opens_a_separate_conversation(self):
        self.assertIn("function chatForMode(mode)", self.src)
        self.assertIn("function setChatMode(mode)", self.src)
        self.assertNotIn("chat.mode = next", self.src)
        self.assertIn("chatMode(chat) === mode", self.src)
        self.assertIn("lastByMode", self.src)

    def test_chat_width_centers_transcript_with_composer(self):
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn('id="chat-width"', self.src)
        self.assertIn("function setChatWide(next)", self.src)
        self.assertIn("chatWide", self.src)
        self.assertIn(".chat-shell.is-chat-focus .chat-stage-main > .chat-log-wrap", css)
        self.assertIn("max-width: var(--chat-focus-max);", css)
        self.assertIn("--chat-focus-max: 92rem;", css)
        self.assertIn(".chat-shell.is-chat-focus.is-chat-wide .chat-compose-body", css)
        self.assertNotIn("max-width: min(760px, 92%);", css)
        self.assertRegex(css, r"\.chat-turn \{[^}]*width: 100%")
        self.assertRegex(css, r"\.chat-turn \.bubble\.assistant \{[^}]*width: 100%")

    def test_sidebar_row_actions_overlay_the_cell(self):
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".chat-nav-tools {", css)
        self.assertIn(".chat-file-tools {", css)
        self.assertIn("position: absolute", css)
        self.assertIn(".chat-nav:hover .chat-nav-tools", css)
        self.assertIn(".chat-nav:focus-within .chat-nav-tools", css)
        self.assertRegex(css, r"\.chat-nav-tools \{[^}]*opacity: 0")
        self.assertNotRegex(css, r"\.chat-nav \{[^}]*grid-template-columns: 18px minmax\(0, 1fr\) auto")
        self.assertNotRegex(css, r"\.chat-file \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto auto auto auto")
        self.assertIn('class="chat-file-tools"', self.src)

    def test_dirty_tabs_are_stashed_per_chat(self):
        self.assertIn("let tabsByChat", self.src)
        self.assertIn("function stashCurrentTabs()", self.src)
        self.assertIn("function switchWorkspaceTabs(chatId)", self.src)
        self.assertIn("function warnDirtyUnload(event)", self.src)
        self.assertIn("anyDirtyTabs()", self.src)

    def test_optimizing_status_refreshes_files(self):
        self.assertIn("function refreshFilesSoon(", self.src)
        self.assertIn("if (chatsShareWorkspace(chatId)) refreshFilesSoon()", self.src)
        self.assertIn("working.addStep(event.step, \"stream\")", self.src)

    def test_files_overflow_and_history_collapse(self):
        self.assertIn('id="chat-files-more"', self.src)
        self.assertIn('data-files-more="refresh"', self.src)
        self.assertIn('id="chat-files-history-toggle"', self.src)
        self.assertIn("function setHistoryOpen(open)", self.src)
        self.assertIn("function setChangesOpen(open)", self.src)
        self.assertIn("persistLayout()", self.src)
        self.assertIn("chat-files-twist", self.src)
        self.assertIn("function changeMenuItems(", self.src)
        self.assertIn("function discardChange(", self.src)
        self.assertIn("function discardAllChanges(", self.src)
        self.assertIn('label: "Discard Changes"', self.src)
        self.assertIn('label: "Discard All Changes"', self.src)
        self.assertIn("filesChangesList.contains(changeRow)", self.src)
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".chat-files-history.is-collapsed", css)
        self.assertIn(".chat-files-twist", css)
        self.assertIn(".chat-files.is-drop", css)

    def test_find_in_chat_bar(self):
        self.assertIn('id="chat-find"', self.src)
        self.assertIn("function openFind(seed)", self.src)
        self.assertIn("function jumpSidebarSearch()", self.src)
        self.assertIn("function paintFindHits()", self.src)

    def test_stack_occupancy_banner_and_chip(self):
        self.assertIn('id="chat-waiting-mark"', self.src)
        self.assertIn('function applyStackOccupancy(data, working, kind)', self.src)
        self.assertNotIn("function showIdleOccupancy(hint)", self.src)
        self.assertIn("queued && !ownChat", self.src)
        self.assertIn("function tabbyOccupancyHintIsOwnRun(hint)", self.src)
        self.assertIn("opts.occupancy", self.src)
        self.assertIn("function summaryFromCodeSteps(steps)", self.src)
        self.assertIn("function compactToolTitle(step)", self.src)
        self.assertIn("function lastPendingToolIndex(steps, incoming)", self.src)
        self.assertIn("function stepIsVisible(step)", self.src)
        self.assertIn("Wrote ${unique[0]}.", self.src)
        self.assertIn("mtime === (Number(tab.mtime) || 0)", self.src)
        utils = Path(__file__).resolve().parents[1] / "ui" / "static" / "utils.js"
        app = Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js"
        status = Path(__file__).resolve().parents[1] / "ui" / "static" / "status.js"
        utils_src = utils.read_text(encoding="utf-8")
        app_src = app.read_text(encoding="utf-8")
        status_src = status.read_text(encoding="utf-8")
        self.assertIn("IN USE · ${kindLabel}", utils_src)
        self.assertIn("function gpuSwitchPaused(data)", utils_src)
        self.assertIn("if (gpuIsServing(data)) return false", utils_src)
        self.assertIn("WAITING · ${name}", utils_src)
        self.assertIn("gpu_waiting", utils_src)
        self.assertIn("You are in a queue", utils_src)
        self.assertIn("stack_queue.busy || data.stack_queue.queued", app_src)
        self.assertIn('occupied && !switchLocked && current !== name ? "Wait"', app_src)
        self.assertIn("function occupancyLabel(data)", status_src)
        self.assertIn('if (queue.queued) return queue.hint || "You are in a queue"', status_src)
        self.assertIn('if (queue.mine) return queue.hint || "Your session is running"', status_src)
        self.assertIn('if (queue.busy) return "In use"', status_src)
        self.assertIn('fact("Stack"', status_src)
        self.assertIn("already_running", status_src)
        self.assertIn("/already running/i.test(result.message", status_src)
        self.assertIn("waitUntilReady({ requireDown: true, watchUpdate: true })", status_src)
        self.assertIn("waitUntilReady({ requireDown: false, watchUpdate: true })", status_src)
        self.assertIn("offerGitRestart", status_src)
        self.assertIn("needs_restart", status_src)
        self.assertIn("The API was not restarted.", status_src)
        self.assertIn("progress-meter", utils_src)
        self.assertIn("startUpdateLog", status_src)
        self.assertIn("Waiting for the first log lines", utils_src)
        self.assertIn("Still working", utils_src)
        self.assertIn('class="progress-idle"', utils_src)
        self.assertIn("function setProgress(", utils_src)
        self.assertIn("get updatePrompt()", utils_src)
        self.assertIn("data.prompt", utils_src)
        self.assertIn("==>\\s*\\[(\\d+)%\\]", utils_src)
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".progress-meter", css)
        self.assertIn(".progress-spin", css)
        self.assertIn(".progress-log-hint", css)
        self.assertIn(".progress-idle", css)
        self.assertIn(".progress-status", css)

    def test_tree_drag_and_editor_find(self):
        self.assertIn('application/x-tabby-path', self.src)
        self.assertIn("function moveProjectItem(", self.src)
        self.assertIn('id="editor-find"', self.src)
        self.assertIn("function openEditorFind()", self.src)
        self.assertIn("function flushDrafts(", self.src)
        self.assertIn('id="chat-preview"', self.src)
        self.assertIn("function showPreview(", self.src)
        self.assertIn("function isPreviewTab(", self.src)
        mint = self.src.split("function showPreviewFromMint")[1].split("async function openSite")[0]
        self.assertIn("activateTab(PREVIEW_TAB)", mint)
        self.assertIn('id="chat-preview-tab"', self.src)
        self.assertIn("function dockPreview()", self.src)
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".chat-preview.is-tab", css)
        self.assertIn('id="chat-term"', self.src)
        self.assertIn("function openTerm()", self.src)
        self.assertIn("window.TabbyLsp", self.src)

    def test_code_mode_workspaces_nest_chats(self):
        self.assertIn("function workspaceId(", self.src)
        self.assertIn("function chatParentId(", self.src)
        self.assertIn("function startNestedChat(", self.src)
        self.assertIn("function listedWorkspaceRows(", self.src)
        self.assertIn("function workspaceActivity(", self.src)
        rows = self.src.split("function listedWorkspaceRows")[1].split("function navRowMeta")[0]
        self.assertIn("return (b.createdAt || 0) - (a.createdAt || 0)", rows)
        self.assertNotIn("return (b.updatedAt || 0) - (a.updatedAt || 0)", rows)
        self.assertNotIn("workspaceActivity(", rows)
        self.assertIn("function backfillCreatedAt(", self.src)
        self.assertIn("if (Number(chat.createdAt) > 0) return", self.src)
        self.assertNotIn("root.updatedAt = now", self.src)
        self.assertNotIn("if (root) root.updatedAt", self.src.split("function touchActive")[1].split("function paintToolbar")[0])
        self.assertIn("function workspaceDisplayTitle(", self.src)
        self.assertIn("function listedWorkspaceKids(", self.src)
        self.assertIn("function lastWorkspaceThread(", self.src)
        self.assertIn("lastWorkspaceThread(parent", self.src.split("function chatIsKept")[1].split("function listedChats")[0])
        self.assertNotIn("hasUserTurn(chat) || chat.pinned || chat.id === store.activeId", self.src.split("function listedWorkspaceKids")[1].split("function listedWorkspaceRows")[0])
        self.assertNotIn("return false;", self.src.split("function workspaceExpanded")[1].split("function workspaceDisplayTitle")[0])
        self.assertIn("function chatsShareWorkspace(", self.src)
        self.assertIn("function openWorkspaceNav(", self.src)
        self.assertIn("function preferredCodeChat(", self.src)
        self.assertIn('emptyChat("code", root.id)', self.src)
        self.assertIn("startNestedChat(id)", self.src)
        self.assertIn("hideHistoryMenu();", self.src)
        self.assertIn("function fallbackCodeChat(", self.src)
        self.assertIn("fallbackCodeChat(parentId)", self.src)
        self.assertNotIn("renderHistoryMenu();", self.src.split("async function deleteChat")[1].split("function startNestedChat")[0])
        self.assertNotIn("addCodeWorkspace()", self.src.split("async function deleteChat")[1].split("function startNestedChat")[0])
        self.assertIn("await dropWorkspace(id)", self.src.split("async function deleteChat")[1].split("function startNestedChat")[0])
        self.assertIn("function revertCodeHistory(", self.src)
        self.assertIn("function laterWorkspaceChats(", self.src)
        self.assertIn("function historySpecFromMessages(", self.src)
        self.assertIn("prev && prev.created && prev.run && prev.run === run", self.src)
        self.assertIn("Workspace files will revert to before this chat.", self.src.split("async function deleteChat")[1].split("function startNestedChat")[0])
        self.assertIn("revertCodeHistory(spec, workspaceId(chat))", self.src.split("async function deleteChat")[1].split("function startNestedChat")[0])
        self.assertIn("laterWorkspaceChats(chat)", self.src.split("async function deleteChat")[1].split("function startNestedChat")[0])
        delete_turn = self.src.split("async function deleteTurn")[1].split("function splitStartIndex")[0]
        self.assertIn("revertCodeHistory(spec)", delete_turn)
        self.assertIn("messages.splice(idx)", delete_turn)
        self.assertIn("every reply after it", delete_turn)
        self.assertIn("if (item.historyRun)", self.src)
        self.assertIn("userItem.historyRun = historyRun", self.src)
        self.assertIn("await Promise.all(", self.src.split("async function clearHistory")[1].split("function hideHistoryMenu")[0])
        self.assertNotIn("function mergeChatStores", self.src)
        self.assertIn("function wipeClientUiStorage(", self.src)
        self.assertNotIn("function readLegacyStore(", self.src)
        self.assertNotIn("readLegacyStore()", self.src)
        self.assertIn('id="chat-tabs"', self.src)
        self.assertIn("chat-editor-col", self.src)
        self.assertIn("Boolean(tab) && !previewAsTab", self.src)
        self.assertIn("New workspace", self.src)
        self.assertIn("New chat in this workspace", self.src)
        self.assertIn('data-nav="thread"', self.src)
        self.assertIn('data-nav="twist"', self.src)
        self.assertIn("kidCount > 0", self.src)
        self.assertIn('label: "Expand"', self.src)
        self.assertIn('label: "Collapse"', self.src)
        self.assertIn("chat-nav-group", self.src)
        self.assertIn("root ? openWorkspaceNav(id) : loadChat(id)", self.src)
        self.assertIn("isWorkspaceRoot(target)", self.src)
        self.assertIn("function pinTarget(", self.src)
        self.assertIn("kind !== \"child\"", self.src.split("function navRowTools")[1].split("function navRowHtml")[0])
        self.assertIn("kind !== \"child\" && item.pinned", self.src)
        self.assertNotIn("function workspacePinTarget(", self.src)
        self.assertNotIn("function workspaceShowsKids(", self.src)
        self.assertNotIn("function ensureNestedChat(", self.src)
        self.assertNotIn("function refreshCodeChats(", self.src)
        self.assertNotIn("function noteChatFiles(", self.src)
        self.assertNotIn("function toolbarNamedChat(", self.src)
        self.assertIn("body.chat_id = workspaceId(targetChat) || activeWorkspaceId()", self.src)
        self.assertIn("parentId", self.src)
        self.assertIn("isWorkspaceRoot(item)", self.src)
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".chat-nav.is-child", css)
        self.assertIn(".chat-nav.is-workspace", css)
        self.assertIn(".chat-shell.is-code .chat-nav-group", css)
        self.assertIn(".chat-shell.is-code .chat-nav-list", css)
        self.assertIn(".chat-nav.is-current:not(.is-active)", css)
        self.assertIn(".chat-nav-tools", css)

    def test_context_usage_ring(self):
        utils = Path(__file__).resolve().parents[1] / "ui" / "static" / "utils.js"
        html = Path(__file__).resolve().parents[1] / "ui" / "static" / "index.html"
        app = Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js"
        css = CHAT_CSS.read_text(encoding="utf-8")
        utils_src = utils.read_text(encoding="utf-8")
        html_src = html.read_text(encoding="utf-8")
        app_src = app.read_text(encoding="utf-8")
        self.assertIn('id="context-chip"', html_src)
        self.assertIn("paintContextUsage(", utils_src)
        self.assertIn("if (json.usage) onEvent({ usage: json.usage })", self.src)
        self.assertIn("if (json.timings) onEvent({ timings: json.timings })", self.src)
        self.assertIn("if (json.prompt_progress) onEvent({ prompt_progress: json.prompt_progress })", self.src)
        self.assertIn("tabby-context-usage:", self.src)
        self.assertIn("function applyUsage(", self.src)
        self.assertIn("function paintActiveContext(", self.src)
        self.assertIn("function cloneUsage(", self.src)
        self.assertIn("function beginLiveContext(", self.src)
        self.assertIn("function takeStreamUsage(", self.src)
        self.assertIn("function settleLiveContext(", self.src)
        self.assertIn("function noteLiveStreamText(", self.src)
        self.assertIn("beginLiveContext(chatId)", self.src)
        self.assertIn("takeStreamUsage(event.usage, chatId)", self.src)
        self.assertIn("noteLiveStreamText(event.content)", self.src)
        self.assertIn("settleLiveContext(chatId)", self.src)
        self.assertIn(".context-usage-widget", css)
        self.assertIn(".progress-arc", css)
        self.assertIn("closeContextMenu()", app_src)
        self.assertIn("openContextMenu()", app_src)

    def test_code_agent_ask_plan_uses_thread(self):
        self.assertIn('data-agent="agent"', self.src)
        self.assertIn('data-agent="ask"', self.src)
        self.assertIn('data-agent="plan"', self.src)
        self.assertIn("Implement the approved plan above. Do not wait for more confirmation.", self.src)
        self.assertIn("function isBuildPromptText(text)", self.src)
        self.assertIn("function lastUnbuiltPlanIndex()", self.src)
        self.assertIn("function canBuildPlan(idx)", self.src)
        self.assertIn("<approved_plan>", self.src)
        self.assertIn("function buildApprovedPlan(", self.src)
        self.assertIn("opts.agent = replayAgent", self.src)
        self.assertIn("normalizeAgent((opts && opts.agent) || codeAgent)", self.src)
        self.assertIn("activityFromPrompt(outboundText, sendAgent)", self.src)
        activity = self.src.split("function activityFromPrompt")[1].split(
            "function visibleAnswerText"
        )[0]
        self.assertIn("promptWantsFileWork(raw)", activity)
        self.assertIn("String(agent || \"\").trim()", activity)
        self.assertIn("function jobForThisTurn(job)", self.src)
        poll = self.src.split("function startStatusPoll")[1].split(
            "function startStackWaitClock"
        )[0]
        self.assertIn("jobForThisTurn(data && data.job)", poll)
        self.assertIn("AGENT_EMPTY_NUDGE", self.src)
        self.assertIn("AGENT_CLAIM_NUDGE", self.src)
        self.assertIn("AGENT_WORK_NUDGE", self.src)
        self.assertIn("AGENT_NO_EDIT_REPLY", self.src)
        self.assertIn("MAX_AGENT_EMPTY_NUDGES = 2", self.src)
        self.assertIn("function looksLikeEditClaim(text)", self.src)
        self.assertIn("function userItemWantsEdits(", self.src)
        self.assertIn("needsClaimNudge", self.src)
        self.assertIn("needsWorkNudge", self.src)
        self.assertIn("mutatedPaths.delete(written)", self.src)
        self.assertIn("roundMutateFailed", self.src)
        self.assertIn("function lastRealUserItemFor(", self.src)
        self.assertIn("assembled = AGENT_NO_EDIT_REPLY", self.src)
        self.assertNotIn("Do not generate images unless they asked.", self.src)
        self.assertIn("agentEmptyNudges", self.src)
        self.assertIn("AGENT_DONE_NUDGE", self.src)
        self.assertIn("function mergeToolCallDeltas(existing, incoming)", self.src)
        self.assertIn("toolCalls = mergeToolCallDeltas(toolCalls, event.tool_calls)", self.src)
        self.assertIn("function cleanedToolCalls(", self.src)
        self.assertIn("function isCompleteJsonValue(", self.src)
        self.assertIn("out.tool_calls = cleanedToolCalls(item.tool_calls)", self.src)
        self.assertIn("assistantItem.tool_calls = cleanedToolCalls(toolCalls)", self.src)
        self.assertIn("function shouldSkipInspectTool(", self.src)
        self.assertIn("out.content = \"\"", self.src.split("function outboundAssistant")[1].split("function outboundTool")[0])
        self.assertIn("heldJobId", self.src)
        self.assertIn("pollImageHoldReply", self.src)
        self.assertIn("imageHoldEmpty", self.src)
        self.assertIn('promptAgent === "ask" || promptAgent === "plan"', self.src)
        self.assertIn("function readonlyModeHint(agent, text)", self.src)
        self.assertIn("function attachModeHint(host, idx)", self.src)
        self.assertIn("chat-mode-hint-now", self.src)
        self.assertIn("now.dataset.agent", self.src)
        self.assertIn("chat-mode-hint-pill", self.src)
        self.assertIn("btn.dataset.modeHint = target", self.src)
        self.assertIn('note: "Preparing the GPU."', self.src)
        self.assertIn("function tabbyImageRenderLabel(text)", self.src)
        self.assertIn("function tabbyImageDestClass(title, index)", self.src)
        self.assertIn('row.className = tabbyImageDestClass(title, index)', self.src)
        dest_fn = self.src.split("function tabbyImageDestClass")[1].split("function tabbyImageProgressNote")[0]
        self.assertIn('return "is-done"', dest_fn)
        self.assertIn("Reloading the coding model", dest_fn)
        self.assertIn("function beginImageHold(", self.src)
        self.assertIn("think-image-progress", self.src)
        self.assertIn("imageHoldActive", self.src)
        self.assertIn("if (working.beginImageHold) working.beginImageHold()", self.src)
        self.assertIn("Agent edits files, Ask answers without changing them", self.src)
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".chat-agent-hint", css)
        self.assertIn(".chat-mode-hint", css)
        self.assertIn(".chat-mode-hint-now", css)
        self.assertIn(".chat-mode-hint-pill", css)
        self.assertIn(".think-image-progress", css)
        self.assertIn(".think-image-progress-dests", css)

    def test_code_agent_steps_stay_compact(self):
        utils = Path(__file__).resolve().parents[1] / "ui" / "static" / "utils.js"
        utils_src = utils.read_text(encoding="utf-8")
        self.assertIn("Point img src or CSS url", utils_src)
        self.assertIn("Write the page now", utils_src)
        self.assertIn("Do not Write PNG", utils_src)
        self.assertIn("lastPendingToolIndex(steps, row)", self.src)
        self.assertIn("compactToolTitle(step)", self.src)
        self.assertIn("writeResultIsEcho(step, path)", self.src)
        self.assertIn("if (row) thought.appendChild(row)", self.src)
        self.assertIn("draft !== lastText", self.src)

    def test_code_generate_queue_grows_as_one_list(self):
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn("function collapseGenerateQueueSteps(list)", self.src)
        self.assertIn("function thoughtDisplaySteps()", self.src)
        self.assertIn("thoughtDisplaySteps().forEach((step) => {", self.src)
        self.assertIn('kind === "generate-queue"', self.src)
        self.assertIn("already queued", self.src)
        self.assertIn("Image queue · ${dests.length} dests", self.src)
        self.assertIn("if (raw.added) change.added = String(raw.added);", self.src)
        self.assertIn("if (raw.already) change.already = String(raw.already);", self.src)
        self.assertNotIn("Added to this chat's GPU job", self.src)
        self.assertIn(".agent-step-queue .think-image-progress-dests", css)
        self.assertIn(".think-image-progress-dests li.is-already", css)

    def test_agent_diff_widget(self):
        self.assertIn("function renderAgentDiffWidget(", self.src)
        self.assertIn("agent-diff", self.src)
        self.assertIn("agent-diff-head", self.src)
        self.assertIn("agent-diff-badge", self.src)
        self.assertIn("Open in editor", self.src)
        self.assertIn("Show raw", self.src)
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn(".agent-diff", css)
        self.assertIn(".agent-diff-head", css)
        self.assertIn(".agent-diff-badge.is-created", css)
        self.assertIn(".agent-diff-badge.is-edited", css)
        self.assertIn(".agent-diff-line.is-add", css)
        self.assertIn(".agent-diff-line.is-del", css)
        self.assertIn(".agent-diff-open", css)
        self.assertIn(".agent-diff-toggle", css)
        self.assertIn(".agent-diff-raw", css)

    def test_code_git_pane(self):
        css = CHAT_CSS.read_text(encoding="utf-8")
        self.assertIn('id="chat-files-git"', self.src)
        self.assertIn('id="chat-files-git-list"', self.src)
        self.assertIn('id="chat-files-git-toggle"', self.src)
        self.assertIn("function refreshGit(", self.src)
        self.assertIn("function refreshGitSoon(", self.src)
        self.assertIn("function gitListSignature(", self.src)
        self.assertIn("if (!force && sig === gitPaintSig && filesGitList.childElementCount) {", self.src)
        self.assertIn("if (gitFocusMessage) focusGitMessage();", self.src)
        self.assertIn('await withGitBusy("refresh"', self.src)
        refresh_fn = self.src.split("async function refreshGit(")[1].split("async function gitPromptToken")[0]
        self.assertNotIn("gitBusy = true", refresh_fn)
        self.assertIn("if (!inFlight) refreshGitSoon();", self.src.split("function paintFiles(")[1].split("function isImageTab")[0])
        self.assertIn('activeMode() === "code" && codeAgent === "agent"', self.src)
        self.assertIn("function openGitDiff(", self.src)
        self.assertIn("__git__/", self.src)
        self.assertIn("Initialize repository", self.src)
        self.assertIn("This workspace has a .git folder", self.src)
        self.assertIn('gitActionBtn("refresh"', self.src)
        self.assertIn('id="chat-files-git-tools"', self.src)
        self.assertIn('gitToolButton("pull"', self.src)
        self.assertIn('gitToolButton("push"', self.src)
        self.assertIn('gitToolButton("sync"', self.src)
        self.assertIn('gitToolButton("fetch"', self.src)
        self.assertIn('gitToolButton("commit"', self.src)
        self.assertIn("function gitCommandItems(", self.src)
        self.assertIn("function gitFileMenuItems(", self.src)
        self.assertIn(': "Pull"', self.src)
        self.assertIn('label: "Fetch"', self.src)
        self.assertIn('label: "Commit"', self.src)
        self.assertIn('label: "Checkout to…"', self.src)
        self.assertIn("Ctrl+Enter to commit", self.src)
        self.assertIn("gitFileMenuItems(gitRow.dataset.path)", self.src)
        self.assertIn(".chat-git-toolbar", css)
        self.assertIn(".chat-git-tool", css)
        self.assertIn("workspace/${encodeURIComponent(chatId)}/git", self.src)
        self.assertIn("function setGitOpen(open)", self.src)
        self.assertIn(".chat-git-commit", css)
        self.assertIn("#chat-files-git:not(.is-collapsed)", css)

    def test_prefs_live_on_the_server(self):
        utils = Path(__file__).resolve().parents[1] / "ui" / "static" / "utils.js"
        html = Path(__file__).resolve().parents[1] / "ui" / "static" / "index.html"
        login = Path(__file__).resolve().parents[1] / "ui" / "static" / "login.html"
        app = Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js"
        utils_src = utils.read_text(encoding="utf-8")
        html_src = html.read_text(encoding="utf-8")
        login_src = login.read_text(encoding="utf-8")
        app_src = app.read_text(encoding="utf-8")
        self.assertIn("window.TABBY_UI_PREFS = null;", html_src)
        self.assertIn("window.TABBY_UI_EPOCH = null;", html_src)
        self.assertIn("dropPrefixed(localStorage", html_src)
        self.assertIn("dropPrefixed(localStorage)", login_src)
        self.assertIn('cache: "no-store"', utils_src)
        self.assertNotIn("localStorage", utils_src)
        self.assertNotIn("sessionStorage", utils_src)
        self.assertNotIn("localStorage.setItem", self.src)
        self.assertNotIn("localStorage.getItem", self.src)
        self.assertNotIn("sessionStorage", self.src.split("function wipeClientUiStorage")[0])
        self.assertIn('api("prefs"', utils_src)
        self.assertIn("function patchPrefs(", utils_src)
        self.assertIn("function persistLayout(", self.src)
        self.assertIn("patchPrefs({ layout })", self.src)
        self.assertIn("patchPrefs({ codeAgent })", self.src)
        self.assertIn("wipeClientUiStorage()", self.src)
        self.assertNotIn("readLegacyStore()", self.src)
        load_store = self.src.split("async function loadStore()")[1].split(
            'window.addEventListener("tabby-gpu-status"'
        )[0]
        self.assertIn("wipeClientUiStorage()", load_store)
        self.assertNotIn("imported", load_store)
        self.assertNotIn("persist()", load_store)
        self.assertIn("persistReady = fetched", load_store)
        self.assertIn("TABBY_UI_EPOCH", load_store)
        self.assertIn('cache: "reload"', load_store)
        self.assertIn("TabbyUI.flushPrefs", app_src)

    def test_missing_model_switch_confirms_and_shows_progress(self):
        utils = Path(__file__).resolve().parents[1] / "ui" / "static" / "utils.js"
        app = Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js"
        status = Path(__file__).resolve().parents[1] / "ui" / "static" / "status.js"
        utils_src = utils.read_text(encoding="utf-8")
        app_src = app.read_text(encoding="utf-8")
        status_src = status.read_text(encoding="utf-8")
        self.assertIn("function offerMissingModelDownload(", utils_src)
        self.assertIn("function followCatalogDownload(", utils_src)
        self.assertIn("function missingProfileToken(", utils_src)
        self.assertIn('kind: "catalog"', utils_src)
        self.assertIn("progressModal", utils_src)
        self.assertIn('hint === "Download"', app_src)
        self.assertIn('? "Download"', app_src)
        self.assertIn('textContent = missing ? "Download"', status_src)
        self.assertIn("offerMissingModelDownload", status_src)
        self.assertIn("maybeDownloadForSwitch", self.src)
        self.assertIn("maybeWarnBlindVision", self.src)
        self.assertIn("missingProfileToken", self.src)
        self.assertIn("Not installed — download", self.src)
        self.assertNotIn("You can watch progress on the Models page.", app_src)
        self.assertNotIn("location.hash = \"#models\"", status_src)

    def test_vision_off_image_warns_before_send(self):
        utils = Path(__file__).resolve().parents[1] / "ui" / "static" / "utils.js"
        utils_src = utils.read_text(encoding="utf-8")
        self.assertIn("function modelVisionOff(", utils_src)
        self.assertIn("function alertVisionOffImage(", utils_src)
        self.assertIn("This model cannot see pictures", utils_src)
        self.assertIn("Switch to qwen", utils_src)
        self.assertIn("Vision off — pictures are not seen", utils_src)
        self.assertIn("function maybeWarnBlindVision(", self.src)
        self.assertIn("pendingHasImage()", self.src)
        self.assertIn("startQwenSwitch()", self.src)


def merge_tool_call_deltas(existing, incoming):
    """Keep in sync with mergeToolCallDeltas in ui/static/chat.js."""
    if not isinstance(incoming, list) or not incoming:
        return list(existing or [])
    indexed = any(isinstance(item, dict) and isinstance(item.get("index"), int) for item in incoming)
    if not indexed:
        return list(incoming)
    out = []
    for item in existing or []:
        row = dict(item or {})
        row["function"] = dict(row.get("function") or {})
        out.append(row)
    for part in incoming:
        if not isinstance(part, dict):
            continue
        idx = part.get("index")
        if not isinstance(idx, int):
            idx = len(out)
        while len(out) <= idx:
            out.append({"type": "function", "function": {"name": "", "arguments": ""}})
        dest = out[idx]
        if part.get("id"):
            dest["id"] = part["id"]
        if part.get("type"):
            dest["type"] = part["type"]
        fn = part.get("function") or {}
        dest_fn = dest.setdefault("function", {})
        if fn.get("name"):
            dest_fn["name"] = fn["name"]
        args = fn.get("arguments")
        if isinstance(args, str):
            prev = str(dest_fn.get("arguments") or "")
            if not prev:
                dest_fn["arguments"] = args
            elif prev == args:
                dest_fn["arguments"] = prev
            else:
                try:
                    json.loads(prev)
                    json.loads(args)
                    dest_fn["arguments"] = args
                except (json.JSONDecodeError, TypeError, ValueError):
                    dest_fn["arguments"] = prev + args
        elif isinstance(args, dict):
            dest_fn["arguments"] = args
    return out


class StutterDisplayTests(unittest.TestCase):
    def setUp(self):
        self.src = CHAT_JS.read_text(encoding="utf-8")

    def test_thoughts_collapse_a_repeated_phrase(self):
        self.assertIn("function tabbyCollapseStutter(text)", self.src)
        self.assertIn("tabbyCollapseStutter(stepText)", self.src)
        self.assertIn("tabbyCollapseStutter(String(reasoningText || \"\"))", self.src)
        self.assertIn("tabbyCollapseStutter(reasoningText)", self.src)
        node = __import__("shutil").which("node")
        if not node:
            self.skipTest("node is not installed")
        script = (
            self.src.split("function tabbyCollapseStutter", 1)[1]
        )
        script = "function tabbyCollapseStutter" + script.split("\nfunction tabbyIsNetworkDrop", 1)[0]
        sample = "I had to had had him now. " * 40
        sample += (
            "Now I need to write styles.css and main.js in one response after the "
            "tools succeed. The hero keeps a full-bleed photograph, a gold headline, "
            "and two buttons. The garage grid filters classics, muscle, and race."
        )
        proc = __import__("subprocess").run(
            [node, "-e", script + "\nprocess.stdout.write(tabbyCollapseStutter(process.argv[1]));", sample],
            check=True,
            capture_output=True,
            text=True,
        )
        self.assertIn("garage grid", proc.stdout)
        self.assertLess(proc.stdout.count("I had to had had him now"), 10)


class MergeToolCallDeltasTests(unittest.TestCase):
    def test_llama_fragments_rebuild_a_write_call(self):
        chunks = [
            {
                "index": 0,
                "id": "call_write",
                "type": "function",
                "function": {"name": "Write", "arguments": ""},
            },
            {"index": 0, "function": {"arguments": '{"path":"styles.css","contents":'}},
            {"index": 0, "function": {"arguments": '"/* compact */\\n"}'}},
        ]
        merged = []
        for chunk in chunks:
            merged = merge_tool_call_deltas(merged, [chunk])
        self.assertEqual(merged[0]["function"]["name"], "Write")
        self.assertIn("styles.css", merged[0]["function"]["arguments"])
        self.assertIn("compact", merged[0]["function"]["arguments"])

    def test_exl_complete_list_is_kept(self):
        complete = [
            {
                "id": "call_1",
                "type": "function",
                "function": {"name": "Read", "arguments": '{"path":"index.html"}'},
            }
        ]
        self.assertEqual(merge_tool_call_deltas([], complete), complete)

    def test_duplicate_complete_snapshot_is_not_concatenated(self):
        snapshot = {
            "index": 0,
            "id": "call_write",
            "type": "function",
            "function": {
                "name": "Write",
                "arguments": '{"path":"index.html","contents":"<html>"}',
            },
        }
        merged = merge_tool_call_deltas([], [snapshot])
        merged = merge_tool_call_deltas(merged, [snapshot])
        args = merged[0]["function"]["arguments"]
        self.assertEqual(args, snapshot["function"]["arguments"])
        self.assertNotIn("}{", args)


def looks_like_edit_claim(text: str) -> bool:
    """Keep in sync with looksLikeEditClaim in ui/static/chat.js."""
    raw = " ".join(str(text or "").split()).strip()
    if not raw:
        return False
    return bool(
        re.search(r"^(?:done|fixed|updated|restored|undone)\b", raw, re.I)
        or re.search(r"\bundo complete\b", raw, re.I)
        or re.search(r"\bno further edits are needed\b", raw, re.I)
        or re.search(
            r"\bi(?:['\u2019]ve| have) (?:now )?(?:fixed|restored|removed|"
            r"updated|changed|written|edited|undone|moved|added)\b",
            raw,
            re.I,
        )
        or re.search(
            r"\bi (?:fixed|restored|removed|updated|changed|wrote|edited|"
            r"undid|moved|added)\b",
            raw,
            re.I,
        )
        or re.search(
            r"\bi(?:['\u2019]ll| will) (?:now )?(?:remove|fix|restore|undo|"
            r"change|update|edit|write|move|add|delete)\b",
            raw,
            re.I,
        )
        or re.search(
            r"\blet me (?:now )?(?:remove|fix|restore|undo|change|update|"
            r"edit|write)\b",
            raw,
            re.I,
        )
    )


class EditClaimTests(unittest.TestCase):
    def test_live_code_chat_false_completes(self):
        self.assertTrue(
            looks_like_edit_claim(
                "Done. The hamburger and cart counter now sit in the "
                "header-actions group on the far right of the header."
            )
        )
        self.assertTrue(
            looks_like_edit_claim(
                "Undo complete. I restored the original header markup "
                "so the hamburger works again. The CSS for header-actions "
                "wasn't present, so no further edits are needed."
            )
        )
        self.assertTrue(
            looks_like_edit_claim(
                'I see the issue — the brand is appearing twice '
                '("Wavelength Wavelength") because my earlier edit '
                "duplicated the <a> tag. I'll remove the duplicate brand."
            )
        )

    def test_analysis_without_a_promise_is_not_a_claim(self):
        self.assertFalse(
            looks_like_edit_claim(
                "I see the issue — the brand is appearing twice because "
                "the header has two brand links."
            )
        )
        self.assertFalse(looks_like_edit_claim(""))
        self.assertFalse(looks_like_edit_claim("The nav uses #mobile-nav."))


class ReasoningOnlyReplyTests(unittest.TestCase):
    def setUp(self):
        self.src = CHAT_JS.read_text(encoding="utf-8")

    def test_finish_shows_reasoning_before_empty_note(self):
        start = self.src.index("const answer = visibleAnswerText(finalContent);")
        window = self.src[start : start + 700]
        reasoning_at = window.index("visibleAnswerText(reasoningText)")
        empty_at = window.index("EMPTY_REPLY_NOTE")
        self.assertLess(reasoning_at, empty_at)
        self.assertIn("showAnswer(displayAnswer(reasoningText), reasoningText)", window)

    def test_reload_keeps_code_tool_replies_and_steps(self):
        render = self.src.split("function renderLog(stickToEnd)", 1)[1].split(
            "function loadChat(", 1
        )[0]
        self.assertNotIn(
            "if (Array.isArray(item.tool_calls) && item.tool_calls.length) return;",
            render,
        )
        self.assertIn("assistantRunView(messages, idx, end)", render)
        self.assertIn("function assistantRunView(list, start, end)", self.src)
        self.assertIn("function assistantHasToolCalls(item)", self.src)
        self.assertIn("if (item.role === \"tool\" || assistantHasToolCalls(item)) continue;", self.src)
        resume = self.src.split("async function resumeLiveFlight()", 1)[1].split(
            "// ---- Mount code modules ----", 1
        )[0]
        self.assertIn("if (chatId) await refreshChatFromServer(chatId);", resume)
        node = __import__("shutil").which("node")
        if not node:
            self.skipTest("node is not installed")
        helpers = (
            "function visibleAnswerText(text) { return String(text || \"\").trim(); }\n"
            "function assistantHasToolCalls"
            + self.src.split("function assistantHasToolCalls", 1)[1].split(
                "\n  function awaitsAnswer", 1
            )[0]
            + "\nfunction toolCallDisplay"
            + self.src.split("function toolCallDisplay", 1)[1].split(
                "\n  function renderLog", 1
            )[0]
        )
        script = helpers + r"""
const finished = assistantRunView([
  { role: "user", content: "build it" },
  { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "Write", arguments: "{\"path\":\"a.css\"}" } }] },
  { role: "tool", name: "Write", tool_call_id: "c1", content: "Wrote a.css" },
  { role: "assistant", content: "Done.", steps: [{ type: "tool", name: "Write", result: "Wrote a.css" }] },
], 1, 4);
const live = assistantRunView([
  { role: "assistant", content: "", reasoning: "plan", tool_calls: [{ id: "c2", function: { name: "Read", arguments: "{\"path\":\"a.css\"}" } }] },
  { role: "tool", name: "Read", tool_call_id: "c2", content: "body{}" },
  { role: "assistant", content: "", tool_calls: [{ id: "c3", function: { name: "Write", arguments: "{\"path\":\"b.css\"}" } }] },
], 0, 3);
process.stdout.write(JSON.stringify({
  finishedSteps: (finished.extra.steps || []).map((step) => step.name || step.type),
  finishedContent: finished.content,
  liveSteps: (live.extra.steps || []).map((step) => [step.type, step.name || "", step.result || ""]),
}));
"""
        proc = __import__("subprocess").run(
            [node, "-e", script],
            check=True,
            capture_output=True,
            text=True,
        )
        payload = json.loads(proc.stdout)
        self.assertEqual(payload["finishedContent"], "Done.")
        self.assertEqual(payload["finishedSteps"], ["Write"])
        self.assertEqual(
            payload["liveSteps"],
            [
                ["thought", "", ""],
                ["tool", "Read", "body{}"],
                ["tool", "Write", ""],
            ],
        )

    def test_reload_shows_saved_reasoning_when_content_is_blank(self):
        start = self.src.index("turn.append(head, thought, imageProgress);")
        window = self.src[start : start + 450]
        self.assertIn("visibleAnswerText(reasoningText)", window)
        self.assertIn("showAnswer(displayAnswer(reasoningText), reasoningText)", window)

    def test_blank_content_is_stored_from_reasoning(self):
        start = self.src.index("const replyBody = String(formatted || \"\").trim()")
        window = self.src[start : start + 220]
        self.assertIn("thought", window)
        self.assertIn("content: replyBody", self.src[start : start + 400])


class LiveContextUsageTests(unittest.TestCase):
    def setUp(self):
        self.src = CHAT_JS.read_text(encoding="utf-8")

    def test_live_helpers_raise_the_count_during_a_reply(self):
        self.assertIn("function liveTokensFromText(text)", self.src)
        self.assertIn("function liveTokensFromToolCalls(calls)", self.src)
        node = __import__("shutil").which("node")
        if not node:
            self.skipTest("node is not installed")
        helpers = (
            "function liveTokensFromText"
            + self.src.split("function liveTokensFromText", 1)[1].split(
                "\n  function paintLiveContext", 1
            )[0]
        )
        script = helpers + """
const prompt = 18698;
let completion = 0;
completion += liveTokensFromText("Write");
completion += liveTokensFromText(" styles");
completion += liveTokensFromToolCalls([{function:{name:"Write",arguments:"{\\"path\\":\\"style.css\\"}"}}]);
const mid = prompt + completion;
process.stdout.write(JSON.stringify({
  text: liveTokensFromText("abcd"),
  empty: liveTokensFromText(""),
  mid,
  rose: mid > prompt,
}));
"""
        proc = __import__("subprocess").run(
            [node, "-e", script],
            check=True,
            capture_output=True,
            text=True,
        )
        payload = json.loads(proc.stdout)
        self.assertEqual(payload["text"], 1)
        self.assertEqual(payload["empty"], 0)
        self.assertTrue(payload["rose"])
        self.assertGreater(payload["mid"], 18698)


class ChatJsCodeTabLayoutTests(unittest.TestCase):
    def setUp(self):
        self.src = CHAT_JS.read_text(encoding="utf-8")
        self.css = CHAT_CSS.read_text(encoding="utf-8")

    def test_code_tabs_are_square_file_editor_tabs(self):
        tab = self.css.split(".chat-tab {")[1].split("}")[0]
        self.assertIn("border-radius: 0;", tab)
        self.assertNotIn("border-radius: 0.5rem;", tab)
        self.assertIn('id="chat-code-tabs"', self.src)
        self.assertIn('id="chat-chat-tabs"', self.src)
        self.assertIn('id="chat-code-pane"', self.src)

    def test_opening_a_file_does_not_split_chat(self):
        stage = self.src.split("function stageSplit()")[1].split("function paintChatLogToggle")[0]
        self.assertIn("const torn = code && chatBeside && hasCodeView;", stage)
        self.assertIn("else showLog = !hasCodeView;", stage)
        self.assertIn("const dockedPreview = previewOpen && viewingFile;", stage)
        self.assertNotIn("const fold = code && (showEditor || dockedPreview);", stage)
        self.assertIn("let chatBeside = false;", self.src)
        open_file = self.src.split("function openFileTab(path, opts)")[1].split("function openHistoryTab")[0]
        self.assertNotIn("chatBeside = true", open_file)

    def test_split_only_when_a_tab_is_dragged_out(self):
        self.assertIn("function splitStageFromTab(path)", self.src)
        self.assertIn("function joinStageTabs()", self.src)
        self.assertIn("STAGE_TAB_DRAG", self.src)
        drop = self.src.split("stageMain.addEventListener(\"drop\"")[1].split("if (breadcrumbEl)")[0]
        self.assertIn("if (!chatBeside) splitStageFromTab(path);", drop)
        paint = self.src.split("function paintTabs()")[1].split("function paintBreadcrumb")[0]
        self.assertIn("const fileFrag = torn ? codeFrag : chatFrag;", paint)
        self.assertIn("if (codeTabsBar) codeTabsBar.replaceChildren(codeFrag);", paint)

    def test_code_filename_row_has_a_close_button(self):
        crumb = self.src.split("function paintBreadcrumb()")[1].split("function paintEditorHead")[0]
        self.assertIn('closeBtn.dataset.fileClose = tab.path;', crumb)
        self.assertIn('closeBtn.setAttribute("aria-label", "Close file");', crumb)
        self.assertIn("data-file-close", self.src)
        self.assertIn('data-edit="close"', self.src)
        self.assertIn("data-split-close", self.src)
        self.assertIn(".chat-file-close", self.css)

    def test_stage_split_runtime_keeps_chat_and_file_in_one_group(self):
        node = __import__("shutil").which("node")
        if not node:
            self.skipTest("node is not installed")
        script = r"""
const fs = require("fs");
const src = fs.readFileSync(process.argv[1], "utf8");
const start = src.indexOf("  function stageSplit()");
const end = src.indexOf("  function paintChatLogToggle", start + 1);
if (start < 0 || end < 0) throw new Error("missing stageSplit");
const sandbox = {
  activeMode: () => "code",
  activeTabRow: () => sandbox.tab,
  isPreviewTab: (tab) => Boolean(tab && tab.kind === "preview"),
  previewOpen: false,
  chatBeside: false,
  chatOpen: true,
  activeTab: "about.php",
  tab: { path: "about.php" },
};
const fn = new Function("sandbox", `
  const activeMode = sandbox.activeMode;
  const activeTabRow = sandbox.activeTabRow;
  const isPreviewTab = sandbox.isPreviewTab;
  let previewOpen = sandbox.previewOpen;
  let chatBeside = sandbox.chatBeside;
  let chatOpen = sandbox.chatOpen;
  let activeTab = sandbox.activeTab;
  ${src.slice(start, end)}
  return stageSplit();
`);
const grouped = fn(sandbox);
if (grouped.torn) throw new Error("opening a file split the view");
if (grouped.showLog) throw new Error("chat stayed beside the file");
if (!grouped.showEditor) throw new Error("file editor did not open");
sandbox.chatBeside = true;
const split = fn(sandbox);
if (!split.torn) throw new Error("drag split did not open");
if (!split.showLog || !split.showEditor) throw new Error("split lost chat or editor");
sandbox.chatBeside = false;
sandbox.activeTab = "";
sandbox.tab = null;
const chat = fn(sandbox);
if (!chat.showLog || chat.showEditor) throw new Error("chat tab did not restore the transcript");
sandbox.previewOpen = true;
const chatWithPreview = fn(sandbox);
if (!chatWithPreview.showLog || chatWithPreview.previewAsTab || chatWithPreview.dockedPreview) {
  throw new Error("chat tab hid the transcript while Preview stayed inactive");
}
sandbox.activeTab = "__preview__";
sandbox.tab = { path: "__preview__", kind: "preview" };
const previewTab = fn(sandbox);
if (!previewTab.previewAsTab || previewTab.showLog || previewTab.showEditor) {
  throw new Error("preview tab did not take the grouped pane");
}
process.stdout.write("ok");
"""
        proc = __import__("subprocess").run(
            [node, "-e", script, str(CHAT_JS)],
            check=True,
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.stdout, "ok")


class ChatJsPrefillProgressTests(unittest.TestCase):
    def setUp(self):
        self.src = CHAT_JS.read_text(encoding="utf-8")
        self.css = CHAT_CSS.read_text(encoding="utf-8")
        core = Path(__file__).resolve().parents[1] / "ui" / "static" / "chat-core.js"
        self.core = core.read_text(encoding="utf-8")

    def test_prefill_progress_paints_on_the_live_reply(self):
        self.assertIn("function formatPrefillProgress(progress)", self.src)
        self.assertIn("function canShowPrefillLabel(current)", self.src)
        self.assertIn("setPrefillProgress(progress)", self.src)
        self.assertIn("working.setPrefillProgress(event.prompt_progress)", self.src)
        self.assertIn("Reading prompt ${processed.toLocaleString()} / ${total.toLocaleString()}", self.src)
        self.assertIn(".think-prefill", self.css)
        self.assertIn("/^(Thinking|Reading prompt)\\b/i.test(label)", self.core)

    def test_format_prefill_progress_runtime(self):
        node = __import__("shutil").which("node")
        if not node:
            self.skipTest("node is not installed")
        script = r"""
const fs = require("fs");
const src = fs.readFileSync(process.argv[1], "utf8");
const start = src.indexOf("  function formatPrefillProgress(progress)");
const end = src.indexOf("  function noteLiveCompletion", start + 1);
if (start < 0 || end < 0) throw new Error("missing formatPrefillProgress");
const fn = new Function(`${src.slice(start, end)}; return { formatPrefillProgress, canShowPrefillLabel };`);
const api = fn();
const line = api.formatPrefillProgress({ total: 38100, processed: 14860, cache: 0, time_ms: 1192000 });
if (!/^Reading prompt /.test(line)) throw new Error(line);
if (!line.includes("39%")) throw new Error(line);
if (!line.includes("tok/s")) throw new Error(line);
if (api.formatPrefillProgress({ total: 0, processed: 10 })) throw new Error("empty total should hide");
if (!api.canShowPrefillLabel("Thinking")) throw new Error("Thinking should yield");
if (!api.canShowPrefillLabel("Building")) throw new Error("Building should yield");
if (api.canShowPrefillLabel("Queued")) throw new Error("Queued should stay");
if (api.canShowPrefillLabel("Rendering image 1 of 3")) throw new Error("render should stay");
process.stdout.write(line);
"""
        proc = __import__("subprocess").run(
            [node, "-e", script, str(CHAT_JS)],
            check=True,
            capture_output=True,
            text=True,
        )
        self.assertTrue(proc.stdout.startswith("Reading prompt "))
        self.assertIn("39%", proc.stdout)


class ChatJsCodeTurnResumeTests(unittest.TestCase):
    def setUp(self):
        self.src = CHAT_JS.read_text(encoding="utf-8")

    def test_code_restart_continues_from_saved_tool_step(self):
        self.assertIn("function pendingCodeToolState(list)", self.src)
        self.assertIn("function codeTurnCanContinue(chat)", self.src)
        self.assertIn("function markCodeTurnActive(chat, agent)", self.src)
        self.assertIn("continueTurn: true", self.src)
        self.assertIn("await persist({ flush: true });", self.src)
        send = self.src.split("async function send(text, opts)", 1)[1].split(
            "async function runLoop(", 1
        )[0]
        self.assertIn("if (sendAgent) markCodeTurnActive(targetChat, sendAgent);", send)
        self.assertIn("pendingCodeToolState(liveMessages(chatId))", send)
        self.assertIn("The API is back. Continuing from the last saved step.", send)
        self.assertIn("clearCodeTurnActive(chatId);", send)
        resume = self.src.split("async function resumeLiveFlight()", 1)[1].split(
            "// ---- Mount code modules ----", 1
        )[0]
        self.assertIn("const resumeChat = codeTurnResumeChat();", resume)
        self.assertIn("continueTurn: true", resume)
        self.assertNotIn("Catching up if that reply is still running.", send)

    def test_pending_tool_checkpoint_runtime(self):
        node = __import__("shutil").which("node")
        if not node:
            self.skipTest("node is not installed")
        helpers = (
            "function assistantHasToolCalls"
            + self.src.split("function assistantHasToolCalls", 1)[1].split(
                "\n  function awaitsAnswer", 1
            )[0]
            + "\nfunction pendingCodeToolState"
            + self.src.split("function pendingCodeToolState", 1)[1].split(
                "\n  function savedCodeToolRounds", 1
            )[0]
            + "\nfunction savedCodeToolRounds"
            + self.src.split("function savedCodeToolRounds", 1)[1].split(
                "\n  function codeTurnCanContinue", 1
            )[0]
        )
        script = helpers + r"""
const pending = pendingCodeToolState([
  { role: "user", content: "write the page" },
  { role: "assistant", content: "", tool_calls: [
    { id: "c1", function: { name: "Write", arguments: "{\"path\":\"index.html\"}" } },
    { id: "c2", function: { name: "Write", arguments: "{\"path\":\"styles.css\"}" } },
  ] },
  { role: "tool", tool_call_id: "c1", name: "Write", content: "Wrote index.html" },
]);
const done = pendingCodeToolState([
  { role: "user", content: "write the page" },
  { role: "assistant", content: "Done." },
]);
process.stdout.write(JSON.stringify({
  remaining: (pending && pending.remaining || []).map((call) => call.id),
  rounds: savedCodeToolRounds([
    { role: "assistant", tool_calls: [{ id: "c1" }] },
    { role: "tool", tool_call_id: "c1" },
    { role: "assistant", content: "Done." },
  ]),
  finished: done,
}));
"""
        proc = __import__("subprocess").run(
            [node, "-e", script],
            check=True,
            capture_output=True,
            text=True,
        )
        payload = json.loads(proc.stdout)
        self.assertEqual(payload["remaining"], ["c2"])
        self.assertEqual(payload["rounds"], 1)
        self.assertIsNone(payload["finished"])


if __name__ == "__main__":
    unittest.main()

