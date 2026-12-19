#!/bin/bash
set -euo pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

[[ "$(uname -s)" == Darwin ]] || fail "This installer requires macOS."
[[ $# == 0 ]] || fail "Usage: bash install-macos.sh"

destination="$HOME/Applications/Mufi Studio.app"
if [[ -e "$destination" || -L "$destination" ]]; then
  fail "Studio is already installed at $destination. Move the existing app before reinstalling."
fi

if ! xcode-select -p >/dev/null 2>&1; then
  fail "Install the Xcode Command Line Tools with xcode-select --install, then rerun this installer."
fi
for tool in node npm rustc cargo; do
  command -v "$tool" >/dev/null || fail "Missing $tool. Install Node.js 24 and Rust with Cargo, then rerun."
done

build_dir="$(mktemp -d "${TMPDIR:-/tmp}/mufi-studio.XXXXXXXX")"
install_stage=
cleanup() {
  rm -rf -- "$build_dir"
  if [[ -n "$install_stage" ]]; then
    rm -rf -- "$install_stage"
  fi
}
trap cleanup EXIT

git clone --depth 1 --branch main https://github.com/Mufi-Lang/Studio.git "$build_dir/studio"
cd "$build_dir/studio"
npm ci
CARGO_TARGET_DIR="$build_dir/target" npm run desktop:build -- --bundles app --ci
app="$build_dir/target/release/bundle/macos/Mufi Studio.app"
[[ -d "$app" ]] || fail "The build did not produce Mufi Studio.app."

mkdir -p "$HOME/Applications"
install_stage="$(mktemp -d "$HOME/Applications/.mufi-studio.XXXXXXXX")"
ditto "$app" "$install_stage/Mufi Studio.app"
mv -n "$install_stage/Mufi Studio.app" "$HOME/Applications/"
[[ ! -e "$install_stage/Mufi Studio.app" ]] || fail "Studio was installed by another process. Move it before retrying."
printf 'Installed %s\n' "$destination"
