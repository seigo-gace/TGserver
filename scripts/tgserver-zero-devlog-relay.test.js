'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseComment, computeEventId } = require('./tgserver-zero-devlog-relay');

const projectMap = { repos: {
  'seigo-gace/TGserver': { default: 'P001' },
  'seigo-gace/debug-ai': { runtime: 'P004', kb: 'P005' },
  'G-ACE-inc/server-core': { default: 'P008' },
} };

function payload(overrides = {}) {
  return {
    kind:'gace-chat-devlog',
    occurred_at:'2026-10-08T01:00:00Z',
    session_id:'chat-gace-20261008',
    sequence:1,
    repo:'G-ACE-inc/server-core',
    stream:'default',
    event_type:'MUTATION',
    severity:'info',
    summary:'observable CHAT development checkpoint',
    outcome:'PASS',
    evidence:['https://github.com/G-ACE-inc/server-core/issues/10'],
    privacy:{redacted:true,contains_internal_reasoning:false},
    ...overrides,
  };
}
function githubEvent(value = payload(), overrides = {}) {
  return {
    action:'created',
    repository:{full_name:'seigo-gace/TGserver',owner:{login:'seigo-gace'}},
    issue:{number:50,title:'ZERO CHAT DevLog'},
    comment:{user:{login:'seigo-gace'},body:'[DEVLOG]\n'+JSON.stringify(value)},
    ...overrides,
  };
}

test('builds canonical development event and computes stable event id', () => {
  const result = parseComment(githubEvent(), projectMap);
  assert.equal(result.schema,'gace.development.event.v1');
  assert.equal(result.source_surface,'chat');
  assert.equal(result.log_domain,'development');
  assert.deepEqual(result.project,{repository:'G-ACE-inc/server-core',stream:'default'});
  assert.equal(result.event_id,computeEventId(result));
  assert.match(result.event_id,/^[a-f0-9]{64}$/);
  assert.deepEqual(result.privacy,{redacted:true});
});

test('same session sequence project produces same event id for retry', () => {
  const one = parseComment(githubEvent(), projectMap);
  const two = parseComment(githubEvent(), projectMap);
  assert.equal(one.event_id,two.event_id);
});

test('different sequence produces different event id', () => {
  const one = parseComment(githubEvent(payload({sequence:1})), projectMap);
  const two = parseComment(githubEvent(payload({sequence:2})), projectMap);
  assert.notEqual(one.event_id,two.event_id);
});

test('requires explicit stream for multi-stream repositories', () => {
  const value = payload({repo:'seigo-gace/debug-ai'});
  delete value.stream;
  assert.throws(()=>parseComment(githubEvent(value),projectMap),/STREAM_REQUIRED/);
  assert.equal(parseComment(githubEvent({...value,stream:'runtime'}),projectMap).project.stream,'runtime');
});

test('accepts ChatGPT connector and rejects untrusted or pull request comments', () => {
  const connector = githubEvent();
  connector.comment.user.login='chatgpt-codex-connector[bot]';
  assert.equal(parseComment(connector,projectMap).source_surface,'chat');
  const nonOwner = githubEvent();
  nonOwner.comment.user.login='other';
  assert.throws(()=>parseComment(nonOwner,projectMap),/TRUSTED_ACTOR_REQUIRED/);
  const pr = githubEvent();
  pr.issue.pull_request={url:'x'};
  assert.throws(()=>parseComment(pr,projectMap),/PULL_REQUEST_COMMENT_REJECTED/);
});

test('rejects unknown fields including project_id command url and caller event_id', () => {
  for (const extra of [
    {project_id:'P008'},
    {command:'rm -rf /'},
    {url:'https://attacker.invalid'},
    {event_id:'a'.repeat(64)},
  ]) {
    assert.throws(()=>parseComment(githubEvent(payload(extra)),projectMap),/UNKNOWN_REQUEST_FIELD/);
  }
});

test('rejects unregistered repository and stream', () => {
  assert.throws(()=>parseComment(githubEvent(payload({repo:'seigo-gace/not-mapped'})),projectMap),/UNREGISTERED_REPOSITORY/);
  assert.throws(()=>parseComment(githubEvent(payload({repo:'seigo-gace/debug-ai',stream:'unknown'})),projectMap),/UNREGISTERED_STREAM/);
});

test('rejects secret-like and internal-reasoning-like visible content', () => {
  assert.throws(()=>parseComment(githubEvent(payload({summary:'Bearer abcdefghijklmnop'})),projectMap),/SECRET_LIKE_CONTENT_REJECTED/);
  assert.throws(()=>parseComment(githubEvent(payload({summary:'analysis: hidden reasoning'})),projectMap),/INTERNAL_REASONING_FORBIDDEN/);
  assert.throws(()=>parseComment(githubEvent(payload({evidence:['token=abcdefghijklmnop']})),projectMap),/SECRET_LIKE_CONTENT_REJECTED/);
});

test('requires redacted visible-only privacy declaration', () => {
  assert.throws(()=>parseComment(githubEvent(payload({privacy:{redacted:false,contains_internal_reasoning:false}})),projectMap),/INVALID_PRIVACY/);
  assert.throws(()=>parseComment(githubEvent(payload({privacy:{redacted:true,contains_internal_reasoning:true}})),projectMap),/INVALID_PRIVACY/);
});

test('passes optional observable execution metadata without adding unknown canonical fields', () => {
  const result=parseComment(githubEvent(payload({
    event_type:'TEST_RESULT',
    task_issue:'TGserver#50',
    branch:'feat/example',
    commit_sha:'0123456789abcdef0123456789abcdef01234567',
    pr_number:52,
    workflow_run_id:'123',
    environment:'github-actions',
    source_instance:{client:'chatgpt-app'},
    policy:{kernel_version:'2026-10-06-r18'},
  })),projectMap);
  assert.equal(result.task_issue,'TGserver#50');
  assert.equal(result.pr_number,52);
  assert.deepEqual(result.source_instance,{client:'chatgpt-app'});
});

test('relay preserves only a valid observed request identity', () => {
  const request_id = 'req_' + 'a'.repeat(24);
  const result = parseComment(githubEvent(payload({request_id})),projectMap);
  assert.equal(result.request_id,request_id);
  assert.throws(()=>parseComment(githubEvent(payload({request_id:'invalid'})),projectMap),/INVALID_REQUEST_ID/);
});
