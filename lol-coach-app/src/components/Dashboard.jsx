import { useState, useEffect } from 'react';
import { apiUrl } from '../lib/api';

function Dashboard() {
    const [stats, setStats] = useState([]);

    useEffect(() => {
        fetch(apiUrl('/api/stats/champions'))
            .then(res => res.json())
            .then(data => setStats(data.slice(0, 5))) // Top 5
            .catch(err => console.error(err));
    }, []);

    return (
        <div className="p-4">
            <h2 className="text-2xl font-bold mb-4">Dashboard</h2>
            <div className="bg-gray-800 p-6 rounded-lg shadow-lg">
                <h3 className="text-xl mb-2">Welcome Coach!</h3>
                <p className="mb-4">Here is a quick look at your top performing champions:</p>

                {stats.length > 0 ? (
                    <ul>
                        {stats.map(s => (
                            <li key={s.name} className="flex justify-between py-2 border-b border-gray-700">
                                <span>{s.name}</span>
                                <span className="text-green-400 font-bold">{s.winrate.toFixed(1)}% WR ({s.games} games)</span>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p>No stats available yet. Go play some matches!</p>
                )}
            </div>
        </div>
    );
}

export default Dashboard;
