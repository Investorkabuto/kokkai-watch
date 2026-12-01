-- いまの国会: 会期、本会議・委員会の開会予定、本会議の採決結果
-- (0004 とは独立。他テーブルへの外部キーは持たない)

-- 国会の会期(衆議院「国会会期一覧」から)
CREATE TABLE diet_sessions (
  session        INTEGER PRIMARY KEY,     -- 国会回次
  kind           TEXT NOT NULL,           -- 常会 / 臨時会 / 特別会
  convened_on    TEXT NOT NULL,           -- 召集日
  planned_end_on TEXT NOT NULL,           -- 会期末(延長を含む。終了していれば終了日)
  ended_on       TEXT,                    -- 会期終了日(会期中は NULL)
  total_days     INTEGER NOT NULL,
  extended_days  INTEGER NOT NULL DEFAULT 0,
  dissolved      INTEGER NOT NULL DEFAULT 0,
  fetched_at     TEXT NOT NULL
);

-- 本会議・委員会などの開会予定(と、開かれた本会議の議題)
CREATE TABLE diet_schedule (
  id          TEXT PRIMARY KEY,           -- <院>|<日付>|<会議名>
  date        TEXT NOT NULL,
  house       TEXT NOT NULL,              -- 衆議院 / 参議院
  name        TEXT NOT NULL,              -- 本会議 / ○○委員会 など
  start_time  TEXT,                       -- 例: 午後1時
  place       TEXT,
  agenda_json TEXT,                       -- 議題 [{title, bill_id}](本会議の議事日程)
  url         TEXT,
  fetched_at  TEXT NOT NULL
);
CREATE INDEX idx_diet_schedule_date ON diet_schedule(date, house);

-- 本会議の採決結果
--   参議院: 本会議投票結果(会派別の賛否)
--   衆議院: 本会議の議事経過(可否と全会一致かどうか。会派別の賛否は bills.vote_json)
CREATE TABLE diet_votes (
  id          TEXT PRIMARY KEY,           -- 参: 投票結果ページのファイル名 / 衆: shu|<日付>|<件名>
  house       TEXT NOT NULL,
  session     INTEGER NOT NULL,
  date        TEXT NOT NULL,
  title       TEXT NOT NULL,              -- 案件名(原文)
  item_title  TEXT NOT NULL,              -- 件名(提出者などの括弧を除いた形)
  bill_id     TEXT,                       -- 対応する法案(見つかった場合)
  result      TEXT,                       -- 可決 / 否決 / 同意 など
  unanimous   INTEGER NOT NULL DEFAULT 0,
  yes         INTEGER,                    -- 賛成票(参議院の押しボタン投票のみ)
  no          INTEGER,
  groups_json TEXT,                       -- [{name, members, yes, no}]
  url         TEXT NOT NULL,
  fetched_at  TEXT NOT NULL
);
CREATE INDEX idx_diet_votes_date ON diet_votes(date DESC, house);
CREATE INDEX idx_diet_votes_bill ON diet_votes(bill_id);
