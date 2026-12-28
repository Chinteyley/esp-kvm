// The page behind docs/index.html: a small simulated computer that takes the firmware's own
// command lines, the phone that sends them, and the 3D set both are shown in.
(() => {
'use strict';

const $ = (sel, from = document) => from.querySelector(sel);
const $$ = (sel, from = document) => [...from.querySelectorAll(sel)];
const root = document.documentElement;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const tallView = matchMedia('(max-aspect-ratio: 9/10)');   // the scene switches cameras at the same shape
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const SANS = '"Hyperlegible", system-ui, sans-serif';
const MONO = '"Hyperlegible Mono", ui-monospace, monospace';

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
const monitor = makeCanvas(1280, 800);
const phone = makeCanvas(585, 1266);
const g = monitor.getContext('2d');
const pg = phone.getContext('2d');

/* ── Drawing helpers ─────────────────────────────────── */

function rect(c, x, y, w, h, fill, r = 0, stroke, line = 2) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = line; c.stroke(); }
}
function text(c, str, x, y, size, color, { weight = 400, align = 'left', face = SANS } = {}) {
  c.font = `${weight} ${size}px ${face}`;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillStyle = color;
  c.fillText(str, x, y);
}
function wash(c, w, h, from, to) {
  const fill = c.createLinearGradient(0, 0, w * 0.4, h);
  fill.addColorStop(0, from);
  fill.addColorStop(1, to);
  c.fillStyle = fill;
  c.fillRect(0, 0, w, h);
}
const inside = (x, y, [bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh;
const clock = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/* ── USB HID usages, in the same order as src/main.cpp ── */

const PLAIN = "abcdefghijklmnopqrstuvwxyz1234567890\n\x01\b\t -=[]\\\x01;'`,./";
const SHIFTED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()\x01\x01\x01\x01\x01_+{}|\x01:"~<>?';
const NAMED = {
  0x28: 'Enter', 0x29: 'Esc', 0x2a: 'Backspace', 0x2b: 'Tab', 0x39: 'CapsLock', 0x49: 'Insert', 0x4a: 'Home',
  0x4b: 'PageUp', 0x4c: 'Delete', 0x4d: 'End', 0x4e: 'PageDown', 0x4f: 'Right', 0x50: 'Left', 0x51: 'Down',
  0x52: 'Up', 0x56: '-', 0x57: '+', 0x58: 'Enter',
};
for (let i = 0; i < 12; i++) NAMED[0x3a + i] = 'F' + (i + 1);
const CTRL = 0x11, SHIFT = 0x22, ALT = 0x44, GUI = 0x88;
const isMod = (hid) => hid >= 0xe0 && hid <= 0xe7;

// What a US-layout computer makes of one key: { name, ch } with ch only for printable keys
function readKey(mod, hid) {
  if (NAMED[hid]) return { name: NAMED[hid], ch: NAMED[hid].length === 1 ? NAMED[hid] : '' };
  const at = hid - 4;
  const plain = PLAIN[at];
  if (!plain || plain < ' ') return null;
  const upper = /[a-z]/.test(plain) ? !!(mod & SHIFT) !== pc.caps : !!(mod & SHIFT);
  return { name: plain === ' ' ? 'Space' : plain, ch: upper ? SHIFTED[at] === '\x01' ? plain : SHIFTED[at] : plain };
}
// The key that types one character, or null when a US keyboard has none
function keyFor(ch) {
  let at = PLAIN.indexOf(ch);
  if (at >= 0 && ch !== '\x01') return [0, at + 4];
  at = SHIFTED.indexOf(ch);
  return at >= 0 && ch !== '\x01' ? [2, at + 4] : null;
}

/* ── One line or page of text with a caret ───────────── */

class Draft {
  constructor(value = '', max = 4000) { this.value = value; this.at = value.length; this.max = max; this.all = false; }
  set(value) { this.value = value; this.at = value.length; this.all = false; }
  insert(str) {
    if (this.all) this.set('');
    if (this.value.length >= this.max) return;
    this.value = this.value.slice(0, this.at) + str + this.value.slice(this.at);
    this.at += str.length;
  }
  // Returns true when the key was an edit or a move it understands
  key({ name, ch }, mod) {
    if (mod & (CTRL | GUI)) {
      if (name === 'a') this.all = true;
      return name === 'a';
    }
    if (mod & ALT) return false;
    if (ch) { this.insert(ch); return true; }
    const had = this.all;
    if (had && (name === 'Backspace' || name === 'Delete')) { this.set(''); return true; }
    this.all = false;
    if (name === 'Backspace') { if (this.at) { this.value = this.value.slice(0, this.at - 1) + this.value.slice(this.at); this.at--; } }
    else if (name === 'Delete') this.value = this.value.slice(0, this.at) + this.value.slice(this.at + 1);
    else if (name === 'Left') this.at = Math.max(0, this.at - 1);
    else if (name === 'Right') this.at = Math.min(this.value.length, this.at + 1);
    else return false;
    return true;
  }
}

/* ── The simulated computer ──────────────────────────── */

const pc = {
  place: 'login', x: 1090, y: 640, caps: false, mods: 0, buttons: 0,
  user: 'admin', volume: 5, light: 10, note: null, typedAt: 0, bios: {
    'Virtualization': 'Enabled', 'Wake on LAN': 'Enabled', 'USB keyboard support': 'Enabled', 'After power loss': 'Stay off', 'Fast boot': 'Disabled',
    drives: ['Internal drive', 'USB drive', 'Network'],
  },
};
const listeners = new Set();
const SCREENS = { login: 'the login screen', setup: 'Setup', bios: 'the BIOS', desktop: 'the desktop' };
function go(place) {
  if (pc.place === place) return;
  const signedIn = pc.place === 'login' && place === 'desktop';
  pc.place = place;
  login.demo = false;
  announce(`${signedIn ? 'Signed in. ' : ''}The monitor shows ${SCREENS[place]}.`);
  places[place].enter?.();
  repaint();
  listeners.forEach((fn) => fn(place));
}

const caretOn = () => calm.matches || performance.now() - pc.typedAt > 6000 || Math.floor((performance.now() - pc.typedAt) / 530) % 2 === 0;

function field(box, draft, { focus, masked, size = 52, hint = '' }) {
  const [x, y, w, h] = box;
  rect(g, x, y, w, h, '#fbfdfe', 12, focus ? '#1595b8' : '#8a9aa5', focus ? 5 : 2);
  const shown = masked ? '•'.repeat(draft.value.length) : draft.value;
  g.font = `700 ${size}px ${SANS}`;
  const head = g.measureText(shown.slice(0, draft.at)).width, room = w - 56;
  const slide = Math.max(0, head - room);
  g.save();
  g.beginPath(); g.rect(x + 16, y, w - 32, h); g.clip();
  if (draft.all && shown) rect(g, x + 24 - slide, y + h * 0.2, g.measureText(shown).width, h * 0.6, '#9bdcf0');
  if (!shown) text(g, hint, x + 24, y + h / 2 + 2, size * 0.62, '#5f717d', { weight: 500 });
  text(g, shown, x + 24 - slide, y + h / 2 + 2, size, '#10202a', { weight: 700 });
  if (focus && caretOn()) rect(g, x + 26 - slide + head, y + h * 0.2, 4, h * 0.6, '#0b6f8d');
  g.restore();
}
function button(box, label, { focus, main } = {}) {
  const [x, y, w, h] = box;
  if (focus) rect(g, x - 7, y - 7, w + 14, h + 14, null, 16, main ? '#1595b8' : '#1595b8', 5);
  rect(g, x, y, w, h, main ? '#0b6f8d' : '#dbe4ea', 10);
  text(g, label, x + w / 2, y + h / 2 + 2, 32, main ? '#ffffff' : '#10202a', { weight: 600, align: 'center' });
}

const login = {
  draft: new Draft('', 200), masked: false, error: '', demo: false,
  box: [260, 500, 640, 112], eye: [806, 522, 80, 68], submit: [916, 500, 112, 112],
  enter() { this.draft.set(''); this.error = ''; this.demo = false; },
  signIn() {
    if (!this.draft.value) { this.error = 'Enter a password first'; announce(this.error); return; }
    go('desktop');
  },
  key(key, mod) {
    this.error = '';
    if (key.name === 'Enter') this.signIn();
    else if (key.name === 'Esc') this.draft.set('');
    else this.draft.key(key, mod);
  },
  click(x, y) {
    if (inside(x, y, this.eye)) this.masked = !this.masked;
    else if (inside(x, y, this.submit)) this.signIn();
  },
  draw() {
    wash(g, 1280, 800, '#1c5a78', '#123247');
    text(g, clock(), 640, 88, 72, '#eaf7fc', { weight: 300, align: 'center' });
    g.beginPath(); g.arc(640, 270, 108, 0, 7); g.fillStyle = '#cfe6ef'; g.fill();
    g.save(); g.clip(); g.fillStyle = '#3f7f9b';
    g.beginPath(); g.arc(640, 242, 44, 0, 7); g.fill();
    g.beginPath(); g.ellipse(640, 380, 90, 76, 0, 0, 7); g.fill(); g.restore();
    text(g, pc.user, 640, 432, 56, '#ffffff', { weight: 600, align: 'center' });
    field(this.box, this.draft, { focus: true, masked: this.masked, size: 64, hint: 'Password' });
    const [ex, ey] = [this.eye[0] + 40, this.eye[1] + 34];
    rect(g, ...this.eye, '#fbfdfe');
    g.strokeStyle = '#44606f'; g.lineWidth = 5; g.lineCap = g.lineJoin = 'round';
    g.beginPath(); g.ellipse(ex, ey, 28, 18, 0, 0, 7); g.stroke();
    g.beginPath(); g.arc(ex, ey, 7, 0, 7); g.stroke();
    if (this.masked) { g.beginPath(); g.moveTo(ex - 24, ey + 22); g.lineTo(ex + 24, ey - 22); g.stroke(); }
    rect(g, ...this.submit, '#4fd0ee', 12);
    g.strokeStyle = '#04222b'; g.lineWidth = 9;
    g.beginPath(); g.moveTo(946, 556); g.lineTo(998, 556); g.moveTo(976, 532); g.lineTo(1000, 556); g.lineTo(976, 580); g.stroke();
    const hint = this.draft.value ? 'Press Enter to sign in' : 'Type a password';
    text(g, this.error || (pc.caps ? 'Caps Lock is on' : hint), 640, 676, 38, this.error ? '#ffd7a8' : '#c4e2ee', { align: 'center' });
  },
};

const LANGS = ['English', 'Español', 'Français', 'Deutsch', 'Português', 'Tiếng Việt'];
const STEPS = [['Choose your', 'language'], ['Create your', 'account'], ['This computer', 'is ready']];
const setup = {
  step: 0, lang: 0, focus: 0, name: new Draft('', 200), pass: new Draft('', 200),
  back: [96, 676, 200, 76], next: [944, 676, 240, 76],
  enter() { this.step = this.lang = this.focus = 0; this.name.set(''); this.pass.set(''); },
  stops() { return [2, 4, 2][this.step]; },
  advance() {
    if (this.step === 2) { pc.user = this.name.value.trim().slice(0, 24) || 'admin'; go('desktop'); return; }
    this.step++;
    this.focus = this.step === 2 ? 1 : 0;
    this.sayStep();
  },
  retreat() { if (this.step) { this.step--; this.focus = 0; this.sayStep(); } },
  sayStep() { announce(`Step ${this.step + 1} of 3. ${STEPS[this.step].join(' ')}.`); },
  key(key, mod) {
    const { name } = key, n = this.stops();
    if (name === 'Tab') this.focus = (this.focus + (mod & SHIFT ? n - 1 : 1)) % n;
    else if (name === 'Esc') this.retreat();
    else if (this.step === 0) {
      if (name === 'Up' || name === 'Down') { this.focus = 0; this.lang = clamp(this.lang + (name === 'Up' ? -1 : 1), 0, LANGS.length - 1); }
      else if (name === 'Enter' || name === 'Space') this.advance();
    } else if (this.step === 1 && this.focus < 2) {
      if (name === 'Enter' || name === 'Down') this.focus++;
      else if (name === 'Up') this.focus = 0;
      else (this.focus ? this.pass : this.name).key(key, mod);
    } else if (name === 'Enter' || name === 'Space') this.focus === n - 2 ? this.retreat() : this.advance();
    else if (name === 'Left' || name === 'Up') this.focus = Math.max(0, this.focus - 1);
    else if (name === 'Right') this.focus = n - 1;
  },
  click(x, y) {
    if (inside(x, y, this.next)) return this.advance();
    if (this.step && inside(x, y, this.back)) return this.retreat();
    if (this.step === 0 && inside(x, y, [640, 190, 544, LANGS.length * 76])) { this.lang = Math.floor((y - 190) / 76); this.focus = 0; }
    if (this.step === 1 && x > 560) this.focus = y < 390 ? 0 : 1;
  },
  draw() {
    g.fillStyle = '#eef3f6'; g.fillRect(0, 0, 1280, 800);
    text(g, 'Set up this computer', 96, 92, 32, '#48606e', { weight: 600 });
    STEPS[this.step].forEach((line, i) => text(g, line, 96, 226 + i * 76, 70, '#10202a', { weight: 700 }));
    text(g, `Step ${this.step + 1} of 3`, 96, 386, 32, '#48606e', { weight: 600 });
    for (let i = 0; i < 3; i++) rect(g, 96 + i * 92, 424, 80, 10, i <= this.step ? '#0b6f8d' : '#c3d0d8', 5);
    if (this.step === 0) {
      rect(g, 632, 182, 560, LANGS.length * 76 + 16, '#ffffff', 14, '#c3d0d8');
      LANGS.forEach((lang, i) => {
        const on = i === this.lang;
        if (on) rect(g, 640, 190 + i * 76, 544, 76, '#0b6f8d', 8);
        text(g, lang, 672, 230 + i * 76, 38, on ? '#ffffff' : '#10202a', { weight: on ? 700 : 600 });
      });
    } else if (this.step === 1) {
      text(g, 'Your name', 600, 214, 32, '#10202a', { weight: 600 });
      field([600, 242, 584, 92], this.name, { focus: this.focus === 0, size: 46 });
      text(g, 'Password', 600, 402, 32, '#10202a', { weight: 600 });
      field([600, 430, 584, 92], this.pass, { focus: this.focus === 1, size: 46, masked: true });
    } else {
      g.beginPath(); g.arc(912, 330, 130, 0, 7); g.fillStyle = '#d3ebf2'; g.fill();
      g.strokeStyle = '#0b6f8d'; g.lineWidth = 24; g.lineCap = g.lineJoin = 'round';
      g.beginPath(); g.moveTo(852, 334); g.lineTo(896, 378); g.lineTo(976, 288); g.stroke();
    }
    const n = this.stops();
    if (this.step) button(this.back, 'Back', { focus: this.focus === n - 2 });
    button(this.next, this.step === 2 ? 'Start' : 'Continue', { main: true, focus: this.focus === n - 1 });
  },
};

const CHOICES = { 'After power loss': ['Stay off', 'Turn on', 'Last state'] };
const bios = {
  tab: 0, row: 0, pop: null, stage: 'setup', timer: 0,
  tabs: ['Main', 'Advanced', 'Boot', 'Exit'],
  enter() { clearTimeout(this.timer); this.stage = 'setup'; this.tab = this.row = 0; this.pop = null; },
  rows() {
    const on = (name) => [name, pc.bios[name]];
    return [
      [['System time', clock()], ['Processor', '8 cores, 3.60 GHz'], ['Memory', '16384 MB'], ['Internal drive', '512 GB'], ['USB devices', '1 keyboard, 1 mouse']],
      [on('Virtualization'), on('Wake on LAN'), on('USB keyboard support'), on('After power loss')],
      [on('Fast boot'), ...pc.bios.drives.map((drive, i) => ['Boot option ' + (i + 1), drive])],
      [['Save changes and restart', ''], ['Discard changes and restart', '']],
    ][this.tab];
  },
  restart() {
    this.pop = null;
    this.stage = 'post';
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (pc.place === 'bios') go('login'); }, 2600);
  },
  key({ name, ch }) {
    if (this.stage === 'post') {
      clearTimeout(this.timer);
      if (name === 'F2' || name === 'Delete') this.enter();
      else if (name === 'F12') { this.stage = 'menu'; this.row = 0; }
      else go('login');
      return;
    }
    if (this.stage === 'menu') {
      if (name === 'Up' || name === 'Down') this.row = (this.row + (name === 'Up' ? 2 : 1)) % 3;
      else if (name === 'Enter') go('login');
      else if (name === 'Esc') this.enter();
      return;
    }
    if (this.pop) {
      const { options } = this.pop;
      if (name === 'Up' || name === 'Left') this.pop.at = (this.pop.at + options.length - 1) % options.length;
      else if (name === 'Down' || name === 'Right') this.pop.at = (this.pop.at + 1) % options.length;
      else if (name === 'Esc') this.pop = null;
      else if (name === 'Enter') { const { pick, at } = this.pop; this.pop = null; pick(options[at]); }
      return;
    }
    const rows = this.rows();
    if (name === 'Left' || name === 'Right') { this.tab = (this.tab + (name === 'Left' ? 3 : 1)) % 4; this.row = 0; }
    else if (name === 'Up' || name === 'Down') this.row = (this.row + (name === 'Up' ? rows.length - 1 : 1)) % rows.length;
    else if (name === 'F10') this.confirm();
    else if (name === 'Esc') { this.tab = 3; this.row = 0; }
    else if (this.tab === 2 && this.row > 0 && (ch === '+' || ch === '=' || ch === '-')) this.moveDrive(ch === '-' ? 1 : -1);
    else if (name === 'Enter') this.open(rows[this.row]);
  },
  moveDrive(by) {
    const list = pc.bios.drives, from = this.row - 1, to = from + by;
    if (to < 0 || to >= list.length) return;
    [list[from], list[to]] = [list[to], list[from]];
    this.row = to + 1;
  },
  confirm() {
    this.pop = { title: 'Save changes and restart?', options: ['Yes', 'No'], at: 0, pick: (yes) => yes === 'Yes' && this.restart() };
  },
  open([name, value]) {
    if (this.tab === 3) { this.row ? this.restart() : this.confirm(); return; }
    if (this.tab === 0) return;
    const slot = name.startsWith('Boot option') ? this.row - 1 : -1;
    const options = slot >= 0 ? [...pc.bios.drives] : CHOICES[name] || ['Enabled', 'Disabled'];
    this.pop = { title: name, options, at: options.indexOf(value), pick: (to) => {
      if (slot < 0) { pc.bios[name] = to; return; }
      const list = pc.bios.drives, other = list.indexOf(to);
      [list[slot], list[other]] = [list[other], list[slot]];
    } };
  },
  help() {
    return [
      ['What this', 'computer found', 'when it started.'],
      ['Enter changes', 'the selected', 'setting.'],
      ['Enter or + and -', 'change which', 'drive starts', 'first.'],
      ['Leave the BIOS.'],
    ][this.tab];
  },
  draw() {
    const mono = (str, x, y, color, o) => text(g, str, x, y, 30, color, { face: MONO, weight: 650, ...o });
    if (this.stage !== 'setup') {
      g.fillStyle = '#05080c'; g.fillRect(0, 0, 1280, 800);
      if (this.stage === 'post') {
        mono('Memory test: 16384 MB OK', 64, 96, '#d5dde2');
        mono('USB: 1 keyboard, 1 mouse found', 64, 146, '#d5dde2');
        mono('Starting from ' + pc.bios.drives[0].toLowerCase(), 64, 196, '#d5dde2');
        mono('F2 for BIOS, F12 for boot menu', 64, 712, '#ffffff', { weight: 700 });
        return;
      }
      this.popup({ title: 'Start from', options: pc.bios.drives, at: this.row });
      return;
    }
    g.fillStyle = '#c4cbd1'; g.fillRect(0, 0, 1280, 800);
    g.fillStyle = '#123a9c'; g.fillRect(0, 0, 1280, 132); g.fillRect(0, 736, 1280, 64);
    text(g, 'BIOS Setup Utility', 640, 36, 34, '#ffffff', { face: MONO, weight: 700, align: 'center' });
    this.tabs.forEach((tab, i) => {
      if (i === this.tab) { g.fillStyle = '#c4cbd1'; g.fillRect(32 + i * 216, 76, 208, 56); }
      mono(tab, 136 + i * 216, 106, i === this.tab ? '#123a9c' : '#dbe5ff', { align: 'center', weight: 700 });
    });
    g.strokeStyle = '#123a9c'; g.lineWidth = 3; g.strokeRect(24, 152, 856, 564); g.strokeRect(896, 152, 360, 564);
    this.rows().forEach(([name, value], i) => {
      const y = 204 + i * 68, on = i === this.row;
      if (on) { g.fillStyle = '#123a9c'; g.fillRect(36, y - 30, 832, 58); }
      mono(name, 52, y, on ? '#ffffff' : '#0d2560', { weight: on ? 700 : 500 });
      mono(value, 852, y, on ? '#ffffff' : '#0d2560', { align: 'right', weight: on ? 700 : 500 });
    });
    this.help().forEach((line, i) => mono(line, 916, 200 + i * 42, '#0d2560'));
    mono('←→ Tab   ↑↓ Row   Enter Change   F10 Save   Esc Exit', 640, 769, '#ffffff', { align: 'center' });
    if (this.pop) this.popup(this.pop);
  },
  popup({ title, options, at }) {
    const h = 130 + options.length * 60, y = 400 - h / 2;
    g.fillStyle = 'rgb(0 0 0 / .45)'; g.fillRect(364, y + 14, 580, h);
    g.fillStyle = '#123a9c'; g.fillRect(350, y, 580, h);
    g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.strokeRect(362, y + 12, 556, h - 24);
    text(g, title, 640, y + 54, 32, '#ffffff', { face: MONO, weight: 700, align: 'center' });
    options.forEach((option, i) => {
      const oy = y + 116 + i * 60;
      if (i === at) { g.fillStyle = '#ffffff'; g.fillRect(380, oy - 26, 520, 52); }
      text(g, option, 640, oy, 32, i === at ? '#123a9c' : '#ffffff', { face: MONO, weight: i === at ? 700 : 500, align: 'center' });
    });
  },
};

const desktop = {
  doc: new Draft('Rack 4, no keyboard.\n'), x: 210, y: 84, w: 900, h: 540, drag: null, scroll: 0, open: true,
  enter() { this.open = true; },
  // Wraps the text the way the window shows it: [start, end] of each line
  lines() {
    g.font = `600 46px ${SANS}`;
    const out = [], { value } = this.doc, room = this.w - 72;
    let from = 0;
    for (const para of value.split('\n')) {
      let start = 0;
      while (true) {
        let end = para.length;
        if (g.measureText(para.slice(start)).width > room) {
          end = start + 1;
          while (g.measureText(para.slice(start, end + 1)).width <= room) end++;
          const space = para.lastIndexOf(' ', end);
          if (space > start) end = space + 1;
        }
        out.push([from + start, from + end]);
        if (end >= para.length) break;
        start = end;
      }
      from += para.length + 1;
    }
    return out;
  },
  caretLine(lines) { let at = 0; lines.forEach(([start], i) => { if (this.doc.at >= start) at = i; }); return at; },
  moveLine(by) {
    const lines = this.lines(), from = this.caretLine(lines), to = lines[from + by];
    if (to) this.doc.at = Math.min(to[0] + this.doc.at - lines[from][0], to[1]);
  },
  key(key, mod) {
    if (!this.open) { this.open = true; }
    const { name } = key;
    if (name === 'Enter') this.doc.insert('\n');
    else if (name === 'Tab') this.doc.insert('  ');
    else if (name === 'Up' || name === 'Down') this.moveLine(name === 'Up' ? -1 : 1);
    else if (name === 'Home' || name === 'End') { const lines = this.lines(); this.doc.at = lines[this.caretLine(lines)][name === 'Home' ? 0 : 1]; }
    else this.doc.key(key, mod);
    this.follow = true;
  },
  down(x, y) {
    if (!this.open) { if (inside(x, y, [40, 60, 130, 150])) this.open = true; return; }
    if (inside(x, y, [this.x + this.w - 72, this.y, 72, 64])) { this.open = false; return; }
    if (inside(x, y, [this.x, this.y, this.w, 64])) this.drag = [x - this.x, y - this.y];
    else if (inside(x, y, [this.x, this.y + 64, this.w, this.h - 64])) {
      const lines = this.lines(), line = lines[clamp(Math.floor((y - this.y - 88) / 60) + this.scroll, 0, lines.length - 1)];
      g.font = `600 46px ${SANS}`;
      let at = line[0];
      while (at < line[1] && g.measureText(this.doc.value.slice(line[0], at + 1)).width - 10 < x - this.x - 36) at++;
      this.doc.at = at;
      this.doc.all = false;
    }
  },
  move(x, y) { if (this.drag) { this.x = clamp(x - this.drag[0], 0, 1280 - this.w); this.y = clamp(y - this.drag[1], 0, 728 - this.h); } },
  up() { this.drag = null; },
  wheel(by) { this.scroll = clamp(this.scroll - Math.sign(by), 0, Math.max(0, this.lines().length - 7)); },
  draw() {
    wash(g, 1280, 800, '#2b7d8f', '#173f5a');
    const icon = (y, label, fill) => {
      rect(g, 62, y, 84, 70, fill, 10);
      rect(g, 62, y - 10, 40, 26, fill, 6);
      text(g, label, 104, y + 98, 26, '#ffffff', { align: 'center', weight: 600 });
    };
    icon(76, 'Notes', '#ffd98a'); icon(240, 'Files', '#bfe6f2'); icon(404, 'Backups', '#bfe6f2');
    g.fillStyle = '#0f2735'; g.fillRect(0, 728, 1280, 72);
    rect(g, 24, 742, 44, 44, '#4fd0ee', 8);
    if (this.open) { rect(g, 92, 740, 220, 48, '#27495c', 8); text(g, 'Text editor', 202, 766, 28, '#ffffff', { align: 'center' }); }
    text(g, clock(), 1248, 766, 30, '#ffffff', { align: 'right', weight: 600 });
    if (!this.open) return;
    const { x, y, w, h } = this;
    g.save(); g.shadowColor = 'rgb(0 0 0 / .45)'; g.shadowBlur = 40; g.shadowOffsetY = 16; rect(g, x, y, w, h, '#fbfdfe', 14); g.restore();
    rect(g, x, y, w, 64, '#d5e0e6', [14, 14, 0, 0]);
    text(g, 'notes.txt', x + w / 2, y + 34, 32, '#10202a', { weight: 600, align: 'center' });
    g.strokeStyle = '#10202a'; g.lineWidth = 4; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x + w - 46, y + 22); g.lineTo(x + w - 26, y + 42); g.moveTo(x + w - 26, y + 22); g.lineTo(x + w - 46, y + 42); g.stroke();
    const lines = this.lines(), caret = this.caretLine(lines);
    if (this.follow) { this.scroll = clamp(this.scroll, caret - 6, caret); this.follow = false; }
    this.scroll = clamp(this.scroll, 0, Math.max(0, lines.length - 1));
    g.save(); g.beginPath(); g.rect(x, y + 64, w, h - 72); g.clip();
    lines.slice(this.scroll, this.scroll + 8).forEach(([start, end], i) => {
      const ly = y + 118 + i * 60, line = this.doc.value.slice(start, end);
      g.font = `600 46px ${SANS}`;
      if (this.doc.all && line) rect(g, x + 36, ly - 28, g.measureText(line).width, 56, '#9bdcf0');
      text(g, line, x + 36, ly, 46, '#10202a', { weight: 600 });
      if (i + this.scroll === caret && caretOn()) rect(g, x + 37 + g.measureText(this.doc.value.slice(start, this.doc.at)).width, ly - 27, 4, 52, '#0b6f8d');
    });
    g.restore();
  },
};

const places = { login, setup, bios, desktop };

function drawNote() {
  const { label, level } = pc.note;
  rect(g, 400, 612, 480, 92, '#0f2735', 14, '#ffffff', 3);
  text(g, label, 430, 659, 32, '#ffffff', { weight: 600 });
  if (level != null) for (let i = 0; i < 10; i++) rect(g, 612 + i * 24, 644, 16, 30, i < level ? '#4fd0ee' : '#3a5363', 3);
}
function drawPointer(x, y) {
  g.beginPath();
  [[0, 0], [0, 40], [10, 31], [17, 47], [25, 43], [18, 28], [31, 28]].forEach(([dx, dy]) => g.lineTo(x + dx, y + dy));
  g.closePath();
  g.fillStyle = '#ffffff'; g.strokeStyle = '#0a141b'; g.lineWidth = 4; g.lineJoin = 'round';
  g.stroke(); g.fill();
}

function drawMonitor() {
  const place = places[pc.place];
  g.textAlign = 'left';
  place.draw();
  if (pc.note) drawNote();
  if (pc.place !== 'bios') drawPointer(pc.x, pc.y);
  if (pc.light < 10) { g.fillStyle = `rgb(0 0 0 / ${(10 - pc.light) * 0.08})`; g.fillRect(0, 0, 1280, 800); }
}

/* ── The phone: the control page, as the camera sees it ── */

const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const lit = new Map();   // key name -> when it may go dark again
let echo = '';

function drawPhone() {
  pg.fillStyle = '#16222c'; pg.fillRect(0, 0, 585, 1266);
  text(pg, clock(), 48, 48, 28, '#eef5f9', { weight: 600 });
  text(pg, 'ESP-KVM', 28, 126, 42, '#eef5f9', { weight: 700 });
  // The cable: joined, because the board is connected
  pg.strokeStyle = '#4fd0ee'; pg.lineWidth = 8; pg.lineCap = 'round';
  pg.beginPath(); pg.moveTo(330, 128); pg.lineTo(385, 128); pg.moveTo(500, 128); pg.lineTo(557, 128); pg.stroke();
  rect(pg, 385, 108, 54, 40, '#4fd0ee', 6); rect(pg, 446, 108, 54, 40, '#4fd0ee', 6);
  rect(pg, 24, 176, 537, 150, '#1f2e3a', 16);
  pg.save(); pg.beginPath(); pg.rect(44, 176, 497, 150); pg.clip();
  pg.font = `600 68px ${SANS}`;
  const wide = pg.measureText(echo).width;
  text(pg, echo || 'Type here', wide > 480 ? 541 : 48, 252, 68, echo ? '#eef5f9' : '#b3c4cf', { weight: 600, align: wide > 480 ? 'right' : 'left' });
  pg.restore();
  rect(pg, 24, 346, 537, 380, lit.has('pad') ? '#34495a' : '#1f2e3a', 16);
  pg.beginPath(); pg.arc(44 + (pc.x / 1280) * 497, 366 + (pc.y / 800) * 340, 26, 0, 7);
  pg.fillStyle = lit.has('pad') ? '#4fd0ee' : '#7890a0'; pg.fill();

  const cap = (name, label, x, y, w, h = 88) => {
    const on = lit.has(name);
    rect(pg, x + 3, y + (on ? 5 : 0), w - 6, h - 8, on ? '#4fd0ee' : '#2a3c4a', 9);
    text(pg, label, x + w / 2, y + h / 2 - 2 + (on ? 5 : 0), label.length > 1 ? 26 : 38, on ? '#04222b' : '#eef5f9', { weight: 600, align: 'center' });
  };
  let x = 20;
  for (const [name, w] of [['Esc', 78], ['Tab', 78], ['Left', 78], ['Up', 78], ['Down', 78], ['Right', 78], ['F10', 77]]) {
    cap(name, { Left: '←', Up: '↑', Down: '↓', Right: '→' }[name] || name, x, 746, w); x += w;
  }
  ROWS.forEach((row, r) => {
    const w = 54.5, start = (585 - row.length * w) / 2;
    [...row].forEach((ch, i) => cap(ch, ch, start + i * w, 842 + r * 92, w));
  });
  cap('Backspace', 'Del', 490, 842 + 276, 75);
  cap('Shift', 'Shift', 20, 842 + 276, 78);
  cap('Space', 'space', 20, 842 + 368 - 40 + 28, 370, 56);
  cap('Enter', 'Enter', 390, 842 + 368 - 40 + 28, 175, 56);
}

// How the board's control page is open: 'beside' the 3D monitor, 'over' the page, or null
let operating = null;
const mirror = $('#mirror').getContext('2d');

let phoneQueued = false;
function repaintPhone() {
  if (phoneQueued || operating) return; // the phone is out of the picture then
  phoneQueued = true;
  requestAnimationFrame(() => { phoneQueued = false; drawPhone(); set.phoneChanged(); });
}
function light(name, ms = 140) {
  clearTimeout(lit.get(name));
  lit.set(name, setTimeout(() => { lit.delete(name); repaintPhone(); }, ms));
  repaintPhone();
}
function noteKey(key, mod) {
  if (key.ch) echo += key.ch;
  else if (key.name === 'Backspace') echo = echo.slice(0, -1);
  else if (key.name === 'Enter' || key.name === 'Esc') echo = '';
  echo = echo.slice(-40);
  light(/^[a-z0-9]$/.test(key.name) || key.name.length > 1 ? key.name : 'Shift');
  if (mod & SHIFT) light('Shift');
}

/* ── Repainting ──────────────────────────────────────── */

// The film curve, in the scene and over the stills, lifts the middle tones and washes small text out.
// Multiplying the picture by itself first takes them down by about as much, and leaves black and white alone.
function deepen(ctx) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'multiply';
  ctx.drawImage(ctx.canvas, 0, 0);
  ctx.restore();
}
let queued = false;
function repaint() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    drawMonitor();
    if (operating === 'over') { mirror.drawImage(monitor, 0, 0); return; }
    deepen(g);
    set.monitorChanged();
  });
}
// The caret blinks for a few seconds after a key, then holds still so the scene can rest
let blink = 0;
function wakeCaret() {
  pc.typedAt = performance.now();
  if (blink || calm.matches) return;
  blink = setInterval(() => {
    if (performance.now() - pc.typedAt > 6500) { clearInterval(blink); blink = 0; }
    repaint();
  }, 265);
}
let minute = clock();
setInterval(() => { if (clock() !== minute) { minute = clock(); repaint(); repaintPhone(); } }, 5000);

/* ── The firmware's command lines ────────────────────── */

function strike(mod, hid) {
  if (hid === 0x39) { pc.caps = !pc.caps; repaint(); return; }
  const key = readKey(mod, hid);
  if (!key) return;
  noteKey(key, mod);
  arrive(() => {
    wakeCaret();
    const lock = (key.name === 'Delete' && mod & CTRL && mod & ALT) || (key.name === 'l' && mod & GUI);
    if (lock && pc.place === 'desktop') go('login');
    else places[pc.place].key(key, mod);
    repaint();
  });
}
// The phone goes first, a pulse runs down the cable, and then the monitor answers
const TRAVEL = 160;
let trip = 0;
function arrive(answer) {
  if (!set.live || calm.matches || operating) { answer(); return; }
  const mine = trip;
  setTimeout(() => { if (mine === trip) answer(); }, TRAVEL);
}

const repeats = new Map();
function release(hid) { clearTimeout(repeats.get(hid)); repeats.delete(hid); }
function releaseAll() {
  [...repeats.keys()].forEach(release);
  pc.mods = 0;
  setButtons(0);
}
function setButtons(buttons) {
  const place = places[pc.place], was = pc.buttons;
  pc.buttons = buttons;
  if (buttons & 1 && !(was & 1)) (place.down || place.click)?.call(place, pc.x, pc.y);
  if (!(buttons & 1) && was & 1) place.up?.();
  if (buttons !== was) { light('pad'); wakeCaret(); repaint(); }
}
let noteTimer = 0;
function media(code) {
  const step = { 0xe9: 1, 0xea: -1 }[code], shine = { 0x6f: 1, 0x70: -1 }[code];
  if (step) { pc.volume = clamp(pc.volume + step, 0, 10); pc.muted = false; }
  if (code === 0xe2) pc.muted = !pc.muted;
  if (shine) pc.light = clamp(pc.light + shine, 1, 10);
  if (step || code === 0xe2) pc.note = { label: pc.muted ? 'Muted' : 'Volume', level: pc.muted ? 0 : pc.volume };
  else if (shine) pc.note = { label: 'Screen', level: pc.light };
  else if (code === 0xcd) pc.note = { label: 'Play or pause' };
  else return;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { pc.note = null; repaint(); }, 1400);
  repaint();
}

const commands = {
  KP: (mod, hid) => strike(parseInt(mod, 16), parseInt(hid, 16)),
  KC: (code) => {
    const at = keyFor(String.fromCharCode(parseInt(code, 16)));
    if (!at) return;
    if (at[1] <= 0x1d) pc.caps = false;
    strike(...at);
  },
  KD: (code) => {
    const hid = parseInt(code, 16);
    if (isMod(hid)) { pc.mods |= 1 << (hid - 0xe0); return; }
    release(hid);
    const again = (wait) => repeats.set(hid, setTimeout(() => { strike(pc.mods, hid); again(40); }, wait));
    strike(pc.mods, hid);
    if (hid !== 0x39) again(450);
  },
  KU: (code) => { const hid = parseInt(code, 16); if (isMod(hid)) pc.mods &= ~(1 << (hid - 0xe0)); else release(hid); },
  CL: (on) => { pc.caps = on === '1'; repaint(); },
  CC: (code) => media(parseInt(code, 16)),
  MM: (dx, dy, wheel = 0) => {
    pc.x = clamp(pc.x + (+dx || 0), 0, 1279);
    pc.y = clamp(pc.y + (+dy || 0), 0, 799);
    places[pc.place].move?.(pc.x, pc.y);
    if (+wheel) places[pc.place].wheel?.(+wheel);
    light('pad');
    repaint();
  },
  MC: (b) => { setButtons(pc.buttons | +b); setButtons(pc.buttons & ~+b); },
  MD: (b) => setButtons(pc.buttons | +b),
  MU: (b) => setButtons(pc.buttons & ~+b),
  KA: releaseAll,
  KR: releaseAll,
};

// Taps leave the board one at a time, so a pasted line is typed out rather than dropped in
const waiting = []; // { line, job }, where a job is one call to send()
let typing = 0;
function run(line) {
  const [name, ...args] = line.split(/\s+/);
  if (Object.hasOwn(commands, name)) commands[name](...args);
  return name;
}
function pump() {
  typing = 0;
  while (waiting.length) {
    const { line, job } = waiting.shift();
    const name = run(line);
    job.left--;
    if (!job.left) job.done();
    if (/^K[CP]$/.test(name) && waiting.length) { typing = setTimeout(pump, 26); return; }
  }
}
/** Forgets every key that has not reached the monitor yet. */
function dropWaiting() {
  trip++;
  for (const { job } of waiting.splice(0)) job.done();
}
const isRelease = (line) => line === 'KA' || line === 'KR';

window.espDemo = {
  /**
   * Takes one or more firmware command lines, exactly as POST /api/ev does.
   * The promise settles once they are all done, or dropped by a release.
   */
  send(lines) {
    const list = String(lines).split('\n').map((line) => line.trim()).filter(Boolean);
    // A release overtakes everything still waiting, or it could not stop a long text
    if (list.some(isRelease)) {
      dropWaiting();
      list.splice(0, list.findLastIndex(isRelease) + 1).forEach(run);
    }
    if (!list.length) return Promise.resolve();
    return new Promise((done) => {
      const job = { left: list.length, done };
      for (const line of list) waiting.push({ line, job });
      if (!typing) pump();
    });
  },
  /** Puts the monitor at 'login', 'setup', 'bios' or 'desktop'. */
  show(place) {
    if (!places[place] || place === pc.place) return;
    dropWaiting();
    go(place);
  },
  get screen() { return pc.place; },
  get pointer() { return [pc.x, pc.y]; },
  onScreen(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
const send = window.espDemo.send;
const charLines = (str) => [...str].filter(keyFor).map((ch) => 'KC ' + ch.charCodeAt(0).toString(16)).join('\n');

/* ── The set: stills at once, the live scene when it is ready ── */

const SHOTS = ['type', 'plug', 'boot', 'board', 'flash'];
const stage = $('#stage');
const themeName = () => (root.dataset.theme === 'light' ? 'day' : 'night');

// CSS matrix that lays a width × height box onto four corners (TL TR BR BL)
function solve([[x0, y0], [x1, y1], [x2, y2], [x3, y3]], width, height) {
  const ax = x1 - x2, ay = y1 - y2, bx = x3 - x2, by = y3 - y2, cx = x0 - x1 + x2 - x3, cy = y0 - y1 + y2 - y3;
  const den = ax * by - bx * ay;
  if (Math.abs(den) < 1e-6) return null;
  const p = (cx * by - bx * cy) / den, q = (ax * cy - cx * ay) / den;
  return [(x1 - x0 + p * x1) / width, (y1 - y0 + p * y1) / width, p / width, (x3 - x0 + q * x3) / height, (y3 - y0 + q * y3) / height, q / height, x0, y0, 1];
}
// The other way round: a point on the page to a point on the monitor
function unproject([a, d, p, b, e, q, c, f, i], x, y) {
  const A = a - p * x, B = b - q * x, C = c - i * x, D = d - p * y, E = e - q * y, F = f - i * y, den = A * E - B * D;
  return [(B * F - C * E) / den, (C * D - A * F) / den];
}

const set = {
  live: null, shot: 0, progress: 0, corners: null, box: null,
  frames: { type: $('.frame', stage) },

  still(shot, theme = themeName()) { return `scene/still-${shot}-${this.cut()}-${theme}.webp`; },
  cut() { return (this.box ? this.box.width / this.box.height < 0.9 : tallView.matches) ? 'tall' : 'wide'; },
  frame(shot) {
    if (!this.frames[shot]) {
      const frame = document.createElement('div');
      frame.className = 'frame';
      frame.innerHTML = '<img alt="">';
      stage.insertBefore(frame, $('#live'));
      this.frames[shot] = frame;
    }
    const frame = this.frames[shot], src = this.still(shot);
    if (frame.dataset.src !== src) {
      frame.dataset.src = src;
      const picture = $('picture', frame);
      const already = shot === 'type' && themeName() === 'night';
      if (picture && !already) picture.replaceWith($('img', picture));
      if (!picture || !already) $('img', frame).src = src;
    }
    return frame;
  },
  showStill() {
    if (this.live) return;
    const shot = SHOTS[this.shot], frame = this.frame(shot);
    $$('.frame', stage).forEach((el) => el.classList.toggle('on', el === frame));
    if (monitor.parentNode !== frame) frame.append(monitor, phone);
    const cut = this.cut(), [iw, ih] = this.corners?.sizes[cut] ?? [1, 1], W = stage.clientWidth, H = stage.clientHeight;
    const scale = Math.max(W / iw, H / ih), left = (W - iw * scale) / 2, top = (H - ih * scale) / 2;
    const spots = this.corners?.shots[shot]?.[cut];
    [[monitor, spots?.monitor], [phone, spots?.phone]].forEach(([canvas, quad]) => {
      const at = quad?.length === 4 && solve(quad.map(([x, y]) => [left + x * iw * scale, top + y * ih * scale]), canvas.width, canvas.height);
      canvas.hidden = !at;
      if (at) canvas.style.transform = `matrix3d(${at[0]},${at[1]},0,${at[2]},${at[3]},${at[4]},0,${at[5]},0,0,1,0,${at[6]},${at[7]},0,1)`;
    });
    this.quad = spots?.monitor?.map(([x, y]) => [left + x * iw * scale, top + y * ih * scale]);
  },
  monitorQuad() { return this.live ? this.live.quads().monitor : this.quad; },
  monitorChanged() { this.live?.monitorChanged(); },
  phoneChanged() { this.live?.phoneChanged(); },
  setTheme() { this.live ? this.live.setTheme(themeName()) : this.showStill(); },
  setProgress(p) {
    this.progress = p;
    // The words need less room where the monitor fills the frame
    stage.style.setProperty('--words', `${39 - 6 * Math.max(0, 1 - Math.abs(p - 2))}vw`);
    this.live?.setProgress(calm.matches ? Math.round(p) : p);
    const shot = Math.round(p);
    if (shot === this.shot) return;
    this.shot = shot;
    this.showStill();
    if (!this.live && SHOTS[shot + 1]) new Image().src = this.still(SHOTS[shot + 1]);
  },
  drop() {
    if (!this.live) return;
    try { this.live.dispose(); } catch (_) { /* the device is already gone */ }
    this.live = null;
    $('#live').classList.remove('on');
    root.classList.remove('has-live');
    repaint();
    repaintPhone();
    this.showStill();
    fitOperate();
  },
  async start() {
    try { this.corners = await (await fetch('scene/stills.json')).json(); } catch (_) { /* stills without live screens */ }
    this.showStill();
    try {
      const scene = await import(new URL('scene/scene.js', document.baseURI).href);
      if (!(await scene.supported())) return;
      const live = await scene.createScene($('#live'), { monitor, phone, theme: themeName(), reducedMotion: calm.matches, onLost: () => this.drop() });
      this.live = live;
      live.setTheme(themeName());
      live.setProgress(calm.matches ? Math.round(this.progress) : this.progress);
      repaint();
      repaintPhone();
      root.classList.add('has-live');
      $('#live').classList.add('on');
      if (document.hidden || operating === 'over') live.pause();
      fitOperate();
    } catch (error) { console.warn('ESP-KVM: showing stills instead of the live scene.', error); }
  },
};
document.addEventListener('visibilitychange', () => set.live?.[document.hidden || operating === 'over' ? 'pause' : 'resume']());

/* ── Scroll position to camera position ──────────────── */

const shots = $$('.shot');
let rests = [];
// A shot rests while its section fills the window. The camera travels in the gaps between.
function measure() {
  const view = innerHeight, slack = view * 0.06;
  rests = shots.map((el) => {
    const top = el.offsetTop;
    return [top - slack, Math.max(top, top + el.offsetHeight - view) + slack];
  });
  follow();
}
let docked = null; // { shot } while an on-screen keyboard is open
function follow() {
  if (operating) {
    set.setProgress(SHOTS.indexOf('boot'));
    return;
  }
  // Safari scrolls the page about to reach the field, which must not move the camera
  if (docked) {
    set.setProgress(docked.shot);
    return;
  }
  const y = scrollY;
  let p = 0;
  rests.forEach(([start, end], i) => {
    if (y >= start) p = i;
    const next = rests[i + 1];
    if (next && y > end && y < next[0]) p = i + (y - end) / (next[0] - end);
  });
  set.setProgress(p);
}
let scrolled = false;
addEventListener('scroll', () => {
  if (scrolled) return;
  scrolled = true;
  requestAnimationFrame(() => { scrolled = false; follow(); });
}, { passive: true });
new ResizeObserver(() => { measure(); set.showStill(); }).observe($('main'));
addEventListener('resize', () => { measure(); set.showStill(); });

/* ── Lights ──────────────────────────────────────────── */

const lights = $('#lights');
function labelLights() {
  const day = themeName() === 'day';
  $('span', lights).textContent = day ? 'Turn lights off' : 'Turn lights on';
  $('meta[name=theme-color]').content = day ? '#dfe7ec' : '#16222c';
}
lights.addEventListener('click', () => {
  root.dataset.theme = themeName() === 'day' ? 'dark' : 'light';
  try { localStorage.setItem('espkvm_docs_theme', root.dataset.theme); } catch (_) { /* private window */ }
  labelLights();
  set.setTheme();
});
// The scene loads one theme's light at first: fetch the other as soon as the button looks likely to be pressed
for (const sign of ['pointerenter', 'focus', 'touchstart']) {
  lights.addEventListener(sign, () => set.live?.warmTheme?.(themeName() === 'day' ? 'night' : 'day'), { passive: true });
}
labelLights();
$('#menu').addEventListener('click', (e) => { if (e.target.closest('a')) e.currentTarget.hidePopover(); });

/* ── The visitor's own typing ────────────────────────── */

const TIPS = {
  login: 'Any password works. It stays on this page.',
  setup: 'Arrow keys pick a language. Enter continues.',
  bios: 'Arrow keys move around. Enter changes a setting.',
  desktop: 'You\'re signed in. Your typing goes into the text editor.',
};
const FIELD_KEYS = { ArrowUp: 0x52, ArrowDown: 0x51, ArrowLeft: 0x50, ArrowRight: 0x4f, Escape: 0x29 };
const tap = (hid) => send('KP 0 ' + hid.toString(16));

// The first thing a visitor types replaces the example password
const INTRO = 'hello';
function clearIntro() {
  if (!login.demo) return;
  login.demo = false;
  dropWaiting();
  tap(0x29);
}
// The monitor says to press Enter, so pressing it signs in with the example, even halfway through
function keepIntro() {
  if (!login.demo) return;
  login.demo = false;
  dropWaiting();
  login.draft.set(INTRO);
  echo = INTRO;
}

$$('.keys-in').forEach((input) => {
  let sent = '';
  const tip = $('.tip', input.form);
  // Phone keyboards rarely report real keys, so read what changed in the field instead
  input.addEventListener('input', () => {
    clearIntro();
    const now = input.value;
    let same = 0;
    while (same < now.length && now[same] === sent[same]) same++;
    const added = now.slice(same);
    const gone = [...sent.slice(same)].filter(keyFor).length;
    if (gone) send('KP 0 2a\n'.repeat(gone));
    if (added) send(charLines(added));
    if ([...added].some((ch) => !keyFor(ch))) tip.textContent = 'The board types a US keyboard, so that character was skipped.';
    sent = now;
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Backspace' && !input.value) { clearIntro(); tap(0x2a); }
    if (!FIELD_KEYS[e.key]) return;
    clearIntro();
    tap(FIELD_KEYS[e.key]);
    // Left and Right also move the caret here, which would let the two texts drift apart
    e.preventDefault();
    if (e.key === 'Escape') input.value = sent = '';
  });
  input.form.addEventListener('submit', (e) => {
    e.preventDefault();
    keepIntro();
    tap(0x28);
    input.value = sent = '';
  });
  window.espDemo.onScreen((place) => { input.value = sent = ''; if (input.id === 'type-a') tip.textContent = TIPS[place]; });
});
// The Enter button must not take the phone keyboard away
const isTyping = () => Boolean(document.activeElement?.matches('.keys-in'));
for (const key of $$('.field .key')) {
  key.addEventListener('mousedown', (e) => { if (isTyping()) e.preventDefault(); });
  // iOS drops the focus, and the press with it, unless the touch itself is taken over
  key.addEventListener('touchend', (e) => {
    if (!isTyping() || !e.cancelable) return;
    e.preventDefault();
    key.click();
  });
}

// With an on-screen keyboard open, keep the field on top of it and the monitor above that
const CAMERA_REST_MS = 1200;
let lens = null; // how the stage is moved and scaled while docked
let scrollHome = 0; // where the page was before the keyboard opened

function enterDock(input) {
  docked = { shot: shots.findIndex((el) => el.contains(input)) };
  follow();
  // The camera may still be on its way back, so keep framing the monitor until it rests
  const until = performance.now() + CAMERA_REST_MS;
  const settle = (now) => {
    if (!docked || now > until) return;
    dock();
    requestAnimationFrame(settle);
  };
  requestAnimationFrame(settle);
}
function leaveDock() {
  docked = null;
  scrollTo({ top: scrollHome, behavior: 'instant' });
  follow();
}

function dock() {
  if (operating) return;
  const view = visualViewport, input = document.activeElement;
  const open = !!view && !!input?.matches('.keys-in') && view.scale < 1.05 && matchMedia('(pointer: coarse)').matches && innerHeight - view.height > 140;
  root.classList.toggle('docked', open);
  if (open && !docked) enterDock(input);
  if (!open && docked) leaveDock();
  $$('.typer').forEach((el) => {
    const inner = el.firstElementChild, mine = open && el.contains(input);
    if (!mine) { inner.style.transform = el.style.minHeight = ''; return; }
    if (!el.style.minHeight) el.style.minHeight = inner.offsetHeight + 'px';
    inner.style.transform = `translateY(${view.offsetTop + view.height - inner.offsetHeight}px)`;
  });
  // Frame the monitor in what is left above the field
  const quad = open && set.monitorQuad();
  lens = null;
  if (quad?.length === 4) {
    const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]);
    const left = Math.min(...xs), top = Math.min(...ys), w = Math.max(...xs) - left, h = Math.max(...ys) - top;
    const room = view.height - input.closest('.typer-in').offsetHeight;
    const by = Math.min(1.7, (view.width - 48) / w, (room - 48) / h);
    lens = { by, x: view.width / 2 - (left + w / 2) * by, y: view.offsetTop + room / 2 - (top + h / 2) * by };
  }
  if (lens) stage.style.transform = `translate(${lens.x}px, ${lens.y}px) scale(${lens.by})`;
  else stage.style.transform = open ? `translateY(${view.offsetTop}px)` : '';
}
if (window.visualViewport) ['resize', 'scroll'].forEach((type) => visualViewport.addEventListener(type, dock));
document.addEventListener('focusin', () => {
  if (!docked) scrollHome = scrollY;
  dock();
});
document.addEventListener('focusout', () => setTimeout(dock, 60));

/* ── The visitor's own mouse, when it is over the monitor ── */

function overMonitor(e) {
  if (e.target.closest?.('a, button, input, summary, .sheet > *, .turntable, .top nav, .menu')) return null;
  const quad = set.progress < 0.3 || Math.abs(set.progress - 2) < 0.3 ? set.monitorQuad() : null;
  const at = quad?.length === 4 && solve(quad, 1280, 800);
  if (!at) return null;
  const px = lens ? (e.clientX - lens.x) / lens.by : e.clientX, py = lens ? (e.clientY - lens.y) / lens.by : e.clientY;
  const [x, y] = unproject(at, px, py).map(Math.round);
  return x >= 0 && x < 1280 && y >= 0 && y < 800 ? [x, y] : null;
}
function movePointer([x, y]) {
  if (x !== pc.x || y !== pc.y) send(`MM ${x - pc.x} ${y - pc.y} 0 0`);
}
addEventListener('pointermove', (e) => {
  const at = overMonitor(e);
  root.classList.toggle('on-monitor', !!at && e.pointerType === 'mouse');
  if (at && e.pointerType === 'mouse') movePointer(at);
}, { passive: true });
addEventListener('pointerdown', (e) => {
  const at = overMonitor(e);
  if (!at || e.button) return;
  if (e.pointerType !== 'mouse') return;
  e.preventDefault();
  if (inside(...at, login.submit)) keepIntro();
  movePointer(at);
  send('MD 1');
  if (operating) return; // the control page keeps the keys
  $(set.progress < 1 ? '#type-a' : '#type-b').focus({ preventScroll: true });
});
addEventListener('mousedown', (e) => { if (overMonitor(e)) e.preventDefault(); });
addEventListener('pointerup', () => { if (pc.buttons & 1) send('MU 1'); });
addEventListener('pointercancel', () => { if (pc.buttons & 1) send('MU 1'); });
// A finger clicks on release, so scrolling past the monitor never presses anything
addEventListener('click', (e) => {
  if (e.pointerType === 'mouse' || !e.pointerType) return;
  const at = overMonitor(e);
  if (!at) return;
  if (inside(...at, login.submit)) keepIntro();
  movePointer(at);
  send('MC 1');
});

/* ── Shot 2: four places as tabs ─────────────────────── */

const placesEl = $('#places');
const panels = $$('.place', placesEl);
const tabs = document.createElement('div');
tabs.className = 'tabs';
tabs.setAttribute('role', 'tablist');
tabs.setAttribute('aria-label', 'What the monitor shows');
panels.forEach((panel) => {
  const tab = document.createElement('button');
  const { place } = panel.dataset;
  Object.assign(tab, { type: 'button', id: 'tab-' + place, textContent: $('h3', panel).textContent });
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', 'panel-' + place);
  panel.id = 'panel-' + place;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', tab.id);
  tab.addEventListener('click', () => window.espDemo.show(place));
  tabs.append(tab);
});
tabs.addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const list = [...tabs.children], next = list[(list.indexOf(document.activeElement) + step + list.length) % list.length];
  next.focus();
  next.click();
});
placesEl.prepend(tabs);
placesEl.classList.add('tabbed');
function markPlace(place) {
  panels.forEach((panel, i) => {
    const on = panel.dataset.place === place;
    panel.classList.toggle('on', on);
    tabs.children[i].setAttribute('aria-selected', String(on));
    tabs.children[i].tabIndex = on ? 0 : -1;
  });
}
window.espDemo.onScreen(markPlace);
markPlace(pc.place);

placesEl.addEventListener('click', (e) => {
  const key = e.target.closest('.key');
  if (!key) return;
  if (key.dataset.type) { clearIntro(); if (pc.place === 'login') tap(0x29); send(charLines(key.dataset.type)); }
  else if (key.dataset.send) { keepIntro(); send(key.dataset.send); }
  else circle();
});
let circling = 0;
function circle() {
  cancelAnimationFrame(circling);
  if (calm.matches) { send('MM -180 -90 0 0'); return; }
  const from = performance.now(), at = (t) => [Math.sin(t * 6.283) * 170, (Math.cos(t * 6.283) - 1) * 110];
  let last = [0, 0];
  const step = (now) => {
    const t = Math.min(1, (now - from) / 1100), eased = t * t * (3 - 2 * t), next = at(eased).map(Math.round);
    if (next[0] !== last[0] || next[1] !== last[1]) send(`MM ${next[0] - last[0]} ${next[1] - last[1]} 0 0`);
    last = next;
    if (t < 1) circling = requestAnimationFrame(step);
  };
  circling = requestAnimationFrame(step);
}

/* ── Shot 3: turn the board ──────────────────────────── */

const table = $('#turntable');
let angle = 0, grip = null;
function turn(dx, dy) {
  set.live?.turnBoard(dx, dy);
  angle = (angle + dx * 0.5 + 720) % 360;
  const now = Math.round(angle);
  table.setAttribute('aria-valuenow', now);
  table.setAttribute('aria-valuetext', now < 45 || now >= 315 ? 'Front' : now < 135 ? 'Right side' : now < 225 ? 'Back' : 'Left side');
}
// Buttons and keys turn it a step at a time, eased so the eye can follow
function nudge(dx, dy) {
  const steps = calm.matches ? 1 : 12;
  let left = steps;
  const step = () => { turn(dx / steps, dy / steps); if (--left) requestAnimationFrame(step); };
  step();
}
table.addEventListener('pointerdown', (e) => {
  if (grip || e.button) return;
  grip = { id: e.pointerId, x: e.clientX, y: e.clientY };
  table.setPointerCapture(e.pointerId);
  table.classList.add('held');
});
table.addEventListener('pointermove', (e) => {
  if (grip?.id !== e.pointerId) return;
  turn(e.clientX - grip.x, e.clientY - grip.y);
  grip.x = e.clientX;
  grip.y = e.clientY;
});
['pointerup', 'pointercancel'].forEach((type) => table.addEventListener(type, (e) => {
  if (grip?.id !== e.pointerId) return;
  grip = null;
  table.classList.remove('held');
}));
table.addEventListener('keydown', (e) => {
  const by = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -40], ArrowDown: [0, 40] }[e.key];
  if (!by) return;
  e.preventDefault();
  nudge(...by);
});
$$('[data-turn]').forEach((button) => button.addEventListener('click', () => nudge(button.dataset.turn * 90, 0)));

/* ── The board's own control page ────────────────────── */

const operate = $('#operate');
const appBox = $('#operate-app');
const besideFits = matchMedia('(min-width: 900px) and (min-height: 500px) and (min-aspect-ratio: 9/10)');
const PANEL_END = 414; // px from the left edge that the panel and its margin take
const HEADER = 64;
const TIGHT = 700; // px of free height under which the monitor and the bar share a row
let opener = null;
let readingAt = 0; // the app can scroll the hidden page when it brings a field into view

// Where the monitor sits in the 'boot' shot, as fractions of the still. The cameras are fixed.
const MONITOR = {
  wide: { x: 0.7, y: 0.485, width: 0.6, height: 0.64, aspect: 1.6 },
  tall: { x: 0.505, y: 0.3, width: 0.556, height: 0.32, aspect: 0.85 },
};
/** A box for the stage that puts the whole monitor in the space the panel leaves free. */
function stageBox(width, height) {
  const room = width - PANEL_END - 24, middle = PANEL_END + (width - PANEL_END) / 2;
  const clear = height - HEADER - 24, centre = HEADER + (height - HEADER) / 2;
  const fit = ({ x, y, width: w, height: h, aspect }) => {
    const across = Math.min(room / w, (clear / h) * aspect), down = across / aspect;
    return {
      width: across, height: down,
      x: Math.max(middle - across * x, width - across),
      y: Math.max(Math.min(centre - down * y, 0), height - down),
    };
  };
  const wide = fit(onStill('wide') ?? MONITOR.wide);
  // In a narrow space the wide shot would not reach the bottom of the window
  return wide.height >= height ? wide : fit(onStill('tall') ?? MONITOR.tall);
}
const BEZEL = 1.1; // the monitor's frame, on top of its screen
/** The same fractions read off a still, which is cropped where the live camera reframes. */
function onStill(cut) {
  const screen = set.live ? null : set.corners?.shots.boot?.[cut]?.monitor;
  if (screen?.length !== 4) return null;
  const xs = screen.map(([x]) => x), ys = screen.map(([, y]) => y), [iw, ih] = set.corners.sizes[cut];
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  return { x: (left + right) / 2, y: (top + bottom) / 2, width: Math.min(1, (right - left) * BEZEL), height: (bottom - top) * BEZEL, aspect: iw / ih };
}
function setBox(box) {
  const was = set.box, sameShot = set.shot === SHOTS.indexOf('boot');
  const sizeOf = (b) => b || { width: innerWidth, height: innerHeight, x: 0, y: 0 };
  const from = sizeOf(was), to = sizeOf(box);
  set.box = box;
  Object.assign(stage.style, box
    ? { width: `${box.width}px`, height: `${box.height}px`, transform: `translate(${box.x}px, ${box.y}px)` }
    : { width: '', height: '', transform: '' });
  // The narrow framing starts partway across, behind the panel, so its edge is faded out
  stage.classList.toggle('part', Boolean(box && box.x > 0));
  lens = box && { by: 1, x: box.x, y: box.y };
  set.showStill();
  if (calm.matches || !sameShot) return;
  // Glide there from where the same picture was, rather than jump
  const by = Math.max(from.width, from.height * 1.6) / Math.max(to.width, to.height * 1.6);
  const x = from.x + (from.width - to.width * by) / 2, y = from.y + (from.height - to.height * by) / 2;
  stage.animate(
    [{ transform: `translate(${x}px, ${y}px) scale(${by})` }, { transform: `translate(${to.x}px, ${to.y}px)` }],
    { duration: 420, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
  );
}
/** Fits the panel, and the monitor beside it, to what an on-screen keyboard leaves free. */
function fitOperate() {
  if (!operating) return;
  const view = window.visualViewport;
  if (view && view.scale > 1.05) return;
  const top = view?.offsetTop ?? 0, height = view?.height ?? innerHeight;
  operate.style.setProperty('--see-top', `${top}px`);
  operate.style.setProperty('--see-height', `${height}px`);
  operate.classList.toggle('tight', operating === 'over' && height < TIGHT);
  if (operating !== 'beside') return;
  const box = stageBox(innerWidth, height);
  box.y += top;
  if (JSON.stringify(box) !== JSON.stringify(set.box)) setBox(box);
}

// Asking for the page early lets the browser have it ready when the button is pressed
let isWarm = false;
function warmApp() {
  if (isWarm) return;
  isWarm = true;
  fetch('app/').catch(() => { isWarm = false; });
}
function loadApp() {
  if ($('iframe', appBox)) return;
  const frame = document.createElement('iframe');
  frame.title = 'ESP-KVM controls';
  frame.src = 'app/';
  frame.addEventListener('load', () => appBox.classList.add('ready'));
  appBox.append(frame);
}
// Full screen it looks like a page of its own, so the phone's Back button must close it
let hasEntry = false;
if (history.state?.operate) history.replaceState(null, '');
addEventListener('popstate', () => { if (hasEntry && !history.state?.operate) { hasEntry = false; closeOperate(); } });

function enterMode(mode) {
  operating = mode;
  if (mode === 'over' && !hasEntry) { history.pushState({ operate: true }, ''); hasEntry = true; }
  operate.classList.toggle('beside', mode === 'beside');
  operate.classList.toggle('over', mode === 'over');
  fitOperate();
  if (mode === 'over') {
    if (set.box) setBox(null);
    set.live?.pause();
    operate.showModal();
  } else {
    set.live?.resume();
    operate.show();
  }
  repaint();
}
function openOperate(button) {
  if (operating) return;
  opener = button;
  readingAt = scrollY;
  clearIntro();
  document.activeElement?.blur();
  $('main').inert = true;
  root.classList.add('operating');
  enterMode(besideFits.matches ? 'beside' : 'over');
  follow();
  loadApp();
}
function closeOperate() {
  if (!operating) return;
  operating = null;
  operate.close();
  send('KA'); // nothing stays held down
  root.classList.remove('operating');
  $('main').inert = false;
  scrollTo({ top: readingAt, behavior: 'instant' });
  if (set.box) setBox(null);
  if (!document.hidden) set.live?.resume();
  follow();
  repaint();
  repaintPhone();
  opener?.focus({ preventScroll: true });
  if (hasEntry) { hasEntry = false; history.back(); }
}
for (const button of $$('[data-operate]')) {
  button.addEventListener('click', () => openOperate(button));
  for (const type of ['pointerenter', 'focus', 'touchstart']) button.addEventListener(type, warmApp, { passive: true });
}
$('#operate-close').addEventListener('click', closeOperate);
operate.addEventListener('cancel', (e) => { e.preventDefault(); closeOperate(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || operating !== 'beside') return;
  e.preventDefault();
  closeOperate();
});
// The header stays in reach beside the panel. Its links lead to words the panel hides.
$('.top').addEventListener('click', (e) => {
  if (!e.target.closest('a[href^="#"]')) return;
  // Going back now would undo the link, so the extra entry stays
  if (hasEntry) { hasEntry = false; history.replaceState(null, ''); }
  closeOperate();
});
besideFits.addEventListener('change', () => {
  if (!operating) return;
  operate.close();
  enterMode(besideFits.matches ? 'beside' : 'over');
});
addEventListener('resize', fitOperate);
if (window.visualViewport) for (const type of ['resize', 'scroll']) visualViewport.addEventListener(type, fitOperate);

/* ── The installer, fetched when a visitor gets near it ─ */

const FLASHER = 'esp-web-install-button';
const FLASHER_WAIT_MS = 15_000;
const installButton = $(`${FLASHER} button`);
let flasher = null, flasherTries = 0;
/** Resolves to whether the installer is ready to use. */
function loadFlasher() {
  if (!root.classList.contains('can-flash')) return Promise.resolve(false);
  if (flasher) return flasher;
  root.classList.remove('flasher-failed');
  // Browsers may remember a failed import, so another try needs another address
  const url = new URL(`flasher/install-button.js${flasherTries ? `?try=${flasherTries}` : ''}`, document.baseURI);
  const late = new Promise((resolve) => { setTimeout(resolve, FLASHER_WAIT_MS); });
  flasher = Promise.race([import(url.href).catch(() => {}), late]).then(() => {
    const isReady = Boolean(customElements.get(FLASHER));
    if (!isReady) { flasher = null; flasherTries++; root.classList.add('flasher-failed'); }
    return isReady;
  });
  return flasher;
}
customElements.whenDefined(FLASHER).then(() => root.classList.remove('flasher-failed'));
for (const link of $$('a[href="#flash"]')) {
  for (const type of ['pointerenter', 'focus', 'touchstart']) link.addEventListener(type, loadFlasher, { passive: true });
}
const nearFlash = new IntersectionObserver((seen) => {
  if (!seen.some((entry) => entry.isIntersecting)) return;
  nearFlash.disconnect();
  loadFlasher();
}, { rootMargin: '100% 0px' });
nearFlash.observe($('#flash'));
$('#flash-again').addEventListener('click', loadFlasher);
installButton.addEventListener('click', async () => {
  if (customElements.get(FLASHER) || installButton.ariaBusy) return;
  const label = installButton.textContent;
  installButton.ariaBusy = 'true';
  installButton.textContent = 'Loading the installer';
  const isReady = await loadFlasher();
  installButton.ariaBusy = null;
  installButton.textContent = label;
  // The browser opens its list of boards only soon after a press
  if (isReady && navigator.userActivation?.isActive) installButton.click();
});

/* ── Copying and sharing ─────────────────────────────── */

function announce(message) {
  const live = $(operating ? '#operate-announce' : '#announce'); // an open dialog silences the page
  live.textContent = '';
  requestAnimationFrame(() => { live.textContent = message; });
}
async function copy(value, button) {
  if (button.dataset.was) return;
  let done = true;
  try { await navigator.clipboard.writeText(value); } catch (_) { done = false; }
  button.style.minWidth = button.offsetWidth + 'px';
  button.dataset.was = button.textContent;
  button.textContent = done ? 'Copied' : 'Can\'t copy';
  announce(done ? 'Copied ' + value : 'Copying is blocked in this browser. The value is ' + value);
  setTimeout(() => { button.textContent = button.dataset.was; delete button.dataset.was; button.style.minWidth = ''; }, 1400);
}
const pageLink = $('link[rel=canonical]').href;
$$('.copy').forEach((button) => button.addEventListener('click', () => copy(button.dataset.copy, button)));
$('#copy-link').addEventListener('click', (e) => copy(pageLink, e.currentTarget));
$('#share').addEventListener('click', (e) => {
  const button = e.currentTarget;
  if (!navigator.share) { copy(pageLink, button); return; }
  navigator.share({ title: document.title, text: 'Flash an ESP32-S3 board into a USB keyboard you type on from your phone', url: pageLink }).catch(() => { /* closed */ });
});

/* ── Start ───────────────────────────────────────────── */

drawMonitor();
drawPhone();
measure();
// Canvas text needs the faces loaded by hand
Promise.all([document.fonts.load(`600 20px ${SANS}`), document.fonts.load(`500 20px ${MONO}`)]).then(() => { repaint(); repaintPhone(); }, () => {});
set.start().then(() => {
  // Show the idea once: a short password arrives on the login screen, unless the visitor got there first
  setTimeout(() => {
    if (pc.place !== 'login' || login.draft.value || document.activeElement?.matches('.keys-in') || set.progress > 0.5) return;
    login.demo = true;
    if (calm.matches) { login.draft.set(INTRO); echo = INTRO; repaint(); repaintPhone(); return; }
    [...INTRO].forEach((ch, i) => setTimeout(() => { if (login.demo) send(charLines(ch)); }, i * 170));
  }, calm.matches ? 0 : 900);
});
})();
