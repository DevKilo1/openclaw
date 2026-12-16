# Bridge for Windows

Bridge is an experimental desktop chat and checklist client for a local OpenClaw Gateway. It runs in its own Electron window. It does not start a web server, install OpenClaw, or change gateway settings.

## Try it

Extract the whole Windows x64 archive. Start Bridge.exe and choose **Try a sample** for a simulated six-step objective. The sample starts two steps in. Choose Restart to see it from the beginning. No model or network connection is needed for the sample.

## Use a real session

1. Start your own OpenClaw Gateway on this PC. This build targets protocol 4 and agent id `main`. Use a test instance with restricted tools and a test project for the first run.
2. In Bridge, select **Connect OpenClaw**. Enter the loopback port (usually 18789) and your gateway token if required. Never enter a provider API key here. If OpenClaw asks to pair the device, review the device in OpenClaw, then reconnect.
3. Start a new objective with Ctrl+N. Enter sends and Shift+Enter adds a line. Try asking for a short, read-only plan and a summary of a public README. Real work can consume your configured model allowance.
4. The checked **Request checklist** option appends a short instruction asking the agent to use progress_card for substantial work. An agent may skip it or be unable to use it. Counts reflect reported steps, not time remaining or independently verified results. The refresh button reads the saved plan and history without prompting a model.
5. Choose **Stop run** to request cancellation of the active run. Closing the app or disconnecting leaves the gateway responsible for any ongoing work. Reconnect and select a recent objective to reload its most recent 50 chat entries and saved checklist.

## Scope and data

Bridge connects only to 127.0.0.1 and requests operator read/write. The gateway's permissions, tools, billing and approval policies still apply. Bridge does not implement its own workspace sandbox or approval system. Handle any pending approvals through your trusted OpenClaw interface. Use separate new objectives for unrelated jobs.

A generated device identity and up to 50 recent titles per port (the first 64 characters of the initial message) are stored in the local Electron user profile. The gateway token is not saved by the app. Conversations and plans are held by OpenClaw. Avoid secrets in titles. To remove the device, revoke it in OpenClaw and clear the Bridge profile while the app is closed.

## Development

From this folder, use Node 24 to run `node --test gateway.test.cjs requests.test.cjs`. Start with `npx --yes electron@45.7.0 .` from a development shell. The renderer uses bundled files only. Gateway and IPC logic run outside the sandboxed renderer. To package manually, put this directory's contents under resources/app in the matching Electron distribution, remove its default_app.asar, preserve the accompanying licenses and name the executable Bridge.exe.
