import { useState, useEffect } from 'react';
import { apiUrl } from '../lib/api';

function Stats() {
    const [stats, setStats] = useState([]);

    useEffect(() => {
        fetch(apiUrl('/api/stats/champions'))
            .then(res => res.json())
            .then(data => setStats(data))
            .catch(err => console.error(err));
    }, []);

    return (
        <div className="p-4">
            <h2 className="text-2xl font-bold mb-4">Champion Stats</h2>

            <div className="overflow-x-auto bg-gray-800 rounded-lg">
                <table className="w-full text-left">
                    <thead className="bg-gray-700 text-gray-300">
                        <tr>
                            <th className="p-3">Champion</th>
                            <th className="p-3">Games</th>
                            <th className="p-3">Wins</th>
                            <th className="p-3">Losses</th>
                            <th className="p-3">Win Rate</th>
                        </tr>
                    </thead>
                    <tbody>
                        {stats.map(s => (
                            <tr key={s.name} className="border-b border-gray-700 hover:bg-gray-750">
                                <td className="p-3">{s.name}</td>
                                <td className="p-3">{s.games}</td>
                                <td className="p-3 text-green-400">{s.wins}</td>
                                <td className="p-3 text-red-400">{s.losses}</td>
                                <td className="p-3 font-bold">
                                    <span className={s.winrate >= 50 ? 'text-green-500' : 'text-red-500'}>
                                        {s.winrate.toFixed(1)}%
                                    </span>
                                </td>
                            </tr>
                        ))}
                        {stats.length === 0 && (
                            <tr>
                                <td colSpan="5" className="p-4 text-center text-gray-500">No stats recorded yet.</td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

export default Stats;
