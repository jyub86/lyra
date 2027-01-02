# Lyra 클라우드 — 1단계(미리보기, 읽기 전용) · 2단계(편집 · 원격 MCP 쓰기 · 공존 — 옮기는 날만 남음)

설치판(Bun 실행파일)과 **같은 Tool Registry·도구 코드**를 Cloudflare 위에서 돌린다. 설계는 `lyra-cloud-design.md` 2·3·7·8.1장.

```
브라우저·Claude ──▶ Cloudflare Access(로그인·서비스 토큰)
  ──▶ Worker(src/worker.js): 정적 자산 · Access JWT 확인 · 라우팅 (본문은 읽지 않는다)
        /api/* · /ws · /mcp  ──▶ 교회 Durable Object(src/church.js): SQLite + Registry + WebSocket 방 + 원격 MCP
        /uploads/<sha256>.<ext> ──▶ R2 media/<sha256>.<ext> (Range · 불변 캐시)
        /v/<토큰>[/data | /m/<sha256>.<ext> | /p/<영상 sha256>.jpg] ──▶ 공개 보기 링크(로그인 없음 · 이 경로만 Access Bypass) → DO가 토큰·허용 목록 판단 → R2
```

- **클라우드에는 내보내기가 없다**(오너 결정 2026-12-04): PDF·이미지·`.lyra` 내보내기는 설치판에서만. 보여 줄 때는 공개 보기 링크.
  `.lyra`·예전 JSON **가져오기도 없다**(오너 결정 2026-12-05) — 설치판(방송실 PC 등)은 그대로 `.lyra`를 만들고 받는다.
- **Workers 무료 플랜**에 맞춘다: 클라우드 경로의 어떤 요청도 Worker CPU 10ms를 넘지 않는다(아래 스테이징 실측).

- **읽기 전용**(`LYRA_READONLY="1"`): 쓰기 도구는 Registry의 `execute()`가 `READONLY`로 거절한다. 발표 넘기기(`present_*`)만 된다.
- **역할**: Worker는 JWT에서 **누구인지**(이메일 또는 서비스 토큰 Client ID)만 뽑아 `x-lyra-actor`로 넘기고(밖에서 온 같은 헤더는 지운다),
  DO가 `members`·`service_principals` 표에서 역할을 정한다. 표에 없으면 403. 원격 MCP는 역할 상한(기본 편집자).
- **원격 MCP**: DO 안에서 `createMcpHandler`(무상태, MCP SDK v2 저수준 `Server`) + `core/mcp-core.js`(설치판 stdio와 같은 함수).
  읽기 26개 = 설계의 읽기 22 + `whoami`·`get_service_outline`·`get_slides` + `get_service_snapshots`(0단계에서 생긴 읽기 도구). 이름순, 결과 10만 자에서 자름.
  `content_status`·`list_fonts`는 같은 이름의 클라우드판(`src/cloud.tools.js`)이다(설치판판은 원본 폴더·실행파일 자산을 본다).
- **미디어**는 Access 정책이 문지기다(Worker가 JWT를 확인하지만 멤버 표는 보지 않는다 — DO 요청을 아끼려고. 내용 주소라 이름을 알아야 한다).
  → Access 허용 이메일 목록을 `members` 표와 맞춰 둔다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `wrangler.jsonc` | Worker·DO(SQLite)·R2·정적 자산. **계정·도메인·비밀값 없음**(공개 저장소) |
| `src/worker.js` | 라우팅, Access JWT 확인, `/uploads` → R2, `/_migrate/*`(이전 전용) |
| `src/access.js` | Access JWT(RS256, JWKS 모듈 메모리 캐시) · 개발용 우회(`devIdentity`) |
| `src/church.js` | 교회 DO: 런타임 꽂기 · 스키마 · 도구 · WebSocket(Hibernation) · MCP |
| `src/do-runtime.js` | DB 어댑터(`sql.exec`·`transactionSync`) · R2 저장소 어댑터 |
| `src/members.js` | `members`·`service_principals`·`members_log` 표, 역할 결정, 멤버 더하기·역할 바꾸기·빼기 규칙(마지막 관리자·자기 자신·50석) |
| `src/members.tools.js` | 멤버 관리 도구 6개(`min_role: "admin"` · `remote: false`) — 편집기 ⚙예배 → 👥 멤버 관리 |
| `src/access-sync.js` | Access 멤버 정책 맞추기 — 스위치(`LYRA_ACCESS_SYNC`) · 바뀐 이메일만 · 다시 읽어 확인 · 꺼져 있으면 붙여 넣을 `cf` 명령 |
| `src/mcp.js` | 원격 MCP(`createMcpHandler` + `core/mcp-core.js`) · 쓰기 전후에 `mcp-guard` |
| `src/mcp-guard.js` | 원격 MCP 쓰기 한도(행위자별 분당 60회) · `mcp_log` 표 |
| `src/migrate-do.js` | 이전 도구가 부르는 DO 쪽 적재·확인 끝점 |
| `src/cloud.tools.js` | 클라우드판 `content_status`·`list_fonts`·`get_video_poster` + `create_upload`·`finish_upload`·`cancel_upload` + `get_download_link`(미디어만) + 보기 링크 4개(`create_view_link`·`list_view_links`·`update_view_link`·`revoke_view_link`, 편집자 이상) + `set_mcp_max_role`·`list_mcp_log` |
| `src/uploads.js` | media·upload_sessions 표, 올리기 주소(presigned/relay)·마치기·확인 |
| `src/library.js` | PPT 라이브러리: `library_items` 표 · trigram + instr 검색 · 만들기(R2 확인 + 핀)·고치기·지우기(핀만 풀기) · 장 고르기 |
| `src/library.tools.js` | 라이브러리 도구 7개 — 찾기·보기(검토자 이상)·예배에 넣기(자동화 이상, 원격 MCP에도) · 올리기·고치기·지우기(편집자 이상, `remote: false`) |
| `../client/shared/cloud-library.js` | 브라우저 라이브러리 올리기 — 원본 sha256 → pdf.js 1920 WebP + 글자 층 + 표지 → 25장씩 주소 → PUT → 항목 만들기 |
| `src/sigv4.js` | presigned URL(SigV4, WebCrypto만) |
| `src/media-scan.js` | 옛 파일 media 행 만들기(DO 알람, R2 목록 100개씩 — 알람당 CPU 3~6ms) |
| `src/view-links.js` | 공개 보기 링크: 토큰(해시만 저장)·만료·취소 · 링크마다 숨긴 장 포함 여부(`include_hidden`) · 그 링크가 보여 주는 장만 담은 내용 · 미디어·대표 프레임 허용 목록 · 하루 상한(DO) |
| `../client/viewer/` | 보기 링크 화면(`/v/_/`로 서빙) — 같은 렌더러 · 기본 = 전체 장 목록(한눈에) · 누르면 한 장씩 크게(키·탭·밀기) · 편집 UI 없음 |
| `migrate/migrate.js` | 이전 도구(오너의 맥에서 실행) — `plan`·`run`·`members`·`verify` + 옮기는 날 `sync`(바뀐 행만 · 지운 행 지우기) |
| `migrate/library-migrate.js` | 맥 PPT 라이브러리 → 클라우드 라이브러리(오너의 맥에서 — 설치판 변환기로 굽고 편집자로 올린다 · `--dry-run` · 하루 행 예산 · 이어 하기) |
| `migrate/rollback.js` | 되돌리기 — DO 덤프 + R2 → 설치판 `worship.db` + `uploads/`(클라우드에 쓰지 않는다) |
| `scripts/build-assets.js` | `client/`·`themes/`·`data/fonts` → `public/`(복사만) |
| `scripts/deploy-config.js` | 주소를 넣은 배포 설정(`.wrangler.deploy.jsonc`, git 제외) |
| `test/*.test.js` | 단위 시험(루트 `bun run test`에 같이 돈다) |
| `test/e2e-local.js` | 1단계 완료 기준 52개 — `wrangler dev`(읽기 전용)에 대고(성경 본문·4바이트 미디어 2개는 실데이터 사본이 있어야 통과) |
| `test/e2e-write.js` | 2단계 쓰기 경로 29개 — `bun run dev:write`에 대고(합성 데이터 · 내보내기·`.lyra` 가져오기 경로가 없는지 포함) |
| `test/e2e-editor.js` | 클라우드 편집기를 헤드리스 크롬으로 — 업로드·PDF 가져오기·성구·내보내기·`.lyra` 가져오기 메뉴 없음·보기 링크(만들기 · 새 브라우저로 목록 · 한 장씩 넘기기 · "숨긴 장" 끄기 · 취소 · 검토자) 18개 |
| `test/e2e-mcp.js` | 원격 MCP 쓰기 35개 — 역할별 목록(보기 링크 도구는 편집자만)·봇·업로드·`build_weekly_service`·내려받기 링크·보기 링크·로그·한도(합성 데이터) |
| `test/e2e-view.js` | 공개 보기 링크 97개 — `wrangler dev`를 스스로 띄워(포트 8789) 로그인 없이 열기 · 숨긴 장 포함/빼기 · 미디어·대표 프레임 허용 목록 · 휴대폰·아이패드·PC 목록과 한 장씩 보기(헤드리스 크롬, 화면 사진) · 170장 요청 수 · 취소·만료·하루 상한·역할·헤더 |
| `test/e2e-library.js` | PPT 라이브러리 58개 — wrangler dev(포트 8791)를 스스로 띄워 API(역할·행 수·중복·검색·범위·보기 링크) + 헤드리스 크롬(데스크톱·아이패드·휴대폰 — 올리기·찾기·넣기·고치기·지우기, 화면 사진) |
| `test/e2e-library-migrate.js` | 라이브러리 옮기기 32개 — wrangler dev(포트 8792)를 스스로 띄워 합성 .pptx·.ppt(LibreOffice가 만든 진짜 파일)·PDF + 합성 설치판 DB로 미리 보기·역할·예산 멈춤·이어 하기·행 수·검색 글자·넣기·원본 그대로 |
| `test/e2e-members.js` | 멤버 관리 29개 — wrangler dev(포트 8790)를 Access 수동 → 자동(가짜 Cloudflare API)으로 스스로 두 번 띄우고 헤드리스 크롬으로 화면까지(합성 데이터) |
| `test/e2e-cutover.js` | 옮기는 날·되돌리기 18개 — wrangler dev를 읽기 전용 → 쓰기 가능으로 스스로 띄워 sync·verify·설치판 읽기 전용·이번 주 받기·rollback(합성 데이터) |
| `../scripts/lyra-remote.js` | 주보 자동화용 셸 클라이언트(whoami 확인 · 업로드 · 도구 호출) — Claude Code와 같은 설정 파일을 읽는다 |
| `test/cpu-bench.mjs` | Worker·DO의 요청당 CPU를 V8(Node)에서 잰다 |

## 로컬에서 돌리기

```sh
cd cloud && bun install
# 개발용 인증 우회 켜고(localhost에서만 동작) 상태는 저장소 밖에 둔다(실데이터 사본이 들어간다)
LYRA_DEV_STATE=~/lyra-cloud-dev bun run dev:local          # http://127.0.0.1:8787
```

개발용 우회는 `LYRA_DEV_AUTH_BYPASS=1`(명령줄 `--var`로만, 설정 파일에 없음) **그리고** 요청 호스트가 localhost일 때만 열린다.
신원은 `x-lyra-dev-user: <이메일>` / `x-lyra-dev-bot: <Client ID>` 헤더, 없으면 `LYRA_DEV_USER`(브라우저용).

```sh
# 데이터 싣기(원본 DB는 사본으로, 작업 폴더는 저장소 밖)
export LYRA_MIGRATE_TOKEN=dev-migrate-token LYRA_DEV_USER=admin@example.org
bun run cloud/migrate/migrate.js members --url http://127.0.0.1:8787 --state ~/lyra-migrate --file cloud/test/dev-members.json
bun run cloud/migrate/migrate.js plan   --db <사본>/worship.db --uploads <사본>/uploads
bun run cloud/migrate/migrate.js run    --db <사본>/worship.db --uploads <사본>/uploads --url http://127.0.0.1:8787 --state ~/lyra-migrate
bun run cloud/migrate/migrate.js verify --db … --uploads … --url http://127.0.0.1:8787 --state ~/lyra-migrate
bun run cloud/test/e2e-local.js                                   # 45개 확인
npx @modelcontextprotocol/inspector --cli http://127.0.0.1:8787/mcp --transport http --method tools/list --header "x-lyra-dev-user: reviewer@example.org"
```

## 이전 도구

- **미디어**: 슬라이드 배경·요소, 사운드 트랙, 템플릿 spec, 배경 라이브러리, 예배 스냅샷이 **실제로 쓰는** `/uploads` 파일만 sha256을 구해
  R2 `media/<sha256>.<ext>`로 올린다(같은 내용은 한 번). sha256은 R2가 `put`에서 직접 확인한다. 고아 파일은 올리지 않는다.
- **url 치환**: 기존 `remapAssets`·`remapTracks`(`core/lib/asset-refs.js`로 옮김 — `export_service`·`import_service`와 같은 함수).
  url이 바뀌지 않은 행은 원본 글자를 그대로 보낸다. `settings.library_dir`(맥 폴더 경로)은 옮기지 않는다.
- **하루 행 쓰기 예산**: DO 응답의 `rows_written`(SQLite가 센 실제 값)을 UTC 날짜별 장부에 적고, 다음 묶음이 예산(기본 9만 —
  무료 10만에서 1만은 평소 사용 몫)을 넘으면 멈춘다. 다시 실행하면 표마다 마지막 rowid부터 잇는다. 같은 묶음을 다시 보내도
  덮어쓰기(upsert)라 안전하다. 표마다 첫 묶음은 20행(행당 비용 재기). 같은 작업 폴더를 두 번 동시에 돌리면 잠금이 막는다.
- **묶음 크기**: FTS 150행 · slides 200행 · 나머지 400행(무료 플랜 DO CPU 대비, 아래 CPU 표).

실데이터 사본으로 `wrangler dev`(workerd 로컬)에 실은 결과(행 쓰기는 DO가 돌려준 값):

| 묶음 | 행 | 행 쓰기 | 메모 |
|---|---:|---:|---|
| 앱 데이터(예배 22 · 슬라이드 3,485 · 템플릿 16 · 설정 1) | 3,524 | 10,525 | 인덱스 2개인 표는 행당 3 |
| 찬송·찬양·교독문(+FTS) | 10,921 | 28,577 | |
| 성경 책·별칭 | 198 | 330 | |
| 성경 본문 31,088절 | 31,088 | 94,819 | 행당 3.06(표+인덱스 2+AUTOINCREMENT) |
| 성경 FTS | 31,088 | 31,088 | **FTS는 행당 1**(내부 표 쓰기는 안 잡힌다 — 배포판 분석과 일치, 확정) |
| **합계** | 76,819 | **165,339** | 예산 9만 → **이틀**(설계의 추정 15만·3일보다 적다) |

- 미디어: 참조 url 630개 → 파일 **588개 · 210.0MB**(같은 내용 42개를 하나로).
- 검증: 예배 22/22 슬라이드 수 일치, 표 18개 행 내용 일치(FTS는 행 수), 미디어 588/588 크기·sha256 일치, 클라우드 데이터의 `/uploads` 참조 588개 모두 새 형식·존재.
- 중간에 `kill -9`로 끊고 다시 실행 → 체크포인트부터 이어서 끝, 검증 일치.
- **배포판에서 확정(2026-12-04)**: 실제 이전에서 Cloudflare 분석의 행 쓰기가 이전 장부와 맞았다 — **FTS 쓰기는 색인한 행당 1행으로 과금**된다
  (내부 표 `%_content`·`%_data` 쓰기는 따로 잡히지 않는다). 표 18개 일치 · 미디어 588/588 · 임시 `/_migrate` 접근 제거까지 끝.
  이후 행 쓰기 계산(찬양 가사 저장·성경 재적재 등)은 이 값을 쓴다.

## CPU (무료 플랜: 요청당 10ms)

`node cloud/test/cpu-bench.mjs <worship.db 임시 사본>` — 같은 코드 경로를 V8(Node 22, M1 Max)에서 잰 값. Workers도 V8이지만
배포 기기는 더 느릴 수 있으니 **배포 후 Workers Logs의 CPU 값으로 확정**한다.

| 요청 | CPU |
|---|---:|
| Worker: Access JWT 확인(키 캐시됨) + 헤더 정리 | 약 0.13ms |
| Worker: 첫 요청(JWKS 읽고 키 가져오기) | 약 1.0ms |
| DO MCP `tools/list`(26개) | 1.6ms |
| DO MCP `get_service`(208장 → 10만 자에서 자름) | 3.3ms |
| DO MCP `get_service_outline`(208장) | 3.5ms |
| DO MCP `get_slides`(100장) | 2.4ms |
| DO MCP `search_bible` · `get_bible_passage` | 1.3 · 0.4ms |
| DO 편집기 HTTP `get_service`(208장, 자르지 않음) | 2.6ms |
| DO 이전 묶음: slides 400행 · bible_verses 400행 · bible_fts 400행 | 5.0 · 2.4 · 10.4ms → FTS는 150행으로 |

## 배포 (2단계 전, 1단계 미리보기)

주소는 저장소에 넣지 않는다: `bun run deploy:config <주소>` → `.wrangler.deploy.jsonc`(git 제외)에 커스텀 도메인·`LYRA_HOSTNAME`이 들어간다.
비밀값은 `npx wrangler secret put`으로만: `ACCESS_TEAM_DOMAIN`(https://<팀>.cloudflareaccess.com), `ACCESS_AUD`(편집기 앱·/mcp 앱 AUD를 쉼표로),
`LYRA_MIGRATE_TOKEN`(이전이 끝나면 `wrangler secret delete`). 순서는 PR 본문의 체크리스트를 따른다 — **Access 보호를 확인하기 전에는 실데이터를 올리지 않는다.**
클라우드를 원본으로 바꾸는 날(쓰기 열기 · `--writable`)의 순서·되돌리기는 `docs/cloud-cutover.md`.

## 아직 아닌 것

- 오프라인 발표 준비(3단계 — 앱 설치(PWA)·서비스 워커 껍데기는 v4.46에 있다: `cloud/pwa/` · CLAUDE.md v4.46. 오프라인 캐시는 그 서비스 워커를 늘린다).
- 편집기 실행 취소의 actor — 지금은 `tab:<id>`로 내 변경을 찾는다(클라우드 HTTP actor는 이메일이라 3단계에서 맞춘다).
- 예전(2025년판) MCP 클라이언트는 무상태라 `client` 이름을 못 남긴다(2026-07-28판은 요청마다 실어 와서 남는다).

## 발표 세션 · 접속자 표시(2단계 1번)

- **발표 = ▶ 발표로 시작하는 세션**(`present_start`). 편집기에서 예배를 열거나 바꾸는 것은 발표 화면에 영향이 없다.
  같은 예배로 다시 시작하면 위치를 지키고, 다른 예배면 첫 장부터 새 세션(편집기는 바꾸기 전에 확인을 받는다).
  세션에 누가(Access 이메일)·언제 시작했는지가 남아 편집기 "발표중" 표시의 툴팁에 보인다.
- **발표 상태는 DO SQLite(`present_state` 표, 행 1개)에 둔다** — 예전에는 `present.tools.js` 모듈 변수였다. DO가 WebSocket을 쥔 채
  메모리에서 내려가면(Hibernation) 모듈 변수가 사라져 epoch가 바뀐 것처럼 보이고, 발표 화면이 그 순간의 휴대폰 리모컨 명령을
  "서버 재시작"으로 읽어 자기 위치로 덮어쓴다. 넘길 때마다 행 쓰기 1 — 일요일 하루 수백 행. 같은 격리 공간의 교회 DO들이
  발표 상태를 나눠 쓰던 문제도 함께 사라졌다. 실측: wrangler dev를 껐다 켜도 epoch·seq·세션 그대로.
- **접속자 표시**(소프트 — 잠그지 않는다): 편집기가 `{type:"presence", tab, service_id, slide_id, editing, device}`를 WebSocket으로
  보내면(바뀔 때만, 1.5초 주기 확인) DO가 소켓 attachment에 두고 **Access 신원을 서버가 붙여** 다른 편집기에 목록을 돌린다
  (보낸 쪽이 적은 `who`는 버린다). 상단바에 같은 예배를 보는 사람, 슬라이드 목록에 그 사람이 고른 장(✎ = 편집 중),
  지금 장을 남이 고치는 중이면 캔버스 위에 한 줄 안내. 덮어쓰기는 여전히 rev(`base_rev`)가 막는다.
  메시지는 행 쓰기가 없다(attachment는 메모리·Hibernation 직렬화). 휴대폰(≤767px)에서는 상단바 표시를 숨긴다.

## 여러 발표 세션(v4.39)

2026-12-07 오너 요청 "한 번에 하나의 세션밖에 사용할 수 없다" — 본당·교육관처럼 **여러 발표를 동시에 따로** 돌린다.

- **세션마다 `present_state` 행 하나**: 기본 세션 `main`(이름 "기본") = 예전 `'current'` 행 그대로, 다른 세션 = `'s:<id>'` 행.
  예배 · 장 · 블랙아웃 · seq/epoch · 이름 · 시작한 사람/때 · 마지막 조작 · 마지막으로 넘긴 사람(`driver` — 잠금이 아니라 이어받기 안내용).
  **넘기기 한 번 = 행 쓰기 1**(예전과 같다 — 세션이 늘어도 넘기기당 비용은 그대로). 시작 = 행 쓰기 2.
- **최대 8개**(기본 포함). 발표 화면이 없는 채 **12시간** 쉰 세션은 목록을 보거나 그 세션을 읽고·넘길 때 끝난다(알람·타이머를 쓰지 않는다 — 깨어 있을 이유를 만들지 않게).
  기본 세션은 끝나지 않고 비워진다(예배 없음). 시험은 `--var LYRA_PRESENT_IDLE_MS:15000`.
- **WebSocket 태그**: 발표 화면 `["presenter", "p:<세션>"]`, 편집기·휴대폰 리모컨 `["viewer"]` + attachment `follow`(고른 세션 — `{type:"follow", session}`로 바꾼다).
  넘기기 소식은 그 세션의 발표 화면 + 그 세션을 따르는 viewer에만 간다(다른 세션 소켓은 깨우지 않는다). 세션 목록(`{type:"sessions"}`)은 viewer 모두에.
- **발표 화면 주소** `/presenter/?s=<세션>` — **세션 없는 예전 주소 `/presenter/` = 기본 세션**. 방송실 PC 즐겨찾기·검토자 토큰은 **바꿀 것이 없다**.
  세션 이름은 창 제목·안내에만 보이고 출력 화면에는 없다.
- **원격 MCP**: `get_presentation_state(session?, sessions?)` — 인자 없으면 예전처럼 기본 세션, `sessions:true`면 열린 세션 목록. 넘기기·이름 바꾸기·끝내기는 원격 MCP에 없다(예전처럼).
- 역할은 예전 그대로: 시작·넘기기·이름 바꾸기·끝내기 = 자동화·편집자·관리자(access change), 검토자 = 따라 보기만(넘기기 403).

| 실측 | 결과 |
|---|---|
| 로컬 wrangler dev(`cloud/test/e2e-sessions.js`) — 세 세션 번갈아 18번 | 모두 200 · 넘기기마다 **행 쓰기 1** · 읽기 ≤2 · 왕복 중앙 4ms / 최대 9ms |
| **스테이징(무료 플랜, 2026-12-07)** — 세션 셋 + 발표 화면 소켓 셋 + 편집기 소켓 하나(Bun WebSocket · 서비스 토큰) · 4초 간격 | 넘기기 36번 Worker CPU **0~1ms** · DO **0~1ms** · 행 쓰기 1 · 읽기 ≤2 · 왕복 중앙 62~69ms |
| 스테이징 — 그 밖의 경로 | `present_start` Worker 1 / DO 0~1ms(행 쓰기 2) · `get_presentation_state(sessions)` Worker 1~3 / DO 0~2ms · `present_session_end` Worker 1 / DO 0~1ms · `/ws` 연결 Worker 1~4 / DO 0~1ms · 배포 뒤 첫 요청 DO 10ms(한 번) |
| 스테이징 — 나뉨 | 발표 화면 소켓마다 자기 세션 소식 6개씩만 · B를 따르는 편집기는 B 소식만 · 끝내기 → 그 세션 발표 화면에 `end` · 기본 세션은 그대로 · origin/main으로 되돌린 뒤에도 기본 세션 행을 그대로 읽는다 |

넘기기가 하루 수백 번이어도 행 쓰기는 수백 행(무료 한도 하루 10만)이고, 세션 수와 상관없이 넘기기당 CPU는 1ms 안팎이다.

```sh
bun run cloud/test/e2e-sessions.js   # 52개 — 스스로 wrangler dev(8794) · 헤드리스 크롬(데스크톱·아이패드 820·휴대폰 390 터치 흉내) · --shots=<폴더>(화면 사진 7장)
```

## 편집 경로 — 업로드 · 가져오기(2단계 2번)

서버(Worker·DO)에는 ffmpeg·LibreOffice·poppler·크롬이 없다(설계 3.5). 그래서 **바이트는 브라우저와 R2 사이에서만** 오가고,
DO는 판단·기록만 한다. 편집기는 `whoami.local`로 클라우드인지 알고 같은 버튼이 다른 길을 탄다(`client/shared/api.js` `isCloud()`).

| 기능 | 설치판 | 클라우드 |
|---|---|---|
| 파일 올리기 | `/api/upload`(멀티파트) | 브라우저가 sha256·CRC32 → `create_upload` → **R2에 바로 PUT** → `finish_upload` (`client/shared/cloud-media.js`) |
| 영상 | 그대로 | **H.264 MP4만**(MP4 상자에서 코덱을 읽는다 — HEVC·WebM은 이유와 함께 거절) · 가운데 프레임을 JPEG로 떠서 대표 프레임으로 |
| PDF·이미지 → 슬라이드 | poppler + cwebp | **pdf.js**가 쪽마다 2560px WebP(품질 90 — 설치판과 같은 값) → `add_image_slides` |
| PPT(.pptx) | LibreOffice | "PowerPoint에서 PDF로 저장해서" 안내(설치판에서는 그대로) |
| 주보 성구 추출 | Node pdf.js + poppler | 브라우저 pdf.js — **같은 규칙 파일**(`core/lib/pdf-refs-core.js`, `client/shared`에 생성 사본) |
| PDF·이미지·.lyra 내보내기 | 됨 | **없다**(오너 결정 2026-12-04) — 메뉴·`/api/export/*`(404)·MCP 도구 모두 없다. 보여 줄 때는 **공개 보기 링크**, 파일이 필요하면 설치판("이번 주 예배 받기" 사본)에서 |
| .lyra·예전 JSON 가져오기 | 서버가 푼다(`/api/import-service`) | **없다**(오너 결정 2026-12-05) — 메뉴(⚙예배의 "파일" 칸째)를 감추고 `/api/import-service` = 404(이유). `import_service`는 남는다(스냅샷 되살리기) — 첨부(base64)가 든 페이로드는 거절 |
| PPT 라이브러리 | 맥 폴더 색인 · 그때그때 변환(LibreOffice·poppler) | **장 그림을 미리 만들어 R2에** — 편집기 📚 PPT 라이브러리(브라우저 pdf.js) · 맥의 옛 라이브러리는 옮기기 도구 — 아래 "PPT 라이브러리(클라우드)" |
| 루프 영상 굽기 · 상태 점검 · 업데이트 | 됨 | 설치판 전용(메뉴를 감추거나 누르면 이유를 말한다) |

**올리기 주소 두 가지**(`src/uploads.js` — 클라이언트 코드는 같다):
- `presigned`(설계 기본안): `R2_ACCOUNT_ID`·`R2_ACCESS_KEY_ID`·`R2_SECRET_ACCESS_KEY`(R2 API 토큰, 버킷 하나 Object Read & Write)가 있으면
  `<계정>.r2.cloudflarestorage.com`으로 바로. 버킷 **CORS**가 필요하다(AllowedOrigins = 편집기 주소, Methods PUT, Headers content-type,
  **ExposeHeaders ETag**(멀티파트 조각)). R2가 전체 sha256을 확인하지 않으므로 `verified='client'`.
- `relay`: `LYRA_UPLOAD_SECRET`만 있으면 같은 주소의 `/api/upload-relay?d=…&sig=…`(HMAC 서명·15분)로 올리고 Worker가 본문을 **버퍼링 없이**
  R2 바인딩에 흘린다. 한 번에 올리는 파일은 `put({sha256})`로 **R2가 sha256을 확인**한다(`verified='sha256'`). CORS·API 토큰이 필요 없다.
  요청 본문 한도(무료 100MB) 때문에 95MiB를 넘으면 50MiB 조각 멀티파트(두 방식 공통). wrangler dev는 이 방식으로 시험한다.

**media 표**(설계 4.9): 올릴 때 이름·크기·길이·해상도·코덱·CRC32(브라우저가 준 값 — 기록만)·대표 프레임을 적는다. 1단계에서 옮긴 파일은
DO가 처음 깰 때 알람(`src/media-scan.js`)이 R2 목록을 **100개씩** 읽어 행을 만든다(이어 갈 자리는 `do_meta`). 예전에는 CRC32까지 계산해
알람당 64~190ms였다 — 클라우드 `.lyra` 내보내기를 없애 CRC32가 필요 없어졌고, 무료 플랜에 맞춰 묶음을 줄였다(스테이징 592개 = 알람 6번 · 3~6ms).

```sh
# 쓰기 경로 시험(로컬, 합성 데이터) — 배포판은 읽기 전용 그대로
cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write     # LYRA_READONLY 0 · relay 업로드
bun run cloud/migrate/migrate.js members --url http://127.0.0.1:8787 --state <작업 폴더> --file cloud/test/dev-members.json
bun run cloud/test/e2e-write.js --big     # 26개(100MiB 멀티파트 포함)
bun run cloud/test/e2e-editor.js          # 17개(구글 크롬 + ffmpeg 필요)
```

실측(로컬 wrangler dev, M1 Max):

| 항목 | 값 |
|---|---|
| 100MiB 멀티파트(relay, 50MiB 조각 2개) | 1.1~1.4초 · 받은 파일 sha256 일치 |
| 옛 파일 media 행(588개 · 210MB) | 알람 6번(100개씩) · 1초 간격 · 파일마다 행 하나(한 번만) |

**배포 전에 오너가 할 일**(돈이 들거나 대시보드에서 눌러야 하는 것 — 이 PR은 배포판을 바꾸지 않는다):
1. 업로드 방식 고르기: relay(`wrangler secret put LYRA_UPLOAD_SECRET` 하나) 또는 presigned(R2 API 토큰 + 버킷 CORS).

## 원격 MCP 쓰기 · 주보 자동화(2단계 3번)

설계 3.7. 설치판 stdio MCP와 **같은 도구·같은 `execute()`** 를 원격에 연다. 역할 검사는 여전히 Registry의 `refusal()` 한 곳이다.

| 역할(원격 MCP) | 도구 | 비고 |
|---|---:|---|
| reviewer(검토자) | 29 | 읽기 26 + `get_download_link` + 라이브러리 찾기·보기(`search_library`·`get_library_item`) |
| automation(주보 봇) | 70 | + 쓰기 40(설계의 쓰기 35 + `build_weekly_service`·`add_image_slides`·`create_upload`·`finish_upload`·`cancel_upload`) + 라이브러리에서 넣기(`add_library_slides`) |
| editor(편집자) | 74 | + 보기 링크 4개(`create_view_link`·`list_view_links`·`update_view_link`·`revoke_view_link` — 도구 `min_role: "editor"`라 봇·검토자 목록에 없다) |
| admin | 74 | 원격 MCP는 **상한 `mcp_max_role`(기본 editor)** 을 씌운다 — 예배 삭제·콘텐츠 재등록·설정은 편집기에서만 |

- **자동화 역할은 자기가 만든 예배에서만 장을 지운다**(`remove_slide`): `services.created_by`(새 열, 만든 행위자 — 사람은 이메일, 봇은 등록 이름 `bot:weekly-bulletin`)가
  같을 때만. 예전 예배(`created_by` 없음)·남이 만든 예배는 `FORBIDDEN`. 추가·수정은 어디서나 된다(rev가 덮어쓰기를 막는다).
- **쓰기 한도**: 행위자마다 분당 60회(슬라이딩 1분). 넘으면 `error [RATE_LIMITED]: … N초 뒤 다시 하세요`(첫 거절만 로그에 남긴다).
  DO 메모리에 두므로 DO가 내려가면 초기화된다 — 폭주한 에이전트를 막는 안전망이지 정확한 과금 장치가 아니다.
- **`mcp_log`**(설계 3.7.4): 원격 MCP **쓰기 호출만** 한 행씩(시각·행위자·클라이언트·도구·성공·ms·`service_id=` 또는 오류 문장).
  인자·결과 본문은 남기지 않는다(가사·광고 문구가 로그에 쌓이지 않게). 쓰기 500번마다 90일 넘은 행을 지운다. 관리자가 편집기 HTTP로
  `list_mcp_log`를 본다(원격 MCP에는 없다). 행 쓰기 = 쓰기 호출당 +1.
- **`set_mcp_max_role(role)`**(관리자, 원격 MCP 비노출): 원격 MCP 상한을 바꾼다. reviewer로 내리면 모든 MCP 연결이 읽기만 된다(비상 스위치).
- **`get_download_link({url})`**(읽기): 미디어 파일 하나의 **서명 링크(15분)**. 예배 패키지(`.lyra`)는 클라우드에서 만들지 않는다(`service_id`를 주면 이유와 함께 거절).
  `curl -L -o 파일 '<url>'`로 받는다. 서명이 곧 인증이라 Worker는 이 경로(`/api/download`)와 `/api/upload-relay`에서 JWT를 보지 않는다
  (서명 비밀값 = `LYRA_UPLOAD_SECRET`, 올리기 서명과 종류 `t`가 달라 서로 못 쓴다).
  ⚠️ Access는 엣지에서 먼저 막으므로 **서비스 토큰 없는 curl**로 받으려면 이 두 경로에 **Bypass Access 앱**이 필요하다(오너 결정 —
  없으면 브라우저·서비스 토큰을 실은 클라이언트만 받을 수 있다. `lyra-remote.js`는 같은 주소면 토큰을 싣는다).
- `create_upload` 결과의 주소는 **절대 주소**(`publicOrigin` + 경로)와 `curl` 명령을 같이 준다 — 원격 에이전트가 셸에서 바로 올린다.
- MCP 안내문(`instructions`)이 읽기 전용/쓰기 모드에 따라 바뀐다: 쓰기 모드면 `base_rev` · 콘텐츠 도구 우선 · `build_weekly_service`는
  dry_run 먼저 · 업로드 3단계 · 한도를 알려 준다.
- `whoami`: 서비스 토큰 행위자면 `expires_on`·`expires_in_days`, 30일 안이면 `warning`(주보 cron이 알림으로 띄운다).

### 주보 자동화를 클라우드로(설계 3.7.6)

2027년부터 1부·2부 예배를 따로 만든다 — 순서·보고 파일·설정(`~/.config/lyra/weekly.json`)·켜고 되돌리는 법은 **`docs/weekly-bulletin-2027.md`**.
`scripts/weekly-bulletin-cron.sh`는 **대상**(`LYRA_TARGET` 또는 `~/.config/lyra/target`)이 `cloud`가 아니면 만들지 않고 실패를 알린다(설치판은 읽기 전용이다).

cron은 ① `scripts/lyra-remote.js check --expect-role automation`(whoami)을 먼저 부르고 — 401/403·멤버 아님·연결 실패·읽기 전용이면
**Claude를 부르지 않고** 이유를 알림·보고 파일로 남기고 끝낸다(종료코드 3 인증 · 4 연결 · 5 역할/모드) ② 통과하면 Claude가 주보를 읽어 `spec.json`을 쓰고
`scripts/weekly-services.js`를 돌린다. Claude에는 MCP를 주지 않는다 — 광고 이미지 올리기와 `build_weekly_service` 호출(부마다 dry_run → 실제)은 그 스크립트가 아래 설정으로 한다.

설정(오너의 맥, 한 번):

```sh
# ① Access 서비스 토큰(이름 예: lyra-bulletin-bot)을 만들고 /mcp Access 앱 정책에 Service Auth로 추가,
#    DO에 automation으로 등록(만료일을 같이 적어 두면 whoami가 30일 전부터 경고한다):
#    migrate.js members --file <{"service_principals":[{"client_id":"<id>.access","name":"bot:weekly-bulletin","role":"automation","expires_on":"YYYY-MM-DD"}]}>
# ② 값은 키체인에만(마지막 -w는 값을 물어본다 — 명령줄·기록에 안 남는다)
security add-generic-password -s lyra-mcp -a client-id -w
security add-generic-password -s lyra-mcp -a client-secret -w
```

`~/.config/lyra/mcp-headers.sh`(실행 권한):

```sh
#!/bin/zsh
id=$(security find-generic-password -s lyra-mcp -a client-id -w) || exit 1
secret=$(security find-generic-password -s lyra-mcp -a client-secret -w) || exit 1
printf '{"CF-Access-Client-Id":"%s","CF-Access-Client-Secret":"%s"}' "$id" "$secret"
```

`~/.config/lyra/mcp-cloud.json`(Claude Code `--mcp-config` 형식 — `lyra-remote.js`·`weekly-services.js`가 읽는다):

```json
{ "mcpServers": { "lyra": { "type": "http", "url": "https://<lyra 주소>/mcp",
  "headersHelper": "/Users/<나>/.config/lyra/mcp-headers.sh" } } }
```

확인: `bun run scripts/lyra-remote.js check --expect-role automation` → `{"ok":true,…,"role":"automation","readonly":false}`.
전환 당일 `echo cloud > ~/.config/lyra/target`.

```sh
# 시험(로컬, 합성 데이터)
cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write
bun run cloud/test/e2e-mcp.js       # 35개
```

실측(로컬 wrangler dev, M1 Max, 합성 4주치):

| 항목 | 값 |
|---|---|
| `build_weekly_service` 원격 dry_run | 약 10ms(벽시계) · 결과 = 설치판 래퍼 dry_run(edits·blocks·todo·광고) |
| `build_weekly_service` 실제(43장) | 약 15ms(벽시계) · 장수 = dry_run · `created_by`=`bot:weekly-bulletin` · `updated_by`=`bot:weekly-bulletin (클라이언트)` |
| 61번째 쓰기 | `RATE_LIMITED`(60번째까지 통과, 숨김 도구는 세지 않는다) |
| `lyra-remote.js upload` 100MiB(relay 멀티파트) | 약 1초 · sha256 일치 |

Workers에서 `performance.now()`는 I/O 때만 움직여 `mcp_log.ms`는 대략값이다. DO의 실제 CPU는 스테이징 Workers Logs로 잰다.

## 공존 · 옮기는 날 · 되돌리기(2단계 4번)

순서·결정할 것·명령은 **`docs/cloud-cutover.md`**(한국어 체크리스트). 여기는 무엇이 있는지만.

- **설치판 읽기 전용 표시** `data/READONLY`(`scripts/lyra-readonly.js on --cloud-url … | off | status`, 또는 빈 파일): 켤 때 읽어
  `LYRA_READONLY=1`과 같게 한다(환경변수를 **명시하면** 그쪽이 이긴다 — `0`이면 파일이 있어도 쓰기). 같은 데이터 폴더의 서버·CLI·stdio MCP가 모두 읽기 전용.
  `whoami.readonly_reason`(클라우드 주소)을 편집기가 배너로 보여 주고, 시작 창에도 찍힌다.
- **"☁ 클라우드에서 이번 주 예배 받기"**(`pull_cloud_service`, 설치판 전용 · 원격 비노출 · 도구 플래그 `mirror` = 읽기 전용에서도 허용):
  `cloud.json`(데이터 폴더) → `LYRA_CLOUD_CONFIG` → `~/.config/lyra/mcp-cloud.json` 순서로 주보 자동화와 **같은 설정 형식**(`core/lib/cloud-config.js`)을 읽어
  HTTP `list_services` → 오늘(KST) 이후 가장 가까운 날의 예배 전부 → `export_service(assets:false)` + 첨부를 `/uploads/<sha256>.<ext>`에서 **하나씩**
  (sha256 확인 · 같은 이름이 있으면 건너뜀 · 주소 그대로) → `import_service`. 같은 클라우드 예배를 다시 받으면 예전 사본을 지운다(발표 중이면 남긴다).
  대응표는 settings `cloud_mirrors`(설치판 전용 — sync·rollback이 옮기지 않는다). 상태는 `cloud_mirror_status`(토큰 값은 보이지 않는다).
  설계는 ".lyra를 받아"였지만 첨부를 하나씩 받는 쪽을 골랐다 — `/uploads`는 Worker CPU 0~2ms다(클라우드 `.lyra` 내보내기는 그 뒤 없앴다).
- **옮기는 날 `migrate.js sync`**: 앱 표 9개(예배·장·템플릿·테마·설정·스냅샷·찬양 3)를 클라우드 덤프와 비교해 **다른 행만** `/_migrate/rows`로,
  설치판에 없는 행은 새 끝점 **`/_migrate/prune`** 으로 지운다(앱 표만 · 템플릿은 custom만 · 설정·콘텐츠 표 거절 · 예배를 지우면 그 장도).
  클라우드가 쓰기 가능이면 sync도 prune도 거절한다(`/_migrate/status`가 `readonly`를 알려 준다 · `--force`로만). 예산을 넘으면 쓰기 전에 멈춘다.
  미디어는 `media-verify`로 R2에 이미 있는 것을 표시한 뒤 새 것만 올린다(새 작업 폴더여도 210MB를 다시 보내지 않는다).
- **되돌리기 `rollback.js`**: 표 전부를 `/_migrate/dump`로 받아 새 데이터 폴더의 `worship.db`를 만든다(바탕 DB가 있으면 그 위에 — 콘텐츠 표·맥 설정 유지,
  열은 양쪽에 있는 것만, 한 트랜잭션). 첨부는 바탕 `uploads/`에서 **sha256으로 찾아 복사**(옮기기 전 이름이 ULID라 이름으로는 못 찾는다), 없는 것만
  `/uploads`에서 받아 확인. integrity_check · foreign_key_check · 표·예배별 행 수 · 첨부 전부 → `rollback-report.md`.

| 시험 | 결과 |
|---|---|
| `cloud/test/cutover.test.js` · `tests/coexist.test.js` | 5 + 8개(가짜 DO · 가짜 클라우드 HTTP 서버) |
| `bun run cloud/test/e2e-cutover.js`(wrangler dev 두 번) | 18/18 — sync 미리 보기(+2/−1) → 실제 → verify 일치 → 다시 0행 · 설치판 읽기 전용(CLI 종료코드 2) · 쓰기 가능 클라우드는 sync 거절 · 클라우드 편집 → 읽기 전용 설치판이 받기(sha256) · 다시 받기 = 사본 교체 · rollback → 설치판 서버로 3/3 예배 · 6/6 첨부 대조 |
| 스테이징(배포 환경, 591개·214.6MB) | rollback 바탕 없이 **29초**(전부 받음) · 바탕 폴더로 **1.5초**(592개 복사 · 1개 받음) · 되돌린 폴더로 설치판 서버를 띄워 예배 4/4 · 첨부 590/590 sha256 일치 |

## 공개 보기 링크 · 내보내기 없음 · 무료 플랜(2단계 5번)

오너 결정(2026-12-04). 운영 순서·Bypass 앱 명령·경로 확인 표·한도는 **`docs/cloud-cutover.md` 8절**.

- **보기 링크** `/v/<토큰>`: 로그인 없이 한 예배를 **보기만**(그 예배가 쓰는 미디어만 `/v/<토큰>/m/<sha256>.<ext>` · 영상 대표 프레임 `/v/<토큰>/p/<영상 sha256>.jpg` · noindex · CSP).
  토큰은 32바이트 난수, DO `view_links`에는 sha256만(service_id · created_by · created_at · expires_at · revoked_at · `include_hidden`). 기본 만료 = 예배일 + 14일, 취소는 즉시.
  **숨긴 장**: 링크마다 `include_hidden` — 새 링크 기본 = 포함(화면에 "숨김" 표시 + 흐린 틀), 밖에 보낼 링크는 끈다(편집기 ⚙예배 → 🔗 보기 링크의 "숨긴 장 포함" ·
  목록 행의 "숨긴 장" · `update_view_link`). **이 기능 전에 만든 링크는 0(빼기)** — 만든 사람이 "숨긴 장은 빠진다"고 알고 보냈다. 미디어 허용 목록도 같은 규칙.
  **화면**: 기본 = 전체 장을 위에서 아래로(16:9 · 장 번호 · 순서 제목 · 가까운 장만 그리고 멀어진 장은 지운다 · 영상은 틀지 않고 대표 프레임) ·
  바로 가기(순서 제목·장 번호) · ⊞ 작게 보기 · 장을 누르면 한 장씩 크게(키·탭·밀기 · 영상은 여기서 재생 · `#p=N` · 닫으면 보던 자리).
  Worker(`src/worker.js` `view()`)는 Access JWT 없이 이 경로만 받아 DO의 `/_view/data`·`/_view/media`(헤더 `x-lyra-view`)에 묻는다. 화면은 정적 `client/viewer/`.
  내용은 DO가 60초 기억하고 예배가 바뀌면(`changed`) 비운다. 한도: 링크별 분당 1,200(`VIEW_RATE` 바인딩) · 링크별 하루 `LYRA_VIEW_DAILY_LIMIT`(10,000) ·
  전체 하루 `LYRA_VIEW_DAILY_TOTAL`(30,000). 도구 4개는 `min_role: "editor"`(`core/tools/registry.js` — 역할 검사 한 곳에서, MCP 목록에서도 빠진다).
  나중에 발표 따라가기(live-follow)를 붙일 자리: 뷰어가 `/data`를 다시 읽는 구조 + 발표 상태는 DO에 있다(지금은 각자 넘긴다).
- **내보내기 없음**: `/api/export/*` = 404, `export_service_package`는 설치판 전용(`core/tools/package-local.tools.js`), Browser Run 바인딩 없음.
  `export_service`(JSON)는 남는다 — 설치판 "이번 주 예배 받기"가 쓴다.
- **`.lyra` 가져오기 없음**(오너 결정 2026-12-05): 편집기의 📥 가져오기(브라우저가 `.lyra`·예전 JSON을 풀어 첨부를 올리던 길)와 `/vendor/fflate.js`를 뺐다.
  DO `/api/import-service` = 404(이유 문장). `import_service`는 남긴다 — 예배 스냅샷 되살리기(`get_service_snapshots` → `import_service`)와
  설치판(`.lyra`·☁ 받기)이 쓴다. `url_map`(클라우드 `.lyra` 전용)은 없앴고, 클라우드에서는 **첨부(base64)가 든 페이로드를 `INVALID_INPUT`으로 거절**한다.
- **편집 · 「발표 준비」(오프라인 캐시, 3단계)는 편집자 이상만**. 검토자 역할은 남겨 두었다(방송실 PC 토큰·MCP 읽기 전용 연결 — 존폐는 오너가 정한다).

## 멤버 관리(관리자 화면 · Access 맞추기)

옮긴 뒤 사람을 더하고 빼는 일에 Access 정책 명령과 `migrate.js members`를 쓰지 않아도 되게 한다. 운영 순서는 **`docs/cloud-cutover.md` 9절**.

- **화면**: 편집기 ⚙예배 → **👥 멤버 관리**. 관리자이고 쓰기가 가능할 때만 메뉴가 보인다. 화면에서 할 수 있는 일:
  - 목록을 본다. 이메일·역할·더한 사람·더한 날·마지막 접속이 나온다(마지막 접속은 하루 한 번 적는다).
  - 이메일과 역할을 넣어 사람을 더하고, 역할을 바꾸고, 뺀다.
  - 서비스 토큰(주보 봇·방송실 PC)은 보고 **등록을 뺄 수만** 있다(줄마다 **빼기** · 확인창). 더하기·바꾸기와 클라이언트 ID는 화면에 없고, 더하거나 바꾸려면 예전처럼 `migrate.js members`를 쓴다.
    - 빼기는 **Lyra 등록만** 지운다. 그 토큰으로 오는 다음 요청부터 Lyra가 거절한다. Cloudflare Access의 서비스 토큰 자체는 그대로라 Access에서 따로 지운다(`cf zero-trust access service-tokens delete <id> --force`, 이미 지웠다면 할 일 없음).
    - **주보 봇(`bot:weekly-bulletin`)** 은 이름을 그대로 다시 적어야 뺀다(화면은 입력창, 도구는 `confirm`). 빼면 토요일 주보 자동화가 멈춘다.
    - 같은 이름이 둘 이상이면 고를 수 없어 거절한다(`CONFLICT` — `migrate.js members`로 정리). 관리자 역할 봇은 자기 자신을 못 뺀다.
  - 변경 기록을 본다(접어 둔 칸).
- **도구 7개**(`src/members.tools.js`): `list_members` · `add_member` · `set_member_role` · `remove_member` · `remove_service_principal` · `access_sync_status` · `sync_access_members`.
  - 모두 `min_role: "admin"`이고 `remote: false`라서 원격 MCP 목록에 없다. 관리자도 MCP로는 편집자이고(`mcp_max_role`), MCP로 부르면 "모르는 도구"가 돌아온다.
  - 편집기 HTTP(`/api/tools`)에서만 부른다.
  - 멤버 도구는 예배를 바꾸지 않으므로 `changed`를 방송하지 않는다.
- **규칙**(`src/members.js`):
  - 역할은 `admin`·`editor`·`reviewer` 셋이다. 이메일은 소문자로 바꾸고 형식을 확인한다.
  - 이미 있는 이메일을 더하면 `CONFLICT`다.
  - **50명**(Access 무료 좌석)이 차면 거절한다.
  - **마지막 관리자**는 낮출 수도 뺄 수도 없다.
  - **자기 자신**은 역할을 바꿀 수도 뺄 수도 없다(다른 관리자가 한다).
  - 읽기 전용(`LYRA_READONLY`)일 때는 목록만 보이고 고치기는 `READONLY`다.
- **기록** `members_log`:
  - 한 줄에 `at`·`actor`·`action`·`email`·`before`·`after`·`note`(Access 결과)가 들어간다. `action`은 `add`·`role`·`remove`·`import`·`access`·`remove_principal`(서비스 토큰 등록 빼기 — `email` 칸에 토큰 이름, Client ID는 남기지 않는다) 중 하나다.
  - `migrate.js members`는 새로 들어오거나 바뀐 행만 `import`로 남긴다.
  - 1,000줄을 넘으면 오래된 것부터 지운다(100번째 줄을 넣을 때마다 확인한다). 토큰은 어디에도 남기지 않는다.
- **무료 플랜**:
  - 멤버 변경 하나 = 행 쓰기 2~3번(멤버 · 기록 · Access 메모).
  - 마지막 접속은 날짜가 바뀔 때만 적어서 멤버당 하루 1행이다. 같은 날 다시 와도 행 쓰기는 0이다.
  - 스테이징 `wrangler tail` 측정: `list/add/set/remove_member`의 CPU는 Worker 0~2ms, DO 0~1ms였다.

### Access 목록 맞추기

Lyra 표만 바꾸면 Access 정책은 그대로 남는다. 그러면 두 가지 일이 생긴다.
- 더한 사람은 Access에 없어서 로그인 화면을 지나지 못한다.
- 뺀 사람은 `/api`·`/mcp`·`/ws`에서는 Lyra가 막는다. 하지만 `/uploads`의 미디어는 Access만 보므로 계속 받을 수 있다.

그래서 두 목록은 같아야 한다.

- **꺼짐(기본 — 지금 운영)**: 결과와 화면 위쪽 상자가 **"Access 로그인 목록은 따로 맞춰야 합니다"** 를 보여 준다. 함께 주는 것:
  - 할 일(더하기·빼기할 이메일)
  - 붙여 넣을 `cf zero-trust access policies get/update` 명령. 이메일 목록 전체가 채워져 있다.
  - 대시보드에서 하는 순서
  - 주의: `update`는 include를 **통째로 바꾼다**. 그래서 get 결과의 이메일이 아닌 규칙(서비스 토큰 등)을 include에 그대로 붙이고, `name`도 get에서 본 이름 그대로 적는다.
  - 정책 ID는 `CF_ACCESS_POLICY_ID`가 있으면 채워 주고, 없으면 `<정책 id>`로 둔다.
- **켜짐**: 비밀값 셋이 다 있고 `LYRA_ACCESS_SYNC=1`이면, 더하기·빼기 직후 Worker가 그 정책 **하나만** 고친다.
  - 순서: GET → 이메일 규칙만 바뀐 만큼 더하고 뺀다 → PUT(읽기 전용 필드를 뺀 나머지는 받은 그대로 보낸다) → 다시 GET해서 확인한다.
  - 확인하는 것: 이메일 목록 · 이메일이 아닌 규칙 수 · 이름 · decision.
  - 부르는 관리자 자신과 `LYRA_ACCESS_KEEP` 이메일(오너)은 Lyra에서 빠져도 Access에서 빼지 않는다.
  - 정책의 decision이 `allow`가 아니면 멈춘다(엉뚱한 정책 ID일 때 대비).
  - API가 실패해도 Lyra 쪽 변경은 남는다. 결과에는 실패 이유와 붙여 넣을 명령이 오고, 기록 `note`에 `Access: 실패 — …`가 남는다.
  - 화면의 **Access와 비교** 버튼(`access_sync_status`)은 Access에만 있는 이메일과 Lyra에만 있는 이메일을 보여 준다. 줄마다 있는 **Access에 더하기 / Access에서 빼기** 버튼(`sync_access_members`)으로 고친다.
    - 더할 이메일은 Lyra 멤버여야 하고, 뺄 이메일은 Lyra 멤버가 아니어야 한다.
    - 자기 자신과 KEEP 이메일은 뺄 수 없다.
  - 정책은 **재사용(reusable) 정책**이어야 한다. 앱 안에만 있는 정책은 이 경로(`/access/policies/<id>`)로 읽기는 되지만 **PUT이 404**(`access.api.error.not_found`)다 —
    스테이징에서 실제로 걸렸다(실패해도 Lyra 변경은 남고 기록에 `Access: 실패 — … 404`). 바꾸는 법: `cf zero-trust access applications policies make-reusable <정책 id> --app-id <앱 id>`
    (같은 id로 같은 앱에 그대로 붙어 있고 include도 그대로다). 운영 멤버 정책은 처음부터 재사용 정책이다(편집기 · `/mcp` · 서명 경로 아래 앱 셋이 함께 쓴다).

| 비밀값 · 변수 | 뜻 |
|---|---|
| `LYRA_ACCESS_SYNC` | `1`이면 켠다. 아래 셋이 다 있어야 실제로 켜진다(하나라도 없으면 수동 그대로이고, 화면이 "설정이 빠졌습니다: …"로 빠진 이름을 보여 준다) |
| `CF_ACCOUNT_ID` | 계정 ID |
| `CF_ACCESS_POLICY_ID` | 편집기 앱과 `/mcp` 앱이 같이 쓰는 멤버(이메일) 재사용 정책 ID |
| `CF_ACCESS_SYNC_TOKEN` | API 토큰(`wrangler secret put` — 화면·로그·결과에 찍지 않는다) |
| `LYRA_ACCESS_KEEP` | (선택) 쉼표로 나눈 이메일. Lyra 표에 없어도 정책에서 빼지 않는다(오너) |

**토큰 권한과 위험**(켜기 전에 오너가 정한다):
- 필요한 권한은 `Account · Access: Apps and Policies · Edit`, 그 계정 하나다.
- Cloudflare는 이 권한을 **정책 하나로 좁힐 수 없다**. 같은 계정의 모든 Access 앱과 정책을 고치거나 지울 수 있다. 스테이징과 운영도 같은 계정이다.
- 새면 생길 수 있는 일: 편집기나 `/uploads`를 누구에게나 여는 정책 변경. 이때 `/api`·`/mcp`·`/ws`는 DO `members` 표가 그대로 막는다. 하지만 미디어와 정적 파일은 드러난다.
- 줄이는 방법:
  - Worker 비밀값으로만 둔다.
  - 만료일을 둔다.
  - 코드는 그 정책 ID 하나만 GET/PUT하고, 바뀐 이메일만 고치고, 고친 뒤 다시 읽어 확인한다.
  - 부르는 사람·오너 보호, `allow` 확인, 기록을 둔다.
  - 스위치는 기본으로 꺼 둔다.
**켜는 순서**(2026-12-05에 한 그대로 — 값은 한 번도 화면에 찍지 않는다):
1. 토큰 만들기. `cf accounts tokens create`(계정 소유)는 cf CLI 로그인(OAuth)으로는 **403**이라 **사용자 소유 토큰**으로 만들었다(권한·범위·만료는 같다).
   ```sh
   cf user tokens permission-groups list    # "Access: Apps and Policies Write" 중 scopes가 com.cloudflare.api.account인 것의 id
   # policies.json = [{"effect":"allow","permission_groups":[{"id":"<그 id>"}],"resources":{"com.cloudflare.api.account.<계정 id>":"*"}}]
   cf user tokens create --dry-run --name lyra-access-member-sync --expires-on <1년 뒤>T00:00:00Z --policies @policies.json
   ```
   `--dry-run`을 빼고 실행할 때는 출력을 화면에 두지 말고, 결과 JSON의 `value`만 꺼내 `npx wrangler secret put CF_ACCESS_SYNC_TOKEN --config <설정>`의 입력으로 바로 넘긴다
   (스테이징·운영 둘 다 같은 토큰 — 같은 계정이다). 계정 소유 토큰으로 바꾸려면 대시보드 **Manage Account → Account API Tokens → Create Token → Custom token** →
   Permissions `Account · Access: Apps and Policies · Edit` → Account Resources `Include · 이 계정` → TTL 1년 → 만든 값을 같은 방법으로 넣고 예전 토큰은 지운다.
2. 비밀값: `CF_ACCOUNT_ID` · `CF_ACCESS_POLICY_ID` · `LYRA_ACCESS_KEEP`(오너 이메일)을 `wrangler secret put`으로(입력으로 넘기고 화면에 찍지 않는다).
3. **스테이징 먼저**: 스테이징 멤버 정책(재사용으로 바꾼 것)에 대고 `LYRA_ACCESS_SYNC=1` → 합성 주소로 더하기 · 역할 바꾸기 · 빼기 → `cf`로 정책을 따로 읽어
   **정확히 그만큼** 바뀌었는지, 오너가 그대로인지, 기록에 `Access: 반영됨(+…)`·`(−…)`이 남는지 본다.
4. 운영: `LYRA_ACCESS_SYNC=1` → 관리자 화면에서 예약된 가짜 주소(예: `…@example.org`) 하나로 더하기 → 정책에 보이는지 → 빼기 → 사라졌는지. 그동안 오너 로그인이 그대로인지.
**지금 상태(2026-12-05)**: 스테이징 · 운영 모두 **켜짐**. 토큰 = 사용자 소유 `lyra-access-member-sync`(`Access: Apps and Policies Write` · 이 계정 하나 · 2027-12-05 만료).
스테이징 9/9(합성 주소 +1 → 역할 바꾸기 변화 없음 → −1 · 오너 그대로 · 기록), 운영: 오너 세션에서 `…@example.org` 하나를 더하고 빼며 매번 `cf`로 정책을 읽어
1 → 2 → 1(오너 그대로 · 이름 · decision · 앱 3개 그대로), 기록에 `Access: 반영됨(+…)`·`(−…)`, 오너 로그인 유지.
- 토큰 만료(만든 날 + 1년) 전에 새 토큰을 만들어 `CF_ACCESS_SYNC_TOKEN`만 바꾼다. 만료되면 더하기·빼기는 그대로 되고 Access만 매번 실패 + 붙여 넣을 명령이 나온다.
- 끄려면 `LYRA_ACCESS_SYNC`를 지우거나 `0`으로 바꾼다(코드 배포 없이 비밀값만). 토큰 비밀값을 지워도 수동으로 돌아간다(토큰만 취소하고 비밀값을 두면 매번 실패 이유 + 붙여 넣을 명령이 나온다).

## 여러 장 한 번에 바꾸기(묶음 도구 · 바뀐 장만 알림 · 낙관적 편집기)

첫 실사용 날(2026-12-05) 여러 장 숨기기가 느렸다. 편집기가 장마다 따로 부르고, 쓰기마다 예배 전체(`get_service`)를 다시 읽고, 다른 화면도 알림마다 전체를 다시 읽었다.
지금은 묶음 도구 한 번 → "changed"에 바뀐 장(`{service_id, slides:{id:rev}, removed?, order?}`) → 다른 화면은 그 장만 `get_slides`. 편집기는 화면을 먼저 바꾸고 결과의 revs로 맞춘다.
설계는 `CLAUDE.md` v4.31.

DO 행 수는 `/api/tools/*` 응답 머리 `x-lyra-rows-read` · `x-lyra-rows-written`(그 호출이 읽고 쓴 SQLite 행 — 무료 플랜 하루 읽기 500만 · 쓰기 10만).
`cloud/test/e2e-bulk.js`가 실제 편집기 셋(편집기 A가 고치고 · 편집기 B와 발표 화면이 같은 예배를 본다)을 헤드리스 크롬으로 띄워 잰다(합성 185장, 크롬 지연 100ms 흉내).
"전체 호출"·"행"은 세 화면을 합친 것, "A 저장"은 A의 마지막 응답까지, 예전 = `origin/main`(52da9cc)에 행 머리만 더한 것.

| 동작 | A 호출 | 전체 호출 | 행 읽기 | 행 쓰기 | A 화면 | A 저장 | B 화면 | 실행 취소 |
|---|---:|---:|---:|---:|---:|---:|---:|:-:|
| 한 장 고치기 | 2 → 1 | 4 → 3 | 561 → 7 | 2 → 2 | 250 → 35ms | 217 → 130ms | 397 → 424ms | × → ○ |
| 숨기기 10장 | 11 → 1 | 13 → 3 | 588 → 53 | 20 → 11 | 1,197 → 29ms | 1,163 → 122ms | 1,348 → 421ms | × → ○ |
| 숨기기 50장 | 51 → 1 | 53 → 3 | 708 → 253 | 100 → 51 | 5,557 → 42ms | 5,525 → 142ms | 5,694 → 462ms | × → ○ |
| 여러 장 한 번에 고치기 50장 | 3 → 2 | 5 → 4 | 709 → 253 | 52 → 52 | 358 → 35ms | 326 → 234ms | 513 → 544ms | × → ○ |
| 서식 복사 50장 | 2 → 1 | 4 → 3 | 710 → 254 | 51 → 51 | 239 → 36ms | 207 → 129ms | 407 → 437ms | × → ○ |
| 배경 바꾸기 50장 | 2 → 1 | 4 → 2 | 709 → 202 | 51 → 51 | 249 → 33ms | 216 → 128ms | 389 → 416ms | × → ○ |
| 순서 옮기기(묶음 끌기) 50장 | 2 → 1 | 4 → 1 | 929 → 251 | 371 → 131 | 236 → 29ms | 210 → 125ms | 397 → 308ms | ○ → ○ |
| 지우기 10장 | 11 → 1 | 13 → 1 | 5,343 → 361 | 3,210 → 321 | 1,210 → 33ms | 1,181 → 127ms | 1,349 → 324ms | ○ → ○ |
| 지우기 50장 | 51 → 1 | 53 → 1 | 21,483 → 401 | 14,050 → 281 | 5,546 → 24ms | 5,517 → 119ms | 5,692 → 308ms | ○ → ○ |

- **예전 실행 취소 ×**: 클라우드는 `updated_by`가 이메일이라 편집기가 "내가 쓴 장"을 못 가렸다(내용 고치기 실행 취소가 클라우드에서 안 됐다). 이제 쓰기 결과의 revs로 가린다.
- 지연 0ms에서도 A 화면은 27~44ms(예전 숨기기 50장 669ms · 지우기 50장 395ms). B·발표 화면 약 300ms는 알림 모으기(150ms) + 크롬 스케줄 바닥이다 — 예전에도 같았다.
- 순서 옮기기의 행 읽기 약 200은 `strict` 확인 + 지금 자리 읽기(예배 한 번)다. 지우기의 행 쓰기는 지운 장 + 자리가 바뀐 장 × 2(position 색인).
- 남은 것: 장 더하기·예배 정보는 다른 화면이 여전히 전체를 다시 읽는다 · 여러 장 한 번에 고치기는 요청 2번(`set_slide_elements` + `update_elements`).

**스테이징**(무료 플랜, 한국에서, 시험 서비스 토큰, 합성 185장): 숨기기 50장 — 예전 방식(한 장씩 50번 + `get_service`) 51요청 **3.8초** · 행 읽기 336 · 쓰기 100 ·
"changed" 50번 → 묶음 1요청 **77~139ms** · 행 읽기 151 · 쓰기 51 · "changed" 1번(1.7KB), 다른 화면이 받는 `get_slides`(50장) 행 읽기 51.
충돌(3장 중 2장 낡음) → 409 · `conflicts` 2 · 아무것도 안 바뀜. 지우기 50장 81~127ms(남은 자리 0..N-1). CPU(`wrangler tail`): 묶음 도구 전부 **Worker 0~2ms · DO 0~5ms**
(`remove_slide` 50장 DO 5ms · `copy_slide_style` 4 · `update_elements`·`set_slide_background` 3 · `reorder_slides` 2).

## PPT 라이브러리(클라우드)

오너 요청(2026-12-05): "예전 PPT 가져오기 — 찬송가 등 많이 쓰던 PPT를 PDF든 이미지든 변환해서 불러오고, 라이브러리처럼 관리하고 추가하거나 삭제도".
설치판 라이브러리는 맥 폴더를 LibreOffice·poppler로 **그때그때** 굽는다. 클라우드에는 폴더도 변환기도 없으므로 **장 그림을 미리 만들어 R2에 둔다**.
데이터·검색은 `src/library.js`, 도구는 `src/library.tools.js`, 브라우저 올리기는 `client/shared/cloud-library.js`.

**데이터**(교회 DO): `library_items` 한 행 = 항목 하나(제목 · 분류(찬송가·찬양·기타 — 자유) · 태그 · 원래 파일 이름·sha256 · 검색용 글자 ·
`pages` JSON `[{key, bytes, width, height}]` · 작은 표지 그림 · `created_by/at` · `rev`). 장마다 행을 두지 않는다 — 옛 라이브러리 약 9천 장이
행 쓰기 9천(+색인)이 되기 때문. 장 그림 키는 일반 미디어와 같은 **내용 주소**(`media/<sha256>.webp` → `/uploads/…`)라 예배에 넣으면 **같은 그림을 그대로 쓴다**(복사 없음).
같은 원본(`source_sha256` 유일 색인)은 두 번 만들지 않는다(`already: true`).

**검색**: FTS5 **trigram**(3글자 이상 — 부분 문자열, 색인) + 1~2글자 낱말은 `instr()`(한국어는 두 글자 낱말이 많다 · DO `LIKE` 패턴 50바이트 한도를 피한다).
띄어 쓴 낱말은 AND, 제목·분류·태그·파일 이름·글자를 본다, NFC로 맞춘다(macOS 파일 이름 NFD). 글자 = PDF 글자 층(pdf.js — 크롬이 만든 PDF는 띄어쓰기를
`\u0001` 글리프로 넣어 공백으로 바꾼다) 또는 사람이 적은 가사. trigram을 못 만드는 SQLite면 전부 `instr`(항목 수천 — 행 읽기 수천).

**보호(핀)**: 라이브러리 그림은 `media.pinned = 1`, `pin_reason = 'library'`(설계 4.5 — 앞으로 생길 미디어 정리가 지우지 않는다).
항목을 지우면 **다른 항목이 쓰지 않는 그림만** 핀을 푼다(다른 이유의 핀은 그대로). **R2 파일은 지우지 않는다** — 이미 예배에 넣은 장이 같은 주소를 쓴다.
라이브러리에만 있는 그림은 공개 보기 링크로 열 수 없다(허용 목록 = 그 예배의 장이 쓰는 파일 — 넣으면 열린다).

| 도구 | 역할 | 원격 MCP | 하는 일 |
|---|---|:-:|---|
| `search_library` | 검토자 이상 | ○ | 낱말(AND) · 분류 · 둘러보기(비우면 분류·이름순) · `categories`면 분류별 수 |
| `get_library_item` | 검토자 이상 | ○ | 장 목록(n · `/uploads/…`) · 검색용 글자 — 넣을 장 고르기용 |
| `add_library_slides` | 자동화·편집자 이상 | ○ | 전부 / `from`~`to` / `pages`[] → 이미지 장(PDF 가져오기와 같은 모양) · `position` · 한 트랜잭션 · `changes` |
| `prepare_library_upload` | 편집자 이상 | × | `source_sha256`만 주면 이미 있는 항목 · `pages`면 장 그림 올릴 주소(최대 100 · 행 쓰기 0 · 이미 있는 그림은 `already`) |
| `create_library_item` | 편집자 이상 | × | R2에 정말 있는지(크기까지) 보고 항목 + 핀을 한 트랜잭션 |
| `update_library_item` | 편집자 이상 | × | 제목·분류·태그·글자 · `base_rev` |
| `delete_library_item` | 편집자 이상 | × | 항목 + 핀 풀기 · `base_rev` · R2 파일은 그대로 |

MCP로 파일을 올리는 길은 예전처럼 `create_upload` 하나다(라이브러리 올리기 도구는 `remote: false`). 라이브러리 도구 넷(올리기·고치기·지우기)은
DO가 "changed"를 방송하지 않는다(예배 내용이 아니다 — `church.js`). 공개 보기 링크에는 라이브러리가 없다.

**편집기**: ＋추가 → **📚 PPT 라이브러리**(클라우드에서만 — 설치판의 🔎 라이브러리(맥 폴더)는 그대로). 찾기·분류 칩·표지 그림 격자(더 보기) →
항목 = 장 그림 격자 · **눌러서 고르기**(아무것도 안 고르면 전부) · 범위(`부터`~`까지`) · "N번 다음에 넣기"(지금 고른 장 다음, 없으면 맨 끝) →
넣으면 마지막으로 넣은 장을 고른다. 항목 고치기(제목·분류·태그·글자) · 지우기(확인 — "이미 예배에 넣은 장은 그대로"). **＋ 새 항목**: PDF 하나 또는
이미지 여러 장(이름순 → 한 항목) · 제목은 파일 이름에서 채운다 · PPT는 "PowerPoint에서 PDF로 저장해서"(오너 결정 — 클라우드에 변환기 없음).
올리기 = 원본 sha256 → 이미 있으면 거기서 끝 → pdf.js가 쪽마다 **1920px WebP(품질 0.85)** + 글자 층 + 표지 480px → 25장씩 주소 받기 → 4개씩 PUT →
`create_library_item`. 검토자는 보기만(넣기·고치기·올리기 없음), 자동화 봇은 넣기만. 휴대폰은 전체 화면 · 2열, 손가락 기기는 단추 44px · 칩 40px.

실측(로컬 wrangler dev, `x-lyra-rows-*` 머리):

| 동작 | 행 쓰기 | 행 읽기 |
|---|---:|---:|
| `prepare_library_upload`(주소만) | 0 | 0~1 |
| `create_library_item` 2장 · 4장 · 30장 | 8 · 13 · 64(≈ 장당 2 + 항목당 5 — 항목·색인·media 핀) | 장 수 정도 |
| `add_library_slides` 2장 · 30장 | 9 · 91 | 6 · 33 |
| `search_library`(낱말) · 둘러보기 + 분류 수 | 0 | 3~4 · 9 |

합성 PDF 1장 = 1920 WebP 14~16KB · 표지 4KB(실제 악보·사진 PPT는 장당 100~300KB쯤 — 옮기기 도구의 dry-run이 실제 값을 낸다).

**스테이징**(무료 플랜, 시험 서비스 토큰을 잠깐 editor로, 합성 1920 WebP 30장 · 장당 약 175KB · 40/40): 만들기 30장 **746ms · 행 쓰기 67** · 같은 원본 다시 = `already`(쓰기 0) ·
찾기(trigram·2글자·NFD·AND) 58~113ms · 행 읽기 2~4 · 넣기 3장 67ms(쓰기 12) · 30장 77ms(쓰기 91) · 지우기 = 쓰기 33(핀 풀기 31 포함) · 보기 링크 넣은 장 200 / 라이브러리에만 있는 장 404 ·
원격 MCP 편집자 74 · 자동화 70(라이브러리 3개 — 만들기 없음) · 자동화 고치기·지우기 403. CPU(`wrangler tail`): **Worker 1~6ms** 전부 ·
DO `create_library_item` 30장 **11ms**(R2 확인 31번 — 25개씩 나란히, 벽시계 686ms) · 2장 3ms · `add_library_slides` 30장 5ms · `prepare_library_upload` 25장 4ms · 찾기 0~1ms ·
첫 요청(배포 직후 스키마) 17ms. 항목당 300장이면 R2 확인 301번(DO 요청당 하위 요청 1,000 안) — 벽시계 약 4~5초.

```sh
bun run cloud/test/e2e-library.js   # 58개 — wrangler dev(포트 8791)를 스스로 띄워 API(역할·행 수·중복·trigram/instr/NFD·범위·보기 링크) +
                                    # 헤드리스 크롬 데스크톱·아이패드 820·휴대폰 390(올리기·찾기·고르기·넣기·고치기·지우기·검토자·봇, 화면 사진)
```

### 맥 라이브러리 옮기기(`migrate/library-migrate.js`)

옛 라이브러리(설치판 `library_dir` — .pptx·.ppt 1천여 개)를 한 번에 옮기는 도구. **오너의 맥에서** 설치판의 변환기(LibreOffice · poppler · cwebp)로 굽고,
편집기와 **같은 길**(`/api/tools` — `prepare_library_upload` → PUT → `create_library_item`)로 올린다. 클라우드에 새 끝점이 없다.

- **읽기만**: 설치판 DB는 작업 폴더로 **사본**을 떠서 읽는다(WAL까지). 원본 PPT도 작업 폴더에 복사해서 변환한다(원본 옆에 LibreOffice 잠금 파일이 생기지 않게).
  e2e가 원본 폴더(경로·크기·시각·내용)와 DB가 그대로인지 본다. 작업 폴더는 **저장소 밖**이어야 한다(실제 파일 이름·그림이 잠깐 들어간다 — 도구가 거절한다).
- **굽기**: LibreOffice → PDF → `pdftoppm` 너비 **1920** → `cwebp` 품질 **85** + 표지 480 — 편집기 올리기(1920 · 0.85)와 같다. 한 항목 300장까지.
- **제목·분류**: 파일 이름 정리(`cleanTitle` — 찬양 가사 데이터와 같은 규칙: `(WIDE)`·`16_9`·`PPT` 등을 뗀다) · 경로에 "찬송" → 찬송가, "찬양·CCM·복음성가" → 찬양, 그 밖 기타.
- **검색 글자**(처음 있는 것, `text_source`): PPT 안 글자(20자 이상 — `ppt`) → 찬양 가사 데이터(같은 원본 파일을 OCR한 `songs` — `lyrics`) →
  찬송가 본문(경로에 "찬송" + 이름의 "NNN장" — `hymn`) → 변환한 PDF 글자(`pdf`) → 없음(제목·파일 이름으로만 찾힌다). 옛 라이브러리는 가사가 **그림**인 PPT가 대부분이라
  OCR 데이터·찬송가 본문이 중요하다.
- **중복**: 내용이 같은 파일(sha256)은 한 항목. 이미 있는 원본은 서버가 알려 준다(`prepare_library_upload {source_sha256}` — 굽기 전에, 행 쓰기 0).
- **하루 예산**: 무료 플랜 DO 행 쓰기 하루 100,000(UTC). 도구가 그날 쓴 행(응답 머리 `x-lyra-rows-written`)을 상태 파일에 적고, 다음 항목 추정
  (`rowsFor` = 그림마다 2 + 항목당 5)까지 더해 `--max-rows`(기본 **60,000** — 평소 편집 몫을 남긴다)를 넘으면 멈추고 "내일(UTC) 같은 명령으로"라고 말한다.
  추정은 **상한**이다 — 같은 그림(빈 장·같은 배경)은 서버가 한 번만 둔다(e2e: 같은 그림 두 장인 .ppt = 11 → 9).
- **이어 하기**: 작업 폴더 `library-migrate-state.json`(파일마다 결과 · 날마다 쓴 행 · sha 캐시) + 잠금 파일. 죽었다 다시 돌려도 된다 — 끝난 항목은 건너뛰고,
  실패한 항목만 다시 하고, 상태 파일을 잃어도 서버가 원본 sha256으로 "이미 있음"을 알려 준다(굽지 않고 행 쓰기 0). 클라우드에서 아무것도 지우지 않는다.
- **인증**: 클라우드 설정 파일(`core/lib/cloud-config.js` — `--config` · `headers` 또는 `headersHelper`, 값은 찍지 않는다). **편집자·관리자**여야 한다 —
  `whoami`가 그 밖이면 시작하지 않는다(종료코드 5). 주보 봇(automation) 설정은 라이브러리에 더할 수 없다. 길은 둘(오너가 고른다 — 아직 실측 안 함):
  ① 잠깐 쓸 서비스 토큰을 Access에 만들고 `/_migrate/members`로 `bot:library-migrate` **editor**(짧은 만료)로 등록 → 끝나면 👥 멤버 관리에서 "등록 빼기" + Access 토큰 삭제
  (스테이징 시험 토큰을 잠깐 editor로 올린 것과 같은 방식) ② 오너 계정 — `cloudflared access login <주소>` 뒤 `headersHelper`가 `{"cf-access-token": "<cloudflared access token -app=…>"}`를 찍는다.
- 종료코드: 0 끝 또는 예산 멈춤 · 1 그 밖 오류 · 2 변환 도구·설정 파일 없음 · 3 인증 실패(토큰 만료·Access 거절 — 도중이면 거기서 멈춤) · 5 역할(편집자 아님)·읽기 전용.

```sh
# 미리 보기 — 클라우드에 아무것도 보내지 않는다(표본 몇 개만 실제로 구워 장당 크기·시간을 잰다). 파일별 계획(실제 이름)은 <작업 폴더>/dry-run.json
bun run cloud/migrate/library-migrate.js --dry-run --db <설치판 폴더>/data/worship.db --state ~/lyra-library-migrate --sample 12 --jobs 3
# 실제로 옮기기(오너 승인 뒤) — 편집자 설정으로
bun run cloud/migrate/library-migrate.js --db <설치판 폴더>/data/worship.db --state ~/lyra-library-migrate --config ~/.config/lyra/library-migrate.json --jobs 3
#   --limit N(먼저 몇 개만) · --max-rows 60000 · --dir <폴더>(설정 대신)
bun run cloud/test/e2e-library-migrate.js   # 32개 — wrangler dev(포트 8792) + 합성 파일
```

**실제 폴더 미리 보기**(2026-12-05 — 읽기만, 표본 12개를 작업 폴더에 구워 보고 지움): 파일 1,122개 · 1.38GB(.pptx 738 · .ppt 384) → 같은 내용 3개 → **항목 1,119개** ·
약 **9,671장**(확실 6,257 + .ppt 추정 3,414 — 377개는 찬양 가사 장 수 × 1.00, 6개는 표본 평균 8장) · 검색 글자 = PPT 안 글자 26 · 찬양 가사(OCR) 440 · 찬송가 본문 645 · PDF 글자/없음 8 ·
장당 WebP 97KB · 표지 20KB · 파일당 19.5초 → **R2 약 956MB**(무료 10GB의 10%) · PUT 약 10,790번(무료 월 100만) · **DO 행 쓰기 약 27,175**(예산 60,000이면 **하루**) ·
행 읽기 약 3,789 · 굽기·올리기 약 **2시간**(동시 3개). 표본: .ppt 8개 66장 139초 · .pptx 4개 29장 83초.

## 올린 파일 보관함(v4.50 — 이미 올린 영상·음원·이미지 다시 쓰기)

- **보기**: 편집기 ⚙예배 → **올린 파일…**(편집자·관리자만). 줄마다 이름 · 종류 · 크기 · 길이 · 올린 날 · 올린 사람 · 쓰는 곳(예배 제목·날짜와 역할 — 트랙/배경/영상/이미지, 저장한 배경·디자인 템플릿·주보 Base) · **보관**(지금은 모두 "자동 삭제 없음").
  ▶는 음원·영상만, 누를 때만, 한 번에 하나(편집기 플레이바 미리보기와 같은 `pbStartPreview`), 창을 닫거나 찾기·종류를 바꾸면 멈춘다. 누르면 창 위쪽 미리 보기 칸(`#media-player`)에서 튼다 — 영상은 크게(창 너비 · 비율 그대로 · 화면 높이의 절반까지), 음원은 한 줄, 플레이바(시간 · 위치 막대) · 고르기 창이면 [고르기] · [✕ 닫기]. 줄의 ▶ 아이콘은 재생 상태가 바뀔 때만 바꾼다(timeupdate마다 갈아 끼우면 깜빡인다). 찾기 = 파일 이름 · 예배 제목 · 트랙 이름 · 저장한 배경 이름.
  찾기의 예배 제목·트랙 이름은 **하위 질의**, 저장한 배경·템플릿 이름으로 걸린 키는 **`json_each(?)` 한 칸**으로 넘긴다 — DO SQLite는 문장 하나에 바인딩 100개까지라
  (운영 예배 제목 "…주일오전예배" 하나에 라이브러리 그림 키가 수천 개 걸린다) 키를 하나씩 바인딩하면 500이 났다(리뷰 A-1, bun:sqlite는 한도 32,766이라 단위 시험이 못 잡는다 → e2e가 workerd에서 키 120개로 본다).
  창이 열려 있으면 편집기 전역 단축키(Delete·Backspace·방향키·⌘Z·⌘C·⌘V·PageUp/Down)가 창 뒤의 장·요소를 건드리지 않는다(`anyModalOpen()` — 모든 창, Esc 닫기는 그대로).
  창 안 "새로 올리기"는 시작한 그 창이 아직 열려 있을 때만 고른 자리에 넣는다(올리는 동안 닫거나 다른 고르기 창을 열면 토스트로 알리고 넣지 않는다).
- **고르기**(같은 주소를 다시 쓴다 — 복사 없음): 사운드 탭 **올린 음원** · 영상 요소 속성 **올린 영상에서 고르기** · 배경 창 **올린 파일에서 고르기** · 속성의 배경(이미지/영상) 칸 · 캔버스 이미지 도구(창 안에서 새로 올리기도) · 이미지 속성 **올린 이미지로 바꾸기**.
  이미 쓰는 자리(사운드 탭 트랙 · 영상 속성)에 "보관: 자동 삭제 없음" 한 줄.
- **도구**(`src/media-library.tools.js`, 둘 다 `min_role: "editor"` + `remote: false` — 원격 MCP 목록 수 그대로, "changed" 없음, 기록 탭에 줄 없음):
  `list_media(kind|kinds, query, offset, limit | urls)` · `use_media(url)` = 고를 때 R2에 정말 있는지 HEAD로 보고(없으면 행을 `status='deleted'`로 · NOT_FOUND) `last_used_on`을 오늘로.
- **쓰는 곳 색인**(`src/media-library.js`, 비파괴 추가): `media_usage(service_id, key, role, label)` + `media_usage_state(service_id, indexed_at, dirty)` + 트리거 4개(장 넣기·지우기·배경/요소 바꾸기 · 예배 트랙/테마 바꾸기 → 그 예배 `dirty=1`)
  + 부분 색인 `idx_media_list`(라이브러리 그림 제외). 목록을 열 때 **바뀐 예배만** 다시 읽는다(한 번에 장 100개까지 `LIST_BUDGET` — 남으면 `usage_pending`, 편집기 창이 `list_media({refresh:true})`(목록 없이 장 250개 `BUDGET`)로 이어 센 뒤 다시 그린다). 바뀐 줄만 쓴다. 라이브러리 그림(`pin_reason='library'`)은 색인하지 않는다.
  스테이징 CPU(무료 플랜, 운영 모양 합성 — 예배 29×130장 · 라이브러리 그림 1,740 · 그림 200 · 음원 14 · 영상 19, `wrangler tail`): 처음 열기 DO 9ms · 이어 세기 3~5 · 다시 열기 3~5 · 찾기(긴 말·한 글자) 4 · urls 2 · use_media 1 · 장 고치기 2 · 고친 뒤 다시 열기 5 · Worker 0~2ms. 손보기 전에는 장 600개를 한 번에 세느라 12~19ms(한 번 33ms)였다.
  처음 색인할 때 찾은 파일의 `last_used_on` = 그 예배 날짜와 그 예배를 마지막으로 고친 날(`updated_at`, KST) 중 늦은 쪽(오늘을 넘지 않게 · `firstSeenDay`)·이후에 새로 쓰거나 뺀 날 = 오늘
  → **예전 파일의 마지막 사용일을 채워 둔다**(지금까지 아무도 쓰지 않던 열). 고친 날을 보는 까닭: 오늘 만든 과거 날짜 예배(스냅샷 되살리기 · 복제 · 가져오기)의 파일이 예배 날짜로만 잡히면 실제보다 이르다.
  형식이 틀린 날짜("2026-1-5" 등)는 쓰지 않는다. `list_media`는 `access: "read"`지만 이 색인과 `last_used_on`을 쓴다(읽기 전용 클라우드에서도 — 무해한 보조 기록).
- **보관 규칙은 하나**: `core/lib/media-retention.js`(`retentionOf` · `isDue` · `retentionText`) — 서버 목록과 편집기 화면이 같은 함수(`client/shared/media-retention.js`는 gen-assets가 만드는 사본). 영상·음원 28일 · 이미지 없음 — 아래 "자동 정리"(스위치가 꺼져 있거나 기록만이면 화면은 "자동 삭제 없음").
  마지막 사용일 = 올린 날 · `last_used_on` · 그 파일을 쓰는 예배 날짜 중 가장 늦은 날(다가오는 예배가 있으면 그 날까지 늘어난다).
- **같은 파일 다시 올리기**: `create_upload`가 같은 sha256 + 같은 크기면 저장된 것을 돌려준다(`already`) · 확장자가 달라도 **내려줄 형식(Content-Type)이 같을 때만**(`.jpg`/`.jpeg` · `.mp4`/`.m4v` · `.ogg`/`.oga`) — `.mov`/`.mp4` · `.svg`/`.png`처럼 형식이 다르면 새로 둔다(먼저 올린 쪽 확장자가 틀렸을 수 있다) · 올릴 때도 `last_used_on` = 오늘.
- **목록에서 빼는 것**: PPT 라이브러리 그림(`pin_reason='library'` — 약 9,700장) · 지워진 파일(`status<>'active'`) · 대표 프레임.
- 되돌리기: 표·트리거는 남고 예전 Worker는 표를 읽지 않는다. 예전 Worker로 고친 예배도 **트리거가 `dirty=1`로 표시**한다(장 고치기 한 번에 읽기 1 · 0→1일 때만 쓰기 1) → 다시 이 버전을 올리면 그 예배만 다시 세어 색인이 맞는다.
  sync·prune·rollback 덤프는 표 목록이 명시라 두 표를 옮기지 않는다.
- 시험: `tests/media-retention.test.js` 8 · `test/media-library.test.js` 13(`_media-probe.js` 따로 띄운 프로세스) · **`test/e2e-media.js` 68개**(스스로 wrangler dev 8802 · CDP 9352 · 데스크톱/아이패드 820/휴대폰 390 ·
  창 안 키가 창 뒤로 새지 않음(요소를 고른 채 · 장만 고른 채 — 대조: 창이 없으면 ←가 옮긴다) · 올리는 동안 창 바꾸기(CDP Fetch로 create_upload를 잡아 둠) · 찾기 키 120개 · 새로 올리기 단추 모양).

## 자동 정리(v4.51 — 올린 영상·음원, 마지막으로 쓴 뒤 4주)

오너 결정(2026-12-28): 영상·음원은 마지막으로 쓴 날 + 28일 뒤 지운다 · 이미지(PPT 라이브러리 그림 · PDF에서 만든 장 포함)는 지우지 않는다. 지운 바이트는 되살릴 수 없다.

- **스위치** = 교회 DO env(Worker 변수) `LYRA_MEDIA_CLEANUP`: `off`(기본) · `report` · `delete`. `LYRA_MEDIA_CLEANUP_MAX` = **하룻밤**(KST, 진짜 시계)에 지우는 수(기본 10 · 최대 100 — 수동 경로·알람이 다시 돌아도 그날 합계, `do_meta media_cleanup_count`). `wrangler.jsonc`에는 두지 않는다(시험이 지킨다).
  - **배포만 하면**(변수 없음) = `off` — 알람도 걸지 않고 표(`media_cleanup_log`)만 더해진다. 화면은 예전과 같다("자동 삭제 없음").
  - `report` = 새벽 3~6시(KST)에 하루 한 번 "오늘 지우기를 켜면 지울 것"을 기록만. 화면은 꺼짐과 같다. 관리자는 올린 파일 창 → **[자동 정리 미리 보기…]**로 목록(지우는 날 순)을 본다.
  - `delete` = **이어서 켜 둔 동안만** 바닥(`do_meta media_retention_since`)을 이어 간다: 알람이 날마다 `media_retention_seen`(delete를 본 날)을 남기고, 그 날이 오늘이나 어제가 아니면(처음 · `off`·`report`로 꺼져 있었음 · Worker를 예전 것으로 되돌렸음 · 배포가 스위치를 빼먹었음) **바닥을 오늘로 다시 세운다**
    → 무엇 때문에 꺼졌든 **다시 켠 뒤 28일 동안은 아무것도 안 지운다**(그동안 화면에 "N일 뒤 삭제"). 그 뒤 날마다 상한만큼.
- **켜는 법**(오너 승인 뒤): **배포 설정에 넣는다** — `bun run scripts/deploy-config.js <주소> --writable --media-cleanup report`(먼저) → 목록을 본 뒤 `--media-cleanup delete [--media-cleanup-max 10]` → `bun run deploy`.
  `deploy-config.js`는 값을 주지 않으면 **지난번에 만든 `.wrangler.deploy.jsonc`의 값을 이어받고**(설정을 다시 만들어도 조용히 꺼지지 않는다), 만들 때와 `bun run deploy`가 배포 직전에
  "자동 정리 스위치: delete (하룻밤 10개까지 실제로 지운다)"처럼 **배포할 값을 찍는다**(`scripts/show-deploy-vars.js`). 운영 설정은 **셸 환경변수 `LYRA_MEDIA_CLEANUP`·`_MAX`를 받지 않는다**
  (경고만 찍고 무시 — 스테이징 작업 중 export 해 둔 값이 지난번 운영 값을 덮지 않게 · `--staging`이면 받는다) → 운영을 report·delete로 바꾸는 길은 `--media-cleanup` 인자 하나.
  운영 스위치가 **어느 쪽으로든 바뀌면** "⚠⚠ 운영 자동 정리 스위치가 바뀝니다: off → delete(하룻밤 10개)"를 만들 때 찍고 파일 첫머리에 남겨 `bun run deploy` 직전에 다시 찍는다 — 배포가 성공하면 그 줄을 지운다(다음 비교 기준 = 배포된 값. `wrangler deploy`를 직접 부르면 줄이 남아 다음에도 경고가 뜬다 — 안전한 쪽). **대시보드 변수로 넣지 말 것** — `keep_vars`가 없어 다음 배포가 지운다
  (지워져도 위 규칙으로 다시 켤 때 28일 바닥이 다시 선다 — 지우는 쪽으로는 실패하지 않는다). 시험 시계 변수는 운영 설정으로 이어받지 않고, 있어도 운영 주소에선 듣지 않는다(`testClockAllowed` — 개발 localhost · 첫 이름에 "staging"인 주소만).
  **끄는 법** = `--media-cleanup off`로 설정을 다시 만들고 배포(다음 알람부터 안 돈다 · 이미 지운 것은 돌아오지 않는다).
- **발표 = 쓴 것**: 예배를 발표하면(발표 소식 — `present_start`·넘기기) 그 예배의 장·트랙·테마에 든 영상·음원의 마지막으로 쓴 날이 오늘이 된다(예배 날짜가 옛날이어도 — 매주 다시 여는 예배). 예배·날마다 한 번(메모리) · 행 쓰기 = 오늘 처음 바뀌는 파일 수.
- **날짜**: 예배 날짜는 실제 있는 날짜만 받는다(`create_service`·`update_service`·`build_weekly_service` — 2026-13-01 · 2026-02-30 거절). 가져오기·복제·스냅샷 되살리기(`import_service`·`duplicate_service`·`restore_snapshot_as_service`)는 막지 않고 오늘(KST)로 바꿔 넣은 뒤 결과 `date_replaced`로 알린다(편집기 알림 — 예전 예배도 되살릴 수 있게).
  그래도 없는 날짜 예배가 남아 있으면 그 예배가 쓰는 파일은 **지키는 쪽**이다: 계획·다시 확인·화면이 같은 규칙(`retentionOf` → keep "날짜를 읽을 수 없는 예배" · 화면 "자동 삭제 없음(날짜를 읽을 수 없는 예배)") — 다가오는 예배일 수 있어서. 날짜를 고치면 다시 센다. 목록·정리는 멈추지 않는다.
- **안전장치**: 발표 화면이 붙어 있으면 그날 3~6시 동안 한 시간마다 다시 보고 안 되면 건너뜀 · 쓰는 곳 색인을 끝까지 맞춘 뒤에만 판단 · 이번에 지울 것 **전부**를 색인 없이 DB에서 다시 확인(하나라도 오류 = 0개) ·
  확인 → `status='deleted'`는 await 없이(그 뒤 고르기는 NOT_FOUND) · R2 실패 = 되돌리고 멈춤 · 다시 올려 되살아난 파일은 건너뜀 · 지우는 사이 되살아났는데 R2에 없으면 다시 deleted(목록엔 있는데 파일 없는 행을 남기지 않는다 — `create_upload`도 지워진 행엔 "이미 있음"을 주지 않는다) · 대표 프레임도 지움 · 하룻밤 상한.
- **지우지 않는 것**: 영상·음원 밖 전부(허용 목록) · PPT 라이브러리가 가리키는 파일 · 고정 · 저장한 배경 · 디자인 템플릿 · Base 예배(설정 · 제목 "Base" · 주보 자동화 스냅샷) · 다가오는 예배(그 날짜 + 28일) · 날짜를 읽을 수 없는 예배.
  기록·스냅샷 속 주소는 쓰는 곳이 아니다 — 되돌렸는데 파일이 지워졌으면 편집기가 알린다. 발표 출력은 아무것도 그리지 않는다(이전 배경 · 영상 요소는 첫 장면이 올 때까지 감춤(`.el-pending`) — 404가 늦거나 오프라인이어도 검정 상자 없음 · 소리 없음).
- **알아 둘 것**: 방송실 PC 발표 창을 밤새 열어 두면(발표 화면이 붙어 있으면) 그날 정리는 돌지 않는다(`media_cleanup_report`의 최근 실행에 `skipped-live`).
- **비용**: DO 알람(cron 없음 — 무료 플랜 cron 한도와 무관). 하루 = 알람 1~수십 번(색인 이어 세기는 1분마다 장 250개) · 지우기 = R2 delete ≤ 2×상한 · 행 쓰기 = 지운 파일당 2~3 + 기록 1. 스테이징 CPU는 아래 표.
- **되돌리기**: 스위치를 `off`로 배포(다음 알람부터). 다시 켜면 28일 바닥부터. Worker를 이전 버전으로 되돌려도 표 `media_cleanup_log`와 `do_meta` 줄은 남고(예전 Worker는 읽지 않는다) 알람은 다음 한 번 예전 `alarm()`(미디어 표 채우기)이 받고 끝난다. 이미 지운 파일은 R2에서 되살릴 수 없다 — 같은 파일을 다시 올리면 행이 active로 돌아온다.

## 스테이징 실측(배포 환경, 무료 플랜, 합성 데이터)

운영과 섞이지 않는 별도 Worker(`lyra-staging`) · 그 Worker의 DO · R2 버킷(`lyra-staging-media`) · 자기 Access 앱(오너 이메일 +
시험용 서비스 토큰 — 내보내기용 토큰은 내보내기를 없애며 지웠다) · 보기 링크용 경로 Bypass 앱(`/v/*`)에서 쟀다. 설정 만들기: `bun run scripts/deploy-config.js <스테이징 주소> --staging`
(→ `.wrangler.staging.jsonc`, git 제외) → `npx wrangler deploy --config .wrangler.staging.jsonc`. 비밀값은 키체인에서 `wrangler secret put`으로만.
CPU는 `wrangler tail --format json`의 `cpuTime`(호출마다 ms 정수). 계정은 **Workers 무료 플랜**(유료 구독 없음)이다.

| 항목 | 결과 |
|---|---|
| Access 없이 접속 | 302 → Access 로그인(편집기·`/mcp`·`/api/download` 모두) |
| 원격 MCP 봇(서비스 토큰 → headersHelper → 키체인) | `lyra-remote.js check` 통과 · 업로드 0.7초 · `build_weekly_service` dry_run 211ms / 실제 43장 399ms(DO CPU 9 / **11ms**) · 남의 예배 `remove_slide` FORBIDDEN |
| **1부·2부 따로 만들기**(2027-01-02, `weekly-services.js` → `build_weekly_service(part)` — 합성, 부마다 요청 하나) | 두 부 미리 보기 1.3초 · 실제(광고 그림 올리기 포함) 2.4초 · 다시 돌리기 1.7초(새로 만든 예배 0) / 요청당 Worker CPU 0~5ms · DO CPU 미리 보기 3~8ms · 실제 2부 48장 5~11ms · 108~110장 9~13ms(진짜 2부는 약 66장) · 모두 `ok` — 예전 한 예배(43장 11ms)와 비슷하다 |
| `/uploads` 영상 28MB 전체 · Range 1MB | Worker CPU 0~2ms(R2 본문을 그대로 돌려줘 JS를 안 거친다) |
| **첫 배포 media 스캔**(R2 592개, 새 DO) — 100개 묶음 | 알람 **6번** · 알람당 DO CPU **3~6ms** · 모두 `ok`(예전 CRC32 계산 묶음: 13번 · 64~190ms) |
| 새 DO의 첫 요청(스키마 만들기) | DO CPU 19ms(한 번만) |
| **보기 링크**(로그인 없이) | 화면 Worker 0~1ms · `/data` Worker 1~3ms / DO 0~3ms · 미디어 Worker 1~6ms / DO 0ms · 취소 → 108ms 뒤 410 · 경로 표는 `docs/cloud-cutover.md` 8절 |
| **보기 링크 목록 화면**(2026-12-05, 170장 · 그림 153 · 영상 배경 17장) | 처음 열기 = 화면 1 + `/data` 1 + 가까운 그림 17 + 대표 프레임 1(목록 준비 0.5~0.9초) · 끝까지 내리기 = Worker 156 · DO 155(그림마다 한 번, 같은 대표 프레임은 한 번, 다시 올라가도 0) · `/data` 48.6KB(압축 9.6KB) Worker 1ms / DO **4ms**(캐시 없을 때 — 60초 안 다시 0ms) · 그림·대표 프레임·영상 Worker 0~4ms / DO 0ms · `/v/_/` 정적 8개는 Worker를 안 부른다 |
| **자동 정리**(2026-12-28, 예배 192 · 장 20,541 · 영상·음원 61 — 운영 모양 합성) | `report` 실행 DO CPU 6ms(배포 뒤 첫 요청 20) · Worker 2~5ms / `delete`(시험 시계 + 상한 3, 합성 영상을 실제로 지움) 실행당 DO CPU **15~25ms**(배포 뒤 첫 요청 29~32) · 벽시계 0.3~0.4초 · 모두 `done` — 다시 확인을 파일마다 하던 첫 판은 29~38ms → 장·라이브러리를 한 번에 훑게 고쳤다. 남은 몫 = 장 2만 개를 SQL이 한 번 훑는 것(밤에 한 번) · **리뷰 손보기 뒤**(같은 날 다시): 지울 것 없는 실행 4~6ms · 2개 지운 실행 32ms(배포 직후 첫 요청 — 모듈·스키마 포함) · 같은 밤 다시 부르면 상한·바닥 그대로 |
| 이메일 OTP(계정 전체 IdP) | 스테이징 로그인 화면에 이메일 입력 · 코드 입력 화면까지 · 틀린 코드는 거절(쿠키 없음) |
| (예전 · 지금은 없음) Browser Run PDF · `.lyra` 스트리밍 | 25쪽 6.8초 · Worker CPU 2ms / `.lyra` 73개 105MB Worker CPU 41~84ms · 515개 528ms — Worker CPU 무료 10ms를 넘던 유일한 경로 — 오너 결정으로 뺐다 |

읽을 점:
- **무료 플랜 유지(오너 결정 2026-12-04)**: 예전에 10ms를 넘던 것은 Worker의 `.lyra` 스트리밍(41~528ms)과 DO 스캔 알람(64~190ms)뿐이었다 —
  앞의 것은 클라우드 내보내기를 없애 사라졌고, 뒤의 것은 묶음을 100개로 줄여 3~6ms다. 지금 클라우드 경로에서 Worker CPU가 10ms를 넘는 요청은 없다.
  DO는 자동 정리 지우기 실행(밤에 한 번, 15~25ms) · `build_weekly_service`(43장) 9~11ms · 새 DO 첫 요청 19ms(한 번)가 가장 크다(DO 호출당 한도는 문서상 30초 — 예전 스캔 알람 64~190ms도 끊기지 않았다).
- R2 본문을 그대로 돌려주는 `/uploads`·보기 링크 미디어는 크기와 무관하게 0~6ms다.
