// Lyra 서비스 워커 끄기(kill-switch) — **저장소에만 둔다. 평소에는 서빙하지 않는다**(build-assets.js는 sw.js만 public/에 낸다).
//
// 언제: 서비스 워커(v4.46 PWA)에 문제가 생겨 바로 끄고 싶을 때 · Worker를 v4.46 이전으로 되돌릴 때(`wrangler rollback` — 그러면 /sw.js가 404가 되는데
//   브라우저는 이미 있는 등록을 지우지 않는다). 절차 = docs/cloud-cutover.md 6-2절: 이 파일을 public/sw.js 자리에 두고(빌드 뒤 덮어쓰기) 배포한다.
//
// 하는 일: 설치되면 바로 활성(skipWaiting — 끄기만은 기다리지 않는다) → lyra-shell-* 캐시를 지우고 → 자기 등록을 푼다(unregister).
//   **열린 창을 새로 고치거나 옮기지 않는다**(navigate · reload · clients.claim 없음) — 발표 중인 창은 그대로 돌고, 다음에 열 때부터 서비스 워커가 없다.
//   fetch 처리기가 없다 — 이 워커가 잠깐 활성인 동안의 요청도 모두 그냥 네트워크로 간다.
self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("lyra-shell-")).map((k) => caches.delete(k)));
    } catch { /* 캐시를 못 지워도 등록은 푼다 */ }
    try { await self.registration.unregister(); } catch { /* 다음 확인 때 다시 */ }
  })());
});
