# TGserver

TGserver Repositoryには、用途とRuntimeが異なる2つのLineがあります。

**READMEを統合しません。** ZEROとvNextの仕様・API・Group・Bot・Runtime・完成状態を相互に読み替えないでください。

## TGserver ZERO

Master専用の既存Development / Server Log Groupとcurrent legacy v1.5 Runtimeです。

- README: [`README_ZERO.md`](README_ZERO.md)
- Existing API: `/health`, `/ingest`, `/ingest/bulk`, `/search`
- Existing routing: `project_id=Pxxx` + severity Topic
- Durable raw-log authority: Telegram
- Search index: Meilisearch

TGserver ZEROのCurrent Production状態はlegacy Runtime側Evidenceで確認します。

## TGserver vNext

新しく開発しているTGserver Lineです。

- README: [`README_VNEXT.md`](README_VNEXT.md)
- Branch: `feat/tgserver-vnext-capability-20261002`
- Detailed design / delta / decision log: `docs/VNEXT_*.md`
- Target API: `/v1/*`
- Durable control state: PostgreSQL based registries / journals
- Routing: Tenant / Namespace / Route / Group Pool / Topic Generation

vNext Sourceが存在してもProductionへ切替済みとは扱いません。

## 共通入口

Repository全体の既存Document:

1. `PROJECT_INDEX.md`
2. `docs/STRUCTURE.md`
3. `docs/SPEC_v1.5.md`
4. `docs/DESIGN_DECISIONS.md`
5. `AGENT.md`

vNext作業では上記に加えて`README_VNEXT.md`とTaskに必要な`docs/VNEXT_*.md`を読みます。

## Security / Approval Boundary

- `.env`、Bot Token、API Key、SSH秘密鍵等の実値をGitへ保存しない。
- ZEROとvNextのCredential / Group / Routeを暗黙共有しない。
- main merge / Production deploy / Runtime switch / Secret / Provider resource / current Bot・Group変更はMaster Approval Boundaryを越えず実行しない。
