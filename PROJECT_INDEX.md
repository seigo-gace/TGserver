# TGS — PROJECT INDEX
Project: TGS (Telegram Group Server / Cloud Log Storage Server)
Version: 1.5 (設計確定) / Phase 2a 実装中
Parent: LibralCore
Server: V8 Server (Contabo VPS 40, EU)

## Project Line分離

- **TGserver ZERO**: Current legacy Runtime / Master専用Development・Server Log Group。Canonical entryは`README_ZERO.md`。
- **TGserver vNext**: 新規開発Line。ZEROとはREADME / API / Runtime / Group / verification stateを混在させない。

## このプロジェクトは何か
Telegramを永続倉庫として使う自前ログ管理サーバー。
TGSは仕分け・配送・検索のみ。判定はV8、知識蓄積はTKB。

TGserver ZEROでは、GitHubをChatGPTから読めるEvidence窓口として使い、既存`POST /search`を中央Readerから呼び出す。

## ドキュメント入口
- `README_ZERO.md` … TGserver ZERO Current boundary / GitHub中央Reader
- `docs/TGSERVER_ZERO_PROJECT_INTEGRATION.md` … 各Projectへ実利用させる導入指示
- `docs/templates/dev-probe.yml` … Project owner-only Development Probe template
- `docs/STRUCTURE.md` … 構成図
- `docs/DOC_INDEX.md` … 全ドキュメント索引
- `docs/DESIGN_DECISIONS.md` … 設計判断の根拠（KB索引）
- `docs/WORK_REPORT.md` … 作業履歴（追記専用）
- `docs/SPEC_v1.5.md` … 正式版仕様書

## 現在地
Phase 2a legacy Runtimeを維持。`/ingest` / `/ingest/bulk` / `/search`の既存経路をTGserver ZEROとして再利用する。

GitHub中央Readerは新しいLog APIを作らず、Cloudflare Access経由で既存`POST /search`を使用する。

## 会話生ログ
P002はAstera/V8専用Projectとする。Astera runtimeログとCodex / VS Code / Cursorの表示会話をP002へ保存し、TGserver自身のP001と混在させない。
VPS上のCodex会話は常駐Collectorで収集し、クライアント側会話は共通inbox形式で受け付ける。

## 関連プロジェクト
- V8 AI Core … 判定・推論（同居・別開発）
- TKB … 知識ベース（HF Dataset）
