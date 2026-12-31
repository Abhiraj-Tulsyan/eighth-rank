"""Check Android backup policy and release packages without access to signing keys."""
import argparse
import hashlib
import json
import struct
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


# The APK from GitHub updates itself (UpdatesPlugin.kt). Google Play forbids that to its copies, so the
# bundle has neither the permissions nor the code (app/build.gradle.kts).
UPDATE_PERMISSIONS = {'android.permission.' + name for name in (
    'REQUEST_INSTALL_PACKAGES', 'UPDATE_PACKAGES_WITHOUT_USER_ACTION')}
# Our code by a text of its own, and Android's installer by its class, which any code that uses it names.
UPDATE_CODE = {b'org.eighthrank.chess.UPDATE_ANSWER.', b'Landroid/content/pm/PackageInstaller$Session;'}


def check_update(name, manifest, archive, wanted):
    asked = {e.get(ANDROID + 'name') for e in manifest.iter() if e.tag.startswith('uses-permission')}
    if asked & UPDATE_PERMISSIONS != (UPDATE_PERMISSIONS if wanted else set()):
        raise ValueError(f'The {name} asks for the wrong update permissions: {sorted(asked & UPDATE_PERMISSIONS)}')
    code = [archive.read(file) for file in archive.namelist() if file.endswith('.dex')]
    found = {text for text in UPDATE_CODE if any(text in dex for dex in code)}
    if not code or found != (UPDATE_CODE if wanted else set()):
        raise ValueError(f'The {name} must {"" if wanted else "not "}hold the code that installs an update')


def check_puzzles(archive, prefix, source):
    asset = prefix + 'assets/puzzles.bin'
    if [name for name in archive.namelist() if name.endswith(('/puzzles.bin', '/puzzles.tsv.gz', '/puzzles.tsv'))] != [asset]:
        raise ValueError('Expected one shared puzzle asset')
    if archive.read(asset) != source:
        raise ValueError('Unexpected puzzle data')
    for name in archive.namelist():
        if name.endswith('/libeighth_rank_lib.so') and source in archive.read(name):
            raise ValueError(f'Duplicate puzzle data in {name}')


def check_maia(archive, prefix, model, licence):
    asset = prefix + 'assets/maia3-5m.onnx'
    if [name for name in archive.namelist() if name.endswith('.onnx')] != [asset]:
        raise ValueError('Expected one shared Maia model')
    if archive.read(asset) != model:
        raise ValueError('Unexpected Maia model')
    text = prefix + 'assets/maia3-5m-LICENSE.txt'
    if text not in archive.namelist() or archive.read(text) != licence:
        raise ValueError("Maia's licence is missing")
    for name in archive.namelist():
        if name.endswith('/libeighth_rank_lib.so') and model in archive.read(name):
            raise ValueError(f'Duplicate Maia model in {name}')


# Stockfish's universal build holds one copy of the engine per CPU level and
# runs the best one the CPU supports. Each copy is compiled in a namespace named
# after its level (Stockfish_armv8_dotprod) and carries the level's name, which
# its 'compiler' command prints. Both survive stripping.
STOCKFISH_LEVELS = {
    'arm64-v8a': (183, ('armv8', 'armv8-dotprod')),
    'x86_64': (62, ('x86-64', 'x86-64-sse41-popcnt', 'x86-64-avx2', 'x86-64-bmi2', 'x86-64-avxvnni',
                    'x86-64-avx512', 'x86-64-vnni512', 'x86-64-avx512icl')),
}


def check_stockfish(abi, data):
    machine, levels = STOCKFISH_LEVELS[abi]
    # A 64-bit little-endian ELF file for this ABI's processor (e_machine).
    if data[:6] != b'\x7fELF\x02\x01' or int.from_bytes(data[18:20], 'little') != machine:
        raise ValueError(f'lib/{abi}/libstockfish.so is not a 64-bit {abi} program')
    for level in levels:
        space = 'Stockfish_' + level.replace('-', '_')
        # Itanium C++ names write a namespace as its length and then its name.
        if f'{len(space)}{space}'.encode() not in data or b'\0' + level.encode() + b'\0' not in data:
            raise ValueError(f'lib/{abi}/libstockfish.so is not the universal build: no {level} engine')


# Android 15 and later also run on phones with 16 KiB memory pages. There a
# program or library loads only if every LOAD segment is aligned to 16 KiB or
# more and sits at the same place in a page in the file as in memory (the ELF
# rule: p_offset and p_vaddr congruent modulo the page size), and its
# read-only-after-start data (GNU_RELRO) does not end inside a page that also
# holds writable data. Android's guide "Support 16 KB page sizes" gives these
# checks; Google Play refuses updates without them from 1 February 2027.
PAGE = 0x4000
PT_LOAD, PT_GNU_RELRO = 1, 0x6474E552
PHDR = '<2I6Q'


def segments(name, data):
    """The program headers of a 64-bit little-endian ELF file: (type, offset, address, memory size, alignment)."""
    # Elf64_Ehdr is 64 bytes: e_phoff (8 bytes) at 32, e_phentsize and e_phnum (2 each) at 54.
    if data[:6] != b'\x7fELF\x02\x01' or len(data) < 64:
        raise ValueError(f'{name} is not a 64-bit little-endian ELF file')
    table, = struct.unpack_from('<Q', data, 32)
    size, count = struct.unpack_from('<2H', data, 54)
    # Elf64_Phdr: type, flags, offset, address, physical address, file size, memory size, alignment.
    if size != struct.calcsize(PHDR) or table + size * count > len(data):
        raise ValueError(f'{name} has a broken program header table')
    return [(kind, offset, address, memory, align) for kind, _, offset, address, _, _, memory, align
            in struct.iter_unpack(PHDR, data[table:table + size * count])]


def check_page_size(name, data):
    """Refuse a program or library that cannot load on 16 KiB pages; return its smallest LOAD alignment."""
    headers = segments(name, data)
    loads = [entry for entry in headers if entry[0] == PT_LOAD]
    if not loads:
        raise ValueError(f'{name} has no LOAD segments')
    for _, offset, address, _, align in loads:
        if align < PAGE or align & (align - 1):
            raise ValueError(f'{name} has a LOAD segment aligned to {align:#x}, not to 16 KiB ({PAGE:#x}) or more')
        if (offset - address) % PAGE:
            raise ValueError(f'{name} has a LOAD segment at {address:#x} from file offset {offset:#x}: '
                             'not at the same place in a 16 KiB page')
    for kind, _, address, size, _ in headers:
        end = address + size
        # Fine if it ends on a page boundary or where its LOAD segment ends:
        # then no writable data shares its last page.
        if kind == PT_GNU_RELRO and end % PAGE and all(start + length != end for _, _, start, length, _ in loads):
            raise ValueError(f'{name} ends its GNU_RELRO data at {end:#x}, inside a 16 KiB page of writable data')
    return min(align for *_, align in loads)


def native_libraries(archive, prefix):
    return {name[len(prefix):] for name in archive.namelist() if name.startswith(prefix + 'lib/') and name.endswith('.so')}


def check_libraries(direct, play):
    """Every native library: the same bytes in the APK and the AAB, loadable on 16 KiB pages, the right Stockfish."""
    names = native_libraries(direct, '')
    needed = {f'lib/{abi}/{lib}' for abi in STOCKFISH_LEVELS for lib in ('libeighth_rank_lib.so', 'libstockfish.so')}
    if names != native_libraries(play, 'base/') or not needed <= names:
        raise ValueError('The APK and the AAB must hold the same native libraries, the app and Stockfish for each ABI')
    for name in sorted(names):
        data = direct.read(name)
        digest = hashlib.sha256(data).hexdigest()
        if not data or digest != hashlib.sha256(play.read('base/' + name)).hexdigest():
            raise ValueError(f'Empty or different Android payload for {name}')
        print(name, digest)
        print(f'PASS {name} loads on 16 KiB pages: LOAD segments aligned to {check_page_size(name, data):#x} or more')
        if name.endswith('/libstockfish.so'):
            abi = name.split('/')[1]
            check_stockfish(abi, data)
            print(f'PASS {name} is the universal Stockfish:', ', '.join(STOCKFISH_LEVELS[abi][1]))


def check_packages(apk, bundle, bundletool, fdroid=None):
    direct_manifest = subprocess.check_output(['apkanalyzer', 'manifest', 'print', apk])
    play_manifest = subprocess.check_output(['java', '-jar', bundletool, 'dump', 'manifest', '--bundle=' + bundle])
    config = json.loads((MAIN.parents[4] / 'tauri.conf.json').read_text())
    direct_manifest, play_manifest = ET.fromstring(direct_manifest), ET.fromstring(play_manifest)
    check_metadata(direct_manifest, play_manifest, config)
    print('PASS Android package ID, version, version code and backup references', config['version'])
    with ZipFile(apk) as direct, ZipFile(bundle) as play:
        check_update('APK', direct_manifest, direct, True)
        check_update('Google Play bundle', play_manifest, play, False)
        print('PASS Only the APK can update itself')
        source = (MAIN.parents[4] / 'resources/puzzles.tsv.gz').read_bytes()
        check_puzzles(direct, '', source)
        check_puzzles(play, 'base/', source)
        print('PASS One shared Android puzzle asset', hashlib.sha256(source).hexdigest())
        maia = [(MAIN.parents[4] / 'resources' / name).read_bytes() for name in ('maia3-5m.onnx', 'maia3-5m-LICENSE.txt')]
        check_maia(direct, '', *maia)
        check_maia(play, 'base/', *maia)
        print('PASS One shared Maia model with its licence', hashlib.sha256(maia[0]).hexdigest())
        check_libraries(direct, play)
        if fdroid:
            manifest = ET.fromstring(subprocess.check_output(['apkanalyzer', 'manifest', 'print', fdroid]))
            check_metadata(direct_manifest, manifest, config)
            with ZipFile(fdroid) as store:
                check_update('F-Droid APK', manifest, store, False)
                marker = b'distribution:fdroid'
                for archive, expected in ((direct, False), (play, False), (store, True)):
                    if any(marker in archive.read(f) for f in archive.namelist() if f.endswith('.dex')) != expected:
                        raise ValueError('Only the F-Droid APK should select the F-Droid delivery route')
                check_puzzles(store, '', source)
                check_maia(store, '', *maia)
                check_libraries(store, play)
                print('PASS F-Droid delivery, shared content and identical native libraries')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--packages', nargs=3, metavar=('APK', 'AAB', 'BUNDLETOOL'))
    parser.add_argument('--fdroid', metavar='FDROID_APK')
    args = parser.parse_args()
    if args.fdroid and not args.packages:
        parser.error('--fdroid requires --packages')
    check_backup(MAIN)
    print('PASS Android cloud backup and device transfer exclusions')
    if args.packages:
        check_packages(*args.packages, fdroid=args.fdroid)
