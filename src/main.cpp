#include <Arduino.h>
#include <DNSServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <USB.h>
#include <USBHIDConsumerControl.h>
#include <USBHIDKeyboard.h>
#include <USBHIDMouse.h>
#include <Update.h>
#include <WebServer.h>
#include <WiFi.h>

#include "esp32-hal-tinyusb.h"
#include "tusb.h"
#include "web_ui.h"

#ifndef ESP_KVM_VERSION
#define ESP_KVM_VERSION "1.0.0"
#endif

static constexpr char kDefaultApSsid[] = "ESP-KVM";
static constexpr char kDefaultApPass[] = "12345678";
static constexpr char kMdnsHost[] = "esp-kvm";
static constexpr int kBootBtnPin = 0;

static USBHIDKeyboard Keyboard;
static USBHIDMouse Mouse;
static USBHIDConsumerControl Consumer;
static WebServer server(80);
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

static void tryRemoteWakeup() {
  if (tud_suspended()) {
    tud_remote_wakeup();
    delay(25);
  }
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

static void sendKeyTap(uint8_t mod, uint8_t hid, uint16_t holdMs = 18) {
  KeyReport rep = {};
  rep.modifiers = mod;
  rep.keys[0] = hid;
  Keyboard.sendReport(&rep);
  delay(holdMs);
  KeyReport empty = {};
  Keyboard.sendReport(&empty);
  delay(8);
}

static void sendConsumerTap(uint16_t code) {
  Consumer.press(code);
  delay(25);
  Consumer.release();
  delay(10);
}

static void moveMouseClamped(int dx, int dy, int wheel, int pan) {
  while (dx != 0 || dy != 0 || wheel != 0 || pan != 0) {
    int8_t sx = static_cast<int8_t>(constrain(dx, -127, 127));
    int8_t sy = static_cast<int8_t>(constrain(dy, -127, 127));
    int8_t sw = static_cast<int8_t>(constrain(wheel, -127, 127));
    int8_t sp = static_cast<int8_t>(constrain(pan, -127, 127));
    Mouse.move(sx, sy, sw, sp);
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
    Keyboard.releaseAll();
    Mouse.release(MOUSE_ALL);
    Consumer.release();
    return;
  }
  if (line == "WAKE") {
    tryRemoteWakeup();
    sendKeyTap(0x02, 0x00, 24);
    Mouse.move(2, 0);
    delay(15);
    Mouse.move(-2, 0);
    return;
  }
  if (gUsbSuspended) {
    tryRemoteWakeup();
  }

  unsigned int a = 0, b = 0;
  int dx = 0, dy = 0, wh = 0, pan = 0;
  if (strncmp(s, "KD ", 3) == 0 && sscanf(s + 3, "%x", &a) == 1) {
    Keyboard.pressRaw(static_cast<uint8_t>(a));
  } else if (strncmp(s, "KU ", 3) == 0 && sscanf(s + 3, "%x", &a) == 1) {
    Keyboard.releaseRaw(static_cast<uint8_t>(a));
  } else if (strncmp(s, "KP ", 3) == 0 && sscanf(s + 3, "%x %x", &a, &b) == 2) {
    sendKeyTap(static_cast<uint8_t>(a), static_cast<uint8_t>(b));
  } else if (strncmp(s, "CC ", 3) == 0 && sscanf(s + 3, "%x", &a) == 1) {
    sendConsumerTap(static_cast<uint16_t>(a));
  } else if (strncmp(s, "MM ", 3) == 0) {
    int n = sscanf(s + 3, "%d %d %d %d", &dx, &dy, &wh, &pan);
    if (n >= 3) {
      moveMouseClamped(dx, dy, wh, n == 4 ? pan : 0);
    }
  } else if (strncmp(s, "MC ", 3) == 0 && sscanf(s + 3, "%u", &a) == 1) {
    Mouse.click(static_cast<uint8_t>(a));
  } else if (strncmp(s, "MD ", 3) == 0 && sscanf(s + 3, "%u", &a) == 1) {
    Mouse.press(static_cast<uint8_t>(a));
  } else if (strncmp(s, "MU ", 3) == 0 && sscanf(s + 3, "%u", &a) == 1) {
    Mouse.release(static_cast<uint8_t>(a));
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

static void handleRoot() {
  server.sendHeader("Content-Encoding", "gzip");
  server.sendHeader("Cache-Control", "no-cache");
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

static void handleEv() {
  String body = server.arg("plain");
  int start = 0;
  while (start < static_cast<int>(body.length())) {
    int nl = body.indexOf('\n', start);
    if (nl < 0) nl = body.length();
    String line = body.substring(start, nl);
    line.trim();
    if (line.length() > 0) {
      processEventLine(line);
    }
    start = nl + 1;
  }
  server.send(200, "text/plain", "OK");
}

static void handleType() {
  String body = server.arg("plain");
  int keyDelay = server.hasArg("delay") ? constrain(server.arg("delay").toInt(), 4, 60) : 12;
  for (size_t i = 0; i < body.length(); i++) {
    uint8_t c = static_cast<uint8_t>(body[i]);
    if (c == '\r') continue;
    if (c == '\n') {
      sendKeyTap(0, 0x28, static_cast<uint16_t>(keyDelay));
    } else if (c == '\t') {
      sendKeyTap(0, 0x2B, static_cast<uint16_t>(keyDelay));
    } else if (c >= 0x20 && c <= 0x7E) {
      Keyboard.press(c);
      delay(keyDelay);
      Keyboard.release(c);
      delay(max(4, keyDelay - 2));
    }
  }
  Keyboard.releaseAll();
  server.send(200, "text/plain", "OK");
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
  prefs.putString("ssid", ssid);
  prefs.putString("pass", pass);
  prefs.end();
  gSavedSsid = ssid;
  WiFi.begin(ssid.c_str(), pass.c_str());
  server.send(200, "text/plain", "Connecting to " + ssid + "...");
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

static void handleOtaUpload() {
  HTTPUpload &upload = server.upload();
  if (upload.status == UPLOAD_FILE_START) {
    gOtaOk = false;
    gOtaError = "";
    if (!Update.begin(UPDATE_SIZE_UNKNOWN, U_FLASH)) {
      gOtaError = Update.errorString();
    }
  } else if (upload.status == UPLOAD_FILE_WRITE) {
    if (gOtaError.isEmpty()) {
      if (Update.write(upload.buf, upload.currentSize) != upload.currentSize) {
        gOtaError = Update.errorString();
      }
    }
  } else if (upload.status == UPLOAD_FILE_END) {
    if (gOtaError.isEmpty()) {
      if (Update.end(true)) {
        gOtaOk = true;
      } else {
        gOtaError = Update.errorString();
      }
    }
  } else if (upload.status == UPLOAD_FILE_ABORTED) {
    Update.abort();
    gOtaError = "Upload aborted";
  }
}

static void handleOtaDone() {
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

  WiFi.mode(WIFI_AP_STA);
  WiFi.setHostname(kMdnsHost);
  WiFi.softAP(gApSsid.c_str(), gApPass.c_str());
  delay(100);

  dnsServer.start(53, "*", WiFi.softAPIP());

  if (gSavedSsid.length() > 0) {
    WiFi.begin(gSavedSsid.c_str(), staPass.c_str());
  }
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
  USB.begin();

  Serial.begin(115200);

  startWifi();

  server.on("/", HTTP_GET, handleRoot);
  server.on("/api/status", HTTP_GET, handleStatus);
  server.on("/api/ev", HTTP_POST, handleEv);
  server.on("/api/type", HTTP_POST, handleType);
  server.on("/api/jiggle", HTTP_POST, handleJiggle);
  server.on("/api/wifi", HTTP_POST, handleWifi);
  server.on("/api/ap", HTTP_POST, handleApConfig);
  server.on("/api/ota", HTTP_POST, handleOtaDone, handleOtaUpload);
  server.on("/api/bootloader", HTTP_POST, handleBootloader);

  server.on("/hotspot-detect.html", HTTP_GET, handleRoot);
  server.on("/generate_204", HTTP_GET, handleCaptive);
  server.on("/connecttest.txt", HTTP_GET, handleCaptive);
  server.onNotFound(handleCaptive);

  server.begin();
}

static String gSerialLine;
static bool gBtnDown = false;
static unsigned long gBtnDownMs = 0;

void loop() {
  dnsServer.processNextRequest();
  server.handleClient();

  if (!gMdnsStarted && WiFi.status() == WL_CONNECTED) {
    if (MDNS.begin(kMdnsHost)) {
      MDNS.addService("http", "tcp", 80);
      gMdnsStarted = true;
    }
  }

  // Keep-Awake hardware mouse jiggler (subtle +1/-1 px nudge)
  if (gJiggleEnabled && gUsbMounted) {
    unsigned long now = millis();
    if (now - gLastJiggleMs >= gJiggleIntervalSec * 1000UL) {
      gLastJiggleMs = now;
      Mouse.move(1, 0);
      delay(15);
      Mouse.move(-1, 0);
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

  while (Serial.available() > 0) {
    char c = static_cast<char>(Serial.read());
    if (c == '\r') continue;
    if (c == '\n') {
      gSerialLine.trim();
      if (gSerialLine == "STATUS") {
        Serial.printf("ESP-KVM v%s usb=%d ap=%s(%s) sta=%s jiggle=%d\n",
                      ESP_KVM_VERSION, gUsbMounted ? 1 : 0,
                      gApSsid.c_str(), WiFi.softAPIP().toString().c_str(),
                      WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString().c_str() : "none",
                      gJiggleEnabled ? 1 : 0);
      } else if (gSerialLine == "RESET_WIFI") {
        Serial.println("Resetting Wi-Fi & AP settings...");
        Serial.flush();
        resetNetworkDefaults();
      } else if (gSerialLine == "BOOTLOADER") {
        Serial.println("Rebooting to ROM download mode...");
        Serial.flush();
        delay(100);
        usb_persist_restart(RESTART_BOOTLOADER);
      }
      gSerialLine = "";
    } else if (gSerialLine.length() < 64) {
      gSerialLine += c;
    }
  }

  if (gRebootPending && millis() >= gRebootAtMs) {
    if (gRebootToBootloader) {
      usb_persist_restart(RESTART_BOOTLOADER);
    } else {
      esp_restart();
    }
  }

  delay(1);
}
