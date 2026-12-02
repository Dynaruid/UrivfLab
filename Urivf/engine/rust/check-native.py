# SPDX-License-Identifier: BSD-3-Clause
"""Run the independent Windows paragraph test or inspect the pinned Vulkan supply."""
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

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CRATE = ROOT / "Urivf/sdk/tooling/cli/templates/tauri/engine"
SUPPLY = json.loads((ROOT / "Urivf/sdk/tooling/cli/templates/tauri/skia-foreground/supply.json").read_text())
WINDOWS = "x86_64-pc-windows-msvc"
LINUX = "x86_64-unknown-linux-gnu"
LINUX_ARM64 = "aarch64-unknown-linux-gnu"
TIMEOUT = 20 * 60
VULKAN_CANDIDATES = {
    WINDOWS: (7990187, "1b584644af5c9a45133d35b2839f6afe22bdc0967871a725fb35f79f83d0ac11"),
    LINUX: (6516194, "01b8433804709af31dacd970a6b39545c394cb70184acc1403e94ed387a7a3ce"),
    LINUX_ARM64: (6372935, "5774cf7d7ec1324d024fc46ed02b46d2bfd8ba4032833c0bd2f2cadad9345ae1"),
}


def matches(path, size, digest):
    if not path.is_file() or path.stat().st_size != size:
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == digest


def fetch(directory, target, features, size, digest, retain=False):
    name = f"skia-binaries-{SUPPLY['bindingRevision'][:20]}-{target}-{features}.tar.gz"
    cached = ROOT / ".cache/w9-skia/supply" / name
    if retain:
        cached = ROOT / ".cache/engine-rust" / name
    if matches(cached, size, digest):
        return cached
    url = f"https://github.com/rust-skia/skia-binaries/releases/download/{SUPPLY['bindingVersion']}/{name}"
    archive = directory / name
    with urllib.request.urlopen(url, timeout=45) as response, archive.open("wb") as output:
        shutil.copyfileobj(response, output)
    if not matches(archive, size, digest):
        raise RuntimeError("Skia archive size or SHA-256 mismatch")
    if retain:
        # A stable file URL lets Cargo reuse skia-bindings between test invocations.
        cached.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=cached.parent, delete=False) as stage:
            staged = Path(stage.name)
        try:
            shutil.copyfile(archive, staged)
            staged.replace(cached)
        finally:
            staged.unlink(missing_ok=True)
        return cached
    return archive


def member(archive, name, directory):
    output = directory / name
    with archive.extractfile("skia-binaries/" + name) as source, output.open("wb") as dest:
        shutil.copyfileobj(source, dest)
    return output


def paragraph(directory, crate):
    if sys.platform != "win32":
        raise SystemExit("The pinned DirectWrite paragraph test requires Windows x64")
    archive = fetch(directory, WINDOWS, "jpegd-jpege-pdf-textlayout", 20906470,
                    "c99aaf9be4b112e49ec5e3fd13d7e849981c1c2404d429254ac48660d8d5c37b", retain=True)
    with tarfile.open(archive) as bundle:
        icu = member(bundle, "icudtl.dat", directory)
    env = os.environ.copy()
    for name in ("FORCE_SKIA_BUILD", "SKIA_SOURCE_DIR", "SKIA_LIBRARY_SEARCH_PATH", "SKIA_DEBUG", "DOCS_RS"):
        env.pop(name, None)
    env.update(SKIA_BINARIES_URL="file://" + str(archive), URIVF_ENGINE_TEST_ICU=str(icu),
               CARGO_TARGET_DIR=str(ROOT / ".cache/engine-rust/target"))
    subprocess.run(["cargo", "test", "--locked", "--target", WINDOWS, "--features", "native-paragraph,win32-input"],
                   cwd=crate, env=env, timeout=TIMEOUT, check=True)


def graphite(directory, target, vulkan):
    spec = SUPPLY["targets"][target]
    features = "jpegd-jpege-pdf-vulkan" if vulkan else "jpegd-jpege-pdf"
    size, digest = VULKAN_CANDIDATES[target] if vulkan else (spec["bytes"], spec["sha256"])
    archive = fetch(directory, target, features, size, digest)
    libname = "skia.lib" if target == WINDOWS else "libskia.a"
    with tarfile.open(archive) as bundle:
        lib = member(bundle, libname, directory)
        bindings = bundle.extractfile("skia-binaries/bindings.rs").read()
    symbols = subprocess.check_output(["llvm-nm", "--defined-only", "--extern-only", str(lib)], timeout=TIMEOUT)
    # Match the namespace as well as the method, for both MSVC and Itanium mangling.
    required = ("MakeVulkan", "makeRecorder", "snap", "RenderTarget", "insertRecording", "submit")
    graphite_symbols = [line for line in symbols.splitlines() if b"graphite" in line]
    missing = [name for name in required if not any(name.encode() in line for line in graphite_symbols)]
    if b"C_SkCanvas_" not in bindings or b"SkCanvas" not in symbols:
        raise RuntimeError("invalid bindings or native symbol table")
    if vulkan and not any(b"GrDirectContexts" in line and b"MakeVulkan" in line for line in symbols.splitlines()):
        raise RuntimeError("Missing Ganesh positive control in the Vulkan candidate")
    print(f"{target} {features} {digest} delta={size - spec['bytes']} missing Graphite symbols: {missing}", flush=True)
    if missing:
        return False
    raise RuntimeError("Graphite symbols detected; run an external-device recorder and submit probe")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("paragraph", "graphite"))
    parser.add_argument("--crate", type=Path, default=CRATE, help="test the crate from an installed SDK")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="urivf-engine-") as tmp:
        directory = Path(tmp)
        if args.mode == "paragraph":
            paragraph(directory, args.crate.resolve(strict=True))
        else:
            results = [graphite(directory, target, vulkan)
                       for target in (WINDOWS, LINUX, LINUX_ARM64) for vulkan in (False, True)]
            if not all(results):
                sys.exit("PARTIAL: the pinned libraries cannot create a Vulkan Graphite recorder")

