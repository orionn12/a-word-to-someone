# A Word to Someone

匿名で短い言葉を誰かへ届ける、ログイン不要のリアルタイムWebアプリです。

## 現在の仕様

- 投稿本文は短期キューにだけ保存し、設定された配信人数へ届いた時点で削除します。
- 通常は受信者数と直近5分の投稿量から、1・3・6・10人のいずれかへ配信します。静かな時間ほど多く届きます。
- 送信者が受け取ったいいねは、次回以降の配信人数に最大2人分だけ加算されます。
- 受信者は届いた言葉ごとに一度だけ、`いいね` または禁止設定を送れます。
- いいねは送信者本人だけに表示されます。Bad評価はありません。
- 禁止設定は受信者ごとに1日1回までです。過去24時間に5人から禁止設定を受けると、送信を3日間停止します。以後は7日、14日、30日と延長し、30日間禁止設定がなければ段階を戻します。
- 禁止設定は、危険・見たくない送信者を自動的に止めるための機能です。人による常時監視は前提にしていません。
- IPアドレスそのものはDBへ保存しません。Cloudflareが渡すIPをHMAC化した識別子だけを、停止状態・反応の重複防止に使います。
- 投稿本文、メールアドレス、URL、ファイルパス、認証情報、コード風の文字列などは送信前と送信時の両方で検査します。
- 同じブラウザでは1タブのみ受信します。30分操作しない画面は受信を一時停止します。

## 保存する最小データ

Cloudflare Durable Objects SQLiteには、短期の投稿本文、配信済みを示すHMAC識別子、いいね総数、禁止設定の段階と期限だけを保存します。

投稿本文は配信完了後に削除されます。配信済み記録は反応の正当性を確認するため最大24時間だけ残り、本文は含みません。定期タイマーは使わず、接続・投稿・反応のタイミングで期限切れ情報を掃除します。

## ローカル起動

```bash
npm install
npm run dev
```

ブラウザは `http://localhost:5173`、開発用WebSocketサーバーは `http://localhost:4173` で起動します。

開発用サーバーはメモリだけを使います。Cloudflare本番環境でのみDurable Objects SQLiteへ保存されます。

## Cloudflareへ公開

初回だけ、IPのHMAC化に使う秘密鍵を設定します。十分に長いランダム文字列を入力してください。

```bash
npx wrangler login
npx wrangler secret put IP_HASH_SECRET
npm run cf:deploy
```

`IP_HASH_SECRET` を本番環境で未設定のまま公開しないでください。設定後、Cloudflare Dashboard の **Workers & Pages** から `a-word-to-someone` を開き、Custom Domain に `a-word-to-someone.studio-orionn.com` を追加します。

動作確認URL:

```text
https://a-word-to-someone.studio-orionn.com/health
```

## 管理画面

管理画面は `https://admin.a-word-to-someone.studio-orionn.com` です。投稿本文、IPアドレス、IP由来の識別子は表示せず、接続数、配信待ち数、反応待ち数、投稿量、禁止設定数、停止数、いいね数だけを表示します。

管理APIはCloudflare Accessの署名付きJWTを検証します。初回だけCloudflare Dashboardで次を設定してください。

1. **Zero Trust** を開き、組織を作成します。
2. **Access controls > Applications** で `admin.a-word-to-someone.studio-orionn.com` を対象にしたSelf-hosted applicationを作成します。
3. ポリシーは、あなたのメールアドレスだけをAllowにします。Cloudflareアカウント認証、またはOne-time PINを使えます。
4. アプリ詳細の **AUD tag** と、Zero Trust組織のチームドメイン（`example.cloudflareaccess.com` の形式）を確認します。

値を確認したら、次の2つをCloudflare Workerのsecretに登録します。

```bash
npx wrangler secret put ADMIN_ACCESS_AUD
npx wrangler secret put ADMIN_ACCESS_TEAM_DOMAIN
```

この2つが登録されるまで、管理APIは常に拒否します。
