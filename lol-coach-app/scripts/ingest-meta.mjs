import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const normalizePatch = (rawVersion) => {
  const clean = String(rawVersion || "").trim();
  const parts = clean.split(".");
  if (parts.length < 2) return clean || "unknown";
  return `${parts[0]}.${parts[1]}`;
};

const getCurrentPatch = async () => {
  const res = await fetch("https://ddragon.leagueoflegends.com/api/versions.json");
  if (!res.ok) throw new Error(`Cannot fetch patch versions (${res.status})`);
  const versions = await res.json();
  return normalizePatch(versions?.[0]);
};

const toRows = (rows) =>
  rows
    .filter((row) => row?.champion && Number.isFinite(Number(row?.presence)) && Number.isFinite(Number(row?.banRate)))
    .map((row) => ({
      champion: String(row.champion).trim(),
      lane: row.lane ? String(row.lane).trim() : null,
      league: row.league ? String(row.league).trim() : null,
      region: row.region ? String(row.region).trim().toUpperCase() : null,
      presence: Number(row.presence),
      banRate: Number(row.banRate),
      winRate: row.winRate == null ? null : Number(row.winRate),
      games: row.games == null ? null : Number(row.games),
      flex: Boolean(row.flex),
      weight: row.weight == null ? null : Number(row.weight),
    }));

const loadSnapshotsFromFile = async (filePath) => {
  const raw = await fs.readFile(filePath, "utf8");
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed;
  return [parsed];
};

const resolveInputFiles = async (args) => {
  if (args.length > 0) return args;
  const defaultFile = path.join(process.cwd(), "data", "meta.current.json");
  return [defaultFile];
};

const main = async () => {
  const args = process.argv.slice(2);
  const files = await resolveInputFiles(args);
  const currentPatch = await getCurrentPatch().catch(() => "unknown");

  let imported = 0;
  for (const file of files) {
    const absolute = path.isAbsolute(file) ? file : path.join(process.cwd(), file);
    const snapshots = await loadSnapshotsFromFile(absolute);

    for (const snap of snapshots) {
      const patch = String(snap.patch || currentPatch || "unknown").trim();
      const source = String(snap.source || "manual_import").trim();
      const focusRegion = String(snap.focusRegion || "KR").trim();
      const rows = toRows(Array.isArray(snap.rows) ? snap.rows : []);
      if (rows.length === 0) {
        console.warn(`[skip] ${absolute} -> no valid rows`);
        continue;
      }

      const existing = await prisma.metaSnapshot.findFirst({
        where: { patch, source, focusRegion },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      });

      if (existing) {
        await prisma.metaSnapshot.update({
          where: { id: existing.id },
          data: {
            rows: {
              deleteMany: {},
              create: rows,
            },
          },
        });
        console.log(`[update] patch=${patch} source=${source} rows=${rows.length}`);
      } else {
        await prisma.metaSnapshot.create({
          data: {
            patch,
            source,
            focusRegion,
            rows: { create: rows },
          },
        });
        console.log(`[create] patch=${patch} source=${source} rows=${rows.length}`);
      }
      imported += 1;
    }
  }

  console.log(`Done. Imported snapshots: ${imported}`);
};

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
