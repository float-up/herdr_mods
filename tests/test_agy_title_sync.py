import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

loader = importlib.machinery.SourceFileLoader('agy_title_sync', str(Path(__file__).resolve().parents[1] / 'bin/herdr-agy-title-sync'))
spec = importlib.util.spec_from_loader(loader.name, loader)
sync = importlib.util.module_from_spec(spec)
loader.exec_module(sync)


class AgyTitleSyncTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / 'annotations').mkdir()
        env = patch.dict(os.environ, {'ANTIGRAVITY_APP_DATA_DIR': str(self.root)})
        env.start()
        self.addCleanup(env.stop)

    def test_exact_metadata_unicode_and_protobuf_escapes(self):
        for content, expected in [
            ('title:"修复中文标题"', '修复中文标题'),
            (r'title:"quote \"hello\" path \\repo"', 'quote "hello" path \\repo'),
            (r'title:"\344\270\255\346\226\207"', '中文'),
        ]:
            (self.root / 'annotations/current.pbtxt').write_text(content)
            self.assertEqual(sync.metadata_title('current'), expected)
        self.assertEqual(sync.metadata_title('../current'), '')
        self.assertEqual(sync.metadata_title('missing'), '')
        (self.root / 'annotations/current.pbtxt').write_text('x' * 65537)
        self.assertEqual(sync.metadata_title('current'), '')

    def test_hook_without_ls_environment_spawns_worker(self):
        with patch.object(sync.sys, 'argv', ['hook']), patch.object(sync.sys, 'stdin') as stdin, \
             patch.object(sync.sys, 'stdout'), patch.dict(os.environ, {'HC_TERMINAL_ID': 't1', 'ANTIGRAVITY_LS_ADDRESS': ''}), \
             patch.object(sync, 'claim_session', return_value='1:2') as claim, \
             patch.object(sync.subprocess, 'Popen') as spawn:
            stdin.read.return_value = json.dumps({'conversationId': 'new', 'hookEventName': 'Stop'})
            self.assertEqual(sync.main(), 0)
            claim.assert_called_once_with('t1', 'new')
            self.assertEqual(spawn.call_args.args[0][-4:], ['--worker', 'new', 'Stop', '1:2'])

    def test_switch_clears_old_title_and_stale_worker_cannot_write(self):
        terminal = {'created_ms': 1, 'foreground': {'name': 'antigravity', 'pid': 2},
                    'labels': {'herdr.session-title': 'Old title'}}
        def write(_hc, _id, title, session, owner):
            terminal['labels'] = {'herdr.session-title': title, 'herdr.session-id': session, 'herdr.session-owner': owner}
        with patch.object(sync, 'find_hc', return_value='hc'), \
             patch.object(sync, 'terminal_info', side_effect=lambda *_: terminal), \
             patch.object(sync.Path, 'home', return_value=self.root), \
             patch.object(sync, 'write_labels', side_effect=write) as writes:
            owner = sync.claim_session('t1', 'new')
            self.assertEqual(terminal['labels']['herdr.session-title'], '')
            (self.root / 'annotations/new.pbtxt').write_text('title:"New title"')
            self.assertEqual(sync.sync_label('t1', '', '', 'new', retries=(0,), owner=owner), 'New title')
            sync.claim_session('t1', 'next')
            self.assertEqual(sync.sync_label('t1', '', '', 'new', retries=(0,), owner=owner), '')
            self.assertEqual(terminal['labels']['herdr.session-id'], 'next')
            self.assertEqual(terminal['labels']['herdr.session-title'], '')
            terminal['foreground']['pid'] = 3
            self.assertEqual(sync.sync_label('t1', '', '', 'next', retries=(0,), owner=owner), '')
            terminal['foreground']['name'] = 'codex'
            self.assertEqual(sync.claim_session('t1', 'next'), '')

    def test_failed_label_write_does_not_report_success(self):
        with patch.object(sync, 'find_hc', return_value='hc'), \
             patch.object(sync, 'claim_session', side_effect=subprocess.CalledProcessError(1, 'hc')):
            self.assertEqual(sync.sync_label('t1', '', '', 'new', retries=(0,)), '')
