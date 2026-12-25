#[cfg(target_os = "linux")]
mod appimage_fonts;
#[cfg(desktop)]
mod desktop_panel;
#[cfg(desktop)]
mod updates;
#[cfg(target_os = "linux")]
mod web_process;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    appimage_fonts::setup();
    let builder = tauri::Builder::default();
    // Android has its own Instagram view in InstagramPanel.kt.
    #[cfg(desktop)]
    let builder = builder
        .manage(tokio::sync::Mutex::new(desktop_panel::Panel::default()))
        .manage(updates::Offer::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            desktop_panel::desktop_panel,
            updates::update_check,
            updates::update_install,
            updates::update_restart
        ]);
    #[cfg(target_os = "linux")]
    let builder = builder.setup(|app| {
        use tauri::Manager;
        if let Some(main) = app.get_webview("main") {
            web_process::reload_after_crash(&main)?;
        }
        Ok(())
    });
    // WebKit ends the page without telling it, so the room would not learn that the viewer left.
    #[cfg(target_os = "linux")]
    let builder = builder.on_window_event(|window, event| {
        use tauri::Manager;
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = window.hide();
            if let Some(main) = window.get_webview("main") {
                let _ = main.eval("dispatchEvent(new Event('pagehide'))");
            }
            let window = window.clone();
            std::thread::spawn(move || {
                // Long enough for the message to be sent.
                std::thread::sleep(std::time::Duration::from_millis(250));
                let _ = window.destroy();
            });
        }
    });
    builder
        .run(tauri::generate_context!())
        .expect("Flickroom startup failed");
}
