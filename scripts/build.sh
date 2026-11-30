#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
root=$PWD
cache="$root/.build"
upstream="$cache/anki"
generated="$cache/generated"
anki_release=25.09.4
anki_commit=d52ca669f6deac5966b1c5035bc2dc77c78d3260
fsrs_version=5.1.0
fsrs_sha256=04954cc67c3c11ee342a2ee1f5222bf76d73f7772df08d37dc9a6cdd73c467eb
target=wasm32-unknown-emscripten

for tool in emcc emar protoc cargo git curl patch; do
  command -v "$tool" >/dev/null || { echo "Required tool not found: $tool" >&2; exit 1; }
done
command -v cargo-about >/dev/null || { echo "Install cargo-about 0.8.2: cargo install --locked cargo-about --version 0.8.2" >&2; exit 1; }
mkdir -p "$cache" "$generated" dist
if [[ ! -d "$upstream/.git" ]]; then
  git clone --branch "$anki_release" --depth 1 --recurse-submodules \
    https://github.com/ankitects/anki.git "$upstream"
fi
test "$(git -C "$upstream" rev-parse HEAD)" = "$anki_commit"
# Refresh the tracked sources without discarding the cached bridge and build artifacts.
git -C "$upstream" restore --source="$anki_commit" --staged --worktree -- .
for browser_patch in anki-emscripten anki-svelte-browser anki-image-occlusion-browser anki-deck-options-browser anki-note-editor-browser anki-media-trash; do
  git -C "$upstream" apply --index "$root/patches/$browser_patch.patch"
done
i18n_patch="$root/patches/anki-core-i18n-sv-learning.patch"
i18n_repo="$upstream/ftl/core-repo"
if ! git -C "$i18n_repo" apply --reverse --check "$i18n_patch" 2>/dev/null; then
  git -C "$i18n_repo" apply "$i18n_patch"
fi
bridge="$upstream/web-anki-core"
mkdir -p "$bridge"
cp core/{build.rs,Cargo.toml,main.rs} "$bridge/"
if [[ ! -f "$bridge/fsrs/Cargo.toml" ]]; then
  archive="$cache/fsrs-${fsrs_version}.crate"
  curl --fail --silent --show-error --location \
    "https://static.crates.io/crates/fsrs/fsrs-${fsrs_version}.crate" --output "$archive"
  printf '%s  %s\n' "$fsrs_sha256" "$archive" | sha256sum --check --status
  mkdir -p "$bridge/fsrs"
  tar -xzf "$archive" --strip-components=1 -C "$bridge/fsrs"
  patch --directory="$bridge/fsrs" --strip=1 < "$root/patches/fsrs-emscripten.patch"
fi
fsrs_patch="$root/patches/anki-fsrs-emscripten.patch"
fsrs_vendor='web-anki-core/fsrs/*'
git -C "$upstream" apply --index --exclude="$fsrs_vendor" "$fsrs_patch"
if ! git -C "$upstream" apply --reverse --check --include="$fsrs_vendor" "$fsrs_patch" 2>/dev/null; then
  git -C "$upstream" apply --include="$fsrs_vendor" "$fsrs_patch"
fi
if ! git -C "$upstream" apply --reverse --check "$root/patches/anki-typeanswer-escape.patch" 2>/dev/null; then
  git -C "$upstream" apply "$root/patches/anki-typeanswer-escape.patch"
fi

(
  cd "$upstream"
  export PROTOC_BINARY="$(command -v protoc)"
  export CC_wasm32_unknown_emscripten=emcc AR_wasm32_unknown_emscripten=emar
  export LIBSQLITE3_FLAGS="-DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION"
  export CARGO_TERM_COLOR=never
  cargo rustc --locked --release --target "$target" -p web-anki-core -- \
    -C link-arg=-O3 \
    -C link-arg=-g2 \
    -C link-arg=-sMODULARIZE=1 \
    -C link-arg=-sEXPORT_ES6=1 \
    -C link-arg=-sENVIRONMENT=worker \
    -C link-arg=-sALLOW_MEMORY_GROWTH=1 \
    -C link-arg=-sSTACK_SIZE=2097152 \
    -C link-arg=-sSTACK_OVERFLOW_CHECK=2 \
    -C link-arg=-sFORCE_FILESYSTEM=1 \
    -C link-arg=-lidbfs.js \
    '-C' 'link-arg=-sEXPORTED_FUNCTIONS=["_main","_core_init","_core_input","_core_call","_core_output","_core_output_len"]' \
    '-C' 'link-arg=-sEXPORTED_RUNTIME_METHODS=["FS","IDBFS","HEAPU8"]'
)
product="$upstream/target/$target/release"
cp "$upstream/out/ts/lib/generated/"{backend.ts,ftl.ts,rpc.json} "$generated/"
cp "$upstream/ts/lib/generated/ftl-helpers.ts" "$generated/"
cp web/post.ts "$generated/post.ts"
protoc -I "$upstream/proto" --experimental_allow_proto3_optional \
  --plugin=protoc-gen-es="$root/node_modules/.bin/protoc-gen-es" \
  --es_out="$generated" --es_opt=target=ts "$upstream"/proto/anki/*.proto
node_modules/.bin/vite build --config web/vite.config.mjs
cp "$product/web-anki-core.js" dist/core.mjs
cp "$product/web_anki_core.wasm" dist/
node_modules/.bin/esbuild web/core-worker.ts web/sw.ts --bundle --format=esm \
  --target=es2022 --outdir=dist --external:./core.mjs --minify --metafile="$cache/web-bundle.json"
cp web/manifest.webmanifest LICENSE dist/
cp -R web/icons dist/icons
cp fixtures/sample.apkg dist/
(
  cd "$bridge"
  cargo about generate --locked --fail --config "$root/scripts/wasm-licenses.toml" \
    --output-file "$cache/wasm-licenses.txt" "$root/scripts/wasm-licenses.hbs"
)
test -s "$cache/wasm-licenses.txt"
{
  printf 'Anki Study Room — Third-party notices\n=====================================\n\n'
  printf 'Anki %s (%s), modified for the browser; the AGPL text is distributed as LICENSE.\n\n' "$anki_release" "$anki_commit"
  cat "$upstream/LICENSE" "$upstream/CONTRIBUTORS"
  printf '\nFSRS %s (BSD-3-Clause), modified by patches/fsrs-emscripten.patch and patches/anki-fsrs-emscripten.patch for Emscripten.\n\n' "$fsrs_version"
  cat "$bridge/fsrs/LICENSE"
  printf '\nBundled SQLite is in the public domain. See https://www.sqlite.org/copyright.html.\n'
  printf '\nBundled Zstandard 1.5.7 (BSD-3-Clause):\n\n'
  cat "$root/scripts/zstd-LICENSE"
  printf '\nEmscripten 4.0.10 runtime and bundled component notices:\n\n'
  emscripten_dir=$(dirname "$(realpath "$(command -v emcc)")")
  cat "$emscripten_dir/LICENSE" "$emscripten_dir/AUTHORS"
  printf '\n'
  cat "$cache/wasm-licenses.txt"
  node "$root/scripts/js-notices.mjs" "$cache/web-bundle.json" "$cache/vite-packages.json"
} > "$cache/THIRD_PARTY_NOTICES.txt"
mv "$cache/THIRD_PARTY_NOTICES.txt" dist/
node "$root/scripts/generate-sw-manifest.mjs" dist
