# Contributing

Thanks for helping improve RLER. This project is a paper-trading research
workbench, so changes should preserve the paper-only contract and avoid
presenting trading results as financial advice.

## Development Setup

Requirements:

- Node.js 22 or newer
- npm

Install dependencies and run tests:

```powershell
npm.cmd install
npm.cmd test
```

Useful commands:

```powershell
npm.cmd run dash
npm.cmd run backtest -- --config config.example.json
npm.cmd run validate -- --config config.example.json --trainBars 200 --testBars 60
```

## Contribution Flow

1. Open an issue for larger changes before writing a large patch.
2. Keep pull requests focused on one feature, fix, or documentation change.
3. Add or update tests when behavior changes.
4. Do not commit secrets, broker credentials, private trading data, generated
   run databases, trained models, or local logs.
5. Run `npm.cmd test` before opening a pull request.

## Code Guidelines

- Keep the app paper-only. Do not add real order placement without a separate
  design discussion and explicit maintainer approval.
- Prefer small modules with clear inputs and outputs.
- Keep data-provider adapters isolated under `src/data`.
- Keep model artifacts and run output under ignored runtime folders.
- Document user-facing config changes in `README.md`.

## Financial Safety

RLER is for software experimentation and paper trading. Contributions must not
claim guaranteed profit, investment suitability, or risk-free operation.
