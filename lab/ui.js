// Waterfall Lab interface: a top bar of drop-down menus, a readout card and a hint line.
// Plain DOM, no library. Each control edits a settings object in place; refresh() copies the
// current values back into the controls (after a reset, a key press or a script changed them).
// Co-developed by Adam Barnett and Claude (Anthropic). MIT License, see LICENSE.

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const button = (cls, text) => { const b = el('button', cls, text); b.type = 'button'; return b; };
// After a mouse or touch press, give the keyboard back to the lab (space, W / E / R, Del).
// A control operated from the keyboard keeps the focus.
const release = (e) => { if (e.detail > 0 || e.pointerType) e.currentTarget.blur(); };
let uid = 0;

// The control kinds a menu can hold. sync collects the functions that redraw them.
function controls(panel, sync) {
  const add = (node) => { panel.append(node); return node; };
  const redraw = () => { for (const f of sync) f(); };      // one setting can be shown by two controls
  return {
    group(title) { add(el('div', 'group', title)); },

    // A number: slider with an editable value. onDone fires when the change is finished
    // (slider let go, value typed); use it for settings that rebuild something.
    slider(obj, key, label, min, max, step, { hint, onDone } = {}) {
      const row = add(el('div', 'row')), head = el('div', 'row-head'), lab = el('label', null, label);
      const num = el('input', 'num'), range = el('input', 'range');
      const dec = (String(step).split('.')[1] || '').length;
      range.type = 'range'; range.min = min; range.max = max; range.step = step; range.id = lab.htmlFor = `c${++uid}`;
      num.type = 'text'; num.inputMode = 'decimal'; num.setAttribute('aria-label', label);
      head.append(lab, num); row.append(head, range);
      if (hint) row.append(el('div', 'hint', hint));
      let shown;
      const show = () => {
        const v = obj[key];
        if (v === shown) return;
        shown = v; range.value = v;
        range.style.setProperty('--p', `${Math.max(0, Math.min(100, (v - min) / (max - min) * 100))}%`);
        if (document.activeElement !== num) num.value = v.toFixed(dec);
      };
      const set = (v, done) => {
        if (!Number.isFinite(v)) { shown = NaN; show(); return; }
        obj[key] = +Math.max(min, Math.min(max, Math.round(v / step) * step)).toFixed(dec);
        redraw();
        if (done && onDone) onDone(obj[key]);
      };
      range.addEventListener('input', () => set(+range.value, false));
      range.addEventListener('change', () => set(+range.value, true));
      range.addEventListener('pointerup', release);
      num.addEventListener('change', () => { set(parseFloat(num.value), true); num.value = obj[key].toFixed(dec); });
      // clicking the value selects all of it, so typing replaces it
      let fresh = false;
      num.addEventListener('focus', () => { num.select(); fresh = true; });
      num.addEventListener('mouseup', (e) => { if (fresh) { e.preventDefault(); fresh = false; } });
      num.addEventListener('keydown', (e) => { if (e.key === 'Enter') num.blur(); });
      num.addEventListener('blur', () => { num.value = obj[key].toFixed(dec); });
      sync.push(show); show();
      return row;
    },

    // On / off.
    toggle(obj, key, label, { hint, onChange } = {}) {
      const row = add(el('div', 'row')), head = el('div', 'row-head'), sw = button('switch');
      sw.setAttribute('role', 'switch'); sw.setAttribute('aria-label', label);
      head.append(el('span', 'label', label), sw); row.append(head);
      if (hint) row.append(el('div', 'hint', hint));
      const show = () => sw.setAttribute('aria-checked', String(!!obj[key]));
      sw.addEventListener('click', (e) => { obj[key] = !obj[key]; redraw(); if (onChange) onChange(obj[key]); release(e); });
      sync.push(show); show();
      return row;
    },

    // One of a few named values. style 'seg' = joined buttons, 'chips' = separate pills.
    choice(obj, key, label, options, { style = 'seg', hint, onChange } = {}) {
      const row = add(el('div', 'row'));
      if (label) row.append(el('div', 'label', label));
      const box = el('div', style === 'seg' ? 'seg' : 'chips'); row.append(box);
      if (hint) row.append(el('div', 'hint', hint));
      const buttons = options.map(([text, value]) => {
        const b = button(style === 'seg' ? null : 'chip', text);
        b.addEventListener('click', (e) => { obj[key] = value; redraw(); if (onChange) onChange(value); release(e); });
        box.append(b);
        return [b, value];
      });
      const show = () => { for (const [b, value] of buttons) b.setAttribute('aria-pressed', String(obj[key] === value)); };
      sync.push(show); show();
      return row;
    },

    // Buttons that do something once: a row of pills, or one wide button.
    picks(label, options) {
      const row = add(el('div', 'row')), box = el('div', 'chips');
      if (label) row.append(el('div', 'label', label));
      row.append(box);
      for (const [text, fn] of options) {
        const b = button('chip', text);
        b.addEventListener('click', (e) => { fn(); release(e); });
        box.append(b);
      }
      return row;
    },
    action(label, fn) {
      const b = add(button('action', label));
      b.addEventListener('click', (e) => { fn(); release(e); });
      return b;
    },
    node(n) { return add(n); },
  };
}

// app: the lab (see app.js). cameras: the named views. Returns what the app calls back into.
export function buildUi(app, cameras) {
  const P = app.params, W = P.water, T = P.terrain, R = P.rocks;
  const bar = document.getElementById('bar'), panels = document.getElementById('panels');
  const stats = document.getElementById('stats'), hint = document.getElementById('hint');
  const brand = el('div', 'brand'), nav = el('nav', 'menus'), status = el('div', 'status'), play = button('play');
  brand.append(el('i'), el('span', null, 'Waterfall Lab'));
  nav.setAttribute('aria-label', 'Settings');
  bar.append(brand, nav, status, play);

  // ---- drop-down menus: one open at a time; it stays open while you work in the scene ----
  const sync = [];
  let open = null;
  const place = () => {
    if (!open) return;
    const r = open.btn.getBoundingClientRect(), top = bar.getBoundingClientRect().bottom + 10;
    open.panel.style.top = `${top}px`;
    open.panel.style.maxHeight = `${Math.max(160, window.innerHeight - top - 14)}px`;
    open.panel.style.left = `${Math.max(14, Math.min(r.left, window.innerWidth - open.panel.offsetWidth - 14))}px`;
  };
  const close = () => {
    if (!open) return;
    open.panel.hidden = true; open.btn.setAttribute('aria-expanded', 'false'); open = null;
  };
  const menu = (title) => {
    const m = { btn: button('menu-btn', title), panel: el('section', 'panel glass') };
    m.btn.setAttribute('aria-expanded', 'false'); m.panel.setAttribute('aria-label', title); m.panel.hidden = true;
    m.btn.addEventListener('click', (e) => {
      const again = open === m;
      close();
      if (!again) { open = m; m.panel.hidden = false; m.btn.setAttribute('aria-expanded', 'true'); place(); }
      release(e);
    });
    nav.append(m.btn); panels.append(m.panel);
    return controls(m.panel, sync);
  };
  window.addEventListener('resize', place);
  nav.addEventListener('scroll', place);

  const world = () => app.buildWorld(), rocks = () => app.buildRocks();

  const water = menu('Water');
  water.slider(W, 'flow', 'Flow (m³/s)', 0, 12, 0.01, { hint: 'How much water the river carries.' });
  water.slider(W, 'foam', 'Foam', 0, 3, 0.05, { hint: 'White water in rapids, around rocks and under the falls.' });
  water.slider(W, 'spray', 'Spray off rocks', 0, 3, 0.05);
  water.slider(W, 'mist', 'Mist', 0, 2, 0.05);
  water.slider(W, 'waves', 'Surface waves', 0, 1.5, 0.05);
  water.slider(W, 'friction', 'Bed friction', 0, 0.2, 0.005, { hint: 'Higher gives a slower, deeper river.' });
  water.toggle(W, 'freeFall', 'Falls as droplets', { hint: 'Off: the water stays one surface sheet.' });

  const wind = menu('Wind');
  wind.slider(W.wind, 'speed', 'Speed (m/s)', 0, 70, 0.5);
  wind.choice(W.wind, 'speed', null, [['Calm', 0], ['Light 4', 4], ['Breeze 8', 8], ['Gale 20', 20], ['Storm 25', 25], ['Hurricane 33', 33], ['Severe 58', 58], ['Max 70', 70]], { style: 'chips' });
  wind.slider(W.wind, 'dir', 'Blows toward (°)', 0, 359, 1);
  wind.choice(W.wind, 'dir', null, [['Default 35°', 35], ['Downstream 90°', 90], ['Into the falls 270°', 270], ['Across 0°', 0], ['Across 180°', 180]], { style: 'chips', hint: 'The yellow arrow above the falls shows the wind.' });
  wind.toggle(W.wind, 'gusts', 'Gusts', { hint: 'Random gusts and lulls; they swing wider in stronger wind.' });
  wind.slider(W.wind, 'gust', 'Gust strength', 0, 1, 0.05);

  const scene = menu('Scene');
  scene.group('Cliff');
  scene.slider(T, 'cliffHeight', 'Cliff height (m)', 2, 30, 0.5, { onDone: world });
  scene.choice(T, 'ledgeSide', 'Ledge at the top', [['None', 0], ['Left', -1], ['Right', 1]], { onChange: world });
  scene.slider(T, 'ledgeAngle', 'Ledge angle (°)', 5, 60, 1, { onDone: world });
  scene.toggle(T, 'bench', 'Shelf part-way down', { onChange: world });
  scene.slider(T, 'seed', 'Terrain variation', 0, 999, 1, { onDone: world });
  scene.group('Rocks');
  scene.slider(R, 'riverCount', 'Rocks in the river', 0, 80, 1, { onDone: rocks });
  scene.slider(R, 'cliffCount', 'Rocks on the cliff face', 0, 14, 1, { onDone: rocks });
  scene.slider(R, 'lipCount', 'Rocks on the lip', 0, 5, 1, { onDone: rocks });
  scene.slider(R, 'seed', 'Rock arrangement', 0, 999, 1, { onDone: rocks });
  const models = scene.toggle(R, 'useModels', 'Scanned rock models', { onChange: rocks });
  models.hidden = true;                  // shown only when the optional models were found
  scene.action('Add a rock at the view centre', () => app.addRockAtTarget());
  scene.action('Delete the selected rock', () => app.removeSelected());

  const view = menu('View');
  view.picks('Camera', Object.keys(cameras).map((name) => [name[0].toUpperCase() + name.slice(1), () => app.setCamera(name)]));
  view.choice(P.view, 'water', 'Water display', [['Natural', 'shaded'], ['Depth', 'depth'], ['Speed', 'speed'], ['Foam', 'foam']]);
  view.slider(P.view, 'dropletSize', 'Droplet size', 0.04, 0.5, 0.01);
  view.toggle(P.view, 'rocks', 'Rocks');
  view.toggle(P.view, 'shadows', 'Shadows');
  view.toggle(P.view, 'readout', 'Readout', { onChange: (on) => { stats.hidden = !on; } });

  const run = menu('Run');
  run.slider(P.run, 'timeScale', 'Speed of time', 0.05, 3, 0.05);
  run.action('Single step', () => app.stepOnce());
  run.action('Fast-forward 20 s', () => app.advance(20));
  run.action('Reset the water', () => app.resetWater());
  run.action('Reset all settings', () => { app.resetParams(); refresh(); });

  const help = menu('Help');
  const keys = el('table', 'keys');
  for (const [k, v] of [['Drag', 'Orbit (left or right button, or one finger)'], ['Middle-drag', 'Pan'], ['Wheel', 'Zoom toward the pointer (Shift fast, Ctrl fine)'],
    ['Click a rock', 'Select it'], ['W / E / R', 'Move, turn, scale the selected rock'], ['Del', 'Remove the selected rock'], ['Esc', 'Deselect'], ['Space', 'Pause'], ['. (period)', 'Single step']]) {
    const tr = el('tr'); tr.append(el('td', null, k), el('td', null, v)); keys.append(tr);
  }
  help.node(keys);
  help.node(el('div', 'about', 'A real-time waterfall and river water system. Rivers and pools are a shallow-water heightfield; water that leaves the ground becomes droplets that carry its volume and return it where they land. Co-developed by Adam Barnett and Claude (Anthropic). MIT license.'));

  // ---- play / pause, readout, hint ----
  const showPlay = () => { const p = P.run.paused; play.textContent = p ? 'Resume' : 'Pause'; play.classList.toggle('paused', p); play.setAttribute('aria-pressed', String(p)); };
  play.addEventListener('click', (e) => { P.run.paused = !P.run.paused; showPlay(); release(e); });
  sync.push(showPlay, () => { stats.hidden = !P.view.readout; });

  const cells = new Map();
  function refresh() { for (const f of sync) f(); }
  refresh();

  return {
    refresh,
    // rows: { label: text }; short: the one-line summary in the bar
    setStats(rows, short) {
      status.textContent = short;
      for (const [label, value] of Object.entries(rows)) {
        let cell = cells.get(label);
        if (!cell) { cell = el('span'); stats.append(el('span', null, label), cell); cells.set(label, cell); }
        if (cell.textContent !== value) cell.textContent = value;
      }
    },
    setHint(text) { hint.textContent = text; },
    showModels() { models.hidden = false; },
  };
}
