# Known limitations

This file records what the product does not do (yet) and why. Entries are added by the issue that discovers them and removed when a test proves the limitation is gone.

## Persistence (Issue #239, PST-01)

| Area | Status | Reason / next step |
|---|---|---|
| Corruption dialog (restore / start fresh / quit) | Logic covered by `tests/test_db.ts` (`openWithRecovery` with all three choices). The native message box itself was not driven in the running app. | Native dialogs cannot be clicked through Playwright without stubbing; the real-app e2e (#254) should script a corrupted profile. |
| Antivirus locking the database file | Transient `EBUSY`/`EPERM`/`EACCES` on open, backup and restore are retried with exponential backoff (tested with injected errors). A real AV lock was not reproduced. | Needs a Windows soak run with a real scanner (#257). |
| Disk full | Simulated with `PRAGMA max_page_count` (real `SQLITE_FULL`); the app surfaces a typed `disk-full` error and the database stays consistent. A genuinely full volume was not tested. The runtime swallows persistence errors on the event path (the mission keeps running) and exposes `MissionRecorder.lastError`; there is no UI banner yet. | UI surfacing belongs with #235 (timeline). |
| Read-only profile | A read-only database file is reported as a typed `read-only` error (tested). A read-only *directory* with a writable file is not distinguished. On startup any unopenable database shows an error box and the app exits. | Acceptable: the app cannot run without its database. |
| Two app instances | `app.requestSingleInstanceLock()` stops a second instance (verified in the real app by `scripts/e2e_persistence.mjs`). Independent processes sharing one file (CLI, tests) are safe via WAL + `busy_timeout`; tested with two writer processes. | |
| Very large event tables | Keyset pagination on `(mission_id, seq)`; 50,000 events paged at ~2 ms/page in `tests/test_db.ts`. The history UI renders at most 5,000 events per mission. | Virtualised list in #235. |
| Clock changes | Ordering uses `seq`; timestamps are stored as observed. | |
| Export / import | Zip is built in memory (fflate), so very large databases need RAM roughly equal to their size. Import replaces the database and restarts the app; it is refused while a mission is running. Secrets (API keys, `vault.enc`, legacy `settings.json`) are never exported, so keys must be re-entered after restoring on another machine. | Streaming zip if databases grow beyond a few hundred MB. |
| Legacy JSON import | `settings.json` and `missions/*.json` are imported once (markers `settings.json.migrated`, `missions/.migrated`); originals are never deleted, so a legacy `settings.json` that held plain-text API keys stays on disk until the user removes it. | Per the issue, originals are not deleted automatically. |
| Workspace JSON stores | `workspace/*` modules (threads, drafts, templates, instructions) are not wired into the product, so no user data exists in their JSON format. Their tables and repositories exist (`threads`, `messages`, `prompts`, `prompt_versions`, `instructions`) and are exercised by tests, but have no UI or runtime caller until #241-#244. | Wiring is tracked in those issues. |
| Tables without product callers yet | `schedules`, `inbox_items`, `memories`, `memory_chunks`, `approvals`, `action_ledger` have repositories and tests but are not written by the running app yet (#246, #240, #238). | |
| Memory store | `MemoryStore` runs on the new layer but is still not reachable from the product (`memory/memory_store.ts` is allowlisted for #240). | |
| Platforms | Verified on Windows x64 (Node 22 tests and Electron 33.4.11 ABI 130 in the running app). macOS, Linux and the packaged installer were not run. | #256, #258, #261. |

## Swarm worker isolation (Issue #229, SWX-03)

| Area | Status | Reason / next step |
|---|---|---|
| Storage path of worker sessions | Ephemeral workers use in-memory partitions `agent-<missionId>-<workerId>`, so `session.getStoragePath()` is `null` (the run asserts this). Distinctness is proven by partition names, distinct `Session` objects and cookie/localStorage isolation. The persistent `agent-profile` partition (shared login, #252) was not exercised in the running app because it writes into Electron's default user-data directory. | Account profiles arrive with #252. |
| In-memory sessions are never freed | Electron has no API to dispose a session. Teardown clears the worker's storage and cache and destroys its `WebContents`, so heap growth over 20 workers was +0.17 MB, but whole-process RSS rose 19 MB in the same run. A partition name is never reused within a process (`allocatePartitionName`). | Watch in the soak tests (#257). |
| Downloads | Cancelled and reported as a `download-cancelled` worker event; not routed to a mission folder. | #252. |
| Popups | Denied by policy (`window.open` returns `null`); a popup is not adopted as a new agent tab of the same worker. | Revisit with #252 if a task needs OAuth popups. |
| Crash recovery | After `render-process-gone` the worker reloads its last URL, at most twice (`MAX_CRASH_RECOVERIES`), then stays `crashed`. The call that was in flight when the renderer died fails with its own error; nothing re-queues it. A real supervisor restart policy is #231. | #231. |
| Memory pressure with 8 workers | `ResourceGovernor` hibernation is not wired to workers; no 8-worker memory test was run (the leak test runs 4 at a time). | #231. |
| Settle heuristic | Load finished + no request in flight for 500 ms (measured with `session.webRequest` on the worker's own session; WebSocket and EventSource requests are ignored) + DOM quiet for 150 ms with no running CSS animations, under a 10 s deadline. A page that never goes quiet returns `settled: false` (recorded in `WorkerHost.lastSettle`) and the worker continues. It uses `perception/settle_detector.ts`. #225 chose `agent/perception.ts` for the single-agent loop; workers keep this settle heuristic. | |
| User tabs | The guards in `swarm/agent_tab_guards.ts` apply to worker tabs only. User tabs in `ViewManager` still rely on the default session's permission handler set in `main/index.ts`. A `user-profile` worker gets the web-contents guards but never has handlers installed on the user's default session. | Browser hardening pass (#247). |
| Worker views in the UI | Worker views are created hidden by default (`attachToWindow` is false in the runtime); the grid/stage that shows them is #232. | #232. |
| Cancel | `AgentRuntime.cancel()` shuts the swarm down, so in-flight worker calls fail; the coordinator is not told to stop scheduling. | #226, #227. |
| Platforms | The run was on Windows x64 only. | #256. |


## Packaging and release (#258 PKG-01)

| Area | Limitation | Reason / follow-up |
|---|---|---|
| Fuses | `GrantFileProtocolExtraPrivileges` is **enabled**, not disabled. | The chrome window is loaded with `loadFile()` from inside `app.asar`. With the fuse off, Electron 33 answers that load with `ERR_FILE_NOT_FOUND` and the window is blank (observed with the packaged smoke test). Disabling it needs the renderer served from a custom protocol, a change in `src/main/index.ts`. Tracked as a follow-up under #237/#256. |
| Fuses | `EnableEmbeddedAsarIntegrityValidation` is only set on Windows and macOS. | Electron does not support asar integrity validation on Linux. |
| Preload | The chrome preload is bundled into one file by `scripts/bundle_preload.mjs` (added with #239). | The window uses `sandbox: true`; a sandboxed preload cannot `require` relative modules, so the raw tsc output never exposed `window.aegis` (also seen in the Step 0 packaged run: no tabs, no IPC). `npm run prepack:check` now fails if `dist/main/preload.js` still contains a relative `require`. |
| Signing | All installers are unsigned. | Certificates and notarisation are #259. Expect SmartScreen / Gatekeeper warnings; antivirus products may flag unsigned Electron installers as false positives, and signing is the mitigation. |
| macOS | Per-architecture builds (x64 and arm64 are built on matching hosts); no universal binary. | A universal build doubles the download and requires lipo-merging native modules (#239 will add one). Revisit when the native module set is final. |
| macOS | Hardened runtime is on, but without a Developer ID certificate the app is only ad hoc signed. | #259. |
| Linux | AppImage does not bundle `libsecret`. | The `.deb` declares `libsecret-1-0`. Without a keyring, `safeStorage` is unavailable and `CredentialVault` keeps keys in memory for the session only. |
| Windows | Builds from deep directories can exceed MAX_PATH. | `npm run prepack:check` fails early with the offending path when the budget (240 chars including install dir) is exceeded; enable `LongPathsEnabled` or build from a shorter path. |
| Windows | `dist:win` was run here but the installer was not tested on a clean Windows VM. | #261 tracks clean-machine installs; this PR installs per-user into a temp directory on the build machine and launches the installed app. |
| Native modules | `asarUnpack` only globs `**/*.node`. | There are no native modules until #239 picks a database; that issue must extend the config and re-run `npm run smoke:packaged`. |
| Auto-updater | Not wired into releases. | #259. |

## Running-app baseline (#223 RUN-01)

Measured in the real app on Windows 11 / Electron 33.4.11; details and evidence in `docs/audits/RUNNING_APP_BASELINE.md`.

| Area | Limitation | Owner |
|---|---|---|
| Model | No real-key mission has been run in the real app; the single-agent loop was exercised only against a scripted stub. | #225, #254 |
| Swarm Grid | Fixed by #232: `getSwarmPreviews()` is deleted; the live Grid is described below. | #232 |
| Overlays | Chrome-DOM overlays (agent cursor, approvals) are invisible over the page in Stage layout; modals work only because the page view is hidden. Nothing emits presence events. | #233, #237 |
| Swarm | Workers make no model calls; evidence is the page title of a search engine. | #227, #230 |
| Approvals | Since #225 a policy `ask` (e.g. navigation to a new origin) is shown in the drawer's question card with Approve / Deny; there is still no approval inbox or history. | #238 |
| Credentials | The vault is encrypted at rest, but `getSettings()` returns the decrypted key to the renderer. | #248 |
| Window | At the declared minimum size 800x600 the chrome overflows horizontally and the Theatre button is clipped. | #237 |

## Live Swarm Grid (#232 LIV-01)

Real-app evidence: `docs/audits/evidence/232/` (`scripts/dev/drive_live_grid.mjs`, Windows 11, 125 %, Electron 33.4.11). Unit tests: `tests/test_frame_hub.ts`. Edge cases not covered there are recorded here.

| Area | Limitation | Reason / owner |
|---|---|---|
| Platforms / DPI | Measured on Windows 11 at 125 % only. macOS, Linux, real 100 % / 150 % settings, moving the window between monitors were not run. | Only machine available; #254/#255 e2e on other OSes. |
| Many workers | Tiles are DOM cards in a scrolling grid; only tiles whose frame is fully on screen get a live native view (a native view cannot be clipped by the DOM). Others are parked (frozen) and show a still refreshed at most every 10 s. Measured up to 6 workers + 3 tabs (9 tiles); 20+ was not run. | Virtualising the DOM cards is not needed below ~100 tiles; not measured. |
| Parked workers | A worker that is not on screen (Stage mode, scrolled out, overlay open) is frozen by Chromium (rAF 0, ADR 0010). There is no Theatre strip to keep workers running while the Stage shows something else. | Theatre strip / scheduler policy: #237 and later. |
| Tile zoom | Worker tiles use `setZoomFactor(tileWidth / 1280)`; the run confirmed the page keeps a 1280 px layout viewport and an executor CDP click lands under zoom, but the page sees `devicePixelRatio` ~0.32 (a detectable tell, #250) and model screenshots under zoom were not checked. User tabs are never zoomed (shared default session, zoom persists per host), so they lay out at tile size in the Grid. | `Emulation.setDeviceMetricsOverride` not evaluated. |
| Clicks in tiles | A tile's page area is the live page: clicking it interacts with the worker page. Promote uses the tile header / Stage button. | Native view above the DOM (ADR 0012). |
| Pop-out, blur | "Pop-out to own window" and the "blur sensitive" toggle are not implemented: CSS `filter` cannot affect native views, and blurring the canvas would require hiding (freezing) the view. | Follow-up; frames are never persisted or sent to a model. |
| Tile metadata | Tiles show identity, status ring, current task and progress from `worker:event`. Per-worker step count, cost and last evidence line are not shown because the runtime does not emit them per worker. | #230 / #241. |
| Not exercised | GPU-process crash, sleep/wake, video/WebGL pages, fullscreen requests, other windows occluding the app (driver passes `--disable-features=CalculateNativeWinOcclusion`), glass-to-glass latency. Window minimise/restore, renderer crash with auto-recovery, worker retire, renderer reload and resize were exercised. | Not measured; do not infer. |

## Model setup and replay demo (#224 RUN-02)

`tests/test_provider_factory.ts` covers: no key for each provider, a stale `demoMode` value, a key for a different provider than the selected one, an invalid env-var key (401 from a local stub and `CREDENTIALS_TEST`), Ollama not running (error names the base URL), Ollama model not installed, and Ollama serving only `/v1/chat/completions`. The rest is recorded here.

| Area | Limitation | Reason / owner |
|---|---|---|
| Replay demo | The shipped transcript `fixtures/demo/shop_cheapest_in_stock.json` is hand-written, not recorded from a live model run, and is labelled as such. The player shows its steps and opens the local test shop in a tab; it does not execute the recorded actions in the page. | A transcript from a real run needs a real key and the e2e harness (#254, #255). Replacing the file needs no code change. |
| Replay demo | "Never saved to memory" holds today because no mission result is written to the memory store (`memory/memory_store.ts` is not wired, #240). The player also bypasses mission persistence and deliverables. | When #240 wires memory, it must skip anything tagged `source: "demo"`. |
| Key rotated mid-mission | The next model call fails and the mission ends with `Model error: ...`; there is no pause-and-ask-for-a-new-key flow. | Mission lifecycle and error pausing belong to #226. |
| Offline | Saving a key validates it first; offline the check fails and the user must press Save a second time to store it unverified. No separate offline mode. | Accepted trade-off; the second Save is deliberate. |
| Invalid env-var key for Gemini/Anthropic | An env-var key counts as configured. If it is wrong the first model call fails with the provider's error. Only the OpenAI-compatible path is tested against a local 401 stub. | Gemini and Anthropic SDKs do not take a base URL override here; no network calls to real providers in CI. |
| Model name the provider does not serve | Ollama: checked against `/api/tags` before a mission (message tells the user to `ollama pull`). Cloud providers: the provider's own error is shown. No model list is validated for cloud providers before the first call. | Provider model lists change; revisit with #225. |
| Provider vs model picker | The model picker decides the provider for a known cloud model prefix (`gemini`, `claude-`, `gpt-`); the saved provider only applies to unknown names, and Ollama wins when selected. Saving settings moves the picker to a model of the saved provider. | Keeps one rule; a per-provider model field is future work. |
| Cost estimate | Rough per-step figure from `models/pricing.ts` with stated assumptions (6000 prompt + 400 completion tokens); models without a pricing entry show "no pricing data". | Estimate only; real cost is tracked by the usage ledger. |

## Single-agent loop (#225 RUN-03)

`tests/test_agent_loop.ts` drives `AgentLoop` in a real Electron `WebContentsView` against the `/agent/*` arena fixtures with a scripted model (25 scenarios). The rest is recorded here.

| Area | Limitation | Reason / owner |
|---|---|---|
| Real model | No mission was run with a real model key. The verifier pass/fail/retry paths, `ask_user`, budgets and stuck detection were exercised only with the scripted provider (`AEGIS_E2E_MODEL_MODE=scripted`). Whether a real model reaches `verifier: pass` on the acceptance tasks is **not verified**. | No key on this machine; #254. |
| PDF reading | There is no `read_pdf` tool. | No PDF fixture or viewer integration yet; Chromium's PDF viewer is a plugin frame the extractor cannot enter. |
| JS dialogs | `alert` and `beforeunload` are accepted; `confirm` and `prompt` are always dismissed and the text is reported to the model. The agent cannot choose OK or type into a prompt. | Choosing would need a policy decision per dialog; dismissing is the safe default. |
| Cross-origin iframes | Listed in the snapshot as opaque frames (origin + rect) but not entered; elements inside them have no refs. Same-origin frames and open shadow roots are entered. | Needs per-frame CDP sessions (OOPIF). |
| Mission brief | `successCriteria`, `maxSteps` and `maxCostUSD` per mission exist in `MissionBrief`, but the UI has no form for them; `/do` passes only the goal. | #241. |
| Approvals | A policy `ask` decision is shown in the drawer's question card (Approve / Deny). There is no approval inbox or history. | #238. |
| Extraction | `extract` collects tables and lists from the scoped element itself; it does not use the structured extractor planned in #251. Every `record_extraction` value must be backed by a quote that occurs in the extracted text. | #251. |
| Old perception modules | `perception/axtree_extractor.ts`, `som_overlay.ts`, `spatial_reasoner.ts` moved to `attic/`. Measured against the new extractor on the fixtures (`docs/audits/evidence/225/step0/`): no shadow DOM, iframe or occlusion handling, and `som_overlay` draws marks into the page DOM. | Replaced by `agent/perception.ts` and `agent/som_bitmap.ts`. |

## Mission lifecycle (#226 RUN-04)

`tests/test_mission_state.ts`, `test_mission_abort.ts`, `test_mission_resume.ts` and `test_mission_lifecycle.ts` (real Electron, real `AgentRuntime`) cover the state machine, cancel, errors, tab crash and resume. Recorded non-goals and unverified items:

| Area | Limitation | Reason / owner |
|---|---|---|
| Queue | A second `startMission` while one is live is refused with `MISSION_ACTIVE` and a toast; there is no queue. | #244. |
| Cancel and the tool in flight | Cancel stops the model request, the governor queue/back-off, page settles and returns control from a running tool at once, but a click or navigation already handed to Chromium is not undone. The tool's own work finishes in the background. | Rolling back a page action is #214 (undo), not cancel. |
| Pause granularity | `pause` takes effect before the next model call and before executing the model's answer; a tool that is already running finishes. A model call in flight is not aborted by pause (its answer is held until resume). | Aborting and re-asking would double the cost of a pause. |
| Crash while a question is open | A tab crash during `waiting_user` / `waiting_approval` is logged and noted in the feed but does not open the crash banner; the next observation of the dead page fails the step. The banner (Reload page / Skip) is only offered from `running`. | The state machine has no `waiting -> paused` edge; revisit with #244. |
| Crash banner scope | Only the mission's current tab is watched. A crash of another agent tab, or of a swarm worker, is handled by the worker/Grid code (#232), not by this banner. Skip opens a fresh blank tab and leaves the crashed tab for the user to close. | Scope of step 5. |
| Resume | A resumed mission is a NEW mission (new id) that re-opens the last URL and asks the model with a compact note (goal, side-effecting actions already done, an in-flight action marked "unknown outcome", the last few agent remarks). The full message history, the open tabs other than the last URL, page state (form contents, scroll, login-less cookies of the dead run), policy approvals given by the user, and the undo ledger are NOT restored. The mission's URL scope is rebuilt from the goal and the last URL, so an out-of-scope origin the user had approved is asked about again. | Persisting the whole history risks keeping page content on disk; not needed to avoid repeating a submit. |
| Resume safety | "Never replays side effects" rests on two facts: the runtime executes no recorded action, and the model is told which side-effecting actions already happened. If the app dies while a click is in flight the outcome is unknown and the model is told to check the page; a model that ignores the note could still repeat it. Typed text is never written to the checkpoint (length only). | A server-side idempotency key is impossible for arbitrary sites. |
| Swarm missions | `/swarm` and `/research` missions are not checkpointed and not offered for resume. Cancel now shuts the swarm down and the runtime swallows the resulting "Swarm is shut down" rejection instead of reporting a failed mission; whether the swarm modules themselves still log that line was NOT re-measured here. | Resuming a multi-worker plan needs the coordinator's state (#229 follow-up). |
| Real kill vs. test kill | `test_mission_lifecycle.ts` restores the checkpoint file bytes after cancelling the first runtime (a test cannot kill its own process). The real process kill is shown in the running app (`docs/audits/evidence/226/`, `scripts/dev/drive_run04.mjs`). | See evidence README in the PR. |
| Steer | The mid-run Steer box was not exercised in the running app for this issue (it was unmeasured in the baseline and stays so). | Out of scope for #226; covered by the steering queue tests only. |
| Real model | Every lifecycle run used a scripted model (or the real OpenAI client against a local server that never answers). Behaviour with a live model is not verified. | No key; #254. |
| E2E harness | The acceptance items marked "E2E (#255)" are demonstrated with `drive_run04.mjs` and the real-Electron suite; they are not part of the Playwright `_electron` harness (#254/#255). | Harness lands separately. |
| Anthropic/Gemini errors | `AnthropicModelProvider` still turns a non-abort API error into an `Anthropic Error: ...` response instead of throwing, so the governor does not retry it; only an abort now rejects. | Out of scope for #226; error taxonomy is #131 follow-up. |
## Real-app e2e harness (#254 TST-01)

Run and documented in `docs/dev/E2E.md`. Verified on Windows 11 x64, Node 22, Electron 33.4.11. Non-goals and gaps:

| Area | Limitation | Reason / owner |
|---|---|---|
| macOS and Linux | The harness is written for all three (xvfb on Linux, `--no-sandbox` on Linux CI, `taskkill` vs process-group kill) but only Windows was run. | The 3-OS CI job with `xvfb-run -a` is #256; do not duplicate it here. |
| CI wiring | `npm run test:e2e` is not in `npm test` and no workflow step runs it yet. | #256 (and the `e2e` check in #219). `npm test` keeps the unit suites; the two harness unit suites are in it. |
| IPC hooks | The issue names IPC channels `e2e:state`, `e2e:frames`, `e2e:notifications`, `e2e:presence`, `e2e:approvals`. They are not IPC: the hooks publish a snapshot on `globalThis` read through `electronApp.evaluate()`, so no channel exists that a renderer could call. | Smaller attack surface, same information. Hooks live in a separate entry (`dist/main/e2e_entry.js`) excluded from the packaged app, instead of a build-time define. |
| Tile frame stats (`e2e:frames`) | Not implemented: no live frame tiles exist yet. | #232. |
| Presence coordinates (`e2e:presence`) | The snapshot records the last `presence:event`, but the product emits none yet, so it is always null. | #233. |
| Approvals | `approve`/`deny` click the question card's Approve / Deny, and `approvals` lists policy questions. No approval inbox, screenshot or policy reasoning to assert on. | #238. |
| Notifications | The spy records `Notification.show` calls; no spec asserts on one because no UI path triggers a notification deterministically. | #246. |
| Video | Opt-in (`AEGIS_E2E_VIDEO=on`), because Playwright needs the ffmpeg download (`npx playwright install ffmpeg`). Traces and screenshots are always on for failures. | Avoids a hidden download in every run. |
| Native tab pixels | Playwright screenshots each page (chrome renderer, each tab view) separately, not the composited window; the native view is not in the chrome image. | Use `scripts/dev/os_screenshot.ps1` (docs/dev/RUN_RECIPE.md) for what the user sees. |
| Replay and live modes | Covered by unit tests with fake providers (`tests/test_e2e_model_modes.ts`). No replay recording or live spec was run in the real app, and live was never run (no key, cost). | Live evals belong to the nightly job in #256 / #257. |
| Hermetic network | Chromium resolves only loopback, so the product's first tab (`https://duckduckgo.com`) always shows its error page in tests. A failure to load a real site is not testable here. | Intended; real-web behaviour is out of scope for deterministic e2e. |
| First tab swap | The product replaces a failed initial load with its error page asynchronously, and the omnibar text is overwritten by tab patches. A user (or test) that navigates in that window can be overwritten, so the fixture waits for it to settle. | Product race, not fixed here; fixture works around it. |
| Port collisions | The arena binds an ephemeral port; the app itself opens no fixed port. | n/a |
| Parallelism | One worker: one real window, GPU and Chromium profile at a time. | Deliberate. |
| Leftover processes | Teardown kills the process tree after 15 s; a crash of the test runner itself can still leave an Electron process behind. | Windows/CI cleanup is the runner's job. |

## Real swarm workers (#227 SWX-01)

Workers are the single-agent `AgentLoop` on their own `WorkerHost` view (own in-memory session partition, shown in the Grid), with `report_finding` / `finish_task` instead of `done`/`fail`. Not done, or only partly:

| Item | Status | Reason / what covers it |
|---|---|---|
| Real model behaviour | **Not verified.** Every test and the e2e use a scripted model; no real key was available. How well a real model picks sources, quotes and entities is untested. | Live evals belong to #256 / #257. |
| Tab per worker via `ViewManager.createTab` | Not used. Workers keep the #229 `WorkerHost` view (separate partition) that #232 already shows in the Grid; they never touch the user's tabs (checked in the e2e). | Same isolation, one mechanism instead of two. |
| `settings.maxWorkers` UI | The setting exists (default 3, clamped 1..8, wired into the planner, coordinator and `SwarmManager`) but there is no control for it in the settings panel yet. | UI work is outside #227. |
| Resource governor | `recommendedConcurrency` is still the memory/CPU heuristic in `resource_governor.ts` read at each stage; #231 (real metrics) is not part of this change. | Width = min(stage parallelism, recommended, maxWorkers). |
| Pause and stop within 1 s | Workers stop within 1 s of the abort while inside a model call or a tool (tested: 3 workers, abort -> all ended < 1000 ms). Pause holds a worker before its **next** model call; a step already in flight (a model call, or a page settle of up to 8 s) finishes first. | Cannot preempt a provider request. |
| Mid-run progress after a crash | A retry restarts the sub-goal with a fresh conversation. It is told what the earlier attempt already reported (from the blackboard) but not what it had read. | No conversation checkpoint exists. |
| Duplicate-page detection | Refused at `navigate` and at task start (canonical URL via `URLFrontier.normalize`). A link click that lands on a page another worker holds is not detected. | Would need a check on every observation. |
| In-task politeness | The frontier's pacing and per-origin cap govern when a task starts; pages a worker opens by itself during its task are not paced. | Out of scope. |
| Finding confidence | Findings carry the blackboard's default confidence; it is not shown in the report. The guard is the verified quote, not a score. | A calibrated score needs real-model data. |
| Unsupported-claim check (`data/verified_report.ts`) | Not wired. The report contains only blackboard evidence rows (each with its verified quote and source) and no free text written by a model. | Wiring belongs to #251. |
| Conflicts | The verifier stage makes one model call per unresolved conflict and reads the quotes. With no valid verdict the conflict stays open and is listed in the report ("not settled"); nothing guesses by confidence. Auto-adjudication in the blackboard (official source, weighted majority of 2+) still runs when claims are posted. | By design. |
| Worker-level completion check | Workers have no independent verifier call; their guard is the quote check against the page text. | A second model call per worker was out of scope. |
| Telemetry | Per-worker spend is tracked for each worker's cost budget (max cost / maxWorkers) but the mission-control token/cost tiles are not summed across workers. | Follow-up. |
| Governor fix | `ConcurrencyGovernor` freed a slot before a retry finished and ran queued requests without retry; fixed here so three workers on a 429 stay within the provider cap (tested). | Found while writing the rate-limit test. |
| Loopback politeness origin | `URLFrontier.getOrigin` turned every IPv4 address into the origin "0.1"; IPs and localhost are now `host:port` origins. | Found by the e2e (three local shops were throttled as one site). |

## Truthful evidence (#230 SWX-04)

Design and formula: `docs/swarm/evidence.md`. Proof: `tests/test_evidence_truth.ts` (adversarial unit cases) and `tests/e2e/evidence_truth.spec.ts` (real app, evidence in `docs/audits/evidence/230/`). Not done, or only partly:

| Item | Status | Reason / what covers it |
|---|---|---|
| Real model behaviour | **Not verified.** The e2e uses a scripted provider, including the verifier's verdict (`needs_human`); no real key was available. Whether a real model quotes faithfully or judges conflicts well is untested. | Live evals: #256 / #257. |
| Strength is a heuristic | The weights (official 1.0 ... ugc 0.5) and the corroboration curve are fixed by design, not calibrated on data. The report calls it a score, not a probability. | Calibration needs real-model runs. |
| Result UI | The mission status line shows the first 100 characters of the report; the full report with evidence ids, strengths, conflicts and what was left out is the deliverable file. The live "Evidence" list in the mission panel and the report footer still print `entity - attribute: value from url` without strength (that code is in `runtime.ts`, being changed by #226). | A conflict and evidence panel is #235. |
| "Include unverifiable findings" | `SwarmCoordinator({ includeUnverifiable })` exists and is tested; no setting or UI control reaches it, so in the app they are always left out (and listed under "Left out"). | UI work outside #230. |
| Snapshot is the page text the model saw | The text is the first 6000 characters of the page (`perception.ts`), so a fact later on a long page cannot be quoted or verified. Snapshots are plain files, not encrypted, and never deleted. | Perception limit; retention belongs to the data-lifecycle work. |
| Visited-URL log | URLs are logged when a worker starts a task, navigates (tool guard), or a verified finding is posted. A page reached by a link click is logged only if it yields a finding; a redirect target is logged through the finding. | Observations are inside `agent_loop.ts` (#226). |
| Page changed since the finding | `verifyEvidence` detects it only when a caller supplies the current page text; the product never re-fetches (by design: "re-fetches nothing"). | Re-verification against the live page is a separate feature. |
| Stale pages | Reported as `stale` after 24 h in the report row; not removed. | Threshold is a constant, not a setting. |
| Paywalled quotes | Non-goal. Only the text the page exposes can be quoted; a teaser verifies like any text and nothing marks it as a paywall. | No reliable paywall detector. |
| Other languages | The original quote is verified and stored with an optional language and English translation; the translation is never verified. | A translation check needs a model call. |
| Locale-dependent money | `parseMoney` takes a locale; the swarm does not know the page's locale, so a single separator followed by three digits ("1.299") with no locale is flagged `ambiguous` and read as a decimal. A currency symbol outside the small supported set is not recognised. | Locale detection is out of scope. |
| Independence | Two pages of one site (host:port) count as one source; mirrors and syndicated copies on different hosts count as independent. | No origin-of-content analysis. |
| Auto-adjudication | The credibility-weight rule and "official source wins" were removed from the blackboard; only a head count of independent verified sites (>= 2, >= 65%) settles a conflict without the verifier. | Issue: never decide by confidence alone. |
| Unsupported-claim check on free text | `VerifiedReportSynthesizer.synthesizeReport` (free-text sections with citations) is still unused by the swarm: the swarm report has no model-written prose. The grounding assertion (`assertGrounded`) and the findings table are wired. | #251. |
| Verifier-stage tests in the app | The e2e covers `needs_human`; `winner` and `both_valid` are covered by unit tests only. | Time. |

## Orchestrator (#228 SWX-02)

Model-driven mission planning via `planWithOrchestrator()` + `submit_plan` tool (`src/swarm/orchestrator.ts`) replaced the hardcoded comparison/research regex router (`isComparison`, `isMultiSiteResearch`, `/research` auto-swarm). Not done, or only partly:

| Item | Status | Reason / what covers it |
|---|---|---|
| Real model planning quality | **Not verified.** Both `test_orchestrator.ts` and `orchestrator.spec.ts` validate schema guards, single repair turn, and UI flows against deterministic scripted model responses; no real API key was available. | Live evals belong to #256 / #257. |
| `SwarmCoordinator.planMission()` URL helper | Retained for explicit multi-URL extraction helpers and unit tests when >= 2 explicit `http(s)://` URLs are passed (`extractSourceUrls`); keyword/comparison regexes (`isComparison`, `isMultiSiteResearch`) were removed. | Product missions go through `planWithOrchestrator()`. |
| Mid-run replanning in real Electron E2E | `replanFn` and `diffPlans` (max 2 replans on stage failure or unaddressed conflicts) are covered end-to-end against `SwarmManager` + `FakeWorkerHost` in `tests/test_orchestrator.ts`; not exercised separately in Playwright E2E. | Re-planning on swarm stage failure is wired in `AgentRuntime.runSwarmLoop()`. |
| Drag-reorder of plan steps in preview modal | Preview modal supports inline editing of task instructions, task removal, and `Switch to Single-Agent`, not drag-and-drop stage reordering. | Simplicity and DAG dependency safety. |

## Agent presence layer (#233 LIV-02)

Design and measurements: `docs/adr/0011-presence-layer.md`. Proof: `tests/test_presence_layer.ts` (mapping, coalescing, window tracking, executor emission, masking) and `tests/e2e/presence.spec.ts` (real app, real OS screenshots and a real OS click, evidence in `docs/audits/evidence/233/`). Windows only. Not done, or only partly:

| Item | Status | Reason / what covers it |
|---|---|---|
| Other platforms | **Not verified, no layer on Linux.** macOS builds the same window but was never run. On Linux (no `setIgnoreMouseEvents` forwarding) the layer draws nothing; the ADR's fallback B2 (cursor-sized overlay view) is not built. The e2e is skipped off Windows, so CI (Linux) does not exercise the pixels. | No macOS or Linux machine. |
| Real model | **Not verified.** The e2e drives the real click tool with a scripted model. | Live evals: #256 / #257. |
| Display scale | Forced device scale factor 1 and 2 are measured; real Windows 100 / 150 / 175 % settings and a monitor-to-monitor move with different DPR are not. The layer re-fits on `display-metrics-changed` (unit-tested with a fake). | One machine at 125 %. |
| Page zoom != 1 | The mapping `view origin + (x * zoom, y * zoom)` is unit-tested and `ViewManager` stamps the live `getZoomFactor()`, but no e2e ran with a zoomed page. ADR 0011 measured zoom 1.5 at about 1 px. | Time. |
| Iframes and shadow DOM | Coordinates come from `__aegisAbsRect` in the executor (same-origin frames and open shadow roots). Cross-origin iframe offsets are not mapped. | Perception limit. |
| Fullscreen video / HTML fullscreen | Non-goal here: an owned window may sit above or below a fullscreen page. Not tested. | Platform behaviour, needs hardware. |
| `cursor: none` pages | By construction unaffected (the overlay is a separate window), and the e2e fixture sets `cursor:none`; no dedicated assertion. | |
| Off-screen target edge indicator | **Not built.** A target outside the viewport is drawn clipped (invisible) because each view's box clips its cursor; `pointInView` exists and is tested but nothing uses it. | Visual follow-up. |
| Set-of-Marks for the user | **Not built** (no toggle, no numbered boxes drawn from snapshot refs). The model-side SoM is unchanged. | Needs the UI toggle (#234/#235). |
| Visual polish | Per-worker colour, name chip, ripple, caret bubble, scroll arrows, target box, think pulse and needs-you beacon are drawn by `presence.html`/`presence.ts`; `think` and `needs_you` have no emitter yet (the mission lifecycle in `agent_loop.ts` / `runtime.ts` is being changed by #226). Smoothness as seen by a person and `prefers-reduced-motion` were not evaluated. | Follow-up after #226. |
| Cursor path | The path is what was dispatched: the agent's tools jump straight to the target, so the path has two points (start, target) and the overlay interpolates between them. The legacy human-curve methods (`clickElement`, `moveMouseTo`) send their whole curve. | The tools do not use curves. |
| Coalescing | Moves are merged per 16 ms tick; clicks and typing are never merged. 100 actions per minute was not load-tested in the app. | Unit-tested only. |
| Window follow latency | After `setBounds`, `resize` and `minimize/restore` the overlay matched the content area in the same tick (0 px). Continuous drag, snap layouts and Alt-Tab with a `skipTaskbar` child were not exercised. | Needs real input. |
| Focus | The overlay is `focusable: false`; the harness's own OS helpers activate windows, so page-visible focus events are inconclusive (ADR 0011). | |
| Screen recorders | Whether a recorder or remote desktop captures the click-through window was not tested. Model screenshots (`capturePage`, CDP) never contain it (tested). | |
| Layer lifetime | The cursor stays drawn (dimmed after 30 s) until its view is hidden or removed; there is no "agent finished" fade. | Needs the mission lifecycle (#226). |

## Resource governance & supervision (#231 SWX-05)

Live process/OS governance metrics, monotonic sleep-safe supervisor stall detection, per-worker IPC/UI controls, global kill switch, and `TabHibernationDaemon` wiring (`ResourceGovernor`, `WorkerSupervisor`, `AgentRuntime`, `ViewManager`). Not done, or only partly:

| Item | Status | Reason / what covers it |
|---|---|---|
| Sustained CPU > 85% / free RAM < 1 GB in live CI container | **Unit-tested with metric overrides; live Chromium metrics read in E2E.** `ResourceGovernor` hysteresis, CPU/memory/event-loop throttling, and UI limit-reason string (`"N workers (limited by ...)"`) are verified via unit overrides (`tests/test_governance_supervision.ts`); Electron `app.getAppMetrics()` + `webContents` count are verified over IPC in `tests/e2e/governance_chaos.spec.ts`. | Synthetically exhausting CI runner RAM/CPU in Electron risks crashing the shared runner. |
| Hibernation trigger frequency in long sessions | `TabHibernationDaemon` is wired into `ViewManager` (registers user tabs, wakes on activation, and hibernates eligible idle background user tabs on `ResourceGovernor` `throttle` events). Active agent tabs and audible tabs are always excluded (`canHibernateTab`). | 5-minute idle threshold not waited out inside fast Playwright E2E. |
| OS suspend/sleep event | Sleep clock-jump immunity (`wallDelta` vs `monoDelta` skew rebase) and paused-worker exclusion are unit-tested via injected clocks in `tests/test_governance_supervision.ts`. | Hardware sleep is not triggered in CI. |
| Default 60 s stall timeout in chaos E2E | Production default is `60_000 ms` (`DEFAULT_STALL_THRESHOLD_MS`); chaos E2E sets `AEGIS_WORKER_STALL_MS=2200` against a 12 s hung HTTP server so the full retry + stalled flow finishes inside 10 s. | Fast CI turn-around. |

## Motion engine (#234 LIV-03)

Tokens in `src/renderer/tokens.css`, `ChoreographyEngine` + `FrameBudgetMonitor` in `src/ui/motion_engine.ts`, Motion Lab (`src/renderer/lab.html` / `lab.ts`, `--lab=1` or `AEGIS_MOTION_LAB=1`), settings migration `v3 -> v4` (`motionMode`), and chrome renderer WAAPI integration (`src/renderer/app.ts`). Not done, or only partly:

| Item | Status | Reason / what covers it |
|---|---|---|
| High-contrast palette & theme switcher UI | Tokens (`[data-theme="light"]`, `[data-theme="high-contrast"]`, Okabe-Ito `--worker-1`..`--worker-8`) are defined in `src/renderer/tokens.css` and documented in `docs/design/motion.md`, but no chrome UI toggle exists yet to switch `data-theme`. | Theme switcher UI is covered under #238 [LIV-07]. |
| Full-chrome sustained-stress animation measurement | The 10-worker 50 ev/s stress burst and p95 `< 20 ms` frame budget check run inside the Motion Lab harness (`tests/e2e/motion_lab.spec.ts`); automated frame-budget auto-degradation transitions are covered deterministically via `FrameBudgetMonitor` unit tests (`tests/test_motion_engine.ts`), rather than starving a live compositor for 3 s in CI. | Frame drops are timing-sensitive on shared CI runners. |
| Worker-to-timeline shared-element flight in chrome | `evidence_fly` uses a transform fade-slide on newly prepended timeline items in `src/renderer/app.ts`; cross-panel FLIP flight from a worker tile in `SwarmGrid` to `#evidence-feed` awaits the virtualised `#235` timeline inspector. | Depends on #235 [LIV-04]. |

## Structured event log & virtualised timeline (#235 LIV-04)

`MissionEvent` schema (`src/ipc/contract.ts`), `EventLog` with source secret/PII/binary redaction (`src/agent/event_log.ts`), `AgentLoop` / `AgentRuntime` / `WorkerTaskRunner` typed event emission, and virtualised `MissionTimeline` + Inspector drawer (`src/renderer/timeline.ts`). Not done, or only partly:

| Item | Status | Reason / what covers it |
|---|---|---|
| Per-step before/after thumbnails | Timeline cards show worker chip, action, target label, rationale, result status, risk badge, and Inspector JSON/policy trace; inline before/after JPEG thumbnails from the frame hub await the flight recorder disk store. | Covered under #236 [LIV-05]. |
| Renderer mid-run `since(seq)` reload replay | `EventLog.since(seq)` and `TimelineStore.applyBatch` idempotency are unit-tested and wired on the backend (`MissionsRepo.getEvents`); automatic renderer reload resync IPC invocation on startup is not triggered during normal single-window runs. | Reload recovery covered in unit tests. |

## Flight recorder & replay (#236 LIV-05)

Consolidated on `src/automation/flight_recorder.ts` (`MissionFlightRecorder`) and removed orphaned `src/session/trajectory_replay.ts`. Writes durable fsynced `<userData>/missions/<id>/events.ndjson`, optional `frames/NNNN.jpg` (`AEGIS_RECORD_FRAMES=1`), enforces 200 MB eviction cap, tolerates crash-truncated NDJSON lines, migrates legacy `schemaVersion` (`v0 -> v1`), and exports redacted HTML/JSON replay bundles (`replay:load` / `replay:export` in `src/renderer/lab.ts`). Not done, or only partly:

| Item | Status | Reason / what covers it |
|---|---|---|
| Per-frame retention background sweep | `MissionFlightRecorder` enforces the 200 MB per-mission cap on frame writes; cross-mission age-based retention deletion (`retentionDays`) is owned by #248 [SAF-02]. | Depends on #248 [SAF-02]. |
| Blurred JPEG pixel synthesis on export | Export redacts all secret inputs/tokens in `recording.json` and omits frames associated with redacted password/secret steps (`screenshotBase64: undefined`); pixel-level Gaussian blur filter is not applied. | Redacting/omitting the frame prevents any secret leakage without adding native image-processing dependencies. |

## Window & layout architecture (#237 LIV-06)

Documented in `docs/adr/0012-chrome-layout.md`. `ViewManager.doRelayout()` now positions Stage, Theatre, and Compact native `WebContentsView`s from measured `#webview-viewport` rectangles (`layout:report` via `ResizeObserver`) using `window.getContentBounds()` and `roundRect`, hides native views while `role="dialog"` modals are open, activates bottom-sheet `.compact-layout` below `900 px`, supports keyboard `#pane-resizer` (`ArrowLeft`/`ArrowRight`), and persists `layoutMode` / `drawerWidth`. Not done, or only partly:

| Item | Status | Reason / what covers it |
|---|---|---|
| Separate top-most overlay `WebContentsView` | Uses pattern (a) from #237 (`setVisible(false)` on native views while DOM modals are open) rather than hosting modals in a dedicated overlay `WebContentsView`. | Simpler single-DOM accessibility/focus management; zero native-view occlusion verified in E2E. |
| Theatre follow-the-action camera pan | Theatre mode centers the active view with 24 px/12 px inset borders (`ViewManager.doRelayout`); dynamic smooth camera zoom/pan to cursor targets is not added. | Non-essential polish. |
| Screen-reader focus trap inside modals | Modals have `role="dialog"` and `aria-modal="true"` plus `Escape` close; Tab cycling is not trapped to stay inside modal bounds. | Keyboard close works cleanly. |
