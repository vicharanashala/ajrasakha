# GDB Cleaning nightly run

One container from the `answer_check` image. It stays on and works by itself every day from 12 AM to 6 AM IST: it adds new final Punjab answers to `gdb_cleaning`, checks them 20 at a time and saves the flags. It needs no port and no cron job.

## Env file (`gdb-cleaning.env`, no quotes)

```
MONGODB_URI=
MONGODB_DATABASE=agriai
GDB_CLEANING_COLLECTION=gdb_cleaning_test
MINIMAX_URL=https://api.minimax.io/v1/chat/completions
MINIMAX_API_KEY=
MINIMAX_MODEL=MiniMax-M3.1-Flash
```

## 1. Test once

Saves to `gdb_cleaning_test`, not the live collection.

```bash
docker pull vicharanashala/answer_check:latest
docker run --rm --env-file gdb-cleaning.env vicharanashala/answer_check:latest python nightly.py now
```

Share the output and wait for confirmation.

## 2. Go live

Change `GDB_CLEANING_COLLECTION` to `gdb_cleaning`, then:

```bash
docker run -d --init --name gdb-cleaning-nightly --restart unless-stopped --env-file gdb-cleaning.env vicharanashala/answer_check:latest python nightly.py
```

Logs: `docker logs gdb-cleaning-nightly`

Run only one of these containers at a time.

## Optional env

| Name | Default |
|---|---|
| `NIGHTLY_START_HOUR` / `NIGHTLY_END_HOUR` | `0` / `6` (IST) |
| `NIGHTLY_BATCH` | `20` |
| `NIGHTLY_WORKERS` | `3` |
| `NIGHTLY_STATE` | `Punjab` |
| `ALERT_WEBHOOK` | empty; a Google Chat or Slack webhook link to be told when the checks stop working |

Answers that could not be fully checked stay pending and are tried again.
