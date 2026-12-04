# 클라우드로 옮기는 날 — 체크리스트 · 되돌리기

설계 `lyra-cloud-design.md` 7장 2단계("클라우드 편집 + 공존")와 10장(위험). 이 문서대로 하면 **원본이 하루 만에 설치판 → 클라우드로** 바뀌고,
문제가 생기면 같은 날 안에 설치판으로 돌아올 수 있다. 원칙은 하나다: **원본(편집하는 곳)은 언제나 하나** — 양방향 동기화는 없다.

```
옮기기 전                     옮기는 날                                   옮긴 뒤
설치판 = 원본(편집)    →  ① 설치판 백업 · 읽기 전용             →   클라우드 = 원본(편집 · 원격 MCP · 주보 자동화)
클라우드 = 미리보기(읽기)    ② migrate.js sync → verify(일치)          설치판 = 읽기 전용 + "☁ 이번 주 예배 받기"(비상 발표)
                            ③ 클라우드 쓰기 열기 · MCP 설정 바꾸기
```

`<lyra 주소>`는 교회 도메인의 Lyra 주소(예: `https://lyra.example.org`)다. 이 문서에는 실제 주소·이메일·토큰을 적지 않는다.

---

## 1. 날짜를 고르기 전에 오너가 정할 것

| # | 결정 | 자료 · 권장 |
|---|---|---|
| 1 | **옮기는 주일** | 주일 예배를 마친 **월요일**을 권장한다 — 다음 토요일(주보 자동 생성)까지 한 주 동안 고칠 시간이 있다. 첫 2주는 설치판을 비상 발표용으로 켜 둔다(완료 기준 = 2주 연속 클라우드 편집 + 실제 예배). |
| 2 | **무료(Free) / 유료(Paid, 월 $5)** | 아래 2절 측정값. 무료 플랜은 하루 한도를 다 쓰면 **09:00 KST까지** 편집·MCP·발표 API가 멈춘다(일요일 아침이면 예배 직전). 오프라인 발표(3단계) 전에 옮긴다면 설계 권장은 **Paid**. |
| 3 | **멤버 이메일과 역할** | 관리자 · 편집자 · 검토자(읽기). Access 정책과 DO `members` 표 **두 곳에 같은 목록**을 넣는다(미디어는 Access만 본다). |
| 4 | **로그인 방법** | Access의 **이메일 일회용 코드(OTP)** 또는 **Google 로그인**. 무료 50명. 둘 다 켜 둘 수도 있다. |
| 5 | **방송실 PC에 토큰을 줄지** | "☁ 이번 주 예배 받기"는 검토자(읽기) 서비스 토큰이 필요하다. 윈도우는 키체인이 없어 `cloud.json`에 값이 평문으로 남는다(읽기 전용 토큰이라 새어도 쓰기는 못 한다). 주지 않으면 브라우저로만 발표한다. |
| 6 | **내려받기 링크 Bypass 앱** | `get_download_link`(원격 MCP)의 링크를 토큰 없는 `curl`로 받으려면 `/api/download`·`/api/upload-relay` 경로에 Access **Bypass** 앱이 필요하다. 없어도 편집기·`lyra-remote.js`는 된다. |

## 2. 무료/유료 판단 자료(스테이징 실측 — 무료 플랜 · 합성 데이터)

| 무엇 | 측정 | 무료 플랜 문서 한도 |
|---|---|---|
| `/uploads` 첨부 내려주기(Worker) | CPU 0~2ms | 10ms — 여유 |
| PDF 내보내기(Browser Run, 25장) | 6.8초 · Worker CPU 2ms | Browser Run 하루 10분 · 10초에 1번 |
| `.lyra` 내보내기(Worker가 R2 본문을 이어 흘림) | 73개·105MB = CPU 41~84ms · 515개 = 528ms | 10ms — **넘지만 끊기지 않았다**(모두 outcome ok) |
| 첫 배포 media 스캔(DO 알람) | 591개·214MB = 알람 13번 · 알람당 DO CPU 64~190ms | DO 30초 — 여유 |
| 되돌리기(rollback.js, 591개·214.6MB) | 바탕 폴더 없이 29초 · 바탕 폴더 있으면 1.5초 | (읽기만) |
| 옮기는 날 sync(합성 4예배) | 바뀐 행만 — 이번 시험 수십 행 | DO 행 쓰기 하루 10만 |

- 판단: 평소 사용(편집·발표·주보)은 무료 한도 안이다. 위험은 ① `.lyra` 큰 내보내기가 문서상 Worker CPU를 넘는 것(지금은 통과 — Cloudflare가
  언제 엄격하게 적용할지 모른다) ② 하루 한도를 넘으면 09:00 KST까지 멈추는 것. 예배가 걸린 서비스라 **Paid($5)를 권장**한다.
  무료로 시작한다면 대시보드(Workers·DO 분석)를 첫 2주 매일 본다.

## 3. 1주 전 준비(배포판은 아직 읽기 전용)

- [ ] **코드 최신으로 배포**(쓰기는 아직 닫힘): `cd cloud && bun run deploy:config <lyra 주소>` → `npx wrangler deploy --config .wrangler.deploy.jsonc`.
- [ ] **비밀값**(키체인에서 `wrangler secret put`으로만 — 화면에 찍지 않는다):
      `LYRA_UPLOAD_SECRET`(올리기·내려받기 서명), `LYRA_EXPORT_CLIENT_ID`·`LYRA_EXPORT_CLIENT_SECRET`(PDF 내보내기용 서비스 토큰 — 편집기 Access 앱에 Service Auth).
- [ ] **Access 정책**: 편집기 앱 = 멤버 이메일(1절 #3·#4). `/mcp` 앱 = 멤버 + 주보 봇 서비스 토큰(Service Auth). 방송실 PC 토큰(1절 #5)은 편집기 앱에.
- [ ] **DO 멤버 등록**: 이전 도구 토큰을 잠깐 다시 넣고(`wrangler secret put LYRA_MIGRATE_TOKEN`) 멤버 파일을 싣는다.
      ```json
      { "members": [ { "email": "owner@example.org", "role": "admin" }, { "email": "team@example.org", "role": "editor" } ],
        "service_principals": [
          { "client_id": "<id>.access", "name": "bot:weekly-bulletin", "role": "automation", "expires_on": "YYYY-MM-DD" },
          { "client_id": "<id>.access", "name": "broadcast-pc", "role": "reviewer", "expires_on": "YYYY-MM-DD" } ] }
      ```
      `bun run cloud/migrate/migrate.js members --url <lyra 주소> --state <작업 폴더> --file <멤버 파일>` — 멤버 파일은 저장소 밖에 둔다.
- [ ] **주보 봇**: `cloud/README.md` "주보 자동화를 클라우드로" 그대로(키체인 `lyra-mcp` · `~/.config/lyra/mcp-headers.sh` · `mcp-cloud.json`).
      `bun run scripts/lyra-remote.js check --expect-role automation` → 아직 읽기 전용이라 종료코드 5와 **"클라우드가 읽기 전용입니다"** 가 나오면 정상이다
      (역할을 먼저 보므로 이 문장이 나왔다면 토큰·Access·DO 등록·역할은 맞다. "역할이 …입니다"나 종료코드 3·4면 설정을 고친다).
- [ ] **방송실 PC**(1절 #5에서 준다고 했으면): 데이터 폴더(시작 창의 "데이터 폴더:" 줄)에 `cloud.json`:
      ```json
      { "mcpServers": { "lyra": { "type": "http", "url": "<lyra 주소>/mcp",
          "headers": { "CF-Access-Client-Id": "<id>.access", "CF-Access-Client-Secret": "<secret>" } } } }
      ```
      맥이면 `headers` 대신 `headersHelper`(키체인)를 쓴다. Lyra를 켜고 ⚙예배 메뉴에 **☁ 클라우드에서 이번 주 예배 받기**가 보이면 설정이 읽힌 것이다.
- [ ] **미리 보기**: 백업 사본으로 `migrate.js sync --dry-run`(아래 4절 ④와 같은 명령 + `--dry-run`) — 표마다 "보낼 행 · 지울 행"과 추정 행 쓰기를 본다.
- [ ] 팀에 공지: 옮기는 날·새 주소·로그인 방법·그날 편집 멈춤 시간.

## 4. 옮기는 날

시작 전: 편집기 탭을 모두 닫게 한다(설치판·클라우드 둘 다). 주보 cron이 돌지 않는 시간에 한다.

1. [ ] **설치판 백업**: Lyra를 끄고 데이터 폴더를 통째로 복사한다(예: `Lyra-data-YYYY-MM-DD`). 이후 명령은 **이 사본**을 읽는다.
2. [ ] **설치판 읽기 전용**: `bun run scripts/lyra-readonly.js on --cloud-url <lyra 주소>`
       (배포판·윈도우: 데이터 폴더에 `READONLY`라는 빈 파일을 만들어도 된다). Lyra를 다시 켜면 시작 창에 `👀 읽기 전용`이 찍히고,
       편집기는 "편집은 클라우드에서" 배너를 띄운다. 같은 데이터 폴더를 쓰는 **stdio MCP·CLI도 함께 읽기 전용**이다.
3. [ ] **비밀값 꺼내기**(값을 화면에 찍지 않는다): `LYRA_MIGRATE_TOKEN`, `CF_ACCESS_CLIENT_ID`·`CF_ACCESS_CLIENT_SECRET`(`/_migrate` Access 앱 토큰)을 환경변수로.
4. [ ] **다시 맞추기**(1단계 이전 뒤 설치판에서 바뀐 예배·장·템플릿·설정·스냅샷·찬양 + 새 미디어):
       ```sh
       bun run cloud/migrate/migrate.js sync   --db <사본>/worship.db --uploads <사본>/uploads --url <lyra 주소> --state <작업 폴더> --dry-run
       bun run cloud/migrate/migrate.js sync   --db <사본>/worship.db --uploads <사본>/uploads --url <lyra 주소> --state <작업 폴더>
       bun run cloud/migrate/migrate.js verify --db <사본>/worship.db --uploads <사본>/uploads --url <lyra 주소> --state <작업 폴더>
       ```
       - `sync`는 클라우드 행을 덤프해 **다른 행만** 보내고, 설치판에서 지운 행은 지운다. 설정·기본 템플릿·성경/찬송/교독문은 지우지 않는다.
       - 클라우드가 이미 쓰기 가능이면 거절한다(클라우드에서 고친 것을 덮어쓰지 않게) — 순서가 틀렸다는 뜻이니 멈추고 확인한다.
       - 하루 행 쓰기 예산(기본 9만)을 넘을 것 같으면 쓰기 전에 멈춘다 → 09:00 KST 뒤 다시.
       - `verify`가 **일치**(예배별 장 수 · 행 내용 · 미디어 sha256)여야 다음으로 간다. 보고서는 작업 폴더의 `verify-report.md`.
5. [ ] **클라우드 쓰기 열기**: `cd cloud && bun run deploy:config <lyra 주소> --writable` → `npx wrangler deploy --config .wrangler.deploy.jsonc`.
       편집기에서 읽기 전용 배너가 사라지고, `whoami`의 `readonly`가 `false`.
6. [ ] **확인**(10분): 편집기 로그인 → 이번 주 예배 → 한 장 고치기 → 다른 기기에서 새로 고침 없이 보이는지 → ▶ 발표 → PDF 내보내기 한 번.
       이미지·영상 올리기 한 번(H.264 MP4).
7. [ ] **MCP 설정 바꾸기**(오너의 맥):
       - Claude Code: 예전 stdio 항목을 지우고 원격을 등록한다 — `claude mcp remove lyra -s user` → `claude mcp add --transport http lyra <lyra 주소>/mcp -s user`
         → 대화에서 `/mcp`로 로그인(Access). 확인: `whoami` 도구가 내 이메일과 역할을 돌려준다.
       - Claude Desktop / claude.ai: 설정 → 커넥터 → 사용자 지정 커넥터에 `<lyra 주소>/mcp`(1단계에서 연결해 둔 미리보기 커넥터를 그대로 쓰면 쓰기 도구가 자동으로 보인다).
         `claude_desktop_config.json`에 남은 stdio `lyra` 항목은 지운다(읽기 전용이라 해롭지는 않지만 헷갈린다).
       - 주보 자동화: `echo cloud > ~/.config/lyra/target` → `bun run scripts/lyra-remote.js check --expect-role automation`이 종료코드 0.
8. [ ] **이전 도구 토큰 지우기**: `npx wrangler secret delete LYRA_MIGRATE_TOKEN`(되돌릴 때 다시 넣는다).
9. [ ] 팀에 공지: "오늘부터 편집은 `<lyra 주소>`에서. 설치판은 발표 비상용."

## 5. 옮긴 뒤 매주

- **토요일**: 주보 자동 생성 결과를 편집기에서 확인한다(첫 2주는 반드시 — 완료 기준). cron이 `whoami`에서 실패하면 Claude를 부르지 않고 알림만 띄운다.
- **주일 아침**(방송실): 브라우저로 클라우드 발표가 기본. 와이파이가 걱정되면 설치판 ⚙예배 → **☁ 클라우드에서 이번 주 예배 받기**
  (오늘 이후 가장 가까운 날의 예배를 모두 받는다 · 첨부는 sha256 확인 · 같은 예배를 다시 받으면 예전 사본을 바꾼다 — 발표 중인 사본은 남긴다).
  끊기면 설치판에서 그 사본으로 발표한다(키보드·클리커 — 휴대폰 리모컨은 오프라인에서 안 된다, 오너 결정).
- 무료 플랜이면 하루 한도(09:00 KST 초기화)를 대시보드에서 본다.
- 서비스 토큰 만료 30일 전부터 `whoami`가 경고한다 → 새 토큰을 만들어 키체인·DO 등록을 바꾼다.
- (권장) 주 1회 `rollback.js`를 별도 폴더로 돌려 두면 그대로 **설치판용 백업**이 된다(클라우드에 쓰지 않는다 · 바탕 폴더가 있으면 몇 초).

## 6. 되돌리기(클라우드 → 설치판)

요금·장애·결정 번복으로 클라우드를 접을 때. 클라우드에서 만든 예배·첨부까지 설치판으로 가져온다(스테이징 실측: 591개·214.6MB를 29초,
바탕 폴더가 있으면 1.5초 · 예배 4/4 · 첨부 590/590 sha256 일치 — 되돌린 폴더로 설치판 서버를 띄워 대조).

1. [ ] **클라우드 편집 멈추기**: `bun run deploy:config <lyra 주소>`(`--writable` 없이) → 배포. 이후 클라우드는 바뀌지 않는다.
2. [ ] `npx wrangler secret put LYRA_MIGRATE_TOKEN`(키체인 값) · `/_migrate` Access 앱 토큰을 환경변수로.
3. [ ] **되살리기**:
       ```sh
       bun run cloud/migrate/rollback.js --url <lyra 주소> --out <새 데이터 폴더> --base-data <옮기던 날 백업한 데이터 폴더>
       ```
       - 앱 표(예배·장·템플릿·테마·설정·스냅샷·찬양)는 클라우드 것으로 **통째로 바꾸고**, 설정은 합친다(이 맥의 `library_dir` 등은 남는다).
       - 성경·찬송·교독문은 바탕 DB 것을 쓴다(`--content`면 클라우드 것). 바탕 폴더가 없으면 빈 DB에서 콘텐츠까지 받는다.
       - 첨부는 바탕 `uploads/`에서 **내용(sha256)으로 찾아 복사**하고, 없는 것만 클라우드에서 받아 sha256을 확인한다.
       - 보고서 `<새 데이터 폴더>/rollback-report.md`가 **문제 없음**(integrity_check · 외래키 · 표마다 행 수 · 예배별 장 수 · 첨부 전부)이어야 한다.
4. [ ] Lyra를 끄고 → 지금 데이터 폴더를 옆으로 옮기고 → 새 데이터 폴더를 그 자리에 둔다(또는 `LYRA_DATA=<새 폴더>`). 새 폴더에는 `READONLY`가 없으므로
       켜면 바로 편집할 수 있다. (다른 설치판의 `READONLY`는 `bun run scripts/lyra-readonly.js off`로 지운다.)
5. [ ] MCP·자동화 되돌리기: `echo local > ~/.config/lyra/target`(주보가 설치판 `build_weekly_service`로 간다 — 같은 도구라 결과가 같다),
       Claude Code `claude mcp remove lyra -s user` → `claude mcp add lyra -s user -- bun run <저장소>/adapters/mcp.js`, Claude Desktop 커넥터 끄기.
6. [ ] `npx wrangler secret delete LYRA_MIGRATE_TOKEN`. 클라우드 리소스는 바로 지우지 말고 한두 주 읽기 전용으로 둔다.

클라우드 안에서 잘못 지운 것 하나를 되살리는 일은 되돌리기가 아니다 — 예배 스냅샷(`get_service_snapshots` → `import_service`)이나 DO의
시점 복구(PITR, 30일)를 쓴다.

## 7. 시험(이 체크리스트가 실제로 도는지)

| 시험 | 무엇을 |
|---|---|
| `bun run test` | `tests/coexist.test.js`(읽기 전용 표시 · `lyra-readonly.js` · whoami 이유 · 이번 주 고르기 · 가짜 클라우드로 받기·바꾸기·발표 중 보호·거절), `cloud/test/cutover.test.js`(sync 차이·지우기·두 번째 0행·쓰기 가능 거절·예산 · prune 울타리 · rollback 바탕/빈 DB·바뀐 바이트) |
| `bun run cloud/test/e2e-cutover.js` | `wrangler dev`를 읽기 전용 → 쓰기 가능으로 두 번 띄워 이 문서 4·5·6절을 합성 데이터로 처음부터 끝까지(18개) |
| 스테이징 | `rollback.js`를 배포 환경에서(Access 서비스 토큰) — 되돌린 폴더로 설치판 서버를 띄워 예배·첨부 대조 |
