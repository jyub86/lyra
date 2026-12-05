// 라이브러리 옮기기 시험용 합성 파일(실제 찬송가·찬양 PPT를 쓰지 않는다 — 저작권 자료).
//   makePdf(["page one", …]) → 손으로 짠 PDF 1.4(Helvetica · 쪽마다 다른 배경색 · ASCII 글자) — pdftoppm·pdftotext가 읽는다
//   makePptx(["가사 …", …]) → 슬라이드 XML만 든 zip(글자 추출·장 수 세기용 — LibreOffice가 여는 진짜 pptx는 아니다)
//   makeInstalledDb(path, {libraryDir, songs, hymns}) → 설치판 DB에서 옮기기 도구가 읽는 표만
import { zipSync, strToU8 } from "fflate";
import { Database } from "bun:sqlite";

const esc = (s) => String(s).replace(/[\\()]/g, (c) => "\\" + c);
export function makePdf(texts, { width = 960, height = 540 } = {}) {
  const objs = [];   // 1-based 번호 = 자리 + 1
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(null), pages = add(null), font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  texts.forEach((t, i) => {
    const hue = [(i * 0.37) % 1, (0.3 + i * 0.21) % 1, (0.6 + i * 0.13) % 1].map((x) => x.toFixed(2)).join(" ");
    const stream = `${hue} rg 0 0 ${width} ${height} re f 1 1 1 rg BT /F1 44 Tf 80 ${height / 2} Td (${esc(t)}) Tj ET`;
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`));
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  objs[pages - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);   // ASCII만 — 길이 = 바이트
}

export function makePptx(slideTexts) {
  const files = { "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') };
  slideTexts.forEach((t, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = strToU8(`<?xml version="1.0"?><p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  });
  return zipSync(files, { level: 0 });
}

export function makeInstalledDb(path, { libraryDir = null, songs = [], hymns = [] } = {}) {
  const db = new Database(path);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE songs (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, source TEXT, pages INTEGER NOT NULL DEFAULT 0, conf REAL);
    CREATE TABLE song_pages (id INTEGER PRIMARY KEY AUTOINCREMENT, song_id INTEGER NOT NULL, page_no INTEGER NOT NULL, text TEXT NOT NULL);
    CREATE TABLE hymns (number INTEGER PRIMARY KEY, title TEXT NOT NULL, category TEXT);
    CREATE TABLE hymn_verses (id INTEGER PRIMARY KEY AUTOINCREMENT, hymn_number INTEGER NOT NULL, verse_no INTEGER NOT NULL, label TEXT, text TEXT NOT NULL);`);
  if (libraryDir) db.query("INSERT INTO settings (key, value) VALUES ('library_dir', ?)").run(libraryDir);
  for (const s of songs) {
    const id = db.query("INSERT INTO songs (title, source, pages) VALUES (?, ?, ?)").run(s.title, s.source, s.pages.length).lastInsertRowid;
    s.pages.forEach((p, i) => db.query("INSERT INTO song_pages (song_id, page_no, text) VALUES (?, ?, ?)").run(id, i + 1, p));
  }
  for (const h of hymns) {
    db.query("INSERT INTO hymns (number, title) VALUES (?, ?)").run(h.number, h.title);
    h.verses.forEach((v, i) => db.query("INSERT INTO hymn_verses (hymn_number, verse_no, text) VALUES (?, ?, ?)").run(h.number, i + 1, v));
  }
  db.close();
}
