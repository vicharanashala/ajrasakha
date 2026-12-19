# Crop prediction reliability evaluation

This adds a dependency-light statistical evaluation utility under AjraSakha's
existing AI evaluation package. It evaluates multiclass class-probability
outputs; it does not train a recommender, produce crop recommendations, or
infer agronomic suitability.

## Relationship to existing work

The design adapts ideas from CropTrust, the author's existing research
framework: class-wise evaluation, probability calibration diagnostics, and
split-conformal uncertainty. This contribution is implemented as a focused
AjraSakha module. It does not copy CropTrust's dataset, fitted model, or
benchmark results.

## Included diagnostics

- Accuracy and per-class precision, recall, F1, and support.
- Macro-F1 to make class imbalance more visible.
- Multiclass log loss and Brier score.
- Top-label expected calibration error (ECE) with equal-width bins.
- Split-conformal threshold fitting on a separate calibration sample.
- Prediction sets and held-out empirical coverage/mean set size.

## Run the synthetic demo

From the ai directory:

    uv run python -m ajrasakha.evaluation.crop_recommendation_reliability_demo

It prints a JSON report. No API key, model download, network connection, or
farm dataset is required. The data are synthetic and must not be reported as
AjraSakha production model performance.

## Run tests

From the ai directory:

    uv run pytest ajrasakha/evaluation/tests/test_crop_recommendation_reliability.py -q

## Use with real model outputs

Pass the evaluation labels, probability matrix, and exact ordered class list
to evaluate_multiclass_predictions. Probability columns must follow the same
order as labels. Every probability row must contain finite numeric values in
[0, 1] and sum to one.

Keep data partitions separate:

1. Training data for model fitting.
2. Validation data for model and hyperparameter selection.
3. Calibration data for fit_split_conformal_threshold.
4. Final test data for reported metrics and prediction-set coverage.

Do not fit the conformal threshold on the final test set. The prediction set
may be empty; do not silently insert an argmax class, because that changes the
conformal set definition. Split-conformal marginal coverage relies on
exchangeability between calibration and future observations. It is not a
guarantee under arbitrary distribution shift.

## Interpretation and limitations

ECE depends on binning and should be considered alongside proper scoring rules
and reliability diagrams. Brier score is the mean multiclass sum of squared
errors per observation. Macro-F1 gives each class equal weight; a class with
no predicted positives receives F1 zero.

This is an evaluation utility, not an automated decision gate. Its metrics do
not establish crop suitability, yield, profitability, or farmer outcomes.
Distribution-shift diagnostics require representative reference and deployment
data and are intentionally not fabricated from the synthetic demo.
