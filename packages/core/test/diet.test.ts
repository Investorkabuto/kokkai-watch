import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  cleanItemTitle,
  decodeAuto,
  parseDailyMeetings,
  parseDietSessions,
  parsePlenaryAgenda,
  parsePlenaryDays,
  parsePlenaryResults,
  parseSangiinVote,
  parseSangiinVoteIndex,
  sangiinVoteIndexUrl,
  shugiinDailyUrl,
  voteResultLabel,
} from "../src";

const html = (name: string) => decodeAuto(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

describe("会期", () => {
  const sessions = parseDietSessions(html("diet-shugiin-kaiki.sjis.htm"));
  it("会期中の国会は会期末を計算する", () => {
    expect(sessions[0]).toMatchObject({
      session: 222,
      kind: "臨時会",
      convenedOn: "2026-10-05",
      endedOn: null,
      totalDays: 69,
      plannedEndOn: "2026-12-12",
      dissolved: false,
    });
  });
  it("延長・解散を読む", () => {
    expect(sessions.find((s) => s.session === 221)).toMatchObject({
      kind: "特別会",
      endedOn: "2026-07-25",
      extendedDays: 8,
      plannedEndOn: "2026-07-25",
    });
    expect(sessions.find((s) => s.session === 220)).toMatchObject({ dissolved: true, endedOn: "2026-01-23" });
  });
});

describe("衆議院 本会議", () => {
  it("回次ごとの本会議の一覧", () => {
    const days = parsePlenaryDays(html("diet-shugiin-honkai.sjis.htm"), 222);
    expect(days[0]).toMatchObject({ date: "2026-12-01", time: "午後1時00分", keikaUrl: null });
    expect(days[0]!.nitteiUrl).toBe("https://www.shugiin.go.jp/internet/itdb_honkaigi.nsf/html/honkai/nittei20261201.htm");
    expect(days[1]!.keikaUrl).toBe("https://www.shugiin.go.jp/internet/itdb_honkaigi.nsf/html/honkai/keika20261126.htm");
    expect(parsePlenaryDays(html("diet-shugiin-honkai.sjis.htm"), 221).length).toBeGreaterThan(10);
  });

  it("議事日程", () => {
    const a = parsePlenaryAgenda(html("diet-shugiin-nittei.sjis.htm"));
    expect(a.date).toBe("2026-12-01");
    expect(a.items).toEqual([
      "豪雪地帯対策特別措置法の一部を改正する法律案",
      "現行の衆議院選挙制度の見直しのための公職選挙法の一部を改正する等の法律案",
    ]);
  });

  it("議事経過", () => {
    const r = parsePlenaryResults(html("diet-shugiin-honkai-keika.sjis.htm"));
    expect(r.date).toBe("2026-11-26");
    expect(r.items).toEqual([
      { title: "フュージョンエネルギーの研究開発及び利用の推進に関する法律案", result: "可決", unanimous: false },
      { title: "官公庁施設の建設等に関する法律の一部を改正する法律案", result: "可決", unanimous: true },
    ]);
  });

  it("一括審議の議事経過(結果を前の案件にも当てる・「一般職」の「一」を数字と誤らない)", () => {
    const r = parsePlenaryResults(html("diet-shugiin-honkai-keika-grouped.sjis.htm"));
    expect(r.date).toBe("2026-10-30");
    const titles = r.items.map((i) => i.title);
    expect(titles).toContain("一般職の職員の給与に関する法律等の一部を改正する法律案");
    expect(titles.every((t) => /(案|件)$/.test(t) && !/。/.test(t))).toBe(true);
    expect(r.items.every((i) => i.result === "可決")).toBe(true);
    expect(r.items).toHaveLength(10);
    // 日程にない案件(議事日程に追加されたもの)も拾う
    expect(r.items.at(-1)).toEqual({ title: "国会議員の秘書の給与等に関する法律の一部を改正する法律案", result: "可決", unanimous: true });
    // 「まず日程第五及び第七の両案を全会一致で…次に日程第六を…」は全会一致を付けない
    expect(r.items.find((i) => i.title.startsWith("一般職"))?.unanimous).toBe(false);
    expect(r.items.find((i) => i.title.startsWith("裁判官"))?.unanimous).toBe(true);
  });

  it("日別の開会情報", () => {
    const d = parseDailyMeetings(html("diet-shugiin-kaikai-day.sjis.htm"));
    expect(d.date).toBe("2026-12-01");
    expect(d.meetings[0]).toEqual({ name: "本会議", time: "午後1時", place: "議場" });
    expect(d.meetings.map((m) => m.name)).toContain("文部科学委員会");
    expect(shugiinDailyUrl("2026-12-01")).toMatch(/kaikai20261201\.htm$/);
  });
});

describe("参議院 本会議投票結果", () => {
  it("一覧", () => {
    const base = sangiinVoteIndexUrl(222);
    const idx = parseSangiinVoteIndex(html("diet-sangiin-vote-index.htm"), base);
    expect(idx[0]).toEqual({
      date: "2026-11-27",
      title: "日程第1 文部科学大臣関芳弘君問責決議案(石橋通宏君外8名発議)",
      url: "https://www.sangiin.go.jp/japanese/touhyoulist/222/222-1127-v001.htm",
    });
    expect(idx.length).toBeGreaterThan(10);
  });

  it("全会一致の法案", () => {
    const v = parseSangiinVote(html("diet-sangiin-vote.htm"));
    expect(v).toMatchObject({ date: "2026-11-25", total: 242, yes: 242, no: 0 });
    expect(cleanItemTitle(v.title)).toBe("商法及び国際海上物品運送法の一部を改正する法律案");
    expect(v.groups[0]).toEqual({ name: "自由民主党・無所属の会", members: 100, yes: 99, no: 0 });
  });

  it("賛否が分かれた決議案", () => {
    const v = parseSangiinVote(html("diet-sangiin-vote-2.htm"));
    expect(v).toMatchObject({ yes: 120, no: 124 });
    expect(voteResultLabel(v.title, v.yes, v.no)).toBe("否決");
    expect(v.groups.find((g) => g.name === "立憲民主・無所属")).toEqual({ name: "立憲民主・無所属", members: 39, yes: 39, no: 0 });
    expect(voteResultLabel("国家公務員等の任命に関する件", 200, 30)).toBe("同意");
    expect(cleanItemTitle("日程第２　一般職の職員の給与に関する法律等の一部を改正する法律案（内閣提出、衆議院送付）")).toBe(
      "一般職の職員の給与に関する法律等の一部を改正する法律案",
    );
  });
});
