"""Render Snapcraft input from the current, verified 8th Rank release."""
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

REPO = "Abhiraj-Tulsyan/eighth-rank"
URL = "https://github.com/" + REPO
TEMPLATE = Path(__file__).resolve().parent


def prepare(tag, metadata, assets, dest):
    if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag):
        raise ValueError("Expected vX.Y.Z")
    if metadata["tag_name"] != tag or metadata["draft"] or metadata["prerelease"]:
        raise ValueError("Only the latest full release may be packaged")
    version = tag[1:]
    filename = f"8th.Rank_{version}_amd64.deb"
    url = f"{URL}/releases/download/{tag}/{filename}"
    deb, = [a for a in metadata["assets"] if a["name"] == filename]
    if deb["browser_download_url"] != url:
        raise ValueError("Expected a versioned GitHub release asset")
    with (assets / filename).open("rb") as fh:
        digest = hashlib.file_digest(fh, "sha256").hexdigest()
    if deb["digest"] != "sha256:" + digest:
        raise ValueError("Asset digest mismatch")
    sums = (assets / "SHA256SUMS.txt").read_text().splitlines()
    if [line.split() for line in sums if line.split()[-1:] == [filename]] != [[digest, filename]]:
        raise ValueError("Missing, duplicate or mismatched SHA256SUMS entry")
    data = (TEMPLATE / "snapcraft.yaml").read_text()
    for field, value in [
        ("version:", " " + json.dumps(version)),
        ("  " + URL + "/releases/tag/", tag),
        ("    source:", " " + url),
        ("    source-checksum:", " sha256/" + digest),
    ]:
        data, count = re.subn("^" + re.escape(field) + ".*$", field + value, data, flags=re.M)
        if count != 1:
            raise ValueError("Ambiguous template field " + field)
    dest.mkdir()
    (dest / "snapcraft.yaml").write_text(data)
    shutil.copy2(TEMPLATE / "start", dest / "start")
    shutil.copy2(TEMPLATE.parents[1] / "docs/assets/logo-512.png", dest / "icon.png")


if __name__ == "__main__":
    _, tag, assets, dest = sys.argv
    root = Path(assets)
    prepare(tag, json.loads((root / "latest.json").read_text()), root, Path(dest))
