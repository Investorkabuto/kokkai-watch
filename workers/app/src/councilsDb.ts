/** 審議会・会議体ページ用の D1 クエリ */
import { councilIdFor, extractLawTerms } from "@kokkai-watch/core";

export interface CouncilRow {
  id: string;
  name: string;
  path: string;
  parent_id: string | null;
  depth: number;
  ministry: string | null;
  important: number;
  url: string | null;
  event_count: number;
  last_activity_date: string | null;
  last_event_kind: string | null;
}

export interface CouncilEventRow {
  id: string;
  council_id: string;
  council_name: string;
  council_path: string;
  ministry: string | null;
  source: string;
  kind: string;
  session_no: number | null;
  held_on: string | null;
  date: string;
  title: string;
  url: string;
  agenda: string | null;
}

const COUNCIL_COLUMNS =
  "id, name, path, parent_id, depth, ministry, important, url, event_count, last_activity_date, last_event_kind";

const EVENT_COLUMNS = `e.id, e.council_id, c.name AS council_name, c.path AS council_path, c.ministry, e.source, e.kind,
  e.session_no, e.held_on, e.date, e.title, e.url, e.agenda`;

/** 重要な最上位の会議体(最近動いた順) */
export async function listImportantCouncils(db: D1Database): Promise<CouncilRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COUNCIL_COLUMNS} FROM councils WHERE important = 1 AND depth = 0
       ORDER BY last_activity_date DESC LIMIT 40`,
    )
    .all<CouncilRow>();
  return results;
}

/** 最近の動き(省庁で絞り込み可。milestones = true で答申・報告書・中間とりまとめのみ) */
export async function listRecentCouncilEvents(
  db: D1Database,
  opts: { limit?: number; ministry?: string; milestones?: boolean } = {},
): Promise<CouncilEventRow[]> {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (opts.milestones) where.push("e.kind IN ('toshin', 'report', 'interim')");
  if (opts.ministry) {
    where.push("c.ministry = ?");
    binds.push(opts.ministry);
  }
  const { results } = await db
    .prepare(
      `SELECT ${EVENT_COLUMNS} FROM council_events e JOIN councils c ON c.id = e.council_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY e.date DESC, e.created_at DESC LIMIT ?`,
    )
    .bind(...binds, opts.limit ?? 30)
    .all<CouncilEventRow>();
  return results;
}

/** 会議体のある省庁の一覧(絞り込みタブ用) */
export async function listCouncilMinistries(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT ministry, count(*) AS n FROM councils WHERE ministry IS NOT NULL GROUP BY ministry ORDER BY n DESC")
    .all<{ ministry: string }>();
  return results.map((r) => r.ministry);
}

export interface CouncilDetail {
  council: CouncilRow;
  ancestors: CouncilRow[];
  children: CouncilRow[];
  events: CouncilEventRow[];
}

/** 会議体の詳細(自身と子孫の動き、親子の会議体) */
export async function getCouncilDetail(db: D1Database, id: string): Promise<CouncilDetail | null> {
  const council = await db.prepare(`SELECT ${COUNCIL_COLUMNS} FROM councils WHERE id = ?`).bind(id).first<CouncilRow>();
  if (!council) return null;

  const parts = council.path.split(" ");
  const ancestorIds = await Promise.all(parts.slice(0, -1).map((_, i) => councilIdFor(parts.slice(0, i + 1))));
  const likePrefix = council.path.replace(/[\\%_]/g, (c) => `\\${c}`) + " %";

  const [ancestors, children, events] = await Promise.all([
    ancestorIds.length
      ? db
          .prepare(`SELECT ${COUNCIL_COLUMNS} FROM councils WHERE id IN (SELECT value FROM json_each(?)) ORDER BY depth`)
          .bind(JSON.stringify(ancestorIds))
          .all<CouncilRow>()
          .then((r) => r.results)
      : Promise.resolve([] as CouncilRow[]),
    db
      .prepare(`SELECT ${COUNCIL_COLUMNS} FROM councils WHERE parent_id = ? ORDER BY last_activity_date DESC LIMIT 50`)
      .bind(id)
      .all<CouncilRow>()
      .then((r) => r.results),
    db
      .prepare(
        `SELECT ${EVENT_COLUMNS} FROM council_events e JOIN councils c ON c.id = e.council_id
         WHERE c.path = ?1 OR c.path LIKE ?2 ESCAPE '\\'
         ORDER BY e.date DESC, e.session_no DESC, e.created_at DESC LIMIT 100`,
      )
      .bind(council.path, likePrefix)
      .all<CouncilEventRow>()
      .then((r) => r.results),
  ]);
  return { council, ancestors, children, events };
}

/** 会議体名から検索語を作る(「介護保険部会」→「介護保険」) */
const NAME_SUFFIX_RE =
  /(?:諮問会議|推進会議|実現会議|有識者会議|検討会議|審議会|調査会|分科会|小委員会|専門委員会|委員会|部会|検討会|懇談会|研究会|協議会|会議|作業班|ワーキング・?グループ|タスクフォース)$/u;
const GENERIC_STEMS = new Set(["総会", "総括", "基本", "評価", "企画", "総合", "運営", "合同", "専門"]);

export function relatedSearchTerms(detail: CouncilDetail): string[] {
  const terms = new Set<string>();
  for (const e of detail.events) {
    for (const t of extractLawTerms(`${e.title} ${e.agenda ?? ""}`)) terms.add(t);
  }
  const names = [detail.council.name, ...detail.children.map((c) => c.name)];
  for (const n of names) {
    const stem = n.normalize("NFKC").replace(NAME_SUFFIX_RE, "").replace(/\(.*?\)/g, "");
    if (stem.length >= 3 && stem.length <= 8 && !/に関する|の在り方|等$/.test(stem) && !GENERIC_STEMS.has(stem)) {
      terms.add(stem);
    }
  }
  return [...terms].slice(0, 6);
}

export interface RelatedBill {
  id: string;
  title: string;
  status_text: string;
  status: string;
  session: number;
}
export interface RelatedLaw {
  id: string;
  title: string;
}

/** 関連しそうな法案・法律(件名に検索語を含むもの)。laws テーブルがない環境でも落ちない */
export async function findRelatedBillsAndLaws(
  db: D1Database,
  terms: string[],
): Promise<{ bills: RelatedBill[]; laws: RelatedLaw[] }> {
  if (terms.length === 0) return { bills: [], laws: [] };
  const like = terms.map(() => "title LIKE ?").join(" OR ");
  const binds = terms.map((t) => `%${t.replace(/法$/, "")}%`);
  const [bills, laws] = await Promise.all([
    db
      .prepare(`SELECT id, title, status_text, status, session FROM bills WHERE ${like} ORDER BY session DESC, number DESC LIMIT 8`)
      .bind(...binds)
      .all<RelatedBill>()
      .then((r) => r.results)
      .catch(() => [] as RelatedBill[]),
    db
      .prepare(`SELECT id, title FROM laws WHERE ${like} ORDER BY length(title) LIMIT 8`)
      .bind(...binds)
      .all<RelatedLaw>()
      .then((r) => r.results)
      .catch(() => [] as RelatedLaw[]),
  ]);
  return { bills, laws };
}
