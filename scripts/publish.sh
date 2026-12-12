#!/bin/sh
# Build, sign and verify the index, then publish dist/ to the gh-pages branch, which GitHub Pages
# serves at https://roxx-dev.github.io/Hondana-Sources/ (the address apps read the index from).
#
# Signing happens here, on the machine that holds the key (~/.config/hondana/index-signing.key);
# the key never goes to GitHub. Run from a clean, pushed main so every published index matches a
# commit: `npm run publish-index`. The replay tests must pass first.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

# The CLI that signs and checks the index: $HONDANA, else `hondana` on PATH.
hondana=${HONDANA:-hondana}
if ! command -v "$hondana" >/dev/null 2>&1; then
  echo "publish: no hondana CLI (put it on PATH or set HONDANA)" >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "publish: commit or stash your changes first; the published index must match a commit" >&2
  exit 1
fi
git fetch -q origin
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "publish: HEAD is not origin/main; push main (or check it out) first" >&2
  exit 1
fi

npm run -s typecheck
npm run -s build

# Replay every fixture against the new build, so a script change that breaks a source is never
# published. After an intended change, refresh the expected output first: npm test -- --update.
fixtures=${FIXTURES_DIR:-fixtures}
if [ ! -d "$fixtures" ]; then
  echo "publish: no fixtures at $fixtures; clone the fixtures repository there (see README, Testing)" >&2
  exit 1
fi
HONDANA="$hondana" FIXTURES_DIR="$fixtures" node scripts/fixtures.mjs test --no-build

"$hondana" index sign dist
"$hondana" index verify dist

commit=$(git rev-parse --short HEAD)
generated=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("dist/index.json","utf8")).generated)')

# Fill a temporary worktree of gh-pages (created empty on first use) with exactly dist/.
pages=$(mktemp -d)
trap 'cd "$root"; git worktree remove --force "$pages" >/dev/null 2>&1 || true; rm -rf "$pages"; git branch -D gh-pages-new >/dev/null 2>&1 || true' EXIT
if git ls-remote --exit-code --heads origin gh-pages >/dev/null 2>&1; then
  git fetch -q origin gh-pages
  git worktree add -q --detach "$pages" origin/gh-pages
else
  git worktree add -q --detach "$pages"
  (cd "$pages" && git checkout -q --orphan gh-pages-new && git rm -rq --cached .) >/dev/null
fi
find "$pages" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
cp -R dist/. "$pages/"
touch "$pages/.nojekyll"   # serve files as they are, no Jekyll processing

cd "$pages"
git add -A
if git diff --cached --quiet; then
  echo "publish: nothing changed since the last publish"
  exit 0
fi
git commit -q -m "Publish index $generated from main $commit"
git push -q origin HEAD:refs/heads/gh-pages
echo "published index $generated (main $commit) -> https://roxx-dev.github.io/Hondana-Sources/"
