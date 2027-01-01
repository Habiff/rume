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
mkdir -p "$root/var/lib/dpkg" "$root/var/lib/apt/lists/partial" "$root/var/cache/apt/archives/partial" "$root/etc/apt/apt.conf.d" "$root/usr"
touch "$root/var/lib/dpkg/status"
if [ -s /etc/apt/sources.list ]; then
  cp /etc/apt/sources.list "$root/etc/apt/sources.list"
fi
mkdir -p "$root/etc/apt/trusted.gpg.d"
if [ -d /usr/share/keyrings ]; then
  cp /usr/share/keyrings/*archive*.gpg "$root/etc/apt/trusted.gpg.d/" 2>/dev/null || true
fi
if [ -f /etc/apt/trusted.gpg ]; then
  cp /etc/apt/trusted.gpg "$root/etc/apt/trusted.gpg"
fi
depends=$(dpkg-deb -f "$deb" Depends | tr ',' '\n' | sed 's/([^)]*)//g; s/|.*//; s/^ *//; s/ *$//' | awk 'NF')
apt-get \
  -o "Dir=$root" \
  -o "Dir::State::status=$root/var/lib/dpkg/status" \
  -o "Dir::Cache=$root/var/cache/apt" \
  -o "Dir::Etc=$root/etc/apt" \
  -o "Dir::State::lists=$root/var/lib/apt/lists" \
  update
apt-get \
  -o "Dir=$root" \
  -o "Dir::State::status=$root/var/lib/dpkg/status" \
  -o "Dir::Cache=$root/var/cache/apt" \
  -o "Dir::Etc=$root/etc/apt" \
  -o "Dir::State::lists=$root/var/lib/apt/lists" \
  install -y --no-install-recommends $depends
dpkg --root="$root" --admindir="$root/var/lib/dpkg" --force-not-root -i "$deb"
test -x "$root/usr/bin/habiff-rume"
echo "ISOLATED_DPKG_CONFIGURED=$root"
