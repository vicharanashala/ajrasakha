
"""Statistical reliability metrics for multiclass crop predictions.

Evaluates already-produced class probabilities. It does not train a crop
recommender, infer agronomic suitability, or make crop recommendations.
"""
from __future__ import annotations

import math


def _validate_labels(labels):
    try:
        classes = list(labels)
    except TypeError as exc:
        raise ValueError("labels must be an iterable of classes") from exc

    if len(classes) < 2:
        raise ValueError("labels must contain at least two unique classes")

    try:
        if len(set(classes)) != len(classes):
            raise ValueError("labels must contain unique classes")
    except TypeError as exc:
        raise ValueError("labels must contain hashable values") from exc

    return classes


def _validate_probability_rows(probabilities, n_classes):
    matrix = []

    try:
        rows = list(probabilities)
    except TypeError as exc:
        raise ValueError("probabilities must be an iterable of rows") from exc

    for row_index, row_value in enumerate(rows):
        try:
            row = list(row_value)
        except TypeError as exc:
            raise ValueError(
                f"probability row {row_index} must be iterable"
            ) from exc

        if len(row) != n_classes:
            raise ValueError(
                f"probability row {row_index} must match the number of labels"
            )

        for value in row:
            if (
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or not math.isfinite(value)
                or not 0.0 <= value <= 1.0
            ):
                raise ValueError(
                    f"probability row {row_index} contains an invalid value"
                )

        if not math.isclose(
            sum(row), 1.0, rel_tol=1e-7, abs_tol=1e-7
        ):
            raise ValueError(
                f"probability row {row_index} must sum to 1"
            )

        matrix.append(row)

    return matrix


def _validate_inputs(y_true, probabilities, labels):
    try:
        truth = list(y_true)
    except TypeError as exc:
        raise ValueError("y_true must be iterable") from exc

    classes = _validate_labels(labels)
    matrix = _validate_probability_rows(probabilities, len(classes))

    if not truth:
        raise ValueError("y_true must contain at least one observation")

    if len(truth) != len(matrix):
        raise ValueError(
            "y_true and probabilities must have equal row counts"
        )

    try:
        class_index = {
            label: index for index, label in enumerate(classes)
        }
        unknown = [
            value for value in truth if value not in class_index
        ]
    except TypeError as exc:
        raise ValueError(
            "labels and y_true must contain hashable values"
        ) from exc

    if unknown:
        raise ValueError("y_true contains a class not present in labels")

    return truth, matrix, classes


def evaluate_multiclass_predictions(
    y_true, probabilities, labels, *, n_bins=10
):
    """Return accuracy, macro-F1, log loss, Brier score and top-label ECE."""
    truth, matrix, classes = _validate_inputs(
        y_true, probabilities, labels
    )

    if (
        not isinstance(n_bins, int)
        or isinstance(n_bins, bool)
        or n_bins < 1
    ):
        raise ValueError("n_bins must be a positive integer")

    class_index = {
        label: index for index, label in enumerate(classes)
    }

    supports = {label: 0 for label in classes}
    tp = {label: 0 for label in classes}
    fp = {label: 0 for label in classes}
    fn = {label: 0 for label in classes}

    correct = 0
    loss = 0.0
    brier = 0.0

    bins = [
        {"count": 0, "confidence_sum": 0.0, "correct_sum": 0}
        for _ in range(n_bins)
    ]

    for actual, row in zip(truth, matrix):
        actual_index = class_index[actual]

        predicted_index = max(
            range(len(classes)),
            key=row.__getitem__,
        )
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

        brier += sum(
            (probability - (1.0 if index == actual_index else 0.0)) ** 2
            for index, probability in enumerate(row)
        )

        confidence = row[predicted_index]
        bucket = bins[
            min(int(confidence * n_bins), n_bins - 1)
        ]

        bucket["count"] += 1
        bucket["confidence_sum"] += confidence
        bucket["correct_sum"] += int(is_correct)

    per_class = {}
    f1_values = []

    for label in classes:
        precision = (
            tp[label] / (tp[label] + fp[label])
            if tp[label] + fp[label]
            else 0.0
        )

        recall = (
            tp[label] / (tp[label] + fn[label])
            if tp[label] + fn[label]
            else 0.0
        )

        f1 = (
            2 * precision * recall / (precision + recall)
            if precision + recall
            else 0.0
        )

        f1_values.append(f1)

        per_class[label] = {
            "support": supports[label],
            "precision": precision,
            "recall": recall,
            "f1": f1,
        }

    ece = 0.0
    calibration_bins = []
    count_total = len(truth)

    for index, bucket in enumerate(bins):
        count = bucket["count"]

        confidence = (
            bucket["confidence_sum"] / count if count else None
        )
        accuracy = (
            bucket["correct_sum"] / count if count else None
        )

        if count:
            ece += (
                count / count_total
                * abs(accuracy - confidence)
            )

        calibration_bins.append({
            "lower": index / n_bins,
            "upper": (index + 1) / n_bins,
            "count": count,
            "mean_confidence": confidence,
            "accuracy": accuracy,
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
        "interpretation": (
            "Metrics describe this evaluation sample; they do not establish "
            "agronomic suitability or guarantee future performance."
        ),
    }


def fit_split_conformal_threshold(
    y_calibration, probabilities, labels, *, alpha=0.1
):
    """Fit the finite-sample split-conformal threshold.

    Uses true-label nonconformity scores: 1 - p(y_true).

    When the finite-sample quantile rank exceeds the calibration
    sample size, returns 1.0, the maximum possible threshold for
    these scores. This is equivalent to an infinite threshold
    for prediction-set inclusion.
    """
    truth, matrix, classes = _validate_inputs(
        y_calibration, probabilities, labels
    )

    if (
        isinstance(alpha, bool)
        or not isinstance(alpha, (int, float))
        or not math.isfinite(alpha)
        or not 0.0 < alpha < 1.0
    ):
        raise ValueError(
            "alpha must be finite and strictly between 0 and 1"
        )

    class_index = {
        label: index for index, label in enumerate(classes)
    }

    scores = sorted(
        1.0 - row[class_index[actual]]
        for actual, row in zip(truth, matrix)
    )

    rank = math.ceil(
        (len(scores) + 1) * (1.0 - alpha)
    )

    if rank > len(scores):
        return 1.0

    return scores[rank - 1]


def make_prediction_sets(probabilities, labels, threshold):
    """Create class sets using 1 - p(class) <= threshold."""
    classes = _validate_labels(labels)
    matrix = _validate_probability_rows(
        probabilities, len(classes)
    )

    if (
        isinstance(threshold, bool)
        or not isinstance(threshold, (int, float))
        or not math.isfinite(threshold)
        or not 0.0 <= threshold <= 1.0
    ):
        raise ValueError(
            "threshold must be finite and between 0 and 1"
        )

    return [
        [
            label
            for label, probability in zip(classes, row)
            if 1.0 - probability <= threshold
        ]
        for row in matrix
    ]


def evaluate_prediction_sets(y_true, prediction_sets):
    """Summarize empirical coverage and mean prediction-set size."""
    try:
        truth = list(y_true)
        raw_sets = list(prediction_sets)
    except TypeError as exc:
        raise ValueError(
            "y_true and prediction_sets must be iterable"
        ) from exc

    if not truth or len(truth) != len(raw_sets):
        raise ValueError(
            "y_true and prediction_sets must be non-empty and aligned"
        )

    sets = []

    for row_index, values in enumerate(raw_sets):
        if isinstance(values, (str, bytes)):
            raise ValueError(
                f"prediction set {row_index} must be an iterable of labels"
            )

        try:
            current = list(values)
            set_values = set(current)
        except TypeError as exc:
            raise ValueError(
                f"prediction set {row_index} must contain hashable labels"
            ) from exc

        if len(set_values) != len(current):
            raise ValueError(
                f"prediction set {row_index} contains duplicate labels"
            )

        sets.append(set_values)

    try:
        covered = sum(
            actual in values
            for actual, values in zip(truth, sets)
        )
    except TypeError as exc:
        raise ValueError(
            "y_true must contain hashable labels"
        ) from exc

    return {
        "n_samples": len(truth),
        "empirical_coverage": covered / len(truth),
        "mean_set_size": sum(map(len, sets)) / len(sets),
    }
