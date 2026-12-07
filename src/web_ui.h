#pragma once
#include <pgmspace.h>

static const char kWebUiHtml[] PROGMEM = R"HTML(<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>ESP-KVM</title>
<style>
  :root {
    --bg:#090c10; --panel:#11161d; --panel2:#161d26; --bdr:#242c37; --bdr2:#334052;
    --txt:#edf2f7; --muted:#8b97a8; --acc:#3b82f6; --acc2:#2563eb;
    --ok:#22c55e; --warn:#f59e0b; --err:#ef4444;
    --key:#1b232e; --key-top:#232d3b; --key-bdr:#2e3a4b;
  }
  * { box-sizing:border-box; -webkit-tap-highlight-color:transparent; }
  html, body { margin:0; padding:0; background:var(--bg); color:var(--txt); font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif; }
  body { max-width:800px; margin:0 auto; padding:10px 12px 28px; }

  .topbar {
    position:sticky; top:0; z-index:20; background:rgba(9,12,16,.88); backdrop-filter:blur(12px);
    -webkit-backdrop-filter:blur(12px); border-bottom:1px solid var(--bdr);
    margin:-10px -12px 12px; padding:10px 12px;
    display:flex; align-items:center; justify-content:space-between; gap:8px;
  }
  .brand { display:flex; align-items:center; gap:7px; font-weight:700; font-size:15px; letter-spacing:-.01em; flex-wrap:wrap; }
  .dot { width:9px; height:9px; border-radius:50%; background:var(--warn); box-shadow:0 0 8px var(--warn); flex-shrink:0; }
  .dot.ok { background:var(--ok); box-shadow:0 0 8px var(--ok); }
  .badge {
    font-size:11px; font-weight:600; padding:2.5px 7px; border-radius:999px;
    background:var(--panel2); border:1px solid var(--bdr); color:var(--muted);
  }
  .badge.ok { color:#86efac; border-color:rgba(34,197,94,.35); background:rgba(34,197,94,.1); }
  .badge.caps { color:#fde047; border-color:rgba(250,204,21,.4); background:rgba(250,204,21,.12); }
  .badge.awake { color:#93c5fd; border-color:rgba(59,130,246,.45); background:rgba(59,130,246,.14); }

  .tabs {
    display:grid; grid-template-columns:repeat(5,1fr); gap:4px;
    background:var(--panel); border:1px solid var(--bdr); border-radius:12px; padding:4px; margin-bottom:12px;
  }
  .tab {
    background:transparent; border:none; color:var(--muted); font-size:12.5px; font-weight:600;
    padding:8px 4px; border-radius:9px; cursor:pointer; transition:all .15s ease;
  }
  .tab.active { background:var(--panel2); color:var(--txt); box-shadow:0 1px 3px rgba(0,0,0,.4), inset 0 1px 0 rgba(255,255,255,.06); }
  .pane { display:none; }
  .pane.active { display:block; }

  .card {
    background:var(--panel); border:1px solid var(--bdr); border-radius:14px;
    padding:12px; margin-bottom:10px;
  }
  .card-hd {
    display:flex; align-items:center; justify-content:space-between; gap:8px;
    font-size:12px; font-weight:600; color:var(--muted); margin-bottom:8px; flex-wrap:wrap;
  }

  #capture {
    width:100%; height:82px; background:#070a0e; color:var(--txt);
    border:1.5px solid var(--bdr2); border-radius:12px; padding:12px 14px;
    font-size:15px; line-height:1.4; outline:none; resize:none; display:block;
    transition:border-color .15s, box-shadow .15s, background .15s;
  }
  #capture::placeholder { color:#64748b; }
  #capture:focus { border-color:var(--acc); background:#080d16; box-shadow:0 0 0 3px rgba(59,130,246,.22); }
  .hud { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:8px; min-height:24px; flex-wrap:wrap; }
  .hud-keys { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
  .kchip {
    font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; font-weight:700;
    padding:3px 7px; border-radius:6px; background:rgba(59,130,246,.18);
    border:1px solid rgba(59,130,246,.45); color:#93c5fd;
  }
  .hud-msg { font-size:11px; color:var(--muted); font-family:ui-monospace,monospace; }

  button { font-family:inherit; }
  .key {
    background:linear-gradient(180deg, var(--key-top), var(--key));
    color:var(--txt); border:1px solid var(--key-bdr); border-radius:9px;
    padding:9px 10px; font-size:12.5px; font-weight:600; cursor:pointer; user-select:none;
    box-shadow:0 2px 0 #06080b, inset 0 1px 0 rgba(255,255,255,.06);
    transition:transform .06s, background .1s, border-color .1s;
    display:inline-flex; align-items:center; justify-content:center; gap:4px;
  }
  .key:active { transform:translateY(1.5px); box-shadow:0 0 0 #06080b; }
  .key.primary { background:linear-gradient(180deg, #3b82f6, #2563eb); border-color:#60a5fa; color:#fff; }
  .key.danger { background:linear-gradient(180deg, #4c1d24, #361318); border-color:#991b1b; color:#fca5a5; }
  .key.ok-btn { background:linear-gradient(180deg, #16a34a, #15803d); border-color:#4ade80; color:#fff; }
  .key.sm { padding:6px 10px; font-size:11.5px; border-radius:8px; }
  .key.mod.on { background:linear-gradient(180deg, #2563eb, #1d4ed8); border-color:#60a5fa; color:#fff; box-shadow:0 0 0 2px rgba(59,130,246,.3); }
  .key.lock-on { background:linear-gradient(180deg, #d97706, #b45309); border-color:#fbbf24; color:#fff; }

  .row { display:flex; flex-wrap:wrap; gap:6px; }
  .mod-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:6px; }
  .core-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:6px; margin-top:6px; }
  .sc-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(86px, 1fr)); gap:6px; }
  .fn-grid { display:grid; grid-template-columns:repeat(6, 1fr); gap:6px; }
  .media-grid { display:grid; grid-template-columns:repeat(8, 1fr); gap:5px; }

  .seg { display:inline-flex; background:#090c10; border:1px solid var(--bdr); border-radius:8px; padding:2px; gap:2px; }
  .seg button {
    border:none; background:transparent; color:var(--muted); font-size:11.5px; font-weight:600;
    padding:4px 9px; border-radius:6px; cursor:pointer;
  }
  .seg button.on { background:var(--panel2); color:var(--txt); }

  .arrows-wrap { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-top:10px; padding-top:10px; border-top:1px solid var(--bdr); }
  .arrows { display:grid; grid-template-columns:repeat(3,46px); grid-template-rows:repeat(2,36px); gap:5px; }
  .arrows .up { grid-column:2; grid-row:1; }
  .arrows .left { grid-column:1; grid-row:2; }
  .arrows .down { grid-column:2; grid-row:2; }
  .arrows .right { grid-column:3; grid-row:2; }

  #pad {
    width:100%; height:230px; border-radius:12px; border:1.5px solid var(--bdr2);
    background-color:#070a0e;
    background-image:radial-gradient(rgba(148,163,184,.16) 1px, transparent 1px);
    background-size:18px 18px;
    touch-action:none; display:flex; flex-direction:column; align-items:center; justify-content:center;
    color:var(--muted); font-size:13px; text-align:center; padding:12px; user-select:none;
  }
  #pad.active { border-color:var(--acc); }
  .pad-btns { display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px; margin-top:8px; }
  .slider-row { display:flex; align-items:center; gap:10px; margin-top:10px; font-size:12px; color:var(--muted); }
  .slider-row input[type=range] { flex:1; accent-color:var(--acc); }

  textarea.mono {
    width:100%; min-height:120px; background:#070a0e; color:var(--txt);
    border:1.5px solid var(--bdr2); border-radius:10px; padding:10px 12px;
    font-size:13.5px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; outline:none;
  }
  textarea.mono:focus { border-color:var(--acc); box-shadow:0 0 0 3px rgba(59,130,246,.2); }

  details.fold { margin-top:10px; }
  details.fold summary { cursor:pointer; font-size:12px; font-weight:600; color:var(--muted); user-select:none; padding:4px 0; }
  details.fold[open] summary { margin-bottom:8px; color:var(--txt); }

  .prog { width:100%; height:6px; background:#070a0e; border-radius:999px; overflow:hidden; margin-top:8px; display:none; }
  .prog-bar { height:100%; width:0%; background:var(--acc); transition:width .1s; }
  .list { display:flex; flex-direction:column; gap:6px; margin-top:6px; }
  .item {
    display:flex; align-items:center; justify-content:space-between; gap:8px;
    background:#0b0f15; border:1px solid var(--bdr); border-radius:9px; padding:8px 10px;
  }
  .item-meta { min-width:0; flex:1; }
  .item-name { font-size:13px; font-weight:600; }
  .item-sub { font-size:11px; color:var(--muted); font-family:ui-monospace,monospace; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

  input[type=text], input[type=password], input[type=file] {
    width:100%; background:#070a0e; color:var(--txt); border:1px solid var(--bdr2);
    border-radius:9px; padding:9px 11px; font-size:14px; margin-bottom:7px; outline:none;
  }
  input[type=text]:focus, input[type=password]:focus { border-color:var(--acc); }
  .kv { display:grid; grid-template-columns:110px 1fr; gap:6px 10px; font-size:12.5px; }
  .kv .k { color:var(--muted); }
  .kv .v { font-family:ui-monospace,monospace; word-break:break-all; }
  .hint { font-size:12px; color:var(--muted); line-height:1.45; }
  .warn-box {
    background:rgba(245,158,11,.1); border:1px solid rgba(245,158,11,.35); color:#fde68a;
    border-radius:10px; padding:8px 10px; font-size:12px; margin-bottom:10px; display:none;
  }

  #toast {
    position:fixed; left:50%; bottom:18px; transform:translateX(-50%) translateY(20px);
    background:#1e293b; color:#f8fafc; border:1px solid var(--bdr2);
    padding:8px 14px; border-radius:999px; font-size:12.5px; font-weight:600;
    opacity:0; pointer-events:none; transition:opacity .18s, transform .18s; z-index:50;
    box-shadow:0 8px 24px rgba(0,0,0,.45);
  }
  #toast.show { opacity:1; transform:translateX(-50%) translateY(0); }

  @media (max-width:520px) {
    .tab { font-size:11.5px; padding:7px 2px; }
    .fn-grid { grid-template-columns:repeat(4, 1fr); }
    .sc-grid { grid-template-columns:repeat(3, 1fr); }
    .media-grid { grid-template-columns:repeat(4, 1fr); }
  }
</style>
</head>
<body>

<div class="topbar">
  <div class="brand">
    <span id="usbDot" class="dot"></span>
    <span>ESP-KVM</span>
    <span id="usbBadge" class="badge">USB...</span>
    <span id="capsBadge" class="badge caps" style="display:none">CAPS</span>
    <span id="awakeBadge" class="badge awake" style="display:none">AWAKE</span>
    <span id="latBadge" class="badge" style="display:none">--ms</span>
  </div>
  <button type="button" class="key danger sm" onclick="releaseAll()" title="Release all held keys and mouse buttons">Release</button>
</div>

<div class="tabs" role="tablist">
  <button type="button" class="tab active" data-tab="kbd" onclick="switchTab('kbd')">Keyboard</button>
  <button type="button" class="tab" data-tab="pad" onclick="switchTab('pad')">Trackpad</button>
  <button type="button" class="tab" data-tab="paste" onclick="switchTab('paste')">Paste</button>
  <button type="button" class="tab" data-tab="macro" onclick="switchTab('macro')">Macros</button>
  <button type="button" class="tab" data-tab="cfg" onclick="switchTab('cfg')">Settings</button>
</div>

<!-- KEYBOARD TAB -->
<section id="pane-kbd" class="pane active">
  <div class="card">
    <div class="card-hd">
      <span id="armLabel">Tap or click below to capture keyboard</span>
      <span id="netChip" style="font-family:ui-monospace,monospace;">192.168.4.1</span>
    </div>
    <textarea id="capture" rows="2" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
      placeholder="Click here and type with your MacBook, PC, or iPad keyboard..."></textarea>
    <div class="hud">
      <div class="hud-keys" id="hudKeys"><span class="hud-msg">Idle</span></div>
      <div class="hud-msg" id="hudLast"></div>
    </div>
  </div>

  <div class="card">
    <div class="card-hd">
      <span>Modifiers &amp; Core Keys</span>
      <span class="hint" style="margin:0;">Tap modifier to arm next key</span>
    </div>
    <div class="mod-grid">
      <button type="button" class="key mod" data-mod="0x08" onclick="toggleMod(this)" id="btnModGui">⌘ Cmd</button>
      <button type="button" class="key mod" data-mod="0x04" onclick="toggleMod(this)" id="btnModAlt">⌥ Opt</button>
      <button type="button" class="key mod" data-mod="0x01" onclick="toggleMod(this)">⌃ Ctrl</button>
      <button type="button" class="key mod" data-mod="0x02" onclick="toggleMod(this)">⇧ Shift</button>
    </div>
    <div class="core-grid">
      <button type="button" class="key" onclick="tap(0,0x29,'Esc')">Esc</button>
      <button type="button" class="key" onclick="tap(0,0x2B,'Tab')">Tab ⇥</button>
      <button type="button" class="key" onclick="tap(0,0x2A,'Back')">⌫ Back</button>
      <button type="button" class="key primary" onclick="tap(0,0x28,'Return')">Return ↵</button>
    </div>
  </div>

  <div class="card">
    <div class="card-hd">
      <span>Shortcuts &amp; Navigation</span>
      <div class="seg" id="osSeg">
        <button type="button" data-os="mac" onclick="setOs('mac')">Mac</button>
        <button type="button" data-os="win" onclick="setOs('win')">Win / Linux</button>
        <button type="button" data-os="bios" onclick="setOs('bios')">BIOS / Fn</button>
      </div>
    </div>
    <div id="scContainer"></div>

    <div class="arrows-wrap">
      <div class="arrows">
        <button type="button" class="key up" onclick="tap(0,0x52,'Up')">↑</button>
        <button type="button" class="key left" onclick="tap(0,0x50,'Left')">←</button>
        <button type="button" class="key down" onclick="tap(0,0x51,'Down')">↓</button>
        <button type="button" class="key right" onclick="tap(0,0x4F,'Right')">→</button>
      </div>
      <div class="row" style="flex:1; justify-content:flex-end;">
        <button type="button" class="key sm" onclick="tap(0,0x2C,'Space')">Space</button>
        <button type="button" class="key sm" onclick="tap(0,0x4C,'Del')">Fwd Del</button>
        <button type="button" class="key sm" onclick="tap(0,0x39,'Caps')">Caps</button>
        <button type="button" class="key sm" onclick="tap(0,0x4A,'Home')">Home</button>
        <button type="button" class="key sm" onclick="tap(0,0x4D,'End')">End</button>
      </div>
    </div>
  </div>

  <div class="card">
    <div class="card-hd"><span>Media &amp; Brightness</span></div>
    <div class="media-grid">
      <button type="button" class="key sm" onclick="media(0x00B6,'Prev')" title="Previous">⏮</button>
      <button type="button" class="key sm" onclick="media(0x00CD,'Play/Pause')" title="Play/Pause">⏯</button>
      <button type="button" class="key sm" onclick="media(0x00B5,'Next')" title="Next">⏭</button>
      <button type="button" class="key sm" onclick="media(0x00E2,'Mute')" title="Mute">🔇</button>
      <button type="button" class="key sm" onclick="media(0x00EA,'Vol-')" title="Volume Down">🔉</button>
      <button type="button" class="key sm" onclick="media(0x00E9,'Vol+')" title="Volume Up">🔊</button>
      <button type="button" class="key sm" onclick="media(0x0070,'Bright-')" title="Brightness Down">☀-</button>
      <button type="button" class="key sm" onclick="media(0x006F,'Bright+')" title="Brightness Up">☀+</button>
    </div>
  </div>
</section>

<!-- TRACKPAD TAB -->
<section id="pane-pad" class="pane">
  <div class="card">
    <div class="card-hd">
      <span>Touchpad</span>
      <span>1-finger drag · tap=click · 2-finger tap=right · 2-finger drag=scroll</span>
    </div>
    <div id="pad">
      <div style="font-weight:600;color:var(--txt);margin-bottom:4px;">Move Cursor Here</div>
      <div style="font-size:11.5px;">Works with mouse, trackpad, or touchscreen</div>
    </div>
    <div class="pad-btns">
      <button type="button" class="key" onclick="sendEv('MC 1')">Left Click</button>
      <button type="button" class="key" id="dragLockBtn" onclick="toggleDragLock()">Drag Lock: Off</button>
      <button type="button" class="key" onclick="sendEv('MC 2')">Right Click</button>
    </div>
    <div class="row" style="margin-top:8px;">
      <button type="button" class="key sm" style="flex:1" onclick="sendEv('MM 0 0 4 0')">Scroll Up ↑</button>
      <button type="button" class="key sm" style="flex:1" onclick="sendEv('MM 0 0 -4 0')">Scroll Down ↓</button>
      <button type="button" class="key sm" style="flex:1" onclick="sendEv('MC 4')">Middle Click</button>
    </div>
    <div class="slider-row">
      <span>Speed</span>
      <input type="range" id="sensSlider" min="0.5" max="3.0" step="0.1" value="1.6" oninput="setSens(this.value)">
      <span id="sensVal" style="min-width:34px;text-align:right;font-family:ui-monospace,monospace;">1.6x</span>
    </div>
  </div>

  <div class="card">
    <div class="card-hd">
      <span>Keep-Awake Mouse Jiggler (On-Chip)</span>
      <span id="jiggleInfo" style="font-family:ui-monospace,monospace;">OFF</span>
    </div>
    <div class="row" style="align-items:center; justify-content:space-between;">
      <div class="seg" id="jigSeg">
        <button type="button" data-sec="15" onclick="setJiggleInterval(15)">15s</button>
        <button type="button" data-sec="30" onclick="setJiggleInterval(30)">30s</button>
        <button type="button" data-sec="60" onclick="setJiggleInterval(60)">60s</button>
      </div>
      <button type="button" class="key sm" id="jiggleBtn" onclick="toggleJiggle()">Enable Keep-Awake</button>
    </div>
    <div class="hint" style="margin-top:8px;">
      Sends an invisible +1/-1 px nudge on-chip even after you close this page. Short-press the board's physical <b>BOOT</b> button to toggle anytime.
    </div>
  </div>
</section>

<!-- PASTE TAB -->
<section id="pane-paste" class="pane">
  <div class="card">
    <div class="card-hd">
      <span>Paste &amp; Type Text</span>
      <span id="charCount">0 chars</span>
    </div>
    <textarea id="paste" class="mono" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
      placeholder="Paste Wi-Fi password, Apple ID, email, or command..." oninput="updateCharCount()"></textarea>
    <div class="row" style="margin-top:10px; align-items:center; justify-content:space-between;">
      <div class="seg" id="spdSeg">
        <button type="button" data-ms="6" onclick="setSpeed(6)">Fast</button>
        <button type="button" data-ms="12" onclick="setSpeed(12)">Normal</button>
        <button type="button" data-ms="28" onclick="setSpeed(28)">Safe / BIOS</button>
      </div>
      <div class="row">
        <button type="button" class="key sm" onclick="clearPaste()">Clear</button>
        <button type="button" class="key danger sm" id="cancelTypeBtn" style="display:none" onclick="cancelType()">Stop</button>
        <button type="button" class="key primary" onclick="sendPaste(false)">Type Text</button>
        <button type="button" class="key primary" onclick="sendPaste(true)">Type + ↵</button>
      </div>
    </div>
    <div class="prog" id="progWrap"><div class="prog-bar" id="progBar"></div></div>
  </div>

  <div class="card">
    <div class="card-hd"><span>Quick Snippets (saved in this browser)</span></div>
    <div class="list" id="snipList"></div>
    <details class="fold" id="snipAdd">
      <summary>+ Save current Paste box as a snippet</summary>
      <div class="row">
        <input type="text" id="snipName" placeholder="Label (e.g. Wi-Fi Pass, Apple ID)" style="flex:1;min-width:140px;margin:0;">
        <button type="button" class="key sm primary" onclick="saveSnippet()">Save</button>
      </div>
    </details>
  </div>
</section>

<!-- MACROS TAB -->
<section id="pane-macro" class="pane">
  <div class="card">
    <div class="card-hd"><span>Quick Setup Recipes</span></div>
    <div class="row">
      <button type="button" class="key sm" onclick="loadPreset('macTerm')">Mac: Open Terminal</button>
      <button type="button" class="key sm" onclick="loadPreset('macSsh')">Mac: Show IP &amp; SSH</button>
      <button type="button" class="key sm" onclick="loadPreset('winPs')">Win: Open PowerShell</button>
      <button type="button" class="key sm" onclick="loadPreset('biosF2')">BIOS: Spam F2/Del</button>
    </div>
  </div>

  <div class="card">
    <div class="card-hd">
      <span>Macro Script Runner</span>
      <span id="macroStatus" style="font-family:ui-monospace,monospace;">Ready</span>
    </div>
    <textarea id="macroSrc" class="mono" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
      placeholder="KEY GUI SPACE&#10;DELAY 500&#10;STRINGLN terminal&#10;DELAY 900&#10;STRINGLN ipconfig getifaddr en0"></textarea>
    <div class="row" style="margin-top:8px; justify-content:space-between; align-items:center;">
      <div class="hint" style="margin:0;">Commands: <code>STRING</code> <code>STRINGLN</code> <code>DELAY ms</code> <code>KEY MOD+KEY</code> <code>ENTER</code> <code>ESC</code> <code>F1-F12</code> <code>REPEAT N</code></div>
      <div class="row">
        <button type="button" class="key danger sm" id="stopMacroBtn" style="display:none" onclick="stopMacro()">Stop</button>
        <button type="button" class="key primary" onclick="runMacro()">Run Macro</button>
      </div>
    </div>
    <details class="fold" id="macroSaveFold">
      <summary>+ Save this macro locally</summary>
      <div class="row">
        <input type="text" id="macroName" placeholder="Macro name" style="flex:1;min-width:140px;margin:0;">
        <button type="button" class="key sm primary" onclick="saveMacro()">Save</button>
      </div>
    </details>
    <div class="list" id="macroList" style="margin-top:8px;"></div>
  </div>
</section>

<!-- SETTINGS TAB -->
<section id="pane-cfg" class="pane">
  <div id="defaultPassWarn" class="warn-box">
    Using default hotspot password (<code>12345678</code>). Consider changing it below if leaving ESP-KVM plugged in permanently.
  </div>

  <div class="card">
    <div class="card-hd"><span>Device Status</span><span id="stVer" style="font-family:ui-monospace,monospace;">v1.0.0</span></div>
    <div class="kv">
      <div class="k">USB HID</div><div class="v" id="stUsb">--</div>
      <div class="k">Hotspot AP</div><div class="v" id="stAp">ESP-KVM (192.168.4.1)</div>
      <div class="k">Home Wi-Fi</div><div class="v" id="stSta">Not connected</div>
      <div class="k">mDNS URL</div><div class="v">http://esp-kvm.local</div>
      <div class="k">AP Clients</div><div class="v" id="stClients">0</div>
      <div class="k">Free Heap</div><div class="v" id="stHeap">--</div>
    </div>
  </div>

  <div class="card">
    <div class="card-hd"><span>Home Wi-Fi (2.4 GHz, Optional)</span></div>
    <div class="hint" style="margin-bottom:8px;">
      Connect to your home Wi-Fi to reach <b>http://esp-kvm.local</b> without switching networks. The local hotspot always stays on as fallback.
    </div>
    <input type="text" id="wifiSsid" placeholder="Home Wi-Fi SSID (2.4 GHz)">
    <input type="password" id="wifiPass" placeholder="Wi-Fi Password">
    <div class="row">
      <button type="button" class="key primary" onclick="saveWifi(false)">Save &amp; Connect</button>
      <button type="button" class="key" onclick="saveWifi(true)">Forget Home Wi-Fi</button>
    </div>
  </div>

  <div class="card">
    <div class="card-hd"><span>Hotspot Name &amp; Password</span></div>
    <input type="text" id="apSsid" placeholder="Hotspot SSID (e.g. ESP-KVM)">
    <input type="password" id="apPass" placeholder="New WPA2 Password (min 8 chars)">
    <div class="row">
      <button type="button" class="key primary" onclick="saveAp()">Update Hotspot &amp; Reboot</button>
    </div>
    <div class="hint" style="margin-top:6px;">
      Forgot your password? Hold the physical <b>BOOT</b> button on the ESP32-S3 for 5 seconds to reset Wi-Fi &amp; hotspot defaults.
    </div>
  </div>

  <div class="card">
    <div class="card-hd"><span>Firmware Update (Web OTA)</span></div>
    <input type="file" id="otaFile" accept=".bin">
    <div class="row">
      <button type="button" class="key primary" onclick="uploadOta()">Upload &amp; Flash .bin</button>
      <span id="otaMsg" class="hint" style="align-self:center;"></span>
    </div>
    <div class="prog" id="otaProgWrap"><div class="prog-bar" id="otaProgBar"></div></div>
  </div>

  <div class="card">
    <div class="card-hd"><span>Hardware Controls</span></div>
    <div class="row">
      <button type="button" class="key" onclick="releaseAll()">Release All Keys &amp; Mouse</button>
      <button type="button" class="key danger" onclick="enterFlashMode()">Reboot to USB Flash Mode</button>
    </div>
  </div>
</section>

<div id="toast"></div>

<script>
const CODE_TO_HID = {
  KeyA:0x04,KeyB:0x05,KeyC:0x06,KeyD:0x07,KeyE:0x08,KeyF:0x09,KeyG:0x0A,KeyH:0x0B,KeyI:0x0C,
  KeyJ:0x0D,KeyK:0x0E,KeyL:0x0F,KeyM:0x10,KeyN:0x11,KeyO:0x12,KeyP:0x13,KeyQ:0x14,KeyR:0x15,
  KeyS:0x16,KeyT:0x17,KeyU:0x18,KeyV:0x19,KeyW:0x1A,KeyX:0x1B,KeyY:0x1C,KeyZ:0x1D,
  Digit1:0x1E,Digit2:0x1F,Digit3:0x20,Digit4:0x21,Digit5:0x22,Digit6:0x23,Digit7:0x24,Digit8:0x25,Digit9:0x26,Digit0:0x27,
  Enter:0x28,Escape:0x29,Backspace:0x2A,Tab:0x2B,Space:0x2C,
  Minus:0x2D,Equal:0x2E,BracketLeft:0x2F,BracketRight:0x30,Backslash:0x31,
  Semicolon:0x33,Quote:0x34,Backquote:0x35,Comma:0x36,Period:0x37,Slash:0x38,CapsLock:0x39,
  F1:0x3A,F2:0x3B,F3:0x3C,F4:0x3D,F5:0x3E,F6:0x3F,F7:0x40,F8:0x41,F9:0x42,F10:0x43,F11:0x44,F12:0x45,
  PrintScreen:0x46,ScrollLock:0x47,Pause:0x48,Insert:0x49,Home:0x4A,PageUp:0x4B,
  Delete:0x4C,End:0x4D,PageDown:0x4E,ArrowRight:0x4F,ArrowLeft:0x50,ArrowDown:0x51,ArrowUp:0x52,
  NumpadDivide:0x54,NumpadMultiply:0x55,NumpadSubtract:0x56,NumpadAdd:0x57,NumpadEnter:0x58,
  Numpad1:0x59,Numpad2:0x5A,Numpad3:0x5B,Numpad4:0x5C,Numpad5:0x5D,Numpad6:0x5E,Numpad7:0x5F,Numpad8:0x60,Numpad9:0x61,Numpad0:0x62,NumpadDecimal:0x63,
  ControlLeft:0xE0,ShiftLeft:0xE1,AltLeft:0xE2,MetaLeft:0xE3,
  ControlRight:0xE4,ShiftRight:0xE5,AltRight:0xE6,MetaRight:0xE7
};

const NAME_TO_HID = {
  ENTER:0x28, RETURN:0x28, ESC:0x29, ESCAPE:0x29, BACKSPACE:0x2A, BKSP:0x2A,
  TAB:0x2B, SPACE:0x2C, CAPSLOCK:0x39, PRINTSCREEN:0x46, PRTSCR:0x46,
  PAUSE:0x48, INSERT:0x49, HOME:0x4A, PAGEUP:0x4B, DELETE:0x4C, DEL:0x4C,
  END:0x4D, PAGEDOWN:0x4E, RIGHT:0x4F, LEFT:0x50, DOWN:0x51, UP:0x52,
  F1:0x3A,F2:0x3B,F3:0x3C,F4:0x3D,F5:0x3E,F6:0x3F,F7:0x40,F8:0x41,F9:0x42,F10:0x43,F11:0x44,F12:0x45
};
for (let i = 0; i < 26; i++) NAME_TO_HID[String.fromCharCode(65 + i)] = 0x04 + i;
for (let i = 1; i <= 9; i++) NAME_TO_HID[String(i)] = 0x1E + (i - 1);
NAME_TO_HID['0'] = 0x27;

const MOD_MAP = { CTRL:0x01, CONTROL:0x01, SHIFT:0x02, ALT:0x04, OPT:0x04, OPTION:0x04, GUI:0x08, CMD:0x08, WIN:0x08, SUPER:0x08 };

const SHORTCUTS = {
  mac: [
    ['⌘ Space', 0x08, 0x2C], ['⌘ Tab', 0x08, 0x2B], ['⌘ C', 0x08, 0x06], ['⌘ V', 0x08, 0x19],
    ['⌘ X', 0x08, 0x1B], ['⌘ A', 0x08, 0x04], ['⌘ Z', 0x08, 0x1D], ['⌘ W', 0x08, 0x1A],
    ['⌘ Q', 0x08, 0x14], ['⌃⌘Q Lock', 0x09, 0x14], ['⌥⌘Esc', 0x0C, 0x29], ['Setup: Z', 0x00, 0x1D]
  ],
  win: [
    ['⊞ Win', 0x08, 0x00], ['Alt+Tab', 0x04, 0x2B], ['Ctrl+C', 0x01, 0x06], ['Ctrl+V', 0x01, 0x19],
    ['Ctrl+X', 0x01, 0x1B], ['Ctrl+A', 0x01, 0x04], ['Ctrl+Z', 0x01, 0x1D], ['Alt+F4', 0x04, 0x3D],
    ['Win+L', 0x08, 0x0F], ['Task Mgr', 0x03, 0x29], ['Ctrl+Alt+Del', 0x05, 0x4C], ['PrtScr', 0x00, 0x46]
  ],
  bios: [
    ['F1',0,0x3A],['F2',0,0x3B],['F3',0,0x3C],['F4',0,0x3D],['F5',0,0x3E],['F6',0,0x3F],
    ['F7',0,0x40],['F8',0,0x41],['F9',0,0x42],['F10',0,0x43],['F11',0,0x44],['F12',0,0x45],
    ['Del',0,0x4C],['Ins',0,0x49],['PgUp',0,0x4B],['PgDn',0,0x4E],['Pause',0,0x48],['Esc',0,0x29]
  ]
};

const PRESETS = {
  macTerm: "KEY GUI SPACE\nDELAY 450\nSTRINGLN terminal",
  macSsh: "KEY GUI SPACE\nDELAY 450\nSTRINGLN terminal\nDELAY 900\nSTRINGLN ipconfig getifaddr en0; ipconfig getifaddr en1",
  winPs: "KEY WIN R\nDELAY 450\nSTRINGLN powershell",
  biosF2: "F2\nDELAY 120\nDEL\nDELAY 120\nREPEAT 25"
};

let stickyMods = 0, queue = [], sending = false;
let heldCodes = new Set(), dragLocked = false;
let typeAbort = false, macroAbort = false;
let jiggleOn = false, jiggleSec = 30;
let typeDelay = parseInt(localStorage.getItem('kvm_spd') || '12', 10);
let sensitivity = parseFloat(localStorage.getItem('kvm_sens') || '1.6');
let currentOs = localStorage.getItem('kvm_os') || 'mac';

const capEl = document.getElementById('capture');
const hudKeys = document.getElementById('hudKeys');
const hudLast = document.getElementById('hudLast');
const toastEl = document.getElementById('toast');
let toastTimer = null;

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
}

function switchTab(id) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === id));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + id));
}

function sendEv(cmd) {
  queue.push(cmd);
  flushQueue();
}

async function flushQueue() {
  if (sending || queue.length === 0) return;
  sending = true;
  while (queue.length > 0) {
    const batch = queue.splice(0, 20).join('\n');
    const t0 = performance.now();
    try {
      await fetch('/api/ev', { method:'POST', body:batch, keepalive:true });
      const ms = Math.round(performance.now() - t0);
      const lb = document.getElementById('latBadge');
      lb.style.display = '';
      lb.textContent = ms + 'ms';
    } catch (e) {
      toast('Connection lost');
      break;
    }
  }
  sending = false;
}

function renderHud() {
  if (heldCodes.size === 0 && !stickyMods) {
    hudKeys.innerHTML = '<span class="hud-msg">' + (document.activeElement === capEl ? 'Armed — type now' : 'Idle') + '</span>';
    return;
  }
  const chips = [];
  if (stickyMods & 0x08) chips.push(currentOs === 'mac' ? '⌘' : 'Win');
  if (stickyMods & 0x04) chips.push(currentOs === 'mac' ? '⌥' : 'Alt');
  if (stickyMods & 0x01) chips.push('Ctrl');
  if (stickyMods & 0x02) chips.push('Shift');
  heldCodes.forEach(c => chips.push(c.replace(/^Key|^Digit/, '')));
  hudKeys.innerHTML = chips.map(c => '<span class="kchip">' + c + '</span>').join('');
}

function clearStickyMods() {
  if (stickyMods) {
    stickyMods = 0;
    document.querySelectorAll('button.mod.on').forEach(b => b.classList.remove('on'));
    renderHud();
  }
}

function toggleMod(btn) {
  const m = parseInt(btn.dataset.mod, 16);
  stickyMods ^= m;
  btn.classList.toggle('on', (stickyMods & m) !== 0);
  renderHud();
}

function tap(mod, hid, label) {
  const effMod = mod | stickyMods;
  sendEv('KP ' + effMod.toString(16) + ' ' + hid.toString(16));
  hudLast.textContent = 'Sent ' + (label || ('0x' + hid.toString(16)));
  clearStickyMods();
}

function media(code, label) {
  sendEv('CC ' + code.toString(16));
  hudLast.textContent = 'Media: ' + label;
}

function releaseAll() {
  clearStickyMods();
  heldCodes.clear();
  if (dragLocked) { dragLocked = false; updateDragBtn(); }
  sendEv('KA');
  renderHud();
  toast('Released all keys & mouse');
}

function setOs(os) {
  currentOs = os;
  localStorage.setItem('kvm_os', os);
  document.querySelectorAll('#osSeg button').forEach(b => b.classList.toggle('on', b.dataset.os === os));
  document.getElementById('btnModGui').textContent = os === 'mac' ? '⌘ Cmd' : '⊞ Win';
  document.getElementById('btnModAlt').textContent = os === 'mac' ? '⌥ Opt' : 'Alt';
  const wrap = document.getElementById('scContainer');
  wrap.className = os === 'bios' ? 'fn-grid' : 'sc-grid';
  wrap.innerHTML = '';
  SHORTCUTS[os].forEach(([label, mod, hid]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'key sm';
    b.textContent = label;
    b.onclick = () => tap(mod, hid, label);
    wrap.appendChild(b);
  });
}

// Live physical + mobile keyboard capture
let lastKeyDownHandled = false;
capEl.addEventListener('focus', () => {
  document.getElementById('armLabel').innerHTML = '<span style="color:var(--ok)">● LIVE</span> — Typing straight to host';
  renderHud();
});
capEl.addEventListener('blur', () => {
  document.getElementById('armLabel').textContent = 'Tap or click below to capture keyboard';
  heldCodes.clear();
  sendEv('KA');
  renderHud();
});
capEl.addEventListener('keydown', (e) => {
  const hid = CODE_TO_HID[e.code];
  if (!hid) { lastKeyDownHandled = false; return; }
  e.preventDefault();
  lastKeyDownHandled = true;
  if (stickyMods && hid < 0xE0) { tap(0, hid, e.code); return; }
  heldCodes.add(e.code);
  renderHud();
  hudLast.textContent = e.code;
  sendEv('KD ' + hid.toString(16));
});
capEl.addEventListener('keyup', (e) => {
  const hid = CODE_TO_HID[e.code];
  if (!hid) return;
  e.preventDefault();
  heldCodes.delete(e.code);
  renderHud();
  sendEv('KU ' + hid.toString(16));
});
capEl.addEventListener('input', async () => {
  const val = capEl.value;
  capEl.value = '';
  if (!val || lastKeyDownHandled) { lastKeyDownHandled = false; return; }
  hudLast.textContent = 'Typed "' + val + '"';
  await fetch('/api/type?delay=' + typeDelay, { method:'POST', body:val });
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { heldCodes.clear(); sendEv('KA'); renderHud(); }
});

// Trackpad
const pad = document.getElementById('pad');
const pointers = new Map();
let moved = false, accX = 0, accY = 0, accWh = 0, accPan = 0, moveTimer = null;
let maxPointers = 0, downTime = 0;

function flushPad() {
  moveTimer = null;
  const dx = Math.round(accX), dy = Math.round(accY);
  const wh = Math.round(accWh), pan = Math.round(accPan);
  accX -= dx; accY -= dy; accWh -= wh; accPan -= pan;
  if (dx || dy || wh || pan) sendEv('MM ' + dx + ' ' + dy + ' ' + wh + ' ' + pan);
}
pad.addEventListener('pointerdown', (e) => {
  pad.setPointerCapture(e.pointerId);
  pad.classList.add('active');
  if (pointers.size === 0) { moved = false; maxPointers = 0; downTime = Date.now(); }
  pointers.set(e.pointerId, { x:e.clientX, y:e.clientY });
  if (pointers.size > maxPointers) maxPointers = pointers.size;
});
pad.addEventListener('pointermove', (e) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
  prev.x = e.clientX; prev.y = e.clientY;
  if (Math.abs(dx) > 1.2 || Math.abs(dy) > 1.2) moved = true;
  if (pointers.size >= 2) { accWh += (-dy / 14); accPan += (dx / 18); }
  else { accX += dx * sensitivity; accY += dy * sensitivity; }
  if (!moveTimer) moveTimer = setTimeout(flushPad, 18);
});
function onPadUp(e) {
  pointers.delete(e.pointerId);
  if (pointers.size === 0) {
    pad.classList.remove('active');
    if (!moved && (Date.now() - downTime) < 350) sendEv(maxPointers >= 2 ? 'MC 2' : 'MC 1');
  }
}
pad.addEventListener('pointerup', onPadUp);
pad.addEventListener('pointercancel', onPadUp);
pad.addEventListener('wheel', (e) => {
  e.preventDefault();
  const wh = e.deltaY > 0 ? -2 : (e.deltaY < 0 ? 2 : 0);
  if (wh) sendEv('MM 0 0 ' + wh + ' 0');
}, { passive:false });

function updateDragBtn() {
  const b = document.getElementById('dragLockBtn');
  b.textContent = dragLocked ? 'Drag Lock: ON' : 'Drag Lock: Off';
  b.classList.toggle('lock-on', dragLocked);
}
function toggleDragLock() { dragLocked = !dragLocked; updateDragBtn(); sendEv(dragLocked ? 'MD 1' : 'MU 1'); }
function setSens(v) {
  sensitivity = parseFloat(v);
  localStorage.setItem('kvm_sens', String(sensitivity));
  document.getElementById('sensVal').textContent = sensitivity.toFixed(1) + 'x';
}

// Keep-Awake Jiggler
function renderJiggle(cnt) {
  const btn = document.getElementById('jiggleBtn');
  btn.textContent = jiggleOn ? 'Disable Keep-Awake' : 'Enable Keep-Awake';
  btn.classList.toggle('ok-btn', jiggleOn);
  document.getElementById('awakeBadge').style.display = jiggleOn ? '' : 'none';
  document.getElementById('jiggleInfo').textContent = jiggleOn ? ('ON · ' + jiggleSec + 's · #' + (cnt || 0)) : 'OFF';
  document.querySelectorAll('#jigSeg button').forEach(b => b.classList.toggle('on', parseInt(b.dataset.sec, 10) === jiggleSec));
}
async function toggleJiggle() {
  jiggleOn = !jiggleOn;
  const r = await fetch('/api/jiggle', { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:'enabled=' + (jiggleOn ? '1' : '0') + '&interval=' + jiggleSec });
  toast(await r.text());
  pollStatus();
}
async function setJiggleInterval(sec) {
  jiggleSec = sec;
  renderJiggle();
  await fetch('/api/jiggle', { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:'interval=' + sec });
  toast('Keep-Awake interval: ' + sec + 's');
}

// Paste & Snippets
function setSpeed(ms) {
  typeDelay = ms;
  localStorage.setItem('kvm_spd', String(ms));
  document.querySelectorAll('#spdSeg button').forEach(b => b.classList.toggle('on', parseInt(b.dataset.ms, 10) === ms));
}
function updateCharCount() {
  const n = document.getElementById('paste').value.length;
  document.getElementById('charCount').textContent = n + ' char' + (n === 1 ? '' : 's');
}
document.getElementById('paste').addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    const el = e.target, s = el.selectionStart, end = el.selectionEnd;
    el.value = el.value.slice(0, s) + '\t' + el.value.slice(end);
    el.selectionStart = el.selectionEnd = s + 1;
    updateCharCount();
  }
});
function clearPaste() { document.getElementById('paste').value = ''; updateCharCount(); }
function cancelType() { typeAbort = true; }

async function typeTextChunked(txt, quiet) {
  if (!txt) return;
  typeAbort = false;
  const prog = document.getElementById('progWrap');
  const bar = document.getElementById('progBar');
  const stopBtn = document.getElementById('cancelTypeBtn');
  if (!quiet) { prog.style.display = 'block'; stopBtn.style.display = ''; }
  const step = 16;
  for (let i = 0; i < txt.length; i += step) {
    if (typeAbort) { if (!quiet) toast('Typing stopped'); break; }
    const part = txt.slice(i, i + step);
    await fetch('/api/type?delay=' + typeDelay, { method:'POST', body:part });
    if (!quiet) bar.style.width = Math.min(100, Math.round(((i + part.length) / txt.length) * 100)) + '%';
  }
  if (!quiet) {
    stopBtn.style.display = 'none';
    setTimeout(() => { prog.style.display = 'none'; bar.style.width = '0%'; }, 450);
    if (!typeAbort) toast('Typed ' + txt.length + ' chars');
  }
}
function sendPaste(withEnter) {
  let txt = document.getElementById('paste').value;
  if (!txt && !withEnter) return;
  if (withEnter) txt += '\n';
  typeTextChunked(txt, false);
}

function loadJson(k) { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch (_) { return []; } }
function renderSnippets() {
  const list = document.getElementById('snipList');
  const snips = loadJson('kvm_snips');
  if (snips.length === 0) {
    list.innerHTML = '<div class="hint">No saved snippets yet.</div>';
    return;
  }
  list.innerHTML = '';
  snips.forEach((s, idx) => {
    const row = document.createElement('div');
    row.className = 'item';
    row.innerHTML = '<div class="item-meta"><div class="item-name"></div><div class="item-sub"></div></div>';
    row.querySelector('.item-name').textContent = s.name;
    row.querySelector('.item-sub').textContent = s.text.length > 42 ? s.text.slice(0, 42) + '...' : s.text;
    const btns = document.createElement('div');
    btns.className = 'row';
    const b1 = document.createElement('button'); b1.type = 'button'; b1.className = 'key sm primary'; b1.textContent = 'Type';
    b1.onclick = () => typeTextChunked(s.text, false);
    const b2 = document.createElement('button'); b2.type = 'button'; b2.className = 'key sm'; b2.textContent = '↵';
    b2.onclick = () => typeTextChunked(s.text + '\n', false);
    const b3 = document.createElement('button'); b3.type = 'button'; b3.className = 'key sm danger'; b3.textContent = '×';
    b3.onclick = () => { const a = loadJson('kvm_snips'); a.splice(idx, 1); localStorage.setItem('kvm_snips', JSON.stringify(a)); renderSnippets(); };
    btns.append(b1, b2, b3);
    row.appendChild(btns);
    list.appendChild(row);
  });
}
function saveSnippet() {
  const name = document.getElementById('snipName').value.trim();
  const text = document.getElementById('paste').value;
  if (!name || !text) { toast('Enter a label and paste text first'); return; }
  const a = loadJson('kvm_snips'); a.push({ name, text });
  localStorage.setItem('kvm_snips', JSON.stringify(a));
  document.getElementById('snipName').value = '';
  document.getElementById('snipAdd').open = false;
  renderSnippets();
  toast('Saved snippet "' + name + '"');
}

// Macros
function loadPreset(k) { document.getElementById('macroSrc').value = PRESETS[k] || ''; toast('Loaded preset'); }
function stopMacro() { macroAbort = true; typeAbort = true; }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function execMacroLine(raw) {
  const line = raw.trim();
  if (!line || line.startsWith('#') || line.startsWith('//')) return;
  const sp = line.indexOf(' ');
  const cmd = (sp < 0 ? line : line.slice(0, sp)).toUpperCase();
  const arg = sp < 0 ? '' : line.slice(sp + 1);

  if (cmd === 'DELAY') {
    const ms = Math.min(15000, Math.max(10, parseInt(arg, 10) || 200));
    await sleep(ms);
  } else if (cmd === 'STRING') {
    await typeTextChunked(arg, true);
  } else if (cmd === 'STRINGLN') {
    await typeTextChunked(arg + '\n', true);
  } else if (cmd === 'KEY') {
    const toks = arg.trim().toUpperCase().split(/[\s+]+/).filter(Boolean);
    let mod = 0, hid = 0;
    for (const t of toks) {
      if (MOD_MAP[t]) mod |= MOD_MAP[t];
      else if (NAME_TO_HID[t]) hid = NAME_TO_HID[t];
    }
    await fetch('/api/ev', { method:'POST', body:'KP ' + mod.toString(16) + ' ' + hid.toString(16) });
  } else if (NAME_TO_HID[cmd]) {
    await fetch('/api/ev', { method:'POST', body:'KP 0 ' + NAME_TO_HID[cmd].toString(16) });
  }
}

async function runMacro(srcOverride) {
  const src = srcOverride !== undefined ? srcOverride : document.getElementById('macroSrc').value;
  const rawLines = src.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  if (rawLines.length === 0) return;

  // Expand REPEAT N (repeats previous non-REPEAT lines if grouped, or previous line)
  const steps = [];
  for (let i = 0; i < rawLines.length; i++) {
    const m = rawLines[i].match(/^REPEAT\s+(\d+)$/i);
    if (m && steps.length > 0) {
      const n = Math.min(50, parseInt(m[1], 10));
      const block = steps.slice();
      for (let r = 1; r < n; r++) steps.push(...block);
    } else {
      steps.push(rawLines[i]);
    }
  }

  macroAbort = false;
  const st = document.getElementById('macroStatus');
  const stopBtn = document.getElementById('stopMacroBtn');
  stopBtn.style.display = '';
  for (let i = 0; i < steps.length; i++) {
    if (macroAbort) { st.textContent = 'Stopped'; break; }
    st.textContent = 'Step ' + (i + 1) + '/' + steps.length + ': ' + steps[i].slice(0, 24);
    await execMacroLine(steps[i]);
  }
  stopBtn.style.display = 'none';
  if (!macroAbort) { st.textContent = 'Done'; toast('Macro finished'); }
}

function renderMacros() {
  const list = document.getElementById('macroList');
  const macros = loadJson('kvm_macros');
  list.innerHTML = '';
  macros.forEach((m, idx) => {
    const row = document.createElement('div');
    row.className = 'item';
    row.innerHTML = '<div class="item-meta"><div class="item-name"></div><div class="item-sub"></div></div>';
    row.querySelector('.item-name').textContent = m.name;
    row.querySelector('.item-sub').textContent = m.src.replace(/\n/g, ' · ').slice(0, 50);
    const btns = document.createElement('div'); btns.className = 'row';
    const bRun = document.createElement('button'); bRun.type = 'button'; bRun.className = 'key sm primary'; bRun.textContent = 'Run';
    bRun.onclick = () => runMacro(m.src);
    const bEdit = document.createElement('button'); bEdit.type = 'button'; bEdit.className = 'key sm'; bEdit.textContent = 'Load';
    bEdit.onclick = () => { document.getElementById('macroSrc').value = m.src; };
    const bDel = document.createElement('button'); bDel.type = 'button'; bDel.className = 'key sm danger'; bDel.textContent = '×';
    bDel.onclick = () => { const a = loadJson('kvm_macros'); a.splice(idx, 1); localStorage.setItem('kvm_macros', JSON.stringify(a)); renderMacros(); };
    btns.append(bRun, bEdit, bDel);
    row.appendChild(btns);
    list.appendChild(row);
  });
}
function saveMacro() {
  const name = document.getElementById('macroName').value.trim();
  const src = document.getElementById('macroSrc').value.trim();
  if (!name || !src) { toast('Enter a macro name & script'); return; }
  const a = loadJson('kvm_macros'); a.push({ name, src });
  localStorage.setItem('kvm_macros', JSON.stringify(a));
  document.getElementById('macroName').value = '';
  document.getElementById('macroSaveFold').open = false;
  renderMacros();
  toast('Saved macro "' + name + '"');
}

// Settings, Wi-Fi, AP, OTA
async function saveWifi(clear) {
  const ssid = clear ? '' : document.getElementById('wifiSsid').value;
  const pass = clear ? '' : document.getElementById('wifiPass').value;
  const body = 'ssid=' + encodeURIComponent(ssid) + '&pass=' + encodeURIComponent(pass) + (clear ? '&clear=1' : '');
  const r = await fetch('/api/wifi', { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body });
  toast(await r.text());
  setTimeout(pollStatus, 2500);
}

async function saveAp() {
  const ssid = document.getElementById('apSsid').value.trim();
  const pass = document.getElementById('apPass').value;
  const body = 'ssid=' + encodeURIComponent(ssid) + '&pass=' + encodeURIComponent(pass);
  const r = await fetch('/api/ap', { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body });
  toast(await r.text());
}

function uploadOta() {
  const f = document.getElementById('otaFile').files[0];
  if (!f) { toast('Choose a firmware .bin file first'); return; }
  const msg = document.getElementById('otaMsg');
  const wrap = document.getElementById('otaProgWrap');
  const bar = document.getElementById('otaProgBar');
  wrap.style.display = 'block';
  bar.style.width = '0%';
  msg.textContent = 'Uploading...';
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/ota');
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) {
      const pct = Math.round((e.loaded / e.total) * 100);
      bar.style.width = pct + '%';
      msg.textContent = pct + '%';
    }
  };
  xhr.onload = () => {
    msg.textContent = xhr.responseText;
    toast(xhr.responseText);
    if (xhr.status === 200) setTimeout(() => location.reload(), 4000);
  };
  xhr.onerror = () => { msg.textContent = 'Upload error'; toast('OTA upload failed'); };
  const fd = new FormData();
  fd.append('firmware', f, f.name);
  xhr.send(fd);
}

async function enterFlashMode() {
  if (!confirm('Reboot ESP32-S3 into USB ROM Flash Mode?')) return;
  await fetch('/api/bootloader', { method:'POST' });
  toast('Rebooting to USB Flash Mode...');
}

async function pollStatus() {
  try {
    const r = await fetch('/api/status');
    const s = await r.json();
    document.getElementById('usbDot').className = 'dot' + (s.usb ? ' ok' : '');
    const ub = document.getElementById('usbBadge');
    ub.textContent = s.usb ? 'USB Ready' : 'Unplugged';
    ub.className = 'badge' + (s.usb ? ' ok' : '');
    document.getElementById('capsBadge').style.display = s.caps ? '' : 'none';
    document.getElementById('netChip').textContent = s.staIp ? (s.staIp + ' · esp-kvm.local') : s.apIp;
    document.getElementById('stVer').textContent = 'v' + (s.ver || '1.0.0');
    document.getElementById('stUsb').textContent = s.usb ? 'Mounted (Keyboard + Mouse + Media)' : 'Not mounted';
    document.getElementById('stAp').textContent = s.apSsid + ' (' + s.apIp + ')';
    document.getElementById('stSta').textContent = s.staIp ? (s.staSsid + ' · ' + s.staIp + ' (' + s.rssi + ' dBm)') : (s.staSsid ? ('Connecting to ' + s.staSsid + '...') : 'Not configured');
    document.getElementById('stClients').textContent = String(s.clients || 0);
    document.getElementById('stHeap').textContent = Math.round((s.heap || 0) / 1024) + ' KB';
    document.getElementById('defaultPassWarn').style.display = s.apDefault ? 'block' : 'none';
    jiggleOn = !!s.jiggle;
    jiggleSec = s.jiggleSec || 30;
    renderJiggle(s.jiggleCnt || 0);
  } catch (_) {}
}

document.getElementById('sensSlider').value = String(sensitivity);
document.getElementById('sensVal').textContent = sensitivity.toFixed(1) + 'x';
setSpeed(typeDelay);
setOs(currentOs);
renderSnippets();
renderMacros();
pollStatus();
setInterval(pollStatus, 3000);
</script>
</body>
</html>
)HTML";
