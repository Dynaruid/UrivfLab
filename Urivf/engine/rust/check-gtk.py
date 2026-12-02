# SPDX-License-Identifier: BSD-3-Clause
"""Verify a packaged Testbed 3 binary on an isolated X11 display with AT-SPI."""
import ctypes as C
import json
from pathlib import Path
import subprocess
import sys
import time

import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib

def symbol(lib, name, result, *args):
    func = getattr(lib, name)
    func.argtypes, func.restype = args, result
    return func

x11 = C.CDLL("libX11.so.6")
xtest = C.CDLL("libXtst.so.6")
ptr, uint, ulong, integer = C.c_void_p, C.c_uint, C.c_ulong, C.c_int
display = symbol(x11, "XOpenDisplay", ptr, C.c_char_p)(None)
if not display:
    raise RuntimeError("X11 display unavailable")
sync = symbol(x11, "XSync", integer, ptr, integer)
motion = symbol(xtest, "XTestFakeMotionEvent", integer, ptr, integer, integer, integer, ulong)
button = symbol(xtest, "XTestFakeButtonEvent", integer, ptr, uint, integer, ulong)
key = symbol(xtest, "XTestFakeKeyEvent", integer, ptr, uint, integer, ulong)

def tree(node):
    for index in range(node.get_child_count()):
        child = node.get_child_at_index(index)
        if child:
            yield child
            yield from tree(child)

def lookup(label):
    for node in tree(Atspi.get_desktop(0)):
        if (node.get_name() or "").startswith(label) and node.get_state_set().contains(Atspi.StateType.SHOWING):
            return node

def wait_for(label, seconds=12, present=True):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        try:
            node = lookup(label)
            if (node is not None) == present:
                return node if present else True
        except GLib.Error:
            pass
        time.sleep(0.3)
    return None

def activate(label, result):
    source = wait_for(label)
    if not source:
        raise RuntimeError("missing " + label)
    box = source.get_extents(Atspi.CoordType.SCREEN)
    print(label, (box.x, box.y, box.width, box.height), flush=True)
    for method in ("action", "pointer", "key"):
        if method == "action":
            for index in range(source.get_n_actions()):
                if source.do_action(index):
                    break
        elif method == "pointer":
            motion(display, -1, int(box.x + box.width / 2), int(box.y + box.height / 2), 0)
            sync(display, 0)
            for pressed in (1, 0):
                button(display, 1, pressed, 0)
                sync(display, 0)
                time.sleep(0.1)
        else:
            source.grab_focus()
            for pressed in (1, 0):
                key(display, 36, pressed, 0)
                sync(display, 0)
        node = wait_for(result, 3)
        if node:
            return node
    raise RuntimeError(f"{label} did not expose {result}")

def resize_window(width, height):
    root = symbol(x11, "XDefaultRootWindow", ulong, ptr)(display)
    query = symbol(x11, "XQueryTree", integer, ptr, ulong, C.POINTER(ulong), C.POINTER(ulong),
                   C.POINTER(C.POINTER(ulong)), C.POINTER(uint))
    get_name = symbol(x11, "XFetchName", integer, ptr, ulong, C.POINTER(ptr))
    free = symbol(x11, "XFree", integer, ptr)
    parent, root_out, children, count = ulong(), ulong(), C.POINTER(ulong)(), uint()
    assert query(display, root, C.byref(root_out), C.byref(parent), C.byref(children), C.byref(count))
    try:
        for index in range(count.value):
            name = ptr()
            if get_name(display, children[index], C.byref(name)) and name.value:
                try:
                    if b"Urivf Testbed 3" in C.string_at(name):
                        symbol(x11, "XResizeWindow", integer, ptr, ulong, uint, uint)(
                            display, children[index], width, height)
                        sync(display, 0)
                        return
                finally:
                    free(name)
    finally:
        if children:
            free(children)
    raise RuntimeError("missing Testbed X11 window")

def probe():
    editor = activate("Platform views Tab", "Composited GTK editor")
    box = editor.get_extents(Atspi.CoordType.SCREEN)
    assert box.width > 0 and box.height > 0
    frame = wait_for("Urivf Testbed 3 0.1.0")
    initial = frame.get_extents(Atspi.CoordType.SCREEN)
    resize_window(initial.width - 64, initial.height - 48)
    for _ in range(20):
        new_size = frame.get_extents(Atspi.CoordType.SCREEN)
        if new_size.width != initial.width and new_size.height != initial.height:
            break
        time.sleep(0.1)
    assert new_size.width != initial.width and new_size.height != initial.height
    assert lookup("Composited GTK editor")
    activate("Dispose controls", "Create controls")
    assert wait_for("Composited GTK editor", present=False)
    restored = activate("Create controls", "Composited GTK editor")
    assert restored.get_extents(Atspi.CoordType.SCREEN).width > 0
    print("GTK native EDIT shown, resized, disposed and recreated", flush=True)

if __name__ == "__main__":
    manifest = Path(sys.argv[1]).resolve()
    release = json.loads(manifest.read_text())
    artifact = next(a for a in release["artifacts"] if a["format"] == "binary")
    app = subprocess.Popen([str(manifest.parent / artifact["file"])])
    try:
        probe()
    finally:
        app.terminate()
        try:
            app.wait(timeout=10)
        except subprocess.TimeoutExpired:
            app.kill()
            app.wait()

