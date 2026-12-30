# Crop-wise GDB Gap Report

Shows which farmer questions the Golden Database (GDB) cannot answer yet, and which ones to
answer first. Built for Project 6, the GDB Coverage Gap Detector.

![Coverage heatmap for wheat, with totals and crop and state filters](docs/dashboard.png)

![Yellow rust in wheat as the most needed answer, followed by the outreach list](docs/top-gaps.png)

*Run on the shared project database, with the Wheat filter selected. The four totals and the
outreach list cover all crops.*

## Why it is useful

When the GDB has no answer, the farmer gets the 2-hour disclaimer and the question goes to an
expert. This tool looks at all of those questions together and answers three things:

- **What should the agri team answer next?** A ranked list of the most needed topics.
- **Where is the GDB weak?** A heatmap by crop, state and domain.
- **Where should outreach go first?** States ranked by farmers with unanswered questions.

## Quick start

You need Python 3.10 or newer. To build the dashboard you also need Node.js 20.19 or newer.

```bash
cd apis/crop_gap_report
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

**1. Create a report with the sample data.** No database is needed.

```bash
python gap_report.py --input sample_data.json --as-of 2026-12-30
```

**2. Build and start the dashboard.**

```bash
cd frontend
npm install
npm run build
cd ..
python -m uvicorn api:app --port 8000
```

**3. Open** http://localhost:8000

No Node.js? Open `output/dashboard.html` instead. It has the same information in one file.

## Use the project database

Set the database link in your terminal, then run the report without `--input`:

```bash
export MONGODB_URI="..."         # Windows PowerShell: $env:MONGODB_URI = "..."
python gap_report.py
```

Never save the link in a file that goes to Git.

| Option | Meaning | Default |
|---|---|---|
| `--days` | How many days of questions to read | 30 |
| `--as-of` | Last day of the report, or `latest` for the newest question | now |
| `--top` | How many gaps to list in the Markdown, CSV and HTML files | 20 |
| `--out` | Folder for the results | `output` |
| `--input` | Read a JSON file instead of MongoDB | not set |

| Setting | Meaning | Default |
|---|---|---|
| `MONGODB_URI` | Database link | needed for MongoDB |
| `GAP_DB_NAME` | Database name | `farmer_feedback` |
| `GAP_REPORT_DIR` | Folder the API reads the report from | `output` |

## How it works

```mermaid
flowchart LR
    A[(MongoDB)] -->|read only| B[gap_report.py]
    B --> C[report.json]
    B --> D[Markdown, CSV, HTML]
    C --> E[FastAPI]
    E --> F[React dashboard]
```

1. **Read** unanswered questions from `disclaimer_logs`. Off-topic and empty ones are skipped.
2. **Find the crop** in the question text, because the log has no crop field. It knows names in
   English and Hindi, and some in Punjabi.
3. **Remove** questions the GDB already covers for the same crop.
4. **Group** similar questions within each crop and domain. Texts are compared with TF-IDF,
   which gives rarer words more weight, then joined with agglomerative clustering.
5. **Rank** the groups by score.

### How the score works

```
score = farmers x (1 + growth)
growth = (farmers this week - farmers last week) / farmers last week
```

Growth is kept between 0 and 1, so a growing topic can at most double its score. If nobody
asked last week, the script divides by 1.

Example from the sample data: 7 farmers asked about yellow rust in wheat, 2 last week and 5 this week. Growth is
1.5, which is limited to 1, so the score is 7 x 2 = **14**.

Farmers are counted, not messages. One person asking five times counts once.

### Heatmap colours

| Colour | Meaning |
|---|---|
| Red | Farmers asked, but the GDB has no answers |
| Yellow | Fewer GDB answers than unanswered questions |
| Green | At least as many GDB answers as unanswered questions |
| Grey | No questions and no answers |

Green compares counts only. It does not mean every question is answered.

## API

| Address | Returns |
|---|---|
| `GET /api/report` | Totals, heatmap and outreach list |
| `GET /api/gaps?crop=Wheat&state=Punjab&limit=20` | Top gaps, with optional filters |
| `GET /docs` | Interactive API documentation |

The API reads the saved report, so it never needs the database password.

## Files

| File | Purpose |
|---|---|
| `gap_report.py` | Reads, groups and ranks the questions, and saves the reports |
| `crops.py` | Crop names. Add new crops here |
| `coverage.py` | Heatmap and outreach list |
| `dashboard.py` | One-file HTML dashboard |
| `api.py` | FastAPI service |
| `frontend/` | React dashboard |
| `sample_data.json` | Made-up data for demos and tests |
| `tests/` | Automated tests |

## Tests

```bash
pip install -r requirements.txt -r requirements-dev.txt
pytest
```

## Data safety

- The database is only read, never changed.
- Farmer IDs are used for counting and are not saved in any report.
- Phone numbers in example questions are hidden.
- The API has no login of its own. Put it behind the platform's login before making it public.

## Known limits

- It matches words, not meaning. The same problem asked in Hindi and English forms two groups.
- It knows about 40 crops. Other crops, and general questions, appear as "No crop named".
- A question counts as covered even if the GDB answer was written for another state.
- The similarity limits were chosen by hand and need checking by the agri team.
- "All crops" on the heatmap can hide a gap in one crop, so select a crop to check it.

## Next steps

- Run the report automatically every week.
- Group questions by meaning, with a multilingual model.
- Add the dashboard to the main platform.
