import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildProgress,
  decodeAuto,
  FIRST_LISTED_SESSION,
  normalizeBillStatus,
  parseBillKeika,
  parseBillList,
  parseListSession,
  shugiinSessionBillListUrl,
} from "../src";

const sjis = (name: string) => decodeAuto(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

describe("国会回次ごとの議案一覧", () => {
  it("URL と回次の読み取り", () => {
    expect(shugiinSessionBillListUrl(211)).toBe("https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/kaiji211.htm");
    expect(FIRST_LISTED_SESSION).toBe(142);
    expect(parseListSession(sjis("shugiin-kaiji211.sjis.htm"))).toBe(211);
    expect(parseListSession(sjis("shugiin-gian-menu.sjis.htm"))).toBe(222);
    expect(parseListSession("<html></html>")).toBeNull();
  });

  it.each([
    ["shugiin-kaiji211.sjis.htm", 211],
    ["shugiin-kaiji142.sjis.htm", 142],
  ])("%s を解析できる(重複・番号なしの行を除く)", (file, session) => {
    const url = shugiinSessionBillListUrl(session);
    const bills = parseBillList(sjis(file), url);
    expect(bills.length).toBeGreaterThan(150);
    expect(new Set(bills.map((b) => b.id)).size).toBe(bills.length);
    expect(bills.every((b) => b.number > 0)).toBe(true);
    expect(bills.every((b) => b.keikaUrl?.startsWith("https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/"))).toBe(true);
    // その国会の提出分が大半で、前の国会からの継続分も含む
    expect(bills.filter((b) => b.session === session).length).toBeGreaterThan(bills.length / 2);
    expect(bills.some((b) => b.session < session)).toBe(true);
  });

  it("参議院回付案の行ではなく、議案本体の行を採用する", () => {
    const bills = parseBillList(sjis("shugiin-kaiji211.sjis.htm"));
    const b = bills.find((x) => x.id === "211-kaku-12");
    expect(b?.statusText).toBe("成立");
    expect(b?.keikaUrl).toMatch(/1DD8476\.htm$/);
  });
});

describe("古い国会の審議経過", () => {
  it("平成10年の衆法を読む", () => {
    const k = parseBillKeika(sjis("shugiin-keika-139shu18.sjis.htm"));
    expect(k.submitter).toBe("熊代 昭彦君外四名");
    expect(k.lawNumber).toBe("7");
    const prom = k.events.find((e) => e.stage === "promulgated");
    expect(prom).toMatchObject({ date: "1998-03-25", result: "7" });
    expect(k.events.find((e) => e.stage === "plenary_decided" && e.house === "衆議院")).toMatchObject({
      date: "1998-03-19",
      result: "可決",
    });
    expect(buildProgress(k.events).at(-1)?.state).toBe("done");
  });
});

describe("状態の正規化(過去の国会の文言)", () => {
  it.each([
    ["参議院回付案(同意)", "passed"],
    ["参議院回付案（同意）", "passed"],
    ["両院承認", "passed"],
    ["衆議院で閉会中審査", "pending"],
    ["本院議了", "other"],
  ])("%s → %s", (text, status) => {
    expect(normalizeBillStatus(text)).toBe(status);
  });
});
