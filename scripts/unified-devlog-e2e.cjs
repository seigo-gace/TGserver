/* Laboratory integration: real Gateway DB/Redis/HTTP -> TGserver adapter -> real Meili.
 * Telegram sender is an explicit test double. This does not prove production delivery.
 * Requires isolated test services and compiled existing Gateway + TGserver checkouts.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomBytes, createHmac } = require('node:crypto');

async function main() {
  const gatewayRoot = process.argv[2];
  assert.ok(gatewayRoot, 'Gateway checkout argument required');
  assert.ok(process.env.DATABASE_URL?.includes('postgres:5432/webhook_test'), 'isolated DB required');
  assert.ok(process.env.REDIS_URL?.includes('redis:6379'), 'isolated Redis required');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-e2e-'));
  const previousCwd = process.cwd();
  const key = randomBytes(32).toString('hex');
  const outKey = randomBytes(32).toString('hex');
  const map = JSON.parse(fs.readFileSync(path.join(__dirname, '../.github/tgserver-zero-project-map.json'))).repos;
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_TO_TGSERVER: 'false', ENABLE_CLOCK_SKEW_CHECK: 'false',
    ADMIN_TOKEN: randomBytes(32).toString('hex'), INTERNAL_EVENT_API_TOKEN: randomBytes(32).toString('hex'),
    TELEGRAM_BOT_TOKEN: 'test-only', TELEGRAM_CHAT_ID: 'test-only', TELEGRAM_APP_STORAGE_CHAT_ID: 'test-only',
    MEILI_MASTER_KEY: '', SPOOL_DIR: path.join(temp, 'spool'), SPOOL_STORAGE_MODE: 'encrypted_file',
    SPOOL_ENCRYPTION_KEY: `base64:${randomBytes(32).toString('base64')}`, SPOOL_HMAC_KEY: `base64:${randomBytes(32).toString('base64')}`,
  });
  const express = require('express');
  const { DevelopmentIngest } = require('../dist/ingest/development-ingest.js');
  const { developmentWebhookRouter } = require('../dist/api/development-webhooks.js');
  // Config requires a nonempty synthetic test API key, ignored by development Meili.
  process.env.MEILI_MASTER_KEY = 'test-only';
  const { LogIndexer } = require('../dist/ingest/indexer.js');
  const indexer = new LogIndexer();
  await indexer.init();
  let telegramAvailable = true;
  const raw = [];
  const adapter = new DevelopmentIngest(path.join(temp, 'checkpoints'), map, {
    resolve: () => ({ chatId: 'test-group', topicId: 1, topicName: 'test-topic' }),
    send: async (entry) => {
      if (!telegramAvailable) throw new Error('synthetic Telegram unavailable');
      raw.push(entry.message);
      return [raw.length];
    },
    index: doc => indexer.addConfirmed(doc),
  });
  const receiverApp = express();
  receiverApp.use(developmentWebhookRouter(adapter, { signingSecret: () => outKey,
    sources: { 'generic-hmac-sha256:devlog': Object.keys(map), 'github:chat-relay': Object.keys(map) } }));
  const receiver = await new Promise(resolve => { const server = receiverApp.listen(0, '127.0.0.1', () => resolve(server)); });
  const receiverUrl = `http://127.0.0.1:${receiver.address().port}/internal/webhooks`;
  const config = JSON.parse(fs.readFileSync(path.join(gatewayRoot, 'config/webhooks.json')));
  // Only dedicated test source/destination; no existing runtime config is touched.
  config.sources = [{ id: 'devlog', appId: 'test', name: 'test', slug: 'devlog', provider: 'generic-hmac-sha256',
    enabled: true, secretEnv: 'DEVLOG_TEST_INBOUND', generic: { signatureHeader: 'x-signature', timestampHeader: 'x-timestamp',
      idHeader: 'x-event-id', eventTypeHeader: 'x-event-type', signatureEncoding: 'hex', signaturePrefix: 'sha256=', signedContent: 'timestamp.body' },
    development: { repositories: Object.keys(map) } },
    { id: 'chat-relay', appId: 'test', name: 'test', slug: 'chat-relay', provider: 'github', enabled: true,
      secretEnv: 'DEVLOG_TEST_INBOUND', development: { repositories: Object.keys(map), relayRepository: 'seigo-gace/TGserver', relayActors: ['test-owner'] } }];
  config.destinations = [{ id: 'tgserver', appId: 'test', name: 'test', urlEnv: 'DEVLOG_TEST_DEST', method: 'POST',
    payloadMode: 'cloudevents', enabled: true, signingSecretEnv: 'DEVLOG_TEST_OUTBOUND', allowPrivateNetwork: true,
    successMode: 'status_and_header', acceptedHeader: 'x-gace-accepted', acceptedHeaderValue: 'true', maxAttempts: 8, timeoutMs: 30000 }];
  config.routes = config.sources.map(source => ({ id: `${source.id}-tgs`, sourceId: source.id, destinationId: 'tgserver',
    eventTypePattern: '*', enabled: true }));
  Object.assign(process.env, { DEVLOG_TEST_INBOUND: key, DEVLOG_TEST_OUTBOUND: outKey, DEVLOG_TEST_DEST: receiverUrl });
  fs.mkdirSync(path.join(temp, 'config'));
  fs.writeFileSync(path.join(temp, 'config/webhooks.json'), JSON.stringify(config));
  process.chdir(temp);
  const moduleAt = relative => import(pathToFileURL(path.join(gatewayRoot, 'dist', relative)).href);
  const { apiApp } = await moduleAt('system/api-system.js');
  const { processDelivery, publishOutboxBatch } = await moduleAt('system/worker-system.js');
  const { migrate, pool, closeDb } = await moduleAt('feature/db.js');
  const { deliveryQueue, closeQueue } = await moduleAt('feature/queue.js');
  await migrate();
  const api = await new Promise(resolve => { const server = apiApp.listen(0, '127.0.0.1', () => resolve(server)); });
  const apiUrl = `http://127.0.0.1:${api.address().port}`;
  const ids = [];
  async function submit(event, relay = false, corrupt = false) {
    const payload = relay ? { action: 'created', repository: { full_name: 'seigo-gace/TGserver' }, sender: { login: 'test-owner' },
      issue: { title: '[DEVLOG] laboratory session' }, comment: { body: JSON.stringify(event) } } : event;
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now()/1000));
    const headers = relay ? { 'x-hub-signature-256': `sha256=${createHmac('sha256', key).update(body).digest('hex')}`,
      'x-github-delivery': randomBytes(16).toString('hex'), 'x-github-event': 'issue_comment' } : {
      'x-signature': `sha256=${createHmac('sha256', key).update(`${timestamp}.${body}`).digest('hex')}`,
      'x-timestamp': timestamp, 'x-event-id': event.event_id, 'x-event-type': `gace.development.${event.event_type}` };
    const response = await fetch(`${apiUrl}/ingress/${relay ? 'chat-relay' : 'devlog'}`, { method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' }, body: corrupt ? `${body} ` : body });
    const result = await response.json();
    if (response.status === 202 && result.eventId) ids.push(result.eventId);
    return { status: response.status, result };
  }
  try {
    for (const surface of ['chat', 'work', 'cursor', 'codex', 'runtime']) {
      const event = { schema: 'gace.development.event.v1', event_id: `lab-${randomBytes(16).toString('hex')}`,
        occurred_at: '2026-10-01T00:00:00Z', source_surface: surface, source_instance: 'producer-claim', session_id: 'laboratory',
        turn_id: null, change_unit_id: null, project: { repository: 'seigo-gace/TGserver', stream: 'default' },
        event_type: surface === 'chat' ? 'FAILED' : surface === 'work' ? 'BLOCKER' : 'REPLAN', severity: 'info',
        summary: 'laboratory observed event', details: { password: key }, evidence: [], privacy: { redacted: true, contains_internal_reasoning: false } };
      assert.equal((await submit(event, false, true)).status, 401);
      const relay = ['chat', 'work'].includes(surface);
      assert.equal((await submit(event, relay)).status, 202);
      assert.equal((await submit(event, relay)).result.duplicate, true);
      assert.equal((await submit({ ...event, summary: 'mutated retry' }, relay)).status, 409);
      const delivery = (await pool.query('SELECT id FROM deliveries WHERE event_id=$1', [ids.at(-1)])).rows[0].id;
      if (surface === 'runtime') {
        telegramAvailable = false;
        await processDelivery(delivery);
        assert.equal((await pool.query('SELECT status FROM deliveries WHERE id=$1', [delivery])).rows[0].status, 'retrying');
        telegramAvailable = true;
        await pool.query('UPDATE deliveries SET next_attempt_at=now() WHERE id=$1', [delivery]);
      }
      assert.ok(await publishOutboxBatch() >= 1);
      assert.ok(await deliveryQueue.getJob(delivery));
      await processDelivery(delivery);
      assert.equal((await pool.query('SELECT status FROM deliveries WHERE id=$1', [delivery])).rows[0].status, 'delivered');
      const hits = await indexer.search('', { project_id: 'P001', event_id: event.event_id, limit: 100 });
      assert.equal(hits.hits.length, 1);
      const hit = hits.hits[0];
      assert.equal(hit.event_timestamp, event.occurred_at);
      assert.notEqual(hit.ingested_at, event.occurred_at);
      assert.equal(hit.message, raw.at(-1));
      assert.deepEqual(hit.telegram_message_ids, [raw.length]);
      assert.ok(!hit.message.includes(key));
    }
    assert.equal(raw.length, 5);
    const rows = (await pool.query('SELECT normalized_payload,parsed_json,body_text FROM events WHERE id=ANY($1::uuid[])', [ids])).rows;
    assert.equal(rows.length, 5);
    assert.ok(!JSON.stringify(rows).includes(key));
    console.log('LAB_GATEWAY_TGS_MEILI_E2E=PASS SURFACES=5 EVENTS=5 DUPLICATES=0 RETRY=PASS REDACTION=PASS');
    console.log('TELEGRAM_REAL_DELIVERY=NOT_VERIFIED KB_PC_MAPPING=UNKNOWN_PROJECT_MAPPING PRODUCTION=NOT_VERIFIED');
  } finally {
    await new Promise(resolve => api.close(resolve));
    await new Promise(resolve => receiver.close(resolve));
    await closeQueue();
    await closeDb();
    process.chdir(previousCwd);
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
main().catch(error => {
  console.error(`LAB_E2E=FAIL CLASS=${error.name} CODE=${error.code ?? 'assertion'}`);
  console.error(String(error.stack).split('\n').slice(1, 5).join('\n'));
  if (/^Missing required env: [A-Z0-9_]+$/.test(error.message)) console.error(error.message);
  process.exit(1);
});
