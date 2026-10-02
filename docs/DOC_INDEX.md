# TGS — DOC INDEX

## 正本
- `PROJECT_INDEX.md` — プロジェクト入口
- `docs/STRUCTURE.md` — 配置・依存・責務境界の正本
- `docs/SPEC_v1.5.md` — 仕様・数値・API契約の正本
- `docs/DESIGN_DECISIONS.md` — なぜその設計になったかのKB根拠
- `AGENT.md` — Cursor/Codex向け実装契約

## vNext強化（`feat/tgserver-vnext-capability-20261002` Branch限定）
- `docs/VNEXT_TELEGRAM_CAPABILITY_AUDIT_2026-10-02.md` — 2026-10-02時点Telegram公式仕様・current code・Gap監査
- `docs/VNEXT_ARCHITECTURE_BASELINE.md` — Consumer非依存vNext Architecture Baseline。機能選定完了まではDRAFT
- `docs/VNEXT_PUBLIC_REFERENCE_SURVEY_2026-10-02.md` — 公開GitHubのTelegram Storage/API/Recovery/Protocol実装と隣接Storage Architecture比較
- `docs/VNEXT_COMMERCIAL_API_BASELINE.md` — TGserver汎用API販売を前提にしたNative API、Tenancy、Provider、Ledger、運用Telemetry、Control/Data Plane DRAFT
- `docs/VNEXT_BOOTSTRAP_TOPOLOGY.md` — API-first管理契約、初期7 Group、vNext専用2 Bot、Group登録/Topic/Route/Failover API、開発隔離のDRAFT
- `docs/VNEXT_SALES_CONTROL_PLANE_CONTRACT.md` — 外部Applicationを販売入口とし、TGserverが購入後の汎用Provisioning/Entitlement/Credential/Route APIを担う境界契約
- `docs/VNEXT_DECISION_LOG_2026-10-02.md` — vNext各ターンの決定・境界・未完事項を追記するDecision/Turn Log

> vNext文書は現行main/v1.5稼働正本を上書きしない。完成・検証・Master承認後に正式切替範囲を確定する。

## 運用
- `docs/WORK_REPORT.md` — 作業履歴。追記専用
- `docs/runbooks/VPS_INIT.md` — VPS初期化ランブック
- `docs/runbooks/IDE_CONVERSATION_BRIDGE.md` — VS Code / Cursor会話Bridge導入

## 原本
- `docs/raw/TGS_DESIGN_ROOT_ORIGINAL.txt` — アップロード原本。編集禁止
- `docs/raw/TGS_FINAL_BLOCK_EXTRACT.txt` — 最終設計ブロック抽出。編集禁止

## 実装入口
- `src/api/server.ts` — Express API起動点
- `src/ingest/pipeline.ts` — ingest統合処理
- `src/telegram/ratelimiter.ts` — Telegram 20通/分制御
- `collector/conversation_collector.py` — IDE会話生ログの自動収集・再送・checkpoint