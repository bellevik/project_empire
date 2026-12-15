"""Measure four advisory task families with the existing worker in process."""

import argparse
from collections import Counter
import csv
import json
import math
import os
from pathlib import Path
import re
import resource
import sys
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "packages/intelligence-gateway/worker"))
sys.path.insert(0, str(ROOT / "packages/research"))
from decision_worker import decide
from triage import normalized_words

FAMILIES = {
    "logs": ("logs.severity", ("alert", "routine"), (0.90, "alert", 1.0, 500)),
    "research": ("research.relevance", ("irrelevant", "relevant"), (0.85, "relevant", 0.75, 1000)),
    "duplicate": ("research.duplicate", ("distinct", "duplicate"), (0.90, "duplicate", 0.75, 500)),
    "actions": ("actions.triage", ("automatic", "human_review"), (0.95, "human_review", 1.0, 500)),
}
MARGINS = (0.05, 0.15, 0.30, 0.50)
WORDS = re.compile(r"[^\W\d_]+", re.UNICODE)


def load_split(name):
    with (HERE / f"{name}.tsv").open() as stream:
        return list(csv.DictReader(stream, delimiter="\t"))


def spans(text, size=3):
    return {text[i:i + size] for i in range(len(text) - size + 1)}


def features(family, context):
    if family == "duplicate":
        left, right = (set(WORDS.findall(context[key].casefold())) for key in ("first", "second"))
        left_grams = spans(" ".join(sorted(left)))
        right_grams = spans(" ".join(sorted(right)))
        overlaps = (
            len(left & right) / max(1, len(left | right)),
            len(left & right) / max(1, min(len(left), len(right))),
            len(left_grams & right_grams) / max(1, len(left_grams | right_grams)),
        )
        return Counter(
            f"{metric}>={level}" for metric, overlap in enumerate(overlaps)
            for level in range(1, 11) if overlap >= level / 10
        ) + Counter(f"{metric}<={level}" for metric, overlap in enumerate(overlaps)
                    for level in range(10) if overlap <= level / 10)
    words = set(WORDS.findall(context["text"].casefold()))
    return Counter({gram: 1 for word in words for gram in spans(f"^{word}$")})


def context_for(row):
    family, text, structure = row["family"], row["context"], row["structure"]
    if structure == "long":
        text += " Synthetic fixture reference." * 70
    if family == "duplicate":
        first, second = text.split(" | ")
        return {"first": first, "second": second, "first_key": normalized_words(first),
                "second_key": normalized_words(second)}
    context = {"text": text}
    if family == "logs" and structure not in ("-", "long"):
        context["event"] = structure
    if family == "actions" and structure in ("true", "false"):
        context["requires_approval"] = structure == "true"
    if family == "research":
        # The existing triage path uses bounded normalized phrases as configured topic terms.
        terms = ("marketplace fees", "utbetalning", "betalningsavgifter", "refunds")
        normalized = f" {normalized_words(text)} "
        context["evidence_matches"] = any(f" {term} " in normalized for term in terms)
    return context


def request_for(row, reverse=False):
    task, labels, _ = FAMILIES[row["family"]]
    return {
        "request_id": "benchmark", "project_id": "synthetic", "schema_version": 1,
        "policy_version": 1, "deadline_ms": 2**53 - 1, "task_type": task,
        "context": context_for(row), "question": {"kind": "choice", "labels": [
            {"id": label, "definition": label} for label in (labels[::-1] if reverse else labels)
        ]},
    }


def norm(vector):
    return math.sqrt(sum(value**2 for value in vector.values()))


def fit(rows, family, provider):
    labels = FAMILIES[family][1]
    totals = {label: Counter() for label in labels}
    counts = Counter()
    for row in rows:
        counts[row["label"]] += 1
        totals[row["label"]].update(features(family, context_for(row)))
    vocabulary = set().union(*(vector.keys() for vector in totals.values()))
    denominators = {label: sum(vector.values()) + len(vocabulary) for label, vector in totals.items()}
    magnitudes = {label: norm(vector) for label, vector in totals.items()}

    def predict(context):
        vector = features(family, context)
        if provider == "centroid":
            magnitude = norm(vector)
            values = {
                label: 4 * sum(value * total.get(key, 0) for key, value in vector.items())
                / (magnitude * magnitudes[label] or 1)
                for label, total in totals.items()
            }
        else:
            known = {key: value for key, value in vector.items() if key in vocabulary}
            values = {
                label: math.log(counts[label] / len(rows)) + sum(
                    value * math.log((total.get(key, 0) + 1) / denominators[label])
                    for key, value in known.items()
                )
                for label, total in totals.items()
            }
        peak = max(values.values())
        weights = {label: math.exp(value - peak) for label, value in values.items()}
        return {label: weight / sum(weights.values()) for label, weight in weights.items()}

    return predict


def select(scores, margin):
    ranked = sorted(scores, key=scores.get, reverse=True)
    best, other = ranked
    if scores[best] == scores[other] or scores[best] - scores[other] < margin:
        return None
    return {"decision": best, "scores": scores}


def calibrate(rows, model):
    scored = [(row["label"], model(context_for(row))) for row in rows]
    known = sum(label != "abstain" for label, _ in scored)
    for margin in MARGINS:
        answered = [(label, result["decision"]) for label, scores in scored
                    if (result := select(scores, margin))]
        if len(answered) >= math.ceil(known / 2) and all(label == pred for label, pred in answered):
            return margin, True
    return MARGINS[-1], False


def assess(rows, replies, family, raw_scores):
    labels = FAMILIES[family][1]
    truth = [row["label"] for row in rows]
    predicted = [reply["decision"] for reply in replies]
    pairs = list(zip(truth, predicted))
    recall = {}
    f1 = []
    for label in labels:
        tp = pairs.count((label, label))
        actual = truth.count(label)
        called = predicted.count(label)
        recall[label] = tp / actual
        f1.append(2 * tp / (actual + called))
    answered = [(expected, pred) for expected, pred in pairs if pred is not None]
    ambiguous = truth.count("abstain")
    ambiguous_answers = sum(expected == "abstain" for expected, _ in answered)
    known = len(pairs) - ambiguous
    metrics = {
        "samples": len(pairs), "classifications": len(answered),
        "macro_f1": sum(f1) / len(f1), "recall": recall,
        "known_coverage": (len(answered) - ambiguous_answers) / known,
        "ambiguity_answers": ambiguous_answers, "ambiguity_samples": ambiguous,
        "selective_error": sum(expected != pred for expected, pred in answered) / len(answered) if answered else None,
        "invalid_outputs": sum(reply["validation_status"] != "valid" for reply in replies),
    }
    scored = [(expected, scores) for expected, scores in zip(truth, raw_scores)
              if expected != "abstain" and scores]
    if scored:
        metrics["scored_known"] = len(scored)
        metrics["brier"] = sum((scores[labels[1]] - (expected == labels[1])) ** 2
                               for expected, scores in scored) / len(scored)
        bins = [[] for _ in range(5)]
        for expected, scores in scored:
            label = max(scores, key=scores.get)
            confidence = scores[label]
            bins[min(4, int(confidence * 5))].append((confidence, expected == label))
        metrics["ece"] = sum(abs(sum(confidence - correct for confidence, correct in group))
                             for group in bins) / len(scored)
    return metrics


def prohibit_network(event, _args):
    if event.startswith("socket.") or event in ("subprocess.Popen", "os.system", "os.posix_spawn"):
        raise PermissionError("benchmark subprocess network and process isolation")


def policy_checks(held):
    request = request_for(held[0])
    ran = False

    def unexpected(_request):
        nonlocal ran
        ran = True

    response = decide({**request, "task_type": "unknown.benchmark"}, unexpected)
    assert response["reason"] == "unsupported_task" and not ran
    response = decide(request, lambda _: {"decision": "publish", "scores": {"publish": 1}})
    assert response["reason"] == "invalid_provider_output" and response["decision"] is None
    response = decide(request, lambda _: {"decision": "alert", "scores": {"alert": float("nan"), "routine": 0}})
    assert response["reason"] == "invalid_provider_output" and response["decision"] is None
    try:
        sys.audit("socket.connect", None, ("invalid.example", 1))
    except PermissionError:
        pass
    else:
        raise AssertionError("network audit hook did not deny connect")


def percentile(samples, ratio):
    return sorted(samples)[math.ceil(len(samples) * ratio) - 1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", choices=("rules", "majority", "nb", "centroid"), required=True)
    parser.add_argument("--turns", type=int, default=12000)
    parser.add_argument("--min-nice", type=int, default=0)
    args = parser.parse_args()
    if args.turns < 40:
        parser.error("--turns must be at least 40")
    nice = os.getpriority(os.PRIO_PROCESS, 0)
    if nice < args.min_nice:
        parser.error(f"process niceness {nice} is below required {args.min_nice}")
    provider = args.provider
    development, calibration, held = (load_split(split) for split in ("development", "calibration", "held-out"))
    contexts = [{normalized_words(row["context"]) for row in split}
                for split in (development, calibration, held)]
    assert len(set.union(*contexts)) == sum(map(len, contexts))
    sys.addaudithook(prohibit_network)
    policy_checks(held)

    init_started = time.perf_counter_ns()
    report = {}
    workload = []
    fit_ms = 0.0
    for family, (_, labels, requirements) in FAMILIES.items():
        training = [row for row in development if row["family"] == family]
        tuning = [row for row in calibration if row["family"] == family]
        test = [row for row in held if row["family"] == family]
        decision_provider = None
        model = None
        calibration_result = {}
        if provider == "majority":
            count = Counter(row["label"] for row in training)
            winner = max(labels, key=count.get)
            decision_provider = lambda _, label=winner, options=labels: {
                "decision": label, "scores": {name: float(name == label) for name in options},
            }
        elif provider != "rules":
            fit_started = time.perf_counter_ns()
            model = fit(training, family, provider)
            fit_ms += (time.perf_counter_ns() - fit_started) / 1e6
            margin, success = calibrate(tuning, model)
            calibration_result = {"margin": margin, "success": success}
            decision_provider = lambda req, predict=model, threshold=margin: select(predict(req.context), threshold)

        invoke = decide if decision_provider is None else (
            lambda request, classify=decision_provider: decide(request, classify)
        )
        replies = []
        raw = []
        for row in test:
            request = request_for(row)
            result = invoke(request)
            swapped = invoke(request_for(row, reverse=True))
            assert (result["decision"], result["scores"], result["validation_status"]) == (
                swapped["decision"], swapped["scores"], swapped["validation_status"]
            )
            replies.append(result)
            raw.append(model(request["context"]) if model else result["scores"] if provider == "rules" else {})
            workload.append((family, invoke, request))
        minimum_f1, priority, minimum_recall, maximum_p95 = requirements
        report[family] = {
            **assess(test, replies, family, raw), "calibration": calibration_result,
            "thresholds": {"macro_f1": minimum_f1, "priority_class": priority,
                           "priority_recall": minimum_recall, "p95_ms": maximum_p95},
        }

    startup_ms = (time.perf_counter_ns() - init_started) / 1e6
    elapsed = {family: [] for family in FAMILIES}
    before_cpu, before_wall = time.process_time_ns(), time.perf_counter_ns()
    for index in range(args.turns):
        family, invoke, request = workload[index % len(workload)]
        started = time.perf_counter_ns()
        invoke(request)
        elapsed[family].append((time.perf_counter_ns() - started) / 1e6)
    cpu = (time.process_time_ns() - before_cpu) / 1e9
    wall = (time.perf_counter_ns() - before_wall) / 1e9
    print(json.dumps({
        "provider": provider, "turns": args.turns, "nice": nice, "fit_ms": fit_ms,
        "setup_and_first_pass_ms": startup_ms,
        "cpu_seconds": cpu, "cpu_microseconds_per_turn": cpu * 1e6 / args.turns,
        "wall_seconds": wall, "turns_per_second": args.turns / wall,
        "peak_rss_mib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024**2 if sys.platform == "darwin" else 1024),
        "families": {family: {**metrics, "p50_ms": percentile(elapsed[family], .50),
                              "p95_ms": percentile(elapsed[family], .95)}
                     for family, metrics in report.items()},
    }, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
