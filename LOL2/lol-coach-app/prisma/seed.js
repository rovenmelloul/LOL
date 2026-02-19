import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
    console.log('Restoring KCDQ Team...');

    // 1. Check if Team exists
    let team = await prisma.team.findUnique({
        where: { name: 'KC DQ' }
    });

    if (!team) {
        console.log('Creating KC DQ team...');
        team = await prisma.team.create({
            data: {
                name: 'KC DQ',
                opggUrl: 'https://op.gg/fr/lol/multisearch/euw?summoners=ONE+STEP+CLOSER%23break%2C%2CFAINT%23emo%2C%2CT1+Swizz%23T1ALL%2C%2CYougo%23Lea%2C%2CSolitaire+1895%23Imany%2C%2CFlemmeEnVrai%23EUW%2C%2CLyn+Ma%23euw',
                notes: 'Restored automatically.'
            }
        });
    } else {
        console.log('Team KC DQ already exists.');
    }

    // 2. Ensure Players exist
    const players = [
        { name: 'ONE STEP CLOSER#break', role: 'TOP' },
        { name: 'T1 Swizz#T1ALL', role: 'JGL' },
        { name: 'Yougo#Lea', role: 'MID' },
        { name: 'Solitaire 1895#Imany', role: 'ADC' },
        { name: 'FlemmeEnVrai#EUW', role: 'SUP' },
        { name: 'Lyn Ma#euw', role: 'sup' }
    ];

    for (const p of players) {
        const existing = await prisma.player.findFirst({
            where: {
                summonerName: p.name,
                teamId: team.id
            }
        });

        if (!existing) {
            await prisma.player.create({
                data: {
                    summonerName: p.name,
                    role: p.role,
                    teamId: team.id
                }
            });
            console.log(`Added ${p.name}`);
        } else {
            console.log(`${p.name} exists.`);
        }
    }

    console.log('Restoration complete!');
}

main()
    .catch(e => {
        console.error(e);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
