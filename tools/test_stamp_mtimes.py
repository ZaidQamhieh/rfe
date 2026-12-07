import importlib.util
import os
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("stamp", os.path.join(os.path.dirname(__file__), "stamp-mtimes.py"))
stamp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stamp)


class StampTest(unittest.TestCase):
    def test_times_follow_content(self):
        with tempfile.TemporaryDirectory() as root:
            def git(*args):
                subprocess.check_call(["git", "-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid",
                                       "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", *args],
                                      stdout=subprocess.DEVNULL)

            os.mkdir(os.path.join(root, "d"))
            path = os.path.join(root, "d", "f")

            def times_after(content):
                with open(path, "w") as f:
                    f.write(content)
                git("add", "-A")
                git("commit", "-qm", content)
                stamp.stamp_tree(root)
                return [os.stat(p).st_mtime_ns for p in (path, os.path.dirname(path), root)]

            git("init", "-q")
            first = times_after("aaaa")
            same_size = times_after("bbbb")
            again = times_after("aaaa")
            for one, two in zip(first, same_size):
                self.assertNotEqual(one, two)
            self.assertEqual(first, again)


if __name__ == "__main__":
    unittest.main()
