// Unit tests for Nano Chat memory (MEMORY.md in the browser).
//
// These tests extract the shipped code straight from apps/nano-chat.html —
// the pure functions between __MEMORY_BEGIN__ / __MEMORY_END__ plus the
// planner helpers — and run them in a VM, so they test what actually ships,
// not a copy. Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "apps", "nano-chat.html"), "utf8");

function extractBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start);
  assert.ok(start >= 0, `${startMarker} not found`);
  assert.ok(end > start, `${endMarker} not found`);
  return html.slice(start, end);
}

// Extract a top-level `function name(...) {...}` by brace matching.
function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `function ${name} not found`);
  const brace = source.indexOf("{", start);
  let depth = 0;
  for (let i = brace; i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

const memorySrc = extractBetween("// __MEMORY_BEGIN__", "// __MEMORY_END__");
const plannerSrc = [
  extractFunction(html, "planFromParsed"),
  extractFunction(html, "plannerSystemPrompt"),
].join("\n");

const sandbox = { console };
vm.createContext(sandbox);
vm.runInContext(`${memorySrc}\n${plannerSrc}`, sandbox);
const {
  seedMemoryText,
  normalizeMemory,
  memoryStats,
  appendMemoryEntry,
  replaceMemoryEntry,
  removeMemoryEntry,
  stripMemoryComment,
  ensureMemoryComment,
  memoryEntryDate,
  readMemorySection,
  truncateMemoryForContext,
  runMemoryTool,
  resolveMemorySection,
  fallbackMemorySummary,
  memorySummaryHash,
  renderMemoryMarkdown,
  planFromParsed,
  plannerSystemPrompt,
} = sandbox;

const TODAY = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
})();

test("seed is empty sections only — no fake facts", () => {
  const seed = seedMemoryText();
  for (const section of ["Profile", "Facts", "Preferences", "People", "Projects", "Log"]) {
    assert.ok(seed.includes(`## ${section}`), `missing ## ${section}`);
  }
  assert.ok(seed.startsWith("# MEMORY.md\n"));
  assert.equal(normalizeMemory(seed), seed, "seed must already be normalized");
  assert.equal(memoryStats(seed).bullets, 0, "seed must not invent entries");
  assert.ok(!seed.includes("Example:"), "seed must not contain example facts");
  assert.ok(!seed.includes("Ada"), "seed must not name invented people");
  assert.ok(!seed.includes("### "), "seed log has no dated heading");
  assert.ok(!seed.includes("Memory seeded."), "seed has no fake log entry");
});

test("seed is the same every time (no date dependence)", () => {
  assert.equal(seedMemoryText(), seedMemoryText(), "seed must not depend on the date");
});

test("normalize adds missing sections in canonical order", () => {
  const out = normalizeMemory("# MEMORY.md\n\n## Facts\n- a\n");
  const order = ["Profile", "Facts", "Preferences", "People", "Projects", "Log"]
    .map((s) => out.indexOf(`## ${s}`));
  assert.ok(order.every((i) => i >= 0), "all sections present");
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "sections in canonical order");
});

test("normalize is idempotent and cleans messy input", () => {
  const messy = "# MEMORY.md\r\n\r\n\r\n## Facts  \n- dup   \n- dup\n- keep\n\n## Facts\n- merged\n\n## Log\n- undated note\n### 2026-01-02\n- newer\n### 2026-01-01\n- older\n";
  const once = normalizeMemory(messy);
  assert.equal(normalizeMemory(once), once, "normalize must be idempotent");
  assert.equal((once.match(/^- dup \(\d{4}-\d{2}-\d{2}\)$/m) || []).length, 1, "duplicate bullet removed, survivor is date-stamped");
  assert.ok(once.includes("- merged"), "duplicate section heading merged");
  assert.ok(!once.includes("  \n"), "trailing whitespace trimmed");
  assert.ok(!once.includes("\r"), "CRLF normalized");
  // Log: newest first, undated line moved under today's heading.
  assert.ok(once.indexOf("### 2026-01-02") < once.indexOf("### 2026-01-01"), "log newest-first");
  assert.ok(once.includes(`### ${TODAY}\n- undated note`), "undated log line dated today");
});

test("normalize stamps undated fact bullets with today, never Log bullets", () => {
  const out = normalizeMemory("# MEMORY.md\n\n## Facts\n- hand-typed fact\n- already dated (2020-01-02)\n\n## Log\n### 2020-01-03\n- old log line\n");
  assert.ok(out.includes(`- hand-typed fact (${TODAY})`), "undated fact gets today's date");
  assert.ok(out.includes("- already dated (2020-01-02)"), "existing date is kept, not overwritten");
  assert.ok(!out.includes("- old log line ("), "log bullets are never inline-dated");
});

test("normalize preserves unknown sections after the known ones", () => {
  const out = normalizeMemory("## Recipes\n- soup\n\n## Facts\n- a\n");
  assert.ok(out.includes("## Recipes"));
  assert.match(out, /^- soup \(\d{4}-\d{2}-\d{2}\)$/m, "bullets in unknown sections are date-stamped too");
  assert.ok(out.indexOf("## Log") < out.indexOf("## Recipes"), "unknown section last");
});

test("append writes to the right section, date-stamps the bullet, rejects duplicates", () => {
  const seed = seedMemoryText();
  const r1 = appendMemoryEntry(seed, { section: "Preferences", entry: "likes oat milk" });
  assert.ok(r1.added);
  assert.equal(r1.section, "Preferences");
  assert.match(r1.md, /^- likes oat milk \(\d{4}-\d{2}-\d{2}\)$/m, "fact bullet carries its save date");
  const idx = r1.md.indexOf("## Preferences");
  assert.ok(r1.md.indexOf("- likes oat milk") > idx, "bullet is under Preferences");

  const r2 = appendMemoryEntry(r1.md, { section: "preferences", entry: "likes oat milk" });
  assert.equal(r2.added, false, "duplicate is not added twice");
  assert.equal(r2.reason, "already saved");
  assert.ok(r2.existing.includes("likes oat milk"), "duplicate reply names the saved bullet");
});

test("append dedupes ignoring the save date", () => {
  const r1 = appendMemoryEntry("", { section: "Facts", entry: "likes oat milk" });
  assert.ok(r1.added);
  // Same fact re-saved on a later day is still a duplicate, not a second bullet.
  const r2 = appendMemoryEntry(r1.md, { section: "Facts", entry: "likes oat milk", date: "2027-01-15" });
  assert.equal(r2.added, false);
  assert.equal(r2.reason, "already saved");
  assert.match(r2.existing, /^- likes oat milk \(\d{4}-\d{2}-\d{2}\)$/, "duplicate reply shows the stored dated bullet");
  assert.equal((r2.md.match(/^- likes oat milk/gm) || []).length, 1, "still one bullet");
  // Normalize also collapses the same entry saved under two dates.
  const doubled = normalizeMemory("# MEMORY.md\n\n## Facts\n- likes oat milk (2026-01-01)\n- likes oat milk (2026-02-02)\n");
  assert.equal((doubled.match(/^- likes oat milk/gm) || []).length, 1, "same fact under two dates collapses to one");
});

test("append cleans the entry and falls back sensibly", () => {
  const r = appendMemoryEntry("", { section: "nonsense", entry: "  -   hello   world  " });
  assert.ok(r.added);
  assert.equal(r.section, "Facts", "unknown section falls back to Facts");
  assert.equal(r.entry, "hello world");
  assert.match(r.md, /^- hello world \(\d{4}-\d{2}-\d{2}\)$/m, "cleaned bullet is date-stamped");

  assert.equal(appendMemoryEntry("", { entry: "   " }).added, false, "empty entry rejected");
  assert.equal(
    appendMemoryEntry("", { entry: "x".repeat(501) }).added,
    false,
    "over-long entry rejected",
  );
  assert.equal(appendMemoryEntry("", { entry: "x".repeat(500) }).added, true, "500 chars ok");
});

test("append to Log creates today's dated heading at the top", () => {
  const r = appendMemoryEntry(seedMemoryText(), { section: "log", entry: "shipped the memory feature" });
  assert.ok(r.added);
  assert.equal(r.date, TODAY);
  const logIdx = r.md.indexOf("## Log");
  const headIdx = r.md.indexOf(`### ${TODAY}`, logIdx);
  assert.ok(headIdx > logIdx, "dated heading under Log");
  assert.ok(r.md.indexOf("- shipped the memory feature") > headIdx);
  assert.ok(!r.md.includes("- shipped the memory feature ("), "Log bullets are not double-dated");

  const r2 = appendMemoryEntry(r.md, { section: "Log", entry: "second note today" });
  assert.ok(r2.added);
  assert.equal((r2.md.match(new RegExp(`### ${TODAY}`, "g")) || []).length, 1, "one heading per day");
});

test("read returns whole file, one section, or search hits", () => {
  const md = appendMemoryEntry(seedMemoryText(), { section: "Facts", entry: "dog is called Biscuit" }).md;
  assert.equal(readMemorySection(md, ""), normalizeMemory(md), "empty query returns whole file");
  const facts = readMemorySection(md, "facts");
  assert.ok(facts.startsWith("## Facts"));
  assert.ok(facts.includes("Biscuit"));
  assert.match(facts, /\(\d{4}-\d{2}-\d{2}\)/, "read results include the save date");
  assert.ok(!facts.includes("## Preferences"), "section read is scoped");
  const hits = readMemorySection(md, "biscuit");
  assert.ok(hits.includes("## Facts") && hits.includes("Biscuit"));
  assert.ok(readMemorySection(md, "zzzz-no-such-thing").startsWith("No matches for"));
});

test("memoryStats counts entries and finds the latest log date", () => {
  const stats = memoryStats(seedMemoryText());
  assert.equal(stats.bullets, 0, "empty seed has no entries");
  assert.equal(stats.latestDate, null, "empty seed has no log date");
  // (spread into this realm: values built inside the vm have another Array prototype)
  assert.deepEqual([...stats.sections], ["Profile", "Facts", "Preferences", "People", "Projects", "Log"]);
  assert.ok(stats.chars > 0);
  const withLog = appendMemoryEntry(seedMemoryText(), { section: "Log", entry: "first note" }).md;
  assert.equal(memoryStats(withLog).bullets, 1, "one log entry counted");
  assert.equal(memoryStats(withLog).latestDate, TODAY, "latest log date found");
});

test("memoryStats chars exclude the invisible storage comment", () => {
  const seed = seedMemoryText();
  const stats = memoryStats(seed);
  assert.ok(stats.chars > 0, "visible headings still count");
  assert.ok(stats.chars < seed.length, "comment bytes are not counted");
  assert.ok(!String(stats.chars).includes("272"), "no stale comment length");
  const withFact = appendMemoryEntry(seed, { section: "Facts", entry: "likes oat milk" }).md;
  assert.equal(memoryStats(withFact).chars, memoryStats(seed).chars + "- likes oat milk (".length + TODAY.length + ")".length + 1, "chars grow by the visible bullet only");
});

test("stripMemoryComment / ensureMemoryComment round-trip the storage comment", () => {
  const seed = seedMemoryText();
  const stripped = stripMemoryComment(seed);
  assert.ok(!stripped.includes("<!--"), "comment removed for editing");
  assert.ok(stripped.includes("## Facts"), "sections survive stripping");
  const restored = ensureMemoryComment(stripped);
  assert.ok(restored.includes("<!-- Long-term memory for Nano Chat."), "comment put back on save");
  assert.equal(ensureMemoryComment(restored), restored, "comment is not duplicated");
  assert.equal(normalizeMemory(restored), normalizeMemory(seed), "round-trip is storage-identical to the seed");
});

test("memoryEntryDate pulls the save date off a bullet", () => {
  assert.equal(memoryEntryDate("- likes oat milk (2026-12-02)"), "2026-12-02");
  assert.equal(memoryEntryDate("- undated bullet"), null);
  assert.equal(memoryEntryDate("- log line"), null);
});

test("replaceMemoryEntry edits text and keeps the original save date", () => {
  const md = appendMemoryEntry(seedMemoryText(), { section: "Facts", entry: "likes oat milk" }).md;
  const r = replaceMemoryEntry(md, { section: "Facts", oldText: "likes oat milk", newText: "likes oat milk with honey" });
  assert.equal(r.changed, true);
  assert.ok(r.md.includes(`- likes oat milk with honey (${TODAY})`), "edited bullet keeps its original save date");
  assert.equal((r.md.match(/oat milk/g) || []).length, 1, "old text is gone, no duplicate");
  assert.equal(replaceMemoryEntry(r.md, { section: "Facts", oldText: "no such fact", newText: "x" }).changed, false, "missing entry is not found");
  assert.equal(replaceMemoryEntry(r.md, { section: "Facts", oldText: "likes oat milk with honey", newText: "likes oat milk with honey" }).changed, false, "unchanged edit is a no-op");
  assert.equal(replaceMemoryEntry(r.md, { section: "Facts", oldText: "likes oat milk with honey", newText: "   " }).changed, false, "empty replacement is a no-op");
  assert.equal(replaceMemoryEntry(r.md, { section: "Facts", oldText: "likes oat milk with honey", newText: "x".repeat(501) }).changed, false, "over-long replacement rejected");
});

test("replaceMemoryEntry edits inside one Log date group only", () => {
  let md = appendMemoryEntry(seedMemoryText(), { section: "Log", entry: "morning run", date: "2026-01-01" }).md;
  md = appendMemoryEntry(md, { section: "Log", entry: "evening walk", date: "2026-01-02" }).md;
  const r = replaceMemoryEntry(md, { section: "Log", date: "2026-01-02", oldText: "evening walk", newText: "evening swim" });
  assert.equal(r.changed, true);
  assert.ok(r.md.includes("### 2026-01-02\n- evening swim"), "only the requested group changed");
  assert.ok(r.md.includes("### 2026-01-01\n- morning run"), "the other group is untouched");
  assert.ok(!r.md.includes("evening swim ("), "log bullets are never inline-dated");
  assert.equal(replaceMemoryEntry(md, { section: "Log", date: "2026-01-02", oldText: "morning run", newText: "x" }).changed, false, "an entry from another group is not found in this group");
});

test("removeMemoryEntry deletes one bullet, scoped by Log date group", () => {
  let md = appendMemoryEntry(seedMemoryText(), { section: "Facts", entry: "gone soon" }).md;
  md = appendMemoryEntry(md, { section: "Facts", entry: "stays" }).md;
  const r = removeMemoryEntry(md, { section: "Facts", text: "gone soon" });
  assert.equal(r.changed, true);
  assert.ok(!r.md.includes("gone soon"), "entry removed");
  assert.ok(r.md.includes("- stays ("), "other entries kept");
  assert.equal(removeMemoryEntry(r.md, { section: "Facts", text: "gone soon" }).changed, false, "second delete is not found");

  let log = appendMemoryEntry(seedMemoryText(), { section: "Log", entry: "morning run", date: "2026-01-01" }).md;
  log = appendMemoryEntry(log, { section: "Log", entry: "evening walk", date: "2026-01-02" }).md;
  const r2 = removeMemoryEntry(log, { section: "Log", date: "2026-01-01", text: "morning run" });
  assert.equal(r2.changed, true);
  assert.ok(r2.md.includes("### 2026-01-02\n- evening walk"), "the other day's entry survives");
  assert.ok(!r2.md.includes("### 2026-01-01"), "empty date group is dropped");
});

test("truncate keeps durable sections and drops old log first", () => {
  let md = seedMemoryText();
  md = appendMemoryEntry(md, { section: "Facts", entry: "keep me" }).md;
  // One entry per old date so truncation drops whole old date groups first.
  for (let i = 1; i <= 30; i++) {
    const day = String(i).padStart(2, "0");
    md = appendMemoryEntry(md, { section: "Log", entry: `old note ${day}`, date: `2020-01-${day}` }).md;
  }
  const cut = truncateMemoryForContext(md, 800);
  assert.ok(cut.length <= 800 + 120, `truncated length ${cut.length}`);
  assert.ok(cut.includes("- keep me"), "Facts survive truncation");
  assert.ok(cut.includes("older entries omitted"), "truncation is labelled");
  assert.ok(cut.includes("2020-01-30"), "newest old log entries are kept");
  assert.ok(!cut.includes("2020-01-01"), "oldest log entries are dropped first");
  assert.equal(truncateMemoryForContext(md, 100000), normalizeMemory(md), "short doc unchanged");
});

test("runMemoryTool dispatches read and append purely", () => {
  const md = seedMemoryText();
  const read = runMemoryTool({ tool: "memory_read", query: "Preferences" }, md);
  assert.equal(read.changed, false);
  assert.ok(read.text.startsWith("## Preferences"));

  const wrote = runMemoryTool(
    { tool: "memory_append", entry: "prefers tea over coffee", section: "Preferences" },
    md,
  );
  assert.equal(wrote.changed, true);
  assert.ok(wrote.md.includes("- prefers tea over coffee"));
  assert.match(wrote.md, /^- prefers tea over coffee \(\d{4}-\d{2}-\d{2}\)$/m, "tool write is date-stamped");
  assert.ok(wrote.text.includes("Saved to MEMORY.md"));
  assert.match(wrote.text, /\(\d{4}-\d{2}-\d{2}\)/, "tool confirmation shows the save date");

  const dup = runMemoryTool(
    { tool: "memory_append", entry: "prefers tea over coffee", section: "Preferences" },
    wrote.md,
  );
  assert.equal(dup.changed, false);
  assert.ok(dup.text.includes("Already in MEMORY.md"));

  const empty = runMemoryTool({ tool: "memory_append", entry: "  " }, md);
  assert.equal(empty.changed, false);
  assert.equal(runMemoryTool({ tool: "get_time" }, md), null, "unknown tool is not a memory tool");
});

test("resolveMemorySection maps aliases, including Profile", () => {
  assert.equal(resolveMemorySection("prefs"), "Preferences");
  assert.equal(resolveMemorySection("JOURNAL"), "Log");
  assert.equal(resolveMemorySection("profile"), "Profile");
  assert.equal(resolveMemorySection("About Me"), "Profile");
  assert.equal(resolveMemorySection("identity"), "Profile");
  assert.equal(resolveMemorySection(""), "Facts");
  assert.equal(resolveMemorySection(undefined), "Facts");
});

test("append routes identity facts to Profile", () => {
  const r = appendMemoryEntry(seedMemoryText(), { section: "profile", entry: "Dhruv Arya, lives in San Carlos, CA" });
  assert.ok(r.added);
  assert.equal(r.section, "Profile");
  assert.ok(r.md.indexOf("- Dhruv Arya, lives in San Carlos, CA") > r.md.indexOf("## Profile"), "bullet is under Profile");
  assert.ok(r.md.indexOf("## Profile") < r.md.indexOf("## Facts"), "Profile is the first section");
});

test("fallbackMemorySummary counts sections and names the most recent entries", () => {
  assert.equal(fallbackMemorySummary(seedMemoryText()), "No entries saved yet.");
  let md = appendMemoryEntry(seedMemoryText(), { section: "Profile", entry: "Dhruv Arya", date: "2026-12-01" }).md;
  md = appendMemoryEntry(md, { section: "Facts", entry: "Favourite playground is Heron Park", date: "2026-12-02" }).md;
  md = appendMemoryEntry(md, { section: "Preferences", entry: "Prefers pizza on Fridays", date: "2026-12-02" }).md;
  md = appendMemoryEntry(md, { section: "Log", entry: "Tried the new slide", date: "2026-12-02" }).md;
  const sum = fallbackMemorySummary(md);
  assert.match(sum, /4 saved entries/, "total count");
  assert.ok(sum.includes("Profile 1"), "profile counted");
  assert.ok(sum.includes("Facts 1"), "facts counted");
  assert.ok(sum.includes("Log 1"), "log counted");
  assert.ok(sum.includes("Favourite playground is Heron Park (2026-12-02)"), "most recent fact named with its date");
  assert.ok(sum.includes("Tried the new slide (2026-12-02)"), "most recent log named with its group date");
  assert.ok(!sum.includes("Dhruv Arya"), "only the three most recent entries are named — the older profile entry is cut off");
  assert.equal(fallbackMemorySummary(md), sum, "fallback is deterministic");
});

test("memorySummaryHash is stable and changes with the catalog", () => {
  const md = appendMemoryEntry(seedMemoryText(), { section: "Facts", entry: "likes oat milk" }).md;
  assert.equal(memorySummaryHash(md), memorySummaryHash(md), "same catalog, same hash");
  assert.notEqual(memorySummaryHash(md), memorySummaryHash(seedMemoryText()), "different catalog, different hash");
  assert.match(memorySummaryHash(md), /^[0-9a-f]+$/, "hash is hex");
});

test("renderMemoryMarkdown renders headings, bullets, bold, italic and code", () => {
  const html = renderMemoryMarkdown("# MEMORY.md\n\n## Facts\n- likes **oat milk**\n- prefers *tea* over coffee\n- runs `npm test` daily\n\n## Log\n### 2026-12-02\n- tried the slide\n");
  assert.ok(html.includes("<h1>MEMORY.md</h1>"), "title heading");
  assert.ok(html.includes("<h2>Facts</h2>"), "section heading");
  assert.ok(html.includes("<h3>2026-12-02</h3>"), "log date heading");
  assert.ok(html.includes("<ul><li>likes <strong>oat milk</strong></li>"), "bullets grouped in a list, bold inline");
  assert.ok(html.includes("<li>prefers <em>tea</em> over coffee</li>"), "italic inline");
  assert.ok(html.includes("<li>runs <code>npm test</code> daily</li>"), "code span inline");
  assert.ok(html.includes("<li>tried the slide</li>"), "log bullet rendered");
  assert.ok(!html.includes("<input"), "rendered view has no inputs");
});

test("renderMemoryMarkdown escapes raw HTML and strips the storage comment", () => {
  const md = "# MEMORY.md\n<!-- Long-term memory for Nano Chat. -->\n\n## Facts\n- <script>alert(1)</script>\n- <b>not bold</b> and <img src=x onerror=alert(1)>\n";
  const html = renderMemoryMarkdown(md);
  assert.ok(!html.includes("<script>"), "script tag never injected");
  assert.ok(!html.includes("<img"), "img tag never injected");
  assert.ok(!html.includes("<b>not bold</b>"), "raw HTML tags never pass through");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), "raw HTML shows as text");
  assert.ok(html.includes("&lt;b&gt;not bold&lt;/b&gt;"), "angle brackets are escaped");
  assert.ok(!html.includes("<!--"), "storage comment never shows");
  assert.ok(!html.includes("Long-term memory for Nano Chat"), "comment text never shows");
});

test("renderMemoryMarkdown keeps code spans literal and handles plain text", () => {
  const html = renderMemoryMarkdown("- runs `**not bold** and *not italic*`\n");
  assert.ok(html.includes("<code>**not bold** and *not italic*</code>"), "asterisks inside code spans stay literal");
  assert.ok(!html.includes("<strong>"), "no bold inside a code span");
  assert.equal(renderMemoryMarkdown(""), "", "empty input renders empty");
  assert.equal(
    renderMemoryMarkdown("first line\nsecond line\n\nnext paragraph"),
    "<p>first line<br>second line</p>\n<p>next paragraph</p>",
    "plain lines join into paragraphs",
  );
  const seeded = renderMemoryMarkdown(seedMemoryText());
  assert.ok(seeded.includes("<h2>Profile</h2>"), "seed renders all sections");
  assert.ok(!seeded.includes("<li>"), "seed has no bullets to render");
});

test("shipped memory tool descriptions route identity facts to Profile", () => {
  assert.ok(html.includes("Profile is for stable identity facts"), "memory_append description explains Profile");
  assert.ok(html.includes("Profile, Facts, Preferences, People, Projects, or Log"), "memory_append section list includes Profile");
  assert.ok(html.includes("(Profile, Facts, Preferences, People, Projects, Log)"), "memory_read section list includes Profile");
  assert.ok(html.includes("Profile is for stable identity facts (name, timezone, household"), "planner guidance routes identity to Profile");
});

test("planFromParsed carries memory fields through", () => {
  const defs = [{ name: "memory_append" }, { name: "memory_read" }, { name: "get_time" }];
  const plan = planFromParsed(
    { tool: "memory_append", entry: "likes oat milk", section: "Preferences" },
    defs,
  );
  assert.equal(plan.tool, "memory_append");
  assert.equal(plan.entry, "likes oat milk");
  assert.equal(plan.section, "Preferences");

  const read = planFromParsed({ tool: "memory_read", query: "Preferences" }, defs);
  assert.equal(read.tool, "memory_read");
  assert.equal(read.query, "Preferences");

  assert.equal(planFromParsed({ tool: "none" }, defs), null);
  assert.equal(planFromParsed({ tool: "nope" }, defs), null);
});

test("planner prompt omits memory guidance when memory tools are absent", () => {
  const noMemory = plannerSystemPrompt([{ name: "get_time", description: "Returns the time." }]);
  assert.ok(!noMemory.includes("memory_append"), "no memory guidance without memory tools");
  assert.ok(!noMemory.includes("memory_read"), "no memory guidance without memory tools");
  const withMemory = plannerSystemPrompt([
    { name: "memory_append", description: "Saves one fact." },
    { name: "memory_read", description: "Reads memory." },
  ]);
  assert.ok(withMemory.includes("memory_append"), "memory guidance present with memory tools");
  assert.ok(withMemory.includes("memory_read"));
});

test("planner prompt lists the memory tools and their args", () => {
  const defs = [
    { name: "memory_append", description: "Saves one fact to MEMORY.md." },
    { name: "memory_read", description: "Reads MEMORY.md." },
  ];
  const prompt = plannerSystemPrompt(defs);
  assert.ok(prompt.includes("memory_append"));
  assert.ok(prompt.includes("memory_read"));
  assert.ok(prompt.includes("entry="), "planner is told about the entry field");
  assert.ok(prompt.includes("section="), "planner is told about the section field");
});
