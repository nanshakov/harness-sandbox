# Harness Sandbox

**English** · [Русский](README.ru.md) · [Isolation guide](docs/Isolation.en.md) · [Руководство](GUIDE.ru.md)

Run one DeepSeek Harness chat with separate Node.js, Python 3.11 and Kali Linux containers on Windows. The agent can discover installed commands, pass a file to a worker, build a project and read the complete output of a long job. Each project keeps its own chat history, tools and working files in Docker volumes.

For example, ask the agent to identify a file in Kali, extract fields with `jq` in Node.js and write a Python validation script. All three steps stay in one conversation. You can also run the same tools from PowerShell without loading a model.

## Try it without a model

You need Windows, PowerShell, Docker Desktop running Linux containers with Compose v2, and Node.js 22.20 or newer. The first build downloads packages and requires several GB of disk space. Run these commands in PowerShell.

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

To use the Windows menu, run `.\Start.bat` from the same shell and choose **1**. The optional **M** action uses [start-model.ps1](start-model.ps1) to start an already prepared Strata model. Set `MODEL_ID`, `STRATA_DATA_DIR` and credentials in PowerShell, plus `STRATA_CMD` if needed. Skip **M** when the server is already running.

## How a job runs

```text
Browser on Windows ── loopback ── Gateway ── local model API
                                     │
                                Unix sockets
                                     │
                              DeepSeek Harness
                          /home/node/workspace
                         ┌───────────┼───────────┐
                     tools/node  tools/python  tools/kali
                         │           │           │
                       Node.js    Python 3.11    Kali
                       /work        /work       /work
```

| Environment | Typical work | Included tools |
| --- | --- | --- |
| Harness | Download sources, build and install personal utilities | Git, curl, npm, GCC, CMake, Ninja |
| Node.js | Develop JavaScript, process JSON, build native code | Node.js 24, npm, jq, g++, make |
| Python | Develop and test scripts in a persistent virtual environment | pip, Ruff, Black, mypy, Pylint, pytest |
| Kali | Inspect files, extract PDF text, work with your own Android packages | file, Poppler, apktool, JADX, apksigner |

From Harness Bash, use `envtool search pdf` to find tools and `envtool info kali pdfinfo` to inspect one. Workers advertise programs on their PATH. A catalog entry helps discovery and does not grant or restrict permissions.

- **One file** — `envtool kali file demo.json -- -b` sends a temporary file through a Unix socket.
- **A project** — save `tools/python/app.py` and run `envtool python python -- app.py`. The Python worker sees the same file at `/work/app.py`.
- **Long output** — use `envtool history` and `envtool logs ID stderr`. The chat gets a preview. Complete streams stay in `.envtool/` and consume disk space.
- **Personal utilities** — put executables in `bin/` or install a trusted npm CLI with `npm install -g`. The user prefix is `packages/`. Both executable directories are on PATH.

## Configuration and trust boundaries

[How isolation works](docs/Isolation.en.md) traces a command across Unix sockets, maps every volume and shows how to verify the running containers with both download proxies disabled. An [offline edition](docs/Isolation.en.html) is included.

| Setting | What to change |
| --- | --- |
| [environments.json](environments.json) | Add or remove workers and control the separate Python package proxy |
| [network.json](network.json) | Choose `public`, `allowlist` or `off` for Harness downloads |
| [workspace.example.json](workspace.example.json) | Create an ignored `workspace.local.json` for Windows mounts. Read-only is the default |
| [limits.json](limits.json) | Adjust memory, CPU, timeouts, file limits and output previews |
| [System prompt](docs/System-Prompt.en.md) | Review the generated example. Edit the [template](runtime/instructions.md) and rebuild Harness to change it |

Run `node manager.mjs start` after configuration changes. For package changes, edit the appropriate file in [images](images), run `node manager.mjs build python` or the corresponding service name, then start again. Finish active jobs first.

**Network access is enabled by default.** Harness can open outbound tunnels to public hostnames on port 443. This allows uploads as well as downloads. For sensitive projects set `mode` to `off` and set Python's `pypi` to `false`. Model requests still reach the configured host server. Keep secrets out of imports, which include hidden files. A writable Windows mount lets the agent change the original files.

Harness and the workers run without root, a Docker socket or a direct network interface beyond loopback. Harness can read every attached working directory. Containers share the Linux kernel. Use trusted code and dependencies. Windows menu **C** and the explicit `apply-wsl` command affect the shared WSL environment.

## Checks

```powershell
node test/config.mjs
node test/workspace.mjs
node test/network.mjs
node test/prompt.mjs
```

With the default project running, use `node test/harness.mjs`, `node test/smoke.mjs` and `node test/python.mjs` for integration checks. These commands do not generate model responses. The Russian [operations guide](GUIDE.ru.md) covers the menu, Android test, offline wheels, mount examples and troubleshooting. Open [Guide.html](Guide.html) locally for the formatted guide.
