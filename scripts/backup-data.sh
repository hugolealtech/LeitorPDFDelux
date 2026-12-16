#!/usr/bin/env sh
set -eu
stamp=$(date -u +%Y%m%dT%H%M%SZ)
tar -C data -czf "data-backup-$stamp.tar.gz" .
echo "Backup criado: data-backup-$stamp.tar.gz"
