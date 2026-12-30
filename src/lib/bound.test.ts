import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { address, mustBeFlags, mustBeIds, refused, textId } from "./bound";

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
    for (const odd of [{ not: "" }, { equals: "cmb1" }, ["a"], undefined, null, 7, true, "", "x".repeat(201)]) expect(() => mustBeIds("cmb1", odd), JSON.stringify(odd) ?? String(odd)).toThrow(/not understood/);
    for (const odd of ["yes", "true", "", 1, 0, null, undefined, {}, { set: true }]) expect(() => mustBeFlags(true, odd), JSON.stringify(odd) ?? String(odd)).toThrow(/not understood/);
  });

  it("reads a word that a page's address repeats as its first", async () => {
    expect(await address(Promise.resolve({ q: ["a", "b"], page: "2", tab: undefined, odd: [{}] } as never))).toEqual({ q: "a", page: "2", tab: undefined, odd: undefined });
    expect(await address(Promise.resolve({}))).toEqual({});
  });
});

// A server function is called by an action, a page, an interface or another function. This reads every file in src/server and
// fails when a function takes an id or a switch without checking it before the database is touched or anything else is called.
describe("every server function checks the ids and switches it is handed", () => {
  const files = readdirSync("src/server").filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const fns: { at: string; params: [string, string][]; body: string }[] = [];
  for (const f of files) {
    const src = readFileSync(`src/server/${f}`, "utf8").replace(/\r\n/g, "\n");
    for (const m of src.matchAll(/^export async function (\w+)\(/gm)) {
      const from = m.index! + m[0].length;
      let i = from, depth = 1;
      while (depth) { depth += src[i] === "(" ? 1 : src[i] === ")" ? -1 : 0; i++; }
      let args = src.slice(from, i - 1);
      while (/\{[^{}]*\}/.test(args)) args = args.replace(/\{[^{}]*\}/g, "X"); // the fields of an object type are not arguments
      const open = src.indexOf("{\n", i), close = src.indexOf("\n}\n", open);
      fns.push({ at: `${f}: ${m[1]}`, params: [...args.matchAll(/(\w+)\??:\s*(string|boolean)\s*(?=,|$)/g)].map((p) => [p[1], p[2]]), body: src.slice(open + 2, close) });
    }
  }
  const wanted = (params: [string, string][]) => params.filter(([name, type]) => type === "boolean" || /^(id|\w+Id)$/.test(name));

  it("finds the server functions", () => {
    expect(files.length).toBeGreaterThan(25);
    expect(fns.length).toBeGreaterThan(220);
    expect(fns.filter((fn) => wanted(fn.params).length).length).toBeGreaterThan(140);
  });

  it("checks each one before it reads, writes or calls anything", () => {
    for (const fn of fns) {
      const head = fn.body.slice(0, fn.body.search(/\b(db|tx)\.|await (?!authorize\()|$/)); // the permission check and the checks on what was handed in
      for (const [name, type] of wanted(fn.params)) {
        const checked = type === "boolean"
          ? new RegExp(`mustBeFlags\\([^)]*\\b${name}\\b[^)]*\\)|z\\.boolean\\(\\)\\.parse\\(${name}\\)`)
          : new RegExp(`mustBeIds\\([^)]*\\b${name}\\b[^)]*\\)|(textId|fromPage)\\.parse\\(${name}\\)`);
        expect(head, `${fn.at} does not check ${name} before using it`).toMatch(checked);
      }
    }
  });

  it("has no other kind of exported function that takes an id from outside", () => {
    const others = files.flatMap((f) => [...readFileSync(`src/server/${f}`, "utf8").matchAll(/^export (?:const (\w+) = async|function (\w+))\s*\(([^)]*)/gm)].filter((m) => /\b(id|\w+Id)\??: string\b/.test(m[3])).map((m) => m[1] ?? m[2]));
    // two helpers that server functions call with an id they have already checked or read from the database, and one that only builds a row
    expect(others.sort()).toEqual(["careGapsOf", "labResultData", "outsideTeam"]);
  });
});

describe("every page reads its address through address()", () => {
  it("so that a repeated word cannot reach it as a list", () => {
    const pages = (readdirSync("src/app", { recursive: true }) as string[]).filter((f) => f.endsWith(".tsx")).map((f) => [f, readFileSync(`src/app/${f}`, "utf8")] as const).filter(([, s]) => /\bsearchParams\b/i.test(s));
    expect(pages.length).toBeGreaterThanOrEqual(20);
    for (const [f, s] of pages) expect(s, f).not.toMatch(/(?<!address\()\bsearchParams\b(?!\s*[:,}])|useSearchParams/);
  });
});
