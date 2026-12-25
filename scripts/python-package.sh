#!/usr/bin/env bash
# Build the wheel from its source archive, then test the installed module.
set -euo pipefail
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
python3 -m venv "$work/build"
"$work/build/bin/python" -m pip install --quiet build twine
"$work/build/bin/python" -m build python --outdir "$work/dist"
"$work/build/bin/twine" check --strict "$work"/dist/*
python3 -m venv "$work/client"
"$work/client/bin/python" -m pip install --no-deps "$work"/dist/*.whl
"$work/client/bin/python" -I -m unittest discover -s python/tests -v
mkdir -p python/dist
cp "$work"/dist/* python/dist/
