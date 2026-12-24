#!/usr/bin/env bash
# Vendor a MufiZ release: browsers can't fetch GitHub release assets (no CORS).
set -euo pipefail
target=${1:?usage: add-version.sh <version | next | next-experimental-N>}
repo=https://github.com/Mufi-Lang/MufiZ
if [[ $target == next ]]; then
  # Newest numbered prerelease. ls-remote avoids the GitHub API rate limit.
  target=$(git ls-remote --tags --refs "$repo" 'refs/tags/next-experimental-*' |
    sed 's#.*refs/tags/##' | sort -V | tail -n 1)
  [[ -n $target ]] || { echo "No next-experimental release found" >&2; exit 1; }
fi
[[ $target == next-experimental-* ]] && tag=$target || tag="v$target"
url="$repo/releases/download/$tag"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
for file in mufiz.wasm repl.wasm wasm-manifest.json; do
  curl -fsSL "$url/$file" -o "$stage/$file"
done
node -e '
  const { readFileSync } = require("fs");
  const { createHash } = require("crypto");
  const stage = process.argv[1];
  const manifest = JSON.parse(readFileSync(`${stage}/wasm-manifest.json`));
  if (manifest.replAbiVersion !== 1) throw new Error("Unsupported REPL ABI");
  for (const [name, { sha256 }] of Object.entries(manifest.assets))
    if (createHash("sha256").update(readFileSync(`${stage}/${name}`)).digest("hex") !== sha256)
      throw new Error(`Checksum mismatch: ${name}`);
' "$stage"
# Experimental builds are filed under the version in their manifest.
version=$(node -p 'require(process.argv[1]).version' "$stage/wasm-manifest.json")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Unexpected version: $version" >&2; exit 1; }
dir="$(cd "$(dirname "$0")/.." && pwd)/compilers/$version"
mkdir -p "$dir"
cp "$stage/mufiz.wasm" "$stage/repl.wasm" "$dir/"
echo "Added $version from $tag. Make sure compilers/versions.json lists it."
