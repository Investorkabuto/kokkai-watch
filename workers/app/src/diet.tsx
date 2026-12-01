/**
 * 国会ダッシュボード(/diet)と、ホームの「今週の国会」ブロック。
 * いまの国会は「国会の出来事」(会期・開会予定・採決)を軸に見せ、法律面は法案ページへのリンクでつなぐ。
 */
import { toJstDate } from "@kokkai-watch/core";
import type { Hono } from "hono";
import { raw } from "hono/html";
import { lastUpdated, listBills, recentMeetings, type BillRow, type Env, type MeetingRow } from "./db";
import {
  billStatusCounts,
  latestSession,
  parseAgenda,
  parseGroups,
  recentVotes,
  scheduleBetween,
  sessionState,
  type DietSessionRow,
  type ScheduleRow,
  type SessionState,
  type VoteRow,
} from "./dietDb";
import { formatDay, Layout } from "./layout";

const CSS = `
.dw-session{display:flex;flex-direction:column;gap:6px}
.dw-session .big{font-size:28px;font-weight:800;line-height:1.2}
.dw-session .big small{font-size:14px;font-weight:600;color:var(--muted);margin-left:4px}
.dw-bar{height:8px;border-radius:4px;background:var(--surface-2);overflow:hidden}
.dw-bar>i{display:block;height:100%;background:var(--accent)}
.dw-meta{font-size:13px;color:var(--muted)}
.dw-agenda{margin:6px 0 0;padding-left:18px;font-size:14px}
.dw-agenda li{margin:2px 0;border-top:none!important}
.dw-counts{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.dw-counts a{text-decoration:none}
.dw-groups{font-size:13px;color:var(--muted);margin-top:4px;line-height:1.6}
.dw-groups b{font-weight:600;color:var(--text)}
.dw-table{width:100%;border-collapse:collapse;font-size:13px;margin-top:6px}
.dw-table td{padding:4px 0;border-top:1px solid var(--line)}
.dw-table td.n{text-align:right;white-space:nowrap;padding-left:8px}
details.dw-more summary{cursor:pointer;font-size:13px;color:var(--muted);margin-top:4px}
`;

function Style() {
  return <style>{raw(CSS)}</style>;
}

/** 「12月12日(土)」 */
function md(date: string): string {
  return formatDay(date);
}

/** 「午前10時」「午後1時30分」「正午」→ 分(並べ替え用。読めなければ末尾) */
function timeToMinutes(t: string | null): number {
  if (!t) return 24 * 60;
  if (/正午/.test(t)) return 12 * 60;
  const m = t.match(/(午前|午後)?\s*(\d+)時(?:\s*(\d+)分)?/);
  if (!m) return 24 * 60;
  let h = Number(m[2]) % 12;
  if (m[1] === "午後") h += 12;
  return h * 60 + Number(m[3] ?? 0);
}

/** 本会議を先に、その後は開会時刻の順 */
function bySchedule(a: ScheduleRow, b: ScheduleRow): number {
  return (
    a.date.localeCompare(b.date) ||
    a.house.localeCompare(b.house) ||
    Number(b.name === "本会議") - Number(a.name === "本会議") ||
    timeToMinutes(a.start_time) - timeToMinutes(b.start_time)
  );
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);
}

/** 会期の見出しと残り日数 */
function SessionCard({ s, state }: { s: DietSessionRow; state: SessionState }) {
  const label = `第${s.session}回国会(${s.kind})`;
  const period = `${formatDay(s.convened_on, true)}召集 〜 ${md(s.planned_end_on)}${s.ended_on ? "閉会" : "まで"}(${s.total_days}日間${s.extended_days ? `、延長${s.extended_days}日を含む` : ""})`;
  if (state.kind === "open") {
    const pct = Math.min(100, Math.round((state.dayNumber / Math.max(s.total_days, 1)) * 100));
    return (
      <div class="card dw-session">
        <strong>{label}</strong>
        <div class="big">
          {state.daysLeft === 0 ? "本日が会期末" : <>会期末まであと {state.daysLeft}<small>日</small></>}
        </div>
        <div class="dw-bar" role="img" aria-label={`会期 ${s.total_days}日のうち ${state.dayNumber}日目`}>
          <i style={`width:${pct}%`} />
        </div>
        <div class="dw-meta">
          {period}・{state.dayNumber}日目
        </div>
      </div>
    );
  }
  if (state.kind === "upcoming") {
    return (
      <div class="card dw-session">
        <strong>{label}</strong>
        <div class="big">
          召集まであと {state.daysUntil}
          <small>日</small>
        </div>
        <div class="dw-meta">{period}</div>
      </div>
    );
  }
  return (
    <div class="card dw-session">
      <strong>閉会中</strong>
      <div class="dw-meta">
        {label}は{formatDay(state.closedOn, true)}に{s.dissolved ? "衆議院の解散により" : ""}閉会しました。次の国会の召集日は、決まりしだい表示します。
      </div>
    </div>
  );
}

function AgendaList({ row }: { row: ScheduleRow }) {
  const items = parseAgenda(row);
  if (!items.length) return null;
  return (
    <ol class="dw-agenda">
      {items.map((a) => (
        <li>{a.bill_id ? <a href={`/bills/${a.bill_id}`}>{a.title}</a> : a.title}</li>
      ))}
    </ol>
  );
}

function ScheduleList({ rows }: { rows: ScheduleRow[] }) {
  return (
    <ul class="list">
      {rows.map((r) => (
        <li>
          <div class="row">
            <div class="t">
              {r.house} {r.name}
            </div>
            <div class="s">
              {r.start_time && <span>{r.start_time}</span>}
              {r.place && <span>{r.place}</span>}
            </div>
            <AgendaList row={r} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function resultClass(result: string | null): string {
  if (!result) return "";
  return /否決|不同意|不承認|不承諾/.test(result) ? "rejected" : "passed";
}

/** 会派別の賛否のうち、情報になるもの(反対した会派・賛否が分かれた会派)だけを出す */
function GroupSummary({ v }: { v: VoteRow }) {
  const groups = parseGroups(v);
  if (!groups.length || v.unanimous) return null;
  const againstG = groups.filter((g) => g.no > 0 && g.yes === 0).map((g) => g.name);
  const split = groups.filter((g) => g.yes > 0 && g.no > 0).map((g) => g.name);
  return (
    <>
      <div class="dw-groups">
        {againstG.length > 0 && (
          <div>
            <b>反対</b> {againstG.join("、")}
          </div>
        )}
        {split.length > 0 && (
          <div>
            <b>賛否が分かれた</b> {split.join("、")}
          </div>
        )}
        {(againstG.length > 0 || split.length > 0) && <div>それ以外の会派は賛成</div>}
      </div>
      <details class="dw-more">
        <summary>会派別の票数</summary>
        <table class="dw-table">
          {groups.map((g) => (
            <tr>
              <td>
                {g.name}({g.members}名)
              </td>
              <td class="n">賛成 {g.yes}</td>
              <td class="n">反対 {g.no}</td>
            </tr>
          ))}
        </table>
      </details>
    </>
  );
}

function VoteItem({ v, compact = false }: { v: VoteRow; compact?: boolean }) {
  const href = v.bill_id ? `/bills/${v.bill_id}` : v.url;
  const external = !v.bill_id;
  return (
    <li>
      <div class="row">
        <a href={href} {...(external ? { target: "_blank", rel: "noopener" } : {})} style="text-decoration:none">
          <div class="t">{v.item_title || v.title}</div>
        </a>
        <div class="s">
          {v.result && <span class={`chip ${resultClass(v.result)}`}>{v.result}</span>}
          <span>
            {v.house} 本会議・{formatDay(v.date)}
          </span>
          {v.unanimous ? <span>全会一致</span> : v.yes !== null && <span>賛成 {v.yes}・反対 {v.no}</span>}
        </div>
        {!compact && <GroupSummary v={v} />}
      </div>
    </li>
  );
}

const STATUS_ORDER: [string, string][] = [
  ["pending", "審議中"],
  ["passed", "成立"],
  ["rejected", "否決"],
  ["withdrawn", "撤回"],
  ["lapsed", "未了"],
];

interface DietData {
  updated: string | null;
  today: string;
  session: DietSessionRow | null;
  todays: ScheduleRow[];
  upcomingPlenary: ScheduleRow[];
  votes: VoteRow[];
  counts: Record<string, number>;
  movedBills: BillRow[];
  meetings: MeetingRow[];
}

function DietPage(p: DietData) {
  const state = p.session ? sessionState(p.session, p.today) : null;
  const closed = state?.kind === "closed";
  return (
    <Layout
      tab="diet"
      title="国会"
      updated={p.updated}
      description="いまの国会の会期、本会議・委員会の開会予定、採決の結果、審議中の法案。"
    >
      <Style />
      <h1>国会</h1>
      <p class="lead">いまの国会で起きていることを、衆議院・参議院の公式情報から集めています。</p>

      {p.session && state && <SessionCard s={p.session} state={state} />}

      <h2>今日の予定({formatDay(p.today)})</h2>
      {p.todays.length ? (
        <ScheduleList rows={p.todays} />
      ) : (
        <p class="empty">
          {closed ? "閉会中のため、本会議・委員会の開会予定はありません。" : "本日の開会予定はまだ発表されていません。"}
        </p>
      )}

      {p.upcomingPlenary.length > 0 && (
        <>
          <h2>これからの本会議</h2>
          <ul class="list">
            {p.upcomingPlenary.map((r) => (
              <li>
                <div class="row">
                  <div class="t">
                    {formatDay(r.date)} {r.house} 本会議
                  </div>
                  <div class="s">{r.start_time && <span>{r.start_time}</span>}</div>
                  <AgendaList row={r} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>直近の採決結果</h2>
      {p.votes.length ? (
        <ul class="list">
          {p.votes.map((v) => (
            <VoteItem v={v} />
          ))}
        </ul>
      ) : (
        <p class="empty">採決結果はまだありません</p>
      )}

      <h2>
        法案の状況 <a href="/bills?status=all">すべて見る</a>
      </h2>
      <div class="dw-counts">
        {STATUS_ORDER.filter(([k]) => p.counts[k]).map(([k, label]) => (
          <a href={`/bills?status=${k === "pending" || k === "passed" ? k : "all"}`}>
            <span class={`chip ${k}`}>
              {label} {p.counts[k]}件
            </span>
          </a>
        ))}
      </div>
      {p.movedBills.length > 0 && (
        <ul class="list">
          {p.movedBills.map((b) => (
            <li>
              <a class="row" href={`/bills/${b.id}`}>
                <div class="t">{b.title}</div>
                <div class="s">
                  <span class={`chip ${b.status}`}>{b.status_text}</span>
                  {b.last_event_date && <span>{formatDay(b.last_event_date)}に動きあり</span>}
                </div>
              </a>
            </li>
          ))}
        </ul>
      )}

      <a class="btn" href="/councils">
        審議会・会議体の動きを見る(国会に法案が出る前の議論) →
      </a>

      <h2>
        最近の会議 <a href="/timeline?kind=meeting">すべて見る</a>
      </h2>
      {p.meetings.length ? (
        <ul class="list">
          {p.meetings.map((m) => (
            <li>
              <a class="row" href={m.url} target="_blank" rel="noopener">
                <div class="t">
                  {m.house} {m.name}
                </div>
                <div class="s">
                  {formatDay(m.date)}・{m.issue}・発言 {m.speech_count} 件
                </div>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p class="empty">会議録はまだありません</p>
      )}

      <p class="note">
        出典: 衆議院「国会会期一覧」「本会議開会情報」「開会情報」、参議院「本会議投票結果」、国立国会図書館「国会会議録検索システム」。
        開会予定は現在、衆議院の情報のみです。会議録は公開まで1〜2週間ほどかかります。
      </p>
    </Layout>
  );
}

async function loadDiet(db: D1Database): Promise<DietData> {
  const today = toJstDate(new Date());
  const [updated, session, schedule, votes, counts, movedBills, meetings] = await Promise.all([
    lastUpdated(db),
    latestSession(db),
    scheduleBetween(db, today, addDays(today, 7)),
    recentVotes(db, 8),
    billStatusCounts(db),
    listBills(db, "all", undefined, 6),
    recentMeetings(db, 6),
  ]);
  return {
    updated,
    today,
    session,
    todays: schedule.filter((r) => r.date === today).sort(bySchedule),
    upcomingPlenary: schedule.filter((r) => r.date > today && r.name === "本会議"),
    votes,
    counts,
    movedBills,
    meetings,
  };
}

export function registerDietRoutes(app: Hono<{ Bindings: Env }>): void {
  app.get("/diet", async (c) => c.html(<DietPage {...await loadDiet(c.env.DB)} />));
}

// ---- ホームの「今週の国会」 ----

export interface DietSummary {
  today: string;
  session: DietSessionRow | null;
  todays: ScheduleRow[];
  votes: VoteRow[];
}

/** ホーム用の要約(クエリ3回) */
export async function loadDietSummary(db: D1Database): Promise<DietSummary> {
  const today = toJstDate(new Date());
  const [session, todays, votes] = await Promise.all([
    latestSession(db),
    scheduleBetween(db, today, today, 20),
    recentVotes(db, 3),
  ]);
  return { today, session, todays, votes };
}

export function DietWeekBlock({ d }: { d: DietSummary }) {
  if (!d.session && !d.todays.length && !d.votes.length) return null;
  const state = d.session ? sessionState(d.session, d.today) : null;
  const plenary = d.todays.find((r) => r.name === "本会議");
  const committees = d.todays.filter((r) => r.name !== "本会議");
  const agenda = plenary ? parseAgenda(plenary) : [];
  return (
    <>
      <Style />
      <h2>
        今週の国会 <a href="/diet">国会の動きを見る</a>
      </h2>
      <div class="card">
        {d.session && state && (
          <div style="font-weight:700">
            第{d.session.session}回国会({d.session.kind})
            {state.kind === "open" && (state.daysLeft === 0 ? "・本日が会期末" : `・会期末まであと${state.daysLeft}日`)}
            {state.kind === "closed" && "・閉会中"}
            {state.kind === "upcoming" && `・召集まであと${state.daysUntil}日`}
          </div>
        )}
        <div class="dw-meta" style="margin-top:4px">
          {d.todays.length
            ? `今日(${formatDay(d.today)}): ${plenary ? `${plenary.house}本会議${plenary.start_time ? `(${plenary.start_time})` : ""}` : ""}${plenary && committees.length ? "、" : ""}${committees.length ? `委員会など${committees.length}件` : ""}`
            : state?.kind === "closed"
              ? "閉会中です"
              : `今日(${formatDay(d.today)})の開会予定はまだ発表されていません`}
        </div>
        {agenda.length > 0 && (
          <ol class="dw-agenda">
            {agenda.slice(0, 3).map((a) => (
              <li>{a.bill_id ? <a href={`/bills/${a.bill_id}`}>{a.title}</a> : a.title}</li>
            ))}
          </ol>
        )}
      </div>
      {d.votes.length > 0 && (
        <ul class="list" style="margin-top:10px">
          {d.votes.map((v) => (
            <VoteItem v={v} compact />
          ))}
        </ul>
      )}
    </>
  );
}
