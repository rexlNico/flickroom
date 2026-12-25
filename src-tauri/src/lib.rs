#[cfg(desktop)]
mod desktop_panel;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Android has its own Instagram view in InstagramPanel.kt.
    #[cfg(desktop)]
    let builder = builder
        .manage(tokio::sync::Mutex::new(desktop_panel::Panel::default()))
        .invoke_handler(tauri::generate_handler![desktop_panel::desktop_panel]);
    builder
        .run(tauri::generate_context!())
        .expect("Flickroom startup failed");
}
