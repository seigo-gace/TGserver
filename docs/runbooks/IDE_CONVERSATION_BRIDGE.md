# IDE Conversation Bridge Runbook

## 配布物

`/home/admin1/workspace/tgserver-ide-conversation-bridge-1.0.0.vsix`

## 導入対象

- VS Code（Local / UI側）
- Cursor（Local / UI側）

両方を利用する場合は両方へ同じVSIXを導入する。

## 導入

1. Remote SSHでG-ACE Workspaceを開く。
2. Command Paletteから `Extensions: Install from VSIX...` を実行する。
3. 上記VSIXを選択し、Local / UI側へ導入する。
4. IDEをReloadする。
5. `TGserver: Sync IDE Conversations Now` を実行する。

## 自動同期

- 既定間隔: 10秒
- 同期先: `/home/admin1/logs/conversations/inbox/client-snapshots`
- 対象: globalStorage / workspaceStorage SQLite、WAL、chat session JSON、Codex JSONL
- 変更のないartifactは再送しない。
- Remote SSHが切断中の場合は送信せず、再接続後に再試行する。

## 確認

TGserverの `P002_conversation_info` topicとMeiliのProject `P002`で確認する。
