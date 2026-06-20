# TGS — Telegram Group Server / Cloud Log Storage Server

TGSは、Telegramを永続倉庫として使う自前ログ管理サーバーです。
VPSは処理場であり、長期保管庫ではありません。

## 設計ステータス

- Version: v1.5
- Status: 設計確定 / Phase 2a 実装中
- Parent: LibralCore

## 最初に読むファイル

1. `PROJECT_INDEX.md`
2. `docs/STRUCTURE.md`
3. `docs/SPEC_v1.5.md`
4. `docs/DESIGN_DECISIONS.md`
5. `AGENT.md`

## 重要な固定値

| 項目 | 値 |
|---|---|
| TGS支配制約 | 単一グループ 20通/分 |
| Telegram message上限 | 4096字 |
| G001上限 | 10プロジェクト |
| dedup窓 | 24時間 |
| Topic形式 | `P001_error` / `P001_warn` / `P001_info` / `P001_debug` / `P001_trace` |

旧案の `30 ops/sec` 支配設計、`50プロジェクト`、`P001_logs_error` は使いません。

## ローカル起動

```bash
cp .env.example .env
npm install
npm run build
npm run start
```

Docker:

```bash
docker compose up -d --build
curl http://127.0.0.1:3000/health
```

## 注意

- `.env` はGitに入れない。
- Bot Token、APIキー、SSH秘密鍵をコード・ログ・KBに書かない。
- 本番デプロイは人間確認後のみ。
