use std::{cell::Cell, time::Instant};
use webkit2gtk::WebViewExt;

/// Reloads a page whose process crashed, because WebKit would leave an empty grey area.
/// A page that crashes again within a minute stays down, so this cannot loop.
pub fn reload_after_crash(view: &tauri::Webview) -> tauri::Result<()> {
    view.with_webview(|view| {
        let last = Cell::new(None::<Instant>);
        view.inner()
            .connect_web_process_terminated(move |view, reason| {
                let again = last
                    .replace(Some(Instant::now()))
                    .is_some_and(|at| at.elapsed().as_secs() < 60);
                eprintln!(
                    "A Flickroom page stopped ({reason:?}), reloading: {}",
                    !again
                );
                if !again {
                    view.reload();
                }
            });
    })
}
