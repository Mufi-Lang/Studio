#!/usr/bin/env bash
set -euo pipefail
ide_dir=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "${1:?usage: build-repl.sh /path/to/MufiZ VERSION}" && pwd)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp -R "$repo/src" "$stage/src"
cp "$ide_dir/compiler/repl.zig" "$stage/src/ide_repl.zig"
cat > "$stage/features.zig" <<'OPTIONS'
pub const enable_net = true;
pub const enable_fs = true;
pub const sandbox = false;
pub const constant_folding = true;
OPTIONS
cat > "$stage/debug.zig" <<'OPTIONS'
pub const print_code = false;
pub const trace_exec = false;
pub const stress_gc = false;
pub const log_gc = false;
OPTIONS
zig build-exe -target wasm32-wasi -O ReleaseSafe -fno-entry -rdynamic \
  --dep features --dep debug "-Mroot=$stage/src/ide_repl.zig" \
  "-Mfeatures=$stage/features.zig" "-Mdebug=$stage/debug.zig" \
  "-femit-bin=$ide_dir/compilers/${2:?missing VERSION}/repl.wasm"
