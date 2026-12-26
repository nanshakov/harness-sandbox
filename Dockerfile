ARG TOOL_BASE=node:24-trixie-slim
FROM node:24-trixie-slim AS base
RUN install -d -o 1000 -g 1000 /links/web /links/model /links/tools /home/node/workspace

FROM base AS dsh
WORKDIR /opt/harness
RUN --mount=type=cache,target=/root/.npm \
    npm install --no-audit --no-fund --ignore-scripts --fetch-retries=3 @deepseek-ai/dsh@0.3.0-rc.4

FROM base AS node-tools
COPY images/node.txt /opt/packages.txt
RUN apt-get -o Acquire::Retries=3 update && \
    xargs apt-get install -y --no-install-recommends </opt/packages.txt && \
    rm -rf /var/lib/apt/lists/*

FROM kalilinux/kali-rolling AS kali-tools
COPY --from=base /usr/local/ /usr/local/
COPY images/kali.txt /opt/packages.txt
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    apt-get -o Acquire::Retries=3 update && \
    apt-cache dumpavail | sed -n 's/^Package: //p' | LC_ALL=C sort -u > /opt/kali-packages.txt && \
    test -s /opt/kali-packages.txt && \
    DEBIAN_FRONTEND=noninteractive xargs apt-get -o Acquire::Retries=4 install -y --no-install-recommends libstdc++6 ca-certificates </opt/packages.txt && \
    rm -rf /var/lib/apt/lists/* && \
    useradd --uid 1000 --create-home --shell /bin/bash node && \
    install -d -o 1000 -g 1000 /links/web /links/model /links/tools /home/node/workspace && node -v

FROM base AS gateway
RUN install -d -o 1000 -g 1000 /links/pypi /links/egress /links/npm
COPY runtime/mobile-pipe.mjs runtime/generation.mjs runtime/gateway.mjs runtime/network.mjs runtime/egress.mjs runtime/relay.mjs runtime/limits.mjs /opt/box/
USER 1000:1000
CMD ["node", "/opt/box/gateway.mjs"]

FROM dsh AS harness
COPY images/harness.txt /opt/harness-packages.txt
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive xargs apt-get install -y --no-install-recommends </opt/harness-packages.txt && \
    rm -rf /var/lib/apt/lists/* && install -d -o 1000 -g 1000 /links/egress
ENV PATH="$PATH:/home/node/workspace/bin:/home/node/workspace/packages/bin:/home/node/workspace/packages/pip/bin" \
    NPM_CONFIG_PREFIX=/home/node/workspace/packages \
    NPM_CONFIG_CACHE=/home/node/workspace/.cache/npm \
    XDG_CACHE_HOME=/home/node/workspace/.cache \
    NPM_CONFIG_AUDIT=false NPM_CONFIG_FUND=false
RUN --mount=type=cache,target=/root/.npm \
    npm install --prefix /opt/harness/mobile --no-audit --no-fund --ignore-scripts --legacy-peer-deps --fetch-retries=3 @dsh-mobile/mobile-remote@3.8.0
COPY runtime/worker-guard.c /opt/box/
RUN cc -O2 -Wall -Wextra -Werror -o /opt/box/worker-guard /opt/box/worker-guard.c
COPY runtime/ /opt/box/
RUN chmod 755 /opt/box/envtool.mjs && ln -s /opt/box/envtool.mjs /usr/local/bin/envtool
ENV HOME=/home/node DSH_HOME=/home/node/.dsh
USER 1000:1000
WORKDIR /home/node/workspace
CMD ["node", "/opt/box/agent.mjs"]

# Workers never include the Harness package or its configuration.
FROM node-tools AS node-runner
LABEL io.harness.package-base=node-worker
RUN install -d -o 1000 -g 1000 /work && usermod -d /work/.home node
COPY runtime/worker.mjs runtime/package*.mjs runtime/limits.mjs runtime/catalog.mjs runtime/space-paths.mjs runtime/relay.mjs runtime/rpc.mjs runtime/ready.mjs /opt/box/
USER 1000:1000
WORKDIR /work
CMD ["node", "/opt/box/worker.mjs"]

FROM node-runner AS node-react-deps
USER 0:0
WORKDIR /opt/react
COPY images/react/package*.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-fund --no-audit --ignore-scripts --fetch-retries=3 && \
    install -d -o 1000 -g 1000 /links/preview && \
    for cmd in vite vitest tsc tsserver eslint prettier; do ln -s /opt/react/node_modules/.bin/$cmd /usr/local/bin/$cmd; done

FROM node-react-deps AS node-worker
COPY images/react/ ./
COPY --chmod=755 images/web-init.mjs /usr/local/bin/web-init
RUN ln -s /opt/react/server.mjs /usr/local/bin/web-preview && chmod 755 /opt/react/server.mjs
USER 1000:1000
WORKDIR /work

# Optional profiles are built only when explicitly added to environments.json.
FROM node-runner AS office-worker
LABEL io.harness.package-base=office-worker
USER 0:0
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      libreoffice-writer libreoffice-calc libreoffice-impress fonts-liberation fonts-dejavu-core pandoc poppler-utils && \
    rm -rf /var/lib/apt/lists/*
USER 1000:1000

FROM node-runner AS media-worker
LABEL io.harness.package-base=media-worker
USER 0:0
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg imagemagick && \
    rm -rf /var/lib/apt/lists/*
USER 1000:1000

FROM kali-tools AS kali-worker
# The packaged wrapper changes to /usr/share/jadx/bin before resolving paths.
RUN ln -s /usr/share/jadx/bin/jadx /usr/local/bin/jadx
RUN install -d -o 1000 -g 1000 /work && usermod -d /work/.home node
COPY runtime/worker.mjs runtime/package*.mjs runtime/limits.mjs runtime/catalog.mjs runtime/space-paths.mjs runtime/relay.mjs runtime/rpc.mjs runtime/ready.mjs /opt/box/
USER 1000:1000
WORKDIR /work
CMD ["node", "/opt/box/worker.mjs"]

FROM python:3.11-slim AS python-dev
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential git libffi-dev libssl-dev pkg-config ripgrep ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    useradd --uid 1000 --home-dir /work/.home --no-create-home --shell /bin/bash developer && \
    install -d -o 1000 -g 1000 /work /links/tools /links/pypi
COPY images/python.txt /opt/python.txt
RUN python -m pip download --only-binary=:all: --no-cache-dir -d /opt/wheels -r /opt/python.txt && \
    python -m pip install --no-index --no-cache-dir --no-compile --find-links=/opt/wheels -r /opt/python.txt && \
    python -m pip check && python -m pip freeze --all > /opt/python-installed.txt

FROM python-dev AS excel-dev
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      libreoffice-calc libreoffice-writer fonts-liberation fonts-crosextra-carlito fonts-dejavu-core poppler-utils && \
    rm -rf /var/lib/apt/lists/*
COPY images/excel.txt /opt/excel.txt
RUN python -m pip wheel --no-cache-dir --prefer-binary --wheel-dir=/opt/wheels -r /opt/excel.txt && \
    python -m pip install --no-index --no-cache-dir --no-compile --find-links=/opt/wheels -r /opt/excel.txt && \
    python -m pip check && python -m pip freeze --all > /opt/excel-installed.txt

FROM excel-dev AS excel-worker
COPY --chmod=755 runtime/excel-office.py /usr/local/bin/excel-office
LABEL io.harness.package-base=excel-worker
COPY --from=base /usr/local/bin/node /opt/box/node
COPY runtime/python.mjs runtime/worker.mjs runtime/package*.mjs runtime/limits.mjs runtime/catalog.mjs runtime/space-paths.mjs runtime/relay.mjs runtime/rpc.mjs runtime/ready.mjs /opt/box/
ENV VIRTUAL_ENV=/work/.venv PATH=/work/.venv/bin:$PATH PIP_FIND_LINKS=/opt/wheels PIP_DISABLE_PIP_VERSION_CHECK=1
USER 1000:1000
WORKDIR /work
CMD ["/opt/box/node", "/opt/box/python.mjs"]

FROM python-dev AS python-worker
LABEL io.harness.package-base=python-worker
COPY --from=base /usr/local/bin/node /opt/box/node
# Console scripts from the system site should see the active venv's packages.
RUN /opt/box/node -v && python - <<'PY'
from importlib.metadata import entry_points
from pathlib import Path
for entry in entry_points(group="console_scripts"):
    path = Path("/usr/local/bin") / entry.name
    if path.is_file() and not path.is_symlink():
        with path.open("rb") as stream:
            if stream.readline().rstrip().startswith(b"#!/usr/local/bin/python"):
                script = stream.read()
                path.write_bytes(b"#!/usr/bin/env python\n" + script)
PY
COPY runtime/python.mjs runtime/worker.mjs runtime/package*.mjs runtime/limits.mjs runtime/catalog.mjs runtime/space-paths.mjs runtime/relay.mjs runtime/rpc.mjs runtime/ready.mjs /opt/box/
ENV VIRTUAL_ENV=/work/.venv PATH=/work/.venv/bin:$PATH PIP_FIND_LINKS=/opt/wheels PIP_DISABLE_PIP_VERSION_CHECK=1
USER 1000:1000
WORKDIR /work
CMD ["/opt/box/node", "/opt/box/python.mjs"]

# Optional trusted glibc image with libstdc++ and a POSIX shell.
FROM ${TOOL_BASE} AS external-worker
USER 0:0
COPY --from=base /usr/local/bin/node /opt/box/node
RUN mkdir -p /work /links/tools && chown 1000:1000 /work /links/tools && /opt/box/node -v
COPY runtime/worker.mjs runtime/package*.mjs runtime/limits.mjs runtime/catalog.mjs runtime/space-paths.mjs runtime/relay.mjs runtime/rpc.mjs runtime/ready.mjs /opt/box/
USER 1000:1000
WORKDIR /work
ENTRYPOINT ["/opt/box/node", "/opt/box/worker.mjs"]
CMD []

FROM base AS browser-base
WORKDIR /opt/box
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends chromium fonts-liberation ca-certificates && \
    rm -rf /var/lib/apt/lists/* && install -d -o 1000 -g 1000 /work /links/egress
RUN npm install --no-audit --no-fund --ignore-scripts playwright-core@1.66.1

FROM browser-base AS browser-worker
COPY runtime/browser*.mjs runtime/limits.mjs runtime/rpc.mjs runtime/catalog.mjs runtime/space-paths.mjs runtime/relay.mjs runtime/ready.mjs /opt/box/
USER 1000:1000
WORKDIR /work
CMD ["node", "/opt/box/browser.mjs"]
