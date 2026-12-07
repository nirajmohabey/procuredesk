"""Build two Git revisions and roll the dispatch worker back against one isolated ledger."""

import argparse
import json
import subprocess
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path


FIXTURE = Path(__file__).resolve().parent
ROOT = FIXTURE.parents[1]
BASELINE = "411a34daa21025e242d4d820821694d2d4f24514"
DATABASE = "postgresql://postgres:rollback-fixture@127.0.0.1:5432/procuredesk_rollback"


def output(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True, timeout=180).strip()


def build_worker(revision, tag, directory):
    directory.mkdir()
    paths = output("git", "ls-tree", "-r", "--name-only", revision, "--", ".npmrc", "package.json",
                   "package-lock.json", "src/server", "postgres", "scripts/migrate-postgres.mjs").splitlines()
    for path in paths:
        target = directory / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(subprocess.check_output(["git", "show", f"{revision}:{path}"], cwd=ROOT))
    for name in ("Dockerfile", "worker.mjs"):
        (directory / name).write_bytes((FIXTURE / name).read_bytes())
    subprocess.run(["docker", "build", "--label", f"org.opencontainers.image.revision={revision}",
                    "--tag", tag, str(directory)], check=True)


def inspect_worker(container, revision, expected_exit):
    details = json.loads(output("docker", "inspect", container))[0]
    image = details["Image"]
    assert image.startswith("sha256:") and len(image) == 71
    assert details["Config"]["Labels"]["org.opencontainers.image.revision"] == revision
    assert details["State"]["ExitCode"] == expected_exit
    assert not details["State"]["OOMKilled"]
    records = [json.loads(line) for line in output("docker", "logs", container).splitlines()]
    return {"sourceCommit": revision, "imageId": image, "exitCode": expected_exit, "log": records}


def kill_after_acceptance(container):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if output("docker", "inspect", "-f", "{{.State.Running}}", container) != "true":
            raise RuntimeError("Candidate exited before the external kill: " + output("docker", "logs", container))
        logs = output("docker", "logs", container)
        if any(json.loads(line).get("event") == "vendor_accepted_before_ack" for line in logs.splitlines()):
            output("docker", "kill", "--signal=KILL", container)
            return
        time.sleep(0.25)
    raise RuntimeError("Timed out waiting for the committed vendor acceptance")


def run(directory):
    candidate = output("git", "rev-parse", "HEAD")
    prefix = "procuredesk-rollback-" + uuid.uuid4().hex
    images, containers = [], []

    def create(*args):
        container = output("docker", "create", *args)
        containers.append(container)
        return container

    try:
        for role, revision in [("previous", BASELINE), ("candidate", candidate)]:
            tag = prefix + ":" + role
            build_worker(revision, tag, directory / role)
            images.append(tag)
        image_exists = subprocess.run(["docker", "image", "inspect", "postgres:17-bookworm"], capture_output=True)
        if image_exists.returncode:
            subprocess.run(["docker", "pull", "postgres:17-bookworm"], check=True)
        db = create("--network", "none", "--tmpfs", "/var/lib/postgresql/data",
                    "-e", "POSTGRES_PASSWORD=rollback-fixture", "-e", "POSTGRES_DB=procuredesk_rollback", "postgres:17-bookworm")
        output("docker", "start", db)
        for _ in range(60):
            health = subprocess.run(["docker", "exec", db, "pg_isready", "-q", "-h", "127.0.0.1",
                                     "-U", "postgres", "-d", "procuredesk_rollback"], capture_output=True)
            if health.returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("Private PostgreSQL fixture did not become ready")
        network = ["--network", f"container:{db}", "-e", f"DATABASE_URL={DATABASE}"]
        output("docker", "run", "--rm", *network, "--entrypoint", "node", images[1], "scripts/migrate-postgres.mjs")
        new = create(*network, images[1], "candidate")
        old = create(*network, images[0], "previous")
        output("docker", "start", new)
        kill_after_acceptance(new)
        if output("docker", "wait", new) != "137":
            raise RuntimeError("Candidate missed the SIGKILL boundary: " + output("docker", "logs", new))
        start = time.monotonic_ns()
        output("docker", "start", old)
        if output("docker", "wait", old) != "0":
            raise RuntimeError("Previous worker failed: " + output("docker", "logs", old))
        elapsed = round((time.monotonic_ns() - start) / 1_000_000)

        attempted = inspect_worker(new, candidate, 137)
        recovered = inspect_worker(old, BASELINE, 0)
        assert attempted["imageId"] != recovered["imageId"]
        first, = attempted["log"]
        resumed, settled = recovered["log"]
        assert [r["event"] for r in (first, resumed, settled)] == [
            "vendor_accepted_before_ack", "previous_worker_started", "purchase_reconciled"]
        assert first["orderId"] == resumed["orderId"] == settled["orderId"]
        assert first["jobId"] == resumed["jobId"] == settled["jobId"]
        assert first["reservedCents"] == 7000
        return {"fixture": "procuredesk-docker-rollback-v1", "checkedAt": datetime.now(timezone.utc).isoformat(),
                "candidate": attempted, "previous": recovered, "orderId": settled["orderId"],
                "rollbackMilliseconds": elapsed,
                "timingScope": "After Docker reported candidate exit 137 through previous worker exit after signed receipt reconciliation; includes container start and remaining real lease time.",
                "imageIdType": "Local Docker image configuration digest (sha256)",
                "settlement": settled["settlement"]}
    finally:
        if containers:
            subprocess.run(["docker", "rm", "-f", "-v", *containers], capture_output=True)
        if images:
            subprocess.run(["docker", "image", "rm", *images], capture_output=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="Write the public JSON evidence to this file")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="procuredesk-worker-") as temp:
        report = json.dumps(run(Path(temp)), indent=2) + "\n"
    if args.output:
        args.output.write_text(report, encoding="utf-8")
    print(report, end="")
