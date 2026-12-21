// A world map in SVG, drawn from /world.json (country outlines, no map tiles, nothing from another
// site). Drag to move, wheel or pinch to zoom, buttons for the same. Pins keep their size on screen.
import { project, SIZE, unproject } from "/geo.js";

const NS = "http://www.w3.org/2000/svg";
let world = null;

function loadWorld() {
  world ??= fetch("/world.json", { credentials: "same-origin" }).then((response) => {
    if (!response.ok) throw new Error("The world map did not load.");
    return response.json();
  });
  return world;
}

const svg = (tag, attributes = {}) => {
  const element = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
};

export class WorldMap {
  // pins: [{ lat, lon, label, kind ("place" | "stay" | "activity" | a trip status), number, onClick }]
  constructor(container, { onPick = null } = {}) {
    this.container = container;
    this.onPick = onPick;
    this.picking = false;
    this.pins = [];
    this.pinActions = new Map();
    this.highlight = new Set();
    container.classList.add("world-map");
    this.svg = svg("svg", { role: "img", "aria-label": "Map" });
    this.land = svg("g", { class: "land" });
    this.lines = svg("g", { class: "route" });
    this.marks = svg("g", { class: "pins" });
    this.svg.append(this.land, this.lines, this.marks);
    const controls = document.createElement("div");
    controls.className = "map-controls";
    for (const [label, title, action] of [["+", "Zoom in", () => this.zoom(1 / 1.6)], ["−", "Zoom out", () => this.zoom(1.6)], ["⤢", "Show all", () => this.fit()]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.title = title;
      button.setAttribute("aria-label", title);
      button.addEventListener("click", action);
      controls.append(button);
    }
    this.hint = document.createElement("p");
    this.hint.className = "map-hint";
    this.hint.hidden = true;
    container.replaceChildren(this.svg, controls, this.hint);
    this.view = { x: 0, y: 120, w: SIZE };
    this.listen();
    this.ready = loadWorld().then((data) => {
      this.countries = data.countries.map(({ code, name, d }) => {
        const path = svg("path", { d, "data-code": code ?? "" });
        const title = svg("title");
        title.textContent = name;
        path.append(title);
        return path;
      });
      this.land.replaceChildren(...this.countries);
      this.paintCountries();
      this.apply();
    }).catch((error) => {
      this.hint.textContent = error.message;
      this.hint.hidden = false;
    });
    new ResizeObserver(() => this.apply()).observe(container);
  }

  // Map units per screen pixel.
  scale() {
    return this.view.w / Math.max(1, this.container.clientWidth);
  }

  apply() {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const h = this.view.w * (height / width);
    this.view.y = Math.min(Math.max(this.view.y, -h / 2), SIZE - h / 2);
    this.svg.setAttribute("viewBox", `${this.view.x} ${this.view.y} ${this.view.w} ${h}`);
    const unit = this.scale();
    this.land.setAttribute("stroke-width", 0.8 * unit);
    for (const mark of this.marks.children) {
      const circle = mark.querySelector("circle");
      circle.setAttribute("r", Number(mark.dataset.r) * unit);
      circle.setAttribute("stroke-width", 2 * unit);
      const text = mark.querySelector("text");
      if (text) text.setAttribute("font-size", 11 * unit);
    }
    for (const line of this.lines.children) {
      line.setAttribute("stroke-width", 2.5 * unit);
      line.setAttribute("stroke-dasharray", `${6 * unit} ${5 * unit}`);
    }
  }

  zoom(factor, cx = null, cy = null) {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    const centerX = cx ?? this.view.x + this.view.w / 2;
    const centerY = cy ?? this.view.y + (this.view.w * height) / width / 2;
    const w = Math.min(SIZE * 1.2, Math.max(0.02, this.view.w * factor));
    const ratio = w / this.view.w;
    this.view = { x: centerX - (centerX - this.view.x) * ratio, y: centerY - (centerY - this.view.y) * ratio, w };
    this.apply();
  }

  // Map units under a pointer.
  point(event) {
    const rect = this.svg.getBoundingClientRect();
    const unit = this.scale();
    return [this.view.x + (event.clientX - rect.left) * unit, this.view.y + (event.clientY - rect.top) * unit];
  }

  listen() {
    const pointers = new Map();
    let moved = 0;
    let pinch = null;
    this.svg.addEventListener("pointerdown", (event) => {
      this.svg.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, [event.clientX, event.clientY]);
      if (pointers.size === 1) moved = 0;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = Math.hypot(a[0] - b[0], a[1] - b[1]);
      }
    });
    this.svg.addEventListener("pointermove", (event) => {
      const last = pointers.get(event.pointerId);
      if (!last) return;
      const dx = event.clientX - last[0];
      const dy = event.clientY - last[1];
      pointers.set(event.pointerId, [event.clientX, event.clientY]);
      if (pointers.size === 2 && pinch) {
        const [a, b] = [...pointers.values()];
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
        this.zoom(pinch / Math.max(1, distance), ...this.point({ clientX: (a[0] + b[0]) / 2, clientY: (a[1] + b[1]) / 2 }));
        pinch = distance;
        moved += 10;
        return;
      }
      moved += Math.abs(dx) + Math.abs(dy);
      const unit = this.scale();
      this.view.x -= dx * unit;
      this.view.y -= dy * unit;
      this.apply();
    });
    const end = (event) => {
      pointers.delete(event.pointerId);
      if (pointers.size < 2) pinch = null;
    };
    this.svg.addEventListener("pointerup", (event) => {
      const wasClick = pointers.size === 1 && moved < 6;
      end(event);
      if (!wasClick) return;
      // With pointer capture the event target is the svg: find the pin under the pointer.
      const pin = document.elementFromPoint(event.clientX, event.clientY)?.closest?.(".pin");
      if (pin && this.pinActions.has(pin)) return this.pinActions.get(pin)();
      if (this.picking && this.onPick) {
        const [x, y] = this.point(event);
        const [lat, lon] = unproject(((x % SIZE) + SIZE) % SIZE, y);
        this.onPick({ lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5 });
      }
    });
    this.svg.addEventListener("pointercancel", end);
    this.svg.addEventListener("wheel", (event) => {
      event.preventDefault();
      this.zoom(event.deltaY > 0 ? 1.25 : 0.8, ...this.point(event));
    }, { passive: false });
  }

  setPicking(on, hint = "Tap the map to place a pin.") {
    this.picking = on;
    this.container.classList.toggle("picking", on);
    this.hint.textContent = hint;
    this.hint.hidden = !on;
  }

  // Countries with a place of the trip are tinted.
  setCountries(codes) {
    this.highlight = new Set(codes.filter(Boolean));
    this.paintCountries();
  }

  paintCountries() {
    for (const path of this.countries ?? []) path.classList.toggle("visited", this.highlight.has(path.dataset.code));
  }

  setPins(pins, { route = [] } = {}) {
    this.pins = pins.filter((pin) => Number.isFinite(pin.lat) && Number.isFinite(pin.lon));
    this.pinActions = new Map();
    const marks = this.pins.map((pin) => {
      const [x, y] = project(pin.lat, pin.lon);
      const group = svg("g", { class: `pin pin-${pin.kind}`, transform: `translate(${x} ${y})` });
      group.dataset.r = pin.number ? 9 : pin.kind === "activity" ? 5 : 7;
      group.append(svg("circle", { r: 1 }));
      if (pin.number) {
        const text = svg("text", { "text-anchor": "middle", dy: "0.35em" });
        text.textContent = pin.number;
        group.append(text);
      }
      const title = svg("title");
      title.textContent = pin.label;
      group.append(title);
      if (pin.onClick) {
        group.setAttribute("tabindex", "0");
        group.setAttribute("role", "button");
        group.setAttribute("aria-label", pin.label);
        this.pinActions.set(group, pin.onClick);
        group.addEventListener("keydown", (event) => { if (event.key === "Enter") pin.onClick(); });
      }
      return group;
    });
    marks.sort((a, b) => Number(a.dataset.r) - Number(b.dataset.r));
    this.marks.replaceChildren(...marks);
    const points = route.filter((p) => Number.isFinite(p.lat)).map(({ lat, lon }) => project(lat, lon).join(",")).join(" ");
    this.lines.replaceChildren(...(route.length > 1 ? [svg("polyline", { points, fill: "none" })] : []));
    this.apply();
  }

  // Zoom to the pins, or to the whole world without them.
  fit() {
    if (this.pins.length === 0) {
      this.view = { x: 0, y: 120, w: SIZE };
      return this.apply();
    }
    const xy = this.pins.map(({ lat, lon }) => project(lat, lon));
    const xs = xy.map(([x]) => x);
    const ys = xy.map(([, y]) => y);
    const width = this.container.clientWidth || 600;
    const height = this.container.clientHeight || 360;
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanY = Math.max(...ys) - Math.min(...ys);
    // One pin: about 500 km around it, so the country outlines still show where it is.
    const w = Math.min(SIZE, Math.max(this.pins.length === 1 ? 12 : 3, spanX * 1.5, (spanY * 1.5 * width) / height));
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
    const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    this.view = { x: cx - w / 2, y: cy - (w * height) / width / 2, w };
    this.apply();
  }
}
