#!/bin/bash

SERVICE_DIR="$( cd "$( dirname "$0" )" && pwd )"
cd "${SERVICE_DIR}"

TRAEFIK_VERSION="v3.8.0"
TRAEFIK_TARBALL="traefik_${TRAEFIK_VERSION}_linux_amd64.tar.gz"

# Re-download when the local binary is missing or stale, so developers with an
# existing bin/ directory pick up the pinned Traefik major automatically.
if ! ./bin/traefik version 2>/dev/null | grep -q "Version:[[:space:]]*${TRAEFIK_VERSION#v}"; then
    mkdir -p bin
    cd bin
    wget -q -O "${TRAEFIK_TARBALL}" "https://github.com/traefik/traefik/releases/download/${TRAEFIK_VERSION}/${TRAEFIK_TARBALL}"
    echo "266f4b02a3c9d16880c6d913053c6358df8163e296b6f0899ed4544d0a742bd6  ${TRAEFIK_TARBALL}" | sha256sum -c - || exit 1
    tar -xzf "${TRAEFIK_TARBALL}"
    cd ..
fi

cd "${SERVICE_DIR}"
./bin/traefik \
    --entryPoints.web.address=:9999 \
    --entryPoints.websecure.address=:9998 \
    --providers.file.watch=true \
    --providers.file.filename=traefik-rules.yml \
    --entrypoints.dashboard.address=:9091 \
    --api=true \
    --api.dashboard=true
