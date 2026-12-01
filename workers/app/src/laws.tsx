/**
 * 法律ページ(/laws、/laws/:id)。
 * 過去は「法律」を軸に見せる。AI は使わず、e-Gov 法令と国会の議案データだけで自動生成する。
 */
import { amendmentTypeLabel, egovLawPageUrl, lawRevisionsUrl, parseLawRevisions } from "@kokkai-watch/core";
import type { Hono } from "hono";
import { upsertRevisions } from "./collector/jobs/laws";
import { lastUpdated, type Env } from "./db";
import { formatDay, Layout } from "./layout";
import {
  getLaw,
  lawCategories,
  lawRevisions,
  lawsByCategory,
  linkedBills,
  pendingBillsMentioning,
  recentlyAmendedLaws,
  searchLaws,
  storiesMentioning,
  type LawRevisionRow,
  type LawRow,
  type LinkedBill,
  type PendingBillRow,
  type RelatedStoryRow,
} from "./lawsDb";

const LAW_ID_RE = /^[0-9A-Za-z_]{6,40}$/;

/** 例:「衆法 第221回 1号」 */
function billLabel(kind: string, session: number, number: number): string {
  return `${kind} 第${session}回 ${number}号`;
}

function abbrevs(law: LawRow): string[] {
  return (law.abbrev ?? "")
    .split(/[,、]/)
    .map((s) => s.replace(/[\s　].*$/, "").trim())
    .filter((s) => s.length >= 2);
}

function LawRowItem({ law }: { law: LawRow }) {
  const ab = abbrevs(law)[0];
  return (
    <li>
      <a class="row" href={`/laws/${law.id}`}>
        <div class="t">
          {law.title}
          {ab && ab !== law.title && <span style="font-weight:400;color:var(--muted)">({ab})</span>}
        </div>
        <div class="s">
          {law.category && <span class="chip">{law.category}</span>}
          {law.repealed ? <span class="chip rejected">廃止・失効</span> : null}
          <span>{law.law_num}</span>
          {law.latest_amendment_date && <span>最終改正 {formatDay(law.latest_amendment_date, true)}</span>}
        </div>
      </a>
    </li>
  );
}

export function LawsPage(p: {
  updated: string | null;
  q: string;
  category: string;
  laws: LawRow[];
  categories: { category: string; n: number }[];
  mode: "search" | "category" | "recent";
}) {
  const heading =
    p.mode === "search" ? `「${p.q}」の検索結果` : p.mode === "category" ? `分野: ${p.category}` : "最近改正された法律";
  return (
    <Layout
      tab="laws"
      title={p.mode === "search" ? `${p.q} の検索結果 - 法律` : p.mode === "category" ? `${p.category}の法律` : "法律"}
      updated={p.updated}
      description="日本の法律を、成立と改正の歴史から見る。e-Gov 法令と国会の議案情報から自動で作成しています。"
    >
      <h1>法律</h1>
      <p class="lead">いつ・どの国会で・どう改正されてきたのかを、法律ごとにたどれます。</p>
      <p class="lead" style="margin-top:-4px">
        法案になる前の議論は <a href="/councils">審議会・会議体の動き</a> で追えます。
      </p>
      <form method="get" action="/laws" role="search" style="display:flex;gap:8px;margin:0 0 12px">
        <input
          type="search"
          name="q"
          value={p.q}
          placeholder="法律名・略称で検索(例: 刑法、入管法)"
          aria-label="法律名・略称で検索"
          style="flex:1;min-width:0;font:inherit;font-size:16px;padding:10px 12px;border-radius:12px;border:1px solid var(--line);background:var(--surface);color:var(--text)"
        />
        <button
          type="submit"
          style="font:inherit;font-weight:600;padding:10px 16px;border-radius:12px;border:1px solid var(--text);background:var(--text);color:var(--bg)"
        >
          検索
        </button>
      </form>
      <div class="tabs" aria-label="分野">
        <a href="/laws" class={p.mode === "recent" ? "on" : ""}>
          最近の改正
        </a>
        {p.categories.slice(0, 40).map((c) => (
          <a href={`/laws?category=${encodeURIComponent(c.category)}`} class={p.category === c.category ? "on" : ""}>
            {c.category}
          </a>
        ))}
      </div>
      <h2>{heading}</h2>
      {p.laws.length ? (
        <ul class="list">
          {p.laws.map((l) => (
            <LawRowItem law={l} />
          ))}
        </ul>
      ) : (
        <p class="empty">
          {p.mode === "search" ? "該当する法律が見つかりません" : "法律のデータを準備中です。しばらくしてからご覧ください"}
        </p>
      )}
      <p class="note">出典: e-Gov 法令検索(デジタル庁)。改正の履歴は e-Gov に登録されている範囲(おおむね平成29年以降)です。</p>
    </Layout>
  );
}

function VotesSummary({ votes }: { votes: LinkedBill["votes"] }) {
  if (!votes.length) return null;
  return (
    <span>
      {votes.map((v) => `${v.house.slice(0, 1)} ${formatDay(v.date, true)} ${v.result ?? ""}`.trim()).join(" / ")}
    </span>
  );
}

export function LawPage(p: {
  updated: string | null;
  law: LawRow;
  revisions: LawRevisionRow[];
  bills: LinkedBill[];
  pending: PendingBillRow[];
  stories: RelatedStoryRow[];
  revisionsAvailable: boolean;
}) {
  const { law } = p;
  const egovUrl = egovLawPageUrl(law.id);
  const ab = abbrevs(law);
  // 改正法令番号 → 対応する法案(同じ番号の改正は1つの法案から)
  const billByNum = new Map<string, LinkedBill>();
  for (const b of p.bills) if (b.promulgated_law_num) billByNum.set(b.promulgated_law_num, b);
  const enactingBill = p.bills.find((b) => b.relation === "enacts");
  // 同じ改正法令による複数の版(施行日違い)は1行にまとめる
  const seen = new Set<string>();
  const timeline = p.revisions.filter((r) => {
    const key = r.amendment_law_num ?? r.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const description = `${law.title}(${law.law_num})の成立と改正の歴史。${
    timeline.length ? `直近の改正は${law.latest_amendment_date ? formatDay(law.latest_amendment_date, true) : ""}。` : ""
  }改正ごとの国会審議へのリンク付き。`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Legislation",
    name: law.title,
    alternateName: ab.length ? ab : undefined,
    legislationIdentifier: law.law_num,
    legislationDate: law.promulgation_date ?? undefined,
    legislationJurisdiction: "JP",
    legislationLegalForce: law.repealed ? "NotInForce" : "InForce",
    url: egovUrl,
    dateModified: law.latest_amendment_date ?? undefined,
  };
  return (
    <Layout tab="laws" title={law.title} updated={p.updated} description={description} jsonLd={jsonLd}>
      <h1>{law.title}</h1>
      <div class="s" style="display:flex;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--muted)">
        {law.category && <span class="chip">{law.category}</span>}
        {law.repealed ? <span class="chip rejected">廃止・失効</span> : <span class="chip passed">現行</span>}
        {ab.map((a) => (
          <span class="chip">略称 {a}</span>
        ))}
      </div>

      <h2>基本情報</h2>
      <div class="card">
        <dl class="kv">
          <dt>法令番号</dt>
          <dd>{law.law_num}</dd>
          {law.promulgation_date && (
            <>
              <dt>公布日</dt>
              <dd>{formatDay(law.promulgation_date, true)}</dd>
            </>
          )}
          {law.latest_amendment_date && (
            <>
              <dt>最終改正</dt>
              <dd>{formatDay(law.latest_amendment_date, true)}</dd>
            </>
          )}
          {enactingBill && (
            <>
              <dt>成立した法案</dt>
              <dd>
                <a href={`/bills/${enactingBill.id}`}>
                  {billLabel(enactingBill.kind, enactingBill.session, enactingBill.number)}
                </a>
              </dd>
            </>
          )}
        </dl>
        <a class="btn" href={egovUrl} target="_blank" rel="noopener">
          条文を読む(e-Gov 法令検索)↗
        </a>
      </div>

      {p.pending.length > 0 && (
        <>
          <h2>現在審議中の改正案</h2>
          <ul class="list">
            {p.pending.map((b) => (
              <li>
                <a class="row" href={`/bills/${b.id}`}>
                  <div class="t">{b.title}</div>
                  <div class="s">
                    <span class="chip pending">{b.status_text}</span>
                    <span>{billLabel(b.kind, b.session, b.number)}</span>
                  </div>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}

      {p.stories.length > 0 && (
        <>
          <h2>関連する特集</h2>
          <ul class="list">
            {p.stories.map((s) => (
              <li>
                <a class="row" href={`/stories/${s.slug}`}>
                  <div class="t">{s.title}</div>
                  <div class="s">
                    <span class="chip">特集</span>
                  </div>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>改正の年表</h2>
      {timeline.length ? (
        <div class="card">
          <ul class="events">
            {timeline.map((r) => {
              const bill = r.amendment_law_num ? billByNum.get(r.amendment_law_num) : undefined;
              const isNew = r.amendment_type === "1";
              return (
                <li>
                  <div class="d">{r.amendment_promulgate_date ? `${formatDay(r.amendment_promulgate_date, true)} 公布` : "公布日不明"}</div>
                  <div style="font-weight:600">
                    {isNew ? "制定" : r.amendment_law_title ?? amendmentTypeLabel(r.amendment_type)}
                  </div>
                  <div class="s" style="font-size:13px;color:var(--muted);display:flex;gap:8px;flex-wrap:wrap">
                    <span>{amendmentTypeLabel(r.amendment_type)}</span>
                    {r.amendment_law_num && <span>{r.amendment_law_num}</span>}
                    {r.amendment_enforcement_date && <span>施行 {formatDay(r.amendment_enforcement_date, true)}</span>}
                  </div>
                  {bill && (
                    <div style="margin-top:4px;font-size:14px">
                      <a href={`/bills/${bill.id}`}>国会審議を見る({billLabel(bill.kind, bill.session, bill.number)})</a>
                      <div class="s" style="font-size:13px;color:var(--muted)">
                        <VotesSummary votes={bill.votes} />
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <p class="empty">
          {p.revisionsAvailable ? "e-Gov に改正履歴が登録されていません" : "改正履歴を取得できませんでした。時間をおいて再度ご覧ください"}
        </p>
      )}
      <p class="note">
        出典: e-Gov 法令検索(デジタル庁)、衆議院「議案情報」。改正の履歴は e-Gov に登録されている範囲(おおむね平成29年以降)です。
        国会審議へのリンクは、法案の公布日と法律番号が一致したものです。
      </p>
    </Layout>
  );
}

export function registerLawRoutes(app: Hono<{ Bindings: Env }>): void {
  app.get("/laws", async (c) => {
    const db = c.env.DB;
    const q = (c.req.query("q") ?? "").slice(0, 60).trim();
    const category = (c.req.query("category") ?? "").slice(0, 30).trim();
    const mode = q ? "search" : category ? "category" : "recent";
    const [updated, categories, laws] = await Promise.all([
      lastUpdated(db),
      lawCategories(db),
      mode === "search" ? searchLaws(db, q) : mode === "category" ? lawsByCategory(db, category) : recentlyAmendedLaws(db, 30),
    ]);
    return c.html(<LawsPage {...{ updated, q, category, laws, categories, mode }} />);
  });

  app.get("/laws/:id", async (c) => {
    const id = c.req.param("id");
    const db = c.env.DB;
    if (!LAW_ID_RE.test(id)) return c.notFound();
    const law = await getLaw(db, id);
    if (!law) return c.notFound();

    // 改正履歴が未取得なら、その場で e-Gov から取得して保存する(定期収集を待たずに表示できるように)
    let revisionsAvailable = true;
    if (!law.revisions_fetched_at) {
      try {
        const res = await fetch(lawRevisionsUrl(id), {
          headers: { "User-Agent": "kokkai-watch/0.1" },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { revisions } = parseLawRevisions(await res.json());
        await upsertRevisions({ DB: db }, revisions);
        await db.prepare("UPDATE laws SET revisions_fetched_at = ? WHERE id = ?").bind(new Date().toISOString(), id).run();
      } catch (e) {
        console.warn(`law revisions fetch failed: ${id}: ${e instanceof Error ? e.message : e}`);
        revisionsAvailable = false;
      }
    }

    const names = [law.title, ...abbrevs(law)];
    const [updated, revisions, bills, pending, stories] = await Promise.all([
      lastUpdated(db),
      lawRevisions(db, id),
      linkedBills(db, id),
      pendingBillsMentioning(db, law.title),
      storiesMentioning(db, names),
    ]);
    return c.html(<LawPage {...{ updated, law, revisions, bills, pending, stories, revisionsAvailable }} />);
  });
}
