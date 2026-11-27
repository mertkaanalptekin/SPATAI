"""docs/PLACE_MEMORY.md: traces, fading, forgetting, mixing up, searching."""

import math
import random
import unittest

from spatai import exploration as X
from spatai import memory as M
from tests.test_exploration import ARTWORKS, ENTITIES, WALLS, explore


class TraceTests(unittest.TestCase):
    def test_reinforce_and_cap(self):
        tr = M.Trace()   # PM1
        M.reinforce(tr, 0.0, 0.3)
        M.reinforce(tr, 0.0, 0.9)
        self.assertEqual(tr.strength, 1.0)

    def test_half_life_grows_with_visits(self):
        tr = M.Trace(1.0, 0, 0.0)   # PM2
        self.assertAlmostEqual(M.strength_at(tr, M.HALF_LIFE), 0.5)
        tr.visits = 2
        self.assertAlmostEqual(M.strength_at(tr, 3 * M.HALF_LIFE), 0.5)
        self.assertEqual(M.strength_at(tr, -5), 1.0, "no fading backwards in time")

    def test_to_forget(self):
        traces = {"A": M.Trace(1.0, 0, 0.0), "B": M.Trace(0.3, 0, 0.0), "C": M.Trace(0.1, 0, 0.0)}   # PM4
        self.assertEqual(M.to_forget(traces, 0.0), ["C"])
        self.assertEqual(M.to_forget(traces, 60.0), ["B", "C"])
        self.assertEqual(M.to_forget(traces, 60.0, frozenset({"C"})), ["B"])


class ForgetTests(unittest.TestCase):
    def test_forget_rooms(self):
        cmap, _ = explore()   # PM4: a fully mapped building
        keep = {WALLS.cell_of((10.25, 4.25))}
        before = cmap.seen_count
        gone = M.forget_rooms(WALLS, cmap, ["Gallery 1", "Gallery 9"], keep)
        self.assertEqual(cmap.seen_count, before - len(gone))
        self.assertTrue(all(WALLS.room[k] in ("Gallery 1", "Gallery 9") for k in gone))
        self.assertIn("Gallery 1", cmap.rooms, "a kept cell keeps its room")
        self.assertNotIn("Gallery 9", cmap.rooms)
        self.assertNotIn("g8-g9", cmap.doors, "a door into a forgotten room is forgotten")
        self.assertIn("g2-g3", cmap.doors)
        self.assertIsNotNone(X.next_frontier(WALLS, cmap, (24.0, 9.5), 0.0, bytearray(cmap.size)),
                             "forgotten rooms are unknown again, so there is something to explore")


class BeliefTests(unittest.TestCase):
    def setUp(self):
        rng = random.Random(1)
        self.noise = {e: (rng.uniform(-1, 1), rng.uniform(-1, 1)) for e in ENTITIES}

    def test_strong_memory_is_true(self):
        bel = M.believed_positions(ENTITIES, {e: 1.0 for e in ENTITIES}, self.noise, (2.25, 4.25))   # PM5
        for e in ENTITIES:
            self.assertAlmostEqual(math.dist(bel[e], ENTITIES[e]), 0.0)

    def test_weak_memory_drifts_but_bounded(self):
        strength = {e: 0.9 for e in ENTITIES}
        strength["Installation g5"] = 0.0
        bel = M.believed_positions(ENTITIES, strength, self.noise, (2.25, 4.25))
        weak = math.dist(bel["Installation g5"], ENTITIES["Installation g5"])
        strong = max(math.dist(bel[e], ENTITIES[e]) for e in ENTITIES if e != "Installation g5")
        self.assertGreater(weak, strong, "the weak landmark drifts most")
        self.assertLessEqual(weak, strong + M.MAX_SHIFT + 1e-9, "one relation adds at most MAX_SHIFT")

    def test_relative_to_anchor(self):
        # Two landmarks remembered equally well move together: their relation survives.
        true = {"a": (10.0, 4.0), "b": (12.0, 4.0)}
        bel = M.believed_positions(true, {"a": 0.2, "b": 0.2}, {"a": (1.0, 1.0), "b": (0.0, 0.0)}, (0.0, 0.0))
        self.assertGreater(math.dist(bel["a"], true["a"]), 1.0)
        self.assertAlmostEqual(bel["b"][0] - bel["a"][0], 2.0)
        self.assertAlmostEqual(bel["b"][1] - bel["a"][1], 0.0)


class SearchTests(unittest.TestCase):
    def test_search_frontier_heads_for_the_belief(self):
        cmap = X.new_map(WALLS)   # PM6
        for gaze in (0, 1.5, 3, -1.5):
            X.observe(WALLS, cmap, (2.0, 4.0), gaze, ENTITIES)
            X.observe(WALLS, cmap, (7.0, 4.0), gaze, ENTITIES)
        free = bytearray(cmap.size)
        east = M.search_frontier(WALLS, cmap, (7.0, 4.0), (30.0, 4.0), free)
        north = M.search_frontier(WALLS, cmap, (7.0, 4.0), (2.0, 15.0), free)
        self.assertGreater(WALLS.centre(east[0])[0], 9.0)
        self.assertNotEqual(east[0], north[0])

    def test_nearest_known(self):
        cmap, _ = explore()
        blocked = X.keepout(WALLS, cmap, ARTWORKS)
        k = M.nearest_known(WALLS, cmap, blocked, ARTWORKS["Installation g1"])
        self.assertGreaterEqual(math.dist(WALLS.centre(k), ARTWORKS["Installation g1"]), X.ARTWORK_KEEPOUT)
        self.assertIsNone(M.nearest_known(WALLS, X.new_map(WALLS), blocked, (20.0, 4.0)))


if __name__ == "__main__":
    unittest.main()
