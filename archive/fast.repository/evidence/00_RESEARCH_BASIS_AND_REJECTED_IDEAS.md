# 00. 根拠・理由・ボツ案・採用判断一覧

## 0.1 ユーザー要求から確定した前提

- TGSは「GateServer」ではなく「TG Group Server」。
- Telegram Groupを大分類の収納場所として使う。
- Topicは増やしすぎると管理が難しくなるため、LOG系Topicは必要最小限にする。
- KB収納物は後から再利用するため、目的別Topicを細かく作ってよい。
- 細分類はTopic乱立ではなく、AIが生成するhash・meta・tagで制御する。
- VPSは本体保存場所ではなく、仮想WebServer、検索index、時限式cache、整形、配送制御を担当する。
- LOG、KB、FILE、MEDIA、AUDIT、SYSTEMは運用目的が違うため、扱いを分ける。
- 日本語検索がTelegram標準検索だけでは弱いため、VPS側に日本語対応検索indexを置く。
- 将来はストレージサーバー、ファイルマネージャー、ストリーミングサーバーにも拡張する。
- UIは不要。まずはKBメインの吐き出し・収納・検索・復元を優先する。

## 0.2 外部調査から残す根拠

- Telegram Bot APIのローカルサーバーは、local modeで「ファイルをサイズ制限なしでダウンロード」「最大2000MBまでアップロード」「ローカルパス指定」「Webhook接続の自由度拡張」が可能とされている。
- Telegram標準Bot APIのファイル周りは制限があるため、大容量FILE/MEDIA運用ではtdlib/telegram-bot-api local serverを将来候補に入れる。
- tgfsはTelegramをWebDAVサーバーとして扱い、private channelへのアップロード/ダウンロード、フォルダ管理、chunk分割、動画ライブストリーミングを掲げているため、TGSのFILE/MEDIA未来拡張に近い。
- TeldriveはTelegram accountのwrapperとしてファイルアクセスを簡略化するが、Telegram APIの制限遵守を強く警告しているため、実装にはrate limit・queue・backoffが必須。
- Telegram-DriveはTauri/Rust/ReactでTelegramアカウントをクラウドストレージ化する思想で、UIは今回不要だが、将来のFile Manager UX参考になる。
- TgStreamやTelePlay系はTelegram上のメディアをHTTP経由でstreamする発想の参考になる。
- Meilisearchは検索対象をAPIで扱えるOSS検索エンジンで、AI検索/RAG文脈にもつながるため、VPS時限式indexに適する。
- Redisはin-memory key-value store/cache/message broker用途に向くため、配送queue、rate limit、短期cacheに適する。

## 0.3 採用OSS候補と使い道

| OSS | 採用段階 | 用途 | 判断 |
|---|---:|---|---|
| tdlib/telegram-bot-api | Phase 2以降 | ローカルBot API、大容量ファイル、Webhook自由度 | FILE/MEDIA強化時に採用 |
| grammY | Phase 0から | Telegram Bot実装 | TypeScript運用と親和性が高い |
| BullMQ + Redis | Phase 1から | queue/rate limit/retry | Telegram制限対策に必須 |
| Meilisearch | Phase 1から | 日本語検索・短期index | Telegram検索の弱点補完 |
| tgfs | Phase 3以降 | WebDAV/ファイルサーバー化 | FILE/MEDIA未来拡張の本命 |
| Teldrive | Phase 3以降 | Drive風ファイル管理 | API制限に注意しながら参考/部分採用 |
| Telegram-Drive | Phase 4以降 | Desktop Drive UX | UI参考。今回のKBメインには不要 |
| TgStream/TelePlay | Phase 4以降 | ストリーミング | MEDIA拡張候補 |

## 0.4 ボツ案・保留案

### ボツ案A: Topicを細かく増やし続ける

理由:
- LOGは流量が多いため、Topicが多いほど投稿先ミス・探索ミス・AI分類ミスが増える。
- 入退室ログ、起動ログ、エラー、アプリ動作ログを同じ細分類粒度で分けると、運用者が把握しにくくなる。
- Topicは物理棚、hash/metaはラベル。物理棚を増やしすぎるよりラベルを増やす方が安全。

結論:
- LOGはTopic最小。
- KBだけは目的別Topic細分化を許可。

### ボツ案B: Telegramだけで検索を完結する

理由:
- 日本語検索・表記ゆれ・過去ログ横断・hash/meta条件検索に弱い。
- AIが使うには構造化indexが必要。

結論:
- Telegramは永続保管層。
- Meilisearch等のVPS側時限indexを検索主役にする。

### ボツ案C: VPSにログ・KB本体を永続保存する

理由:
- ユーザー方針が「VPSは分離・時限cache」。
- 容量が小さい環境では蓄積型DBが破綻しやすい。
- 個人情報・秘密情報をVPSに残すリスクが上がる。

結論:
- VPSは整形・検索・一時cacheだけ。
- 本体はTelegram側。

### ボツ案D: 最初からWeb UI/File Manager/Streamingを全部作る

理由:
- KBメイン要求とズレる。
- UIから作ると分類・meta・保存ルールが後回しになり、基盤が崩れる。

結論:
- Phase 0〜2はCLI/API中心。
- UIは未来拡張。

### ボツ案E: tgfs/Teldriveをそのまま中核にする

理由:
- 既存OSSはFILE/MEDIA寄りで、KB/LOG/meta/AI分類の要求とは完全一致しない。
- API制限・アカウント制限・運用ポリシー差異がある。

結論:
- 既存OSSは部品・参考・接続adapterとして使う。
- TGS Coreは独自に薄く作る。

## 0.5 最終採用思想

- 収納の主役: Telegram Group/Topic
- 分類の主役: AI生成meta/hash/tag
- 検索の主役: VPS時限式Meilisearch index
- 流量制御の主役: Redis/BullMQ queue
- ファイル/動画未来拡張: tdlib local Bot API + tgfs/Teldrive adapter
- UI: 初期不要。CLI/APIを先に完成させる。
