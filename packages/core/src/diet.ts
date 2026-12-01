/**
 * 「いまの国会」のパーサ:会期、本会議の議事日程・議事経過、日別の開会情報、参議院の本会議投票結果。
 * いずれも衆議院・参議院の公式サイトの HTML(UTF-8 にデコード済み)を受け取る。
 */
import { parseWarekiDate, stripTags } from "./text";

const SHUGIIN = "https://www.shugiin.go.jp";
const SANGIIN = "https://www.sangiin.go.jp";

/** 衆議院「国会会期一覧」 */
export const SHUGIIN_KAIKI_URL = `${SHUGIIN}/internet/itdb_annai.nsf/html/statics/shiryo/kaiki.htm`;
/** 衆議院「本会議開会情報」(全回次の本会議の日付と、議事日程・議事経過へのリンク) */
export const SHUGIIN_HONKAI_URL = `${SHUGIIN}/internet/itdb_honkaigi.nsf/html/honkai/kaikai.htm`;

/** 衆議院の日別の開会情報(本会議・委員会の開会時刻と場所)。date は YYYY-MM-DD */
export function shugiinDailyUrl(date: string): string {
  return `${SHUGIIN}/internet/itdb_annai.nsf/html/statics/kaikaijoho/kaikai${date.replaceAll("-", "")}.htm`;
}

/** 参議院「本会議投票結果」の回次ごとの一覧 */
export function sangiinVoteIndexUrl(session: number): string {
  return `${SANGIIN}/japanese/touhyoulist/${session}/vote_ind.htm`;
}

// ---- 共通 ----

function nfkc(s: string): string {
  return s.normalize("NFKC");
}

/** 空白(全角含む)をすべて除く。改行で途中が折り返された件名をつなぐために使う */
function squash(s: string): string {
  return s.replace(/[\s　]+/g, "");
}

function addDays(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + days * 86400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * 議事日程・投票結果の案件名から、法案の件名だけを取り出す。
 * 例: 「日程第１ 商法及び…を改正する法律案(内閣提出、衆議院送付)」→「商法及び…を改正する法律案」
 */
export function cleanItemTitle(title: string): string {
  // 「日程第1 」「第 一 」などの見出しは、後ろに空白がある場合だけ取り除く(「一般職…」の「一」を数字と誤らないため)
  let t = nfkc(title).replace(/^[\s\u3000]*(?:日程)?第[\s\u3000]*(?:[0-9]+|[〇一二三四五六七八九十百]+)[\s\u3000]+/, "");
  t = squash(t);
  // 末尾の(…提出…)(…送付)などを除く
  t = t.replace(/\((?:[^()]*?(?:提出|送付|発議|提出者)[^()]*)\)$/, "");
  return t;
}

/** 件名らしいもの(「〜案」「〜件」で終わり、文になっていない) */
function looksLikeItem(t: string): boolean {
  return t.length >= 4 && t.length <= 200 && !/。/.test(t) && /(案|件)$/.test(t);
}

// ---- 会期 ----

export interface DietSessionData {
  session: number;
  /** 常会 / 臨時会 / 特別会 */
  kind: string;
  convenedOn: string;
  /** 会期終了日(会期中・解散前は null) */
  endedOn: string | null;
  /** 会期日数(延長を含む) */
  totalDays: number;
  initialDays: number;
  extendedDays: number;
  /** 解散で終わった国会 */
  dissolved: boolean;
  /** 会期末(終了していれば終了日、会期中なら召集日+会期日数-1) */
  plannedEndOn: string;
}

/** 衆議院「国会会期一覧」から会期を取り出す(新しい順) */
export function parseDietSessions(html: string): DietSessionData[] {
  const out: DietSessionData[] = [];
  for (const row of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => nfkc(stripTags(c[1]!)));
    if (cells.length < 4) continue;
    const m = cells[0]!.match(/第(\d+)回\s*\(([^)]+)\)/);
    if (!m) continue;
    const convenedOn = parseWarekiDate(cells[1]!);
    if (!convenedOn) continue;
    const endedOn = parseWarekiDate(cells[2]!);
    const num = (s: string | undefined) => Number(s?.match(/\d+/)?.[0] ?? 0);
    const totalDays = num(cells[3]);
    out.push({
      session: Number(m[1]),
      kind: m[2]!,
      convenedOn,
      endedOn,
      totalDays,
      initialDays: num(cells[4]),
      extendedDays: num(cells[5]),
      dissolved: /解散/.test(cells[2]!),
      plannedEndOn: endedOn ?? addDays(convenedOn, Math.max(totalDays, 1) - 1),
    });
  }
  return out;
}

// ---- 衆議院 本会議 ----

export interface PlenaryDay {
  date: string;
  /** 例: 午後1時00分 */
  time: string | null;
  nitteiUrl: string | null;
  keikaUrl: string | null;
}

/** 「本会議開会情報」から、指定した回次の本会議の一覧を取り出す(新しい順) */
export function parsePlenaryDays(html: string, session: number, baseUrl = SHUGIIN_HONKAI_URL): PlenaryDay[] {
  const re = new RegExp(`<caption[^>]*>\\s*第${session}回の開会情報一覧\\s*</caption>([\\s\\S]*?)</table>`, "i");
  const table = html.match(re)?.[1];
  if (!table) return [];
  const out: PlenaryDay[] = [];
  for (const row of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]!);
    if (cells.length < 5) continue;
    const date = parseWarekiDate(stripTags(cells[0]!));
    if (!date) continue;
    const link = (cell: string | undefined) => {
      const href = cell?.match(/href="([^"]+)"/i)?.[1];
      return href ? new URL(href, baseUrl).toString() : null;
    };
    out.push({ date, time: nfkc(stripTags(cells[2]!)) || null, nitteiUrl: link(cells[3]), keikaUrl: link(cells[4]) });
  }
  return out;
}

/** 本文部分(TopContents 以降、フッターより前)のテキスト */
function bodyText(html: string): string {
  const i = html.search(/id="TopContents"/i);
  let t = i >= 0 ? html.slice(i) : html;
  const j = t.search(/<div[^>]*id="FooterBlock"/i);
  if (j >= 0) t = t.slice(0, j);
  return nfkc(stripTags(t.replace(/^[^>]*>/, "")));
}

/** 本文から「本会議年月日」より後ろ(空白は保ったまま) */
function afterPlenaryDate(text: string): { date: string | null; rest: string } {
  const m = text.match(/本会議年月日\s*(\S+?日)(?:\([^)]*\))?/);
  return { date: parseWarekiDate(m?.[1] ?? ""), rest: m ? text.slice(m.index! + m[0].length) : text };
}

/** 案件の見出しの候補(「日程第一 」「第 二 」)。数字の後ろに空白があるものだけ */
const ITEM_HEAD = /(?:日程)?第[\s\u3000]*(?:[0-9]+|[〇一二三四五六七八九十百]+)[\s\u3000]+/g;

/** 見出しの直後が「件名(…提出)」になっているか(文中の「日程第五 及び第七の…」を見出しと誤らないため) */
const TITLE_AFTER_HEAD = /^[^。右]*?(?:案|件)\([^()]*?(?:提出|送付|発議)[^()]*\)/;

/** 見出しで区切った各案件の本文 */
function splitByItemHeads(text: string): string[] {
  const starts: number[] = [];
  for (const m of text.matchAll(ITEM_HEAD)) {
    const end = m.index! + m[0].length;
    if (TITLE_AFTER_HEAD.test(squash(text.slice(end, end + 600)))) starts.push(end);
  }
  return starts.map((st, i) => {
    const next = starts[i + 1];
    // 次の見出しの「日程第◯」の手前まで
    const stop = next === undefined ? text.length : text.lastIndexOf("第", next - 1);
    const seg = text.slice(st, stop);
    return seg.replace(/(?:日程)?[\s\u3000]*$/, "");
  });
}

/** 議事日程(これから開かれる本会議の案件)。items は件名(提出者の括弧を除いた形) */
export function parsePlenaryAgenda(html: string): { date: string | null; items: string[] } {
  const { date, rest } = afterPlenaryDate(bodyText(html));
  const items = splitByItemHeads(rest)
    .map((seg) => cleanItemTitle(seg))
    .filter(looksLikeItem);
  return { date, items };
}

export interface PlenaryResultItem {
  title: string;
  /** 可決 / 否決 / 承認 / 同意 など(読み取れなければ null) */
  result: string | null;
  unanimous: boolean;
}

const RESULT_RE = /(可決|否決|承認|不承認|承諾|不承諾|同意|不同意|撤回|議決)(?:し|す)/g;

/** 日程にない案件(緊急上程など):「。件名(…提出)右議案は、…した。」 */
const EXTRA_ITEM_RE = /。([^。()]{4,200}?(?:案|件))\(([^()]*?(?:提出|送付|発議)[^()]*)\)(右[^。]*?。)/g;

/**
 * 議事経過(開かれた本会議の結果)。
 * 「日程第一 件名(提出者) 右議案は、…可決した。」が基本形。
 * 複数の案件を一括で議題にした場合は、後ろの「右○案は…」の結果を前の案件にも当てる。
 */
export function parsePlenaryResults(html: string): { date: string | null; items: PlenaryResultItem[] } {
  const { date, rest } = afterPlenaryDate(bodyText(html));
  const items: PlenaryResultItem[] = [];
  let waiting: PlenaryResultItem[] = []; // 結果の文がまだ出てこない案件
  const resultOf = (narrative: string) => [...narrative.matchAll(RESULT_RE)].at(-1)?.[1] ?? null;
  for (const seg of splitByItemHeads(rest)) {
    const flat = squash(seg);
    const i = flat.search(/\)右/);
    const title = cleanItemTitle(i >= 0 ? flat.slice(0, i + 1) : flat);
    if (!looksLikeItem(title)) continue;
    const item: PlenaryResultItem = { title, result: null, unanimous: false };
    items.push(item);
    if (i < 0) {
      waiting.push(item);
      continue;
    }
    const narrativeAll = flat.slice(i + 1);
    // 最初の「…した。」までがこの案件(群)の結果。その後ろに日程外の案件が続くことがある
    const firstEnd = narrativeAll.search(/した。/);
    const narrative = firstEnd >= 0 ? narrativeAll.slice(0, firstEnd + 3) : narrativeAll;
    const group = [...waiting, item];
    // 一括審議で「次に」と分けて採決している場合は、全会一致かどうかを案件ごとに決められないので付けない
    const unanimous = /全会一致/.test(narrative) && (group.length === 1 || !/次に/.test(narrative));
    for (const g of group) {
      g.result = resultOf(narrative);
      g.unanimous = unanimous;
    }
    waiting = [];
    for (const m of narrativeAll.matchAll(EXTRA_ITEM_RE)) {
      const extra = cleanItemTitle(m[1]!);
      if (looksLikeItem(extra)) items.push({ title: extra, result: resultOf(m[3]!), unanimous: /全会一致/.test(m[3]!) });
    }
  }
  return { date, items };
}

// ---- 衆議院 日別の開会情報 ----

export interface DailyMeeting {
  name: string;
  time: string | null;
  place: string | null;
}

/** 日別の開会情報(本会議・委員会・審査会の開会時刻と場所) */
export function parseDailyMeetings(html: string): { date: string | null; meetings: DailyMeeting[] } {
  const date = parseWarekiDate(nfkc(stripTags(html.match(/<h2[^>]*id="TopContents"[^>]*>([\s\S]*?)<\/h2>/i)?.[1] ?? "")));
  const meetings: DailyMeeting[] = [];
  for (const row of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => nfkc(stripTags(c[1]!)));
    if (cells.length < 2 || !cells[0]) continue;
    meetings.push({ name: cells[0], time: cells[1] || null, place: cells[2] || null });
  }
  return { date, meetings };
}

// ---- 参議院 本会議投票結果 ----

export interface VoteIndexEntry {
  date: string;
  title: string;
  url: string;
}

/** 回次ごとの投票結果一覧 */
export function parseSangiinVoteIndex(html: string, baseUrl: string): VoteIndexEntry[] {
  const out: VoteIndexEntry[] = [];
  for (const block of html.matchAll(/<!--START\[(\d{4})\/(\d{2})\/(\d{2})\]-->([\s\S]*?)<!--END\[/g)) {
    const date = `${block[1]}-${block[2]}-${block[3]}`;
    for (const a of block[4]!.matchAll(/<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      out.push({ date, title: nfkc(stripTags(a[2]!)), url: new URL(a[1]!, baseUrl).toString() });
    }
  }
  return out;
}

export interface VoteGroup {
  name: string;
  members: number;
  yes: number;
  no: number;
}

export interface SangiinVote {
  date: string | null;
  title: string;
  total: number;
  yes: number;
  no: number;
  groups: VoteGroup[];
}

/** 投票結果の詳細(会派別の賛否) */
export function parseSangiinVote(html: string): SangiinVote {
  const h2 = nfkc(stripTags(html.match(/<h2 class="kaiji_nichiji">([\s\S]*?)<\/h2>/i)?.[1] ?? ""));
  const dm = h2.match(/(\d{4})年\s*(\d+)月\s*(\d+)日/);
  const date = dm ? `${dm[1]}-${dm[2]!.padStart(2, "0")}-${dm[3]!.padStart(2, "0")}` : null;
  const title = nfkc(stripTags(html.match(/<dl class="ankenmei">[\s\S]*?<dd>([\s\S]*?)<\/dd>/i)?.[1] ?? ""));
  const sum = nfkc(stripTags(html.match(/<h3 class="tohyosousu">([\s\S]*?)<\/h3>/i)?.[1] ?? ""));
  const n = (re: RegExp, s: string) => Number(s.match(re)?.[1] ?? 0);
  const groups: VoteGroup[] = [];
  for (const g of html.matchAll(/<h4 class="party">([\s\S]*?)<\/h4>\s*<dl class="sanpilist">\s*<dt class="party">([\s\S]*?)<\/dt>/gi)) {
    const head = nfkc(stripTags(g[1]!));
    const counts = nfkc(stripTags(g[2]!));
    groups.push({
      name: head.replace(/\(\s*\d+名\)\s*$/, "").trim(),
      members: n(/\(\s*(\d+)名\)/, head),
      yes: n(/賛成票\s*(\d+)/, counts),
      no: n(/反対票\s*(\d+)/, counts),
    });
  }
  return { date, title, total: n(/投票総数\s*(\d+)/, sum), yes: n(/賛成票\s*(\d+)/, sum), no: n(/反対票\s*(\d+)/, sum), groups };
}

/** 案件の種類に応じた可否の言い方(人事案件は同意/不同意) */
export function voteResultLabel(title: string, yes: number, no: number): string {
  const passed = yes > no;
  if (/任命|同意を求める/.test(title)) return passed ? "同意" : "不同意";
  if (/承認を求める/.test(title)) return passed ? "承認" : "不承認";
  return passed ? "可決" : "否決";
}
