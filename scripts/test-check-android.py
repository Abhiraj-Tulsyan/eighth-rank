"""Verify backup and packaging guards against isolated broken examples."""
from base64 import b64decode
from contextlib import redirect_stdout
from io import BytesIO, StringIO
from zipfile import ZipFile
import re
import runpy
import shutil
import struct
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zlib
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

    # Somebody else's code that installs an app, compiled (javac 21, d8 8.10.9) and compressed:
    #   class Other { void install(PackageInstaller.Session s, IntentSender answer) { s.commit(answer); } }
    OTHER_INSTALLER = zlib.decompress(b64decode(
        'eNplks9r1EAUx99kf6kVWUrPEgdPsmmSmjabXRGFHiwEKlT21MtsZrabNr9I4rJQWnoREbzpQVCwN0EEPfgvCIIHKfTYa/8Dj4K+'
        '2WTZoC98Mm/m/ZjJ5MvF9Jpx14YHL9TTjVeXD++cvf29O1p59OHl6bezj58v1BpAAgDTgbUMpb1RAJagWG8g7xBMgy+wsDpyjhDk'
        'F3Ida1Zw8gTZRQTyDPmKfEd+ID+Rc+QCuSRFrVL2rpd7NUpfWrP0NzGxVfouqRwCq6/O3gSulH2qNp//QZPjc6WYk9mz+I6kLTNv'
        'YH4NlMp6pCpwC9cJLM4q92re8yM/vw8tdzsfi7QPN10W8TT2ue7FUS6iXN+aDTsi4jKu/RdPQv0x8w7YntiKspwFgUhv74gs8+Oo'
        'D8vuPpswPWDRnr493Bde3gcyAGXgQm3gutD04jD0c2j5RS28J8fHm91DOsSWuCXtUS6mtEMxL/EDlmNXLYy5wEAqAsEygcExyzRv'
        'LLyD7GmY0d6IBZno0NCPNJb4tLdmdWg2ZpqJRcxm3Owy27A2jKHtONywumvCcmzPNBxmrw9H9sgxuew6Ean8CCzqrprGqqNxMaFH'
        '8gIJnJzUXysEPsl7XIL5v1iMc80p/+hurr1GRXfNivaIWtRI/ZF24UvNKGrRU2oS1CJ/poF24Uud/wVFJIyu'))

    def test_only_the_apk_updates_itself(self):
        both = ['REQUEST_INSTALL_PACKAGES', 'UPDATE_PACKAGES_WITHOUT_USER_ACTION']
        answer = b'dex org.eighthrank.chess.UPDATE_ANSWER. more' + self.OTHER_INSTALLER
        for name, permissions, codes, apk, play in (
            ('all of it', both, [b'dex', answer], True, False),
            ('none of it', [], [b'dex', b'dex'], False, True),
            ('one permission', both[:1], [answer], False, False),
            ('the other permission', both[1:], [answer], False, False),
            ('only the code', [], [answer], False, False),
            ('other code that installs an app', [], [b'dex', self.OTHER_INSTALLER], False, False),
            ('an update without its installer', both, [b'org.eighthrank.chess.UPDATE_ANSWER.'], False, False),
            ('only the permissions', both, [b'dex'], False, False),
            ('no code at all', [], [], False, False),
        ):
            manifest = ET.Element('manifest')
            for permission in ['INTERNET', *permissions]:
                ET.SubElement(manifest, 'uses-permission', {android + 'name': 'android.permission.' + permission})
            with ZipFile(BytesIO(), 'w') as archive:
                for i, code in enumerate(codes):
                    archive.writestr(f'base/dex/classes{i or ""}.dex', code)
                for wanted, good in ((True, apk), (False, play)):
                    with self.subTest(package=name, wanted=wanted):
                        if good:
                            checks['check_update']('package', manifest, archive, wanted)
                        else:
                            with self.assertRaisesRegex(ValueError, 'update'):
                                checks['check_update']('package', manifest, archive, wanted)

    def test_one_puzzle_asset_shared_across_abis(self):
        for prefix in ('', 'base/'):
            for case in ('ok', 'missing', 'duplicate', 'different', 'embedded'):
                with self.subTest(prefix=prefix, case=case), ZipFile(BytesIO(), 'w') as archive:
                    source = b'test puzzle collection'
                    if case != 'missing':
                        archive.writestr(prefix + 'assets/puzzles.bin', b'wrong' if case == 'different' else source)
                    if case == 'duplicate':
                        archive.writestr(prefix + 'assets/extra/puzzles.tsv.gz', source)
                    archive.writestr(prefix + 'lib/x86_64/libeighth_rank_lib.so',
                                     b'ELF' + (source if case == 'embedded' else b''))
                    if case == 'ok':
                        checks['check_puzzles'](archive, prefix, source)
                    else:
                        with self.assertRaisesRegex(ValueError, 'puzzle'):
                            checks['check_puzzles'](archive, prefix, source)

    def test_one_maia_model_with_its_licence(self):
        model, licence = b'test model', b'test licence'
        for prefix in ('', 'base/'):
            for case in ('ok', 'missing', 'duplicate', 'different', 'embedded', 'no licence', 'other licence'):
                with self.subTest(prefix=prefix, case=case), ZipFile(BytesIO(), 'w') as archive:
                    if case != 'missing':
                        archive.writestr(prefix + 'assets/maia3-5m.onnx', b'wrong' if case == 'different' else model)
                    if case == 'duplicate':
                        archive.writestr(prefix + 'assets/extra/maia.onnx', model)
                    if case != 'no licence':
                        archive.writestr(prefix + 'assets/maia3-5m-LICENSE.txt',
                                         b'wrong' if case == 'other licence' else licence)
                    archive.writestr(prefix + 'lib/x86_64/libeighth_rank_lib.so',
                                     b'ELF' + (model if case == 'embedded' else b''))
                    if case == 'ok':
                        checks['check_maia'](archive, prefix, model, licence)
                    else:
                        with self.assertRaisesRegex(ValueError, 'Maia'):
                            checks['check_maia'](archive, prefix, model, licence)

    # Expected values from Stockfish 19's Makefile (UNIVERSAL_ARCHES, and each
    # level compiled in namespace Stockfish_<level with - as _>), the Itanium C++
    # name rule (a namespace is written as its length, then its name) and the
    # ELF e_machine numbers (183 AArch64, 62 x86-64).
    ARM64 = [b'armv8', b'armv8-dotprod']
    ARM64_SPACES = [b'15Stockfish_armv8', b'23Stockfish_armv8_dotprod']
    X86_64 = [b'x86-64', b'x86-64-sse41-popcnt', b'x86-64-avx2', b'x86-64-bmi2', b'x86-64-avxvnni',
              b'x86-64-avx512', b'x86-64-vnni512', b'x86-64-avx512icl']
    X86_64_SPACES = [b'16Stockfish_x86_64', b'29Stockfish_x86_64_sse41_popcnt', b'21Stockfish_x86_64_avx2',
                     b'21Stockfish_x86_64_bmi2', b'24Stockfish_x86_64_avxvnni', b'23Stockfish_x86_64_avx512',
                     b'24Stockfish_x86_64_vnni512', b'26Stockfish_x86_64_avx512icl']

    @staticmethod
    def program(machine, names, spaces, elf_class=2):
        """A stripped Stockfish as the check sees it: ELF header, RTTI names, level names."""
        # e_ident (16 bytes: magic, class, little-endian, version, padding), e_type, e_machine.
        header = b'\x7fELF' + bytes([elf_class, 1, 1]) + bytes(9) + (2).to_bytes(2, 'little') \
            + machine.to_bytes(2, 'little') + bytes(44)
        rtti = b''.join(b'NSt6__ndk110__function6__funcIN' + space + b'6SearchE\0' for space in spaces)
        return header + rtti + b'Compilation architecture   : \0' + b''.join(name + b'\0' for name in names)

    def test_universal_stockfish_for_each_abi(self):
        checks['check_stockfish']('arm64-v8a', self.program(183, self.ARM64, self.ARM64_SPACES))
        checks['check_stockfish']('x86_64', self.program(62, self.X86_64, self.X86_64_SPACES))

    def test_single_level_stockfish_is_refused(self):
        # The APK used to hold ARCH=armv8 and ARCH=x86-64-sse41-popcnt builds:
        # one level each, in the plain namespace Stockfish.
        for abi, machine, name in [('arm64-v8a', 183, b'armv8'), ('x86_64', 62, b'x86-64-sse41-popcnt')]:
            with self.subTest(abi=abi):
                with self.assertRaisesRegex(ValueError, f'lib/{abi}/libstockfish.so is not the universal build'):
                    checks['check_stockfish'](abi, self.program(machine, [name], [b'9Stockfish']))

    def test_each_level_is_required(self):
        for abi, machine, names, spaces in [('arm64-v8a', 183, self.ARM64, self.ARM64_SPACES),
                                            ('x86_64', 62, self.X86_64, self.X86_64_SPACES)]:
            for i, name in enumerate(names):
                level = name.decode()
                # Without its code, without its name, or both.
                for kept_names, kept_spaces in [(names, spaces[:i] + spaces[i + 1:]),
                                                (names[:i] + names[i + 1:], spaces),
                                                (names[:i] + names[i + 1:], spaces[:i] + spaces[i + 1:])]:
                    with self.subTest(abi=abi, level=level, names=len(kept_names), spaces=len(kept_spaces)):
                        with self.assertRaisesRegex(ValueError, f'no {level} engine$'):
                            checks['check_stockfish'](abi, self.program(machine, kept_names, kept_spaces))

    def test_a_longer_level_name_does_not_count_for_a_shorter_one(self):
        # x86-64-avx512 is a prefix of x86-64-avx512icl, armv8 of armv8-dotprod.
        for abi, machine, names, spaces, missing in [
            ('arm64-v8a', 183, [b'armv8-dotprod'], [b'23Stockfish_armv8_dotprod'], 'armv8'),
            ('x86_64', 62, [n for n in self.X86_64 if n != b'x86-64-avx512'],
             [s for s in self.X86_64_SPACES if s != b'23Stockfish_x86_64_avx512'], 'x86-64-avx512'),
            ('x86_64', 62, [n for n in self.X86_64 if n != b'x86-64'],
             [s for s in self.X86_64_SPACES if s != b'16Stockfish_x86_64'], 'x86-64'),
        ]:
            with self.subTest(abi=abi, missing=missing):
                with self.assertRaisesRegex(ValueError, f'no {missing} engine$'):
                    checks['check_stockfish'](abi, self.program(machine, names, spaces))

    def test_stockfish_must_be_a_64_bit_program_for_its_abi(self):
        arm64 = self.program(183, self.ARM64, self.ARM64_SPACES)
        x86_64 = self.program(62, self.X86_64, self.X86_64_SPACES)
        for abi, data, case in [
            ('arm64-v8a', x86_64, 'x86_64 build in the arm64 folder'),
            ('x86_64', arm64, 'arm64 build in the x86_64 folder'),
            ('arm64-v8a', self.program(40, self.ARM64, self.ARM64_SPACES, elf_class=1), '32-bit ARM'),
            ('arm64-v8a', self.program(183, self.ARM64, self.ARM64_SPACES, elf_class=1), '32-bit ELF class'),
            ('x86_64', b'#!/system/bin/sh\n' + x86_64, 'not an ELF file'),
            ('x86_64', b'', 'empty'),
        ]:
            with self.subTest(case=case):
                with self.assertRaisesRegex(ValueError, f'lib/{abi}/libstockfish.so is not a 64-bit {abi} program'):
                    checks['check_stockfish'](abi, data)

    # 16 KiB pages. Expected values from Android's guide "Support 16 KB page
    # sizes" (LOAD alignment 2**14 or more; 2**13 or 2**12 must be rebuilt; its
    # four GNU_RELRO examples), the ELF rule that a LOAD segment's p_offset and
    # p_vaddr are congruent modulo the page size, and program headers read
    # with readelf -lW from the real files (0.9.6's signed APK, the universal
    # Stockfish 19 builds). Program header types: 1 LOAD, 2 DYNAMIC, 4 NOTE,
    # 6 PHDR, 7 TLS, 0x6474e550 GNU_EH_FRAME, 0x6474e551 GNU_STACK,
    # 0x6474e552 GNU_RELRO. Rows: (type, offset, address, memory size, alignment).
    LOAD, RELRO = 1, 0x6474E552
    APP_ARM64_096 = [(6, 0x40, 0x40, 0x230, 8), (LOAD, 0, 0, 0x907D64, 0x4000),
                     (LOAD, 0x907D80, 0x90BD80, 0xC64D10, 0x4000), (LOAD, 0x156CA90, 0x1574A90, 0xA6570, 0x4000),
                     (LOAD, 0x1612A80, 0x161EA80, 0xE080, 0x4000), (2, 0x1611398, 0x1619398, 0x1F0, 8),
                     (RELRO, 0x156CA90, 0x1574A90, 0xA6570, 1), (0x6474E550, 0x7AC07C, 0x7AC07C, 0x28E9C, 4),
                     (0x6474E551, 0, 0, 0, 0), (4, 0x270, 0x270, 0x98, 4)]
    STOCKFISH_ARM64 = [(6, 0x40, 0x200040, 0x230, 8), (LOAD, 0, 0x200000, 0x5E70610, 0x4000),
                       (LOAD, 0x5E70640, 0x6074640, 0x178FBC, 0x4000), (LOAD, 0x5FE9600, 0x61F1600, 0xBA00, 0x4000),
                       (LOAD, 0x5FF4DC0, 0x6200DC0, 0xADC00, 0x4000), (7, 0x5FE9600, 0x61F1600, 0, 0x40),
                       (RELRO, 0x5FE9600, 0x61F1600, 0xBA00, 1), (0x6474E550, 0x5E376D4, 0x60376D4, 0x8F5C, 4),
                       (0x6474E551, 0, 0, 0, 0), (4, 0x270, 0x200270, 0x98, 4)]
    STOCKFISH_X86_64 = [(6, 0x40, 0x200040, 0x1F8, 8), (LOAD, 0, 0x200000, 0x5F0E5F8, 0x4000),
                        (LOAD, 0x5F0E600, 0x6112600, 0x435EE5, 0x4000), (LOAD, 0x63444E8, 0x654C4E8, 0x19B18, 0x4000),
                        (LOAD, 0x635DD60, 0x6569D60, 0x408B68, 0x4000), (RELRO, 0x63444E8, 0x654C4E8, 0x19B18, 1),
                        (0x6474E550, 0x5EC1404, 0x60C1404, 0xEF5C, 4), (0x6474E551, 0, 0, 0, 0),
                        (4, 0x238, 0x200238, 0x98, 4)]
    # The same small library linked by NDK 29's lld for 4 KiB pages
    # (-z max-page-size=4096, as NDK r27 and older did) and for 16 KiB pages.
    SMALL_4K = [(LOAD, 0, 0, 0x5B8, 0x1000), (LOAD, 0x5B8, 0x15B8, 0xE8, 0x1000), (LOAD, 0x6A0, 0x26A0, 0x960, 0x1000),
                (LOAD, 0x880, 0x3880, 4, 0x1000), (RELRO, 0x6A0, 0x26A0, 0x960, 1)]
    SMALL_16K = [(LOAD, 0, 0, 0x5B8, 0x4000), (LOAD, 0x5B8, 0x45B8, 0xE8, 0x4000), (LOAD, 0x6A0, 0x86A0, 0x960, 0x4000),
                 (LOAD, 0x880, 0xC880, 4, 0x4000), (RELRO, 0x6A0, 0x86A0, 0x960, 1)]

    @staticmethod
    def elf(rows, machine=183, payload=b''):
        """A 64-bit little-endian ELF file with these program headers, right after its 64-byte header."""
        header = b'\x7fELF\x02\x01\x01' + bytes(9) + struct.pack(
            '<HHIQQQIHHHHHH', 3, machine, 1, 0, 64, 0, 0, 64, 56, len(rows), 0, 0, 0)
        table = b''.join(struct.pack('<2I6Q', kind, 0, offset, address, address, size, size, align)
                         for kind, offset, address, size, align in rows)
        return header + table + payload

    def refused(self, rows, message):
        with self.assertRaisesRegex(ValueError, '^lib/x86_64/libtest.so ' + message):
            checks['check_page_size']('lib/x86_64/libtest.so', self.elf(rows))

    def test_real_programs_and_libraries_load_on_16_kib_pages(self):
        # Other segments (PHDR 8, TLS 0x40, GNU_STACK 0, ...) keep their small alignments.
        for case, rows in [('0.9.6 arm64 app library', self.APP_ARM64_096), ('Stockfish 19 arm64', self.STOCKFISH_ARM64),
                           ('Stockfish 19 x86-64', self.STOCKFISH_X86_64), ('NDK 29 default', self.SMALL_16K)]:
            with self.subTest(case=case):
                self.assertEqual(checks['check_page_size']('lib', self.elf(rows)), 0x4000)
        # Larger is fine too: the small library linked by GNU ld 2.42 with
        # -z max-page-size=0x10000 (GNU ld's default for arm64).
        rows = [(self.LOAD, 0, 0, 0x518, 0x10000), (self.LOAD, 0x10000, 0x10000, 0x125, 0x10000),
                (self.LOAD, 0x20000, 0x20000, 0xA8, 0x10000), (self.LOAD, 0x2FE50, 0x3FE50, 0x1C0, 0x10000),
                (self.RELRO, 0x2FE50, 0x3FE50, 0x1B0, 1)]
        self.assertEqual(checks['check_page_size']('lib', self.elf(rows)), 0x10000)

    def test_4_and_8_kib_alignment_is_refused(self):
        self.refused(self.SMALL_4K, 'has a LOAD segment aligned to 0x1000, not to 16 KiB')
        # One LOAD segment left at 2**13 or 2**12, the others at 2**14.
        for i in range(4):
            for align in (0x2000, 0x1000):
                with self.subTest(segment=i, align=align):
                    rows = list(self.SMALL_16K)
                    rows[i] = rows[i][:4] + (align,)
                    self.refused(rows, f'has a LOAD segment aligned to {align:#x}, not to 16 KiB')

    def test_alignment_must_be_a_power_of_two(self):
        rows = [self.SMALL_16K[0][:4] + (0x6000,)] + self.SMALL_16K[1:]
        self.refused(rows, 'has a LOAD segment aligned to 0x6000')

    def test_a_4_kib_layout_with_its_alignment_rewritten_is_refused(self):
        # Rewriting p_align to 2**14 (Android's objdump check then reads
        # "align 2**14") does not move the code: a 16 KiB page holding the
        # second segment's address would map the wrong part of the file.
        rows = [row[:4] + (0x4000,) if row[0] == self.LOAD else row for row in self.SMALL_4K]
        self.refused(rows, 'has a LOAD segment at 0x15b8 from file offset 0x5b8: not at the same place in a 16 KiB page')

    def test_relro_examples_from_android(self):
        code = (self.LOAD, 0, 0, 0x0CFAF0, 0x4000)
        # Example 1: GNU_RELRO ends at 0xe1000, and .data and .bss follow it
        # in its LOAD segment up to 0xe4000.
        self.refused([code, (self.LOAD, 0x0CFAF0, 0xDFAF0, 0x04510, 0x4000), (self.RELRO, 0x0CFAF0, 0xDFAF0, 0x01510, 1)],
                     'ends its GNU_RELRO data at 0xe1000, inside a 16 KiB page of writable data')
        for case, rows in [
            ('2: ends on a page boundary', [code, (self.LOAD, 0x0CFAF0, 0xDFAF0, 0x03510, 0x4000),
                                            (self.RELRO, 0x0CFAF0, 0xDFAF0, 0x00510, 1)]),
            ('3: no GNU_RELRO', [(self.LOAD, 0, 0, 0x680, 0x4000), (self.LOAD, 0x680, 0x4680, 0x1D8, 0x4000)]),
            ('4: GNU_RELRO is its whole LOAD segment', [(self.LOAD, 0, 0, 0x680, 0x4000),
                                                       (self.LOAD, 0x680, 0x4680, 0x980, 0x4000),
                                                       (self.RELRO, 0x680, 0x4680, 0x980, 1)]),
        ]:
            with self.subTest(example=case):
                checks['check_page_size']('lib', self.elf(rows))

    def test_page_check_needs_a_whole_64_bit_elf_file(self):
        good = self.elf(self.SMALL_16K)
        for case, data, message in [
            ('empty', b'', 'is not a 64-bit little-endian ELF file'),
            ('shorter than its header', good[:40], 'is not a 64-bit little-endian ELF file'),
            ('32-bit', good[:4] + b'\x01' + good[5:], 'is not a 64-bit little-endian ELF file'),
            ('big-endian', good[:5] + b'\x02' + good[6:], 'is not a 64-bit little-endian ELF file'),
            ('program headers cut off', good[:64 + 56 * 4 + 20], 'has a broken program header table'),
            ('32-bit program header size', good[:54] + struct.pack('<H', 32) + good[56:], 'has a broken program header table'),
            ('no program headers', self.elf([]), 'has no LOAD segments'),
            ('no LOAD segment', self.elf([(4, 0x270, 0x270, 0x98, 4)]), 'has no LOAD segments'),
        ]:
            with self.subTest(case=case):
                with self.assertRaisesRegex(ValueError, f'^lib {message}'):
                    checks['check_page_size']('lib', data)

    def packages(self, both=None, apk=None, aab=None):
        """An APK and an AAB holding each ABI's app library and universal Stockfish, with libraries
        added or replaced in both or in one of them, or (None) left out."""
        libs = {}
        for abi, machine, names, spaces, stockfish in [
                ('arm64-v8a', 183, self.ARM64, self.ARM64_SPACES, self.STOCKFISH_ARM64),
                ('x86_64', 62, self.X86_64, self.X86_64_SPACES, self.STOCKFISH_X86_64)]:
            libs[f'lib/{abi}/libeighth_rank_lib.so'] = self.elf(self.APP_ARM64_096, machine, abi.encode())
            libs[f'lib/{abi}/libstockfish.so'] = self.elf(stockfish, machine, self.program(machine, names, spaces)[64:])
        archives = []
        for prefix, changes in [('', apk), ('base/', aab)]:
            archive = ZipFile(BytesIO(), 'w')
            for name, data in {**libs, **(both or {}), **(changes or {})}.items():
                if data is not None:
                    archive.writestr(prefix + name, data)
            archives.append(archive)
        return archives

    def test_every_packaged_library_is_checked(self):
        with redirect_stdout(StringIO()) as out:
            checks['check_libraries'](*self.packages())
        for name in ['lib/arm64-v8a/libeighth_rank_lib.so', 'lib/arm64-v8a/libstockfish.so',
                     'lib/x86_64/libeighth_rank_lib.so', 'lib/x86_64/libstockfish.so']:
            self.assertIn(f'PASS {name} loads on 16 KiB pages: LOAD segments aligned to 0x4000 or more\n', out.getvalue())
        self.assertEqual(out.getvalue().count('is the universal Stockfish'), 2)

    def test_a_library_that_cannot_load_on_16_kib_pages_is_refused(self):
        old = self.elf(self.SMALL_4K)
        old_stockfish = self.elf(self.SMALL_4K, 183, self.program(183, self.ARM64, self.ARM64_SPACES)[64:])
        for case, name, data in [
            # NDK r26 and older shipped a libc++_shared.so for 4 KiB pages.
            ('an added library', 'lib/arm64-v8a/libc++_shared.so', old),
            ('the app library', 'lib/x86_64/libeighth_rank_lib.so', old),
            ('Stockfish', 'lib/arm64-v8a/libstockfish.so', old_stockfish),
        ]:
            with self.subTest(case=case), redirect_stdout(StringIO()):
                with self.assertRaisesRegex(ValueError, '^' + re.escape(name) + ' has a LOAD segment aligned to 0x1000'):
                    checks['check_libraries'](*self.packages(both={name: data}))

    def test_both_packages_hold_the_same_libraries(self):
        extra = {'lib/x86_64/libextra.so': self.elf(self.SMALL_16K, 62)}
        for case, changes, message in [
            ('a library only in the APK', {'apk': extra}, 'The APK and the AAB must hold the same native libraries'),
            ('a library only in the AAB', {'aab': extra}, 'The APK and the AAB must hold the same native libraries'),
            ('no app library', {'both': {'lib/arm64-v8a/libeighth_rank_lib.so': None}},
             'The APK and the AAB must hold the same native libraries'),
            ('no Stockfish', {'both': {'lib/x86_64/libstockfish.so': None}},
             'The APK and the AAB must hold the same native libraries'),
            ('different bytes', {'aab': {'lib/x86_64/libstockfish.so': b'other'}},
             'Empty or different Android payload for lib/x86_64/libstockfish.so'),
        ]:
            with self.subTest(case=case), redirect_stdout(StringIO()):
                with self.assertRaisesRegex(ValueError, '^' + message):
                    checks['check_libraries'](*self.packages(**changes))
        # The same extra library in both is checked like the others.
        with redirect_stdout(StringIO()) as out:
            checks['check_libraries'](*self.packages(both=extra))
        self.assertIn('PASS lib/x86_64/libextra.so loads on 16 KiB pages', out.getvalue())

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
