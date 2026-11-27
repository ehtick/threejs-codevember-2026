# 18 / Pendulum

Two Foucault pendulums swing in a procedural Notre-Dame d'Amiens on a clear day: chrome balls on 40 m wires, one over the labyrinth in the nave and one in the crossing between the transepts' portals, their swing planes turning with the Earth. Everything is generated in code: the building, its furniture, its stained glass and every material. The sunlight is live, and the light it bounces round the stone is baked into the vertices on the GPU at startup.

```sh
npm start
```

Open <http://localhost:8018/> in a WebGPU browser. There is no build step. The page loads Three.js revision `7260d88` from jsDelivr. `npm test` runs the Node checks of the geometry (Day 16's install, through the `node_modules` symlink).

## Controls

The camera tours the building from the start. Dragging, the walk keys or a pinch hands it over: drag to look, **W A S D** or the arrow keys to walk (**Shift** faster, **Q**/**E** to rise and sink), pinch to zoom on touch screens. The walker keeps to the floor of the plan and out of the piers. **R** returns to the tour, joining it where it passes nearest; the hint shows where the tour is in its loop. **Space** pauses, **M** turns the sound off and on, **H** hides the interface. Reduced-motion preferences start the scene paused. The **Settings** panel ([lil-gui](https://lil-gui.georgealways.com/)) holds the pendulums, the light, the materials, the colour grade and the display.

## The tour

A closed loop of about four minutes at a brisk walk (`viewer.js`): from the west end towards the first pendulum, down the south aisle past the pulpit, into the south transept, low across the crossing past the second pendulum, up the north choir aisle (looking down it at the windows mirrored in the floor), then a crane round the ambulatory, rising to 9.5 m behind the apse while always looking in at the sanctuary, down the south choir aisle and back through the nave, over the chairs and above the first pendulum. Positions and look targets are centripetal Catmull-Rom splines walked at constant speed; the view direction is averaged over the four seconds either side, so the camera eases into and out of every turn. The route was checked against the plan: on the floor, clear of the piers, the choir gate, the reach of both balls and the cones their wires sweep.

## The pendulums

`pendulum.js` solves the pendulum exactly rather than with the small-angle cosine: sin(θ/2) = k sn(K(k) − ω₀t, k), with Jacobi's elliptic functions. The swing plane turns as a Foucault pendulum's does, 2π sin φ per sidereal day at the latitude of Paris, sped up about 2000× so it makes a full turn in about a minute and the ball traces a rosette. The exact speed-up, and the tour's pace to within a couple of percent, are tuned so that the tour and both pendulums come round together: left alone, the page loops every 4 min 9 s (39 half-swings, with each plane turning through nine half-turns). Each swing is limited to what fits between the piers in its current direction. The crossing's pendulum first swings along the transepts, a quarter of a swing ahead of the nave's. The balls mirror the church through a reflection probe captured from the nave and box-projected from wherever the ball is. The 8 mm wires and the chandeliers' cords are drawn at least 1.5 pixels wide and faded by as much (Persson's phone-wire antialiasing), so they stay continuous lines instead of breaking into dashes.

## The building

`cathedral.js` lays out Amiens (1220–1288) on its 7.3 m module: a nave of seven bays with single aisles, a crossing under a star vault, transept arms with a rose in each end wall, a choir of four bays with double aisles, and an apse of seven sides with an ambulatory and seven radiating chapels. Main vessels rise to 42.3 m under quadripartite vaults. Piers are piliers cantonnés on octagonal plinths, with attic bases and crocket capitals; the elevation has the foliage frieze, the triforium and the clerestory of four lancets under oculi. Arch mouldings, tracery and the roses are swept profiles. Detail falls with height, so the stone stays within its budget of 850,000 triangles (`detail.js`, checked by the tests). The end walls' faces are laid in rows and columns, not ear-clipped slivers, so the baked light has vertices to sit on.

The three portals have jamb figures under canopies, a figure on the trumeau, an order of small figures round the arch, and a painted tympanum with Christ in majesty among saints and apostles. Their oak doors carry scrolled ironwork. `furnishings.js` adds the rest: rush chairs, the Baroque pulpit, two pier altars, the wrought-iron choir gate, the choir stalls and crystal chandeliers, the high altar under the Gloire (gilt clouds with cherubs round a sunburst), and the great organ in its Flamboyant case.

## Light

`sky.js` works in physical units: the sun is a directional light of 128,000 lux above the atmosphere, dimmed per channel through the air mass, and the sky is three's `SkyMesh` scaled until it lights level ground as a clear sky does. Sunlight entering through the stained glass takes its colour: the windows are drawn flat into an atlas, and the sun's ray looks up where it crossed the glass, so the pools of light on the floor are as detailed as the windows. The bounce light is baked per vertex after Kavan, Bargteil and Sloan's *Least Squares Vertex Baking* (`vertexbake.js`), with three's `RayTracedRadiosity` gathering rays from points spread over the triangles, then a regularised least-squares fit, so there is no unwrap and no seams. Moving the sun relights live and bakes again once it is still. GTAO darkens the corners. Nothing accumulates over frames: each frame is what it renders.

## Sound

`soundscape.js` is Web Audio only, starting with the first click, tap or key press as browsers require. Everything plays into a reverb of about seven seconds, generated as noise under a falling envelope and a falling cut-off, as a stone church this size rings. Soft organ chords in D Dorian come from the gallery at the west end through a 3D panner, so they are near and clear there and distant and wet from the choir: a principal in two ranks a little apart and a flute an octave up, a 16′ under the bass, a slow tremulant. They change every three half-swings by the pendulums' clock, thirteen chords three times round the loop, so the music loops with the page. Each ball has a dry rush of air that rises with its speed and is heard only near it, and a quiet low rumble keeps the pauses from being silent. `scripts/render-audio.js` renders the same sound offline along a video's camera path.

## Materials

Detail comes from a 128³ tileable noise volume baked once on the GPU (`noise-volume.js`). The limestone (`materials.js`) is laid out as ashlar or drums depending on the surface's curvature, with mortar joints, rounded and broken arrises, stains running across blocks, patina, rain streaks, soot, dust and damp, gilding in leaf squares and ultramarine webs sown with stars. Detail fades as a pixel outgrows it instead of sparkling. The floor is black and white marble, polished but worn where people walk, scratched and scuffed, reflecting the building in a planar mirror blurred by its roughness on a GGX-shaped lobe. The stained glass is a 13th-century medallion layout per lancet, with leads filtered over the pixel so they do not beat with it.
