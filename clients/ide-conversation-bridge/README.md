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

## Canonical Gateway migration

Current Source sends only redacted, explicit visible messages with event timestamps. `visible-events.js` runs before Remote SSH writes. Per-message IDs remain stable when a snapshot grows. Opaque JSON and raw SQLite/WAL/SHM transfer are blocked until an approved decoder can identify visible messages without credentials/internal reasoning. Install/package/client execution are separate verification gates.

The manifest supplies the active remote Workspace cwd for Git-based repository resolution. A folder with no repository identity is blocked rather than mapped to P002. The server Collector captures the projection into its durable Gateway outbox; no new direct TGserver delivery path is introduced.
