CREATE TABLE IF NOT EXISTS download_stats (
  minute_utc TEXT NOT NULL,
  version TEXT NOT NULL,
  lang TEXT NOT NULL,
  action TEXT NOT NULL,
  total INTEGER NOT NULL,
  first_clicks INTEGER NOT NULL,
  PRIMARY KEY (minute_utc, version, lang, action)
) WITHOUT ROWID;

CREATE VIEW IF NOT EXISTS download_daily AS
SELECT date(minute_utc, '+9 hours') AS day_jst, version, lang,
       sum(iif(action = 'view', total, 0)) AS views,
       sum(first_clicks) AS clicked_views,
       round(100.0 * sum(first_clicks) / sum(total) FILTER (WHERE action = 'view'), 1) AS ctr_pct,
       sum(iif(action = 'mac-arm64', total, 0)) AS mac_arm64,
       sum(iif(action = 'mac-x64', total, 0)) AS mac_intel,
       sum(iif(action = 'windows-x64', total, 0)) AS windows
FROM download_stats
GROUP BY day_jst, version, lang;
