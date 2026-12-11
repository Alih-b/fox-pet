window.__ModuleLoader__.load({
	id: "dsh-fox-pet",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const React = require("react");
		const plugin = (function () {
			// Folio the fox — Client half of the DSH pet.
			// Ported from https://github.com/Alih-b/fox-pet (MIT).
			//
			// Registers into the `shell.overlay` slot (a frame-wide, click-through layer) and
			// owns the behaviour the upstream Quickshell Service provided: the animation
			// clock, the idle/walk/sit/sleep mode machine, hop physics, fling momentum and
			// the mouse interactions. Frame timings are the upstream assets/pet.json values.
			//
			// Rendering notes:
			//  * the fox is positioned with `translate3d`, never `left`, so a moving pet
			//    never triggers layout — only compositing;
			//  * SCALE is chosen so a cell is exactly 120x130 px, so every sprite offset is
			//    an integer and nothing resamples between frames;
			//  * the clock is requestAnimationFrame where available, so updates land on
			//    frame boundaries instead of drifting against a 16 ms timer;
			//  * pose (squash/stretch) is a damped spring, applied about her feet;
			//  * gait speed is in pixels per second, so her stride is the same on any
			//    window size instead of stretching with the frame.

			const SHEET_LOCAL = '/fox-pet/spritesheet.webp'
			const SHEET_REMOTE = 'https://raw.githubusercontent.com/Alih-b/fox-pet/main/assets/spritesheet.webp'

			// 192 * 0.625 = 120 and 208 * 0.625 = 130: integer cells, integer sheet (960x1430).
			const SCALE = 0.625
			const CELL_W = 192
			const CELL_H = 208
			const COLS = 8
			const ROW_TOTAL = 11
			const CW = CELL_W * SCALE
			const CH = CELL_H * SCALE
			const SHEET_W = CW * COLS
			const SHEET_H = CH * ROW_TOTAL

			const TICK = 16
			const GROUND = 6 // the default floor, in px above the frame's bottom edge
			const DRAG_TOP_PAD = 4 // how close her ears may come to the frame's top edge
			const WALK_PX_PER_SEC = 118
			const GRAVITY = 2600
			const JUMP_V = 520
			const SLEEP_AFTER = 45000

			// Her own gravity is nothing like the hop's. Released in the air she opens out
			// and drifts: a gentle ramp and a low ceiling, so it reads as a slow fall
			// rather than a drop.
			const FALL_ACCEL = 420
			const FALL_TERMINAL = 120
			const FALL_SWAY_PX = 16
			const FALL_SWAY_PERIOD = 900 // ms for one full left-right-left swing
			const LAND_IMPACT = 45

			// Pose. An impulse from a landing or a take-off is absorbed by a damped spring,
			// so she compresses on impact and overshoots gently back to neutral.
			const SQUASH_STIFF = 260
			const SQUASH_DAMP = 17
			const SQUASH_LAND_MIN = 0.08
			const SQUASH_LAND_MAX = 0.26
			const SQUASH_JUMP = 0.14
			// Landing compression, capped below the take-off stretch. Measured worst stretch
			// after a fall to the floor: 1.7%, against 2.7% with a +30 release velocity and
			// 7.5% with a -32 one, so the spring is released from rest.
			const SQUASH_LAND_SCALE = 0.6

			// Momentum. Exponential decay and walls that absorb, instead of the old model
			// that bled 7% of speed per 50 ms tick and reflected at 45%.
			const FLING_DAMPING = 5.5
			const FLING_STOP = 0.05
			const FLING_MAX = 1.8
			const FLING_TUMBLE = 1.15
			const WALL_THUD = 0.5
			const EDGE_PAD = 10 // px of clearance between her edge and the frame

			// Natural motion. The atlas steps at 5-8 fps, so the frames alone read as a
			// slide: nothing carries her weight between them. These two continuous
			// channels sit on top of the frame grid and are what make her look animate
			// rather than cut out:
			//
			//  * lean — a spring, so she tips into travel and settles back with
			//           follow-through instead of snapping upright when she stops;
			//  * gait — a vertical bounce per footfall, so the walk is grounded.
			//
			// Deliberately NOT here: anything that eases the left/right mirror. A side-view
			// sprite that passes through the narrow axis flattens to a line and mirrors,
			// which reads as a coin flip, not a turn. She mirrors instantly instead, and the
			// only thing that moves across a reversal is the lean, which swings smoothly
			// because it is a spring.
			const LEAN_STIFF = 250
			const LEAN_DAMP = 20
			const LEAN_MAX = 0.055 // rad (~3.2 deg): enough to read, never a tilt
			// Saturation speed. This has to sit just above the walk (118 px/s) or a normal
			// stride leans by a fraction of a degree and the channel does nothing: at 170 a
			// walk holds ~2.2 deg and a hard fling saturates.
			const LEAN_SPEED_PX = 170
			const BOB_AMP = 1.6 // px of bounce per footfall
			const BOB_PERIOD = 375 // ms per footfall, matching the 6-frame trot
			const ANIM_SETTLE = 0.04 // a small compression when the animation changes

			// Sleep breathing, as a fraction of her height and the period of one breath.
			//
			// It is a uniform scale about her feet -- the only local deformation one flat
			// sprite allows -- so the whole drawing rises and falls and the head, furthest
			// from the origin, moves most. At 0.0315 that was 4.1 px on a 130 px fox, and the
			// top of the inhale is exactly where it peaks: reported as "she gets a bit
			// bigger -- very small change, but it is obvious". Measured, this channel is the
			// smoothest thing she does (largest second difference over a whole nap: 0.00008,
			// against 0.041 for the worst row-swap pop), so what is visible there is the
			// amplitude, not a hitch. 0.015 is 2 px: still a breath, no longer a size change
			// you catch out of the corner of your eye.
			const SLEEP_BREATH = 0.015
			const SLEEP_BREATH_MS = 2200

			// The greeting's body. Measured across a click, the body used to do nothing at
			// all while the paw moved: squash was flat for the whole 200-750 ms of the wave
			// and only fired twice, a row-swap pop on the way in and another on the way out.
			// Pop, six hundred milliseconds of dead stillness, pop -- with a four-frame hand
			// pump in the middle of it.
			//
			// The first attempt commanded the two springs at per-beat poses, and that was
			// wrong in a subtler way. The squash spring's period is about 460 ms, two thirds
			// of the whole 660 ms wave: asked to track five beats it lagged each one by
			// roughly 120 ms and rang after every one of them. That is the "body lags and
			// shakes" in the report. A gesture this short cannot be sprung -- it has to be
			// drawn, exactly on the clip clock, which is what greetKey does below. The springs
			// stay for impacts (landings, leaps, ANIM_SETTLE), which are impulses and what a
			// spring is actually for.
			//
			// There is deliberately NO rotation channel: a whole-body tilt laid over the
			// drawn pose double-counts, and the first attempt leaned her the OTHER way and
			// she rocked.
			//
			// Keys sit on the wave's own frame boundaries, so retiming the clip retimes the
			// body with it. Six keys for five slots: the last is the exit settle. Positive
			// compresses her about the feet, as everywhere else, and the whole arc is 0.064
			// -- about eight pixels of height on a 130 px fox, half the first attempt.
			//
			//             boundary:    0       1       2       3       4       5
			//             pose:    neutral  paw-up   peak  paw-up  settle  (rest)
			//             ms:          0     120     200     390     500     660
			const GREET_SQUASH = [0.022, 0.012, -0.042, -0.030, 0.018, 0.022]

			// ...and the swing that has to be taken back out.
			//
			// Every greeting cell is drawn with the WHOLE fox slid sideways. Best fit over
			// the full drawing (not a centroid, and not one band): cell 1 sits 1 px left of
			// cell 0, cell 2 sits 7 px right of cell 1, and dy = 0 throughout -- it is a
			// slide, not a lean. At 0.625 that is +/-4.4 screen px of hair, chest, tail and
			// paw moving together, twice, inside 330 ms. That is the report exactly: "her
			// hair flips left, then right; her tail and her body do the transition too".
			//
			// The rotation note above is not this. That one was about not double-counting a
			// body the art had already moved; this is the opposite correction, because the
			// drawn slide IS the unwanted motion. Subtracting it holds the body still and
			// leaves the arm to do the waving.
			//
			//             boundary:   0       1       2       3       4       5
			//             drawn at:   0    -0.6    +3.8    -0.6    -0.6      0   screen px
			//             offset:     0    +0.6    -3.8    +0.6    +0.6      0
			const GREET_SHIFT = [0, 0.63, -3.75, 0.63, 0.63, 0]

			// One beat of a channel that is drawn rather than sprung: the value at the head
			// of this slot, moved to the next key by the clip clock. Smoothstep, not linear,
			// so no beat begins or ends on a velocity step.
			function greetKey(keys, frame, acc, durs) {
			  const from = keys[frame] === undefined ? 0 : keys[frame]
			  const to = keys[frame + 1] === undefined ? from : keys[frame + 1]
			  const dur = durs[frame] || 0
			  const t = dur > 0 ? clamp(acc / dur, 0, 1) : 0
			  return from + (to - from) * (t * t * (3 - 2 * t))
			}

			const ROWS = {
			  idle: { row: 0, frames: 7, fps: 5, sequence: [0, 1, 2, 1, 0, 1, 2, 1, 0, 4, 0, 5, 0, 6], durations: [3600, 90, 110, 90, 3600, 90, 110, 90, 4200, 140, 3800, 120, 4000, 160] },
			  walk: { row: 1, frames: 8, fps: 8, sequence: [1, 2, 3, 4, 5, 6] },
			  sit: { row: 2, frames: 3, fps: 4.166666666666667 },
			  greet: { row: 3, frames: 4, fps: 10, sequence: [0, 1, 2, 1, 3], durations: [120, 80, 190, 110, 160], once: true },
			  yawn: { row: 4, frames: 5, fps: 4, sequence: [0, 1, 2, 3, 4], durations: [200, 220, 520, 240, 280], once: true },
			  sleep: { row: 5, frames: 8, fps: 5, sequence: [3, 4, 6, 7, 3, 4, 6, 7, 5], durations: [900, 800, 1100, 1300, 900, 800, 1100, 1300, 220] },
			  play: { row: 6, frames: 6, fps: 8, sequence: [0, 1, 2, 3, 4, 5], durations: [100, 120, 130, 250, 200, 150], once: true },
			  think: { row: 7, frames: 6, fps: 5, sequence: [0, 1, 2, 3, 4, 5], durations: [180, 220, 250, 450, 280, 320] },
			  alert: { row: 8, frames: 6, fps: 6, sequence: [0, 1, 2, 3, 4, 5], durations: [120, 140, 160, 70, 180, 380], once: true },
			  fall: { row: 8, frames: 6, fps: 6, sequence: [0, 1, 2, 3, 4, 5], durations: [120, 140, 160, 70, 180, 380] },
			  spin: { row: 9, frames: 8, fps: 5.555555555555556, sequence: [2, 3, 4, 5, 6, 7, 0, 1, 2], durations: [180, 180, 180, 180, 180, 180, 180, 180, 180], once: true },
			  somersault: { row: 10, frames: 8, fps: 8, once: true },
			}

			const ANIM = {}
			function buildAnims() {
			  for (const name in ROWS) {
			    const spec = ROWS[name]
			    let seq = spec.sequence
			    if (seq === undefined) {
			      seq = []
			      for (let i = 0; i < spec.frames; i += 1) seq.push(i)
			    }
			    let durs = spec.durations
			    if (durs === undefined) {
			      durs = []
			      const step = 1000 / spec.fps
			      for (let i = 0; i < seq.length; i += 1) durs.push(step)
			    }
			    ANIM[name] = { row: spec.row, seq: seq, durs: durs, once: spec.once === true }
			  }
			}
			buildAnims()

			// Run plans. A looping row is not always a loop: these rows are staged as a
			// neutral rest broken by occasional beats, chosen at run time, so a twitch never
			// lands twice in a row and nothing shuffles the same two poses forever.
			//
			// idle — the upstream sequence played frames 1, 2, 1 back to back. Measured off
			// the atlas, frames 1 and 2 are BOTH eyes-closed (0 and 1 iris pixels; every
			// other frame in the row has 86-128), so that was three consecutive closed
			// frames with no open frame between them, twice per 20 s cycle: a head twitch,
			// not a blink. It also left frame 3, the only open-eyed glance, unused.
			//
			// sit — upstream looped all three sit frames at 4.2 fps, which ran unchanged for
			// the whole 3-7 s sit and read as her twitching between two crouches. She now
			// settles once and then rests, with a slow weight shift only if the sit lasts
			// long enough to want one.
			//
			// Every beat starts on its expression and returns to the rest frame, so no two
			// beats can abut and a blink is always open -> closed -> open.
			const RUN_PLANS = {
			  idle: {
			    row: 0,
			    rest: 0,
			    holdMin: 2400,
			    holdSpan: 3000,
			    settle: null,
			    beats: [
			      { id: 'blink', weight: 34, seq: [1, 0], durs: [110, 120] },
			      { id: 'blink-soft', weight: 16, seq: [2, 0], durs: [120, 130] },
			      { id: 'double-blink', weight: 14, seq: [1, 0, 2, 0], durs: [90, 80, 110, 120] },
			      { id: 'glance', weight: 12, seq: [3, 0], durs: [430, 170] },
			      { id: 'perk', weight: 10, seq: [4, 0], durs: [260, 150] },
			      { id: 'look', weight: 8, seq: [5, 0], durs: [300, 150] },
			      { id: 'startle', weight: 6, seq: [6, 0], durs: [320, 170] },
			    ],
			  },
			  sit: {
			    row: 2,
			    rest: 2,
			    holdMin: 4200,
			    holdSpan: 4200,
			    settle: { seq: [0, 1, 2], durs: [200, 220, 280] },
			    beats: [
			      { id: 'shift', weight: 1, seq: [1, 2], durs: [900, 1000] },
			    ],
			  },
			}

			// ── Joint rig ────────────────────────────────────────────────────────────────
			// The pet is one flat sprite, but it is posed as a small joint hierarchy so an
			// AgentAnimationConfig can drive it. The contract is fixed:
			//
			//   torso  root, pivot 0.5 0.5, rest (0, 0)
			//   head   child of torso, pivot 0.5 1.0 at the neck base, rest (0, -45)
			//   tail   child of torso, pivot 1.0 0.5 at the tail root,  rest (-40, 10)
			//
			// Transforms are LOCAL and relative to the parent's rest position: `y` on the
			// head is a position in rig units whose rest value is -45, never an absolute
			// canvas coordinate. `rotation` is degrees. There is no scale channel: a config
			// that carries scaleX/scaleY is rejected outright, because zero-scale creep is
			// the one failure mode that silently stretches the drawing.
			//
			// Where the joints sit on this drawing is measured, not derived. RIG_ANCHOR
			// holds the neck base, the tail root and the torso centre in cell px, because
			// the contract's offsets are constants to write a config against — not a layout
			// that lands on this artwork. Taken literally they do not: -45 above the torso
			// puts the neck across her eyes, and -40,10 puts the tail root out at the tail's
			// own tip, which is what made the tail hinge in the middle of itself.
			// xSign is -1 because the art is authored facing left, so rig +x is screen -x.
			//
			// rig:begin
			const RIG_FIT = {
			  // One rig unit is one source pixel, so a config's "3 units" is 1.9 screen px.
			  unit: 0.625,
			  xSign: -1,
			}

			const FOX_RIG = {
			  torso: { parent: null, pivot: [0.5, 0.5], rest: [0, 0] },
			  head: { parent: 'torso', pivot: [0.5, 1.0], rest: [0, -45] },
			  tail: { parent: 'torso', pivot: [1.0, 0.5], rest: [-40, 10] },
			}

			// Where the joints actually sit on the drawing, in 120x130 cell px, measured off
			// the atlas: the neck base under the chin, the root where the tail leaves the
			// hip, and the torso's centre of mass. The contract's rest offsets are the zero
			// point a config writes against (head y -45, tail x -40 / y 10) — they are not a
			// position, so the anatomy lives in these anchors and the offsets are untouched.
			const RIG_ANCHOR = {
			  torso: [57.5, 93.75], // source 92,150
			  head: [55, 75], // source 88,120 — the neck base
			  tail: [71.875, 76.25], // source 115,122 — the tail root
			}

			// The drawn area each joint owns, as a polygon in cell px. The head is a polygon
			// rather than a box because the head is much wider than the neck: a rectangle
			// that reached the neck would also swallow the shoulder and the top of the tail.
			// The tail is the mass beside its root; its left edge is the seam with the body.
			const RIG_REGION = {
			  head: [[34, 75], [16, 58], [15, 30], [30, 4], [80, 4], [97, 28], [90, 52], [68, 66], [66, 75]],
			  tail: [[70, 68.75], [106.25, 68.75], [106.25, 113.75], [70, 113.75]],
			}

			// The torso keeps drawing a band inside each region's *body-side* edge, because
			// that is the only place a rotating joint vacates pixels. The band is the same
			// drawing, so it is invisible at rest and reads as the hip or the collar when the
			// joint moves. It is deliberately absent on the far side: a band there leaves a
			// second, motionless copy of the tail's orange tip beside the moving one, which
			// is exactly the "two tails" this shape exists to prevent.
			const RIG_HOLE = {
			  // Every hole is strictly *inside* its region and never shares an edge with it:
			  // two coincident clip edges antialias against each other and leave a hairline
			  // of background down the seam, which is what showed through on a light UI. The
			  // band this keeps is wider on the body side, where a rotating joint actually
			  // vacates pixels.
			  head: rigScaleAbout(RIG_REGION.head, 0.94),
			  tail: [[78, 72.75], [104.25, 72.75], [104.25, 111.75], [78, 111.75]],
			}

			// The requested clips, verbatim. Every one loops, so the first and last keys
			// hold identical values on every channel they carry.
			const RIG_ANIMATIONS = {
			  fox_idle_breathing: {
			    name: 'fox_idle_breathing',
			    durationMS: 2600,
			    loop: true,
			    timelines: {
			      // Inhale over roughly 900 ms and exhale over 1700: a held breath is not a
			      // metronome, and the original 1 Hz bounce read as floating, not breathing.
			      // Kept to 1.8 units (about 1.1 px) so her feet never leave the floor.
			      torso: [
			        { progress: 0.0, transform: { rotation: 0, y: 0 } },
			        { progress: 0.35, transform: { rotation: -0.4, y: -1.4 } },
			        { progress: 0.5, transform: { rotation: 0, y: -1.8 } },
			        { progress: 0.8, transform: { rotation: 0.4, y: -0.5 } },
			        { progress: 1.0, transform: { rotation: 0, y: 0 } },
			      ],
			      head: [
			        { progress: 0.0, transform: { rotation: 0, y: -45 } },
			        { progress: 0.5, transform: { rotation: -0.5, y: -44.6 } },
			        { progress: 1.0, transform: { rotation: 0, y: -45 } },
			      ],
			      // No tail channel. A resting tail does not wag, and the constant 1 Hz sway
			      // was the part that read as mechanical; it moves only on the wag clip.
			    },
			  },
			  fox_tail_wag: {
			    name: 'fox_tail_wag',
			    durationMS: 700,
			    loop: true,
			    timelines: {
			      // The greet wave is 660 ms; the wag sits on it instead of running at its
			      // own tempo.
			      torso: [
			        { progress: 0.0, transform: { rotation: 0, y: 0 } },
			        { progress: 0.25, transform: { rotation: 0.5, y: 0 } },
			        { progress: 0.5, transform: { rotation: 0, y: 0 } },
			        { progress: 0.75, transform: { rotation: -0.5, y: 0 } },
			        { progress: 1.0, transform: { rotation: 0, y: 0 } },
			      ],
			      head: [
			        { progress: 0.0, transform: { rotation: 0, y: -45 } },
			        { progress: 0.25, transform: { rotation: -1.0, y: -45 } },
			        { progress: 0.5, transform: { rotation: 0, y: -45 } },
			        { progress: 0.75, transform: { rotation: 1.0, y: -45 } },
			        { progress: 1.0, transform: { rotation: 0, y: -45 } },
			      ],
			      // One-sided, and 8 degrees rather than 14. The two directions do not cost
			      // the same: swinging the tail *away* from the hip sweeps the far end over
			      // the body's own silhouette, and the hip behind it cannot be drawn because
			      // the torso carries a hole there — so that half detaches and leaves a white
			      // gap. Swinging it up and back arcs into the band the torso keeps under the
			      // seam and is clean to well past 8 degrees. Measured over the range:
			      // -8 deg exposes ~5 px of background, +8 deg exposes ~300.
			      tail: [
			        { progress: 0.0, transform: { rotation: 0, x: -40, y: 10 } },
			        { progress: 0.5, transform: { rotation: -8, x: -40.6, y: 10 } },
			        { progress: 1.0, transform: { rotation: 0, x: -40, y: 10 } },
			      ],
			    },
			  },
			  fox_walk_cycle: {
			    name: 'fox_walk_cycle',
			    durationMS: 1000,
			    loop: true,
			    timelines: {
			      // The gait bounce already rides on the fox element, so the torso only
			      // leans here; a second vertical bob would double the footfalls.
			      torso: [
			        { progress: 0.0, transform: { rotation: 0, y: 0 } },
			        { progress: 0.25, transform: { rotation: 1.4, y: -1 } },
			        { progress: 0.5, transform: { rotation: 0, y: 0 } },
			        { progress: 0.75, transform: { rotation: -1.4, y: -1 } },
			        { progress: 1.0, transform: { rotation: 0, y: 0 } },
			      ],
			      head: [
			        { progress: 0.0, transform: { rotation: 0, y: -45 } },
			        { progress: 0.25, transform: { rotation: -1.0, y: -45 } },
			        { progress: 0.5, transform: { rotation: 0, y: -45 } },
			        { progress: 0.75, transform: { rotation: 1.0, y: -45 } },
			        { progress: 1.0, transform: { rotation: 0, y: -45 } },
			      ],
			      // Same one-sided rule as the wag: the tail counter-swings up on the beat
			      // and returns, which is the direction that does not open the hip seam.
			      tail: [
			        { progress: 0.0, transform: { rotation: 0, x: -40, y: 10 } },
			        { progress: 0.25, transform: { rotation: -3, x: -40.3, y: 10 } },
			        { progress: 0.5, transform: { rotation: 0, x: -40, y: 10 } },
			        { progress: 0.75, transform: { rotation: -3, x: -40.3, y: 10 } },
			        { progress: 1.0, transform: { rotation: 0, x: -40, y: 10 } },
			      ],
			    },
			  },
			}

			// A key that omits a channel holds the previous key's value, so a config may
			// animate one channel without restating the others.
			function rigResolveKeys(keys, rest) {
			  const resolved = []
			  let rotation = 0
			  let x = rest[0]
			  let y = rest[1]
			  for (let i = 0; i < keys.length; i += 1) {
			    const tr = keys[i].transform === undefined ? {} : keys[i].transform
			    if (typeof tr.rotation === 'number') rotation = tr.rotation
			    if (typeof tr.x === 'number') x = tr.x
			    if (typeof tr.y === 'number') y = tr.y
			    resolved.push({ progress: keys[i].progress, rotation: rotation, x: x, y: y })
			  }
			  return resolved
			}

			// Smoothstep between the bracketing keys: no velocity step at a key, which is
			// what keeps a looping cycle from ticking at the seam.
			function rigSampleKeys(resolved, t) {
			  if (t <= resolved[0].progress) return resolved[0]
			  const last = resolved[resolved.length - 1]
			  if (t >= last.progress) return last
			  for (let i = 1; i < resolved.length; i += 1) {
			    const b = resolved[i]
			    if (t <= b.progress) {
			      const a = resolved[i - 1]
			      const span = b.progress - a.progress
			      let u = span > 0 ? (t - a.progress) / span : 1
			      u = u * u * (3 - 2 * u)
			      return {
			        progress: t,
			        rotation: a.rotation + (b.rotation - a.rotation) * u,
			        x: a.x + (b.x - a.x) * u,
			        y: a.y + (b.y - a.y) * u,
			      }
			    }
			  }
			  return last
			}

			// [[a, c, e], [b, d, f]] — a rotation about `anchor` plus a local translation.
			function rigJointMatrix(anchor, rotation, dx, dy) {
			  const r = (rotation * Math.PI) / 180
			  const cos = Math.cos(r)
			  const sin = Math.sin(r)
			  const a = cos
			  const b = sin
			  const c = -sin
			  const d = cos
			  return {
			    a: a,
			    b: b,
			    c: c,
			    d: d,
			    e: anchor[0] + dx - (a * anchor[0] + c * anchor[1]),
			    f: anchor[1] + dy - (b * anchor[0] + d * anchor[1]),
			  }
			}

			// outer ∘ inner: the child's local transform expressed in the parent's frame.
			function rigCompose(outer, inner) {
			  return {
			    a: outer.a * inner.a + outer.c * inner.b,
			    b: outer.b * inner.a + outer.d * inner.b,
			    c: outer.a * inner.c + outer.c * inner.d,
			    d: outer.b * inner.c + outer.d * inner.d,
			    e: outer.a * inner.e + outer.c * inner.f + outer.e,
			    f: outer.b * inner.e + outer.d * inner.f + outer.f,
			  }
			}

			function rigPoseAt(cfg, elapsedMs) {
			  const duration = cfg.durationMS > 0 ? cfg.durationMS : 1
			  let ms = elapsedMs
			  if (cfg.loop) ms = ((ms % duration) + duration) % duration
			  const t = clamp(ms / duration, 0, 1)
			  const names = ['torso', 'head', 'tail']
			  const local = {}
			  for (let i = 0; i < names.length; i += 1) {
			    const name = names[i]
			    const rest = FOX_RIG[name].rest
			    const keys = cfg.timelines === undefined ? undefined : cfg.timelines[name]
			    if (keys === undefined || keys.length === 0) {
			      local[name] = { rotation: 0, x: rest[0], y: rest[1] }
			      continue
			    }
			    const sample = rigSampleKeys(rigResolveKeys(keys, rest), t)
			    local[name] = { rotation: sample.rotation, x: sample.x, y: sample.y }
			  }
			  const joint = {}
			  for (let i = 0; i < names.length; i += 1) {
			    const name = names[i]
			    const rest = FOX_RIG[name].rest
			    const p = local[name]
			    joint[name] = rigJointMatrix(
			      RIG_ANCHOR[name],
			      p.rotation,
			      RIG_FIT.xSign * (p.x - rest[0]) * RIG_FIT.unit,
			      (p.y - rest[1]) * RIG_FIT.unit,
			    )
			  }
			  return {
			    torso: joint.torso,
			    head: rigCompose(joint.torso, joint.head),
			    tail: rigCompose(joint.torso, joint.tail),
			    rotation: { torso: local.torso.rotation, head: local.head.rotation, tail: local.tail.rotation },
			  }
			}

			// The structural checks a config has to pass before it is allowed to pose the
			// drawing. Scale is refused rather than ignored: the renderer has no scale
			// channel by design, and a silently dropped scale is the bug this prevents.
			function rigConfigErrors(cfg) {
			  const errors = []
			  if (cfg === null || typeof cfg !== 'object') return ['config is not an object']
			  if (typeof cfg.name !== 'string' || cfg.name.length === 0) errors.push('name is required')
			  if (!(typeof cfg.durationMS === 'number' && cfg.durationMS > 0)) errors.push('durationMS must be > 0')
			  if (typeof cfg.loop !== 'boolean') errors.push('loop must be a boolean')
			  const timelines = cfg.timelines
			  if (timelines === null || typeof timelines !== 'object') return errors.concat(['timelines is required'])
			  const names = Object.keys(timelines)
			  for (let i = 0; i < names.length; i += 1) {
			    const name = names[i]
			    if (FOX_RIG[name] === undefined) {
			      errors.push('unknown joint ' + name)
			      continue
			    }
			    const keys = timelines[name]
			    if (!Array.isArray(keys) || keys.length < 2) {
			      errors.push(name + ' needs at least two keys')
			      continue
			    }
			    let previous = -1
			    for (let k = 0; k < keys.length; k += 1) {
			      const key = keys[k]
			      if (!(typeof key.progress === 'number' && key.progress >= 0 && key.progress <= 1)) {
			        errors.push(name + ' key ' + k + ' progress is out of range')
			      } else if (key.progress < previous) {
			        errors.push(name + ' key ' + k + ' progress is not ascending')
			      } else {
			        previous = key.progress
			      }
			      const tr = key.transform
			      if (tr === null || typeof tr !== 'object') {
			        errors.push(name + ' key ' + k + ' has no transform')
			        continue
			      }
			      if ('scaleX' in tr || 'scaleY' in tr) {
			        errors.push(name + ' key ' + k + ' carries scale; zero-scale creep is forbidden')
			      }
			      if (tr.rotation !== undefined && typeof tr.rotation !== 'number') errors.push(name + ' key ' + k + ' rotation is not a number')
			      if (tr.x !== undefined && typeof tr.x !== 'number') errors.push(name + ' key ' + k + ' x is not a number')
			      if (tr.y !== undefined && typeof tr.y !== 'number') errors.push(name + ' key ' + k + ' y is not a number')
			    }
			    if (cfg.loop === true) {
			      const first = keys[0]
			      const last = keys[keys.length - 1]
			      if (first.progress !== 0 || last.progress !== 1) {
			        errors.push(name + ' loop must start at 0 and end at 1')
			      } else {
			        const channels = ['rotation', 'x', 'y']
			        for (let c = 0; c < channels.length; c += 1) {
			          const fv = first.transform[channels[c]]
			          const lv = last.transform[channels[c]]
			          const f = typeof fv === 'number' ? fv : null
			          const l = typeof lv === 'number' ? lv : null
			          if (f !== l) errors.push(name + '.' + channels[c] + ' does not close (' + f + ' vs ' + l + ')')
			        }
			      }
			    }
			  }
			  return errors
			}

			// Which clip the current state plays. null means the neutral pose, and the flat
			// sprite is drawn instead, so the cut only exists while a clip is driving it.
			function rigFor(state) {
			  if (state.anim === 'greet' || state.anim === 'alert' || state.anim === 'play') return 'fox_tail_wag'
			  if (state.anim === 'walk' && state.mode === 'walk' && state.vx === 0) return 'fox_walk_cycle'
			  if (state.anim === 'idle' && state.mode === 'idle') return 'fox_idle_breathing'
			  return null
			}

			// Scale a polygon about its own centroid — how a hole is inset, so the band it
			// leaves is even around a shape that is not a box.
			function rigScaleAbout(points, k) {
			  let cx = 0
			  let cy = 0
			  for (let i = 0; i < points.length; i += 1) {
			    cx += points[i][0]
			    cy += points[i][1]
			  }
			  cx = cx / points.length
			  cy = cy / points.length
			  const out = []
			  for (let i = 0; i < points.length; i += 1) {
			    out.push([cx + (points[i][0] - cx) * k, cy + (points[i][1] - cy) * k])
			  }
			  return out
			}

			function rigFlatten(rings) {
			  const parts = []
			  for (let r = 0; r < rings.length; r += 1) {
			    const ring = rings[r]
			    for (let i = 0; i < ring.length; i += 1) parts.push(ring[i][0] + 'px ' + ring[i][1] + 'px')
			    parts.push(ring[0][0] + 'px ' + ring[0][1] + 'px')
			  }
			  return parts.join(', ')
			}

			// Subpaths, so each hole is a hole. `polygon()` cannot do this: with one ring the
			// connector that joins the outer loop to a hole crosses the shape and flips the
			// parity on one side of it, which punched a wedge out of her neck and shoulder.
			function rigPath(rings) {
			  const parts = []
			  for (let r = 0; r < rings.length; r += 1) {
			    const ring = rings[r]
			    for (let i = 0; i < ring.length; i += 1) {
			      parts.push((i === 0 ? 'M' : 'L') + ring[i][0] + ' ' + ring[i][1])
			    }
			    parts.push('Z')
			  }
			  return parts.join(' ')
			}

			function rigTorsoClip() {
			  const outer = [[0, 0], [CW, 0], [CW, CH], [0, CH]]
			  return 'path(evenodd, "' + rigPath([outer, RIG_HOLE.head, RIG_HOLE.tail]) + '")'
			}

			function rigJointClip(region) {
			  return 'polygon(' + rigFlatten([region]) + ')'
			}

			function rigLayerStyle(matrix, region) {
			  return {
			    position: 'absolute',
			    left: 0,
			    top: 0,
			    width: CW + 'px',
			    height: CH + 'px',
			    overflow: 'hidden',
			    clipPath: region === null ? rigTorsoClip() : rigJointClip(region),
			    transformOrigin: '0 0',
			    transform: 'matrix(' + matrix.a + ',' + matrix.b + ',' + matrix.c + ',' + matrix.d + ',' + matrix.e + ',' + matrix.f + ')',
			    willChange: 'transform',
			    pointerEvents: 'none',
			  }
			}
			// rig:end

			function clamp(v, lo, hi) {
			  if (v < lo) return lo
			  if (v > hi) return hi
			  return v
			}

			function nowMs() {
			  try {
			    return Date.now()
			  } catch (error) {
			    return 0
			  }
			}

			return {
			  inject: ['timer'],
			  apply(ctx) {
			    const slots = ctx.get('slots')
			    if (slots === undefined) return

			    let rngState = 20260919
			    function rnd() {
			      rngState = (rngState * 16807) % 2147483647
			      return rngState / 2147483647
			    }

			    let drag = null
			    let petX = 0
			    let petDir = 0
			    let strokes = 0
			    let rootNode = null
			    let foxNode = null
			    let measured = false
			    let stageW = 0
			    let stageH = 0

			    // The highest she can be lifted: her ears just clear the frame's top edge.
			    function ceiling() {
			      const h = stageH > 0 ? stageH : 900
			      return Math.max(GROUND, h - CH - DRAG_TOP_PAD)
			    }

			    // Horizontal limits derived from the sprite's real width. As fixed fractions
			    // (0.07/0.93) these stopped working on a narrow overlay: at 390 px the left
			    // limit put her edge about 33 px off-screen, and both walking and flinging
			    // clamped to it.
			    function edgeBounds() {
			      const w = stageW > 0 ? stageW : 1600
			      const inset = (CW / 2 + EDGE_PAD) / w
			      const lo = inset > 0.5 ? 0.5 : inset
			      return { lo: lo, hi: 1 - lo }
			    }

			    const initial = {
			      x: 0.5,
			      bottom: GROUND,
			      ground: GROUND, // the surface she stands on; a click mid-fall moves it
			      facing: -1,
			      // Render-only motion channels (see the constants above).
			      lean: 0,
			      leanV: 0,
			      gait: 0,
			      motionX: 0,
			      vx: 0,
			      anim: 'idle',
			      frame: 0,
			      acc: 0,
			      cell: 0,
			      row: 0,
			      // Which run plan is loaded, and its run: which frames to play, for how
			      // long, and whether we are currently resting between beats.
			      animLoaded: 'idle',
			      runSeq: [0],
			      runDurs: [2600],
			      runHolding: true,
			      runLast: null,
			      hop: 0,
			      hopV: 0,
			      fallV: 0,
			      swayPhase: 0,
			      squash: 0,
			      squashV: 0,
			      // The greeting's lateral correction: the art's own whole-drawing slide,
			      // subtracted so the wave does not carry her sideways. Render-only.
			      greetShift: 0,
			      mode: 'idle',
			      modeMs: 0,
			      modeDur: 4000,
			      // The joint clip currently loaded and its own clock, so a change of clip
			      // always starts at progress 0 instead of inheriting the last one's phase.
			      rig: null,
			      rigMs: 0,
			      idleMs: 0,
			      action: null,
			      drag: false,
			      src: SHEET_LOCAL,
			      imgStatus: 'loading',
			    }

			    function settle(n) {
			      if (n.action !== null) return
			      // Only touch the clock when the animation actually changes. Restarting an
			      // idle run that is already running would rewind it forever.
			      if (n.anim === n.mode) return
			      n.anim = n.mode
			      n.frame = 0
			      n.acc = 0
			    }

			    // A wall never returns momentum. Arriving hard enough earns a somersault,
			    // which acknowledges the hit without the old ping-pong rebound.
			    function stopAtWall(n) {      const speed = n.vx > 0 ? n.vx : -n.vx
			      n.vx = 0
			      if (speed > WALL_THUD && n.mode !== 'sleep') {
			        n.action = 'somersault'
			        n.anim = 'somersault'
			        n.frame = 0
			        n.acc = 0
			        return
			      }
			      settle(n)
			    }

			    // Land with an impact: absorb it, never return it.
			    function touchdown(n, impact) {
			      n.squash = clamp(SQUASH_LAND_MIN + impact / 2200, SQUASH_LAND_MIN, SQUASH_LAND_MAX * SQUASH_LAND_SCALE)
			      n.squashV = 0
			      if (n.mode !== 'sleep' && n.action === null) {
			        n.action = 'alert'
			        n.anim = 'alert'
			        n.frame = 0
			        n.acc = 0
			      }
			    }

			    // Weighted pick that never repeats the previous beat, so she does not blink
			    // the same way twice running.
			    function pickRunBeat(n, plan) {
			      const beats = plan.beats
			      let total = 0
			      for (let i = 0; i < beats.length; i += 1) {
			        if (beats[i].id !== n.runLast) total += beats[i].weight
			      }
			      if (total <= 0) return beats[0]
			      let roll = rnd() * total
			      for (let i = 0; i < beats.length; i += 1) {
			        const beat = beats[i]
			        if (beat.id === n.runLast) continue
			        roll -= beat.weight
			        if (roll <= 0) return beat
			      }
			      return beats[0]
			    }

			    function holdMs(plan) {
			      return plan.holdMin + rnd() * plan.holdSpan
			    }

			    // Bring the loaded programme in step with the animation that is running.
			    // Called at the top of every tick and again after anything that can change
			    // anim, so a switch made from outside tick (the wheel or a pointer handler)
			    // is picked up too. Leaving the previous programme driving the draw kept her
			    // on the idle row for seconds while `anim` said walk or yawn, and a stale
			    // frame index could run past the new sequence and poison the accumulator.
			    function syncAnim(n) {
			      if (n.animLoaded === n.anim) return
			      const plan = RUN_PLANS[n.anim]
			      if (plan !== undefined) {
			        resetRun(n, plan)
			      } else {
			        const spec = ANIM[n.anim] || ANIM.idle
			        n.frame = 0
			        n.acc = 0
			        n.cell = spec.seq[0]
			        n.row = spec.row
			      }
			      // A row swap is a teleport: the new pose has different feet, a different
			      // height and different weight. A small compression on the change turns it
			      // into a step she takes rather than one she is suddenly in. It rides the
			      // same spring as a landing, so it settles instead of clicking.
			      //
			      // The floor is a real stretch, not zero. Clamped to 0 this ERASED every
			      // negative squash on the very tick it was set: a click's acknowledgement
			      // pop and the take-off of a play both went from scaleY 1.07 to 1.0 in one
			      // frame, which is a jolt and more of the shaking being reported here. One
			      // floor, one fix, and every caller of this function is covered rather than
			      // only the path that got noticed.
			      //
			      // Skipped across the greeting, in BOTH directions. Its own curve opens and
			      // closes on a compression (+0.022) and those ARE its row-swap settles at
			      // each end. Stacking this kick on either end only makes the two fight --
			      // and on the way out it doubled the exit pop to 0.087, measured.
			      //
			      // Skipped across the whole sleep, in BOTH directions, and that one is a
			      // different argument from the greeting's.
			      //
			      // Everywhere else the kick is a step between two upright poses and the
			      // motion around it hides it. The nap has no such motion: into it, the
			      // sleep pose is then held for 25-50 s with nothing moving but the breath,
			      // so a 4.1% compression delivered in a single frame is a size pop. And out
			      // of it, the wake measured 6.2% in one frame -- the largest discontinuity
			      // in the entire cycle, three times the next largest anywhere in the nap --
			      // fired at the moment she uncurls, exactly when the eye is already reading
			      // the pose change and does not need a second size change on top of it.
			      //
			      // Both land on her head, which is the point furthest from the feet the
			      // scale happens about. Reported twice as "during the nap, for a very short
			      // moment, she gets a bit bigger -- small, but obvious"; with both skipped
			      // the nap's scale range is exactly the breath's range.
			      const inSleep = n.anim === 'sleep' || n.animLoaded === 'sleep'
			      if (n.anim !== 'greet' && n.animLoaded !== 'greet' && !inSleep) {
			        n.squash = clamp(n.squash + ANIM_SETTLE, -SQUASH_JUMP, SQUASH_LAND_MAX)
			        n.squashV = 0
			      }
			      n.animLoaded = n.anim
			    }

			    // Load a plan. A settle plays once on entry (sitting down); otherwise the run
			    // opens on the rest frame. The drawn cell is set here so the first frame of
			    // the new run can never be the outgoing animation's cell.
			    function resetRun(n, plan) {
			      if (plan.settle !== null) {
			        n.runSeq = plan.settle.seq
			        n.runDurs = plan.settle.durs
			        n.runHolding = false
			      } else {
			        n.runSeq = [plan.rest]
			        n.runDurs = [holdMs(plan)]
			        n.runHolding = true
			      }
			      n.frame = 0
			      n.acc = 0
			      n.cell = n.runSeq[0]
			      n.row = plan.row
			    }

			    // Alternate hold -> beat -> hold, so every expression is framed by stillness
			    // and always resolves back to the rest frame.
			    function advanceRun(n, plan) {
			      if (n.runHolding) {
			        const beat = pickRunBeat(n, plan)
			        n.runSeq = beat.seq
			        n.runDurs = beat.durs
			        n.runHolding = false
			        n.runLast = beat.id
			        return
			      }
			      n.runSeq = [plan.rest]
			      n.runDurs = [holdMs(plan)]
			      n.runHolding = true
			    }

			    function tick(s, dt) {
			      const n = Object.assign({}, s)
			      const dts = dt / 1000
			      n.idleMs = s.idleMs + dt
			      n.modeMs = s.modeMs + dt

			      // Carry the clock forward first so syncAnim's reset wins when the animation
			      // changed. Assigning these afterwards silently discarded that reset and left
			      // the new animation reading the previous one's accumulator.
			      n.acc = s.acc + dt
			      n.frame = s.frame
			      syncAnim(n)
			      const running = RUN_PLANS[n.anim]
			      let a = running !== undefined
			        ? { seq: s.runSeq, durs: s.runDurs, row: running.row, once: false }
			        : (ANIM[n.anim] || ANIM.idle)
			      let guard = 0
			      while (guard < 40) {
			        const dur = a.durs[n.frame]
			        if (n.acc < dur) break
			        n.acc -= dur
			        n.frame += 1
			        guard += 1
			        if (n.frame >= a.seq.length) {
			          if (a.once) {
			            n.action = null
			            n.anim = n.mode === 'sleep' ? 'sleep' : n.mode
			            n.frame = 0
			            n.acc = 0
			            break
			          }
			          if (running !== undefined) {
			            advanceRun(n, running)
			            a = { seq: n.runSeq, durs: n.runDurs, row: running.row, once: false }
			            n.frame = 0
			            continue
			          }
			          n.frame = 0
			        }
			      }
			      // The drawn atlas cell is resolved here, so the render never has to know
			      // which program is running.
			      n.cell = a.seq[n.frame] === undefined ? 0 : a.seq[n.frame]
			      n.row = a.row

			      // How fast she is actually travelling, in screen px/s. A walk and a fling
			      // are the same shape here, so one lean spring covers both. Read from `s`
			      // rather than this tick's result: it is a 16 ms lag the eye cannot see,
			      // and it keeps the spring independent of the order things move in below.
			      let motionX = 0
			      if (s.drag === false) {
			        if (s.anim === 'walk' && s.mode === 'walk' && s.vx === 0) {
			          motionX = s.facing * WALK_PX_PER_SEC
			        } else if (s.vx !== 0) {
			          motionX = s.vx * (stageW > 0 ? stageW : 1600)
			        }
			      }
			      n.motionX = motionX
			      const leanTarget = clamp(motionX / LEAN_SPEED_PX, -1, 1) * LEAN_MAX

			      // Sub-stepped so a stalled frame (dt clamped to 100 ms) can never make the
			      // springs overshoot into a wobble.
			      const steps = Math.min(12, Math.ceil(dt / 8))
			      const h = dt / steps / 1000
			      for (let i = 0; i < steps; i += 1) {
			        n.squashV = n.squashV + (-SQUASH_STIFF * n.squash - SQUASH_DAMP * n.squashV) * h
			        n.squash = n.squash + n.squashV * h
			        // The lean is a spring, not a lerp: driven to the target it arrives with
			        // a little follow-through, which is what sells the stop.
			        n.leanV = n.leanV + (-LEAN_STIFF * (n.lean - leanTarget) - LEAN_DAMP * n.leanV) * h
			        n.lean = n.lean + n.leanV * h
			      }
			      if (n.squash < 0.0004 && n.squash > -0.0004 && n.squashV < 0.01 && n.squashV > -0.01) {
			        n.squash = 0
			        n.squashV = 0
			      }
			      // Drawn, not sprung. The greeting's pose is resolved straight off the clip
			      // clock, so it cannot lag a beat or ring after one -- which is the whole
			      // complaint the spring could not answer. Handing the value back to the
			      // spring when the clip ends IS the exit settle: she relaxes from whatever
			      // the last key left her at instead of snapping to rest.
			      if (n.anim === 'greet') {
			        n.squash = greetKey(GREET_SQUASH, n.frame, n.acc, a.durs)
			        n.squashV = 0
			        // And the same clock takes the art's whole-drawing slide back out, so
			        // the wave moves her arm instead of moving her.
			        n.greetShift = greetKey(GREET_SHIFT, n.frame, n.acc, a.durs)
			      } else if (s.greetShift !== 0) {
			        // Interrupted mid-wave (grabbed, tucked in): slide back instead of
			        // snapping the three pixels the offset was holding.
			        n.greetShift = s.greetShift * (1 - Math.min(1, dt / 150))
			        if (n.greetShift < 0.01 && n.greetShift > -0.01) n.greetShift = 0
			      }
			      if (n.lean < 0.0004 && n.lean > -0.0004 && n.leanV < 0.01 && n.leanV > -0.01) {
			        n.lean = 0
			        n.leanV = 0
			      }

			      // The gait clock only advances on a real walk, and resets when it ends so
			      // the next walk starts its bounce from the ground rather than mid-step.
			      if (n.anim === 'walk' && n.mode === 'walk' && n.vx === 0) {
			        n.gait = s.gait + dt
			      } else {
			        n.gait = 0
			      }

			      if (n.hop > 0 || n.hopV !== 0) {
			        n.hop = n.hop + n.hopV * dts
			        n.hopV = n.hopV - GRAVITY * dts
			        if (n.hop <= 0) {
			          const landing = n.hopV
			          n.hop = 0
			          n.hopV = 0
			          if (landing < -160) {
			            n.squash = clamp(SQUASH_LAND_MIN + -landing / 2600, SQUASH_LAND_MIN, SQUASH_LAND_MAX)
			            n.squashV = 0
			          }
			        }
			      }

			      // Release her in the air and she drifts down instead of dropping. While
			      // the pointer owns her position, gravity stays out of the way.
			      n.swayPhase = s.swayPhase + dt
			      if (!n.drag && (n.bottom > n.ground || n.fallV > 0)) {
			        n.fallV = Math.min(n.fallV + FALL_ACCEL * dts, FALL_TERMINAL)
			        n.bottom = n.bottom - n.fallV * dts
			        if (n.bottom <= n.ground) {
			          const impact = n.fallV
			          n.bottom = n.ground
			          n.fallV = 0
			          if (impact > LAND_IMPACT) touchdown(n, impact)
			        }
			      }

			      // A resting fox is inert: no residual momentum, no wandering.
			      if (n.mode === 'sleep') n.vx = 0

			      const eb = edgeBounds()

			      if (!n.drag && n.mode !== 'sleep') {
			        if (n.vx !== 0) {
			          // A released fling takes priority over the walk cycle, and friction is
			          // exponential and strong, so she coasts to a stop instead of gliding.
			          n.x = n.x + n.vx * dts
			          n.vx = n.vx * Math.exp(-FLING_DAMPING * dts)
			          if (n.vx < FLING_STOP && n.vx > -FLING_STOP) {
			            n.vx = 0
			            settle(n)
			          }
			          // Walls absorb the motion; she does not rebound off them.
			          if (n.x < eb.lo) {
			            n.x = eb.lo
			            stopAtWall(n)
			          } else if (n.x > eb.hi) {
			            n.x = eb.hi
			            stopAtWall(n)
			          }
			        } else if (n.anim === 'walk' && n.mode === 'walk') {
			          // Pixels per second, not fractions: her stride stays the same when the
			          // window is resized.
			          const perSec = stageW > 0 ? WALK_PX_PER_SEC / stageW : WALK_PX_PER_SEC / 1600
			          n.x = n.x + n.facing * perSec * dts
			          if (n.x < eb.lo) {
			            n.x = eb.lo
			            n.facing = 1
			          } else if (n.x > eb.hi) {
			            n.x = eb.hi
			            n.facing = -1
			          }
			        }
			      }

			      if (!n.drag) {
			        if (n.mode !== 'sleep' && n.idleMs > SLEEP_AFTER) {
			          n.mode = 'sleep'
			          n.modeMs = 0
			          // A nap is bounded. Leaving this at infinity is what kept her asleep
			          // until the user clicked: she had no way back to the surface on her
			          // own. 25-50 s reads as a real nap and still feels unhurried.
			          n.modeDur = 25000 + rnd() * 25000
			          n.action = 'yawn'
			          n.anim = 'yawn'
			          n.frame = 0
			          n.acc = 0
			        } else if (n.modeMs >= n.modeDur) {
			          n.modeMs = 0
			          if (n.mode === 'sleep') {
			            // The nap has run its course: stretch and yawn back up into idle
			            // instead of waiting for input.
			            n.mode = 'idle'
			            n.modeDur = 2000 + rnd() * 3000
			            n.idleMs = 0
			            n.action = 'yawn'
			            n.anim = 'yawn'
			            n.frame = 0
			            n.acc = 0
			          } else {
			            const roll = rnd()
			            // Idle is the resting state; walk and sit are excursions that return to
			            // a long idle. Weighted the other way she reads as pacing.
			            if (n.mode === 'walk') {
			              n.mode = 'idle'
			              n.modeDur = 5000 + rnd() * 6000
			            } else if (n.mode === 'sit') {
			              n.mode = 'idle'
			              n.modeDur = 4000 + rnd() * 5000
			            } else if (roll < 0.16) {
			              n.mode = 'walk'
			              n.modeDur = 1600 + rnd() * 2000
			              n.facing = rnd() < 0.5 ? -1 : 1
			            } else if (roll < 0.44) {
			              n.mode = 'sit'
			              n.modeDur = 4000 + rnd() * 5000
			            } else {
			              n.mode = 'idle'
			              n.modeDur = 5000 + rnd() * 6000
			            }
			          }
			          if (n.action === null && n.anim !== n.mode) {
			            n.anim = n.mode
			            n.frame = 0
			            n.acc = 0
			          }
			        }
			      }

			      // The airborne pose outranks whatever the mode machine just chose, so a
			      // drifting fox never flickers back to a ground animation mid-descent.
			      if (!n.drag && n.bottom > n.ground && n.mode !== 'sleep' && n.action === null && n.anim !== 'fall') {
			        n.anim = 'fall'
			        n.frame = 0
			        n.acc = 0
			      }

			      // Everything that can change anim has now run, so bring the loaded
			      // programme back in step before the frame is drawn.
			      syncAnim(n)

			      // The joint rig rides on the same tick. Its clock only runs while a clip
			      // is loaded, and resets when the clip changes so a loop starts at 0.
			      const rigName = rigFor(n)
			      if (rigName !== n.rig) {
			        n.rig = rigName
			        n.rigMs = 0
			      } else if (rigName !== null) {
			        n.rigMs = n.rigMs + dt
			      }

			      return n
			    }

			    // Stop where she is and hold a calm idle, so a click is not just a wave she
			    // walks out of.
			    function pause(n, ms) {
			      n.vx = 0
			      n.mode = 'idle'
			      n.modeMs = 0
			      n.modeDur = ms
			      n.idleMs = 0
			    }

			    function wake(n, action) {
			      n.idleMs = 0
			      if (n.mode === 'sleep') {
			        n.mode = 'idle'
			        n.modeMs = 0
			        n.modeDur = 3500 + rnd() * 3500
			        n.action = 'yawn'
			        n.anim = 'yawn'
			        n.frame = 0
			        n.acc = 0
			        return
			      }
			      if (action !== null && n.action === null) {
			        n.action = action
			        n.anim = action
			        n.frame = 0
			        n.acc = 0
			      }
			    }

			    function sleep(n) {
			      n.idleMs = 0
			      n.vx = 0
			      n.mode = 'sleep'
			      n.modeMs = 0
			      // A tucked-in fox rests long enough to feel settled, then wakes herself.
			      n.modeDur = 15000 + rnd() * 15000
			      n.action = 'yawn'
			      n.anim = 'yawn'
			      n.frame = 0
			      n.acc = 0
			    }

			    // A click caught her mid-descent: the place she was passing becomes solid.
			    function perch(n, at) {
			      n.ground = clamp(at, GROUND, ceiling())
			      n.bottom = n.ground
			      n.fallV = 0
			      n.vx = 0
			      n.idleMs = 0
			      n.squash = SQUASH_LAND_MIN
			      n.squashV = 0
			      if (n.mode === 'sleep') {
			        // Settle her straight into the sleep loop: the yawn that opened the sleep
			        // would otherwise keep playing as an awake pose.
			        n.action = null
			        n.anim = 'sleep'
			        n.frame = 0
			        n.acc = 0
			        return
			      }
			      if (n.action === null) {
			        n.action = 'alert'
			        n.anim = 'alert'
			        n.frame = 0
			        n.acc = 0
			      }
			    }

			    function FoxPet() {
			      const [s, setS] = React.useState(initial)

			      React.useEffect(function () {
			        const doc = rootNode !== null ? rootNode.ownerDocument : null
			        const view = doc !== null && doc !== undefined ? doc.defaultView : null
			        if (view !== null && view !== undefined && typeof view.requestAnimationFrame === 'function') {
			          let handle = 0
			          let stopped = false
			          let last = nowMs()
			          function frame() {
			            if (stopped) return
			            const now = nowMs()
			            let dt = last > 0 && now > 0 ? now - last : TICK
			            if (dt < 1) dt = 1
			            if (dt > 100) dt = 100
			            last = now
			            setS(function (cur) { return tick(cur, dt) })
			            handle = view.requestAnimationFrame(frame)
			          }
			          handle = view.requestAnimationFrame(frame)
			          return function () {
			            stopped = true
			            if (view.cancelAnimationFrame) view.cancelAnimationFrame(handle)
			          }
			        }
			        return ctx.interval(function () {
			          setS(function (cur) { return tick(cur, TICK) })
			        }, TICK)
			      }, [])

			      React.useEffect(function () {
			        const doc = rootNode !== null ? rootNode.ownerDocument : null
			        const view = doc !== null && doc !== undefined ? doc.defaultView : null
			        if (rootNode === null || view === null || view === undefined) return undefined
			        if (typeof view.ResizeObserver !== 'function') return undefined
			        const observer = new view.ResizeObserver(function () {
			          const box = rootNode.getBoundingClientRect()
			          if (box.width > 0 && box.height > 0 && (box.width !== stageW || box.height !== stageH)) {
			            stageW = box.width
			            stageH = box.height
			            setS(function (cur) {
			              // A perched fox has bottom === ground, so if the overlay shrinks
			              // below her she never falls again and overflow: hidden clips her
			              // out of reach. Bring the vertical state inside the new ceiling.
			              const n = Object.assign({}, cur)
			              const cap = ceiling()
			              if (n.ground > cap) n.ground = cap
			              if (n.bottom > cap) n.bottom = cap
			              return n
			            })
			          }
			        })
			        observer.observe(rootNode)
			        return function () { observer.disconnect() }
			      }, [])

			      // Sleep and jump on the wheel. React attaches wheel passively, which would
			      // make preventDefault a no-op, so this is bound directly and non-passively.
			      React.useEffect(function () {
			        const node = foxNode
			        if (node === null || node === undefined || typeof node.addEventListener !== 'function') return undefined
			        function onWheel(e) {
			          if (e.preventDefault) e.preventDefault()
			          const down = e.deltaY > 0
			          setS(function (cur) {
			            const n = Object.assign({}, cur)
			            if (down) {
			              sleep(n)
			              return n
			            }
			            wake(n, null)
			            if (n.mode !== 'sleep' && n.hop === 0) {
			              n.hopV = JUMP_V
			              n.squash = -SQUASH_JUMP
			              n.squashV = 0
			              n.action = 'play'
			              n.anim = 'play'
			              n.frame = 0
			              n.acc = 0
			            }
			            return n
			          })
			        }
			        node.addEventListener('wheel', onWheel, { passive: false })
			        return function () { node.removeEventListener('wheel', onWheel) }
			      }, [])

			      function mutate(fn) {
			        setS(function (cur) {
			          const n = Object.assign({}, cur)
			          fn(n)
			          return n
			        })
			      }

			      const col = s.cell % COLS
			      const row = s.row

			      function endDrag() {
			        if (drag === null) return
			        drag = null
			        mutate(function (n) { n.drag = false })
			      }

			      function onPointerDown(e) {
			        // Middle button is the sleep gesture. Cancelling is safe at button 1:
			        // nothing depends on the compatibility mouse events for it, and it stops
			        // the browser's autoscroll/paste from starting on her.
			        if (e.button === 1) {
			          e.preventDefault()
			          mutate(function (n) {
			            if (n.mode === 'sleep') {
			              n.vx = 0
			              wake(n, null)
			            } else {
			              sleep(n)
			            }
			          })
			          return
			        }
			        if (e.button !== 0) return
			        // Deliberately no preventDefault on the left button: cancelling
			        // pointerdown suppresses the compatibility mouse events, which is what
			        // stopped dblclick (and so the sleep toggle) from ever firing.
			        const rect = e.currentTarget.getBoundingClientRect()
			        drag = {
			          id: e.pointerId,
			          w: rect.width > 0 ? rect.width : 1,
			          sx: e.clientX,
			          sy: e.clientY,
			          ox: s.x,
			          ob: s.bottom,
			          airborne: s.bottom > s.ground + 0.5,
			          lastX: e.clientX,
			          lastT: nowMs(),
			          vx: 0,
			          moved: 0,
			        }
			        if (e.currentTarget.setPointerCapture) {
			          try { e.currentTarget.setPointerCapture(e.pointerId) } catch (err) { /* unsupported */ }
			        }
			        // Cancel any in-flight hop: the hop block integrates regardless of drag,
			        // so grabbing her mid-leap left the sprite bobbing against the pointer.
			        mutate(function (n) {
			          n.drag = true
			          n.idleMs = 0
			          n.vx = 0
			          n.fallV = 0
			          n.hop = 0
			          n.hopV = 0
			        })
			      }

			      function onRootPointerMove(e) {
			        if (drag === null || e.pointerId !== drag.id) return
			        const rect = e.currentTarget.getBoundingClientRect()
			        const w = rect.width > 0 ? rect.width : drag.w
			        if (rect.width > 0) stageW = rect.width
			        if (rect.height > 0) stageH = rect.height
			        const dx = e.clientX - drag.sx
			        const dy = e.clientY - drag.sy
			        // Absolute values: compared as signed, an upward drag produced a negative
			        // dy that never exceeded `moved`, so lifting her straight up and letting
			        // go was misread as a click.
			        const adx = dx > 0 ? dx : -dx
			        const ady = dy > 0 ? dy : -dy
			        drag.moved = adx > ady ? adx : ady
			        const now = nowMs()
			        if (now > 0 && drag.lastT > 0) {
			          const dms = now - drag.lastT
			          if (dms >= 8) {
			            const v = (e.clientX - drag.lastX) / w / (dms / 1000)
			            drag.vx = drag.vx * 0.35 + v * 0.65
			            drag.lastX = e.clientX
			            drag.lastT = now
			          }
			        } else {
			          drag.lastX = e.clientX
			          drag.lastT = now
			        }
			        const eb = edgeBounds()
			        const nx = clamp(drag.ox + dx / w, eb.lo, eb.hi)
			        const nb = clamp(drag.ob - dy, 0, ceiling())
			        mutate(function (n) {
			          n.x = nx
			          n.bottom = nb
			          if (dx > 4) n.facing = 1
			          else if (dx < -4) n.facing = -1
			        })
			      }

			      function onRootPointerUp(e) {
			        if (drag === null || e.pointerId !== drag.id) return
			        const d = drag
			        drag = null
			        if (d.moved < 4) {
			          mutate(function (n) {
			            n.drag = false
			            // A click that caught her in the air is a perch, not a poke.
			            if (d.airborne) {
			              perch(n, n.bottom)
			              return
			            }
			            // No acknowledgement pop on the click any more. It was a -0.07
			            // stretch, nine pixels taller, and alongside the greeting's own
			            // gather it had nothing left to do but fight it. Her reaction to a
			            // poke is the beat table now: she compresses first, then opens.
			            wake(n, 'greet')
			            pause(n, 6000 + rnd() * 6000)
			          })
			          return
			        }
			        const vx = clamp(d.vx, -FLING_MAX, FLING_MAX)
			        mutate(function (n) {
			          n.drag = false
			          n.idleMs = 0
			          // Letting go puts the default floor back: the ledge only lasts until
			          // she is dropped again.
			          n.ground = GROUND
			          n.fallV = 0
			          if (n.mode === 'sleep') {
			            n.vx = 0
			            return
			          }
			          n.vx = vx
			          // A hard flick turns into a tumble, and overrides whatever she was
			          // doing: the spin is the direct consequence of the throw.
			          const speed = vx > 0 ? vx : -vx
			          if (speed > FLING_TUMBLE) {
			            n.action = 'spin'
			            n.anim = 'spin'
			            n.frame = 0
			            n.acc = 0
			          } else if (n.action === null && vx !== 0) {
			            n.anim = 'walk'
			            n.frame = 0
			            n.acc = 0
			          }
			          if (vx > 0.05) n.facing = 1
			          else if (vx < -0.05) n.facing = -1
			        })
			      }

			      function onDoubleClick(e) {
			        e.preventDefault()
			        mutate(function (n) {
			          if (n.mode === 'sleep') {
			            n.vx = 0
			            wake(n, null)
			          } else {
			            sleep(n)
			          }
			        })
			      }

			      function onContextMenu(e) {
			        e.preventDefault()
			        mutate(function (n) {
			          n.x = 0.5
			          n.ground = GROUND
			          n.bottom = GROUND
			          n.vx = 0
			          n.fallV = 0
			          n.hop = 0
			          n.hopV = 0
			          n.squash = 0
			          n.squashV = 0
			          wake(n, null)
			        })
			      }

			      function onFoxEnter(e) {
			        petX = e.clientX
			        petDir = 0
			        strokes = 0
			      }

			      function onFoxMove(e) {
			        if (drag !== null) return
			        const dx = e.clientX - petX
			        petX = e.clientX
			        if (dx > 2 || dx < -2) {
			          const dir = dx > 0 ? 1 : -1
			          if (petDir !== 0 && dir !== petDir) {
			            strokes += 1
			            if (strokes >= 4) {
			              strokes = 0
			              petDir = 0
			              mutate(function (n) {
			                n.idleMs = 0
			                if (n.mode !== 'sleep' && n.action === null) {
			                  n.action = 'play'
			                  n.anim = 'play'
			                  n.frame = 0
			                  n.acc = 0
			                  n.hopV = 340
			                  n.squash = -SQUASH_JUMP
			                  n.squashV = 0
			                }
			              })
			              return
			            }
			          }
			          petDir = dir
			        }
			      }

			      function onFoxLeave() {
			        strokes = 0
			        petDir = 0
			      }

			      function onImgLoad() {
			        mutate(function (n) { n.imgStatus = 'ok' })
			      }

			      function onImgError() {
			        mutate(function (n) {
			          n.imgStatus = 'failed'
			          if (n.src !== SHEET_REMOTE) n.src = SHEET_REMOTE
			        })
			      }

			      const rootStyle = {
			        position: 'absolute',
			        left: 0,
			        top: 0,
			        right: 0,
			        bottom: 0,
			        overflow: 'hidden',
			        pointerEvents: s.drag ? 'auto' : 'none',
			      }

			      // Height above whatever surface she is standing on drives the drift and
			      // the shadow's depth cue. A perched fox has lift 0 and a solid shadow.
			      const lift = s.bottom - s.ground
			      const depth = clamp(lift / 320, 0, 1)
			      const swayAmp = clamp(lift / 60, 0, 1) * FALL_SWAY_PX
			      const sway = lift > 0.5 ? Math.sin((s.swayPhase / FALL_SWAY_PERIOD) * 2 * Math.PI) * swayAmp : 0
			      // Asleep she is not frozen: a slow thoracic heave rides on top of the
			      // pose spring, so the sleeping row breathes instead of holding a still.
			      // Volume-conserving: what she gains in height she gives back in width.
			      // See SLEEP_BREATH for why it is this small.
			      const breath = s.mode === 'sleep'
			        ? Math.sin((s.modeMs / SLEEP_BREATH_MS) * 2 * Math.PI) * SLEEP_BREATH
			        : 0
			      const stretched = 1 + s.squash - breath * 0.5
			      const squashed = 1 - s.squash + breath

			      // The gait bounce, only while a real walk is driving the legs. One rise
			      // and fall per footfall, so the sprite stops looking like it is sliding.
			      const walking = s.anim === 'walk' && s.mode === 'walk' && s.vx === 0
			      const bob = walking ? Math.sin((s.gait / BOB_PERIOD) * 2 * Math.PI) * BOB_AMP : 0

			      const positioned = stageW > 0
			      const px = positioned ? s.x * stageW - CW / 2 + sway + s.greetShift : 0
			      // rotate() sits before scaleX() so the tilt is applied in screen space and
			      // does not mirror with her: leaning into travel looks the same both ways.
			      const motion = 'rotate(' + s.lean + 'rad) scaleX(' + (s.facing * stretched) + ') scaleY(' + squashed + ')'

			      const foxStyle = {
			        position: 'absolute',
			        left: positioned ? 0 : (s.x * 100) + '%',
			        bottom: s.bottom + 'px',
			        width: CW + 'px',
			        height: CH + 'px',
			        transform: positioned
			          ? 'translate3d(' + px + 'px,' + bob + 'px,0) ' + motion
			          : 'translateX(-50%) ' + motion,
			        // Scale about her feet, so a squash never lifts her off the surface.
			        transformOrigin: '50% 100%',
			        pointerEvents: 'auto',
			        touchAction: 'none',
			        cursor: s.drag ? 'grabbing' : 'grab',
			        willChange: 'transform',
			        userSelect: 'none',
			        WebkitUserSelect: 'none',
			      }

			      const shadowStyle = {
			        position: 'absolute',
			        left: '50%',
			        bottom: '0px',
			        width: (CW * 0.62) + 'px',
			        height: (CW * 0.14) + 'px',
			        marginLeft: -(CW * 0.31) + 'px',
			        borderRadius: '50%',
			        background: 'radial-gradient(ellipse at center, rgba(0,0,0,0.38) 0%, rgba(0,0,0,0.16) 55%, rgba(0,0,0,0) 100%)',
			        transform: 'scale(' + (1 - depth * 0.5) + ')',
			        opacity: 1 - depth * 0.55,
			        pointerEvents: 'none',
			      }

			      const clipStyle = {
			        position: 'absolute',
			        left: 0,
			        bottom: 0,
			        width: CW + 'px',
			        height: CH + 'px',
			        overflow: 'hidden',
			        transform: 'translate3d(0,' + (-s.hop) + 'px,0)',
			        pointerEvents: 'none',
			      }

			      const imgStyle = {
			        position: 'absolute',
			        left: 0,
			        top: 0,
			        display: 'block',
			        width: SHEET_W + 'px',
			        height: SHEET_H + 'px',
			        maxWidth: 'none',
			        maxHeight: 'none',
			        transform: 'translate3d(' + (-col * CW) + 'px,' + (-row * CH) + 'px,0)',
			        willChange: 'transform',
			        pointerEvents: 'none',
			        userSelect: 'none',
			        WebkitUserSelect: 'none',
			      }

			      const fallbackStyle = {
			        position: 'absolute',
			        left: 0,
			        bottom: 0,
			        width: CW + 'px',
			        height: CH + 'px',
			        display: 'flex',
			        alignItems: 'flex-end',
			        justifyContent: 'center',
			        fontSize: '44px',
			        lineHeight: 1,
			        border: '1px dashed rgba(120, 170, 255, 0.9)',
			        borderRadius: '8px',
			        color: '#fff',
			      }

			      const probeStyle = {
			        position: 'absolute',
			        left: 0,
			        top: 0,
			        width: '1px',
			        height: '1px',
			        opacity: 0,
			        pointerEvents: 'none',
			      }

			      // The joint layers. While a clip is loaded the cell is drawn as three
			      // masked copies of the same sprite — torso, then head, then tail — each
			      // posed by its own affine matrix, so the hierarchy composes in order. At
			      // the neutral pose the three tiles are pixel-identical to the flat sprite,
			      // which is why the swap in and out of a clip is invisible.
			      const rigCfg = s.rig !== null && s.rig !== undefined ? RIG_ANIMATIONS[s.rig] : null
			      const rigPose = rigCfg !== null && rigCfg !== undefined ? rigPoseAt(rigCfg, s.rigMs) : null

			      function rigLayer(joint, region, matrix) {
			        return React.createElement(
			          'div',
			          { 'data-fox-joint': joint, style: rigLayerStyle(matrix, region) },
			          React.createElement('img', {
			            src: s.src,
			            alt: '',
			            draggable: false,
			            style: imgStyle,
			          }),
			        )
			      }

			      const inner = s.imgStatus === 'failed'
			        ? React.createElement('div', { style: fallbackStyle }, '\uD83E\uDD8A')
			        : rigPose !== null
			          ? React.createElement(
			              'div',
			              { 'data-fox-pet': 'rig', style: clipStyle },
			              rigLayer('torso', null, rigPose.torso),
			              rigLayer('head', RIG_REGION.head, rigPose.head),
			              rigLayer('tail', RIG_REGION.tail, rigPose.tail),
			            )
			          : React.createElement(
			              'div',
			              { style: clipStyle },
			              React.createElement('img', {
			                src: s.src,
			                alt: '',
			                draggable: false,
			                style: imgStyle,
			              }),
			            )

			      return React.createElement(
			        'div',
			        {
			          ref: function (node) {
			            if (node === null) return
			            rootNode = node
			            if (!measured) {
			              measured = true
			              const box = node.getBoundingClientRect()
			              if (box.width > 0 && box.height > 0) {
			                stageW = box.width
			                stageH = box.height
			                setS(function (cur) { return Object.assign({}, cur) })
			              }
			            }
			          },
			          'data-fox-pet': 'root',
			          style: rootStyle,
			          onPointerMove: onRootPointerMove,
			          onPointerUp: onRootPointerUp,
			          onPointerCancel: onRootPointerUp,
			        },
			        React.createElement(
			          'div',
			          {
			            ref: function (node) { foxNode = node },
			            'data-fox-pet': 'fox',
			            style: foxStyle,
			            title: 'Folio the fox \u2014 click to poke her \u00b7 double-click or middle-click to tuck her in \u00b7 scroll down for sleep, up for a leap \u00b7 drag her anywhere and let go to drop her \u00b7 catch her mid-fall with a click to perch her there \u00b7 stroke her fur to play \u00b7 right-click to bring her home',
			            onPointerDown: onPointerDown,
			            onLostPointerCapture: endDrag,
			            onDoubleClick: onDoubleClick,
			            onContextMenu: onContextMenu,
			            onMouseEnter: onFoxEnter,
			            onMouseMove: onFoxMove,
			            onMouseLeave: onFoxLeave,
			          },
			          React.createElement('div', { style: shadowStyle }),
			          inner,
			        ),
			        React.createElement('img', {
			          src: s.src,
			          alt: '',
			          draggable: false,
			          onLoad: onImgLoad,
			          onError: onImgError,
			          style: probeStyle,
			        }),
			      )
			    }

			    slots.inject('shell.overlay', function () {
			      return slots.register(
			        { name: 'shell.overlay', id: 'fox-pet-folio', order: 40, label: 'Folio the fox' },
			        FoxPet,
			      )
			    })
			  },
			}
		})();
		exports.apply = plugin.apply;
		exports.inject = plugin.inject;
		return module.exports;
	}
});
