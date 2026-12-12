# Crop recommendation reliability evaluation

This package adds a dependency-light statistical evaluation layer for
multiclass crop predictions. It evaluates existing probability outputs; it does
not train a crop recommender, generate recommendations, or infer agronomic
suitability.

## Why this belongs in AjraSakha

AjraSakha already has an AI evaluation package. This module adds complementary
classification-oriented diagnostics for a crop prediction component while
keeping model inference and farmer-facing behaviour unchanged.

The design is informed by the author's CropTrust research work on class-wise
evaluation, probability calibration diagnostics, and split-conformal
uncertainty. It reimplements a focused interface inside AjraSakha and does not
copy CropTrust's dataset, trained model, or benchmark results.

## Included metrics

- Accuracy and per-class precision, recall, F1, and support.
- Macro-F1 to make class imbalance more visible.
- Multiclass log loss and Brier score.
- Top-label expected calibration error (ECE) with equal-width bins.
- Split-conformal prediction sets fitted on a separate calibration sample.
- Empirical prediction-set coverage and mean set size on a separate test sample.

## Run the synthetic demo

From the ai directory, using the repository Python environment:

    python -m ajrasakha.evaluation.crop_recommendation_reliability_demo

The command prints a JSON report. It requires no API key, model download,
network connection, or farm dataset. The data are synthetic and must not be
reported as AjraSakha production model performance.

## Run tests

From the ai directory:

    uv run pytest ajrasakha/evaluation/tests/test_crop_recommendation_reliability.py -q

## Use with real model outputs

When a crop prediction model exposes class probabilities, provide the
evaluation labels, probability matrix, and exact ordered class list to
evaluate_multiclass_predictions. The probability column order must match labels.
Every row must contain finite values in [0, 1] and sum to one.

Keep data partitions separate:

1. Training data for model fitting.
2. Validation data for model and hyperparameter selection.
3. Calibration data for fit_split_conformal_threshold.
4. Final test data for reported metrics and prediction-set coverage.

Do not fit the conformal threshold on the final test set. Split-conformal
marginal coverage relies on exchangeability between calibration and future
observations. It is not a guarantee under arbitrary distribution shift.

## Interpretation and limitations

ECE depends on binning and should be considered alongside proper scoring rules
and reliability diagrams. The Brier score is the mean multiclass sum of squared
errors per observation. Macro-F1 gives each class equal weight; an unpredicted
class receives F1 zero.

This module is an evaluation utility, not an automated decision gate. Its
metrics do not establish crop suitability, yield, profitability, or farmer
outcomes. Distribution-shift diagnostics require representative reference and
deployment data and are intentionally not fabricated from the synthetic demo.
