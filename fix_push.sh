#!/bin/bash
set -e

echo "🔧 Nettoyage du repo git..."
cd /Users/rovenmelloul/Documents/LOL

# 1. Tuer les process git en cours
pkill -f "git filter-branch" 2>/dev/null || true
pkill -f "pip3 install" 2>/dev/null || true

# 2. Supprimer les locks git si présents
rm -f .git/index.lock .git/refs/heads/*.lock 2>/dev/null || true

# 3. Ajouter dev.db au .gitignore
echo "*.db" >> .gitignore
echo "LOL2/lol-coach-app/prisma/dev.db" >> .gitignore

# 4. Retirer dev.db du tracking git (si pas encore fait)
git rm --cached LOL2/lol-coach-app/prisma/dev.db 2>/dev/null || true

# 5. Installer git-filter-repo (pour nettoyer l'historique)
pip3 install git-filter-repo --quiet 2>/dev/null || pip install git-filter-repo --quiet 2>/dev/null || true

# 6. Nettoyer l'historique git pour supprimer dev.db de tous les commits
if command -v git-filter-repo &> /dev/null; then
    echo "✅ Nettoyage de l'historique avec git-filter-repo..."
    git filter-repo --path LOL2/lol-coach-app/prisma/dev.db --invert-paths --force
else
    echo "⚠️  git-filter-repo non disponible, utilisation de filter-branch..."
    git filter-branch --force --index-filter \
        'git rm --cached --ignore-unmatch LOL2/lol-coach-app/prisma/dev.db' \
        --prune-empty --tag-name-filter cat -- --all
fi

# 7. Nettoyer les refs
git for-each-ref --format="%(refname)" refs/original/ | xargs -I {} git update-ref -d {} 2>/dev/null || true
git reflog expire --expire=now --all
git gc --prune=now --aggressive

# 8. Commit et push
echo "📦 Ajout des fichiers..."
git add .
git commit -m "fix: remove large dev.db file, add to .gitignore" 2>/dev/null || echo "Rien à committer"

echo "🚀 Push en cours..."
git push --force origin main

echo "✅ Push réussi !"
