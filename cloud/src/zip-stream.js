// .lyra 패키지(zip, 압축 없음)를 **스트리밍**으로 만든다 — 설계 3.5 · 8.1.
// Worker가 R2 본문을 그대로 이어 붙인다(통째로 버퍼링하지 않는다). 무료 플랜 CPU(요청당 10ms) 때문에
// Worker는 CRC32를 계산하지 않는다 — 항목마다 CRC32·크기를 **미리 알아야** 한다(media 표의 crc32:
// 업로드 때 브라우저가, 옛 파일은 DO 알람이 채운다). 그래서 데이터 기술자(bit 3) 없이 헤더에 바로 적는다
// → 설치판 fflate unzipSync·macOS 보관 유틸리티·unzip 모두 그대로 읽는다.
// ZIP64는 쓰지 않는다(예배 하나가 4GB를 넘으면 거절 — 지금 가장 큰 예배 약 200MB).

const enc = new TextEncoder();
const LIMIT = 0xffffffff;

// CRC32 — 작은 것(service.json)만 여기서 계산한다. 큰 파일은 미리 구한 값을 쓴다.
let TABLE = null;
export function crc32(bytes, crc = 0) {
  if (!TABLE) {
    TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      TABLE[n] = c >>> 0;
    }
  }
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// DOS 날짜·시간(한국 시간 기준이 아니라 UTC — zip에는 시간대가 없다).
function dosTime(d) {
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2);
  const date = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time, date };
}

function localHeader(e, t) {
  const b = new Uint8Array(30 + e.nameBytes.length);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x04034b50, true);
  v.setUint16(4, 20, true);          // 필요한 버전 2.0
  v.setUint16(6, 0x0800, true);      // UTF-8 이름
  v.setUint16(8, 0, true);           // 저장(압축 없음)
  v.setUint16(10, t.time, true);
  v.setUint16(12, t.date, true);
  v.setUint32(14, e.crc32 >>> 0, true);
  v.setUint32(18, e.size, true);
  v.setUint32(22, e.size, true);
  v.setUint16(26, e.nameBytes.length, true);
  v.setUint16(28, 0, true);
  b.set(e.nameBytes, 30);
  return b;
}

function centralHeader(e, t) {
  const b = new Uint8Array(46 + e.nameBytes.length);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x02014b50, true);
  v.setUint16(4, 0x0314, true);      // 만든 곳: Unix(3), 2.0 — 권한 비트를 적을 수 있다
  v.setUint16(6, 20, true);
  v.setUint16(8, 0x0800, true);
  v.setUint16(10, 0, true);
  v.setUint16(12, t.time, true);
  v.setUint16(14, t.date, true);
  v.setUint32(16, e.crc32 >>> 0, true);
  v.setUint32(20, e.size, true);
  v.setUint32(24, e.size, true);
  v.setUint16(28, e.nameBytes.length, true);
  v.setUint32(38, (0o100644 << 16) >>> 0, true);   // 일반 파일 rw-r--r--
  v.setUint32(42, e.offset, true);
  b.set(e.nameBytes, 46);
  return b;
}

function endRecord(count, cdSize, cdOffset) {
  const b = new Uint8Array(22);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, count, true);
  v.setUint16(10, count, true);
  v.setUint32(12, cdSize, true);
  v.setUint32(16, cdOffset, true);
  return b;
}

/**
 * zip 배치 계획 — 바이트를 만들기 전에 전체 크기를 안다(content-length · 4GB 확인).
 * entries: [{ name, size, crc32, data?: Uint8Array, open?: () => Promise<ReadableStream> }]
 */
export function planZip(entries, now = new Date()) {
  const t = dosTime(now);
  let offset = 0;
  const planned = entries.map((e) => {
    if (!Number.isInteger(e.size) || e.size < 0) throw new Error(`zip: 크기가 없습니다: ${e.name}`);
    if (!Number.isInteger(e.crc32)) throw new Error(`zip: CRC32가 없습니다: ${e.name}`);
    const p = { ...e, nameBytes: enc.encode(e.name), offset };
    offset += 30 + p.nameBytes.length + e.size;
    return p;
  });
  const cdOffset = offset;
  const cdSize = planned.reduce((n, p) => n + 46 + p.nameBytes.length, 0);
  const total = cdOffset + cdSize + 22;
  if (total > LIMIT || planned.length > 0xffff) throw new Error("zip: 4GB 또는 항목 65,535개를 넘습니다(ZIP64 미지원)");
  return { planned, t, cdOffset, cdSize, total };
}

/**
 * 계획대로 zip을 writable에 쓴다. 큰 항목은 open()이 준 스트림을 그대로 pipeTo — Workers에서
 * R2 본문(네이티브 스트림) → FixedLengthStream은 JS를 거치지 않고 이어진다(CPU 거의 0).
 */
export async function writeZip(plan, writable) {
  const { planned, t, cdOffset, cdSize } = plan;
  let writer = writable.getWriter();
  try {
    for (const e of planned) {
      await writer.write(localHeader(e, t));
      if (e.data) {
        if (e.data.length !== e.size) throw new Error(`zip: 크기가 다릅니다: ${e.name}`);
        await writer.write(e.data);
      } else {
        const body = await e.open();
        if (!body) throw new Error(`zip: 파일을 열지 못했습니다: ${e.name}`);
        writer.releaseLock();
        await body.pipeTo(writable, { preventClose: true });
        writer = writable.getWriter();
      }
    }
    for (const e of planned) await writer.write(centralHeader(e, t));
    await writer.write(endRecord(planned.length, cdSize, cdOffset));
    await writer.close();
  } catch (err) {
    try { await writer.abort(err); } catch {}
    throw err;
  }
}
