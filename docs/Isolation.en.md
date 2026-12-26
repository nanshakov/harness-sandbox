# Isolation in Harness Sandbox

[Русский](Isolation.ru.md) · [README](../README.md) · [Operations guide in Russian](../GUIDE.ru.md)

**Can a Kali program read a Python file?** In the standard project, Kali has neither the Python working volume nor the socket that runs Python commands. Harness has both. It can read a Python result and send it to Kali. To understand the boundary, trace both direct connections and the data an intermediary can pass on.

The [HTML edition](Isolation.en.html) includes zoomable diagrams. Open it locally to read offline. Redrawing with [Mermaid](https://mermaid.js.org/config/usage.html) fetches the library from jsDelivr only on request.

This guide describes Docker Desktop running Linux containers on Windows. The examples use the built-in service names. Check the planned configuration with `node manager.mjs config` and the running containers with `docker inspect`.

> **For sensitive work**, use a distinct project name, attach only the files needed and disable both download proxies. The conversation can still reach the model server. The last section includes a working configuration and checks.

## 1. What the design protects

A Compose project owns the persistent state. It has one Harness and one container per attached environment. Jobs in an environment share a user and working directory. Opening a new chat preserves access to those files.

| Goal | Enforcement | Residual access |
| --- | --- | --- |
| Keep workers from calling each other directly | Separate network namespaces and volumes. No peer socket mounts | Harness can pass data in either direction |
| Limit changes to Windows | No Windows directories attached by default. No Docker API mount | An explicit `rw` mount permits changes to originals |
| Protect installed system files | Read-only root filesystem, UID 1000 and dropped Linux capabilities | Tools and dependencies in writable work volumes can change and run |
| Keep the model key out of workers | The key file lives on the gateway's temporary filesystem | Harness can make permitted requests using the key |
| Limit outgoing connections | Loopback for Harness and workers. A networked gateway exposes specific channels | Public connections from Harness and Python access to PyPI are enabled by default |

**Trust assumptions.** The Windows owner and Docker administrator control images, mounts and volumes. The manager, gateway, Harness, browser and model server handle sensitive data. A compromised Harness can affect every workspace it sees. Docker administrators can access volumes outside the application. Containers share the Linux kernel. For deliberately hostile code or mutually untrusted users, use a stronger boundary such as a disposable VM without private data. See [Docker Engine security](https://docs.docker.com/engine/security/).

## 2. Why Unix domain sockets

Running a Python test requires a way to ask a worker to start a process. Container lifecycle operations stay with the Windows manager. The agent connects to an application service inside the worker.

```mermaid
flowchart TB
    H["Harness"]:::core
    H -->|"envtool python …"| R["python-rpc · rpc.sock"]:::worker
    H <-->|"tools/python/"| W["python-work"]:::edge
    R -->|"HTTP · Unix socket"| P["python-tools"]:::core
    W <-->|"/work/"| P
    classDef core fill:#d3f0e9,stroke:#167662,color:#0a453e,stroke-width:2px
    classDef edge fill:#fff0d6,stroke:#b3701f,color:#66410c
    classDef worker fill:#e7effc,stroke:#5273a1,color:#163563
```

A pathname Unix domain socket is a local connection endpoint in the Linux kernel. Python sees `/links/tools/rpc.sock` and Harness sees `/links/tools/python/rpc.sock`. Both names refer to the same socket. A bidirectional byte stream carries the request and response. The socket file does not store their contents. Removing the container breaks live connections. At startup the listener removes any stale socket name and binds a new endpoint.

**Why this transport fits**

- A volume can grant access to one service. Workers need no common IP network, published ports or service discovery through network DNS.
- A local request with arguments and output streams needs no SSH daemon, login accounts or SSH key management. A remote deployment would require a different, authenticated transport.
- The Docker Engine socket controls containers. The project keeps it out of the agent. The HTTP service behind `rpc.sock` exposes a tool catalog and command execution.

**Why a read-only mount still permits execution.** The worker creates the socket on a writable volume. Harness mounts the socket directory read-only, so it cannot unlink or replace that directory entry through the mount. Linux checks directory traversal and write permission on the socket object when connecting. Once connected, both endpoints can send bytes. Mounting the directory `ro` does not filter HTTP methods.

The protocol has no per-user token, chat identity or encryption of its own. Any process with access to the socket and sufficient permissions can call it. Shared UID 1000 makes communication possible. Selective mounts determine which workers can reach which endpoints. See [unix(7)](https://man7.org/linux/man-pages/man7/unix.7.html), [relay.mjs](../runtime/relay.mjs) and [rpc.mjs](../runtime/rpc.mjs).

## 3. Connection map

```mermaid
flowchart TB
    B["Windows browser"]:::edge -->|"127.0.0.1 · Docker port"| G["Gateway · 3082"]:::core
    B -->|"127.0.0.1 · 47832"| UI["Local panel"]:::edge
    UI -->|"manager.mjs"| D["Docker Compose"]:::core
    G -->|"harness.sock"| H["Harness · 3080"]:::core
    H -->|"strata.sock"| G
    G -->|"8091"| M["Model server"]:::edge
    H -->|"node-rpc"| N["Node.js"]:::worker
    H -->|"python-rpc"| P["Python 3.11"]:::worker
    H -->|"excel-rpc"| EX["Excel · Calc"]:::worker
    H -->|"kali-rpc"| K["Kali Linux"]:::worker
    H -->|"browser-rpc"| A["Playwright · Chromium"]:::worker
    A -->|"egress · HTTPS"| G
    classDef core fill:#d3f0e9,stroke:#167662,color:#0a453e,stroke-width:2px
    classDef edge fill:#fff0d6,stroke:#b3701f,color:#66410c
    classDef worker fill:#e7effc,stroke:#5273a1,color:#163563
```

Loopback listeners inside Harness serve the web UI (3080), DSH Mobile (3081), the model relay (8091) and the optional proxy (8138). Python and Excel have a separate PyPI channel. Arrows point from the initiating side. Replies use the same connection.

| Volume | Socket creator or data owner | Other access |
| --- | --- | --- |
| `node-home` | Harness, `/home/node` with history, tools and logs | No other project container receives this volume |
| `<box>-work` | Worker at `/work` | Harness at `tools/<box>`, writable on both ends |
| `<box>-rpc` | Worker at `/links/tools/rpc.sock` | Harness mounts `/links/tools/<box>` as `ro` |
| `node-web` | Harness at `/links/web/harness.sock` and `/links/web/mobile.sock` | Gateway, `ro` |
| `model` | Gateway at `/links/model/strata.sock` | Harness, `ro` |
| `egress` | Gateway at `/links/egress/proxy.sock` | Harness and Chromium, `ro` unless mode is `off` |
| `npm` | Gateway at `/links/npm/proxy.sock` | Workers allowed to reach npm, `ro` |
| `pypi` | Gateway at `/links/pypi/proxy.sock` | Python and Excel with `pypi: true`, `ro` |

Here `<box>` is a name in [environments.json](../environments.json). Docker prefixes volume names with the Compose project. The gateway has no work volume mounts, although it carries web UI and model traffic.

### Browser and background job boundaries

The Windows browser displays the chat. The separate [Chromium service](../runtime/browser.mjs) accepts a small set of Playwright actions over its RPC socket. It exposes no shell or debugging port. Its temporary profile uses a 768 MiB tmpfs with 256 MiB configured for shared memory. The internal Chromium sandbox is disabled. The outer container restrictions still apply. Treat untrusted sites as a risk.

The host manager sends user-selected cookie blocks by stdin to an admin client inside the browser container. Its private socket stays in /tmp. The browser reuses the gateway policy and restricts a signed-in session to one hostname. Every conversation in a project can use a loaded block. Clear it with `node manager.mjs cookies clear`. The plaintext source file and captured output persist. Avoid including the file in mounts or imports.

The [scheduler](../runtime/jobs.mjs) owns the worker connection for background commands. Disconnecting the CLI leaves it running. Cancelling closes the worker connection. The project keeps status and output on disk. A stopped Harness cannot resume a running process and marks unfinished entries interrupted after startup. Repeating a job requires explicit action.

### Local administration

The authenticated [path picker](../panel/paths.mjs) can list local directory and file names accessible to the panel's OS account. The listing endpoint returns names and directory navigation metadata. It does not read file contents or create directories. Choosing a path fills a form. Imports, exports, storage configuration and mounts use their own actions and validation. The build source picker uses the selected container volume and returns a relative path.

The [control panel](../panel/server.mjs) runs on the host as your OS user. It listens on 127.0.0.1:47832 by default, independently of the Docker gateway. The launcher passes a random session key in a URL fragment. The tab removes the fragment and keeps the key in session storage. The API checks the host, origin and bearer token. Don't share the launch URL, expose the port or mount the user's .harness-panel directory.

The [action dispatcher](../panel/actions.mjs) runs predefined commands without a host shell. Access still grants substantial control over Docker, host imports, writable mounts and project configuration. A separate [cleanup routine](../runtime/cleanup.mjs) removes completed records from the selected project after confirmation. The panel retains its own operation history in memory, which you can clear separately. Neither action removes saved page captures, cookies or chat data.

The [DSH plugin](../runtime/environment-plugin.mjs) registers a dedicated prompt section and six environment tools. They invoke `envtool` through the built-in Bash tool inside Harness. The plugin receives no Docker socket and exposes no snapshot administration commands.

## 4. Trace a command end to end

Assume `demo.json` exists in the Harness workspace. From Bash in `/home/node/workspace`, run

```bash
envtool node jq demo.json -- -c .workers
```

```mermaid
sequenceDiagram
    participant H as Harness
    participant E as envtool
    participant W as node-tools
    participant T as jq
    H->>E: demo.json
    E->>W: GET /tools
    W-->>E: Catalog
    E->>W: POST /run/jq
    W-->>E: start · ID
    W->>T: spawn(argv)
    T-->>W: stdout / stderr
    W-->>E: NDJSON · Base64
    W-->>E: end · exitCode
    E-->>H: Summary and log paths
```

1. **Discovery.** The [catalog](../runtime/catalog.mjs) scans executable names on PATH and package metadata without running every program with `--help`. Harness queries `GET /tools` on startup. Search and info use `/tools?q=...` and `/tools/NAME`. A changed Python `.venv/bin` directory timestamp prompts a refresh on the next request.
2. **File selection.** [envtool](../runtime/envtool.mjs) separates the executable, optional file and arguments after `--`. The client resolves the path with `realpath`, checks that it is under the workspace, opens with `O_NOFOLLOW` on the final component and checks the open file's type and size. These checks cover this upload operation. Bash has its own file access rules.
3. **Transport.** The client sends `POST /run/jq` through `node-rpc` with the file bytes as the body. Headers `Content-Length`, `x-envtool-file`, `x-envtool-argv` and optional `x-envtool-timeout` specify size, presence of a file, a Base64URL-encoded JSON argument array and a timeout. Encoding provides no secrecy.
4. **Execution.** The [worker](../runtime/worker.mjs) validates the catalog entry, arguments, size and free slots. It creates `/work/.tmp/job-…/input`, replaces a standalone `{file}` or appends the path. It spawns with `cwd=/work`, `shell: false`, ignored stdin and a limited environment. `TMPDIR` points to the job directory.
5. **Output.** The response starts with a job ID in a `start` record. NDJSON lines carry channel names and Base64 chunks. An `end` record gives the exit code and duration. The [log client](../runtime/joblog.mjs) stores the two byte streams separately. Slow disk writes slow down reads. The chat receives a short summary.
6. **Completion.** A `finally` block attempts to remove the job directory. Crashes can leave data on the persistent volume. Exit 124 with `timeout` indicates a timer expired. An interrupted stream after logging begins can produce exit 126 with `incomplete: true`. HTTP 413 indicates an oversized upload, 429 a busy worker.

**Execution boundary.** Passing an argument array prevents implicit shell parsing of those arguments by the worker. Calling an interpreter such as `sh` or `python` still allows code execution with the worker's permissions. The catalog describes command names. There is no separate per-command sandbox. Other processes under the same user can access shared worker files.

## 5. Process controls

The manager combines [compose.yaml](../compose.yaml), [worker.yaml](../worker.yaml) and the graph generated by [environments.mjs](../environments.mjs). It adds volumes and sockets, reads [limits.json](../limits.json) and passes the numeric settings as `BOX_LIMITS`. Windows mounts are added separately. Running `docker compose config` against the base file alone shows only part of the project.

| Setting | Effect and scope |
| --- | --- |
| `network_mode: none` | [Loopback only](https://docs.docker.com/engine/network/drivers/none/) for Harness and workers. Filesystem sockets and local relays still work. The gateway has a normal Docker network |
| `user: 1000:1000`, `cap_drop: ALL` | Services start without root or additional Linux capabilities. Ordinary file ownership rights still apply |
| `no-new-privileges:true` | The [kernel](https://docs.kernel.org/userspace-api/no_new_privs.html) prevents gaining privileges through program execution, including setuid. Existing permissions remain |
| `read_only: true` | The root filesystem is read-only. Explicit volumes, tmpfs and writable mounts have independent modes |
| `/tmp` | A 160 MiB tmpfs (768 MiB in Chromium) with `nosuid,nodev`. Harness uses `exec` for native modules. Gateway and workers use `noexec`. Interpreters can read scripts. Worker commands use a separate on-disk `TMPDIR` under `/work` |
| `init: true` | A small init process handles signals and reaps children. Jobs still share a container |

The Harness `workspace-write` setting adds tool restrictions within a session. Choose `/home/node/workspace` as the root so it includes `tools/` and `.envtool/`. System instructions describe desired behavior. Linux permissions still apply when instructions change.

### Resources and failure behavior

These are the shipped defaults. Use `node manager.mjs limits` to see your own values.

| Settings | Defaults and scope |
| --- | --- |
| `harnessMiB`, `workerMiB`, `gatewayMiB` | 3072 MiB for Harness, 3072 per worker, 768 for the gateway. Individual ceilings do not reserve memory for the stack or model |
| `cpuCores`, `pids` | Each container gets up to 2 CPUs and 192 tasks including threads. Builds may fail at the limit |
| `parallelJobs`, `toolSeconds` | One job per worker, 7200 seconds of execution after upload. Other workers can run concurrently |
| `bashSeconds`, `bashMaxSeconds` | 7260 and 86400 seconds for Harness Bash. `envtool --timeout 0` disables only the worker timer. On timeout or disconnect the worker attempts to terminate the process group |
| `uploadMiB`, `uploadSeconds`, `argCount`, `argKiB` | One temporary file up to 64 MiB, 300 seconds to receive the HTTP request, up to 128 arguments and 6 KiB for the argument JSON |
| `workerConnections`, `gatewayConnections`, `relayConnections` | 12 connections per worker, 12 each for the model API and PyPI, 80 per relay and for the Harness proxy. `upstreamSeconds` sets a 600-second idle timeout |
| `previewKiB`, `historyRows` | First 8 KiB per stream and 30 history entries per listing. Setting `previewKiB: 0` hides the preview but retains the full output |

Docker log rotation via `dockerLogMiB × dockerLogFiles` (4 MiB × 2) applies to container logs. The project sets no disk quota for `.envtool`, workspaces, caches or virtual environments. Stopping services preserves volumes. Monitor available space. The agent can edit its logs, so they cannot provide independent audit evidence. [Docker resource limits](https://docs.docker.com/engine/containers/resource_constraints/) share the overall WSL budget. Menu **C** and `apply-wsl` affect other WSL projects.

## 6. Where data can persist

- **Import with 5.** The manager sends a file or directory once to the Harness volume. Hidden files including `.env` and `.git` can come with it. There is no automatic synchronization with Windows.
- **Mount with P.** In `workspace.local.json`, specify an existing absolute path and an alias under `host/` as in the [example](../workspace.example.json). The default `ro` protects the original from writes through that mount. Its contents can still be read and forwarded. Use a separate empty `rw` directory for results. See the [implementation](../workspace.mjs) and [Docker bind mounts](https://docs.docker.com/engine/storage/bind-mounts/).
- **Persistent exchange.** Python sees `tools/python/app.py` as `/work/app.py`. Changes are immediately visible at both ends. The temporary upload limit does not apply. Files in `.home`, `.venv` and installed executables can affect future runs.
- **Lifecycle.** [Named volumes](https://docs.docker.com/engine/storage/volumes/) survive container recreation. Removing a worker from the configuration leaves its volumes behind. Reusing the name can bring back the old files. Switching projects leaves the previous one running. Two checkouts using the same project name can target the same Docker resources. Use distinct `BOX_PROJECT` values and verify the selected name.
- **Reuse.** Treat conversations, command output, caches, temporary files and build artifacts as sensitive. Review links and programs on PATH. Only add trusted images and build instructions. Runtime container controls do not govern [Dockerfile](../Dockerfile) build steps.

### Snapshots and archive access

The [snapshot manager](../snapshots/manager.mjs) runs on the host. Choose private storage outside mounted directories. Even with chat history excluded, archives can contain secrets from workspace files. Pausing writers does not capture process memory. Finish critical writes before taking a snapshot.

Restoring switches the stopped project to fresh volumes. The previous volumes remain available for rollback and survive archive deletion. Preserve `.local/snapshots/projects` and start the project through the manager so it reads the volume mappings.

## 7. Gateway and access controls

### Browser login

Docker publishes gateway port 3082 on a dynamic port at Windows `127.0.0.1`. The gateway listens internally on `0.0.0.0:3082`. Other containers on the gateway network may reach that listener. Keep token authentication, avoid attaching unrelated services and check [Docker's caveat for versions before 28.0.0](https://docs.docker.com/engine/network/port-publishing/) about loopback publication and local network peers.

The [agent](../runtime/agent.mjs) stores the login token at `/tmp/harness-token` with mode 0600. The manager opens a tokenized URL and checks for a session cookie. Protect the URL, browser history and session. Mode 0600 does not separate processes sharing a UID. The Browser tab loads pages on the user's browser side, outside the proxy for Harness commands.

### Model calls

The [manager](../manager.mjs) reads `STRATA_API_KEY` or `STRATA_KEY_FILE` and sends the value over stdin to `/tmp/strata.key` on gateway tmpfs with mode 0600. The manager supplies the key again after a gateway stop. The local adapter inside Harness uses the placeholder `local-gateway`.

The [gateway](../runtime/gateway.mjs) rebuilds headers and forwards only `GET /v1/models` and `POST /v1/chat/completions` over HTTP to the fixed destination `host.docker.internal:8091`. The caller cannot supply a different upstream. A process with access to this channel can consume model resources and submit text. The model server and its logs are outside this isolation boundary. Mode `off` leaves the model channel in place.

### Downloads and packages

```mermaid
flowchart TD
    H["Harness · 8138"]:::core -->|"public / allowlist"| E["egress"]:::worker
    A["Chromium"]:::core -->|"public / allowlist"| E
    P["Python / Excel · 8137"]:::core -->|"pypi = true"| Y["pypi"]:::worker
    N["npm"]:::core -->|"registry.npmjs.org"| G
    E --> G{"Host and port 443 allowed?"}:::core
    Y --> G
    G -->|"Yes"| D{"All DNS IPv4 addresses allowed?"}:::core
    G -->|"No"| X["403"]:::edge
    D -->|"No"| X
    D -->|"Yes"| C["Tunnel to validated IP"]:::worker
    classDef core fill:#d3f0e9,stroke:#167662,color:#0a453e,stroke-width:2px
    classDef edge fill:#fff0d6,stroke:#b3701f,color:#66410c
    classDef worker fill:#e7effc,stroke:#5273a1,color:#163563
```

The [network policy](../runtime/network.mjs) and [proxy](../runtime/egress.mjs) handle HTTP CONNECT. The destination must be a hostname on port 443. Mode `allowlist` requires an exact name match. The gateway asks DNS for IPv4 addresses, rejects the whole answer if any address is forbidden and connects to a validated IP without a second lookup. The filter blocks loopback, private and special ranges, and Windows interface addresses captured when the configuration was generated. Reapply settings after switching networks.

| Selection | Access |
| --- | --- |
| [network.json](../network.json) → `public` | Default. Public domains are eligible. The `domains` array has no restricting effect in this mode |
| `allowlist` | Exact hosts from a nonempty lowercase list. Include any separate mirror and redirect hosts |
| `off` | Harness receives no `egress` mount or relay on 8138 |
| [environments.json](../environments.json) → `python.pypi` | Independent Python channel. With `true`, only `pypi.org` and `files.pythonhosted.org` are eligible. With `false`, the worker receives no PyPI socket and sets `PIP_NO_INDEX=1`. Local wheels remain in `/opt/wheels` |

**What the proxy checks.** It checks the requested CONNECT destination. It does not decrypt the stream or validate URLs, contents, transfer direction, the name inside TLS or package provenance. Clients are responsible for certificate validation. One IP can serve multiple sites. An allowed connection can send data out. These checks do not provide data loss prevention. A rejected destination returns HTTP 403. A DNS or connection failure before the tunnel opens returns 502.

### How a change affects access

For example, an `allowlist` containing only `registry.npmjs.org` will reject a GitHub download through this proxy. If Python retains `pypi: true`, its independent channel remains available. A Windows directory attached as `ro` can still supply data for a model request. Check each of these capabilities separately.

### DSH Mobile on a trusted LAN

The [local panel](../panel/mobile.mjs) can open one additional listener. The owner chooses a private IPv4 on the computer and confirms the project. The default is off. Unlike Docker's loopback web publication, this endpoint is visible to the selected subnet. The panel never changes the firewall.

```mermaid
flowchart TB
    A["DSH Mobile"] -->|"LAN · TCP 47833"| B["Host · selected private IPv4"]
    B -->|"GET /v1/lan · WebSocket"| C["Gateway · fixed stdio process"]
    C -->|"mobile.sock"| D["DSH Mobile plugin · loopback 3081"]
    D --> H["DeepSeek Harness"]
    U["Owner · loopback 47832"] -->|"Local API"| P["Panel"]
    P -->|"Enable / disable"| B
    P -->|"Pair or revoke locally"| H
```

The host checks the source subnet, the Host header, the exact upgrade path and the absence of a browser Origin. It starts a [fixed gateway process](../runtime/mobile-pipe.mjs) over Docker exec. The process opens the Unix socket, builds a new WebSocket handshake and transports the plugin's encrypted protocol. It cannot route an arbitrary HTTP request. No extra Docker port is published. The plugin and the [pairing helper](../runtime/mobile-command.mjs) run inside Harness. The helper uses DSH's local login and returns a PNG with the selected host address, without exposing DSH's web login. The plugin handles device authentication. Cloud relay, P2P and external push are disabled.

Treat a paired phone as an operator of the entire project. Only scan the QR on your own phone. A hidden code stays valid for up to five minutes until used. Closing the panel server disconnects all phones. The listener also closes on address or container changes. Simply closing a tab keeps it running. Disabling access preserves the device records in the Harness home volume. Revocation in plugin 3.8.0 resets all paired devices and rotates the key. Restoring or cloning a snapshot may bring back older credentials. Check the device list before enabling access.

Use `mobilePort` for the TCP port. `mobileConnections` bounds concurrent sockets and new upgrade attempts per `mobileHandshakeSeconds`. The latter also limits the initial connection. The [mobile integration test](../test/mobile.mjs) uses a disposable Harness and gateway and the plugin's own client library. It decodes the QR, tests a real session, disconnects, reconnects and revokes devices without starting a model. Run it with an explicit private IPv4 as described in the [operations guide](../GUIDE.ru.md). Check connectivity from a physical phone separately.

### Request a worker from chat

Ask “Use environment_create to request a worker named viz, based on python, with the Debian package graphviz for order diagrams. Report the request ID and stop.” In the project panel open **Программы → Harness → Запросы агента → Рассмотреть**. Review the project, name, base, purpose and packages. Reject the request or save your work and approve. If jobs are active, wait for them to finish and approve again.

Builder uses one of `python`, `node`, `excel`, `office` or `media` and optional APT packages. It tests the image, attaches a private work volume and a Unix socket, then recreates Harness. Adding Node also reconnects Chromium for previews. Unsaved processes and open pages can be lost. Chats and volume data persist. Reopen Harness, re-enable mobile access if needed and ask “Check the ID with environment_packages, list environments and run dot -V in viz.”

The project stores this worker locally. The shared `environments.json` stays unchanged. System policy can deny requests. Approval is always required. The request cannot specify a Dockerfile, image, host path or network access. Docker may use the network during the build. Runtime proxy access requires separate configuration.

### Workspaces and installation privileges

The file manager acts with the host's Docker privileges. Limit writable Windows mounts to paths you intend to change. Named workspaces share a Harness and agent privileges. Short chats have independent histories and can share files. Skills in ZIP archives supply instructions, so review their contents. An agent's package requests can require approval, but a worker can run other code under its own UID. The host builds system packages into new images. Review the source and build steps before approval. Excel runs Python and headless Calc in a dedicated worker. Node.js can share a preview socket with Chromium without exposing a development port to the LAN.

## 8. Hands-on check without a model

Open a new PowerShell window in the repository root. You need Node.js and Docker Desktop running Linux containers. Use an unused project name. This example uses `review`. If you change it, also change `harness-sandbox-review` in the Docker commands. The first image build may download dependencies.

### Step 1. Inspect the plan

```powershell
$env:BOX_PROJECT = 'review'
$env:BOX_NETWORK = 'examples/network.off.json'
$env:BOX_ENVIRONMENTS = 'examples/environments.no-pypi.json'
$env:BOX_WORKSPACE_CONFIG = 'examples/workspace.empty.json'
Remove-Item Env:STRATA_API_KEY, Env:STRATA_KEY_FILE -ErrorAction SilentlyContinue
node manager.mjs mounts
node manager.mjs config
```

[Mode off](../examples/network.off.json), [three workers without PyPI](../examples/environments.no-pypi.json) and [empty mounts](../examples/workspace.empty.json) are selected only for this shell. Removing environment variables affects the current PowerShell process. The key file stays in place. Review `config` output before sharing it because it may contain Windows paths and interface addresses.

Expect five services. Four should have `network_mode: none`. Python should have `PIP_NO_INDEX=1`. There should be no `egress` or `pypi` volume sources. This is the plan for the next start. Existing containers retain their previous configuration until you apply it.

### Step 2. Inspect running permissions

```powershell
node manager.mjs start
$ids = docker ps -q --filter 'label=com.docker.compose.project=harness-sandbox-review'
if (-not $ids) { throw 'No running review containers' }
docker inspect --format '{{.Name}} {{.Config.User}} {{.HostConfig.NetworkMode}} rootRO={{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}}' $ids
docker inspect --format '{{.Name}} {{range .Mounts}}{{println .Destination .RW}}{{end}}' $ids
docker compose -p harness-sandbox-review port gateway 3082
docker compose -p harness-sandbox-review exec -T harness sh -c 'id && ls /sys/class/net && grep -E "CapEff|NoNewPrivs" /proc/self/status'
```

Wait for `start` to complete successfully. The manager checks web login and queries the model catalog. An unavailable server on 8091 is fine. Skip menu **M** and any test with `--model`.

| Observation | Expected result |
| --- | --- |
| First `inspect` | All five services show `1000:1000`, `rootRO=true`, `[ALL]` and `no-new-privileges:true`. Only the gateway joins the Compose network |
| Second `inspect` | Each worker has only `/work` and `/links/tools` as named volume mounts. Harness shows `false` for RW on `/links/tools/node` and `true` for its `tools/node` workspace. No Docker socket or Windows bind mounts |
| Published port | `127.0.0.1` and a dynamic port. If you see `0.0.0.0` on the Windows side, investigate the publication settings first |
| Process inside Harness | UID and GID 1000, only `lo`, all-zero `CapEff` and `NoNewPrivs` equal to 1 |

### Step 3. Exercise the boundary

```powershell
node manager.mjs tool node node -- --version
node test/config.mjs
node test/workspace.mjs
node test/network.mjs
node test/prompt.mjs
node test/harness.mjs
node test/smoke.mjs
node test/python.mjs
```

The Node.js version and `exitCode` 0 show that a command works through the read-only socket directory. The [network test](../test/network.mjs) uses simulated DNS answers, including mixed public and private results. The [Harness test](../test/harness.mjs) checks that the proxy is absent in `off` mode. The [integration test](../test/smoke.mjs) exercises access checks, large output, error codes and timeouts. The [Python test](../test/python.mjs) creates a temporary environment and installs a local wheel. Jobs leave log entries.

If results differ, first check the project name, `BOX_*` environment variables, images and whether the configuration was applied. If access is broader than expected, stop the test project and investigate before attaching personal data. For a path error, check the session root and the mount mode first.

```powershell
node manager.mjs stop
```

Close the test PowerShell window. Stopping preserves `review` data. A successful test covers specific properties of the tested configuration. Repeat the checks after changing images, mounts, network policy or Docker versions.
