# SPDX-License-Identifier: BSD-3-Clause
"""Run standalone rendering contract tests with the pinned Windows paragraph library."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

URIVF = Path(__file__).resolve().parents[1]
ROOT = URIVF.parent
CRATE = URIVF / "eng" / "engine-contracts"
SUPPLY = json.loads((URIVF / "sdk/tooling/cli/templates/tauri/skia-foreground/supply.json").read_text())
WINDOWS = "x86_64-pc-windows-msvc"
TIMEOUT = 20 * 60
PARAGRAPH_BYTES = 20906470
PARAGRAPH_SHA256 = "c99aaf9be4b112e49ec5e3fd13d7e849981c1c2404d429254ac48660d8d5c37b"


def matches(path, size, digest):
    if not path.is_file() or path.stat().st_size != size:
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == digest


def paragraph_archive():
    name = f"skia-binaries-{SUPPLY['bindingRevision'][:20]}-{WINDOWS}-jpegd-jpege-pdf-textlayout.tar.gz"
    cached = ROOT / ".cache/engine-rust" / name
    if matches(cached, PARAGRAPH_BYTES, PARAGRAPH_SHA256):
        return cached
    url = f"https://github.com/rust-skia/skia-binaries/releases/download/{SUPPLY['bindingVersion']}/{name}"
    cached.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cached.parent) as stage:
        archive = Path(stage) / name
        with urllib.request.urlopen(url, timeout=45) as response, archive.open("wb") as output:
            shutil.copyfileobj(response, output)
        if not matches(archive, PARAGRAPH_BYTES, PARAGRAPH_SHA256):
            raise RuntimeError("Skia archive size or SHA-256 mismatch")
        archive.replace(cached)
    return cached


def paragraph(directory, crate):
    if sys.platform != "win32":
        raise SystemExit("The pinned DirectWrite paragraph test requires Windows x64")
    archive = paragraph_archive()
    icu = directory / "icudtl.dat"
    with tarfile.open(archive) as bundle:
        with bundle.extractfile("skia-binaries/icudtl.dat") as source, icu.open("wb") as output:
            shutil.copyfileobj(source, output)
    env = os.environ.copy()
    for name in ("FORCE_SKIA_BUILD", "SKIA_SOURCE_DIR", "SKIA_LIBRARY_SEARCH_PATH", "SKIA_DEBUG", "DOCS_RS"):
        env.pop(name, None)
    env.update(SKIA_BINARIES_URL="file://" + str(archive), URIVF_ENGINE_TEST_ICU=str(icu),
               CARGO_TARGET_DIR=str(ROOT / ".cache/engine-rust/target"))
    subprocess.run(["cargo", "test", "--workspace", "--locked", "--target", WINDOWS, "--features", "native-paragraph"],
                   cwd=crate, env=env, timeout=TIMEOUT, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("paragraph",))
    parser.add_argument("--crate", type=Path, default=CRATE, help="path to the standalone contract test crate")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="urivf-engine-") as tmp:
        paragraph(Path(tmp), args.crate.resolve(strict=True))

