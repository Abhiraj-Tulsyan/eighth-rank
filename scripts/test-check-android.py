"""Verify backup and packaging guards against isolated broken examples."""
from io import BytesIO
from zipfile import ZipFile
import runpy
import shutil
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path


checks = runpy.run_path(str(Path(__file__).with_name('check-android.py')))
android = checks['ANDROID']


class AndroidChecks(unittest.TestCase):
    def test_real_backup_rules(self):
        checks['check_backup'](checks['MAIN'])

    def test_each_backup_route_must_exclude_reconnect_data(self):
        for resource, section in [('backup_rules', '.'), ('data_extraction_rules', 'cloud-backup'),
                                  ('data_extraction_rules', 'device-transfer')]:
            with self.subTest(route=section), tempfile.TemporaryDirectory() as temp:
                main = Path(temp)
                shutil.copy(checks['MAIN'] / 'AndroidManifest.xml', main)
                shutil.copytree(checks['MAIN'] / 'res/xml', main / 'res/xml')
                path = main / 'res/xml' / (resource + '.xml')
                tree = ET.parse(path)
                tree.find(section + '/exclude').set('domain', 'file')
                tree.write(path)
                with self.assertRaisesRegex(ValueError, 'Online reconnect'):
                    checks['check_backup'](main)

    def test_one_puzzle_asset_shared_across_abis(self):
        for prefix in ('', 'base/'):
            for case in ('ok', 'missing', 'duplicate', 'different', 'embedded'):
                with self.subTest(prefix=prefix, case=case), ZipFile(BytesIO(), 'w') as archive:
                    source = b'test puzzle collection'
                    if case != 'missing':
                        archive.writestr(prefix + 'assets/puzzles.tsv.gz', b'wrong' if case == 'different' else source)
                    if case == 'duplicate':
                        archive.writestr(prefix + 'assets/extra/puzzles.tsv.gz', source)
                    archive.writestr(prefix + 'lib/x86_64/libeighth_rank_lib.so',
                                     b'ELF' + (source if case == 'embedded' else b''))
                    if case == 'ok':
                        checks['check_puzzles'](archive, prefix, source)
                    else:
                        with self.assertRaisesRegex(ValueError, 'puzzle'):
                            checks['check_puzzles'](archive, prefix, source)

    def test_package_metadata_must_match(self):
        config = {'identifier': 'org.example.test', 'version': '1.0.0'}

        def manifest():
            root = ET.Element('manifest', {'package': config['identifier'], android + 'versionName': '1.0.0',
                                           android + 'versionCode': '100'})
            ET.SubElement(root, 'application', {android + key: '@xml/rules' for key in
                                               ('dataExtractionRules', 'fullBackupContent')})
            return root

        checks['check_metadata'](manifest(), manifest(), config)
        for key in ['package', android + 'versionName', android + 'versionCode']:
            with self.subTest(attribute=key):
                play = manifest()
                play.set(key, 'different')
                with self.assertRaisesRegex(ValueError, 'mismatch'):
                    checks['check_metadata'](manifest(), play, config)


if __name__ == '__main__':
    unittest.main()
