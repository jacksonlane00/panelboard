'use strict';

/* ---------- small helpers ---------- */

const $ = (selector) => document.querySelector(selector);
const stage = $('#stage');
const world = $('#world');
const side = $('#side');

function fill(node, kids) {
  for (const kid of kids.flat(9)) {
    if (kid != null && kid !== false) node.append(kid);
  }
  return node;
}

// An HTML element. Text from a project is only ever added as text. Styles are set as properties, because the page's
// content policy refuses style attributes.
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'style') node.style.cssText = value;
    else if (key.startsWith('on')) node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  return fill(node, kids);
}

function svg(tag, attributes, ...kids) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes || {})) node.setAttribute(key, value);
  return fill(node, kids);
}

const box = (style, ...kids) => el('div', { style }, ...kids);
const dim = (...kids) => el('div', { class: 'dim' }, ...kids);
const para = (...kids) => el('p', {}, ...kids);
const heading = (text) => el('h3', {}, text);
const row = (...kids) => el('div', { class: 'rowf' }, ...kids);
const button = (text, onclick, kind = '', props = {}) =>
  el('button', { class: `btn ${kind}`, onclick, ...props }, text);
const textButton = (text, onclick) => el('button', { class: 'lk', onclick }, text);

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clamp = (x, low, high) => Math.min(high, Math.max(low, x));
const round3 = (x) => Math.round(x * 1e3) / 1e3;
const round4 = (x) => Math.round(x * 1e4) / 1e4;
const isNumber = (x) => typeof x === 'number' && isFinite(x);
const wait = (time) => new Promise((done) => setTimeout(done, time));
const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Names come from anyone's code, so a lookup must not find JavaScript's own words ('constructor').
const bare = (x) => Object.assign(Object.create(null), x);

// Follow a pointer until it is let go, or the browser takes it away.
function track(move, end) {
  const stopTracking = (ev) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', stopTracking);
    removeEventListener('pointercancel', stopTracking);
    end(ev);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', stopTracking);
  addEventListener('pointercancel', stopTracking);
}

/* ---------- state ---------- */

// What the server says (see `state` in panelboard.py), and the variables in it by id.
let served = null;
let variables = bare();

// What the person has done that is not submitted yet. Saved as it changes.
const draft = { changes: bare(), notes: bare(), layout: bare() };
let undoSteps = [];
let beforeMove = bare(); // variable id -> its proposal before the slider now being moved
let roundNote = '';

// Saving.
const queue = [];
let saving = false;
let stamp = '';

// What is on the canvas.
let items = []; // everything with a card: {id, kind: 'var' | 'el' | 'shot', title, ...}
let nodes = bare(); // item id -> its element
let tiers = [];
let boardHeight = 0;
let view = null; // {x, y, z}
const controls = bare(); // variable id -> its controls on show: the card's, and the side panel's
const loadedFonts = new Set();

// What the person is doing.
let mode = 'move'; // or 'note'
let selected = null; // an item's id
let panel = null; // 'notes', 'submit' or 'history'
let interacting = false; // something is being dragged, so nothing may be redrawn under it
let penColour = null;
let composing = null; // the note being written: {id, note}
let openNote = null; // the note whose label is kept open
let placingPin = false;
const pointers = new Map(); // pointer id -> [x, y], for panning and pinching
let drag = null;
let pinch = null;

/* ---------- values ---------- */

// The text forms read here are the ones panelboard.py writes. Its comment above `colour` lists them.

const PIXELS = { px: 1, pt: 1, dp: 1, sp: 1, '': 1, rem: 16, em: 16 };
const toPixels = (n, unit) => n * (PIXELS[unit || ''] || 1);
const cssUnit = (unit) => (['pt', 'dp', 'sp', '', undefined].includes(unit) ? 'px' : unit);
const toMilliseconds = (n, unit) => (unit === 's' ? n * 1000 : n);

function rgba(text) {
  const hex = /^#([0-9a-f]{6})$/i.exec(text);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1);
  const parts = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(text);
  return parts ? parts.slice(1).map(Number) : null;
}

const rgbaText = ([r, g, b, a]) => `rgba(${r}, ${g}, ${b}, ${round3(a)})`;
const hexText = (rgb) => '#' + rgb.map((n) => n.toString(16).padStart(2, '0')).join('');
const colourText = (c) => (c[3] >= 1 ? hexText(c.slice(0, 3)) : rgbaText(c));

function toHsl(colour) {
  const [r, g, b] = colour.map((n) => n / 255);
  const most = Math.max(r, g, b);
  const least = Math.min(r, g, b);
  const spread = most - least;
  const light = (most + least) / 2;
  if (!spread) return [0, 0, light * 100];
  let sixth = (r - g) / spread + 4;
  if (most === r) sixth = ((g - b) / spread + 6) % 6;
  else if (most === g) sixth = (b - r) / spread + 2;
  return [sixth * 60, (spread / (1 - Math.abs(2 * light - 1))) * 100, light * 100];
}

function fromHsl(hue, sat, light) {
  const s = sat / 100;
  const l = light / 100;
  const channel = (n) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

const LAYER = /^(inset )?(-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px (rgba\(.*\))$/;

function layers(text) {
  return text.split(/,\s*(?![^(]*\))/).map((part) => {
    const m = LAYER.exec(part);
    return m && { inset: !!m[1], x: +m[2], y: +m[3], blur: +m[4], spread: +m[5], colour: rgba(m[6]) };
  });
}

function shadowText(list) {
  const one = (l) => `${l.inset ? 'inset ' : ''}${l.x}px ${l.y}px ${l.blur}px ${l.spread}px ${rgbaText(l.colour)}`;
  return list.map(one).join(', ');
}

// The same rule as `same` in panelboard.py, so the page and the server agree on what is a change.
const near = (a, b) => Math.abs(a - b) < 5e-4;
const sameColour = (a, b) => [0, 1, 2].every((i) => Math.abs(a[i] - b[i]) <= 1) && Math.abs(a[3] - b[3]) < 0.006;
const sameLayer = (a, b) =>
  ['x', 'y', 'blur', 'spread'].every((k) => Math.abs(a[k] - b[k]) < 5e-3) &&
  a.inset === b.inset &&
  sameColour(a.colour, b.colour);
const flat = (x) => String(x).replace(/["']/g, '').replace(/\s+/g, ' ').replace(/\s*,\s*/g, ',').trim();

function sameValue(kind, a, b) {
  if (a == null || b == null) return a == b;
  if (isNumber(a) && isNumber(b)) return near(a, b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => near(x, b[i]));
  if (kind === 'colour' && rgba(a) && rgba(b)) return sameColour(rgba(a), rgba(b));
  if (kind === 'shadow' && isShadow(a) && isShadow(b)) {
    const [x, y] = [layers(a), layers(b)];
    return x.length === y.length && x.every((l, i) => sameLayer(l, y[i]));
  }
  return flat(a) === flat(b);
}

const isShadow = (x) => typeof x === 'string' && layers(x).every((l) => l && l.colour);

// What an expression comes to: + - * / brackets min() max() calc(), in one unit. The same as `calculate` in
// panelboard.py, which has already checked that it can be.
function calculate(text, unit) {
  const tokens = text.match(/(\d+\.?\d*|\.\d+)|[a-z%]+|[-+*/(),]/gi) || [];
  const functions = { min: Math.min, max: Math.max, calc: (x) => x };
  let i = 0;
  const skipUnit = () => {
    if (unit && tokens[i] === unit) i += 1;
  };
  function sum() {
    let total = product();
    while (tokens[i] === '+' || tokens[i] === '-') {
      const sign = tokens[i++] === '+' ? 1 : -1;
      total += sign * product();
    }
    return total;
  }
  function product() {
    let total = single();
    while (tokens[i] === '*' || tokens[i] === '/') {
      const times = tokens[i++] === '*';
      const next = single();
      total = times ? total * next : total / next;
    }
    return total;
  }
  function single() {
    if (tokens[i] === '-') {
      i += 1;
      return -single();
    }
    const call = functions[tokens[i]];
    if (call) i += 1;
    if (tokens[i] === '(') return bracket(call);
    const n = parseFloat(tokens[i++]);
    skipUnit();
    return n;
  }
  function bracket(call) {
    const args = [];
    do {
      i += 1;
      args.push(sum());
    } while (tokens[i] === ',');
    i += 1;
    skipUnit();
    return call ? call(...args) : args[0];
  }
  const total = sum();
  return isFinite(total) ? round4(total) : null;
}

function workOut(v) {
  const text = v.from.map((part) => (part.var ? `(${currentValue(variables[part.var])})` : part)).join(' ');
  return calculate(text, v.unit);
}

/* ---------- what a variable is now ---------- */

const submitted = (id) => served.round && served.round.changes.find((c) => c.id === id);
const isHeld = (v) => !!(v.alias || v.from); // no control of its own

function currentValue(variable) {
  let v = variable;
  for (let hops = 0; v.alias && variables[v.alias] && hops < 20; hops++) v = variables[v.alias];
  if (v.from) return (v.live ? workOut(v) : null) ?? v.value;
  const sent = submitted(v.id);
  if (sent) return sent.now;
  return draft.changes[v.id] === undefined ? v.value : draft.changes[v.id];
}

const isMoved = (v) => !sameValue(v.kind, currentValue(v), v.value);
const isProposed = (v) => !isHeld(v) && isMoved(v);

function follows(v, id, depth = 0) {
  if (!v || depth > 20) return false;
  const sources = [v.alias, ...(v.from || []).map((part) => part.var)].filter(Boolean);
  return sources.some((s) => s === id || follows(variables[s], id, depth + 1));
}

/* ---------- saving: in order, retried until the server answers ---------- */

function setStatus(text, bad) {
  $('#status').textContent = text;
  $('#status').classList.toggle('bad', !!bad);
}

async function api(path, body) {
  const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const response = await fetch(path, body === undefined ? {} : options);
  const answer = await response.json();
  if (!response.ok) throw Object.assign(new Error(answer.error || response.statusText), { told: true });
  return answer;
}

async function flush() {
  if (saving) return;
  saving = true;
  while (queue.length) {
    setStatus('Saving…');
    try {
      stamp = (await api('/api/patch', queue[0])).stamp;
      queue.shift();
      setStatus('Saved');
    } catch (e) {
      setStatus('Not saved: ' + (e.told ? e.message : 'the server is not running'), true);
      await wait(1500);
    }
  }
  saving = false;
}

async function settled() {
  flush();
  while (saving || queue.length) await wait(50);
}

const draftValue = (part, id) => (draft[part][id] === undefined ? null : clone(draft[part][id]));

function apply(steps) {
  const patch = {};
  for (const [part, id, value] of steps) {
    if (value === null) delete draft[part][id];
    else draft[part][id] = value;
    patch[part] = { ...patch[part], [id]: value };
  }
  queue.push(patch);
  flush();
  paintTop();
}

// Every change to the draft goes through here. A list of [part, id, value, what it was] is one undo step.
function save(steps) {
  undoSteps.push(steps.map(([part, id, , was]) => [part, id, was === undefined ? draftValue(part, id) : was]));
  if (undoSteps.length > 200) undoSteps.shift();
  apply(steps);
}

function undo() {
  const steps = undoSteps.pop();
  if (!steps) return;
  apply(steps.reverse());
  refresh();
}

function forgetUndo() {
  undoSteps = [];
}

/* ---------- controls ---------- */

// Each returns {node, set(value)}, and calls on.live while moving and on.done when let go.

function slider(label, [min, max, step], value, on, say) {
  const out = el('output', {});
  const input = el('input', { type: 'range', min, max, step, 'aria-label': label });
  const show = (x) => {
    out.textContent = say ? say(x) : String(round3(x));
  };
  const set = (x) => {
    input.value = x;
    show(x);
  };
  set(value);
  input.oninput = () => {
    show(+input.value);
    on.live(+input.value);
  };
  input.onchange = () => on.done(+input.value);
  return { node: el('label', {}, el('span', { class: 'tag' }, label), input, out), set };
}

// How many of the kind's own units (points, milliseconds, 0 to 1) are in one of the variable's.
function unitScale(v) {
  if (v.unit === 'rem' || v.unit === 'em') return 16;
  if (v.unit === '%' && v.kind === 'opacity') return 0.01;
  return v.unit === 's' ? 1000 : 1;
}

function numberControl(v, value, on) {
  const [low, high, usual] = KINDS[v.kind].range.map((n) => n / unitScale(v));
  const min = v.min ?? Math.min(low, v.value);
  const max = v.max ?? (v.value > high ? v.value * 2 : high);
  const step = v.step ?? usual;
  const input = el('input', { type: 'range', min, max, step, 'aria-label': v.name });
  // A slider only stops on its own steps. Back at the app's place, it gives the app's exact number.
  const snap = (x) => (Math.abs(x - v.value) < step / 2 ? v.value : round4(x));
  const set = (x) => {
    input.value = x;
  };
  set(value);
  input.oninput = () => on.live(snap(+input.value));
  input.onchange = () => on.done(snap(+input.value));
  return { node: el('label', { class: 'wide' }, input), set };
}

function colourControl(v, value, on) {
  let colour = rgba(value);
  let hsl = toHsl(colour);
  let given = value;
  const give = (when) => {
    given = colourText([...fromHsl(...hsl), colour[3]]);
    on[when](given);
  };
  // A slider over one number of a list.
  const part = (label, list, i, range, say) => {
    const change = (when) => (x) => {
      list()[i] = x;
      give(when);
    };
    return slider(label, range, list()[i], { live: change('live'), done: change('done') }, say);
  };
  const whole = (x) => String(Math.round(x));
  const sliders = [
    part('Hue', () => hsl, 0, [0, 360, 1], whole),
    part('Sat', () => hsl, 1, [0, 100, 1], whole),
    part('Light', () => hsl, 2, [0, 100, 1], whole),
    part('Alpha', () => colour, 3, [0, 1, 0.01]),
  ];
  const set = (x) => {
    if (x === given) return;
    given = x;
    colour = rgba(x);
    hsl = toHsl(colour);
    [...hsl, colour[3]].forEach((n, i) => sliders[i].set(n));
  };
  return { node: sliders.map((s) => s.node), set };
}

function shadowControl(v, value, on) {
  let list = layers(value);
  let at = 0;
  const host = el('div', { class: 'stack tight' });

  const part = (label, read, change, range) => {
    const give = (when) => (x) => {
      change(list[at], x);
      on[when](shadowText(list));
    };
    return slider(label, range, read(list[at]), { live: give('live'), done: give('done') }).node;
  };
  const layerButton = (_, i) =>
    button(
      `Layer ${i + 1}`,
      () => {
        at = i;
        draw();
      },
      i === at ? 'small on' : 'small',
    );
  function draw() {
    const l = list[at];
    const spread = [Math.min(-24, l.spread), Math.max(24, l.spread), 1];
    host.replaceChildren();
    fill(host, [
      list.length > 1 ? row(list.map(layerButton)) : null,
      part('Down', (x) => x.y, (x, n) => Object.assign(x, { y: n }), [Math.min(-24, l.y), Math.max(48, l.y), 1]),
      part('Blur', (x) => x.blur, (x, n) => Object.assign(x, { blur: n }), [0, Math.max(80, l.blur), 1]),
      part('Spread', (x) => x.spread, (x, n) => Object.assign(x, { spread: n }), spread),
      part('Alpha', (x) => x.colour[3], (x, n) => Object.assign(x.colour, { 3: n }), [0, 1, 0.01]),
    ]);
  }
  draw();
  const set = (x) => {
    if (x === shadowText(list)) return;
    list = layers(x);
    at = Math.min(at, list.length - 1);
    draw();
  };
  return { node: host, set };
}

const COMMON_FONTS = [
  'system-ui, sans-serif',
  'ui-serif, Georgia, serif',
  'ui-monospace, Menlo, monospace',
  'Georgia, serif',
  'Helvetica, Arial, sans-serif',
];

function fontControl(v, value, on) {
  const list = 'fonts-' + Math.random().toString(36).slice(2);
  const input = el('input', { type: 'text', list, 'aria-label': v.name, spellcheck: 'false' });
  input.value = value;
  input.oninput = () => {
    if (input.value.trim()) on.live(input.value.trim());
  };
  input.onchange = () => {
    if (!input.value.trim()) input.value = v.value;
    on.done(input.value.trim());
  };
  const own = served.data.variables.filter((x) => x.kind === 'font-family' && !x.plain).map((x) => x.value);
  const choices = [...new Set([...own, ...COMMON_FONTS])].map((font) => el('option', { value: font }));
  const set = (x) => {
    if (document.activeElement !== input) input.value = x;
  };
  return { node: [el('label', { class: 'wide' }, input), el('datalist', { id: list }, choices)], set };
}

// The easing curve is its own control: drag either handle.
const CURVE = { width: 220, height: 120, side: 24, below: 30, tall: 64 };

function easingCurve(value, appValue, on) {
  const { width, height, side: margin, below, tall } = CURVE;
  const toX = (t) => margin + t * (width - 2 * margin);
  const toY = (y) => height - below - y * tall;
  const pathOf = ([a, b, c, d]) =>
    `M${toX(0)} ${toY(0)}C${toX(a)} ${toY(b)} ${toX(c)} ${toY(d)} ${toX(1)} ${toY(1)}`;
  const line = (d, stroke, more) => svg('path', { d, stroke, fill: 'none', ...more });

  const path = line(pathOf(value), 'var(--fg)', { 'stroke-width': 2 });
  const guides = line(`M${toX(0)} ${toY(0)}H${toX(1)}M${toX(0)} ${toY(1)}H${toX(1)}`, 'var(--line)');
  const base = equal(value, appValue) ? null : line(pathOf(appValue), 'var(--mute)', { 'stroke-dasharray': '3 3' });
  const graph = svg('svg', { class: 'graph', viewBox: `0 0 ${width} ${height}` }, guides, base, path);
  const handles = [0, 1].flatMap((which) => curveHandle(which, { graph, path, value, on, toX, toY, pathOf }));
  if (on) graph.append(...handles);
  return graph;
}

const ARROWS = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02] };

function curveHandle(which, { graph, path, value, on, toX, toY, pathOf }) {
  const [x, y] = [which * 2, which * 2 + 1];
  const arm = svg('path', { stroke: 'var(--hot)', fill: 'none' });
  const dot = svg('circle', { class: 'h', r: 6, fill: 'var(--hot)', tabindex: 0, role: 'slider' });
  dot.setAttribute('aria-label', `Handle ${which + 1}`);
  let current = value.slice();

  function place() {
    dot.setAttribute('cx', toX(current[x]));
    dot.setAttribute('cy', toY(current[y]));
    arm.setAttribute('d', `M${toX(which)} ${toY(which)}L${toX(current[x])} ${toY(current[y])}`);
    path.setAttribute('d', pathOf(current));
  }
  function moveTo(newX, newY) {
    current[x] = round3(clamp(newX, 0, 1));
    current[y] = round3(clamp(newY, -0.5, 1.5));
    place();
    on.live(current.slice(), true);
  }
  const toStep = (n) => Math.round(n * 50) / 50;

  dot.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    interacting = true;
    current = value.slice();
    const move = (e) => {
      const frame = graph.getBoundingClientRect();
      const scale = CURVE.width / frame.width;
      const px = (e.clientX - frame.left) * scale;
      const py = (e.clientY - frame.top) * scale;
      moveTo(
        toStep((px - CURVE.side) / (CURVE.width - 2 * CURVE.side)),
        toStep((CURVE.height - CURVE.below - py) / CURVE.tall),
      );
    };
    track(move, () => {
      interacting = false;
      on.done(current.slice());
    });
  });
  dot.addEventListener('keydown', (ev) => {
    const by = ARROWS[ev.key];
    if (!by) return;
    ev.preventDefault();
    moveTo(current[x] + by[0], current[y] + by[1]);
    on.done(current.slice());
  });
  place();
  return [arm, dot];
}

/* ---------- kinds: how each is drawn, adjusted and said ---------- */

// The same list as KINDS in panelboard.py (tests/ checks it). A kind that is not here is a plain labelled value.

function drawFont(v, value) {
  const sample = box(
    'text-align: center; line-height: 1.2',
    box('font-size: 34px', 'Ag'),
    box('font-size: 13px', 'The quick brown fox 0123'),
  );
  sample.style.fontFamily = fontStack(v, value);
  return sample;
}

const fontStack = (v, value) => (value === v.value && v.preview ? v.preview : value);

function drawSpacing(v, value) {
  const end = () => el('div', { class: 'gap-end' });
  const gap = el('div', { class: 'gap' });
  gap.style.width = `${clamp(toPixels(value, v.unit), 0, 150)}px`;
  return box('display: flex; align-items: center', end(), gap, end());
}

function drawSize(v, value) {
  const most = 190;
  const pixels = toPixels(value, v.unit);
  const measure = el('div', { class: 'measure' });
  measure.style.width = `${clamp(pixels, 1, most)}px`;
  const note = pixels > most ? dim(`Drawn at ${Math.round((most / pixels) * 100)}%`) : null;
  return box('display: grid; gap: 6px; justify-items: center', measure, note);
}

function drawCorner(v, value) {
  const r = Math.min(toPixels(value, v.unit), 76);
  const line = { fill: 'none', stroke: 'currentColor', 'stroke-width': 2 };
  return svg(
    'svg',
    { viewBox: '0 0 150 76', width: 150, height: 76 },
    svg('path', { ...line, d: `M10 76V${8 + r}A${r} ${r} 0 0 1 ${10 + r} 8H150` }),
    svg('circle', { cx: 10 + r, cy: 8 + r, r: 2, fill: 'var(--hot)' }),
  );
}

function drawColour(v, value) {
  const swatch = el('div', { class: 'swatch' });
  swatch.style.setProperty('--swatch', value);
  return swatch;
}

const fraction = (v, value) => (v.unit === '%' ? value / 100 : value);

function drawOpacity(v, value) {
  const block = el('div', { class: 'see-through' }, el('div', {}));
  block.firstChild.style.opacity = fraction(v, value);
  return block;
}

const bezier = (value) => `cubic-bezier(${value.join(',')})`;
const isCurve = (x) => Array.isArray(x) && x.length === 4 && x.every(isNumber);

const KINDS = bare({
  colour: {
    title: 'Colour',
    long: true,
    ok: (x) => !!rgba(x),
    css: (v, x) => x,
    draw: drawColour,
    control: colourControl,
  },
  'font-family': {
    title: 'Font family',
    long: true,
    ok: (x) => typeof x === 'string',
    css: fontStack,
    draw: drawFont,
    control: fontControl,
  },
  'type-size': {
    title: 'Type size',
    range: [8, 72, 1],
    draw: (v, x) => box(`font-size: ${toPixels(x, v.unit)}px; line-height: 1; white-space: nowrap`, 'Ag'),
  },
  'font-weight': {
    title: 'Font weight',
    range: [100, 900, 50],
    css: (v, x) => String(x),
    draw: (v, x) => box(`font-size: 34px; font-weight: ${x}`, 'Weight'),
  },
  spacing: {
    title: 'Spacing',
    range: [0, 64, 1],
    draw: drawSpacing,
  },
  size: {
    title: 'Size',
    range: [0, 400, 4],
    draw: drawSize,
  },
  corner: {
    title: 'Corner',
    range: [0, 40, 1],
    draw: drawCorner,
  },
  'stroke-width': {
    title: 'Stroke width',
    range: [0, 8, 0.25],
    draw: (v, x) => box(`width: 150px; height: ${toPixels(x, v.unit)}px; background: currentColor`),
  },
  opacity: {
    title: 'Opacity',
    range: [0, 1, 0.01],
    css: (v, x) => String(fraction(v, x)),
    draw: drawOpacity,
  },
  shadow: {
    title: 'Shadow',
    long: true,
    ok: isShadow,
    css: (v, x) => x,
    draw: (v, x) => el('div', { class: 'raised', style: `box-shadow: ${x}` }),
    control: shadowControl,
  },
  duration: {
    title: 'Duration',
    range: [0, 1000, 10],
    css: (v, x) => x + (v.unit || 'ms'),
    draw: () => box(''),
    play: (v, x) => [toMilliseconds(x, v.unit), 'linear'],
  },
  easing: {
    title: 'Easing curve',
    long: true,
    tall: true,
    ok: isCurve,
    text: (v, x) => x.map(round3).join(', '),
    css: (v, x) => bezier(x),
    draw: (v, x, on) => easingCurve(x, v.value, on),
    control: () => ({ node: [], set() {} }),
    play: (v, x) => [700, bezier(x)],
  },
});

const KIND_ORDER = Object.keys(KINDS);
const withUnit = (v, x) => String(x) + (v.unit || '');

for (const kind of Object.values(KINDS)) {
  kind.ok = kind.ok || isNumber;
  kind.text = kind.text || (kind.long ? (v, x) => String(x) : (v, x) => withUnit(v, round4(x)));
  kind.css = kind.css || ((v, x) => x + cssUnit(v.unit));
  kind.control = kind.control || numberControl;
}

// The kind a variable can be drawn and adjusted as, or null if it is shown as written.
function kindOf(v) {
  const kind = KINDS[v.kind];
  return kind && !v.plain && kind.ok(v.value) ? kind : null;
}

/* ---------- words ---------- */

const labels = (part) => (served.data.labels && served.data.labels[part]) || {};
const appName = () => (served.data.labels && served.data.labels.app) || 'The app';
const appNameInside = () => appName().replace(/^The /, 'the '); // inside a sentence
const kindTitle = (kind) => labels('kinds')[kind] || (KINDS[kind] ? KINDS[kind].title : capital(kind));
const tierWords = (id) => (served.data.board && served.data.board.tiers && served.data.board.tiers[id]) || {};
const tierTitle = (id) => tierWords(id).title || labels('tiers')[id] || capital(id);

function valueText(v, value) {
  if (value == null) return 'nothing';
  const kind = kindOf(v);
  return kind ? kind.text(v, value) : withUnit(v, value);
}

// A value from a ledger line, which may name a variable or a kind that is gone.
function ledgerText(change, value, unit = change.unit) {
  if (value == null) return 'nothing';
  return Array.isArray(value) ? value.join(', ') : String(value) + (unit || '');
}

const nameOf = (id) => (variables[id] ? variables[id].label || variables[id].name : id);
const variableLink = (id) => textButton(nameOf(id), () => jump('v:' + id));

// The line under a card: where its value comes from.
function origin(v, brief) {
  // On a card, a name from the code would be the only code on it: say that it follows, and link it in the side panel.
  if (v.alias && brief && !variables[v.alias].label) return 'Follows another value';
  if (v.alias) return el('span', {}, 'Follows ', variableLink(v.alias));
  const has = `${appName()} has ${valueText(v, v.value)}`;
  if (v.from && brief) return isMoved(v) ? `Proposed. ${has}` : 'Worked out from others';
  if (!kindOf(v) && brief) return 'Shown as written';
  if (v.from) {
    const parts = v.from.flatMap((part) => [part.var ? variableLink(part.var) : part, ' ']);
    const cannot = v.live || !kindOf(v) ? '' : '(the board cannot follow this one)';
    return el('span', {}, isMoved(v) ? `Proposed. ${has}. ` : '', 'Worked out: ', parts, cannot);
  }
  if (!kindOf(v)) {
    const why = v.kind in KINDS ? 'cannot adjust this value' : 'has no control for this kind';
    return `Shown as written. The board ${why}.`;
  }
  if (submitted(v.id)) return `Submitted in round ${served.round.round}. ${has}`;
  return isProposed(v) ? `Proposed. ${has}` : `In ${appNameInside()}`;
}

/* ---------- moving a variable ---------- */

function handlers(v) {
  const was = () => (v.id in beforeMove ? beforeMove[v.id] : draftValue('changes', v.id));
  return {
    live(value, keepCurve) {
      beforeMove[v.id] = was();
      draft.changes[v.id] = value;
      paintVariable(v, keepCurve);
    },
    done(value) {
      const old = was();
      const now = sameValue(v.kind, value, v.value) ? null : value;
      delete beforeMove[v.id];
      if (!equal(now, old)) save([['changes', v.id, now, old]]);
      else if (now === null) delete draft.changes[v.id];
      paintVariable(v);
      if (panel || selected) paintSide();
    },
  };
}

function controlsFor(v) {
  const kind = kindOf(v);
  const host = el('div', { class: 'ctl' });
  if (!kind || isHeld(v) || submitted(v.id)) return host;
  const control = kind.control(v, currentValue(v), handlers(v));
  control.host = host;
  controls[v.id] = [...(controls[v.id] || []), control];
  return fill(host, [control.node]);
}

function setControls(v) {
  controls[v.id] = (controls[v.id] || []).filter((c) => c.host.isConnected);
  controls[v.id].forEach((c) => c.set(currentValue(v)));
}

// Redraw everything that shows a variable: its card, whatever follows it, and the elements made of it.
function paintVariable(v, keepCurve) {
  const touches = (id) => id === v.id || follows(variables[id], v.id);
  for (const item of items) {
    if (item.kind === 'var' && touches(item.v.id)) paintCard(item, keepCurve && item.v === v);
    if (item.kind === 'el' && item.uses.some(touches)) paintElement(item);
  }
  setControls(v);
}

/* ---------- variable cards ---------- */

function drawPlain(v) {
  const text = typeof v.value === 'string' || isNumber(v.value) ? String(v.value) : JSON.stringify(v.value);
  // A colour only the browser can read (color-mix, a colour word) is still worth showing.
  if (v.kind === 'colour' && CSS.supports('color', text) && !text.includes('var(')) return drawColour(v, text);
  return el('div', { class: 'as-written' }, withUnit(v, text));
}

function paintCard(item, keepCurve) {
  const node = nodes[item.id];
  const { v } = item;
  const kind = kindOf(v);
  const current = currentValue(v);
  const value = kind && !kind.ok(current) ? v.value : current;
  const sent = submitted(v.id);
  if (!keepCurve) {
    const on = isHeld(v) || sent ? null : handlers(v);
    const spec = node.querySelector('.spec');
    spec.replaceChildren(kind ? kind.draw(v, value, on) : drawPlain(v));
    if (kind && kind.play) spec.append(el('div', { class: 'run' }, el('i')));
  }
  node.querySelector('.val').textContent = kind || v.kind === 'colour' ? valueText(v, value) : '';
  node.querySelector('.say').replaceChildren(origin(v, true));
  node.classList.toggle('tagged', !!sent || isProposed(v) || (!!v.from && isMoved(v)));
  node.dataset.tag = sent ? 'Submitted' : 'Proposed';
}

function fillCard(item) {
  const node = nodes[item.id];
  const { v } = item;
  const kind = kindOf(v);
  const short = kind && !kind.long;
  fill(node, [
    el('div', { class: kind && kind.tall ? 'spec tall' : 'spec' }),
    el(
      'div',
      { class: short ? 'fh' : '' },
      el('div', { class: 'name' }, item.title),
      el('div', { class: short ? 'val' : 'val long' }),
    ),
    v.what ? el('div', { class: 'dim what' }, v.what) : null,
    // A control with several parts (a colour's, a shadow's) is in the side panel, so a card stays one glance.
    kind && kind.long ? null : controlsFor(v),
    el('div', { class: 'say dim num' }),
  ]);
  paintCard(item);
  if (kind && kind.play) node.onpointerenter = () => playMotion(node, kind.play(v, currentValue(v)));
}

// A card that says something and moves nothing: a rule the variables follow.
function fillSay(item) {
  nodes[item.id].classList.add('says');
  fill(nodes[item.id], [el('div', { class: 'name' }, item.title), el('div', { class: 'dim what' }, item.t.what)]);
}

// The project's mark, on the ground it is meant for.
function fillMark(item) {
  const img = el('img', { src: `/images/${item.index}?${stamp}`, alt: item.title, draggable: 'false' });
  const ground = el('div', { class: 'spec mark', style: item.on ? `background: ${item.on}` : '' }, img);
  const words = [item.title ? el('div', { class: 'name' }, item.title) : null];
  if (item.t.what) words.push(el('div', { class: 'dim what' }, item.t.what));
  fill(nodes[item.id], [ground, ...words]);
}

function playMotion(node, [duration, easing]) {
  const dot = node.querySelector('.run i');
  if (!dot || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  dot.getAnimations().forEach((a) => a.cancel());
  const timing = { duration: Math.max(1, duration), easing, fill: 'forwards' };
  dot.animate([{ left: '0' }, { left: 'calc(100% - 6px)' }], timing);
}

/* ---------- elements: a box, its style, its words, and what is inside it ---------- */

function cssOf(part) {
  if (!part || typeof part !== 'object') return String(part);
  const v = variables[part.var];
  const kind = kindOf(v);
  return kind ? kind.css(v, currentValue(v)) : withUnit(v, v.value);
}

function drawElement(e) {
  const node = el('div', {}, e.text == null ? null : String(e.text));
  for (const [property, value] of Object.entries(e.style || {})) {
    node.style.setProperty(property, [value].flat().map(cssOf).join(' '));
  }
  return fill(node, (e.children || []).map(drawElement));
}

// Every [property, variable id] an element and its children use.
function usesOf(e) {
  const own = Object.entries(e.style || {}).flatMap(([property, value]) =>
    [value].flat().filter((part) => part && part.var).map((part) => [property, part.var]),
  );
  return [...own, ...(e.children || []).flatMap(usesOf)];
}

function paintElement(item) {
  const spec = nodes[item.id].querySelector('.spec');
  const node = drawElement(item.e);
  spec.replaceChildren(node);
  // A part wider than its card is drawn smaller, and says so, instead of being cut off.
  const room = spec.clientWidth - 48;
  const width = Math.max(node.offsetWidth, node.scrollWidth);
  if (room > 0 && width > room + 1) {
    node.style.setProperty('zoom', room / width);
    spec.append(dim(`Drawn at ${Math.round((room / width) * 100)}%`));
  }
}

function fillElement(item) {
  fill(nodes[item.id], [
    el('div', { class: 'spec live' }),
    el('div', { class: 'name' }, item.title),
    item.e.what ? el('div', { class: 'dim what' }, item.e.what) : null,
  ]);
  paintElement(item);
}

/* ---------- screenshots ---------- */

function shotCorner(s) {
  if (!s.corner || !s.corner.var) return +s.corner || 0;
  const v = variables[s.corner.var];
  return isNumber(v.value) ? toPixels(v.value, v.unit) : 0;
}

// At its own size, or smaller if it is too wide or too tall for the frame.
function fitShot(img, frame, s) {
  const width = img.naturalWidth / (s.scale || 1);
  const height = img.naturalHeight / (s.scale || 1);
  const [across, down] = s.bare ? [1, 1] : [0.86, 0.84];
  const scale = Math.min(1, (frame.clientWidth * across) / width, (frame.clientHeight * down) / height);
  img.style.width = `${width * scale}px`;
  img.style.height = `${height * scale}px`;
  img.style.borderRadius = `${shotCorner(s) * scale}px`;
}

function fillShot(item) {
  const { s } = item;
  // A piece sits on a plain tile, so a row of them reads as one set. Only a whole screen gets the desktop.
  const piece = s.tier === 'assemblies';
  const frame = el('div', { class: 'shot' + (s.bare ? ' bare' : '') + (piece ? ' piece' : '') });
  if (!s.bare && !piece && served.backdrop !== 'gradient') frame.style.backgroundImage = 'url(/backdrop)';
  if (s.missing) {
    frame.append(para(`No picture at ${s.file} yet`, s.what ? [el('br'), s.what] : null));
  } else {
    const img = el('img', { src: `/shots/${item.index}?${stamp}`, alt: s.name || '', draggable: 'false' });
    img.onload = () => fitShot(img, frame, s);
    frame.append(img);
  }
  const taken = el('span', { class: 'dim num' }, s.taken ? 'Taken ' + s.taken : '');
  fill(nodes[item.id], [frame, el('div', { class: 'shotcap' }, el('span', { class: 'name' }, item.title), taken)]);
}

/* ---------- laying the four tiers out ---------- */

const RAIL = 300; // the titles on the left
const GUTTER = 64;
const BAND = 3700;
const SECTION_HEAD = 76;
const CARD = { width: 236, height: 150, gap: 16 };
const ELEMENT = { width: 360, height: 220, gap: 16, columns: 6 };
const SHOT = {
  assemblies: { width: 560, height: 400, gap: 48, columns: 5, title: 'Pieces' },
  final: { width: 1080, height: 680, gap: 56, columns: 3, title: 'Screens' },
};
const ABOUT = {
  origin: 'What is given: the mark and the colours. Every choice after them answers to these.',
  variables:
    'The numbers, colours and fonts everything else is made from. Move one here and the elements below move with it.',
  elements: 'The parts, drawn from the variables. They follow the sliders.',
  assemblies:
    'One piece at a time: a toolbar, a panel, a card, photographed from the real thing and shown on its own.',
  final: 'The whole thing: complete windows and screens with content in them, on a desktop, as a person meets them.',
};
const EMPTY = {
  variables: 'The reader found no variables.',
  elements: 'None described yet. Elements are optional.',
  assemblies: 'No screenshots yet.',
  final: 'No screenshots yet.',
};

const unique = (list) => [...new Set(list)];
const LEAD = 72; // room above the first tier for the line that says what the board leaves out

// A titled grid of items, all one size.
function section(title, list, size, about) {
  list.forEach((item, i) => {
    item.w = size.width;
    item.h = size.height;
    item.column = i % size.columns;
    item.row = Math.floor(i / size.columns);
  });
  return { title, about, list, gap: size.gap };
}

const variableItem = (v) => ({ id: 'v:' + v.id, kind: 'var', v, title: v.label || v.name });

// Without a written board: one section a kind, all on the same grid, one under another.
const VARIABLE_COLUMNS = 8;

function kindSections(list) {
  const rank = (kind) => KIND_ORDER.indexOf(kind) + 1 || 99;
  const kinds = unique(list.map((v) => v.kind)).sort((a, b) => rank(a) - rank(b));
  return kinds.map((kind) => {
    const ofKind = list.filter((v) => v.kind === kind);
    const groups = unique(ofKind.map((v) => v.group || ''));
    const cards = groups.flatMap((g) => ofKind.filter((v) => (v.group || '') === g));
    const size = { ...CARD, columns: VARIABLE_COLUMNS };
    const made = section(kindTitle(kind), cards.map(variableItem), size, plural(cards.length, 'variable'));
    return { ...made, stack: true };
  });
}

/* The written board: sections a person named, each with the rule it follows and a few cards.
   They sit side by side, two rows deep, the way a page of a style guide does. */

const written = () => served.data.board || null;

function writtenCard(card, key) {
  if (card.var) return variableItem(variables[card.var]);
  const t = { what: card.what || '' };
  if (card.note) return { id: 't:' + key, kind: 'say', t, title: card.note };
  return { id: 'i:' + key, kind: 'mark', t, title: card.label || '', index: card.image, on: card.on };
}

function writtenSections(tier) {
  if (!written()) return [];
  const mine = written().sections.filter((sec) => (sec.tier || 'variables') === tier);
  return mine.map((sec) => {
    const list = sec.cards.map((card, i) => writtenCard(card, `${sec.title} ${i + 1}`));
    const columns = list.length <= 3 ? Math.max(list.length, 1) : clamp(Math.ceil(list.length / 2), 2, 6);
    return section(sec.title, list, { ...CARD, columns }, sec.rule || '');
  });
}

/* A variable the reader marks `local` is used in one place. Those are kept folded away under the
   ones the design is built from, and unfold when asked for or when one of them has a proposal or a note. */

const localKey = () => 'panelboard-local ' + served.key;

function localsWanted() {
  try {
    return localStorage.getItem(localKey()) === 'shown';
  } catch {
    return false;
  }
}

function localsTouched(local) {
  const ids = new Set(local.map((v) => v.id));
  const noted = [...Object.values(draft.notes), ...roundNotes()].some((n) => ids.has(String(n.item).slice(2)));
  return noted || local.some((v) => draft.changes[v.id] !== undefined || submitted(v.id));
}

const localsShown = () => {
  const local = served.data.variables.filter(isFolded);
  return localsWanted() || localsTouched(local);
};

function showLocals(shown) {
  try {
    localStorage.setItem(localKey(), shown ? 'shown' : 'folded');
  } catch {
    /* A private window: it is not remembered. */
  }
  build();
  refresh();
}

const isFolded = (v) => (written() ? !v.placed : !!v.local);
const foldedCount = () => served.data.variables.filter(isFolded).length;

// Said once, above everything: the board is the main variables, not every one.
function buildLead() {
  const folded = foldedCount();
  if (!folded) return;
  const shown = served.data.variables.length - folded;
  const show = textButton('Show them', () => showLocals(true));
  const words = [
    el('b', {}, 'The main design variables, not all of them. '),
    `This board shows the ${shown} the design is built from. ${appName()} names ${folded} more in its code `,
    '(one part\'s own width, one animation\'s own timing). They are folded away under ',
    `${tierTitle('variables')} and can be changed like any other. `,
  ];
  world.prepend(el('div', { class: 'lead', style: `width: ${BAND}px` }, el('p', {}, words, localsShown() ? null : show)));
}

function variableSections() {
  const all = served.data.variables;
  const local = all.filter(isFolded);
  const sections = written() ? writtenSections('variables') : kindSections(all.filter((v) => !v.local));
  if (!local.length) return sections;
  const open = localsShown();
  const title = written() ? `${local.length} more in the code` : plural(local.length, 'one-off');
  const about = written()
    ? 'Named in the code and not on the written board. They can be proposed like any other.'
    : 'Values the code names but uses in one place.';
  sections.push({ title, about, list: [], gap: CARD.gap, fold: open ? 'Hide' : 'Show', stack: true });
  return open ? sections.concat(kindSections(local)) : sections;
}

function elementSections() {
  const asItem = (e) => ({
    id: 'e:' + e.id,
    kind: 'el',
    e,
    title: e.name || e.id,
    uses: unique(usesOf(e).map(([, id]) => id)),
  });
  const list = served.data.elements.map(asItem);
  return list.length ? [section('Drawn live', list, ELEMENT)] : [];
}

function shotSections(tier) {
  const asItem = (s, index) => ({ id: 's:' + s.id, kind: 'shot', s, index, title: s.name || s.id });
  const list = served.data.shots.map(asItem).filter((item) => item.s.tier === tier);
  return list.length ? [section(SHOT[tier].title, list, SHOT[tier])] : [];
}

function makeTiers() {
  const origin = writtenSections('origin');
  const sections = {
    ...(origin.length ? { origin } : {}),
    variables: variableSections(),
    elements: elementSections(),
    assemblies: shotSections('assemblies'),
    final: shotSections('final'),
  };
  tiers = Object.keys(sections).map((id) => ({ id, title: tierTitle(id), sections: sections[id] }));
  items = tiers.flatMap((t) => t.sections.flatMap((s) => s.list));
}

// Where each item sits inside its section, now that its height is known. Gives the section's size.
function packSection(s) {
  if (!s.list.length) return { width: 360, height: SECTION_HEAD };
  let top = SECTION_HEAD;
  let width = 360;
  for (const r of unique(s.list.map((item) => item.row))) {
    const across = s.list.filter((item) => item.row === r);
    const height = Math.max(...across.map((item) => Math.max(item.h, nodes[item.id].offsetHeight)));
    for (const item of across) {
      item.left = item.column * (item.w + s.gap);
      item.top = top;
      width = Math.max(width, item.left + item.w);
      if (item.kind !== 'shot') nodes[item.id].style.minHeight = `${height}px`;
    }
    top += height + s.gap;
  }
  return { width, height: top - s.gap + (s.gap > 16 ? 32 : 0) };
}

// Sections from left to right, on a new line when the band is full; tiers from top to bottom.
function pack() {
  let y = foldedCount() ? LEAD : 0;
  for (const t of tiers) {
    t.y = y;
    let alone = false; // the section before took a line to itself
    let x = 0;
    let top = y + 24;
    let tallest = 0;
    for (const s of t.sections) {
      const size = packSection(s);
      if (x && (s.stack || alone || x + size.width > BAND - RAIL - GUTTER)) {
        x = 0;
        top += tallest + 64;
        tallest = 0;
      }
      Object.assign(s, { x: RAIL + GUTTER + x, y: top, w: size.width });
      for (const item of s.list) {
        item.x = s.x + item.left;
        item.y = s.y + item.top;
      }
      x += size.width + GUTTER;
      alone = !!s.stack;
      tallest = Math.max(tallest, size.height);
    }
    y = top + Math.max(tallest, 190) + 72;
  }
  boardHeight = y - 72;
}

function buildItem(item) {
  const isShot = item.kind === 'shot';
  const node = el('div', { class: isShot ? 'item' : 'item card' });
  node.dataset.id = item.id;
  node.style.width = `${item.w}px`;
  node.style[isShot ? 'height' : 'minHeight'] = `${item.h}px`;
  nodes[item.id] = node;
  world.append(node);
  try {
    ({ var: fillCard, el: fillElement, shot: fillShot, say: fillSay, mark: fillMark })[item.kind](item);
  } catch (e) {
    console.warn('Panelboard could not draw ' + item.id, e);
    node.replaceChildren(
      el('div', { class: 'name' }, item.title),
      dim('This could not be drawn: ' + e.message),
      el('div', { class: 'val long' }),
      el('div', { class: 'spec', hidden: true }),
      el('div', { class: 'say dim' }),
    );
  }
}

function buildTitles(t, i) {
  const about = tierWords(t.id).about || (t.sections.length ? ABOUT[t.id] : EMPTY[t.id]);
  const words = el('div', {}, el('b', {}, `${i + 1} of ${tiers.length}`), el('span', {}, t.title), el('small', {}, about));
  world.prepend(el('div', { class: 'tier', style: `top: ${t.y}px; width: ${BAND}px` }, words));
  for (const s of t.sections) {
    const style = `left: ${s.x}px; top: ${s.y}px; width: ${s.w}px`;
    const fold = s.fold ? el('button', { class: 'fold', type: 'button' }, s.fold) : null;
    if (fold) fold.onclick = () => showLocals(s.fold === 'Show');
    world.append(el('div', { class: 'sec', style }, s.title, fold, s.about ? el('small', {}, s.about) : null));
  }
}

function build() {
  for (const id in controls) delete controls[id];
  world.replaceChildren();
  nodes = bare();
  makeTiers();
  items.forEach(buildItem);
  pack();
  tiers.forEach(buildTitles);
  buildLead();
}

function placeItem(item) {
  const moved = draft.layout[item.id];
  const { style } = nodes[item.id];
  style.left = `${moved ? +moved.x : item.x}px`;
  style.top = `${moved ? +moved.y : item.y}px`;
}

function refresh() {
  if (interacting) return;
  for (const item of items) {
    placeItem(item);
    nodes[item.id].classList.toggle('sel', selected === item.id);
    if (item.kind === 'var') {
      paintCard(item);
      setControls(item.v);
    }
    if (item.kind === 'el') paintElement(item);
  }
  drawNotes();
  paintTop();
  const typing = side.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA';
  if (!typing) paintSide();
}

/* ---------- selecting ---------- */

const itemOf = (id) => items.find((item) => item.id === id);

function select(id, newPanel = null) {
  selected = id;
  panel = newPanel;
  for (const key in nodes) nodes[key].classList.toggle('sel', key === id);
  paintSide();
}

const openPanel = (name) => select(null, name);

function jump(id) {
  if (!nodes[id] && served.data.variables.some((v) => 'v:' + v.id === id)) showLocals(true);
  if (!nodes[id]) return;
  goTo(id);
  select(id);
}

/* ---------- the top bar ---------- */

const byTime = ([, a], [, b]) => ((a.at || '') < (b.at || '') ? -1 : 1);
const draftNotes = () => Object.entries(draft.notes).sort(byTime);
const openNotes = () => draftNotes().filter(([, note]) => !note.done);
const roundNotes = () => (served.round ? served.round.notes : []);
const proposals = () =>
  served.data.variables.filter((v) => !submitted(v.id) && draft.changes[v.id] !== undefined && isProposed(v));

function paintTop() {
  const count = proposals().length + openNotes().length;
  let words = count ? `Submit ${count}` : 'Submit';
  if (served.round) words = `Round ${served.round.round} is waiting`;
  $('#showSubmit').textContent = words;
  $('#showSubmit').classList.toggle('go', !!count && !served.round);
  $('#undo').disabled = !undoSteps.length;
}

/* ---------- side panel ---------- */

function paintSide() {
  const scrolled = side.scrollTop;
  const item = itemOf(selected);
  side.replaceChildren();
  side.hidden = !panel && !item;
  if (side.hidden) return;
  if (panel) ({ notes: notesPanel, submit: submitPanel, history: historyPanel })[panel]();
  else itemPanel(item);
  side.scrollTop = scrolled;
}

function sideHead(title, source) {
  const close = el('button', { class: 'btn x', 'aria-label': 'Close', onclick: () => select(null) }, '✕');
  side.append(
    close,
    el('div', { class: 'stack tight' }, el('h2', {}, title), source ? el('div', { class: 'src' }, source) : null),
  );
}

const addToSide = (...kids) => fill(side, kids);

function itemPanel(item) {
  const thing = item.v || item.e || item.s || item.t;
  sideHead(item.title, thing.source || thing.file);
  if (item.kind === 'var') variablePanel(item.v);
  else if (thing.what) addToSide(para(thing.what));
  if (item.kind === 'el') {
    const made = ([property, id]) =>
      el('div', { class: 'fh' }, el('span', { class: 'dim' }, property), variableLink(id));
    addToSide(heading('Made of'), usesOf(item.e).map(made));
  }
  const pin = button('Pin a note', () => setMode('note'), 'line');
  addToSide(
    el('div', { class: 'stack' }, pin, dim('Then click the exact spot.')),
    draftNotes().filter(([, note]) => note.item === item.id).map(([id, note]) => noteRow(id, note)),
  );
}

function variablePanel(v) {
  const kind = kindOf(v);
  const value = el('div', { class: kind && !kind.long ? 'val' : 'val long' }, valueText(v, currentValue(v)));
  addToSide(el('div', {}, value, el('div', { class: 'dim say' }, origin(v))));
  if (v.what) addToSide(para(v.what));
  if (kind && kind.long) addToSide(controlsFor(v));
  if (v.label || v.group) addToSide(el('div', {}, heading('Named'), el('div', { class: 'src' }, v.name)));
  if (v.raw) addToSide(el('div', {}, heading('In the code'), el('div', { class: 'src' }, v.raw)));
  if (!submitted(v.id) && isProposed(v)) {
    const putBack = () => saveAndRefresh([['changes', v.id, null]]);
    addToSide(button(`Put back what ${appNameInside()} has`, putBack, 'line'));
  }
  const users = items.filter((item) => item.kind === 'el' && item.uses.includes(v.id));
  const usedFor = (item) => usesOf(item.e).filter(([, id]) => id === v.id).map(([property]) => property).join(', ');
  const userRow = (item) => el('div', {}, textButton(item.title, () => jump(item.id)), dim(usedFor(item)));
  if (users.length) addToSide(heading('Used by'), users.map(userRow));
  const isFollower = (x) => x.alias === v.id || (x.from || []).some((part) => part.var === v.id);
  const followers = served.data.variables.filter(isFollower);
  if (followers.length) addToSide(heading('Followed by'), followers.map((x) => variableLink(x.id)));
}

function saveAndRefresh(steps) {
  save(steps);
  refresh();
}

function noteRow(id, note, { where = false, locked = false } = {}) {
  const title = `Note ${noteNumbers()[id] || ''}${where ? ` · ${note.label || 'Canvas'}` : ''}`;
  const show = where ? textButton('Show it', () => goToNote(id, note)) : null;
  const toggle = () => saveAndRefresh([['notes', id, { ...note, done: !note.done }]]);
  const remove = () => saveAndRefresh([['notes', id, null]]);
  const change = [textButton(note.done ? 'Reopen' : 'Mark done', toggle), textButton('Delete', remove)];
  return el(
    'div',
    { class: note.done ? 'nt done' : 'nt' },
    dim(title),
    para(note.text),
    note.reply ? el('p', { class: 'dim' }, 'Reply: ' + note.reply) : null,
    row(show, locked ? null : change),
  );
}

const sentNoteRow = (note) => noteRow(note.id, note, { where: true, locked: true });

function notesPanel() {
  sideHead('All notes');
  const mine = draftNotes();
  const sent = roundNotes();
  if (!mine.length && !sent.length) {
    addToSide(el('p', { class: 'dim' }, 'Nothing yet. Press Note, then click the exact spot on the board.'));
  }
  addToSide(mine.map(([id, note]) => noteRow(id, note, { where: true })));
  if (sent.length) addToSide(heading(`Submitted in round ${served.round.round}`), sent.map(sentNoteRow));
}

function changeRow(change) {
  const { id, was, now, unitWas, asked } = change;
  const values = `${ledgerText(change, was, unitWas)} → ${ledgerText(change, now)}`;
  return el(
    'div',
    { class: 'nt' },
    variables[id] ? variableLink(id) : el('span', {}, id),
    el('div', { class: 'dim num wrap' }, values, asked === false ? ' (not from a slider)' : ''),
  );
}

/* ---------- submitting ---------- */

function submitPanel() {
  if (served.round) waitingPanel();
  else draftPanel();
}

function waitingPanel() {
  const { round, note, changes } = served.round;
  const ask = `Apply Panelboard round ${round} to this project, following ${served.guide}`;
  const line = el('code', {}, ask);
  const copy = async (ev) => {
    try {
      await navigator.clipboard.writeText(ask);
      ev.target.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren(line);
    }
  };
  const takeBack = () => {
    roundNote = note || '';
    act('/api/withdraw', {});
  };
  sideHead(`Round ${round} is waiting`);
  addToSide(
    para('Give this to your AI:'),
    line,
    row(button('Copy', copy, 'line'), button('Take it back', takeBack, 'line')),
    el('p', { class: 'dim' }, 'You can keep working on other variables. They wait for the next round.'),
    note ? para(note) : null,
    changes.map(changeRow),
    roundNotes().map(sentNoteRow),
  );
}

function draftPanel() {
  const changed = proposals();
  const notes = openNotes();
  sideHead(`Submit round ${Math.max(0, ...served.ledger.map((e) => e.round)) + 1}`);
  if (!changed.length && !notes.length) {
    addToSide(el('p', { class: 'dim' }, 'Nothing to submit yet. Move a slider or pin a note.'));
    return;
  }
  const meaning = 'This freezes them into a round for your AI to apply. Nothing in the code changes until it does.';
  const words = el('textarea', { placeholder: 'What is this round for? Optional.' });
  words.value = roundNote;
  words.oninput = () => {
    roundNote = words.value;
  };
  const submit = async () => {
    if (await act('/api/submit', { note: roundNote.trim() })) roundNote = '';
  };
  const putBack = () => saveAndRefresh(changed.map((v) => ['changes', v.id, null]));
  const asChange = (v) => ({ id: v.id, was: valueText(v, v.value), now: valueText(v, currentValue(v)), unit: '' });
  addToSide(
    words,
    button(`Submit ${plural(changed.length, 'change')} and ${plural(notes.length, 'note')}`, submit, 'go'),
    el('p', { class: 'dim' }, meaning),
    changed.map(asChange).map(changeRow),
    notes.map(([id, note]) => noteRow(id, note, { where: true })),
    changed.length ? button('Put everything back', putBack, 'line') : null,
  );
}

async function act(path, body) {
  await settled();
  try {
    await api(path, body);
    forgetUndo();
    await load();
    openPanel('submit');
    return true;
  } catch (e) {
    setStatus(e.message, true);
    return false;
  }
}

/* ---------- history ---------- */

// Undoing a round, or going back to one, is a new draft of proposals. The code does not change until it is submitted.
function propose(list) {
  const canTake = ([id, value]) => {
    const kind = variables[id] && kindOf(variables[id]);
    return !!kind && value != null && kind.ok(value);
  };
  const isNow = ([id, value]) => !!variables[id] && sameValue(variables[id].kind, variables[id].value, value);
  const lost = list.filter((x) => !canTake(x) && !isNow(x)).map(([id]) => id);
  const todo = list.filter((x) => canTake(x) && !isNow(x) && !isHeld(variables[x[0]]));
  const back = list.filter((x) => isNow(x) && draft.changes[x[0]] !== undefined);
  const steps = [...todo, ...back.map(([id]) => [id, null])].map(([id, value]) => ['changes', id, value]);
  if (steps.length) save(steps);
  refresh();
  openPanel('submit');
  const done = todo.length ? `${plural(todo.length, 'old value')} proposed` : 'Already at those values';
  setStatus(done + (lost.length ? `; ${lost.join(', ')} cannot be restored from here` : ''), lost.length);
}

const undoRound = (entry) => propose(entry.changes.map((c) => [c.id, c.was]));

// Each variable as it was before the first change made to it since.
function goBackTo(entry) {
  const was = new Map();
  for (const later of served.ledger.filter((e) => e.round > entry.round)) {
    for (const c of later.changes) if (!was.has(c.id)) was.set(c.id, c.was);
  }
  propose([...was]);
}

function historyPanel() {
  sideHead('History');
  if (!served.ledger.length) addToSide(el('p', { class: 'dim' }, 'No rounds applied yet.'));
  if (served.round && served.ledger.length) {
    const waiting = `Round ${served.round.round} is waiting.`;
    addToSide(el('p', { class: 'dim' }, waiting, ' Going back is available once it is applied or taken back.'));
  }
  addToSide([...served.ledger].reverse().map(historyRow));
}

function historyRow(entry, i) {
  const disabled = !!served.round;
  const when = entry.date + (entry.hash ? ` · ${entry.hash}` : '');
  const noteLine = (note) =>
    el(
      'div',
      { class: 'nt' },
      dim(`Note · ${note.label || 'Canvas'}`),
      para(note.text),
      note.reply ? el('p', { class: 'dim' }, 'Reply: ' + note.reply) : null,
    );
  return el(
    'div',
    { class: 'nt' },
    el('div', { class: 'fh' }, el('span', { class: 'name' }, `Round ${entry.round}`), dim(when)),
    entry.note ? para(entry.note) : null,
    entry.changes.map(changeRow),
    (entry.skipped || []).map((s) => dim(`${s.id}: not applied. ${s.why}`)),
    entry.notes.map(noteLine),
    row(
      entry.changes.length ? button('Undo this round', () => undoRound(entry), 'line', { disabled }) : null,
      i ? button('Go back to here', () => goBackTo(entry), 'line', { disabled }) : null,
    ),
  );
}

/* ---------- notes: where they point ---------- */

const PENS = ['#C7402D', '#1F6FD6', '#1F8A48', '#A97608', '#8250C4'];
const LABEL_AT = [46, -70]; // a new label, from its pin
const LABEL_WIDTH = 210;
const penOf = (note) => (PENS.includes(note.pen) ? note.pen : PENS[0]);

function noteNumbers() {
  const ids = [...roundNotes().map((note) => note.id), ...draftNotes().map(([id]) => id)];
  return bare(Object.fromEntries(ids.map((id, i) => [id, i + 1])));
}

function anchor(note) {
  const node = nodes[note.item];
  if (!node) return [+note.x || 0, +note.y || 0];
  const { left, top } = node.style;
  return [parseFloat(left) + note.fx * node.offsetWidth, parseFloat(top) + note.fy * node.offsetHeight];
}

// The text under a screen point, if there is any. Firefox and the others have different names for it.
function textAt(x, y) {
  if (document.caretPositionFromPoint) {
    const caret = document.caretPositionFromPoint(x, y);
    return caret && caret.offsetNode;
  }
  const range = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
  return range && range.startContainer;
}

// What is under a screen point: the thing, the exact spot in it, and words for the part.
function spot(x, y) {
  const frame = stage.getBoundingClientRect();
  const at = { x: Math.round((x - frame.left - view.x) / view.z), y: Math.round((y - frame.top - view.y) / view.z) };
  const isPart = (e) => world.contains(e) && !e.closest('.nw') && e.closest('.item');
  const hit = document.elementsFromPoint(x, y).find(isPart);
  if (!hit) return { item: 'canvas', label: 'Canvas', ...at, part: 'empty canvas' };
  const node = hit.closest('.item');
  const item = itemOf(node.dataset.id);
  const bounds = node.getBoundingClientRect();
  const fx = +((x - bounds.left) / bounds.width).toFixed(5);
  const fy = +((y - bounds.top) / bounds.height).toFixed(5);
  const text = textAt(x, y);
  const isWord = text && text.nodeType === Node.TEXT_NODE && node.contains(text);
  const word = isWord ? `“${text.textContent.trim().slice(0, 60)}” ` : '';
  const part = `${word}at ${Math.round(fx * 100)}%, ${Math.round(fy * 100)}%`;
  return { item: item.id, label: item.title, fx, fy, ...at, part };
}

/* ---------- notes: writing one ---------- */

const noteField = () => $('#noteText');

function focusNote() {
  const field = noteField();
  if (field && document.activeElement !== field) field.focus({ preventScroll: true });
}

function compose(note, id = null) {
  if (composing) {
    if (noteField() && noteField().value.trim()) saveNote();
    else cancelNote();
  }
  composing = { id, note: { lx: LABEL_AT[0], ly: LABEL_AT[1], pen: penColour || PENS[0], ...note } };
  openNote = id || 'draft';
  drawNotes();
  focusNote();
  placingPin = true;
}

function cancelNote() {
  composing = null;
  const node = document.getElementById('nw-draft');
  if (node) node.remove();
}

function saveNote() {
  const field = noteField();
  const text = field ? field.value.trim() : '';
  const { id: old, note } = composing;
  cancelNote();
  if (!text) {
    drawNotes();
    return;
  }
  const id = old || 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  openNote = id;
  saveAndRefresh([['notes', id, { ...note, text, at: note.at || new Date().toISOString() }]]);
}

function dropNote() {
  cancelNote();
  refresh();
}

function deleteNote() {
  const { id } = composing;
  cancelNote();
  saveAndRefresh([['notes', id, null]]);
}

function noteEditor(setColour) {
  const { id, note } = composing;
  const field = el('textarea', { id: 'noteText', placeholder: 'What should change here?' });
  field.value = note.text || '';
  field.oninput = () => {
    composing.note.text = field.value;
  };
  field.onkeydown = (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Escape') dropNote();
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault();
      saveNote();
    }
  };
  return [
    field,
    penButtons(setColour),
    row(
      button('Save', saveNote, 'go'),
      button('Cancel', dropNote),
      id ? button('Delete', deleteNote) : null,
    ),
  ];
}

function penButtons(setColour) {
  const buttons = PENS.map((colour) => {
    const pick = () => {
      penColour = colour;
      composing.note.pen = colour;
      setColour(colour);
      buttons.forEach((b, i) => b.classList.toggle('on', PENS[i] === colour));
    };
    const on = colour === composing.note.pen ? 'on' : '';
    return el('button', { 'aria-label': 'Pen colour', class: on, style: `--c: ${colour}`, onclick: pick });
  });
  return el('div', { class: 'pens' }, buttons);
}

/* ---------- notes: drawing and dragging them ---------- */

// A press that becomes a drag after a few points. `done` hears whether it did. A cancelled one puts everything back.
function onPress(node, { canMove, move, done }) {
  node.addEventListener('pointerdown', (ev) => {
    const pressed = ev.target.closest('textarea, button');
    if (pressed && pressed !== node) return;
    ev.preventDefault();
    ev.stopPropagation();
    interacting = true;
    let moved = false;
    const onMove = (e) => {
      const [dx, dy] = [e.clientX - ev.clientX, e.clientY - ev.clientY];
      if (!canMove || (!moved && Math.hypot(dx, dy) < 4)) return;
      moved = true;
      move(dx, dy);
    };
    track(onMove, (e) => {
      interacting = false;
      if (e.type === 'pointercancel') refresh();
      else done(moved, e);
    });
  });
}

// Change a note: the one being written, or a saved one.
function changeNote(id, isComposing, change) {
  if (isComposing) {
    Object.assign(composing.note, change);
    drawNotes();
  } else {
    saveAndRefresh([['notes', id, { ...draft.notes[id], ...change }]]);
  }
}

function dragLabel(label, place, { id, note, locked, isComposing }) {
  const from = [note.lx ?? LABEL_AT[0], note.ly ?? LABEL_AT[1]];
  let at = from;
  place(...at);
  onPress(label, {
    canMove: !locked,
    move(dx, dy) {
      at = [from[0] + dx, from[1] + dy];
      place(...at);
    },
    done(moved) {
      if (moved) changeNote(id, isComposing, { lx: Math.round(at[0]), ly: Math.round(at[1]) });
      else if (!isComposing && !locked) compose(draft.notes[id], id);
    },
  });
}

function dragPin(pin, node, [x, y], { id, locked, isComposing }) {
  onPress(pin, {
    canMove: !locked,
    move(dx, dy) {
      node.style.left = `${x + dx / view.z}px`;
      node.style.top = `${y + dy / view.z}px`;
    },
    done(moved, ev) {
      if (moved) {
        changeNote(id, isComposing, { fx: undefined, fy: undefined, ...spot(ev.clientX, ev.clientY) });
        return;
      }
      openNote = openNote === id ? null : id;
      if (!isComposing) drawNotes();
    },
  });
}

function noteNode(entry, number) {
  const { id, note, locked, isComposing } = entry;
  const at = anchor(note);
  const states = [note.done && 'done', locked && 'sent', (openNote === id || isComposing) && 'open'];
  const line = svg('path', { fill: 'none', stroke: penOf(note), 'stroke-width': 2, 'stroke-linecap': 'round' });
  const title = locked ? '' : 'Drag to point somewhere else';
  const pin = el('button', { class: 'dot', 'aria-label': `Note ${number}`, title }, String(number));
  const label = el('div', { class: 'lab' });
  const node = el(
    'div',
    { class: ['nw', ...states.filter(Boolean)].join(' '), id: 'nw-' + id },
    svg('svg', {}, line),
    label,
    pin,
  );
  node.style.cssText = `--c: ${penOf(note)}; left: ${at[0]}px; top: ${at[1]}px`;

  const setColour = (colour) => {
    node.style.setProperty('--c', colour);
    line.setAttribute('stroke', colour);
  };
  const sentIn = locked ? dim(`Submitted in round ${served.round.round}`) : null;
  fill(label, isComposing ? noteEditor(setColour) : [para(note.text), sentIn]);

  const place = (x, y) => {
    label.style.left = `${x}px`;
    label.style.top = `${y}px`;
    let end = 0;
    if (x > 0) end = x;
    else if (x + LABEL_WIDTH < 0) end = x + LABEL_WIDTH;
    line.setAttribute('d', `M0 0L${end} ${y + 14}`);
  };
  dragLabel(label, place, entry);
  dragPin(pin, node, at, entry);
  return node;
}

function notesToDraw() {
  const writing = composing ? composing.id || 'draft' : null;
  const sent = roundNotes().map((note) => ({ id: note.id, note, locked: true }));
  const mine = Object.entries(draft.notes).map(([id, note]) => ({ id, note, locked: false }));
  if (writing === 'draft') mine.push({ id: 'draft', locked: false });
  return [...sent, ...mine].map((entry) =>
    entry.id === writing ? { ...entry, note: composing.note, isComposing: true } : entry,
  );
}

function drawNotes() {
  const field = noteField();
  const caret = field && document.activeElement === field ? [field.selectionStart, field.selectionEnd] : null;
  document.querySelectorAll('.nw').forEach((node) => node.remove());
  const numbers = noteNumbers();
  const next = Object.keys(numbers).length + 1;
  world.append(...notesToDraw().map((entry) => noteNode(entry, numbers[entry.id] || next)));
  if (caret && noteField()) {
    focusNote();
    noteField().setSelectionRange(...caret);
  }
}

/* ---------- moving around ---------- */

const viewKey = () => 'panelboard-view ' + served.key;

function rememberView() {
  try {
    localStorage.setItem(viewKey(), JSON.stringify(view));
  } catch {
    /* A private window: it is not remembered. */
  }
}

function rememberedView() {
  try {
    const found = JSON.parse(localStorage.getItem(viewKey()));
    return found && found.z > 0 ? found : null;
  } catch {
    return null;
  }
}

// A remembered view can be left over from a narrower window or an older, bigger
// board, with every card off the edge. Then the board opens looking empty, so
// that view is dropped and the board opens at its start.
function boardInSight() {
  const { clientWidth: width, clientHeight: height } = stage;
  const left = view.x - (RAIL + GUTTER) * view.z;
  const right = view.x + BAND * view.z;
  const bottom = view.y + boardHeight * view.z;
  return right > 80 && left < width - 80 && bottom > 80 && view.y < height - 80;
}

function showView() {
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
  world.style.setProperty('--iz', 1 / view.z);
  stage.classList.toggle('far', view.z < 0.5);
  $('#zoomFit').textContent = Math.round(view.z * 100) + '%';
  rememberView();
}

function zoomAt(x, y, by) {
  const z = clamp(view.z * by, 0.08, 6);
  view = { z, x: x - ((x - view.x) * z) / view.z, y: y - ((y - view.y) * z) / view.z };
  showView();
}

const zoomMiddle = (by) => zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, by);

function fitAll() {
  const { clientWidth: width, clientHeight: height } = stage;
  const z = clamp(Math.min((width - 64) / BAND, (height - 160) / boardHeight), 0.08, 1);
  view = { z, x: (width - BAND * z) / 2, y: 72 + Math.max(0, (height - 150 - boardHeight * z) / 2) };
  showView();
}

function goHome() {
  const z = innerWidth > 760 ? 0.7 : 0.6;
  view = { z, x: innerWidth > 1100 ? 24 : 24 - (RAIL + GUTTER) * z, y: 78 };
  showView();
}

// Put a spot of the canvas in the middle of a space this wide.
function centre(x, y, z, width = stage.clientWidth) {
  view = { z, x: width / 2 - x * z, y: stage.clientHeight / 2 - y * z };
  showView();
}

function goTo(id) {
  const node = nodes[id];
  const x = parseFloat(node.style.left) + node.offsetWidth / 2;
  const y = parseFloat(node.style.top) + node.offsetHeight / 2;
  const sidePanel = innerWidth > 760 ? 356 : 0;
  centre(x, y, Math.max(view.z, 0.8), stage.clientWidth - sidePanel);
}

function goToNote(id, note) {
  openNote = id;
  const [x, y] = anchor(note);
  centre(x, y, Math.max(view.z, 1));
  select(null);
  drawNotes();
}

function setMode(newMode) {
  mode = newMode;
  stage.classList.toggle('note', mode === 'note');
  $('#moveMode').classList.toggle('on', mode === 'move');
  $('#noteMode').classList.toggle('on', mode === 'note');
}

/* ---------- pointer, wheel and keys ---------- */

const gap = ([a, b]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function placePin(ev) {
  if (mode !== 'note' || ev.target.closest('.nw')) return;
  ev.preventDefault();
  ev.stopPropagation();
  setMode('move');
  const note = spot(ev.clientX, ev.clientY);
  select(null);
  compose(note);
}

function pressStage(ev) {
  if (ev.target.closest('input, button, .nw')) return;
  stage.setPointerCapture(ev.pointerId);
  stage.focus({ preventScroll: true });
  pointers.set(ev.pointerId, [ev.clientX, ev.clientY]);
  if (pointers.size === 2) {
    pinch = { distance: gap([...pointers.values()]) };
    if (drag && drag.node) drag.node.classList.remove('drag');
    drag = null;
    interacting = false;
    return;
  }
  const node = ev.target.closest('.item');
  const from = node ? { x: parseFloat(node.style.left), y: parseFloat(node.style.top) } : { x: view.x, y: view.y };
  drag = { ...from, node, pressX: ev.clientX, pressY: ev.clientY, moved: false };
}

function moveOnStage(ev) {
  if (!pointers.has(ev.pointerId)) return;
  pointers.set(ev.pointerId, [ev.clientX, ev.clientY]);
  if (pinch && pointers.size === 2) movePinch();
  else if (drag) moveDrag(ev.clientX - drag.pressX, ev.clientY - drag.pressY);
}

function movePinch() {
  const [a, b] = pointers.values();
  const distance = gap([a, b]);
  zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, distance / pinch.distance);
  pinch.distance = distance;
}

function moveDrag(dx, dy) {
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  if (drag.node) {
    interacting = true;
    drag.node.classList.add('drag');
    drag.node.style.left = `${drag.x + dx / view.z}px`;
    drag.node.style.top = `${drag.y + dy / view.z}px`;
  } else {
    stage.classList.add('panning');
    view = { ...view, x: drag.x + dx, y: drag.y + dy };
    showView();
  }
}

function releaseStage(ev) {
  pointers.delete(ev.pointerId);
  if (pointers.size < 2) pinch = null;
  if (!drag) return;
  const { node, moved } = drag;
  drag = null;
  stage.classList.remove('panning');
  if (node) releaseCard(node, moved, ev.type === 'pointerup');
  else if (!moved) select(null);
}

function releaseCard(node, moved, isKept) {
  const onGrid = (text) => Math.round(parseFloat(text) / 4) * 4;
  const { id } = node.dataset;
  node.classList.remove('drag');
  interacting = false;
  if (moved && isKept) save([['layout', id, { x: onGrid(node.style.left), y: onGrid(node.style.top) }]]);
  select(id);
  if (moved) refresh();
}

function wheelOnStage(ev) {
  ev.preventDefault();
  if (ev.ctrlKey || ev.metaKey) {
    zoomAt(ev.clientX, ev.clientY, Math.exp(-ev.deltaY * 0.01));
  } else {
    view = { ...view, x: view.x - ev.deltaX, y: view.y - ev.deltaY };
    showView();
  }
}

function pressKey(ev) {
  const { tagName, type } = ev.target;
  const isTyping = tagName === 'TEXTAREA' || (tagName === 'INPUT' && type === 'text');
  if (isTyping && ev.key !== 'Escape') return;
  const isCommand = ev.metaKey || ev.ctrlKey;
  if (isCommand && ev.key === 'z') {
    ev.preventDefault();
    undo();
  }
  if (isCommand || ev.altKey) return;
  if (ev.key === 'Escape' && mode === 'note') setMode('move');
  else if (ev.key === 'Escape') select(null);
  else if (ev.key === 'v') setMode('move');
  else if (ev.key === 'n') setMode('note');
}

function listen() {
  stage.addEventListener('pointerdown', placePin, true);
  stage.addEventListener('pointerdown', pressStage);
  stage.addEventListener('pointermove', moveOnStage);
  stage.addEventListener('pointerup', releaseStage);
  stage.addEventListener('pointercancel', releaseStage);
  stage.addEventListener('wheel', wheelOnStage, { passive: false });
  addEventListener('keydown', pressKey);
  addEventListener('beforeunload', (ev) => {
    if (queue.length) ev.preventDefault();
  });
  listenWhilePlacing();

  const onClick = {
    '#moveMode': () => setMode('move'),
    '#noteMode': () => setMode('note'),
    '#showNotes': () => openPanel('notes'),
    '#showHistory': () => openPanel('history'),
    '#showSubmit': () => openPanel('submit'),
    '#undo': undo,
    '#zoomIn': () => zoomMiddle(1.25),
    '#zoomOut': () => zoomMiddle(0.8),
    '#zoomFit': fitAll,
  };
  for (const [selector, action] of Object.entries(onClick)) $(selector).onclick = action;
}

// The press that places a pin is followed by the browser's own focus change, which would take the keyboard away.
function listenWhilePlacing() {
  const keepFocus = (ev) => {
    if (!placingPin) return;
    focusNote();
    if (ev.type !== 'pointerup') placingPin = false;
  };
  const keepKeyboard = (ev) => {
    if (placingPin && !ev.target.closest('.nw')) ev.preventDefault();
  };
  addEventListener('mousedown', keepKeyboard, true);
  for (const type of ['pointerup', 'click', 'pointercancel']) addEventListener(type, keepFocus, true);
}

/* ---------- opening, and noticing when the board was rebuilt ---------- */

// A message in place of the board. None puts the board back.
function showStop(text) {
  $('#stop').hidden = !text;
  if (text) $('#stop').firstElementChild.textContent = text;
}

const sorted = (x) => Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1));

// Another tab, or an applied round, may have changed the draft: undoing past that would bring old proposals back.
function takeDraft({ changes, notes }, layout) {
  const fresh = { changes, notes, layout };
  const differs = Object.keys(fresh).some((part) => !equal(sorted(fresh[part]), sorted(draft[part])));
  if (differs) forgetUndo();
  for (const part of Object.keys(fresh)) draft[part] = bare(fresh[part]);
  beforeMove = bare();
}

function takeVariables(list) {
  variables = bare(Object.fromEntries(list.map((v) => [v.id, v])));
  // Light and dark: the id is what tells them apart.
  const names = list.map((v) => v.name);
  const isRepeated = (name) => names.indexOf(name) !== names.lastIndexOf(name);
  for (const v of list) if (isRepeated(v.name)) v.name = v.id;
}

function loadFonts(fonts) {
  fonts.forEach((font, i) => {
    const key = JSON.stringify([font.file, font.family, font.weight, font.style]);
    if (loadedFonts.has(key)) return;
    loadedFonts.add(key);
    const how = { weight: font.weight || 'normal', style: font.style || 'normal' };
    new FontFace(font.family, `url(/fonts/${i})`, how).load().then(
      (face) => document.fonts.add(face),
      () => console.warn('Panelboard could not load the font ' + font.file),
    );
  });
}

// The board takes the project's own colour for its controls and marks, when the board file names one.
function useAccent(accent) {
  const c = accent ? rgba(accent) : null;
  const { style } = document.documentElement;
  if (!c) {
    style.removeProperty('--hot');
    style.removeProperty('--on');
    return;
  }
  const light = (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
  style.setProperty('--hot', accent);
  style.setProperty('--on', light > 0.6 ? '#1a1a1a' : '#ffffff');
}

async function load() {
  served = await api('/api/state');
  stamp = served.stamp;
  takeDraft(served.draft, served.layout);
  takeVariables(served.data.variables);
  loadFonts(served.data.fonts);
  useAccent(written() && written().accent);
  document.title = served.data.title;
  $('#title').textContent = served.data.title;
  build();
  if (!view) {
    view = rememberedView();
    if (view && boardInSight()) showView();
    else goHome();
  }
  if (selected && !nodes[selected]) selected = null;
  refresh();
  showStop(null);
  setStatus('Saved');
}

const isBusy = () =>
  document.hidden || saving || queue.length || interacting || composing || Object.keys(beforeMove).length;

async function check() {
  if (isBusy()) return;
  try {
    const latest = (await api('/api/stamp')).stamp;
    if (latest !== stamp && !isBusy()) await load();
    else if ($('#status').textContent.startsWith('The server')) setStatus('Saved');
  } catch (e) {
    if (e.told) showStop(e.message);
    else setStatus('The server is not running', true);
  }
}

listen();
load().catch((e) => showStop(e.message));
setInterval(check, 1500);
