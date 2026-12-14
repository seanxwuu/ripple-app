#!/usr/bin/env bash
# Writes a consistent copy of the database to the data volume and keeps the
# newest 14. These live on the same disk as the database, so they protect
# against a bad update or accidental deletion, not against losing the disk.
# For that, also turn on scheduled disk snapshots in the cloud console.
set -euo pipefail
cd "$(dirname "$0")"
STAMP="$(date +%Y%m%d-%H%M%S)"
docker compose exec -T hub node -e "
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
if (!fs.existsSync('/data/hub.db')) { console.log('No database yet, nothing to back up.'); process.exit(0); }
fs.mkdirSync('/data/backups', { recursive: true });
new DatabaseSync('/data/hub.db').exec(\"VACUUM INTO '/data/backups/hub-${STAMP}.db'\");
const old = fs.readdirSync('/data/backups').filter((f) => f.endsWith('.db')).sort().slice(0, -14);
for (const f of old) fs.rmSync('/data/backups/' + f);
console.log('Backed up to /data/backups/hub-${STAMP}.db');
" 2>&1 | grep -v ExperimentalWarning | grep -v trace-warnings
