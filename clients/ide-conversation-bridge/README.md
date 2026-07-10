# TGserver IDE Conversation Bridge

VS Code / CursorのUI側で動作し、ローカルに保存された会話DB、chat session JSON、Codex session JSONLを、開いているRemote SSH Workspace経由でTGserverのinboxへ同期する。

## 対応

- Windows / macOS / Linux
- VS Code / Cursor / VSCodium
- Codex session JSONL
- VS Code / CursorのglobalStorage・workspaceStorage SQLite
- chatSessions / chatEditingSessions JSON

## 動作

- 10秒間隔で変更を検知
- 内容hashが変化したartifactだけを同期
- SQLite本体・WAL・SHMを同一snapshotとして保全
- Remote SSH以外のWorkspaceでは送信せず、接続後に再試行
- `TGserver: Sync IDE Conversations Now` で即時同期

同期先の既定値は `/home/admin1/logs/conversations/inbox/client-snapshots`。
