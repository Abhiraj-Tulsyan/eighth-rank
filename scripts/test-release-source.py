"""Check release eligibility without touching GitHub or signing keys."""
import runpy
import unittest
from pathlib import Path

check_run = runpy.run_path(str(Path(__file__).with_name('check-release-source.py')))['check_run']


class ReleaseChecks(unittest.TestCase):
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
