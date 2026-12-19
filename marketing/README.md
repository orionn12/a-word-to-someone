# 海外向け集客の運用

方針: 海外を最優先。日本語での告知は後回し。掲載原稿は [launch-kit.md](launch-kit.md)、Blueskyの投稿内容は [campaign.json](campaign.json)。

掲載先の最新方針は [channel-strategy.md](channel-strategy.md)。Reddit・Product Hunt・Show HN・X・個人devの5サイトを定番候補とし、Blueskyは補助用途。以下は作成済みのBluesky実装の説明であり、集客先の優先順位を示すものではありません。

初回登録の入口は **START-HERE.cmd**。必要な本人作業を [first-launch.html](first-launch.html) にまとめています。X認証補助とAPI投稿も追加済みで、実行・引き継ぎの詳細は [first-launch-operations.md](first-launch-operations.md) を参照してください。Xの実接続・実投稿・予約有効化はまだ行っていません。

## 現在の状態

- 英語の掲載原稿とBluesky API投稿スクリプトを準備済み。
- Product Hunt向け画面画像2枚とサムネイルを `marketing/assets/` に準備済み。
- GitHub Actionsの実行定義を準備済み。まだ予約実行を有効化していない。
- SNS認証情報は未設定。実投稿・Product Hunt掲載・Reddit投稿は未実施。
- `index.html` の共有説明文と画像参照を英語化。`public/ogp-en.png` を追加。これらの本番反映は別途必要。
- 外部の予約投稿サービスや文章生成APIは不要。GitHub Actionsの利用枠・料金はアカウント契約による。

## 認証前にできること

プロジェクト直下で:

```powershell
node --test scripts/launch.test.mjs
node scripts/launch.mjs preview
```

プレビューはネットワーク接続・認証・投稿をしません。日時未設定の場合は例示日を表示し、`dateIsExample: true` が付きます。

掲載用画面画像を再作成する場合は、`npm.cmd install --prefix marketing/browser.local --no-save playwright` で撮影用依存をGit管理対象外の場所に用意し、`npm run dev` を起動したうえで `node marketing/capture-gallery.mjs` を実行します。インストール済みのChromeを使用し、英語表示のローカル画面だけを撮影します。入力例のメッセージは送信しません。

## 初回の認証

Blueskyアカウントを用意し、Settings → Privacy and security → App passwords で投稿用アプリパスワードを発行します。通常のログインパスワードは使いません。ハンドルとアプリパスワードをローカルの `.env.launch.local`、またはGitHub Actions Secretsに登録します。値をチャットへ貼る必要はありません。

ローカル用の雛形: [.env.launch.example](.env.launch.example)。プロジェクト直下の `.env.launch.local` は既存の `.gitignore` で除外されます。

```powershell
node --env-file=.env.launch.local scripts/launch.mjs preview
node --env-file=.env.launch.local scripts/launch.mjs publish
```

`publish` は指定時刻から6時間以内にある投稿だけを最大1件送信します。過去の予約をまとめて投稿しません。`LAUNCH_START_AT` はUTCで `2026-09-19T16:00:00Z` のように指定します。これは例です。実際の公開開始日時に設定してください。

この版の直接API投稿は `bsky.social` にあるアカウント用です。他のPDSにあるBlueskyアカウントは接続先対応が必要です。

## PCを閉じても動かす

`.github/workflows/international-launch.yml` をGitHubの既定ブランチへ反映し、次を登録すると実行できます。

| 種類 | 名前 | 値 |
|---|---|---|
| Actions Secret | `BSKY_IDENTIFIER` | 投稿するアカウントのハンドル |
| Actions Secret | `BSKY_APP_PASSWORD` | そのアカウントのアプリパスワード |
| Actions Variable | `LAUNCH_START_AT` | 実際の開始日時、UTC |
| Actions Variable | `LAUNCH_AUTOMATION_ENABLED` | `true` で予約実行を有効化 |

毎時17分UTCに予定を確認します。GitHub側の混雑により遅れることがあるため、分単位の定刻保証はありません。手動実行では `preview`・`publish`・`health` を選べます。手動の `publish` も日時条件と認証が必要です。

自動投稿を止めるには `LAUNCH_AUTOMATION_ENABLED` を `false` にします。投稿済みの内容は削除しません。

## 重複・失敗の扱い

- 投稿ごとに固定のAT Protocol record keyを使います。同じ設定で再実行しても新しい投稿を増やしません。
- 既存レコードを確認し、作成時にも「既存レコードなし」を条件にします。同時実行でも既存の投稿を上書きしません。
- 通信失敗時は同じIDのまま再実行できます。キャンペーンIDや投稿IDを変えて再試行すると別投稿になるため、変えないでください。
- 本文を変えた投稿が同じIDですでに存在する場合は停止し、勝手に更新しません。
- 公開サイトのhealthが異常なら、新規投稿を停止します。health成功は送受信全体の正常性を保証するものではありません。
- キャンペーンは4本で終了します。繰り返し投稿、DM送信、自動返信、投票は含みません。

## 実行結果

ローカルでは `marketing/results.local/posts.jsonl` に投稿URL・状態・時刻を追記します。`health.jsonl` には公開の接続数などの集計値だけを記録します。このディレクトリはGit管理対象外です。

GitHubでは各実行のArtifactに30日間保存されます。Artifactは監査用で、重複防止にはBluesky上の固定レコードを使います。保存期限後も同じ投稿キーは同じままです。ただしBluesky上で削除した投稿を、その予約枠内に再実行すれば再作成します。

認証トークンやアプリパスワードはログに出しません。アプリパスワードを失効させれば以後の投稿は止まります。

## まだ自動化していない部分

Product Huntの掲載フォーム、Redditの投稿、コメントへの返信、実際の流入元ごとの利用計測。XはAPI投稿処理を追加しましたが、認証と予約実行は未設定です。接続候補としてMetricoolも見つかっていますが、未導入であり利用料金も契約していません。

Blueskyだけで集客が完結するという設計ではありません。作品紹介ページで最初の接点を作り、SNSで継続して告知し、実際の利用状況を見て掲載先を絞ります。
