/**
 * 過去の国会(第142回〜前回)の法案と審議経過を少しずつ取り込む Durable Object。
 *
 * Workers 無料プランの制約(1回の実行で外部 fetch 50・D1 クエリ 50、cron は3時間ごと、
 * D1 の書き込みは1日10万行)の中で約1.6万件を取り込むため、alarm で1ステップずつ進める。
 *   - 1ステップ = 議案一覧1ページ、または審議経過 最大 KEIKA_PER_ALARM 件
 *   - 1日の書き込み行数(D1 が報告する rows_written。インデックス分を含む)が上限に達したら翌日 0:00 UTC まで休む
 *   - 新しい回次から古い回次へ進む。継続審議で複数の回次に載る法案は、最初に見た(最も新しい)回次の状態を採用する
 *   - 今国会が終わって次の国会が始まったら、終わった国会の一覧を取り直して最終的な状態を反映する
 * 進捗は DO の storage に保存する。3時間ごとの cron(collectBackfill)が kick() を呼んで、止まっていれば再開させる。
 */
import { DurableObject } from "cloudflare:workers";
import {
  FIRST_LISTED_SESSION,
  normalizeBillStatus,
  parseBillKeika,
  parseBillList,
  parseListSession,
  SHUGIIN_BILL_MENU_URL,
  shugiinSessionBillListUrl,
} from "@kokkai-watch/core";
import { fetchText, nowIso, sleep, writeJsonRowsCounted } from "./collector/util";

interface BackfillEnv {
  DB: D1Database;
  /** 1日の書き込み行数の上限(既定 40000。有料プランなら大きくしてよい) */
  BACKFILL_DAILY_ROWS?: string;
  /** ステップの間隔(ミリ秒。既定 30000) */
  BACKFILL_ALARM_MS?: string;
  /** 取り込む回次を明示する場合(カンマ区切り。動作確認用) */
  BACKFILL_SESSIONS?: string;
}

/** 1ステップで取得する審議経過ページの数(外部 fetch と D1 クエリの上限に余裕を持たせる) */
const KEIKA_PER_ALARM = 30;
/** 相手サイトへの連続アクセスの間隔 */
const FETCH_INTERVAL_MS = 1100;
const DEFAULT_DAILY_ROWS = 40_000;
const DEFAULT_ALARM_MS = 30_000;
/** エラーのあとに再試行するまでの間隔 */
const ERROR_RETRY_MS = 5 * 60_000;
/** 審議経過の取得に失敗した法案を再試行する回数 */
const MAX_ATTEMPTS = 2;

type Status = "idle" | "running" | "paused" | "done";

interface QueueItem {
  id: string;
  url: string;
  attempts: number;
}

interface State {
  status: Status;
  /** これから一覧を取得する回次(先頭から順に処理) */
  sessions: number[];
  /** 審議経過を取得中の回次 */
  current: number | null;
  queue: QueueItem[];
  /** 取り込みを計画した最大の回次(今国会の1つ前)。次の国会が始まったら、その間の回次を追加する */
  plannedThrough: number | null;
  /** 書き込み行数を数えている日(UTC) */
  day: string;
  rowsToday: number;
  totals: { pages: number; bills: number; keika: number; events: number; rowsWritten: number; errors: number };
  lastError: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastStepAt: string | null;
}

export interface BackfillProgress {
  status: Status;
  current: number | null;
  queue: number;
  sessionsLeft: number;
  nextSession: number | null;
  rowsToday: number;
  dailyLimit: number;
  totals: State["totals"];
  lastError: string | null;
  lastStepAt: string | null;
  nextAlarm: string | null;
}

const utcDay = () => new Date().toISOString().slice(0, 10);

function initialState(): State {
  return {
    status: "idle",
    sessions: [],
    current: null,
    queue: [],
    plannedThrough: null,
    day: utcDay(),
    rowsToday: 0,
    totals: { pages: 0, bills: 0, keika: 0, events: 0, rowsWritten: 0, errors: 0 },
    lastError: null,
    startedAt: null,
    finishedAt: null,
    lastStepAt: null,
  };
}

export class BackfillRunner extends DurableObject<BackfillEnv> {
  private get dailyLimit(): number {
    const n = Number(this.env.BACKFILL_DAILY_ROWS);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_ROWS;
  }

  private get alarmMs(): number {
    const n = Number(this.env.BACKFILL_ALARM_MS);
    return Number.isFinite(n) && n >= 1000 ? n : DEFAULT_ALARM_MS;
  }

  private async load(): Promise<State> {
    return (await this.ctx.storage.get<State>("state")) ?? initialState();
  }

  private async save(st: State): Promise<void> {
    await this.ctx.storage.put("state", st);
  }

  private async progress(st: State): Promise<BackfillProgress> {
    const alarm = await this.ctx.storage.getAlarm();
    return {
      status: st.status,
      current: st.current,
      queue: st.queue.length,
      sessionsLeft: st.sessions.length,
      nextSession: st.sessions[0] ?? null,
      rowsToday: st.rowsToday,
      dailyLimit: this.dailyLimit,
      totals: st.totals,
      lastError: st.lastError,
      lastStepAt: st.lastStepAt,
      nextAlarm: alarm ? new Date(alarm).toISOString() : null,
    };
  }

  /** 今国会の回次(D1 の今国会の一覧から。空なら衆議院の一覧ページのタイトルから) */
  private async currentSession(): Promise<number> {
    const r = await this.env.DB.prepare("SELECT max(list_session) AS s FROM bills").first<{ s: number | null }>();
    if (r?.s) return r.s;
    const s = parseListSession(await fetchText(SHUGIIN_BILL_MENU_URL));
    if (!s) throw new Error("今国会の回次を判定できませんでした");
    return s;
  }

  /**
   * 取り込みを開始・再開する(3時間ごとの cron と手動実行から呼ばれる)。
   * 新しい国会が始まっていれば、終わった国会の一覧を取り直す回次を追加する。
   */
  async kick(): Promise<BackfillProgress> {
    const st = await this.load();
    let added = false;
    const override = (this.env.BACKFILL_SESSIONS ?? "")
      .split(",")
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isInteger(n) && n >= FIRST_LISTED_SESSION);

    if (st.plannedThrough === null) {
      if (override.length) {
        st.sessions = override;
        st.plannedThrough = Math.max(...override);
      } else {
        const top = (await this.currentSession()) - 1;
        st.sessions = [];
        for (let s = top; s >= FIRST_LISTED_SESSION; s--) st.sessions.push(s);
        st.plannedThrough = top;
      }
      st.startedAt = nowIso();
      added = true;
    } else if (!override.length) {
      const top = (await this.currentSession()) - 1;
      if (top > st.plannedThrough) {
        const fresh: number[] = [];
        for (let s = top; s > st.plannedThrough; s--) fresh.push(s);
        st.sessions = [...fresh, ...st.sessions];
        st.plannedThrough = top;
        added = true;
      }
    }

    const hasWork = st.sessions.length > 0 || st.queue.length > 0;
    if (hasWork && (st.status === "done" || st.status === "idle" || added)) {
      if (st.status !== "paused") st.status = "running";
      st.finishedAt = null;
    }
    const alarm = await this.ctx.storage.getAlarm();
    if (hasWork && alarm === null) {
      await this.ctx.storage.setAlarm(Date.now() + 1000);
    }
    await this.save(st);
    return this.progress(st);
  }

  async status(): Promise<BackfillProgress> {
    return this.progress(await this.load());
  }

  async alarm(): Promise<void> {
    const st = await this.load();
    if (st.day !== utcDay()) {
      st.day = utcDay();
      st.rowsToday = 0;
      if (st.status === "paused") st.status = "running";
    }

    if (st.sessions.length === 0 && st.queue.length === 0) {
      st.status = "done";
      st.current = null;
      st.finishedAt ??= nowIso();
      await this.save(st);
      return;
    }

    if (st.rowsToday >= this.dailyLimit) {
      // 翌日 0:00 UTC(+1分)まで休む
      st.status = "paused";
      const tomorrow = new Date(`${utcDay()}T00:00:00Z`).getTime() + 86400_000 + 60_000;
      await this.ctx.storage.setAlarm(tomorrow);
      await this.save(st);
      return;
    }

    st.status = "running";
    try {
      if (st.queue.length === 0) {
        await this.stepList(st);
      } else {
        await this.stepKeika(st);
      }
      st.lastError = null;
      await this.ctx.storage.setAlarm(Date.now() + this.alarmMs);
    } catch (e) {
      st.lastError = `${nowIso()} ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
      st.totals.errors++;
      await this.ctx.storage.setAlarm(Date.now() + ERROR_RETRY_MS);
    }
    st.lastStepAt = nowIso();
    await this.save(st);
  }

  /** 議案一覧を1ページ取得し、法案を保存して審議経過の取得待ちに入れる(外部 fetch 1・D1 クエリ 2) */
  private async stepList(st: State): Promise<void> {
    const session = st.sessions[0]!;
    const url = shugiinSessionBillListUrl(session);
    const html = await fetchText(url);
    const list = parseBillList(html, url);
    if (list.length === 0) throw new Error(`第${session}回国会の議案一覧が空でした`);
    const now = nowIso();

    // より新しい回次の一覧で更新済みの法案は上書きしない(list_session の比較)。
    // 内容が変わらない行は更新しない(書き込み行数の節約)。
    const upsert = await writeJsonRowsCounted(
      this.env.DB,
      `INSERT INTO bills (id, kind, session, number, title, status_text, status, keika_url, honbun_url,
         first_seen_at, updated_at, list_session)
       SELECT value->>'$.id', value->>'$.kind', value->>'$.session', value->>'$.number', value->>'$.title',
         value->>'$.statusText', value->>'$.status', value->>'$.keikaUrl', value->>'$.honbunUrl', ?2, ?2, ?3
       FROM json_each(?1) WHERE true
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title, status_text = excluded.status_text, status = excluded.status,
         keika_url = excluded.keika_url, honbun_url = coalesce(excluded.honbun_url, bills.honbun_url),
         updated_at = excluded.updated_at, list_session = excluded.list_session
       WHERE excluded.list_session >= coalesce(bills.list_session, 0)
         AND (bills.status_text IS NOT excluded.status_text OR bills.title IS NOT excluded.title
           OR bills.keika_url IS NOT excluded.keika_url OR bills.list_session IS NOT excluded.list_session)`,
      list.map((b) => ({
        id: b.id,
        kind: b.kind,
        session: b.session,
        number: b.number,
        title: b.title,
        statusText: b.statusText,
        status: normalizeBillStatus(b.statusText),
        keikaUrl: b.keikaUrl,
        honbunUrl: b.honbunUrl,
      })),
      [now, session],
    );

    // 審議経過が必要な法案: 未取得のもの、またはこの回次の一覧で状態が変わったもの
    const { results, meta } = await this.env.DB.prepare(
      `SELECT id, keika_url FROM bills
       WHERE id IN (SELECT value FROM json_each(?1)) AND keika_url IS NOT NULL
         AND (keika_fetched_at IS NULL OR (list_session = ?2 AND updated_at > keika_fetched_at))`,
    )
      .bind(JSON.stringify(list.map((b) => b.id)), session)
      .all<{ id: string; keika_url: string }>();

    console.log(`BFDEBUG list session=${session} fetches=1 queries=${upsert.statements + 1} rows=${upsert.rowsWritten + (meta.rows_written ?? 0)} queue=${results.length}`);
    st.sessions.shift();
    st.current = session;
    st.queue = results.map((r) => ({ id: r.id, url: r.keika_url, attempts: 0 }));
    st.totals.pages++;
    st.totals.bills += list.length;
    const rows = upsert.rowsWritten + (meta.rows_written ?? 0);
    st.rowsToday += rows;
    st.totals.rowsWritten += rows;
  }

  /** 審議経過を最大 KEIKA_PER_ALARM 件取得して保存する(外部 fetch 最大30・D1 クエリ 3) */
  private async stepKeika(st: State): Promise<void> {
    const batch = st.queue.slice(0, KEIKA_PER_ALARM);
    const billUpdates: Record<string, unknown>[] = [];
    const events: Record<string, unknown>[] = [];
    const retry: QueueItem[] = [];
    for (const [i, item] of batch.entries()) {
      if (i > 0) await sleep(FETCH_INTERVAL_MS);
      try {
        const k = parseBillKeika(await fetchText(item.url));
        billUpdates.push({
          id: item.id,
          submitter: k.submitter,
          groups: JSON.stringify(k.submitterGroups),
          lawNumber: k.lawNumber,
          vote: JSON.stringify({ shugiin: k.shugiinVote, sangiin: k.sangiinVote }),
          fetchedAt: nowIso(),
          lastEventDate: k.events.reduce<string | null>((m, e) => (m === null || e.date > m ? e.date : m), null),
        });
        for (const e of k.events) {
          events.push({
            billId: item.id,
            stage: e.stage,
            house: e.house ?? "",
            date: e.date,
            committee: e.committee,
            result: e.result,
          });
        }
      } catch (e) {
        st.totals.errors++;
        st.lastError = `${item.id}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
        if (item.attempts + 1 < MAX_ATTEMPTS) retry.push({ ...item, attempts: item.attempts + 1 });
      }
    }

    let rows = 0;
    if (billUpdates.length) {
      rows += (
        await writeJsonRowsCounted(
          this.env.DB,
          `UPDATE bills SET submitter = j.submitter, submitter_groups = j.groups, law_number = j.law_number,
             vote_json = j.vote, keika_fetched_at = j.fetched_at, last_event_date = j.last_event_date
           FROM (SELECT value->>'$.id' AS id, value->>'$.submitter' AS submitter, value->>'$.groups' AS groups,
                   value->>'$.lawNumber' AS law_number, value->>'$.vote' AS vote, value->>'$.fetchedAt' AS fetched_at,
                   value->>'$.lastEventDate' AS last_event_date
                 FROM json_each(?1)) AS j
           WHERE bills.id = j.id`,
          billUpdates,
        )
      ).rowsWritten;
      const del = await this.env.DB.prepare("DELETE FROM bill_events WHERE bill_id IN (SELECT value FROM json_each(?1))")
        .bind(JSON.stringify(billUpdates.map((u) => u.id)))
        .run();
      rows += del.meta.rows_written ?? 0;
      rows += (
        await writeJsonRowsCounted(
          this.env.DB,
          `INSERT OR REPLACE INTO bill_events (bill_id, stage, house, date, committee, result)
           SELECT value->>'$.billId', value->>'$.stage', value->>'$.house', value->>'$.date',
             value->>'$.committee', value->>'$.result'
           FROM json_each(?1)`,
          events,
        )
      ).rowsWritten;
    }

    console.log(`BFDEBUG keika fetches=${batch.length} ok=${billUpdates.length} events=${events.length} rows=${rows}`);
    st.queue = [...st.queue.slice(batch.length), ...retry];
    if (st.queue.length === 0) st.current = null;
    st.totals.keika += billUpdates.length;
    st.totals.events += events.length;
    st.rowsToday += rows;
    st.totals.rowsWritten += rows;
  }
}
