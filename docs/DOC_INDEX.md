# TGS — DOC INDEX

## Project Line入口
- `README.md` — Repository全体のZERO / vNext分離入口
- `README_ZERO.md` — TGserver ZERO Current legacy Runtime / GitHub中央Reader正本
- TGserver vNext — 新規開発Branch固有Authority。ZERO文書と混在させない

## 正本
- `PROJECT_INDEX.md` — プロジェクト入口
- `docs/STRUCTURE.md` — 配置・依存・責務境界の正本
- `docs/SPEC_v1.5.md` — v1.5仕様・数値・API契約の正本
- `docs/DESIGN_DECISIONS.md` — なぜその設計になったかのKB根拠
- `docs/DESIGN_DELTA.md` — 既存設計を保持したままCurrent実装差分を追跡する履歴
- `AGENT.md` — Cursor/Codex向け実装契約

## TGserver ZERO / GitHub連携
- `README_ZERO.md` — ZEROのPurpose / Runtime / Search Bridge / vNext境界
- `docs/TGSERVER_ZERO_PROJECT_INTEGRATION.md` — 各Projectへの導入・実利用指示
- `docs/TGSERVER_ZERO_AUDIT_EVIDENCE.md` — pagination / completeness / time / negative evidence / correlation / topic安全契約
- `docs/templates/dev-probe.yml` — Project owner-only Development Probe template
- `.github/tgserver-zero-project-map.json` — Repository / stream -> ZERO project_idの明示Map
- `.github/ISSUE_TEMPLATE/tgserver-zero-search.md` — Master用検索Issue template
- `.github/workflows/tgserver-zero-search.yml` — 中央Reader Workflow
- `scripts/tgserver-zero-bridge.js` — Request validation / mapping / fail-closed input / sanitization
- `scripts/tgserver-zero-bridge.test.js` — ZERO Bridge unit tests
- `scripts/tgserver-zero-collect.js` — bounded multi-page Evidence collector
- `scripts/tgserver-zero-collect.test.js` — completeness / bound / negative evidence / sanitizer regression tests
- `scripts/topics-provision.ts` — Live state audit-first Topic provisioner

## 運用
- `docs/WORK_REPORT.md` — 作業履歴。追記専用
- `docs/runbooks/VPS_INIT.md` — VPS初期化ランブック
- `docs/runbooks/IDE_CONVERSATION_BRIDGE.md` — VS Code / Cursor会話Bridge導入

## 原本
- `docs/raw/TGS_DESIGN_ROOT_ORIGINAL.txt` — アップロード原本。編集禁止
- `docs/raw/TGS_FINAL_BLOCK_EXTRACT.txt` — 最終設計ブロック抽出。編集禁止

## 実装入口
- `src/api/server.ts` — Express API起動点
- `src/ingest/development-event.ts` — Canonical Development Event v1 validation /中央Mapping / event_id idempotency Adapter
- `src/ingest/development-event.test.ts` — Canonical Contract / raw delivery / legacy互換回帰Test
- `src/ingest/pipeline.ts` — ingest統合処理。legacy non-blockingを維持しCanonical laneだけraw delivery待機を選択可能
- `src/ingest/indexer.ts` — Meili indexing / bounded search / Index Evidence
- `src/telegram/ratelimiter.ts` — Telegram 20通/分制御
- `collector/devlog_producer.py` — Canonical Development Event validation/redaction + durable SQLite outbox + Generic Internal Event API producer
- `collector/test_devlog_producer.py` — Canonical producer / fixed Gateway mapping / durable receipt regressions
- `collector/conversation_collector.py` — IDE会話生ログの自動収集・再送・checkpoint
- `.github/workflows/tgserver-zero-search.yml` — ChatGPT向けTGserver ZERO read-only Evidence入口

<!-- tool-b-source-reflect-e2e 2026-10-11 -->
