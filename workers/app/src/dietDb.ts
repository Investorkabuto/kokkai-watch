/** 国会ダッシュボード(/diet)とホームの「今週の国会」用のクエリ */

export interface DietSessionRow {
  session: number;
  kind: string;
  convened_on: string;
  planned_end_on: string;
  ended_on: string | null;
  total_days: number;
  extended_days: number;
  dissolved: number;
}

export interface ScheduleRow {
  id: string;
  date: string;
  house: string;
  name: string;
  start_time: string | null;
  place: string | null;
  agenda_json: string | null;
  url: string | null;
}

export interface AgendaItem {
  title: string;
  bill_id: string | null;
}

export interface VoteRow {
  id: string;
  house: string;
  session: number;
  date: string;
  title: string;
  item_title: string;
  bill_id: string | null;
  result: string | null;
  unanimous: number;
  yes: number | null;
  no: number | null;
  groups_json: string | null;
  url: string;
}

export interface VoteGroup {
  name: string;
  members: number;
  yes: number;
  no: number;
}

/** 最新の国会の会期(会期一覧の最新回次) */
export async function latestSession(db: D1Database): Promise<DietSessionRow | null> {
  return db.prepare("SELECT * FROM diet_sessions ORDER BY session DESC LIMIT 1").first<DietSessionRow>();
}

/** 期間内の開会予定(本会議を先に) */
export async function scheduleBetween(db: D1Database, from: string, to: string, limit = 60): Promise<ScheduleRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, date, house, name, start_time, place, agenda_json, url FROM diet_schedule
       WHERE date >= ?1 AND date <= ?2
       ORDER BY date, house, CASE WHEN name = '本会議' THEN 0 ELSE 1 END, name LIMIT ?3`,
    )
    .bind(from, to, limit)
    .all<ScheduleRow>();
  return results;
}

/** 直近の採決結果 */
export async function recentVotes(db: D1Database, limit = 10): Promise<VoteRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, house, session, date, title, item_title, bill_id, result, unanimous, yes, no, groups_json, url
       FROM diet_votes ORDER BY date DESC, house, id LIMIT ?`,
    )
    .bind(limit)
    .all<VoteRow>();
  return results;
}

/** 今国会の議案一覧に載っている法案の、状態ごとの件数 */
export async function billStatusCounts(db: D1Database): Promise<Record<string, number>> {
  const { results } = await db
    .prepare(
      `SELECT status, count(*) AS n FROM bills
       WHERE list_session = (SELECT max(list_session) FROM bills) GROUP BY status`,
    )
    .all<{ status: string; n: number }>();
  return Object.fromEntries(results.map((r) => [r.status, r.n]));
}

export function parseAgenda(row: Pick<ScheduleRow, "agenda_json">): AgendaItem[] {
  if (!row.agenda_json) return [];
  try {
    return JSON.parse(row.agenda_json) as AgendaItem[];
  } catch {
    return [];
  }
}

export function parseGroups(row: Pick<VoteRow, "groups_json">): VoteGroup[] {
  if (!row.groups_json) return [];
  try {
    return JSON.parse(row.groups_json) as VoteGroup[];
  } catch {
    return [];
  }
}

/** 会期の状態 */
export type SessionState =
  | { kind: "open"; daysLeft: number; dayNumber: number }
  | { kind: "closed"; closedOn: string }
  | { kind: "upcoming"; daysUntil: number };

export function sessionState(s: DietSessionRow, today: string): SessionState {
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86400_000;
  if (today < s.convened_on) return { kind: "upcoming", daysUntil: day(s.convened_on) - day(today) };
  if (s.ended_on || today > s.planned_end_on) return { kind: "closed", closedOn: s.ended_on ?? s.planned_end_on };
  return { kind: "open", daysLeft: day(s.planned_end_on) - day(today), dayNumber: day(today) - day(s.convened_on) + 1 };
}
