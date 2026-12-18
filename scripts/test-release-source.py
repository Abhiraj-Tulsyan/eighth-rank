"""Exercise both release gates without GitHub, signing keys or real waits."""
import importlib.util
import json
import subprocess
import unittest
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import call, patch

spec = importlib.util.spec_from_file_location('release', Path(__file__).with_name('check-release-source.py'))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def run(**changes):
    return dict(dict(head_branch='main', event='push', status='completed', conclusion='success',
                     run_number=1, head_sha='abc', html_url='test'), **changes)


def response(*runs):
    return {'workflow_runs': list(runs)}


class ReleaseChecks(unittest.TestCase):
    def setUp(self):
        self.api = self.enterContext(patch.object(release, 'api'))
        self.sleep = self.enterContext(patch.object(release.time, 'sleep'))
        self.enterContext(patch('builtins.print'))

    def test_tag_immediately_after_merge_waits_for_both_registrations(self):
        self.api.side_effect = [
            response(run()), response(),
            response(run(status='in_progress', conclusion=None)), response(run(status='queued', conclusion=None)),
        ]
        release.wait_for_runs('org/repo', 'abc', start_build=True)
        self.sleep.assert_called_once()
        expected = [call(f'repos/org/repo/actions/workflows/{name}.yml/runs?branch=main&event=push&head_sha=abc')
                    for name in ('ci', 'android')]
        self.assertEqual(self.api.call_args_list, expected * 2)

    def test_confirmation_requires_both_successes_in_the_same_poll(self):
        underway = response(run(status='in_progress', conclusion=None))
        green = response(run())
        self.api.side_effect = [underway, green, green, underway, green, green]
        release.wait_for_runs('org/repo', 'abc', start_build=False)
        self.assertEqual(self.sleep.call_count, 2)

    def test_missing_or_unfinished_checks_time_out(self):
        for early, result in [(True, response()), (False, response(run(status='pending', conclusion=None)))]:
            with self.subTest(early=early), self.assertRaises(TimeoutError):
                self.api.return_value = result
                release.wait_for_runs('org/repo', 'abc', start_build=early)

    def test_bad_latest_run_blocks_both_gates_even_after_success(self):
        for field, value in [('status', 'pending'), ('conclusion', 'cancelled'), ('conclusion', 'failure'),
                             ('conclusion', 'skipped'), ('conclusion', 'timed_out'), ('conclusion', 'neutral'),
                             ('head_sha', 'other'), ('event', 'pull_request'), ('head_branch', 'feature')]:
            for early in (True, False):
                with self.subTest(field=field, value=value, early=early), self.assertRaises(ValueError):
                    newer = run(run_number=2, **{field: value})
                    self.api.side_effect = [response(run()), response(newer, run())]
                    release.wait_for_runs('org/repo', 'abc', start_build=early)
        self.sleep.assert_not_called()

    def test_tag_must_match_the_app_versions(self):
        with chdir(Path(__file__).resolve().parents[1]):
            tag = 'v' + json.loads(Path('package.json').read_text())['version']
            release.check_version(tag)
            with self.assertRaisesRegex(ValueError, 'does not match'):
                release.check_version(tag + '-other')

    def test_all_three_versions_must_match_the_tag(self):
        with TemporaryDirectory() as tmp, chdir(tmp):
            Path('src-tauri').mkdir()
            files = {Path('package.json'): '{"version":"1.0.0"}',
                     Path('src-tauri/tauri.conf.json'): '{"version":"1.0.0"}',
                     Path('src-tauri/Cargo.toml'): '[package]\nversion="1.0.0"'}
            for path, text in files.items():
                path.write_text(text)
            release.check_version('v1.0.0')
            for path, text in files.items():
                with self.subTest(path=path):
                    path.write_text(text.replace('1.0.0', '1.0.1'))
                    with self.assertRaises(ValueError):
                        release.check_version('v1.0.0')
                    path.write_text(text)

    def test_tagged_merge_can_start_the_draft_during_ci(self):
        with patch.object(release, 'check_version') as version, \
                patch.object(subprocess, 'check_output', return_value='abc\n'), patch.object(subprocess, 'run'):
            self.api.side_effect = [response(run()), response(run(status='queued', conclusion=None)), {'sha': 'abc'}]
            release.verify('org/repo', 'v1', 'abc', True)
            version.assert_called_once_with('v1')
            self.sleep.assert_not_called()
            self.api.assert_called_with('repos/org/repo/commits/tags/v1')

    def test_checkout_main_ancestry_and_live_tag_must_match(self):
        with patch.object(release, 'check_version'), patch.object(subprocess, 'check_output', return_value='abc\n'), \
                patch.object(subprocess, 'run') as ancestry:
            with self.assertRaisesRegex(ValueError, 'Checkout'):
                release.verify('org/repo', 'v1', 'other', True)
            ancestry.side_effect = subprocess.CalledProcessError(1, 'git')
            with self.assertRaises(subprocess.CalledProcessError):
                release.verify('org/repo', 'v1', 'abc', True)
            ancestry.assert_called_once_with(['git', 'merge-base', '--is-ancestor', 'abc',
                                              'refs/remotes/origin/main'], check=True)
            self.api.assert_not_called()
            ancestry.side_effect = None
            self.api.side_effect = [response(run()), response(run()), {'sha': 'other'}]
            with self.assertRaisesRegex(ValueError, 'no longer points'):
                release.verify('org/repo', 'v1', 'abc', False)
            self.api.assert_called_with('repos/org/repo/commits/tags/v1')


if __name__ == '__main__':
    unittest.main()
