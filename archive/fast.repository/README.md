# TGS Future Architecture Final Documentation Pack

作成日: 2026-06-09
対象: Telegram Server化 / TGS[TG Group Server] / KBメイン運用 / LOG最小Topic運用 / VPS時限式cache

このパッケージは、TGSを「Telegram上の永続保管層」として使い、VPS側に分類・検索・一時cache・AI運用補助を載せるための最終着地予定ドキュメント一式です。

## 読む順番

1. `evidence/00_RESEARCH_BASIS_AND_REJECTED_IDEAS.md`
2. `docs/01_FINAL_CONCEPT_SPEC.md`
3. `design/02_EXTERNAL_DESIGN.md`
4. `design/03_INTERNAL_DESIGN.md`
5. `roadmap/04_ROADMAP_MIN_TO_FUTURE.md`
6. `manuals/05_OPERATION_MANUAL.md`
7. `ai-dev/06_AI_DEVELOPMENT_INSTRUCTIONS.md`
8. `checklists/07_GAP_REVIEW_AND_ACCEPTANCE.md`

## 最終方針の一文

TGSは「Telegramを直接DB化する」のではなく、Telegram Group/Topicを永続保管層、VPSを短期cache・検索index・分類AI・配送制御層として使う。
