# Project Name: Spin Local Dashboard Plugin

## 1. Project Overview

This project is a dedicated local developer dashboard for the Spin framework. It provides a web-based UI for developers to inspect, manipulate, and observe their local Spin applications without dropping into the CLI.

**CRITICAL CONSTRAINT:** This must be built as a standalone **Spin Plugin**. It requires ZERO changes to the upstream Spin binary or the user's application code.

## 2. Dashboard design principles

Keep Dash independent of Spin. Work in the dashboard checkout. Read runtime sources to verify telemetry when needed. Never patch Spin, enable verbose tracing by default, or require extra guest instrumentation for a dashboard feature.

| View | Question | Evidence |
| --- | --- | --- |
| Structure | What can this app do? | Manifest declarations, dependencies, triggers and bindings. Keep the variable reference with its service. |
| Overview → Traffic | What crossed a component or service boundary? | Recorded handlers and observed shared or external services. Count component calls separately from traces and service operations. |
| Traces → Map | What happened in this trace? | The same call graph, with guest spans and optional host calls grouped on their owning component. |
| Metrics | How much work did each component handle? | Count incoming requests and each internal hop once, including service chains. Keep trace, request, handler and service counts separate. Derive service totals from the traffic map’s attributed spans. Count opens separately and each batch once. Count each resolved Wasm or mounted file path once in the uncompressed app total. Show shared bytes in each component that uses them. Flag unmeasured sources. Expose sandbox paths and binary basenames without host or cache paths. |
| Waterfall | In what order, and for how long? | All retained spans with parentage, timing and failures. Preserve hierarchy when filtering to handlers. |

* Keep trigger types distinct. Attribute a recorded message delivery to a component only when its destination is unambiguous. Count deliveries separately from HTTP requests and avoid counting a consumer and its handler twice.
* Follow parent IDs within a single trace to the nearest recorded handler. Keep repeated calls distinct. A mount, permission or Wasm import alone never proves use. Leave missing parents unresolved.
* Recognize new host interfaces by their recorded boundaries. Use built-in mappings for friendlier groups. Keep an unknown operation inspectable without inventing a service or copying arguments. Count an import wrapper and its instrumented implementation once.
* Spin uses the `spin` instrumentation scope. A different scope under a handler suggests guest instrumentation, including WASI OTel. A host call can be nested under a guest span. Keep standalone spans in the waterfall. Never attach them by timestamp or service name.
* Show shared SQLite only when the binding is unambiguous. Instance SQLite belongs on the component. Use explicit connection scope for private attribution. Preserve redaction of SQL, database identifiers, values, file paths and arguments. Drop WIT argument and result events before local storage and streaming. Keep raw telemetry out of agent summaries.
* Keep the diagram steady during polling and selection. Dim unrelated paths. Reveal local activity on the component and surface failures even with layers off. Link each operation to its exact waterfall span. Summed durations can overlap.
* **All traffic** includes retained and incoming calls. **From now** starts a local window without deleting history. **Isolate next trace** waits for one matching trace and can be canceled. Pause and resume live feeds. Offer playback only within one trace. Play highlights recorded handlers in start order and never resends requests.
* Use shared controls, accessible labels and predictable focus, Escape and outside-click behavior. Check compact screens, large graphs, repeated calls, missing spans and keyboard navigation. Keep agent context API-first, with read-only examples and explicit IDs.

## 3. Tech Stack

* **Backend:** Go (Golang). Compiles to a single binary for cross-platform plugin distribution.
* **Frontend:** React (Vite) + TailwindCSS. The compiled frontend assets MUST be embedded directly into the Go binary using the `embed` package (`//go:embed`).
* **Process Management:** Go's standard `os/exec` package.

## 4. System Architecture & Operation

The Go binary acts as a wrapper around the local developer environment. When the user executes `spin dashboard`, the program must:

1. Resolve the local manifest selected by `-f` or `--from` on either side of `--`, or find the nearest `spin.toml`. Keep Spin in the launch directory. Use the original manifest for reads, edits and builds, and resolve app assets relative to its directory.
1. Start a local HTTP server (e.g., port `3001`) serving the embedded dashboard UI and a JSON API for the frontend.
1. Inject OpenTelemetry environment variables (e.g., `OTEL_EXPORTER_OTLP_ENDPOINT`) pointing to an OTel receiver running inside the Go backend.
1. Spawn `spin up` as a child process (passing through any additional CLI flags).
1. Capture `stdout` and `stderr` of the child process and stream it to the frontend via WebSockets or Server-Sent Events (SSE).
1. Gracefully terminate the `spin up` child process when the dashboard process receives a SIGINT/SIGTERM.

## 5. Core Feature Modules

### Module A: Log Interception & Streaming

* Capture the stdout/stderr of the `spin up` child process.
* Provide an SSE or WebSocket endpoint to stream these logs to the UI.
* The UI should format and distinctively colorize standard app output vs. system/Spin output.

### Module B: OpenTelemetry (OTel) Receiver

* Implement a lightweight OTel trace receiver in Go.
* Listen for trace data from the `spin up` process.
* Parse traces to extract metrics: Cold start times, execution duration per component, and HTTP request paths/statuses.
* Expose this data to the frontend for visualizing a "Request Waterfall" and performance charts.

### Module C: Trigger & Variable Inspector

* **Variables:** Parse `spin.toml` and `.env`. Provide an endpoint merging these to show the active variable state.
* **Trigger Simulation:** Provide API endpoints to simulate triggers. For HTTP, act as a local proxy/client. For Redis/MQTT triggers defined in `spin.toml`, provide a backend mechanism to publish test JSON payloads to the local broker.

## 6. AI Agent Coding Directives (Rules for the LLM)

1. **Zero-Config Rule:** Never write code that requires the user to modify their `spin.toml` or install an SDK to use this dashboard. Everything must be inferred or intercepted.
1. **Idempotency:** The plugin must not permanently alter the `.spin/` directory structure. Only read and write data to the specific SQLite files as requested by the user via the UI.
1. **Concurrency:** Ensure thread-safe access to the SQLite files. The `spin up` process and the Go dashboard backend will be accessing `.spin/sqlite_db.db` simultaneously. Use appropriate PRAGMA statements (e.g., WAL mode) if necessary to prevent locking issues.
1. **Error Handling:** If `spin up` fails to start, capture the error output, display it cleanly in the UI, and do not crash the dashboard server.
1. **Clean Exit:** Ensure the child process (`spin up`) is ALWAYS killed when the Go parent process terminates to avoid orphaned processes binding to ports. Use process groups if necessary.
