# Contributing

Thanks for helping improve RLER. This project is a paper-trading research
workbench, so changes must preserve the paper-only contract and avoid
presenting trading results as financial advice.

## Development Setup

Requirements:

- Rust stable
- Cargo
- Trunk, only when building the Yew dashboard

Useful commands:

```powershell
cargo test --workspace
cargo run -p rler-cli --bin rler -- backtest --config config.example.json
cargo run -p rler-cli --bin rler -- validate --config config.example.json --trainBars 200 --testBars 60
cargo run -p rler-server --bin rler-server
```

Build the dashboard:

```powershell
cd crates/rler-web
trunk build
cd ../..
```

## Contribution Flow

1. Open an issue for larger changes before writing a large patch.
2. Keep pull requests focused on one feature, fix, or documentation change.
3. Add or update tests when behavior changes.
4. Do not commit secrets, broker credentials, private trading data, generated
   run databases, trained models, local logs, or build output.
5. Run `cargo test --workspace` before opening a pull request.

## Code Guidelines

- Keep the app paper-only.
- Prefer small Rust modules with clear inputs and outputs.
- Keep model artifacts and run output under ignored runtime folders.
- Document user-facing config or command changes in `README.md`.

## Financial Safety

RLER is for software experimentation and paper trading. Contributions must not
claim guaranteed profit, investment suitability, or risk-free operation.
