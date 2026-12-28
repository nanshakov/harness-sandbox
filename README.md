# Harness Sandbox

**[Multi-user server setup (in Russian)](docs/Multiuser.ru.md)** · Sign in with a username and password. Each user gets a separate project. Administrators manage users, images and shared skills. Strata is the default model provider. Administrators can [connect OpenAI-compatible APIs](docs/Multiuser.ru.md#провайдеры-и-модели) and grant access per user. The instructions below cover the single-user mode.

[Tests and coverage](docs/Testing.md)

**English** · [Русский](README.ru.md) · [Isolation guide](docs/Isolation.en.md) · [Руководство](GUIDE.ru.md) · [Roadmap](ROADMAP.md)

Run one DeepSeek Harness chat with separate Node.js, Python 3.11, Kali Linux, Excel and Chromium containers on Windows. The agent can discover installed commands, pass a file to a worker, build a project and read the complete output of a long job. Each project keeps its own chat history, tools and working files in Docker volumes.

For example, ask the agent to identify a file in Kali, extract fields with `jq` in Node.js and write a Python validation script. All three steps stay in one conversation. You can also run the same tools from PowerShell without loading a model.

## Open the control panel

On Windows, double-click [Start.vbs](Start.vbs) to open the browser without a terminal, or use [Start.bat](Start.bat). You can also run `node manager.mjs web` in the project directory. The original CLI menu is available through [Console.bat](Console.bat) or `node manager.mjs menu`.

The panel works while containers are stopped. Choose a project, start its services, then open Harness. You can also inspect Docker services, search tools, manage background jobs, configure network and limits, mount files, load cookie blocks and run diagnostics. Starting the model is a separate Windows action.

**Keep the panel private.** It runs as your OS user and can control Docker. A local Node.js service binds to `127.0.0.1:47832` by default. Use the launcher for authenticated access. Keep the startup URL and the `.harness-panel` folder in your home directory private. Never expose the port or mount that folder in a project. Closing a tab leaves the service running. The power button beside Docker stops the panel and mobile access while keeping your containers running.

**Linux** · Run `./start.sh` or `node manager.mjs web` in a graphical session with Node.js 22.20+, a running Docker Engine, Compose v2 and `xdg-open`. Use absolute Linux paths. WSL controls and the Windows model launcher are hidden. The gateway maps `host.docker.internal` to Docker's host gateway. A model listening only on the host's loopback may be unreachable. The panel API has been tested in a Linux container. Full desktop deployment was tested on Windows.

## Try it without a model

The PowerShell example uses Windows, Docker Desktop with Linux containers, Compose v2 and Node.js 22.20 or newer. The first build downloads packages and requires several GB of disk space. Run these commands in PowerShell.

```powershell
git clone https://github.com/nanshakov/harness-sandbox.git
cd harness-sandbox
node manager.mjs start
node manager.mjs tool boxes
node manager.mjs import examples/demo.json
node manager.mjs tool kali file demo.json -- -b --mime-type
node manager.mjs tool node jq demo.json -- -c .workers
node manager.mjs tool python python -- --version
```

Look for `exitCode: 0` in each job record. The `jq` result contains `["node","python","kali"]`. Import the [sample](examples/demo.json) once per project. Import refuses to overwrite an existing file. A missing model server or an HTTP 401 on the Strata status line does not prevent these commands from running.

Run `node manager.mjs stop` when you finish. It preserves the volumes. Use the manager for startup because it adds workers, limits and file mounts to the base Compose configuration.

## Connect a local model

The default provider expects an OpenAI-compatible server on the Windows host, reachable from the gateway at `host.docker.internal:8091`. The gateway forwards `GET /v1/models` and `POST /v1/chat/completions`. Choose a model with tool calling and adjust `contextTokens` and `replyTokens` in [limits.json](limits.json) to fit it. Model weights and the model server are separate installs.

```powershell
$env:MODEL_ID = "your-server-model-id"
# Omit this line if your server does not require authentication.
$env:STRATA_KEY_FILE = "$HOME\.config\strata\api.key"
node manager.mjs open
```

Use a key file outside this checkout. The manager also accepts `STRATA_API_KEY` from the process environment. Keep the tokenized browser URL private. Select **`/home/node/workspace`** as the session root with workspace write access.

To use the Windows menu, run `.\Console.bat` from the same shell and choose **1**. The optional **M** action uses [start-model.ps1](start-model.ps1) to start an already prepared Strata model. Set `MODEL_ID`, `STRATA_DATA_DIR` and credentials in PowerShell, plus `STRATA_CMD` if needed. Skip **M** when the server is already running.

When upgrading, finish active jobs, run `node manager.mjs build` and `node manager.mjs start`, then restart the panel server using its power button and launcher. This keeps project volumes.

## Connect DSH Mobile

The [DSH Mobile — Agent Remote](https://dsh.claud.ing/en/guides/connect-phone/) app uses the third-party `@dsh-mobile/mobile-remote@3.8.0` plugin bundled in the Harness image. Start the project, open **Мобильный доступ** in the local panel, select the computer's private Wi-Fi or Ethernet address and click **Включить доступ**. Choose **Показать QR-код**. On a phone on the same subnet, choose **Scan to connect** in DSH Mobile. Treat the QR as a password. It is single-use and expires after five minutes.

The panel opens `mobilePort` (47833 by default) on that address only. The phone can control the project's chats and approve actions. Only the encrypted DSH Mobile protocol on `/v1/lan` passes through the gateway. The web panel, DSH web login and model endpoint remain local. Cloud relays and external push are disabled. Keep the panel server running. Closing its tab is fine. If Windows blocks the connection, check the selected network and firewall scope. The panel makes no firewall changes. If Windows blocks your phone on a trusted network, run [mobile-firewall.ps1](mobile-firewall.ps1) from an elevated PowerShell while access is enabled. Enter the phone’s Wi-Fi IPv4. Preview with `-WhatIf` and remove the persistent rule with `-Remove` before changing the port.

**Выключить доступ** disconnects clients and keeps pairings. **Отозвать доступ у всех** resets all device pairings for this project. A snapshot of Harness can contain those keys. Review devices after a restore before enabling access. See the [isolation guide](docs/Isolation.en.md) for the socket path, lifecycle and test procedure.

## Workspaces, files and tools

Use **Обзор** (Browse) to choose a file or folder for one-time imports and mounts, or a directory for snapshot storage, import and export. Export proposes a new subfolder under the selected parent. For builds, browse the chosen environment's workspace. The picker only fills in the path. Review it before applying the action. Manual input remains available.

- Open **Рабочие области** to create a workspace. Start a fresh chat for each task while keeping the files. Choose a generation profile and attach skills from the project registry. Upload a ZIP with a `SKILL.md` and optional supporting files. A skill supplies instructions and does not grant access.
- Use **Файлы и папки** to browse the persistent volumes of Harness or an environment, upload inputs and download results. Distinguish files in a volume from writable host mounts which edit originals.
- In **Программы**, inspect installed software, review requests from the agent and manage user packages or rebuilt images. Package policies guide installation workflows. Code running in a worker still has that worker's permissions.
- Build a React and TypeScript app with Vite, ESLint, Prettier and Vitest in Node.js. The Chromium worker can preview it through a project socket. The Excel worker includes Python libraries and headless LibreOffice Calc for recalculation and PDF export. See the [Excel guide](docs/Excel.ru.md).

### Request a worker from chat

Ask “Use environment_create to request a worker named viz, based on python, with the Debian package graphviz for order diagrams. Report the request ID and stop.” In the project panel open **Программы → Harness → Запросы агента → Рассмотреть**. Review the project, name, base, purpose and packages. Reject the request or save your work and approve. If jobs are active, wait for them to finish and approve again.

Builder uses one of `python`, `node`, `excel`, `office` or `media` and optional APT packages. It tests the image, attaches a private work volume and a Unix socket, then recreates Harness. Adding Node also reconnects Chromium for previews. Unsaved processes and open pages can be lost. Chats and volume data persist. Reopen Harness, re-enable mobile access if needed and ask “Check the ID with environment_packages, list environments and run dot -V in viz.”

The project stores this worker locally. The shared `environments.json` stays unchanged. System policy can deny requests. Approval is always required. The request cannot specify a Dockerfile, image, host path or network access. Docker may use the network during the build. Runtime proxy access requires separate configuration.

## How a job runs

```mermaid
flowchart TB
    accTitle: How clients reach Harness and its tools
    accDescr: DSH Mobile uses a private network listener and a dedicated socket. The local browser uses the web socket. A single Harness connects to the five workers with a separate Unix socket and volume for each one.
    phone["DSH Mobile · LAN"] -->|"WebSocket /v1/lan"| listener["Mobile listener on host"]
    listener -->|"docker exec -i"| bridge["gateway · mobile bridge"]
    web["Browser · localhost"] -->|"HTTP"| relay["gateway · web relay"]
    bridge -->|"mobile.sock"| agent["DeepSeek Harness"]
    relay -->|"harness.sock"| agent
    agent --> links["One Unix socket and<br/>work volume per worker"]
    links --> node["Node.js<br/>tools/node"]
    links --> python["Python<br/>tools/python"]
    links --> excel["Excel · Calc<br/>tools/excel"]
    links --> kali["Kali Linux<br/>tools/kali"]
    links --> browser["Chromium<br/>tools/browser"]
    classDef control fill:#e6eefb,stroke:#5a78a8,color:#1f3656
    class listener,bridge,relay,agent,links control
```

| Environment | Typical work | Included tools |
| --- | --- | --- |
| Harness | Download sources, build and install personal utilities | Git, curl, npm, GCC, CMake, Ninja |
| Node.js | Develop JavaScript, process JSON, build native code | Node.js 24, React, TypeScript, Vite, Vitest, jq |
| Python | Develop and test scripts in a persistent virtual environment | pip, Ruff, Black, mypy, Pylint, pytest |
| Excel | Workbooks, formula recalculation, PDF | openpyxl, pandas, LibreOffice Calc |
| Browser | Navigate sites, test a form, capture a page | Chromium, Playwright |
| Kali | Inspect files, extract PDF text, work with your own Android packages | file, Poppler, apktool, JADX, apksigner |

From Harness Bash, use `envtool search pdf` to find tools and `envtool info kali pdfinfo` to inspect one. General-purpose workers advertise programs on their PATH. A catalog entry helps discovery and does not grant or restrict permissions.

- **One file** — `envtool kali file demo.json -- -b` sends a temporary file through a Unix socket.
- **A project** — save `tools/python/app.py` and run `envtool python python -- app.py`. The Python worker sees the same file at `/work/app.py`.
- **Long output** — use `envtool history` and `envtool logs ID stderr`. The chat gets a preview. Complete streams stay in `.envtool/` and consume disk space.
- **Personal utilities** — put executables in `bin/` or install a trusted npm CLI with `npm install -g`. The user prefix is `packages/`. Both executable directories are on PATH.

The [DeepSeek Harness plugin](runtime/environment-plugin.mjs) exposes workers in new and resumed chats. The agent can discover commands, browse work directories, run tools and read job logs. Other clients can use the same operations through the `envtool` CLI.

## Using Chromium

The default `browser` worker runs headless Chromium with Playwright. The agent learns its actions from the live catalog. The Browser sidebar is still a separate, user-operated view.

```powershell
node manager.mjs tool browser open -- https://example.com
node manager.mjs tool browser snapshot
node manager.mjs tool browser screenshot
node manager.mjs tool browser reset
```

Use `envtool list browser` inside Harness to discover all actions. Use `envtool browser preview -- demo.html` for a self-contained file in `tools/browser/` with networking disabled. Screenshots and downloads persist in that directory. Each project shares one tab across conversations. Opening a new URL with `open` starts a fresh session.

### Optional sign-in

Console menu **B** edits the ignored `browser-cookies.local.json` on Windows. The [example](browser-cookies.example.json) groups sites by project. Enter only your own cookies for the exact HTTPS origin, without a trailing slash. Supply a name and value per cookie. Optional fields include `path`, `httpOnly`, `sameSite` and `expires` in Unix seconds. Secure is required. The manager never reads your browser profile.

```powershell
node manager.mjs cookies edit
node manager.mjs cookies load portal
node manager.mjs tool browser open -- https://portal.example.org portal
node manager.mjs cookies clear
```

The manager sends the selected block via stdin. Loading replaces the previous set. The signed-in browser permits connections only to that hostname. External sign-in flows and third-party assets may fail. **Every conversation in this project can act as the signed-in user.** Use a limited account. Clear blocks after use. Clearing closes the tab and drops in-memory blocks, leaving the Windows file, logs, screenshots and server-side session intact. `reset` closes the tab only. Keep the plaintext file outside imports and mounts. Set `BOX_COOKIE_FILE` to choose another location. Never paste secrets into chat or command arguments.

**Browser security** · Chromium's internal sandbox is disabled in this image. The container runs unprivileged with a read-only root and no external network interface. Use trusted sites and restrict destinations with [network.json](network.json). Page content and artifacts can expose sensitive information.

## Background jobs

```powershell
node manager.mjs tool run --background --timeout 14400 python python -- -u analysis.py
node manager.mjs tool jobs
node manager.mjs tool status ID
node manager.mjs tool logs ID --follow
node manager.mjs tool logs ID stderr --follow
node manager.mjs tool wait ID
```

Put the script in `tools/python/` first. Replace ID with the returned identifier. Console menu **J** manages jobs. The scheduler in Harness keeps the worker connection open across client exits. It queues tasks per worker and saves status in `.envtool/jobs/`. Use `cancel ID` to stop a job or `retry ID` to submit a new run using current inputs. Retry can repeat side effects. Arguments are retained only in memory for recent jobs. Stopping Harness or the worker can interrupt a job. Unfinished records are marked interrupted on startup and never replayed automatically.

On an idle default installation, run `node test/jobs.mjs`, `node test/browser.mjs` and `node test/browser-cookies.mjs`. These checks use synthetic data without model inference. The browser test replaces the active tab.

## Clean up completed work

Use **Очистить** in Jobs, Call history or Panel operations. Filter by age or open an individual record. The preview includes entries outside the displayed history window. The same actions are available under **D** in the console menu.

```powershell
node manager.mjs cleanup all
node manager.mjs cleanup history --days 30
node manager.mjs cleanup jobs --id UUID
node manager.mjs cleanup operations
```

These commands only preview. **Add `--apply` to permanently delete the selected records.** Reuse the preview timestamp with `--before ISO_TIMESTAMP` and keep any ID filter. The `jobs` scope removes completed jobs, their logs and retry state. The `history` scope removes summaries and stdout/stderr while preserving background job status. The `operations` scope clears completed actions in panel memory. The `all` scope combines them for the selected project. Running and queued jobs, project files, chats and cookies are preserved.

Inside Harness, `envtool cleanup jobs|history|all` manages the container records. Only the host manager can clear the panel's memory.

## Project snapshots

Open **Снапшоты** in the panel, choose a shared storage directory outside the folders mounted into Harness and select the whole project or individual components. For the CLI, supply an absolute host path.

```powershell
node manager.mjs snapshot storage 'D:\HarnessSnapshots'
node manager.mjs snapshot create --name 'Before upgrade' --env harness,python --protect
node manager.mjs snapshot tree
```

The manager pauses writers while archiving the selected volumes and resumes only the containers it paused. Process memory and host mounts are excluded. Archives are unencrypted. Keep storage private and import only trusted snapshots.

Stop the project before restoring to fresh volumes. You can clone a snapshot while the original project runs. Start restored projects through the panel or `node manager.mjs start` so the manager applies the volume mappings. See `node manager.mjs snapshot --help` for rollback, export, scheduling and retention.

## Configuration and trust boundaries

[How isolation works](docs/Isolation.en.md) traces a command across Unix sockets, maps every volume and shows how to verify the running containers with both download proxies disabled. An [offline edition](docs/Isolation.en.html) is included.

| Setting | What to change |
| --- | --- |
| [environments.json](environments.json) | Add or remove workers and control the separate Python package proxy |
| [network.json](network.json) | Choose `public`, `allowlist` or `off` for Harness and Chromium |
| [workspace.example.json](workspace.example.json) | Create an ignored `workspace.local.json` for Windows mounts. Read-only is the default |
| [limits.json](limits.json) | Adjust memory, CPU, timeouts, file limits and output previews |
| [System prompt](docs/System-Prompt.en.md) | Review the generated example. Edit the [template](runtime/instructions.md) and rebuild Harness to change it |

Run `node manager.mjs start` after configuration changes. For package changes, edit the appropriate file in [images](images), run `node manager.mjs build python` or the corresponding service name, then start again. Finish active jobs first.

**Network access is enabled by default.** Harness and Chromium can open outbound tunnels to public hostnames on port 443. This allows uploads as well as downloads. For sensitive projects set `mode` to `off` and set Python's `pypi` to `false`. Model requests still reach the configured host server. Keep secrets out of imports, which include hidden files. A writable Windows mount lets the agent change the original files.

Harness and the workers run without root, a Docker socket or a direct network interface beyond loopback. Harness can read every attached working directory. Containers share the Linux kernel. Use trusted code and dependencies. Windows menu **C** and the explicit `apply-wsl` command affect the shared WSL environment.

## Checks

```powershell
node test/config.mjs
node test/workspace.mjs
node test/network.mjs
node test/prompt.mjs
node test/panel.mjs
node test/cleanup.mjs
node test/snapshots.mjs
```

After building the default images, run `node test/plugin.mjs` and `node test/snapshots.mjs --docker`. Both checks use disposable containers without a model.

With the default project running, use `node test/harness.mjs`, `node test/smoke.mjs` and `node test/python.mjs` for integration checks. These commands do not generate model responses. The Russian [operations guide](GUIDE.ru.md) covers the menu, Android test, offline wheels, mount examples and troubleshooting. Open [Guide.html](Guide.html) locally for the formatted guide.
