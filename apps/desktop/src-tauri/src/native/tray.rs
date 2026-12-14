//! A transient Windows popup. Windows owns keyboard navigation, submenus,
//! edge placement and dismissal. Only the row artwork is custom.
use super::{
    canvas::{Canvas, Frame},
    Native,
};
use crate::{look, taskbar};
use std::{
    mem::size_of,
    ptr::{null, null_mut},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    Graphics::Gdi::{CreateSolidBrush, DeleteObject, HBRUSH},
    UI::{
        Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
        Controls::{DRAWITEMSTRUCT, MEASUREITEMSTRUCT, ODS_SELECTED, ODT_MENU},
        HiDpi::GetDpiForWindow,
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

#[derive(Default)]
pub struct Packs(Mutex<Vec<(String, String)>>);

pub fn rescan(app: &AppHandle) {
    update_packs(app, look::list(app));
}

pub fn update_packs(app: &AppHandle, list: Vec<(String, String)>) {
    *app.state::<Packs>().0.lock().unwrap() = list;
}

struct Colors {
    bg: u32,
    ink: u32,
    muted: u32,
    accent: u32,
    hover: u32,
    line: u32,
    off: u32,
    danger: u32,
    green: u32,
    gold: u32,
}
impl Colors {
    fn system() -> Self {
        if taskbar::taskbar_theme() {
            Self {
                bg: 0xfffdfcff,
                ink: 0xff262039,
                muted: 0xff746d89,
                accent: 0xff6b4ad6,
                hover: 0xffeee9ff,
                line: 0xffe6e2ef,
                off: 0xffb2adc1,
                danger: 0xffc04b55,
                green: 0xff208768,
                gold: 0xffba7420,
            }
        } else {
            Self {
                bg: 0xff211f2d,
                ink: 0xfff5f3ff,
                muted: 0xffb6afca,
                accent: 0xffbda6ff,
                hover: 0xff3e345d,
                line: 0xff3a3649,
                off: 0xff635d76,
                danger: 0xffff929c,
                green: 0xff66d6ab,
                gold: 0xffffc36b,
            }
        }
    }
}

enum Detail {
    Header(String, String, bool),
    Plain,
    Text(String),
    Toggle(bool),
    Pack(bool),
    Line,
}
struct Row {
    action: String,
    title: String,
    icon: Option<Frame>,
    detail: Detail,
    color: u32,
}
impl Row {
    fn height(&self) -> u32 {
        match self.detail {
            Detail::Header(..) => 72,
            Detail::Line => 11,
            _ => 36,
        }
    }
    fn paint(&self, c: &Canvas, p: &Colors, selected: bool) {
        let (w, h) = (c.width, c.height);
        c.pill([-1, -1, w + 2, h + 2], 0, p.bg);
        match &self.detail {
            Detail::Header(mode, version, visible) => {
                c.pill([9, 7, w - 18, h - 12], 11, p.hover);
                if let Some(image) = &self.icon {
                    c.image(image, [19, 14, 44, 44]);
                }
                c.label("DeskPet LV999", [70, 13, w - 74, 25], 15., p.ink, true, false);
                c.label(version, [w - 83, 15, 58, 22], 11., p.accent, false, true);
                c.pill([73, 44, 7, 7], 4, if *visible { p.green } else { p.off });
                c.label(mode, [84, 37, w - 104, 21], 12., p.muted, false, false);
                return;
            }
            Detail::Line => {
                c.pill([16, h / 2, w - 32, 1], 0, p.line);
                return;
            }
            _ => {}
        }
        if selected {
            c.pill([7, 1, w - 14, h - 2], 8, p.hover);
        }
        if let Some(icon) = &self.icon {
            c.image(icon, [18, (h - 18) / 2, 18, 18]);
        }
        let color = if self.action == "quit" {
            p.danger
        } else if selected {
            p.accent
        } else {
            p.ink
        };
        let right = match self.detail {
            Detail::Text(_) => 126,
            Detail::Toggle(_) => 62,
            _ => 18,
        };
        c.label(&self.title, [46, 0, w - 46 - right, h], 13.5, color, false, false);
        match &self.detail {
            Detail::Toggle(on) => {
                let x = w - 50;
                c.pill([x, h / 2 - 9, 32, 18], 9, if *on { 0xff8766ed } else { p.off });
                c.pill([x + if *on { 16 } else { 2 }, h / 2 - 7, 14, 14], 7, 0xffffffff);
            }
            Detail::Text(value) => {
                let end = if self.action == "looks" {
                    // Windows paints its own black submenu chevron over this row.
                    if p.bg == 0xff211f2d {
                        c.pill([w - 18, h / 2 - 9, 15, 15], 8, p.accent);
                    }
                    27
                } else {
                    18
                };
                c.label(value, [w - 128, 0, 128 - end, h], 12., self.color, false, true);
            }
            _ => {}
        }
    }
}

struct Layout {
    rows: Vec<Row>,
    colors: Colors,
    scale: f32,
}

impl Layout {
    fn draw(&self, msg: u32, l: LPARAM) -> Option<LRESULT> {
        if l == 0 {
            return None;
        }
        // Item data is a checked index into this popup's immutable rows.
        unsafe {
            if msg == WM_MEASUREITEM {
                let item = &mut *(l as *mut MEASUREITEMSTRUCT);
                if item.CtlType != ODT_MENU {
                    return None;
                }
                let row = self.rows.get(item.itemData)?;
                item.itemWidth = (262. * self.scale).round() as u32;
                item.itemHeight = (row.height() as f32 * self.scale).round() as u32;
                return Some(1);
            }
            if msg == WM_DRAWITEM {
                let item = &*(l as *const DRAWITEMSTRUCT);
                if item.CtlType != ODT_MENU {
                    return None;
                }
                let row = self.rows.get(item.itemData)?;
                Canvas::menu_row(item.hDC, item.rcItem, self.scale, |c| {
                    row.paint(c, &self.colors, item.itemState & ODS_SELECTED != 0)
                });
                return Some(1);
            }
        }
        None
    }
}

unsafe extern "system" fn owner(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    let layout = &*(data as *const Layout);
    if let Ok(Some(result)) = std::panic::catch_unwind(|| layout.draw(msg, l)) {
        return result;
    }
    DefSubclassProc(hwnd, msg, w, l)
}

/// All handles belong to this invocation. Destroying the parent also frees any attached submenu.
struct Popup {
    hwnd: HWND,
    menu: HMENU,
    brush: HBRUSH,
}
impl Drop for Popup {
    fn drop(&mut self) {
        unsafe {
            if !self.hwnd.is_null() {
                RemoveWindowSubclass(self.hwnd, Some(owner), 1);
                DestroyWindow(self.hwnd);
            }
            if !self.menu.is_null() {
                DestroyMenu(self.menu);
            }
            if !self.brush.is_null() {
                DeleteObject(self.brush);
            }
        }
    }
}

pub fn show(app: &AppHandle, x: i32, y: i32, visible: bool) -> Result<Option<String>, ()> {
    let p = Colors::system();
    let preview = look::preview(app);
    let name = preview["name"].as_str().unwrap_or("内置小猫");
    let selected = preview["id"].as_str().unwrap_or_default();
    let power = app.try_state::<Native>().and_then(|state| {
        let scene = state.scene.lock().unwrap();
        scene.meters.weakest().map(|m| (m.tray_level(), m.low))
    });
    let mut contrast = HIGHCONTRASTW { cbSize: size_of::<HIGHCONTRASTW>() as u32, ..Default::default() };
    unsafe {
        SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            contrast.cbSize,
            (&mut contrast as *mut HIGHCONTRASTW).cast(),
            0,
        );
    }
    let custom = super::available(app) && contrast.dwFlags & HCF_HIGHCONTRASTON == 0;
    macro_rules! icon {
        ($name:literal) => {
            include_bytes!(concat!("../../icons/menu/", $name, ".png")).as_slice()
        };
    }
    let mut rows = Vec::new();
    let mut push = |action: &str, title: &str, bytes: &[u8], color: u32, detail: Detail| {
        let icon = if custom && !bytes.is_empty() {
            Frame::png(bytes).map(|f| if color == 0 { f } else { f.tint(color) })
        } else {
            None
        };
        rows.push(Row { action: action.into(), title: title.into(), icon, detail, color });
    };
    let mode =
        if app.get_webview_window(crate::pet::PET).is_some() { "兼容模式" } else { "轻量模式" };
    let status = if visible { "桌面显示中" } else { "桌宠已隐藏" };
    push(
        "",
        "DeskPet LV999",
        include_bytes!("../../icons/128x128.png"),
        0,
        Detail::Header(format!("{status}  ·  {mode}"), format!("v{}", app.package_info().version), visible),
    );
    push("console", "打开控制台", icon!("home"), p.accent, Detail::Plain);
    push("jump:Shelf", "文件架", icon!("shelf"), p.gold, Detail::Plain);
    let (level, low) = power.unwrap_or_default();
    push(
        "jump:Battery",
        "设备电量",
        icon!("battery"),
        if low { p.danger } else { p.green },
        Detail::Text(level),
    );
    push("", "", &[], 0, Detail::Line);
    push("pet", "显示桌宠", icon!("eye"), p.accent, Detail::Toggle(visible));
    push(
        "pin",
        "桌宠置顶",
        icon!("pin"),
        p.accent,
        Detail::Toggle(crate::pet::options(app)["alwaysOnTop"] == true),
    );
    push("looks", "桌宠形象", icon!("pet"), p.accent, Detail::Text(name.into()));
    push("taskbar", "任务栏电量条", icon!("strip"), p.accent, Detail::Toggle(taskbar::enabled(app)));
    push("", "", &[], 0, Detail::Line);
    push("jump:Settings", "设置", icon!("settings"), p.muted, Detail::Plain);
    push("quit", "退出应用", icon!("exit"), p.danger, Detail::Plain);
    push("jump:Library", "打开桌宠图鉴", icon!("pet"), p.accent, Detail::Plain);
    push("", "", &[], 0, Detail::Line);
    for (id, label) in app.state::<Packs>().0.lock().unwrap().iter() {
        let title = if label == id { id.clone() } else { format!("{label}（{id}）") };
        push(
            &format!("look:{id}"),
            &title,
            if selected == id { icon!("check") } else { &[] },
            p.accent,
            Detail::Pack(selected == id),
        );
    }
    for entry in look::BUILTINS.iter() {
        let id = entry["id"].as_str().unwrap();
        push(
            &format!("look:{id}"),
            entry["name"].as_str().unwrap(),
            if selected == id { icon!("check") } else { &[] },
            p.accent,
            Detail::Pack(selected == id),
        );
    }
    push("", "", &[], 0, Detail::Line);
    push("jump:Pet", "桌宠设置", icon!("settings"), p.accent, Detail::Plain);
    push("recover-pet", "找回桌宠", icon!("locate"), p.accent, Detail::Plain);
    push("looks-open", "打开形象文件夹", icon!("shelf"), p.gold, Detail::Plain);
    push("looks-rescan", "重新扫描", icon!("refresh"), p.accent, Detail::Plain);
    let split = rows.iter().position(|row| row.action == "jump:Library").ok_or(())?;

    unsafe {
        // A hidden owner at the click location provides the correct monitor DPI,
        // even when the pet is hidden or on another display.
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            windows_sys::w!("STATIC"),
            null(),
            WS_POPUP,
            x,
            y,
            1,
            1,
            null_mut(),
            null_mut(),
            null_mut(),
            null(),
        );
        if hwnd.is_null() {
            return Err(());
        }
        let scale = GetDpiForWindow(hwnd).max(96) as f32 / 96.;
        let layout = Layout { rows, colors: p, scale };
        let background = layout.colors.bg.swap_bytes() >> 8;
        let popup = Popup { hwnd, menu: CreatePopupMenu(), brush: CreateSolidBrush(background) };
        if popup.menu.is_null() {
            return Err(());
        }
        let custom = custom
            && !popup.brush.is_null()
            && SetWindowSubclass(hwnd, Some(owner), 1, &layout as *const Layout as usize) != 0;
        let info = MENUINFO {
            cbSize: size_of::<MENUINFO>() as u32,
            fMask: MIM_BACKGROUND | MIM_STYLE,
            dwStyle: MNS_NOCHECK,
            hbrBack: popup.brush,
            ..Default::default()
        };
        if custom {
            SetMenuInfo(popup.menu, &info);
        }
        let mut submenu = null_mut();
        for (index, row) in layout.rows.iter().enumerate() {
            let mut title: Vec<_> = row.title.replace('&', "&&").encode_utf16().chain(Some(0)).collect();
            let mut mi = MENUITEMINFOW {
                cbSize: size_of::<MENUITEMINFOW>() as u32,
                fMask: MIIM_FTYPE | MIIM_ID | MIIM_STATE | MIIM_STRING | MIIM_DATA,
                fType: if custom { MFT_OWNERDRAW } else { MFT_STRING },
                fState: match row.detail {
                    Detail::Header(..) | Detail::Line => MFS_DISABLED,
                    Detail::Toggle(true) | Detail::Pack(true) => MFS_CHECKED,
                    _ => MFS_ENABLED,
                },
                wID: index as u32 + 1,
                dwItemData: index,
                dwTypeData: title.as_mut_ptr(),
                ..Default::default()
            };
            if !custom && matches!(row.detail, Detail::Line) {
                mi.fType = MFT_SEPARATOR;
            }
            if row.action == "looks" {
                submenu = CreatePopupMenu();
                if submenu.is_null() {
                    return Err(());
                }
                if custom {
                    SetMenuInfo(submenu, &info);
                }
                mi.fMask |= MIIM_SUBMENU;
                mi.hSubMenu = submenu;
            }
            let menu = if index < split { popup.menu } else { submenu };
            if InsertMenuItemW(menu, u32::MAX, 1, &mi) == 0 {
                if !mi.hSubMenu.is_null() {
                    DestroyMenu(mi.hSubMenu);
                }
                return Err(());
            }
        }
        SetForegroundWindow(hwnd);
        let cmd = TrackPopupMenuEx(
            popup.menu,
            TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_RIGHTALIGN | TPM_BOTTOMALIGN | TPM_WORKAREA,
            x,
            y,
            hwnd,
            null(),
        );
        PostMessageW(hwnd, WM_NULL, 0, 0);
        Ok(layout.rows.get((cmd as usize).wrapping_sub(1)).map(|r| r.action.clone()))
    }
}
