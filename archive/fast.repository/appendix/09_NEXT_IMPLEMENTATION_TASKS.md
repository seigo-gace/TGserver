# 09. 次実装タスク

## 優先順

1. 既存`tgs-kb-main`からnode_modulesを除外し、軽量repo化する。
2. sanitizer.tsを追加する。
3. meta schemaを本書仕様に更新する。
4. topic-map.jsonを本書仕様に更新する。
5. ttl-policy.jsonを追加する。
6. BullMQ/Redis queueを追加する。
7. Meilisearch indexをkind別に分ける。
8. clean/reindex/export CLIを追加する。
9. testsをPhase別に追加する。
10. GitHub Actionsでbuild/testを走らせる。

## 最初の実装コマンド想定

```bash
npm install
npm run build
npm test
npm run dev -- ingest --kind KB --title "test" --body "hello"
```
