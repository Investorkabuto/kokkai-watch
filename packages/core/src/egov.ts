/**
 * e-Gov 法令 API v2 のクライアント・パーサと、法令番号(漢数字)の組み立て。
 * https://laws.e-gov.go.jp/api/2/
 *
 * 注意: e-Gov の改正履歴(law_revisions)は、e-Gov 法令検索に版が登録されている範囲
 * (おおむね平成29年以降)に限られる。それより前の改正は含まれない。
 */

export const EGOV_API_BASE = "https://laws.e-gov.go.jp/api/2";

/** 法令一覧の URL(limit は最大 1000 程度まで確認済み) */
export function lawListUrl(params: { lawType?: string; limit?: number; offset?: number }): string {
  const q = new URLSearchParams({
    law_type: params.lawType ?? "Act",
    limit: String(params.limit ?? 1000),
    offset: String(params.offset ?? 0),
  });
  return `${EGOV_API_BASE}/laws?${q}`;
}

/** 1つの法令の改正履歴(全版)の URL */
export function lawRevisionsUrl(lawId: string): string {
  return `${EGOV_API_BASE}/law_revisions/${encodeURIComponent(lawId)}`;
}

/** e-Gov 法令検索の条文ページ */
export function egovLawPageUrl(lawId: string): string {
  return `https://laws.e-gov.go.jp/law/${encodeURIComponent(lawId)}`;
}

/** e-Gov の amendment_type の表示名(実データで確認した値: 1, 3, 8) */
export const AMENDMENT_TYPE_LABEL: Record<string, string> = {
  "1": "新規制定",
  "3": "一部改正",
  "8": "廃止",
};

export function amendmentTypeLabel(code: string | null | undefined): string {
  if (!code) return "改正";
  return AMENDMENT_TYPE_LABEL[code] ?? "改正";
}

export interface EgovLaw {
  id: string;
  title: string;
  titleKana: string | null;
  abbrev: string | null;
  lawNum: string;
  lawType: string;
  category: string | null;
  promulgationDate: string | null;
  latestAmendmentDate: string | null;
  /** e-Gov 側の更新日時(UTC の ISO 8601 に正規化) */
  egovUpdated: string | null;
  repealed: boolean;
}

export interface EgovRevision {
  id: string;
  lawId: string;
  /** その版の法令名(題名が変わることがある) */
  lawTitle: string | null;
  amendmentLawId: string | null;
  amendmentLawTitle: string | null;
  amendmentLawNum: string | null;
  promulgateDate: string | null;
  enforcementDate: string | null;
  /** e-Gov の amendment_type のコード(1=新規制定, 3=一部改正, 8=廃止) */
  amendmentType: string | null;
  /** CurrentEnforced / PreviousEnforced / UnEnforced / Repeal など */
  status: string | null;
}

interface RawLawInfo {
  law_type: string;
  law_id: string;
  law_num: string;
  promulgation_date?: string | null;
}
interface RawRevisionInfo {
  law_revision_id: string;
  law_type?: string;
  law_title: string;
  law_title_kana?: string | null;
  abbrev?: string | null;
  category?: string | null;
  updated?: string | null;
  amendment_promulgate_date?: string | null;
  amendment_enforcement_date?: string | null;
  amendment_law_id?: string | null;
  amendment_law_title?: string | null;
  amendment_law_num?: string | null;
  amendment_type?: string | null;
  repeal_status?: string | null;
  current_revision_status?: string | null;
}

function toUtcIso(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function revisionFrom(lawId: string, r: RawRevisionInfo): EgovRevision {
  return {
    id: r.law_revision_id,
    lawId,
    lawTitle: r.law_title ?? null,
    amendmentLawId: r.amendment_law_id ?? null,
    amendmentLawTitle: r.amendment_law_title ?? null,
    amendmentLawNum: r.amendment_law_num ?? null,
    promulgateDate: r.amendment_promulgate_date ?? null,
    enforcementDate: r.amendment_enforcement_date ?? null,
    amendmentType: r.amendment_type ?? null,
    status: r.current_revision_status ?? null,
  };
}

export interface LawListPage {
  total: number;
  nextOffset: number | null;
  laws: EgovLaw[];
  /** 一覧に含まれる各法令の最新の版(改正履歴の取得前でも、直近の改正と法案を対応づけられる) */
  latestRevisions: EgovRevision[];
}

/** /laws のレスポンスを解析する */
export function parseLawList(json: unknown): LawListPage {
  const raw = json as {
    total_count?: number;
    next_offset?: number | null;
    laws?: { law_info: RawLawInfo; revision_info: RawRevisionInfo; current_revision_info?: RawRevisionInfo }[];
    message?: string;
  };
  if (!raw.laws) throw new Error(`e-Gov API error: ${raw.message ?? "laws がありません"}`);
  const laws: EgovLaw[] = [];
  const latestRevisions: EgovRevision[] = [];
  for (const l of raw.laws) {
    const info = l.law_info;
    // 現行の版を優先(revision_info は未施行の版のことがある)
    const rev = l.current_revision_info ?? l.revision_info;
    laws.push({
      id: info.law_id,
      title: stripLawNumPrefix(rev.law_title),
      titleKana: rev.law_title_kana || null,
      abbrev: rev.abbrev || null,
      lawNum: info.law_num,
      lawType: info.law_type,
      category: rev.category || null,
      promulgationDate: info.promulgation_date ?? null,
      latestAmendmentDate: l.revision_info.amendment_promulgate_date ?? rev.amendment_promulgate_date ?? null,
      egovUpdated: toUtcIso(l.revision_info.updated ?? rev.updated),
      repealed: !!rev.repeal_status && rev.repeal_status !== "None",
    });
    latestRevisions.push(revisionFrom(info.law_id, l.revision_info));
    if (l.current_revision_info && l.current_revision_info.law_revision_id !== l.revision_info.law_revision_id) {
      latestRevisions.push(revisionFrom(info.law_id, l.current_revision_info));
    }
  }
  return { total: raw.total_count ?? laws.length, nextOffset: raw.next_offset ?? null, laws, latestRevisions };
}

/** /law_revisions/{id} のレスポンスを解析する */
export function parseLawRevisions(json: unknown): { lawId: string; revisions: EgovRevision[] } {
  const raw = json as { law_info?: RawLawInfo; revisions?: RawRevisionInfo[]; message?: string };
  if (!raw.law_info || !raw.revisions) throw new Error(`e-Gov API error: ${raw.message ?? "revisions がありません"}`);
  const lawId = raw.law_info.law_id;
  return { lawId, revisions: raw.revisions.map((r) => revisionFrom(lawId, r)) };
}

/**
 * 題名のない法令は「明治十三年太政官布告第三十六号(刑法)」のように番号つきで返るので、
 * 括弧内に通称があればそれを題名とする。
 */
export function stripLawNumPrefix(title: string): string {
  const m = title.match(/^(?:明治|大正|昭和|平成|令和).+?第.+?号[（(](.+)[）)]$/);
  return m ? m[1]! : title;
}

// ---- 法令番号(漢数字) ----

const DIGITS = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

/** 1〜9999 を e-Gov の法令番号と同じ漢数字にする(例: 66 → 六十六、101 → 百一、10 → 十) */
export function toKanjiNumber(n: number): string {
  if (!Number.isInteger(n) || n <= 0 || n >= 10000) throw new Error(`漢数字にできない数です: ${n}`);
  const units: [number, string][] = [
    [1000, "千"],
    [100, "百"],
    [10, "十"],
  ];
  let rest = n;
  let out = "";
  for (const [base, mark] of units) {
    const d = Math.floor(rest / base);
    if (d > 0) out += (d === 1 ? "" : DIGITS[d]) + mark;
    rest %= base;
  }
  return out + DIGITS[rest];
}

const ERAS: { name: string; start: string; offset: number }[] = [
  { name: "令和", start: "2019-05-01", offset: 2018 },
  { name: "平成", start: "1989-01-08", offset: 1988 },
  { name: "昭和", start: "1926-12-25", offset: 1925 },
  { name: "大正", start: "1912-07-30", offset: 1911 },
  { name: "明治", start: "1868-01-25", offset: 1867 },
];

/** YYYY-MM-DD → 元号と元号年(例: 2019-05-01 → 令和 1) */
export function toEraYear(date: string): { era: string; year: number } {
  const era = ERAS.find((e) => date >= e.start);
  if (!era) throw new Error(`元号を判定できない日付です: ${date}`);
  return { era: era.name, year: Number(date.slice(0, 4)) - era.offset };
}

/**
 * 公布日と法律番号から、e-Gov と同じ表記の法令番号を作る。
 * 例: ("2023-06-23", 66) → 令和五年法律第六十六号、("2019-06-07", 1) → 令和元年法律第一号
 */
export function lawNumFor(promulgationDate: string, number: number, kind = "法律"): string {
  const { era, year } = toEraYear(promulgationDate);
  return `${era}${year === 1 ? "元" : toKanjiNumber(year)}年${kind}第${toKanjiNumber(number)}号`;
}

/** 法案名から、改正・制定の対象になっていそうな法律名を取り出す(関連する法律の候補探し用) */
export function guessLawTitlesFromBill(billTitle: string): string[] {
  const t = billTitle.replace(/[（(].*?[）)]/g, "");
  const out = new Set<string>();
  // 「〇〇法の一部を改正する法律案」「〇〇法及び△△法の一部を改正する法律案」
  const m = t.match(/^(.+?)(?:等)?の一部を改正する法律案$/);
  if (m) for (const part of m[1]!.split(/及び|並びに|、/)) if (part.trim()) out.add(part.trim());
  // 「〇〇に関する法律案」(新規制定)
  const n = t.match(/^(.+?法律)案$/);
  if (n && !m) out.add(n[1]!);
  const o = t.match(/^(.+?法)案$/);
  if (o && !m) out.add(o[1]!);
  return [...out].filter((x) => x.length >= 2);
}
