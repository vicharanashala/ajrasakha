#!/bin/bash
DIR="${GDB_DIR:-/opt/gdb-cleaning}"
. "$DIR/settings.sh"

hour=$(TZ=IST-5:30 date +%H)
hour=${NOW_HOUR:-$hour}
if [ "$1" != "now" ] && [ "$((10#$hour))" -ge 6 ]; then exit 0; fi

exec 9>"$DIR/lock"
flock -n 9 || exit 0

job() { docker run --rm --network host --env-file "$DIR/.env" "$IMAGE" python gdb_cleaning_db.py "$@" 2>&1; }

alert() {
  echo "ALERT: $1"
  [ -z "$ALERT_WEBHOOK" ] && return
  curl -s -m 20 -o /dev/null -H "Content-Type: application/json" -d "{\"text\": \"GDB Cleaning: $1\"}" "$ALERT_WEBHOOK"
}

broken() { [ -f "$DIR/broken" ] || { touch "$DIR/broken"; alert "$1"; }; exit 1; }

echo "== $(TZ=IST-5:30 date '+%d %b %H:%M') =="
job seed --state "$STATE" --limit "$BATCH" || broken "could not read new answers. Check the Mongo URL and the server log."

out=$(job run --state "$STATE" --limit "$BATCH" --workers 3); code=$?
echo "$out"
case "$out" in
  *"No pending"*) exit 0 ;;
  *STOPPED*) broken "MiniMax is not working (key, quota or connection). No flags are being added." ;;
esac
[ "$code" -ne 0 ] && broken "the run failed. Check the server log."

if [ -f "$DIR/broken" ]; then rm "$DIR/broken"; alert "working again."; fi
exit 0
