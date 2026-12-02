#!/usr/bin/env bash
# Installs the oasdiff release named in tools/oasdiff.pin into <dir> after checking its SHA-256, and prints the path
# of the binary. Refuses when the pin is empty or malformed, when the download fails, or when the checksum differs.
#   tools/compat-install-oasdiff.sh <dir>
#   tools/compat-install-oasdiff.sh --print-pin <version>   download once and print the SHA-256 to put in the pin
# OASDIFF_PIN overrides the pin file path (tests).
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
pin=${OASDIFF_PIN:-$here/oasdiff.pin}
version_re='^[0-9]+\.[0-9]+\.[0-9]+$'
sha_re='^[0-9a-f]{64}$'

fail() { echo "compat-install-oasdiff: $*" >&2; exit 1; }

fetch() { # <version> <file>
  curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 --max-time 300 \
    --output "$2" "https://github.com/oasdiff/oasdiff/releases/download/v$1/oasdiff_$1_linux_amd64.tar.gz"
}

if [ "${1:-}" = "--print-pin" ]; then
  [[ "${2:-}" =~ $version_re ]] || fail "usage: --print-pin <x.y.z>"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  fetch "$2" "$tmp/a.tar.gz" || fail "download failed"
  echo "version=$2"
  echo "sha256_linux_amd64=$(sha256sum "$tmp/a.tar.gz" | cut -d' ' -f1)"
  exit 0
fi

dest=${1:-}
[ -n "$dest" ] || fail "usage: compat-install-oasdiff.sh <dir>"
[ -f "$pin" ] || fail "pin file $pin not found"
version=$(sed -n 's/^version=//p' "$pin" | head -n1)
want=$(sed -n 's/^sha256_linux_amd64=//p' "$pin" | head -n1)
[[ "$version" =~ $version_re ]] || fail "$pin has no exact version: the diff tool is not pinned yet"
[[ "$want" =~ $sha_re ]] || fail "$pin has no SHA-256: the diff tool is not pinned yet"

mkdir -p "$dest"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fetch "$version" "$tmp/a.tar.gz" || fail "download of oasdiff $version failed"
got=$(sha256sum "$tmp/a.tar.gz" | cut -d' ' -f1)
[ "$got" = "$want" ] || fail "checksum mismatch for oasdiff $version: got $got, pinned $want"
tar -xzf "$tmp/a.tar.gz" -C "$dest" oasdiff || fail "the archive has no oasdiff binary"
chmod 0755 "$dest/oasdiff"
echo "$dest/oasdiff"
