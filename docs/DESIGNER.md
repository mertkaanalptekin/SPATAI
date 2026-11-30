# Exhibition designer: spec

A tool that designs exhibition layouts from the behaviour the simulation models. A layout is "emerged" inside a given building shell by growing galleries for an exhibition program, then walking simulated visitors through it (EXPLORATION.md, PLACE_MEMORY.md) and refining the galleries until the pieces that matter most are perceived and remembered best. Requirements carry IDs (**D1**, **D2**, …), which the code and tests cite.

This lives on the branch `claude/exhibition-designer`; the simulation stays on `claude/gifted-hypatia-az4tew`. The designer is `designer.html`; the simulation page (`index.html`) is unchanged and links to it.

## Brief (as given)

1. The simulation should run inside predetermined 3D models of potential exhibition spaces (Rhino or Blender). If none is imported, offer a set of mock-up spaces.
2. If an exhibition needs a linear narrative, the space must provide it through connected sequential galleries.
3. Certain pieces (a fan favourite or a very popular installation) get specialised galleries, designed for how visitors perceive them.
4. The design is based on how visitors actually explore and perceive the space: each gallery "emerges" to give the best spatial experience, following the priorities assigned to galleries, parts or pieces.
5. Every piece can be specified by its dimensions. Anything unspecified gets a default or random value.
6. A finished space can be exported as a 3D file (.3dm, .obj) and as a CAD drawing with industry-standard layers.

## Site (D1–D4)

- **D1. Site model.** A site is a building shell reduced to what the layout needs:
  - a 1 m grid mask of usable floor;
  - a clear height;
  - an entrance and an exit cell on the boundary;
  - optional *cuts*: grid edges that must stay walls (e.g. so a ring building is walked round, not straight across).
- **D2. Mock-up sites,** used when nothing is imported. Each has an entrance and an exit.

  | Site | Size | Entrance → exit |
  | --- | --- | --- |
  | **Long Hall** | 48 × 14 m, h 4.5 m | west end → east end |
  | **Square Loft** | 32 × 32 m, h 6 m | south side, both ends |
  | **L-Wing** | 40 × 14 m arm and a 14 × 26 m leg, h 4.5 m | arm end → leg end |
  | **Courtyard Ring** | 36 × 30 m around a 16 × 12 m void, h 5 m | south side, either side of a cut |

- **D3. Importing a model.**
  - **.obj** (Blender, Rhino and most tools export it) and **.3dm** (Rhino; read with rhino3dm.js) are accepted.
  - The user chooses the up axis (Y for Blender's default OBJ export, Z for Rhino) and the unit (m, cm, mm, ft).
  - The floor footprint is every triangle within 0.3 m of the lowest level, rasterised onto the 1 m grid. If there are none, all geometry is projected to the floor.
  - The clear height is the model's height, capped to 3–12 m.
  - The entrance and exit default to the boundary cells nearest the model's minimum and maximum x; the user can move them by clicking the boundary.
- **D4.** The site and its source file name are shown in the 3D view. The imported mesh is drawn faintly, so the layout can be checked against it.

## Exhibition program (D5–D8)

- **D5. Pieces.** Each piece has:
  - an id and a name;
  - a kind: **painting** (on a wall), **screen** (on a wall), **sculpture** (free-standing) or **installation** (free-standing, large);
  - width, depth and height in metres;
  - a priority from 1 (filler) to 5 (the fan favourite or the most popular piece);
  - the section it belongs to.
- **D6. Defaults and random values.** A dimension left empty is filled by kind, with either the middle of the kind's range (*default*) or a seeded random value in it (*random*):

  | Kind | Width | Depth | Height |
  | --- | --- | --- | --- |
  | Painting | 0.6–2.4 | 0.05–0.1 | 0.5–2.0 |
  | Screen | 1.6–3.0 | 0.1 | 1.0–1.8 |
  | Sculpture | 0.5–1.5 | 0.5–1.5 | 0.8–2.2 |
  | Installation | 2–6 | 2–5 | 2–3.5 |

  A missing priority is 2; a missing section is the first.
- **D7. Sections and narrative.** Sections are listed in order. With **linear narrative** on, the galleries follow the section order in one chain, entrance to exit. Each gallery opens only into the previous and the next, so the story cannot be walked out of order. With it off, galleries of a section open into every neighbouring gallery.
- **D8.** The program is edited in tables, and can be saved and loaded as JSON. A demo program (five sections, twenty pieces, two priority-5 highlights) is loaded at start.

## Galleries emerge (D9–D14)

- **D9. Gallery list.**
  - Each section gets one gallery, or several of up to 140 m² each when it holds a lot.
  - Every priority-5 piece gets its own dedicated gallery, placed at the end of its section: the climax of that part of the story.
- **D10. Target area of a gallery:**
  - the area its wall pieces need: wall length Σ(width + 1.2 m), on a roughly square plan with two 1.6 m doors;
  - plus the floor that its free-standing pieces need: (w + 2c)(d + 2c) × 2, with clearance c = max(1, 0.5 h);
  - times 1 + 0.15 × (highest priority − 2);
  - at least 24 m².
  - A dedicated gallery is sized for viewing: viewing distance D = max(3, 2 × the piece's largest dimension), area (w + 2D)(d + 2D).

  Targets are scaled together so the galleries fill the site.
- **D11. Growth.**
  - **Start:** cells are ordered by their position along the way from entrance to exit, and handed out in that order, so galleries begin as bands in narrative order. The position is d_entrance / (d_entrance + d_exit), using walking distances that respect cuts.
  - **Growth:** galleries then compete for boundary cells in a seeded simulated annealing. A cell may change gallery only if both galleries stay in one piece. The energy adds up:
    - area error: (A − T)² / T, weighted by priority;
    - perimeter (compactness);
    - corners: every corner of a gallery boundary costs 2, which pulls galleries towards rectangles;
    - slivers: a cell whose gallery stops on both sides (left and right, or above and below) costs 3, so no part of a gallery is 1 m wide;
    - a large penalty when two consecutive narrative galleries no longer share at least 2 m of wall.

    The area error is weighted 1 + 0.5 × (priority − 1), so high-priority galleries get their area first.
- **D12. Doors** are placed after growth.
  - **Narrative (D7):** one door between each pair of consecutive galleries, plus the entrance into the first and the last into the exit, so the chain is the only route.
  - **Placement:** each door goes in the middle of the longest straight stretch of shared wall. Out of a gallery holding a priority-4+ piece, the door to the next gallery goes on the stretch farthest from where visitors came in, so the walk through passes the piece. This was the design move that most raised the fan favourite's time in view.
  - **Width:** 1.6 m, or 2.4 m into a dedicated gallery.
- **D13. Placing pieces**, by priority, highest first:
  - Wall pieces go on the straight wall runs that keep 0.6 m clear of doors and of other pieces. The best run is the one facing the entry door, so the most important piece is what a visitor sees on entering.
  - Free-standing pieces go on cells clear of walls (0.8 m), doors (2 m) and other pieces by their clearance. In a tight gallery the clearances relax in steps, down to 0.2 m from walls and 1 m from doors. In a dedicated gallery, the piece sits on the entry axis at the viewing distance; otherwise as far from walls and other pieces as possible.
  - A free-standing piece only goes where a walkable passage, clear of every piece's 1.2 m keep-clear zone, still joins all the gallery's doors.
  - A piece that does not fit makes its gallery's target grow by 25% and the layout re-grow from its current cells, up to three times (for a quick layout and for every emergence candidate). A piece that still does not fit is reported as unplaced.
- **D14. Emergence loop.**
  - **Round 1:** grow, place and evaluate one layout.
  - **Each later round:** make three variants of the best layout so far, evaluate them, and keep the best layout seen. The variants:
    1. raise by 20% the target of each gallery whose priority-3+ pieces are perceived more than 15% below what their priority asks for (D16), or that could not hold a piece, and re-grow from the current cells;
    2. re-grow from scratch with a new seed and the same targets;
    3. like 1, also shrink by 10% the galleries whose priority-1–2 pieces are perceived well above expectation, and re-grow from scratch.
  - Every evaluation uses the same simulated visitors (the same seed), so differences in score come from the layouts, not from the visitors.
  - The user sets the number of rounds (default 4, so 10 layouts), visitors per evaluation (default 6) and the seed. The loop runs in a Web Worker, and progress and the score are shown after each round.

## Perception (D15–D17)

- **D15. Evaluation.** Simulated visitors walk each layout with every agent behaviour of the simulation (D22–D28): the simulation's own mind (`js/explorer.js`: vision cone, own map, place memory), personal space, staff and artwork calls, and screens.
  - They enter 8 s apart.
  - Visitors keep 1.2 m clear of free-standing pieces' footprints; paintings and screens on walls are walked past.
  - A piece's popularity raises everyone's taste for it: taste × (0.4 + 0.3 × priority). Famous pieces draw visitors, which the simulation's E7 taste alone does not model.
  - Viewing distance is 1.5 m for wall pieces; for free-standing pieces, max(1.5 m, half the footprint's diagonal + 1.3 m), so viewing circles stay clear of the guard ring.
  - Between run 1 and run 2 the visitor is away for 120 s, so place memory fades (PLACE_MEMORY.md).
 Each visitor does run 1 (explore) and run 2 (interest route). Recorded per piece:
  - time to first sight;
  - total time in view;
  - whether it was chosen as an interest in run 2;
  - how strongly its gallery is remembered at the end of run 1.

  Recorded per gallery: entries, and the order in which narrative galleries were first entered. Recorded per cell: how often it was seen and walked.
- **D16. Score.**

  Each piece gets a perception figure, the mean of three measures:
  - view time / the best piece's view time;
  - interest rate;
  - memory strength.

  It should reach (priority / 5) × 0.8.

  The score is 100 × Σ priority × min(1, perception / expected) / Σ priority, minus:
  - 15 per narrative violation (galleries first entered out of order, averaged over visitors);
  - 10 per unplaced piece;
  - 5 per priority-4+ piece crowded by more than 4 visitors at once;
  - 10 per visitor trapped by the layout (no movement for 30 s outside a pause);
  - 15 per narrative link that could not be made (D12);
  - 3 per artwork call per visitor (D26);
  - congestion: 0.25 per second of personal-space stops per visitor beyond 10 s, at most 10 (D25).
- **D17. Results view.**
  - A per-piece table: priority, perception, expected, view time, interest rate, memory.
  - The score and its breakdown.
  - Heatmaps of where visitors looked and walked.
  - A button that walks visitors through the layout live, with vision cones.

## Every agent behaviour of the simulation (D22–D29)

The designer's visitors and staff behave as in the simulation. Both the evaluation (D15) and the live view use one crowd engine (`js/designer/crowd.js`), so what you watch is what is scored.

- **D22. Visitors.** Each visitor has the simulation's mind (`js/explorer.js`):
  - a vision cone and near sense, and its own map (EXPLORATION.md E1–E3);
  - exploring on run 1, then an interest route (E5–E10);
  - place memory: fading, forgetting and mixing up (PLACE_MEMORY.md PM1–PM8).

  Visitors enter at the entrance 8 s apart (4 s in the live view).
- **D23. Runs.**
  - After leaving through the exit, a visitor is away (off the floor) for 120 s (20 s in the live view), then comes back for run 2. Leaving after run 2 is for good.
  - A visitor that cannot move for 30 s outside a pause, a stop or a guard order is *trapped by the layout* and leaves. The score counts it (D16).
- **D24. Staff.** One staff member per three galleries (1–4), and more can be added in the live view.
  - **Posts:** in every third gallery from the second. A post is about 0.8 m from a wall, as far as possible from the doors and the line between them, and 1.5 m clear of pieces.
  - **Knowledge:** staff know the building and walk on the whole floor.
  - **Giving way:** an idle staff member that a visitor has been stopped for (more than 1 s) steps 1.2 m aside, then returns to the post 8 s later.
- **D25. Personal space** (PROXIMITY_RULES.md P2–P5):
  - an agent closer than 1 m to another and closing in faster stops, and walks on when clear;
  - after 2 s it plans around the other (keeping 1.4 m on its side), side-stepping if even the new path closes in;
  - staff on a call and visitors stepping back are exempt.
  - **Physical limits:** agents keep from overlapping, walls are solid (moves slide along them), and an agent that makes no progress for 2 s while trying to walk plans around the nearest agent.
- **D26. Artwork calls** (P6–P9), run by the simulation's `ArtworkGuard` through an adapter for designed buildings.
  - **Breach:** a visitor closer than 1 m to the *footprint* of a free-standing piece.
  - **Response:** the nearest free staff member by walking distance comes to 1.3 m from the visitor, and the visitor steps back to 1.6 m clear of the footprint. A visitor who leaves first cancels the call. The most urgent breach is served first.
  - **Keep-clear:** visitors plan 1.2 m clear of free-standing footprints, so walking past does not set the guard off.
- **D27. Screens.** A screen turns ON when a visitor is within 2.5 m of it in its gallery, with fewer than 20 visitors in that gallery. It turns OFF 3 s after that stops being true.
- **D28. Logs and movement.** Every agent keeps an activity log, and there is a global log. The categories are those of the simulation (MOVEMENT_PREPOSITIONS.md M12):
  - rules: screens, arrivals and departures;
  - proximity: stops, walks on, giving way, calls;
  - location: galleries entered;
  - movement: toward, away from, around, tracked as in M1–M6;
  - exploration: discoveries, runs, forgetting, mix-ups, searches.

  Pieces are named in log lines.
- **D29. Live view.** *Walk visitors* runs the crowd in the 3D view, with a visitor count, *＋ Visitor*, *＋ Staff*, pause (Space), a speed from ×1 to ×16, and the visits of D38. It shows:
  - agents with labels carrying their main movement relation (M10);
  - personal-space rings on stopped agents, or on everyone (an option);
  - a red ring 1 m outside the footprint of a piece with an open call, and a dashed line from its staff member to the visitor;
  - screens lit while ON;
  - vision cones and movement lines for agents with an open window, or for everyone (two options).

  Clicking an agent opens its window (up to three; Esc closes the newest). The window shows:
  - its gallery and state;
  - its movement relations;
  - for visitors: run, phase, share seen, galleries and pieces found, memory, and the route with stops ticked;
  - its activity.

  The newest visitor window also draws that visitor's own map on the floor: fog where it has not looked, galleries tinted by memory strength, its trail, rings on spotted pieces, misremembered positions joined to the truth, and its route. A **Log** tab holds the global log with category filters (movement off by default). The status bar counts visitors, staff, stopped agents, open calls, screens on, and visitors exploring or on a route.

## Footprints, models, editing and drawing tools (D30–D35)

The designer works like the CAD and modelling programs that architects and interior designers use: a plan view, layers, snapping, exact values in a properties palette, undo, and measuring.

- **D30. Footprints.** A piece's footprint is its w × d rectangle, turned by its rotation, or the convex hull of its imported model (D31). Every proximity rule measures against the footprint:
  - the artwork guard (D26: closer than 1 m) and the keep-clear zone (1.2 m);
  - the passage check of placement and editing;
  - the DXF exhibit outline (A-EQPM-EXHB).

  The guard ring is drawn as the footprint pushed out by 1 m, with round corners (a Minkowski sum with a 1 m disc).
- **D31. Piece models.** A sculpture or installation can carry an imported 3D model (.obj, or .3dm through rhino3dm.js), with an up axis and a unit as for sites (D3). Wall kinds become installations when given a model.
  - **Normalising:** the model is centred on its footprint and stood on the floor. Its width, depth and height come from its bounds. Its footprint is the convex hull of its vertices seen from above. Models with more than 60 000 triangles are thinned. Models larger than 40 × 40 × 20 m are refused (usually a wrong unit).
  - **Use:** the model is used in placement, in the crowd (D25–D27), in the score, in the view, and in every export (OBJ, 3DM: the mesh itself; DXF: its hull).
  - **Interface:** ⬆ in the program table, or *Import 3D model…* in Properties. Programs save the model with the piece.
- **D32. Editing pieces.**
  - **Select and move:** click a piece to select it, and drag it to move it. Free-standing pieces snap to the grid. Wall pieces slide along the nearest wall of the gallery under the pointer, facing in.
  - **Checks while dragging:**
    - *outside* (not wholly inside one gallery, or within 0.1 m of its walls) and *overlap* (with another piece) turn the piece red and are not allowed: the piece goes back on drop;
    - *passage* (no walkable way left between the gallery's doors, with the keep-clear zones) turns it amber and is allowed with a warning.
  - **Turn:** ] and [ turn a free-standing piece by 15° (see D37 for move, rotate and scale).
  - **Properties palette** (docked at the top of the side panel, so it never covers the drawing): X, Y, rotation (degrees), width, depth, height (from the model when there is one), priority, footprint and guard-ring areas, and the current issues. Values are applied when allowed.
  - **Undo:** Ctrl+Z and Ctrl+Y undo and redo moves, turns, property changes, models and measurements.
  - **Evaluate this layout:** scores the layout as edited, with the same evaluation as D15–D16. After an edit, the score shown is marked as being for the layout before.
  - Editing is off while visitors walk.
- **D33. Views, layers and snapping.**
  - **Views:**
    - *Plan:* top, orthographic, north up; left-drag pans.
    - *Axo:* orthographic, turnable.
    - *3D:* perspective.

    Keys: T, I, P; Z zooms to the extents.
  - **On-screen aids:** a scale bar, a north arrow, and the cursor's X/Y in metres in the status bar.
  - **Layers:** gallery floors, walls, doors and swings, exhibits, gallery labels, narrative route, guard rings, screen ranges, measurements, grid on the floor, backdrop grid (D37), imported building model, agents. A section cut at 1.2 m shows the plan as cut.
  - **Snapping:** to a grid (none, 0.1, 0.25, 0.5 or 1 m), and to endpoints and centres: site corners, wall ends, door edges and centres, piece corners and centres, and measurement points. A marker shows the snap; S toggles snapping.
- **D34. Proximity, seen.**
  - **On the plan:**
    - the 1 m guard ring of every free-standing piece (D30);
    - the 2.5 m range of every screen, lit while the screen is ON.
  - **Live:**
    - the guard ring of a piece with an open call;
    - personal-space rings;
    - in each agent window, the distance to the nearest agent, to the nearest footprint and to the nearest screen, against the rules.
  - **Rules tab:** each rule in words, with what is happening under it now:
    - pairs closer than 1 m and who stopped;
    - open calls with their phase and staff member;
    - screens with ON/off and their nearest visitor.
- **D35. Measuring.**
  - **Distance (D):** a chain of points, with each segment's length and a running total.
  - **Area (A):** a polygon, with its area and perimeter.

  Click to add points (snapped as in D33). Double-click or Enter finishes, Backspace removes the last point, and Esc cancels, then leaves the tool. Measurements stay until cleared, undo like edits, and export to the DXF on A-ANNO-DIMS.

## Walls off the grid, move/rotate/scale, visits (D36–D39)

- **D36. Walls off the grid.** Galleries still grow on the 1 m grid (D9–D10), but walls need not follow it. A *free wall* is a polyline (straight, angled or curved) with a thickness and a height, laid over the grid. After placement, Emerge adds three gestures, each an option in the Emerge tab:
  - **Rotunda:** a curved wall around the central (priority 4+) free-standing piece of a dedicated gallery.
    - It stands 1.1 m outside the piece's keep-clear zone, and is open toward each of the gallery's doors (2.6 m openings).
    - Where the whole circle does not fit, the arcs that do fit wrap the piece: at least 1.5 m each, and at least 40% of the circle in all.
    - The piece may be moved to the middle of its gallery for it, if that place is allowed (D32).
  - **Splayed passage:** two 1.3 m walls at 45°, flaring from the jambs of each door between galleries into the gallery it leads to.
  - **Chamfered corner:** a 1.2 m wall at 45° across each convex corner of galleries over 24 m², where both walls run straight past it and no door is near.

  A gesture is kept only where it fits and leaves the layout usable:
  - **Fit:** it stays inside its gallery, clear of the gallery's walls, other free walls and doors. It keeps out of free-standing pieces' keep-clear zones, and 0.45 m from wall pieces.
  - **Use:** visitors can still reach every gallery, the exit, and every piece (a free-standing piece within 2.2 m of its footprint, a wall piece within 2.2 m), from the entrance.

  You can also draw walls:
  - **L:** straight walls (click points; double-click or Enter finishes);
  - **C:** curved walls (click the start, the end, then a point on the curve: the arc through the three).

  Free walls work like any other wall:
  - **Crowd:** they close every 0.5 m cell-to-cell step they cross, for walking and for sight (D25, E2).
  - **Pieces:** a piece may not stand in one (*overlap*), and they count in the passage check (D32).
  - **Exports:** they are in the OBJ and 3DM as meshes on A-WALL, and in the DXF as outlines on A-WALL.
  - **Issues:** a free wall is checked for *outside* (off the floor), *overlap* (through a piece) and *passage* (it stops visitors reaching a gallery, the exit or a piece). The first two are not allowed; the third warns.
- **D37. Move, rotate, scale.** A tool palette on the left holds the tools, with icons:
  - **Select (Q):** click selects; dragging turns and pans the view.
  - **Move (W, the default):** drag a piece or a wall. A red arrow (X, east) and a green arrow (Y, north) move along one axis; the square at the centre moves freely. Positions snap to the grid while snapping is on.
  - **Rotate (E):** drag around the ring. 15° steps while snapping is on, else 1°. Wall pieces do not turn.
  - **Scale (R):** drag a corner handle away from or toward the centre: one factor (0.2–5) for width, depth and height, in 0.05 steps while snapping is on. A model's mesh and footprint scale with it, and the program takes the new size.
  - **Draw:** wall (L), curved wall (C), distance (D), area (A), clear measurements.

  The tools work the same on pieces and on free walls, with the checks of D32 and D36 live while dragging. Properties of a wall: centre, thickness, height, length, delete. **Delete** removes a selected wall, and **[** / **]** turn the selection by 15°. A faint **backdrop grid** (1 m and 5 m lines, fading with distance) lies under the building, on its own layer.
- **D38. Visits and forgetting, live.** In the live view:
  - **Visits:** each visitor comes for several visits (2, 3, 4 by default, 6, or no limit), away for a set time between them (90 s by default). Its memory fades while it is away (PLACE_MEMORY.md PM2: half-life 75 s × (1 + visits)).
  - **Arrivals:** a new visitor arrives for each one that leaves for good (an option, on by default), so the floor never empties.
  - **Seeing memory:**
    - each visitor's window shows its memory of each gallery as a bar, with the 20% line below which the gallery is forgotten at the start of the next visit, and the visit number;
    - for 8 s after a visitor forgets galleries or mixes up places, its label says so, and labels carry the visit number;
    - the Rules tab explains the memory rule and lists visitors with galleries fading below 20% or places mixed up;
    - the status bar counts visitors away, galleries forgotten and mix-ups.
  - **Speed:** ×1, ×2, ×4, ×8 or ×16.

  The evaluation (D15) is unchanged: two visits, 120 s apart, no new arrivals.
- **D39. Zigzag walls straightened.** Where two grid-grown galleries meet on a slant, their shared wall zigzags in steps. Before the other gestures (D36), each stepped wall between two galleries is straightened where it can be (an option, *Straighten zigzags*, on by default):
  - **Zigzags:** 3 or more steps going one way in x and one way in y, with 2 or more jogs of 2 m or less, become one straight wall from the first corner to the last. The longest such run is taken first.
  - **Single jogs:** a step of 2 m or less between two walls running the same way becomes a short angled ramp, from 1–2 m before the step to 1–2 m after it. The long walls stay straight.
  - **Kept only when:**
    - the new wall stays within 1 m of the steps, inside the two galleries, clear of free-standing pieces' keep-clear zones (wall pieces: 0.4 m), at least 0.8 m from doors, and clear of other free walls;
    - no door is on the steps and no wall piece hangs on them;
    - every piece stays on its own gallery's side;
    - visitors can still reach everything (D36).

  The steps' grid walls are removed everywhere: the 3D view, the exports (A-WALL), the DXF gallery outlines (A-AREA), and the walls pieces can hang on (D32). For the crowd, each 0.5 m cell next to the new wall belongs to the gallery on its side of it. The floor colours are split along it. A straightened wall follows its galleries and cannot be moved by hand; switch the option off and lay out again to bring the steps back.

## Export (D18–D20)

- **D18. OBJ.** Metres, Y up. Named objects:
  - floor slabs per gallery;
  - walls as 0.2 m thick boxes to the clear height, with door openings and a lintel above doors 2.4 m high;
  - pieces as boxes.

  Groups follow the D20 layer names.
- **D19. 3DM** (Rhino, written with rhino3dm.js). Metres, Z up, the same objects as meshes on the D20 layers, with the gallery names as object names.
- **D20. DXF plan.** AutoCAD R12 ASCII, metres, on AIA CAD Layer Guidelines / US National CAD Standard layer names:

  | Layer | Colour | Contents |
  | --- | --- | --- |
  | A-WALL | 7 | wall outlines (closed polylines) |
  | A-DOOR | 3 | door leaves and 90° swings |
  | A-FLOR-OTLN | 8 | site outline |
  | A-AREA | 4 | gallery boundaries |
  | A-AREA-IDEN | 2 | gallery name, section and area |
  | A-EQPM-EXHB | 6 | exhibit footprints |
  | A-ANNO-TEXT | 7 | exhibit labels |
  | A-ANNO-SYMB | 1 | narrative route arrows |
  | A-ANNO-DIMS | 7 | overall dimensions, and the user's measurements (D35) |

## Code and tests (D21)

- **D21.**
  - **Code:** the designer's core is pure JavaScript in `js/designer/`:
    - `program.js`, `sites.js`, `importers.js`;
    - `layout.js` (growth and doors), `placement.js`;
    - `crowd.js` (every agent behaviour, D22–D28), `evaluate.js`, `emerge.js` (the loop), `live.js` (the live view, D29);
    - `shapes.js` (footprints and piece models, D30–D31), `edit.js` (moving pieces, D32), `measure.js` (D35), `freewalls.js` (walls off the grid, D36, D39);
    - `export-obj.js`, `export-dxf.js`, `export-3dm.js`.

    The page is `designer.html` with `js/designer/app.js`. The evaluation reuses `js/exploration.js`, `js/memory.js` and `js/explorer.js` from the simulation, which stay parity-tested against Python. The designer itself is JavaScript-only.
  - **Tests:** Node tests in `tests/js/designer/` cover the requirements (the page's views, layers, dragging and measuring are covered by browser tests). `tests/test_designer.py` runs them, and validates the DXF with ezdxf and the 3DM with rhino3dm when those are installed.
