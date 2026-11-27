"""Check that js/spatial.js and the Python model give the same answers.

Runs one query spec over the demo scene in Python and in Node
(tests/js/parity.mjs) and compares the results. Skipped when Node is not installed.
"""

import json
import math
import shutil
import subprocess
import unittest
from pathlib import Path

from demo import build_scene
from spatai import WORLD_FRAME, Circle, Location, ReferenceFrame, evaluate_rules, should_power_on

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")
FLOAT_TOLERANCE = 1e-9


def _frange(start, stop, step):
    n = round((stop - start) / step)
    return [start + i * step for i in range(n + 1)]


# Every 0.5 m from 2 m outside the lobby on each side: hits zone and place edges,
# the Reception Desk circle, 45-degree cone edges and equidistant points.
SPEC = {
    "points": [[x, y] for x in _frange(-2, 22, 0.5) for y in _frange(-2, 14, 0.5)]
    + [[10 + 1.5 * math.cos(a / 8 * math.pi), 3 + 1.5 * math.sin(a / 8 * math.pi)] for a in range(16)],
    "radii": [0, 1, 2.5, 4],
    "nested": [
        {"chain": [{"origin": [5, 5], "rotation": 30}, {"origin": [2, -1], "rotation": -75}],
         "points": [[0, 0], [1.5, 2.5], [-3, 4]]},
        {"chain": [{"origin": [10, 0], "rotation": 90}, {"origin": [2, 0], "rotation": 90},
                   {"origin": [-1, 3], "rotation": 225}],
         "points": [[1, 0], [0, 1], [7.25, -2.5]]},
    ],
}


def _loc(l):
    w = l.to_world()
    return [w.x, w.y]


def _region(r):
    if isinstance(r, Circle):
        return {"kind": "circle", "center": _loc(r.center), "radius": r.radius, "area": r.area}
    return {"kind": "rect", "bounds": [r.x_min, r.y_min, r.x_max, r.y_max], "frame": r.frame.frame_id, "area": r.area}


def run_queries(spec):
    """Python twin of runQueries() in tests/js/parity.mjs."""
    world, frames = build_scene()
    all_frames = {"world": WORLD_FRAME, **frames}
    ids = [*world.visitors, *world.displays, *world.zones, *world.places]
    out = {}

    out["scene"] = {
        "zones": [{"id": z.zone_id, "boundary": _region(z.boundary), "ambient": z.ambient_light,
                   "displays": sorted(z.display_ids)} for z in world.zones.values()],
        "places": [{"name": p.name, "region": _region(p.region), "parent": p.parent.name if p.parent else None}
                   for p in world.places.values()],
        "displays": [{"id": d.display_id, "world": _loc(d.position), "frame": d.position.frame.frame_id,
                      "orientation": d.world_orientation()} for d in world.displays.values()],
        "visitors": [{"id": v.user_id, "world": _loc(v.position), "dwell": v.dwell_time}
                     for v in world.visitors.values()],
    }

    out["locate"] = {}
    for obj_id in ids:
        l = world.locate(obj_id)
        out["locate"][obj_id] = [l.x, l.y, l.frame.frame_id]

    out["position_in"] = {
        obj_id: {name: [p.x, p.y] for name, f in all_frames.items() for p in [world.position_in(obj_id, f)]}
        for obj_id in ids
    }

    out["points"] = []
    for x, y in spec["points"]:
        l = Location(x, y)
        d = world.describe(l)
        zone, place = world.zone_at(l), world.place_at(l)
        out["points"].append({
            "zone": zone.zone_id if zone else None,
            "place": place.name if place else None,
            "describe": [d.place.name if d.place else None,
                         d.nearest_display.display_id if d.nearest_display else None,
                         d.distance, d.direction, str(d)],
            "occupants": [[v.user_id for v in world.occupants_at(l, r)] for r in spec["radii"]],
        })

    out["nested"] = []
    for case in spec["nested"]:
        frame = None
        for i, f in enumerate(case["chain"]):
            frame = ReferenceFrame(f"f{i}", origin=tuple(f["origin"]), rotation=f["rotation"], parent=frame)
        pts = []
        for x, y in case["points"]:
            w = Location(x, y, frame).to_world()
            back = w.in_frame(frame)
            pts.append([w.x, w.y, back.x, back.y])
        out["nested"].append({"world_rotation": frame.world_rotation(), "points": pts})

    out["should_power_on"] = {d: should_power_on(world, "lobby", d) for d in world.displays}
    out["occupancy"] = {z: world.occupancy(z) for z in world.zones}
    out["evaluate_rules"] = [d.display_id for d in evaluate_rules(world)]
    return out


@unittest.skipIf(NODE is None, "node is not installed")
class JsParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.py = json.loads(json.dumps(run_queries(SPEC)))  # tuples -> lists, like the JS side
        proc = subprocess.run(
            [NODE, str(ROOT / "tests" / "js" / "parity.mjs")],
            input=json.dumps(SPEC), capture_output=True, text=True, check=True, timeout=60,
        )
        cls.js = json.loads(proc.stdout)

    def assertSame(self, py, js, path="$"):
        if isinstance(py, float) or isinstance(js, float):
            self.assertIsInstance(js, (int, float), path)
            self.assertTrue(math.isclose(py, js, rel_tol=0, abs_tol=FLOAT_TOLERANCE), f"{path}: {py} != {js}")
        elif isinstance(py, dict):
            self.assertEqual(sorted(py), sorted(js), path)
            for k in py:
                self.assertSame(py[k], js[k], f"{path}.{k}")
        elif isinstance(py, list):
            self.assertEqual(len(py), len(js), path)
            for i, (a, b) in enumerate(zip(py, js)):
                self.assertSame(a, b, f"{path}[{i}]")
        else:
            self.assertEqual(py, js, path)

    def test_same_scene(self):
        self.assertSame(self.py["scene"], self.js["scene"], "scene")

    def test_locate(self):
        self.assertSame(self.py["locate"], self.js["locate"], "locate")

    def test_position_in(self):
        self.assertSame(self.py["position_in"], self.js["position_in"], "position_in")
        self.assertSame(self.py["position_in"]["bob"]["gallery-screen"], [3.0, -2.0])

    def test_point_queries(self):
        self.assertEqual(len(self.py["points"]), len(SPEC["points"]))
        for i, (py, js) in enumerate(zip(self.py["points"], self.js["points"])):
            self.assertSame(py, js, f"points[{i}] at {SPEC['points'][i]}")

    def test_point_queries_cover_every_outcome(self):
        seen = {p["describe"][3] for p in self.py["points"]}
        self.assertEqual(seen, {"front", "behind", "left", "right", "at"})
        self.assertEqual({p["place"] for p in self.py["points"]},
                         {None, "Main Lobby", "Entrance", "Reception Desk", "Gallery Corner"})

    def test_nested_frames(self):
        self.assertSame(self.py["nested"], self.js["nested"], "nested")

    def test_rules(self):
        for key in ["should_power_on", "occupancy", "evaluate_rules"]:
            self.assertSame(self.py[key], self.js[key], key)
        self.assertEqual(self.py["evaluate_rules"], ["welcome-screen"])

    def test_js_only_helpers(self):
        """Run the Node tests for code with no Python counterpart (text lookup, ArtworkGuard)."""
        proc = subprocess.run(
            [NODE, "--test", str(ROOT / "tests" / "js" / "spatial.test.mjs"), str(ROOT / "tests" / "js" / "proximity.test.mjs"),
             str(ROOT / "tests" / "js" / "movement.test.mjs")],
            capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)


if __name__ == "__main__":
    unittest.main()


# ---------------------------------------------------------------------------
# Exhibition floor plan and metrics (docs/SIMULATION_METRICS.md R23)
# ---------------------------------------------------------------------------

METRIC_SPEC = {
    "points": [[x, y] for x in _frange(-1, 45, 2) for y in _frange(-1, 20, 2)]
    + [[12, 2.5], [12, 6], [4, 4], [2, 9.5], [25, 9.5], [24, 2], [44, 19], [0, 0]],
    "targets": [[8, 4], [2, 4], [2, 15], [41, 17], [16, 4]],
}


def _proximity_scenarios(n=40, agents=7, seed=7):
    """Agents scattered near artworks and each other, with random intents (PROXIMITY_RULES.md P13)."""
    import random
    from spatai.exhibition import build_floorplan

    rng = random.Random(seed)
    arts = list(build_floorplan().artworks.values())
    out = []
    for _ in range(n):
        scen = []
        for i in range(agents):
            a = rng.choice(arts)
            x, y = a.x + rng.uniform(-1.6, 1.6), a.y + rng.uniform(-1.6, 1.6)
            if i and rng.random() < 0.5:   # put some agents right next to the previous one
                x, y = scen[-1][1] + rng.uniform(-0.9, 0.9), scen[-1][2] + rng.uniform(-0.9, 0.9)
            x, y = min(43.6, max(0.4, x)), min(18.6, max(0.4, y))
            scen.append([f"a{i}", x, y, rng.choice([0, rng.uniform(-1.2, 1.2)]), rng.uniform(-1.2, 1.2),
                         "staff" if rng.random() < 0.3 else "visitor"])
        out.append(scen)
    return out


METRIC_SPEC["proximity"] = _proximity_scenarios()


def _fin(v):
    return "inf" if v == math.inf else v


def _region_plain(r):
    if isinstance(r, Circle):
        return {"kind": "circle", "center": [r.center.x, r.center.y], "radius": r.radius}
    return {"kind": "rect", "bounds": [r.x_min, r.y_min, r.x_max, r.y_max]}


def run_metric_queries(spec):
    """Python twin of runMetricQueries() in tests/js/metrics_parity.mjs."""
    from spatai import metrics as M
    from spatai.exhibition import build_exhibition

    world, frames, plan = build_exhibition()
    out = {"plan": {
        "rooms": [[n, _region_plain(r)] for n, r in plan.rooms.items()],
        "doors": [[d.door_id, list(d.rooms), list(d.point), d.staff_only] for d in plan.doors.values()],
        "edges": [[e.src, e.dst, e.weight, e.kind, list(e.via), e.label] for e in plan.seq_edges],
        "exhibits": [[n, [l.x, l.y], plan.exhibit_hall[n]] for n, l in plan.exhibits.items()],
        "artworks": [[n, [l.x, l.y], plan.artwork_hall[n]] for n, l in plan.artworks.items()],
        "shortcuts": [e.label for e in plan.shortcuts],
    }}
    out["scene"] = {
        "places": [[p.name, _region_plain(p.region), p.parent.name if p.parent else None] for p in world.places.values()],
        "displays": [[d.display_id, [d.position.to_world().x, d.position.to_world().y], d.world_orientation()]
                     for d in world.displays.values()],
        "visitors": [[v.user_id, [v.position.x, v.position.y], v.role] for v in world.visitors.values()],
        "frames": list(frames),
    }
    pts = [plan.centre(n) for n in M.REFERENCE_NODES]
    out["pairs"] = []
    for role in ["visitor", "staff"]:
        for strict in [False, True]:
            for a in pts:
                for b in pts:
                    row = []
                    for m in M.METRICS:
                        r = M.measure(plan, m, a, b, role, strict)
                        row.append([_fin(r.value), list(r.nodes)])
                    out["pairs"].append(row)
    targets = [Location(x, y) for x, y in spec["targets"]]
    out["points"] = []
    for x, y in spec["points"]:
        p = Location(x, y)
        node, snapped = M.seq_node(plan, p)
        out["points"].append({
            "room": plan.room_at(p),
            "node": [node, snapped],
            "to": [[_fin(M.walk(plan, p, t).value), _fin(M.measure(plan, "seq", p, t).value),
                    _fin(M.measure(plan, "task", p, t).value), _fin(M.measure(plan, "seq", t, p).value),
                    _fin(M.walk(plan, p, t, "staff").value)] for t in targets],
        })
    ranges = M.reference_ranges(plan)
    out["ranges"] = {m: list(r) for m, r in ranges.items()}
    out["axioms"] = M.axiom_report(plan)
    out["inference"] = [{
        "occupancy": M.occupancy(plan, world, t, ranges),
        "strict": M.occupancy(plan, world, t, ranges, True),
        "discrepancies": [[d.user_id, d.near_metric, d.far_metric, _fin(d.near_value), _fin(d.far_value)]
                          for d in M.discrepancies(plan, world, t, ranges)],
    } for t in targets]

    from spatai import Visitor
    from spatai import proximity as P

    out["proximity"] = []
    for agents in spec["proximity"]:
        for uid in list(world.visitors):
            world.remove(uid)
        for uid, x, y, vx, vy, role in agents:
            world.add_visitor(Visitor(uid, Location(x, y), velocity=(vx, vy), role=role))
        breaches = []
        for b in P.artwork_breaches(plan, world):
            v = world.visitors[b.visitor]
            staff = P.nearest_staff(plan, world, v.position)
            ap = P.approach_point(plan, world.visitors[staff].position, v.position) if staff else None
            sb = P.step_back_point(plan, b.artwork, v.position)
            breaches.append([b.visitor, b.artwork, b.distance, staff, [ap.x, ap.y] if ap else None, [sb.x, sb.y]])
        out["proximity"].append({
            "conflicts": [[c.stopper, c.other, c.distance] for c in P.personal_space_conflicts(world)],
            "breaches": breaches,
        })
    return out


@unittest.skipIf(NODE is None, "node is not installed")
class JsMetricParityTests(unittest.TestCase):
    assertSame = JsParityTests.assertSame

    @classmethod
    def setUpClass(cls):
        cls.py = json.loads(json.dumps(run_metric_queries(METRIC_SPEC)))
        proc = subprocess.run(
            [NODE, str(ROOT / "tests" / "js" / "metrics_parity.mjs")],
            input=json.dumps(METRIC_SPEC), capture_output=True, text=True, check=True, timeout=120,
        )
        cls.js = json.loads(proc.stdout)

    def test_same_plan_and_scene(self):
        self.assertSame(self.py["plan"], self.js["plan"], "plan")
        self.assertSame(self.py["scene"], self.js["scene"], "scene")

    def test_reference_pairs_every_metric_role_and_valve_mode(self):
        self.assertEqual(len(self.py["pairs"]), 4 * 12 * 12)
        self.assertSame(self.py["pairs"], self.js["pairs"], "pairs")

    def test_grid_points(self):
        for i, (py, js) in enumerate(zip(self.py["points"], self.js["points"])):
            self.assertSame(py, js, f"points[{i}] at {METRIC_SPEC['points'][i]}")

    def test_proximity_rules(self):
        self.assertSame(self.py["proximity"], self.js["proximity"], "proximity")
        self.assertGreater(sum(len(s["conflicts"]) for s in self.py["proximity"]), 20)
        self.assertGreater(sum(len(s["breaches"]) for s in self.py["proximity"]), 20)

    def test_ranges_axioms_inference(self):
        for key in ["ranges", "axioms", "inference"]:
            self.assertSame(self.py[key], self.js[key], key)
        self.assertFalse(self.py["axioms"]["task_small_self_distance"])


# ---------------------------------------------------------------------------
# Movement prepositions (docs/MOVEMENT_PREPOSITIONS.md M8)
# ---------------------------------------------------------------------------

def _movement_cases(n=300, seed=11):
    """Random walks, orbits, straight passes and moving targets, all 13 samples long."""
    import random

    rng = random.Random(seed)
    cases = []
    for i in range(n):
        kind = i % 4
        if kind == 0:      # smooth random walk vs a fixed point
            x, y, h = rng.uniform(0, 10), rng.uniform(0, 10), rng.uniform(0, 6.3)
            agent = []
            for _ in range(13):
                agent.append([x, y])
                h += rng.uniform(-0.6, 0.6)
                s = rng.uniform(0, 0.35)
                x, y = x + s * math.cos(h), y + s * math.sin(h)
            e = [rng.uniform(0, 10), rng.uniform(0, 10)]
            entity = [e] * 13
        elif kind == 1:    # orbit, either way, sometimes spiralling
            cx, cy, r, w = rng.uniform(0, 10), rng.uniform(0, 10), rng.uniform(0.8, 4), rng.choice([-1, 1]) * rng.uniform(0.1, 0.9)
            dr = rng.uniform(-0.15, 0.15)
            agent = [[cx + (r + dr * k) * math.cos(w * k * 0.25), cy + (r + dr * k) * math.sin(w * k * 0.25)] for k in range(13)]
            entity = [[cx, cy]] * 13
        elif kind == 2:    # straight line past or at a fixed point
            x, y, vx, vy = rng.uniform(0, 10), rng.uniform(0, 10), rng.uniform(-1.3, 1.3), rng.uniform(-1.3, 1.3)
            agent = [[x + vx * 0.25 * k, y + vy * 0.25 * k] for k in range(13)]
            entity = [[rng.uniform(0, 10), rng.uniform(0, 10)]] * 13
        else:              # two moving agents
            x, y, vx, vy = rng.uniform(0, 6), rng.uniform(0, 6), rng.uniform(-1.2, 1.2), rng.uniform(-1.2, 1.2)
            ex, ey, evx, evy = x + rng.uniform(-3, 3), y + rng.uniform(-3, 3), rng.uniform(-1, 1), rng.uniform(-1, 1)
            agent = [[x + vx * 0.25 * k, y + vy * 0.25 * k] for k in range(13)]
            entity = [[ex + evx * 0.25 * k, ey + evy * 0.25 * k] for k in range(13)]
        cases.append({"agent": agent, "entity": entity, "reach": rng.choice([4.0, 5.0, 6.0])})
    return cases


@unittest.skipIf(NODE is None, "node is not installed")
class JsMovementParityTests(unittest.TestCase):
    assertSame = JsParityTests.assertSame

    def test_classify_agrees(self):
        from spatai.movement import classify

        cases = _movement_cases()
        py = []
        for c in cases:
            r = classify([tuple(p) for p in c["agent"]], [tuple(p) for p in c["entity"]], c["reach"])
            py.append(r and [r.preposition, r.direction, r.path, r.radial, r.sweep, r.turn, r.distance])
        proc = subprocess.run([NODE, str(ROOT / "tests" / "js" / "movement_parity.mjs")], input=json.dumps(cases),
                              capture_output=True, text=True, check=True, timeout=60)
        js = json.loads(proc.stdout)
        self.assertSame(py, js, "movement")
        kinds = {r[0] for r in py if r}
        self.assertEqual(kinds, {"toward", "away", "around"}, "every preposition is exercised")
        self.assertGreater(sum(r is None for r in py), 20)


def _exploration_spec(seed=5):
    """Random looks around the exhibition, with queries every few steps, plus interest and route cases."""
    import random

    from spatai.exhibition import build_exhibition

    rng = random.Random(seed)
    world, _, plan = build_exhibition()
    artworks = {n: [l.to_world().x, l.to_world().y] for n, l in plan.artworks.items()}
    entities = dict(artworks)
    for d in world.displays.values():
        w = d.position.to_world()
        entities[d.display_id] = [w.x, w.y]
    runs = []
    for r in range(4):
        x, y, h = 2.0, 4.0, 0.0
        steps = []
        for i in range(60):
            if r == 3:     # anywhere in the building, any way
                x, y, h = rng.uniform(0, 44), rng.uniform(0, 19), rng.uniform(-3.2, 3.2)
            else:          # a wandering walk that stays inside
                h += rng.uniform(-0.8, 0.8)
                nx_, ny_ = x + 1.2 * math.cos(h), y + 1.2 * math.sin(h)
                if 0.3 < nx_ < 43.7 and 0.3 < ny_ < 18.7:
                    x, y = nx_, ny_
                else:
                    h += math.pi
            steps.append({"pos": [x, y], "gaze": h + rng.uniform(-1, 1), "heading": h,
                          "query": i % 6 == 5, "goal": rng.randrange(1 << 20)})
        runs.append(steps)
    names = sorted(entities)
    interests = []
    for _ in range(60):
        view = {e: rng.choice([0, 0.25, 0.5, 1.0, rng.uniform(0, 8)]) for e in rng.sample(names, rng.randint(0, len(names)))}
        taste = {e: rng.uniform(0.5, 1.5) for e in names if rng.random() < 0.7}
        visits = {e: rng.randint(0, 2) for e in names if rng.random() < 0.4}
        interests.append({"view": view, "taste": taste, "visits": visits, "k": rng.randint(1, 4)})
    routes = []
    for _ in range(40):
        n = rng.randint(2, 7)
        routes.append([[rng.choice([1.0, 2.0, rng.uniform(0, 30)]) for _ in range(n)] for _ in range(n)])
    return {"entities": entities, "artworks": artworks, "runs": runs, "interests": interests, "routes": routes}


def _exploration_py(spec):
    from spatai import exploration as X
    from spatai.exhibition import build_floorplan

    plan = build_floorplan()
    out = {"walls": {}, "runs": [], "interests": [], "routes": []}
    for role in ("visitor", "staff"):
        w = X.build_walls(plan, role)
        out["walls"][role] = {"nx": w.nx, "ny": w.ny, "blockE": list(w.block_e), "blockN": list(w.block_n),
                              "room": w.room, "doorEdges": {k: [list(e) for e in v] for k, v in w.door_edges.items()}}
    walls = X.build_walls(plan)
    entities = {k: tuple(v) for k, v in spec["entities"].items()}
    artworks = {k: tuple(v) for k, v in spec["artworks"].items()}
    for run in spec["runs"]:
        cmap = X.new_map(walls)
        steps = []
        for s in run:
            pos = tuple(s["pos"])
            o = X.observe(walls, cmap, pos, s["gaze"], entities)
            rec = {"obs": {"new": o["new"], "rooms": o["rooms"], "doors": o["doors"], "inView": o["in_view"],
                           "spotted": o["spotted"]}, "coverage": X.coverage(cmap)}
            if s["query"]:
                blocked = X.keepout(walls, cmap, artworks)
                rec["keepout"] = sum(blocked)
                rec["frontiers"] = X.frontiers(walls, cmap, blocked)
                nf = X.next_frontier(walls, cmap, pos, s["heading"], blocked)
                rec["next"] = list(nf) if nf else None
                seen = [k for k in range(cmap.size) if cmap.seen[k] and not blocked[k]]
                g = seen[s["goal"] % (walls.nx * walls.ny) % len(seen)] if seen else 0
                p = X.path_cells(walls, cmap, pos, g, blocked)
                rec["path"] = [p[0], p[1]] if p else None
                rec["smooth"] = [list(q) for q in X.smooth(walls, cmap, pos, p[0], blocked)] if p else None
                rec["view"] = [(lambda v: list(v) if v else None)(X.viewpoint(walls, cmap, blocked, artworks[a], pos))
                               for a in sorted(artworks)]
            steps.append(rec)
        out["runs"].append({"steps": steps, "rooms": cmap.rooms, "doors": cmap.doors, "viewTime": cmap.view_time})
    for c in spec["interests"]:
        out["interests"].append(X.choose_interests(c["view"], c["taste"], c["visits"], c["k"]))
    for d in spec["routes"]:
        order, length = X.order_route(d)
        out["routes"].append([order, length])
    return out


@unittest.skipUnless(NODE, "Node.js not installed")
class JsExplorationParityTests(unittest.TestCase):
    assertSame = JsParityTests.assertSame

    def test_exploration_agrees(self):
        spec = _exploration_spec()
        py = _exploration_py(spec)
        proc = subprocess.run([NODE, str(ROOT / "tests" / "js" / "exploration_parity.mjs")], input=json.dumps(spec),
                              capture_output=True, text=True, check=True, timeout=120)
        js = json.loads(proc.stdout)
        self.assertSame(py, js, "exploration")
        # the spec exercises what it should
        last = py["runs"][3]
        self.assertGreater(len(last["rooms"]), 8)
        self.assertTrue(any(s.get("next") for r in py["runs"] for s in r["steps"]))
        self.assertTrue(any(s.get("keepout") for r in py["runs"] for s in r["steps"]))
        self.assertTrue(any(s.get("smooth") and len(s["smooth"]) > 1 for r in py["runs"] for s in r["steps"]))


def _memory_spec(seed=8):
    import random

    from spatai.exhibition import build_exhibition

    rng = random.Random(seed)
    world, _, plan = build_exhibition()
    ents = {n: [l.to_world().x, l.to_world().y] for n, l in plan.artworks.items()}
    for d in world.displays.values():
        w = d.position.to_world()
        ents[d.display_id] = [w.x, w.y]
    traces = []
    for _ in range(30):
        t, ops = 0.0, []
        for _ in range(25):
            t += rng.uniform(0, 40)
            ops.append([t, rng.choice([None, 0.0, 0.01, 0.1, rng.uniform(0, 0.5)])])
        traces.append(ops)
    rooms = sorted(plan.rooms)
    forget_traces = {r: [rng.uniform(0, 1), rng.randint(0, 3), rng.uniform(0, 100)] for r in rooms}
    beliefs = []
    for _ in range(25):
        ids = rng.sample(sorted(ents), rng.randint(1, len(ents)))
        beliefs.append({"true": {e: ents[e] for e in ids},
                        "strength": {e: rng.choice([0.0, 0.5, 1.0, rng.uniform(0, 1)]) for e in ids},
                        "noise": {e: [rng.uniform(-1, 1), rng.uniform(-1, 1)] for e in ids if rng.random() < 0.9},
                        "origin": [2.25, 4.25]})
    maps = []
    for _ in range(4):
        looks = [{"pos": [rng.uniform(0.5, 43.5), rng.uniform(0.5, 18.5)], "gaze": rng.uniform(-3.2, 3.2)} for _ in range(40)]
        maps.append({"looks": looks, "forget": rng.sample(rooms, rng.randint(0, 5)), "keep": [rng.randrange(88 * 38) for _ in range(30)],
                     "targets": [[rng.uniform(0, 44), rng.uniform(0, 19)] for _ in range(6)]})
    return {"traces": traces, "forgetTraces": forget_traces, "forgetAt": 150.0, "keep": rooms[:2],
            "beliefs": beliefs, "maps": maps}


def _memory_py(spec):
    from spatai import exploration as X
    from spatai import memory as M
    from spatai.exhibition import build_floorplan

    walls = X.build_walls(build_floorplan())
    out = {"traces": [], "beliefs": [], "maps": []}
    for ops in spec["traces"]:
        tr, seq = M.Trace(), []
        for t, amount in ops:
            if amount is None:
                seq.append(M.strength_at(tr, t))
            else:
                M.reinforce(tr, t, amount)
                if amount > 0.05:
                    tr.visits += 1
                seq.append(tr.strength)
        out["traces"].append(seq)
    traces = {r: M.Trace(s, v, l) for r, (s, v, l) in spec["forgetTraces"].items()}
    out["toForget"] = M.to_forget(traces, spec["forgetAt"], frozenset(spec["keep"]))
    for b in spec["beliefs"]:
        bel = M.believed_positions({k: tuple(v) for k, v in b["true"].items()}, b["strength"],
                                   {k: tuple(v) for k, v in b["noise"].items()}, tuple(b["origin"]))
        out["beliefs"].append({k: list(v) for k, v in bel.items()})
    for m in spec["maps"]:
        cmap = X.new_map(walls)
        for s in m["looks"]:
            X.observe(walls, cmap, tuple(s["pos"]), s["gaze"], {})
        forgotten = M.forget_rooms(walls, cmap, m["forget"], frozenset(m["keep"]))
        blocked = bytearray(cmap.size)
        pos = tuple(m["looks"][-1]["pos"])
        out["maps"].append({
            "forgotten": forgotten, "rooms": cmap.rooms, "doors": cmap.doors, "seenCount": cmap.seen_count,
            "search": [(lambda r: list(r) if r else None)(M.search_frontier(walls, cmap, pos, tuple(t), blocked)) for t in m["targets"]],
            "near": [M.nearest_known(walls, cmap, blocked, tuple(t)) for t in m["targets"]],
        })
    return out


@unittest.skipUnless(NODE, "Node.js not installed")
class JsMemoryParityTests(unittest.TestCase):
    assertSame = JsParityTests.assertSame

    def test_memory_agrees(self):
        spec = _memory_spec()
        py = _memory_py(spec)
        proc = subprocess.run([NODE, str(ROOT / "tests" / "js" / "memory_parity.mjs")], input=json.dumps(spec),
                              capture_output=True, text=True, check=True, timeout=120)
        self.assertSame(py, json.loads(proc.stdout), "memory")
        self.assertTrue(py["toForget"], "some rooms are forgotten")
        self.assertTrue(any(m["forgotten"] for m in py["maps"]))
        self.assertTrue(any(s for m in py["maps"] for s in m["search"]))
