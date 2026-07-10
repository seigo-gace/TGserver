# TGS — PROJECT INDEX
Project: TGS (Telegram Group Server / Cloud Log Storage Server)
Version: 1.5 (設計確定) / Phase 2a 実装中
Parent: LibralCore
Server: V8 Server (Contabo VPS 40, EU)

## このプロジェクトは何か
Telegramを永続倉庫として使う自前ログ管理サーバー。
TGSは仕分け・配送・検索のみ。判定はV8、知識蓄積はTKB。

## ドキュメント入口
- docs/STRUCTURE.md      … 構成図（絶対・第六原則）
- docs/DOC_INDEX.md      … 全ドキュメント索引
- docs/DESIGN_DECISIONS.md … 設計判断の根拠（KB索引）
- docs/WORK_REPORT.md    … 作業履歴（追記専用）
- docs/SPEC_v1.5.md      … 正式版仕様書

## 現在地
Phase 2a (MVP) 実装。7 Module + API。
ingest→Telegram→Meili→search の一連フロー実証が目標。

## 会話生ログ
P002はAstera/V8専用Projectとする。Astera runtimeログとCodex / VS Code / Cursorの表示会話をP002へ保存し、TGserver自身のP001と混在させない。
VPS上のCodex会話は常駐Collectorで収集し、クライアント側会話は共通inbox形式で受け付ける。

## 関連プロジェクト
- V8 AI Core … 判定・推論（同居・別開発）
- TKB        … 知識ベース（HF Dataset）
