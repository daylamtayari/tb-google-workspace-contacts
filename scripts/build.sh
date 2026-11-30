#!/usr/bin/env bash
# Package the add-on as dist/tb-google-workspace-contacts-<version>.xpi.
set -euo pipefail

cd "$(dirname "$0")/.."
version="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' manifest.json | head -n 1)"
if [ -z "$version" ]; then
  echo "could not read version from manifest.json" >&2
  exit 1
fi
out="dist/tb-google-workspace-contacts-${version}.xpi"
mkdir -p dist
rm -f "$out"
zip -r -X -q "$out" manifest.json src vendor LICENSE
echo "Built $out"
