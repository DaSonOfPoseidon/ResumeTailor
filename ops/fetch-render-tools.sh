#!/bin/sh
# Puts Typst and the resume fonts into <dir>: <dir>/typst and <dir>/fonts. The Dockerfile and the tests use it,
# so both render with the same files. Every file is pinned by its sha256, and one that is already there with it
# is not fetched again.
set -eu

TYPST_VERSION=v0.15.1
TYPST_ARCHIVE=typst-x86_64-unknown-linux-musl
TYPST_ARCHIVE_SHA256=a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c
TYPST_SHA256=29273eaa04f6d00edd0c2bec578f565fc9c65be856bfbffc894567c68ed0b237
FONT_COMMIT=106a4a6d377987459ae5e68673a4570f13b957fb
FONT_URL=https://raw.githubusercontent.com/octaviopardo/EBGaramond12/$FONT_COMMIT

die() {
  echo "fetch-render-tools: $1" >&2
  exit 1
}

[ $# -eq 1 ] && [ -n "$1" ] || die 'usage: fetch-render-tools.sh <dir>'
dir=$1

has() {
  [ -f "$1" ] && echo "$2  $1" | sha256sum --check --status
}

# into a folder of its own first, so that a run that fails or runs beside another leaves no half file
download() {
  curl --fail --silent --show-error --location --proto '=https' --retry 3 --max-time 300 -o "$2" "$1" ||
    die "could not download $1"
  has "$2" "$3" || die "the sha256 of $1 is not the pinned one"
}

mkdir -p "$dir/fonts"
work=$(mktemp -d "$dir/.fetch.XXXXXX")
trap 'rm -rf "$work"' EXIT

if ! has "$dir/typst" "$TYPST_SHA256"; then
  download "https://github.com/typst/typst/releases/download/$TYPST_VERSION/$TYPST_ARCHIVE.tar.xz" \
    "$work/typst.tar.xz" "$TYPST_ARCHIVE_SHA256"
  tar -xJf "$work/typst.tar.xz" --no-same-owner -C "$work" "$TYPST_ARCHIVE/typst"
  has "$work/$TYPST_ARCHIVE/typst" "$TYPST_SHA256" || die 'the sha256 of the typst binary is not the pinned one'
  chmod 755 "$work/$TYPST_ARCHIVE/typst"
  mv "$work/$TYPST_ARCHIVE/typst" "$dir/typst"
fi

# <path in the repository> <sha256>
while read -r path sha256; do
  file=$dir/fonts/${path##*/}
  has "$file" "$sha256" && continue
  download "$FONT_URL/$path" "$work/${path##*/}" "$sha256"
  chmod 644 "$work/${path##*/}"
  mv "$work/${path##*/}" "$file"
done <<FONTS
fonts/ttf/EBGaramond-Regular.ttf 2028dc06d3c130b4761693481436a32a8e35ed500bf58c25c53de004106125b8
fonts/ttf/EBGaramond-Bold.ttf 0cfed122e51e3fd44ccedaef7637efed6d5bdc4ad89a6117d70241510309a186
fonts/ttf/EBGaramond-Italic.ttf d4ad1d0a9390d26d6d3f176117a1d121441edb8c8632bfca52cfad084b9059cb
fonts/ttf/EBGaramond-BoldItalic.ttf 3437cf76a720b01580218614e7f0ce9d66035a075c34a98394cec9a888cf38d6
OFL.txt 058611bd968817d532cedeab6acaa055e882d365a88523df00e7917ad7a0f704
FONTS
