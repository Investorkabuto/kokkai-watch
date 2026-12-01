/**
 * 一次資料の定期収集(Cron Triggers から呼ばれる)
 */
import { collectAnnouncements } from "./jobs/announcements";
import { collectBackfill } from "./jobs/backfill";
import { collectCouncils } from "./jobs/councils";
import { collectDiet } from "./jobs/diet";
import { linkBillsToLaws } from "./jobs/egovlinks";
import { collectLaws } from "./jobs/laws";
import { collectBills } from "./jobs/bills";
import { collectMeetings } from "./jobs/meetings";
import { collectPendingSources, collectSourcesForTopic } from "./jobs/sources";
import { collectTopics } from "./jobs/topics";
import { runJob, type Env, type JobResult } from "./util";

export const JOBS: Record<string, (env: Env, params: URLSearchParams) => Promise<JobResult>> = {
  announcements: (env) => collectAnnouncements(env),
  bills: (env) => collectBills(env),
  meetings: (env, p) => collectMeetings(env, { from: p.get("from") ?? undefined, until: p.get("until") ?? undefined }),
  topics: (env) => collectTopics(env),
  // ?topic=tp_xxx で特定の話題の資料を集め直す。指定がなければ未収集の話題を1件処理する
  sources: async (env, p) => {
    const topic = p.get("topic");
    return topic ? collectSourcesForTopic(env, topic) : collectPendingSources(env);
  },
  laws: (env) => collectLaws(env), // e-Gov 法令・改正履歴(A)
  lawlinks: (env) => linkBillsToLaws(env), // 法案と法令の対応づけ(A)
  backfill: (env) => collectBackfill(env), // 過去の国会の法案(B)
  diet: (env) => collectDiet(env), // 会期・審議予定・採決結果(C)
  councils: (env) => collectCouncils(env), // 審議会の動き(D)
};

/** wrangler.jsonc の crons と対応させる(1つの cron で複数のジョブを順に実行する) */
const CRON_TO_JOBS: Record<string, string[]> = {
  // D1 の1回あたりのクエリ数上限(無料プラン50)を、同じ cron 内のジョブ合計で守ること
  "5 * * * *": ["announcements", "councils", "topics", "sources"],
  "20 */3 * * *": ["bills", "diet", "backfill"],
  "40 */6 * * *": ["meetings", "laws", "lawlinks"],
};

export async function handleScheduled(event: ScheduledController, env: Env): Promise<void> {
  const jobs = CRON_TO_JOBS[event.cron];
  if (!jobs) {
    console.warn(`unknown cron: ${event.cron}`);
    return;
  }
  for (const job of jobs) {
    try {
      await runJob(env, job, () => JOBS[job]!(env, new URLSearchParams()));
    } catch {
      // runJob が失敗を collector_runs に記録済み。次のジョブは続けて実行する
    }
  }
}

/** 手動実行: POST /admin/run/{job}(Authorization: Bearer ADMIN_TOKEN) */
export async function handleManualRun(req: Request, env: Env, job: string): Promise<Response> {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) return new Response("unauthorized", { status: 401 });
  const fn = JOBS[job];
  if (!fn) return new Response("unknown job", { status: 404 });
  try {
    const result = await runJob(env, job, () => fn(env, new URL(req.url).searchParams));
    return Response.json({ ok: true, ...result });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
