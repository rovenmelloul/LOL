import { useState } from 'react';
import Dashboard from './components/Dashboard';
import Teams from './components/Teams';
import Matches from './components/Matches';
import Stats from './components/Stats';
import Scouting from './components/Scouting';

function App() {
    const [activeTab, setActiveTab] = useState('dashboard');
    const [scoutData, setScoutData] = useState(null);

    const handleScout = (gameName, tagLine, names = null) => {
        if (names) {
            setScoutData({ names });
        } else {
            setScoutData({ gameName, tagLine });
        }
        setActiveTab('scouting');
    };

    const renderContent = () => {
        switch (activeTab) {
            case 'dashboard': return <Dashboard />;
            case 'teams': return <Teams onScout={handleScout} />;
            case 'matches': return <Matches />;
            case 'stats': return <Stats />;
            case 'scouting': return <Scouting initialData={scoutData} />;
            default: return <Dashboard />;
        }
    };

    return (
        <div className="container mx-auto p-4 min-h-screen">
            <header className="mb-8 text-center">
                <h1 className="text-4xl font-bold mb-2">LoL Coach App</h1>
                <p className="text-gray-400">Manage your team and scout opponents.</p>
            </header>

            <nav className="flex justify-center mb-8 gap-4 flex-wrap">
                {['Dashboard', 'Teams', 'Matches', 'Stats', 'Scouting'].map(tab => (
                    <button
                        key={tab}
                        className={`px-4 py-2 rounded-lg font-bold transition-colors ${activeTab === tab.toLowerCase()
                            ? 'bg-blue-600 text-white'
                            : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
                            }`}
                        onClick={() => setActiveTab(tab.toLowerCase())}
                    >
                        {tab}
                    </button>
                ))}
            </nav>

            <main>
                {renderContent()}
            </main>
        </div>
    );
}

export default App;
