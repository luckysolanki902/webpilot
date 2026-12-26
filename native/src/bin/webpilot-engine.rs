fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let compact = args.last().is_some_and(|s| s == "compact-forms");
    let args = &args[..args.len() - usize::from(compact)];
    if !(3..=4).contains(&args.len())
        || !matches!(args[2].as_str(), "sandbox" | "fixture-no-sandbox")
        || webpilot_native::serve(
            &args[0],
            args[1].parse().unwrap_or(0),
            args[2] == "sandbox",
            args.get(3).map(String::as_str),
            compact,
        )
        .is_err()
    {
        eprintln!("Native browser worker unavailable");
        std::process::exit(1)
    }
}
