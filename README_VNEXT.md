# TGserver vNext — 新規開発Line

## このREADMEのScope

この文書は**TGserver vNextだけ**を扱います。

既存Runtime / Master専用Development・Server Log Groupである**TGserver ZERO**とは、README・API・Runtime・Group・Bot・Search契約・検証状態を混在させません。

- TGserver ZERO: current legacy v1.5 / existing `/ingest`, `/ingest/bulk`, `/search`
- TGserver vNext: new `/v1/*` / PostgreSQL / durable routing / provider-bot pool / native object / reconciliation line

ZEROの`P001-P006`やlegacy GroupをvNext完成状態の証拠に使わず、vNextの新Group / Bot / Routing RegistryをZERO運用へ流用しません。

## Branch

Development Branch:

`feat/tgserver-vnext-capability-20261002`

Current Source状態はREADMEへ固定SHAを持ち越さず、GitHub Branch HEAD / PR / CIをCurrent Evidenceとして確認します。

## Authority入口

vNext作業では次を順に確認します。

1. Repository root `README.md` — ZERO / vNext分離入口
2. `README_VNEXT.md` — 本文書
3. `docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`
4. `docs/VNEXT_DESIGN_DELTA.md`
5. `docs/VNEXT_BOOTSTRAP_TOPOLOGY.md`
6. `docs/VNEXT_CREDENTIAL_RUNTIME_WIRING.md`
7. `docs/VNEXT_DECISION_LOG_2026-10-02.md`
8. Taskに必要なSource / Test / migrationだけ

補助Authority:

- `docs/VNEXT_TELEGRAM_CAPABILITY_AUDIT_2026-10-02.md`
- `docs/VNEXT_PUBLIC_REFERENCE_SURVEY_2026-10-02.md`
- `docs/VNEXT_COMMERCIAL_API_BASELINE.md`
- `docs/VNEXT_SALES_CONTROL_PLANE_CONTRACT.md`

## Current Design / Source Boundary

vNextは、legacy consumer固有の`project_id`中心設計から分離し、汎用のTenant / Namespace / Route / Object / Event / Provider / Bot / Group / Topic Generationをdurable stateとして扱う新Lineです。

主要Foundation:

- Operation Ledger / idempotency / reconciliation
- Telegram commit -> derived index順序
- PostgreSQL Routing Registry
- Topic Provision Journal / no-blind-retry
- Group Catalog / Bot x Group verification evidence
- Provider / Bot Slot / Group-Bot Assignment Registry
- measured placement / admission / cooldown / queue
- Native Object register / write / read / delete
- Replica integrity / repair journal / evidence-based recovery
- API credential / Tenant / Namespace / Entitlement lifecycle
- `/v1/events`
- `/v1/objects`
- `/v1/search`
- `/v1/control/*`
- `/v1/admin/bootstrap/register`
- `/v1/admin/topics/provision`
- migration runner / PostgreSQL integration gate
- default-OFF isolated runtime gate

詳細なCurrent実装一覧と差分は`docs/VNEXT_DESIGN_DELTA.md`と`docs/VNEXT_DECISION_LOG_2026-10-02.md`を正とします。

## Runtime Boundary

vNext Sourceが存在してもProduction Runtime切替済みとは扱いません。

Current boundary:

- vNextはdefault OFF
- guarded isolated runtime boundaryまでSource実装を進める
- legacy `/ingest` / `/search` / current internal storage routeを暗黙にvNextへ切り替えない
- `/v1/*` Sourceの存在とProduction HTTP mountを別状態として扱う
- Production PostgreSQL wiring / migration / bootstrap / route activation / cutoverは別Gate

main merge / Production deploy / Runtime switch / Production route activation / current Bot・Group変更はMaster Approval Boundaryを越えず実行しません。

## Telegram / Credential Boundary

- raw Bot Tokenをdurable Registryへ保存しない
- Registryはopaque `credential_ref`だけを保持する
- Secret実値をGit / README / Logへ保存しない
- Provider / Bot / Group activationはverification evidenceなしで行わない
- ambiguous provider outcomeをblind retryしない

## ZEROとの明確な非互換境界

TGserver ZERO側の次はvNextへ自動継承しません。

- `project_id=Pxxx`
- severity Topic naming
- G001 static routing
- legacy `/search`
- legacy Meili document contract
- ZERO Cloudflare Reader contract

vNext側の次もZEROへ持ち込みません。

- `/v1/*`
- Tenant / Namespace / Route
- PostgreSQL control state
- Group Pool / Topic Generation
- vNext Bot A/B
- Replica Target Route
- Commercial API control plane

## Verification

vNextのPASS判定はSource / Unit / Contract / PostgreSQL integration / isolated Telegram E2E / Runtime / Productionを別状態で扱います。

README上の「実装済み」をProduction稼働済みへ読み替えません。未実行・未確認は`NOT_EXECUTED / NOT_VERIFIED`を維持します。
