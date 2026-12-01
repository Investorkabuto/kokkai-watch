-- 過去の国会(第142回〜)の法案の取り込みに向けた bills の拡張と、件数が増えても重くならないためのインデックス

-- 最新の審議経過の日付(一覧の並べ替え用。収集時に更新し、相関サブクエリをやめる)
ALTER TABLE bills ADD COLUMN last_event_date TEXT;
-- 状態(status_text)を最後に更新した議案一覧ページの国会回次。
-- 今国会の一覧(menu.htm)に載っている法案は今国会の回次になり、「今国会の法案」の絞り込みに使う。
-- 過去の回次のページで、より新しい回次の状態を上書きしないための目印にもなる。
ALTER TABLE bills ADD COLUMN list_session INTEGER;

UPDATE bills SET last_event_date = (SELECT max(date) FROM bill_events e WHERE e.bill_id = bills.id);
-- 既存の行はすべて今国会の一覧から取り込んだもの
UPDATE bills SET list_session = (SELECT max(session) FROM bills);

CREATE INDEX idx_bills_list_session ON bills(list_session, last_event_date DESC);
CREATE INDEX idx_bills_session_event ON bills(session, last_event_date DESC);

-- 使わなくなったインデックス(書き込み行数を増やすだけなので削除)
DROP INDEX IF EXISTS idx_bills_status;
DROP INDEX IF EXISTS idx_bills_session;
