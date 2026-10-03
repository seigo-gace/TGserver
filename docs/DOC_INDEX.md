# TGS — DOC INDEX

## Current正本
- `PROJECT_INDEX.md` — プロジェクト入口
- `docs/STRUCTURE.md` — Current配置・責務・Navigation Authority
- `docs/SPEC_v1.5.md` — v1.5仕様・数値・API契約Baseline
- `docs/DESIGN_DECISIONS.md` — v1.5がなぜその設計になったかのKB根拠
- `AGENT.md` — Cursor/Codex向け実装契約

## vNext強化（`feat/tgserver-vnext-capability-20261002` Branch限定）

### Target Design Authority
- `docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md` — このCHAT・Telegram最新仕様・current source・公開Source調査・server-core規約を統合したvNext追加改善の完全Target Design。Architecture、5段構造、Logic、State、API、Provider、Scheduler、Object/Event/Search、Recovery、Security、Commercial、Test、Cutover、公開部品Reuse Gateを定義
- `docs/VNEXT_DESIGN_DELTA.md` — v1.5/currentとvNext Targetの正式Design Delta。差分、理由、Evidence、Compatibility、Rollback、実装Commit追跡

### Research / Supporting Design
- `docs/VNEXT_TELEGRAM_CAPABILITY_AUDIT_2026-10-02.md` — 2026-10-02時点Telegram公式仕様・current code・Gap監査
- `docs/VNEXT_ARCHITECTURE_BASELINE.md` — vNext検討初期のArchitecture DRAFT。Design historyとして保持。Current Target判断は`VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`を優先
- `docs/VNEXT_PUBLIC_REFERENCE_SURVEY_2026-10-02.md` — 公開GitHubのTelegram Storage/API/Recovery/Protocol実装と隣接Storage Architecture比較
- `docs/VNEXT_COMMERCIAL_API_BASELINE.md` — TGserver汎用API販売を前提にしたNative API、Tenancy、Provider、Ledger、運用Telemetry、Control/Data Plane DRAFT
- `docs/VNEXT_BOOTSTRAP_TOPOLOGY.md` — API-first管理契約、初期7 Group、vNext専用2 Bot、Group登録/Topic/Route/Failover API、開発隔離
- `docs/VNEXT_SALES_CONTROL_PLANE_CONTRACT.md` — 外部Applicationを販売入口とし、TGserverが購入後の汎用Provisioning/Entitlement/Credential/Route APIを担う境界契約
- `docs/VNEXT_CREDENTIAL_RUNTIME_WIRING.md` — `credential_ref`→server-local Secret→Hosted sender境界。vNext Bot A/Bのenv参照、Secret非永続化、Runtime接続境界を定義
- `docs/VNEXT_DECISION_LOG_2026-10-02.md` — vNext各substantive turnの決定・境界・未完事項を追記するDecision/Turn Log

> vNext文書は現行main/v1.5稼働正本を履歴消去で上書きしない。Current source、v1.5 Baseline、vNext Delta、vNext Targetを分離する。Source実装・Test・Deploy・Runtime切替は各DocumentのDesign状態とは別に判定する。

## 運用
- `docs/WORK_REPORT.md` — 時系列作業履歴。追記専用
- `docs/runbooks/VPS_INIT.md` — VPS初期化ランブック
- `docs/runbooks/IDE_CONVERSATION_BRIDGE.md` — VS Code / Cursor会話Bridge導入
- `docs/runbooks/GITHUB_TGSERVER_EVIDENCE_BRIDGE.md` — GitHub ActionsからTGserver `/health` `/search`だけをREAD ONLYで使う共通Evidence Bridge。P004/P005専用利用とP007開発共通/P008 Server共通Routeの責務、Secret非露出、bounded query、Completion Gateを定義

## 原本
- `docs/raw/TGS_DESIGN_ROOT_ORIGINAL.txt` — アップロード原本。編集禁止
- `docs/raw/TGS_FINAL_BLOCK_EXTRACT.txt` — 最終設計ブロック抽出。編集禁止

## Current実装入口
- `src/api/server.ts` — Express API起動点、current ingest/search/internal storage route
- `src/ingest/pipeline.ts` — current ingest統合処理。Meili先行＋Telegram non-blockingというv1.5 KBとの既知Deltaあり
- `src/ingest/router.ts` — current static Project→Group→Topic routing
- `src/ingest/indexer.ts` — current Meili `logs` index/search
- `src/telegram/client.ts` — current single Telegram Bot client
- `src/telegram/ratelimiter.ts` — current single token bucket + Telegram 429 `retry_after`
- `src/telegram/bot-file-transport.ts` — current chunk/file upload/download/rollback/restart-safe delete
- `src/storage/chunk-manifest.ts` — current 19MiB manifest v1
- `src/storage/user-storage.ts` — current Consumer-specific one-user/one-topic storage lane
- `src/storage/registry.ts` — current JSON registry/state loader
- `collector/conversation_collector.py` — IDE会話生ログの自動収集・再送・checkpoint
- `clients/github-actions/tgserver-read-evidence-template.yml` — 他Projectへcopyして使うREAD ONLY GitHub Evidence workflow template
- `clients/github-actions/tgserver-evidence-query.example.json` — bounded query設定例

## vNext実装開始時の読み順

```text
server-core README / LOAD_SCOPE / required authorities
 -> TGserver README
 -> docs/STRUCTURE.md
 -> docs/SPEC_v1.5.md / docs/DESIGN_DECISIONS.md
 -> docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md
 -> docs/VNEXT_DESIGN_DELTA.md
 -> task-specific vNext supporting document
 -> target Source / direct dependency / related Test
```
