# TGserver ZERO Audit Evidence Contract

## Purpose

TGserver ZEROの既存v1.5 Runtime、既存`POST /search`、既存Cloudflare Access、既存GitHub Issue中央Readerを維持したまま、長時間開発のEvidenceを「見つかったLogを読む」だけではなく、検索Coverage・時刻・Producer状態・Index状態・Telegram rawとの相関まで判断できる形へ拡張する。

TGserver vNextは使用しない。

## 1. Search pagination / bounded completeness

中央ReaderはIssue入力から任意`limit`/`offset`を受けない。Reader内部だけが次の固定Boundでlegacy `/search`を複数Page取得する。

- Page size: 100
- Max pages: 20
- Max records: 2000
- Artifact max: 12 MiB
- Hit payload budget: Artifact上限から256 KiBをmetadata用に予約
- Request timeout: 20 seconds per HTTP request
- Workflow timeout: 5 minutes

Artifactは最低限以下を返す。

- `RETURNED_COUNT`
- `ESTIMATED_TOTAL`
- `ESTIMATED_TOTAL_KIND`
- `COMPLETE`
- `SEARCH_COMPLETENESS`
- `NEXT_CURSOR`
- `REMAINING_ESTIMATE`
- `REMAINING_STATE`

`PARTIAL_BOUND`、`PARTIAL_INDEX_CHANGED`、`PARTIAL_DUPLICATE_SHIFT`等を`FULL_COMPLETE`として扱わない。Issueは`COMPLETE=true`の場合だけ自動Closeする。

`NEXT_CURSOR`は`v1:<offset>`形式で、通常`search` modeだけに使用する。`audit_failures`は複数scanの重複を含むためcursor resumeを許可せず、Partial時は`REMAINING_STATE`で残件不確実性を明示する。

## 2. Event time / ingest time

既存Producer互換性のため`timestamp`を削除しない。

新しいLogでは:

- `event_timestamp`: Event発生時刻
- `timestamp`: `event_timestamp`と同値のlegacy compatibility alias
- `ingested_at`: TGserverが受理時に付与する時刻。Producer入力値を信用しない

既存`timestamp`だけのProducerはその値をEvent timeとして扱う。`from`/`to`と既存並び順はlegacy `timestamp`を継続利用するため、既存Documentとの混在を壊さない。

## 3. Negative evidence safety

`/ingest accepted`はMeilisearch indexing完了、Telegram raw保存完了の証明ではない。legacy設計ではMeili失敗はrecoverable、Telegram deliveryはnon-blockingである。

そのため「検索0件」を単純に「事象なし」と判定しない。

Evidence fields:

- `INDEX_HEALTH`
- `INDEX_SEARCH_VERIFIED`
- `INDEX_COVERAGE_STATE`
- `PRODUCER_VERIFIED`
- `PRODUCER_VERIFICATION_BASIS`
- `LAST_INGEST_AT`
- `NEGATIVE_EVIDENCE_STATE`

Current ZEROではIndex全件Coverageを証明するdurable ledger/reindex verificationが未完成なので、APIは`FULL_INDEX_COVERAGE_NOT_PROVEN`を返す。したがって0件でもCurrentでは通常`INCONCLUSIVE_INDEX_COVERAGE_UNPROVEN`であり、`NO_HIT_VERIFIED`へ昇格しない。

`PRODUCER_VERIFIED`は新Schemaの`ingested_at`を持つIndexed ingest Evidenceが存在するかを示す。Repository mapへの登録とは別状態である。

## 4. Internal failure searchability

外側severityが`info`でも、message本文に以下が存在する場合は`audit_failure=true`として新DocumentへIndexする。

- `FAIL` / `FAILED` / `FAILURE`
- `ERROR`
- `UNKNOWN`
- `BLOCKED`
- non-zero `exit_code`

`mode=audit_failures`は新しい`audit_failure` filterを使用すると同時に、legacy Document用に既存全文検索のfailure keyword scanを組み合わせる。

Producer Schemaの全面変更は要求しない。

## 5. Telegram raw correlation

Telegramがdurable raw authority、Meilisearchがrebuildable indexという境界は維持する。

Telegram batch送信成功時に得たmessage IDを、同じbatchのIndexed Documentへ:

- `telegram_message_id`
- `telegram_message_ids`
- `telegram_correlation_scope=batch`

として反映する。

Correlation更新は完全Documentで行う。初回Meili writeがrecoverable failureだった場合でも、Telegram保存成功後のCorrelation更新で不完全なid-only Documentを作らない。

Legacy DocumentにはCorrelationが無い場合があるため、Artifactは`TELEGRAM_RAW_CORRELATION`を`ALL / PARTIAL / NOT_PRESENT`相当で明示する。

## 6. Sanitizer / request safety

既存Artifact sanitizerを維持する。

Issue requestはowner-onlyかつallow-list fieldだけを許可し、任意Shell、任意URL、任意project_id、任意Meili optionを受けない。

`query`/`purpose`にBearer tokenや明確なsecret assignment形状が含まれる場合はfail-closedでrejectする。ただし通常の検索語まで過剰rejectしないRegression Testを維持する。

## 7. Topic audit / provision safety

GitHubの`.tgs-state/topics.json`はLive TelegramのCurrent証明ではない。実際のRuntimeはVPS上の`.tgs-state/topics.json`をRoutingに使用する。

そのためTopic作成前は必ずLive Runtime stateをReadbackする。

`scripts/topics-provision.ts`は:

- `--audit`: read-only。Registryに必要な5 severity TopicとLive stateを比較
- Provision: `--confirm-live-state`必須
- `--registry <path>` / `--state <path>`: 明示したAuthorityだけを利用
- `--group` / `--project`: Scope限定可能
- Group chat IDは`storage-registry.json`だけを使用

Bot APIにはCurrent Forum Topic全件を安全に列挙する既存ZERO経路がないため、Provisionの重複防止AuthorityはLive Runtime routing stateとする。Live stateが不明・staleなら作成しない。

Topic作成後はProducerから実Logを送信し、TGserver ZERO中央Readerで検索できることまで別途Runtime Evidenceで確認する。

## 8. TGserver self-log / P001

TGserver ZERO自身のRuntime Evidenceは`P001`へ送る。Self-logは通常のIngest Pipelineを再利用し、別の保存経路・別Secret・別Databaseを追加しない。

Current Sourceでは次を固定する。

- `project_id=P001`
- `hint=tgserver-runtime`
- Runtime起動時に`runtime_started`を`info`として1件生成する
- 外部Logの`accepted` / `duplicate`、Index recoverable failure、Routing skip、Telegram delivery failureをP001へ記録する
- Self-log自身を再度Self-logしない
- Queueはboundedとし、Self-log配送失敗でTGserver本体の処理を停止させない
- Self-log messageはallow-listされたEvent / Project ID / Codeだけを組み立て、任意payloadやSecret値を転記しない

Source/CIでこの契約がPASSしても、Production Runtimeへ対象Revisionが反映されるまでは`P001_RUNTIME=NOT_VERIFIED`を維持する。Runtime検証では少なくとも、反映Revision、TGserver起動後の`P001_info` raw保存、同じEventのIndex/Reader取得を別々に確認する。

## 9. Completion gates

```text
TGZERO_PAGINATION=PASS
SEARCH_COMPLETENESS_VISIBLE=PASS
PARTIAL_RESULT_CANNOT_BE_FULL_PASS=PASS
EVENT_TIME_AND_INGEST_TIME_DISTINGUISHED=PASS
ZERO_HIT_NEGATIVE_EVIDENCE_SAFE=PASS
INDEX_HEALTH_EVIDENCE=PASS
PRODUCER_STATE_DISTINGUISHED=PASS
FAILURE_SEARCHABILITY=PASS
TELEGRAM_RAW_CORRELATION=PASS or BLOCKED_WITH_REASON
TGSERVER_SELF_LOG_SOURCE=PASS
TGSERVER_SELF_LOG_RUNTIME=PASS or NOT_VERIFIED_WITH_REASON
SANITIZER_REGRESSION=PASS
OWNER_ONLY_REQUEST=PASS
ARBITRARY_COMMAND=NONE
SECRET_DUPLICATION=NONE
VNEXT_USED=FALSE
UNIT_TEST=PASS
CURRENT_CI=PASS
REAL_TGZERO_E2E=PASS
DOCS_SYNC=PASS
```

Source/Unit/CIだけではRuntime PASSにしない。最後に20件を超える実対象で複数Page取得、Complete/Partial判定、Artifact Readbackまで行う。

## Identity and pending recovery extension (candidate 2026-12-11)
An exact Host request_id or Canonical event_id supplied as the whole query automatically becomes a scoped identity lookup. Structured lookup falls back to legacy keyword candidates when the first exact scan is complete and empty; candidate identity and project are verified locally. Existing v1:<offset> cursor remains valid; v1:legacy:<offset> binds the continuation to the legacy scan. No full historical coverage is asserted. Raw-confirmed pending-index documents can be returned for an exact identity on index miss/outage under bounded lookup (128 batches, 16 MiB, project required). Such results are identified by RESULT_SOURCE=RAW_CONFIRMED_PENDING_INDEX and COMPLETE=false, not an indexed or complete query. Optional request_id is validated through relay, producer, ingress, and indexing; callers must supply only actual observed IDs. This does not backfill missing producer events.

### 2026-12-11 exact search / real corpus qualification (candidate)
`sha256` is a distinct validated 64-hex equality filter; bare 64-hex input uses it, while explicit event_id remains strict. Full legacy keyword misses fall back to scoped candidate enumeration with exact local identity/Project verification. v1:scope:<offset> is reserved for that route. Ordinary queries require all requested terms locally and engine matchingStrategy=all. Meili maxTotalHits boundary returns PARTIAL_INDEX_RESULT_CAP, unknown total/remaining, no misleading cursor past the cap. Legacy metadata is added in 200-record idempotent batches by the existing maintenance interval, without replacing messages or Telegram IDs. Numeric event_time_ms range filtering is enabled only after all indexed missing-version records are exhausted; older runtime uses bounded local date verification. This migration is not raw-history reconstruction. Test evidence: original #164 returned 1000 records, only 1 matched all requested terms; #169/#170 returned zero despite #173 containing the exact IDs in two new retrospective receipt records. Isolated Meili v1.7 real corpus 1008 + synthetic boundary 1201, 2209 metadata patches, original request and stdout SHA256 lookup 2/2 each, 40 real hashes, wrong-project exclusion, old timestamp beyond 1000. CI 48804058493. The new receipt records are not original historical Telegram posts or full stdout. P008 automatic result publication is separately owned; fallback for actual Host results is the existing server-core result_return contract (operations/github-project-bounded-host.json, registered ordered result Issue numbers), exact request marker, and approved private output recovery when actually admitted. Do not replay commands or bypass authorization. No new service, DB, provider topic or credentials.
