import "@fontsource-variable/manrope";
import "./style.css";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import {
  createElement,
  Copy,
  Heart,
  House,
  Instagram,
  LogOut,
  MessageCircle,
  Play,
  Send,
  UserPlus,
  Volume1,
  Users,
  Volume2,
  VolumeX,
} from "lucide";

type Reel = {
  code: string;
  url: string;
  poster: string;
  user: string;
  caption: string;
  pic?: string;
  likes?: number;
  comments?: number;
  liked?: boolean;
};
type Comment = { user: string; pic: string; text: string; at: number; likes: number };
type Done = { id: number; ok: boolean; error?: string; list?: Comment[]; after?: string };
type Action = { Show: { reel: Reel; ms: number } } | { Play: { code: string; on: boolean; ms: number } };
type Source = {
  reels: Reel[];
  done: Done[];
  sheet?: "finding" | "elsewhere" | "opening" | "open" | "closed" | "failed";
  me: string;
  invite?: string;
  drafted?: boolean;
  tapped?: string;
  pick?: { state: "opening" | "elsewhere" | "ready"; reel?: Reel };
  deep?: boolean;
  signedIn: boolean;
  place: "reels" | "login" | "other";
  ready: boolean;
};

const find = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const icon = (i: typeof Play) => createElement(i).outerHTML;
const body = document.body.classList;
const pager = find("#pager"),
  drawer = find("#drawer"),
  scrim = find("#scrim"),
  hint = find("#hint");
const store = {
  get(key: string) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* The app works without remembering. */
    }
  },
};

/* ---------- Player ---------- */

type Slide = { reel: Reel; el: HTMLElement; video: HTMLVideoElement; seekAt: number; waitAt: number; fixing: boolean };
const slides = new Map<string, Slide>();
let queue: Reel[] = []; // This viewer's own feed, not watched yet.
let history: Reel[] = [];
let pos = -1;
let clock = { playing: true, ms: 0, at: performance.now() };
// Phones have volume buttons, so only computers can mute and change the volume here.
const desktopVolume = isTauri() && !/Android/.test(navigator.userAgent);
const savedVolume = Number(store.get("volume") ?? 100);
let volume = savedVolume >= 1 && savedVolume <= 100 ? savedVolume : 100; // Computers only. Phones have buttons.
let sound = !desktopVolume || store.get("sound") !== "off";
let silenced = false; // Autoplay with sound was refused until the next tap.
const EASE = "transform 300ms cubic-bezier(.22,.8,.24,1)";

const current = () => history[pos] as Reel | undefined;
const upcoming = () => history[pos + 1] ?? queue[0];
const position = () => clock.ms + (clock.playing ? performance.now() - clock.at : 0);
const setClock = (playing: boolean, ms: number) =>
  (clock = { playing, ms, at: performance.now() });

/** Fills the screen only when that trims next to nothing. Otherwise shows the whole picture. */
function fit(el: HTMLElement, video: HTMLVideoElement) {
  const shape = video.videoWidth / video.videoHeight,
    screen = pager.clientWidth / pager.clientHeight;
  el.classList.toggle("tall", shape < 0.62);
  el.classList.toggle("fill", Math.min(shape, screen) / Math.max(shape, screen) > 0.93);
}
function slide(reel: Reel): Slide {
  const old = slides.get(reel.code);
  if (old) return old;
  const el = document.createElement("div");
  el.className = "slide";
  el.innerHTML = `<video playsinline loop preload="auto" disablepictureinpicture></video><div class="sign">${icon(Play)}</div><div class="about"><div class="author"><img alt=""><b></b></div><p></p></div><div class="acts"><button data-act="like" aria-label="Like">${icon(Heart)}<span></span></button><button data-act="comments" aria-label="Comments">${icon(MessageCircle)}<span></span></button><button data-act="send" aria-label="Send">${icon(Send)}</button></div>`;
  const video = el.querySelector("video")!;
  el.querySelector("b")!.textContent = reel.user;
  el.querySelector("p")!.textContent = reel.caption;
  const pic = el.querySelector<HTMLImageElement>(".author img")!;
  if (reel.pic) pic.src = reel.pic;
  else pic.hidden = true;
  if (reel.poster) el.style.backgroundImage = `url(${JSON.stringify(reel.poster)})`;
  video.onloadedmetadata = () => fit(el, video);
  video.onloadeddata = () => el.classList.add("ready");
  video.src = reel.url;
  const made = { reel, el, video, seekAt: -1e9, waitAt: 0, fixing: false };
  slides.set(reel.code, made);
  counts(made);
  pager.append(el);
  return made;
}

let settling = 0; // Slides are moving until this time.
let tidying: ReturnType<typeof setTimeout> | undefined;
const place3d = (s: Slide, at: number, drag: number) =>
  (s.el.style.transform = `translate3d(0,calc(${at * 100}% + ${drag}px),0)`);
const around = () =>
  (
    [
      [history[pos - 1], -1],
      [current(), 0],
      [upcoming(), 1],
    ] as [Reel | undefined, number][]
  ).filter((w, i, all) => w[0] && all.findIndex((o) => o[0]?.code === w[0]!.code) === i) as [Reel, number][];
/** Creates and removes videos. Too much work to do while anything is moving. */
function stock() {
  clearTimeout(tidying);
  if (dragging || performance.now() < settling) {
    tidying = setTimeout(stock, 120);
    return;
  }
  const near = around();
  for (const [code, s] of slides)
    if (!near.some(([r]) => r.code === code)) {
      s.video.removeAttribute("src");
      s.video.load();
      s.el.remove();
      slides.delete(code);
    }
  for (const [reel, at] of near) {
    const s = slide(reel);
    s.el.style.transition = "none";
    place3d(s, at, 0);
    if (at !== 0 && s.video.readyState && s.video.currentTime > 0) s.video.currentTime = 0;
  }
}
function layout(drag = 0, animate = false, enter?: { reel: Reel; from: number }) {
  if (enter) {
    // A Reel from a friend arrives from outside, like any other swipe.
    const s = slide(enter.reel);
    s.el.style.transition = "none";
    place3d(s, enter.from, 0);
    void s.el.offsetHeight;
  }
  if (animate) settling = performance.now() + 330;
  const near = around();
  for (const [reel, at] of near) {
    // Only the visible slide is needed at once. Neighbours can wait for the movement to end.
    const s = at === 0 ? slide(reel) : slides.get(reel.code);
    if (!s) continue;
    s.el.style.transition = animate ? EASE : "none";
    place3d(s, at, drag);
  }
  for (const s of slides.values())
    if (!near.some(([r]) => r.code === s.reel.code)) s.el.style.transform = "translate3d(0,-200%,0)";
  if (!drag || animate) stock();
}

/** Keeps the visible video on the shared clock. */
function drive() {
  const reel = current();
  for (const s of slides.values())
    if (s.reel !== reel && s.reel.code !== reel?.code && !s.video.paused) {
      s.video.pause();
    }
  if (!reel) return;
  const s = slide(reel),
    v = s.video,
    now = performance.now();
  s.el.classList.toggle("paused", !clock.playing);
  if (document.hidden || body.contains("web")) {
    v.pause();
    return;
  }
  const muted = !sound || silenced;
  if (v.muted !== muted) v.muted = muted;
  // Hearing is not linear, so the lower half of the slider needs finer steps.
  const loud = desktop ? (volume / 100) ** 2 : 1;
  if (Math.abs(v.volume - loud) > 0.001) v.volume = loud;
  const waiting = v.readyState < 3 || v.seeking;
  if (!waiting) s.waitAt = 0;
  else s.waitAt ||= now;
  s.el.classList.toggle("slow", waiting && now - s.waitAt > 500);
  // A download or decoder sometimes hangs for good. Starting the video again gets it going.
  if (waiting && now - s.waitAt > 4000) {
    s.waitAt = now;
    s.seekAt = -1e9;
    v.load();
    return;
  }
  const length = v.duration;
  if (v.readyState && length > 0 && Number.isFinite(length) && !v.seeking) {
    const goal = (position() / 1000) % length;
    let drift = goal - v.currentTime;
    // Measured around the loop point, so a wrap is not mistaken for a jump.
    if (clock.playing && Math.abs(drift) > length / 2) drift -= Math.sign(drift) * length;
    const off = Math.abs(drift);
    if (!session) {
      // Alone there is nobody to match, so the video simply plays.
      if (clock.playing) setClock(true, v.currentTime * 1000);
      s.fixing = false;
    } else {
      if (off > (clock.playing ? 1 : 0.05) && (!clock.playing || now - s.seekAt > 2500)) {
        s.seekAt = now;
        v.currentTime = goal;
      }
      // Each speed change can disturb the picture, so correct rarely and finish the job.
      if (off > 0.15) s.fixing = true;
      else if (off < 0.03) s.fixing = false;
    }
    const rate = !clock.playing || !s.fixing || off > 1 ? 1 : 1 + Math.sign(drift) * (off > 0.4 ? 0.1 : 0.05);
    if (v.playbackRate !== rate) v.playbackRate = rate;
  }
  if (!clock.playing) {
    if (!v.paused) v.pause();
  } else if (v.paused)
    v.play().catch((e: DOMException) => {
      if (e.name === "NotAllowedError") silenced = true;
    });
}

const mayScroll = () => !session || !lock || iAmHost;
function step(dir: 1 | -1): boolean {
  if (!mayScroll()) {
    say("Only the host can scroll in this room", 1600);
    return false;
  }
  if (dir < 0) {
    if (pos <= 0) return false;
    pos--;
  } else {
    if (!history[pos + 1]) {
      const reel = queue.shift();
      if (!reel) {
        say(signedIn === false ? "Loading more Reels. Sign in from the menu to see your own feed." : "Loading more Reels…", 2500);
        return false;
      }
      history.push(reel);
      if (history.length > 80) history.shift();
    }
    pos = Math.min(pos + 1, history.length - 1);
  }
  setClock(true, 0);
  layout(0, true);
  drive();
  share({ Show: { reel: current()!, ms: 0 } });
  return true;
}

function toggle() {
  const reel = current();
  if (!reel) return;
  if (silenced) {
    // The first tap only gives the browser permission to play sound.
    silenced = false;
    drive();
    return;
  }
  setClock(!clock.playing, position());
  drive();
  share({ Play: { code: reel.code, on: clock.playing, ms: Math.round(clock.ms) } });
}

/** Plays a chosen Reel for this viewer and the room. */
function playNow(reel: Reel) {
  known.add(reel.code);
  queue = queue.filter((r) => r.code !== reel.code);
  if (current()?.code !== reel.code) {
    history = [...history.slice(0, pos + 1), reel].slice(-80);
    pos = history.length - 1;
    layout(0, history.length > 1, { reel, from: 1 });
  }
  setClock(true, 0);
  drive();
  share({ Show: { reel, ms: 0 } });
}

/** Another person in the room swiped. */
function receive(reel: Reel) {
  if (history[pos - 1]?.code === reel.code) {
    pos--;
    layout(0, true);
    return;
  }
  const next = history[pos + 1]?.code === reel.code;
  if (!next) history = [...history.slice(0, pos + 1), reel].slice(-80);
  queue = queue.filter((r) => r.code !== reel.code);
  pos = next ? pos + 1 : history.length - 1;
  layout(0, history.length > 1, { reel, from: 1 });
}

/* ---------- Room ---------- */

type Session = { code: string; owner?: boolean; lock?: boolean };
type Person = { name: string; host: boolean; you: boolean };
type RoomState = {
  t: "state";
  room: string;
  reel: Reel | null;
  playing: boolean;
  ms: number;
  at: number;
  now: number;
  count: number;
  ack: number;
  people?: Person[];
  lock?: boolean;
  host?: boolean;
};
type Reply = RoomState | { t: "pong"; c: number; s: number } | { t: "error"; text: string };

const SERVER = "wss://flickroom.rexlnico.de/ws";
const device = store.get("device") || Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
store.set("device", device);

let session: Session | null = null;
let known_room = false; // The server has confirmed this room at least once.
let online = false;
let count = 0;
let people: Person[] = [];
let lock = false; // Only the host may scroll.
let iAmHost = false;
let ownName = store.get("name") ?? "";
const myName = () => (signedIn !== false && me) || ownName || (desktop ? "PC" : "Phone");
let toldName = "";
function tellName() {
  if (!online || toldName === myName()) return;
  toldName = myName();
  post({ t: "name", name: toldName });
}
let since = 0;
let socket: WebSocket | null = null;
let hello: { room: string } | null | undefined; // null creates a room, undefined means none.
let heardAt = 0,
  dialledAt = 0,
  retryAt = 0,
  pause = 300;
let sent = 0; // Changes sent on this connection. The server counts them back in `ack`.
let unsent: { action: Action; at: number }[] = [];
let offset = 0, // Server clock minus this device's clock.
  best = Infinity;

const post = (message: object) => socket?.send(JSON.stringify(message));
function transmit(action: Action) {
  sent++;
  if ("Show" in action) post({ t: "show", ...action.Show });
  else post({ t: "play", ...action.Play });
}
/** Sends a change made on this device. */
function share(action: Action) {
  if (!session) return;
  // Only the newest Reel and the newest pause state matter.
  unsent = "Show" in action ? [] : unsent.filter((u) => "Show" in u.action);
  unsent.push({ action, at: performance.now() });
  if (online) transmit(action);
}
function lost() {
  if (online) since = performance.now();
  online = false;
  if (socket) {
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
    socket = null;
  }
  retryAt = performance.now() + pause;
  pause = Math.min(pause * 1.7, 3000);
  menu();
}
function dial() {
  const want = session ? { room: session.code } : hello;
  if (want === undefined) return;
  dialledAt = performance.now();
  socket = new WebSocket(SERVER);
  const mine = socket;
  mine.onopen = () => {
    heardAt = performance.now();
    sent = 0;
    best = Infinity;
    toldName = myName();
    const who = { id: device, name: toldName };
    post(
      want
        ? { t: "join", ...who, room: want.room, make: known_room, owner: !!session?.owner, lock: !!session?.lock }
        : { t: "create", ...who },
    );
    post({ t: "ping", c: performance.now() });
  };
  mine.onmessage = (e) => {
    heardAt = performance.now();
    receiveMessage(JSON.parse(e.data as string) as Reply);
  };
  mine.onclose = () => {
    if (!session && hello !== undefined) {
      failure = "Can't reach the Flickroom server. Check your internet connection and try again.";
      if (!isOpen()) say(failure, 4000);
      hello = undefined;
    }
    lost();
  };
}
function receiveMessage(m: Reply) {
  if (m.t === "pong") {
    const trip = performance.now() - m.c;
    // The quickest reply gives the most exact clock. The limit rises slowly so it stays fresh.
    best += 1;
    if (trip <= best) {
      best = trip;
      offset = m.s + trip / 2 - performance.now();
    }
    return;
  }
  if (m.t === "error") {
    failure = m.text;
    // An invite is accepted with the menu closed, where its error text is not visible.
    if (!isOpen()) say(failure, 4000);
    hello = undefined;
    if (!known_room) session = null;
    if (!session) {
      lost();
      if (previous) {
        // The invite led nowhere, so go back to the room it was accepted in.
        session = previous;
        previous = null;
        known_room = true;
        retryAt = 0;
        pause = 300;
      }
      if (!current()) start();
    }
    menu();
    return;
  }
  if (!online) {
    online = true;
    since = performance.now();
    pause = 300;
    if (best === Infinity) offset = m.now - performance.now();
    failure = "";
    if (!session) slideMenu(hello ? 0 : 1, true);
    session = { ...session, code: m.room, owner: session?.owner || hello === null };
    hello = undefined;
    known_room = true;
    previous = null;
    // A swipe made while offline still counts if it was just now.
    unsent = unsent.filter((u) => performance.now() - u.at < 6000);
    for (const u of unsent) transmit(u.action);
  }
  count = m.count;
  people = m.people ?? [];
  lock = !!m.lock;
  iAmHost = !!m.host;
  if (session && session.owner && session.lock !== lock) {
    session.lock = lock;
  }
  tellName();
  menu();
  // Older answers must not undo what this viewer just did.
  if (m.ack < sent) return;
  unsent = [];
  roomReel = m.reel;
  if (!m.reel) {
    const reel = current();
    if (reel && mayScroll()) share({ Show: { reel, ms: Math.round(position()) } });
    else start();
    return;
  }
  room = { reel: m.reel, playing: m.playing, ms: m.ms, at: m.at };
  if (!dragging) follow();
}
let roomReel: Reel | null = null;
let room: { reel: Reel; playing: boolean; ms: number; at: number } | null = null;
/** Shows what the room is showing. */
function follow() {
  if (!room || !online || unsent.length) return;
  if (room.reel.code !== current()?.code) receive(room.reel);
  align();
  drive();
}
function align() {
  if (!room || !online || unsent.length || room.reel.code !== current()?.code) return;
  const ms = room.playing ? room.ms + Math.max(0, performance.now() + offset - room.at) : room.ms;
  setClock(room.playing, ms);
}
function keepAlive() {
  if (!session && hello === undefined) return;
  const now = performance.now();
  if (socket) {
    const quiet = socket.readyState === WebSocket.OPEN ? now - heardAt > 5000 : now - dialledAt > 5000;
    if (quiet) socket.onclose?.(new CloseEvent("close"));
  } else if (now >= retryAt) dial();
}
let previous: Session | null = null; // The room to return to if an invite fails.
function open(code: string | null) {
  if (session || hello !== undefined) return;
  failure = "";
  known_room = false;
  room = roomReel = null;
  unsent = [];
  hello = code === null ? null : { room: code };
  menu();
  dial();
}
function leave() {
  previous = null;
  session = room = roomReel = null;
  people = [];
  lock = iAmHost = false;
  hello = undefined;
  unsent = [];
  if (socket?.readyState === WebSocket.OPEN) post({ t: "leave" });
  lost();
  if (!current()) start();
}

/* ---------- Messages over the video ---------- */

let sayUntil = 0;
function say(text: string, ms: number) {
  sayUntil = performance.now() + ms;
  hint.className = "";
  hint.textContent = text;
}
function status() {
  if (performance.now() < sayUntil) return;
  let text = "",
    top = false;
  const offline = session && !online && performance.now() - since > 3000;
  if (offline) {
    text = "Reconnecting…";
    top = !!current();
  } else if (!current())
    text = mayScroll() ? "Loading Reels…" : "Waiting for the host to choose a Reel…";
  else if (silenced && sound) {
    text = "Tap for sound";
    top = true;
  }
  if (hint.textContent !== text) hint.textContent = text;
  hint.classList.toggle("top", top);
}

/* ---------- Side menu ---------- */

let failure = "",
  copied = false;
const spaced = (code: string) => code.slice(0, 3) + " " + code.slice(3);
drawer.innerHTML = `
  <div class="brand"><img src="/icon.svg" alt="">Flickroom</div>
  <section id="alone"><h2>Watch together</h2>
    <button id="host" class="primary">${icon(UserPlus)}Start a room</button>
    <form id="join"><input aria-label="Room code" placeholder="Room code" maxlength="16" autocomplete="off" autocapitalize="characters" spellcheck="false"><button>Join</button></form>
    <p class="error" role="alert"></p>
  </section>
  <section id="room"><h2>Your room</h2>
    <div class="code"></div>
    <button id="copy" class="primary"></button>
    <button id="invite"></button>
    <p id="help"></p>
    <p class="state"></p>
    <ul id="people"></ul>
    <h2>Who can scroll</h2>
    <div id="rule" role="group" aria-label="Who can scroll"><button data-lock="">Everyone</button><button data-lock="1">Only the host</button></div>
    <p id="rulenote"></p>
    <button id="leave" class="quiet">${icon(LogOut)}<span></span></button>
  </section>
  <section id="naming"><h2>Your name</h2><form id="name"><input aria-label="Your name" maxlength="30" autocomplete="off" spellcheck="false"><button>Save</button></form></section>
  <section><h2>Instagram</h2><p id="who"></p><button id="login">${icon(Instagram)}<span></span></button></section>
`;

let drawn = "";
function menu() {
  // Runs on every server message, so do nothing unless something changed.
  const now = JSON.stringify([session, online, count, failure, hello === undefined, copied, signedIn, sound, people, lock, iAmHost, me, volume]);
  if (now === drawn) return;
  drawn = now;
  find("#together span").textContent = session ? (online ? String(count) : "…") : "";
  find("#together").classList.toggle("on", !!session && online);
  find("#alone").hidden = !!session;
  find("#room").hidden = !session;
  const busy = hello !== undefined;
  find<HTMLButtonElement>("#host").disabled = busy;
  find<HTMLButtonElement>("#join button").disabled = busy;
  find(".error").textContent = failure;
  if (session) {
    find(".code").textContent = spaced(session.code);
    const state = find(".state");
    state.classList.toggle("on", online);
    state.textContent = online
      ? count === 1
        ? "Ready for friends to join"
        : `${count} watching`
      : "Reconnecting…";
    find("#help").textContent = online
      ? "Friends type this code to join. The room is removed when everyone has left."
      : "Can't reach the server right now. Flickroom keeps trying.";
    find("#copy").innerHTML = icon(Copy) + (copied ? "Copied" : "Copy code");
    find("#leave span").textContent = "Leave room";
    find("#invite").innerHTML = icon(Send) + "Invite on Instagram";
    find("#people").replaceChildren(
      ...people.map((p) => {
        const row = document.createElement("li");
        const face = Object.assign(document.createElement("i"), { textContent: Array.from(p.name)[0]?.toUpperCase() ?? "?" });
        const name = Object.assign(document.createElement("span"), { textContent: p.name });
        row.append(face, name);
        if (p.you) row.append(Object.assign(document.createElement("em"), { textContent: "(you)" }));
        if (p.host) row.append(Object.assign(document.createElement("b"), { textContent: "Host" }));
        return row;
      }),
    );
    for (const b of drawer.querySelectorAll<HTMLButtonElement>("#rule button")) {
      b.setAttribute("aria-pressed", String(!!b.dataset.lock === lock));
      b.disabled = !iAmHost || !online;
    }
    find("#rulenote").textContent = iAmHost
      ? "Everyone can still pause."
      : "Only the host can change this.";
  }
  find<HTMLInputElement>("#name input").placeholder = desktop ? "PC" : "Phone";
  // Signed in, the name is the Instagram name.
  find("#naming").hidden = signedIn !== false && !!me;
  find("#who").textContent = signedIn
    ? "Signed in. Swiping plays Reels from your own feed."
    : "Sign in to swipe through your own feed.";
  find("#login span").textContent = signedIn ? "Open Instagram" : "Sign in";
  find("#mute").innerHTML = icon(!sound ? VolumeX : volume < 50 ? Volume1 : Volume2);
  find("#mute").setAttribute("aria-label", sound ? "Mute" : "Unmute");
  const level = find<HTMLInputElement>("#volume input");
  level.value = String(sound ? volume : 0);
  level.style.setProperty("--level", level.value + "%");
}

let shift = 0; // How far the menu is out, from 0 to 1.
function slideMenu(to: number, animate: boolean) {
  shift = Math.max(0, Math.min(1, to));
  drawer.style.transition = animate ? "transform 260ms cubic-bezier(.22,.8,.24,1), visibility 260ms" : "none";
  scrim.style.transition = animate ? "opacity 260ms" : "none";
  drawer.style.transform = `translateX(${(shift - 1) * 100}%)`;
  scrim.style.opacity = String(shift * 0.55);
  body.toggle("sliding", shift > 0 && shift < 1);
  body.toggle("menu", shift === 1);
  drawer.inert = shift !== 1;
  if (shift < 1 && drawer.contains(document.activeElement))
    (document.activeElement as HTMLElement).blur();
}
const isOpen = () => body.contains("menu");

find("#host").onclick = () => open(null);
find("#join").onsubmit = (e) => {
  e.preventDefault();
  const input = find<HTMLInputElement>("#join input");
  open(input.value);
  input.blur();
};
find("#leave").onclick = leave;
find("#rule").onclick = (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>("button");
  if (b && iAmHost && online) post({ t: "lock", on: !!b.dataset.lock });
};
const nameInput = find<HTMLInputElement>("#name input");
nameInput.value = ownName;
find("#name").onsubmit = (e) => {
  e.preventDefault();
  ownName = nameInput.value.trim();
  nameInput.value = ownName;
  nameInput.blur();
  store.set("name", ownName || null);
  tellName();
};
find("#copy").onclick = async () => {
  if (!session) return;
  const text = spaced(session.code);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(find(".code"));
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    if (!document.execCommand("copy")) return;
  }
  copied = true;
  menu();
  setTimeout(() => {
    copied = false;
    menu();
  }, 1800);
};
find("#mute").onclick = (e) => {
  sound = !sound;
  silenced = false;
  store.set("sound", sound ? "on" : "off");
  menu();
  drive();
  // After a mouse click the slider should close again when the pointer leaves.
  if (e.detail) (e.currentTarget as HTMLElement).blur();
};
find("#volume input").oninput = (e) => {
  const level = Number((e.target as HTMLInputElement).value);
  sound = level > 0;
  // Muting by dragging to zero keeps the last level for unmuting.
  if (level > 0) volume = level;
  silenced = false;
  store.set("sound", sound ? "on" : "off");
  store.set("volume", String(volume));
  menu();
  drive();
};
// Keeps arrow keys for scrolling after the slider was used.
find("#volume input").onchange = (e) => (e.target as HTMLElement).blur();
find("#login").onclick = () => web("account");
find("#together").onclick = () => slideMenu(1, true);
scrim.onclick = () => slideMenu(0, true);
find("#grab").onclick = () => slideMenu(1, true);
addEventListener("mousemove", (e) => body.toggle("near", e.clientX < 90 && !isOpen()));
document.documentElement.addEventListener("mouseleave", () => body.remove("near"));

/* ---------- Instagram page ---------- */

type Port = { postMessage(body: string): void; onmessage: ((e: MessageEvent) => void) | null };
const native = (window as Window & { InstagramPanel?: Port }).InstagramPanel;
const desktop = isTauri() && !native && !/Android/.test(navigator.userAgent);
let signedIn: boolean | undefined,
  place: Source["place"] = "reels",
  opening = "",
  me = store.get("me") ?? "",
  hungry = true,
  asking = false,
  fedAt = performance.now(),
  patience = 20000;
const known = new Set<string>();

function valid(r: Reel): boolean {
  try {
    const u = new URL(r.url);
    return (
      /^[\w-]{5,32}$/.test(r.code) &&
      u.protocol === "https:" &&
      /\.(cdninstagram\.com|fbcdn\.net)$/.test(u.hostname)
    );
  } catch {
    return false;
  }
}
function start() {
  // In a room, wait to hear what it is showing instead of replacing it.
  if (!current() && queue.length && mayScroll() && (!session || (online && !roomReel))) step(1);
}
function feed(data: Source | null) {
  if (!data) return;
  place = data.place;
  // A page loaded before signing out still knows the old name.
  if (data.signedIn && data.me && data.me !== me) {
    me = data.me;
    store.set("me", me);
    tellName();
    menu();
  }
  for (const d of data.done) {
    waiting.get(d.id)?.(d);
    waiting.delete(d.id);
  }
  shareSheet(data.sheet);
  deep = !!data.deep;
  if (data.tapped && !picking && mayScroll()) choose(data.tapped);
  picked(data.pick);
  if (data.invite) join(data.invite);
  // A chat that was still open from before must not get the invite. Wait for the list of chats.
  if (inviteText && !data.deep) inviteReady = true;
  if (data.drafted) drafted = true;
  if (data.signedIn !== signedIn) {
    const was = signedIn;
    signedIn = data.signedIn;
    if (!signedIn) {
      me = "";
      store.set("me", null);
    }
    tellName();
    if (was !== undefined) {
      // The waiting Reels belong to the previous account.
      queue = [];
      known.clear();
      layout();
      if (signedIn && tab === "account") web("home");
    }
    menu();
  }
  const added = data.reels.filter((r) => valid(r) && !known.has(r.code));
  if (added.length) {
    for (const r of added) known.add(r.code);
    queue.push(...added);
    fedAt = performance.now();
    patience = 20000;
    if (current()) {
      stock();
    } else start();
  }
}
if (native) native.onmessage = (e) => feed(JSON.parse(e.data) as Source | null);

let commands: { id: number; kind: string; code: string; on?: boolean; after?: string }[] = [];
let commandId = 0;
const waiting = new Map<number, (d: Done) => void>();
/** Asks the Instagram page to do something for the signed-in viewer. */
function command(kind: "like" | "comments", code: string, more: { on?: boolean; after?: string } = {}): Promise<Done> {
  const id = ++commandId;
  commands.push({ id, kind, code, ...more });
  ask();
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    setTimeout(() => {
      if (waiting.delete(id)) resolve({ id, ok: false, error: "timeout" });
    }, 15000);
  });
}

type Tab = "home" | "messages" | "account";
let tab: Tab = "home";
let deep = false; // Inside a conversation or post, where Back should stay on Instagram.
/** A Reel tapped in Messages, while its video is being found. */
let picking: { code: string; at: number; moved: boolean } | null = null;
function choose(code: string) {
  picking = { code, at: performance.now(), moved: false };
  web("home");
  say("Opening the Reel…", 15000);
}
function picked(result: Source["pick"]) {
  if (!picking || !result) return;
  if (result.state === "ready" && result.reel?.code === picking.code) {
    picking = null;
    sayUntil = 0;
    if (!valid(result.reel)) pickFailed();
    else if (mayScroll()) playNow(result.reel);
  } else if (result.state === "elsewhere" && !picking.moved) {
    picking.moved = true;
    opening = `/reels/${picking.code}/`;
  }
}
const INVITES = "https://flickroom.rexlnico.de/j/";
let inviteText = ""; // Waits to be filled into the chat the viewer opens.
let inviteReady = false;
let drafted = false;
find("#invite").onclick = () => {
  if (!session || needsSignIn("invite friends")) {
    slideMenu(0, true);
    return;
  }
  const text = "Watch Reels with me on Flickroom: " + INVITES + session.code;
  web("messages");
  inviteText = text;
  inviteReady = drafted = false;
};
/** Leaves the current room, if any, and joins the one from an invite. */
function join(code: string) {
  if (tab !== "home") web("home");
  if (session?.code === code) return;
  const old = online ? session : null;
  if (session || hello !== undefined) leave();
  open(code);
  previous = old;
}
const invited = find("#invited");
let invitedTo = "";
(window as Window & { flickInvite?: (code: string) => boolean }).flickInvite = (code) => {
  if (session?.code === code.toUpperCase()) return true;
  invitedTo = code.toUpperCase();
  invited.querySelector("span")!.textContent = `Join room ${spaced(invitedTo)}?`;
  invited.hidden = false;
  web("home"); // Also closes the menu, comments and share sheet, which would cover the question.
  return true;
};
find("#decline").onclick = () => (invited.hidden = true);
find("#accept").onclick = () => {
  invited.hidden = true;
  join(invitedTo);
};
function pickFailed() {
  picking = null;
  opening = "/reels/";
  say("This Reel could not be opened. It may be private or deleted.", 3000);
}
let sharing: { code: string; moved: boolean; shown: boolean; at: number } | null = null;

function ask() {
  const show = tab !== "home" || !!sharing?.shown;
  const now = performance.now();
  if (queue.length < 8) hungry = true;
  else if (queue.length >= 16) hungry = false;
  if (show || sharing || picking || queue.length > 3) fedAt = now;
  else if (now - fedAt > patience) {
    // The page stalled, so load the feed again, less often each time.
    opening ||= "/reels/";
    fedAt = now;
    patience = Math.min(patience * 2, 160000);
  }
  if (desktop && asking) return;
  // Loading more of the feed is heavy, so it waits while anything is moving.
  const calm = !dragging && now > settling;
  const cmd = opening ? undefined : commands.shift();
  const req = {
    show,
    more: !show && !sharing && !picking && hungry && calm,
    busy: hungry || !!sharing || !!picking || waiting.size > 0 || !!cmd,
    sheet: sharing?.code ?? "",
    pick: picking?.code ?? "",
    play: tab === "messages" && mayScroll(),
    draft: tab === "messages" && inviteReady && !drafted ? inviteText : "",
    cmd: cmd ?? null,
    open: opening,
    width: innerWidth,
    height: innerHeight,
    top: sharing?.shown ? Math.round(innerHeight * 0.22) : 0,
    bottom: sharing?.shown ? 0 : nav.offsetHeight,
  };
  opening = "";
  if (native) native.postMessage(JSON.stringify(req));
  else if (desktop) {
    asking = true;
    invoke<Source | null>("desktop_panel", { req })
      .then(feed, (e) => console.error("Instagram", e))
      .finally(() => (asking = false));
  }
}
setInterval(() => {
  // Never leave the viewer waiting on a page that does not answer.
  if (sharing && !sharing.shown && performance.now() - sharing.at > 20000) shareFailed();
  if (picking && performance.now() - picking.at > 14000) pickFailed();
  if (waiting.size || commands.length || tab === "messages") ask();
}, 150);
setInterval(() => {
  if (sharing || picking) ask();
}, 60);

const nav = find("#nav");
const PAGES: Record<Exclude<Tab, "home">, () => string> = {
  messages: () => (signedIn ? "/direct/inbox/" : "/accounts/login/?next=%2Fdirect%2Finbox%2F"),
  account: () => (signedIn ? "/" : "/accounts/login/?next=%2Freels%2F"),
};
function web(to: Tab, path = "") {
  const was = tab;
  tab = to;
  body.toggle("web", tab !== "home");
  for (const b of nav.querySelectorAll("button"))
    b.setAttribute("aria-current", String(b.dataset.tab === tab));
  slideMenu(0, false);
  closeComments();
  endShare();
  inviteText = "";
  if (tab !== "home") opening = path || PAGES[tab]();
  else if (was !== "home" && place !== "reels" && !picking) opening = "/reels/";
  drive();
  ask();
}
nav.innerHTML = (
  [
    ["home", House, "Home"],
    ["messages", Send, "Messages"],
  ] as [Tab, typeof Play, string][]
)
  .map(([id, i, name]) => `<button data-tab="${id}" aria-label="${name}" aria-current="${id === "home"}">${icon(i)}</button>`)
  .join("");
nav.onclick = (e) => {
  const to = (e.target as Element).closest("button")?.dataset.tab as Tab | undefined;
  if (to && !(to === "home" && tab === "home")) web(to);
};
find("#together").innerHTML = icon(Users) + "<span></span>";

/* ---------- Likes, comments and sending ---------- */

const likes = new Map<string, boolean>(); // What this viewer chose in Flickroom.
const isLiked = (r: Reel) => likes.get(r.code) ?? r.liked === true;
const short = (n: number) =>
  new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
function counts(s: Slide) {
  const { reel, el } = s,
    on = isLiked(reel);
  const heart = el.querySelector<HTMLElement>('[data-act="like"]')!;
  heart.classList.toggle("liked", on);
  heart.setAttribute("aria-pressed", String(on));
  const total = (reel.likes ?? 0) + (on === (reel.liked === true) ? 0 : on ? 1 : -1);
  heart.querySelector("span")!.textContent = reel.likes ? short(total) : "";
  el.querySelector('[data-act="comments"] span')!.textContent = reel.comments ? short(reel.comments) : "";
}
function needsSignIn(what: string): boolean {
  if (signedIn) return false;
  say(`Sign in to ${what}. Tap the people icon at the top.`, 2500);
  return true;
}
async function like(reel: Reel, on: boolean) {
  if (needsSignIn("like Reels") || isLiked(reel) === on) return;
  const show = () => {
    const s = slides.get(reel.code);
    if (s) counts(s);
  };
  likes.set(reel.code, on);
  show();
  const result = await command("like", reel.code, { on });
  if (result.ok || likes.get(reel.code) !== on) return;
  likes.set(reel.code, !on);
  show();
  say(on ? "Instagram did not accept the like. Try again." : "Instagram did not remove the like. Try again.", 2500);
}
function burst(x: number, y: number) {
  const el = document.createElement("div");
  el.className = "burst";
  el.innerHTML = icon(Heart);
  el.style.left = x + "px";
  el.style.top = y + "px";
  el.style.setProperty("--tilt", Math.random() * 30 - 15 + "deg");
  el.onanimationend = () => el.remove();
  document.body.append(el);
}

const panel = find("#comments"),
  list = find("#list");
let reading = "",
  after = "",
  fetching = false;
const ago = (at: number) => {
  const m = Math.max(0, Date.now() / 1000 - at) / 60;
  return m < 60 ? Math.floor(m) + "m" : m < 1440 ? Math.floor(m / 60) + "h" : m < 10080 ? Math.floor(m / 1440) + "d" : Math.floor(m / 10080) + "w";
};
function openComments(reel: Reel) {
  if (needsSignIn("read comments")) return;
  reading = reel.code;
  after = "";
  list.replaceChildren();
  list.scrollTop = 0;
  body.add("reading");
  panel.inert = false;
  void loadComments();
}
function closeComments() {
  reading = "";
  body.remove("reading");
  panel.inert = true;
}
function note(text: string) {
  list.querySelector(".note")?.remove();
  if (text) list.append(Object.assign(document.createElement("p"), { className: "note", textContent: text }));
}
async function loadComments() {
  if (fetching) return;
  const code = reading,
    from = after;
  fetching = true;
  note("Loading comments…");
  const result = await command("comments", code, { after: from });
  fetching = false;
  if (code !== reading) {
    if (reading) void loadComments();
    return;
  }
  note("");
  if (!result.ok) return note("Comments did not load. You can open them on Instagram below.");
  after = result.after ?? "";
  for (const c of result.list ?? []) {
    const row = document.createElement("div");
    row.className = "comment";
    row.innerHTML = '<img alt="" loading="lazy"><div><b></b> <time></time><p></p></div><small></small>';
    const pic = row.querySelector("img")!;
    if (c.pic) pic.src = c.pic;
    row.querySelector("b")!.textContent = c.user;
    row.querySelector("time")!.textContent = c.at ? ago(c.at) : "";
    row.querySelector("p")!.textContent = c.text;
    if (c.likes) row.querySelector("small")!.innerHTML = icon(Heart) + short(c.likes);
    list.append(row);
  }
  if (!list.childElementCount) note("No comments yet.");
}
list.onscroll = () => {
  if (after && list.scrollTop + list.clientHeight > list.scrollHeight - 500) void loadComments();
};
find("#write").onclick = () => web("account", `/p/${reading}/comments/`);
find("#shade").onclick = () => {
  closeComments();
  endShare();
};
// Dragging the top of the sheet down closes it.
let pull: number | null = null;
const grip = find("#comments header");
grip.onpointerdown = (e) => {
  pull = e.clientY;
  grip.setPointerCapture(e.pointerId);
  panel.style.transition = "none";
};
grip.onpointermove = (e) => {
  if (pull !== null) panel.style.transform = `translateY(${Math.max(0, e.clientY - pull)}px)`;
};
grip.onpointerup = grip.onpointercancel = (e) => {
  if (pull === null) return;
  const far = e.clientY - pull > 90;
  pull = null;
  panel.style.transition = panel.style.transform = "";
  if (far) closeComments();
};

/** Opens Instagram's own share sheet for this Reel. */
function send(reel: Reel) {
  if (needsSignIn("send Reels")) return;
  sharing = { code: reel.code, moved: false, shown: false, at: performance.now() };
  body.add("sharing");
  ask();
}
function endShare() {
  if (!sharing) return;
  sharing = null;
  body.remove("sharing");
  sayUntil = 0;
  ask();
}
function shareSheet(state: Source["sheet"]) {
  if (!sharing || !state) return;
  if (state === "open" && !sharing.shown) {
    sharing.shown = true;
    sayUntil = 0;
    ask();
  } else if (state === "closed") endShare();
  else if (state === "elsewhere" && !sharing.moved) {
    // Friends' Reels are not on this viewer's page yet, so open the Reel there first.
    sharing.moved = true;
    opening = `/reels/${sharing.code}/`;
  } else if (state === "failed") shareFailed();
}
function shareFailed() {
  if (sharing) {
    // Instagram's page looks different from expected. Show the Reel there instead.
    const code = sharing.code;
    endShare();
    web("account", `/reels/${code}/`);
  }
}
pager.addEventListener("click", (e) => {
  const act = (e.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
  const reel = current();
  if (!act || !reel) return;
  if (act === "like") void like(reel, !isLiked(reel));
  else if (act === "comments") openComments(reel);
  else send(reel);
});

/* ---------- Input ---------- */

let dragging = false;
let touch: { id: number; x: number; y: number; t: number; axis: "" | "x" | "y"; from: number } | null = null;
let trail: [number, number, number][] = [];
let dragTo = 0,
  frame = 0;
let tapAt = -1e9,
  tapTimer: ReturnType<typeof setTimeout> | undefined;
function tap(x: number, y: number) {
  const now = performance.now();
  clearTimeout(tapTimer);
  if (now - tapAt < 300) {
    // Quick repeated taps keep adding hearts, as in Instagram.
    tapAt = now;
    const reel = current();
    if (!reel || needsSignIn("like Reels")) return;
    burst(x, y);
    void like(reel, true);
    return;
  }
  tapAt = now;
  tapTimer = setTimeout(toggle, 300);
}
function down(e: PointerEvent) {
  if (touch || e.button > 0 || (e.target as Element).closest("[data-act]")) return;
  touch = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), axis: "", from: shift };
  trail = [[e.clientX, e.clientY, performance.now()]];
}
function move(e: PointerEvent) {
  if (!touch || e.pointerId !== touch.id) return;
  const dx = e.clientX - touch.x,
    dy = e.clientY - touch.y;
  if (!touch.axis) {
    if (Math.hypot(dx, dy) < 8) return;
    touch.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    if (touch.axis === "y" && !isOpen()) dragging = true;
  }
  trail = [...trail.filter(([, , t]) => performance.now() - t < 100), [e.clientX, e.clientY, performance.now()]];
  if (touch.axis === "x") slideMenu(touch.from + dx / drawer.offsetWidth, false);
  else if (dragging) {
    const stuck = dy < 0 ? !upcoming() : pos <= 0;
    dragTo = stuck ? dy / 4 : dy;
    // At most one update per frame, however often the screen reports the finger.
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (dragging) layout(dragTo);
    });
  }
}
function up(e: PointerEvent) {
  if (!touch || e.pointerId !== touch.id) return;
  const { axis, x, y, t } = touch;
  touch = null;
  const cancelled = e.type === "pointercancel";
  const [first] = trail;
  const span = Math.max(1, performance.now() - (first?.[2] ?? 0));
  const speed = (now: number, then: number) => (now - then) / span;
  if (axis === "x") {
    const v = speed(e.clientX, first[0]);
    slideMenu(cancelled ? 0 : Math.abs(v) > 0.35 ? (v > 0 ? 1 : 0) : shift > 0.45 ? 1 : 0, true);
  } else if (axis === "y" && dragging) {
    dragging = false;
    const dy = e.clientY - y,
      v = speed(e.clientY, first[1]);
    const go = !cancelled && (Math.abs(dy) > innerHeight * 0.2 || (Math.abs(v) > 0.35 && v * dy > 0));
    if (!go || !step(dy < 0 ? 1 : -1)) {
      layout(0, true);
      follow(); // Catches up with a swipe that arrived during the drag.
    }
  } else if (!axis && !cancelled && performance.now() - t < 400 && Math.abs(e.clientX - x) < 8)
    if (e.currentTarget === pager) tap(e.clientX, e.clientY);
}
for (const el of [pager, scrim, drawer]) {
  el.addEventListener("pointerdown", down);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}
let wheel: number | null = 0,
  wheelAt = 0;
pager.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (e.ctrlKey) return;
    // One wheel burst or trackpad fling moves one Reel.
    if (performance.now() - wheelAt > 160) wheel = 0;
    wheelAt = performance.now();
    if (wheel === null) return;
    wheel += e.deltaY;
    if (Math.abs(wheel) < 40) return;
    step(wheel > 0 ? 1 : -1);
    wheel = null;
  },
  { passive: false },
);
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (sharing || reading) find("#shade").click();
    else if (tab !== "home") web("home");
    else slideMenu(isOpen() ? 0 : 1, true);
    return;
  }
  if (isOpen() || body.contains("web") || reading || sharing || e.repeat) return;
  if (e.key === "ArrowDown" || e.key === "PageDown") step(1);
  else if (e.key === "ArrowUp" || e.key === "PageUp") step(-1);
  else if (e.code === "Space" && e.target === document.body) {
    e.preventDefault();
    toggle();
  }
});
addEventListener("contextmenu", (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});
/** Android's back button. Returns false when the app should go to the background. */
(window as Window & { flickBack?: () => boolean }).flickBack = () => {
  if (sharing || reading) find("#shade").click();
  else if (tab === "messages" && deep) {
    opening = "<";
    ask();
  } else if (tab !== "home") web("home");
  else if (isOpen()) slideMenu(0, true);
  else return false;
  return true;
};

/* ---------- Updates ---------- */

type Update = {
  state: "available" | "current" | "downloading" | "installing" | "ready" | "failed";
  version?: string;
  percent?: number;
  step?: "check" | "install";
};
const updater = (window as Window & { FlickUpdate?: Port }).FlickUpdate;
const card = find("#update"),
  installButton = find<HTMLButtonElement>("#install"),
  laterButton = find<HTMLButtonElement>("#later");
let stage: Update["state"] = "current";
let nextVersion = "",
  snoozed = "";
function updated(u: Update) {
  if (u.version) nextVersion = u.version;
  // A failed check is not worth interrupting anyone for. It runs again later.
  if (u.state === "current" || (u.state === "failed" && u.step === "check")) return;
  if (u.state === "available" && snoozed === nextVersion) return;
  const working = u.state === "downloading" || u.state === "installing";
  stage = u.state;
  card.hidden = false;
  card.querySelector("span")!.textContent = {
    available: `Flickroom ${nextVersion} is available`,
    downloading: `Downloading… ${u.percent ?? 0}%`,
    installing: "Follow the steps on the screen",
    ready: "Restart to finish the update",
    failed: "The update did not work. Check your connection.",
    current: "",
  }[u.state];
  installButton.hidden = working;
  installButton.textContent = u.state === "ready" ? "Restart" : u.state === "failed" ? "Try again" : "Update";
  laterButton.hidden = u.state === "downloading";
}
function askUpdater(what: "check" | "install") {
  if (updater) updater.postMessage(what);
  else if (desktop) {
    const progress = new Channel<Update>();
    progress.onmessage = updated;
    invoke<Update>("update_" + what, what === "install" ? { progress } : {}).then(updated, (e) => {
      console.error("update", e);
      updated({ state: "failed", step: what });
    });
  }
}
if (updater) updater.onmessage = (e) => updated(JSON.parse(e.data) as Update);
installButton.onclick = () => {
  if (stage === "ready") {
    void invoke("update_restart");
    return;
  }
  updated({ state: "downloading", percent: 0 });
  askUpdater("install");
};
laterButton.onclick = () => {
  snoozed = nextVersion;
  card.hidden = true;
};
setTimeout(() => askUpdater("check"), 6000);
setInterval(() => {
  if (card.hidden) askUpdater("check");
}, 6 * 3600 * 1000);

/* ---------- Start ---------- */

const wake = () => {
  if (!session) return;
  // After sleep or a network change the old connection is usually dead without saying so.
  if (performance.now() - heardAt > 2500) lost();
  else post({ t: "ping", c: performance.now() });
  pause = 300;
  retryAt = 0;
  keepAlive();
};
document.addEventListener("visibilitychange", () => {
  drive();
  if (!document.hidden) wake();
});
addEventListener("online", wake);
addEventListener("flick-network", () => {
  if (session && online) lost();
  wake();
});
addEventListener("resize", () => {
  for (const s of slides.values()) if (s.video.videoWidth) fit(s.el, s.video);
  layout();
  if (tab !== "home" || sharing) ask();
});
find("#volume").hidden = !desktop;
addEventListener("pagehide", leave); // On Linux the app sends this event itself when its window closes.
menu();
slideMenu(0, false);
setInterval(() => {
  if (online) post({ t: "ping", c: performance.now() });
}, 1500);
setInterval(() => {
  keepAlive();
  align();
  drive();
  status();
}, 100);
setInterval(ask, 700);
ask();
if (isTauri()) {
  store.set("room", null); // Earlier versions rejoined the last room. Closing the app now leaves it.
  if (!store.get("welcomed")) slideMenu(1, false);
  store.set("welcomed", "1");
}
