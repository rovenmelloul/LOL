import "dotenv/config";
import express from "express";
import cors from "cors";
import { PrismaClient } from "@prisma/client";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSummonerStats } from "./opgg.js";

const app = express();
const prisma = new PrismaClient();
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 3000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (!process.env.RIOT_API_KEY) {
    console.warn("WARNING: RIOT_API_KEY is not set in .env. Riot API features will fail.");
} else {
    console.log("RIOT_API_KEY loaded.");
}

app.use(cors());
app.use(express.json());

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const toRegionalRouting = (region) => {
    if (["na", "br", "lan", "las"].includes(region)) return "americas";
    if (["kr", "jp"].includes(region)) return "asia";
    return "europe";
};

const toPlatformRouting = (region) => {
    const map = {
        euw: "euw1",
        na: "na1",
        kr: "kr",
        br: "br1",
        lan: "la1",
        las: "la2",
        jp: "jp1",
    };
    return map[region] || "euw1";
};

const idSchema = z.object({ id: z.coerce.number().int().positive() });
const teamCreateSchema = z.object({
    name: z.string().trim().min(1),
    opggUrl: z.union([z.string().url(), z.literal("")]).optional(),
    notes: z.string().trim().optional(),
});
const playerCreateSchema = z.object({
    summonerName: z.string().trim().min(1),
    role: z.string().trim().min(1),
    championPool: z.string().trim().optional(),
    teamId: z.coerce.number().int().positive(),
});
const playerUpdateSchema = z.object({
    summonerName: z.string().trim().min(1).optional(),
    role: z.string().trim().min(1).optional(),
    championPool: z.string().trim().optional(),
});
const matchCreateSchema = z.object({
    date: z.coerce.date(),
    opponentTeamId: z.coerce.number().int().positive(),
    result: z.enum(["WIN", "LOSS"]),
    notes: z.string().trim().optional(),
    vodLink: z.union([z.string().url(), z.literal("")]).optional(),
    picks: z.array(
        z.object({
            side: z.enum(["OURS", "THEIRS"]),
            champion: z.string().trim().min(1),
            role: z.string().trim().optional(),
        }),
    ),
    bans: z
        .array(
            z.object({
                side: z.enum(["OURS", "THEIRS"]),
                champion: z.string().trim().min(1),
                turn: z.number().int().positive().optional(),
            }),
        )
        .optional(),
});
const predictWinChanceSchema = z.object({
    ourPicks: z.array(z.string().trim().min(1)).max(5),
    theirPicks: z.array(z.string().trim().min(1)).max(5),
});
const riotAccountSchema = z.object({
    gameName: z.string().trim().min(1),
    tagLine: z.string().trim().min(1),
});
const riotProfileSchema = riotAccountSchema.extend({
    region: z.string().trim().optional().default("euw"),
});
const riotHistorySchema = z.object({
    puuid: z.string().trim().min(10),
    region: z.string().trim().optional().default("euw"),
    count: z.coerce.number().int().min(1).max(1000).optional().default(300),
});
const manualRankUpsertSchema = z.object({
    puuid: z.string().trim().min(10),
    tier: z.string().trim().min(1),
    rank: z.string().trim().optional().nullable(),
    leaguePoints: z.coerce.number().int().min(0).max(2000).optional().default(0),
});
const manualRankBulkSchema = z.object({
    puuids: z.array(z.string().trim().min(10)).min(1).max(100),
});
const syncEnqueueSchema = z.object({
    puuids: z.array(z.string().trim().min(10)).min(1).max(20),
    region: z.string().trim().optional().default("euw"),
    priority: z.coerce.number().int().min(1).max(10).optional().default(3),
});
const opggSchema = z.object({
    summonerName: z.string().trim().min(1),
    region: z.string().trim().optional().default("euw"),
});
const metaSnapshotUpsertSchema = z.object({
    patch: z.string().trim().min(3).max(20),
    source: z.string().trim().min(2).max(120),
    focusRegion: z.string().trim().min(2).max(20).optional().default("KR"),
    rows: z.array(
        z.object({
            champion: z.string().trim().min(1),
            lane: z.string().trim().optional(),
            league: z.string().trim().optional(),
            region: z.string().trim().optional(),
            presence: z.coerce.number().min(0).max(100),
            banRate: z.coerce.number().min(0).max(100),
            winRate: z.coerce.number().min(0).max(100).optional(),
            games: z.coerce.number().int().min(0).optional(),
            flex: z.coerce.boolean().optional().default(false),
            weight: z.coerce.number().min(0).max(10).optional(),
        }),
    ).min(1).max(500),
});

const ROUTING_LIMIT_SHORT = { max: 20, windowMs: 1000 };
const ROUTING_LIMIT_LONG = { max: 100, windowMs: 120000 };
const SYNC_BATCH_MATCH_IDS = 8;
const JOB_SUCCESS_DELAY_MS = 8 * 60 * 1000;
const SYNC_JOBS_PER_TICK = 1;
const META_AUTO_SYNC_MS = Number(process.env.META_AUTO_SYNC_MS || 30 * 60 * 1000);
const META_FILE_PATH = process.env.META_FILE_PATH || path.join(__dirname, "..", "data", "meta.current.json");

const historyCache = new Map();
const HISTORY_CACHE_TTL_MS = 5 * 60 * 1000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const routingWindows = new Map();
let syncWorkerRunning = false;
let metaAutoSyncRunning = false;

const pruneWindow = (arr, cutoff) => {
    while (arr.length > 0 && arr[0] <= cutoff) arr.shift();
};

const waitForRoutingSlot = async (routing) => {
    let granted = false;
    while (!granted) {
        const now = Date.now();
        const bucket = routingWindows.get(routing) || { short: [], long: [] };
        pruneWindow(bucket.short, now - ROUTING_LIMIT_SHORT.windowMs);
        pruneWindow(bucket.long, now - ROUTING_LIMIT_LONG.windowMs);

        const shortOk = bucket.short.length < ROUTING_LIMIT_SHORT.max;
        const longOk = bucket.long.length < ROUTING_LIMIT_LONG.max;
        if (shortOk && longOk) {
            bucket.short.push(now);
            bucket.long.push(now);
            routingWindows.set(routing, bucket);
            granted = true;
            continue;
        }

        const waitShort = shortOk ? 0 : (bucket.short[0] + ROUTING_LIMIT_SHORT.windowMs - now);
        const waitLong = longOk ? 0 : (bucket.long[0] + ROUTING_LIMIT_LONG.windowMs - now);
        const delay = Math.max(50, Math.min(waitShort || Infinity, waitLong || Infinity));
        await wait(Number.isFinite(delay) ? delay : 250);
    }
};

const parseMatchPayload = (payload) => {
    try {
        return JSON.parse(payload);
    } catch (_) {
        return null;
    }
};

const storeMatchCache = async ({ puuid, region, routing, matchId, matchData }) => {
    const endTs = Number(matchData?.info?.gameEndTimestamp || matchData?.info?.gameCreation || 0);
    await prisma.matchCache.upsert({
        where: { puuid_matchId: { puuid, matchId } },
        create: {
            puuid,
            region,
            routing,
            matchId,
            gameEndTs: endTs || null,
            payload: JSON.stringify(matchData),
        },
        update: {
            gameEndTs: endTs || null,
            payload: JSON.stringify(matchData),
        },
    });
};

const getCachedHistoryFromDb = async (puuid, region, count) => {
    const rows = await prisma.matchCache.findMany({
        where: { puuid, region },
        orderBy: [{ gameEndTs: "desc" }, { updatedAt: "desc" }],
        take: count,
    });
    return rows
        .map((row) => parseMatchPayload(row.payload))
        .filter(Boolean);
};

const enqueueHistoryJob = async (puuid, region, priority = 3) => {
    const routing = toRegionalRouting(region);
    await prisma.syncJob.upsert({
        where: { puuid_region_kind: { puuid, region, kind: "history" } },
        update: {
            status: "pending",
            priority: Math.min(priority, 10),
            routing,
            nextRunAt: new Date(),
            lastError: null,
        },
        create: {
            puuid,
            region,
            routing,
            kind: "history",
            priority: Math.min(priority, 10),
            status: "pending",
            nextRunAt: new Date(),
        },
    });
};

const runSingleHistorySync = async (job) => {
    const apiKey = process.env.RIOT_API_KEY;
    if (!apiKey) throw new Error("Missing RIOT_API_KEY");

    const cursor = await prisma.historyCursor.upsert({
        where: { puuid_region: { puuid: job.puuid, region: job.region } },
        update: { routing: job.routing },
        create: { puuid: job.puuid, region: job.region, routing: job.routing, nextStart: 0 },
    });

    await waitForRoutingSlot(job.routing);
    const idsRes = await fetch(
        `https://${job.routing}.api.riotgames.com/lol/match/v5/matches/by-puuid/${job.puuid}/ids?start=${cursor.nextStart}&count=${SYNC_BATCH_MATCH_IDS}`,
        { headers: { "X-Riot-Token": apiKey } },
    );

    if (idsRes.status === 429) {
        const retryAfterSec = Number(idsRes.headers.get("Retry-After") || 2);
        throw new Error(`Riot rate limited. Retry after ${retryAfterSec}s`);
    }
    if (!idsRes.ok) throw new Error(`Match IDs Error: ${idsRes.status}`);
    const ids = await idsRes.json();
    if (!Array.isArray(ids) || ids.length === 0) {
        await prisma.historyCursor.update({
            where: { puuid_region: { puuid: job.puuid, region: job.region } },
            data: { nextStart: 0, lastSynced: new Date() },
        });
        return 0;
    }

    let stored = 0;
    for (const matchId of ids) {
        const exists = await prisma.matchCache.findUnique({
            where: { puuid_matchId: { puuid: job.puuid, matchId } },
            select: { id: true },
        });
        if (exists) continue;

        await waitForRoutingSlot(job.routing);
        const mRes = await fetch(
            `https://${job.routing}.api.riotgames.com/lol/match/v5/matches/${matchId}`,
            { headers: { "X-Riot-Token": apiKey } },
        );
        if (mRes.status === 429) throw new Error("Riot rate limited on match details");
        if (!mRes.ok) continue;
        const data = await mRes.json();
        await storeMatchCache({
            puuid: job.puuid,
            region: job.region,
            routing: job.routing,
            matchId,
            matchData: data,
        });
        stored += 1;
    }

    await prisma.historyCursor.update({
        where: { puuid_region: { puuid: job.puuid, region: job.region } },
        data: { nextStart: cursor.nextStart + ids.length, lastSynced: new Date() },
    });

    return stored;
};

const processSyncJobs = async () => {
    if (syncWorkerRunning) return;
    syncWorkerRunning = true;
    try {
        let processed = 0;
        while (processed < SYNC_JOBS_PER_TICK) {
            const job = await prisma.syncJob.findFirst({
                where: {
                    status: "pending",
                    nextRunAt: { lte: new Date() },
                },
                orderBy: [{ priority: "asc" }, { nextRunAt: "asc" }],
            });
            if (!job) {
                break;
            }

            await prisma.syncJob.update({
                where: { id: job.id },
                data: { status: "running", attempts: { increment: 1 } },
            });

            try {
                await runSingleHistorySync(job);
                await prisma.syncJob.update({
                    where: { id: job.id },
                    data: {
                        status: "pending",
                        nextRunAt: new Date(Date.now() + JOB_SUCCESS_DELAY_MS),
                        lastError: null,
                    },
                });
            } catch (error) {
                const retryDelay = Math.min(30 * 60 * 1000, 4000 * Math.max(1, job.attempts));
                await prisma.syncJob.update({
                    where: { id: job.id },
                    data: {
                        status: "pending",
                        nextRunAt: new Date(Date.now() + retryDelay),
                        lastError: error.message,
                    },
                });
            }
            processed += 1;
        }
    } finally {
        syncWorkerRunning = false;
    }
};

// Teams
app.get(
    "/api/teams",
    asyncHandler(async (req, res) => {
        const teams = await prisma.team.findMany({ include: { players: true } });
        res.json(teams);
    }),
);

app.post(
    "/api/teams",
    asyncHandler(async (req, res) => {
        const payload = teamCreateSchema.parse(req.body);
        const team = await prisma.team.create({
            data: {
                name: payload.name,
                opggUrl: payload.opggUrl || null,
                notes: payload.notes || null,
            },
        });
        res.json(team);
    }),
);

app.delete(
    "/api/teams/:id",
    asyncHandler(async (req, res) => {
        const { id } = idSchema.parse(req.params);
        await prisma.team.delete({ where: { id } });
        res.json({ success: true });
    }),
);

// Players
app.post(
    "/api/players",
    asyncHandler(async (req, res) => {
        const payload = playerCreateSchema.parse(req.body);
        const player = await prisma.player.create({
            data: {
                summonerName: payload.summonerName,
                role: payload.role,
                championPool: payload.championPool || null,
                teamId: payload.teamId,
            },
        });
        res.json(player);
    }),
);

app.put(
    "/api/players/:id",
    asyncHandler(async (req, res) => {
        const { id } = idSchema.parse(req.params);
        const payload = playerUpdateSchema.parse(req.body);
        if (!payload.role && !payload.summonerName && payload.championPool === undefined) {
            return res.status(400).json({ error: "At least one field (role, summonerName or championPool) is required." });
        }

        const player = await prisma.player.update({
            where: { id },
            data: {
                role: payload.role,
                summonerName: payload.summonerName,
                championPool: payload.championPool,
            },
        });
        res.json(player);
    }),
);

app.delete(
    "/api/players/:id",
    asyncHandler(async (req, res) => {
        const { id } = idSchema.parse(req.params);
        await prisma.player.delete({ where: { id } });
        res.json({ success: true });
    }),
);

// Manual ranks (persistent, DB-backed)
app.post(
    "/api/manual-ranks/bulk",
    asyncHandler(async (req, res) => {
        const { puuids } = manualRankBulkSchema.parse(req.body);
        const unique = [...new Set(puuids.map((p) => p.trim()).filter(Boolean))];
        const rows = await prisma.manualRank.findMany({
            where: { puuid: { in: unique } },
        });
        res.json(rows);
    }),
);

app.put(
    "/api/manual-ranks",
    asyncHandler(async (req, res) => {
        const payload = manualRankUpsertSchema.parse(req.body);
        const row = await prisma.manualRank.upsert({
            where: { puuid: payload.puuid },
            update: {
                tier: payload.tier,
                rank: payload.rank || null,
                leaguePoints: payload.leaguePoints,
            },
            create: {
                puuid: payload.puuid,
                tier: payload.tier,
                rank: payload.rank || null,
                leaguePoints: payload.leaguePoints,
            },
        });
        res.json(row);
    }),
);

app.delete(
    "/api/manual-ranks/:puuid",
    asyncHandler(async (req, res) => {
        const puuid = (req.params.puuid || "").trim();
        if (puuid.length < 10) return res.status(400).json({ error: "Invalid puuid" });
        await prisma.manualRank.deleteMany({ where: { puuid } });
        res.json({ success: true });
    }),
);

// Matches
app.get(
    "/api/matches",
    asyncHandler(async (req, res) => {
        const matches = await prisma.match.findMany({
            include: { opponentTeam: true, picks: true, bans: true },
            orderBy: { date: "desc" },
        });
        res.json(matches);
    }),
);

app.post(
    "/api/matches",
    asyncHandler(async (req, res) => {
        const payload = matchCreateSchema.parse(req.body);
        const match = await prisma.match.create({
            data: {
                date: payload.date,
                opponentTeamId: payload.opponentTeamId,
                result: payload.result,
                notes: payload.notes || null,
                vodLink: payload.vodLink || null,
                picks: {
                    create: payload.picks.map((p) => ({
                        side: p.side,
                        champion: p.champion,
                        role: p.role || "NONE",
                    })),
                },
                bans: {
                    create: (payload.bans || []).map((b) => ({
                        side: b.side,
                        champion: b.champion,
                        turn: b.turn,
                    })),
                },
            },
            include: { picks: true, bans: true },
        });
        res.json(match);
    }),
);

app.delete(
    "/api/matches/:id",
    asyncHandler(async (req, res) => {
        const { id } = idSchema.parse(req.params);
        await prisma.match.delete({ where: { id } });
        res.json({ success: true });
    }),
);

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const toLogit = (p) => Math.log(p / (1 - p));
const fromLogit = (z) => 1 / (1 + Math.exp(-z));

app.post(
    "/api/predict/win-chance",
    asyncHandler(async (req, res) => {
        const payload = predictWinChanceSchema.parse(req.body);
        const ourPicks = [...new Set(payload.ourPicks.map((c) => c.trim()).filter(Boolean))];
        const theirPicks = [...new Set(payload.theirPicks.map((c) => c.trim()).filter(Boolean))];

        if (ourPicks.length === 0 && theirPicks.length === 0) {
            return res.json({
                winChance: 50,
                confidence: "low",
                baselineWinrate: 50,
                sampleSize: 0,
                details: [],
            });
        }

        const matches = await prisma.match.findMany({
            include: { picks: true },
            orderBy: { date: "desc" },
            take: 500,
        });

        const totalGames = matches.length;
        const totalWins = matches.filter((m) => m.result === "WIN").length;
        const baseline = totalGames > 0 ? totalWins / totalGames : 0.5;

        const champStats = {};
        const ensureStat = (name) => {
            if (!champStats[name]) {
                champStats[name] = {
                    oursGames: 0,
                    oursWins: 0,
                    theirsGames: 0,
                    theirsWinsAgainstUs: 0,
                };
            }
            return champStats[name];
        };

        matches.forEach((m) => {
            m.picks.forEach((p) => {
                const stat = ensureStat(p.champion);
                if (p.side === "OURS") {
                    stat.oursGames += 1;
                    if (m.result === "WIN") stat.oursWins += 1;
                } else if (p.side === "THEIRS") {
                    stat.theirsGames += 1;
                    if (m.result === "LOSS") stat.theirsWinsAgainstUs += 1;
                }
            });
        });

        const smoothProb = (wins, games, prior) => {
            // Bayesian smoothing: helps with low-sample champions.
            const priorWeight = 6;
            return (wins + prior * priorWeight) / (games + priorWeight);
        };

        const baselineClamped = clamp(baseline, 0.05, 0.95);
        let logitScore = toLogit(baselineClamped);
        let evidence = 0;
        const details = [];
        const proMetaMap = new Map(PRO_META_ROWS.map((r) => [r.champion, r]));
        const metaFallbackWeight = totalGames >= 20 ? 0.45 : 1.0;

        ourPicks.forEach((champ) => {
            const stat = champStats[champ] || { oursGames: 0, oursWins: 0 };
            const pro = proMetaMap.get(champ);
            const p = clamp(smoothProb(stat.oursWins, stat.oursGames, baseline), 0.05, 0.95);
            const localWeight = clamp(stat.oursGames / 12, 0.2, 1.2);
            let contribution = (toLogit(p) - toLogit(baselineClamped)) * localWeight;

            if (stat.oursGames < 3 && pro) {
                const metaDelta = ((pro.presence / 100) * 0.35 + (pro.banRate / 100) * 0.25 + (pro.flex ? 0.06 : 0)) * metaFallbackWeight;
                contribution += metaDelta;
            }

            logitScore += contribution;
            evidence += stat.oursGames;
            details.push({
                champion: champ,
                side: "OURS",
                games: stat.oursGames,
                winrate: stat.oursGames ? (stat.oursWins / stat.oursGames) * 100 : baseline * 100,
                source: stat.oursGames >= 3 ? "local" : (pro ? "local+meta" : "local"),
                contribution: Number(contribution.toFixed(3)),
            });
        });

        theirPicks.forEach((champ) => {
            const stat = champStats[champ] || { theirsGames: 0, theirsWinsAgainstUs: 0 };
            const pro = proMetaMap.get(champ);
            const enemyPrior = 1 - baseline;
            const p = clamp(smoothProb(stat.theirsWinsAgainstUs, stat.theirsGames, enemyPrior), 0.05, 0.95);
            const localWeight = clamp(stat.theirsGames / 12, 0.2, 1.2);
            let contribution = (toLogit(p) - toLogit(1 - baselineClamped)) * localWeight;

            if (stat.theirsGames < 3 && pro) {
                const metaDelta = ((pro.presence / 100) * 0.35 + (pro.banRate / 100) * 0.25 + (pro.flex ? 0.06 : 0)) * metaFallbackWeight;
                contribution += metaDelta;
            }

            logitScore -= contribution;
            evidence += stat.theirsGames;
            details.push({
                champion: champ,
                side: "THEIRS",
                games: stat.theirsGames,
                winrate: stat.theirsGames ? (stat.theirsWinsAgainstUs / stat.theirsGames) * 100 : (1 - baseline) * 100,
                source: stat.theirsGames >= 3 ? "local" : (pro ? "local+meta" : "local"),
                contribution: Number((-contribution).toFixed(3)),
            });
        });

        const winChance = clamp(fromLogit(logitScore) * 100, 1, 99);
        const confidence = evidence >= 60 ? "high" : evidence >= 25 ? "medium" : "low";

        res.json({
            winChance: Number(winChance.toFixed(1)),
            confidence,
            baselineWinrate: Number((baseline * 100).toFixed(1)),
            sampleSize: totalGames,
            evidenceGames: evidence,
            details,
        });
    }),
);

// Stats: Champion Winrates
app.get(
    "/api/stats/champions",
    asyncHandler(async (req, res) => {
        const matches = await prisma.match.findMany({ include: { picks: true } });
        const stats = {};

        matches.forEach((m) => {
            m.picks.forEach((p) => {
                if (p.side !== "OURS") return;
                if (!stats[p.champion]) stats[p.champion] = { wins: 0, losses: 0, games: 0 };
                stats[p.champion].games += 1;
                if (m.result === "WIN") stats[p.champion].wins += 1;
                else stats[p.champion].losses += 1;
            });
        });

        const result = Object.entries(stats)
            .map(([name, data]) => ({
                name,
                ...data,
                winrate: data.games ? (data.wins / data.games) * 100 : 0,
            }))
            .sort((a, b) => b.games - a.games);

        res.json(result);
    }),
);

// Stats: Meta / Tier List (Mocked)
app.get("/api/stats/meta", (req, res) => {
    const meta = [
        "Maokai",
        "K'Sante",
        "Azir",
        "Corki",
        "Ivern",
        "Rell",
        "Tristana",
        "Rumble",
        "Yone",
        "Sejuani",
        "Ashe",
        "Kalista",
        "Varus",
        "Nautilus",
        "Leona",
    ];
    res.json(meta);
});

const PRO_META_ROWS = [
    { champion: "Azir", presence: 92, banRate: 48, flex: false },
    { champion: "Kalista", presence: 88, banRate: 55, flex: false },
    { champion: "Sejuani", presence: 82, banRate: 22, flex: false },
    { champion: "Maokai", presence: 78, banRate: 35, flex: false },
    { champion: "Rell", presence: 76, banRate: 30, flex: false },
    { champion: "Varus", presence: 74, banRate: 24, flex: false },
    { champion: "Nautilus", presence: 72, banRate: 17, flex: false },
    { champion: "Corki", presence: 70, banRate: 31, flex: false },
    { champion: "Ashe", presence: 67, banRate: 16, flex: false },
    { champion: "Rumble", presence: 65, banRate: 28, flex: true },
    { champion: "K'Sante", presence: 63, banRate: 33, flex: true },
    { champion: "Yone", presence: 58, banRate: 29, flex: true },
    { champion: "Ivern", presence: 55, banRate: 21, flex: false },
    { champion: "Leona", presence: 49, banRate: 11, flex: false },
    { champion: "Tristana", presence: 46, banRate: 15, flex: false },
];

const normalizePatch = (rawVersion) => {
    const clean = String(rawVersion || "").trim();
    const parts = clean.split(".");
    if (parts.length < 2) return clean || "unknown";
    return `${parts[0]}.${parts[1]}`;
};

let patchCache = { value: null, updatedAt: 0 };
const PATCH_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const getCurrentPatch = async () => {
    if (patchCache.value && Date.now() - patchCache.updatedAt < PATCH_CACHE_TTL_MS) {
        return patchCache.value;
    }
    try {
        const versionRes = await fetch("https://ddragon.leagueoflegends.com/api/versions.json");
        if (!versionRes.ok) throw new Error(`Versions API Error: ${versionRes.status}`);
        const versions = await versionRes.json();
        const current = normalizePatch(versions?.[0]);
        patchCache = { value: current, updatedAt: Date.now() };
        return current;
    } catch (_) {
        return patchCache.value || "unknown";
    }
};

const getLeagueWeight = (league) => {
    const value = String(league || "").toUpperCase();
    if (value.includes("LCK")) return 1.45;
    if (value.includes("WORLDS")) return 1.28;
    if (value.includes("MSI")) return 1.24;
    if (value.includes("FIRST_STAND")) return 1.18;
    return 1.0;
};

const getRegionWeight = (region) => {
    const value = String(region || "").toUpperCase();
    if (value === "KR") return 1.35;
    return 1.0;
};

const aggregateMetaRows = (rows) => {
    const byChampion = new Map();
    rows.forEach((row) => {
        const champ = row.champion;
        if (!champ) return;

        const baseWeight = row.weight ?? 1;
        const leagueWeight = getLeagueWeight(row.league);
        const regionWeight = getRegionWeight(row.region);
        const sampleWeight = row.games ? Math.max(0.75, Math.min(1.3, row.games / 25)) : 1;
        const weight = baseWeight * leagueWeight * regionWeight * sampleWeight;

        if (!byChampion.has(champ)) {
            byChampion.set(champ, {
                champion: champ,
                presenceSum: 0,
                banRateSum: 0,
                flexVotes: 0,
                weightSum: 0,
            });
        }
        const slot = byChampion.get(champ);
        slot.presenceSum += row.presence * weight;
        slot.banRateSum += row.banRate * weight;
        slot.flexVotes += row.flex ? weight : 0;
        slot.weightSum += weight;
    });

    return [...byChampion.values()]
        .filter((r) => r.weightSum > 0)
        .map((r) => ({
            champion: r.champion,
            presence: Number((r.presenceSum / r.weightSum).toFixed(1)),
            banRate: Number((r.banRateSum / r.weightSum).toFixed(1)),
            flex: r.flexVotes >= (r.weightSum * 0.4),
        }))
        .sort((a, b) => ((b.presence + b.banRate * 0.7) - (a.presence + a.banRate * 0.7)));
};

const toStoredMetaRow = (row) => ({
    champion: row.champion,
    lane: row.lane || null,
    league: row.league || null,
    region: row.region || null,
    presence: Number(row.presence || 0),
    banRate: Number(row.banRate || 0),
    winRate: row.winRate == null ? null : Number(row.winRate),
    games: row.games == null ? null : Number(row.games),
    flex: Boolean(row.flex),
    weight: row.weight == null ? null : Number(row.weight),
});

const getFallbackKrRows = () => PRO_META_ROWS.map((row) => ({
    champion: row.champion,
    lane: null,
    league: "LCK",
    region: "KR",
    presence: row.presence,
    banRate: row.banRate,
    winRate: null,
    games: 40,
    flex: row.flex,
    weight: 1.15,
}));

const readMetaRowsFromFile = async () => {
    try {
        const raw = await fs.readFile(META_FILE_PATH, "utf8");
        const parsed = JSON.parse(raw);
        const rows = Array.isArray(parsed?.rows) ? parsed.rows : [];
        if (rows.length === 0) return null;
        return {
            source: String(parsed.source || "local_file_meta"),
            focusRegion: String(parsed.focusRegion || "KR"),
            rows: rows.map(toStoredMetaRow),
        };
    } catch (_) {
        return null;
    }
};

const ensureMetaSnapshotForCurrentPatch = async () => {
    if (metaAutoSyncRunning) return { created: false, reason: "already_running" };
    metaAutoSyncRunning = true;
    try {
        const patch = await getCurrentPatch();
        if (!patch || patch === "unknown") return { created: false, reason: "unknown_patch" };

        const existing = await prisma.metaSnapshot.findFirst({
            where: { patch },
            select: { id: true, updatedAt: true },
            orderBy: { updatedAt: "desc" },
        });
        if (existing) return { created: false, reason: "exists", patch, id: existing.id };

        const [fileMeta, latestSnapshot] = await Promise.all([
            readMetaRowsFromFile(),
            prisma.metaSnapshot.findFirst({
                include: { rows: true },
                orderBy: { updatedAt: "desc" },
            }),
        ]);

        let source = "auto_patch_bootstrap_fallback_kr_lck";
        let focusRegion = "KR";
        let rows = getFallbackKrRows();

        if (fileMeta?.rows?.length) {
            source = `${fileMeta.source}_auto`;
            focusRegion = fileMeta.focusRegion || "KR";
            rows = fileMeta.rows;
        } else if (latestSnapshot?.rows?.length) {
            source = `${latestSnapshot.source}_carry_forward`;
            focusRegion = latestSnapshot.focusRegion || "KR";
            rows = latestSnapshot.rows.map(toStoredMetaRow);
        }

        const created = await prisma.metaSnapshot.create({
            data: {
                patch,
                source,
                focusRegion,
                rows: { create: rows.map(toStoredMetaRow) },
            },
            select: { id: true, patch: true, updatedAt: true },
        });

        return { created: true, patch: created.patch, id: created.id };
    } finally {
        metaAutoSyncRunning = false;
    }
};

app.get(
    "/api/stats/meta-pro",
    asyncHandler(async (req, res) => {
        const currentPatch = await getCurrentPatch();
        const snapshot = await prisma.metaSnapshot.findFirst({
            where: currentPatch && currentPatch !== "unknown" ? { patch: currentPatch } : undefined,
            include: { rows: true },
            orderBy: { updatedAt: "desc" },
        });

        if (!snapshot) {
            return res.json({
                source: "manual_curated_fallback",
                updatedAt: "2026-02-18",
                patch: currentPatch,
                rows: PRO_META_ROWS,
            });
        }

        const rows = aggregateMetaRows(snapshot.rows);
        return res.json({
            source: snapshot.source,
            updatedAt: snapshot.updatedAt.toISOString().slice(0, 10),
            patch: snapshot.patch,
            focusRegion: snapshot.focusRegion,
            rows,
        });
    }),
);

app.put(
    "/api/stats/meta-pro",
    asyncHandler(async (req, res) => {
        const payload = metaSnapshotUpsertSchema.parse(req.body);
        const snapshot = await prisma.metaSnapshot.create({
            data: {
                patch: payload.patch,
                source: payload.source,
                focusRegion: payload.focusRegion,
                rows: {
                    create: payload.rows.map((row) => ({
                        champion: row.champion,
                        lane: row.lane || null,
                        league: row.league || null,
                        region: row.region || null,
                        presence: row.presence,
                        banRate: row.banRate,
                        winRate: row.winRate ?? null,
                        games: row.games ?? null,
                        flex: Boolean(row.flex),
                        weight: row.weight ?? null,
                    })),
                },
            },
            include: { rows: true },
        });

        res.json({
            id: snapshot.id,
            patch: snapshot.patch,
            source: snapshot.source,
            focusRegion: snapshot.focusRegion,
            rowsInserted: snapshot.rows.length,
            updatedAt: snapshot.updatedAt,
        });
    }),
);

app.post(
    "/api/stats/meta-pro/refresh",
    asyncHandler(async (_req, res) => {
        const result = await ensureMetaSnapshotForCurrentPatch();
        res.json({ ok: true, ...result });
    }),
);

// Riot Data Dragon (Champions List)
app.get(
    "/api/champions",
    asyncHandler(async (req, res) => {
        const versionRes = await fetch("https://ddragon.leagueoflegends.com/api/versions.json");
        if (!versionRes.ok) throw new Error(`Versions API Error: ${versionRes.status}`);
        const versions = await versionRes.json();
        const latest = versions[0];

        const champsRes = await fetch(`https://ddragon.leagueoflegends.com/cdn/${latest}/data/en_US/champion.json`);
        if (!champsRes.ok) throw new Error(`Champions API Error: ${champsRes.status}`);
        const champsData = await champsRes.json();

        res.json(champsData);
    }),
);

// Scouting (OP.GG)
app.post(
    "/api/scout/opgg",
    asyncHandler(async (req, res) => {
        const { summonerName, region } = opggSchema.parse(req.body);
        const data = await getSummonerStats(summonerName, region);
        res.json(data);
    }),
);

app.post(
    "/api/scout/riot/account",
    asyncHandler(async (req, res) => {
        const { gameName, tagLine } = riotAccountSchema.parse(req.body);
        const apiKey = process.env.RIOT_API_KEY;
        if (!apiKey) return res.status(500).json({ error: "Server missing API key. Add RIOT_API_KEY to .env" });

        const cleanTag = tagLine.replace(/^#/, "");
        const response = await fetch(
            `https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(cleanTag)}`,
            { headers: { "X-Riot-Token": apiKey } },
        );

        if (!response.ok) {
            if (response.status === 403) return res.status(403).json({ error: "Invalid API Key" });
            if (response.status === 404) return res.status(404).json({ error: "Player not found" });
            return res.status(502).json({ error: `Riot API Error: ${response.status}` });
        }

        res.json(await response.json());
    }),
);

app.post(
    "/api/scout/riot/profile",
    asyncHandler(async (req, res) => {
        const { gameName, tagLine, region } = riotProfileSchema.parse(req.body);
        const apiKey = process.env.RIOT_API_KEY;
        if (!apiKey) return res.status(500).json({ error: "Server missing API key" });

        const regional = toRegionalRouting(region);
        const platform = toPlatformRouting(region);
        const cleanTag = tagLine.replace(/^#/, "");

        const accRes = await fetch(
            `https://${regional}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(cleanTag)}`,
            { headers: { "X-Riot-Token": apiKey } },
        );
        if (!accRes.ok) {
            if (accRes.status === 404) return res.status(404).json({ error: "Player not found" });
            return res.status(502).json({ error: `Account API Error: ${accRes.status}` });
        }
        const accData = await accRes.json();

        const sumRes = await fetch(`https://${platform}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${accData.puuid}`, {
            headers: { "X-Riot-Token": apiKey },
        });
        if (!sumRes.ok) return res.status(502).json({ error: `Summoner API Error: ${sumRes.status}` });
        const sumData = await sumRes.json();

        let leagueData = [];
        if (sumData.id) {
            const leagueRes = await fetch(`https://${platform}.api.riotgames.com/lol/league/v4/entries/by-summoner/${sumData.id}`, {
                headers: { "X-Riot-Token": apiKey },
            });
            if (leagueRes.ok) leagueData = await leagueRes.json();
        }

        res.json({ account: accData, summoner: sumData, league: leagueData });
    }),
);

app.post(
    "/api/scout/riot/history",
    asyncHandler(async (req, res) => {
        const { puuid, region, count } = riotHistorySchema.parse(req.body);
        const apiKey = process.env.RIOT_API_KEY;
        const regional = toRegionalRouting(region);

        // Always enqueue background sync so data grows over time.
        await enqueueHistoryJob(puuid, region, 2);
        processSyncJobs();

        const dbCached = await getCachedHistoryFromDb(puuid, region, count);
        // Keep UI stable: if we already have any cached history, return it immediately.
        if (dbCached.length > 0) {
            return res.json(dbCached);
        }

        const memCacheKey = `${regional}:${puuid}:${count}`;
        const memCached = historyCache.get(memCacheKey);
        if (memCached && memCached.data?.length > 0 && Date.now() - memCached.createdAt < HISTORY_CACHE_TTL_MS) {
            return res.json(memCached.data);
        }

        if (!apiKey) return res.json(dbCached);

        // Small live fetch fallback for first-time users (kept intentionally small).
        const quickCount = Math.min(count, 10);
        await waitForRoutingSlot(regional);
        const idsRes = await fetch(
            `https://${regional}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids?start=0&count=${quickCount}`,
            { headers: { "X-Riot-Token": apiKey } },
        );
        if (!idsRes.ok) return res.json(dbCached);

        const ids = await idsRes.json();
        if (!Array.isArray(ids) || ids.length === 0) return res.json(dbCached);

        const quickMatches = [];
        for (const matchId of ids) {
            await waitForRoutingSlot(regional);
            const mRes = await fetch(
                `https://${regional}.api.riotgames.com/lol/match/v5/matches/${matchId}`,
                { headers: { "X-Riot-Token": apiKey } },
            );
            if (!mRes.ok) continue;
            const data = await mRes.json();
            quickMatches.push(data);
            await storeMatchCache({
                puuid,
                region,
                routing: regional,
                matchId,
                matchData: data,
            });
        }

        if (quickMatches.length > 0) {
            historyCache.set(memCacheKey, { createdAt: Date.now(), data: quickMatches });
            return res.json(quickMatches);
        }

        return res.json(dbCached);
    }),
);

app.post(
    "/api/sync/enqueue",
    asyncHandler(async (req, res) => {
        const { puuids, region, priority } = syncEnqueueSchema.parse(req.body);
        const unique = [...new Set(puuids.map((p) => p.trim()).filter(Boolean))];
        for (const puuid of unique) {
            await enqueueHistoryJob(puuid, region, priority);
        }
        processSyncJobs();
        res.json({ queued: unique.length, region, priority });
    }),
);

app.get(
    "/api/sync/status",
    asyncHandler(async (req, res) => {
        const region = typeof req.query.region === "string" ? req.query.region : undefined;
        const where = region ? { region } : {};
        const [jobs, cursors] = await Promise.all([
            prisma.syncJob.findMany({
                where,
                orderBy: [{ priority: "asc" }, { nextRunAt: "asc" }],
                take: 200,
            }),
            prisma.historyCursor.findMany({
                where,
                orderBy: { updatedAt: "desc" },
                take: 200,
            }),
        ]);

        const summary = jobs.reduce((acc, j) => {
            acc.total += 1;
            acc[j.status] = (acc[j.status] || 0) + 1;
            return acc;
        }, { total: 0 });

        res.json({
            workerRunning: syncWorkerRunning,
            summary,
            jobs,
            cursors,
        });
    }),
);

app.use((error, req, res, _next) => {
    if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "Invalid request payload", details: error.issues });
    }
    console.error(error);
    return res.status(500).json({ error: error.message || "Internal server error" });
});

const server = app.listen(port, host, () => {
    console.log(`Server running on http://${host}:${port}`);
    setInterval(() => {
        processSyncJobs().catch((e) => console.error("Sync worker tick error:", e));
    }, 3000);
    setInterval(() => {
        ensureMetaSnapshotForCurrentPatch().catch((e) => console.error("Meta auto-sync tick error:", e));
    }, META_AUTO_SYNC_MS);
    processSyncJobs().catch((e) => console.error("Initial sync worker error:", e));
    ensureMetaSnapshotForCurrentPatch().catch((e) => console.error("Initial meta auto-sync error:", e));
});

server.on("error", (error) => {
    console.error(`Failed to bind server on ${host}:${port}`, error);
    process.exit(1);
});

const shutdown = async () => {
    await prisma.$disconnect();
    process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
