/**
 * 審議会・会議体の動きの抽出。
 * - 省庁発表(RSS)のタイトルから、会議体名(上位からの階層)・回次・種別・開催日を取り出す
 * - RSS に出てこない重要会議体(法制審議会・経済財政諮問会議・税制調査会)の開催一覧ページを解析する
 */
import { parseWarekiDate, stripTags } from "./text";

/** 会議体の動きの種別 */
export type CouncilEventKind =
  | "toshin" // 答申
  | "report" // 報告書
  | "interim" // 中間とりまとめ
  | "minutes" // 議事録
  | "summary" // 議事要旨
  | "materials" // 資料
  | "notice" // 開催案内
  | "meeting" // 会議(開催一覧ページ由来。資料・議事録へのリンク)
  | "other";

export const COUNCIL_EVENT_LABEL: Record<CouncilEventKind, string> = {
  toshin: "答申",
  report: "報告書",
  interim: "中間とりまとめ",
  minutes: "議事録",
  summary: "議事要旨",
  materials: "資料",
  notice: "開催案内",
  meeting: "会議",
  other: "その他",
};

/** 答申・報告書・中間とりまとめは政策の節目として目立たせる */
export const MILESTONE_KINDS: ReadonlySet<CouncilEventKind> = new Set(["toshin", "report", "interim"]);

export interface CouncilMention {
  /** 上位からの会議体名(例: ["関税・外国為替等審議会", "外国為替等分科会"]) */
  path: string[];
  /** 回次(第◯回) */
  session: number | null;
  kind: CouncilEventKind;
  /** タイトル中の開催日(年が書かれていない場合は参照日から推定。参照日がなければ null) */
  heldOn: string | null;
}

/** 重要な会議体(上位の会議体名で判定) */
export const IMPORTANT_COUNCILS: { name: string; ministry: string }[] = [
  { name: "経済財政諮問会議", ministry: "内閣府" },
  { name: "規制改革推進会議", ministry: "内閣府" },
  { name: "税制調査会", ministry: "内閣府" },
  { name: "男女共同参画会議", ministry: "内閣府" },
  { name: "消費者委員会", ministry: "内閣府" },
  { name: "食品安全委員会", ministry: "内閣府" },
  { name: "新しい資本主義実現会議", ministry: "内閣官房" },
  { name: "全世代型社会保障構築会議", ministry: "内閣官房" },
  { name: "デジタル行財政改革会議", ministry: "内閣官房" },
  { name: "法制審議会", ministry: "法務省" },
  { name: "社会保障審議会", ministry: "厚生労働省" },
  { name: "労働政策審議会", ministry: "厚生労働省" },
  { name: "中央社会保険医療協議会", ministry: "厚生労働省" },
  { name: "厚生科学審議会", ministry: "厚生労働省" },
  { name: "中央最低賃金審議会", ministry: "厚生労働省" },
  { name: "中央教育審議会", ministry: "文部科学省" },
  { name: "科学技術・学術審議会", ministry: "文部科学省" },
  { name: "金融審議会", ministry: "金融庁" },
  { name: "財政制度等審議会", ministry: "財務省" },
  { name: "関税・外国為替等審議会", ministry: "財務省" },
  { name: "産業構造審議会", ministry: "経済産業省" },
  { name: "総合資源エネルギー調査会", ministry: "経済産業省" },
  { name: "情報通信審議会", ministry: "総務省" },
  { name: "地方制度調査会", ministry: "総務省" },
  { name: "地方財政審議会", ministry: "総務省" },
  { name: "衆議院議員選挙区画定審議会", ministry: "総務省" },
  { name: "食料・農業・農村政策審議会", ministry: "農林水産省" },
  { name: "社会資本整備審議会", ministry: "国土交通省" },
  { name: "交通政策審議会", ministry: "国土交通省" },
  { name: "中央環境審議会", ministry: "環境省" },
  { name: "こども家庭審議会", ministry: "こども家庭庁" },
];

const IMPORTANT_NAMES = new Set(IMPORTANT_COUNCILS.map((c) => c.name));

export function isImportantCouncil(rootName: string): boolean {
  return IMPORTANT_NAMES.has(rootName);
}

/** 上位の会議体名が省略されがちな分科会・部会(発表タイトルに親が書かれないもの) */
export const KNOWN_PARENTS: Record<string, string> = {
  財政投融資分科会: "財政制度等審議会",
  財政制度分科会: "財政制度等審議会",
  学術分科会: "科学技術・学術審議会",
  宇宙開発利用部会: "科学技術・学術審議会",
  産業連携・地域振興部会: "科学技術・学術審議会",
  研究計画・評価分科会: "科学技術・学術審議会",
  介護給付費分科会: "社会保障審議会",
  医薬品等安全対策部会: "薬事審議会",
};

/** 括弧内にあっても会議体名ではない語(開催形式) */
const MEETING_FORMAT_RE = /(?:Web|WEB|ウェブ|オンライン|ハイブリッド|書面|テレビ|持ち回り)\s*(?:会議|開催)?|ペーパーレス/u;

// 会議体名の末尾になる語。長いもの・特殊なものを先に置く(同じ位置で先に一致した方が採用される)
const SUFFIXES = [
  "諮問会議", "推進会議", "実現会議", "構築会議", "改革会議", "有識者会議", "検討会議", "合同会議", "専門家会議",
  "審議会", "調査会", "専門調査会", "分科会", "小委員会", "専門委員会", "特別委員会", "委員会", "部会",
  "検討会", "懇談会", "研究会", "協議会", "審査会", "作業班", "ワーキング・グループ", "ワーキンググループ",
  "タスクフォース", "会議",
];
const SUFFIX_RE_SRC = SUFFIXES.join("|");
const TOKEN_RE = new RegExp(`(.+?(?:${SUFFIX_RE_SRC}))`, "gu");
const ENDS_WITH_SUFFIX = new RegExp(`(?:${SUFFIX_RE_SRC})$`, "u");

const KANJI_DIGITS: Record<string, number> = { 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 「12」「十二」「百二十三」などを数値にする */
export function parseJapaneseNumber(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s);
  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (ch in KANJI_DIGITS) current = KANJI_DIGITS[ch]!;
    else if (ch === "十" || ch === "百" || ch === "千") {
      const unit = ch === "十" ? 10 : ch === "百" ? 100 : 1000;
      total += (current || 1) * unit;
      current = 0;
    } else return null;
  }
  return total + current || null;
}

const SESSION_RE = /[((【]?\s*第\s*([0-9]+|[〇一二三四五六七八九十百千]+)\s*回(?:会議|会合)?\s*[))】]?/gu;

/** 種別の判定(優先順位の高いものから) */
function detectKind(title: string): CouncilEventKind {
  if (/答申/.test(title)) return "toshin";
  if (/報告書/.test(title)) return "report";
  if (/中間(?:とりまとめ|取りまとめ|取まとめ|整理|報告)/.test(title)) return "interim";
  if (/議事録/.test(title)) return "minutes";
  if (/議事要旨|議事概要|議事の要点/.test(title)) return "summary";
  if (/資料/.test(title)) return "materials";
  if (/開催/.test(title)) return "notice";
  return "other";
}

/** 日付(月日、または年月日)を含む括弧書き */
const DATE_PAREN_RE =
  /[((【]\s*((?:令和|平成)\s*(?:元|\d+)\s*年\s*|\d{4}\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日[^))】]*[))】]/u;

/** 年なしの日付を、参照日に最も近い年で補う */
function resolveDate(yearPart: string | undefined, month: number, day: number, refDate?: string): string | null {
  let year: number | null = null;
  if (yearPart) {
    const y = yearPart.replace(/\s/g, "");
    if (/^\d{4}年$/.test(y)) year = Number(y.slice(0, 4));
    else {
      const iso = parseWarekiDate(`${y}${month}月${day}日`);
      if (iso) return iso;
    }
  }
  if (year === null) {
    if (!refDate) return null;
    const ref = Date.parse(`${refDate}T00:00:00Z`);
    const base = Number(refDate.slice(0, 4));
    let best: number | null = null;
    for (const y of [base - 1, base, base + 1]) {
      const t = Date.UTC(y, month - 1, day);
      if (best === null || Math.abs(t - ref) < Math.abs(Date.UTC(best, month - 1, day) - ref)) best = y;
    }
    year = best;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** 末尾から取り除く定型句(繰り返し適用する) */
const TRAILING_PATTERNS: RegExp[] = [
  /(?:を|の)?\s*(?:開催について|開催いたします|開催します|開催案内|開催情報(?:と資料)?|開催)\s*(?:について)?\s*(?:を?公表しました|を?掲載しました|をお知らせします)?$/u,
  /(?:の)?\s*(?:配付資料|配布資料|会議資料|資料)\s*(?:を掲載しました|を公表しました|について|の掲載について)?$/u,
  /(?:の)?\s*(?:議事録|議事要旨|議事概要|議事の要点)\s*(?:を掲載しました|について)?$/u,
  /(?:の)?\s*(?:答申|報告書|中間とりまとめ|中間取りまとめ|中間整理|中間報告)\s*(?:について|を公表しました|の公表について|を掲載しました)?$/u,
  /(?:について)?\s*(?:を?公表しました|を?掲載しました|をお知らせします)$/u,
  /(?:における|の)主な意見$/u,
  /について$/u,
  /[・、,。.\s]+$/u,
];

/**
 * 省庁発表のタイトルから会議体の動きを取り出す。会議体の発表でなければ null。
 * @param refDate 発表日(年が書かれていない開催日の推定に使う)
 */
export function extractCouncil(title: string, refDate?: string): CouncilMention | null {
  let s = title.normalize("NFKC").replace(/[　\s]+/g, " ").trim();
  // 金融庁の RSS の「その他,」「国際関係,」などの分類
  s = s.replace(/^[^,、\s]{2,6},/u, "");
  const kind = detectKind(s);

  // 開催日(括弧書き、または先頭の「2026年10月26日」)
  let heldOn: string | null = null;
  const dm = s.match(DATE_PAREN_RE);
  if (dm) heldOn = resolveDate(dm[1], Number(dm[2]), Number(dm[3]), refDate);
  const lead = s.match(/^((?:令和|平成)\s*(?:元|\d+)\s*年\s*|\d{4}\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日\s+/u);
  if (lead) {
    heldOn ??= resolveDate(lead[1], Number(lead[2]), Number(lead[3]), refDate);
    s = s.slice(lead[0].length);
  }

  // 回次(最初のもの)
  let session: number | null = null;
  for (const m of s.matchAll(SESSION_RE)) {
    session = parseJapaneseNumber(m[1]!);
    break;
  }

  s = s
    .replace(SESSION_RE, " ")
    .replace(/(?:令和|平成)\s*(?:元|\d+)\s*年度/gu, " ")
    .replace(/「|」|『|』/gu, " ");
  // 括弧書き: 会議体名なら区切りとして残し、それ以外(日付・ペーパーレス・資料など)は除く
  // 名前の途中の括弧書き(「刑事法(犯罪被害者関係)部会」)は名前の一部として残す
  s = s.replace(/[((【]([^))】]*)[))】]/gu, (all, inner: string, offset: number, whole: string) => {
    const t = inner.trim();
    if (ENDS_WITH_SUFFIX.test(t) && !/^\d/.test(t) && !MEETING_FORMAT_RE.test(t)) return ` ${t} `;
    const prev = whole[offset - 1] ?? "";
    const next = whole[offset + all.length] ?? "";
    const isJa = (c: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(c);
    const informational = /\d|開催|資料|議事|会議|ペーパーレス|持ち回り|案内/u.test(t);
    return isJa(prev) && isJa(next) && !informational && !all.startsWith("【") ? `(${t})` : " ";
  });
  s = s.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 6; i++) {
    const before = s;
    for (const re of TRAILING_PATTERNS) s = s.replace(re, "").trim();
    if (s === before) break;
  }
  if (!s) return null;

  // 空白で区切った語を順に連結し、会議体名で終わるところで区切る(「CISPR D作業班」のように名前に空白を含むものがある)
  const path: string[] = [];
  let buf = "";
  for (const chunk of s.split(" ")) {
    if (!chunk) continue;
    buf = buf ? `${buf} ${chunk}` : chunk;
    if (!ENDS_WITH_SUFFIX.test(buf)) continue;
    const tokens = buf.match(TOKEN_RE);
    if (!tokens || tokens.join("") !== buf) return null;
    for (const t of tokens) {
      // 日本語に挟まれた空白は詰める(英字どうしの空白は残す)
      path.push(t.trim().replace(/^[・、]+/u, "").replace(/(?<=[^\x00-\x7F]) | (?=[^\x00-\x7F])/gu, ""));
    }
    buf = "";
  }
  if (buf) return null; // 会議体名で終わらない語が残る → 会議体の発表ではない
  if (path.length === 0 || path.length > 6) return null;
  if (path.length === 1 && /^第\d/.test(path[0]!)) return null;
  if (path.some((p) => p.length < 3 || /について|しました|します/.test(p))) return null;

  const parent = KNOWN_PARENTS[path[0]!];
  if (parent) path.unshift(parent);
  return { path, session, kind, heldOn };
}

/** 会議体の ID(上位からの完全名から決まる) */
export async function councilIdFor(path: string[]): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(path.join(" ")));
  return "cn_" + [...new Uint8Array(buf)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- RSS に出てこない重要会議体の開催一覧ページ ----

export interface ExternalCouncilEvent {
  path: string[];
  session: number | null;
  heldOn: string | null;
  kind: CouncilEventKind;
  title: string;
  url: string;
  agenda: string | null;
}

export interface ExternalCouncilSource {
  id: "moj_housei" | "keizai_shimon" | "zeicho";
  ministry: string;
  /** 一覧ページ(fetch する URL) */
  url: (now: Date) => string;
}

export const EXTERNAL_COUNCIL_SOURCES: ExternalCouncilSource[] = [
  { id: "moj_housei", ministry: "法務省", url: () => "https://www.moj.go.jp/shingikai_index.html" },
  {
    id: "keizai_shimon",
    ministry: "内閣府",
    url: (now) => `https://www5.cao.go.jp/keizai-shimon/kaigi/minutes/${new Date(now.getTime() + 9 * 3600_000).getUTCFullYear()}/index.html`,
  },
  { id: "zeicho", ministry: "内閣府", url: () => "https://www.cao.go.jp/zei-cho/gijiroku/zeicho/index.html" },
];

const abs = (href: string, base: string) => new URL(href.replace(/&amp;/g, "&"), base).toString();

/**
 * 法務省「審議会」ページから、法制審議会の総会・部会のページを取り出す。
 * 戻り値の path は ["法制審議会"](総会)または ["法制審議会", "<部会名>"]。
 */
export function parseMojCouncilIndex(html: string, baseUrl: string): { path: string[]; url: string }[] {
  const out = new Map<string, { path: string[]; url: string }>();
  for (const m of html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/giu)) {
    const text = stripTags(m[2]!).normalize("NFKC");
    const mm = text.match(/^法制審議会\s*[-ー－―]\s*(.+)$/u);
    if (!mm) continue;
    const sub = mm[1]!.trim();
    const path = sub === "総会" ? ["法制審議会"] : ["法制審議会", sub];
    const url = abs(m[1]!, baseUrl);
    out.set(url, { path, url });
  }
  return [...out.values()];
}

/** 法制審議会の総会・部会ページから、各回の会議(第◯回会議(令和◯年◯月◯日開催))を取り出す */
export function parseMojCouncilPage(html: string, baseUrl: string, path: string[]): ExternalCouncilEvent[] {
  const out: ExternalCouncilEvent[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/giu)) {
    const text = stripTags(m[2]!).normalize("NFKC");
    const mm = text.match(/第\s*(\d+)\s*回\s*(?:会議|総会)?\s*\(\s*((?:令和|平成)\s*(?:元|\d+)\s*年\s*\d+\s*月\s*\d+\s*日)\s*開催\s*\)/u);
    if (!mm) continue;
    const url = abs(m[1]!, baseUrl);
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({
      path,
      session: Number(mm[1]),
      heldOn: parseWarekiDate(mm[2]!),
      kind: "meeting",
      title: text.replace(/^\s+/, ""),
      url,
      agenda: null,
    });
  }
  return out;
}

/** 経済財政諮問会議の年別「会議結果」ページ */
export function parseKeizaiShimon(html: string, baseUrl: string): ExternalCouncilEvent[] {
  const out: ExternalCouncilEvent[] = [];
  for (const row of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const r = row[1]!;
    const head = stripTags(r.match(/<th[^>]*>([\s\S]*?)<\/th>/iu)?.[1] ?? "").normalize("NFKC");
    const sm = head.match(/第\s*(\d+)\s*回\s*経済財政諮問会議/u);
    const dm = head.match(/(令和\s*(?:元|\d+)\s*年\s*\d+\s*月\s*\d+\s*日)/u);
    if (!sm || !dm) continue;
    const link = r.match(/<a\s[^>]*href="([^"]+)"[^>]*>\s*会議資料\s*<\/a>/iu)?.[1];
    if (!link) continue;
    const items = [...r.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/giu)].map((x) => stripTags(x[1]!)).filter(Boolean);
    out.push({
      path: ["経済財政諮問会議"],
      session: Number(sm[1]),
      heldOn: parseWarekiDate(dm[1]!),
      kind: "meeting",
      title: `第${sm[1]}回経済財政諮問会議`,
      url: abs(link, baseUrl),
      agenda: items.length ? items.join(" / ") : null,
    });
  }
  return out;
}

/** 税制調査会(政府税調)の「総会」一覧ページ */
export function parseZeicho(html: string, baseUrl: string): ExternalCouncilEvent[] {
  const out: ExternalCouncilEvent[] = [];
  for (const row of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const cells = [...row[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/giu)].map((c) => c[1]!);
    if (cells.length < 3) continue;
    const date = stripTags(cells[0]!).normalize("NFKC").replace(/\s/g, "");
    const dm = date.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
    const sm = stripTags(cells[1]!).normalize("NFKC").match(/第\s*(\d+)\s*回/);
    if (!dm || !sm) continue;
    const heldOn = `${dm[1]}-${dm[2]!.padStart(2, "0")}-${dm[3]!.padStart(2, "0")}`;
    const materials = row[1]!.match(/<a\s[^>]*href="([^"]+)"[^>]*>\s*会議資料/iu)?.[1];
    const minutes = row[1]!.match(/<a\s[^>]*href="([^"]+)"[^>]*>\s*議事録/iu)?.[1];
    const link = materials ?? minutes;
    if (!link) continue;
    const agenda = stripTags(cells[2]!).replace(/^・\s*/, "").replace(/\s*・\s*/g, " / ") || null;
    out.push({
      path: ["税制調査会"],
      session: Number(sm[1]),
      heldOn,
      kind: "meeting",
      title: `税制調査会 総会 第${sm[1]}回(${dm[1]}年${dm[2]}月${dm[3]}日)`,
      url: abs(link, baseUrl),
      agenda,
    });
  }
  return out;
}
