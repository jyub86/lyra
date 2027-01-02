# 토요일 주보 자동화 — 2027 순서(1부 · 2부 예배 따로)

매주 토요일 09:17(KST)에 그 주 주보를 읽어 **주일 1부예배**와 **주일 2부예배**를 클라우드 Lyra에 하나씩 만든다.
주보에 없는 것(찬양 곡 · 찬양대 가사)은 자리를 비워 두고 보고 파일에 적는다. 지어내지 않고, 지난주 것을 남기지 않는다.

## 흐름

1. `scripts/weekly-bulletin-cron.sh`(launchd) — 보고를 "실행 중"으로 바꾸고, 대상이 `cloud`인지 · 서비스 토큰이 살아 있는지(whoami) 본다. 안 되면 Claude를 부르지 않고 실패를 알린다.
2. Claude(`weekly-bulletin` 스킬)는 **주보를 읽어 `spec.json`을 쓰고** `scripts/weekly-services.js build`를 돌린다. MCP는 주지 않는다 — Lyra에 쓰는 길은 그 스크립트 하나다. 최대 15분.
3. `scripts/weekly-services.js finish` — 둘 다 됐으면 아무것도 안 하고, 아니면 저장된 스펙으로 마저 만든다.

예배 하나 = 도구 `build_weekly_service(spec, part: 1|2, base_service_id)` 한 번 = 한 트랜잭션. 그 날짜·그 부의 예배(이 도구가 만든 것, 또는 그 날짜에 제목이 "1부 … 예배"인 것 — 어린이·청년부 등은 빼고)가 이미 있으면 **만들지도 고치지도 않는다**(`status: "exists"`) → 몇 번을 다시 돌려도 둘뿐이다.
`part`를 주지 않으면 예전(한 예배에 모두) 동작 그대로다.

## 순서와 출처

| 1부 | 2부 |
|---|---|
| 표지 영상 *(기간마다 — 설정)* | 표지 영상 *(같음)* |
| 입례찬양 *(곡 빈 자리)* | 예배 전 찬양 *(제목 장 없음 · 곡 빈 자리)* |
| 신앙고백 + 사도신경 | 회개기도 + 주제찬양(라이브러리, 해마다 정한 곡 전체) |
| 찬양 *(곡 빈 자리)* | 묵도 |
| 기도(1부 이름) | 찬송 1 |
| 교회소식 + 광고 | 교독문 |
| 새가족(숨김) | 신앙고백 + 사도신경 |
| 성경봉독 + 본문 | 찬송 2 |
| 봉헌기도 | 기도(2부 이름) · 헌금봉헌(2부 이름) · 헌금기도 |
| 말씀선포 | 교회소식 + 광고 · 새가족(숨김) |
| 찬양 *(곡 빈 자리)* | 성경봉독 + 본문 |
| 합심기도 | 찬양(찬양대 제목) + 빈 초록 장 *(가사 빈 자리)* |
| 축도 | 기도 · 말씀선포 · 기도 · 성도의 교제 |
| 마지막 그림 *(기간마다 — 설정)* | 주제찬송(주보에 적힌 절의 장만) · 축도 · 마지막 그림 |

- **표지 · 마지막 그림**: 예배 날짜가 든 기간의 것(아래 "기간 표지"). 쓸 수 없을 때만 Base의 것.
- **Base에서 오는 것**(그 밖은 버린다): 순서 제목 장 · 사도신경 · 새가족(늘 숨김) · 찬양대 빈 초록 장. Base에 지난 곡·광고·가사가 남아 있어도 새 예배로 넘어가지 않는다.
- **찬송**: PPT 라이브러리의 분류 `찬송가`, 제목 `N장`의 장 그림. 없을 때만 가사 장으로 대신하고 보고에 적는다.
- 글이 `TODO`처럼 보이는 것은 어떤 장에도 쓰지 않는다. 빈 자리는 보고 파일에만 있다.

## 보고 — 작업 창을 열지 않고 읽는 곳

| 파일(메인 checkout의 `data/bulletins/`) | 무엇 |
|---|---|
| `latest-report.md` | 사람이 읽는 이번 실행 결과 |
| `latest-report.json` | 프로그램(Lyra 봇)이 읽는 같은 내용 |
| `<날짜>/report.md` · `.json` | 날짜별 사본 |
| `<날짜>/dry-run-report.md` · `.json` | 미리 보기 결과 |

JSON을 읽는 쪽이 지킬 것:

- `date`가 **이번 주일**이고 `status`가 `ok`(둘 다) 또는 `partial`(한 부만)일 때만 쓴다. 09:45에도 `running`이면 끝나지 않은 것, `failed`면 `error`에 이유.
- `parts[].checks`와 `notes`는 사람이 꼭 볼 것이다(읽다 멈춘 스펙으로 만들었을 때도 여기 적힌다).
- `parts[].cover` = 표지 영상과 마지막 그림이 이 기간의 것인지, Base의 것인지.
- `parts[]`마다 `service_id` · `missing[]`(빈 것, 읽는 글 `label`) · `not_in_library[]`(라이브러리에 없는 찬송) · `checks[]`(사람이 볼 것) · `slots[]`(넣을 자리).
- 곡을 넣는 법은 `how_to_fill`: 넣을 때마다 `get_service_outline`을 다시 읽고 `slots[].before_slide_id`가 있는 번호를 `position`으로 준다.

## 설정 — `~/.config/lyra/weekly.json`

```json
{ "2027": {
  "bases": { "1": "<1부 Base 예배 id>", "2": "<2부 Base 예배 id>" },
  "theme_praise": { "title": "<라이브러리의 곡 이름>", "pages": 12 },
  "covers": [
    { "from": "2027-01-03", "to": "2027-03-28",
      "video": { "file": "<표지 1 경로>.mp4", "sha256": "<sha256>" }, "still": { "file": "<마지막 그림 1 경로>.png", "sha256": "<sha256>" } },
    { "from": "2027-04-04", "to": "2027-06-27",
      "video": { "file": "<표지 2 경로>.mp4", "sha256": "<sha256>" }, "still": { "file": "<마지막 그림 2 경로>.png", "sha256": "<sha256>" } },
    { "from": "2027-07-04", "to": "2027-09-26",
      "video": { "file": "<표지 3 경로>.mp4", "sha256": "<sha256>" }, "still": { "file": "<마지막 그림 3 경로>.png", "sha256": "<sha256>" } }
  ] } }
```

해마다 한 칸이다. 그해 칸이 없으면 만들지 않고 실패한다(지난해 표지로 만들지 않는다). `pages`가 라이브러리의 장수와 다르면 보고의 "확인해 주세요"에 뜬다.
Base 제목에는 **"Base"** 가 들어가야 한다 — 올린 영상 자동 정리가 그 예배의 표지 영상을 지우지 않는 근거다.

### 기간 표지 — `covers`

- **예배 날짜**로 고른다. `from` · `to`는 그날을 포함한다. 1부와 2부에 같은 것이 들어간다.
- `video`(H.264 MP4) = 첫 장의 배경: 전체 화면 · 반복 · 음소거 · 어둡게 0 · 위에 아무것도 없음. `still`(PNG · JPG · WebP) = 축도 뒤 마지막 장: 전체 화면 그림 한 장.
- `file`은 이 컴퓨터의 경로(절대 경로 · `~/` · 설정 파일이 있는 폴더 기준), `sha256`은 `shasum -a 256 <파일>`. `sha256`은 빼도 되지만, 있으면 파일이 없어져도 클라우드에 남은 것을 찾아 쓰고 파일이 바뀐 것도 알아챈다.
- **자동 정리(28일)와 상관없다**: 새 예배를 만들 때마다 클라우드에 있는지 보고, 없으면 그 자리에서 파일을 올린다(영상은 대표 프레임도 — 보기 링크의 장 목록에 쓴다, `ffmpeg` 필요). 그러니 **파일을 옮기거나 지우지 않는다.**
- **표지 때문에 예배를 못 만드는 일은 없다.** 아래는 Base의 것을 그대로 쓰고 보고의 "확인해 주세요"에 적는다: 날짜에 맞는 기간이 없음(2027-09-26 뒤는 아직 안 정해졌다) · 기간에 `video`나 `still`이 없음 · 파일도 클라우드에도 없음 · 올리기 실패.
- 이미 만든 예배의 표지는 다시 돌려도 바꾸지 않는다(사람이 바꾼 것 포함). 설정을 나중에 고쳤으면 그 예배는 편집기에서 바꾼다.

DO 설정 `weekly_base_service_id`는 예전 형식(`part` 없음)만 쓴다. 건드리지 않는다.

## 손으로 돌리기

```sh
bun run scripts/fetch-bulletin.js                                         # 이번 주 주보 받기
bun run scripts/weekly-services.js build <spec.json> --dry-run            # 미리 보기 — Lyra에 아무것도 쓰지 않는다
bun run scripts/weekly-services.js build <spec.json>                      # 실제(이번 주일 것만)
bun run scripts/weekly-services.js build <spec.json> --part 2             # 한 부만
```

종료코드: 0 됨 · 7 하나만 됨 · 2 설정/스펙 · 3 인증 · 4 연결 · 6 도구 오류.
다시 만들고 싶으면 편집기에서 그 예배를 지우고 다시 돌린다(자동화 계정은 예배를 지우지 못한다).

## 켜는 순서(오너 승인 뒤)

순서가 중요하다: **Worker가 먼저**, 스크립트가 나중. 새 스크립트는 예전 Worker를 만나면 만들지 않고 멈춘다.

1. **PR 병합.**
2. **운영 배포** — 새 checkout(main)에서. 발표 중인 세션이 없는지 먼저 본다(`get_presentation_state(sessions: true)`).
   ```sh
   bun install && cd cloud && bun install
   bun run deploy:config <lyra 주소> --writable --media-cleanup delete   # 빠뜨리면 자동 정리가 꺼진다
   bun run scripts/build-assets.js
   npx wrangler deployments list --name lyra | tail -8                         # 되돌릴 버전 id를 적어 둔다
   npx wrangler deploy --config .wrangler.deploy.jsonc --message "weekly-2027"
   ```
   배포 직후 1분쯤은 DO가 예전 코드로 답할 수 있다(스테이징에서 봄) — 잠시 뒤 미리 보기를 돌린다.
   DB 구조는 바뀌지 않는다. 편집기·발표 화면 파일도 바뀌지 않는다 — 열린 발표 창은 그대로 둔다.
3. **2027 Base 둘 만들기** — 편집기에서 기준 예배(1부 · 2부)를 각각 **복제**하고 제목을 `2027 주일 1부예배 Base` · `2027 주일 2부예배 Base`, 날짜를 `2027-01-01`로.
   복제하기 **직전에** 기준 예배를 다시 본다(그 사이 사람이 고쳤을 수 있다). 있어야 하는 것: 첫 장 = 표지 · 위 표의 순서 제목 장 전부(보이는 채로, 이 순서로) · 신앙고백 뒤 사도신경 · 교회소식 뒤 글 광고 한 장과 그림 광고 한 장 · 축도 뒤 마지막 그림. 지난 곡·광고·가사는 있든 없든 새 예배로 넘어가지 않는다.
   Base의 표지와 마지막 그림은 기간 표지를 쓸 수 없을 때만 나온다.
   ⚙예배 → 사운드에 트랙이 있으면 Base에서도 그대로 이어지니 필요 없는 것은 뺀다.
4. **설정 파일** `~/.config/lyra/weekly.json`을 위 모양으로 쓴다(두 Base의 id · 주제찬양 · 기간 셋의 표지 영상과 마지막 그림).
5. **메인 checkout 갱신** — launchd는 이 폴더의 스크립트를 부른다. launchd 작업은 바꾸지 않는다.
   ```sh
   cd ~/code/lyra
   git tag pre-2027-weekly                      # 되돌릴 자리
   git status --short                           # 고친 파일이 있으면 먼저 작업 브랜치에 커밋해 둔다
   git switch main && git pull --ff-only && bun install
   ```
6. **Claude 로그인 확인** — `claude -p "ok"`가 답하는지. cron이 쓰는 로그인이 끝나 있으면 `claude auth login`.
7. **운영 미리 보기** — 이미 읽은 주보 스펙으로 `weekly-services.js build <spec.json> --dry-run`. 두 부 모두 "미리 보기"이고, 표지 영상과 마지막 그림이 "이 기간의 것"이고, `checks`가 비었는지 본다.
   다음 기간도 보려면 스펙을 복사해 `date`만 그 기간의 주일로 바꿔 한 번씩 미리 보기를 돌린다.
   금요일에 주보가 올라왔으면 그 주보로 한 번 더.
8. **Lyra 봇**(09:45)이 `data/bulletins/latest-report.json`을 읽게 한다.

## 되돌리기

- **스크립트만**(가장 흔한 경우): 메인 checkout에서 `git switch --detach pre-2027-weekly`. 다음 토요일은 예전 형식(예배 하나)으로 만든다. 새 Worker는 예전 호출을 그대로 받으므로 Worker는 되돌리지 않아도 된다.
- **Worker**: `npx wrangler rollback <2단계에서 적은 버전 id> --name lyra --message "weekly-2027 되돌림"`. 스크립트를 먼저 되돌린다. DB는 바뀐 것이 없다.
- 잘못 만든 예배는 편집기에서 지운다. Base 둘은 남겨 두어도 아무 일도 하지 않는다.
