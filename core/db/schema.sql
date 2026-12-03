-- Sunday Worship PPT — SQLite schema (design §4)
-- Single local file DB. Content (bible/hymns/readings) + Service > Slide (flat) hierarchy.

-- PRAGMA는 여기 두지 않는다 — 연결 설정은 런타임마다 다르다(bun: core/db/index.js의 getDb가
-- journal_mode·busy_timeout·foreign_keys를 켠다). Durable Object의 sql.exec는 PRAGMA 대부분을 막는다.

-- =====================================================================
-- CONTENT: 성경 (Bible)
-- =====================================================================
CREATE TABLE IF NOT EXISTS bible_books (
  book_order    INTEGER PRIMARY KEY,   -- 1..66
  name          TEXT NOT NULL,         -- "창세기"
  short_name    TEXT,                  -- "창"
  testament     TEXT,                  -- "old" | "new"
  chapter_count INTEGER
);

-- 책 별칭/약칭 → book_order (예: "요", "요한복음", "요복")
CREATE TABLE IF NOT EXISTS bible_aliases (
  alias      TEXT PRIMARY KEY,
  book_order INTEGER NOT NULL REFERENCES bible_books(book_order) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bible_verses (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  book_order INTEGER NOT NULL REFERENCES bible_books(book_order) ON DELETE CASCADE,
  chapter    INTEGER NOT NULL,
  verse      INTEGER NOT NULL,         -- int 절번호 (v1 호환)
  text       TEXT NOT NULL,
  UNIQUE (book_order, chapter, verse)
);
CREATE INDEX IF NOT EXISTS idx_verses_loc ON bible_verses(book_order, chapter, verse);

-- 전문 검색 (search_bible). 표시에 필요한 위치를 UNINDEXED로 보관.
CREATE VIRTUAL TABLE IF NOT EXISTS bible_fts USING fts5(
  text,
  book_order UNINDEXED,
  chapter    UNINDEXED,
  verse      UNINDEXED,
  tokenize = 'unicode61'
);

-- =====================================================================
-- CONTENT: 찬송가 (Hymns)
-- =====================================================================
CREATE TABLE IF NOT EXISTS hymns (
  number   INTEGER PRIMARY KEY,        -- 찬송가 번호
  title    TEXT NOT NULL,
  category TEXT                        -- 주제/분류 (있으면)
);

CREATE TABLE IF NOT EXISTS hymn_verses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  hymn_number INTEGER NOT NULL REFERENCES hymns(number) ON DELETE CASCADE,
  verse_no    INTEGER NOT NULL,        -- 1,2,3...  (후렴은 0 또는 약속된 값)
  label       TEXT,                    -- "1절" | "후렴" 등 표시 라벨
  text        TEXT NOT NULL,           -- 줄바꿈(\n)으로 구분된 가사 줄
  UNIQUE (hymn_number, verse_no)
);
CREATE INDEX IF NOT EXISTS idx_hymn_verses ON hymn_verses(hymn_number, verse_no);

CREATE VIRTUAL TABLE IF NOT EXISTS hymns_fts USING fts5(
  title, text,
  number UNINDEXED,
  tokenize = 'unicode61'
);

-- =====================================================================
-- CONTENT: 찬양 가사 (Songs) — 기존 찬양 PPT 모음에서 추출한 가사
-- 슬라이드 나눔을 원본 PPT 그대로 보존한다(page_no) → 가져오면 원래 넘김 그대로 재현되고,
-- 필요하면 lines_per_slide로 다시 나눌 수도 있다.
-- 원본 = data/source/songs.json (scripts/extract-song-lyrics.js 산출물, 손으로 고쳐도 됨)
-- =====================================================================
CREATE TABLE IF NOT EXISTS songs (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  title    TEXT NOT NULL,             -- 곡 제목(원본 파일명에서)
  source   TEXT,                      -- 원본 PPT 경로(재추출·확인용)
  pages    INTEGER NOT NULL DEFAULT 0,-- 가사 장 수
  conf     REAL,                      -- OCR 신뢰도 평균(낮으면 검토 대상)
  UNIQUE (title, source)
);

CREATE TABLE IF NOT EXISTS song_pages (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  page_no INTEGER NOT NULL,           -- 1..N (원본 슬라이드 순서)
  text    TEXT NOT NULL,              -- 줄바꿈(\n)으로 구분된 그 장의 가사 줄
  UNIQUE (song_id, page_no)
);
CREATE INDEX IF NOT EXISTS idx_song_pages ON song_pages(song_id, page_no);

CREATE VIRTUAL TABLE IF NOT EXISTS songs_fts USING fts5(
  title, text,
  song_id UNINDEXED,
  tokenize = 'unicode61'
);

-- =====================================================================
-- CONTENT: 교독문 (Responsive readings)
-- =====================================================================
CREATE TABLE IF NOT EXISTS responsive_readings (
  number INTEGER PRIMARY KEY,          -- 교독문 번호
  title  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reading_segments (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  reading_number INTEGER NOT NULL REFERENCES responsive_readings(number) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  role           TEXT NOT NULL,        -- "leader" | "congregation" | "unison"
  text           TEXT NOT NULL,
  UNIQUE (reading_number, position)
);
CREATE INDEX IF NOT EXISTS idx_reading_segments ON reading_segments(reading_number, position);

CREATE VIRTUAL TABLE IF NOT EXISTS readings_fts USING fts5(
  text,
  reading_number UNINDEXED,
  tokenize = 'unicode61'
);

-- =====================================================================
-- HIERARCHY: Service(예배 순서 전체) > Slide  (평면 — Scene 계층 없음)
-- 한 Service = 한 예배의 순서 전체이며, 이 단위가 공유(export/import)된다.
-- =====================================================================
CREATE TABLE IF NOT EXISTS services (
  id              TEXT PRIMARY KEY,    -- ulid
  title           TEXT NOT NULL,
  date            TEXT NOT NULL,
  worship_part    TEXT NOT NULL,       -- "1부" | "2부" | "연합"
  theme_id        TEXT NOT NULL DEFAULT 'dark-blue',
  theme_overrides TEXT,                -- JSON { background?, accent? } — 테마 위 커스텀 색
  transition      TEXT DEFAULT 'none', -- 'none' | 'fade' | 'slide' (발표 전환 효과)
  tracks          TEXT,                -- JSON [{id,name,url,start_slide_id,end_slide_id,loop,volume}] — 사운드 트랙
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  rev             INTEGER NOT NULL DEFAULT 1, -- 예배 정보(제목·날짜·테마·전환·트랙) 버전. 쓰기마다 +1 (낙관적 잠금)
  updated_by      TEXT                 -- 마지막으로 예배 정보를 고친 쪽(tab:<id> | cli | mcp)
);

-- v4: 슬라이드 = background + elements(요소 캔버스). 타입/typed-data 제거.
CREATE TABLE IF NOT EXISTS slides (
  id          TEXT PRIMARY KEY,        -- ulid
  service_id  TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,        -- 예배 순서 내 슬라이드 순번 (연속)
  background  TEXT,                    -- JSON (null = 테마 기본)
  elements    TEXT NOT NULL DEFAULT '[]', -- JSON 배열: text/shape/image + bible/hymn/reading 콘텐츠 요소
  transition  TEXT DEFAULT 'fade',
  hidden      INTEGER NOT NULL DEFAULT 0, -- 1 = 발표에서 건너뜀(편집기엔 남김)
  rev         INTEGER NOT NULL DEFAULT 1, -- 내용(background·elements·transition·hidden) 버전. 쓰기마다 +1.
                                          -- 순서(position)만 밀리는 것은 내용 변경이 아니라 올리지 않는다.
  updated_at  TEXT,
  updated_by  TEXT                     -- 마지막으로 내용을 고친 쪽(tab:<id> | cli | mcp)
);
CREATE INDEX IF NOT EXISTS idx_slides_service ON slides(service_id, position);

-- =====================================================================
-- Templates
-- =====================================================================
CREATE TABLE IF NOT EXISTS templates (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL,
  kind          TEXT NOT NULL,         -- "builtin" | "custom"
  produces      TEXT NOT NULL,         -- "slides" | "service"
  params_schema TEXT NOT NULL,         -- JSON Schema
  spec          TEXT NOT NULL          -- builtin handler ref 또는 declarative blueprint
);

-- =====================================================================
-- Custom themes
-- =====================================================================
CREATE TABLE IF NOT EXISTS custom_themes (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  base_theme TEXT NOT NULL,
  overrides  TEXT NOT NULL             -- JSON
);

-- =====================================================================
-- 전역 설정 (key/value) — 예: library_dir
-- =====================================================================
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- =====================================================================
-- 예배 스냅샷 — 주보 자동 조립(build_weekly_service) 전에 Base를 떠 둔다.
-- payload = worship-service/v2(export_service, 첨부 제외 — 첨부는 uploads에 그대로 있다).
-- import_service(payload)로 그대로 되살린다. 예배를 지워도 스냅샷은 남는다(외래키 없음 — 되살리기용).
-- 예배마다 최근 30개만 남긴다(설계 3.7.6). 예전 data/base-backups/*.json 파일을 대신한다.
-- =====================================================================
CREATE TABLE IF NOT EXISTS service_snapshots (
  id         TEXT PRIMARY KEY,          -- ulid
  service_id TEXT NOT NULL,             -- 뜬 예배
  title      TEXT,                      -- 그때 제목(예배가 지워져도 알아보게)
  slides     INTEGER NOT NULL DEFAULT 0,
  reason     TEXT,                      -- 예: "build_weekly_service 2026-11-29"
  taken_at   TEXT NOT NULL,
  taken_by   TEXT,                      -- updated_by와 같은 글자
  payload    TEXT NOT NULL              -- JSON (worship-service/v2)
);
CREATE INDEX IF NOT EXISTS idx_snapshots_service ON service_snapshots(service_id, taken_at);

-- =====================================================================
-- PPT 라이브러리 인덱스 (파일별 추출 텍스트 캐시, mtime 증분 갱신)
-- =====================================================================
CREATE TABLE IF NOT EXISTS library_index (
  path       TEXT PRIMARY KEY,          -- 절대경로
  name       TEXT NOT NULL,             -- 파일명
  relpath    TEXT,                      -- library_dir 기준 상대경로
  ext        TEXT,                      -- .pptx | .pdf | .ppt | .odp
  size       INTEGER,
  mtime      INTEGER,                   -- 수정시각(ms) — 증분 판단
  pages      INTEGER,                   -- 슬라이드/페이지 수(추정)
  text       TEXT,                      -- 추출 본문 (검색용, .ppt는 빈값)
  indexed_at TEXT
);
