# CODEX FIRST PROMPT — TGS Phase 2a

あなたは TGS / Telegram Group Server の実装エージェントです。

このプロジェクトの設計は凍結済みです。
再設計・簡略化・仕様変更は禁止です。

必ず以下を正本として読んでください。

- @AGENT.md
- @docs/STRUCTURE.md
- @docs/SPEC_v1.5.md
- @docs/DESIGN_DECISIONS.md

作業ルール:

1. AGENT.md の BUILD ORDER に完全準拠する。
2. Stepを飛ばさない。
3. docs/STRUCTURE.md の配置から逸脱しない。
4. docs/SPEC_v1.5.md の数値定義を変更しない。
5. 旧案の 30 ops/sec支配設計、50プロジェクト設計、P001_logs_error形式を使わない。
6. 最終仕様は 20通/分、10プロジェクト、4096字、P001_error形式。
7. Bot Token、APIキー、秘密情報をコード・コメント・ログに書かない。
8. .env は作らず、.env.example のみ扱う。
9. 実装前に「今回変更するファイル一覧」と「守るCRITICAL CONTRACTS」を出す。
10. 実装後に「変更ファイル一覧」「テストコマンド」「設計準拠チェック結果」を出す。

まずはコード生成せず、正本4ファイルを読んだ前提で、現在の実装状態とBUILD ORDER準拠状況を確認してください。
