# Flickroom

Watch Instagram Reels together on Android, Windows and Linux. Anyone in the room can swipe, and the next Reel from that person's own feed plays for everyone. The apps use Tauri 2 and TypeScript. The room server is Rust.

## Server

The apps always use `wss://flickroom.rexlnico.de/ws`, set as `SERVER` in `main.ts` and allowed in the `csp` of `src-tauri/tauri.conf.json`. The server runs on 138.201.140.18 as the Docker container `flickroom-server` from `/opt/flickroom`. The `nginx-proxy` container handles HTTPS and renews the certificate. No other port is open.

To update it, copy `server/` to that folder and run `docker compose up -d --build`. `docker logs flickroom-server` shows its output. To remove it, run `docker compose down` there.

## Use it

1. Install `Flickroom.apk` on a 64-bit Android phone, or run `Flickroom.exe` on Windows. Everyone in a room needs this version.
2. Tap the people icon at the top right, or slide from left to right, to open the room menu. On Windows, Escape works too.
3. Choose **Sign in** in that menu to use your own feed. Without it you get Instagram's logged-out Reels.
4. One person chooses **Start a room**. The others type the 6-character code.

Swipe up for your next Reel, swipe down to go back, tap to pause for everyone, double tap to like. On a computer use the wheel, arrow keys and Space, and point at the speaker icon at the top for the volume. Everyone rejoins by themselves after a dropout. Closing the app leaves the room.

## How it works

- **Feed:** Instagram's website runs in a separate hidden view, which is shown only for sign-in. A script there reads the Reels that Instagram sends to the page and moves the page on so it loads more. Passwords and cookies stay in that view. This is not an official Instagram API, so an Instagram change can break it, and automated use may conflict with Instagram's terms. Use a test account if that matters to you.
- **Player:** Flickroom plays the video files in its own full-screen player and preloads the next one.
- **Room:** The server keeps rooms in memory and sends each change to everyone. Apps ping it every 1.5 seconds and use the reply to match clocks. If the server restarts, the apps recreate the room. A room is removed when the last person leaves or closes the app. If their connection just ends, it stays for 2 minutes. That includes swiping the app away on Android, which gives the app no time to say goodbye. Anyone with the code can join.
- **Shared with the room:** the Reel's code, video link, thumbnail link, author, profile picture link, caption, like and comment counts, and playback position. The server does not pass on whether you liked it. Links are accepted only from Instagram's media servers. The links work without an account until they expire.

- **Likes and comments:** likes use the same operation as the heart on Instagram's website. Comments are read with your login. Writing one opens Instagram's own page.
- **Invites:** **Invite on Instagram** opens Messages and fills the invite into the chat you choose. You send it. Tapping an invite in Flickroom's Messages joins the room. Elsewhere it opens a page on the server with the code and, on Android, a button that opens the app.
- **Names:** signed in, the others see your Instagram username. Otherwise you can set a name.
- **Send:** opens Instagram's own share sheet, so Instagram sends the message.
- **Messages:** shows Instagram's own messages. Tapping a Reel there plays it for the room. The app recognises it from the message's link, so an Instagram change can break this.
- **Host:** the person who created the room. Under **Who can scroll** they choose everyone or only the host, and the server enforces it. While they are away, the person who has been there longest stands in.

## Limits

- Up to 16 people per room. Rooms stop syncing while the server is off.
- Android suspends the app in the background, so that device drops out and rejoins when reopened.
- Follows, saves and comment replies are only on the Instagram pages. Watch time is not reported to Instagram, so watching here may not train your recommendations.

## Linux

On Ubuntu 22.04 or newer and Debian 12 or newer, run `sudo apt install ./Flickroom.deb`. On Fedora 44 or newer, run `sudo dnf install ./Flickroom.rpm`. On other 64-bit PCs, run `chmod +x Flickroom.AppImage` and open it. The AppImage may need FUSE 2. It includes Noto Color Emoji under the SIL Open Font License.

## Release

Push a version tag. GitHub Actions then tests the project, builds all apps and publishes them as a release:

```sh
git tag v0.3.0
git push origin v0.3.0
```

The tag sets the version, and it must be higher than the last one for Android to accept the update. Starting the **Release** workflow by hand builds the apps without publishing.

The installed apps look for a newer release after starting and every 6 hours, and offer to install it. Desktop updates must be signed with the update key, whose public half is in `src-tauri/tauri.conf.json`. Its private half is in the secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Without it, installed desktop apps cannot be updated.

The Android key is in the repository secrets `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD`. Keep a backup of the key: without it, phones refuse updates to installed copies. Release builds use a different key than local debug builds, so switching between them needs an uninstall.

## Build

Needs Node 22.17+, Rust 1.94.1+ and the Tauri prerequisites. For Android set `JAVA_HOME` to JDK 21, `ANDROID_HOME` to an SDK with platform 37 and `NDK_HOME` to NDK r27d.

```sh
npm ci
cargo build --release --manifest-path server/Cargo.toml
node --test tests/server.test.mjs
cargo test --manifest-path src-tauri/Cargo.toml --lib
node node_modules/@tauri-apps/cli/tauri.js build
node node_modules/@tauri-apps/cli/tauri.js android build --debug --apk --target aarch64 x86_64
```

The Linux packages are built in a container, from any system with Docker:

```sh
docker build -t flickroom-linux linux
mkdir out
docker run --rm -v "$PWD:/src:ro" -v "$PWD/out:/out" flickroom-linux bash /src/linux/build.sh
```

Manrope is under the SIL Open Font License. Icons are from Lucide.
