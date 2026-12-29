#!/usr/bin/env python3
"""Build the examples, run their Hurl tests through Dash, and serve them locally."""

import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import URLError
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
DASH = HERE.parent / "dashboard"
HOST = "127.0.0.1"
# Directory, test, dashboard page, guest path, build flags. Each uses two ports.
APPS = [
    ("composition", "checkout", "/app?component=checkout&panel=dependencies", "/3", ["--skip-generate-wits"]),
    ("targets", "quotes", "/app?component=pricing&panel=targets", "/tea", ["--skip-target-checks"]),
    ("orders", "orders", "/app?view=traffic", "/orders", ["--skip-generate-wits", "--skip-target-checks"]),
]
MULTI_TRIGGER = ("multi-trigger", "inbox", "/app?view=traffic", "/latest", [])


def request(url, data=None):
    body = json.dumps(data).encode() if data is not None else None
    headers = {"Content-Type": "application/json"} if body else {}
    with urlopen(Request(url, body, headers), timeout=20) as response:
        return json.load(response)


def wait_for(check, description):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if result := check():
            return result
        time.sleep(0.15)
    raise RuntimeError(f"Timed out waiting for {description}")


def ready(child, dash):
    if child.poll() is not None:
        raise RuntimeError(f"Dashboard exited at {dash}")
    try:
        app = request(dash + "/api/app")
    except URLError as error:
        if isinstance(error.reason, ConnectionRefusedError):
            return None
        raise
    if app["status"] in ("error", "stopped"):
        raise RuntimeError(f"{dash} Spin stopped: {app['error']}")
    if app["status"] == "running":
        return app


def handlers(dash, trace):
    spans = [s for s in request(dash + "/api/traces") if s["traceId"] == trace]
    if any(s["name"].startswith("execute_wasm_component ") for s in spans):
        return spans


def run_test(name, test, dash):
    result = request(dash + "/api/hurl-run", {"path": f"tests/{test}.hurl"})
    if not result["success"]:
        raise RuntimeError(result["output"])
    trace = result["traceId"]
    wait_for(lambda: handlers(dash, trace), f"{name} Hurl trace")
    print(f"  Hurl passed  {dash}/traces?trace={trace}", flush=True)


def verify(name, test, app, dash):
    run_test(name, test, dash)
    if name == "composition":
        shape = request(dash + "/api/wasm?component=checkout&dependency=shop%3Acart%2Fpricing")
        exports = {item["name"] for item in shape["exports"]}
        if shape["status"] != "tool-unavailable" and "shop:cart/pricing" not in exports:
            raise RuntimeError(f"Could not inspect pricing: {shape['status']}")
    elif name == "targets" and not app.get("targets"):
        raise RuntimeError("Missing application targets")
    elif name == "orders":
        run_test(name, "discount", dash)
        tables = request(dash + "/api/sqlite/db?label=default")["tables"]
        counts = {table["name"]: table["rowCount"] for table in tables}
        keys = request(dash + "/api/kv/stores/default/keys")["keys"]
        if "latest-receipt" not in keys or any(counts.get(t, 0) < 3 for t in ("menu", "recipes", "orders")):
            raise RuntimeError("Missing receipt or café data")
        print(f"  SQLite orders  {dash}/sqlite?table=orders", flush=True)


def verify_delivery(port, guest, dash, app):
    if {t["type"] for t in app["triggers"]} != {"http", "redis"}:
        raise RuntimeError("Expected HTTP and Redis triggers")
    message = "Hello from Redis"

    def publish():
        result = subprocess.check_output(
            ["redis-cli", "-h", HOST, "-p", str(port), "--raw", "PUBLISH", "dash.messages", message],
            text=True,
        )
        return result.strip() == "1"

    def delivered():
        with urlopen(guest + "/latest", timeout=5) as response:
            return response.read().decode() == message

    # The HTTP listener can be ready before the subscriber has connected.
    wait_for(publish, "Redis subscriber")
    wait_for(delivered, "message at GET /latest")
    if "latest" not in request(dash + "/api/kv/stores/default/keys")["keys"]:
        raise RuntimeError("Missing latest key in KV Explorer")
    print(f"  Redis → KV → HTTP passed  {guest}/latest", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="stop after verification")
    parser.add_argument("--multi-trigger", action="store_true", help="run the HTTP and Redis example with a temporary Redis server")
    parser.add_argument("--base-port", type=int, default=19300, help="first port for local previews")
    args = parser.parse_args()
    spin = shutil.which(os.environ.get("SPIN_BIN_PATH") or "spin")
    if not spin or not DASH.is_file() or not shutil.which("hurl"):
        parser.error("Build ./dashboard and install Spin and Hurl first.")
    if args.multi_trigger and not (shutil.which("redis-server") and shutil.which("redis-cli")):
        parser.error("Install redis-server and redis-cli for the multi-trigger example.")
    apps = [MULTI_TRIGGER] if args.multi_trigger else APPS
    port_count = 2 * len(apps) + int(args.multi_trigger)
    max_base = 65536 - port_count
    if not 1 <= args.base_port <= max_base:
        parser.error(f"Choose a base port between 1 and {max_base}.")
    for port in range(args.base_port, args.base_port + port_count):
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind((HOST, port))
            except OSError as error:
                parser.error(f"Cannot bind {HOST}:{port} ({error}). Try a different --base-port.")

    spin = os.path.abspath(spin)
    os.environ["SPIN_BIN_PATH"] = spin
    subprocess.run([spin, "--version"], check=True)
    for name, _, _, _, flags in apps:
        subprocess.run([spin, "build", *flags], cwd=HERE / name, check=True)

    children = []
    with tempfile.TemporaryDirectory(prefix="dash-preview-") as temp:
        try:
            extra = []
            if args.multi_trigger:
                redis_port = args.base_port + 2
                redis = subprocess.Popen(
                    ["redis-server", "--bind", HOST, "--port", str(redis_port), "--save", "", "--appendonly", "no"],
                    cwd=temp, stdout=subprocess.DEVNULL,
                )
                children.append(redis)

                def redis_ready():
                    if redis.poll() is not None:
                        raise RuntimeError("Redis exited before it was ready")
                    with socket.socket() as sock:
                        return sock.connect_ex((HOST, redis_port)) == 0

                wait_for(redis_ready, "temporary Redis server")
                extra = ["--variable", f"redis_url=redis://{HOST}:{redis_port}", "--state-dir", temp]
                print(f"  Redis  {HOST}:{redis_port}  channel dash.messages", flush=True)
            for index, (name, test, page, path, _) in enumerate(apps):
                port = args.base_port + index * 2
                guest, dash = f"http://{HOST}:{port}", f"http://{HOST}:{port + 1}"
                command = [DASH, "-f", name, "--no-open", "--bind", HOST, "--port", str(port + 1),
                           "--otel-port", "0", "--listen", f"{HOST}:{port}", *extra]
                child = subprocess.Popen(command, cwd=HERE,
                                         stdout=subprocess.DEVNULL, start_new_session=True)
                children.append(child)
                app = wait_for(lambda: ready(child, dash), name)
                print(f"{name}  {dash}{page}  {guest}{path}", flush=True)
                if args.multi_trigger:
                    verify_delivery(redis_port, guest, dash, app)
                verify(name, test, app, dash)
            if not args.check:
                print("Press Ctrl+C to stop all previews.", flush=True)
                while all(child.poll() is None for child in children):
                    time.sleep(1)
                raise RuntimeError("A dashboard exited unexpectedly")
        finally:
            for child in children:
                child.terminate()
            for child in children:
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
