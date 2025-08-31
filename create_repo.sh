# 2) snapshot the current working state
git add -A
git commit -m "chore: checkpoint working Meili + LLM exact baseline (guard chat behind VITE_CHAT_ENABLED)"
git tag -a baseline-$(date +%Y%m%d) -m "Baseline before tomorrow's changes"

# 3) push (create origin if needed)
if git remote get-url origin >/dev/null 2>&1; then
  git push origin HEAD:main --tags
else
  # replace with your repo if different
  git remote add origin https://github.com/dullbrowny/parts-search.git
  git push -u origin main --tags
fi
