#!/usr/bin/env bash
# A backup of the database and the uploaded files of compose.yml. Run it daily
# from cron, from the repository root, and copy the folder to another place:
#
#   deploy/backup.sh /var/backups/terrastra
#
# Backups older than 30 days are deleted. Restoring: docs/RUNBOOK.md
set -euo pipefail

to=${1:?usage: deploy/backup.sh <folder>}
name=terrastra-$(date -u +%Y%m%dT%H%M%SZ)
umask 077
mkdir -p "$to"

# Written under another name first: an unfinished file is never taken for a backup.
docker compose exec -T db pg_dump -U terrastra -Fc terrastra > "$to/$name.dump.part"
docker compose exec -T db pg_restore --list < "$to/$name.dump.part" > /dev/null
mv "$to/$name.dump.part" "$to/$name.dump"

# With an S3 bucket the uploads are there, and this archive is almost empty.
docker compose exec -T api tar -C /app/apps/api/.data -czf - . > "$to/$name.files.tar.gz.part"
mv "$to/$name.files.tar.gz.part" "$to/$name.files.tar.gz"

find "$to" -maxdepth 1 -type f -name 'terrastra-*' -mtime +30 -delete
echo "$to/$name.dump"
