#!/bin/sh
# Aggiorna il backend sul Raspberry.
# Lo chiama cron ogni 5 minuti: scarica l'immagine nuova e riavvia se cambia.
set -e
cd "$(dirname "$0")"

prima=$(docker inspect --format '{{.Image}}' spesa-app 2>/dev/null || echo "")
docker compose pull -q app
dopo=$(docker image inspect --format '{{.Id}}' ghcr.io/giuseppepastena23/dispensabile:latest)

if [ "$prima" != "$dopo" ]; then
  echo "Immagine nuova: riavvio."
  docker compose up -d
else
  echo "Nessuna immagine nuova."
fi
