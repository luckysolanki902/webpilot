fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.len() != 3
        || !matches!(args[2].as_str(), "sandbox" | "fixture-no-sandbox")
        || webpilot_native::serve(&args[0], args[1].parse().unwrap_or(0), args[2] == "sandbox")
            .is_err()
    {
        eprintln!("Native browser worker unavailable");
        std::process::exit(1)
    }
}
