"""Check Android backup policy and release packages without access to signing keys."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path
import xml.etree.ElementTree as ET
from zipfile import ZipFile

MAIN = Path(__file__).resolve().parents[1] / 'src-tauri/gen/android/app/src/main'
ANDROID = '{http://schemas.android.com/apk/res/android}'


def check_backup(main):
    app = ET.parse(main / 'AndroidManifest.xml').find('application')
    # Tauri's app_data_dir on Android is the app data root, not files/.
    for attr, resource, sections in (
        ('fullBackupContent', 'backup_rules', ['.']),
        ('dataExtractionRules', 'data_extraction_rules', ['cloud-backup', 'device-transfer']),
    ):
        if app.get(ANDROID + attr) != '@xml/' + resource:
            raise ValueError(f'Missing Android manifest reference for {attr}')
        rules = ET.parse(main / 'res/xml' / (resource + '.xml'))
        for section in sections:
            entries = rules.findall(section + '/exclude')
            if [e.attrib for e in entries] != [{'domain': 'root', 'path': 'online-games'}]:
                raise ValueError(f'{resource} {section} must exclude only the Online reconnect directory')
        if rules.findall('.//include'):
            raise ValueError('Do not restrict backups of ordinary saved games')


def check_metadata(direct, play, config):
    for attr, expected in (
        ('package', config['identifier']),
        (ANDROID + 'versionName', config['version']),
        (ANDROID + 'versionCode', direct.get(ANDROID + 'versionCode')),
    ):
        if not expected or direct.get(attr) != expected or play.get(attr) != expected:
            raise ValueError(f'Android package mismatch for {attr}')
    for manifest in (direct, play):
        for attr in ('dataExtractionRules', 'fullBackupContent'):
            if not manifest.find('application').get(ANDROID + attr):
                raise ValueError(f'Packaged manifest missing {attr}')


def check_puzzles(archive, prefix, source):
    asset = prefix + 'assets/puzzles.bin'
    if [name for name in archive.namelist() if name.endswith(('/puzzles.bin', '/puzzles.tsv.gz', '/puzzles.tsv'))] != [asset]:
        raise ValueError('Expected one shared puzzle asset')
    if archive.read(asset) != source:
        raise ValueError('Unexpected puzzle data')
    for name in archive.namelist():
        if name.endswith('/libeighth_rank_lib.so') and source in archive.read(name):
            raise ValueError(f'Duplicate puzzle data in {name}')


def check_packages(apk, bundle, bundletool):
    direct_manifest = subprocess.check_output(['apkanalyzer', 'manifest', 'print', apk])
    play_manifest = subprocess.check_output(['java', '-jar', bundletool, 'dump', 'manifest', '--bundle=' + bundle])
    config = json.loads((MAIN.parents[4] / 'tauri.conf.json').read_text())
    check_metadata(ET.fromstring(direct_manifest), ET.fromstring(play_manifest), config)
    print('PASS Android package ID, version, version code and backup references', config['version'])
    with ZipFile(apk) as direct, ZipFile(bundle) as play:
        source = (MAIN.parents[4] / 'resources/puzzles.tsv.gz').read_bytes()
        check_puzzles(direct, '', source)
        check_puzzles(play, 'base/', source)
        print('PASS One shared Android puzzle asset', hashlib.sha256(source).hexdigest())
        for arch in ('arm64-v8a', 'x86_64'):
            for lib in ('libeighth_rank_lib.so', 'libstockfish.so'):
                name = f'lib/{arch}/{lib}'
                digest = hashlib.sha256(direct.read(name)).hexdigest()
                if not direct.getinfo(name).file_size or digest != hashlib.sha256(play.read('base/' + name)).hexdigest():
                    raise ValueError(f'Empty or different Android payload for {name}')
                print(name, digest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--packages', nargs=3, metavar=('APK', 'AAB', 'BUNDLETOOL'))
    args = parser.parse_args()
    check_backup(MAIN)
    print('PASS Android cloud backup and device transfer exclusions')
    if args.packages:
        check_packages(*args.packages)
