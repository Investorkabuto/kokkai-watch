import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  amendmentTypeLabel,
  guessLawTitlesFromBill,
  lawListUrl,
  lawNumFor,
  lawRevisionsUrl,
  parseLawList,
  parseLawRevisions,
  stripLawNumPrefix,
  toEraYear,
  toKanjiNumber,
} from "../src";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf-8"));

describe("漢数字の法令番号", () => {
  it.each([
    [1, "一"],
    [10, "十"],
    [11, "十一"],
    [20, "二十"],
    [66, "六十六"],
    [100, "百"],
    [101, "百一"],
    [319, "三百十九"],
    [1000, "千"],
    [1234, "千二百三十四"],
  ])("%i → %s", (n, s) => {
    expect(toKanjiNumber(n)).toBe(s);
  });

  it("範囲外は例外", () => {
    expect(() => toKanjiNumber(0)).toThrow();
    expect(() => toKanjiNumber(10000)).toThrow();
  });

  it("元号年", () => {
    expect(toEraYear("2019-05-01")).toEqual({ era: "令和", year: 1 });
    expect(toEraYear("2019-04-30")).toEqual({ era: "平成", year: 31 });
    expect(toEraYear("1989-01-08")).toEqual({ era: "平成", year: 1 });
    expect(toEraYear("1907-04-24")).toEqual({ era: "明治", year: 40 });
  });

  it("e-Gov と同じ表記の法令番号", () => {
    expect(lawNumFor("2026-11-18", 79)).toBe("令和八年法律第七十九号");
    expect(lawNumFor("2023-06-23", 66)).toBe("令和五年法律第六十六号");
    expect(lawNumFor("2019-06-07", 1)).toBe("令和元年法律第一号");
    expect(lawNumFor("1989-12-22", 101)).toBe("平成元年法律第百一号");
    expect(lawNumFor("1907-04-24", 45)).toBe("明治四十年法律第四十五号");
  });
});

describe("e-Gov 法令一覧", () => {
  const page = parseLawList(fixture("egov-laws.json"));

  it("件数と次の offset", () => {
    expect(page.total).toBe(2166);
    expect(page.nextOffset).toBe(5);
    expect(page.laws).toHaveLength(5);
  });

  it("法令の基本情報", () => {
    const kyuyo = page.laws.find((l) => l.id === "325AC1000000095")!;
    expect(kyuyo).toMatchObject({
      title: "一般職の職員の給与に関する法律",
      lawNum: "昭和二十五年法律第九十五号",
      lawType: "Act",
      repealed: false,
    });
    expect(kyuyo.egovUpdated).toMatch(/Z$/);
    const nyukan = page.laws.find((l) => l.id === "326CO0000000319")!;
    expect(nyukan.abbrev).toContain("入管法");
  });

  it("題名のない法令は括弧内の通称を題名にし、廃止を判定する", () => {
    const old = page.laws.find((l) => l.id === "113DF0000000036")!;
    expect(old.title).toBe("刑法");
    expect(old.repealed).toBe(true);
  });

  it("最新の版から直近の改正法令番号が取れる", () => {
    const rev = page.latestRevisions.find((r) => r.lawId === "325AC1000000095")!;
    expect(rev.amendmentLawNum).toBe("令和八年法律第七十九号");
    expect(rev.promulgateDate).toBe("2026-11-18");
  });

  it("エラー応答は例外", () => {
    expect(() => parseLawList({ message: "bad" })).toThrow(/e-Gov/);
  });
});

describe("e-Gov 改正履歴", () => {
  it("刑法の改正履歴", () => {
    const { lawId, revisions } = parseLawRevisions(fixture("egov-revisions-keiho.json"));
    expect(lawId).toBe("140AC0000000045");
    expect(revisions.length).toBeGreaterThan(5);
    const r2023 = revisions.find((r) => r.amendmentLawNum === "令和五年法律第六十六号");
    expect(r2023?.amendmentLawTitle).toContain("刑法");
    expect(revisions.every((r) => r.lawId === "140AC0000000045")).toBe(true);
  });
});

describe("その他", () => {
  it("URL", () => {
    expect(lawListUrl({ offset: 1000 })).toBe("https://laws.e-gov.go.jp/api/2/laws?law_type=Act&limit=1000&offset=1000");
    expect(lawRevisionsUrl("140AC0000000045")).toBe("https://laws.e-gov.go.jp/api/2/law_revisions/140AC0000000045");
  });

  it("改正種別の表示名", () => {
    expect(amendmentTypeLabel("1")).toBe("新規制定");
    expect(amendmentTypeLabel("3")).toBe("一部改正");
    expect(amendmentTypeLabel("8")).toBe("廃止");
    expect(amendmentTypeLabel(null)).toBe("改正");
  });

  it("番号つきの題名", () => {
    expect(stripLawNumPrefix("明治十三年太政官布告第三十六号（刑法）")).toBe("刑法");
    expect(stripLawNumPrefix("刑法")).toBe("刑法");
  });

  it("法案名から法律名の候補", () => {
    expect(guessLawTitlesFromBill("政治資金規正法の一部を改正する法律案")).toEqual(["政治資金規正法"]);
    expect(guessLawTitlesFromBill("刑法及び刑事訴訟法の一部を改正する法律案")).toEqual(["刑法", "刑事訴訟法"]);
    expect(guessLawTitlesFromBill("一般職の職員の給与に関する法律等の一部を改正する法律案")).toEqual([
      "一般職の職員の給与に関する法律",
    ]);
    expect(guessLawTitlesFromBill("国旗の損壊等の処罰に関する法律案")).toEqual(["国旗の損壊等の処罰に関する法律"]);
  });
});
