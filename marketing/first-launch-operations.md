# 初回公開の引き継ぎ

2026-09-18。対象はReddit・Product Hunt・Show HN・X・個人dev。海外優先。

## ユーザー向け入口

`marketing/START-HERE.cmd` が、専用Chromeで `marketing/first-launch.html` を開く。
手動作業はアカウント登録、本人認証、X Developerアプリの作成と課金設定、未承認APIで代行できないReddit初回送信、HN本人の文章と投稿。

Product Huntには通常1週間のアカウント待機があるが、公式ヘルプにニュースレター購読による早期アクセスが記載されている。購読は本人の任意判断とし、勝手に申し込まない。

## ブラウザでの引き継ぎ

- Chromeは標準実行ファイルを起動。プロファイルは `marketing/accounts.local/`、CDPは `http://127.0.0.1:9430`。通常のユーザープロファイルを読まない。
- 同ポートのリスナーが127.0.0.1であることと、手順ページが表示できることを実機確認済み。
- Playwrightは `marketing/browser.local/node_modules/playwright/index.mjs` にインストール済み。`chromium.connectOverCDP` で接続可能。
- ユーザーが登録完了と伝えたサイトの投稿フォームを調べ、既存原稿・画像を入力する。現時点では認証後フォームのフィールド・セレクタは未検証。憶測で送信ボタンを押すアダプターは作らない。
- ログイン・メール・OAuth・パスワード欄の値、Cookie、セッションストレージを出力しない。必要な認証は本人が入力する。本人認証中のタブをスクリーンショットにしない。
- XのWeb投稿のスクリプト操作はしない。Xの自動投稿は公式APIのみ。OAuth認可画面では本人がAuthorizeする。
- RedditはAPI利用が未承認なので投稿の自動化は未実施。初回は手順ページにある準備済みテキストを本人が送る。送信できない場合は実際の制限に対応する。
- HNのAI生成・編集禁止に従う。投稿文、初回コメント、返信文を生成・翻訳して貼らせない。

## 準備済みデータ

- 英語掲載原稿：`marketing/launch-kit.md`
- Reddit初回原稿：手順ページ内にもコピー用欄あり
- 個人dev：`marketing/kojin-submission.json`（国内公開は後）
- Product Hunt：`marketing/assets/product-hunt-thumbnail.png`、`product-hunt-01.png`、`product-hunt-02.png`
- 英語共有画像：`public/ogp-en.png`。ローカルindex.htmlはこれを参照するが、本番未反映
- X英語告知3本：`marketing/x-posts.json`

## X初回認証

ユーザーはX DeveloperでOAuth 2.0のNative App / Public clientを作る。
Callbackは `http://127.0.0.1:9431/callback`。公開Client IDを `marketing/x-client-id.txt` に保存し、`marketing/CONNECT-X.cmd` を実行する。

`scripts/connect-x.mjs` がS256 PKCE・ランダムstateで認可を開始する。認証成功後、トークンは `marketing/x-auth.local/tokens.json` に保存される。認証だけでは投稿しない。要求スコープは tweet.read / tweet.write / users.read / offline.access。Client Secretは使わない。

OAuthコールバック待機は10分。コードやトークンの値をコンソールに表示しない。実アカウントでの認証はまだ未実施。

## Xの投稿（Codex側）

```powershell
node scripts/publish-x.mjs preview
node scripts/publish-x.mjs publish international-01-introduce
```

`publish` は実投稿を行うため、接続・本人の課金設定と掲載準備が揃ってから実行する。利用者はこの会話でこのアプリの告知を依頼済み。新しい有料契約やクレジット購入を勝手に行わない。

投稿前に公開healthを確認する。トークンは必要に応じて自動更新し、結果は `marketing/x-receipts.local/` に保存する。通信結果が曖昧な場合は記録を残して停止し、自動で送り直さない。Xに投稿済みかを確認してから記録を照合する。記録やpublish.lockを機械的に消して再試行しない。

この実装は永続化されたローカル記録を前提とする。記録を保持しないGitHub Runnerで繰り返し実行してはいけない。予約・常時実行はまだ設定していない。開始日時と認証が揃ってから、トークンと投稿記録を永続化できる方式で構成する。旧Bluesky用のinternational-launch.ymlはXの自動投稿を実行しない。

認証と投稿処理は `node --test scripts/x-launch.test.mjs` の6件で検証済み。成功再実行の重複防止、曖昧な送信結果の再送停止、PKCE、state不一致、認証エラー時の秘密値非出力を含む。実投稿テストは未実施。

## 最新の進行状況

- ユーザー報告：Product Hunt登録済み。ニュースレターの早期アクセスは使わず、1週間待つ方針。登録時刻・投稿権限の解放日時は未確認。
- ユーザー報告：Reddit登録済み、ユーザー名は `studio-orionn`。
- ユーザー報告：Hacker News登録済み、新規アカウントの待機状態（2026-09-20）。解除日時は未確認。待機中として他媒体を進める。
- SNS投稿、Product Hunt掲載、個人dev掲載はまだ行っていない。X認証・個人dev登録完了の報告はまだない。
- 本番サイトのデプロイやGitHubへのpushはしていない。
- 既存の未コミット変更（index.html、wrangler.jsonc、元のOGP）を保持する。

### 2026-09-20 の作業

- 本番 `/health` の正常応答、`/privacy` の最新仕様を確認。
- 「一人だけに配信」「未配信本文の時間削除なし」が本番にも反映済み。
- Reddit・Product Hunt・個人dev・Blueskyの旧告知文を修正。投稿用個別ファイル、launch-kit、初回手順ページ、JSONを同期した。
- Reddit投稿画面を専用Chromeで開いたが `/login/` にリダイレクトされた。ユーザー名 `studio-orionn` は登録済みでも、この専用プロファイルは未ログイン。本人のログイン完了を依頼済み。パスワード入力欄の内容は読んでいない。
- Xの `marketing/x-auth.local/tokens.json` は存在せず、まだAPI投稿できない。
- ログイン後、Redditの投稿条件と必要なフレアを確認する。API未承認のため初回の送信は本人操作とする。現行原稿は `marketing/posts/reddit-sideproject.md`。
- 外部投稿・国内掲載・新規デプロイは未実施。現在のアプリコードには別作業の変更が増えているため触っていない。

## 公式情報

- https://help.producthunt.com/en/articles/481909-how-can-i-get-access-to-post
- https://support.reddithelp.com/hc/en-us/articles/360060420092-How-do-I-sign-up-for-a-Reddit-account
- https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy
- https://news.ycombinator.com/newsguidelines.html
- https://docs.x.com/fundamentals/developer-apps
- https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code
- https://help.x.com/en/rules-and-policies/x-automation
- https://kojin.dev/login

### 2026-09-20 Reddit form prepared

- User confirmed login. Adapted the user-provided short English introduction from posts/show-hn.md for Reddit; the HN source is unchanged.
- Updated posts/reddit-sideproject.md, launch-kit.md and first-launch.html.
- Filled the logged-in r/SideProject text submission form in the dedicated Chrome browser. Verified title and body match the saved copy; Post button enabled after validation, no alert displayed.
- Not submitted or saved as a server-side draft. User final submit is pending; posting eligibility and moderation acceptance remain unverified until submission.

### 2026-09-20 Reddit submitted by user

- Confirmed submitted post by u/studio-orionn in the signed-in community feed, with expected title, body and app URL.
- Permalink: https://www.reddit.com/r/SideProject/comments/1wl7lhn/one_word_from_you_to_one_stranger_somewhere_in/
- Signed-out visibility check encountered a Reddit human-verification challenge; independent public visibility is not confirmed.

- IMPORTANT: Opening the signed-in permalink revealed an explicit Reddit notice that this post was removed by Reddit filters. Submission succeeded but distribution is blocked. The notice gives no specific reason. Do not repost automatically; moderator review is the next option.
