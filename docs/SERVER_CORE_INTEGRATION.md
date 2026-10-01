# server-core Workspace Integration

Version: 2026-10-01

## Ownership

- Project: TGserver
- Repository: `seigo-gace/TGserver`
- Workspace command center: `G-ACE-inc/server-core`
- Common integration contract: `server-core/docs/PROJECT_INTEGRATION_RULES.md`
- Implementation owner: this repository
- Runtime verification: Project runtime readback required

TGserver remains a Project-owned implementation. server-core does not absorb TGserver source code.

## Integration Role

TGserver provides the Workspace log / delivery / storage integration boundary.

The Project README currently defines:
- Telegram as the persistent cloud log storage layer.
- VPS as a temporary processing layer.
- Docker Compose as the required production/always-on runtime.
- Topic naming in the form `P001_error`, `P001_warn`, and related severity/trace topics.
- A single Telegram group limit of 20 messages/minute.
- A 4096-character Telegram message limit.
- G001 capacity of 10 projects.
- A 24-hour deduplication window.

These are Project-owned constraints; this document does not redefine them.

## Required Integration Contract

When another G-ACE Project adopts TGserver, the integration must define at minimum:

- Project identifier
- Topic naming
- Topic creation reason
- Log / notification category
- Severity level
- Retention policy
- Failure handling

Only required topics are added. Unknown-purpose topics are not created.

## Security Boundary

- Secret / Token values are not stored in this integration document.
- TGserver's implementation and runtime configuration remain owned by TGserver.
- Any shared Secret usage follows the Workspace Vault contract rather than copying Secret values into Project documentation.
- Production changes require the existing human approval boundary.

## Verification Boundary

A documented integration is not equivalent to runtime availability.

Runtime verification must read back the actual:
- repository revision
- deployed/runtime entry
- Docker service/container where applicable
- health/readiness result
- integration behavior
- verification timestamp

## Change Rule

Changes to the TGserver integration contract require synchronization of:
1. this document;
2. the TGserver README when its Project-facing behavior changes;
3. server-core Registry when ownership, interface, or availability state changes;
4. the relevant verification evidence.

No live runtime mutation is implied by this documentation change.
