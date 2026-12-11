# Folio — a fox pet for DeepSeek Harness

Folio, from [`Alih-b/fox-pet`](https://github.com/Alih-b/fox-pet), ported from
Omarchy/Quickshell to the DSH Web GUI as a dynamic Cordis client plugin.

## What is here

The atlas, `pet.json` and `frame-names.json` are **not vendored here**. They are
canonical at the repository root under `assets/`, shared with the Quickshell
plugin, and this port resolves them from there — the host half by path, the
suites by walking up (`test/find-assets.mjs`, and the same walk in
`test/classify-idle-eyes.py`). The port keeps no copy of the atlas.

| Path | What it is |
|---|---|
| `fox-pet.host.js` | Host half of the plugin — the sprite route and its `fs` read. |
| `fox-pet.client.js` | Client half of the plugin — the animation engine and interactions. |
| `test/find-assets.mjs` | Locates the repository's `assets/` from either layout. |
| `LICENSE` | MIT, matching the upstream `manifest.json` declaration. |
| `test/simulate-source-shape.mjs` | Evaluates both halves, checks the plugin shape and the no-bare-globals rule. |
| `test/simulate-engine.mjs` | Headless run of the real client body for ~1 h, asserting invariants. |
| `test/simulate-idle.mjs` | Samples ~32 min of idle and checks the blink and sit choreography. |
| `test/simulate-interactions.mjs` | Drives the real pointer/mouse handlers through a re-rendering React stub. |
| `test/simulate-render-styles.mjs` | Validates the CSS the component emits. |
| `test/classify-idle-eyes.py` | Measures eyes-open/closed per idle frame from the atlas. |
| `test/dump-idle.mjs` | Prints the drawn sequence with durations, for judging a loop by eye. |
| `test/verify-deployed.sh` | Runs every suite against the deployed Package, not the file. |

A Dynamic Cordis Package is a function body handed to the evaluator, so it has no
file of its own to resolve a relative path against and no access to the
environment. The host half therefore searches the registered DSH workspaces in
registry order for `assets/spritesheet.webp`, and reports where it landed:

```
fox-pet: atlas resolved to /home/zerobyte/pet/assets/spritesheet.webp
```

Register the repository as a workspace and the port finds its own atlas. If
nothing is found the route answers 500 with the reason, and the client falls back
to the upstream URL — so a firewalled install shows the fallback emoji rather than a
blank. `harness.handle('sheet-info')` reports the resolved path and byte length.

The two `fox-pet.*.js` files are the bodies of the running Cordis Package
(`petfox-1`); `cordis_inspect_self` returns the same text. They are plain
function bodies, not modules: the host one is the body of `code.host` and the
client one is the body of `code.client`. That is why `simulate-source-shape.mjs`
stands in for the parse and lint checks a module would normally get.

## Installing into DSH

One command from the repository root does the whole install:

```bash
./install.sh dsh
```

It builds `lib/client.js` from `fox-pet.client.js`, runs the full test suite,
and then installs into `$DSH_HOME/profiles/web` — everything the runtime reads:
the `link:` dependency, the `dsh.profile.bundles` entry, the
`node_modules/dsh-fox-pet` symlink and the lockfile row. Then restart the
profile once:

```bash
dsh web
```

The host half registers `/fox-pet/spritesheet.webp`; the browser half registers
the fox in the `shell.overlay` slot.

For a different profile, `DSH_FOX_PET_PROFILE=name ./install.sh dsh`. The
installer can be re-run at any time; it is idempotent and repairs a stale
install (see below).

What it installs, mechanically, if you would rather do it by hand — a `link:`
dependency and a bundles entry in the profile's `package.json`:

```json
"dependencies": { "dsh-fox-pet": "link:/path/to/this/checkout/dsh" },
"dsh": {
  "profile": {
    "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-fox-pet"]
  }
}
```

…plus `node_modules/dsh-fox-pet` symlinked at that directory. `dsh plugin
--profile web add dsh-fox-pet@link:…` writes the dependency but not the bundles
entry, which is why the installer does all of it in one step.

Two declarations make this work, and both are required:

- **`dsh.bundle.patch`** — DSH activates a third-party plugin as a *bundle*. The
  package ships `cordis.patch.yml`, and the profile names the package in
  `dsh.profile.bundles`. A row written by hand into the profile's own patch is
  not enough: it composes without error but the plugin never loads.
- **`dsh.client.platform`, plus `exports["./client"]`** — the browser half is
  discovered by the host's client module system from the Loader's entries and
  served under `/plugins`. Without them the host half works and the fox never
  appears.

`link:` installs a symlink rather than a copy, so the host half keeps reading the
repository's canonical `assets/` — there is no second copy of the atlas.

Check the install without restarting your own server by booting a throwaway
instance on another port:

```bash
dsh --profile web --port 3099 --no-open
curl -sI http://127.0.0.1:3099/fox-pet/spritesheet.webp          # 200, the atlas
curl -s  http://127.0.0.1:3099/plugins/??dsh-fox-pet/client.js   # the browser bundle
```

Both are served without the session cookie: plugin routes are matched before the
shipped static fallback, which is where browser authentication lives.

`lib/client.js` is generated. Edit `fox-pet.client.js` and run
`npm run build:client`; `npm test` fails if the two disagree.

The profile's `link:` **is** the install, and a stale one is invisible: every
suite passes, the rebuild succeeds, and the browser keeps serving a second copy
of the package. That happened — the link pointed at a *different* checkout, so
fixes committed here never reached the pet while everything stayed green.
`test/verify-install.sh` asserts the four things that rot independently (the
specifier, the resolved symlink, the lock entry, and whether the bundle is older
than its source); `--fix` repairs them, and `install.sh` runs it. **If the pet
stops reflecting a change you just made, run this first.**

## Checks

```bash
npm test                 # all five suites, no dependencies, no network
npm run test:eyes        # regenerate the eye-state fixture from the atlas and compare
npm run idle:dump        # print the drawn frame sequence with durations
npm run verify:deployed  # the same suites against the deployed Package
npm run verify:install   # the profile link still resolves to this checkout
```

`npm test` runs: source shape, bundle load, engine invariants (225000 ticks),
idle/sit choreography, emitted CSS, the joint rig, the greeting motion probe and
the interaction assertions. It needs nothing but Node.

`test:eyes` is the one script that wants Pillow, because measuring the atlas means
decoding a webp. It is deliberately outside `npm test`: the eye state `npm test`
reads is a committed fixture (`test/idle-eye-state.json`) generated from the atlas,
and `test:eyes` regenerates it and asserts it still matches. When Pillow is absent
it reports SKIP rather than failing a checkout that has every right to run the
suite. Run it after the artwork changes; `UPDATE_FIXTURE=1` rewrites it.

`simulate-engine.mjs` also diffs the in-source `ROWS` table against the upstream
`assets/pet.json` row by row, so a bad transcription of the atlas layout cannot
pass silently.

Any suite also accepts `FOX_CLIENT=<path>` to run against a specific artifact, which
is how `verify:deployed` points them at the extracted Package.

`verify:deployed` decompresses the session transcript, pulls the newest
`cordis_define` call back out of it, and runs every suite against exactly the
text the browser received. It has caught two real incidents: a mismatched
`fallV` reset, and a dropped `buildAnims()` call that left every animation
lookup undefined and crashed the fox in the browser. The workspace file and the deployed Package are
two separate copies, and drift between them is invisible until it misbehaves —
as the `n.mode !== 'sleep'` clause below showed.

`simulate-render-styles.mjs` exists because of a real defect. The sprite window
is positioned by an inline `transform`, and the first version built that string
with one `)` too many:

```js
transform: 'translate(' + (-col * CW) + 'px,' + (-row * CH) + 'px)' + ')'
// -> "translate(-230.4px,-249.6px))"  — invalid, so the browser DROPS the declaration
```

A dropped declaration is invisible: the engine still advanced its frames, the
`<img>` still loaded, and the parent still animated `left`, so the fox appeared
as one frozen frame sliding along the x axis, with no emotes on click. State
tests cannot catch that; only inspecting the emitted CSS can. The suite asserts
balanced parentheses in every style value and that the sprite window reaches
several distinct cells across several animation rows.


## How the port works

The upstream plugin is three QML files driven by a Quickshell `Service`.
DSH cannot host QML, so the QML service was reimplemented as a Cordis plugin:

- **Host half** registers an exact HTTP route, `/fox-pet/spritesheet.webp`, that
  reads the vendored atlas through the `fs` service, caches the bytes in memory,
  and serves them. It also exposes a `sheet-info` RPC for diagnostics.
- **Client half** registers into the `shell.overlay` slot (a frame-wide,
  click-through floating layer) and owns the behaviour: the animation clock, the
  walk/idle/sit/sleep mode machine, hop physics, fling momentum, and the mouse
  interactions. It reuses the upstream `pet.json` frame timings for every
  animation it keeps; only idle was re-choreographed, see below.

The sprite is drawn by scaling the whole atlas into a clipped 120x130 px window
and offsetting it with `translate3d(-col * cellW, -row * cellH, 0)`; the art is
authored facing left, so `scaleX(-1)` mirrors it for rightward motion.

## Interactions

| Input | Folio's response |
|---|---|
| Left-click | Poke — she waves, or wakes with a stretch if asleep, then stays put for 6–12 s |
| Left-click mid-fall | **Catch** her: that spot becomes solid and she perches there |
| Double-click | Toggle the sleep/loaf state |
| Middle-click | Toggle the sleep/loaf state (same gesture, no double-tap) |
| Scroll down | Put her to sleep |
| Scroll up | Wake her and make her leap |
| Click & drag | Carry her anywhere in the frame, up to the top edge |
| Let go | She is dropped: the floor resets to the frame's bottom |
| Fling | Release during a fast drag; she coasts, slows and stops |
| Fling hard | Above ~1.15 frame-widths/s the slide becomes a tumble |
| Hit a wall hard | She somersaults in place; the wall still absorbs the motion |
| Petting | Stroke back and forth across her fur to trigger a play jump |
| Right-click | Bring her home: centred, on the floor, pose neutral |
| Idle 45 s | She yawns and curls up to sleep on her own |

## Idle and sitting

Neither is a fixed loop. Both are a **rest broken by occasional beats**, chosen at
run time — a run plan per animation (`RUN_PLANS`):

```
hold (2400-5400 ms, randomised)
  -> beat (blink / soft blink / double blink / glance / perk / look / startle)
  -> hold
  -> ...
```

Every beat starts on its expression and returns to the neutral frame, so a blink
is always open → closed → open, and no two beats can ever abut. The previous beat
is excluded from the next draw, so the same beat does not repeat consecutively
and the cycle is not fixed.

This replaced the upstream sequence `[0,1,2,1,0,1,2,1,0,4,0,5,0,6]`. Two things
were wrong with it:

- **Frames 1 and 2 are both eyes-closed.** Measured off the atlas, they have 0
  and 1 warm iris pixels where every other frame in the row has 86-128. So the
  sequence played three consecutive closed frames — `1, 2, 1` — with no open
  frame between them, twice per 20 s cycle. That reads as a twitch rather than a
  blink.
- **Frame 3, the only open-eyed glance in the row, was never played at all.**
  Frames 4, 5 and 6 were single 120-160 ms flashes separated by 3.8-4.2 s holds,
  which reads as isolated twitches rather than an idle.

**Sitting had the same problem.** Upstream looped all three sit frames at
4.2 fps for the whole 3-7 s sit, cycling the same poses repeatedly. It now plays a 700 ms settle (`[0,1,2]`) once on entry and
then rests on frame 2, with a slow weight shift only if the sit runs past 4-8 s.
Measured over ~32 simulated minutes, the busiest sit now spends 20% of its time
off the rest frame (the settle) and uses at most 3 cells.

`simulate-idle.mjs` samples ~32 simulated minutes and asserts the result. It
takes the eye state from `classify-idle-eyes.py`, which measures the atlas, so
the test cannot pass by hard-coding which frame is which — and it carries a
control asserting that the upstream sequence *would* fail the same check. It
also asserts that the drawn row always belongs to the animation that is running,
which is how the `runAnim` regression below was caught.

### Pacing

Idle is the resting state; walk and sit are excursions from it. The mode machine
draws between them at the end of each mode, and the weighting decides whether she
reads as resting or as pacing:

| mode | share of draws | duration |
|---|---|---|
| walk | 16% | 1.6–3.6 s |
| sit | 28% | 4–9 s |
| idle | 56% | 5–11 s |

Both excursions return to an idle of 4–11 s. Draws and time are not the same
thing: idle wins the majority of draws *and* lasts longer, so it takes about
three quarters of the waking clock. An earlier weighting gave walking a 40% share
with 2.4–6 s runs, which read as restlessness; over a simulated hour the awake
mix is now idle 77%, sit 19%, walk 4%, and no single walk runs past 3.6 s.
`simulate-engine.mjs` asserts those bounds so the mix cannot quietly slide back.

A **left-click pauses her**: it plays the greeting and then holds an idle of
6–12 s where she stands. Without that she waved and then carried on with whatever
the mode machine had already chosen, so a click looked like it had been ignored —
she would walk off mid-acknowledgement.

### The animation-switch trap

The run programme is loaded per animation, so it has to be brought back in step
whenever `anim` changes. Doing that on the *transition edge inside `tick`* is not
enough: the wheel and pointer handlers change `anim` from outside `tick`, and the
edge never fires for them. The idle programme then kept driving the draw — she
sat on the idle row for seconds while `anim` said `walk` or `yawn`. It is now a
level check at the top and bottom of every tick (`syncAnim`), which is
self-correcting regardless of who changed `anim`.

## Ground

Her vertical position is a `ground` value in pixels above the frame's bottom
edge, not a hard-coded floor:

- **default** is the frame's bottom (`GROUND`);
- **carrying her** does not change it; her position is fixed while the pointer
  holds her;
- **catching her mid-fall** with a click raises a ledge at exactly that height,
  and she keeps walking, sitting and sleeping on it;
- **letting go of her again** drops the ledge: the floor goes back to the bottom.

Her reachable height is the frame's own top edge (`stageH - CH - 4`), measured
from the real overlay box. An earlier revision clamped lifting to a hard-coded
520 px, which on a 1165 px window put her centre at roughly mid-screen — she
could not be carried any higher than that.

## Falling, and how she lands

Her hop and her fall use different physics on purpose. A hop is the `GRAVITY`
arc used for jumping; a *fall* is a drift. Released in the air she accelerates
gently (`FALL_ACCEL` 420 px/s²) up to a low ceiling (`FALL_TERMINAL` 120 px/s),
so from 300 px up she takes about **2.6 s** to reach the ground — a free drop
would take about 0.5 s. While airborne:

- the airborne pose (`fall`, the alert row) takes priority over the mode machine,
  so a ground animation cannot appear mid-descent;
- the sway is a sine whose amplitude fades as she nears the ground, so the landing
  position matches the release position;
- the shadow scales to 50% and fades to 45% at the top of a 320 px fall and
  returns as she lands, which indicates that she is airborne;
- landing triggers an `alert` and a squash scaled to the impact,
  but only above `LAND_IMPACT`; a gentle placement triggers none of them.

## Pose

Impulses are absorbed by a **damped spring** rather than being set and cleared:
`SQUASH_STIFF` 260 with `SQUASH_DAMP` 17, integrated in sub-steps of at most 8 ms
so a stalled frame (dt clamped to 100 ms) can never make it overshoot into a
wobble. A take-off stretches her first (`SQUASH_JUMP`); a landing compresses her
(scaleY < 1, scaleX > 1).

`transform-origin` is `50% 100%` — her feet. Scaling about the centre would lift
her off the ground on every impact.

A landing **releases the spring from rest** and caps the compression
(`SQUASH_LAND_SCALE` 0.6, and `impact / 2200` rather than `/ 1400`). Releasing
from rest is the smallest excursion a linear spring allows; a kick in either
direction only adds energy and deepens the stretch that follows (measured worst
stretch after a fall to the floor: 1.7% from rest, 2.7% with a +30 kick, 7.5%
with a -32 one). The bounce that used to be visible came from the landing hop
(`LAND_BOUNCE`, since removed), not from the spring.

The greeting is the one body channel that is **drawn rather than sprung**. The
spring's period is about 460 ms — two thirds of the whole 660 ms wave — so asked
to track the wave's beats it lagged each one by roughly 120 ms and rang after
every one of them. That was the "body lags and shakes" report. `greetSquash`
resolves her pose straight off the clip clock instead, interpolating between six
keys that sit on the wave's own frame boundaries; the spring takes the value back
when the clip ends, and that handover is the exit settle.

It has **no rotation channel**, deliberately: a whole-body tilt laid over the
drawn pose double-counts, and the first attempt leaned her the *other* way and
she rocked.

What the drawing carries is a **slide**, and that one is subtracted rather than
added. Best fit over the whole drawing — not a centroid, and not one band —
cell 1 sits 1 px left of cell 0 and cell 2 sits 7 px right of cell 1, with dy = 0
throughout. At 0.625 that is 4.4 screen px of hair, chest, tail and paw moving
together, twice, inside 330 ms: the wave was moving *her*, not just her paw. That
is the report — "her hair flips left, then right; her tail and her body do the
transition too". `GREET_SHIFT` is that slide, negated and keyed to the same clip
clock as the body, so the drawing is held in place and the arm does the waving.

The row-swap settle (`ANIM_SETTLE`) is skipped across the **whole sleep, in both
directions**. Everywhere else it is a step between two upright poses with motion
around it to hide it; the nap has no such motion. Into the sleep pose it fired
4.1% in a single frame; out of it, at the wake, 6.2% — the largest discontinuity
in the entire cycle, three times the next largest anywhere in the nap — and both
land on her head, the point furthest from the feet the scale happens about.
Measured through a nap they read as her shrinking and springing back. With both
skipped, the nap's scale range is exactly the breath's range.

The breath itself is a uniform scale about her feet, because that is the only
local deformation one flat sprite allows, so her head — furthest from the origin —
moves most. At `SLEEP_BREATH` 0.0315 that was 4.1 px on a 130 px fox, and the top
of the inhale is exactly where it peaks: reported as "she gets a bit bigger —
very small change, but it is obvious". It is now 0.015, a 2 px rise. Worth knowing
before tuning it back up: this channel measured as the smoothest thing she does —
largest second difference over a whole nap, 0.00008, against 0.041 for the worst
row-swap pop — so what is visible at the peak is amplitude, never a jump.

## The joint rig

She is one flat sprite, but she is posed as a small joint hierarchy so an
`AgentAnimationConfig` can drive her. The contract is fixed and lives in the
`// rig:begin` block of `fox-pet.client.js`:

| joint | parent | pivot | rest offset |
|---|---|---|---|
| torso | — | 0.5, 0.5 | 0, 0 |
| head | torso | 0.5, 1.0 (neck base) | 0, -45 |
| tail | torso | 1.0, 0.5 (tail root) | -40, 10 |

Transforms are **local**: a config writes positions against the joint's rest
offset (head `y: -45`, tail `x: -40, y: 10`), never a canvas coordinate, and
`rotation` is degrees. `scaleX`/`scaleY` are refused rather than ignored —
`rigConfigErrors` rejects a config that carries one, because a silently dropped
scale is the failure that stretches the drawing.

The rest offsets are the **zero a config writes against**, not a layout.
`RIG_ANCHOR` holds where the joints actually are on the drawing, in cell px,
measured off the atlas: the neck base under the chin, the root where the tail
leaves the hip, and the torso's centre. The contract's offsets do not land on this
artwork — `-45` above the torso puts the neck across her eyes, and `-40, 10` puts
the tail root out at the tail's own tip, which is what made the tail hinge in the
middle of itself. `xSign` is -1 because the art faces left, so rig +x is screen -x.

At render time the cell is drawn as three clipped copies of the same atlas image —
torso (an even-odd `path()` with the two joint regions punched out as separate
subpaths), then head, then tail — each posed by its own affine `matrix()`. The
torso has to be a `path()` and not a `polygon()`: a single ring cannot punch a
hole without the connector that joins the outer loop to the hole crossing the
shape and flipping the fill parity on one side of it, which took a wedge out of
her neck. The head region is a polygon, not a
box, because the head is much wider than the neck: a rectangle that reached the
neck would also swallow the shoulder and the top of the tail. The torso keeps a
band drawn under each region's **body-side** edge (about 8 px at the hip, a 10%
collar at the neck), so a rotated joint cannot open a transparent notch. The band
is deliberately absent on the far side: a band there leaves a second, motionless
copy of the tail's orange tip beside the moving one — the "two tails" it exists to
prevent. At the neutral pose the tiles are pixel-identical to the flat sprite, so
entering and leaving a clip is invisible.

The clips are deliberately gentle. The resting tail does not sway — a still tail
is not a metronome, and a constant 1 Hz wag was the part that read as mechanical.
The breath is 2.6 s and 1.8 units, so her feet stay on the floor.

The wag is **one-sided**, and that is a property of the artwork rather than a
tuning choice. The tail is drawn overlapping her hip, so posing it independently
means cutting it out of the base image — and then the hip behind it cannot be
drawn, because the only copy of those pixels was the tail itself. Swing the tail
up and back and it arcs into the band the torso keeps under the seam: about 5 px
of background over the whole motion. Swing it the other way and the far end
crosses her own silhouette with nothing behind it: about 300 px, which reads as
the tail detaching from the body. Hence `fox_tail_wag` and `fox_walk_cycle` both
move the tail in the clean direction only. A two-sided wag needs the tail as its
own layer in the artwork, with the hip behind it reconstructed.

`rigFor` picks the clip: idle → `fox_idle_breathing`, a grounded walk →
`fox_walk_cycle`, greet/alert/play → `fox_tail_wag`; sleep, falling and spinning
return `null` and the flat sprite is drawn. The clock resets on every clip change,
and every shipped clip closes exactly at progress 0 and 1.
`test/simulate-skeleton.mjs` checks the anchors, the parent/child composition,
loop closure, that every emitted matrix is rigid (unit columns, orthogonal,
determinant 1), and the refusal of scale.

## Gaze — not implemented, and why

Her eyes do **not** follow the pointer. Four attempts were made and each was
visibly wrong, so it was removed rather than shipped. The reason is the artwork:
she is one flat 120x130 sprite with no eye layer, the eye opening is only about
15.6 x 11.9 px, and its bottom edge sits roughly **two pixels** above the cream
muzzle. The idle row's open-eye frames are near-identical, so there is no
pre-drawn gaze to switch to, and the directional frames live in the alert row,
which is a different body pose.

Moving the eye on a flat sprite means clipping it, and the clip boundary is where
each attempt failed: a hand-drawn pupil either hides inside the painted one or
covers the iris; a clip smaller than the eye tears it; a clip containing the eye
drags the muzzle (254/255 worst change in that region); feathering the clip to
hide the seam blends the shifted eye with the original and reads as two
overlapping eyes. A hard boundary shows a seam and a soft one shows a double
image, so with two pixels of clearance there is no third option.

Making it work needs artwork rather than code: the iris and pupil as their own
atlas cells, or a drawn gaze set in the idle body, so that looking becomes a
frame choice instead of a pixel shift.

## Rendering

Three things keep the sprite smooth rather than laggy or ghosted.

1. **Frame-aligned clock.** The loop is `requestAnimationFrame` (reached through
   the root node's own document, so no browser global is assumed), with `dt`
   measured per frame and clamped to 1–100 ms. A 16 ms `ctx.interval` remains as
   the fallback when rAF is unavailable.
2. **No layout in the animation path.** Position is a `translate3d`, never a
   `left` percentage — animating `left` re-runs layout on every frame. The stage
   width is measured once on attach and on resize, never per frame.
3. **Integer sprite geometry.** `SCALE` is 0.625, so a cell is exactly 120×130 px
   and the sheet exactly 960×1430. Every sprite offset is therefore a whole
   number of pixels, and consecutive frames never resample into one another.
4. **Gait in pixels, not fractions.** `WALK_PX_PER_SEC` is 118, divided by the
   measured stage width, so her stride is the same whether the window is 1600 px
   or 2285 px wide. Measuring it in frame-widths made her scurry on a wide
   window and plod on a narrow one.

## Help text

The hover title is the only affordance, so it lists every gesture in
reading order, in the same voice:

> Folio the fox — click to poke her · double-click or middle-click to tuck her
> in · scroll down for sleep, up for a leap · drag her anywhere and let go to
> drop her · catch her mid-fall with a click to perch her there · stroke her fur
> to play · right-click to bring her home

Momentum is physical rather than greasy: speed decays exponentially
(`exp(-5.5 * dt)`), and a wall absorbs the slide instead of reflecting it, so a
flick travels a short distance and stops rather than crossing the frame and
bouncing off the edges. A sleeping fox is inert — picked up and put back down,
she stays asleep and does not slide.

`pointerdown` deliberately does **not** call `preventDefault`. Cancelling it
suppresses the browser's compatibility mouse events, which stops `dblclick` from
ever firing — that is why the sleep toggle used to do nothing.

## Known issues

Found while reviewing this port. None are defects in behaviour; they are the
things a reviewer should know rather than discover.

| # | Issue | Notes |
|---|---|---|
| 1 | `think` (row 7) is never selected | Authored atlas art with no behaviour behind it. `test/simulate-source-shape.mjs` pins the exact set of unreachable rows, so wiring it up is a deliberate edit there rather than a silent pass. |
| 2 | The host registers a `sheet-info` RPC nothing calls | Kept as a diagnostic hook; it reports the atlas byte length. Remove it if you would rather carry no dead surface. |
| 3 | The sprite route is not behind DSH's browser auth | `webServer.register` routes are matched *before* the shipped static fallback, and that fallback is where `authorizeIndex` lives. `/fox-pet/spritesheet.webp` is therefore readable without the session cookie. Impact is low — loopback only, and the asset is already public — but it is a property of the plugin-route contract, not an accident of this code. |
| 4 | The atlas is cached for the plugin's lifetime | Editing the repository's `assets/spritesheet.webp` needs a stop/start of the plugin; there is no invalidation. |
| 5 | No ARIA labelling | The sprite is decorative with `alt=""`, and the hover `title` carries every gesture. A screen reader gets nothing. `role="img"` plus an `aria-label` would fix it if the pet is considered meaningful content. |
| 6 | Scrolling is suppressed over the fox | The non-passive wheel listener calls `preventDefault`, so the page will not scroll with the cursor over her 120x130 px. That is the cost of scroll-to-sleep; drop the listener to hand scrolling back. |
| 7 | The two halves are function bodies, not modules | They cannot be imported or linted normally, which is why the structural suite exists. A thin loader that wraps them for local development would be a welcome follow-up. |

## Lifetime

The plugin is mounted **file-backed** from the host composition: the `web`
profile names `dsh-fox-pet` in `dsh.profile.bundles` and links it at this
checkout, so it survives a restart and there is only one copy of the code. The
Client package still needs a one-time approval in the UI on first run.

A dynamic, in-process Cordis Package is deliberately no longer the mechanism.
It was one, and it hid a stale install for a whole afternoon: the running
Package carried its own snapshot of `fox-pet.client.js`, so the file on disk
and the code in the browser were two copies that nothing compared. The link is
the single source of truth now, and `test/verify-install.sh` is what keeps it
honest.
