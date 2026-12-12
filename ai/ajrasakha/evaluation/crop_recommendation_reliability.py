"""Statistical reliability metrics for multiclass crop predictions.

This module evaluates already-produced class probabilities. It does not train a
crop recommender, infer agronomic suitability, or turn historical crop labels
into recommendations.
"""
from __future__ import annotations

import math
from typing import Sequence


def _validate_inputs(y_true, probabilities, labels):
    truth = list(y_true)
    matrix = [list(row) for row in probabilities]
    classes = list(labels)
    if not truth:
        raise ValueError("y_true must contain at least one observation")
    if len(truth) != len(matrix):
        raise ValueError("y_true and probabilities must have equal row counts")
    if len(classes) < 2 or len(set(classes)) != len(classes):
        raise ValueError("labels must contain at least two unique classes")
    if any(value not in classes for value in truth):
        raise ValueError("y_true contains a class not present in labels")
    if any(len(row) != len(classes) for row in matrix):
        raise ValueError("each probability row must match the number of labels")
    for row_index, row in enumerate(matrix):
        if any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0.0 or value > 1.0 for value in row):
            raise ValueError(f"probability row {row_index} contains an invalid value")
        if not math.isclose(sum(row), 1.0, rel_tol=1e-7, abs_tol=1e-7):
            raise ValueError(f"probability row {row_index} must sum to 1")
    return truth, matrix, classes


def evaluate_multiclass_predictions(y_true, probabilities, labels, *, n_bins=10):
    """Return accuracy, macro-F1, log loss, multiclass Brier and top-label ECE."""
    truth, matrix, classes = _validate_inputs(y_true, probabilities, labels)
    if not isinstance(n_bins, int) or isinstance(n_bins, bool) or n_bins < 1:
        raise ValueError("n_bins must be a positive integer")

    class_index = {label: index for index, label in enumerate(classes)}
    supports = {label: 0 for label in classes}
    tp = {label: 0 for label in classes}
    fp = {label: 0 for label in classes}
    fn = {label: 0 for label in classes}
    correct = 0
    loss = 0.0
    brier = 0.0
    bins = [{"count": 0, "confidence_sum": 0.0, "correct_sum": 0} for _ in range(n_bins)]

    for actual, row in zip(truth, matrix):
        actual_index = class_index[actual]
        predicted_index = max(range(len(classes)), key=row.__getitem__)
        predicted = classes[predicted_index]
        is_correct = predicted == actual
        correct += int(is_correct)
        supports[actual] += 1
        if is_correct:
            tp[actual] += 1
        else:
            fp[predicted] += 1
            fn[actual] += 1
        loss -= math.log(max(row[actual_index], 1e-15))
        brier += sum((p - (1.0 if i == actual_index else 0.0)) ** 2 for i, p in enumerate(row))
        confidence = row[predicted_index]
        bucket = bins[min(int(confidence * n_bins), n_bins - 1)]
        bucket["count"] += 1
        bucket["confidence_sum"] += confidence
        bucket["correct_sum"] += int(is_correct)

    per_class = {}
    f1_values = []
    for label in classes:
        precision = tp[label] / (tp[label] + fp[label]) if tp[label] + fp[label] else 0.0
        recall = tp[label] / (tp[label] + fn[label]) if tp[label] + fn[label] else 0.0
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
        f1_values.append(f1)
        per_class[label] = {"support": supports[label], "precision": precision, "recall": recall, "f1": f1}

    ece = 0.0
    calibration_bins = []
    count_total = len(truth)
    for index, bucket in enumerate(bins):
        count = bucket["count"]
        confidence = bucket["confidence_sum"] / count if count else None
        accuracy = bucket["correct_sum"] / count if count else None
        if count:
            ece += count / count_total * abs(accuracy - confidence)
        calibration_bins.append({
            "lower": index / n_bins, "upper": (index + 1) / n_bins,
            "count": count, "mean_confidence": confidence, "accuracy": accuracy,
        })

    return {
        "n_samples": count_total,
        "labels": classes,
        "accuracy": correct / count_total,
        "macro_f1": sum(f1_values) / len(f1_values),
        "log_loss": loss / count_total,
        "multiclass_brier": brier / count_total,
        "expected_calibration_error": ece,
        "per_class": per_class,
        "calibration_bins": calibration_bins,
        "interpretation": "Metrics describe this evaluation sample; they do not establish agronomic suitability or guarantee future performance.",
    }


def fit_split_conformal_threshold(y_calibration, probabilities, labels, *, alpha=0.1):
    """Fit the finite-sample higher quantile of true-label nonconformity scores."""
    truth, matrix, classes = _validate_inputs(y_calibration, probabilities, labels)
    if isinstance(alpha, bool) or not isinstance(alpha, (int, float)) or not math.isfinite(alpha) or not 0.0 < alpha < 1.0:
        raise ValueError("alpha must be finite and strictly between 0 and 1")
    index = {label: position for position, label in enumerate(classes)}
    scores = sorted(1.0 - row[index[actual]] for actual, row in zip(truth, matrix))
    rank = min(math.ceil((len(scores) + 1) * (1.0 - alpha)), len(scores))
    return scores[rank - 1]


def make_prediction_sets(probabilities, labels, threshold):
    """Create class sets using 1 - p(class) <= threshold."""
    classes = list(labels)
    if len(classes) < 2 or len(set(classes)) != len(classes):
        raise ValueError("labels must contain at least two unique classes")
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not math.isfinite(threshold) or not 0.0 <= threshold <= 1.0:
        raise ValueError("threshold must be finite and between 0 and 1")
    result = []
    for row_index, row_value in enumerate(probabilities):
        row = list(row_value)
        if len(row) != len(classes):
            raise ValueError(f"probability row {row_index} has the wrong width")
        if any(isinstance(p, bool) or not isinstance(p, (int, float)) or not math.isfinite(p) or not 0 <= p <= 1 for p in row):
            raise ValueError(f"probability row {row_index} contains an invalid value")
        if not math.isclose(sum(row), 1.0, rel_tol=1e-7, abs_tol=1e-7):
            raise ValueError(f"probability row {row_index} must sum to 1")
        selected = [label for label, p in zip(classes, row) if 1.0 - p <= threshold]
        result.append(selected)
    return result


def evaluate_prediction_sets(y_true, prediction_sets):
    """Summarize empirical coverage and mean set size on a held-out sample."""
    truth = list(y_true)
    sets = [set(values) for values in prediction_sets]
    if not truth or len(truth) != len(sets):
        raise ValueError("y_true and prediction_sets must be non-empty and aligned")
    covered = sum(actual in values for actual, values in zip(truth, sets))
    return {
        "n_samples": len(truth),
        "empirical_coverage": covered / len(truth),
        "mean_set_size": sum(map(len, sets)) / len(sets),
    }
