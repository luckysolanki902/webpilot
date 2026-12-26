#!/usr/bin/env bash
# Stage a host-only wheel without changing the portable Python package.
set -euo pipefail
cd "$(dirname "$0")/.."
worker=native/target/release/webpilot-engine
if [[ ! -x "$worker" ]]; then
  echo "Build the Rust engine first with npm run native:build" >&2
  exit 1
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
stage="$work/package"
mkdir -p "$stage/webpilot"
cp python/{README.md,LICENSE,pyproject.toml} "$stage/"
cp python/webpilot/{*.py,py.typed} "$stage/webpilot/"
install -m 755 "$worker" "$stage/webpilot/webpilot-engine"
# Keep platform metadata and data declarations confined to the temporary tree.
cat > "$stage/setup.py" <<'PY'
import platform
import sys
from setuptools import Distribution, setup
from setuptools.command.bdist_wheel import bdist_wheel


class NativeDistribution(Distribution):
    def has_ext_modules(self):
        return True


class NativeWheel(bdist_wheel):
    def get_tag(self):
        # The helper is an executable with no CPython ABI dependency.
        tag = super().get_tag()[2]
        if sys.platform == "darwin":
            major, minor, *_ = platform.mac_ver()[0].split(".")
            tag = f"macosx_{major}_{minor if int(major) < 11 else '0'}_{platform.machine()}"
        return "py3", "none", tag


setup(distclass=NativeDistribution, cmdclass={"bdist_wheel": NativeWheel})
PY
python3 - "$stage/pyproject.toml" <<'PY'
from pathlib import Path
import sys

p = Path(sys.argv[1])
source = p.read_text()
assert 'webpilot = ["py.typed"]' in source
p.write_text(source.replace('webpilot = ["py.typed"]', 'webpilot = ["py.typed", "webpilot-engine"]'))
PY
python3 -m venv "$work/tools"
"$work/tools/bin/python" -m pip install --quiet build twine 'setuptools>=77.0.3' wheel
"$work/tools/bin/python" -m build --wheel --no-isolation "$stage" --outdir "$work/dist"
"$work/tools/bin/twine" check --strict "$work"/dist/*.whl
python3 -m venv "$work/client"
"$work/client/bin/python" -m pip install --no-deps "$work"/dist/*.whl
"$work/client/bin/python" -I - "$worker" <<'PY'
from pathlib import Path
import os
import sys
import webpilot.native

binary = Path(webpilot.native.__file__).with_name("webpilot-engine")
assert binary.is_file() and os.access(binary, os.X_OK)
assert binary.read_bytes() == Path(sys.argv[1]).read_bytes()
PY
unset WP_NATIVE_ENGINE
"$work/client/bin/python" -I -m unittest discover -s python/tests -v
mkdir -p python/dist/native
cp "$work"/dist/*.whl python/dist/native/
