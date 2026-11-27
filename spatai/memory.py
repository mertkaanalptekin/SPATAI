"""Place memory: remembering places, forgetting them, and mixing them up (docs/PLACE_MEMORY.md).

People remember *places* (rooms and the landmarks in them) and where they are relative to
other places, not the metric layout. Each room a visitor knows has a memory trace whose
strength grows while the visitor is in it or sees it, and fades with time, more slowly the
more often the room has been visited (PM1-PM3). Weak rooms are forgotten between runs (PM4).
Landmarks are remembered relative to a better-remembered landmark, and the weaker the memory
the more that relation is rotated and stretched, so relative proximities get mixed up (PM5).

Every function is pure and deterministic; js/memory.js ports them and tests/test_js_parity.py
checks the two agree.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from spatai import exploration as X

XY = tuple[float, float]

HALF_LIFE = 75.0                # PM2: seconds, times (1 + visits)
IN_ROOM_RATE = 0.025            # PM1: strength gained per second spent in the room
IN_VIEW_RATE = 0.006            # PM1: per second the room is in view from elsewhere
FORGET_BELOW = 0.2              # PM4
MIX_ANGLE = math.radians(35)    # PM5: largest rotation of a relation, for strength 0
MIX_SCALE = 0.35                # PM5: largest stretch or shrink of a relation, for strength 0
ANCHOR_RANGE = 12.0             # PM5: metres within which a landmark can anchor another
MAX_SHIFT = 4.0                 # PM5: metres of error one relation can add, for strength 0


@dataclass
class Trace:
    """PM1: what is left of one room in memory."""

    strength: float = 0.0
    visits: int = 0              # times the visitor has entered the room
    last: float = 0.0            # time of the last reinforcement


def strength_at(trace: Trace, t: float) -> float:
    """PM2: exponential fading with half-life HALF_LIFE x (1 + visits)."""
    return trace.strength * 0.5 ** (max(0.0, t - trace.last) / (HALF_LIFE * (1 + trace.visits)))


def reinforce(trace: Trace, t: float, amount: float) -> None:
    """PM1: fade to `t`, then add `amount`, capped at 1."""
    trace.strength = min(1.0, strength_at(trace, t) + amount)
    trace.last = t


def to_forget(traces: dict, t: float, keep: frozenset = frozenset()) -> list[str]:
    """PM4: the rooms whose strength has fallen below FORGET_BELOW, in name order."""
    return sorted(r for r, tr in traces.items() if r not in keep and strength_at(tr, t) < FORGET_BELOW)


def forget_rooms(walls: X.Walls, cmap: X.CognitiveMap, rooms, keep_cells=frozenset()) -> list[int]:
    """PM4: unsee every cell of `rooms` (except `keep_cells`); drop those rooms and their doors."""
    rooms = set(rooms)
    out = []
    for k in range(cmap.size):
        if cmap.seen[k] and walls.room[k] in rooms and k not in keep_cells:
            cmap.seen[k] = 0
            out.append(k)
    cmap.seen_count -= len(out)
    remaining = {walls.room[k] for k in range(cmap.size) if cmap.seen[k]}
    cmap.rooms[:] = [r for r in cmap.rooms if r not in rooms or r in remaining]
    cmap.doors[:] = [d for d in cmap.doors if any(cmap.seen[a] and cmap.seen[b] for a, b in walls.door_edges[d])]
    return out


def believed_positions(true: dict, strength: dict, noise: dict, origin: XY) -> dict:
    """PM5: where a visitor believes each landmark is.

    Landmarks are placed strongest first (ties by ID). Each is anchored to the strongest landmark
    already placed within ANCHOR_RANGE of it (or to `origin`, the Entrance), and its offset from
    that anchor is rotated by MIX_ANGLE x (1 - s) x n1 and scaled by 1 + MIX_SCALE x (1 - s) x n2,
    where s is its strength and (n1, n2) in [-1, 1] its noise. The error this adds is at most
    MAX_SHIFT x (1 - s). Errors build up along chains of weak landmarks, and weak landmarks
    drift relative to strong ones.
    """
    order = sorted(true, key=lambda e: (-strength.get(e, 0.0), e))
    believed: dict = {}
    for idx, e in enumerate(order):
        anchor = None
        for a in order[:idx]:
            if math.sqrt((true[a][0] - true[e][0]) ** 2 + (true[a][1] - true[e][1]) ** 2) <= ANCHOR_RANGE:
                anchor = a
                break
        base_true, base_bel = (true[anchor], believed[anchor]) if anchor is not None else (origin, origin)
        ox, oy = true[e][0] - base_true[0], true[e][1] - base_true[1]
        w = 1.0 - strength.get(e, 0.0)
        n1, n2 = noise.get(e, (0.0, 0.0))
        th, k = MIX_ANGLE * w * n1, 1.0 + MIX_SCALE * w * n2
        c, s = math.cos(th), math.sin(th)
        ex, ey = k * (c * ox - s * oy) - ox, k * (s * ox + c * oy) - oy
        n = math.sqrt(ex * ex + ey * ey)
        if n > MAX_SHIFT * w:
            ex, ey = ex * MAX_SHIFT * w / n, ey * MAX_SHIFT * w / n
        believed[e] = (base_bel[0] + ox + ex, base_bel[1] + oy + ey)
    return believed


def search_frontier(walls: X.Walls, cmap: X.CognitiveMap, pos: XY, target: XY, blocked: bytearray):
    """PM6: the reachable frontier with the lowest path length plus distance to `target`, or None."""
    dist, _ = X.distances(walls, cmap, walls.cell_of(pos), blocked)
    best = None
    for k in X.frontiers(walls, cmap, blocked):
        if dist[k] == math.inf:
            continue
        cx, cy = walls.centre(k)
        cost = dist[k] + math.sqrt((cx - target[0]) ** 2 + (cy - target[1]) ** 2)
        if best is None or cost < best[1]:
            best = (k, cost)
    return best


def nearest_known(walls: X.Walls, cmap: X.CognitiveMap, blocked: bytearray, target: XY, radius: float = 3.0):
    """PM6: the seen, unblocked cell nearest `target` within `radius`, or None (ties by index)."""
    c = walls.cell_of(target)
    ci, cj = c % walls.nx, c // walls.nx
    r = math.ceil(radius / X.CELL) + 1
    best = None
    for j in range(max(0, cj - r), min(walls.ny - 1, cj + r) + 1):
        for i in range(max(0, ci - r), min(walls.nx - 1, ci + r) + 1):
            k = j * walls.nx + i
            if not cmap.seen[k] or blocked[k]:
                continue
            x, y = walls.centre(k)
            d = math.sqrt((x - target[0]) ** 2 + (y - target[1]) ** 2)
            if d <= radius and (best is None or d < best[1]):
                best = (k, d)
    return best and best[0]
