#include <Arduino.h>
#include <DNSServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <USB.h>
#include <USBCDC.h>
#include <USBHIDConsumerControl.h>
#include <USBHIDKeyboard.h>
#include <USBHIDMouse.h>
#include <Update.h>
#include <WebServer.h>
#include <WiFi.h>
#include <base64.h>
#include <esp_timer.h>
#include <lwip/sockets.h>
#include <mbedtls/sha1.h>

#include <string>

#include "esp32-hal-tinyusb.h"
#include "tusb.h"
#include "web_ui.h"

#ifndef ESP_KVM_VERSION
#define ESP_KVM_VERSION "dev"
#endif

static constexpr char kDefaultApSsid[] = "ESP-KVM";
static constexpr char kDefaultApPass[] = "12345678";
static constexpr char kMdnsHost[] = "esp-kvm";
static constexpr int kBootBtnPin = 0;

// Hosts may send the Caps/Num Lock LEDs over the control pipe instead of the
// interrupt endpoint; the stock class ignores those.
class HostKeyboard : public USBHIDKeyboard {
  void _onSetFeature(uint8_t reportId, const uint8_t *buffer, uint16_t len) override {
    if (len > 0) _onOutput(reportId, buffer, len);
  }
};

static HostKeyboard Keyboard;
static USBCDC Console;
static USBHIDMouse Mouse;
static USBHIDConsumerControl Consumer;
static USBHID hid;

// The framework's multipart parser has loops that never exit once a client vanishes
// mid-upload. Restart if nothing has made progress for a while.
static constexpr unsigned long kStuckMs = 30000;
static volatile unsigned long gProgressMs = 0;

static void noteProgress() { gProgressMs = millis(); }

static void restartIfStuck(void *) {
  // Read this first: if loop() updated it after millis(), the difference would wrap
  unsigned long seenMs = gProgressMs;
  if (millis() - seenMs > kStuckMs) esp_restart();
}

// Browsers open idle spare connections. The stock server waits up to 5 s on each
// one before serving the next, which freezes typing, so connections are parked
// here and only handed over once their request has arrived. Input requests also keep
// their connection open, which saves a TCP handshake per keystroke.
//
// The control page goes further and turns one connection into a WebSocket, so it can send
// input without waiting for each reply. The board answers with the number of the last message
// it has carried out, which covers the ones before it too.
class KvmServer : public WebServer {
 public:
  using WebServer::WebServer;
  using MessageHandler = uint32_t (*)(uint32_t session, const String &message);

  void onMessage(MessageHandler handler) { _onMessage = handler; }

  // Call from a request handler: the connection it came in on becomes a WebSocket
  void acceptSocket(const String &key, uint32_t session) {
    String salted = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    uint8_t digest[20];
    mbedtls_sha1_ret(reinterpret_cast<const uint8_t *>(salted.c_str()), salted.length(), digest);
    String reply = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                   "Sec-WebSocket-Accept: " + base64::encode(digest, sizeof(digest)) + "\r\n\r\n";
    _currentClient.write(reply.c_str(), reply.length());
    _acceptedSession = session;
  }

  void handleClient() override {
    for (auto &slot : _slots) {
      if (!slot.used) {
        slot.client = _server.available();
        slot.used = slot.client.fd() >= 0;  // as a bool it would ask connected(), see isConnected()
        slot.idleMs = kNewIdleMs;
        slot.sinceMs = millis();
        if (slot.used) tuneConnection(slot.client.fd());
      }
      if (!slot.used) continue;
      if (slot.isSocket) {
        if (!serveSocket(slot)) slot = Slot();
      } else if (slot.client.available() > 0) {
        _currentClient = slot.client;
        _currentClient.setTimeout(1);  // seconds; the base class leaves it at 5
        _currentStatus = HC_WAIT_READ;
        _statusChange = millis();
        _keptAlive = false;
        _acceptedSession = 0;
        errno = 0;  // the base class starts with connected(), see isConnected()
        WebServer::handleClient();
        if (_acceptedSession != 0) {
          slot.isSocket = true;
          slot.session = _acceptedSession;
          slot.sinceMs = millis();
        } else if (_keptAlive) {
          slot.idleMs = kReusedIdleMs;
          slot.sinceMs = millis();
        } else {
          slot = Slot();
        }
      } else if (!isConnected(slot.client) || millis() - slot.sinceMs > slot.idleMs) {
        slot = Slot();
      }
    }
    dropOldestIfFull();
  }

  // False in an upload callback when the request body was not multipart
  bool hasUpload() const { return _currentUpload != nullptr; }

 protected:
  // The base class hardcodes "Connection: close" into the header block
  size_t _currentClientWrite(const char *b, size_t l) override {
    static constexpr char kClose[] = "Connection: close\r\n";
    bool reusable = _currentVersion == 1 && _currentUri.startsWith("/api/") && _currentUri != "/api/ota";
    if (_keptAlive || !reusable || strncmp(b, "HTTP/1.", 7) != 0) return _currentClient.write(b, l);
    String header(b);
    if (header.indexOf(kClose) < 0) return _currentClient.write(b, l);
    header.replace(kClose, "Connection: keep-alive\r\n");
    _keptAlive = true;
    _currentClient.write(header.c_str(), header.length());
    return l;
  }

 private:
  static constexpr unsigned long kNewIdleMs = 5000;
  static constexpr unsigned long kReusedIdleMs = 30000;
  static constexpr size_t kMaxMessage = 2048;
  static constexpr unsigned long kAnswerEveryMs = 20;
  static constexpr uint8_t kText = 0x1, kClose = 0x8, kPing = 0x9, kPong = 0xA;  // frame types
  bool _keptAlive = false;
  uint32_t _acceptedSession = 0;
  MessageHandler _onMessage = nullptr;
  struct Slot {
    WiFiClient client;
    unsigned long sinceMs = 0;
    unsigned long idleMs = 0;
    bool used = false;
    bool isSocket = false;
    uint32_t session = 0;
    std::string received;  // WebSocket bytes that do not make a whole frame yet
    uint32_t unanswered = 0;  // number of the last message carried out, 0 once answered
    unsigned long answeredMs = 0;
  };
  Slot _slots[8];

  // With unread data waiting, connected() judges by whatever errno was left behind, so one
  // connection closing would take the next healthy one with it.
  static bool isConnected(WiFiClient &client) {
    errno = 0;
    return client.connected();
  }

  // Returns false once the socket is finished
  bool serveSocket(Slot &slot) {
    // One read per pass, so a long paste cannot keep other connections and loop() waiting
    char chunk[512];
    if (slot.client.available() > 0) {
      int n = slot.client.read(reinterpret_cast<uint8_t *>(chunk), sizeof(chunk));
      if (n <= 0) return false;
      slot.received.append(chunk, n);
      slot.sinceMs = millis();
      if (!takeFrames(slot)) return false;
    }
    if (!answer(slot)) return false;
    return isConnected(slot.client);
  }

  // Browsers mask every frame and send messages as short as ours in one piece, so
  // anything else is not our page.
  bool takeFrames(Slot &slot) {
    while (slot.received.size() >= 2) {
      const auto *in = reinterpret_cast<const uint8_t *>(slot.received.data());
      const bool whole = in[0] & 0x80, masked = in[1] & 0x80;
      const uint8_t opcode = in[0] & 0x0F;
      size_t length = in[1] & 0x7F, header = 6;
      if (!whole || !masked || length == 127) return false;
      if (length == 126) {
        if (slot.received.size() < 4) return true;
        length = (in[2] << 8) | in[3];
        header = 8;
      }
      if (length > kMaxMessage) return false;
      if (slot.received.size() < header + length) return true;
      const uint8_t *mask = in + header - 4;
      String message;
      message.reserve(length);
      for (size_t i = 0; i < length; i++) message += static_cast<char>(in[header + i] ^ mask[i % 4]);
      slot.received.erase(0, header + length);
      if (opcode == kClose) return false;
      if (opcode == kPing && !sendFrame(slot, kPong, message)) return false;
      if (opcode == kText) {
        uint32_t number = _onMessage(slot.session, message);
        if (number != 0) slot.unanswered = number;
        if (millis() - slot.answeredMs >= kAnswerEveryMs && !answer(slot)) return false;
      }
    }
    return true;
  }

  // An answer that does not fit right now stays due, and the next one covers it
  static bool answer(Slot &slot) {
    if (slot.unanswered == 0) return true;
    errno = 0;
    if (!sendFrame(slot, kText, String(slot.unanswered))) return false;
    if (errno == EWOULDBLOCK) return true;
    slot.unanswered = 0;
    slot.answeredMs = millis();
    return true;
  }

  // Never waits for room: one page that stopped reading would hold up everyone's input.
  // Returns false if the connection is broken, and sets EWOULDBLOCK if nothing was sent.
  static bool sendFrame(Slot &slot, uint8_t opcode, const String &payload) {
    if (payload.length() > 125) return false;  // longer ones need another header; control frames may not be
    String frame;
    frame += static_cast<char>(0x80 | opcode);
    frame += static_cast<char>(payload.length());
    frame += payload;
    int sent = ::send(slot.client.fd(), frame.c_str(), frame.length(), MSG_DONTWAIT);
    return sent == static_cast<int>(frame.length()) || (sent < 0 && errno == EWOULDBLOCK);
  }

  static void tuneConnection(int fd) {
    // Replies go out in two small writes, and the second would wait for the first to be acknowledged
    int noDelay = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &noDelay, sizeof(noDelay));
    // Notice a phone that left Wi-Fi in about 11 s instead of the default 2 hours
    int idle = 5, interval = 2, count = 3;
    setsockopt(fd, IPPROTO_TCP, TCP_KEEPIDLE, &idle, sizeof(idle));
    setsockopt(fd, IPPROTO_TCP, TCP_KEEPINTVL, &interval, sizeof(interval));
    setsockopt(fd, IPPROTO_TCP, TCP_KEEPCNT, &count, sizeof(count));
  }

  void dropOldestIfFull() {
    Slot *oldest = &_slots[0];
    for (auto &slot : _slots) {
      if (!slot.used) return;
      if (slot.sinceMs < oldest->sinceMs) oldest = &slot;
    }
    if (millis() - oldest->sinceMs > 250 && _server.hasClient()) *oldest = Slot();
  }
};

static KvmServer server(80);
static DNSServer dnsServer;
static Preferences prefs;

static volatile bool gUsbMounted = false;
static volatile bool gUsbSuspended = false;
static volatile unsigned long gUsbMountedAtMs = 0;
static volatile bool gCapsLock = false;
static volatile bool gNumLock = false;

static bool gRebootPending = false;
static bool gRebootToBootloader = false;
static unsigned long gRebootAtMs = 0;
static bool gMdnsStarted = false;

static String gApSsid;
static String gApPass;
static String gSavedSsid;

static bool gJiggleEnabled = false;
static uint32_t gJiggleIntervalSec = 30;
static unsigned long gLastJiggleMs = 0;
static uint32_t gJiggleCount = 0;

static bool gOtaOk = false;
static String gOtaError;

static void onUsbEvent(void *arg, esp_event_base_t base, int32_t id, void *data) {
  (void)arg;
  (void)base;
  (void)data;
  if (id == ARDUINO_USB_STARTED_EVENT) {
    gUsbMounted = true;
    gUsbSuspended = false;
    gUsbMountedAtMs = millis();
  } else if (id == ARDUINO_USB_RESUME_EVENT) {
    gUsbMounted = true;
    gUsbSuspended = false;
    if (gUsbMountedAtMs == 0) gUsbMountedAtMs = millis();
  } else if (id == ARDUINO_USB_SUSPEND_EVENT) {
    gUsbSuspended = true;
  } else if (id == ARDUINO_USB_STOPPED_EVENT) {
    gUsbMounted = false;
    gUsbSuspended = false;
    gUsbMountedAtMs = 0;
  }
}

// The host takes a moment to resume; reports sent before then are lost. Hosts that
// stay asleep are only retried every few seconds, so queued input cannot pile up.
static void tryRemoteWakeup() {
  static unsigned long failedAtMs = 0;
  if (!tud_suspended()) return;
  if (failedAtMs != 0 && millis() - failedAtMs < 3000) return;
  if (tud_remote_wakeup()) {
    for (int i = 0; i < 150 && !tud_ready(); i++) delay(10);
  }
  failedAtMs = tud_ready() ? 0 : millis();
}

static void onKeyboardEvent(void *arg, esp_event_base_t base, int32_t id, void *data) {
  (void)arg;
  (void)base;
  if (id == ARDUINO_USB_HID_KEYBOARD_LED_EVENT && data != nullptr) {
    auto *led = reinterpret_cast<arduino_usb_hid_keyboard_event_data_t *>(data);
    gCapsLock = (led->capslock != 0);
    gNumLock = (led->numlock != 0);
  }
}

// What the host should currently see as held. If a report does not get through,
// loop() resends this state, so a lost release cannot leave a key stuck down.
static KeyReport gKeys = {};
static uint8_t gButtons = 0;
static bool gKeysDirty = false;
static bool gButtonsDirty = false;
static bool gMediaDirty = false;

static constexpr uint8_t kModShift = 0x02;
static constexpr uint8_t kHidCapsLock = 0x39;

static bool sendKeyReport(const KeyReport &keys) {
  hid_keyboard_report_t rep = {};
  rep.modifier = keys.modifiers;
  memcpy(rep.keycode, keys.keys, sizeof(rep.keycode));
  return hid.SendReport(HID_REPORT_ID_KEYBOARD, &rep, sizeof(rep));
}

static bool sendMouseReport(int8_t dx, int8_t dy, int8_t wheel, int8_t pan) {
  hid_mouse_report_t rep = {};
  rep.buttons = gButtons;
  rep.x = dx;
  rep.y = dy;
  rep.wheel = wheel;
  rep.pan = pan;
  return hid.SendReport(HID_REPORT_ID_MOUSE, &rep, sizeof(rep));
}

static void syncKeys() { gKeysDirty = !sendKeyReport(gKeys); }
static void syncButtons() { gButtonsDirty = !sendMouseReport(0, 0, 0, 0); }
static void releaseMedia() { gMediaDirty = !Consumer.release(); }

static bool removeKey(KeyReport &rep, uint8_t hid) {
  bool found = false;
  for (auto &k : rep.keys) {
    if (hid != 0 && k == hid) {
      k = 0;
      found = true;
    }
  }
  return found;
}

static void addKey(KeyReport &rep, uint8_t hid) {
  removeKey(rep, hid);
  for (auto &k : rep.keys) {
    if (k == 0) {
      k = hid;
      return;
    }
  }
}

static bool isModifier(uint8_t hid) { return hid >= 0xE0 && hid <= 0xE7; }

static void keyDown(uint8_t hid) {
  if (isModifier(hid)) {
    gKeys.modifiers |= 1 << (hid - 0xE0);
  } else {
    addKey(gKeys, hid);
  }
  syncKeys();
}

static void keyUp(uint8_t hid) {
  if (isModifier(hid)) {
    gKeys.modifiers &= ~(1 << (hid - 0xE0));
  } else {
    removeKey(gKeys, hid);
  }
  syncKeys();
}

static void releaseEverything() {
  gKeys = {};
  gButtons = 0;
  syncKeys();
  syncButtons();
  releaseMedia();
}

// Taps a key with exactly these modifiers, then puts back whatever was held.
static void sendKeyTap(uint8_t mod, uint8_t hid, uint16_t holdMs = 18, uint16_t gapMs = 8) {
  // macOS ignores a Caps Lock press this short
  if (hid == kHidCapsLock) holdMs = max<uint16_t>(holdMs, 100);
  if (removeKey(gKeys, hid)) syncKeys();
  KeyReport rep = gKeys;
  rep.modifiers = mod;
  addKey(rep, hid);
  sendKeyReport(rep);
  delay(holdMs);
  syncKeys();
  delay(gapMs);
}

static void setHostCaps(bool on) {
  static unsigned long ignoredAtMs = 0;
  if (gCapsLock == on) return;
  if (ignoredAtMs != 0 && millis() - ignoredAtMs < 5000) return;
  sendKeyTap(0, kHidCapsLock);
  for (int i = 0; i < 30 && gCapsLock != on; i++) delay(5);
  ignoredAtMs = (gCapsLock == on) ? 0 : millis();
}

// Characters in HID usage order starting at 0x04 ('\1' = usage we never type)
static constexpr char kPlain[] = "abcdefghijklmnopqrstuvwxyz1234567890\n\1\b\t -=[]\\\1;'`,./";
static constexpr char kShifted[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()\1\1\1\1\1_+{}|\1:\"~<>?";

// The key that types this character on a US layout. False if there is none.
static bool findUsKey(char c, uint8_t &mod, uint8_t &hid) {
  if (c <= '\1') return false;
  mod = 0;
  const char *table = kPlain;
  const char *at = strchr(kPlain, c);
  if (at == nullptr) {
    mod = kModShift;
    table = kShifted;
    at = strchr(kShifted, c);
  }
  if (at == nullptr) return false;
  hid = static_cast<uint8_t>(0x04 + (at - table));
  return true;
}

// Types one ASCII character on a US-layout host regardless of its Caps Lock
static void typeChar(char c, uint16_t holdMs = 18, uint16_t gapMs = 8) {
  uint8_t mod, hid;
  if (!findUsKey(c, mod, hid)) return;
  if (isalpha(static_cast<unsigned char>(c))) setHostCaps(false);
  sendKeyTap(mod, hid, holdMs, gapMs);
  noteProgress();
}

// Types as fast as the host reads reports, about one character per millisecond: each key
// takes the place of the one before it. A release goes in between only where the host could
// miss the change, which is a repeated or held key or a different Shift state.
static void typeFast(const String &text) {
  uint8_t lastMod = 0, lastHid = 0;
  for (char c : text) {
    uint8_t mod, hid;
    if (!findUsKey(c, mod, hid)) continue;
    if (isalpha(static_cast<unsigned char>(c))) setHostCaps(false);
    bool wasHeld = removeKey(gKeys, hid);
    if (wasHeld || (lastHid != 0 && (hid == lastHid || mod != lastMod))) syncKeys();
    KeyReport rep = gKeys;
    rep.modifiers = mod;
    addKey(rep, hid);
    sendKeyReport(rep);
    lastMod = mod;
    lastHid = hid;
    noteProgress();
  }
  syncKeys();
}

static void sendConsumerTap(uint16_t code) {
  Consumer.press(code);
  delay(25);
  releaseMedia();
  delay(10);
}

static void moveMouseClamped(int dx, int dy, int wheel, int pan) {
  dx = constrain(dx, -10000, 10000);
  dy = constrain(dy, -10000, 10000);
  wheel = constrain(wheel, -1000, 1000);
  pan = constrain(pan, -1000, 1000);
  while (dx != 0 || dy != 0 || wheel != 0 || pan != 0) {
    int8_t sx = static_cast<int8_t>(constrain(dx, -127, 127));
    int8_t sy = static_cast<int8_t>(constrain(dy, -127, 127));
    int8_t sw = static_cast<int8_t>(constrain(wheel, -127, 127));
    int8_t sp = static_cast<int8_t>(constrain(pan, -127, 127));
    if (!sendMouseReport(sx, sy, sw, sp)) return;
    dx -= sx;
    dy -= sy;
    wheel -= sw;
    pan -= sp;
  }
}

static void processEventLine(const String &line) {
  if (line.length() < 2) return;
  const char *s = line.c_str();

  if (line == "KA") {
    releaseEverything();
    return;
  }
  if (line == "WAKE") {
    tryRemoteWakeup();
    sendKeyTap(kModShift, 0x00, 24);
    sendMouseReport(2, 0, 0, 0);
    delay(15);
    sendMouseReport(-2, 0, 0, 0);
    return;
  }
  if (line == "HB") return;  // heartbeat: the client is still holding something
  if (gUsbSuspended) {
    tryRemoteWakeup();
  }

  unsigned int a = 0, b = 0;
  int dx = 0, dy = 0, wh = 0, pan = 0;
  if (strncmp(s, "KD ", 3) == 0 && sscanf(s + 3, "%x", &a) == 1) {
    keyDown(static_cast<uint8_t>(a));
  } else if (strncmp(s, "KU ", 3) == 0 && sscanf(s + 3, "%x", &a) == 1) {
    keyUp(static_cast<uint8_t>(a));
  } else if (strncmp(s, "KP ", 3) == 0 && sscanf(s + 3, "%x %x", &a, &b) == 2) {
    sendKeyTap(static_cast<uint8_t>(a), static_cast<uint8_t>(b));
  } else if (strncmp(s, "KC ", 3) == 0 && sscanf(s + 3, "%x", &a) == 1 && a < 0x80) {
    typeChar(static_cast<char>(a));
  } else if (strncmp(s, "CL ", 3) == 0 && sscanf(s + 3, "%u", &a) == 1) {
    setHostCaps(a != 0);
  } else if (strncmp(s, "CC ", 3) == 0 && sscanf(s + 3, "%x", &a) == 1) {
    sendConsumerTap(static_cast<uint16_t>(a));
  } else if (strncmp(s, "MM ", 3) == 0) {
    int n = sscanf(s + 3, "%d %d %d %d", &dx, &dy, &wh, &pan);
    if (n >= 3) {
      moveMouseClamped(dx, dy, wh, n == 4 ? pan : 0);
    }
  } else if (strncmp(s, "MC ", 3) == 0 && sscanf(s + 3, "%u", &a) == 1) {
    gButtons |= static_cast<uint8_t>(a);
    syncButtons();
    delay(12);
    gButtons &= ~static_cast<uint8_t>(a);
    syncButtons();
  } else if (strncmp(s, "MD ", 3) == 0 && sscanf(s + 3, "%u", &a) == 1) {
    gButtons |= static_cast<uint8_t>(a);
    syncButtons();
  } else if (strncmp(s, "MU ", 3) == 0 && sscanf(s + 3, "%u", &a) == 1) {
    gButtons &= ~static_cast<uint8_t>(a);
    syncButtons();
  }
}

static String jsonEscape(const String &in) {
  String out;
  out.reserve(in.length() + 4);
  for (size_t i = 0; i < in.length(); i++) {
    char c = in[i];
    if (c == '"' || c == '\\') out += '\\';
    if (static_cast<uint8_t>(c) >= 0x20) out += c;
  }
  return out;
}

static uint32_t sessionId() { return strtoul(server.arg("s").c_str(), nullptr, 16); }
static uint32_t sequenceNumber() { return strtoul(server.arg("n").c_str(), nullptr, 10); }

// The web UI numbers its requests (?s=<session hex>&n=<sequence>) so it can retry
// one whose reply got lost without the host seeing the keystrokes twice. The numbers keep
// counting across its WebSocket and plain requests, so it can switch between them mid-way.
static bool alreadyHandled(uint32_t id, uint32_t seq) {
  struct Session {
    uint32_t id;
    uint32_t seq;
  };
  static Session sessions[6] = {};
  static uint8_t next = 0;
  if (id == 0) return false;
  for (auto &session : sessions) {
    if (session.id != id) continue;
    if (seq <= session.seq) return true;
    session.seq = seq;
    return false;
  }
  sessions[next] = {id, seq};
  next = (next + 1) % 6;
  return false;
}

static bool anythingHeld() {
  if (gKeys.modifiers != 0 || gButtons != 0) return true;
  for (uint8_t k : gKeys.keys) {
    if (k != 0) return true;
  }
  return false;
}

// The web UI session that holds something sends a heartbeat until it ends. If that
// stops (phone locked, Wi-Fi gone), loop() lets go. Plain API calls (session 0) are exempt.
// Only one session can hold at a time, or one phone's heartbeat would keep another's keys down.
static constexpr unsigned long kHoldTimeoutMs = 4000;
static uint32_t gHoldOwner = 0;
static unsigned long gHoldSeenMs = 0;

static void takeHold(uint32_t session) {
  if (session == gHoldOwner) return;
  if (anythingHeld()) releaseEverything();
  gHoldOwner = session;
}

static void noteInput(uint32_t session) {
  if (session == gHoldOwner) gHoldSeenMs = millis();
}

// Browsers send Origin on every POST and WebSocket. Other websites must not be able to type
// into the host through a visitor's browser.
static bool isCrossSite() {
  String origin = server.header("Origin");
  if (origin.length() == 0) return false;
  int at = origin.indexOf("://");
  return at < 0 || origin.substring(at + 3) != server.hostHeader();
}

static WebServer::THandlerFunction sameSite(void (*handler)()) {
  return [handler]() {
    if (isCrossSite()) {
      server.send(403, "text/plain", "Cross-site request blocked");
    } else {
      handler();
    }
  };
}

static void handleRoot() {
  server.sendHeader("Cache-Control", "no-cache");
  server.sendHeader("ETag", kWebUiEtag);
  if (server.header("If-None-Match").indexOf(kWebUiEtag) >= 0) {
    server.send(304);
    return;
  }
  server.sendHeader("Content-Encoding", "gzip");
  server.send_P(200, "text/html; charset=utf-8",
                reinterpret_cast<const char *>(kWebUiHtmlGz), kWebUiHtmlGzLen);
}

static void handleCaptive() {
  server.sendHeader("Location", String("http://") + WiFi.softAPIP().toString() + "/", true);
  server.send(302, "text/plain", "");
}

static void handleStatus() {
  bool staOk = (WiFi.status() == WL_CONNECTED);
  String staIp = staOk ? WiFi.localIP().toString() : "";
  int rssi = staOk ? WiFi.RSSI() : 0;
  String json = "{";
  json += "\"ver\":\"" + String(ESP_KVM_VERSION) + "\",";
  unsigned long mountMs = (gUsbMounted && gUsbMountedAtMs > 0) ? (millis() - gUsbMountedAtMs) : 0;
  json += "\"usb\":" + String(gUsbMounted ? "true" : "false") + ",";
  json += "\"usbSuspended\":" + String(gUsbSuspended ? "true" : "false") + ",";
  json += "\"usbMountMs\":" + String(mountMs) + ",";
  json += "\"caps\":" + String(gCapsLock ? "true" : "false") + ",";
  json += "\"num\":" + String(gNumLock ? "true" : "false") + ",";
  json += "\"jiggle\":" + String(gJiggleEnabled ? "true" : "false") + ",";
  json += "\"jiggleSec\":" + String(gJiggleIntervalSec) + ",";
  json += "\"jiggleCnt\":" + String(gJiggleCount) + ",";
  json += "\"apSsid\":\"" + jsonEscape(gApSsid) + "\",";
  json += "\"apDefault\":" + String(gApPass == kDefaultApPass ? "true" : "false") + ",";
  json += "\"apIp\":\"" + WiFi.softAPIP().toString() + "\",";
  json += "\"staSsid\":\"" + jsonEscape(gSavedSsid) + "\",";
  json += "\"staIp\":\"" + staIp + "\",";
  json += "\"rssi\":" + String(rssi) + ",";
  json += "\"clients\":" + String(WiFi.softAPgetStationNum()) + ",";
  json += "\"heap\":" + String(ESP.getFreeHeap());
  json += "}";
  server.send(200, "application/json", json);
}

static void runEvents(uint32_t session, const String &body) {
  int start = 0;
  while (start < static_cast<int>(body.length())) {
    int nl = body.indexOf('\n', start);
    if (nl < 0) nl = body.length();
    String line = body.substring(start, nl);
    line.trim();
    if (line.length() > 0) {
      if (line.startsWith("KD ") || line.startsWith("MD ")) takeHold(session);
      // A phone that lost the hold must not let go of the new holder's keys
      bool lateRelease = (line.startsWith("KU ") || line.startsWith("MU ")) && session != gHoldOwner;
      if (line == "KR") {
        if (session == gHoldOwner) releaseEverything();
      } else if (!lateRelease) {
        processEventLine(line);
      }
    }
    start = nl + 1;
    noteProgress();
  }
  noteInput(session);
}

static void typeText(uint32_t session, const String &text, long holdMs) {
  if (holdMs < 4) {
    typeFast(text);
  } else {
    holdMs = min(holdMs, 60L);
    for (char c : text) typeChar(c, holdMs, max(4L, holdMs - 2));
  }
  noteInput(session);
}

static void handleEv() {
  uint32_t session = sessionId();
  if (!alreadyHandled(session, sequenceNumber())) runEvents(session, server.arg("plain"));
  server.send(200, "text/plain", "OK");
}

static void handleType() {
  uint32_t session = sessionId();
  if (!alreadyHandled(session, sequenceNumber())) {
    typeText(session, server.arg("plain"), server.hasArg("delay") ? server.arg("delay").toInt() : 12);
  }
  server.send(200, "text/plain", "OK");
}

static void handleSocket() {
  String key = server.header("Sec-WebSocket-Key");
  if (key.isEmpty() || sessionId() == 0) {
    server.send(400, "text/plain", "Needs a WebSocket client and ?s=<session>");
    return;
  }
  server.acceptSocket(key, sessionId());
}

// "<n>\n<event lines>" does what POST /api/ev does, "<n> <delay>\n<text>" what POST /api/type
// does. Returns <n> once everything in the message has reached the host, or 0 if it made no sense.
static uint32_t handleMessage(uint32_t session, const String &message) {
  int nl = message.indexOf('\n');
  if (nl < 0) return 0;
  unsigned int seq = 0;
  int holdMs = 0;
  int fields = sscanf(message.substring(0, nl).c_str(), "%u %d", &seq, &holdMs);
  if (fields < 1) return 0;
  if (!alreadyHandled(session, seq)) {
    String body = message.substring(nl + 1);
    if (fields == 2) {
      typeText(session, body, holdMs);
    } else {
      runEvents(session, body);
    }
  }
  return seq;
}

static void handleJiggle() {
  if (server.hasArg("enabled")) {
    gJiggleEnabled = (server.arg("enabled") == "1" || server.arg("enabled") == "true");
    gLastJiggleMs = millis();
  }
  if (server.hasArg("interval")) {
    gJiggleIntervalSec = static_cast<uint32_t>(constrain(server.arg("interval").toInt(), 5, 300));
  }
  server.send(200, "text/plain",
              gJiggleEnabled ? ("Keep-Awake ON (every " + String(gJiggleIntervalSec) + "s)")
                             : "Keep-Awake OFF");
}

static void handleWifi() {
  bool clear = server.arg("clear") == "1";
  prefs.begin("kvm", false);
  if (clear) {
    prefs.remove("ssid");
    prefs.remove("pass");
    prefs.end();
    gSavedSsid = "";
    WiFi.disconnect(false, true);
    server.send(200, "text/plain", "Home Wi-Fi forgotten. Hotspot stays active.");
    return;
  }
  String ssid = server.arg("ssid");
  String pass = server.arg("pass");
  ssid.trim();
  if (ssid.length() == 0) {
    prefs.end();
    server.send(400, "text/plain", "SSID cannot be empty");
    return;
  }
  if (ssid.length() > 32 || pass.length() > 64) {
    prefs.end();
    server.send(400, "text/plain", "Wi-Fi name (32) or password (64) is too long");
    return;
  }
  prefs.putString("ssid", ssid);
  prefs.putString("pass", pass);
  prefs.end();
  gSavedSsid = ssid;
  // Reply first: joining can move the hotspot to another channel
  server.send(200, "text/plain", "Connecting to " + ssid + "...");
  WiFi.begin(ssid.c_str(), pass.c_str());
}

static void handleApConfig() {
  String ssid = server.arg("ssid");
  String pass = server.arg("pass");
  ssid.trim();
  if (ssid.length() < 1 || ssid.length() > 31) {
    server.send(400, "text/plain", "Hotspot name must be 1-31 chars");
    return;
  }
  if (pass.length() < 8 || pass.length() > 63) {
    server.send(400, "text/plain", "Hotspot password must be 8-63 chars");
    return;
  }
  prefs.begin("kvm", false);
  prefs.putString("ap_ssid", ssid);
  prefs.putString("ap_pass", pass);
  prefs.end();
  server.send(200, "text/plain", "Saved! Rebooting hotspot as \"" + ssid + "\"...");
  gRebootPending = true;
  gRebootToBootloader = false;
  gRebootAtMs = millis() + 400;
}

// An ESP32-S3 app image has the app descriptor magic right after its headers. A
// merged factory image also starts with 0xE9 but would leave the board unbootable.
static bool isAppImage(const HTTPUpload &upload) {
  static constexpr uint8_t kAppDescMagic[] = {0x32, 0x54, 0xCD, 0xAB};
  static constexpr uint8_t kChipEsp32S3 = 9;
  return upload.currentSize >= 36 && upload.buf[0] == 0xE9 && upload.buf[12] == kChipEsp32S3 &&
         memcmp(upload.buf + 32, kAppDescMagic, sizeof(kAppDescMagic)) == 0;
}

static void handleOtaUpload() {
  static bool firstChunk = false;
  if (!server.hasUpload() || isCrossSite()) return;
  HTTPUpload &upload = server.upload();
  noteProgress();
  if (upload.status == UPLOAD_FILE_START) {
    firstChunk = true;
    releaseEverything();
    gOtaOk = false;
    gOtaError = "";
    if (!Update.begin(UPDATE_SIZE_UNKNOWN, U_FLASH)) gOtaError = Update.errorString();
  } else if (upload.status == UPLOAD_FILE_WRITE) {
    if (firstChunk && gOtaError.isEmpty() && !isAppImage(upload)) {
      Update.abort();
      gOtaError = "Not an ESP32-S3 app image (use firmware.bin, not the merged one)";
    }
    firstChunk = false;
    if (gOtaError.isEmpty()) {
      if (Update.write(upload.buf, upload.currentSize) != upload.currentSize) {
        gOtaError = Update.errorString();
      }
    }
  } else if (upload.status == UPLOAD_FILE_END) {
    gOtaOk = gOtaError.isEmpty() && !firstChunk;
  } else if (upload.status == UPLOAD_FILE_ABORTED) {
    Update.abort();
    gOtaOk = false;
    gOtaError = "Upload aborted";
  }
}

static void handleOtaDone() {
  // Switch the boot slot only now that the whole request has arrived
  if (gOtaOk && !Update.end(true)) {
    gOtaOk = false;
    gOtaError = Update.errorString();
  }
  if (gOtaOk) {
    server.send(200, "text/plain", "OTA updated! Rebooting...");
    gRebootPending = true;
    gRebootToBootloader = false;
    gRebootAtMs = millis() + 400;
  } else {
    server.send(500, "text/plain", "OTA failed: " + (gOtaError.isEmpty() ? String("unknown") : gOtaError));
  }
}

static void handleBootloader() {
  server.send(200, "text/plain", "Rebooting to USB ROM flash mode...");
  gRebootPending = true;
  gRebootToBootloader = true;
  gRebootAtMs = millis() + 300;
}

static void resetNetworkDefaults() {
  prefs.begin("kvm", false);
  prefs.clear();
  prefs.end();
  delay(100);
  esp_restart();
}

static void startWifi() {
  prefs.begin("kvm", true);
  gApSsid = prefs.getString("ap_ssid", kDefaultApSsid);
  gApPass = prefs.getString("ap_pass", kDefaultApPass);
  gSavedSsid = prefs.getString("ssid", "");
  String staPass = prefs.getString("pass", "");
  prefs.end();

  WiFi.persistent(false);  // credentials live in Preferences
  WiFi.setHostname(kMdnsHost);
  WiFi.mode(WIFI_AP_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(false);  // see retryHomeWifi()
  WiFi.softAP(gApSsid.c_str(), gApPass.c_str());
  delay(100);

  dnsServer.start(53, "*", WiFi.softAPIP());

  if (gSavedSsid.length() > 0) {
    WiFi.begin(gSavedSsid.c_str(), staPass.c_str());
  }
}

// Searching for a home network sweeps every channel and stalls the hotspot, so
// never do it while someone is controlling the host through the hotspot.
static void retryHomeWifi() {
  static unsigned long lastTryMs = 0;
  if (gSavedSsid.length() == 0 || WiFi.status() == WL_CONNECTED || WiFi.softAPgetStationNum() > 0) {
    lastTryMs = millis();
    return;
  }
  if (millis() - lastTryMs < 20000) return;
  lastTryMs = millis();
  WiFi.reconnect();
}

void setup() {
  pinMode(kBootBtnPin, INPUT_PULLUP);

  USB.manufacturerName("ESP-KVM");
  USB.productName("ESP-KVM Keyboard & Mouse");
  USB.onEvent(onUsbEvent);
  Keyboard.onEvent(onKeyboardEvent);
  Keyboard.begin();
  Mouse.begin();
  Consumer.begin();
  Console.begin();
  // Without this bit hosts refuse the wake-up signal
  USB.usbAttributes(TUSB_DESC_CONFIG_ATT_SELF_POWERED | TUSB_DESC_CONFIG_ATT_REMOTE_WAKEUP);
  USB.begin();

  startWifi();

  server.on("/", HTTP_GET, handleRoot);
  server.on("/api/status", HTTP_GET, handleStatus);
  server.on("/api/ev", HTTP_POST, sameSite(handleEv));
  server.on("/api/type", HTTP_POST, sameSite(handleType));
  server.on("/api/ws", HTTP_GET, sameSite(handleSocket));
  server.onMessage(handleMessage);
  server.on("/api/jiggle", HTTP_POST, sameSite(handleJiggle));
  server.on("/api/wifi", HTTP_POST, sameSite(handleWifi));
  server.on("/api/ap", HTTP_POST, sameSite(handleApConfig));
  server.on("/api/ota", HTTP_POST, sameSite(handleOtaDone), handleOtaUpload);
  server.on("/api/bootloader", HTTP_POST, sameSite(handleBootloader));

  server.on("/hotspot-detect.html", HTTP_GET, handleRoot);
  server.on("/generate_204", HTTP_GET, handleCaptive);
  server.on("/connecttest.txt", HTTP_GET, handleCaptive);
  server.onNotFound(handleCaptive);

  static const char *kHeaders[] = {"Origin", "If-None-Match", "Sec-WebSocket-Key"};
  server.collectHeaders(kHeaders, 3);
  server.begin();

  noteProgress();
  static esp_timer_handle_t stuckTimer;
  esp_timer_create_args_t timerArgs = {};
  timerArgs.callback = restartIfStuck;
  timerArgs.name = "stuck";
  if (esp_timer_create(&timerArgs, &stuckTimer) == ESP_OK) {
    esp_timer_start_periodic(stuckTimer, 5000000);
  }
}

static String gSerialLine;
static bool gBtnDown = false;
static unsigned long gBtnDownMs = 0;

void loop() {
  noteProgress();
  dnsServer.processNextRequest();
  server.handleClient();
  retryHomeWifi();

  if (!gMdnsStarted && WiFi.status() == WL_CONNECTED) {
    if (MDNS.begin(kMdnsHost)) {
      MDNS.addService("http", "tcp", 80);
      gMdnsStarted = true;
    }
  }

  if (gHoldOwner != 0 && anythingHeld() && millis() - gHoldSeenMs > kHoldTimeoutMs) {
    releaseEverything();
  }
  if (gUsbMounted && !gUsbSuspended) {
    if (gKeysDirty) syncKeys();
    if (gButtonsDirty) syncButtons();
    if (gMediaDirty) releaseMedia();
  }

  // Keep-Awake hardware mouse jiggler (subtle +1/-1 px nudge)
  if (gJiggleEnabled && gUsbMounted && !gUsbSuspended) {
    unsigned long now = millis();
    if (now - gLastJiggleMs >= gJiggleIntervalSec * 1000UL) {
      gLastJiggleMs = now;
      sendMouseReport(1, 0, 0, 0);
      delay(15);
      sendMouseReport(-1, 0, 0, 0);
      gJiggleCount++;
    }
  }

  // Physical BOOT button (GPIO 0): short press toggles Keep-Awake, 5s hold resets Wi-Fi/AP
  bool pressed = (digitalRead(kBootBtnPin) == LOW);
  if (pressed && !gBtnDown) {
    gBtnDown = true;
    gBtnDownMs = millis();
  } else if (!pressed && gBtnDown) {
    unsigned long dur = millis() - gBtnDownMs;
    gBtnDown = false;
    if (dur >= 50 && dur < 1500) {
      gJiggleEnabled = !gJiggleEnabled;
      gLastJiggleMs = millis();
    }
  } else if (pressed && gBtnDown && (millis() - gBtnDownMs >= 5000)) {
    resetNetworkDefaults();
  }

  while (Console.available() > 0) {
    char c = static_cast<char>(Console.read());
    if (c == '\r') continue;
    if (c == '\n') {
      gSerialLine.trim();
      if (gSerialLine == "STATUS") {
        Console.printf("ESP-KVM v%s usb=%d ap=%s(%s) sta=%s jiggle=%d\n",
                      ESP_KVM_VERSION, gUsbMounted ? 1 : 0,
                      gApSsid.c_str(), WiFi.softAPIP().toString().c_str(),
                      WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString().c_str() : "none",
                      gJiggleEnabled ? 1 : 0);
      } else if (gSerialLine == "RESET_WIFI") {
        Console.println("Resetting Wi-Fi & AP settings...");
        Console.flush();
        resetNetworkDefaults();
      } else if (gSerialLine == "BOOTLOADER") {
        Console.println("Rebooting to ROM download mode...");
        Console.flush();
        delay(100);
        usb_persist_restart(RESTART_BOOTLOADER);
      }
      gSerialLine = "";
    } else if (gSerialLine.length() < 64) {
      gSerialLine += c;
    }
  }

  if (gRebootPending && millis() >= gRebootAtMs) {
    releaseEverything();
    if (gRebootToBootloader) {
      usb_persist_restart(RESTART_BOOTLOADER);
    } else {
      esp_restart();
    }
  }

  delay(1);
}
