// Runs at document start in the Instagram page, which is hidden while Reels play.
// It collects the Reels Instagram sends to this viewer and carries out what the viewer taps in
// Flickroom, using Instagram's own code. Cookies and tokens never leave the page.
(() => {
  const hosts = ["www.instagram.com", "instagram.com", "m.instagram.com"];
  if (self !== top || window.__flick || !hosts.includes(location.hostname)) return;

  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  // A share code is the numeric media ID written in base 64.
  const toId = (code) => {
    let n = 0n;
    for (const c of code) n = n * 64n + BigInt(abc.indexOf(c));
    return String(n);
  };
  const text = (v, max) => (typeof v === "string" ? Array.from(v).slice(0, max).join("") : "");
  const number = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

  /* Feed */
  const seen = new Set();
  const tracking = new Map();
  const fresh = [];
  const library = new Map(); // Every Reel this page has received, by share code.
  const add = (m) => {
    const url = m.video_versions[0]?.url;
    if (typeof url !== "string" || typeof m.code !== "string") return;
    if (m.organic_tracking_token) tracking.set(m.code, m.organic_tracking_token);
    const reel = {
      code: m.code,
      url,
      poster: text(m.image_versions2?.candidates?.[0]?.url ?? m.display_uri, 3000),
      user: text(m.user?.username, 40),
      pic: text(m.user?.profile_pic_url, 3000),
      caption: text(m.caption?.text, 300),
      likes: m.like_and_view_counts_disabled ? 0 : number(m.like_count),
      comments: number(m.comment_count),
      liked: m.has_liked === true,
    };
    library.delete(m.code);
    library.set(m.code, reel);
    if (library.size > 400) library.delete(library.keys().next().value);
    if (seen.has(m.code) || !onReels()) return;
    seen.add(m.code);
    fresh.push(reel);
  };
  const walk = (o, depth) => {
    if (!o || typeof o !== "object" || depth > 45) return;
    if (Array.isArray(o.video_versions) && o.code) add(o);
    for (const k in o) walk(o[k], depth + 1);
  };
  const onReels = () => /^\/reels?(\/|$)/.test(location.pathname);
  const parse = JSON.parse;
  JSON.parse = function (body, reviver) {
    const value = parse.call(this, body, reviver);
    try {
      if (typeof body === "string" && body.includes('"video_versions"')) walk(value, 0);
    } catch {
      // Never let collection break Instagram's own page.
    }
    return value;
  };

  // Flickroom plays the Reels, so videos here run only while the viewer is browsing Instagram.
  let shown = false;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (shown && !sheet) return play.call(this);
    this.muted = true;
    return Promise.resolve();
  };

  let moving = -1e9;
  // Moves the hidden page one Reel ahead, which makes Instagram load more of the feed.
  const advance = () => {
    if (performance.now() - moving < 600) return;
    const video = Array.from(document.querySelectorAll("video")).find((v) => {
      const r = v.getBoundingClientRect();
      return r.height > 100 && r.top + r.height / 2 > 0 && r.top + r.height / 2 < innerHeight;
    });
    if (!video) return;
    moving = performance.now();
    for (let n = video.parentElement; n && n !== document.body; n = n.parentElement)
      if (n.scrollHeight > n.clientHeight + 50 && /y/.test(getComputedStyle(n).scrollSnapType)) {
        n.scrollBy({ top: n.clientHeight * 0.8 });
        return;
      }
    const target = video.parentElement.querySelector('[id^="clipsoverlay"]') || video;
    const x = innerWidth / 2,
      from = innerHeight * 0.75,
      span = -innerHeight * 0.5;
    const send = (type, y, buttons) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId: 1,
          pointerType: "touch",
          isPrimary: true,
          button: type === "pointermove" ? -1 : 0,
          buttons,
          clientX: x,
          clientY: y,
        }),
      );
    send("pointerdown", from, 1);
    let step = 0;
    const timer = setInterval(() => {
      send("pointermove", from + (span * ++step) / 8, 1);
      if (step < 8) return;
      clearInterval(timer);
      send("pointerup", from + span, 0);
    }, 16);
  };

  /* What the viewer taps */
  const signedIn = () => /(?:^|;\s*)ds_user_id=\d/.test(document.cookie);
  const module = (name) => {
    const m = window.require(name);
    return m?.default ?? m;
  };
  const viewerName = () => {
    for (const viewer of [
      () => module("PolarisConfig").getViewerData_DO_NOT_USE(),
      () => module("PolarisViewer").data,
    ])
      try {
        const name = text(viewer()?.username, 40);
        if (name) return name;
      } catch {
        // Instagram's scripts are still loading, or it renamed this part.
      }
    return "";
  };
  const like = ({ code, on }) =>
    new Promise((resolve, reject) => {
      const input = { media_id: toId(code), container_module: "clips_viewer_clips_tab" };
      if (tracking.has(code)) input.tracking_token = tracking.get(code);
      module("CometRelay").commitMutation(module("PolarisRelayEnvironment"), {
        mutation: module(`usePolarisLikeMediaXIG${on ? "Like" : "Unlike"}Mutation.graphql`),
        variables: { include_hidden_likes_string_variant: false, input },
        onCompleted: (data, errors) => (errors?.length ? reject(Error("refused")) : resolve({})),
        onError: reject,
      });
    });
  const comments = async ({ code, after }) => {
    const query = new URLSearchParams({ can_support_threading: "true", permalink_enabled: "false" });
    if (after) query.set("min_id", after);
    const r = await fetch(`/api/v1/media/${toId(code)}/comments/?${query}`, {
      headers: {
        "X-IG-App-ID": String(module("PolarisConfig").getIGAppID()),
        "X-CSRFToken": document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1] ?? "",
        "X-Requested-With": "XMLHttpRequest",
      },
    });
    const data = parse(await r.text());
    if (!Array.isArray(data.comments)) throw Error("No comments");
    return {
      list: data.comments.slice(0, 60).map((c) => ({
        user: text(c.user?.username, 40),
        pic: text(c.user?.profile_pic_url, 3000),
        text: text(c.text, 2200),
        at: number(c.created_at),
        likes: number(c.comment_like_count),
      })),
      after: text(data.next_min_id, 2000),
    };
  };
  const done = [];
  const run = (cmd) => {
    const work = { like, comments }[cmd.kind];
    Promise.resolve()
      .then(() => {
        if (!signedIn()) throw Error("signed out");
        return work(cmd);
      })
      .then(
        (result) => done.push({ id: cmd.id, ok: true, ...result }),
        (e) => done.push({ id: cmd.id, ok: false, error: text(String(e?.message ?? e), 200) }),
      );
  };

  /* Instagram's own share sheet, shown over the player. The viewer picks people and sends. */
  let sheet = null;
  const visible = (n) => {
    const r = n.getBoundingClientRect();
    return r.height > 0 && r.width > 0 && r.top < innerHeight && r.bottom > 0;
  };
  /** The open share menu, whether or not Instagram marks it as a dialog. */
  const menu = () => {
    const marked = Array.from(document.querySelectorAll('[role="dialog"]')).find(
      (d) => d.getBoundingClientRect().height > 60 && !d.querySelector('a[href^="intent:"]'),
    );
    if (marked) return marked;
    const search = Array.from(document.querySelectorAll('input:not([type="hidden"]), textarea')).find(
      (n) => visible(n) && !sheet?.before.has(n),
    );
    let found;
    for (let n = search; n && n !== document.body; n = n.parentElement)
      if (getComputedStyle(n).position === "fixed") found = n;
    return found ?? search?.parentElement;
  };
  const shareButton = (code) => {
    const exact = document.querySelector(`[id^="clipsoverlay"][id$="_${toId(code)}"]`);
    // On the Reel's own page, the video on screen is the right one.
    const start =
      exact ??
      (location.pathname.includes(code)
        ? Array.from(document.querySelectorAll("video")).find((v) => {
            const r = v.getBoundingClientRect(),
              middle = r.top + r.height / 2;
            return r.height > 100 && middle > 0 && middle < innerHeight;
          })
        : null);
    for (let n = start; n && n !== document.body; n = n.parentElement) {
      if (n.querySelectorAll("video").length > 1) return;
      const icon = n.querySelector('svg path[d^="M13.973 20.046"]')?.closest("svg");
      if (icon) return icon.closest('[role="button"], button') ?? icon.parentElement;
    }
  };
  // Instagram downloads its share menu on the first tap. Fetching it early makes that tap quick.
  let warm = false;
  const warmUp = () => {
    if (warm || !signedIn() || document.readyState !== "complete" || typeof window.require !== "function") return;
    warm = true;
    for (const part of ["BottomSheet", "ContactSearch", "PostShareBar"])
      try {
        module(`PolarisShareSheetV3${part}.entrypoint`).root.load().catch(() => {});
      } catch {
        // It will load on the first tap instead.
      }
  };
  /** Moves to a Reel without reloading the page. */
  const visit = (code) => {
    try {
      window.require("browserHistory_DO_NOT_USE").browserHistory.push(`/reels/${code}/`);
      return true;
    } catch {
      return false;
    }
  };
  const share = (code) => {
    if (!code) {
      sheet = null;
      return undefined;
    }
    // The app repeats the request on every call, so a page that has just loaded picks it up.
    if (sheet?.code !== code) sheet = { code, state: "finding", at: performance.now(), before: new Set() };
    const age = performance.now() - sheet.at;
    const next = (state) => Object.assign(sheet, { state, at: performance.now() });
    if (sheet.state === "finding") {
      const button = shareButton(code);
      if (button) {
        sheet.before = new Set(document.querySelectorAll("input, textarea"));
        button.click();
        next("opening");
      } else if (!sheet.visited && document.readyState === "complete" && !location.pathname.includes(code)) {
        sheet.visited = true;
        if (!visit(code)) return "elsewhere";
      } else if (age > 3500 && !location.pathname.includes(code)) return "elsewhere";
      else if (age > 9000) return "failed";
    } else if (sheet.state === "opening") {
      if (menu()) next("open");
      else if (age > 6000) return "failed";
    } else if (sheet.state === "open") {
      // Instagram may swap parts of the menu, so wait before calling it closed.
      if (menu()) sheet.at = performance.now();
      else if (age > 700) next("closed");
    }
    return sheet.state;
  };

  /* Reels tapped in Messages play in the room */
  let playable = false;
  let tapped = "";
  let lastPath = "";
  const reelLink = /(?:instagram\.com|^)\/reels?\/([\w-]{5,32})(?:[/?#]|$)/;
  const inside = (value, found, budget, depth = 0) => {
    if (budget.left-- < 0 || depth > 6 || value == null) return;
    if (typeof value === "string") {
      const code = value.length < 3000 && value.match(reelLink)?.[1];
      if (code && code !== "audio") found.add(code);
    } else if (typeof value === "object" && !(value instanceof Node) && value !== window)
      for (const key of Object.keys(value))
        if (!/^(_owner|_store|return|stateNode|alternate)$/.test(key)) inside(value[key], found, budget, depth + 1);
  };
  /** The one Reel shown by the message under the finger, or nothing when unsure. */
  const reelUnder = (target) => {
    const button = target.closest('button, [role="button"], a');
    if (button && button.getBoundingClientRect().height < 60) return;
    for (let n = target; n && n !== document.body; n = n.parentElement) {
      if (n.getBoundingClientRect().height > innerHeight * 0.85) return;
      const picture = [n, ...n.querySelectorAll("img, video")].some(
        (m) => m.matches("img, video") && m.getBoundingClientRect().height >= 100,
      );
      if (!picture) continue;
      const found = new Set();
      const budget = { left: 1500 };
      for (const a of [n.closest("a[href]"), ...n.querySelectorAll("a[href]")])
        if (a) inside(a.getAttribute("href"), found, budget);
      const key = Object.keys(n).find((k) => k.startsWith("__reactFiber"));
      // Components between this element and the one around it describe the message itself.
      for (let f = n[key], first = true; f && (first || typeof f.type !== "string"); f = f.return) {
        inside(f.memoizedProps, found, budget);
        first = false;
      }
      if (found.size === 1) return Array.from(found)[0];
      if (found.size > 1) return;
    }
  };
  /** The room code when the finger is on an invite link. Instagram wraps links in its own redirect. */
  let invited = "";
  const inviteIn = (address) => {
    let url;
    try {
      url = new URL(address);
      if (/^lm?\.instagram\.com$/.test(url.host)) url = new URL(url.searchParams.get("u"));
    } catch {
      return;
    }
    if (url.host !== "flickroom.rexlnico.de" || !/^https?:$/.test(url.protocol) || url.username) return;
    return url.pathname.match(/^\/j\/([2-9A-HJ-NP-Z]{6})\/?$/i)?.[1].toUpperCase();
  };
  const inviteUnder = (target) => {
    if (target.closest('[contenteditable="true"], textarea, input')) return;
    const link = target.closest("a[href]");
    if (link) return inviteIn(link.href);
    // Without a link, only the words of an open chat count, not a preview in the list of chats.
    if (!location.pathname.startsWith("/direct/t/") || target.textContent.length >= 400) return;
    if (!Array.from(target.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim())) return;
    for (let n = target, up = 0; n && up < 4; n = n.parentElement, up++)
      if (getComputedStyle(n).textOverflow === "ellipsis") return;
    for (const word of target.textContent.split(/\s+/)) {
      const address = word.replace(/^[("'<]+|[)"'>.,!?;:]+$/g, "");
      const code = inviteIn(/^https?:/i.test(address) ? address : "https://" + address);
      if (code) return code;
    }
  };
  addEventListener(
    "click",
    (e) => {
      if (!e.isTrusted || !shown || !(e.target instanceof Element)) return;
      const code = inviteUnder(e.target);
      if (!code) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      invited = code;
    },
    true,
  );

  /* Writes the invite into the chat the viewer opens. Sending it stays their decision. */
  let drafted = "";
  let writing = 0;
  let hint;
  const written = (box) => (box.value ?? box.textContent).replace(/\s/g, " ");
  /** Adds the words after anything the viewer typed, the way the browser would for a keyboard. */
  const write = (box, words) => {
    box.focus();
    if (box.value === undefined) {
      const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let last = null;
      while (texts.nextNode()) last = texts.currentNode;
      if (last) getSelection().collapse(last, last.length);
    } else box.setSelectionRange(box.value.length, box.value.length);
    const data = (/\S$/.test(written(box)) ? " " : "") + words;
    // execCommand skips this event in Chromium, but Instagram's editor listens for it.
    const event = new InputEvent("beforeinput", {
      inputType: "insertText",
      data,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    if (box.dispatchEvent(event)) document.execCommand("insertText", false, data);
  };
  const draft = (words) => {
    if (!words) {
      drafted = "";
      clearInterval(writing);
      writing = 0;
      hint?.remove();
      return false;
    }
    if (drafted === words) return true;
    if (!location.pathname.startsWith("/direct/")) {
      hint?.remove();
      return false;
    }
    hint ??= Object.assign(document.createElement("div"), { className: "flick-hint" });
    hint.textContent = "Choose a chat. Your invite will be filled in.";
    if (!hint.isConnected) document.body?.append(hint);
    if (writing || !location.pathname.startsWith("/direct/t/")) return false;
    const box = Array.from(document.querySelectorAll('[contenteditable="true"][role="textbox"], textarea')).findLast(
      (n) => n.getBoundingClientRect().height > 0,
    );
    if (!box) return false;
    const before = written(box);
    if (before.includes(words)) {
      drafted = words;
      hint.remove();
      return true;
    }
    write(box, words);
    // The editor may redraw late or drop the text. Only a box that stays unchanged is filled again.
    const path = location.pathname;
    const at = performance.now();
    const stop = () => {
      clearInterval(writing);
      writing = 0;
    };
    writing = setInterval(() => {
      const age = performance.now() - at;
      if (!box.isConnected || location.pathname !== path) stop();
      else if (age > 250 && written(box) !== before) {
        stop();
        drafted = words;
        hint.remove();
      } else if (age > 2000) stop();
    }, 100);
    return false;
  };

  addEventListener(
    "click",
    (e) => {
      if (!e.isTrusted || !shown || !playable || !location.pathname.startsWith("/direct/")) return;
      let code;
      try {
        code = e.target instanceof Element && reelUnder(e.target);
      } catch {
        // Instagram opens the message as usual.
      }
      if (!code) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      tapped = code;
    },
    true,
  );
  let picking = null;
  /** Finds the video for a Reel the viewer chose. The app repeats the request until it is ready. */
  const pick = (code) => {
    if (!code) {
      picking = null;
      return undefined;
    }
    if (library.has(code)) return { state: "ready", reel: library.get(code) };
    if (picking?.code !== code) picking = { code, at: performance.now(), visited: location.pathname.includes(code) };
    if (!picking.visited && document.readyState === "complete") {
      picking.visited = true;
      if (!visit(code)) return { state: "elsewhere" };
    }
    return { state: performance.now() - picking.at > 3500 ? "elsewhere" : "opening" };
  };

  /* Looks */
  let style;
  const tidy = () => {
    if (!document.body) return;
    if (!style) {
      style = new CSSStyleSheet();
      style.replaceSync(`
        [data-flick-nav] { display: none !important; }
        .flick-hint { position: fixed; z-index: 2147483647; left: 50%; bottom: 18px; transform: translateX(-50%); width: max-content; max-width: 88vw; padding: 11px 17px; border-radius: 16px; background: #befb69; color: #141b0c; font: 700 14px system-ui, sans-serif; text-align: center; pointer-events: none; }
        html[data-flick-sheet], html[data-flick-sheet] body { background: #000 !important; }
        html[data-flick-sheet] body * { visibility: hidden; }
        html[data-flick-sheet] [data-flick-menu], html[data-flick-sheet] [data-flick-menu] * { visibility: visible; }`);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, style];
    }
    const open = sheet?.state === "open" ? menu() : null;
    for (const n of document.querySelectorAll("[data-flick-menu]"))
      if (n !== open) n.removeAttribute("data-flick-menu");
    open?.setAttribute("data-flick-menu", "");
    document.documentElement.toggleAttribute("data-flick-sheet", !!open);
    // The "watch in the app" prompt covers the page. Cookie and login dialogs stay.
    for (const d of document.querySelectorAll('[role="dialog"]')) {
      if (!d.querySelector('a[href^="intent:"]') || d.querySelector("input")) continue;
      for (let n = d.parentElement; n && n !== document.body; n = n.parentElement) {
        if (n.querySelector("video")) break;
        const x = Array.from(n.querySelectorAll('[role="button"], button')).find((b) => !d.contains(b));
        if (!x) continue;
        x.click();
        break;
      }
    }
    if (!shown || sheet) return;
    // Flickroom has its own bottom navigation, so Instagram's would be a second one.
    for (const home of document.querySelectorAll('a[href="/"]'))
      for (let n = home; n && n !== document.body; n = n.parentElement) {
        const r = n.getBoundingClientRect();
        if (r.height > 110) break;
        if (getComputedStyle(n).position !== "fixed" || r.bottom < innerHeight - 4) continue;
        n.setAttribute("data-flick-nav", "");
        break;
      }
  };

  Object.defineProperty(window, "__flick", {
    value: (req) => {
      shown = !!req.show;
      if (req.cmd) run(req.cmd);
      warmUp();
      const sharing = share(req.sheet);
      playable = !!req.play;
      // Some messages change the page instead of being recognised under the finger.
      const now = location.pathname;
      if (shown && playable && lastPath.startsWith("/direct/") && !now.startsWith("/direct/")) {
        const code = now.match(/^\/(?:[\w.]+\/)?(reels?|p)\/([\w-]{5,32})/);
        if (code && (code[1] !== "p" || library.has(code[2]))) tapped ||= code[2];
        if (!code || code[1] !== "p" || library.has(code[2])) lastPath = now;
      } else lastPath = now;
      const chosen = tapped;
      tapped = "";
      const invite = invited;
      invited = "";
      const filled = draft(shown ? req.draft : "");
      tidy();
      if (req.more && !shown && !sheet && onReels()) advance();
      return {
        reels: fresh.splice(0, 20),
        done: done.splice(0),
        sheet: sharing,
        tapped: chosen,
        invite,
        drafted: filled,
        pick: pick(req.pick),
        deep: /^\/direct\/(?!inbox\/?$)./.test(now) || /^\/(p|reels?)\//.test(now),
        me: viewerName(),
        signedIn: signedIn(),
        place: onReels() ? "reels" : location.pathname.startsWith("/accounts/") ? "login" : "other",
        ready: document.readyState === "complete",
      };
    },
  });
})();
