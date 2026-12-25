// Writes the files the installed apps read to find updates. usage: node update-files.mjs <folder> <version> <base url>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [folder, version, base] = process.argv.slice(2);
const app = (name) => ({
  url: `${base}/${name}`,
  signature: readFileSync(join(folder, name + ".sig"), "utf8").trim(),
});
const windows = app("Flickroom-windows-setup.exe");
writeFileSync(
  join(folder, "latest.json"),
  JSON.stringify(
    {
      version,
      pub_date: new Date().toISOString(),
      platforms: {
        "windows-x86_64": windows,
        "windows-x86_64-nsis": windows,
        "linux-x86_64-appimage": app("Flickroom-linux.AppImage"),
        "linux-x86_64-deb": app("Flickroom-linux.deb"),
        "linux-x86_64-rpm": app("Flickroom-linux.rpm"),
      },
    },
    null,
    2,
  ),
);
const sha256 = createHash("sha256").update(readFileSync(join(folder, "Flickroom-android.apk"))).digest("hex");
writeFileSync(join(folder, "android.json"), JSON.stringify({ version, sha256 }, null, 2));
