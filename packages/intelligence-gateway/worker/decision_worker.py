"""Local JSON Lines worker for advisory, deterministic decisions."""

import hashlib
import json
import math
import os
import re
import sys
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Callable, Literal, TypedDict

SCHEMA_VERSION = 1
POLICY_VERSION = 1
RULES_VERSION = "1"
MAX_FRAME_BYTES = 16_384
MAX_CONTEXT_BYTES = 4_096

IDENTIFIER = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}")
REQUEST_FIELDS = {
    "request_id", "project_id", "task_type", "schema_version",
    "policy_version", "context", "question", "deadline_ms",
}


class InvalidRequest(ValueError):
    pass


@dataclass(frozen=True)
class Question:
    kind: Literal["choice", "boolean", "ordinal"]
    labels: tuple[str, ...]


@dataclass(frozen=True)
class Request:
    request_id: str
    task_type: str
    context: dict
    question: Question
    deadline_ms: int


class ProviderDecision(TypedDict):
    decision: str
    scores: dict[str, float]


Provider = Callable[[Request], object]


def parse_question(value: object) -> Question:
    if not isinstance(value, dict) or set(value) != {"kind", "labels"}:
        raise InvalidRequest
    kind, entries = value["kind"], value["labels"]
    if kind not in ("choice", "boolean", "ordinal") or not isinstance(entries, list):
        raise InvalidRequest
    if not 2 <= len(entries) <= 8:
        raise InvalidRequest

    labels = []
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"id", "definition"}:
            raise InvalidRequest
        label, definition = entry["id"], entry["definition"]
        if not isinstance(label, str) or not IDENTIFIER.fullmatch(label):
            raise InvalidRequest
        if not isinstance(definition, str) or not definition.strip() or len(definition) > 256:
            raise InvalidRequest
        labels.append(label)

    if len(set(labels)) != len(labels):
        raise InvalidRequest
    if kind == "boolean" and set(labels) != {"true", "false"}:
        raise InvalidRequest
    return Question(kind, tuple(labels))


def parse_request(value: object) -> Request:
    if not isinstance(value, dict) or set(value) != REQUEST_FIELDS:
        raise InvalidRequest
    for field in ("request_id", "project_id", "task_type"):
        raw_id = value[field]
        if not isinstance(raw_id, str) or not IDENTIFIER.fullmatch(raw_id):
            raise InvalidRequest
    for field, version in (("schema_version", SCHEMA_VERSION), ("policy_version", POLICY_VERSION)):
        if type(value[field]) is not int or value[field] != version:
            raise InvalidRequest
    if type(value["deadline_ms"]) is not int or not 0 < value["deadline_ms"] <= 2**53 - 1:
        raise InvalidRequest

    context = value["context"]
    if not isinstance(context, dict) or any(
        field in context for field in ("project_id", "request_id", "task_type", "policy_version")
    ):
        raise InvalidRequest
    if len(json.dumps(context, ensure_ascii=True, separators=(",", ":"), allow_nan=False)) > MAX_CONTEXT_BYTES:
        raise InvalidRequest
    return Request(
        value["request_id"], value["task_type"], context,
        parse_question(value["question"]), value["deadline_ms"],
    )


def log_severity(context: dict) -> str | None:
    event = context.get("event")
    if event in ("backup_overdue", "core_request_failed", "core_readiness_failed", "idle_connection_failed"):
        return "alert"
    if event in ("backup_verified", "heartbeat_ok"):
        return "routine"
    return None


def research_relevance(context: dict) -> str | None:
    evidence_matches = context.get("evidence_matches")
    if type(evidence_matches) is bool:
        return "relevant" if evidence_matches else "irrelevant"
    return None


def duplicate_detection(context: dict) -> str | None:
    first = context.get("first_key")
    second = context.get("second_key")
    # Distinct exact keys do not establish that the concepts differ.
    if isinstance(first, str) and first and first == second:
        return "duplicate"
    return None


def action_triage(context: dict) -> str | None:
    if context.get("requires_approval") is True:
        return "human_review"
    return None


RULES = {
    "logs.severity": (log_severity, ("routine", "alert")),
    "research.relevance": (research_relevance, ("irrelevant", "relevant")),
    "research.duplicate": (duplicate_detection, ("distinct", "duplicate")),
    "actions.triage": (action_triage, ("automatic", "human_review")),
}


def classify_with_rules(request: Request) -> ProviderDecision | None:
    classify, labels = RULES[request.task_type]
    question = request.question
    if question.kind == "boolean":
        if request.task_type != "research.duplicate":
            return None
    elif question.kind == "ordinal":
        if request.task_type != "logs.severity" or question.labels != labels:
            return None
    elif set(question.labels) != set(labels):
        return None

    decision = classify(request.context)
    if decision is None:
        return None
    if question.kind == "boolean":
        decision = "true" if decision == "duplicate" else "false"
    return {"decision": decision, "scores": {label: float(label == decision) for label in question.labels}}


def valid_provider_decision(result: object, labels: tuple[str, ...]) -> bool:
    if not isinstance(result, dict) or set(result) != {"decision", "scores"}:
        return False

    decision, scores = result["decision"], result["scores"]
    if not isinstance(decision, str) or decision not in labels:
        return False
    if not isinstance(scores, dict) or set(scores) != set(labels):
        return False
    if any(type(score) not in (int, float) or not 0 <= score <= 1 for score in scores.values()):
        return False
    return math.isclose(sum(scores.values()), 1, rel_tol=0, abs_tol=1e-9) and all(
        scores[label] < scores[decision] for label in labels if label != decision
    )


def response(started: int, reason: str, *, request_id: str | None = None,
             result: ProviderDecision | None = None, provider_ran: bool = False,
             validation_status: str = "valid") -> dict:
    status = "decision" if result else "abstain"
    if validation_status == "invalid_request":
        status = "rejected"
    return {
        "schema_version": SCHEMA_VERSION,
        "policy_version": POLICY_VERSION,
        "request_id": request_id,
        "status": status,
        "decision": result["decision"] if result else None,
        "scores": result["scores"].copy() if result else {},
        "score_semantics": "raw" if result else None,
        "model": "rules" if provider_ran else None,
        "model_version": RULES_VERSION if provider_ran else None,
        "calibration_version": None,
        "latency_ms": (time.monotonic_ns() - started) / 1_000_000,
        "route": "rules" if provider_ran else None,
        "validation_status": validation_status,
        "reason": reason,
    }


def decide(value: object, provider: Provider = classify_with_rules) -> dict:
    started = time.monotonic_ns()
    try:
        request = parse_request(value)
    except (ValueError, RecursionError):
        return response(started, "invalid_request", validation_status="invalid_request")

    if request.deadline_ms <= time.time_ns() // 1_000_000:
        return response(started, "deadline_exceeded", request_id=request.request_id)
    if request.task_type not in RULES:
        return response(started, "unsupported_task", request_id=request.request_id)

    try:
        result = provider(request)
    except Exception:
        return response(started, "provider_error", request_id=request.request_id, provider_ran=True,
                        validation_status="provider_error")

    if request.deadline_ms <= time.time_ns() // 1_000_000:
        return response(started, "deadline_exceeded", request_id=request.request_id, provider_ran=True)
    if result is None:
        return response(started, "insufficient_evidence", request_id=request.request_id, provider_ran=True)
    if not valid_provider_decision(result, request.question.labels):
        return response(started, "invalid_provider_output", request_id=request.request_id, provider_ran=True,
                        validation_status="invalid_provider_output")
    return response(started, "classified", request_id=request.request_id, result=result, provider_ran=True)


def reject_json_constant(value: str) -> None:
    raise ValueError(f"Invalid JSON constant: {value}")


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON field")
        result[key] = value
    return result


def host_busy() -> bool:
    try:
        return os.getloadavg()[0] >= (os.cpu_count() or 1)
    except OSError:
        return True


class RulesGateway:
    """Local advisory gateway with a bounded cache for one trusted project scope."""

    def __init__(self, project_id: str, *, pressure: Callable[[], bool] = host_busy,
                 provider: Provider = classify_with_rules):
        if not IDENTIFIER.fullmatch(project_id):
            raise ValueError("Invalid gateway scope")
        self.project_id = project_id
        self.pressure = pressure
        self.provider = provider
        self.cache: OrderedDict[str, ProviderDecision] = OrderedDict()

    def evaluate(self, value: object) -> dict:
        started = time.monotonic_ns()
        try:
            request = parse_request(value)
        except (ValueError, RecursionError):
            return response(started, "invalid_request", validation_status="invalid_request")
        if value["project_id"] != self.project_id:
            return response(started, "scope_denied", validation_status="invalid_request")

        supported = request.task_type in RULES
        cache_hit = False
        if request.deadline_ms <= time.time_ns() // 1_000_000:
            reply = response(started, "deadline_exceeded", request_id=request.request_id)
        elif not supported:
            reply = response(started, "unsupported_task", request_id=request.request_id)
        elif self.pressure() is not False:
            reply = response(started, "resource_pressure", request_id=request.request_id)
        else:
            normalized = [
                self.project_id, request.task_type, SCHEMA_VERSION, POLICY_VERSION,
                "rules", RULES_VERSION, value["question"], request.context,
            ]
            fingerprint = hashlib.sha256(json.dumps(
                normalized, sort_keys=True, separators=(",", ":"), ensure_ascii=True,
            ).encode()).hexdigest()
            cached = self.cache.get(fingerprint)
            cache_hit = cached is not None
            reply = decide(value, self.provider if cached is None else lambda _: cached)
            if reply["status"] == "decision":
                # Only exact rules evidence is eligible. A valid distribution alone is insufficient.
                result = {"decision": reply["decision"], "scores": reply["scores"]}
                if not cache_hit and self.provider is not classify_with_rules and classify_with_rules(request) != result:
                    reply = response(started, "unverified_rules_output", request_id=request.request_id,
                                     provider_ran=True, validation_status="invalid_provider_output")
                else:
                    self.cache[fingerprint] = {"decision": result["decision"], "scores": result["scores"].copy()}
                    self.cache.move_to_end(fingerprint)
                    if len(self.cache) > 128:
                        self.cache.popitem(last=False)

        reply["audit"] = {
            "task_type": request.task_type if supported else None,
            "selected_provider": reply["route"],
            "outcome": "accepted" if reply["status"] == "decision" else "defer",
            "reason": reply["reason"],
            "cache_hit": cache_hit,
            "cost_sek_minor": 0,
        }
        return reply


def serve(evaluate: Callable[[object], dict] = decide) -> None:
    stream = sys.stdin.buffer
    while frame := stream.readline(MAX_FRAME_BYTES + 1):
        started = time.monotonic_ns()
        if len(frame) > MAX_FRAME_BYTES:
            while frame and not frame.endswith(b"\n"):
                frame = stream.readline(MAX_FRAME_BYTES + 1)
            reply = response(started, "frame_too_large", validation_status="invalid_request")
        else:
            try:
                value = json.loads(frame.decode("utf-8"), parse_constant=reject_json_constant,
                                   object_pairs_hook=unique_object)
            except (ValueError, RecursionError):
                reply = response(started, "invalid_json", validation_status="invalid_request")
            else:
                reply = evaluate(value)
        print(json.dumps(reply, allow_nan=False, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--gateway":
        serve(RulesGateway(sys.argv[2]).evaluate)
    elif len(sys.argv) == 1:
        serve()
    else:
        sys.exit("Usage: decision_worker.py [--gateway PROJECT_ID]")
