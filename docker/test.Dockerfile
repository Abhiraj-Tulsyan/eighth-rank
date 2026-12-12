# Linux test image for 8th Rank: everything `pnpm verify` needs, so a
# contributor only needs Docker. Build and run it with `pnpm verify:docker`
# (scripts/verify-docker.mjs), which passes the versions below from .nvmrc and
# package.json; the Rust toolchain comes from rust-toolchain.toml.
#
# The repository is not copied in: it is mounted at /work when the container
# runs, and the tests run as the caller's own user.

ARG NODE_VERSION=24
FROM node:${NODE_VERSION}-bookworm-slim AS node

FROM ubuntu:24.04

ARG PNPM_VERSION=latest
ARG PLAYWRIGHT_VERSION=latest

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

# Tauri build libraries (the same list as .github/workflows/ci.yml), the
# WebKitGTK WebDriver and a virtual display for the real-app tests, plus the
# build tools a GitHub runner already has (cmake builds libopus for voice calls).
RUN apt-get update \
 && apt-get install -y \
      build-essential cmake pkg-config curl wget file ca-certificates git unzip xz-utils procps \
      libssl-dev libxdo-dev \
      libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev \
      webkit2gtk-driver xvfb xauth \
 && rm -rf /var/lib/apt/lists/*

# Node.js (major version from .nvmrc), taken from the official Node image.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && node --version && npm --version

# pnpm through corepack, at the version in package.json "packageManager".
# Kept in a shared folder so any user id can run it.
ENV COREPACK_HOME=/usr/local/share/corepack \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN if [ ! -e /usr/local/lib/node_modules/corepack ]; then npm install -g corepack; fi \
 && ln -sf ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
 && corepack enable pnpm \
 && corepack prepare "pnpm@${PNPM_VERSION}" --activate \
 && chmod -R a+rwX "$COREPACK_HOME" \
 && pnpm --version

# Playwright's Chromium and WebKit, with their system libraries. The version
# must match @playwright/test in package.json (browser builds are per version).
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx -y "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium webkit \
 && rm -rf /root/.npm /var/lib/apt/lists/* \
 && chmod -R a+rX /ms-playwright

# Rust, at the version and with the components in rust-toolchain.toml, and
# tauri-driver (the WebDriver server for the real-app tests).
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH
COPY rust-toolchain.toml /tmp/rust/rust-toolchain.toml
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --no-modify-path --profile minimal --default-toolchain none \
 && cd /tmp/rust \
 && rustup toolchain install \
 && rustup default "$(sed -n 's/^channel *= *"\(.*\)"/\1/p' rust-toolchain.toml)" \
 && cd / \
 && cargo install tauri-driver --locked \
 && rm -rf /tmp/rust "$CARGO_HOME/registry" "$CARGO_HOME/git" \
 && chmod -R a+rX "$RUSTUP_HOME" "$CARGO_HOME" \
 && rustc --version && cargo clippy --version && tauri-driver --help > /dev/null

# At run time, everything that is written outside the repository goes to
# /cache (a named volume): the cargo registry, the pnpm store, tool caches.
RUN mkdir -m 1777 /cache /work
ENV HOME=/cache/home \
    CARGO_HOME=/cache/cargo
WORKDIR /work
