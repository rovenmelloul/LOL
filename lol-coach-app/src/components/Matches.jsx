import { useState, useEffect } from 'react';
import { apiUrl } from '../lib/api';

const ROLES = ['TOP', 'JUNGLE', 'MID', 'ADC', 'SUPP'];
const TEAM_ROLE_BY_DRAFT_ROLE = {
    TOP: 'TOP',
    JUNGLE: 'JGL',
    MID: 'MID',
    ADC: 'ADC',
    SUPP: 'SUP'
};

function Matches() {
    const [matches, setMatches] = useState([]);
    const [teams, setTeams] = useState([]);
    const [champions, setChampions] = useState([]);
    const [version, setVersion] = useState('');

    const [form, setForm] = useState({
        date: new Date().toISOString().slice(0, 16),
        opponentTeamId: '',
        result: 'WIN',
        notes: '',
        vodLink: ''
    });

    // Draft State
    const [picks, setPicks] = useState({
        OURS: ROLES.map(r => ({ role: r, champion: '' })),
        THEIRS: ROLES.map(r => ({ role: r, champion: '' }))
    });

    const [bans, setBans] = useState({
        OURS: Array(5).fill({ champion: '' }),
        THEIRS: Array(5).fill({ champion: '' })
    });

    // Selection Modal State
    const [modalOpen, setModalOpen] = useState(false);
    const [selectingFor, setSelectingFor] = useState(null); // { type: 'pick'|'ban', side: 'OURS'|'THEIRS', index: 0 }
    const [search, setSearch] = useState('');
    const [prediction, setPrediction] = useState(null);
    const [predictLoading, setPredictLoading] = useState(false);
    const [draftTeamId, setDraftTeamId] = useState('');
    const [draftMode, setDraftMode] = useState('standard');
    const [draftPlan, setDraftPlan] = useState([]);

    useEffect(() => {
        fetchMatches();
        fetch(apiUrl('/api/teams')).then(res => res.json()).then(setTeams);

        // Fetch Champions & Version
        fetch('https://ddragon.leagueoflegends.com/api/versions.json')
            .then(res => res.json())
            .then(v => {
                setVersion(v[0]);
                return fetch(`https://ddragon.leagueoflegends.com/cdn/${v[0]}/data/en_US/champion.json`);
            })
            .then(res => res.json())
            .then(data => {
                setChampions(Object.values(data.data).sort((a, b) => a.name.localeCompare(b.name)));
            });
    }, []);

    const fetchMatches = () => {
        fetch(apiUrl('/api/matches'))
            .then(res => res.json())
            .then(setMatches)
            .catch(console.error);
    };

    useEffect(() => {
        const ourPicks = picks.OURS.map(p => p.champion).filter(Boolean);
        const theirPicks = picks.THEIRS.map(p => p.champion).filter(Boolean);

        if (ourPicks.length === 0 && theirPicks.length === 0) {
            setPrediction(null);
            return;
        }

        const timeoutId = setTimeout(async () => {
            try {
                setPredictLoading(true);
                const res = await fetch(apiUrl('/api/predict/win-chance'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ourPicks, theirPicks })
                });
                if (!res.ok) return;
                const data = await res.json();
                setPrediction(data);
            } catch (e) {
                console.error('Prediction error:', e);
            } finally {
                setPredictLoading(false);
            }
        }, 300);

        return () => clearTimeout(timeoutId);
    }, [picks]);

    const handleChampionSelect = (champName) => {
        if (!selectingFor) return;
        const { type, side, index } = selectingFor;

        if (type === 'pick') {
            const newPicks = { ...picks };
            newPicks[side][index].champion = champName;
            setPicks(newPicks);
        } else {
            const newBans = { ...bans };
            newBans[side][index] = { champion: champName };
            setBans(newBans);
        }
        setModalOpen(false);
        setSearch('');
    };

    const openModal = (type, side, index) => {
        setSelectingFor({ type, side, index });
        setModalOpen(true);
    };

    const handleSubmit = async (e) => {
        e.preventDefault();

        const formattedPicks = [
            ...picks.OURS.map(p => ({ ...p, side: 'OURS' })),
            ...picks.THEIRS.map(p => ({ ...p, side: 'THEIRS' }))
        ].filter(p => p.champion);

        const formattedBans = [
            ...bans.OURS.map((b, i) => ({ ...b, side: 'OURS', turn: i + 1 })),
            ...bans.THEIRS.map((b, i) => ({ ...b, side: 'THEIRS', turn: i + 1 }))
        ].filter(b => b.champion);

        await fetch(apiUrl('/api/matches'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ...form,
                picks: formattedPicks,
                bans: formattedBans
            })
        });

        fetchMatches();
        // Reset draft (simplified)
        setPicks({
            OURS: ROLES.map(r => ({ role: r, champion: '' })),
            THEIRS: ROLES.map(r => ({ role: r, champion: '' }))
        });
        setBans({
            OURS: Array(5).fill({ champion: '' }),
            THEIRS: Array(5).fill({ champion: '' })
        });
    };

    const handleDelete = async (id) => {
        if (!confirm('Delete this match?')) return;
        await fetch(apiUrl(`/api/matches/${id}`), { method: 'DELETE' });
        fetchMatches();
    };

    const parseChampionPool = (poolText) => (
        (poolText || '')
            .split(/[,\n;/]+/)
            .map(v => v.trim())
            .filter(Boolean)
    );

    const normalizeChampionName = (rawName) => {
        const val = String(rawName || '').trim();
        if (!val) return '';
        const lower = val.toLowerCase();
        const found = champions.find(c => c.name.toLowerCase() === lower || c.id.toLowerCase() === lower);
        return found?.name || val;
    };

    const computePickStats = (championName, draftRole) => {
        let roleGames = 0;
        let roleWins = 0;
        let offRoleGames = 0;
        let offRoleWins = 0;

        matches.forEach(m => {
            m.picks
                .filter(p => p.side === 'OURS' && p.champion === championName)
                .forEach(p => {
                    if (p.role === draftRole) {
                        roleGames += 1;
                        if (m.result === 'WIN') roleWins += 1;
                    } else {
                        offRoleGames += 1;
                        if (m.result === 'WIN') offRoleWins += 1;
                    }
                });
        });

        const weightedGames = roleGames + (offRoleGames * 0.35);
        const weightedWins = roleWins + (offRoleWins * 0.25);
        const wr = weightedGames > 0 ? (weightedWins / weightedGames) * 100 : 0;
        return {
            roleGames,
            offRoleGames,
            weightedGames,
            wr
        };
    };

    const scoreCandidate = (stats, preferenceIndex, mode) => {
        const prefScore = Math.max(0, 14 - (preferenceIndex * 2.2));
        const sampleRole = Math.min(32, stats.roleGames * 5);
        const sampleAny = Math.min(10, stats.offRoleGames * 1.4);

        if (mode === 'safe') {
            return (stats.wr * 0.9) + sampleRole + sampleAny + (prefScore * 1.2) - (stats.roleGames === 0 ? 20 : 0);
        }
        if (mode === 'aggressive') {
            return (stats.wr * 1.25) + (sampleRole * 0.7) + sampleAny + (prefScore * 0.9) + (stats.roleGames >= 2 ? 10 : 0);
        }
        return (stats.wr * 1.0) + (sampleRole * 0.9) + sampleAny + prefScore - (stats.roleGames === 0 ? 8 : 0);
    };

    const buildDraftPlan = () => {
        if (!draftTeamId) {
            alert('Choisis ton équipe pour construire le draft.');
            return;
        }

        const team = teams.find(t => String(t.id) === String(draftTeamId));
        if (!team) {
            alert('Équipe introuvable.');
            return;
        }

        const usedChamps = new Set();
        const rolePlans = [];

        ROLES.forEach((draftRole) => {
            const teamRole = TEAM_ROLE_BY_DRAFT_ROLE[draftRole];
            const player = (team.players || []).find(p => p.role === teamRole);
            if (!player) {
                rolePlans.push({
                    role: draftRole,
                    teamRole,
                    playerName: 'No player',
                    champion: '',
                    alternatives: [],
                    note: 'Aucun joueur assigné sur ce rôle.'
                });
                return;
            }

            const pool = parseChampionPool(player.championPool).map(normalizeChampionName);
            if (pool.length === 0) {
                rolePlans.push({
                    role: draftRole,
                    teamRole,
                    playerName: player.summonerName,
                    champion: '',
                    alternatives: [],
                    note: 'Pool vide. Ajoute des champions dans Teams.'
                });
                return;
            }

            const rankedCandidates = pool
                .map((champ, idx) => {
                    const stats = computePickStats(champ, draftRole);
                    const score = scoreCandidate(stats, idx, draftMode);
                    return {
                        champion: champ,
                        score,
                        wr: stats.wr,
                        roleGames: stats.roleGames,
                        offRoleGames: stats.offRoleGames
                    };
                })
                .sort((a, b) => b.score - a.score);

            const picked = rankedCandidates.find(c => !usedChamps.has(c.champion)) || rankedCandidates[0];
            if (picked?.champion) usedChamps.add(picked.champion);

            rolePlans.push({
                role: draftRole,
                teamRole,
                playerName: player.summonerName,
                champion: picked?.champion || '',
                alternatives: rankedCandidates.slice(1, 3),
                wr: picked?.wr || 0,
                roleGames: picked?.roleGames || 0,
                offRoleGames: picked?.offRoleGames || 0,
                note: picked?.roleGames > 0
                    ? 'Confort + données scrim sur le rôle.'
                    : 'Faible historique sur ce rôle, basé surtout sur pool.'
            });
        });

        setDraftPlan(rolePlans);
        setPicks(prev => ({
            ...prev,
            OURS: prev.OURS.map((slot, i) => ({
                ...slot,
                champion: rolePlans[i]?.champion || ''
            }))
        }));
    };

    const getChampImg = (name) => {
        if (!name) return 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/v1/profile-icons/29.jpg'; // placeholder
        // Handle special cases specifically for DDragon filenames if needed, e.g. Wukong -> MonkeyKing
        // Ideally we use the 'id' field from champion data, but name works for 99%
        let id = name;
        const champData = champions.find(c => c.name === name);
        if (champData) id = champData.id;

        return `https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${id}.png`;
    };

    return (
        <div className="p-4">
            <h2 className="text-2xl font-bold mb-4">Matches & Draft</h2>

            <div className="mb-6 bg-gray-900 p-4 rounded-xl border border-gray-700">
                <div className="flex flex-wrap gap-3 items-end">
                    <div className="min-w-[220px]">
                        <label className="text-xs text-gray-400 block mb-1">Our Team</label>
                        <select
                            className="w-full p-2 bg-gray-800 rounded border border-gray-600"
                            value={draftTeamId}
                            onChange={e => setDraftTeamId(e.target.value)}
                        >
                            <option value="">Select team</option>
                            {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                    </div>
                    <div className="min-w-[180px]">
                        <label className="text-xs text-gray-400 block mb-1">Draft Mode</label>
                        <select
                            className="w-full p-2 bg-gray-800 rounded border border-gray-600"
                            value={draftMode}
                            onChange={e => setDraftMode(e.target.value)}
                        >
                            <option value="safe">Safe</option>
                            <option value="standard">Standard</option>
                            <option value="aggressive">Aggressive</option>
                        </select>
                    </div>
                    <button
                        type="button"
                        onClick={buildDraftPlan}
                        className="bg-indigo-600 hover:bg-indigo-500 px-4 py-2 rounded font-bold"
                    >
                        Build Draft Plan
                    </button>
                </div>

                {draftPlan.length > 0 && (
                    <div className="mt-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-2">
                        {draftPlan.map(plan => (
                            <div key={plan.role} className="bg-gray-800 border border-gray-700 rounded p-2">
                                <div className="text-xs text-gray-400">{plan.role} • {plan.playerName}</div>
                                <div className="font-bold text-blue-300 mt-1">{plan.champion || 'No pick'}</div>
                                <div className="text-[11px] text-gray-400 mt-1">
                                    {plan.champion ? `${plan.wr.toFixed(1)}% WR • ${plan.roleGames} role games` : plan.note}
                                </div>
                                {plan.alternatives?.length > 0 && (
                                    <div className="text-[11px] text-gray-500 mt-1">
                                        Alt: {plan.alternatives.map(a => a.champion).join(', ')}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* --- DRAFT FORM --- */}
            <form onSubmit={handleSubmit} className="mb-8 bg-gray-900 p-6 rounded-xl shadow-2xl border border-gray-700">
                <div className="grid grid-cols-3 gap-4 mb-6">
                    <input type="datetime-local" className="p-2 bg-gray-800 rounded border border-gray-600" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} />
                    <select className="p-2 bg-gray-800 rounded border border-gray-600" value={form.opponentTeamId} onChange={e => setForm({ ...form, opponentTeamId: e.target.value })} required>
                        <option value="">Select Opponent</option>
                        {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                    <select className="p-2 bg-gray-800 rounded border border-gray-600" value={form.result} onChange={e => setForm({ ...form, result: e.target.value })}>
                        <option value="WIN">WIN</option>
                        <option value="LOSS">LOSS</option>
                    </select>
                </div>

                {/* VISUAL DRAFT UI */}
                <div className="flex justify-between items-start gap-8">

                    {/* BLUE SIDE (OURS) */}
                    <div className="flex-1">
                        <h3 className="text-blue-400 font-bold mb-2 text-center">OUR TEAM</h3>
                        <div className="space-y-2">
                            {picks.OURS.map((p, i) => (
                                <div key={i} className="flex items-center gap-2 bg-blue-900/20 p-2 rounded border border-blue-900/50 cursor-pointer hover:bg-blue-900/40" onClick={() => openModal('pick', 'OURS', i)}>
                                    <div className="w-12 h-12 bg-black rounded overflow-hidden border border-gray-600">
                                        {p.champion && <img src={getChampImg(p.champion)} alt={p.champion} className="w-full h-full object-cover" />}
                                    </div>
                                    <div className="flex-1 text-left">
                                        <div className="text-xs text-blue-300 font-bold">{p.role}</div>
                                        <div className="font-bold">{p.champion || 'Select...'}</div>
                                    </div>
                                </div>
                            ))}
                        </div>
                        <div className="mt-4 flex gap-1 justify-center">
                            {bans.OURS.map((b, i) => (
                                <div key={i} className="w-10 h-10 bg-gray-800 border border-red-900/30 rounded overflow-hidden cursor-pointer" onClick={() => openModal('ban', 'OURS', i)}>
                                    {b.champion && <img src={getChampImg(b.champion)} className="w-full h-full grayscale opacity-70" />}
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* VS DIVIDER */}
                    <div className="flex flex-col items-center justify-center pt-20">
                        <span className="text-2xl font-bold text-gray-500">VS</span>
                    </div>

                    {/* RED SIDE (THEIRS) */}
                    <div className="flex-1">
                        <h3 className="text-red-400 font-bold mb-2 text-center">OPPONENT</h3>
                        <div className="space-y-2">
                            {picks.THEIRS.map((p, i) => (
                                <div key={i} className="flex items-center gap-2 bg-red-900/20 p-2 rounded border border-red-900/50 cursor-pointer hover:bg-red-900/40 flex-row-reverse" onClick={() => openModal('pick', 'THEIRS', i)}>
                                    <div className="w-12 h-12 bg-black rounded overflow-hidden border border-gray-600">
                                        {p.champion && <img src={getChampImg(p.champion)} alt={p.champion} className="w-full h-full object-cover" />}
                                    </div>
                                    <div className="flex-1 text-right">
                                        <div className="text-xs text-red-300 font-bold">{p.role}</div>
                                        <div className="font-bold">{p.champion || 'Select...'}</div>
                                    </div>
                                </div>
                            ))}
                        </div>
                        <div className="mt-4 flex gap-1 justify-center">
                            {bans.THEIRS.map((b, i) => (
                                <div key={i} className="w-10 h-10 bg-gray-800 border border-red-900/30 rounded overflow-hidden cursor-pointer" onClick={() => openModal('ban', 'THEIRS', i)}>
                                    {b.champion && <img src={getChampImg(b.champion)} className="w-full h-full grayscale opacity-70" />}
                                </div>
                            ))}
                        </div>
                    </div>
                </div>

                <div className="mt-8">
                    {(prediction || predictLoading) && (
                        <div className="mb-4 p-3 rounded border border-blue-800 bg-blue-900/20">
                            <div className="flex items-center justify-between">
                                <span className="text-sm text-blue-200 font-bold">Predicted Win Chance</span>
                                <span className={`text-xs px-2 py-0.5 rounded border ${
                                    prediction?.confidence === 'high'
                                        ? 'text-green-300 border-green-700 bg-green-900/20'
                                        : prediction?.confidence === 'medium'
                                            ? 'text-yellow-300 border-yellow-700 bg-yellow-900/20'
                                            : 'text-gray-300 border-gray-700 bg-gray-900/20'
                                }`}>
                                    {prediction?.confidence || 'calculating'}
                                </span>
                            </div>
                            <div className="mt-2 text-2xl font-bold text-white">
                                {predictLoading ? '...' : prediction ? `${prediction.winChance}%` : '--'}
                            </div>
                            {prediction && (
                                <div className="text-xs text-gray-400 mt-1">
                                    Baseline: {prediction.baselineWinrate}% • Evidence games: {prediction.evidenceGames} • Dataset: {prediction.sampleSize}
                                </div>
                            )}
                        </div>
                    )}
                    <button type="submit" className="w-full bg-green-600 py-3 rounded text-lg font-bold hover:bg-green-500 shadow-lg">SAVE MATCH RECORD</button>
                </div>
            </form>

            <div className="space-y-4">
                {matches.map(m => (
                    <div key={m.id} className="relative group bg-gray-800 p-4 rounded border border-gray-700">
                        <button
                            onClick={() => handleDelete(m.id)}
                            className="absolute top-2 right-2 text-gray-500 hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity"
                        >
                            DELETE
                        </button>
                        <div className="flex justify-between items-center mb-2">
                            <span className="font-bold text-lg">vs {m.opponentTeam?.name || 'Unknown'}</span>
                            <span className={`px-2 py-1 rounded text-xs font-bold ${m.result === 'WIN' ? 'bg-green-900 text-green-200' : 'bg-red-900 text-red-200'}`}>{m.result}</span>
                        </div>
                        <div className="flex gap-4">
                            <div className="flex gap-1">
                                {m.picks.filter(p => p.side === 'OURS').map(p => (
                                    <img key={p.id} src={getChampImg(p.champion)} title={p.champion} className="w-8 h-8 rounded border border-blue-500" />
                                ))}
                            </div>
                            <div className="text-gray-500">vs</div>
                            <div className="flex gap-1">
                                {m.picks.filter(p => p.side === 'THEIRS').map(p => (
                                    <img key={p.id} src={getChampImg(p.champion)} title={p.champion} className="w-8 h-8 rounded border border-red-500" />
                                ))}
                            </div>
                        </div>
                        {m.bans.length > 0 && (
                            <div className="mt-2 flex gap-2 text-xs text-gray-400">
                                <span>Bans:</span>
                                {m.bans.map(b => b.champion).join(', ')}
                            </div>
                        )}
                    </div>
                ))}
            </div>

            {/* MODAL */}
            {modalOpen && (
                <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50">
                    <div className="bg-gray-800 p-6 rounded-xl w-full max-w-4xl h-[80vh] flex flex-col">
                        <div className="flex justify-between items-center mb-4">
                            <h3 className="text-xl font-bold">Select Champion</h3>
                            <button onClick={() => setModalOpen(false)} className="text-gray-400 hover:text-white">Close</button>
                        </div>
                        <input
                            autoFocus
                            type="text"
                            placeholder="Search champion..."
                            className="w-full p-3 bg-gray-700 rounded mb-4 text-lg"
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                        />
                        <div className="grid grid-cols-6 sm:grid-cols-8 md:grid-cols-10 gap-2 overflow-y-auto flex-1 pr-2">
                            {champions
                                .filter(c => c.name.toLowerCase().includes(search.toLowerCase()))
                                .map(c => (
                                    <div key={c.id} className="cursor-pointer group relative" onClick={() => handleChampionSelect(c.name)}>
                                        <img src={`https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${c.id}.png`} className="w-full rounded border border-gray-600 group-hover:border-blue-400" />
                                        <div className="text-xs text-center mt-1 truncate">{c.name}</div>
                                    </div>
                                ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

export default Matches;
