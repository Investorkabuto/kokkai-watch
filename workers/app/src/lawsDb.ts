/** 法律(e-Gov 法令)まわりの D1 クエリ */
import { guessLawTitlesFromBill } from "@kokkai-watch/core";

export interface LawRow {
  id: string;
  title: string;
  title_kana: string | null;
  abbrev: string | null;
  law_num: string;
  law_type: string;
  category: string | null;
  promulgation_date: string | null;
  latest_amendment_date: string | null;
  egov_updated: string | null;
  repealed: number;
  revisions_fetched_at: string | null;
}

export interface LawRevisionRow {
  id: string;
  law_id: string;
  amendment_law_id: string | null;
  amendment_law_title: string | null;
  amendment_law_num: string | null;
  amendment_promulgate_date: string | null;
  amendment_enforcement_date: string | null;
  amendment_type: string | null;
  status: string | null;
}

export interface LinkedBill {
  id: string;
  title: string;
  kind: string;
  session: number;
  number: number;
  status_text: string;
  promulgated_law_num: string | null;
  relation: string;
  /** 衆参の本会議の採決(日付・結果) */
  votes: { house: string; date: string; result: string | null }[];
}

export interface PendingBillRow {
  id: string;
  title: string;
  kind: string;
  session: number;
  number: number;
  status_text: string;
}

export interface RelatedStoryRow {
  slug: string;
  title: string;
  updated_at: string;
}

const LAW_COLUMNS = `id, title, title_kana, abbrev, law_num, law_type, category, promulgation_date,
  latest_amendment_date, egov_updated, repealed, revisions_fetched_at`;

/** 分類の一覧と最近の改正は全件走査になるので、isolate 内で一定時間キャッシュする */
const CACHE_MS = 30 * 60_000;
const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** LIKE のワイルドカードをエスケープ */
function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export async function searchLaws(db: D1Database, q: string, limit = 50): Promise<LawRow[]> {
  const term = q.normalize("NFKC").trim();
  if (!term) return [];
  const like = `%${likeEscape(term)}%`;
  const { results } = await db
    .prepare(
      `SELECT ${LAW_COLUMNS} FROM laws
       WHERE title LIKE ?1 ESCAPE '\\' OR abbrev LIKE ?1 ESCAPE '\\' OR title_kana LIKE ?1 ESCAPE '\\'
       ORDER BY repealed, (title = ?2) DESC, (abbrev LIKE ?3 ESCAPE '\\') DESC, length(title), latest_amendment_date DESC
       LIMIT ?4`,
    )
    .bind(like, term, `${likeEscape(term)}%`, limit)
    .all<LawRow>();
  return results;
}

export async function lawsByCategory(db: D1Database, category: string, limit = 100): Promise<LawRow[]> {
  const { results } = await db
    .prepare(`SELECT ${LAW_COLUMNS} FROM laws WHERE category = ? AND repealed = 0 ORDER BY latest_amendment_date DESC LIMIT ?`)
    .bind(category, limit)
    .all<LawRow>();
  return results;
}

export async function recentlyAmendedLaws(db: D1Database, limit = 20): Promise<LawRow[]> {
  return cached(`recent:${limit}`, async () => {
    const { results } = await db
      .prepare(
        `SELECT ${LAW_COLUMNS} FROM laws WHERE repealed = 0 AND latest_amendment_date IS NOT NULL
         ORDER BY latest_amendment_date DESC LIMIT ?`,
      )
      .bind(limit)
      .all<LawRow>();
    return results;
  });
}

export async function lawCategories(db: D1Database): Promise<{ category: string; n: number }[]> {
  return cached("categories", async () => {
    const { results } = await db
      .prepare("SELECT category, count(*) AS n FROM laws WHERE repealed = 0 AND category IS NOT NULL GROUP BY category ORDER BY n DESC")
      .all<{ category: string; n: number }>();
    return results;
  });
}

export async function getLaw(db: D1Database, id: string): Promise<LawRow | null> {
  return db.prepare(`SELECT ${LAW_COLUMNS} FROM laws WHERE id = ?`).bind(id).first<LawRow>();
}

export async function lawRevisions(db: D1Database, lawId: string): Promise<LawRevisionRow[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM law_revisions WHERE law_id = ?
       ORDER BY amendment_promulgate_date DESC, amendment_enforcement_date DESC`,
    )
    .bind(lawId)
    .all<LawRevisionRow>();
  return results;
}

/** 法律と対応づいた法案と、その本会議での採決(2クエリ) */
export async function linkedBills(db: D1Database, lawId: string): Promise<LinkedBill[]> {
  const { results } = await db
    .prepare(
      `SELECT b.id, b.title, b.kind, b.session, b.number, b.status_text, b.promulgated_law_num, bl.relation
       FROM bill_laws bl JOIN bills b ON b.id = bl.bill_id WHERE bl.law_id = ?`,
    )
    .bind(lawId)
    .all<Omit<LinkedBill, "votes">>();
  if (results.length === 0) return [];
  const { results: events } = await db
    .prepare(
      `SELECT bill_id, house, date, result FROM bill_events
       WHERE stage = 'plenary_decided' AND bill_id IN (SELECT value FROM json_each(?)) ORDER BY date`,
    )
    .bind(JSON.stringify(results.map((r) => r.id)))
    .all<{ bill_id: string; house: string; date: string; result: string | null }>();
  return results.map((b) => ({
    ...b,
    votes: events.filter((e) => e.bill_id === b.id).map(({ house, date, result }) => ({ house, date, result })),
  }));
}

/** 審議中の法案のうち、件名に法令名を含むもの(審議中の法案は少ないので status の索引で絞ってから LIKE) */
export async function pendingBillsMentioning(db: D1Database, title: string): Promise<PendingBillRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, title, kind, session, number, status_text FROM bills
       WHERE status = 'pending' AND instr(title, ?) > 0 ORDER BY session DESC, number LIMIT 20`,
    )
    .bind(title)
    .all<PendingBillRow>();
  return results;
}

/** 公開中の特集のうち、タイトルか話題のキーワードに法令名・略称を含むもの */
export async function storiesMentioning(db: D1Database, names: string[]): Promise<RelatedStoryRow[]> {
  const terms = names.filter((n) => n.length >= 2).slice(0, 5);
  if (terms.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT DISTINCT s.slug, s.title, s.updated_at FROM stories s JOIN topics t ON t.id = s.topic_id
       WHERE s.status = 'published' AND EXISTS (
         SELECT 1 FROM json_each(?) j WHERE instr(s.title, j.value) > 0 OR instr(t.keyword, j.value) > 0 OR instr(j.value, t.keyword) > 0
       )
       ORDER BY s.updated_at DESC LIMIT 5`,
    )
    .bind(JSON.stringify(terms))
    .all<RelatedStoryRow>();
  return results;
}

export interface BillLawLink {
  id: string;
  title: string;
  relation: string | null;
}

/**
 * 法案ページの「関連する法律」。bill_laws の対応があればそれを、なければ法案名から推定した
 * 法律名と一致する法律を候補として返す(最大3件)。
 */
export async function lawsForBill(db: D1Database, billId: string, billTitle: string): Promise<{ links: BillLawLink[]; guessed: boolean }> {
  const { results } = await db
    .prepare(
      `SELECT l.id, l.title, bl.relation FROM bill_laws bl JOIN laws l ON l.id = bl.law_id
       WHERE bl.bill_id = ? ORDER BY l.title LIMIT 20`,
    )
    .bind(billId)
    .all<BillLawLink>();
  if (results.length > 0) return { links: results, guessed: false };
  const titles = guessLawTitlesFromBill(billTitle);
  if (titles.length === 0) return { links: [], guessed: true };
  const { results: guesses } = await db
    .prepare(
      `SELECT id, title, NULL AS relation FROM laws
       WHERE title IN (SELECT value FROM json_each(?)) ORDER BY repealed, latest_amendment_date DESC LIMIT 3`,
    )
    .bind(JSON.stringify(titles))
    .all<BillLawLink>();
  return { links: guesses, guessed: true };
}
