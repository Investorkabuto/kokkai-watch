-- フェーズ3: 法律(e-Gov 法令)と改正履歴、法案との対応
-- 過去の国会の法案(第142回〜)は既存の bills / bill_events にそのまま入れる。

-- 法令(e-Gov 法令 API v2 の laws から。法律以外の政令・省令などは当面対象外)
CREATE TABLE laws (
  id                    TEXT PRIMARY KEY,         -- e-Gov の law_id(例: 140AC0000000045 = 刑法)
  title                 TEXT NOT NULL,            -- 法令名(例: 刑法)
  title_kana            TEXT,
  abbrev                TEXT,                     -- 略称(カンマ区切り。例: 入管法)
  law_num               TEXT NOT NULL,            -- 法令番号(例: 明治四十年法律第四十五号)
  law_type              TEXT NOT NULL,            -- Act / CabinetOrder など
  category              TEXT,                     -- e-Gov の分類(例: 刑事)
  promulgation_date     TEXT,                     -- 公布日(YYYY-MM-DD)
  latest_amendment_date TEXT,                     -- 直近の改正の公布日
  egov_updated          TEXT,                     -- e-Gov 側の更新日時
  repealed              INTEGER NOT NULL DEFAULT 0,
  fetched_at            TEXT NOT NULL,
  revisions_fetched_at  TEXT                      -- 改正履歴を最後に取得した日時(NULL = 未取得)
);
CREATE INDEX idx_laws_title ON laws(title);
CREATE INDEX idx_laws_category ON laws(category, latest_amendment_date DESC);
CREATE INDEX idx_laws_revisions_pending ON laws(revisions_fetched_at);

-- 改正履歴(e-Gov の law_revisions。1行 = その法令の1つの版)
CREATE TABLE law_revisions (
  id                        TEXT PRIMARY KEY,     -- e-Gov の law_revision_id
  law_id                    TEXT NOT NULL REFERENCES laws(id) ON DELETE CASCADE,
  amendment_law_id          TEXT,                 -- 改正した法令の law_id
  amendment_law_title       TEXT,                 -- 改正法令名(例: 刑法及び刑事訴訟法の一部を改正する法律)
  amendment_law_num         TEXT,                 -- 改正法令番号(例: 令和五年法律第六十六号)
  amendment_promulgate_date TEXT,                 -- 改正の公布日
  amendment_enforcement_date TEXT,                -- 改正の施行日
  amendment_type            TEXT,                 -- 新規制定 / 一部改正 など(e-Gov の値)
  status                    TEXT                  -- CurrentEnforced / UnEnforced / PreviousEnforced など
);
CREATE INDEX idx_law_revisions_law ON law_revisions(law_id, amendment_promulgate_date DESC);
CREATE INDEX idx_law_revisions_num ON law_revisions(amendment_law_num);

-- 法案から成立した法律の番号(公布日の元号年 + 法律番号。例: 令和八年法律第七十九号)
ALTER TABLE bills ADD COLUMN promulgated_law_num TEXT;
CREATE INDEX idx_bills_law_num ON bills(promulgated_law_num);

-- 法案と法令の対応(1つの法案が複数の法律を改正することがある)
CREATE TABLE bill_laws (
  bill_id  TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  law_id   TEXT NOT NULL REFERENCES laws(id) ON DELETE CASCADE,
  relation TEXT NOT NULL,                         -- enacts(新規制定)/ amends(一部改正)/ repeals(廃止)
  PRIMARY KEY (bill_id, law_id)
);
CREATE INDEX idx_bill_laws_law ON bill_laws(law_id);
