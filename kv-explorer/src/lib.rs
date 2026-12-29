use anyhow::{Context, Result};
use percent_encoding::percent_decode_str;
use spin_sdk::{
    http::{IntoResponse, Params, Request, Router},
    http_component,
    key_value::Store,
};

pub mod http;
pub mod setup;

#[http_component]
fn handle(req: Request) -> anyhow::Result<impl IntoResponse> {
    setup::setup_tracing();

    let mut router = Router::new();
    router.get_async("/internal/kv-explorer/api/stores/:store", list_keys);
    router.get_async("/internal/kv-explorer/api/stores/:store/keys/*", get_key);
    router.post_async("/internal/kv-explorer/api/stores/:store/keys/*", set_key);
    router.delete_async("/internal/kv-explorer/api/stores/:store/keys/*", delete_key);

    Ok(router.handle(req))
}

/// GET /api/stores/:store → {"store": "...", "keys": ["k1", "k2", ...]}
async fn list_keys(_req: Request, params: Params) -> Result<impl IntoResponse> {
    let store_name = params.get("store").unwrap_or_default();
    tracing::info!("Listing keys in store: {store_name}");

    let store = Store::open(store_name)?;
    let keys = store.get_keys()?;

    #[derive(serde::Serialize)]
    struct ListResponse {
        store: String,
        keys: Vec<String>,
    }

    Ok(http::json_response(
        200,
        &ListResponse {
            store: store_name.to_string(),
            keys,
        },
    ))
}

/// GET /api/stores/:store/keys/{key} → raw bytes (application/octet-stream)
///
/// Returns the value as raw bytes — no JSON wrapping, no base64.
/// Binary in, binary out.
async fn get_key(req: Request, params: Params) -> Result<impl IntoResponse> {
    let store_name = params.get("store").unwrap_or_default();
    let key = extract_key(req.path(), store_name)?;
    tracing::info!("Getting key: {key} from store: {store_name}");

    let store = Store::open(store_name)?;
    if !store.exists(&key)? {
        return Ok(http::error_response(404, "key not found"));
    }

    let value = store.get(&key)?.unwrap_or_default();

    // The key can contain arbitrary UTF-8, including newlines. Preserve the
    // convenience header only for values that can be represented safely.
    let mut response = spin_sdk::http::Response::builder();
    if key.bytes().all(|b| (b' '..=b'~').contains(&b)) {
        response.header("x-kv-key", &key);
    }
    Ok(response
        .status(200)
        .header("content-type", "application/octet-stream")
        .header("x-kv-size", value.len().to_string())
        .body(value)
        .build())
}

/// POST /api/stores/:store/keys/{key} — raw bytes in body, stored as-is.
async fn set_key(req: Request, params: Params) -> Result<impl IntoResponse> {
    let store_name = params.get("store").unwrap_or_default();
    let key = extract_key(req.path(), store_name)?;
    tracing::info!(
        "Setting key: {key} in store: {store_name} ({} bytes)",
        req.body().len()
    );

    let store = Store::open(store_name)?;
    store.set(&key, req.body())?;

    Ok(http::json_response(200, &serde_json::json!({ "ok": true })))
}

/// DELETE /api/stores/:store/keys/{key}
async fn delete_key(req: Request, params: Params) -> Result<impl IntoResponse> {
    let store_name = params.get("store").unwrap_or_default();
    let key = extract_key(req.path(), store_name)?;
    tracing::info!("Deleting key: {key} from store: {store_name}");

    let store = Store::open(store_name)?;
    store.delete(&key)?;

    Ok(spin_sdk::http::Response::builder()
        .status(200)
        .body(())
        .build())
}

/// Decode the escaped path exactly once as UTF-8. A plus in a path is a
/// literal plus. Only a query string would interpret it as a space.
fn extract_key(path: &str, store_name: &str) -> Result<String> {
    let needle = format!("/stores/{store_name}/keys/");
    let (_, raw) = path.split_once(&needle).context("missing key path")?;
    Ok(percent_decode_str(raw).decode_utf8()?.into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_keys_once_and_preserve_utf8() {
        for (escaped, expected) in [
            ("a%3Fb%23%25:%2Fc", "a?b#%:/c"),
            ("a+b%2Bc%20d", "a+b+c d"),
            ("%252F%2F", "%2F/"),
            ("%C3%A9%2F%F0%9F%9A%80", "é/🚀"),
            ("%2E%2E", ".."),
            ("", ""),
        ] {
            let uri = format!(
                "http://localhost/internal/kv-explorer/api/stores/default/keys/{escaped}?ignored"
            );
            let req = Request::get(uri).build();
            assert_eq!(extract_key(req.path(), "default").unwrap(), expected);
        }
    }

    #[test]
    fn malformed_keys_do_not_alias_other_entries() {
        assert!(extract_key("/stores/default/keys/%ff", "default").is_err());
        assert!(extract_key("/stores/default", "default").is_err());
    }
}
