-- 法律一覧(最近改正された法律・分野別)を全件走査せずに出すための索引
CREATE INDEX idx_laws_latest_amendment ON laws(latest_amendment_date DESC);
