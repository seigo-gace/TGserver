# TGS — VPS初期化ランブック
対象: Contabo VPS 40 (EU) / Ubuntu / V8 Server
原則: 全API非公開。WireGuard経由のみ。SSH公開鍵のみ。

## ⚠️ 実行前チェック
- [ ] root または sudo 権限のSSHが通る
- [ ] ローカルPC(G-ACE-inc)側にもWireGuardをインストール済
- [ ] Bot Token / Meiliキーを手元に用意（.envに後で入れる）
