# TGS — 正式仕様書 v1.5
Telegram Group Server / Cloud Log Storage Server
Status: 設計確定 / Phase 2a 実装中
Parent: LibralCore

---

## 0. 本書の読み方（実装者・CODEX向け）

- **【確定仕様】** = Phase 2a/2b で実装する合意済み仕様。必ず守る。
- **【将来フェーズ】** = Phase 4以降。仕様化のみ。今は実装しない。
- **【既知の制約】** = Telegram/Meili由来の構造的制約。回避不能・割り切り済。

### 数値の絶対定義（混同禁止・本書全体で厳守）
| 項目 | 値 | 注記 |
|---|---|---|
| Bot API一般制約 | 30 ops/sec（Bot全体） | 参考値。設計を支配しない |
| **TGS支配制約** | **単一グループ 20通/分** | これがingest上限（≒3秒に1通） |
| メッセージ上限 | 4096字 | Telegram制約 |
| **グループ上限** | **10プロジェクト** | "50"は旧案・使用禁止 |
| dedup窓 | 24時間 | — |
| Meili検索上限 | 50GB | 超過分は段階削除 |

> 文中で単に「レート」と書かない。常に「20通/分（支配制約）」「30 ops/sec（Bot全体）」と区別する。

---

## 1. コンセプトと責務

### 1-1 TGSとは
Telegramを永続倉庫として使う自前ログ管理サーバー。複数アプリのログを集約し、
Telegramに永続保存、Meilisearchで全文検索する。

### 1-2 設計思想3原則（LibralCore準拠）
1. Telegramが正本ストレージ。VPSは処理場（保管庫ではない）。
2. シンプルに始めて段階拡張（MVP → 拡張）。
3. 完全非公開（インターネットから直接到達不可）。

### 1-3 責務境界【確定仕様】（→ KB-0008）
- **TGS** = 仕分け・配送・検索のみ。**判定はしない**。
- **V8**  = 意味判定・推論・KB蓄積。**保存はしない**。
- classifier はルールベースのseverity分類のみ。意味判定を含めてはならない。
- AI判定をTGSに埋めると再利用性が死ぬ（第一原則違反）。

---

## 2. システム全体図

```
[V8 Server = Contabo VPS 40 / 12vCPU / 48GB / 250GB / EU]
 │ 🔐 WireGuard (private)
 ├── V8 AI Core … 推論・判定
 └── TGS         … 仕分け・配送・検索
      ├ Ingest API (127.0.0.1:3000)
      ├ ratelimiter  … 20通/分 + 429リトライ
      ├ batcher      … 4096字束ね
      ├ Meilisearch  … 全文検索 (1ログ1doc)
      └ Redis        … dedup / hot-cache
            │ Telegram Bot API
            ▼
[Telegram G001] … 永続正本 (倉庫・粗い束)
 └ P001_error / _warn / _info / _debug / _trace
[HF Dataset = TKB] … V8の判定理由 (正本MD + 派生ベクトル)
```

パイプライン: `sanitize → dedup → classify → route → batch → send(TG) → index(Meili)`

---

## 3. レート制約の正式定義【確定仕様】

```
制約A: 30 ops/sec（Bot全体）        ← 参考値。支配しない
制約B: 単一グループ 20通/分 ★        ← 真の上限（→ KB-0005）
```

### スループット設計（→ KB-0005, KB-0007）
| 方式 | スループット |
|---|---|
| 1ログ1通 | 20件/分（実用不可） |
| 4096字束ね | 約540件/分（27行×20通） |
| 天井 | 20通/分 × 4096字 ≒ 115MB/日/グループ |
| 天井超過 | G002へ分散（Phase 2b） |

---

## 4. ストレージ層【確定仕様】

### 4-1 非対称設計（→ KB-0005）
- **Telegramへ**: 複数ログを束ねた粗いblob（20通/分を回避）。
- **Meiliへ**: 1ログ1docの細かい索引（流量制限なし）。

### 4-2 書き込み順序: Telegram First, Meili Second（→ KB-0004）
- 正本(Telegram)を先に確定、キャッシュ(Meili)は後。
- Telegram失敗 = ingest全体失敗（幽霊ログを作らない）。
- Meili失敗 = 許容（再構築可。WARNログのみ）。
- 結果: **Meiliは常にTelegramの部分集合**。

### 4-3 Meili容量管理ポリシー（→ KB-0006）
- 検索対象上限: 50GB。
- 50GB(hardLimit)到達 → **timestamp昇順**で最古から10,000件ずつ削除。
- 45GB(softLimit)まで戻したら停止。
- 削除発動後 最低6時間は再発動しない（スラッシング防止）。
- 削除はMeiliのみ。**Telegram原本は不可侵**。
- "LRU"という語は使わない。"timestamp順段階削除"と表記する。

> 復元表現（断定回避）: 削除ログは「Telegram原本に残存するため、将来の再同期経路(Phase4)で復元可能」とする。「message_id指定で常に取得可能」とは断定しない。

---

## 5. 処理モジュール【確定仕様】

| Module | 責務 | 根拠 |
|---|---|---|
| sanitizer | 形式チェック・hint早期reject | — |
| receipts | dedup（24h窓・確認後マーク） | KB-0012,0013 |
| classifier | severity分類（O(1)・判定しない） | KB-0008 |
| router | 宛先解決（静的割り当てのみ） | KB-0009 |
| batcher | 4096字束ね（2aはFIFO） | KB-0007,0011 |
| ratelimiter | 20通/分 + 429リトライ | KB-0003,0005 |
| pipeline | Telegram First順序保証 | KB-0004 |
| indexer | Meili 1ログ1doc索引 | — |

### 5-1 dedup: 確認後マーク（→ KB-0013）
- `markSeen` は **Telegram送信成功後にのみ**実行（楽観的マーク禁止）。
- 経路: batcher.onFlushed → pipelineがmarkSeen。
- 稀な重複送信は許容（Meili primaryKey=hash が上書き吸収）。
- 原則: 「重複」と「欠損」なら**常に欠損を防ぐ**。

### 5-2 Telegram表示と4096字分割（→ KB-0007）
1. messageがJSONの場合、トップレベル `text` の文字列だけを抽出する。
2. 既存 `TGS|...` prefixがある場合は除去してからJSONをparseする。
3. Masterの2026-12-11検索改善指示により、Telegram表示には既存可読本文の前に `TGS-LOG` / `TGS-REQUEST` / `TGS-EVENT` の検索用識別行を付ける。project・severity・log_hash・occurred_at・ingested_at、および実在する場合のみrequest_ids・event_idを保持する。旧 `TGS|...` prefix、全JSON metadata、chunk headerは引き続き送らない。
4. 4096字を超える場合は改行境界、無ければ強制切断する。
5. Meili、backfill、backup、checkpointではmessageの生JSON全体を維持する。

### 5-3 router: プロジェクト上限の単一定義（→ KB-0011）
- **G001上限 = 10プロジェクト（流量起点で確定）**。旧案"50"は完全排除。
- バッファ数 = 10 × 5 severity = 50バッファが上限。
- 10超 → G002自動分散（Phase 2b）。動的再配置はしない（KB-0009）。

管理者が新Projectを登録する際の静的なGroup選択・容量検査は
`scripts/project-register.js` に集約する（server-coreの管理CLIから利用）。
これは稼働Routerの自動分散ではない。Group/Topicの増設手順と検証段階は
`TGSERVER_ZERO_OPERATIONS.md` を正本とする。

管理workflowは `scripts/registration-admin.py` が所有し、既存provisionerとComposeを接続する。
`/health.registration` はRouterとDevelopmentEventIngressへ実際に渡した起動時オブジェクトの
SHA256のみを返す。実ID・Token・Group情報は返さず、現在のdiskを再読して反映済みと誤認しない。

---

## 6. GroupScheduler【確定仕様・Phase 2b】（→ KB-0011）

```
第1層: severity別flush準備条件
  error=2s/1件, warn=5s, info=10s, debug/trace=15s（または4096字）

第2層: グループ予算スケジューラ（餓死を数学的に排除）
  優先度 = severityWeight + (waitMs / maxWait) × 10
    weight: error=5, warn=4, info=3, debug=2, trace=1
  → 期限が迫った低優先度が必ず逆転（starvation不可能）

error予約トークン: 20中3をerror専用予約
```

実装中の必須検証（設計で潰せない・実測領域）:
- S1: errorバースト(100件/秒×10秒) → info/debugが餓死しないか
- S2: 50バッファ満載 → 全severityに回るか
- S3: traceのみ大量 → 最大遅延5分以内か
- 通らなければ weight/boost/予約数 を実測で再調整。

---

## 7. 実装フェーズ【確定/将来の厳密分離】

### 確定仕様
**Phase 2a（MVP・7 Module）★最初に実装**
```
perf / cache / ratelimiter(20通/分+429)
sanitizer / receipts(確認後マーク) / classifier
router(resolve) / indexer / batcher(FIFO) / pipeline(TG First) / server
完了条件: ingest→Telegram→Meili→search が動く
```

**Phase 2b（拡張）**
```
GroupScheduler(2層・要S1/S2/S3検証) / capacity-guard(timestamp段階削除)
G002自動分散 / router.assignGroup / dead-letter-queue / topic-provisioner全機能
```

### 将来フェーズ（仕様化のみ・実装後段）
```
Phase 3: V8↔TGS疎通
Phase 4: アーカイブ全件検索(project_id+期間→一時Meiliリビルド)
         Meili⇄Telegram reconcile / TGS→V8判定→TKB自動記録 橋渡し
Phase 5: メトリクス/アラート / tgs-client SDK / Tail API(SSE)
```

---

## 8. セキュリティ【確定仕様】

```
🔴 Bot Tokenは.envのみ（コード/会話/KB/ログに生書き禁止）
🔴 .envはGit除外（.gitignore必須）
🔴 全API 127.0.0.1バインド（0.0.0.0禁止）
🔴 Token漏洩時は即 /revoke（BotFather）
🔴 TKBに秘匿値(IP/MAC/Token/chat_id)を生書きしない → <REDACTED>/変数名
```

---

## 9. 既知の制約一覧【割り切り済】

| 制約 | 内容 | 対応 | 根拠 |
|---|---|---|---|
| グループ書込 | 20通/分（支配制約） | 4096字束ね+G002分散 | KB-0005 |
| メッセージ長 | 4096字 | 優先順位付き分割 | — |
| トピック全列挙 | API不在 | State正・マーカー照合 | KB-0001 |
| Meili自動削除 | 機能なし | capacity-guard自前実装 | KB-0006 |
| 50GB超検索 | 検索対象外 | Phase4でリビルド | KB-0006 |
| 原本取得系 | 確実性低 | 「再同期で復元可能」と弱表現 | KB-0006 |

---

## 10. KB索引（DESIGN_DECISIONS抜粋）

| ID | 教訓（一行） |
|---|---|
| 0001 | Telegramにトピック全列挙APIは無い。列挙はState自前管理 |
| 0002 | KBは正本MD＋派生ベクトルの2層 |
| 0003 | 429はretry_after優先（予防と別物） |
| 0004 | Telegram First, Meili Second |
| 0005 | 単一グループ20通/分が真の上限 |
| 0006 | timestamp順削除・取得系は断定しない |
| 0007 | 束ね＋分散の両輪 |
| 0008 | 構造的分解=script、意味判断=AI |
| 0009 | 静的割り当て、動的再配置なし |
| 0011 | scheduler正規化式・餓死回避・上限10 |
| 0012/0013 | 確認後マーク・欠損禁止 |
| 0014 | 2a/2b分割 |

---

## 11. データフォーマット参照

### storage-registry.json
```json
{
  "version": 1,
  "groups": {
    "G001": {
      "telegram_chat_id": "-100307995212",
      "label": "primary",
      "projects": ["P001"],
      "capacity": { "max_projects": 10, "max_topics": 1000 }
    }
  },
  "projects": {
    "P001": {
      "name": "tgs-default",
      "storage_group_id": "G001",
      "topic_prefix": "P001_",
      "created_at": "2026-06-19T00:00:00Z",
      "assigned_at": "2026-06-19T00:00:00Z"
    }
  }
}
```

### .tgs-state/topics.json
```json
{
  "P001": {
    "P001_error": { "topic_id": 0, "created_at": "", "successor_serial": 0 },
    "P001_warn":  { "topic_id": 0, "created_at": "", "successor_serial": 0 },
    "P001_info":  { "topic_id": 0, "created_at": "", "successor_serial": 0 },
    "P001_debug": { "topic_id": 0, "created_at": "", "successor_serial": 0 },
    "P001_trace": { "topic_id": 0, "created_at": "", "successor_serial": 0 }
  }
}
```
> topic_id=0 は未プロビジョン。Phase 2aは手動でTelegramにトピック作成しIDを記入。

### Telegram表示形式（束ねたメッセージ）
```
DB接続失敗: timeout after 30s
リトライ3回目で失敗
```
> 会話生ログではJSONの `text` の値だけを表示する。生JSONはMeiliとbackup側に保持する。

---

## 12. API契約（Phase 2a）

| Method | Path | Body | Response |
|---|---|---|---|
| GET | /health | — | `{status,uptime,version}` |
| POST | /ingest | `{project_id,severity,message,hint?,timestamp?}` | `{status,hash}` |
| POST | /ingest/bulk | `{logs:[...]}` | `{results:[...]}` |
| POST | /search | `{query,project_id?,severity?,from?,to?}` | Meili search result |

IngestResult:
```
{status:"accepted", hash}    送信受理（batcher投入済）
{status:"duplicate", hash}   24h窓内の重複
{status:"rejected", reason}  形式不正 or 未プロビジョン
```

---

## 13. IDE会話生ログ【確定仕様】

- Project `P002` はAstera/V8専用とし、TGserver自身の `P001` と分離する。
- P002のruntimeログはseverity別の `P002_conversation_error` / `_warn` / `_info` / `_debug` / `_trace` へ送る。
- Codex / VS Code / Cursorの表示会話を、V8の将来の判定材料として自動保存する。
- 保存先はProject `P002`、Telegram topic `P002_conversation_info`、Meili index `logs` とする。
- 保存単位はuser/assistantの発言イベント。`source / originator / session_id / event_id / role / timestamp / text / raw_event`を保持する。
- TGserverは会話内容を判定しない。収集、配送、保存、検索のみを担当する。
- CollectorはSQLite checkpointで送達済みeventを管理し、停止・通信断後に未送達分を再送する。
- Codex session JSONLとclient inbox JSONLは、VPSのbackup領域へ原文複製する。
- Telegram / Meiliへ送るデータではToken、Authorization、password、秘密鍵を自動マスクする。
- Telegram表示は検索用識別行と `text` の値とし、schemaやraw_event等の全metadataを表示しない。Meiliには構造化生JSON全体を保持する。
- VPS上のCodex sessionは直接監視する。VS Code / Cursorのローカル会話は各クライアント側Collectorから共通inboxへ転送する。

---

文書バージョン: 1.5
対象: TGS / Cloud Log Storage Server
設計ステータス: 設計完了・Phase 2a実装着手可能

### 2026-10-05 design delta: opt-in operational stdout capture

Extend the existing collector with an explicit manifest of registered production containers and a durable, redacted ZERO migration outbox. Existing conversation Source and routes remain. Socket access and collector recreate require explicit deployment approval. Full contract: `docs/SERVER_LOG_FORWARDING.md`. This addition does not replace the canonical Gateway development event migration.

### 2026-10-07 design delta: operational level/provenance accuracy

The existing opt-in adapter now prioritizes native severity/level, then an
exact-source sample-verified prefix, then labelled info fallback. Preserve stream
in the existing message and event identity. No core/API/schema/conversation
contract change. Existing outbox/cursors/flush receipts are retained. Source
update remains separate from production activation; see SERVER_LOG_FORWARDING.md.
