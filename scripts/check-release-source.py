"""Build a draft during main CI. Require both green runs before finalizing it."""
import argparse
import json
import os
import subprocess
import time
import tomllib
from pathlib import Path
from urllib.parse import quote

WORKFLOWS = ('ci.yml', 'android.yml')
IN_FLIGHT = {'requested', 'waiting', 'pending', 'queued', 'in_progress'}


def check_version(tag):
    versions = (json.loads(Path('package.json').read_text())['version'],
                json.loads(Path('src-tauri/tauri.conf.json').read_text())['version'],
                tomllib.loads(Path('src-tauri/Cargo.toml').read_text())['package']['version'])
    if any(tag != 'v' + version for version in versions):
        raise ValueError(f'Tag {tag} does not match the app versions {versions}')


def api(path):
    return json.loads(subprocess.check_output(['gh', 'api', path]))


def run_status(runs, sha):
    if not runs:
        return 'missing'
    run = max(runs, key=lambda entry: entry['run_number'])
    if (run['head_sha'], run['head_branch'], run['event']) != (sha, 'main', 'push'):
        raise ValueError(f'Expected a main push for {sha}: {run["html_url"]}')
    if run['status'] == 'completed' and run['conclusion'] == 'success':
        return 'success'
    if run['status'] in IN_FLIGHT and run['conclusion'] is None:
        return run['status']
    raise ValueError(f'Main check for {sha}: {run["status"]}/{run["conclusion"]} at {run["html_url"]}')


def wait_for_runs(repo, sha, start_build):
    # A tag pushed immediately after merging can beat workflow registration.
    # Re-read both on each poll so a newer run supersedes even an earlier pass.
    attempts, interval = (13, 10) if start_build else (181, 30)
    for attempt in range(attempts):
        states = {}
        for workflow in WORKFLOWS:
            path = f'repos/{repo}/actions/workflows/{workflow}/runs?branch=main&event=push&head_sha={sha}'
            states[workflow] = run_status(api(path)['workflow_runs'], sha)
        print(f'Main push {sha}: {states}', flush=True)
        if all(s == 'success' or (start_build and s in IN_FLIGHT) for s in states.values()):
            return
        if attempt + 1 < attempts:
            time.sleep(interval)
    raise TimeoutError(f'Cannot proceed with main checks for {sha}: {states}')


def verify(repo, tag, event_sha, start_build):
    check_version(tag)
    sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    if sha != event_sha:
        raise ValueError('Checkout does not match the tag push')
    subprocess.run(['git', 'merge-base', '--is-ancestor', sha, 'refs/remotes/origin/main'], check=True)
    wait_for_runs(repo, sha, start_build)
    # Check the live tag again after waiting, including on a workflow rerun.
    if api(f'repos/{repo}/commits/tags/{quote(tag, safe="")}')['sha'] != sha:
        raise ValueError(f'Tag {tag} no longer points to {sha}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--start-build', action='store_true', help='Allow unfinished main checks for draft builds')
    args = parser.parse_args()
    verify(os.environ['GITHUB_REPOSITORY'], os.environ['GITHUB_REF_NAME'], os.environ['GITHUB_SHA'], args.start_build)
