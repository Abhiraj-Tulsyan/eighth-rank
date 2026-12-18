"""Check release eligibility without touching GitHub or signing keys."""
import json
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch

checks = runpy.run_path(str(Path(__file__).with_name('check-release-source.py')))
check_run = checks['check_run']


class ReleaseChecks(unittest.TestCase):
    def test_tag_must_match_the_app_versions(self):
        tag = 'v' + json.loads(Path('package.json').read_text())['version']
        checks['check_version'](tag)
        with self.assertRaisesRegex(ValueError, 'does not match'):
            checks['check_version'](tag + '-other')

    def test_one_mismatched_version_is_enough_to_stop_a_release(self):
        files = ('package.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml')
        for stale in files:
            with self.subTest(stale=stale):
                versions = {name: '1.2.2' if name == stale else '1.2.3' for name in files}
                contents = {Path(name): json.dumps({'version': versions[name]}) for name in files[:2]}
                contents[Path(files[2])] = f'[package]\nversion = "{versions[files[2]]}"'
                with patch.object(Path, 'read_text', autospec=True, side_effect=contents.__getitem__):
                    with self.assertRaisesRegex(ValueError, 'does not match'):
                        checks['check_version']('v1.2.3')

    def test_only_latest_green_main_push_for_tag_commit_can_build(self):
        green = dict(head_branch='main', event='push', status='completed', conclusion='success',
                     run_number=1, head_sha='abc', html_url='test')
        check_run([green], 'abc')
        with self.assertRaises(ValueError):
            check_run([], 'abc')
        for field, value in [('status', 'pending'), ('conclusion', 'cancelled'), ('conclusion', 'failure'),
                             ('head_sha', 'other'), ('event', 'pull_request'), ('head_branch', 'feature')]:
            with self.subTest(field=field, value=value):
                newer = dict(green, run_number=2)
                newer[field] = value
                with self.assertRaises(ValueError):
                    check_run([newer, green], 'abc')


if __name__ == '__main__':
    unittest.main()
