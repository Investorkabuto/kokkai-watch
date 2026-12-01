# kokkai-watch

国会・法案・省庁発表・予算・新規政策をひとつのタイムラインで追う、一般公開・スマホ向けの Web アプリ。

- 設計書: [docs/DESIGN.md](docs/DESIGN.md)

## 構成

```
packages/core/       一次資料のパーサ(衆議院の議案・審議経過、会議録API、省庁RSS)と共通ロジック
workers/app/         Worker 本体
  src/index.tsx        画面(Hono JSX による SSR)と公開 API
  src/diet.tsx         国会ダッシュボード(/diet: 会期・審議予定・採決結果)
  src/laws.tsx         法律ページ(/laws: e-Gov 法令と改正の年表)
  src/councils.tsx     審議会・会議体の動き(/councils)
  src/stories.tsx      特集ページと誤りの報告
  src/ingest.ts        Muse(AI)向けの投稿 API(/ingest/v1)
  src/backfill.ts      過去の国会(第142回〜)の法案を少しずつ取り込む Durable Object
  src/collector/       Cron Triggers による定期収集(議案・会議録・省庁RSS・会期と採決・法令・審議会・話題検知・一次資料)
migrations/          D1 のマイグレーション(SQL)
```

## ローカルで動かす

必要なもの: Node.js 22、pnpm 10

```bash
pnpm install
```

```bash
pnpm db:migrate:local
```

```bash
cp workers/app/.dev.vars.example workers/app/.dev.vars
```

```bash
pnpm dev
```

別のターミナルから収集ジョブを手動で実行し、データを入れます。

```bash
for job in bills meetings announcements; do curl -s -X POST -H "Authorization: Bearer local-dev-token" localhost:8787/admin/run/$job; echo; done
```

ブラウザで http://localhost:8787 を開きます。

## 特集記事の投稿 API(Muse 向け)

AI(Muse)は `/ingest/v1` の API で、話題の取得 → 一次資料の取得 → 記事の投稿を行います。
すべてのリクエストに `Authorization: Bearer <INGEST_TOKEN>` が必要です。
投稿された記事はサーバー側で自動検証され(`packages/core/src/verify.ts`)、合格したものだけが `/stories/<slug>` で公開されます。

| メソッド・パス | 内容 |
|---|---|
| `GET /ingest/v1/guide` | 執筆ガイド(手順・JSON 形式・ルール・検証項目)。Muse にはまずこれを読ませる |
| `GET /ingest/v1/topics?status=open` | 執筆対象の話題(ニュースから自動検知、または手動登録) |
| `POST /ingest/v1/topics` | 話題を登録(`{"keyword":"不同意性交等罪"}`)し、一次資料を収集 |
| `POST /ingest/v1/topics/:id/collect` | 一次資料を再収集 |
| `GET /ingest/v1/topics/:id/sources` | 記事に使える一次資料(会議録の発言本文、審議経過、省庁発表) |
| `POST /ingest/v1/stories` | 記事を投稿。不合格は 422 と修正点(issues)、合格は 201 と公開 URL |
| `GET /ingest/v1/submissions/:id` | 投稿の検証結果 |

ローカルでは `INGEST_TOKEN=local-ingest-token`(`.dev.vars`)で試せます。

```bash
curl -s -H "Authorization: Bearer local-ingest-token" localhost:8787/ingest/v1/guide
```

テストと型チェック:

```bash
pnpm test && pnpm typecheck
```

## Cloudflare へのデプロイ

Cloudflare の Workers Builds(ダッシュボードから GitHub リポジトリを接続する方式)でデプロイします。
`main` に push されるたびに自動でデプロイされます。

### Workers Builds の設定

Workers & Pages → `kokkai-watch` → Settings → Builds で次のように設定します。

| 項目 | 値 |
|---|---|
| Root directory | 空欄(リポジトリのルート) |
| Build command | 空欄 |
| Deploy command | `pnpm run deploy` |

`pnpm run deploy` は次を順に実行します。

1. Worker(`kokkai-watch`)をデプロイ。D1 データベース `kokkai-watch` がなければ Wrangler が作成する
2. 本番 D1 にマイグレーションを適用

Workers Builds は接続した1つの Worker の名前(`kokkai-watch`)でしかデプロイできないため、
画面・API・定期収集を1つの Worker にまとめています。

D1 の `database_id` は設定ファイルに書かず、Wrangler が `database_name` で検索して接続します。

デプロイ後は Cron Triggers により自動で収集されます(省庁RSS: 毎時、議案: 3時間ごと、会議録: 6時間ごと)。

### 秘密の値(トークン)の設定

Cloudflare のダッシュボードで Workers & Pages → `kokkai-watch` → Settings → Variables and Secrets から、
種類「Secret」で次を登録します(値は推測されにくい長い文字列にします)。

| 名前 | 用途 |
|---|---|
| `INGEST_TOKEN` | Muse(AI)が投稿 API(`/ingest/v1`)を使うためのトークン |
| `ADMIN_TOKEN` | 収集ジョブの手動実行(`/admin/run/{job}`)用。任意 |

### 収集の手動実行(任意)

`ADMIN_TOKEN` を設定すると、Cron を待たずにデータを入れられます。

```bash
curl -X POST -H "Authorization: Bearer <トークン>" https://kokkai-watch.<サブドメイン>.workers.dev/admin/run/bills
```

### 過去の法案の取り込み(バックフィル)

第142回国会(1998年)以降の法案と審議経過(約1.6万件)は、Durable Object(`BackfillRunner`)が
数十秒ごとに少しずつ取り込みます。3時間ごとの cron が止まっていないかを確認し、止まっていれば再開します。
Workers Paid プラン前提で、1日の書き込みは既定で 100万行まで、相手サイトへのアクセスは約1秒に1件です(全件で半日程度)。

| 変数 | 既定 | 内容 |
|---|---|---|
| `BACKFILL_DAILY_ROWS` | 1000000 | 1日(UTC)の書き込み行数の上限 |
| `BACKFILL_ALARM_MS` | 2000 | 次の取り込みまでの間隔(ミリ秒) |
| `BACKFILL_SESSIONS` | — | 取り込む回次を限定する(例: `211,200`) |

e-Gov 法令の改正履歴も、直近に改正された法律から順に1回300件ずつ取り込みます(全件で2日程度。表示された法律はその場で取得)。

### 料金プランについて

2026-12-01 から Workers Paid プランで運用しています(1回の実行あたり外部 fetch・D1 クエリとも 1000 まで)。
無料プラン(どちらも 50 まで)に戻す場合は、次の定数を下げる必要があります。

- `workers/app/src/collector/jobs/laws.ts` の `REVISIONS_PER_RUN`(300 → 35)
- `workers/app/src/collector/jobs/bills.ts` の `MAX_KEIKA_PER_RUN`(100 → 30)
- `workers/app/src/backfill.ts` の `KEIKA_PER_ALARM`(60 → 30)と、環境変数 `BACKFILL_DAILY_ROWS`(40000 程度。D1 無料枠の書き込みは1日10万行でアカウント全体で共有)
