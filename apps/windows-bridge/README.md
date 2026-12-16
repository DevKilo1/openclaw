# OpenClaw Bridge for Windows

Bridge is the Windows desktop entry point for this fork of OpenClaw. Opening Bridge prepares the engine, starts it on this computer and connects the desktop window. Start Bridge from the desktop or Start menu. You do not need to launch a separate gateway, paste a token or open a browser dashboard.

## First launch

1. Run the x64 installer as your regular Windows 10 or 11 user. Close older Bridge windows first. The installer includes Node, pnpm and Git for its own use. It leaves the system PATH alone.
2. Leave the PC online and awake. Follow the five setup steps in the checklist. Bridge fetches a pinned commit of DevKilo1/openclaw, installs the locked packages and builds the runtime. This can take several minutes. Allow about 12 GB of free disk space for the initial build and caches.
3. Choose **Sign in with ChatGPT** and follow OpenClaw's instructions in the separate sign-in window. Complete the account authorization on the official sign-in page. Keep sign-in codes private. Bridge restarts its engine and checks for the saved account. **Try a sample** runs an offline demonstration without a model.
4. Send an objective. A first test could be “Create hello.txt in your workspace with one sentence. Read it back and tell me what it says.” Messages and relevant tool results go to the configured provider and can consume your plan allowance. This profile does not set up paid API fallback.

## Daily use

- Ctrl+N starts an objective. Enter sends, Shift+Enter inserts a line. **Request checklist** asks the agent to record progress for substantial work. Checkmarks reflect what the agent reports. The refresh icon reloads history and the stored plan.
- Closing the window keeps Bridge running in the Windows notification area. Reopen it from there or the desktop. **Stop run** requests cancellation. **Quit Bridge** stops the local engine and can interrupt active work. The app does not start automatically on Windows login.
- Click **Local engine** and **Open data folder** to see the installation data. On startup Bridge reuses its existing build. If preparation fails, fix the reported problem and select **Retry setup**. A different, edited or unmanaged checkout will be left in place. The app never resets, stashes or auto-updates that checkout.

## Storage and permissions

The installer writes program files under `%LOCALAPPDATA%\Programs\OpenClaw Bridge`. Bridge keeps the following under `%LOCALAPPDATA%\Bridge-harness`.

| Folder | Purpose |
| --- | --- |
| src | Single Git checkout on custom, pinned to the packaged revision |
| workspace | Default agent working directory |
| profile | OpenClaw configuration, session data and sign-in state |
| tool-home | Private package cache and build settings |

The default profile enables workspace file tools, session status and progress cards. Shell execution, browser control and elevated tools are disabled. This is an OpenClaw tool policy, not an operating system sandbox. Bridge never needs a copy of a separate project to start. An existing system OpenClaw installation is left alone. The gateway listens on loopback with a fresh token for each startup. Bridge asks for operator read and write access. It saves the device identity and up to 50 recent titles in Electron user data. Avoid secrets in prompts and titles.

To uninstall, quit Bridge and use Windows Installed apps. The uninstaller preserves the checkout, profile, workspace, cache and Electron user data. Protect those folders like other account data.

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
python3 installer/build.py "$PAYLOAD" "$OUTPUT" --icon "$ICON" --art "$ART" --version 0.2.0
python3 installer/verify.py "$PAYLOAD" "$OUTPUT"
```

Check first boot, sign-in, a real workspace task, tray behavior, warm restart and uninstall on Windows before distributing broadly.
