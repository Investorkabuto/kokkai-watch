/** 審議会・会議体ページ(/councils、/councils/:id) */
import { COUNCIL_EVENT_LABEL, MILESTONE_KINDS, type CouncilEventKind } from "@kokkai-watch/core";
import type { Hono } from "hono";
import {
  findRelatedBillsAndLaws,
  getCouncilDetail,
  listCouncilMinistries,
  listImportantCouncils,
  listRecentCouncilEvents,
  relatedSearchTerms,
  type CouncilDetail,
  type CouncilEventRow,
  type CouncilRow,
  type RelatedBill,
  type RelatedLaw,
} from "./councilsDb";
import { lastUpdated, type Env } from "./db";
import { formatDay, Layout } from "./layout";
import { NotFoundPage } from "./pages";

const kindLabel = (k: string | null) => (k ? (COUNCIL_EVENT_LABEL[k as CouncilEventKind] ?? k) : "");
const isMilestone = (k: string) => MILESTONE_KINDS.has(k as CouncilEventKind);

/** 種別のチップ(答申・報告書などは目立つ色) */
function KindChip({ kind }: { kind: string }) {
  if (kind === "other") return null;
  const cls = isMilestone(kind) ? "chip rejected" : kind === "notice" ? "chip pending" : "chip";
  return <span class={cls}>{kindLabel(kind)}</span>;
}

const todayJst = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

/** 日付(開催予定なら明記) */
function EventDate({ e }: { e: CouncilEventRow }) {
  const d = e.held_on ?? e.date;
  return (
    <span>
      {formatDay(d, true)}
      {d > todayJst() ? " 開催予定" : e.held_on ? " 開催" : " 公表"}
    </span>
  );
}

function EventListItem({ e, showCouncil }: { e: CouncilEventRow; showCouncil: boolean }) {
  return (
    <li>
      <a class="row" href={e.url} target="_blank" rel="noopener">
        <div class="s" style="margin:0 0 2px">
          <KindChip kind={e.kind} />
          {e.session_no !== null && <span>第{e.session_no}回</span>}
          <EventDate e={e} />
        </div>
        <div class="t">{e.title} ↗</div>
        {e.agenda && <div class="s">議題: {e.agenda}</div>}
        {showCouncil && (
          <div class="s">
            {e.council_path.split(" ").join(" › ")}
            {e.ministry && ` · ${e.ministry}`}
          </div>
        )}
      </a>
    </li>
  );
}

function CouncilListItem({ c }: { c: CouncilRow }) {
  return (
    <li>
      <a class="row" href={`/councils/${c.id}`}>
        <div class="t">{c.name}</div>
        <div class="s">
          {c.ministry && <span class="chip">{c.ministry}</span>}
          {c.last_activity_date && <span>最終の動き {formatDay(c.last_activity_date)}</span>}
          {c.last_event_kind && c.last_event_kind !== "other" && <span>{kindLabel(c.last_event_kind)}</span>}
        </div>
      </a>
    </li>
  );
}

function CouncilsPage(p: {
  updated: string | null;
  important: CouncilRow[];
  milestones: CouncilEventRow[];
  recent: CouncilEventRow[];
  ministries: string[];
  ministry?: string;
}) {
  return (
    <Layout
      tab="diet"
      title="審議会・会議体"
      updated={p.updated}
      description="法案が国会に出る前に議論される審議会・有識者会議などの動きを、各省庁の発表から集めて時系列で表示します。"
    >
      <h1>審議会・会議体</h1>
      <p class="lead">
        法案の多くは、国会に提出される前に審議会や有識者会議で議論されます。各省庁の発表と会議体の開催一覧から、その「上流」の動きを集めています。
      </p>

      {p.milestones.length > 0 && !p.ministry && (
        <>
          <h2>最近の答申・報告書</h2>
          <ul class="list">
            {p.milestones.map((e) => (
              <EventListItem e={e} showCouncil />
            ))}
          </ul>
        </>
      )}

      {!p.ministry && (
        <>
          <h2>主な審議会</h2>
          {p.important.length ? (
            <ul class="list">
              {p.important.map((c) => (
                <CouncilListItem c={c} />
              ))}
            </ul>
          ) : (
            <p class="empty">まだデータがありません</p>
          )}
        </>
      )}

      <h2>最近の動き</h2>
      <div class="tabs">
        <a href="/councils" class={!p.ministry ? "on" : ""}>
          すべて
        </a>
        {p.ministries.map((m) => (
          <a href={`/councils?ministry=${encodeURIComponent(m)}`} class={p.ministry === m ? "on" : ""}>
            {m}
          </a>
        ))}
      </div>
      {p.recent.length ? (
        <ul class="list">
          {p.recent.map((e) => (
            <li>
              <a class="row" href={`/councils/${e.council_id}`}>
                <div class="s" style="margin:0 0 2px">
                  <KindChip kind={e.kind} />
                  {e.session_no !== null && <span>第{e.session_no}回</span>}
                  <EventDate e={e} />
                </div>
                <div class="t">{e.council_path.split(" ").join(" › ")}</div>
                <div class="s">{e.ministry}</div>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p class="empty">まだデータがありません</p>
      )}
      <p class="note">
        出典: 各府省の新着情報(RSS)、法務省「法制審議会」、内閣府「経済財政諮問会議」「税制調査会」の各ページ。会議体名と種別は発表のタイトルから自動で判定しているため、誤りを含む場合があります。
      </p>
    </Layout>
  );
}

function CouncilPage(p: { updated: string | null; d: CouncilDetail; bills: RelatedBill[]; laws: RelatedLaw[] }) {
  const { council, ancestors, children, events } = p.d;
  const milestones = events.filter((e) => isMilestone(e.kind));
  const description = `${council.path}${council.ministry ? `(${council.ministry})` : ""}の開催・資料・議事録・答申などの動きを時系列で表示します。`;
  return (
    <Layout tab="diet" title={council.name} updated={p.updated} description={description}>
      <div class="s" style="font-size:13px;color:var(--muted);margin-top:16px">
        <a href="/councils">審議会・会議体</a>
        {ancestors.map((a) => (
          <>
            {" › "}
            <a href={`/councils/${a.id}`}>{a.name}</a>
          </>
        ))}
      </div>
      <h1>{council.name}</h1>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        {council.ministry && <span class="chip">{council.ministry}</span>}
        {council.important === 1 && <span class="chip passed">主な審議会</span>}
        <span class="chip">
          動き {events.length}
          {events.length >= 100 ? "+" : ""} 件
        </span>
      </div>
      {council.url && (
        <a class="btn" href={council.url} target="_blank" rel="noopener">
          会議体のページを開く ↗
        </a>
      )}

      {milestones.length > 0 && (
        <>
          <h2>答申・報告書・とりまとめ</h2>
          {milestones.map((e) => (
            <a class="card" href={e.url} target="_blank" rel="noopener" style="display:block;text-decoration:none;margin-bottom:8px;border-left:4px solid var(--accent)">
              <div style="display:flex;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--muted)">
                <KindChip kind={e.kind} />
                <EventDate e={e} />
              </div>
              <div style="font-weight:700;margin-top:4px">{e.title} ↗</div>
              {e.council_id !== council.id && <div style="font-size:13px;color:var(--muted)">{e.council_name}</div>}
            </a>
          ))}
        </>
      )}

      <h2>動きの時系列</h2>
      {events.length ? (
        <div class="card">
          <ul class="events">
            {events.map((e) => (
              <li>
                <div class="d" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                  <EventDate e={e} />
                  <KindChip kind={e.kind} />
                  {e.session_no !== null && <span>第{e.session_no}回</span>}
                </div>
                <div>
                  <a href={e.url} target="_blank" rel="noopener">
                    {e.title}
                  </a>{" "}
                  ↗
                </div>
                {e.agenda && <div style="font-size:13px;color:var(--muted)">議題: {e.agenda}</div>}
                {e.council_id !== council.id && (
                  <div style="font-size:13px;color:var(--muted)">
                    <a href={`/councils/${e.council_id}`}>{e.council_name}</a>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p class="empty">まだ動きがありません</p>
      )}

      {children.length > 0 && (
        <>
          <h2>下部の会議体</h2>
          <ul class="list">
            {children.map((c) => (
              <CouncilListItem c={c} />
            ))}
          </ul>
        </>
      )}

      {(p.bills.length > 0 || p.laws.length > 0) && (
        <>
          <h2>関連しそうな法案・法律</h2>
          <p class="note" style="margin-top:0">会議体名や議題に含まれる語で検索した結果です。直接の関係を示すものではありません。</p>
          <ul class="list">
            {p.laws.map((l) => (
              <li>
                <a class="row" href={`/laws/${l.id}`}>
                  <div class="t">{l.title}</div>
                  <div class="s">法律</div>
                </a>
              </li>
            ))}
            {p.bills.map((b) => (
              <li>
                <a class="row" href={`/bills/${b.id}`}>
                  <div class="t">{b.title}</div>
                  <div class="s">
                    <span class={`chip ${b.status}`}>{b.status_text}</span>
                    <span>第{b.session}回国会</span>
                  </div>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      <p class="note">
        会議体名・種別・開催日は、各省庁の発表のタイトルや開催一覧ページから自動で判定しています。正確な内容はリンク先の一次資料をご確認ください。
      </p>
    </Layout>
  );
}

export function registerCouncilRoutes(app: Hono<{ Bindings: Env }>): void {
  app.get("/councils", async (c) => {
    const ministry = c.req.query("ministry") || undefined;
    const db = c.env.DB;
    const [updated, important, milestones, recent, ministries] = await Promise.all([
      lastUpdated(db),
      ministry ? Promise.resolve([]) : listImportantCouncils(db),
      ministry ? Promise.resolve([]) : listRecentCouncilEvents(db, { milestones: true, limit: 8 }),
      listRecentCouncilEvents(db, { ministry, limit: 30 }),
      listCouncilMinistries(db),
    ]);
    return c.html(<CouncilsPage {...{ updated, important, milestones, recent, ministries, ministry }} />);
  });

  app.get("/councils/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^cn_[0-9a-f]{12}$/.test(id)) return c.html(<NotFoundPage />, 404);
    const [updated, d] = await Promise.all([lastUpdated(c.env.DB), getCouncilDetail(c.env.DB, id)]);
    if (!d) return c.html(<NotFoundPage />, 404);
    const related = await findRelatedBillsAndLaws(c.env.DB, relatedSearchTerms(d));
    return c.html(<CouncilPage updated={updated} d={d} bills={related.bills} laws={related.laws} />);
  });
}
