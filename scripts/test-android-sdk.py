"""Exercise the CI tool selector without downloading any Android packages."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path


class AndroidSdkChecks(unittest.TestCase):
    def test_sdk_tools_stay_on_the_selected_version_across_steps(self):
        script = Path(__file__).with_name('android-sdk.sh').resolve()
        for revision in ['19.0', '24.0']:
            with self.subTest(revision=revision), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                latest = root / 'cmdline-tools/latest'
                (latest / 'bin').mkdir(parents=True)
                (latest / 'source.properties').write_text(f'Pkg.Revision={revision}\n')
                manager = latest / 'bin/sdkmanager'
                manager.write_text("""#!/bin/bash
set -eu
test "$1" = "cmdline-tools;24.0"
mkdir -p "$ANDROID_HOME/cmdline-tools/24.0/bin"
echo Pkg.Revision=24.0 > "$ANDROID_HOME/cmdline-tools/24.0/source.properties"
""")
                manager.chmod(0o755)
                github_path = root / 'paths'
                env = dict(os.environ, ANDROID_HOME=temp, GITHUB_PATH=str(github_path))
                selected = subprocess.check_output(
                    ['bash', '-ec', 'source "$1"; printf "%s" "${PATH%%:*}"', 'test', str(script)],
                    env=env, text=True)
                expected = latest if revision == '24.0' else root / 'cmdline-tools/24.0'
                self.assertEqual(selected, str(expected / 'bin'))
                self.assertEqual(github_path.read_text().splitlines(), [selected])


if __name__ == '__main__':
    unittest.main()
