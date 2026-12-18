#!/usr/bin/env bash
# Publishes the rustycloud container image for one release (specs/005-docker-deployment,
# research R4): both architectures, combined under the exact version tag, and `latest` moved to
# it for stable releases. Run in the dev shell (`nix develop`), which provides crane.
#
#   scripts/release-image.sh <version>
#
# Normally run by .github/workflows/release-image.yml when a v<version> tag is pushed. To run
# it locally, log in first without putting the token on the command line:
#   crane auth login ghcr.io -u <github user> --password-stdin   (token with write:packages)
# REGISTRY overrides the target repository, e.g. for a dry run against a local registry:
#   crane registry serve --address localhost:5000 &
#   REGISTRY=localhost:5000/rustycloud ALLOW_DIRTY=1 scripts/release-image.sh 0.1.0
set -euo pipefail

VERSION=${1:?usage: scripts/release-image.sh <version>}
REGISTRY=${REGISTRY:-ghcr.io/jesuspinar/rustycloud}
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO"

fail() {
    echo "release-image: $*" >&2
    exit 1
}

command -v crane >/dev/null || fail "crane not found: run this inside 'nix develop'"

# 1. The version must be the one being built, from a committed tree.
cargo_version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -n1)
[[ $VERSION == "$cargo_version" ]] ||
    fail "version $VERSION does not match the workspace version $cargo_version in Cargo.toml"
if [[ -z ${ALLOW_DIRTY:-} && -n $(git status --porcelain) ]]; then
    fail "the working tree has uncommitted changes (ALLOW_DIRTY=1 for a dry run)"
fi

# Published version tags are never overwritten.
if crane manifest "$REGISTRY:$VERSION" >/dev/null 2>&1; then
    fail "$REGISTRY:$VERSION already exists; published versions are immutable"
fi

# 2. Build both images (cross-built from this machine).
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
echo "== building images for $VERSION"
nix build .#docker-image-amd64 --out-link "$work/amd64"
nix build .#docker-image-arm64 --out-link "$work/arm64"

# 3. Push each architecture under its own tag. crane reads uncompressed docker tarballs.
for arch in amd64 arm64; do
    echo "== pushing $REGISTRY:$VERSION-$arch"
    gzip -dc "$work/$arch" >"$work/$arch.tar"
    crane push "$work/$arch.tar" "$REGISTRY:$VERSION-$arch"
done

# 4. One multi-architecture tag for the version.
echo "== creating $REGISTRY:$VERSION (linux/amd64, linux/arm64)"
crane index append --docker-empty-base \
    -m "$REGISTRY:$VERSION-amd64" -m "$REGISTRY:$VERSION-arm64" \
    -t "$REGISTRY:$VERSION"

platforms=$(crane manifest "$REGISTRY:$VERSION" |
    jq -r '[.manifests[].platform | "\(.os)/\(.architecture)"] | sort | join(",")')
[[ $platforms == "linux/amd64,linux/arm64" ]] ||
    fail "$REGISTRY:$VERSION lists platforms '$platforms', expected linux/amd64,linux/arm64"

# 5. `latest` follows stable releases only (no pre-release suffix such as -rc.1).
if [[ $VERSION == *-* ]]; then
    echo "== $VERSION is a pre-release: latest not moved"
else
    echo "== tagging $REGISTRY:latest"
    crane tag "$REGISTRY:$VERSION" latest
fi

echo "== published $REGISTRY:$VERSION ($platforms)"
