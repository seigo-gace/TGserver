"""Boundary regressions for existing ZERO operational forwarding."""
import contextlib
import hashlib
import json
import pathlib
import sqlite3
import tempfile
import unittest
from unittest.mock import patch, Mock
import server_log_forwarder as f

STAMP = '2026-10-06T12:00:00.123456789Z'
ROOT = pathlib.Path(__file__).resolve().parents[1]

class ForwarderTests(unittest.TestCase):
    def build(self, body, stream='stdout', name='tgserver-tgs-1', project='P001'):
        return f.build_log(name, project, STAMP+' '+body, stream)

    def test_explicit_mapping_regression(self):
        manifest=json.loads((ROOT/'collector/server-log-projects.json').read_text())
        expected={
          'tgserver-tgs-1':'P001','tgserver-redis-1':'P001','tgserver-meilisearch-1':'P001',
          'debug-ai-debug-ai-1':'P004','debug-ai-sandbox-runner-1':'P004',
          'astera-v8':'P002','astera-v8-evidence-search':'P002','astera-v8-evaluator':'P002',
          'djpmcp-http':'P006','ai-qwen3':'P009',
          'ai-granite':'P009','ai-coder':'P009','ai-ministral':'P009',
          'astera-app-api':'P010','astera-app':'P010','astera-billing-billing-api-1':'P010',
          'libral-vault-libral-vault-1':'P011','webhook-gateway-api-1':'P013',
          'webhook-gateway-worker-1':'P013','webhook-gateway-postgres-1':'P013','webhook-gateway-redis-1':'P013','ai-core-model-gate':'P009'}
        self.assertEqual(manifest,expected)
        for n in ['unknown-container','astera-app-api-staging','astera-app-api-e2e-live',
                  'astera-v8-smoke-7377','asteria-ab-baseline-forensic']:
            self.assertIsNone(manifest.get(n))
        self.assertNotIn('P014',manifest.values())
        self.assertNotIn('P008',manifest.values())

    def test_native_levels_and_precedence(self):
        for key in ['severity','level']:
            for native,expected in [('error','error'),('warn','warn'),('info','info'),
                 ('debug','debug'),('trace','trace'),('warning','warn'),('fatal','error')]:
                with self.subTest(key=key,native=native):
                    _,p=self.build(json.dumps({key:native,'message':'error warning failure'}))
                    self.assertEqual(p['severity'],expected)
                    self.assertEqual(json.loads(p['message'])['classification_basis'],'native')
        self.assertEqual(self.build('{"severity":"info","level":"error"}')[1]['severity'],'info')
        self.assertEqual(self.build('{"severity":"unknown","level":"warn"}')[1]['severity'],'warn')

    def test_fallback_does_not_infer_body_or_stream(self):
        for body in ['error warning failure failed fatal debug trace',
                     '{"level":50,"message":"error"}','{"severity":"verbose"}',
                     '[ERROR] unsupported source', '[DEBUG] unsupported source']:
            for stream in ['stdout','stderr']:
                _,p=self.build(body,stream)
                self.assertEqual(p['severity'],'info')
                self.assertEqual(json.loads(p['message'])['classification_basis'],'fallback')

    def test_sample_verified_source_prefix(self):
        for level in ['ERROR','WARN','INFO','DEBUG','TRACE']:
            _,p=self.build('['+level+'] operational event',name='ai-llama-router',project='P009')
            self.assertEqual(p['severity'],level.lower())
            self.assertEqual(json.loads(p['message'])['classification_basis'],'explicit_prefix')
        self.assertEqual(self.build('not [ERROR] prefix',name='ai-llama-router',project='P009')[1]['severity'],'info')

    def test_stream_identity_and_privacy(self):
        ids=[]
        for stream in ['stdout','stderr']:
            identity,p=self.build('{"severity":"warn","token":"hidden","message":"Bearer hidden"}',stream)
            ids.append(identity)
            envelope=json.loads(p['message'])
            self.assertEqual(envelope['source_stream'],stream)
            self.assertNotIn('hidden',p['message'])
        self.assertNotEqual(*ids)
        self.assertEqual(ids[0],self.build('{"severity":"warn","token":"hidden","message":"Bearer hidden"}')[0])
        with self.assertRaises(ValueError):self.build('operational','unknown')
        for body in ['<think>private</think>','prompt=private','model_response: private',
                     '{"analysis":"private"}', '{"prompt":"private"}',
                     '{"nested":{"messages":["private"]}}',
                     '{"model_response":"private"}', 'PRIVATE KEY private']:
            _,p=self.build(body)
            self.assertEqual(json.loads(p['message'])['log'],{'content_omitted':'INTERNAL_REASONING_OR_TRANSCRIPT'})
            self.assertNotIn('private',p['message'])
        for body in ['Cookie: hidden','password=hidden','ghp_hidden','Bearer hidden']:
            self.assertNotIn('hidden',self.build(body)[1]['message'])
        self.assertNotIn('private',self.build('private AI answer',project='P009')[1]['message'])

    def test_docker_get_logs_only_and_frames(self):
        def frame(stream,body):return bytes([stream,0,0,0])+len(body).to_bytes(4,'big')+body
        data=frame(1,(STAMP+' same').encode()[:20])+frame(2,(STAMP+' same\n').encode())+frame(1,(STAMP+' same\n').encode()[20:])
        connection=Mock();response=Mock(status=200);response.read.return_value=data;connection.getresponse.return_value=response
        with patch.object(f.http.client,'HTTPConnection',return_value=connection),patch.object(f.socket,'socket'):
            lines=f.docker_lines('tgserver-tgs-1',0)
        self.assertCountEqual(lines,[('stdout',STAMP+' same'),('stderr',STAMP+' same')])
        args=connection.request.call_args.args
        self.assertEqual(args[0],'GET')
        self.assertTrue(args[1].startswith('/containers/tgserver-tgs-1/logs?'))
        self.assertIn('stdout=1',args[1]);self.assertIn('stderr=1',args[1])
        connection.close.assert_called_once()
        with self.assertRaises(ValueError):f.docker_lines('../exec',0)
        for bad in [b'plain tty log',frame(3,b'a'),frame(1,b'a')[:-1]]:
            response.read.return_value=bad
            with patch.object(f.http.client,'HTTPConnection',return_value=connection),patch.object(f.socket,'socket'):
                with self.assertRaises(RuntimeError):f.docker_lines('tgs',0)

    def test_durable_queue_receipts_and_failure_cursor(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);(root/'manifest').write_text('{"tgs":"P001"}')
            (root/'registry').write_text('{"projects":{"P001":{}}}')
            make=lambda:f.ServerLogForwarder(root,root/'manifest',root/'registry',root,'http://127.0.0.1:3000')
            q=make()
            lines=[('stdout',STAMP+' same'),('stderr',STAMP+' same')]
            response=Mock();response.read.side_effect=None
            receipt={'results':[{'status':'accepted','hash':'a'*16},{'status':'duplicate','hash':'b'*16}]}
            with patch.object(f,'docker_lines',return_value=lines),patch.object(f.urllib.request,'urlopen',return_value=response),patch.object(f.json,'load',return_value=receipt):
                q.tick()
            self.assertEqual(q.db.execute('SELECT count(*),sum(confirmed) FROM records').fetchone(),(2,0))
            cursor=q.db.execute('SELECT since FROM cursors').fetchone()
            self.assertEqual(q.db.execute('PRAGMA synchronous').fetchone()[0],2)
            q.close();q=make()
            self.assertEqual(q.db.execute('SELECT count(*) FROM records').fetchone()[0],2)
            (root/'receipts-2026-10-06.log').write_text('flushed '+('a'*16)+'\n')
            with patch.object(f,'docker_lines',return_value=[]):q.tick()
            self.assertEqual(q.db.execute('SELECT sum(confirmed) FROM records').fetchone()[0],1)
            with patch.object(f,'docker_lines',side_effect=RuntimeError('truncated')):
                q.tick()
                self.assertEqual(q.source_errors, {'tgs':'RuntimeError'})
            self.assertEqual(q.db.execute('SELECT since FROM cursors').fetchone(),cursor)
            q.close()

    def test_missing_source_does_not_starve_later_sources_or_archived_receipts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            (root/'manifest').write_text('{"missing":"P001","healthy":"P001"}')
            (root/'registry').write_text('{"projects":{"P001":{}}}')
            archive=root/'archive';archive.mkdir()
            (archive/'receipts-2026-10-01.log').write_text('1 '+('a'*16)+'\n')
            q=f.ServerLogForwarder(root,root/'manifest',root/'registry',root,
                                  'http://127.0.0.1:3000',archive)
            q.db.execute('INSERT INTO records VALUES(?,?,?, ?,?)',
                         ('old','{}','a'*16,1,0));q.db.commit()
            def capture(name, since):
                if name=='missing': raise RuntimeError('DOCKER_LOG_HTTP_404')
                return [('stdout',STAMP+' healthy operation')]
            response=Mock()
            receipt={'results':[{'status':'accepted','hash':'b'*16}]}
            with patch.object(f,'docker_lines',side_effect=capture),patch.object(f.urllib.request,'urlopen',return_value=response),patch.object(f.json,'load',return_value=receipt):
                q.tick()
            self.assertEqual(q.source_errors,{'missing':'DOCKER_LOG_HTTP_404'})
            self.assertEqual(q.db.execute('SELECT name FROM cursors').fetchall(),[('healthy',)])
            self.assertEqual(q.db.execute('SELECT confirmed FROM records WHERE id="old"').fetchone(),(1,))
            self.assertEqual(q.db.execute('SELECT count(*) FROM records WHERE hash=?',('b'*16,)).fetchone(),(1,))
            q.close()

    def test_accepted_backlog_applies_backpressure_without_losing_capture(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);(root/'manifest').write_text('{"tgs":"P001"}')
            (root/'registry').write_text('{"projects":{"P001":{}}}')
            q=f.ServerLogForwarder(root,root/'manifest',root/'registry',root,'http://127.0.0.1:3000')
            q.db.executemany('INSERT INTO records VALUES(?,?,?,?,?)',
                            [(str(i),'{}','a'*16,10000,0) for i in range(f.MAX_PENDING_ACCEPTED)])
            q.db.commit()
            with patch.object(f.time,'time',return_value=10001),patch.object(f,'docker_lines',return_value=[('stdout',STAMP+' new capture')]),patch.object(f.urllib.request,'urlopen') as send:
                q.tick();send.assert_not_called()
            self.assertEqual(q.db.execute('SELECT count(*) FROM records').fetchone()[0],f.MAX_PENDING_ACCEPTED+1)
            self.assertEqual(q.db.execute('SELECT count(*) FROM records WHERE hash IS NULL').fetchone()[0],1)
            self.assertIsNotNone(q.db.execute('SELECT since FROM cursors').fetchone())
            q.close()

    def test_recent_logs_and_sparse_projects_bypass_large_backlog_without_deletion(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);(root/'manifest').write_text('{}')
            (root/'registry').write_text('{"projects":{"P001":{},"P013":{}}}')
            q=f.ServerLogForwarder(root,root/'manifest',root/'registry',root,'http://127.0.0.1:3000')
            now=1800000000
            def payload(project,stamp):
                return json.dumps({'project_id':project,'timestamp':stamp,'message':'operational'})
            q.db.executemany('INSERT INTO records(id,payload) VALUES(?,?)',
                [(str(i),payload('P001','2026-10-01T00:00:00Z')) for i in range(500)])
            q.db.execute('INSERT INTO records(id,payload) VALUES(?,?)',('sparse',payload('P013','2026-10-01T00:00:00Z')))
            stamp=f.datetime.datetime.fromtimestamp(now-1,f.datetime.timezone.utc).isoformat().replace('+00:00','Z')
            q.db.execute('INSERT INTO records(id,payload) VALUES(?,?)',('current',payload('P013',stamp)))
            q.db.commit()
            rows,_=q.select_pending(now,10);identities=[r[0] for r in rows]
            self.assertEqual(identities[0],'current')
            self.assertIn('sparse',identities)
            self.assertEqual(len(identities),len(set(identities)))
            self.assertEqual(q.db.execute('SELECT count(*) FROM records').fetchone()[0],502)
            self.assertEqual([i for i in identities if i.isdigit()],sorted([i for i in identities if i.isdigit()],key=int))
            q.close()

    def test_single_slot_recent_backlog_share_survives_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);(root/'manifest').write_text('{}')
            (root/'registry').write_text('{"projects":{"P001":{}}}')
            make=lambda:f.ServerLogForwarder(root,root/'manifest',root/'registry',root,'http://127.0.0.1:3000')
            q=make();now=1800000000
            for i in range(10):
                for kind,stamp in [('old','2026-10-01T00:00:00Z'),('recent',f.datetime.datetime.fromtimestamp(now-i,f.datetime.timezone.utc).isoformat().replace('+00:00','Z'))]:
                    q.db.execute('INSERT INTO records(id,payload) VALUES(?,?)',(kind+str(i),json.dumps({'project_id':'P001','timestamp':stamp,'message':'operational'})))
            q.db.commit();kinds=[]
            for _ in range(10):
                rows,schedule=q.select_pending(now,1);identity=rows[0][0];kinds.append('recent' if identity.startswith('recent') else 'old')
                with q.db:
                    q.db.execute('UPDATE records SET confirmed=1 WHERE id=?',(identity,))
                    q.db.execute('UPDATE forwarding_schedule SET turn=?,recent_project=?,backlog_project=? WHERE id=1',schedule)
                q.close();q=make()
            self.assertEqual(kinds,['recent','old','old','old','old']*2)
            self.assertEqual(q.db.execute('SELECT count(*) FROM records').fetchone()[0],20)
            q.close()

    def test_status_is_metadata_only_and_rejection_is_reported_without_losing_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);(root/'manifest').write_text('{"tgs":"P001"}')
            (root/'registry').write_text('{"projects":{"P001":{}}}')
            q=f.ServerLogForwarder(root,root/'manifest',root/'registry',root,'http://127.0.0.1:3000')
            with patch.object(f,'docker_lines',return_value=[('stdout',STAMP+' PRIVATE_PAYLOAD_MARKER')]),patch.object(f.urllib.request,'urlopen'),patch.object(f.json,'load',return_value={'results':[{'status':'rejected'}]}):
                with self.assertRaises(RuntimeError):q.tick()
            status=json.loads(q.status_path.read_text())
            self.assertEqual(status['last_tick_error'],'ZERO_BULK_RECEIPT_REJECTED')
            self.assertIsNone(status['last_successful_tick'])
            self.assertEqual(status['queue']['unsent'],1)
            self.assertNotIn('PRIVATE_PAYLOAD_MARKER',q.status_path.read_text())
            self.assertEqual(q.status_path.stat().st_mode & 0o777,0o600)
            self.assertEqual(q.db.execute('SELECT turn FROM forwarding_schedule').fetchone()[0],1)
            self.assertEqual(status['queue']['rejected_waiting_retry'],1)
            q.close()

    def test_receipt_journal_tails_complete_lines_and_handles_rotation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);archive=root/'archive';archive.mkdir()
            file=root/'receipts-2026-10-29.log';file.write_text('1 '+('a'*16)+'\n2 '+('b'*8))
            journal=f.ReceiptJournal([root,archive]);self.assertEqual(journal.refresh(),{'a'*16})
            file.write_text(file.read_text()+('b'*8)+'\n')
            self.assertEqual(journal.refresh(),{'a'*16,'b'*16})
            before=journal.bytes_read;journal.refresh();self.assertEqual(journal.bytes_read,before)
            file.rename(archive/file.name);file.write_text('3 '+('c'*16)+'\n')
            self.assertEqual(journal.refresh(),{'a'*16,'b'*16,'c'*16})
            stamp=file.stat()
            file.write_text('4 '+('d'*16)+'\n')
            f.os.utime(file,ns=(stamp.st_atime_ns,stamp.st_mtime_ns+1000000))
            self.assertIn('d'*16,journal.refresh())

    def test_cached_historical_receipt_confirms_a_later_accepted_row(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);(root/'manifest').write_text('{}')
            (root/'registry').write_text('{"projects":{"P001":{}}}')
            (root/'receipts-2026-10-29.log').write_text('1 '+('a'*16)+'\n')
            q=f.ServerLogForwarder(root,root/'manifest',root/'registry',root,'http://127.0.0.1:3000')
            q.confirm();before=q.journal.bytes_read
            q.db.execute('INSERT INTO records VALUES(?,?,?,?,?)',('later','{}','a'*16,1,0));q.db.commit()
            q.confirm();self.assertEqual(q.journal.bytes_read,before)
            self.assertEqual(q.db.execute('SELECT confirmed FROM records').fetchone(),(1,))
            q.close()

    def test_same_outbox_has_one_owner_and_lock_releases_cleanly(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);(root/'manifest').write_text('{}')
            (root/'registry').write_text('{"projects":{"P001":{}}}')
            make=lambda:f.ServerLogForwarder(root,root/'manifest',root/'registry',root,'http://127.0.0.1:3000')
            q=make();q.db.execute('INSERT INTO records(id,payload) VALUES(?,?)',('preserved','{}'));q.db.commit()
            with self.assertRaisesRegex(RuntimeError,'FORWARDER_STATE_ALREADY_OWNED'):make()
            self.assertEqual(q.db.execute('SELECT count(*) FROM records').fetchone()[0],1)
            q.close();q=make();self.assertEqual(q.db.execute('SELECT count(*) FROM records').fetchone()[0],1);q.close()

    def test_mixed_receipts_save_successful_siblings_and_back_off_bad_record(self):
        for bad in [{'status':'rejected'},None,{'status':'accepted','hash':42}]:
            with self.subTest(receipt=bad), tempfile.TemporaryDirectory() as tmp:
                root=pathlib.Path(tmp);(root/'manifest').write_text('{}')
                (root/'registry').write_text('{"projects":{"P001":{}}}')
                q=f.ServerLogForwarder(root,root/'manifest',root/'registry',root,'http://127.0.0.1:3000')
                for identity in ['good','bad']:
                    payload={'project_id':'P001','timestamp':STAMP,'message':identity}
                    q.db.execute('INSERT INTO records(id,payload) VALUES(?,?)',(identity,json.dumps(payload)))
                q.db.commit()
                result={'results':[{'status':'accepted','hash':'a'*16},bad]}
                with patch.object(f.urllib.request,'urlopen'),patch.object(f.json,'load',return_value=result):
                    with self.assertRaisesRegex(RuntimeError,'ZERO_BULK_RECEIPT_REJECTED'):q.tick()
                self.assertEqual(q.db.execute('SELECT hash FROM records WHERE id="good"').fetchone(),('a'*16,))
                self.assertEqual(q.db.execute('SELECT hash FROM records WHERE id="bad"').fetchone(),(None,))
                self.assertGreater(q.db.execute('SELECT attempted_at FROM records WHERE id="bad"').fetchone()[0],0)
                self.assertEqual(q.select_pending(int(f.time.time()),10)[0],[])
                self.assertEqual(q.db.execute('SELECT count(*) FROM records').fetchone()[0],2)
                q.close()

    def test_finite_backfill_reuses_bounded_engine_and_capture_only_never_posts(self):
        import importlib.util
        spec=importlib.util.spec_from_file_location('backfill',ROOT/'scripts/server-log-backfill.py')
        backfill=importlib.util.module_from_spec(spec);spec.loader.exec_module(backfill)
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);(root/'manifest').write_text('{}')
            (root/'registry').write_text('{"projects":{"P001":{}}}')
            argv=['--manifest',str(root/'manifest'),'--registry',str(root/'registry'),
                  '--outbox',str(root/'finite.sqlite'),'--receipts',str(root),
                  '--archived-receipts',str(root/'archive'),'--capture-only']
            with patch.object(f.urllib.request,'urlopen') as send,contextlib.redirect_stdout(__import__('io').StringIO()):
                backfill.main(argv);send.assert_not_called()
            self.assertTrue((root/'finite.status.json').exists())
            with patch.object(backfill.time,'time',return_value=10000):
                self.assertEqual(backfill.parse_since('1h30m'),4600)
            with patch.object(backfill,'ServerLogForwarder') as engine,contextlib.redirect_stdout(__import__('io').StringIO()):
                instance=engine.return_value;instance.status_path.read_text.return_value='{"queue":{}}';instance.source_errors={}
                backfill.main(argv[:-1]);instance.tick.assert_called_once_with(submit=True);instance.close.assert_called_once()

    def test_malformed_whole_response_never_assigns_hash_or_advances_schedule(self):
        for body in [None,[],{'results':[]},{'results':'not-a-list'}]:
            with self.subTest(body=body), tempfile.TemporaryDirectory() as tmp:
                root=pathlib.Path(tmp);(root/'manifest').write_text('{}')
                (root/'registry').write_text('{"projects":{"P001":{}}}')
                q=f.ServerLogForwarder(root,root/'manifest',root/'registry',root,'http://127.0.0.1:3000')
                q.db.execute('INSERT INTO records(id,payload) VALUES(?,?)',('retained',json.dumps({'project_id':'P001','timestamp':STAMP,'message':'retained'})));q.db.commit()
                with patch.object(f.urllib.request,'urlopen'),patch.object(f.json,'load',return_value=body):
                    with self.assertRaisesRegex(RuntimeError,'ZERO_BULK_RECEIPT_INVALID'):q.submit()
                self.assertEqual(q.db.execute('SELECT hash,attempted_at FROM records').fetchone(),(None,0))
                self.assertEqual(q.db.execute('SELECT turn FROM forwarding_schedule').fetchone()[0],0)
                q.close()

    def test_rejected_receipt_retains_queue(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=pathlib.Path(tmp);(p/'manifest').write_text('{"tgs":"P001"}')
            (p/'registry').write_text('{"projects":{"P001":{}}}')
            q=f.ServerLogForwarder(p,p/'manifest',p/'registry',p,'http://127.0.0.1:3000')
            with patch.object(f,'docker_lines',return_value=[('stderr',STAMP+' operation')]),patch.object(f.urllib.request,'urlopen'),patch.object(f.json,'load',return_value={'results':[{'status':'rejected'}]}):
                with self.assertRaises(RuntimeError):q.tick()
            self.assertEqual(q.db.execute('SELECT hash,confirmed FROM records').fetchone(),(None,0))
            q.close()

if __name__=='__main__':unittest.main()
