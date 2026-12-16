# OpenClaw Bridge for Windows

Bridge is the Windows desktop entry point for this fork of OpenClaw. Opening Bridge prepares the engine, starts it on this computer and connects the desktop window. Start Bridge from the desktop or Start menu. You do not need to launch a separate gateway, paste a token or open a browser dashboard.

## First launch

1. Run the x64 installer as your regular Windows 10 or 11 user. Close older Bridge windows first. The installer includes Node, pnpm and Git for its own use. It leaves the system PATH alone.
2. Leave the PC online and awake. Follow the five setup steps in the checklist. Bridge fetches a pinned commit of DevKilo1/openclaw, installs the locked packages and builds the runtime. This can take several minutes. Allow about 12 GB of free disk space for the initial build and caches.
3. Choose **Sign in with ChatGPT** and follow OpenClaw's instructions in the separate sign-in window. Complete the account authorization on the official sign-in page. Keep sign-in codes private. Bridge restarts its engine and checks for the saved account. **Try a sample** runs an offline demonstration without a model.
4. Send an objective. A first test could be “Create hello.txt in your workspace with one sentence. Read it back and tell me what it says.” Messages and relevant tool results go to the configured provider and can consume your plan allowance. This profile does not set up paid API fallback.

## Upgrade to Bridge 0.6.1

From 0.6.0, finish or pause active work and choose **Local engine → Check for updates**. Review the new version and select **Install and restart**. A desktop-only update keeps the original Windows installer version. Confirm the active version under **Local engine**. If your managed checkout is already at the new release, use the pinned 0.6.1 updater after quitting Bridge.

## Installing the 0.6.0 base version

Finish or pause work, save drafts and choose **Quit Bridge** from the tray. The window close button leaves Bridge running. Use the same Windows account. Keep the managed Git checkout clean and leave the profile and memories in place.

- **Recommended from 0.5.0** — Run Bridge-Setup-0.6.0-x64.exe over the existing installation. This refreshes the executable, Windows version and uninstaller. Start Bridge and check for **Autopilot** and **Local engine** version 0.6.0. An existing full build can be reused.
- **Small update from 0.5.0** — Extract both files from Bridge-Update-0.6.1.zip into one folder. Run Update.cmd, compare the displayed commit with the release notes and choose Y. The update requires a ready, unmodified installation, its original bundled runtime and a matching release at the tip of custom. It checks GitHub, verifies file hashes, swaps desktop resources and starts Bridge. The 0.5 Windows version entry and uninstaller stay unchanged. The old uninstaller can leave two new helper files behind. Use the full installer to refresh these.
- **Subsequent compatible desktop updates** — In an idle Bridge choose **Local engine → Check for updates**. Review the version and full commit in the confirmation dialog. Choose **Install and restart** to proceed. The check contacts GitHub only on request. It can fetch Git objects for inspection. The updater checks the pin again before replacing files and retains the previous resources in Bridge-settings. Changes to the underlying engine require a compatible installer.

If an update stops, keep the data folder intact. Check free space and close all Bridge instances. Retry the pinned update or run the full setup. If Git reports edits or an unexpected revision, review those changes before proceeding. Never reset the workspace to repair setup.

## Autopilot · 0.6.1

**Live checklist** tracks approved access, successful inspections, saved files, verification, the selected command, independent review and any local checkpoint. Expand **Original work plan** to see the planned tasks. Bridge handles progress inside the app. Autopilot reserves progress and checklist filenames such as PROGRESS.md for this purpose and leaves old tracking files alone.

If a model reply is malformed, Bridge gives specific feedback and retries the same request up to four times within your existing deadline and turn budget. A correction does not repeat a successful write or test. The activity history shows retries without storing the rejected replies. Repeated failures can still block a run. A failed project check or independent review can separately trigger a repair and another check.

1. Choose **Autopilot → New objective**. Describe a measurable outcome, choose a trusted local folder or use the default workspace, and set the model turn budget (4–60, default 18). An optional deadline uses the PC's local time. Planning can queue while signed out. Keep Bridge running and the computer awake. Closing to the tray allows work to continue. Quitting stops execution.
2. Review the checklist and suggested permissions. Planning uses the signed-in model without file tools. Bridge detects available test presets locally from directory entries. Selecting a project grants no file access. Read, write, a local Git checkpoint and a test command all start off. **Start without files** is useful for text-only work. Use read access only for files you can share with the model. Each Autopilot turn checks the account and model settings. API-key profiles for OpenAI, custom provider endpoints and model fallbacks can block Autopilot.
3. Read access permits directory lists, literal searches and text excerpts. Write access permits text creation and edits in existing directories. Bridge checks file hashes, rejects links and protected paths, and limits files to 1 MiB. No arbitrary shell command is available. **A selected project test runs local code with your Windows account's permissions**, including outside the folder. This includes edits the model makes. Select a command only for a trusted project. Bridge can repeat a check after repairs.
4. Bridge runs one objective at a time. It checks changed files, validates JSON and JavaScript syntax where applicable, runs an approved check and requests a fresh review from the signed-in model. Review uses bounded evidence and can miss errors. Two repair cycles are available within the turn budget. A Git checkpoint requires a regular repository with a clean index and verifies the original contents of changed files. It includes only the objective's changes and never pushes.
5. Follow the checklist and expand **Time breakdown & activity**. Elapsed time includes waits. Active time excludes queues, approval, pauses and unobserved gaps. Bridge samples activity every 20 seconds and estimates duration after three comparable completed runs. A stalled-step warning is a prompt to check progress. Inference has a two-minute timeout and project checks have a ten-minute limit.
6. Pause or cancel from the objective. Existing edits remain. On restart, inspect interrupted work before selecting **Resume**. If an effect is uncertain, check the folder, tests and Git history, then approve permissions again. A deadline or exhausted budget ends that run. Start another objective if more work is needed.

Bridge keeps objectives, plans, access decisions, paths, file hashes, timings and verification outcomes in its local SQLite database even with Continuity off. File reads and model work reports stay out of saved job history. Read the detailed report before quitting. Deleting a record leaves files, commits and separate journal entries intact. With Continuity enabled, Bridge can record a short completion with title and timing. Sharing relevant excerpts is a separate project setting. Model requests can remain in provider history. Keep secrets out of objectives and project files.

Open **Memory → Conversations → Timeline** to search a project's past activity by time, text and milestones. Local calendar dates and journal gaps help distinguish when events happened from how long work actually took.

## Live voice · 0.5.0

Choose **Voice** in the composer of an idle objective, pick a voice and select **Start voice**. Wait for **Listening**, then speak normally. Audio flows in both directions during the call. Speak over a reply to cut playback and redirect the conversation. The provider controls when to answer. Use headphones if speaker echo causes false interruptions. Unsent text and attachments stay in the composer.

- Bridge requires OpenClaw’s ChatGPT sign-in and access to the selected subscription voice model. It uses the local OpenClaw gateway’s real-time audio session. If access is unavailable, it stops. There is no automatic switch to an API key or recorded voice messages.
- **Mute** disables microphone input while keeping incoming audio active. **End call**, Escape, hiding or minimizing Bridge, screen lock and sleep stop the call. Starting another call requires another click. Ending the call does not cancel delegated work.
- OpenAI receives live microphone audio and context from the current OpenClaw session. The voice model can consult the agent under the existing profile permissions. OpenClaw saves transcripts to chat history. Bridge keeps no call recordings. Captions may arrive late or contain mistakes. Check important requests in writing.
- With **Continuity** enabled, Bridge also journals final captions locally in the selected project. **Speak up when it matters** can flag a conflict as partial or final captions arrive. The separate local reminder option can speak a short reason through an installed English system voice or play a chime. The saved quote appears on screen. This prompt cannot block voice requests. Draft checks still work when typing.

## Continuity · 0.4.0

Use **Continuity** at the top of a conversation. Choose a project and **Start remembering**. Enable **Use these settings for new objectives** to reuse that project automatically on this PC. Check the project label before you switch tasks. A recorded objective keeps its project. Starting another objective lets you change projects.

- Bridge records future submitted text, completed replies, checklist updates and reported run states in a local journal. **Pause** stops new journal entries for this objective and clears its matching default for new objectives. Other objectives retain their individual settings. Bridge does not import existing ChatGPT history. OpenClaw retains its own chat history and the desktop retains recent titles independently.
- **Speak up when it matters** checks draft text locally and can show the prior statement above the composer. A new priority conflict caught at send time can hold a message once. Review the source, edit the message or send it again. Closing the suggestion silences it for 30 minutes. **Tomorrow** defers it for 24 hours. A personal priority entered under the expandable heading applies to local suggestions across projects and stays out of automatic model excerpts.
- **Share relevant excerpts with the model** is a separate choice. On send, Bridge can add up to seven short historical quotes from the chosen project, including previously local conversations. The context can include a past plan, goals, preferences or solutions. Ask “Where were we?” to recover the last exchange. The quotes travel through the gateway and can remain in provider and gateway history. Local draft checks never transmit the draft. Images require their own separate control.
- In **Memory → Conversations**, search past turns, review a saved plan, resume an objective or erase its local journal. **Insights** shows the source of goals, preferences, decisions, lessons, reported fixes and intentions. Dismiss a mistaken suggestion or mark a reminder done. **Include inactive** shows past decisions and corrections. Erasing a journal removes its own insights and search entries. Other records, exported files and messages previously sent are separate.
- While the app is open, Bridge checks the visible project's reminders on return and roughly once per minute when idle. Try “Remind me in 20 minutes” or “Revisit the artwork after we release Atlas.” A report such as “We shipped Atlas” can trigger a follow-up. These suggestions stay inside Bridge and never start a microphone or run a job.
- Recognition uses English patterns, saved dates, word matching and explicit statements. It can miss an indirect request or misread a claim. A reported completion is not independent verification. Recent statements and relevant search results get priority. The journal keeps submitted text until deletion, coalesces repeated insights, and periodically refreshes short summaries. It omits some recognizable credentials on a best-effort basis. Keep secrets out of conversations. The local SQLite database has no additional encryption.

## Memory diagnostics

Open **Local engine → Memory diagnostics** for the background report. Local hourly totals cover 14 days and include failures, missed searches, latency, disk space and growth. No message content, media, paths or project names are recorded in diagnostic metrics. **Export JSON** saves a report to a new file you choose. Bridge does not upload it. If the database cannot open, the fallback report only describes the current session failure.

Light checks and journal consolidation run at startup and every 30 minutes while Bridge is running. A worker checks database integrity, references and search indexes after startup and at most daily for databases up to 64 MiB. **Check now** runs the full check on demand, including for larger databases. Large checks may briefly delay memory operations. Low storage, rapid growth, repeated failures, slow operations or a sharp drop in search matches can generate warnings. Diagnostics cannot decide whether the memory that matched was the right one.

## Visual memory and attachments

Open **Memory** or press Ctrl+M. The timeline, search and local image analysis work before model sign-in. You can use Bridge without Obsidian. Records belong to the current Windows user. Project labels filter the library and restrict links and automatic lookup to a single project. They are not separate operating-system accounts.

- **New note** records text. **Add image** accepts a PNG or JPEG up to 20 MB and 32 megapixels. You can also paste a screenshot. **Capture window** asks which window to sample once. It tries to take two frames about 420 ms apart, up to 1920 by 1080. Inspect them with **Switch frames**. Only **Save memory** commits a record. Some games may require importing a screenshot.
- Set the project, original date, version or commit, tags, milestone status and feedback. The optional conversation link opens the associated Bridge objective. It does not copy its contents. Use **Link a memory** to describe why two records belong together. Relations are searchable in either direction.
- Search by detail, version, `last month`, `this month` or a calendar month such as `2026-11`. Search uses local text ranking, a small vocabulary of synonyms and indexed text for large collections. **Similar** compares color and layout fingerprints within a project. Visual hints cover colors and possible corner indicators. Two frames can suggest a change, but cannot establish a pulse rate or distinguish one blink from repeated flashing. Record behavior you observed in Notes. Local Windows text recognition is optional and may be unavailable.
- Use “before” or “after” with a recorded title, version, release status, calendar date or month. Bridge uses saved dates and the latest matching reference in the project. Unresolved references suppress automatic selection.
- Add audio, video, text or code to a saved record. Each record accepts up to six files, up to 24 MiB per clip or 512 KiB per UTF-8 document. Search uses your captions and the first 4,096 characters of a text document. Clips use local codecs. Bridge does not transcribe audio automatically or send these files and captions to the model.
- Select **Attach to chat** to compare up to two records, or **Draft devblog** for an editable prompt. Sending shares a compact record, including the first 2,700 characters of notes and resized images, with the configured model through the gateway. Detected text and linked records are excluded from the text attachment. Visible text will still appear in images. Check screenshots and the chosen records before sending. Nothing is published by these actions.
- For automatic recall, start an objective, open Memory, choose a project and check **Auto recall for this objective**. Asking a short question beginning with “Do you remember”, “Can you recall”, “Show me the previous” or `#recall` can send one matching record and its images to the model. It requires at least two matching details. Manual attachments take priority. Remove the auto recall chip to stop. A new objective and a new desktop session start with this option off.
- **Save original** exports the selected frame. **Forget** removes the local record, links and any media that no other record uses. Copies in chat history, backups and exported files are separate. Storage uses a local SQLite file with deduplicated original images, thumbnails and a text index. It has no additional encryption. Keep it private. Quit Bridge before backing up the memory folder.

## Daily use

- Ctrl+N starts an objective. Enter sends, Shift+Enter inserts a line. **Request checklist** asks the agent to record progress for substantial work. Checkmarks reflect what the agent reports. The refresh icon reloads history and the stored plan.
- Closing the window keeps Bridge running in the Windows notification area. Reopen it from there or the desktop. **Stop run** requests cancellation. **Quit Bridge** stops the local engine and can interrupt active work. The app does not start automatically on Windows login.
- Click **Local engine** and **Open data folder** to see the installation data. On startup Bridge reuses its existing build. If preparation fails, fix the reported problem and select **Retry setup**. Installing a newer pinned desktop-only revision can fast-forward the existing clean managed checkout. It reuses an intact engine. Edited, divergent and unmanaged checkouts are left in place. The app never resets or stashes local work.

## Storage and permissions

The installer writes program files under `%LOCALAPPDATA%\Programs\OpenClaw Bridge`. Bridge reuses existing data. On a fresh installation choose the default `%LOCALAPPDATA%\Bridge-harness` or a parent folder on another local drive. The saved choice is in `%LOCALAPPDATA%\Bridge-settings\bridge-data-root.json`. Reconnect an unavailable drive before opening the app. Setup checks for 12 GiB before fetching, 9 GiB before installing packages and 4 GiB before building. It removes its own temporary setup folder after success or failure and retains the package cache for reuse. The data folder contains the following.

| Folder    | Purpose                                                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------- |
| src       | Single Git checkout on custom, pinned to the packaged revision                                                   |
| workspace | Default agent working directory                                                                                  |
| profile   | OpenClaw configuration, session data and sign-in state                                                           |
| tool-home | Private package cache and build settings                                                                         |
| memory    | Objectives, timeline, attachments, journal, insights, settings, indexes and diagnostic totals in timeline.sqlite |

The default profile enables workspace file tools, session status and progress cards. Shell execution, browser control and elevated tools are disabled. This is an OpenClaw tool policy, not an operating system sandbox. Bridge never needs a copy of a separate project to start. An existing system OpenClaw installation is left alone. The gateway listens on loopback with a fresh token for each startup. Bridge asks for operator read and write access. It saves the device identity and up to 50 recent titles in Electron user data. Avoid secrets in prompts and titles.

To uninstall, quit Bridge and use Windows Installed apps. The uninstaller preserves the checkout, profile, workspace, memories, cache and Electron user data. Protect those folders like other account data.

## Development and packaging

Use Node 24. From this directory run `node --test *.test.cjs` with the bundled runtime or a matching development setup. Windows Git checkpoint tests use MinGit in `git/cmd` alongside Node. Set `BRIDGE_TEST_ASAR=1` with `@electron/asar` available to test full update extraction. Set `BRIDGE_TEST_ENGINE=1` to include the integration test after a root-level frozen pnpm install and `pnpm run build:runtime`. Tests use temporary profiles. For development set `BRIDGE_DEV_NODE` to the absolute path of Node and run Electron 45.7.0 on this directory. This uses the current repository and a development profile. Interactive sign-in targets the Windows installation.

For the microphone and playback smoke test, run `electron --use-fake-device-for-media-stream --mute-audio voice-audio.test.cjs`. The integration test checks the real gateway catalog, voice methods, audio negotiation and signed-out failure with an empty test profile. It uses no account. For a Windows acceptance pass, sign in, start voice on a fresh objective, ask for a long reply, interrupt it with a correction, then mute, unmute and hang up. Verify a typed follow-up continues in the same conversation. Minimize during a second call and confirm microphone use stops.

Package only from a published, clean revision of the custom branch. On Windows or Linux use Node 24, @electron/asar 4.3.4, resedit 3.1.1, Python 3.11+, NSIS 3.11 with the amd64 Unicode stub, and 7-Zip. Keep packaging inputs and output outside the source tree. Use these Windows x64 archives, checking SHA-256 before extracting.

| Archive                             | SHA-256                                                          |
| ----------------------------------- | ---------------------------------------------------------------- |
| electron-v45.7.0-win32-x64.zip      | 911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82 |
| node-v24.24.0-win-x64.zip           | 97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc |
| MinGit-2.56.1.2-64-bit.zip          | e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28 |
| @pnpm/exe.win32-x64 12.15.0 tarball | 330357f1c8227b90fb016d28713b024318c60ef06ef97aa38e81394823c47556 |

Extract Electron into an empty payload, leaving out electron.exe and resources/default_app.asar. Place the contents of the Node directory under runtime, MinGit under runtime/git and pnpm.exe under runtime. Keep the pnpm license and third-party notices under runtime/pnpm-licenses. Include the repository LICENSE as OpenClaw-LICENSE.txt. Generate a Windows icon from bridge.png and a 164 by 314 pixel 24-bit BMP from installer/art.svg. Supply the generated files to the packaging tools.

```sh
# Before committing, regenerate the manifest and run the tests.
node installer/manifest.cjs --write
# After publishing and verifying the clean custom revision, package it.
node installer/package.cjs "$PAYLOAD" "$ELECTRON_EXE" "$ICON"
python3 installer/build.py "$PAYLOAD" "$OUTPUT" --icon "$ICON" --art "$ART" --version 0.6.1 --update-zip "$UPDATE_ZIP"
python3 installer/verify.py "$PAYLOAD" "$OUTPUT"
```

Check first boot, sign-in, a real workspace task, tray behavior, warm restart and uninstall on Windows before distributing broadly.
