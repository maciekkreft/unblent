"""How well Jev names the thinking trap of a thought, measured on traps-examples.json.

Run it by hand from the repository root:

    python3 components/evaluators/tests/traps_eval.py [--verbose] [--examples <file>]

It SPENDS MONEY: one Jev request per example (about 60), on TYPESAFE_AI_API_KEY from
.env. It is a measuring tool, not a test: its name has no ".test.", so checks/check.py
never collects it, and Jev's answers change with the model, so they could not pass or
fail a check.

Each example is asked exactly as thought-records asks it in the product: the built-in
Thinking traps evaluator is read from components/evaluators/machine.js through the
actor's own list query, turned into the question the way thought-records' questionOf
does, and sent through llm's own jev_adapter with the state {thought}. So the wording
lives in one place, machine.js; the runner stops when mac/checks/evaluators.json's copy
differs from it in text.
"""

import argparse
import collections
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
TRAPS = "01M6F0VJ1HT7PJE6NV8MBA7NJF"
TRAP_QUESTION = "01M6F0VJ1JRXDB4YJK2Z78V2AW"
NO_TRAP = "01M6F0VJ1GF21DNPXG5MWNFB9H"
# The split thought-records uses between Suggested and Not sure.
SURE_FROM = 0.75

# The built-in evaluator as the actor lists it, with the Thought Record feature shown.
LIST = """
import { createActor } from "xstate";
import { machine } from "%s";
const store = { all: async () => [], put: async () => {}, outboxAll: async () => [], outboxPut: async () => {},
  outboxDelete: async () => {}, metaGet: async () => undefined, metaPut: async () => {} };
const ask = async (target) => target === "flags" ? { off: [], hidden: [] }
  : target === "session" ? { userId: null, registrationOpen: false } : { error: "no-answerer" };
const actor = createActor(machine, { input: { store, ask, tryPage: null, now: () => new Date().toISOString() } });
actor.start();
for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
const reply = await new Promise((reply) => actor.send({ type: "list?", cid: "c", payload: {}, reply }));
console.log(JSON.stringify(reply.evaluators.find((e) => e.id === "%s")));
process.exit(0);
"""


def evaluator() -> dict:
    code = LIST % ((ROOT / "components/evaluators/machine.js").as_uri(), TRAPS)
    out = subprocess.run(["node", "--import", "./checks/register.mjs", "--input-type=module", "-e", code],
                         cwd=ROOT, capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def text_of(e: dict) -> dict:
    """The parts people and Jev read, to compare the two copies."""
    return {
        "name": e["name"],
        "description": e["description"],
        "questions": [{"id": q["id"], "kind": q["kind"], "text": q["text"],
                       "options": [{k: o.get(k) for k in ("id", "name", "description", "icon")} for o in q["options"]]}
                      for q in e["questions"]],
    }


def mac_copy() -> dict:
    bundle = json.loads((ROOT / "mac/checks/evaluators.json").read_text())
    rows = bundle if isinstance(bundle, list) else bundle.get("evaluators", [])
    return next(r for r in rows if r["id"] == TRAPS)


def question_of(e: dict) -> dict:
    # As thought-records' questionOf builds what llm: decide is asked.
    q = next(x for x in e["questions"] if x["id"] == TRAP_QUESTION)
    return {
        "id": TRAP_QUESTION,
        "instructions": q["text"],
        "kind": "pick",
        "options": [{"id": o["id"], "name": o["name"], **({"description": o["description"]} if (o.get("description") or "").strip() else {})}
                    for o in q["options"] if not o.get("removing")],
    }


def jev_adapter():
    spec = importlib.util.spec_from_file_location("jev_adapter", ROOT / "components/llm/server/jev_adapter.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def key() -> str:
    for line in (ROOT / ".env").read_text().splitlines():
        name, _, value = line.partition("=")
        if name.strip() == "TYPESAFE_AI_API_KEY":
            return value.strip().strip('"').strip("'")
    sys.exit("TYPESAFE_AI_API_KEY is not in .env")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--verbose", action="store_true", help="print every answer")
    parser.add_argument("--examples", type=Path, default=HERE / "traps-examples.json",
                        help="another examples file of the same shape, such as cases kept back from tuning")
    args = parser.parse_args()

    e = evaluator()
    if text_of(e) != text_of(mac_copy()):
        sys.exit("mac/checks/evaluators.json's Thinking traps differs in text from machine.js; make them the same")
    question = question_of(e)
    names = {o["id"]: o["name"] for o in question["options"]}
    examples = json.loads(args.examples.read_text())
    for x in examples:
        if names.get(x["expected"]) != x["name"]:
            sys.exit(f"traps-examples.json: {x['name']!r} is not the option {x['expected']}")

    adapter, secret = jev_adapter(), key()
    hits, total, confusion = collections.Counter(), collections.Counter(), collections.defaultdict(collections.Counter)
    sure = collections.Counter()
    no_trap_for_real = calls = 0
    for x in examples:
        reply = adapter.decide(secret, {"thought": x["thought"]}, [question])
        calls += 1
        if "error" in reply:
            sys.exit(f"Jev answered {reply['error']} for {x['thought']!r}")
        a = reply["answers"][0]
        best = max(a["probabilities"], key=lambda o: o["p"])
        picked, p, right = best["id"], best["p"], best["id"] == x["expected"]
        total[x["name"]] += 1
        hits[x["name"]] += right
        if not right:
            confusion[x["name"]][names[picked]] += 1
            if x["expected"] != NO_TRAP and picked == NO_TRAP:
                no_trap_for_real += 1
        sure[(p >= SURE_FROM, right)] += 1
        if args.verbose or not right:
            mark = "ok " if right else "BAD"
            print(f"{mark} {p:4.0%} conf {a.get('confidence', 0):.2f}  {names[picked]:<30} | want {x['name']:<30} | {x['thought']}")

    print()
    print(f"{'trap':<32}{'hits':>8}  wrong picks")
    for name in dict.fromkeys(x["name"] for x in examples):
        wrong = ", ".join(f"{n} {c}" for n, c in confusion[name].most_common())
        print(f"{name:<32}{hits[name]:>4}/{total[name]:<3}  {wrong}")
    right = sum(hits.values())
    print(f"\noverall {right}/{len(examples)} = {right / len(examples):.0%}; "
          f"No trap picked for a real trap {no_trap_for_real} times; {calls} Jev calls")
    print(f"Suggested (>= {SURE_FROM:.0%}): {sure[(True, True)]} right, {sure[(True, False)]} wrong; "
          f"Not sure: {sure[(False, True)]} right, {sure[(False, False)]} wrong")


if __name__ == "__main__":
    main()
