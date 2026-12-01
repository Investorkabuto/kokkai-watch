import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  councilIdFor,
  extractCouncil,
  isImportantCouncil,
  parseJapaneseNumber,
  parseKeizaiShimon,
  parseMojCouncilIndex,
  parseMojCouncilPage,
  parseZeicho,
} from "../src";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf-8");

describe("extractCouncil", () => {
  it.each([
    [
      "関税・外国為替等審議会 第71回外国為替等分科会 資料",
      { path: ["関税・外国為替等審議会", "外国為替等分科会"], session: 71, kind: "materials", heldOn: null },
    ],
    [
      "第87回 財務省政策評価懇談会（10月20日開催）議事録",
      { path: ["財務省政策評価懇談会"], session: 87, kind: "minutes", heldOn: "2026-10-20" },
    ],
    [
      "第223回社会保障審議会医療保険部会（ペーパーレス）の開催について",
      { path: ["社会保障審議会", "医療保険部会"], session: 223, kind: "notice", heldOn: null },
    ],
    [
      "社会保障審議会（介護保険部会）",
      { path: ["社会保障審議会", "介護保険部会"], session: null, kind: "other", heldOn: null },
    ],
    [
      "第11回労働政策審議会労働条件分科会「組織再編に伴う労働関係の調整に関する部会」(開催案内)",
      {
        path: ["労働政策審議会", "労働条件分科会", "組織再編に伴う労働関係の調整に関する部会"],
        session: 11,
        kind: "notice",
        heldOn: null,
      },
    ],
    [
      "財政投融資分科会（令和8年10月28日開催）議事要旨",
      { path: ["財政制度等審議会", "財政投融資分科会"], session: null, kind: "summary", heldOn: "2026-10-28" },
    ],
    [
      "令和８年度第２回医道審議会医師分科会医師国家試験等改善検討部会",
      { path: ["医道審議会", "医師分科会", "医師国家試験等改善検討部会"], session: 2, kind: "other", heldOn: null },
    ],
    [
      "食品安全委員会（第1044回）の開催について【12月1日開催】",
      { path: ["食品安全委員会"], session: 1044, kind: "notice", heldOn: "2026-12-01" },
    ],
    [
      "第277回社会保障審議会介護給付費分科会（Web会議）を開催します",
      { path: ["社会保障審議会", "介護給付費分科会"], session: 277, kind: "notice", heldOn: null },
    ],
    [
      "情報通信審議会 情報通信技術分科会 電波利用環境委員会 CISPR D作業班（第11回）開催案内",
      { path: ["情報通信審議会", "情報通信技術分科会", "電波利用環境委員会", "CISPR D作業班"], session: 11, kind: "notice", heldOn: null },
    ],
    [
      "金融審議会「成長企業への資金供給の在り方等に関するワーキング・グループ」（第４回）の開催について公表しました。",
      { path: ["金融審議会", "成長企業への資金供給の在り方等に関するワーキング・グループ"], session: 4, kind: "notice", heldOn: null },
    ],
    [
      "2026年10月26日 第９回労働政策審議会労働条件分科会「組織再編に伴う労働関係の調整に関する部会」 議事録",
      {
        path: ["労働政策審議会", "労働条件分科会", "組織再編に伴う労働関係の調整に関する部会"],
        session: 9,
        kind: "minutes",
        heldOn: "2026-10-26",
      },
    ],
    [
      "ＵＨＣナレッジハブの第七回調整委員会の開催について",
      { path: ["UHCナレッジハブの調整委員会"], session: 7, kind: "notice", heldOn: null },
    ],
    [
      "法制審議会刑事法(犯罪被害者関係)部会 答申",
      { path: ["法制審議会", "刑事法(犯罪被害者関係)部会"], session: null, kind: "toshin", heldOn: null },
    ],
  ])("%s", (title, expected) => {
    expect(extractCouncil(title, "2026-11-28")).toEqual(expected);
  });

  it("答申・報告書・中間とりまとめを判定する", () => {
    expect(extractCouncil("中央教育審議会 答申")?.kind).toBe("toshin");
    expect(extractCouncil("国民年金第３号被保険者制度等に関する検討会 報告書を公表しました")?.kind).toBe("report");
    expect(extractCouncil("金融審議会 市場制度ワーキング・グループ 中間とりまとめ")?.kind).toBe("interim");
  });

  it.each([
    "「人生会議」普及啓発ポスター・リーフレット（令和８年度）を公開しました",
    "ASEAN+3財務大臣・中央銀行総裁代理会議等の開催について（令和8年11月25日～26日）",
    "株式会社プレナスに対する行政処分について公表しました。",
    "第２タスクフォース第１回 資料",
    "関芳弘文部科学大臣記者会見録（令和8年12月1日）",
  ])("会議体の発表ではない: %s", (title) => {
    expect(extractCouncil(title)).toBeNull();
  });

  it("年の書かれていない開催日は参照日に近い年で補う", () => {
    expect(extractCouncil("第1回 年金検討会（12月20日開催）資料", "2027-01-05")?.heldOn).toBe("2026-12-20");
    expect(extractCouncil("第1回 年金検討会（1月10日開催）資料", "2026-12-28")?.heldOn).toBe("2027-01-10");
  });

  it("参照日がなければ年なしの開催日は null", () => {
    expect(extractCouncil("第1回 年金検討会（1月10日開催）資料")?.heldOn).toBeNull();
  });
});

describe("parseJapaneseNumber", () => {
  it.each([
    ["12", 12],
    ["七", 7],
    ["十二", 12],
    ["二十", 20],
    ["百二十三", 123],
  ])("%s → %d", (s, n) => {
    expect(parseJapaneseNumber(s)).toBe(n);
  });
});

describe("重要会議体・ID", () => {
  it("重要会議体を判定する", () => {
    expect(isImportantCouncil("法制審議会")).toBe(true);
    expect(isImportantCouncil("年金広報検討会")).toBe(false);
  });

  it("同じ階層なら同じ ID", async () => {
    const a = await councilIdFor(["社会保障審議会", "医療保険部会"]);
    expect(a).toMatch(/^cn_[0-9a-f]{12}$/);
    expect(await councilIdFor(["社会保障審議会", "医療保険部会"])).toBe(a);
    expect(await councilIdFor(["社会保障審議会"])).not.toBe(a);
  });
});

describe("法制審議会(法務省)", () => {
  const base = "https://www.moj.go.jp/shingikai_index.html";
  it("審議会ページから総会・部会のページを取り出す", () => {
    const pages = parseMojCouncilIndex(fixture("council-moj-index.htm"), base);
    expect(pages).toContainEqual({ path: ["法制審議会"], url: "https://www.moj.go.jp/shingi1/shingikai_soukai.html" });
    expect(pages).toContainEqual({
      path: ["法制審議会", "刑事法(犯罪被害者関係)部会"],
      url: "https://www.moj.go.jp/shingi1/housei02_003007_00018.html",
    });
    expect(pages.length).toBeGreaterThanOrEqual(4);
  });

  it("部会ページから各回の会議を取り出す", () => {
    const path = ["法制審議会", "刑事法(犯罪被害者関係)部会"];
    const events = parseMojCouncilPage(fixture("council-moj-bukai.htm"), "https://www.moj.go.jp/shingi1/housei02_003007_00018.html", path);
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events).toContainEqual({
      path,
      session: 1,
      heldOn: "2026-07-30",
      kind: "meeting",
      title: "刑事法(犯罪被害者関係)部会第1回会議(令和8年7月30日開催)",
      url: "https://www.moj.go.jp/shingi1/shingi06100001_00164.html",
      agenda: null,
    });
    expect(events.find((e) => e.session === 4)?.heldOn).toBe("2026-11-27");
  });
});

describe("経済財政諮問会議", () => {
  it("会議結果ページから各回の会議と議題を取り出す", () => {
    const events = parseKeizaiShimon(
      fixture("council-keizai-shimon.htm"),
      "https://www5.cao.go.jp/keizai-shimon/kaigi/minutes/2026/index.html",
    );
    expect(events.length).toBeGreaterThanOrEqual(5);
    const e = events.find((x) => x.session === 17)!;
    expect(e).toMatchObject({
      path: ["経済財政諮問会議"],
      heldOn: "2026-11-24",
      kind: "meeting",
      title: "第17回経済財政諮問会議",
      url: "https://www5.cao.go.jp/keizai-shimon/kaigi/minutes/2026/1124agenda.html",
    });
    expect(e.agenda).toContain("予算編成の基本方針");
  });
});

describe("税制調査会", () => {
  it("総会の一覧から各回を取り出す", () => {
    const events = parseZeicho(fixture("council-zeicho.htm"), "https://www.cao.go.jp/zei-cho/gijiroku/zeicho/index.html");
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events[0]).toMatchObject({
      path: ["税制調査会"],
      session: 6,
      heldOn: "2025-11-18",
      kind: "meeting",
      url: "https://www.cao.go.jp/zei-cho/gijiroku/zeicho/2025/7zen6kai.html",
    });
    expect(events[1]?.agenda).toContain("個人所得課税");
  });
});
