// 첨부(업로드 파일) 참조 — 슬라이드·트랙이 어떤 파일을 쓰는지 모으고, url을 바꿔 적는다.
// export_service/import_service(공유)와 클라우드 이전 도구(cloud/migrate)가 같은 함수를 쓴다.
// 순수 함수: DB·저장소를 모른다(런타임 중립).
import { assetKey } from "./uploads.js";

// 서버가 서빙하는 첨부(/uploads/…, /render-cache/… — 저장소에 있는 파일)인가. 내보내기 번들 대상.
export function isAssetUrl(u) {
  return typeof u === "string" && assetKey(u) != null;
}

// 첨부 파일을 참조하는 곳: 요소 image/video url + 배경(image/video) url + 사운드 트랙 url.
export function collectAssetUrls(slides, tracks = []) {
  const urls = new Set();
  for (const s of slides) {
    if (isAssetUrl(s.background?.url)) urls.add(s.background.url);
    for (const e of s.elements || []) {
      if (isAssetUrl(e?.url)) urls.add(e.url);
    }
  }
  for (const t of tracks) if (isAssetUrl(t?.url)) urls.add(t.url);
  return [...urls];
}

// slide의 url을 map(old→new)으로 치환한 새 slide 반환(배경 + 이미지 요소).
// 템플릿 spec({background, elements})도 같은 모양이라 그대로 쓴다.
export function remapAssets(slide, map) {
  const s = { ...slide };
  if (s.background?.url && map[s.background.url]) s.background = { ...s.background, url: map[s.background.url] };
  s.elements = (s.elements || []).map((e) => (e.url && map[e.url] ? { ...e, url: map[e.url] } : e));
  return s;
}

export const remapTracks = (tracks, map) => (tracks || []).map((t) => (t.url && map[t.url] ? { ...t, url: map[t.url] } : t));
