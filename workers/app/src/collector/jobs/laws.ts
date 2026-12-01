/**
 * e-Gov 法令 API から法律(Act)の一覧と改正履歴を取り込む。
 *
 * - 法令一覧(約2,200件・3ページ)は 20 時間に1回だけ取り直す。e-Gov の更新日時が変わった法令だけ書き込む。
 *   一覧に含まれる「最新の版」も law_revisions に入れるので、直近の改正は改正履歴の取得前でも法案と対応づけられる。
 * - 改正履歴は、未取得または e-Gov 側で更新された法令から、直近に改正された順に1回 REVISIONS_PER_RUN 件ずつ取得する。
 *
 * 無料プランの制約: 外部 fetch は1回 40 以下(一覧 3 + 改正履歴 35)、D1 クエリは runJob の記録を含めて 12 以下。
 */
import { lawListUrl, lawRevisionsUrl, parseLawList, parseLawRevisions, type EgovLaw, type EgovRevision } from "@kokkai-watch/core";
import { fetchJson, nowIso, writeJsonRows, type Env, type JobResult } from "../util";

/** 1回の実行で改正履歴を取得する法令の数 */
// Workers Paid プラン前提。同時接続は CONCURRENCY 件までに抑えて e-Gov に負荷をかけない
export const REVISIONS_PER_RUN = 300;
/** 法令一覧を取り直す間隔 */
const LIST_REFRESH_MS = 20 * 3600_000;
const LIST_PAGE_SIZE = 1000;
const MAX_LIST_PAGES = 4;
const CONCURRENCY = 4;

/** 同時実行数を制限して map する(結果は Promise.allSettled と同じ形) */
async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i]!) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function collectLaws(env: Env): Promise<JobResult> {
  const now = nowIso();
  const parts: string[] = [];

  // 1) 一覧を取り直すか判定(クエリ 1)
  const stat = await env.DB.prepare("SELECT count(*) AS n, max(fetched_at) AS last FROM laws").first<{ n: number; last: string | null }>();
  const needList = !stat?.last || Date.now() - Date.parse(stat.last) > LIST_REFRESH_MS;

  if (needList) {
    const laws: EgovLaw[] = [];
    const latest: EgovRevision[] = [];
    let offset: number | null = 0;
    let total = 0;
    for (let i = 0; i < MAX_LIST_PAGES && offset !== null; i++) {
      const page = parseLawList(await fetchJson(lawListUrl({ lawType: "Act", limit: LIST_PAGE_SIZE, offset })));
      laws.push(...page.laws);
      latest.push(...page.latestRevisions);
      total = page.total;
      offset = page.nextOffset;
    }
    // 変更のあった法令だけ書く(クエリ 1 + 書き込み 1〜2)
    const { results } = await env.DB.prepare("SELECT id, egov_updated FROM laws").all<{ id: string; egov_updated: string | null }>();
    const known = new Map(results.map((r) => [r.id, r.egov_updated]));
    const changed = laws.filter((l) => !known.has(l.id) || known.get(l.id) !== l.egovUpdated);
    const changedIds = new Set(changed.map((l) => l.id));
    await writeJsonRows(
      env.DB,
      `INSERT INTO laws (id, title, title_kana, abbrev, law_num, law_type, category, promulgation_date,
         latest_amendment_date, egov_updated, repealed, fetched_at)
       SELECT value->>'$.id', value->>'$.title', value->>'$.titleKana', value->>'$.abbrev', value->>'$.lawNum',
         value->>'$.lawType', value->>'$.category', value->>'$.promulgationDate', value->>'$.latestAmendmentDate',
         value->>'$.egovUpdated', value->>'$.repealed', ?2
       FROM json_each(?1) WHERE true
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, title_kana = excluded.title_kana, abbrev = excluded.abbrev,
         law_num = excluded.law_num, law_type = excluded.law_type, category = excluded.category,
         promulgation_date = excluded.promulgation_date, latest_amendment_date = excluded.latest_amendment_date,
         egov_updated = excluded.egov_updated, repealed = excluded.repealed, fetched_at = excluded.fetched_at`,
      changed.map((l) => ({ ...l, repealed: l.repealed ? 1 : 0 })),
      [now],
    );
    // 一覧取得の時刻だけ全件に反映(次の判定用。変更のない法令の fetched_at も進める。クエリ 1)
    await env.DB.prepare("UPDATE laws SET fetched_at = ? WHERE fetched_at < ?").bind(now, now).run();
    // 変更のあった法令の最新の版(書き込み 1)
    await upsertRevisions(env, latest.filter((r) => changedIds.has(r.lawId)));
    parts.push(`一覧 ${laws.length}/${total} 件(更新 ${changed.length})`);
  }

  // 2) 改正履歴の取得対象(クエリ 1)
  const fetchCount = needList ? REVISIONS_PER_RUN : REVISIONS_PER_RUN + 3;
  const { results: targets } = await env.DB.prepare(
    `SELECT id FROM laws
     WHERE revisions_fetched_at IS NULL OR (egov_updated IS NOT NULL AND revisions_fetched_at < egov_updated)
     ORDER BY latest_amendment_date DESC LIMIT ?`,
  )
    .bind(fetchCount)
    .all<{ id: string }>();

  // 相手のサーバーに負荷をかけないよう、同時接続は CONCURRENCY 件まで
  const settled = await mapLimited(targets, CONCURRENCY, async (t) => parseLawRevisions(await fetchJson(lawRevisionsUrl(t.id))));
  const revisions: EgovRevision[] = [];
  const done: string[] = [];
  const errors: string[] = [];
  for (const [i, r] of settled.entries()) {
    if (r.status === "fulfilled") {
      revisions.push(...r.value.revisions);
      done.push(targets[i]!.id);
    } else {
      errors.push(`${targets[i]!.id}: ${r.reason instanceof Error ? r.reason.message : r.reason}`);
    }
  }
  // 書き込み 1〜2 + 1
  await upsertRevisions(env, revisions);
  await env.DB.prepare(
    "UPDATE laws SET revisions_fetched_at = ?1 WHERE id IN (SELECT value FROM json_each(?2))",
  )
    .bind(now, JSON.stringify(done))
    .run();

  // 残り件数(クエリ 1。一覧を取り直した回はクエリ数を抑えるため省略)
  const rest = needList
    ? null
    : await env.DB.prepare(
        "SELECT count(*) AS n FROM laws WHERE revisions_fetched_at IS NULL OR (egov_updated IS NOT NULL AND revisions_fetched_at < egov_updated)",
      ).first<{ n: number }>();
  parts.push(`改正履歴 ${done.length}/${targets.length} 件(版 ${revisions.length})${rest ? `、未取得 ${rest.n} 件` : ""}`);
  if (errors.length) parts.push(`エラー ${errors.length}: ${errors.slice(0, 3).join(" / ")}`);
  return { summary: parts.join("、") };
}

/** law_revisions に版を書き込む(1〜2文) */
export async function upsertRevisions(env: Env, revisions: EgovRevision[]): Promise<void> {
  await writeJsonRows(
    env.DB,
    `INSERT INTO law_revisions (id, law_id, amendment_law_id, amendment_law_title, amendment_law_num,
       amendment_promulgate_date, amendment_enforcement_date, amendment_type, status)
     SELECT value->>'$.id', value->>'$.lawId', value->>'$.amendmentLawId', value->>'$.amendmentLawTitle',
       value->>'$.amendmentLawNum', value->>'$.promulgateDate', value->>'$.enforcementDate',
       value->>'$.amendmentType', value->>'$.status'
     FROM json_each(?1) WHERE value->>'$.lawId' IN (SELECT id FROM laws)
     ON CONFLICT(id) DO UPDATE SET amendment_law_id = excluded.amendment_law_id,
       amendment_law_title = excluded.amendment_law_title, amendment_law_num = excluded.amendment_law_num,
       amendment_promulgate_date = excluded.amendment_promulgate_date,
       amendment_enforcement_date = excluded.amendment_enforcement_date,
       amendment_type = excluded.amendment_type, status = excluded.status`,
    revisions,
  );
}
