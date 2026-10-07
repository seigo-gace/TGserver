# TGS — DESIGN DELTA

> 本文書は既存設計を上書きせず、Current実装で追加・変更された設計差分だけを追跡する。`docs/DESIGN_DECISIONS.md` と原本設計は保持する。

## 2026-10-05｜Canonical Development Event v1 internal ingress

### 変更内容
- TGserver ZERO v1.5へ `POST /internal/development/events` を追加する。
- `gace.development.event.v1` をTGserver入口で厳格検証し、`project.repository + project.stream` を `.github/tgserver-zero-project-map.json` から中央解決する。
- 解決した `project_id` が `storage-registry.json` に存在することを確認し、未登録Repository / stream / Registry不一致はfail-closedで拒否する。
- Canonical Eventを既存`LogEntry`互換入力へ変換し、既存`IngestPipeline`へ渡す。既存`POST /ingest` / `POST /ingest/bulk`契約は変更しない。
- Telegram表示は既存BatcherのトップレベルJSON `text`抽出を再利用し、`summary`だけを人向け表示する。一方、Meilisearchへ渡す`message`にはCanonical Event全体を保持する。
- `occurred_at`は既存`event_timestamp`へ接続し、legacy `timestamp`互換AliasはSanitizerに任せる。`ingested_at`は引き続きTGserver側のみが付与する。
- Development Eventでは`event_id`を第一Idempotency KeyとしてRedis hot stateへ保持し、同一`event_id`のPayload差分はConflictとして拒否する。
- Canonical laneだけは`IngestPipeline`へ`requireRawDelivery=true`を指定し、Telegram raw保存完了後にのみ`event_id=done`へ確定する。旧`/ingest`は従来どおりnon-blocking deliveryを維持する。
- Runtime imageは既存正本 `.github/tgserver-zero-project-map.json` をそのままcopyし、別Mappingを作らない。

### 理由
G-ACE Development Platform Wave 1で、Development Activityを既存Runtime Log経路を壊さずTGserver ZEROへ保存する共通入口が必要になった。既存Pipelineを再利用しつつ、Canonical ContractのSchema / Mapping / Idempotencyを入口Adapterで保証するため。

### 影響範囲
- `src/ingest/development-event.ts`
- `src/ingest/development-event.test.ts`
- `src/ingest/pipeline.ts`
- `src/api/server.ts`
- `Dockerfile`
- `package.json`
- `.github/tgserver-zero-project-map.json` は内容変更なし。Runtime imageから同じ正本をread-only参照する。

### 維持する境界
- TGserver vNextは変更しない。
- Webhook Gateway / DevLog Relayは実装しない。
- 新しい公開Log API、別Database、別Search Engine、別Project Mapping Authorityを作らない。
- Secret / Provider / Telegram Topic / Runtime / Productionを変更しない。
- legacy `/ingest` の `accepted != durable completion proof` を変更しない。
- Telegram raw authority / Meilisearch rebuildable index / Redis hot stateの責務分離を維持する。

### Failure / Retry
- malformed Schema / enum / bounds / event_id mismatch: reject。
- unknown repository / stream: reject。
- MappingとStorage Registryの不一致: fail-closed。
- 同一event_id + 同一Payload: duplicate。
- 同一event_id + 異なるPayload: conflict reject。
- raw Telegram delivery失敗: Redis pending claimを解放し、Retry可能にする。未保存Eventを`done`扱いしない。
- 同時Retryでpending中の場合: `EVENT_IN_PROGRESS`としてConflictを返し、二重配送を抑制する。

### Verification
- Task Issue: #44
- Draft PR: #45
- Source commit: `235b0611cd4b271953e966dce03c095e7b64e7a3`
- GitHub Actions: TGS CI #336 `SUCCESS`
- `npm ci`: PASS
- `npm test`: PASS
- Production deploy / Runtime E2E: `NOT_RUN`。Master Approval Boundaryの外側であり、このChange Unitでは実施しない。

## 2026-10-07｜DevLog producerをGeneric Internal Event APIへ統一

### 変更内容
- 既存`collector/devlog_producer.py`のdurable SQLite outbox / redactionを再利用する。
- 旧Generic HMAC ingress署名送信を廃止し、Webhook Gatewayの既存Product-neutral `POST /internal/events`へ送る。
- Mappingは`eventId=event_id`、`eventType=gace.development.event.v1`、Consumer設定の`sourceId`、固定`destinationId=tgserver-development-events`、`time=occurred_at`、`data=Canonical Event`。
- Producer側でもCanonical Schema / enum / bound / event_idを検証し、redaction後のEventだけをoutboxへ保存する。
- Internal API Tokenはraw token envとして受け、ProducerがBearer headerを組み立てる。固定User-Agentを付与し、Python標準User-AgentがCloudflareで拒否された既知回帰を防ぐ。
- Gateway 202 durable receiptを確認した後だけoutboxをacceptedへ進める。

### 理由
Wave 1の正しいIntegration AuthorityはWebhook Gateway Issue #13であり、Development専用Gateway CoreやGeneric HMAC専用経路ではなく、既存Generic Internal Event APIを再利用するため。Canonical Logの重複・再送・Secret境界をGatewayのProduct-neutral durable pipelineへ統一する。

### 維持する境界
- TGserver direct fallbackなし。
- 任意destination / 任意Gateway path / Secret値をEventへ入れない。
- Telegram raw authority / Meili rebuildable index / Redis hot stateは変更しない。
- legacy Server Log forwarderの`/ingest/bulk`移行経路はこのChange Unitで切替えない。
- Production deploy / Secret injection / live E2Eは別Gate。

### Verification
- Producer unit regressionをTGS CIへ追加。
- Gateway側Product-neutral idempotency integrityはPR #20でmainへ反映済み。
- Gateway側`tgserver-development-events` destinationはPR #21でmainへ反映済み。
- Runtime E2EはSource Merge後に別途実施する。
