#!/bin/bash
# Runs inside the container. /src is the project (read only), /out receives the packages.
set -e
mkdir -p /app/src-tauri
cp -r /src/{package.json,package-lock.json,index.html,main.ts,style.css,tsconfig.json,public} /app/
cp -r /src/src-tauri/{Cargo.toml,Cargo.lock,build.rs,tauri.conf.json,tauri.linux.conf.json,capabilities,icons,src} /app/src-tauri/
mkdir -p /app/src-tauri/gen/android/app/src/main/assets
cp /src/src-tauri/gen/android/app/src/main/assets/instagram-source.js /app/src-tauri/gen/android/app/src/main/assets/
cd /app
npm ci --no-audit --no-fund
echo "{\"version\":\"${VERSION:-$(node -p 'require("./src-tauri/tauri.conf.json").version')}\",\"bundle\":{\"createUpdaterArtifacts\":$([ -n "$TAURI_SIGNING_PRIVATE_KEY" ] && echo true || echo false)}}" > version.json
node node_modules/@tauri-apps/cli/tauri.js build --config version.json
cp src-tauri/target/release/bundle/deb/*.deb /out/Flickroom.deb
cp src-tauri/target/release/bundle/rpm/*.rpm /out/Flickroom.rpm
cp src-tauri/target/release/bundle/appimage/*.AppImage /out/Flickroom.AppImage
# Signatures for the updater exist only when the update key was passed in.
for type in deb rpm appimage; do
  for sig in src-tauri/target/release/bundle/$type/*.sig; do
    [ -e "$sig" ] || continue
    name=${sig%.sig}
    cp "$sig" "/out/Flickroom.${name##*.}.sig"
  done
done
