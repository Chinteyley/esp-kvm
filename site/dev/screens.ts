/** Stand-ins for the two canvases the page paints. Only used by the bench and the still captures. */
export function canvasOf(width: number, height: number) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

/** For the stills: screens without text that light the room like the page's own do. */
function fill(c: HTMLCanvasElement, color: string) {
  const g = c.getContext("2d")!;
  g.fillStyle = color;
  g.fillRect(0, 0, c.width, c.height);
}

export function paintMonitor(c: HTMLCanvasElement, what: "login" | "bios" | "blank", typed = "•••••••") {
  const g = c.getContext("2d")!;
  if (what === "blank") {
    // The shapes of the page's login, so nothing flashes before the page has painted its own over them.
    fill(c, "#031f38");
    g.fillStyle = "#e6edf2";
    g.fill(new Path2D("M640 200a90 90 0 1 0 .1 0M260 500h640v104H260z"));
    return;
  }
  const sky = g.createLinearGradient(0, 0, 0, c.height);
  sky.addColorStop(0, what === "bios" ? "#0a2a8a" : "#265478");
  sky.addColorStop(1, what === "bios" ? "#0a2a8a" : "#4486ac");
  g.fillStyle = sky;
  g.fillRect(0, 0, c.width, c.height);
  const text = (s: string, y: number, size: number, weight: number) => {
    g.font = `${weight} ${size}px 'Atkinson Hyperlegible Next', sans-serif`;
    g.fillText(s, c.width / 2, y);
  };
  g.fillStyle = "#eef5f9";
  g.textAlign = "center";
  g.textBaseline = "middle";
  text(what === "bios" ? "Setup" : "2:04", 120, 110, 500);
  g.beginPath();
  g.arc(640, 320, 70, 0, 7);
  g.fill();
  text("Server admin", 440, 48, 650);
  text("Enter password", 640, 36, 500);
  g.beginPath();
  g.roundRect(400, 500, 480, 80, 10);
  g.fill();
  g.fillStyle = "#0f1c25";
  g.textAlign = "left";
  g.font = "700 44px sans-serif";
  g.fillText(typed, 430, 540);
}

export function paintPhone(c: HTMLCanvasElement, what: "keys" | "blank", down = "") {
  const g = c.getContext("2d")!;
  if (what === "blank") return fill(c, "#34414b");
  g.fillStyle = "#16222c";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#4fd0ee";
  g.font = "600 40px 'Atkinson Hyperlegible Next', sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("Connected", c.width / 2, 150);
  const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  rows.forEach((row, r) => {
    [...row].forEach((k, i) => {
      const x = 14 + i * 56 + r * 26;
      const y = 820 + r * 110;
      g.fillStyle = k === down ? "#4fd0ee" : "#2a3c4a";
      g.beginPath();
      g.roundRect(x, y, 50, 94, 8);
      g.fill();
      g.fillStyle = k === down ? "#04222b" : "#eef5f9";
      g.fillText(k, x + 25, y + 50);
    });
  });
}
