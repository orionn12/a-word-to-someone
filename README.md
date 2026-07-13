# WordBridge

WordBridge は、ログインなしで短い言葉を少人数に届けるサンプルアプリです。永続DBは使わず、言葉はサーバーのメモリにだけ置かれます。サーバーや部屋が止まると履歴は消えます。

## 現在のサンプル仕様

- 日本語中心のUI
- ログインなし
- 永続DBなし
- WebSocket更新はアクティブな画面だけ
- 30分操作がない画面は受信停止
- 受信停止中は履歴を消し、続けるボタンを押すまで受信しない
- 発言していないユーザーも受信できる
- 同じ画面には短時間で連続受信しない
- 受信クールダウンは30秒
- メモリ保持は最大5件
- 1つの言葉は最大3人に届く
- 届いた人数上限に達した言葉は消える
- 受け取れる人がいない場合、その言葉は保存しない
- Enterで送信、Shift+Enterで改行
- 複数行入力時は入力欄が広がる
- 表示された言葉は選択、クリック、コピーしにくいUI
- 音声入力はブラウザ対応時のみ
- 自動読み上げはデフォルトOFF
- 表示翻訳はデフォルトON
- 翻訳はブラウザの翻訳APIが使える場合のみ実行し、使えない場合は元の言葉を表示

## 安全フィルタ

サーバー側で、リンク、リンクのようなドメイン、メールアドレス、IPアドレス、ローカルホスト、ファイルパス、実行ファイル名、認証情報、個人識別情報、コマンド、注入攻撃に使われそうな文字列を拒否します。

## 放置停止の確認

標準では30分操作がないと停止します。ローカル確認では `?idle=10` を付けると10秒で停止します。

```text
http://localhost:4173?idle=10
```

## 起動

```bash
npm install
npm run dev
```

クライアントは `http://localhost:5173`、WebSocketサーバーは `http://localhost:4173` で起動します。

## 本番風起動

```bash
npm run build
npm start
```

`npm start` は `dist` のビルド済みファイルを配信します。

## Cloudflare Workers で公開

Cloudflare 無料枠で動かすため、静的ファイルは Workers Static Assets、WebSocket の部屋は Durable Object にまとめています。永続DBは使わず、言葉はメモリ上だけに置きます。

ローカル確認:

```bash
npm run cf:dev
```

デプロイ:

```bash
npx wrangler login
npm run cf:deploy
```

初回デプロイ後、Cloudflare Dashboard の Workers & Pages で `wordbridge` を開き、`wordbridge.studio-orionn.com` を Custom Domain として追加してください。DNS は Cloudflare 管理ドメイン内で自動作成できます。

確認URL:

```text
https://wordbridge.studio-orionn.com/health
```

## 注意

このアプリは、個人情報、機密情報、パスワード、業務秘密、違法または有害な内容を投稿しないよう利用者へ案内します。これはプロダクト上の注意であり、法的助言ではありません。
