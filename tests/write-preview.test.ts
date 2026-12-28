import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";

const exec = promisify(execFile);
const dist = path.resolve(import.meta.dirname ?? ".", "../dist/index.js");

// Words that name a change to the service. A new command that uses one needs a preview.
const WRITES =
  /(^|[ -])(add|archive|clear|close|create|delete|disable|edit|enable|import|invite|join|leave|move|pin|post|quote|react|reboot|remove|rename|reopen|reset|restore|send|set|unarchive|unpin|update|upload)($|[ -])/;

// Commands that match a word above but change nothing on the service.
const NOT_WRITES = new Set(["config set", "rename-audit"]);

type Page = { name: string; text: string };

// Each help page is a new process. A large CLI has over 100, and starting them all at once leaves
// no processor time for the other tests on a small CI machine.
const AT_ONCE = 4;
let running = 0;
const waiting: (() => void)[] = [];

async function helpPage(name: string[]): Promise<string> {
  if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else running++;
  try {
    return (await exec(process.execPath, [dist, ...name, "--help"])).stdout;
  } finally {
    // Hand the place to the next one, or give it up.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** The help page of every command that has no subcommands, at any depth. */
async function leaves(name: string[] = []): Promise<Page[]> {
  const text = await helpPage(name);
  const listed = text.split(/^Commands:$/m)[1] ?? "";
  const subs = [...listed.matchAll(/^ {2}([a-z][\w-]*)/gm)].map((m) => m[1]!).filter((s) => s !== "help");
  if (subs.length === 0) return [{ name: name.join(" "), text }];
  return (await Promise.all(subs.map((sub) => leaves([...name, sub])))).flat();
}

describe("every change can be previewed", () => {
  let pages: Page[] = [];
  beforeAll(async () => {
    pages = await leaves();
  }, 120_000);

  it("the walk finds commands at every level", () => {
    const names = pages.map((p) => p.name);
    expect(names).toContain("doctor");
    expect(names).toContain("config set");
  });

  it("every command that changes data has --dry-run", () => {
    const missing = pages
      .filter((p) => WRITES.test(p.name) && !NOT_WRITES.has(p.name) && !/^\s+--dry-run\b/m.test(p.text))
      .map((p) => p.name);
    expect(missing).toEqual([]);
  });
});
