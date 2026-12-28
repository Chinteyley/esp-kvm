# ESP-KVM

Turn any **$4 ESP32-S3** into a zero-driver, plug-and-play **Wi-Fi USB Keyboard, Trackpad, Media Remote, Keep-Awake Dongle & Macro Runner**—ideal for setting up a headless Mac mini, mini PC, homelab server, or BIOS screen using just your phone, iPad, or laptop.

**[Install in 1 Click via Browser (ESP Web Tools)](https://chinteyley.github.io/esp-kvm/)** *(Chrome, Edge or Firefox on a computer, or Chrome on Android)*

---

## Why ESP-KVM?

- **Real USB HID Hardware (Zero Drivers):** Uses the ESP32-S3's native USB-OTG (`TinyUSB`) to enumerate as a standard physical **USB Keyboard + Mouse + Consumer Control (Media/Brightness)**. Works in **macOS Setup Assistant, FileVault login, Recovery Mode, Windows OOBE, Linux TTY, and UEFI/BIOS**.
- **Works Completely Offline:** Broadcasts its own Wi-Fi hotspot (`ESP-KVM` / `12345678`) with a Captive Portal at `http://192.168.4.1`, and optionally joins your 2.4 GHz home Wi-Fi (`http://esp-kvm.local`) in `AP+STA` mode.
- **Zero External Frontend Dependencies:** The whole page, light and dark, for phone and laptop, lives in flash—loads instantly even with no internet.
- **Universal ESP32-S3 Support:** Default build requires no PSRAM and fits on 4 MB, 8 MB, and 16 MB boards.

## Features

| Tab | What it does |
|---|---|
| **Control** | Trackpad (tap to click, two fingers to scroll or right-click, hold to drag), a scroll strip, and the phone's own keyboard with a row of extra keys above it. On a laptop, **Drive with this computer** sends your real keyboard and mouse. **Release** lets go of every held key. |
| **Control: Login, Setup, Startup or BIOS, Desktop** | Say what is on the computer's screen and get the few keys that place needs: type a password and press Enter, move through a setup assistant, or repeat the startup key while it boots. |
| **Text** | Types long passwords and commands at a speed the computer can keep up with, shows progress, and stops when you say so. Snippets are saved in your browser. |
| **Shortcuts** | Common shortcuts for a Mac or a PC, modifier keys, function keys, sound and screen keys, and macros (`STRING`, `STRINGLN`, `DELAY`, `KEY MOD+KEY`, `F1-F12`, `REPEAT`). |
| **Settings** | Keep awake (runs on the board, even with the page closed), pointer speed, light or dark, home Wi-Fi, hotspot name and password, firmware updates over Wi-Fi, and install mode. |

### Physical `BOOT` Button (GPIO 0)
- **Short press:** Toggle on-chip **Keep-Awake** mouse jiggler.
- **Hold 5 seconds:** Factory-reset saved Wi-Fi & custom hotspot credentials back to `ESP-KVM` / `12345678`.

---

## Compatible Boards

Any ESP32-S3 board with its **native USB port** exposed (GPIO 19/20):
- **ESP32-S3 SuperMini** ($3–$4, 4 MB) — ultra-compact dongle form factor
- **Seeed Studio XIAO ESP32S3** (8 MB)
- **ESP32-S3-DevKitC-1** (4 MB / 8 MB / 16 MB — use the port labeled **USB**, not UART)
- **Waveshare / Adafruit / M5Stack ESP32-S3** boards with native USB-C

> **Important:** Make sure you plug into the board's **native USB** port (not a CP2102/CH340 UART bridge port).

---

## Quick Start

### Option A: 1-Click Web Flasher (Recommended)
1. Open **[https://chinteyley.github.io/esp-kvm/](https://chinteyley.github.io/esp-kvm/)** in Chrome, Edge or Firefox on a computer, or Chrome on Android.
2. Plug in your ESP32-S3 (if not detected, hold **BOOT** while plugging in USB-C).
3. Click **Install** — done in ~20 seconds.

### Option B: Build & Flash with PlatformIO
```bash
git clone https://github.com/Chinteyley/esp-kvm.git
cd esp-kvm

# Universal 4MB build (works on 4MB, 8MB, and 16MB ESP32-S3 boards)
pio run -e esp32s3-generic -t upload

# Or 16MB OPI-PSRAM build (e.g. ESP32-S3-N16R8)
pio run -e esp32s3-16mb -t upload
```

### Connecting
1. Plug the ESP32-S3 into the computer you want to control.
2. Connect your phone, iPad, or laptop to Wi-Fi **`ESP-KVM`** (default password: **`12345678`**).
3. Open **`http://192.168.4.1`** in your browser.
4. *(Recommended)* In **Settings**, change the default hotspot password and optionally connect your 2.4 GHz home Wi-Fi so you can use **`http://esp-kvm.local`**.

---

## HTTP & Serial API

- `GET /api/status` — JSON health payload (`ver`, `usb`, `caps`, `num`, `jiggle`, `apSsid`, `apIp`, `staSsid`, `staIp`, `rssi`, `clients`, `heap`)
- `POST /api/ev` — Newline-delimited HID commands:
  - `KD <hid_hex>` / `KU <hid_hex>` — Raw HID key down / up
  - `KP <mod_hex> <hid_hex>` — Atomic modifier + key tap
  - `KC <ascii_hex>` — Types that exact character, whatever Shift or Caps Lock are doing on the host
  - `CL 0|1` — Turns the host's Caps Lock off / on (needs a host that reports its Caps Lock light)
  - `CC <usage16_hex>` — Consumer Control tap (media / volume / brightness)
  - `MM <dx> <dy> <wheel> [pan]` — Relative mouse movement & scroll
  - `MC <btn>` / `MD <btn>` / `MU <btn>` — Mouse click / down / up (`1`=left, `2`=right, `4`=middle)
  - `KA` — Release all keys & mouse buttons
  - `KR` — Release them only if this session (`?s=`) is the one holding
  - `HB` — Heartbeat while something is held (see below)
  - Optional query `?s=<session_hex>&n=<counter>`: a resend with the same `n` is ignored, so retries never type twice. Whatever that session holds is released 4 s after its last request, so send `HB` every second while holding. Only one session holds at a time: a new `KD` or `MD` from another one releases the first.
- `POST /api/type?delay=12` — Types plain text body over USB HID. `delay` is how long each key is held in ms (4 to 60). Below 4, each key replaces the one before it, which is about 1 ms per character.
- `GET /api/ws?s=<session_hex>` — WebSocket for the two calls above, without waiting for each reply. Send `<n>\n<commands>` for `/api/ev` or `<n> <delay>\n<text>` for `/api/type`, up to 2048 bytes each. The board answers with the last `<n>` it has carried out, which covers all before it. Keep at most 6 messages unanswered: many more can fill the board's Wi-Fi buffers and take it off the network.
- `POST /api/jiggle` — Form params `enabled=0|1`, `interval=5..300`
- `POST /api/ota` — Multipart `.bin` firmware upload
- `POST /api/bootloader` — Switches USB PHY to CDC/JTAG and reboots into ROM download mode
- Browsers may only `POST` or open the WebSocket from the device's own page. Requests from another website get `403`; scripts that send no `Origin` header are unaffected.
- **USB CDC Serial (`115200`):** Accepts `STATUS`, `RESET_WIFI`, and `BOOTLOADER`.

---

## The website and the control page

- `web/index.html` is the control page the board serves. After changing it, run `python3 scripts/build_web_ui.py`. That packs it into `src/web_ui.h` and writes `docs/app/index.html`, the copy visitors can try on the website.
- `docs/` is the website. Its 3D server room is drawn with [vgpu](https://www.npmjs.com/package/vgpu) on WebGPU, and browsers without WebGPU get still pictures instead.
- `site/` holds the source of that 3D scene. Run `bun install && bun run build` inside it to rebuild `docs/scene/`.

---

## License

MIT — see [LICENSE](LICENSE).
