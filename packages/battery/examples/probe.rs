//! Print what the reader sees, as JSON: `cargo run --example probe`.
fn main() {
    let started = std::time::Instant::now();
    let devices = lv999_battery::read_all();
    println!("{}", serde_json::to_string_pretty(&devices).unwrap());
    eprintln!("{} device(s) in {:?}", devices.len(), started.elapsed());
}
