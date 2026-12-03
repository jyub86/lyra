# Lyra 클라우드 — 1단계(클라우드 미리보기, 읽기 전용)

설치판(Bun 실행파일)과 **같은 Tool Registry·도구 코드**를 Cloudflare 위에서 돌린다. 설계는 `lyra-cloud-design.md` 2·3·7·8.1장.

```
브라우저·Claude ──▶ Cloudflare Access(로그인·서비스 토큰)
  ──▶ Worker(src/worker.js): 정적 자산 · Access JWT 확인 · 라우팅 (본문은 읽지 않는다)
        /api/* · /ws · /mcp  ──▶ 교회 Durable Object(src/church.js): SQLite + Registry + WebSocket 방 + 원격 MCP
        /uploads/<sha256>.<ext> ──▶ R2 media/<sha256>.<ext> (Range · 불변 캐시)
```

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
| `src/members.js` | `members`·`service_principals` 표, 역할 결정 |
| `src/mcp.js` | 원격 MCP(`createMcpHandler` + `core/mcp-core.js`) |
| `src/migrate-do.js` | 이전 도구가 부르는 DO 쪽 적재·확인 끝점 |
| `src/cloud.tools.js` | 클라우드판 `content_status`·`list_fonts` |
| `migrate/migrate.js` | 이전 도구(오너의 맥에서 실행) |
| `scripts/build-assets.js` | `client/`·`themes/`·`data/fonts` → `public/`(복사만) |
| `scripts/deploy-config.js` | 주소를 넣은 배포 설정(`.wrangler.deploy.jsonc`, git 제외) |
| `test/*.test.js` | 단위 시험(루트 `bun run test`에 같이 돈다) |
| `test/e2e-local.js` | 1단계 완료 기준 45개 — `wrangler dev`에 대고 |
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
| 성경 FTS | 31,088 | 31,088 | **FTS는 행당 1로 셌다**(내부 표 쓰기는 안 잡힌다) |
| **합계** | 76,819 | **165,339** | 예산 9만 → **이틀**(설계의 추정 15만·3일보다 적다) |

- 미디어: 참조 url 630개 → 파일 **588개 · 210.0MB**(같은 내용 42개를 하나로).
- 검증: 예배 22/22 슬라이드 수 일치, 표 18개 행 내용 일치(FTS는 행 수), 미디어 588/588 크기·sha256 일치, 클라우드 데이터의 `/uploads` 참조 588개 모두 새 형식·존재.
- 중간에 `kill -9`로 끊고 다시 실행 → 체크포인트부터 이어서 끝, 검증 일치.
- ⚠️ FTS 행 쓰기가 배포판 대시보드에서도 1로 잡히는지는 **첫날 확인**한다(workerd 같은 코드라 같을 것으로 본다). 다르면 3일째가 생길 뿐 도구는 그대로 멈추고 잇는다.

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

## 아직 아닌 것(2단계 이후)

- 쓰기 도구·업로드 링크(`create_upload`/`finish_upload`)·편집기 실행 취소의 actor(지금은 `tab:<id>`로 내 변경을 찾는다 — 클라우드에선 이메일).
- 멀티파트 특례(업로드·PDF 가져오기·내보내기)는 501. Browser Run 내보내기, 발표 세션 분리, 영상 정리 Cron.
- 예전(2025년판) MCP 클라이언트는 무상태라 `client` 이름을 못 남긴다(2026-07-28판은 요청마다 실어 와서 남는다).
- 같은 격리 공간에 교회 DO가 여럿이면 발표 상태(`present.tools.js` 모듈 변수)를 나눠 쓴다 — 교회 1곳이라 지금은 문제없음.
