import os
import subprocess
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ci-changed.sh")


class ChangedTest(unittest.TestCase):
    def test_skips_only_pull_requests_without_a_matching_file(self):
        with tempfile.TemporaryDirectory() as root:
            def git(*args):
                return subprocess.check_output(
                    ["git", "-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid",
                     "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", *args], text=True).strip()

            def commit(path):
                os.makedirs(os.path.join(root, os.path.dirname(path)), exist_ok=True)
                with open(os.path.join(root, path), "a") as f:
                    f.write("x")
                git("add", "-A")
                git("commit", "-qm", path)

            def ask(event, base, pattern="^desktop/"):
                env = dict(os.environ, EVENT=event, BASE=base)
                return subprocess.check_output(["bash", SCRIPT, pattern], cwd=root, env=env, text=True,
                                               stderr=subprocess.DEVNULL).strip()

            git("init", "-q")
            commit("README")
            base = git("rev-parse", "HEAD")
            commit("agent/a.go")
            self.assertEqual(ask("pull_request", base), "false")
            self.assertEqual(ask("pull_request", base, "("), "true")
            self.assertEqual(ask("push", base), "true")
            self.assertEqual(ask("pull_request", ""), "true")
            self.assertEqual(ask("pull_request", "0" * 40), "true")
            commit("desktop/b.rs")
            commit("agent/c.go")
            self.assertEqual(ask("pull_request", base), "true")
            before = git("rev-parse", "HEAD")
            commit("desktop/café.rs")
            self.assertEqual(ask("pull_request", before), "true")
            git("mv", "desktop/b.rs", "agent/b.rs")
            git("commit", "-qm", "move out")
            self.assertEqual(ask("pull_request", git("rev-parse", "HEAD~1")), "true")


if __name__ == "__main__":
    unittest.main()
