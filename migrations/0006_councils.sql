-- 審議会・会議体の動き(法案の「上流」)
-- 省庁発表(announcements)のタイトルから抽出したものと、RSS に出てこない重要会議体
-- (法制審議会・経済財政諮問会議・税制調査会)の開催一覧ページから取得したものを保存する。

-- 会議体(審議会・分科会・部会・検討会など。親子関係を持つ)
CREATE TABLE councils (
  id                 TEXT PRIMARY KEY,           -- cn_ + 上位からの完全名の SHA-1 先頭12桁(councilIdFor)
  name               TEXT NOT NULL,              -- 自身の名前(例: 外国為替等分科会)
  path               TEXT NOT NULL UNIQUE,       -- 上位からの完全名(空白区切り。例: 関税・外国為替等審議会 外国為替等分科会)
  parent_id          TEXT REFERENCES councils(id),
  depth              INTEGER NOT NULL,           -- 0 = 最上位
  ministry           TEXT,                       -- 所管(最初に見つかった発表の省庁)
  important          INTEGER NOT NULL DEFAULT 0, -- 重要会議体(最上位の名前で判定。子にも引き継ぐ)
  url                TEXT,                       -- 会議体のページ(分かる場合)
  event_count        INTEGER NOT NULL DEFAULT 0, -- 自身の動きの件数(子は含まない)
  last_activity_date TEXT,                       -- 自身と子孫の最新の動きの日付
  last_event_kind    TEXT,                       -- 自身の直近の動きの種別
  first_seen_at      TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX idx_councils_parent ON councils(parent_id);
CREATE INDEX idx_councils_activity ON councils(important DESC, last_activity_date DESC);
CREATE INDEX idx_councils_recent ON councils(last_activity_date DESC);

-- 会議体の動き
CREATE TABLE council_events (
  id              TEXT PRIMARY KEY,              -- ce_ + (council_id + URL) の SHA-1 先頭16桁
  council_id      TEXT NOT NULL REFERENCES councils(id) ON DELETE CASCADE,
  announcement_id TEXT,                          -- announcements.id(RSS 由来の場合)
  source          TEXT NOT NULL,                 -- rss / moj_housei / keizai_shimon / zeicho
  kind            TEXT NOT NULL,                 -- toshin / report / interim / minutes / summary / materials / notice / meeting / other
  session_no      INTEGER,                       -- 回次(第◯回)
  held_on         TEXT,                          -- 開催日(分かる場合)
  date            TEXT NOT NULL,                 -- 並べ替え用の日付(開催日、なければ公表日)
  title           TEXT NOT NULL,
  url             TEXT NOT NULL,                 -- 一次資料
  agenda          TEXT,                          -- 議題(開催一覧ページ由来の場合)
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_council_events_council ON council_events(council_id, date DESC);
CREATE INDEX idx_council_events_date ON council_events(date DESC);
CREATE INDEX idx_council_events_kind ON council_events(kind, date DESC);

-- 収集の進み具合(announcements をどこまで分類したか、次に見る外部ページ)
CREATE TABLE council_cursor (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  last_first_seen_at  TEXT NOT NULL DEFAULT '',
  last_announcement_id TEXT NOT NULL DEFAULT '',
  external_index      INTEGER NOT NULL DEFAULT 0
);

-- 新しい発表だけを順に読むための索引
CREATE INDEX idx_announcements_first_seen ON announcements(first_seen_at, id);
