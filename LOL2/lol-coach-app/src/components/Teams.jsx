import { useState, useEffect } from 'react';
import { apiUrl } from '../lib/api';

function Teams({ onScout }) {
    const [teams, setTeams] = useState([]);
    const [form, setForm] = useState({ name: '', opggUrl: '', notes: '' });
    const [playerForms, setPlayerForms] = useState({});
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    useEffect(() => {
        fetchTeams();
    }, []);

    const fetchTeams = () => {
        setError(null);
        fetch(apiUrl('/api/teams'))
            .then(res => {
                if (!res.ok) throw new Error("Server Error");
                return res.json();
            })
            .then(data => setTeams(data))
            .catch(err => {
                console.error(err);
                setError("Cannot connect to Server (Is it running?)");
            });
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setLoading(true);
        await fetch(apiUrl('/api/teams'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
        });
        setForm({ name: '', opggUrl: '', notes: '' });
        setLoading(false);
        fetchTeams();
    };

    const handleDelete = async (id) => {
        if (!confirm('Delete this team?')) return;
        await fetch(apiUrl(`/api/teams/${id}`), { method: 'DELETE' });
        fetchTeams();
    };

    const handleAddPlayer = async (teamId) => {
        const pf = playerForms[teamId] || { name: '', role: 'TOP', championPool: '' };
        if (!pf.name) return;

        await fetch(apiUrl('/api/players'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                summonerName: pf.name, // Expected to be "Name#Tag" roughly
                role: pf.role,
                championPool: pf.championPool || '',
                teamId: teamId
            })
        });

        setPlayerForms({ ...playerForms, [teamId]: { name: '', role: 'TOP', championPool: '' } });
        fetchTeams();
    };

    const handleDeletePlayer = async (playerId) => {
        if (!confirm('Delete this player?')) return;
        await fetch(apiUrl(`/api/players/${playerId}`), { method: 'DELETE' });
        fetchTeams();
    };

    const scoutPlayer = (fullName) => {
        // Simple parser: Split by last '#' if present, or assume EUW? 
        // User convention: "Lyn Ma#EUW" or just "Lyn Ma"
        let name = fullName;
        let tag = 'EUW'; // Default

        if (fullName.includes('#')) {
            const parts = fullName.split('#');
            tag = parts.pop();
            name = parts.join('#');
        }

        onScout(name, tag);
    };

    const scoutTeam = (team) => {
        if (!team.players || team.players.length === 0) return alert('No players in this team!');
        const names = team.players.map(p => p.summonerName);
        // Pass array of strings to onScout. 
        // We need to update onScout in App.jsx to handle this, OR we pass a special obj.
        // Let's pass { names: [...] } to onScout logic.
        onScout(null, null, names);
    };

    return (
        <div className="p-4 max-w-4xl mx-auto">
            <h2 className="text-2xl font-bold mb-6">Teams Management</h2>

            {error && (
                <div className="bg-red-900/50 border border-red-500 text-red-200 p-4 rounded mb-6 flex justify-between items-center">
                    <span>⚠️ {error}</span>
                    <button onClick={fetchTeams} className="bg-red-700 px-4 py-1 rounded hover:bg-red-600">Retry</button>
                </div>
            )}

            {/* ADD TEAM FORM */}
            <form onSubmit={handleSubmit} className="mb-8 bg-gray-800 p-6 rounded-lg shadow-lg border border-gray-700">
                <h3 className="text-lg font-bold mb-4 text-blue-300">Add New Team</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <input
                        type="text"
                        placeholder="Team Name (e.g. KC DQ)"
                        className="p-3 bg-gray-700 rounded border border-gray-600 focus:border-blue-500 outline-none"
                        value={form.name}
                        onChange={e => setForm({ ...form, name: e.target.value })}
                        required
                    />
                    <input
                        type="text"
                        placeholder="OP.GG URL (Optional)"
                        className="p-3 bg-gray-700 rounded border border-gray-600 focus:border-blue-500 outline-none"
                        value={form.opggUrl}
                        onChange={e => setForm({ ...form, opggUrl: e.target.value })}
                    />
                    <textarea
                        placeholder="Notes"
                        className="p-3 bg-gray-700 rounded border border-gray-600 focus:border-blue-500 outline-none md:col-span-2"
                        value={form.notes}
                        onChange={e => setForm({ ...form, notes: e.target.value })}
                    />
                </div>
                <button
                    type="submit"
                    className="mt-4 bg-blue-600 px-6 py-2 rounded hover:bg-blue-500 font-bold w-full md:w-auto"
                    disabled={loading}
                >
                    {loading ? 'Adding...' : 'Add Team'}
                </button>
            </form>

            {/* TEAMS LIST */}
            <div className="space-y-6">
                {teams.map(team => (
                    <div key={team.id} className="group relative bg-gray-800 p-6 rounded-xl border border-gray-700 shadow-md">
                        <button
                            onClick={() => handleDelete(team.id)}
                            className="absolute top-4 right-4 text-gray-500 hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity font-bold"
                        >
                            DELETE
                        </button>

                        <div className="mb-4 flex justify-between items-start">
                            <div>
                                <h3 className="text-2xl font-bold text-white mb-1">{team.name}</h3>
                                {team.opggUrl && <a href={team.opggUrl} target="_blank" className="text-blue-400 text-sm hover:underline">OP.GG Link</a>}
                                <p className="text-gray-400 mt-2 text-sm italic">{team.notes}</p>
                            </div>
                            <button
                                onClick={() => scoutTeam(team)}
                                className="bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2 rounded font-bold shadow-lg flex items-center gap-2"
                            >
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                                Scout Team
                            </button>
                        </div>

                        {/* PLAYERS LIST */}
                        <div className="bg-gray-900/50 p-4 rounded-lg">
                            <h4 className="text-sm font-bold text-gray-400 uppercase mb-3">Roster</h4>
                            <div className="space-y-2">
                                {team.players && team.players.map(player => (
                                    <div key={player.id} className="flex items-center justify-between bg-gray-800 p-2 rounded border border-gray-700">
                                        <div className="flex items-center gap-3 flex-1 min-w-0">
                                            <select
                                                className="bg-gray-700 text-xs font-bold text-gray-300 rounded border border-gray-600 p-1 outline-none"
                                                value={player.role}
                                                onChange={async (e) => {
                                                    const newRole = e.target.value;
                                                    // Optimistic update (UI)
                                                    const updatedTeams = teams.map(t => {
                                                        if (t.id !== team.id) return t;
                                                        return {
                                                            ...t,
                                                            players: t.players.map(p => p.id === player.id ? { ...p, role: newRole } : p)
                                                        };
                                                    });
                                                    setTeams(updatedTeams);

                                                    // API Update
                                                    await fetch(apiUrl(`/api/players/${player.id}`), {
                                                        method: 'PUT',
                                                        headers: { 'Content-Type': 'application/json' },
                                                        body: JSON.stringify({ role: newRole })
                                                    });
                                                }}
                                            >
                                                <option value="TOP">TOP</option>
                                                <option value="JGL">JGL</option>
                                                <option value="MID">MID</option>
                                                <option value="ADC">ADC</option>
                                                <option value="SUP">SUP</option>
                                            </select>
                                            <div className="min-w-0 flex-1">
                                                <span className="font-medium text-white block truncate">{player.summonerName}</span>
                                                <input
                                                    type="text"
                                                    className="mt-1 w-full bg-gray-700 text-[11px] text-gray-200 rounded border border-gray-600 p-1"
                                                    placeholder="Champion pool (ex: Kled, Fiora, Camille)"
                                                    defaultValue={player.championPool || ''}
                                                    onBlur={async (e) => {
                                                        const championPool = e.target.value.trim();
                                                        await fetch(apiUrl(`/api/players/${player.id}`), {
                                                            method: 'PUT',
                                                            headers: { 'Content-Type': 'application/json' },
                                                            body: JSON.stringify({ championPool })
                                                        });
                                                        setTeams(prev => prev.map(t => {
                                                            if (t.id !== team.id) return t;
                                                            return {
                                                                ...t,
                                                                players: t.players.map(p => p.id === player.id ? { ...p, championPool } : p)
                                                            };
                                                        }));
                                                    }}
                                                />
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <button
                                                onClick={() => scoutPlayer(player.summonerName)}
                                                className="bg-purple-900/50 text-purple-300 text-xs px-3 py-1 rounded border border-purple-800 hover:bg-purple-800 transition flex items-center gap-1"
                                            >
                                                <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                                                Scout
                                            </button>
                                            <button
                                                onClick={() => handleDeletePlayer(player.id)}
                                                className="bg-red-900/50 text-red-300 text-xs px-3 py-1 rounded border border-red-800 hover:bg-red-800 transition"
                                            >
                                                Delete
                                            </button>
                                        </div>
                                    </div>
                                ))}
                                {(!team.players || team.players.length === 0) && <div className="text-gray-500 text-sm">No players added.</div>}
                            </div>

                            {/* ADD PLAYER */}
                            <div className="mt-4 flex gap-2">
                                <select
                                    className="p-2 bg-gray-700 rounded text-sm"
                                    value={playerForms[team.id]?.role || 'TOP'}
                                    onChange={e => setPlayerForms({ ...playerForms, [team.id]: { ...playerForms[team.id], role: e.target.value } })}
                                >
                                    <option value="TOP">TOP</option>
                                    <option value="JGL">JGL</option>
                                    <option value="MID">MID</option>
                                    <option value="ADC">ADC</option>
                                    <option value="SUP">SUP</option>
                                </select>
                                <input
                                    type="text"
                                    placeholder="Name#Tag"
                                    className="p-2 bg-gray-700 rounded text-sm flex-grow"
                                    value={playerForms[team.id]?.name || ''}
                                    onChange={e => setPlayerForms({ ...playerForms, [team.id]: { ...playerForms[team.id], name: e.target.value } })}
                                    onKeyDown={e => { if (e.key === 'Enter') handleAddPlayer(team.id) }}
                                />
                                <input
                                    type="text"
                                    placeholder="Pool (Kled, Fiora...)"
                                    className="p-2 bg-gray-700 rounded text-sm flex-grow"
                                    value={playerForms[team.id]?.championPool || ''}
                                    onChange={e => setPlayerForms({ ...playerForms, [team.id]: { ...playerForms[team.id], championPool: e.target.value } })}
                                />
                                <button
                                    onClick={() => handleAddPlayer(team.id)}
                                    className="bg-green-700 hover:bg-green-600 px-3 py-1 rounded text-sm font-bold"
                                >
                                    +
                                </button>
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}

export default Teams;
