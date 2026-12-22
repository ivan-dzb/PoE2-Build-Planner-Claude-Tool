// Query poe.ninja PoE2 prices from the terminal with compact output. Run with --help for usage.

import { parseArgs } from "node:util";
import { ALL_TYPES, EXCHANGE_TYPES, filterRows, getLeagues, getRows, ITEM_TYPES, SORT_KEYS, type Row, type SortKey } from "./economy.js";

const HELP = `poe.ninja PoE2 prices
  npm run -s ninja -- [text] [options]     search by name, base, variant or item class
  npm run -s ninja -- leagues | types      list valid leagues / types

  -t, --type A,B      types to search; also "uniques", "exchange" (default: all)
  -m, --mod TEXT      item has a mod containing TEXT (repeatable; uniques only)
      --min / --max   price, e.g. 5div, 30ex (no unit = div)
      --level N       max required level
      --listings N    min listings (filters out thin prices)
  -s, --sort KEY      ${SORT_KEYS.join(", ")} (default price)
  -n, --limit N       rows to print (default 15)
      --mods          print each item's mods
      --json          compact JSON instead of a table
  -l, --league ID     default: current challenge league
      --refresh       revalidate the 20-minute cache

Columns: name | base | price | 7-day change | listings (L) or traded volume in div (V) | type`;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    type: { type: "string", short: "t" },
    mod: { type: "string", short: "m", multiple: true },
    min: { type: "string" },
    max: { type: "string" },
    level: { type: "string" },
    listings: { type: "string" },
    sort: { type: "string", short: "s" },
    limit: { type: "string", short: "n" },
    mods: { type: "boolean" },
    json: { type: "boolean" },
    league: { type: "string", short: "l" },
    refresh: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

function integer(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`--${name} needs a whole number, got "${value}"`);
  return Number(value);
}

function resolveTypes(input: string | undefined): string[] {
  if (!input) return o.mod ? ITEM_TYPES : ALL_TYPES;
  return [
    ...new Set(
      input.split(",").flatMap((raw) => {
        const name = raw.trim().toLowerCase();
        if (name === "uniques") return ITEM_TYPES.filter((t) => t.startsWith("Unique"));
        if (name === "exchange") return EXCHANGE_TYPES;
        const type = ALL_TYPES.find((t) => t.toLowerCase() === name);
        if (!type) throw new Error(`unknown type "${raw}". Valid: uniques, exchange, ${ALL_TYPES.join(", ")}`);
        return [type];
      }),
    ),
  ];
}

/** Price limit in divines; exalted amounts use the league's current rate. */
function toDivines(name: string, value: string | undefined, exPerDiv: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*(div|ex)?$/i.exec(value.trim());
  if (!match) throw new Error(`--${name} needs a price like 5div or 30ex, got "${value}"`);
  if (match[2]?.toLowerCase() !== "ex") return Number(match[1]);
  if (!exPerDiv) throw new Error("no exalted rate available; give the price in div");
  return Number(match[1]) / exPerDiv;
}

const short = (n: number) => (n >= 100 ? Math.round(n).toString() : Number(n.toPrecision(2)).toString());
const price = (r: Row) => (r.div === undefined ? "?" : r.div >= 1 || r.ex === undefined ? `${short(r.div)}div` : `${short(r.ex)}ex`);

function line(r: Row): string {
  const name = [r.name, r.variant && `(${r.variant})`, r.corrupted && "[corrupted]"].filter(Boolean).join(" ");
  const change = r.change === undefined ? "-" : `${r.change > 0 ? "+" : ""}${Math.round(r.change)}%`;
  const depth = r.listings !== undefined ? `${r.listings}L` : r.volume !== undefined ? `${short(r.volume)}V` : "-";
  return [name, r.base ?? "-", price(r), change, depth, r.type].join(" | ") + (o.mods && r.mods.length ? `\n    ${r.level ? `Lv${r.level}; ` : ""}${r.mods.join("; ")}` : "");
}

async function main() {
  if (o.help || (!positionals.length && !Object.keys(o).length)) return console.log(HELP);
  const client = { refresh: o.refresh, warn: (m: string) => console.error(`warning: ${m}`) };
  const command = positionals.length === 1 ? positionals[0] : undefined;
  if (command === "types") return console.log(`exchange: ${EXCHANGE_TYPES.join(", ")}\nitems: ${ITEM_TYPES.join(", ")}`);
  if (command === "leagues") return console.log((await getLeagues(client)).map((l) => l.id).join("\n"));

  const types = resolveTypes(o.type);
  const sort = o.sort as SortKey | undefined;
  if (sort && !SORT_KEYS.includes(sort)) throw new Error(`--sort must be one of ${SORT_KEYS.join(", ")}`);
  const limit = integer("limit", o.limit) ?? 15;
  const maxLevel = integer("level", o.level);
  const minListings = integer("listings", o.listings);

  const league = o.league ?? (await getLeagues(client))[0]?.id;
  if (!league) throw new Error("poe.ninja lists no active league; pass --league");
  const rows = await getRows(league, types, client);
  const priced = rows.find((r) => r.div && r.ex);
  const exPerDiv = priced && priced.ex! / priced.div!;
  const found = filterRows(rows, {
    text: positionals.join(" "),
    mods: o.mod,
    min: toDivines("min", o.min, exPerDiv),
    max: toDivines("max", o.max, exPerDiv),
    maxLevel,
    minListings,
    sort,
  });
  const shown = found.slice(0, limit);
  if (o.json) return console.log(JSON.stringify(shown.map((r) => (o.mods ? r : { ...r, mods: undefined }))));
  console.log(`${league} | ${shown.length} of ${found.length}${exPerDiv ? ` | 1div=${short(exPerDiv)}ex` : ""}`);
  if (shown.length) console.log(shown.map(line).join("\n"));
}

main().catch((error: Error) => {
  console.error(`error: ${error.message}`);
  process.exitCode = 1;
});
