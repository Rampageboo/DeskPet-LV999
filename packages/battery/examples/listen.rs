//! Passive look at a vendor's HID collections: list them, then print whatever they send for a few seconds.
//! Sends nothing. Usage: cargo run --example listen -- 0b05 15
fn main() {
    let mut args = std::env::args().skip(1);
    let vendor = u16::from_str_radix(&args.next().unwrap_or("0b05".into()), 16).unwrap();
    let seconds: u64 = args.next().and_then(|s| s.parse().ok()).unwrap_or(10);
    let api = hidapi::HidApi::new().unwrap();
    let mut open = Vec::new();
    for info in api.device_list().filter(|d| d.vendor_id() == vendor) {
        println!("{:04x}:{:04x} mi={} page={:04x} usage={:04x} {}", info.vendor_id(), info.product_id(), info.interface_number(),
            info.usage_page(), info.usage(), info.product_string().unwrap_or(""));
        if info.usage_page() >= 0xFF00 { if let Ok(d) = info.open_device(&api) { open.push((format!("mi{} {:04x}/{:04x}", info.interface_number(), info.usage_page(), info.usage()), d)); } }
    }
    let end = std::time::Instant::now() + std::time::Duration::from_secs(seconds);
    let mut buf = [0u8; 128];
    while std::time::Instant::now() < end {
        for (name, d) in &open {
            if let Ok(n) = d.read_timeout(&mut buf, 10) { if n > 0 { println!("{name}: {:02x?}", &buf[..n]); } }
        }
    }
}
