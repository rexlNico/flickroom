use anyhow::{ensure, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{
    webview::{NewWindowResponse, WebviewBuilder},
    LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewUrl,
};
use tokio::sync::{oneshot, Mutex};

const LABEL: &str = "instagram";
const FEED: &str = "https://www.instagram.com/reels/";
const HOME: &str = "https://www.instagram.com/";
const SOURCE: &str = include_str!("../gen/android/app/src/main/assets/instagram-source.js");
// Instagram's phone layout is the one that keeps loading the feed in a narrow page.
const AGENT: &str = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
// The defaults, plus keeping the page active while it sits outside the window.
const BROWSER: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding";

#[derive(Default)]
pub struct Panel {
    bounds: Option<[i32; 4]>,
    asleep: bool,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Request {
    show: bool,
    more: bool,
    busy: bool,
    sheet: String,
    pick: String,
    draft: String,
    play: bool,
    cmd: Value,
    open: String,
    width: i32,
    height: i32,
    top: i32,
    bottom: i32,
}

fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some("www.instagram.com" | "instagram.com" | "m.instagram.com")
        )
}

impl Panel {
    fn update(&mut self, main: &Webview, req: Request) -> Result<oneshot::Receiver<String>> {
        ensure!(
            [req.width, req.height, req.top, req.bottom]
                .iter()
                .all(|n| (0..=32768).contains(n))
                && req.width > 0
                && req.height > req.top + req.bottom,
            "Invalid panel bounds"
        );
        // Parked beside the window, the page keeps running without covering the player.
        let left = if req.show { 0 } else { req.width + 64 };
        let bounds = [left, req.top, req.width, req.height - req.top - req.bottom];
        let position = LogicalPosition::new(bounds[0] as f64, bounds[1] as f64);
        let size = LogicalSize::new(bounds[2] as f64, bounds[3] as f64);
        let view = match main.get_webview(LABEL) {
            Some(view) => view,
            None => {
                let profile = main.path().app_local_data_dir()?.join("Instagram");
                std::fs::create_dir_all(&profile)?;
                let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(FEED.parse()?))
                    .data_directory(profile)
                    .user_agent(AGENT)
                    .additional_browser_args(BROWSER)
                    .initialization_script(SOURCE)
                    .focused(false)
                    .on_navigation(allowed)
                    .on_new_window(|_, _| NewWindowResponse::Deny)
                    .on_download(|_, _| false);
                self.bounds = Some(bounds);
                self.asleep = false;
                let view = main.window().add_child(builder, position, size)?;
                #[cfg(target_os = "linux")]
                crate::web_process::reload_after_crash(&view)?;
                view
            }
        };
        // On Linux the page costs processor time even beside the window, so it sleeps while enough
        // Reels are waiting. It still answers scripts.
        let asleep = cfg!(target_os = "linux") && !req.show && !req.busy && req.open.is_empty();
        if self.asleep != asleep {
            if asleep { view.hide() } else { view.show() }?;
            self.asleep = asleep;
        }
        if self.bounds != Some(bounds) {
            view.set_bounds(Rect {
                position: position.into(),
                size: size.into(),
            })?;
            let was = self.bounds.replace(bounds);
            if was.is_some_and(|b| b[0] != left) {
                if req.show { &view } else { main }.set_focus()?;
            }
        }
        if !req.open.is_empty() {
            let url = Url::parse(HOME)?.join(&req.open)?;
            ensure!(allowed(&url), "Not an Instagram page");
            view.navigate(url)?;
        }
        let ask = json!({"show": req.show, "more": req.more, "sheet": req.sheet, "cmd": req.cmd, "pick": req.pick, "play": req.play, "draft": req.draft});
        let (tx, rx) = oneshot::channel();
        let tx = std::sync::Mutex::new(Some(tx));
        view.eval_with_callback(
            format!("window.__flick ? window.__flick({ask}) : null"),
            move |s| {
                if let Some(tx) = tx.lock().unwrap().take() {
                    let _ = tx.send(s);
                }
            },
        )?;
        Ok(rx)
    }
}

#[tauri::command]
pub async fn desktop_panel(
    webview: Webview,
    state: tauri::State<'_, Mutex<Panel>>,
    req: Request,
) -> Result<Value, String> {
    if webview.label() != "main" {
        return Err("Only available to the app".into());
    }
    let rx = state
        .lock()
        .await
        .update(&webview, req)
        .map_err(|e| e.to_string())?;
    let Ok(Ok(reply)) = tokio::time::timeout(std::time::Duration::from_secs(2), rx).await else {
        return Ok(Value::Null);
    };
    if reply.len() > 400_000 {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_str(&reply).unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_navigation() {
        assert!(allowed(&FEED.parse().unwrap()));
        for url in [
            "https://www.instagram.com.invalid/",
            "http://instagram.com/",
            "https://instagram.com:8443/",
            "https://instagram.com@invalid.com/",
            "http://tauri.localhost/",
        ] {
            assert!(!allowed(&url.parse().unwrap()));
        }
    }
}
