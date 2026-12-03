---
name: weekly-bulletin
description: 교회 홈페이지(Supabase)에 올라온 주보로 이번 주 주일오전예배 순서를 만든다. "주보로 예배 순서 만들어줘", "이번 주 예배 PPT", 토요일 자동 실행 등에 사용.
---

# 주보 → 주일오전예배 순서

매주 금요일 홈페이지에 올라오는 주보(교회소식)를 받아 그 주 예배 덱을 만든다.
**해석(주보 읽기)은 네가 하고, 조립은 스크립트가 결정적으로 한다.** 순서를 바꾸지 말 것.

전제: 이 스킬은 `/Users/jisubpark/code/lyra`에서 실행한다. 실사용 DB·uploads가 거기 있다.
(`~/orca/workspaces/lyra/*` 워크트리에는 빈 DB가 따로 있어서 거기서 돌리면 조용히 아무것도 안 된다.)

## 1. 주보 받기

```bash
cd /Users/jisubpark/code/lyra && bun run scripts/fetch-bulletin.js
```

`data/bulletins/<날짜>/` 에 `bulletin.pdf` · `page-N.png` · `meta.json` 을 펼치고 JSON을 출력한다.

**모든 내용은 PDF(주보)가 기준이다.** `meta.json`의 `content`는 사람이 홈페이지에 따로 적는 것이라
주보와 어긋날 수 있다 — 참고·교차확인용으로만 보고, 어긋나면 **PDF를 따른다.**

이미 만든 주라면 `list_services`에 `<날짜> 주일오전예배`가 있는지 먼저 확인하고, 있으면 중복 생성하지 말고 사용자에게 알린다.

## 2. 주보 읽기

`page-1.png`와 `page-2.png`를 **Read 도구로 직접 본다.** 주보는 2단 조판이라 `pdftotext`로는 순서가
섞인다 — 반드시 눈으로 읽을 것.

`page-1.png` 오른쪽 "주일예배" 칸에서 예배 순서를, `page-2.png` 오른쪽 "교/회/소/식" 칸에서
광고를 뽑는다.

| 주보 항목 | 스펙 필드 |
|---|---|
| *찬 송 (첫 번째) | `hymn1` = { number, title } — `number`는 **새찬송가 번호** |
| *교 독 문 | `reading` = { number, title } — "교독문 64번 〈시편 148편〉" → 64 / "시편 148편" |
| 찬 송 (두 번째) | `hymn2` |
| 기 도 | `prayer` = { part1, part2 } — 1부/2부 |
| 헌 금 | `offering` = { part1, part2 } |
| 성 경 봉 독 | `scripture` — 책 약칭·장·절 + `ref_text`("요한복음 6:41-59") + `page_text`("(신약 154쪽)") |
| 찬 양 | `choir` = { part1:{team,song}, part2:{team,song} } |
| 말 씀 | `sermon` = { title, preacher } |

이름은 **주보 표기 그대로** (`1부`/`2부` 접두사는 붙이지 않는다 — Base가 이름만 쓰는 형식이다).

**찬송은 악보를 쓰지 않는다.** `number`(새찬송가 번호)만 넘기면 찬송가 DB에서 가사 슬라이드가
만들어지고 절·후렴 배치도 자동이다. 주보의 찬송이 새찬송가가 아니면(복음성가 등) `number`를 빼고
`title`만 넣는다 — 순서 슬라이드 제목은 "찬송"이 되고, 가사는 만들지 못했다고 TODO로 보고된다.

광고는 `page-2.png`의 "교/회/소/식" 번호 항목을 그 순서대로 `announcements`에 담는다.
`{ text }` / `{ image }` / `{ text, image }` 모두 가능하다(이미지만 있는 광고도 Base에 자리가 있다).
그 칸의 고정 안내(헌금 계좌, 바른 예배 캠페인)와 별도 구획인 "교/우/동/정"은 **덱에 넣지 않는다.**
입원·소천 등 무거운 내용이 있어도 마찬가지이고, 넣을지 **묻지도 않는다**(2026-10-24 사용자 확정).

## 3. 광고 이미지 크롭 (필요할 때만)

광고 항목이 표·그림으로 되어 있으면(예: 여름행사 안내, 특별집회 일정표) PDF에서 **400 DPI로 잘라** 쓴다.
`meta.json`의 `media_urls` 이미지는 450px 정도라 슬라이드에는 너무 흐리다.

```bash
# 먼저 200dpi로 반쪽만 렌더해 좌표를 눈으로 잡고
pdftoppm -png -r 200 -f 2 -l 2 -x <X> -y 0 -W <W> -H <H> bulletin.pdf right
# 좌표를 2배로 환산해 400dpi로 최종 크롭
pdftoppm -png -r 400 -f 2 -l 2 -x <X*2> -y <Y*2> -W <W*2> -H <H*2> bulletin.pdf table
```

잘라낸 뒤 **Read로 확인**하고 스펙의 해당 광고에 `"image": "<절대경로>"`로 넣는다.

## 4. 스펙 작성 → 빌드

`data/bulletins/<날짜>/spec.json` 으로 저장한 뒤:

```bash
bun run scripts/build-weekly-service.js data/bulletins/<날짜>/spec.json --dry-run   # 먼저 확인
bun run scripts/build-weekly-service.js data/bulletins/<날짜>/spec.json             # 실제 생성
```

스펙 예시는 `scripts/spec.example.json`. `announcements`는 주보 교회소식의 번호 순서를 그대로 따른다.

스크립트는 얇은 래퍼다 — 광고 이미지 파일을 올린 뒤 Lyra 도구 `build_weekly_service`를 부른다.
도구가 하는 일: Base 점검 → 텍스트 교체 → 광고 재구성 → 찬송 **가사**·교독문·성경본문 새로 생성 →
재정렬을 **메모리에서** 다 한 뒤, Base 스냅샷과 새 예배를 **한 번에** 쓴다(중간에 실패하면 아무것도 남지 않는다).
Base 백업은 `data/base-backups/` 파일이 아니라 DB의 스냅샷 표에 남는다(`get_service_snapshots`, 최근 30개).

블록(찬송 가사·교독문·성경본문·광고)은 요소 종류가 아니라 **위치**로 잡는다 — 순서 슬라이드
(큰 글씨 가운데정렬 제목) 바로 뒤에 이어지는 슬라이드들이 그 블록이다. 그래서 Base 구성이
바뀌어도(악보 이미지 → 가사 텍스트처럼) 안 깨진다.

`--dry-run`이 "Base에서 ... 못 찾음"으로 실패하면 Base 구조가 바뀐 것이다. 임의로 고치지 말고
`bun run cli call get_service_snapshots --json '{"service_id":"<Base id>"}'`로 최근 스냅샷과 비교해 **사용자에게 물어본다**
— 사용자가 직접 Base를 손보는 일이 잦다(장수는 고정이 아니다). (2026-12 이전 백업은 `data/base-backups/`에 남아 있다.)

## 5. 보고

만든 예배 id·장수와 함께, 스크립트가 출력한 **"손대지 않음"** 항목을 그대로 전달한다.
그 목록은 Base에 실제로 남아 있는 것만 나오므로 **추측을 보태지 말 것.** 흔히 나오는 것:

- **찬양대 가사** — 곡 제목만 바뀌고 크로마키 가사는 지난주 것 그대로. 매주 수동 입력 필요.
- **새가족 명단** — 주보에 없음.
- **번호 없는 찬송** — 새찬송가가 아니면 가사를 만들지 못한다.

주보에 있는데 Base에 자리가 없는 항목은 임의로 넣지 말고 **물어본다.** 단 **교우동정은 예외** —
묻지 말고 생략한다(위 2절).

## 편집기 탭은 열어 둬도 된다

예전에는 편집기의 실행 취소가 예배 전체를 통째로 덮어써서 탭을 닫으라고 안내했다. 이제(v4.21)
실행 취소는 그 탭이 쓴 장만 버전 번호(rev)로 되돌리고, 그 사이 다른 곳에서 고쳤으면 거절한다.
게다가 이 스킬은 Base를 **읽기만** 하고 새 예배를 만든다 — 열린 탭과 겹치지 않는다.
