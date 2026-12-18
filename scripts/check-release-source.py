"""Allow installers only for a version tested on main by both workflows."""
import json
import os
import subprocess
import tomllib
from pathlib import Path


def check_run(runs, sha):
    if not runs:
        raise ValueError('No matching main push run')
    run = max(runs, key=lambda entry: entry['run_number'])
    if (run['head_sha'], run['head_branch'], run['event'], run['status'], run['conclusion']) != (
            sha, 'main', 'push', 'completed', 'success'):
        raise ValueError(f'Check the main run for {sha} before tagging: {run["html_url"]}')


def check_version(tag):
    versions = (json.loads(Path('package.json').read_text())['version'],
                json.loads(Path('src-tauri/tauri.conf.json').read_text())['version'],
                tomllib.loads(Path('src-tauri/Cargo.toml').read_text())['package']['version'])
    if any(tag != 'v' + version for version in versions):
        raise ValueError(f'Tag {tag} does not match the app versions {versions}')


if __name__ == '__main__':
    repo = os.environ['GITHUB_REPOSITORY']
    sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    check_version(os.environ['GITHUB_REF_NAME'])
    for workflow in ['ci.yml', 'android.yml']:
        path = f'repos/{repo}/actions/workflows/{workflow}/runs?branch=main&event=push&head_sha={sha}'
        runs = json.loads(subprocess.check_output(['gh', 'api', path]))['workflow_runs']
        check_run(runs, sha)
        print(f'PASS {workflow} on main at {sha}')
