import importlib.util
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
spec = importlib.util.spec_from_file_location('registration_admin', pathlib.Path(__file__).with_name('registration-admin.py'))
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)
from registration_runtime import content_hash, validate_compose
import registration_runtime as runtime


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        self.private = self.root / 'private'
        self.private.mkdir(mode=0o700)
        self.registry = self.root / 'storage-registry.json'
        self.registry.write_text(json.dumps({'projects': {'P001': {}}}))
        self.topics = {}
        self.calls = []
        self.creates = 0
        self.request = {'repo': 'owner/new', 'name': 'new', 'display_name': 'New'}

    def call(self, root, private, command, *args):
        self.calls.append(command)
        if command == 'plan-project':
            after = json.dumps({'projects': {'P001': {}, 'P002': {}}})
            summary = {'project_id': 'P002', 'group': 'G002'}
            (private / 'plan.json').write_text(json.dumps({'summary': summary, 'request': self.request, 'kind': 'project', 'after': {'registry': after}}))
            return {**summary, 'plan_sha256': 'fixture'}
        if command == 'apply':
            self.registry.write_text(json.loads((private / 'plan.json').read_text())['after']['registry'])
            return {}
        if command == 'lookup':
            return {'project_id': 'P002', 'topics': self.topics, 'state_sha256': 'a' * 64}
        raise AssertionError(command)

    def create(self, root, project, baseline):
        self.creates += 1
        self.assertEqual(project, 'P002')
        self.topics = {severity: {'topic_id': index + 1} for index, severity in enumerate(['error', 'warn', 'info', 'debug', 'trace'])}

    def run_workflow(self, call=None, create=None, reload=None):
        return admin.workflow(self.root, self.private, self.request, call=call or self.call,
                              create=create or self.create,
                              reload=reload or (lambda *args: {'ready': True, 'recreated_services': []}))

    def test_repeated_registration_reuses_project_and_topics(self):
        self.assertEqual(self.run_workflow()['status'], 'REGISTRATION_RUNTIME_VERIFIED')
        self.assertEqual(self.run_workflow()['topic_routes'], 5)
        self.assertEqual(self.calls.count('plan-project'), 1)
        self.assertEqual(self.calls.count('apply'), 1)
        self.assertEqual(self.creates, 1)

    def test_source_apply_interruption_retains_new_identity_and_resumes_without_reapply(self):
        def interrupted(*args):
            result = self.call(*args)
            if args[2] == 'apply':
                raise RuntimeError('INTERRUPTED')
            return result
        with self.assertRaisesRegex(RuntimeError, 'INTERRUPTED'):
            self.run_workflow(call=interrupted)
        result = self.run_workflow()
        self.assertEqual(result['project_id'], 'P002')
        self.assertEqual(self.calls.count('apply'), 1)
        self.assertEqual(self.creates, 1)

    def test_reflection_failure_does_not_recreate_topics_on_retry(self):
        def failed(*args):
            raise RuntimeError('REFLECT_FAILED')
        with self.assertRaisesRegex(RuntimeError, 'REFLECT_FAILED'):
            self.run_workflow(reload=failed)
        self.run_workflow()
        self.assertEqual(self.creates, 1)
        self.assertEqual(self.calls.count('plan-project'), 1)

    def test_existing_identity_missing_topics_never_calls_provider(self):
        self.registry.write_text(json.dumps({'projects': {'P001': {}, 'P002': {}}}))
        with self.assertRaisesRegex(RuntimeError, 'HISTORY_RECONCILIATION'):
            self.run_workflow()
        self.assertEqual(self.creates, 0)

    def test_different_request_cannot_take_over_saved_operation(self):
        self.run_workflow()
        self.request = {**self.request, 'repo': 'owner/other'}
        with self.assertRaisesRegex(RuntimeError, 'OPERATION_REQUEST_CONFLICT'):
            self.run_workflow()

    def test_other_pending_registration_is_not_silently_recovered(self):
        self.run_workflow()
        (self.root / '.tgs-state').mkdir()
        (self.root / '.tgs-state/registration-transaction.json').write_text(json.dumps({'kind': 'project', 'request': {'repo': 'owner/other'}}))
        with self.assertRaisesRegex(RuntimeError, 'OTHER_REGISTRATION_TRANSACTION_PENDING'):
            self.run_workflow()
        self.assertNotIn('recover', self.calls)

    def test_crash_after_plan_before_operation_record_reuses_plan(self):
        self.call(self.root, self.private, 'plan-project')
        self.run_workflow()
        self.assertEqual(self.calls.count('plan-project'), 1)

    def test_group_permissions_are_verified_before_any_source_apply(self):
        def call(root, private, command, *args):
            self.calls.append(command)
            self.assertEqual(command, 'plan-group')
            plan = {'summary': {'group': 'G003'}, 'request': self.request, 'kind': 'group', 'after': {}}
            (private / 'plan.json').write_text(json.dumps(plan))
            return {'group': 'G003', 'plan_sha256': 'fixture'}
        def denied(*args):
            raise RuntimeError('BOT_CANNOT_MANAGE_TOPICS')
        before = self.registry.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'BOT_CANNOT_MANAGE_TOPICS'):
            admin.workflow(self.root, self.private, self.request, kind='group', call=call, check_group=denied)
        self.assertEqual(self.registry.read_bytes(), before)
        self.assertEqual(self.calls, ['plan-group'])


class ComposeBoundaryTests(unittest.TestCase):
    def fixture(self):
        before = {'Config': {'Env': ['TOKEN=nonsecret-fixture']}, 'Mounts': [
            {'Destination': '/app/.tgs-state', 'Type': 'bind', 'Source': '/state', 'RW': True},
            {'Destination': '/app/storage-registry.json', 'Type': 'bind', 'Source': '/registry-old', 'RW': False}]}
        after = {'network_mode': 'host', 'restart': 'unless-stopped', 'environment': {'TOKEN': 'nonsecret-fixture'}, 'volumes': [
            {'target': '/app/.tgs-state', 'source': '/state', 'type': 'bind'},
            {'target': '/app/storage-registry.json', 'source': '/registry-new', 'type': 'bind', 'read_only': True}]}
        return {'services': {'tgs': after}}, {'tgs': before}

    def test_only_managed_sources_can_change(self):
        config, actual = self.fixture()
        validate_compose(config, actual)
        config['services']['tgs']['volumes'][0]['source'] = '/replacement-state'
        with self.assertRaisesRegex(RuntimeError, 'MOUNT_DRIFT'):
            validate_compose(config, actual)

    def test_unrelated_environment_change_is_rejected(self):
        config, actual = self.fixture()
        config['services']['tgs']['environment']['TOKEN'] = 'changed'
        with self.assertRaisesRegex(RuntimeError, 'ENVIRONMENT_DRIFT'):
            validate_compose(config, actual)

    def test_managed_file_can_overlay_a_directory_but_unrelated_additions_are_denied(self):
        config, actual = self.fixture()
        config['services']['tgs']['volumes'].append({'target': '/app/.github/tgserver-zero-project-map.json', 'source': '/map', 'type': 'bind', 'read_only': True})
        validate_compose(config, actual)
        config['services']['tgs']['volumes'].append({'target': '/unrelated', 'source': '/elsewhere', 'type': 'bind', 'read_only': True})
        with self.assertRaisesRegex(RuntimeError, 'MOUNT_DRIFT'):
            validate_compose(config, actual)

    def test_unicode_hash_matches_node_snapshot_serialization(self):
        self.assertEqual(content_hash({'name': '日本語'}), '31f61054724d90cfd30b479851489719b1daf462c1c02f28a8b50e43953f4b84')

    def test_matching_runtime_is_a_noop_without_docker_recreation(self):
        before = {'tgs_loaded_registration': 'MATCH', 'collector_loaded_manifest': 'MATCH',
                  'mounted_files': {'tgs': {'registry': True}, 'conversation-collector': {'registry': True}}, 'ready': True}
        with patch.object(runtime, 'status', return_value=before), patch.object(runtime, 'inspect_services', return_value={'tgs': {'Image': 'current'}}), patch.object(runtime, 'run') as command:
            self.assertEqual(runtime.reflect(pathlib.Path('/owner'), pathlib.Path('/private'))['recreated_services'], [])
            command.assert_not_called()

    def test_failed_compose_reflection_restores_old_runtime_bindings(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            base = root / 'base.json'
            base.write_text('{}')
            before = {'tgs_loaded_registration': 'NOT_MATCHED', 'collector_loaded_manifest': 'MATCH',
                      'mounted_files': {'tgs': {'registry': True}, 'conversation-collector': {'registry': True}},
                      'source_hashes': {'state': 'unchanged'}}
            actual = {s: {'Image': 'fixture-image', 'Id': s, 'Config': {'Labels': {'com.docker.compose.project.config_files': str(base)}}} for s in runtime.NAMES}
            commands = []
            def command(argv, **kwargs):
                args = [str(value) for value in argv]
                commands.append(args)
                if 'config' in args:
                    return b'{}'
                if 'up' in args and str(root / 'compose-registration.json') in args:
                    raise RuntimeError('START_FAILED')
                return b''
            real_stat = runtime.os.stat
            def stat(filename, *args, **kwargs):
                return type('Stat', (), {'st_gid': 988})() if str(filename) == '/var/run/docker.sock' else real_stat(filename, *args, **kwargs)
            with patch.object(runtime, 'status', return_value=before), patch.object(runtime, 'inspect_services', return_value=actual), patch.object(runtime, 'read_container', return_value=b'{}'), patch.object(runtime, 'desired', return_value=({}, before['source_hashes'])), patch.object(runtime, 'validate_compose'), patch.object(runtime.os, 'stat', side_effect=stat), patch.object(runtime, 'run', side_effect=command):
                with self.assertRaisesRegex(RuntimeError, 'RUNTIME_ROLLED_BACK'):
                    runtime.reflect(root, root)
            up = [args for args in commands if 'up' in args]
            self.assertEqual(len(up), 2)
            self.assertIn(str(root / 'compose-rollback.json'), up[-1])
            self.assertEqual(up[-1][-1], 'tgs')
            self.assertNotIn('conversation-collector', up[-1])


if __name__ == '__main__':
    unittest.main()
