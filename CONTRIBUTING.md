# Contributing

Bug reports, recordings it gets wrong, and pull requests are all welcome.

## Found a recording it gets wrong?

That's the most useful thing to send. Open an issue with where the recording is from, its format, sample rate and frequency, what you expected, and what Coldstart said. The log under "Look inside" can be saved as CSV.

## Changing something

You need [Rust](https://rustup.rs) for the receiver and Node 22 or newer for the app.

```sh
cargo test --release --workspace                                  # the receiver
cargo fmt --check && cargo clippy --release --workspace --all-targets -- -D warnings
cd web && npm install && npm test && npm run build                # the app
```

GitHub runs the same checks on every pull request.

The app uses a compiled copy of the receiver in `web/src/wasm`. After changing the receiver, rebuild it with `npm run receiver`. That needs the `wasm32-unknown-unknown` target and `wasm-bindgen-cli` 0.2.131.

If a change could affect how often it's right, run the 180 simulated recordings before and after, and put both tables in the pull request. [docs/testing.md](docs/testing.md) has the command.

## What I'd like to do next

- Catch the `ds1` attack from Texas. The real signals are unplugged, so there is no second copy to find, and the simulator's clock is steady. The jump in strength and timing when the cable is swapped is the first thing I'd try.
- Fewer "something is off" moments on clean recordings. There were five in 460 seconds of `cleanStatic`.
- Galileo E1. It has longer codes, and some of its messages are signed.
