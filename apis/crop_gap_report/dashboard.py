"""Turn the report into one web page that opens in any browser, with no server."""

from html import escape

ALL = "All crops"
LEVEL_NAMES = {"gap": "No answers", "weak": "Too few answers", "good": "Enough answers", "none": "No data"}

STYLE = """
:root{--bg:#f6f7f4;--card:#fff;--text:#1d2620;--soft:#5b665e;--line:#dde2dc;
--gap:#b3261e;--gap-t:#fff;--weak:#f3c55b;--weak-t:#3a2a00;--good:#2e7d4f;--good-t:#fff;--none:#eceeea}
@media(prefers-color-scheme:dark){:root{--bg:#131714;--card:#1c221e;--text:#e8ede9;--soft:#a3aea6;--line:#323a34;--none:#262d28}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{max-width:1000px;margin:auto;padding:16px}
h1{font-size:1.5rem;line-height:1.2;margin:8px 0}h2{font-size:1.15rem;margin:32px 0 8px}
p{margin:4px 0 12px}.soft{color:var(--soft);font-size:.9rem}
label{display:block;margin-bottom:4px}
.stats{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:16px 0}
.stats div,.item{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}
.stats b{display:block;font-size:1.5rem}
.item{margin:8px 0}.item h3{font-size:1rem;margin:0 0 4px}.item p{margin:4px 0}
select{font:inherit;width:100%;min-height:44px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--text)}
.scroll{overflow-x:auto;margin:12px 0}
table{border-collapse:separate;border-spacing:3px;width:100%}
th{font-size:.8rem;text-align:left;padding:6px;font-weight:600;min-width:84px}
tbody th{position:sticky;left:0;background:var(--bg)}
td{text-align:center;border-radius:5px;padding:8px 4px;font-size:.85rem;min-width:84px}
.gap{background:var(--gap);color:var(--gap-t)}.weak{background:var(--weak);color:var(--weak-t)}
.good{background:var(--good);color:var(--good-t)}.none{background:var(--none);color:var(--soft)}
.key{display:flex;flex-wrap:wrap;gap:6px}.key span{padding:3px 9px;border-radius:5px;font-size:.8rem}
@media(min-width:700px){.stats{grid-template-columns:repeat(4,1fr)}select{width:280px}}
"""

SCRIPT = """
const pick=document.getElementById('crop');
function show(){document.querySelectorAll('[data-crop]').forEach(t=>{t.hidden=t.dataset.crop!==pick.value})}
pick.addEventListener('change',show);show();
"""


def _heat_table(heatmap, crop, level):
    states, domains, cells = heatmap["states"], heatmap["domains"], heatmap["cells"]
    crops = sorted({key[0] for key in cells}) if crop == ALL else [crop]
    head = "".join(f'<th scope="col">{escape(d)}</th>' for d in domains)
    body = ""
    for state in states:
        body += f'<tr><th scope="row">{escape(state)}</th>'
        for domain in domains:
            found = [cells[(c, state, domain)] for c in crops]
            gaps, answers = sum(c["gaps"] for c in found), sum(c["answers"] for c in found)
            name = level(gaps, answers)
            text = f"Asked: {gaps}<br>Answers: {answers}" if gaps or answers else "–"
            body += f'<td class="{name}" title="{LEVEL_NAMES[name]}">{text}</td>'
        body += "</tr>"
    return (f'<div class="scroll" data-crop="{escape(crop)}"><table><thead><tr><th scope="col">State</th>'
            f"{head}</tr></thead><tbody>{body}</tbody></table></div>")


def to_html(report, level):
    heatmap = report["heatmap"]
    crops = [ALL] + sorted({key[0] for key in heatmap["cells"]})
    stats = [("Questions read", report["read"]), ("Already covered", report["covered"]),
             ("Real gaps", report["gaps"]), ("Groups", report["groups"])]
    outreach = "".join(
        f'<div class="item"><h3>{n}. {escape(r["state"])}</h3>'
        f'<p>{r["farmers"]} farmers, {r["questions"]} unanswered questions</p><p class="soft">Focus: '
        + "; ".join(f'{escape(f["crop"])}, {escape(f["domain"])} ({f["farmers"]})' for f in r["focus"])
        + "</p></div>" for n, r in enumerate(report["outreach"], 1))
    top = "".join(
        f'<div class="item"><h3>{n}. {escape(r["crop"])}: {escape(r["domain"])}</h3>'
        f'<p>{escape(r["example"])}</p><p class="soft">{r["farmers"]} farmers · {r["trend"]} '
        f'({r["last_week"]} last week, {r["this_week"]} this week) · score {r["score"]:g} · '
        + escape(", ".join(f"{s} ({c})" for s, c in r["states"].items())) + "</p></div>"
        for n, r in enumerate(report["rows"], 1))
    key = "".join(f'<span class="{k}">{v}</span>' for k, v in LEVEL_NAMES.items())
    note = (f'<p class="soft">Questions with no state, not on this map: {heatmap["no_state"]}</p>'
            if heatmap["no_state"] else "")
    options = "".join(f"<option>{escape(c)}</option>" for c in crops)
    tables = "".join(_heat_table(heatmap, c, level) for c in crops)
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>GDB Gap Report</title><style>{STYLE}</style></head><body><main>
<h1>GDB Gap Report</h1>
<p class="soft">{report["days"]} days up to {report["as_of"]:%d %B %Y}. Source: {escape(report["source"])}</p>
<div class="stats">{"".join(f"<div><b>{v}</b>{k}</div>" for k, v in stats)}</div>
<h2>Coverage heatmap</h2>
<p>Unanswered questions compared with GDB answers, by state and domain.</p>
<label for="crop">Crop</label><select id="crop">{options}</select>
{tables}<div class="key">{key}</div>{note}
<h2>Where outreach should go first</h2>{outreach or "<p>No gaps found.</p>"}
<h2>Top {len(report["rows"])} gaps</h2>{top or "<p>No gaps found.</p>"}
</main><script>{SCRIPT}</script></body></html>
"""
