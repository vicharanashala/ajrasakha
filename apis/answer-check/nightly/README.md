# GDB Cleaning nightly run

Runs on the DigitalOcean VM every day from 12 AM to 6 AM IST. Every 10 minutes it adds up to 20 new final Punjab answers to `gdb_cleaning`, checks 20 pending answers and saves the flags. It uses the existing `answer_check` image, so no new image is needed.

## Setup

1. Copy the files to the VM:

   ```bash
   mkdir -p /opt/gdb-cleaning
   cp gdb_daily.sh settings.sh /opt/gdb-cleaning/
   cp env.example /opt/gdb-cleaning/.env
   chmod 600 /opt/gdb-cleaning/.env
   ```

2. Fill in `MONGODB_URI` and `MINIMAX_API_KEY` in `/opt/gdb-cleaning/.env`, without quotes.

3. Set `IMAGE` in `/opt/gdb-cleaning/settings.sh` to the `answer_check` image shown by `docker ps`. `ALERT_WEBHOOK` is optional (Google Chat or Slack webhook link).

4. Run one test. It saves to `gdb_cleaning_test`, not the live collection:

   ```bash
   bash /opt/gdb-cleaning/gdb_daily.sh now
   ```

   Share the output and wait for confirmation before the next step.

5. Go live: change `GDB_CLEANING_COLLECTION` to `gdb_cleaning` in `.env`, then add this line with `crontab -e`:

   ```
   */10 * * * * bash /opt/gdb-cleaning/gdb_daily.sh >> /var/log/gdb-cleaning.log 2>&1
   ```

## If something fails

Answers that could not be fully checked stay pending and are tried again. The reason is in `/var/log/gdb-cleaning.log`, and an alert is sent if `ALERT_WEBHOOK` is set.

To stop the nightly run, remove the cron line.
