/**
 * 審議会・会議体の動きを集める(毎時、announcements の直後に実行)。
 * 1. 前回以降に新しく保存された省庁発表だけを読み、タイトルから会議体の動きを抽出する
 * 2. RSS に出てこない重要会議体(法制審議会・経済財政諮問会議・税制調査会)の開催一覧ページを、毎回1つずつ順番に見る
 * D1 のクエリは1回あたり6以下、外部 fetch は6以下。
 */
import {
  councilIdFor,
  EXTERNAL_COUNCIL_SOURCES,
  extractCouncil,
  isImportantCouncil,
  parseKeizaiShimon,
  parseMojCouncilIndex,
  parseMojCouncilPage,
  parseZeicho,
  type CouncilEventKind,
  type ExternalCouncilEvent,
} from "@kokkai-watch/core";
import { fetchText, nowIso, sha1Hex, sleep, writeJsonRows, type Env, type JobResult } from "../util";

/** 1回で分類する発表の上限 */
const MAX_ANNOUNCEMENTS = 1000;
/** 法制審議会で1回に見る総会・部会ページの上限(一覧ページと合わせて fetch 6 以下) */
const MAX_MOJ_PAGES = 5;

interface CouncilRow {
  id: string;
  name: string;
  path: string;
  parentId: string | null;
  depth: number;
  ministry: string | null;
  important: number;
  url: string | null;
  date: string;
}

interface EventRow {
  id: string;
  councilId: string;
  announcementId: string | null;
  source: string;
  kind: CouncilEventKind;
  sessionNo: number | null;
  heldOn: string | null;
  date: string;
  title: string;
  url: string;
  agenda: string | null;
}

interface Mention {
  path: string[];
  ministry: string | null;
  councilUrl: string | null;
  event: Omit<EventRow, "id" | "councilId">;
}

/** RSS に出てこない重要会議体の開催一覧を取得する(fetch 6 以下) */
async function fetchExternal(sourceIndex: number): Promise<{ source: string; mentions: Mention[]; errors: string[] }> {
  const src = EXTERNAL_COUNCIL_SOURCES[sourceIndex % EXTERNAL_COUNCIL_SOURCES.length]!;
  const url = src.url(new Date());
  const errors: string[] = [];
  const toMention = (e: ExternalCouncilEvent, councilUrl: string | null): Mention => ({
    path: e.path,
    ministry: src.ministry,
    councilUrl,
    event: {
      announcementId: null,
      source: src.id,
      kind: e.kind,
      sessionNo: e.session,
      heldOn: e.heldOn,
      date: e.heldOn ?? new Date().toISOString().slice(0, 10),
      title: e.title,
      url: e.url,
      agenda: e.agenda,
    },
  });

  const mentions: Mention[] = [];
  try {
    const html = await fetchText(url);
    if (src.id === "keizai_shimon") {
      mentions.push(...parseKeizaiShimon(html, url).map((e) => toMention(e, "https://www5.cao.go.jp/keizai-shimon/")));
    } else if (src.id === "zeicho") {
      mentions.push(...parseZeicho(html, url).map((e) => toMention(e, "https://www.cao.go.jp/zei-cho/")));
    } else {
      const pages = parseMojCouncilIndex(html, url).slice(0, MAX_MOJ_PAGES);
      for (const page of pages) {
        try {
          await sleep(300);
          const pageHtml = await fetchText(page.url);
          mentions.push(...parseMojCouncilPage(pageHtml, page.url, page.path).map((e) => toMention(e, page.url)));
        } catch (e) {
          errors.push(`${page.path.join(" ")}: ${e instanceof Error ? e.message : e}`);
        }
      }
    }
  } catch (e) {
    errors.push(`${src.id}: ${e instanceof Error ? e.message : e}`);
  }
  return { source: src.id, mentions, errors };
}

export async function collectCouncils(env: Env): Promise<JobResult> {
  const db = env.DB;
  const now = nowIso();

  // (1) 進み具合
  const cursor = (await db
    .prepare("SELECT last_first_seen_at, last_announcement_id, external_index FROM council_cursor WHERE id = 1")
    .first<{ last_first_seen_at: string; last_announcement_id: string; external_index: number }>()) ?? {
    last_first_seen_at: "",
    last_announcement_id: "",
    external_index: 0,
  };

  // (2) 前回以降の新しい発表だけ
  const { results: anns } = await db
    .prepare(
      `SELECT id, ministry, title, url, date, first_seen_at FROM announcements
       WHERE (first_seen_at, id) > (?1, ?2) ORDER BY first_seen_at, id LIMIT ?3`,
    )
    .bind(cursor.last_first_seen_at, cursor.last_announcement_id, MAX_ANNOUNCEMENTS)
    .all<{ id: string; ministry: string; title: string; url: string; date: string; first_seen_at: string }>();

  const mentions: Mention[] = [];
  for (const a of anns) {
    const m = extractCouncil(a.title, a.date);
    if (!m) continue;
    mentions.push({
      path: m.path,
      ministry: a.ministry,
      councilUrl: null,
      event: {
        announcementId: a.id,
        source: "rss",
        kind: m.kind,
        sessionNo: m.session,
        heldOn: m.heldOn,
        date: m.heldOn ?? a.date,
        title: a.title,
        url: a.url,
        agenda: null,
      },
    });
  }

  // 外部の開催一覧(毎回1つずつ順番に)
  const external = await fetchExternal(cursor.external_index);
  mentions.push(...external.mentions);

  // 会議体(祖先も含めて)と動きの行を作る
  const councils = new Map<string, CouncilRow>();
  const events = new Map<string, EventRow>();
  const touched = new Set<string>();
  for (const m of mentions) {
    let parentId: string | null = null;
    const important = isImportantCouncil(m.path[0]!) ? 1 : 0;
    for (let depth = 0; depth < m.path.length; depth++) {
      const sub = m.path.slice(0, depth + 1);
      const id = await councilIdFor(sub);
      const isLeaf = depth === m.path.length - 1;
      const prev = councils.get(id);
      const date = prev && prev.date > m.event.date ? prev.date : m.event.date;
      councils.set(id, {
        id,
        name: sub[depth]!,
        path: sub.join(" "),
        parentId,
        depth,
        ministry: prev?.ministry ?? m.ministry,
        important,
        url: (isLeaf ? m.councilUrl : null) ?? prev?.url ?? null,
        date,
      });
      if (isLeaf) {
        const eventId = "ce_" + (await sha1Hex(`${id}|${m.event.url}`)).slice(0, 16);
        events.set(eventId, { id: eventId, councilId: id, ...m.event });
        touched.add(id);
      }
      parentId = id;
    }
  }

  // (3) 会議体を親から順に UPSERT(最終活動日は新しい方を残す)
  const councilRows = [...councils.values()].sort((a, b) => a.depth - b.depth);
  await writeJsonRows(
    db,
    `INSERT INTO councils (id, name, path, parent_id, depth, ministry, important, url, last_activity_date, first_seen_at, updated_at)
     SELECT value->>'$.id', value->>'$.name', value->>'$.path', value->>'$.parentId', value->>'$.depth',
       value->>'$.ministry', value->>'$.important', value->>'$.url', value->>'$.date', ?2, ?2
     FROM json_each(?1) WHERE true
     ON CONFLICT(id) DO UPDATE SET
       ministry = coalesce(councils.ministry, excluded.ministry),
       important = max(councils.important, excluded.important),
       url = coalesce(excluded.url, councils.url),
       last_activity_date = CASE WHEN excluded.last_activity_date > coalesce(councils.last_activity_date, '')
         THEN excluded.last_activity_date ELSE councils.last_activity_date END,
       updated_at = excluded.updated_at`,
    councilRows,
    [now],
  );

  // (4) 動き(同じものは無視)
  await writeJsonRows(
    db,
    `INSERT OR IGNORE INTO council_events
       (id, council_id, announcement_id, source, kind, session_no, held_on, date, title, url, agenda, created_at)
     SELECT value->>'$.id', value->>'$.councilId', value->>'$.announcementId', value->>'$.source', value->>'$.kind',
       value->>'$.sessionNo', value->>'$.heldOn', value->>'$.date', value->>'$.title', value->>'$.url',
       value->>'$.agenda', ?2
     FROM json_each(?1) WHERE true`,
    [...events.values()],
    [now],
  );

  // (5) 件数・直近の種別の更新と、(6) 進み具合の保存
  const last = anns.at(-1);
  await db.batch([
    db
      .prepare(
        `UPDATE councils SET
           event_count = (SELECT count(*) FROM council_events e WHERE e.council_id = councils.id),
           last_event_kind = (SELECT kind FROM council_events e WHERE e.council_id = councils.id
                              ORDER BY date DESC, created_at DESC LIMIT 1)
         WHERE id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify([...touched])),
    db
      .prepare(
        `INSERT INTO council_cursor (id, last_first_seen_at, last_announcement_id, external_index) VALUES (1, ?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET last_first_seen_at = excluded.last_first_seen_at,
           last_announcement_id = excluded.last_announcement_id, external_index = excluded.external_index`,
      )
      .bind(
        last?.first_seen_at ?? cursor.last_first_seen_at,
        last?.id ?? cursor.last_announcement_id,
        (cursor.external_index + 1) % EXTERNAL_COUNCIL_SOURCES.length,
      ),
  ]);

  const rssCount = mentions.length - external.mentions.length;
  const summary =
    `発表 ${anns.length} 件から会議体の動き ${rssCount} 件、${external.source} から ${external.mentions.length} 件` +
    `(会議体 ${councils.size}、動き ${events.size})`;
  return { summary: external.errors.length ? `${summary}、エラー: ${external.errors.slice(0, 3).join(" / ")}` : summary };
}
