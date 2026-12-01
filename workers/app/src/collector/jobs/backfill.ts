/**
 * 過去の国会の法案の取り込み(Durable Object BackfillRunner)を起こし、進捗を返す。
 * 3時間ごとの cron から呼ばれる。取り込み自体は DO の alarm で少しずつ進む(src/backfill.ts)。
 * D1 クエリ: DO 内で最大1(今国会の回次)。このジョブ自体は D1 を使わない。
 */
import type { Env, JobResult } from "../util";

export async function collectBackfill(env: Env): Promise<JobResult> {
  if (!env.BACKFILL) return { summary: "BACKFILL(Durable Object)が設定されていません" };
  const p = await env.BACKFILL.getByName("shugiin-bills").kick();
  const where = p.current ? `第${p.current}回の審議経過を取得中(残り${p.queue}件)。` : p.nextSession ? `次は第${p.nextSession}回。` : "";
  return {
    summary:
      `過去の法案の取り込み: ${p.status}。${where}残りの回次 ${p.sessionsLeft}、` +
      `累計 一覧${p.totals.pages}ページ・審議経過${p.totals.keika}件・経過${p.totals.events}件・書き込み${p.totals.rowsWritten}行、` +
      `本日の書き込み ${p.rowsToday}/${p.dailyLimit} 行` +
      (p.lastError ? `。直近のエラー: ${p.lastError}` : ""),
  };
}
