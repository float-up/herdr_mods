import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / 'mods/code-search/worker.py'
spec = importlib.util.spec_from_file_location('worker', WORKER)
w = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.processes = []

    def tearDown(self):
        for proc, token in self.processes:
            if proc.poll() is None:
                try:
                    self.rpc(token, 'stop')
                except OSError:
                    proc.kill()
            proc.communicate(timeout=5)
        self.temp.cleanup()

    def start(self, query='needle', **options):
        token = uuid.uuid4().hex
        proc = subprocess.Popen(['python3', str(WORKER), 'run', token,
          json.dumps(dict(root=str(self.root), query=query, **options))],
          stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.processes.append((proc, token))
        for _ in range(100):
            if os.path.exists(w.address(token)):
                return proc, token
            time.sleep(.01)
        self.fail('worker failed to start')

    def rpc(self, token, command='poll'):
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(2)
            client.connect(w.address(token))
            client.sendall(command.encode())
            chunks = []
            while True:
                data = client.recv(65536)
                if not data:
                    break
                chunks.append(data)
            return json.loads(b''.join(chunks))

    def search(self, query='needle', **options):
        proc, token = self.start(query, **options)
        rows = []
        for _ in range(200):
            result = self.rpc(token)
            if result.get('replace'):
                rows = result['rows']
            else:
                rows.extend(result['rows'])
            if result['done']:
                proc.communicate(timeout=3)
                self.assertFalse(os.path.exists(w.address(token)))
                return rows, result
            time.sleep(.01)
        self.fail('search did not finish')

    def test_special_paths_and_unicode(self):
        name = "中文 a:'\n$(touch SHOULD_NOT_EXIST).cc"
        (self.root / name).write_text('中文 needle 值\n')
        rows, result = self.search()
        self.assertEqual(rows[0]['path'], './' + name)
        self.assertEqual(rows[0]['column'], 8)  # UTF-8 byte column for nvim
        self.assertEqual(result['count'], 1)
        self.assertFalse((self.root / 'SHOULD_NOT_EXIST').exists())

    def test_ignore_case_regex_word_and_globs(self):
        (self.root / '.git').mkdir()
        (self.root / '.gitignore').write_text('ignored.cc\n')
        (self.root / 'ignored.cc').write_text('needle')
        (self.root / '.hidden.cc').write_text('needle')
        (self.root / 'a.cc').write_text('Needle\nneedleSuffix\nneedle\n')
        (self.root / 'a.h').write_text('needle')
        (self.root / 'a.py').write_text('needle')
        rows, _ = self.search(word=True, case=True)
        self.assertEqual(sorted(r['path'] for r in rows), ['./a.cc', './a.h', './a.py'])
        rows, _ = self.search(word=True, case=True, include=['*.{cc,h}'], exclude=['*.h'])
        # rg's explicit positive globs override hidden/ignore rules, like its CLI.
        self.assertEqual(sorted((r['path'], r['line']) for r in rows),
                         [('./.hidden.cc', 1), ('./a.cc', 3), ('./ignored.cc', 1)])
        rows, _ = self.search('^needle$', regex=True, hidden=True, ignored=True)
        self.assertEqual(len(rows), 6)

    def test_result_limit_and_long_line_bounds(self):
        (self.root / 'many').write_text('needle\n' * 20000)
        rows, result = self.search()
        self.assertEqual(len(rows), 2000)
        self.assertEqual(result['reason'], 'limit')

    def test_invalid_regex_and_no_matches(self):
        (self.root / 'a').write_text('nothing')
        rows, result = self.search('[', regex=True)
        self.assertTrue(result['error'])
        rows, result = self.search()
        self.assertEqual(rows, [])
        self.assertEqual(result['error'], '')

    def test_cancel_reaps_child_and_socket(self):
        # A slow fake rg proves cancellation kills the actual process, not just UI state.
        fake = self.root / 'bin'
        fake.mkdir()
        rg = fake / 'rg'
        rg.write_text('#!/usr/bin/env python3\nimport time\ntime.sleep(60)\n')
        rg.chmod(0o755)
        previous = os.environ['PATH']
        os.environ['PATH'] = str(fake) + ':' + previous
        try:
            proc, token = self.start()
            time.sleep(.05)
            children = subprocess.check_output(['pgrep', '-P', str(proc.pid)], text=True).split()
            started = time.monotonic()
            self.rpc(token, 'stop')
            proc.communicate(timeout=2)
            self.assertLess(time.monotonic() - started, 1)
            for pid in children:
                with self.assertRaises(ProcessLookupError):
                    os.kill(int(pid), 0)
            self.assertFalse(os.path.exists(w.address(token)))
        finally:
            os.environ['PATH'] = previous

    def test_parser_chunk_boundaries(self):
        parser = w.Parser()
        data = './a\nb:中文.cc\0' .encode() + b'2:1:needle\n'
        rows = []
        for byte in data:
            rows.extend(parser.feed(bytes([byte])))
        self.assertEqual(rows[0]['path'], './a\nb:中文.cc')

    def test_preview_and_outside_root(self):
        (self.root / 'a.cc').write_text('\n'.join(map(str, range(30))))
        rows = w.preview(dict(root=str(self.root), path='a.cc', line=15))['rows']
        self.assertEqual([r['line'] for r in rows], list(range(13, 21)))
        with self.assertRaises(ValueError):
            w.preview(dict(root=str(self.root), path='../outside', line=1))

    def test_abandoned_worker_exits_and_removes_socket(self):
        token = uuid.uuid4().hex
        code = WORKER.read_text().replace('LEASE = 8', 'LEASE = 0.4')
        proc = subprocess.Popen(['python3', '-c', code, 'run', token,
            json.dumps(dict(root=str(self.root), query='needle'))], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.processes.append((proc, token))
        proc.communicate(timeout=3)
        self.assertEqual(proc.returncode, 0)
        self.assertFalse(os.path.exists(w.address(token)))

    def test_large_file_skipped_and_long_line_is_bounded(self):
        (self.root / 'big').write_text('needle' + 'x' * (2 * 1024 * 1024))
        (self.root / 'long').write_text('x' * 10000 + 'needle\n')
        rows, result = self.search()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['path'], './long')
        self.assertLess(len(rows[0]['text']), 800)
        self.assertEqual(rows[0]['column'], 10001)

    def test_filename_fuzzy_ranking_and_tokens(self):
        (self.root / 'src').mkdir()
        for name in ['file_search_handler.cc', 'fsh.cc', 'unrelated.cc']:
            (self.root / 'src' / name).write_text('not searched')
        rows, result = self.search('fsh', mode='files')
        self.assertEqual(rows[0]['path'], './src/fsh.cc')
        self.assertEqual({r['path'] for r in rows}, {'./src/fsh.cc', './src/file_search_handler.cc'})
        rows, _ = self.search('src search', mode='files')
        self.assertEqual([r['path'] for r in rows], ['./src/file_search_handler.cc'])

    def test_filename_ignore_special_paths_and_empty_query(self):
        (self.root / '.git').mkdir()
        (self.root / '.gitignore').write_text('ignored.cc\n')
        (self.root / 'ignored.cc').write_text('')
        (self.root / '.hidden.cc').write_text('')
        name = "中文 'a\nb.cc"
        (self.root / name).write_text('')
        rows, _ = self.search('中文', mode='files')
        self.assertEqual(rows[0]['path'], './' + name)
        rows, _ = self.search('', mode='files')
        self.assertEqual([r['path'] for r in rows], ['./' + name])

    def test_filename_top_k_does_not_stop_before_best_match(self):
        matcher = w.FileMatches('fsh')
        for i in range(3000):
            matcher.feed(('src/file_search_helper_%04d.cc\0' % i).encode())
        matcher.feed(b'late/fsh\0')
        rows = matcher.snapshot()
        self.assertEqual(len(matcher.heap), 200)
        self.assertEqual(rows[0]['path'], 'late/fsh')
        self.assertEqual(matcher.scanned, 3001)

    def test_filename_chunk_boundaries(self):
        matcher = w.FileMatches('abc')
        for byte in 'a\nb中文c.cc\0'.encode():
            matcher.feed(bytes([byte]))
        self.assertEqual(matcher.snapshot()[0]['path'], 'a\nb中文c.cc')

    def test_parser_skips_non_utf8_filename_without_crashing(self):
        parser = w.Parser()
        raw = b'bad\xffname.txt\x001:1:hit in bad\nok.txt\x002:5:hit in ok\n'
        rows = list(parser.feed(raw))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['path'], 'ok.txt')
        self.assertEqual(rows[0]['line'], 2)
        self.assertEqual(rows[0]['column'], 5)


if __name__ == '__main__':
    unittest.main()
