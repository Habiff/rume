#!/bin/bash
# Install a Rume .deb into a disposable package database. Never touches /.
set -eu
deb=${1:?usage: isolated-dpkg-root.sh <package.deb> <disposable-root>}
root=${2:?usage: isolated-dpkg-root.sh <package.deb> <disposable-root>}
case "$root" in
  /|/usr|/var|/opt) echo "refusing host root $root" >&2; exit 2 ;;
esac
case "$root" in
  /*) ;;
  *) echo "disposable root must be absolute" >&2; exit 2 ;;
esac
test -f "$deb"
mkdir -p "$root/var/lib/dpkg" "$root/var/lib/apt/lists/partial" "$root/etc/apt"
touch "$root/var/lib/dpkg/status"
if [ ! -s "$root/etc/apt/sources.list" ]; then
  printf '%s\n' 'deb http://deb.debian.org/debian trixie main' > "$root/etc/apt/sources.list"
fi
# Download declared dependencies into the disposable root. Do not install them on the host.
depends=$(dpkg-deb -f "$deb" Depends | tr ',' '\n' | sed 's/([^)]*)//g; s/|.*//; s/^ *//; s/ *$//' | awk 'NF && $1 !~ /^(libc6|libstdc\+\+6)$/')
download=$root/incoming
mkdir -p "$download"
(
  cd "$download"
  apt-get download $depends
)
find "$download" -name '*.deb' -type f -print > "$root/incoming.list"
while IFS= read -r pkg; do
  dpkg --root="$root" --admindir="$root/var/lib/dpkg" --force-not-root -i "$pkg"
done < "$root/incoming.list"
dpkg --root="$root" --admindir="$root/var/lib/dpkg" --force-not-root -i "$deb"
test -x "$root/usr/bin/habiff-rume"
echo "ISOLATED_DPKG_CONFIGURED=$root"
