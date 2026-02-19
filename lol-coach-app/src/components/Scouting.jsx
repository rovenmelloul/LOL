import { useState, useEffect, useRef } from 'react';
import { apiUrl } from '../lib/api';

const MANUAL_RANKS_STORAGE_KEY = 'lol_coach_manual_ranks_v1';
const MANUAL_ROLES_STORAGE_KEY = 'lol_coach_manual_roles_v1';
const LANE_WEIGHTS_STORAGE_KEY = 'lol_coach_lane_weights_v1';
const TIER_OPTIONS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const DIVISION_OPTIONS = ['IV', 'III', 'II', 'I'];
const ROLE_OPTIONS = ['TOP', 'JGL', 'MID', 'ADC', 'SUP'];
const ANALYSIS_MATCH_COUNT = 30;
const DISPLAYED_MATCH_COUNT = 15;
const FETCH_TIMEOUT_MS = 15000;
const BAN_MIN_GAMES_STRICT = 3;
const BAN_MIN_GAMES_FLEX = 2;
const HISTORY_FETCH_ATTEMPTS = [30, 15, 5];
const PROFILE_FETCH_ATTEMPTS = 2;
const HISTORY_CACHE_STORAGE_KEY = 'lol_coach_history_cache_v1';
const HISTORY_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6h
const MULTI_SCOUT_TOTAL_MATCH_BUDGET = 120;
const DEFAULT_LANE_WEIGHTS = {
    TOP: 1.0,
    JGL: 1.3,
    MID: 1.3,
    ADC: 1.3,
    SUP: 0.9,
    highEloAdcBonus: 0.15,
    highEloMidBonus: 0.12,
    highEloJglBonus: 0.1
};

const normalizeRiotId = (value) => (value || '').toString().trim().toLowerCase();
function Scouting({ initialData }) {
    // Search inputs
    const [searchInput, setSearchInput] = useState('');
    const [region, setRegion] = useState('euw');

    // Data
    const [profiles, setProfiles] = useState([]);
    const [teams, setTeams] = useState([]);

    const [loading, setLoading] = useState(false);
    const [progress, setProgress] = useState(''); // "Scouting 1/5..."
    const [error, setError] = useState(null);
    const [version, setVersion] = useState('');
    const profilesRef = useRef([]);
    const pendingKeysRef = useRef(new Set());
    const lastAutoScoutSignatureRef = useRef('');
    const historyQueueRef = useRef([]);
    const historyWorkerRunningRef = useRef(false);
    const manualRanksLoadedRef = useRef(new Set());
    const [manualRanks, setManualRanks] = useState(() => {
        try {
            const raw = localStorage.getItem(MANUAL_RANKS_STORAGE_KEY);
            return raw ? JSON.parse(raw) : {};
        } catch (e) {
            console.error('Failed to parse saved manual ranks:', e);
            return {};
        }
    });
    const [manualRoles, setManualRoles] = useState(() => {
        try {
            const raw = localStorage.getItem(MANUAL_ROLES_STORAGE_KEY);
            return raw ? JSON.parse(raw) : {};
        } catch (e) {
            console.error('Failed to parse saved manual roles:', e);
            return {};
        }
    });
    const [laneWeights, setLaneWeights] = useState(() => {
        try {
            const raw = localStorage.getItem(LANE_WEIGHTS_STORAGE_KEY);
            return raw ? { ...DEFAULT_LANE_WEIGHTS, ...JSON.parse(raw) } : DEFAULT_LANE_WEIGHTS;
        } catch (e) {
            console.error('Failed to parse lane weights:', e);
            return DEFAULT_LANE_WEIGHTS;
        }
    });
    const [proMetaRows, setProMetaRows] = useState([]);
    const [proMetaInfo, setProMetaInfo] = useState({ source: 'unknown', updatedAt: null, patch: null, focusRegion: null });
    const [analysisTargetPerPlayer, setAnalysisTargetPerPlayer] = useState(ANALYSIS_MATCH_COUNT);
    const historyCacheRef = useRef({});

    useEffect(() => {
        profilesRef.current = profiles;
    }, [profiles]);

    useEffect(() => {
        if (profiles.length === 0) return;
        hydrateManualRanksForPuuids(profiles.map(p => p.account.puuid));
    }, [profiles]);

    useEffect(() => {
        localStorage.setItem(MANUAL_RANKS_STORAGE_KEY, JSON.stringify(manualRanks));
    }, [manualRanks]);

    useEffect(() => {
        localStorage.setItem(MANUAL_ROLES_STORAGE_KEY, JSON.stringify(manualRoles));
    }, [manualRoles]);

    useEffect(() => {
        localStorage.setItem(LANE_WEIGHTS_STORAGE_KEY, JSON.stringify(laneWeights));
    }, [laneWeights]);

    useEffect(() => {
        try {
            const raw = localStorage.getItem(HISTORY_CACHE_STORAGE_KEY);
            historyCacheRef.current = raw ? JSON.parse(raw) : {};
        } catch (e) {
            console.error('Failed to parse history cache:', e);
            historyCacheRef.current = {};
        }
    }, []);

    useEffect(() => {
        fetch('https://ddragon.leagueoflegends.com/api/versions.json')
            .then(res => res.json())
            .then(v => setVersion(v[0]));

        fetch(apiUrl('/api/teams'))
            .then(res => res.json())
            .then(data => setTeams(data));
    }, []);

    useEffect(() => {
        if (initialData) {
            if (initialData.names) {
                const dedupedNames = [...new Set(initialData.names.map(n => n.trim()).filter(Boolean))];
                const signature = dedupedNames.map(n => n.toLowerCase()).sort().join('|');
                if (signature === lastAutoScoutSignatureRef.current) return;
                lastAutoScoutSignatureRef.current = signature;

                setSearchInput(dedupedNames.join('\n')); // Use newline for display
                handleMultiScout(dedupedNames);
            } else if (initialData.gameName) {
                const query = `${initialData.gameName}#${initialData.tagLine}`;
                const signature = query.toLowerCase();
                if (signature === lastAutoScoutSignatureRef.current) return;
                lastAutoScoutSignatureRef.current = signature;

                setSearchInput(query);
                handleMultiScout([query]);
            }
        }
    }, [initialData]);

    const handleSearchSubmit = (e) => {
        e.preventDefault();
        const names = [...new Set(searchInput.split(/[\n,]+/).map(s => s.trim()).filter(Boolean))];
        handleMultiScout(names);
    };

    const isRankedMatch = (match) => {
        const q = match?.info?.queueId;
        return q === 420 || q === 440;
    };

    const isNormalSummonersRiftMatch = (match) => {
        const q = match?.info?.queueId;
        return q === 400 || q === 430;
    };

    const getQueueSignalWeight = (match) => {
        if (isRankedMatch(match)) return 1;
        if (isNormalSummonersRiftMatch(match)) return 0.55;
        return 0.35;
    };

    const getRelevantHistory = (history = []) => {
        const summonersRift = history.filter(match => isRankedMatch(match) || isNormalSummonersRiftMatch(match));
        if (summonersRift.length > 0) {
            // Keep ranked first, then normals.
            return [...summonersRift].sort((a, b) => Number(isRankedMatch(b)) - Number(isRankedMatch(a)));
        }
        return history;
    };

    const fetchJsonWithTimeout = async (url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch(url, { ...options, signal: controller.signal });
            let data = null;
            try {
                data = await res.json();
            } catch (_) {
                data = null;
            }
            return { ok: res.ok, status: res.status, data };
        } finally {
            clearTimeout(timeoutId);
        }
    };

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    const hydrateManualRanksForPuuids = async (puuids = []) => {
        const unique = [...new Set(puuids.map(p => (p || '').trim()).filter(Boolean))];
        const missing = unique.filter(puuid => !manualRanksLoadedRef.current.has(puuid));
        if (missing.length === 0) return;
        missing.forEach(puuid => manualRanksLoadedRef.current.add(puuid));

        try {
            const res = await fetchJsonWithTimeout(apiUrl('/api/manual-ranks/bulk'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ puuids: missing })
            }, 20000);
            if (!res.ok || !Array.isArray(res.data)) return;

            setManualRanks(prev => {
                const next = { ...prev };
                res.data.forEach(row => {
                    next[row.puuid] = {
                        tier: row.tier || '',
                        rank: row.rank || '',
                        leaguePoints: Number(row.leaguePoints || 0)
                    };
                });
                return next;
            });
        } catch (error) {
            console.error('Failed to hydrate manual ranks:', error);
        }
    };

    const upsertManualRankInDb = async (puuid, rankData) => {
        try {
            await fetch(apiUrl('/api/manual-ranks'), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    puuid,
                    tier: rankData.tier,
                    rank: rankData.rank || '',
                    leaguePoints: Number(rankData.leaguePoints || 0)
                })
            });
        } catch (error) {
            console.error('Failed to save manual rank:', error);
        }
    };

    const deleteManualRankInDb = async (puuid) => {
        try {
            await fetch(apiUrl(`/api/manual-ranks/${encodeURIComponent(puuid)}`), {
                method: 'DELETE'
            });
        } catch (error) {
            console.error('Failed to delete manual rank:', error);
        }
    };

    const enqueueHistoryLoad = (task) => {
        historyQueueRef.current.push(task);
        runHistoryWorker();
    };

    const getCachedHistory = (puuid, region) => {
        const key = `${region}:${puuid}`;
        const row = historyCacheRef.current[key];
        if (!row) return [];
        if (Date.now() - row.createdAt > HISTORY_CACHE_TTL_MS) return [];
        return Array.isArray(row.history) ? row.history : [];
    };

    const setCachedHistory = (puuid, region, history) => {
        const key = `${region}:${puuid}`;
        historyCacheRef.current[key] = {
            createdAt: Date.now(),
            history
        };
        localStorage.setItem(HISTORY_CACHE_STORAGE_KEY, JSON.stringify(historyCacheRef.current));
    };

    const runHistoryWorker = async () => {
        if (historyWorkerRunningRef.current) return;
        historyWorkerRunningRef.current = true;
        try {
            while (historyQueueRef.current.length > 0) {
                const task = historyQueueRef.current.shift();
                const { puuid, region, count } = task;
                try {
                    let history = [];

                    for (let i = 0; i < HISTORY_FETCH_ATTEMPTS.length; i++) {
                        const attemptCount = Math.min(HISTORY_FETCH_ATTEMPTS[i], count);
                        const histRes = await fetchJsonWithTimeout(apiUrl('/api/scout/riot/history'), {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ puuid, region, count: attemptCount })
                        }, 90000);

                        if (histRes.ok && Array.isArray(histRes.data) && histRes.data.length > 0) {
                            history = histRes.data;
                            break;
                        }

                        // If Riot throttles, wait before a single fallback attempt.
                        if (histRes.status === 429 && i < HISTORY_FETCH_ATTEMPTS.length - 1) {
                            await sleep(8000);
                        }
                    }

                    // Last-resort minimal fetch so each profile has at least some games when possible.
                    if (history.length === 0) {
                        const minimalRes = await fetchJsonWithTimeout(apiUrl('/api/scout/riot/history'), {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ puuid, region, count: 5 })
                        }, 90000);
                        if (minimalRes.ok && Array.isArray(minimalRes.data) && minimalRes.data.length > 0) {
                            history = minimalRes.data;
                        }
                    }

                    setProfiles(prev => prev.map(p => (
                        p.account.puuid === puuid
                            ? { ...p, history, loadingHistory: false, historyFailed: history.length === 0 }
                            : p
                    )));

                    if (history.length > 0) {
                        setCachedHistory(puuid, region, history);
                    } else {
                        const cachedHistory = getCachedHistory(puuid, region);
                        if (cachedHistory.length > 0) {
                            setProfiles(prev => prev.map(p => (
                                p.account.puuid === puuid
                                    ? { ...p, history: cachedHistory, loadingHistory: false, historyFailed: false }
                                    : p
                            )));
                        }
                    }
                } catch (error) {
                    console.error('History task failed:', error);
                    const cachedHistory = getCachedHistory(puuid, region);
                    setProfiles(prev => prev.map(p => (
                        p.account.puuid === puuid
                            ? {
                                ...p,
                                history: cachedHistory.length > 0 ? cachedHistory : p.history,
                                loadingHistory: false,
                                historyFailed: cachedHistory.length === 0
                            }
                            : p
                    )));
                }

                // Slow pacing between players to avoid Riot burst limits.
                await sleep(1800);
            }
        } catch (error) {
            console.error('History worker failed:', error);
        } finally {
            historyWorkerRunningRef.current = false;
            if (historyQueueRef.current.length > 0) runHistoryWorker();
        }
    };

    // --- SEQUENTIAL SCOUTING (Throttled) ---
    const handleMultiScout = async (names) => {
        setLoading(true);
        setError(null);
        const uniqueCount = Math.max(1, names.length);
        const countPerPlayer = uniqueCount > 1
            ? Math.max(10, Math.min(ANALYSIS_MATCH_COUNT, Math.floor(MULTI_SCOUT_TOTAL_MATCH_BUDGET / uniqueCount)))
            : ANALYSIS_MATCH_COUNT;
        setAnalysisTargetPerPlayer(countPerPlayer);

        const existingKeys = new Set(
            profiles.map(p => `${p.account.gameName.toLowerCase()}#${p.account.tagLine.toLowerCase()}`)
        );
        const seenBatchKeys = new Set();

        for (let i = 0; i < names.length; i++) {
            const fullName = names[i];
            setProgress(`Scouting ${i + 1}/${names.length}: ${fullName}`);
            let key = null;

            try {
                // Parse Name
                let gameName = fullName;
                let tagLine = 'EUW';
                if (fullName.includes('#')) {
                    const parts = fullName.split('#');
                    tagLine = parts.pop();
                    gameName = parts.join('#');
                } else {
                    tagLine = region.toUpperCase();
                }

                key = `${gameName.toLowerCase()}#${tagLine.toLowerCase()}`;
                const existsInState = profilesRef.current.some(
                    p => `${p.account.gameName.toLowerCase()}#${p.account.tagLine.toLowerCase()}` === key
                );
                const isPending = pendingKeysRef.current.has(key);

                if (existingKeys.has(key) || seenBatchKeys.has(key) || existsInState || isPending) {
                    console.log(`Skipping duplicate: ${fullName}`);
                    continue;
                }
                pendingKeysRef.current.add(key);

                // 1. Fetch Profile
                let profRes = { ok: false, status: 0, data: null };
                for (let attempt = 0; attempt < PROFILE_FETCH_ATTEMPTS; attempt++) {
                    profRes = await fetchJsonWithTimeout(apiUrl('/api/scout/riot/profile'), {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ gameName, tagLine, region })
                    });
                    if (profRes.ok) break;
                    await sleep(500 + (attempt * 700));
                }

                if (!profRes.ok) {
                    console.error(`Failed to fetch ${fullName}`, profRes.status);
                    // Don't Stop, just continue
                    // Maybe add a placeholder error profile?
                    continue;
                }

                const profData = profRes.data;
                if (profData.error) continue;

                const profileObj = {
                    ...profData,
                    history: [],
                    loadingHistory: true,
                    historyFailed: false
                };

                // Add to list immediately, but keep list unique by Riot ID.
                setProfiles(prev => {
                    const alreadyThere = prev.some(
                        p => p.account.gameName.toLowerCase() === profileObj.account.gameName.toLowerCase()
                            && p.account.tagLine.toLowerCase() === profileObj.account.tagLine.toLowerCase()
                    );
                    if (alreadyThere) return prev;
                    return [...prev, profileObj];
                });
                existingKeys.add(key);
                seenBatchKeys.add(key);
                hydrateManualRanksForPuuids([profData.account.puuid]);

                // 2. Queue history loads sequentially to avoid Riot throttling spikes.
                enqueueHistoryLoad({ puuid: profData.account.puuid, region, count: countPerPlayer });

                // THROTTLE: Wait 1.2s before next request to avoid 429
                if (i < names.length - 1) {
                    await new Promise(r => setTimeout(r, 1200));
                }

            } catch (err) {
                console.error(err);
                setError('Riot API est lente/limitée. J’ai continué le scan partiellement.');
            } finally {
                if (key) pendingKeysRef.current.delete(key);
            }
        }

        setLoading(false);
        setProgress('');
    };

    const addToTeam = async (teamId, profile) => {
        if (!teamId) return;
        const selectedRole = getEffectiveRole(profile) === 'AUTO' ? 'FILL' : getEffectiveRole(profile);
        try {
            await fetch(apiUrl('/api/players'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    summonerName: `${profile.account.gameName}#${profile.account.tagLine}`,
                    role: selectedRole,
                    teamId: parseInt(teamId)
                })
            });
            alert(`Added to team!`);
        } catch (e) {
            console.error(e);
        }
    };

    // --- SMART ANALYTICS ---
    useEffect(() => {
        const fetchMeta = async () => {
            try {
                const proRes = await fetch(apiUrl('/api/stats/meta-pro'));
                if (proRes.ok) {
                    const proData = await proRes.json();
                    if (Array.isArray(proData)) {
                        setProMetaRows(proData);
                    } else {
                        setProMetaRows(Array.isArray(proData?.rows) ? proData.rows : []);
                        setProMetaInfo({
                            source: proData?.source || 'unknown',
                            updatedAt: proData?.updatedAt || null,
                            patch: proData?.patch || null,
                            focusRegion: proData?.focusRegion || null
                        });
                    }
                    return;
                }
            } catch (e) {
                console.error("Meta-pro fetch error", e);
            }

            try {
                const fallbackRes = await fetch(apiUrl('/api/stats/meta'));
                const fallbackData = await fallbackRes.json();
                const normalized = Array.isArray(fallbackData)
                    ? fallbackData.map(name => ({ champion: name, presence: 45, banRate: 15, flex: false }))
                    : [];
                setProMetaRows(normalized);
                setProMetaInfo({ source: 'fallback_meta_endpoint', updatedAt: null, patch: null, focusRegion: null });
            } catch (e) {
                console.error("Meta fetch error", e);
            }
        };

        fetchMeta();
    }, []);

    const getRankInfo = (profile, type) => {
        if (!profile.league) return null;
        return profile.league.find(l => l.queueType === type);
    };

    const getRankStrength = (rankData) => {
        if (!rankData?.tier) return 0.9;

        const tierBase = {
            IRON: 4,
            BRONZE: 9,
            SILVER: 15,
            GOLD: 24,
            PLATINUM: 35,
            EMERALD: 48,
            DIAMOND: 62,
            MASTER: 76,
            GRANDMASTER: 88,
            CHALLENGER: 100
        };
        const divisionBonus = { IV: 0, III: 2, II: 4, I: 6 };
        const lpBonus = Math.min(8, Math.floor(Number(rankData.leaguePoints || 0) / 25));
        const rawScore = (tierBase[rankData.tier] || 18) + (divisionBonus[rankData.rank] || 0) + lpBonus;
        return Math.max(0.5, rawScore / 40);
    };

    const getEffectiveRank = (profile) => {
        const manual = manualRanks[profile.account.puuid];
        if (manual?.tier) {
            return {
                tier: manual.tier,
                rank: manual.rank || '',
                leaguePoints: Number(manual.leaguePoints || 0),
                source: 'manual'
            };
        }

        const solo = getRankInfo(profile, 'RANKED_SOLO_5x5');
        if (solo) return { ...solo, source: 'riot' };
        return null;
    };

    const updateManualRank = (puuid, patch) => {
        let nextValue = null;
        setManualRanks(prev => {
            nextValue = {
                tier: prev[puuid]?.tier || '',
                rank: prev[puuid]?.rank || '',
                leaguePoints: prev[puuid]?.leaguePoints || 0,
                ...patch
            };
            return {
                ...prev,
                [puuid]: nextValue
            };
        });
        if (nextValue?.tier) {
            upsertManualRankInDb(puuid, nextValue);
        }
    };

    const clearManualRank = (puuid) => {
        setManualRanks(prev => {
            const next = { ...prev };
            delete next[puuid];
            return next;
        });
        deleteManualRankInDb(puuid);
    };

    const updateManualRole = (puuid, role) => {
        setManualRoles(prev => ({
            ...prev,
            [puuid]: role
        }));
    };

    const getEffectiveRole = (profile) => {
        const manualRole = manualRoles[profile.account.puuid];
        if (manualRole) return manualRole;

        const profileId = normalizeRiotId(`${profile.account.gameName}#${profile.account.tagLine}`);
        for (const team of teams) {
            for (const player of (team.players || [])) {
                if (normalizeRiotId(player.summonerName) === profileId && player.role) {
                    return player.role;
                }
            }
        }

        return 'AUTO';
    };

    const getRolePriorityWeight = (role, rankStrength) => {
        if (role === 'AUTO') return 1.0;
        let weight = laneWeights[role] || 1.0;

        // High-level ADC and MID often become higher leverage in coordinated games.
        if (rankStrength >= 1.1 && role === 'ADC') weight += Number(laneWeights.highEloAdcBonus || 0);
        if (rankStrength >= 1.1 && role === 'MID') weight += Number(laneWeights.highEloMidBonus || 0);
        if (rankStrength >= 1.2 && role === 'JGL') weight += Number(laneWeights.highEloJglBonus || 0);

        return weight;
    };

    const updateLaneWeight = (key, value) => {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return;
        setLaneWeights(prev => ({
            ...prev,
            [key]: numeric
        }));
    };

    const resetLaneWeights = () => {
        setLaneWeights(DEFAULT_LANE_WEIGHTS);
    };

    const getSmartBans = () => {
        if (profiles.length === 0) return [];

        const champStats = {};
        const perPlayer = {};
        const proMetaMap = new Map(proMetaRows.map(row => [row.champion, row]));

        profiles.forEach(prof => {
            const effectiveRank = getEffectiveRank(prof);
            const rankWeight = getRankStrength(effectiveRank);
            const role = getEffectiveRole(prof);
            const roleWeight = getRolePriorityWeight(role, rankWeight);
            perPlayer[prof.account.puuid] = {
                rankWeight,
                role,
                roleWeight,
                totalGames: 0,
                championCounts: {}
            };

            const relevantHistory = getRelevantHistory(prof.history);
            relevantHistory.forEach((match, index) => {
                const p = match.info.participants.find(part => part.puuid === prof.account.puuid);
                if (!p) return;

                const name = p.championName;
                const recencyWeight = Math.max(0.6, 1 - (index * 0.005));
                const queueWeight = getQueueSignalWeight(match);
                const signalWeight = rankWeight * roleWeight * recencyWeight * queueWeight;
                const kda = (p.kills + p.assists) / Math.max(1, p.deaths);

                perPlayer[prof.account.puuid].totalGames += 1;
                perPlayer[prof.account.puuid].championCounts[name] = (perPlayer[prof.account.puuid].championCounts[name] || 0) + 1;

                if (!champStats[name]) {
                    champStats[name] = {
                        rawGames: 0,
                        weightedGames: 0,
                        weightedWins: 0,
                        weightedKdaSum: 0,
                        playerCounts: {},
                        playerStats: {},
                        playerNameSet: new Set(),
                        weightedRankContribution: 0
                    };
                }

                champStats[name].rawGames += 1;
                champStats[name].weightedGames += signalWeight;
                if (p.win) champStats[name].weightedWins += signalWeight;
                champStats[name].weightedKdaSum += kda * signalWeight;
                champStats[name].weightedRankContribution += rankWeight * signalWeight;
                champStats[name].playerCounts[prof.account.puuid] = (champStats[name].playerCounts[prof.account.puuid] || 0) + 1;
                if (!champStats[name].playerStats[prof.account.puuid]) {
                    champStats[name].playerStats[prof.account.puuid] = { games: 0, wins: 0, kdaSum: 0 };
                }
                champStats[name].playerStats[prof.account.puuid].games += 1;
                if (p.win) champStats[name].playerStats[prof.account.puuid].wins += 1;
                champStats[name].playerStats[prof.account.puuid].kdaSum += kda;
                champStats[name].playerNameSet.add(prof.account.gameName);
            });
        });

        const playerFocusBoosts = {};
        const otpThreatBoosts = {};
        const rankedPlayers = Object.entries(perPlayer)
            .sort((a, b) => b[1].rankWeight - a[1].rankWeight);

        rankedPlayers.forEach(([puuid, player], idx) => {
            // Focus top 3 ranked players in the scouted roster.
            if (idx > 2) return;
            const threats = [];

            Object.entries(champStats).forEach(([champName, stat]) => {
                const ps = stat.playerStats[puuid];
                if (!ps || ps.games < 4) return;

                const usage = ps.games / Math.max(1, player.totalGames);
                const wr = (ps.wins / ps.games) * 100;
                const kda = ps.kdaSum / ps.games;

                // Per-player threat: comfort + results + player rank priority.
                const playerThreatScore =
                    (usage * 70)
                    + (wr >= 58 ? 18 : wr >= 52 ? 10 : 0)
                    + (kda >= 3.2 ? 8 : kda >= 2.4 ? 4 : 0)
                    + (player.rankWeight * 16)
                    + ((player.roleWeight - 1) * 20);

                threats.push({ champName, playerThreatScore });
            });

            threats
                .sort((a, b) => b.playerThreatScore - a.playerThreatScore)
                .slice(0, 2)
                .forEach((threat, threatIdx) => {
                    // Stronger boost on #1 threat, lighter on #2.
                    const boost = threatIdx === 0 ? 24 : 14;
                    playerFocusBoosts[threat.champName] = (playerFocusBoosts[threat.champName] || 0) + boost;
                });
        });

        // Hard priority for high-rank one-tricks: they should almost always appear in ban suggestions.
        rankedPlayers.slice(0, 3).forEach(([puuid, player], idx) => {
            const champs = Object.entries(player.championCounts).sort((a, b) => b[1] - a[1]);
            const [mainChamp, mainGames] = champs[0] || [];
            if (!mainChamp || !mainGames || player.totalGames < 6) return;

            const usage = mainGames / Math.max(1, player.totalGames);
            if (usage < 0.5 || mainGames < 4) return;

            // Top ranked target gets the strongest OTP enforcement.
            const idxBoost = idx === 0 ? 75 : idx === 1 ? 55 : 40;
            const rankBoost = Math.round(player.rankWeight * 22);
            otpThreatBoosts[mainChamp] = (otpThreatBoosts[mainChamp] || 0) + idxBoost + rankBoost;
        });

        const scored = Object.entries(champStats)
            .map(([name, stat]) => {
                const weightedGames = stat.weightedGames;
                const wr = weightedGames > 0 ? (stat.weightedWins / weightedGames) * 100 : 0;
                const kda = weightedGames > 0 ? stat.weightedKdaSum / weightedGames : 0;
                const avgRankWeight = weightedGames > 0 ? (stat.weightedRankContribution / weightedGames) : 0.7;
                const uniquePlayers = stat.playerNameSet.size;
                const proMeta = proMetaMap.get(name);
                const presence = proMeta?.presence || 0;
                const banRate = proMeta?.banRate || 0;
                const isMeta = Boolean(proMeta);
                const isFlex = Boolean(proMeta?.flex);

                let comfortScore = 0;
                Object.entries(stat.playerCounts).forEach(([puuid, champGames]) => {
                    const player = perPlayer[puuid];
                    if (!player || player.totalGames === 0) return;
                    const usage = champGames / player.totalGames;
                    if (champGames >= 5 && usage >= 0.25) comfortScore += 22 * usage * (1 + player.rankWeight * 0.35);
                    else if (champGames >= 3 && usage >= 0.18) comfortScore += 10 * usage * (1 + player.rankWeight * 0.25);
                    comfortScore += ((player.roleWeight - 1) * 4);
                });

                const performanceScore =
                    (wr >= 62 ? 34 : wr >= 56 ? 20 : wr >= 50 ? 10 : 0)
                    + (kda >= 4.2 ? 14 : kda >= 3.2 ? 8 : kda >= 2.4 ? 4 : 0);
                const volumeScore = Math.min(26, weightedGames * 2.8);
                const rankScore = avgRankWeight * 34;
                const proMetaScore = (presence * 0.18) + (banRate * 0.14) + (isFlex ? 5 : 0);
                const otpBoost = otpThreatBoosts[name] || 0;
                const score = performanceScore + volumeScore + comfortScore + rankScore + proMetaScore + (playerFocusBoosts[name] || 0) + otpBoost;
                const minGamesRequired = presence >= 70 ? BAN_MIN_GAMES_FLEX : BAN_MIN_GAMES_STRICT;
                const hasEnoughGames = stat.rawGames >= minGamesRequired;
                const isOtpThreat = otpBoost > 0;
                const confidence = hasEnoughGames
                    ? (stat.rawGames >= 8 ? 'high' : 'medium')
                    : (isOtpThreat ? 'medium' : 'low');

                return {
                    name,
                    wr,
                    matches: Math.round(weightedGames),
                    rawGames: stat.rawGames,
                    kda,
                    avgRankWeight,
                    uniquePlayers,
                    isMeta,
                    isFlex,
                    presence,
                    banRate,
                    otpBoost,
                    isOtpThreat,
                    focusBoost: playerFocusBoosts[name] || 0,
                    minGamesRequired,
                    hasEnoughGames,
                    confidence,
                    score
                };
            })
            .filter(c => (c.hasEnoughGames || c.isOtpThreat) && c.score > (profiles.length <= 2 ? 12 : 20))
            .sort((a, b) => b.score - a.score);

        const boosted = scored.filter(c => c.focusBoost > 0).sort((a, b) => b.focusBoost - a.focusBoost);
        const byName = new Map();
        boosted.forEach(c => byName.set(c.name, c));
        scored.forEach(c => {
            if (!byName.has(c.name) && byName.size < 8) byName.set(c.name, c);
        });
        const merged = [...byName.values()].slice(0, 8);
        if (merged.length > 0) return merged;

        // Fallback: always return something from available history.
        const fallback = {};
        profiles.forEach(prof => {
            getRelevantHistory(prof.history).forEach(match => {
                const p = match.info?.participants?.find(part => part.puuid === prof.account.puuid);
                if (!p) return;
                const champ = p.championName;
                if (!fallback[champ]) fallback[champ] = { name: champ, games: 0, wins: 0, score: 0, uniquePlayers: new Set() };
                fallback[champ].games += 1;
                if (p.win) fallback[champ].wins += 1;
                fallback[champ].uniquePlayers.add(prof.account.gameName);
            });
        });
        return Object.values(fallback)
            .map(c => ({
                ...c,
                wr: c.games ? (c.wins / c.games) * 100 : 0,
                uniquePlayers: c.uniquePlayers.size,
                score: c.games * 3 + (c.wins / Math.max(1, c.games)) * 10
            }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 5);
    };

    const recommendedBans = getSmartBans();
    const analyzedGames = profiles.reduce((sum, p) => sum + getRelevantHistory(p.history).length, 0);

    const getParticipant = (match, puuid) => match.info.participants.find(p => p.puuid === puuid);

    const getChampionStats = (history, puuid) => {
        const stats = {};
        const relevantHistory = getRelevantHistory(history);
        relevantHistory.forEach(match => {
            const p = getParticipant(match, puuid);
            if (!p) return;
            if (!stats[p.championName]) stats[p.championName] = { games: 0, wins: 0, kills: 0, deaths: 0, assists: 0 };
            stats[p.championName].games++;
            if (p.win) stats[p.championName].wins++;
            stats[p.championName].kills += p.kills;
            stats[p.championName].deaths += p.deaths;
            stats[p.championName].assists += p.assists;
        });
        return Object.entries(stats).map(([name, data]) => ({ name, ...data })).sort((a, b) => b.games - a.games).slice(0, 3);
    };

    const exportScrimReport = () => {
        const now = new Date();
        const timestamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const header = [
            '# Scrim Draft Report',
            '',
            `Generated: ${now.toLocaleString()}`,
            `Region: ${region.toUpperCase()}`,
            `Profiles analyzed: ${profiles.length}`,
            `Games analyzed (total): ${analyzedGames}`,
            ''
        ];

        const bansSection = [
            '## Priority Bans',
            ...(recommendedBans.length > 0
                ? recommendedBans.map((b, idx) =>
                    `${idx + 1}. ${b.name} | WR ${(b.wr ?? 0).toFixed(1)}% | Games ${b.rawGames ?? b.games ?? 0} | Rank x${(b.avgRankWeight ?? 1).toFixed(2)} | Score ${(b.score ?? 0).toFixed(1)}`
                )
                : ['- No ban recommendation available (insufficient data).']),
            ''
        ];


        const playerLines = [];
        profiles.forEach((prof) => {
            const effectiveRank = getEffectiveRank(prof);
            const role = getEffectiveRole(prof);
            const topChamps = getChampionStats(prof.history, prof.account.puuid);
            const rankLabel = effectiveRank
                ? `${effectiveRank.tier} ${effectiveRank.rank} ${effectiveRank.leaguePoints} LP`
                : 'Unranked';
            playerLines.push(`### ${prof.account.gameName}#${prof.account.tagLine}`);
            playerLines.push(`- Role: ${role === 'AUTO' ? 'Non défini (AUTO)' : role}`);
            playerLines.push(`- Rank: ${rankLabel}`);
            playerLines.push(`- History status: ${prof.historyFailed ? 'Partial (rate-limited)' : 'OK'}`);
            if (topChamps.length === 0) {
                playerLines.push('- Top champs: N/A');
            } else {
                const top = topChamps.map((c) => `${c.name} (${((c.wins / Math.max(1, c.games)) * 100).toFixed(0)}% WR, ${c.games}g)`).join(', ');
                playerLines.push(`- Top champs: ${top}`);
            }
            playerLines.push('');
        });

        const content = [...header, ...bansSection, '## Player Breakdown', ...playerLines].join('\n');
        const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `scrim-report-${timestamp}.md`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    return (
        <div className="p-4 max-w-7xl mx-auto">
            <h2 className="text-2xl font-bold mb-6">Multi-Scouting & Analysis</h2>

            {/* SEARCH */}
            <form onSubmit={handleSearchSubmit} className="mb-8 flex gap-4 bg-gray-800 p-4 rounded shadow-lg items-start">
                <textarea
                    placeholder="Names (comma or new line)"
                    className="p-3 bg-gray-700 rounded flex-grow border border-gray-600 focus:border-blue-500 outline-none h-14 resize-none"
                    value={searchInput}
                    onChange={e => setSearchInput(e.target.value)}
                />
                <select
                    className="p-3 bg-gray-700 rounded border border-gray-600 h-14"
                    value={region}
                    onChange={e => setRegion(e.target.value)}
                >
                    <option value="euw">EUW</option>
                    <option value="na">NA</option>
                    <option value="kr">KR</option>
                </select>
                <div className="flex flex-col gap-2">
                    <button
                        type="submit"
                        className="bg-blue-600 px-6 py-2 rounded hover:bg-blue-500 font-bold h-10 w-32"
                        disabled={loading}
                    >
                        {loading ? '...' : '+ Scout'}
                    </button>
                    {profiles.length > 0 && (
                        <button type="button" onClick={() => { setProfiles([]); }} className="bg-red-900/50 text-red-300 px-6 py-1 rounded text-xs border border-red-800 h-8 w-32">
                            Clear
                        </button>
                    )}
                    {profiles.length > 0 && (
                        <button
                            type="button"
                            onClick={exportScrimReport}
                            className="bg-emerald-900/50 text-emerald-300 px-4 py-1 rounded text-xs border border-emerald-800 h-8"
                        >
                            Export Scrim Report
                        </button>
                    )}
                </div>
            </form>

            <div className="mb-8 bg-gray-900/60 border border-gray-700 rounded-lg p-4">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-bold text-gray-200">Lane Priorities</h3>
                    <button
                        type="button"
                        onClick={resetLaneWeights}
                        className="text-xs px-2 py-1 rounded border border-gray-600 text-gray-300 hover:bg-gray-700"
                    >
                        Reset Defaults
                    </button>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2">
                    {['TOP', 'JGL', 'MID', 'ADC', 'SUP'].map(role => (
                        <label key={role} className="text-xs text-gray-300">
                            <div className="mb-1">{role}</div>
                            <input
                                type="number"
                                step="0.05"
                                min="0.6"
                                max="2.0"
                                className="w-full bg-gray-800 border border-gray-600 rounded p-1"
                                value={laneWeights[role]}
                                onChange={(e) => updateLaneWeight(role, e.target.value)}
                            />
                        </label>
                    ))}
                    <label className="text-xs text-gray-300">
                        <div className="mb-1">ADC bonus</div>
                        <input
                            type="number"
                            step="0.01"
                            min="0"
                            max="0.5"
                            className="w-full bg-gray-800 border border-gray-600 rounded p-1"
                            value={laneWeights.highEloAdcBonus}
                            onChange={(e) => updateLaneWeight('highEloAdcBonus', e.target.value)}
                        />
                    </label>
                    <label className="text-xs text-gray-300">
                        <div className="mb-1">MID bonus</div>
                        <input
                            type="number"
                            step="0.01"
                            min="0"
                            max="0.5"
                            className="w-full bg-gray-800 border border-gray-600 rounded p-1"
                            value={laneWeights.highEloMidBonus}
                            onChange={(e) => updateLaneWeight('highEloMidBonus', e.target.value)}
                        />
                    </label>
                    <label className="text-xs text-gray-300">
                        <div className="mb-1">JGL bonus</div>
                        <input
                            type="number"
                            step="0.01"
                            min="0"
                            max="0.5"
                            className="w-full bg-gray-800 border border-gray-600 rounded p-1"
                            value={laneWeights.highEloJglBonus}
                            onChange={(e) => updateLaneWeight('highEloJglBonus', e.target.value)}
                        />
                    </label>
                </div>
            </div>

            {/* ERROR MESSAGE */}
            {error && (
                <div className="mb-6 bg-red-900/50 text-red-200 p-4 rounded border border-red-500 flex justify-between items-center">
                    <span>{error}</span>
                    <button onClick={() => setError(null)} className="text-sm underline">Dismiss</button>
                </div>
            )}

            {/* LOADING BAR */}
            {loading && (
                <div className="mb-6 bg-blue-900/20 text-blue-300 p-3 rounded border border-blue-800 text-center font-mono animate-pulse">
                    {progress}
                </div>
            )}

            {/* RECOMMENDED BANS */}
            {recommendedBans.length > 0 && (
                <div className="mb-8 bg-red-900/10 border border-red-800 p-4 rounded-xl">
                    <h3 className="text-red-400 font-bold text-lg mb-3 flex items-center gap-2">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>
                        Recommended Bans (Rank + Pro Meta + Comfort Picks)
                    </h3>
                    <p className="text-xs text-gray-400 mb-3">
                        Analyse sur {analyzedGames} matchs cumulés (ranked prioritaire + normales pondérées) (cible {analysisTargetPerPlayer}/joueur, affichage limité aux {DISPLAYED_MATCH_COUNT} derniers matchs par joueur).
                    </p>
                    <p className="text-[10px] text-gray-500 mb-3">
                        Source méta pro: {proMetaInfo.source}
                        {proMetaInfo.patch ? ` • patch ${proMetaInfo.patch}` : ''}
                        {proMetaInfo.focusRegion ? ` • focus ${proMetaInfo.focusRegion}` : ''}
                        {proMetaInfo.updatedAt ? ` • maj ${proMetaInfo.updatedAt}` : ''}
                    </p>
                    <div className="flex flex-wrap gap-6">
                        {recommendedBans.map(ban => (
                            <div key={ban.name} className="flex items-center gap-3 bg-red-900/20 p-2 pr-4 rounded-lg border border-red-800/50">
                                <img src={`https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${ban.name}.png`} className="w-10 h-10 rounded-full border border-red-500" />
                                <div>
                                    <div className="font-bold text-red-200">{ban.name}</div>
                                    <div className="text-xs text-red-400">
                                        {(ban.rawGames ?? ban.games ?? 0)} games{ban.minGamesRequired ? ` (min ${ban.minGamesRequired})` : ''} • {(ban.wr ?? 0).toFixed(0)}% WR • Rank x{(ban.avgRankWeight ?? 1).toFixed(2)}
                                    </div>
                                    <div className="flex gap-1 mt-1">
                                        {ban.isMeta && <span className="px-1.5 py-0.5 rounded bg-yellow-900/50 text-yellow-500 text-[10px] border border-yellow-800">PRO META {ban.presence ?? 0}%</span>}
                                        {ban.isFlex && <span className="px-1.5 py-0.5 rounded bg-indigo-900/50 text-indigo-300 text-[10px] border border-indigo-800">FLEX</span>}
                                        {(ban.banRate ?? 0) >= 30 && <span className="px-1.5 py-0.5 rounded bg-orange-900/50 text-orange-300 text-[10px] border border-orange-800">HIGH BAN</span>}
                                        {(ban.uniquePlayers ?? 1) > 1 && <span className="px-1.5 py-0.5 rounded bg-blue-900/50 text-blue-300 text-[10px] border border-blue-800">MULTI</span>}
                                        {(ban.focusBoost ?? 0) > 0 && <span className="px-1.5 py-0.5 rounded bg-emerald-900/50 text-emerald-300 text-[10px] border border-emerald-800">PLAYER THREAT</span>}
                                        {(ban.isOtpThreat ?? false) && <span className="px-1.5 py-0.5 rounded bg-fuchsia-900/50 text-fuchsia-200 text-[10px] border border-fuchsia-800">OTP THREAT</span>}
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* GRID */}
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                {profiles.map(prof => {
                    const effectiveRank = getEffectiveRank(prof);
                    const manualRank = manualRanks[prof.account.puuid] || { tier: '', rank: '', leaguePoints: '' };
                    const topChamps = getChampionStats(prof.history, prof.account.puuid);
                    const selectedRole = getEffectiveRole(prof);
                    return (
                        <div key={prof.account.puuid} className="bg-gray-800 rounded-xl border border-gray-700 shadow-xl overflow-hidden flex flex-col">
                            {/* HEADER */}
                            <div className="p-6 bg-gray-900/50 flex items-start justify-between">
                                <div className="flex items-center gap-4">
                                    <div className="relative">
                                        <img
                                            src={`https://ddragon.leagueoflegends.com/cdn/${version}/img/profileicon/${prof.summoner.profileIconId}.png`}
                                            className="w-16 h-16 rounded-xl border-2 border-yellow-500"
                                        />
                                        <span className="absolute -bottom-2 -right-2 bg-gray-800 text-[10px] px-1.5 py-0.5 rounded border border-gray-600">
                                            {prof.summoner.summonerLevel}
                                        </span>
                                    </div>
                                    <div>
                                        <h3 className="text-xl font-bold text-white">{prof.account.gameName} <span className="text-gray-400">#{prof.account.tagLine}</span></h3>
                                        <div className="mt-1 flex items-center gap-2">
                                            {effectiveRank ? (
                                                <span className="text-blue-300 text-sm font-bold bg-blue-900/30 px-2 py-0.5 rounded border border-blue-800">
                                                    {effectiveRank.tier} {effectiveRank.rank} - {effectiveRank.leaguePoints} LP
                                                </span>
                                            ) : <span className="text-gray-500 text-sm italic">Unranked</span>}
                                            {effectiveRank?.source === 'manual' && (
                                                <span className="text-[10px] px-2 py-0.5 rounded border border-amber-800 text-amber-300 bg-amber-900/30">
                                                    Manual
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex flex-col gap-2">
                                    <select
                                        className="text-xs bg-gray-700 p-1 rounded border border-gray-600 max-w-[120px]"
                                        onChange={(e) => { if (e.target.value) { addToTeam(e.target.value, prof); e.target.value = ""; } }}
                                    >
                                        <option value="">+ Add to Team</option>
                                        {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                                    </select>
                                    <select
                                        className="text-[10px] bg-gray-700 p-1 rounded border border-gray-600"
                                        value={selectedRole}
                                        onChange={(e) => {
                                            if (e.target.value === 'AUTO') {
                                                setManualRoles(prev => {
                                                    const next = { ...prev };
                                                    delete next[prof.account.puuid];
                                                    return next;
                                                });
                                                return;
                                            }
                                            updateManualRole(prof.account.puuid, e.target.value);
                                        }}
                                    >
                                        <option value="AUTO">Role: AUTO</option>
                                        {ROLE_OPTIONS.map(role => <option key={role} value={role}>Role: {role}</option>)}
                                    </select>
                                    <div className="flex items-center gap-1">
                                        <select
                                            className="text-[10px] bg-gray-700 p-1 rounded border border-gray-600"
                                            value={manualRank.tier}
                                            onChange={(e) => updateManualRank(prof.account.puuid, { tier: e.target.value })}
                                        >
                                            <option value="">Tier</option>
                                            {TIER_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
                                        </select>
                                        <select
                                            className="text-[10px] bg-gray-700 p-1 rounded border border-gray-600 w-14"
                                            value={manualRank.rank}
                                            onChange={(e) => updateManualRank(prof.account.puuid, { rank: e.target.value })}
                                        >
                                            <option value="">Div</option>
                                            {DIVISION_OPTIONS.map(d => <option key={d} value={d}>{d}</option>)}
                                        </select>
                                        <input
                                            type="number"
                                            min="0"
                                            max="2000"
                                            className="text-[10px] bg-gray-700 p-1 rounded border border-gray-600 w-16"
                                            placeholder="LP"
                                            value={manualRank.leaguePoints}
                                            onChange={(e) => updateManualRank(prof.account.puuid, { leaguePoints: Number(e.target.value || 0) })}
                                        />
                                        <button
                                            type="button"
                                            className="text-[10px] px-2 py-1 rounded border border-gray-600 text-gray-300 hover:bg-gray-700"
                                            onClick={() => clearManualRank(prof.account.puuid)}
                                        >
                                            Reset
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {/* STATS */}
                            <div className="p-4 border-b border-gray-700 bg-gray-800/80 flex justify-between items-center">
                                <div className="text-sm text-gray-400">Most Played</div>
                                <div className="flex gap-2">
                                    {prof.loadingHistory && <span className="text-xs text-blue-400">Loading history...</span>}
                                    {!prof.loadingHistory && topChamps.length === 0 && <span className="text-xs text-gray-600">No recent games</span>}
                                    {topChamps.map(ch => (
                                        <div key={ch.name} className="flex flex-col items-center">
                                            <img
                                                src={`https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${ch.name}.png`}
                                                className="w-8 h-8 rounded-full border border-gray-600"
                                                title={`${ch.name}: ${ch.wins}W ${ch.games - ch.wins}L`}
                                            />
                                            <span className={`text-[10px] font-bold ${((ch.wins / ch.games)) >= 0.5 ? 'text-green-400' : 'text-red-400'}`}>
                                                {((ch.wins / ch.games) * 100).toFixed(0)}%
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {/* HISTORY LIST */}
                            <div className="p-4 space-y-2 max-h-[300px] overflow-y-auto bg-gray-900/30">
                                {prof.loadingHistory && (
                                    <div className="text-xs text-blue-300 bg-blue-900/20 border border-blue-800 rounded p-2">
                                        Collecte massive des matchs classés en cours...
                                    </div>
                                )}
                                {getRelevantHistory(prof.history).slice(0, DISPLAYED_MATCH_COUNT).map(match => {
                                    const p = getParticipant(match, prof.account.puuid);
                                    if (!p) return null;
                                    const win = p.win;
                                    const ago = Math.floor((Date.now() - match.info.gameEndTimestamp) / (1000 * 60 * 60 * 24));
                                    return (
                                        <div key={match.metadata.matchId} className={`flex items-center justify-between p-2 rounded border-l-2 ${win ? 'bg-blue-900/10 border-blue-500' : 'bg-red-900/10 border-red-500'}`}>
                                            <div className="flex items-center gap-3">
                                                <img src={`https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${p.championName}.png`} className="w-8 h-8 rounded border border-gray-700" />
                                                <div>
                                                    <div className={`text-xs font-bold ${win ? 'text-blue-300' : 'text-red-300'}`}>
                                                        {win ? 'Win' : 'Loss'} <span className="text-gray-500 font-normal">({match.info.gameMode})</span>
                                                    </div>
                                                    <div className="text-[10px] text-gray-500">{p.kills}/{p.deaths}/{p.assists} • {p.totalMinionsKilled + p.neutralMinionsKilled} CS</div>
                                                </div>
                                            </div>
                                            <div className="text-[10px] text-gray-600">{ago}d ago</div>
                                        </div>
                                    );
                                })}
                                {getRelevantHistory(prof.history).length > DISPLAYED_MATCH_COUNT && (
                                    <div className="text-[10px] text-gray-500 text-center pt-2">
                                        +{getRelevantHistory(prof.history).length - DISPLAYED_MATCH_COUNT} matchs supplémentaires analysés (non affichés)
                                    </div>
                                )}
                                {prof.historyFailed && (
                                    <div className="text-[10px] text-amber-400 text-center pt-2">
                                        Données partielles: Riot a limité certaines requêtes.
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

export default Scouting;
