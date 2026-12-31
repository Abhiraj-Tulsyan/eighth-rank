"""Run with python3 packaging/snap/test-release.py."""
import hashlib
import runpy
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
prepare = runpy.run_path(str(HERE / "prepare-release.py"))["prepare"]


class Preparation(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        self.dest = self.root / "out"
        self.tag = "v1.2.3"
        self.name = "8th.Rank_1.2.3_amd64.deb"
        (self.root / self.name).write_bytes(b"fixture")
        self.digest = hashlib.sha256(b"fixture").hexdigest()
        (self.root / "SHA256SUMS.txt").write_text(f"{self.digest}  {self.name}\n")
        self.url = f"https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/download/{self.tag}/{self.name}"
        self.asset = {"name": self.name, "browser_download_url": self.url, "digest": "sha256:" + self.digest}
        self.meta = {"tag_name": self.tag, "draft": False, "prerelease": False, "assets": [self.asset]}

    def render(self):
        prepare(self.tag, self.meta, self.root, self.dest)

    def reject(self):
        self.assertRaises(ValueError, self.render)
        self.assertFalse(self.dest.exists())

    def test_next_version(self):
        self.render()
        recipe = (self.dest / "snapcraft.yaml").read_text()
        for entry in ['version: "1.2.3"', "/tag/v1.2.3", self.url, "sha256/" + self.digest, "grade: stable"]:
            self.assertIn(entry, recipe)
        self.assertNotIn("1.0.1", recipe)
        self.assertEqual((self.dest / "icon.png").read_bytes(), (HERE.parents[1] / "docs/assets/logo-512.png").read_bytes())

    def test_corrupt_asset(self):
        (self.root / self.name).write_bytes(b"changed")
        self.reject()

    def test_wrong_host(self):
        self.asset["browser_download_url"] = "https://example.org/file"
        self.reject()

    def test_absent_checksum(self):
        (self.root / "SHA256SUMS.txt").write_text("")
        self.reject()

    def test_ambiguous(self):
        self.meta["assets"].append(self.asset)
        self.reject()

    def test_old_event(self):
        self.meta["tag_name"] = "v1.2.4"
        self.reject()

    def test_prerelease(self):
        self.meta["prerelease"] = True
        self.reject()

    def test_draft(self):
        self.meta["draft"] = True
        self.reject()

    def test_bad_input(self):
        self.tag = "../bad"
        self.reject()


if __name__ == "__main__":
    unittest.main()
