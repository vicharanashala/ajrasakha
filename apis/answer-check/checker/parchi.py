"""Kisan Parchi: turn an expert answer into a slip the farmer shows at the pesticide shop.

The products, doses, spray water and waiting periods are read from the answer, and the
amount to buy is worked out for the farmer's land. No model is used. A product that
cannot be read with certainty is left out, and when the answer as a whole is not safe or
clear enough there is no slip, only the reason.
"""

from __future__ import annotations

import html
import json
import math
import re
from string import Template
from typing import Any

from chem_checker import _KNOWN_CHEMICALS, FORMULATION_PATTERN, _evidence_sentence_at, _is_warning, check_banned_chemicals
from chem_dose import _normalise
from normalizer import DATA_DIRECTORY, normalize_answer
from result_state import PASS

LABELS = json.loads((DATA_DIRECTORY / "parchi_labels.json").read_text(encoding="utf-8"))
CARD = Template((DATA_DIRECTORY / "parchi_card.html").read_text(encoding="utf-8"))
TANK_LITRES = 15  # the usual knapsack sprayer
ACRES_PER_HECTARE = 2.471

# formulation codes are matched in capitals only, so the dose "10 g" is not read as "10 G"
_FORMULATION = rf"(?:{FORMULATION_PATTERN.pattern}|\d+(?:\.\d+)?\s*%?\s*SG\b)"
_NAME = rf"(?i:{_KNOWN_CHEMICALS.pattern})"
# one product, or a ready mix such as "Carbendazim 12% + Mancozeb 63% WP"
_PRODUCT = re.compile(rf"(?:{_NAME}\s*(?:\d+(?:\.\d+)?\s*%?)?\s*\+\s*)*{_NAME}\s*{_FORMULATION}")
_ANY_FORMULATION = re.compile(_FORMULATION)

_NUMBER = r"\d+(?:\.\d+)?"
_AMOUNT = rf"(?P<low>{_NUMBER})(?:\s*(?:-|–|—|to)\s*(?P<high>{_NUMBER}))?\s*(?P<unit>kg|gm|grams?|g|ml|litres?|liters?|l)"
_WATER = rf"(?:in|with)\s+(?P<water>{_NUMBER})\s*(?:litres?|liters?|l)\s+(?:of\s+)?water"
_AREA = r"(?:per|/)\s*(?P<{}>acre|hectare|ha)\b"
# the dose has to follow the product name directly, so the dose of the next product is never used
_LEAD = r"\s*\(?\s*(?:@|at the rate of|at|:)?\s*"
_DOSES = [
    re.compile(_LEAD + _AMOUNT + r"\s*" + _AREA.format("area") + r"\s*" + _WATER + rf"(?:\s*{_AREA.format('water_area')})?", re.I),
    re.compile(_LEAD + _AMOUNT + r"\s*" + _WATER + r"\s*" + _AREA.format("area"), re.I),
]
_ANOTHER_DOSE = re.compile(rf"{_NUMBER}\s*(?:kg|gm|grams?|g|ml|litres?|liters?|l)\s*(?:per|/)\s*(?:acre|hectare|ha|litre|liter|l)\b", re.I)
_NO_HARVEST = r"(?:do not|don't|never|avoid)\s+harvest(?:ing)?\b"
_WAIT = re.compile(
    rf"(?:\bPHI\b|pre-?harvest interval|waiting period|{_NO_HARVEST}|harvest only after)[^.\d\n]{{0,30}}(\d+)\s*days?\b"
    r"|\b(\d+)\s*days?\s+before\s+harvest", re.I)
_ANY_ONE = re.compile(r"\b(?:any one|one of the following|either)\b", re.I)
_OR = re.compile(r"(?:\bor\s+(?:(?:else|spray|use|apply)\s+)*|\balternatively\b[^.!?\n]{0,80})$", re.I)


def _read_option(name: str, rest: str, acres: float) -> dict[str, Any] | str:
    """The slip line for one product, or why it cannot be read. rest is the text up to the next product."""
    sentence = re.split(r"(?<=[.!?])\s|\n", rest, maxsplit=1)[0]
    dose = next((found for pattern in _DOSES if (found := pattern.match(sentence))), None)
    if not dose or _ANOTHER_DOSE.search(sentence, dose.end()):
        return "no single clear dose with spray water, per acre or hectare"
    area = dose["area"].casefold()
    if (dose.groupdict().get("water_area") or area).casefold()[:1] != area[:1]:
        return "dose and spray water are for different areas"
    waits = {int(a or b) for a, b in _WAIT.findall(rest)}
    if len(waits) != 1:
        return "no single clear waiting period before harvest"
    low, unit, per = _normalise(float(dose["low"]), dose["unit"], area, 1.0)
    high = _normalise(float(dose["high"] or dose["low"]), dose["unit"], area, 1.0)[0]
    water = float(dose["water"])
    if not (0 < low <= high and water > 0):
        return "the dose is not a usable number"
    land = acres / ACRES_PER_HECTARE if per == "ha" else acres
    return {
        "product": name,
        "unit": unit,
        "buy": [_tidy(low * land), _tidy(high * land)],
        "perTank": [_tidy(low / water * TANK_LITRES), _tidy(high / water * TANK_LITRES)],
        "tanks": math.ceil(water * land / TANK_LITRES),
        "waitDays": waits.pop(),
    }


def _tidy(value: float) -> float:
    return round(value, 0 if value >= 100 else 1 if value >= 1 else 2)


def _are_alternatives(answer: str, products: list[re.Match[str]]) -> bool:
    """Whether the answer offers the products as a choice, not to be used together or in turn."""
    if _ANY_ONE.search(answer, 0, products[0].start()):
        return True
    choice = False
    for previous, current in reversed(list(zip(products, products[1:]))):
        between = answer[previous.end():current.start()]
        # in "A, B or C" the comma before B means the same as the "or" after it
        choice = bool(_OR.search(between)) or (choice and between.rstrip().endswith((",", ";")))
        if not choice:
            return False
    return True


def _chemical_problem(text: str, crop: str) -> str | None:
    checks = check_banned_chemicals(normalize_answer({"answer_text": text, "crop": crop}))
    return next((f"{check['found']}: {check['detail']}" for check in checks.values() if check["status"] != PASS), None)


def _read_answer(answer: str, crop: str, acres: float) -> tuple[list[dict[str, Any]], list[dict[str, str]], str | None]:
    """The options for the slip, the products left out, and the reason when there is no slip."""
    products = list(_PRODUCT.finditer(answer))
    if not products:
        return [], [], "the answer names no registered product with its strength"
    for found in _ANY_FORMULATION.finditer(answer):
        if not any(p.start() <= found.start() < p.end() for p in products):
            return [], [], f"'{answer[max(0, found.start() - 25):found.end()].strip()}' is not on the registered chemical list"
    if any(answer[:p.start()].rstrip().endswith(("+", "&")) for p in products):
        return [], [], "part of a mixed product could not be read"
    # "do not harvest" is about the crop; left in, the chemical check reads it as a warning against the chemical
    if problem := _chemical_problem(re.sub(_NO_HARVEST, "", answer, flags=re.I), crop):
        return [], [], problem
    if not _are_alternatives(answer, products):
        return [], [], "the answer uses several products and does not say they are alternatives"

    options, left_out = [], []
    for index, match in enumerate(products):
        name = " ".join(match.group().split())
        # checked on its own words too, so no other sentence in the answer can hide a banned product
        if problem := _chemical_problem(f"Spray {name}.", crop):
            return [], [], problem
        sentence = re.sub(_NO_HARVEST, "", _evidence_sentence_at(answer, *match.span()), flags=re.I)
        at = sentence.find(match.group())
        end = products[index + 1].start() if index + 1 < len(products) else len(answer)
        if _is_warning(sentence, at, at + len(match.group())):
            option: dict[str, Any] | str = "the answer has a warning next to it"
        else:
            option = _read_option(name, answer[match.end():end], acres)
        if isinstance(option, str):
            left_out.append({"product": name, "reason": option})
        else:
            options.append(option)
    return options, left_out, None if options else left_out[0]["reason"]


def _span(values: list[float]) -> str:
    return f"{values[0]:g}" if values[0] == values[1] else f"{values[0]:g}–{values[1]:g}"


def build_parchi(answer: str, crop: str, acres: float, language: str = "Hindi") -> dict[str, Any]:
    """The slip as data, as a WhatsApp message and as an HTML card, or the reason there is none."""
    language = language if language in LABELS else "English"
    options, left_out, reason = _read_answer(answer, crop, acres)
    slip: dict[str, Any] = {
        "status": "READY" if options else "NO_PARCHI", "reason": reason, "crop": crop, "landAcres": acres,
        "language": language, "options": options, "leftOut": left_out, "text": None, "html": None,
    }
    if not options:
        return slip

    local, english = LABELS[language], LABELS["English"]
    both = lambda key: local[key] if language == "English" else f"{local[key]} / {english[key]}"
    facts = f"{both('crop')}: {crop} · {both('land')}: {acres:g} {local['acres']}"
    choose = both("any_one") if len(options) > 1 else ""
    lines, cards = [f"*{local['title']}*", facts, "", f"*{both('show_shop')}*", *([choose] if choose else [])], []
    for option in options:
        buy = f"{_span(option['buy'])} {option['unit']}"
        use = [
            f"{local['per_tank'].format(litres=TANK_LITRES)}: {_span(option['perTank'])} {local[option['unit']]}",
            f"{local['tanks']}: {option['tanks']}",
            local["wait"].format(days=option["waitDays"]),
        ]
        lines += ["", f"*{option['product']}*", f"{both('one_spray')}: *{buy}*", *use]
        cards.append(
            f"<section><h2>{html.escape(option['product'])}</h2><p class=buy>{buy}</p><p class=note>{both('one_spray')}</p>"
            + "".join(f"<p>{line}</p>" for line in use) + "</section>"
        )
    lines += ["", both("no_substitute"), both("read_label")]
    slip["text"] = "\n".join(lines)
    slip["html"] = CARD.substitute(
        title=local["title"], facts=html.escape(facts), show=both("show_shop"), choose=choose, options="".join(cards),
        no_substitute=both("no_substitute"), read_label=both("read_label"),
    )
    return slip
