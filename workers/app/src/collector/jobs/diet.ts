/**
 * いまの国会の動きを収集する(3時間ごと)。
 * - 会期(衆議院「国会会期一覧」)
 * - 衆議院 本会議の日程・議事日程(議題)・議事経過(可否)
 * - 衆議院 今日と明日の本会議・委員会の開会情報
 * - 参議院 本会議投票結果(会派別の賛否)
 *
 * 1回あたり外部 fetch は最大15、D1 のクエリは runJob の2回を含めて最大8。
 */
import {
  cleanItemTitle,
  parseDailyMeetings,
  parseDietSessions,
  parsePlenaryAgenda,
  parsePlenaryDays,
  parsePlenaryResults,
  parseSangiinVote,
  parseSangiinVoteIndex,
  sangiinVoteIndexUrl,
  SHUGIIN_HONKAI_URL,
  SHUGIIN_KAIKI_URL,
  shugiinDailyUrl,
  toJstDate,
  voteResultLabel,
  type PlenaryDay,
} from "@kokkai-watch/core";
import { fetchText, nowIso, sleep, writeJsonRows, type Env, type JobResult } from "../util";

/** 1回の実行で取得する議事日程・議事経過・投票結果の上限 */
const MAX_NITTEI = 2;
const MAX_KEIKA = 3;
const MAX_SANGIIN_VOTES = 5;

interface ScheduleRow {
  id: string;
  date: string;
  house: string;
  name: string;
  start_time: string | null;
  place: string | null;
  agenda_json: string | null;
  url: string | null;
}

interface VoteRow {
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

const scheduleId = (house: string, date: string, name: string) => `${house}|${date}|${name}`;

let fetchCount = 0;

/** 失敗しても他の取得は続ける */
async function tryFetch(url: string, errors: string[]): Promise<string | null> {
  fetchCount++;
  try {
    return await fetchText(url);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // 日別の開会情報は、まだ公開されていない日は 404 になる
    if (!/HTTP 404/.test(msg)) errors.push(msg);
    return null;
  }
}

export async function collectDiet(env: Env): Promise<JobResult> {
  const errors: string[] = [];
  fetchCount = 1; // 会期一覧の分
  const now = nowIso();
  const today = toJstDate(new Date());
  const tomorrow = toJstDate(new Date(Date.now() + 86400_000));

  // 1. 会期
  const sessions = parseDietSessions(await fetchText(SHUGIIN_KAIKI_URL));
  const current = sessions[0];
  if (!current) throw new Error("会期一覧を読み取れませんでした(ページ構造が変わった可能性があります)");

  // 2. 保存済みの状態(衆議院の本会議の行と、参議院の投票結果の ID)
  const known = await env.DB.prepare(
    `SELECT id, url, agenda_json FROM diet_schedule WHERE house = '衆議院' AND name = '本会議' AND date >= ?1
     UNION ALL SELECT id, url, NULL FROM diet_votes WHERE house = '参議院' AND session = ?2`,
  )
    .bind(current.convenedOn, current.session)
    .all<{ id: string; url: string | null; agenda_json: string | null }>();
  const knownPlenary = new Map<string, { url: string | null; agenda: string | null }>();
  const knownSangiin = new Set<string>();
  for (const r of known.results) {
    if (r.id.startsWith("衆議院|")) knownPlenary.set(r.id, { url: r.url, agenda: r.agenda_json });
    else knownSangiin.add(r.id);
  }

  // 3. 衆議院 本会議の一覧
  const scheduleRows = new Map<string, ScheduleRow>();
  const putSchedule = (row: ScheduleRow) => {
    const prev = scheduleRows.get(row.id);
    scheduleRows.set(row.id, prev ? { ...prev, ...Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)) } : row);
  };
  const agendaTitles = new Map<string, string[]>(); // schedule id → 議題
  const voteRows: VoteRow[] = [];

  let plenaryDays: PlenaryDay[] = [];
  const honkaiHtml = await tryFetch(SHUGIIN_HONKAI_URL, errors);
  if (honkaiHtml) plenaryDays = parsePlenaryDays(honkaiHtml, current.session);
  for (const d of plenaryDays) {
    putSchedule({
      id: scheduleId("衆議院", d.date, "本会議"),
      date: d.date,
      house: "衆議院",
      name: "本会議",
      start_time: d.time,
      place: null,
      agenda_json: null,
      // 議事経過の URL は、実際に取り込んだときだけ入れる(取り込み済みの目印にする)
      url: d.nitteiUrl,
    });
  }

  // 3a. これからの本会議の議事日程
  const upcoming = plenaryDays.filter((d) => d.date >= today && d.nitteiUrl).slice(-MAX_NITTEI);
  for (const d of upcoming) {
    const html = await tryFetch(d.nitteiUrl!, errors);
    if (html) agendaTitles.set(scheduleId("衆議院", d.date, "本会議"), parsePlenaryAgenda(html).items);
    await sleep(300);
  }

  // 3b. 開かれた本会議の議事経過(まだ取り込んでいない日を新しい順に)
  const pendingKeika = plenaryDays
    .filter((d) => d.keikaUrl && knownPlenary.get(scheduleId("衆議院", d.date, "本会議"))?.url !== d.keikaUrl)
    .slice(0, MAX_KEIKA);
  for (const d of pendingKeika) {
    const html = await tryFetch(d.keikaUrl!, errors);
    if (!html) continue;
    const r = parsePlenaryResults(html);
    const id = scheduleId("衆議院", d.date, "本会議");
    agendaTitles.set(id, r.items.map((i) => i.title));
    const row = scheduleRows.get(id);
    if (row) row.url = d.keikaUrl;
    for (const item of r.items) {
      voteRows.push({
        id: `shu|${d.date}|${item.title}`,
        house: "衆議院",
        session: current.session,
        date: d.date,
        title: item.title,
        item_title: item.title,
        bill_id: null,
        result: item.result,
        unanimous: item.unanimous ? 1 : 0,
        yes: null,
        no: null,
        groups_json: null,
        url: d.keikaUrl!,
      });
    }
    await sleep(300);
  }

  // 4. 衆議院 今日と明日の開会情報
  for (const date of [today, tomorrow]) {
    const html = await tryFetch(shugiinDailyUrl(date), errors);
    if (!html) continue;
    const day = parseDailyMeetings(html);
    for (const m of day.meetings) {
      putSchedule({
        id: scheduleId("衆議院", date, m.name),
        date,
        house: "衆議院",
        name: m.name,
        start_time: m.time,
        place: m.place,
        agenda_json: null,
        // 本会議の行の URL(議事日程・議事経過)は上書きしない
        url: m.name === "本会議" ? null : shugiinDailyUrl(date),
      });
    }
    await sleep(300);
  }

  // 5. 参議院 本会議投票結果(まだ取り込んでいないものを新しい順に)
  const indexUrl = sangiinVoteIndexUrl(current.session);
  const indexHtml = await tryFetch(indexUrl, errors);
  const voteEntries = indexHtml ? parseSangiinVoteIndex(indexHtml, indexUrl) : [];
  const newVotes = voteEntries.filter((v) => !knownSangiin.has(sangiinVoteId(v.url))).slice(0, MAX_SANGIIN_VOTES);
  for (const entry of newVotes) {
    const html = await tryFetch(entry.url, errors);
    if (!html) continue;
    const v = parseSangiinVote(html);
    const title = v.title || entry.title;
    voteRows.push({
      id: sangiinVoteId(entry.url),
      house: "参議院",
      session: current.session,
      date: v.date ?? entry.date,
      title,
      item_title: cleanItemTitle(title),
      bill_id: null,
      result: voteResultLabel(title, v.yes, v.no),
      unanimous: v.no === 0 && v.yes > 0 ? 1 : 0,
      yes: v.yes,
      no: v.no,
      groups_json: JSON.stringify(v.groups),
      url: entry.url,
    });
    await sleep(300);
  }

  // 6. 議題・採決の件名を法案に対応づける(同じ件名なら、今国会以前で最も新しい回次の法案)
  //   件名は NFKC で正規化済み。衆議院の議案一覧の件名は全角英数字(例: 「Ｂ型」)のことがあるので、両方の表記で探す
  const titles = [...new Set([...voteRows.map((v) => v.item_title), ...[...agendaTitles.values()].flat()])];
  const billByTitle = new Map<string, string>();
  if (titles.length) {
    const variants = [...new Set(titles.flatMap((t) => [t, toFullWidthAlnum(t)]))];
    const { results } = await env.DB.prepare(
      `SELECT id, title, session FROM bills WHERE title IN (SELECT value FROM json_each(?1)) AND session <= ?2
       ORDER BY session DESC`,
    )
      .bind(JSON.stringify(variants), current.session)
      .all<{ id: string; title: string; session: number }>();
    for (const r of results) {
      const key = r.title.normalize("NFKC");
      if (!billByTitle.has(key)) billByTitle.set(key, r.id);
    }
  }
  for (const v of voteRows) v.bill_id = billByTitle.get(v.item_title) ?? null;
  for (const [id, items] of agendaTitles) {
    const row = scheduleRows.get(id);
    if (row) row.agenda_json = JSON.stringify(items.map((title) => ({ title, bill_id: billByTitle.get(title) ?? null })));
  }

  // 7. 書き込み
  await writeJsonRows(
    env.DB,
    `INSERT INTO diet_sessions (session, kind, convened_on, planned_end_on, ended_on, total_days, extended_days, dissolved, fetched_at)
     SELECT value->>'$.session', value->>'$.kind', value->>'$.convenedOn', value->>'$.plannedEndOn', value->>'$.endedOn',
            value->>'$.totalDays', value->>'$.extendedDays', value->>'$.dissolved', ?2
     FROM json_each(?1) WHERE true
     ON CONFLICT(session) DO UPDATE SET kind = excluded.kind, convened_on = excluded.convened_on,
       planned_end_on = excluded.planned_end_on, ended_on = excluded.ended_on, total_days = excluded.total_days,
       extended_days = excluded.extended_days, dissolved = excluded.dissolved, fetched_at = excluded.fetched_at`,
    // 直近の数回分だけ保存すれば足りる
    sessions.slice(0, 5).map((s) => ({ ...s, dissolved: s.dissolved ? 1 : 0 })),
    [now],
  );
  await writeJsonRows(
    env.DB,
    `INSERT INTO diet_schedule (id, date, house, name, start_time, place, agenda_json, url, fetched_at)
     SELECT value->>'$.id', value->>'$.date', value->>'$.house', value->>'$.name', value->>'$.start_time',
            value->>'$.place', value->>'$.agenda_json', value->>'$.url', ?2
     FROM json_each(?1) WHERE true
     ON CONFLICT(id) DO UPDATE SET
       start_time = COALESCE(excluded.start_time, diet_schedule.start_time),
       place = COALESCE(excluded.place, diet_schedule.place),
       agenda_json = COALESCE(excluded.agenda_json, diet_schedule.agenda_json),
       url = CASE WHEN diet_schedule.url LIKE '%/keika%' THEN diet_schedule.url ELSE COALESCE(excluded.url, diet_schedule.url) END,
       fetched_at = excluded.fetched_at`,
    [...scheduleRows.values()],
    [now],
  );
  await writeJsonRows(
    env.DB,
    `INSERT INTO diet_votes (id, house, session, date, title, item_title, bill_id, result, unanimous, yes, no, groups_json, url, fetched_at)
     SELECT value->>'$.id', value->>'$.house', value->>'$.session', value->>'$.date', value->>'$.title',
            value->>'$.item_title', value->>'$.bill_id', value->>'$.result', value->>'$.unanimous',
            value->>'$.yes', value->>'$.no', value->>'$.groups_json', value->>'$.url', ?2
     FROM json_each(?1) WHERE true
     ON CONFLICT(id) DO UPDATE SET bill_id = excluded.bill_id, result = excluded.result, unanimous = excluded.unanimous,
       yes = excluded.yes, no = excluded.no, groups_json = excluded.groups_json, fetched_at = excluded.fetched_at`,
    voteRows,
    [now],
  );

  const summary =
    `第${current.session}回(${current.kind}、会期末 ${current.plannedEndOn})、` +
    `予定 ${scheduleRows.size} 件、採決 ${voteRows.length} 件(議事日程 ${upcoming.length}・議事経過 ${pendingKeika.length}・参議院 ${newVotes.length}/${voteEntries.length})、取得 ${fetchCount} 回`;
  return { summary: errors.length ? `${summary}、エラー ${errors.length}: ${errors.slice(0, 3).join(" / ")}` : summary };
}

/** 半角英数字を全角にする(NFKC の逆。衆議院の件名の表記に合わせる) */
function toFullWidthAlnum(s: string): string {
  return s.replace(/[A-Za-z0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
}

/** 参議院の投票結果ページの URL → ID(例: 222-1125-v001) */
function sangiinVoteId(url: string): string {
  return url.split("/").pop()!.replace(/\.htm$/, "");
}
