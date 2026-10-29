# TGserver

TGserver Repositoryには、**既存RuntimeのTGserver ZERO**と、**新規開発中のTGserver vNext**という別Lineがあります。

両者のREADME・API・Runtime・Group・検証状態を混在させません。

## README入口

### TGserver ZERO — Current legacy Runtime / Master専用Group

- Canonical README: [`README_ZERO.md`](README_ZERO.md)
- 既存v1.5 Log API / Telegram Group / Meilisearchを使用
- Master本人のDevelopment / Server Log用途
- GitHub中央Reader: `.github/workflows/tgserver-zero-search.yml`
- Project実利用指示: `docs/TGSERVER_ZERO_PROJECT_INTEGRATION.md`

### TGserver vNext — 新規開発Line

TGserver vNextはZEROとは別の開発Lineです。

- Development Branch: `feat/tgserver-vnext-capability-20261002`
- vNext固有仕様: 同Branchの`docs/VNEXT_*.md`
- ZEROの`P001-P006`、legacy `/search`、既存GroupをvNext仕様へ読み替えない
- vNextの`/v1/*`、PostgreSQL、Routing Registry、Group Pool等をZERO側へ混在させない

vNext BranchのREADMEにZEROとvNextの長大な説明を1ファイルへ統合し続けず、vNext側もBranch固有READMEへ分離する。

## Current Production / Runtime Boundary

Current legacy Runtimeはv1.5系です。

- Production常駐: Docker Compose
- Local health: `GET http://127.0.0.1:3000/health`
- Log ingest: `POST /ingest`, `POST /ingest/bulk`
- Search: `POST /search`
- Durable raw-log authority: Telegram
- Rebuildable search index: Meilisearch

Current Source / GitHub / vNext Branchが存在することだけでProduction切替済みとは扱いません。

## Repository Documentation

TGserver ZEROを理解・利用するとき:

1. `README_ZERO.md`
2. `PROJECT_INDEX.md`
3. `docs/STRUCTURE.md`
4. `docs/SPEC_v1.5.md`
5. `docs/DESIGN_DECISIONS.md`
6. `docs/TGSERVER_ZERO_PROJECT_INTEGRATION.md`
7. `AGENT.md`

vNext作業ではvNext BranchのAuthority / `docs/VNEXT_*.md`を読み、ZERO文書をvNext完成状態の証拠として使いません。

## Security / Approval Boundary

- `.env`、Bot Token、API Key、SSH秘密鍵等の実値をRepositoryへ保存しない。
- TGserver ZEROのCloudflare Access Secretを各Project Repositoryへ複製しない。
- main merge / Production deploy / Runtime switch / Secret / Provider変更は別Approval Boundaryとして扱う。

## ZERO server log collection (opt-in migration)

The existing conversation collector can also forward registered production Docker stdout/stderr. See [server log forwarding](docs/SERVER_LOG_FORWARDING.md). Source readiness does not imply production activation.

### Server log collector activation — historical 2026-10-05

Master-approved Source `d5dae0cfd7aa47494b37918bd9a624e690d96a10` is reflected in the existing conversation collector. All 22 manifest containers have active durable cursors; the 6500-record catch-up outbox was imported intact, and new records have post-Telegram-flush confirmations. Backlog delivery continues under the existing group limiter. TGserver container and live Topics were preserved. Detailed failure/regression verification is deferred by Master. Runtime evidence: `/home/admin1/logs/TGserver/deployments/20261005/collector-approved-deploy-after.json`.

### Server log accuracy — reflected 2026-10-29 JST

The existing Compose collector provides native levels, stream provenance,
per-source failure isolation, archived flush-receipt confirmation and bounded
queue admission. Recent events share admission with historical catch-up and
Projects rotate; the active revision and mount proof live in Current #50.
Private metadata status is available in the existing collector state. The retired router mapping is replaced
by the verified existing model gate; all retained queue records/cursors remain.
Live topic ledger is 75/75 (G001 10/10, G002 5/10). P015 Canonical development
logging and resumed system-log delivery both have same-event flush/search/message
correlation. Catch-up is ongoing; PC-origin production readiness and complete
historical index coverage are not claimed. Current evidence and operational
continuation: [TGserver #50](https://github.com/seigo-gace/TGserver/issues/50).

New project onboarding starts at [ZERO operations](docs/TGSERVER_ZERO_OPERATIONS.md)
and its read-only Repo/stream audit, before any Topic creation.
