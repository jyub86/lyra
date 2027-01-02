// 토요일 실행 — scripts/weekly-services.js(만들기 · 보고 파일) · weekly-bulletin-cron.sh · fetch-bulletin.js의 PDF 고르기.
// 클라우드는 가짜(함수 또는 로컬 HTTP 서버), 글자는 모두 합성. Claude도 가짜 실행파일이다.
import { test, expect, describe, beforeEach, afterAll } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pickCover } from "../scripts/weekly-cover.js";
import { build, comingSunday, loadWeeklyConfig, toMarkdown } from "../scripts/weekly-services.js";
import { client } from "../scripts/lyra-remote.js";
import { pickBulletin, dateOf } from "../scripts/fetch-bulletin.js";
import { partSpec } from "./fixtures/weekly-fixture.js";

const ROOT = join(import.meta.dir, "..");
const dirs = [];
let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "lyra-weekly-run-")); dirs.push(dir); });
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const V = "a".repeat(64), S = "b".repeat(64);
// 파일은 없고 클라우드에는 있는 표지 — 표지와 상관없는 시험이 올리기를 부르지 않게
const config = { bases: { 1: "B1", 2: "B2" }, theme_praise: { title: "합성 주제곡", pages: 12 },
  covers: [{ from: "2000-01-02", to: "2999-12-31", video: { file: "없음.mp4", sha256: V }, still: { file: "없음.png", sha256: S } }] };
const json = (p) => JSON.parse(readFileSync(p, "utf8"));
const fail = (msg, exit) => Object.assign(new Error(msg), { exit });

// 가짜 클라우드: 도구와 같은 약속(part마다 하나, 있으면 exists). hook(args)이 던지면 그 호출은 실패.
function cloud(hook = () => {}, { byTool = true, absent = [] } = {}) {
  const made = {}, calls = [];
  const answer = (args) => {
    const has = (u) => !!u && !absent.some((x) => u.includes(x));
    const head = { part: args.part, title: `합성 ${args.part}부`, total: 10, ...(args.cover ? { cover: { video: has(args.cover.video), closing: has(args.cover.closing) } } : {}) };
    const found = { missing: [{ key: "prayer", label: "기도 맡은 분", kind: "bulletin" }], not_in_library: [{ where: "찬송 2", number: 902, title: "합성", used: "lyrics" }], checks: ["합성 확인"], warnings: [] };
    if (args.dry_run) return { ...head, status: "planned", ...found, existing: made[args.part] ? { service_id: made[args.part], title: head.title } : null };
    const slots = [{ key: "praise_main", label: "찬양 곡", filled: false, before_slide_id: "s9", position_now: 9 }];
    const gap = { key: "praise_main", label: "찬양 곡", kind: "song" };
    if (made[args.part]) return { ...head, status: "exists", by_tool: byTool, service_id: made[args.part], slots, missing: [gap], not_in_library: [] };
    made[args.part] = `NEW${args.part}`;
    return { ...head, status: "created", service_id: made[args.part], slots, missing: [{ key: "prayer", label: "기도 맡은 분", kind: "bulletin" }, gap],
      not_in_library: [{ where: "찬송 2", number: 902, title: "합성", used: "lyrics" }], checks: ["합성 확인"], warnings: [] };
  };
  return { made, calls, answer, call: async (name, args) => {
    calls.push({ name, part: args.part, dry: !!args.dry_run, spec: args.spec, cover: args.cover });
    const after = await hook(args, calls.length);
    const r = answer(args);
    if (after === "lost") throw fail("응답을 못 받음", 4);   // 서버는 만들었는데 답을 못 받은 경우
    return r;
  } };
}
const run = (c, more = {}) => build({ spec: partSpec(), config, c, dir, ...more });

describe("만들기와 보고", () => {
  test("둘 다 만들고 같은 내용을 latest-report와 날짜 폴더에 쓴다", async () => {
    const c = cloud();
    const r = await run(c, { spec: { ...partSpec(), theme_praise: undefined, notes: ["합성 메모"] } });
    expect(r.status).toBe("ok");
    expect(c.calls.map((x) => [x.part, x.dry])).toEqual([[1, true], [2, true], [1, false], [2, false]]);
    expect(c.calls[0].spec.notes).toBeUndefined();                       // 메모는 보고에만
    expect(c.calls[0].spec.theme_praise).toEqual(config.theme_praise);   // 그해 주제찬양은 설정에서
    const latest = json(join(dir, "latest-report.json"));
    expect(latest).toEqual(json(join(dir, "2030-03-03", "report.json")));
    expect(latest).toMatchObject({ date: "2030-03-03", status: "ok", notes: ["합성 메모"] });
    expect(latest.parts[0].slots[0].before_slide_id).toBe("s9");
    const md = readFileSync(join(dir, "latest-report.md"), "utf8");
    for (const t of ["1부·2부 모두 준비됨", "기도 맡은 분", "902장", "가사 장으로", "합성 확인", "합성 메모", "NEW1"]) expect(md).toContain(t);
    expect(r.how_to_fill).toContain("before_slide_id");
  });

  test("다시 돌려도 첫 보고의 확인할 것·없는 찬송이 사라지지 않는다", async () => {
    const c = cloud();
    await run(c);
    const r = await run(c);
    expect(r.parts[0]).toMatchObject({ status: "created", checks: ["합성 확인"], not_in_library: [{ number: 902 }] });
    expect(r.parts[0].missing.map((m) => m.key)).toEqual(["prayer", "praise_main"]);
    expect(Object.keys(c.made).length).toBe(2);
  });

  test("dry-run은 만들지 않고 latest-report를 건드리지 않는다", async () => {
    const c = cloud();
    const r = await run(c, { dryRun: true });
    expect([r.status, c.calls.every((x) => x.dry)]).toEqual(["dry-run", true]);
    expect(existsSync(join(dir, "latest-report.json"))).toBe(false);
    expect(existsSync(join(dir, "2030-03-03", "dry-run-report.md"))).toBe(true);
  });

  test("한 부의 스펙이 틀리면 아무것도 안 만들고, 마지막 시도(partial)에서는 되는 부라도 만든다", async () => {
    const c = cloud((a) => { if (a.part === 2) throw fail("교독문 없음: 999", 6); });
    const r = await run(c);
    expect([r.status, c.made]).toEqual(["failed", {}]);
    expect(r.parts[1].error).toContain("교독문 없음");
    const p = await run(c, { partial: true });
    expect([p.status, c.made]).toEqual(["partial", { 1: "NEW1" }]);
    // 이미 만든 부는 다른 부가 계속 틀려도 보고에 남는다
    expect((await run(c)).parts[0]).toMatchObject({ service_id: "NEW1", checks: ["합성 확인"] });
  });

  test("답을 못 받아도 한 번 더 불러 하나만 만든다 · 계속 끊기면 실패로 남긴다", async () => {
    let lost = 0;
    const c = cloud((a) => (!a.dry_run && a.part === 1 && !lost++ ? "lost" : null));
    const r = await run(c);
    expect(r).toMatchObject({ status: "ok", parts: [{ status: "exists", service_id: "NEW1" }, { status: "created" }] });
    // 만든 답을 못 받았어도 확인할 것·빠진 것은 이번 미리 보기에서 잇는다
    expect(r.parts[0]).toMatchObject({ checks: ["합성 확인"], not_in_library: [{ number: 902 }] });
    expect(r.parts[0].missing.map((m) => m.key)).toEqual(["prayer", "praise_main"]);
    const down = await run(cloud(() => { throw fail("연결 실패", 4); }));
    expect(down).toMatchObject({ status: "failed", error: "연결 실패", exit: 4 });
    expect(json(join(dir, "latest-report.json")).status).toBe("failed");
    expect(json(join(dir, "2030-03-03", "report.json")).status).toBe("ok");   // 만든 예배의 보고는 덮지 않는다
  });

  test("사람이 만든 예배면 이번 스펙의 확인할 것을 붙이지 않는다", async () => {
    const c = cloud(() => {}, { byTool: false }); c.made[1] = "HUMAN";
    expect((await run(c)).parts[0]).toMatchObject({ status: "exists", service_id: "HUMAN", missing: [{ key: "praise_main" }] });
    expect(json(join(dir, "latest-report.json")).parts[0].checks).toBeUndefined();
  });

  test("한 부만 다시 돌려도 다른 부의 결과가 남는다", async () => {
    const c = cloud();
    await run(c);
    const r = await run(c, { parts: [2] });
    expect([r.status, r.parts.map((p) => p.part), r.parts[0].checks]).toEqual(["ok", [1, 2], ["합성 확인"]]);
  });

  test("답을 받다 끊긴 것도 연결 실패(4)로 본다 — 다시 부르게", async () => {
    const broken = async () => new Response(new ReadableStream({ start(s) { s.enqueue(new TextEncoder().encode("{")); s.error(new Error("끊김")); } }));
    const c = client({ server: { url: "http://127.0.0.1:1/mcp" }, fetchImpl: broken });
    const e = await c.call("whoami").catch((x) => x);
    expect([e.exit, e.message.includes("연결하지 못했습니다")]).toEqual([4, true]);
  });

  test("예전 Worker(part를 모른다)면 만들기 전에 멈춘다", async () => {
    const c = cloud(); const calls = [];
    const r = await run({ call: async (_n, a) => { calls.push(a.dry_run); return { ...c.answer(a), part: undefined }; } });
    expect([r.status, calls]).toEqual(["failed", [true]]);
    expect(r.error).toContain("예전 버전");
  });

  test("광고 그림: 없는 파일이면 부르기 전에 멈춘다", async () => {
    const c = cloud();
    const r = await run(c, { spec: { ...partSpec(), announcements: [{ image: "없음.png" }] }, specDir: dir });
    expect([r.status, c.calls.length, r.exit]).toEqual(["failed", 0, 2]);
    // 마지막 시도에서는 그림만 빼고 만들고 적는다
    const last = await run(c, { spec: { ...partSpec(), announcements: [{ text: "글", image: "없음.png" }] }, specDir: dir, partial: true });
    expect([last.status, last.notes.join().includes("없음.png"), c.calls[0].spec.announcements]).toEqual(["ok", true, [{ text: "글" }]]);
  });
});

describe("기간 표지", () => {
  // ffmpeg이 있으면 진짜 H.264(스크립트가 코덱을 본다), 없으면 아무 글자(코덱을 못 본다고 알린다)
  const video = (codec = "libx264", color = "red") => {
    const d = mkdtempSync(join(tmpdir(), "lyra-weekly-run-")); dirs.push(d);
    Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", `color=${color}:s=64x36:d=1`, "-pix_fmt", "yuv420p", "-c:v", codec, join(d, "v.mp4")]);
    return readFileSync(join(d, "v.mp4"));
  };
  const ff = !!Bun.which("ffmpeg") && !!Bun.which("ffprobe");
  const MP4 = ff ? video() : Buffer.from("합성 영상");
  const sha = (b) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
  // 올리기까지 흉내 낸 클라우드: store = 저장소에 있는 파일, puts = 올린 이름
  function store({ failUpload = null, posters = [], ...opt } = {}) {
    const has = new Set(), puts = [], sessions = {}, build = cloud(opt.hook, opt);
    const c = {
      ...build, has, puts, origin: "https://synthetic.invalid", putHeaders: () => ({}),
      call: async (name, a) => {
        if (name === "build_weekly_service") {
          const r = await build.call(name, a);
          return a.cover ? { ...r, cover: { video: has.has(a.cover.video), closing: has.has(a.cover.closing) } } : { ...r, cover: { video: false, closing: false } };
        }
        if (name === "create_upload") {
          if (failUpload) { const e = failUpload(a); if (e) throw e; }
          const url = a.poster_for ? `/uploads/posters/${a.poster_for.slice(9, 73)}.jpg` : `/uploads/${a.sha256}${a.filename.slice(a.filename.lastIndexOf("."))}`;
          if (has.has(url)) return { already: true, url };
          sessions[a.sha256] = url;
          return { upload_id: a.sha256, urls: [`https://synthetic.invalid/put/${a.sha256}`], content_type: "x/y", url };
        }
        if (name === "finish_upload") { has.add(sessions[a.upload_id]); puts.push(sessions[a.upload_id]); return { url: sessions[a.upload_id] }; }
        return {};
      },
      fetchImpl: async (u, init) => new Response(null, { status: init.method === "HEAD" && !posters.includes(u) && !has.has(new URL(u).pathname) ? 404 : 200 }),
    };
    return c;
  }
  const period = (more = {}) => {
    writeFileSync(join(dir, "v.mp4"), MP4); writeFileSync(join(dir, "s.png"), "합성 그림");
    return { ...config, covers: [{ from: "2030-03-03", to: "2030-03-03", video: { file: join(dir, "v.mp4"), sha256: sha(MP4) }, still: { file: join(dir, "s.png") }, ...more }] };
  };
  const urls = { video: `/uploads/${sha(MP4)}.mp4`, closing: `/uploads/${sha("합성 그림")}.png` };
  const real = (c) => c.calls.filter((x) => !x.dry).map((x) => x.cover);

  test("날짜로 고른다 — 시작·끝 날 포함, 빈 기간·마지막 뒤는 없음", () => {
    const covers = [{ from: "2030-01-06", to: "2030-03-31", video: "a", still: "a" }, { from: "2030-04-07", to: "2030-06-30", video: "b", still: "b" }];
    const at = (d) => pickCover(covers, d).period?.video ?? null;
    expect(["2029-12-30", "2030-01-06", "2030-03-31", "2030-04-06", "2030-04-07", "2030-06-30", "2030-07-07"].map(at)).toEqual([null, "a", "a", null, "b", "b", null]);
    expect(pickCover(covers, "2030-03-31").problems).toEqual([]);
    expect(pickCover(covers, "2030-07-07").problems.join()).toContain("정해지지 않아 Base의 표지");
  });

  test("잘못 적은 설정도 던지지 않고 알린다 · 겹치면 먼저 것", () => {
    const p = (covers) => pickCover(covers, "2030-03-03");
    for (const bad of ["x", null, {}, 3]) expect(p(bad).problems[0]).toContain("목록이 아니라");
    expect(p([null, { from: "2030-3-3", to: "2030-04-01" }]).problems.filter((x) => x.includes("번째 칸")).length).toBe(2);
    const two = p([{ from: "2030-03-01", to: "2030-03-31", video: "a", still: "a" }, { from: "2030-03-03", to: "2030-04-30", video: "b", still: "b" }]);
    expect([two.period.video, two.problems[0].includes("2개")]).toEqual(["a", true]);
  });

  test("없으면 올리고 두 부에 같은 주소를 준다 · 다시 돌리면 올리지 않고 첫 보고가 남는다", async () => {
    const c = store(), cfg = period();
    const r = await run(c, { config: cfg });
    expect([r.status, c.puts.filter((u) => !u.includes("posters")).sort()]).toEqual(["ok", Object.values(urls).sort()]);
    expect(real(c)).toEqual([urls, urls]);
    expect(r.parts.map((p) => [p.cover, p.checks])).toEqual([1, 2].map(() => [{ video: "이 기간의 것", closing: "이 기간의 것" }, ["합성 확인"]]));
    expect(readFileSync(join(dir, "latest-report.md"), "utf8")).toContain("만들 때 쓴 표지 영상: 이 기간의 것 · 마지막 그림: 이 기간의 것");
    c.has.clear();
    const n = c.puts.length, again = await run(c, { config: cfg });
    expect([again.status, c.puts.length, again.parts[0].cover, again.parts[0].checks]).toEqual(["ok", n, r.parts[0].cover, ["합성 확인"]]);
  });

  test("이미 있으면 올리지 않는다", async () => {
    const c = store({ posters: [`https://synthetic.invalid/uploads/posters/${sha(MP4)}.jpg`] });
    for (const u of Object.values(urls)) c.has.add(u);
    expect([(await run(c, { config: period() })).parts[0].cover.video, c.puts]).toEqual(["이 기간의 것", []]);
  });

  test("파일이 없어도 클라우드에 있으면 쓴다 · 둘 다 없으면 Base로 만들고 알린다", async () => {
    const cfg = period({ video: { file: join(dir, "gone.mp4"), sha256: sha(MP4) } });
    const there = store(); there.has.add(urls.video);
    const a = await run(there, { config: cfg });
    expect([a.parts[0].cover.video, a.parts[0].warnings.join().includes("파일이 없습니다"), a.parts[0].checks]).toEqual(["이 기간의 것", true, ["합성 확인"]]);
    dir = mkdtempSync(join(tmpdir(), "lyra-weekly-run-")); dirs.push(dir);
    const b = await run(store(), { config: period({ video: cfg.covers[0].video }) });
    expect([b.status, b.parts[0].cover]).toEqual(["ok", { video: "Base의 것", closing: "이 기간의 것" }]);
    expect(b.parts[1].checks.join()).toContain("파일이 없습니다");
  });

  test("내용이 다른 파일 · 형식 · 올리기 실패 · 인증 실패 — 예배는 만들고 이유를 적는다", async () => {
    const cases = [
      [{}, { video: { file: join(dir, "v.mp4"), sha256: V } }, "sha256과 다릅니다"],
      [{}, { video: { file: join(dir, "v.mov") } }, "쓸 수 없는 형식"],
      [{}, { video: 7 }, "파일 경로"],
      [{ failUpload: () => fail("합성 끊김", 4) }, {}, "합성 끊김"],
      [{ failUpload: () => fail("합성 인증", 3) }, {}, "합성 인증"],
    ];
    for (const [opt, more, why] of cases) {
      const d = mkdtempSync(join(tmpdir(), "lyra-weekly-run-")); dirs.push(d);
      const r = await run(store(opt), { config: period(more), dir: d });
      expect([r.status, r.parts[0].status, r.parts[0].cover.video]).toEqual(["ok", "created", "Base의 것"]);
      expect(r.parts[0].checks.join()).toContain(why);
    }
  });

  test("한 번 끊긴 올리기는 다시 한다", async () => {
    let n = 0;
    const r = await run(store({ failUpload: (a) => (a.filename === "v.mp4" && !n++ ? fail("끊김", 4) : null) }), { config: period() });
    expect(r.parts[0].cover).toEqual({ video: "이 기간의 것", closing: "이 기간의 것" });
  });

  test("표지만 있고 마지막 그림이 없는 기간 · 정하지 않은 날짜는 확인해 주세요에 뜬다", async () => {
    const c = store(), r = await run(c, { config: period({ still: undefined }) });
    expect([r.status, r.parts[0].cover, real(c)[0]]).toEqual(["ok", { video: "이 기간의 것", closing: "Base의 것" }, { video: urls.video }]);
    expect(r.parts[0].checks.join()).toContain("마지막 그림: 이 기간(2030-03-03 ~ 2030-03-03)의 그림이 설정에 없어");
    for (const covers of [undefined, []]) {
      const d = mkdtempSync(join(tmpdir(), "lyra-weekly-run-")); dirs.push(d);
      const none = await run(cloud(), { config: { ...config, covers }, dir: d });
      expect([none.status, none.parts[1].checks.join().includes("정해지지 않아")]).toEqual(["ok", true]);
    }
  });

  test("미리 보기는 올리지 않고 무엇을 쓸지만 보여 준다 · 스펙이 틀려 안 만들 때도 올리지 않는다", async () => {
    const c = store(), r = await run(c, { config: period(), dryRun: true });
    expect([r.status, c.puts, r.parts[0].cover.video, r.parts[0].checks]).toEqual(["dry-run", [], "이 기간의 것(실제로 돌릴 때 올립니다)", ["합성 확인"]]);
    const bad = store({ hook: (a) => { if (a.part === 2) throw fail("합성 오류", 6); } });
    expect([(await run(bad, { config: period() })).status, bad.puts]).toEqual(["failed", []]);
  });

  test("만든 답을 못 받아도 표지가 보고에 남는다 · 사람이 바꾼 표지는 그대로 두고 물어본다", async () => {
    let lost = 0;
    const c = store({ hook: (a) => (!a.dry_run && a.part === 1 && !lost++ ? "lost" : null) });
    expect((await run(c, { config: period() })).parts[0].cover).toEqual({ video: "이 기간의 것", closing: "이 기간의 것" });
    rmSync(join(dir, "2030-03-03"), { recursive: true });   // 만든 때의 보고가 없다
    c.has.clear();                                          // 지금 들어 있는 것이 다르다
    const n = c.puts.length, r = await run(c, { config: period() });
    expect([c.puts.length, r.parts[0].cover.video, r.parts[0].checks.join().includes("사람이 바꾼 것이 아니면")]).toEqual([n, "이 기간의 것이 아님", true]);
  });

  test.skipIf(!ff)("대표 프레임도 올린다 · 있던 영상에 대표 프레임만 없으면 채운다(로그인 머리를 붙여 묻는다)", async () => {
    const c = store(), r = await run(c, { config: period() }), jpg = `/uploads/posters/${sha(MP4)}.jpg`;
    expect([c.puts.includes(jpg), r.parts[0].warnings]).toEqual([true, []]);
    const d = mkdtempSync(join(tmpdir(), "lyra-weekly-run-")); dirs.push(d);
    const two = store(), heads = [], inner = two.fetchImpl; two.has.add(urls.video);
    two.putHeaders = () => ({ "x-synthetic": "1" });
    two.fetchImpl = (u, init) => { if (init.method === "HEAD") heads.push(init.headers["x-synthetic"]); return inner(u, init); };
    await run(two, { config: period(), dir: d });
    expect([two.puts.filter((u) => u.endsWith(".jpg")), heads]).toEqual([[jpg], ["1"]]);
  });

  test.skipIf(!ff)("H.264가 아니거나 영상이 아닌 .mp4는 쓰지 않는다 — 미리 보기에서도 알린다", async () => {
    for (const [name, body, why] of [["old.mp4", video("mpeg4"), "H.264 영상이 아닙니다"], ["text.mp4", "글자", "읽을 수 없는 파일"]]) {
      const cfg = period({ video: join(dir, name) }); writeFileSync(join(dir, name), body);
      const c = store(), r = await run(c, { config: cfg, dryRun: true });
      expect([r.parts[0].cover.video, r.parts[0].checks.join().includes(why)]).toEqual(["Base의 것", true]);
    }
  });

  test("읽을 수 없는 파일이어도 클라우드에 있으면 쓴다 · 잘못 적은 sha256은 알린다", async () => {
    const c = store(), cfg = period(); c.has.add(urls.video); chmodSync(join(dir, "v.mp4"), 0);
    const r = await run(c, { config: cfg });
    expect([r.parts[0].cover.video, r.parts[0].warnings.join().includes("읽지 못했습니다")]).toEqual(["이 기간의 것", true]);
    chmodSync(join(dir, "v.mp4"), 0o600);
    const d = mkdtempSync(join(tmpdir(), "lyra-weekly-run-")); dirs.push(d);
    const t = await run(store(), { config: period({ video: { file: join(dir, "v.mp4"), sha256: "abc" } }), dir: d });
    expect([t.parts[0].cover.video, t.parts[0].warnings.join().includes("64자리")]).toEqual(["이 기간의 것", true]);
  });

  test("올리기가 멈추면 정한 시간만 기다리고 Base 표지로 만든다", async () => {
    process.env.LYRA_COVER_TIMEOUT_MS = "300";
    try {
      const c = store(), inner = c.fetchImpl; c.fetchImpl = (u, init) => (init.method === "PUT" ? new Promise(() => {}) : inner(u, init));
      const t = Date.now(), r = await run(c, { config: period() });
      expect([r.status, r.parts[0].cover, Date.now() - t < 3000]).toEqual(["ok", { video: "Base의 것", closing: "Base의 것" }, true]);
      expect(r.parts[0].checks.join()).toContain("정한 시간 안에");
    } finally { delete process.env.LYRA_COVER_TIMEOUT_MS; }
  });

  test("part는 알지만 cover를 모르는 Worker면 미리 보기부터 알린다", async () => {
    const c = store(), inner = c.call; c.call = async (n, a) => { const { cover, ...r } = await inner(n, a); return n === "build_weekly_service" ? r : { ...r, ...(cover ? { cover } : {}) }; };
    const r = await run(c, { config: period(), dryRun: true });
    expect([r.parts[0].cover.video, r.parts[0].checks.join().includes("예전 버전")]).toEqual(["Base의 것", true]);
  });
});

test("다가오는 주일(KST) · 설정이 없는 해는 실패", () => {
  expect(comingSunday(Date.parse("2027-01-09T09:17:00+09:00"))).toBe("2027-01-10");
  expect(comingSunday(Date.parse("2027-01-10T00:30:00+09:00"))).toBe("2027-01-10");
  expect(comingSunday(Date.parse("2027-01-10T23:59:00+09:00"))).toBe("2027-01-10");
  expect(comingSunday(Date.parse("2027-01-11T00:00:00+09:00"))).toBe("2027-01-17");
  const p = join(dir, "weekly.json");
  expect(() => loadWeeklyConfig("2030-03-03", p)).toThrow("설정 파일이 없습니다");
  writeFileSync(p, JSON.stringify({ 2030: config }));
  expect(loadWeeklyConfig("2030-03-03", p)).toEqual(config);
  expect(() => loadWeeklyConfig("2031-01-05", p)).toThrow("2031년");
  expect(toMarkdown({ date: "2030-03-03", status: "running" })).toContain("실행 중");
});

test("글 제목에서 날짜 읽기", () => {
  expect([dateOf("2030년 3월 3일 교회소식"), dateOf("합성 공지")]).toEqual(["2030-03-03", null]);
});

test("PDF 첨부가 여러 개면 호수·날짜로 주보를 고르고, 못 정하면 멈춘다", () => {
  const a = (name) => ({ name, url: `https://example.org/${encodeURIComponent(name)}` });
  const form = a("합성 신청서.pdf"), b = a("2030년(70-9호) 3월 3일.pdf"), img = a("그림.png");
  expect(pickBulletin([img, form], "2030-03-03").pdf).toBe(form);
  expect(pickBulletin([form, b], "2030-03-03").pdf).toBe(b);
  expect(pickBulletin([form, a("13월 3일 표.pdf"), a("3월 3일 주보.pdf".normalize("NFD"))], "2030-03-03").pdf.url).toContain("3");
  expect(pickBulletin([form, a("안내.pdf")], "2030-03-03").error).toContain("1) 합성 신청서.pdf, 2) 안내.pdf");
  expect(pickBulletin([form, b], "2030-03-03", 1).pdf).toBe(form);
  expect(pickBulletin([form], "2030-03-03", 2).error).toContain("없습니다");
  expect(pickBulletin([img], "2030-03-03").error).toContain("PDF 첨부가 없습니다");
});

// 실제 셸 스크립트를 가짜 Claude·가짜 클라우드로 — 알림은 끈다(LYRA_NOTIFY=0), 로그·보고는 임시 폴더.
describe.skipIf(!existsSync("/bin/zsh"))("weekly-bulletin-cron.sh", () => {
  const sunday = comingSunday();
  async function cron({ claude = "", target = "cloud", role = "automation", c = cloud(), weekly = { [sunday.slice(0, 4)]: config }, env = {} } = {}) {
    const server = Bun.serve({ port: 0, async fetch(req) {
      const { id, params } = await req.json();
      const reply = (v, isError) => Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }], isError } });
      if (params.name === "whoami") return reply({ kind: "bot", id: "bot:synthetic", role, readonly: false });
      try { return reply(await c.call(params.name, params.arguments)); } catch (e) { return reply(e.message, true); }
    } });
    const bin = join(dir, "claude");
    writeFileSync(bin, `#!/bin/sh\necho "$@" > "${dir}/claude-args"\nmkdir -p "${dir}/${sunday}"\n${claude}\n`); chmodSync(bin, 0o755);
    writeFileSync(join(dir, "mcp.json"), JSON.stringify({ mcpServers: { lyra: { type: "http", url: `http://127.0.0.1:${server.port}/mcp` } } }));
    writeFileSync(join(dir, "weekly.json"), JSON.stringify(weekly));
    try {
      const p = Bun.spawn(["/bin/zsh", join(ROOT, "scripts/weekly-bulletin-cron.sh")], { stdout: "pipe", stderr: "pipe", env: { ...process.env, LYRA_ROOT: ROOT,
        LYRA_LOG_DIR: dir, LYRA_CLAUDE_BIN: bin, LYRA_MCP_CONFIG: join(dir, "mcp.json"), LYRA_WEEKLY_CONFIG: join(dir, "weekly.json"), LYRA_TARGET: target, LYRA_NOTIFY: "0", ...env } });
      const code = await p.exited;
      return { code, c, report: json(join(dir, "latest-report.json")), log: readFileSync(join(dir, "cron.log"), "utf8") };
    } finally { server.stop(true); }
  }
  const specFile = () => { const p = join(dir, "made-spec.json"); writeFileSync(p, JSON.stringify(partSpec(sunday))); return p; };

  test("Claude가 스펙만 쓰고 죽어도 마무리가 둘 다 만든다 · MCP는 주지 않는다", async () => {
    const r = await cron({ claude: `cp "${specFile()}" "${dir}/${sunday}/spec.json"; exit 9` });
    expect([r.code, r.report.status, r.report.date]).toEqual([0, "ok", sunday]);
    expect(r.c.made).toEqual({ 1: "NEW1", 2: "NEW2" });
    for (const p of r.report.parts) expect(p.checks[0]).toContain("종료코드 9");   // 마지막 확인을 못 한 스펙이라고 알린다
    const args = readFileSync(join(dir, "claude-args"), "utf8");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toMatch(/--mcp-config |mcp__/);
  }, 30_000);

  test("Claude가 도는 동안은 '실행 중' · 시간 제한에 걸리면 멈추고 저장된 스펙으로 · 이미 끝났으면 마무리는 아무것도 안 한다", async () => {
    const r = await cron({ env: { LYRA_CLAUDE_TIMEOUT: "1" }, claude: `cp "${dir}/latest-report.json" "${dir}/during.json"; cp "${specFile()}" "${dir}/${sunday}/spec.json"; exec sleep 20` });
    expect(json(join(dir, "during.json"))).toMatchObject({ status: "running", date: sunday });
    expect([r.code, r.report.status, r.report.parts[0].checks[0].includes("종료코드 124")]).toEqual([0, "ok", true]);
    const done = await cron({ claude: `bun run "${ROOT}/scripts/weekly-services.js" build "${specFile()}"` });
    expect([done.code, done.c.calls.length, done.report.parts[0].checks]).toEqual([0, 4, ["합성 확인"]]);
    expect(done.log).toContain("이미 끝남");
  }, 40_000);

  test("다른 주일 스펙·local 대상은 거절 · bun이 스크립트를 못 돌리면 셸이 실패를 적는다", async () => {
    const cli = async (env, ...a) => { const p = Bun.spawn(["bun", join(ROOT, "scripts/weekly-services.js"), ...a], { stdout: "pipe", stderr: "pipe", env: { ...process.env, LYRA_LOG_DIR: dir, LYRA_TARGET: "cloud", ...env } }); return [await p.exited, await new Response(p.stderr).text()]; };
    const old = join(dir, "old.json"); writeFileSync(old, JSON.stringify(partSpec("2030-03-03")));
    const [c1, e1] = await cli({}, "build", old), [c2, e2] = await cli({ LYRA_TARGET: "local" }, "build", specFile());
    expect([c1, e1.includes("이번 주일"), c2, e2.includes("local")]).toEqual([2, true, 2, true]);
    mkdirSync(join(dir, sunday), { recursive: true }); writeFileSync(join(dir, sunday, "spec.json"), JSON.stringify(partSpec("2030-03-03")));
    expect((await cli({}, "finish"))[0]).toBe(2);
    writeFileSync(join(dir, "latest-report.json"), JSON.stringify({ date: sunday, status: "ok" }));
    const r = await cron({ env: { LYRA_ROOT: dir } });
    expect([r.code, r.report.status, r.report.date]).toEqual([1, "failed", null]);
  }, 40_000);

  test("스펙이 없으면 실패로 남는다(지난주 보고가 남아 있어도)", async () => {
    writeFileSync(join(dir, "latest-report.json"), JSON.stringify({ date: "2030-01-06", status: "ok" }));
    const r = await cron({ claude: "exit 0" });
    expect([r.code, r.report.status, r.report.date]).toEqual([2, "failed", sunday]);
    expect(r.report.error).toContain("스펙이 없습니다");
  }, 30_000);

  test("한 부만 되면 7 · 역할이 다르거나 대상이 local이면 Claude를 부르지 않는다", async () => {
    const half = await cron({ claude: `cp "${specFile()}" "${dir}/${sunday}/spec.json"`, c: cloud((a) => { if (a.part === 2) throw new Error("합성 오류"); }) });
    expect([half.code, half.report.status]).toEqual([7, "partial"]);
    rmSync(join(dir, "claude-args"));
    for (const [opt, code] of [[{ role: "reviewer" }, 5], [{ target: "local" }, 2]]) {
      const r = await cron(opt);
      expect([r.code, r.report.status, existsSync(join(dir, "claude-args"))]).toEqual([code, "failed", false]);
    }
  }, 40_000);
});
