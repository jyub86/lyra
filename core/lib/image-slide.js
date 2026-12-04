// 이미지 한 장 = 슬라이드 한 장(검은 배경 + 꽉 찬 이미지, 비율 유지). 런타임 중립.
// 설치판 가져오기(pdf-import.js — LibreOffice·poppler)와 클라우드 편집기(브라우저 pdf.js → add_image_slides)가
// **같은 모양**을 만든다 — 어느 쪽에서 가져와도 슬라이드가 같다.
export function imageSlide(url) {
  return {
    background: { type: "color", value: "#000000" },
    elements: [{ type: "image", x: 0, y: 0, w: 1, h: 1, fit: "contain", url }],
  };
}
