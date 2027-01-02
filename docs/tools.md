# Lyra 도구 레퍼런스 (자동 생성)

> `bun run scripts/gen-tools-md.js` 로 레지스트리에서 자동 생성됩니다 — 항상 코드와 일치.
> 개념 모델·연결 방법·워크플로우는 [AGENTS.md](./AGENTS.md) 참고.
> 런타임에서 최신 스키마 확인: CLI `bun run cli schema <이름>`, MCP `tools/list`.

총 **102개** 도구.

## 읽기 · 콘텐츠 검색 (LLM 그라운딩)

### `list_bible_books` — 성경 책 목록  _(읽기)_

성경 66권 목록(권 순서/이름/약칭/구약신약)을 반환한다.

_(입력 없음)_

### `get_bible_passage` — 성경 본문 가져오기  _(읽기)_

성경 본문(책/장/절 범위)의 절 배열을 반환한다(슬라이드 생성 없이 조회만).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `book` | string | ✔ |  |  |
| `chapter` | integer | ✔ |  |  |
| `verse_start` | integer | ✔ |  |  |
| `verse_end` | integer | ✔ |  |  |

### `search_bible` — 성경 검색  _(읽기)_

성경 전문 검색. 일치하는 절(책/장/절/본문)을 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `query` | string | ✔ |  |  |
| `limit` | integer |  | `20` |  |

### `get_hymn` — 찬송가 가져오기  _(읽기)_

찬송가 번호로 제목과 절별 가사를 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `number` | integer | ✔ |  |  |

### `search_hymn` — 찬송가 검색  _(읽기)_

찬송가 제목/가사 검색. 일치하는 번호·제목을 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `query` | string | ✔ |  |  |
| `limit` | integer |  | `20` |  |

### `get_reading` — 교독문 가져오기  _(읽기)_

교독문 번호로 제목과 segment(인도자/회중/다같이) 배열을 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `number` | integer | ✔ |  |  |

### `search_reading` — 교독문 검색  _(읽기)_

교독문 본문 검색. 일치하는 번호·제목을 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `query` | string | ✔ |  |  |
| `limit` | integer |  | `20` |  |

## 주보 → 예배 (자동 조립)

### `build_weekly_service` — 주보로 이번 주 예배 만들기  _(추가)_

주보에서 읽은 스펙으로 그 주 예배 순서를 만든다. Base 예배를 본떠 순서 슬라이드의 글자(찬송·교독문·기도·헌금·성경봉독·찬양·말씀)를 바꾸고, 광고(교회소식)를 다시 짜고, 찬송 가사·교독문·성경 본문 슬라이드를 새로 만들어 Base 디자인을 입힌다. Base 스냅샷과 새 예배를 **한 번에** 쓴다(중간에 실패하면 아무것도 남지 않는다). dry_run=true면 쓰지 않고 바뀔 내용·장수·'손대지 않음' 목록만 돌려준다 — 먼저 dry_run으로 확인할 것. 광고 image는 이미 올린 url(/uploads/…)이다(설치판은 upload_media로 먼저 올린다). part: 1 | 2를 주면 2027 순서로 **그 부 예배 하나**를 만든다(base_service_id = 그 부의 Base, 필수). 찬송·주제찬양은 PPT 라이브러리 그림으로 넣고(없으면 가사), 주보에 없는 찬양 곡·찬양대 가사는 자리만 비워 결과의 missing·slots로 알려 준다. 그 날짜·그 부 예배가 이미 있으면 만들지 않고 status:"exists"로 그 예배를 알려 준다(사람이 고친 것을 건드리지 않는다). 주보 해석은 호출자가 한다 — 이 도구는 조립만 한다. 같은 날짜 예배가 이미 있는지는 list_services로 먼저 확인.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `spec` | object | ✔ |  | 주보 스펙 (예: scripts/spec.example.json 모양) |
| `base_service_id` | string |  |  | 본뜰 Base 예배 id. 생략하면 설정 weekly_base_service_id |
| `title` | string |  |  | 새 예배 제목(생략 시 '<날짜> 주일오전예배') |
| `worship_part` | string |  | `"1부"` | part를 주면 그 부로 정해진다 |
| `part` | integer (1\|2) |  |  | 2027 순서 — 1부 또는 2부 예배 하나. 생략하면 예전 통합 순서 |
| `cover` | object |  |  | (part) 이 기간의 표지 영상 · 마지막 그림 — 이미 올린 url. 없거나 저장소에 없으면 Base의 것을 그대로 쓴다(결과의 cover가 false) |
| `dry_run` | boolean |  | `false` | true면 쓰지 않고 계획만 돌려준다 |

### `get_service_snapshots` — 예배 스냅샷 보기  _(읽기)_

예배 스냅샷(손대기 전에 떠 둔 사본) 목록을 최신순으로 돌려준다. build_weekly_service가 Base를 복제하기 전에 하나씩 뜬다(예배마다 최근 30개 — 클라우드 기록의 자동 스냅샷(reason "auto-…")은 따로 최근 14개). snapshot_id를 주면 그 스냅샷의 payload(worship-service/v2)까지 준다 — import_service(payload)에 그대로 넘기면 그 시점의 예배가 새 예배로 되살아난다. 자동 스냅샷은 편집자·관리자에게만 보인다(자동화 봇에겐 그 밖의 것만).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string |  |  | 이 예배의 스냅샷만(생략=전체) |
| `snapshot_id` | string |  |  | 이 스냅샷 하나를 payload까지 |

## 예배(Service)

### `list_services` — 예배 목록  _(읽기)_

저장된 예배 순서(Service) 목록을 최신순으로 반환한다.

_(입력 없음)_

### `get_service` — 예배 전체 보기(슬라이드 포함)  _(읽기)_

예배 순서 하나를 슬라이드 목록(평면, 순서대로)까지 포함해 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  | 대상 Service ID |

### `get_service_outline` — 예배 장 목록(요약)  _(읽기)_

예배 하나를 장마다 한 줄로 요약해 돌려준다: id·순번·rev·숨김·제목(가장 큰 글자)·요소 종류·글자 미리보기(60자)·배경 종류. get_service보다 훨씬 작다(수십 KB 이하). 예배를 고치기 전에 먼저 이걸로 그라운딩하고, 원본이 필요한 장만 get_slides로 읽는다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  | 대상 Service ID |

### `get_slides` — 슬라이드 원본 나눠 읽기  _(읽기)_

예배의 슬라이드 원본(배경·요소 전체 JSON)을 나눠서 돌려준다. slide_ids를 주면 그 장들만(예배 순서대로 · 없는 id는 missing), 아니면 offset부터 limit장(기본 30, 최대 100). 다음 쪽이 있으면 next_offset을 준다. 장 목록은 get_service_outline으로 먼저 본다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  | 대상 Service ID |
| `slide_ids` | array[string] |  |  | 이 장들만(최대 100개). 주면 offset·limit는 무시 |
| `offset` | integer |  | `0` | 0부터 시작하는 순번 |
| `limit` | integer |  | `30` | 가져올 장수(최대 100) |

### `create_service` — 예배 만들기  _(추가)_

새 예배 순서를 만든다. 제목/날짜/예배부(1부·2부·연합)와 선택적 테마를 받는다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `title` | string | ✔ |  |  |
| `date` | string | ✔ |  | YYYY-MM-DD |
| `worship_part` | string | ✔ |  | 예: 1부 / 2부 / 연합 |
| `theme_id` | string |  | `"dark-blue"` |  |

### `update_service` — 예배 정보 고치기  _(수정·삭제)_

예배 순서의 필드(title/date/worship_part/theme_id)를 수정한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `fields` | object | ✔ |  |  |
| `base_rev` | integer |  |  | 내가 본 이 예배의 rev(낙관적 잠금). 다르면 CONFLICT — 생략하면 검사 안 함 |

### `duplicate_service` — 예배 복제  _(추가)_

예배 순서 전체(슬라이드 포함)를 복사해 새 예배를 만든다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `title` | string |  |  | 새 제목(생략 시 원본+' (사본)') |

### `delete_service` — 예배 삭제  _(관리)_

예배 순서를 삭제한다(슬라이드 연쇄 삭제).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |

### `set_service_theme` — 예배 테마 바꾸기  _(수정·삭제)_

예배 순서의 테마와 커스텀 색을 설정한다. overrides={background?, accent?}로 배경/메인색을 덮어쓴다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `theme_id` | string |  |  |  |
| `overrides` | undefined |  |  | { background?, accent? } 객체 — 생략 시 유지, null이면 초기화 |
| `base_rev` | integer |  |  | 내가 본 이 예배의 rev(낙관적 잠금). 다르면 CONFLICT — 생략하면 검사 안 함 |

### `set_service_transition` — 예배 전환 효과 바꾸기  _(수정·삭제)_

발표 전환 효과를 설정한다: none(없음) | fade | slide.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `transition` | string (none\|fade\|slide) | ✔ |  |  |
| `base_rev` | integer |  |  | 내가 본 이 예배의 rev(낙관적 잠금). 다르면 CONFLICT — 생략하면 검사 안 함 |

### `export_service` — 예배 JSON으로 내보내기  _(읽기 · 원격 MCP 비노출)_

예배 순서 전체를 공유용 JSON(worship-service/v2)으로 내보낸다. 슬라이드·테마 커스텀·전환과 첨부 이미지(assets, base64)까지 포함해 다른 머신에서도 그대로 재현된다. assets=false면 이미지 제외(가벼움).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `assets` | boolean |  | `true` | 첨부 이미지 파일을 함께 내보낼지 |

### `import_service` — 예배 JSON 가져오기  _(추가)_

공유용 JSON(worship-service/v2)을 받아 새 예배 순서로 가져온다. get_service_snapshots의 payload를 넘기면 그 시점의 예배가 새 예배로 되살아난다. 첨부(assets base64)가 든 예배 파일은 설치판에서만 받는다 — 클라우드에는 .lyra·예배 파일 가져오기가 없고, 이미 올라간 /uploads 주소를 그대로 쓴다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `payload` | object | ✔ |  | worship-service/v2 객체 |
| `title` | string |  |  | 가져올 제목(생략 시 payload 제목 사용) |

## 슬라이드(Slide)

### `add_slide` — 슬라이드 추가  _(추가)_

예배 순서에 슬라이드 하나를 추가한다. elements(요소 배열)/background/transition은 선택. position 생략 시 맨 끝.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `elements` | array |  |  | 요소 배열 (text/shape/image/bible/hymn/reading) |
| `background` | object |  |  | null이면 테마 기본 배경 |
| `transition` | string |  | `"fade"` |  |
| `position` | integer |  |  |  |

### `update_slide` — 슬라이드 고치기  _(수정·삭제)_

슬라이드 필드를 수정한다. fields에 elements/background/transition/hidden 일부. base_rev를 주면 그 버전일 때만 고친다(아니면 CONFLICT).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `slide_id` | string | ✔ |  |  |
| `fields` | object | ✔ |  |  |
| `base_rev` | integer |  |  | 내가 본 이 슬라이드의 rev(낙관적 잠금). 지금 rev와 다르면 CONFLICT — 생략하면 검사 안 함 |

### `set_slide_elements` — 슬라이드 요소 전체 바꾸기  _(수정·삭제)_

슬라이드의 요소 배열 전체를 설정한다. base_rev를 주면 그 버전일 때만 쓴다(다른 곳에서 먼저 고쳤으면 CONFLICT — 남의 변경을 통째로 덮어쓰지 않게).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `slide_id` | string | ✔ |  |  |
| `elements` | array | ✔ |  |  |
| `base_rev` | integer |  |  | 내가 본 이 슬라이드의 rev(낙관적 잠금). 지금 rev와 다르면 CONFLICT — 생략하면 검사 안 함 |

### `set_slide_background` — 슬라이드 배경 바꾸기  _(수정·삭제)_

슬라이드 배경을 설정한다. null이면 테마 기본. slide_ids로 여러 장에 같은 배경을 한 번에 적용할 수 있다(가사 슬라이드 여러 장에 같은 배경 영상을 까는 용도). 발표 화면은 연속된 슬라이드의 배경 영상/GIF가 같으면 되감지 않고 이어서 재생한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `slide_id` | string |  |  | 대상 슬라이드 하나 |
| `slide_ids` | array[string] |  |  | 여러 슬라이드에 같은 배경 적용 |
| `background` | object |  |  | 배경 객체(color/gradient/image/video). 생략·null이면 테마 기본 |
| `base_rev` | integer |  |  | 내가 본 이 슬라이드의 rev(낙관적 잠금). 지금 rev와 다르면 CONFLICT — 생략하면 검사 안 함 |
| `base_revs` | object |  |  | 여러 장일 때 { slide_id: rev } — 하나라도 다르면 아무것도 안 바꾸고 CONFLICT(어긋난 장을 모두 알려 준다) |

### `set_slide_hidden` — 슬라이드 숨기기·보이기  _(수정·삭제)_

슬라이드를 발표에서 숨김/보임 설정한다. 숨긴 슬라이드는 발표 이동 시 건너뛰지만 편집기엔 남는다. slide_ids로 여러 장을 한 번에(한 트랜잭션) 바꿀 수 있다 — base_revs가 하나라도 낡으면 아무것도 안 바꾸고 CONFLICT(어긋난 장 전부를 알려 준다).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `slide_id` | string |  |  | 대상 슬라이드 하나 |
| `slide_ids` | array[string] |  |  | 여러 장을 한 번에(한 트랜잭션 · 알림 한 번) 숨기기·보이기 |
| `hidden` | boolean | ✔ |  |  |
| `base_rev` | integer |  |  | 내가 본 이 슬라이드의 rev(낙관적 잠금). 지금 rev와 다르면 CONFLICT — 생략하면 검사 안 함 |
| `base_revs` | object |  |  | 여러 장일 때 { slide_id: rev } — 하나라도 다르면 아무것도 안 바꾸고 CONFLICT(어긋난 장을 모두 알려 준다) |

### `reorder_slides` — 슬라이드 순서 바꾸기  _(수정·삭제)_

예배 순서 내 슬라이드 순서를 명시한 ID 배열대로 재배열한다. strict=true면 배열이 지금 이 예배의 슬라이드 전체와 정확히 같은 집합일 때만 바꾼다(그 사이 누가 장을 더하거나 지웠으면 CONFLICT).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `ordered_slide_ids` | array[string] | ✔ |  |  |
| `strict` | boolean |  | `false` | 지금 슬라이드 집합과 다르면 CONFLICT(편집기가 쓴다) |

### `remove_slide` — 슬라이드 삭제  _(수정·삭제)_

슬라이드를 삭제하고 뒤 슬라이드들의 순서를 메운다. base_rev를 주면 그 버전일 때만 지운다(그 사이 남이 고친 슬라이드를 모르고 지우지 않게). slide_ids로 여러 장을 한 번에(한 트랜잭션) 지울 수 있다 — base_revs가 하나라도 낡으면 아무것도 안 지우고 CONFLICT(이미 지워진 장은 건너뛴다). 자동화 역할(주보 봇)은 자기가 만든 예배에서만 지울 수 있다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `slide_id` | string |  |  |  |
| `slide_ids` | array[string] |  |  | 여러 장을 한 번에(한 트랜잭션 · 알림 한 번) 지우기 |
| `base_rev` | integer |  |  | 내가 본 이 슬라이드의 rev(낙관적 잠금). 지금 rev와 다르면 CONFLICT — 생략하면 검사 안 함 |
| `base_revs` | object |  |  | 여러 장일 때 { slide_id: rev } — 하나라도 다르면 아무것도 안 바꾸고 CONFLICT(어긋난 장을 모두 알려 준다) |

### `restore_slides` — 슬라이드 되돌리기(실행 취소)  _(수정·삭제 · 원격 MCP 비노출)_

실행 취소/다시 실행용 — **이 편집기가 바꾼 슬라이드만** 되돌린다(예배 전체를 덮어쓰지 않는다). ops = [{op:'update', slide_id, base_rev, slide:{elements,background,transition,hidden}} | {op:'delete', slide_id, base_rev} | {op:'insert', slide:{id,elements,background,transition,hidden}, position, prev_rev}], order = {expect:[지금 순서 id…], ids:[바꿀 순서 id…]}(순서만 바꾼 작업을 되돌릴 때). base_rev는 그 편집기가 남긴 버전 — 하나라도 지금과 다르면(남이 그 뒤에 고쳤으면) **아무것도 바꾸지 않고** CONFLICT.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `ops` | array[object] | ✔ |  |  |
| `order` | object |  |  | { expect: [ids], ids: [ids] } |

### `set_service_slides` — 예배 슬라이드 통째로 바꾸기  _(수정·삭제 · 원격 MCP 비노출)_

예배의 슬라이드 전체를 주어진 배열로 교체한다(id·순서·hidden 보존). ⚠️ 그 사이 다른 곳에서 바꾼 것까지 통째로 덮어쓴다 — 편집기 실행 취소는 더 이상 이걸 쓰지 않는다(restore_slides 참고). 남아 있던 id는 rev를 이어 올린다(낡은 base_rev가 우연히 맞지 않게).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `slides` | array | ✔ |  |  |

## 콘텐츠 슬라이드 생성 (고가치)

### `add_bible_slides` — 성경 본문 슬라이드 추가  _(추가)_

성경 본문(책/장/절 범위)을 예배 순서에 추가한다. 절 수에 따라 자동 분할되고 성경 템플릿 디자인이 적용된다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `book` | string | ✔ |  | 책 이름 또는 약칭 (예: 요한복음, 요) |
| `chapter` | integer | ✔ |  |  |
| `verse_start` | integer | ✔ |  |  |
| `verse_end` | integer | ✔ |  |  |
| `layout` | string (auto\|one-per-verse\|all-in-one) |  | `"auto"` |  |

### `add_hymn_slides` — 찬송가 슬라이드 추가  _(추가)_

찬송가 번호를 받아 가사 슬라이드를 예배 순서에 추가한다(찬송가 템플릿 디자인 적용).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `number` | integer | ✔ |  | 찬송가 번호 |
| `verse_nos` | array[integer] |  |  | 표시할 절 번호(생략 시 전체) |
| `lines_per_slide` | integer |  | `4` |  |

### `add_reading_slides` — 교독문 슬라이드 추가  _(추가)_

교독문 번호를 받아 교독문 슬라이드를 예배 순서에 추가한다(교독문 템플릿 디자인 적용).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `number` | integer | ✔ |  | 교독문 번호 |
| `segments_per_slide` | integer |  | `2` |  |

### `add_praise_slides` — 찬양 가사 슬라이드 추가(직접 입력)  _(추가)_

찬양팀 찬양 가사를 구조화된 sections로 받아 예배 순서에 슬라이드로 추가한다. sections=[{label, lines:[...]}]. 지저분한 가사 해석은 호출자(LLM)가 담당한다(내부 파서 없음).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `title` | string | ✔ |  |  |
| `sections` | array[object] | ✔ |  |  |
| `lines_per_slide` | integer |  | `2` |  |

### `add_announcement_slide` — 광고 슬라이드 추가  _(추가)_

광고 항목 배열을 받아 광고 슬라이드를 예배 순서에 추가한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `items` | array[string] | ✔ |  |  |
| `title` | string |  | `"광고"` |  |

## 템플릿(Template)

### `list_templates` — 템플릿 목록  _(읽기)_

모든 템플릿(기본 슬라이드 종류 + 커스텀 디자인)을 반환한다. 기본 종류가 먼저. spec(배경·요소 배치)까지 함께 주므로 어떤 서식으로 만들어지는지 미리 알 수 있다.

_(입력 없음)_

### `get_template` — 템플릿 보기  _(읽기)_

템플릿 하나를 params_schema·spec(요소 배치)까지 포함해 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `template_id` | string | ✔ |  |  |

### `save_template` — 템플릿으로 저장  _(추가)_

슬라이드 디자인(background + elements)을 새 커스텀 디자인 템플릿으로 저장한다. 가사·성경 등 내용을 채우는 요소(bind/콘텐츠 요소)가 있으면 입력칸(params_schema)을 자동으로 만들고 지난 내용은 비운다 → 다음엔 가사만 넣으면 같은 디자인으로 여러 장이 생성된다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `name` | string | ✔ |  |  |
| `slide` | object | ✔ |  | { background?, elements } |
| `description` | string |  | `""` |  |
| `keep_content` | boolean |  | `false` | true면 내용까지 그대로 굳혀서 저장(입력칸 없음) |

### `apply_template` — 템플릿으로 슬라이드 추가  _(추가)_

템플릿에서 슬라이드를 예배 순서에 추가한다. 기본 종류는 params(책·장·절, 가사 등)로 내용을 채우고 긴 내용은 자동 분할된다. style을 주면 이번에 추가하는 본문 요소의 서식(글꼴·크기·색·정렬·위치)만 덮어쓴다 — 템플릿은 그대로 두고 곡마다 다르게 하고 싶을 때 쓴다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `template_id` | string | ✔ |  |  |
| `service_id` | string | ✔ |  |  |
| `params` | object |  |  |  |
| `position` | integer |  |  |  |
| `style` | object |  |  | 본문 요소 서식 덮어쓰기: { font?, size?, color?, align?, valign?, weight?, line_height?, x?, y?, w?, h?, opacity? } |

### `update_template` — 템플릿 고치기  _(수정·삭제)_

템플릿 수정. 기본 종류는 디자인(요소 배치·스타일)만 저장(내용 스냅샷 제거), 커스텀은 전체. reset=true면 기본 종류 초기화.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `template_id` | string | ✔ |  |  |
| `name` | string |  |  |  |
| `slide` | object |  |  |  |
| `reset` | boolean |  |  |  |

### `delete_template` — 템플릿 삭제  _(관리)_

커스텀 디자인 템플릿을 삭제한다. 기본 슬라이드 종류는 삭제 불가(초기화만 가능).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `template_id` | string | ✔ |  |  |

### `reset_templates` — 기본 템플릿 초기화  _(관리)_

기본 슬라이드 종류(builtin 템플릿)가 비었거나 일부 빠졌을 때 다시 시드한다(멱등). 커스텀 템플릿은 건드리지 않는다. 템플릿이 0개면 아무것도 추가할 수 없으므로 복구용으로 쓴다.

_(입력 없음)_

## 미디어 · 임포트

### `upload_media` — 미디어 올리기(base64)  _(추가 · 원격 MCP 비노출)_

미디어 파일(영상/이미지)을 base64로 받아 저장하고 url을 반환한다. 브라우저 업로드는 POST /api/upload(멀티파트)를 쓴다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `filename` | string | ✔ |  | 원본 파일명(확장자 포함) |
| `data_base64` | string | ✔ |  | 파일 내용 base64 |

### `import_pdf` — PPT·PDF·이미지 가져오기  _(설치판 전용 · 쓰기)_

PPT(.pptx/.ppt/.odp)·PDF·이미지 파일(서버 경로)을 페이지별 이미지 슬라이드로 예배 순서에 추가한다. 라이브러리 검색 결과 가져오기에도 사용. 브라우저 업로드는 POST /api/import.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `path` | string | ✔ |  | 서버의 PDF/이미지 파일 경로 |
| `position` | integer |  |  | 삽입 시작 위치(생략 시 맨 끝) |

### `set_video_background` — 영상 배경 깔기  _(수정·삭제)_

슬라이드 배경을 영상으로 설정한다(자동재생·음소거·반복 기본). 영상 위에 content 텍스트가 올라간다. slide_ids로 여러 장에 같은 영상을 한 번에 깔 수 있고, 연속된 슬라이드가 같은 영상이면 발표 중 되감지 않고 이어서 재생된다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `slide_id` | string |  |  |  |
| `slide_ids` | array[string] |  |  | 여러 슬라이드에 같은 영상 배경 적용 |
| `url` | string | ✔ |  | 영상 URL (예: /uploads/xxx.mp4) |
| `loop` | boolean |  | `true` |  |
| `muted` | boolean |  | `true` |  |
| `overlay_dim` | number |  | `0.4` | 가독성용 어둡게(0~1) |
| `playback_rate` | number |  |  |  |

## PPT 라이브러리

### `get_library_dir` — PPT 라이브러리 폴더 보기  _(설치판 전용 · 읽기 전용)_

지정된 PPT 라이브러리 폴더 경로와 색인된 파일 수를 반환한다.

_(입력 없음)_

### `set_library_dir` — PPT 라이브러리 폴더 지정  _(설치판 전용 · 쓰기)_

PPT 라이브러리 폴더(서버 절대경로)를 설정한다. 이후 index_library로 색인한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `path` | string | ✔ |  | 폴더 절대경로 |

### `index_library` — PPT 라이브러리 색인  _(설치판 전용 · 쓰기)_

라이브러리 폴더를 재귀 탐색해 PPT/PDF를 색인한다(파일명+내용). 변경된 파일만 다시 추출한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `refresh` | boolean |  | `false` | true면 강제 재색인 |

### `search_library` — PPT 라이브러리 검색  _(설치판 전용 · 읽기 전용)_

색인된 라이브러리에서 파일명·내용을 부분 문자열로 검색한다. 결과에 매치 스니펫 포함.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `query` | string | ✔ |  |  |
| `limit` | integer |  | `40` |  |

## 테마 · 폰트

### `list_fonts` — 글꼴 목록  _(읽기)_

사용 가능한 self-host 웹폰트 목록을 반환한다. 각 항목의 family를 요소 font 또는 서비스 기본 글꼴로 지정한다.

_(입력 없음)_

## 발표 제어

### `get_presentation_state` — 발표 상태 보기  _(읽기)_

발표 상태를 반환한다: 발표 중인 예배(service_id)·슬라이드 인덱스·블랙아웃·세션 이름·누가·언제 시작했나·마지막 조작 + seq·epoch. 발표 세션이 여럿일 수 있다(예: 기본·교육관) — session을 주면 그 세션, 생략하면 기본 세션. sessions: true면 열려 있는 세션 목록(세션마다 이름·예배·장·발표 화면이 붙어 있나(live)·마지막으로 넘긴 사람)도 함께 준다. 없는(끝난) 세션이면 NOT_FOUND.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `session` | string |  |  | 발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다) |
| `sessions` | boolean |  |  | true면 열려 있는 발표 세션 목록(sessions[])도 함께 |

### `present_start` — 발표 시작  _(수정·삭제 · 원격 MCP 비노출)_

발표 세션을 시작한다(▶ 발표). 그 세션의 발표 화면이 이 예배를 띄운다. 이미 같은 예배를 발표 중이면 위치를 그대로 둔다 (발표 창을 하나 더 열어도 1장으로 돌아가지 않는다). 다른 예배면 그 예배의 첫 장(page_index를 주면 그 장)부터 새로 시작. session을 생략하면 기본 세션. 없는 session id를 주면 그 id로 새 세션을 만든다(name = 세션 이름, 예: 교육관). 편집기에서 예배를 열거나 바꾸는 것은 발표에 영향을 주지 않는다 — 발표할 예배를 바꾸는 곳은 여기뿐이다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `page_index` | integer |  |  | 시작할 장(0-base). 생략하면 새 시작은 첫 장, 같은 예배면 지금 위치 |
| `session` | string |  |  | 발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다) |
| `name` | string |  |  | 새 세션을 만들 때 이름(30자까지). 이미 있는 세션의 이름은 바꾸지 않는다(present_session_rename) |
| `nonce` | integer |  |  | 보낸 쪽 요청 번호(에코에 그대로 실린다) |

### `present_goto` — 발표 장 이동  _(수정·삭제 · 원격 MCP 비노출)_

발표 화면을 특정 슬라이드로 이동한다. page_index는 서비스 전체 슬라이드의 0-base 순번. blackout을 주면 그 상태로 맞추고(생략 시 해제), 발표 화면이 서버 재시작 뒤 자기 위치를 되돌려줄 때 쓴다. service_id가 그 세션에서 발표 중인 예배와 다르면 그 예배로 새로 시작한다(편집기는 먼저 확인을 받는다). session을 생략하면 기본 세션. 없는(끝난) 세션이면 NOT_FOUND — 발표 화면이 자기 세션을 되살릴 때만 restore: true(+ name).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `page_index` | integer | ✔ |  | 전체 슬라이드 기준 0-base 인덱스 |
| `service_id` | string |  |  | 발표할 서비스(생략 시 현재 유지) |
| `blackout` | boolean |  |  | 블랙아웃 상태(생략 시 해제) |
| `session` | string |  |  | 발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다) |
| `restore` | boolean |  |  | 세션이 없으면 이 id로 되살린다(발표 화면이 서버 재시작·저절로 끝남 뒤 자기 위치를 돌려줄 때) |
| `name` | string |  |  | restore로 되살릴 때의 세션 이름 |
| `nonce` | integer |  |  | 보낸 쪽 요청 번호(에코에 그대로 실린다) |

### `present_blackout` — 발표 화면 끄기·켜기  _(수정·삭제 · 원격 MCP 비노출)_

발표 화면을 검은 화면으로 전환/해제한다. session을 생략하면 기본 세션.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `on` | boolean | ✔ | `true` |  |
| `session` | string |  |  | 발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다) |
| `nonce` | integer |  |  | 보낸 쪽 요청 번호(에코에 그대로 실린다) |

### `present_reload` — 발표 화면 새로 고침  _(수정·삭제 · 원격 MCP 비노출)_

발표 화면에 콘텐츠 새로고침을 지시한다(편집 후 반영). 발표할 예배는 바꾸지 않는다. session을 주면 그 세션만, service_id를 주면 그 예배를 띄운 세션 모두, 둘 다 없으면 기본 세션.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `session` | string |  |  | 발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다) |
| `service_id` | string |  |  | 이 예배를 발표 중인 세션 모두 |

### `present_session_rename` — 발표 세션 이름 바꾸기  _(수정·삭제 · 원격 MCP 비노출)_

발표 세션의 이름을 바꾼다(예: 기본 → 본당). 30자까지. 발표 화면의 창 제목·안내에 보인다(화면 출력에는 나오지 않는다).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `session` | string |  |  | 발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다) |
| `name` | string | ✔ |  |  |

### `present_session_end` — 발표 세션 끝내기  _(수정·삭제 · 원격 MCP 비노출)_

발표 세션을 끝낸다. 그 세션에 붙은 발표 화면은 지금 화면을 그대로 두고 혼자 넘긴다(리모컨·편집기는 더 이상 닿지 않는다). 기본 세션은 지우지 않고 비운다(이름은 남는다). 발표 화면이 붙어 있지 않은 세션은 12시간 넘게 조작이 없으면 저절로 끝난다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `session` | string |  |  | 발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다) |

## 시스템

### `whoami` — 나는 누구로 보이나  _(읽기)_

지금 이 도구를 부르는 쪽(actor)이 누구로 보이는지 돌려준다: 종류(local·user·bot)·id·역할·경로(http·cli·mcp)·클라이언트, 슬라이드에 남는 이름(updated_by), 읽기 전용 모드 여부, 클라우드면 로그인 서비스(Access 팀 주소 — 편집기 로그아웃이 쓴다)와 사람의 로그인이 끝나는 때(auth_expires_at · auth_expires_in 초). 무인 작업을 시작하기 전 점검용.

_(입력 없음)_

### `list_network_addresses` — 접속 주소 보기  _(설치판 전용 · 읽기 전용)_

이 서버 머신의 LAN IPv4 주소 목록을 반환한다. 같은 네트워크의 다른 기기에서 접속 주소를 만들 때 쓴다.

_(입력 없음)_

## 기타

### `add_bible_ref_slides` — 성구 목록으로 슬라이드 추가  _(추가)_

성경 참조(자유 텍스트 text 또는 구조화된 refs)를 성경 본문 슬라이드로 예배 순서에 추가한다. 성경 템플릿 디자인·자동 분할 적용. 주보 PDF는 먼저 extract_bible_refs_from_pdf로 참조를 얻어 넘긴다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `text` | string |  |  | 성경 참조 문자열(예: '요 3:16-18, 롬 8:1'). refs가 없을 때 파싱. |
| `refs` | array[object] |  |  | 구조화된 참조 배열(parse_bible_refs 결과). 있으면 text 대신 사용. |
| `layout` | string (auto\|one-per-verse\|all-in-one) |  | `"auto"` |  |
| `position` | integer |  |  | 삽입 시작 위치(생략 시 맨 끝) |

### `add_element_to_slides` — 여러 장에 요소 추가  _(추가)_

같은 요소(로고 이미지·문구 등)를 여러 슬라이드에 한 번에 추가한다. element는 add_slide의 요소와 같은 모양 {type,x,y,w,h,...}. 같은 것이 이미 있는 슬라이드는 건너뛴다(bind 이름 / 같은 종류+url / 같은 종류+글자로 판정) → 두 번 돌려도 겹치지 않는다. skip_existing=false면 그래도 추가한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `slide_ids` | array[string] |  |  |  |
| `service_id` | string |  |  |  |
| `element` | object | ✔ |  | 추가할 요소 (예: {"type":"image","url":"/uploads/logo.png","x":0.86,"y":0.04,"w":0.1,"h":0.1}) |
| `skip_existing` | boolean |  | `true` | 같은 역할의 요소가 이미 있으면 건너뛴다 |

### `add_image_slides` — 이미지 슬라이드 추가  _(추가)_

이미 올린 이미지 url들을 순서대로 이미지 슬라이드(검은 배경 + 꽉 찬 이미지)로 추가한다. PDF·악보 스캔을 장마다 넣을 때 쓴다. 한 트랜잭션으로 넣고 알림은 한 번.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `urls` | array[string] | ✔ |  | /uploads/… 이미지 주소(순서대로) |
| `position` | integer |  |  | 삽입 시작 위치(생략 시 맨 끝) |

### `add_song_slides` — 찬양 가사 슬라이드 추가(가사 DB)  _(추가)_

추출해 둔 찬양 가사(song_id)를 예배 순서에 가사 슬라이드로 추가한다. 기본은 원본 PPT의 장 나눔을 그대로 재현하고, keep_pages=false면 lines_per_slide로 다시 나눈다. template_id로 디자인(내가 만든 가사 템플릿 등)을 고를 수 있고 style로 이번만 서식을 덮어쓸 수 있다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `song_id` | integer | ✔ |  | search_song / list_songs 로 찾은 곡 id |
| `template_id` | string |  | `"builtin-praise"` | 가사 디자인 템플릿 |
| `keep_pages` | boolean |  | `true` | 원본 PPT의 장 나눔 유지 |
| `lines_per_slide` | integer |  | `2` | keep_pages=false일 때 한 장에 담을 줄 수 |
| `position` | integer |  |  |  |
| `style` | object |  |  | 본문 서식 덮어쓰기 (apply_template의 style과 동일) |

### `add_track` — 사운드 트랙 추가  _(추가)_

예배에 사운드 트랙을 추가한다. url은 업로드된 오디오(/uploads/…)나 외부 주소. start_slide_id부터 end_slide_id까지(생략 시 예배 끝까지) 발표 중 계속 재생된다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `url` | string | ✔ |  | 오디오 URL (예: /uploads/xxx.mp3) |
| `name` | string |  |  | 표시 이름(생략 시 파일명) |
| `start_slide_id` | string |  |  | 재생 시작 슬라이드(생략 시 첫 슬라이드) |
| `end_slide_id` | string |  |  | 재생 끝 슬라이드(생략·null이면 예배 끝까지) |
| `loop` | boolean |  | `true` |  |
| `volume` | number |  | `0.8` | 0~1 |
| `fade_in` | number |  | `0.15` | 시작 페이드 시간(초). 0.15=바로 들림, 크게 주면 서서히 커진다 |
| `play_start` | number |  |  | 파일 안 재생 시작 지점(초). 생략·null = 처음부터 |
| `play_end` | number |  |  | 파일 안 재생 끝 지점(초). 생략·null = 파일 끝까지(반복이면 시작 지점으로 돌아간다) |

### `apply_update` — 업데이트 설치  _(설치판 전용 · 쓰기)_

새 버전을 내려받아 실행파일을 교체한다. 받은 파일은 릴리스의 checksums.txt와 SHA256을 대조해 검증하며, 대조할 수 없으면 중단한다. 교체 후에는 Lyra를 다시 시작해야 한다. 예배·업로드 자료(data 폴더)는 건드리지 않는다.

_(입력 없음)_

### `check_environment` — 설치 상태 점검(외부 도구·콘텐츠)  _(설치판 전용 · 읽기 전용)_

실행 환경 점검 — 필수 모듈(pdfjs-dist·fflate)·선택 외부 프로그램(LibreOffice·poppler·cwebp·ffmpeg) 탐지 결과 + 콘텐츠(성경·찬송가·교독문) 등록 상태를 반환한다. 다른 PC로 옮긴 뒤 기능이 안 될 때 원인 확인용.

_(입력 없음)_

### `check_update` — 업데이트 확인  _(설치판 전용 · 읽기 전용)_

새 버전이 나왔는지 GitHub Releases에서 확인한다(내려받지는 않는다). 개발 모드(소스 실행)에서는 확인하지 않는다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `force` | boolean |  | `false` | 캐시를 무시하고 지금 다시 확인 |

### `cloud_mirror_status` — 클라우드 사본 상태  _(설치판 전용 · 읽기 전용 · 원격 MCP 비노출)_

이 설치판이 클라우드에 닿도록 설정됐는지(설정 파일 위치·주소 — 토큰 값은 보이지 않는다)와, 지금까지 받은 클라우드 사본 목록.

_(입력 없음)_

### `content_status` — 콘텐츠 등록 상태 보기  _(읽기)_

성경·찬송가·교독문·찬양 가사가 DB에 등록돼 있는지, 원본(data/source/*.json)이 있는지, 등록에 실패했다면 그 이유를 반환한다.

_(입력 없음)_

### `copy_slide_style` — 슬라이드 서식 복사  _(수정·삭제)_

한 슬라이드의 서식(글꼴·크기·색·정렬·위치)을 다른 슬라이드들의 같은 역할 요소에 복사한다. 내용은 그대로 두고 서식만 바뀐다 — 가사 한 장을 원하는 대로 꾸민 뒤 나머지 장에 퍼뜨릴 때 쓴다. 요소는 bind(가사 등)·콘텐츠 종류·등장순서로 짝지어진다. include_background=true면 배경도 함께 복사.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `source_slide_id` | string | ✔ |  | 서식을 가져올 슬라이드 |
| `target_slide_ids` | array[string] | ✔ |  | 서식을 입힐 슬라이드들 |
| `include_background` | boolean |  | `false` |  |
| `fields` | array[string] |  |  | 복사할 서식 필드(생략 시 전부): font, size, color, align, valign, weight, line_height, x, y, w, h, opacity |

### `delete_song` — 찬양 가사 삭제  _(관리)_

찬양 가사를 목록에서 삭제한다(DB + 원본 파일). 원본 PPT 파일은 건드리지 않는다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `song_id` | integer | ✔ |  |  |

### `export_review_pdf` — 리뷰용 PDF 내보내기  _(설치판 전용 · 읽기 전용)_

예배의 슬라이드를 PDF 한 파일로 내보낸다(준비 중 자료를 공유·리뷰받을 때). 각 장 오른쪽 아래에 번호가 찍혀 리뷰어가 '12번 오타'처럼 지목할 수 있다. 휴대폰·PC 어디서나 별도 앱 없이 열린다. 이미지 내보내기와 달리 poppler가 필요 없고 크롬만 있으면 된다. 저장소 exports/<이름>.pdf 에 저장되고 그 키(key)를 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  | 대상 예배 ID |
| `slide_ids` | array[string] |  |  | 이 슬라이드들만 내보내기(생략=전장) |
| `include_hidden` | boolean |  | `false` | 발표에서 숨긴 슬라이드도 포함 |
| `numbers` | boolean |  | `true` | 각 장에 슬라이드 번호 표시(리뷰어가 지목할 수단) |

### `export_service_package` — 예배 패키지(.lyra) 만들기  _(읽기 · 원격 MCP 비노출)_

예배 하나를 .lyra 패키지(zip) 파일로 내보낸다. 배경 영상·이미지·음악을 파일 그대로 담아 base64 JSON보다 작고 메모리를 쓰지 않는다. include_assets=false면 **첨부를 빼고 참조만** 담는다 — 받는 쪽에 같은 파일이 이미 있을 때(매주 같은 배경 영상) 수백 MB가 수십 KB가 된다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `include_assets` | boolean |  | `true` | false면 첨부 파일을 빼고 참조만 담는다 |

### `export_slide_images` — 슬라이드 이미지로 내보내기  _(설치판 전용 · 읽기 전용)_

예배의 슬라이드를 이미지 파일(WebP 우선, cwebp 없으면 PNG)로 내보낸다. slide_ids를 주면 그 슬라이드들만. 결과는 저장소 exports/<이름>/001.webp … 에 저장되고 그 키(key)와 파일 목록을 반환한다. 렌더는 헤드리스 크롬이 담당(설치 필요).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  | 대상 예배 ID |
| `slide_ids` | array[string] |  |  | 이 슬라이드들만 내보내기(생략=전장) |
| `include_hidden` | boolean |  | `false` | 발표에서 숨긴 슬라이드도 포함 |
| `format` | string (webp\|png) |  | `"webp"` | webp=용량 작음(cwebp 필요), png=항상 가능 |

### `extract_bible_refs_from_pdf` — 주보 PDF에서 성구 뽑기  _(설치판 전용 · 읽기 전용)_

PDF(서버 경로)에서 빨강으로 표기된 성구를 추출해 참조 배열로 반환한다(슬라이드 생성 없이 조회만). 주 본문(제목의 요6:1-15 등)을 문맥으로 절만 있는 참조도 해석. 브라우저 업로드는 POST /api/bible-refs/extract.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `path` | string | ✔ |  | 서버의 PDF 파일 경로 |

### `get_song` — 찬양 가사 가져오기  _(읽기)_

찬양 곡 id로 제목과 장별 가사(lyrics = 원본 PPT의 슬라이드 나눔 그대로)를 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `song_id` | integer | ✔ |  |  |

### `get_song_text` — 찬양 가사 글자로 보기  _(읽기)_

찬양 가사를 '빈 줄 = 장 구분' 텍스트로 반환한다(편집·복사용).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `song_id` | integer | ✔ |  |  |

### `get_version` — 버전 보기  _(설치판 전용 · 읽기 전용)_

지금 실행 중인 Lyra의 버전과 실행 방식(배포판/개발 모드)을 반환한다.

_(입력 없음)_

### `get_video_poster` — 영상 대표 프레임  _(설치판 전용 · 읽기 전용)_

영상의 대표 프레임을 정지 이미지로 뽑아 url을 반환한다(기본=중간 지점, seconds로 지정 가능). 이미지로 내보낼 때 배경 영상을 그리는 데 쓴다. 결과는 캐시된다. ffmpeg이 필요하다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `url` | string | ✔ |  | /uploads/… URL 또는 서버 파일 절대경로 |
| `seconds` | number |  |  | 뽑을 지점(초). 생략하면 영상 중간 |

### `import_service_package` — 예배 패키지(.lyra) 파일 가져오기  _(설치판 전용 · 쓰기)_

예배 패키지(.lyra) 또는 예배 JSON 파일을 읽어 새 예배로 가져온다. 첨부는 uploads에 같은 이름이 이미 있으면 재사용하고(디스크 절약), 패키지에 없으면 무엇이 빠졌는지 알려주되 나머지는 정상 가져온다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `path` | string | ✔ |  | 서버의 .lyra 또는 .json 파일 경로 |
| `title` | string |  |  | 가져올 제목(생략 시 패키지 제목) |

### `list_backgrounds` — 저장한 배경 목록  _(읽기)_

저장해 둔 배경 목록을 반환한다(가사 뒤에 까는 루프 영상 등 자주 쓰는 배경).

_(입력 없음)_

### `list_element_keys` — 여러 장에 걸친 요소 목록  _(읽기)_

여러 슬라이드에 걸쳐 있는 '같은 역할의 요소'를 훑어 목록으로 돌려준다. 각 항목의 key를 update_elements·remove_elements에 그대로 넘기면 그 요소만 한 번에 고칠 수 있다. 어떤 요소가 몇 장에 있는지 먼저 확인할 때 쓴다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string |  |  | 예배 전체를 훑는다 |
| `slide_ids` | array[string] |  |  | 이 슬라이드들만(생략=예배 전체) |

### `list_library_files` — PPT 라이브러리 파일 목록  _(설치판 전용 · 읽기 전용)_

색인된 라이브러리에서 (선택한 폴더 dir 아래의) 변환 대상 PPT/PDF 목록과 캐시 여부를 반환한다. 미리 변환할 폴더 확인용.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `dir` | string |  |  | 폴더 경로(라이브러리 하위 절대경로). 생략 시 전체. |

### `list_songs` — 찬양 목록  _(읽기)_

추출된 찬양 곡 목록(제목순). 전체 목록을 훑어볼 때 쓴다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `limit` | integer |  | `500` |  |
| `offset` | integer |  | `0` |  |

### `list_tracks` — 사운드 트랙 목록  _(읽기)_

예배의 사운드 트랙 목록을 반환한다. 각 트랙은 시작~끝 슬라이드 구간 동안 발표 화면에서 재생된다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |

### `make_loop_video` — 루프 영상 굽기  _(설치판 전용 · 쓰기)_

영상을 매끄럽게 반복되는(루프용) 영상으로 변환해 새 파일로 저장하고 url을 반환한다. mode=crossfade(기본, 끝과 시작을 디졸브로 겹침 · 물·구름 같은 배경에 자연스러움) 또는 pingpong(정방향+역방향 · 이음새 완전 일치, 길이 2배). 출력은 H.264 무음이라 어느 PC에서도 재생된다. ffmpeg이 필요하다(없으면 설치 안내).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `url` | string | ✔ |  | 업로드된 영상 URL (예: /uploads/xxx.mp4) 또는 서버의 파일 절대경로 |
| `mode` | string (crossfade\|pingpong) |  | `"crossfade"` |  |
| `seconds` | number |  | `1.5` | crossfade일 때 겹칠 시간(초). 영상 길이의 1/3로 제한됨 |

### `parse_bible_refs` — 성구 표기 해석  _(읽기)_

자유 텍스트(예: '요 3:16-18, 롬 8:1')를 구조화된 성경 참조 배열로 파싱한다. 문맥(직전 책/장)을 추적해 '18', '16절' 같은 부분 참조도 해석. 슬라이드 생성 전 미리보기용.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `text` | string | ✔ |  | 성경 참조 문자열 |

### `prerender_library` — PPT 라이브러리 미리 굽기  _(설치판 전용 · 쓰기)_

라이브러리 PPT/PDF를 미리 이미지로 변환해 캐시한다 → 이후 가져오기가 즉시. dir(폴더) 지정 시 그 폴더 아래 전체, paths(파일 경로 배열) 지정 시 그 파일만, 둘 다 없으면 색인된 전체(오래 걸릴 수 있음). 이미 캐시된 신선한 파일은 건너뛴다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `dir` | string |  |  | 미리 변환할 폴더 경로(라이브러리 하위). 그 아래 PPT/PDF 전체 대상. |
| `paths` | array[string] |  |  | 미리 변환할 파일 경로 배열 |
| `force` | boolean |  | `false` | true면 이미 캐시돼 있어도 다시 변환 |

### `present_media` — 발표 중 영상·음원 위치 옮기기·멈춤·재생  _(수정·삭제 · 원격 MCP 비노출)_

발표 중인 세션의 발표 화면 모두에서 지금 장의 영상(영상 요소·소리 켠 배경 영상) 또는 재생 중인 사운드 트랙을 옮기거나(seek, t = 초) 멈추거나(pause) 다시 튼다(play). 위치는 그 영상·트랙의 재생 구간(play_start~play_end) 안으로 맞춰진다. key는 발표 화면이 알린 대상("t:<트랙 id>" · "v:<장 id>:<번째>" · "bg:<주소>") — 생략하면 지금 재생 중인 첫 대상. 발표 상태는 바꾸지 않는다(넘기기·블랙아웃 그대로). session을 생략하면 기본 세션.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `op` | string (seek\|pause\|play) | ✔ |  |  |
| `t` | number |  |  | seek일 때 옮길 위치(초) |
| `key` | string |  |  | 대상(발표 화면이 알린 key). 생략하면 지금 재생 중인 첫 대상 |
| `session` | string |  |  | 발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다) |
| `nonce` | integer |  |  | 보낸 쪽 요청 번호(에코에 그대로 실린다) |

### `present_set_service` — 발표할 예배 바꾸기(예전 이름)  _(수정·삭제 · 원격 MCP 비노출)_

present_start의 예전 이름(스크립트 호환용) — 기본 세션(또는 session)에서 발표를 시작한다. 같은 예배면 위치를 유지하고, 다르면 그 예배의 첫 장부터. 편집기는 더 이상 예배를 열 때 이 도구를 부르지 않는다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `session` | string |  |  | 발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다) |

### `probe_video` — 영상 정보 보기  _(설치판 전용 · 읽기 전용)_

영상 파일의 길이·해상도·코덱을 반환한다(루프 변환·코덱 호환 확인용). ffmpeg(ffprobe)이 필요하다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `url` | string | ✔ |  | /uploads/… URL 또는 서버 파일 절대경로 |

### `pull_cloud_service` — 클라우드에서 이번 주 예배 받기  _(설치판 전용 · 쓰기 · 원격 MCP 비노출)_

클라우드 Lyra의 예배를 받아 이 설치판에 사본으로 둔다(비상 발표용 — 읽기 전용 설치판에서도 된다). service_id(클라우드 id)나 date(YYYY-MM-DD)를 주지 않으면 '이번 주' = 오늘(한국 시간) 이후 가장 가까운 날짜, 없으면 가장 최근 날짜의 예배를 모두 받는다. 첨부는 /uploads에서 하나씩 받아 sha256을 확인하고 같은 이름으로 둔다(이미 있으면 건너뜀). 같은 예배를 다시 받으면 예전 사본을 새 사본으로 바꾼다(발표 중인 사본은 남긴다). 인증은 cloud.json(또는 ~/.config/lyra/mcp-cloud.json)의 Access 서비스 토큰.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string |  |  | 클라우드 예배 id(생략 시 날짜로 고른다) |
| `date` | string |  |  | 받을 예배 날짜 YYYY-MM-DD(생략 시 이번 주) |
| `dry_run` | boolean |  | `false` | 받을 예배만 알려 주고 아무것도 받지 않는다 |

### `register_content` — 콘텐츠 지금 등록(성경·찬송가·교독문)  _(관리)_

data/source/ 의 원본 파일을 지금 DB에 등록한다. 이미 등록된 것은 건너뛴다(force=true면 다시 읽는다). 실패하면 이유를 함께 반환한다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `files` | array[string] |  |  | bible.json / hymns.json / readings.json / songs.json 중 일부만 (비우면 전부) |
| `force` | boolean |  | `false` | 이미 등록돼 있어도 원본을 다시 읽어 덮어쓴다 |

### `remove_background` — 저장한 배경 삭제  _(수정·삭제)_

배경 라이브러리에서 항목을 제거한다(업로드된 영상 파일 자체는 남는다).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `background_id` | string | ✔ |  |  |

### `remove_elements` — 여러 장의 같은 요소 지우기  _(수정·삭제)_

여러 슬라이드에서 같은 역할의 요소를 한 번에 지운다(key는 list_element_keys로 확인). 짝이 없는 슬라이드는 건드리지 않는다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `slide_ids` | array[string] |  |  |  |
| `service_id` | string |  |  |  |
| `key` | string | ✔ |  | 지울 요소의 key |

### `remove_track` — 사운드 트랙 삭제  _(수정·삭제)_

사운드 트랙을 목록에서 제거한다(업로드된 파일 자체는 남는다).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `track_id` | string | ✔ |  |  |

### `save_background` — 배경 저장  _(추가)_

배경을 이름 붙여 라이브러리에 저장한다. 같은 이름이 있으면 덮어쓴다. 여기 저장한 배경은 편집기 배경 고르기에서 여러 슬라이드에 한 번에 적용할 수 있다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `name` | string | ✔ |  | 표시 이름 (예: 잔잔한 물결 루프) |
| `background` | object | ✔ |  | 배경 객체(video/image/color/gradient) |

### `save_song` — 찬양 가사 저장  _(수정·삭제)_

찬양 가사를 저장한다. song_id를 주면 수정, 없으면 새 곡 추가. lyrics는 '빈 줄 = 장 구분' 텍스트(찬양 가사 복사와 같은 형식). DB와 원본 파일(data/source/songs.json)을 함께 갱신하므로 재적재해도 편집이 유지된다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `song_id` | integer |  |  | 수정할 곡 id (없으면 새 곡) |
| `title` | string | ✔ |  |  |
| `lyrics` | string | ✔ |  | 가사. 빈 줄로 장을 나눈다 |

### `search_song` — 찬양 가사 검색  _(읽기)_

찬양 가사 검색(제목·가사 본문). 여러 단어는 AND. 일치하는 곡 id·제목·장수를 반환한다. conf는 OCR 신뢰도(낮으면 가사에 오탈자가 있을 수 있다).

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `query` | string | ✔ |  |  |
| `limit` | integer |  | `20` |  |

### `update_elements` — 여러 장의 같은 요소 고치기  _(수정·삭제)_

여러 슬라이드에서 같은 역할의 요소를 찾아 한 번에 고친다(key는 list_element_keys로 확인). patch에 준 필드만 덮어쓰고 나머지는 그대로 둔다 — 위치(x,y,w,h)·색(color,fill,stroke)·글꼴·크기·이미지 url 등 요소의 아무 필드나 된다. 값이 null이면 그 필드를 지운다. 주의: text를 patch하면 장마다 다르던 글(가사 등)이 모두 같은 글로 덮인다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `slide_ids` | array[string] |  |  | 대상 슬라이드(생략 시 service_id 전체) |
| `service_id` | string |  |  | 예배 전체를 대상으로 |
| `key` | string | ✔ |  | list_element_keys가 준 key (예: bind:title, type:shape:1) |
| `patch` | object | ✔ |  | 덮어쓸 필드들 (예: {"fill":"#123456","y":0.62}) |

### `update_track` — 사운드 트랙 고치기  _(수정·삭제)_

사운드 트랙을 수정한다(name/url/start_slide_id/end_slide_id/loop/volume/fade_in/play_start/play_end). end_slide_id를 null로 주면 예배 끝까지. play_start·play_end = 음악 파일 안의 재생 구간(초, null = 파일 처음·끝). url을 바꾸면서 구간을 같이 주지 않으면 구간은 지워진다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `service_id` | string | ✔ |  |  |
| `track_id` | string | ✔ |  |  |
| `fields` | object | ✔ |  | { name?, url?, start_slide_id?, end_slide_id?, loop?, volume?, fade_in?, play_start?, play_end? } |

### `upgrade_template_params` — 템플릿 입력칸 만들기  _(수정·삭제)_

커스텀 템플릿에 입력칸(params_schema)을 만들어 준다. 저장 당시의 내용(지난주 가사 등)은 지워지고 디자인은 그대로 남는다 → 이후엔 가사만 넣으면 같은 디자인으로 여러 장이 생성된다. bind/콘텐츠 요소가 없으면 만들 게 없다고 알려준다.

| 파라미터 | 타입 | 필수 | 기본값 | 설명 |
|---|---|---|---|---|
| `template_id` | string | ✔ |  |  |

