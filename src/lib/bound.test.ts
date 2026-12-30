import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { address, mustBeFlags, mustBeIds, refused, textId, wholePage } from "./bound";

describe("what a server action is handed besides the form", () => {
  it("lets text and switches through", () => {
    expect(refused()).toBeUndefined();
    expect(refused("cmb1x2y3z0000abcd", "OUT_OF_SERVICE", true, false)).toBeUndefined();
  });

  it("refuses anything the database could read as a filter, and anything missing", () => {
    for (const odd of [{ not: "" }, { equals: "cmb1" }, { in: ["a", "b"] }, ["a"], undefined, null, 7, "", "x".repeat(201), new Date(), () => "id"])
      expect(refused("cmb1", odd), JSON.stringify(odd) ?? String(odd)).toEqual({ error: expect.stringContaining("not understood") });
    expect(refused({ not: "" }, "cmb1")).toBeDefined();
  });

  it("gives server functions the same rule for an id", () => {
    expect(textId.parse("cmb1x2y3z0000abcd")).toBe("cmb1x2y3z0000abcd");
    for (const odd of [{ not: "" }, ["a"], undefined, null, 7, true, "", "x".repeat(201)]) expect(textId.safeParse(odd).success, JSON.stringify(odd) ?? String(odd)).toBe(false);
  });
});

// Every server action is a public endpoint. This reads the actions file and fails when one takes an id or a switch
// without passing it through refused() before anything else happens.
describe("every server action checks what it is handed", () => {
  const src = readFileSync("src/app/actions.ts", "utf8");
  const found = [...src.matchAll(/^export (?:const (\w+) = async|async function (\w+))\s*\(([^)]*)\)/gm)];
  const actions = found.map((m, n) => ({
    name: m[1] ?? m[2],
    params: m[3].split(",").map((p) => p.trim()).filter(Boolean).map((p) => /^(\w+)\??:\s*(.+)$/.exec(p)!.slice(1) as [string, string]),
    body: src.slice(m.index! + m[0].length, found[n + 1]?.index ?? src.length),
  }));
  const form = (type: string) => type === "FormData" || /^S(<.*>)?$/.test(type);

  it("finds every exported action", () => {
    expect(actions.length).toBe(src.match(/^export (?!interface |type )/gm)!.length);
    expect(actions.length).toBeGreaterThan(130);
    expect(src, "one action to a declaration: a second one after a comma would not be found").not.toMatch(/,\s*\w+ = async\b/);
    expect(src, "refused is the imported check, not a local stand-in").not.toMatch(/\brefused\s*=|function refused\b/);
  });

  it("is the only file of server actions", () => {
    const files = (readdirSync("src", { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f)).map((f) => f.replace(/\\/g, "/"));
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((f) => /["']use server["']/.test(readFileSync(`src/${f}`, "utf8")))).toEqual(["app/actions.ts"]);
  });

  it("takes only text, switches and the form", () => {
    for (const a of actions) for (const [name, type] of a.params) {
      if (!form(type)) expect(type, `${a.name}(${name})`).toMatch(/^(string|boolean|"\w+"( \| "\w+")*)$/);
      else expect(name, `${a.name}: only the previous answer and the form go unchecked, and neither is an id`).toMatch(/^(_|_prev|prev|fd|form)$/);
    }
  });

  it("passes each id and switch through refused() first", () => {
    for (const a of actions) {
      const names = a.params.filter(([, type]) => !form(type)).map(([name]) => name);
      if (!names.length) { expect(a.body, a.name).not.toContain("refused("); continue; }
      const at = a.body.indexOf(`refused(${names.join(", ")})`);
      expect(at, `${a.name} does not check ${names.join(", ")}`).toBeGreaterThanOrEqual(0);
      // before the check: only the return type, then either "=> " or the opening of the body with "const no = "
      const before = a.body.slice(0, at), block = /\{\s*const no = $/.test(before);
      expect(before, `${a.name} does something before it checks`).toMatch(/^(: [^=]*?)?\s*(=>\s*)?(\{\s*const no = )?$/);
      expect(a.body.slice(at), a.name).toMatch(block ? /^refused\([^)]*\);\s*if \(no\) return no;/ : /^refused\([^)]*\) \?\? /);
    }
  });
});

describe("what a server function is handed", () => {
  it("lets ids and switches through and refuses the rest", () => {
    expect(() => mustBeIds("cmb1x2y3z0000abcd", "lab:cmb1:0")).not.toThrow();
    expect(() => mustBeFlags(true, false)).not.toThrow();
    for (const odd of [{ not: "" }, { equals: "cmb1" }, ["a"], undefined, null, 7, true, "", "x".repeat(201), "a\u0000b"]) expect(() => mustBeIds("cmb1", odd), JSON.stringify(odd) ?? String(odd)).toThrow(/not understood/);
    for (const odd of ["yes", "true", "", 1, 0, null, undefined, {}, { set: true }]) expect(() => mustBeFlags(true, odd), JSON.stringify(odd) ?? String(odd)).toThrow(/not understood/);
  });

  it("answers 'not found' to text that cannot be an id, and 'bad request' to anything that is not text", () => {
    const status = (...sent: unknown[]) => { try { mustBeIds(...sent); } catch (e) { return (e as { status?: number }).status; } };
    for (const text of ["", "x".repeat(201), "a\u0000b", "a\tb", "a\nb"]) expect(status(text), JSON.stringify(text)).toBe(404);
    for (const odd of [{ not: "" }, ["a"], undefined, null, 7, true]) expect(status("cmb1", odd), JSON.stringify(odd) ?? String(odd)).toBe(400);
    expect(status("PRICE 1/2:a b", "lab:cmb1x2y3z0000abcd:3", "x".repeat(200)), "a price code and a billing handle are text").toBeUndefined();
    try { mustBeFlags("yes"); expect.unreachable(); } catch (e) { expect((e as { status?: number }).status).toBe(400); }
  });

  it("reads a page number from the address as a whole page within reach", () => {
    expect([undefined, "", "abc", "0", "-3", "0.5", "1", "1.3", "2.9", "7", "1e30", "Infinity", "-Infinity", ["2", "3"], {}].map(wholePage)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2, 7, 10_000, 10_000, 1, 1, 1]);
  });

  it("reads a word that a page's address repeats as its first", async () => {
    expect(await address(Promise.resolve({ q: ["a", "b"], page: "2", tab: undefined, odd: [{}] } as never))).toEqual({ q: "a", page: "2", tab: undefined, odd: undefined });
    expect(await address(Promise.resolve({}))).toEqual({});
  });
});

// A server function is called by an action, a page, an interface or another function. This reads every file in src/server and
// fails when a function takes an id or a switch without checking it, as a statement of its own, before anything but its permission check.
describe("every server function checks the ids and switches it is handed", () => {
  const entries = readdirSync("src/server", { withFileTypes: true });
  const files = entries.map((e) => e.name).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const sources = files.map((f) => [f, readFileSync(`src/server/${f}`, "utf8").replace(/\r\n/g, "\n")] as const);
  const fns: { at: string; name: string; params: { name: string; optional: boolean; type: string }[]; body: string; oneLine: boolean }[] = [];
  for (const [f, src] of sources) {
    for (const m of src.matchAll(/^export async function (\w+)\(/gm)) {
      const from = m.index! + m[0].length;
      let i = from, depth = 1;
      while (depth) { depth += src[i] === "(" ? 1 : src[i] === ")" ? -1 : 0; i++; }
      let args = src.slice(from, i - 1);
      // what is nested inside a type or a default value holds no argument of its own
      for (const nested of [/\{[^{}]*\}/g, /\([^()]*\)/g, /<[^<>]*>/g]) while (nested.test(args)) args = args.replace(nested, "X");
      const params = args.split(",").map((a) => a.trim()).filter(Boolean).map((a) => {
        const [, name, optional, type = ""] = /^(\w+)(\?)?(?:\s*:\s*([^=]+?))?(?:\s*=.*)?$/s.exec(a)!;
        return { name, optional: !!optional || a.includes("="), type };
      });
      const open = src.indexOf("{\n", i), close = src.indexOf("\n}\n", open);
      const body = src.slice(open + 2, close).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/[ \t]+$/gm, ""); // a comment is not a check
      fns.push({ at: `${f}: ${m[1]}`, name: m[1], params, body, oneLine: !src.slice(i, open).includes("\n") });
    }
  }
  const isId = (name: string) => /^(id|\w+Id)$/.test(name);
  const wanted = (fn: (typeof fns)[number]) => fn.params.filter((p) => p.type === "boolean" || (isId(p.name) && p.type === "string"));

  it("finds the server functions", () => {
    expect(entries.filter((e) => !e.isFile() || !e.name.endsWith(".ts")).map((e) => e.name), "every server module is a .ts file in this one folder: this test reads no other").toEqual([]);
    expect(files.length).toBeGreaterThan(25);
    expect(fns.length).toBeGreaterThan(220);
    expect(fns.filter((fn) => wanted(fn).length).length).toBeGreaterThan(140);
    expect(fns.filter((fn) => !fn.oneLine).map((fn) => fn.at), "a body that opens on a later line than its signature would be read as the next function's").toEqual([]);
  });

  it("takes an id only as text, and a switch only as true or false", () => {
    for (const fn of fns) for (const p of fn.params) {
      // "unknown" is what a form field is: the function's own schema reads it
      if (isId(p.name)) expect(p.type, `${fn.at}(${p.name})`).toMatch(/^(string|unknown)$/);
      // an id that may be missing means "every record" where it is left out: only the one list that is meant to work that way
      if (isId(p.name) && p.optional) expect(fn.name, `${fn.at}(${p.name}) is optional`).toBe("unfiledResults");
      if (isId(p.name) && p.type === "unknown") expect(fn.body, `${fn.at} reads ${p.name} with its own schema`).toMatch(new RegExp(`\\.parse\\(${p.name}\\)`));
      // no type written: the default's type, which nothing checks at run time. A switch written this way would go unseen.
      if (!p.type) expect(["now", "q", "page", "days", "by"], `${fn.at}(${p.name}) has no type written`).toContain(p.name);
      if (/Ids$/.test(p.name)) expect(["onTeams", "closedRecords"], `${fn.at}(${p.name}): a list of ids from outside needs its own check`).toContain(fn.name);
      if (/\bboolean\b/.test(p.type)) expect(p.type, `${fn.at}(${p.name})`).toBe("boolean");
    }
  });

  it("checks each one before it does anything but check the permission", () => {
    const names = "(?:\\w+, )*NAME(?:, \\w+)*"; // bare names only: not actor.id, not String(id)
    for (const fn of fns) for (const p of wanted(fn)) {
      const own = p.type === "boolean"
        ? `^  (?:mustBeIds\\([\\w, ]*\\); )?mustBeFlags\\(${names}\\);$|^  \\[[\\w, ]+\\] = \\[.*z\\.boolean\\(\\)\\.parse\\(NAME\\).*\\];$`
        : `^  ${p.optional ? "(?:if \\(NAME !== undefined\\) )?" : ""}mustBeIds\\(${names}\\);(?: mustBeFlags\\([\\w, ]*\\);)?$|^  NAME = (?:textId|fromPage)\\.parse\\(NAME\\);$|^  \\[[\\w, ]+\\] = \\[.*(?:textId|fromPage)\\.parse\\(NAME\\).*\\];$`;
      const found = new RegExp(own.replace(/NAME/g, p.name), "m").exec(fn.body);
      expect(found, `${fn.at} does not check ${p.name}`).not.toBeNull();
      const before = fn.body.slice(0, fn.body.lastIndexOf("\n", found!.index) + 1).split("\n").filter((line) => line.trim());
      // whole lines only: the permission check, and the checks themselves in the few forms they are written in
      for (const line of before) expect(line, `${fn.at} does this before it checks ${p.name}`).toMatch(/^  (?:(?:await )?authorize\([^;]*\);|mustBeIds\([\w, ]*\);(?: mustBeFlags\([\w, ]*\);)?|mustBeFlags\([\w, ]*\);|if \((\w+) !== undefined\) mustBeIds\(\1\);|if \(typeof (\w+) === "string"\) mustBeIds\(\2\);|(\w+) = (?:textId|fromPage)\.parse\(\3\);|\[[\w, ]+\] = \[(?:(?:textId|fromPage)(?:\.optional\(\))?|z\.boolean\(\))\.parse\(\w+\)(?:, (?:(?:textId|fromPage)(?:\.optional\(\))?|z\.boolean\(\))\.parse\(\w+\))*\];)$/);
    }
  });

  it("has no other kind of exported function that takes an id from outside", () => {
    const all = sources.map(([, src]) => src).join("\n");
    expect(all, "one way to export a function: the kind this test reads").not.toMatch(/^export (?:\{|default|\*|async function\s*\*|async function \w+<)/m);
    expect(all, "the checks are the imported ones, not local stand-ins").not.toMatch(/(?:const|let|var|function) (?:mustBeIds|mustBeFlags|textId)\b/);
    expect(sources.filter(([, src]) => /\bfromPage\b/.test(src)).map(([f]) => f)).toEqual(["billing.ts"]);
    const others = [...all.matchAll(/^export (?:const|function) (\w+)\s*(?:=\s*(?:async\s*)?\(|\(|=\s*[A-Za-z_]\w*;)/gm)].map((m) => m[1]);
    // Helpers and builders that server functions call. Those that take a patient's id are handed one already checked or read from the database.
    const helpers = ["ageOn", "capabilityStatement", "careGapsOf", "chartFacts", "chartForTask", "dayBounds", "derive", "inCatalogueUnit", "knownTest", "labResultData", "outsideTeam", "teamOnly", "toScoreInput", "toVitalSets", "visionModel"];
    expect(others.sort()).toEqual(helpers);
    // every other export is a type or a plain value: nothing callable hides in a wrapper, a class or an object
    const rest = [...all.matchAll(/^export (?!type |interface |async function \w+\()(.*)$/gm)].map((m) => m[1]).filter((line) => !helpers.some((h) => new RegExp(`^(?:const|function) ${h}\\b`).test(line)));
    expect(rest.length).toBeGreaterThan(20);
    for (const line of rest) expect(line, "an export that is neither a server function, a pinned helper nor a plain value").toMatch(/^const \w+(?:: [^=]+)? = (?:z\.|(?!.*(?:=>|\bfunction\b|\basync\b)))/); // a zod schema may hold a small function of its own
  });
});

describe("every page reads its address through address()", () => {
  it("so that a repeated word cannot reach it as a list", () => {
    const all = (readdirSync("src", { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f)).map((f) => [f.replace(/\\/g, "/"), readFileSync(`src/${f}`, "utf8")] as const);
    expect(all.filter(([, s]) => /useSearchParams/.test(s)).map(([f]) => f), "nothing reads the address in the browser").toEqual([]);
    const pages = all.filter(([f, s]) => ((f.startsWith("app/") && !f.startsWith("app/api/")) || f.startsWith("components/")) && /searchParams/.test(s)); // the interfaces read theirs with .get(), which gives one value
    expect(pages.length).toBeGreaterThanOrEqual(20);
    for (const [f, s] of pages) {
      // the word appears as the page's own argument (named last, typed as a promise) and inside address(), nowhere else
      const left = s.replace(/address\(searchParams\)/g, "").replace(/searchParams \}: \{/g, "").replace(/searchParams: Promise</g, "");
      expect(/searchParams/.test(left), `${f}: searchParams may appear only as "searchParams }: {", "searchParams: Promise<" and "address(searchParams)"`).toBe(false);
      expect(/import \{ (?:\w+, )*address(?:, \w+)* \} from "@\/lib\/bound";/.test(s), `${f}: address is imported from @/lib/bound`).toBe(true);
      expect(/(?:const|let|var|function) address\b/.test(s), `${f}: address is the imported helper, not a local stand-in`).toBe(false);
    }
  });
});
