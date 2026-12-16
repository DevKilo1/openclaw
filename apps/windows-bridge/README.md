# OpenClaw Bridge for Windows

Bridge is the Windows desktop entry point for this fork of OpenClaw. Opening Bridge prepares the engine, starts it on this computer and connects the desktop window. Start Bridge from the desktop or Start menu. You do not need to launch a separate gateway, paste a token or open a browser dashboard.

## First launch

1. Run the x64 installer as your regular Windows 10 or 11 user. Close older Bridge windows first. The installer includes Node, pnpm and Git for its own use. It leaves the system PATH alone.
2. Leave the PC online and awake. Follow the five setup steps in the checklist. Bridge fetches a pinned commit of DevKilo1/openclaw, installs the locked packages and builds the runtime. This can take several minutes. Allow about 12 GB of free disk space for the initial build and caches.
3. Choose **Sign in with ChatGPT** and follow OpenClaw's instructions in the separate sign-in window. Complete the account authorization on the official sign-in page. Keep sign-in codes private. Bridge restarts its engine and checks for the saved account. **Try a sample** runs an offline demonstration without a model.
4. Send an objective. A first test could be “Create hello.txt in your workspace with one sentence. Read it back and tell me what it says.” Messages and relevant tool results go to the configured provider and can consume your plan allowance. This profile does not set up paid API fallback.

## Memory · 0.3.0

Open **Memory** or press Ctrl+M. The timeline, search and local image analysis work before model sign-in. You can use Bridge without Obsidian. Records belong to the current Windows user. Project labels filter the library and restrict links and automatic lookup to a single project. They are not separate operating-system accounts.

- **New note** records text. **Add image** accepts a PNG or JPEG up to 20 MB and 32 megapixels. You can also paste a screenshot. **Capture window** asks which window to sample once. It tries to take two frames about 420 ms apart, up to 1920 by 1080. Inspect them with **Switch frames**. Only **Save memory** commits a record. Some games may require importing a screenshot.
- Set the project, original date, version or commit, tags, milestone status and feedback. The optional conversation link opens the associated Bridge objective. It does not copy its contents. Use **Link a memory** to describe why two records belong together. Relations are searchable in either direction.
- Search by detail, version, `last month`, `this month` or a calendar month such as `2026-11`. Search uses local text ranking, a small vocabulary of synonyms and indexed text for large collections. **Similar** compares color and layout fingerprints within a project. Visual hints cover colors and possible corner indicators. Two frames can suggest a change, but cannot establish a pulse rate or distinguish one blink from repeated flashing. Record behavior you observed in Notes. Local Windows text recognition is optional and may be unavailable.
- Select **Attach to chat** to compare up to two records, or **Draft devblog** for an editable prompt. Sending shares a compact record, including the first 2,700 characters of notes and resized images, with the configured model through the gateway. Detected text and linked records are excluded from the text attachment. Visible text will still appear in images. Check screenshots and the chosen records before sending. Nothing is published by these actions.
- For automatic recall, start an objective, open Memory, choose a project and check **Auto recall for this objective**. Asking a short question beginning with “Do you remember”, “Can you recall”, “Show me the previous” or `#recall` can send one matching record and its images to the model. It requires at least two matching details. Manual attachments take priority. Remove the auto recall chip to stop. A new objective and a new desktop session start with this option off.
- **Save original** exports the selected frame. **Forget** removes the local record, links and any media that no other record uses. Copies in chat history, backups and exported files are separate. Storage uses a local SQLite file with deduplicated original images, thumbnails and a text index. It has no additional encryption. Keep it private. Quit Bridge before backing up the memory folder.

## Daily use

- Ctrl+N starts an objective. Enter sends, Shift+Enter inserts a line. **Request checklist** asks the agent to record progress for substantial work. Checkmarks reflect what the agent reports. The refresh icon reloads history and the stored plan.
- Closing the window keeps Bridge running in the Windows notification area. Reopen it from there or the desktop. **Stop run** requests cancellation. **Quit Bridge** stops the local engine and can interrupt active work. The app does not start automatically on Windows login.
- Click **Local engine** and **Open data folder** to see the installation data. On startup Bridge reuses its existing build. If preparation fails, fix the reported problem and select **Retry setup**. Installing a newer pinned desktop-only revision can fast-forward the existing clean managed checkout. It reuses an intact engine. Edited, divergent and unmanaged checkouts are left in place. The app never resets or stashes local work.

## Storage and permissions

The installer writes program files under `%LOCALAPPDATA%\Programs\OpenClaw Bridge`. Bridge keeps the following under `%LOCALAPPDATA%\Bridge-harness`.

| Folder | Purpose |
| --- | --- |
| src | Single Git checkout on custom, pinned to the packaged revision |
| workspace | Default agent working directory |
| profile | OpenClaw configuration, session data and sign-in state |
| tool-home | Private package cache and build settings |
| memory | Local timeline, search index, original images and notes in timeline.sqlite |

The default profile enables workspace file tools, session status and progress cards. Shell execution, browser control and elevated tools are disabled. This is an OpenClaw tool policy, not an operating system sandbox. Bridge never needs a copy of a separate project to start. An existing system OpenClaw installation is left alone. The gateway listens on loopback with a fresh token for each startup. Bridge asks for operator read and write access. It saves the device identity and up to 50 recent titles in Electron user data. Avoid secrets in prompts and titles.

To uninstall, quit Bridge and use Windows Installed apps. The uninstaller preserves the checkout, profile, workspace, memories, cache and Electron user data. Protect those folders like other account data.

## Development and packaging

Use Node 24. From this directory run `node --test *.test.cjs` on Linux. Set `BRIDGE_TEST_ENGINE=1` to include the integration test after a root-level frozen pnpm install and `pnpm run build:runtime`. Tests use temporary profiles. For development set `BRIDGE_DEV_NODE` to the absolute path of Node and run Electron 45.7.0 on this directory. This uses the current repository and a development profile. Interactive sign-in targets the Windows installation.

Package only from a published, clean revision of the custom branch. On a Linux builder use Node 24, @electron/asar 4.3.4, resedit 3.1.1, Python 3.11+, NSIS 3.11 with the amd64 Unicode stub, and 7-Zip. Keep packaging inputs and output outside the source tree. Use these Windows x64 archives, checking SHA-256 before extracting.

| Archive | SHA-256 |
| --- | --- |
| electron-v45.7.0-win32-x64.zip | 911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82 |
| node-v24.24.0-win-x64.zip | 97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc |
| MinGit-2.56.1.2-64-bit.zip | e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28 |
| @pnpm/exe.win32-x64 12.15.0 tarball | 330357f1c8227b90fb016d28713b024318c60ef06ef97aa38e81394823c47556 |

Extract Electron into an empty payload, leaving out electron.exe and resources/default_app.asar. Place the contents of the Node directory under runtime, MinGit under runtime/git and pnpm.exe under runtime. Keep the pnpm license and third-party notices under runtime/pnpm-licenses. Include the repository LICENSE as OpenClaw-LICENSE.txt. Generate a Windows icon from bridge.png and a 164 by 314 pixel 24-bit BMP from installer/art.svg. Supply the generated files to the packaging tools.

```sh
node installer/package.cjs "$PAYLOAD" "$ELECTRON_EXE" "$ICON"
python3 installer/build.py "$PAYLOAD" "$OUTPUT" --icon "$ICON" --art "$ART" --version 0.3.0
python3 installer/verify.py "$PAYLOAD" "$OUTPUT"
```

Check first boot, sign-in, a real workspace task, tray behavior, warm restart and uninstall on Windows before distributing broadly.
