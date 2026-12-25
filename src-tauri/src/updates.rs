//! Updates for Windows and Linux. The updater only installs files signed with our update key.
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{ipc::Channel, AppHandle, State, Webview};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Offer(Mutex<Option<Update>>);

fn main_only(webview: &Webview) -> Result<(), String> {
    // The Instagram page must never be able to reach this.
    (webview.label() == "main")
        .then_some(())
        .ok_or_else(|| "Only available to the app".into())
}

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    webview: Webview,
    offer: State<'_, Offer>,
) -> Result<Value, String> {
    main_only(&webview)?;
    let found = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let reply = match &found {
        Some(update) => json!({"state": "available", "version": update.version}),
        None => json!({"state": "current"}),
    };
    *offer.0.lock().unwrap() = found;
    Ok(reply)
}

/// On Windows the installer closes the app and opens it again by itself.
#[tauri::command]
pub async fn update_install(
    webview: Webview,
    offer: State<'_, Offer>,
    progress: Channel<Value>,
) -> Result<Value, String> {
    main_only(&webview)?;
    let update = offer.0.lock().unwrap().clone().ok_or("No update")?;
    let (mut done, mut shown) = (0u64, 0u64);
    update
        .download_and_install(
            |chunk, total| {
                done += chunk as u64;
                let percent = total.filter(|t| *t > 0).map_or(0, |t| done * 100 / t);
                if percent != shown {
                    shown = percent;
                    let _ = progress.send(json!({"state": "downloading", "percent": percent}));
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    Ok(json!({"state": "ready"}))
}

#[tauri::command]
pub fn update_restart(app: AppHandle, webview: Webview) -> Result<(), String> {
    main_only(&webview)?;
    app.restart()
}
