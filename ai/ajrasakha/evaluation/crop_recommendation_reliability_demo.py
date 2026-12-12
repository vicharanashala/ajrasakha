"""Deterministic synthetic demo; not production model performance.

Run from ai/: python -m ajrasakha.evaluation.crop_recommendation_reliability_demo
"""
import json

from ajrasakha.evaluation.crop_recommendation_reliability import (
    evaluate_multiclass_predictions,
    evaluate_prediction_sets,
    fit_split_conformal_threshold,
    make_prediction_sets,
)


def run_demo():
    labels = ["rice", "wheat", "maize"]
    calibration_y = ["rice", "wheat", "maize"] * 4
    calibration_p = [
        [0.78, 0.14, 0.08], [0.12, 0.75, 0.13], [0.10, 0.18, 0.72],
        [0.68, 0.20, 0.12], [0.20, 0.65, 0.15], [0.15, 0.20, 0.65],
        [0.62, 0.25, 0.13], [0.18, 0.67, 0.15], [0.12, 0.22, 0.66],
        [0.70, 0.18, 0.12], [0.15, 0.70, 0.15], [0.14, 0.18, 0.68],
    ]
    test_y = ["rice", "wheat", "maize", "rice", "maize", "wheat"]
    test_p = [
        [0.72, 0.18, 0.10], [0.20, 0.68, 0.12], [0.18, 0.22, 0.60],
        [0.45, 0.40, 0.15], [0.25, 0.30, 0.45], [0.22, 0.58, 0.20],
    ]
    metrics = evaluate_multiclass_predictions(test_y, test_p, labels, n_bins=5)
    threshold = fit_split_conformal_threshold(
        calibration_y, calibration_p, labels, alpha=0.1
    )
    sets = make_prediction_sets(test_p, labels, threshold)
    return {
        "notice": "Synthetic illustration only; not AjraSakha production model evaluation or agronomic advice.",
        "classification_metrics": metrics,
        "conformal": {
            "alpha": 0.1,
            "calibration_threshold": threshold,
            "prediction_sets": sets,
            "test_summary": evaluate_prediction_sets(test_y, sets),
            "assumption": "Split-conformal marginal coverage relies on exchangeability and calibration data independent of model fitting and selection.",
        },
    }


if __name__ == "__main__":
    print(json.dumps(run_demo(), indent=2))
