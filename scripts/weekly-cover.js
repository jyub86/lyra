// 기간마다 다른 표지 영상 · 마지막 그림(scripts/weekly-services.js가 쓴다). 설정 weekly.json의 그해 칸:
//   "covers": [{ "from": "YYYY-MM-DD", "to": "YYYY-MM-DD",          ← 예배 날짜 기준, 양 끝 포함
//                "video": { "file": "<경로.mp4>", "sha256": "<…>" },
//                "still": { "file": "<경로.png>", "sha256": "<…>" } }]
// sha256은 없어도 되지만, 있으면 이 컴퓨터에서 파일이 없어져도 클라우드에 남은 것을 쓴다.
//
// 자동 정리는 28일 쓰지 않은 영상을 지운다 → 기간이 오기 전에 없어질 수 있어서, 만들 때마다 있는지 보고 없으면 파일에서 올린다.
// **표지 때문에 예배를 못 만드는 일은 없다**: 여기서는 던지지 않는다. 안 되면 Base의 것을 쓰고 보고에 적는다.
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { sha256File, uploadFile } from "./lyra-remote.js";

const KIND = {
  video: { name: "표지 영상", exts: [".mp4"] },
  still: { name: "마지막 그림", exts: [".png", ".jpg", ".jpeg", ".webp"] },
};
const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** 예배 날짜의 기간 하나. problems = 보고의 "확인해 주세요"에 적을 것. */
export function pickCover(covers, date) {
  const problems = [], list = Array.isArray(covers) ? covers : [];
  if (covers !== undefined && !Array.isArray(covers)) problems.push("표지: 설정의 covers가 목록이 아니라 읽지 못했습니다");
  const ok = list.filter((c, i) => {
    if (isDay(c?.from) && isDay(c?.to) && c.from <= c.to) return true;
    problems.push(`표지: 설정 covers의 ${i + 1}번째 칸에서 기간(from · to)을 읽지 못했습니다`);
    return false;
  });
  const hits = ok.filter((c) => c.from <= date && date <= c.to);
  if (hits.length > 1) problems.push(`표지: ${date}에 걸리는 기간이 ${hits.length}개라 먼저 적힌 것(${hits[0].from} ~ ${hits[0].to})을 썼습니다`);
  const period = hits[0] ?? null;
  if (!period) problems.push(`표지: ${date}에 쓸 표지가 정해지지 않아 Base의 표지와 마지막 그림을 그대로 썼습니다 — 정해지면 설정(covers)에 기간을 더하고, 이 예배는 편집기에서 바꿔 주세요`);
  else {
    if (!period.video) problems.push(`표지: 이 기간(${period.from} ~ ${period.to})의 표지 영상이 설정에 없어 Base의 표지를 그대로 썼습니다`);
    if (!period.still) problems.push(`마지막 그림: 이 기간(${period.from} ~ ${period.to})의 그림이 설정에 없어 Base의 그림을 그대로 썼습니다 — 표지와 맞지 않을 수 있습니다`);
  }
  return { period, problems };
}

// 표지에 쓰는 시간은 모두 합쳐 여기까지 — 멈춘 올리기 하나가 예배 둘을 09:45 뒤로 미루지 않게.
const budget = () => Number(process.env.LYRA_COVER_TIMEOUT_MS) || 180_000;
async function within(until, job) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error("정한 시간 안에 끝나지 않았습니다")), Math.max(0, until - Date.now())); });
  try { return await Promise.race([job, late]); } finally { clearTimeout(timer); }
}
// 끊긴 것은 한 번 더. 인증 실패와 시간 초과는 다시 해도 같다.
async function twice(fn) {
  try { return await fn(); } catch (e) { if (e.exit === 3 || e.name === "TimeoutError") throw e; return await fn(); }
}

function run(bin, ...args) {
  const exe = Bun.which(bin);
  if (!exe) throw new Error(`${bin}이 없습니다`);
  const p = Bun.spawnSync([exe, ...args], { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  if (p.exitCode !== 0) throw new Error(`${bin}가 읽지 못했습니다`);
  return p.stdout.toString().trim();
}
// 발표 PC에서 안전한 것은 H.264뿐이다(편집기 올리기와 같은 규칙). 돌려주는 글 = 쓰지 못할 이유
function notH264(path) {
  let codec;
  try { codec = run("ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "default=nw=1:nk=1", path); }
  catch { return `영상으로 읽을 수 없는 파일입니다(${path})`; }
  return codec === "h264" ? null : `H.264 영상이 아닙니다(${codec || "영상 없음"}) — 발표 컴퓨터에서 검게 나올 수 있습니다`;
}

// 설정 한 칸 → 쓸 주소. local = 이 컴퓨터에 올릴 파일이 있다, why = 못 쓰게 되면 적을 이유, note = 쓰긴 하지만 알릴 것
async function prepare(c, ref, kind, { dir, upload, until }) {
  const { name, exts } = KIND[kind];
  try {
    const { file, sha256 } = typeof ref === "string" ? { file: ref } : ref;
    if (typeof file !== "string" || !file) return { url: null, why: "설정에 파일 경로(file)가 없습니다" };
    const ext = extname(file).toLowerCase();
    if (!exts.includes(ext)) return { url: null, why: `쓸 수 없는 형식입니다(${ext || "확장자 없음"}) — ${exts.join(" · ")}만 됩니다` };
    const want = /^[0-9a-f]{64}$/i.test(sha256 || "") ? sha256.toLowerCase() : null;
    const notes = sha256 && !want ? [`${name}: 설정의 sha256이 64자리 16진수가 아니라 쓰지 않았습니다`] : [];
    const note = () => notes.join(" · ") || null;
    const path = file.startsWith("~/") ? join(homedir(), file.slice(2)) : isAbsolute(file) ? file : resolve(dir, file);
    let why = null, real = null;
    if (!existsSync(path) || !statSync(path).isFile()) why = `파일이 없습니다(${path})`;
    else {
      try { real = await sha256File(path); } catch (e) { why = `파일을 읽지 못했습니다(${path}: ${e.code || e.message})`; }
      if (real && want && real !== want) { why = `파일 내용이 설정의 sha256과 다릅니다(${path})`; real = null; }
    }
    const sha = real ?? want;
    if (!sha) return { url: null, why: [why, ...notes].join(" · ") };
    const url = `/uploads/${sha}${ext}`;
    if (!real) return { url, why, note: `${name}: ${why} — 클라우드에 남은 것을 썼습니다. 지워지면 다시 올릴 수 없으니 파일을 되돌려 놓아 주세요` };
    if (kind === "video") {
      if (!Bun.which("ffprobe")) notes.push(`${name}: ffprobe가 없어 H.264인지 확인하지 못했습니다`);
      else { const bad = notH264(path); if (bad) return { url: null, why: bad }; }
    }
    if (!upload) return { url, local: true, note: note() };
    try {
      const up = await within(until, twice(() => uploadFile(c, path)));
      if (kind === "video") { const p = await poster(c, path, up, until); if (p) notes.push(p); }
      return { url: up.url, note: note() };
    } catch (e) { return { url, why: `올리지 못했습니다(${e.message})` }; }
  } catch (e) { return { url: null, why: e.message }; }
}

// 대표 프레임 — 보기 링크의 장 목록은 영상 대신 이 그림을 그린다. 자동 정리는 영상과 함께 지운다. 없어도 예배에는 지장이 없다.
async function poster(c, path, up, until) {
  const work = mkdtempSync(join(tmpdir(), "lyra-cover-"));
  try {
    if (up.already) {
      const sha = basename(up.url).slice(0, 64), at = `${c.origin}/uploads/posters/${sha}.jpg`;
      const head = await within(until, c.fetchImpl(at, { method: "HEAD", redirect: "manual", headers: c.putHeaders(at) }));
      if (head.status !== 404) return null;
    }
    const length = Number(run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path)) || 0;
    const jpg = join(work, "poster.jpg");
    run("ffmpeg", "-v", "error", "-y", "-ss", String(length / 2), "-i", path, "-frames:v", "1", "-q:v", "3", jpg);
    await within(until, twice(() => uploadFile(c, jpg, { poster_for: up.url })));
    return null;
  } catch (e) {
    return `표지 영상의 대표 프레임을 올리지 못했습니다(${e.message}) — 예배에는 지장이 없고, 보기 링크의 장 목록에서만 표지가 비어 보입니다`;
  } finally { rmSync(work, { recursive: true, force: true }); }
}

/** @param upload false면 아무것도 올리지 않는다(미리 보기 · 새로 만들 예배가 없을 때) */
export async function resolveCover(c, covers, date, { dir, upload }) {
  const { period, problems } = pickCover(covers, date), until = Date.now() + budget();
  const [video, still] = await Promise.all(["video", "still"].map((k) => (period?.[k] ? prepare(c, period[k], k, { dir, upload, until }) : null)));
  const args = { ...(video?.url ? { video: video.url } : {}), ...(still?.url ? { closing: still.url } : {}) };
  return { period, problems, video, still, args: Object.keys(args).length ? args : null };
}

/** 도구의 답(answer.cover = { video, closing } 참이면 그 주소가 들어 있다)을 읽는 글로 — 부 하나의 보고에 더한다. */
export function reportCover(p, cover, answer) {
  const checks = [...cover.problems], warnings = [];
  const line = (item, used, name) => {
    if (!item) return "Base의 것";
    if (used) { if (item.note) warnings.push(item.note); return "이 기간의 것"; }
    if (item.url && !answer.cover) { checks.push(`${name}: 클라우드 Lyra가 예전 버전이라 기간 표지를 쓸 수 없습니다 — 배포가 필요합니다`); return "Base의 것"; }
    if (answer.status === "planned" && item.local) return "이 기간의 것(실제로 돌릴 때 올립니다)";
    if (answer.status === "exists") { checks.push(`${name}: 지금 들어 있는 것이 이 기간에 정한 것과 다릅니다 — 사람이 바꾼 것이 아니면 확인해 주세요${item.why ? `(이번 실행: ${item.why})` : ""}`); return "이 기간의 것이 아님"; }
    checks.push(`${name}: 이 기간의 것을 쓰지 못해 Base의 것을 그대로 썼습니다 — ${item.why || "클라우드가 그 파일을 찾지 못했습니다"}`);
    return "Base의 것";
  };
  const made = { video: line(cover.video, answer.cover?.video, KIND.video.name), closing: line(cover.still, answer.cover?.closing, KIND.still.name) };
  return { ...p, cover: made, checks: [...(p.checks || []), ...checks], warnings: [...(p.warnings || []), ...warnings] };
}
