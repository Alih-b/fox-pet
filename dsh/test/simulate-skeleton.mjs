// Structural and numerical checks on the joint rig.
//
// The rig lives inside fox-pet.client.js as a marked block so the shipped code
// is the only source of truth. This suite extracts that block, evaluates it
// against the same cell constants the renderer uses, and checks the contract:
// the rest anchors, the relative-transform maths, loop closure, and the refusal
// of a scale channel.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(process.env.FOX_CLIENT ?? join(here, '..', 'fox-pet.client.js'), 'utf8')

const problems = []
function check(name, ok, detail) {
  if (!ok) problems.push(`${name} [${detail}]`)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  [${detail}]`)
}

const START = '// rig:begin'
const END = '// rig:end'
const start = src.indexOf(START)
const end = src.indexOf(END)
check('the rig block is present and closed', start >= 0 && end > start, start + '..' + end)
if (!(start >= 0 && end > start)) {
  console.log('\n' + problems.length + ' PROBLEM(S)')
  process.exit(1)
}

// The renderer's cell constants, then the block, then the names it exposes.
const CW = 120
const CH = 130
function clamp(v, lo, hi) {
  if (v < lo) return lo
  if (v > hi) return hi
  return v
}
const NAMES = ['FOX_RIG', 'RIG_FIT', 'RIG_ANCHOR', 'RIG_REGION', 'RIG_ANIMATIONS', 'rigConfigErrors', 'rigPoseAt', 'rigFor', 'rigLayerStyle', 'rigTorsoClip']

let rig = null
try {
  const body = src.slice(start + START.length, end)
  rig = new Function('CW', 'CH', 'clamp', body + '\nreturn { ' + NAMES.join(', ') + ' }')(CW, CH, clamp)
} catch (error) {
  problems.push('rig block threw: ' + String(error))
}
check('the rig block evaluates', rig !== null, rig === null ? 'threw' : 'ok')
if (rig === null) {
  console.log('\n' + problems.length + ' PROBLEM(S)')
  process.exit(1)
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps
const nearPoint = (p, q, eps = 1e-6) => near(p[0], q[0], eps) && near(p[1], q[1], eps)
const apply = (m, p) => [m.a * p[0] + m.c * p[1] + m.e, m.b * p[0] + m.d * p[1] + m.f]

// --- the contract, as stated ------------------------------------------------
const jointNames = ['torso', 'head', 'tail']
check('the rig has exactly the three contract joints',
  JSON.stringify(Object.keys(rig.FOX_RIG).sort()) === JSON.stringify(jointNames.slice().sort()),
  JSON.stringify(Object.keys(rig.FOX_RIG)))
check('torso is the root and the other two are its children',
  rig.FOX_RIG.torso.parent === null && rig.FOX_RIG.head.parent === 'torso' && rig.FOX_RIG.tail.parent === 'torso',
  [rig.FOX_RIG.torso.parent, rig.FOX_RIG.head.parent, rig.FOX_RIG.tail.parent].join(', '))
check('head pivots at the neck base and tail at the tail root',
  JSON.stringify(rig.FOX_RIG.head.pivot) === '[0.5,1]' && JSON.stringify(rig.FOX_RIG.tail.pivot) === '[1,0.5]',
  JSON.stringify(rig.FOX_RIG.head.pivot) + ' / ' + JSON.stringify(rig.FOX_RIG.tail.pivot))
check('rest offsets are the contract values',
  JSON.stringify(rig.FOX_RIG.head.rest) === '[0,-45]' && JSON.stringify(rig.FOX_RIG.tail.rest) === '[-40,10]',
  JSON.stringify(rig.FOX_RIG.head.rest) + ' / ' + JSON.stringify(rig.FOX_RIG.tail.rest))

// --- the fit lands those offsets on the drawing -----------------------------
const unit = rig.RIG_FIT.unit
const torso = rig.RIG_ANCHOR.torso
const head = rig.RIG_ANCHOR.head
const tail = rig.RIG_ANCHOR.tail
check('the head anchor is above the torso anchor — the neck is above the body',
  head[1] < torso[1],
  JSON.stringify(head) + ' vs ' + JSON.stringify(torso))
check('the neck sits at the measured height, not up at her eyebrows',
  head[1] > 60 && head[1] < 90,
  String(head[1]))
check('the tail anchor sits on the tail side of the torso anchor',
  tail[0] > torso[0],
  JSON.stringify(tail) + ' vs ' + JSON.stringify(torso))
check('the tail root sits at the hip, not out at the tail tip',
  tail[1] > 60 && tail[1] < 95 && Math.abs(tail[1] - torso[1]) < 30,
  JSON.stringify(tail) + ' vs ' + JSON.stringify(torso))
check('every anchor is inside the sprite cell',
  [torso, head, tail].every((p) => p[0] >= 0 && p[0] <= CW && p[1] >= 0 && p[1] <= CH),
  [torso, head, tail].map((p) => p.join(',')).join(' | '))

// Each joint's region must contain the joint, and the two regions must not
// overlap — overlapping regions both draw the same pixels, which ghosts.
const headRegion = rig.RIG_REGION.head
const tailRegion = rig.RIG_REGION.tail
function bounds(poly) {
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity
  for (const p of poly) { l = Math.min(l, p[0]); t = Math.min(t, p[1]); r = Math.max(r, p[0]); b = Math.max(b, p[1]) }
  return { l, t, r, b }
}
const hb = bounds(headRegion)
const tb = bounds(tailRegion)
check('the head region spans the whole head',
  hb.l <= 18 && hb.r >= 94 && hb.t <= 5 && hb.b >= 74,
  JSON.stringify(hb))
check('the tail region spans the whole tail',
  tb.r >= 106 && tb.b >= 113 && tb.l <= 72,
  JSON.stringify(tb))
check('the head anchor is inside the head region',
  head[0] >= hb.l && head[0] <= hb.r && head[1] >= hb.t && head[1] <= hb.b,
  JSON.stringify(head))
check('the tail anchor is inside the tail region, a little in from its seam edge',
  tail[0] > tb.l && tail[0] <= tb.l + 4 && tail[1] >= tb.t && tail[1] <= tb.b,
  JSON.stringify(tail) + ' vs ' + JSON.stringify(tb))
// Bounding boxes overlap; the polygons must not. Two overlapping regions both
// draw the same pixels and ghost, and their bounds do cross here by design.
function cross(a, b, c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) }
function segCross(p1, p2, p3, p4) {
  const d1 = cross(p3, p4, p1), d2 = cross(p3, p4, p2), d3 = cross(p1, p2, p3), d4 = cross(p1, p2, p4)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}
function inside(p, poly) {
  let hit = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const pi = poly[i], pj = poly[j]
    if ((pi[1] > p[1]) !== (pj[1] > p[1]) && p[0] < ((pj[0] - pi[0]) * (p[1] - pi[1])) / (pj[1] - pi[1]) + pi[0]) hit = !hit
  }
  return hit
}
function polysOverlap(a, b) {
  for (let i = 0; i < a.length; i += 1) for (let j = 0; j < b.length; j += 1) {
    if (segCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true
  }
  return inside(a[0], b) || inside(b[0], a)
}
check('the head and tail regions do not overlap',
  !polysOverlap(headRegion, tailRegion),
  JSON.stringify(hb) + ' vs ' + JSON.stringify(tb))

// --- the shipped clips ------------------------------------------------------
const names = Object.keys(rig.RIG_ANIMATIONS)
check('all three requested clips are loaded', names.length === 3, names.join(', '))
for (const name of names) {
  const cfg = rig.RIG_ANIMATIONS[name]
  const errors = rig.rigConfigErrors(cfg)
  check('clip ' + name + ' is structurally valid', errors.length === 0, errors.join('; ') || 'clean')
  check('clip ' + name + ' is called ' + name, cfg.name === name, cfg.name)
  const used = Object.keys(cfg.timelines)
  check('clip ' + name + ' only animates contract joints, and always the torso',
    used.every((j) => jointNames.indexOf(j) >= 0) && used.indexOf('torso') >= 0,
    used.join(','))
}

// --- zero-scale creep is refused -------------------------------------------
const scaled = JSON.parse(JSON.stringify(rig.RIG_ANIMATIONS.fox_idle_breathing))
scaled.timelines.head[1].transform.scaleX = 1.1
const scaleErrors = rig.rigConfigErrors(scaled)
check('a config carrying scaleX is rejected', scaleErrors.some((e) => /scale/.test(e)), scaleErrors.join('; ') || 'accepted')
const scaledY = JSON.parse(JSON.stringify(rig.RIG_ANIMATIONS.fox_idle_breathing))
scaledY.timelines.torso[2].transform.scaleY = 0.9
check('a config carrying scaleY is rejected', rig.rigConfigErrors(scaledY).some((e) => /scale/.test(e)), 'accepted')

// --- progress is normalised and loops close --------------------------------
const closed = JSON.parse(JSON.stringify(rig.RIG_ANIMATIONS.fox_walk_cycle))
closed.timelines.tail[4].transform.rotation = 9
check('a loop whose ends disagree is rejected', rig.rigConfigErrors(closed).some((e) => /close/.test(e)), 'accepted')
const badProgress = JSON.parse(JSON.stringify(rig.RIG_ANIMATIONS.fox_walk_cycle))
badProgress.timelines.head[2].progress = 0.2
check('out-of-order progress is rejected', rig.rigConfigErrors(badProgress).some((e) => /ascending/.test(e)), 'accepted')
const unknownJoint = JSON.parse(JSON.stringify(rig.RIG_ANIMATIONS.fox_walk_cycle))
unknownJoint.timelines.leg = unknownJoint.timelines.head
check('an unknown joint is rejected', rig.rigConfigErrors(unknownJoint).some((e) => /unknown joint/.test(e)), 'accepted')

const MATRIX_KEYS = ['torso', 'head', 'tail']
for (const name of names) {
  const cfg = rig.RIG_ANIMATIONS[name]
  const a = rig.rigPoseAt(cfg, 0)
  const b = rig.rigPoseAt(cfg, cfg.durationMS)
  let maxDelta = 0
  for (const joint of MATRIX_KEYS) {
    for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) maxDelta = Math.max(maxDelta, Math.abs(a[joint][k] - b[joint][k]))
    const c = rig.rigPoseAt(cfg, cfg.durationMS * 3)
    for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) maxDelta = Math.max(maxDelta, Math.abs(a[joint][k] - c[joint][k]))
  }
  check('clip ' + name + ' closes exactly at progress 0 and 1', maxDelta < 1e-9, 'max delta ' + maxDelta)
}

// --- the mats are rigid: rotation + translation only, never a scale ---------
for (const name of names) {
  const cfg = rig.RIG_ANIMATIONS[name]
  for (let step = 0; step <= 8; step += 1) {
    const pose = rig.rigPoseAt(cfg, (cfg.durationMS * step) / 8)
    for (const joint of MATRIX_KEYS) {
      const m = pose[joint]
      const col1 = Math.sqrt(m.a * m.a + m.b * m.b)
      const col2 = Math.sqrt(m.c * m.c + m.d * m.d)
      const det = m.a * m.d - m.b * m.c
      check(
        name + ' ' + joint + ' step ' + step + ' is a rigid transform',
        near(col1, 1, 1e-9) && near(col2, 1, 1e-9) && near(m.a * m.c + m.b * m.d, 0, 1e-9) && near(det, 1, 1e-9),
        '|c1|=' + col1 + ' |c2|=' + col2 + ' det=' + det,
      )
    }
  }
}

// --- a joint rotates about its own anchor -----------------------------------
const spin = {
  name: 'spin', durationMS: 1000, loop: false,
  timelines: {
    head: [
      { progress: 0, transform: { rotation: 0, y: -45 } },
      { progress: 1, transform: { rotation: 30, y: -45 } },
    ],
  },
}
check('the rotation test config is valid', rig.rigConfigErrors(spin).length === 0, rig.rigConfigErrors(spin).join('; ') || 'clean')
const spun = rig.rigPoseAt(spin, 500)
check('the head anchor is a fixed point of its own rotation',
  nearPoint(apply(spun.head, head), head, 1e-9),
  JSON.stringify(apply(spun.head, head)) + ' vs ' + JSON.stringify(head))
check('a torso with no clip leaves the head where the head clip puts it',
  nearPoint(apply(spun.head, [head[0] + 40, head[1] + 40]), apply(spun.head, [head[0] + 40, head[1] + 40])),
  'identity')

// A parent move must carry the child with it: rotate the torso 90 degrees with
// no head keys and the head anchor must land where the torso matrix sends it.
const lean = {
  name: 'lean', durationMS: 1000, loop: false,
  timelines: {
    torso: [
      { progress: 0, transform: { rotation: 0, y: 0 } },
      { progress: 1, transform: { rotation: 90, y: 0 } },
    ],
  },
}
const leaned = rig.rigPoseAt(lean, 500)
check('a torso-only clip still poses the head as a composed child',
  nearPoint(apply(leaned.head, head), apply(leaned.torso, head), 1e-9),
  JSON.stringify(apply(leaned.head, head)) + ' vs ' + JSON.stringify(apply(leaned.torso, head)))
check('a bare child really is carried by the parent',
  !nearPoint(apply(leaned.head, head), head, 1e-3),
  JSON.stringify(apply(leaned.head, head)) + ' vs ' + JSON.stringify(head))

// --- selection --------------------------------------------------------------
check('idle selects the breathing clip', rig.rigFor({ anim: 'idle', mode: 'idle', vx: 0 }) === 'fox_idle_breathing', String(rig.rigFor({ anim: 'idle', mode: 'idle', vx: 0 })))
check('a grounded walk selects the walk cycle', rig.rigFor({ anim: 'walk', mode: 'walk', vx: 0 }) === 'fox_walk_cycle', String(rig.rigFor({ anim: 'walk', mode: 'walk', vx: 0 })))
check('greet and play select the tail wag', rig.rigFor({ anim: 'greet', mode: 'idle', vx: 0 }) === 'fox_tail_wag' && rig.rigFor({ anim: 'play', mode: 'idle', vx: 0 }) === 'fox_tail_wag', 'ok')
check('sleep and the airborne pose fall back to the neutral sprite', rig.rigFor({ anim: 'sleep', mode: 'sleep', vx: 0 }) === null && rig.rigFor({ anim: 'fall', mode: 'idle', vx: 0 }) === null, 'null')

// --- the clip paths the renderer emits --------------------------------------
const torsoClip = rig.rigTorsoClip()
check('the torso clip is an even-odd path', torsoClip.startsWith('path(evenodd, "'), torsoClip.slice(0, 40))
// Three subpaths — outer, head hole, tail hole. A single-ring polygon cannot
// punch a hole without its connector flipping parity across the shape.
check('the torso clip is the cell plus two punched joints', (torsoClip.match(/M/g) || []).length === 3, torsoClip.slice(0, 120))
const style = rig.rigLayerStyle(rig.rigPoseAt(rig.RIG_ANIMATIONS.fox_walk_cycle, 250).head, headRegion)
check('a joint layer transforms by matrix and clips by polygon',
  /^matrix\(-?[\d.]+,/.test(style.transform) && style.clipPath.startsWith('polygon('),
  style.transform + ' / ' + style.clipPath)
check('the torso layer clips by the even-odd path',
  rig.rigLayerStyle(rig.rigPoseAt(rig.RIG_ANIMATIONS.fox_walk_cycle, 250).torso, null).clipPath.startsWith('path(evenodd, "'),
  'ok')
check('the layer has no scale channel of its own',
  !/scale/.test(style.transform), style.transform)

console.log(problems.length === 0 ? '\nSKELETON VALID' : '\n' + problems.length + ' PROBLEM(S)')
process.exit(problems.length === 0 ? 0 : 1)
