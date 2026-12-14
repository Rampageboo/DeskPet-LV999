//! A premultiplied BGRA surface. The window manager retains the last frame;
//! we allocate a drawing context only when the displayed pixels change.
use std::{
    mem::size_of,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT, SIZE},
    Graphics::{Gdi::*, GdiPlus as gd},
    UI::{
        HiDpi::GetDpiForWindow,
        WindowsAndMessaging::{GetClientRect, UpdateLayeredWindow, ULW_ALPHA},
    },
};

pub struct Graphics(usize);
impl Graphics {
    pub fn start() -> Option<Self> {
        let input =
            gd::GdiplusStartupInput { GdiplusVersion: 1, SuppressExternalCodecs: 1, ..Default::default() };
        let mut token = 0;
        (unsafe { gd::GdiplusStartup(&mut token, &input, null_mut()) } == gd::Ok).then(|| Self(token))
    }
}
impl Drop for Graphics {
    fn drop(&mut self) {
        unsafe {
            gd::GdiplusShutdown(self.0);
        }
    }
}

pub struct Frame {
    pixels: Vec<u8>,
    width: i32,
    height: i32,
}
impl Frame {
    pub fn png(bytes: &[u8]) -> Option<Self> {
        // Check dimensions before committing decoded memory for a local character frame.
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes.get(12..16)? != b"IHDR" {
            return None;
        }
        let dimension = |at| u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap());
        if bytes.len() < 24 || dimension(16).saturating_mul(dimension(20)) > 2048 * 2048 {
            return None;
        }
        let decoded = tauri::image::Image::from_bytes(bytes).ok()?;
        Some(Self::from_rgba(decoded.width(), decoded.height(), decoded.rgba().to_vec()))
    }

    /// Cache the native surface format so zoomed frames don't require GDI+
    /// to convert straight alpha again on each draw.
    fn from_rgba(width: u32, height: u32, mut pixels: Vec<u8>) -> Self {
        for p in pixels.chunks_exact_mut(4) {
            let a = p[3] as u16;
            if a == 0 {
                p.fill(0);
            } else {
                p.swap(0, 2);
                if a != 255 {
                    for c in &mut p[..3] {
                        *c = ((*c as u16 * a + 127) / 255) as u8;
                    }
                }
            }
        }
        Self { pixels, width: width as i32, height: height as i32 }
    }

    /// Average premultiplied BGRA into the smallest suitable cache level.
    pub fn png_at(bytes: &[u8], target_height: u32) -> Option<Self> {
        let full = Self::png(bytes)?;
        Some(full.fitted(target_height))
    }

    fn fitted(self, target_height: u32) -> Self {
        let (width, height) = (self.width as usize, self.height as usize);
        let factor = [4, 2]
            .into_iter()
            .find(|&n| height / n >= target_height.max(1) as usize && width % n == 0 && height % n == 0);
        let Some(factor) = factor else { return self };
        let (w, h) = (width / factor, height / factor);
        let mut pixels = vec![0; w * h * 4];
        let count = (factor * factor) as u32;
        for (y, row) in pixels.chunks_exact_mut(w * 4).enumerate() {
            for (x, dest) in row.chunks_exact_mut(4).enumerate() {
                let mut sum = [0_u32; 4];
                for dy in 0..factor {
                    let start = ((y * factor + dy) * width + x * factor) * 4;
                    for pixel in self.pixels[start..start + factor * 4].chunks_exact(4) {
                        for c in 0..4 {
                            sum[c] += pixel[c] as u32;
                        }
                    }
                }
                for c in 0..4 {
                    dest[c] = ((sum[c] + count / 2) / count) as u8;
                }
            }
        }
        Self { width: w as i32, height: h as i32, pixels }
    }

    pub fn bytes(&self) -> usize {
        self.pixels.len()
    }

    #[cfg(test)]
    pub fn fingerprint(&self) -> u64 {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        self.pixels.hash(&mut hasher);
        hasher.finish()
    }

    pub fn tint(mut self, color: u32) -> Self {
        let components = color.to_le_bytes();
        for p in self.pixels.chunks_exact_mut(4) {
            for c in 0..3 {
                p[c] = ((components[c] as u16 * p[3] as u16 + 127) / 255) as u8;
            }
        }
        self
    }
}

pub struct Canvas {
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    surface: *mut gd::GpBitmap,
    draw: *mut gd::GpGraphics,
    pub width: i32,
    pub height: i32,
}

impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            if !self.draw.is_null() {
                gd::GdipDeleteGraphics(self.draw);
            }
            if !self.surface.is_null() {
                gd::GdipDisposeImage(self.surface.cast());
            }
            if !self.previous.is_null() {
                SelectObject(self.dc, self.previous);
            }
            if !self.bitmap.is_null() {
                DeleteObject(self.bitmap);
            }
            if !self.dc.is_null() {
                DeleteDC(self.dc);
            }
        }
    }
}

const PARGB: i32 = 0x0E200B; // GDI+ PixelFormat32bppPARGB

impl Canvas {
    /// Borrow Windows' menu DC for one item. Only the GDI+ graphics object is ours.
    pub fn menu_row(dc: HDC, rect: RECT, scale: f32, render: impl FnOnce(&Canvas)) {
        unsafe {
            let mut graphics = null_mut();
            if gd::GdipCreateFromHDC(dc, &mut graphics) != gd::Ok {
                return;
            }
            let c = Self {
                dc: null_mut(),
                bitmap: null_mut(),
                previous: null_mut(),
                surface: null_mut(),
                draw: graphics,
                width: ((rect.right - rect.left) as f32 / scale).round() as i32,
                height: ((rect.bottom - rect.top) as f32 / scale).round() as i32,
            };
            gd::GdipSetSmoothingMode(graphics, gd::SmoothingModeAntiAlias);
            gd::GdipSetTextRenderingHint(graphics, gd::TextRenderingHintClearTypeGridFit);
            gd::GdipSetInterpolationMode(graphics, gd::InterpolationModeHighQualityBicubic);
            gd::GdipSetPixelOffsetMode(graphics, gd::PixelOffsetModeHalf);
            gd::GdipScaleWorldTransform(graphics, scale, scale, gd::MatrixOrderAppend);
            gd::GdipTranslateWorldTransform(
                graphics,
                rect.left as f32,
                rect.top as f32,
                gd::MatrixOrderAppend,
            );
            render(&c);
        }
    }

    /// All drawing commands are in logical pixels. DIB and UpdateLayeredWindow use physical pixels.
    pub fn paint(hwnd: HWND, render: impl FnOnce(&Canvas)) -> bool {
        unsafe {
            let mut rect = RECT::default();
            if GetClientRect(hwnd, &mut rect) == 0 {
                return false;
            }
            let (w, h) = (rect.right, rect.bottom);
            if w <= 0 || h <= 0 || w.saturating_mul(h) > 16_777_216 {
                return false;
            }
            let scale = GetDpiForWindow(hwnd).max(96) as f32 / 96.;
            let mut c = Self {
                dc: CreateCompatibleDC(null_mut()),
                bitmap: null_mut(),
                previous: null_mut(),
                surface: null_mut(),
                draw: null_mut(),
                width: (w as f32 / scale).round() as i32,
                height: (h as f32 / scale).round() as i32,
            };
            if c.dc.is_null() {
                return false;
            }
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits = null_mut();
            c.bitmap = CreateDIBSection(c.dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            if c.bitmap.is_null() || bits.is_null() {
                return false;
            }
            c.previous = SelectObject(c.dc, c.bitmap);
            if c.previous.is_null()
                || gd::GdipCreateBitmapFromScan0(w, h, w * 4, PARGB, bits.cast(), &mut c.surface) != gd::Ok
                || gd::GdipGetImageGraphicsContext(c.surface.cast(), &mut c.draw) != gd::Ok
            {
                return false;
            }
            gd::GdipGraphicsClear(c.draw, 0);
            gd::GdipSetSmoothingMode(c.draw, gd::SmoothingModeAntiAlias);
            gd::GdipSetTextRenderingHint(c.draw, gd::TextRenderingHintAntiAliasGridFit);
            gd::GdipSetInterpolationMode(c.draw, gd::InterpolationModeBilinear);
            gd::GdipSetPixelOffsetMode(c.draw, gd::PixelOffsetModeHalf);
            gd::GdipScaleWorldTransform(c.draw, scale, scale, gd::MatrixOrderAppend);
            render(&c);
            gd::GdipFlush(c.draw, gd::FlushIntentionSync);
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: 255,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            UpdateLayeredWindow(
                hwnd,
                null_mut(),
                null(),
                &SIZE { cx: w, cy: h },
                c.dc,
                &POINT::default(),
                0,
                &blend,
                ULW_ALPHA,
            ) != 0
        }
    }

    /// Keep the original aspect ratio and the same bottom centre for all poses.
    pub fn frame(&self, frame: &Frame, w: i32, h: i32, lift: i32) {
        let ratio = (w as f64 / frame.width as f64).min(h as f64 / frame.height as f64);
        let width = (frame.width as f64 * ratio).round() as i32;
        let height = (frame.height as f64 * ratio).round() as i32;
        self.image(frame, [(self.width - width) / 2, self.height - height - lift, width, height]);
    }

    pub fn image(&self, frame: &Frame, [x, y, width, height]: [i32; 4]) {
        let mut image = null_mut();
        unsafe {
            // The borrowed pixel buffer outlives this temporary GDI+ image.
            if gd::GdipCreateBitmapFromScan0(
                frame.width,
                frame.height,
                frame.width * 4,
                PARGB,
                frame.pixels.as_ptr(),
                &mut image,
            ) != gd::Ok
            {
                return;
            }
            gd::GdipDrawImageRectRectI(
                self.draw,
                image.cast(),
                x,
                y,
                width,
                height,
                0,
                0,
                frame.width,
                frame.height,
                gd::UnitPixel,
                null(),
                0,
                null_mut(),
            );
            gd::GdipDisposeImage(image.cast());
        }
    }

    pub fn pill(&self, [x, y, w, h]: [i32; 4], radius: i32, color: u32) {
        if w < 1 || h < 1 {
            return;
        }
        let d = (2 * radius).min(h).min(w);
        unsafe {
            let mut brush = null_mut();
            if gd::GdipCreateSolidFill(color, &mut brush) != gd::Ok {
                return;
            }
            let mut path = null_mut();
            if d < 2 {
                gd::GdipFillRectangleI(self.draw, brush.cast(), x, y, w, h);
            } else if gd::GdipCreatePath(gd::FillModeWinding, &mut path) == gd::Ok {
                for (a, b, angle) in
                    [(x, y, 180.), (x + w - d, y, 270.), (x + w - d, y + h - d, 0.), (x, y + h - d, 90.)]
                {
                    gd::GdipAddPathArcI(path, a, b, d, d, angle, 90.);
                }
                gd::GdipClosePathFigure(path);
                gd::GdipFillPath(self.draw, brush.cast(), path);
                gd::GdipDeletePath(path);
            }
            gd::GdipDeleteBrush(brush.cast());
        }
    }

    pub fn text(&self, text: &str, rect: [i32; 4], size: f32, color: u32, symbol: bool) {
        self.draw_text(text, rect, size, color, symbol, !symbol && size <= 12., gd::StringAlignmentCenter);
    }

    pub fn label(&self, text: &str, rect: [i32; 4], size: f32, color: u32, bold: bool, right: bool) {
        self.draw_text(
            text,
            rect,
            size,
            color,
            false,
            bold,
            if right { gd::StringAlignmentFar } else { gd::StringAlignmentNear },
        );
    }

    fn draw_text(
        &self,
        text: &str,
        [x, y, w, h]: [i32; 4],
        size: f32,
        color: u32,
        symbol: bool,
        bold: bool,
        align: gd::StringAlignment,
    ) {
        let font_name =
            if symbol { windows_sys::w!("Segoe UI Emoji") } else { windows_sys::w!("Microsoft YaHei UI") };
        let chars: Vec<_> = text.encode_utf16().collect();
        let rect = gd::RectF { X: x as f32, Y: y as f32, Width: w as f32, Height: h as f32 };
        unsafe {
            let (mut family, mut font, mut brush, mut format) =
                (null_mut(), null_mut(), null_mut(), null_mut());
            if gd::GdipCreateFontFamilyFromName(font_name, null_mut(), &mut family) != gd::Ok
                && gd::GdipGetGenericFontFamilySansSerif(&mut family) != gd::Ok
            {
                return;
            }
            let style = if bold { gd::FontStyleBold } else { gd::FontStyleRegular };
            let flags = if align == gd::StringAlignmentCenter { 0 } else { gd::StringFormatFlagsNoWrap };
            if gd::GdipCreateFont(family, size, style, gd::UnitPixel, &mut font) == gd::Ok
                && gd::GdipCreateSolidFill(color, &mut brush) == gd::Ok
                && gd::GdipCreateStringFormat(flags, 0, &mut format) == gd::Ok
            {
                gd::GdipSetStringFormatAlign(format, align);
                gd::GdipSetStringFormatLineAlign(format, gd::StringAlignmentCenter);
                gd::GdipSetStringFormatTrimming(format, gd::StringTrimmingEllipsisCharacter);
                gd::GdipDrawString(
                    self.draw,
                    chars.as_ptr(),
                    chars.len() as i32,
                    font,
                    &rect,
                    format,
                    brush.cast(),
                );
            }
            if !format.is_null() {
                gd::GdipDeleteStringFormat(format);
            }
            if !brush.is_null() {
                gd::GdipDeleteBrush(brush.cast());
            }
            if !font.is_null() {
                gd::GdipDeleteFont(font);
            }
            gd::GdipDeleteFontFamily(family);
        }
    }
}

#[cfg(test)]
mod scale_tests {
    use super::Frame;

    #[test]
    fn downsampling_ignores_hidden_colors_and_keeps_edge_coverage() {
        let frame = Frame::from_rgba(2, 2, vec![255, 0, 0, 255, 255, 255, 255, 0, 8, 9, 7, 0, 0, 0, 0, 0]);
        let small = frame.fitted(1);
        assert_eq!((small.width, small.height), (1, 1));
        assert_eq!(small.pixels, [0, 0, 64, 64]);
        assert_eq!(small.tint(0x00ff80).pixels, [32, 64, 0, 64]);
        let full = Frame { width: 4, height: 4, pixels: vec![255; 64] };
        assert_eq!(full.fitted(3).bytes(), 64);
    }
}
