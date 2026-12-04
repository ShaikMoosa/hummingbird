"""SMO-181 mutation rows: each mutates one file, runs the check, records the result, restores the file.

Usage: python scripts/gate-181-typecheck-mutations.py <repo root> <log path>
Committed output: artifacts/native-router/gate-181-typecheck-mutations.log
"""
import os
import subprocess
import sys

root = sys.argv[1]
log_path = sys.argv[2]
os.chdir(root)
NODE_TEST = ["node", "--test", "--experimental-strip-types"]
NPM = "npm.cmd" if os.name == "nt" else "npm"
rows = []


def run(cmd):
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    return proc.returncode, proc.stdout + proc.stderr


def summary(output):
    keep = [line for line in output.splitlines()
            if line.startswith(("✖ ", "ℹ pass", "ℹ fail")) or "error TS" in line]
    return sorted(set(keep))


def mutate(name, path, old, new, cmd):
    original = open(path, encoding="utf-8").read()
    if old is not None and original.count(old) != 1:
        raise SystemExit(f"{name}: anchor not found once in {path}")
    try:
        text = original + new if old is None else original.replace(old, new)
        open(path, "w", encoding="utf-8", newline="").write(text)
        code, out = run(cmd)
    finally:
        open(path, "w", encoding="utf-8", newline="").write(original)
    rows.append((name, code, summary(out)))


WF = ".github/workflows/native-router-benchmark.yml"
GUARD = NODE_TEST + ["tests/gate-coverage.test.ts"]

mutate("M1 type error in a test file", "tests/locks.test.ts", None,
       '\nconst mutation: number = "not a number";\n', [NPM, "run", "typecheck"])
mutate("M2 typecheck step deleted", WF,
       "      - name: Typecheck tests and server code\n        run: npm run typecheck\n", "", GUARD)
mutate("M3 typecheck step continue-on-error", WF,
       "        run: npm run typecheck\n", "        run: npm run typecheck\n        continue-on-error: true\n", GUARD)
mutate("M4 typecheck step masked with || true", WF,
       "        run: npm run typecheck\n", "        run: npm run typecheck || true\n", GUARD)
mutate("M5 typecheck script given --noCheck", "package.json",
       '"typecheck": "tsc -p tsconfig.json"', '"typecheck": "tsc -p tsconfig.json --noCheck"', GUARD)
mutate("M6 root tsconfig drops the tests", "tsconfig.json",
       '"tests/**/*.ts", ', "", GUARD)
mutate("M7 root tsconfig not strict", "tsconfig.json",
       '"strict": true', '"strict": false', GUARD)

orphan = "tests/zz-orphan.test.ts"
open(orphan, "w", encoding="utf-8").write("import { test } from 'node:test';\ntest('x', () => {});\n")
try:
    code, out = run(NODE_TEST + ["tests/test-suites.test.ts"])
finally:
    os.remove(orphan)
rows.append(("M8 new test file in no suite", code, summary(out)))

code, out = run([NPM, "run", "typecheck"])
rows.append(("C1 control: typecheck on the commit", code, summary(out)))
code, out = run(GUARD + ["tests/test-suites.test.ts"])
rows.append(("C2 control: guard + suite partition on the commit", code, summary(out)))

with open(log_path, "w", encoding="utf-8") as log:
    for name, code, lines in rows:
        log.write(f"## {name}: exit={code}\n")
        for line in lines:
            log.write(f"   {line}\n")
sys.stdout.reconfigure(encoding="utf-8")
print(open(log_path, encoding="utf-8").read())
