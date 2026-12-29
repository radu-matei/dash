# Spin Dashboard

Spin Dashboard is a CLI plugin for inspecting, testing, and debugging local Spin apps in your browser.

![The Orders app map showing the HTTP route, components, Wasm dependency, KV store and SQLite database](docs/screenshots/overview.png)

## Run

Requires [Spin CLI](https://github.com/spinframework/spin) 4.0+. From a built app’s directory, run the following.

```sh
spin plugins install dashboard
spin dashboard
```

`spin dashboard` runs your app with `spin up` and opens the dashboard at [localhost:3001](http://127.0.0.1:3001).

From another directory, use `-f` or `--from` with a local app directory or manifest. Pass `spin up` options directly or after `--`.

```sh
spin dashboard -f ./my-app --build --listen 127.0.0.1:4000
spin dashboard --port 4001 -- --from ./my-app/dev.toml --runtime-config-file ./runtime.toml
```

Component paths and the default `.spin` directory follow the manifest. Relative CLI paths such as `--state-dir` resolve from your working directory.

For the canary build, install from the release manifest.

```sh
spin plugins install --url https://github.com/radu-matei/dash/releases/download/canary/dashboard.json
```

## Views

| View | What you can do |
| --- | --- |
| Overview | Inspect `spin.toml`, components, Wasm interfaces and bindings. Map all traffic or choose **From now** to follow new requests. Restart Spin or rebuild the app. |
| HTTP Tests | Run individual requests or a suite of `.hurl` files. Inspect responses, assertions and linked traces. |
| Traces | Search requests, switch between the waterfall, call map and related logs, or compare traces. |
| Logs | Filter live output by component or severity and open a related trace. |
| Metrics | Break down app size by component, Wasm binary and mounted file. Inspect requests, service calls, latency and runtime measurements. |
| KV Explorer | Browse, create, update and delete keys. Inspect text, JSON or binary values. |
| SQLite | Browse local tables, follow foreign keys in the schema diagram and run read-only SQL. |

Press **⌘K** or **Ctrl+K** to search by component, route or trace ID.

For apps that emit WASI OpenTelemetry spans, run `spin dashboard -- --experimental-wasi-otel` on Spin versions that require the flag. In **Traces → Map**, select the **Guest spans** row or a host-call category on a component to inspect individual spans.
Install [Hurl](https://hurl.dev/) to run HTTP tests and [wasm-tools](https://github.com/bytecodealliance/wasm-tools) to inspect Wasm interfaces.

<table>
  <tr>
    <td width="50%" align="center">
      <a href="docs/screenshots/http-tests.png"><img src="docs/screenshots/http-tests.png" alt="A passing Hurl test with the JSON response for a new order"></a>
      <br><strong>HTTP test results</strong>
    </td>
    <td width="50%" align="center">
      <a href="docs/screenshots/traces.png"><img src="docs/screenshots/traces.png" alt="Timing of calls across components in a single trace"></a>
      <br><strong>Trace waterfall</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="docs/screenshots/metrics.png"><img src="docs/screenshots/metrics.png" alt="Charts of trigger invocations and outbound connection permits"></a>
      <br><strong>Runtime metrics</strong>
    </td>
    <td width="50%" align="center">
      <a href="docs/screenshots/sqlite.png"><img src="docs/screenshots/sqlite.png" alt="Three tables connected by foreign keys in the Orders database"></a>
      <br><strong>SQLite schema</strong>
    </td>
  </tr>
</table>

## Options

| Flag | Default | Effect |
| --- | --- | --- |
| `-f`, `--from` | Nearest `spin.toml` | Local app directory or manifest file |
| `--port` | `3001` | Dashboard HTTP port |
| `--no-open` | Off | Skip opening the browser |
| `--allow-edits` | Off | Allow edits to `spin.toml` and Hurl files |
| `--bind` | `127.0.0.1` | Listen address for the dashboard and OTLP receiver |
| `--otel-port` | `4318` | OTLP receiver port |
| `--otel-forward-to` | Off | Forward original telemetry to a collector URL before local redaction |

**Keep the dashboard on loopback.** It has no authentication. Anyone with access can read `spin.toml` and app data, write KV values, run tests and restart the app even with file edits disabled.

## Build from source

Use Go 1.25.3+, Node.js 22 and npm. The compiled KV explorer is included.

```sh
make ui build
```

Run `./dashboard -f <app-directory>`. Set `SPIN_BIN_PATH` to override the `spin` executable on your `PATH`.

With Rust installed, run `make test vet` for the Go, UI and Rust checks. To install this checkout locally, add the Spin `pluginify` plugin and run the following from the repository root.

```sh
rustup target add wasm32-wasip2
make install
```

Run `python3 examples/preview.py` to build and test the [HTTP examples](examples/). For the [HTTP and Redis example](examples/multi-trigger/), run `python3 examples/preview.py --multi-trigger --check`.

[Apache License 2.0](LICENSE) · Experimental plugin developed with AI assistance.
