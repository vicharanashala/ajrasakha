
import pytest

from ajrasakha.evaluation.crop_recommendation_reliability import (
    evaluate_multiclass_predictions,
    evaluate_prediction_sets,
    fit_split_conformal_threshold,
    make_prediction_sets,
)

LABELS = ["rice", "wheat", "maize"]


def test_perfect_predictions_and_calibration_error():
    result = evaluate_multiclass_predictions(
        ["rice", "wheat", "maize"],
        [
            [0.9, 0.05, 0.05],
            [0.05, 0.9, 0.05],
            [0.05, 0.05, 0.9],
        ],
        LABELS,
    )

    assert result["accuracy"] == 1.0
    assert result["macro_f1"] == 1.0
    assert result["expected_calibration_error"] == pytest.approx(0.1)


def test_per_class_support_and_brier_score():
    result = evaluate_multiclass_predictions(
        ["rice", "rice", "wheat"],
        [
            [0.8, 0.1, 0.1],
            [0.4, 0.5, 0.1],
            [0.1, 0.8, 0.1],
        ],
        LABELS,
        n_bins=4,
    )

    assert result["per_class"]["rice"]["support"] == 2
    assert len(result["calibration_bins"]) == 4
    assert 0 <= result["multiclass_brier"] <= 2


@pytest.mark.parametrize(
    "truth,probs,labels",
    [
        ([], [], LABELS),
        (["rice"], [], LABELS),
        (["unknown"], [[0.5, 0.3, 0.2]], LABELS),
        (["rice"], [[0.5, 0.5]], LABELS),
        (["rice"], [[0.5, 0.3, 0.3]], LABELS),
        (["rice"], [[float("nan"), 0.5, 0.5]], LABELS),
        (["rice"], [[1.2, -0.1, -0.1]], LABELS),
    ],
)
def test_invalid_metric_inputs_are_rejected(truth, probs, labels):
    with pytest.raises(ValueError):
        evaluate_multiclass_predictions(truth, probs, labels)


def test_invalid_bin_count_is_rejected():
    with pytest.raises(ValueError):
        evaluate_multiclass_predictions(
            ["rice"],
            [[0.8, 0.1, 0.1]],
            LABELS,
            n_bins=0,
        )


@pytest.mark.parametrize("n_bins", [0, -1, 1.5, True])
def test_invalid_bin_counts_are_rejected(n_bins):
    with pytest.raises(ValueError):
        evaluate_multiclass_predictions(
            ["rice"],
            [[0.8, 0.1, 0.1]],
            LABELS,
            n_bins=n_bins,
        )


def test_conformal_threshold_uses_true_class_nonconformity():
    threshold = fit_split_conformal_threshold(
        ["rice", "wheat", "maize"],
        [
            [0.8, 0.1, 0.1],
            [0.1, 0.7, 0.2],
            [0.1, 0.2, 0.7],
        ],
        LABELS,
        alpha=0.5,
    )

    assert threshold == pytest.approx(0.3)


def test_conformal_threshold_uses_one_when_rank_exceeds_calibration_size():
    threshold = fit_split_conformal_threshold(
        ["rice", "wheat", "maize"],
        [
            [0.8, 0.1, 0.1],
            [0.1, 0.7, 0.2],
            [0.1, 0.2, 0.7],
        ],
        LABELS,
        alpha=0.1,
    )

    assert threshold == 1.0


@pytest.mark.parametrize("alpha", [0, 1, float("nan")])
def test_invalid_conformal_alpha_is_rejected(alpha):
    with pytest.raises(ValueError):
        fit_split_conformal_threshold(
            ["rice"],
            [[0.8, 0.1, 0.1]],
            LABELS,
            alpha=alpha,
        )


@pytest.mark.parametrize(
    "labels",
    [
        ["rice", "rice"],
        ["rice", ["wheat"]],
        ["rice"],
        [],
    ],
)
def test_invalid_labels_are_rejected(labels):
    with pytest.raises(ValueError):
        evaluate_multiclass_predictions(
            ["rice"],
            [[0.8, 0.2]],
            labels,
        )


def test_prediction_sets_include_all_classes_passing_threshold():
    assert make_prediction_sets(
        [
            [0.6, 0.3, 0.1],
            [0.4, 0.35, 0.25],
        ],
        LABELS,
        0.65,
    ) == [
        ["rice"],
        ["rice", "wheat"],
    ]


def test_conformal_prediction_set_can_be_empty():
    # Do not force an argmax into the set: that would change the conformal rule.
    assert make_prediction_sets(
        [[0.6, 0.3, 0.1]],
        LABELS,
        0.1,
    ) == [[]]


def test_prediction_set_inputs_are_validated():
    with pytest.raises(ValueError):
        make_prediction_sets([[0.5, 0.5]], LABELS, 0.5)

    with pytest.raises(ValueError):
        make_prediction_sets(
            [[0.5, 0.3, 0.2]],
            LABELS,
            float("nan"),
        )

    with pytest.raises(ValueError):
        make_prediction_sets(
            [[True, 0.0, 0.0]],
            LABELS,
            0.5,
        )


def test_prediction_set_rejects_unhashable_labels():
    with pytest.raises(ValueError):
        make_prediction_sets(
            [[0.8, 0.1, 0.1]],
            ["rice", ["wheat"]],
            0.5,
        )


def test_prediction_set_summary_reports_coverage_and_size():
    result = evaluate_prediction_sets(
        ["rice", "wheat", "maize"],
        [
            ["rice", "wheat"],
            ["wheat"],
            ["rice", "maize"],
        ],
    )

    assert result["empirical_coverage"] == pytest.approx(1.0)
    assert result["mean_set_size"] == pytest.approx(5 / 3)


def test_prediction_set_summary_rejects_invalid_inputs():
    with pytest.raises(ValueError):
        evaluate_prediction_sets([], [])

    with pytest.raises(ValueError):
        evaluate_prediction_sets(["rice"], [])

    assert evaluate_prediction_sets(
        ["rice"], [[]]
    )["empirical_coverage"] == 0.0


def test_prediction_set_summary_rejects_string_row():
    with pytest.raises(ValueError):
        evaluate_prediction_sets(["rice"], ["rice"])


def test_prediction_set_summary_rejects_duplicate_labels():
    with pytest.raises(ValueError):
        evaluate_prediction_sets(
            ["rice"],
            [["rice", "rice"]],
        )


def test_prediction_set_summary_accepts_empty_set():
    result = evaluate_prediction_sets(["rice"], [[]])

    assert result["empirical_coverage"] == 0.0
    assert result["mean_set_size"] == 0.0


def test_demo_runs_and_marks_data_as_synthetic():
    from ajrasakha.evaluation.crop_recommendation_reliability_demo import (
        run_demo,
    )

    result = run_demo()

    assert "Synthetic illustration only" in result["notice"]
    assert result["classification_metrics"]["n_samples"] == 6
    assert len(result["conformal"]["prediction_sets"]) == 6
