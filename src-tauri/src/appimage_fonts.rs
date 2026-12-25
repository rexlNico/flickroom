//! Keeps vector colour fonts away from the WebKit inside the AppImage.
//!
//! That WebKit is built against FreeType 2.11 but, like every AppImage, runs with the system's
//! FreeType. Version 2.13 changed the COLRv1 structures, so drawing such a font aborts the web
//! process. Fedora's default emoji font is one. The AppImage therefore brings a bitmap emoji font
//! and hides the vector ones, through a fontconfig file that only this process and its children see.
use std::{
    env, fs, io,
    path::{Path, PathBuf},
};

const FONT: &str = "usr/share/flickroom/NotoColorEmoji.ttf";

/// Does nothing outside the AppImage. Call it before any other thread or font user starts.
pub fn setup() {
    let Some(font) = env::var_os("APPDIR").map(|dir| Path::new(&dir).join(FONT)) else {
        return;
    };
    if !font.is_file() {
        return;
    }
    match write(&font) {
        Ok(config) => env::set_var("FONTCONFIG_FILE", config),
        Err(e) => eprintln!("Flickroom could not set up its emoji font: {e}"),
    }
}

fn write(font: &Path) -> io::Result<PathBuf> {
    let cache = env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| env::var_os("HOME").map(|home| Path::new(&home).join(".cache")))
        .ok_or(io::ErrorKind::NotFound)?;
    let dir = cache.join("app.flickroom.watch/fonts");
    let fonts = dir.join("emoji");
    fs::create_dir_all(&fonts)?;
    // Files are renamed into place, so another running copy never sees half of one.
    let temp = dir.join(format!("{}.tmp", std::process::id()));

    // The AppImage is mounted somewhere else on each start, and fontconfig would leave a new cache
    // file behind every time. A copy has a fixed place.
    let copy = fonts.join("NotoColorEmoji.ttf");
    let size = |path: &Path| fs::metadata(path).map(|m| m.len()).ok();
    if size(&copy) != size(font) {
        fs::copy(font, &temp)?;
        fs::rename(&temp, &copy)?;
    }

    let config = dir.join("fonts.conf");
    let system = env::var_os("FONTCONFIG_FILE")
        .map(PathBuf::from)
        .filter(|file| !file.as_os_str().is_empty() && *file != config)
        .unwrap_or_else(|| "/etc/fonts/fonts.conf".into());
    fs::write(
        &temp,
        format!(
            r#"<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">{}</include>
  <dir>{}</dir>
  <selectfont><rejectfont><pattern>
    <patelt name="color"><bool>true</bool></patelt>
    <patelt name="outline"><bool>true</bool></patelt>
  </pattern></rejectfont></selectfont>
</fontconfig>
"#,
            escape(&system),
            escape(&fonts)
        ),
    )?;
    fs::rename(&temp, &config)?;
    Ok(config)
}

fn escape(path: &Path) -> String {
    path.to_string_lossy()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
}
