/**
 * kokkai-watch
 * 画面(SSR)と公開 API を返し、Cron Triggers で一次資料を定期収集する Worker。
 */
import { Hono } from "hono";
import {
  currentSession,
  getBill,
  lastUpdated,
  listBills,
  recentAnnouncements,
  recentMeetings,
  timeline,
  type BillFilter,
  type Env,
  type TimelineKind,
} from "./db";
import { handleManualRun, handleScheduled } from "./collector";
import { listPublishedStories } from "./storiesDb";
import { ingestApp } from "./ingest";
import { registerCouncilRoutes } from "./councils";
import { loadDietSummary, registerDietRoutes } from "./diet";
import { registerLawRoutes } from "./laws";
import { lawsForBill } from "./lawsDb";
import { registerStoryRoutes } from "./stories";
import { AboutPage, BillPage, BillsPage, HomePage, NotFoundPage, TimelinePage } from "./pages";

export { BackfillRunner } from "./backfill";

const app = new Hono<{ Bindings: Env }>();

const isDate = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const billFilter = (s: string | undefined): BillFilter => (s === "passed" || s === "all" ? s : "pending");
const timelineKind = (s: string | undefined): TimelineKind =>
  s === "bill" || s === "meeting" || s === "announcement" ? s : "all";

// 画面は数分キャッシュ(データの更新は最短でも1時間ごと)
app.use("*", async (c, next) => {
  await next();
  // 認証つきの API は共有キャッシュに載せない
  if (c.req.path.startsWith("/ingest/") || c.req.path.startsWith("/admin/")) {
    c.res.headers.set("Cache-Control", "no-store");
    return;
  }
  if (c.req.method === "GET" && c.res.status === 200 && !c.res.headers.has("Cache-Control")) {
    c.res.headers.set("Cache-Control", "public, max-age=300");
  }
});

app.get("/", async (c) => {
  const db = c.env.DB;
  const [updated, pending, passed, meetings, announcements, stories, diet] = await Promise.all([
    lastUpdated(db),
    listBills(db, "pending", undefined, 8),
    listBills(db, "passed", undefined, 5),
    recentMeetings(db, 6),
    recentAnnouncements(db, 8),
    listPublishedStories(db, 3),
    loadDietSummary(db),
  ]);
  return c.html(<HomePage {...{ updated, pending, passed, meetings, announcements, stories, diet }} />);
});

/** ?session=211 のような国会回次の指定(省略時は今国会) */
const sessionParam = (s: string | undefined): number | undefined => {
  const n = Number(s);
  return Number.isInteger(n) && n > 0 && n < 1000 ? n : undefined;
};

app.get("/bills", async (c) => {
  const session = sessionParam(c.req.query("session"));
  // 過去の国会は既定で「すべて」(審議中の法案はほとんどないため)
  const filter = c.req.query("status") ? billFilter(c.req.query("status")) : session ? "all" : "pending";
  const kind = c.req.query("kind") || undefined;
  const [updated, bills, current] = await Promise.all([
    lastUpdated(c.env.DB),
    listBills(c.env.DB, filter, kind, 300, session),
    currentSession(c.env.DB),
  ]);
  return c.html(<BillsPage {...{ updated, filter, kind, bills, session, current }} />);
});

app.get("/bills/:id", async (c) => {
  const [updated, data] = await Promise.all([lastUpdated(c.env.DB), getBill(c.env.DB, c.req.param("id"))]);
  if (!data) return c.html(<NotFoundPage />, 404);
  const laws = await lawsForBill(c.env.DB, data.bill.id, data.bill.title);
  return c.html(<BillPage updated={updated} bill={data.bill} events={data.events} laws={laws} />);
});

app.get("/timeline", async (c) => {
  const kind = timelineKind(c.req.query("kind"));
  const before = c.req.query("before");
  const [updated, t] = await Promise.all([
    lastUpdated(c.env.DB),
    timeline(c.env.DB, { kind, before: isDate(before) ? before : undefined, days: kind === "all" ? 3 : 7 }),
  ]);
  return c.html(<TimelinePage updated={updated} kind={kind} items={t.items} nextBefore={t.nextBefore} />);
});

registerStoryRoutes(app);
registerDietRoutes(app);
registerLawRoutes(app);
registerCouncilRoutes(app);

app.get("/about", async (c) => c.html(<AboutPage updated={await lastUpdated(c.env.DB)} />));

// ---- 公開 API(JSON) ----
app.get("/api/bills", async (c) => {
  const session = sessionParam(c.req.query("session"));
  const status = c.req.query("status");
  const bills = await listBills(
    c.env.DB,
    status ? billFilter(status) : session ? "all" : "pending",
    c.req.query("kind") || undefined,
    300,
    session,
  );
  return c.json({ bills });
});

app.get("/api/bills/:id", async (c) => {
  const data = await getBill(c.env.DB, c.req.param("id"));
  return data ? c.json(data) : c.json({ error: "not found" }, 404);
});

app.get("/api/timeline", async (c) => {
  const before = c.req.query("before");
  const t = await timeline(c.env.DB, {
    kind: timelineKind(c.req.query("kind")),
    before: isDate(before) ? before : undefined,
    days: 7,
    ministry: c.req.query("ministry") || undefined,
  });
  return c.json(t);
});

app.get("/healthz", (c) => c.text("ok"));

// Muse(AI)向けの投稿 API
app.route("/ingest/v1", ingestApp);

app.post("/admin/run/:job", (c) => handleManualRun(c.req.raw, c.env, c.req.param("job")));

app.notFound((c) => c.html(<NotFoundPage />, 404));

app.onError((err, c) => {
  console.error(err);
  return c.text("エラーが発生しました。時間をおいて再度お試しください。", 500);
});

export default {
  fetch: app.fetch,
  async scheduled(event, env, ctx) {
    ctx.waitUntil(handleScheduled(event, env));
  },
} satisfies ExportedHandler<Env>;
