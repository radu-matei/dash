# HTTP and Redis triggers

The `subscriber` component saves the latest UTF-8 message from Redis channel
`dash.messages` to the `latest` key in Spin’s default KV store. The `inbox`
component serves that value at `GET /latest`.

## Automated check

From the repository root, with the dashboard built and Spin, Rust (`wasm32-wasip2`), Hurl, `redis-server` and `redis-cli` installed, run the following.

```sh
python3 examples/preview.py --multi-trigger --check
```

This starts a temporary Redis server and app state directory, publishes a message, checks the HTTP response and KV Explorer, and runs the Hurl suite. Omit `--check` to keep the preview running.

## Manual run

Start a local Redis server in one terminal.

```sh
redis-server --bind 127.0.0.1 --port 6388 --save "" --appendonly no
```

From the repository root, build the components and launch the dashboard.
The example defaults to port 6379, so point it at the server on 6388.

```sh
rustup target add wasm32-wasip2
spin build -f examples/multi-trigger
spin dashboard -f examples/multi-trigger -- --variable redis_url=redis://127.0.0.1:6388
```

Once both triggers are running, publish a message and read it back.

```sh
redis-cli -p 6388 PUBLISH dash.messages 'Hello dashboard'
curl -i http://127.0.0.1:3000/latest
```

Redis reports one subscriber. After the subscriber saves the message, HTTP
returns `200` with `Hello dashboard`. An empty store returns `204`.

Check `default → latest` in **KV Explorer** or run `tests/inbox.hurl` in
**HTTP Tests**. Publish a second message to see the value change.
