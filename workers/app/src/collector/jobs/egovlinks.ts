/**
 * 法案と法令(e-Gov)を対応づける。
 *
 * 公布済みの法案について、公布日の元号年と法律番号から e-Gov と同じ表記の法令番号
 * (例: 令和八年法律第七十九号)を組み立てて bills.promulgated_law_num に保存し、
 * - laws.law_num と一致 → その法律を新規に制定した(enacts)
 * - law_revisions.amendment_law_num と一致 → その法律を改正・廃止した(amends / repeals)
 * として bill_laws に入れる。D1 クエリは runJob の記録を除いて 4。
 */
import { lawNumFor } from "@kokkai-watch/core";
import { writeJsonRows, type Env, type JobResult } from "../util";

export async function linkBillsToLaws(env: Env): Promise<JobResult> {
  // 1) 法令番号が未設定の公布済み法案(クエリ 1)
  const { results } = await env.DB.prepare(
    `SELECT b.id, b.law_number, e.date
     FROM bills b JOIN bill_events e ON e.bill_id = b.id AND e.stage = 'promulgated'
     WHERE b.law_number IS NOT NULL AND b.promulgated_law_num IS NULL`,
  ).all<{ id: string; law_number: string; date: string }>();

  const rows: { id: string; num: string }[] = [];
  const skipped: string[] = [];
  for (const r of results) {
    const n = Number(String(r.law_number).normalize("NFKC").replace(/[^0-9]/g, ""));
    if (!Number.isInteger(n) || n <= 0 || n >= 10000) {
      skipped.push(r.id);
      continue;
    }
    try {
      rows.push({ id: r.id, num: lawNumFor(r.date, n) });
    } catch {
      skipped.push(r.id);
    }
  }
  // 2) 法令番号を保存(クエリ 1)
  await writeJsonRows(
    env.DB,
    `UPDATE bills SET promulgated_law_num = j.value->>'$.num'
     FROM (SELECT value FROM json_each(?1)) AS j
     WHERE bills.id = j.value->>'$.id'`,
    rows,
  );

  // 3) 法令と対応づけ(クエリ 1)
  const linked = await env.DB.prepare(
    `INSERT OR IGNORE INTO bill_laws (bill_id, law_id, relation)
     SELECT b.id, r.law_id,
       CASE r.amendment_type WHEN '8' THEN 'repeals' WHEN '1' THEN 'enacts' ELSE 'amends' END
     FROM bills b JOIN law_revisions r ON r.amendment_law_num = b.promulgated_law_num
     WHERE b.promulgated_law_num IS NOT NULL
     UNION
     SELECT b.id, l.id, 'enacts'
     FROM bills b JOIN laws l ON l.law_num = b.promulgated_law_num
     WHERE b.promulgated_law_num IS NOT NULL`,
  ).run();

  // 4) 集計(クエリ 1)
  const stat = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM bills WHERE promulgated_law_num IS NOT NULL) AS numbered,
            (SELECT count(DISTINCT bill_id) FROM bill_laws) AS linked`,
  ).first<{ numbered: number; linked: number }>();

  const parts = [
    `法令番号を新たに設定 ${rows.length} 件`,
    `対応づけ追加 ${linked.meta.changes ?? 0} 件`,
    `法令番号のある法案 ${stat?.numbered ?? "?"} 件のうち法令と対応 ${stat?.linked ?? "?"} 件`,
  ];
  if (skipped.length) parts.push(`法律番号を解釈できず ${skipped.length} 件(${skipped.slice(0, 3).join(", ")})`);
  return { summary: parts.join("、") };
}
