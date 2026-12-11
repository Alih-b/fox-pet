// Shake probe: what the transform channels actually do across one greeting.
//
// The report is that the greeting "lags and moves her hand up and down while a
// bit shaking/vibrating". That is a claim about numbers, not taste, so measure
// it: drive the real engine through a click, sample every render channel every
// frame, and see where the travel sits. The body's travel belongs INSIDE the
// wave; before the fix the wave window was flat and every pixel of movement sat
// outside it as two row-swap pops -- pop, six hundred milliseconds of dead
// stillness, pop -- with a four-frame hand pump in the middle.
//
//   node test/probe-greet-motion.mjs
import { readFileSync } from 'node:fs'

const SRC_PATH = process.env.FOX_CLIENT ?? new URL('../fox-pet.client.js', import.meta.url)
const src = readFileSync(SRC_PATH, 'utf8')

let clock = 1000000
Date.now = () => clock

function makeDoc() {
  const view = {
    rafCb: null,
    rafLive: false,
    requestAnimationFrame(cb) { view.rafCb = cb; view.rafLive = true; return 1 },
    cancelAnimationFrame() { view.rafLive = false; view.rafCb = null },
    ResizeObserver: class { constructor(cb) { this.cb = cb; view._ro = this } observe() {} disconnect() {} },
    getComputedStyle: () => ({ pointerEvents: 'auto', zIndex: 'auto' }),
  }
  const doc = { defaultView: view, documentElement: { clientWidth: 1600, clientHeight: 900 }, view }
  doc.createElement = (tag) => makeNode(tag, doc)
  return doc
}

function makeNode(tag, doc) {
  return {
    tagName: String(tag).toUpperCase(),
    ownerDocument: doc,
    style: {},
    _listeners: {},
    addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn) },
    removeEventListener(type, fn) {
      const list = this._listeners[type] || []
      const i = list.indexOf(fn)
      if (i >= 0) list.splice(i, 1)
    },
    getBoundingClientRect: () => ({ width: stage.width, height: stage.height, x: 0, y: 0 }),
    setAttribute() {},
    getAttribute() { return null },
    contains() { return false },
  }
}

const doc = makeDoc()
const values = []
let cursor = 0
let effects = []
let mounted = false
let registered = null
const nodeCache = new Map()

globalThis.React = {
  useState(init) {
    const i = cursor
    cursor += 1
    if (values.length <= i) values.push(init)
    return [values[i], (u) => { values[i] = typeof u === 'function' ? u(values[i]) : u }]
  },
  useEffect(fn) { if (!mounted) effects.push(fn) },
  createElement(type, props, ...children) {
    const element = { type, props: props ?? {}, children }
    const ref = element.props.ref
    if (typeof ref === 'function') {
      const key = String(type) + ':' + String(element.props['data-fox-pet'] ?? '')
      if (!nodeCache.has(key)) nodeCache.set(key, makeNode(type, doc))
      ref(nodeCache.get(key))
    }
    return element
  },
}

const slots = {
  inject(key, cb) { cb(); return () => {} },
  register(options, component) { registered = { options, component }; return () => {} },
}
const ctx = { get: (n) => (n === 'slots' ? slots : undefined), interval() { return () => {} } }

new Function(src)().apply(ctx)

function render() { cursor = 0; return registered.component({}) }
function state() { return values[0] }
function tick(n = 1) {
  for (let i = 0; i < n; i += 1) {
    clock += 16
    if (doc.view.rafCb) doc.view.rafCb()
  }
}
const stage = { width: 1600, height: 900 }
function rect() { return { width: stage.width, height: stage.height, x: 0, y: 0 } }

let el = render()
mounted = true
for (const fn of effects) fn()
el = render()

function fox() { return el.children[0] }
function pointerDown(x, y, id) {
  fox().props.onPointerDown({
    button: 0, pointerId: id, clientX: x, clientY: y,
    preventDefault() {},
    currentTarget: { getBoundingClientRect: rect, setPointerCapture() {} },
  })
  el = render()
}
function pointerUp(x, y, id) {
  el.props.onPointerUp({ pointerId: id, clientX: x, clientY: y, currentTarget: { getBoundingClientRect: rect } })
  el = render()
}

// Render size is what the eye sees: 192x208 cells at 0.625 are 120x130 px.
const PX_H = 130
const toPx = (v) => v * PX_H

function analyse(name, samples) {
  let min = Infinity
  let max = -Infinity
  for (const v of samples) {
    if (v < min) min = v
    if (v > max) max = v
  }
  const p2p = max - min
  console.log(
    '  ' + name.padEnd(7) + ' min=' + min.toFixed(5) + ' max=' + max.toFixed(5)
    + ' p2p=' + p2p.toFixed(5) + '  ' + toPx(p2p).toFixed(2) + 'px on screen',
  )
}

// Total travel (sum of |delta|) inside a half-open sample window.
function travel(samples, from, to) {
  let sum = 0
  for (let i = Math.max(1, from); i < to && i < samples.length; i += 1) sum += Math.abs(samples[i] - samples[i - 1])
  return toPx(sum)
}

// Magnitude ramp plus a sign row. One symmetric sparkline cannot tell a gather
// from an open, and reading the shape backwards is how a motion gets tuned to
// do the opposite of what it should.
const MAG = ' \u2581\u2582\u2583\u2584\u2585\u2586\u2587'
function trace(label, samples) {
  const peak = Math.max(...samples.map((v) => Math.abs(v)), 1e-9)
  const cols = 45
  let mag = ''
  let sgn = ''
  for (let c = 0; c < cols; c += 1) {
    const i = Math.round((c / (cols - 1)) * (samples.length - 1))
    const v = samples[i] / peak
    mag += MAG[Math.max(0, Math.min(7, Math.round(Math.abs(v) * 7)))]
    sgn += Math.abs(v) < 0.04 ? ' ' : v > 0 ? '+' : '-'
  }
  console.log('  ' + label.padEnd(7) + ' ' + mag + '   magnitude')
  console.log('         ' + sgn + '   sign (each column = 32 ms)')
}

function run(entry, frames) {
  const windows = []
  console.log(`
=== greeting from ${entry} ===`)

  for (let i = 0; i < 400; i += 1) tick(1)
  el = render()
  if (entry === 'walking') {
    for (let i = 0; i < 20000 && state().anim !== 'walk'; i += 1) {
      tick(1)
      if (i % 600 === 599) { fox().props.onContextMenu({ preventDefault() {} }); el = render() }
    }
    for (let i = 0; i < 20; i += 1) { tick(1); el = render() }
  } else {
    fox().props.onContextMenu({ preventDefault() {} })
    el = render()
    for (let i = 0; i < 30; i += 1) { tick(1); el = render() }
  }
  console.log(`  entry: anim=${state().anim} mode=${state().mode} lean=${state().lean.toFixed(5)}`)

  pointerDown(800, 300, 900)
  pointerUp(800, 300, 900)

  const squash = []
  const lean = []
  const x = []
  const cells = []
  for (let i = 0; i < frames; i += 1) {
    const s = state()
    squash.push(s.squash)
    lean.push(s.lean)
    x.push(s.x)
    cells.push(s.cell)
    tick(1)
    el = render()
  }

  console.log(`  frames sampled: ${frames} (~${Math.round(frames * 16)} ms)`)
  analyse('squash', squash)
  analyse('lean', lean)
  trace('squash', squash)
  trace('lean', lean)
  console.log(`  atlas cells touched: [${[...new Set(cells)].join(', ')}]  (the wave is 0,1,2,1,3)`)

  // The authored wave runs 660 ms from the click: 41 frames at 16 ms. The MID
  // band is frames 13-31, 208-496 ms: the paw's rise, its peak hold and its
  // fall. This is the band the old body was measured dead-still across, which
  // is exactly the "frozen body, moving hand" in the report.
  const WAVE = 41
  for (const [name, samples] of [['squash', squash], ['lean', lean]]) {
    const during = travel(samples, 0, WAVE)
    const mid = travel(samples, 13, 31)
    const after = travel(samples, WAVE, samples.length)
    console.log(`  ${name.padEnd(7)} travel during=${during.toFixed(2)}px  mid-wave=${mid.toFixed(2)}px  after=${after.toFixed(2)}px`)
    windows.push({ name, during, mid, after })
  }
  const xTravel = travel(x, 0, x.length)
  if (xTravel > 0.5) console.log(`  ! she slid ${xTravel.toFixed(1)}px while waving`)
  return windows
}

const FRAMES = 90 // 1.44 s: the 660 ms wave plus everything that rings after it
const idle = run('standing idle', FRAMES)
const walk = run('walking', FRAMES)

console.log('\n=== verdict: is the travel INSIDE the wave? ===')
let failed = 0
for (const [label, wins] of [['from idle', idle], ['from walking', walk]]) {
  const during = wins.reduce((a, w) => a + w.during, 0)
  const mid = wins.reduce((a, w) => a + w.mid, 0)
  const after = wins.reduce((a, w) => a + w.after, 0)
  // She is 130 px tall and the wave is 660 ms. Both of these bite: the old body
  // scored mid-wave 0-2px against 9-17px of travel, and put 11.9px of it AFTER
  // the wave in a second pop. A living body moves through the middle and then
  // settles once.
  // The authored arc is ~8 px peak-to-peak, so a 4 px floor still catches a
  // frozen body (the old one scored 0.00) without false-failing a halving.
  const bodyAlive = mid >= 4
  const calm = after <= during * 0.5
  const verdict = bodyAlive && calm ? 'DELIBERATE'
    : !bodyAlive ? 'FROZEN (body dead across the wave)'
    : 'WOBBLE (the travel sits outside the wave)'
  if (verdict !== 'DELIBERATE') failed += 1
  console.log(`  ${label.padEnd(12)} during=${during.toFixed(2)}px mid=${mid.toFixed(2)}px after=${after.toFixed(2)}px  -> ${verdict}`)
}
process.exit(failed === 0 ? 0 : 1)
