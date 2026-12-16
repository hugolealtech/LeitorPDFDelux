#!/usr/bin/env sh
set -eu
[ "$#" -eq 1 ] || { echo "Uso: $0 arquivo.tar.gz" >&2; exit 2; }
mkdir -p data
tar -C data -xzf "$1"
echo "Dados restaurados"
