#!/usr/bin/env python3
"""Give every tracked file and directory a modification time derived from its git content hash.

A fresh checkout gets new times, and Go's test cache keys the files a test opens on time and size, so
unchanged tests would rerun on every CI job. Never use one constant time instead: a same-size edit
would then be missed.

    python3 -I tools/stamp-mtimes.py <repo root>
"""
import os
import subprocess
import sys


def stamp_tree(root):
    def git(*args):
        return subprocess.check_output(["git", "-C", root, *args])

    def stamp(path, digest):
        when = 946684800 + int(digest[:7], 16)  # between 2000 and mid-2008
        os.utime(os.path.join(os.fsencode(root), path), (when, when), follow_symlinks=False)

    for entry in git("ls-files", "-s", "-z").split(b"\0"):
        if entry:
            meta, path = entry.split(b"\t", 1)
            stamp(path, meta.split()[1])
    for entry in git("ls-tree", "-r", "-t", "-d", "-z", "HEAD").split(b"\0"):
        if entry:
            meta, path = entry.split(b"\t", 1)
            stamp(path, meta.split()[2])
    stamp(b".", git("rev-parse", "HEAD:").strip())


if __name__ == "__main__":
    stamp_tree(sys.argv[1])
