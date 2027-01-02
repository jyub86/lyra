# 클라우드로 옮기는 날 — 체크리스트 · 되돌리기

설계 `lyra-cloud-design.md` 7장 2단계("클라우드 편집 + 공존")와 10장(위험). 이 문서대로 하면 **원본이 하루 만에 설치판 → 클라우드로** 바뀌고,
문제가 생기면 같은 날 안에 설치판으로 돌아올 수 있다. 원칙은 하나다: **원본(편집하는 곳)은 언제나 하나** — 양방향 동기화는 없다.

```
옮기기 전                     옮기는 날                                   옮긴 뒤
설치판 = 원본(편집)    →  ① 설치판 백업 · 읽기 전용             →   클라우드 = 원본(편집 · 원격 MCP · 주보 자동화 · 보기 링크)
클라우드 = 미리보기(읽기)    ② migrate.js sync → verify(일치)          설치판 = 읽기 전용 + "☁ 이번 주 예배 받기"(비상 발표) + 내보내기
                            ③ 클라우드 쓰기 열기 · MCP 설정 바꾸기
```

`<lyra 주소>`는 교회 도메인의 Lyra 주소(예: `https://lyra.example.org`), `<lyra 호스트>`는 그 호스트 이름(`lyra.example.org`)이다.
이 문서에는 실제 주소·이메일·토큰·계정 ID를 적지 않는다.

**오너 결정(2026-12-04)** — 이 문서의 기준:
- **클라우드에는 내보내기가 없다.** PDF·이미지·`.lyra` 내보내기는 설치판에서만 한다(편집기·라우트·MCP에서 모두 뺐고 Browser Run 바인딩도 없다).
  `.lyra`·예전 JSON **가져오기도 없다**(2026-12-05 — 편집기 메뉴·`/api/import-service`). 방송실 PC 같은 설치판은 USB로 옮긴 `.lyra`를 그대로 받는다.
  보여 줄 때는 **공개 보기 링크**(8절). 비상용 "☁ 클라우드에서 이번 주 예배 받기"와 되돌리기(6절)는 그대로다.
- **Workers 무료(Free) 플랜 유지.** 클라우드 경로의 어떤 요청도 Worker CPU 10ms를 넘지 않게 만든다(2절 실측).
- **편집자 로그인 = 이메일 일회용 코드(OTP).** OTP는 **이미 계정 전체에 켜 두었다**(2026-12-04) — 운영 Access 앱은 바꾸지 않았다.
  옮기는 날에는 운영 정책에 **멤버 이메일만 더하면** 된다(3절).
- **편집과 「발표 준비」(오프라인 캐시, 3단계)는 편집자 이상만.** 보기 링크 만들기·취소도 편집자 이상.

---

## 1. 날짜를 고르기 전에 오너가 정할 것

| # | 결정 | 자료 · 권장 |
|---|---|---|
| 1 | **옮기는 주일** | 주일 예배를 마친 **월요일**을 권장한다 — 다음 토요일(주보 자동 생성)까지 한 주 동안 고칠 시간이 있다. 첫 2주는 설치판을 비상 발표용으로 켜 둔다(완료 기준 = 2주 연속 클라우드 편집 + 실제 예배). |
| 2 | ~~무료/유료~~ | **결정됨: 무료(Free).** 하루 한도를 다 쓰면 **09:00 KST까지** 편집·MCP·발표 API가 멈춘다는 점은 남는다(일요일 아침이면 예배 직전) — 비상 발표는 설치판 "이번 주 예배 받기"(5절), 3단계 오프라인 캐시가 이 위험을 없앤다. 보기 링크는 하루 상한이 있어 한도를 혼자 다 쓰지 못한다(8절). |
| 3 | **멤버 이메일과 역할** | 관리자 · 편집자 · (검토자). Access 정책과 DO `members` 표 **두 곳에 같은 목록**을 넣는다(미디어는 Access만 본다). 오너가 목록과 날짜를 준다. 옮긴 뒤 더하고 빼는 일은 편집기 **👥 멤버 관리**(9절). |
| 4 | ~~로그인 방법~~ | **결정됨: 이메일 OTP**(계정 전체에 켜져 있다). 무료 50명. |
| 5 | **방송실 PC에 토큰을 줄지** | "☁ 이번 주 예배 받기"는 검토자(읽기) 서비스 토큰이 필요하다. 윈도우는 키체인이 없어 `cloud.json`에 값이 평문으로 남는다(읽기 전용 토큰이라 새어도 쓰기는 못 한다). 주지 않으면 브라우저로만 발표한다. |
| 6 | **내려받기 링크 Bypass 앱** | `get_download_link`(원격 MCP, 이제 **미디어 파일 하나만** — 예배 패키지는 없다)의 링크를 토큰 없는 `curl`로 받으려면 `/api/download`·`/api/upload-relay` 경로에 Access **Bypass** 앱이 필요하다. 없어도 편집기·`lyra-remote.js`는 된다. |
| 7 | **보기 링크 Bypass 앱**(필수 — 보기 링크를 쓰려면) | `<lyra 호스트>/v/*` 경로 하나만 Access를 건너뛰게 한다(3절 명령). 만들지 않으면 보기 링크가 Access 로그인으로 막힐 뿐 아무것도 새지 않는다. |
| 8 | **검토자 역할을 남길지**(열린 질문) | 사람이 "보기만" 하는 일은 보기 링크가 대신한다. 검토자 역할은 지금 방송실 PC 토큰(#5)과 원격 MCP 읽기 전용 연결이 쓰므로 **지우지 않았다**. 사람 검토자를 멤버로 계속 둘지 정한다. |
| 9 | (선택) **WAF 속도 제한 규칙** | 무료 플랜에 규칙 1개가 있다. `/v/` 경로를 IP당 예: 10초에 50회로 막으면 Worker까지 오지 않아 요청 수에도 안 잡힌다(8절). 앱 안 상한만으로도 하루 한도는 지킨다. |

## 2. 무료 플랜 자료(스테이징 실측 — 무료 플랜 · 합성 데이터 · `wrangler tail`의 `cpuTime`)

| 무엇 | 측정 | 무료 플랜 문서 한도 |
|---|---|---|
| `/uploads` 첨부 내려주기(Worker) | CPU 0~2ms | 10ms — 여유 |
| 보기 링크 화면 `/v/<토큰>`(Worker, 정적 껍데기) | CPU 0~1ms | 10ms — 여유 |
| 보기 링크 `/v/<토큰>/data`(Worker → DO) | Worker 1~3ms · DO 0~3ms | 10ms — 여유 |
| 보기 링크 미디어 `/v/<토큰>/m/<sha256>.<ext>`(Worker → DO 허용 확인 → R2) | Worker 1~6ms · DO 0ms | 10ms — 여유 |
| 편집기·MCP 도구 호출(만들기·고치기·목록 등) | Worker 1~3ms · DO 0~4ms | 10ms — 여유 |
| 첫 배포 media 스캔(DO 알람, **100개씩 묶음**) | 592개 = 알람 6번 · 알람당 DO CPU **3~6ms**(예전 CRC32 계산 묶음은 64~190ms) | 10ms 안 |
| 새 DO의 첫 요청(스키마 만들기 · 한 번만) | DO CPU 19ms | (한 번 — 운영 DO는 이미 만들어져 있다) |
| `build_weekly_service` 실제(43장) | DO CPU 9~11ms | 주 1회 · 끊기지 않았다(`ok`) |
| 되돌리기(rollback.js, 591개·214.6MB) | 바탕 폴더 없이 29초 · 바탕 폴더 있으면 1.5초 | (읽기만) |
| 옮기는 날 sync(합성 4예배) | 바뀐 행만 — 이번 시험 수십 행 | DO 행 쓰기 하루 10만 |

- 예전 표에 있던 PDF(Browser Run)·`.lyra` 내보내기(Worker CPU 41~528ms — 무료 10ms를 넘던 유일한 경로)는 **클라우드에서 없앴다**.
- 남는 위험은 하루 요청 한도(Workers 무료 10만 · 09:00 KST 초기화)다. 보기 링크는 링크마다·전체 하루 상한이 있다(8절).
  첫 2주는 대시보드(Workers·DO 분석)를 매일 본다.

## 3. 1주 전 준비(배포판은 아직 읽기 전용)

- [ ] **코드 최신으로 배포**(쓰기는 아직 닫힘): `cd cloud && bun run deploy:config <lyra 주소>` → `npx wrangler deploy --config .wrangler.deploy.jsonc`.
      예전 배포에 Browser Run 바인딩이 있었다면 이 배포로 빠진다. 내보내기용 서비스 토큰을 만들어 두었다면 편집기 Access 정책에서 빼고 지운다
      (`LYRA_EXPORT_CLIENT_ID`·`LYRA_EXPORT_CLIENT_SECRET` 비밀값도 `npx wrangler secret delete`).
- [ ] **비밀값**(키체인에서 `wrangler secret put`으로만 — 화면에 찍지 않는다): `LYRA_UPLOAD_SECRET`(올리기·내려받기 서명).
- [ ] **Access 정책 — 멤버 이메일 더하기**(OTP는 이미 계정 전체에 켜져 있다 · 로그인 화면에 "Send login code"가 보이면 된다):
      편집기 앱과 `/mcp` 앱이 **같이 쓰는 멤버(이메일) 재사용 정책**에 멤버 이메일을 더한다. `update`는 include 목록을 **통째로 바꾸므로**
      지금 있는 오너 이메일까지 함께 적는다.
      ```sh
      cf zero-trust access policies list                       # 멤버(이메일) 정책의 id
      cf zero-trust access policies get <정책 id>               # 지금 include 확인
      cf zero-trust access policies update <정책 id> --body '{"name":"<그대로>","decision":"allow",
        "include":[{"email":{"email":"owner@example.org"}},{"email":{"email":"team@example.org"}}]}'
      ```
      `/mcp` 앱 = 멤버 + 주보 봇 서비스 토큰(Service Auth). 방송실 PC 토큰(1절 #5)은 편집기 앱에.
- [ ] **보기 링크 Bypass 앱**(1절 #7): `<lyra 호스트>/v/*` **한 경로만** 로그인 없이 연다. 나머지 경로는 기존 앱이 그대로 막는다(더 긴 경로가 이긴다).
      ```sh
      cf zero-trust access applications create --dry-run --body '{"name":"Lyra 보기 링크(공개)","type":"self_hosted",
        "domain":"<lyra 호스트>/v/*","destinations":[{"type":"public","uri":"<lyra 호스트>/v/*"}],
        "app_launcher_visible":false,"session_duration":"24h",
        "policies":[{"name":"보기 링크 — 로그인 없음(Bypass)","decision":"bypass","include":[{"everyone":{}}]}]}'
      # 미리 보기가 맞으면 --dry-run을 빼고 다시
      ```
      **확인**(브라우저 쿠키·토큰 없이 `curl -s -o /dev/null -w '%{http_code}\n'`): `/v/<아무 토큰 43자>` = 200(껍데기) · `/v/<토큰>/data` = 404·410(DO 판단) ·
      `/` · `/editor/` · `/presenter/` · `/mcp` · `/ws` · `/api/tools/whoami` · `/uploads/<sha>.png` · `/_migrate/status` · `/v`(슬래시 없음) · `/vx` ·
      `/v/../api/tools` · `/v/%2e%2e/api/tools` = **302(Access 로그인)**. 스테이징에서 이 표 그대로 확인했다(8절).
- [ ] **DO 멤버 등록**: 이전 도구 토큰을 잠깐 다시 넣고(`wrangler secret put LYRA_MIGRATE_TOKEN`) 멤버 파일을 싣는다.
      ```json
      { "members": [ { "email": "owner@example.org", "role": "admin" }, { "email": "team@example.org", "role": "editor" } ],
        "service_principals": [
          { "client_id": "<id>.access", "name": "bot:weekly-bulletin", "role": "automation", "expires_on": "YYYY-MM-DD" },
          { "client_id": "<id>.access", "name": "broadcast-pc", "role": "reviewer", "expires_on": "YYYY-MM-DD" } ] }
      ```
      `bun run cloud/migrate/migrate.js members --url <lyra 주소> --state <작업 폴더> --file <멤버 파일>` — 멤버 파일은 저장소 밖에 둔다.
      (처음 한 번과 서비스 토큰용. 옮긴 뒤 사람을 더하고 빼는 일은 9절 화면으로 한다 — 이 경로로 바뀐 사람도 멤버 기록에 `import`로 남는다.)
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
- [ ] 팀에 공지: 옮기는 날·새 주소·로그인 방법(이메일로 받은 6자리 코드)·그날 편집 멈춤 시간·**내보내기는 설치판에서**.

## 4. 옮기는 날

시작 전: 편집기 탭을 모두 닫게 한다(설치판·클라우드 둘 다). 주보 cron이 돌지 않는 시간에 한다.

1. [ ] **설치판 백업**: Lyra를 끄고 데이터 폴더를 통째로 복사한다(예: `Lyra-data-YYYY-MM-DD`). 이후 명령은 **이 사본**을 읽는다.
2. [ ] **설치판 읽기 전용**: `bun run scripts/lyra-readonly.js on --cloud-url <lyra 주소>`
       (배포판·윈도우: 데이터 폴더에 `READONLY`라는 빈 파일을 만들어도 된다). Lyra를 다시 켜면 시작 창에 `👀 읽기 전용`이 찍히고,
       편집기는 "편집은 클라우드에서" 배너를 띄운다. 같은 데이터 폴더를 쓰는 **stdio MCP·CLI도 함께 읽기 전용**이다.
       내보내기(PDF·이미지·`.lyra`)는 읽기라 읽기 전용 설치판에서도 된다 — 클라우드 예배를 내보내려면 "이번 주 예배 받기"로 받은 사본에서 한다.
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
6. [ ] **확인**(10분): 편집기 로그인(이메일 코드) → 이번 주 예배 → 한 장 고치기 → 다른 기기에서 새로 고침 없이 보이는지 → ▶ 발표.
       이미지·영상 올리기 한 번(H.264 MP4). ⚙예배 → **🔗 보기 링크** → 만들기 → 로그인하지 않은 휴대폰 브라우저(사생활 보호 창)로 열어
       전체 장 목록 → 장을 눌러 한 장씩 넘겨 보기(숨긴 장이 "숨김"으로 보이는지 · "숨긴 장"을 끄면 빠지는지) → 취소 → 같은 주소가 "취소된 링크"로 바뀌는지. 편집기 메뉴에 PDF·이미지·`.lyra` 내보내기와 📥 가져오기가 **없는지**.
7. [ ] **MCP 설정 바꾸기**(오너의 맥):
       - Claude Code: 예전 stdio 항목을 지우고 원격을 등록한다 — `claude mcp remove lyra -s user` → `claude mcp add --transport http lyra <lyra 주소>/mcp -s user`
         → 대화에서 `/mcp`로 로그인(Access). 확인: `whoami` 도구가 내 이메일과 역할을 돌려준다.
       - Claude Desktop / claude.ai: 설정 → 커넥터 → 사용자 지정 커넥터에 `<lyra 주소>/mcp`(1단계에서 연결해 둔 미리보기 커넥터를 그대로 쓰면 쓰기 도구가 자동으로 보인다).
         `claude_desktop_config.json`에 남은 stdio `lyra` 항목은 지운다(읽기 전용이라 해롭지는 않지만 헷갈린다).
       - 주보 자동화: `echo cloud > ~/.config/lyra/target` → `bun run scripts/lyra-remote.js check --expect-role automation`이 종료코드 0.
8. [ ] **이전 도구 토큰 지우기**: `npx wrangler secret delete LYRA_MIGRATE_TOKEN`(되돌릴 때 다시 넣는다).
9. [ ] 팀에 공지: "오늘부터 편집은 `<lyra 주소>`에서(이메일 코드로 로그인). 설치판은 발표 비상용·내보내기용. 보여 줄 때는 보기 링크."

## 5. 옮긴 뒤 매주

- **토요일**: 주보 자동 생성 결과를 편집기에서 확인한다(첫 2주는 반드시 — 완료 기준). cron이 `whoami`에서 실패하면 Claude를 부르지 않고 알림만 띄운다.
- **보기 링크**(편집자): 미리 보여 줄 사람이 있으면 ⚙예배 → 🔗 보기 링크 → 만들기 → 주소를 전한다(만든 직후 한 번만 보인다 — 다시 보려면 새로 만든다).
  기본 만료 = 예배일 + 14일, 목록에서 바꾸거나 바로 취소할 수 있다. 원격 MCP로도 된다(`create_view_link` — 편집자 이상).
  숨긴 장은 기본으로 **"숨김" 표시와 함께 보인다**(팀 안에서 검토할 때). 교회 밖 사람에게 보낼 링크는 만들 때 **"숨긴 장 포함"을 끈다**(목록에서도 바꿀 수 있다).
- **주일 아침**(방송실): 브라우저로 클라우드 발표가 기본. 와이파이가 걱정되면 설치판 ⚙예배 → **☁ 클라우드에서 이번 주 예배 받기**
  (오늘 이후 가장 가까운 날의 예배를 모두 받는다 · 첨부는 sha256 확인 · 같은 예배를 다시 받으면 예전 사본을 바꾼다 — 발표 중인 사본은 남긴다).
  끊기면 설치판에서 그 사본으로 발표한다(키보드·클리커 — 휴대폰 리모컨은 오프라인에서 안 된다, 오너 결정).
  **여러 발표 세션**(v4.39 — 본당·교육관 등을 동시에): 방송실 PC는 **바꿀 것이 없다** — 예전 주소 `/presenter/`가 기본 세션을 따라간다.
  다른 장소는 편집기 ▶ 발표 → ＋ 새 세션(이름)으로 연 창을 쓴다(그 창 주소에 `?s=`가 붙는다 — 그 장소 PC는 그 주소를 즐겨찾기).
  리모컨·편집기는 ▶ 발표 창에서 고른 세션만 넘긴다(기기에 기억). 발표 화면이 없는 세션은 12시간 뒤 저절로 끝난다.
- 하루 한도(09:00 KST 초기화)를 대시보드에서 본다(무료 플랜).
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
       - **보기 링크는 옮기지 않는다**(클라우드 DO에만 있는 `view_links` 표 — 설치판에는 공개 링크가 없다). 클라우드를 접으면 링크도 함께 멈춘다.
4. [ ] Lyra를 끄고 → 지금 데이터 폴더를 옆으로 옮기고 → 새 데이터 폴더를 그 자리에 둔다(또는 `LYRA_DATA=<새 폴더>`). 새 폴더에는 `READONLY`가 없으므로
       켜면 바로 편집할 수 있다. (다른 설치판의 `READONLY`는 `bun run scripts/lyra-readonly.js off`로 지운다.)
5. [ ] MCP·자동화 되돌리기: `echo local > ~/.config/lyra/target`(2027 순서는 클라우드에만 만든다 — cron이 실패를 알리고 아무것도 만들지 않는다.
       설치판에서 예배를 만들려면 스크립트도 예전으로: `docs/weekly-bulletin-2027.md` "되돌리기"),
       Claude Code `claude mcp remove lyra -s user` → `claude mcp add lyra -s user -- bun run <저장소>/adapters/mcp.js`, Claude Desktop 커넥터 끄기.
6. [ ] `npx wrangler secret delete LYRA_MIGRATE_TOKEN`. 클라우드 리소스는 바로 지우지 말고 한두 주 읽기 전용으로 둔다.
       공개를 바로 닫으려면 보기 링크 Bypass 앱만 지운다(`/v/`가 다시 Access 로그인으로 막힌다).
7. [ ] **서비스 워커 끄기**(v4.46 이상이었다면): 클라우드를 접거나 Worker를 v4.46 이전으로 되돌릴 때는 끄기용 sw.js를 낸다 — 6-2절.
       안 하면 편집기를 열었던 브라우저마다 옛 서비스 워커가 남는다.

클라우드 안에서 잘못 지운 것 하나를 되살리는 일은 되돌리기가 아니다 — 예배 스냅샷(`get_service_snapshots` → `import_service`)이나 DO의
시점 복구(PITR, 30일)를 쓴다.

### 6-1. Worker만 예전 버전으로 되돌릴 때(`wrangler rollback`) — 바꾼 기록(v4.45)이 남기는 것

> **v4.46(앱으로 설치) 이전으로 되돌릴 때는 끄기용 sw.js도 같이 낸다** — 6-2절 2번. 안 그러면 브라우저마다 옛 서비스 워커가 남는다.

v4.45는 교회 DO에 표 둘(`edit_log` · `slide_versions`)과 `slides`의 트리거 둘(`slide_versions_on_update` · `slide_versions_on_delete`)을 만든다.
Worker를 그 전 버전으로 되돌려도 **표와 트리거는 DO에 남는다**(예전 코드는 지우지 않고, 예전 코드에는 지울 길도 없다).

`slide_versions`에는 지울 때 바로 앞·뒤 장 id(`prev_id` · `next_id` — 되살리기가 원래 이웃 옆으로 돌아가게)가 있다. 이 열이 없던 첫 판(PR #33 a88150a — 스테이징에만 올라갔다)에서
올라오면 `migrateEditLog`가 열을 `ALTER TABLE … ADD COLUMN`으로 더하고(비파괴) 지우기 트리거를 같은 이름의 새 것으로 바꾼다. 그 전 버전으로 되돌려도 예전 코드의
`CREATE TRIGGER IF NOT EXISTS`는 이미 있는 새 트리거를 그대로 둔다(열도 남는다) → 지운 장마다 앞·뒤 id까지 계속 남는다. 이 열 없이 남은 예전 판은 되살릴 때 예전 번호로 간다.

- **깨지지 않는다**: 트리거는 `INSERT OR REPLACE`로 한 줄 복사할 뿐이다 — 같은 (장, rev)가 다시 와도 충돌로 쓰기를 막지 않고, 예배째 지우기(cascade)는 건너뛴다.
  예전 코드의 모든 쓰기 길(고치기 · 숨기기 · 지우기 · 되살리기 · 순서 · 가져오기 · 예배 지우기)이 그대로 된다 — `cloud/test/history.test.js` "예전 Worker로 되돌려도"가 지킨다.
- **느려지지 않는다**: 내용이 바뀐 장마다 행 쓰기 +1(같은 문 안, CPU 밖으로 보이지 않는 수준 — 스테이징에서 쓰기 요청 DO CPU 0~3ms). `edit_log`에는 아무것도 안 쓴다(그건 새 코드의 `ctx.audit`).
- **정리는 멈춘다**: 90일 정리는 새 코드가 한다 → 되돌린 동안 `slide_versions`가 쌓이기만 한다. 크기 = 바뀐 장 한 번에 그 장의 예전 행 하나(요소 JSON — 가사·안내 장 0.3~0.6KB,
  성경·찬송 본문 장 1~3KB). 한 주에 고친 장이 500번이면 약 0.5~1.5MB · 행 쓰기 500(하루 한도 10만의 0.1%). 여러 달 되돌린 채 두어도 DO 한도(무료 5GB)에 비하면 작다.
- **지워야 하나**: 몇 주 안이면 둘 필요 없다 — 다시 v4.45 이상을 배포하면 그날 첫 쓰기에서 90일 지난 판을 지운다. 기록 기능을 아예 접기로 하면 그때 새 코드에서
  `DROP TRIGGER slide_versions_on_update; DROP TRIGGER slide_versions_on_delete; DROP TABLE slide_versions; DROP TABLE edit_log;`를 한 번 돌리는 손보기를 따로 만든다
  (예전 Worker에는 SQL을 돌릴 입구가 없다 — 되돌린 상태에서는 못 지운다).
- **`rollback.js`(클라우드 → 설치판)와는 상관없다**: 덤프 표 목록이 명시라 두 표를 옮기지 않고, 설치판 DB는 `core/db/schema.sql`로 새로 만들어 트리거가 없다.
- 자동 스냅샷(`auto-…`)은 `service_snapshots`에 남는다 — 예전 코드의 `takeSnapshot`은 칸을 나누지 않아 예배마다 **합쳐서** 30개로 자른다
  (되돌린 동안 주보 Base 스냅샷이 뜰 때 오래된 자동 스냅샷부터가 아니라 오래된 것부터 빠진다 — 자동은 최대 14개라 Base 30개 중 최근 16개 이상은 남는다).
  또 예전 코드의 `get_service_snapshots`는 역할을 가리지 않아(읽기) **되돌린 동안은 검토자·자동화 봇도 자동 스냅샷을 읽는다** — v4.45는 자동 스냅샷을 편집자·관리자에게만,
  봇에게는 Base 등 그 밖의 것만 준다(검토자는 이 도구를 못 부른다).

### 6-2. 서비스 워커(앱으로 설치 · v4.46) 끄기 — 문제가 생겼을 때 · v4.46 이전으로 되돌릴 때

v4.46부터 편집기를 연 브라우저(설치한 앱 포함)에 서비스 워커(`/sw.js`, 범위 `/`)가 등록된다. 이 워커는 새 버전을 **기다린다**(skipWaiting 없음) —
고친 sw.js를 올려도 그 브라우저의 Lyra 창(며칠 열어 둔 발표 창 포함)을 모두 닫을 때까지 옛 워커가 남는다. 또 Worker를 v4.46 이전으로 되돌리면
`/sw.js`가 404가 되는데 브라우저는 이미 있는 등록을 **지우지 않는다**(네트워크 먼저라 해롭진 않지만 아무도 모르는 채 계속 가로챈다).
그래서 끌 때는 **끄기용 sw.js**를 낸다 — `cloud/pwa/sw-killswitch.js`(저장소에만 있고 평소엔 서빙하지 않는다):
설치되면 바로 활성(`skipWaiting`) → `lyra-shell-*` 캐시 삭제 → `registration.unregister()`. **열린 창을 새로 고치거나 옮기지 않는다**(navigate·reload·claim 없음) —
발표 중인 창은 그대로 돌고, 다음에 열 때부터 서비스 워커가 없다. fetch 처리기가 없어 그 사이 요청도 그냥 네트워크로 간다.

1. [ ] **서비스 워커만 끄기**(앱은 그대로 v4.46 이상): 빌드 뒤 끄기용으로 덮어쓰고 배포한다.
       ```sh
       cd cloud && bun run scripts/build-assets.js && cp pwa/sw-killswitch.js public/sw.js && npx wrangler deploy --message "서비스 워커 끄기"
       ```
       `_headers`의 `/sw.js` no-cache와 편집기의 `updateViaCache: "none"` 덕분에 브라우저는 다음 확인(편집기를 열 때 · 열어 둔 편집기는 한 시간 안)에 끄기용을 받는다.
       다시 켜려면 평소처럼 빌드해서 배포한다(그때 편집기가 다시 등록한다).
2. [ ] **Worker를 v4.46 이전으로 되돌릴 때**(`wrangler rollback` · 6-1절): 예전 버전에는 `/sw.js`가 없으므로 되돌린 뒤 **끄기용 sw.js를 같이 둔다** —
       예전 커밋으로 `public/`을 빌드하고 `cp <이 저장소>/cloud/pwa/sw-killswitch.js public/sw.js`(+ `_headers`에 `/sw.js` · `Cache-Control: no-cache`) 뒤 `wrangler deploy`
       (`rollback`은 예전 자산을 그대로 올리므로 끄기용 파일을 넣을 수 없다 — 예전 커밋에서 다시 배포한다). 이 파일은 예전 편집기와 아무 관계가 없어 같이 둬도 안전하다.
3. [ ] 확인: 크롬 `chrome://serviceworker-internals`(또는 개발자 도구 → Application → Service workers)에서 Lyra 등록이 사라지고, Cache Storage에 `lyra-shell-*`가 없다.
       열려 있던 발표 창은 그대로(새로 고침 없음).

## 7. 시험(이 체크리스트가 실제로 도는지)

| 시험 | 무엇을 |
|---|---|
| `bun run test` | `tests/coexist.test.js`(읽기 전용 표시 · `lyra-readonly.js` · whoami 이유 · 이번 주 고르기 · 가짜 클라우드로 받기·바꾸기·발표 중 보호·거절), `cloud/test/cutover.test.js`(sync 차이·지우기·두 번째 0행·쓰기 가능 거절·예산 · prune 울타리 · rollback 바탕/빈 DB·바뀐 바이트), `cloud/test/view.test.js`(토큰·만료·내용·숨긴 장 포함/빼기·예전 링크 = 빼기·대표 프레임·미디어 허용·취소·하루 상한·역할), `cloud/test/upload.test.js`(스캔 묶음·이어 하기) |
| `bun run cloud/test/e2e-cutover.js` | `wrangler dev`를 읽기 전용 → 쓰기 가능으로 두 번 띄워 이 문서 4·5·6절을 합성 데이터로 처음부터 끝까지(18개) |
| `bun run cloud/test/e2e-view.js` | `wrangler dev`(포트 8789)에서 보기 링크 처음부터 끝까지(97개) — 로그인 없이 열기 · 숨긴 장 포함/빼기 · 미디어·대표 프레임 허용 목록 · 휴대폰·아이패드·PC 목록·한 장씩 보기(화면 사진) · 170장 요청 수 · 취소·만료·하루 상한·역할·헤더 |
| `bun run cloud/test/e2e-editor.js` | 헤드리스 크롬으로 실제 편집기 — 내보내기 메뉴 없음 · 보기 링크 만들기(기본 만료) · 새 브라우저로 목록 · 한 장씩 키·탭 넘기기 · "숨긴 장" 끄기 · 취소 · 검토자에게 버튼 없음(18개 — 다른 작업이 8787을 쓰면 `E2E_PORT`·`E2E_CDP_PORT`) |
| 스테이징 | `rollback.js`를 배포 환경에서(Access 서비스 토큰) · 보기 링크 증명(8절) |

## 8. 공개 보기 링크

링크를 가진 사람은 **로그인 없이** 한 예배의 발표 화면을 **보기만** 한다(카톡으로 미리 보여 주기 — 예전 "리뷰용 PDF"의 자리).

- 주소: `<lyra 주소>/v/<토큰>` — 토큰은 32바이트 난수(43자). DO에는 **sha256만** 저장한다(`view_links`: service_id · created_by · created_at ·
  expires_at · revoked_at · 끝 4자 힌트). 토큰 원문은 만든 결과에서 한 번만 보인다.
- 보이는 것: 그 예배의 장(배경·요소·전환)과 제목·날짜·테마. 이메일·rev·updated_by는 없다.
  **숨긴 장은 링크마다 정한다**(`include_hidden`): 새 링크 기본 = **포함**(화면에 "숨김" 표시 + 흐린 틀 · 한 장씩 보기에서는 "숨긴 장 · 발표에서 건너뜀"),
  밖에 보낼 링크는 끈다(편집기 "숨긴 장 포함" 칸 · 목록 행 · `update_view_link`). **이 기능 전에 만든 링크는 빼기(0)로 남는다** — 만든 사람이 "숨긴 장은 빠진다"는
  안내를 보고 보냈기 때문이다. 미디어는 `/v/<토큰>/m/<sha256>.<ext>` — **그 링크가 보여 주는 장이 쓰는 파일만**(다른 예배의 파일·빼기 링크에서 숨긴 장의 파일은 404),
  영상 대표 프레임은 `/v/<토큰>/p/<영상 sha256>.jpg`(같은 규칙 — 대표 프레임이 있는 영상만). `/uploads`는 여전히 Access 뒤.
- 화면: 편집·발표와 **같은 렌더러**. 기본 = **전체 장 목록**(16:9 · 장 번호 · 순서 제목 · 휴대폰 1열 / 아이패드 2열 / PC 3열 이상 · ⊞ 작게 보기) —
  가까운 장만 그리고 멀어진 장은 지운다(170장도 처음 열 때 그림 17개쯤), **목록에서는 영상을 틀지 않고 대표 프레임**을 보인다. 바로 가기(순서 제목·장 번호).
  장을 누르면(또는 Enter) **한 장씩 크게**: 키보드(←→·↑↓·Space·Enter·PageUp/Down·Home/End · Esc = 목록 · F = 전체 화면)·탭(오른쪽 2/3 = 다음 · 왼쪽 1/3 = 이전)·
  옆으로 밀기 · 아래로 밀기 = 목록 · 영상은 여기서 재생 · 주소 `#p=N`(휴대폰 뒤로 가기 = 목록) · 닫으면 보던 자리(넘겼으면 마지막 본 장)로. 편집기 UI·쓰기·발표 조작 경로가 없다.
  `noindex`(헤더 + meta) · `no-referrer` · CSP(`default-src 'self'` — Cloudflare 분석 비콘도 막는다: 주소에 토큰이 있어서) · `X-Frame-Options: DENY` · 캐시 안 함.
  지금은 각자 넘겨 본다. 발표를 따라가기(live-follow)는 나중에 붙일 자리만 있다(뷰어는 `/data`를 다시 읽는 구조).
- 만료: 기본 = **예배일 + 14일**(KST 그날 끝, 예배일이 지났으면 오늘 + 14일, 최대 1년). 편집자가 목록에서 날짜(또는 시각)를 바꾼다.
  **취소는 즉시** — 다음 요청부터 410(Worker 격리 공간의 캐시도 함께 막는다).
- 누가: 만들기·목록·만료 바꾸기·취소 = **편집자 이상**(도구 `min_role: "editor"` — 자동화 봇·검토자는 목록에도 없다). 원격 MCP도 같은 도구.
  관리자는 원격 MCP 상한(편집자)이 씌워져도 편집자라 쓸 수 있다.
- 무료 플랜 보호: ① 링크마다 분당 1,200회(Cloudflare `ratelimits` 바인딩, 위치별 근사 — 넘으면 429 + `retry-after: 60`)
  ② 링크마다 하루 `LYRA_VIEW_DAILY_LIMIT`(기본 10,000) ③ 모든 링크 합계 하루 `LYRA_VIEW_DAILY_TOTAL`(기본 30,000) — "하루" = UTC(09:00 KST 초기화).
  ②③은 DO까지 가는 요청(`/data`·미디어)을 센다 — 화면 껍데기와 이미 막힌 요청은 DO에 묻지 않지만(한도에 걸린 링크는 Worker가 잠시 기억한다)
  Worker 요청으로는 잡힌다. 그래서 하루 10만 중 보기 링크가 DO까지 보내는 것은 최대 3만이고, 같은 주소를 기계적으로 두드리는 경우는 ①이 분 단위로 끊는다.
  (선택) WAF 속도 제한 규칙(무료 1개)을 `/v/`에 걸면 Worker 앞에서 막혀 Worker 요청 수에도 안 잡힌다.
- 보기 링크는 클라우드 전용이다 — 설치판·되돌리기에는 없다(6절).

스테이징 증명(배포 환경 · 무료 플랜 · 합성 데이터, 2026-12-04):

| 항목 | 결과 |
|---|---|
| 경로 표(쿠키·토큰 없는 curl) | `/v/<토큰>`·`/v/<토큰>/data`·`/v/<토큰>/m/…`·`/v/_/…`(화면 파일)만 열림. `/`·`/editor/`·`/presenter/`·`/mcp`·`/ws`·`/api/tools/*`·`/uploads/*`·`/_migrate/status`·`/shared/*`·`/themes/*`·`/v`·`/vx`·`/v-x/`·`/v/../api/tools`·`/v/%2e%2e/api/tools` = 302(Access 로그인). 인코딩한 경로 우회 = 404/302(새는 것 없음) |
| 새 브라우저(새 프로필, 휴대폰·데스크톱 크기) | 로그인 없이 열림 · 글자 장·이미지 장(합성 PNG) 정상 |
| 내용 | 보이는 장 3/3(숨긴 장 빠짐) · 이메일·rev 없음 · 미디어 sha256 일치 · 숨긴 장·다른 예배 미디어 404 |
| 역할 | 편집자 만들기 200(기본 만료 = 예배일 + 14일) · 검토자·자동화 FORBIDDEN |
| 취소 · 만료 | 취소 → **108ms** 뒤 410 REVOKED · 만료 45초 링크 → 410 EXPIRED |
| 분당 상한(로컬 wrangler dev, 한도 5로 바꾼 임시 설정) | 같은 링크 6번째부터 429 `RATE_LIMITED` · 다른 링크는 200 |
| 이메일 OTP(스테이징 앱) | 로그인 화면에 이메일 입력("Send login code") · 코드 입력 화면까지 · 틀린 코드 → 다시 로그인(`unauthorized`), 쿠키 없음 |

목록 화면·숨긴 장 스테이징 증명(2026-12-05, 합성 데이터 — 8장 예배 · 다른 예배 · 170장 예배):

| 항목 | 결과 |
|---|---|
| 경로 표 | 위 표 그대로 302(`/`·`/editor/`·`/mcp`·`/ws`·`/api/tools/*`·`/uploads/*`·`/uploads/posters/*`·`/_migrate/status`·`/v`·`/vx`·`/v-x/`·`/v/../api/tools`·`/v/%2e%2e/api/tools`) · `/v/<t>`·`/data`·`/m/…`·`/p/<영상 sha>.jpg`·`/v/_/…` 200 · 빼기 링크의 숨긴 장 그림·다른 예배 그림·다른 예배 대표 프레임·대표 프레임 없는 파일·`/p/<sha>.png`·`/m/posters/…`·`/p/..%2F…` 404 (35/35) |
| 내용 | 포함 링크 8장(숨김 1 · `hidden: true`) · 빼기 링크 7장 · 이메일·rev·updated_by·created_by 없음 |
| 새 브라우저(휴대폰 390 · 아이패드 820 · PC 1440) | 목록 1/2/3열 · 숨김 표시 · 순서 제목 2 · 목록에 `<video>` 0 · 가로 넘침 없음 · 숨긴 장을 누르면 4/8 + "숨긴 장" 표시 + 영상 재생 · 요청은 `/v/…`뿐(Cloudflare 분석 비콘은 CSP가 막는다 — 응답 0) · 오류 0 (13/13) |
| 170장 목록 | 처음 = 화면 1 + data 1 + 그림 17 + 대표 프레임 1(준비 0.5~0.9초) · 끝까지 = Worker 156 · DO 155 · 그려 둔 장 30/170 · 다시 올라가도 새 요청 0 |
| CPU(`wrangler tail`, 4초 간격 하나씩 + 브라우저) | 화면 Worker 0~1ms · `/data` Worker 0~2ms / DO 0~4ms(170장 캐시 없을 때 4ms · 48.6KB, 압축 9.6KB) · 그림 Worker 0~4ms · 대표 프레임 1~2ms · 영상 0~2ms / DO 0ms — 무료 10ms 안 |
| 취소 | 4개 취소 후 data·그림·대표 프레임 410 · 화면 껍데기 200 |

## 9. 멤버 더하기 · 역할 바꾸기 · 빼기(옮긴 뒤)

편집기 ⚙예배 → **👥 멤버 관리**(관리자만 보인다). 설계·규칙·토큰 권한은 `cloud/README.md` "멤버 관리".

- [ ] **더하기**: 이메일 + 역할(편집자 · 검토자 · 관리자) → **더하기**. 결과 상자가 Access에 할 일을 보여 준다(아래).
- [ ] **역할 바꾸기 · 빼기**: 줄마다 역할 선택 · **빼기**(확인창). 자기 자신과 마지막 관리자는 바꿀 수도 뺄 수도 없다(줄이 잠겨 있다). 50명이 차면 더하기를 거절한다.
- [ ] **Access 맞추기**(자동 맞추기가 꺼져 있는 동안 — 지금 운영): 화면 위쪽 상자(왼쪽 노란 줄 · ⚠️) 또는 결과 상자의 명령을 그대로 쓴다.
      ```sh
      cf zero-trust access policies get <정책 id>      # 지금 include · 이름 확인
      cf zero-trust access policies update <정책 id> --body '{"name":"<그대로>","decision":"allow","include":[ …Lyra 멤버 전체… ]}'
      ```
      `update`는 include를 통째로 바꾼다 — get 결과에 이메일이 아닌 규칙(서비스 토큰 등)이 있으면 include에 그대로 붙이고 `name`은 get에서 본 그대로.
      대시보드로는: Zero Trust → Access → Policies → 멤버(이메일) 정책 → Include의 Emails → Save. 편집기 앱과 `/mcp` 앱이 같은 정책이라 **한 번이면 된다**.
      빼고 나서 Access를 안 고치면 그 사람은 편집기·MCP에는 못 들어오지만 미디어(`/uploads`) 주소는 아직 받을 수 있다 — 빼기는 Access까지 바로 한다.
- [ ] **서비스 토큰 등록 빼기**: "서비스 토큰" 줄의 **빼기**(확인창) — 시험·임시 토큰 같은 남은 등록을 지운다. **Lyra 등록만** 지우므로 Access의 서비스 토큰은
      따로 지운다(`cf zero-trust access service-tokens list`로 남았는지 보고 `… delete <id> --force`). 주보 봇(`bot:weekly-bulletin`)은 이름을 그대로 다시 적어야 빠진다.
      배포 뒤 할 일(오너 승인 2026-12-05): 옮기는 날 남은 `check:cutover-temp`(편집자 · Access 토큰은 이미 없음)를 이걸로 지우고, 주보 봇(자동화)과 방송실 PC(검토자)만 남았는지 본다.
- [ ] **기록**: 화면 맨 아래 "변경 기록"(누가 · 언제 · 무엇을 · Access 결과). 최근 1,000줄을 둔다.
- [ ] (오너가 정하면) **Access 자동 맞추기 켜기**: API 토큰(`Account · Access: Apps and Policies · Edit`, 이 계정 하나 · 만료일 지정)을 만들고
      `wrangler secret put`으로 `CF_ACCOUNT_ID` · `CF_ACCESS_POLICY_ID` · `CF_ACCESS_SYNC_TOKEN` · `LYRA_ACCESS_KEEP`(오너 이메일) · `LYRA_ACCESS_SYNC`(`1`)을 넣는다.
      화면 위쪽 상자가 ✅ "자동 맞추기 켜짐"(왼쪽 초록 줄)으로 바뀌고 **Access와 비교** 버튼이 두 목록의 차이를 보여 준다. 토큰은 정책 하나로 좁혀지지 않는다(계정의 모든 Access 앱·정책) — 위험과 줄이는 방법은 README.
      먼저 스테이징(스테이징 Access 앱의 정책 ID)에서 더하기 · 빼기 · 확인을 한 번씩 해 본다. 끄기 = `LYRA_ACCESS_SYNC` 지우기.
      정책은 **재사용 정책**이어야 한다(앱 안에만 있는 정책은 PUT이 404 — `cf zero-trust access applications policies make-reusable <정책 id> --app-id <앱 id>`).
      토큰은 cf CLI로는 사용자 소유로만 만들어진다(계정 소유는 403). 명령과 대시보드 대안 · 만료 관리는 README "켜는 순서".

시험: `cloud/test/members.test.js`(24개, 루트 `bun run test`) · `cloud/test/e2e-members.js` 33개(스스로 wrangler dev 8790 · 수동 → 가짜 Cloudflare API로 자동 · 헤드리스 크롬).
스테이징(합성 서비스 토큰 · 2026-12-05): 서비스 토큰 빼기 — 관리자 아니면 403 · 도구로 빼기 · 다시 빼면 NOT_FOUND · 화면 확인창 → 빠짐 · 기록 · 자기 자신 잠김 · 끝난 뒤 목록이 처음과 같다 — 11/11.
스테이징(합성 데이터 · 무료 플랜): 관리자 더하기 · 역할 바꾸기 · 빼기 · 편집자 · 검토자 403과 메뉴 없음 · 원격 MCP 목록에 없음 · 마지막 관리자 보호 · 자기 자신 보호 · 기록 — 23/23.
CPU(`wrangler tail`): 멤버 도구 Worker 0~2ms · DO 0~1ms.
