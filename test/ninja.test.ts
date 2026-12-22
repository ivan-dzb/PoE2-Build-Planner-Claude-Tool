// poe.ninja economy client, without the network.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { filterRows, getJson, parseOverview } from "../scripts/ninja/economy.js";

const core = { primary: "divine", secondary: "chaos", rates: { exalted: 200, chaos: 10 } };
const uniques = parseOverview("UniqueArmours", {
  core,
  lines: [
    { id: 1, name: "Morior Invictus", baseType: "Grand Regalia", primaryValue: 3, listingCount: 40, levelRequired: 65, sparkLine: { totalChange: -12 }, explicitModifiers: [{ text: "+10 to [Spirit]" }] },
    { id: 2, name: "Cheap Boots", baseType: "Boots", primaryValue: 0.01, listingCount: 2, levelRequired: 90, category: "[Boots]", requirementModifiers: [{ text: "Level: 10" }], explicitModifiers: [{ text: "10% chance to [Ignite|Ignite]" }] },
  ],
});

describe("parseOverview", () => {
  it("converts prices, joins exchange names and cleans mod markup", () => {
    expect(uniques[0]).toMatchObject({ div: 3, ex: 600, change: -12, listings: 40, mods: ["+10 to Spirit"] });
    expect(uniques[1]!.mods).toEqual(["10% chance to Ignite"]);
    const [alch] = parseOverview("Currency", { core, items: [{ id: "alch", name: "Orb of Alchemy" }], lines: [{ id: "alch", primaryValue: 0.005, volumePrimaryValue: 67 }] });
    expect(alch).toMatchObject({ name: "Orb of Alchemy", ex: 1, volume: 67 });
  });

  it("converts when the primary currency isn't divine", () => {
    const [row] = parseOverview("Currency", { core: { primary: "exalted", rates: { divine: 0.005 } }, lines: [{ id: "x", primaryValue: 400 }] });
    expect(row).toMatchObject({ div: 2, ex: 400 });
  });
});

describe("filterRows", () => {
  const names = (f: Parameters<typeof filterRows>[1]) => filterRows(uniques, f).map((r) => r.name);
  it("filters by text, mod, price, level and listings", () => {
    expect(names({ text: "regalia morior" })).toEqual(["Morior Invictus"]);
    expect(names({ mods: ["spirit"] })).toEqual(["Morior Invictus"]);
    expect(names({ text: "boots" })).toEqual(["Cheap Boots"]);
    expect(names({ max: 1 })).toEqual(["Cheap Boots"]);
    expect(names({ maxLevel: 20 })).toEqual(["Cheap Boots"]);
    expect(names({ minListings: 10 })).toEqual(["Morior Invictus"]);
    expect(names({ sort: "cheap" })).toEqual(["Cheap Boots", "Morior Invictus"]);
  });
});

describe("getJson", () => {
  let cacheDir: string;
  beforeAll(async () => void (cacheDir = await mkdtemp(join(tmpdir(), "ninja-"))));
  afterAll(() => rm(cacheDir, { recursive: true, force: true }));

  it("caches, revalidates with the ETag, and falls back to a stale copy", async () => {
    const sent: (Record<string, string> | undefined)[] = [];
    const replies = [new Response("[1]", { headers: { etag: "v1" } }), new Response(null, { status: 304 }), new Response("", { status: 429 })];
    const fetchImpl = async (_: string, init?: { headers?: Record<string, string> }) => (sent.push(init?.headers), replies.shift()!);
    const warnings: string[] = [];
    let time = 0;
    const get = () => getJson("leagues", { cacheDir, fetchImpl, now: () => time, warn: (m) => warnings.push(m) });
    const hour = 3600_000;

    expect(await get()).toEqual([1]);
    expect(await get()).toEqual([1]);
    expect(sent).toHaveLength(1);
    time = hour;
    expect(await get()).toEqual([1]);
    expect(sent[1]?.["If-None-Match"]).toBe("v1");
    time = 2 * hour;
    expect(await get()).toEqual([1]);
    expect(warnings[0]).toContain("429");
    expect(replies).toHaveLength(0);
  });
});
