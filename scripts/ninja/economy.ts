// Client for poe.ninja's PoE2 economy API, the only part poe.ninja opens to third parties
// (https://poe.ninja/docs/api). Builds, profiles and characters are internal there: do not add them.
// Their rules, followed here: cache, conditional requests, one request at a time, identifying User-Agent.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultCacheDir, type FetchLike } from "../../src/data/cache.js";

const BASE = "https://poe.ninja/poe2/api/economy";
/** poe.ninja refreshes PoE2 prices about hourly. Older copies are revalidated with their ETag. */
const FRESH_MS = 20 * 60 * 1000;

export const EXCHANGE_TYPES = ["Currency", "Fragments", "Abyss", "UncutGems", "LineageSupportGems", "Essences", "SoulCores", "Idols", "Runes", "Ritual", "Expedition", "Delirium", "Breach", "Verisium", "Forgemarks"];
export const ITEM_TYPES = ["UniqueWeapons", "UniqueArmours", "UniqueAccessories", "UniqueFlasks", "UniqueCharms", "UniqueJewels", "UniqueSanctumRelics", "UniqueTablets", "PrecursorTablets"];
export const ALL_TYPES = [...EXCHANGE_TYPES, ...ITEM_TYPES];

export interface Row {
  type: string;
  name: string;
  base?: string;
  variant?: string;
  /** Item class, e.g. Wand. */
  category?: string;
  corrupted?: boolean;
  level?: number;
  div?: number;
  ex?: number;
  /** Price change over the last 7 days, in percent. */
  change?: number;
  /** Listings for items. */
  listings?: number;
  /** Traded value in divines for exchange goods. */
  volume?: number;
  mods: string[];
}

interface Core {
  primary?: string;
  rates?: Record<string, number>;
  items?: { id: string | number; name: string }[];
}
export interface Overview {
  core?: Core;
  items?: { id: string | number; name: string }[];
  lines?: Record<string, unknown>[];
}

export interface ClientOptions {
  cacheDir?: string;
  fetchImpl?: FetchLike;
  now?: () => number;
  /** Ask the server even if the copy is fresh (still a conditional request). */
  refresh?: boolean;
  warn?: (message: string) => void;
}

interface Cached {
  at: number;
  etag?: string;
  body: unknown;
}

/** GET a JSON path under the economy API through the disk cache. */
export async function getJson(path: string, options: ClientOptions = {}): Promise<unknown> {
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const dir = join(options.cacheDir ?? defaultCacheDir(), "poe-ninja");
  const file = join(dir, `${path.replace(/[^\w-]+/g, "_")}.json`);
  let cached: Cached | undefined;
  try {
    cached = JSON.parse(await readFile(file, "utf8")) as Cached;
  } catch {
    // no usable cache
  }
  if (cached && !options.refresh && now() - cached.at < FRESH_MS) return cached.body;

  const contact = process.env.POE_NINJA_CONTACT;
  const headers: Record<string, string> = { "User-Agent": `poe2-economy-cli/1.0${contact ? ` (${contact})` : ""}`, Accept: "application/json" };
  if (cached?.etag) headers["If-None-Match"] = cached.etag;

  let response: Response;
  try {
    response = await fetchImpl(`${BASE}/${path}`, { headers });
  } catch (error) {
    const cause = (error as { cause?: Error }).cause?.message;
    return staleOr(cached, `can't reach poe.ninja (${cause ?? (error as Error).message})`, now(), options.warn);
  }
  if (response.status !== 304 && !response.ok) {
    if (response.status === 404) throw new Error(`poe.ninja has no data at ${path} (unknown league or type?)`);
    // No retry: poe.ninja blocks clients that hammer it.
    return staleOr(cached, `poe.ninja returned HTTP ${response.status}`, now(), options.warn);
  }
  const body = response.status === 304 && cached ? cached.body : await response.json();
  const etag = response.headers.get("etag") ?? cached?.etag;
  await mkdir(dir, { recursive: true });
  await writeFile(file, JSON.stringify({ at: now(), etag, body } satisfies Cached));
  return body;
}

function staleOr(cached: Cached | undefined, problem: string, now: number, warn?: (m: string) => void): unknown {
  if (!cached) throw new Error(problem);
  warn?.(`${problem}; using a copy from ${Math.round((now - cached.at) / 60000)} min ago`);
  return cached.body;
}

export async function getLeagues(options: ClientOptions = {}): Promise<{ id: string; name: string }[]> {
  return (await getJson("leagues", options)) as { id: string; name: string }[];
}

export async function getRows(league: string, types: string[], options: ClientOptions = {}): Promise<Row[]> {
  const rows: Row[] = [];
  // One at a time on purpose.
  for (const type of types) {
    const endpoint = ITEM_TYPES.includes(type) ? "stash/current/item/overview" : "exchange/current/overview";
    const query = new URLSearchParams({ league, type });
    rows.push(...parseOverview(type, (await getJson(`${endpoint}?${query}`, options)) as Overview));
  }
  return rows;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export function parseOverview(type: string, overview: Overview): Row[] {
  const { primary = "divine", rates = {} } = overview.core ?? {};
  // rates: how many of each currency one unit of the primary is worth.
  const rate = (currency: string) => (currency === primary ? 1 : num(rates[currency]));
  const inCurrency = (value: number | undefined, currency: string) => {
    const r = rate(currency);
    return value === undefined || r === undefined ? undefined : Number((value * r).toPrecision(6));
  };
  const names = new Map([...(overview.core?.items ?? []), ...(overview.items ?? [])].map((i) => [String(i.id), i.name]));
  // "[Ignite|Ignites]" shows as "Ignites", "[Spirit]" as "Spirit".
  const clean = (text: string) => text.replace(/\[(?:[^\]|]*\|)?([^\]]*)\]/g, "$1").replace(/\s*\n\s*/g, " / ");
  const texts = (list: unknown) =>
    (Array.isArray(list) ? list : [])
      .map((m) => (typeof m === "string" ? m : str((m as { text?: unknown } | null)?.text)))
      .filter((m): m is string => Boolean(m))
      .map(clean);
  return (overview.lines ?? []).map((line) => {
    // levelRequired can be higher than the level printed on the item, so prefer the printed one.
    const printed = texts(line.requirementModifiers).map((t) => /^Level: (\d+)/.exec(t)?.[1]).find(Boolean);
    const category = str(line.category);
    const value = num(line.primaryValue);
    const spark = (line.sparkLine ?? line.sparkline) as { totalChange?: number } | undefined;
    return {
      type,
      name: str(line.name) ?? names.get(String(line.id)) ?? String(line.id),
      base: str(line.baseType),
      variant: str(line.variant),
      category: category && clean(category),
      corrupted: line.corrupted === true || undefined,
      level: printed ? Number(printed) : num(line.levelRequired),
      div: inCurrency(value, "divine"),
      ex: inCurrency(value, "exalted"),
      change: num(spark?.totalChange),
      listings: num(line.listingCount),
      volume: inCurrency(num(line.volumePrimaryValue), "divine"),
      mods: Object.entries(line)
        .filter(([key]) => /Modifiers$/.test(key) && key !== "requirementModifiers")
        .flatMap(([, list]) => texts(list)),
    };
  });
}

export interface Filters {
  /** Every word must appear in the name, base, variant, item class or type. */
  text?: string;
  /** Each entry must appear in one of the item's mods. */
  mods?: string[];
  /** In divines. */
  min?: number;
  max?: number;
  maxLevel?: number;
  minListings?: number;
  sort?: SortKey;
}
export const SORT_KEYS = ["price", "cheap", "change", "drop", "listings", "volume", "name"] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export function filterRows(rows: Row[], f: Filters): Row[] {
  const words = (f.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const mods = (f.mods ?? []).map((m) => m.toLowerCase());
  const low = -Infinity;
  const order: Record<SortKey, (a: Row, b: Row) => number> = {
    price: (a, b) => (b.div ?? low) - (a.div ?? low) || 0,
    cheap: (a, b) => (a.div ?? Infinity) - (b.div ?? Infinity) || 0,
    change: (a, b) => (b.change ?? low) - (a.change ?? low) || 0,
    drop: (a, b) => (a.change ?? Infinity) - (b.change ?? Infinity) || 0,
    listings: (a, b) => (b.listings ?? low) - (a.listings ?? low) || 0,
    volume: (a, b) => (b.volume ?? low) - (a.volume ?? low) || 0,
    name: (a, b) => a.name.localeCompare(b.name),
  };
  return rows
    .filter((r) => {
      const hay = `${r.name} ${r.base ?? ""} ${r.variant ?? ""} ${r.category ?? ""} ${r.type}`.toLowerCase();
      return (
        words.every((w) => hay.includes(w)) &&
        mods.every((m) => r.mods.some((x) => x.toLowerCase().includes(m))) &&
        (f.min === undefined || (r.div !== undefined && r.div >= f.min)) &&
        (f.max === undefined || (r.div !== undefined && r.div <= f.max)) &&
        (f.maxLevel === undefined || (r.level ?? 0) <= f.maxLevel) &&
        (f.minListings === undefined || (r.listings ?? 0) >= f.minListings)
      );
    })
    .sort(order[f.sort ?? "price"]);
}
