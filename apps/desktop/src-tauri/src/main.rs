#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// Desktop host wiring. Each feature lives in its own module with `setup` (and `stop` when it owns a process);
// a new feature adds its module here, its commands to the handler list, and its UI under src/features/.
mod battery;
mod console;
mod desktop;
mod executor;
mod look;
mod native;
mod notion;
mod pet;
mod runtime;
mod shelf;
mod sidecar;
mod taskbar;

use tauri::Manager;

fn main() {
    let context = tauri::generate_context!();
    let startup_name = context.config().identifier.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| console::open(app, None)))
        .plugin(tauri_plugin_autostart::Builder::new().app_name(startup_name).build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol(look::SCHEME, look::serve)
        .setup(|app| {
            let automatic = std::fs::read(app.path().app_local_data_dir()?.join("desktop-settings.json")).ok()
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                .and_then(|v| v["automatic_checks"].as_bool()).unwrap_or(true);
            app.manage(desktop::DesktopState::new(automatic));
            app.manage(console::Console::default());
            notion::setup(app.handle()).map_err(std::io::Error::other)?;
            pet::setup(app.handle());
            look::setup(app.handle());
            native::setup(app.handle());
            taskbar::setup(app.handle())?;
            // Register the native surfaces before either worker can publish its first reading.
            shelf::setup(app.handle());
            battery::setup(app.handle());
            executor::setup(app.handle());
            pet::create_tray(app.handle())?;
            pet::create_pet_window(app.handle())?;
            desktop::schedule_checks(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            notion::notion_active, notion::backend_snapshot, notion::verify_workspace, notion::connect_workspace, notion::reauthorize_workspace,
            notion::page_route_request, notion::client_request, notion::oauth_request, notion::open_notion_authorization,
            notion::content_request,
            desktop::desktop_settings, desktop::set_autostart, desktop::set_update_checks, desktop::check_app_update,
            desktop::install_app_update,
            console::console_ready, console::console_close,
            battery::battery_snapshot, battery::battery_refresh,
            shelf::shelf_status, shelf::shelf_request,
            executor::executor_request,
            pet::show_console, pet::quit_app, pet::pet_expand, pet::pet_open, look::pet_look,
            pet::pet_status, pet::pet_control, pet::pet_packs, native::pet_drag,
            look::pet_preview, look::pet_preview_close,
            taskbar::taskbar_fit, taskbar::taskbar_theme,
        ])
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Destroyed if window.label() == "main" => {
                pet::end_preview(window.app_handle());
                notion::console_closed(window.app_handle());
                look::clear_previews(window.app_handle());
                console::closed(window.app_handle());
            }
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
                if matches!(window.label(), pet::PET | native::PET) => pet::moved(window),
            _ => {}
        })
        .build(context)
        .expect("DeskPet LV999 could not start")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                pet::flush_position(app);
                shelf::stop(app);
                notion::stop(app);
            }
        });
}
