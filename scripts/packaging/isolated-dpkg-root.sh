#!/bin/bash
# Install a Rume .deb into a disposable package database. Never touches /.
set -eu
if [ "${1:-}" = "--prepare-fixture" ]; then
  host_etc=${2:?host apt etc}
  root=${3:?disposable root}
else
  deb=${1:?usage: isolated-dpkg-root.sh <package.deb> <disposable-root>}
  root=${2:?usage: isolated-dpkg-root.sh <package.deb> <disposable-root>}
  host_etc=/etc/apt
fi
case "$root" in
  /|/usr|/var|/opt) echo "refusing host root $root" >&2; exit 2 ;;
esac
case "$root" in
  /*) ;;
  *) echo "disposable root must be absolute" >&2; exit 2 ;;
esac
mkdir -p "$root/var/lib/dpkg" "$root/var/lib/apt/lists/partial" "$root/var/cache/apt/archives/partial" \
  "$root/etc/apt/apt.conf.d" "$root/etc/apt/sources.list.d" "$root/etc/apt/preferences.d" \
  "$root/etc/apt/trusted.gpg.d" "$root/usr/share/keyrings"
touch "$root/var/lib/dpkg/status"
if [ -s "$host_etc/sources.list" ]; then
  cp "$host_etc/sources.list" "$root/etc/apt/sources.list"
fi
if [ -d "$host_etc/sources.list.d" ]; then
  cp -a "$host_etc/sources.list.d/." "$root/etc/apt/sources.list.d/"
fi
copied=0
keyring_dir=${RUME_KEYRING_DIR:-/usr/share/keyrings}
if [ -d "$keyring_dir" ]; then
  for key in "$keyring_dir"/*archive*.gpg "$keyring_dir"/*archive*.asc; do
    if [ -f "$key" ]; then
      cp "$key" "$root/usr/share/keyrings/"
      cp "$key" "$root/etc/apt/trusted.gpg.d/"
      copied=1
    fi
  done
fi
if [ "$copied" -ne 1 ]; then
  echo "refusing unsigned apt root: no archive keyring copied" >&2
  exit 2
fi
find "$root/etc/apt" -type f -print0 | xargs -0 sed -i "s#/usr/share/keyrings/#$root/usr/share/keyrings/#g"
if [ "${1:-}" = "--prepare-fixture" ]; then
  echo "ISOLATED_APT_PREPARED=$root"
  exit 0
fi
test -f "$deb"
depends=$(dpkg-deb -f "$deb" Depends | tr ',' '\n' | sed 's/([^)]*)//g; s/|.*//; s/^ *//; s/ *$//' | awk 'NF')
apt_opts=(
  -o "Dir=$root"
  -o "Dir::State::status=$root/var/lib/dpkg/status"
  -o "Dir::Cache=$root/var/cache/apt"
  -o "Dir::Etc=$root/etc/apt"
  -o "Dir::State::lists=$root/var/lib/apt/lists"
  -o Acquire::AllowInsecureRepositories=false
)
apt-get "${apt_opts[@]}" update
for package in $depends; do
  candidate=$(apt-cache "${apt_opts[@]}" policy "$package" | awk '/Candidate:/ { print $2; exit }')
  if [ -z "$candidate" ] || [ "$candidate" = "(none)" ]; then
    echo "dependency has no candidate: $package" >&2
    exit 3
  fi
done
apt-get "${apt_opts[@]}" install -y --no-install-recommends $depends
dpkg --root="$root" --admindir="$root/var/lib/dpkg" --force-not-root -i "$deb"
test -x "$root/usr/bin/habiff-rume"
echo "ISOLATED_DPKG_CONFIGURED=$root"
