//! Keeps Flickroom rooms in memory and passes changes to everyone in them.
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, State,
    },
    http::{HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    net::UdpSocket,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    sync::{mpsc, Semaphore},
    time::{sleep, timeout},
};

const LETTERS: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE: usize = 6;
const SEATS: usize = 16;
const ROOMS: usize = 5000;
const CONNECTIONS: usize = 2000;
/// Apps ping every 1.5 seconds, so this much silence means the device is gone.
const SILENCE: Duration = Duration::from_secs(20);
/// Someone who only lost the connection, or switched apps to send the code, finds the room again.
const KEEP_EMPTY: Duration = Duration::from_secs(120);

#[derive(Clone, Serialize, Deserialize)]
struct Reel {
    code: String,
    url: String,
    #[serde(default)]
    poster: String,
    #[serde(default)]
    user: String,
    #[serde(default)]
    caption: String,
    #[serde(default)]
    pic: String,
    #[serde(default)]
    likes: u64,
    #[serde(default)]
    comments: u64,
}
fn media(link: &str) -> bool {
    link.len() <= 3000
        && url::Url::parse(link).is_ok_and(|u| {
            u.scheme() == "https"
                && u.port().is_none()
                && u.username().is_empty()
                && u.password().is_none()
                && u.host_str()
                    .is_some_and(|h| h.ends_with(".cdninstagram.com") || h.ends_with(".fbcdn.net"))
        })
}
impl Reel {
    /// Nobody may point other people's players anywhere but Instagram's media servers.
    fn valid(&self) -> bool {
        (5..=32).contains(&self.code.len())
            && self
                .code
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
            && media(&self.url)
            && (self.poster.is_empty() || media(&self.poster))
            && (self.pic.is_empty() || media(&self.pic))
            && self.likes.max(self.comments) < 1 << 40
            && self.user.chars().count() <= 40
            && self.caption.chars().count() <= 300
    }
}

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
enum Ask {
    Create {
        id: String,
        #[serde(default)]
        name: String,
    },
    /// `make` brings a known room back after the server restarted. The creator's app then
    /// restores its own role and the scrolling rule.
    Join {
        id: String,
        room: String,
        make: bool,
        #[serde(default)]
        name: String,
        #[serde(default)]
        owner: bool,
        #[serde(default)]
        lock: bool,
    },
    Name { name: String },
    /// Only the host may scroll.
    Lock { on: bool },
    Show { reel: Reel, ms: u64 },
    Play { code: String, on: bool, ms: u64 },
    Ping { c: f64 },
    /// The viewer left or closed the app.
    Leave,
}

struct Member {
    device: String,
    name: String,
    joined: Instant,
    tx: mpsc::Sender<String>,
    /// How many of this connection's changes have been handled.
    ack: u64,
}
struct Room {
    reel: Option<Reel>,
    playing: bool,
    /// The Reel was at `ms` when the server clock read `at`.
    ms: u64,
    at: u64,
    members: HashMap<u64, Member>,
    /// The device that created the room.
    owner: Option<String>,
    lock: bool,
    used: Instant,
}
struct App {
    open: Arc<Semaphore>,
    born: Instant,
    rooms: Mutex<HashMap<String, Room>>,
}
impl App {
    fn now(&self) -> u64 {
        self.born.elapsed().as_millis() as u64
    }
}
impl Room {
    fn new(now: u64) -> Self {
        Self {
            reel: None,
            playing: true,
            ms: 0,
            at: now,
            members: HashMap::new(),
            owner: None,
            lock: false,
            used: Instant::now(),
        }
    }
    /// The creator while connected, otherwise whoever has been here longest.
    fn host(&self) -> Option<u64> {
        self.members
            .iter()
            .min_by_key(|(id, m)| (Some(&m.device) != self.owner.as_ref(), m.joined, **id))
            .map(|(id, _)| *id)
    }
    fn tell(&mut self, code: &str, now: u64) {
        self.used = Instant::now();
        let count = self.members.len();
        let host = self.host();
        let mut order: Vec<_> = self.members.iter().collect();
        order.sort_by_key(|(id, m)| (Some(**id) != host, m.joined, **id));
        for (me, m) in &self.members {
            let people: Vec<_> = order
                .iter()
                .map(|(id, p)| {
                    serde_json::json!({ "name": p.name, "host": Some(**id) == host, "you": *id == me })
                })
                .collect();
            let text = serde_json::json!({
                "t": "state", "room": code, "reel": self.reel, "playing": self.playing,
                "ms": self.ms, "at": self.at, "now": now, "count": count, "ack": m.ack,
                "people": people, "lock": self.lock, "host": Some(*me) == host,
            });
            // A device that cannot keep up reconnects and gets the newest state.
            let _ = m.tx.try_send(text.to_string());
        }
    }
    fn show(&mut self, reel: Reel, ms: u64, now: u64) {
        if reel.valid() && self.reel.as_ref().map(|r| &r.code) != Some(&reel.code) {
            self.reel = Some(reel);
            self.ms = ms.min(3_600_000);
            self.at = now;
            self.playing = true;
        }
    }
    fn play(&mut self, code: &str, on: bool, ms: u64, now: u64) {
        // Ignores a tap meant for a Reel someone else has already swiped away.
        if self.reel.as_ref().is_some_and(|r| r.code == code) && self.playing != on {
            self.playing = on;
            self.ms = ms.min(86_400_000);
            self.at = now;
        }
    }
}
fn tidy_name(name: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(30).collect();
    match name.trim() {
        "" => "Guest".into(),
        name => name.into(),
    }
}
fn clean(code: &str) -> Option<String> {
    let code: String = code
        .to_uppercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect();
    (code.len() == CODE && code.bytes().all(|b| LETTERS.contains(&b))).then_some(code)
}

/// Leaves the room however the connection ends.
struct Seat {
    app: Arc<App>,
    room: String,
    id: u64,
    /// Left on purpose, so an empty room can go at once.
    left: bool,
}
impl Drop for Seat {
    fn drop(&mut self) {
        let now = self.app.now();
        let mut rooms = self.app.rooms.lock().unwrap();
        let Some(room) = rooms.get_mut(&self.room) else {
            return;
        };
        if room.members.remove(&self.id).is_none() {
            return;
        }
        if self.left && room.members.is_empty() {
            rooms.remove(&self.room);
        } else {
            room.tell(&self.room, now);
        }
    }
}

struct Hello {
    device: String,
    name: String,
    /// The room and whether it may be created again. None starts a new room.
    room: Option<(String, bool)>,
    owner: bool,
    lock: bool,
}
fn enter(app: &Arc<App>, hello: Hello, tx: &mpsc::Sender<String>) -> Result<Seat, &'static str> {
    let device = hello.device;
    let now = app.now();
    let mut rooms = app.rooms.lock().unwrap();
    let code = match hello.room {
        Some((text, make)) => {
            let code = clean(&text).ok_or("A room code has 6 letters and numbers.")?;
            if !make && !rooms.contains_key(&code) {
                return Err("There is no room with this code.");
            }
            code
        }
        None => loop {
            let code: String = rand::random::<[u8; CODE]>()
                .iter()
                .map(|b| LETTERS[(b % 32) as usize] as char)
                .collect();
            if !rooms.contains_key(&code) {
                break code;
            }
        },
    };
    if rooms.len() >= ROOMS && !rooms.contains_key(&code) {
        return Err("The server is full. Try again later.");
    }
    let room = rooms.entry(code.clone()).or_insert_with(|| Room::new(now));
    // A reconnecting device takes over its old place.
    room.members.retain(|_, m| m.device != device);
    if room.members.len() >= SEATS {
        return Err("This room is full.");
    }
    if hello.owner && room.owner.is_none() {
        room.owner = Some(device.clone());
        room.lock = hello.lock;
    }
    let id = rand::random();
    room.members.insert(
        id,
        Member {
            device,
            name: tidy_name(&hello.name),
            joined: Instant::now(),
            tx: tx.clone(),
            ack: 0,
        },
    );
    room.tell(&code, now);
    Ok(Seat {
        app: app.clone(),
        room: code,
        id,
        left: false,
    })
}

async fn serve(socket: WebSocket, app: Arc<App>) {
    let (mut out, mut input) = socket.split();
    let (tx, mut rx) = mpsc::channel::<String>(64);
    let mut writer = tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            let sent = timeout(Duration::from_secs(10), out.send(Message::Text(text.into())));
            if !matches!(sent.await, Ok(Ok(()))) {
                break;
            }
        }
    });
    let mut seat: Option<Seat> = None;
    let mut misses = 0;
    let (mut window, mut heard) = (Instant::now(), 0);
    loop {
        let message = tokio::select! {
            m = timeout(SILENCE, input.next()) => m,
            _ = &mut writer => break,
        };
        let Ok(Some(Ok(message))) = message else { break };
        let text = match message {
            Message::Text(text) => text,
            // 1001 is what a browser view sends when its page is closed.
            Message::Close(why) => {
                if let Some(seat) = &mut seat {
                    seat.left = why.is_some_and(|w| w.code == 1001);
                }
                break;
            }
            _ => continue,
        };
        if window.elapsed() > Duration::from_secs(1) {
            (window, heard) = (Instant::now(), 0);
        }
        heard += 1;
        if heard > 60 {
            break;
        }
        let Ok(ask) = serde_json::from_str::<Ask>(&text) else {
            break;
        };
        let now = app.now();
        let hello = match ask {
            Ask::Ping { c } => {
                let pong = serde_json::json!({ "t": "pong", "c": c, "s": now });
                let _ = tx.try_send(pong.to_string());
                continue;
            }
            Ask::Leave => {
                if let Some(seat) = &mut seat {
                    seat.left = true;
                }
                break;
            }
            Ask::Create { id, name } => Hello {
                device: id,
                name,
                room: None,
                owner: true,
                lock: false,
            },
            Ask::Join {
                id,
                room,
                make,
                name,
                owner,
                lock,
            } => Hello {
                device: id,
                name,
                room: Some((room, make)),
                owner,
                lock,
            },
            change => {
                let Some(seat) = &seat else { break };
                let mut rooms = app.rooms.lock().unwrap();
                let Some(room) = rooms.get_mut(&seat.room) else { break };
                // This device has reconnected elsewhere, so this connection is over.
                let host = room.host() == Some(seat.id);
                let Some(member) = room.members.get_mut(&seat.id) else { break };
                if matches!(change, Ask::Show { .. } | Ask::Play { .. }) {
                    member.ack += 1;
                }
                match change {
                    Ask::Name { name } => member.name = tidy_name(&name),
                    Ask::Lock { on } if host => room.lock = on,
                    // The answer below puts a guest who may not scroll back on the room's Reel.
                    Ask::Show { .. } if room.lock && !host => {}
                    Ask::Show { reel, ms } => room.show(reel, ms, now),
                    Ask::Play { code, on, ms } => room.play(&code, on, ms, now),
                    _ => {}
                }
                room.tell(&seat.room, now);
                continue;
            }
        };
        if seat.is_some() || hello.device.len() > 64 {
            break;
        }
        match enter(&app, hello, &tx) {
            Ok(new) => seat = Some(new),
            Err(text) => {
                // Slows down anyone guessing room codes.
                sleep(Duration::from_millis(400)).await;
                let _ = tx.try_send(serde_json::json!({ "t": "error", "text": text }).to_string());
                misses += 1;
                if misses >= 5 {
                    sleep(Duration::from_millis(200)).await;
                    break;
                }
            }
        }
    }
    drop(seat);
    writer.abort();
}

async fn upgrade(State(app): State<Arc<App>>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    // Other websites open on a device must not be able to use the server.
    let origin = headers.get("origin").map(|o| o.to_str().unwrap_or("?"));
    if !matches!(
        origin,
        None | Some("http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost" | "http://localhost:5173")
    ) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(place) = app.open.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    ws.max_message_size(16 * 1024)
        .on_upgrade(move |socket| async move {
            serve(socket, app).await;
            drop(place);
        })
}

/// The page behind an invite link.
async fn invite(Path(code): Path<String>) -> Response {
    let Some(code) = clean(&code) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let page = include_str!("invite.html")
        .replace("{{CODE}}", &code)
        .replace("{{SPACED}}", &format!("{} {}", &code[..3], &code[3..]));
    let rules = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";
    (
        [
            ("content-security-policy", rules),
            ("referrer-policy", "no-referrer"),
        ],
        Html(page),
    )
        .into_response()
}

#[tokio::main]
async fn main() {
    let port = std::env::var("PORT").unwrap_or_else(|_| "8787".into());
    let app = Arc::new(App {
        open: Arc::new(Semaphore::new(CONNECTIONS)),
        born: Instant::now(),
        rooms: Mutex::default(),
    });
    let sweep = app.clone();
    tokio::spawn(async move {
        loop {
            sleep(Duration::from_secs(15)).await;
            let mut rooms = sweep.rooms.lock().unwrap();
            rooms.retain(|_, r| !r.members.is_empty() || r.used.elapsed() < KEEP_EMPTY);
        }
    });
    let routes = Router::new()
        .route("/", get(|| async { "Flickroom server is running." }))
        .route("/ws", get(upgrade))
        .route("/j/{code}", get(invite))
        .with_state(app);
    let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".into());
    let listener = match tokio::net::TcpListener::bind(format!("{host}:{port}")).await {
        Ok(listener) => listener,
        Err(e) => {
            println!("Could not start on port {port}: {e}\nIs the server already running?");
            sleep(Duration::from_secs(15)).await;
            std::process::exit(1);
        }
    };
    // Finds the address other devices use. Connecting a UDP socket sends nothing.
    let ip = UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect("192.0.2.1:9").and_then(|_| s.local_addr()))
        .map_or("127.0.0.1".into(), |a| a.ip().to_string());
    println!("Flickroom server is running. Keep this window open.\nServer address for the app: {ip}:{port}");
    axum::serve(listener, routes).await.unwrap();
}
