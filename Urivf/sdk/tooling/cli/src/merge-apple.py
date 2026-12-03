# SPDX-License-Identifier: BSD-3-Clause
"""Produce Xcode's processed Info.plist inputs, preserving application plist types."""
import json
import plistlib
import sys
from pathlib import Path


def merge_plists(source, output, options):
    def load(name):
        with (source / name).open("rb") as stream:
            return plistlib.load(stream)

    def array(dictionary, key, name):
        value = dictionary.setdefault(key, [])
        if not isinstance(value, list):
            raise ValueError(f"{name} key {key} conflicts with the SDK array for that feature")
        return value

    info = load("Info.plist")
    entitlements = load("App.entitlements")
    for key, description in options["purposes"].items():
        if description is not None:
            if key in info and info[key] != description:
                raise ValueError(f"ios/Info.plist {key} conflicts with targets.native.deviceUsage")
            info[key] = description
        if not isinstance(info.get(key), str) or not info[key].strip():
            raise ValueError(f"Provide {key} in ios/Info.plist or targets.native.deviceUsage")

    schemes = [s for link in options["links"] if not link.get("host") for s in link["scheme"]]
    if schemes:
        types = array(info, "CFBundleURLTypes", "ios/Info.plist")
        existing = {s for entry in types for s in entry.get("CFBundleURLSchemes", [])}
        extra = [s for s in schemes if s not in existing]
        if extra:
            types.append({"CFBundleURLSchemes": extra})

    domains = ["applinks:" + link["host"] for link in options["links"] if link.get("host")]
    if domains:
        values = array(entitlements, "com.apple.developer.associated-domains", "ios/App.entitlements")
        values.extend(domain for domain in domains if domain not in values)
    if options["nfc"]:
        values = array(entitlements, "com.apple.developer.nfc.readersession.formats", "ios/App.entitlements")
        if "TAG" not in values:
            values.append("TAG")

    output.mkdir(parents=True, exist_ok=True)
    for name, data in [("Info.plist", info), ("App.entitlements", entitlements)]:
        file = output / name
        contents = plistlib.dumps(data, sort_keys=False)
        if not file.exists() or file.read_bytes() != contents:
            file.write_bytes(contents)


if __name__ == "__main__":
    merge_plists(Path(sys.argv[1]), Path(sys.argv[2]), json.loads(sys.argv[3]))

