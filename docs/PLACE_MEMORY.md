# Simulation spec: place memory, forgetting and mix-ups

EXPLORATION.md gave visitors a map built from what they see, and they kept it perfectly. Real people don't. They remember *places*: rooms and the landmarks in them, and where those are relative to other places. They don't remember the metric layout. Places they spent little time in fade, and their sense of where things are relative to each other drifts. This spec adds that to every exploring visitor. Requirements carry IDs (**PM1**, **PM2**, …), which the code and tests cite.

## Brief (as given)

As agents explore the space and repeat their exploration, they also need to "forget" or "mix up" where they have explored. In real life people memorise "places" rather than "spaces": they remember a space relative to the other key features of the environment, not by its absolute dimensions. So agents should slightly forget the places they have been less, or mix up the relative proximities of those places.

## Memory traces (PM1–PM3)

- **PM1. Traces.** A visitor keeps one memory trace per room it knows: a strength from 0 to 1, the number of times it has entered the room, and when the trace was last reinforced. Four times a second (with each look, EXPLORATION.md E2):
  - the room it stands in gains 0.025 × dt;
  - every other room it can see gains 0.006 × dt.

  Strength is capped at 1. Entering a room counts a visit.
- **PM2. Fading.** Strength halves every 75 s × (1 + visits). A room visited often fades slowly; a room glimpsed once fades fast.
- **PM3. Places, not spaces.** A landmark (artwork or screen) is remembered as strongly as the room it stands in.

## Forgetting and mixing up (PM4–PM5)

Both happen at the start of every run after the first, when the visitor arrives back at the Entrance. Run 1 is not affected: a visitor does not forget while it is still exploring for the first time.

- **PM4. Forgetting.** Every room whose strength has fallen below 0.2 is forgotten:
  - its cells become unknown again on the visitor's map. The room it stands in, and any room it has been in or seen in the last 30 s, is never forgotten;
  - the room drops out of the visitor's room list, along with doors it no longer knows both sides of.

  The visitor still knows the landmarks it saw there ("there was a sculpture somewhere"), but their place in memory is now weak.
- **PM5. Mixing up.** The visitor rebuilds where it believes each landmark is:
  - Landmarks are placed strongest first.
  - Each is anchored to the strongest landmark already placed within 12 m of it, or to the Entrance if there is none.
  - Its offset from the anchor is rotated by up to 35° and stretched or shrunk by up to 35%, both scaled by its weakness (1 − strength) and a random draw in [−1, 1] made for this run.
  - Each relation adds at most 4 m × weakness of error.

  Weak landmarks therefore drift relative to strong ones, and errors build up along chains of weak places: relative proximities get mixed up. Strongly remembered landmarks stay close to the truth. When the visitor sees a landmark again, its belief snaps back to the true position.

## What memory changes (PM6–PM8)

- **PM6. Looking for things.** On an interest route (EXPLORATION.md E8–E9), a visitor heads for where it *believes* a stop is:
  - to the known cell nearest the believed position (within 3 m), if there is one;
  - otherwise towards the frontier that minimises path length plus distance to the believed position (searching).

  As soon as the stop comes into view, the visitor knows where it really is and goes to it as before. It logs "finds X, N m from where it remembered" when the belief was off by more than 1 m. After 4 searches without seeing the stop, it gives up ("cannot find X") and the stop is marked ✗ on its route. With nothing left to explore, a search walks to a known spot 3–6 m from the believed position and looks around.
- **PM7. Choosing and ordering interests.** Interests (E8) are scored with time in view × the strength of that landmark's room, so a forgotten place is rarely chosen. The visiting order is the shortest by *straight-line distances between believed positions* from the Entrance to the Checkout, so a mixed-up memory can give a roundabout route.
- **PM8. Forget the map** (E12) also clears the traces and beliefs.

## In the page (PM9)

- **PM9.**
  - **Map overlay (E11):** seen cells are tinted more strongly the better their room is remembered. A landmark whose believed position is more than 0.3 m off is drawn as a small ring where the visitor believes it is, joined to the true position by a thin line.
  - **Window (E12):** a **Memory** line: rooms remembered (strength ≥ 0.2) out of those known, and how many landmarks are mixed up by more than 1 m.
  - **Log:** in the Exploration category, for example:
    - "V-005 has forgotten Gallery 4, Gallery 5";
    - "V-005 mixes up Installation g4 (2.3 m), Exhibit l1 (1.6 m)";
    - "V-005 is looking for Exhibit l2";
    - "V-005 finds Exhibit l2, 2.1 m from where it remembered";
    - "V-005 cannot find Installation g8".

## Code (PM10)

- **PM10.** `spatai/memory.py` holds the pure functions (traces, fading, forgetting, believed positions, search frontier, nearest known cell), ported to `js/memory.js`. `tests/test_js_parity.py` checks the two agree, and `tests/test_memory.py` tests the requirements. `js/explorer.js` applies them.
