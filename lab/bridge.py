"""Persistent Node.js NDJSON bridge for invoking Turf.js functions from Python."""

from __future__ import annotations

import json
import math
import queue
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any

LAB_DIR = Path(__file__).resolve().parent
REPO_ROOT = LAB_DIR.parent
BRIDGE_SCRIPT = LAB_DIR / "turf_bridge.mjs"
TSX_LOADER = REPO_ROOT / "packages" / "turf" / "node_modules" / "tsx" / "dist" / "loader.mjs"


class _UndefinedSentinel:
    """Distinguishes JavaScript `undefined` from JSON `null` (`None`)."""

    def __repr__(self) -> str:
        return "UNDEFINED"


UNDEFINED = _UndefinedSentinel()


@dataclass(frozen=True)
class TurfResult:
    ok: bool
    result: Any = None
    error_type: str | None = None
    error: str | None = None


def encode_special(value: Any) -> Any:
    """Encode non-finite floats and UNDEFINED into strict JSON-safe sentinels."""
    if value is UNDEFINED:
        return {"$undef": True}
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return value
    if isinstance(value, float):
        if math.isnan(value):
            return {"$num": "NaN"}
        if math.isinf(value):
            return {"$num": "Infinity" if value > 0 else "-Infinity"}
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, list):
        return [encode_special(v) for v in value]
    if isinstance(value, tuple):
        return [encode_special(v) for v in value]
    if isinstance(value, dict):
        return {str(k): encode_special(v) for k, v in value.items()}
    raise TypeError(f"Unsupported payload type for Turf bridge: {type(value)!r}")


def decode_special(value: Any) -> Any:
    """Decode sentinel objects back into Python float('nan')/inf/UNDEFINED."""
    if isinstance(value, list):
        return [decode_special(v) for v in value]
    if isinstance(value, dict):
        if len(value) == 1 and "$num" in value:
            tag = value["$num"]
            if tag == "NaN":
                return float("nan")
            if tag == "Infinity":
                return float("inf")
            if tag == "-Infinity":
                return float("-inf")
        if len(value) == 1 and value.get("$undef") is True:
            return UNDEFINED
        return {k: decode_special(v) for k, v in value.items()}
    return value


class TurfBridge:
    """Manages a single long-lived Node worker process communicating over NDJSON."""

    def __init__(
        self,
        source_mode: str = "auto",
        timeout_s: float = 15.0,
        node_executable: str = "node",
    ) -> None:
        if source_mode not in ("auto", "dist", "ts"):
            raise ValueError(f"Invalid source_mode: {source_mode!r}")
        self.source_mode = source_mode
        self.timeout_s = timeout_s
        self.node_executable = node_executable
        self._proc: subprocess.Popen[str] | None = None
        self._lines: queue.Queue[str | None] = queue.Queue()
        self._stderr_chunks: list[str] = []
        self._reader_thread: threading.Thread | None = None
        self._stderr_thread: threading.Thread | None = None
        self._next_id = 1

    def start(self) -> None:
        if self._proc is not None and self._proc.poll() is None:
            return
        lines_q: queue.Queue[str | None] = queue.Queue()
        stderr_buf: list[str] = []
        self._lines = lines_q
        self._stderr_chunks = stderr_buf

        cmd = [self.node_executable]
        if self.source_mode == "ts":
            if not TSX_LOADER.exists():
                raise FileNotFoundError(
                    f"tsx loader not found at {TSX_LOADER}; run pnpm install first or use --source=dist"
                )
            cmd.extend(["--import", TSX_LOADER.as_uri()])
        cmd.extend([str(BRIDGE_SCRIPT), f"--source={self.source_mode}"])

        proc = subprocess.Popen(
            cmd,
            cwd=str(REPO_ROOT),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        assert proc.stdout is not None and proc.stderr is not None
        self._proc = proc

        self._reader_thread = threading.Thread(
            target=self._stdout_reader,
            args=(proc.stdout, lines_q),
            daemon=True,
        )
        self._stderr_thread = threading.Thread(
            target=self._stderr_reader,
            args=(proc.stderr, stderr_buf),
            daemon=True,
        )
        self._reader_thread.start()
        self._stderr_thread.start()

    @staticmethod
    def _stdout_reader(
        stream: IO[str], lines_q: queue.Queue[str | None]
    ) -> None:
        try:
            for line in stream:
                lines_q.put(line)
        except ValueError:
            pass
        finally:
            lines_q.put(None)

    @staticmethod
    def _stderr_reader(stream: IO[str], stderr_buf: list[str]) -> None:
        try:
            for line in stream:
                stderr_buf.append(line)
        except ValueError:
            pass

    def close(self) -> None:
        proc = self._proc
        reader_thread = self._reader_thread
        stderr_thread = self._stderr_thread
        self._proc = None
        self._reader_thread = None
        self._stderr_thread = None
        if proc is None:
            return
        try:
            if proc.stdin is not None and not proc.stdin.closed:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=3.0)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=2.0)
        if reader_thread is not None and reader_thread.is_alive():
            reader_thread.join(timeout=1.5)
        if stderr_thread is not None and stderr_thread.is_alive():
            stderr_thread.join(timeout=1.5)

    def restart(self) -> None:
        self.close()
        self.start()

    def __enter__(self) -> TurfBridge:
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def _send(self, payload: dict[str, Any], timeout_s: float | None = None) -> dict[str, Any]:
        self.start()
        assert self._proc is not None and self._proc.stdin is not None
        req_id = self._next_id
        self._next_id += 1
        req = {"id": req_id, **payload}
        line_out = json.dumps(req, allow_nan=False, separators=(",", ":")) + "\n"
        try:
            self._proc.stdin.write(line_out)
            self._proc.stdin.flush()
        except OSError as exc:
            stderr_text = "".join(self._stderr_chunks[-20:])
            self.restart()
            raise RuntimeError(
                f"Turf bridge write failed: {exc}; stderr={stderr_text!r}"
            ) from exc

        wait_s = self.timeout_s if timeout_s is None else timeout_s
        try:
            raw = self._lines.get(timeout=wait_s)
        except queue.Empty as exc:
            self.restart()
            raise TimeoutError(
                f"Turf bridge timed out after {wait_s:.1f}s on request id={req_id}"
            ) from exc

        if raw is None:
            stderr_text = "".join(self._stderr_chunks[-20:])
            self.restart()
            raise RuntimeError(
                f"Turf bridge exited unexpectedly; stderr={stderr_text!r}"
            )

        resp: dict[str, Any] = json.loads(raw)
        if resp.get("id") != req_id:
            self.restart()
            raise RuntimeError(
                f"Turf bridge desynchronized: expected id={req_id}, got {resp.get('id')}"
            )
        return resp

    def ping(self) -> dict[str, Any]:
        resp = self._send({"ping": True})
        if not resp.get("ok"):
            raise RuntimeError(f"Bridge ping failed: {resp}")
        return dict(resp["result"])

    def info(self) -> dict[str, Any]:
        resp = self._send({"info": True})
        if not resp.get("ok"):
            raise RuntimeError(f"Bridge info failed: {resp}")
        return dict(resp["result"])

    def call(self, op: str, args: dict[str, Any], timeout_s: float | None = None) -> TurfResult:
        try:
            resp = self._send(
                {"op": op, "args": encode_special(args)},
                timeout_s=timeout_s,
            )
        except TimeoutError as exc:
            return TurfResult(ok=False, error_type="TimeoutError", error=str(exc))
        if resp.get("ok"):
            return TurfResult(ok=True, result=decode_special(resp.get("result")))
        return TurfResult(
            ok=False,
            error_type=resp.get("errorType"),
            error=resp.get("error"),
        )

    def call_batch(
        self,
        items: list[tuple[str, dict[str, Any]]],
        chunk_size: int = 50,
    ) -> list[TurfResult]:
        """Execute many calls in batched NDJSON chunks; falls back per-item on timeout."""
        out: list[TurfResult] = []
        for start in range(0, len(items), chunk_size):
            chunk = items[start : start + chunk_size]
            encoded = [
                {"op": op, "args": encode_special(args)} for op, args in chunk
            ]
            try:
                resp = self._send(
                    {"batch": encoded},
                    timeout_s=max(self.timeout_s, len(chunk) * 1.0),
                )
            except TimeoutError:
                # Isolate whichever single item timed out
                for op, args in chunk:
                    out.append(self.call(op, args, timeout_s=min(self.timeout_s, 5.0)))
                continue

            if not resp.get("ok"):
                raise RuntimeError(f"Batch call error: {resp}")
            for item_resp in resp["results"]:
                if item_resp.get("ok"):
                    out.append(
                        TurfResult(
                            ok=True,
                            result=decode_special(item_resp.get("result")),
                        )
                    )
                else:
                    out.append(
                        TurfResult(
                            ok=False,
                            error_type=item_resp.get("errorType"),
                            error=item_resp.get("error"),
                        )
                    )
        return out
