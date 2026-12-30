import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { refused, textId } from "./bound";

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
