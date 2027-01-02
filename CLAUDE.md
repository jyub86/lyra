# Lyra — 주일예배 PPT 전체 설계 문서 (v4.1)

> 작성일: 2026-06-24 (v4.1 갱신: 2026-07-04) · 프로젝트명 **Lyra** (구 ryre / Sunday Worship)
> 스택: Bun + 순수 HTML/JS + SQLite
> 실행 환경: M1 Max MacBook Pro (로컬 전용)
> v4 핵심: **슬라이드 = 요소 캔버스** (모든 콘텐츠가 요소) / 템플릿 = 요소 배치 / **MCP·CLI 우선 Tool-First**

> ⚠️ **v4.1 추가 (편집 UX·테마·전환·임포트·이름)** — 구현 기준(현행)
> - **이름 = Lyra** (구 ryre / "Sunday Worship"). UI 브랜드 "Lyra", 패키지·MCP id는 소문자 `lyra`. tool 인터페이스·데이터 불변.
> - **스냅/가이드**: 요소 드래그·리사이즈 시 캔버스 가장자리·가운데(0/0.5/1)에 스냅 + 점선 가이드(`.guide-v/.guide-h`).
> - **글자 크기 숫자 입력**: 디자인 패널 size = 슬라이더 + 숫자(cqw) → 여러 슬라이드에 동일 값 적용.
> - **테마**: 프리셋 dark-blue/light-warm/**black** + 서비스별 커스텀 **배경색·메인색**(`services.theme_overrides` JSON,
>   `mergeTheme`로 편집/발표 병합). `set_service_theme(service_id, theme_id?, overrides?)`.
> - **전환 효과**: `services.transition` = none|fade|slide. `set_service_transition`. 발표(presenter)가 deck에
>   두 stage를 교차(fade=opacity, slide=translateX ~360ms). 편집기 topbar에서 토글.
> - **슬라이드 임포트**: **PPT(.pptx/.ppt/.odp)·PDF·이미지** → 이미지 요소 슬라이드. `POST /api/import`(멀티파트) +
>   `import_pdf(service_id, path)` tool. Office는 LibreOffice `soffice`로 PDF 변환 후 `pdftoppm` 페이지 분할.
>   soffice 미설치 시 PDF로 내보내 사용(graceful). `core/lib/pdf-import.js`(findSoffice/officeToPdf/officeImportAvailable).
> - **PPT 라이브러리 (v4.2)**: 폴더 하나 지정(`settings.library_dir`, 서버 경로) → 재귀 색인(`library_index` 캐시,
>   mtime 증분) → **파일명+내용 부분검색**(pptx/odp=**fflate 순수 JS 압축해제**+슬라이드 XML, pdf=pdftotext; .ppt는 파일명만).
>   여러 단어=AND, 파일명·내용 NFC 정규화(macOS NFD 대응). 결과를 `import_pdf`로 가져오기. 도구
>   get/set_library_dir·index_library·search_library(`core/tools/library.tools.js`, `core/lib/ppt-extract.js`). 편집기 "라이브러리" 모달.

> ⚠️ **크로스플랫폼 / 외부 의존성** (macOS·Windows·Linux)
> - 순수 이식: 편집·발표·DB·서버·요소편집·**pptx/odp 내용 추출(fflate)**은 외부 도구 없이 어디서나 동작.
> - 외부 프로그램 필요(선택 기능): **LibreOffice**(`soffice`) = .pptx/.ppt/.odp 슬라이드 임포트,
>   **poppler**(`pdftoppm`/`pdftotext`) = PDF 임포트·PDF 내용 검색. `findSoffice`가 mac/Win/Linux 경로 탐지,
>   프로필은 `-env:UserInstallation`(OS 무관). 미설치 시 명확 안내로 graceful. Windows: LibreOffice/poppler 설치+PATH.
> - DB 마이그레이션은 **비파괴**(services에 theme_overrides·transition 컬럼 ALTER 추가, `core/db/index.js` ensureColumn).

> ⚠️ **v4.52 (토요일 주보 자동화 — 2027 순서: 1부·2부 예배 따로)** — 구현 기준(현행). 2027-01-02 오너 결정. 순서 표·보고·설정·켜기·되돌리기 = **`docs/weekly-bulletin-2027.md`**
> - `build_weekly_service(…, part: 1|2)` = 그 부의 예배 하나(한 트랜잭션). `part`가 없으면 예전 그대로(회귀 시험). 새 도구·표·설정 행 없음.
>   조립은 `core/tools/weekly-part.js` — **허용 목록**: Base에서는 표지(대신 쓸 것) · 순서 제목 · 사도신경 · 새가족(늘 숨김) · 찬양대 빈 장 · 마지막 그림(대신 쓸 것)만 온다(지난 곡·가사·광고가 남아 있어도 안 넘어간다).
>   찬송·주제찬양·주제찬송 = PPT 라이브러리 장 그림(`core/lib/library-pages.js`, 분류 찬송가 "N장"), 없으면 가사 장 + `not_in_library`. 절 지정은 장수 = 절 수일 때만 그 장, 아니면 전체 + `checks`.
>   같은 날짜·같은 부가 있으면 만들지 않는다(`status: "exists"`, 트랜잭션 안에서 다시 확인).
> - 주보에 없는 곡·가사는 **장에 아무 글도 쓰지 않고** `missing`·`slots`(넣을 자리 = `before_slide_id`)로만 알린다.
> - 나누기: Claude(스킬)는 `spec.json`만 쓴다 · Lyra 호출과 보고는 전부 `scripts/weekly-services.js`. 보고 = `data/bulletins/latest-report.{md,json}`(늘 같은 자리 — Lyra 봇이 09:45에 읽는다).
>   **기간 표지**(설정 `covers` — 예배 날짜로 고름, 도구 인자 `cover: {video, closing}`): `scripts/weekly-cover.js`가 만들 때마다 클라우드에 없으면 파일에서 올린다(자동 정리 28일) · 대표 프레임도. 표지 때문에 실패하지 않는다 — Base의 것 + 보고 `checks`. 이미 있는 예배는 안 바꾼다.
>   Base id·그해 주제찬양은 맥의 `~/.config/lyra/weekly.json`(해마다 한 칸, 없으면 실패). Base 제목엔 "Base"(자동 정리 보호).
> - 시험: `tests/weekly-part.test.js` · `tests/weekly-services.test.js`(가짜 클라우드 + 진짜 zsh cron) · `cloud/test/library.test.js`(DO 어댑터) · `cloud/test/e2e-mcp.js` 4-2.

> ⚠️ **v4.51 (올린 영상·음원 자동 정리 — 마지막으로 쓴 뒤 4주 · 스위치로 켠다)** — 구현 기준(현행). 2026-12-28 오너 결정 "영상·음원은 4주 뒤 삭제 · PPT용 PDF 같은 이미지는 지우면 안 된다"
> - **배포만으로는 아무것도 안 지운다**: 교회 DO env `LYRA_MEDIA_CLEANUP` = `off`(기본 — 비었거나 모르는 값도) | `report`(하루 한 번 "켜면 지울 것"을 `media_cleanup_log`에 기록만) | `delete`(실제로). 상한 `LYRA_MEDIA_CLEANUP_MAX`(**하룻밤** 합계 — 기본 10 · 최대 100 · 수동 경로·알람 다시 돌기 포함, `do_meta media_cleanup_count`).
>   **스위치는 배포 설정에 둔다**: `cloud/scripts/deploy-config.js --media-cleanup <모드> [--media-cleanup-max N]` — 값을 안 주면 지난번 `.wrangler.*.jsonc`의 값을 이어받고(다시 만들어도 조용히 꺼지지 않게) 만들 때·`bun run deploy` 직전에 배포할 값을 찍는다(`scripts/show-deploy-vars.js`).
  운영 설정은 셸 환경변수를 받지 않는다(`--staging`만 — 운영 report·delete는 인자로만) · 운영 스위치가 바뀌면 "전 → 후"를 크게 찍고 파일 첫머리에 남겨 배포 직전에도 찍는다(배포 성공 뒤 `--deployed`가 지운다). 대시보드 변수는 다음 배포가 지운다(keep_vars 없음).
>   **off·report의 화면은 같다**(줄마다 "자동 삭제 없음" — 지우지 않을 것을 "며칠 뒤 삭제"라 하지 않는다). delete일 때만 올린 파일 창·사운드 탭·영상/배경 속성에 "N일 뒤 삭제"와 창 위 규칙 한 줄.
>   delete를 켠 날을 `do_meta media_retention_since`(바닥)에 남기고 모든 파일을 그날 이후로 센다 → 켠 뒤 28일 동안은 아무것도 지워지지 않는다(그동안 화면에 남은 날이 보인다 · 한꺼번에 만료 없음).
>   **바닥은 이어서 켜 둔 동안만**(`noteDeleteSeen`): 알람이 날마다 `media_retention_seen`을 남기고(발표 창 때문에 건너뛰는 날도), 그 날이 오늘·어제가 아니면(처음 · off/report · Worker 되돌림 · 배포가 스위치를 뺌) 바닥을 오늘로 다시 세운다 → 끄고 다시 켜면 무엇 때문이든 28일. report는 쓰지 않고 "오늘 delete로 켜면"으로 계산한다.
>   **발표 = 쓴 것**: 발표 소식(church.js "present")이 그 예배의 장·트랙·테마의 영상·음원 last_used_on을 오늘로(`markServiceUsed` — 예배·날마다 한 번 · 행 쓰기 = 처음 바뀌는 파일 수). 예배 날짜는 실제 있는 날짜만(`isValidDay` — create/update_service·build_weekly_service 거절 · import/duplicate/스냅샷 되살리기는 오늘로 바꾸고 `date_replaced`로 알림) · 그래도 남은 없는 날짜 예배가 쓰는 파일은 지킨다(keep "날짜를 읽을 수 없는 예배" — 계획·다시 확인·화면 같은 `retentionOf`).
> - **규칙 = `core/lib/media-retention.js` 하나**(화면·작업 공용): 지우는 종류 허용 목록 `DELETABLE_KINDS = ["video","audio"]` · `RETENTION_DAYS = {video:28, audio:28}` · 지우는 날 = max(올린 날 · last_used_on(올리기·고르기·예배에 새로 들어가거나 빠진 날) · 쓰는 예배 날짜들 · 켠 날) + 28(KST 날짜) · 남은 날 ≤ 0이면 차례.
>   **지우지 않는 것**(`keepReason` + 다시 확인): 이미지·PDF 등 영상·음원 밖 전부 · PPT 라이브러리가 가리키는 파일(종류와 상관없이) · 고정(핀) · 저장한 배경 · 디자인 템플릿 · **Base 예배**(설정 `weekly_base_service_id` + 제목에 "Base" + 주보 자동화가 본뜬 예배 = `build_weekly_service` 스냅샷 — `baseServiceIds`) · 다가오는 예배(그 날짜 + 28일까지).
>   기록(slide_versions)·스냅샷 속 주소는 쓰는 곳이 아니다 → 되돌리기·되살리기·스냅샷 되살리기 결과에 `deleted_media`(편집기 알림창 "4주 동안 쓰지 않아 지워진 파일 … 새로 올려 주세요").
> - **작업**(`cloud/src/media-cleanup.js`, DO 알람 — cron 없음): 새벽 **3~6시 KST**에 하루 한 번(낮에 다른 알람이 깨워도 안 돈다). 순서: ① 발표 화면이 붙어 있으면 건너뜀(1시간 뒤 · 6시 넘으면 그날 끝 · 기록은 하루 한 줄) ② 쓰는 곳 색인을 **끝까지**(알람마다 장 250개 · 1분 뒤 이어서 · 한 시간 안에 못 끝내면 그날 건너뜀)
>   ③ 지울 차례를 오래된 것부터 상한만큼 골라 **모두** 다시 확인(색인을 믿지 않고 장·트랙·테마·설정·템플릿·라이브러리를 직접 훑고 Base를 새로 읽는다) — **하나라도 오류면 아무것도 안 지운다**
>   ④ 확인과 같은 동기 구간(await 없음)에서 `status='deleted'` → 그 뒤 고르기(use_media)는 NOT_FOUND ⑤ R2 `media/<key>` + 대표 프레임(`poster_key` 비움) 지우기 — 기다리는 사이 다시 올려 되살아난 파일은 건너뜀 · 지운 뒤 되살아났는데 R2에 없으면 다시 deleted(`create_upload`도 지워진 행엔 "이미 있음"을 주지 않는다 · 서버 저장(`recordPutMedia`)으로 되살리면 사용일 = 오늘) · R2 실패면 그것과 남은 것을 active로 되돌리고 멈춤. media 행은 남긴다(같은 파일을 다시 올리면 되살아남).
> - **지워진 파일**: 편집기 = 장 속성 "이 장의 영상 1개: 4주 동안 쓰지 않아 지워졌습니다"(`#insp-missing`) · 배경/트랙 보관 줄 · 올린 파일 목록에서 빠짐. **발표 출력엔 아무것도 없다**: 배경 영상 = 이전 배경 그대로(v4.42) · 영상 요소 = 첫 장면이 올 때까지 감춤(`.el-pending` — 발표 출력만, 404가 늦거나 오프라인이어도) · 못 받으면 상자째 감춤(`.el-video.el-missing` — 검정 바탕이 크로마키에 남지 않게) · 음원 = 소리 없음.
> - 관리자: 올린 파일 창 → **[자동 정리 미리 보기…]**(report·delete일 때만) = 도구 `media_cleanup_report`(`min_role: "admin"` · `remote:false` — 지우는 날 순 100개 · 수 · 크기 · 최근 실행). 원격 MCP 목록 수 그대로. 표 `media_cleanup_log`(200줄 · 이름은 DO 안에만, Cloudflare 로그엔 수만).
>   `/_migrate/media-cleanup`(이전 도구 토큰이 있을 때만 — 운영은 은퇴) = 지금 한 번(스위치보다 세게 못 돈다). 시험 시계 `LYRA_MEDIA_CLEANUP_CLOCK_DAYS`는 **주소로 가른다**(`testClockAllowed` — 개발 우회 + 주소 없음/localhost · 스테이징 스위치 + 첫 이름에 "staging") — 운영 주소면 어떤 변수가 있어도 진짜 시계.
> - 켜기·끄기·되돌리기 = `cloud/README.md` "자동 정리". 스테이징(운영 모양 합성 — 장 20,541): report 실행 DO CPU 6ms · delete 실행(상한 3) 15~25ms(다시 확인을 한 번에 훑기 전 29~38).
  시험: `tests/media-retention.test.js` · `cloud/test/media-cleanup.test.js` 58(KST 경계 · 보호 · 막 고른 파일 · 확인 실패 = 0개 · 한 번에 훑기 = 파일마다 묻기 · 상한 · R2 실패 · 되살아남 · Base 새로 읽기 · report 화면 ·
  2차 리뷰: 날짜를 읽을 수 없는 예배의 파일(D4) · 가져오기·복제 날짜 · 운영 설정 환경변수 무시·바뀜 표시 · 리뷰(PR #40) 손보기: 끄고 30일 뒤 다시 켜면 첫날 0개 · 없는 날짜 · 시험 시계 주소 · 하룻밤 상한 · 서버 저장 되살림 · 지우는 사이 다시 올림 · 발표 = 쓴 것 · 테마/use_media 경합/고정 단독) · **`cloud/test/e2e-cleanup.js` 52개**(wrangler dev 8803 · 데스크톱/아이패드 820/휴대폰 390 · 발표 출력 배경·영상 요소 · 되살리기 알림 · 관리자 미리 보기).

> ⚠️ **v4.50 (올린 파일 보관함 — 이미 올린 영상·음원·이미지를 골라 다시 쓰기)** — 구현 기준(현행). 2026-12-28 오너 요청 "이미 사용했던 음원을 다시 쓰려면 또 올려야 해서 중복된다 · 며칠 뒤 삭제되는지도 보이면"
> - **클라우드 편집자·관리자만**(설치판·검토자·자동화 봇·공개 보기 링크엔 없다): ⚙예배 → **올린 파일…**(`#media-open`, 보기만) · 사운드 탭 **올린 음원**(`#sound-pick`) · 영상 요소 속성 "올린 영상에서 고르기" ·
>   배경 창 "올린 파일에서 고르기"(`#bg-lib-btn`) · 속성 배경(이미지/영상) 칸 · 캔버스 이미지 도구(창 = 올린 이미지 + 새로 올리기) · 이미지 속성 "올린 이미지로 바꾸기". 창 = `client/editor/media-library.js`(`#media-modal`, PPT 라이브러리 창 모양 — 칩·찾기·줄 40개씩 더 보기).
>   줄 = 이름(없으면 "‘예배’에서 쓴 음원"·트랙 이름 등) · 종류·크기·길이·올린 날·올린 사람 · 쓰는 곳 · **보관 배지** · ▶(음원·영상만 · 누를 때만 · `pbStartPreview`로 한 번에 하나 · 창 닫기/찾기에 멈춤) · 고르기. 고르면 **같은 주소**(복사 없음).
>   이미 쓰는 자리(사운드 탭 트랙 · 영상 속성)에 "보관: …" 한 줄(`mlib.fillKeep` — 60초 캐시). 발표 출력·캔버스(늘 음소거)는 그대로.
> - 도구 `list_media` · `use_media`(`cloud/src/media-library.tools.js` — `min_role: "editor"` + `remote: false`, changed·기록 없음). use_media = R2 HEAD로 있는지 보고(없으면 `status='deleted'` + NOT_FOUND → 편집기 알림창 + 목록 다시) `last_used_on` = 오늘(KST).
> - **보관 규칙 = `core/lib/media-retention.js` 하나**(서버·편집기 공용, `client/shared/` 사본은 gen-assets 생성·커밋 안 함). 영상·음원 28일 · 이미지 없음 — 정리 작업은 스위치로 켠다(v4.51 · 꺼져 있거나 기록만이면 화면은 "자동 삭제 없음").
>   마지막 사용일 = 올린 날 · last_used_on · 쓰는 예배 날짜 중 최댓값 · `delete_on = 마지막 사용일 + N일` · `days_left ≤ 0`이면 지울 차례(경계 시험).
> - 쓰는 곳 색인(DO, 비파괴): `media_usage` + `media_usage_state(dirty)` + 트리거 4개 + 부분 색인 — 목록을 열 때 바뀐 예배만(장 100개 예산 `LIST_BUDGET` — 남으면 창이 `list_media({refresh:true})`로 250개씩(`BUDGET`, 목록 없이) 이어 센다) 다시 읽고 바뀐 줄만 쓴다. PPT 라이브러리 그림(`pin_reason='library'`)은 색인하지 않는다(라이브러리 항목을 지우면 dirty로 다시 센다).
>   **스테이징 CPU 실측(무료 플랜 · 운영 모양 합성 — 예배 29×130장 · 라이브러리 그림 1,740)**: 처음 열기 DO 9ms · 이어 세기 3~5 · 다시 열기 3~5 · 찾기 4 · use_media 1 · 장 고치기(트리거) 2 · Worker 0~2ms (손보기 전: 장 600개 한 번에 12~19ms, 한 번 33ms). 처음 색인 때 예전 파일의 last_used_on을 예배 날짜와 마지막으로 고친 날(updated_at) 중 늦은 쪽으로 채운다(`firstSeenDay` — 오늘을 넘지 않게 · 틀린 날짜 형식은 버림).
>   PPT 라이브러리 그림(`pin_reason='library'`)·지운 파일은 목록에 없다. 같은 sha256·크기는 확장자가 달라도 **Content-Type이 같을 때만** `create_upload`가 `already`(.jpg/.jpeg ○ · .mov/.mp4 ✕).
> - **리뷰 손보기(PR #38)**: ① 찾기 = 예배 제목·트랙은 하위 질의 · 저장한 배경·템플릿 이름은 `json_each(?)` — **DO SQLite는 문장 하나에 바인딩 100개까지**(키를 하나씩 바인딩하면 운영 규모에서 500, bun:sqlite는 못 잡는다 → e2e가 workerd에서 키 120개) ·
>   ② 창(`.modal-overlay`·앱 안 창)이 열려 있으면 편집기 전역 단축키(Delete·Backspace·방향키·⌘Z·⌘C·⌘V·PageUp/Down)는 아무것도 안 한다(`anyModalOpen()` — 창 안 ←/Backspace가 창 뒤의 요소·장을 옮기거나 지웠다, 발표 중인 장도) · Esc 닫기는 그대로 ·
>   ③ 창 안 "새로 올리기"는 시작한 창(`st.openId`)이 아직 열려 있을 때만 넣는다(닫고 다른 고르기 창을 열면 그림 주소의 트랙이 생기던 것 → 토스트) · ④ "+ 새로 올리기" = 진짜 `<button>` + 숨긴 input(label이라 단추 모양이 안 붙었다).
> - **미리 보기 손보기(2026-12-28 오너 보고 — 항목 298)**: ▶을 누르면 창 위쪽(목록 스크롤 밖) **미리 보기 칸** `#media-player` — 영상은 창 너비·비율 그대로(세로 영상은 양옆 검정)·화면 높이의 절반(휴대폰 42%)까지,
>   음원은 한 줄. 플레이바(`createPlayBar({ ranged:false })` — ▶/⏸·시간·위치 막대) · 고르기 창이면 칸 안 **[고르기]** · **[✕ 닫기]**(목록으로). 줄 높이는 재생해도 그대로 · 멈춘 뒤 줄에 남는 "0:00 / –" 없음.
>   줄의 ▶ 단추는 **재생 상태가 바뀔 때만** `<use href>`를 바꾼다(예전: timeupdate마다 svg를 갈아 끼워 한 프레임씩 빈 단추로 깜빡였다) · 플레이바 ▶/⏸·실시간 플레이바(live-media)도 상태가 바뀔 때만 글자를 다시 쓴다.
>   기본 조작·PIP·전체 화면 없음(영상을 누르면 재생/멈춤) · 한 번에 하나 · 창 닫기·찾기·종류 바꾸기에 멈춤 · 발표 출력 변화 없음.
> - 시험: `tests/media-retention.test.js` 8 · `cloud/test/media-library.test.js` 13 · **`cloud/test/e2e-media.js` 89개**(+ 미리 보기 칸 · 재생 중 아이콘 노드 그대로(MutationObserver 0) · 영상 크기 1440/820/390 · 세로 영상 세 기기 · 고르기 창 [고르기] 화면 안 · 닫기 뒤 남은 글자 없음 · 줄 높이 그대로) · 예전 68개(데스크톱/아이패드 820/휴대폰 390 — 고르기 여섯 자리 · ▶ 한 번에 하나 · 다시 올리기 = 같은 주소 · 44px · 장 700개 예배 이어 세기 · 검토자/봇 403 · 보기 링크 · 기본 대화상자 없음 ·
>   창 안 키 새지 않음(요소/장만 고른 채 — 옛 코드에선 실패 확인) · 올리는 동안 창 바꾸기 · 찾기 키 120개(옛 코드 500 "too many SQL variables") · 새로 올리기 단추 모양).

> ⚠️ **v4.49 (캔버스 미리보기가 발표 화면을 따라간다)** — 구현 기준(현행). 2026-12-21 오너 보고 "발표 화면에서는 재생 위치가 옮겨지는데 리스트 탭 프리뷰는 안 따라가서 헷갈린다"
> - 편집기가 **지금 발표 중인 그 장**(같은 예배 · `presentingSlideId()`)을 보여 주면 가운데 캔버스 `#preview`(휴대폰·아이패드 편집 화면도 같은 요소)의 영상 요소(`v:<장 id>:<n>`)·
>   소리 켠 배경 영상(`bg:<주소>`)이 발표 화면이 알린 위치·재생/멈춤을 따른다(`editor.js` `followPreview` — 이 편집기·다른 편집기·리모컨·present_media 모두). **새 서버 요청 없음**: `liveMedia.snapshot()`(이미 받는 media-state + 보낸 값) ·
>   `onUpdate`(200ms 틱·알림·명령)와 `renderPreview`·`repaintEls` 뒤에 부른다. **0.5초(`DRIFT_S`) 넘게 어긋날 때만** 옮긴다 · 이어 그린 값이 구간 끝에 걸린 틈(반복이 처음으로 도는 때)은 옮기지 않는다 · 구간(play_start~play_end) 안으로 맞춘다.
>   다른 장을 보거나 발표가 다른 장으로·끝나면 손을 뗀다(멈춰 두었으면 다시 저절로 재생). 따르는 영상엔 `data-live-follow="1"`. 캔버스 영상은 **늘 음소거**(소리 켠 배경 영상도 — 예전엔 편집기 캔버스에서 소리가 날 수 있었다).
>   오른쪽 패널 플레이바 미리보기(`.pb-video`, #preview 밖)는 건드리지 않는다. 타일 썸네일은 영상 대신 그림이라 해당 없음 · 사운드 트랙은 미리보기 화면이 없어 해당 없음. 발표 출력 변화 없음.
> - **리뷰 손보기(PR #37)**: 알림이 캔버스와 어긋나면(발표 중 구간·주소를 고친 직후 — 알림의 start/end ≠ 캔버스 `v._range`, 길이 차 0.25초↑ = `staleReport`) 옮기지 않고 기다린다(예전: 옛 위치 ↔ 새 구간을 오가며 깜박임) ·
>   맞출 자리는 캔버스 자신의 구간 안 · **리스트 보기에서 `#preview`가 그 장을 그렸을 때만**(`prev.dataset.slideId` — 타일 보기의 숨은 캔버스는 예전 장이 남아 있었다) ·
>   따라가려고 옮긴 뒤엔 받아지고(seeked+readyState≥3 · canplay · playing) **2초(`FOLLOW_SETTLE_MS`)** 동안 재생 중엔 다시 옮기지 않는다 — 단 발표 쪽이 뛰었으면(짐작한 자리와 1초↑) 바로(느린 망에서 정지 화면만 바뀌던 것) ·
>   손을 뗄 때 반복 없는 구간 끝에서 멈춘 영상은 다시 틀지 않는다 · media-state의 `service_id`가 따라가는 세션의 예배와 다르면 버린다.
> - **배경 영상 미리 듣기**(오너 결정 2026-12-21 — 캔버스는 늘 음소거 그대로): 소리 켠 배경 영상(`background.muted === false`)이면 슬라이드 속성 배경 아래 **미리 듣기**(`.bg-listen` — 영상 + ▶/⏸ + 위치 막대, 구간 없음 `createPlayBar({ ranged: false })`)와
>   사운드 탭 "소리 켠 영상" 줄(`.sd-listen` — 같은 주소는 한 줄만, 소리만)에 ▶. 영상 요소 플레이바와 같은 규칙(`pbMedia` 키 `bgv:`·`sbgv:`): 한 번에 하나 · 누를 때만 · 다른 장 고르기·탭 바꾸기·발표로 넘기기·예배 바꾸기에 멈춤. 발표 출력엔 없음. 손가락 ▶ 44px.
> - 시험: `tests/e2e-livemedia.js`에 22개 + 리뷰 손보기·미리 듣기 26개(구간 바꿈 — 발표 창 get_slides 2초 늦춤 seek ≤ 4 · 타일 보기 · 느린 캔버스 5초 seek ≤ 3 · 느린 망 4Mbps · 미리 듣기 단추 유무·소리·멈춤·한 번에 하나 · 휴대폰·아이패드 탭 · WebKit 아이패드 820·휴대폰 390 캔버스 따라가기) — 설치판 111 / `--cloud` 112(이 편집기·다른 기기·present_media seek/⏸/▶ · 0.5초 안 흔들림 없음(seek 0) · 어긋남 고치기 · 구간 앞으로 밀려도 구간 안 · 플레이바 미리보기 그대로 · 다른 장은 안 따름 · 돌아오면 다시 · 발표가 넘어가면 손 뗌 · 배경 영상 · 휴대폰 390·아이패드 820 편집 화면).
>   `cloud/test/_history-probe.js` 가짜 시계를 2036년으로(스냅샷 taken_at은 진짜 시계라 2026-12-21에 가짜 날과 겹쳐 시험이 깨졌다).

> ⚠️ **v4.48 (발표 중 재생 조작 — 편집기 실시간 플레이바 · 재생 구간 2단계)** — 구현 기준(현행). 2026-12-20 오너 요청
> - **편집기·휴대폰 리모컨만**: 따라가는 세션의 발표 화면이 지금 장의 영상(영상 요소 · 소리 켠 배경 영상)이나 구간 안 사운드 트랙을 틀면 상단바 아래 흐름 안에 `#live-media`
>   (`client/editor/live-media.js` — [▶/⏸] 이름 ── 막대 ── 0:42.1 / 3:15.0). 누르기·끌어 놓기(놓을 때 한 번) · 키보드 ←/→ 5초(Shift 15초)·Home/End(누르는 동안은 손잡이만 — 300ms 쉬거나 키를 떼거나 떠날 때 한 번) · Space/Enter = 재생/멈춤. 검토자 = 보기만(단추 꺼짐).
>   그리는 값은 **발표 화면이 알린 위치**(알림 사이만 지난 시간으로 이어 그린다) · 보낸 값은 다음 알림이 같아질 때까지(1.5초) 유지 · 10초(`FRESH_MS`) 소식이 없으면 내린다 ·
>   알림의 장(index)이 편집기가 아는 발표 위치와 다르면 영상 줄은 그리지 않는다(트랙만). 서랍 시작(`syncTopbarHeight`)은 이 띠 아래(줄 수가 바뀌어도 다시 잰다).
> - **명령 = 도구 `present_media(op: seek|pause|play, t?, key?, session?, nonce?)`**(access change · live · `remote:false` — 원격 MCP 목록 그대로, stdio MCP·CLI에는 있다).
>   상태를 남기지 않는다(세션 행 읽기 1 · 쓰기 0) → 이벤트 `present-media` → 그 세션의 발표 화면에만 `{type:"media-cmd"}`(church.js · adapters/ws.js). 클라우드는 소켓 도구(`WS_TOOLS`)로도.
>   같은 브라우저 발표 창엔 BroadcastChannel "lyra-present" `{type:"media"}`로 바로 — 발표 창은 편집기 탭(origin)마다 **가장 큰 nonce**를 기억해 같은 명령의 두 번째 사본도, 늦게 온 예전 명령도 버린다.
>   서버가 실패하면(직통은 이미 적용) 편집기 토스트 "이 컴퓨터의 발표 창만 바뀌었습니다 — 다른 기기의 발표 화면은 그대로입니다"(재생 위치는 서버 상태가 아니라 되돌리지 않는다) —
>   단 **이 브라우저에서 그 세션의 발표 창 알림을 10초 안에 받았을 때만**(`bcPresenterAt`). 아니면(휴대폰 리모컨 · 발표 창이 다른 PC) 보통 실패 문장 · 로그인이 끝났으면 [다시 로그인] 띠 그대로.
> - **발표 화면**(presenter.js `onMediaCmd` · `reportMedia`): 대상 key = `v:<장 id>:<n>` · `bg:<주소>` · `t:<트랙 id>`(없으면 재생 중인 첫 것). seek는 그 대상의 재생 구간(play_start~play_end, 없으면 0~길이) 안으로.
>   **영상 대상은 맨 위 스테이지가 지금 장일 때만**(`makeStage`가 `data-slide-id`를 단다): 넘기는 사이(그림 디코드·영상 첫 장면 ≤0.7초)엔 옛 장의 스테이지라
>   그 영상을 새 장 이름으로 알리거나 seek하지 않는다(나가는 장의 영상이 출력에서 튀던 것 — 그 틈의 영상 명령은 버린다). 스테이지를 바꾼 바로 뒤 알린다.
>   바닥으로 올린 배경 층(`state.bgLayer`)의 소리 켠 배경 영상도 **그 층이 이 장의 배경일 때만**(`state.bgKey === liveKey(slide)`) — 배경이 다른 장으로 페이드하는 동안 나가는 배경을 옮기지 않는다.
>   트랙 ⏸ = `userPaused` — 같은 구간의 다음 장에서 저절로 다시 틀지 않는다(구간을 나가면 풀림). 멈춘 트랙(⏸ · 구간을 다 튼 것)을 seek만 해도 `userPaused`(▶까지 그 자리). ▶이 막히면(소리 켠 영상·사용자 동작 없음) 멈춘 채 알린다 — **출력에 안내를 띄우지 않는다**.
>   위치 알림 `{type:"media-state", tab, seq, items:[{key, kind, label, t, d, paused, start, end}]}` = **실제로 재생 중일 때만** 1초에 한 번 · 멈춤·끝남·블랙아웃이면 바뀔 때(이벤트) + 4.5초 심장 박동(`MEDIA_BEAT_MS`) · 최소 150ms 간격 · 없어지면 한 번 빈 목록.
>   (따르는 편집기가 없어도 보낸다 — 세션마다 viewer 수를 발표 창에 알리려면 두 런타임에서 접속·끊김·따라가기 바꿈·Hibernation을 맞춰야 해서 뺐다. 멈춘 창 하나 = 하루 약 17,300 메시지 ≈ DO 요청 860 — 심장 박동은 1초 틱에서 재므로 실제 5초 간격.)
>   서버는 다듬어(`readMediaState`) 그 세션을 따르는 편집기에만 전한다 — **저장 없음 · 메모리만** · 소켓마다 초당 8개 상한(`mediaStateLimiter`). 같은 브라우저 편집기엔 BroadcastChannel로도(seq로 한 번만).
>   **발표 출력에 요소를 만들지 않는다**(이미 있는 `<video>`·`<audio>`만 만진다 — 시험이 조작 전후 요소 목록을 비교).
> - 시험: `tests/live-media.test.js` 11(present_media 검사·역할 · readMediaState · 상한 · 소스 가드 — 출력에 요소 없음 · 스테이지 장 id · 바닥 배경 층 bgKey · 알림 빈도 · 키보드 · 직통 실패 문장),
>   `tests/e2e-livemedia.js` 63개(설치판) / `--cloud` 64개(wrangler dev — 검토자 403·단추 꺼짐 · 행 쓰기 0) / `--base=<주소>`(스테이징 — 머리는 `LYRA_E2E_HEADERS`).
>   같은 브라우저 · 둘째 발표 창 · 다른 문맥(다른 기기) · 구간 맞춤 · 트랙 멈춤 유지 · 다 튼 트랙 옮겨 두기 · 키 길게 누르기 · 알림 빈도(재생/멈춤) · 서버 실패 토스트(설치판 — 같은 PC 발표 창 있음 = 나뉜 문장 · 발표 창 없는 기기 = 보통 문장) ·
>   **넘기는 순간의 경합**(들어오는 장 영상을 1.2초 늦추고 틈에 seek → 나가는 영상 seeking 0 · 바에 옛 길이 없음 · 소리 켠 배경 영상 → 단색 페이드 100ms 안 seek → 나가는 배경 seeking 0 · 바에서 그 줄 내림) · 휴대폰 390 · 아이패드 820(손가락 44px) · WebKit 편집기·발표 창 · 지연(손 뗌 → 발표 창 seeking).
>   알아 둘 것: 편집기는 처음 본 발표 창(primary)을 그린다(그 창이 닫히면 10초까지 옛 값) · 반복 구간 영상의 이어 그리기는 구간 끝에서 멈췄다가 다음 알림에 시작으로 · CLI·stdio MCP의 present_media는 설치판 서버의 발표 창에 닿지 않는다(present_goto와 같은 기존 한계) · 역할 change = 자동화 봇도(present_goto와 같다).

> ⚠️ **v4.47 (재생 구간 — 영상·음원을 중간부터 / 여기까지)** — 구현 기준(현행). 2026-12-20 오너 요청(핫픽스)
> - 영상 요소(`elements[].type === "video"`)와 사운드 트랙(`services.tracks[]`)에 선택 필드 **`play_start`·`play_end`(초)**. 없으면 예전 그대로(시험이 지킨다).
>   규칙은 `client/shared/media-range.js` 하나(`applyPlayRange` — 발표·편집 미리보기·공개 보기 공용, layer-renderer가 `./media-range.js`로 부른다 → 보기 화면 사본 `v/_/media-range.js`).
>   시작 지점부터 틀고 끝 지점에서 파일 끝처럼 멈춘다(영상은 마지막 장면 그대로) · 반복이면 구간 안에서 돈다. 트랙은 끝 지점이나 끝 장 중 먼저 오는 곳에서 멈추고, 다 튼 뒤엔 같은 구간 안에서 다시 틀지 않는다(구간을 나갔다 오면 다시 시작 지점부터).
> - 도구: `add_track`·`update_track`이 받는다(null = 지움) · 영상 요소는 `set_slide_elements`·`update_elements` 그대로. 화면 = 편집기 플레이바(`client/editor/playbar.js` — ▶ 미리 재생 · 시간 · 시작/끝 손잡이 끌기(포인터 = 마우스·손가락, 키보드 ←/→) · 현재 위치를 시작으로/끝으로 · 구간 초기화)를
>   영상 요소 속성과 사운드 탭 트랙마다(예전 "▶ 미리듣기" 단추 대신). **발표 출력에는 아무것도 없다.** 시험 `tests/e2e-playrange.js` 45개(설치판 서버 스스로 · 데스크톱/아이패드 820/휴대폰 390).
> - **리뷰 손보기(PR #35)**: 파일(url)을 바꾸면 구간을 지운다(편집기 URL·올리기 · `update_track`에 구간을 같이 안 보냈을 때) · 파일 길이를 알면 맞춘다(`fitToDuration` — 시작 ≥ 길이 − 0.1초면 구간을 버리고 예전처럼, 끝 ≥ 길이면 파일 끝. Chromium이 1초에 12번 seek하던 것) ·
>   편집기 미리보기는 **한 번에 하나 · 안 보이면 멈춤**(고른 영상 요소가 아니게 되면 놓는다 `pbRelease` · 탭 바꾸기 · 요소 지우기 · 예배 바꾸기 · 발표로 넘기기 = `stopTrackPreview`가 모두 멈춘다) ·
>   손잡이 키보드는 바만 움직이고 400ms 멈추거나 떠날 때 한 번 저장 + 다시 그린 뒤 포커스(`fkey`) · 끝 뒤에서 "현재 위치를 시작으로" = 끝을 지움 · 기록 탭 "재생 구간 바꿈" · 여러 장 적용(`commitEls(["play_start","play_end"])`).

> ⚠️ **v4.46 (클라우드 PWA — 앱으로 설치: PC 크롬·엣지 · 아이폰 · 아이패드)** — 구현 기준(현행). 2026-12-20 오너 요청 "pwa도 지원하도록 해줘"
> - **클라우드 빌드만**: `cloud/scripts/build-assets.js`가 `cloud/pwa/`(매니페스트 · 아이콘 · sw.js)를 public/에 두고, **편집기 HTML(/editor/ · /)에만** 머리 태그를 넣는다 —
>   `<link rel="manifest" crossorigin="use-credentials">`(Access 뒤라 쿠키 없이 받으면 302) · theme-color · apple-mobile-web-app-*(상태 막대 black-translucent) · apple-touch-icon · viewport-fit=cover.
>   **발표 화면·보기 링크·설치판(client/ 그대로) HTML은 바뀌지 않는다**(시험이 바이트 비교). 매니페스트 = 이름 Lyra · standalone · 범위 `/` · 시작 `/editor/` · 아이콘 = 기존 리라 그림(어두운 판 · maskable · 180).
> - **sw.js(범위 `/`)**: 껍데기(/editor · /presenter · /shared · /themes · /fonts · /pwa · /)만 **네트워크 먼저 → 사본은 페이지 이동이면 fetch 실패 때, 하위 파일이면 `navigator.onLine === false`일 때만**(로그인 만료로 다른 출처로 돌려진 실패에 옛 사본을 섞지 않는다) · 페이지 캐시 열쇠 = 꼬리 없는 경로(`?s=`·`?service=` 무시) · 저장은 `e.waitUntil` 안. `/api /ws /mcp /uploads /_migrate /v /cdn-cgi /vendor`는 가로채지 않는다
>   (크롬 정적 경로 규칙 `addRoutes`로 서비스 워커를 깨우지도 않는다) · GET이 아니거나 Range(영상)면 그대로. 캐시 = 200 · 같은 출처 · `redirected` 아님 · no-store 아님 · 페이지는 HTML, 파일은 HTML 아님
>   → **Access 로그인 화면·302는 들어가지 않는다**(페이지 이동이 Access로 돌려지면 opaqueredirect 그대로 → 로그인 화면). **skipWaiting·clients.claim 없음** — 새 버전은 기다렸다가 앱을 다 닫고 다시 열 때.
>   빌드 번호 = public/ + sw.js 원본 해시(`lyra-shell-<번호>`, 활성화 때 예전 것만 지움) · `_headers` = sw.js·매니페스트 no-cache. 정적 자산이라 Worker CPU 0.
>   오프라인 발표 준비(3단계)를 만들 때는 **이 서비스 워커를 늘린다**(둘을 두면 범위 `/`를 두고 다툰다).
>   **끄기 = `cloud/pwa/sw-killswitch.js`**(저장소에만 · 서빙 안 함 — skipWaiting → `lyra-shell-*` 지움 → unregister, 열린 창 새로 고침 없음): 문제가 생겼을 때 · **Worker를 v4.46 이전으로 되돌릴 때 반드시 같이 낸다**(`docs/cloud-cutover.md` 6-2).
> - **편집기**(`client/shared/pwa.js` — 발표 화면·보기 링크는 싣지 않는다): `applyCloudUi`가 `initPwa` → 등록(`updateViaCache:"none"`, 열어 둔 편집기는 한 시간에 한 번 `update()`) ·
>   **계정 메뉴 "앱으로 설치"**(`#install-app`, 이미 앱이면 숨김). `beforeinstallprompt`는 **머리의 인라인 스크립트(build-assets가 넣는다)가 가장 먼저** preventDefault + `window.__lyraBip`에 보관(whoami를 기다리면 늦어 안드로이드 미니 막대가 뜰 수 있었다 — 리뷰 실측) → pwa.js가 이어받고 메뉴를 누를 때만 `prompt()`
>   (같은 브라우저 발표 창이 있으면 먼저 앱 안 확인 — 설치 창이 전체 화면을 풀 수 있다) · 그 밖(아이폰·아이패드·맥 사파리·파이어폭스)은 앱 안 안내창(`installSteps` — 아이폰·아이패드: 처음 열 때 한 번 이메일 코드 로그인 · ▶ 발표는 사파리에서 열려 따로 로그인할 수 있음).
>   메뉴는 편집기 `closeMenus`로 닫는다(aria-expanded) · `display-mode: fullscreen`(F11)은 앱으로 보지 않는다.
>   새 버전 = **이 페이지가 updatefound → installed를 본 때만** 편집기 토스트 한 번(열 때 `reg.waiting`만으로는 안 알림 — 다른 창이 열려 있으면 열 때마다 떴다) — "이 화면은 새로 고치면 적용 · 나머지는 Lyra 창을 모두 닫았다 열 때"(발표 창엔 없음).
> - **안전 영역**(editor.css — env()는 브라우저 탭·설치판에서 0): body 위·옆 · `.layout`/`.tiles-view` 아래 · 아이패드 서랍 오른쪽·아래 · 휴대폰 속성 화면 위 · 충돌 안내 위.
> - 스테이징(합성, 2026-12-20): Access 뒤 매니페스트·아이콘·sw.js 200(쿠키/토큰) · 크롬 설치 조건 오류 0 · 서비스 워커 활성·편집기·발표 화면을 맡음 · 로그인을 빼고 새로 고치면 Access 로그인 화면(캐시된 편집기 아님) → 다시 로그인하면 앱 · 캐시에 Access·HTML 찌꺼기 없음.
>   시험 도구 주의: 서비스 워커 스크립트는 브라우저가 직접 받아 CDP `Network.setExtraHTTPHeaders`(페이지)가 안 실린다 → 브라우저 대상 `Fetch.enable`로 토큰을 싣는다(사람은 Access 쿠키라 해당 없음).
> - 시험: `cloud/test/pwa.test.js` 19(서비스 워커 규칙 · 사본 조건 · 캐시 열쇠 · 설치 안내 · 끄기용 · 빌드 산출물 · 소스 가드), **`cloud/test/e2e-pwa.js` 50개**(스스로 wrangler dev 8801 · CDP 9351 — **whoami를 붙잡아 둬도 defaultPrevented·메뉴 = 진짜 설치 창** · 설치 조건 · 캐시 = 껍데기만 · 메뉴 · 발표 화면 흔적 없음 ·
>   끊긴 채 넘기기·새로 고침 · 새 버전 토스트(편집기만 · 새로 연 편집기는 다시 안 띄움)·기다림 · 보기 링크 · standalone 흉내 + CDP 안전 영역 47/34px 데스크톱·아이패드 820·휴대폰 390).
>   **못 본 것**: 진짜 아이폰·아이패드 홈 화면 앱(사파리와 로그인 저장소가 따로 — 처음 한 번 이메일 코드), 설치한 앱에서 ▶ 발표 새 창이 어디서 열리는지(크롬 앱 창 · iOS).

> ⚠️ **v4.45 (바꾼 기록 · 되돌리기 — 클라우드 편집기 오른쪽 패널 [속성 | 사운드 | 기록])** — 구현 기준(현행). 2026-12-18 오너 결정(C안: 예배마다 기록 목록 + 되돌리기)
> - **편집자·관리자만**: 탭(`#ptab-history`)은 `applyCloudUi`가 whoami 역할로 보인다(검토자 · 방송실 PC 토큰 · 자동화 봇엔 없음). 도구 5개 `cloud/src/history.tools.js` = 모두 **`min_role: "editor"` + `remote: false`**
>   (`list_edit_log` · `get_slide_versions` · `restore_slide_version` · `undelete_slides` · `restore_snapshot_as_service`) → 원격 MCP 목록 수 그대로. 기록 읽기는 "changed"를 내지 않는다. **설치판에는 없다**(클라우드 DO만).
> - **`edit_log`**(DO, 한 줄 = 성공한 쓰기 한 번 — 편집기 HTTP·소켓 · 원격 MCP · 주보 자동화): 시각 · 예배 · 행위자(`actorLabel`) · 종류 person/ai(원격 MCP)/auto(봇) · 도구 · 장 id(100개까지)+수 · 받은 rev ·
>   짧은 한국어 요약(`cloud/src/edit-summary.js` `summarizeEdit` — 순수 함수 하나, set_slide_elements는 예전/새 요소를 비교해 글자·위치·크기·색·글꼴·요소 더함/지움) · 따온 글 ≤40자.
>   Registry `execute()`의 `ctx.audit`(before/after) 한 곳에서 남긴다 — 안쪽 도구 호출(`_inner`)은 세지 않는다 · 기록이 실패해도 쓰기는 그대로. 색인 하나(`service_id, id`).
> - **`slide_versions`**(WITHOUT ROWID, PK slide_id+rev): 장 내용이 바뀌거나(rev가 바뀔 때) 지워지기 **직전의 행**을 SQLite 트리거가 같은 트랜잭션에서 복사(`INSERT…SELECT`) — 모든 쓰기 길을 잡는다.
>   예배째 지우기(cascade)는 복사하지 않는다(그건 스냅샷이 맡는다). 둘 다 **90일** 뒤 정리(KST 하루 한 번, `do_meta edit_log_pruned`).
> - **되돌리기**: "이 때로 되돌리기…" = 앱 안 창(고침 전 · 뒤 · 지금 썸네일) → `restore_slide_version`(내부는 `restore_slides`, base_rev = 창을 연 때의 rev — 그 사이 남이 고쳤으면 CONFLICT "그 사이 OO님이…", 아무것도 안 바뀜).
>   창은 판의 **숨김이 지금과 다르면** 그 카드에 "⚠ 되돌리면 숨긴 이 장이 다시 보입니다 / 이 장이 숨겨집니다"를, 숨긴 판 카드엔 "숨김" 표를 단다(판 = 요소·배경·**숨김** — 예배 중 몰래 다시 보이지 않게).
>   "되살리기" = 지운 장을(`undelete_slides`) **지울 때 바로 앞 장 뒤로 → 그 장이 없으면 바로 뒤 장 앞 → 둘 다 없으면 예전 번호(지금 길이로 자름)**. 지우기 트리거가 `prev_id`·`next_id`를 같이 남긴다(색인으로 두 번 찾기).
>   여러 장은 예전 자리 순으로 하나씩 — 한 번에 지운 묶음은 먼저 되살린 장 뒤로 이어 붙는다(`undeletePlacement`, 그 사이 위에 장이 더해지거나 이웃이 지워져도). 예전 DO(이 열 없던 첫 판)는 `migrateEditLog`가 열을 더하고 트리거를 바꾼다(비파괴).
>   되돌림·되살림도 한 줄이 되어 다시 되돌릴 수 있다(⌘Z 대상은 아니다 — 기록 줄에서 되돌린다). 이 예배를 발표 중인 세션이 있으면 먼저 위험 확인.
> - **스냅샷**: 예배마다 **하루 첫 고침 전**(빈 예배 제외)과 **한 번에 10장 이상 지우기 전** 자동으로 `service_snapshots`(reason `auto-…`). **칸이 둘**(`takeSnapshot`, 오너 결정 2026-12-18):
>   자동 = 예배마다 최근 **14개**(`SNAPSHOT_KEEP_AUTO`), 그 밖(주보 Base 등) = 최근 **30개** — 한 칸이 넘쳐도 다른 칸은 지우지 않는다(자동 스냅샷이 주보 Base 스냅샷을 밀어내지 못한다).
>   "스냅샷…" 목록 → **새 예배로 되살리기**(`import_service` — 덮어쓰지 않는다). 자동 스냅샷은 `servicePayload`(core/tools/service.tools.js — **SQL만, 동기**)로 뜬다:
>   예전엔 export_service 도구를 불러 첨부마다 R2 HEAD를 기다려 그날 첫 저장이 첨부 수만큼 늦었다. 날 표시(`snappedDay`)는 기다리기 전에.
> - **스냅샷 읽기(`get_service_snapshots`) = `min_role: "automation"`**: 자동 스냅샷은 기록이라 편집자·관리자만 본다. 자동화 봇은 주보 스킬이 Base가 바뀌었을 때
>   최근 Base 스냅샷과 비교하느라 원격 MCP로 부른다 → 봇에겐 `auto-…`가 아닌 것(Base 등)만(목록·snapshot_id 모두). 검토자(방송실 PC 토큰)는 못 부른다 — 원격 MCP 목록에서도 빠진다
>   (설치판 계약 `tests/mcp.test.js`: 원격 검토자 읽기 23 · 자동화·편집자 = +스냅샷 1 +쓰기 37). 설치판(로컬 관리자)은 그대로 전부.
> - 들어가는 길: 탭 · **⚙예배 → 기록…**(`#history-open`, 편집자·관리자만 — 사운드…와 같은 길 `openHistoryTab`: 타일 보기면 리스트로 · 아이패드 서랍 열기 · 휴대폰 속성 화면) · 탭 줄 ←/→/Home/End(roving tabindex, aria-label) · 손가락 기기 탭·거르기·줄·단추 44px.
> - 화면: 날짜 머리 · 거르기(전체 / N번 장만 / 사람 / AI·자동화) · 같은 사람·같은 장·같은 종류·5분 안은 한 줄로 묶음("3번 고침 · 묶음", 처음 글 → 마지막 글) · 100줄씩 "더 보기" ·
>   누가 고치면(900ms 뒤) **첫 쪽만 다시 받아 앞에 붙인다**(`loadHistory({ refresh })` — "더 보기"·처음 읽기가 가는 중이면 다시 읽기를 900ms 미룬다 · 버린 답도 마지막 읽기면 `loading`을 푼다(`hist.loadSeq`) — 줄을 비우지 않고 "더 보기"로 늘린 줄·보던 자리 그대로: 맨 위에 보이던 줄 `data-anchor`를 같은 높이로) · 줄을 누르면 그 장(휴대폰은 편집 화면) ·
>   사람은 이메일 앞부분(전체는 풍선·길게 누르기) · AI 배지(+클라이언트) · `bot:weekly-bulletin` = "주보 자동화". 슬라이드 속성 맨 위 "마지막 수정 … · 이 장 기록 ›". 아이패드는 속성 서랍 안, 휴대폰은 속성 탭 안(줄·단추 44px).
>   발표 화면(출력)·공개 보기 링크에는 아무것도 없다. CSS는 파일 끝 `@media only screen and (…)`(편집기 소스 가드가 첫·마지막 `@media (…)`/`@media screen and (…)` 블록을 읽는다).
> - `migrate.js sync`·`rollback.js`는 표 목록이 명시라 두 표를 옮기지 않는다(시험이 지킨다) — 단 sync가 장을 고치거나 지우면 트리거가 판을 남긴다(무해).
> - **Worker를 예전 버전으로 되돌리면** 표·트리거는 남는다 — 쓰기는 그대로 되고(시험) 바뀐 장마다 판 한 줄만 쌓인다(정리 없음, 주 500번 고침 ≈ 0.5~1.5MB). 자세히 = `docs/cloud-cutover.md` 6-1절.
> - 비용(로컬 wrangler 실측 — 요청당 x-lyra-rows-*): 한 장 글자 고침 읽기 5 · 쓰기 5 · 배경 4장 읽기 21 · 쓰기 11 · 장 지우기 읽기 18 · 쓰기 11 · 기록 19줄 읽기 20 · 쓰기 0.
> - 시험: `cloud/test/history.test.js` 24(요약 함수 · 스냅샷 두 칸 · 예전 Worker로 되돌림 · 줄 · 판 · 역할 · 원격 비노출 · 쪽 넘김 · 되돌리기 충돌/성공 · 되살리기 자리(위에 더함 · 이웃도 지움 · 앞뒤 다 없음 · 묶음) ·
>   예전 DO 열 더하기 · 첫 저장 스냅샷 R2 HEAD 0 · 동시 첫 저장 스냅샷 하나 · 스냅샷 역할 · 정리 · 소스 가드 — 도구는 `_history-probe.js` 따로 띄운 프로세스),
>   **`cloud/test/e2e-history.js` 98개**(스스로 wrangler dev 8800 · CDP 9350 · 아이패드 820/휴대폰 390/데스크톱 1440 — 되돌리기 창 열 수·44px·숨김 알림은 기기마다, 바꾸는 시험은 데스크톱에서 마지막 ·
>   130번 고친 뒤 "더 보기" → 남이 고쳐도 줄·자리 유지 · "더 보기" 요청을 CDP Fetch로 잡아 둔 채 남이 고쳐도 예전 줄이 붙고 단추가 돌아온다). **`tests/source-integrity.test.js`** = 병합 충돌 흔적(<<<<<<< ======= >>>>>>>)·CSS 괄호 짝 가드
>   (리베이스 때 editor.css에 `=======`가 남고 사운드 탭 @media가 안 닫혀 휴대폰 되돌리기 창 1열 규칙이 조용히 버려졌다 — 다른 시험은 모두 통과했었다).

> ⚠️ **v4.44 (사운드 탭 — 사운드 트랙을 ⚙예배 메뉴에서 오른쪽 패널 탭으로 · 어디서 소리가 나는지 · 썸네일 스피커)** — 구현 기준(현행). 2026-12-18 오너 요청
> - ⚙예배 → "사운드 트랙…" 창(`#sound-modal`)을 없앴다. 오른쪽 패널 머리 `.panel-head` = 탭 **[속성 | 사운드 N]**(`#ptab-props`·`#ptab-sound`, `setPanelTab`) — 모든 폭에서 맨 위(sticky).
>   ✕ 닫기(`#props-close`)는 서랍(768~1200px)에서만 보인다(데스크톱·휴대폰은 `.panel-close { display: none }` — 예전엔 머리째 숨겼다). 휴대폰은 아래 탭 "속성" → 그 안의 [사운드].
> - 사운드 탭(`#sound-pane`) = 예전 창이 하던 일 그대로(추가·이름·미리듣기·삭제(앱 안 확인)·시작/끝·반복·볼륨·시작 페이드) + 트랙마다 **재생 [3장] – [8장] · 6장**(장 번호 = 그 장으로 가기 `jumpToSlide`, 휴대폰은 편집 화면으로)
>   + **소리 켠 영상** 묶음(영상 요소 `!muted` · 배경 영상 `muted: false` — 렌더러와 같은 규칙). 탭 옆 수 = 트랙 + 소리 켠 영상 장. 다시 그리기는 내용이 바뀔 때만(`soundSig` — 이름 칸 포커스·볼륨 끌기를 끊지 않게). 탭을 떠나면 미리듣기 멈춤.
> - 규칙은 `client/shared/sound-usage.js` 하나(`trackWindow` = 발표 화면 presenter.js와 같은 구간 규칙 — 시험이 소스로 비교 · `slideSoundMap` · `soundVideos`).
> - 썸네일 **오른쪽 위 작은 스피커**(`.sound-thumb`, 리스트 16px · 타일 22px, 풍선 = 트랙 이름 · "소리 켠 영상") — 예전 제목 옆 ♪ 대신. 편집기에만(발표 출력·보기 링크엔 없다).
> - **리뷰 손보기(PR #32)**: 다시 그리기는 칸(INPUT·SELECT)을 만질 때만 미루고 그땐 서명을 남기지 않는다 → 칸을 떠나면(focusout) 다시 그린다(예전: 장 번호 단추를 누른 뒤 남의 트랙 추가가 탭을 바꿀 때까지 안 보였다) · 다시 그린 뒤 포커스는 같은 단추로(`data-fkey`).
>   끝이 시작보다 앞 = "구간 없음 — 끝이 시작보다 앞(발표에서 재생 안 됨)"(`trackWindow`는 발표와 같게 두고 쓰는 쪽에서 가른다) · 파일(url) 없는 트랙은 표시 안 함(발표 `syncTracks`와 같다, 탭엔 "음악 파일 없음") · 숨긴 장 번호엔 "숨김".
>   **⚙예배 → 사운드…**(`#sound-open` → `openSoundTab` — 타일 보기면 리스트로, 아이패드는 서랍, 휴대폰은 속성 화면). 미리듣기는 예배 바꾸기·서랍 닫기·휴대폰 속성 화면 떠나기·타일 보기에서도 멈춘다.
>   **아이패드 폭(768~1200px)**: 52px 썸네일엔 발표중 배지·이름표가 스피커를 덮어서 썸네일 대신 줄의 종류 글자 앞(`.sound-meta`). 손가락 기기: 탭·사운드 탭 단추·칸 44px(`.col.panel button:not(.swatch)` 40px보다 무겁게).
>   탭 줄 ←/→/Home/End(고른 탭만 tabIndex 0 — 다음 탭도 `.panel-tab`이면 따라온다) · 읽는 이름 "사운드 N개" · 스피커 아이콘은 미리 만든 노드 복제(`speakerMark`).
> - 시험: `tests/sound-usage.test.js`(규칙·소스 가드) · `tests/editor-mobile.test.js`(✕ 닫기 가드 갱신) · **`cloud/test/e2e-sound.js` 53개**(스스로 wrangler dev 8799 · CDP 9349 · 데스크톱 1440/아이패드 820/휴대폰 390 · `--before`는 main에서 비교 사진만). `e2e-mobile.js`는 `E2E_CDP_PORT`로 CDP 포트를 비켜 갈 수 있다.

> ⚠️ **v4.43 (로그인 끝나기 전 알리기 — 클라우드 편집기)** — 구현 기준(현행). 2026-12-08 오너 결정: Access 세션(24시간)·설정은 그대로, **알리기만**
> - 왜: Access 토큰의 끝나는 때는 로그인할 때 정해지고 새로 고쳐도 늘지 않는다. 예배 중에 끝나면 이미 띄운 발표 창은 자기 키·같은 브라우저 직통으로 넘어가지만,
>   편집기·휴대폰 리모컨의 넘기기는 소켓 `AUTH_EXPIRED` → HTTP는 Access가 다른 출처 로그인 화면으로 돌려 **조용히 실패**했다(다른 화면이 따라오지 않는다). 새로 고치면 로그인 화면.
> - **whoami.auth_expires_at · auth_expires_in**(사람만): Worker가 확인한 exp를 사람의 `/api/*`에도 `x-lyra-auth-exp`로 싣는다(예전엔 `/ws`만) → DO `ctx.cloud.authExp`.
>   서비스 토큰은 예전 `expires_on` 그대로 · `/mcp`에는 싣지 않는다 · 설치판 변화 없음. 행 쓰기·넘기기당 요청 늘지 않음.
> - **규칙**(`client/shared/login-expiry.js`, 순수): 끝나기 **6시간 전부터** 상단바 아래 띠 `#login-banner`(시각 "오늘 오전 10:12" · [다시 로그인] · ✕). ✕로 닫으면 이 기기에 기억
>   (`localStorage lyra.loginNotice` — 같은 끝나는 때 동안) · **1시간 전에 한 번 더** · 끝나면 닫을 수 없는 빨간 띠. ▶ 발표 세션 고르기 창 맨 위에도 같은 안내(닫기와 무관).
>   끝나는 때 = whoami를 받은 때 + auth_expires_in(브라우저 시계가 틀려도 남은 시간은 맞다). 30초마다·화면 복귀 때 로컬로만 본다 — whoami는 단계가 바뀔 때 · 띠가 보이는 동안 화면 복귀/포커스(1분에 한 번) ·
>   **끝남 띠가 떠 있으면** 성공한 도구 호출(`onToolOk`)·소켓 hello 뒤·2분마다 — 살아 있으면 띠를 걷거나 낮춘다(다른 탭에서 다시 로그인 · 잘못된 판정). 넘기기마다 붙는 요청은 없다.
>   띠는 **상단바 다음 흐름 안**(고정 위치 아님 — 순서 머리 ☑ 선택·캔버스 도구줄·휴대폰 목록을 덮지 않는다, 속성 서랍은 띠 아래에서) · 뜻이 바뀔 때만 다시 그린다(포커스 유지) · 곧 끝남 role status · 끝남 role alert. 휴대폰(≤767px)은 띠의 둘째 줄(이메일 코드 안내)을 숨긴다 · 끝나는 때를 모르는데(whoami 실패) 서버가 끝났다 하면 시각 없는 빨간 띠.
> - **[다시 로그인]** = `logout({ relogin: true })` — 같은 확인(저장 기다리기 · 같은 브라우저 발표 창 경고)에 제목만 "다시 로그인할까요?"(이메일 코드 · 새 24시간) → Access 로그아웃 사슬.
>   어느 세션이든 발표 중이면(다른 기기) 위험 확인(첫 포커스 [취소]) + "이 기기의 넘기기는 이메일 코드를 넣을 때까지 멈춥니다".
> - **끝난 뒤 실패**: `api.js`가 연결 실패에 `code: "NETWORK"`, 로그인 화면으로 돌려진 응답(redirected·JSON 아님 — 예전엔 빈 `{}`로 "성공")에 `AUTH_LOST`를 붙이고 `onAuthLost`로 알린다.
>   편집기는 `isAuthLost`(AUTH_EXPIRED·AUTH_LOST·401, 연결 실패는 **끝나는 때가 지났을 때만** — 오프라인 오해 방지)면 빨간 띠 하나(겹겹이 없음) + 오류 토스트 "로그인이 끝나 넘기지 못했습니다"(5초에 한 번).
>   `serverRefused`는 NETWORK·AUTH_LOST·401을 거절로 보지 않는다(같은 브라우저 발표 창 직통을 취소하지 않는다).
> - **발표 화면(출력)에는 아무것도 그리지 않는다**(크로마키 v4.42) — 창 모드에도 없음. 같은 노트북 발표 창은 편집기 띠·로그아웃 확인이 대신 알린다. 방송실 PC(서비스 토큰)는 해당 없음.
> - 시험용 흉내: localhost + `LYRA_DEV_AUTH_BYPASS`에서만 머리 `x-lyra-dev-exp` 또는 쿠키 `lyra-dev-exp`(초) · 지나면 Worker가 Access처럼 다른 출처로 302(`dev-access.invalid`).
> - 시험: `tests/login-expiry.test.js` 29(규칙·문장·whoami·Worker 라우팅·서명한 시험 JWT → whoami = exp·callTool AUTH_LOST(fetch 흉내)·다시 로그인 문장·소스 가드), **`cloud/test/e2e-login-expiry.js` 64개**(스스로 wrangler dev 8798 · CDP 9348 · 데스크톱/아이패드 820/휴대폰 390 ·
>   7시간 없음 · 5시간 띠 · 44px · 덮지 않음 · 포커스 유지 · ✕ 기억 · 같은 끝나는 때로 1시간 한 번 더(페이지 시계 당김) · 세션 고르기 · 다시 로그인 확인/주소 · 같은 브라우저 발표 창 경고 · 끝난 뒤 넘기기(데스크톱·휴대폰 리모컨 — 보이는 토스트) · 다시 로그인되면 띠가 걷힘 · 다른 기기 발표 중 위험 확인 · 기본 대화상자 없음).

> ⚠️ **v4.42 (크로마키 출력 — 검정·겹침 없는 발표 화면)** — 구현 기준(현행). 2026-12-08 오너 보고 "페이드 중간에 검은 화면이 나와 크로마키에 비친다" + 오너 결정(남은 검정 모두) + 리뷰 6가지
> - **원칙**: 출력의 어느 프레임·어느 자리에도 지금 장(전환 중이면 두 장)에 없는 색이 나오지 않는다. 블랙아웃(B)만 일부러 검정.
> - **페이드 = 진짜 크로스페이드**(`client/presenter/presenter.js` `transitionTo`): 예전엔 스테이지(`.slide-layers`, 바탕 #000)를 불투명으로 얹고 안의 층만 0→1로 올려
>   첫 프레임이 검정이었다(실측 밝기 133→0→133). 지금은 새 스테이지를 **통째로** 0→1, 이전 장은 아래 그대로. 바닥 영상을 이어 쓰면(`canReuseLive`) 두 스테이지 모두 투명 → 이전 1→0 · 새 0→1.
>   아래 장은 전환이 실제로 끝난 뒤(`anim.finished`) 치운다. 밀기(slide)는 둘 다 불투명.
> - **늦은·실패한 배경 = 이전 배경을 그대로 둔다(상한 없음)**: 배경 영상이 400ms 안에 첫 장면을 못 내면 그 영상 층을 새 스테이지 **바로 아래로** 들어 올리고(`liftLiveBg` — 새 스테이지는 투명)
>   그 아래 이전 장의 배경이 첫 프레임까지 비친다(`liveSettled` → `clearUnder`). 404·응답 없음이면 다음에 넘길 때까지 이전 배경(검정 아님 — 시간 상한 없음). 들어 올리기는 **영상만** — 그림·GIF 배경은 `bg-pending` + `stageSettled`(받을 때까지 이전 배경).
>   그동안 **이전 장의 글씨는 사라진다**(`hideTextBelow` — 새 글씨와 겹치지 않게, 사라진 뒤엔 visibility hidden — 화면 읽기에도 안 잡히게). 대기 중인 장으로의 **밀기는 페이드로** 바꾼다(밀기는 바탕이 불투명해야 해서).
>   같은 영상 장이 대기 중에 이어지면 `<video>`는 하나(다시 시작 없음). 버린 스테이지의 영상은 `releaseMedia`(pause · src 비움 · load())로 놓는다.
>   `renderNow`·`transitionTo`는 같은 순번 `drawSeq` 하나로 늦은 그리기를 버린다.
> - **시작 바탕**: `index.html` `<head>`의 인라인 스크립트(외부 파일은 WebKit이 먼저 한 번 칠해서 안 된다)가 `localStorage["lyra.presenter.backdrop.<세션>"]`({svc, color, bg})를
>   읽어 `--backdrop`을 먼저 칠하고(`?start=`가 다른 예배면 쓰지 않는다), `paintRemembered()`가 그 배경만 있는 자리 스테이지를 그린다 → 시작·새로 고침·다시 연결·세션/예배 바꿈에서
>   첫 장까지 이 세션이 마지막으로 보인 배경. 예배를 받기 전 짧게 검정이 남는 경우 = 기억이 없을 때뿐: **이 세션을 이 브라우저에서 처음 여는 창**(새 세션 · 처음 쓰는 PC) · **`?start=`가 기억과 다른 예배** · **사생활 보호 창** · **사이트 저장소를 지운 뒤**. 받은 뒤에는 디코드 전에 `setBackdrop`.
>   소리 켜기(출력 화면에선 단추를 숨김)는 keydown · pointerdown · pointerup · click 어느 것으로도(아이패드 사파리). 다음 장 영상 미리 받기는 **지금 장의 배경 영상**(바닥 층 `state.bgLayer`, 없으면 맨 위 스테이지)이 받아진 뒤.
> - **레터박스(16:9가 아닌 출력)**: `.screen` 바탕 = `--backdrop`, 넘길 때마다 같은 DUR(360ms)로 섞여 바뀐다(`setBackdrop(slide, DUR)`). 규칙: 단색 → 그 색 · 그라데이션 → 두 색의 가운데 ·
>   **그림·영상 → 예배(테마) 배경색**(그것도 그림·영상이면 검정). 영상 장의 스테이지 바탕(`video-base`, `--stage-base`)도 같은 색 — 영상이 뜨기 전 비는 자리.
> - **겹침 없음**: 출력이 전체 화면(요소 전체 화면 · `display-mode: fullscreen` · 창 = 모니터 크기 — F11·방송실 PC)이면 `html.out-full` → 안내 줄·알림·소리 켜기 단추를 숨긴다(창 모드는 그대로).
>   소리는 아무 키·누르기로 켜진다. 커서는 늘 숨김. 남은 것: 미리 받기·잠들기 방지 영상은 1px·투명.
> - 시험: `tests/present.test.js`(소스 가드 — 크로스페이드 · 크로마 · 리뷰 6가지), **`tests/e2e-fade.js`**(설치판 서버를 스스로 · `PLAYWRIGHT_CORE=<playwright-core 1.58.2 index.mjs>` ·
>   멈춘 11프레임 + 실제 시간 · 단색/그림/영상 · 늦은 영상(진짜 주소로 늦춤) · 404·응답 없는 영상(페이드·밀기) · 대기 중 글씨 겹침 · 같은 영상 이어짐 `<video>` 하나 · 40번 오간 뒤 떠도는 영상 0 ·
>   크로미움/WebKit 1280 · 아이패드 820 · 아이폰 390 = **110개**), **`tests/e2e-chroma.js`**(포트 8797 · 4:3/16:10/F11 × 크로미움·WebKit: 레터박스 색과 섞임 · 새로 고침·같은 주소·`?start=` 다시 열기(API 700ms 늦춤) ·
>   다시 연결 · 세션 바꿈 · 전체 화면 겹침 없음 = **107개** — Playwright 크롬은 요소 전체 화면을 거절해서 흉내, 진짜 F는 `cloud/test/e2e-dialogs.js`). Playwright WebKit은 주소가 바뀌는 순간 빈 검정 캡처를 한 장 주므로(시험 도구 — 페이지 색과 무관) commit 즈음의 그 한 장만 뺀다.
>   새 배경이 늦게 시작한 전환(멈춘 프레임 — 이전 배경을 지키는 길)은 끝점을 "이전 배경 + 새 글씨"로도 보고, 겹친 글자 픽셀의 묽어짐은 허용·검정만 엄격히. `E2E_SLOWV=<ms>`(chroma)로 로컬에서 영상을 늦출 수 있다.
>   기기마다 새 세션을 열고 끝에 닫는다(세션 8개 한도 — 스테이징에 남기면 다음 시험이 막힌다). 시험 안의 이동은 발표 창 키(번호+Enter)로 — **Access 뒤(스테이징) WebKit은 서비스 토큰 머리가 소켓에 안 실려**
>   서버 알림을 못 받는다(크로미움은 실린다): chroma의 "다시 연결 뒤 따라가기·세션이 다른 예배로"는 그 경우 ⏭ 건너뜀으로 찍는다.

> ⚠️ **v4.41 (휴대폰 손보기 — 리스트 썸네일 · 타일 머리 · 타일 보기 아래 탭 · (?) 풍선 · 접속자 사람마다 한 번)** — 구현 기준(현행). 2026-12-07 오너 보고(v4.40 미니멀 정돈 뒤)
> - **접속자 표시 = 사람마다 한 번**: 서버(`core/lib/presence.js`)는 편집기 **창(탭)마다** 한 줄을 보내고 편집기는 그걸 그대로 이름표로 그렸다 → 휴대폰·아이패드·맥에
>   편집기를 열어 둔 사람은 같은 이름이 셋("제 아이디가 세 개"). 프로토콜은 그대로, `client/shared/presence-view.js`(`groupByPerson`·`peopleBySlide`·`personTitle`)가
>   신원(이메일·봇 — " (클라이언트)" 꼬리 뗌, 대소문자 무시)으로 묶는다. 신원 없는 설치판(기기 이름만)은 창마다 따로. 창 수는 **풍선 도움말·aria-label에만**("jyub86 · 창 3개").
> - **휴대폰 리스트**: 썸네일이 줄의 대부분(예전 52px = 15%) — `[번호][썸네일][▲◉/▼✕ 44px]` 아래 `[종류 · 제목]` 한 줄(격자 `.slide-row`, ≤767px).
> - **타일 머리**: 종류 글자 nowrap(휴대폰은 뺀다) · 손가락 기기(`body.touch`)는 단추를 `.cap-acts`로 묶어 둘째 줄(아이콘만 44px · ✕ 늘 보임) — 아이패드에서 제목이 두 글자로 잘리고 ✕가 칸 밖이었다.
>   마우스 데스크톱은 예전 한 줄(`.cap-acts { display: contents }`).
> - **휴대폰 타일 보기엔 아래 탭(순서·편집·속성)이 없다**(`body.mode-tiles` — render()가 붙인다). 탭은 리스트 보기의 화면을 고르는 것이라 눌러도 아무 일이 없었다.
>   나가는 길 = 상단바 [리스트|타일]. "속성"(화면 전체 서랍)을 연 채 타일로 가면 순서 화면으로 돌린다(닫을 탭이 없어지므로). 타일의 ✎ 편집 = 휴대폰에선 편집 화면으로.
> - **(?) 순서 목록 사용법 = 순서 머리(sticky) 아래 풍선**(`#list-hint`가 `.col-head` 안). 예전엔 `#slide-list` 맨 위에 펼쳐서, 목록을 내려 둔 채(휴대폰은 순서 탭을 열면
>   고른 장으로 스크롤한다) 누르면 화면 밖에 열려 "반응 없음"이었다. 닫기 = (?) 다시 · 바깥 누르기 · Esc(포커스는 (?)로).
> - 시험: `tests/presence-view.test.js` · `tests/editor-mobile.test.js`(v4.41 가드), `cloud/test/e2e-mobile.js`((?) 풍선 · 썸네일 45%↑ · 타일 머리 한 줄 · 타일 단추 44px ·
>   휴대폰 타일 보기 아래 탭 없음/리스트로 돌아오면 다시 · 같은 사람 창 셋 → 이름표 하나 "창 3개").

> ⚠️ **v4.40 (발표 넘기기를 빠르게 — 같은 브라우저 직통 · 이웃 장 미리 준비 · 소켓 넘기기)** — 구현 기준(현행). 2026-12-07 오너 결정 "1·2·3 모두(휴대폰 리모컨도)"
> - 왜: 클라우드에서 편집기 → 같은 컴퓨터 발표 창이 149ms(설치판 46ms) — 옆 창인데도 엣지 → Worker → DO → 엣지 왕복. 휴대폰 리모컨 154 · 다른 기기 편집기 147.
> - **① 같은 브라우저 직통**: 편집기 `presentIndex`가 서버에 보내면서 BroadcastChannel **"lyra-present"**(로그아웃 확인용 "lyra-presenter"와 다른 채널)로
>   `{type:"goto", session, service_id, index, origin, nonce}`도 보낸다 — **역할을 안 뒤**(`canDriveKnown` — whoami 전·**whoami 실패**(`runtimeInfo().failed`)·검토자는 안 보냄) ·
>   예배를 바꾸지 않을 때만(present_start는 서버를 거친다). 발표 창(`onEditorGoto`)은 같은 세션·같은 예배·범위 안·nonce가 있을 때만 바로 넘기고
>   "가는 중"으로 센다(내 키 넘기기와 같은 `sync.inflight`/`held`) → 서버의 같은 명령(origin·nonce) = 에코(`bcEcho` — seq만, 다시 그리지 않음) ·
>   마지막 에코가 화면과 다르면 서버를 따른다 · 4초(`BC_WAIT_MS`) 안에 에코가 없으면 그만두고 `get_presentation_state`로 맞춘다. 원본은 서버.
>   **서버가 거절하면**(4xx · 소켓의 거절 답 — `serverRefused`, 연결 실패는 아님) 편집기가 `{type:"goto-cancel", origin, nonce}` → 발표 창(`onEditorCancel`)이
>   곧바로 그만두고 서버 상태로(실측 65ms — 예전 4초 동안 틀린 장 + 남의 명령 잡아 둠).
>   다른 브라우저·프로필·BroadcastChannel 없음 = 예전 길 그대로. 서버 변경 없음.
> - **② 이웃 장 미리 준비**(`prepareAround`): 그린 뒤 다음·이전 **보이는** 장의 그림을 `Image.decode()`로, 다음 장 배경 영상이 지금과 다르면
>   숨긴 무음 `<video preload=auto data-prebuffer>`(1px)로 미리 받는다. **이웃만**(오래된 PC 메모리) — 이웃이 바뀌면 놓는다.
>   영상은 **지금 장의 배경 영상이 canplaythrough(readyState 4)가 된 뒤 또는 3초 뒤**(`afterCurrentVideoSettles`)에 받기 시작한다(첫 버퍼링과 다투지 않게 — 기다리는 사이 `prepareAround`가 다시 불리면 그만둔다: 세대 `prebufferGen`은 **부를 때마다** 올린다, 받을 영상이 없어도) ·
>   `navigator.connection.saveData`면 영상은 미리 받지 않는다.
> - **③ 소켓 넘기기**: DO가 소켓을 받으면 `{type:"hello", ws_tools:["present_goto","present_blackout"]}` — 이걸 받은 연결에서만 편집기가
>   `{type:"tool", id, name, args}`로 보낸다(설치판·예전 소켓은 HTTP). DO `wsTool` = 같은 `execute()`/`refusal()`, 신원 = 소켓을 받을 때 Worker가 확인한 것
>   (attachment `ident`), **역할은 메시지마다 members 표에서 다시 읽는다**(행 읽기 1 · 쓰기 없음 — 빼거나 낮추면 다음 메시지부터 FORBIDDEN).
>   origin = 소켓 주소의 `client=<탭 id>`. 소켓이 없거나·다시 붙는 중·1.5초(`WS_CALL_MS`) 안에 답이 없으면 **같은 인자·같은 nonce**로 HTTP.
>   **두 번 적용 금지**: present_goto/blackout/**start**는 세션 행에 **행위자 + 탭마다 적용한 가장 큰 nonce**(`last_nonce` = {"t:<actorKey>|<탭>": [nonce, 시각]}, 16개까지 — 오래 안 쓴 것부터 뺀다. 탭 id는 남에게도 보여서(접속자·driver) 탭만으로 세면 남이 큰 nonce로 내 탭을 막을 수 있었다 · present_start도 보고 남긴다 — 새 시작 뒤 같은 탭의 늦은 넘기기가 예전 예배로 되돌리지 못한다)를 두고
>   그 수 이하면 `duplicate: true`(행 쓰기 0) — 같은 명령의 늦은 사본도, 같은 탭의 더 새 명령보다 늦게 온 예전 명령도. 예전 "세션 전체 최근 8개"는
>   발표 창 키 연타 8번이면 잊어서 늦은 소켓 사본이 화면을 되돌렸다(리뷰 재현). 탭 id는 페이지마다 새로(`CLIENT_ID`), nonce는 그 페이지에서 늘기만 한다.
>   `last_nonce`(예전 `recent_cmds`)는 `publicState()`로 결과·알림·상태 읽기에서 뺀다. 탭 id는 HTTP(`x-lyra-client`)도 소켓과 같은 `TAB_RE`만 받는다(아니면 없음).
>   **소켓 지키기**: Worker가 `/ws`의 Origin이 앱 주소가 아니면 403(다른 사이트가 로그인 쿠키로 소켓 열기 — Origin 없는 것은 브라우저가 아니라 통과) · **`/api/` 쓰기(GET·HEAD·OPTIONS 말고)도** 같은 확인(`apiSameSite` — Origin이 앱 주소가 아니거나 Sec-Fetch-Site가 same-origin·none이 아니면 403, 헤더가 없으면 = 서비스 토큰(MCP·주보 자동화·방송실 PC 스크립트) 통과. 서명 링크 `/api/upload-relay`·`/api/download`는 그 전에 갈린다) ·
>   Access 토큰 만료(`x-lyra-auth-exp` — Worker만 붙인다, 밖에서 온 같은 이름은 지움)를 attachment `exp`에 두고 지나면 소켓 넘기기 = `AUTH_EXPIRED`
>   → 편집기가 그 소켓으론 더 안 보내고 HTTP(Access를 다시 거친다). 개발 우회에서만 `x-lyra-dev-exp`로 흉내 낸다.
>   **깨어나면 다시 붙기**: 편집기가 5초(`RESUME_RECONNECT_MS`) 넘게 숨었다 돌아오거나(visibilitychange) bfcache·online이면 소켓 넘기기를 끄고 새로 붙는다
>   (휴대폰 잠금·잠든 노트북의 죽은 소켓이 "열림"으로 남아 첫 넘기기가 1.5초 기다리던 것) — 새 hello가 오면 다시 소켓. 원격 MCP에는 여전히 발표 조작이 없다. 발표 창 키는 HTTP 그대로(로컬 우선이라 빠르다).
> - 시험: `tests/present.test.js` "넘기기 빠르게" 7(늦은 사본 + 그 사이 12개 · 행위자+탭 · present_start nonce · 리뷰 손보기 소스 가드), `cloud/test/e2e-advance.js` **45개**(스스로 wrangler dev 8795 — 직통·에코 규칙·검토자·다른 프로필·
>   미리 준비·소켓 규칙·역할 빼기·HTTP 대체·두 번 적용 금지(그 사이 12개)·HTTP 탭 id·Origin 403·만료 AUTH_EXPIRED·goto-cancel·깨어나면 새 소켓·MCP). WebKit(아이패드 820 직통 · 아이폰 375 리모컨 소켓) 확인.

> ⚠️ **v4.39 (발표 세션 여러 개 — 본당·교육관 등을 동시에 따로 발표)** — 구현 기준(현행). 2026-12-07 오너 요청 "한 번에 하나의 세션밖에 사용할 수 없다"
> - **세션 = 발표 한 줄기**: 예배 · 장(`index`) · 블랙아웃 · seq/epoch · 이름 · 시작한 사람/때 · 마지막 조작(`last_at`) · 마지막으로 넘긴 사람(`driver` {who, tab, at} — **잠금이 아니다**, 이어받기 안내용).
>   **기본 세션 id `"main"`(이름 "기본") = 예전 발표 상태 그대로**(DO `present_state`의 `'current'` 행 — 옛 코드가 그대로 읽으므로 되돌려도 안전, 스테이징에서 확인),
>   다른 세션은 `'s:<id>'` 행. id는 편집기가 만든다(`[A-Za-z0-9_-]{4,40}`, `crypto.randomUUID()`) — 발표 창 링크를 진짜 `<a>`로 둘 수 있게(팝업 차단·사파리).
>   최대 **8개**(기본 포함) · 이름 30자. 발표 화면이 하나도 없이 **12시간**(`IDLE_MS`; DO env `LYRA_PRESENT_IDLE_MS`는 시험용) 쉬면 끝난다 — 목록을 보거나
>   그 세션을 읽고·넘길 때 게으르게(`listSessions` · `loadActive` — 타이머·알람 없음). 기본 세션은 끝나지 않고 **비워진다**. **넘기기 한 번 = 행 쓰기 1**(그 세션 행).
> - 도구(`core/tools/present.tools.js`): 모든 present_*에 `session?` — **없으면 기본 세션(예전 호출 그대로)**. `present_start(…, session, name)`가 새 세션을 만든다.
>   새 도구 `present_session_rename` · `present_session_end`(access change · live · `remote:false`). `get_presentation_state(session?, sessions?)` — `sessions:true`면
>   열린 세션 목록(`sessionSummary`: 이름·예배·장·live·발표 화면 수·시작/마지막 조작·driver)도. 원격 MCP에는 이것만(새 조작 도구 없음). `present_reload({service_id})` = 그 예배를 발표 중인 세션 모두.
>   ⚠️ **모듈 최상위에서 난수(`ulid()` 등) 금지**: church.js가 present.tools.js를 정적으로 싣자 `export const EPOCH = ulid()`가 Workers의 전역 범위 금지
>   ("Disallowed operation called within global scope")로 wrangler dev를 못 켜게 했다 → 설치판 epoch는 `createMemoryPresentStore().bootEpoch` 게터(처음 쓸 때). 시험이 소스에서 지킨다.
> - **WebSocket**(Hibernation 그대로): 발표 화면 = 태그 `["presenter", "p:<세션>"]`(attachment `session`), 편집기·리모컨 = `["viewer"]` + attachment `follow`
>   (실행 중 `{type:"follow", session}`로 바꾼다 — 태그는 못 바꿔서). 발표 소식은 **그 세션의 발표 화면 + 그 세션을 따르는 viewer에만**, 세션 목록(`{type:"sessions"}`)은 viewer 모두에.
>   "발표 꺼짐" 타이머도 세션마다. 설치판 `adapters/ws.js`·`server/index.js`도 같은 규칙(`socketData(url)`).
> - **발표 화면 `/presenter/?s=<세션>`** — 예전 `/presenter/`(세션 없음) = 기본 세션 → **방송실 PC 즐겨찾기·검토자 토큰 그대로**. `?start=&name=`은 세션을 시작한 뒤 주소에서 지운다
>   (`?s=`만 남김 — 새로 고쳐도 같은 세션·1장으로 안 돌아감). 세션 이름은 **창 제목·안내에만**(출력 화면에는 없다). 세션이 끝나면(`end`) 지금 화면을 두고 **그 창 혼자** 넘긴다
>   (제목 "끝난 세션 — 이 창만 넘김"), 없는 세션 = missing 안내.
> - **편집기 ▶ 발표 = 세션 고르기 창**(`ui.sheet` — dialog.js에 새로 · 목록처럼 안에 단추가 많은 창): 세션마다 한 줄(● 발표 중 · 발표 화면 수 · 예배 · 몇 번째 장 · 마지막으로 넘긴 사람 · 언제 · "이 기기")
>   + **[▶ 발표 창 열기]**(진짜 링크 — 그 세션이 다른 예배를 발표 중이거나 남이 넘기는 중이면 먼저 묻는 단추) · **[📱 리모컨]**(이 기기가 그 세션을 따라간다) ·
>   **[⋯]**(이름 바꾸기 · 끝내기 = 위험 확인, 기본 세션은 "비우기"). 아래 **＋ 새 세션**(이름 — 비우면 "세션 N") → [▶ 새 세션으로 발표](진짜 링크).
>   고른 세션은 기기에 기억(`localStorage lyra.presentSession`) · ⌘/Ctrl/Shift/가운데 클릭 = 기억한 세션을 창 없이 바로. **남이 넘기는 세션**(클라우드 · driver.who ≠ 나)은
>   "OO님이 “세션” 세션을 넘기고 있습니다" 확인 → [이어받기](잠그지 않는다 — 같이 넘기면 섞인다고 알린다). 상단바 표시 = 세션이 둘 이상이거나 기본이 아닌 세션을 따를 때 "● <이름> N/M".
>   따르던 세션이 끝나면 기본 세션으로(토스트). 휴대폰·아이패드 = 같은 창(줄이 세로로 · 단추 44px). 검토자 = 따라 보는 링크만(start 없음 · ⋯ 없음 — 넘기기는 예전처럼 FORBIDDEN).
>   ⚠️ **따라갈 세션은 발표 창 링크를 누른 그 순간 바꾼다**(`openedNow` · 확인창 링크 단추는 `ui.confirm({href, onOpen})`). 창 닫기(`setTimeout(done, 0)` — 링크 기본 동작이 먼저)를
>   기다리면, 새 발표 창이 앞으로 와서 뒤로 간 편집기 탭의 타이머를 크롬이 몇 초씩 늦춘다(e2e에서 잡힘) — 그동안 편집기·리모컨이 예전 세션을 넘긴다.
> - 그 밖: `cloud-pull`의 "발표 중인 사본은 남긴다"는 모든 세션을 본다 · HTTP `NOT_FOUND` = 404(`adapters/http-tools.js` — 끝난 세션 넘기기).
> - 측정: 로컬(wrangler dev) 세 세션 번갈아 18번 = 넘기기마다 행 쓰기 1 · 읽기 ≤2. **스테이징(무료 플랜, 2026-12-07)**: 세션 셋 · 넘기기 36번 Worker CPU 0~1ms · DO 0~1ms ·
>   present_start 행 쓰기 2 · 세션 목록 DO 0~2ms · `/ws` Worker 1~4ms / DO 0~1ms · 배포 뒤 첫 요청 DO 10ms(한 번) — 표는 `cloud/README.md` "여러 발표 세션".
> - 시험: `bun run test` **305개**(`tests/present.test.js` "여러 발표 세션" 17 — 따로 넘기기·목록·이름/끝내기·저절로 끝나기(옛 행 포함)·id·8개·역할·전역 난수 가드·소스 가드), cloud `bun test` **124**
>   (`do.test.js` 세션별 행), **`cloud/test/e2e-sessions.js` 52개**(스스로 wrangler dev 8794 · `LYRA_PRESENT_IDLE_MS:15000` — 예전 주소 = 기본 · 세션 고르기 · 새 세션 링크 · 따로 넘기기(도구·키·소켓) ·
>   세 세션 측정 · 이어받기 · 휴대폰 리모컨·두 번 탭 · 아이패드 · 이름 바꾸기·끝내기 · 원격 MCP · 검토자 · 저절로 끝나기 · 다시 켜기 · 기본 대화상자 없음). `e2e-dialogs.js`는 세션 창의 [▶ 발표 창 열기]를 누른다.
>   헤드리스 크롬 터치 흉내는 `Emulation.setFocusEmulationEnabled` + 입력 전 `Target.activateTarget` + 기기마다 자기 브라우저 문맥(localStorage를 나누지 않게)이 있어야 탭이 걸린다.
>   두 번 탭은 앞으로 가져오기를 한 번만 하고 두 탭을 바로 잇는다(`doubleTapAt` — 탭마다 가져오면 기계가 바쁠 때 편집기의 400ms 창을 넘겼다).

> ⚠️ **v4.38 (앱 안 확인창 — 브라우저 기본 confirm·alert·prompt를 없앴다)** — 구현 기준(현행). 2026-12-06 오너 보고 "웹 기본 확인이라 중간에 프레젠테이션이 꺼진다"
> - 원인: 크로미움(크롬·엣지 — 윈도우 방송실 PC 포함)은 탭이 confirm/alert/prompt를 띄우면 **그 탭이 연 탭들**의 요소 전체 화면을 보안상 끈다
>   (`WebContentsImpl::RunJavaScriptDialog` → `ForSecurityDropFullscreen`, crbug 728276). ▶ 발표는 편집기 링크(`target=_blank rel=noopener`)로 열려서
>   noopener여도 편집기가 "원래 연 창"으로 남는다 → 편집기에서 장 하나만 지워도 발표 창이 F 전체 화면에서 빠졌다(헤드리스 실측 13ms, 창을 닫아도 안 돌아온다).
>   발표 창의 JS·리모컨·타이머는 그대로 돈다(다른 프로세스) — "꺼진다" = 전체 화면이 풀려 편집기·바탕화면이 보이는 것. 브라우저 전체 화면(F11)은 안 풀린다.
>   같은 규칙이 **파일 고르기 창**(`<input type=file>` — 올리기·가져오기)에도 걸린다(크로미움 소스) — 페이지에서는 못 막는다 → 방송실 PC는 F11 권장.
>   아이패드 사파리는 재지 못했다(헤드리스 WebKit은 전체 화면이 안 된다) — 앱 안 창은 엔진과 상관없이 브라우저 창을 띄우지 않는다.
> - **`client/shared/dialog.js`** (`ui.confirm · alert · prompt · form · choose · toast`, 약속(Promise) 기반 — 이벤트 루프를 막지 않는다):
>   `<dialog>.showModal()`(뒤는 inert) · role alertdialog(입력칸이 있으면 dialog) · aria-labelledby/describedby · **위험 동작(`danger`) = 빨간 단추 + 첫 포커스 [취소]**
>   (Enter = 취소) · Esc = 취소 · **Tab은 창 안에서 직접 돈다**(사파리는 기본 설정에서 Tab이 단추를 건너뛰어 창 밖으로 나갔다) · 닫으면 누른 단추로 포커스
>   (사파리는 눌러도 포커스가 안 가서 마지막 pointerdown을 기억 — 메뉴 항목처럼 숨었으면 그 메뉴 단추) · 키·포인터가 편집기 단축키·메뉴 닫기로 새지 않는다
>   (창 밖 포커스에서 친 Delete·⌘Z도) · 한 번에 하나(줄 세움) · 글자는 textContent만 · 한글 조합 중 Enter 무시 · visualViewport(화면 키보드 위로) ·
>   손가락 기기 단추·입력칸 44px · 입력 글자 16px · 휴대폰 단추 반반 · 바깥 누르기 = 취소(입력창은 아님 — 적던 글이 날아가지 않게).
>   토스트도 여기(`#toast` — 오류는 6초 + ✕ + assertive). 편집기 `failed(what, e)` = 오류 토스트. CSS `client/shared/styles/dialog.css`(편집기 index.html이 링크).
> - 편집기의 기본 대화상자 **54곳** + v4.36 PPT 라이브러리 6곳(넣기·고치기·지우기 실패 = 오류 토스트, 충돌 = 알림창 뒤 최신으로, 지우기 = 위험 확인)을 모두 바꿨다. 새 예배·예배 고치기 = 입력창 하나에 칸 셋(`ui.form` — 날짜 형식 검사).
>   .lyra 내보내기 = 셋 중 고르기(`ui.choose` — 예전 confirm은 [취소]가 "참조만"이라 그만둘 길이 없었다). 발표 바꾸기의 [이 예배로 발표]는 **진짜 링크**
>   (새 탭이 사용자 동작으로 열리게 — 팝업 차단·사파리). 서비스 토큰 빼기(`bot:weekly-bulletin`) = 이름을 그대로 적는 입력창(틀리면 그 칸 아래 오류).
>   발표 화면·공개 보기에는 창 모듈을 싣지 않는다(창은 동작한 그 창의 것).
> - **다시 들이지 말 것**: `tests/dialog.test.js`가 client/ 전체에서 `confirm(` · `alert(` · `prompt(` · `beforeunload`를 찾으면 실패한다.
>   beforeunload는 원래 없었다(로그아웃 전 저장 기다림 v4.35가 그 몫) — 새로 넣지 않는다(같은 크로미움 규칙으로 발표 창 전체 화면을 끈다).
> - 시험 도구: `cloud/test/_dialog-hook.js` — CDP `wireDialogs(c, dialogs, dlg)`(관찰기 + 바인딩, `dlg.manual`이면 시험이 직접 누른다) ·
>   페이지 안 `AUTO_ANSWER`(`__dlgAccept` · `__dlgValue` — null이면 입력창 취소). 예전 `Page.javascriptDialogOpening`/`window.confirm = …` 흉내는 이제 아무것도 못 잡는다.
> - 시험: `bun run test` **294개**(`tests/dialog.test.js` 17 — 소스 가드 + 헤드리스 크롬 11), `cloud/test/e2e-dialogs.js` **34개**(wrangler dev — **대조군: 기본 confirm()
>   → ▶ 발표 창 전체 화면 풀림** · 앱 안 창 동안 전체 화면 그대로 · 리모컨(present_goto)·→ 키로 넘어감 · 타이머 · 장/여러 장(Delete 키·Enter = 취소)/예배 지우기 ·
>   새 예배 칸 검사 · 멤버 빼기 · 휴대폰 390·아이패드 820 화면 안·44px·16px), e2e-account 74 · e2e-mobile 146 · e2e-members 33 · e2e-bulk 27 · e2e-editor 18 ·
>   e2e-write 29 · e2e-mcp 35 · e2e-view 97 · e2e-library 58(지우기 확인창 문장), cloud `bun test` 123. Playwright WebKit(데스크톱 1440 · 아이패드 820) 14/14.

> ⚠️ **v4.37 (맥 PPT 라이브러리 → 클라우드 옮기기 도구)** — 구현 기준(현행). 설명·실제 폴더 미리 보기 숫자 = `cloud/README.md` "맥 라이브러리 옮기기"
> - `cloud/migrate/library-migrate.js`(오너의 맥에서): 설치판 DB **사본**(library_dir · 찬양 가사 `songs` · 찬송가 본문) → 폴더 훑기(sha256 — 같은 내용 한 항목) →
>   설치판 변환기(LibreOffice는 **원본을 작업 폴더에 복사해서** · pdftoppm 1920 · cwebp 85 · 표지 480) → 편집기와 같은 `/api/tools` 길(편집자·관리자만 — whoami로 확인, 봇은 종료코드 5).
>   검색 글자 = PPT 안 글자(`text_source: "ppt"` — `TEXT_SOURCES`에 새 값) → 찬양 가사 OCR(`lyrics`) → 찬송가 본문(`hymn` — 경로 "찬송" + "NNN장") → PDF 글자.
> - `--dry-run`(클라우드에 아무것도 안 보냄, 표본만 구워 잰다) · 하루 행 예산 `--max-rows`(기본 60,000, UTC — `x-lyra-rows-written`로 센다, 추정 `rowsFor` = 그림마다 2 + 항목당 5,
>   같은 그림은 서버가 한 번만 두므로 **상한**) · 상태 파일로 이어 하기 + 잠금 · 상태를 잃어도 원본 sha256으로 "이미 있음". 작업 폴더는 저장소 밖(도구가 거절).
>   `core/lib/pdf-import.js`의 `findSoffice`·`koreanFontconfig`를 export했다.
> - **실제 옮기기는 오너 승인 뒤**(미리 보기만 실측: 1,119항목 · 약 9,671장 · R2 약 956MB · 행 쓰기 약 27,175 = 하루). 인증(임시 editor 서비스 토큰 vs 오너 계정)도 오너가 고른다.
> - 시험: `cloud/test/library-migrate.test.js` 10(가짜 클라우드 · 합성 파일 `_synthetic-files.js`), `cloud/test/e2e-library-migrate.js` **32개**(wrangler dev 8792 ·
>   LibreOffice가 만든 진짜 .pptx/.ppt · 예산 멈춤 → 이어 하기 · 서버 행 수 = 추정 · 원본 폴더·DB 그대로).

> ⚠️ **v4.36 (클라우드 PPT 라이브러리)** — 구현 기준(현행). 설계·표 = `cloud/README.md` "PPT 라이브러리(클라우드)". 2026-12-05 오너 요청 "예전 PPT 가져오기 — 변환해서 불러오고 라이브러리처럼 관리·추가·삭제"
> - 설치판 라이브러리(v4.2 — 맥 폴더 + 그때그때 변환)는 그대로. 클라우드는 **장 그림을 미리 만들어 R2에** 둔다: `cloud/src/library.js`(표·검색·핀) ·
>   `library.tools.js`(도구 7개, cloud.tools.js가 싣는다 — 설치판 `search_library`와 이름이 같아 **런타임마다 하나만** 실린다) · 브라우저 `client/shared/cloud-library.js`.
> - **`library_items` 한 행 = 항목**(제목·분류·태그·원본 이름/sha256(유일 — 같은 파일 두 번 안 만든다)·검색 글자·`pages` JSON·표지·rev). **장마다 행을 두지 않는다**
>   (옛 라이브러리 약 9천 장 = 행 쓰기 9천이 된다). 장 그림 = 일반 미디어와 같은 내용 주소(`/uploads/<sha256>.webp`) → 예배에 넣으면 **같은 주소**(복사 없음).
> - 검색 = FTS5 **trigram**(3글자+) + 1~2글자는 `instr()`(DO LIKE 50바이트 한도) · 낱말 AND · NFC. PDF 글자 층은 pdf.js(`pageText` — 크롬 PDF의 `\u0001` 공백 글리프 → 공백, 서버 `normText`도).
> - **핀**: 라이브러리 그림 `media.pinned=1, pin_reason='library'`. 지우기 = 항목 + **다른 항목이 안 쓰는 그림만** 핀 풀기. **R2 파일은 지우지 않는다**(넣은 예배가 같은 주소).
>   라이브러리에만 있는 그림은 보기 링크로 404(허용 목록 그대로 — 예배에 넣으면 열린다).
> - 역할: 찾기·보기 = 검토자 이상 · `add_library_slides` = 자동화·편집자 이상(원격 MCP에도) · 올리기(`prepare_library_upload` — 주소만, 행 쓰기 0)·`create/update/delete_library_item`
>   = **`min_role: "editor"` + `remote: false`**(MCP 올리기는 `create_upload` 하나). 올리기·고치기·지우기는 "changed"를 방송하지 않는다(`LIBRARY_TOOL_NAMES`, church.js).
>   원격 MCP 수: reviewer **29** · automation **70** · editor/admin **74**.
> - **편집기 ＋추가 → 📚 PPT 라이브러리**(`#clib-modal`, 클라우드에서만 — `applyCloudUi`): 찾기·분류 칩·표지 격자 → 항목 = 장 격자(탭해서 고르기 · 범위) → "N번 다음에 넣기"(지금 장 + 1) →
>   넣은 마지막 장 선택. 고치기(`base_rev`)·지우기(확인). ＋새 항목 = PDF 하나 또는 이미지 여러 장(이름순 한 항목) · **PPT는 "PDF로 저장해서"**(오너 결정).
>   올리기: 원본 sha256 → 이미 있으면 끝 → pdf.js **1920 WebP q0.85** + 글자 + 표지 480 → 25장씩 주소 → 4개씩 PUT → `create_library_item`(R2 크기 확인 + 핀, 한 트랜잭션).
>   검토자 = 보기만, 봇 = 넣기만. 휴대폰 전체 화면 2열 · 손가락 기기 44px/칩 40px. `state.readonly`(새 필드)는 `applyCloudUi`가 whoami로 채운다.
> - 행(로컬 실측): 만들기 ≈ 장당 2 + 항목당 5(30장 = 64) · 넣기 30장 = 91 · 찾기 읽기 3~4 · 주소 받기 0.
> - 시험: `bun run test` **266개**(`cloud/test/library.test.js` 19 — 역할·노출은 `_library-probe.js` 따로 띄운 프로세스), `cloud/test/e2e-library.js` **58개**
>   (wrangler dev 8791 스스로 · 합성 3쪽 PDF(크롬 printToPDF) · 데스크톱/아이패드 820/휴대폰 390 화면 사진 · 검토자·봇 · 보기 링크 404/200).
>   `e2e-mcp.js`의 보기 링크 확인은 v4.32 기본값(숨긴 장 포함)에 맞춰 `include_hidden:false`로 고쳤다.

> ⚠️ **v4.35 (클라우드 편집기 계정 메뉴 · 로그아웃)** — 구현 기준(현행). 2026-12-05 오너 보고 "로그인한 뒤 로그아웃할 방법이 없다"
> - 상단바 맨 오른쪽(▶ 발표 옆) **계정 동그라미**(이메일 첫 글자, 봇은 🤖) → 패널: 이메일 · 역할(관리자·편집자·검토자·자동화) · **↪ 로그아웃**.
>   **클라우드에서만**(`applyCloudUi` → `showAccount(whoami)`, 기본 `hidden`). 발표 화면·공개 보기 링크에는 없다. 서비스 토큰(봇)은 로그아웃 단추 대신 안내.
>   휴대폰은 첫 줄(예배 고르기 · ▶발표 · 동그라미), 손가락 기기 44px. 메뉴 단추에 `aria-expanded`(`wireMenu`/`closeMenus`).
> - **로그아웃 = Access 주소 사슬**(`client/shared/account.js` `logoutUrl`): `<앱>/cdn-cgi/access/logout?returnTo=` → `<팀>/cdn-cgi/access/logout?returnTo=` → `<앱>/editor/`
>   → 쿠키가 없으니 Access 로그인 화면. Access는 앱 호스트와 팀 도메인 **두 곳**에 CF_Authorization을 둔다 — 앱만 지우면 팀 쿠키로 코드 없이 다시 들어온다
>   (문서: 이미 낸 토큰은 20~30초 뒤에야 거절). 팀 주소 = `whoami.access_team`(DO env `ACCESS_TEAM_DOMAIN` → `ctx.cloud.accessTeam`, 비밀 아님) — 없으면 앱 → /editor/만.
>   returnTo는 같은 Access 계정의 앱·팀 주소만 받는다(그 밖은 400). Lyra 서버에는 세션이 없다 — 서버 경로를 따로 두지 않는다(만료된 탭에서도 바로 로그아웃).
> - **로그아웃 전에**: 고치던 입력 blur(인라인·패널은 blur/change에 저장) · 화살표 이동 대기(`nudgeT`, 예전 `window.__nudgeT`) 즉시 저장 ·
>   가는 중인 저장(`queueWrite`)을 **8초까지 기다린다**(`settleWrites`) → 남으면 "저장되지 않은 변경 N건" 경고. 템플릿 디자인 초안·**같은 브라우저의 발표 화면**
>   (`BroadcastChannel("lyra-presenter")` who/here — 로그아웃은 그 창의 쿠키도 지운다)도 경고. 발표 상태(DO)는 건드리지 않는다 → 다른 기기의 발표 화면은 그대로 따라간다.
> - 스테이징 실측: 앱 로그아웃 302(쿠키 지움) → 팀 로그아웃 302(`&state=logged_out`이 붙는다) → /editor/ 302 → "Sign in ・ Cloudflare Access". 서비스 토큰은 쿠키를 만들지 않는다
>   (그래서 두 기기 OTP 로그인으로 "같은 계정의 다른 기기 세션도 끝나는가"는 아직 못 봤다 — 문서상 토큰 단위로 보인다).
> - 시험: `bun run test` **247개**(`tests/account.test.js` 14 — 주소 사슬·확인 문장·whoami·소스 가드), `cloud/test/e2e-account.js` **74개**
>   (wrangler dev + `--var ACCESS_TEAM_DOMAIN:…` → 휴대폰 390/360 · 아이패드 820/1180 · 데스크톱: 위치·패널·바깥 탭 닫기·취소/확인·주소(붙잡아 봄)·
>   저장 기다림(1.5초 늦춘 저장)·12초 늦춘 저장 경고·같은 브라우저 발표 경고·다른 문맥 발표가 로그아웃 뒤에도 따라감·편집자 표시·보기 링크에 없음).

> ⚠️ **v4.34 (아이패드 속성 서랍: 상단바를 덮지 않기 · ✕ 닫기)** — 구현 기준(현행). v4.33의 "알아 둘 것"을 고쳤다
> - 원인: 속성 서랍(768~1200px, `.col.panel` fixed)이 `top: 0`이라 열면 상단바 오른쪽(＋추가·⚙예배·⚙속성·▶발표)을 덮었다 — 아이패드 세로 820·가로 1180 둘 다.
>   ⚙속성을 다시 눌러 닫을 수도 없어 닫는 길이 "서랍 바깥 탭"(v4.17) 하나뿐이었고, 화면에 아무 표시가 없었다.
> - 서랍은 **상단바 아래**에서 시작한다: `top: var(--topbar-h)`. 값은 `syncTopbarHeight()`가 `.topbar`의 아래 끝을 재서 넣는다 —
>   `ResizeObserver`(**`box: "border-box"`** — 기본 content-box는 여백만 바뀔 때 알려 주지 않는다) · `resize` · 열 때마다(`togglePropsDrawer`).
>   손가락 기기 상단바는 61px, 마우스는 51px, 줄바꿈하면 더 높다 — 고정값을 쓰지 말 것. 그림자는 `clip-path`로 왼쪽만(위로 번지면 상단바 아래가 거뭇해진다).
> - 서랍 머리 `.panel-head` = "속성" + **✕ 닫기**(`#props-close`, sticky — 내려 읽어도 위에 붙어 있다). 패널 여백 12px만큼 끌어올리므로 sticky `top`도 **-12px**
>   (sticky는 스크롤 상자의 여백 안쪽을 기준으로 붙는다 — 0이면 12px 내려와 첫 그룹 위 테두리를 가린다). `#props-toggle`에 `aria-expanded`.
>   닫는 길 셋: ✕ 닫기 · ⚙속성 다시 누르기 · 바깥 탭(그대로).
> - 그대로 둔 것: 데스크톱(1201px~)은 속성이 고정 칸이라 서랍 머리 없음 · **휴대폰(≤767px)은 예전처럼 속성 탭 = 화면 전체**(`top: 0`, 머리 없음 — 닫기는 아래 탭).
> - 시험: `bun run test` **233개**(`tests/editor-mobile.test.js` 15 — 서랍 가드 5개는 옛 코드에서 모두 실패), `cloud/test/e2e-mobile.js` **146개**
>   (아이패드: 서랍 시작 ≥ 상단바 아래 · 열린 동안 상단바 단추 4개가 맨 위 · ✕ 닫기 40px · 상단바가 높아지면 서랍도 따라감 · ✕/⚙속성/바깥 탭으로 닫힘,
>   휴대폰: 화면 전체 그대로, 데스크톱: 머리 없음). Playwright WebKit(아이패드 820/1180 · 768 · 1024)도 같은 확인.

> ⚠️ **v4.33 (손가락 기기 후속 — ✕ 확인 · ☑ 선택 · 안내문 · 색 견본 · 메뉴 줄바꿈)** — 구현 기준(현행). v4.30 다음 "휴대폰·아이패드에서 아직 불편한 다섯 가지"
> - **순서·타일의 ✕ = 확인창 뒤에만**(`askRemove`/`confirmRemove` — "N번 슬라이드 “제목”을 지울까요? 실행 취소로 되살릴 수 있습니다"). 손가락 기기에선 ✕를 테두리만 있는
>   단추로 바꾸고 ▲▼와 10px 띄웠다. 키보드 Delete·여러 장 삭제는 예전 그대로(`deleteSelected`가 여러 장이면 확인).
> - **☑ 선택(여러 장 고르기)** — 손가락 기기(`body.touch`)의 순서 머리·타일 머리에만 보인다(데스크톱 마우스는 ⌘/Shift 그대로). 켜면 `body.select-mode`:
>   **탭 = ⌘ 클릭**(`onRowClick`), 행마다 ☐/☑, ▲▼◉✕ 감춤, 두 번 탭(발표)·더블클릭 안 함, 아래에 붙는 단추줄 `#select-bar`(n장 고름 · 전체/모두 빼기 · 숨기기/다시 보이기 ·
>   🗑 삭제(확인) · 완료 — 리스트면 순서 칸, 타일이면 타일 칸 아래 sticky). 숨기기·삭제는 v4.31의 **id 목록 입구**(`setHidden(ids)` · `removeSlides(ids)`)를 부른다(도구 한 번).
>   **완료하면 고른 장이 남는다** → 편집·속성에서 고치면 v4.19 일괄 적용·배경(`bgTargetIds`)이 그 장들에 간다(= 휴대폰·아이패드의 "여러 장 함께 고치기").
>   들어갈 때 **보고 있던 한 장은 고른 것으로 치지 않는다**(모르는 사이 그 장까지 숨기거나 지우지 않게). 그래서 선택이 비면 지금 장을 다시 넣던 세 곳
>   (`fixSelection` · `reloadLatest` · `refresh`)이 `!selectMode`일 때만 그렇게 한다 — 안 그러면 남의 변경 알림 한 번에 보던 장이 몰래 골라진다.
>   `let selectMode`는 그 함수들보다 **위에** 선언한다(시작할 때 TDZ).
> - **안내문**: 손가락 기기면 ⌘·드래그 대신 "▲▼로 순서 이동 · ☑ 선택으로 여러 장 … · 두 번 탭하면 발표"(`listHint`, 타일 `#tiles-hint`), 여러 장 위치 글자의 "드래그로 함께 이동"·
>   요소 여러 개 안내도 손가락 문장으로.
> - **색 견본**: `input[type=color]`의 견본(`::-webkit-color-swatch`)에 밝은 1px 테두리 + 어두운 바깥선, 최근 색 `.swatch`에 안쪽 선 — 어두운 패널에서 #0a0a0a도 보인다.
> - **메뉴 줄바꿈**: v4.30의 `.topbar > * { white-space: nowrap }`이 상단바 안의 메뉴 패널까지 물려받아 ⚙예배의 긴 "다른 기기 접속" 주소가 메뉴를 옆으로 늘였다
>   (휴대폰 457 > 372px) → `.menu-panel { white-space: normal }` + `.net-addrs a { overflow-wrap: anywhere }`.
> - ~~알아 둘 것: 아이패드 속성 서랍이 상단바 오른쪽을 덮는다~~ → **v4.34에서 고쳤다**(상단바 아래에서 시작 · ✕ 닫기).
> - 시험: `bun run test` **228개**(`tests/editor-mobile.test.js` 10 — ✕ 확인·고르기·`!selectMode` 세 곳·손가락 전용 CSS·견본·메뉴 줄바꿈, 옛 코드에서 새 가드 6개 모두 실패 확인),
>   `cloud/test/e2e-mobile.js` **129개**(기기마다 합성 12장 예배: ✕ 취소/확인 · ☑ 선택 → 3장 탭 · 같은 장 두 번 탭은 발표 안 함 · 숨기기/다시 보이기 · 완료 → 속성 배경이 고른 장에만 ·
>   삭제 취소/확인 · 타일 · 긴 접속 주소 · 견본 테두리 · 서랍 바깥 탭). Playwright WebKit(아이폰 390 · 아이패드 820/1180)에서도 같은 흐름 + 고르는 중 남의 변경(내용·장 더하기) 뒤에도 0장.

> ⚠️ **v4.32 (공개 보기 링크: 전체 장 목록 · 숨긴 장 포함 스위치)** — 구현 기준(현행). 운영 = **`docs/cloud-cutover.md` 8절** (v4.28의 "보이는 장만"을 대체)
> - **숨긴 장 = 링크마다** `view_links.include_hidden`: 새 링크 기본 **1(포함 — "숨김" 표시 + 흐린 틀)**, **이 기능 전 링크는 0(빼기)**(만든 사람이 "숨긴 장은 빠진다"를 보고 보냈다 —
>   `migrateViewLinks`가 열을 DEFAULT 0으로 비파괴 추가). `create_view_link`·`update_view_link`(만료일 또는 숨긴 장 — 둘 중 하나 이상)에 `include_hidden`(참/거짓만).
>   편집기 🔗 보기 링크 = 만들기 옆 "숨긴 장 포함"(기본 켬) + 목록 행마다 "숨긴 장". 미디어 허용 목록도 같은 규칙(빼기 링크에서 숨긴 장 파일 404).
>   `/data`에 `include_hidden`·숨긴 장의 `hidden: true`·`posters`(대표 프레임이 있는 영상 sha). 대표 프레임 = 새 경로 **`/v/<토큰>/p/<영상 sha256>.jpg`**(R2 `posters/<sha>.jpg`, 같은 허용 목록).
> - **화면(`client/viewer/`)**: 기본 = **전체 장 목록**(16:9 · 장 번호 · 순서 제목(`bind` label/title) · 가까운 장만 그리고 멀어진 장은 지운다(IntersectionObserver 둘) ·
>   **목록에서는 영상을 틀지 않고 대표 프레임**) · 바로 가기(순서 제목·장 번호) · ⊞ 작게 보기(기기에 기억). 장을 누르면 **한 장씩 크게**(예전 화면 — 키·탭·밀기 ·
>   아래로 밀기/Esc = 목록 · 영상은 여기서 재생 · `#p=N` + history — 휴대폰 뒤로 가기 = 목록 · 닫으면 보던 자리, 넘겼으면 마지막 본 장). `content-visibility`는 쓰지 않는다.
> - 실측(스테이징, 170장): 처음 = 화면 1 + data 1 + 그림 17 + 대표 프레임 1 · 끝까지 Worker 156 / DO 155 · `/data` DO 4ms(캐시 없을 때) · 모든 경로 Worker ≤4ms.
>   Cloudflare 분석 비콘은 HTML에 끼워 넣어지지만 CSP가 막는다(요청 시도는 DevTools에 보인다 — 응답 0).
> - 시험: `bun run test` **222개**(`view.test.js` 17), `e2e-view.js` **97개**(휴대폰·아이패드·PC 화면 사진), `e2e-editor.js` **18개**(`E2E_PORT`·`E2E_CDP_PORT`로 비켜 갈 수 있다).

> ⚠️ **v4.31 (여러 장 한 번에 바꾸기 속도 — 묶음 도구 · 바뀐 장만 알림 · 낙관적 편집기)** — 구현 기준(현행). 실측 표 = `cloud/README.md` "여러 장 한 번에 바꾸기"
> - 왜: 클라우드 첫 실사용 날(2026-12-05) 여러 장을 골라 숨기기가 느렸다. 원인 셋: ① 편집기가 **장마다 따로** 불렀다(숨기기·지우기 50장 = 요청 50번 —
>   지연 100ms면 5.5초, 스테이징 실측 3.8초) ② 쓰기마다 편집기가 `get_service`로 **예배 전체**(185장 · 136KB · 행 읽기 186)를 다시 읽었고, 다른 편집기·발표 화면도
>   "changed"마다 전체를 다시 읽었다(다른 예배를 고쳐도) ③ 지우기는 장마다 `closeGap`(뒤 장 전부 position 쓰기 — 50장 = 행 쓰기 14,050), 순서는 모든 장을 다시 썼다.
> - **묶음 도구**(새 도구 없음 — 역할·노출·원격 MCP 수 그대로): `set_slide_hidden`·`remove_slide`·`set_slide_background`가 `slide_ids` + `base_revs`({id: rev})를 받는다 =
>   한 트랜잭션 · 알림 한 번. base_revs가 하나라도 낡으면 **아무것도 안 바뀌고** CONFLICT, `conflict.conflicts`에 어긋난 장 **전부**(편집기가 "몇 번째 장"을 보여 준다).
>   `slide_id` 하나로 부르면 예전 결과 모양 그대로. 쓰기 결과에 `revs`({id: 새 rev}) — update_elements·remove_elements·copy_slide_style도(짝 없는 장은 안 쓴다).
>   자리: 지우기 = 남은 자리를 한 번에(`writeOrder` — **자리가 바뀐 장만** 쓴다, position은 색인 열이라 장당 행 쓰기 2) · 순서 = 바뀐 장만 · 여러 장 넣기 =
>   `makeRoom` 한 번(`insertSlidesAt`) · `restore_slides` = 최종 순서를 메모리에서 계산해 한 번에. 자동화 봇의 "자기 예배만 지우기"는 묶음에서도 예배마다 본다.
> - **"changed" 알림에 바뀐 것을 싣는다**: 도구 플래그 `changes: true` → Registry가 `ctx.changes`(`core/lib/changes.js` `createChangeLog`)를 주고 핸들러가 적는다 →
>   `{service_id, slides:{id: rev}, removed?, order?([id…] 새 순서 전체 | true), full?}`. 200장 넘게 바뀌었거나 여러 예배면 full/빈 값. **플래그를 달면 바꾼 장을
>   빠짐없이 적어야 한다**(빠지면 다른 화면이 낡은 채 남는다). 플래그 없는 도구(장 더하기·예배 정보·트랙 등)는 예전처럼 목록 없이 → 받는 쪽이 전체를 다시 읽는다.
>   WS로는 `changedMessage()`가 고른 필드만(설치판 `adapters/ws.js` · DO 공용).
> - **받는 쪽 `client/shared/live-sync.js`**(편집기·발표 공용 순수 모듈 — 커밋한다, 생성 사본 아님): `mergeChange`로 모아(150ms) `planSync` →
>   none(다른 예배 · 이미 그 rev) / partial(`get_slides(slide_ids)`로 **그 장만** · 지운 장 빼기 · 알림의 순서로 다시 세우기) / full(모르는 장 · 순서 모름 · 100장 넘게 받아야 함).
>   `get_slides`에 `slide_ids`를 주면 `{service_id, slides, missing}`. 발표 화면은 지금 장·순서가 바뀔 때만 다시 그린다.
> - **편집기 = 낙관적 쓰기**: 화면을 먼저 바꾸고(요소 고치기·서식 복사는 서버와 **같은** `core/lib/element-match.js`의 `patchElements`·`copyStyleElements`) →
>   `queueWrite`(한 줄로 세움 · 비어 있으면 그 자리에서 보냄) → `settleWrite`가 결과 revs로 rev만 맞춘다(보낸 rev + 1이 아니면 그 사이 남도 고친 것 → 그 장만 `get_slides`).
>   **쓰기 뒤 get_service 없음.** 실패: CONFLICT = 몇 장·몇 번째인지 배너 + 최신으로, 그 밖 = 토스트 + 최신으로. 내 쓰기가 가는 중이면 남의 알림은 미뤘다가 반영.
>   **여러 장 동작의 입구는 id 목록을 받는다**: `setHidden(ids, hidden)` · `removeSlides(ids)` · `setBackgrounds(ids, bg)` · `reorderTo(newIds)` (같은 요소 고치기 = `commitEls(fields)`).
>   선택을 어떻게 만들든(⌘/Shift 클릭 · 터치 선택) id만 넘기면 된다 — 도구를 직접 장마다 부르지 말 것.
> - **실행 취소**: `history.observe(slides, mineIds)` — 쓰기 결과의 revs가 "이 탭이 쓴 장"이다. 클라우드는 `updated_by`가 로그인 이메일이라(같은 사람의 다른 탭도 같다)
>   예전 판정으로는 **내용 고치기(숨기기·색·서식 복사·배경) 실행 취소가 클라우드에서 안 됐다** — 이것도 같이 고쳐졌다. 바뀐 장만 받아 왔을 때 `rebase(slides, ids, reordered)`.
> - 실측(`cloud/test/e2e-bulk.js` — 합성 185장 · 편집기 A·B + 발표 화면 · 크롬 지연 100ms 흉내): 숨기기 50장 A 요청 51→1 · A 화면 5.6초→42ms · B 5.7초→0.46초 ·
>   행 읽기 708→253 · 쓰기 100→51 / 지우기 50장 행 쓰기 14,050→281 · 읽기 21,483→401 / 한 장 고치기 행 읽기 561→7.
>   스테이징(무료 플랜): 숨기기 50장 예전 방식 51요청 3.8초 → 1요청 77~139ms, 묶음 도구 Worker CPU 0~2ms · DO 0~5ms.
> - 남은 것: 장 **더하기**·예배 정보 바꾸기는 다른 화면이 여전히 전체를 다시 읽는다(목록 없는 알림) · 장을 더한 뒤의 실행 취소·다시 실행은 최신으로 다시 읽는다 ·
>   여러 장 한 번에 고치기는 요청 2번(`set_slide_elements` + `update_elements`) · B·발표 화면은 알림 모으기 150ms + 한 번 왕복.
> - 시험: `bun run test` **218개**(`tests/bulk.test.js` 21 — 묶음·충돌 목록·원자성·역할·순서 알림·여러 장 넣기·되살리기·서버/편집기 같은 결과·live-sync·실행 취소),
>   `cloud/test/e2e-bulk.js`(dev:write를 띄운 뒤 — 27개 · `--latency=100 --json=<파일>`로 표를 뽑는다, 크롬 배경 창 늦추기를 꺼야 B·P 시각이 고르다).

> ⚠️ **v4.30 (휴대폰·아이패드 편집기)** — 구현 기준(현행). 2026-12-05 "휴대폰에서 예배 탭이 안 눌린다"
> - 원인: 휴대폰(≤767px) 상단바가 **가로 스크롤 상자**(`overflow-x:auto`)였다. 스크롤 상자는 안쪽 `position:absolute` 메뉴(⚙예배·＋추가)를
>   자기 높이(44px)로 잘라서, 눌러도 메뉴는 열렸는데(hidden=false) 화면에는 안 보였다. ⚙예배·속성·▶발표는 화면 밖에 있기도 했다.
>   → **`.topbar`에 overflow를 다시 두지 말 것**(`tests/editor-mobile.test.js`가 지킨다).
> - 휴대폰: 상단바 두 줄(예배 고르기·▶발표 / 리스트·타일·＋추가·⚙예배 — flex `order` + `.topbar::after` 줄바꿈), 메뉴는 상단바 아래
>   **고정 시트**(`--menu-top`을 `wireMenu`가 열 때 잰다). 캔버스 줄 칸 나눔 숨김·"4 / 42"가 잘리지 않게.
> - 손가락 기기 = **`@media (pointer: coarse)`** 안에서만: 단추 44px · 목록 ▲▼◉✕ 40px · 선택 손잡이 22px · 입력칸 16px(사파리 확대 방지) ·
>   select는 `appearance:none`(웹킷이 높이를 무시) · 아이패드 세로/가로 상단바 줄바꿈 없음 · 목록 300px. 마우스 데스크톱·터치 노트북은 그대로.
>   화면 높이 `100dvh`(대체 100vh) · 키보드가 입력칸을 가리면 `visualViewport`를 보고 가운데로 · 속성 단추 "⚙ 속성"(⚙ 예배와 구분).
> - 시험: `tests/editor-mobile.test.js`(소스 가드) · `cloud/test/e2e-mobile.js`(wrangler dev 8787 수동 → 헤드리스 크롬 터치 흉내, 390/360/820/1180 + 데스크톱 1440, 66개).
>   스테이징에서 발표중 표시만 못 본다 — 브라우저 WebSocket에는 서비스 토큰이 안 실린다(시험 도구 한계, 사람 로그인은 된다).


> ⚠️ **v4.29 (클라우드: 관리자 멤버 관리 화면 · Access 맞추기 스위치 · 멤버 기록)** — 구현 기준(현행). 운영 = **`docs/cloud-cutover.md` 9절**, 설계 = `cloud/README.md` "멤버 관리"
> - **편집기 ⚙예배 → 👥 멤버 관리**(관리자 · 쓰기 가능일 때만): 목록(이메일·역할·더한 사람·더한 날·마지막 접속) · 더하기(이메일+역할) · 역할 바꾸기 · 빼기 ·
>   서비스 토큰은 보기 + **등록 빼기**(`remove_service_principal` — 이름으로, Lyra 등록만 · Access 토큰은 따로 · `bot:weekly-bulletin`은 `confirm`에 이름을 그대로 ·
>   같은 이름 둘이면 CONFLICT · 기록 action `remove_principal`, 클라이언트 ID 없음) · 변경 기록. 도구 7개 `cloud/src/members.tools.js`(list/add/set_member_role/remove_member ·
>   remove_service_principal · access_sync_status · sync_access_members) = **`min_role: "admin"` + `remote: false`** → 원격 MCP 목록에 없다(mcp_max_role 그대로 editor). 멤버 도구는 `changed`를 방송하지 않는다.
> - 규칙(`cloud/src/members.js`): 역할 admin/editor/reviewer · 이메일 소문자+형식 · 50명(Access 무료 좌석) · **마지막 관리자 낮추기·빼기 거절** · **자기 자신 역할 바꾸기·빼기 거절**
>   (자기 보호는 사람(kind user)만 — 그래서 마지막 관리자 시험은 관리자 봇으로 한다). `members.added_by`·`last_seen_at`(날짜가 바뀔 때만 = 멤버당 하루 1행) ·
>   `members_log`(1,000줄, 100번째마다 정리 · migrate.js members는 새로 들거나 바뀐 행만 `import`).
> - **Access 맞추기 = 스위치**(`cloud/src/access-sync.js`, 기본 꺼짐): 꺼져 있으면 결과·화면이 할 일 + 붙여 넣을 `cf zero-trust access policies get/update` 명령
>   (이메일 전체) + 대시보드 순서를 준다. 켜면(`LYRA_ACCESS_SYNC=1` + `CF_ACCOUNT_ID`·`CF_ACCESS_POLICY_ID`·`CF_ACCESS_SYNC_TOKEN`, 선택 `LYRA_ACCESS_KEEP`)
>   그 정책 하나만 GET → 이메일만 차이 → PUT(읽기 전용 필드만 뺀 나머지 그대로) → 다시 GET 확인. 부르는 사람·KEEP은 빼지 않는다 · decision allow 확인 · 실패해도 Lyra 변경은 남고 명령을 준다.
>   **토큰(Account · Access: Apps and Policies · Edit)은 정책 하나로 좁혀지지 않는다** — 만들기·운영 Access 변경은 오너 승인 뒤(아직 안 만들었다).
> - 시험: `bun run test` **193개**(`cloud/test/members.test.js` 24 — 도구 역할·노출은 `_members-probe.js`를 따로 띄운 프로세스에서), `cloud/test/e2e-members.js` 33개
>   (wrangler dev 8790을 수동 → 가짜 Cloudflare API(`_fake-cf-access.js`, `LYRA_CF_API` — 사용자 문서에 적지 않는다)로 자동 · 헤드리스 크롬). 스테이징 23/23 · 멤버 도구 CPU Worker 0~2ms · DO 0~1ms.

> ⚠️ **v4.28 (클라우드 2단계 ⑤: 공개 보기 링크 · 클라우드 내보내기 제거 · 무료 플랜)** — 구현 기준(현행). 운영 = **`docs/cloud-cutover.md` 8절**
> - **오너 결정(2026-12-04)**: 클라우드에는 **내보내기 없음**(PDF·이미지·.lyra — 설치판만) · **Workers 무료 플랜 유지**(클라우드 경로의 어떤 요청도
>   Worker CPU 10ms 이하) · 편집자 로그인 = **이메일 OTP**(계정 전체 IdP로 켜 둠 — 운영 Access 앱은 그대로, 옮기는 날 멤버 이메일만 더한다) ·
>   **편집과 「발표 준비」(3단계 오프라인 캐시)는 편집자 이상만** · 검토자 역할은 남겨 둠(방송실 PC 토큰·MCP 읽기 전용이 쓴다 — 존폐는 오너).
> - **내보내기 제거**: `cloud/src/exports-do.js`·`exports-worker.js`·`zip-stream.js`·Browser Run 바인딩 삭제, DO `/api/export/*` = 404(이유 문장),
>   편집기 내보내기 메뉴는 클라우드에서 숨김. `export_service_package`는 **`core/tools/package-local.tools.js`(설치판 전용)** 로 옮기고 `package.tools.js` 삭제
>   (Registry 중립 목록에서 뺐다 — 클라우드 HTTP로 부를 수 있던 구멍). `get_download_link` = 미디어 하나만. `export_service`(JSON)는 남긴다(받기·가져오기).
> - **.lyra 가져오기도 제거(오너 결정 2026-12-05)**: 클라우드 편집기의 📥 가져오기(브라우저가 .lyra·예전 JSON을 풀어 첨부를 올리던 `importServiceCloud`)·
>   `/vendor/fflate.js`를 없애고 ⚙예배의 "파일" 칸을 이름표(`#menu-file-label`)째 감춘다. DO `/api/import-service` = 404(이유 문장).
>   `import_service`는 **남긴다**(스냅샷 되살리기 · 설치판 .lyra·☁ 받기가 쓴다) — `url_map`(클라우드 .lyra 전용)을 빼고, **클라우드(`ctx.local=false`)에서는
>   첨부(base64)가 든 페이로드를 `INVALID_INPUT`으로 거절**한다. 설치판의 .lyra 만들기·가져오기는 그대로(방송실 PC는 USB로 옮긴 .lyra를 받는다).
>   시험: `bun run test` 169개(`tests/import.test.js` — 클라우드 거절 · 설치판 .lyra 왕복), `e2e-write.js` 29 · `e2e-editor.js` 17.
> - **공개 보기 링크 `/v/<토큰>`**(`cloud/src/view-links.js`): 토큰 32바이트 base64url(43자) · DO `view_links`에 **sha256만**(+끝 4자 힌트) ·
>   보이는 장만(id·background·elements·transition + 제목·날짜·테마 — 이메일·rev 없음) · 미디어 허용 목록 = 보이는 장의 `collectAssetUrls`
>   (`/v/<토큰>/m/<sha256>.<ext>`) · DO 60초 캐시(`changed`·고치기·취소에 비움) · 기본 만료 = 예배일 + 14일(KST 그날 끝, 지났으면 오늘 + 14, **최대 365일** —
>   서버·편집기 둘 다) · 취소 즉시 410 · 한도: `VIEW_RATE` 바인딩(링크별 분당 1,200) + 하루 링크별 `LYRA_VIEW_DAILY_LIMIT` 10,000 · 전체 `LYRA_VIEW_DAILY_TOTAL`
>   30,000(UTC 날짜, 25번마다 저장 — DO가 내려가도 이어 센다). Worker가 410/404/429를 격리 공간에 잠시 기억해 DO에 다시 묻지 않는다(화면 껍데기는 늘 준다 —
>   취소된 링크도 화면이 이유를 보여 준다). Worker → DO `/_view/data`·`/_view/media`(헤더 `x-lyra-view`, Access JWT 없음).
>   화면 `client/viewer/`(정적 `/v/_/`, 같은 렌더러, 키·탭·밀기, 편집 UI·쓰기·발표 조작 없음, noindex·CSP `default-src 'self'`·no-referrer·DENY —
>   CSP가 Cloudflare 분석 비콘도 막는다: 주소에 토큰이 있다). live-follow는 자리만(뷰어가 `/data`를 다시 읽는 구조).
> - **새 Registry 필드 `min_role`**: access가 정하는 역할보다 높아야 할 때만. `refusal()`이 roleAllows 다음에 본다 → MCP 목록에서도 빠진다.
>   보기 링크 도구 4개(`create/list/update/revoke_view_link`, `cloud.tools.js`) = `min_role: "editor"`. 원격 MCP 수: reviewer 27 · automation 67 · **editor/admin 71**.
>   편집기 ⚙예배 → 🔗 보기 링크(클라우드 · 편집자 · 쓰기 가능일 때만).
> - **Access**: `<호스트>/v/*` 경로 한정 **Bypass 앱**(cf CLI) — 더 긴 경로가 이겨 나머지는 그대로 302. 스테이징에서 경로 표(`/v`·`/vx`·`/v/../api/tools`·
>   `/v/%2e%2e/…`·`/uploads`·`/mcp`·`/ws`·`/_migrate` 등 전부 302) 확인. URL 정규화는 Access보다 먼저 일어난다.
> - **media 스캔 묶음**: CRC32 계산을 없애고(쓰던 곳 = 클라우드 .lyra뿐) R2 목록 100개씩(`SCAN_BATCH`), 이어갈 자리 `do_meta`.
>   스테이징 592개 = 알람 6번 · **3~6ms**(예전 64~190ms). 새 DO 첫 요청 19ms(스키마, 한 번).
> - 시험: `bun run test` **168개**(`cloud/test/view.test.js` 13 — 클라우드 도구 역할은 **`_view-probe.js`를 따로 띄운 프로세스**에서 본다: bun test는
>   파일끼리 모듈 레지스트리를 같이 써서 같은 프로세스에 cloud.tools.js를 실으면 설치판 목록 수 시험(`tests/mcp.test.js`)에 섞인다),
>   `cloud/test/e2e-view.js` 48개(스스로 wrangler dev 8789, 하루 상한 25), `e2e-editor.js` 17 · `e2e-mcp.js` 35 · `e2e-write.js` 26.
>   스테이징(무료 플랜·합성): 증명 33/33 · 새 브라우저 프로필로 로그인 없이 열림 · 취소 108ms · 만료 45초 → 410 · 검토자·자동화 FORBIDDEN ·
>   Worker CPU 화면 0~1 / data 1~3 / 미디어 1~6ms · OTP 코드 입력 화면까지(틀린 코드 거절). 분당 상한은 로컬에서 한도 5 임시 설정으로(6번째 429).

> ⚠️ **v4.27 (클라우드 2단계 ④: 공존 · 옮기는 날 · 되돌리기)** — 구현 기준(현행). 체크리스트 = **`docs/cloud-cutover.md`**
> - **설치판 읽기 전용 표시 `data/READONLY`**(`scripts/lyra-readonly.js on --cloud-url … | off | status`, 빈 파일도 됨): `initLocalRuntime`의
>   `readonlyState()`가 켤 때 읽는다 = `LYRA_READONLY=1`(환경변수를 **명시하면** 이긴다 — `0`이면 파일이 있어도 쓰기). 서버·CLI·stdio MCP 모두.
>   런타임 `readonly_info` → `whoami.readonly_reason`(클라우드 주소) → 편집기 배너 · 시작 로그.
> - **도구 플래그 `mirror: true`** = 읽기 전용에서도 허용(`refusal`: `!read && !live && !mirror`). 지금은 `pull_cloud_service`뿐 —
>   안에서 `{...ctx, readonly:false}`로 `import_service`·`delete_service`만 부른다.
> - **"☁ 클라우드에서 이번 주 예배 받기"** `pull_cloud_service`(local · `remote:false` · mirror) + `cloud_mirror_status`(`core/tools/cloud-pull.tools.js`):
>   설정은 주보 자동화와 같은 `core/lib/cloud-config.js`(`cloud.json`(데이터 폴더) → `LYRA_CLOUD_CONFIG` → `~/.config/lyra/mcp-cloud.json`,
>   headers 또는 headersHelper — 값은 찍지 않는다. `scripts/lyra-remote.js`도 이걸 쓴다). HTTP `list_services` → 오늘(KST) 이후 가장 가까운 날
>   예배 전부(최대 5) → `export_service(assets:false)` + `/uploads/<sha256>`를 하나씩(sha256 확인 · 있으면 건너뜀 · 주소 그대로) → `import_service`.
>   다시 받으면 예전 사본 삭제(발표 중이면 남김), 대응표 settings `cloud_mirrors`(설치판 전용 — sync·rollback이 옮기지 않는다).
>   설계의 ".lyra로 받기" 대신 첨부를 하나씩 — `/uploads`는 Worker CPU 0~2ms, `.lyra`는 41~84ms(스테이징 실측). 편집기 ⚙예배 → 파일(설치판 · 설정이 있거나 읽기 전용일 때만).
> - **`migrate.js sync`**(옮기는 날): 앱 표 9개를 클라우드 덤프와 비교해 다른 행만 upsert, 설치판에 없는 행은 새 DO 끝점 **`/_migrate/prune`**(앱 표만 ·
>   templates는 custom만 · settings·콘텐츠 거절 · 예배면 장도 · **클라우드가 쓰기 가능이면 409**). `/_migrate/status`에 `readonly`. 예산 초과는 쓰기 전에 멈춤.
>   미디어는 `media-verify`로 이미 있는 것을 표시하고 새 것만 올린다.
> - **되돌리기 `cloud/migrate/rollback.js`**: `/_migrate/dump` 전부 → 새 데이터 폴더의 `worship.db`(바탕 DB 위 — 콘텐츠·맥 설정 유지, 열 교집합, 한 트랜잭션,
>   schema는 `core/db/schema.sql` + `core/db/migrate.js` 직접 — assets.generated 불필요) + 첨부(바탕 uploads를 **sha256으로** 찾아 복사, 없으면 `/uploads`에서
>   받아 확인) + integrity·FK·행 수·예배별 장 수 보고서. 클라우드에 쓰지 않는다.
> - 시험: `bun run test` 159개(`tests/coexist.test.js` 가짜 클라우드 HTTP · `cloud/test/cutover.test.js`), `cloud/test/e2e-cutover.js` 18개
>   (wrangler dev를 읽기 전용 → 쓰기 가능으로 스스로 두 번 띄운다 — 포트 8788), 스테이징 rollback 591개·214.6MB = 29초 / 바탕 폴더 1.5초 · 예배 4/4 · 첨부 590/590.
>   `cloud/test/_migrate-fixture.js` = migrate·cutover 시험 공용 합성 원본·가짜 클라우드.

> ⚠️ **v4.26 (클라우드 2단계 ③: 원격 MCP 쓰기 · 주보 자동화 전환)** — 구현 기준(현행)
> - 원격 MCP가 쓰기 도구를 연다(같은 `execute()`·`refusal()`). 역할별: reviewer 27 · automation/editor 67(쓰기 40).
>   상한 `mcp_max_role`(settings, 기본 editor — admin도 MCP로는 편집자) · `set_mcp_max_role`(관리자, 원격 비노출 — reviewer = 비상 읽기 전용).
> - **자동화는 자기가 만든 예배에서만 `remove_slide`**: `services.created_by`(새 열, `actorKey` = 이메일·봇 이름, 경로·클라이언트 없이)를
>   `create_service`·`writeService`(build_weekly_service·import·duplicate)가 적고, `assertOwnsService`(`core/tools/access.js`)가 본다.
>   예전 예배(NULL)·남의 예배는 FORBIDDEN. 사람(editor+)은 제한 없음.
> - **쓰기 한도·로그**(`cloud/src/mcp-guard.js`): 원격 MCP 쓰기만 행위자별 분당 60(메모리 — DO가 내려가면 초기화, 안전망) +
>   `mcp_log` 한 행(인자·결과 본문은 안 남긴다, 90일). "쓰기" = `!read && !live && !local && remote !== false`(숨김 도구를 세면 60번째에서 막혔다).
>   관리자는 편집기 HTTP로 `list_mcp_log`.
> - **`get_download_link`**: .lyra·미디어의 15분 서명 링크(`/api/download`, 서명 = 인증 → Worker가 JWT를 안 본다. relay 서명과 종류가 달라 서로 못 쓴다).
>   Access가 엣지에서 먼저 막으므로 토큰 없는 curl은 그 경로 Bypass 앱이 필요(오너 결정). 링크를 만들 때 media 스캔을 깨운다,
>   스캔 뒤에 옮겨진 파일은 매니페스트가 그 자리에서 media 행을 만든다(예전엔 조용히 빠졌다).
> - `whoami`가 서비스 토큰 만료(`expires_on`, 30일 전 `warning`)를 알려 준다. `create_upload`는 절대 주소 + curl 명령.
> - **주보 자동화 대상 전환**: `LYRA_TARGET` 또는 `~/.config/lyra/target`(cloud|local, 기본 local). cloud = `scripts/lyra-remote.js check`
>   (whoami — 실패하면 Claude를 안 부르고 알림, 종료코드 3 인증·4 연결·5 역할/모드) → `claude -p --mcp-config ~/.config/lyra/mcp-cloud.json
>   --strict-mcp-config`. 서비스 토큰은 키체인 → headersHelper(값을 찍지 않는다). local = 예전 경로 그대로. 스킬은 대상별로
>   업로드(`lyra-remote.js upload`)·`mcp__lyra__build_weekly_service`(dry_run 먼저)를 고른다. 설정법은 `cloud/README.md`.
> - **스테이징 실측**(별도 Worker·DO·버킷·Access 앱, 합성 데이터, Workers 무료 플랜 — 표는 `cloud/README.md`): Browser Run PDF가 Access를
>   통과(25쪽 6.8초, 한글 정상), 첫 배포 media 스캔 591개·214MB = 알람 13번·알람당 DO CPU 64~190ms, .lyra 73개·105MB = Worker CPU 41~84ms,
>   515개 = 528ms — **모두 끊기지 않았지만** Worker 10ms(문서)를 넘는다 → Free/Paid 결정 자료. `/uploads`는 크기와 무관하게 0~2ms.
>   매니페스트는 media 표로 크기를 읽는다(R2 head를 첨부마다 부르면 515개에서 DO 요청당 R2 호출 1,000개를 넘어 실패했다).
>   `scripts/deploy-config.js --staging` → `.wrangler.staging.jsonc`(git 제외 규칙 `.wrangler.*.jsonc`).
> - `lyra-remote.js`의 멀티파트 조각은 **메모리로 읽어** 보낸다(`Bun.file().slice()`를 그대로 body로 주면 wrangler dev에서 멈췄다).
> - 테스트: `bun run test` 145개, `cloud/test/mcp-guard.test.js`(한도·로그·정리·서명 분리), `cloud/test/e2e-mcp.js` 31개(dev:write — 역할별 목록·
>   쓰기 → WebSocket changed·봇 삭제 규칙·서명 PUT·원격 dry_run = 설치판 래퍼 dry_run·실제 생성·내려받기 링크·로그·상한·61번째 거절).
>   `e2e-editor.js`는 예배를 직접 고른다(`pickService` — 다른 시험이 남긴 예배 때문에 편집기가 엉뚱한 예배를 열었다).

> ⚠️ **v4.25 (클라우드 2단계 ②: 편집 경로 — 업로드 · 가져오기 · 내보내기)** — 구현 기준(현행)
> - 원칙: 서버(Worker·DO)에는 ffmpeg·LibreOffice·poppler·크롬이 없다 → **바이트는 브라우저 ↔ R2**, DO는 판단·기록만.
>   편집기는 `whoami.local`로 클라우드인지 안다(`client/shared/api.js` `runtimeInfo()`/`isCloud()`) — 같은 버튼, 다른 길.
>   배포판은 여전히 읽기 전용(`LYRA_READONLY=1`). 쓰기 시험은 `cd cloud && bun run dev:write`(합성 데이터).
> - **업로드**(`cloud/src/uploads.js`, 클라 `client/shared/cloud-media.js`): 브라우저가 sha256·CRC32 → `create_upload` →
>   R2에 PUT → `finish_upload`. 키 = `media/<sha256>.<ext>`(같은 파일은 `already`로 건너뜀), 95MiB 넘으면 50MiB 조각 멀티파트.
>   주소 두 방식: presigned(R2 API 토큰 + 버킷 CORS, `src/sigv4.js`) / relay(`LYRA_UPLOAD_SECRET` HMAC 주소로 Worker가 본문을
>   R2 바인딩에 흘림 — 한 번에 올리면 R2가 sha256 확인). **영상은 H.264 MP4만**(MP4 상자에서 코덱을 읽어 HEVC·WebM은 이유와 함께
>   거절) · 대표 프레임은 브라우저가 가운데 프레임을 JPEG로(`posters/<sha>.jpg` → `/uploads/posters/…`). 서버 안에서 올리는 도구
>   (`upload_media` 등)도 저장소가 `contentAddressed`(클라우드 R2)면 sha256 이름으로 저장한다(`saveUpload` — 설치판은 예전처럼 ULID).
> - **media 표**: 이름·크기·길이·해상도·코덱·CRC32·대표 프레임. 1단계에서 옮긴 파일은 DO 알람(`src/media-scan.js`)이
>   R2 목록으로 행을 만들고 CRC32를 채운다(한 번에 16MB, 네이티브 zlib) — 실데이터 588개에 행 쓰기 ≈1,180(한 번).
> - **PDF·이미지 → 슬라이드**: 브라우저 pdf.js가 쪽마다 2560px WebP → 새 도구 `add_image_slides(service_id, urls, position?)`
>   (access add — 설치판 import_pdf와 같은 이미지 장, `core/lib/image-slide.js`). .pptx는 "PDF로 저장해서" 안내.
>   pdf.js·cmaps·fflate는 `cloud/scripts/build-assets.js`가 `/vendor/`로 복사.
> - **주보 성구 추출 규칙은 하나**: `core/lib/pdf-refs-core.js`(런타임 중립 — `extractRuns`·`refsFromRuns`).
>   설치판 `pdf-refs.js`는 그 위의 얇은 껍데기(poppler 위치 정렬 + Node pdf.js), 브라우저는 `client/shared/pdf-browser.js`.
>   `client/shared/{pdf-refs-core,bible-ref}.js`는 gen-assets가 만드는 **사본**(element-match와 같은 Bun 제약 — 커밋 안 함).
>   시험 `tests/pdf-refs.test.js` + 합성 픽스처 `tests/fixtures/bulletin-refs.pdf`.
> - **내보내기**: PDF = Browser Run(`env.BROWSER.quickAction("pdf")`)이 `/export`를 굽는다. Access를 지나려고
>   **1회용 토큰**(예배 하나·3분·해시 저장, `src/exports-do.js`) + 내보내기 전용 서비스 토큰(`LYRA_EXPORT_CLIENT_ID/SECRET`)을
>   `setExtraHTTPHeaders`로 싣는다 — 그 브라우저는 그 예배의 `get_service`·`get_video_poster`만. 이미지 = 같은 PDF를 브라우저 pdf.js가
>   WebP로 쪼개 zip. 대표 프레임 없는 옛 영상은 편집기가 내보내기 직전에 떠서 올린다(`ensurePosters`).
>   **.lyra** = DO 매니페스트 + Worker가 R2 본문을 그대로 이어 흘리는 무압축 zip(`src/zip-stream.js`, FixedLengthStream — Worker가
>   바이트를 만지지 않아 무료 플랜 CPU 10ms 안). CRC32가 아직 없으면 `409 MEDIA_PENDING`(편집기가 기다렸다 재시도).
>   .lyra/JSON 가져오기는 브라우저가 풀어 첨부를 올리고 `import_service(payload, url_map)`(새 인자 — 옛 url → 새 url).
> - 설치판 전용(클라우드에서 감추거나 이유를 말한다): 루프 영상 굽기 · PPT 라이브러리 · 상태 점검 · 업데이트 · 접속 주소.
> - `get_video_poster`는 클라우드에서 `remote:false`(설계 3.7.4 비노출). 원격 MCP 쓰기는 3번 PR.
> - 테스트: `bun run test` 136개, `cloud/test/upload.test.js` 18개(SigV4 AWS 벡터·zip·업로드·스캔·토큰·코덱 판별),
>   `cloud/test/e2e-write.js` 27개(dev:write — relay·중복·Range·위조/크기/sha 거절·역할·포스터·.lyra 스트림·url_map·
>   로컬 Browser Run PDF·토큰 범위·100MiB 멀티파트), `cloud/test/e2e-editor.js` 12개(헤드리스 크롬으로 실제 편집기 —
>   H.264 업로드+포스터·HEVC 거절·PDF 가져오기·성구·PPTX 안내·PDF/이미지/.lyra 내보내기·.lyra 다시 가져오기).
>   실측: .lyra 73개·98.5MB 0.48초(sha256 73/73), 100MiB 멀티파트 1.1~1.4초, PDF 3장 ~1초(첫 실행 13초 = 크롬 기동).

> ⚠️ **v4.24 (클라우드 2단계 ①: 발표 세션 분리 · 접속자 표시)** — 구현 기준(현행)
> - **발표 = ▶ 발표로 시작하는 세션**(설계 3.4). 새 도구 `present_start(service_id, page_index?)` — 발표할 예배가 바뀌는 곳은 여기뿐.
>   같은 예배로 다시 시작하면 **위치를 지키고 알림도 없다**(발표 창을 하나 더 열어도 1장으로 안 돌아간다), 다른 예배면 첫 장부터
>   새 세션(`session_id`·`started_by`=actorLabel·`started_at`). `present_goto`에 다른 service_id를 주면 새 세션.
>   `present_set_service`는 **예전 이름**(스크립트 호환 — 같은 예배면 위치 유지)으로 남겼다.
> - **편집기는 예배를 열 때 발표를 건드리지 않는다**: `selectService`의 `present_set_service` 호출을 없앴다(예전엔 여러 곳에서 편집하면
>   발표 화면이 엉뚱한 예배로 넘어갔다). ▶ 발표는 `/presenter/?start=<id>`를 열고, **발표 화면이 스스로** `present_start`를 부른 뒤
>   `history.replaceState`로 주소에서 지운다(새로 고쳐도 세션을 다시 시작하지 않게). 다른 예배를 발표 중이면 먼저 확인창.
>   목록 행 더블클릭(그 장 발표)도 다른 예배면 확인 후 `present_start`. 회귀 테스트 `tests/present.test.js`가 소스에서 이걸 지킨다.
> - **발표 상태 저장소 `ctx.present = {load, save}`**: 설치판 = 프로세스 메모리(`memoryPresentStore`, 예전과 같다),
>   클라우드 DO = SQLite `present_state` 표(행 1개, `cloud/src/do-runtime.js` `createPresentStore`). DO가 Hibernation으로 메모리에서
>   내려가면 모듈 변수가 사라져 epoch가 바뀐 것처럼 보이고, 발표 화면이 휴대폰 리모컨 명령을 "재시작"으로 읽어 자기 위치로 덮어쓴다
>   → 저장해 둔다(넘길 때마다 행 쓰기 1). 실측: wrangler dev를 껐다 켜도 epoch·seq·세션 그대로.
> - **접속자 표시**(설계 3.3, 소프트 — 잠그지 않는다): `core/lib/presence.js`(런타임 중립 — 설치판 `adapters/ws.js`·클라우드 DO 공용).
>   편집기 → `{type:"presence", tab, service_id, slide_id, editing, device}`(바뀔 때만, 1.5초 주기 확인),
>   서버 → `{type:"presence", list:[{tab, who, device, service_id, slide_id, editing, at}]}`. **who는 서버가 붙인다**(클라우드 = Access
>   이메일·봇, 설치판 = null → 기기 이름). 1KB 넘는 메시지·모양이 틀린 id·발표 화면이 보낸 것은 버린다. DO는 소켓 attachment에
>   두므로 행 쓰기가 없다. 편집기: 상단바 `#presence`(같은 예배를 보는 사람), 목록 썸네일 `.peer-mark`(✎=편집 중),
>   지금 장을 남이 고치는 중이면 캔버스 위 `#peer-note`. 덮어쓰기는 여전히 rev가 막는다. 휴대폰(≤767px)은 상단바 표시 숨김.
> - **FTS 행 쓰기 = 색인한 행당 1(확정)**: 배포판 이전(2026-12-04)에서 Cloudflare 분석이 이전 장부와 맞았다.
> - 테스트: `bun run test` 109개, CLI 회귀 67단계 차이 = `present_start` 이름 + 발표 결과의 세션 필드뿐,
>   `cloud/test/e2e-local.js` 53개(세션·DO 저장·접속자 표시·위조 who 무시·잘못된 메시지 무시 포함).

> ⚠️ **v4.23 (클라우드 1단계: 미리보기 — Worker + 교회 DO + R2 + 원격 MCP, 읽기 전용)** — 구현 기준(현행)
> - 위치: **`cloud/`**(자기 package.json·wrangler.jsonc). 설치판 코드는 그대로 — CLI 회귀 67단계 차이 0, `bun run test` 101개.
>   사용법·측정값·배포 체크리스트는 `cloud/README.md`.
> - **Registry는 설치판 전용 모듈 이름을 모른다**: 예전 `loadTools()`의 `if (rt.local) import(…)`는 문자열만으로도 wrangler(esbuild)가
>   bun:sqlite·pdf.js·실행파일 자산을 끌어와 빌드가 깨진다. → 런타임이 `runtime.loadRuntimeTools()`로 싣는다
>   (설치판 = `core/tools/local-tools.js`, 클라우드 = `cloud/src/cloud.tools.js`). 런타임 중립 모듈 안의 로컬 도구도 떼어 냈다:
>   `media-local.tools.js`(import_pdf·루프 영상·대표 프레임·probe) · `bible-ref-local.tools.js` · `package-local.tools.js`.
>   `tests/runtime.test.js`가 Registry에서 닿는 모듈 전체(정적·**동적** import)를 따라가 금지 모듈이 없는지 본다.
>   ⚠️ 테스트 런타임(`tests/_setup.js`)도 `loadRuntimeTools`를 넘겨야 로컬 도구가 실린다.
> - 같은 이름·런타임별 구현: `content_status`(클라우드 = 표 행 수만), `list_fonts`(클라우드 = fonts.json을 JSON import).
>   ⚠️ 설치판에서 fonts.json을 JSON으로 import하면 **안 된다** — assets.generated.js가 같은 파일을 `type:"file"`로 먼저 싣고
>   Bun은 경로별로 한 번만 실어서 JSON 쪽이 **경로 문자열**을 받는다(CLI 회귀가 list_fonts 0개로 잡았다).
> - 공용으로 뺀 것: `adapters/http-tools.js`(/api/tools 경로 — 설치판·DO가 같이), `core/lib/asset-refs.js`(collectAssetUrls·remapAssets·remapTracks — 공유·이전 도구가 같이).
> - Worker: Access JWT(RS256, JWKS 모듈 캐시) → 신원만 `x-lyra-actor`로, 역할은 DO의 `members`/`service_principals`.
>   개발용 우회는 `--var LYRA_DEV_AUTH_BYPASS:1` **그리고** localhost 호스트일 때만. `/uploads/<sha256>.<ext>` → R2 직접(Range·416·304).
> - 원격 MCP 읽기 26개(설계 22 + whoami·outline·get_slides + get_service_snapshots), DO 안 `createMcpHandler`(SDK v2 저수준 Server).
>   예전(initialize) 클라이언트와 2026-07-28 무상태 요청 둘 다 실측 통과(MCP Inspector CLI 포함). 편집기는 whoami로 읽기 전용이면 안내.
> - 이전 도구 `cloud/migrate/migrate.js`: 실데이터 사본 실측 — 미디어 588개·210MB, 행 쓰기 **165,339**(성경 본문 행당 3.06, **FTS 행당 1**)
>   → 하루 9만 예산이면 **이틀**. 체크포인트·잠금·kill -9 후 재개·검증(행 내용·sha256) 실측.

> ⚠️ **v4.22 (클라우드 0단계 후속: MCP 준비)** — 구현 기준(현행)
> - 왜: 클라우드에서는 CLI를 옮기지 않고 **원격 MCP**만 둔다(설계 3.7). 그 전에 설치판에서 미리 해 두면 원격 MCP가
>   "같은 함수를 다른 전송에 붙이기"가 되는 것들(설계 7.1 ①~⑨). 설치판 동작은 그대로 — CLI 회귀 67단계 중 차이는
>   새 도구 이름뿐.
> - **도구 `access`(필수)**: `read | add | change | admin | local`(`core/tools/access.js`). 필요 역할·MCP annotations·
>   노출·읽기 전용 허용이 **전부 여기서 나온다**(어댑터에 도구별 표 없음). `title`(한국어 표시 이름)도 필수 —
>   `register()`가 없으면 던진다. `read`는 access에서 정해지고 **local 도구만 직접 적는다**. `list_element_keys`는
>   읽기인데 쓰기로 돼 있어 매번 "changed"를 냈다 → 고침. 내보내기(이미지·PDF·패키지)도 데이터를 안 바꾸므로 읽기.
>   보조 표시 두 개: `live: true`(present_* — 발표 화면만 움직임: "changed" 없음, 읽기 전용에서도 허용),
>   `remote: false`(원격 MCP 비노출: 발표 조작·base64 도구·`restore_slides`·`set_service_slides`).
> - **`ctx.actor = {kind, id, role, via, client}`**: 역할 검사는 **`execute()` 한 곳**(`registry.refusal`).
>   설치판 어댑터(HTTP·CLI·stdio MCP)는 `localActor(id, via)` = 관리자. `updated_by`는 `actorLabel(actor)` —
>   설치판은 **예전 글자 그대로**(`tab:<id>`·`cli`·`mcp`·`http`, 실행 취소가 이걸로 내 변경을 찾는다), 원격 MCP 사용자는
>   `이메일 (클라이언트)`. 예전처럼 문자열 actor를 줘도 받는다. actor가 없으면 로컬 런타임=관리자, **클라우드=익명(전부 거절)**.
>   역할: reviewer(읽기) < automation(추가·수정) ≤ editor < admin(관리·local). 원격은 `mcpActor()`가 상한(기본 editor)을 씌운다.
>   미구현(1·2단계): automation의 "remove_slide는 자기가 만든 예배만", `settings.mcp_max_role`, members 표.
> - **`core/mcp-core.js`(SDK 무관)**: `listTools({role, surface})` = 이름순 + title + annotations,
>   `callTool(name, args, ctx, {surface})` = 결과 텍스트 + **10만 자에서 자르고** outline·get_slides 안내.
>   surface `stdio` = 설치판에서 쓸 수 있는 전부(예전과 같다), `remote` = local·`remote:false` 제외.
>   목록 = 부를 수 있는 것(같은 `refusal()`로 거른다). stdio 어댑터(`adapters/mcp.js`)는 SDK에 잇기만 한다.
> - **새 도구**: `whoami` · `get_service_outline`(장마다 id·rev·숨김·제목=가장 큰 글자·요소 종류·60자 미리보기·배경 종류)
>   · `get_slides`(slide_ids 또는 offset/limit, 최대 100장, next_offset).
> - **`LYRA_READONLY=1`**: 런타임 `readonly` → 읽기·발표 넘기기 외 `READONLY`(HTTP 403·CLI 2). HTTP 멀티파트 특례
>   (업로드·가져오기)도 같은 규칙. MCP 목록에서도 빠진다.
> - **결과에 서버 절대경로 없음**: 내보내기 결과는 저장소 키(`exports/…`)만. **CLI가 그 키의 실제 경로를 `path`로
>   붙여** 보여 준다(예전 출력과 같은 자리). `export_slide_images`는 `dir` 대신 `key`(폴더 접두어).
> - **주보 조립 = Registry 도구 `build_weekly_service(spec, base_service_id?, title?, worship_part?, dry_run?)`**
>   (`core/tools/weekly.tools.js`, access add). 예전 스크립트는 CLI를 70~110번 새 프로세스로 불렀고 중간 실패 시
>   반쯤 만든 예배가 남았다 → 이제 Base를 읽어 **메모리에서** 최종 슬라이드 목록을 다 만든 뒤(편집·광고·찬송 가사
>   +Base 디자인·영상 배경·교독문·성경·재정렬) **Base 스냅샷 + 새 예배를 한 트랜잭션**으로 쓴다(`writeService`).
>   생성 블록은 `templateSlides()`(apply_template에서 뽑은 "저장 안 하는" 생성기)로, params는 콘텐츠 도구 스키마의
>   기본값까지 그대로 — 예전 add_*_slides와 같은 분할. dry_run = 같은 계획, 쓰기 없음.
>   광고 image는 **이미 올린 url**만(실제 실행에서 없으면 거절, dry_run은 경고). Base id = 인자 → 설정 `weekly_base_service_id`.
>   `scripts/build-weekly-service.js`는 **얇은 래퍼**(로컬 이미지 upload_media → 도구 → 예전 출력 형식, `--json`).
>   Base 백업은 `data/base-backups/*.json` 대신 **`service_snapshots` 표**(외래키 없음 — 예배를 지워도 남는다,
>   예배마다 최근 30개, 넣은 순서 rowid로 정리) + `get_service_snapshots`(목록 / snapshot_id면 payload → import_service로 되살림).
>   회귀: `tests/weekly-regression.js`가 **git 7732959의 예전 스크립트**(CLI 경로만 바꿔 꺼냄)와 새 도구를 같은 사본에서
>   돌려 ① 예전 실제 실행 출력 줄 = dry_run 출력 줄 ② dry_run = 실제 실행 ③ 만들어진 예배가 슬라이드 하나하나까지 같은지 본다
>   (개수·줄 번호만 출력). bun test는 합성 4주치(`tests/fixtures/weekly-fixture.js`), 실데이터는 `bun run test:weekly <사본> <spec…>`.
>   실측(실데이터 사본, 11-08~11-29 4주): 4/4 같음 · stdio MCP dry_run = 래퍼 dry_run.
> - 테스트: `tests/mcp.test.js`(access 전수·역할·원격 목록 24/36/+관리 4 계약·스냅샷·자르기·읽기 전용(CLI 실제 실행 포함)·
>   새 도구·stdio MCP), `tests/weekly.test.js`(회귀·dry_run 무쓰기·트랜잭션 원자성(트리거로 실패 주입)·스냅샷 30개·역할).
>   원격 목록 수가 설계 표(22/35)와 다른 이유: `content_status`·`list_fonts`는 아직 설치판 전용(local — 원본 폴더·
>   심은 글꼴 목록을 본다. 1단계에서 클라우드판을 따로), 새 읽기 도구 4개(whoami·outline·get_slides·get_service_snapshots),
>   쓰기 +1(build_weekly_service).

> ⚠️ **v4.21 (클라우드 0단계: 런타임 분리 · rev · 실행 취소 재설계 · 발표 로컬 우선)** — 구현 기준(현행)
> - 왜: Cloudflare(Workers + Durable Object SQLite + R2)로 옮길 준비. 설계서 7장 0단계.
>   **설치판은 그대로 동작**해야 한다 — CLI 회귀(`tests/cli-regression.js`, 67단계)가 새 필드 외 차이 0.
> - **런타임 어댑터** `core/runtime/`: 도구·Registry는 `ctx = { db, storage, events, local, actor, origin }`만 본다.
>   - `db`: 동기 `query(sql).get/all/run`·`get/all/run`·`transaction(fn)`. **위치 바인딩만**(객체 파라미터는
>     어댑터가 거부), 도구 안 **PRAGMA·BEGIN/COMMIT 금지**(DO `sql.exec`가 막는다). 구현 `sqlite-bun.js`.
>     PRAGMA(journal_mode 등)는 `core/db/index.js`의 `openBunDb`에만, `schema.sql`에서는 뺐다. 마이그레이션 본체는 `core/db/migrate.js`.
>   - `storage`: `put/get(range)/head/delete/list` — R2와 같은 모양(range `{offset,length}|{suffix}`, list `{objects,truncated,cursor}`).
>     키 = `uploads/…`·`exports/…`·`render-cache/…`·`source/…`. `localPath(key)`는 **로컬 전용**(네이티브 도우미용).
>     구현 `storage-fs.js`(data/). `/uploads`·`/render-cache` 서빙·export_service·.lyra·songs.json·업로드가 이걸 쓴다.
>   - `events`: `publish/subscribe`(구독자 오류가 이미 커밋된 쓰기를 깨지 않는다). 의존성 없음 → DO 안에서도 그대로.
>   - 진입점(server·cli·mcp·gen-tools-md)이 `core/runtime/local.js`를 먼저 불러 꽂는다. 테스트는 임시 DB로 직접 꽂는다.
> - **로컬 전용 경계**: ffmpeg·LibreOffice·poppler·크롬·서버 경로를 쓰는 도구는 `local: true` + **핸들러 안 동적 import**
>   (문자열 그대로 — 컴파일 바이너리에 담기도록). 모듈 전체가 로컬인 library/export/system/update/font는
>   `runtime.local`일 때만 싣는다. 런타임 중립 도구 모듈의 최상단 import 규칙은 `tests/runtime.test.js`가 지킨다.
> - **rev(낙관적 잠금)**: `slides.rev`=내용(background·elements·transition·hidden), `services.rev`=예배 정보(제목·날짜·테마·
>   전환·트랙). 쓰기마다 **같은 UPDATE 문에서** +1(트리거 금지 — DO 행 쓰기가 두 배가 된다) + `updated_at`·`updated_by`
>   (`tab:<탭id>`|`cli`|`mcp` — 계정이 생기면 이메일). 위치만 밀리는 건 버전 변경이 아니다. 기존 DB는 ALTER로 비파괴(멱등) 추가.
>   쓰기 도구의 선택 인자 `base_rev`(여러 장: `base_revs`, 순서: `strict`)가 낡으면 `CONFLICT`(HTTP 409·CLI 종료코드 3).
>   **생략하면 예전 동작** — 주보 자동화(`build-weekly-service.js`)는 그대로 돈다.
> - **실행 취소**: 예배 전체 교체(`set_service_slides`)를 버렸다. `client/editor/history.js`가 내 동작 뒤마다 **이 탭이 쓴 슬라이드**
>   (`updated_by`)와 내가 보낸 삭제·순서 바꾸기만 기록 → `restore_slides`에 내가 남긴 rev를 base_rev로 보낸다. 그 뒤 남이 고쳤으면
>   서버가 통째로 거절 → 안내만(아무것도 안 바뀜). 되돌릴 때 버전 번호를 바꿔 적어(relabel) 여러 단계가 이어지고, 사이에 남이
>   끼어들면 번호가 끊겨 자연히 거절된다. 남의 변경을 받아도 기록을 지우지 않고 기준만 옮긴다.
>   요소 저장은 **한 줄로 세운다** — 빠른 연속 저장이 같은 base_rev로 자기 자신과 충돌하던 것 방지.
>   충돌 안내는 토스트가 아니라 상단 6초 배너(`.notice`) — 내 변경이 저장되지 않았다는 건 분명히 보여야 한다.
> - **발표 로컬 우선**: 키를 누르면 먼저 넘기고 서버에 알린다. 발표 상태에 `seq`·`epoch`(서버 기동 id)·`origin`·`nonce`를 실어
>   내 에코·늦은 에코는 버린다(두 번 안 움직인다). 내 명령이 가는 동안 온 남의 명령은 잡아 두었다가 seq가 더 큰 것만 따른다.
>   서버가 재시작되면(epoch 변경) 발표 화면이 자기 위치·블랙아웃을 서버에 되돌려 준다. 키 연타는 `navSeq`로 마지막만 그린다.
>   예배를 불러오면 이미지·글꼴을 미리 받아 두고 `/uploads`는 `immutable` 캐시 → 서버가 꺼진 뒤 처음 보는 이미지 장도 나온다
>   (실측: 바이너리 종료 후 183장 이미지 정상, 다시 켜면 서버 위치가 발표 화면 위치로 복구). 휴대폰 리모컨은 예전처럼 서버 경유.
> - WebSocket 주소는 `location.protocol`을 따른다(`wsUrl()` — https면 wss).
> - **MCP는 런타임·전송 무관**(오너 결정: 클라우드에서도 원격 MCP로 유지, CLI는 로컬 전용): `buildMcpServer({actor})`가 지금
>   꽂힌 런타임의 Registry 스키마로 목록을 만들고 같은 `execute(ctx)`로 부른다. 로컬 런타임+stdio는 `import.meta.main`에서만.
>   그 런타임에서 못 쓰는 로컬 전용 도구는 목록에서 빠진다. 클라우드는 같은 서버 객체를 Streamable HTTP에 붙이면 된다.
> - 테스트: `bun run test`(35개 — 어댑터·경계·MCP(메모리 전송)·rev·restore_slides·편집기 기록), `bun run test:cli <데이터 사본> <out.json>`.
>   ⚠️ `client/editor/history.js`는 파일 자산으로도 심겨 있어 테스트에서는 **임시 사본**을 import한다(element-match와 같은 Bun 제약).
> - 남은 것(1단계 이후): 발표 세션 분리(편집기에서 예배를 열면 `present_set_service`가 발표를 옮기는 문제는 그대로),
>   OPFS 오프라인 준비, media 표·보관 규칙, 트랙 도구 base_rev.

> ⚠️ **v4.20 (포터블 배포 · 자동 업데이트)** — 구현 기준(현행)
> - 왜: 다른 교회에도 나눠 주려면 "Bun 설치 → 터미널 → 시드"를 시킬 수 없다.
>   **압축 풀고 더블클릭**이 되어야 한다. `bun build --compile`로 런타임까지 한 파일에 담는다.
> - **경로는 `core/lib/paths.js` 하나로** — 컴파일하면 `import.meta.url`이 디스크가 아니라
>   바이너리 속 가상 경로(`/$bunfs/root/…`)라 예전처럼 `../../data`를 계산하면 없는 곳을 본다
>   (실측: 서버는 뜨는데 편집기가 404). `process.execPath`는 **진짜 위치**를 주므로 이걸 쓴다.
>   `COMPILED` / `APP_DIR`(실행파일 옆) / `DATA_DIR`(쓰기 가능한 데이터) 셋만 기억하면 된다.
>   DATA_DIR은 **실행파일 옆 data/** 가 원칙(폴더째 USB로 옮기는 포터블), 쓰기가 막힌 위치면
>   OS 앱데이터로 대피한다. `LYRA_DATA`로 직접 지정 가능. 시작 로그에 항상 찍는다.
>   - 쓰기 가능 판정은 **프로브 파일을 실제로 써 본다**. `accessSync(W_OK)`를 쓰면 안 된다 —
>     Windows에서 디렉터리 ACL을 안 보고 읽기 전용 속성만 확인해서 Program Files를 통과시키고,
>     앱은 멀쩡히 뜬 뒤 **첫 저장에서야** 실패한다(예배 준비 중 최악의 시점).
>     실측: 555 권한 폴더에 두면 `~/Library/Application Support/Lyra` 로 대피하고 저장까지 정상.
> - **자산은 바이너리에 심는다**: `scripts/gen-assets.js`가 client·themes·fonts·schema.sql·
>   package.json을 훑어 `core/assets.generated.js`(import … with {type:"file"})를 만든다.
>   개발 모드에선 같은 import가 **디스크 실제 경로**를 주므로 서버 코드는 한 갈래다(client 수정 즉시 반영).
>   `bun run dev`가 이 생성을 먼저 돌린다.
>   - **한 파일을 모듈이자 임베드 자산으로 동시에 쓸 수 없다**(Bun 번들러가 named export를 잃는다).
>     그래서 `element-match.js`는 core가 원본이고 `client/shared/`로 **생성된 사본**을 둔다
>     (gen-assets가 매번 동기화하므로 낡을 틈이 없다).
> - **첫 실행 콘텐츠 등록**(`autoSeed`, `core/db/seed/index.js`): 저작권 자료는 배포판에 못 넣으므로
>   사용자가 `data/source/`에 넣고 다시 켜면 **비어 있는 표만** 채운다. 있는 파일만, 한 번만.
>   실측: hymns+readings만 넣으면 그 둘만 등록되고 성경은 명확한 오류, 2회차엔 재적재 없음.
>   콘텐츠가 0이어도 편집·발표·템플릿·폰트는 정상 동작한다(공개 배포가 성립하는 근거).
> - **런처(`Lyra-mac.command`·`Lyra-windows.bat`) 폐기** — 배포판이 그 역할을 대신한다.
>   런처는 `bun run server/index.js`를 직접 불러서, 생성물(`core/assets.generated.js`)이 없는
>   새 체크아웃에서는 **모듈을 못 찾고 죽었다**(실측). 소스 실행은 `bun install && bun run dev`.
>   런처가 하던 **브라우저 자동 열기**는 서버가 물려받았다 — **배포판이면 기본으로 열고**
>   개발 모드는 예전처럼 `LYRA_OPEN=1`일 때만(재시작이 잦아 매번 탭이 열리면 성가시다).
>   `LYRA_OPEN=0`으로 배포판에서도 끌 수 있다. 네 조합 모두 실측 확인.
>   더블클릭했는데 검은 창만 뜨고 아무 일도 안 일어나면 일반 사용자는 거기서 막힌다.
> - **생성물은 저장소에 두지 않는다**(`core/assets.generated.js`·`client/shared/element-match.js`).
>   진입점(`bun run dev`/`build`)이 항상 새로 만든다 — 커밋해 두면 client 파일을 더할 때마다
>   diff가 지저분해지고, 낡은 채로 굳을 위험이 생긴다.
> - **빌드/릴리스**: `scripts/build.js [--all]` → `dist/Lyra-<ver>-<mac-apple-silicon|mac-intel|windows>/`
>   (64·70·117MB). `scripts/release.js` → zip + **checksums.txt**.
>   - zip은 **실행 권한을 직접 기록**해야 한다(`attrs: mode << 16`, `os: 3`). 안 하면 압축을 푼
>     사용자에게 `rw-r--r--`로 떨어져 더블클릭이 안 된다(실측).
>   - 배포 파일명은 **ASCII만** — 한글 파일명은 zip에서 깨져 `unzip`이 거부한다(실측).
> - **자동 업데이트**(`core/tools/update.tools.js`): `check_update` / `apply_update` / `get_version`.
>   GitHub Releases에서 내 플랫폼 zip을 받아 교체한다. ⚙예배 메뉴 맨 아래에 버전 + 설치 버튼.
>   - **교체는 OS별로 다르다**(`swapBinary`). POSIX는 기존 파일 **위로 rename이 원자적**이고
>     실행 중인 프로세스도 멀쩡하다(실측) → **한 번에 끝나 중간 상태가 없다**.
>     Windows만 실행 중 파일 위로 못 옮기므로 `.old`로 비켜 두는 2단계를 쓰고, 두 번째 rename이
>     실패하면 되돌린다(실측: 모의 실패 시 원래 실행파일 복구됨). `.old`는 다음 실행 때 삭제.
>     초안은 POSIX에서도 2단계를 밟아, 그 사이에 죽으면 **실행파일이 아예 사라지는** 구간이 있었다.
>   - 실측 경고: **macOS에서 기존 파일에 "써 넣으면" 안 된다.** 쓰기 자체는 그냥 되지만
>     (4바이트로 잘리는 것도 확인), 그렇게 바꾼 바이너리는 **코드 서명이 깨져 커널이 SIGKILL**
>     한다(실측: 종료코드 137, 로그 한 줄 없이 죽는다). rename은 새 inode라 멀쩡하다 —
>     즉 rename은 "더 안전한 방법"이 아니라 macOS에서 **유일하게 되는 방법**이다.
>   - **전 구간 실측 완료**(가짜 릴리스 서버 + 실제 zip): 0.1.0 실행 → 0.2.0 감지 →
>     `apply_update` 1.1초 → 실행 중 서버 정상 → 재시작하니 0.2.0 · 폰트 14종 · `data/` 보존.
>     1바이트 변조한 zip은 "체크섬이 맞지 않습니다"로 거부하고 실행파일·찌꺼기 모두 무사.
>     테스트 이음새는 `LYRA_UPDATE_API`(LYRA_REPO와 같은 성격 — 사용자 문서에 넣지 말 것).
>   - **checksums.txt가 없으면 설치를 거부**한다. 받은 것을 그대로 실행하는 경로라 여기서 타협하면 안 된다.
>   - 버전 비교는 **숫자로**(`isNewer`) — 문자열 비교면 1.2.10 < 1.2.9 가 된다. 10건 단위 검증.
>   - 릴리스 조회는 **6시간 캐시**(`force`로 무시). GitHub 비인증 API는 IP당 시간당 60회라,
>     편집기를 새로고침할 때마다 부르면 한도에 걸려 **조용히** 실패한다(원인 찾기 어려운 증상).
>     설치 직전에는 캐시를 믿지 않고 다시 조회한다.
>   - fetch에 타임아웃(조회 8초·내려받기 10분)과 크기 상한(400MB)을 둔다 — 불안정한 와이파이에서
>     무한정 매달리지 않게. 개발 모드에서는 확인·설치 모두 하지 않는다.
>   - `LYRA_REPO`는 개발용 — 업데이트 출처를 바꾸는 값이라 **사용자 문서에 넣지 말 것**.
> - **v0.1.1 — Windows 실기에서 잡힌 치명 버그**: `COMPILED` 판정을 `import.meta.url.includes("/$bunfs/")`
>   로 했는데 **Windows의 내장 FS 경로는 `B:/~BUN/root/…`** 라 배포판을 "개발 모드"로 오인했다.
>   그 결과 DATA_DIR이 읽기 전용 가상 드라이브 `B:\data` 를 가리켜 `EPERM: mkdir '\'` 로
>   **시작조차 못 했고**, 브라우저 자동 열기와 자동 업데이트도 함께 꺼졌다(하나의 오판이 셋을 무너뜨림).
>   → 판정을 **실행파일 이름**으로 바꿨다(`basename(process.execPath)`가 `bun`/`bun.exe`가 아니면 배포판).
>   플랫폼 경로 형식에 의존하지 않는다. 경로 검사는 보조로 남기되 두 형식을 모두 본다.
>   6가지 조합(개발 mac/win/bun-debug · 배포 mac/win실측/이름변경) 검증.
>   2차 방어선으로 **쓰기 검사를 모드와 무관하게 항상** 수행 — 판정이 틀려도 죽는 대신 사용자 폴더로 물러난다.
>   교훈: 크로스 플랫폼 산출물은 **한 OS에서만 확인하고 넘어가면 안 된다**. 이 버그는 맥에서 100% 정상이었다.
> - **v0.1.2 — macOS "손상되었기 때문에 열 수 없습니다"**(실기 보고): 받은 사람이 바이러스로 오해하고
>   지우게 되는, 배포에서 가장 치명적인 첫인상이었다.
>   원인은 손상이 아니라 **깨진 서명**이다 — `bun build --compile`이 자산을 Mach-O 뒤에 덧붙이면서
>   링커의 ad-hoc 서명을 무효화한다(`codesign --verify` → "code or signature have been modified").
>   **내 맥에서는 멀쩡히 실행된다** — 격리 속성(`com.apple.quarantine`)이 없어 Gatekeeper가
>   전체 검증을 안 하기 때문. 인터넷에서 받아야만 드러난다.
>   → `scripts/build.js`가 빌드 직후 **반드시 재서명**하고 `codesign --verify --strict`로 확인한다.
>   `LYRA_SIGN_IDENTITY`가 있으면 Developer ID(+`--options runtime`+타임스탬프), 없으면 ad-hoc.
>   맥이 아닌 곳에서 darwin 타깃을 빌드하면 서명을 못 하므로 경고를 찍는다.
>   실측(격리 속성을 붙여 재현): 서명 전 `invalid signature …` → **"손상됨"**(우회 불가),
>   서명 후 `rejected` → **"확인되지 않은 개발자"**(우클릭→열기로 통과). 사용자 경험이 갈리는 지점.
> - **v0.1.3 — 안내 문구 정정**: "우클릭 → 열기"는 **macOS 15(Sequoia)부터 통하지 않는다**.
>   공증 전 앱은 `시스템 설정 → 개인정보 보호 및 보안 → [그래도 열기]` 또는
>   `xattr -dr com.apple.quarantine .` 로만 통과된다. 첫 실행을 막는 안내가 틀리면
>   사용자는 거기서 포기한다 — 배포판 README·저장소 README 양쪽 수정.
> - **v0.1.4 — 포트 충돌로 즉사하던 문제**(실기 보고): 더블클릭하면 터미널 창이 번쩍 닫히고
>   끝이라 사용자는 "열었는데 아무 일도 안 일어난다"로만 받아들인다. 원인은 `EADDRINUSE` —
>   4321을 쓰는 다른 프로그램이 있거나 Lyra를 두 번 열면 `Bun.serve`가 던지고 프로세스가 죽는다.
>   (Finder 더블클릭은 `… ; exit;` 로 돌아서 죽는 순간 창이 사라진다 → 오류를 읽을 수 없다.)
>   → `serveOnFreePort()`가 **다음 번호로 비켜간다**(최대 20개). 시작 로그·브라우저 자동 열기가
>   모두 실제 포트를 따라가므로 번호가 바뀌어도 지장 없다(실측: 4321 점유 시 4322, 자동 열기도 4324 추종).
>   → `dieVisibly()`가 치명적 오류에 **Enter 를 받을 때까지 창을 유지**한다(TTY일 때만).
>   교훈: 개발 중 띄워 둔 서버가 사용자 환경에선 "원인 모를 실행 실패"로 나타난다.
> - **v0.1.5 — 배포판에서 주보 PDF 성구 추출이 죽던 문제**: `DOMMatrix is not defined`.
>   둘 다 **번들러가 정적으로 볼 수 있는가**의 문제라 소스 실행에선 멀쩡했다.
>   ① pdf.js는 Node에서 `@napi-rs/canvas`로 DOMMatrix를 폴리필하는데 그건 네이티브
>      바인딩(.node)이라 바이너리에 안 들어간다 → 모듈 최상위 `new DOMMatrix()`에서 import 자체가 실패.
>      텍스트·오퍼레이터만 읽고 캔버스 렌더는 안 하므로 **껍데기 DOMMatrix/Path2D**로 충분하다.
>   ② 워커는 `import(this.workerSrc)` 처럼 **변수**를 넘겨서 번들에 안 담긴다
>      → `globalThis.pdfjsWorker`에 **문자열 리터럴 동적 import**로 미리 넣어 그 경로를 건너뛴다.
>   ③ import 시점의 `@napi-rs/canvas` 경고("npm has a bug … try `npm i` again")가 사용자 콘솔에
>      그대로 떴다 — 배포판 사용자는 할 수 있는 일이 없다 → 아는 두 줄만 가린다.
>   ④ 모듈 누락 안내도 `COMPILED`로 갈랐다(배포판에서 "bun install 하세요"는 무의미).
>   실측: 빨강 성구 PDF로 수정 전 배포판 `DOMMatrix is not defined` → 수정 후 **2개 정확히 추출**,
>   개발 모드도 2개 유지. 바이너리 64→67MB(워커 포함).
> - **v0.1.6 — 업데이트 알림이 안 보이던 문제 + 폴더 이름 혼란**(실기 보고)
>   ① "업데이트가 있다고 알려주지 않는다" — 버튼은 정상 생성되고 있었다. 문제는 **위치**:
>      ⚙예배 메뉴는 전체 770px인데 보이는 건 389px뿐이고 버튼은 **732px 지점**에 있었다.
>      끝까지 스크롤해야 나오니 아무도 발견하지 못한다(실측). → **상단바로 올렸다**.
>      새 버전이 있을 때만 초록 `⬆ 새 버전 0.1.x` 로 나타난다(평소엔 hidden이라 자리도 안 먹음).
>   ② 배포 폴더 이름에서 **버전을 뺐다**(`Lyra-mac-apple-silicon`). 업데이트는 실행파일만
>      교체하므로(data/를 지키려면 폴더를 그대로 둬야 한다) 이름에 버전이 박혀 있으면
>      "0.1.4 폴더인데 0.1.6이 돌아가는" 상태가 되어 업데이트가 안 된 줄 안다.
>      **zip 파일명에는 버전을 남긴다**(릴리스 자산 구분 + 자동 업데이트가 이름으로 찾는다).
> - **v0.1.7 — 절 번호 색을 따로 지정**(`verse_no_color`, 성경 요소): 여러 절을 한 장에 보여줄 때
>   절 경계를 눈으로 잡기 위한 것. 문제는 **요소 전체 색(`color`)이 절 번호까지 덮어쓰는 것**이었다 —
>   실사용 덱이 본문 `#e2e2e2`라 번호도 같은 색이 되어 있으나 마나였다(실측 확인).
>   → `applyWholeColor` **다음에** 번호 색을 칠한다(순서가 핵심). 지정 안 하면 기존 동작 그대로.
>   참고: 한 장에 한 절만 있으면 `show_numbers:"auto"`가 번호를 아예 숨기므로 색을 줘도 안 보인다.
> - **v0.1.8 — PPT 가져오기에서 한글이 통째로 사라지던 문제**(실기 보고): 악보·도형은 나오는데
>   **가사 글자만 빈칸·검은 네모**로 변환돼 원인을 짐작하기 어려웠다.
>   원인: 한국 교회 PPT는 거의 다 **맑은 고딕**(Windows 전용)을 쓰는데 맥·리눅스엔 없고,
>   fontconfig이 이름만 보고 `Malgun Gothic` → **Verdana**(한글 글리프 없음)로 떨어뜨린다.
>   (확진: 변환된 PDF의 임베드 글꼴이 `LiberationSans` + **WinAnsi**(라틴 전용) 하나뿐.
>    `fc-match "Malgun Gothic"` → `Verdana`. 반면 `fc-list :lang=ko`는 58개를 보고 있다 —
>    글꼴이 없는 게 아니라 **이름 매칭이 라틴 글꼴로 떨어지는** 것이 문제다.)
>   → `koreanFontconfig()`가 fontconfig 설정을 만들어 `FONTCONFIG_FILE`로 넘긴다.
>   맑은고딕·굴림·돋움·바탕·궁서 등 **Windows 한글 글꼴 이름을 이 컴퓨터의 한글 글꼴로 치환**한다
>   (mac: Apple SD Gothic Neo → AppleGothic, linux: Noto CJK → Nanum. 파일 존재로 확인).
>   ⚠️ 설정 파일에 **시스템 fonts.conf를 반드시 include**해야 한다 — 빼면 글꼴 경로가 통째로
>   비어 오히려 더 나빠진다(첫 시도가 그래서 실패했다). Windows에서는 원래 글꼴이 있으므로 건드리지 않는다.
>   실측: 수정 전 8장 전부 가사 소실 → 수정 후 8장 전부 정상, PDF 임포트 경로 회귀 없음.
> - **v0.1.9 — 원본 콘텐츠가 등록됐는지 볼 방법이 없던 문제**(실기 보고: "윈도우에서 찬송가만 안 읽힌다")
>   ① **인코딩**: 원본 JSON을 `utf8`로만 읽어서, 윈도우에서 UTF-8 **BOM**이나 **UTF-16**으로 저장된
>      파일은 `JSON.parse`에서 죽었다(메모장의 "유니코드", PowerShell `>` 리디렉션의 기본값).
>      파일을 열어 봐도 멀쩡해 보여 원인을 짐작할 수 없다. → `readJson()`이 BOM·UTF-16을 보고 읽는다
>      (실측: UTF-8 BOM · UTF-16 LE(BOM 유/무) · UTF-16 BE 모두 정상 파싱).
>   ② **침묵**: `autoSeed`가 **성공만** 콘솔에 찍었다 — 파일이 없을 때와 읽다 실패했을 때가 똑같이
>      "아무 말 없음"이었고, 그마저 검은 창이라 아무도 읽지 않는다. → 항목마다 결과를 찍고
>      실패 이유를 기억해 둔다.
>   ③ **되돌릴 방법**: 자동 등록은 **켤 때 한 번뿐**이라 그때 파일이 없었으면 영영 등록되지 않는데
>      사용자는 그걸 알 수 없었다. → 도구 `content_status` / `register_content(files?, force?)` +
>      ⚙예배 ▾ 관리의 **🩺 상태 점검** 창(콘텐츠 상태 + [지금 등록] + 외부 프로그램).
>      `check_environment`에도 콘텐츠를 넣었다 — "이것만 안 된다"의 원인이 외부 프로그램인지
>      원본 파일인지 한 화면에서 갈라야 한다.
>   상태는 다섯으로 가른다: `ok` / `no-file`(원본 없음) / `pending`(원본은 있는데 미등록) /
>   `failed`(이유 포함) / `no-table`. **표가 없는 것(null)과 비어 있는 것(0)을 구분**한다 —
>   둘 다 "안 나온다"로 보이지만 고칠 곳이 전혀 다르다.
>   도구 분류(v4.22): `content_status` = access **read** + local(원본 폴더를 본다 — 검토자도 볼 수 있다),
>   `register_content` = access **admin** + local(force면 콘텐츠 표를 통째로 다시 채우는 관리 작업 — 편집자·자동화 불가).
>   `check_environment` 제목은 "설치 상태 점검(외부 도구·콘텐츠)". 시험 `tests/content.test.js`(합성 원본).
>   실측: 성경만 멀쩡하고 hymns.json이 깨진 상태로 띄우면 시작 로그가
>   `⚠️ 찬송가 등록 실패 (hymns.json): JSON Parse error …`, 점검 창이 ✅성경/❌찬송가/⚠️교독문으로
>   갈라 보여주고, 올바른 파일을 넣고 [지금 등록]을 누르면 **다시 켜지 않고** 645곡·137편 등록 +
>   `get_hymn(1)` 정상.
> - 미확인: **공증(notarization) 미적용** — 인증서를 이 맥에 설치하면 `LYRA_SIGN_IDENTITY` +
>   `notarytool`로 붙일 수 있다. Windows 업데이트 교체(잠긴 exe의 rename)도 여전히 실기 확인 필요.

> ⚠️ **v4.19 (여러 슬라이드의 같은 요소를 한 번에 수정)** — 구현 기준(현행)
> - 왜: 44장에 깔린 띠 도형 색, 25장의 제목 위치, 19장의 캡션 문구를 장마다 고치고 있었다.
>   `copy_slide_style`은 **서식 12개 필드(STYLE_FIELDS)** 만 다뤄서 도형 `fill`·이미지 `url`·
>   글자 내용은 아예 못 바꿨고, "한 장 꾸미고 → 퍼뜨리기" 2단계라 즉석 수정에 안 맞았다.
> - **짝짓기 규칙은 `core/lib/element-match.js` 하나뿐**(`matchKeys`/`keyLabel`). 서버 도구와
>   편집기가 **같은 파일**을 쓴다 — 서버가 `/shared/element-match.js`로 그대로 내려준다
>   (`server/index.js`의 특례 1줄). 복사해 두면 서식 복사와 일괄 수정이 서로 다른 요소를
>   건드리는, 추적이 매우 어려운 버그가 된다.
> - **도구 4개**(`core/tools/slide.tools.js`):
>   `list_element_keys(service_id|slide_ids)` → 키·라벨·장수·표본 (CLI/MCP가 뭘 고칠지 알아내는 입구)
>   `update_elements(slide_ids|service_id, key, patch)` → **patch에 준 필드만** 덮어쓴다(값 null=필드 삭제)
>   `remove_elements(...)` · `add_element_to_slides(..., element, skip_existing?)`
>   짝 없는 슬라이드는 안 건드리고 `changed/matched/skipped`를 항상 돌려준다.
> - **편집기 UI**: 요소를 고르면 우측 패널 맨 위에 **🔗 `<요소> · N장에 있음`**.
>   이동·크기·색·글꼴·줄간격·투명도 변경이 그 장들에 함께 간다
>   (`commitEls(fields)`가 바뀐 필드 이름을 받아 `update_elements`로 전파 — 요소를 통째로
>   복사하지 않는다). 범위는 `이 예배 전체 / 선택한 장만`.
> - **여러 장을 골라 뒀으면 기본으로 켜진다**(`batchOn()`). 처음엔 체크박스를 매번 켜야 했는데,
>   **배경(`set_slide_background`)은 이미 멀티셀렉만으로 전체 적용**되므로 요소만 토글을
>   요구하는 건 일관성이 없다 — 사용자는 "골라 놨으니 당연히 이 장들에 적용되겠지"로 읽는다
>   (실제로 그렇게 기대해서 "안 된다"는 보고가 왔다). 한 장만 선택했을 때는 **꺼짐** —
>   그 상태의 범위는 "예배 전체"라 켜져 있으면 한 장을 만졌는데 44장이 조용히 바뀐다.
>   사용자가 직접 끈 값은 `onFor`(선택 서명)로 그 선택 동안만 유지한다.
> - **안전장치 3가지 (전부 실측으로 걸러낸 것)**:
>   ① **글자(text)는 자동 전파에서 뺀다** — 가사 상자를 옮기려고 켜 둔 채 가사를 고치면
>      12장이 전부 같은 가사가 된다. 글자는 `글자도 똑같이` 버튼 + 확인창으로만.
>   ② **범위 기본값은 선택을 따른다**(`batchScope()`): 여러 장을 골라 뒀으면 `선택한 장만`,
>      아니면 `이 예배 전체`. 여러 장 고르는 행위 자체가 "이 장들에 하겠다"는 뜻이다.
>      드롭다운으로 직접 고른 값은 **그 선택 상태에서만** 유지한다(`scopeFor` = 선택 서명) —
>      선택이 바뀌면 기본으로 되돌아간다. 안 그러면 예전 선택에 맞춘 범위가 눌러앉아 엉뚱한 장을 건드린다.
>      범위 자체는 **엄격히** 지킨다 — "선택한 장만"인데 선택이 1장이면 대상 0장(아무 일도 안 일어남).
>      예전 초안은 이때 조용히 "예배 전체"로 되돌아가 **의도와 정반대로 번졌다**.
>      패널 표시 여부는 **예배 전체 기준**으로 판단한다(범위 기준이면 패널이 사라져 이유를 알 수 없다).
>   ③ `add_element_to_slides`의 "이미 있으면 건너뛰기"는 `matchKeys`로 판정하면 **안 된다** —
>      이미지가 있는 장에 이미지를 더하면 `type:image:2`가 되어 기존 `type:image:1`과 안 겹쳐
>      **항상 통과**한다(두 번 돌리면 로고가 겹친다). bind 이름 → 종류+url → 종류+글자로 본다.
>      실측: 1회차 84장 추가·2장 건너뜀 → 2회차 **0장**(멱등).
> - 확인창 숫자는 **키가 실제로 있는 장수**여야 한다(대상 id 수를 쓰면 "85장을 바꿉니다"라 하고
>   실제로는 24장만 바뀐다 — 실측으로 걸림).

> ⚠️ **v4.18 (휴대폰 "순서" 탭에서 두 번 탭이 안 먹던 문제)** — 구현 기준(현행)
> - 증상: 휴대폰 순서 탭에서 슬라이드를 두 번 탭해도 발표로 안 넘어갔다(데스크톱 더블클릭은 정상).
> - 원인: `wireDoubleTap`이 `lastAt`을 **노드 클로저**에 뒀다. 그런데 첫 탭 → `onRowClick` →
>   **`render()`가 목록을 통째로 다시 그린다** → 두 번째 탭은 방금 만들어진 **새 요소**에 떨어지고
>   그 요소의 `lastAt`은 0이다. 즉 **영원히 "첫 탭"** 이었다.
>   (실측: 첫 탭 후 `before === after` false · `before.isConnected` false)
>   데스크톱이 멀쩡했던 건 `dblclick`이 브라우저 기본 이벤트라 **요소 정체성이 아니라 위치·시간**으로
>   판정하기 때문. 그래서 "데스크톱에서 되니까 됐겠지"가 통하지 않는다.
> - 수정: 상태를 **모듈 스코프 `lastTap = {key, at}`** 으로 빼고 `key = 슬라이드 id`를 쓴다
>   → 다시 그려도 같은 슬라이드면 같은 키. 리스트·타일 **양쪽 다** 같은 구조였으므로 함께 고쳤다.
> - 검증(탭 이벤트 합성): 같은 행 빠른 두 탭 → 발표 ✓ / 600ms 간격 → 무시 ✓ /
>   다른 행 한 번씩 → 무시 ✓ / 버튼(◉) 뒤 행 탭 → 무시 ✓.

> ⚠️ **v4.17 (아이패드: 메뉴가 안 닫힘 · 순서 목록 글자 잘림)** — 구현 기준(현행)
> - **메뉴에 갇히는 문제**: 바깥을 눌러 메뉴를 닫는 건 `document`의 **click**에 걸려 있었다.
>   **iOS 사파리는 버튼·링크가 아닌 요소를 탭했을 때 document까지 click을 올려보내지 않는다** →
>   아이패드에선 캔버스를 눌러도 ⚙예배 메뉴가 안 닫히고, 키보드가 없어 Esc도 못 쓴다(= 갇힘).
>   → `pointerdown`으로도 같은 핸들러를 건다(`closeMenusOnOutside`). 메뉴 버튼 자신은
>   `panel.parentElement`(.menu) 안이라 여기 안 걸려 **토글이 그대로** 동작한다.
>   모달 8개의 배경 클릭 닫기도 `mousedown` → `pointerdown`으로 통일.
>   **속성 서랍**(≤1200px)은 배경막이 없어 바깥을 눌러도 안 닫혔다 → 같은 방식으로 닫는다.
>   단 휴대폰 탭 모드(`body[data-pane]`)에서는 제외 — 탭 상태와 어긋난다.
> - **순서 목록이 잘리던 문제**(≤1200px): 제목이 **29px**만 받아 전부 "…"였다(실측 필요 160~184px).
>   ① 칼럼 240→**272px**, 썸네일 84→**52px**(한 줄의 36%를 먹던 진짜 원인), num·gap 축소.
>   ② **버튼 4개를 2×2로 접는다** — 아이패드엔 `body.touch`로 ▲▼가 추가돼 `▲ ▼ ◉ ✕`가
>      한 줄에 늘어서고, 이때 제목은 **21px**까지 줄어든다(데스크톱엔 ▲▼가 없어 이 상태가 안 보인다).
>      `.row-acts` 래퍼 + `grid-auto-flow: column` / `grid-template-rows: repeat(2,auto)`,
>      `.movers`는 `display: contents`로 껍데기를 없애 ▲▼가 그대로 칸에 들어간다. 배치는
>      `▲ ◉ / ▼ ✕` — ▲ 위·▼ 아래라 방향 은유가 맞아 잘못 눌러 순서가 틀어질 여지가 적다.
>   ③ 제목 **두 줄까지**(`-webkit-line-clamp: 2`).
>   결과 제목 21→**98px**, 행 높이 51~69px. **52px가 실측 분기점**(60px→2개 잘림 / 56→1 / 52→0 /
>   48은 더 줄여도 이득 없음). 78장 중 4장만 남는데 전부 26~30자 광고 문장이라 두 줄로도 식별은 된다.
> - **`.del`(✕) 표시 판정은 `body.touch` 하나로 통일**: 터치엔 hover가 없어 ✕가 영영 안 보이면서
>   자리만 차지했다. `@media (hover:none)`만 쓰면 2×2 배치(`body.touch`)와 신호가 달라져
>   **터치 가능한 노트북(마우스 사용)에서 "칸은 잡혔는데 ✕만 안 보이는"** 상태가 된다(실제로 재현됨).

> ⚠️ **v4.16 (리뷰용 PDF 내보내기)** — 구현 기준(현행)
> - 왜: 예배 **준비 중**인 자료를 2~3명에게 보여주고 의견을 받아야 한다. 리뷰어는 각자 집에서
>   **휴대폰**으로 본다. 실시간 공유(터널·Cloudflare Pages·코멘트 DB)까지 설계했으나
>   **PDF 한 파일만** 만드는 쪽으로 결정 — 카톡에 올리면 미리보기가 뜨고 탭하면 바로 넘겨본다.
>   추가 인프라 0, 맥북을 켜둘 필요 0, 앱 설치 0. 잃는 건 실시간성뿐이고 준비 단계엔 스냅샷이면 충분하다.
> - **크롬 `--print-to-pdf`가 이미 이미지 내보내기의 중간 산출물**이었다 → 쪼개지 않고 그대로 내보낸다.
>   그래서 이미지 경로와 달리 **poppler가 필요 없다**(크롬만). `renderPdf()`를 뽑아 두 경로가 공유.
> - `export_review_pdf(service_id, slide_ids?, include_hidden?, numbers?)` → `data/exports/<이름>.pdf`.
>   HTTP `POST /api/export/pdf`가 `Bun.file()`로 **스트리밍**(수십 MB를 브라우저 메모리에 안 들게 —
>   패키지 내보내기와 같은 이유). 편집기 ⚙예배▾ "📄 PDF로 내보내기", 여러 장 선택 시 그 장만.
> - **장 번호(`numbers`, 기본 켬)**: 코멘트 기능이 없으므로 리뷰어가 "12번 오타"처럼 지목할 **유일한 수단**.
>   `/export/?numbers=1`일 때만 `.page-no`(오른쪽 아래 반투명 알약)가 붙는다 — 이미지 내보내기엔 안 붙는다.
>   인쇄 시 알약 배경이 빠지지 않게 `print-color-adjust: exact`(빠지면 밝은 배경에서 번호가 안 보인다).
> - 배경 영상은 기존 `withPosterBackgrounds`가 대표 프레임으로 바꿔주므로 **그대로 해결**된다(검게 안 나옴).
> - **숨긴 장(⊘) 처리** — 이미지 내보내기도 함께 바뀜:
>   ① ⚙예배▾ 에 **"숨긴 장도 내보내기"** 체크박스(`export-hidden`) → 전장 내보낼 때 `include_hidden`으로 전달.
>   ② **장을 직접 골랐으면 고른 그대로 나간다**(숨김이라도). 예전엔 hidden 필터가 ids 필터보다 **먼저** 걸려서
>      숨긴 장을 ⌘클릭해 내보내면 **조용히 빠졌다**(2장 고르면 0장). `pickSlides()`와 `client/export/export.js`가
>      **같은 순서**여야 한다 — 다르면 쪽수가 어긋나 `warning`이 뜬다.
>   실측(Base 79장 중 숨김 9): 기본 70 · `include_hidden` 79 · 숨긴 장 2개 직접 선택 2(예전 0).
> - 실측: 118장 → **11.5MB · 25초**. 카톡 파일 전송(300MB)·메일 첨부 모두 여유.
> - **풀다운 정리(같이 수행)** — 내보내기가 3종이 되면서 ⚙예배 메뉴가 23행/726px로 불어났다.
>   ① **📤 내보내기 모달**(`#export-modal`)로 3종 통합 → 메뉴는 `📤 내보내기…` 1줄.
>      모달 = **대상**(전체 N장 / 선택한 N장 / ☐숨긴 장 포함, 없으면 자동 숨김·비활성) + **형식 카드 3장**.
>      `exportTarget()`이 라디오를 읽어 세 함수(`exportPdf`/`exportImages`/`exportService`)가 공유한다.
>      예전엔 "여러 장 골라두면 자동으로 그 장만"이라 **눌러보기 전엔 무엇이 나올지 몰랐다** → 명시적 선택으로.
>   ② 메뉴 섹션에 라벨을 전부 달았다: ⚙예배 = `모양`/`이 예배`/`파일`/`관리`,
>      ＋추가 = `기본 종류`/`내 디자인`/`찾아서 추가`(`renderAddMenu`가 kind 바뀔 때 라벨 삽입).
>      `.menu-label:not(:first-child)`가 **구분선을 겸한다** — 라벨과 `menu-sep`을 둘 다 쓰면
>      여백만 벌어지고 경계는 오히려 흐려진다.

> ⚠️ **v4.15 (배경 영상 시작 깜박임 제거)** — 구현 기준(현행)
> - 증상: 배경 영상이 처음 나오는 슬라이드에서 영상이 늦게 시작해 검은 순간이 스쳤다.
> - 원인: `makeStageDecoded`가 **이미지만** 기다렸다(`img.decode`). 영상은 새 스테이지를 화면에
>   붙인 **뒤에야** 로드를 시작해서 그 사이가 비었다.
> - 해결 두 겹:
>   ① **첫 프레임을 미리 기다린다** — `waitVideoReady(root, 400)`를 화면 교체 전에 부른다.
>      실측: 영상 요소가 붙는 시점에 이미 readyState≥2 → 깜박임이 아예 안 생긴다(107ms).
>      400ms를 넘기면 그냥 진행한다(예배 중엔 늦게 넘어가는 게 깜박임보다 나쁘다).
>   ② **페이드인(안전망)** — `fadeInVideo()`가 `.bg-fade`(opacity 0)로 시작해 `loadeddata`에
>      해제, CSS `transition: opacity 260ms`. 큰 파일이라 ①로 못 덮을 때를 위한 것.
>      깨진/아주 느린 파일은 1.2초 뒤 강제 표시(배경이 영영 검게 남지 않게).
>   - CSS 기본값은 `opacity: 1`이고 **JS가 `.bg-fade`를 붙였을 때만** 감춘다 — 핸드셰이크를
>     안 타는 경로(내보내기 폴백 등)에서 영상이 안 보이는 사고를 막기 위해.
>   - 이미지 내보내기는 굽기 전에 `.bg-fade`를 강제 해제한다(ffmpeg 없어 `<video>`로 폴백될 때 대비).
> - 같은 영상이 이어지는 슬라이드는 배경 레이어를 hoist해 살려두므로 **페이드가 다시 일어나지 않는다**
>   (v4.10). 영상이 처음 등장할 때만 부드럽게 시작한다.

> ⚠️ **v4.14 (성경 자동 분할 용량 보정)** — 구현 기준(현행)
> - 증상: 한 장에 충분히 들어갈 본문이 두 장으로 나뉘었다.
> - 원인: `bibleAutoCapacity`가 **한글 1글자 = 1em**으로 잡았다. 한글 문장은 어절마다 공백이 있고
>   공백은 훨씬 좁아 **평균 0.76em**이다. 게다가 절마다 이미 `+3`(절 번호·공백 몫)을 빼면서
>   별도 안전계수 0.92까지 곱해 **이중 차감**했다. → 실제 용량의 68%만 사용.
> - 보정 근거는 **추정이 아니라 실측**이다. `layer-renderer`로 실제 그려 넘치는 지점을 이분탐색:
>   한 장에 1절 123자 · 2절 120 · 3절 120 · 4절 112 (절이 늘수록 절 번호·줄 끝 여백으로 줄어든다).
>   → `KO_ADVANCE = 0.78`로 한 줄 글자 수를 구하고, 안전계수는 **없앤다**
>   (`perLine·lines`의 floor와 `+3/절`이 이미 여유를 만든다: 1절 117 / 2절 114 / 3절 111 / 4절 108 ≤ 실측).
> - `BIBLE_AUTO_MAX_VERSES` 4 → 6 (짧은 절이 5~6개일 때 길이는 남는데 절 수로 나뉘던 것 방지).
> - 효과(성경 400개 장 검증): 슬라이드 **5,930 → 4,222장(-28.8%)**, 99%의 장에서 감소.
>   예: 빌립보서 4:6-7(108자) 2장 → 1장.
> - 여전히 나뉘는 경우는 실제로 안 들어가는 것이다(절 하나가 60~70자면 두 절 합쳐 128자 > 120).
>   더 담으려면 템플릿의 글자 크기를 줄이거나 본문 박스를 키우면 용량이 자동 재계산된다.

> ⚠️ **v4.13 추가 (예배 공유 패키지 · 가사 관리 UI · 줄 간격 수정)** — 구현 기준(현행)
> - **`.lyra` 공유 패키지** (`core/tools/package.tools.js`): 예배 하나를 zip 파일로 주고받는다.
>   구조 = `service.json`(기존 worship-service/v2 그대로, `assets`는 비우고 `asset_refs`에 url·bytes·sha256)
>   + `assets/<uploads 저장명>`. **재압축 안 함(level 0)** — mp4/webp는 이미 압축돼 있다(이미지 내보내기와 같은 정책).
>   서버가 `data/exports/`에 굽고 `Bun.file()`로 **스트리밍** → 브라우저가 수백 MB를 메모리에 들지 않는다
>   (base64 JSON이 큰 예배에서 실패하던 원인. 실측 23.5MB → 17.6MB).
>   - **`include_assets: false` = "참조만"**: 첨부를 빼고 참조만 담는다. 매주 같은 배경 영상을 쓰면
>     받는 쪽에 파일이 이미 있으므로 **143KB(127배 절감)**. 파일명에 `_참조만`을 붙여 구분한다
>     (같은 이름이면 한쪽이 다른 쪽을 덮어써서 "첨부가 든 줄 알았는데 참조뿐"인 파일을 건네게 된다 — 실제로 겪음).
>   - **가져오기**: uploads에 같은 이름이 있으면 **재사용**(ULID라 이름이 같으면 같은 파일 → 중복 저장·url 재매핑 없음),
>     패키지에 있으면 꺼내 쓰고, 없으면 `missing`으로 알리되 **나머지는 정상 진행**.
>     `/api/import-service`가 zip 매직바이트(PK)로 갈라 **`.lyra`와 예전 `.json`을 모두** 받는다(하위호환).
>   - 도구: `export_service_package` · `import_service_package`. HTTP: `POST /api/export/package`.
>   - `export_service`/`import_service`(JSON)는 그대로 유지 — CLI·MCP에서 텍스트로 다루는 경로.
>   - 전체 데이터 이관은 여전히 `scripts/export-bundle.js`(DB+uploads 전부). 목적이 다르므로 셋 다 유지.
> - **찬양 가사 관리 UI** (`core/tools/song.tools.js`): 🎵 찬양 가사 모달에서 **편집·추가·삭제**.
>   `save_song(song_id?, title, lyrics)` · `delete_song` · `get_song_text`. 가사는 **"빈 줄 = 장 구분" 텍스트**로
>   주고받는다(복사 형식과 동일 → 보는 것과 저장되는 것이 같다).
>   **DB와 `data/source/songs.json`을 함께 갱신**한다 — DB만 고치면 `--songs` 재적재 때 편집이 사라진다.
>   모달에서 **템플릿을 골라 바로 추가**(＋ 이 디자인으로 추가)도 가능하고, 이때 **편집 중인 가사 그대로** 들어간다.
>   `apply_template`의 가사 분할이 **빈 줄을 장 구분으로** 인식한다(빈 줄이 없으면 예전처럼 lines_per_slide).
> - **줄 간격 버그 수정(원인 2개)**:
>   ① `.ce-line { margin: 0.12em 0 }` — `.el-content`가 flex라 **여백이 합쳐지지 않고** 위아래로 더해져
>      설정한 line-height보다 넓어졌다(실측 128px vs 112px). 인라인 편집을 거치면 한 블록이 되어 여백이
>      사라지므로 "고치면 원래대로 돌아오는" 증상이 났다. → `margin: 0`, 줄 간격은 line-height 하나로만.
>   ② 콘텐츠 요소의 `html`이 템플릿에 저장돼 있었다 — 렌더러가 `html`을 우선하므로 **새로 가져온 가사가 아니라
>      템플릿에 굳은 옛 글**이 그려졌다(빈 `<div>`까지 따라와 간격도 벌어졌다).
>      `stripForTemplate`이 `html`을 떼고, `buildSlidesFromTemplate`도 새 content를 넣을 때 `html`을 버린다.
> - **가사 줄표 제거**: `의-` `하-시` 같은 **음절 늘임표**(원본 PPT의 음 끄는 표시)를 전부 제거(실측 4,740줄).
>   단 **영문자 사이 하이픈**(Way-maker)은 단어의 일부라 남긴다(9줄).

> ⚠️ **v4.12 추가 (찬양 PPT 모음 → 가사 데이터)** — 구현 기준(현행)
> - 왜: 악보 PPT를 그만 쓰고 "가사만 + 배경 영상"으로 바꾸면서, 기존 찬양 PPT 모음의 **가사를 Lyra 안에서
>   검색·재사용**해야 했다. 대상 = `찬양/찬양ppt모음_WIDE` 474곡(.ppt 296 + .pptx 93 + .ppt 85).
> - **왜 OCR인가 (실측 근거)**: `.pptx` 93곡 중 가사 텍스트가 제대로 든 건 **11곡뿐**, 69곡은 가사가
>   **이미지로 박혀** 있다(예: "시선" = 슬라이드마다 PNG 2개, 추출 텍스트는 6자). `.ppt`는 텍스트가 있어도
>   **홀수 줄만 담긴 목차 텍스트박스**라 화면에 보이는 가사와 다르다. → 슬라이드를 렌더해 보이는 그대로
>   읽는 것만이 일관된 방법. `pptx` 임베드 텍스트만 믿으면 80%를 놓친다.
> - **파이프라인** `scripts/extract-song-lyrics.js`: LibreOffice(`--convert-to pdf`) → `pdftoppm`(PNG, 110dpi)
>   → **macOS Vision OCR**(`scripts/ocr-vision.swift` → `data/bin/ocr`, 필요 시 자동 빌드) → 장식 제거.
>   worker마다 LibreOffice 프로필을 분리해야 병렬이 막히지 않는다(`--jobs`, 기본 4).
>   곡당 ~7.5초 · 474곡 ≈ 13분(jobs 6).
> - **장식 제거는 결정적 규칙**(휴리스틱 파서 아님 → 설계 §15 위반 아님. 슬라이드·줄 나눔은 원본 그대로 가져온다):
>   ① 글자 높이 < 5% (작게 박힌 목차·출처) ② **여러 장에 반복되는 줄**(제목·목차·워터마크 — 가사는 장마다 다르다)
>   ③ 한 글자·기호 ④ 숫자/구분선만. 앞뒤의 빈 장(표지·간지)은 떼고 중간 빈 장은 원본 구성이라 남긴다.
>   OCR이 좌표(x·y·w·h)와 신뢰도를 함께 내보내는 이유가 이 필터다.
> - **데이터**: `data/source/songs.json`(gitignore됨 — 저작권 콘텐츠, bible/hymns와 같은 취급).
>   `lyra-songs/v1` = `{songs:[{title, source, ext, slides, pages:[[줄…],…], lines, chars, conf}], failed}`.
>   **사람이 직접 고쳐도 되는 원본** → 고친 뒤 `bun run core/db/seed/index.js --songs`로 재적재(성경·찬송 재적재 생략).
> - **DB**: `songs(id,title,source,pages,conf)` + `song_pages(song_id,page_no,text)` + `songs_fts(title,text)`.
>   `page_no` = **원본 PPT의 슬라이드 순서 그대로** → 가져오면 원래 넘김이 재현되고, 필요하면 다시 나눌 수도 있다.
>   적재 시 `cleanTitle`이 파일명 잡음을 정리한다(`PPT `, `16_9`, `_Wide`, `(WIDE)`, `(검)` …). 원본명은 `source`에 남는다.
> - **도구**: `search_song(query,limit)` · `get_song(song_id)` · `list_songs(limit,offset)` (`core/tools/search.tools.js`),
>   `add_song_slides(service_id, song_id, template_id?, keep_pages?, lines_per_slide?, position?, style?)`
>   (`core/tools/content.tools.js`). keep_pages=true(기본)면 **장마다 apply_template을 한 번씩** 불러 원본 구성을
>   그대로 만든다(이어붙이면 lines_per_slide 규칙이 원본 나눔을 뭉갠다). v4.11의 커스텀 가사 템플릿·style과 그대로 조합된다.
> - **편집기**: ＋추가 → **🎵 찬양 가사에서 찾기**(`#song-modal`) = 제목·가사 검색 + 디자인 템플릿 선택
>   (bind:lyrics를 가진 템플릿만 나열) + "원본 장 나눔 유지" 토글. `conf < 0.4`인 곡엔 **검토** 배지.
> - **NFC 정규화 필수(실측 함정)**: macOS 파일명은 한글을 **NFD(자모 분리)**로 준다. 그대로 넣으면
>   제목 **381/400곡이 NFD**로 저장돼 `LIKE '%내 안에 사는 이%'`가 **0건**이 된다 —
>   FTS(unicode61)는 우연히 동작해서 눈에 안 띈다. 그래서 ① 추출 스크립트가 title·source·OCR 줄을
>   NFC로 쓰고 ② `cleanTitle`·`import-songs`가 제목·가사를 다시 NFC로 맞추고
>   ③ **`export_service`가 내보내는 JSON 전체를 NFC로 정규화**한다(`toNfc`, `data_base64`는 제외)
>   → 공유 파일에 자모 분리가 새어 나가지 않는다. 라이브러리 색인의 NFC 정책과 같은 이유.
> - **후렴이 장식으로 걸러지던 버그(실측 수정)**: "여러 장에 반복되면 장식" 규칙만으로 지우면
>   **후렴이 날아간다**(15곡 손실 관측: 원본 10장 → 가사 2장 등). 화면 가사는 그 장에서 가장 큰 글자이므로
>   **반복 + 그 장 최대 높이의 70% 미만**일 때만 장식으로 본다(`bigRatio`). 수정 후 15곡 전부 복구,
>   가사줄 9,727 → 10,646(+919). Vision은 실행마다 인접 줄을 합치는 편차가 있어 장수 동일·줄 수만
>   1~7줄 차이 나는 곡이 3곡 생겼다(구조 손실은 아님).
> - **실적(현행 데이터)**: 473/474곡 · 4,213장 · 가사 10,646줄 · 13.4분(jobs 6) · `songs.json` 704KB.
>   실패 1곡 = `고단한 인생길…(예수, 늘 함께하시네)_WIDE_PPT.pptx` — 정상 pptx인데 LibreOffice가
>   이 파일의 PDF 쓰기에만 실패(Io/Write). 짧은 ASCII 이름으로 복사해도 동일 → 파일명 문제 아님.
> - **한계(정직하게)**: OCR 산출물이므로 오탈자가 남는다. 신뢰도(conf)는 Vision 기준이며 외곽선 장식 글꼴에서
>   0.5 근처로 낮게 나오지만 실제 정확도는 그보다 높다(자모 분리 0% 관측). 추출은 **macOS 전용**(Vision) —
>   윈도우에서는 만들어진 `songs.json`을 가져다 쓰면 된다.

> ⚠️ **v4.11 추가 (가사 템플릿 자유화 · 서식 복사기)** — 구현 기준(현행)
> - 문제였던 것: 찬양(가사)로 추가하면 **템플릿에 저장된 한 가지 디자인**만 나왔다. 곡마다 다르게 하려면
>   템플릿 자체를 바꿔야 했고(= 다음 주에도 그 디자인), 이미 추가한 10장을 고치려면 장마다 반복해야 했다.
>   더 결정적으로 **커스텀 템플릿은 가사를 생성하지 못했다** — `save_template`이 `params_schema='{}'`로
>   고정 저장하고 `apply_template`이 custom을 `buildSlidesFromTemplate` 없이 그대로 한 장 넣었기 때문.
>   (사용자의 "크로마키 가사"·"루마키 가사"가 정확히 이 상태였다: `bind:"lyrics"`는 살아 있고 입력칸만 없음)
> - **① `apply_template(…, style)`**: 이번에 추가하는 **본문 요소**의 서식만 덮어쓴다(템플릿 불변).
>   필드 = `STYLE_FIELDS` = font·size·color·align·valign·weight·line_height·x·y·w·h·opacity.
>   대상은 `styleTargets()` — 콘텐츠 요소의 본문(field 없음/all/text/body/lyrics)이나 `bind`이 lyrics·items인
>   텍스트. 없으면 bind된 텍스트 전부(타이틀 등). 제목·참조까지 같이 키우면 배치가 무너지므로 본문만.
>   편집기 = ＋추가 모달의 접이식 **"디자인 (이번에 추가하는 것만)"**(글꼴·크기·색·가로/세로정렬·굵기·줄간격,
>   비우면 템플릿 기본). 위치·크기는 캔버스에서 맞추고 아래 ③으로 퍼뜨리는 쪽이 낫다.
> - **② 커스텀 템플릿도 생성형이 된다**: `save_template`이 요소의 `bind`/콘텐츠 종류에서
>   **`params_schema`를 자동 도출**(`deriveParamsSchema`)하고 굳은 내용을 비운다(`stripForTemplate`이
>   bind된 텍스트를 자리표시자로). lyrics면 `lines_per_slide`까지. `apply_template`은 custom이라도
>   **params_schema에 입력칸이 있으면** 기본 종류와 같은 생성·분할 경로를 탄다.
>   → "내가 꾸민 가사 디자인"을 매주 가사만 넣어 재사용. `update_template`도 custom이면 스키마를 재도출.
>   **하위호환**: 입력칸이 빈 옛 커스텀 템플릿은 예전처럼 디자인 그대로 한 장 추가(동작 불변).
>   옛것을 바꾸고 싶으면 `upgrade_template_params(template_id)` — 디자인 유지, 굳은 내용만 삭제.
>   편집기 템플릿 목록이 해당 템플릿에 **"⚡ 입력칸 만들기"** 버튼과 상태 설명을 띄운다(사용자 확인 후 실행).
>   `list_templates`가 이제 **spec까지 반환**한다(추가 모달의 기본값·업그레이드 안내에 필요).
> - **③ 서식 복사기 `copy_slide_style(source_slide_id, target_slide_ids, include_background?, fields?)`**:
>   한 장을 캔버스에서 원하는 대로 꾸민 뒤 나머지 장에 **서식만** 입힌다(내용 불변).
>   요소 짝짓기 = `bind:<name>` → `content:<type>:<field>` → `type:<type>:<n번째>`. 짝 없는 요소는 안 건드린다
>   → 가사 슬라이드에서 실행해도 성경·찬송 슬라이드는 영향 없음(키가 안 겹친다).
>   UI는 **"복사 → 붙이기" 2단계**(우측 슬라이드 패널). 1단계로 하면 대상을 ⌘클릭하는 순간 현재 슬라이드가
>   바뀌어 **원본이 마지막에 클릭한 대상으로 슬쩍 바뀐다** — 그래서 원본을 `state.styleSource`에 고정하고
>   목록 행에 🎨 표시를 준다. 대상 미선택 상태로 누르면 "나머지 전체"(확인 후).
> - 버그 수정: 추가 모달의 가사 입력칸 라벨이 `lyrics`(원문 키)로 나왔다 → PARAM_LABELS에 추가.

> ⚠️ **v4.10 추가 (여러 슬라이드에 같은 배경 영상)** — 구현 기준(현행)
> - 배경 목적이 바뀌었다: **악보 PPT 대신 가사만 띄우고 뒤에 루프 영상·GIF를 깐다.** 그래서 한 배경이
>   여러 슬라이드에 걸린다. 데이터 모델은 그대로(배경은 슬라이드마다) — 대신 **적용**과 **재생 연속성**을 붙였다.
> - **적용(일괄)**: `set_slide_background` · `set_video_background`가 `slide_ids`(배열)를 받는다. 한 트랜잭션,
>   touch_service 1회. 편집기는 멀티셀렉(⌘/Shift 클릭) 상태에서 배경을 바꾸면 **선택 전체**에 적용
>   (`bgTargetIds()`), 버튼 라벨·안내문이 "N장에 배경 적용"으로 바뀐다.
> - **재생 연속성(핵심)**: 예전엔 슬라이드마다 스테이지를 새로 만들어 `<video>`가 재생성 → **넘길 때마다 루프가
>   0초로 되감기고 깜박였다**(실측: 4.18초 → 0.68초). 이제
>   ① `layer-renderer`가 `bgKey(bg)`로 배경 정체성을 비교해 **키가 같으면 배경을 다시 그리지 않는다**
>     (편집기에서 타이핑·선택할 때마다 영상이 리로드되던 것도 함께 해결),
>   ② 발표 화면은 영상/GIF 배경(`isLiveBackground`)일 때 그 `.layer-bg`를 **deck 바닥으로 hoist**해 살려두고
>     그 위에 투명 스테이지(`.on-live-bg`)만 갈아끼운다 → 같은 배경인 동안 `<video>` 1개가 계속 재생
>     (실측: 3.82 → 4.52 → 5.22 → 5.92초, 동일 element). 배경이 바뀌면 hoist를 풀고 평소 전환 효과를 태운다.
>   사운드 트랙(`tracks`)이 슬라이드 구간에 걸쳐 `<audio>`를 살려두는 것과 같은 발상.
> - **배경 라이브러리**: 자주 쓰는 배경을 이름 붙여 저장(`settings.backgrounds` JSON). 도구
>   `list_backgrounds` / `save_background(name, background)` / `remove_background(background_id)`.
>   편집기 우측 "슬라이드 > 🎬 배경 고르기" 모달(`#bg-modal`) = 저장한 배경 + **이 예배에서 쓰는 배경**(사용 장수까지)
>   + 영상·이미지 업로드. 카드를 누르면 선택한 슬라이드 전체에 적용.
> - **템플릿 경로도 그대로 동작**: 배경을 넣은 슬라이드를 `save_template`으로 저장하면 `apply_template`이 만드는
>   모든 가사 장에 같은 배경이 복제된다 → 매주 "가사 + 배경 영상" 한 번에 생성.
> - **루프가 아닌 영상을 루프로 굽기**: 끝 프레임 ≠ 첫 프레임이면 반복할 때마다 툭 튄다. 발표 중에
>   손보는 게 아니라 **미리 파일로 한 번 구워둔다**(런타임 비용 0). `make_loop_video(url, mode, seconds?)`
>   → `/uploads/<ulid>.mp4`. `probe_video(url)`로 길이·코덱 확인. `core/lib/ffmpeg.js`(findFfmpeg/probeVideo/makeLoopVideo).
>   - `crossfade`(기본): body(N~D-N) 뒤에 **[끝 N초 → 첫 N초] xfade**를 붙인다. 디졸브 끝 지점이 원본 N초
>     = body 시작과 같은 그림이라 되감겨도 이음새가 없다. 길이 = D-N. 겹침은 D/3로 상한.
>     실측(검정→흰색 램프 6초): 이음새 Y차 **253 → 3**.
>   - `pingpong`: 정방향+역방향(역방향 첫 프레임 1장 버려 멈칫 제거). 이음새 **완전 일치(0)**, 길이 ≈2배.
>     `reverse`가 전체를 메모리에 올리므로 **60초 초과는 거부**. 방향성 있는 영상은 되돌아가는 게 티 난다.
>   - 출력은 항상 **H.264/yuv420p/무음 + faststart** → 윈도우 방송실 PC 코덱 호환 문제(H.265 등)도 같이 해결
>     (실측: hevc 입력 → h264 출력). ffmpeg은 **선택 외부 도구**, 없으면 설치 안내로 graceful.
>     `check_environment`에 `ffmpeg` 항목 추가. 탐지 순서 PATH → `LYRA_FFMPEG` → `tools/` → 일반 설치 위치.
>   - UI: 배경 고르기 모달의 **영상 카드에 `🔁 루프로`** → 카드 안에서 디졸브/왕복 선택(설명은 title) →
>     busy 오버레이 → 완성되면 라이브러리에 `<이름> (디졸브|왕복)`으로 저장 + 선택한 슬라이드에 즉시 적용.
> - **내보내기에서의 배경 영상** (경로별로 다르다)
>   - **이미지 내보내기**: `<video>`를 그대로 두면 **첫 프레임**이 찍힌다 → 루프 배경은 검정에서
>     페이드인하는 경우가 많아 **배경이 새까맣게 나온다**(실측 확인). `--print-to-pdf`의
>     `--virtual-time-budget`은 미디어 디코드를 기다려주지 않아서 페이지에서 `currentTime`을
>     옮기는 방식은 **안 통한다**(실측). 그래서 **서버에서 ffmpeg으로 대표 프레임(기본=중간 지점)을
>     뽑아 `<img>`로 바꿔 그린다** — `get_video_poster(url, seconds?)` → `/render-cache/poster-<key>.jpg`
>     (캐시), `client/export/export.js`의 `withPosterBackgrounds`. 이미지 대기 경로(`waitPainted`)를
>     그대로 타므로 확실하다. `background.poster_time`(초)으로 지점 지정 가능.
>     같은 배경을 쓰는 여러 장은 poster 1개만 만든다. ffmpeg 없으면 원래대로 `<video>`(첫 프레임) — graceful.
>   - **JSON 내보내기**(`export_service`): 배경 영상도 **base64로 통째 포함**된다(중복 파일은 1번만).
>     base64는 1.33배 → 398MB 영상이면 **531MB JSON**(실측). 그래서 `asset_refs:[{url,bytes}]`를
>     `assets=false`일 때도 항상 반환하고, 편집기는 합계 **40MB 초과 시 물어본다**(함께 넣기 / JSON만).
>     `assets:false`면 배경 url만 남으므로 받는 쪽에 파일이 없으면 배경이 빈다.
>   - **데이터 번들**(`scripts/export-bundle.js`): uploads를 파일째 복사 → 영상 그대로 이관(대용량 이관 권장 경로).
> - 참고: 썸네일·타일은 여전히 영상 배경을 그라데이션 플레이스홀더로 대체한다(`thumbSlide`, `<video>` 남발 방지).

> ⚠️ **v4.9 추가 (이미지 내보내기)** — 구현 기준(현행)
> - JSON(`export_service`) 외에 **슬라이드를 이미지로** 내보낸다. `export_slide_images(service_id, slide_ids?, include_hidden?, format?)`
>   → `data/exports/<날짜_부_제목>/001.webp …` + 파일 목록. 편집기는 ⚙예배▾ "🖼 이미지로 내보내기"
>   (여러 장 선택 시 그 장만) → `POST /api/export/images`가 zip으로 내려준다.
> - **렌더는 헤드리스 크롬**이 전용 화면 `/export/?service_id=…[&ids=…][&index=N]`을 굽는다
>   (`client/export/*`). 편집·발표와 같은 `layer-renderer`를 쓰므로 보이는 그대로 나온다.
>   브라우저 JS로 굽는 방법(SVG foreignObject→canvas)은 **크롬이 캔버스를 오염시켜 불가**.
> - 경로 2개: ① 크롬 `--print-to-pdf` 1회 → `pdftoppm` **페이지 범위 병렬** 분할(145장 ≈ 63초),
>   ② poppler 없으면 장당 `--screenshot`(크롬만 필요, 장당 ~2.5초). cwebp 있으면 WebP, 없으면 PNG.
> - 크롬은 파일을 다 쓴 뒤에도 프로세스가 남는다 → stderr의 `"bytes written to file"`을 완료 신호로
>   쓰고 바로 kill(`runUntilFile`). 종료를 기다리면 145장에서 3분+ 멈춘다. 새 프로필은
>   백그라운드 네트워크를 끊어야(`--disable-background-networking` 등) `--virtual-time-budget`이 만료된다.
> - 도구 `check_environment`로 크롬·poppler·cwebp·필수 모듈 설치 상태를 한 번에 확인.

> ⚠️ **편집기 UI 구성 (v4.7)** — 문맥 인스펙터 + 통합 추가 (v4.3의 3탭 구성을 대체)
> - 상단바 = **4그룹**: `Lyra · 예배선택 │ 리스트/타일 │ ＋추가▾ · ⚙예배▾ │ ▶발표`.
>   **＋추가▾** = 슬라이드(템플릿 목록·`renderAddMenu`) + 📖성구 + 🖼파일(PPT/PDF/이미지) + 🔎라이브러리.
>   **⚙예배▾** = 테마·색·글꼴·전환 + 🎵사운드 트랙 + 🎨디자인 템플릿 + JSON 내보내기/가져오기 + 예배 생성·수정·복제·삭제 + 접속 주소.
>   메뉴 토글 `wireMenu`(바깥클릭/Esc 닫힘, 항목 클릭은 위임으로 닫힘).
> - 우측 패널 = **속성 전용(탭 없음)**: `슬라이드`(배경·숨기기, `<details data-gkey="slide-props">`) + `선택한 요소`
>   (내용/글자/효과 접이식 그룹). 요소를 고르면 탭 전환 없이 바로 속성이 뜬다.
> - **슬라이드 추가는 모달**(`#add-modal`): ＋추가에서 종류를 고르면 params 입력창이 뜨고(입력이 없는 종류는 즉시 추가),
>   `add-type`/`add-fields`/`add-after-btn`/`add-slide-btn`/`add-msg` id는 그대로 재사용. 템플릿 관리도 모달(`#tpl-modal`, `tpl-save`/`tpl-list`).
> - 캔버스 위 요소 툴바는 **아이콘 전용**(툴팁으로 설명). 기존 핸들러 id는 모두 불변.

> ⚠️ **v4.4 추가 (self-host 무료 웹폰트)** — 구현 기준(현행)
> - **오프라인 우선**: 구글폰트 CDN 링크가 아니라 폰트 파일을 로컬에 받아 `data/fonts/`에서 서빙(`/fonts/`).
>   예배 중 인터넷이 끊겨도 폰트 유지. 출처=fontsource(jsDelivr), 패밀리별 korean/latin 결합 woff2 1~2파일 +
>   직접 작성 `@font-face`(unicode-range). 빌드/추가: `bun run scripts/build-fonts.js`(FONTS 배열에 추가 후 재실행).
>   산출물 `data/fonts/{files/*.woff2, fonts.css, fonts.json}`. 기본 14종(한글 노토산스/나눔명조/송명/블랙한산스/도현/주아/
>   개구/나눔펜/고운돋움 + 영어 Montserrat/Roboto/Playfair/Bebas/Dancing).
> - **도구**: `list_fonts()` → 매니페스트(`core/tools/font.tools.js`). Tool-First 일관.
> - **적용**: 요소(text/bible/hymn/reading)에 `font`=family 문자열 → 렌더러가 `fontFamily` 지정(`layer-renderer.js`).
>   서비스 기본 글꼴 = `theme_overrides.font`(`mergeTheme`가 `--font-family`에 병합). 요소 font가 없으면 기본 글꼴 상속.
> - **UI**: 디자인 탭 "선택한 요소"에 **글꼴 select**(text·콘텐츠 요소), ⚙설정에 **기본 글꼴 select**(id `font-select`).
>   둘 다 `list_fonts`로 채움. editor+presenter가 `/fonts/fonts.css` 로드.

> ⚠️ **v4 변경 (요소 중심 모델)** — 구현 기준(현행, 가장 권위 있음)
> - **슬라이드 = `{ background, elements:[] }`.** 타입 슬라이드(template_type)·typed data·overlays 레이어를 제거.
>   `slides(id, service_id, position, background, elements, transition)`.
> - **요소(element)**: text / shape(rect·ellipse·line) / image + **콘텐츠 요소** bible / hymn / reading.
>   콘텐츠 요소 = `{ params(가져올 대상), content(가져온 스냅샷), x,y,w,h, size,color,align,weight … }` —
>   **성경/교독문/찬송 본문도 폰트·색·위치를 자유 편집**(요소이므로). 0~1 상대 박스, size=cqw.
> - **템플릿 = 요소 배치** `spec={background, elements}`. 기본 종류는 콘텐츠 요소/`bind:"param"` 텍스트를 가짐.
>   `apply_template`이 bind 채우고 params로 content를 fetch, **긴 본문/가사를 N장으로 자동 분할**(각 장이 템플릿 디자인 복제).
>   콘텐츠 도구(add_*_slides)는 apply_template(builtin-*)로 위임. 기본 종류 편집=요소 배치/스타일만(내용은 param).
> - **공유 = `export_service`/`import_service` worship-service/v2** (elements). DB는 v3→v4 스키마 리셋.
> - 렌더링: `layer-renderer.js`가 background + elements(콘텐츠 요소 본문 포함) 단일 렌더 → 편집/타일/발표 동일.
> - 아래 본문(§4 data·§5 레이어·§6 슬라이드 타입·§8 slide 도구)의 옛 설명은 **이 v4 노트로 대체**. 권위는 이 노트 + 코드.

> ⚠️ **v3 변경 (Scene 계층 제거)** — 구현 기준(현행)
> - **Scene 계층을 제거**했다. 슬라이드는 한 예배(Service) 안에 **하나의 연속된 순서**로 평면 저장된다(`slides.service_id` + `position`).
> - **공유 단위는 Service 전체**(= 한 예배의 순서 전체). `export_service` / `import_service` (worship-service/v2 JSON). Scene Library/`scene_library` 테이블·scene 도구는 폐기됐다.
> - 편집 화면은 **리스트 뷰 + 타일(썸네일 그리드) 뷰 토글**을 제공한다.
> - 아래 본문 중 `Scene`/`scene_*` 도구·`scenes`/`scene_library` 테이블·`worship-scene/v1` 언급은 **이 v3 노트로 대체**됐다(역사적 기록). 권위 있는 현행 구조는 §1·§4·§8·§10·§15와 이 노트다.

---

## 0. 설계 철학 — Tool-First / Headless-First (가장 중요)

이 시스템의 **제품 본체는 Tool Registry**다. UI가 아니다.
모든 기능은 Tool로 구현되고, **MCP·CLI·HTTP 세 어댑터가 레지스트리에서 자동 생성**된다.
외부(Claude / 로컬 vLLM / AXIS / 셸 스크립트)가 1차 사용자이고, UI는 그중 한 클라이언트일 뿐이다.

```
                  ┌─────────────────────────┐
                  │      Core Engine        │
                  │   (순수 함수 + DB)       │
                  └────────────┬────────────┘
                               │
                  ┌────────────▼────────────┐
                  │      Tool Registry      │  ← 제품 본체. 모든 기능이 여기 등록
                  │  { name, description,   │     이 레지스트리에서 아래 3어댑터를
                  │    input_schema, handler}│     자동 생성 (수기 매핑 없음)
                  └────────────┬────────────┘
          ┌───────────────────┼───────────────────┐
          ▼                   ▼                   ▼
  ┌────────────────┐  ┌────────────────┐  ┌────────────────┐
  │   MCP Server   │  │      CLI       │  │   HTTP (thin)  │
  │  ★ 1차 인터페  │  │  ★ 1차 인터페  │  │   UI 전용 래퍼  │
  │   이스 (외부   │  │   이스 (셸/    │  │                │
  │   에이전트)    │  │   cron/자동화) │  │                │
  └───────┬────────┘  └───────┬────────┘  └───────┬────────┘
          ▼                   ▼                   ▼
  [Claude/AXIS/         [터미널/스크립트/      [로컬 편집 UI]
   로컬 vLLM]            cron 자동화]
```

**원칙:**
1. 모든 기능 = Tool. UI 전용 로직을 따로 만들지 않는다.
2. Tool은 JSON Schema로 입출력이 명세된다 → MCP tool / CLI 명령 / HTTP 엔드포인트로 **자동 생성**.
3. **MCP와 CLI가 1차 인터페이스.** 외부에서 호출 가능해야 큰 수정 없이 지속 발전·자동화가 된다.
4. UI는 Tool의 한 소비자. "UI가 할 수 있는 모든 것 = 외부 LLM·CLI가 할 수 있는 모든 것".
5. **"지능"은 외부 LLM에 둔다.** 내부에 복잡한 휴리스틱(예: 찬양 가사 파싱)을 만들지 않는다.
   Tool은 구조화된 입력을 받아 결정적으로 동작하고, 모호한 해석은 LLM이 담당한다.
6. 이 구조 덕분에 "주보 PDF → 완성된 예배 덱" 전체 자동화가 자연히 가능해진다.

---

## 1. 개념 계층 구조

```
Service (예배 = 순서 전체)   "2026-06-28 1부 예배"  ← 공유 단위
  └─ Slide (슬라이드)        개별 화면, 하나의 연속된 순서(position)로 평면 저장

Template (템플릿)           슬라이드를 생성하는 "생성기" (계층 밖, 도구)
Theme (테마)               시각 스타일 (계층 밖, Service에 적용)
```

| 개념 | 정의 | 저장 | 공유 |
|------|------|------|------|
| Service | 한 예배의 순서 전체 | DB | **export/import (worship-service/v2 JSON)** + 덱 복사 |
| Slide | 개별 화면 (순서 내 position) | DB | (Service 단위로) |
| Template | 슬라이드 생성기 | DB(custom) + 파일(builtin) | JSON |
| Theme | 시각 스타일 | DB(custom) + 파일(builtin) | JSON |

> Scene(씬) 계층은 v3에서 제거됨. "씬"은 곧 한 예배의 순서 전체(=Service)를 가리키던 표현이었고, 이제 Service가 그 단위다.

---

## 2. 요구사항 명세

### 2-1. 기능 요구사항

| ID  | 기능 | 우선순위 |
|-----|------|---------|
| F01 | Service 생성/불러오기/저장/복사 | 핵심 |
| F02 | Scene 추가/제거/순서변경, **JSON export/import** | 핵심 |
| F03 | Scene Library (재사용 씬 저장/공유) | 핵심 |
| F04 | Slide 추가/제거/순서변경(드래그) | 핵심 |
| F05 | **Template 시스템** (내장 + 커스텀, 파라미터 → 슬라이드 생성) | 핵심 |
| F06 | 성경 본문 → 슬라이드 자동 생성 | 핵심 |
| F07 | 찬송가 → 슬라이드 자동 생성 | 핵심 |
| F08 | 교독문 → 슬라이드 자동 생성 | 핵심 |
| F09 | 찬양 가사 붙여넣기 → 슬라이드 자동 분할 | 핵심 |
| F10 | **영상 배경 재생 + 영상 위 텍스트** | 핵심 |
| F11 | 발표 화면 (2번째 모니터 전체화면) | 핵심 |
| F12 | 편집 → 발표 실시간 동기화 (WebSocket) | 핵심 |
| F13 | 테마 시스템 (내장 + 커스텀) | 핵심 |
| F14 | **Tool API — 모든 기능을 MCP·CLI로 외부 호출 가능** | 핵심 |
| F15 | **LLM 자동 제작** (주보/지시 → 덱 자동 생성) | 핵심 |
| F16 | 슬라이드 전환 효과 | 부가 |
| F17 | PPT 임포트 → 이미지 슬라이드 | 부가 |
| F18 | 로컬 네트워크 다른 기기 접근 | 부가 |

### 2-2. 비기능 요구사항

- **안정성**: 예배 중 무중단. 로컬 서버, 네트워크 의존 없음
- **오프라인**: 성경/찬송가/교독문 로컬 DB로 완전 동작
- **LLM 모델 독립성**: Claude API / 로컬 vLLM(DGX Spark) 모두 동일 Tool 인터페이스로 구동
- **응답속도**: 슬라이드 전환 < 100ms
- **영상 재생**: 끊김 없는 루프, muted 자동재생

---

## 3. 디렉터리 구조

```
sunday-ppt/
├── package.json
├── core/                          # ★ Core Engine — UI/LLM 공통
│   ├── db/
│   │   ├── index.js               # bun:sqlite 연결
│   │   ├── schema.sql
│   │   └── seed/
│   │       ├── import-bible.js
│   │       ├── import-hymns.js
│   │       └── import-readings.js
│   ├── tools/                     # ★ 모든 기능 = Tool
│   │   ├── registry.js            # Tool 등록/조회/실행 + JSON Schema 익스포트
│   │   ├── service.tools.js       # create_service, duplicate_service ...
│   │   ├── scene.tools.js         # add_scene, export_scene, import_scene ...
│   │   ├── slide.tools.js         # add_slide, update_slide, reorder_slides ...
│   │   ├── content.tools.js       # add_bible_slides, add_hymn_slides ...
│   │   ├── template.tools.js      # list_templates, apply_template, create_template
│   │   ├── media.tools.js         # set_slide_background, import_pptx, upload_media
│   │   ├── theme.tools.js         # list_themes, set_service_theme ...
│   │   ├── search.tools.js        # search_bible, get_hymn ... (LLM 그라운딩용 read tools)
│   │   └── present.tools.js       # present_goto, present_blackout
│   ├── splitter.js                # 긴 내용 → 슬라이드 페이지 분할
│   └── templates/                 # 내장 템플릿 정의 (JSON)
├── adapters/                      # ★ 레지스트리에서 자동 생성되는 어댑터들
│   ├── mcp.js                     # ★ MCP 서버 (1차) — stdio + HTTP/SSE 전송
│   ├── cli.js                     # ★ CLI (1차) — 모든 tool을 셸 명령으로 노출
│   ├── http.js                    # HTTP (얇음) — UI 전용, POST /api/tools/:name
│   └── ws.js                      # WebSocket (발표 동기화)
├── server/
│   └── index.js                   # 진입점: adapters 조립 + 정적 파일 서빙
├── client/
│   ├── editor/                    # 편집 UI (Tool을 HTTP로 호출)
│   ├── presenter/                 # 발표 UI
│   ├── settings/                  # 테마/템플릿 편집 UI
│   ├── assistant/                 # (옵션, 후순위) 인앱 채팅 — MCP/레지스트리 위에 구축
│   └── shared/
│       ├── slide-renderer.js      # 렌더링 공통 (편집/발표 동일)
│       ├── layer-renderer.js      # ★ background(영상 등) + content 레이어 합성
│       ├── transitions.js
│       └── styles/
├── data/
│   ├── source/                    # 원본 JSON (bible/hymns/readings)
│   ├── worship.db
│   └── uploads/                   # 영상/이미지/PPT변환 미디어
└── themes/                        # 내장 테마 JSON
```

---

## 4. 데이터 모델 (SQLite)

```sql
-- ===== 콘텐츠 DB (성경/찬송가/교독문) =====
-- (v1과 동일: bible_books, bible_aliases, bible_verses, bible_fts,
--  hymns, hymn_verses, hymns_fts, responsive_readings, reading_segments)
-- 원본 JSON 구조 그대로 매핑. 성경은 v1(int) 절번호 사용, 교독문 role=leader|congregation|unison.

-- ===== Service > Slide 평면 계층 (v3: Scene 제거) =====
CREATE TABLE services (
  id           TEXT PRIMARY KEY,       -- ulid
  title        TEXT NOT NULL,
  date         TEXT NOT NULL,
  worship_part TEXT NOT NULL,          -- "1부" | "2부" | "연합"
  theme_id     TEXT NOT NULL DEFAULT 'dark-blue',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE slides (
  id            TEXT PRIMARY KEY,      -- ulid
  service_id    TEXT NOT NULL,         -- ★ 이제 service에 직접 속함 (Scene 없음)
  position      INTEGER NOT NULL,      -- 예배 순서 내 슬라이드 순번 (연속)
  template_type TEXT NOT NULL,
  data          TEXT NOT NULL,         -- JSON (타입별 스키마)
  background    TEXT,                  -- JSON: 레이어 배경 (null=테마 기본)
  overlays      TEXT,                  -- JSON: 추가 텍스트/이미지 레이어 배열
  transition    TEXT DEFAULT 'fade',
  FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE CASCADE
);
CREATE INDEX idx_slides_service ON slides(service_id, position);

-- (v3: scenes / scene_library 테이블 폐기. 공유는 Service export/import로.)

-- ===== Template =====
CREATE TABLE templates (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL,          -- LLM이 읽는 설명
  kind         TEXT NOT NULL,          -- "builtin" | "custom"
  produces     TEXT NOT NULL,          -- "slides" | "scene"
  params_schema TEXT NOT NULL,         -- JSON Schema (입력 파라미터)
  spec         TEXT NOT NULL           -- 생성 로직: builtin 핸들러 ref 또는 declarative blueprint
);

-- ===== Custom Theme =====
CREATE TABLE custom_themes (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  base_theme TEXT NOT NULL,
  overrides  TEXT NOT NULL             -- JSON
);
```

---

## 5. 레이어 모델 (영상 / 영상 위 텍스트)

모든 슬라이드는 **3겹 레이어**로 합성된다.

```
┌─────────────────────────────────┐
│  overlays (옵션)                 │  ← 추가 텍스트/이미지/로고 (자유 위치)
│  ┌───────────────────────────┐  │
│  │  content                  │  │  ← template_type별 본문 (가사/본문/광고)
│  │  ┌─────────────────────┐  │  │
│  │  │  background          │  │  │  ← 색 / 이미지 / 영상 / 그라데이션
│  │  └─────────────────────┘  │  │
│  └───────────────────────────┘  │
└─────────────────────────────────┘
```

### 5-1. background 스키마

```js
// 색
{ "type": "color", "value": "#1a1a2e" }
// 이미지
{ "type": "image", "url": "/uploads/bg1.jpg", "fit": "cover" }
// ★ 영상 (영상 위에 content 텍스트가 자동으로 올라감)
{ "type": "video", "url": "/uploads/worship-bg.mp4",
  "fit": "cover", "loop": true, "muted": true, "playback_rate": 1.0,
  "overlay_dim": 0.35 }   // 텍스트 가독성을 위한 어둡게 처리(0~1)
// 그라데이션
{ "type": "gradient", "from": "#1a1a2e", "to": "#16213e", "angle": 135 }
```

- `background`가 `null`이면 테마 기본 배경 사용
- 영상 background는 자동재생(muted+loop) → 발표 화면에서 끊김 없이 반복
- `overlay_dim`으로 영상 위 가사 가독성 확보 (검은 반투명 레이어)

### 5-2. overlays(자유 요소) 스키마 — v3에서 일반화

overlays 레이어는 **자유 요소(text box / shape / image)** 다. 편집기에서 드래그·크기조절·서식
편집(구글 슬라이드식)을 한다. 좌표 `x,y,w,h`는 0~1 상대(해상도 독립). text `size`는 cqw.

```js
[
  { "type":"text",  "x":0.3,"y":0.8,"w":0.4,"h":0.1,
    "text":"주일 예배", "size":4, "color":"#ffffff", "align":"center", "weight":700 },
  { "type":"shape", "x":0.06,"y":0.08,"w":0.2,"h":0.12,
    "shape":"rect", "fill":"#7aa2f7", "stroke":"#fff", "stroke_width":0, "radius":8 },
  // shape: "rect" | "ellipse" | "line"  (ellipse=원, line=가는 막대)
  { "type":"image", "x":0.85,"y":0.85,"w":0.1,"h":0.1, "url":"/uploads/logo.png" }
]
```

### 5-3. 콘텐츠 스타일(가사·본문) — 슬라이드별

구조화 콘텐츠(가사/본문 등)의 폰트 크기·색·정렬을 슬라이드별로 조절: `slide.data.style = { scale?, color?, align? }`.
렌더러가 테마 크기에 `scale`을 곱하고(`--content-scale`) 색/정렬을 override. 도구는 `update_slide`(data) 재사용.

### 5-3. 순수 영상 슬라이드

글자 없는 영상(예: 광고 영상, 헌금 영상)은 `template_type: "media"` + `background.type: "video"` + content 없음.

---

## 6. 슬라이드 타입 및 data 스키마

| type | 설명 | DB 연동 | 분할 |
|------|------|---------|------|
| `title` | 예배 타이틀 | - | - |
| `section` | 순서 구분자 | - | - |
| `hymn` | 찬송가 | ○ | ○ |
| `praise` | 찬양팀 찬양(자유입력) | - | ○ |
| `bible` | 성경 본문 | ○ | ○ |
| `responsive_reading` | 교독문 | ○ | ○ |
| `announcement` | 광고 | - | - |
| `offering` | 헌금 | - | - |
| `prayer` | 기도제목 | - | - |
| `media` | 이미지/영상 | - | - |
| `blank` | 빈 화면 | - | - |

(각 data 스키마는 v1과 동일 + 모든 타입이 background/overlays 레이어를 가질 수 있음)

```js
// "praise" — 영상 배경 위 가사 예시
{
  "template_type": "praise",
  "data": {
    "title": "주의 이름 높이어",
    "sections": [
      { "label": "1절", "lines": ["주의 이름 높이어", "온 열방이 경배해"] },
      { "label": "후렴", "lines": ["할렐루야", "할렐루야"] }
    ],
    "lines_per_slide": 2
  },
  "background": {
    "type": "video", "url": "/uploads/worship-bg.mp4",
    "loop": true, "muted": true, "overlay_dim": 0.4
  },
  "transition": "fade"
}

// "media" — 순수 영상 슬라이드
{
  "template_type": "media",
  "data": { "caption": "" },
  "background": { "type": "video", "url": "/uploads/offering.mp4", "loop": false, "muted": false }
}
```

---

## 7. 템플릿 시스템

> **v3 통합 템플릿 (구현됨)**: **슬라이드 종류 = 템플릿.** 하나의 템플릿 목록에 두 종류가 공존:
> - **builtin (기본 슬라이드 종류, 시드)**: title/section/bible/hymn/reading/praise/announcement/blank.
>   `spec={tool}`(생성형 — 콘텐츠 도구 재사용) 또는 `spec={template_type}`(정적) + **편집 가능한 디자인 래퍼**
>   `spec.design={background,style,overlays}`. params_schema는 생성형이면 콘텐츠 도구 input_schema에서 파생.
>   **수정 = 디자인만**(내용은 추가 시 params로 입력). 삭제 불가·초기화 가능. (`core/templates/builtins.js` 멱등 시드)
> - **custom (디자인 템플릿)**: 한 슬라이드 디자인(`template_type,data,background,overlays`)을 `save_template`로 저장.
>
> 공통: `apply_template(template_id, service_id, params?)` 로 슬라이드 추가(생성형은 콘텐츠 생성 후 디자인 래퍼 적용,
> 정적은 params→data+디자인, custom은 그대로). `update_template`(builtin=디자인만/custom=전체, reset 지원).
> 도구: list/get/save/apply/update/delete_template (§8). produces="slides". 편집기 "추가" 탭=템플릿 선택+params,
> "템플릿" 탭=관리. **콘텐츠 도구(add_*_slides)는 1차 LLM/CLI API로 유지**(apply_template이 재사용).

템플릿 = **파라미터를 받아 슬라이드(또는 씬)를 생성하는 도구**.

### 7-1. 두 종류

**(A) Builtin 템플릿** — 핸들러 코드로 동작 (DB/분할 로직 사용)
```js
// core/templates/bible-passage.json
{
  "id": "bible-passage",
  "name": "성경 본문",
  "description": "성경 책·장·절을 받아 본문 슬라이드들을 생성한다",
  "kind": "builtin",
  "produces": "slides",
  "params_schema": {
    "type": "object",
    "properties": {
      "book": { "type": "string", "description": "책 이름 또는 약칭 (예: 요한복음, 요)" },
      "chapter": { "type": "integer" },
      "verse_start": { "type": "integer" },
      "verse_end": { "type": "integer" },
      "layout": { "type": "string", "enum": ["auto","one-per-verse","all-in-one"], "default": "auto" }
    },
    "required": ["book","chapter","verse_start","verse_end"]
  },
  "spec": { "handler": "builtin:bible" }
}
```

**(B) Custom 템플릿** — 선언적 blueprint (변수 치환)
```js
// 사용자가 만든 "환영 인사" 템플릿
{
  "id": "custom-welcome",
  "name": "환영 인사",
  "description": "예배 시작 환영 슬라이드를 생성",
  "kind": "custom",
  "produces": "slides",
  "params_schema": {
    "type": "object",
    "properties": {
      "date_text": { "type": "string" },
      "preacher": { "type": "string" }
    },
    "required": ["date_text"]
  },
  "spec": {
    "blueprint": [
      { "template_type": "title",
        "data": { "title": "{{date_text}} 주일 예배", "subtitle": "환영합니다" },
        "background": { "type": "video", "url": "/uploads/welcome.mp4", "loop": true, "muted": true } },
      { "template_type": "section", "data": { "label": "예배로 부름" } }
    ]
  }
}
```

### 7-2. 내장 템플릿 목록

| ID | 생성물 | 파라미터 |
|----|--------|---------|
| `bible-passage` | 성경 본문 슬라이드들 | book, chapter, verse_start, verse_end, layout |
| `hymn` | 찬송가 슬라이드들 | number, verse_nos, lines_per_slide |
| `responsive-reading` | 교독문 슬라이드들 | number |
| `praise-lyrics` | 찬양 슬라이드들 | title, **sections**(구조화), lines_per_slide |
| `announcement` | 광고 슬라이드 | items |
| `welcome` | 타이틀+구분 씬 | date_text, part |
| `full-service` | **예배 전체 씬 골격** | date, part, order(순서배열) |

`full-service`가 핵심: 예배 순서 배열을 받아 빈 씬 골격 전체를 한 번에 생성 → LLM이 주보를 읽고 이걸 호출.

---

## 8. ★ Tool Registry — 전체 도구 목록

모든 Tool은 `{ name, description, input_schema(JSON Schema), handler }` 구조.
이 목록이 그대로 (1) HTTP 엔드포인트, (2) LLM function 정의, (3) MCP tool 로 노출된다.

### 8-1. 읽기 도구 (LLM 그라운딩)

```
list_services()                                  → 예배 순서 목록
get_service(service_id)                           → 예배 + 슬라이드(평면, 순서대로)
export_service(service_id)                        → 공유용 JSON (worship-service/v2)
list_bible_books()                                → 성경 책 목록
get_bible_passage(book, chapter, v_start, v_end)  → 본문 절 배열
search_bible(query, limit)                        → 전문 검색
get_hymn(number)                                  → 찬송가 절/가사
search_hymn(query, limit)                         → 찬송가 검색
get_reading(number)                               → 교독문 segment 배열
search_reading(query, limit)                      → 교독문 검색
list_templates()                                  → 템플릿 + params_schema
list_themes()                                     → 테마 목록
get_presentation_state()                          → 현재 발표 위치/상태
```

### 8-2. 쓰기 도구 (제작)

```
# Service (예배 순서 전체 — 공유 단위)
create_service(title, date, worship_part, theme_id?)      → service_id
update_service(service_id, fields)                        # fields: title/date/worship_part/theme_id/transition
duplicate_service(service_id, title?)                     → new_service_id
delete_service(service_id)
set_service_theme(service_id, theme_id?, overrides?)      # overrides={background?,accent?}, null이면 초기화
set_service_transition(service_id, transition)            # none | fade | slide
export_service(service_id)                                → worship-service/v2 JSON
import_service(payload, title?)                           → service_id

# Slide (v4 — service 직속, 평면 순서, 슬라이드=요소 캔버스)
add_slide(service_id, elements?, background?, transition?, position?)  → slide_id
update_slide(slide_id, fields)                       # fields: elements/background/transition
set_slide_elements(slide_id, elements)               # 요소 배열 전체 설정
set_slide_background(slide_id, background)
remove_slide(slide_id)
reorder_slides(service_id, ordered_slide_ids)

# 콘텐츠 생성 (고가치 — LLM이 주로 사용)
add_bible_slides(service_id, book, chapter, verse_start, verse_end, layout?)  → slide_ids
add_hymn_slides(service_id, number, verse_nos?, lines_per_slide?)             → slide_ids
add_reading_slides(service_id, number)                                       → slide_ids
add_praise_slides(service_id, title, sections, lines_per_slide?)             → slide_ids
   # ★ sections = [{ label, lines:[...] }]  — 구조화된 입력만 받음.
   #   지저분한 가사 텍스트 해석은 외부 LLM이 담당 → 내부 파서 없음.
add_announcement_slide(service_id, items)                                    → slide_id

# 템플릿 (v3 통합 — 기본 슬라이드 종류 + 커스텀 디자인)
list_templates()                                          → 템플릿 목록(기본 먼저) + params_schema
get_template(template_id)                                 → 템플릿 + params_schema + spec
save_template(name, slide, description?)                  → template_id (커스텀 디자인)
apply_template(template_id, service_id, params?, position?) → slide_ids (params=책·장·절/제목 등)
update_template(template_id, {name?, slide?, reset?})     → ok (builtin=디자인만/custom=전체)
delete_template(template_id)                              → ok (커스텀만; 기본 종류는 거부)

# 미디어 / 임포트
upload_media(filename, data_base64)                       → { url, filename }
set_video_background(slide_id, url, options?)             → ok
import_pdf(service_id, path)                              → slide_ids (PPT/PDF/이미지 → 이미지 슬라이드)
# 브라우저 업로드=POST /api/upload, 슬라이드 임포트=POST /api/import(멀티파트). .pptx는 LibreOffice(soffice)로 자동 변환.

# PPT 라이브러리 (폴더 검색·가져오기)
get_library_dir()                                         → { library_dir, indexed }
set_library_dir(path)                                     → ok (서버 폴더 절대경로)
index_library(refresh?)                                   → { files, added, updated, removed, skipped }
search_library(query, limit?)                             → { results:[{path,name,relpath,ext,pages,matched_in,snippet}] }
# 검색 결과 가져오기는 import_pdf(service_id, result.path) 재사용.

# 발표 제어
present_goto(page_index)
present_blackout(on)
present_reload()
```

### 8-3. Tool 정의 예시 (실제 형태)

```js
// core/tools/content.tools.js
registry.register({
  name: "add_bible_slides",
  description: "지정한 성경 본문(책/장/절 범위)을 현재 예배 순서에 본문 슬라이드로 추가한다. 절 수에 따라 자동 분할된다.",
  input_schema: {
    type: "object",
    properties: {
      service_id:  { type: "string", description: "대상 예배(Service) ID" },
      book:        { type: "string", description: "책 이름 또는 약칭 (예: 요한복음, 요)" },
      chapter:     { type: "integer" },
      verse_start: { type: "integer" },
      verse_end:   { type: "integer" },
      layout:      { type: "string", enum: ["auto","one-per-verse","all-in-one"], default: "auto" }
    },
    required: ["service_id","book","chapter","verse_start","verse_end"]
  },
  handler: async (db, args) => {
    const bookOrder = resolveBook(db, args.book);          // 별칭 매핑
    const verses = queryVerses(db, bookOrder, args.chapter, args.verse_start, args.verse_end);
    const pages  = splitBible(verses, args.layout);        // 분할
    return insertSlides(db, args.service_id, "bible", pages);
  }
});
```

MCP·CLI·HTTP 어댑터가 모두 이 동일한 registry를 소비한다 → 기능 중복 없음, Tool 하나 추가 = 세 곳 동시 노출.

---

## 9. LLM 자동 제작 (F15) — 핵심 워크플로우

### 9-1. 주보 PDF → 완성 덱 (원래 풀고 싶던 그 문제)

```
1. 사용자: 주보 PDF 업로드 + "1부 예배 PPT 만들어줘"
2. LLM: PDF에서 예배 순서 추출
        (예배로 부름 / 찬송 1장 / 교독문 1편 / 성경 요3:16-18 / 설교 / 광고 ...)
3. LLM Tool 호출 시퀀스:
     create_service("2025-06-29 1부 예배", "2025-06-29", "1부")
     add_scene(svc, "예배로 부름")        → scene1
       apply_template("welcome", scene1, { date_text:"6월 29일", part:"1부" })
     add_scene(svc, "찬송")               → scene2
       add_hymn_slides(scene2, 1)
     add_scene(svc, "교독문")             → scene3
       add_reading_slides(scene3, 1)
     add_scene(svc, "말씀")               → scene4
       add_bible_slides(scene4, "요한복음", 3, 16, 18)
     add_scene(svc, "광고")               → scene5
       add_announcement_slide(scene5, [...])
4. LLM: "초안 완성했습니다. 검토해 주세요" → 사용자가 편집 UI에서 미세 조정
```

→ 매주 1시간 작업이 **검토 + 미세조정 몇 분**으로 단축.

### 9-2. 부분 자동화 예시

- "찬양팀 가사 줄게, 영상 배경 깔아서 찬양 씬 만들어줘"
  → LLM이 **지저분한 가사를 sections로 구조화** → `add_scene` → `add_praise_slides(sections)` → `set_video_background`(각 슬라이드)
  → (찬양 가사 파싱이 LLM 책임으로 빠지는 지점. 내부 파서 불필요)
- "지난주 광고 씬 불러와서 날짜만 이번 주로 바꿔줘"
  → `add_scene_from_library` → `update_slide`
- "이번 본문 너무 길면 절당 한 장씩으로 다시 나눠줘"
  → `update_slide`(layout 변경) 또는 재생성

### 9-3. 구동 방식 — MCP / CLI (외부 호출)

LLM은 앱 내부에 갇히지 않는다. **외부에서 MCP 또는 CLI로 레지스트리를 구동**한다.

**(A) MCP 경로** — Claude Desktop / AXIS / 로컬 vLLM 에이전트가 MCP 서버에 연결
```js
// adapters/mcp.js — 레지스트리를 MCP tool로 자동 등록
import { McpServer } from "@modelcontextprotocol/sdk";
const server = new McpServer({ name: "sunday-worship", version: "1.0" });

for (const tool of registry.list()) {
  server.tool(tool.name, tool.description, tool.input_schema,
    async (input) => registry.execute(tool.name, input));   // ★ UI와 같은 경로
}
// 전송: stdio (Claude Desktop) + HTTP/SSE (네트워크상 AXIS)
server.listen({ stdio: true, http: { port: 3100 } });
```
→ 외부 Claude에게 "주보 PDF 줄게, 1부 예배 만들어줘" 하면 MCP tool들을 호출해 덱 완성.

**(B) CLI 경로** — 셸 / cron / 스크립트 자동화
```bash
# 레지스트리에서 자동 생성되는 범용 명령
worship tools                          # 전체 tool 목록
worship schema add_bible_slides        # 입력 스키마 출력
worship call add_bible_slides --json '{"service_id":"S1","book":"요한복음","chapter":3,"verse_start":16,"verse_end":18}'

# 파이프라인 자동화 예 (매주 토요일 cron)
SVC=$(worship call create_service --json '{"title":"6월29일 1부","date":"2025-06-29","worship_part":"1부"}' | jq -r .service_id)
worship call add_hymn_slides --json "{\"service_id\":\"$SVC\",\"number\":1}"
```
→ MCP 없이도 셸에서 모든 기능 호출 가능. 테스트·디버깅·무인 자동화에 사용.

**(C) 모델 독립성** — MCP/CLI 어느 쪽이든 핸들러는 동일 registry.execute.
Claude API든 DGX Spark 로컬 vLLM이든, 모델 쪽이 tool 스키마만 받으면 구동된다.
앱은 모델을 알 필요가 없다.

---

## 10. 씬 공유 포맷 (JSON)

```js
// worship-scene/v1
{
  "format": "worship-scene/v1",
  "name": "1부 찬양",
  "theme_hint": "dark-blue",
  "slides": [
    {
      "template_type": "praise",
      "data": { "title": "주의 이름 높이어", "sections": [ ... ] },
      "background": { "type": "video", "url": "asset://worship-bg.mp4", "loop": true, "muted": true },
      "transition": "fade"
    }
  ],
  "assets": [
    { "ref": "asset://worship-bg.mp4", "sha256": "...", "note": "영상 배경" }
  ]
}
```

- `asset://` 참조로 미디어 분리 → 씬 JSON은 가볍게, 미디어는 별도 번들
- import 시 asset 없으면 경고 후 배경 제거 또는 사용자에게 업로드 요청
- LLM도 이 포맷을 읽고/쓸 수 있음 (export_scene / import_scene tool)

---

## 11. 화면 설계

(편집/발표/설정 화면은 v1과 동일 구조 + 아래 추가)

### 11-1. Assistant 패널 (신규)

편집 화면에 **채팅 패널** 추가. 사용자가 자연어로 지시 → LLM이 Tool 실행 → 슬라이드 목록 실시간 갱신.

```
┌─────────────────────────────────────────────────────────────┐
│ 편집 화면                                    [💬 어시스턴트]  │
├──────────┬────────────────────────┬──────────────┬──────────┤
│ 씬/슬라  │   캔버스 미리보기        │ 추가/편집     │ 💬 채팅   │
│ 이드 목록 │   (레이어 합성 렌더)     │ 패널         │          │
│          │                        │              │ "요3:16  │
│ ▸ 예배로 │                        │              │  추가해"  │
│   부름   │                        │              │   ↓      │
│ ▸ 찬양   │                        │              │ [Tool실행]│
│ ▸ 말씀   │                        │              │ ✓ 3슬라  │
│ ▸ 광고   │                        │              │  이드 추가│
└──────────┴────────────────────────┴──────────────┴──────────┘
```

### 11-2. 영상 배경 편집 UI

슬라이드 Inspector에 "배경" 섹션:
```
배경: ( ) 테마기본 ( ) 색 ( ) 이미지 (•) 영상
영상: [worship-bg.mp4 선택] [업로드]
□ 반복재생  □ 음소거(권장)  어둡게: [====|----] 0.4
```

---

## 12. 렌더링 — 레이어 합성

```js
// shared/layer-renderer.js
function renderSlideWithLayers(container, slide, theme) {
  container.innerHTML = '';

  // 1. background 레이어
  const bg = slide.background ?? themeBackground(theme, slide.template_type);
  renderBackground(container, bg);   // color/image/video/gradient
  if (bg.type === 'video') {
    // <video autoplay muted loop playsinline> + dim 오버레이
  }

  // 2. content 레이어 (기존 slide-renderer)
  const content = document.createElement('div');
  content.className = 'layer-content';
  renderSlide(content, slide, theme);   // v1 렌더러 재사용
  container.appendChild(content);

  // 3. overlays 레이어
  (slide.overlays ?? []).forEach(o => renderOverlay(container, o));
}
```

발표/편집 미리보기 모두 이 함수 사용 → 영상 배경도 편집 시 그대로 보임.

---

## 13. 어댑터 매핑 — 레지스트리 → MCP / CLI / HTTP 자동 생성

세 어댑터 모두 `registry.list()`를 순회하며 자동 생성된다. 수기 라우팅 없음.

```
MCP   : registry tool → MCP tool (stdio + HTTP/SSE)     ← 1차, 외부 에이전트
CLI   : registry tool → `worship call <name> --json`     ← 1차, 셸/cron 자동화
HTTP  : registry tool → POST /api/tools/:name            ← UI 전용 얇은 래퍼
```

```
# HTTP 예
POST /api/tools/add_bible_slides
     { "service_id":"...", "book":"요한복음", "chapter":3, "verse_start":16, "verse_end":18 }

# CLI 예 (동일 tool)
worship call add_bible_slides --json '{"service_id":"...","book":"요한복음","chapter":3,"verse_start":16,"verse_end":18}'

# MCP 예 (동일 tool) — 외부 Claude/AXIS가 tool_use로 호출
```

읽기 전용 tool은 HTTP GET도 허용. WebSocket은 present_* 결과를 발표 화면에 브로드캐스트.

**핵심 이점: Tool 하나 추가 = MCP·CLI·HTTP 세 곳에 자동 노출.** 어댑터 코드 수정 불필요.
이게 "큰 수정 없이 지속 발전 가능"을 구조적으로 보장한다.

---

## 14. 구현 단계 (권장 순서)

레지스트리·MCP·CLI를 **조기에** 세워서 처음부터 외부 호출·자동화 가능 상태로 개발한다.

| 단계 | 내용 | 완료 기준 |
|------|------|----------|
| 1 | Core: DB 스키마 + JSON 임포트(성경/찬송가/교독문) | 콘텐츠 쿼리 동작 |
| 2 | **Tool Registry 골격** + service/scene/slide tools | registry.execute 동작 |
| 3 | **CLI 어댑터** (worship call/tools/schema 자동생성) | 셸에서 전 tool 호출 |
| 4 | **MCP 어댑터** (stdio + HTTP/SSE) | 외부 Claude가 tool 구동 |
| 5 | content tools (bible/hymn/reading) + splitter | 콘텐츠 슬라이드 생성 |
| 6 | add_praise_slides (구조화 sections 입력) | 가사 구조화 입력→슬라이드 |
| 7 | 레이어 렌더러 (color/image/gradient) | 편집/발표 동일 출력 |
| 8 | HTTP 어댑터 + 편집 UI (씬/슬라이드/Inspector) | 수동 제작 가능 |
| 9 | 발표 화면 + WebSocket + present tools | 듀얼 모니터 동작 |
| 10 | **영상 배경 + 영상 위 텍스트** | 영상 위 가사 발표 |
| 11 | 템플릿 시스템 (builtin + apply_template) | 템플릿으로 생성 |
| 12 | **주보 PDF → 덱 자동제작** (외부 LLM via MCP) | 1부 예배 자동 초안 |
| 13 | 씬 export/import + Scene Library | 씬 저장/공유 |
| 14 | 커스텀 템플릿 + 테마 편집(Settings) | 사용자 정의 |
| 15 | 전환 효과 / PPT 임포트 / (옵션)인앱 Assistant | 부가 기능 |

→ 1~4단계가 끝나면 **UI가 없어도 외부 LLM·CLI로 예배 덱을 만들 수 있는** 상태가 된다.
   이 시점부터 자동화 실험을 바로 시작할 수 있다.

---

## 15. 핵심 기술 결정사항 요약

| 항목 | 결정 | 이유 |
|------|------|------|
| 아키텍처 | **Tool-First / Headless-First** (Registry가 본체) | "모든 기능 외부 호출 가능" 보장 |
| 1차 인터페이스 | **MCP + CLI** (HTTP는 UI용 얇은 래퍼) | 외부 호출·자동화·지속 발전 |
| 어댑터 생성 | 레지스트리에서 MCP/CLI/HTTP **자동 생성** | Tool 추가 = 3곳 동시 노출 |
| 계층 | **Service > Slide (평면)** | 한 예배=하나의 연속 순서, Service가 공유 단위 (v3: Scene 제거) |
| 템플릿 | builtin(핸들러) + custom(blueprint) | 빠른 생성 + 사용자 확장 |
| 영상 | background 레이어에 video 타입 | 모든 슬라이드에 영상+텍스트 |
| 레이어 | background / content / overlays 3겹 | 영상 위 텍스트 자연 해결 |
| 찬양 가사 | **내부 파서 없음.** 구조화는 외부 LLM | 변수 과다 → 휴리스틱 불가 |
| LLM 연결 | tool 스키마 자동 노출 (MCP/CLI) | Claude/로컬 vLLM 모델 독립 |
| 순서 공유 | **worship-service/v2 JSON** (export/import_service) | 한 예배 순서 전체를 파일로 공유 |
| 편집 뷰 | 리스트 + 타일(썸네일) 토글 | 순서 개요를 라이트테이블처럼 |
| 서버/DB | Bun + bun:sqlite | 오프라인, 단일 파일 |
| 클라이언트 | 순수 HTML/JS | 빌드 없음 |
