"""Differential testing CLI harness for Turf.js vs Shapely (GEOS) & GeographicLib."""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# Allow running directly via `python lab/diff_runner.py` from repo root
LAB_DIR = Path(__file__).resolve().parent
if str(LAB_DIR) not in sys.path:
    sys.path.insert(0, str(LAB_DIR))

from bridge import TurfBridge, TurfResult, encode_special
from generators import (
    TaggedCase,
    generate_area_cases,
    generate_buffer_cases,
    generate_contains_within_cases,
    generate_convex_cases,
    generate_destination_cases,
    generate_geodesic_pair_cases,
    generate_intersects_cases,
    generate_overlay_cases,
    generate_pip_cases,
    generate_robustness_cases,
    generate_simplify_cases,
)
from generators_ext import (
    generate_clean_coords_cases,
    generate_crosses_cases,
    generate_disjoint_cases,
    generate_kinks_cases,
    generate_line_intersect_cases,
    generate_overlap_cases,
    generate_point_to_line_dist_cases,
    generate_point_to_polygon_dist_cases,
    generate_touches_cases,
    generate_unkink_cases,
    generate_valid_cases,
)
from oracles import (
    EvalResult,
    Verdict,
    evaluate_area,
    evaluate_bearing,
    evaluate_binary_predicate,
    evaluate_buffer,
    evaluate_convex,
    evaluate_destination,
    evaluate_distance,
    evaluate_overlay,
    evaluate_pip,
    evaluate_robustness,
    evaluate_simplify,
)
from oracles_ext import (
    evaluate_boolean_valid,
    evaluate_clean_coords,
    evaluate_kinks,
    evaluate_line_intersect,
    evaluate_point_to_line_distance,
    evaluate_point_to_polygon_distance,
    evaluate_predicate_ext,
    evaluate_unkink_polygon,
)
from shrinker import shrink_payload

ROUND1_OPS = [
    "intersect",
    "union",
    "difference",
    "booleanPointInPolygon",
    "booleanContains",
    "booleanWithin",
    "booleanIntersects",
    "simplify",
    "convex",
    "buffer",
    "distance",
    "area",
    "bearing",
    "destination",
]

ROUND2_OPS = [
    "lineIntersect",
    "booleanDisjoint",
    "booleanTouches",
    "booleanOverlap",
    "booleanCrosses",
    "booleanValid",
    "kinks",
    "unkinkPolygon",
    "cleanCoords",
    "pointToLineDistance",
    "pointToPolygonDistance",
]

ALL_OPS = [*ROUND1_OPS, *ROUND2_OPS, "robustness"]


@dataclass
class OpReport:
    op: str
    total: int
    counts: dict[str, int]
    elapsed_ms: float
    records: list[dict[str, Any]]


def _make_cases(op: str, seed: int, count: int) -> list[TaggedCase]:
    if op in ("intersect", "union", "difference"):
        return generate_overlay_cases(seed + 101, count)
    if op == "booleanPointInPolygon":
        return generate_pip_cases(seed + 202, count)
    if op == "booleanContains":
        return generate_contains_within_cases(seed + 303, count)
    if op == "booleanWithin":
        base = generate_contains_within_cases(seed + 303, count)
        return [
            TaggedCase(
                case_id=c.case_id.replace("contains_", "within_"),
                category=c.category,
                payload={"geom1": c.payload["geom2"], "geom2": c.payload["geom1"]},
                tags=c.tags,
            )
            for c in base
        ]
    if op == "booleanIntersects":
        return generate_intersects_cases(seed + 404, count)
    if op == "booleanDisjoint":
        return generate_disjoint_cases(seed + 1201, count)
    if op == "booleanTouches":
        return generate_touches_cases(seed + 1301, count)
    if op == "booleanOverlap":
        return generate_overlap_cases(seed + 1401, count)
    if op == "booleanCrosses":
        return generate_crosses_cases(seed + 1501, count)
    if op == "booleanValid":
        return generate_valid_cases(seed + 1601, count)
    if op == "lineIntersect":
        return generate_line_intersect_cases(seed + 1701, count)
    if op == "kinks":
        return generate_kinks_cases(seed + 1801, count)
    if op == "unkinkPolygon":
        return generate_unkink_cases(seed + 1901, count)
    if op == "cleanCoords":
        return generate_clean_coords_cases(seed + 2001, count)
    if op == "simplify":
        return generate_simplify_cases(seed + 505, count)
    if op == "convex":
        return generate_convex_cases(seed + 606, count)
    if op == "buffer":
        return generate_buffer_cases(seed + 707, count)
    if op == "distance":
        return generate_geodesic_pair_cases(seed + 808, count)
    if op == "bearing":
        base = generate_geodesic_pair_cases(seed + 909, max(1, (count + 1) // 2))
        out: list[TaggedCase] = []
        for c in base:
            out.append(
                TaggedCase(
                    case_id=f"{c.case_id}_init",
                    category=f"{c.category}_init",
                    payload={
                        "start": c.payload["from"],
                        "end": c.payload["to"],
                        "final": False,
                    },
                    tags=(*c.tags, "initial"),
                )
            )
            out.append(
                TaggedCase(
                    case_id=f"{c.case_id}_final",
                    category=f"{c.category}_final",
                    payload={
                        "start": c.payload["from"],
                        "end": c.payload["to"],
                        "final": True,
                    },
                    tags=(*c.tags, "final"),
                )
            )
        return out[:count]
    if op == "destination":
        return generate_destination_cases(seed + 1010, count)
    if op == "area":
        return generate_area_cases(seed + 1111, count)
    if op == "pointToLineDistance":
        return generate_point_to_line_dist_cases(seed + 2101, count)
    if op == "pointToPolygonDistance":
        return generate_point_to_polygon_dist_cases(seed + 2201, count)
    if op == "robustness":
        return generate_robustness_cases()
    raise ValueError(f"Unknown op: {op}")


def _evaluate_one(
    op: str, case: TaggedCase, turf_res: TurfResult
) -> EvalResult:
    if op in ("intersect", "union", "difference"):
        return evaluate_overlay(op, case.payload, turf_res)
    if op == "booleanPointInPolygon":
        return evaluate_pip(case.payload, turf_res)
    if op in ("booleanContains", "booleanWithin", "booleanIntersects"):
        return evaluate_binary_predicate(op, case.payload, turf_res)
    if op in ("booleanDisjoint", "booleanTouches", "booleanOverlap", "booleanCrosses"):
        return evaluate_predicate_ext(op, case.payload, turf_res)
    if op == "booleanValid":
        return evaluate_boolean_valid(case.payload, case.tags, turf_res)
    if op == "lineIntersect":
        return evaluate_line_intersect(case.payload, turf_res)
    if op == "kinks":
        return evaluate_kinks(case.payload, turf_res)
    if op == "unkinkPolygon":
        return evaluate_unkink_polygon(case.payload, turf_res)
    if op == "cleanCoords":
        return evaluate_clean_coords(case.payload, turf_res)
    if op == "simplify":
        return evaluate_simplify(case.payload, turf_res)
    if op == "convex":
        return evaluate_convex(case.payload, turf_res)
    if op == "buffer":
        return evaluate_buffer(case.payload, turf_res)
    if op == "distance":
        return evaluate_distance(case.payload, turf_res)
    if op == "bearing":
        return evaluate_bearing(
            case.payload, turf_res, final=bool(case.payload.get("final", False))
        )
    if op == "destination":
        return evaluate_destination(case.payload, turf_res)
    if op == "area":
        return evaluate_area(case.payload, turf_res)
    if op == "pointToLineDistance":
        return evaluate_point_to_line_distance(case.payload, turf_res)
    if op == "pointToPolygonDistance":
        return evaluate_point_to_polygon_distance(case.payload, turf_res)
    if op == "robustness":
        return evaluate_robustness(
            str(case.payload["op"]), case.tags, turf_res
        )
    raise ValueError(f"Unknown op: {op}")


def _to_minimal_geojson(payload: dict[str, Any]) -> dict[str, Any]:
    """Package a shrunk payload into a single standard GeoJSON FeatureCollection for inspection."""
    features: list[dict[str, Any]] = []

    def add_geom(role: str, obj: Any) -> None:
        if not isinstance(obj, dict) or "type" not in obj:
            return
        t = obj["type"]
        if t == "FeatureCollection":
            for i, f in enumerate(obj.get("features", [])):
                feat = dict(f)
                props = dict(feat.get("properties") or {})
                props["_role"] = f"{role}[{i}]"
                feat["properties"] = props
                features.append(feat)
        elif t == "Feature":
            feat = dict(obj)
            props = dict(feat.get("properties") or {})
            props["_role"] = role
            feat["properties"] = props
            features.append(feat)
        else:
            features.append(
                {"type": "Feature", "properties": {"_role": role}, "geometry": obj}
            )

    extra_props = {
        k: v
        for k, v in payload.items()
        if not (isinstance(v, dict) and "type" in v)
    }
    for k, v in payload.items():
        if isinstance(v, dict) and "type" in v:
            add_geom(k, v)
    if features and extra_props:
        features[0]["properties"] = {**features[0].get("properties", {}), **extra_props}
    return {"type": "FeatureCollection", "features": features}


def run_op(
    bridge: TurfBridge,
    op: str,
    seed: int,
    count: int,
    do_shrink: bool = True,
    max_shrink_per_op: int = 12,
) -> OpReport:
    t0 = time.perf_counter()
    cases = _make_cases(op, seed, count)

    if op == "robustness":
        batch_items = [
            (str(c.payload["op"]), dict(c.payload["args"])) for c in cases
        ]
    else:
        batch_items = [(op, c.payload) for c in cases]

    results = bridge.call_batch(batch_items, chunk_size=50)
    counts: Counter[str] = Counter()
    records: list[dict[str, Any]] = []
    shrunk_categories: set[str] = set()
    shrunk_done = 0

    for case, turf_res in zip(cases, results):
        ev = _evaluate_one(op, case, turf_res)
        counts[ev.verdict.value] += 1

        if ev.verdict != Verdict.PASS:
            rec: dict[str, Any] = {
                "op": op,
                "case_id": case.case_id,
                "category": case.category,
                "tags": list(case.tags),
                "verdict": ev.verdict.value,
                "summary": ev.summary,
                "rationale": ev.rationale,
                "turf_summary": encode_special(ev.turf_summary),
                "oracle_summary": encode_special(ev.oracle_summary),
                "metrics": encode_special(ev.metrics),
                "payload": encode_special(case.payload),
            }

            if (
                do_shrink
                and ev.verdict == Verdict.SUSPECTED_TURF_BUG
                and op != "robustness"
                and shrunk_done < max_shrink_per_op
                and case.category not in shrunk_categories
            ):
                def still_fails(cand_payload: dict[str, Any]) -> bool:
                    cand_case = TaggedCase(
                        case_id=case.case_id,
                        category=case.category,
                        payload=cand_payload,
                        tags=case.tags,
                    )
                    r = bridge.call(op, cand_payload)
                    e2 = _evaluate_one(op, cand_case, r)
                    return e2.verdict == Verdict.SUSPECTED_TURF_BUG

                shrunk_payload, shrink_stats = shrink_payload(
                    case.payload, still_fails, max_checks=80
                )
                rec["shrunk_payload"] = encode_special(shrunk_payload)
                rec["shrink_stats"] = shrink_stats
                rec["minimal_geojson"] = encode_special(
                    _to_minimal_geojson(shrunk_payload)
                )
                shrunk_categories.add(case.category)
                shrunk_done += 1

            records.append(rec)

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return OpReport(
        op=op,
        total=len(cases),
        counts=dict(counts),
        elapsed_ms=elapsed_ms,
        records=records,
    )


def format_markdown_report(
    reports: list[OpReport],
    seed: int,
    count: int,
    bridge_info: dict[str, Any],
) -> str:
    lines: list[str] = []
    lines.append("# Turf.js Differential Testing Report")
    lines.append("")
    lines.append(
        f"- Seed: `{seed}` | Target cases/op: `{count}` | "
        f"Node: `{bridge_info.get('nodeVersion', 'unknown')}` | "
        f"Source mode: `{bridge_info.get('sourceMode', 'auto')}`"
    )
    lines.append("")
    lines.append("## Summary Table")
    lines.append("")
    lines.append(
        "| Operator | Total | PASS | SUSPECTED_TURF_BUG | EXPECTED_MODEL_DIFF | "
        "INVALID_INPUT_DIFF | ROBUSTNESS_ISSUE | ORACLE_LIMITATION | Time (ms) |"
    )
    lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for rep in reports:
        c = rep.counts
        lines.append(
            f"| `{rep.op}` | {rep.total} | {c.get('PASS', 0)} | "
            f"{c.get('SUSPECTED_TURF_BUG', 0)} | {c.get('EXPECTED_MODEL_DIFF', 0)} | "
            f"{c.get('INVALID_INPUT_DIFF', 0)} | {c.get('ROBUSTNESS_ISSUE', 0)} | "
            f"{c.get('ORACLE_LIMITATION', 0)} | {rep.elapsed_ms:.1f} |"
        )
    lines.append("")

    # Group Suspected Turf Bugs by (op, category) to keep reports crisp at high counts
    bugs = [
        rec
        for rep in reports
        for rec in rep.records
        if rec["verdict"] == Verdict.SUSPECTED_TURF_BUG.value
    ]
    grouped: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for b in bugs:
        grouped.setdefault((b["op"], b["category"]), []).append(b)

    lines.append(f"## Suspected Turf Bugs ({len(bugs)} hits across {len(grouped)} distinct categories)")
    lines.append("")
    if not grouped:
        lines.append("_None detected in this run._")
    else:
        for (op_name, cat), group in grouped.items():
            # Prefer a record that has been shrunk
            rep_rec = next((g for g in group if "minimal_geojson" in g), group[0])
            lines.append(
                f"### `{op_name}` — `{cat}` ({len(group)} hit{'s' if len(group) > 1 else ''}, e.g. `{rep_rec['case_id']}`)"
            )
            lines.append(f"- **Summary**: {rep_rec['summary']}")
            if rep_rec.get("rationale"):
                lines.append(f"- **Rationale**: {rep_rec['rationale']}")
            if rep_rec.get("shrink_stats"):
                st = rep_rec["shrink_stats"]
                lines.append(
                    f"- **Shrinking**: vertices `{st['orig_vertices']}` -> `{st['shrunk_vertices']}` "
                    f"({st['checks']} checks)"
                )
            sample = (
                rep_rec.get("minimal_geojson")
                or rep_rec.get("shrunk_payload")
                or rep_rec.get("payload")
            )
            lines.append("```json")
            lines.append(json.dumps(sample, separators=(",", ":")))
            lines.append("```")
            lines.append("")

    # Section: Robustness Issues
    robust = [
        rec
        for rep in reports
        for rec in rep.records
        if rec["verdict"] == Verdict.ROBUSTNESS_ISSUE.value
    ]
    lines.append(f"## Robustness Issues ({len(robust)})")
    lines.append("")
    for r in robust:
        lines.append(f"- **`{r['case_id']}`** ({r['category']}): {r['summary']}")
    lines.append("")

    # Section: Expected Model Differences
    model_diffs = [
        rec
        for rep in reports
        for rec in rep.records
        if rec["verdict"] == Verdict.EXPECTED_MODEL_DIFF.value
    ]
    lines.append(f"## Expected Model Differences ({len(model_diffs)})")
    lines.append("")
    by_op: dict[str, list[dict[str, Any]]] = {}
    for m in model_diffs:
        by_op.setdefault(m["op"], []).append(m)
    for op_name, items in by_op.items():
        lines.append(
            f"- **`{op_name}`** ({len(items)} cases): e.g. `{items[0]['case_id']}` — {items[0]['summary']}"
        )
    lines.append("")

    # Section: Invalid Input Diffs
    inv_diffs = [
        rec
        for rep in reports
        for rec in rep.records
        if rec["verdict"] == Verdict.INVALID_INPUT_DIFF.value
    ]
    lines.append(f"## Invalid Input Differences ({len(inv_diffs)})")
    lines.append("")
    inv_by_op: dict[str, list[dict[str, Any]]] = {}
    for item in inv_diffs:
        inv_by_op.setdefault(item["op"], []).append(item)
    for op_name, items in inv_by_op.items():
        lines.append(
            f"- **`{op_name}`** ({len(items)} cases): e.g. `{items[0]['case_id']}` — {items[0]['summary']}"
        )
    lines.append("")
    return "\n".join(lines)


def _resolve_ops(spec: str) -> list[str]:
    if spec == "all":
        return list(ALL_OPS)
    if spec == "round1":
        return list(ROUND1_OPS)
    if spec == "round2":
        return list(ROUND2_OPS)
    return [x.strip() for x in spec.split(",") if x.strip()]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Turf.js Differential Testing Runner")
    parser.add_argument(
        "--ops",
        default="all",
        help="Comma-separated ops, 'all', 'round1', or 'round2'",
    )
    parser.add_argument("--count", type=int, default=40, help="Cases per operator")
    parser.add_argument("--seed", type=int, default=20261128, help="Deterministic RNG seed")
    parser.add_argument(
        "--source",
        choices=["auto", "dist", "ts"],
        default="auto",
        help="Turf module loading mode",
    )
    parser.add_argument(
        "--no-shrink",
        action="store_true",
        help="Disable automatic minimal-repro shrinking",
    )
    parser.add_argument(
        "--out-dir",
        default=str(LAB_DIR / "artifacts" / "latest"),
        help="Directory to store report.md and divergences.jsonl",
    )
    args = parser.parse_args(argv)

    ops = _resolve_ops(args.ops)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    reports: list[OpReport] = []
    with TurfBridge(source_mode=args.source) as bridge:
        ping_info = bridge.ping()
        for op in ops:
            rep = run_op(
                bridge=bridge,
                op=op,
                seed=args.seed,
                count=args.count,
                do_shrink=not args.no_shrink,
            )
            reports.append(rep)
        loaded_info = bridge.info()
        ping_info["loadedSources"] = loaded_info.get("loadedSources", {})

    div_path = out_dir / "divergences.jsonl"
    with div_path.open("w", encoding="utf-8") as fh:
        for rep in reports:
            for rec in rep.records:
                fh.write(json.dumps(rec, allow_nan=False, separators=(",", ":")) + "\n")

    # Write deduplicated representative minimal repros (one per (op, category))
    repro_path = out_dir / "minimal_repros.jsonl"
    seen_repro_keys: set[tuple[str, str]] = set()
    with repro_path.open("w", encoding="utf-8") as fh:
        for rep in reports:
            for rec in rep.records:
                if rec["verdict"] == Verdict.SUSPECTED_TURF_BUG.value:
                    key = (rec["op"], rec["category"])
                    if key in seen_repro_keys:
                        continue
                    seen_repro_keys.add(key)
                    fh.write(
                        json.dumps(
                            {
                                "op": rec["op"],
                                "category": rec["category"],
                                "case_id": rec["case_id"],
                                "summary": rec["summary"],
                                "rationale": rec["rationale"],
                                "minimal_geojson": rec.get("minimal_geojson"),
                                "shrunk_payload": rec.get("shrunk_payload", rec["payload"]),
                            },
                            allow_nan=False,
                            separators=(",", ":"),
                        )
                        + "\n"
                    )

    report_md = format_markdown_report(reports, args.seed, args.count, ping_info)
    report_path = out_dir / "report.md"
    report_path.write_text(report_md, encoding="utf-8")

    print(f"Turf Differential Run (seed={args.seed}, count={args.count}, node={ping_info.get('nodeVersion')})")
    header = (
        f"{'Operator':<24} {'Tot':>4} {'PASS':>5} {'BUG':>5} {'MOD':>5} "
        f"{'INV':>5} {'ROB':>5} {'ORA':>5} {'ms':>8}"
    )
    print(header)
    print("-" * len(header))
    for rep in reports:
        c = rep.counts
        print(
            f"{rep.op:<24} {rep.total:>4} {c.get('PASS', 0):>5} "
            f"{c.get('SUSPECTED_TURF_BUG', 0):>5} {c.get('EXPECTED_MODEL_DIFF', 0):>5} "
            f"{c.get('INVALID_INPUT_DIFF', 0):>5} {c.get('ROBUSTNESS_ISSUE', 0):>5} "
            f"{c.get('ORACLE_LIMITATION', 0):>5} {rep.elapsed_ms:>8.1f}"
        )
    print(f"\nArtifacts written to: {out_dir}")
    print(f"  - {report_path}")
    print(f"  - {div_path}")
    print(f"  - {repro_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
